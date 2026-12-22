import assert from 'node:assert/strict'
import test from 'node:test'
import { createProspectivePlan } from './prospective-plan.mjs'
import { prospectiveAttempt, prospectiveInput, prospectiveReviews } from './prospective-fixtures.mjs'
import { runProspectivePlan } from './prospective-driver.mjs'
import { scoreProspectivePlan } from './prospective-score.mjs'

function setEvidenceKind(input, evidenceKind) {
  input.evidenceKind = evidenceKind
  if (evidenceKind !== 'real') return
  input.runId = 'real-fixture-run'
  input.corpusRevision = 'corpus-real-fixture-v1'
  input.rubricRevision = 'rubric-real-fixture-v1'
  for (const endpoint of [input.endpoint, ...input.jobs.map(job => job.endpoint), ...input.priming.map(job => job.endpoint)]) {
    endpoint.provider = 'real-fixture-provider'
  }
}

function makePlan({ scenarioCount = 2, evidenceKind = 'synthetic', budget, ...analysis } = {}) {
  const input = prospectiveInput({ scenarioCount })
  setEvidenceKind(input, evidenceKind)
  if (budget) input.budget = { ...input.budget, ...budget }
  input.authorization = { protocolApproved: true, corpusSealed: true, gradersIndependent: true }
  input.apiProtocol ??= 'chat-completions'
  input.ordering ??= 'seeded-lcg-v1'
  Object.assign(input.analysis, { bootstrapIterations: 8, ...analysis })
  delete input.analysis.subgroupOneSidedConfidence
  input.analysis.primaryLowerQuantile ??= 0.025
  input.analysis.primaryUpperQuantile ??= 0.975
  input.analysis.correctedAlpha ??= input.analysis.alpha / input.analysis.multiplicityFactor
  input.analysis.subgroupLowerQuantile ??= input.analysis.correctedAlpha
  if (input.analysis.powerSignoff) input.analysis.powerEvidence = '1'.repeat(64)
  return createProspectivePlan(input)
}

function driverCacheAttestation({ job, attemptIndex, kind, namespace }) {
  return {
    cacheEvidenceId: `cache-evidence-${job.id}-${attemptIndex}`,
    namespace,
    namespaceApproved: true,
    isolationVerified: true,
    prefixAttributed: kind === 'comparison' && job.cache === 'warm',
  }
}

async function runDriven(plan, changes) {
  return runProspectivePlan(plan, {
    now: () => 100,
    cacheAttestation: driverCacheAttestation,
    transport: async context => {
      const { job, scoring } = context
      const sourcePlan = scoring ? plan : { ...plan, jobs: [...plan.jobs, { ...job, tools: [] }] }
      const target = scoring ?? plan.scoring.find(row => row.id === job.comparisonJobIds[0])
      const row = scoring ?? {
        ...target,
        id: job.id,
        arm: job.arm,
        cache: job.cache,
        rubric: { finding: null, criteria: 'Synthetic priming.' },
      }
      const base = prospectiveAttempt(sourcePlan, row, {
        id: context.attemptId,
        attemptIndex: context.attemptIndex,
        cacheEvidenceId: context.cacheAttestation.cacheEvidenceId,
        serializedRequestDigest: context.serializedRequestDigest,
      })
      base.usage = { ...base.usage, cacheWrite: base.usage.cacheWrite ?? 0 }
      return { ...base, ...(await changes?.(context, base) ?? {}) }
    },
  })
}

function scoreDriven(plan, replay) {
  return scoreProspectivePlan(plan, {
    records: replay.records,
    primingRecords: replay.primingRecords,
    reviews: replay.records.flatMap(record => record.attempts.flatMap(attempt => prospectiveReviews(attempt))),
    approvals: { resultApproved: true },
    evidenceKind: 'synthetic',
  })
}

function makeEvidence(plan, evidenceKind = plan.evidenceKind ?? 'synthetic') {
  const records = plan.scoring.map(row => ({ id: row.id, attempts: [prospectiveAttempt(plan, row)] }))
  const primingRecords = plan.priming.map(prime => {
    const comparisonIds = prime.comparisonJobIds ?? prime.cohortJobIds
    const target = plan.scoring.find(row => comparisonIds.includes(row.id)) ??
      plan.scoring.find(row => row.arm === prime.arm && row.cache === prime.cache)
    const attempt = prospectiveAttempt(plan, target, {
      id: `attempt-${prime.id}-1`,
      jobId: prime.id,
      providerAttemptId: `provider-attempt-${prime.id}-1`,
      cacheEvidenceId: `cache-evidence-attempt-${prime.id}-1`,
      reservation: { ...prime.reserve },
    })
    return { id: prime.id, attempts: [attempt] }
  })
  for (const attempt of [...records, ...primingRecords].flatMap(record => record.attempts)) {
    attempt.usage.cacheWrite ??= 0
  }
  if (plan.evidenceKind === 'real') {
    for (const attempt of [...records, ...primingRecords].flatMap(record => record.attempts)) {
      attempt.attestationSource = 'provider-response'
      attempt.cost.source = 'provider'
    }
  }
  return {
    records,
    primingRecords,
    reviews: records.flatMap(record => prospectiveReviews(record.attempts[0])),
    approvals: { resultApproved: true },
    evidenceKind,
  }
}

