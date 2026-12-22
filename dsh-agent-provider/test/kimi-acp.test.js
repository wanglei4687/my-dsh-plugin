import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  KimiAcpAdapterError,
  createKimiAcpAdapter,
  loadKimiAcpComposition,
} from '../adapters/kimi-acp.js'
import {
  createContractFixtures,
  validateAgentCapabilities,
  validateAgentProvider,
  validateAgentResult,
  validateAgentRun,
} from '../contracts/index.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function fixture() {
  const value = createContractFixtures()
  value.request.agentId = 'kimi-acp'
  value.request.model = null
  value.request.deadlineMs = Date.now() + 10_000
  value.request.locality = { execution: 'local', inference: 'remote' }
  value.agentAuthorization.strictAgent = 'kimi-acp'
  value.modelAuthorization.strictModel = null
  value.binding.workspace.normalizedPath = '/trusted/original'
  return value
}

function snapshots(value) {
  return {
    binding: value.binding,
    authorization: value.authorization,
    agentAuthorization: value.agentAuthorization,
    modelAuthorization: value.modelAuthorization,
    localityPolicy: value.localityPolicy,
  }
}

function isolatedHomes(owner = 'owner-1') {
  const KIMI_CODE_HOME = '/isolated/kimi-home'
  const HOME = '/isolated/user-home'
  return {
    env: { KIMI_CODE_HOME, HOME, FIXTURE_KEY: 'explicit-fixture-key' },
    homeAuthorization: { decision: 'allow', owner, KIMI_CODE_HOME, HOME },
  }
}

function nativeActivation({ output = 'native answer', stopReason = 'completed', hold = false, disposeError = null } = {}) {
  const terminal = deferred()
  const activation = {
    childId: `native-${Math.random().toString(36).slice(2)}`,
    disposeCalls: 0,
    result: hold ? terminal.promise : Promise.resolve({
      output: output === null ? [] : [{ type: 'text', text: output }],
      stopReason,
    }),
    async dispose() {
      activation.disposeCalls += 1
      if (hold) terminal.resolve({ output: [], stopReason: 'aborted' })
      if (disposeError) throw disposeError
    },
  }
  return activation
}

function setup({ activation = nativeActivation(), value = fixture(), execution = null, workspace = '/trusted/resolved' } = {}) {
  const starts = []
  const executions = []
  const workspaces = []
  const adapter = createKimiAcpAdapter({
    subagents: {
      async startActivation(spec) {
        starts.push(spec)
        return activation
      },
    },
    providerId: 'kimi-acp',
    nativeProviderName: 'kimi-acp-native',
    inferenceLocation: 'remote',
    resolveExecution: input => {
      executions.push(input.phase)
      return execution ? execution(input, value) : snapshots(value)
    },
    resolveWorkspace: input => {
      workspaces.push(input)
      return typeof workspace === 'function' ? workspace(input) : workspace
    },
    resolveParent: () => ({ id: 'live-parent' }),
    createRunId: () => `run-${starts.length + 1}-${executions.length}`,
  })
  return { adapter, activation, value, starts, executions, workspaces }
}

async function startFailure(adapter, request, field) {
  const controller = new AbortController()
  const provider = adapter.provider ?? adapter
  await assert.rejects(provider.start(request, controller.signal), error => {
    assert.ok(error instanceof KimiAcpAdapterError)
    assert.equal(error.code, 'KIMI_ACP_AGENT_ERROR')
    if (field) assert.ok(error.agentError.details.some(detail => detail.field === field))
    assert.equal(error.message.includes('private-canary'), false)
    return true
  })
}

test('provider and honest generic ACP capabilities validate without CLI-only claims', () => {
  const { adapter } = setup()
  assert.equal(validateAgentProvider(adapter.provider).ok, true)
  const capabilities = adapter.provider.discover()
  assert.equal(validateAgentCapabilities(capabilities).ok, true)
  assert.deepEqual(capabilities.content, { text: true, image: false, resource: false })
  assert.equal(capabilities.operations.explicitModel, 'unsupported')
  assert.equal(capabilities.operations.resume, 'unsupported')
  assert.equal(capabilities.operations.structuredEvents, 'unsupported')
  assert.equal(capabilities.operations.usage, 'unsupported')
  assert.equal(capabilities.operations.cost, 'unsupported')
  assert.equal(capabilities.executionLocation, 'local')
  assert.equal(capabilities.inferenceLocation, 'remote')
  assert.deepEqual(capabilities.eventKinds, [])
  assert.equal(adapter.provider.resume, undefined)
})

