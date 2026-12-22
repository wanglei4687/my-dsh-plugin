import { test } from 'node:test'
import assert from 'node:assert/strict'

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
      if (disposeError) throw disposeError
      if (hold) terminal.resolve({ output: [], stopReason: 'aborted' })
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

test('native default and instance static model remain distinct', async () => {
  const first = setup()
  const defaultRun = await first.adapter.provider.start(first.value.request, new AbortController().signal)
  const defaultResult = await defaultRun.result
  assert.equal(defaultResult.requestedModel, null)
  assert.equal(defaultResult.selectedModel, null)
  assert.equal(defaultResult.reportedModel, null)

  const staticAdapter = createKimiAcpAdapter({
    subagents: { startActivation: async () => nativeActivation() },
    providerId: 'kimi-acp', staticModel: 'fixture/model-b', inferenceLocation: 'remote',
    resolveExecution: () => snapshots(first.value),
    resolveWorkspace: () => '/trusted/resolved', resolveParent: () => ({}),
  })
  const staticRun = await staticAdapter.provider.start(first.value.request, new AbortController().signal)
  const staticResult = await staticRun.result
  assert.equal(staticResult.selectedModel, 'fixture/model-b')
  assert.equal(staticResult.reportedModel, null)
  assert.equal(staticResult.usage.coverage, 'unknown')
  assert.deepEqual(staticResult.usage.sources, [])
  assert.deepEqual(staticResult.cost.sources, [])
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
  assert.deepEqual(executions, ['start', 'workspace', 'dispatch', 'disclose'])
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
    command: '/fixture/kimi', env: { KIMI_CODE_HOME: '/isolated/home' }, inferenceLocation: 'remote',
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
    ctx, nativeAcp: {}, providerId: 'kimi-acp', inferenceLocation: 'remote',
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
    ctx, nativeAcp: {}, providerId: 'kimi-acp', inferenceLocation: 'remote',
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
  await assert.rejects(loadKimiAcpComposition({ ctx, nativeAcp: {} }), error =>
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
