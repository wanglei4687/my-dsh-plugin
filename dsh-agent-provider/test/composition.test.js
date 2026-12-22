import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as rootPlugin from '../index.js'
import { createAgentProviderComposition } from '../index.js'
import {
  createContractFixtures,
  scopeTicketFromTrustedBinding,
  validateAgentCapabilities,
} from '../contracts/index.js'

function deferred() {
  let resolve
  const promise = new Promise(res => { resolve = res })
  return { promise, resolve }
}

function createFakeCordis({ serviceDisposer, failProvide } = {}) {
  const services = new Map()
  const providers = new Map()
  const scopes = new Set()

  async function disposeScope(scope) {
    if (scope.disposed) return scope.disposePromise
    scope.disposePromise = (async () => {
      for (const child of [...scope.children]) await disposeScope(child)
      const errors = []
      for (const dispose of [...scope.disposers].reverse()) {
        try { await dispose() } catch (error) { errors.push(error) }
      }
      scope.disposers.length = 0
      scope.disposed = true
      scope.parent?.children.delete(scope)
      scopes.delete(scope)
      if (errors.length > 0) throw errors[0]
    })()
    return scope.disposePromise
  }

  function makeScope(parent = null) {
    const scope = { parent, children: new Set(), disposers: [], disposed: false, disposePromise: null }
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
        getProvider(id) { return providers.get(id) },
        async startActivation(spec) {
          const provider = providers.get(spec.provider)
          if (!provider) throw Object.assign(new Error('missing provider'), { code: 'NO_PROVIDER' })
          const native = await provider.start(spec)
          let disposal
          return {
            childId: native.id,
            result: native.result,
            dispose() {
              disposal ??= Promise.resolve().then(() => native.dispose())
              return disposal
            },
          }
        },
      },
      effect(register) {
        const dispose = register()
        if (typeof dispose === 'function') scope.disposers.push(dispose)
      },
      provide(id, value) {
        if (failProvide === id) throw new Error(`fixture provide failure: ${id}`)
        services.set(id, value)
        const remove = () => {
          if (services.get(id) === value) services.delete(id)
        }
        return () => serviceDisposer ? serviceDisposer(id, remove) : remove()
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

  const root = makeScope()
  return { ctx: root.ctx, services, providers, scopes }
}

function fakeNativeModule(label, { hold = false, onUnload } = {}) {
  const calls = { mounts: 0, starts: 0, disposals: 0, configs: [], instances: [] }
  return {
    calls,
    apply(ctx, config) {
      calls.mounts += 1
      calls.configs.push(config)
      if (onUnload) ctx.effect(() => onUnload)
      ctx.subagents.registerProvider({
        name: config.providerName,
        capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
        inheritsParentContext: false,
        start(request) {
          calls.starts += 1
          const terminal = deferred()
          const instance = {
            id: `${label}-${calls.starts}`,
            request,
            disposeCalls: 0,
            result: terminal.promise,
          }
          calls.instances.push(instance)
          let disposal
          const finish = stopReason => terminal.resolve({
            output: stopReason === 'completed' ? [{ type: 'text', text: `${label}-answer` }] : [],
            stopReason,
          })
          if (!hold) queueMicrotask(() => finish('completed'))
          return {
            id: instance.id,
            result: instance.result,
            dispose() {
              disposal ??= Promise.resolve().then(() => {
                instance.disposeCalls += 1
                calls.disposals += 1
                finish('aborted')
              })
              return disposal
            },
          }
        },
      })
    },
  }
}

function fixture(id) {
  const base = createContractFixtures()
  const binding = structuredClone(base.binding)
  binding.bindingId = `binding-${id}`
  const authorization = {
    bindingId: binding.bindingId,
    operation: 'agent.execute',
    decision: 'allow',
    revision: 'auth-1',
  }
  const snapshots = () => ({
    binding,
    authorization,
    agentAuthorization: { strictAgent: id, state: 'supported', authorizationRevision: 'auth-1' },
    modelAuthorization: { strictModel: null, state: 'supported', authorizationRevision: 'auth-1' },
    localityPolicy: {
      execution: { location: 'local', state: 'supported' },
      inference: { location: 'remote', state: 'supported' },
      authorizationRevision: 'auth-1',
    },
  })
  const request = {
    ...structuredClone(base.request),
    agentId: id,
    model: null,
    scopeTicket: scopeTicketFromTrustedBinding({ binding, authorization }).value,
    workspaceBinding: {
      bindingId: binding.bindingId,
      revision: binding.revision,
      workspaceId: binding.workspace.id,
    },
    parentSessionBinding: { ...binding.parentSession },
    locality: { execution: 'local', inference: 'remote' },
    deadlineMs: Date.now() + 30_000,
  }
  return { request, snapshots, owner: binding.principal.subjectId }
}

function isolatedHomes(owner = 'fixture-owner') {
  return {
    env: {
      HOME: '/fixtures/agent-compose/home',
      KIMI_CODE_HOME: '/fixtures/agent-compose/kimi',
      FIXTURE_SYNTHETIC_KEY: 'synthetic-only',
    },
    homeAuthorization: {
      decision: 'allow',
      owner,
      HOME: '/fixtures/agent-compose/home',
      KIMI_CODE_HOME: '/fixtures/agent-compose/kimi',
    },
  }
}

function enabledSetup({ holdCodex = false, holdKimi = false, codexUnload } = {}) {
  const codexNative = fakeNativeModule('codex', { hold: holdCodex, onUnload: codexUnload })
  const kimiNative = fakeNativeModule('kimi', { hold: holdKimi })
  const codex = fixture('codex-fixture')
  const kimi = fixture('kimi-fixture')
  const config = {
    agents: {
      'codex-fixture': {
        enabled: true,
        adapter: 'codex',
        nativeConfig: { permissionMode: 'never' },
        adapterOptions: { inferenceLocation: 'remote' },
      },
      'kimi-fixture': {
        enabled: true,
        adapter: 'kimi-acp',
        adapterOptions: { ...isolatedHomes(kimi.owner), inferenceLocation: 'remote' },
      },
    },
  }
  const options = {
    nativeModules: { codex: codexNative, 'kimi-acp': kimiNative },
    trusted: {
      'codex-fixture': {
        resolveSnapshots: codex.snapshots,
        resolveWorkspace: () => '/fixtures/agent-compose/workspace-codex',
        parent: {
          id: codex.request.parentSessionBinding.id,
          session: { id: codex.request.parentSessionBinding.id },
        },
      },
      'kimi-fixture': {
        resolveExecution: kimi.snapshots,
        resolveWorkspace: () => '/fixtures/agent-compose/workspace-kimi',
        resolveParent: () => ({ id: kimi.request.parentSessionBinding.id }),
      },
    },
  }
  return { config, options, codexNative, kimiNative, codex, kimi }
}

async function mount(env, setup) {
  let composition
  const fiber = await env.ctx.plugin({
    async apply(ctx) {
      composition = await createAgentProviderComposition({ ctx, config: setup.config, ...setup.options })
    },
  }, {})
  return { composition, fiber }
}

function disabledConfig() {
  return {
    agents: {
      codex: { enabled: false, adapter: 'codex' },
      'kimi-acp': { enabled: false, adapter: 'kimi-acp' },
    },
  }
}

test('default patch and root apply publish advisory services without loading external runtimes', async () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.equal((patch.match(/enabled: false/g) ?? []).length, 2)
  assert.doesNotMatch(patch, /nativeConfig|homeAuthorization|command:/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-subagent'\s+config:\s+provider: codex-native\s+toolName: subagent_codex\s+maxDepth: provider-managed/)
  assert.match(patch, /name: '@deepseek-ai\/dsh-tool-subagent'\s+config:\s+provider: kimi-acp-native\s+toolName: subagent_kimi\s+maxDepth: provider-managed/)
  assert.doesNotMatch(patch, /modelSelection|modelDiscovery/)

  const env = createFakeCordis()
  const nativeModules = {
    get codex() { throw new Error('disabled Codex must not resolve') },
    get 'kimi-acp'() { throw new Error('disabled Kimi must not resolve') },
  }
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: disabledConfig(),
    nativeModules,
  })
  assert.equal(env.providers.size, 0)
  assert.deepEqual(env.ctx.get('agentProviders').list().map(entry => [entry.id, entry.enabled]), [
    ['codex', false], ['kimi-acp', false],
  ])
  assert.deepEqual(env.ctx.get('agentProviders').list().map(entry => [entry.provider, entry.staticModel]), [
    ['codex-native', null], ['kimi-acp-native', null],
  ])
  await assert.rejects(env.ctx.get('agentExecution').start('codex', { agentId: 'codex' }),
    error => error.agentError.category === 'denied')
  await composition.dispose()

  const fiber = await env.ctx.plugin(rootPlugin, disabledConfig())
  assert.ok(env.ctx.get('agentProviders'))
  assert.ok(env.ctx.get('agentExecution'))
  assert.equal(env.providers.size, 0)
  await fiber.dispose()
  assert.equal(env.ctx.get('agentProviders'), undefined)
  assert.equal(env.ctx.get('agentExecution'), undefined)
})