test('native default stays unknown and direct staticModel claims are rejected', async () => {
  const first = setup()
  const defaultRun = await first.adapter.provider.start(first.value.request, new AbortController().signal)
  const defaultResult = await defaultRun.result
  assert.equal(defaultResult.requestedModel, null)
  assert.equal(defaultResult.selectedModel, null)
  assert.equal(defaultResult.reportedModel, null)
  assert.equal(defaultResult.usage.coverage, 'unknown')
  assert.deepEqual(defaultResult.usage.sources, [])
  assert.deepEqual(defaultResult.cost.sources, [])
  assert.throws(() => createKimiAcpAdapter({
    subagents: { startActivation: async () => nativeActivation() },
    providerId: 'kimi-acp', staticModel: 'fixture/model-b', inferenceLocation: 'remote',
    resolveExecution: () => snapshots(first.value),
    resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  }), error => error.agentError.category === 'model-unauthorized')
})

test('authorized text follows begin, native activation, acceptance, result acceptance and disclosure', async () => {
  const { adapter, activation, value, starts, executions } = setup()
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  assert.equal(validateAgentRun(run).ok, true)
  assert.deepEqual(run.events, { status: 'unsupported' })
  assert.equal(run.nativeRunId, activation.childId)
  assert.deepEqual(starts[0].prompt, value.request.task)
  assert.equal(starts[0].delivery, 'caller')
  assert.equal(starts[0].agentOptions, undefined)
  const result = await run.result
  assert.equal(validateAgentResult(result).ok, true)
  assert.equal(result.status, 'completed')
  assert.equal(result.cleanup, 'quiescent')
  assert.deepEqual(result.output, [{ type: 'text', text: 'native answer' }])
  assert.equal(activation.disposeCalls, 1)
  assert.deepEqual(executions, ['start', 'dispatch', 'disclose'])
})

for (const [name, mutate, field] of [
  ['authorization', value => { value.authorization.decision = 'deny' }, 'authorization'],
  ['agent', value => { value.agentAuthorization.state = 'denied' }, 'strictAgent'],
  ['model', value => { value.modelAuthorization.state = 'denied' }, 'strictModel'],
]) {
  test(`${name} denial starts no activation and resolves no workspace`, async () => {
    const initial = fixture()
    const { adapter, starts, workspaces } = setup({ value: initial })
    mutate(initial)
    await startFailure(adapter, initial.request, field)
    assert.equal(starts.length, 0)
    assert.equal(workspaces.length, 0)
  })
}

test('unknown agent authorization fails closed with zero native starts', async () => {
  const { adapter, value, starts, workspaces } = setup()
  value.agentAuthorization.state = 'unknown'
  await startFailure(adapter, value.request, 'strictAgent')
  assert.equal(starts.length, 0)
  assert.equal(workspaces.length, 0)
})

test('revocation after workspace resolution still prevents dispatch', async () => {
  const { adapter, value, starts } = setup({
    execution: (input, current) => {
      const currentSnapshots = snapshots(current)
      if (input.phase === 'dispatch') currentSnapshots.authorization = { ...current.authorization, decision: 'deny' }
      return currentSnapshots
    },
  })
  await startFailure(adapter, value.request, 'authorization')
  assert.equal(starts.length, 0)
})

test('pre-aborted requests and invalid trusted clocks never dispatch', async () => {
  const first = setup()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(first.adapter.provider.start(first.value.request, controller.signal), error =>
    error.agentError.category === 'cancelled')
  assert.equal(first.starts.length, 0)

  const second = setup()
  second.value.request.deadlineMs = 1
  await startFailure(second.adapter, second.value.request, 'deadlineMs')
  assert.equal(second.starts.length, 0)
})

test('execution and inference locality are enforced independently before startup', async () => {
  for (const axis of ['execution', 'inference']) {
    const { adapter, value, starts } = setup()
    value.request.locality[axis] = axis === 'execution' ? 'remote' : 'local'
    await startFailure(adapter, value.request, `${axis}Location`)
    assert.equal(starts.length, 0)
  }
})

test('workspace comes only from the trusted binding resolver', async () => {
  const { adapter, value, starts, workspaces } = setup({ workspace: '/trusted/selected-workspace' })
  value.request.workspaceBinding.untrustedPath = '/caller/escape'
  await startFailure(adapter, value.request, 'workspaceBinding')
  assert.equal(starts.length, 0)
  delete value.request.workspaceBinding.untrustedPath
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  await run.result
  assert.equal(starts[0].cwd, '/trusted/selected-workspace')
  assert.equal(workspaces[0].binding.workspace.normalizedPath, '/trusted/original')
})

