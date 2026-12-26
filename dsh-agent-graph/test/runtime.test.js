import test from 'node:test'
import assert from 'node:assert/strict'
import { createGraphStore } from '../core/store.js'
import { createGraphRuntime } from '../core/runtime.js'
import { agent, adapter, fixture, graph, tool } from './helpers.js'

test('single-node execution persists queryable attempts and redacts objectives', async t => {
  const { runtime, store } = fixture()
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('only')]))
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.nodes[0].status, 'SUCCEEDED')
  assert.equal(result.attempts.length, 1)
  assert.ok(result.nodes[0].nodeRunId)
  assert.ok(result.attempts[0].attemptId)
  assert.ok(result.attempts[0].executionId)
  assert.equal(result.definition.nodes[0].objective, '[omitted from graph state]')
  assert.equal(store.getRun(result.graphRunId).definition.nodes[0].objective, '[omitted from graph state]')
})

test('dependencies execute in order and receive only declared upstream data', async t => {
  const order = []
  const contexts = []
  const runtimeAdapter = adapter(async request => {
    order.push(request.node.id)
    return { status: 'SUCCEEDED', structured: { value: request.node.id } }
  })
  const { runtime } = fixture({
    adapter: runtimeAdapter,
    prepareContext: ({ node, inputs, upstream }) => {
      contexts.push({ node: node.id, inputs, upstream })
      return { prompt: node.objective }
    },
  })
  t.after(() => runtime.close())
  await runtime.run(graph([
    agent('first'),
    agent('second', { dependsOn: ['first'], inputs: { selected: { from: 'first', path: 'structured.value' } } }),
  ]))
  assert.deepEqual(order, ['first', 'second'])
  assert.deepEqual(contexts[1].inputs, { selected: 'first' })
  assert.deepEqual(Object.keys(contexts[1].upstream), ['first'])
})

test('independent nodes run concurrently up to the graph ceiling', async t => {
  let active = 0
  let peak = 0
  const runtimeAdapter = adapter(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 20))
    active--
    return { status: 'SUCCEEDED' }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('a'), agent('b'), agent('c')], { maxConcurrency: 2 }))
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(peak, 2)
})

test('conflicting writes are serialized while reads can overlap', async t => {
  const active = new Set()
  let writeOverlap = false
  let readPeak = 0
  const runtimeAdapter = adapter(async request => {
    active.add(request.node.id)
    if (request.node.access === 'write' && active.size > 1) writeOverlap = true
    if (request.node.access === 'read_only') readPeak = Math.max(readPeak, active.size)
    await new Promise(resolve => setTimeout(resolve, 15))
    active.delete(request.node.id)
    return { status: 'SUCCEEDED' }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  await runtime.run(graph([
    agent('read-a', { resources: ['repository:read'] }),
    agent('read-b', { resources: ['repository:read'] }),
    agent('write-a', { access: 'write', resources: ['repository:write'] }),
    agent('write-b', { access: 'write', resources: ['repository:test'] }),
  ], { maxConcurrency: 4 }))
  assert.equal(writeOverlap, false)
  assert.equal(readPeak, 2)
})

test('failed dependencies block descendants but not an independent branch', async t => {
  const { runtime } = fixture({ adapter: adapter(async request => {
    if (request.node.id === 'bad') throw Error('synthetic failure')
    return { status: 'SUCCEEDED' }
  }) })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('bad'),
    agent('dependent', { dependsOn: ['bad'] }),
    agent('independent'),
  ]))
  assert.equal(result.status, 'FAILED')
  assert.deepEqual(Object.fromEntries(result.nodes.map(node => [node.nodeId, node.status])), {
    bad: 'FAILED', dependent: 'BLOCKED', independent: 'SUCCEEDED',
  })
})

test('retry limits and total attempt history are enforced', async t => {
  let calls = 0
  const { runtime } = fixture({ adapter: adapter(async () => { calls++; throw Error('retry') }) })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('retry', { retry: { maxRetries: 1, backoffMs: 0 } })], { maxRetries: 1 }))
  assert.equal(calls, 2)
  assert.equal(result.attempts.length, 2)
  assert.equal(result.nodes[0].status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'retry-exhausted')
})

test('cancellation reports the actual adapter outcome and blocks dependents', async t => {
  const runtimeAdapter = adapter((request, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve({ status: 'CANCELLED' }), { once: true })
  }))
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const controller = new AbortController()
  const running = runtime.run(graph([agent('slow'), agent('after', { dependsOn: ['slow'] })]), { signal: controller.signal })
  await new Promise(resolve => setTimeout(resolve, 10))
  controller.abort()
  const result = await running
  assert.equal(result.status, 'CANCELLED')
  assert.equal(result.nodes.find(node => node.nodeId === 'slow').status, 'CANCELLED')
  assert.equal(result.nodes.find(node => node.nodeId === 'after').status, 'BLOCKED')
})

