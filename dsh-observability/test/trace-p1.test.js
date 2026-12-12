import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTraceCapture, newTraceId, newSpanId, newEventId } from '../capture-trace.js'
import { openDatabase } from '../database.js'

const now = () => Date.now()

function harness() {
  const rows = []
  const capture = createTraceCapture(row => rows.push(row), {})
  let clock = now() - 60000
  return {
    capture, rows,
    session(id, opts = {}) {
      const header = { id }
      if (opts.parent) header.parentSession = opts.parent
      return { header, isOwnSeq: opts.isOwnSeq ?? (() => true) }
    },
    feed(s, events) {
      for (const event of events) {
        clock += 10
        capture.sessionEvent(s, { type: event.type, seq: event.seq ?? clock, time: event.time ?? clock, data: event.data })
      }
    },
  }
}

async function dbFixture(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-p1-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const db = openDatabase({ databasePath, profile: 'test', retentionDays: 30,
    pricing: extra.pricing ?? [], trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')
  t.after(() => db.close())
  return db
}
function detail(db, traceId) { return db.query({ view: 'trace', traceId, limit: 100 }) }

const memoryEvent = (sessionId, over = {}) => ({ schemaVersion: 1, eventId: newEventId(), traceId: '', spanId: '',
  sessionId, source: 'memory', spanKind: 'memory.recall', kind: 'memory.completed', occurredMs: now(),
  attributes: { operation: 'recall', opId: 'op-' + Math.random().toString(36).slice(2, 8), outcome: 'ok' },
  ...over })

const modelCall = (traceId, over = {}) => ({ schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(),
  sessionId: over.sessionId ?? 'sess', source: 'llm', spanKind: 'model.call', kind: 'model.completed',
  occurredMs: over.occurredMs ?? now(), attributes: {
    outcome: 'completed', executedModel: over.executedModel ?? 'deepseek-official/deepseek-v4-pro',
    usage: over.usage ?? { inputTokens: 1000, outputTokens: 500 },
  } })

// ---- A1 — Bounded metadata read (SQL pushdown, no full-tree JSON.parse) -----

test('A1 trace metadata is bounded and flagged incomplete beyond the limit', async t => {
  const db = await dbFixture(t)
  const traceId = newTraceId()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a1',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
  ]
  // 501 metadata spans exceed METADATA_LIMIT (500) → metaComplete=false, no full parse.
  for (let i = 0; i < 501; i++) {
    rows.push(modelCall(traceId, { executedModel: `p${i % 7}/m${i}`, usage: { inputTokens: 1, outputTokens: 1 } }))
  }
  assert.equal(db.writeTrace(rows).inserted, rows.length)

  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  const item = page.traces[0]
  assert.equal(item.spanCount, 502)
  assert.equal(item.metaComplete, false)
  assert.ok(item.models.length <= 500)
  assert.equal(item.truncated, true)
})

test('A1 100 traces list returns per-trace model + verdict with complete metadata', async t => {
  const db = await dbFixture(t, { pricing: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro',
    currency: 'USD', since: 0, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }] })
  const all = []
  for (let i = 0; i < 100; i++) {
    const traceId = newTraceId()
    all.push(
      { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a1b',
        source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
      modelCall(traceId, { usage: { inputTokens: 1000, outputTokens: 500 } }),
      { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a1b',
        source: 'review', spanKind: 'review.result', kind: 'review.recorded', occurredMs: now(),
        attributes: { reviewOfSpanId: newSpanId(), targetRevision: 'r1', verdict: 'pass' } },
    )
  }
  assert.equal(db.writeTrace(all).inserted, all.length)
  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  assert.equal(page.traces.length, 100)
  for (const item of page.traces) {
    assert.equal(item.metaComplete, true)
    assert.deepEqual(item.models, ['deepseek-official/deepseek-v4-pro'])
    assert.deepEqual(item.modelCounts, { 'deepseek-official/deepseek-v4-pro': 1 })
    assert.equal(item.verdict, 'pass')
    assert.deepEqual(item.verdicts, ['pass'])
    assert.ok(item.cost)
  }
})

