import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createAgentProviderComposition } from '../index.js'

function fakeCordis() {
  const providers = new Map()
  const services = new Map()
  function makeCtx(scope) {
    return {
      subagents: {
        registerProvider(provider) {
          providers.set(provider.name, provider)
          scope.disposers.push(() => providers.delete(provider.name))
        },
      },
      effect(register) {
        const dispose = register()
        if (typeof dispose === 'function') scope.disposers.push(dispose)
      },
      provide(id, value) {
        services.set(id, value)
        return () => { if (services.get(id) === value) services.delete(id) }
      },
      get(id) { return services.get(id) },
      async plugin(module, config) {
        const child = { disposers: [] }
        const plugin = typeof module === 'function' ? { apply: module } : module
        await plugin.apply(makeCtx(child), config)
        return {
          dispose: async () => {
            for (const dispose of [...child.disposers].reverse()) await dispose()
          },
        }
      },
    }
  }
  const root = { disposers: [] }
  return {
    ctx: makeCtx(root),
    providers,
    services,
    async dispose() {
      for (const dispose of [...root.disposers].reverse()) await dispose()
    },
  }
}

const fakeNativeModule = {
  name: 'codex-fixture',
  inject: ['subagents'],
  apply(ctx, config) {
    ctx.subagents.registerProvider({ name: config.providerName })
  },
}

function config(nativeConfig, adapterOptions) {
  return {
    agents: {
      'codex': {
        adapter: 'codex',
        enabled: true,
        ...(nativeConfig ? { nativeConfig } : {}),
        ...(adapterOptions ? { adapterOptions } : {}),
      },
    },
  }
}

test('codex discovery reports the 0.180.0 protocol baseline', async () => {
  const env = fakeCordis()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: config(),
    nativeModules: { 'codex': fakeNativeModule },
  })
  const discovered = await composition.agentProviders.discover('codex')
  assert.equal(discovered.runtime, 'codex')
  assert.equal(discovered.provider, 'codex-native')
  assert.equal(discovered.capabilities.protocol, 'codex-app-server')
  assert.equal(discovered.capabilities.protocolVersion, '0.180.0')
  assert.equal(discovered.capabilities.providerId, 'codex')
  assert.equal(discovered.capabilities.operations.explicitModel, 'supported')
  assert.ok(env.providers.has('codex-native'))
  await composition.dispose()
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
})

test('codex loads its local native module through ordinary resolution', async () => {
  const env = fakeCordis()
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config: config() })
  assert.ok(env.providers.has('codex-native'))
  const discovered = await composition.agentProviders.discover('codex')
  assert.equal(discovered.capabilities.protocolVersion, '0.180.0')
  await composition.dispose()
  assert.equal(env.providers.size, 0)
})

test('codex rejects model conflicts and non-never permission modes before mount', async () => {
  const env = fakeCordis()
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config: config({ model: 'gpt-a' }, { staticModel: 'gpt-b' }),
    nativeModules: { 'codex': fakeNativeModule },
  }), /staticModel conflicts/)
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config: config({ permissionMode: 'approve-for-me' }),
    nativeModules: { 'codex': fakeNativeModule },
  }), /permissionMode must be never/)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
})

test('codex accepts a configured static model with matching nativeConfig', async () => {
  const env = fakeCordis()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: config({ model: 'gpt-6.2-sol' }, { staticModel: 'gpt-6.2-sol' }),
    nativeModules: { 'codex': fakeNativeModule },
  })
  const discovered = await composition.agentProviders.discover('codex')
  assert.equal(discovered.staticModel, 'gpt-6.2-sol')
  await composition.dispose()
})

test('codex accepts nativeConfig.model null as the native default', async () => {
  const env = fakeCordis()
  const composition = await createAgentProviderComposition({ ctx: env.ctx, config: config({ model: null }) })
  assert.ok(env.providers.has('codex-native'))
  const discovered = await composition.agentProviders.discover('codex')
  assert.equal(discovered.staticModel, null)
  await composition.dispose()
})