for (const [type, block] of [
  ['image', { type: 'image', mediaType: 'image/png', data: 'AA==' }],
  ['resource', { type: 'resource', uri: 'file:///fixture.txt', mimeType: 'text/plain' }],
]) {
  test(`${type} is explicitly unsupported with zero native starts`, async () => {
    const { adapter, value, starts, workspaces } = setup()
    value.request.task = [block]
    await startFailure(adapter, value.request, `content.${type}`)
    assert.equal(starts.length, 0)
    assert.equal(workspaces.length, 0)
  })
}

test('explicit model, effort and resume are not silently forwarded', async () => {
  const modelCase = setup()
  modelCase.value.request.model = 'fixture/model-b'
  modelCase.value.modelAuthorization.strictModel = 'fixture/model-b'
  await startFailure(modelCase.adapter, modelCase.value.request, 'operations.explicitModel')
  assert.equal(modelCase.starts.length, 0)

  const effortCase = setup()
  effortCase.value.request.reasoningEffort = 'high'
  await startFailure(effortCase.adapter, effortCase.value.request)
  assert.equal(effortCase.starts.length, 0)

  const resumeCase = setup()
  assert.equal(resumeCase.adapter.provider.discover().operations.resume, 'unsupported')
  resumeCase.value.request.resume = { sessionId: 'not-supported' }
  await startFailure(resumeCase.adapter, resumeCase.value.request)
  assert.equal(resumeCase.starts.length, 0)
})

test('cancel addresses the exact activation once and returns a neutral cancelled result', async () => {
  const activation = nativeActivation({ hold: true })
  const { adapter, value, starts } = setup({ activation })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  await run.cancel()
  await run.cancel()
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.stopReason, 'cancelled')
  assert.equal(result.error.category, 'cancelled')
  assert.equal(result.cleanup, 'quiescent')
  assert.equal(result.nativeRunId, activation.childId)
  assert.equal(activation.disposeCalls, 1)
  assert.equal(starts.length, 1)
})

test('trusted wall-clock deadline disposes the activation and wins over native aborted', async () => {
  const activation = nativeActivation({ hold: true })
  const { adapter, value } = setup({ activation })
  value.request.deadlineMs = Date.now() + 30
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'timeout')
  assert.equal(result.stopReason, 'deadline')
  assert.equal(result.error.category, 'timeout')
  assert.equal(result.cleanup, 'quiescent')
  assert.equal(activation.disposeCalls, 1)
})

test('native failure categories are sanitized and preserve result identity', async () => {
  const activation = nativeActivation({ stopReason: 'error' })
  activation.result = Promise.resolve({
    output: [{ type: 'text', text: 'partial private-canary' }],
    stopReason: 'error',
    diagnostic: 'Subagent failure (provider: ACP; stage: prompt; category: transport)',
  })
  const { adapter, value } = setup({ activation })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.stopReason, 'error')
  assert.equal(result.error.category, 'transport')
  assert.equal(result.runId, run.runId)
  assert.equal(result.requestId, run.requestId)
  assert.equal(result.nativeRunId, activation.childId)
  assert.equal(JSON.stringify(result.error).includes('private-canary'), false)
})

test('startup failures map without exposing provider messages', async () => {
  const value = fixture()
  const adapter = createKimiAcpAdapter({
    subagents: { startActivation: async () => { throw Object.assign(new Error('private-canary'), { code: 'NO_PROVIDER' }) } },
    providerId: 'kimi-acp', inferenceLocation: 'remote',
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  await assert.rejects(adapter.provider.start(value.request, new AbortController().signal), error => {
    assert.equal(error.agentError.category, 'unavailable')
    assert.equal(error.message.includes('private-canary'), false)
    return true
  })
})

test('dispose failure is a cleanup failure, never a completed result', async () => {
  const activation = nativeActivation({ disposeError: new Error('private-canary') })
  const { adapter, value } = setup({ activation })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.stopReason, 'cleanup')
  assert.equal(result.error.category, 'cleanup')
  assert.equal(result.cleanup, 'incomplete')
  assert.equal(activation.disposeCalls, 1)
})

test('disclosure revocation releases no native text', async () => {
  const { adapter, value } = setup({
    execution: (input, current) => {
      const currentSnapshots = snapshots(current)
      if (input.phase === 'disclose') currentSnapshots.authorization = { ...current.authorization, decision: 'deny' }
      return currentSnapshots
    },
  })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.stopReason, 'denied')
  assert.equal(result.error.category, 'denied')
  assert.deepEqual(result.output, [])
  assert.equal(JSON.stringify(result).includes('native answer'), false)
})