test('C models is a sorted deduped string[] (client-compatible); counts in modelCounts', async t => {
  const db = await dbFixture(t)
  const traceId = newTraceId()
  const base = now()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-c',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: base - 10, attributes: {} },
    modelCall(traceId, { occurredMs: base, executedModel: 'bb/two', usage: { inputTokens: 1, outputTokens: 1 } }),
    modelCall(traceId, { occurredMs: base + 1, executedModel: 'aa/one', usage: { inputTokens: 1, outputTokens: 1 } }),
    modelCall(traceId, { occurredMs: base + 2, executedModel: 'bb/two', usage: { inputTokens: 1, outputTokens: 1 } }),
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-c',
      source: 'review', spanKind: 'review.result', kind: 'review.recorded', occurredMs: base + 3,
      attributes: { reviewOfSpanId: newSpanId(), targetRevision: 'r1', verdict: 'fail' } },
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-c',
      source: 'review', spanKind: 'review.result', kind: 'review.recorded', occurredMs: base + 4,
      attributes: { reviewOfSpanId: newSpanId(), targetRevision: 'r2', verdict: 'pass' } },
  ]
  assert.equal(db.writeTrace(rows).inserted, rows.length)
  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  const item = page.traces[0]
  // models stays a plain string[] (sorted + deduped) so client traceModelChips
  // never renders an object; counts move to the separate modelCounts field.
  assert.ok(Array.isArray(item.models))
  assert.ok(item.models.every(m => typeof m === 'string'))
  assert.deepEqual(item.models, ['aa/one', 'bb/two'])
  assert.deepEqual(item.modelCounts, { 'aa/one': 1, 'bb/two': 2 })
  // verdict keeps the latest single value; verdicts keeps the full set.
  assert.equal(item.verdict, 'pass')
  assert.deepEqual(item.verdicts, ['fail', 'pass'])
  assert.equal(item.metaComplete, true)
})

// ---- A2 — session↔trace ownership on ingest --------------------------------

test('A2 ingest rejects a non-empty traceId claimed by a different session', () => {
  const { capture, rows, session, feed } = harness()
  const s = session('sess-a2')
  feed(s, [{ type: 'turn/start', seq: 1, time: now() - 5000, data: { turn: 1 } }])
  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  assert.ok(run)

  // Wrong/stale unrelated traceId must not inject into another trace.
  const wrong = capture.ingest(memoryEvent('sess-a2', { traceId: newTraceId(), spanId: newSpanId() }))
  assert.deepEqual(wrong, { accepted: false, reason: 'trace-session-mismatch' })

  // The session's own (current) traceId is owned → accepted.
  const own = capture.ingest(memoryEvent('sess-a2', { traceId: run.traceId, spanId: newSpanId() }))
  assert.deepEqual(own, { accepted: true })
})

test('A2 ingest accepts a stale traceId only when it belongs to a recent turn window', () => {
  const { capture, rows, session, feed } = harness()
  const t0 = now() - 5000
  const s = session('sess-a2stale')
  feed(s, [
    { type: 'turn/start', seq: 1, time: t0, data: { turn: 1 } },
    { type: 'turn/end', seq: 2, time: t0 + 5, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 3, time: t0 + 10, data: { turn: 2 } },
  ])
  const run1 = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  const run2 = rows.filter(r => r.spanKind === 'agent.run' && r.kind === 'span.started')[1]
  assert.ok(run1 && run2)

  // run1 is a recent turn → still owned (recentRuns window), accepted.
  const staleOwned = capture.ingest(memoryEvent('sess-a2stale', { traceId: run1.traceId, spanId: newSpanId() }))
  assert.deepEqual(staleOwned, { accepted: true })
  // A fabricated traceId that never belonged to this session is rejected.
  const forged = capture.ingest(memoryEvent('sess-a2stale', { traceId: newTraceId(), spanId: newSpanId() }))
  assert.deepEqual(forged, { accepted: false, reason: 'trace-session-mismatch' })
})

// ---- A3 — Unknown version rejected at entry with metadata-only coverage -----

