import { acceptance, reviewReadiness, verdictWeight } from './feedback.js'
import { selectV2 } from './intelligent-routing.js'

export const OFFLINE_EVAL_SCHEMA = 'dsh-offline-policy-eval/v1'

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const sensitive = /(?:api[-_]?key|authorization|cookie|credential|password|private[-_]?key|secret|token)/i
const finite = value => Number.isFinite(value) && value >= 0
const own = (value, key) => object(value) && Object.hasOwn(value, key)
const increment = (bucket, reason) => { bucket[reason] = (bucket[reason] ?? 0) + 1 }

function sanitized(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw TypeError('Candidate configuration must contain finite numbers')
    return value
  }
  if (typeof value !== 'object') throw TypeError('Candidate configuration must be JSON-compatible')
  if (seen.has(value)) throw TypeError('Candidate configuration must not contain cycles')
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.map(item => sanitized(item, seen))
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, sensitive.test(key) ? '[redacted]' : sanitized(item, seen)]))
  } finally {
    seen.delete(value)
  }
}

function normalizeCandidates(candidates) {
  if (!Array.isArray(candidates)) throw TypeError('candidates must be an array')
  const ids = new Set()
  return candidates.map(candidate => {
    if (!object(candidate) || typeof candidate.candidateId !== 'string' || !candidate.candidateId.trim() ||
        typeof candidate.policyRevision !== 'string' || !candidate.policyRevision.trim()) {
      throw TypeError('Each candidate requires a non-empty candidateId and policyRevision')
    }
    if (ids.has(candidate.candidateId)) throw TypeError('candidateId values must be unique')
    ids.add(candidate.candidateId)
    if (candidate.settings !== undefined && !object(candidate.settings)) throw TypeError('Candidate settings must be an object')
    if (candidate.bindings !== undefined && !object(candidate.bindings)) throw TypeError('Candidate bindings must be an object')
    return {
      candidateId: candidate.candidateId,
      policyRevision: candidate.policyRevision,
      settings: sanitized(candidate.settings ?? {}),
      ...(candidate.bindings === undefined ? {} : { bindings: sanitized(candidate.bindings) }),
    }
  })
}

function replayCases(snapshot, evaluatedAt) {
  const cases = []
  if (snapshot?.replay !== undefined) {
    if (snapshot.replay?.schemaVersion === 2 && !snapshot.v2?.error) {
      cases.push({ snapshot, replay: snapshot.replay, kind: 'model', recorded: snapshot.v2?.route,
        hasRecorded: snapshot.v2 !== undefined })
    } else cases.push({ unavailable: snapshot.v2?.error ? 'recordedError' : 'unsupportedReplaySchema' })
  }
  if (snapshot?.agentReplay !== undefined) {
    if (snapshot.agentReplay?.schemaVersion === 3 && !snapshot.agentShadow?.error) {
      const shadow = snapshot.agentShadow
      cases.push({ snapshot, replay: snapshot.agentReplay, kind: 'agent',
        recorded: shadow ? shadow.proposal ?? shadow.route ?? null : undefined,
        hasRecorded: shadow !== undefined })
    } else cases.push({ unavailable: snapshot.agentShadow?.error ? 'recordedError' : 'unsupportedAgentReplaySchema' })
  }
  if (!cases.length) cases.push({ unavailable: 'missingReplay' })
  return cases.map(item => item.replay && !Number.isFinite(item.replay.now) ? {
    ...item, replay: { ...item.replay, now: evaluatedAt },
  } : item)
}

function executionIdentity(snapshot, execution, kind) {
  const explicit = execution.executionId ?? execution.attemptId ?? execution.id
  const snapshotId = snapshot.executionId ?? snapshot.attemptId ?? snapshot.snapshotId ?? snapshot.id
  const fromExecution = explicit !== undefined
  const id = fromExecution ? explicit : snapshotId
  if (typeof id !== 'string' || !id.trim()) return null
  const source = execution.sourceId ?? snapshot.sourceId ?? null
  if (source !== null && (typeof source !== 'string' || !source.trim())) return null
  return JSON.stringify([source, fromExecution ? 'execution' : `${kind}-snapshot`, id])
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  return value === undefined ? null : value
}