test('enabled composition discovers both adapters without execution and preserves Kimi home isolation', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup()
  const { fiber } = await mount(env, setup)
  const discovery = env.ctx.get('agentProviders')
  assert.equal(discovery.list().length, 2)
  for (const id of ['codex-fixture', 'kimi-fixture']) {
    const result = await discovery.discover(id)
    assert.equal(result.id, id)
    assert.equal(result.advisory, true)
    assert.equal(result.execution, 'requires-adapter-authorization')
    assert.equal(result.fallback, 'none')
    assert.equal(result.provider, `${id}-native`)
    assert.equal(result.staticModel, null)
    assert.equal(validateAgentCapabilities(result.capabilities).ok, true)
    assert.equal(result.capabilities.providerId, id)
  }
  assert.equal(setup.codexNative.calls.starts, 0)
  assert.equal(setup.kimiNative.calls.starts, 0)
  const kimiNativeConfig = setup.kimiNative.calls.configs[0]
  assert.equal(kimiNativeConfig.permission, 'reject')
  assert.deepEqual(kimiNativeConfig.args, ['acp'])
  assert.deepEqual(kimiNativeConfig.env, isolatedHomes().env)
  assert.equal(setup.codexNative.calls.configs[0].permissionMode, 'never')
  await fiber.dispose()
})

