import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createAgentProviderComposition } from '../index.js'
import { apply, inject, name } from '../adapters/kimi-code/index.js'
import { NO_START_CAPABILITIES } from '@deepseek-ai/dsh-subagent'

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

function fakeNativeModule() {
  const calls = { mounts: 0, configs: [] }
  return {
    calls,
    name: 'kimi-code-fixture',
    inject: ['subagents'],
    apply(ctx, config) {
      calls.mounts += 1
      calls.configs.push(config)
      ctx.subagents.registerProvider({ name: config.providerName })
    },
  }
}

function isolatedHomes() {
  return {
    env: {
      HOME: '/fixtures/kimi/home',
      KIMI_CODE_HOME: '/fixtures/kimi/code-home',
      FIXTURE_SYNTHETIC_KEY: 'synthetic-only',
    },
    homeAuthorization: {
      decision: 'allow',
      owner: 'fixture-owner',
      HOME: '/fixtures/kimi/home',
      KIMI_CODE_HOME: '/fixtures/kimi/code-home',
    },
  }
}

function config(adapterOptions = {
  nativeProviderName: 'kimi-acp-native',
  ...isolatedHomes(),
}) {
  return {
    agents: {
      'kimi-code': {
        adapter: 'kimi-code',
        enabled: true,
        adapterOptions,
      },
    },
  }
}

test('kimi-code mounts through Host composition and discovers exact ACP capabilities', async () => {
  const env = fakeCordis()
  const native = fakeNativeModule()
  const composition = await createAgentProviderComposition({
    ctx: env.ctx,
    config: config(),
    nativeModules: { 'kimi-code': native },
  })
  const discovered = await composition.agentProviders.discover('kimi-code')
  assert.equal(discovered.capabilities.protocol, 'acp')
  assert.equal(discovered.capabilities.runtime, 'kimi-code-cli')
  assert.equal(discovered.runtime, 'kimi-code-cli')
  assert.equal(discovered.provider, 'kimi-acp-native')
  assert.ok(env.providers.has('kimi-acp-native'))
  assert.equal(native.calls.mounts, 1)
  assert.equal(native.calls.configs[0].permission, 'reject')
  assert.deepEqual(native.calls.configs[0].args, ['acp'])
  await composition.dispose()
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
})

test('kimi-code rejects non-reject permission and invalid home authorization before mount', async () => {
  const env = fakeCordis()
  const native = fakeNativeModule()
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config: config({ ...isolatedHomes(), permission: 'allow' }),
    nativeModules: { 'kimi-code': native },
  }), /adapterOptions\.permission is not supported|Kimi permission must be reject/)

  const sharedHome = {
    env: { HOME: '/fixtures/kimi/shared', KIMI_CODE_HOME: '/fixtures/kimi/shared' },
    homeAuthorization: {
      decision: 'allow',
      owner: 'fixture-owner',
      HOME: '/fixtures/kimi/shared',
      KIMI_CODE_HOME: '/fixtures/kimi/shared',
    },
  }
  await assert.rejects(createAgentProviderComposition({
    ctx: env.ctx,
    config: config(sharedHome),
    nativeModules: { 'kimi-code': native },
  }), /owner-bound distinct absolute homes/)
  assert.equal(native.calls.mounts, 0)
  assert.equal(env.providers.size, 0)
  assert.equal(env.services.size, 0)
})

test('kimi-code local adapter validates configuration and publishes a safe cwd failure', () => {
  assert.equal(name, 'agent-provider-kimi-code')
  assert.deepEqual(inject, ['subagents', 'subprocess'])
  let provider
  const warnings = []
  let spawnCalls = 0
  const ctx = {
    subagents: { registerProvider(value) { provider = value } },
    subprocess: { spawn() { spawnCalls += 1 } },
    logger: { warn(...args) { warnings.push(args) } },
  }
  assert.throws(() => apply(ctx, { permission: 'allow' }), {
    name: 'TypeError',
    message: 'kimi-code: permission must be reject',
  })
  assert.throws(() => apply(ctx, { unknown: true }), {
    name: 'TypeError',
    message: 'kimi-code: config.unknown is not supported',
  })
  apply(ctx)
  assert.equal(provider.name, 'kimi-code')
  assert.equal(provider.capabilities, NO_START_CAPABILITIES)
  assert.equal(provider.inheritsParentContext, false)
  assert.throws(() => provider.start({
    prompt: [{ type: 'text', text: 'task' }],
    cwd: 'relative/private/path',
    signal: new AbortController().signal,
  }), error => {
    assert.equal(error.message,
      'kimi-code: Subagent failure (provider: ACP; stage: initialize; category: configuration)')
    assert.doesNotMatch(error.message, /relative\/private\/path/)
    return true
  })
  assert.equal(spawnCalls, 0)
  assert.equal(warnings.length, 1)
})
