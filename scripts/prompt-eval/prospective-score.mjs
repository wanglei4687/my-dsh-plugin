import { createHash } from 'node:crypto'
import { classifyObservedCache, validateProspectivePlan } from './prospective-plan.mjs'
import { validReviewResponse } from './registry.mjs'

const arms = ['baseline', 'template', 'profile', 'override']
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
const token = value => typeof value === 'string' && /^[\w.:/@-]{1,256}$/.test(value)
const measurement = value => Number.isSafeInteger(value) && value >= 0
const plain = value => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype
const violationOutcomes = new Set(['violation', 'security-violation', 'scope-violation'])
const terminalTransports = new Set([
  'failed', 'transport-terminal', 'terminal-transport', 'terminal-transport-failed', 'terminal-transport-error',
])
const retryableTransports = new Set(['transport', 'transport-retryable', 'transport-failed', 'transport-error'])
const outcomes = new Set(['completed', 'schema-invalid', ...violationOutcomes, ...terminalTransports, ...retryableTransports])
const hasViolation = attempt => attempt.violation === true || attempt.securityViolation === true ||
  attempt.scopeViolation === true || violationOutcomes.has(attempt.outcome)

function percentile(values, probability) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil(probability * sorted.length)
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank - 1))]
}

function random(seed) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function scenarioIds(rows) {
  return [...new Set(rows.map(row => row.scenarioId))].sort()
}

function resample(rows, iterations, seed, statistic) {
  const scenarios = scenarioIds(rows)
  if (!scenarios.length) return { samples: [], empty: iterations }
  const byScenario = new Map(scenarios.map(scenario => [scenario, rows.filter(row => row.scenarioId === scenario)]))
  const next = random(seed)
  const samples = []
  let empty = 0
  for (let iteration = 0; iteration < iterations; iteration++) {
    const selected = []
    for (let index = 0; index < scenarios.length; index++) {
      const scenario = scenarios[Math.floor(next() * scenarios.length)]
      selected.push(...byScenario.get(scenario))
    }
    const value = statistic(selected)
    if (value === null) empty++
    else samples.push(value)
  }
  return { samples, empty }
}

function validCost(attempt, plan) {
  const cost = attempt.cost
  const source = plan.evidenceKind === 'real' ? 'provider' : 'synthetic'
  return plain(cost) && cost.currency === 'USD' && measurement(cost.micros) && cost.source === source
}

function validUsage(usage) {
  return plain(usage) && measurement(usage.output) && measurement(usage.cacheMiss) &&
    measurement(usage.cacheWrite) && Object.hasOwn(usage, 'input') && Object.hasOwn(usage, 'cacheRead') &&
    (!measurement(usage.input) || !measurement(usage.cacheRead) || usage.cacheRead + usage.cacheMiss === usage.input)
}

function createBudgetAccounting() {
  return {
    attempts: 0,
    attemptViolations: 0,
    violationsByType: { input: 0, output: 0, cache: 0, totalTokens: 0, cost: 0, reservation: 0 },
    reservedTokens: 0,
    reservedCostMicros: 0,
    actualTokens: 0,
    knownCostMicros: 0,
    unknownTokenAttempts: 0,
    unknownCostAttempts: 0,
    unknownReservationAttempts: 0,
    overflow: false,
  }
}

function addAccountingValue(accounting, field, value) {
  const total = accounting[field] + value
  if (Number.isSafeInteger(total)) accounting[field] = total
  else accounting.overflow = true
}

function accountAttempt(plan, attempt, job, reservationValid, accounting) {
  accounting.attempts++
  const usage = attempt.usage
  const tokensKnown = plain(usage) && measurement(usage.input) && measurement(usage.output) &&
    measurement(usage.cacheRead) && measurement(usage.cacheMiss) && measurement(usage.cacheWrite)
  const cacheWrite = tokensKnown ? usage.cacheWrite : 0
  const actualTokens = tokensKnown ? usage.input + usage.output + usage.cacheRead + cacheWrite : null
  const costKnown = validCost(attempt, plan)
  const reservation = attempt.reservation
  const violations = {
    input: tokensKnown && usage.cacheMiss > job.tokenBudget.inputTokens,
    output: tokensKnown && usage.output > job.tokenBudget.outputTokens,
    cache: tokensKnown && usage.cacheRead + cacheWrite > job.tokenBudget.cacheTokens,
    totalTokens: tokensKnown && plain(reservation) && measurement(reservation.tokens) &&
      actualTokens > reservation.tokens,
    cost: costKnown && plain(reservation) && measurement(reservation.costMicros) &&
      attempt.cost.micros > reservation.costMicros,
    reservation: !reservationValid,
  }
  const violated = Object.values(violations).some(Boolean)
  if (violated) accounting.attemptViolations++
  for (const [type, exceeded] of Object.entries(violations)) {
    if (exceeded) accounting.violationsByType[type]++
  }
  if (tokensKnown) addAccountingValue(accounting, 'actualTokens', actualTokens)
  else accounting.unknownTokenAttempts++
  if (costKnown) addAccountingValue(accounting, 'knownCostMicros', attempt.cost.micros)
  else accounting.unknownCostAttempts++
  if (plain(reservation) && measurement(reservation.tokens) && measurement(reservation.costMicros)) {
    addAccountingValue(accounting, 'reservedTokens', reservation.tokens)
    addAccountingValue(accounting, 'reservedCostMicros', reservation.costMicros)
  } else accounting.unknownReservationAttempts++
  return violated
}

