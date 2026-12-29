import test from 'node:test'
import assert from 'node:assert/strict'
import { createRetrieval, createMemoryRetrievalSource, createTaskRetrievalSource, createArtifactRetrievalSource, RETRIEVAL_SCHEMA } from '../retrieval.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function source(id, results, options = {}) {
  return {
    id,
    type: options.type ?? 'memory',
    locality: options.locality ?? 'local',
    ...(options.localities ? { localities: options.localities } : {}),
    search: options.search ?? (async () => results),
    ...(options.authorize ? { authorize: options.authorize } : {}),
    ...(options.available != null ? { available: options.available } : {}),
  }
}

function status(result, id) {
  return result.sources.find(item => item.id === id)
}

const hit = (id, content, extra = {}) => ({ id, content, ...extra })

test('exports the versioned API and fuses source rankings with bounded fan-out', async () => {
  let active = 0
  let peak = 0
  const makeRankedSource = (id, hits) => source(id, null, {
    type: 'document',
    search: async () => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active -= 1
      return hits
    },
  })
  const retrieval = createRetrieval({
    sources: [
      makeRankedSource('a', [hit('a1', 'alpha top'), hit('a2', 'alpha second')]),
      makeRankedSource('b', [hit('b1', 'alpha top')]),
      makeRankedSource('c', []),
    ],
    maxConcurrency: 2,
  })

  const first = await retrieval.retrieve({ query: 'alpha', limit: 10 })
  const second = await retrieval.retrieve({ query: 'alpha', limit: 10 })

  assert.equal(RETRIEVAL_SCHEMA, 'dsh-retrieval/v1')
  assert.equal(first.schema, RETRIEVAL_SCHEMA)
  assert.equal(first.policyVersion, 'ip-05/v1')
  assert.equal(peak, 2)
  assert.deepEqual(first.results.map(item => item.sourceId), ['a', 'b', 'a'])
  assert.deepEqual(second.results, first.results)
  assert.ok(first.results[0].relevanceScore > first.results[2].relevanceScore)
  assert.equal(status(first, 'c').status, 'ok')
  assert.equal(status(first, 'c').hits, 0)
  for (const item of first.results) {
    assert.equal(item.untrusted, true)
    assert.equal(typeof item.sourceType, 'string')
    assert.equal(typeof item.excerpt, 'string')
    assert.equal(typeof item.relevanceScore, 'number')
    assert.ok(Object.hasOwn(item, 'provenance'))
    assert.ok(Object.hasOwn(item, 'freshness'))
    assert.ok(Object.hasOwn(item, 'accessScope'))
    assert.ok(Object.hasOwn(item, 'recoveryReference'))
    assert.ok(item.estimatedContextCost > 0)
    assert.ok(Array.isArray(item.matchedBy))
  }
})

test('prioritizes exact id and applies structured filters and relevance signals', async () => {
  const current = Date.parse('2026-12-29T00:00:00Z')
  const exactSource = source('memory', [
    hit('ordinary', 'alpha ordinary', { fingerprint: 'ordinary' }),
    hit('wanted', 'alpha wanted', { fingerprint: 'wanted', matchedBy: ['fts'] }),
  ])
  const exact = await createRetrieval({ sources: [exactSource] }).retrieve({ query: 'alpha', exactId: 'wanted' })
  assert.equal(exact.results[0].recoveryReference, 'wanted')
  assert.ok(exact.results[0].matchedBy.includes('exact'))

  const filterSource = source('memory', [
    hit('one', 'alpha', { kind: 'fact', metadata: { project: 'p1', tags: ['keep'] } }),
    hit('two', 'alpha', { kind: 'note', metadata: { project: 'p1', tags: ['keep'] } }),
    hit('three', 'alpha', { kind: 'fact', metadata: { project: 'p2', tags: ['keep'] } }),
  ])
  const filtered = await createRetrieval({ sources: [filterSource] }).retrieve({
    query: 'alpha', filters: { kind: 'fact', project: 'p1', tags: 'keep' },
  })
  assert.deepEqual(filtered.results.map(item => item.recoveryReference), ['one'])

  const signals = source('memory', [
    hit('plain', 'alpha plain', { fingerprint: 'plain' }),
    hit('old', 'alpha old', { fingerprint: 'old', updatedAt: '2025-01-01T00:00:00Z' }),
    hit('recent', 'alpha recent', { fingerprint: 'recent', updatedAt: '2026-12-28T00:00:00Z' }),
    hit('important', 'alpha important', { fingerprint: 'important', importance: 1 }),
    hit('project', 'alpha project', { fingerprint: 'project', projectRelevance: 1 }),
  ])
  const ranked = await createRetrieval({ sources: [signals], now: () => current }).retrieve({ query: 'alpha', limit: 10 })
  const scores = Object.fromEntries(ranked.results.map(item => [item.recoveryReference, item.relevanceScore]))
  assert.ok(scores.recent > scores.old)
  assert.ok(scores.important > scores.plain)
  assert.ok(scores.project > scores.plain)
})