function executionFingerprint(item, evidence) {
  const { snapshot, execution } = { snapshot: item.snapshot, execution: evidence.execution }
  return JSON.stringify(stable({
    endpoint: evidence.endpoint,
    verdict: evidence.verdict ?? null,
    time: evidence.time ?? null,
    categories: categories(snapshot, execution),
    resources: Object.fromEntries(['retry', 'repair', 'durationMs', 'costUsd'].map(name =>
      [name, executionMetric(snapshot, execution, name)])),
    metrics: Object.fromEntries(['contextUtilization', 'retrievalUsefulness', 'artifactReuse', 'userIntervention'].map(name =>
      [name, snapshotMetric(snapshot, execution, name)])),
  }))
}

function deduplicateExecutions(cases) {
  const seen = new Map()
  for (const item of cases) {
    if (item.unavailable) continue
    const evidence = executionEvidence(item.snapshot, item.kind)
    if (evidence.reason) continue
    const identity = executionIdentity(item.snapshot, evidence.execution, item.kind)
    if (!identity) continue
    const fingerprint = executionFingerprint(item, evidence)
    const previous = seen.get(identity)
    if (!previous) {
      seen.set(identity, { item, fingerprint, conflict: false })
      continue
    }
    if (previous.conflict || previous.fingerprint !== fingerprint) {
      previous.conflict = true
      previous.item.conflictingExecution = true
      item.conflictingExecution = true
    } else item.duplicateOutcome = true
  }
  return cases
}

function routeFromRow(row) {
  if (!row) return null
  return row.agentId !== undefined ? {
    agentId: row.agentId, runtime: row.runtime, model: row.model ?? null, revision: row.revision ?? 'default',
  } : { provider: row.provider, model: row.model, revision: row.revision ?? 'default' }
}

function selectedRoute(result) {
  if (result.agentRoute) return routeFromRow(result.agentRoute)
  if (!result.route) return null
  const row = result.ranking.find(item => item.agentId === undefined &&
    item.provider === result.route.provider && item.model === result.route.model)
  return routeFromRow(row ?? result.route)
}

function summarize(result) {
  return {
    route: selectedRoute(result),
    eligible: result.ranking.filter(row => !row.reasons.length).map(routeFromRow),
    ranking: result.ranking,
    selection: result.selection,
  }
}

function normalizedRoute(route, replay, execution = {}) {
  if (!route) return null
  if (route.agentId !== undefined) return {
    agentId: route.agentId,
    runtime: route.runtime ?? execution.runtime ?? null,
    model: route.model ?? route.actualModel ?? execution.model ?? execution.actualModel ?? null,
    revision: route.revision ?? execution.revision ?? 'default',
  }
  if (typeof route.provider !== 'string' || typeof route.model !== 'string') return null
  const candidate = replay.candidates.find(item => item.agentId === undefined &&
    item.provider === route.provider && item.model === route.model)
  return { provider: route.provider, model: route.model,
    revision: route.revision ?? execution.revision ?? candidate?.revision ?? 'default' }
}

function sameRoute(left, right, revision = true) {
  if (!left || !right) return left === right
  if ((left.agentId !== undefined) !== (right.agentId !== undefined)) return false
  if (left.agentId !== undefined) return left.agentId === right.agentId && left.runtime === right.runtime &&
    left.model === right.model && (!revision || (left.revision ?? 'default') === (right.revision ?? 'default'))
  return left.provider === right.provider && left.model === right.model &&
    (!revision || (left.revision ?? 'default') === (right.revision ?? 'default'))
}

function candidateRequest(replay, policy) {
  const request = { ...replay.request }
  const task = replay.profile.task
  if (policy.bindings && own(policy.bindings, task)) {
    const binding = policy.bindings[task]
    request.taskModel = { ...replay.request.taskModel }
    if (binding === null) {
      delete request.binding
      delete request.taskModel[task]
    } else {
      request.binding = binding
      request.taskModel[task] = binding
    }
  }
  return request
}

function makeArm() {
  return {
    accepted: 0, rework: 0,
    rejectedReasons: {}, failureCategories: {},
    resources: Object.fromEntries(['retry', 'repair', 'durationMs', 'costUsd'].map(name => [name, {
      total: 0, samples: 0, unknown: 0,
    }])),
  }
}

