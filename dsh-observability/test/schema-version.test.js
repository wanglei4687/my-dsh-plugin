import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../database.js'
import { createWriter } from '../writer.js'

const cfg = databasePath => ({ databasePath, profile: 'test', retentionDays: 30, pricing: [],
  trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } })
function readVersion(path) {
  const db = new DatabaseSync(path)
  try { return db.prepare('PRAGMA user_version').get().user_version } finally { db.close() }
}
function readTables(path) {
  const db = new DatabaseSync(path)
  try { return db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND lower(substr(name,1,7))<>'sqlite_' ORDER BY name`).all().map(r => r.name) }
  finally { db.close() }
}
function countRows(path, table) {
  const db = new DatabaseSync(path)
  try { return db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n } finally { db.close() }
}
function readColumns(path, table) {
  const db = new DatabaseSync(path)
  try { return db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name) } finally { db.close() }
}
function readIndexes(path) {
  const db = new DatabaseSync(path)
  try { return db.prepare(
    `SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all().map(r => r.name) }
  finally { db.close() }
}
function readIndexColumns(path, index) {
  const db = new DatabaseSync(path)
  try { return db.prepare(`PRAGMA index_info(${index})`).all().map(c => c.name) } finally { db.close() }
}
// The exact column contract shared by the pre-trace (old) and current (new)
// history shape — used to prove the supported legacy fixture is byte-for-byte
// compatible and that a divergent column shape is refused.
const EXPECTED_COLUMNS = {
  sessions: ['profile', 'sid', 'version', 'first_ms', 'last_ms', 'parent', 'child', 'depth'],
  spans: ['pk', 'profile', 'sid', 'version', 'kind', 'id', 'turn', 'step', 'first_ms', 'last_ms', 'writer', 'data'],
  events: ['profile', 'sid', 'version', 'source', 'seq', 'span'],
  links: ['span', 'relation', 'evidence'],
}
// The ordered key-column contract of the six supported history indexes (null =
// the one expression position on spans_status). Written here independently of
// the fixture DDL so the old/new comparison is not circular.
const EXPECTED_INDEX_COLUMNS = {
  links_evidence: ['evidence', 'relation'],
  spans_session: ['profile', 'sid', 'version', 'turn', 'first_ms'],
  spans_time: ['profile', 'kind', 'last_ms'],
  spans_status: ['profile', null, 'last_ms'],
  events_span: ['span'],
  session_parent: ['profile', 'parent'],
}
async function dirFixture(t, label) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-schema-' + label + '-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return join(dir, 'test.sqlite3')
}
async function until(pred, timeout = 3000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (pred()) return; await new Promise(r => setTimeout(r, 10)) }
}
// Assert a rejected open writes nothing: the file stays byte-identical, no table
// appears, and no WAL/SHM sidecar is left behind.
async function assertRejectedUntouched(path, regex) {
  const beforeBytes = readFileSync(path)
  const beforeTables = readTables(path).sort()
  const beforeDir = (await readdir(join(path, '..'))).sort()
  assert.throws(() => openDatabase(cfg(path), 'run'), regex)
  assert.deepEqual(readFileSync(path), beforeBytes)                 // zero writes
  assert.deepEqual(readTables(path).sort(), beforeTables)           // no new objects
  assert.deepEqual((await readdir(join(path, '..'))).sort(), beforeDir) // no sidecars
}

// Build a database whose last committed changes live only in the -wal file: a
// child process opens it read-write, switches to WAL mode, applies `setup` (DDL,
// DML and the user_version marker) and exits via process.exit(0) WITHOUT closing
// the connection. SQLite's close-time checkpoint therefore never runs and the
// committed frames stay in the WAL; the main file on disk does not yet contain
// them. This reproduces a previous process that died without a clean close.
function createWalOnlyFixture(path, setup) {
  const script = `
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(process.argv[1])
    db.exec('PRAGMA journal_mode=WAL')
    db.exec(${JSON.stringify(setup)})
    process.exit(0)
  `
  execFileSync(process.execPath, ['-e', script, path], { stdio: 'pipe' })
}

// Assert a rejected open of a WAL-only fixture is side-effect-free on disk: the
// main file and -wal stay byte-identical and both sidecars remain present. The
// -shm WAL-index may be rebuilt by the read-only preflight, so only its presence
// — never its bytes — is asserted.
async function assertWalRejectedPreserved(path, regex) {
  assert.ok(existsSync(path + '-wal'), '-wal sidecar missing before rejection')
  assert.ok(existsSync(path + '-shm'), '-shm sidecar missing before rejection')
  const mainBefore = readFileSync(path)
  const walBefore = readFileSync(path + '-wal')
  assert.throws(() => openDatabase(cfg(path), 'run'), regex)
  assert.ok(existsSync(path + '-wal'), '-wal sidecar was deleted')
  assert.ok(existsSync(path + '-shm'), '-shm sidecar was deleted')
  assert.deepEqual(readFileSync(path), mainBefore)          // main DB byte-identical
  assert.deepEqual(readFileSync(path + '-wal'), walBefore)  // WAL byte-identical
}

