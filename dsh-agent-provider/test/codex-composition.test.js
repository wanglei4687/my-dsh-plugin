import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContractFixtures, scopeTicketFromTrustedBinding, validateAgentProvider } from '../contracts/index.js'
import * as adapterPlugin from '../adapters/codex.js'
import { createCodexComposition, createCodexAdapter } from '../adapters/codex.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function createFakeCordisEnv() {
  const services = new Map()
  const providers = new Map()
  const allScopes = new Set()

  function disposeScope(scope) {
    if (scope.disposed) return scope.disposePromise ?? Promise.resolve()
    scope.disposePromise = (async () => {
      for (const child of [...scope.children]) await disposeScope(child)
      const errors = []
      for (const d of [...scope.disposers].reverse()) {
        try { await d() } catch (error) { errors.push(error) }
      }
      for (const name of scope.provided) {
        const value = services.get(name)
        if (scope.providedValues.get(name) === value) services.delete(name)
      }
      scope.disposers.length = 0
      scope.disposed = true
      allScopes.delete(scope)
      scope.parent?.children.delete(scope)
      if (errors.length > 0) throw errors[0]
    })()
    return scope.disposePromise
  }

  function makeScope(parent = null) {
    const scope = {
      parent, children: new Set(), disposers: [], provided: new Set(), providedValues: new Map(),
      disposed: false, disposePromise: undefined,
    }
    allScopes.add(scope)
    parent?.children.add(scope)

    const subagents = {
      registerProvider(provider) {
        if (providers.has(provider.name)) {
          throw Object.assign(new Error('duplicate provider'), { code: 'DUPLICATE_PROVIDER' })
        }
        providers.set(provider.name, provider)
        const d = () => { if (providers.get(provider.name) === provider) providers.delete(provider.name) }
        scope.disposers.push(d)
        return d
      },
      getProvider(name) { return providers.get(name) },
      startActivation(spec) {
        const provider = providers.get(spec.provider)
        if (!provider) throw Object.assign(new Error('no provider'), { code: 'NO_PROVIDER' })
        for (const [flag, key] of [
          ['agentOptions', 'agentOptions'], ['outputSchema', 'outputSchema'], ['maxDepth', 'depthLimit'], ['outputSchema', 'outputSchema'],
        ]) {
          if (spec[key] !== undefined && provider.capabilities[flag] !== true) {
            return Promise.reject(Object.assign(new Error('unsupported'), { code: 'UNSUPPORTED_CAPABILITY' }))
          }
        }
        const nativePromise = provider.start({ ...spec, signal: spec.signal, cwd: spec.cwd ?? '/' })
        return Promise.resolve(nativePromise).then(run => {
          let disposed = false
          let disposal
          return {
            childId: run.id,
            result: run.result,
            dispose() {
              if (!disposal) {
                disposal = Promise.resolve().then(() => run.dispose()).then(() => { disposed = true })
              }
              return disposal
            },
            get disposed() { return disposed },
          }
        })
      },
    }

    const ctx = {
      subagents,
      subprocess: { spawn: (...args) => providerSpawn(...args) },
      logger: { warn() {}, info() {}, error() {} },
      effect(fn) {
        const d = fn()
        if (typeof d === 'function') scope.disposers.push(d)
        return d
      },
      provide(serviceName, value) {
        services.set(serviceName, value)
        scope.provided.add(serviceName)
        scope.providedValues.set(serviceName, value)
        return () => { if (services.get(serviceName) === value) services.delete(serviceName) }
      },
      get(serviceName) { return services.get(serviceName) },
      async plugin(mod, config) {
        const child = makeScope(scope)
        const childPlugin = typeof mod === 'function' ? { apply: mod } : mod
        await childPlugin.apply(child.ctx, config)
        return { dispose: () => disposeScope(child) }
      },
      _scope: scope,
    }
    scope.ctx = ctx
    return scope
  }

  const root = makeScope(null)
  function providerSpawn() {
    throw new Error('adapter composition must never call subprocess.spawn directly')
  }
  return { ctx: root.ctx, providers, services, makeScope }
}