function makeState(policy) {
  return {
    policy, snapshots: 0, paired: 0, changed: 0, unchanged: 0,
    replayMismatch: 0, unavailable: 0, unavailableReasons: {}, duplicateOutcomes: 0,
    unjudged: 0, unjudgedReasons: {}, unknown: 0, unknownReasons: {},
    decisions: [], tasks: new Set(),
    baseline: makeArm(), candidate: makeArm(), unchangedArm: makeArm(),
    weights: { baseline: 0, candidate: 0 },
    metrics: Object.fromEntries(['contextUtilization', 'retrievalUsefulness', 'artifactReuse', 'userIntervention']
      .map(name => [name, { total: 0, samples: 0, unknown: 0 }])),
    scores: Object.fromEntries(['prompt', 'retrieval'].map(name => [name, { total: 0, samples: 0, unknown: 0 }])),
  }
}

function unknown(state, reason) {
  state.unknown++
  increment(state.unknownReasons, reason)
}

function unjudged(state, reason) {
  state.unjudged++
  increment(state.unjudgedReasons, reason)
}

function executionEvidence(snapshot, kind) {
  const list = kind === 'agent' && Array.isArray(snapshot.agentExecutions) ? snapshot.agentExecutions : snapshot.executions
  if (Array.isArray(list) && list.length !== 1) return { reason: list.length ? 'ambiguousExecution' : 'missingExecution' }
  const specific = kind === 'agent' ? snapshot.agentExecution : undefined
  const execution = (Array.isArray(list) ? list[0] : specific ?? snapshot.execution) ?? {}
  if (execution.ambiguous === true || execution.unique === false || execution.attribution === 'ambiguous') {
    return { reason: 'ambiguousExecution' }
  }
  if (execution.observed === false) return { reason: 'unobservedExecution' }
  if (execution.completed === false || execution.status !== undefined &&
      !['completed', 'succeeded'].includes(execution.status)) return { reason: 'incompleteExecution', execution }
  const outcomes = Array.isArray(snapshot.outcomes) ? snapshot.outcomes : null
  if (outcomes && !outcomes.length) return { reason: 'missingVerdict', execution }
  const outcome = (outcomes?.at(-1) ?? snapshot.outcome ?? execution.outcome) || {}
  const endpoint = execution.endpoint ?? execution.executed ?? execution.agentRoute ?? execution.route ??
    (execution.agentId !== undefined || execution.provider !== undefined ? execution : null) ??
    snapshot.executed ?? snapshot.endpoint ?? null
  if (!endpoint) return { reason: 'missingExecution', execution }
  return {
    execution, endpoint,
    verdict: typeof outcome === 'string' ? outcome : outcome.verdict ?? execution.verdict ?? snapshot.verdict,
    time: (typeof outcome === 'object' ? outcome.time ?? outcome.at : undefined) ??
      execution.time ?? execution.at ?? snapshot.outcomeAt,
  }
}

function attribute(state, item, baseline, candidate) {
  const evidence = executionEvidence(item.snapshot, item.kind)
  if (item.conflictingExecution) {
    unjudged(state, 'conflictingExecution')
    return { ...evidence, reason: 'conflictingExecution' }
  }
  if (evidence.reason) {
    unjudged(state, evidence.reason)
    return evidence
  }
  const endpoint = normalizedRoute(evidence.endpoint, item.replay, evidence.execution)
  if (!endpoint) {
    unjudged(state, 'missingExecutionIdentity')
    return { ...evidence, reason: 'missingExecutionIdentity' }
  }
  const changed = !sameRoute(baseline, candidate)
  let group = null
  if (!changed && sameRoute(endpoint, baseline)) group = 'unchanged'
  else if (changed && sameRoute(endpoint, baseline)) group = 'baseline'
  else if (changed && sameRoute(endpoint, candidate)) group = 'candidate'
  if (!group) {
    const reason = sameRoute(endpoint, baseline, false) || sameRoute(endpoint, candidate, false) ?
      'revisionMismatch' : 'differentEndpoint'
    unjudged(state, reason)
    return { ...evidence, endpoint, reason }
  }
  return { ...evidence, endpoint, group }
}

function addRejections(arm, result) {
  for (const row of result.ranking) for (const reason of row.reasons) increment(arm.rejectedReasons, reason)
}

