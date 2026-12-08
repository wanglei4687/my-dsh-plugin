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

const active = 'archived_at IS NULL AND (expires_at IS NULL OR expires_at > ?)'
const fields = `CAST(m.id AS TEXT) AS id, CASE WHEN project_key IS NULL THEN 'global' ELSE 'project' END AS scope,
  content, tags, created_at AS createdAt, updated_at AS updatedAt, source_type AS sourceType,
  source_message_id AS sourceMessageId, CAST(supersedes_id AS TEXT) AS supersedesId`
const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"

function truncateContent(s, max = 80) {
  const chars = [...String(s ?? '')]
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('') + '…'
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

export function openStore(path) {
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
      if (version === 3) return
      if (version !== 0 && version !== 1 && version !== 2) throw new Error('Unsupported memory schema version ' + version)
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
      db.exec(`ALTER TABLE dsh_memories ADD COLUMN lineage_id INTEGER;
        CREATE INDEX memories_lineage ON dsh_memories(project_key, lineage_id);
        PRAGMA user_version=3;`)
      backfillLineage(db)
    })
  } catch (error) {
    db.close()
    throw error
  }
  const visible = '(project_key IS NULL OR project_key=?)'
  return {
    db,
    bindModel(model, revision, dimensions) {
      transaction(() => {
        db.prepare('INSERT OR IGNORE INTO dsh_memory_model VALUES (1,?,?,?)').run(model, revision, dimensions)
        const row = db.prepare('SELECT * FROM dsh_memory_model').get()
        if (row.model !== model || row.revision !== revision || row.dimensions !== dimensions)
          throw new Error('Stored embedding model, revision or dimensions differ from configuration')
      })
    },
    save(content, tags, embedding, project, sessionId, expiresAt, { sourceType = null, messageId = null, supersedesId = null } = {}) {
      const key = project?.key ?? null
      return transaction(() => {
        const now = new Date().toISOString()
        const existing = db.prepare(`SELECT CAST(id AS TEXT) AS id, archived_at, expires_at, CAST(supersedes_id AS TEXT) AS supersedesId FROM dsh_memories
          WHERE project_key IS ? AND content=?`).get(key, content)
        if (existing) {
          if (existing.archived_at || (existing.expires_at && existing.expires_at <= now))
            throw new Error('Memory #' + existing.id + ' is archived. Use memory_restore.')
          if (supersedesId && supersedesId !== existing.supersedesId)
            throw new Error('same content already exists in this scope')
          return { id: existing.id, action: 'reused' }
        }
        let lineageId = null
        if (supersedesId) {
          lineageId = db.prepare(`SELECT lineage_id FROM dsh_memories WHERE id=? AND project_key IS ?`).get(supersedesId, key)?.lineage_id ?? supersedesId
          const retired = db.prepare(`UPDATE dsh_memories SET archived_at=${timestamp}, updated_at=${timestamp}
            WHERE id=? AND project_key IS ? AND ${active}`).run(supersedesId, key, now)
          if (!retired.changes) throw new Error('active memory not found in this scope')
        }
        if (project) db.prepare('INSERT INTO dsh_memory_projects VALUES (?,?) ON CONFLICT(project_key) DO UPDATE SET path=excluded.path').run(key, project.path)
        const row = db.prepare(`INSERT INTO dsh_memories(content,tags,words,tag_words,embedding,project_key,session_id,expires_at,source_type,source_message_id,supersedes_id)
          VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING id AS numId, CAST(id AS TEXT) AS id`).get(content, JSON.stringify(tags), tokens(content).join(' '),
            tokens(tags.join(' ')).join(' '), embedding, key, sessionId, expiresAt, sourceType, messageId, supersedesId)
        db.prepare(`UPDATE dsh_memories SET lineage_id=? WHERE id=?`).run(supersedesId ? lineageId : row.numId, row.numId)
        return { id: row.id, action: supersedesId ? 'superseded' : 'created' }
      })
    },
    update(id, key, content, embedding) {
      try {
        const result = db.prepare(`UPDATE dsh_memories SET content=?, words=?, embedding=?, updated_at=${timestamp}
          WHERE id=? AND ${visible}`).run(content, tokens(content).join(' '), embedding, id, key)
        if (!result.changes) throw new Error('memory not found')
      } catch (err) {
        if (err.errcode === 2067) throw new Error('same content already exists in this scope')
        throw err
      }
      return { id }
    },
    remove(id, key) {
      return transaction(() => {
        const target = db.prepare(`SELECT CAST(supersedes_id AS TEXT) AS supersedesId FROM dsh_memories
          WHERE id=? AND ${visible}`).get(id, key)
        if (!target) throw new Error('memory #' + id + ' not found')
        db.prepare(`UPDATE dsh_memories SET supersedes_id=? WHERE supersedes_id=? AND (project_key IS NULL OR project_key=?)`)
          .run(target.supersedesId, id, key)
        db.prepare(`DELETE FROM dsh_memories WHERE id=? AND ${visible}`).run(id, key)
        return { deleted: true }
      })
    },
    archive(id, key) {
      if (!db.prepare(`UPDATE dsh_memories SET archived_at=coalesce(archived_at,${timestamp}), updated_at=${timestamp}
        WHERE id=? AND ${visible}`).run(id,key).changes) throw new Error('memory not found')
      return { id }
    },
    restore(id, key, expiresAt, { rollback = false } = {}) {
      return transaction(() => {
        const now = new Date().toISOString()
        const target = db.prepare(`SELECT CAST(id AS TEXT) AS id, content, project_key, lineage_id FROM dsh_memories
          WHERE id=? AND ${visible} AND (archived_at IS NOT NULL OR expires_at<=?)`).get(id, key, now)
        if (!target) throw new Error('archived memory not found')
        const lineageId = target.lineage_id ?? target.id
        const others = db.prepare(`SELECT CAST(id AS TEXT) AS id, content FROM dsh_memories
          WHERE project_key IS ? AND coalesce(lineage_id, id)=? AND id!=?
            AND archived_at IS NULL AND (expires_at IS NULL OR expires_at>?)
          ORDER BY id`).all(target.project_key, lineageId, id, now)
        if (others.length === 0) {
          db.prepare(`UPDATE dsh_memories SET archived_at=NULL, expires_at=?, updated_at=${timestamp}
            WHERE id=?`).run(expiresAt, id)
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
          db.prepare(`UPDATE dsh_memories SET archived_at=${timestamp}, updated_at=${timestamp} WHERE id=?`).run(s.id)
          superseded.push(s.id)
        }
        db.prepare(`UPDATE dsh_memories SET archived_at=NULL, expires_at=?, updated_at=${timestamp} WHERE id=?`).run(expiresAt, id)
        return { id, restored: true, rolledBack: true, superseded }
      })
    },
    search({ query, scope, key, mode, limit, minScore, vector, archived }) {
      const scopeSql = scope === 'global' ? 'project_key IS NULL' : scope === 'project' ? 'project_key=?' : visible
      const now = new Date().toISOString()
      const args = scope === 'global' ? [now] : [key, now]
      const excludeConflict = archived ? '' : ` AND NOT EXISTS (SELECT 1 FROM dsh_memories x
        WHERE x.project_key IS m.project_key AND coalesce(x.lineage_id, x.id)=coalesce(m.lineage_id, m.id)
          AND x.id!=m.id AND x.archived_at IS NULL AND (x.expires_at IS NULL OR x.expires_at>?))`
      const where = scopeSql + ' AND ' + (archived ? 'NOT (' + active + ')' : '(' + active + ')') + excludeConflict
      if (!archived) args.push(now)
      const n = mode === 'hybrid' ? Math.max(30, limit * 3) : limit
      const lists = []
      if (mode !== 'keyword') {
        const rows = db.prepare(`SELECT ${fields}, 1-vec_distance_cosine(embedding,?) AS score FROM dsh_memories m
          WHERE ${where} AND score>=? ORDER BY score DESC, scope DESC, m.id LIMIT ?`).all(vector,...args,minScore,n)
        lists.push(['vector', rows])
      }
      if (mode !== 'semantic') {
        const terms = [...new Set(tokens(query))].map(word => '"' + word.replaceAll('"','""') + '"').join(' OR ')
        const scoreSql = vector ? '1-vec_distance_cosine(embedding,?)' : 'NULL'
        const rows = terms ? db.prepare(`SELECT ${fields}, ${scoreSql} AS score FROM memory_fts JOIN dsh_memories m ON m.id=memory_fts.rowid
          WHERE memory_fts MATCH ? AND ${where} ORDER BY bm25(memory_fts,1,2), scope DESC, m.id LIMIT ?`)
          .all(...(vector ? [vector] : []),terms,...args,n) : []
        lists.push(['keyword', rows])
      }
      const results = new Map()
      for (const [channel, rows] of lists) {
        rows.forEach((row, i) => {
          const item = results.get(row.id) ?? { ...row, tags: JSON.parse(row.tags), matchedBy: [] }
          item.matchedBy.push(channel)
          if (mode === 'hybrid') item.rrfScore = (item.rrfScore ?? 0) + 1 / (61 + i)
          results.set(row.id, item)
        })
      }
      const items = [...results.values()]
      if (mode === 'hybrid') items.sort((a,b) => b.rrfScore-a.rrfScore || b.scope.localeCompare(a.scope) ||
        a.id.length-b.id.length || a.id.localeCompare(b.id))
      return items.slice(0,limit)
    },
  }
}