// A valid v3 database stripped of its trace tables and reset to user_version=0
// reproduces the pre-trace legacy shape: history tables only, no trace tables.
function stripToLegacyV0(path) {
  const db = openDatabase(cfg(path), 'run')
  db.close()
  const raw = new DatabaseSync(path)
  raw.exec('DROP TABLE trace_spans; DROP TABLE trace_events; DROP TABLE traces; PRAGMA user_version=0')
  raw.close()
}

// Hand-built pre-trace shape: the exact history tables + six indexes as they
// shipped before the workflow-trace feature, with a retained history row. This
// is the "old" half of the old/new compatibility fixture for column validation.
function createLegacyV0Shape(path) {
  const legacy = new DatabaseSync(path)
  legacy.exec(`
    CREATE TABLE sessions(profile TEXT NOT NULL, sid TEXT NOT NULL, version INTEGER NOT NULL,
      first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,parent TEXT,child INTEGER,depth INTEGER,
      PRIMARY KEY(profile,sid,version));
    CREATE TABLE spans(pk INTEGER PRIMARY KEY,profile TEXT NOT NULL,sid TEXT NOT NULL,version INTEGER NOT NULL,
      kind TEXT NOT NULL,id TEXT NOT NULL,turn INTEGER,step INTEGER,
      first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,writer TEXT NOT NULL,data TEXT NOT NULL,
      UNIQUE(profile,sid,version,kind,id),
      FOREIGN KEY(profile,sid,version) REFERENCES sessions ON DELETE CASCADE);
    CREATE TABLE events(profile TEXT NOT NULL,sid TEXT NOT NULL,version INTEGER NOT NULL,source TEXT NOT NULL,
      seq TEXT NOT NULL,span INTEGER NOT NULL REFERENCES spans ON DELETE CASCADE,
      PRIMARY KEY(profile,sid,version,source,seq));
    CREATE TABLE links(span INTEGER NOT NULL REFERENCES spans ON DELETE CASCADE,
      relation TEXT NOT NULL,evidence TEXT NOT NULL, PRIMARY KEY(span,relation));
    CREATE INDEX links_evidence ON links(evidence,relation);
    CREATE INDEX spans_session ON spans(profile,sid,version,turn,first_ms);
    CREATE INDEX spans_time ON spans(profile,kind,last_ms);
    CREATE INDEX spans_status ON spans(profile,json_extract(data,'$.status'),last_ms);
    CREATE INDEX events_span ON events(span);
    CREATE INDEX session_parent ON sessions(profile,parent);
    INSERT INTO sessions VALUES('test','s0',1,100,200,NULL,0,0);
    INSERT INTO spans(profile,sid,version,kind,id,turn,step,first_ms,last_ms,writer,data)
      VALUES('test','s0',1,'turn','t0',1,NULL,100,200,'run','{"start":100,"end":200,"status":"completed"}');
    PRAGMA user_version=0;
  `)
  legacy.close()
}

test('fresh empty database initializes to v3 with all tables', async t => {
  const path = await dirFixture(t, 'fresh')
  const db = openDatabase(cfg(path), 'run')
  assert.deepEqual(readTables(path).sort(),
    ['events', 'links', 'sessions', 'spans', 'trace_events', 'trace_spans', 'traces'])
  assert.equal(readVersion(path), 3)
  db.close()
})

test('legacy history-only v0 migrates forward and retains rows', async t => {
  const path = await dirFixture(t, 'legacy-v0')
  stripToLegacyV0(path)
  assert.deepEqual(readTables(path).sort(), ['events', 'links', 'sessions', 'spans'])
  assert.equal(readVersion(path), 0)
  const db = openDatabase(cfg(path), 'run')
  assert.equal(readVersion(path), 3)
  assert.ok(readTables(path).includes('trace_events'))
  db.write([{ schemaVersion: 1, sid: 's1', version: 1, source: 'a', seq: '1', time: 1,
    kind: 'turn', id: 't1', patch: { start: 1, end: 5, status: 'completed' } }])
  assert.equal(db.query({ view: 'overview', from: 0, to: Date.now() + 86400000, offset: 0 }).turns.completed, 1)
  db.close()
})