function categories(snapshot, execution) {
  const result = []
  for (const source of [snapshot, execution, snapshot.outcome, execution.outcome]) {
    if (!source) continue
    if (Array.isArray(source.failureCategories)) result.push(...source.failureCategories)
    if (typeof source.failureCategory === 'string') result.push(source.failureCategory)
    if (typeof source.failure?.category === 'string') result.push(source.failure.category)
    else if (typeof source.failure?.code === 'string') result.push(source.failure.code)
  }
  return [...new Set(result.filter(Boolean))]
}

function executionMetric(snapshot, execution, name) {
  const aliases = {
    retry: ['retryCount', 'retries', 'retry'],
    repair: ['repairCount', 'repairs', 'repair'],
    durationMs: ['durationMs', 'duration'],
    costUsd: ['costUsd', 'cost'],
  }
  for (const source of [execution.metrics, execution, snapshot.metrics]) {
    if (!object(source)) continue
    for (const key of aliases[name]) {
      const value = source[key]
      if (finite(value)) return value
      if (name === 'costUsd' && finite(value?.usd)) return value.usd
      if (name === 'durationMs' && finite(value?.ms)) return value.ms
      if (['retry', 'repair'].includes(name) && finite(value?.count)) return value.count
    }
  }
  return null
}

function observeOutcome(state, attribution) {
  const arm = attribution.group === 'unchanged' ? state.unchangedArm : state[attribution.group]
  for (const category of categories(state.currentSnapshot, attribution.execution)) increment(arm.failureCategories, category)
  if (!['accepted', 'rework'].includes(attribution.verdict)) {
    unjudged(state, attribution.verdict == null ? 'missingVerdict' : 'invalidVerdict')
    return
  }
  arm[attribution.verdict]++
  if (attribution.group === 'unchanged') return
  let weight = 0
  const numericTime = typeof attribution.time === 'number' && Number.isFinite(attribution.time) &&
    Math.abs(attribution.time) <= 8640000000000000
  if (attribution.time == null) unknown(state, 'verdictTime')
  else if (typeof attribution.time === 'number' && !numericTime) unknown(state, 'invalidVerdictTime')
  else {
    const time = typeof attribution.time === 'number' ? new Date(attribution.time).toISOString() : attribution.time
    weight = verdictWeight(time, state.policy.evaluatedAt)
    if (!weight) unknown(state, 'invalidVerdictTime')
  }
  state.weights[attribution.group] += weight
  if (attribution.verdict !== 'accepted') return
  for (const name of Object.keys(arm.resources)) {
    const value = executionMetric(state.currentSnapshot, attribution.execution, name)
    if (value === null) {
      arm.resources[name].unknown++
      unknown(state, `${attribution.group}.${name}`)
    } else {
      arm.resources[name].total += value
      arm.resources[name].samples++
    }
  }
}

function metricValue(value, name) {
  if (typeof value === 'boolean') return Number(value)
  if (finite(value)) return value
  if (!object(value)) return null
  for (const key of ['value', 'score', 'rate', 'mean']) if (finite(value[key])) return value[key]
  if (name === 'contextUtilization' && finite(value.used) && finite(value.total) && value.total > 0) {
    return value.used / value.total
  }
  if (name === 'contextUtilization' && finite(value.usedTokens) && finite(value.totalTokens) && value.totalTokens > 0) {
    return value.usedTokens / value.totalTokens
  }
  return null
}

function snapshotMetric(snapshot, execution, name) {
  const aliases = {
    contextUtilization: ['contextUtilization'],
    retrievalUsefulness: ['retrievalUsefulness'],
    artifactReuse: ['artifactReuse', 'artifactReuseCount'],
    userIntervention: ['userIntervention', 'userInterventions', 'interventionCount'],
  }
  for (const source of [snapshot.metrics, snapshot, execution?.metrics, execution]) {
    if (!object(source)) continue
    for (const key of aliases[name]) if (own(source, key)) return metricValue(source[key], name)
  }
  const nested = name === 'contextUtilization' ? snapshot.context?.utilization
    : name === 'retrievalUsefulness' ? snapshot.retrieval?.usefulness
    : name === 'artifactReuse' ? snapshot.artifact?.reuse
    : snapshot.intervention?.count
  return nested === undefined ? null : metricValue(nested, name)
}

