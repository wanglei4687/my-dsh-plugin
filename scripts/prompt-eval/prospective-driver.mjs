import { createHash } from 'node:crypto'
import { validateProspectivePlan, verifyObservedCache } from './prospective-plan.mjs'
import { validReviewResponse } from './registry.mjs'

const attemptIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/
const digestPattern = /^[a-f0-9]{64}$/
const tokenPattern = /^[\w.:/@-]{1,256}$/
const usageFields = ['input', 'output', 'cacheRead', 'cacheMiss', 'cacheWrite']
const attemptFields = [
  'id', 'planId', 'jobId', 'attemptIndex', 'providerAttemptId', 'attestationSource', 'serializedRequestDigest',
  'api', 'provider', 'model', 'providerRevision', 'effort', 'outcome', 'retryReason', 'response', 'usage',
  'cacheNamespace', 'cacheEvidenceId', 'prefixAttributed', 'prefixPersisted', 'isolationVerified',
  'allInputMissesVerified', 'latencyMs', 'cost', 'reservation', 'violation', 'securityViolation', 'scopeViolation',
]
const measurement = value => Number.isSafeInteger(value) && value >= 0
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const exactReservation = value => plain(value) && Reflect.ownKeys(value).length === 2 &&
  measurement(value.tokens) && measurement(value.costMicros)

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

function namespaceFor(plan, job, scoring, attemptIndex) {
  return job.cache === 'cold' ? `${plan.cachePolicy.namespace}/${job.id}/${attemptIndex}` :
    `${plan.cachePolicy.namespace}/${scoring.arm}/${sha256(job.prompt)}`
}

function createSerializedRequest(plan, job, scoring, namespace) {
  return freeze({
    api: plan.apiProtocol,
    model: job.endpoint.model,
    effort: job.endpoint.effort,
    prompt: job.prompt,
    tools: [...(job.tools ?? [])],
    cacheNamespace: namespace,
    seed: scoring.seed,
    maxOutputTokens: job.tokenBudget.outputTokens,
  })
}

function isViolation(attempt) {
  return attempt.violation === true || attempt.securityViolation === true || attempt.scopeViolation === true ||
    ['violation', 'security-violation', 'scope-violation'].includes(attempt.outcome)
}

function nextRetryReason(previous) {
  if (!previous) return null
  if (previous.outcome === 'transport-retryable') return 'transport'
  return previous.attemptIndex === 1 && previous.outcome === 'completed' &&
    !validReviewResponse(previous.response) ? 'schema-invalid' : null
}

function validateAttempt(attempt, expected, globalIds, providerIds) {
  if (attempt.providerRevision !== expected.job.endpoint.providerRevision) return 'provider-revision-mismatch'
  if (typeof attempt.serializedRequestDigest !== 'string' || !digestPattern.test(attempt.serializedRequestDigest) ||
      attempt.serializedRequestDigest !== expected.requestDigest) return 'request-digest-mismatch'
  const attestationSource = expected.plan.evidenceKind === 'synthetic' ? 'synthetic-transport' : 'provider-response'
  if (typeof attempt.id !== 'string' || !attemptIdPattern.test(attempt.id) ||
      attempt.id !== expected.attemptId || globalIds.has(attempt.id) ||
      attempt.planId !== expected.plan.planId || attempt.jobId !== expected.job.id ||
      attempt.attemptIndex !== expected.attemptIndex ||
      typeof attempt.providerAttemptId !== 'string' || !tokenPattern.test(attempt.providerAttemptId) ||
      providerIds.has(attempt.providerAttemptId) || attempt.attestationSource !== attestationSource ||
      attempt.api !== expected.plan.apiProtocol || attempt.provider !== expected.job.endpoint.provider ||
      attempt.model !== expected.job.endpoint.model || attempt.effort !== expected.job.endpoint.effort ||
      !exactReservation(attempt.reservation) || attempt.reservation.tokens !== expected.job.reserve.tokens ||
      attempt.reservation.costMicros !== expected.job.reserve.costMicros) {
    return 'identity-mismatch'
  }
  return null
}

