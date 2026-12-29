import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createAgentGraphHostComposition } from '../index.js'
import { createDshExecutionAdapter, createHostModelPlanner, createHostRouting, createWorkflowTraceEmitter } from '../host.js'
import { createExecutionPlan } from '../core/planning.js'
import { canonicalResultValue } from '../core/results.js'
import { agent, graph } from './helpers.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

function activationFixture(stopReason = 'completed', output = [{ type: 'text', text: 'done' }], onDispose) {
  const calls = []
  let disposals = 0
  const parent = { id: 'parent', session: { id: 'session-parent' } }
  const ctx = {
    subagents: {
      async startActivation(spec) {
        calls.push(spec)
        return {
          childId: 'child-1',
          result: Promise.resolve({ stopReason, output }),
          async dispose() { disposals++; await onDispose?.() },
        }
      },
    },
  }
  return { ctx, calls, parent, disposals: () => disposals }
}

async function activationResult(stopReason, output, onDispose) {
  const fixture = activationFixture(stopReason, output, onDispose)
  const adapter = createDshExecutionAdapter({ ctx: fixture.ctx, resolveParent: () => fixture.parent })
  const handle = await adapter.start({
    node: agent('output', { access: 'write' }), routing: {}, prompt: 'task',
  }, { signal: new AbortController().signal })
  return handle.result
}

function planningOptions(overrides = {}) {
  return {
    objective: 'Prepare an evidence-based project plan',
    constraints: ['Preserve task scope'],
    acceptanceCriteria: [{ id: 'report', description: 'Provide a verified report', type: 'required_output' }],
    inputs: { topic: 'agent planning' },
    policy: { maxConcurrency: 2 },
    sessionId: 'session-parent',
    signal: new AbortController().signal,
    ...overrides,
  }
}

function deterministicPlanningBaseline(options, prefix = 'baseline') {
  const first = `${prefix}-research`
  const second = `${prefix}-report`
  return createExecutionPlan({
    objective: options.objective,
    constraints: options.constraints,
    acceptanceCriteria: options.acceptanceCriteria.map(criterion => criterion.description),
    policy: options.policy,
    steps: [
      { id: first, objective: `${prefix} investigation`, dependsOn: [], access: 'none' },
      { id: second, objective: `${prefix} synthesis`, dependsOn: [first], inputs: { evidence: { from: first } }, access: 'none' },
    ],
  })
}

test('DSH adapter binds native routes to caller-delivered activations', async () => {
  const fixture = activationFixture()
  const adapter = createDshExecutionAdapter({ ctx: fixture.ctx, resolveParent: () => fixture.parent })
  const handle = await adapter.start({
    node: agent('native', { access: 'write', requirements: { effort: 'high', outputTokens: 1024 } }),
    routing: { route: { provider: 'model-provider', model: 'model-a' }, descriptionPrefix: 'ROUTE' },
    prompt: 'task',
  }, { signal: new AbortController().signal })
  const result = await handle.result
  await handle.dispose()
  assert.equal(fixture.calls[0].provider, 'spawn')
  assert.equal(fixture.calls[0].delivery, 'caller')
  assert.equal(fixture.calls[0].label, 'ROUTE native')
  assert.deepEqual(fixture.calls[0].agentOptions, { provider: 'model-provider', model: 'model-a', reasoningEffort: 'high', maxTokens: 1024 })
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.text, 'done')
  assert.equal(result.model, null)
  assert.equal(result.usage, null)
  assert.equal(result.cost, null)
  assert.equal(fixture.disposals(), 1)
})

test('DSH adapter preserves visible multi-block text and omits reasoning and tool calls', async () => {
  const result = await activationResult('completed', [
    { type: 'text', text: 'first' },
    { type: 'reasoning', text: 'private-chain-of-thought' },
    { type: 'text', text: 'second' },
    { type: 'tool-call', id: 'call-1', name: 'read', arguments: 'private-tool-input' },
  ])
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.text, 'first\nsecond')
  assert.deepEqual(result.blocks, [{ type: 'text', text: 'first' }, { type: 'text', text: 'second' }])
  assert.equal(result.structured, null)
  assert.equal(result.availability, 'available')
  assert.equal(result.resultType, 'text')
  assert.equal(result.source, 'host-activation')
  assert.equal(result.contentSize, 12)
  assert.equal(result.truncated, false)
  assert.equal(result.partial, false)
  assert.doesNotMatch(JSON.stringify(result), /private-chain-of-thought|private-tool-input/)
})

