import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PROMPT_HANDOFF_GUIDANCE,
  PROMPT_HANDOFF_SECTION_NAME,
  apply,
  createAgentProviderComposition,
} from '../index.js'
import { CODEX_ADAPTER_LIMITATIONS } from '../adapters/host.js'
import { createContractFixtures, validateAgentCapabilities } from '../contracts/index.js'

const KIMI_LIMITATIONS = [
  'Generic ACP accepts text prompts and returns final text only.',
  'Explicit model, resume, structured events, usage and cost are unsupported.',
  'The selected model is null for a native default unless staticModel is configured.',
]
const HOST_LIMITATIONS = ['host-owned-execution']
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
  const promptSections = new Map()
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
        getProvider(id) {
          if (failProviderLookup) throw new Error('native provider lookup must not be read')
          return providers.get(id) ?? null
        },
        async startActivation() {
          activations += 1
          throw new Error('Host composition must not use direct activation')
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
      systemPrompt: {
        section(definition) {
          const list = promptSections.get(definition.name) ?? []
          list.push(definition)
          promptSections.set(definition.name, list)
          return () => {
            const index = list.indexOf(definition)
            if (index === -1) return
            list.splice(index, 1)
            if (list.length === 0) promptSections.delete(definition.name)
          }
        },
      },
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
    promptSections,
    scopes,
    dispose: () => disposeScope(root),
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
        nativeConfig: { permissionMode: 'never' },
        adapterOptions: { inferenceLocation: 'remote' },
      },
      'kimi-host': {
        enabled: true,
        adapter: 'kimi-code',
        adapterOptions: { ...isolatedHomes(), inferenceLocation: 'remote' },
      },
    },
  }
}

function hostModules() {
  return {
    codex: fakeNativeModule('codex'),
    'kimi-code': fakeNativeModule('kimi'),
  }
}

test('disabled Host entries perform no module, activation or static-home work', async () => {
  const env = createFakeCordis()
  const config = {
    agents: {
      codex: { enabled: false, adapter: 'codex' },
      kimi: {
        enabled: false,
        adapter: 'kimi-code',
        adapterOptions: {
          staticModel: 'fixture/never-read',
          env: { HOME: '/missing', KIMI_CODE_HOME: '/missing-kimi' },
          homeAuthorization: { decision: 'deny' },
        },
      },
      defaultHost: { enabled: false, adapter: 'codex' },
    },
  }
  const nativeModules = {
    get codex() { throw new Error('disabled Codex import must not resolve') },
    get 'kimi-code'() { throw new Error('disabled Kimi import must not resolve') },
  }
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config, nativeModules })
  const descriptors = composition.agentProviders.list()
  assert.deepEqual(descriptors.map(entry => [entry.id, entry.executionMode, entry.execution, entry.staticModel]), [
    ['codex', 'host', 'disabled', null],
    ['kimi', 'host', 'disabled', null],
    ['defaultHost', 'host', 'disabled', null],
  ])
  assert.equal(env.providers.size, 0)
  assert.equal(env.activations, 0)
  await composition.dispose()
})

