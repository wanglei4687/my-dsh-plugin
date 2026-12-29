import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { load } from 'sqlite-vec'

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
function tokens(text) {
  const words = Array.from(segmenter.segment(text.normalize('NFKC').toLowerCase()))
    .filter(part => part.isWordLike).map(part => part.segment)
  // Encode punctuation-bearing identifiers as single unicode61 tokens as well.
  for (const [id] of text.toLowerCase().matchAll(/[a-z0-9]+(?:[._/-][a-z0-9]+)+/g)) {
    words.push('techid' + Buffer.from(id).toString('hex'))
  }
  return words
}

export const LEGACY_MEMORY_OWNER = 'legacy'

const active = 'archived_at IS NULL AND (expires_at IS NULL OR expires_at > ?)'
const fields = `CAST(m.id AS TEXT) AS id, CASE WHEN project_key IS NULL THEN 'global' ELSE 'project' END AS scope,
  content, tags, created_at AS createdAt, updated_at AS updatedAt, source_type AS sourceType,
  source_message_id AS sourceMessageId, CAST(supersedes_id AS TEXT) AS supersedesId,
  kind, record_key AS recordKey, record_value AS recordValue, pinned,
  confidence, importance, sensitivity`
const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
// Current effective applicability, reused from the exact-fact predicate: undated
// rows (no intervals) remain applicable; dated rows need some half-open interval
// covering the current instant (from <= now AND (to IS NULL OR now < to)).
// Evaluated as a 0/1 boolean so the caller can filter winners after precedence.
const currentlyApplicable = `(NOT EXISTS (SELECT 1 FROM dsh_memory_intervals i WHERE i.memory_id=m.id)
  OR EXISTS (SELECT 1 FROM dsh_memory_intervals i WHERE i.memory_id=m.id
    AND i.from_ts<=? AND (i.to_ts IS NULL OR i.to_ts>?)))`

function truncateContent(s, max = 80) {
  const chars = [...String(s ?? '')]
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('') + '…'
}

function knowledgeStoreError(code, message) {
  return Object.assign(new Error(message), { code })
}

const visible = '(project_key IS NULL OR project_key=?)'

// Reusable search engine: the main write connection and a worker's read-only
// connection both call this factory, so both run the exact same SQL, ordering
// and hybrid merge. `now` is captured fresh for every search() call.
export function createSearch(db, defaultOwner = LEGACY_MEMORY_OWNER) {
  return function search({ query, scope, key, mode, limit, minScore, strictHybrid = false, vector, archived, asOf = null, kind = null, entity = null,
    ownerKey = defaultOwner, taskId, sessionId }) {
    const scopeSql = scope === 'global' ? 'project_key IS NULL' : scope === 'project' ? 'project_key=?' : visible
    const now = new Date().toISOString()
    const args = []
    if (scope !== 'global') args.push(key)
    const ownerSql = ownerKey === undefined ? '' : ' AND owner_key=?'
    if (ownerKey !== undefined) args.push(ownerKey)
    const taskSql = taskId === undefined ? '' : taskId === null ? ' AND task_id IS NULL' : ' AND task_id=?'
    if (taskId != null) args.push(taskId)
    const sessionSql = sessionId == null ? '' : ' AND session_id=?'
    if (sessionId != null) args.push(sessionId)
    let visSql
    if (asOf) {
      // Historical: ignore the archive flag (superseded/manually-archived rows
      // still answer) but NEVER resurrect data expired at the actual instant,
      // and require an effective interval covering asOf. Undated rows are not
      // historical.
      visSql = '(expires_at IS NULL OR expires_at > ?) AND EXISTS (SELECT 1 FROM dsh_memory_intervals i WHERE i.memory_id=m.id AND i.from_ts<=? AND (i.to_ts IS NULL OR i.to_ts>?))'
      args.push(now, asOf, asOf)
    } else if (archived) {
      visSql = 'NOT (' + active + ')'
      args.push(now)
    } else {
      visSql = '(' + active + ')'
      args.push(now)
    }
    // Probe the composite index with a bare sibling lineage. A NULL-lineage
    // sibling can only match by its own ID, so check that root separately.
    const excludeConflict = (archived || asOf) ? '' : ` AND NOT EXISTS (
      SELECT 1 FROM dsh_memories x
      WHERE x.project_key IS m.project_key AND x.owner_key=m.owner_key AND x.task_id IS m.task_id
        AND x.lineage_id=coalesce(m.lineage_id, m.id)
        AND x.id!=m.id AND x.archived_at IS NULL AND (x.expires_at IS NULL OR x.expires_at>?)
      UNION ALL
      SELECT 1 FROM dsh_memories root
      WHERE m.lineage_id!=m.id AND root.id=m.lineage_id AND root.lineage_id IS NULL
        AND root.project_key IS m.project_key AND root.owner_key=m.owner_key AND root.task_id IS m.task_id AND root.archived_at IS NULL
        AND (root.expires_at IS NULL OR root.expires_at>?))`
    if (!archived && !asOf) args.push(now, now)
    const kindSql = kind ? ' AND kind=?' : ''
    if (kind) args.push(kind)
    const entitySql = entity ? ' AND EXISTS (SELECT 1 FROM dsh_memory_entities e WHERE e.memory_id=m.id AND e.entity_key=?)' : ''
    if (entity) args.push(entity)
    const where = scopeSql + ownerSql + taskSql + sessionSql + ' AND ' + visSql + excludeConflict + kindSql + entitySql
    const n = mode === 'hybrid' ? Math.max(30, limit * 3) : limit
    const lists = []
    if (mode !== 'keyword') {
      // Materialize only (id, score) before BOTH the threshold predicate and
      // the ORDER BY/LIMIT, then join the winning rows back for their fields.
      // SQLite otherwise substitutes the result alias and re-runs
      // vec_distance_cosine on every surviving row (N + survivors calls
      // instead of N). Joining after the materialization keeps the temporary
      // table narrow while preserving the original numeric m.id tie-break.
      const rows = db.prepare(`WITH scored AS MATERIALIZED (SELECT m.id AS memory_id, 1-vec_distance_cosine(embedding,?) AS score FROM dsh_memories m WHERE ${where})
SELECT ${fields}, scored.score AS score FROM scored JOIN dsh_memories m ON m.id=scored.memory_id WHERE scored.score>=? ORDER BY scored.score DESC, scope DESC, m.id LIMIT ?`).all(vector,...args,minScore,n)
      lists.push(['vector', rows])
    }
    if (mode !== 'semantic') {
      const terms = [...new Set(tokens(query))].map(word => '"' + word.replaceAll('"','""') + '"').join(' OR ')
      const scoreSql = vector ? '1-vec_distance_cosine(embedding,?)' : 'NULL'
      const rows = terms ? db.prepare(`SELECT ${fields}, ${scoreSql} AS score FROM memory_fts JOIN dsh_memories m ON m.id=memory_fts.rowid
        WHERE memory_fts MATCH ? AND ${where}${strictHybrid ? ' AND score>=?' : ''} ORDER BY bm25(memory_fts,1,2), scope DESC, m.id LIMIT ?`)
        .all(...(vector ? [vector] : []),terms,...args,...(strictHybrid ? [minScore] : []),n) : []
      lists.push(['keyword', rows])
    }
    const results = new Map()
    for (const [channel, rows] of lists) {
      rows.forEach((row, i) => {
        const item = results.get(row.id) ?? { ...row, tags: JSON.parse(row.tags), pinned: row.pinned === 1, matchedBy: [] }
        item.matchedBy.push(channel)
        if (mode === 'hybrid') item.rrfScore = (item.rrfScore ?? 0) + 1 / (61 + i)
        results.set(row.id, item)
      })
    }
    const items = [...results.values()]
    if (mode === 'hybrid') {
      // Anchor both tiers to the best vector. A pairwise tolerance would
      // make the comparator non-transitive for chains of similar scores.
      const cutoff = strictHybrid && items.length ? Math.max(...items.map(item=>item.score)) - 0.03 : -Infinity
      items.sort((a,b) => Number(b.score >= cutoff)-Number(a.score >= cutoff) ||
        b.rrfScore-a.rrfScore || b.scope.localeCompare(a.scope) ||
        a.id.length-b.id.length || a.id.localeCompare(b.id))
    }
    return items.slice(0,limit)
  }
}

