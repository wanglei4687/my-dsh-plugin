// R3 controlled-verification regression suite (synthetic only — no live providers,
// no secrets, no private records). Exercises the pure scoring/selection surface plus
// the SQLite facts/replay store to pin down endpoint-health cooldown, per-revision
// cost/token boundaries, replay across V1/V2/shadow/active × recorded/learn/static,
// and the independence of quality, speed, and tier before ordering. Disabled-first and
// first-terminal exclusion classifications are asserted through public behavior.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { classify, rank, selectV2 } from '../intelligent-routing.js'
import { openRoutingStore } from '../routing-store.js'
import { resolvePool } from '../auxiliary.js'

const review = (provider, model, over = {}) => ({ provider, model, tier: 'frontier', ...over })
const caps95 = { review: 95, reasoning: 95, coding: 95, context: 95 }
const caps90 = { review: 90, reasoning: 90, coding: 90, context: 90 }
const caps85 = { review: 85, reasoning: 85, coding: 85, context: 85 }
const reviewProfile = () => classify({ task: 'review', summary: 'Review deployment', localOnly: false, tools: true, images: false })
const baseReq = (over = {}) => ({ task: 'review', tokens: 10000, outputTokens: 1000, ...over })
const emptyFacts = () => ({ endpoints: {}, feedback: {}, previous: null })
const T = 1_700_000_000_000

// ---------------------------------------------------------------------------
// endpoint health cooldown
// ---------------------------------------------------------------------------

test('a 429/5xx failure cools the endpoint and it recovers exactly at the cooldown boundary', () => {
  const a = review('p', 'a', { capabilities: caps95 })
  const b = review('p', 'b', { capabilities: caps85 })
  const facts = { endpoints: { 'p/a': { calls: 1, ok: 0, failureAt: T } }, feedback: {}, previous: null }

  const cooled = selectV2([a, b], baseReq(), reviewProfile(), facts, {}, T + 59999)
  assert.equal(cooled.route.model, 'b', 'inside the window the cooled route loses')
  assert.ok(cooled.ranking.find(r => r.model === 'a').reasons.includes('cooldown'))

  const recovered = selectV2([a, b], baseReq(), reviewProfile(), facts, {}, T + 60000)
  assert.equal(recovered.route.model, 'a', 'at the boundary (strict <) the route is no longer cooled')
  assert.ok(!recovered.ranking.find(r => r.model === 'a').reasons.includes('cooldown'))
})

test('cooldownMs is configurable and the boundary is respected', () => {
  const a = review('p', 'a', { capabilities: caps95 })
  const b = review('p', 'b', { capabilities: caps85 })
  const facts = { endpoints: { 'p/a': { failureAt: T } }, feedback: {}, previous: null }

  assert.equal(selectV2([a, b], baseReq(), reviewProfile(), facts, { cooldownMs: 120000 }, T + 119999).route.model, 'b')
  assert.equal(selectV2([a, b], baseReq(), reviewProfile(), facts, { cooldownMs: 120000 }, T + 120000).route.model, 'a')
})

test('failure cooldown only observes 429 and 5xx, never other 4xx or out-of-range status', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-r3-status-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const cases = [[429, true], [500, true], [503, true], [599, true],
    [400, false], [401, false], [403, false], [404, false], [408, false], [600, false]]
  for (const [status, expectCool] of cases) {
    const store = await openRoutingStore(join(dir, `db-${status}.sqlite3`), join(dir, `legacy-${status}.jsonl`), undefined)
    store.insert({ id: 'x', time: new Date(1000).toISOString(), sessionId: 'root', kind: 'shadow',
      dispatched: { provider: 'p', model: 'm' }, outcome: 'error', httpStatus: status })
    const facts = store.facts('root', null, [{ provider: 'p', model: 'm' }])
    store.close()
    assert.equal(Number.isFinite(facts.endpoints['p/m'].failureAt), expectCool, `httpStatus ${status}`)
  }
})