test('oversized native output fails result acceptance before disclosure', async () => {
  const { adapter, value, executions } = setup({ activation: nativeActivation({ output: 'too large' }) })
  value.request.limits.maxOutputBytes = 1
  value.request.limits.maxDisclosureBytes = 1
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.error.category, 'invalid-result')
  assert.deepEqual(result.output, [])
  assert.equal(executions.includes('disclose'), false)
})

test('fresh runs have distinct identities and no replayed prompt', async () => {
  const activations = [nativeActivation({ output: 'first answer' }), nativeActivation({ output: 'second answer' })]
  const starts = []
  const value = fixture()
  const adapter = createKimiAcpAdapter({
    subagents: { startActivation: async spec => { starts.push(spec); return activations[starts.length - 1] } },
    providerId: 'kimi-acp', inferenceLocation: 'remote', resolveExecution: () => snapshots(value),
    resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  const first = await adapter.provider.start({ ...clone(value.request), requestId: 'request-first' }, new AbortController().signal)
  assert.deepEqual((await first.result).output, [{ type: 'text', text: 'first answer' }])
  const secondRequest = { ...clone(value.request), requestId: 'request-second', task: [{ type: 'text', text: 'second task' }] }
  const second = await adapter.provider.start(secondRequest, new AbortController().signal)
  assert.deepEqual((await second.result).output, [{ type: 'text', text: 'second answer' }])
  assert.notEqual(first.runId, second.runId)
  assert.notEqual(first.nativeRunId, second.nativeRunId)
  assert.equal(JSON.stringify(starts[1].prompt).includes('first answer'), false)
  assert.deepEqual(starts[1].prompt, secondRequest.task)
})

function compositionContext(activation) {
  const starts = []
  const fibers = []
  const effects = []
  const ctx = {
    subagents: { startActivation: async spec => { starts.push(spec); return activation } },
    async plugin(_module, config) {
      const fiber = { config, disposeCalls: 0, async dispose() { fiber.disposeCalls += 1 } }
      fibers.push(fiber)
      return fiber
    },
    effect(dispose) { effects.push(dispose) },
  }
  return { ctx, starts, fibers, effects }
}

test('composition fixes ACP arguments and reject permissions and unloads independently', async () => {
  const value = fixture()
  const { ctx, starts, fibers, effects } = compositionContext(nativeActivation())
  const options = {
    ctx, nativeAcp: { name: 'native-acp' }, providerId: 'kimi-acp', nativeProviderName: 'kimi-acp-native',
    command: '/fixture/kimi', ...isolatedHomes(), inferenceLocation: 'remote',
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  }
  const loaded = await loadKimiAcpComposition(options)
  assert.equal(fibers[0].config.args.join(' '), 'acp')
  assert.equal(fibers[0].config.permission, 'reject')
  assert.equal(effects.length, 1)
  const run = await loaded.provider.start(value.request, new AbortController().signal)
  assert.equal((await run.result).status, 'completed')
  await loaded.dispose()
  await loaded.dispose()
  assert.equal(fibers[0].disposeCalls, 1)
  await startFailure(loaded.provider, value.request, 'lifecycle')
  assert.equal(starts.length, 1)

  const remounted = await loadKimiAcpComposition(options)
  assert.notEqual(remounted.provider, loaded.provider)
  assert.equal(fibers.length, 2)
  await remounted.dispose()
})

test('unload disposes an active run and blocks later starts', async () => {
  const activation = nativeActivation({ hold: true })
  const value = fixture()
  const { ctx, starts, fibers } = compositionContext(activation)
  const loaded = await loadKimiAcpComposition({
    ctx, nativeAcp: {}, providerId: 'kimi-acp', ...isolatedHomes(), inferenceLocation: 'remote',
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  const run = await loaded.provider.start(value.request, new AbortController().signal)
  await loaded.dispose()
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.cleanup, 'quiescent')
  assert.equal(activation.disposeCalls, 1)
  assert.equal(fibers[0].disposeCalls, 1)
  await startFailure(loaded.provider, value.request, 'lifecycle')
  assert.equal(starts.length, 1)
})

test('unload during pending native startup waits for rollback and blocks publication', async () => {
  const value = fixture()
  const ctx = {
    subagents: {
      startActivation: spec => new Promise((_resolve, reject) => {
        spec.signal.addEventListener('abort', () => reject(new Error('startup aborted')), { once: true })
      }),
    },
    fibers: [],
    async plugin() {
      const fiber = { disposeCalls: 0, async dispose() { fiber.disposeCalls += 1 } }
      ctx.fibers.push(fiber)
      return fiber
    },
    effect() {},
  }
  const loaded = await loadKimiAcpComposition({
    ctx, nativeAcp: {}, providerId: 'kimi-acp', ...isolatedHomes(), inferenceLocation: 'remote',
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  const pending = loaded.provider.start(value.request, new AbortController().signal)
  await new Promise(resolve => setTimeout(resolve, 0))
  await loaded.dispose()
  await assert.rejects(pending, error => error.agentError.category === 'cancelled')
  assert.equal(ctx.fibers[0].disposeCalls, 1)
})

test('composition configuration failure rolls back the native provider', async () => {
  const { ctx, fibers } = compositionContext(nativeActivation())
  await assert.rejects(loadKimiAcpComposition({ ctx, nativeAcp: {}, ...isolatedHomes() }), error =>
    error.agentError.category === 'invalid-request')
  assert.equal(fibers.length, 1)
  assert.equal(fibers[0].disposeCalls, 1)
})

test('dangerous permission bypass is denied before native plugin load', async () => {
  const { ctx, fibers } = compositionContext(nativeActivation())
  await assert.rejects(loadKimiAcpComposition({ ctx, nativeAcp: {}, permission: 'allow' }), error =>
    error.agentError.category === 'denied')
  assert.equal(fibers.length, 0)
})


test('P1-1 workspace and parent resolve from the identical accepted begin binding', async () => {
  const value = fixture()
  const seen = []
  const adapter = createKimiAcpAdapter({
    subagents: { startActivation: async () => nativeActivation() },
    providerId: 'kimi-acp', inferenceLocation: 'remote', resolveExecution: () => snapshots(value),
    resolveWorkspace: ({ binding }) => { seen.push(binding); return '/trusted/resolved' },
    resolveParent: ({ binding }) => { seen.push(binding); return {} },
  })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  assert.equal((await run.result).status, 'completed')
  assert.equal(seen.length, 2)
  assert.equal(seen[0], seen[1])
  assert.equal(seen[0].workspace.id, value.request.workspaceBinding.workspaceId)
})

for (const [name, mutate] of [
  ['mixed workspace', binding => { binding.workspace.normalizedPath = '/trusted/other-workspace' }],
  ['mixed parent', binding => { binding.parentSession.id = 'other-parent' }],
  ['mixed binding', binding => { binding.revision = 'other-binding-revision' }],
]) {
  test(`P1-1 ${name} between begin and dispatch fails with zero spawn`, async () => {
    const { adapter, value, starts, workspaces } = setup({
      execution: (input, current) => {
        if (input.phase === 'dispatch') mutate(current.binding)
        return snapshots(current)
      },
    })
    await startFailure(adapter, value.request)
    assert.equal(starts.length, 0)
    assert.equal(workspaces.length, 1)
  })
}

test('P1-2 request and all nested authority, content and limits are frozen before the first await', async () => {
  const value = fixture()
  value.request.task = [{ type: 'text', text: 'original task' }]
  value.request.contextSnapshot = {
    snapshotId: 'snapshot-original', revision: '1', content: [{ type: 'text', text: 'original context' }],
  }
  value.request.memoryGrant = {
    grantId: 'grant-original', revision: '1', content: [{ type: 'text', text: 'original grant' }],
  }
  const original = value.request
  const originalDeadline = original.deadlineMs
  let observedDeadline
  const { adapter, starts } = setup({
    value,
    execution: (input, current) => {
      assert.equal(Object.isFrozen(input.request), true)
      assert.equal(Object.isFrozen(input.request.task), true)
      assert.equal(Object.isFrozen(input.request.task[0]), true)
      assert.equal(Object.isFrozen(input.request.limits), true)
      observedDeadline = input.request.deadlineMs
      return snapshots(current)
    },
  })
  const pending = adapter.provider.start(original, new AbortController().signal)
  original.task[0].text = 'mutated task'
  original.contextSnapshot.content[0].text = 'mutated context'
  original.memoryGrant.content[0].text = 'mutated grant'
  original.deadlineMs = 0
  original.limits.maxOutputBytes = 1
  original.limits.maxDisclosureBytes = 1
  original.disclosurePolicy.content.text = false
  const run = await pending
  const result = await run.result
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'native answer' }])
  assert.deepEqual(starts[0].prompt, [
    { type: 'text', text: 'original task' },
    { type: 'text', text: 'original context' },
    { type: 'text', text: 'original grant' },
  ])
  assert.equal(original.deadlineMs, 0)
  assert.equal(observedDeadline, originalDeadline)
})

for (const [name, override] of [
  ['missing homes', {}],
  ['missing HOME', { env: { KIMI_CODE_HOME: '/isolated/kimi' }, homeAuthorization: { decision: 'allow', owner: 'owner-1', KIMI_CODE_HOME: '/isolated/kimi' } }],
  ['relative KIMI_CODE_HOME', { env: { KIMI_CODE_HOME: 'relative', HOME: '/isolated/home' }, homeAuthorization: { decision: 'allow', owner: 'owner-1', KIMI_CODE_HOME: 'relative', HOME: '/isolated/home' } }],
  ['shared home', { env: { KIMI_CODE_HOME: '/isolated/shared', HOME: '/isolated/shared' }, homeAuthorization: { decision: 'allow', owner: 'owner-1', KIMI_CODE_HOME: '/isolated/shared', HOME: '/isolated/shared' } }],
  ['owner denial', { ...isolatedHomes(), homeAuthorization: { ...isolatedHomes().homeAuthorization, decision: 'deny' } }],
  ['path mismatch', { ...isolatedHomes(), homeAuthorization: { ...isolatedHomes().homeAuthorization, HOME: '/other/home' } }],
]) {
  test(`P1-3 ${name} rejects before native plugin load`, async () => {
    const { ctx, fibers, starts } = compositionContext(nativeActivation())
    await assert.rejects(loadKimiAcpComposition({ ctx, nativeAcp: {}, ...override }), error =>
      error instanceof KimiAcpAdapterError)
    assert.equal(fibers.length, 0)
    assert.equal(starts.length, 0)
  })
}

test('P1-3 authorized homes bind to the execution owner and env is only an explicit overlay', async () => {
  const value = fixture()
  const first = compositionContext(nativeActivation())
  const options = {
    ctx: first.ctx, nativeAcp: {}, providerId: 'kimi-acp', ...isolatedHomes(), inferenceLocation: 'remote',
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  }
  const loaded = await loadKimiAcpComposition(options)
  assert.deepEqual(first.fibers[0].config.env, isolatedHomes().env)
  assert.equal(Object.hasOwn(first.fibers[0].config.env, 'AMBIENT_CREDENTIAL'), false)
  await loaded.dispose()

  const second = compositionContext(nativeActivation())
  const denied = await loadKimiAcpComposition({ ...options, ctx: second.ctx, ...isolatedHomes('different-owner') })
  await startFailure(denied, value.request, 'principal')
  assert.equal(second.starts.length, 0)
  await denied.dispose()
})

test('P2-6 staticModel must equal the isolated Kimi default_model and drift rejects before load', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent02b-static-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const KIMI_CODE_HOME = join(directory, 'kimi-home')
  const HOME = join(directory, 'user-home')
  await mkdir(KIMI_CODE_HOME, { recursive: true })
  await mkdir(HOME, { recursive: true })
  await writeFile(join(KIMI_CODE_HOME, 'config.toml'), 'default_model = "fixture/model-a"\n')
  const value = fixture()
  const { ctx, fibers, starts } = compositionContext(nativeActivation())
  const options = {
    ctx, nativeAcp: {}, providerId: 'kimi-acp', inferenceLocation: 'remote',
    env: { KIMI_CODE_HOME, HOME, FIXTURE_KEY: 'explicit' },
    homeAuthorization: { decision: 'allow', owner: 'owner-1', KIMI_CODE_HOME, HOME },
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  }
  const loaded = await loadKimiAcpComposition({ ...options, staticModel: 'fixture/model-a' })
  const run = await loaded.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'completed')
  assert.equal(result.selectedModel, 'fixture/model-a')
  assert.equal(result.reportedModel, null)
  await loaded.dispose()
  assert.equal(fibers.length, 1)
  await assert.rejects(loadKimiAcpComposition({ ...options, staticModel: 'fixture/model-b' }), error => {
    assert.equal(error.agentError.category, 'model-unauthorized')
    assert.equal(error.agentError.details[0].reason, 'mismatch')
    return true
  })
  assert.equal(fibers.length, 1)
  assert.equal(starts.length, 1)
})