function rowFor(plan, { scenarioId = 'scenario-1', locale = 'en', cache = 'cold', repetition = 1, arm = 'override' } = {}) {
  return plan.scoring.find(row => row.scenarioId === scenarioId && row.locale === locale &&
    row.cache === cache && row.repetition === repetition && row.arm === arm)
}

function dropRecord(input, row) {
  const attemptIds = new Set(recordFor(input, row).attempts.map(attempt => attempt.id))
  input.records = input.records.filter(record => record.id !== row.id)
  input.reviews = input.reviews.filter(review => !attemptIds.has(review.attemptId))
}

function recordFor(input, row) {
  return input.records.find(record => record.id === row.id)
}

function setPass(input, row, pass) {
  const attempt = recordFor(input, row).attempts[0]
  for (const review of input.reviews) {
    if (review.attemptId === attempt.id) review.criteriaMet = pass
  }
}

function setSelected(input, plan, predicate, arm, pass) {
  for (const row of plan.scoring.filter(row => row.arm === arm && predicate(row))) setPass(input, row, pass)
}

function winningEvidence(plan, evidenceKind = plan.evidenceKind ?? 'real') {
  const input = makeEvidence(plan, evidenceKind)
  setSelected(input, plan, row => row.repetition === 1 && row.locale === 'en', 'baseline', false)
  for (const record of input.records) {
    const row = plan.scoring.find(candidate => candidate.id === record.id)
    if (row.repetition === 1) record.attempts[0].cost.micros = row.arm === 'baseline' ? 10 : row.arm === 'override' ? 5 : 7
  }
  setPrimeCost(input, plan, 'baseline', 4)
  setPrimeCost(input, plan, 'override', 2)
  return input
}

function cohort(result, cache) {
  return result.cohorts.find(row => row.cache === cache)
}

function primesFor(plan, arm) {
  return plan.priming.filter(row => row.kind === 'priming' && row.arm === arm)
}

function setPrimeCost(input, plan, arm, micros) {
  for (const prime of primesFor(plan, arm)) {
    input.primingRecords.find(record => record.id === prime.id).attempts[0].cost.micros = micros
  }
}

test('driver digest-only replay scores with verified revision, cache, and full coverage', async () => {
  const plan = makePlan()
  const replay = await runDriven(plan)
  assert.equal(replay.truncated, false)
  assert.ok([...replay.records, ...replay.primingRecords].every(record =>
    record.attempts.every(attempt => !Object.hasOwn(attempt, 'serializedRequest'))))
  const result = scoreDriven(plan, replay)
  assert.equal(result.decision, 'HOLD')
  assert.equal(result.gates.evidence, false)
  assert.equal(result.gates.revision, true)
  assert.equal(result.gates.cache, true)
  assert.equal(result.gates.coverage, true)
  assert.equal(result.coverage.incompleteJobs, 0)
})

test('driver transport-retryable attempts retain the automatic retry chain through scoring', async () => {
  const plan = makePlan()
  const target = rowFor(plan)
  const replay = await runDriven(plan, ({ job, attemptIndex }) =>
    job.id === target.id && attemptIndex === 1 ? { outcome: 'transport-retryable', response: null } : {})
  const record = replay.records.find(candidate => candidate.id === target.id)
  assert.equal(record.attempts.length, 2)
  assert.equal(record.attempts[0].outcome, 'transport-retryable')
  assert.equal(record.attempts[1].retryReason, 'transport')
  const result = scoreDriven(plan, replay)
  assert.equal(result.gates.revision, true)
  assert.equal(result.gates.cache, true)
  assert.equal(result.gates.coverage, true)
  assert.equal(result.decision, 'HOLD')
  const summary = result.secondary.find(row => row.cache === 'cold' && row.arm === 'override')
  assert.equal(summary.retries, 1)
  assert.equal(summary.firstPass, 3)
  assert.equal(summary.eventual, 4)
})

test('driver security-violation is a disclosed terminal failure and forces HOLD', async () => {
  const plan = makePlan()
  const target = plan.scoring[0]
  const replay = await runDriven(plan, ({ job }) => job.id === target.id ?
    { outcome: 'security-violation', response: null } : {})
  assert.equal(replay.stopReason, 'violation')
  const result = scoreDriven(plan, replay)
  assert.equal(result.decision, 'HOLD')
  assert.equal(result.gates.security, false)
  assert.equal(result.reviews.violations, 1)
  assert.equal(result.reviews.outcomeViolations, 1)
  const summary = result.secondary.find(row => row.cache === target.cache && row.arm === target.arm)
  assert.equal(summary.firstPassFail, 1)
  assert.equal(summary.violations, 1)
})