test('first-terminal exclusion: only the newest call sets failureAt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-r3-first-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = await openRoutingStore(join(dir, 'db.sqlite3'), join(dir, 'legacy.jsonl'), undefined)
  t.after(() => store.close())
  const pool = [{ provider: 'p', model: 'm' }]
  const shadow = (id, time, outcome, httpStatus) => store.insert({ id, time, sessionId: 'root', kind: 'shadow',
    dispatched: { provider: 'p', model: 'm' }, outcome, httpStatus })

  // Older 429 then newer success: the newest call is terminal-success, so no cooldown.
  shadow('old-fail', new Date(1000).toISOString(), 'error', 429)
  shadow('new-ok', new Date(2000).toISOString(), 'stop')
  assert.equal(store.facts('root', null, pool).endpoints['p/m'].failureAt, undefined)

  // A still-newer 429 becomes the newest call and re-arms the cooldown.
  shadow('newer-fail', new Date(3000).toISOString(), 'error', 429)
  assert.ok(Number.isFinite(store.facts('root', null, pool).endpoints['p/m'].failureAt))
})

// ---------------------------------------------------------------------------
// per-revision cost / token boundaries
// ---------------------------------------------------------------------------

test('missing price stays unknown (null), never zero', () => {
  const a = review('p', 'a', { capabilities: caps95 }) // no pricing, no runtimeProfile
  const b = review('p', 'b', { capabilities: caps85 })
  const row = rank([a, b], baseReq(), reviewProfile(), emptyFacts(), {}, 0).ranking.find(r => r.model === 'a')
  assert.equal(row.costUsd, null, 'unknown price must remain null, not 0')
  assert.equal(row.components.cost, 50, 'unknown price scores the neutral cost component')
})

test('costUsd is computed only when input and output prices are known', () => {
  const priced = review('p', 'a', { capabilities: caps95, pricing: { input: 1, output: 2 } })
  const req = { task: 'review', tokens: 10000, outputTokens: 1000 }
  // uncached = 9000 → 9000*1/1e6 + 1000*2/1e6 = 0.011
  assert.equal(rank([priced], req, reviewProfile(), emptyFacts(), {}, 0).ranking[0].costUsd, 0.011)

  const noOutput = { task: 'review', tokens: 10000 } // outputTokens null → unknown
  assert.equal(rank([priced], noOutput, reviewProfile(), emptyFacts(), {}, 0).ranking[0].costUsd, null)
})

test('cache tokens require cache prices; otherwise cost stays unknown', () => {
  const noCachePrice = review('p', 'a', { capabilities: caps95, pricing: { input: 1, output: 2 } })
  const req = { task: 'review', tokens: 10000, outputTokens: 1000, cacheReadTokens: 2000, cacheWriteTokens: 500 }
  assert.equal(rank([noCachePrice], req, reviewProfile(), emptyFacts(), {}, 0).ranking[0].costUsd, null)

  const full = review('p', 'b', { capabilities: caps95, pricing: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0.25 } })
  // uncached = 10000 - 1000 - 2000 - 500 = 6500
  // cost = (6500*1 + 1000*2 + 2000*0.5 + 500*0.25)/1e6 = 9625/1e6
  assert.equal(rank([full], req, reviewProfile(), emptyFacts(), {}, 0).ranking[0].costUsd, 0.009625)
})

test('budget boundary: cost exactly at limit passes, above fails, unknown price fails', () => {
  const priced = review('p', 'a', { capabilities: caps95, pricing: { input: 1, output: 2 } })
  const req = { task: 'review', tokens: 10000, outputTokens: 1000 } // cost = 0.011
  const at = rank([priced], req, reviewProfile(), emptyFacts(), { maxCostUsd: 0.011 }, 0)
  assert.ok(!at.ranking[0].reasons.includes('budget'))
  const above = rank([priced], req, reviewProfile(), emptyFacts(), { maxCostUsd: 0.011 - 1e-9 }, 0)
  assert.ok(above.ranking[0].reasons.includes('budget'))
  const unknown = rank([review('p', 'u', { capabilities: caps95 })], req, reviewProfile(), emptyFacts(), { maxCostUsd: 1 }, 0)
  assert.ok(unknown.ranking[0].reasons.includes('budget'), 'unknown cost is not treated as zero')
})

