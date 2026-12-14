// Advisory only. The session projection is independent of optional trace capture.
const defaults = {
  workflow: { maxTokens: 100000000, maxDurationMinutes: 120, maxConcurrentAgents: 4, maxCostUsd: null },
  agent: { maxTokens: 20000000, maxModelCalls: 200, maxToolCalls: 300, maxDurationMinutes: 45, maxCostUsd: null },
  context: { warningTokens: 64000, handoffTokens: 100000 },
  budget: { warningRatio: .75, criticalRatio: .9 }
}
export function executionSettings(raw = {}) {
  const invalid = () => { throw Error('Invalid execution configuration') }
  function check(obj, keys) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) ||
        Object.keys(obj).some(k => !Object.hasOwn(keys,k))) invalid()
  }
  check(raw, { ...defaults, enabled:true, mode:true })
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean' ||
      raw.mode !== undefined && raw.mode !== 'advisory') invalid()
  const config = { enabled:raw.enabled ?? true, mode:'advisory' }
  for (const [group, fields] of Object.entries(defaults)) {
    if (raw[group] !== undefined) check(raw[group], fields)
    config[group] = { ...fields, ...raw[group] }
    for (const [key,n] of Object.entries(config[group])) {
      if (key === 'maxCostUsd' && n === null) continue
      if (!Number.isFinite(n) || n <= 0 || (group !== 'budget' && key !== 'maxCostUsd' && !Number.isSafeInteger(n))) invalid()
    }
  }
  if (config.context.warningTokens >= config.context.handoffTokens ||
      config.budget.warningRatio >= config.budget.criticalRatio || config.budget.criticalRatio > 1) invalid()
  return config
}

function counters() {
  return { failureWarnings:0, matchedSuccesses:0, calls:0, completed:0, tools:0, retries:0, tokens:0, input:0, output:0, cacheRead:0, cacheWrite:0,
    legacyCalls:0, missingUsage:0, unpriced:0, costs:{}, decisions:0, recommended:0, dispatches:0, messages:0 }
}
function assess(row, limits, config) {
  const signals = []
  const usd = (row.costs['USD provider'] ?? 0) + (row.costs['USD estimate'] ?? 0)
  for (const [key,value] of Object.entries({ maxTokens:row.tokens, maxModelCalls:row.calls,
    maxToolCalls:row.tools, maxDurationMinutes:row.durationMs/60000, maxCostUsd:usd,
    maxConcurrentAgents:row.activeChildren })) {
    if (!limits[key]) continue
    const ratio = value / limits[key]
    if (ratio >= config.budget.warningRatio) signals.push({ key, level:ratio >= 1 ? 'limit' :
      ratio >= config.budget.criticalRatio ? 'critical' : 'warning' })
  }
  if (limits.maxCostUsd && (row.unpriced || Object.keys(row.costs).some(k => !k.startsWith('USD '))))
    signals.push({ key:'costCoverage', level:'partial' })
  if (row.context >= config.context.warningTokens)
    signals.push({ key:'context', level:row.context >= config.context.handoffTokens ? 'handoff' : 'warning' })
  if (row.failureWarnings) signals.push({key:'failureLoop',level:'inspect'})
  if (row.repeat >= 3) signals.push({ key:'repeatedCall', level:'inspect' })
  row.signals = signals
}