test('deduplicates by content fingerprint and source identity and merges match channels', async () => {
  const retrieval = createRetrieval({
    sources: [
      source('a', [
        hit('first', 'same alpha', { matchedBy: ['keyword'] }),
        hit('duplicate', 'same alpha', { matchedBy: ['fts'] }),
      ]),
      source('b', [hit('other-source', 'same alpha', { matchedBy: ['keyword'] })]),
    ],
  })
  const result = await retrieval.retrieve({ query: 'alpha', limit: 10 })

  assert.equal(result.results.length, 2)
  assert.deepEqual(new Set(result.results.map(item => item.sourceId)), new Set(['a', 'b']))
  const a = result.results.find(item => item.sourceId === 'a')
  assert.deepEqual(a.matchedBy.sort(), ['fts', 'keyword'])
  assert.equal(a.recoveryReference, 'first')
})

test('private retrieval requires local sources and uses lexical fallback for unproven embeddings', async () => {
  let remoteCalls = 0
  let unknownCalls = 0
  let localRequest
  const local = source('local', [hit('private', 'private alpha')], {
    localities: { storage: 'local', retrieval: 'local', embedding: 'local', modelInference: 'local' },
    search: async request => {
      localRequest = request
      return [hit('private', 'private alpha')]
    },
  })
  const remote = source('remote', null, {
    locality: 'remote',
    authorize: async () => { throw new Error('remote semantic authorize must not receive private context') },
    search: async () => { remoteCalls += 1; return [hit('remote', 'must not leak')] },
  })
  const unknown = source('unknown', null, {
    locality: 'unknown',
    search: async () => { unknownCalls += 1; return [hit('unknown', 'must not leak')] },
  })
  const semantic = await createRetrieval({ sources: [local, remote, unknown] }).retrieve(
    { query: 'private alpha', semantic: true },
    { accessScope: 'private' },
  )

  assert.deepEqual(semantic.results.map(item => item.sourceId), ['local'])
  assert.equal(localRequest.query, 'private alpha')
  assert.equal(localRequest.semantic, true)
  assert.equal(remoteCalls, 0)
  assert.equal(unknownCalls, 0)
  assert.equal(status(semantic, 'remote').status, 'denied')
  assert.equal(status(semantic, 'remote').hits, 0)
  assert.equal(status(semantic, 'unknown').status, 'denied')
  assert.equal(status(semantic, 'unknown').hits, 0)

  let baselineRequest
  const baseline = await createRetrieval({
    sources: [source('remote', null, {
      locality: 'remote',
      search: async request => {
        baselineRequest = request
        return [hit('lexical', 'private alpha', { matchedBy: ['keyword'] })]
      },
    })],
  }).retrieve({ query: 'private alpha' }, { accessScope: 'private' })
  assert.equal(baselineRequest, undefined)
  assert.deepEqual(baseline.results, [])
  assert.equal(status(baseline, 'remote').status, 'denied')
  assert.equal(status(baseline, 'remote').reason, 'local-only-retrieval')
})

test('begin denial and late revocation disclose zero hits', async () => {
  let deniedSearches = 0
  const denied = source('denied', null, {
    authorize: async () => ({ ok: false, reason: 'denied' }),
    search: async () => { deniedSearches += 1; return [hit('secret', 'secret')] },
  })
  const deniedResult = await createRetrieval({ sources: [denied] }).retrieve({ query: 'secret' })
  assert.equal(deniedSearches, 0)
  assert.equal(deniedResult.results.length, 0)
  assert.equal(status(deniedResult, 'denied').status, 'denied')
  assert.equal(status(deniedResult, 'denied').hits, 0)

  const started = deferred()
  const pending = deferred()
  let revision = 1
  const stale = source('stale', null, {
    authorize: async phase => phase === 'begin' || revision === 1 ? { ok: true } : { ok: false, reason: 'denied' },
    search: async () => {
      started.resolve()
      await pending.promise
      return [hit('secret', 'secret alpha')]
    },
  })
  const retrieving = createRetrieval({ sources: [stale] }).retrieve({ query: 'alpha' })
  await started.promise
  revision = 2
  pending.resolve()
  const staleResult = await retrieving

  assert.equal(staleResult.results.length, 0)
  assert.equal(status(staleResult, 'stale').status, 'stale')
  assert.equal(status(staleResult, 'stale').hits, 0)
  assert.equal(staleResult.estimatedTokens, 0)
})