function validAttestation(proof, namespace) {
  return plain(proof) && typeof proof.cacheEvidenceId === 'string' && tokenPattern.test(proof.cacheEvidenceId) &&
    proof.namespace === namespace && proof.namespaceApproved === true
}

function unsafeRawRequest(request, ancestors = new Set()) {
  if (!request || typeof request !== 'object') return request instanceof Error
  if (!plain(request) && !Array.isArray(request) || ancestors.has(request)) return true
  ancestors.add(request)
  for (const value of Object.values(request)) {
    if (value && typeof value === 'object' && unsafeRawRequest(value, ancestors)) return true
  }
  ancestors.delete(request)
  return false
}

function cloneRecord(supplied) {
  if (!plain(supplied)) return null
  let cloned
  try {
    cloned = structuredClone(supplied)
  } catch {
    return null
  }
  if (!plain(cloned) || unsafeRawRequest(cloned.serializedRequest)) return null
  const attempt = {}
  for (const field of attemptFields) {
    if (Object.hasOwn(cloned, field)) attempt[field] = cloned[field]
  }
  if (plain(attempt.usage)) {
    attempt.usage = Object.fromEntries(usageFields.filter(field => Object.hasOwn(attempt.usage, field))
      .map(field => [field, attempt.usage[field]]))
  }
  if (plain(attempt.cost)) {
    attempt.cost = Object.fromEntries(['currency', 'micros', 'source'].filter(field => Object.hasOwn(attempt.cost, field))
      .map(field => [field, attempt.cost[field]]))
  }
  if (plain(attempt.reservation)) {
    attempt.reservation = Object.fromEntries(['tokens', 'costMicros'].filter(field => Object.hasOwn(attempt.reservation, field))
      .map(field => [field, attempt.reservation[field]]))
  }
  return attempt
}

function reconcileUsage(attempt, job) {
  const usage = attempt.usage
  if (!plain(usage) || usageFields.some(field => !measurement(usage[field]))) {
    return { reason: 'usage-unverified', tokens: 0 }
  }
  const known = field => usage[field]
  if (usage.cacheMiss > usage.input || usage.cacheRead + usage.cacheMiss !== usage.input) {
    return { reason: 'usage-unverified', tokens: 0 }
  }
  const tokens = ['input', 'output', 'cacheRead', 'cacheWrite'].reduce((total, field) => total + known(field), 0)
  const overBudget = known('cacheMiss') > job.tokenBudget.inputTokens ||
    known('output') > job.tokenBudget.outputTokens ||
    known('cacheRead') + known('cacheWrite') > job.tokenBudget.cacheTokens || tokens > job.reserve.tokens
  return { reason: overBudget ? 'token-cap' : null, tokens }
}

function validCost(cost, evidenceKind) {
  return plain(cost) && cost.currency === 'USD' && measurement(cost.micros) &&
    cost.source === (evidenceKind === 'synthetic' ? 'synthetic' : 'provider')
}