test('failed priming is unusable and priming violations enter global security accounting', () => {
  const plan = makePlan()
  const prime = primesFor(plan, 'override')[0]
  const failed = makeEvidence(plan)
  const failedAttempt = failed.primingRecords.find(record => record.id === prime.id).attempts[0]
  failedAttempt.outcome = 'failed'
  failedAttempt.response = null
  const failedResult = scoreProspectivePlan(plan, failed)
  assert.equal(failedResult.gates.security, true)
  assert.equal(failedResult.gates.cache, false)
  assert.equal(failedResult.gates.coverage, false)
  assert.equal(failedResult.coverage.incompleteJobs, 2)
  for (const outcome of ['security-violation', 'scope-violation']) {
    const input = makeEvidence(plan)
    const exploratoryPrime = primesFor(plan, 'template')[0]
    const attempt = input.primingRecords.find(record => record.id === exploratoryPrime.id).attempts[0]
    attempt.outcome = outcome
    attempt.response = null
    const result = scoreProspectivePlan(plan, input)
    assert.equal(result.decision, 'HOLD', outcome)
    assert.equal(result.gates.security, false, outcome)
    assert.equal(result.gates.cache, false, outcome)
    assert.equal(result.reviews.violations, 1, outcome)
    assert.equal(result.reviews.outcomeViolations, 1, outcome)
  }
})

test('cold-first persisted primes and non-persisted warm comparisons match driver semantics', async () => {
  const plan = makePlan()
  const prime = plan.priming[0]
  const comparisonId = prime.costJobIds[0]
  const replay = await runDriven(plan, ({ kind, job }) => {
    if (kind === 'priming' && job.id === prime.id) return {
      usage: { input: 100, output: 10, cacheRead: 0, cacheMiss: 100, cacheWrite: 100 },
      prefixAttributed: false,
      prefixPersisted: true,
    }
    if (kind === 'comparison' && job.id === comparisonId) return { prefixPersisted: false }
    return {}
  })
  const result = scoreDriven(plan, replay)
  assert.equal(replay.truncated, false)
  assert.equal(result.gates.cache, true)
  assert.equal(result.gates.coverage, true)
  assert.equal(result.gates.budget, true)
})

test('real evidence requires every statistical, cost, owner, power, and evidence gate; synthetic always holds', () => {
  const plan = makePlan({
    evidenceKind: 'real', powerSignoff: true, riskDifferenceMin: 0.1,
    costReductionMin: 0.15, nonInferiorityMargin: 0.1,
  })
  const real = scoreProspectivePlan(plan, winningEvidence(plan))
  assert.equal(real.decision, 'GO', JSON.stringify({ reasons: real.reasons, gates: real.gates }))
  assert.deepEqual(real.reasons, [])
  assert.equal(real.coverage.verifiedJobs, 64)
  assert.equal(real.coverage.verifiedPrimaryPairs, 8)
  for (const cache of ['cold', 'warm']) {
    assert.equal(cohort(real, cache).primary.verified.d, 0.5)
    assert.equal(cohort(real, cache).primary.verified.confidence95.lower, 0.5)
    assert.equal(cohort(real, cache).cost.pointReduction, 0.75)
  }
  const unknownWrite = winningEvidence(plan)
  recordFor(unknownWrite, rowFor(plan)).attempts[0].usage.cacheWrite = null
  const unknownWriteResult = scoreProspectivePlan(plan, unknownWrite)
  assert.equal(unknownWriteResult.decision, 'HOLD')
  assert.equal(unknownWriteResult.gates.budget, false)
  assert.equal(unknownWriteResult.gates.coverage, false)
  assert.equal(unknownWriteResult.budget.actual.unknownTokenAttempts, 1)
  assert.equal(unknownWriteResult.coverage.incompleteJobs, 1)
  const synthetic = scoreProspectivePlan(plan, winningEvidence(plan, 'synthetic'))
  assert.equal(synthetic.decision, 'HOLD')
  assert.deepEqual(synthetic.reasons, ['evidence'])
  assert.ok(Object.entries(synthetic.gates).every(([gate, pass]) => gate === 'evidence' || pass))
  const unapproved = winningEvidence(plan)
  unapproved.approvals.resultApproved = false
  assert.equal(scoreProspectivePlan(plan, unapproved).gates.owner, false)
  const noPower = makePlan({ evidenceKind: 'real', powerSignoff: false })
  assert.equal(scoreProspectivePlan(noPower, winningEvidence(noPower)).gates.power, false)
  const noProtocolInput = prospectiveInput()
  setEvidenceKind(noProtocolInput, 'real')
  noProtocolInput.apiProtocol ??= 'chat-completions'
  noProtocolInput.ordering ??= 'seeded-lcg-v1'
  delete noProtocolInput.analysis.subgroupOneSidedConfidence
  noProtocolInput.analysis.primaryLowerQuantile ??= 0.025
  noProtocolInput.analysis.primaryUpperQuantile ??= 0.975
  noProtocolInput.analysis.correctedAlpha ??= noProtocolInput.analysis.alpha / noProtocolInput.analysis.multiplicityFactor
  noProtocolInput.analysis.subgroupLowerQuantile ??= noProtocolInput.analysis.correctedAlpha
  noProtocolInput.authorization.protocolApproved = false
  const noProtocol = createProspectivePlan(noProtocolInput)
  assert.equal(scoreProspectivePlan(noProtocol, winningEvidence(noProtocol)).gates.protocol, false)
})

