import assert from 'node:assert/strict'
import test from 'node:test'
import { checkResolvedRoute, enforceStrict, planRoute, preflightRoute } from '../policy.js'
import { resolvePool } from '../auxiliary.js'

const a = { provider: 'fixture', model: 'a', tier: 'frontier', local: true, tools: true, contextWindow: 1000 }
const b = { ...a, model: 'b', local: false }
const req = { task: 'review', tokens: 500, tools: true }

test('host-free eligibility matches the adapter and skips metadata for denied routes', async () => {
  const local = { ...req, localOnly: true }
  const disabled = { ...b, model: 'disabled', enabled: false }
  const unauthorized = { ...b, model: 'unauthorized' }
  const supplied = { context: { contextWindow: 800 } }
  const lookedUp = []
  const ctx = { llm: { async resolveModelInfo(provider, model) {
    lookedUp.push({ provider, model })
    return supplied
  } } }
  const rejected = []
  const pool = await resolvePool(ctx, [disabled, unauthorized, b, a], local, [a, b], undefined, undefined, rejected)
  assert.deepEqual(lookedUp, [{ provider: a.provider, model: a.model }])
  assert.deepEqual(rejected.map(x => x.reason), [disabled, unauthorized, b].map(route => preflightRoute(route, local, [a, b])))
  assert.deepEqual(pool, [checkResolvedRoute(a, local, supplied).candidate])
  assert.equal(checkResolvedRoute(a, { ...req, tokens: 801 }, supplied).reason, 'context-too-small')
})

test('pure route planning preserves priority, exact-or-null and refinement boundaries', () => {
  const ordinary = planRoute([a, b], req, true)
  assert.deepEqual(ordinary.refinement, [a, b])
  assert.equal(ordinary.decision.route, a)
  assert.equal(planRoute([a, b], { ...req, localOnly: true }, true).refinement, null)
  const strict = { ...req, strictModel: b }
  assert.equal(planRoute([a, b], strict, true).refinement, null)
  assert.deepEqual(enforceStrict(b, ordinary.decision, [a], [{ ...b, reason: 'unauthorized' }]),
    { route: null, reason: 'unauthorized' })
  const bound = { ...req, taskModel: { review: { candidates: ['fixture/b', 'fixture/a'], strategy: 'ranked', fallback: 'none' } } }
  const preferred = planRoute([a, b], bound, true)
  assert.equal(preferred.decision.route, b)
  assert.equal(preferred.selection.actualStrategy, 'priority')
  assert.equal(preferred.refinement, null)
})
