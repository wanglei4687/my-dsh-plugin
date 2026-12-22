import { acceptance, verdictWeight } from './feedback.js'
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
  const recommendations = db.prepare('SELECT recommendation_id AS recommendationId, event_id AS eventId, time, payload FROM routing_events' +
    " WHERE kind = 'delegation-recommendation'" + scope +
    ' ORDER BY seq DESC LIMIT 50').all(...args)
  if (!recommendations.length) return []
  const ids = recommendations.map(r => r.recommendationId).filter(id => id != null)
  const byId = new Map()
  if (ids.length) {
    const marks = ids.map(() => '?').join(',')
    const children = db.prepare('SELECT recommendation_id AS recommendationId, kind, payload FROM routing_events' +
      " WHERE recommendation_id IN (" + marks + ") AND kind IN ('delegation-start', 'delegation-turn', 'delegation-outcome', 'delegation-executed')" +
      ' ORDER BY seq ASC').all(...ids)
    for (const child of children) {
      let bucket = byId.get(child.recommendationId)
      if (!bucket) byId.set(child.recommendationId, bucket = { starts: [], turns: [], outcomes: [] })
      const row = JSON.parse(child.payload)
      if (child.kind === 'delegation-start') bucket.starts.push(row)
      else if (child.kind === 'delegation-turn') bucket.turns.push(row)
      else if (child.kind === 'delegation-executed') bucket.executed = row.executed
      else bucket.outcomes.push(row)
    }
  }
  return recommendations.map(rec => {
    const recommendation = JSON.parse(rec.payload)
    const bucket = byId.get(rec.recommendationId) ?? { starts: [], turns: [], outcomes: [] }
    const start = bucket.starts.at(-1) ?? null
    const lastTurn = bucket.turns.at(-1) ?? null
    const lastVerdict = bucket.outcomes.at(-1) ?? null
    const status = rec.recommendationId == null ? 'not-delegated'
      : (lastTurn ? lastTurn.outcome : (start ? 'started' : 'recommended'))
    return {
      eventId: rec.eventId,
      recommendationId: rec.recommendationId,
      task: recommendation.task ?? null,
      ...(recommendation.requestTask !== undefined ? { requestTask: recommendation.requestTask } : {}),
      summary: recommendation.summary ?? null,
      ...(recommendation.editScope ? { editScope: recommendation.editScope, editScopeSource: recommendation.editScopeSource } : {}),
      reason: recommendation.reason ?? null,
      route: recommendation.route ?? null,
      ...(Object.hasOwn(recommendation, 'agentRoute') ? {
        agentRoute: recommendation.agentRoute,
        requestedAgent: recommendation.requestedAgent ?? null,
        selectedAgent: recommendation.selectedAgent ?? null,
        selectedModel: recommendation.selectedModel ?? null,
        runtime: recommendation.runtime ?? null,
        capability: recommendation.capability ?? null,
        effort: recommendation.effort ?? null,
        preferredAgentStatus: recommendation.preferredAgentStatus ?? null,
        fallbackUsed: recommendation.fallbackUsed ?? false,
        agentRequestMode: recommendation.agentRequestMode ?? null,
      } : {}),
      ...(recommendation.v2 ? { v2: recommendation.v2 } : {}),
      executed: bucket.executed ?? null,
      rejected: recommendation.rejected ?? [],
      requestedModel: recommendation.requestedModel ?? null,
      requestMode: Object.hasOwn(recommendation, 'requestMode') ? recommendation.requestMode : 'Unknown',
      pinStatus: recommendation.pinStatus ?? null,
      selection: recommendation.selection ?? null,
      // R2 locality diagnostics, read from the single persisted decision snapshot.
      // A field absent from a legacy row is 'Unknown'; a present-but-null value
      // (e.g. a root session with no inherited restriction) stays null.
      requestLocalityRequirement: Object.hasOwn(recommendation, 'requestLocalityRequirement') ? recommendation.requestLocalityRequirement : 'Unknown',
      inheritanceReason: Object.hasOwn(recommendation, 'inheritanceReason') ? recommendation.inheritanceReason : 'Unknown',
      inheritanceSource: Object.hasOwn(recommendation, 'inheritanceSource') ? recommendation.inheritanceSource : 'Unknown',
      inheritedLocalityRequirement: Object.hasOwn(recommendation, 'inheritedLocalityRequirement') ? recommendation.inheritedLocalityRequirement : 'Unknown',
      executionState: Object.hasOwn(recommendation, 'executionState') ? recommendation.executionState : 'Unknown',
      diagnostics: Object.hasOwn(recommendation, 'diagnostics') ? recommendation.diagnostics
        : Object.hasOwn(recommendation, 'executionState') ? recommendation.executionState : 'Unknown',
      time: rec.time ?? recommendation.time ?? null,
      policyId: recommendation.policyId ?? null,
      toolCallId: recommendation.toolCallId ?? null,
      decisionCostUsd: Number.isFinite(recommendation.decisionCostUsd) ? recommendation.decisionCostUsd : null,
      status,
      childSessionId: start?.sessionId ?? lastTurn?.sessionId ?? null,
      childRequestedModel: start?.requested ?? null,
      verdict: lastVerdict?.verdict ?? null,
      verdictAt: lastVerdict?.at ?? null,
      turnCount: bucket.turns.length,
      lastOutcome: lastTurn?.outcome ?? null,
      lastTurnTime: lastTurn?.time ?? null,
    }
  })
}

