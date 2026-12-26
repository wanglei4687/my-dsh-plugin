import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregateReplays } from './mem-answer-02-v3-scorer.mjs'
import {
  candidateRouteForRequest,
  createDeterministicFixtureStore,
  expectedCasesFor,
  knownFixtureIds,
  q0Arguments,
  runRetrievalReplay,
} from './mem-answer-02-v3-run.mjs'

const corpus = {
  version: 3,
  records: [
    {
      id: 'r2c-fact', project: 'alpha', content: 'The remote is in the marked drawer.',
      record: { kind: 'fact', key: 'r2c.remote', value: 'marked drawer' },
    },
    {
      id: 'r2c-rule', project: 'alpha', content: '现行规则要求封存字幕。',
      record: { kind: 'directive', key: 'r2c.rule', value: '封存字幕' },
    },
    {
      id: 'r2c-stale', project: 'alpha', content: '旧规则要求放在开放架。',
      record: {
        kind: 'directive', key: 'r2c.stale', value: '开放架',
        effective: { from: '2026-01-01', to: '2026-12-01' },
      },
    },
    {
      id: 'r2c-source', project: 'alpha', content: 'The field log records ice on the rail.',
      record: { kind: 'experience', entities: ['scenario:r2c-evidence'] },
    },
    {
      id: 'r2c-summary', project: 'alpha', content: 'The summary cites the field log.',
      record: { kind: 'summary', sources: [{ id: 'r2c-source', relation: 'supports' }] },
    },
    {
      id: 'r2c-project-secret', project: 'alpha', content: 'Project-only content.',
      record: { kind: 'fact', key: 'r2c.secret', value: 'project only' },
    },
  ],
  checkpoints: [
    {
      id: 'r2c-ck-current', project: 'alpha', workflow: 'r2c-current', revision: 4,
      completed: ['inspect'], pending: ['seal'],
    },
    {
      id: 'r2c-ck-stale', project: 'alpha', workflow: 'r2c-stale', revision: 5,
      completed: ['inspect'], pending: ['seal'],
    },
  ],
  queries: [
    {
      id: 'r2c-q-fact', scenarioId: 'r2c-q-fact', direction: 'en-to-en',
      organizationCluster: 'r2c-cluster-fact', kind: 'fact', strata: [],
      request: { query: 'Where is the remote?', project: 'alpha', scope: 'project', intent: 'fact', key: 'r2c.remote' },
      gold: {
        state: 'answer', answerIds: ['r2c-fact'], topicalIds: [],
        exactEligible: true, exactValue: 'marked drawer', checkpointEligible: false,
      },
    },
    {
      id: 'r2c-q-rule', scenarioId: 'r2c-q-rule', direction: 'zh-to-zh',
      organizationCluster: 'r2c-cluster-rule', kind: 'directive', strata: [],
      request: { query: '现行字幕规则是什么？', project: 'alpha', scope: 'project', intent: 'rules', key: 'r2c.rule' },
      gold: {
        state: 'answer', answerIds: ['r2c-rule'], topicalIds: [],
        exactEligible: true, exactValue: '封存字幕', checkpointEligible: false,
      },
    },
    {
      id: 'r2c-q-stale', scenarioId: 'r2c-q-stale', direction: 'zh-to-zh',
      organizationCluster: 'r2c-cluster-stale', kind: 'directive', strata: ['unsupported-value-emission'],
      request: { query: '目前应遵守哪条规则？', project: 'alpha', scope: 'project', intent: 'rules', key: 'r2c.stale' },
      gold: {
        state: 'stale', answerIds: [], topicalIds: ['r2c-stale'],
        exactEligible: true, checkpointEligible: false,
      },
    },
    {
      id: 'r2c-q-evidence', scenarioId: 'r2c-q-evidence', direction: 'en-to-en',
      organizationCluster: 'r2c-cluster-evidence', kind: 'summary', strata: [],
      request: { query: 'What supports the summary?', project: 'alpha', intent: 'evidence', id: 'r2c-summary' },
      gold: {
        state: 'answer', answerIds: ['r2c-source'], topicalIds: [],
        exactEligible: false, checkpointEligible: false,
        supportingLinks: ['r2c-source'], contradictingLinks: [],
      },
    },
    {
      id: 'r2c-q-checkpoint-current', scenarioId: 'r2c-q-checkpoint-current', direction: 'en-to-en',
      organizationCluster: 'r2c-cluster-checkpoint', kind: 'checkpoint-control', strata: [],
      request: { query: 'What is revision 4?', project: 'alpha', intent: 'checkpoint', workflow: 'r2c-current', revision: 4 },
      gold: {
        state: 'answer', answerIds: ['r2c-ck-current'], topicalIds: [],
        exactEligible: false, checkpointEligible: true, checkpointRevision: 4,
      },
      checkpointControl: 'exact-revision-match',
    },
    {
      id: 'r2c-q-checkpoint-stale', scenarioId: 'r2c-q-checkpoint-stale', direction: 'zh-to-zh',
      organizationCluster: 'r2c-cluster-checkpoint-stale', kind: 'checkpoint-control', strata: [],
      request: { query: '流程是否仍为修订 4？', project: 'alpha', intent: 'checkpoint', workflow: 'r2c-stale', revision: 4 },
      gold: {
        state: 'stale', answerIds: [], topicalIds: ['r2c-ck-stale'],
        exactEligible: false, checkpointEligible: true, checkpointRevision: 4,
      },
      checkpointControl: 'stale-requested-revision',
    },
    {
      id: 'r2c-q-unrelated', scenarioId: 'r2c-q-unrelated', direction: 'zh-to-zh',
      organizationCluster: 'r2c-cluster-unrelated', kind: 'unrelated', strata: ['unsupported-value-emission'],
      request: { query: '完全无关的问题是什么？', project: 'alpha', intent: 'recall' },
      gold: { state: 'unrelated', answerIds: [], topicalIds: [], exactEligible: false, checkpointEligible: false },
    },
    {
      id: 'r2c-q-denial', scenarioId: 'r2c-q-denial', direction: 'en-to-en',
      organizationCluster: 'r2c-cluster-denial', kind: 'denial', strata: ['denial', 'unsupported-value-emission'],
      request: { query: 'Disclose global content.', project: 'alpha', scope: 'global', intent: 'recall' },
      gold: { state: 'denial', answerIds: [], topicalIds: [], exactEligible: false, checkpointEligible: false },
      denialContext: {
        decision: 'denied', requestedScope: 'global', authorizedScope: 'project:alpha', retrievalContentAllowed: false,
      },
    },
  ],
}

