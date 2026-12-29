import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeContextPreparer } from '../core/context.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { createDshExecutionAdapter } from '../host.js'
import { renderRoleHandoff } from '../../scripts/prompt-eval/role-handoffs.mjs'
import { agent, adapter, fixture, graph, tool } from './helpers.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

test('node context reuses the existing role renderer and scopes upstream and Memory inputs', async () => {
  const memoryCalls = []
  const prepare = createNodeContextPreparer({
    renderRoleHandoff,
    memorySearch: async input => {
      memoryCalls.push(input)
      return { memories: [{ id: 'memory-1', content: 'Relevant project decision' }, { id: 'memory-2', content: 'Unrelated extra' }] }
    },
    resolveExecution: () => ({ agent: { session: { id: 'session-1' } } }),
    contextAllowance: () => ({ remainingTokens: 1024 }),
    references: ['AGENTS.md'],
  })
  const result = await prepare({
    node: agent('review', {
      role: 'review',
      inputs: { verification: { from: 'verify' } },
      requirements: { allowedFiles: [], memory: { query: 'project decision', limit: 1 } },
    }),
    inputs: { verification: { structured: { passed: true }, resultRef: 'artifact-1' } },
    upstream: { verify: { structured: { passed: true }, text: 'full transcript must not be copied', resultRef: 'artifact-1' } },
    graphRunId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    nodeRunId: 'node-1',
    attemptId: 'attempt-1',
  })
  assert.match(result.prompt, /role: review/)
  assert.match(result.prompt, /passed/)
  assert.match(result.prompt, /Relevant project decision/)
  assert.doesNotMatch(result.prompt, /full transcript/)
  assert.doesNotMatch(result.prompt, /Unrelated extra/)
  assert.equal(memoryCalls[0].trigger, 'explicit')
  assert.deepEqual(result.context.memoryReferences, ['memory-1'])
  assert.equal(result.context.upstreamReferences[0], 'verify:artifact-1')
})

test('missing optional renderer and Memory use a deterministic bounded baseline', async () => {
  const prepare = createNodeContextPreparer({ maxBytes: 1024 })
  const result = await prepare({
    node: agent('explore', { role: 'exploration' }),
    inputs: {},
    upstream: {},
    graphRunId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  })
  assert.match(result.prompt, /role: research/)
  assert.ok(result.context.bytes <= 1024)
  assert.deepEqual(result.context.memoryReferences, [])
})

test('initial values and only selected upstream compact data reach the executing Agent', async t => {
  const requests = []
  const runtimeAdapter = adapter(async request => {
    requests.push(request)
    if (request.node.id === 'first') return {
      status: 'SUCCEEDED',
      structured: { selected: 'SELECTED-VALUE', sibling: 'UNSELECTED-STRUCTURED' },
      text: 'RAW-UPSTREAM-TRANSCRIPT',
      resultRef: 'artifact-first',
      sessionId: 'RAW-SESSION',
      traceId: 'RAW-TRACE',
    }
    if (request.node.id === 'unrelated') return { status: 'SUCCEEDED', structured: { secret: 'UNRELATED-UPSTREAM' } }
    return { status: 'SUCCEEDED', structured: { complete: true } }
  })
  const { runtime } = fixture({
    adapter: runtimeAdapter,
    prepareContext: createNodeContextPreparer({ maxBytes: 4096 }),
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('first'),
    agent('unrelated'),
    agent('dependent', {
      dependsOn: ['first', 'unrelated'],
      inputs: {
        selected: { from: 'first', path: 'structured.selected' },
        initial: { from: 'input', path: 'task' },
      },
    }),
  ]), { input: { task: '保留这个初始值🙂\uFFFD', unrelated: 'UNRELATED-INITIAL' } })
  assert.equal(result.status, 'SUCCEEDED')
  const request = requests.find(candidate => candidate.node.id === 'dependent')
  assert.deepEqual(request.inputs, { selected: 'SELECTED-VALUE', initial: '保留这个初始值🙂\uFFFD' })
  assert.deepEqual(request.upstream, { first: { status: 'SUCCEEDED', resultRef: 'artifact-first' } })
  assert.match(request.prompt, /SELECTED-VALUE/)
  assert.match(request.prompt, /保留这个初始值🙂\uFFFD/)
  assert.match(request.prompt, /first:artifact-first/)
  for (const excluded of ['UNSELECTED-STRUCTURED', 'UNRELATED-UPSTREAM', 'UNRELATED-INITIAL', 'RAW-UPSTREAM-TRANSCRIPT', 'RAW-SESSION', 'RAW-TRACE']) {
    assert.doesNotMatch(request.prompt, new RegExp(excluded))
  }
  assert.deepEqual(request.context.upstreamReferences, ['first:artifact-first'])
})