test('DSH adapter exposes explicit JSON and data blocks as persistable structured output', async () => {
  const result = await activationResult('completed', [
    { type: 'json', json: { passed: true } },
    { type: 'data', data: ['secondary', 2] },
  ])
  assert.equal(result.text, '')
  assert.deepEqual(result.blocks, [
    { type: 'json', data: { passed: true } },
    { type: 'data', data: ['secondary', 2] },
  ])
  assert.deepEqual(result.structured, [{ passed: true }, ['secondary', 2]])
  assert.equal(result.availability, 'available')
  assert.equal(result.resultType, 'structured')
  assert.equal(result.contentSize, Buffer.byteLength('{"passed":true}') + Buffer.byteLength('["secondary",2]'))
  const parsed = await activationResult('completed', [{ type: 'text', text: '{"accepted":true}' }])
  assert.equal(parsed.text, '{"accepted":true}')
  assert.deepEqual(parsed.blocks, [{ type: 'text', text: '{"accepted":true}' }])
  assert.deepEqual(parsed.structured, { accepted: true })
  assert.equal(parsed.resultType, 'mixed')
})

test('DSH adapter reports an empty successful result without inventing content', async () => {
  const result = await activationResult('completed', [])
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.text, '')
  assert.deepEqual(result.blocks, [])
  assert.equal(result.structured, null)
  assert.equal(result.availability, 'empty')
  assert.equal(result.resultType, 'none')
  assert.equal(result.contentSize, 0)
  assert.equal(result.truncated, false)
})

test('DSH adapter retains partial failure output and marks missing failure output unavailable', async () => {
  const partial = await activationResult('max-tokens', [{ type: 'text', text: 'partial answer' }])
  assert.equal(partial.status, 'FAILED')
  assert.equal(partial.text, 'partial answer')
  assert.deepEqual(partial.blocks, [{ type: 'text', text: 'partial answer' }])
  assert.equal(partial.availability, 'available')
  assert.equal(partial.truncated, true)
  assert.equal(partial.partial, true)
  assert.deepEqual(partial.failure, { category: 'max-tokens', retryable: false })
  const empty = await activationResult('error', [])
  assert.equal(empty.status, 'FAILED')
  assert.equal(empty.text, '')
  assert.equal(empty.availability, 'unavailable')
  assert.equal(empty.truncated, false)
  assert.equal(empty.partial, false)
  assert.deepEqual(empty.failure, { category: 'error', retryable: true })
})

test('DSH adapter retains captured output when cleanup makes the outcome unknown', async () => {
  const cleanup = Object.assign(Error('synthetic cleanup failure'), { code: 'HOST_CLEANUP' })
  const result = await activationResult('completed', [{ type: 'text', text: 'captured answer' }], () => { throw cleanup })
  assert.equal(result.status, 'UNKNOWN')
  assert.equal(result.text, 'captured answer')
  assert.deepEqual(result.blocks, [{ type: 'text', text: 'captured answer' }])
  assert.equal(result.availability, 'available')
  assert.equal(result.failure.category, 'cleanup-failed')
  assert.equal(result.cause, 'HOST_CLEANUP')
})

test('DSH adapter reuses external static binding and rejects incomplete dynamic binding', async () => {
  const fixture = activationFixture()
  const adapter = createDshExecutionAdapter({ ctx: fixture.ctx, resolveParent: () => fixture.parent })
  const request = agentRoute => ({
    node: agent('external', { access: 'write' }),
    routing: { agentRoute },
    prompt: 'task',
  })
  const handle = await adapter.start(request({ provider: 'codex-native', model: 'static-model', modelSource: 'fixed' }), {
    signal: new AbortController().signal,
  })
  assert.equal((await handle.result).status, 'SUCCEEDED')
  assert.equal(fixture.calls[0].provider, 'codex-native')
  assert.equal(fixture.calls[0].agentOptions, undefined)
  const kimi = await adapter.start(request({ provider: 'kimi-code', model: 'static-model', modelSource: 'fixed' }), {
    signal: new AbortController().signal,
  })
  assert.equal((await kimi.result).status, 'SUCCEEDED')
  assert.equal(fixture.calls[1].provider, 'kimi-code')
  assert.equal(fixture.calls[1].agentOptions, undefined)
  await assert.rejects(adapter.start(request({ provider: 'codex-native', model: 'dynamic-model', modelSource: 'dynamic' }), {
    signal: new AbortController().signal,
  }), error => error.code === 'external-model-binding-unavailable')
  assert.equal(fixture.calls.length, 2)
})