test('descriptors expose custom native provider names and validated static models', async t => {
  const temporaryRoot = mkdtempSync(join(tmpdir(), 'dsh-agent-compose-models-'))
  t.after(() => rmSync(temporaryRoot, { recursive: true, force: true }))
  const HOME = join(temporaryRoot, 'home')
  const KIMI_CODE_HOME = join(temporaryRoot, 'kimi')
  mkdirSync(HOME)
  mkdirSync(KIMI_CODE_HOME)
  writeFileSync(join(KIMI_CODE_HOME, 'config.toml'), 'default_model = "fixture/kimi-static"\n')

  const env = createFakeCordis()
  const setup = enabledSetup()
  const codexConfig = setup.config.agents['codex-fixture']
  codexConfig.nativeConfig.providerName = 'codex-custom-native'
  codexConfig.nativeConfig.model = 'fixture/codex-static'
  codexConfig.adapterOptions.runtime = 'codex-custom-runtime'
  const kimiOptions = setup.config.agents['kimi-fixture'].adapterOptions
  kimiOptions.nativeProviderName = 'kimi-custom-native'
  kimiOptions.staticModel = 'fixture/kimi-static'
  kimiOptions.env = { ...kimiOptions.env, HOME, KIMI_CODE_HOME }
  kimiOptions.homeAuthorization = { ...kimiOptions.homeAuthorization, HOME, KIMI_CODE_HOME }

  const { fiber } = await mount(env, setup)
  const descriptors = env.ctx.get('agentProviders').list()
  assert.deepEqual(descriptors.map(entry => [entry.id, entry.runtime, entry.provider, entry.staticModel]), [
    ['codex-fixture', 'codex-custom-runtime', 'codex-custom-native', 'fixture/codex-static'],
    ['kimi-fixture', 'kimi-code-cli', 'kimi-custom-native', 'fixture/kimi-static'],
  ])
  const codexDiscovery = await env.ctx.get('agentProviders').discover('codex-fixture')
  assert.equal(codexDiscovery.runtime, 'codex-custom-runtime')
  assert.equal(codexDiscovery.staticModel, 'fixture/codex-static')
  const kimiDiscovery = await env.ctx.get('agentProviders').discover('kimi-fixture')
  assert.equal(kimiDiscovery.provider, 'kimi-custom-native')
  assert.equal(kimiDiscovery.staticModel, 'fixture/kimi-static')
  const execution = env.ctx.get('agentExecution')
  const codexResult = await (await execution.start('codex-fixture', setup.codex.request)).result
  const kimiResult = await (await execution.start('kimi-fixture', setup.kimi.request)).result
  assert.equal(codexResult.selectedModel, codexDiscovery.staticModel)
  assert.equal(kimiResult.selectedModel, kimiDiscovery.staticModel)
  await fiber.dispose()
})