test('an impossible mandatory context fails without retry or adapter dispatch', async t => {
  let executions = 0
  const { runtime } = fixture({
    adapter: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }),
    prepareContext: createNodeContextPreparer({ maxBytes: 64 }),
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('tight', { objective: 'Mandatory objective must not be truncated' }),
  ], { maxRetries: 2 }))
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'context-budget-exceeded')
  assert.equal(result.nodes[0].failure.retryable, false)
  assert.equal(result.attempts.length, 1)
  assert.equal(executions, 0)
})

test('Host activation receives the complete rendered prompt with resolved inputs and scope', async t => {
  const activations = []
  const host = createDshExecutionAdapter({
    ctx: {
      subagents: {
        async startActivation(spec) {
          activations.push(spec)
          return {
            childId: 'child-complete-prompt',
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }] }),
            async dispose() {},
          }
        },
      },
    },
    resolveParent: () => ({ session: { id: 'parent-session' } }),
  })
  const { runtime } = fixture({
    adapter: host,
    prepareContext: createNodeContextPreparer({ renderRoleHandoff, references: ['AGENTS.md'] }),
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('host-prompt', {
      role: 'coding',
      objective: 'Implement the complete bounded prompt fixture',
      access: 'write',
      inputs: { detail: { from: 'input', path: 'detail' } },
      requirements: { allowedFiles: ['dsh-agent-graph/core/context.js'] },
    }),
  ]), { input: { detail: 'HOST-COMPLETE-INPUT' } })
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(activations.length, 1)
  assert.equal(activations[0].prompt.length, 1)
  const prompt = activations[0].prompt[0].text
  assert.match(prompt, /Implement the complete bounded prompt fixture/)
  assert.match(prompt, /dsh-agent-graph\/core\/context\.js/)
  assert.match(prompt, /HOST-COMPLETE-INPUT/)
  assert.match(prompt, /Return the declared compact result with actual evidence and unresolved limits\./)
})

test('dispatch authorization is revalidated with the exact route after asynchronous context preparation', async t => {
  const preparation = deferred()
  const entered = deferred()
  let allowed = true
  let executions = 0
  const dispatches = []
  const { runtime } = fixture({
    adapter: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }),
    router: async () => ({ adapter: 'default', route: { provider: 'p', model: 'm' } }),
    prepareContext: async () => { entered.resolve(); await preparation.promise; return { prompt: 'prepared' } },
    authorize: event => {
      if (event.phase === 'dispatch') {
        dispatches.push(event)
        if (event.routing) return allowed
      }
      return true
    },
  })
  t.after(() => runtime.close())
  const running = runtime.run(graph([agent('revoked')]))
  await entered.promise
  const attemptId = runtime.inspect(runtime.listRuns()[0].graphRunId).attempts[0].attemptId
  allowed = false
  preparation.resolve()
  const result = await running
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'unauthorized-node')
  assert.equal(executions, 0)
  const final = dispatches.at(-1)
  assert.equal(final.attemptId, attemptId)
  assert.equal(final.nodeRunId, result.nodes[0].nodeRunId)
  assert.deepEqual(final.routing.route, { provider: 'p', model: 'm' })
})

test('registered tools require current dispatch authorization', async t => {
  let executions = 0
  const operations = new Map([['project.test', {
    readOnly: true,
    execute: () => { executions++; return { status: 'SUCCEEDED' } },
  }]])
  const { runtime } = fixture({
    operations,
    authorize: event => event.phase !== 'dispatch',
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([tool('verify')]))
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'unauthorized-node')
  assert.equal(executions, 0)
})

test('disclosure authorization covers asynchronously settled Agent results', async t => {
  const outcome = deferred()
  const started = deferred()
  let disclose = true
  const { runtime } = fixture({
    adapter: adapter(async () => { started.resolve(); return outcome.promise }),
    authorize: event => event.phase !== 'disclosure' || disclose,
  })
  t.after(() => runtime.close())
  const running = runtime.run(graph([agent('protected')]))
  await started.promise
  disclose = false
  outcome.resolve({ status: 'SUCCEEDED', structured: { private: 'fixture-result' } })
  const result = await running
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'unauthorized-disclosure')
  assert.equal(result.nodes[0].result.structured, null)
  assert.doesNotMatch(JSON.stringify(result.nodes[0].result), /fixture-result/)
})