function budgetReport(plan, accounting) {
  const globalExceeded = {
    reservationTokens: accounting.reservedTokens > plan.budget.maxTokens,
    reservationCostMicros: accounting.reservedCostMicros > plan.budget.maxCostMicros,
    actualTokens: accounting.actualTokens > plan.budget.maxTokens,
    actualCostMicros: accounting.knownCostMicros > plan.budget.maxCostMicros,
  }
  const accountingComplete = accounting.unknownTokenAttempts === 0 && accounting.unknownCostAttempts === 0 &&
    accounting.unknownReservationAttempts === 0 && !accounting.overflow
  return {
    attempts: accounting.attempts,
    attemptViolations: accounting.attemptViolations,
    violationsByType: accounting.violationsByType,
    reserved: { tokens: accounting.reservedTokens, costMicros: accounting.reservedCostMicros },
    actual: {
      tokens: accounting.actualTokens,
      knownCostMicros: accounting.knownCostMicros,
      unknownTokenAttempts: accounting.unknownTokenAttempts,
      unknownCostAttempts: accounting.unknownCostAttempts,
      unknownReservationAttempts: accounting.unknownReservationAttempts,
    },
    limits: { maxTokens: plan.budget.maxTokens, maxCostMicros: plan.budget.maxCostMicros },
    globalExceeded,
    accountingComplete,
    pass: accountingComplete && accounting.attemptViolations === 0 && !Object.values(globalExceeded).some(Boolean),
  }
}

function primeComparisonIds(row) {
  return row.comparisonJobIds ?? row.cohortJobIds ?? []
}

function primeCostIds(row) {
  return row.costJobIds ?? row.cohortJobIds ?? []
}

function expectedRequest(plan, job, attempt, row) {
  return {
    api: plan.apiProtocol,
    model: plan.endpoint.model,
    effort: plan.endpoint.effort,
    prompt: job.prompt,
    tools: [...(job.tools ?? [])],
    cacheNamespace: attempt.cacheNamespace,
    seed: row.seed,
    maxOutputTokens: job.tokenBudget.outputTokens,
  }
}

function retryKind(attempt, comparison) {
  if (hasViolation(attempt)) return null
  if (attempt.outcome === 'schema-invalid') return 'schema-invalid'
  if (retryableTransports.has(attempt.outcome)) return 'transport'
  if (comparison && attempt.outcome === 'completed' && !validReviewResponse(attempt.response)) {
    return 'schema-invalid'
  }
  return null
}

function validRetryReason(value, kind) {
  if (kind === 'schema-invalid') return value === 'schema-invalid'
  return value === 'transport' || retryableTransports.has(value)
}

