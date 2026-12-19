import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTraceCapture, newTraceId, newSpanId, newEventId } from '../capture-trace.js'
import { openDatabase } from '../database.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = name => JSON.parse(readFileSync(join(here, 'fixtures', name), 'utf8'))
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
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-regress-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const db = openDatabase({ databasePath, profile: 'test', retentionDays: 30,
    pricing: extra.pricing ?? [], trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')
  t.after(() => db.close())
  return db
}
function detail(db, traceId) {
  return db.query({ view: 'trace', traceId, limit: 100 })
}

const memoryEvent = (sessionId, over = {}) => ({ schemaVersion: 1, eventId: newEventId(), traceId: '', spanId: '',
  sessionId, source: 'memory', spanKind: 'memory.recall', kind: 'memory.completed', occurredMs: now(),
  attributes: { operation: 'recall', opId: 'op-' + Math.random().toString(36).slice(2, 8), outcome: 'ok' },
  ...over })

// ---- O1 — Correlate events with their originating turn ---------------------

test('O1 late memory event correlates to its originating turn, not the active one', () => {
  const { capture, rows, session, feed } = harness()
  const t0 = now() - 5000
  const s = session('sess-late')
  feed(s, [
    { type: 'turn/start', seq: 1, time: t0, data: { turn: 1 } },
    { type: 'tool/call', seq: 2, time: t0 + 5, data: { turn: 1, step: 1, callId: 'call-late', name: 'memory_recall' } },
    { type: 'tool/result', seq: 3, time: t0 + 8, data: { turn: 1, step: 1, callId: 'call-late', message: { role: 'tool', toolCallId: 'call-late' } } },
    { type: 'turn/end', seq: 4, time: t0 + 10, data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  const runs = rows.filter(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  const turn1Run = runs[0]
  const turn1Tool = rows.find(r => r.spanKind === 'tool.call' && r.kind === 'span.started')
  assert.ok(turn1Run && turn1Tool)

  feed(s, [{ type: 'turn/start', seq: 5, time: t0 + 20, data: { turn: 2 } }])
  const turn2Run = rows.filter(r => r.spanKind === 'agent.run' && r.kind === 'span.started')[1]
  assert.ok(turn2Run)
  assert.notEqual(turn1Run.traceId, turn2Run.traceId)

  const accepted = capture.ingest(memoryEvent('sess-late', {
    occurredMs: t0 + 9,
    attributes: { operation: 'recall', opId: 'op-late', callId: 'call-late', outcome: 'ok' },
  }))
  assert.deepEqual(accepted, { accepted: true })
  const memory = rows.find(r => r.kind === 'memory.completed')
  assert.ok(memory)
  assert.equal(memory.traceId, turn1Run.traceId)
  assert.equal(memory.parentSpanId, turn1Tool.spanId)
  assert.notEqual(memory.traceId, turn2Run.traceId)
  assert.equal(rows.filter(r => r.spanKind === 'agent.run' && r.kind === 'span.started').length, 2)
})

test('O1 deduplicates replayed host events and skips inherited (non-owned) events', () => {
  const { capture, rows, session, feed } = harness()
  const s = session('sess-dedup')
  feed(s, [{ type: 'turn/start', seq: 1, time: 100, data: { turn: 1 } }])
  feed(s, [{ type: 'turn/start', seq: 1, time: 100, data: { turn: 1 } }]) // duplicate
  const rootRuns = rows.filter(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  assert.equal(rootRuns.length, 1)

  const child = session('sess-dedup-child', { parent: 'sess-dedup', isOwnSeq: () => false })
  feed(child, [{ type: 'turn/start', seq: 9, time: 200, data: { turn: 1 } }])
  assert.equal(rows.filter(r => r.spanKind === 'agent.run' || r.spanKind === 'subagent.run')
    .filter(r => r.kind === 'span.started').length, 1)
})

test('O1 tool result without a start preserves callId and emits an orphan diagnostic', () => {
  const { capture, rows, session, feed } = harness()
  const t0 = now() - 5000
  const s = session('sess-orphan')
  feed(s, [{ type: 'turn/start', seq: 1, time: t0, data: { turn: 1 } }])
  feed(s, [{ type: 'tool/result', seq: 2, time: t0 + 10, data: { turn: 1, step: 1, callId: 'call-orphan', message: { role: 'tool', toolCallId: 'call-orphan' } } }])
  const tool = rows.find(r => r.spanKind === 'tool.call' && r.kind === 'span.started')
  assert.ok(tool)
  assert.ok(rows.some(r => r.kind === 'trace.coverage' && r.attributes.reasonCode === 'tool-no-start'))

  const accepted = capture.ingest(memoryEvent('sess-orphan', {
    occurredMs: t0 + 15,
    attributes: { operation: 'recall', opId: 'op-orphan', callId: 'call-orphan', outcome: 'ok' },
  }))
  assert.deepEqual(accepted, { accepted: true })
  assert.equal(rows.find(r => r.kind === 'memory.completed').parentSpanId, tool.spanId)
})

test('O1 pending producer events expire without further traffic', () => {
  const { capture, rows } = harness()
  const accepted = capture.ingest({ schemaVersion: 1, eventId: newEventId(), traceId: '', spanId: '',
    sessionId: 'sess-none', source: 'routing', spanKind: 'routing.decision', kind: 'routing.decided',
    occurredMs: 100, attributes: { decisionId: 'd1' } })
  assert.deepEqual(accepted, { accepted: true })
  assert.equal(rows.length, 0)
  capture.sweep(Date.now() + 30001)
  assert.ok(rows.some(r => r.kind === 'routing.decided'))
  assert.ok(rows.some(r => r.kind === 'trace.coverage' && r.attributes.reasonCode === 'producer-unresolved'))
})

// ---- O2 — Align trace producers and ingestion ------------------------------

test('O2 memory callId is trimmed to 128 and oversized ids fall back to the run span', () => {
  const { capture, rows, session, feed } = harness()
  const s = session('sess-callid')
  feed(s, [{ type: 'turn/start', seq: 1, time: 100, data: { turn: 1 } }])
  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')

  const c128 = 'c'.repeat(128)
  feed(s, [{ type: 'tool/call', seq: 2, time: 105, data: { turn: 1, step: 1, callId: c128, name: 'memory_recall' } }])
  const tool = rows.find(r => r.spanKind === 'tool.call' && r.kind === 'span.started')
  assert.ok(tool)
  const ok128 = capture.ingest(memoryEvent('sess-callid', {
    occurredMs: 110, attributes: { operation: 'recall', opId: 'op128', callId: c128, outcome: 'ok' },
  }))
  assert.deepEqual(ok128, { accepted: true })
  assert.equal(rows.find(r => r.kind === 'memory.completed').parentSpanId, tool.spanId)

  for (const n of [129, 180]) {
    const cN = 'd'.repeat(n)
    const ok = capture.ingest(memoryEvent('sess-callid', {
      occurredMs: 120 + n, attributes: { operation: 'recall', opId: 'op' + n, callId: cN, outcome: 'ok' },
    }))
    assert.deepEqual(ok, { accepted: true })
    const mem = rows.filter(r => r.kind === 'memory.completed').at(-1)
    assert.ok(mem.attributes.callId.length <= 128)
    assert.equal(mem.parentSpanId, run.spanId)
  }
})

test('O2 invalid producer envelopes are rejected before pending admission', () => {
  const { capture } = harness()
  const rejected = capture.ingest({ schemaVersion: 1, eventId: newEventId(), traceId: '', spanId: '',
    sessionId: 'sess-absent', source: 'memory', spanKind: 'memory.recall', kind: 'memory.completed',
    occurredMs: 100, attributes: { operation: 'recall', opId: 'op', callId: 'x', outcome: 'ok', secret: 'leak' } })
  assert.deepEqual(rejected, { accepted: false, reason: 'denylisted-field' })

  const oversized = capture.ingest({ schemaVersion: 1, eventId: newEventId(), traceId: '', spanId: '',
    sessionId: 'sess-absent', source: 'observability', spanKind: 'review.result', kind: 'review.recorded',
    occurredMs: 100, attributes: { reviewOfSpanId: newSpanId(), targetRevision: 'r1', verdict: 'pass',
      evidenceRef: 'x'.repeat(17000) } })
  assert.deepEqual(oversized, { accepted: false, reason: 'too-large' })
})

test('O2 ingest never throws across malformed inputs', () => {
  const { capture } = harness()
  for (const bad of [null, undefined, 42, 'x', [], {}, { schemaVersion: 99 }, { schemaVersion: 1, attributes: 'x' }]) {
    let result
    try { result = capture.ingest(bad) } catch { assert.fail('ingest threw on ' + JSON.stringify(bad)) }
    assert.equal(result.accepted, false)
  }
})

// ---- O3 — Metadata-first list endpoint -------------------------------------

test('O3 list returns metadata without details and detail omits raw bodies', async t => {
  const db = await dbFixture(t, { pricing: [{ provider: 'deepseek-official', model: 'deepseek-v4-pro',
    currency: 'USD', since: 0, input: 1, output: 2, cacheRead: 1, cacheWrite: 1 }] })
  const { capture, rows, session, feed } = harness()
  feed(session('sess-meta'), fixture('t01-root.json').events)
  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  assert.equal(db.writeTrace(rows).inserted, rows.length)

  const page = db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 })
  assert.equal(page.traces.length, 1)
  const item = page.traces[0]
  assert.equal(item.traceId, run.traceId)
  assert.equal(item.sessionId, 'sess-meta')
  assert.equal(item.rootSpanId, run.spanId)
  assert.equal(item.status, 'completed')
  assert.ok(item.startedMs != null)
  assert.ok(item.durationMs != null)
  assert.deepEqual(item.models, ['deepseek-official/deepseek-v4-pro'])
  // The fixture contains an unconfirmed attempt and a separate successful message.
  assert.equal(item.spanCount, 4)
  assert.ok(item.eventCount >= 3)
  assert.ok(item.summary['agent.run'] === 1)
  assert.equal(item.summary['model.call'], 2)
  assert.ok(item.cost)
  assert.equal(item.cost.currency, 'USD')
  assert.equal(item.cost.amount > 0, true)
  assert.equal(item.truncated, false)
  // metadata-first: no spans/events leaked into the list item
  assert.equal(item.spans, undefined)
  assert.equal(item.events, undefined)

  const full = detail(db, run.traceId)
  assert.equal(full.spans.length, item.spanCount)
  assert.deepEqual(full.spans.filter(span => span.kind === 'model.call').map(span => span.status).sort(),
    ['completed', 'incomplete'])
  for (const event of full.events) {
    assert.equal(event.payload_json, undefined)
    assert.equal(event.payload, undefined)
    assert.equal(event.body, undefined)
  }
})

test('O3 unknown schemaVersion is rejected with metadata-only coverage, never stored raw', async t => {
  const db = await dbFixture(t)
  const v3 = { schemaVersion: 3, eventId: newEventId(), traceId: newTraceId(), spanId: newSpanId(),
    sessionId: 'sess-v3', source: 'runtime', spanKind: 'agent.run', kind: 'span.started',
    occurredMs: now(), attributes: {} }
  const written = db.writeTrace([v3])
  assert.equal(written.inserted, 0)
  assert.equal(written.unknown, 1)
  const full = detail(db, v3.traceId)
  assert.equal(full.spans.length, 0)
  assert.equal(full.events.length, 0)
  assert.match(JSON.stringify(full.coverage), /unknown-schema/)
})
