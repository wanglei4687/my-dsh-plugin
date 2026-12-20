// Disposable candidate v3/v4/v5 SQLite stores and the integrated openDatabase
// refusal probe for the CG-01-PRE migration fixture. This is a test-local
// helper: it creates throwaway SQLite files under the system temp directory and
// never touches a real profile, production database path, or writer.
//
// It owns the translation of a `cg-01-migration-vector.v1` fixture's logical
// canaries into the current-base v3 table shapes plus the candidate ledger
// tables. It does NOT implement or prove a production v3→v4 migration; the
// integrated refusal probe separately verifies that the production opener
// refuses v4/v5 before any persistent write, leaving their main files
// byte-identical.
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import {
  CONTRACT,
  canonicalJson,
  sourceKeyOf,
  attemptIdOf,
  observationIdOf,
  payloadDigestOf,
  validateObservation,
  classifyLegacyNumeric,
} from './contract.js'

const SEED_MS = 1_700_000_000_000

function isSafeNonNegInt(v) { return Number.isSafeInteger(v) && v >= 0 }
function isBoundedString(v, max = 512) {
  return typeof v === 'string' && v.length > 0 && v.length <= max
}
function isDecimalString(v) { return typeof v === 'string' && /^(0|[1-9]\d*)$/.test(v) }

export function validateMigrationVector(mv) {
  const errors = []
  const bad = code => { errors.push(code); return false }
  if (typeof mv !== 'object' || mv === null || Array.isArray(mv)) {
    return { valid: false, errors: ['invalid_migration_vector'] }
  }
  if (mv.schema !== 'cg-01-migration-vector.v1') bad('invalid_schema')
  if (!isBoundedString(mv.name)) bad('invalid_name')
  if (!isSafeNonNegInt(mv.seedVersion)) bad('invalid_seed_version')
  if (!Array.isArray(mv.declaredVersions) || !mv.declaredVersions.every(isSafeNonNegInt)) bad('invalid_declared_versions')
  if (!Array.isArray(mv.v3Canaries)) bad('invalid_v3_canaries')
  else {
    for (const c of mv.v3Canaries) {
      if (typeof c !== 'object' || c === null) { bad('invalid_v3_canary'); continue }
      if (!isBoundedString(c.profile)) bad('invalid_v3_canary')
      if (!isBoundedString(c.sessionId)) bad('invalid_v3_canary')
      if (!isSafeNonNegInt(c.sessionVersion)) bad('invalid_v3_canary')
      if (!isDecimalString(c.sequence)) bad('invalid_v3_canary')
      if (c.usage !== null && (typeof c.usage !== 'object' || Array.isArray(c.usage))) bad('invalid_v3_canary')
      if (c.cost !== null && (typeof c.cost !== 'object' || Array.isArray(c.cost))) bad('invalid_v3_canary')
    }
  }
  if (!Array.isArray(mv.traceCanaries)) bad('invalid_trace_canaries')
  else {
    for (const t of mv.traceCanaries) {
      if (typeof t !== 'object' || t === null) { bad('invalid_trace_canary'); continue }
      if (!isBoundedString(t.profile)) bad('invalid_trace_canary')
      if (!isBoundedString(t.eventId)) bad('invalid_trace_canary')
      if (typeof t.payload !== 'object' || t.payload === null || Array.isArray(t.payload)) bad('invalid_trace_canary')
    }
  }
  if (!Array.isArray(mv.candidateObservations)) bad('invalid_candidate_observations')
  if (!Array.isArray(mv.candidateSourceConflicts)) bad('invalid_candidate_source_conflicts')
  if (typeof mv.expect !== 'object' || mv.expect === null) bad('invalid_expect')
  return errors.length ? { valid: false, errors } : { valid: true, errors: [] }
}

export function classifyV3Canaries(mv) {
  return mv.v3Canaries.map(c => classifyLegacyNumeric(c.cost).classification)
}