function makeFakeNativePlugin(behavior = {}) {
  const calls = { mounts: 0, starts: 0, disposals: 0 }
  const plugin = {
    name: 'fake-native-codex',
    inject: ['subagents', 'subprocess'],
    apply(ctx, config) {
      calls.mounts += 1
      const instances = []
      ctx.subagents.registerProvider({
        name: config.providerName,
        capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
        inheritsParentContext: false,
        async start(request) {
          calls.starts += 1
          const id = `native-run-${calls.starts}`
          const done = deferred()
          const instance = { id, cwd: request.cwd, prompt: structuredClone(request.prompt), done, disposeCount: 0 }
          instances.push(instance)
          const runDispose = () => {
            instance.disposeCount += 1
            calls.disposals += 1
            if (behavior.hold && !instance.finished) {
              instance.finished = true
              done.resolve({ output: [], stopReason: 'aborted' })
            } else if (!behavior.hold && !instance.finished) {
              instance.finished = true
              done.resolve(behavior.result ?? { output: [{ type: 'text', text: `native-answer-${id}` }], stopReason: 'completed' })
            }
          }
          if (!behavior.hold) queueMicrotask(() => {
            if (instance.finished) return
            instance.finished = true
            done.resolve(behavior.result ?? { output: [{ type: 'text', text: `native-answer-${id}` }], stopReason: 'completed' })
          })
          return { id, result: done.promise, dispose: () => Promise.resolve().then(runDispose) }
        },
      })
      if (behavior.unloadError) {
        ctx.effect(() => () => { throw new Error('native unload failed SECRET_TOKEN') })
      }
      plugin.lastInstances = instances
    },
  }
  plugin.calls = calls
  return plugin
}

function makeAdapterOptions(overrides = {}) {
  const base = createContractFixtures()
  const binding = structuredClone(base.binding)
  binding.bindingId = 'binding-comp'
  const authorization = { bindingId: binding.bindingId, operation: 'agent.execute', decision: 'allow', revision: 'auth-1' }
  const state = { binding, authorization }
  const request = {
    ...structuredClone(base.request),
    agentId: overrides.id ?? 'codex-comp',
    model: null,
    scopeTicket: scopeTicketFromTrustedBinding({ binding, authorization }).value,
    workspaceBinding: { bindingId: binding.bindingId, revision: binding.revision, workspaceId: binding.workspace.id },
    parentSessionBinding: { ...binding.parentSession },
    locality: { execution: 'local', inference: 'remote' },
    deadlineMs: Date.now() + 30_000,
  }
  return {
    request,
    options: {
      id: overrides.id ?? 'codex-comp',
      parent: { id: binding.parentSession.id, session: { id: binding.parentSession.id } },
      resolveSnapshots: () => ({
        binding: state.binding,
        authorization: state.authorization,
        agentAuthorization: { strictAgent: overrides.id ?? 'codex-comp', state: 'supported', authorizationRevision: authorization.revision },
        modelAuthorization: { strictModel: null, state: 'supported', authorizationRevision: authorization.revision },
        localityPolicy: {
          execution: { location: 'local', state: 'supported' },
          inference: { location: 'remote', state: 'supported' },
          authorizationRevision: authorization.revision,
        },
      }),
      resolveWorkspace: () => overrides.workspacePath ?? '/trusted/workspace-a',
      ...overrides.adapterOverrides,
    },
  }
}

test('composition loads official-style native provider and neutral adapter, unloads both and remounts cleanly', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  const { request, options } = makeAdapterOptions()

  assert.equal(typeof env.ctx.plugin, 'function')

  // Mount through an intermediate fiber to observe service and provider withdrawal.
  const loaderScope = env.ctx
  const fiber = await loaderScope.plugin(adapterPlugin, {
    nativeModule,
    nativeConfig: { providerName: 'codex-official-a', permissionMode: 'never', model: 'fixture-static-model' },
    adapterOptions: options,
    serviceName: 'agentCodex',
  })
  assert.ok(fiber)

  const serviceProvider = env.ctx.get('agentCodex')
  assert.equal(validateAgentProvider(serviceProvider).ok, true)
  assert.equal(env.providers.has('codex-official-a'), true)
  assert.equal(env.ctx.subagents.getProvider('codex-official-a').inheritsParentContext, false)
  assert.equal(serviceProvider.id, 'codex-comp')

  const run = await serviceProvider.start(request)
  const result = await run.result
  assert.equal(result.status, 'completed')
  assert.equal(result.selectedModel, 'fixture-static-model')
  assert.equal(result.output[0].text, 'native-answer-native-run-1')
  assert.equal(nativeModule.calls.starts, 1)

  await fiber.dispose()
  assert.equal(env.ctx.get('agentCodex'), undefined)
  assert.equal(env.providers.has('codex-official-a'), false)
  const afterUnload = await serviceProvider.start(request).catch(error => error)
  assert.equal(afterUnload.agentError?.category, 'cancelled')
  assert.equal(nativeModule.calls.starts, 1)

  // Remount fresh and repeat baseline execution.
  const fiber2 = await env.ctx.plugin(adapterPlugin, {
    nativeModule,
    nativeConfig: { providerName: 'codex-official-a', permissionMode: 'never' },
    adapterOptions: options,
  })
  assert.equal(env.providers.has('codex-official-a'), true)
  const run2 = await env.ctx.get('agentCodex').start(request)
  assert.equal((await run2.result).status, 'completed')
  await fiber2.dispose()
  assert.equal(env.providers.has('codex-official-a'), false)
  assert.equal(env.ctx.get('agentCodex'), undefined)
})