test('Host discovery mounts only native providers and preserves exact one-shot capabilities', async () => {
  const env = createFakeCordis({ failProviderLookup: true })
  const modules = hostModules()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx, config: hostConfig(), nativeModules: modules,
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
    assert.deepEqual(capabilities.operations, {
      ...OPERATIONS,
      explicitModel: id === 'codex-host' ? 'supported' : 'unsupported',
    })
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
  assert.equal(modules['kimi-code'].calls.configs[0].permission, 'reject')
  assert.deepEqual(modules['kimi-code'].calls.configs[0].args, ['acp'])
  assert.deepEqual(modules['kimi-code'].calls.configs[0].env, isolatedHomes().env)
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
  assert.deepEqual(modules['kimi-code'].calls.configs[0].env, {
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
      config: { agents: { kimi: { enabled: true, adapter: 'kimi-code', adapterOptions } } },
      nativeModules: { 'kimi-code': kimi },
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

test('Host composition exposes discovery only and denies unknown or disabled discovery', async () => {
  const env = createFakeCordis()
  const modules = hostModules()
  const config = hostConfig()
  config.agents.disabled = { enabled: false, adapter: 'codex' }
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config, nativeModules: modules })
  assert.equal(composition.agentExecution, undefined)
  assert.equal(env.services.has('agentExecution'), false)
  await assert.rejects(composition.agentProviders.discover('unknown'),
    error => error.agentError.category === 'agent-unauthorized')
  await assert.rejects(composition.agentProviders.discover('disabled'),
    error => error.agentError.category === 'denied')
  assert.equal(env.activations, 0)
  assert.equal(modules.codex.calls.starts, 0)
  assert.equal(modules['kimi-code'].calls.starts, 0)
  await composition.dispose()
})

test('legacy execution fields and unsafe native modes fail before native provider loading', async () => {
  for (const extra of [{ execution: 'host' }, { execution: 'neutral' }, { mountNative: false }, { mountNative: true }]) {
    const env = createFakeCordis()
    let imports = 0
    const nativeModules = {
      get codex() { imports += 1; return fakeNativeModule('codex') },
    }
    await assert.rejects(createAgentProviderComposition({
      ctx: env.ctx,
      config: {
        agents: {
          codex: { enabled: true, adapter: 'codex', ...extra },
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
    ['kimi-code', { adapterOptions: { ...isolatedHomes(), permission: 'allow' } }],
  ]) {
    const env = createFakeCordis()
    let imports = 0
    const nativeModules = new Proxy({}, {
      get() { imports += 1; return fakeNativeModule(adapter) },
    })
    await assert.rejects(createAgentProviderComposition({
      ctx: env.ctx,
      config: { agents: { agent: { enabled: true, adapter, ...options } } },
      nativeModules,
    }))
    assert.equal(imports, 0)
    assert.equal(env.providers.size, 0)
  }
})

test('ordinary apply resolves enabled Host entries without returning a composition', async t => {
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
      if (['./adapters/codex/index.js', './adapters/kimi-code/index.js'].includes(specifier)) {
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
  const result = await apply(env.ctx, hostConfig())
  assert.equal(result, undefined)
  assert.equal(mounted.length, 2)
  assert.equal(env.providers.size, 2)
  assert.deepEqual(env.ctx.get('agentProviders').list().map(entry => entry.executionMode), ['host', 'host'])
  await env.dispose()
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
      if (specifier === './adapters/codex/index.js') return { url, shortCircuit: true }
      if (specifier === './adapters/kimi-code/index.js') throw new Error('fixture missing package')
      return nextResolve(specifier, context)
    },
  })
  t.after(() => {
    hooks.deregister()
    delete globalThis[globalKey]
  })
  const env = createFakeCordis()
  await assert.rejects(apply(env.ctx, hostConfig()),
    /agent-provider: local kimi-code native module is unavailable/)
  assert.equal(mounted.length, 1)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('a later Host startup failure rolls back earlier native mounts without services', async () => {
  const env = createFakeCordis()
  const modules = hostModules()
  modules['kimi-code'] = fakeNativeModule('kimi', { failMount: true })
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
  const env = createFakeCordis({ failProvide: 'agentProviders' })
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
  await assert.rejects(pending, /fixture provide failure: agentProviders/)
  assert.equal(teardownFinished, true)
  assert.equal(modules.codex.calls.unmounts, 1)
  assert.equal(modules['kimi-code'].calls.unmounts, 1)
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

test('prompt handoff guidance registers once with required fields and disposes cleanly', async () => {
  const env = createFakeCordis()
  const config = hostConfig()
  config.agents['kimi-host'].enabled = false
  const composition = await createAgentProviderComposition({
    ctx: env.ctx, config, nativeModules: hostModules(),
  })
  assert.equal(env.promptSections.size, 1)
  const sections = env.promptSections.get(PROMPT_HANDOFF_SECTION_NAME)
  assert.equal(sections.length, 1)
  const section = sections[0]
  assert.equal(section.interpolate, false)
  assert.equal(Number.isFinite(section.order), true)
  assert.equal(section.text, PROMPT_HANDOFF_GUIDANCE)

  const headings = ['work_id', 'role', 'objective', 'allowed_files', 'relevant_references', 'current_state',
    'verified_evidence', 'constraints', 'acceptance', 'next_action', 'output_contract']
  let lastIndex = -1
  for (const heading of headings) {
    const index = section.text.indexOf(heading)
    assert.ok(index > lastIndex, `${heading} must appear in required order`)
    lastIndex = index
  }
  for (const fragment of [
    'subagent_codex', 'subagent_kimi', 'prompt', 'verbatim',
    'only task-needed values', 'ordinary prompts',
    'descriptionPrefix', 'tool description', 'cwd',
    'project trees', 'full parent history',
  ]) {
    assert.ok(section.text.includes(fragment), `guidance must mention ${fragment}`)
  }

  await composition.dispose()
  await composition.dispose()
  await env.dispose()
  assert.equal(env.promptSections.size, 0)
  assert.equal(env.providers.size, 0)
})

test('prompt handoff guidance is absent when all agents are disabled or unconfigured', async () => {
  for (const config of [{}, { agents: {} }, {
    agents: {
      codex: { enabled: false, adapter: 'codex' },
      kimi: { enabled: false, adapter: 'kimi-code' },
    },
  }]) {
    const env = createFakeCordis()
    const composition = await createAgentProviderComposition({ ctx: env.ctx, config, nativeModules: {} })
    assert.equal(env.promptSections.size, 0)
    await composition.dispose()
    await env.dispose()
    assert.equal(env.promptSections.size, 0)
  }
})

test('apply unloads the prompt handoff section through plugin scope disposal without duplicates', async t => {
  const globalKey = '__dshAgentHandoffPromptFixture__'
  globalThis[globalKey] = []
  const source = `export function apply(ctx, config) {
    globalThis[${JSON.stringify(globalKey)}].push(config)
    ctx.subagents.registerProvider({ name: config.providerName })
  }`
  const url = `data:text/javascript,${encodeURIComponent(source)}`
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (['./adapters/codex/index.js', './adapters/kimi-code/index.js'].includes(specifier)) {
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
  await apply(env.ctx, hostConfig())
  assert.equal(env.promptSections.get(PROMPT_HANDOFF_SECTION_NAME)?.length, 1)
  await env.dispose()
  assert.equal(env.promptSections.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
})

function continuationFixture() {
  const value = createContractFixtures()
  value.request.agentId = 'kimi-host'
  value.request.model = null
  value.request.deadlineMs = Date.now() + 10_000
  value.agentAuthorization.strictAgent = 'kimi-host'
  value.modelAuthorization.strictModel = null
  return value
}

function continuationSnapshots(value) {
  return {
    binding: value.binding,
    authorization: value.authorization,
    agentAuthorization: value.agentAuthorization,
    modelAuthorization: value.modelAuthorization,
    localityPolicy: value.localityPolicy,
  }
}

function continuationNativeModule() {
  const calls = { configs: [], starts: [], disposals: 0 }
  return {
    calls,
    apply(ctx, config) {
      calls.configs.push(config)
      ctx.subagents.registerProvider({
        name: config.providerName,
        async start(request) {
          calls.starts.push(request)
          const handle = {
            id: `native-${calls.starts.length}`,
            externalSessionId: request.resumeSessionId ?? 'fixture-acp-session',
            result: Promise.resolve({
              output: [{ type: 'text', text: `continuation:${request.prompt[0].text}` }],
              stopReason: 'completed',
            }),
            async dispose() { calls.disposals += 1 },
          }
          return handle
        },
      })
    },
  }
}

function continuationConfig() {
  return {
    agents: {
      'kimi-host': {
        enabled: true,
        adapter: 'kimi-code',
        adapterOptions: {
          ...isolatedHomes('owner-1'),
          inferenceLocation: 'remote',
          continuation: true,
        },
      },
    },
  }
}

test('trusted Kimi continuation is a separate service with honest Host capabilities', async () => {
  const env = createFakeCordis()
  const native = continuationNativeModule()
  const value = continuationFixture()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: continuationConfig(),
    nativeModules: { 'kimi-code': native },
    trusted: {
      'kimi-host': {
        resolveExecution: () => continuationSnapshots(value),
        resolveWorkspace: () => '/fixtures/host/workspace',
        resolveParent: () => ({ id: value.request.parentSessionBinding.id }),
      },
    },
  })
  assert.equal((await composition.agentProviders.discover('kimi-host')).capabilities.operations.resume,
    'unsupported')
  assert.equal((await composition.agentContinuation.discover('kimi-host')).operations.resume, 'supported')
  assert.equal(env.ctx.get('agentContinuation'), composition.agentContinuation)

  const first = await composition.agentContinuation.start('kimi-host', value.request)
  const firstResult = await first.result
  assert.equal(firstResult.status, 'completed')
  const request = structuredClone(value.request)
  request.requestId = 'request-resumed'
  request.task = [{ type: 'text', text: 'resumed' }]
  const second = await composition.agentContinuation.resume('kimi-host', {
    run: first,
    request,
    externalSession: firstResult.externalSession,
  })
  const secondResult = await second.result
  assert.equal(secondResult.output[0].text, 'continuation:resumed')
  assert.equal(native.calls.starts[1].resumeSessionId, firstResult.externalSession.sessionId)

  await composition.dispose()
  assert.equal(env.ctx.get('agentContinuation'), undefined)
  assert.equal(env.ctx.get('agentProviders'), undefined)
  assert.equal(env.providers.size, 0)
  await assert.rejects(composition.agentContinuation.start('kimi-host', value.request), /unavailable/)
})

test('continuation requires trusted resolvers and rolls back the native composition', async () => {
  const env = createFakeCordis()
  const native = continuationNativeModule()
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config: continuationConfig(),
    nativeModules: { 'kimi-code': native },
  }), error => error.agentError?.category === 'invalid-request')
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.scopes.size, 1)
  assert.equal(native.calls.starts.length, 0)
})

test('Codex continuation is rejected before native module resolution', async () => {
  const env = createFakeCordis()
  const config = {
    agents: {
      codex: {
        enabled: true,
        adapter: 'codex',
        adapterOptions: { continuation: true },
      },
    },
  }
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config,
    nativeModules: {
      get codex() { throw new Error('Codex must not resolve') },
    },
  }), /Codex continuation is unsupported/)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
})

test('ordinary Host composition has no continuation service', async () => {
  const env = createFakeCordis({ failProviderLookup: true })
  const config = continuationConfig()
  config.agents['kimi-host'].adapterOptions.continuation = false
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config,
    nativeModules: { 'kimi-code': continuationNativeModule() },
  })
  assert.equal(composition.agentContinuation, null)
  assert.equal(env.ctx.get('agentContinuation'), undefined)
  await composition.dispose()
})

