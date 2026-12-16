import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../database.js'
import { apply } from '../index.js'
import { createCapture } from '../capture.js'

const TRACE_A = 'deadbeef'.repeat(4)
const TRACE_B = 'cafebabe'.repeat(4)
const CANARY_SESSION = 'canary-session-6d1f4e9a'
const OTHER_SESSION = 'fixture-session-b'
const CANARY_MODEL = 'canary-model-9b2c7d1e'
const CANARY_CONTENT = 'CANARY-PRIVATE-CONTENT-4f8a2c'
const TO = 1_700_000_000_000
const FROM = TO - 86400000

const ZERO_USAGE = {
  tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
  usageKnown: 0, inputKnown: 0, outputKnown: 0, totalKnown: 0, cacheReadKnown: 0, cacheWriteKnown: 0,
  costKnown: 0, costs: {},
}

// Replay synthetic host events through session capture so the resulting model
// span carries the same normalized usage/cost shape as production data.
function modelSpanRows({ sid, at, model, provider = 'mock', usage, cost }) {
  const rows = []
  const capture = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const session = { id: sid, header: { version: 4 }, isOwnSeq: seq => seq >= 0 }
  const ev = (seq, type, data) => capture.event(session, { seq, time: at, type, data })
  ev(0, 'turn/start', { turn: 1 })
  ev(1, 'step/start', { turn: 1, step: 1 })
  ev(2, 'request/header', { header: { config: { provider, model } } })
  ev(3, 'assistant/message', {
    turn: 1, step: 1,
    message: { source: { kind: 'model', provider, model }, content: [] },
    usage: cost ? { ...usage, cost } : usage,
  })
  return rows
}

let serial = 0
function traceRow(kind, attributes, { occurredMs, sessionId = CANARY_SESSION, traceId = TRACE_A }) {
  serial += 1
  const up = serial.toString(16).padStart(32, '0')
  return {
    schemaVersion: 1,
    eventId: up,
    traceId,
    spanId: 'sp_' + up.slice(-24),
    sessionId,
    source: 'fixture',
    spanKind: 'fixture',
    kind,
    occurredMs,
    attributes,
  }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-usage-summary-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'usage.sqlite3')
  return { databasePath,
    config: { databasePath, profile: 'test', retentionDays: 30, pricing: [],
      trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } } }
}