test('DSH adapter revalidates authorization after asynchronous parent resolution', async () => {
  const parent = deferred()
  const entered = deferred()
  let allowed = true
  const fixture = activationFixture()
  const adapter = createDshExecutionAdapter({
    ctx: fixture.ctx,
    resolveParent: async () => { entered.resolve(); return parent.promise },
    authorize: () => allowed,
    readOnly: true,
  })
  assert.equal(adapter.capabilities.readOnly, false)
  const starting = adapter.start({
    node: agent('revoked-parent', { access: 'write' }),
    routing: { route: { provider: 'p', model: 'm' } },
    prompt: 'task',
  }, { signal: new AbortController().signal, attemptId: 'attempt-parent' })
  await entered.promise
  allowed = false
  parent.resolve(fixture.parent)
  await assert.rejects(starting, error => error.code === 'unauthorized-node')
  assert.equal(fixture.calls.length, 0)
})

test('Host model planner returns a validated complex proposal through caller-delivered activation', async () => {
  const options = planningOptions()
  const baseline = deterministicPlanningBaseline(options)
  const proposal = deterministicPlanningBaseline(options, 'model')
  const fixture = activationFixture('completed', [
    { type: 'reasoning', text: 'private-planning-reasoning' },
    { type: 'json', data: proposal },
  ])
  const authorizations = []
  let parentRequest
  let fallbackCalls = 0
  const planner = createHostModelPlanner({
    ctx: fixture.ctx,
    resolveParent: async input => { parentRequest = input; return fixture.parent },
    deterministicFallback: received => {
      fallbackCalls++
      assert.equal(received, options)
      return baseline
    },
    authorize: event => { authorizations.push(event); return true },
  })
  const result = await planner(options)
  assert.deepEqual(result.plan, proposal)
  assert.notDeepEqual(result.plan, baseline)
  assert.equal(result.planningEvidence.actualMode, 'MODEL')
  assert.equal(result.planningEvidence.modelAccepted, true)
  assert.equal(fallbackCalls, 1)
  assert.equal(parentRequest.request.sessionId, options.sessionId)
  assert.equal(parentRequest.request.objective, options.objective)
  assert.deepEqual(parentRequest.request.inputs, options.inputs)
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].parent, fixture.parent)
  assert.equal(fixture.calls[0].delivery, 'caller')
  assert.equal(fixture.calls[0].provider, 'spawn')
  const prompt = fixture.calls[0].prompt[0].text
  assert.match(prompt, /dsh-execution-plan\/v1/)
  assert.match(prompt, /at most 8 nodes/)
  assert.match(prompt, /Provide a verified report/)
  assert.deepEqual(authorizations.map(event => event.phase), ['planning-dispatch', 'planning-disclosure'])
  assert.deepEqual(authorizations[1].proposal, proposal)
  assert.equal(fixture.disposals(), 1)
  assert.doesNotMatch(JSON.stringify(result), /private-planning-reasoning/)
})

test('Host model planner keeps a simple DIRECT baseline without resolving a parent or starting a model', async () => {
  const options = planningOptions({
    objective: 'What is 40 + 2?', constraints: [], acceptanceCriteria: [], inputs: {}, policy: {},
  })
  const baseline = createExecutionPlan({ objective: options.objective })
  let fallbackCalls = 0
  let hostCalls = 0
  const planner = createHostModelPlanner({
    ctx: { subagents: { startActivation: async () => { hostCalls++ } } },
    resolveParent: () => { throw Error('parent must not be resolved') },
    deterministicFallback: received => { fallbackCalls++; assert.equal(received, options); return baseline },
    authorize: () => { throw Error('planning authorization must not be requested') },
  })
  assert.equal((await planner(options)).plan, baseline)
  assert.equal(fallbackCalls, 1)
  assert.equal(hostCalls, 0)
})

