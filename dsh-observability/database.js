import { DatabaseSync } from 'node:sqlite'
import { closeSync, mkdirSync, openSync } from 'node:fs'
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

export function openDatabase({ databasePath, profile, retentionDays, pricing }, run) {
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 })
  closeSync(openSync(databasePath, 'a', 0o600))
  const db = new DatabaseSync(databasePath)
  try {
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
    const session = db.prepare(`INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(profile,sid,version)
      DO UPDATE SET last_ms=max(last_ms,excluded.last_ms),first_ms=min(first_ms,excluded.first_ms)`)
    const seen = db.prepare('SELECT 1 FROM events WHERE profile=? AND sid=? AND version=? AND source=? AND seq=?')
    const mark = db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)')
    const span = db.prepare(`INSERT INTO spans(profile,sid,version,kind,id,turn,step,first_ms,last_ms,writer,data)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(profile,sid,version,kind,id) DO UPDATE SET
      first_ms=min(first_ms,excluded.first_ms),last_ms=max(last_ms,excluded.last_ms),
      writer=excluded.writer,data=json_patch(data,excluded.data) RETURNING pk`)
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
          const {pk} = span.get(...key, kind, id, row.turn ?? null, row.step ?? null, time, time, run, JSON.stringify(patch))
          mark.run(...key, source, seq, pk)
          if (patch.recommendation) link.run(pk, kind === 'delegation' ? 'child' : 'recommendation', patch.recommendation)
        }
      })
      return { unknown, duplicate }
    }

    // Expire complete turns as a group. Foreign keys retire their events and evidence.
    function prune(now = Date.now()) {
      const before = now - retentionDays * 86400000
      return transaction(db, () => {
        const removed = db.prepare(`DELETE FROM spans WHERE pk IN (
          SELECT s.pk FROM spans s WHERE s.profile=? AND s.last_ms < ? AND NOT EXISTS (
            SELECT 1 FROM spans t WHERE t.profile=s.profile AND t.sid=s.sid AND t.version=s.version
            AND t.turn=s.turn AND t.last_ms>=?) LIMIT 2048)`).run(profile, before, before).changes
        db.prepare(`DELETE FROM sessions WHERE profile=? AND last_ms < ? AND NOT EXISTS (
          SELECT 1 FROM spans s WHERE s.profile=sessions.profile AND s.sid=sessions.sid AND s.version=sessions.version)`).run(profile,before)
        return removed
      })
    }
    // A migrated format can recycle seq. Prefer the newer format only inside
    // its observed interval; archived versions remain individually selectable.
    const canonical = `NOT EXISTS (SELECT 1 FROM sessions n WHERE n.profile=s.profile AND n.sid=s.sid
      AND n.version>s.version AND s.last_ms BETWEEN n.first_ms AND n.last_ms)`
    const modelExpr = "coalesce(json_extract(s.data,'$.reported.model'),json_extract(s.data,'$.requested.model'))"
    const duration = d => d.start != null && d.end >= d.start ? d.end - d.start : null
    function overview({from, to, model}) {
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
      for (const r of db.prepare("SELECT s.sid,s.version,s.turn,s.data,"+modelExpr+" AS model FROM spans s WHERE s.kind='model' AND "+where).iterate(...params)) {
        const d = JSON.parse(r.data)
        // Collect the turn's first model chunk before the optional model filter,
        // so "whole turn first chunk" still means the turn's first chunk.
        if (d.start != null && Number.isFinite(d.firstChunkMs)) {
          const key = r.sid+'|'+r.version+'|'+r.turn, at = d.start + d.firstChunkMs
          if (!firstChunks.has(key) || at < firstChunks.get(key)) firstChunks.set(key, at)
        }
        if (r.model) models.add(r.model)
        if (model && model !== r.model) continue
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
      for (const r of db.prepare("SELECT s.data FROM spans s WHERE s.kind='tool' AND "+where).iterate(...params)) {
        const d = JSON.parse(r.data)
        if (!d.decisionCost) continue
        decisionCostSamples++
        const key = d.decisionCost.currency + ' ' + d.decisionCost.source
        decisionCosts.set(key,(decisionCosts.get(key) ?? 0) + d.decisionCost.amount)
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
      return { turns, attempts, usageKnown, costKnown, tokens, inputKnown, outputKnown, totalKnown,
        costs: Object.fromEntries(costs), errorRate: denominator ? turns.error / denominator : null,
        turnSamples: turnStats.samples, turnP50: turnStats.p50, turnP95: turnStats.p95,
        modelCalls: stats(modelLatencies), firstChunk: stats(firstChunkLatencies),
        visibleText: stats(visibleTextLatencies), turnFirstChunk: stats(turnFirstLatencies),
        decisionCost: Object.fromEntries(decisionCosts), decisionCostSamples, models: [...models].sort() }
    }
    function rows(query) {
      const {sid,version,from,to,model,offset} = query
      const args = [profile,from,to]
      const where = ['s.profile=?', 's.last_ms BETWEEN ? AND ?']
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
        const d = JSON.parse(r.data)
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
    function query(options) {
      db.exec('BEGIN')
      try {
        const data = options.view === 'overview' ? overview(options) : rows(options)
        return { ...data, coverage:coverage.get(profile) }
      } finally { db.exec('COMMIT') }
    }
    return { write, prune, query, close:() => db.close() }
  } catch (error) { db.close(); throw error }
}
