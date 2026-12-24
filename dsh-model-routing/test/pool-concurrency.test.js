import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePool } from '../auxiliary.js'

const request = { tokens: 100, images: false, tools: false, localOnly: false }
const route = model => ({ provider: 'p', model, tier: 'cheap', local: true, contextWindow: 1000 })
const authorized = routes => routes.map(({ provider, model }) => ({ provider, model }))

test('resolvePool bounds metadata concurrency and preserves input result and rejection order', async () => {
  const routes = [route('a'), { ...route('disabled'), enabled: false }, { ...route('small'), contextWindow: 50 },
    route('d'), route('e'), route('f'), route('g')]
  let active = 0, peak = 0
  const ctx = { llm: { async resolveModelInfo(_provider, model) {
    active++
    peak = Math.max(peak, active)
    try {
      await new Promise(resolve => setTimeout(resolve, model === 'a' ? 20 : 5))
      return { context: { contextWindow: 1000 } }
    } finally {
      active--
    }
  } } }
  const rejected = []
  const pool = await resolvePool(ctx, routes, request, authorized(routes), undefined, undefined, rejected)
  assert.deepEqual(pool.map(row => row.model), ['a', 'd', 'e', 'f', 'g'])
  assert.deepEqual(rejected.map(row => row.model), ['disabled', 'small'])
  assert.deepEqual(rejected.map(row => row.reason), ['model-disabled', 'context-too-small'])
  assert.ok(peak > 1)
  assert.ok(peak <= 4)
  assert.equal(active, 0)
})

test('resolvePool cancellation drains in-flight metadata without starting later routes', async () => {
  const routes = ['a', 'b', 'c', 'd', 'e', 'f'].map(route)
  const controller = new AbortController()
  let active = 0, started = 0
  const ctx = { llm: { resolveModelInfo(_provider, _model, signal) {
    started++
    active++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        active--
        resolve({ context: { contextWindow: 1000 } })
      }, 100)
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        active--
        reject(signal.reason)
      }, { once: true })
    })
  } } }
  const pending = resolvePool(ctx, routes, request, authorized(routes), controller.signal)
  await new Promise(resolve => setTimeout(resolve, 10))
  controller.abort()
  await assert.rejects(pending, error => error.name === 'AbortError')
  assert.ok(started > 0 && started <= 4)
  assert.equal(active, 0)
  const settledAt = started
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(started, settledAt)
})