test('P1-4 native aborted without a local stop cause is cancelled, never completed', async () => {
  const activation = nativeActivation({ stopReason: 'aborted', output: null })
  const { adapter, value } = setup({ activation })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.stopReason, 'cancelled')
  assert.equal(result.error.category, 'cancelled')
})

for (const [name, nativeResult, category] of [
  ['null', null, 'invalid-result'],
  ['empty object', {}, 'unknown'],
]) {
  test(`P1-4 ${name} native result fails closed`, async () => {
    const activation = nativeActivation()
    activation.result = Promise.resolve(nativeResult)
    const { adapter, value } = setup({ activation })
    const run = await adapter.provider.start(value.request, new AbortController().signal)
    const result = await run.result
    assert.equal(result.status, 'failed')
    assert.equal(result.error.category, category)
    assert.deepEqual(result.output, [])
  })
}

test('P1-4 structurally invalid completed output cannot succeed', async () => {
  const activation = nativeActivation()
  activation.result = Promise.resolve({ output: [{ type: 'text', text: 42 }], stopReason: 'completed' })
  const { adapter, value } = setup({ activation })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.error.category, 'invalid-result')
})

function hangingAdapter(stage, value = fixture()) {
  const blocker = deferred()
  const starts = []
  const signals = []
  const hang = signal => {
    signals.push(signal)
    return blocker.promise
  }
  const adapter = createKimiAcpAdapter({
    subagents: { startActivation: async spec => { starts.push(spec); return nativeActivation() } },
    providerId: 'kimi-acp', inferenceLocation: 'remote',
    resolveExecution: input => input.phase === stage ? hang(input.signal) : snapshots(value),
    resolveWorkspace: ({ signal }) => stage === 'workspace' ? hang(signal) : '/trusted/resolved',
    resolveParent: ({ signal }) => stage === 'parent' ? hang(signal) : {},
  })
  return { adapter, value, starts, blocker, signals }
}