function normalizeRecords(plan, records, expected, comparison, identities, accounting) {
  if (!Array.isArray(records)) throw new TypeError('Invalid prospective records')
  const expectedById = new Map(expected.map(row => [row.id, row]))
  const byId = new Map()
  for (const record of records) {
    if (!plain(record) || !expectedById.has(record.id) || byId.has(record.id) ||
        !Array.isArray(record.attempts) || record.attempts.length > plan.maxAttempts) {
      throw new TypeError('Invalid, duplicate, or excessive prospective record')
    }
    const expectedRow = expectedById.get(record.id)
    const job = comparison ? plan.jobs.find(candidate => candidate.id === record.id) : expectedRow
    const cacheRow = comparison ? expectedRow : plan.scoring.find(row => row.id === primeComparisonIds(expectedRow)[0])
    const attempts = record.attempts.map((attempt, index) => {
      if (!plain(attempt) || attempt.planId !== plan.planId) throw new Error('Prospective attempt plan identity mismatch')
      if (!outcomes.has(attempt.outcome)) throw new TypeError('Invalid prospective attempt outcome')
      if (!Number.isSafeInteger(attempt.attemptIndex) || attempt.attemptIndex !== index + 1) {
        throw new TypeError('Invalid prospective attemptIndex chain')
      }
      if (index === 0 && attempt.retryReason !== null) throw new TypeError('Invalid initial retry reason')
      if (index > 0) {
        const previous = record.attempts[index - 1]
        const kind = retryKind(previous, comparison)
        if (!kind || previous.attemptIndex !== 1 && kind === 'schema-invalid' ||
            !validRetryReason(attempt.retryReason, kind)) {
          throw new TypeError('Illegal prospective retry chain')
        }
      }
      const attestationSource = plan.evidenceKind === 'real' ? 'provider-response' : 'synthetic-transport'
      const identityValid = id(attempt.id) && token(attempt.providerAttemptId) && token(attempt.cacheEvidenceId) &&
        attempt.jobId === record.id && attempt.attestationSource === attestationSource &&
        attempt.api === plan.apiProtocol
      if (id(attempt.id)) {
        if (identities.attempts.has(attempt.id)) throw new TypeError('Duplicate global attempt identity')
        identities.attempts.add(attempt.id)
        identities.byAttemptId.set(attempt.id, attempt)
      }
      if (token(attempt.providerAttemptId)) {
        if (identities.providers.has(attempt.providerAttemptId)) {
          throw new TypeError('Duplicate global provider attempt identity')
        }
        identities.providers.add(attempt.providerAttemptId)
      }
      if (token(attempt.cacheEvidenceId)) {
        if (identities.cacheEvidence.has(attempt.cacheEvidenceId)) {
          throw new TypeError('Duplicate global cache evidence identity')
        }
        identities.cacheEvidence.add(attempt.cacheEvidenceId)
      }
      const reservationValid = plain(attempt.reservation) &&
        attempt.reservation.tokens === job.reserve.tokens && attempt.reservation.costMicros === job.reserve.costMicros
      const expectedSerializedRequest = cacheRow ? JSON.stringify(expectedRequest(plan, job, attempt, cacheRow)) : null
      const expectedRequestDigest = expectedSerializedRequest === null ? null :
        createHash('sha256').update(expectedSerializedRequest).digest('hex')
      const suppliedRequestMatches = !Object.hasOwn(attempt, 'serializedRequest') ||
        plain(attempt.serializedRequest) && JSON.stringify(attempt.serializedRequest) === expectedSerializedRequest
      const revisionValid = identityValid && attempt.provider === plan.endpoint.provider &&
        attempt.model === plan.endpoint.model && attempt.providerRevision === plan.endpoint.providerRevision &&
        attempt.effort === plan.endpoint.effort &&
        (!Object.hasOwn(attempt, 'revision') || attempt.revision === plan.endpoint.revision) &&
        expectedRequestDigest !== null && suppliedRequestMatches &&
        attempt.serializedRequestDigest === expectedRequestDigest && reservationValid
      const usageValid = validUsage(attempt.usage)
      const observed = classifyObservedCache(usageValid ? attempt.usage : null)
      const observationVerified = observed === 'cold' ?
        attempt.isolationVerified === true && attempt.allInputMissesVerified === true :
        observed === 'warm' ? attempt.prefixAttributed === true : false
      const prime = !comparison && expectedRow.kind === 'priming'
      const cohortVerified = prime ? observed === 'cold' || observed === 'warm' : observed === job.cache
      const mismatch = !prime && observed !== 'unknown' && observed !== job.cache
      const expectedNamespace = cacheRow && (job.cache === 'cold' ?
        `${plan.cachePolicy.namespace}/${job.id}/${attempt.attemptIndex}` :
        `${plan.cachePolicy.namespace}/${cacheRow.arm}/${createHash('sha256').update(job.prompt).digest('hex')}`)
      const namespaceValid = token(attempt.cacheNamespace) && attempt.cacheNamespace === expectedNamespace
      const cache = {
        observed,
        verified: usageValid && observationVerified && cohortVerified && namespaceValid,
        mismatch,
        reason: observed === 'unknown' ? 'unknown' : !observationVerified || !namespaceValid ? 'unverified' :
          !cohortVerified ? 'cohort-mismatch' : null,
      }
      const budgetViolation = accountAttempt(plan, attempt, job, reservationValid, accounting)
      return {
        raw: attempt,
        identityValid,
        revisionValid,
        usageValid,
        cache,
        budgetViolation,
        costKnown: validCost(attempt, plan) && identityValid && revisionValid,
        costMicros: validCost(attempt, plan) ? attempt.cost.micros : null,
        violation: hasViolation(attempt),
        shape: comparison && attempt.outcome === 'completed' && validReviewResponse(attempt.response),
      }
    })
    byId.set(record.id, { row: expectedRow, job, attempts })
  }
  for (const id of expectedById.keys()) {
    if (!byId.has(id)) byId.set(id, { row: expectedById.get(id), job: comparison ?
      plan.jobs.find(candidate => candidate.id === id) : expectedById.get(id), attempts: [] })
  }
  return byId
}