// Legacy v1 trace schema (no profile column), exactly as it shipped before the
// profile migration. Reopening must migrate and quarantine rows under ~legacy.
const V1_TRACE_DDL = `
  CREATE TABLE trace_events (event_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
    source TEXT NOT NULL, kind TEXT NOT NULL, schema_version INTEGER NOT NULL,
    occurred_ms INTEGER NOT NULL, received_ms INTEGER NOT NULL, payload_json TEXT NOT NULL);
  CREATE TABLE traces (trace_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, root_span_id TEXT,
    root_kind TEXT NOT NULL DEFAULT 'turn', started_ms INTEGER, ended_ms INTEGER,
    status TEXT NOT NULL, coverage_json TEXT NOT NULL DEFAULT '{}', updated_ms INTEGER NOT NULL);
  CREATE TABLE trace_spans (trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
    span_id TEXT NOT NULL, parent_span_id TEXT, task_id TEXT, agent_id TEXT, kind TEXT NOT NULL,
    routine TEXT, attempt INTEGER, status TEXT NOT NULL, started_ms INTEGER, ended_ms INTEGER,
    attributes_json TEXT NOT NULL DEFAULT '{}', PRIMARY KEY(trace_id, span_id));`
// v2/v3 trace schema (profile-scoped), exactly as the early dev build shipped.
const V2_TRACE_DDL = `
  CREATE TABLE trace_events (profile TEXT NOT NULL, event_id TEXT NOT NULL, trace_id TEXT NOT NULL,
    span_id TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, schema_version INTEGER NOT NULL,
    occurred_ms INTEGER NOT NULL, received_ms INTEGER NOT NULL, payload_json TEXT NOT NULL,
    PRIMARY KEY(profile, event_id));
  CREATE TABLE traces (profile TEXT NOT NULL, trace_id TEXT NOT NULL, session_id TEXT NOT NULL,
    root_span_id TEXT, root_kind TEXT NOT NULL DEFAULT 'turn', started_ms INTEGER, ended_ms INTEGER,
    status TEXT NOT NULL, coverage_json TEXT NOT NULL DEFAULT '{}', updated_ms INTEGER NOT NULL,
    PRIMARY KEY(profile, trace_id));
  CREATE TABLE trace_spans (profile TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
    parent_span_id TEXT, task_id TEXT, agent_id TEXT, kind TEXT NOT NULL, routine TEXT, attempt INTEGER,
    status TEXT NOT NULL, started_ms INTEGER, ended_ms INTEGER, attributes_json TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY(profile, trace_id, span_id),
    FOREIGN KEY(profile, trace_id) REFERENCES traces(profile, trace_id) ON DELETE CASCADE);`

function createLegacyV1(path) {
  const legacy = new DatabaseSync(path)
  legacy.exec(`
    ${V1_TRACE_DDL}
    INSERT INTO traces VALUES('${'a'.repeat(32)}','legacy-session',NULL,'turn',100,200,'completed','{}',200);
    PRAGMA user_version=1;
  `)
  legacy.close()
}

test('legacy v1 trace schema migrates to v3 and quarantines rows', async t => {
  const path = await dirFixture(t, 'v1')
  createLegacyV1(path)
  const db = openDatabase(cfg(path), 'run')
  assert.equal(readVersion(path), 3)
  assert.equal(new DatabaseSync(path).prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('~legacy').n, 1)
  db.close()
})

// Early dev build migrated legacy rows under '__legacy__' and set user_version=2.
function createDevV2(path) {
  const legacy = new DatabaseSync(path)
  legacy.exec(`
    ${V2_TRACE_DDL}
    INSERT INTO traces VALUES('__legacy__','${'c'.repeat(32)}','legacy-session',NULL,'turn',100,200,'completed','{}',200);
    PRAGMA user_version=2;
  `)
  legacy.close()
}

test('dev v2 __legacy__ schema relabels to ~legacy and migrates to v3', async t => {
  const path = await dirFixture(t, 'v2')
  createDevV2(path)
  const db = openDatabase(cfg(path), 'run')
  assert.equal(readVersion(path), 3)
  assert.equal(new DatabaseSync(path).prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('~legacy').n, 1)
  assert.equal(new DatabaseSync(path).prepare('SELECT count(*) AS n FROM traces WHERE profile=?').get('__legacy__').n, 0)
  db.close()
})