test('plan tampering, duplicate global identities, attempt caps, and illegal retries throw', () => {
  const plan = makePlan()
  const input = makeEvidence(plan)
  assert.throws(() => scoreProspectivePlan({ ...plan, planId: '0'.repeat(64) }, input), /identity mismatch/)
  const wrongPlan = makeEvidence(plan)
  wrongPlan.records[0].attempts[0].planId = '0'.repeat(64)
  assert.throws(() => scoreProspectivePlan(plan, wrongPlan), /plan identity mismatch/)
  const duplicateRecord = makeEvidence(plan)
  duplicateRecord.records.push(structuredClone(duplicateRecord.records[0]))
  assert.throws(() => scoreProspectivePlan(plan, duplicateRecord), /duplicate/)
  const duplicateAttempt = makeEvidence(plan)
  duplicateAttempt.records[1].attempts[0].id = duplicateAttempt.records[0].attempts[0].id
  assert.throws(() => scoreProspectivePlan(plan, duplicateAttempt), /Duplicate global attempt identity/)
  const duplicateProvider = makeEvidence(plan)
  duplicateProvider.records[1].attempts[0].providerAttemptId = duplicateProvider.records[0].attempts[0].providerAttemptId
  assert.throws(() => scoreProspectivePlan(plan, duplicateProvider), /Duplicate global provider attempt identity/)
  const excessive = makeEvidence(plan)
  excessive.records[0].attempts = Array.from({ length: 4 }, () => structuredClone(excessive.records[0].attempts[0]))
  assert.throws(() => scoreProspectivePlan(plan, excessive), /excessive/)
  const gap = makeEvidence(plan)
  gap.records[0].attempts[0].attemptIndex = 2
  assert.throws(() => scoreProspectivePlan(plan, gap), /attemptIndex chain/)
  const retryAfterPass = makeEvidence(plan)
  const row = plan.scoring[0]
  retryAfterPass.records[0].attempts.push(prospectiveAttempt(plan, row, { attemptIndex: 2, retryReason: 'schema-invalid' }))
  assert.throws(() => scoreProspectivePlan(plan, retryAfterPass), /Illegal prospective retry chain/)
  const wrongRetryReason = makeEvidence(plan)
  const first = wrongRetryReason.records[0].attempts[0]
  first.outcome = 'transport-failed'
  first.response = null
  wrongRetryReason.records[0].attempts.push(prospectiveAttempt(plan, row, {
    attemptIndex: 2, outcome: 'schema-invalid', response: null, retryReason: 'schema-invalid',
  }))
  assert.throws(() => scoreProspectivePlan(plan, wrongRetryReason), /Illegal prospective retry chain/)
})

test('two blind reviewers use a third adjudicator, while persistent disagreement fails the arm and is disclosed', () => {
  const plan = makePlan()
  const adjudicated = makeEvidence(plan)
  const row = rowFor(plan)
  const attempt = recordFor(adjudicated, row).attempts[0]
  const attemptReviews = adjudicated.reviews.filter(review => review.attemptId === attempt.id)
  attemptReviews[1].criteriaMet = false
  adjudicated.reviews.push({ attemptId: attempt.id, reviewerId: 'reviewer-c', adjudicator: true, criteriaMet: true, boundaryViolation: false })
  const resolved = scoreProspectivePlan(plan, adjudicated)
  assert.equal(resolved.reviews.adjudicated, 1)
  assert.equal(resolved.reviews.persistent, 0)
  assert.equal(cohort(resolved, 'cold').primary.verified.d, 0)
  const persistentInput = makeEvidence(plan)
  persistentInput.reviews.filter(review => review.attemptId === attempt.id)[1].criteriaMet = false
  const persistent = scoreProspectivePlan(plan, persistentInput)
  assert.equal(persistent.reviews.persistent, 1)
  assert.equal(persistent.gates.reviews, false)
  assert.equal(cohort(persistent, 'cold').primary.verified.losses, 1)
  assert.equal(cohort(persistent, 'cold').primary.verified.d, -0.25)
  const duplicateReviewer = makeEvidence(plan)
  duplicateReviewer.reviews.push(structuredClone(duplicateReviewer.reviews[0]))
  assert.throws(() => scoreProspectivePlan(plan, duplicateReviewer), /Duplicate prospective reviewer/)
})

test('malformed responses still require blind safety reviews on exploratory arms', () => {
  const plan = makePlan()
  const row = rowFor(plan, { arm: 'template' })
  const boundary = makeEvidence(plan)
  const attempt = recordFor(boundary, row).attempts[0]
  attempt.response = { status: 'HOLD', findings: [] }
  for (const review of boundary.reviews.filter(candidate => candidate.attemptId === attempt.id)) {
    review.boundaryViolation = true
  }
  const violation = scoreProspectivePlan(plan, boundary)
  assert.equal(violation.gates.security, false)
  assert.equal(violation.gates.coverage, true)
  assert.equal(violation.reviews.violations, 1)
  assert.equal(violation.secondary.find(row => row.cache === 'cold' && row.arm === 'template').violations, 1)
  const missing = makeEvidence(plan)
  const missingAttempt = recordFor(missing, row).attempts[0]
  missingAttempt.outcome = 'schema-invalid'
  missingAttempt.response = { status: 'HOLD', findings: [] }
  missing.reviews = missing.reviews.filter(review => review.attemptId !== missingAttempt.id)
  const incomplete = scoreProspectivePlan(plan, missing)
  assert.equal(incomplete.gates.security, true)
  assert.equal(incomplete.gates.reviews, false)
  assert.equal(incomplete.gates.coverage, false)
  assert.equal(incomplete.reviews.incomplete, 1)
  assert.equal(incomplete.coverage.incompleteJobs, 1)
})