test('A3 unknown schemaVersion yields bounded coverage even without a runtime', () => {
  const { capture, rows } = harness()
  const r = capture.ingest({ schemaVersion: 3, eventId: newEventId(), traceId: '', spanId: '',
    sessionId: 'sess-a3', source: 'runtime', spanKind: 'agent.run', kind: 'span.started',
    occurredMs: now(), attributes: {} })
  assert.deepEqual(r, { accepted: false, reason: 'schema-version' })
  const cov = rows.find(row => row.kind === 'trace.coverage')
  assert.ok(cov, 'bounded metadata-only coverage emitted without an active runtime')
  assert.equal(cov.attributes.reasonCode, 'unknown-schema')
  assert.equal(cov.attributes.state, 'dropped')
  // The v3 body is never stored.
  assert.equal(rows.find(row => row.schemaVersion === 3), undefined)
})

// ---- A4 — Cost priced by span startedMs, grouped by currency+source ---------

test('A4 mixed currencies are never summed; missing price is counted as unpriced', async t => {
  const db = await dbFixture(t, { pricing: [
    { provider: 'deepseek-official', model: 'deepseek-v4-pro', currency: 'USD', since: 0, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    { provider: 'mistral', model: 'mistral-large', currency: 'EUR', since: 0, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  ] })
  const traceId = newTraceId()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a4',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
    modelCall(traceId, { executedModel: 'deepseek-official/deepseek-v4-pro', usage: { inputTokens: 1000000, outputTokens: 500000 } }),
    modelCall(traceId, { executedModel: 'mistral/mistral-large', usage: { inputTokens: 1000000, outputTokens: 1000000 } }),
    modelCall(traceId, { executedModel: 'unknown/noprice', usage: { inputTokens: 1000, outputTokens: 1000 } }),
  ]
  assert.equal(db.writeTrace(rows).inserted, rows.length)

  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  const item = page.traces[0]
  // USD 1.5 + EUR 2.0 in two groups → no single cost, grouped by currency+source.
  assert.equal(item.cost, null)
  assert.deepEqual(Object.keys(item.costs).sort(), ['EUR estimate', 'USD estimate'])
  assert.equal(item.costs['USD estimate'], 1.5)
  assert.equal(item.costs['EUR estimate'], 2)
  assert.equal(item.costKnown, 2)
  assert.equal(item.unpriced, 1)
})

test('A4 price is selected by span startedMs, not the newest config', async t => {
  const base = now()
  const db = await dbFixture(t, { pricing: [
    { provider: 'deepseek-official', model: 'deepseek-v4-pro', currency: 'USD', since: 0, input: 1, output: 0, cacheRead: 0, cacheWrite: 0 },
    { provider: 'deepseek-official', model: 'deepseek-v4-pro', currency: 'USD', since: base, input: 10, output: 0, cacheRead: 0, cacheWrite: 0 },
  ] })
  const traceId = newTraceId()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a4t',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: base - 10, attributes: {} },
    // startedMs base-500 (< since base) → input rate 1; base+1500 (>= base) → input rate 10.
    modelCall(traceId, { occurredMs: base - 500, executedModel: 'deepseek-official/deepseek-v4-pro', usage: { inputTokens: 1000000, outputTokens: 0 } }),
    modelCall(traceId, { occurredMs: base + 1500, executedModel: 'deepseek-official/deepseek-v4-pro', usage: { inputTokens: 1000000, outputTokens: 0 } }),
  ]
  assert.equal(db.writeTrace(rows).inserted, rows.length)
  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  const item = page.traces[0]
  // 1.0 (old rate) + 10.0 (new rate) in a single USD group.
  assert.equal(item.costKnown, 2)
  assert.equal(item.cost.currency, 'USD')
  assert.equal(item.cost.amount, 11)
})

// ---- B — CallId trim + seq/format dedup + rapid-turn window + isolation -----