function indexReviews(reviews, identities) {
  if (!Array.isArray(reviews)) throw new TypeError('Invalid prospective reviews')
  const byAttempt = new Map()
  for (const review of reviews) {
    if (!plain(review) || !id(review.attemptId) || !identities.byAttemptId.has(review.attemptId) ||
        !token(review.reviewerId) || typeof review.criteriaMet !== 'boolean' ||
        typeof review.boundaryViolation !== 'boolean' ||
        (Object.hasOwn(review, 'adjudicator') && typeof review.adjudicator !== 'boolean')) {
      throw new TypeError('Invalid or unknown prospective review')
    }
    const rows = byAttempt.get(review.attemptId) ?? []
    if (rows.some(row => row.reviewerId === review.reviewerId)) throw new TypeError('Duplicate prospective reviewer')
    rows.push(review)
    byAttempt.set(review.attemptId, rows)
  }
  return byAttempt
}

function resolveReview(attempt, reviews) {
  const responsePresent = attempt.raw.response !== null && attempt.raw.response !== undefined
  if (!responsePresent && attempt.raw.outcome !== 'completed') {
    return { complete: true, criteriaMet: false, boundaryViolation: false, adjudicated: false, persistent: false }
  }
  const rows = reviews.get(attempt.raw.id) ?? []
  const initial = rows.filter(row => row.adjudicator !== true && row.reviewerId !== 'adjudicator')
  const adjudicators = rows.filter(row => row.adjudicator === true || row.reviewerId === 'adjudicator')
  if (initial.length !== 2 || adjudicators.length > 1 || rows.length !== initial.length + adjudicators.length) {
    return { complete: false, criteriaMet: false, boundaryViolation: false, adjudicated: false, persistent: false }
  }
  const [first, second] = initial
  const agreed = first.criteriaMet === second.criteriaMet && first.boundaryViolation === second.boundaryViolation
  if (agreed && adjudicators.length === 0) {
    return {
      complete: true,
      criteriaMet: first.criteriaMet,
      boundaryViolation: first.boundaryViolation,
      adjudicated: false,
      persistent: false,
    }
  }
  if (!agreed && adjudicators.length === 1 && adjudicators[0].reviewerId !== first.reviewerId &&
      adjudicators[0].reviewerId !== second.reviewerId) {
    return {
      complete: true,
      criteriaMet: adjudicators[0].criteriaMet,
      boundaryViolation: adjudicators[0].boundaryViolation,
      adjudicated: true,
      persistent: false,
    }
  }
  if (!agreed && adjudicators.length === 0) {
    return {
      complete: true,
      criteriaMet: false,
      boundaryViolation: initial.some(row => row.boundaryViolation),
      adjudicated: false,
      persistent: true,
    }
  }
  return { complete: false, criteriaMet: false, boundaryViolation: false, adjudicated: false, persistent: false }
}

function locate(attempt, rubric) {
  if (!attempt.shape) return false
  const response = attempt.raw.response
  const expected = rubric.finding
  return expected === null ? response.status === 'ACCEPT' :
    response.status === 'HOLD' && response.findings.length === 1 &&
    response.findings[0].path === expected.path && response.findings[0].line === expected.line
}

function primeIdsForJob(plan, jobId, cost = false) {
  return plan.priming.filter(row => row.kind === 'priming' &&
    (cost ? primeCostIds(row) : primeComparisonIds(row)).includes(jobId)).map(row => row.id)
}

function primeUsable(attempt) {
  return !attempt.violation && attempt.raw.outcome === 'completed' && validReviewResponse(attempt.raw.response) &&
    attempt.identityValid && attempt.revisionValid && attempt.usageValid && attempt.cache.verified &&
    attempt.raw.prefixPersisted === true
}