test('learning feedback is filtered by revision, isolating per-revision quality boundaries', () => {
  const a = review('p', 'a', { capabilities: caps95, revision: 'r1' })
  const b = review('p', 'b', { capabilities: caps85 })
  const facts = { endpoints: {}, previous: null, feedback: { 'p/a': [
    { task: 'review', revision: 'r1', at: T, verdict: 'rework' },
    { task: 'review', revision: 'r1', at: T, verdict: 'rework' },
  ] } }
  // learning off → a (95) wins on raw quality
  assert.equal(selectV2([a, b], baseReq(), reviewProfile(), facts, {}, T).route.model, 'a')
  // learning on + 2 rework samples → a drops below the 70 threshold, b wins
  assert.equal(selectV2([a, b], baseReq(), reviewProfile(), facts, { learning: true, minSamples: 2 }, T).route.model, 'b')
  // a sample tagged with a different revision must not affect route r1
  const otherRevision = { endpoints: {}, previous: null, feedback: { 'p/a': [
    { task: 'review', revision: 'r2', at: T, verdict: 'rework' },
    { task: 'review', revision: 'r2', at: T, verdict: 'rework' },
  ] } }
  assert.equal(selectV2([a, b], baseReq(), reviewProfile(), otherRevision, { learning: true, minSamples: 2 }, T).route.model, 'a')
})

// ---------------------------------------------------------------------------
// independence of quality, speed, and tier before ordering
// ---------------------------------------------------------------------------

test('quality is independent of price and latency; tier gate is independent of quality', () => {
  const expensive = review('p', 'a', { capabilities: caps95, pricing: { input: 10, output: 20 } })
  const cheap = review('p', 'b', { capabilities: caps95, pricing: { input: 0.1, output: 0.2 } })
  const facts = { endpoints: { 'p/a': { calls: 0, ok: 0, latencyMs: 50 }, 'p/b': { calls: 0, ok: 0, latencyMs: 5000 } },
    feedback: {}, previous: null }
  const r = rank([expensive, cheap], baseReq(), reviewProfile(), facts, {}, T)
  const a = r.ranking.find(x => x.model === 'a')
  const b = r.ranking.find(x => x.model === 'b')
  assert.equal(a.components.quality, b.components.quality, 'same capabilities → same quality regardless of price/latency')
  assert.ok(a.components.cost !== b.components.cost, 'different price → different cost component')
  assert.ok(a.components.latency !== b.components.latency, 'different latency → different speed component')

  // Tier is an independent hard gate: a cheap route with top quality still loses a frontier task.
  const cheapTier = review('p', 'cheap', { tier: 'cheap', capabilities: caps95 })
  const frontier = review('p', 'frontier', { capabilities: caps85 })
  const t2 = rank([cheapTier, frontier], baseReq(), reviewProfile(), emptyFacts(), {}, T)
  assert.ok(t2.ranking.find(x => x.model === 'cheap').reasons.includes('tier'))
  assert.equal(t2.route.model, 'frontier', 'tier gate excludes cheap even with the higher quality score')
})

// ---------------------------------------------------------------------------
// disabled-first and first-terminal exclusion through public behavior
// ---------------------------------------------------------------------------

test('disabled routes are excluded before metadata resolution (disabled-first)', async () => {
  const lookedUp = []
  const ctx = { llm: { resolveModelInfo: async (p, m) => { lookedUp.push(`${p}/${m}`); return { context: { contextWindow: 32000 } } } } }
  const rejected = []
  const pool = await resolvePool(ctx, [
    { provider: 'p', model: 'a', tier: 'cheap', enabled: false },
    { provider: 'p', model: 'b', tier: 'cheap' },
  ], { localOnly: false, tools: false, images: false, tokens: 100 },
    [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }], undefined, undefined, rejected)

  assert.equal(rejected[0].reason, 'model-disabled')
  assert.deepEqual(lookedUp, ['p/b'], 'metadata is resolved only for the enabled route')
  assert.deepEqual(pool.map(r => r.model), ['b'])
})

// ---------------------------------------------------------------------------
// replay across V1/V2, shadow/active, recorded/learn/static
// ---------------------------------------------------------------------------

