import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply, createAgentProviderComposition } from '../index.js'
import { CODEX_ADAPTER_LIMITATIONS } from '../adapters/codex.js'
import { validateAgentCapabilities } from '../contracts/index.js'

const KIMI_LIMITATIONS = [
  'Generic ACP accepts text prompts and returns final text only.',
  'Explicit model, resume, structured events, usage and cost are unsupported.',
  'The selected model is null for a native default unless staticModel is configured.',
]
const HOST_LIMITATIONS = ['host-owned-execution', 'neutral-service-unsupported']
const OPERATIONS = {
  submit: 'supported',
  finalResult: 'supported',
  structuredEvents: 'unsupported',
  explicitModel: 'unsupported',
  resume: 'unsupported',
  usage: 'unsupported',
  cost: 'unsupported',
  cancel: 'supported',
  dispose: 'supported',
}

function deferred() {
  let resolve
  const promise = new Promise(res => { resolve = res })
  return { promise, resolve }
}

function createFakeCordis({ failProvide, failProviderLookup = false } = {}) {
  const services = new Map()
  const providers = new Map()
  const scopes = new Set()
  let activations = 0

  async function disposeScope(scope) {
    if (scope.disposePromise) return scope.disposePromise
    scope.disposePromise = (async () => {
      for (const child of [...scope.children]) await disposeScope(child)
      const errors = []
      for (const dispose of [...scope.disposers].reverse()) {
        try { await dispose() } catch (error) { errors.push(error) }
      }
      scope.disposers.length = 0
      scope.parent?.children.delete(scope)
      scopes.delete(scope)
      if (errors.length > 0) throw errors[0]
    })()
    return scope.disposePromise
  }

  function makeScope(parent = null) {
    const scope = { parent, children: new Set(), disposers: [], disposePromise: null }
    parent?.children.add(scope)
    scopes.add(scope)
    const ctx = {
      subagents: {
        registerProvider(provider) {
          if (providers.has(provider.name)) throw new Error('duplicate provider')
          providers.set(provider.name, provider)
          scope.disposers.push(() => {
            if (providers.get(provider.name) === provider) providers.delete(provider.name)
          })
        },
        getProvider() {
          if (failProviderLookup) throw new Error('neutral native attestation must not be read')
          return null
        },
        async startActivation() {
          activations += 1
          throw new Error('Host composition must not use neutral activation')
        },
      },
      effect(register) {
        const dispose = register()
        if (typeof dispose === 'function') scope.disposers.push(dispose)
      },
      provide(id, value) {
        if (failProvide === id) throw new Error(`fixture provide failure: ${id}`)
        services.set(id, value)
        return () => {
          if (services.get(id) === value) services.delete(id)
        }
      },
      get(id) { return services.get(id) },
      async plugin(module, config) {
        const child = makeScope(scope)
        try {
          const plugin = typeof module === 'function' ? { apply: module } : module
          await plugin.apply(child.ctx, config)
          return { dispose: () => disposeScope(child) }
        } catch (error) {
          await disposeScope(child).catch(() => {})
          throw error
        }
      },
    }
    scope.ctx = ctx
    return scope
  }

  makeScope()
  const root = [...scopes][0]
  return {
    ctx: root.ctx,
    services,
    providers,
    scopes,
    get activations() { return activations },
  }
}

function fakeNativeModule(label, { onUnload, failMount = false } = {}) {
  const calls = { mounts: 0, unmounts: 0, starts: 0, configs: [] }
  return {
    calls,
    apply(ctx, config) {
      calls.mounts += 1
      calls.configs.push(config)
      if (failMount) throw new Error(`fixture ${label} mount failure`)
      ctx.effect(() => async () => {
        calls.unmounts += 1
        await onUnload?.()
      })
      ctx.subagents.registerProvider({
        name: config.providerName,
        start() {
          calls.starts += 1
          throw new Error('native provider must be started only by a Host tool')
        },
      })
    },
  }
}

function isolatedHomes(owner = 'fixture-owner') {
  return {
    env: {
      HOME: '/fixtures/host/home',
      KIMI_CODE_HOME: '/fixtures/host/kimi',
      FIXTURE_SYNTHETIC_KEY: 'synthetic-only',
    },
    homeAuthorization: {
      decision: 'allow',
      owner,
      HOME: '/fixtures/host/home',
      KIMI_CODE_HOME: '/fixtures/host/kimi',
    },
  }
}