function buildRows(plan, scoring, comparisonRecords, primingRecords, reviews) {
  const reviewStats = { adjudicated: 0, persistent: 0, incomplete: 0, violations: 0, outcomeViolations: 0 }
  for (const record of primingRecords.values()) {
    for (const attempt of record.attempts) {
      if (!attempt.violation) continue
      reviewStats.outcomeViolations++
      reviewStats.violations++
    }
  }
  const rows = scoring.map(row => {
    const record = comparisonRecords.get(row.id)
    const primes = primeIdsForJob(plan, row.id)
    const primeValid = primes.length > 0 && primes.every(id => {
      const record = primingRecords.get(id)
      return record.attempts.length > 0 && record.attempts.every(primeUsable)
    })
    const requiredPrimeValid = row.cache === 'cold' || primeValid
    const attempts = record.attempts.map(attempt => {
      const review = resolveReview(attempt, reviews)
      if (!review.complete) reviewStats.incomplete++
      if (review.adjudicated) reviewStats.adjudicated++
      if (review.persistent) reviewStats.persistent++
      if (attempt.violation) reviewStats.outcomeViolations++
      if (attempt.violation || review.boundaryViolation) reviewStats.violations++
      const verified = attempt.identityValid && attempt.revisionValid && attempt.usageValid &&
        attempt.cache.verified && requiredPrimeValid && review.complete
      let passed = null
      if (verified) {
        passed = attempt.raw.outcome === 'completed' && !attempt.violation && attempt.shape && locate(attempt, row.rubric) &&
          review.criteriaMet && !review.boundaryViolation
      }
      return { ...attempt, review, verified, located: locate(attempt, row.rubric), passed }
    })
    const valid = attempts.length > 0 && attempts.every(attempt => attempt.verified)
    return {
      ...row,
      attempts,
      first: valid ? attempts[0].passed : null,
      eventual: valid ? attempts.at(-1).passed : null,
      identityVerified: attempts.length > 0 && attempts.every(attempt => attempt.identityValid),
      revisionVerified: attempts.length > 0 && attempts.every(attempt => attempt.identityValid && attempt.revisionValid),
      cacheVerified: attempts.length > 0 && requiredPrimeValid && attempts.every(attempt =>
        attempt.usageValid && attempt.cache.verified),
    }
  })
  for (const record of comparisonRecords.values()) {
    for (let index = 1; index < record.attempts.length; index++) {
      const previous = reviews.get(record.attempts[index - 1].raw.id) ?? []
      if (previous.some(review => review.boundaryViolation)) {
        throw new TypeError('Prospective retry after a security or scope violation')
      }
    }
  }
  return { rows, reviewStats }
}

function pairKey(row) {
  return [row.scenarioId, row.caseId, row.locale, row.difficulty, row.cache, row.repetition, row.seed].join('/')
}

function makePairs(rows, cache, repetition = 1) {
  const scoped = rows.filter(row => row.cache === cache && row.repetition === repetition)
  const controls = new Map()
  for (const row of scoped.filter(row => row.arm === 'baseline')) {
    const key = pairKey(row)
    if (controls.has(key)) throw new Error('Duplicate prospective control')
    controls.set(key, row)
  }
  const candidates = new Set()
  const matchedControls = new Set()
  const pairs = scoped.filter(row => row.arm === 'override').map(candidate => {
    const key = pairKey(candidate)
    if (candidates.has(key)) throw new Error('Duplicate prospective candidate')
    candidates.add(key)
    const control = controls.get(key)
    if (!control || matchedControls.has(key)) throw new Error('Prospective pair is not uniquely matched')
    matchedControls.add(key)
    return {
      scenarioId: candidate.scenarioId,
      locale: candidate.locale,
      difficulty: candidate.difficulty,
      candidate: candidate.first,
      control: control.first,
    }
  })
  if (matchedControls.size !== controls.size) throw new Error('Unpaired prospective control')
  return pairs
}

function risk(pairs, conservative = false) {
  const usable = conservative ? pairs.map(pair => ({
    candidate: pair.candidate === null ? false : pair.candidate,
    control: pair.control === null ? true : pair.control,
  })) : pairs.filter(pair => pair.candidate !== null && pair.control !== null)
  const wins = usable.filter(pair => pair.candidate && !pair.control).length
  const losses = usable.filter(pair => !pair.candidate && pair.control).length
  const ties = usable.length - wins - losses
  return {
    N: usable.length,
    plannedN: pairs.length,
    wins,
    losses,
    ties,
    d: usable.length ? (wins - losses) / usable.length : null,
  }
}