test('timeout without a definitive outcome is UNKNOWN and never releases dependents', async t => {
  const runtimeAdapter = adapter(() => new Promise(() => {}))
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('slow', { timeoutMs: 5 }),
    agent('after', { dependsOn: ['slow'] }),
  ], { cancellationGraceMs: 1 }))
  assert.equal(result.status, 'UNKNOWN')
  assert.equal(result.nodes.find(node => node.nodeId === 'slow').status, 'UNKNOWN')
  assert.equal(result.nodes.find(node => node.nodeId === 'after').status, 'BLOCKED')
})

test('routing denial is not bypassed by retries or a fallback adapter', async t => {
  let executions = 0
  const { runtime, events } = fixture({
    adapter: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }),
    router: () => null,
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('route', { retry: { maxRetries: 1 } })], { maxRetries: 1 }))
  assert.equal(result.status, 'FAILED')
  assert.equal(executions, 0)
  assert.equal(events.find(event => event.type === 'node.routing').data.denied, true)
})

test('deterministic conditions skip only the affected branch', async t => {
  const operations = new Map([
    ['project.test', { readOnly: true, sideEffect: false, execute: () => ({ passed: false }) }],
    ['aggregate', { readOnly: true, sideEffect: false, execute: () => ({ ok: true }) }],
  ])
  const { runtime } = fixture({ operations })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    tool('verify'),
    tool('fix', 'aggregate', { dependsOn: ['verify'], condition: { from: 'verify', path: 'structured.passed', equals: true } }),
    tool('report', 'aggregate', { dependsOn: ['verify'] }),
  ]))
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.nodes.find(node => node.nodeId === 'fix').status, 'SKIPPED')
  assert.equal(result.nodes.find(node => node.nodeId === 'report').status, 'SUCCEEDED')
})

test('owner approval pauses dispatch and can resume the same graph run', async t => {
  const { runtime } = fixture()
  t.after(() => runtime.close())
  const definition = graph([agent('write', { access: 'write', approval: { required: true, reason: 'external-write' } })])
  const waiting = await runtime.run(definition)
  assert.equal(waiting.status, 'WAITING_APPROVAL')
  const resumed = await runtime.approve(waiting.graphRunId, 'write', { approved: true })
  assert.equal(resumed.status, 'SUCCEEDED')
  assert.equal(resumed.attempts.length, 1)
})

test('deterministic artifacts require exact identity and preserve reuse evidence', async t => {
  let calls = 0
  const operations = new Map([['project.test', {
    readOnly: true, sideEffect: false,
    execute: () => { calls++; return { passed: true } },
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { runtime } = fixture({ operations, artifactContext })
  t.after(() => runtime.close())
  const definition = graph([tool('verify', 'project.test', { output: { reuse: true } })])
  const first = await runtime.run(definition)
  const second = await runtime.run(definition)
  assert.equal(calls, 1)
  assert.equal(second.nodes[0].status, 'SUCCEEDED')
  assert.ok(second.events.some(event => event.type === 'artifact.reused'))
  assert.equal(first.nodes[0].result.resultRef, second.nodes[0].result.resultRef)
})

test('graph deadline stops new work and preserves unknown execution outcomes', async t => {
  const runtimeAdapter = adapter(() => new Promise(() => {}))
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('slow'),
    agent('after', { dependsOn: ['slow'] }),
  ], { timeoutMs: 5, cancellationGraceMs: 1 }))
  assert.equal(result.status, 'UNKNOWN')
  assert.equal(result.nodes.find(node => node.nodeId === 'after').status, 'BLOCKED')
})

test('retry backoff is cancellable without waiting for its full delay', async t => {
  let calls = 0
  const { runtime } = fixture({ adapter: adapter(async () => { calls++; throw Error('retry once') }) })
  t.after(() => runtime.close())
  const controller = new AbortController()
  const running = runtime.run(graph([agent('retry', { retry: { maxRetries: 1, backoffMs: 60_000 } })], { maxRetries: 1 }), {
    signal: controller.signal,
  })
  await new Promise(resolve => setTimeout(resolve, 10))
  controller.abort()
  const result = await running
  assert.equal(result.status, 'CANCELLED')
  assert.equal(calls, 1)
})

test('runtime close waits for active cancellation before closing storage', async t => {
  const runtimeAdapter = adapter((request, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => resolve({ status: 'CANCELLED' }), { once: true })
  }))
  const { runtime } = fixture({ adapter: runtimeAdapter })
  const running = runtime.run(graph([agent('slow')]))
  await new Promise(resolve => setTimeout(resolve, 5))
  await runtime.close()
  const result = await running
  assert.equal(result.status, 'CANCELLED')
  assert.throws(() => runtime.inspect(result.graphRunId), error => error.code === 'runtime-closed')
})

