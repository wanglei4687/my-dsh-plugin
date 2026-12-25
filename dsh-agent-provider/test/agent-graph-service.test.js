import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { createAgentGraphRunner } from '../adapters/agent-graph.js'
import { createContractFixtures } from '../contracts/index.js'

function request(id, workspace = `workspace-${id}`, task = id) {
  const value = createContractFixtures()
  const result = structuredClone(value.request)
  result.requestId = `request-${id}`
  result.agentId = 'kimi-code'
  result.model = null
  result.task = [{ type: 'text', text: task }]
  result.workspaceBinding.workspaceId = workspace
  result.scopeTicket.workspaceId = workspace
  result.deadlineMs = Date.now() + 10_000
  return result
}

function graph(nodes, edges, limits) {
  return {
    version: 'agent-graph/v1',
    nodes: nodes.map(id => ({
      id,
      request: request(id),
      ownedFiles: [`${id}/output.txt`],
    })),
    edges: edges.map(([from, to]) => ({ from, to })),
    ...(limits ? { limits } : {}),
  }
}

function continuation({ delays = {}, failResume = 'unsupported' } = {}) {
  const starts = []
  const disposals = []
  let active = 0
  let peak = 0
  return {
    starts,
    disposals,
    get peak() { return peak },
    async start(id, input) {
      starts.push(input)
      active += 1
      peak = Math.max(peak, active)
      const nativeRunId = `native-${input.requestId}`
      const result = (async () => {
        await delay(delays[input.requestId] ?? delays.default ?? 0)
        active -= 1
        return {
          status: 'completed', stopReason: 'completed', cleanup: 'quiescent',
          output: [{ type: 'text', text: input.task[0].text }],
        }
      })()
      return {
        nativeRunId,
        result,
        async dispose() { disposals.push(nativeRunId) },
      }
    },
    async resume() {
      const error = new Error('synthetic resume decision')
      error.agentError = { category: failResume }
      throw error
    },
  }
}

function runner({ continuation: service = continuation(), authorize = () => true } = {}) {
  return createAgentGraphRunner({ continuation: service, authorize })
}

test('diamond joins deterministically after out-of-order completion and final output authorization', async () => {
  const service = continuation({ delays: { 'request-B': 15, 'request-C': 1 } })
  const events = []
  const results = await runner({
    continuation: service,
    authorize(event) {
      events.push(event)
      assert.ok(event.request)
      assert.ok(event.ownedFiles.length === 1)
      return true
    },
  }).run(graph(['A', 'B', 'C', 'D'], [
    ['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D'],
  ], { parallel: 2 }))
  assert.deepEqual(results.map(result => [result.nodeId, result.status, result.text]), [
    ['A', 'completed', 'A'], ['B', 'completed', 'B'],
    ['C', 'completed', 'C'], ['D', 'completed', 'D'],
  ])
  assert.equal(service.peak, 2)
  assert.equal(service.starts.length, 4)
  const d = service.starts.find(input => input.requestId === 'request-D')
  assert.ok(d.task.some(block => block.text === '\n\n[upstream B: completed]\nB'), JSON.stringify(d.task))
  assert.ok(d.task.some(block => block.text === '\n\n[upstream C: completed]\nC'), JSON.stringify(d.task))
  assert.deepEqual(service.disposals.sort(), ['native-request-A', 'native-request-B', 'native-request-C', 'native-request-D'])
  assert.deepEqual(events.filter(event => event.phase === 'output').map(event => event.nodeId), ['A', 'B', 'C', 'D'])
})

test('dispatch denial starts no fallback and drains already owned runs', async () => {
  const service = continuation()
  await assert.rejects(runner({
    continuation: service,
    authorize: event => event.nodeId !== 'B',
  }).run(graph(['A', 'B', 'C', 'D'], [
    ['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D'],
  ])), { code: 'unauthorized' })
  assert.deepEqual(service.starts.map(input => input.requestId), ['request-A'])
  assert.deepEqual(service.disposals, ['native-request-A'])
})

test('final output revocation returns no partial results', async () => {
  const service = continuation()
  const execution = runner({
    continuation: service,
    authorize: event => event.phase !== 'output' || event.nodeId !== 'A',
  }).run(graph(['A'], []))
  await assert.rejects(execution, { code: 'unauthorized' })
  assert.equal(service.disposals.length, 1)
})

for (const [name, mutate, code] of [
  ['shared workspace', spec => { spec.nodes[1].request.workspaceBinding.workspaceId = spec.nodes[0].request.workspaceBinding.workspaceId }, 'shared-workspace'],
  ['shared files', spec => { spec.nodes[1].ownedFiles[0] = spec.nodes[0].ownedFiles[0] }, 'shared-files'],
  ['parent traversal', spec => { spec.nodes[0].ownedFiles[0] = '../escape' }, 'shared-files'],
  ['cycle', spec => { spec.edges.push({ from: 'B', to: 'A' }) }, 'invalid-graph'],
]) {
  test(`validation rejects ${name} before dispatch`, async () => {
    const service = continuation()
    const spec = graph(['A', 'B'], [['A', 'B']])
    mutate(spec)
    await assert.rejects(runner({ continuation: service }).run(spec), { code })
    assert.equal(service.starts.length, 0)
  })
}

test('declared optional resume degrades only unsupported resume', async () => {
  const service = continuation()
  const spec = graph(['R', 'D'], [['R', 'D']])
  spec.nodes[0].resume = { run: {}, externalSession: {} }
  spec.nodes[0].optional = true
  const results = await runner({ continuation: service }).run(spec)
  assert.deepEqual(results.map(result => [result.nodeId, result.status]), [['R', 'skipped'], ['D', 'completed']])
  assert.ok(service.starts[0].task.some(block => block.text === '\n\n[upstream R: skipped]\n'),
    JSON.stringify(service.starts[0].task))
})

test('optional resume never hides authorization denial', async () => {
  const service = continuation({ failResume: 'denied' })
  const spec = graph(['R', 'D'], [['R', 'D']])
  spec.nodes[0].resume = { run: {}, externalSession: {} }
  spec.nodes[0].optional = true
  await assert.rejects(runner({ continuation: service }).run(spec), { code: 'start' })
  assert.equal(service.starts.length, 0)
})

test('output byte limits fail the whole graph without partial output', async () => {
  const service = continuation()
  const spec = graph(['A'], [], { outputBytes: 1 })
  spec.nodes[0].request.task = [{ type: 'text', text: 'AA' }]
  await assert.rejects(runner({ continuation: service }).run(spec), { code: 'output-limit' })
  assert.equal(service.disposals.length, 1)
})

test('graph deadlines stop independent work and drain every owned activation', async () => {
  const service = continuation({ delays: { default: 50 } })
  await assert.rejects(runner({ continuation: service }).run(
    graph(['A', 'B'], [], { nodeTimeoutMs: 100, graphTimeoutMs: 5, parallel: 2 }),
  ), { code: 'graph-timeout' })
  assert.equal(service.disposals.length, 2)
})

test('node deadlines cancel and dispose only owned activations', async () => {
  const service = continuation({ delays: { default: 50 } })
  await assert.rejects(runner({ continuation: service }).run(
    graph(['A'], [], { nodeTimeoutMs: 5, graphTimeoutMs: 100 }),
  ), { code: 'node-timeout' })
  assert.equal(service.disposals.length, 1)
})