function hostConfig() {
  return {
    agents: {
      'codex-host': {
        enabled: true,
        adapter: 'codex',
        execution: 'host',
        nativeConfig: { permissionMode: 'never' },
        adapterOptions: { inferenceLocation: 'remote' },
      },
      'kimi-host': {
        enabled: true,
        adapter: 'kimi-acp',
        execution: 'host',
        adapterOptions: { ...isolatedHomes(), inferenceLocation: 'remote' },
      },
    },
  }
}

function hostModules() {
  return {
    codex: fakeNativeModule('codex'),
    'kimi-acp': fakeNativeModule('kimi'),
  }
}

function unsupportedError(operation) {
  return {
    category: 'unsupported',
    operation,
    retryable: false,
    details: [{ field: 'execution', reason: 'unsupported' }],
  }
}

test('disabled Host entries perform no module, trusted-resolver, activation or static-home work', async () => {
  const env = createFakeCordis()
  const config = {
    agents: {
      codex: { enabled: false, adapter: 'codex', execution: 'host' },
      kimi: {
        enabled: false,
        adapter: 'kimi-acp',
        execution: 'host',
        adapterOptions: {
          staticModel: 'fixture/never-read',
          env: { HOME: '/missing', KIMI_CODE_HOME: '/missing-kimi' },
          homeAuthorization: { decision: 'deny' },
        },
      },
      legacy: { enabled: false, adapter: 'codex' },
    },
  }
  const nativeModules = {
    get codex() { throw new Error('disabled Codex import must not resolve') },
    get 'kimi-acp'() { throw new Error('disabled Kimi import must not resolve') },
  }
  const trusted = new Proxy({}, {
    get() { throw new Error('disabled trusted options must not resolve') },
  })
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config, nativeModules, trusted })
  const descriptors = composition.agentProviders.list()
  assert.deepEqual(descriptors.map(entry => [entry.id, entry.executionMode, entry.execution, entry.staticModel]), [
    ['codex', 'host', 'disabled', null],
    ['kimi', 'host', 'disabled', null],
    ['legacy', 'neutral', 'disabled', null],
  ])
  assert.equal(env.providers.size, 0)
  assert.equal(env.activations, 0)
  await composition.dispose()
})

test('Host discovery mounts only native providers and preserves exact one-shot capabilities', async () => {
  const env = createFakeCordis({ failProviderLookup: true })
  const modules = hostModules()
  const trusted = new Proxy({}, {
    get() { throw new Error('Host mode must not read trusted neutral resolvers') },
    getOwnPropertyDescriptor() { throw new Error('Host mode must not inspect trusted neutral resolvers') },
  })
  const composition = await createAgentProviderComposition({
    ctx: env.ctx, config: hostConfig(), nativeModules: modules, trusted,
  })
  assert.equal(env.providers.size, 2)
  assert.deepEqual(composition.agentProviders.list().map(entry => [
    entry.id, entry.executionMode, entry.execution, entry.fallback, entry.staticModel,
  ]), [
    ['codex-host', 'host', 'requires-adapter-authorization', 'none', null],
    ['kimi-host', 'host', 'requires-adapter-authorization', 'none', null],
  ])
  for (const id of ['codex-host', 'kimi-host']) {
    const discovered = await composition.agentProviders.discover(id)
    const capabilities = discovered.capabilities
    assert.equal(validateAgentCapabilities(capabilities).ok, true)
    assert.deepEqual(capabilities.operations, OPERATIONS)
    assert.deepEqual(capabilities.content, { text: true, image: false, resource: false })
    assert.equal(capabilities.executionLocation, 'local')
    assert.equal(capabilities.inferenceLocation, 'remote')
    assert.deepEqual(capabilities.eventKinds, [])
    assert.equal(discovered.executionMode, 'host')
  }
  const codex = await composition.agentProviders.discover('codex-host')
  const kimi = await composition.agentProviders.discover('kimi-host')
  assert.deepEqual(codex.capabilities.limitations, [...CODEX_ADAPTER_LIMITATIONS, ...HOST_LIMITATIONS])
  assert.deepEqual(kimi.capabilities.limitations, [...KIMI_LIMITATIONS, ...HOST_LIMITATIONS])
  assert.equal(modules.codex.calls.configs[0].permissionMode, 'never')
  assert.equal(modules['kimi-acp'].calls.configs[0].permission, 'reject')
  assert.deepEqual(modules['kimi-acp'].calls.configs[0].args, ['acp'])
  assert.deepEqual(modules['kimi-acp'].calls.configs[0].env, isolatedHomes().env)
  assert.equal(env.activations, 0)
  await composition.dispose()
})

