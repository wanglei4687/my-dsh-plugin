import test from 'node:test'
import assert from 'node:assert/strict'
import { OFFLINE_EVAL_SCHEMA, comparePolicyCandidates } from '../offline-eval.js'

const NOW = Date.parse('2026-12-29T00:00:00.000Z')
const DAY = 86400000
const capabilities = score => ({ review: score, reasoning: score, coding: score, context: score })
const routeA = { provider: 'fixture', model: 'a', tier: 'frontier', revision: 'r1', capabilities: capabilities(95) }
const routeB = { ...routeA, model: 'b' }
const profile = { task: 'review', complexity: 'medium', role: null, project: null }
const request = {
  task: 'review', tokens: 10000, outputTokens: 1000,
  binding: 'fixture/a', taskModel: { review: 'fixture/a' },
}
const replay = () => ({
  schemaVersion: 2, candidates: [routeA, routeB], request, profile,
  facts: { endpoints: {}, feedback: {}, previous: null }, settings: {}, now: NOW - DAY,
})
const candidate = {
  candidateId: 'pin-b', policyRevision: 'policy-2', settings: {}, bindings: { review: 'fixture/b' },
}
const endpoint = route => ({ provider: route.provider, model: route.model, revision: route.revision })
const snapshot = (id, route = routeA, extra = {}) => ({
  id, replay: replay(), v2: { route: endpoint(route), mode: 'shadow' }, ...extra,
})
const accepted = (route, extra = {}) => ({
  execution: { endpoint: endpoint(route), status: 'completed', verdict: 'accepted', at: NOW - 30 * DAY, ...extra },
})

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value)
    for (const item of Object.values(value)) deepFreeze(item)
  }
  return value
}

function evaluate(snapshots, candidates = [candidate], extra = {}) {
  return comparePolicyCandidates({ snapshots, candidates, evaluatedAt: NOW, ...extra })
}

test('exports a versioned deterministic API, sanitizes configuration and freezes the verdict clock', () => {
  const versioned = { ...candidate, settings: { promptLabel: 'concise', apiKey: 'not-for-output' } }
  const snapshots = deepFreeze([snapshot('fixed', routeA, accepted(routeB))])
  const candidates = deepFreeze([versioned])
  const before = structuredClone(candidates)
  const first = evaluate(snapshots, candidates)
  const second = evaluate(snapshots, candidates)
  assert.equal(OFFLINE_EVAL_SCHEMA, 'dsh-offline-policy-eval/v1')
  assert.equal(first.schema, OFFLINE_EVAL_SCHEMA)
  assert.equal(first.evaluatedAt, NOW)
  assert.deepEqual(first, second)
  assert.deepEqual(candidates, before)
  assert.equal(first.candidates[0].settings.apiKey, '[redacted]')
  assert.equal(JSON.stringify(first).includes('not-for-output'), false)
  assert.equal(first.candidates[0].weights.candidate, 0.5)
  assert.equal(first.candidates[0].readiness.status, 'keepShadow')
  assert.ok(first.candidates[0].readiness.reasons.includes('lowWeight'))
  assert.throws(() => evaluate(snapshots, [{ candidateId: 'missing', settings: {} }]), /policyRevision/)
  assert.throws(() => evaluate(snapshots, [candidate, candidate]), /unique/)
  assert.throws(() => comparePolicyCandidates({ snapshots, candidates, evaluatedAt: Date.now() + 0.5 }), /evaluatedAt/)
})

test('replays schema 2 baseline and candidate with paired routing changes and accepted resource means', () => {
  const observed = accepted(routeB, {
    retryCount: 2, repairCount: 1, durationMs: 1200, costUsd: 0.25,
  })
  const [report] = evaluate([snapshot('paired', routeA, observed)]).candidates
  assert.equal(report.paired, 1)
  assert.equal(report.changed, 1)
  assert.equal(report.coverage, 1)
  assert.equal(report.changeCoverage, 1)
  assert.deepEqual(report.decisions[0].baseline.route, endpoint(routeA))
  assert.deepEqual(report.decisions[0].candidate.route, endpoint(routeB))
  assert.equal(report.decisions[0].baseline.eligible.length, 2)
  assert.equal(report.decisions[0].candidate.eligible.length, 2)
  assert.equal(report.decisions[0].baseline.ranking.length, 2)
  assert.equal(report.decisions[0].candidate.ranking.length, 2)
  assert.equal(report.baseline.acceptRate, null)
  assert.equal(report.candidate.samples, 1)
  assert.equal(report.candidate.acceptRate, 1)
  assert.equal(report.candidate.wilson95[1], 1)
  assert.ok(report.candidate.wilson95[0] > 0.2065 && report.candidate.wilson95[0] < 0.2066)
  assert.equal(report.candidate.retryPerAccepted, 2)
  assert.equal(report.candidate.repairPerAccepted, 1)
  assert.equal(report.candidate.durationMsPerAccepted, 1200)
  assert.equal(report.candidate.costUsdPerAccepted, 0.25)
  assert.equal(report.baseline.costUsdPerAccepted, null)
})