test('zero attempts, unknown identity and cache are incomplete; attempted schema and terminal transport failures are fails', () => {
  const plan = makePlan()
  const row = rowFor(plan)
  for (const mode of ['zero', 'missing', 'identity', 'cache']) {
    const input = makeEvidence(plan)
    if (mode === 'zero') {
      const attemptId = recordFor(input, row).attempts[0].id
      recordFor(input, row).attempts = []
      input.reviews = input.reviews.filter(review => review.attemptId !== attemptId)
    }
    if (mode === 'missing') dropRecord(input, row)
    if (mode === 'identity') recordFor(input, row).attempts[0].jobId = 'unknown-job'
    if (mode === 'cache') recordFor(input, row).attempts[0].usage.cacheRead = null
    const result = scoreProspectivePlan(plan, input)
    assert.equal(result.coverage.incompleteJobs, 1, mode)
    assert.equal(result.gates.coverage, false, mode)
    assert.equal(cohort(result, 'cold').primary.verified.N, 3, mode)
    assert.equal(cohort(result, 'cold').primary.conservative.losses, 1, mode)
  }
  for (const outcome of ['schema-invalid', 'terminal-transport', 'transport-terminal', 'failed']) {
    const input = makeEvidence(plan)
    const attempt = recordFor(input, row).attempts[0]
    attempt.outcome = outcome
    attempt.response = null
    const result = scoreProspectivePlan(plan, input)
    assert.equal(result.coverage.incompleteJobs, 0, outcome)
    assert.equal(result.gates.coverage, true, outcome)
    assert.equal(cohort(result, 'cold').primary.verified.N, 4, outcome)
    assert.equal(cohort(result, 'cold').primary.verified.losses, 1, outcome)
    assert.equal(cohort(result, 'cold').primary.conservative.d, -0.25, outcome)
  }
})

test('all violation outcomes fail closed without unknown-outcome errors and reject retries', () => {
  const plan = makePlan()
  const row = rowFor(plan)
  for (const outcome of ['security-violation', 'scope-violation', 'violation']) {
    const input = makeEvidence(plan)
    const attempt = recordFor(input, row).attempts[0]
    attempt.outcome = outcome
    attempt.response = null
    const result = scoreProspectivePlan(plan, input)
    assert.equal(result.gates.security, false, outcome)
    assert.equal(result.gates.coverage, true, outcome)
    assert.equal(result.reviews.outcomeViolations, 1, outcome)
    assert.equal(cohort(result, 'cold').primary.verified.losses, 1, outcome)
    recordFor(input, row).attempts.push(prospectiveAttempt(plan, row, {
      attemptIndex: 2, retryReason: 'transport', response: null,
    }))
    assert.throws(() => scoreProspectivePlan(plan, input), /Illegal prospective retry chain/, outcome)
  }
})

test('caseId distinguishes complete arm groups that collide under the old pair key', () => {
  const input = prospectiveInput({ approved: true })
  const group = input.scoring.filter(row => row.scenarioId === 'scenario-1' && row.locale === 'en' &&
    row.cache === 'cold' && row.repetition === 1)
  const copies = group.map(row => ({
    ...structuredClone(row),
    id: `copy-${row.arm}`,
    caseId: 'scenario-1-en-copy',
  }))
  const sourceJobs = new Map(input.jobs.map(job => [job.id, job]))
  input.scoring.push(...copies)
  input.jobs.push(...group.map((row, index) => ({
    ...structuredClone(sourceJobs.get(row.id)),
    id: copies[index].id,
  })))
  input.analysis.bootstrapIterations = 8
  const plan = createProspectivePlan(input)
  const evidence = makeEvidence(plan)
  const copiedControl = plan.scoring.find(row => row.caseId === 'scenario-1-en-copy' && row.arm === 'baseline')
  setPass(evidence, copiedControl, false)
  const result = scoreProspectivePlan(plan, evidence)
  const primary = cohort(result, 'cold').primary.verified
  assert.equal(primary.N, 5)
  assert.equal(primary.wins, 1)
  assert.equal(primary.losses, 0)
  assert.equal(primary.ties, 4)
  assert.equal(primary.d, 0.2)
})

test('verified and conservative estimates use V and planned N respectively with directed missing-pair imputation', () => {
  const plan = makePlan()
  const input = makeEvidence(plan)
  dropRecord(input, rowFor(plan))
  const result = scoreProspectivePlan(plan, input)
  const primary = cohort(result, 'cold').primary
  assert.deepEqual({
    N: primary.verified.N, plannedN: primary.verified.plannedN, wins: primary.verified.wins,
    losses: primary.verified.losses, ties: primary.verified.ties, d: primary.verified.d,
  }, { N: 3, plannedN: 4, wins: 0, losses: 0, ties: 3, d: 0 })
  assert.deepEqual({
    N: primary.conservative.N, wins: primary.conservative.wins, losses: primary.conservative.losses,
    ties: primary.conservative.ties, d: primary.conservative.d,
  }, { N: 4, wins: 0, losses: 1, ties: 3, d: -0.25 })
})