test('current v3 reopen retains read/write and accounting parity', async t => {
  const path = await dirFixture(t, 'reopen')
  const pricing = [{ provider: 'mock', model: 'fixture', currency: 'USD', since: 0, input: 1, output: 2,
    cacheRead: 0.5, cacheWrite: 1 }]
  const base = { databasePath: path, profile: 'test', retentionDays: 30, pricing }
  let db = openDatabase(base, 'run')
  db.write([{ schemaVersion: 1, sid: 's1', version: 1, source: 'a', seq: '1', time: 1000, kind: 'model', id: 'm1',
    patch: { start: 1000, end: 1100, status: 'completed', requested: { provider: 'mock', model: 'fixture' },
      usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, totalTokens: 14 } } }])
  db.close()
  db = openDatabase(base, 'run')
  const ov = db.query({ view: 'overview', from: 0, to: Date.now() + 86400000, offset: 0 })
  assert.equal(ov.attempts, 1)
  assert.equal(ov.tokens.total, 14)
  assert.equal(ov.usageKnown, 1)
  assert.equal(ov.costs['USD estimate'], 0.0000195)
  db.close()
})

test('future user_version is refused repeatedly without touching the database', async t => {
  const path = await dirFixture(t, 'future')
  const db = openDatabase(cfg(path), 'run')
  db.write([{ schemaVersion: 1, sid: 's1', version: 1, source: 'a', seq: '1', time: 1,
    kind: 'turn', id: 't1', patch: { start: 1, end: 5, status: 'completed' } }])
  db.close()
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA user_version=99')
  raw.close()
  const tables = readTables(path).sort()
  const rows = countRows(path, 'spans')
  const before = readFileSync(path)
  const beforeDir = (await readdir(join(path, '..'))).sort()

  for (let i = 0; i < 2; i++) {
    assert.throws(() => openDatabase(cfg(path), 'run'), /schema version 99/)
  }
  assert.equal(readVersion(path), 99)                       // version preserved
  assert.deepEqual(readTables(path).sort(), tables)         // no new tables
  assert.equal(countRows(path, 'spans'), rows)              // rows preserved
  assert.deepEqual(readFileSync(path), before)              // byte-identical file
  assert.deepEqual((await readdir(join(path, '..'))).sort(), beforeDir) // no new WAL sidecars
})

test('future user_version with a committed WAL preserves main DB and -wal bytes', async t => {
  // A real v3 history shape with one retained row, then the version marker bumped
  // to a future value — all committed in the WAL only (child exits without a
  // clean close). Rejection must not checkpoint, so the main file and -wal stay
  // byte-identical and the sidecars remain.
  const path = await dirFixture(t, 'wal-future')
  createWalOnlyFixture(path, `
    CREATE TABLE sessions(profile TEXT NOT NULL, sid TEXT NOT NULL, version INTEGER NOT NULL,
      first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,parent TEXT,child INTEGER,depth INTEGER,
      PRIMARY KEY(profile,sid,version));
    INSERT INTO sessions VALUES('test','s0',1,100,200,NULL,0,0);
    PRAGMA user_version=99;
  `)
  await assertWalRejectedPreserved(path, /schema version 99/)
})

test('malformed history shape with a committed WAL preserves main DB and -wal bytes', async t => {
  // A divergent history table shape with one retained row, committed in the WAL
  // only. Rejection fires during the shape check (not the version check) and must
  // still be side-effect-free on disk.
  const path = await dirFixture(t, 'wal-malformed')
  createWalOnlyFixture(path, `CREATE TABLE sessions(x TEXT); INSERT INTO sessions VALUES('hi')`)
  await assertWalRejectedPreserved(path, /history table 'sessions' has an unexpected column shape/)
})

test('negative user_version is refused before any write', async t => {
  const path = await dirFixture(t, 'negative')
  const db = openDatabase(cfg(path), 'run')
  db.close()
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA user_version=-1')
  raw.close()
  const before = readFileSync(path)
  assert.throws(() => openDatabase(cfg(path), 'run'), /schema version -1/)
  assert.equal(readVersion(path), -1)
  assert.deepEqual(readFileSync(path), before)
})

test('nonempty foreign user_version=0 is refused without partial writes', async t => {
  const path = await dirFixture(t, 'foreign-v0')
  const raw = new DatabaseSync(path)
  raw.exec(`CREATE TABLE other(x TEXT); INSERT INTO other VALUES('hi'); PRAGMA user_version=0`)
  raw.close()
  assert.throws(() => openDatabase(cfg(path), 'run'), /unrecognized nonempty user_version=0/)
  assert.deepEqual(readTables(path), ['other'])             // nothing laid on top
  assert.equal(readVersion(path), 0)
})

test('v0 with trace tables present is ambiguous and refused', async t => {
  const path = await dirFixture(t, 'ambig-v0')
  const db = openDatabase(cfg(path), 'run')
  db.close()
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA user_version=0')
  raw.close()
  assert.throws(() => openDatabase(cfg(path), 'run'), /unrecognized nonempty user_version=0/)
  assert.equal(readVersion(path), 0)
})