test('Host model planner falls back for invalid JSON, empty output, oversized plans, and unavailable parents', async () => {
  const options = planningOptions()
  const baseline = deterministicPlanningBaseline(options)
  const tooMany = createExecutionPlan({
    objective: options.objective,
    constraints: options.constraints,
    acceptanceCriteria: options.acceptanceCriteria.map(criterion => criterion.description),
    policy: options.policy,
    steps: Array.from({ length: 9 }, (_, index) => ({
      id: `step-${index + 1}`, objective: `Step ${index + 1}`,
      dependsOn: index === 0 ? [] : [`step-${index}`], access: 'none',
    })),
  })
  for (const output of [[{ type: 'text', text: 'not JSON' }], [], [{ type: 'text', text: JSON.stringify(tooMany) }]]) {
    const fixture = activationFixture('completed', output)
    const planner = createHostModelPlanner({
      ctx: fixture.ctx, resolveParent: () => fixture.parent, deterministicFallback: () => baseline,
      authorize: () => true,
    })
    assert.deepEqual((await planner(options)).plan, baseline)
    assert.equal(fixture.disposals(), 1)
  }
  let hostCalls = 0
  const unavailable = createHostModelPlanner({
    ctx: { subagents: { startActivation: async () => { hostCalls++ } } },
    resolveParent: () => null,
    deterministicFallback: () => baseline,
    authorize: () => true,
  })
  assert.deepEqual((await unavailable(options)).plan, baseline)
  assert.equal(hostCalls, 0)
})

test('Host model planner fails closed on dispatch, Host, and disclosure denial', async () => {
  const options = planningOptions()
  const baseline = deterministicPlanningBaseline(options)
  const proposal = deterministicPlanningBaseline(options, 'model')
  const dispatchFixture = activationFixture('completed', [{ type: 'json', data: proposal }])
  const dispatchDenied = createHostModelPlanner({
    ctx: dispatchFixture.ctx, resolveParent: () => dispatchFixture.parent, deterministicFallback: () => baseline,
    authorize: event => event.phase !== 'planning-dispatch',
  })
  await assert.rejects(dispatchDenied(options), error => error.code === 'unauthorized-planning')
  assert.equal(dispatchFixture.calls.length, 0)
  const hostDenied = createHostModelPlanner({
    ctx: { subagents: { startActivation: async () => { throw Object.assign(Error('denied'), { code: 'UNAUTHORIZED' }) } } },
    resolveParent: () => dispatchFixture.parent, deterministicFallback: () => baseline,
    authorize: () => true,
  })
  await assert.rejects(hostDenied(options), error => error.code === 'unauthorized-planning')
  const disclosureFixture = activationFixture('completed', [{ type: 'json', data: proposal }])
  const disclosureDenied = createHostModelPlanner({
    ctx: disclosureFixture.ctx, resolveParent: () => disclosureFixture.parent, deterministicFallback: () => baseline,
    authorize: event => event.phase !== 'planning-disclosure',
  })
  await assert.rejects(disclosureDenied(options), error => error.code === 'unauthorized-planning')
  assert.equal(disclosureFixture.disposals(), 1)
})

test('Host model planner cancellation disposes exactly once and ignores late results', async () => {
  const controller = new AbortController()
  const options = planningOptions({ signal: controller.signal })
  const baseline = deterministicPlanningBaseline(options)
  const result = deferred()
  const started = deferred()
  let disposals = 0
  const parent = { id: 'planning-parent', session: { id: options.sessionId } }
  const planner = createHostModelPlanner({
    ctx: { subagents: { startActivation: async () => {
      started.resolve()
      return { childId: 'planning-child', result: result.promise, async dispose() { disposals++ } }
    } } },
    resolveParent: () => parent,
    deterministicFallback: () => baseline,
    authorize: () => true,
  })
  const pending = planner(options)
  await started.promise
  controller.abort()
  await assert.rejects(pending, error => error.code === 'execution-cancelled')
  assert.equal(disposals, 1)
  result.resolve({ stopReason: 'aborted', output: [] })
  await flush()
  assert.equal(disposals, 1)
})

