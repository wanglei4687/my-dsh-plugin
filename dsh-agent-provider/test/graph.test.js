import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runAgentGraph } from './fixtures/agent-graph.js'

const turn = () => new Promise(resolve => setImmediate(resolve))
const completed = text => ({ stopReason: 'completed', output: [{ type: 'text', text }] })
const spec = (ids, edges = [], limits) => ({
  version: 'agent-graph/v1', nodes: ids.map(id => typeof id === 'string' ? { id, input: id } : id),
  edges: edges.map(([from, to]) => ({ from, to })), ...(limits ? { limits } : {}),
})
const fixture = (id, value = completed(id), dispose = () => {}) => ({ childId: id, result: Promise.resolve(value), dispose })

test('bounded diamond joins in declared order after out-of-order results and cleanup', async () => {
  const gates = new Map()
  const starts = [], disposals = []
  const pending = runAgentGraph(spec(['a', 'b', 'c', 'd'], [
    ['a', 'b'], ['a', 'c'], ['c', 'd'], ['b', 'd'],
  ], { parallel: 2 }), {
    authorize: () => true,
    start({ nodeId, dependencies }) {
      const gate = Promise.withResolvers()
      gates.set(nodeId, gate)
      starts.push([nodeId, dependencies.map(dependency => dependency.text)])
      return fixture(nodeId, gate.promise, () => { disposals.push(nodeId) })
    },
  })
  await turn()
  assert.deepEqual(starts, [['a', []]])
  gates.get('a').resolve(completed('A'))
  await turn()
  assert.deepEqual(starts, [['a', []], ['b', ['A']], ['c', ['A']]])
  gates.get('c').resolve(completed('C'))
  await turn()
  assert.equal(starts.length, 3)
  gates.get('b').resolve(completed('B'))
  await turn()
  assert.deepEqual(starts.at(-1), ['d', ['B', 'C']])
  assert.deepEqual(disposals, ['a', 'c', 'b'])
  gates.get('d').resolve(completed('D'))
  assert.deepEqual(await pending, ['a', 'b', 'c', 'd'].map(nodeId => ({ nodeId, text: nodeId.toUpperCase() })))
  assert.deepEqual(disposals, ['a', 'c', 'b', 'd'])
})

test('strict validation rejects unknown fields, malformed UTF-8, bounds, cycles and sparse arrays before dispatch', async () => {
  const invalid = [
    null, { ...spec(['a']), parent: 'not a caller field' }, spec([]),
    spec([{ id: 'a', input: 'x', cwd: '/' }]), spec([{ id: 'a', input: '\ud800' }]),
    spec([{ id: 'a', input: 'é' }], [], { inputBytes: 1 }), spec(['a'], [], { cwd: '/tmp' }),
    spec(['a'], [], { parallel: 5 }), spec(['a'], [], { nodeTimeoutMs: null }),
    spec(['a', 'a']), spec(['a', 'b'], [['a', 'b'], ['b', 'a']]), spec(['a'], [['a', 'a']]),
    spec(['a'], [['a', 'missing']]), spec(['a', 'b'], [['a', 'b'], ['a', 'b']]),
    { ...spec(['a']), nodes: new Array(1) }, { ...spec(['a']), edges: [{ from: 'a', to: 'a', extra: 1 }] },
  ]
  for (const graph of invalid) {
    let called = false
    await assert.rejects(runAgentGraph(graph, { authorize: () => true, start: () => { called = true } }), /invalid-/)
    assert.equal(called, false)
  }
})

test('dispatch, edge and dispatch-time authorization are deny-closed without fallback', async () => {
  for (const phase of ['dispatch', 'edge', 'start']) {
    const started = []
    await assert.rejects(runAgentGraph(spec(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']]), {
      authorize: request => request.nodeId !== 'b' || request.phase !== phase,
      start({ nodeId }) { started.push(nodeId); return fixture(nodeId) },
    }), { code: 'unauthorized' })
    assert.deepEqual(started, ['a'])
  }
})

test('a busy graph does not launch above its concurrency ceiling', async () => {
  const started = []
  const gate = Promise.withResolvers()
  const pending = runAgentGraph(spec(['a', 'b', 'c'], [], { parallel: 2 }), {
    authorize: () => true,
    start({ nodeId }) {
      started.push(nodeId)
      return fixture(nodeId, nodeId === 'a' ? gate.promise : completed(nodeId))
    },
  })
  assert.deepEqual(started, ['a', 'b'])
  await turn()
  assert.deepEqual(started, ['a', 'b', 'c'])
  gate.resolve(completed('a'))
  assert.deepEqual((await pending).map(result => result.nodeId), ['a', 'b', 'c'])
})