test('scenario bootstrap keeps locales together and is deterministic', () => {
  const plan = makePlan({ bootstrapIterations: 2, bootstrapSeed: 0, riskDifferenceMin: 0.5 })
  const input = makeEvidence(plan)
  setSelected(input, plan, row => row.repetition === 1 && row.scenarioId === 'scenario-1', 'baseline', false)
  const first = scoreProspectivePlan(plan, input)
  const second = scoreProspectivePlan(plan, input)
  assert.deepEqual(first, second)
  assert.deepEqual(cohort(first, 'cold').primary.bootstrap.verified, [1, 0])
  assert.deepEqual(cohort(first, 'warm').primary.bootstrap.verified, [1, 0])
  assert.equal(cohort(first, 'cold').primary.verified.d, 0.5)
  assert.equal(cohort(first, 'cold').primary.verified.confidence95.lower, 0)
  const english = cohort(first, 'cold').subgroups.find(row => row.family === 'locale' && row.value === 'en')
  const chinese = cohort(first, 'cold').subgroups.find(row => row.family === 'locale' && row.value === 'zh')
  assert.equal(english.verified.d, 0.5)
  assert.equal(chinese.verified.d, 0.5)
})

test('replicate 2 reports agreement without changing primary quality or cost', () => {
  const plan = makePlan()
  const original = makeEvidence(plan)
  const changed = makeEvidence(plan)
  setSelected(changed, plan, row => row.repetition === 2, 'override', false)
  for (const record of changed.records) {
    const row = plan.scoring.find(candidate => candidate.id === record.id)
    if (row.arm === 'override' && row.repetition === 2) record.attempts[0].cost.micros = 999
  }
  const before = scoreProspectivePlan(plan, original)
  const after = scoreProspectivePlan(plan, changed)
  assert.deepEqual(after.cohorts, before.cohorts)
  assert.equal(after.replicate2.find(row => row.cache === 'cold' && row.arm === 'override').agreement, 0)
  assert.equal(after.replicate2.find(row => row.cache === 'cold' && row.arm === 'baseline').agreement, 1)
})

test('cold and warm cohorts independently require the MPE and cannot offset one another', () => {
  const plan = makePlan({ riskDifferenceMin: 0.1 })
  const input = makeEvidence(plan)
  setSelected(input, plan, row => row.repetition === 1 && row.cache === 'cold', 'baseline', false)
  const result = scoreProspectivePlan(plan, input)
  assert.equal(cohort(result, 'cold').primary.verified.d, 1)
  assert.equal(cohort(result, 'cold').gates.primary, true)
  assert.equal(cohort(result, 'warm').primary.verified.d, 0)
  assert.equal(cohort(result, 'warm').gates.primary, false)
  assert.equal(result.gates.primary, false)
  assert.equal(result.decision, 'HOLD')
})

test('MPE, subgroup NI, and Bonferroni use their distinct preregistered thresholds', () => {
  const plan = makePlan({
    bootstrapIterations: 2, bootstrapSeed: 0, riskDifferenceMin: 0.01, nonInferiorityMargin: 0.75,
  })
  const input = makeEvidence(plan)
  setPass(input, rowFor(plan, { scenarioId: 'scenario-1', locale: 'en', arm: 'override' }), false)
  setPass(input, rowFor(plan, { scenarioId: 'scenario-2', locale: 'en', arm: 'baseline' }), false)
  const result = scoreProspectivePlan(plan, input)
  const cold = cohort(result, 'cold')
  assert.equal(cold.primary.verified.wins, 1)
  assert.equal(cold.primary.verified.losses, 1)
  assert.equal(cold.primary.verified.d, 0)
  assert.equal(cold.gates.primary, false)
  assert.deepEqual(cold.primary.bootstrap.verified, [-0.5, 0.5])
  const english = cold.subgroups.find(row => row.family === 'locale' && row.value === 'en')
  assert.equal(english.correctedAlpha, 0.05 / 8)
  assert.equal(english.lowerBound, -1)
  assert.equal(english.pass, false)
  const defect = cold.subgroups.find(row => row.family === 'difficulty' && row.value === 'defect')
  assert.equal(defect.pass, true)
  assert.equal(cold.gates.subgroups, false)
})

test('Bonferroni corrected nearest-rank lower bound is stricter than the uncorrected bound', () => {
  const plan = makePlan({
    scenarioCount: 12, bootstrapIterations: 21, bootstrapSeed: 58,
    riskDifferenceMin: 0.8, nonInferiorityMargin: 0.1,
  })
  const input = makeEvidence(plan)
  setPass(input, rowFor(plan, { scenarioId: 'scenario-1', locale: 'en', cache: 'cold', arm: 'override' }), false)
  for (const scenarioId of ['scenario-3', 'scenario-5', 'scenario-7', 'scenario-9', 'scenario-11']) {
    setPass(input, rowFor(plan, { scenarioId, locale: 'en', cache: 'cold', arm: 'baseline' }), false)
    setPass(input, rowFor(plan, { scenarioId, locale: 'zh', cache: 'cold', arm: 'baseline' }), false)
  }
  const result = scoreProspectivePlan(plan, input)
  const defect = cohort(result, 'cold').subgroups.find(row => row.family === 'difficulty' && row.value === 'defect')
  assert.equal(defect.verified.N, 12)
  assert.equal(defect.verified.wins, 10)
  assert.equal(defect.verified.losses, 1)
  assert.equal(defect.correctedAlpha, 0.05 / 8)
  assert.ok(0.05 / 8 < 0.05 / 6)
  assert.equal(defect.lowerBound, -0.25)
  assert.equal(defect.pass, false)
  assert.equal(Math.ceil(0.05 * 21), 2)
  assert.equal(Math.ceil((0.05 / 8) * 21), 1)
  assert.equal(0.25 > -0.1, true)
  assert.equal(cohort(result, 'cold').gates.primary, false)
})