export function workflowReport(db, profile, sid, canonical, run, config, now = Date.now()) {
  if (!config.enabled || !sid) return null
  const members = db.prepare(`SELECT s.sid,s.first_ms,s.last_ms FROM sessions s
    WHERE s.profile=? AND (s.sid=? OR (s.child=1 AND s.parent=?))
    AND s.version=(SELECT MAX(n.version) FROM sessions n WHERE n.profile=s.profile AND n.sid=s.sid)
    ORDER BY s.sid=? DESC,s.last_ms DESC LIMIT 66`).all(profile,sid,sid,sid)
  if (members[0]?.sid !== sid) return null
  const agents = [], total = counters(), intervals = []
  let truncated = members.length > 65, remaining = 20000, first = Infinity, last = 0
  const spans = db.prepare(`SELECT s.version,s.turn,s.kind,s.data,s.writer,s.first_ms,s.last_ms FROM spans s
    WHERE s.profile=? AND s.sid=? AND s.kind IN ('turn','model','tool','retry') AND ${canonical}
    ORDER BY s.first_ms DESC,s.pk DESC LIMIT ?`)
  for (const member of members.slice(0,65)) {
    if (!remaining) { truncated = true; break }
    const rows = spans.all(profile,member.sid,remaining+1)
    if (rows.length > remaining) { rows.pop(); truncated = true }
    remaining -= rows.length
    const a = { ...counters(), sid:member.sid, status:'unknown', context:null, peakContext:null, repeat:0, models:[] }
    // A missing end event on a disposed child cannot establish current concurrency.
    const current = now - member.last_ms <= 300000
    const runs = new Map()
    let latestTurn, latestTool
    let turnSeen = false, lastToolSeen = false
    for (const row of rows) {
      const d = JSON.parse(row.data)
      if (row.kind === 'turn' && member.sid !== sid && d.start != null) {
        const end = d.end ?? (current && row.writer === run ? now : member.last_ms)
        if (end > d.start) intervals.push([d.start,1],[end,-1])
      }
      if (row.kind === 'turn' && !turnSeen) {
        turnSeen = true
        latestTurn = row
        a.status = d.status ?? (current && row.writer === run && d.start != null ? 'open' : 'incomplete')
      }
      if (row.kind === 'retry') a.retries++
      if (row.kind === 'tool') {
        a.tools++
        const retired = Array.isArray(d.expiredRuns) ? d.expiredRuns.slice(0,128) : []
        if (Number.isSafeInteger(d.supersededRun)) retired.push(d.supersededRun)
        for (const seq of retired) {
          const key = JSON.stringify([row.version,row.turn,seq])
          runs.set(key,{superseded:true})
        }
        if (Number.isSafeInteger(d.failureRun)) {
          const key=JSON.stringify([row.version,row.turn,d.failureRun])
          if (d.matchedSuccess || !runs.has(key)) runs.set(key,{row,matched:d.matchedSuccess===true})
        }
        a.peakRepeat = Math.max(a.peakRepeat ?? 0,d.repeat ?? 0)
        if (!lastToolSeen) { latestTool=row; a.repeat = d.matchedSuccess ? 0 : d.repeat ?? 0; lastToolSeen = true }
        if (d.tool === 'select_subagent_model') { a.decisions++; if (d.recommendation) a.recommended++ }
        if (d.tool === 'subagent') a.dispatches++
        if (d.tool === 'send_message') a.messages++
      }
      if (row.kind !== 'model') continue
      a.calls++
      if (!d.executionVersion) a.legacyCalls++
      if (d.status === 'completed') a.completed++
      const m = d.reported ?? d.requested
      if (m?.model && !a.models.includes(m.model) && a.models.length < 8) a.models.push(m.model)
      const u = d.usage
      if (u?.totalTokens == null) a.missingUsage++
      else a.tokens += u.totalTokens
      for (const key of ['input','output','cacheRead','cacheWrite']) a[key] += u?.[key+'Tokens'] ?? 0
      if (u?.inputTokens != null) {
        const size = u.inputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0)
        a.context ??= size
        a.peakContext = Math.max(a.peakContext ?? 0,size)
      }
      if (d.cost) {
        const key = d.cost.currency+' '+d.cost.source
        a.costs[key] = (a.costs[key] ?? 0) + d.cost.amount
        total.costs[key] = (total.costs[key] ?? 0) + d.cost.amount
      } else a.unpriced++
    }
    const activeTurn = row => row && latestTurn && a.status === 'open' &&
      row.turn === latestTurn.turn && row.version === latestTurn.version
    if (!activeTurn(latestTool)) a.repeat = 0
    for (const {row,matched,superseded} of runs.values()) {
      if (superseded) continue
      if (matched) a.matchedSuccesses++
      else if (activeTurn(row)) a.failureWarnings++
    }
    first = Math.min(first,member.first_ms)
    const end = a.status === 'open' ? now : member.last_ms
    last = Math.max(last,end)
    a.durationMs = Math.max(0,end-member.first_ms)
    for (const key of Object.keys(total)) if (key !== 'costs') total[key] += a[key]
    assess(a,config.agent,config)
    agents.push(a)
  }
  total.durationMs = Math.max(0,last-first)
  total.activeChildren = agents.slice(1).filter(a => a.status === 'open').length
  let active = 0
  total.peakChildren = 0
  for (const [,delta] of intervals.sort((a,b)=>a[0]-b[0] || a[1]-b[1])) {
    active += delta
    total.peakChildren = Math.max(total.peakChildren,active)
  }
  assess(total,config.workflow,config)
  return { agents,total,truncated,asOf:now,through:Math.max(...members.map(m => m.last_ms)) }
}

// Only aggregate signals may reach a model. Never expose session IDs or raw span data.
export function advice(report) {
  if (!report) return null
  const { total,agents,truncated } = report
  return { available:true,truncated, limitedHistory:total.legacyCalls > 0, activeChildren:total.activeChildren, signals:total.signals,
    lead:agents[0].signals, childrenAtRisk:agents.slice(1).filter(a => a.signals.length).length,
    failureWarnings:total.failureWarnings, matchedSuccesses:total.matchedSuccesses,
    inspectLoops:agents.some(a => a.repeat >= 3 || a.failureWarnings > 0),
    pauseDelegation:total.signals.some(s => s.level === 'limit'),
    checkpoint:total.signals.some(s => ['critical','limit'].includes(s.level)) || agents.some(a => a.signals.some(s => ['critical','limit','handoff'].includes(s.level))) }
}