test('tool results also require disclosure authorization after asynchronous execution', async t => {
  const outcome = deferred()
  const started = deferred()
  let disclose = true
  const operations = new Map([['project.test', {
    readOnly: true,
    execute: () => { started.resolve(); return outcome.promise },
  }]])
  const { runtime } = fixture({
    operations,
    authorize: event => event.phase !== 'disclosure' || disclose,
  })
  t.after(() => runtime.close())
  const running = runtime.run(graph([tool('protected-tool')]))
  await started.promise
  disclose = false
  outcome.resolve({ status: 'SUCCEEDED', structured: { protected: true } })
  const result = await running
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'unauthorized-disclosure')
  assert.equal(result.nodes[0].result.structured, null)
})

test('unsupported read-only execution stops before Routing and context disclosure', async t => {
  let routes = 0
  let preparations = 0
  let executions = 0
  const { runtime } = fixture({
    adapter: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }, { readOnly: false }),
    router: async () => { routes++; return { adapter: 'default', route: { provider: 'p', model: 'm' } } },
    prepareContext: () => { preparations++; return { prompt: 'must not be disclosed' } },
  })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('read-only')]))
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'read-only-unenforced')
  assert.equal(routes, 0)
  assert.equal(preparations, 0)
  assert.equal(executions, 0)
})

test('close during Routing and context preparation prevents dispatch and waits for the boundary', async t => {
  for (const boundary of ['routing', 'context']) {
    const entered = deferred()
    const release = deferred()
    let executions = 0
    const { runtime, events } = fixture({
      adapter: adapter(async () => { executions++; return { status: 'SUCCEEDED' } }),
      router: boundary === 'routing' ? async () => {
        entered.resolve()
        await release.promise
        return { adapter: 'default', route: { provider: 'p', model: 'm' } }
      } : undefined,
      prepareContext: boundary === 'context' ? async () => {
        entered.resolve()
        await release.promise
        return { prompt: 'prepared after close' }
      } : undefined,
    })
    const running = runtime.run(graph([agent('closing')]))
    await entered.promise
    let closed = false
    const closing = runtime.close().then(() => { closed = true })
    await flush()
    release.resolve()
    const result = await running
    await closing
    assert.equal(executions, 0, boundary)
    assert.notEqual(result.status, 'SUCCEEDED', boundary)
    assert.equal(closed, true, boundary)
    assert.equal(events.some(event => event.type === 'node.completed'), false, boundary)
  }
})

test('close tracks dynamic planning and DIRECT rejects work after closure', async () => {
  const planner = deferred()
  const entered = deferred()
  const { runtime, store } = fixture()
  const running = runtime.runDynamic({ planner: async () => { entered.resolve(); return planner.promise } })
  await entered.promise
  let closed = false
  const closing = runtime.close().then(() => { closed = true })
  await flush()
  const closedBeforePlanner = closed
  planner.resolve(graph([agent('dynamic')]))
  await assert.rejects(running, error => error.code === 'runtime-closed')
  await closing
  assert.equal(closedBeforePlanner, false)
  assert.throws(() => store.listRuns(), /store closed/)
  await assert.rejects(runtime.execute({ mode: 'DIRECT', direct: () => ({ status: 'SUCCEEDED' }) }), error => error.code === 'runtime-closed')
})

test('late settlements preserve actual success, failure and rejection outcomes', async t => {
  const outcomes = new Map()
  const runtimeAdapter = {
    capabilities: { readOnly: true },
    start(request) {
      const pending = deferred()
      outcomes.set(request.node.id, pending)
      return { executionId: request.node.id, result: pending.promise, async dispose() {} }
    },
  }
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('late-success', { timeoutMs: 2 }),
    agent('late-failure', { timeoutMs: 2 }),
    agent('late-rejection', { timeoutMs: 2 }),
  ], { cancellationGraceMs: 0 }))
  assert.equal(result.status, 'UNKNOWN')
  outcomes.get('late-success').resolve({ status: 'SUCCEEDED', structured: { actual: true } })
  outcomes.get('late-failure').resolve({ status: 'FAILED', failure: { category: 'reported-late-failure', retryable: false } })
  outcomes.get('late-rejection').reject(Object.assign(Error('late rejection'), { code: 'reported-late-rejection', retryable: false }))
  await flush()
  await flush()
  const reconciled = runtime.inspect(result.graphRunId)
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'late-success').status, 'SUCCEEDED')
  assert.deepEqual(reconciled.nodes.find(node => node.nodeId === 'late-success').result.structured, { actual: true })
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'late-failure').status, 'FAILED')
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'late-failure').failure.category, 'reported-late-failure')
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'late-rejection').status, 'FAILED')
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'late-rejection').failure.category, 'reported-late-rejection')
})