test('Codex pre-registered composition reports attestation-only static model without owning native unload', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup()
  setup.config.agents['kimi-fixture'].enabled = false
  const codexConfig = setup.config.agents['codex-fixture']
  codexConfig.mountNative = false
  codexConfig.nativeConfig.providerName = 'codex-pre-registered'
  const nativeFiber = await env.ctx.plugin(setup.codexNative, { providerName: 'codex-pre-registered' })
  setup.options.trusted['codex-fixture'].nativeAttestation = {
    provider: env.ctx.subagents.getProvider('codex-pre-registered'),
    permissionMode: 'never',
    model: 'fixture/codex-pre-registered',
  }

  const { fiber } = await mount(env, setup)
  const [descriptor] = env.ctx.get('agentProviders').list()
  assert.equal(descriptor.provider, 'codex-pre-registered')
  assert.equal(descriptor.staticModel, 'fixture/codex-pre-registered')
  const discovered = await env.ctx.get('agentProviders').discover('codex-fixture')
  assert.equal(discovered.staticModel, descriptor.staticModel)
  const run = await env.ctx.get('agentExecution').start('codex-fixture', setup.codex.request)
  assert.equal((await run.result).selectedModel, 'fixture/codex-pre-registered')
  await fiber.dispose()
  assert.equal(env.providers.has('codex-pre-registered'), true)
  await nativeFiber.dispose()
  assert.equal(env.providers.size, 0)
})

test('agentExecution delegates authorized starts to exact providers and returns accepted results', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup()
  const { fiber } = await mount(env, setup)
  const execution = env.ctx.get('agentExecution')
  const codexRun = await execution.start('codex-fixture', setup.codex.request)
  const kimiRun = await execution.start('kimi-fixture', setup.kimi.request)
  const [codexResult, kimiResult] = await Promise.all([codexRun.result, kimiRun.result])
  assert.equal(codexResult.status, 'completed')
  assert.equal(kimiResult.status, 'completed')
  assert.equal(codexResult.output[0].text, 'codex-answer')
  assert.equal(kimiResult.output[0].text, 'kimi-answer')
  assert.equal(setup.codexNative.calls.starts, 1)
  assert.equal(setup.kimiNative.calls.starts, 1)
  await fiber.dispose()
})

test('unknown, disabled and strict-ID mismatches never select a fallback or start a native provider', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup()
  setup.config.agents.disabled = { enabled: false, adapter: 'codex' }
  const { fiber } = await mount(env, setup)
  const execution = env.ctx.get('agentExecution')
  const discovery = env.ctx.get('agentProviders')
  for (const id of ['unknown', 'disabled']) {
    await assert.rejects(execution.start(id, { ...setup.codex.request, agentId: id }))
    await assert.rejects(discovery.discover(id))
  }
  await assert.rejects(execution.start('codex-fixture', setup.kimi.request),
    error => error.agentError.category === 'agent-unauthorized' && error.agentError.details[0].reason === 'mismatch')
  assert.equal(setup.codexNative.calls.starts, 0)
  assert.equal(setup.kimiNative.calls.starts, 0)
  await fiber.dispose()
})

