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
  assert.equal(report.cost.unknownNodes, 1)
  assert.equal(report.additionalPlannerCalls, 0)
  assert.ok(report.schedulerDurationMs >= 0)
  assert.ok(report.schedulerOverhead.milliseconds >= 0)
  assert.equal(report.schedulerOverhead.estimated, true)
  assert.equal(report.delegationEffectiveness.qualityMeasured, false)
  const comparison = createGraphReport([reused])
  assert.equal(comparison.byMode.STATIC_GRAPH.runs, 1)
})
