import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTraceCapture, newTraceId, newSpanId, newEventId } from '../capture-trace.js'
import { openDatabase } from '../database.js'
import { settings } from '../index.js'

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
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-p2-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const db = openDatabase({ databasePath, profile: 'test', retentionDays: 30,
    pricing: extra.pricing ?? [], trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')
  t.after(() => db.close())
  return db
}

const memoryEvent = (sessionId, over = {}) => ({ schemaVersion: 1, eventId: newEventId(), traceId: '', spanId: '',
  sessionId, source: 'memory', spanKind: 'memory.recall', kind: 'memory.completed', occurredMs: now(),
  attributes: { operation: 'recall', opId: 'op-' + Math.random().toString(36).slice(2, 8), outcome: 'ok' },
  ...over })

// ---- P1 — trace↔session ownership without an active runtime -----------------

test('P1 no-runtime cross-session traceId is rejected', () => {
  const { capture, rows, session, feed } = harness()
  const t0 = now() - 5000
  const sa = session('session-a')
  feed(sa, [
    { type: 'turn/start', seq: 1, time: t0, data: { turn: 1 } },
    { type: 'turn/end', seq: 2, time: t0 + 10, data: { turn: 1, reason: { kind: 'completed' } } },
  ])
  const turnStart = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  const traceId = turnStart.traceId
  // session-b has never been seen (no runtime) and must not inject into session-a's trace.
  const result = capture.ingest(memoryEvent('session-b', { traceId, spanId: newSpanId() }))
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'trace-session-mismatch')
})

test('P1 same-session finished-late traceId is accepted via recentRuns', () => {
  const { capture, rows, session, feed } = harness()
  const t0 = now() - 5000
  const sa = session('session-a')
  feed(sa, [
    { type: 'turn/start', seq: 1, time: t0, data: { turn: 1 } },
    { type: 'turn/end', seq: 2, time: t0 + 10, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', seq: 3, time: t0 + 20, data: { turn: 2 } },
  ])
  const turn1Start = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  const t1 = turn1Start.traceId
  // runtime.traceId is now turn 2's trace; the late turn-1 event must still
  // correlate via the recent-turn window, not be rejected as a foreign trace.
  const result = capture.ingest(memoryEvent('session-a', { traceId: t1, spanId: newSpanId() }))
  assert.equal(result.accepted, true)
  assert.equal(rows[rows.length - 1].traceId, t1)
})

test('P1 DB keeps first-writer owner without a session-mismatch heuristic', async t => {
  const db = await dbFixture(t)
  const traceId = newTraceId()
  assert.equal(db.writeTrace([
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
  ]).inserted, 1)
  // A subagent child legitimately writes the parent trace under its own session id.
  // No heuristic diagnostic may fire (that path was removed — ingest hard-rejects
  // genuine cross-session injection before it reaches the DB).
  assert.equal(db.writeTrace([
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-b',
      source: 'memory', spanKind: 'memory.recall', kind: 'memory.completed', occurredMs: now(),
      attributes: { operation: 'recall', opId: 'op-x', outcome: 'ok' } },
  ]).inserted, 1)
  const full = db.query({ view: 'trace', traceId, limit: 100 })
  assert.equal(full.sessionId, 'sess-a')                       // owner immutable (first writer)
  assert.equal(full.coverage['observability|degraded|session-mismatch'], undefined)
  assert.equal(full.spans.length, 2)                           // span written (no heuristic reject)
})

// ---- P2 — profile scoping of the three trace tables --------------------------

test('P2 two profiles are isolated for traces list + detail', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-p2-iso-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const open = profile => openDatabase({ databasePath, profile, retentionDays: 30, pricing: [],
    trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')

  const dbA = open('profile-a')
  const traceId = newTraceId()
  assert.equal(dbA.writeTrace([
    { schemaVersion: 1, eventId: newEventId(), traceId, spanId: newSpanId(), sessionId: 'sess-a',
      source: 'runtime', spanKind: 'agent.run', kind: 'span.started', occurredMs: now(), attributes: {} },
  ]).inserted, 1)

  const dbB = open('profile-b')
  assert.deepEqual(dbB.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 }).traces, [])
  assert.equal(dbB.query({ view: 'trace', traceId, limit: 100 }), null)
  assert.equal(dbA.query({ view: 'trace', traceId, limit: 100 }).traceId, traceId)
  dbA.close(); dbB.close()
})