test('run control binds action, exact run and provider without cross-agent fallback', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup({ holdCodex: true })
  const { fiber } = await mount(env, setup)
  const execution = env.ctx.get('agentExecution')
  const run = await execution.start('codex-fixture', setup.codex.request)
  const wrongAgent = await execution.control('kimi-fixture', {
    action: 'cancel', run, runId: run.runId,
  })
  assert.equal(wrongAgent.ok, false)
  assert.equal(wrongAgent.error.category, 'agent-unauthorized')
  assert.equal(setup.codexNative.calls.instances[0].disposeCalls, 0)
  const wrongRun = await execution.control('codex-fixture', {
    action: 'cancel', run, runId: 'not-the-run',
  })
  assert.equal(wrongRun.ok, false)
  assert.equal(wrongRun.error.category, 'denied')
  assert.equal(setup.codexNative.calls.instances[0].disposeCalls, 0)
  const controlled = await execution.control('codex-fixture', {
    action: 'cancel', run, runId: run.runId,
  })
  assert.deepEqual(controlled, { ok: true, action: 'cancel', runId: run.runId, fallback: 'none' })
  assert.equal((await run.result).status, 'cancelled')
  assert.equal(setup.codexNative.calls.instances[0].disposeCalls, 1)
  await fiber.dispose()
})

test('cloned or relabelled runs cannot cross providers or invoke cancel and dispose closures', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup({ holdCodex: true, holdKimi: true })
  const { fiber } = await mount(env, setup)
  const execution = env.ctx.get('agentExecution')
  const codexRun = await execution.start('codex-fixture', setup.codex.request)
  const kimiRun = await execution.start('kimi-fixture', setup.kimi.request)

  for (const action of ['cancel', 'dispose']) {
    const cloned = { ...codexRun, agentId: 'kimi-fixture' }
    const cloneResult = await execution.control('kimi-fixture', {
      action, run: cloned, runId: codexRun.runId,
    })
    assert.equal(cloneResult.ok, false)
    assert.equal(cloneResult.error.category, 'denied')
    assert.equal(cloneResult.error.details[0].field, 'run')
  }
  const sameProviderClone = await execution.control('codex-fixture', {
    action: 'cancel', run: { ...codexRun }, runId: codexRun.runId,
  })
  assert.equal(sameProviderClone.ok, false)

  codexRun.agentId = 'kimi-fixture'
  const relabelled = await execution.control('kimi-fixture', {
    action: 'cancel', run: codexRun, runId: codexRun.runId,
  })
  assert.equal(relabelled.ok, false)
  assert.equal(relabelled.error.category, 'agent-unauthorized')
  assert.equal(setup.codexNative.calls.instances[0].disposeCalls, 0)
  assert.equal(setup.kimiNative.calls.instances[0].disposeCalls, 0)

  await fiber.dispose()
  assert.equal((await codexRun.result).status, 'cancelled')
  assert.equal((await kimiRun.result).status, 'cancelled')
})

test('root unload joins both adapter disposals and active runs before returning', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup({ holdCodex: true, holdKimi: true })
  const { composition, fiber } = await mount(env, setup)
  const execution = env.ctx.get('agentExecution')
  const codexRun = await execution.start('codex-fixture', setup.codex.request)
  const kimiRun = await execution.start('kimi-fixture', setup.kimi.request)
  await fiber.dispose()
  const [codexResult, kimiResult] = await Promise.all([codexRun.result, kimiRun.result])
  assert.equal(codexResult.status, 'cancelled')
  assert.equal(kimiResult.status, 'cancelled')
  assert.equal(codexResult.cleanup, 'quiescent')
  assert.equal(kimiResult.cleanup, 'quiescent')
  assert.equal(setup.codexNative.calls.disposals, 1)
  assert.equal(setup.kimiNative.calls.disposals, 1)
  assert.equal(composition.disposed, true)
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
  assert.equal(env.scopes.size, 1)
  await assert.rejects(execution.start('codex-fixture', setup.codex.request),
    error => error.agentError.category === 'unavailable')
  assert.equal(setup.codexNative.calls.starts, 1)
  assert.equal(setup.kimiNative.calls.starts, 1)
  await composition.dispose()
})