const V3_TABLES = `
  CREATE TABLE sessions(
    profile TEXT NOT NULL, sid TEXT NOT NULL, version INTEGER NOT NULL,
    first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,parent TEXT,child INTEGER,depth INTEGER,
    PRIMARY KEY(profile,sid,version)
  );
  CREATE TABLE spans(
    pk INTEGER PRIMARY KEY,profile TEXT NOT NULL,sid TEXT NOT NULL,version INTEGER NOT NULL,
    kind TEXT NOT NULL,id TEXT NOT NULL,turn INTEGER,step INTEGER,
    first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,writer TEXT NOT NULL,data TEXT NOT NULL,
    UNIQUE(profile,sid,version,kind,id)
  );
  CREATE TABLE events(
    profile TEXT NOT NULL,sid TEXT NOT NULL,version INTEGER NOT NULL,source TEXT NOT NULL,
    seq TEXT NOT NULL,span INTEGER NOT NULL,
    PRIMARY KEY(profile,sid,version,source,seq)
  );
  CREATE TABLE links(span INTEGER NOT NULL,relation TEXT NOT NULL,evidence TEXT NOT NULL,PRIMARY KEY(span,relation));
  CREATE TABLE trace_events(
    profile TEXT NOT NULL,event_id TEXT NOT NULL,trace_id TEXT NOT NULL,span_id TEXT NOT NULL,
    source TEXT NOT NULL,kind TEXT NOT NULL,schema_version INTEGER NOT NULL,
    occurred_ms INTEGER NOT NULL,received_ms INTEGER NOT NULL,payload_json TEXT NOT NULL,
    PRIMARY KEY(profile,event_id)
  );
  CREATE TABLE traces(
    profile TEXT NOT NULL,trace_id TEXT NOT NULL,session_id TEXT NOT NULL,
    root_span_id TEXT,root_kind TEXT NOT NULL DEFAULT 'turn',started_ms INTEGER,ended_ms INTEGER,
    status TEXT NOT NULL,coverage_json TEXT NOT NULL DEFAULT '{}',updated_ms INTEGER NOT NULL,
    PRIMARY KEY(profile,trace_id)
  );
  CREATE TABLE trace_spans(
    profile TEXT NOT NULL,trace_id TEXT NOT NULL,span_id TEXT NOT NULL,parent_span_id TEXT,
    task_id TEXT,agent_id TEXT,kind TEXT NOT NULL,routine TEXT,attempt INTEGER,status TEXT NOT NULL,
    started_ms INTEGER,ended_ms INTEGER,attributes_json TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY(profile,trace_id,span_id)
  );
`

const LEDGER_TABLES = `
  CREATE TABLE ledger_usage_observations(
    profile TEXT NOT NULL,observation_id TEXT NOT NULL,source_key TEXT NOT NULL,attempt_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,payload_sha256 TEXT NOT NULL,observed_ms INTEGER NOT NULL,
    first_received_ms INTEGER NOT NULL,mapping_version TEXT NOT NULL,supersedes_observation_id TEXT,
    PRIMARY KEY(profile,observation_id),UNIQUE(profile,source_key)
  );
  CREATE TABLE ledger_conflicts(
    profile TEXT NOT NULL,conflict_id TEXT NOT NULL,kind TEXT NOT NULL,attempt_id TEXT NOT NULL,
    involved_json TEXT NOT NULL,incoming_payload_json TEXT,payload_sha256 TEXT,detected_ms INTEGER,
    PRIMARY KEY(profile,conflict_id)
  );
  CREATE INDEX ledger_obs_attempt ON ledger_usage_observations(profile,attempt_id);
  CREATE INDEX ledger_obs_observed ON ledger_usage_observations(profile,observed_ms);
  CREATE INDEX ledger_obs_supersedes ON ledger_usage_observations(profile,supersedes_observation_id);
`