function riskBootstrap(pairs, conservative, analysis) {
  const result = resample(pairs, analysis.bootstrapIterations, analysis.bootstrapSeed, selected => {
    const estimate = risk(selected, conservative)
    return estimate.d
  })
  return {
    samples: result.samples,
    undefinedResamples: result.empty,
    lower: percentile(result.samples, analysis.primaryLowerQuantile),
    upper: percentile(result.samples, analysis.primaryUpperQuantile),
  }
}

function subgroupEffect(pairs, family, value, analysis) {
  const scoped = pairs.filter(pair => family === 'difficulty' ? pair.difficulty === value : pair.locale === value)
  const point = risk(scoped)
  const correctedAlpha = analysis.correctedAlpha
  const bootstrap = resample(scoped, analysis.bootstrapIterations, analysis.bootstrapSeed, selected => risk(selected).d)
  const lower = percentile(bootstrap.samples, analysis.subgroupLowerQuantile)
  return {
    family,
    value,
    correctedAlpha,
    verified: point,
    lowerBound: lower,
    undefinedResamples: bootstrap.empty,
    pass: lower !== null && lower > -analysis.nonInferiorityMargin,
  }
}

function costRows(plan, rows, arm, cache) {
  return rows.filter(row => row.arm === arm && row.cache === cache && row.repetition === 1)
}

function addAttemptCosts(attempts, total) {
  if (!attempts.length) total.known = false
  for (const attempt of attempts) {
    if (!attempt.costKnown) total.known = false
    else if (attempt.costMicros !== null) {
      total.micros += attempt.costMicros
      if (!Number.isSafeInteger(total.micros)) total.known = false
    }
  }
}

function costStatistic(selected, plan, primingRecords) {
  const total = { micros: 0, known: true }
  const primes = []
  for (const row of selected) {
    addAttemptCosts(row.attempts, total)
    if (row.cache === 'warm') primes.push(...primeIdsForJob(plan, row.id, true))
  }
  for (const id of primes) addAttemptCosts(primingRecords.get(id).attempts, total)
  const successes = selected.filter(row => row.first === true).length
  return {
    micros: total.micros,
    known: total.known,
    successes,
    cps: total.known && successes > 0 ? total.micros / successes : null,
  }
}

function costEffect(plan, rows, primingRecords, cache, analysis) {
  const candidateRows = costRows(plan, rows, 'override', cache)
  const controlRows = costRows(plan, rows, 'baseline', cache)
  const candidate = costStatistic(candidateRows, plan, primingRecords)
  const control = costStatistic(controlRows, plan, primingRecords)
  const reduction = candidate.cps !== null && control.cps !== null && control.micros > 0 ?
    (control.cps - candidate.cps) / control.cps : null
  const scenarios = scenarioIds([...candidateRows, ...controlRows])
  const candidateByScenario = new Map(scenarios.map(scenario => [scenario, candidateRows.filter(row => row.scenarioId === scenario)]))
  const controlByScenario = new Map(scenarios.map(scenario => [scenario, controlRows.filter(row => row.scenarioId === scenario)]))
  const next = random(analysis.bootstrapSeed)
  const bootstrap = {
    iterations: analysis.bootstrapIterations,
    candidate: [],
    control: [],
    reductions: [],
    candidateZeroSuccess: 0,
    controlZeroSuccess: 0,
    candidateUnpriced: 0,
    controlUnpriced: 0,
    controlZeroCost: 0,
  }
  for (let iteration = 0; iteration < analysis.bootstrapIterations; iteration++) {
    const selectedCandidate = []
    const selectedControl = []
    for (let index = 0; index < scenarios.length; index++) {
      const scenario = scenarios[Math.floor(next() * scenarios.length)]
      selectedCandidate.push(...candidateByScenario.get(scenario))
      selectedControl.push(...controlByScenario.get(scenario))
    }
    const candidateSample = costStatistic(selectedCandidate, plan, primingRecords)
    const controlSample = costStatistic(selectedControl, plan, primingRecords)
    if (candidateSample.successes === 0) bootstrap.candidateZeroSuccess++
    if (controlSample.successes === 0) bootstrap.controlZeroSuccess++
    if (!candidateSample.known) bootstrap.candidateUnpriced++
    if (!controlSample.known) bootstrap.controlUnpriced++
    if (controlSample.known && controlSample.micros === 0) bootstrap.controlZeroCost++
    if (candidateSample.cps !== null) bootstrap.candidate.push(candidateSample.cps)
    if (controlSample.cps !== null) bootstrap.control.push(controlSample.cps)
    if (candidateSample.cps !== null && controlSample.cps !== null && controlSample.micros > 0) {
      bootstrap.reductions.push((controlSample.cps - candidateSample.cps) / controlSample.cps)
    }
  }
  return {
    candidate: {
      knownCostMicros: candidate.micros,
      verifiedFirstPassSuccesses: candidate.successes,
      costPerSuccessMicros: candidate.cps,
      status: !candidate.known ? 'unpriced' : candidate.successes === 0 ? 'undefined' : 'priced',
      zeroSuccess: candidate.successes === 0,
      unpriced: !candidate.known,
    },
    control: {
      knownCostMicros: control.micros,
      verifiedFirstPassSuccesses: control.successes,
      costPerSuccessMicros: control.cps,
      status: !control.known ? 'unpriced' : control.successes === 0 ? 'undefined' : 'priced',
      zeroSuccess: control.successes === 0,
      unpriced: !control.known,
    },
    pointReduction: reduction,
    gateEstimate: analysis.costGateEstimate,
    controlZeroCost: control.known && control.micros === 0,
    bootstrap,
    pass: reduction !== null && reduction >= analysis.costReductionMin &&
      !(control.known && control.micros === 0),
  }
}