// Aggregate the latest recorded verdict per delegation into per-task acceptance
// samples. A later outcome supersedes an earlier one for the same recommendation.
function taskOutcomes(db, sessionId) {
  const scope = sessionId ? ' AND r.session_id = ?' : ''
  const args = sessionId ? [sessionId] : []
  const rows = db.prepare('SELECT o.recommendation_id AS recommendationId, o.payload AS outcomePayload, r.payload AS recPayload' +
    " FROM routing_events o JOIN routing_events r ON r.recommendation_id = o.recommendation_id AND r.kind = 'delegation-recommendation'" +
    " WHERE o.kind = 'delegation-outcome'" + scope + ' ORDER BY o.seq ASC').all(...args)
  const latest = new Map()
  for (const row of rows) {
    const outcome = JSON.parse(row.outcomePayload)
    const rec = JSON.parse(row.recPayload)
    latest.set(row.recommendationId, { task: rec.task ?? 'unknown', verdict: outcome.verdict })
  }
  const byTask = new Map()
  for (const { task, verdict } of latest.values()) {
    let bucket = byTask.get(task)
    if (!bucket) byTask.set(task, bucket = { samples: 0, accepted: 0 })
    bucket.samples++
    if (verdict === 'accepted') bucket.accepted++
  }
  return Object.fromEntries([...byTask].map(([task, bucket]) =>
    [task, { samples: bucket.samples, accepted: bucket.accepted, acceptRate: bucket.samples ? bucket.accepted / bucket.samples : 0 }]))
}

export function evidenceQueries(db) {
  // SQLite takes the bare turn column from the row with the largest seq
  // in each group. Two groups already prove attribution is ambiguous.
  const executions = db.prepare(`SELECT session_id AS child,
    json_extract(payload,'$.sessionVersion') AS version,
    json_extract(payload,'$.executed.provider') AS provider,
    json_extract(payload,'$.executed.model') AS model, json_extract(payload,'$.revision') AS revision,
    json_extract(payload,'$.turn') AS turn, MAX(seq) AS lastSeq
    FROM routing_events WHERE kind='delegation-executed' AND recommendation_id=? AND seq<?
    GROUP BY child,version,provider,model,revision LIMIT 2`)
  const complete = db.prepare(`SELECT seq,session_id AS child,json_extract(payload,'$.sessionVersion') AS version,
    json_extract(payload,'$.turn') AS turn,json_extract(payload,'$.outcome') AS status
    FROM routing_events WHERE kind='delegation-turn' AND recommendation_id=? AND seq<? ORDER BY seq DESC LIMIT 1`)
  return (id,cutoff) => {
    const rows = executions.all(id,cutoff)
    if (!rows.length) return {reason:'missingExecution'}
    if (rows.length !== 1) return {reason:'ambiguousExecution'}
    const { child,version,provider,model,revision,turn,lastSeq } = rows[0]
    if (!child || !provider || !model) return {reason:'missingExecution'}
    const endpoint = {provider,model,revision}
    const end = complete.get(id,cutoff)
    if (!end || end.seq <= lastSeq || end.status !== 'completed') return {endpoint,reason:'incomplete'}
    if (end.child !== child || end.version !== version || (turn != null && turn !== end.turn)) {
      return {endpoint,reason:'mismatchedCompletion'}
    }
    return {endpoint}
  }
}

