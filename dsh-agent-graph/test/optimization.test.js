import test from 'node:test'
import assert from 'node:assert/strict'
import { createGraphStore } from '../core/store.js'
import { createGraphReport } from '../core/report.js'
import { agent, fixture, graph, tool } from './helpers.js'

test('DIRECT mode bypasses graph creation and graph storage', async t => {
  const { runtime, store } = fixture()
  t.after(() => runtime.close())
  let calls = 0
  const result = await runtime.execute({ mode: 'DIRECT', direct: input => { calls++; return { direct: input.value } }, input: { value: 1 } })
  assert.deepEqual(result, { direct: 1 })
  assert.equal(calls, 1)
  assert.equal(store.listRuns().length, 0)
  await assert.rejects(runtime.execute({ mode: 'OTHER' }), error => error.code === 'invalid-execution-mode')
})

test('artifact reuse rejects stale repository, environment and authorization identities', async t => {
  const store = createGraphStore()
  let calls = 0
  const operations = new Map([['project.test', {
    readOnly: true, sideEffect: false,
    execute: () => { calls++; return { passed: true } },
  }]])
  const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  const contexts = [
    { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' },
    { repositoryState: 'commit-b', environment: 'tool-v1', authorizationScope: 'owner-a' },
    { repositoryState: 'commit-b', environment: 'tool-v2', authorizationScope: 'owner-a' },
    { repositoryState: 'commit-b', environment: 'tool-v2', authorizationScope: 'owner-b' },
    { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' },
  ]
  const runtimes = contexts.map(artifactContext => fixture({ store, operations, artifactContext }))
  t.after(() => { for (const item of runtimes) item.runtime.close() })
  const results = []
  for (const item of runtimes) results.push(await item.runtime.run(definition))
  assert.equal(calls, 4)
  assert.ok(results[4].events.some(event => event.type === 'artifact.reused'))
  assert.equal(results[0].nodes[0].result.resultRef, results[4].nodes[0].result.resultRef)
})

test('side-effecting operations cannot publish reusable artifacts', async t => {
  const operations = new Map([['project.test', { readOnly: true, sideEffect: true, execute: () => ({ passed: true }) }]])
  const { runtime, store } = fixture({
    operations,
    artifactContext: { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' },
  })
  t.after(() => runtime.close())
  const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  const result = await runtime.run(definition)
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'invalid-artifact-operation')
  assert.equal(store.findArtifact('anything'), null)
})

test('artifact identity includes graph id, version and revision', async t => {
  const store = createGraphStore()
  let calls = 0
  const operations = new Map([['project.test', {
    readOnly: true, sideEffect: false,
    execute: () => { calls++; return { passed: true } },
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { runtime } = fixture({ store, operations, artifactContext })
  t.after(() => runtime.close())
  const base = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  const definitions = [
    base,
    { ...base, id: 'other-graph' },
    { ...base, version: 2 },
    { ...base, revision: 2 },
  ]
  for (const definition of definitions) {
    const result = await runtime.run(definition)
    assert.equal(result.status, 'SUCCEEDED')
    assert.equal(result.events.some(event => event.type === 'artifact.reused'), false)
  }
  assert.equal(calls, 4)
})

test('artifact identity normalizes resolved input order and rejects changed values', async t => {
  let calls = 0
  const operations = new Map([['project.test', {
    readOnly: true, sideEffect: false, execute: () => { calls++; return { passed: true } },
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { runtime } = fixture({ operations, artifactContext })
  t.after(() => runtime.close())
  const definition = graph([tool('verify', 'project.test', {
    inputs: { selected: { from: 'input' } }, output: { reuse: true },
  })])
  await runtime.run(definition, { input: { selected: { second: 2, first: 1 } } })
  const reordered = await runtime.run(definition, { input: { selected: { first: 1, second: 2 } } })
  const changed = await runtime.run(definition, { input: { selected: { first: 9, second: 2 } } })
  assert.equal(reordered.events.some(event => event.type === 'artifact.reused'), true)
  assert.equal(changed.events.some(event => event.type === 'artifact.reused'), false)
  assert.equal(calls, 2)
})

test('artifact identity includes every operation-visible upstream value', async t => {
  let upstreamCalls = 0
  let reusableCalls = 0
  const operations = new Map([
    ['source', { readOnly: true, sideEffect: false, execute: () => ({ value: ++upstreamCalls }) }],
    ['project.test', { readOnly: true, sideEffect: false, execute: () => { reusableCalls++; return { passed: true } } }],
  ])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { runtime } = fixture({ operations, artifactContext })
  t.after(() => runtime.close())
  const definition = graph([
    tool('source', 'source'),
    tool('verify', 'project.test', { dependsOn: ['source'], output: { reuse: true } }),
  ])
  await runtime.run(definition)
  const second = await runtime.run(definition)
  assert.equal(second.status, 'SUCCEEDED')
  assert.equal(upstreamCalls, 2)
  assert.equal(reusableCalls, 2)
  assert.equal(second.events.some(event => event.type === 'artifact.reused'), false)
})

test('an existing artifact never makes a side-effecting operation reusable', async t => {
  const store = createGraphStore()
  let calls = 0
  const operation = {
    readOnly: true,
    sideEffect: false,
    execute: () => { calls++; return { passed: true } },
  }
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  const first = fixture({ store, operations: new Map([['project.test', operation]]), artifactContext })
  assert.equal((await first.runtime.run(definition)).status, 'SUCCEEDED')
  const second = fixture({
    store,
    operations: new Map([['project.test', { ...operation, sideEffect: true }]]),
    artifactContext,
  })
  t.after(async () => { await second.runtime.close(); await first.runtime.close() })
  const result = await second.runtime.run(definition)
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'invalid-artifact-operation')
  assert.equal(result.events.some(event => event.type === 'artifact.reused'), false)
  assert.equal(calls, 1)
})

test('concurrent same-identity publication adopts an authorized artifact without rejected or stranded runs', async t => {
  let calls = 0
  let artifactAuthorizations = 0
  let start
  let release
  const bothStarted = new Promise(resolve => { start = resolve })
  const barrier = new Promise(resolve => { release = resolve })
  const operations = new Map([['project.test', {
    readOnly: true,
    sideEffect: false,
    execute: async () => {
      calls++
      if (calls === 2) start()
      await barrier
      return { passed: true }
    },
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { runtime, store } = fixture({
    operations,
    artifactContext,
    authorize: event => {
      if (event.phase === 'artifact') artifactAuthorizations++
      return true
    },
  })
  t.after(() => runtime.close())
  const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  const running = [runtime.run(definition), runtime.run(definition)]
  await bothStarted
  release()
  const results = await Promise.all(running)
  assert.deepEqual(results.map(result => result.status), ['SUCCEEDED', 'SUCCEEDED'])
  assert.equal(calls, 2)
  assert.equal(results[0].nodes[0].result.resultRef, results[1].nodes[0].result.resultRef)
  assert.equal(results.every(result => result.nodes.every(node => node.status !== 'RUNNING')), true)
  assert.equal(artifactAuthorizations, 1)
  assert.equal(results.filter(result => result.events.some(event => event.type === 'artifact.reused')).length, 1)
  assert.equal(store.listRuns().length, 2)
})

test('artifact identity includes declared operation version and build identity', async t => {
  for (const field of ['version', 'build']) {
    let calls = 0
    const operation = {
      readOnly: true,
      sideEffect: false,
      [field]: 'identity-a',
      execute: () => { calls++; return { passed: true } },
    }
    const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
    const { runtime } = fixture({ operations: new Map([['project.test', operation]]), artifactContext })
    const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
    await runtime.run(definition)
    operation[field] = 'identity-b'
    const changed = await runtime.run(definition)
    const reused = await runtime.run(definition)
    assert.equal(changed.events.some(event => event.type === 'artifact.reused'), false, field)
    assert.equal(reused.events.some(event => event.type === 'artifact.reused'), true, field)
    assert.equal(calls, 2, field)
    await runtime.close()
  }
})

test('diagnostics report measured overhead inputs, reuse and unknown token or cost fields', async t => {
  const operations = new Map([['project.test', { readOnly: true, sideEffect: false, execute: () => ({ passed: true }) }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { runtime } = fixture({ operations, artifactContext })
  t.after(() => runtime.close())
  const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  await runtime.run(definition)
  const reused = await runtime.run(definition)
  const report = createGraphReport(reused)
  assert.equal(report.outcome, 'SUCCEEDED')
  assert.equal(report.nodeSuccessRate, 1)
  assert.equal(report.artifactReuse, 1)
  assert.equal(report.usage.totals.input, null)
  assert.equal(report.usage.coveredNodes, 0)
  assert.equal(report.cost.unknownNodes, 0)
  assert.equal(report.cost.unknownAttempts, 0)
  assert.equal(report.cost.totalAttempts, 0)
  assert.equal(report.additionalPlannerCalls, 0)
  assert.ok(report.schedulerDurationMs >= 0)
  assert.ok(report.schedulerOverhead.milliseconds >= 0)
  assert.equal(report.schedulerOverhead.estimated, true)
  assert.equal(report.delegationEffectiveness.qualityMeasured, false)
  const comparison = createGraphReport([reused])
  assert.equal(comparison.byMode.STATIC_GRAPH.runs, 1)
})
