import { reliability, toolTrend, mergeFailure, failureGroups, retryEvidence } from './reliability.js'
import { workflowReport, executionSettings } from './execution.js'
import { DatabaseSync } from 'node:sqlite'
import { closeSync, mkdirSync, openSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
function estimate(patch, at, prices) {
  if (patch.cost || !patch.usage) return
  const u = patch.usage
  if (!Number.isFinite(u.inputTokens) || !Number.isFinite(u.outputTokens)) return
  const { model, provider } = patch.reported?.model ? patch.reported : patch.requested ?? {}
  const rate = prices.find(r => r.model === model && r.provider === provider && r.since <= at)
  if (!rate) return
  const amount = (u.inputTokens * rate.input + u.outputTokens * rate.output +
    (u.cacheReadTokens ?? 0) * rate.cacheRead + (u.cacheWriteTokens ?? 0) * rate.cacheWrite) / 1e6
  patch.cost = { amount, currency: rate.currency, source: 'estimate', since: rate.since }
}

// Current supported on-disk schema version. The opener owns additive migrations
// up to this version only: a newer version is a future schema this build must
// not touch, and a negative or otherwise out-of-range version is invalid.
const CURRENT_SCHEMA_VERSION = 3
// The four history tables predate the workflow-trace feature and are the only
// tables a supported legacy user_version=0 database may contain. Trace tables
// are the marker every non-zero version depends on for migration and prepared
// statements.
const HISTORY_TABLES = ['sessions', 'spans', 'events', 'links']
const TRACE_TABLES = ['trace_events', 'traces', 'trace_spans']
// Expected column names for each history table, in declaration order. The opener
// binds these columns positionally (`INSERT INTO <t> VALUES(...)`), so the
// pre-trace (old) shape and the current (new) shape must share the exact same
// ordered column list; a same-named table with a divergent or reordered column
// shape is refused before any write instead of being layered on top of.
const HISTORY_COLUMNS = {
  sessions: ['profile', 'sid', 'version', 'first_ms', 'last_ms', 'parent', 'child', 'depth'],
  spans: ['pk', 'profile', 'sid', 'version', 'kind', 'id', 'turn', 'step', 'first_ms', 'last_ms', 'writer', 'data'],
  events: ['profile', 'sid', 'version', 'source', 'seq', 'span'],
  links: ['span', 'relation', 'evidence'],
}
const HISTORY_PRIMARY_KEYS = {
  sessions: ['profile', 'sid', 'version'],
  spans: ['pk'],
  events: ['profile', 'sid', 'version', 'source', 'seq'],
  links: ['span', 'relation'],
}
const SPAN_UNIQUE_KEY = ['id', 'kind', 'profile', 'sid', 'version']
// Supported history indexes: the table each must be attached to and its ordered
// key columns. A null entry marks the single expression position (spans_status's
// json_extract). A same-named index on the wrong table or with the wrong ordered
// key columns is refused rather than trusted.
const HISTORY_INDEX_TABLES = {
  links_evidence: 'links', spans_session: 'spans', spans_time: 'spans',
  spans_status: 'spans', events_span: 'events', session_parent: 'sessions',
}
const HISTORY_INDEX_COLUMNS = {
  links_evidence: ['evidence', 'relation'],
  spans_session: ['profile', 'sid', 'version', 'turn', 'first_ms'],
  spans_time: ['profile', 'kind', 'last_ms'],
  spans_status: ['profile', null, 'last_ms'],
  events_span: ['span'],
  session_parent: ['profile', 'parent'],
}
const HISTORY_INDEXES = Object.keys(HISTORY_INDEX_COLUMNS)
// v1 (pre-profile) trace column contract — exactly the columns migrateTraceProfile
// selects when rebuilding the tables with `profile` in their primary keys.
const TRACE_V1_COLUMNS = {
  trace_events: ['event_id', 'trace_id', 'span_id', 'source', 'kind', 'schema_version', 'occurred_ms', 'received_ms', 'payload_json'],
  traces: ['trace_id', 'session_id', 'root_span_id', 'root_kind', 'started_ms', 'ended_ms', 'status', 'coverage_json', 'updated_ms'],
  trace_spans: ['trace_id', 'span_id', 'parent_span_id', 'task_id', 'agent_id', 'kind', 'routine', 'attempt', 'status', 'started_ms', 'ended_ms', 'attributes_json'],
}
// v2/v3 (profile-scoped) trace column contract.
const TRACE_PROFILE_COLUMNS = {
  trace_events: ['profile', 'event_id', 'trace_id', 'span_id', 'source', 'kind', 'schema_version', 'occurred_ms', 'received_ms', 'payload_json'],
  traces: ['profile', 'trace_id', 'session_id', 'root_span_id', 'root_kind', 'started_ms', 'ended_ms', 'status', 'coverage_json', 'updated_ms'],
  trace_spans: ['profile', 'trace_id', 'span_id', 'parent_span_id', 'task_id', 'agent_id', 'kind', 'routine', 'attempt', 'status', 'started_ms', 'ended_ms', 'attributes_json'],
}
const TRACE_V1_PRIMARY_KEYS = {
  trace_events: ['event_id'],
  traces: ['trace_id'],
  trace_spans: ['trace_id', 'span_id'],
}
const TRACE_INDEX_TABLES = {
  idx_trace_events_trace: 'trace_events', idx_traces_session: 'traces',
  idx_traces_recent: 'traces', idx_spans_parent: 'trace_spans', idx_spans_task: 'trace_spans',
}
// v1 (pre-profile) trace index key columns; migrateTraceProfile drops the v1
// tables (and their indexes) and recreates the profile-scoped variants below.
const TRACE_V1_INDEX_COLUMNS = {
  idx_trace_events_trace: ['trace_id', 'occurred_ms', 'event_id'],
  idx_traces_session: ['session_id', 'updated_ms', 'trace_id'],
  idx_traces_recent: ['updated_ms', 'trace_id'],
  idx_spans_parent: ['trace_id', 'parent_span_id', 'started_ms'],
  idx_spans_task: ['trace_id', 'task_id', 'attempt'],
}
// v2/v3 (profile-scoped) trace index key columns.
const TRACE_PROFILE_INDEX_COLUMNS = {
  idx_trace_events_trace: ['profile', 'trace_id', 'occurred_ms', 'event_id'],
  idx_traces_session: ['profile', 'session_id', 'updated_ms', 'trace_id'],
  idx_traces_recent: ['profile', 'updated_ms', 'trace_id'],
  idx_spans_parent: ['profile', 'trace_id', 'parent_span_id', 'started_ms'],
  idx_spans_task: ['profile', 'trace_id', 'task_id', 'attempt'],
}
const TRACE_INDEXES = Object.keys(TRACE_INDEX_TABLES)

function schemaObjects(db) {
  return db.prepare(
    `SELECT type, name FROM sqlite_master WHERE lower(substr(name,1,7))<>'sqlite_' ORDER BY type, name`).all()
}
function tableInfo(db, table) {
  return db.prepare('SELECT name, type, pk FROM pragma_table_info(?) ORDER BY cid').all(table)
}
function indexColumns(db, index) {
  return db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(index).map(c => c.name)
}
function indexTable(db, index) {
  return db.prepare('SELECT tbl_name FROM sqlite_master WHERE type=? AND name=?').get('index', index)?.tbl_name
}
// Ordered column comparison: positional INSERT/binding and index key order both
// depend on column order, so a reordered-but-same-set shape must reject. A null
// entry in `expected` marks an expression index position (spans_status).
function sameColumns(actual, expected) {
  return actual.length === expected.length &&
    expected.every((name, i) => name === null ? actual[i] === null : actual[i] === name)
}

function binaryKeyColumns(db, index) {
  const terms = db.prepare('SELECT name, coll FROM pragma_index_xinfo(?) WHERE key=1 ORDER BY seqno').all(index)
  return terms.map(term => term.coll?.toUpperCase() === 'BINARY' ? term.name : null)
}

function validateTableKeys(db, table, columns, expected, label) {
  const key = columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name)
  const indexes = db.prepare('SELECT name, origin, partial FROM pragma_index_list(?) WHERE "unique"=1').all(table)
  const primary = indexes.find(index => index.origin === 'pk')
  if (!sameColumns(key, expected) || (primary && !sameColumns(binaryKeyColumns(db, primary.name), expected))) {
    throw new Error(`unsupported observability database: ${label} has an unexpected primary key`)
  }
  const unique = indexes.filter(index => index.origin !== 'pk')
  if (table !== 'spans') {
    if (unique.length !== 0) {
      throw new Error(`unsupported observability database: ${label} has an unexpected unique key`)
    }
    return
  }
  // Span inserts omit pk and use its generated rowid in events and links.
  if (columns[0].type.toUpperCase() !== 'INTEGER' || primary) {
    throw new Error("unsupported observability database: history table 'spans' lacks an integer rowid primary key")
  }
  // A second uniqueness constraint can change which span the upsert updates.
  if (unique.length !== 1 || unique[0].partial ||
      !sameColumns(binaryKeyColumns(db, unique[0].name).sort(), SPAN_UNIQUE_KEY)) {
    throw new Error("unsupported observability database: history table 'spans' has an unexpected unique key")
  }
}