// Legacy v1 trace schema (no profile column), exactly as it shipped before the
// profile migration. Reopening must migrate and quarantine rows under ~legacy.
function createLegacyTraceDb(databasePath, { traceId, spanId, eventId }) {
  const legacy = new DatabaseSync(databasePath)
  legacy.exec(`
    CREATE TABLE trace_events (
      event_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
      source TEXT NOT NULL, kind TEXT NOT NULL, schema_version INTEGER NOT NULL,
      occurred_ms INTEGER NOT NULL, received_ms INTEGER NOT NULL, payload_json TEXT NOT NULL
    );
    CREATE INDEX idx_trace_events_trace ON trace_events(trace_id, occurred_ms, event_id);
    CREATE TABLE traces (
      trace_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, root_span_id TEXT,
      root_kind TEXT NOT NULL DEFAULT 'turn', started_ms INTEGER, ended_ms INTEGER,
      status TEXT NOT NULL, coverage_json TEXT NOT NULL DEFAULT '{}', updated_ms INTEGER NOT NULL
    );
    CREATE INDEX idx_traces_session ON traces(session_id, updated_ms DESC, trace_id);
    CREATE INDEX idx_traces_recent ON traces(updated_ms DESC, trace_id);
    CREATE TABLE trace_spans (
      trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE, span_id TEXT NOT NULL,
      parent_span_id TEXT, task_id TEXT, agent_id TEXT, kind TEXT NOT NULL, routine TEXT,
      attempt INTEGER, status TEXT NOT NULL, started_ms INTEGER, ended_ms INTEGER,
      attributes_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(trace_id, span_id)
    );
    CREATE INDEX idx_spans_parent ON trace_spans(trace_id, parent_span_id, started_ms);
    CREATE INDEX idx_spans_task ON trace_spans(trace_id, task_id, attempt);
    INSERT INTO traces VALUES('${traceId}','legacy-session',NULL,'turn',100,200,'completed','{}',200);
    INSERT INTO trace_spans VALUES('${traceId}','${spanId}',NULL,NULL,NULL,'agent.run',NULL,NULL,'completed',100,200,'{}');
    INSERT INTO trace_events VALUES('${eventId}','${traceId}','${spanId}','runtime','span.started',1,100,100,'{}');
    PRAGMA user_version=1;
  `)
  legacy.close()
}

test('P2 v1→v2 migration quarantines legacy rows under ~legacy and is idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-p2-mig-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const traceId = 'a'.repeat(32)
  const spanId = 'sp_' + 'd'.repeat(24)
  const eventId = 'b'.repeat(32)
  createLegacyTraceDb(databasePath, { traceId, spanId, eventId })

  const open = () => openDatabase({ databasePath, profile: 'test', retentionDays: 30, pricing: [],
    trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')

  const db = open()
  // Legacy rows are preserved (not lost) but never attributed to the real profile.
  assert.deepEqual(db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 }).traces, [])
  assert.equal(db.query({ view: 'trace', traceId, limit: 100 }), null)
  db.close()

  const verify = new DatabaseSync(databasePath)
  assert.equal(verify.prepare('PRAGMA user_version').get().user_version, 3)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('~legacy').n, 1)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM trace_spans WHERE profile=?').get('~legacy').n, 1)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM trace_events WHERE profile=?').get('~legacy').n, 1)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('test').n, 0)
  verify.close()

  // Reopen is idempotent: no re-migration, still v3, still isolated.
  const db2 = open()
  assert.deepEqual(db2.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 }).traces, [])
  db2.close()
  const verify2 = new DatabaseSync(databasePath)
  assert.equal(verify2.prepare('PRAGMA user_version').get().user_version, 3)
  assert.equal(verify2.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('~legacy').n, 1)
  verify2.close()
})