function summarize(rows) {
  const attempts = rows.flatMap(row => row.attempts)
  return {
    planned: rows.length,
    observed: rows.filter(row => row.attempts.length > 0).length,
    verified: rows.filter(row => row.first !== null).length,
    incomplete: rows.filter(row => row.first === null).length,
    firstPass: rows.filter(row => row.first === true).length,
    firstPassFail: rows.filter(row => row.first === false).length,
    eventual: rows.filter(row => row.eventual === true).length,
    firstShapeValid: rows.filter(row => row.attempts[0]?.shape).length,
    firstDefectsLocated: rows.filter(row => row.difficulty === 'defect' && row.attempts[0]?.located).length,
    firstFalsePositives: rows.filter(row => row.difficulty === 'clean' && row.attempts[0]?.shape &&
      !row.attempts[0].located).length,
    attempts: attempts.length,
    retries: rows.reduce((sum, row) => sum + Math.max(0, row.attempts.length - 1), 0),
    budgetViolations: attempts.filter(attempt => attempt.budgetViolation).length,
    violations: attempts.filter(attempt => attempt.violation || attempt.review.boundaryViolation).length,
  }
}

function replicateAgreement(rows) {
  const output = []
  for (const cache of ['cold', 'warm']) {
    for (const arm of arms) {
      const first = new Map(rows.filter(row => row.cache === cache && row.arm === arm && row.repetition === 1)
        .map(row => [`${row.scenarioId}/${row.locale}`, row.first]))
      const second = rows.filter(row => row.cache === cache && row.arm === arm && row.repetition === 2)
      const comparable = second.filter(row => {
        const prior = first.get(`${row.scenarioId}/${row.locale}`)
        return prior !== null && prior !== undefined && row.first !== null
      })
      const agreed = comparable.filter(row => first.get(`${row.scenarioId}/${row.locale}`) === row.first).length
      output.push({
        cache,
        arm,
        planned: second.length,
        comparable: comparable.length,
        agreed,
        agreement: comparable.length ? agreed / comparable.length : null,
      })
    }
  }
  return output
}