test('Host static models and Kimi owner-bound home authorization match accepted checks', async t => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'dsh-agent-host-models-'))
  t.after(() => rmSync(temporaryRoot, { recursive: true, force: true }))
  const HOME = join(temporaryRoot, 'home')
  const KIMI_CODE_HOME = join(temporaryRoot, 'kimi')
  mkdirSync(HOME)
  mkdirSync(KIMI_CODE_HOME)
  writeFileSync(join(KIMI_CODE_HOME, 'config.toml'), 'default_model = "fixture/kimi-static"\n')

  const env = createFakeCordis()
  const modules = hostModules()
  const config = hostConfig()
  config.agents['codex-host'].nativeConfig.model = 'fixture/codex-static'
  const kimiOptions = config.agents['kimi-host'].adapterOptions
  kimiOptions.staticModel = 'fixture/kimi-static'
  kimiOptions.env = { ...kimiOptions.env, HOME, KIMI_CODE_HOME }
  kimiOptions.homeAuthorization = { ...kimiOptions.homeAuthorization, HOME, KIMI_CODE_HOME }
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config, nativeModules: modules })
  assert.deepEqual(composition.agentProviders.list().map(entry => entry.staticModel), [
    'fixture/codex-static', 'fixture/kimi-static',
  ])
  assert.deepEqual((await composition.agentProviders.discover('codex-host')).staticModel, 'fixture/codex-static')
  assert.deepEqual((await composition.agentProviders.discover('kimi-host')).staticModel, 'fixture/kimi-static')
  assert.equal(modules.codex.calls.configs[0].model, 'fixture/codex-static')
  assert.deepEqual(modules['kimi-acp'].calls.configs[0].env, {
    ...kimiOptions.env,
    HOME,
    KIMI_CODE_HOME,
  })
  await composition.dispose()
})

test('invalid Host homes, static model drift and Codex model conflicts fail before native mount', async t => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'dsh-agent-host-invalid-'))
  t.after(() => rmSync(temporaryRoot, { recursive: true, force: true }))
  mkdirSync(join(temporaryRoot, 'kimi'))
  writeFileSync(join(temporaryRoot, 'kimi', 'config.toml'), 'default_model = "fixture/actual"\n')

  const invalidKimiOptions = [
    {},
    { ...isolatedHomes(), env: { HOME: 'relative', KIMI_CODE_HOME: '/fixtures/host/kimi' } },
    { ...isolatedHomes(), env: { HOME: '/fixtures/host/shared', KIMI_CODE_HOME: '/fixtures/host/shared' } },
    { ...isolatedHomes(), homeAuthorization: { ...isolatedHomes().homeAuthorization, decision: 'deny' } },
    { ...isolatedHomes(), homeAuthorization: { ...isolatedHomes().homeAuthorization, owner: '' } },
    { ...isolatedHomes(), homeAuthorization: { ...isolatedHomes().homeAuthorization, HOME: '/other' } },
    {
      ...isolatedHomes(),
      staticModel: 'fixture/missing',
      env: { HOME: join(temporaryRoot, 'home'), KIMI_CODE_HOME: join(temporaryRoot, 'absent') },
      homeAuthorization: {
        ...isolatedHomes().homeAuthorization,
        HOME: join(temporaryRoot, 'home'),
        KIMI_CODE_HOME: join(temporaryRoot, 'absent'),
      },
    },
    {
      ...isolatedHomes(),
      staticModel: 'fixture/claimed',
      env: { HOME: join(temporaryRoot, 'home'), KIMI_CODE_HOME: join(temporaryRoot, 'kimi') },
      homeAuthorization: {
        ...isolatedHomes().homeAuthorization,
        HOME: join(temporaryRoot, 'home'),
        KIMI_CODE_HOME: join(temporaryRoot, 'kimi'),
      },
    },
  ]
  for (const adapterOptions of invalidKimiOptions) {
    const env = createFakeCordis()
    const kimi = fakeNativeModule('kimi')
    await assert.rejects(createAgentProviderComposition({
      ctx: env.ctx,
      config: { agents: { kimi: { enabled: true, adapter: 'kimi-acp', execution: 'host', adapterOptions } } },
      nativeModules: { 'kimi-acp': kimi },
    }))
    assert.equal(kimi.calls.mounts, 0)
    assert.equal(env.providers.size, 0)
    assert.equal(env.services.size, 0)
  }

  const env = createFakeCordis()
  const codex = fakeNativeModule('codex')
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config: {
      agents: {
        codex: {
          enabled: true,
          adapter: 'codex',
          execution: 'host',
          nativeConfig: { model: 'fixture/actual', permissionMode: 'never' },
          adapterOptions: { staticModel: 'fixture/conflict' },
        },
      },
    },
    nativeModules: { codex },
  }), /staticModel conflicts/)
  assert.equal(codex.calls.mounts, 0)
  assert.equal(env.providers.size, 0)
})