// Validate every present history table and history index. Absence is never an
// error here: the opener creates missing history tables/indexes below.
function validateHistoryShape(db) {
  for (const table of HISTORY_TABLES) {
    const columns = tableInfo(db, table)
    if (columns.length === 0) continue  // absent, created below
    if (!sameColumns(columns.map(column => column.name), HISTORY_COLUMNS[table])) {
      throw new Error(`unsupported observability database: history table '${table}' has an unexpected column shape`)
    }
    validateTableKeys(db, table, columns, HISTORY_PRIMARY_KEYS[table], `history table '${table}'`)
  }
  for (const index of HISTORY_INDEXES) {
    const columns = indexColumns(db, index)
    if (columns.length === 0) continue  // absent, created below
    if (indexTable(db, index) !== HISTORY_INDEX_TABLES[index] ||
        !sameColumns(columns, HISTORY_INDEX_COLUMNS[index])) {
      throw new Error(`unsupported observability database: index '${index}' has an unexpected definition`)
    }
  }
}

// Read and validate the on-disk schema state before any persistent write (WAL
// mode switch, table/index creation, migration). The opener must fail closed
// here — while nothing has been written yet — instead of leaving a partially
// initialized database or silently writing into a foreign/newer schema.
//
// Classification is deliberately bounded:
//   - user_version < 0 or > 3  → reject (invalid / unsupported newer).
//   - user_version = 0         → fresh (no objects) or a legacy pre-trace shape:
//     only the four history tables (with their original ordered columns) and the
//     six indexes the pre-trace build created (right table, right ordered key
//     columns). A foreign table, a trace table, a view, a trigger, an unknown
//     index or a divergent/reordered column shape is ambiguous, so reject rather
//     than layer tables on top of foreign data.
//   - user_version 1..3        → the three trace tables must already exist with
//     the version's own column contract (v1 pre-profile, v2/v3 profile-scoped);
//     a missing or wrong-shaped one would otherwise fail after history tables
//     were created. Every present history table/index and trace index must match
//     its verified shape, and no foreign object may be layered on top. Missing
//     history tables/indexes are created by the opener below, so absence alone
//     is never rejected.
//
// Column order, primary keys and the span upsert key are checked before DDL.
// This is a shape check, not a comparison of all constraints or full index DDL.
function validateSchemaState(db) {
  const version = db.prepare('PRAGMA user_version').get()?.user_version ?? 0
  if (version < 0 || version > CURRENT_SCHEMA_VERSION) {
    throw new Error(`unsupported observability database: schema version ${version} is outside the supported 0..${CURRENT_SCHEMA_VERSION} range`)
  }
  const objects = schemaObjects(db)
  if (version === 0) {
    const knownTables = new Set(HISTORY_TABLES)
    const knownIndexes = new Set(HISTORY_INDEXES)
    for (const { type, name } of objects) {
      if (type === 'table' && knownTables.has(name)) continue
      if (type === 'index' && knownIndexes.has(name)) continue
      throw new Error('unsupported observability database: unrecognized nonempty user_version=0 schema')
    }
    validateHistoryShape(db)
    return
  }
  const knownTables = new Set([...HISTORY_TABLES, ...TRACE_TABLES])
  const knownIndexes = new Set([...HISTORY_INDEXES, ...TRACE_INDEXES])
  for (const { type, name } of objects) {
    if (type === 'table' && knownTables.has(name)) continue
    if (type === 'index' && knownIndexes.has(name)) continue
    throw new Error(`unsupported observability database: unrecognized ${type} '${name}' in a v${version} schema`)
  }
  validateHistoryShape(db)
  const traceColumns = version === 1 ? TRACE_V1_COLUMNS : TRACE_PROFILE_COLUMNS
  for (const table of TRACE_TABLES) {
    const columns = tableInfo(db, table)
    if (columns.length === 0) {
      throw new Error(`unsupported observability database: required trace table '${table}' is missing`)
    }
    if (!sameColumns(columns.map(column => column.name), traceColumns[table])) {
      throw new Error(`unsupported observability database: trace table '${table}' has an unexpected column shape for a v${version} schema`)
    }
    const key = TRACE_V1_PRIMARY_KEYS[table]
    validateTableKeys(db, table, columns, version === 1 ? key : ['profile', ...key], `trace table '${table}'`)
  }
  const traceIndexColumns = version === 1 ? TRACE_V1_INDEX_COLUMNS : TRACE_PROFILE_INDEX_COLUMNS
  for (const index of TRACE_INDEXES) {
    const columns = indexColumns(db, index)
    if (columns.length === 0) continue  // absent, left as-is
    if (indexTable(db, index) !== TRACE_INDEX_TABLES[index] ||
        !sameColumns(columns, traceIndexColumns[index])) {
      throw new Error(`unsupported observability database: index '${index}' has an unexpected definition`)
    }
  }
}

