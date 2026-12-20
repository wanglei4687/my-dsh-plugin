// Strict JSON vector loader and step runner for the CG-01-PRE test contract.
// Consumes a `cg-01-vector.v1` envelope and produces the canonical result that
// must deep-equal `Vector.expect`. The migration envelope is rejected here and
// handled by sqlite-fixtures.js instead.
import {
  createReducer,
  coverageReport,
  classifyLegacyNumeric,
} from './contract.js'

function assert(cond, message) {
  if (!cond) throw new Error('runVector: ' + message)
}

export function runVector(vector) {
  assert(vector && typeof vector === 'object', 'vector must be an object')
  if (vector.schema === 'cg-01-migration-vector.v1') {
    throw new Error('runVector: migration vectors (cg-01-migration-vector.v1) are handled by sqlite-fixtures.js')
  }
  assert(vector.schema === 'cg-01-vector.v1', `unsupported schema ${vector.schema}`)
  assert(typeof vector.name === 'string' && vector.name.length > 0, 'name required')
  assert(Array.isArray(vector.observations), 'observations must be an array')
  assert(Array.isArray(vector.invalidObservations), 'invalidObservations must be an array')
  assert(Array.isArray(vector.steps), 'steps must be an array')
  assert(Array.isArray(vector.legacyCases), 'legacyCases must be an array')
  assert(vector.expect && typeof vector.expect === 'object', 'expect required')

  const invalidObservations = vector.invalidObservations
  const reducer = createReducer()
  let declaredDropped = 0
  let captureDropped = 0
  let queueDropped = 0
  let deliveryAttempts = 0
  const errors = []
  const acceptedByIndex = new Map()   // observation index -> { attemptId, sourceKey }
  const firstIndexByAttempt = new Map()

  for (const step of vector.steps) {
    assert(step && typeof step === 'object', 'step must be an object')
    switch (step.op) {
      case 'ingest': {
        assert(Number.isSafeInteger(step.observation) && step.observation >= 0 &&
          step.observation < vector.observations.length, 'ingest observation out of range')
        deliveryAttempts++
        const res = reducer.ingest(vector.observations[step.observation], step.receivedAtMs)
        if (res.status === 'inserted') {
          acceptedByIndex.set(step.observation, { attemptId: res.attemptId, sourceKey: res.sourceKey })
          if (!firstIndexByAttempt.has(res.attemptId)) firstIndexByAttempt.set(res.attemptId, step.observation)
        } else if (res.status === 'invalid') {
          errors.push(res.code)
        }
        break
      }
      case 'ingestInvalid': {
        assert(Number.isSafeInteger(step.invalidObservation) && step.invalidObservation >= 0 &&
          step.invalidObservation < invalidObservations.length, 'ingestInvalid out of range')
        deliveryAttempts++
        const res = reducer.ingest(invalidObservations[step.invalidObservation], step.receivedAtMs)
        if (res.status === 'invalid') errors.push(res.code)
        break
      }
      case 'drop': {
        assert(Number.isSafeInteger(step.observation) && step.observation >= 0 &&
          step.observation < vector.observations.length, 'drop observation out of range')
        assert(step.reason === 'queue_dropped' || step.reason === 'capture_dropped', 'bad drop reason')
        deliveryAttempts++
        declaredDropped++
        if (step.reason === 'queue_dropped') queueDropped++
        else captureDropped++
        break
      }
      case 'prune': {
        reducer.prune(step.nowMs, step.retentionDays)
        break
      }
      case 'purgeProfile': {
        reducer.purgeProfile(step.profile)
        break
      }
      default:
        throw new Error(`runVector: unknown step op ${step.op}`)
    }
  }

  const view = reducer.view()
  const counts = {
    inserted: view.counters.inserted,
    exactDuplicates: view.counters.exactDuplicates,
    sourceConflicts: view.counters.sourceConflicts,
    invalid: view.counters.invalid,
    declaredDropped,
  }

  const sourceIndexByKey = new Map()
  for (const [idx, info] of acceptedByIndex) sourceIndexByKey.set(info.sourceKey, idx)

  const selected = view.selected.map(s => ({
    attemptFrom: firstIndexByAttempt.get(s.attemptId),
    sourceFrom: sourceIndexByKey.has(s.sourceKey) ? sourceIndexByKey.get(s.sourceKey) : null,
    native: s.native,
    effectiveTotal: s.effectiveTotal,
    totalStatus: s.totalStatus,
  }))
  selected.sort((a, b) => a.attemptFrom - b.attemptFrom)

  const unselectedAttemptFrom = view.unselectedAttempts
    .map(id => firstIndexByAttempt.get(id))
    .filter(i => i != null)
    .sort((a, b) => a - b)

  const lossMarks = {
    capture_dropped: captureDropped,
    queue_dropped: queueDropped,
    invalid: view.counters.invalid,
    retention_deleted: view.lossMarks.retention_deleted,
    owner_deleted: view.lossMarks.owner_deleted,
  }

  const coverage = coverageReport(vector.manifest, view, lossMarks)
  const legacy = vector.legacyCases.length
    ? Object.fromEntries(vector.legacyCases.map(c => [c.id, classifyLegacyNumeric(c.value)]))
    : null

  return {
    counts,
    storedObservations: view.observations.length,
    storedConflicts: view.conflicts.length,
    selected,
    unselectedAttemptFrom,
    conflictKinds: view.conflictKinds,
    coverage,
    legacy,
    errors,
  }
}