test('v3 missing trace tables is refused before any history table is created', async t => {
  const path = await dirFixture(t, 'broken-v3')
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA user_version=3')
  raw.close()
  assert.throws(() => openDatabase(cfg(path), 'run'), /required trace table 'trace_events' is missing/)
  assert.deepEqual(readTables(path), [])                    // no partial history tables
  assert.equal(readVersion(path), 3)
})

test('a file that is not SQLite is refused', async t => {
  const path = await dirFixture(t, 'garbage')
  await writeFile(path, 'this is not a sqlite database')
  assert.throws(() => openDatabase(cfg(path), 'run'))
})

test('rejected startup leaves no active writer, worker or timer', async t => {
  const path = await dirFixture(t, 'writer')
  const db = openDatabase(cfg(path), 'run')
  db.close()
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA user_version=99')
  raw.close()
  const before = readFileSync(path)

  const writer = createWriter(cfg(path))
  t.after(async () => { await writer.close() })
  await until(() => writer.stats.error)
  assert.equal(writer.stats.error, 'storage-unavailable')   // sanitized, no raw version/path
  assert.equal(writer.status().ready, false)
  assert.equal(writer.push({}), false)                      // writer is dead, drops work
  assert.ok(writer.stats.dropped >= 1)
  await assert.rejects(() => writer.query({ view: 'overview', from: 0, to: Date.now() + 86400000, offset: 0 }),
    /storage-unavailable/)
  assert.equal(readVersion(path), 99)                       // database untouched
  assert.deepEqual(readFileSync(path), before)
  await writer.close()                                      // resolves without hanging
})

test('legacy v0 with exact pre-trace columns and six indexes is accepted and migrated', async t => {
  const path = await dirFixture(t, 'legacy-exact')
  createLegacyV0Shape(path)
  assert.equal(readVersion(path), 0)
  for (const [table, cols] of Object.entries(EXPECTED_COLUMNS)) assert.deepEqual(readColumns(path, table), cols)
  assert.deepEqual(readIndexes(path).sort(),
    ['events_span', 'links_evidence', 'session_parent', 'spans_session', 'spans_status', 'spans_time'].sort())
  const db = openDatabase(cfg(path), 'run')
  assert.equal(readVersion(path), 3)
  assert.ok(readTables(path).includes('trace_events'))
  assert.equal(countRows(path, 'sessions'), 1)              // legacy row retained
  db.close()
})

test('v0 history table with a divergent column shape is refused before any write', async t => {
  const path = await dirFixture(t, 'bad-cols')
  const raw = new DatabaseSync(path)
  raw.exec('CREATE TABLE sessions(x TEXT); PRAGMA user_version=0')
  raw.close()
  const before = readFileSync(path)
  assert.throws(() => openDatabase(cfg(path), 'run'), /history table 'sessions' has an unexpected column shape/)
  assert.deepEqual(readTables(path), ['sessions'])          // no spans/events/links layered on
  assert.equal(readVersion(path), 0)
  assert.deepEqual(readFileSync(path), before)              // byte-identical: zero writes
})

test('v0 foreign view, trigger or unknown index is refused alongside a valid legacy shape', async t => {
  for (const [label, ddl] of [
    ['view', 'CREATE VIEW foreign_v AS SELECT sid FROM sessions'],
    ['trigger', 'CREATE TRIGGER trg AFTER INSERT ON sessions BEGIN SELECT 1; END'],
    ['index', 'CREATE INDEX foreign_idx ON sessions(sid)'],
  ]) {
    const path = await dirFixture(t, 'foreign-' + label)
    createLegacyV0Shape(path)
    const raw = new DatabaseSync(path)
    raw.exec(ddl)
    raw.close()
    assert.throws(() => openDatabase(cfg(path), 'run'), /unrecognized nonempty user_version=0/, label)
    assert.equal(readVersion(path), 0, label)
  }
})

test('pushTrace before denied startup clears the trace flush timer on close', async t => {
  const path = await dirFixture(t, 'trace-timer')
  const db = openDatabase(cfg(path), 'run')
  db.close()
  const raw = new DatabaseSync(path)
  raw.exec('PRAGMA user_version=99')
  raw.close()
  const base = cfg(path)
  const config = { ...base, trace: { ...base.trace, flushIntervalMs: 60000 } }
  const baseline = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length
  const writer = createWriter(config)
  t.after(async () => { await writer.close() })
  // Same synchronous tick as creation: the worker's fatal response cannot have
  // arrived yet, so this schedules a 60s flush timer exactly as the independent
  // repro did. The fatal handler and close() must both clear it.
  assert.equal(writer.pushTrace({ schemaVersion: 1, eventId: 'e'.repeat(32), traceId: 't'.repeat(32),
    spanId: 'sp_' + '0'.repeat(24), sessionId: 's', source: 'x', kind: 'span.started', occurredMs: 1 }), true)
  await until(() => writer.stats.error)
  assert.equal(writer.status().ready, false)
  await writer.close()
  await new Promise(resolve => setImmediate(resolve))
  const after = process.getActiveResourcesInfo().filter(r => r === 'Timeout').length
  assert.ok(after <= baseline, `trace flush timer leaked: ${baseline} -> ${after}`)
})