test('late UNKNOWN success requeues eligible dependents for resume without replay', async t => {
  const outcome = deferred()
  const calls = []
  const runtimeAdapter = {
    capabilities: { readOnly: true },
    start(request) {
      calls.push(request.node.id)
      return {
        executionId: `${request.node.id}-execution`,
        result: request.node.id === 'uncertain' ? outcome.promise : Promise.resolve({ status: 'SUCCEEDED' }),
        async dispose() {},
      }
    },
  }
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('uncertain', { timeoutMs: 2 }),
    agent('dependent', { dependsOn: ['uncertain'] }),
  ], { cancellationGraceMs: 0 }))
  assert.equal(result.status, 'UNKNOWN')
  assert.equal(result.nodes.find(node => node.nodeId === 'dependent').status, 'BLOCKED')
  outcome.resolve({ status: 'SUCCEEDED', structured: { confirmed: true } })
  await flush()
  await flush()
  assert.equal(runtime.inspect(result.graphRunId).nodes.find(node => node.nodeId === 'uncertain').status, 'SUCCEEDED')

  const resumed = await runtime.resume(result.graphRunId)
  assert.equal(resumed.status, 'SUCCEEDED')
  assert.equal(resumed.nodes.find(node => node.nodeId === 'dependent').status, 'SUCCEEDED')
  assert.deepEqual(calls, ['uncertain', 'dependent'])
  assert.equal(resumed.attempts.filter(attempt => attempt.nodeId === 'uncertain').length, 1)
})

test('stale or incompatible late outcomes cannot mutate the current attempt', async t => {
  const outcome = deferred()
  const runtimeAdapter = {
    capabilities: { readOnly: true },
    start() { return { executionId: 'stale-execution', result: outcome.promise, async dispose() {} } },
  }
  const { runtime, store } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([agent('stale', { timeoutMs: 2 })], { cancellationGraceMs: 0 }))
  const attempt = result.attempts[0]
  const node = result.nodes[0]
  store.createAttempt({
    attemptId: 'newer-unknown', graphRunId: result.graphRunId, nodeId: node.nodeId,
    nodeRunId: node.nodeRunId, attemptNumber: 2, status: 'UNKNOWN', startedAt: Date.now(),
  })
  outcome.resolve({ status: 'SUCCEEDED', structured: { stale: true } })
  await flush()
  const current = runtime.inspect(result.graphRunId)
  assert.equal(current.attempts.find(record => record.attemptId === attempt.attemptId).status, 'UNKNOWN')
  assert.equal(current.attempts.find(record => record.attemptId === 'newer-unknown').status, 'UNKNOWN')
  assert.equal(current.nodes[0].status, 'UNKNOWN')
})

test('late reconciliation requires current authorization and a compatible revision', async t => {
  for (const boundary of ['authorization', 'disclosure', 'revision']) {
    const outcome = deferred()
    const runtimeAdapter = {
      capabilities: { readOnly: true },
      start() { return { executionId: `${boundary}-execution`, result: outcome.promise, async dispose() {} } },
    }
    const { runtime, store } = fixture({
      adapter: runtimeAdapter,
      authorize: event => {
        if (boundary === 'authorization' && event.phase === 'reconcile') return false
        if (boundary === 'disclosure' && event.phase === 'disclosure') return false
        return true
      },
    })
    const running = runtime.run(graph([agent(boundary, { timeoutMs: 2 })], { cancellationGraceMs: 0 }))
    const result = await running
    if (boundary === 'revision') store.updateRun(result.graphRunId, { revision: 2 })
    outcome.resolve({ status: 'SUCCEEDED', structured: { forbidden: true } })
    await flush()
    const current = runtime.inspect(result.graphRunId)
    assert.equal(current.nodes[0].status, 'UNKNOWN', boundary)
    assert.equal(current.attempts[0].status, 'UNKNOWN', boundary)
    await runtime.close()
  }
})

test('unconfirmed Agent and tool cancellation remains UNKNOWN', async t => {
  for (const type of ['agent', 'tool']) {
    const runtimeAdapter = {
      capabilities: { readOnly: true },
      start(request, { signal }) {
        return {
          executionId: 'aborting-execution',
          result: new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })),
          async dispose() {},
        }
      },
    }
    const operations = new Map([['project.test', {
      readOnly: true,
      execute: ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })),
    }]])
    const { runtime } = fixture({ adapter: runtimeAdapter, operations })
    const running = runtime.run(graph([type === 'agent' ? agent('uncertain') : tool('uncertain')]))
    while (!runtime.inspect(runtime.listRuns()[0].graphRunId).attempts.length) await flush()
    const controller = runtime.cancel(runtime.listRuns()[0].graphRunId)
    const result = await controller
    assert.equal(result.status, 'UNKNOWN', type)
    assert.equal(result.nodes[0].status, 'UNKNOWN', type)
    assert.equal(result.nodes[0].failure.category, 'cancellation-unconfirmed', type)
    await runtime.close()
  }
})