function recentFeedback(db, evidence, sessionId) {
  const feedback = Object.create(null)
  const scope = sessionId ? ' AND session_id=?' : ''
  const outcomes = db.prepare("SELECT seq,recommendation_id AS id,time,payload FROM routing_events WHERE kind='delegation-outcome'" +
    scope + ' ORDER BY seq DESC LIMIT 256').all(...(sessionId ? [sessionId] : []))
  const rec = db.prepare(`SELECT COALESCE(json_extract(payload,'$.v2.profile.task'),json_extract(payload,'$.task')) AS task
    FROM routing_events WHERE kind='delegation-recommendation' AND recommendation_id=? ORDER BY seq DESC LIMIT 1`)
  const seen = new Set()
  for (const o of outcomes) {
    if (seen.has(o.id)) continue
    seen.add(o.id)
    const {endpoint,reason} = evidence(o.id,o.seq)
    if (reason) continue
    const r = rec.get(o.id)
    if (!r) continue
    const task = r.task
    const {provider,model,revision} = endpoint
    const bucket = feedback[provider + '/' + model] ??= []
    const at = Date.parse(o.time), verdict = JSON.parse(o.payload).verdict
    if (Number.isFinite(at) && ['accepted','rework'].includes(verdict)) bucket.push({ task, revision, at, verdict })
  }
  return feedback
}

// Bound history reads on the routing path. Only source-confirmed, unambiguous
// child execution can receive owner feedback. Later edits supersede a verdict.
function routingFacts(db, sessionId, project, pool) {
  const endpoints = Object.create(null)
  const recentCalls = db.prepare(`SELECT time, payload FROM routing_events
    WHERE kind IN ('shadow','delegation-call','auxiliary') AND
    COALESCE(json_extract(payload,'$.dispatched.provider'),json_extract(payload,'$.requested.provider'))=? AND
    COALESCE(json_extract(payload,'$.dispatched.model'),json_extract(payload,'$.requested.model'))=?
    ORDER BY seq DESC LIMIT 32`)
  const calls = pool.flatMap(r => recentCalls.all(r.provider,r.model))
  for (const item of calls) {
    const row = JSON.parse(item.payload)
    const route = row.dispatched ?? row.requested
    if (!route?.provider || !route.model || !['stop','max-tokens','tool-calls','error'].includes(row.outcome)) continue
    const id = route.provider + '/' + route.model
    const stats = endpoints[id] ??= { calls: 0, ok: 0, duration: 0, timed: 0 }
    if (!stats.calls && (row.httpStatus === 429 || row.httpStatus >= 500 && row.httpStatus < 600)) stats.failureAt = Date.parse(item.time)
    stats.calls++
    if (row.outcome !== 'error') {
      stats.ok++
      if (Number.isFinite(row.elapsedMs)) { stats.duration += row.elapsedMs; stats.timed++ }
    }
    stats.latencyMs = stats.timed ? stats.duration / stats.timed : null
  }
  const evidence = evidenceQueries(db)
  const feedback = recentFeedback(db, evidence)
  let previous = null
  if (sessionId) {
    const latest = db.prepare(`SELECT payload,recommendation_id AS id FROM routing_events WHERE session_id=?
      AND kind='delegation-recommendation' ORDER BY seq DESC LIMIT 1`).get(sessionId)
    if (latest) {
      const r = JSON.parse(latest.payload)
      if ((r.v2?.profile?.project ?? null) === (project ?? null)) {
        const {endpoint} = evidence(latest.id, Number.MAX_SAFE_INTEGER)
        const verdict = db.prepare("SELECT seq,payload FROM routing_events WHERE kind='delegation-outcome' AND recommendation_id=? ORDER BY seq DESC LIMIT 1").get(latest.id)
        previous = { task: r.v2?.profile?.task ?? r.task, route: r.route,
          executed: endpoint ?? null,
          verdict: verdict && endpoint && !evidence(latest.id, verdict.seq).reason ? JSON.parse(verdict.payload).verdict : null }
      }
    }
  }
  return { endpoints, feedback, previous }
}