test('trusted agentGraph uses the registered continuation service and unloads cleanly', async () => {
  const env = createFakeCordis()
  const native = continuationNativeModule()
  const value = continuationFixture()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: continuationConfig(),
    nativeModules: { 'kimi-code': native },
    trusted: {
      'kimi-host': {
        resolveExecution: () => continuationSnapshots(value),
        resolveWorkspace: () => '/fixtures/host/workspace',
        resolveParent: () => ({ id: value.request.parentSessionBinding.id }),
        authorizeGraph: () => true,
      },
    },
  })
  assert.ok(composition.agentGraph)
  assert.equal(env.ctx.get('agentGraph'), composition.agentGraph)
  const request = structuredClone(value.request)
  request.requestId = 'request-graph'
  request.task = [{ type: 'text', text: 'graph' }]
  const results = await composition.agentGraph.run({
    version: 'agent-graph/v1',
    nodes: [{ id: 'A', request, ownedFiles: ['graph/output.txt'] }],
    edges: [],
  })
  assert.deepEqual(results, [{ nodeId: 'A', status: 'completed', text: 'continuation:graph' }])
  assert.equal(native.calls.starts.length, 1)
  await composition.dispose()
  assert.equal(env.ctx.get('agentGraph'), undefined)
  assert.equal(env.ctx.get('agentContinuation'), undefined)
  assert.equal(env.providers.size, 0)
})

test('continuation without graph authorization does not expose agentGraph', async () => {
  const env = createFakeCordis()
  const value = continuationFixture()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: continuationConfig(),
    nativeModules: { 'kimi-code': continuationNativeModule() },
    trusted: {
      'kimi-host': {
        resolveExecution: () => continuationSnapshots(value),
        resolveWorkspace: () => '/fixtures/host/workspace',
        resolveParent: () => ({ id: value.request.parentSessionBinding.id }),
      },
    },
  })
  assert.equal(composition.agentGraph, null)
  assert.equal(env.ctx.get('agentGraph'), undefined)
  await composition.dispose()
})