test('schema 3 external Agent counterfactual does not inherit the original native endpoint verdict', () => {
  const native = { ...routeA, capabilities: capabilities(50) }
  const agent = {
    agentId: 'codex', runtime: 'codex', model: 'agent-static', revision: 'agent-r1', scores: capabilities(95),
  }
  const agentReplay = {
    schemaVersion: 3, candidates: [native, agent], request, profile,
    facts: { endpoints: {}, feedback: {}, previous: null, agentEndpoints: {}, agentFeedback: {} },
    settings: {}, now: NOW - DAY,
  }
  const record = {
    id: 'agent-unknown', agentReplay,
    agentShadow: { proposal: null, route: endpoint(native) },
    ...accepted(native),
  }
  const unbind = { ...candidate, candidateId: 'agent-tier', bindings: { review: null } }
  const [report] = evaluate([record], [unbind]).candidates
  assert.equal(report.changed, 1)
  assert.equal(report.decisions[0].candidate.route.agentId, 'codex')
  assert.equal(report.baseline.samples, 1)
  assert.equal(report.baseline.acceptRate, 1)
  assert.equal(report.candidate.samples, 0)
  assert.equal(report.candidate.acceptRate, null)
  assert.equal(report.candidate.wilson95, null)
  assert.equal(report.candidate.retryPerAccepted, null)
  assert.equal(report.candidate.costUsdPerAccepted, null)
  assert.equal(report.quality.evidence, 'oneSided')
  assert.equal(report.unjudged, 0)
})

test('aggregates candidate rejected reasons and observed baseline failure categories', () => {
  const rejectAll = { ...candidate, settings: { thresholds: { medium: 100 } }, bindings: { review: null } }
  const record = snapshot('failures', routeA, {
    execution: {
      endpoint: endpoint(routeA), status: 'completed', verdict: 'rework', at: NOW,
      failureCategory: 'timeout', failureCategories: ['provider'],
    },
  })
  const [report] = evaluate([record], [rejectAll]).candidates
  assert.equal(report.decisions[0].candidate.route, null)
  assert.equal(report.failurePatterns.candidate.rejectedReasons.quality, 2)
  assert.equal(report.failurePatterns.baseline.failureCategories.timeout, 1)
  assert.equal(report.failurePatterns.baseline.failureCategories.provider, 1)
  assert.equal(report.baseline.samples, 1)
  assert.equal(report.baseline.acceptRate, 0)
  assert.equal(report.candidate.acceptRate, null)
  assert.equal(report.contextUtilization, null)
  assert.equal(report.unknownReasons.contextUtilization, 1)
})

test('reports unjudged and ambiguous execution reasons without turning unknown into failure', () => {
  const missing = snapshot('missing')
  const ambiguous = snapshot('ambiguous', routeA, {
    executions: [
      { endpoint: endpoint(routeA), status: 'completed' },
      { endpoint: endpoint(routeB), status: 'completed' },
    ],
    outcome: { verdict: 'accepted', time: NOW },
  })
  const [report] = evaluate([missing, ambiguous]).candidates
  assert.equal(report.paired, 2)
  assert.equal(report.unjudged, 2)
  assert.equal(report.unjudgedReasons.missingExecution, 1)
  assert.equal(report.unjudgedReasons.ambiguousExecution, 1)
  assert.equal(report.candidate.samples, 0)
  assert.equal(report.candidate.acceptRate, null)
  assert.equal(report.coverage, 0)
  assert.equal(report.conclusion, 'keepShadow')
  const [empty] = evaluate([]).candidates
  assert.equal(empty.paired, 0)
  assert.equal(empty.candidate.acceptRate, null)
  assert.equal(empty.conclusion, 'hold')
  assert.ok(['hold', 'keepShadow', 'manualReview'].includes(empty.conclusion))
})