test('non-SQLite open is nonfatal: writer stays alive, then recovers once the file is valid', async t => {
  const path = await dirFixture(t, 'garbage-recover')
  await writeFile(path, 'this is not a sqlite database')
  const writer = createWriter(cfg(path))
  t.after(async () => { await writer.close() })
  await until(() => writer.stats.error)
  assert.equal(writer.stats.error, 'storage-unavailable')   // sanitized, no raw message
  assert.equal(writer.status().ready, false)
  // Unlike a schema rejection (which fails closed), a storage error is nonfatal:
  // the writer is not permanently latched and keeps accepting for a retry.
  assert.equal(writer.push({}), true)
  await until(() => writer.stats.dropped >= 1)
  assert.ok(writer.stats.dropped >= 1)
  // Prove actual recovery, not just continued acceptance: replace the garbage
  // with an absent path so the next open creates a fresh database, write a real
  // row and read it back through the writer.
  await rm(path)
  assert.equal(writer.push({ schemaVersion: 1, sid: 's1', version: 1, source: 'a', seq: '1', time: 1,
    kind: 'turn', id: 't1', patch: { start: 1, end: 5, status: 'completed' } }), true)
  await until(() => writer.status().ready)
  assert.equal(writer.status().ready, true)
  const overview = await writer.query({ view: 'overview', from: 0, to: Date.now() + 86400000, offset: 0 })
  assert.equal(overview.turns.completed, 1)                 // the row really landed
  await writer.close()
})

test('old (legacy) and new (fresh) history columns and indexes share one contract', async t => {
  // The "old" half is the hand-built pre-trace fixture; the "new" half is the
  // opener's own current v3 shape. Both are read straight off disk, so this
  // asserts the current shape independently instead of trusting the hand-built
  // fixture as the sole source of truth.
  const oldPath = await dirFixture(t, 'shape-old')
  createLegacyV0Shape(oldPath)
  const newPath = await dirFixture(t, 'shape-new')
  const fresh = openDatabase(cfg(newPath), 'run')
  fresh.close()
  const oldCols = Object.fromEntries(Object.keys(EXPECTED_COLUMNS).map(t => [t, readColumns(oldPath, t)]))
  const newCols = Object.fromEntries(Object.keys(EXPECTED_COLUMNS).map(t => [t, readColumns(newPath, t)]))
  const oldIdx = Object.fromEntries(Object.keys(EXPECTED_INDEX_COLUMNS).map(i => [i, readIndexColumns(oldPath, i)]))
  const newIdx = Object.fromEntries(Object.keys(EXPECTED_INDEX_COLUMNS).map(i => [i, readIndexColumns(newPath, i)]))
  assert.deepEqual(newCols, EXPECTED_COLUMNS)        // current fresh columns match contract
  assert.deepEqual(newIdx, EXPECTED_INDEX_COLUMNS)   // current fresh indexes match contract
  assert.deepEqual(oldCols, newCols)                 // legacy == current, column for column
  assert.deepEqual(oldIdx, newIdx)                   // legacy == current, key column for key column
  assert.deepEqual(oldCols, EXPECTED_COLUMNS)
  assert.deepEqual(oldIdx, EXPECTED_INDEX_COLUMNS)
})

test('v1 and v2 with a malformed history table are refused before any write', async t => {
  for (const [label, ddl, version] of [['v1', V1_TRACE_DDL, 1], ['v2', V2_TRACE_DDL, 2]]) {
    const path = await dirFixture(t, 'bad-history-' + label)
    const raw = new DatabaseSync(path)
    raw.exec(`${ddl} CREATE TABLE sessions(x TEXT); PRAGMA user_version=${version}`)
    raw.close()
    await assertRejectedUntouched(path, /history table 'sessions' has an unexpected column shape/)
    assert.equal(readVersion(path), version)
  }
})

test('v0 history table with reordered (same-set) columns is refused', async t => {
  const path = await dirFixture(t, 'reordered')
  const raw = new DatabaseSync(path)
  raw.exec(`CREATE TABLE sessions(sid TEXT NOT NULL, profile TEXT NOT NULL, version INTEGER NOT NULL,
    first_ms INTEGER NOT NULL, last_ms INTEGER NOT NULL, parent TEXT, child INTEGER, depth INTEGER,
    PRIMARY KEY(profile,sid,version)); PRAGMA user_version=0`)
  raw.close()
  await assertRejectedUntouched(path, /history table 'sessions' has an unexpected column shape/)
})