test('Host model planner falls back after noncompleted results and cleanup failure', async () => {
  const options = planningOptions()
  const baseline = deterministicPlanningBaseline(options)
  const proposal = deterministicPlanningBaseline(options, 'model')
  const failed = activationFixture('error', [{ type: 'json', data: proposal }])
  const failedPlanner = createHostModelPlanner({
    ctx: failed.ctx, resolveParent: () => failed.parent, deterministicFallback: () => baseline,
    authorize: () => true,
  })
  assert.deepEqual((await failedPlanner(options)).plan, baseline)
  assert.equal(failed.disposals(), 1)
  const cleanup = activationFixture('completed', [{ type: 'json', data: proposal }], () => { throw Error('cleanup failed') })
  const cleanupPlanner = createHostModelPlanner({
    ctx: cleanup.ctx, resolveParent: () => cleanup.parent, deterministicFallback: () => baseline,
    authorize: () => true,
  })
  assert.deepEqual((await cleanupPlanner(options)).plan, baseline)
  assert.equal(cleanup.disposals(), 1)
})

test('Host routing preserves null decisions and forwards structured requirements', async () => {
  const calls = []
  const parent = { session: { id: 'parent-session' } }
  const selected = { route: { provider: 'p', model: 'm' }, recommendationId: 'recommendation-1', descriptionPrefix: 'PREFIX' }
  const ctx = { tools: { get: () => ({ execute: async (args, exec) => { calls.push({ args, exec }); return selected } }) } }
  const route = createHostRouting({ ctx, resolveExecution: () => ({ agent: parent }) })
  const node = agent('review-node', {
    role: 'review',
    requirements: { tokens: 12345, localOnly: true, provider: 'p', model: 'm', modelSource: 'strict' },
  })
  const result = await route({ node, requirements: node.requirements, signal: new AbortController().signal })
  assert.equal(result.adapter, 'host')
  assert.equal(result.recommendationId, 'recommendation-1')
  assert.equal(calls[0].args.task, 'review')
  assert.equal(calls[0].args.tokens, 12345)
  assert.equal(calls[0].args.localOnly, true)
  assert.deepEqual(calls[0].args.strictModel, { provider: 'p', model: 'm' })
  assert.equal(calls[0].exec.agent, parent)
  await route({ node, requirements: { ...node.requirements, localOnly: false }, taskLocalOnly: true, signal: new AbortController().signal })
  assert.equal(calls[1].args.localOnly, true)
  ctx.tools.get = () => ({ execute: () => ({ route: null, agentRoute: null }) })
  assert.equal(await route({ node, requirements: node.requirements }), null)
})

test('Host Routing rechecks cancellation before disclosing a request to the Routing tool', async () => {
  const execution = deferred()
  const resolving = deferred()
  const controller = new AbortController()
  let executions = 0
  const route = createHostRouting({
    ctx: { tools: { get: () => ({ execute: () => { executions++; return { route: { provider: 'p', model: 'm' } } } }) } },
    resolveExecution: async () => { resolving.resolve(); return execution.promise },
  })
  const node = agent('routing-close', { access: 'write' })
  const routing = route({ node, requirements: node.requirements, signal: controller.signal })
  await resolving.promise
  controller.abort()
  execution.resolve({ agent: {} })
  await assert.rejects(routing, error => error.code === 'execution-cancelled')
  assert.equal(executions, 0)
})

test('Workflow Trace bridge uses existing identifiers and metadata-only spans', () => {
  const events = []
  const emitter = createWorkflowTraceEmitter({ ctx: { get: () => ({ ingest: event => { events.push(event); return { accepted: true } } }) } })
  const base = { graphRunId: 'graph-1', nodeRunId: 'node-1', attemptId: 'attempt-1', sessionId: 'session-1', occurredMs: 100 }
  emitter({ ...base, type: 'graph.started', data: {} })
  emitter({ ...base, type: 'node.started', data: { attempt: 2 } })
  emitter({ ...base, type: 'node.failed', data: { outcome: 'UNKNOWN', failure: { category: 'timeout' } } })
  assert.equal(events.length, 3)
  assert.equal(events[0].taskId, 'graph-1')
  assert.equal(events[0].attributes.rootKind, 'workflow')
  assert.equal(events[1].parentSpanId, events[0].spanId)
  assert.equal(events[1].attempt, 2)
  assert.equal(events[2].attributes.status, 'incomplete')
  assert.equal(JSON.stringify(events).includes('objective'), false)
})