// An early dev build migrated legacy rows under the sentinel '__legacy__' and
// set user_version=2. The v2→v3 migration must relabel them to '~legacy' so a
// real profile named '__legacy__' can never collide with quarantined rows.
function createDevV2TraceDb(databasePath, { traceId, spanId, eventId }) {
  const legacy = new DatabaseSync(databasePath)
  legacy.exec(`
    CREATE TABLE trace_events (
      profile TEXT NOT NULL, event_id TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
      source TEXT NOT NULL, kind TEXT NOT NULL, schema_version INTEGER NOT NULL,
      occurred_ms INTEGER NOT NULL, received_ms INTEGER NOT NULL, payload_json TEXT NOT NULL,
      PRIMARY KEY(profile, event_id)
    );
    CREATE INDEX idx_trace_events_trace ON trace_events(profile, trace_id, occurred_ms, event_id);
    CREATE TABLE traces (
      profile TEXT NOT NULL, trace_id TEXT NOT NULL, session_id TEXT NOT NULL, root_span_id TEXT,
      root_kind TEXT NOT NULL DEFAULT 'turn', started_ms INTEGER, ended_ms INTEGER,
      status TEXT NOT NULL, coverage_json TEXT NOT NULL DEFAULT '{}', updated_ms INTEGER NOT NULL,
      PRIMARY KEY(profile, trace_id)
    );
    CREATE INDEX idx_traces_session ON traces(profile, session_id, updated_ms DESC, trace_id);
    CREATE INDEX idx_traces_recent ON traces(profile, updated_ms DESC, trace_id);
    CREATE TABLE trace_spans (
      profile TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
      parent_span_id TEXT, task_id TEXT, agent_id TEXT, kind TEXT NOT NULL, routine TEXT,
      attempt INTEGER, status TEXT NOT NULL, started_ms INTEGER, ended_ms INTEGER,
      attributes_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(profile, trace_id, span_id),
      FOREIGN KEY(profile, trace_id) REFERENCES traces(profile, trace_id) ON DELETE CASCADE
    );
    CREATE INDEX idx_spans_parent ON trace_spans(profile, trace_id, parent_span_id, started_ms);
    CREATE INDEX idx_spans_task ON trace_spans(profile, trace_id, task_id, attempt);
    INSERT INTO traces VALUES('__legacy__','${traceId}','legacy-session',NULL,'turn',100,200,'completed','{}',200);
    INSERT INTO trace_spans VALUES('__legacy__','${traceId}','${spanId}',NULL,NULL,NULL,'agent.run',NULL,NULL,'completed',100,200,'{}');
    INSERT INTO trace_events VALUES('__legacy__','${eventId}','${traceId}','${spanId}','runtime','span.started',1,100,100,'{}');
    PRAGMA user_version=2;
  `)
  legacy.close()
}

test('P2 v2→v3 relabels dev-time __legacy__ rows to ~legacy and is idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-p2-devlegacy-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const traceId = 'c'.repeat(32)
  const spanId = 'sp_' + 'e'.repeat(24)
  const eventId = 'f'.repeat(32)
  createDevV2TraceDb(databasePath, { traceId, spanId, eventId })

  const open = () => openDatabase({ databasePath, profile: 'test', retentionDays: 30, pricing: [],
    trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')

  const db = open()
  assert.deepEqual(db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 }).traces, [])
  assert.equal(db.query({ view: 'trace', traceId, limit: 100 }), null)
  db.close()

  const verify = new DatabaseSync(databasePath)
  assert.equal(verify.prepare('PRAGMA user_version').get().user_version, 3)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('__legacy__').n, 0)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('~legacy').n, 1)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM trace_spans WHERE profile=?').get('~legacy').n, 1)
  assert.equal(verify.prepare('SELECT count(*) AS n FROM trace_events WHERE profile=?').get('~legacy').n, 1)
  verify.close()

  // Reopen is idempotent: already v3, no further relabel.
  const db2 = open()
  assert.deepEqual(db2.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100 }).traces, [])
  db2.close()
  const verify2 = new DatabaseSync(databasePath)
  assert.equal(verify2.prepare('PRAGMA user_version').get().user_version, 3)
  assert.equal(verify2.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('~legacy').n, 1)
  assert.equal(verify2.prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('__legacy__').n, 0)
  verify2.close()
})

test('P2 reserved profile names are rejected at settings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-p2-reserved-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const opts = name => ({ databasePath, profile: name, retentionDays: 30, pricing: [],
    trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } })
  // Reject synchronously before a worker can swallow the configuration error.
  assert.throws(() => settings({ databasePath, profile: '__legacy__' }), /Reserved profile/)
  assert.throws(() => settings({ databasePath, profile: '~legacy' }), /Invalid profile|Reserved profile/)
  assert.throws(() => openDatabase(opts('__legacy__'), 'run'), /reserved profile name: __legacy__/)
  assert.throws(() => openDatabase(opts('~legacy'), 'run'), /reserved profile name: ~legacy/)
})