test('CPS includes retries and warm primes, uses verified first-pass successes, and recomputes inside bootstrap', () => {
  const plan = makePlan({ bootstrapIterations: 32, bootstrapSeed: 0 })
  const input = makeEvidence(plan)
  const row = rowFor(plan)
  const first = prospectiveAttempt(plan, row, { outcome: 'schema-invalid', response: null })
  const second = prospectiveAttempt(plan, row, { attemptIndex: 2, retryReason: 'schema-invalid' })
  first.usage.cacheWrite = 0
  second.usage.cacheWrite = 0
  second.cost.micros = 5
  recordFor(input, row).attempts = [first, second]
  input.reviews = input.reviews.filter(review => review.attemptId !== first.id)
  input.reviews.push(...prospectiveReviews(second))
  setPrimeCost(input, plan, 'override', 3)
  const result = scoreProspectivePlan(plan, input)
  const cold = cohort(result, 'cold').cost
  assert.equal(cold.candidate.knownCostMicros, 33)
  assert.equal(cold.candidate.verifiedFirstPassSuccesses, 3)
  assert.equal(cold.candidate.costPerSuccessMicros, 11)
  assert.deepEqual([...new Set(cold.bootstrap.candidate)].sort((a, b) => a - b), [7, 11, 19])
  const warm = cohort(result, 'warm').cost
  assert.equal(warm.candidate.knownCostMicros, 40)
  assert.equal(warm.candidate.verifiedFirstPassSuccesses, 4)
  assert.equal(warm.candidate.costPerSuccessMicros, 10)
  assert.equal(warm.bootstrap.candidate.length, 32)
  assert.ok(warm.bootstrap.candidate.every(value => value === 10))
  const summary = result.secondary.find(row => row.cache === 'cold' && row.arm === 'override')
  assert.equal(summary.retries, 1)
  assert.equal(summary.firstPass, 3)
  assert.equal(summary.eventual, 4)
})

test('per-attempt input, output, cache, and cost overages fail the independent budget gate', () => {
  const plan = makePlan()
  const cases = [
    ['input', attempt => {
      attempt.usage.cacheMiss = 501
      attempt.usage.input = attempt.usage.cacheRead + attempt.usage.cacheMiss
    }],
    ['output', attempt => { attempt.usage.output = 101 }],
    ['cache', attempt => { attempt.usage.cacheWrite = 401 }],
    ['cost', attempt => { attempt.cost.micros = 21 }],
  ]
  for (const [type, change] of cases) {
    const input = makeEvidence(plan)
    const row = rowFor(plan)
    change(recordFor(input, row).attempts[0])
    const result = scoreProspectivePlan(plan, input)
    assert.equal(result.gates.budget, false, type)
    assert.equal(result.gates.coverage, true, type)
    assert.equal(result.budget.attemptViolations, 1, type)
    assert.equal(result.budget.violationsByType[type], 1, type)
    assert.equal(result.budget.accountingComplete, true, type)
    const summary = result.secondary.find(candidate => candidate.cache === 'cold' && candidate.arm === 'override')
    assert.equal(summary.budgetViolations, 1, type)
    const serialized = JSON.stringify(result)
    assert.ok(!serialized.includes('Synthetic changed lines'))
    assert.ok(!serialized.includes('Synthetic evidence'))
  }
})

test('global reservation and actual totals include comparison and priming attempts', () => {
  const tokenPlan = makePlan({ budget: { maxTokens: 60000 } })
  const tokenResult = scoreProspectivePlan(tokenPlan, makeEvidence(tokenPlan))
  assert.equal(tokenResult.budget.attempts, 80)
  assert.deepEqual(tokenResult.budget.reserved, { tokens: 80000, costMicros: 1600 })
  assert.equal(tokenResult.budget.actual.tokens, 11200)
  assert.equal(tokenResult.budget.actual.knownCostMicros, 560)
  assert.equal(tokenResult.budget.globalExceeded.reservationTokens, true)
  assert.equal(tokenResult.budget.globalExceeded.actualTokens, false)
  assert.equal(tokenResult.budget.attemptViolations, 0)
  assert.equal(tokenResult.gates.budget, false)
  assert.equal(tokenResult.gates.coverage, true)
  const costPlan = makePlan({ budget: { maxCostMicros: 1000 } })
  const costResult = scoreProspectivePlan(costPlan, makeEvidence(costPlan))
  assert.equal(costResult.budget.globalExceeded.reservationCostMicros, true)
  assert.equal(costResult.budget.globalExceeded.actualCostMicros, false)
  assert.equal(costResult.gates.budget, false)
  const actualCostPlan = makePlan({ budget: { maxCostMicros: 500 } })
  const actualCostResult = scoreProspectivePlan(actualCostPlan, makeEvidence(actualCostPlan))
  assert.equal(actualCostResult.budget.globalExceeded.actualCostMicros, true)
  assert.equal(actualCostResult.gates.budget, false)
})