test('a failed or missing source degrades without affecting healthy sources', async () => {
  const retrieval = createRetrieval({
    sources: [
      source('broken', null, { search: async () => { throw new Error('owner failed') } }),
      source('healthy', [hit('ok', 'alpha healthy')]),
      source('off', [hit('off', 'alpha off')], { available: false }),
    ],
  })
  const result = await retrieval.retrieve({ query: 'alpha', sources: ['broken', 'healthy', 'off', 'missing'] })

  assert.deepEqual(result.results.map(item => item.sourceId), ['healthy'])
  assert.equal(status(result, 'broken').status, 'unavailable')
  assert.equal(status(result, 'broken').hits, 0)
  assert.equal(status(result, 'off').status, 'unavailable')
  assert.equal(status(result, 'missing').status, 'unavailable')
  assert.equal(status(result, 'missing').reason, 'source-missing')
  assert.equal(status(result, 'healthy').status, 'ok')
})

test('cancellation interrupts pending fan-out and is not reported as a successful empty search', async () => {
  const started = deferred()
  const never = deferred()
  const controller = new AbortController()
  const pending = source('pending', null, {
    search: async () => {
      started.resolve()
      return never.promise
    },
  })
  const retrieval = createRetrieval({ sources: [pending] })
  const retrieving = retrieval.retrieve({ query: 'alpha', signal: controller.signal })
  await started.promise
  controller.abort()
  const result = await retrieving

  assert.equal(result.results.length, 0)
  assert.equal(status(result, 'pending').status, 'cancelled')
  assert.equal(status(result, 'pending').hits, 0)
  assert.equal(result.truncated, false)

  const alreadyCancelled = new AbortController()
  alreadyCancelled.abort()
  const cancelled = await retrieval.retrieve({ query: 'alpha', signal: alreadyCancelled.signal })
  assert.equal(status(cancelled, 'pending').status, 'cancelled')
  assert.equal(cancelled.sources[0].hits, 0)
})

test('token budgets truncate with conservative costs for unknown estimates', async () => {
  const retrieval = createRetrieval({
    sources: [source('memory', [
      hit('large', 'x'.repeat(40)),
      hit('small', 'yyyy'),
    ])],
    estimateTokens: () => undefined,
  })
  const result = await retrieval.retrieve({ query: 'x', budgetTokens: 10, limit: 10 })

  assert.equal(result.results.length, 1)
  assert.equal(result.results[0].recoveryReference, 'large')
  assert.equal(result.results[0].estimatedContextCost, 10)
  assert.ok(result.results[0].estimatedContextCost > 0)
  assert.equal(result.estimatedTokens, 10)
  assert.equal(result.truncated, true)

  const limited = await retrieval.retrieve({ query: 'x', limit: 1 })
  assert.equal(limited.results.length, 1)
  assert.equal(limited.truncated, true)
})

test('reranker order is applied and reranker failure falls back to baseline', async () => {
  const hits = [hit('first', 'alpha first'), hit('second', 'alpha second')]
  const reranked = await createRetrieval({
    sources: [source('memory', hits)],
    reranker: async results => [...results].reverse(),
  }).retrieve({ query: 'alpha' })
  assert.deepEqual(reranked.results.map(item => item.recoveryReference), ['second', 'first'])

  const fallback = await createRetrieval({
    sources: [source('memory', hits)],
    reranker: async () => { throw new Error('reranker unavailable') },
  }).retrieve({ query: 'alpha' })
  assert.deepEqual(fallback.results.map(item => item.recoveryReference), ['first', 'second'])
  assert.equal(fallback.results.every(item => item.untrusted), true)
})

test('relationship expansion uses returned hits and remains bounded', async () => {
  const retrieval = createRetrieval({
    sources: [source('graph', null, {
      type: 'artifact',
      search: async () => ({
        results: [hit('root', 'alpha root')],
        relationships: [
          hit('related-1', 'alpha related one'),
          hit('related-2', 'alpha related two'),
        ],
      }),
    })],
  })
  const result = await retrieval.retrieve({ query: 'alpha', relationships: { limit: 1 }, limit: 10 })

  assert.equal(result.results.length, 2)
  const related = result.results.find(item => item.recoveryReference === 'related-1')
  assert.ok(related.matchedBy.includes('relationship'))
  assert.equal(result.results.some(item => item.recoveryReference === 'related-2'), false)
  assert.equal(result.truncated, true)
})