test('read-only agent requirements fail closed without runtime enforcement', async t => {
  let executions = 0
  const { runtime } = fixture({ adapter: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }, { readOnly: false }) })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('read')]))
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'read-only-unenforced')
  assert.equal(executions, 0)
})


test('read-only enforcement checks the routed adapter before context preparation', async t => {
  let preparations = 0
  let executions = 0
  const runtime = createGraphRuntime({
    store: createGraphStore(),
    adapters: {
      default: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }, { readOnly: false }),
      safe: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }, { readOnly: true }),
    },
    authorize: () => true,
    router: () => ({ adapter: 'default' }),
    prepareContext: () => { preparations++; return { prompt: 'must not be prepared' } },
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('read-only', { retry: { maxRetries: 1 } })], { maxRetries: 1 }))
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'read-only-unenforced')
  assert.equal(result.nodes[0].failure.retryable, false)
  assert.equal(preparations, 0)
  assert.equal(executions, 0)
  assert.equal(result.attempts.length, 1)
})

test('conflicting writes serialize across concurrent graph runs', async t => {
  let active = 0
  let peak = 0
  const runtimeAdapter = adapter(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 20))
    active--
    return { status: 'SUCCEEDED' }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const definition = graph([agent('write', { access: 'write', resources: ['repository:write'] })])
  const results = await Promise.all([runtime.run(definition), runtime.run(definition)])
  assert.deepEqual(results.map(result => result.status), ['SUCCEEDED', 'SUCCEEDED'])
  assert.equal(peak, 1)
})

test('same-store runtimes conservatively serialize writes with unknown resource identity', async t => {
  const store = createGraphStore()
  let active = 0
  let peak = 0
  const sharedAdapter = adapter(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 15))
    active--
    return { status: 'SUCCEEDED' }
  })
  const first = fixture({ store, adapter: sharedAdapter })
  const second = fixture({ store, adapter: sharedAdapter })
  t.after(async () => { await second.runtime.close(); await first.runtime.close() })
  const definition = graph([agent('write', { access: 'write' })])
  const results = await Promise.all([first.runtime.run(definition), second.runtime.run(definition)])
  assert.deepEqual(results.map(result => result.status), ['SUCCEEDED', 'SUCCEEDED'])
  assert.equal(peak, 1)
})

test('independent resources and read-read work retain cross-run concurrency', async t => {
  let active = 0
  let peak = 0
  const runtimeAdapter = adapter(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 20))
    active--
    return { status: 'SUCCEEDED' }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const independent = graph([agent('independent', { access: 'write', resources: ['cache:write'] })])
  const read = graph([agent('read', { resources: ['repository:read'] })])
  await Promise.all([runtime.run(independent), runtime.run(read), runtime.run(read)])
  assert.equal(peak, 3)
})

test('same-run UNKNOWN resource conflict blocks independently and reconciles without deadlock or replay', async t => {
  const calls = []
  const operations = new Map([['repository.operation', {
    readOnly: true,
    sideEffect: false,
    execute: ({ node }) => {
      calls.push(node.id)
      return node.id === 'uncertain' ? new Promise(() => {}) : { status: 'SUCCEEDED', structured: { node: node.id } }
    },
  }]])
  const { runtime } = fixture({ operations })
  t.after(() => runtime.close())
  const running = runtime.run(graph([
    tool('uncertain', 'repository.operation', {
      access: 'write', resources: ['repository:write'], timeoutMs: 5,
    }),
    tool('independent', 'repository.operation', { resources: ['repository:read'] }),
  ], { maxConcurrency: 2, cancellationGraceMs: 1 }))
  const uncertain = await Promise.race([
    running,
    new Promise(resolve => setTimeout(() => resolve(null), 40)),
  ])
  assert.ok(uncertain, 'graph must settle UNKNOWN instead of deadlocking')
  assert.equal(uncertain.status, 'UNKNOWN')
  assert.equal(uncertain.nodes.find(node => node.nodeId === 'uncertain').status, 'UNKNOWN')
  assert.equal(uncertain.nodes.find(node => node.nodeId === 'independent').status, 'BLOCKED')
  assert.deepEqual(calls, ['uncertain'])
  assert.equal(uncertain.attempts.filter(attempt => attempt.nodeId === 'uncertain').length, 1)

  const target = uncertain.nodes.find(node => node.nodeId === 'uncertain')
  const reconciled = await runtime.reconcile(uncertain.graphRunId, 'uncertain', {
    attemptId: uncertain.attempts.find(attempt => attempt.nodeId === 'uncertain').attemptId,
    nodeRunId: target.nodeRunId,
    outcome: { status: 'SUCCEEDED', structured: { confirmed: true } },
  })
  assert.equal(reconciled.status, 'SUCCEEDED')
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'independent').status, 'SUCCEEDED')
  assert.deepEqual(calls, ['uncertain', 'independent'])
  assert.equal(reconciled.attempts.filter(attempt => attempt.nodeId === 'uncertain').length, 1)
})