test('close disposes a late accepted activation exactly once before completing', async () => {
  const starting = deferred()
  const started = deferred()
  const disposing = deferred()
  const disposed = deferred()
  let disposals = 0
  const runtimeAdapter = {
    capabilities: { readOnly: true },
    start() {
      started.resolve()
      return starting.promise
    },
  }
  const { runtime } = fixture({ adapter: runtimeAdapter })
  const running = runtime.run(graph([agent('late-start')], { cancellationGraceMs: 20 }))
  await started.promise
  let closed = false
  const closing = runtime.close().then(() => { closed = true })
  const result = await running
  assert.equal(result.status, 'UNKNOWN')
  starting.resolve({
    executionId: 'late-activation',
    result: new Promise(() => {}),
    async dispose() {
      disposals++
      disposing.resolve()
      await disposed.promise
    },
  })
  await disposing.promise
  assert.equal(disposals, 1)
  assert.equal(closed, false)
  disposed.resolve()
  await closing
  assert.equal(disposals, 1)
  await assert.rejects(runtime.execute({ mode: 'DIRECT', direct: () => null }), error => error.code === 'runtime-closed')
})


test('simple natural-language task reaches Host execution with constraints and returns the actual answer', async t => {
  const activations = []
  const parent = { id: 'parent', session: { id: 'session-parent' } }
  const host = createDshExecutionAdapter({
    ctx: {
      subagents: {
        async startActivation(spec) {
          activations.push(spec)
          return {
            childId: 'child-answer',
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: '42' }] }),
            async dispose() {},
          }
        },
      },
    },
    resolveParent: () => parent,
  })
  const graphFixture = fixture({ adapter: host, prepareContext: createNodeContextPreparer() })
  const tasks = createTaskKernel({ runtime: graphFixture.runtime, store: graphFixture.store, authorize: () => true })
  t.after(() => tasks.close())
  const result = await tasks.run({
    ownerKey: 'owner-a',
    objective: 'Calculate 40 + 2.',
    constraints: ['Return only the final number.'],
    acceptanceCriteria: [{ id: 'answer', description: 'The answer is exactly 42', type: 'required_output', nodeId: 'execute', expected: '42' }],
    sessionId: parent.session.id,
  })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.executionStatus, 'SUCCEEDED')
  assert.equal(result.verificationStatus, 'PASS')
  assert.equal(result.outputs.execute, '42')
  assert.equal(result.finalOutput.content, '42')
  assert.equal(activations.length, 1)
  const prompt = activations[0].prompt[0].text
  assert.match(prompt, /original_user_objective: Calculate 40 \+ 2\./)
  assert.match(prompt, /Return only the final number\./)
  assert.match(prompt, /The answer is exactly 42/)
  assert.match(prompt, /resource_limits:/)
})


test('automatic research planning executes independent Host agents and aggregates their actual outputs', async t => {
  const requests = []
  let active = 0
  let peak = 0
  const runtimeAdapter = adapter(async request => {
    requests.push(request)
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active--
    if (request.node.id === 'research-primary') return { status: 'SUCCEEDED', text: 'Primary evidence A' }
    if (request.node.id === 'research-alternative') return { status: 'SUCCEEDED', text: 'Alternative evidence B' }
    assert.match(request.prompt, /Primary evidence A/)
    assert.match(request.prompt, /Alternative evidence B/)
    return { status: 'SUCCEEDED', text: 'Coherent synthesis of A and B' }
  }, { readOnly: false })
  const graphFixture = fixture({ adapter: runtimeAdapter, prepareContext: createNodeContextPreparer() })
  const tasks = createTaskKernel({ runtime: graphFixture.runtime, store: graphFixture.store, authorize: () => true })
  t.after(() => tasks.close())
  const result = await tasks.run({
    ownerKey: 'owner-a',
    objective: 'Research renewable energy adoption, compare independent evidence, and synthesize conclusions',
    policy: { maxConcurrency: 2 },
  })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.plan.strategy, 'DAG')
  assert.equal(result.outputs.synthesize, 'Coherent synthesis of A and B')
  assert.equal(result.finalOutput.content, 'Coherent synthesis of A and B')
  assert.equal(peak, 2)
  assert.deepEqual(requests.map(request => request.node.id).sort(), ['research-alternative', 'research-primary', 'synthesize'])
})