test('Host execution service calls are unsupported before validation and invoke no run or provider', async () => {
  const env = createFakeCordis()
  const modules = hostModules()
  const config = hostConfig()
  config.agents.disabled = { enabled: false, adapter: 'codex', execution: 'host' }
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config, nativeModules: modules })
  for (const id of ['codex-host', 'kimi-host']) {
    await assert.rejects(composition.agentExecution.start(id, null), error => {
      assert.equal(error.name, 'AgentProviderServiceError')
      assert.equal(error.code, 'unsupported')
      assert.deepEqual(error.agentError, unsupportedError('start'))
      return true
    })
  }
  let controls = 0
  const run = {
    async cancel() { controls += 1 },
    async dispose() { controls += 1 },
  }
  for (const [id, action, operation] of [
    ['codex-host', 'cancel', 'cancel'],
    ['kimi-host', 'dispose', 'dispose'],
    ['kimi-host', 'unknown', 'dispose'],
  ]) {
    assert.deepEqual(await composition.agentExecution.control(id, { action, run, runId: 'forged' }), {
      ok: false,
      error: unsupportedError(operation),
      fallback: 'none',
    })
  }
  await assert.rejects(composition.agentExecution.start('unknown', {}),
    error => error.agentError.category === 'agent-unauthorized')
  await assert.rejects(composition.agentExecution.start('disabled', {}),
    error => error.agentError.category === 'denied')
  await assert.rejects(composition.agentProviders.discover('disabled'),
    error => error.agentError.category === 'denied')
  assert.equal(controls, 0)
  assert.equal(env.activations, 0)
  assert.equal(modules.codex.calls.starts, 0)
  assert.equal(modules['kimi-acp'].calls.starts, 0)
  await composition.dispose()
})

test('invalid execution and unsafe native modes fail before official provider loading', async () => {
  for (const [execution, mountNative] of [['HOST', undefined], [null, undefined], [1, undefined], ['host', false]]) {
    const env = createFakeCordis()
    let imports = 0
    const nativeModules = {
      get codex() { imports += 1; return fakeNativeModule('codex') },
    }
    await assert.rejects(createAgentProviderComposition({
      ctx: env.ctx,
      config: {
        agents: {
          codex: { enabled: true, adapter: 'codex', execution, mountNative },
        },
      },
      nativeModules,
    }))
    assert.equal(imports, 0)
    assert.equal(env.providers.size, 0)
    assert.equal(env.services.size, 0)
  }

  for (const [adapter, options] of [
    ['codex', { nativeConfig: { permissionMode: 'allow' } }],
    ['kimi-acp', { adapterOptions: { ...isolatedHomes(), permission: 'allow' } }],
  ]) {
    const env = createFakeCordis()
    let imports = 0
    const nativeModules = new Proxy({}, {
      get() { imports += 1; return fakeNativeModule(adapter) },
    })
    await assert.rejects(createAgentProviderComposition({
      ctx: env.ctx,
      config: { agents: { agent: { enabled: true, adapter, execution: 'host', ...options } } },
      nativeModules,
    }))
    assert.equal(imports, 0)
    assert.equal(env.providers.size, 0)
  }
})

