import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { chmod, link, mkdir, mkdtemp, open, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { backup, DatabaseSync } from 'node:sqlite'

export function routingStoragePaths(config, home) {
  const directory = join(home, '.dsh', 'dsh-model-routing')
  const oldDirectory = join(home, '.dsh', 'model-routing')
  const localLog = join(directory, 'decisions.jsonl')
  const oldLog = join(oldDirectory, 'decisions.jsonl')
  const legacyPath = config.logFile == null
    ? (statSync(localLog, { throwIfNoEntry: false }) ? localLog : oldLog)
    : resolve(config.logFile)
  const defaultBase = [localLog, oldLog].includes(legacyPath) ? join(directory, 'routing') : legacyPath
  const defaultPath = defaultBase + '.sqlite3'
  const path = config.databasePath ?? defaultPath
  if (typeof path !== 'string' || !path.trim()) throw Error('model-routing: databasePath must be a file path')
  if (!isAbsolute(path) && !path.startsWith('~/')) throw Error('model-routing: databasePath must be absolute or start with ~/')
  const databasePath = path.startsWith('~/') ? join(home, path.slice(2)) : resolve(path)

  let sources = []
  if (databasePath === defaultPath) {
    sources = [defaultBase + '.sqlite']
    if (defaultBase === join(directory, 'routing')) {
      sources.push(join(oldDirectory, 'routing.sqlite3'), join(oldDirectory, 'routing.sqlite'))
    }
  } else if (databasePath === join(oldDirectory, 'routing.sqlite3')) {
    sources = [join(oldDirectory, 'routing.sqlite')]
  }
  const previousPath = sources.find(source => statSync(source, { throwIfNoEntry: false }))
  return { databasePath, legacyPath, previousPath }
}

function transaction(db, action) {
  db.exec('BEGIN')
  try {
    const value = action()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function text(value) {
  return typeof value === 'string' ? value : null
}

function routeKey(row) {
  for (const pair of [row.dispatched, row.route, row.proposed]) {
    if (typeof pair?.provider === 'string' && typeof pair.model === 'string') return pair.provider + '/' + pair.model
  }
  return null
}

// Correlate parent-scope recommendations with the child start/turn rows that
// share their recommendationId. Newest recommendation first; each item reports
// the child lifecycle status derived from the start and latest turn rows.
function delegations(db, sessionId) {
  const scope = sessionId ? ' AND session_id = ?' : ''
  const args = sessionId ? [sessionId] : []
  const recommendations = db.prepare('SELECT recommendation_id AS recommendationId, time, payload FROM routing_events' +
    " WHERE kind = 'delegation-recommendation' AND recommendation_id IS NOT NULL" + scope +
    ' ORDER BY seq DESC LIMIT 50').all(...args)
  if (!recommendations.length) return []
  const marks = recommendations.map(() => '?').join(',')
  const children = db.prepare('SELECT recommendation_id AS recommendationId, kind, payload FROM routing_events' +
    " WHERE recommendation_id IN (" + marks + ") AND kind IN ('delegation-start', 'delegation-turn')" +
    ' ORDER BY seq ASC').all(...recommendations.map(r => r.recommendationId))
  const byId = new Map()
  for (const child of children) {
    let bucket = byId.get(child.recommendationId)
    if (!bucket) byId.set(child.recommendationId, bucket = { starts: [], turns: [] })
    const row = JSON.parse(child.payload)
    if (child.kind === 'delegation-start') bucket.starts.push(row)
    else bucket.turns.push(row)
  }
  return recommendations.map(rec => {
    const recommendation = JSON.parse(rec.payload)
    const bucket = byId.get(rec.recommendationId) ?? { starts: [], turns: [] }
    const start = bucket.starts.at(-1) ?? null
    const lastTurn = bucket.turns.at(-1) ?? null
    const status = lastTurn ? lastTurn.outcome : (start ? 'started' : 'recommended')
    return {
      recommendationId: rec.recommendationId,
      task: recommendation.task ?? null,
      summary: recommendation.summary ?? null,
      reason: recommendation.reason ?? null,
      route: recommendation.route ?? null,
      time: rec.time ?? recommendation.time ?? null,
      policyId: recommendation.policyId ?? null,
      status,
      childSessionId: start?.sessionId ?? lastTurn?.sessionId ?? null,
      requestedModel: start?.requested ?? null,
      turnCount: bucket.turns.length,
      lastOutcome: lastTurn?.outcome ?? null,
      lastTurnTime: lastTurn?.time ?? null,
    }
  })
}

async function importLegacy(db, file, insert) {
  let source
  try {
    source = await open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  try {
    const { size, mtimeMs } = await source.stat()
    const stamp = size + ':' + mtimeMs
    if (db.prepare('SELECT stamp FROM legacy_imports WHERE path = ?').get(file)?.stamp === stamp) return
    const batch = []
    function flush() {
      transaction(db, () => { for (const [row, id] of batch) insert(row, id) })
      batch.length = 0
    }
    if (size) {
      const input = source.createReadStream({ end: size - 1, autoClose: false })
      const lines = createInterface({ input, crlfDelay: Infinity })
      try {
        let lineNumber = 0
        for await (const line of lines) {
          lineNumber++
          let row
          try { row = JSON.parse(line) } catch { continue }
          if (typeof row?.kind !== 'string') continue
          const id = text(row.id) || 'legacy-' + createHash('sha256')
            .update(JSON.stringify([file, lineNumber, line])).digest('hex')
          batch.push([row, id])
          if (batch.length >= 500) flush()
        }
      } finally {
        lines.close()
        input.destroy()
      }
    }
    if (batch.length) flush()
    db.prepare('INSERT OR REPLACE INTO legacy_imports(path, stamp) VALUES (?, ?)').run(file, stamp)
  } finally {
    await source.close()
  }
}

// Publish a complete snapshot only if another opener has not already initialized the target.
async function upgradeDatabase(previous, file) {
  if (statSync(file, { throwIfNoEntry: false }) || !statSync(previous, { throwIfNoEntry: false })) return
  const staging = await mkdtemp(join(dirname(file), '.routing-upgrade-'))
  try {
    const snapshot = join(staging, 'snapshot.sqlite3')
    const source = new DatabaseSync(previous, { readOnly: true })
    try {
      await backup(source, snapshot)
    } finally {
      source.close()
    }
    await chmod(snapshot, 0o600)
    try {
      await link(snapshot, file)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

export async function openRoutingStore(databasePath, legacyPath, previousPath) {
  const file = resolve(databasePath)
  const legacy = resolve(legacyPath)
  if ([file, file + '-wal', file + '-shm', file + '-journal'].includes(legacy)) throw Error('databasePath overlaps logFile')
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  if (previousPath) await upgradeDatabase(previousPath, file)
  // SQLite inherits the database permissions for its WAL and shared-memory files.
  const handle = await open(file, 'a', 0o600)
  await handle.close()
  const db = new DatabaseSync(file)
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS routing_events (
        seq INTEGER PRIMARY KEY, event_id TEXT NOT NULL UNIQUE, time TEXT, session_id TEXT,
        kind TEXT NOT NULL, recommendation_id TEXT, total_tokens INTEGER, route_key TEXT, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_session ON routing_events(session_id, seq);
      CREATE INDEX IF NOT EXISTS events_session_kind ON routing_events(session_id, kind, seq);
      CREATE INDEX IF NOT EXISTS events_kind ON routing_events(kind, seq);
      CREATE INDEX IF NOT EXISTS events_recommendation ON routing_events(recommendation_id)
        WHERE kind = 'delegation-recommendation';
      CREATE INDEX IF NOT EXISTS events_recommendation_all ON routing_events(recommendation_id)
        WHERE recommendation_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS legacy_imports (path TEXT PRIMARY KEY, stamp TEXT NOT NULL);
    `)
    const statement = db.prepare(`INSERT INTO routing_events
      (event_id, time, session_id, kind, recommendation_id, total_tokens, route_key, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(event_id) DO NOTHING`)
    function insert(row, id = row.id) {
      statement.run(id, text(row.time), text(row.sessionId), row.kind, text(row.recommendationId),
        Number.isFinite(row.usage?.totalTokens) ? row.usage.totalTokens : null, routeKey(row), JSON.stringify(row))
    }
    await importLegacy(db, legacy, insert)
    const recommendation = db.prepare(`SELECT session_id AS parent, payload FROM routing_events
      WHERE recommendation_id = ? AND kind = 'delegation-recommendation' ORDER BY seq DESC LIMIT 1`)
    return {
      insert, close: () => db.close(),
      lookup(id) {
        const found = recommendation.get(id)
        if (!found?.parent) return null
        const { localOnly } = JSON.parse(found.payload)
        return typeof localOnly === 'boolean' ? { parent: found.parent, localOnly } : null
      },
      state({ sessionId, kinds = [], limit = 200, before } = {}) {
        const params = sessionId ? [sessionId] : []
        const conditions = sessionId ? ['session_id = ?'] : []
        const where = () => conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''
        // Keep counters and the page in one read snapshot, including across other Desktop processes.
        return transaction(db, () => {
          const totals = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(total_tokens),0) AS totalTokens, MAX(time) AS lastActivityAt FROM routing_events' + where()).get(...params)
          const groups = column => Object.fromEntries(db.prepare('SELECT ' + column + ' AS key, COUNT(*) AS n FROM routing_events' +
            where() + ' GROUP BY ' + column).all(...params).filter(r => r.key !== null).map(r => [r.key, r.n]))
          const summary = { ...totals, byKind: groups('kind'), byRoute: groups('route_key') }
          if (kinds.length) {
            conditions.push('kind IN (SELECT value FROM json_each(?))')
            params.push(JSON.stringify(kinds))
          }
          if (before != null) {
            conditions.push('seq < ?')
            params.push(before)
          }
          const page = db.prepare('SELECT seq, payload FROM routing_events' + where() + ' ORDER BY seq DESC LIMIT ?').all(...params, limit + 1)
          const hasMore = page.length > limit
          if (hasMore) page.pop()
          return { summary, rows: page.map(r => JSON.parse(r.payload)), nextCursor: hasMore ? page.at(-1).seq : null,
            delegations: delegations(db, sessionId) }
        })
      },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