// Denominator includes recommendations without executions or verdicts. Keep
// the diagnostic independent of the paginated event list and legacy raw totals.
function feedbackCoverage(db,sessionId,halfLifeDays) {
  const recent = db.prepare(`SELECT recommendation_id AS id,
    coalesce(json_extract(payload,'$.v2.profile.task'),json_extract(payload,'$.task')) AS task
    FROM routing_events WHERE kind='delegation-recommendation' AND recommendation_id IS NOT NULL
      AND json_extract(payload,'$.route.model') IS NOT NULL
      ${sessionId ? 'AND session_id=?' : ''} ORDER BY seq DESC LIMIT 128`).all(...(sessionId?[sessionId]:[]))
  const last = db.prepare(`SELECT seq,time,json_extract(payload,'$.verdict') AS verdict FROM routing_events
    WHERE recommendation_id=? AND kind='delegation-outcome' ORDER BY seq DESC LIMIT 1`)
  const evidence = evidenceQueries(db)
  const groups = new Map(), now = Date.now()
  for (const {id,task} of recent) {
    const name = task ?? 'unknown'
    const row = groups.get(name) ?? {task:name,recommended:0,judged:0,accepted:0,weight:0}
    groups.set(name,row)
    row.recommended++
    const outcome = last.get(id)
    if (!outcome || !['accepted','rework'].includes(outcome.verdict) || evidence(id,outcome.seq).reason) continue
    row.judged++
    if (outcome.verdict === 'accepted') row.accepted++
    row.weight += verdictWeight(outcome.time,now,halfLifeDays)
  }
  return [...groups.values()].map(row=>({...row,coverage:row.judged/row.recommended,
    wilson95:acceptance(row.accepted,row.judged).wilson95}))
}