test('usage summary aggregates counts within the profile and time window only', async t => {
  const { config } = await fixture(t)

  let at = FROM - 1000
  const next = () => (at += 1000)
  const rows = [
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project', fallback:false }, { occurredMs: next() }),
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project', fallback:false }, { occurredMs: next() }),
    traceRow('memory.completed', { operation:'recall', outcome:'zero', mode:'semantic', scope:'project', fallback:false }, { occurredMs: next() }),
    traceRow('memory.completed', { operation:'recall', outcome:'error', mode:'keyword', scope:'project', fallback:true }, { occurredMs: next(), sessionId: OTHER_SESSION, traceId: TRACE_B }),
    traceRow('memory.completed', { operation:'save', outcome:'ok', scope:'project', content: CANARY_CONTENT }, { occurredMs: next() }),
    traceRow('memory.completed', {}, { occurredMs: next() }),
    traceRow('routing.decided', { recommendedModel: CANARY_MODEL, requestedModel: CANARY_MODEL, mode:'balanced', reasonCode:'selected', prompt: CANARY_CONTENT }, { occurredMs: next() }),
    traceRow('routing.decided', { recommendedModel:'', mode:'balanced', reasonCode:'no-eligible-route' }, { occurredMs: next(), sessionId: OTHER_SESSION, traceId: TRACE_B }),
    traceRow('routing.decided', { mode:'balanced' }, { occurredMs: next() }),
    traceRow('routing.decided', { recommendedModel: CANARY_MODEL, mode:'balanced', reasonCode:'no-eligible-route' }, { occurredMs: next() }),
    traceRow('context.selected', { tokenCount: 100, content: CANARY_CONTENT }, { occurredMs: next() }),
    traceRow('context.selected', { tokenCount: 300 }, { occurredMs: next(), sessionId: OTHER_SESSION, traceId: TRACE_B }),
    traceRow('context.selected', { tokenCount: '500' }, { occurredMs: next() }),
    traceRow('context.selected', {}, { occurredMs: next() }),
    traceRow('model.completed', { outcome:'completed', executedModel: CANARY_MODEL, usage:{ inputTokens:7 } }, { occurredMs: next() }),
    traceRow('model.completed', { outcome:'error', failureCode:'provider-error', message: CANARY_CONTENT }, { occurredMs: next(), sessionId: OTHER_SESSION, traceId: TRACE_B }),
    traceRow('model.completed', { outcome:'completed' }, { occurredMs: next() }),
    traceRow('trace.coverage', { state:'dropped', reasonCode:'unknown-schema', droppedCount:1, source:'observability' }, { occurredMs: next() }),
    traceRow('trace.coverage', { state:'degraded', reasonCode:'queue-overflow' }, { occurredMs: TO - 1, sessionId: OTHER_SESSION, traceId: TRACE_B }),
  ]
  const outside = [
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project', fallback:false }, { occurredMs: FROM - 1 }),
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project', fallback:false }, { occurredMs: TO }),
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project', fallback:false }, { occurredMs: TO + 1000 }),
  ]

  const other = openDatabase({ ...config, profile: 'other' }, 'seed-other')
  other.writeTrace([
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project' }, { occurredMs: FROM + 500, sessionId:'other-session', traceId: TRACE_B }),
    traceRow('routing.decided', { recommendedModel: CANARY_MODEL, mode:'balanced', reasonCode:'selected' }, { occurredMs: FROM + 600, sessionId:'other-session' }),
  ])
  other.close()

  const db = openDatabase(config, 'run')
  t.after(() => db.close())
  const written = db.writeTrace([...rows, ...outside])
  assert.equal(written.inserted, rows.length + outside.length)
  assert.equal(written.invalid, 0)
  assert.equal(written.unknown, 0)

  const result = db.query({ view:'usage', from: FROM, to: TO })
  assert.deepEqual(Object.keys(result).sort(),
    ['coverage', 'context', 'from', 'memory', 'model', 'routing', 'to', 'traceCoverage', 'usage'].sort())
  assert.equal(result.from, FROM)
  assert.equal(result.to, TO)
  assert.deepEqual(result.usage, ZERO_USAGE)
  assert.deepEqual({ ...result.coverage },
    { events: 19, sessions: 2, traces: 2, first_ms: FROM, last_ms: TO - 1 })

  const pick = (list, expected) => list.find(row => Object.entries(expected).every(([k, v]) => row[k] === v))
  assert.equal(result.memory.length, 5)
  assert.equal(pick(result.memory, { operation:'recall', outcome:'ok', mode:'semantic', scope:'project' }).n, 2)
  assert.equal(pick(result.memory, { operation:'recall', outcome:'zero', mode:'semantic' }).n, 1)
  assert.equal(pick(result.memory, { operation:'recall', outcome:'error', mode:'keyword' }).n, 1)
  assert.equal(pick(result.memory, { operation:'save', outcome:'ok', scope:'project' }).n, 1)
  assert.equal(pick(result.memory, { operation:'unknown', outcome:'unknown' }).n, 1)
  for (const row of result.memory) for (const key of ['operation', 'outcome', 'mode', 'scope', 'fallback', 'n'])
    assert.ok(key in row, key)

  assert.equal(result.routing.length, 3)
  assert.equal(pick(result.routing, { signal:'recommended', mode:'balanced', reasonCode:'selected' }).n, 1)
  assert.equal(pick(result.routing, { signal:'no-eligible-route', mode:'balanced', reasonCode:'no-eligible-route' }).n, 2)
  assert.equal(pick(result.routing, { signal:'unknown', mode:'balanced' }).n, 1)
  assert.equal(result.routing.some(row => 'recommendedModel' in row || 'requestedModel' in row), false)

  assert.deepEqual({ ...result.context }, { selections: 4, meanTokens: 200, measured: 2 })
  assert.equal(result.model.length, 2)
  assert.equal(pick(result.model, { outcome:'completed' }).n, 2)
  assert.equal(pick(result.model, { outcome:'error', failureCode:'provider-error' }).n, 1)
  assert.equal(result.traceCoverage.length, 2)
  assert.equal(pick(result.traceCoverage, { state:'dropped', reasonCode:'unknown-schema' }).n, 1)
  assert.equal(pick(result.traceCoverage, { state:'degraded', reasonCode:'queue-overflow' }).n, 1)

  const serialized = JSON.stringify(result)
  for (const canary of [CANARY_SESSION, CANARY_MODEL, CANARY_CONTENT, TRACE_A, TRACE_B]) {
    assert.equal(serialized.includes(canary), false, 'usage summary leaked a private fixture value')
  }
  assert.equal(serialized.includes('"profile"'), false)
})