test('repeated mount and unload leaves no service, native provider or child fiber residue', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup()
  let previousProviders
  for (let iteration = 0; iteration < 2; iteration += 1) {
    const { composition, fiber } = await mount(env, setup)
    const currentProviders = env.ctx.get('agentProviders')
    if (previousProviders) assert.notEqual(currentProviders, previousProviders)
    previousProviders = currentProviders
    assert.equal(env.providers.size, 2)
    await fiber.dispose()
    await composition.dispose()
    assert.equal(env.services.size, 0)
    assert.equal(env.providers.size, 0)
    assert.equal(env.scopes.size, 1)
  }
  assert.equal(setup.codexNative.calls.mounts, 2)
  assert.equal(setup.kimiNative.calls.mounts, 2)
})

test('direct dispose awaits both async disposers and aggregates rejection after full native cleanup', async () => {
  const gates = { agentProviders: deferred(), agentExecution: deferred() }
  const removals = []
  const env = createFakeCordis({
    async serviceDisposer(id, remove) {
      removals.push(id)
      await gates[id].promise
      remove()
      if (id === 'agentProviders') throw new Error('private async disposer failure')
    },
  })
  const setup = enabledSetup()
  const { composition, fiber } = await mount(env, setup)
  const pending = composition.dispose()
  let settled = false
  void pending.finally(() => { settled = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(settled, false)
  assert.deepEqual([...removals].sort(), ['agentExecution', 'agentProviders'])
  gates.agentExecution.resolve()
  gates.agentProviders.resolve()
  const error = await pending.catch(value => value)
  assert.equal(error.agentError.category, 'cleanup')
  assert.equal(error.agentError.operation, 'dispose')
  assert.equal(JSON.stringify(error).includes('private async disposer failure'), false)
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
  await assert.rejects(fiber.dispose(), value => value === error)
  assert.equal(removals.length, 2)
  assert.equal(env.scopes.size, 1)
})

test('Cordis unload waits for delayed async service removal and both active adapter settlements', async () => {
  const gates = { agentProviders: deferred(), agentExecution: deferred() }
  const removals = []
  const env = createFakeCordis({
    async serviceDisposer(id, remove) {
      removals.push(id)
      await gates[id].promise
      remove()
    },
  })
  const setup = enabledSetup({ holdCodex: true, holdKimi: true })
  const { fiber } = await mount(env, setup)
  const execution = env.ctx.get('agentExecution')
  const codexRun = await execution.start('codex-fixture', setup.codex.request)
  const kimiRun = await execution.start('kimi-fixture', setup.kimi.request)
  const pending = fiber.dispose()
  let settled = false
  void pending.then(() => { settled = true })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(settled, false)
  assert.equal(setup.codexNative.calls.disposals, 1)
  assert.equal(setup.kimiNative.calls.disposals, 1)
  assert.equal(removals.length, 2)
  gates.agentProviders.resolve()
  gates.agentExecution.resolve()
  await pending
  assert.equal((await codexRun.result).cleanup, 'quiescent')
  assert.equal((await kimiRun.result).cleanup, 'quiescent')
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('service registration rollback awaits and handles an async disposer rejection', async () => {
  const gate = deferred()
  const removals = []
  const env = createFakeCordis({
    failProvide: 'agentExecution',
    async serviceDisposer(id, remove) {
      removals.push(id)
      await gate.promise
      remove()
      throw new Error('private rollback disposer failure')
    },
  })
  const setup = enabledSetup()
  const pending = mount(env, setup)
  let settled = false
  void pending.finally(() => { settled = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(settled, false)
  assert.deepEqual(removals, ['agentProviders'])
  assert.equal(env.providers.size, 0)
  gate.resolve()
  const error = await pending.catch(value => value)
  assert.equal(error.name, 'AgentProviderServiceError')
  assert.equal(error.agentError.category, 'cleanup')
  assert.equal(error.agentError.operation, 'dispose')
  assert.doesNotMatch(error.message, /fixture provide failure/)
  assert.equal(JSON.stringify(error).includes('private rollback disposer failure'), false)
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('startup rollback waits for rejected native teardown and exposes only fixed cleanup error', async () => {
  const gate = deferred()
  let teardownStarted = false
  let teardownFinished = false
  const env = createFakeCordis({ failProvide: 'agentExecution' })
  const setup = enabledSetup({
    async codexUnload() {
      teardownStarted = true
      await gate.promise
      teardownFinished = true
      throw new Error('private native teardown failure')
    },
  })
  const pending = mount(env, setup)
  let settled = false
  void pending.finally(() => { settled = true }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(teardownStarted, true)
  assert.equal(settled, false)
  gate.resolve()
  const error = await pending.catch(value => value)
  assert.equal(teardownFinished, true)
  assert.equal(error.name, 'AgentProviderServiceError')
  assert.equal(error.agentError.category, 'cleanup')
  assert.equal(error.agentError.operation, 'dispose')
  assert.doesNotMatch(error.message, /fixture provide failure/)
  assert.equal(JSON.stringify(error).includes('private native teardown failure'), false)
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('a later adapter configuration failure rolls back every earlier native composition', async () => {
  const env = createFakeCordis()
  const setup = enabledSetup()
  delete setup.options.trusted['kimi-fixture'].resolveExecution
  await assert.rejects(mount(env, setup))
  assert.equal(setup.codexNative.calls.mounts, 1)
  assert.equal(setup.kimiNative.calls.mounts, 1)
  assert.equal(env.services.size, 0)
  assert.equal(env.providers.size, 0)
  assert.equal(env.scopes.size, 1)
})

test('JSON special IDs remain visible and trusted options never read inherited properties', async () => {
  const specialConfig = JSON.parse(`{
    "agents": {
      "__proto__": { "enabled": false, "adapter": "codex" },
      "constructor": { "enabled": false, "adapter": "kimi-acp" }
    }
  }`)
  const env = createFakeCordis()
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config: specialConfig })
  assert.deepEqual(composition.agentProviders.list().map(entry => entry.id), ['__proto__', 'constructor'])
  await assert.rejects(composition.agentExecution.start('__proto__', { agentId: '__proto__' }),
    error => error.agentError.category === 'denied')
  await composition.dispose()

  const inherited = Object.create(null)
  Object.defineProperty(inherited, 'constructor', {
    get() { throw new Error('inherited trusted options must not be read') },
  })
  const trusted = Object.create(inherited)
  const inheritedConfig = JSON.parse(`{
    "agents": {
      "constructor": {
        "enabled": true,
        "adapter": "codex",
        "mountNative": false,
        "nativeConfig": { "providerName": "unused", "permissionMode": "never" }
      }
    }
  }`)
  const second = createFakeCordis()
  await assert.rejects(createAgentProviderComposition({
    ctx: second.ctx, config: inheritedConfig, trusted,
  }), /trusted native registration/)
  assert.equal(second.services.size, 0)
  assert.equal(second.providers.size, 0)
  assert.equal(second.scopes.size, 1)
})

test('static policy rejects functions and unsafe modes before native provider loading', async () => {
  for (const mutate of [
    config => { config.agents['codex-fixture'].adapterOptions.resolveWorkspace = () => '/caller-selected' },
    config => { config.agents['codex-fixture'].nativeConfig.permissionMode = 'allow' },
  ]) {
    const env = createFakeCordis()
    const setup = enabledSetup()
    setup.config.agents['kimi-fixture'].enabled = false
    mutate(setup.config)
    await assert.rejects(createAgentProviderComposition({
      ctx: env.ctx, config: setup.config, ...setup.options,
    }))
    assert.equal(setup.codexNative.calls.mounts, 0)
    assert.equal(env.providers.size, 0)
    assert.equal(env.services.size, 0)
  }

  const env = createFakeCordis()
  const setup = enabledSetup()
  delete setup.config.agents['kimi-fixture'].adapterOptions.homeAuthorization
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx, config: setup.config, ...setup.options,
  }))
  assert.equal(setup.kimiNative.calls.mounts, 0)
  assert.equal(setup.codexNative.calls.mounts, 1)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
  assert.equal(env.scopes.size, 1)
})