for (const stage of ['start', 'workspace', 'parent', 'dispatch']) {
  test(`P1-5 cancel completes a hanging ${stage} resolver without late dispatch`, async () => {
    const { adapter, value, starts, blocker, signals } = hangingAdapter(stage)
    const controller = new AbortController()
    const pending = adapter.provider.start(value.request, controller.signal)
    await new Promise(resolve => setTimeout(resolve, 0))
    controller.abort()
    await assert.rejects(pending, error => error.agentError.category === 'cancelled')
    blocker.resolve(stage === 'workspace' ? '/trusted/late' : stage === 'parent' ? {} : snapshots(value))
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(starts.length, 0)
    assert.ok(signals.every(signal => signal.aborted))
    await adapter.dispose()
  })

  test(`P1-5 timeout completes a hanging ${stage} resolver`, async () => {
    const { adapter, value, starts } = hangingAdapter(stage)
    value.request.deadlineMs = Date.now() + 20
    await assert.rejects(adapter.provider.start(value.request, new AbortController().signal), error =>
      error.agentError.category === 'timeout')
    assert.equal(starts.length, 0)
    await adapter.dispose()
  })

  test(`P1-5 unload completes a hanging ${stage} resolver`, async () => {
    const { adapter, value, starts } = hangingAdapter(stage)
    const pending = adapter.provider.start(value.request, new AbortController().signal)
    await new Promise(resolve => setTimeout(resolve, 0))
    await adapter.dispose()
    await assert.rejects(pending, error => error.agentError.details[0].reason === 'disposed')
    assert.equal(starts.length, 0)
  })
}