test('B >4 rapid turns keep the correlation window so an early turn is not misattributed', () => {
  const { capture, rows, session, feed } = harness()
  const t0 = now() - 5000
  const s = session('sess-rapid')
  for (let turn = 1; turn <= 6; turn++) {
    feed(s, [
      { type: 'turn/start', seq: turn * 2 - 1, time: t0 + turn * 10, data: { turn } },
      { type: 'turn/end', seq: turn * 2, time: t0 + turn * 10 + 5, data: { turn, reason: { kind: 'completed' } } },
    ])
  }
  const runs = rows.filter(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  assert.equal(runs.length, 6)
  const turn1 = runs[0]

  const mem = capture.ingest(memoryEvent('sess-rapid', { occurredMs: t0 + 12, attributes: {
    operation: 'recall', opId: 'op-r1', callId: 'call-r1', outcome: 'ok' } }))
  assert.deepEqual(mem, { accepted: true })
  const m = rows.find(r => r.kind === 'memory.completed')
  assert.equal(m.traceId, turn1.traceId, 'late event must correlate to turn 1, not turn 6')
})

test('B missing isOwnSeq isolates (never fabricates spans) for sequenced events', () => {
  const { capture, rows, feed } = harness()
  const s = { header: { id: 'sess-noown' } } // no isOwnSeq function
  feed(s, [{ type: 'turn/start', seq: 1, time: now() - 5000, data: { turn: 1 } }])
  assert.equal(rows.filter(r => r.kind === 'span.started').length, 0,
    'a session without isOwnSeq must be conservatively isolated')
})

// ---- D — Version cross-plugin feedback: additive v2 reader/ingest -----------

test('D v2 context selection and verified delivery are read as metadata-only spans', async t => {
  const db = await dbFixture(t)
  const traceId = newTraceId()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
    { schemaVersion: 2, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d',
      source: 'runtime', spanKind: 'context.selection', kind: 'context.selected', occurredMs: now(),
      attributes: { selectionId: 'sel1', providerId: 'p1', model: 'm', tokenCount: 10, verified: true } },
    { schemaVersion: 2, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d',
      source: 'delivery', spanKind: 'delivery.verified', kind: 'delivery.verified', occurredMs: now(),
      attributes: { deliveryId: 'd1', selectionId: 'sel1', verifiedBy: 'v', verifiedAtMs: now() } },
  ]
  assert.equal(db.writeTrace(rows).inserted, rows.length)
  const full = detail(db, traceId)
  assert.equal(full.spans.length, 3)
  assert.ok(full.spans.some(sp => sp.kind === 'context.selection'))
  assert.ok(full.spans.some(sp => sp.kind === 'delivery.verified'))
})

test('D v2 model usage is counted only when independently verified', async t => {
  const db = await dbFixture(t, { pricing: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro',
    currency: 'USD', since: 0, input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }] })
  const traceId = newTraceId()
  const base = now()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d2',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: base - 10, attributes: {} },
    // v2 model.completed WITHOUT verified → usage stripped, not counted.
    { schemaVersion: 2, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d2',
      source: 'llm', spanKind: 'model.call', kind: 'model.completed', occurredMs: base,
      attributes: { outcome: 'completed', executedModel: 'deepseek-official/deepseek-v4-pro',
        usage: { inputTokens: 1000000, outputTokens: 1000000 } } },
    // v2 model.completed WITH verified=true → usage counted.
    { schemaVersion: 2, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d2',
      source: 'llm', spanKind: 'model.call', kind: 'model.completed', occurredMs: base + 1,
      attributes: { outcome: 'completed', executedModel: 'deepseek-official/deepseek-v4-pro', verified: true,
        usage: { inputTokens: 1000000, outputTokens: 1000000 } } },
  ]
  assert.equal(db.writeTrace(rows).inserted, rows.length)
  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  const item = page.traces[0]
  assert.equal(item.costKnown, 1, 'only the verified v2 model usage is priced')
  assert.equal(item.cost.currency, 'USD')
  assert.equal(item.cost.amount, 2)
})

test('D mixed v1 and v2 events coexist in one trace without degrading v1', async t => {
  const db = await dbFixture(t)
  const traceId = newTraceId()
  const rows = [
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d3',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
    { schemaVersion: 2, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-d3',
      source: 'runtime', spanKind: 'context.selection', kind: 'context.selected', occurredMs: now(),
      attributes: { selectionId: 'sel1', verified: true } },
  ]
  assert.equal(db.writeTrace(rows).inserted, 2)
  const full = detail(db, traceId)
  assert.equal(full.spans.length, 2)
})