test('deduplicates explicit execution outcomes without hiding unknown resource coverage', () => {
  const observed = accepted(routeB, {
    executionId: 'execution-1', retryCount: 2, repairCount: 1, durationMs: 1200,
  })
  const duplicate = structuredClone(observed)
  const [report] = evaluate([
    snapshot('original', routeA, observed),
    snapshot('duplicate', routeA, duplicate),
  ]).candidates
  assert.equal(report.snapshots, 1)
  assert.equal(report.paired, 1)
  assert.equal(report.duplicateOutcomes, 1)
  assert.equal(report.candidate.accepted, 1)
  assert.equal(report.candidate.samples, 1)
  assert.equal(report.candidate.retryPerAccepted, 2)
  assert.equal(report.candidate.repairPerAccepted, 1)
  assert.equal(report.candidate.costUsdPerAccepted, null)
  assert.deepEqual(report.candidate.resourceCoverage.costUsd, { samples: 0, unknown: 1 })
  assert.equal(report.unknownReasons['candidate.costUsd'], 1)
  assert.equal(report.coverage, 1)
  assert.equal(report.metricCoverage.contextUtilization.unknown, 1)

  const replayRecord = snapshot('same-snapshot', routeA, accepted(routeB))
  const [snapshotReport] = evaluate([replayRecord, structuredClone(replayRecord)]).candidates
  assert.equal(snapshotReport.duplicateOutcomes, 1)
  assert.equal(snapshotReport.candidate.samples, 1)
})

test('conflicting explicit execution identities stay unjudged and absent identities are not inferred', () => {
  const first = accepted(routeB, { executionId: 'execution-conflict', costUsd: 0.1 })
  const conflicting = accepted(routeB, { executionId: 'execution-conflict', costUsd: 0.2 })
  const [conflict] = evaluate([
    snapshot('conflict-a', routeA, first),
    snapshot('conflict-b', routeA, conflicting),
  ]).candidates
  assert.equal(conflict.paired, 2)
  assert.equal(conflict.unjudged, 2)
  assert.equal(conflict.unjudgedReasons.conflictingExecution, 2)
  assert.equal(conflict.candidate.samples, 0)
  assert.equal(conflict.candidate.costUsdPerAccepted, null)
  assert.equal(conflict.coverage, 0)

  const [unidentified] = evaluate([
    snapshot('anonymous-a', routeA, accepted(routeB)),
    snapshot('anonymous-b', routeA, accepted(routeB)),
  ]).candidates
  assert.equal(unidentified.duplicateOutcomes, 0)
  assert.equal(unidentified.candidate.samples, 2)
})

test('aggregates available snapshot metrics and injected prompt and retrieval scorers', () => {
  const record = snapshot('metrics', routeA, {
    contextUtilization: 0.5,
    retrievalUsefulness: 0.75,
    artifactReuse: true,
    userIntervention: 2,
    ...accepted(routeA, { retryCount: 0, repairCount: 0, durationMs: 500, costUsd: 0.1 }),
  })
  const calls = []
  const [report] = evaluate([record], [{ ...candidate, bindings: { review: 'fixture/a' } }], {
    scorers: {
      prompt(context) {
        calls.push(context)
        return { score: context.policy.settings.promptScore ?? 0.5 }
      },
      retrieval: () => 0.25,
    },
  }).candidates
  assert.equal(report.changed, 0)
  assert.equal(report.observed.unchanged.accepted, 1)
  assert.equal(report.contextUtilization, 0.5)
  assert.equal(report.retrievalUsefulness, 0.75)
  assert.equal(report.artifactReuse, 1)
  assert.equal(report.userIntervention, 2)
  assert.equal(report.scores.prompt, 0.5)
  assert.equal(report.scores.retrieval, 0.25)
  assert.equal(report.scoreCoverage.prompt.samples, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].snapshot.id, 'metrics')
  assert.equal(calls[0].baseline.route.model, 'a')
})