test('P1-5 stop after dispatch authorization still prevents native dispatch', async () => {
  const value = fixture()
  const controller = new AbortController()
  const starts = []
  const adapter = createKimiAcpAdapter({
    subagents: { startActivation: async spec => { starts.push(spec); return nativeActivation() } },
    providerId: 'kimi-acp', inferenceLocation: 'remote',
    resolveExecution: ({ phase }) => {
      if (phase === 'dispatch') controller.abort()
      return snapshots(value)
    },
    resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  await assert.rejects(adapter.provider.start(value.request, controller.signal), error =>
    error.agentError.category === 'cancelled')
  assert.equal(starts.length, 0)
})

for (const action of ['cancel', 'dispose', 'unload']) {
  test(`P2-7 ${action} joins a hanging disclosure settlement and preserves cancellation`, async () => {
    const entered = deferred()
    const { adapter, value, activation } = setup({
      execution: (input, current) => {
        if (input.phase === 'disclose') {
          entered.resolve()
          return new Promise(() => {})
        }
        return snapshots(current)
      },
    })
    const run = await adapter.provider.start(value.request, new AbortController().signal)
    await entered.promise
    let settled = false
    void run.result.then(() => { settled = true })
    if (action === 'cancel') await run.cancel()
    else if (action === 'dispose') await run.dispose()
    else await adapter.dispose()
    const result = await run.result
    assert.equal(settled, true)
    assert.equal(result.status, 'cancelled')
    assert.equal(result.error.category, 'cancelled')
    assert.deepEqual(result.output, [])
    assert.equal(activation.disposeCalls, 1)
  })
}

function assertPublicError(error, secret = 'private-canary') {
  assert.ok(error instanceof KimiAcpAdapterError)
  assert.equal(error.code, 'KIMI_ACP_AGENT_ERROR')
  assert.equal(error.cause, undefined)
  assert.equal(error.message.includes(secret), false)
  assert.equal(error.stack.includes(secret), false)
  assert.equal(JSON.stringify(error.agentError).includes(secret), false)
  assert.ok(error.message.length < 160)
}

test('P2-7 disclosure rejection caused by abort cannot replace cancellation or leak raw errors', async () => {
  const entered = deferred()
  const { adapter, value } = setup({
    execution: (input, current) => {
      if (input.phase !== 'disclose') return snapshots(current)
      entered.resolve()
      return new Promise((_resolve, reject) => {
        input.signal.addEventListener('abort', () => reject(new Error('private-canary')), { once: true })
      })
    },
  })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  await entered.promise
  await run.dispose()
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.error.category, 'cancelled')
  assert.equal(JSON.stringify(result).includes('private-canary'), false)
})

test('P2-8 resolver and native start errors use bounded public errors without cause or secrets', async () => {
  const resolverCase = setup({
    execution: () => { throw new Error('private-canary') },
  })
  await assert.rejects(resolverCase.adapter.provider.start(resolverCase.value.request, new AbortController().signal),
    error => { assertPublicError(error); return true })

  const value = fixture()
  const adapter = createKimiAcpAdapter({
    subagents: { startActivation: async () => { throw new Error('private-canary') } },
    providerId: 'kimi-acp', inferenceLocation: 'remote', resolveExecution: () => snapshots(value),
    resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  await assert.rejects(adapter.provider.start(value.request, new AbortController().signal),
    error => { assertPublicError(error); return true })
})

for (const action of ['cancel', 'dispose']) {
  test(`P2-8 ${action} cleanup errors are normalized and still join settlement`, async () => {
    const activation = nativeActivation({ hold: true, disposeError: new Error('private-canary') })
    const { adapter, value } = setup({ activation })
    const run = await adapter.provider.start(value.request, new AbortController().signal)
    await assert.rejects(action === 'cancel' ? run.cancel() : run.dispose(),
      error => { assertPublicError(error); return true })
    const result = await run.result
    assert.equal(result.status, 'cancelled')
    assert.equal(result.cleanup, 'incomplete')
    assert.equal(JSON.stringify(result).includes('private-canary'), false)
  })
}

test('P2-8 plugin and disclosure failures do not expose raw causes', async () => {
  const value = fixture()
  const ctx = {
    subagents: {},
    async plugin() { throw new Error('private-canary') },
    effect() {},
  }
  await assert.rejects(loadKimiAcpComposition({ ctx, nativeAcp: {}, ...isolatedHomes() }),
    error => { assertPublicError(error); return true })

  const { adapter } = setup({
    execution: (input, current) => {
      if (input.phase === 'disclose') throw new Error('private-canary')
      return snapshots(current)
    },
  })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.error.category, 'unknown')
  assert.equal(JSON.stringify(result).includes('private-canary'), false)
})


test('P2-7 unload joins settlement after disposal failure and still releases the native fiber', async () => {
  const activation = nativeActivation({ hold: true, disposeError: new Error('private-canary') })
  const value = fixture()
  const { ctx, fibers } = compositionContext(activation)
  const loaded = await loadKimiAcpComposition({
    ctx, nativeAcp: {}, providerId: 'kimi-acp', ...isolatedHomes(), inferenceLocation: 'remote',
    resolveExecution: () => snapshots(value), resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  const run = await loaded.provider.start(value.request, new AbortController().signal)
  await assert.rejects(loaded.dispose(), error => { assertPublicError(error); return true })
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.cleanup, 'incomplete')
  assert.equal(activation.disposeCalls, 1)
  assert.equal(fibers[0].disposeCalls, 1)
})