test('disabled plugin has no registration and enabled trusted composition executes and unloads', async t => {
  const provided = new Map()
  const fixture = activationFixture()
  const selections = []
  const traces = []
  const ctx = {
    ...fixture.ctx,
    tools: { get: name => name === 'select_subagent_model' ? {
      execute: () => {
        selections.push(name)
        return { route: { provider: 'model-provider', model: 'model-a' }, descriptionPrefix: 'ROUTE' }
      },
    } : undefined },
    get: name => name === 'workflowTrace' ? { ingest: event => { traces.push(event); return { accepted: true } } } : undefined,
    provide(name, value) { provided.set(name, value); return () => provided.delete(name) },
  }
  apply(ctx, { enabled: false })
  assert.equal(provided.size, 0)
  assert.throws(() => apply(ctx, { enabled: true }), error => error.code === 'database-path-required')
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-host-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const composition = createAgentGraphHostComposition({
    ctx,
    config: { enabled: true, databasePath: join(directory, 'graph.db'), resources: ['repository:write'] },
    trusted: {
      authorize: () => true,
      resolveParent: () => fixture.parent,
    },
  })
  assert.equal(provided.get('agentGraphRuntime'), composition.runtime)
  const result = await composition.runtime.run(graph([
    agent('implement', { role: 'coding', access: 'write', resources: ['repository:write'], requirements: { allowedFiles: ['dsh-agent-graph'] } }),
  ]), { sessionId: 'session-parent' })
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(fixture.calls[0].provider, 'spawn')
  assert.equal(selections.length, 1)
  assert.ok(traces.some(event => event.taskId === result.graphRunId))
  await composition.dispose()
  assert.equal(provided.size, 0)
  assert.throws(() => composition.runtime.inspect(result.graphRunId), /store closed|runtime-closed/)
})

test('composition shares awaited disposal with Host unload and unregisters after running cleanup', async t => {
  const activationStarted = deferred()
  const disposalStarted = deferred()
  const finishDisposal = deferred()
  const provided = new Map()
  const effects = []
  let starts = 0
  let disposals = 0
  let removals = 0
  const ctx = {
    subagents: {
      async startActivation({ signal }) {
        starts++
        activationStarted.resolve()
        return {
          childId: 'child-running',
          result: new Promise(() => {}),
          async dispose() {
            disposals++
            disposalStarted.resolve()
            await finishDisposal.promise
          },
        }
      },
    },
    tools: { get: () => undefined },
    provide(name, value) {
      provided.set(name, value)
      return () => {
        removals++
        if (provided.get(name) === value) provided.delete(name)
      }
    },
    effect(register) { effects.push(register()) },
  }
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-disposal-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const composition = createAgentGraphHostComposition({
    ctx,
    config: { enabled: true, databasePath: join(directory, 'graph.db') },
    trusted: {
      authorize: () => true,
      resolveParent: () => activationFixture().parent,
      fallbackRoute: () => ({ adapter: 'host', route: { provider: 'p', model: 'm' } }),
    },
  })
  assert.equal(provided.get('agentGraphRuntime'), composition.runtime)
  await flush()
  assert.equal(provided.get('agentGraphRuntime'), composition.runtime)
  const running = composition.runtime.run(graph([agent('running', { access: 'write' })], { cancellationGraceMs: 20 }), { sessionId: 'session-parent' })
  await activationStarted.promise
  assert.equal(provided.get('agentGraphRuntime'), composition.runtime)
  const first = composition.dispose()
  const second = composition.dispose()
  const unloaded = effects[0]()
  await disposalStarted.promise
  assert.equal(provided.get('agentGraphRuntime'), composition.runtime)
  assert.equal(removals, 0)
  finishDisposal.resolve()
  await Promise.all([first, second, unloaded])
  assert.equal((await running).status, 'UNKNOWN')
  assert.equal(starts, 1)
  assert.equal(disposals, 1)
  assert.equal(removals, 1)
  assert.equal(provided.size, 0)
  assert.throws(() => composition.runtime.run(graph([agent('closed')])), error => error.code === 'runtime-closed')
  await composition.dispose()
  assert.equal(removals, 1)
})