function learningSummary(db, sessionId) {
  const evidence = evidenceQueries(db)
  const feedback = recentFeedback(db, evidence, sessionId)
  const rows = new Map()
  for (const [endpoint, samples] of Object.entries(feedback)) {
    for (const sample of samples) {
      const key = JSON.stringify([endpoint,sample.revision,sample.task])
      const row = rows.get(key) ?? { endpoint, revision: sample.revision, task: sample.task, samples: 0, accepted: 0 }
      row.samples++
      if (sample.verdict === 'accepted') row.accepted++
      rows.set(key,row)
    }
  }
  return [...rows.values()]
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
      CREATE INDEX IF NOT EXISTS events_observed_endpoint ON routing_events(
        COALESCE(json_extract(payload,'$.dispatched.provider'),json_extract(payload,'$.requested.provider')),
        COALESCE(json_extract(payload,'$.dispatched.model'),json_extract(payload,'$.requested.model')),seq)
        WHERE kind IN ('shadow','delegation-call','auxiliary');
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
    const recommendationCandidatesStmt = db.prepare(`SELECT session_id AS parent, seq, payload FROM routing_events
      WHERE recommendation_id = ? AND kind = 'delegation-recommendation' ORDER BY seq DESC LIMIT ?`)
    return {
      insert, close: () => db.close(),
      facts: (sessionId, project, pool) => transaction(db, () => routingFacts(db, sessionId, project, pool)),
      priorWork(sid,workId,task,localOnly,route) {
        if (!sid || !workId || !route) return null
        const match = db.prepare(`SELECT recommendation_id AS id,payload FROM routing_events
          WHERE session_id=? AND kind='delegation-recommendation'
          ORDER BY seq DESC LIMIT 64`).all(sid).find(row => JSON.parse(row.payload).workId === workId)
        if (!match?.id) return null
        const prior = JSON.parse(match.payload)
        if (prior.task !== task || prior.localOnly !== localOnly || prior.route?.provider !== route.provider ||
            prior.route?.model !== route.model) return null
        const links = db.prepare(`SELECT DISTINCT session_id AS child,json_extract(payload,'$.parentSessionId') AS parent,
          json_extract(payload,'$.executed.provider') AS provider,json_extract(payload,'$.executed.model') AS model
          FROM routing_events WHERE recommendation_id=? AND kind='delegation-executed' LIMIT 2`).all(match.id)
        if (links.length !== 1 || !links[0].child || links[0].parent !== sid ||
            links[0].provider !== route.provider || links[0].model !== route.model) return null
        return { recommendationId:match.id, action:'check-existing-child-before-dispatch' }
      },
      lookup(id) {
        const found = recommendation.get(id)
        if (!found?.parent) return null
        const { localOnly } = JSON.parse(found.payload)
        return typeof localOnly === 'boolean' ? { parent: found.parent, localOnly } : null
      },
      recommendationById(id) {
        const found = recommendation.get(id)
        return found?.parent ? { sessionId: found.parent, recommendationId: id } : null
      },
      agentReviewFacts() {
        const rows = db.prepare(`SELECT o.recommendation_id AS recommendationId,o.seq,o.time,o.payload AS outcomePayload,
          r.payload AS recommendationPayload FROM routing_events o JOIN routing_events r
          ON r.recommendation_id=o.recommendation_id AND r.kind='delegation-recommendation'
          WHERE o.kind='delegation-outcome' ORDER BY o.seq ASC`).all()
        const latest = new Map()
        for (const row of rows) {
          try {
            const outcome = JSON.parse(row.outcomePayload)
            const recommendation = JSON.parse(row.recommendationPayload)
            const agentRoute = recommendation.agentRoute
            if (!agentRoute?.agentId || !['accepted', 'rework'].includes(outcome.verdict)) continue
            latest.set(row.recommendationId, {
              recommendationId: row.recommendationId,
              verdict: outcome.verdict,
              at: outcome.at ?? row.time,
              task: recommendation.task ?? 'unknown',
              agentId: agentRoute.agentId,
              runtime: agentRoute.runtime ?? null,
              model: agentRoute.model ?? null,
              revision: agentRoute.revision ?? 'default',
              sessionId: recommendation.sessionId ?? null,
            })
          } catch { /* ignore malformed historical rows */ }
        }
        return [...latest.values()]
      },
      recommendationCandidates(id, limit = 8) {
        if (typeof id !== 'string' || !id) return []
        const bounded = Number.isSafeInteger(limit) && limit >= 1 && limit <= 32 ? limit : 8
        return recommendationCandidatesStmt.all(id, bounded).map(row => ({
          sessionId: row.parent, seq: row.seq, payload: row.payload,
        }))
      },
      state({ sessionId, kinds = [], limit = 200, before, halfLifeDays = 30 } = {}) {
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
          return { summary, rows: page.map(r => { const row = JSON.parse(r.payload); delete row.replay; delete row.agentReplay; return row }), nextCursor: hasMore ? page.at(-1).seq : null,
            feedbackCoverage:feedbackCoverage(db,sessionId,halfLifeDays),
            learning: learningSummary(db, sessionId), delegations: delegations(db, sessionId), taskOutcomes: taskOutcomes(db, sessionId) }
        })
      },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