export function openDatabase({ databasePath, profile, retentionDays, pricing, trace, execution = executionSettings() }, run) {
  // Reserved trace profile names. The migration quarantines pre-profile legacy
  // rows under '~legacy' (an identifier-impossible name), and '__legacy__' was
  // the sentinel used by an early dev build. A real profile must never use
  // either, or its data would mix with the quarantined rows.
  if (profile === '__legacy__' || profile === '~legacy') {
    throw new Error(`reserved profile name: ${profile}`)
  }
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 })
  closeSync(openSync(databasePath, 'a', 0o600))
  // Read-only preflight for every existing nonempty database. A read-write open
  // of a database that still holds a committed WAL (a previous process exited
  // without a clean close) checkpoints that WAL when the last connection closes,
  // rewriting the main file and deleting -wal/-shm even though we only meant to
  // reject the schema. A read-only connection never checkpoints, so a denied
  // open leaves the main file and -wal byte-identical (SQLite may still rebuild
  // the -shm WAL-index). Absent or zero-byte files have nothing to validate and
  // must fall through to the read-write initializer below.
  //
  // This is not a concurrency guard: another process could still swap the file
  // between the two opens; the read-write validation below remains the final
  // check. The read-only phase exists solely to keep a rejection side-effect-free
  // against a pre-existing committed WAL.
  if (statSync(databasePath).size > 0) {
    let ro
    try {
      ro = new DatabaseSync(databasePath, { readOnly: true })
      validateSchemaState(ro)
    } finally {
      ro?.close()
    }
  }
  let db
  try {
    db = new DatabaseSync(databasePath)
    validateSchemaState(db)
    db.exec('PRAGMA busy_timeout=500; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON')
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions(
        profile TEXT NOT NULL, sid TEXT NOT NULL, version INTEGER NOT NULL,
        first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,parent TEXT,child INTEGER,depth INTEGER,
        PRIMARY KEY(profile,sid,version)
      );
      CREATE TABLE IF NOT EXISTS spans(
        pk INTEGER PRIMARY KEY,profile TEXT NOT NULL,sid TEXT NOT NULL,version INTEGER NOT NULL,
        kind TEXT NOT NULL,id TEXT NOT NULL,turn INTEGER,step INTEGER,
        first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,writer TEXT NOT NULL,data TEXT NOT NULL,
        UNIQUE(profile,sid,version,kind,id),
        FOREIGN KEY(profile,sid,version) REFERENCES sessions ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS events(
        profile TEXT NOT NULL,sid TEXT NOT NULL,version INTEGER NOT NULL,source TEXT NOT NULL,
        seq TEXT NOT NULL,span INTEGER NOT NULL REFERENCES spans ON DELETE CASCADE,
        PRIMARY KEY(profile,sid,version,source,seq)
      );
      CREATE TABLE IF NOT EXISTS links(
        span INTEGER NOT NULL REFERENCES spans ON DELETE CASCADE,
        relation TEXT NOT NULL,evidence TEXT NOT NULL, PRIMARY KEY(span,relation)
      );
      CREATE INDEX IF NOT EXISTS links_evidence ON links(evidence,relation);
      CREATE INDEX IF NOT EXISTS spans_session ON spans(profile,sid,version,turn,first_ms);
      CREATE INDEX IF NOT EXISTS spans_time ON spans(profile,kind,last_ms);
      CREATE INDEX IF NOT EXISTS spans_status ON spans(profile,json_extract(data,'$.status'),last_ms);
      CREATE INDEX IF NOT EXISTS events_span ON events(span);
      CREATE INDEX IF NOT EXISTS session_parent ON sessions(profile,parent);
    `)

    // ---- Workflow Trace (contract v1) -------------------------------------
    const traceConfig = trace ?? {}
    const traceRetentionDays = traceConfig.retentionDays ?? retentionDays
    const traceBudgetBytes = (traceConfig.budgetMiB ?? 256) * 1048576
    // Sentinel profile quarantining pre-profile legacy rows. '~' cannot appear
    // in a real profile id, so it can never collide with a live profile.
    const LEGACY_PROFILE = '~legacy'
    // Trace tables are profile-scoped exactly like the history tables: every
    // primary key, index, write and read is filtered by `profile` so one
    // profile can never read another profile's traces through a shared DB file.
    function createTraceTables(db2, prefix = '') {
      db2.exec(`
        CREATE TABLE ${prefix}trace_events (
          profile TEXT NOT NULL,
          event_id TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          span_id TEXT NOT NULL,
          source TEXT NOT NULL,
          kind TEXT NOT NULL,
          schema_version INTEGER NOT NULL,
          occurred_ms INTEGER NOT NULL,
          received_ms INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          PRIMARY KEY(profile,event_id)
        );
        CREATE TABLE ${prefix}traces (
          profile TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          root_span_id TEXT,
          root_kind TEXT NOT NULL DEFAULT 'turn',
          started_ms INTEGER,
          ended_ms INTEGER,
          status TEXT NOT NULL,
          coverage_json TEXT NOT NULL DEFAULT '{}',
          updated_ms INTEGER NOT NULL,
          PRIMARY KEY(profile,trace_id)
        );
        CREATE TABLE ${prefix}trace_spans (
          profile TEXT NOT NULL,
          trace_id TEXT NOT NULL,
          span_id TEXT NOT NULL,
          parent_span_id TEXT,
          task_id TEXT,
          agent_id TEXT,
          kind TEXT NOT NULL,
          routine TEXT,
          attempt INTEGER,
          status TEXT NOT NULL,
          started_ms INTEGER,
          ended_ms INTEGER,
          attributes_json TEXT NOT NULL DEFAULT '{}',
          PRIMARY KEY(profile,trace_id,span_id),
          FOREIGN KEY(profile,trace_id) REFERENCES ${prefix}traces(profile,trace_id) ON DELETE CASCADE
        );
      `)
      if (!prefix) {
        db2.exec(`
          CREATE INDEX idx_trace_events_trace
            ON trace_events(profile,trace_id,occurred_ms,event_id);
          CREATE INDEX idx_traces_session
            ON traces(profile,session_id,updated_ms DESC,trace_id);
          CREATE INDEX idx_traces_recent
            ON traces(profile,updated_ms DESC,trace_id);
          CREATE INDEX idx_spans_parent
            ON trace_spans(profile,trace_id,parent_span_id,started_ms);
          CREATE INDEX idx_spans_task
            ON trace_spans(profile,trace_id,task_id,attempt);
        `)
      }
    }
    // v1→v2: pre-existing trace tables lack `profile`. Rebuild them with profile
    // in the primary keys and quarantine legacy rows under the reserved sentinel
    // profile LEGACY_PROFILE ('~legacy', an identifier-impossible name) so they
    // are preserved (IDs/counts kept) but never silently attributed to — or
    // read by — any real profile.
    function migrateTraceProfile(db2) {
      const cols = db2.prepare('PRAGMA table_info(traces)').all()
      if (cols.some(c => c.name === 'profile')) return
      createTraceTables(db2, '_p2')
      db2.exec(`
        INSERT INTO _p2traces(profile,trace_id,session_id,root_span_id,root_kind,started_ms,ended_ms,status,coverage_json,updated_ms)
          SELECT '${LEGACY_PROFILE}',trace_id,session_id,root_span_id,root_kind,started_ms,ended_ms,status,coverage_json,updated_ms FROM traces;
        INSERT INTO _p2trace_spans(profile,trace_id,span_id,parent_span_id,task_id,agent_id,kind,routine,attempt,status,started_ms,ended_ms,attributes_json)
          SELECT '${LEGACY_PROFILE}',trace_id,span_id,parent_span_id,task_id,agent_id,kind,routine,attempt,status,started_ms,ended_ms,attributes_json FROM trace_spans;
        INSERT INTO _p2trace_events(profile,event_id,trace_id,span_id,source,kind,schema_version,occurred_ms,received_ms,payload_json)
          SELECT '${LEGACY_PROFILE}',event_id,trace_id,span_id,source,kind,schema_version,occurred_ms,received_ms,payload_json FROM trace_events;
        DROP TABLE trace_spans;
        DROP TABLE trace_events;
        DROP TABLE traces;
        ALTER TABLE _p2traces RENAME TO traces;
        ALTER TABLE _p2trace_spans RENAME TO trace_spans;
        ALTER TABLE _p2trace_events RENAME TO trace_events;
      `)
      db2.exec(`
        CREATE INDEX idx_trace_events_trace
          ON trace_events(profile,trace_id,occurred_ms,event_id);
        CREATE INDEX idx_traces_session
          ON traces(profile,session_id,updated_ms DESC,trace_id);
        CREATE INDEX idx_traces_recent
          ON traces(profile,updated_ms DESC,trace_id);
        CREATE INDEX idx_spans_parent
          ON trace_spans(profile,trace_id,parent_span_id,started_ms);
        CREATE INDEX idx_spans_task
          ON trace_spans(profile,trace_id,task_id,attempt);
      `)
    }
    // v2→v3: an early dev build quarantined legacy rows under '__legacy__',
    // which is also a legal capture profile and could therefore mix with live
    // data. Relabel them to the identifier-impossible sentinel LEGACY_PROFILE.
    // FK enforcement is off during the relabel because there is no ON UPDATE
    // CASCADE from trace_spans to traces, and the pragma cannot change inside
    // a transaction; it is restored afterwards.
    function migrateLegacySentinel(db2) {
      const fk = db2.prepare('PRAGMA foreign_keys').get()?.foreign_keys ?? 0
      db2.exec('PRAGMA foreign_keys=OFF')
      try {
        transaction(db2, () => {
          db2.exec(`
            UPDATE trace_events SET profile='${LEGACY_PROFILE}' WHERE profile='__legacy__';
            UPDATE trace_spans SET profile='${LEGACY_PROFILE}' WHERE profile='__legacy__';
            UPDATE traces SET profile='${LEGACY_PROFILE}' WHERE profile='__legacy__';
          `)
          db2.exec('PRAGMA user_version=3')
        })
      } finally {
        db2.exec(`PRAGMA foreign_keys=${fk ? 'ON' : 'OFF'}`)
      }
    }
    const version = db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version < 1) {
      transaction(db, () => {
        createTraceTables(db)
        db.exec('PRAGMA user_version=3')
      })
    } else if (version < 2) {
      transaction(db, () => {
        migrateTraceProfile(db)
        db.exec('PRAGMA user_version=3')
      })
    } else if (version < 3) {
      migrateLegacySentinel(db)
    }
    const traceInsert = db.prepare(`INSERT INTO trace_events(profile,event_id,trace_id,span_id,source,kind,
      schema_version,occurred_ms,received_ms,payload_json) VALUES(?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(profile,event_id) DO NOTHING`)
    const traceExisting = db.prepare('SELECT payload_json FROM trace_events WHERE profile=? AND event_id=?')
    const traceEnsure = db.prepare(`INSERT INTO traces(profile,trace_id,session_id,root_span_id,root_kind,
      started_ms,ended_ms,status,coverage_json,updated_ms) VALUES(?,?,?,?,?,?,NULL,'running','{}',?)
      ON CONFLICT(profile,trace_id) DO UPDATE SET
        session_id=traces.session_id,
        updated_ms=max(traces.updated_ms,excluded.updated_ms),
        started_ms=CASE WHEN traces.started_ms IS NULL THEN excluded.started_ms
          ELSE min(traces.started_ms,excluded.started_ms) END,
        root_span_id=coalesce(traces.root_span_id,excluded.root_span_id),
        root_kind=CASE WHEN traces.root_span_id IS NULL AND excluded.root_span_id IS NOT NULL
          THEN excluded.root_kind ELSE traces.root_kind END`)
    const traceRoot = db.prepare('SELECT root_span_id,root_kind FROM traces WHERE profile=? AND trace_id=?')
    const traceSetRoot = db.prepare(`UPDATE traces SET root_span_id=?,root_kind=?
      WHERE profile=? AND trace_id=? AND root_span_id IS NULL`)
    const traceSpan = db.prepare(`INSERT INTO trace_spans(profile,trace_id,span_id,parent_span_id,task_id,
      agent_id,kind,routine,attempt,status,started_ms,ended_ms,attributes_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(profile,trace_id,span_id) DO UPDATE SET
        parent_span_id=coalesce(trace_spans.parent_span_id,excluded.parent_span_id),
        task_id=coalesce(trace_spans.task_id,excluded.task_id),
        agent_id=coalesce(trace_spans.agent_id,excluded.agent_id),
        routine=coalesce(trace_spans.routine,excluded.routine),
        attempt=coalesce(trace_spans.attempt,excluded.attempt),
        started_ms=CASE WHEN trace_spans.started_ms IS NULL THEN excluded.started_ms
          WHEN excluded.started_ms IS NULL THEN trace_spans.started_ms
          ELSE min(trace_spans.started_ms,excluded.started_ms) END,
        ended_ms=coalesce(trace_spans.ended_ms,excluded.ended_ms),
        status=CASE
          WHEN trace_spans.status='running' AND excluded.status!='running' THEN excluded.status
          WHEN trace_spans.status='incomplete' AND excluded.status IN ('completed','failed','cancelled')
            THEN excluded.status
          ELSE trace_spans.status END,
        attributes_json=json_patch(trace_spans.attributes_json,excluded.attributes_json)`)
    const traceParent = db.prepare(`SELECT parent_span_id FROM trace_spans
      WHERE profile=? AND trace_id=? AND span_id=?`)
    const traceSync = db.prepare(`UPDATE traces SET
      status=CASE WHEN root_span_id IS NULL THEN status ELSE coalesce((
        SELECT status FROM trace_spans WHERE profile=traces.profile AND trace_id=traces.trace_id AND span_id=traces.root_span_id),status) END,
      started_ms=coalesce(started_ms,(SELECT started_ms FROM trace_spans
        WHERE profile=traces.profile AND trace_id=traces.trace_id AND span_id=traces.root_span_id)),
      ended_ms=coalesce((SELECT ended_ms FROM trace_spans
        WHERE profile=traces.profile AND trace_id=traces.trace_id AND span_id=traces.root_span_id),ended_ms),
      updated_ms=max(updated_ms,?) WHERE profile=? AND trace_id=?`)
    const coverageGet = db.prepare('SELECT coverage_json FROM traces WHERE profile=? AND trace_id=?')
    const coverageSet = db.prepare('UPDATE traces SET coverage_json=?,updated_ms=max(updated_ms,?) WHERE profile=? AND trace_id=?')

    function recordCoverage(traceId, source, state, reasonCode, droppedCount, at) {
      const row = coverageGet.get(profile, traceId)
      if (!row) return
      let coverage = {}
      try { coverage = JSON.parse(row.coverage_json) } catch { coverage = {} }
      const key = [source, state, reasonCode].join('|')
      coverage[key] = (coverage[key] ?? 0) + droppedCount
      coverageSet.run(JSON.stringify(coverage), at, profile, traceId)
    }
    function createsCycle(traceId, spanId, parentSpanId) {
      let cursor = parentSpanId, hops = 0
      while (cursor && hops++ < 128) {
        if (cursor === spanId) return true
        cursor = traceParent.get(profile, traceId, cursor)?.parent_span_id ?? null
      }
      return Boolean(cursor)
    }
    function projectTrace(row, at) {
      const { traceId, spanId, kind, spanKind, occurredMs } = row
      const attributes = row.attributes ?? {}
      const parentless = !row.parentSpanId
      const rootKind = spanKind === 'agent.run' && attributes.rootKind === 'workflow' ? 'workflow' : 'turn'
      // A trace's owning session is immutable: traceEnsure keeps the first writer
      // as the owner (ON CONFLICT ... session_id=traces.session_id), so legitimate
      // subagent children that share the parent trace under their own session id
      // never overwrite it. Cross-session injection is hard-rejected at capture
      // ingest, so no heuristic diagnostic is kept here.
      traceEnsure.run(profile, traceId, row.sessionId, null, rootKind, occurredMs, at)
      if (parentless && (spanKind === 'agent.run' || !traceRoot.get(profile, traceId)?.root_span_id)) {
        traceSetRoot.run(spanId, rootKind, profile, traceId)
      }
      if (kind === 'trace.coverage') {
        recordCoverage(traceId, attributes.source ?? 'observability', attributes.state ?? 'degraded',
          attributes.reasonCode ?? 'unknown', attributes.droppedCount ?? 1, at)
        traceSync.run(at, profile, traceId)
        return
      }
      let status = 'running', endedMs = null
      if (kind === 'span.ended') { status = attributes.status; endedMs = occurredMs }
      else if (kind === 'routing.decided') { status = 'completed'; endedMs = occurredMs }
      else if (kind === 'model.completed') {
        status = attributes.outcome === 'completed' ? 'completed'
          : attributes.outcome === 'aborted' ? 'cancelled' : 'failed'
        endedMs = occurredMs
      } else if (kind === 'memory.completed') {
        status = attributes.outcome === 'error' ? 'failed' : 'completed'
        endedMs = occurredMs
      } else if (kind === 'review.recorded') { status = 'completed'; endedMs = occurredMs }
      else if (kind === 'context.selected' || kind === 'delivery.verified') {
        status = 'completed'; endedMs = occurredMs
      }
      let parentSpanId = row.parentSpanId ?? null
      if (parentSpanId === spanId) {
        parentSpanId = null
        recordCoverage(traceId, 'observability', 'unlinked', 'self-parent', 1, at)
      } else if (parentSpanId && createsCycle(traceId, spanId, parentSpanId)) {
        parentSpanId = null
        recordCoverage(traceId, 'observability', 'unlinked', 'parent-cycle', 1, at)
      }
      const stored = { ...attributes }
      delete stored.status
      // D: v2 model usage is recorded only when independently verified (unverified
      // v2 usage must not count toward cost); v1 usage is always trusted.
      if (row.schemaVersion === 2 && kind === 'model.completed' && stored.verified !== true) {
        delete stored.usage
        delete stored.verified
      }
      traceSpan.run(profile, traceId, spanId, parentSpanId, row.taskId ?? null, row.agentId ?? null,
        spanKind, attributes.routine ?? null, row.attempt ?? null, status, occurredMs, endedMs,
        JSON.stringify(stored))
      traceSync.run(at, profile, traceId)
    }

    // Only newly inserted events are projected; conflicts stay idempotent but a
    // different payload under the same eventId is a diagnostic, not an overwrite.
    function writeTrace(rows) {
      let inserted = 0, duplicate = 0, invalid = 0, unknown = 0
      transaction(db, () => {
        for (const row of rows) {
          if (!row || typeof row !== 'object' || Array.isArray(row)) { invalid++; continue }
          const at = Number.isFinite(row.receivedAtMs) ? row.receivedAtMs : Date.now()
          const payload = JSON.stringify(row)
          // A3 / plan:171: unknown versions are rejected at entry and recorded as
          // metadata-only coverage — the event body is never stored raw.
          if (row.schemaVersion !== 1 && row.schemaVersion !== 2) {
            unknown++
            if (/^[0-9a-f]{32}$/.test(row.traceId) && typeof row.sessionId === 'string' && row.sessionId) {
              traceEnsure.run(profile, row.traceId, row.sessionId, null, 'turn', Number(row.occurredMs) || at, at)
              recordCoverage(row.traceId, 'observability', 'dropped', 'unknown-schema', 1, at)
              traceSync.run(at, profile, row.traceId)
            }
            continue
          }
          if (!/^[0-9a-f]{32}$/.test(row.eventId) || !/^[0-9a-f]{32}$/.test(row.traceId) ||
              !/^sp_[0-9a-f]{24}$/.test(row.spanId) || typeof row.sessionId !== 'string' || !row.sessionId) {
            invalid++
            continue
          }
          // A2: a trace's session is immutable — the first session to claim a trace
          // owns it (subagent children legitimately write the parent's traceId with
          // their own sessionId, so no per-row reject here; traceEnsure keeps the
          // original owner via ON CONFLICT ... session_id=traces.session_id, and
          // cross-session injection is hard-rejected at capture ingest).
          const result = traceInsert.run(profile, row.eventId, row.traceId, row.spanId, row.source, row.kind,
            row.schemaVersion, row.occurredMs, at, payload)
          if (result.changes === 0) {
            duplicate++
            const existing = traceExisting.get(profile, row.eventId)
            if (existing && existing.payload_json !== payload) {
              traceEnsure.run(profile, row.traceId, row.sessionId, null, 'turn', row.occurredMs, at)
              recordCoverage(row.traceId, 'observability', 'dropped', 'duplicate-mismatch', 1, at)
              traceSync.run(at, profile, row.traceId)
            }
            continue
          }
          inserted++
          projectTrace(row, at)
        }
      })
      return { inserted, duplicate, invalid, unknown }
    }

    // Startup reconciliation: rows left running by a previous process become
    // incomplete after the grace window; a late terminal event may still flip
    // incomplete back to completed (never the reverse).
    function traceStale(now = Date.now(), graceMs) {
      const grace = Number.isFinite(graceMs) ? graceMs : (traceConfig.staleSpanGraceMs ?? 300000)
      const cutoff = now - grace
      const affected = new Set()
      transaction(db, () => {
        const spans = db.prepare(`SELECT trace_id,span_id FROM trace_spans
          WHERE profile=? AND status='running' AND started_ms IS NOT NULL AND started_ms < ? LIMIT 5000`).all(profile, cutoff)
        const staleSpan = db.prepare(`UPDATE trace_spans SET status='incomplete'
          WHERE profile=? AND trace_id=? AND span_id=? AND status='running'`)
        for (const s of spans) { staleSpan.run(profile, s.trace_id, s.span_id); affected.add(s.trace_id) }
        const orphan = db.prepare(`SELECT trace_id FROM traces
          WHERE profile=? AND status='running' AND root_span_id IS NULL AND updated_ms < ? LIMIT 2000`).all(profile, cutoff)
        const staleTrace = db.prepare(`UPDATE traces SET status='incomplete',updated_ms=max(updated_ms,?)
          WHERE profile=? AND trace_id=? AND status='running'`)
        for (const t of orphan) { staleTrace.run(now, profile, t.trace_id); affected.add(t.trace_id) }
        for (const traceId of affected) {
          traceSync.run(now, profile, traceId)
          recordCoverage(traceId, 'observability', 'degraded', 'stale', 1, now)
        }
      })
      return affected.size
    }

    // Retention is one transaction over trace_events + traces (spans cascade).
    // The budget pass only removes non-active (older) traces.
    function tracePrune(now = Date.now()) {
      const before = now - traceRetentionDays * 86400000
      let removed = 0
      transaction(db, () => {
        db.prepare(`DELETE FROM trace_events WHERE profile=? AND trace_id IN
          (SELECT trace_id FROM traces WHERE profile=? AND updated_ms < ?)`).run(profile, profile, before)
        removed = db.prepare('DELETE FROM traces WHERE profile=? AND updated_ms < ?').run(profile, before).changes
        let size = 0
        try { size = statSync(databasePath).size } catch { return }
        for (let pass = 0; pass < 200 && size > traceBudgetBytes; pass++) {
          const ids = db.prepare(`SELECT trace_id FROM traces
            WHERE profile=? AND status IN ('completed','failed','cancelled')
            ORDER BY updated_ms ASC, trace_id ASC LIMIT 256`).all(profile).map(r => r.trace_id)
          if (!ids.length) break
          const dropEvents = db.prepare('DELETE FROM trace_events WHERE profile=? AND trace_id=?')
          const dropTrace = db.prepare('DELETE FROM traces WHERE profile=? AND trace_id=?')
          for (const id of ids) { dropEvents.run(profile, id); dropTrace.run(profile, id) }
          removed += ids.length
          try { size = statSync(databasePath).size } catch { break }
        }
      })
      return removed
    }

    const clean = value => typeof value === 'string' ? value.replace(/[^\w.:/+-]/g, '').slice(0, 128) : null
    function cursorOf(value) {
      if (typeof value !== 'string' || !value) return null
      const index = value.indexOf(':')
      if (index <= 0) throw Error('Invalid cursor')
      const at = Number(value.slice(0, index)), id = value.slice(index + 1)
      if (!Number.isSafeInteger(at) || at < 0 || !/^[0-9a-f]{32}$/.test(id)) throw Error('Invalid cursor')
      return { at, id }
    }
    function coverageOf(json) {
      try { return JSON.parse(json) } catch { return {} }
    }
    // A1: bounded metadata aggregation pushed into SQL — scalar json_extract, no
    // JSON.parse, and a hard cap so a huge trace never reads the whole tree.
    const METADATA_LIMIT = 500
    const traceKindCounts = db.prepare('SELECT kind, count(*) AS n FROM trace_spans WHERE profile=? AND trace_id=? GROUP BY kind')
    const traceEventCount = db.prepare('SELECT count(*) AS n FROM trace_events WHERE profile=? AND trace_id=?')
    const traceMetadata = db.prepare(`SELECT kind, started_ms,
      json_extract(attributes_json,'$.executedModel') AS executedModel,
      json_extract(attributes_json,'$.requestedModel') AS requestedModel,
      json_extract(attributes_json,'$.appliedModel') AS appliedModel,
      json_extract(attributes_json,'$.verdict') AS verdict,
      json_extract(attributes_json,'$.mode') AS mode,
      json_extract(attributes_json,'$.usage.inputTokens') AS inputTokens,
      json_extract(attributes_json,'$.usage.outputTokens') AS outputTokens,
      json_extract(attributes_json,'$.usage.cacheReadTokens') AS cacheReadTokens,
      json_extract(attributes_json,'$.usage.cacheWriteTokens') AS cacheWriteTokens
      FROM trace_spans WHERE profile=? AND trace_id=? AND kind IN ('model.call','review.result','routing.decision','subagent.run')
      ORDER BY coalesce(started_ms,ended_ms), span_id LIMIT ${METADATA_LIMIT + 1}`)
    // O3/A4: per-trace cost estimate from model.call usage × configured pricing.
    // Priced by the SPAN's own started_ms, never silently zeroed for unpriced
    // usage, and grouped by currency+source so cross-currency is never summed.
    function traceCostOf({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
      executedModel, requestedModel, appliedModel }, at) {
      if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) return null
      const name = executedModel ?? requestedModel ?? appliedModel
      if (typeof name !== 'string' || !name) return null
      const slash = name.indexOf('/')
      const provider = slash > 0 ? name.slice(0, slash) : null
      const model = slash > 0 ? name.slice(slash + 1) : name
      // A4: select the rate in effect at the span's own started_ms — the newest
      // `since` that is still <= at — so a mid-trace price change is respected.
      let rate = null
      for (const r of pricing) {
        if (r.model === model && r.provider === provider && r.since <= (at ?? 0)) {
          if (!rate || r.since > rate.since) rate = r
        }
      }
      if (!rate) return null
      const amount = (inputTokens * rate.input + outputTokens * rate.output +
        (cacheReadTokens ?? 0) * rate.cacheRead + (cacheWriteTokens ?? 0) * rate.cacheWrite) / 1e6
      return { amount, currency: rate.currency, source: 'estimate' }
    }
    function traceShape(row) {
      const kinds = traceKindCounts.all(profile, row.trace_id)
      const spanCount = kinds.reduce((sum, k) => sum + k.n, 0)
      const summary = Object.fromEntries(kinds.map(k => [k.kind, k.n]))
      const meta = traceMetadata.all(profile, row.trace_id)
      const metaComplete = meta.length <= METADATA_LIMIT
      if (!metaComplete) meta.pop()
      const modelCounts = new Map(), verdicts = new Set()
      const costGroups = new Map()  // '<currency> <source>' -> amount
      let verdict = null, verdictAt = -Infinity, routingMode = null, routingAt = -Infinity
      let subagentCount = 0, costKnown = 0, unpriced = 0
      for (const s of meta) {
        if (s.kind === 'subagent.run') subagentCount++
        if (s.kind === 'model.call') {
          const name = s.executedModel ?? s.requestedModel ?? s.appliedModel
          if (typeof name === 'string' && name) {
            modelCounts.set(name, (modelCounts.get(name) ?? 0) + 1)
            const fullUsage = Number.isFinite(s.inputTokens) && Number.isFinite(s.outputTokens)
            if (fullUsage) {
              const cost = traceCostOf(s, s.started_ms)
              if (cost) {
                costKnown++
                const key = cost.currency + ' ' + cost.source
                costGroups.set(key, (costGroups.get(key) ?? 0) + cost.amount)
              } else unpriced++
            }
          }
        }
        if (s.kind === 'review.result' && typeof s.verdict === 'string' && s.verdict) {
          verdicts.add(s.verdict)
          const at = s.started_ms ?? 0
          if (at >= verdictAt) { verdict = s.verdict; verdictAt = at }
        }
        if (s.kind === 'routing.decision' && typeof s.mode === 'string' && s.mode) {
          const at = s.started_ms ?? 0
          if (at >= routingAt) { routingMode = s.mode; routingAt = at }
        }
      }
      const costEntries = [...costGroups.entries()].sort()
      const eventCount = traceEventCount.get(profile, row.trace_id).n
      return { traceId: row.trace_id, sessionId: row.session_id, rootSpanId: row.root_span_id,
        rootKind: row.root_kind, status: row.status, startedMs: row.started_ms, endedMs: row.ended_ms,
        durationMs: row.started_ms != null && row.ended_ms != null ? row.ended_ms - row.started_ms : null,
        updatedMs: row.updated_ms, spanCount, eventCount, summary,
        models: [...modelCounts.keys()].sort(),
        modelCounts: Object.fromEntries([...modelCounts.entries()]
          .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))),
        verdict, subagentCount, routingMode, verdicts: [...verdicts].sort(),
        costs: Object.fromEntries(costEntries), costKnown, unpriced,
        cost: costEntries.length === 1
          ? { amount: costEntries[0][1], currency: costEntries[0][0].split(' ')[0], source: costEntries[0][0].split(' ')[1] }
          : null,
        truncated: spanCount > 500, metaComplete, coverage: coverageOf(row.coverage_json) }
    }
    function traces(options) {
      const { from, to, status, sessionId } = options
      const limit = options.limit ?? 50
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid limit')
      const args = [profile, from, to]
      const where = ['profile=?', 'updated_ms BETWEEN ? AND ?']
      if (status) { where.push('status=?'); args.push(status) }
      if (sessionId) { where.push('session_id=?'); args.push(sessionId) }
      const cursor = cursorOf(options.cursor)
      if (cursor) {
        where.push('(updated_ms < ? OR (updated_ms = ? AND trace_id < ?))')
        args.push(cursor.at, cursor.at, cursor.id)
      }
      const page = db.prepare(`SELECT * FROM traces WHERE ${where.join(' AND ')}
        ORDER BY updated_ms DESC,trace_id DESC LIMIT ?`).all(...args, limit + 1)
      const more = page.length > limit
      if (more) page.pop()
      const last = page[page.length - 1]
      return { traces:page.map(traceShape), more,
        nextCursor:more && last ? last.updated_ms + ':' + last.trace_id : null,
        window:{ from, to } }
    }
    function traceDetail(options) {
      const row = db.prepare('SELECT * FROM traces WHERE profile=? AND trace_id=?').get(profile, options.traceId)
      if (!row) return null
      const limit = options.limit ?? 50
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid limit')
      const cursor = options.cursor ? cursorOf(options.cursor) : null
      const args = [profile, options.traceId]
      let clause = ''
      if (cursor) { clause = ' AND (occurred_ms > ? OR (occurred_ms = ? AND event_id > ?))'; args.push(cursor.at, cursor.at, cursor.id) }
      const events = db.prepare(`SELECT * FROM trace_events WHERE profile=? AND trace_id=?${clause}
        ORDER BY occurred_ms,event_id LIMIT ?`).all(...args, limit + 1)
      const more = events.length > limit
      if (more) events.pop()
      const last = events[events.length - 1]
      const spans = db.prepare(`SELECT * FROM trace_spans WHERE profile=? AND trace_id=?
        ORDER BY coalesce(started_ms,ended_ms),span_id LIMIT 501`).all(profile, options.traceId)
      const moreSpans = spans.length > 500
      if (moreSpans) spans.pop()
      return { ...traceShape(row), spans:spans.map(span => ({
        spanId:span.span_id, parentSpanId:span.parent_span_id, taskId:span.task_id,
        agentId:span.agent_id, kind:span.kind, routine:clean(span.routine), attempt:span.attempt,
        status:span.status, startedMs:span.started_ms, endedMs:span.ended_ms,
        durationMs:span.started_ms != null && span.ended_ms != null ? span.ended_ms - span.started_ms : null,
        attributes:coverageOf(span.attributes_json),
      })), moreSpans, events:events.map(event => {
        let payload = {}
        try { payload = JSON.parse(event.payload_json) } catch { payload = {} }
        return { eventId:event.event_id, spanId:event.span_id, source:event.source, kind:event.kind,
          occurredMs:event.occurred_ms, receivedAtMs:event.received_ms,
          parentSpanId:payload.parentSpanId, attempt:payload.attempt,
          attributes:payload.attributes ?? {} }
      }), more, nextCursor:more && last ? last.occurred_ms + ':' + last.event_id : null }
    }

    const session = db.prepare(`INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(profile,sid,version)
      DO UPDATE SET last_ms=max(last_ms,excluded.last_ms),first_ms=min(first_ms,excluded.first_ms),
        -- Negative depth marks conflicting ancestry for grouping only. Preserve
        -- the original links used by workflow cost attribution and timelines.
        depth=CASE WHEN excluded.child IS NOT NULL AND
          (child IS NOT excluded.child OR parent IS NOT excluded.parent)
          THEN -1 ELSE depth END`)
    const seen = db.prepare('SELECT 1 FROM events WHERE profile=? AND sid=? AND version=? AND source=? AND seq=?')
    const mark = db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)')
    const span = db.prepare(`INSERT INTO spans(profile,sid,version,kind,id,turn,step,first_ms,last_ms,writer,data)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(profile,sid,version,kind,id) DO UPDATE SET
      first_ms=min(first_ms,excluded.first_ms),last_ms=max(last_ms,excluded.last_ms),
      writer=excluded.writer,data=json_patch(data,excluded.data) RETURNING pk`)
    const previous = db.prepare('SELECT data FROM spans WHERE profile=? AND sid=? AND version=? AND kind=? AND id=?')
    function mergePatch(key, kind, id, patch) {
      if (kind !== 'tool' || !patch || patch.failure == null) return patch
      const row = previous.get(...key, kind, id)
      let failure
      if (row) {
        try { failure = JSON.parse(row.data)?.failure } catch { failure = undefined }
      }
      const merged = mergeFailure(failure, patch.failure)
      // json_patch removes null members, so an earlier status cannot survive
      // when the merged evidence replaces it.
      return { ...patch, failure: { code: merged.code, httpStatus: merged.httpStatus ?? null,
        conflict: merged.conflict === true ? true : null } }
    }
    const link = db.prepare('INSERT OR IGNORE INTO links VALUES(?,?,?)')
    function write(rows) {
      let unknown = 0, duplicate = 0
      transaction(db, () => {
        for (const row of rows) {
          // Unknown contract versions are counted and skipped, never coerced.
          if (row.schemaVersion != null && row.schemaVersion !== 1) { unknown++; continue }
          const {sid, version, source, seq, time, kind, id, patch} = row
          const key = [profile, sid, version]
          if (seen.get(...key, source, seq)) { duplicate++; continue }
          if (kind === 'model') estimate(patch, time, pricing)
          session.run(...key, time, time, row.parent ?? null, Number(row.child), row.depth ?? null)
          const mergedPatch = mergePatch(key, kind, id, patch)
          const {pk} = span.get(...key, kind, id, row.turn ?? null, row.step ?? null, time, time, run, JSON.stringify(mergedPatch))
          mark.run(...key, source, seq, pk)
          if (patch.recommendation) link.run(pk, kind === 'delegation' ? 'child' : 'recommendation', patch.recommendation)
        }
      })
      return { unknown, duplicate }
    }

    // Expire complete turns as a group. Foreign keys retire their events and evidence.
    function prune(now = Date.now()) {
      const before = now - retentionDays * 86400000
      const expiredTraces = tracePrune(now)
      const removed = transaction(db, () => {
        const removed = db.prepare(`DELETE FROM spans WHERE pk IN (
          SELECT s.pk FROM spans s WHERE s.profile=? AND s.last_ms < ? AND NOT EXISTS (
            SELECT 1 FROM spans t WHERE t.profile=s.profile AND t.sid=s.sid AND t.version=s.version
            AND t.turn=s.turn AND t.last_ms>=?) LIMIT 2048)`).run(profile, before, before).changes
        db.prepare(`DELETE FROM sessions WHERE profile=? AND last_ms < ? AND NOT EXISTS (
          SELECT 1 FROM spans s WHERE s.profile=sessions.profile AND s.sid=sessions.sid AND s.version=sessions.version)`).run(profile,before)
        return removed
      })
      return removed + expiredTraces
    }
    // A migrated format can recycle seq. Prefer the newer format only inside
    // its observed interval; archived versions remain individually selectable.
    const canonical = `NOT EXISTS (SELECT 1 FROM sessions n WHERE n.profile=s.profile AND n.sid=s.sid
      AND n.version>s.version AND s.last_ms BETWEEN n.first_ms AND n.last_ms)`
    const modelExpr = "coalesce(json_extract(s.data,'$.reported.model'),json_extract(s.data,'$.requested.model'))"
    const duration = d => d.start != null && d.end >= d.start ? d.end - d.start : null
    const exactSession = db.prepare(
      'SELECT sid,version,parent,child,depth FROM sessions WHERE profile=? AND sid=? AND version=?')
    // The Host records only a parent ID. Two versions make that edge ambiguous.
    const parentVersions = db.prepare(
      'SELECT sid,version,parent,child,depth FROM sessions WHERE profile=? AND sid=? LIMIT 2')
    function familyRoot({ sid, version }) {
      let current = exactSession.get(profile, sid, version)
      const visited = new Set()
      while (current && !visited.has(current.sid)) {
        if (current.depth < 0 || current.depth > 8) return null
        if (current.child === 0 && current.parent == null) {
          return JSON.stringify([current.sid, current.version])
        }
        if (current.child !== 1 || !current.parent || visited.size >= 8) return null
        visited.add(current.sid)
        const candidates = parentVersions.all(profile, current.parent)
        if (candidates.length !== 1) return null
        current = candidates[0]
      }
      return null
    }

    function overview({from, to, model}) {
      const counts = reliability()
      const groups = failureGroups(familyRoot)
      const trend = model ? null : toolTrend(from,to)
      const where = 's.profile=? AND s.last_ms BETWEEN ? AND ? AND ' + canonical
      const params = [profile,from,to]
      const turns = { completed: 0, error: 0, aborted: 0, incomplete: 0, other: 0 }
      const models = new Set(), costs = new Map(), decisionCosts = new Map()
      const turnLatencies = [], modelLatencies = [], firstChunkLatencies = [], visibleTextLatencies = []
      const turnStarts = new Map(), firstChunks = new Map()
      const tokens = { input: 0, output: 0, total: 0 }
      let attempts = 0, usageKnown = 0, costKnown = 0, inputKnown = 0, outputKnown = 0, totalKnown = 0
      let decisionCostSamples = 0
      const matchTurn = model ? ` AND EXISTS(SELECT 1 FROM spans m WHERE m.profile=s.profile AND m.sid=s.sid
        AND m.version=s.version AND m.turn=s.turn AND m.kind='model'
        AND coalesce(json_extract(m.data,'$.reported.model'),json_extract(m.data,'$.requested.model'))=?)` : ''
      for (const r of db.prepare("SELECT s.sid,s.version,s.turn,s.data FROM spans s WHERE s.kind='turn' AND "+where+matchTurn).iterate(...params,...(model?[model]:[]))) {
        const d = JSON.parse(r.data)
        if (d.start == null || d.end == null || ['interrupted','forked','unknown'].includes(d.status)) turns.incomplete++
        else if (Object.hasOwn(turns,d.status)) turns[d.status]++
        else turns.other++
        if (d.status === 'completed' && duration(d) !== null) turnLatencies.push(duration(d))
        if (d.start != null) turnStarts.set(r.sid+'|'+r.version+'|'+r.turn, d.start)
      }
      for (const r of db.prepare("SELECT s.sid,s.version,s.turn,s.step,s.id,s.last_ms,s.data,"+modelExpr+" AS model FROM spans s WHERE s.kind='model' AND "+where).iterate(...params)) {
        const d = JSON.parse(r.data)
        // Collect the turn's first model chunk before the optional model filter,
        // so "whole turn first chunk" still means the turn's first chunk.
        if (d.start != null && Number.isFinite(d.firstChunkMs)) {
          const key = r.sid+'|'+r.version+'|'+r.turn, at = d.start + d.firstChunkMs
          if (!firstChunks.has(key) || at < firstChunks.get(key)) firstChunks.set(key, at)
        }
        if (r.model) models.add(r.model)
        if (model && model !== r.model) continue
        counts.model(r,d)
        if (d.status === 'error') groups.add({ sid: r.sid, version: r.version,
          end: d.end, key: JSON.stringify([r.sid, r.version, r.id]) })
        attempts++
        if (d.usage) {
          usageKnown++
          if (Number.isFinite(d.usage.inputTokens)) { inputKnown++; tokens.input += d.usage.inputTokens }
          if (Number.isFinite(d.usage.outputTokens)) { outputKnown++; tokens.output += d.usage.outputTokens }
          if (Number.isFinite(d.usage.totalTokens)) { totalKnown++; tokens.total += d.usage.totalTokens }
        }
        if (d.cost) {
          costKnown++
          const key = d.cost.currency + ' ' + d.cost.source
          costs.set(key,(costs.get(key) ?? 0) + d.cost.amount)
        }
        const callMs = duration(d)
        if (callMs !== null) modelLatencies.push(callMs)
        if (Number.isFinite(d.firstChunkMs)) firstChunkLatencies.push(d.firstChunkMs)
        if (Number.isFinite(d.firstVisibleTextMs)) visibleTextLatencies.push(d.firstVisibleTextMs)
      }
      // A routing decision cost is listed on its own line; it is not a model
      // attempt cost, so it never enters the per-attempt cost groups above.
      for (const r of db.prepare("SELECT s.sid,s.version,s.turn,s.last_ms,s.data FROM spans s WHERE s.kind='tool' AND "+where).iterate(...params)) {
        const d = JSON.parse(r.data)
        if (!model) { counts.tool(r,d); trend.add(r,d) }
        if (!d.decisionCost) continue
        decisionCostSamples++
        const key = d.decisionCost.currency + ' ' + d.decisionCost.source
        decisionCosts.set(key,(decisionCosts.get(key) ?? 0) + d.decisionCost.amount)
      }
      for (const r of db.prepare("SELECT s.sid,s.version,s.data FROM spans s WHERE s.kind='retry' AND "+where).iterate(...params)) {
        if (!model) counts.retry(r, JSON.parse(r.data))
      }
      const turnFirstLatencies = []
      for (const [key, at] of firstChunks) {
        const start = turnStarts.get(key)
        if (start != null && at >= start) turnFirstLatencies.push(at - start)
      }
      const stats = values => {
        values.sort((a,b) => a-b)
        return { samples: values.length, p50: values[Math.ceil(values.length * .5)-1] ?? null,
          p95: values[Math.ceil(values.length * .95)-1] ?? null }
      }
      const denominator = turns.completed + turns.error
      const turnStats = stats(turnLatencies)
      return { toolTrend:trend ? {...trend.finish(),tracking:execution.enabled} : undefined, reliability: { ...counts.finish(), ...groups.finish() }, toolsIncluded: !model, retriesIncluded: !model && execution.enabled, turns, attempts, usageKnown, costKnown, tokens, inputKnown, outputKnown, totalKnown,
        costs: Object.fromEntries(costs), errorRate: denominator ? turns.error / denominator : null,
        turnSamples: turnStats.samples, turnP50: turnStats.p50, turnP95: turnStats.p95,
        modelCalls: stats(modelLatencies), firstChunk: stats(firstChunkLatencies),
        visibleText: stats(visibleTextLatencies), turnFirstChunk: stats(turnFirstLatencies),
        decisionCost: Object.fromEntries(decisionCosts), decisionCostSamples, models: [...models].sort() }
    }
    function rows(query) {
      const {sid,version,from,to,model,offset} = query
      const args = [profile,from,to]
      const where = ['s.profile=?', "s.kind<>'agent-execution'", 's.last_ms BETWEEN ? AND ?']
      if (sid) { where.push('s.sid=?'); args.push(sid) }
      if (version != null) { where.push('s.version=?'); args.push(version) }
      else where.push(canonical)
      if (model) {
        where.push(`EXISTS (SELECT 1 FROM spans m WHERE m.profile=s.profile AND m.sid=s.sid AND m.version=s.version
          AND m.turn=s.turn AND m.kind='model' AND coalesce(json_extract(m.data,'$.reported.model'),json_extract(m.data,'$.requested.model'))=?)`)
        args.push(model)
      }
      const page = db.prepare(`SELECT s.*,l.parent,l.child FROM spans s JOIN sessions l USING(profile,sid,version)
        WHERE ${where.join(' AND ')} ORDER BY s.last_ms DESC,s.pk DESC LIMIT 101 OFFSET ?`).all(...args,offset)
      const more = page.length > 100
      if (more) page.pop()
      const lookup = db.prepare(`SELECT t.sid,t.version,t.turn,t.step,t.data FROM links mine JOIN links other
        ON other.evidence=mine.evidence AND other.relation!=mine.relation JOIN spans t ON t.pk=other.span
        JOIN sessions sess ON sess.profile=t.profile AND sess.sid=t.sid AND sess.version=t.version
        WHERE mine.span=? AND t.profile=? AND
        ((mine.relation='child' AND t.sid=?) OR (mine.relation='recommendation' AND sess.parent=? AND sess.child=1))
        ORDER BY t.version DESC LIMIT 2`)
      const partnersOf = db.prepare(`SELECT DISTINCT t.sid,t.version,sess.parent,sess.child FROM links l
        JOIN spans t ON t.pk=l.span JOIN sessions sess ON sess.profile=t.profile AND sess.sid=t.sid AND sess.version=t.version
        WHERE l.evidence=? AND l.relation='child' AND t.profile=? ORDER BY t.version DESC LIMIT 20`)
      const callsOf = db.prepare(`SELECT turn,step,kind,id,first_ms,data FROM spans
        WHERE profile=? AND sid=? AND version=? AND kind IN ('model','tool','error')
        ORDER BY first_ms,pk LIMIT 40`)
      let unlinked = 0
      const results = page.map(r => {
        const data = JSON.parse(r.data)
        const d = r.kind === 'retry' ? retryEvidence(data) : data
        let related, expansions, ambiguous = false, counted = false
        if (d.recommendation) {
          const matches = lookup.all(r.pk,profile,r.child ? r.parent : null,r.sid)
          if (matches.length === 1) {
            const m = matches[0], details = JSON.parse(m.data)
            related = { sid:m.sid,version:m.version,turn:m.turn,step:m.step,recommended:details.recommended }
          }
          // Child sessions that carry the same recommendation tag are reached
          // only through explicit links, and only when the child header proves
          // the parent. Missing locator fields are counted, never guessed.
          const partners = partnersOf.all(d.recommendation, profile)
          if (r.child) {
            if (partners.filter(p => p.parent === r.parent).length > 1) ambiguous = true
          } else {
            const valid = partners.filter(p => p.parent === r.sid && Number(p.child) === 1)
            if (valid.length) {
              ambiguous = valid.length > 1
              expansions = valid.map(p => ({ sid:p.sid, version:p.version, ambiguous,
                calls: callsOf.all(profile,p.sid,p.version).map(call => {
                  const cd = JSON.parse(call.data)
                  return { turn:call.turn, step:call.step, kind:call.kind, id:call.id, time:call.first_ms,
                    ...cd, durationMs:duration(cd) }
                }) }))
            } else if (partners.length) { unlinked++; counted = true }
          }
          if (!related && !expansions && !counted) unlinked++
        }
        return { sid:r.sid,version:r.version,turn:r.turn,step:r.step,kind:r.kind,id:r.id,time:r.first_ms,
          parent:r.parent, related, expansions, ambiguous, ...d, durationMs:duration(d),
          status:d.status ?? (d.start != null && r.writer === run ? 'open' : 'incomplete') }
      })
      const versions = sid ? db.prepare('SELECT version,first_ms AS since FROM sessions WHERE profile=? AND sid=? ORDER BY version DESC').all(profile,sid) : []
      const children = sid ? db.prepare('SELECT sid,version FROM sessions WHERE profile=? AND parent=? AND child=1 ORDER BY last_ms DESC LIMIT 100').all(profile,sid) : []
      return { rows:results, more, versions, children, unlinked }
    }
    const coverage = db.prepare('SELECT min(first_ms) AS since,max(last_ms) AS through FROM sessions WHERE profile=?')
    // Read-only, profile-scoped aggregate counts. Only scalar counts and the
    // enumerated classification values below may leave this function; never
    // session/trace/event IDs, model names, prompts, memory text, paths or raw
    // span/envelope data.
    function usageSummary(options) {
      const { from, to } = options
      const where = `profile=? AND occurred_ms>=? AND occurred_ms<? AND schema_version IN (1,2)`
      const all = sql => db.prepare(sql).all(profile, from, to)
      const window = db.prepare(
        `SELECT count(*) AS events,
                count(DISTINCT json_extract(payload_json,'$.sessionId')) AS sessions,
                count(DISTINCT trace_id) AS traces,
                min(occurred_ms) AS first_ms,
                max(occurred_ms) AS last_ms
         FROM trace_events WHERE ${where}`).get(profile, from, to)
      const memory = all(
        `SELECT json_extract(payload_json,'$.attributes.operation') AS operation,
                json_extract(payload_json,'$.attributes.outcome') AS outcome,
                json_extract(payload_json,'$.attributes.mode') AS mode,
                json_extract(payload_json,'$.attributes.scope') AS scope,
                json_extract(payload_json,'$.attributes.fallback') AS fallback,
                count(*) AS n
         FROM trace_events WHERE ${where} AND kind='memory.completed'
         GROUP BY 1,2,3,4,5 ORDER BY n DESC`).map(r => ({
          ...r, operation: r.operation ?? 'unknown', outcome: r.outcome ?? 'unknown',
        }))
      // The routing classification may depend on whether a recommendation exists,
      // but the recommended/requested model values themselves are never emitted.
      const routing = all(
        `SELECT CASE
                  WHEN json_extract(payload_json,'$.attributes.reasonCode')='no-eligible-route' THEN 'no-eligible-route'
                  WHEN length(coalesce(json_extract(payload_json,'$.attributes.recommendedModel'),''))>0 THEN 'recommended'
                  ELSE 'unknown'
                END AS signal,
                json_extract(payload_json,'$.attributes.mode') AS mode,
                json_extract(payload_json,'$.attributes.reasonCode') AS reasonCode,
                count(*) AS n
         FROM trace_events WHERE ${where} AND kind='routing.decided'
         GROUP BY 1,2,3 ORDER BY n DESC`)
      const context = db.prepare(
        `SELECT count(*) AS selections,
                avg(CASE WHEN json_type(payload_json,'$.attributes.tokenCount')='integer'
                         THEN json_extract(payload_json,'$.attributes.tokenCount') END) AS meanTokens,
                count(CASE WHEN json_type(payload_json,'$.attributes.tokenCount')='integer' THEN 1 END) AS measured
         FROM trace_events WHERE ${where} AND kind='context.selected'`).get(profile, from, to)
      const model = all(
        `SELECT json_extract(payload_json,'$.attributes.outcome') AS outcome,
                json_extract(payload_json,'$.attributes.failureCode') AS failureCode,
                count(*) AS n
         FROM trace_events WHERE ${where} AND kind='model.completed'
         GROUP BY 1,2 ORDER BY n DESC`)
      const traceCoverage = all(
        `SELECT json_extract(payload_json,'$.attributes.state') AS state,
                json_extract(payload_json,'$.attributes.reasonCode') AS reasonCode,
                count(*) AS n
         FROM trace_events WHERE ${where} AND kind='trace.coverage'
         GROUP BY 1,2 ORDER BY n DESC`)
      // Token usage and cost come from the session-capture model spans, not
      // from trace events. Only scalar sums cross this boundary; model names,
      // session IDs and raw span data stay local.
      const usage = {
        tokens: { input: 0, output: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
        usageKnown: 0, inputKnown: 0, outputKnown: 0, totalKnown: 0, cacheReadKnown: 0, cacheWriteKnown: 0,
        costKnown: 0,
        costs: {},
      }
      const spans = db.prepare(`SELECT s.data FROM spans s WHERE s.kind='model'
        AND s.profile=? AND s.last_ms>=? AND s.last_ms<? AND ${canonical}`)
      for (const r of spans.iterate(profile, from, to)) {
        const d = JSON.parse(r.data)
        if (d.usage) {
          usage.usageKnown++
          for (const [field, name] of [['inputTokens', 'input'], ['outputTokens', 'output'],
            ['totalTokens', 'total'], ['cacheReadTokens', 'cacheRead'], ['cacheWriteTokens', 'cacheWrite']]) {
            if (Number.isFinite(d.usage[field])) {
              usage.tokens[name] += d.usage[field]
              usage[name + 'Known']++
            }
          }
        }
        if (d.cost) {
          usage.costKnown++
          const key = d.cost.currency + ' ' + d.cost.source
          usage.costs[key] = (usage.costs[key] ?? 0) + d.cost.amount
        }
      }
      return { from, to, coverage: window, memory, routing, context, model, traceCoverage, usage }
    }
    // External-agent execution projection shares the history spans table under a
    // dedicated kind; model/turn/tool/workflow aggregations never read it.
    function agentExecutionRows(options) {
      const allowedKeys = new Set(['view', 'runId', 'recommendationId', 'sessionId', 'limit'])
      if (!options || typeof options !== 'object' || Array.isArray(options) ||
          Object.keys(options).some(key => !allowedKeys.has(key))) throw Error('Invalid agent execution filter')
      const validFilter = value => typeof value === 'string' && value.length > 0 && value.length <= 180 &&
        !value.includes('..') && /^[\w.@:+-]+$/.test(value)
      const filters = ['runId', 'recommendationId', 'sessionId']
      if (!filters.some(key => options[key] != null) ||
          filters.some(key => options[key] != null && !validFilter(options[key])))
        throw Error('Invalid agent execution filter')
      const limit = options.limit === undefined ? 50 : options.limit
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid limit')
      const args = [profile]
      const where = ['s.profile=?', `s.kind='agent-execution'`]
      if (options.runId != null) { where.push('s.id=?'); args.push(options.runId) }
      if (options.recommendationId != null) {
        where.push(`json_extract(s.data,'$.recommendationId')=?`)
        args.push(options.recommendationId)
      }
      if (options.sessionId != null) {
        where.push(`json_extract(s.data,'$.sessionId')=?`)
        args.push(options.sessionId)
      }
      const page = db.prepare(`SELECT s.data FROM spans s WHERE ${where.join(' AND ')}
        ORDER BY s.last_ms DESC,s.pk DESC LIMIT ?`).all(...args, limit + 1)
      const more = page.length > limit
      if (more) page.pop()
      return { more, rows: page.map(row => {
        const d = JSON.parse(row.data)
        return { ...d, latencyMs: d.start != null && d.end != null && d.end >= d.start ? d.end - d.start : null }
      }) }
    }
    function query(options) {
      if (options.view === 'agent-execution') return agentExecutionRows(options)
      if (options.view === 'health') {
        const {provider,model,from,to} = options
        const rows = db.prepare(`SELECT s.data FROM spans s WHERE s.profile=? AND s.kind='model'
          AND s.last_ms BETWEEN ? AND ? AND ${canonical}
          AND coalesce(json_extract(s.data,'$.reported.provider'),json_extract(s.data,'$.requested.provider'))=?
          AND coalesce(json_extract(s.data,'$.reported.model'),json_extract(s.data,'$.requested.model'))=?
          AND json_extract(s.data,'$.status') IN ('completed','error')
          ORDER BY s.last_ms DESC,s.pk DESC LIMIT 1001`).all(profile,from,to,provider,model)
        const partial = rows.length > 1000
        const sample = rows.slice(0,1000).map(r=>JSON.parse(r.data))
        const times = sample.map(duration).filter(n=>n!=null).sort((a,b)=>a-b)
        const failed = sample.filter(d=>d.status==='error').length
        return { samples:sample.length, partial, failed,
          successRate:sample.length ? 1-failed/sample.length : null,
          latencySamples:times.length, p95LatencyMs:times[Math.ceil(times.length*.95)-1] ?? null }
      }
      if (options.view === 'usage') return usageSummary(options)
      if (options.view === 'traces') return traces(options)
      if (options.view === 'trace') return traceDetail(options)
      db.exec('BEGIN')
      try {
        if (options.view === 'execution') return workflowReport(db,profile,options.sid,canonical,run,execution)
        const data = options.view === 'overview' ? overview(options) : rows(options)
        if (options.view === 'timeline' && options.sid && !options.offset && !options.version && !options.model && execution.enabled)
          data.workflow = workflowReport(db,profile,options.sid,canonical,run,execution)
        return { ...data, coverage:coverage.get(profile) }
      } finally { db.exec('COMMIT') }
    }
    return { write, writeTrace, traceStale, prune, query, close:() => db.close() }
  } catch (error) { db?.close(); throw error }
}