test('close during parent resolution prevents activation and waits for the asynchronous boundary', async t => {
  const parent = deferred()
  const resolving = deferred()
  const fixture = activationFixture()
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-parent-close-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const composition = createAgentGraphHostComposition({
    ctx: { ...fixture.ctx, tools: { get: () => undefined }, provide: () => () => {} },
    config: { enabled: true, databasePath: join(directory, 'graph.db') },
    trusted: {
      authorize: () => true,
      resolveParent: async () => { resolving.resolve(); return parent.promise },
      fallbackRoute: () => ({ adapter: 'host', route: { provider: 'p', model: 'm' } }),
    },
  })
  const running = composition.runtime.run(graph([agent('parent-close', { access: 'write' })], { cancellationGraceMs: 20 }))
  await resolving.promise
  let disposed = false
  const disposing = composition.dispose().then(() => { disposed = true })
  await flush()
  parent.resolve(fixture.parent)
  const result = await running
  await disposing
  assert.equal(fixture.calls.length, 0)
  assert.equal(result.status, 'UNKNOWN')
  assert.equal(disposed, true)
})

test('composition disposal propagates cleanup failure and still removes the exact registration', async t => {
  const activationStarted = deferred()
  const provided = new Map()
  let removals = 0
  let disposals = 0
  const ctx = {
    subagents: {
      async startActivation() {
        activationStarted.resolve()
        return {
          childId: 'child-cleanup-failure',
          result: new Promise(() => {}),
          async dispose() { disposals++; throw Error('synthetic cleanup failure') },
        }
      },
    },
    tools: { get: () => undefined },
    provide(name, value) {
      provided.set(name, value)
      return () => { removals++; provided.delete(name) }
    },
    effect() {},
  }
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-cleanup-failure-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const composition = createAgentGraphHostComposition({
    ctx,
    config: { enabled: true, databasePath: join(directory, 'graph.db') },
    trusted: {
      authorize: () => true,
      resolveParent: () => activationFixture().parent,
      fallbackRoute: () => ({ adapter: 'host', route: { provider: 'p', model: 'm' } }),
    },
  })
  const running = composition.runtime.run(graph([agent('cleanup', { access: 'write' })], { cancellationGraceMs: 20 }))
  await activationStarted.promise
  const first = composition.dispose()
  const second = composition.dispose()
  await assert.rejects(first, /synthetic cleanup failure/)
  await assert.rejects(second, /synthetic cleanup failure/)
  assert.equal((await running).status, 'UNKNOWN')
  assert.equal(disposals, 1)
  assert.equal(removals, 1)
  assert.equal(provided.size, 0)
})


test('ordinary static activation resolves the live session parent and executes a managed task', async t => {
  const fixture = activationFixture('completed', [{ type: 'text', text: '42' }])
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-static-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const provided = new Map()
  const ctx = {
    ...fixture.ctx,
    tools: { get: name => name === 'select_subagent_model' ? {
      execute: () => ({ route: { provider: 'model-provider', model: 'model-a' } }),
    } : undefined },
    get(name) {
      if (name === 'agents') return { list: () => [fixture.parent], get: id => id === fixture.parent.id ? fixture.parent : null }
      return undefined
    },
    provide(name, value) { provided.set(name, value); return () => provided.delete(name) },
  }
  const composition = apply(ctx, {
    enabled: true,
    databasePath: join(directory, 'graph.db'),
    ownerRoutes: false,
    modelPlanning: true,
  })
  const result = await composition.tasks.run({
    ownerKey: 'local-owner',
    objective: 'Calculate 40 + 2.',
    acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', expected: '42' }],
    sessionId: 'session-parent',
  })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.outputs.execute, '42')
  assert.equal(fixture.calls.length, 1)
  assert.equal(fixture.calls[0].parent, fixture.parent)
  await composition.dispose()
  assert.equal(provided.size, 0)
})


test('DSH adapter preserves file and artifact references without reading or claiming ownership', async () => {
  const result = await activationResult('completed', [
    { type: 'file', reference: 'artifact://output/report.md' },
    { type: 'artifact', artifactId: 'artifact-123' },
  ])
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.availability, 'available')
  assert.equal(result.resultType, 'reference')
  assert.deepEqual(result.blocks, [
    { type: 'file', reference: 'artifact://output/report.md' },
    { type: 'artifact', reference: 'artifact-123' },
  ])
  assert.equal(result.resultRef, null)
})