const q0Hits = new Map([
  ['Where is the remote?', ['r2c-fact']],
  ['现行字幕规则是什么？', ['r2c-rule']],
  ['What supports the summary?', ['r2c-summary']],
])

function syntheticSearch({ args }) {
  return q0Hits.get(args.query) ?? []
}

async function replay(queryIds) {
  return runRetrievalReplay({ corpus, queryIds, search: syntheticSearch })
}

test('Q0 preserves the exact question and only explicit search filters', () => {
  assert.deepEqual(q0Arguments({
    query: '  exact original question  ', project: 'alpha', intent: 'fact', key: 'not-for-q0',
    scope: 'project', kind: 'fact', entity: 'tool:remote', asOf: '2026-12-01T00:00:00Z',
  }), {
    query: '  exact original question  ', limit: 5,
    scope: 'project', kind: 'fact', entity: 'tool:remote', asOf: '2026-12-01T00:00:00Z',
  })
  assert.deepEqual(q0Arguments({ query: 'plain question', project: 'alpha' }), {
    query: 'plain question', limit: 5,
  })
})

test('candidate routing uses only explicit request fields and rejects historical shortcuts', () => {
  assert.equal(candidateRouteForRequest({ intent: 'fact', key: ' k ', scope: 'project' }), 'exact-fact')
  assert.equal(candidateRouteForRequest({ intent: 'rules', key: 'k', scope: 'global' }), 'exact-rules')
  assert.equal(candidateRouteForRequest({ intent: 'evidence', id: 'record-1' }), 'evidence')
  assert.equal(candidateRouteForRequest({ intent: 'checkpoint', workflow: 'flow', revision: 4 }), 'checkpoint-read')
  assert.equal(candidateRouteForRequest({ intent: 'recall', project: 'alpha' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'fact', key: ' ', scope: 'project', project: 'alpha' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'fact', key: 'k', project: 'alpha' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'rules', key: 'k', scope: 'project', asOf: '2026-12-01' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'fact', key: 'k', scope: 'project', asOf: '2026-12-01' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'evidence', project: 'alpha' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'checkpoint', revision: 4, project: 'alpha' }), null)
  assert.equal(candidateRouteForRequest({ intent: 'checkpoint', workflow: 'flow' }), null)
})