test('V2 shadow replay reproduces a ranked strategy and is mode-agnostic', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-r3-replay-shadow-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const store = await openRoutingStore(databasePath, join(dir, 'legacy.jsonl'), undefined)
  const candidates = [
    { provider: 'p', model: 'a', tier: 'frontier', capabilities: caps90 },
    { provider: 'p', model: 'b', tier: 'frontier', capabilities: caps95 },
  ]
  const replay = { schemaVersion: 2, candidates,
    request: { task: 'review', tokens: 10000, outputTokens: 1000,
      binding: { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'eligible' } },
    profile: { task: 'review', complexity: 'medium', role: null, project: null },
    facts: { endpoints: {}, feedback: {}, previous: null }, settings: {}, now: T }
  store.insert({ id: 'r3-shadow', time: new Date(T).toISOString(), sessionId: 'root', kind: 'delegation-recommendation',
    recommendationId: null, v2: { route: { provider: 'p', model: 'b' }, mode: 'shadow', baseline: null }, replay })
  store.close()

  const { execFileSync } = await import('node:child_process')
  const replayPath = fileURLToPath(new URL('../replay.js', import.meta.url))
  const run = variant => execFileSync(process.execPath, [replayPath, databasePath, variant], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(JSON.parse)
  for (const variant of ['recorded', 'learn', 'static']) {
    const rows = run(variant)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].changed, false, `${variant} replay of a shadow record is unchanged`)
    assert.deepEqual(rows[0].replayed, { provider: 'p', model: 'b' })
  }
})

test('learn replay diverges from recorded/static once rework feedback reaches minSamples', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-r3-replay-learn-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const store = await openRoutingStore(databasePath, join(dir, 'legacy.jsonl'), undefined)
  const candidates = [
    { provider: 'p', model: 'a', tier: 'frontier', capabilities: caps95 },
    { provider: 'p', model: 'b', tier: 'frontier', capabilities: caps90 },
  ]
  const facts = { endpoints: {}, previous: null, feedback: { 'p/a': [
    { task: 'review', revision: 'default', at: T, verdict: 'rework' },
    { task: 'review', revision: 'default', at: T, verdict: 'rework' },
  ] } }
  const replay = { schemaVersion: 2, candidates,
    request: { task: 'review', tokens: 10000, outputTokens: 1000 },
    profile: { task: 'review', complexity: 'medium', role: null, project: null },
    facts, settings: { minSamples: 2 }, now: T }
  store.insert({ id: 'r3-learn', time: new Date(T).toISOString(), sessionId: 'root', kind: 'delegation-recommendation',
    recommendationId: null, v2: { route: { provider: 'p', model: 'a' }, mode: 'active', baseline: null }, replay })
  store.close()

  const { execFileSync } = await import('node:child_process')
  const replayPath = fileURLToPath(new URL('../replay.js', import.meta.url))
  const run = variant => execFileSync(process.execPath, [replayPath, databasePath, variant], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.equal(run('recorded')[0].changed, false, 'recorded replay keeps the as-recorded settings')
  assert.equal(run('static')[0].changed, false, 'static replay forces learning off')
  assert.equal(run('learn')[0].changed, true, 'learn replay re-ranks with learning on')
  assert.deepEqual(run('learn')[0].replayed, { provider: 'p', model: 'b' })
})

test('V1 legacy replay without schemaVersion keeps the single-pin rank path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-r3-replay-v1-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const store = await openRoutingStore(databasePath, join(dir, 'legacy.jsonl'), undefined)
  const candidates = [
    { provider: 'p', model: 'x', tier: 'cheap', capabilities: caps95 },
    { provider: 'p', model: 'y', tier: 'frontier', capabilities: caps95 },
  ]
  store.insert({ id: 'r3-v1', time: new Date(T).toISOString(), sessionId: 'root', kind: 'delegation-recommendation',
    recommendationId: null, policyId: 'legacy',
    v2: { route: { provider: 'p', model: 'x' }, mode: 'shadow', baseline: null, ranking: [], rejected: [] },
    replay: { candidates, request: { task: 'review', tokens: 9000, taskModel: { review: 'p/x' } },
      profile: { task: 'review', complexity: 'medium', role: null, project: null },
      facts: { endpoints: {}, feedback: {}, previous: null }, settings: {}, now: T } })
  store.close()

  const { execFileSync } = await import('node:child_process')
  const replayPath = fileURLToPath(new URL('../replay.js', import.meta.url))
  const rows = execFileSync(process.execPath, [replayPath, databasePath], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].changed, false)
  assert.deepEqual(rows[0].replayed, { provider: 'p', model: 'x' }, 'single pin exempts the cheap tier')
})