test('usage summary on an empty trace store returns zero counts', async t => {
  const { config } = await fixture(t)
  const db = openDatabase({ ...config, trace: undefined }, 'run')
  t.after(() => db.close())
  const result = db.query({ view:'usage', from: FROM, to: TO })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    from: FROM,
    to: TO,
    coverage: { events: 0, sessions: 0, traces: 0, first_ms: null, last_ms: null },
    memory: [], routing: [], context: { selections: 0, meanTokens: null, measured: 0 },
    model: [], traceCoverage: [], usage: ZERO_USAGE,
  })
})

test('usage summary aggregates token sums and separates costs from model spans', async t => {
  const { config } = await fixture(t)
  const pricing = [
    { provider: 'mock', model: 'fixture-eur-estimate', currency: 'EUR', since: 0,
      input: 2, output: 4, cacheRead: 1, cacheWrite: 0.5 },
    { provider: 'mock', model: 'fixture-usd-estimate', currency: 'USD', since: 0,
      input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0.25 },
  ]
  const shared = { ...config, pricing }

  const other = openDatabase({ ...shared, profile: 'other' }, 'seed-other')
  other.write(modelSpanRows({ sid: 'other-session', at: FROM + 10, model: 'fixture-provider',
    usage: { inputTokens: 5000, outputTokens: 4000, totalTokens: 9000 }, cost: { amount: 50, currency: 'USD' } }))
  other.close()

  const db = openDatabase(shared, 'run')
  t.after(() => db.close())

  assert.deepEqual(db.query({ view:'usage', from: FROM, to: TO }).usage, ZERO_USAGE)

  const at = offset => FROM + offset
  const spans = [
    // Included at the lower boundary; provider-reported charge in USD.
    { sid: `${CANARY_SESSION}-0`, at: FROM, model: 'fixture-boundary', usage: { totalTokens: 5 } },
    { sid: `${CANARY_SESSION}-1`, at: at(1000), model: CANARY_MODEL,
      usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14, cacheReadTokens: 3, cacheWriteTokens: 1 },
      cost: { amount: 0.03, currency: 'USD' } },
    { sid: `${CANARY_SESSION}-2`, at: at(2000), model: 'fixture-provider',
      usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 }, cost: { amount: 0.02, currency: 'USD' } },
    // No provider charge: the configured EUR pricing produces an estimate.
    { sid: `${CANARY_SESSION}-3`, at: at(3000), model: 'fixture-eur-estimate',
      usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 } },
    // A second currency and source group, with cache-token fields known.
    { sid: `${CANARY_SESSION}-4`, at: at(4000), model: 'fixture-usd-estimate',
      usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500, cacheReadTokens: 100, cacheWriteTokens: 50 } },
    // Only totalTokens is reported: field coverage must stay per-field.
    { sid: `${CANARY_SESSION}-5`, at: at(5000), model: 'fixture-total-only', usage: { totalTokens: 77 } },
    // Half-open window: both edges are outside.
    { sid: `${CANARY_SESSION}-before`, at: FROM - 1, model: 'fixture-provider',
      usage: { inputTokens: 9000, outputTokens: 9000, totalTokens: 9000 }, cost: { amount: 99, currency: 'USD' } },
    { sid: `${CANARY_SESSION}-at-to`, at: TO, model: 'fixture-provider',
      usage: { inputTokens: 8000, outputTokens: 8000, totalTokens: 8000 }, cost: { amount: 88, currency: 'USD' } },
    { sid: `${CANARY_SESSION}-after`, at: TO + 1000, model: 'fixture-provider',
      usage: { inputTokens: 7000, outputTokens: 7000, totalTokens: 7000 }, cost: { amount: 77, currency: 'USD' } },
  ]
  const written = db.write(spans.flatMap(span => modelSpanRows(span)))
  assert.equal(written.unknown, 0)

  const result = db.query({ view:'usage', from: FROM, to: TO })
  const { usage } = result
  assert.deepEqual(usage.tokens, { input: 1112, output: 555, total: 1749, cacheRead: 103, cacheWrite: 51 })
  assert.deepEqual(Object.keys(usage.tokens).sort(), ['cacheRead', 'cacheWrite', 'input', 'output', 'total'])
  assert.equal(usage.usageKnown, 6)
  assert.equal(usage.inputKnown, 4)
  assert.equal(usage.outputKnown, 4)
  assert.equal(usage.totalKnown, 6)
  assert.equal(usage.cacheReadKnown, 2)
  assert.equal(usage.cacheWriteKnown, 2)
  assert.equal(usage.costKnown, 4)
  assert.deepEqual(Object.keys(usage.costs).sort(), ['EUR estimate', 'USD estimate', 'USD provider'])
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`)
  close(usage.costs['USD provider'], 0.05)
  close(usage.costs['EUR estimate'], 0.0004)
  close(usage.costs['USD estimate'], 0.0020625)

  const serialized = JSON.stringify(result)
  for (const canary of [CANARY_SESSION, CANARY_MODEL]) {
    assert.equal(serialized.includes(canary), false, 'usage summary leaked a private span fixture value')
  }
  const usageText = JSON.stringify(usage)
  for (const forbidden of ['reported.model', 'requested.model', 'models', 'profile', 'model', 'session', 'trace']) {
    assert.equal(usageText.includes(forbidden), false, `usage object leaked ${forbidden}`)
  }
  for (const key of ['reported.model', 'requested.model', 'models', 'profile']) {
    assert.equal(Object.hasOwn(usage, key), false)
  }
})

test('usage_summary tool registers with a bounded days parameter and fails closed', async t => {
  const { databasePath, config } = await fixture(t)
  const seed = openDatabase(config, 'seed')
  seed.writeTrace([
    traceRow('memory.completed', { operation:'recall', outcome:'ok', mode:'semantic', scope:'project', fallback:false },
      { occurredMs: Date.now() - 1000 }),
  ])
  seed.close()

  const tools = {}, disposers = []
  const ctx = {
    baseUrl: '',
    sessions: new Map(),
    get: () => undefined,
    effect(fn) { const off = fn(); if (typeof off === 'function') disposers.push(off) },
    on() {},
    provide() { return () => {} },
    inject(keys, fn) {
      if (keys.includes('tools')) fn({ effect: ctx.effect, tools: { register(tool) {
        tools[tool.name] = tool
        return () => { delete tools[tool.name] }
      } } })
      else if (keys.includes('sessionProjections')) fn({ effect: ctx.effect,
        sessionProjections: { onEventChanged: () => () => {} } })
    },
  }
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    for (const dispose of disposers.reverse()) await dispose?.()
  }
  t.after(cleanup)
  apply(ctx, { databasePath, profile:'test', retentionDays:30, execution:{ enabled:false } })

  const tool = tools.usage_summary
  assert.ok(tool)
  assert.equal(tool.name, 'usage_summary')
  assert.equal(tool.isConcurrencySafe(), true)
  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.parameters.properties.days, { type:'integer', minimum:1, maximum:3650,
    description:'Trailing window in days, default 30.' })

  const result = await tool.execute({}, { agent: { session: { id: 'ignored' } } })
  assert.equal(result.available, true)
  assert.equal(result.coverage.events, 1)
  assert.equal(result.memory[0].n, 1)
  assert.equal(result.memory[0].operation, 'recall')
  assert.equal(result.to - result.from, 30 * 86400000)
  const recent = await tool.execute({ days: 1 }, {})
  assert.equal(recent.available, true)
  assert.equal(recent.to - recent.from, 86400000)
  assert.deepEqual(await tool.execute({ days: 0 }, {}), { available:false, reason:'unavailable' })
  assert.deepEqual(await tool.execute({ days: 3651 }, {}), { available:false, reason:'unavailable' })

  await cleanup()
  assert.deepEqual(await tool.execute({}, {}), { available:false, reason:'unavailable' })
})