test('definitive late settlement releases UNKNOWN resource protection without replay', async t => {
  let settle
  const pending = new Promise(resolve => { settle = resolve })
  const calls = []
  const operations = new Map([['repository.write', {
    readOnly: false,
    sideEffect: true,
    execute: ({ node }) => {
      calls.push(node.id)
      return node.id === 'uncertain' ? pending : { status: 'SUCCEEDED' }
    },
  }]])
  const { runtime } = fixture({ operations })
  t.after(() => runtime.close())
  const uncertain = await runtime.run(graph([tool('uncertain', 'repository.write', {
    access: 'write', resources: ['repository:write'], timeoutMs: 5,
  })], { cancellationGraceMs: 1 }))
  assert.equal(uncertain.status, 'UNKNOWN')
  const conflicting = runtime.run(graph([tool('after', 'repository.write', {
    access: 'write', resources: ['repository:write'],
  })]))
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.deepEqual(calls, ['uncertain'])
  settle({ status: 'SUCCEEDED', structured: { confirmed: true } })
  assert.equal((await conflicting).status, 'SUCCEEDED')
  assert.deepEqual(calls, ['uncertain', 'after'])
  assert.equal(runtime.inspect(uncertain.graphRunId).nodes[0].status, 'SUCCEEDED')
  assert.equal(uncertain.attempts.length, 1)
})

test('confirmed cancellation and failure release resource ownership for conflicting runs', async t => {
  let calls = 0
  const runtimeAdapter = adapter((request, signal) => {
    calls++
    if (request.node.id === 'cancel') {
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ status: 'CANCELLED' }), { once: true }))
    }
    if (request.node.id === 'failed') throw Object.assign(Error('confirmed failure'), { retryable: false })
    return { status: 'SUCCEEDED' }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const controller = new AbortController()
  const first = runtime.run(graph([agent('cancel', { access: 'write', resources: ['repository:write'] })]), { signal: controller.signal })
  while (calls !== 1) await new Promise(resolve => setImmediate(resolve))
  const second = runtime.run(graph([agent('after', { access: 'write', resources: ['repository:write'] })]))
  controller.abort()
  assert.equal((await first).status, 'CANCELLED')
  assert.equal((await second).status, 'SUCCEEDED')
  assert.equal(calls, 2)
  const failed = await runtime.run(graph([agent('failed', { access: 'write', resources: ['repository:write'] })]))
  assert.equal(failed.status, 'FAILED')
  const afterFailure = await runtime.run(graph([agent('after', { access: 'write', resources: ['repository:write'] })], { timeoutMs: 50 }))
  assert.equal(afterFailure.status, 'SUCCEEDED')
  assert.equal(calls, 4)
})

test('a dependency skipped in the current pass releases its dependent scheduler readiness', async t => {
  const operations = new Map([
    ['project.test', { readOnly: true, sideEffect: false, execute: () => ({ passed: false }) }],
    ['aggregate', { readOnly: true, sideEffect: false, execute: () => ({ complete: true }) }],
  ])
  const { runtime } = fixture({ operations })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    tool('verify'),
    tool('fix', 'aggregate', { dependsOn: ['verify'], condition: { from: 'verify', path: 'structured.passed', equals: true } }),
    tool('after', 'aggregate', { dependsOn: ['fix'] }),
  ]))
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.nodes.find(node => node.nodeId === 'fix').status, 'SKIPPED')
  assert.equal(result.nodes.find(node => node.nodeId === 'after').status, 'SUCCEEDED')
})