function observeSnapshotMetrics(state, snapshot, execution) {
  for (const [name, metric] of Object.entries(state.metrics)) {
    const value = snapshotMetric(snapshot, execution, name)
    if (value === null) {
      metric.unknown++
      unknown(state, name)
    } else {
      metric.total += value
      metric.samples++
    }
  }
}

function observeScores(state, scorers, context) {
  for (const [name, metric] of Object.entries(state.scores)) {
    if (typeof scorers[name] !== 'function') {
      unknown(state, `${name}Scorer`)
      continue
    }
    const result = scorers[name](context)
    if (result && typeof result.then === 'function') throw TypeError('Offline scorers must be synchronous')
    const value = metricValue(result, name)
    if (value === null) {
      metric.unknown++
      unknown(state, `${name}Score`)
    } else {
      metric.total += value
      metric.samples++
    }
  }
}

function finalizedArm(arm) {
  const judged = arm.accepted + arm.rework
  const resource = name => arm.resources[name].samples ?
    arm.resources[name].total / arm.resources[name].samples : null
  return {
    accepted: arm.accepted, rework: arm.rework, ...acceptance(arm.accepted, judged),
    retryPerAccepted: resource('retry'), repairPerAccepted: resource('repair'),
    durationMsPerAccepted: resource('durationMs'), costUsdPerAccepted: resource('costUsd'),
    resourceCoverage: Object.fromEntries(Object.entries(arm.resources).map(([name, value]) => [name, {
      samples: value.samples, unknown: value.unknown,
    }])),
    failurePatterns: { rejectedReasons: arm.rejectedReasons, failureCategories: arm.failureCategories },
  }
}

function quality(state, baseline, candidate, unchanged) {
  const judgedChanges = baseline.samples + candidate.samples
  const judged = judgedChanges + unchanged.samples
  return {
    judged,
    coverage: state.paired ? judged / state.paired : null,
    judgedChanges,
    changeCoverage: state.changed ? judgedChanges / state.changed : null,
    baseline: acceptance(baseline.accepted, baseline.samples),
    candidate: acceptance(candidate.accepted, candidate.samples),
    unchanged: acceptance(unchanged.accepted, unchanged.samples),
    evidence: !state.changed ? 'noChanges' : !judgedChanges ? 'unjudged' :
      !baseline.samples || !candidate.samples ? 'oneSided' : 'bothObserved',
  }
}

function aggregate(metric) {
  return {
    value: metric.samples ? metric.total / metric.samples : null,
    samples: metric.samples,
    unknown: metric.unknown,
  }
}

function finalize(state) {
  const baseline = finalizedArm(state.baseline)
  const candidate = finalizedArm(state.candidate)
  const unchanged = finalizedArm(state.unchangedArm)
  const reportQuality = quality(state, baseline, candidate, unchanged)
  const task = state.tasks.size === 1 ? [...state.tasks][0] : 'unknown'
  const readiness = reviewReadiness(task, {
    ...reportQuality, withHealth: reportQuality.candidate, withoutHealth: reportQuality.baseline,
  }, { withHealth: state.weights.candidate, withoutHealth: state.weights.baseline }, state.replayMismatch)
  const metrics = Object.fromEntries(Object.entries(state.metrics).map(([name, value]) => [name, aggregate(value)]))
  const scores = Object.fromEntries(Object.entries(state.scores).map(([name, value]) => [name, aggregate(value)]))
  return {
    candidateId: state.policy.candidateId,
    policyRevision: state.policy.policyRevision,
    settings: state.policy.settings,
    ...(state.policy.bindings === undefined ? {} : { bindings: state.policy.bindings }),
    snapshots: state.snapshots,
    paired: state.paired,
    changed: state.changed,
    unchanged: state.unchanged,
    coverage: reportQuality.coverage,
    changeCoverage: reportQuality.changeCoverage,
    replayMismatch: state.replayMismatch,
    unavailable: state.unavailable,
    unavailableReasons: state.unavailableReasons,
    duplicateOutcomes: state.duplicateOutcomes,
    quality: reportQuality,
    baseline, candidate,
    observed: {
      baseline: { accepted: baseline.accepted, rework: baseline.rework },
      candidate: { accepted: candidate.accepted, rework: candidate.rework },
      unchanged: { accepted: unchanged.accepted, rework: unchanged.rework },
    },
    failurePatterns: {
      baseline: baseline.failurePatterns,
      candidate: candidate.failurePatterns,
      unchanged: unchanged.failurePatterns,
    },
    contextUtilization: metrics.contextUtilization.value,
    retrievalUsefulness: metrics.retrievalUsefulness.value,
    artifactReuse: metrics.artifactReuse.value,
    userIntervention: metrics.userIntervention.value,
    metricCoverage: Object.fromEntries(Object.entries(metrics).map(([name, value]) => [name, {
      samples: value.samples, unknown: value.unknown,
    }])),
    scores: { prompt: scores.prompt.value, retrieval: scores.retrieval.value },
    scoreCoverage: Object.fromEntries(Object.entries(scores).map(([name, value]) => [name, {
      samples: value.samples, unknown: value.unknown,
    }])),
    unjudged: state.unjudged,
    unjudgedReasons: state.unjudgedReasons,
    unknown: state.unknown,
    unknownReasons: state.unknownReasons,
    weights: state.weights,
    readiness,
    conclusion: state.paired ? readiness.status : 'hold',
    decisions: state.decisions,
  }
}