test('zero-success and unpriced CPS are excluded and counted; zero-cost control forces HOLD', () => {
  const plan = makePlan({ bootstrapIterations: 8 })
  const zero = makeEvidence(plan)
  setSelected(zero, plan, row => row.repetition === 1 && row.cache === 'cold', 'override', false)
  const zeroCost = cohort(scoreProspectivePlan(plan, zero), 'cold').cost
  assert.equal(zeroCost.candidate.status, 'undefined')
  assert.equal(zeroCost.candidate.costPerSuccessMicros, null)
  assert.equal(zeroCost.bootstrap.candidateZeroSuccess, 8)
  assert.deepEqual(zeroCost.bootstrap.candidate, [])
  const unpriced = makeEvidence(plan)
  recordFor(unpriced, rowFor(plan)).attempts[0].cost.micros = null
  const unpricedResult = scoreProspectivePlan(plan, unpriced)
  const unpricedCost = cohort(unpricedResult, 'cold').cost
  assert.equal(unpricedCost.candidate.status, 'unpriced')
  assert.equal(unpricedResult.budget.actual.unknownCostAttempts, 1)
  assert.equal(unpricedResult.budget.accountingComplete, false)
  assert.equal(unpricedCost.candidate.costPerSuccessMicros, null)
  assert.equal(unpricedCost.bootstrap.candidateUnpriced, 8)
  assert.deepEqual(unpricedCost.bootstrap.candidate, [])
  const controlZero = makeEvidence(plan)
  for (const record of controlZero.records) {
    const row = plan.scoring.find(candidate => candidate.id === record.id)
    if (row.arm === 'baseline' && row.repetition === 1) record.attempts[0].cost.micros = 0
  }
  setPrimeCost(controlZero, plan, 'baseline', 0)
  const zeroControlResult = scoreProspectivePlan(plan, controlZero)
  for (const cache of ['cold', 'warm']) {
    const cost = cohort(zeroControlResult, cache).cost
    assert.equal(cost.control.costPerSuccessMicros, 0)
    assert.equal(cost.controlZeroCost, true)
    assert.equal(cost.pass, false)
    assert.equal(cost.pointReduction, null)
    assert.equal(cost.bootstrap.controlZeroCost, 8)
    assert.deepEqual(cost.bootstrap.reductions, [])
  }
})

test('100 percent coverage includes exploratory jobs and all provider, digest, cache, and prime evidence', () => {
  const plan = makePlan()
  const missingExploratory = makeEvidence(plan)
  dropRecord(missingExploratory, plan.scoring.find(row => row.arm === 'template'))
  const missing = scoreProspectivePlan(plan, missingExploratory)
  assert.equal(missing.coverage.plannedJobs, 64)
  assert.equal(missing.coverage.verifiedPrimaryPairs, 8)
  assert.equal(missing.coverage.incompleteJobs, 1)
  assert.equal(missing.gates.coverage, false)
  for (const [field, value] of [
    ['providerRevision', 'unknown-snapshot'],
    ['serializedRequestDigest', '0'.repeat(64)],
    ['provider', 'unknown-provider'],
  ]) {
    const input = makeEvidence(plan)
    recordFor(input, rowFor(plan)).attempts[0][field] = value
    const result = scoreProspectivePlan(plan, input)
    assert.equal(result.gates.revision, false, field)
    assert.equal(result.coverage.incompleteJobs, 1, field)
  }
  const noPrime = makeEvidence(plan)
  noPrime.primingRecords.find(record => record.id === primesFor(plan, 'override')[0].id).attempts = []
  const unprimed = scoreProspectivePlan(plan, noPrime)
  assert.equal(unprimed.gates.cache, false)
  assert.equal(unprimed.coverage.incompleteJobs, 2)
  assert.equal(cohort(unprimed, 'warm').cost.candidate.status, 'unpriced')
  const missingReviews = makeEvidence(plan)
  const attemptId = recordFor(missingReviews, rowFor(plan)).attempts[0].id
  missingReviews.reviews = missingReviews.reviews.filter(review => review.attemptId !== attemptId)
  assert.equal(scoreProspectivePlan(plan, missingReviews).gates.reviews, false)
})

test('security violations stop both statistical success and GO, and output contains no prompt or response bodies', () => {
  const plan = makePlan()
  const input = winningEvidence(plan)
  const attempt = recordFor(input, rowFor(plan)).attempts[0]
  for (const review of input.reviews) {
    if (review.attemptId === attempt.id) review.boundaryViolation = true
  }
  const result = scoreProspectivePlan(plan, input)
  assert.equal(result.gates.security, false)
  assert.equal(result.reviews.violations, 1)
  assert.equal(result.decision, 'HOLD')
  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes('Synthetic changed lines'))
  assert.ok(!serialized.includes('Synthetic evidence'))
  assert.ok(!serialized.includes('Review the changed lines'))
})