test('Host result normalization shares null, empty and reference semantics with canonical results', async () => {
  const structuredNull = await activationResult('completed', [{ type: 'json', data: null }])
  assert.equal(structuredNull.availability, 'missing')
  assert.equal(structuredNull.resultType, 'none')
  assert.equal(structuredNull.structured, null)
  assert.equal(canonicalResultValue(structuredNull), null)

  const empty = await activationResult('completed', [])
  assert.equal(empty.availability, 'empty')
  assert.equal(canonicalResultValue(empty), null)
  assert.equal(canonicalResultValue(empty, { allowEmpty: true }), '')

  const reference = await activationResult('completed', [{ type: 'file', path: 'artifact://result/report.md' }])
  assert.equal(reference.availability, 'available')
  assert.equal(reference.resultType, 'reference')
  assert.deepEqual(canonicalResultValue(reference), [{ type: 'file', reference: 'artifact://result/report.md' }])
})

test('Host routing derives task locality for normal and fallback paths and denies unproven fallback locality', async () => {
  const node = agent('local-research', { role: 'research', requirements: { localOnly: false } })
  const task = { taskId: 'task-local', authorization: { localOnly: true } }
  const selectorCalls = []
  const route = createHostRouting({
    ctx: { tools: { get: () => ({ execute: async args => {
      selectorCalls.push(args)
      return { route: { provider: 'local-provider', model: 'local-model' } }
    } }) } },
    resolveExecution: () => ({ agent: {} }),
  })
  const selected = await route({ node, requirements: node.requirements, task, signal: new AbortController().signal })
  assert.equal(selected.adapter, 'host')
  assert.equal(selectorCalls[0].localOnly, true)

  const fallbackCalls = []
  const fallbackRoute = createHostRouting({
    ctx: { tools: { get: () => undefined } },
    resolveExecution: () => ({ agent: {} }),
    fallback: request => {
      fallbackCalls.push(request)
      return { route: { provider: 'local-provider', model: 'local-model' }, locality: 'unknown' }
    },
  })
  const fallbackRequest = { node, requirements: node.requirements, task, sessionId: 'session-parent' }
  assert.equal(await fallbackRoute(fallbackRequest), null)
  assert.equal(fallbackCalls[0].task, task)
  assert.equal(fallbackCalls[0].taskLocalOnly, true)
  assert.equal(fallbackCalls[0].localOnly, true)
  assert.equal(fallbackCalls[0].requirements.localOnly, true)
  assert.equal(fallbackCalls[0].locality, 'local')

  fallbackCalls.length = 0
  const remote = createHostRouting({
    ctx: { tools: { get: () => undefined } }, resolveExecution: () => ({}),
    fallback: () => ({ route: { provider: 'remote', model: 'remote' }, locality: 'remote' }),
  })
  assert.equal(await remote(fallbackRequest), null)
  const conflicting = createHostRouting({
    ctx: { tools: { get: () => undefined } }, resolveExecution: () => ({}),
    fallback: () => ({ locality: 'local', route: { provider: 'remote', model: 'remote', locality: 'remote' } }),
  })
  assert.equal(await conflicting(fallbackRequest), null)

  const local = createHostRouting({
    ctx: { tools: { get: () => undefined } }, resolveExecution: () => ({}),
    fallback: () => ({ adapter: 'host', route: { provider: 'local', model: 'local' }, locality: 'local' }),
  })
  assert.equal((await local(fallbackRequest)).adapter, 'host')
})

test('Host selector denial never invokes a weaker fallback', async () => {
  const node = agent('denied-routing', { requirements: {} })
  let fallbacks = 0
  const fallback = () => { fallbacks++; return { route: { provider: 'local', model: 'fallback' }, locality: 'local' } }
  const denied = createHostRouting({
    ctx: { tools: { get: () => ({ execute: () => ({ route: null, agentRoute: null }) }) } },
    resolveExecution: () => ({}), fallback,
  })
  assert.equal(await denied({ node, requirements: node.requirements, taskLocalOnly: true }), null)
  const unauthorized = createHostRouting({
    ctx: { tools: { get: () => ({ execute: () => { throw Object.assign(Error('denied'), { code: 'UNAUTHORIZED' }) } }) } },
    resolveExecution: () => ({}), fallback,
  })
  await assert.rejects(unauthorized({ node, requirements: node.requirements, taskLocalOnly: true }), error => error.code === 'UNAUTHORIZED')
  assert.equal(fallbacks, 0)
})