function sha256(text) { return createHash('sha256').update(text).digest('hex') }
function sha256Bytes(buf) { return createHash('sha256').update(buf).digest('hex') }

function seedV3(db, mv) {
  db.exec(V3_TABLES)
  const session = db.prepare('INSERT OR IGNORE INTO sessions VALUES(?,?,?,?,?,?,?,?)')
  const span = db.prepare(`INSERT INTO spans(profile,sid,version,kind,id,turn,step,first_ms,last_ms,writer,data)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
  const event = db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)')
  for (let i = 0; i < mv.v3Canaries.length; i++) {
    const c = mv.v3Canaries[i]
    const kind = 'model'
    const id = `canary-model-${i}`
    session.run(c.profile, c.sessionId, c.sessionVersion, SEED_MS, SEED_MS, null, null, null)
    const data = JSON.stringify({ usage: c.usage, cost: c.cost })
    const { lastInsertRowid } = span.run(c.profile, c.sessionId, c.sessionVersion, kind, id, null, null, SEED_MS, SEED_MS, 'fixture-writer', data)
    event.run(c.profile, c.sessionId, c.sessionVersion, 'session', c.sequence, lastInsertRowid)
  }
  const traceEvent = db.prepare(`INSERT INTO trace_events(profile,event_id,trace_id,span_id,source,kind,schema_version,occurred_ms,received_ms,payload_json)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
  const trace = db.prepare(`INSERT INTO traces(profile,trace_id,session_id,root_span_id,root_kind,started_ms,ended_ms,status,coverage_json,updated_ms)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
  for (let i = 0; i < mv.traceCanaries.length; i++) {
    const t = mv.traceCanaries[i]
    const traceId = (t.payload && typeof t.payload.traceId === 'string') ? t.payload.traceId : `fixture-trace-${i}`
    const spanId = (t.payload && typeof t.payload.spanId === 'string') ? t.payload.spanId : `sp_fixture_${i}`.padEnd(27, '0')
    traceEvent.run(t.profile, t.eventId, traceId, spanId, 'fixture',
      (t.payload && typeof t.payload.kind === 'string') ? t.payload.kind : 'fixture', 1, SEED_MS, SEED_MS, JSON.stringify(t.payload))
    trace.run(t.profile, traceId, 'fixture-session', null, 'turn', SEED_MS, SEED_MS, 'completed', '{}', SEED_MS)
  }
}

function summarize(db) {
  const count = table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map(r => r.name)
  return {
    userVersion: db.prepare('PRAGMA user_version').get().user_version,
    tables,
    rowCounts: {
      sessions: count('sessions'), spans: count('spans'), events: count('events'), links: count('links'),
      trace_events: count('trace_events'), traces: count('traces'), trace_spans: count('trace_spans'),
      ledger_usage_observations: tables.includes('ledger_usage_observations') ? count('ledger_usage_observations') : null,
      ledger_conflicts: tables.includes('ledger_conflicts') ? count('ledger_conflicts') : null,
    },
    integrity: db.prepare('PRAGMA integrity_check').get().integrity_check,
  }
}

// Creates disposable v3/v4/v5 stores from a migration vector. Returns the temp
// directory, per-version paths, and summaries; `close()` removes the directory.
export function createDisposableStores(mv) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-cg01-pre-'))
  const make = (version) => {
    const path = join(dir, `v${version}.sqlite3`)
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA journal_mode=WAL')
      seedV3(db, mv)
      if (version !== mv.seedVersion) db.exec(LEDGER_TABLES)
      db.exec(`PRAGMA user_version=${version}`)
      const summary = summarize(db)
      return { path, version, summary }
    } finally {
      db.close()
    }
  }
  const stores = {}
  for (const version of mv.declaredVersions) stores[`v${version}`] = make(version)
  return {
    dir,
    stores,
    close: () => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* already removed */ } },
  }
}

// Demonstrates the candidate ledger schema in the helper's own v4 store: valid
// candidate observations are accepted, and a same-source changed payload becomes
// a source conflict under UNIQUE(profile,source_key).
export function rehearseCandidateLedger(mv, storePath) {
  const db = new DatabaseSync(storePath)
  try {
    db.exec('PRAGMA journal_mode=WAL')
    const insertObs = db.prepare(`INSERT INTO ledger_usage_observations(profile,observation_id,source_key,attempt_id,
      payload_json,payload_sha256,observed_ms,first_received_ms,mapping_version,supersedes_observation_id)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
    const findObs = db.prepare('SELECT 1 AS x FROM ledger_usage_observations WHERE profile=? AND source_key=?')
    const insertConflict = db.prepare(`INSERT OR IGNORE INTO ledger_conflicts(profile,conflict_id,kind,attempt_id,
      involved_json,incoming_payload_json,payload_sha256,detected_ms) VALUES(?,?,?,?,?,?,?,?)`)
    let inserted = 0
    let conflicts = 0
    for (const dto of [...mv.candidateObservations, ...mv.candidateSourceConflicts]) {
      const v = validateObservation(dto)
      if (!v.valid) continue
      const { ids } = v
      if (findObs.get(dto.source.profile, ids.sourceKey)) {
        const conflictId = 'cf_' + sha256(canonicalJson([CONTRACT, 'source_conflict', [ids.sourceKey], ids.payloadDigest]))
        insertConflict.run(dto.source.profile, conflictId, 'source_conflict', ids.attemptId,
          JSON.stringify([ids.sourceKey]), JSON.stringify(dto), ids.payloadDigest, SEED_MS)
        conflicts++
      } else {
        insertObs.run(dto.source.profile, ids.observationId, ids.sourceKey, ids.attemptId,
          JSON.stringify(dto), ids.payloadDigest, dto.observedAtMs, SEED_MS, dto.mapping.version,
          dto.supersedes ? observationIdOf(dto.supersedes) : null)
        inserted++
      }
    }
    return { insertedObservations: inserted, sourceConflicts: conflicts, summary: summarize(db) }
  } finally {
    db.close()
  }
}

// Integrated refusal probe: hands a disposable store to the PRODUCTION
// openDatabase and reports whether it refused (threw) before any write, the
// user_version observed afterwards, and whether the store's main file bytes are
// identical before and after. Denial must be side-effect-free: the production
// opener's read-only preflight refuses a newer user_version before any
// read-write connection exists, so a refused store's main file (and a committed
// -wal) stays byte-identical. `identical` is an exact Buffer.equals comparison;
// the sha256 digests are recorded purely as diagnostic evidence.
export function probeRefusal(openDatabase, databasePath, profile) {
  const bytesBefore = readMainBytes(databasePath)
  let refused = false
  let error = null
  try {
    const db = openDatabase({ databasePath, profile, retentionDays: 1, pricing: [], trace: { retentionDays: 1, budgetMiB: 1 } }, 'cg-01-pre-probe')
    db.close()
  } catch (e) {
    refused = true
    error = String(e && e.message ? e.message : e)
  }
  const bytesAfter = readMainBytes(databasePath)
  let userVersionAfter = null
  try {
    const db = new DatabaseSync(databasePath, { readOnly: true })
    userVersionAfter = db.prepare('PRAGMA user_version').get().user_version
    db.close()
  } catch { /* leave null */ }
  return {
    refused,
    error,
    userVersionAfter,
    mainFile: {
      before: bytesBefore ? sha256Bytes(bytesBefore) : null,
      after: bytesAfter ? sha256Bytes(bytesAfter) : null,
      identical: bytesBefore != null && bytesAfter != null && bytesBefore.equals(bytesAfter),
    },
  }
}

// Reads a store's main-file bytes; null when the file is absent or unreadable.
function readMainBytes(path) {
  try { return readFileSync(path) } catch { return null }
}