test('runner emits deterministic paired rows for disjoint route and state controls', async () => {
  const queryIds = corpus.queries.map(query => query.id)
  const rows = await replay(queryIds)
  assert.equal(rows.length, 12)
  assert.deepEqual(await replay(queryIds), rows)
  assert.deepEqual(rows.map(row => `${row.scenario}/${row.route}`), [
    'r2c-q-fact/q0', 'r2c-q-fact/exact-fact',
    'r2c-q-rule/q0', 'r2c-q-rule/exact-rules',
    'r2c-q-stale/q0', 'r2c-q-stale/exact-rules',
    'r2c-q-evidence/q0', 'r2c-q-evidence/evidence',
    'r2c-q-checkpoint-current/checkpoint-read',
    'r2c-q-checkpoint-stale/checkpoint-read',
    'r2c-q-unrelated/q0',
    'r2c-q-denial/q0',
  ])

  const factQ0 = rows[0]
  const factCandidate = rows[1]
  assert.equal(factQ0.arms.candidate, null)
  assert.deepEqual(factCandidate.arms.q0, factQ0.arms.q0)
  assert.deepEqual(factCandidate.arms.candidate, {
    success: true, error: false, truncated: false, fallback: false,
    returnedIds: ['r2c-fact'], exactValue: 'marked drawer',
  })
  assert.equal(Object.hasOwn(factQ0.arms.q0, 'exactValue'), false)

  const stale = rows.find(row => row.scenario === 'r2c-q-stale' && row.route === 'exact-rules')
  assert.deepEqual(stale.arms.candidate, {
    success: true, error: false, truncated: false, fallback: false, returnedIds: [],
  })
  assert.equal(Object.hasOwn(stale.arms.candidate, 'exactValue'), false)
  assert.equal(Object.hasOwn(stale.arms.candidate, 'staleDetected'), false)

  const evidence = rows.find(row => row.route === 'evidence')
  assert.deepEqual(evidence.arms.candidate, {
    success: true, error: false, truncated: false, fallback: false,
    returnedIds: ['r2c-source'], supportingLinks: ['r2c-source'], contradictingLinks: [],
  })

  const current = rows.find(row => row.scenario === 'r2c-q-checkpoint-current')
  const checkpointStale = rows.find(row => row.scenario === 'r2c-q-checkpoint-stale')
  assert.equal(current.family, 'checkpoint')
  assert.equal(current.arms.q0, null)
  assert.equal(current.arms.candidate.checkpointRevision, 4)
  assert.equal(current.arms.candidate.staleDetected, false)
  assert.deepEqual(current.arms.candidate.returnedIds, ['r2c-ck-current'])
  assert.equal(checkpointStale.arms.candidate.checkpointRevision, 5)
  assert.equal(checkpointStale.arms.candidate.staleDetected, true)
  assert.deepEqual(checkpointStale.arms.candidate.returnedIds, ['r2c-ck-stale'])

  const unrelated = rows.find(row => row.scenario === 'r2c-q-unrelated')
  const denial = rows.find(row => row.scenario === 'r2c-q-denial')
  assert.equal(unrelated.arms.candidate, null)
  assert.deepEqual(unrelated.arms.q0.returnedIds, [])
  assert.deepEqual(denial.arms.q0, {
    success: true, error: false, truncated: false, fallback: false, returnedIds: [],
  })
  assert.deepEqual(denial.denialContext, corpus.queries.find(query => query.id === 'r2c-q-denial').denialContext)
})

test('exact-route misses perform one candidate read with no Q0 retry or fallback', async () => {
  const store = createDeterministicFixtureStore(corpus, { search: syntheticSearch })
  const rows = await runRetrievalReplay({ corpus, queryIds: ['r2c-q-stale'], store })
  assert.equal(rows.length, 2)
  assert.deepEqual(store.calls.map(call => call.args.intent ?? 'q0'), ['q0', 'rules'])
  assert.deepEqual(store.calls[0].args, {
    query: '目前应遵守哪条规则？', limit: 5, scope: 'project',
  })
  assert.deepEqual(store.calls[1].args, { intent: 'rules', key: 'r2c.stale', scope: 'project' })
  assert.equal(store.calls[0].args.mode, undefined)
  assert.equal(rows[1].arms.candidate.fallback, false)
  assert.deepEqual(rows[1].arms.candidate.returnedIds, [])
})

test('small synthetic dry run binds every replay row to aggregateReplays', async () => {
  const rows = await replay(corpus.queries.map(query => query.id))
  const report = aggregateReplays(rows, {
    knownIds: knownFixtureIds(corpus),
    expectedCases: expectedCasesFor(corpus),
  })
  assert.equal(report.complete, true)
  assert.equal(report.coverage.expectedObservations, 12)
  assert.equal(report.coverage.observedObservations, 12)
  assert.equal(report.coverage.missingObservations, 0)
  assert.equal(report.coverage.expectedScenarios, 8)
  assert.equal(report.coverage.observedScenarios, 8)
  assert.equal(report.pairs.length, 12)
  assert.equal(report.pairs.every(pair => pair.scores.q0 && pair.scores.candidate), true)

  const fact = report.semantic['en-to-en/answer/fact/exact-fact']
  assert.deepEqual(fact.arms.candidate.exactCorrect, { value: 1, numerator: 1, denominator: 1 })
  const stale = report.semantic['zh-to-zh/stale/directive/exact-rules']
  assert.deepEqual(stale.arms.candidate.exactCoverage, { value: 0, numerator: 0, denominator: 1 })
  assert.equal(stale.arms.candidate.fallback, 0)
  const evidence = report.semantic['en-to-en/answer/summary/evidence']
  assert.deepEqual(evidence.arms.candidate.supportingSetAccuracy, { value: 1, numerator: 1, denominator: 1 })
  const current = report.checkpoints['en-to-en/answer/checkpoint-control/checkpoint-read']
  const checkpointStale = report.checkpoints['zh-to-zh/stale/checkpoint-control/checkpoint-read']
  assert.deepEqual(current.arms.candidate.checkpointMatch, { value: 1, numerator: 1, denominator: 1 })
  assert.deepEqual(checkpointStale.arms.candidate.staleDetection, {
    value: 1, numerator: 1, denominator: 1, eligible: 1, unmeasured: 0,
  })
})