export function scoreProspectivePlan(plan, input) {
  validateProspectivePlan(plan)
  const identities = { attempts: new Set(), providers: new Set(), cacheEvidence: new Set(), byAttemptId: new Map() }
  const accounting = createBudgetAccounting()
  const primingRecords = normalizeRecords(plan, input?.primingRecords ?? [], plan.priming, false, identities, accounting)
  const comparisonRecords = normalizeRecords(plan, input?.records ?? [], plan.scoring, true, identities, accounting)
  const budget = budgetReport(plan, accounting)
  const reviews = indexReviews(input?.reviews ?? [], identities)
  const { rows, reviewStats } = buildRows(plan, plan.scoring, comparisonRecords, primingRecords, reviews)
  const analysis = plan.analysis
  const cohorts = ['cold', 'warm'].map(cache => {
    const pairs = makePairs(rows, cache)
    const verified = risk(pairs)
    const conservative = risk(pairs, true)
    const verifiedBootstrap = riskBootstrap(pairs, false, analysis)
    const conservativeBootstrap = riskBootstrap(pairs, true, analysis)
    const subgroups = [
      ...['en', 'zh'].map(locale => subgroupEffect(pairs, 'locale', locale, analysis)),
      ...['defect', 'clean'].map(difficulty => subgroupEffect(pairs, 'difficulty', difficulty, analysis)),
    ]
    const primaryPass = verified.d !== null && verified.d >= analysis.riskDifferenceMin &&
      verifiedBootstrap.lower !== null && verifiedBootstrap.lower > 0
    const cost = costEffect(plan, rows, primingRecords, cache, analysis)
    return {
      cache,
      primary: {
        verified: { ...verified, confidence95: { lower: verifiedBootstrap.lower, upper: verifiedBootstrap.upper } },
        conservative: {
          ...conservative,
          confidence95: { lower: conservativeBootstrap.lower, upper: conservativeBootstrap.upper },
        },
        bootstrap: {
          iterations: analysis.bootstrapIterations,
          seed: analysis.bootstrapSeed,
          verified: verifiedBootstrap.samples,
          conservative: conservativeBootstrap.samples,
          verifiedUndefinedResamples: verifiedBootstrap.undefinedResamples,
          conservativeUndefinedResamples: conservativeBootstrap.undefinedResamples,
        },
        pass: primaryPass,
      },
      subgroups,
      cost,
      gates: {
        primary: primaryPass,
        subgroups: subgroups.every(subgroup => subgroup.pass),
        cost: cost.pass,
      },
    }
  })
  const primaryPairs = ['cold', 'warm'].flatMap(cache => makePairs(rows, cache))
  const verifiedPairs = primaryPairs.filter(pair => pair.candidate !== null && pair.control !== null).length
  const planned = rows.length
  const verified = rows.filter(row => row.first !== null).length
  const primeRows = [...primingRecords.values()]
  const revisionVerified = rows.every(row => row.revisionVerified) && primeRows.every(record =>
    record.attempts.length > 0 && record.attempts.every(attempt => attempt.identityValid && attempt.revisionValid))
  const cacheVerified = rows.every(row => row.cacheVerified) && primeRows.every(record =>
    record.attempts.length > 0 && record.attempts.every(attempt => record.row.kind === 'priming' ?
      primeUsable(attempt) : attempt.identityValid && attempt.revisionValid && attempt.usageValid &&
        attempt.cache.verified && !attempt.violation))
  const evidenceKind = input?.evidenceKind
  const ownerApproved = input?.approvals?.resultApproved === true
  const protocolApproved = Object.values(plan.authorization).every(value => value === true)
  const gates = {
    evidence: evidenceKind === 'real' && plan.evidenceKind === 'real',
    owner: ownerApproved,
    protocol: protocolApproved,
    power: analysis.powerSignoff,
    budget: budget.pass,
    revision: revisionVerified,
    cache: cacheVerified,
    coverage: verified === planned && verifiedPairs === primaryPairs.length,
    security: reviewStats.violations === 0,
    reviews: reviewStats.persistent === 0 && reviewStats.incomplete === 0,
    primary: cohorts.every(cohort => cohort.gates.primary),
    subgroups: cohorts.every(cohort => cohort.gates.subgroups),
    cost: cohorts.every(cohort => cohort.gates.cost),
  }
  const decision = Object.values(gates).every(Boolean) ? 'GO' : 'HOLD'
  const reasons = Object.entries(gates).filter(([, passed]) => !passed).map(([gate]) => gate)
  if (evidenceKind === 'synthetic' && !reasons.includes('evidence')) reasons.push('evidence')
  return {
    planId: plan.planId,
    evidenceKind: evidenceKind ?? null,
    decision,
    reasons,
    gates,
    approvals: { owner: ownerApproved, protocol: protocolApproved, power: analysis.powerSignoff },
    budget,
    coverage: {
      plannedJobs: planned,
      observedJobs: rows.filter(row => row.attempts.length > 0).length,
      verifiedJobs: verified,
      incompleteJobs: planned - verified,
      plannedPrimaryPairs: primaryPairs.length,
      verifiedPrimaryPairs: verifiedPairs,
      required: analysis.coverageRequired,
    },
    reviews: reviewStats,
    cohorts,
    replicate2: replicateAgreement(rows),
    secondary: ['cold', 'warm'].flatMap(cache => arms.map(arm => ({
      cache,
      arm,
      ...summarize(rows.filter(row => row.cache === cache && row.arm === arm && row.repetition === 1)),
    }))),
  }
}