const SESSIONS_COLUMNS = `profile TEXT NOT NULL, sid TEXT NOT NULL, version INTEGER NOT NULL,
  first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,parent TEXT,child INTEGER,depth INTEGER`
const SPANS_COLUMNS = `pk INTEGER PRIMARY KEY,profile TEXT NOT NULL,
  sid TEXT NOT NULL,version INTEGER NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,turn INTEGER,
  step INTEGER,first_ms INTEGER NOT NULL,last_ms INTEGER NOT NULL,writer TEXT NOT NULL,data TEXT NOT NULL`

test('partial legacy v0 with a valid session key keeps its rows on migration', async t => {
  const path = await dirFixture(t, 'partial-legacy')
  const raw = new DatabaseSync(path)
  raw.exec(`CREATE TABLE sessions(${SESSIONS_COLUMNS}, PRIMARY KEY(profile,sid,version));
    INSERT INTO sessions VALUES('test','s0',1,100,200,NULL,0,0)`)
  raw.close()

  openDatabase(cfg(path), 'run').close()
  assert.equal(readVersion(path), 3)
  assert.equal(countRows(path, 'sessions'), 1)
})

test('same-column history tables without required keys are refused before writes', async t => {
  const malformedSession = `CREATE TABLE sessions(${SESSIONS_COLUMNS});
    INSERT INTO sessions VALUES('test','s0',1,100,200,NULL,0,0)`
  const missingSpanUnique = `CREATE TABLE spans(${SPANS_COLUMNS})`
  for (const [table, ddl, error] of [
    ['sessions', malformedSession, /history table 'sessions' has an unexpected primary key/],
    ['spans', missingSpanUnique, /history table 'spans' has an unexpected unique key/],
  ]) {
    const path = await dirFixture(t, `missing-key-${table}`)
    const raw = new DatabaseSync(path)
    raw.exec(ddl)
    raw.close()
    await assertRejectedUntouched(path, error)
    assert.equal(readVersion(path), 0)
  }

  const walPath = await dirFixture(t, 'missing-key-wal')
  createWalOnlyFixture(walPath, malformedSession)
  await assertWalRejectedPreserved(walPath, /history table 'sessions' has an unexpected primary key/)
})

test('keys that can merge case-distinct identities are refused before writes', async t => {
  const insensitiveSpanKey = 'UNIQUE(profile,sid,version,kind,id COLLATE NOCASE)'
  const insensitiveTraceKey = V2_TRACE_DDL.replace('PRIMARY KEY(profile, trace_id)',
    'PRIMARY KEY(profile, trace_id COLLATE NOCASE)')
  for (const [label, ddl, error] of [
    ['session', `CREATE TABLE sessions(${SESSIONS_COLUMNS}, PRIMARY KEY(profile,sid COLLATE NOCASE,version))`,
      /history table 'sessions' has an unexpected primary key/],
    ['span', `CREATE TABLE spans(${SPANS_COLUMNS}, ${insensitiveSpanKey})`,
      /history table 'spans' has an unexpected unique key/],
    ['extra-span', `CREATE TABLE spans(${SPANS_COLUMNS}, UNIQUE(profile,sid,version,kind,id), ${insensitiveSpanKey})`,
      /history table 'spans' has an unexpected unique key/],
    ['trace', `${insensitiveTraceKey} PRAGMA user_version=2`,
      /trace table 'traces' has an unexpected primary key/],
  ]) {
    const path = await dirFixture(t, `key-collation-${label}`)
    const raw = new DatabaseSync(path)
    raw.exec(ddl)
    raw.close()
    await assertRejectedUntouched(path, error)
  }
})

test('same-column v2 trace table without its profile-scoped key is refused', async t => {
  const path = await dirFixture(t, 'missing-trace-key')
  const raw = new DatabaseSync(path)
  raw.exec(`${V2_TRACE_DDL.replace(',\n    PRIMARY KEY(profile, event_id)', '')} PRAGMA user_version=2`)
  raw.close()
  await assertRejectedUntouched(path, /trace table 'trace_events' has an unexpected primary key/)
  assert.equal(readVersion(path), 2)
})

test('a user table with a name resembling the SQLite reserved prefix is refused', async t => {
  const path = await dirFixture(t, 'foreign-sqlite-prefix')
  const raw = new DatabaseSync(path)
  raw.exec(`CREATE TABLE sqliteaudit(data TEXT); INSERT INTO sqliteaudit VALUES('fixture')`)
  raw.close()
  await assertRejectedUntouched(path, /unrecognized nonempty user_version=0 schema/)
  assert.equal(readVersion(path), 0)
})