test('unloading while a held native run is active cancels and joins its exact teardown with zero residual timers', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: true })
  const { request, options } = makeAdapterOptions()

  const holder = await env.ctx.plugin({
    async apply(childCtx) {
      await childCtx.plugin(adapterPlugin, {
        nativeModule,
        nativeConfig: { providerName: 'codex-held-native', permissionMode: 'never' },
        adapterOptions: options,
      })
    },
  }, {})
  assert.equal(env.providers.has('codex-held-native'), true)

  const provider = env.ctx.get('agentCodex')
  const runA = await provider.start(request)
  const runB = await provider.start({ ...request, requestId: 'request-held-b' })
  assert.equal(nativeModule.calls.starts, 2)
  assert.equal(nativeModule.lastInstances[0].disposeCount, 0)

  await holder.dispose()
  const [resA, resB] = await Promise.all([runA.result, runB.result])
  assert.equal(resA.status, 'cancelled')
  assert.equal(resB.status, 'cancelled')
  assert.equal(resA.cleanup, 'quiescent')
  assert.equal(resB.cleanup, 'quiescent')
  assert.deepEqual(resA.output, [])
  assert.equal(nativeModule.lastInstances[0].disposeCount, 1)
  assert.equal(nativeModule.lastInstances[1].disposeCount, 1)
  assert.equal(env.providers.has('codex-held-native'), false)
  assert.equal(env.ctx.get('agentCodex'), undefined)
})

test('createCodexComposition mounts native module through ctx.plugin and disposes adapter before native fiber', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  const { options } = makeAdapterOptions()
  const composition = await createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-comp-native', permissionMode: 'never' },
    adapterOptions: options,
  })
  await composition.mountCordis()
  assert.equal(env.providers.has('codex-comp-native'), true)
  assert.equal(env.ctx.subagents.getProvider('codex-comp-native') !== undefined, true)
  assert.equal(env.ctx.get('agentCodex'), composition.provider)
  await composition.dispose()
  assert.equal(env.providers.has('codex-comp-native'), false)
  assert.equal(env.ctx.get('agentCodex'), undefined)
  assert.equal(composition.disposed, true)
  await composition.dispose()
})

test('permission modes outside allowlist fail before native plugin mount or process side effects', async () => {
  for (const mode of ['approve-for-me', 'dangerously-bypass-approvals-and-sandbox']) {
    const env = createFakeCordisEnv()
    const nativeModule = makeFakeNativePlugin()
    const { options } = makeAdapterOptions()
    await assert.rejects(createCodexComposition({
      ctx: env.ctx,
      nativeModule,
      nativeConfig: { providerName: `codex-bad-${mode}`, permissionMode: mode },
      adapterOptions: options,
    }), /permission mode is not allowed/)
    assert.equal(nativeModule.calls.mounts, 0)
    assert.equal(env.providers.size, 0)
    assert.equal(env.ctx.get('agentCodex'), undefined)
  }
})

test('duplicate native provider mount is denied cleanly without removing existing registration', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  const { options, request } = makeAdapterOptions()
  const first = await createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-duplicate', permissionMode: 'never' },
    adapterOptions: options,
  })
  assert.equal(env.providers.has('codex-duplicate'), true)

  await assert.rejects(createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-duplicate', permissionMode: 'never' },
    adapterOptions: options,
  }))

  assert.equal(env.providers.has('codex-duplicate'), true)
  const run = await first.provider.start(request)
  assert.equal((await run.result).status, 'completed')
  await first.dispose()
  assert.equal(env.providers.has('codex-duplicate'), false)
})