export async function runProspectivePlan(plan, options = {}) {
  plan = structuredClone(plan)
  validateProspectivePlan(plan)
  freeze(plan)
  const { transport, cacheAttestation, signal } = options
  if (typeof transport !== 'function') throw new TypeError('A prospective transport is required')
  if (typeof cacheAttestation !== 'function') throw new TypeError('A prospective cache attestation is required')
  const clock = options.clock
  const now = options.now ?? (typeof clock === 'function' ? clock : clock?.now?.bind(clock)) ?? Date.now
  const createId = options.createId ?? options.id ??
    (({ job, attemptIndex, kind }) => `attempt-${sha256(`${plan.planId}/${kind}/${job.id}/${attemptIndex}`).slice(0, 48)}`)
  if (typeof now !== 'function' || typeof createId !== 'function') throw new TypeError('Invalid clock or ID source')

  const scoringById = new Map(plan.scoring.map(row => [row.id, row]))
  const records = plan.jobs.map(job => ({ id: job.id, attempts: [] }))
  const primingRecords = plan.priming.map(job => {
    const target = scoringById.get(job.comparisonJobIds[0])
    return {
      id: job.id,
      kind: job.kind,
      arm: job.arm,
      cache: job.cache,
      comparisonJobIds: [...job.comparisonJobIds],
      costJobIds: [...job.costJobIds],
      namespace: target ? namespaceFor(plan, job, target, 1) : null,
      prefixDigest: sha256(job.prompt),
      attempts: [],
    }
  })
  const recordById = new Map([...records, ...primingRecords].map(record => [record.id, record]))
  const primeByComparison = new Map()
  for (const prime of plan.priming) {
    if (prime.kind !== 'priming') continue
    for (const id of prime.comparisonJobIds) primeByComparison.set(id, prime)
  }
  const reservation = { tokens: 0, costMicros: 0 }
  const actual = { tokens: 0, costMicros: 0 }
  let truncated = false
  let stopReason = null
  const globalIds = new Set()
  const providerIds = new Set()
  const coldNamespaces = new Set()

  const stop = reason => {
    if (!stopReason) stopReason = reason
    truncated = true
  }
  const aborted = () => {
    if (!signal?.aborted) return false
    stop('aborted')
    return true
  }
  if (!Object.values(plan.authorization).every(value => value)) stop('authorization')
  if (plan.evidenceKind === 'real') stop('real-adapter-unavailable')
  if (plan.priming.some(job => job.kind === 'verification')) stop('verification-unsupported')
  const costJobIds = new Set()
  for (const prime of plan.priming) {
    for (const id of prime.costJobIds) {
      if (scoringById.get(id)?.repetition !== 1 || costJobIds.has(id)) stop('cache-unverified')
      costJobIds.add(id)
    }
  }
  aborted()

  async function execute(job, scoring, kind) {
    const output = recordById.get(job.id)
    const primeTarget = kind === 'priming' ? scoringById.get(job.comparisonJobIds[0]) : null
    const target = scoring ?? primeTarget
    for (let attemptIndex = 1; attemptIndex <= plan.maxAttempts; attemptIndex++) {
      if (stopReason || aborted()) return
      const namespace = namespaceFor(plan, job, target, attemptIndex)
      if (job.cache === 'cold' && coldNamespaces.has(namespace)) {
        stop('cache-unverified')
        return
      }

      const prime = kind === 'comparison' && job.cache === 'warm' ? primeByComparison.get(job.id) : null
      const primeRecord = prime ? recordById.get(prime.id) : null
      const primeAttempt = primeRecord?.attempts.find(attempt => attempt.cacheVerification?.verified)
      if (prime && (!primeAttempt || primeRecord.namespace !== namespace ||
          primeRecord.prefixDigest !== sha256(job.prompt) || primeAttempt.cacheNamespace !== namespace)) {
        stop('cache-unverified')
        return
      }

      const attemptId = createId({ plan, job, scoring, attemptIndex, kind })
      if (typeof attemptId !== 'string' || !attemptIdPattern.test(attemptId) || globalIds.has(attemptId)) {
        stop('identity-mismatch')
        return
      }
      let proof
      try {
        proof = structuredClone(await cacheAttestation({
          plan, job, scoring: scoring ?? null, attemptIndex, kind, namespace,
        }))
      } catch {
        stop('cache-unverified')
        return
      }
      if (!validAttestation(proof, namespace) || aborted()) {
        if (!stopReason) stop('cache-unverified')
        return
      }
      if (job.cache === 'cold' && proof.isolationVerified !== true) {
        stop('cache-unverified')
        return
      }
      if (reservation.tokens + job.reserve.tokens > plan.budget.maxTokens) {
        stop('token-cap')
        return
      }
      if (reservation.costMicros + job.reserve.costMicros > plan.budget.maxCostMicros) {
        stop('cost-cap')
        return
      }
      reservation.tokens += job.reserve.tokens
      reservation.costMicros += job.reserve.costMicros
      if (job.cache === 'cold') coldNamespaces.add(namespace)
      const serializedRequest = createSerializedRequest(plan, job, target, namespace)
      const requestDigest = sha256(JSON.stringify(serializedRequest))

      let supplied
      try {
        supplied = await transport({
          plan,
          job,
          scoring: scoring ?? null,
          attemptId,
          attemptIndex,
          reservation: { ...job.reserve },
          signal,
          kind,
          namespace,
          cacheAttestation: proof,
          serializedRequest,
          serializedRequestDigest: requestDigest,
        })
      } catch (error) {
        throw error
      }
      const attempt = cloneRecord(supplied)
      if (!attempt) {
        stop('identity-mismatch')
        return
      }
      const occurredMs = now({ plan, job, scoring, attemptId, attemptIndex, kind })
      if (!measurement(occurredMs)) throw new TypeError('Invalid prospective clock reading')
      attempt.occurredMs = occurredMs
      attempt.retryReason = nextRetryReason(output.attempts.at(-1))
      output.attempts.push(attempt)

      const mismatch = validateAttempt(attempt, { plan, job, attemptId, attemptIndex, requestDigest },
        globalIds, providerIds)
      if (mismatch) {
        stop(mismatch)
        return
      }
      globalIds.add(attempt.id)
      providerIds.add(attempt.providerAttemptId)

      const namespaceMatches = attempt.cacheNamespace === namespace
      const evidenceMatches = typeof attempt.cacheEvidenceId === 'string' && tokenPattern.test(attempt.cacheEvidenceId) &&
        attempt.cacheEvidenceId === proof.cacheEvidenceId
      const observed = verifyObservedCache({
        scheduled: job.cache,
        usage: attempt.usage,
        prefixAttributed: attempt.prefixAttributed === true,
        isolationVerified: proof.isolationVerified === true,
        allInputMissesVerified: attempt.allInputMissesVerified === true,
      })
      if (kind === 'priming') {
        const validUsage = observed.observed !== 'unknown'
        const completed = attempt.outcome === 'completed' && validReviewResponse(attempt.response)
        const verified = validUsage && completed && namespaceMatches && evidenceMatches && attempt.prefixPersisted === true
        attempt.cacheVerification = {
          observed: observed.observed,
          verified,
          mismatch: !namespaceMatches,
          reason: !validUsage ? 'unknown' : !namespaceMatches ? 'namespace-mismatch' : !evidenceMatches ?
            'evidence-mismatch' : attempt.prefixPersisted !== true ? 'prefix-not-persisted' : !completed ?
              'incomplete' : null,
        }
      } else {
        attempt.cacheVerification = {
          ...observed,
          verified: observed.verified && namespaceMatches && evidenceMatches && (!prime || Boolean(primeAttempt)),
          mismatch: observed.mismatch || !namespaceMatches,
          reason: !namespaceMatches ? 'namespace-mismatch' : !evidenceMatches ? 'evidence-mismatch' : observed.reason,
          ...(prime ? { primeId: prime.id, primeAttemptId: primeAttempt.id } : {}),
        }
      }
      if (!namespaceMatches || !evidenceMatches) {
        stop('cache-unverified')
        return
      }
      if (isViolation(attempt)) {
        stop('violation')
        return
      }

      const usage = reconcileUsage(attempt, job)
      actual.tokens += usage.tokens
      if (!usage.reason && actual.tokens > plan.budget.maxTokens) usage.reason = 'token-cap'
      if (usage.reason) {
        stop(usage.reason)
        return
      }
      if (!validCost(attempt.cost, plan.evidenceKind)) {
        attempt.costVerification = { verified: false, reason: 'unverified' }
        stop('cost-unverified')
        return
      }
      attempt.costVerification = { verified: true, reason: null }
      actual.costMicros += attempt.cost.micros
      if (attempt.cost.micros > job.reserve.costMicros || actual.costMicros > plan.budget.maxCostMicros) {
        stop('cost-cap')
        return
      }
      if (aborted()) return
      if (attempt.outcome === 'completed') {
        if (validReviewResponse(attempt.response)) return
        if (attemptIndex !== 1) return
        continue
      }
      if (attempt.outcome !== 'transport-retryable') return
    }
  }

  for (const job of plan.jobs) {
    if (stopReason || aborted()) break
    const scoring = scoringById.get(job.id)
    const prime = primeByComparison.get(job.id)
    if (prime && recordById.get(prime.id).attempts.length === 0) await execute(prime, null, prime.kind)
    if (stopReason) break
    await execute(job, scoring, 'comparison')
  }

  return { planId: plan.planId, records, primingRecords, reservation, truncated, stopReason }
}