test('local-only semantic retrieval uses FTS when embedding inference is not local and skips an unknown reranker', async () => {
  let searchRequest
  let rerankerCalls = 0
  const localStoreRemoteEmbedding = source('memory', null, {
    localities: { storage: 'local', retrieval: 'local', embedding: 'remote', modelInference: 'remote' },
    search: async request => {
      searchRequest = request
      return [hit('fts-hit', 'private alpha', { matchedBy: ['fts'], metadata: { channel: 'fts' } })]
    },
  })
  const result = await createRetrieval({
    sources: [localStoreRemoteEmbedding],
    reranker: async () => { rerankerCalls++; throw new Error('must not receive private hits') },
  }).retrieve({ query: 'private alpha', semantic: true }, { localOnly: true })

  assert.equal(searchRequest.semantic, false)
  assert.equal(rerankerCalls, 0)
  assert.equal(result.results[0].metadata.channel, 'fts')
  assert.deepEqual(result.results[0].matchedBy, ['fts'])
  assert.equal(status(result, 'memory').status, 'ok')
  assert.equal(status(result, 'memory').retrievalMode, 'keyword')
  assert.equal(status(result, 'memory').fallback, true)
  assert.equal(status(result, 'memory').fallbackReason, 'embedding-locality-unproven')
  assert.equal(status(result, 'memory').localities.embedding, 'remote')
  assert.deepEqual(result.reranker, {
    status: 'skipped', reason: 'local-only-inference-unproven', inferenceLocality: 'unknown',
  })
})

test('task source retrieves structured output with session and execution evidence metadata', async () => {
  const scope = { ownerKey: 'owner', projectKey: 'project', sessionId: 'session-1', taskId: 'task-1' }
  const task = {
    taskId: 'task-1', projectKey: 'project', sessionId: 'session-1', objective: { text: 'Implement retrieval' },
    status: 'COMPLETED', executionStatus: 'SUCCEEDED', verificationStatus: 'PASSED', updatedAt: '2026-12-29T00:00:00Z',
    nodes: [{ nodeId: 'implement' }], attempts: [{ executionId: 'execution-1' }],
    outputs: { implement: { decision: 'usable-output-marker', passed: true } },
  }
  const sourceAdapter = createTaskRetrievalSource({
    resolveScope: async () => scope,
    service: { list: async () => [task], inspect: async () => task },
  })
  const result = await createRetrieval({ sources: [sourceAdapter] }).retrieve({ query: 'usable-output-marker', exactId: 'task-1' })

  assert.equal(result.results.length, 1)
  assert.match(result.results[0].excerpt, /usable-output-marker/)
  assert.deepEqual(result.results[0].recoveryReference, { source: 'task', id: 'task-1', taskId: 'task-1', nodeId: 'implement' })
  assert.equal(result.results[0].metadata.sessionId, 'session-1')
  assert.deepEqual(result.results[0].metadata.executionIds, ['execution-1'])
  assert.equal(result.results[0].metadata.evidenceKind, 'task-output')
  assert.equal(result.results[0].provenance.verificationStatus, 'PASSED')
})

test('task source fails closed when the project scope changes during asynchronous retrieval', async () => {
  const scope = { ownerKey: 'owner', projectKey: 'project-a' }
  const task = {
    taskId: 'task-1', projectKey: 'project-a', objective: { text: 'private alpha' }, status: 'RUNNING',
    executionStatus: 'RUNNING', verificationStatus: 'NOT_APPLICABLE', nodes: [], attempts: [], outputs: {},
  }
  const sourceAdapter = createTaskRetrievalSource({
    resolveScope: async () => ({ ...scope }),
    service: {
      list: async () => { scope.projectKey = 'project-b'; return [task] },
      inspect: async () => task,
    },
  })
  const result = await createRetrieval({ sources: [sourceAdapter] }).retrieve({ query: 'alpha' })
  assert.deepEqual(result.results, [])
  assert.equal(status(result, 'tasks').status, 'stale')
  assert.equal(status(result, 'tasks').reason, 'source-scope-stale')
})

