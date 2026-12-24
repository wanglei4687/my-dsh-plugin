import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'

import * as agentProvider from '../index.js'

const DISABLED_CONFIG = {
  agents: {
    codex: { adapter: 'codex', enabled: false },
    'codex-latest': { adapter: 'codex-latest', enabled: false },
    'kimi-acp': { adapter: 'kimi-acp', enabled: false },
  },
}

async function loadDirectly(config) {
  const ctx = new Context()
  ctx.provide('subagents', {})
  const fiber = await ctx.plugin(agentProvider, structuredClone(config))
  return { ctx, fiber }
}

test('direct Cordis plugin loading accepts the apply result without a wrapper', async () => {
  const { ctx, fiber } = await loadDirectly(DISABLED_CONFIG)
  try {
    const service = ctx.get('agentProviders')
    assert.ok(service)
    assert.deepEqual(service.list().map(entry => [entry.id, entry.enabled]), [
      ['codex', false],
      ['codex-latest', false],
      ['kimi-acp', false],
    ])
    await assert.rejects(() => service.discover('codex'), /denied/)
  } finally {
    await fiber.dispose()
  }
})

test('direct Cordis plugin loading with default config disposes through the registered effect', async () => {
  const { ctx, fiber } = await loadDirectly({})
  const service = ctx.get('agentProviders')
  assert.ok(service)
  assert.deepEqual(service.list(), [])
  await fiber.dispose()
  assert.throws(() => service.list(), /unavailable/)
})