export function comparePolicyCandidates({ snapshots, candidates, evaluatedAt, scorers = {} }) {
  if (!Array.isArray(snapshots)) throw TypeError('snapshots must be an array')
  if (!Number.isSafeInteger(evaluatedAt) || evaluatedAt < 0) throw TypeError('evaluatedAt must be a non-negative epoch millisecond integer')
  if (!object(scorers) || ['prompt', 'retrieval'].some(name => scorers[name] !== undefined && typeof scorers[name] !== 'function')) {
    throw TypeError('scorers.prompt and scorers.retrieval must be functions when provided')
  }
  const policies = normalizeCandidates(candidates)
  const cases = deduplicateExecutions(snapshots.flatMap(snapshot => replayCases(snapshot, evaluatedAt)))
  return {
    schema: OFFLINE_EVAL_SCHEMA,
    evaluatedAt,
    snapshotCount: snapshots.length,
    candidates: policies.map(policy => {
      const state = makeState({ ...policy, evaluatedAt })
      for (const item of cases) {
        if (item.duplicateOutcome) {
          state.duplicateOutcomes++
          continue
        }
        state.snapshots++
        if (item.unavailable) {
          state.unavailable++
          increment(state.unavailableReasons, item.unavailable)
          continue
        }
        const { replay } = item
        const baselineResult = selectV2(replay.candidates, replay.request, replay.profile,
          replay.facts, replay.settings, replay.now)
        const candidateResult = selectV2(replay.candidates, candidateRequest(replay, policy), replay.profile,
          replay.facts, { ...replay.settings, ...policy.settings }, replay.now)
        const baseline = summarize(baselineResult)
        const candidate = summarize(candidateResult)
        const recorded = item.hasRecorded ? normalizedRoute(item.recorded, replay) : baseline.route
        const mismatch = !sameRoute(recorded, baseline.route)
        const changed = !sameRoute(baseline.route, candidate.route)
        state.decisions.push({
          snapshotId: item.snapshot.id ?? item.snapshot.snapshotId ?? null,
          scope: item.kind,
          task: replay.profile.task,
          replayMismatch: mismatch,
          paired: !mismatch,
          changed,
          baseline, candidate,
        })
        if (mismatch) {
          state.replayMismatch++
          continue
        }
        state.paired++
        state.tasks.add(replay.profile.task)
        if (changed) state.changed++
        else state.unchanged++
        addRejections(state.baseline, baselineResult)
        addRejections(state.candidate, candidateResult)
        state.currentSnapshot = item.snapshot
        const attribution = attribute(state, item, baseline.route, candidate.route)
        if (!attribution.reason) observeOutcome(state, attribution)
        if (!item.conflictingExecution) {
          observeSnapshotMetrics(state, item.snapshot, attribution.execution)
          observeScores(state, scorers, {
            snapshot: item.snapshot, replay, policy,
            baseline, candidate, changed,
          })
        }
      }
      delete state.currentSnapshot
      return finalize(state)
    }),
  }
}