test('trace tables with the wrong version contract are refused before any write', async t => {
  // A v1 marker with the profile-scoped (v2) shape, and a v2 marker with the
  // pre-profile (v1) shape: the migration would either skip or select the wrong
  // columns, so both must be rejected.
  for (const [label, ddl, version] of [['v1-profile', V2_TRACE_DDL, 1], ['v2-preprofile', V1_TRACE_DDL, 2]]) {
    const path = await dirFixture(t, 'bad-trace-' + label)
    const raw = new DatabaseSync(path)
    raw.exec(`${ddl} PRAGMA user_version=${version}`)
    raw.close()
    await assertRejectedUntouched(path, /trace table 'trace_events' has an unexpected column shape for a v/)
    assert.equal(readVersion(path), version)
  }
})

test('v2 trace table missing a required column is refused before any write', async t => {
  const path = await dirFixture(t, 'bad-trace-col')
  const raw = new DatabaseSync(path)
  raw.exec(`
    CREATE TABLE trace_events (profile TEXT NOT NULL, event_id TEXT NOT NULL, trace_id TEXT NOT NULL,
      span_id TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, schema_version INTEGER NOT NULL,
      occurred_ms INTEGER NOT NULL, received_ms INTEGER NOT NULL, payload_json TEXT NOT NULL,
      PRIMARY KEY(profile, event_id));
    CREATE TABLE traces (profile TEXT NOT NULL, trace_id TEXT NOT NULL, session_id TEXT NOT NULL,
      root_span_id TEXT, root_kind TEXT NOT NULL DEFAULT 'turn', started_ms INTEGER, ended_ms INTEGER,
      status TEXT NOT NULL, coverage_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY(profile, trace_id));
    CREATE TABLE trace_spans (profile TEXT NOT NULL, trace_id TEXT NOT NULL, span_id TEXT NOT NULL,
      parent_span_id TEXT, task_id TEXT, agent_id TEXT, kind TEXT NOT NULL, routine TEXT, attempt INTEGER,
      status TEXT NOT NULL, started_ms INTEGER, ended_ms INTEGER, attributes_json TEXT NOT NULL DEFAULT '{}',
      PRIMARY KEY(profile, trace_id, span_id));
    PRAGMA user_version=2`)
  raw.close()
  await assertRejectedUntouched(path, /trace table 'traces' has an unexpected column shape for a v2 schema/)
  assert.equal(readVersion(path), 2)
})

test('a known-name index with the wrong definition is refused before any write', async t => {
  // Wrong key columns (links_evidence loses a column) and wrong attached table
  // (events_span rebuilt on links) — the guard checks the definition, not just
  // the name.
  for (const [label, before, recreate, regex] of [
    ['columns', 'DROP INDEX links_evidence', 'CREATE INDEX links_evidence ON links(evidence)',
      /index 'links_evidence' has an unexpected definition/],
    ['table', 'DROP INDEX events_span', 'CREATE INDEX events_span ON links(span)',
      /index 'events_span' has an unexpected definition/],
  ]) {
    const path = await dirFixture(t, 'bad-index-' + label)
    createLegacyV0Shape(path)
    const raw = new DatabaseSync(path)
    raw.exec(`${before}; ${recreate}`)
    raw.close()
    await assertRejectedUntouched(path, regex)
    assert.equal(readVersion(path), 0)
  }
})

test('a sampled foreign object per version is refused (table@v1, view@v2, trigger@v3, index@v3)', async t => {
  // Not an exhaustive object×version matrix: one representative object type per
  // version proves the classifier rejects every foreign object class, while the
  // guard itself rejects any unrecognized object at any v1..v3 marker.
  for (const [label, ddl, version, extra, regex] of [
    ['v1-table', V1_TRACE_DDL, 1, 'CREATE TABLE other(x TEXT)',
      /unrecognized table 'other' in a v1 schema/],
    ['v2-view', V2_TRACE_DDL, 2, 'CREATE VIEW foreign_v AS SELECT 1',
      /unrecognized view 'foreign_v' in a v2 schema/],
    ['v3-trigger', V2_TRACE_DDL, 3, 'CREATE TRIGGER trg AFTER INSERT ON traces BEGIN SELECT 1; END',
      /unrecognized trigger 'trg' in a v3 schema/],
    ['v3-index', V2_TRACE_DDL, 3, 'CREATE INDEX foreign_idx ON traces(trace_id)',
      /unrecognized index 'foreign_idx' in a v3 schema/],
  ]) {
    const path = await dirFixture(t, 'foreign-' + label)
    const raw = new DatabaseSync(path)
    raw.exec(`${ddl} PRAGMA user_version=${version}`)
    raw.exec(extra)
    raw.close()
    await assertRejectedUntouched(path, regex)
    assert.equal(readVersion(path), version)
  }
})