test('revalidates earlier output at final disclosure, even when revocation arrives during cleanup', async () => {
  let revoked = false
  const disclosures = []
  await assert.rejects(runAgentGraph(spec(['a', 'b'], [['a', 'b']]), {
    authorize({ phase, nodeId }) {
      if (phase !== 'output') return true
      disclosures.push([nodeId, revoked])
      return !revoked
    },
    start: ({ nodeId }) => fixture(nodeId, completed(nodeId), () => { if (nodeId === 'b') revoked = true }),
  }), { code: 'unauthorized' })
  assert.deepEqual(disclosures, [['a', true]])
})

test('late accepted startup is disposed once after abort, without dispatching descendants', async () => {
  const startGate = Promise.withResolvers()
  const result = Promise.withResolvers()
  const controller = new AbortController()
  let disposals = 0
  const started = []
  let activationSignal
  const pending = runAgentGraph(spec(['a', 'b'], [['a', 'b']]), {
    authorize: () => true, signal: controller.signal,
    start({ nodeId, signal }) { started.push(nodeId); activationSignal = signal; return startGate.promise },
  })
  controller.abort()
  assert.equal(activationSignal.aborted, true)
  startGate.resolve(fixture('late', result.promise, () => { disposals++; result.resolve(completed('late')) }))
  await assert.rejects(pending, { code: 'aborted' })
  assert.deepEqual(started, ['a'])
  assert.equal(disposals, 1)
})

test('a completed result with failed cleanup does not unlock downstream work', async () => {
  const started = []
  await assert.rejects(runAgentGraph(spec(['a', 'b'], [['a', 'b']]), {
    authorize: () => true,
    start({ nodeId }) {
      started.push(nodeId)
      return fixture(nodeId, completed(nodeId), () => { throw Error('private synthetic cleanup detail') })
    },
  }), { code: 'cleanup', message: 'agent-graph: cleanup' })
  assert.deepEqual(started, ['a'])
})

test('duplicate child ids reject; reused exact handle is never disposed twice', async () => {
  for (const shared of [true, false]) {
    const disposed = []
    const first = fixture('same', completed('a'), () => { disposed.push('a') })
    await assert.rejects(runAgentGraph(spec(['a', 'b']), {
      authorize: () => true,
      start: ({ nodeId }) => nodeId === 'a' || shared ? first : fixture('same', completed('b'), () => { disposed.push('b') }),
    }), { code: 'duplicate-child' })
    assert.deepEqual(disposed.sort(), shared ? ['a'] : ['a', 'b'])
  }
})

test('typed final text and UTF-8 output/handoff ceilings apply before downstream dispatch', async () => {
  for (const [value, limits, code] of [
    [{ ...completed('partial'), stopReason: 'aborted' }, {}, 'invalid-result'],
    [{ stopReason: 'completed', output: [{ type: 'text', text: 'ok', extra: true }] }, {}, 'invalid-result'],
    [completed('\ud800'), {}, 'invalid-result'],
    [completed('é'), { outputBytes: 1 }, 'output-limit'],
    [completed('xy'), { totalBytes: 5 }, 'total-limit'],
  ]) {
    const started = []
    await assert.rejects(runAgentGraph(spec(['a', 'b'], [['a', 'b']], limits), {
      authorize: () => true,
      start({ nodeId }) { started.push(nodeId); return fixture(nodeId, value) },
    }), { code })
    assert.deepEqual(started, ['a'])
  }
})

test('node and graph deadlines stop and drain only owned activations', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [limits, code] of [
    [{ nodeTimeoutMs: 5, graphTimeoutMs: 10 }, 'node-timeout'],
    [{ nodeTimeoutMs: 10, graphTimeoutMs: 5 }, 'graph-timeout'],
  ]) {
    const result = Promise.withResolvers()
    let disposed = 0
    const pending = runAgentGraph(spec(['a', 'b'], [['a', 'b']], limits), {
      authorize: () => true,
      start({ nodeId }) {
        assert.equal(nodeId, 'a')
        return fixture(nodeId, result.promise, () => { disposed++; result.resolve(completed('late')) })
      },
    })
    await turn()
    t.mock.timers.tick(5)
    await assert.rejects(pending, { code })
    assert.equal(disposed, 1)
  }
})