test('independent load requires no sibling services and adapter never spawns processes or imports siblings', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  const { request, options } = makeAdapterOptions()
  for (const sibling of ['modelRouting', 'observability', 'context', 'memory', 'computeEngine']) {
    assert.equal(env.ctx.get(sibling), undefined)
  }
  const composition = await createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-solo', permissionMode: 'never' },
    adapterOptions: options,
  })
  const result = await (await composition.provider.start(request)).result
  assert.equal(result.status, 'completed')
  await composition.dispose()

  const source = readFileSync(new URL('../adapters/codex.js', import.meta.url), 'utf8')
  for (const forbidden of ['node:child_process', 'dsh-model-routing', 'dsh-observability', 'dsh-context', 'dsh-memory', 'compute-engine']) {
    assert.ok(!source.includes(forbidden), `forbidden source reference: ${forbidden}`)
  }
  assert.equal(/\bspawn\s*\(/.test(source), false)
})

test('createCodexAdapter works directly with an already-registered native provider without mounting or unmounting it', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  await env.ctx.plugin({ apply: async ctx => nativeModule.apply(ctx, { providerName: 'codex-pre-registered' }) })
  const { options, request } = makeAdapterOptions()
  const adapter = createCodexAdapter({
    ...options,
    subagents: env.ctx.subagents,
    subprocess: env.ctx.subprocess,
    nativeProviderName: 'codex-pre-registered',
    nativeAttestation: {
      provider: env.ctx.subagents.getProvider('codex-pre-registered'),
      permissionMode: 'never',
      model: null,
    },
  })
  const run = await adapter.provider.start(request)
  assert.equal((await run.result).status, 'completed')
  await adapter.dispose()
  assert.equal(env.providers.has('codex-pre-registered'), true, 'caller-owned native registration remains')
})


test('mounted model comes only from nativeConfig and conflicting adapter static model is rejected before mount', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  const { options, request } = makeAdapterOptions()
  await assert.rejects(createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-model-conflict', permissionMode: 'never', model: 'native-actual' },
    adapterOptions: { ...options, staticModel: 'adapter-forged' },
  }), /static model conflicts/)
  assert.equal(nativeModule.calls.mounts, 0)
  assert.equal(env.providers.size, 0)

  const composition = await createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-model-actual', permissionMode: 'never', model: 'native-actual' },
    adapterOptions: options,
  })
  const run = await composition.provider.start(request)
  assert.equal((await run.result).selectedModel, 'native-actual')
  await composition.dispose()
})

test('mountNative false requires attestation bound to the actual pre-registered provider', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ hold: false })
  await env.ctx.plugin({ apply: async ctx => nativeModule.apply(ctx, { providerName: 'codex-unmounted-proof' }) })
  const { options, request } = makeAdapterOptions()
  await assert.rejects(createCodexComposition({
    ctx: env.ctx,
    mountNative: false,
    nativeConfig: { providerName: 'codex-unmounted-proof', permissionMode: 'never' },
    adapterOptions: options,
  }), /trusted native registration/)

  const composition = await createCodexComposition({
    ctx: env.ctx,
    mountNative: false,
    nativeConfig: { providerName: 'codex-unmounted-proof', permissionMode: 'never' },
    adapterOptions: {
      ...options,
      nativeAttestation: {
        provider: env.ctx.subagents.getProvider('codex-unmounted-proof'),
        permissionMode: 'never',
        model: null,
      },
    },
  })
  assert.equal((await (await composition.provider.start(request)).result).status, 'completed')
  await composition.dispose()
  assert.equal(env.providers.has('codex-unmounted-proof'), true)
})

test('composition dispose attempts adapter and native teardown, removes service and returns one fixed cleanup error', async () => {
  const env = createFakeCordisEnv()
  const nativeModule = makeFakeNativePlugin({ unloadError: true })
  const { options } = makeAdapterOptions()
  const composition = await createCodexComposition({
    ctx: env.ctx,
    nativeModule,
    nativeConfig: { providerName: 'codex-both-dispose-fail', permissionMode: 'never' },
    adapterOptions: options,
  })
  await composition.mountCordis()
  let adapterDisposeCalls = 0
  composition.adapter.dispose = async () => {
    adapterDisposeCalls += 1
    throw new Error('adapter dispose failed SECRET_TOKEN')
  }
  const first = await captureCompositionError(composition.dispose())
  const second = await captureCompositionError(composition.dispose())
  assert.equal(first, second)
  assert.equal(first.name, 'CodexAgentAdapterError')
  assert.equal(first.agentError.category, 'cleanup')
  assert.equal(first.agentError.operation, 'dispose')
  assert.ok(!JSON.stringify(first).includes('SECRET_TOKEN'))
  assert.equal(adapterDisposeCalls, 1)
  assert.equal(env.providers.has('codex-both-dispose-fail'), false)
  assert.equal(env.ctx.get('agentCodex'), undefined)
  assert.equal(composition.disposed, true)
})

async function captureCompositionError(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  assert.fail('expected composition disposal rejection')
}