// Assign lineage_id to every row by union-finding same-scope connected
// components over supersedes_id edges. Records that point at the same missing
// predecessor (same scope) land in one group; isolated records stay alone.
// Each group's lineage_id is the smallest id in that group.
function backfillLineage(db) {
  const rows = db.prepare('SELECT id, project_key, supersedes_id FROM dsh_memories').all()
  if (rows.length === 0) return
  const parent = new Map()
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x)
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)))
      x = parent.get(x)
    }
    return x
  }
  const union = (a, b) => { parent.set(find(a), find(b)) }
  const key = (scope, id) => (scope ?? '\u0000global') + '\u0001' + id
  for (const row of rows) {
    const self = key(row.project_key, row.id)
    find(self)
    if (row.supersedes_id != null) union(self, key(row.project_key, row.supersedes_id))
  }
  const minId = new Map()
  for (const row of rows) {
    const root = find(key(row.project_key, row.id))
    const cur = minId.get(root)
    if (cur === undefined || row.id < cur) minId.set(root, row.id)
  }
  const update = db.prepare('UPDATE dsh_memories SET lineage_id=? WHERE id=?')
  for (const row of rows) update.run(minId.get(find(key(row.project_key, row.id))), row.id)
}

export function openStore(path, { legacyOwner = LEGACY_MEMORY_OWNER } = {}) {
  if (typeof legacyOwner !== 'string') throw new TypeError('legacyOwner must be a non-empty string')
  legacyOwner = legacyOwner.normalize('NFC').trim()
  if (!legacyOwner || [...legacyOwner].length > 256) throw new TypeError('legacyOwner must be a non-empty string of at most 256 characters')
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path, { allowExtension: true })
  function transaction(fn) {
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
  try {
    load(db)
    db.enableLoadExtension(false)
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL')
    transaction(() => {
      const version = db.prepare('PRAGMA user_version').get().user_version
      if (version < 0 || version > 6) throw new Error('Unsupported memory schema version ' + version)
      if (version === 0) db.exec(`
        CREATE TABLE dsh_memory_model(singleton INTEGER PRIMARY KEY CHECK(singleton=1), model TEXT NOT NULL, revision TEXT NOT NULL, dimensions INTEGER NOT NULL);
        CREATE TABLE dsh_memory_projects(project_key TEXT PRIMARY KEY, path TEXT NOT NULL);
        CREATE TABLE dsh_memories(
          id INTEGER PRIMARY KEY AUTOINCREMENT, project_key TEXT, content TEXT NOT NULL,
          tags TEXT NOT NULL, embedding BLOB NOT NULL, words TEXT NOT NULL, tag_words TEXT NOT NULL,
          session_id TEXT, created_at TEXT NOT NULL DEFAULT (${timestamp}), updated_at TEXT NOT NULL DEFAULT (${timestamp}),
          expires_at TEXT, archived_at TEXT);
        CREATE UNIQUE INDEX global_content ON dsh_memories(content) WHERE project_key IS NULL;
        CREATE UNIQUE INDEX project_content ON dsh_memories(project_key,content) WHERE project_key IS NOT NULL;
        CREATE INDEX session_memories ON dsh_memories(session_id);
        CREATE VIRTUAL TABLE memory_fts USING fts5(words,tag_words);
        CREATE TRIGGER fts_insert AFTER INSERT ON dsh_memories BEGIN
          INSERT INTO memory_fts(rowid,words,tag_words) VALUES(new.id,new.words,new.tag_words); END;
        CREATE TRIGGER fts_update AFTER UPDATE OF words,tag_words ON dsh_memories BEGIN
          DELETE FROM memory_fts WHERE rowid=old.id;
          INSERT INTO memory_fts(rowid,words,tag_words) VALUES(new.id,new.words,new.tag_words); END;
        CREATE TRIGGER fts_delete AFTER DELETE ON dsh_memories BEGIN
          DELETE FROM memory_fts WHERE rowid=old.id; END;
        PRAGMA user_version=1;`)
      if (version <= 1) db.exec(`ALTER TABLE dsh_memories ADD COLUMN source_type TEXT;
        ALTER TABLE dsh_memories ADD COLUMN source_message_id TEXT;
        ALTER TABLE dsh_memories ADD COLUMN supersedes_id INTEGER;
        PRAGMA user_version=2;`)
      if (version <= 2) {
        db.exec(`ALTER TABLE dsh_memories ADD COLUMN lineage_id INTEGER;
          CREATE INDEX memories_lineage ON dsh_memories(project_key, lineage_id);
          PRAGMA user_version=3;`)
        backfillLineage(db)
      }
      // v4: typed records (kind/key/value) and a default-off pin flag. Scoped key
      // lookup uses separate global/project indexes. Content uniqueness indexes
      // and original IDs/lineage are preserved untouched.
      if (version <= 3) db.exec(`ALTER TABLE dsh_memories ADD COLUMN kind TEXT;
        ALTER TABLE dsh_memories ADD COLUMN record_key TEXT;
        ALTER TABLE dsh_memories ADD COLUMN record_value TEXT;
        ALTER TABLE dsh_memories ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX memories_key_global ON dsh_memories(record_key) WHERE project_key IS NULL AND record_key IS NOT NULL;
        CREATE INDEX memories_key_project ON dsh_memories(project_key, record_key) WHERE project_key IS NOT NULL AND record_key IS NOT NULL;
        PRAGMA user_version=4;`)
      // v5: evidence/history. Occurrences key a memory row to a stable host-issued
      // source identity; evidence links tie derived records to same-scope
      // fact/experience sources; intervals carry half-open effective dates on a
      // stable memory ID; entities map namespaced keys for exact lookup. Legacy
      // source_message_id is copied into a legacy occurrence (null session/time).
      if (version <= 4) db.exec(`CREATE TABLE dsh_memory_occurrences(
          id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id INTEGER NOT NULL,
          source_kind TEXT NOT NULL, source_id TEXT, session_id TEXT, occurred_at TEXT,
          UNIQUE(memory_id, source_kind, source_id));
        CREATE INDEX occurrences_memory ON dsh_memory_occurrences(memory_id);
        CREATE TABLE dsh_memory_evidence(
          derived_id INTEGER NOT NULL, source_id INTEGER NOT NULL, relation TEXT NOT NULL,
          PRIMARY KEY(derived_id, source_id));
        CREATE INDEX evidence_source ON dsh_memory_evidence(source_id);
        CREATE TABLE dsh_memory_intervals(
          id INTEGER PRIMARY KEY AUTOINCREMENT, memory_id INTEGER NOT NULL,
          from_ts TEXT NOT NULL, to_ts TEXT);
        CREATE INDEX intervals_memory ON dsh_memory_intervals(memory_id, from_ts);
        CREATE TABLE dsh_memory_entities(
          memory_id INTEGER NOT NULL, entity_key TEXT NOT NULL,
          PRIMARY KEY(memory_id, entity_key));
        CREATE INDEX entities_key ON dsh_memory_entities(entity_key, memory_id);
        INSERT INTO dsh_memory_occurrences(memory_id, source_kind, source_id, session_id, occurred_at)
          SELECT id, 'legacy_message', source_message_id, NULL, NULL
          FROM dsh_memories WHERE source_message_id IS NOT NULL;
        PRAGMA user_version=5;`)
      // v6: optional knowledge metadata. Existing IDs, lineage, indexes and
      // evidence tables are deliberately left untouched.
      if (version <= 5) {
        const columns = new Set(db.prepare('PRAGMA table_info(dsh_memories)').all().map(column => column.name))
        if (!columns.has('confidence')) db.exec('ALTER TABLE dsh_memories ADD COLUMN confidence REAL')
        if (!columns.has('importance')) db.exec('ALTER TABLE dsh_memories ADD COLUMN importance REAL')
        if (!columns.has('sensitivity')) db.exec('ALTER TABLE dsh_memories ADD COLUMN sensitivity TEXT DEFAULT NULL')
        db.exec('PRAGMA user_version=6')
      }
      // Add durable requester ownership and authoritative task identity without
      // changing the supported v6 container version. Existing rows receive only
      // the explicitly configured single-owner identity; tags are not evidence
      // for task ownership and therefore are not backfilled.
      const knowledgeColumns = new Set(db.prepare('PRAGMA table_info(dsh_memories)').all().map(column => column.name))
      if (!knowledgeColumns.has('owner_key')) {
        db.exec(`ALTER TABLE dsh_memories ADD COLUMN owner_key TEXT DEFAULT '${LEGACY_MEMORY_OWNER}'`)
        db.prepare('UPDATE dsh_memories SET owner_key=?').run(legacyOwner)
      }
      if (!knowledgeColumns.has('task_id')) db.exec('ALTER TABLE dsh_memories ADD COLUMN task_id TEXT')
      db.exec(`DROP INDEX IF EXISTS global_content;
        DROP INDEX IF EXISTS project_content;
        CREATE UNIQUE INDEX global_content ON dsh_memories(owner_key,content)
          WHERE project_key IS NULL AND task_id IS NULL;
        CREATE UNIQUE INDEX project_content ON dsh_memories(owner_key,project_key,content)
          WHERE project_key IS NOT NULL AND task_id IS NULL;
        DROP INDEX IF EXISTS task_content;
        CREATE UNIQUE INDEX task_content ON dsh_memories(owner_key,coalesce(project_key,''),task_id,content)
          WHERE task_id IS NOT NULL;`)
    })
  } catch (error) {
    db.close()
    throw error
  }
  // Match the predicates of the existing partial unique indexes. A nullable
  // "project_key IS ?" only narrows the lookup to all rows in the scope.
  function findExactContent(content, key, ownerKey, taskId) {
    const taskSql = taskId === null ? 'task_id IS NULL' : 'task_id=?'
    const select = `SELECT CAST(id AS TEXT) AS id, archived_at, expires_at,
      CAST(supersedes_id AS TEXT) AS supersedesId, kind, record_key, record_value, pinned
      FROM dsh_memories WHERE owner_key=? AND ${taskSql} AND `
    const scopeArgs = [ownerKey, ...(taskId === null ? [] : [taskId])]
    return key === null
      ? db.prepare(select + 'project_key IS NULL AND content=?').get(...scopeArgs, content)
      : db.prepare(select + 'project_key=? AND content=?').get(...scopeArgs, key, content)
  }
  // Synchronous write decision: inspect exact content and predecessor
  // eligibility without writing or needing an embedding. The handler runs this
  // before any provider call, and save() re-runs it under BEGIN IMMEDIATE so
  // the final answer is decided against the committed state.
  function decideSave(content, key, supersedesId, now, ownerKey = legacyOwner, taskId = null) {
    const existing = findExactContent(content, key, ownerKey, taskId)
    if (existing) {
      if (existing.archived_at || (existing.expires_at && existing.expires_at <= now))
        return { decision: 'restore_required', id: existing.id }
      if (supersedesId && supersedesId !== existing.supersedesId)
        return { decision: 'conflict', id: existing.id }
      return { decision: 'reused', id: existing.id }
    }
    if (supersedesId) {
      const pred = db.prepare(`SELECT lineage_id, pinned FROM dsh_memories
        WHERE id=? AND project_key IS ? AND owner_key=? AND task_id IS ? AND ${active}`).get(supersedesId, key, ownerKey, taskId, now)
      if (!pred) return { decision: 'invalid_predecessor', supersedesId }
      return { decision: 'insert', lineageId: pred.lineage_id ?? supersedesId, predecessor:{pinned:pred.pinned === 1} }
    }
    return { decision: 'insert', lineageId: null }
  }
  function activeKeyOwners(key, recordKey, now, exceptId, ownerKey = legacyOwner, taskId = null) {
    if (recordKey == null) return []
    return db.prepare(`SELECT CAST(id AS TEXT) AS id, content, coalesce(lineage_id,id) AS lineage
      FROM dsh_memories WHERE project_key IS ? AND owner_key=? AND task_id IS ? AND record_key=? AND id!=? AND ${active}
      ORDER BY dsh_memories.id`).all(key, ownerKey, taskId, recordKey, exceptId, now)
  }

  // v4 typed directive decision. Identity is (scope, record_key, canonical value):
  // equivalent wording or an exact text match reuses one ID, an incompatible value
  // under the same key is a conflict, and an archived/expired same key+value row
  // requires an explicit restore.
  function decideTypedSave(content, key, record, supersedesId, now, ownerKey = legacyOwner, taskId = null) {
    const sameContent = findExactContent(content, key, ownerKey, taskId)
    if (sameContent) {
      if (sameContent.archived_at || (sameContent.expires_at && sameContent.expires_at <= now))
        return { decision: 'restore_required', id: sameContent.id }
      if ((sameContent.kind ?? 'fact') === record.kind && sameContent.record_key === record.key && sameContent.record_value === record.value &&
          (!record.pinnedSpecified || Boolean(sameContent.pinned) === record.pinned))
        return { decision: 'reused', id: sameContent.id }
      return { decision: 'conflict', candidates: [{ id: sameContent.id, content }] }
    }
    // A confirmed replacement (supersedesId names the active predecessor) is
    // decided before same-key conflict checks, so a value change under the same
    // key is an explicit replacement rather than an ambiguous overwrite.
    if (supersedesId) {
      const pred = db.prepare(`SELECT lineage_id, record_key, pinned FROM dsh_memories
        WHERE id=? AND project_key IS ? AND owner_key=? AND task_id IS ? AND ${active}`)
        .get(supersedesId, key, ownerKey, taskId, now)
      if (!pred) return { decision: 'invalid_predecessor', supersedesId }
      if (pred.record_key != null && pred.record_key !== record.key)
        return { decision: 'conflict', candidates: [] }
      if (record.effective) {
        const latest = db.prepare(`SELECT from_ts,to_ts FROM dsh_memory_intervals
          WHERE memory_id=? ORDER BY from_ts DESC LIMIT 1`).get(supersedesId)
        if (latest && (latest.from_ts >= record.effective.from || latest.to_ts > record.effective.from))
          throw Error('Invalid effective interval handoff')
      }
      const occupied = activeKeyOwners(key, record.key, now, supersedesId, ownerKey, taskId)
      if (occupied.length) return { decision: 'conflict', candidates: occupied.map(({id,content})=>({id,content})) }
      return { decision: 'insert', lineageId: pred.lineage_id ?? supersedesId,
        predecessor: { recordKey: pred.record_key, pinned: pred.pinned === 1 } }
    }
    if (record.key != null) {
      const activeKey = db.prepare(`SELECT CAST(id AS TEXT) AS id, kind, pinned, record_value, content FROM dsh_memories
        WHERE project_key IS ? AND owner_key=? AND task_id IS ? AND record_key=? AND kind IN ('directive','fact') AND ${active}`)
        .get(key, ownerKey, taskId, record.key, now)
      if (activeKey) {
        if (activeKey.kind === record.kind && activeKey.record_value === record.value &&
            (!record.pinnedSpecified || Boolean(activeKey.pinned) === record.pinned))
          return { decision: 'reused', id: activeKey.id }
        return { decision: 'conflict', candidates: [{ id: activeKey.id, content: activeKey.content }] }
      }
      const archivedKey = db.prepare(`SELECT CAST(id AS TEXT) AS id FROM dsh_memories
        WHERE project_key IS ? AND owner_key=? AND task_id IS ? AND record_key=? AND record_value=?
          AND (archived_at IS NOT NULL OR (expires_at IS NOT NULL AND expires_at<=?))`)
        .get(key, ownerKey, taskId, record.key, record.value, now)
      if (archivedKey) return { decision: 'restore_required', id: archivedKey.id }
    }
    return { decision: 'insert', lineageId: null, predecessor: null }
  }
  // Validate the resulting lineage inside the transaction, including archived versions.
  // A half-open handoff may touch a boundary but must never overlap it.
  function checkHistory(id) {
    const rows = db.prepare(`SELECT i.from_ts, i.to_ts FROM dsh_memories root
      JOIN dsh_memories m ON m.project_key IS root.project_key AND m.owner_key=root.owner_key AND m.task_id IS root.task_id
        AND coalesce(m.lineage_id,m.id)=coalesce(root.lineage_id,root.id)
      JOIN dsh_memory_intervals i ON i.memory_id=m.id
      WHERE root.id=? ORDER BY i.from_ts,i.id`).all(id)
    let end
    for (const row of rows) {
      if (end === null || end > row.from_ts || (row.to_ts !== null && row.to_ts <= row.from_ts))
        throw Error('Invalid or overlapping effective interval')
      end = row.to_ts
    }
  }
  function checkPinned(id, key, checkPin, ownerKey) {
    const ownerSql = ownerKey === undefined ? '' : ' AND owner_key=?'
    const target = db.prepare(`SELECT pinned FROM dsh_memories WHERE id=? AND ${visible}${ownerSql}`)
      .get(...(ownerKey === undefined ? [id, key] : [id, key, ownerKey]))
    if (checkPin && target?.pinned) checkPin()
  }
  const detailFields = `${fields}, m.project_key AS projectKey, m.session_id AS sessionId,
    m.owner_key AS ownerKey, m.task_id AS taskId, m.expires_at AS expiresAt,
    m.archived_at AS archivedAt, CAST(m.lineage_id AS TEXT) AS lineageId`
  function readDetails(row) {
    if (!row) return null
    const occurrences = db.prepare(`SELECT source_kind AS sourceKind, source_id AS sourceId,
      session_id AS sessionId, occurred_at AS occurredAt FROM dsh_memory_occurrences
      WHERE memory_id=CAST(? AS INTEGER) ORDER BY id`).all(row.id)
    const intervals = db.prepare(`SELECT from_ts AS \"from\", to_ts AS \"to\" FROM dsh_memory_intervals
      WHERE memory_id=CAST(? AS INTEGER) ORDER BY from_ts,id`).all(row.id)
    const entities = db.prepare(`SELECT entity_key AS entityKey FROM dsh_memory_entities
      WHERE memory_id=CAST(? AS INTEGER) ORDER BY entity_key`).all(row.id).map(row => row.entityKey)
    const sources = db.prepare(`SELECT CAST(e.source_id AS TEXT) AS id, e.relation FROM dsh_memory_evidence e
      JOIN dsh_memories related ON related.id=e.source_id AND related.owner_key=?
        AND (related.project_key IS NULL OR related.project_key=?) AND related.task_id IS ?
      WHERE e.derived_id=CAST(? AS INTEGER) ORDER BY e.source_id`).all(row.ownerKey, row.projectKey, row.taskId, row.id)
    const derived = db.prepare(`SELECT CAST(e.derived_id AS TEXT) AS id, e.relation FROM dsh_memory_evidence e
      JOIN dsh_memories related ON related.id=e.derived_id AND related.owner_key=?
        AND (related.project_key IS NULL OR related.project_key=?) AND related.task_id IS ?
      WHERE e.source_id=CAST(? AS INTEGER) ORDER BY e.derived_id`).all(row.ownerKey, row.projectKey, row.taskId, row.id)
    return { ...row, tags: JSON.parse(row.tags), pinned: row.pinned === 1,
      occurrences, intervals, entities, relationships: { sources, derived } }
  }
  function exact(id, key, ownerKey = legacyOwner) {
    const ownerSql = ownerKey === undefined ? '' : ' AND m.owner_key=?'
    return db.prepare(`SELECT ${detailFields} FROM dsh_memories m
      WHERE m.id=? AND m.project_key IS ?${ownerSql}`)
      .get(...(ownerKey === undefined ? [id, key] : [id, key, ownerKey]))
  }
  return {
    db,
    checkPinned,
    preflight(content, project, supersedesId = null, now = new Date().toISOString(), record = null,
      { ownerKey = legacyOwner, taskId = null } = {}) {
      const key = project?.key ?? null
      return record !== null ? decideTypedSave(content, key, record, supersedesId, now, ownerKey, taskId) :
        decideSave(content, key, supersedesId, now, ownerKey, taskId)
    },
    bindModel(model, revision, dimensions) {
      transaction(() => {
        db.prepare('INSERT OR IGNORE INTO dsh_memory_model VALUES (1,?,?,?)').run(model, revision, dimensions)
        const row = db.prepare('SELECT * FROM dsh_memory_model').get()
        if (row.model !== model || row.revision !== revision || row.dimensions !== dimensions)
          throw new Error('Stored embedding model, revision or dimensions differ from configuration')
      })
    },
    save(content, tags, embedding, project, sessionId, expiresAt, { sourceType = null, messageId = null, supersedesId = null, record = null, checkPin,
      confidence = null, importance = null, sensitivity = null, ownerKey = legacyOwner, taskId = null } = {}) {
      const key = project?.key ?? null
      return transaction(() => {
        const now = new Date().toISOString()
        const typed = record !== null
        const d = typed ? decideTypedSave(content, key, record, supersedesId, now, ownerKey, taskId) :
          decideSave(content, key, supersedesId, now, ownerKey, taskId)
        if (d.decision === 'reused') {
          // Reuse may still attach a distinct trusted occurrence (host-correlated
          // only) for a typed experience; unkeyed occurrences are insert-only.
          if (typed && record.occurrence && record.occurrence.sourceId != null) {
            const o = record.occurrence
            db.prepare(`INSERT OR IGNORE INTO dsh_memory_occurrences(memory_id, source_kind, source_id, session_id, occurred_at)
              VALUES(?,?,?,?,?)`).run(d.id, o.sourceKind, o.sourceId, o.sessionId ?? null, o.occurredAt ?? null)
          }
          return typed ? { status: 'stored', id: d.id, action: 'reused' } : { id: d.id, action: 'reused' }
        }
        if (d.decision === 'restore_required') {
          if (typed) return { status: 'restore_required', id: d.id }
          throw new Error('Memory #' + d.id + ' is archived. Use memory_restore.')
        }
        if (d.decision === 'conflict') {
          if (typed) return { status: 'conflict', candidates: d.candidates.map(c => ({ id: c.id, content: truncateContent(c.content) })) }
          throw new Error('same content already exists in this scope')
        }
        if (d.decision === 'invalid_predecessor') throw new Error('active memory not found in this scope')
        // Internal imports can seed a new directive. A replacement or tool write
        // must revalidate the captured user turn after asynchronous embedding.
        if (d.predecessor?.pinned || (record?.pinned && (sourceType != null || checkPin))) {
          if (sourceType !== 'explicit' || !messageId || !checkPin)
            throw Error('A pinned directive requires explicit user authorization')
          checkPin()
        }
        // v5 evidence sources must still be visible same-scope fact/experience
        // rows under the write lock; a stale source reference aborts the write.
        if (typed && record.sources) {
          for (const s of record.sources) {
            const src = db.prepare(`SELECT kind FROM dsh_memories WHERE id=CAST(? AS INTEGER) AND ${visible}
              AND owner_key=? AND task_id IS ? AND kind IN ('fact','experience') AND ${active}`)
              .get(s.id, key, ownerKey, taskId, now)
            if (!src) throw new Error('evidence source not found or not visible in this scope')
          }
        }
        let pinned = typed ? (record.pinned === true ? 1 : 0) : 0
        // A confirmed replacement inherits the predecessor's pin state unless the
        // caller explicitly requests the opposite for this key.
        if (record?.kind === 'directive' && supersedesId && d.predecessor && d.predecessor.recordKey === record.key && !record.pinnedSpecified)
          pinned = d.predecessor.pinned ? 1 : 0
        if (supersedesId) {
          db.prepare(`UPDATE dsh_memories SET archived_at=${timestamp}, updated_at=${timestamp}
            WHERE id=? AND project_key IS ? AND owner_key=? AND task_id IS ? AND ${active}`)
            .run(supersedesId, key, ownerKey, taskId, now)
          // Close the predecessor's open effective interval at the replacement's
          // start so a keyed A→B transition is a clean half-open handoff.
          if (typed && record.effective) {
            db.prepare(`UPDATE dsh_memory_intervals SET to_ts=? WHERE memory_id=CAST(? AS INTEGER) AND to_ts IS NULL`)
              .run(record.effective.from, supersedesId)
          }
        }
        if (project) db.prepare('INSERT INTO dsh_memory_projects VALUES (?,?) ON CONFLICT(project_key) DO UPDATE SET path=excluded.path').run(key, project.path)
        const row = db.prepare(`INSERT INTO dsh_memories(content,tags,words,tag_words,embedding,project_key,session_id,expires_at,source_type,source_message_id,supersedes_id,kind,record_key,record_value,pinned,confidence,importance,sensitivity,owner_key,task_id)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id AS numId, CAST(id AS TEXT) AS id`)
          .get(content, JSON.stringify(tags), tokens(content).join(' '), tokens(tags.join(' ')).join(' '), embedding, key, sessionId, expiresAt, sourceType, messageId, supersedesId,
            typed ? record.kind : null, typed ? record.key : null, typed ? record.value : null, pinned, confidence, importance, sensitivity, ownerKey, taskId)
        db.prepare(`UPDATE dsh_memories SET lineage_id=? WHERE id=?`).run(supersedesId ? d.lineageId : row.numId, row.numId)
        if (typed) {
          if (record.occurrence) {
            const o = record.occurrence
            if (o.sourceId != null) {
              db.prepare(`INSERT OR IGNORE INTO dsh_memory_occurrences(memory_id, source_kind, source_id, session_id, occurred_at)
                VALUES(?,?,?,?,?)`).run(row.numId, o.sourceKind, o.sourceId, o.sessionId ?? null, o.occurredAt ?? null)
            } else {
              db.prepare(`INSERT INTO dsh_memory_occurrences(memory_id, source_kind, source_id, session_id, occurred_at)
                VALUES(?,?,?,?,?)`).run(row.numId, o.sourceKind ?? 'occurred_at', null, null, o.occurredAt ?? null)
            }
          }
          if (record.entities) {
            const ins = db.prepare('INSERT OR IGNORE INTO dsh_memory_entities(memory_id, entity_key) VALUES(?,?)')
            for (const ek of record.entities) ins.run(row.numId, ek)
          }
          if (record.effective) {
            db.prepare('INSERT INTO dsh_memory_intervals(memory_id, from_ts, to_ts) VALUES(?,?,?)')
              .run(row.numId, record.effective.from, record.effective.to ?? null)
          }
          if (record.sources) {
            const ins = db.prepare('INSERT OR IGNORE INTO dsh_memory_evidence(derived_id, source_id, relation) VALUES(?,?,?)')
            for (const s of record.sources) ins.run(row.numId, s.id, s.relation)
          }
        }
        if (record?.effective) checkHistory(row.numId)
        return typed ? { status: 'stored', id: row.id, action: supersedesId ? 'superseded' : 'created' }
                     : { id: row.id, action: supersedesId ? 'superseded' : 'created' }
      })
    },
    update(id, key, content, embedding, checkPin, ownerKey = legacyOwner) {
      return transaction(() => {
        checkPinned(id, key, checkPin, ownerKey)
        try {
          const result = db.prepare(`UPDATE dsh_memories SET content=?, words=?, embedding=?, updated_at=${timestamp}
            WHERE id=? AND ${visible} AND owner_key=?`).run(content, tokens(content).join(' '), embedding, id, key, ownerKey)
          if (!result.changes) throw new Error('memory not found')
        } catch (err) {
          if (err.errcode === 2067) throw new Error('same content already exists in this scope')
          throw err
        }
        return { id }
      })
    },
    remove(id, key, checkPin, ownerKey = legacyOwner) {
      return transaction(() => {
        checkPinned(id, key, checkPin, ownerKey)
        const target = db.prepare(`SELECT id AS numId, CAST(supersedes_id AS TEXT) AS supersedesId, task_id AS taskId FROM dsh_memories
          WHERE id=? AND ${visible} AND owner_key=?`).get(id, key, ownerKey)
        if (!target) throw new Error('memory #' + id + ' not found')
        db.prepare(`UPDATE dsh_memories SET supersedes_id=?
          WHERE supersedes_id=? AND ${visible} AND owner_key=? AND task_id IS ?`)
          .run(target.supersedesId, id, key, ownerKey, target.taskId)
        // Hard delete cascades across every v5 side table in one transaction, and
        // invalidates derived summaries/hypotheses whose source just vanished so
        // their stale text is excluded from search/context/evidence until rebuilt.
        db.prepare('DELETE FROM dsh_memory_occurrences WHERE memory_id=?').run(target.numId)
        db.prepare('DELETE FROM dsh_memory_entities WHERE memory_id=?').run(target.numId)
        db.prepare('DELETE FROM dsh_memory_intervals WHERE memory_id=?').run(target.numId)
        // Archive derived summaries/hypotheses BEFORE removing the evidence links:
        // the links are the only record of which rows cite this source.
        db.prepare(`UPDATE dsh_memories SET archived_at=coalesce(archived_at,${timestamp}), updated_at=${timestamp}
          WHERE id IN (SELECT derived_id FROM dsh_memory_evidence WHERE source_id=?)
            AND ${visible} AND owner_key=? AND task_id IS ?`)
          .run(target.numId, key, ownerKey, target.taskId)
        db.prepare('DELETE FROM dsh_memory_evidence WHERE derived_id=? OR source_id=?').run(target.numId, target.numId)
        db.prepare(`DELETE FROM dsh_memories WHERE id=? AND ${visible} AND owner_key=?`).run(id, key, ownerKey)
        return { deleted: true }
      })
    },
    archive(id, key, checkPin, ownerKey = legacyOwner) {
      return transaction(() => {
        checkPinned(id, key, checkPin, ownerKey)
        if (!db.prepare(`UPDATE dsh_memories SET archived_at=coalesce(archived_at,${timestamp}), updated_at=${timestamp}
          WHERE id=? AND ${visible} AND owner_key=?`).run(id,key,ownerKey).changes) throw new Error('memory not found')
        return { id }
      })
    },
    restore(id, key, expiresAt, { rollback = false, checkPin, ownerKey = legacyOwner } = {}) {
      return transaction(() => {
        const now = new Date().toISOString()
        const target = db.prepare(`SELECT CAST(id AS TEXT) AS id, content, project_key, lineage_id, record_key, task_id FROM dsh_memories
          WHERE id=? AND ${visible} AND owner_key=? AND (archived_at IS NOT NULL OR expires_at<=?)`).get(id, key, ownerKey, now)
        if (!target) throw new Error('archived memory not found')
        checkPinned(id, key, checkPin, ownerKey)
        checkHistory(id)
        const lineageId = target.lineage_id ?? target.id
        // An expiry followed by a fresh save can reuse a key in a new lineage.
        // Rollback authority extends only to versions of the requested record.
        const occupied = activeKeyOwners(target.project_key,target.record_key,now,id,ownerKey,target.task_id)
          .filter(row => String(row.lineage) !== String(lineageId))
        if (occupied.length) return {
          restored:false,
          conflict:{
            reason:'key_in_use',
            current:occupied.map(row=>({id:row.id,content:truncateContent(row.content)})),
            requested:{id:target.id,content:truncateContent(target.content)},
          },
        }
        const others = db.prepare(`SELECT CAST(id AS TEXT) AS id, content FROM dsh_memories
          WHERE project_key IS ? AND owner_key=? AND task_id IS ? AND coalesce(lineage_id, id)=? AND id!=?
            AND archived_at IS NULL AND (expires_at IS NULL OR expires_at>?)
          ORDER BY id`).all(target.project_key, ownerKey, target.task_id, lineageId, id, now)
        if (others.length === 0) {
          db.prepare(`UPDATE dsh_memories SET archived_at=NULL, expires_at=?, updated_at=${timestamp}
            WHERE id=? AND owner_key=?`).run(expiresAt, id, ownerKey)
          return { id }
        }
        if (!rollback) {
          return {
            restored: false,
            conflict: {
              current: others.map(s => ({ id: s.id, content: truncateContent(s.content) })),
              requested: { id: target.id, content: truncateContent(target.content) },
            },
          }
        }
        const superseded = []
        for (const s of others) {
          checkPinned(s.id, key, checkPin, ownerKey)
          db.prepare(`UPDATE dsh_memories SET archived_at=${timestamp}, updated_at=${timestamp}
            WHERE id=? AND owner_key=?`).run(s.id, ownerKey)
          // Close the successor's open effective interval at the rollback instant
          // so an archived successor can never resurface through a later asOf query.
          db.prepare('UPDATE dsh_memory_intervals SET to_ts=? WHERE memory_id=CAST(? AS INTEGER) AND to_ts IS NULL')
            .run(now, s.id)
          superseded.push(s.id)
        }
        db.prepare(`UPDATE dsh_memories SET archived_at=NULL, expires_at=?, updated_at=${timestamp}
          WHERE id=? AND owner_key=?`).run(expiresAt, id, ownerKey)
        // Reopen the restored row's effective interval from the rollback instant,
        // but only for an effective-dated row whose interval was closed by the
        // successor it is now rolling back over (an undated row stays undated).
        const open = db.prepare('SELECT 1 AS x FROM dsh_memory_intervals WHERE memory_id=CAST(? AS INTEGER) AND to_ts IS NULL LIMIT 1').get(id)
        if (!open) {
          const dated = db.prepare('SELECT 1 AS x FROM dsh_memory_intervals WHERE memory_id=CAST(? AS INTEGER) LIMIT 1').get(id)
          if (dated) db.prepare('INSERT INTO dsh_memory_intervals(memory_id, from_ts, to_ts) VALUES(CAST(? AS INTEGER),?,NULL)').run(id, now)
        }
        checkHistory(id)
        return { id, restored: true, rolledBack: true, superseded }
      })
    },
    search: createSearch(db, legacyOwner),
    get(id, key, ownerKey = legacyOwner) {
      return readDetails(exact(id, key, ownerKey))
    },
    listHistory(id, key, ownerKey = legacyOwner) {
      const rows = db.prepare(`SELECT ${detailFields} FROM dsh_memories m
        WHERE m.project_key IS ? AND m.owner_key=? AND coalesce(m.lineage_id,m.id)=(
          SELECT coalesce(root.lineage_id,root.id) FROM dsh_memories root
          WHERE root.id=? AND root.project_key IS ? AND root.owner_key=?)
        ORDER BY m.id`).all(key, ownerKey, id, key, ownerKey)
      return rows.map(readDetails)
    },
    // v4 pin/unpin for a directive. Pin state is metadata, not a new row, so no
    // embedding or content rewrite is involved; only directives are pinnable.
    updatePin(id, key, pinned, checkPin, ownerKey = legacyOwner) {
      return transaction(() => {
        const target = db.prepare(`SELECT kind FROM dsh_memories WHERE id=? AND ${visible} AND owner_key=?`).get(id, key, ownerKey)
        if (!target) throw knowledgeStoreError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', 'memory #' + id + ' not found')
        if (target.kind !== 'directive') {
          throw knowledgeStoreError('ERR_MEMORY_KNOWLEDGE_PIN_INELIGIBLE', 'only directives support pinning')
        }
        if (checkPin) checkPin()
        db.prepare(`UPDATE dsh_memories SET pinned=?, updated_at=${timestamp}
          WHERE id=? AND ${visible} AND owner_key=?`)
          .run(pinned ? 1 : 0, id, key, ownerKey)
        return { id, pinned: !!pinned }
      })
    },
    // Exact fact evidence must have a single current owner in the requested scope.
    fact({ key, projectKey, ownerKey = legacyOwner }) {
      const now = new Date().toISOString()
      const rows = db.prepare(`SELECT ${fields},
        EXISTS (SELECT 1 FROM dsh_memories x WHERE x.project_key IS m.project_key AND x.owner_key=m.owner_key
          AND x.id!=m.id AND coalesce(x.lineage_id,x.id)=coalesce(m.lineage_id,m.id)
          AND x.archived_at IS NULL AND (x.expires_at IS NULL OR x.expires_at>?)) AS collision
        FROM dsh_memories m WHERE project_key IS ? AND owner_key=? AND record_key=? AND ${active}
          AND (NOT EXISTS (SELECT 1 FROM dsh_memory_intervals WHERE memory_id=m.id)
            OR EXISTS (SELECT 1 FROM dsh_memory_intervals WHERE memory_id=m.id
              AND from_ts<=? AND (to_ts IS NULL OR to_ts>?)))
        LIMIT 2`).all(now, projectKey, ownerKey, key, now, now, now)
      if (rows.length>1 || rows[0]?.collision) return {status:'conflict',rows:[]}
      if (rows[0]?.kind!=='fact' || !rows[0].recordValue?.trim()) return {status:'missing',rows:[]}
      const {collision, ...row} = rows[0]
      return {status:'found',rows:[{...row,tags:JSON.parse(row.tags),pinned:false,score:null,matchedBy:['key']}]}
    },
    // v4 rules intent: direct lookup of effective keyed directives, no text query
    // or embedding. For each key a project-scoped row shadows a global row
    // (unpinned project overrides pinned global), and within one scope a pinned
    // row beats an unpinned one; ties resolve to the newest id.
    rules({ key = null, scope = 'global', projectKey = null, limit = 20, ownerKey = legacyOwner }) {
      const now = new Date().toISOString()
      const baseWhere = scope === 'global' ? 'project_key IS NULL' : '(project_key=? OR project_key IS NULL)'
      // Positional bind order follows the SQL text: the two `now` values for
      // `currentlyApplicable` (SELECT list) come first, then baseWhere's project
      // key, then owner, `active`'s now, then the optional record key.
      const args = [now, now]
      if (scope === 'project') args.push(projectKey)
      args.push(ownerKey, now)
      if (key !== null) args.push(key)
      const rows = db.prepare(`SELECT ${fields}, ${currentlyApplicable} AS applicable FROM dsh_memories m
        WHERE kind='directive' AND record_key IS NOT NULL AND ${baseWhere} AND owner_key=? AND ${active}
        ${key !== null ? 'AND record_key=?' : ''}
        ORDER BY m.id`).all(...args)
      const byKey = new Map()
      for (const r of rows) {
        const cur = byKey.get(r.recordKey)
        if (!cur) { byKey.set(r.recordKey, r); continue }
        const rProj = r.scope === 'project', curProj = cur.scope === 'project'
        if (rProj && !curProj) { byKey.set(r.recordKey, r); continue }
        if (curProj && !rProj) continue
        if (r.pinned >= cur.pinned) byKey.set(r.recordKey, r)
      }
      // Precedence resolved over the FULL archive/TTL-visible set first; only the
      // selected winner's current effective applicability is then tested. An
      // inapplicable winner suppresses the key entirely (no fallback), so an
      // expired project rule must never leak a global rule for the same key.
      return [...byKey.values()]
        .filter(r => r.applicable)
        .map(r => { const { applicable, ...row } = r; return { ...row, tags: JSON.parse(row.tags), pinned: row.pinned === 1 } })
        .sort((a, b) => (a.recordKey ?? '').localeCompare(b.recordKey ?? '') || a.id.localeCompare(b.id))
        .slice(0, limit)
    },
    // v4 M4: effective *pinned* directives for one project's dynamic context.
    // Precedence is resolved over the FULL directive set first (a project row
    // shadows a global row regardless of pin; within one scope a pinned row
    // beats an unpinned one, ties → newest id) — identical to rules(). Only
    // after that precedence do we keep pinned keys, so an unpinned project
    // override of a pinned global key OMITS that key entirely rather than
    // leaking the global pinned value. Sorted project-first, then key, then
    // stable id (deterministic snapshot). The caller bounds delivery and
    // reports the omitted count.
    pinnedRules(projectKey, ownerKey = legacyOwner) {
      const now = new Date().toISOString()
      // Bind order: currentlyApplicable(now, now), project_key(projectKey), owner, active(now).
      const rows = db.prepare(`SELECT ${fields}, ${currentlyApplicable} AS applicable FROM dsh_memories m
        WHERE kind='directive' AND record_key IS NOT NULL AND (project_key=? OR project_key IS NULL) AND owner_key=? AND ${active}
        ORDER BY m.id`).all(now, now, projectKey, ownerKey, now)
      const byKey = new Map()
      for (const r of rows) {
        const cur = byKey.get(r.recordKey)
        if (!cur) { byKey.set(r.recordKey, r); continue }
        const rProj = r.scope === 'project', curProj = cur.scope === 'project'
        if (rProj && !curProj) { byKey.set(r.recordKey, r); continue }
        if (curProj && !rProj) continue
        if (r.pinned >= cur.pinned) byKey.set(r.recordKey, r)
      }
      return [...byKey.values()]
        .filter(r => r.pinned === 1 && r.applicable)
        .map(r => { const { applicable, ...row } = r; return { ...row, tags: JSON.parse(row.tags), pinned: true } })
        .sort((a, b) => {
          const ap = a.scope === 'project' ? 0 : 1
          const bp = b.scope === 'project' ? 0 : 1
          return ap - bp || (a.recordKey ?? '').localeCompare(b.recordKey ?? '') || a.id.localeCompare(b.id)
        })
    },
    // v5 effective-date correction (explicit memory_update with `effective`, no
    // content/pin change, no embedding). The caller supplies the currently-open
    // interval start; a mismatch (stale expectation) is a conflict. The open
    // interval is closed at the new start and a corrected interval opens on the
    // same stable memory ID (so A→B→A reopens A rather than creating a new row).
    updateEffective(id, key, { expectedFrom = null, from, to = null }, checkPin, ownerKey = legacyOwner) {
      return transaction(() => {
        checkPinned(id, key, checkPin, ownerKey)
        const target = db.prepare(`SELECT id AS numId, kind FROM dsh_memories WHERE id=? AND ${visible} AND owner_key=?`).get(id, key, ownerKey)
        if (!target) throw new Error('memory #' + id + ' not found')
        if (target.kind !== 'fact' && target.kind !== 'directive') throw new Error('only fact/directive records support effective dates')
        const open = db.prepare('SELECT from_ts FROM dsh_memory_intervals WHERE memory_id=? AND to_ts IS NULL ORDER BY id DESC LIMIT 1').get(target.numId)
        if ((open?.from_ts ?? null) !== expectedFrom) return { status: 'conflict', currentFrom: open?.from_ts ?? null }
        db.prepare('UPDATE dsh_memory_intervals SET to_ts=? WHERE memory_id=? AND to_ts IS NULL').run(from, target.numId)
        db.prepare('INSERT INTO dsh_memory_intervals(memory_id, from_ts, to_ts) VALUES(?,?,?)').run(target.numId, from, to)
        db.prepare(`UPDATE dsh_memories SET updated_at=${timestamp} WHERE id=? AND owner_key=?`).run(id, ownerKey)
        checkHistory(id)
        return { id, effective: { from, to } }
      })
    },
    // v5 evidence one-hop: a summary/hypothesis resolves its cited sources; a
    // fact/experience resolves the derived records that cite it. Linked rows must
    // be visible in the same scope (global or same project) under the same
    // current/historical visibility rule; a hidden/missing id yields an empty
    // result (identical outward shape), never an error.
    evidence(id, key, { asOf = null, ownerKey = legacyOwner } = {}) {
      const now = new Date().toISOString()
      const self = db.prepare(`SELECT id AS numId, kind FROM dsh_memories
        WHERE id=? AND (project_key IS NULL OR project_key=?) AND owner_key=?`).get(id, key, ownerKey)
      if (!self) return { id, supporting: [], contradicting: [], sources: [] }
      const vis = asOf
        ? `(s.expires_at IS NULL OR s.expires_at > ?) AND EXISTS (SELECT 1 FROM dsh_memory_intervals i WHERE i.memory_id=s.id AND i.from_ts<=? AND (i.to_ts IS NULL OR i.to_ts>?))`
        : `s.archived_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)`
      const visArgs = asOf ? [now, asOf, asOf] : [now]
      const derived = self.kind === 'summary' || self.kind === 'hypothesis'
      const rows = db.prepare(`SELECT CAST(s.id AS TEXT) AS id, e.relation, s.content, s.kind,
          CASE WHEN s.project_key IS NULL THEN 'global' ELSE 'project' END AS scope
        FROM dsh_memory_evidence e JOIN dsh_memories s ON s.id=e.${derived ? 'source_id' : 'derived_id'}
        WHERE e.${derived ? 'derived_id' : 'source_id'}=? AND (s.project_key IS NULL OR s.project_key=?) AND s.owner_key=? AND ${vis}`)
        .all(self.numId, key, ownerKey, ...visArgs)
      const supporting = [], contradicting = []
      for (const r of rows) {
        const ref = { id: r.id, relation: r.relation, content: truncateContent(r.content), kind: r.kind, scope: r.scope }
        ;(r.relation === 'supports' ? supporting : contradicting).push(ref)
      }
      return { id, supporting, contradicting, sources: [...supporting, ...contradicting] }
    },
    // v5 exact entity lookup: rows mapped to a canonical namespaced entity key,
    // filtered by scope and the current/historical visibility rule.
    entities(entityKey, scope = 'combined', projectKey = null, { asOf = null, limit = 20, ownerKey = legacyOwner } = {}) {
      const now = new Date().toISOString()
      const scopeSql = scope === 'global' ? 'm.project_key IS NULL' : scope === 'project' ? 'm.project_key=?' : '(m.project_key IS NULL OR m.project_key=?)'
      const args = scope === 'global' ? [] : [projectKey]
      args.push(ownerKey)
      let visSql
      if (asOf) {
        visSql = '(m.expires_at IS NULL OR m.expires_at > ?) AND EXISTS (SELECT 1 FROM dsh_memory_intervals i WHERE i.memory_id=m.id AND i.from_ts<=? AND (i.to_ts IS NULL OR i.to_ts>?))'
        args.push(now, asOf, asOf)
      } else {
        visSql = '(' + active + ')'
        args.push(now)
      }
      const rows = db.prepare(`SELECT ${fields} FROM dsh_memories m
        JOIN dsh_memory_entities e ON e.memory_id=m.id AND e.entity_key=?
        WHERE ${scopeSql} AND m.owner_key=? AND ${visSql} ORDER BY m.id DESC LIMIT ?`).all(entityKey, ...args, limit)
      return rows.map(r => ({ ...r, tags: JSON.parse(r.tags), pinned: r.pinned === 1 }))
    },
  }
}