test('artifact source searches existing values and returns bounded provenance and fallback metadata', async () => {
  const scope = { ownerKey: 'owner', projectKey: 'project', sessionId: 'session-1' }
  const task = {
    taskId: 'task-1', projectKey: 'project', sessionId: 'session-1', executionStatus: 'SUCCEEDED',
    verificationStatus: 'PASSED', objective: { text: 'Produce artifact' }, status: 'COMPLETED', nodes: [], attempts: [], outputs: {},
  }
  const sourceAdapter = createArtifactRetrievalSource({
    resolveScope: async () => scope,
    service: {
      list: async () => [task], inspect: async () => task,
      artifacts: async () => [{ artifactId: 'artifact-1', nodeId: 'implement', identityKey: 'identity', createdAt: '2026-12-29T00:00:00Z' }],
      artifact: async () => ({ value: { evidence: 'artifact-content-marker' } }),
    },
  })
  const result = await createRetrieval({ sources: [sourceAdapter] }).retrieve({ query: 'artifact-content-marker' })
  assert.equal(result.results.length, 1)
  assert.match(result.results[0].excerpt, /artifact-content-marker/)
  assert.equal(result.results[0].metadata.valueRead, true)
  assert.equal(result.results[0].metadata.fallback, false)
  assert.equal(result.results[0].metadata.sessionId, 'session-1')
  assert.equal(result.results[0].metadata.executionStatus, 'SUCCEEDED')
  assert.equal(result.results[0].accessScope, 'project')
})

test('local-only lexical retrieval also requires proven local storage and retrieval', async () => {
  let remoteCalls = 0
  const remote = source('remote', null, {
    locality: 'remote',
    search: async () => { remoteCalls += 1; return [hit('secret', 'private alpha')] },
  })
  const local = source('local', [hit('safe', 'private alpha')], {
    localities: { storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' },
  })
  const result = await createRetrieval({ sources: [remote, local] }).retrieve(
    { query: 'private alpha', semantic: false }, { localOnly: true },
  )

  assert.equal(remoteCalls, 0)
  assert.equal(status(result, 'remote').status, 'denied')
  assert.equal(status(result, 'remote').reason, 'local-only-retrieval')
  assert.deepEqual(result.results.map(item => item.sourceId), ['local'])
})

test('task discovery separates the current task and retrieves relevant historical false and zero outputs', async () => {
  const scope = { ownerKey: 'owner', projectKey: 'project', sessionId: 'session-current', taskId: 'task-current' }
  const task = (taskId, sessionId, structured, projectKey = 'project') => ({
    taskId, projectKey, sessionId, objective: { text: `objective ${taskId}` },
    status: 'COMPLETED', executionStatus: 'SUCCEEDED', verificationStatus: 'PASSED',
    updatedAt: '2026-12-29T00:00:00Z', nodes: [{ nodeId: 'result' }], attempts: [],
    outputs: { result: { text: '', structured } },
  })
  const tasks = [
    task('task-current', 'session-current', 'current secret'),
    task('task-false', 'session-old', false),
    task('task-zero', 'session-older', 0),
    task('task-other-project', 'session-old', false, 'other-project'),
  ]
  const sourceAdapter = createTaskRetrievalSource({
    resolveScope: async () => scope,
    service: { list: async () => tasks, inspect: async id => tasks.find(item => item.taskId === id) },
  })
  const retrieval = createRetrieval({ sources: [sourceAdapter] })

  const falseResult = await retrieval.retrieve({ query: 'false' })
  assert.deepEqual(falseResult.results.map(item => item.recoveryReference.id), ['task-false'])
  assert.equal(falseResult.results[0].excerpt, 'false')
  assert.equal(falseResult.results[0].metadata.discovery, 'historical')

  const zeroResult = await retrieval.retrieve({ query: '0' })
  assert.deepEqual(zeroResult.results.map(item => item.recoveryReference.id), ['task-zero'])
  assert.equal(zeroResult.results[0].excerpt, '0')

  const current = await retrieval.retrieve({ query: 'current secret', exactId: 'task-current' })
  assert.equal(current.results[0].metadata.discovery, 'current')
  assert.match(current.results[0].excerpt, /current secret/)
})

test('equivalent content from distinct authoritative tasks is not deduplicated', async () => {
  const retrieval = createRetrieval({
    sources: [source('tasks', [
      hit('task-1:result', 'same structured result', {
        recoveryReference: { source: 'task', id: 'task-1', taskId: 'task-1' },
      }),
      hit('task-2:result', 'same structured result', {
        recoveryReference: { source: 'task', id: 'task-2', taskId: 'task-2' },
      }),
      hit('task-1:duplicate', 'same structured result', {
        recoveryReference: { source: 'task', id: 'task-1', taskId: 'task-1' },
      }),
    ], { type: 'task' })],
  })
  const result = await retrieval.retrieve({ query: 'same structured', limit: 10 })

  assert.equal(result.results.length, 2)
  assert.deepEqual(new Set(result.results.map(item => item.recoveryReference.taskId)), new Set(['task-1', 'task-2']))
})