test('ordinary apply resolves enabled Host entries without composition options', async t => {
  const mounted = []
  const globalKey = '__dshAgentHostCompositionFixture__'
  globalThis[globalKey] = mounted
  const source = `export function apply(ctx, config) {
    globalThis[${JSON.stringify(globalKey)}].push(config)
    ctx.subagents.registerProvider({ name: config.providerName })
  }`
  const url = `data:text/javascript,${encodeURIComponent(source)}`
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (['@deepseek-ai/dsh-subagent-codex', '@deepseek-ai/dsh-subagent-acp'].includes(specifier)) {
        return { url, shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => {
    hooks.deregister()
    delete globalThis[globalKey]
  })
  const env = createFakeCordis()
  const composition = await apply(env.ctx, hostConfig())
  assert.equal(mounted.length, 2)
  assert.equal(env.providers.size, 2)
  assert.deepEqual(composition.agentProviders.list().map(entry => entry.executionMode), ['host', 'host'])
  await composition.dispose()
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
})

test('a missing later official package rolls back an earlier Host mount and services', async t => {
  const mounted = []
  const globalKey = '__dshAgentHostMissingFixture__'
  globalThis[globalKey] = mounted
  const source = `export function apply(ctx, config) {
    globalThis[${JSON.stringify(globalKey)}].push(config)
    ctx.subagents.registerProvider({ name: config.providerName })
  }`
  const url = `data:text/javascript,${encodeURIComponent(source)}`
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@deepseek-ai/dsh-subagent-codex') return { url, shortCircuit: true }
      if (specifier === '@deepseek-ai/dsh-subagent-acp') throw new Error('fixture missing package')
      return nextResolve(specifier, context)
    },
  })
  t.after(() => {
    hooks.deregister()
    delete globalThis[globalKey]
  })
  const env = createFakeCordis()
  await assert.rejects(apply(env.ctx, hostConfig()),
    /agent-provider: official kimi-acp native module is unavailable/)
  assert.equal(mounted.length, 1)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('a later Host startup failure rolls back earlier native mounts without services', async () => {
  const env = createFakeCordis()
  const modules = hostModules()
  modules['kimi-acp'] = fakeNativeModule('kimi', { failMount: true })
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx, config: hostConfig(), nativeModules: modules,
  }), /fixture kimi mount failure/)
  assert.equal(modules.codex.calls.mounts, 1)
  assert.equal(modules.codex.calls.unmounts, 1)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('service registration rollback awaits native fiber teardown and is idempotent', async () => {
  const gate = deferred()
  let teardownFinished = false
  const env = createFakeCordis({ failProvide: 'agentExecution' })
  const modules = hostModules()
  modules.codex = fakeNativeModule('codex', {
    async onUnload() {
      await gate.promise
      teardownFinished = true
    },
  })
  const pending = createAgentProviderComposition({
    ctx: env.ctx, config: hostConfig(), nativeModules: modules,
  })
  let settled = false
  void pending.finally(() => { settled = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(settled, false)
  assert.equal(modules.codex.calls.unmounts, 1)
  gate.resolve()
  await assert.rejects(pending, /fixture provide failure: agentExecution/)
  assert.equal(teardownFinished, true)
  assert.equal(modules.codex.calls.unmounts, 1)
  assert.equal(modules['kimi-acp'].calls.unmounts, 1)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('Host disposal awaits native teardown once and repeated disposal returns the same promise', async () => {
  const gate = deferred()
  const env = createFakeCordis()
  const codex = fakeNativeModule('codex', { onUnload: () => gate.promise })
  const config = { agents: { 'codex-host': hostConfig().agents['codex-host'] } }
  const composition = await createAgentProviderComposition({
    ctx: env.ctx, config, nativeModules: { codex },
  })
  const first = composition.dispose()
  const second = composition.dispose()
  assert.equal(first, second)
  let settled = false
  void first.finally(() => { settled = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(codex.calls.unmounts, 1)
  assert.equal(settled, false)
  gate.resolve()
  await first
  assert.equal(settled, true)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(composition.disposed, true)
  await composition.dispose()
  assert.equal(codex.calls.unmounts, 1)
})
