import { executionSettings, advice } from './execution.js'
import { homedir } from 'node:os'
import { join, isAbsolute, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createCapture, identifier } from './capture.js'
import { createWriter } from './writer.js'
import { createTraceCapture } from './capture-trace.js'
import { agentExecutionSettings, createAgentExecutionEvidence } from './agent-execution.js'
import { attachNativeAgentExecution } from './native-agent-execution.js'
import { agentTraceSettings, createAgentTrace, isTraceIdentifier } from './agent-trace.js'
import { attachNativeAgentTrace } from './native-agent-trace.js'
import { createTaskDiagnostics, exportTaskDiagnostics } from './task-diagnostics.js'

export const name = 'local-observability'
export const inject = ['sessions']
const defaultFile = '~/.dsh/dsh-observability/observability.sqlite3'
const day = 86400000

export function settings(raw, baseUrl = '') {
  const file = raw.databasePath ?? defaultFile
  if (typeof file !== 'string' || !(file.startsWith('~/') || isAbsolute(file))) throw Error('databasePath requires an absolute path or ~/')
  const retentionDays = raw.retentionDays ?? 30
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) throw Error('Invalid retentionDays')
  const profile = raw.profile ?? /\/profiles\/([^/]+)/.exec(baseUrl)?.[1] ?? 'desktop'
  if (!identifier(profile)) throw Error('Invalid profile')
  if (profile === '__legacy__' || profile === '~legacy') throw Error('Reserved profile')
  const pricing = (raw.pricing ?? []).map(r => {
    const since = Date.parse(r.effectiveFrom)
    if (!identifier(r.provider) || !identifier(r.model,true) || !/^[A-Z]{3}$/.test(r.currency) || !Number.isFinite(since))
      throw Error('Invalid pricing identity, currency or effectiveFrom')
    const rates = { input:r.input, output:r.output, cacheRead:r.cacheRead ?? r.input, cacheWrite:r.cacheWrite ?? r.input }
    if (!Object.values(rates).every(n => Number.isFinite(n) && n >= 0)) throw Error('Invalid price per million tokens')
    return { provider:r.provider, model:r.model, currency:r.currency, since, ...rates }
  }).sort((a,b) => b.since-a.since)
  return { databasePath:file.startsWith('~/') ? join(homedir(),file.slice(2)) : resolve(file), profile,retentionDays,pricing }
}

const traceDefaults = { queueSize:2048, batchSize:64, flushIntervalMs:250, retentionDays:30, budgetMiB:256,
  maxEventBytes:16384, staleSpanGraceMs:300000, exportEnabled:false }
function traceSettings(raw) {
  if (raw == null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid workflowTrace config')
  const integer = (key, low, high) => {
    const value = raw[key] ?? traceDefaults[key]
    if (!Number.isSafeInteger(value) || value < low || value > high) throw Error('Invalid workflowTrace.' + key)
    return value
  }
  const enabled = raw.enabled ?? false
  if (typeof enabled !== 'boolean') throw Error('Invalid workflowTrace.enabled')
  const exportEnabled = raw.exportEnabled ?? traceDefaults.exportEnabled
  if (typeof exportEnabled !== 'boolean' || exportEnabled) throw Error('Invalid workflowTrace.exportEnabled')
  const queueSize = integer('queueSize',64,65536)
  const batchSize = integer('batchSize',1,queueSize)
  const flushIntervalMs = integer('flushIntervalMs',10,600000)
  const retentionDays = integer('retentionDays',1,3650)
  const budgetMiB = integer('budgetMiB',16,1048576)
  const maxEventBytes = integer('maxEventBytes',1024,1048576)
  const staleSpanGraceMs = integer('staleSpanGraceMs',1000,86400000)
  const capture = raw.capture ?? {}
  if (typeof capture !== 'object' || Array.isArray(capture)) throw Error('Invalid workflowTrace.capture')
  const captureFlags = {}
  for (const key of ['toolArguments','rawPrompts','rawResponses']) {
    const value = capture[key] ?? false
    if (typeof value !== 'boolean') throw Error('Invalid workflowTrace.capture.' + key)
    captureFlags[key] = value
  }
  return { enabled, queueSize, batchSize, flushIntervalMs, retentionDays, budgetMiB, maxEventBytes,
    staleSpanGraceMs, exportEnabled, capture:captureFlags }
}
function version() {
  const roots = [import.meta.url, process.argv[1]]
  if (process.resourcesPath) roots.push(join(process.resourcesPath,'app.asar/dsh/index.js'))
  for (const root of roots) {
    if (!root) continue
    try { return createRequire(root)('@deepseek-ai/dsh-session/package.json').version } catch {}
  }
  return null
}
function queryOptions(url, view, retention) {
  const p = url.searchParams, now = Date.now()
  function number(key, fallback) {
    if (!p.has(key)) return fallback
    const value = p.get(key)
    if (!/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('Invalid ' + key)
    return Number(value)
  }
  const from = number('from',now-retention*day), to = number('to',now)
  const offset = number('offset',0), version = number('version',null)
  const sid = p.get('sessionId'), model = p.get('model')
  if (from>to || (sid !== null && !identifier(sid)) || (model !== null && !identifier(model,true)) ||
      (version !== null && (!sid || !version))) throw Error('Invalid filter')
  return {view,from,to,offset,version,sid,model}
}
function traceQuery(url, view) {
  const p = url.searchParams
  const limit = p.has('limit') ? Number(p.get('limit')) : 50
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid limit')
  const cursor = p.get('cursor') ?? undefined
  if (view === 'trace') {
    const traceId = p.get('traceId') ?? ''
    if (!/^[0-9a-f]{32}$/.test(traceId)) throw Error('Invalid traceId')
    return { view, traceId, cursor, limit }
  }
  const status = p.get('status') || undefined
  if (status && !['running','completed','failed','cancelled','incomplete'].includes(status)) throw Error('Invalid status')
  const sessionId = p.get('sessionId') || undefined
  if (sessionId && !identifier(sessionId)) throw Error('Invalid sessionId')
  const window = p.get('window') ?? '24h'
  let from = 0
  if (window !== 'all') {
    const m = /^(\d{1,4})(m|h|d)$/.exec(window)
    if (!m) throw Error('Invalid window')
    from = Date.now() - Number(m[1]) * (m[2] === 'm' ? 60000 : m[2] === 'h' ? 3600000 : 86400000)
  }
  return { view, from, to:Date.now(), status, sessionId, cursor, limit }
}
function agentTraceQuery(url) {
  const p = url.searchParams
  const nativeRunId = p.get('nativeRunId') ?? undefined
  const runId = p.get('runId') ?? undefined
  if (nativeRunId === undefined && runId === undefined) throw Error('Invalid filter')
  if (nativeRunId !== undefined && !isTraceIdentifier(nativeRunId)) throw Error('Invalid nativeRunId')
  if (runId !== undefined && !isTraceIdentifier(runId)) throw Error('Invalid runId')
  const limit = p.has('limit') ? Number(p.get('limit')) : 200
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw Error('Invalid limit')
  return {
    ...(nativeRunId === undefined ? {} : { nativeRunId }),
    ...(runId === undefined ? {} : { runId }),
    limit,
  }
}
// Labels reach the browser through JSON only; strip control characters and HTML
// delimiters so a future renderer can never treat stored text as markup.
function sanitize(value) {
  if (typeof value === 'string') return value.replace(/[\u0000-\u001f]/g, ' ').replace(/[<>]/g, '').slice(0, 300)
  if (Array.isArray(value)) return value.map(sanitize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k,v] of Object.entries(value)) out[k] = sanitize(v)
    return out
  }
  return value
}
function projected(block, mode) {
  const raw = block?.values?.sessionStats
  if (!raw) return {mode:'history'}
  const summary = {mode, asOfSeq:block.asOfSeq}
  for (const k of ['turns','steps','llmMs','toolMs']) if (Number.isFinite(raw[k])) summary[k] = raw[k]
  return summary
}
// A live estimate is independent of historical trace ingestion. Never copy the
// raw snapshot, which can contain sequence numbers and future private fields.
function liveContext(ctx, {sid, version, model}) {
  if (!sid || model) return null
  try {
    const session = ctx.sessions.get(sid)
    if (!session || (version != null && version !== session.header.version)) return null
    const value = ctx.get('context')?.inspect?.(session,{accounting:true})
    if (value?.then) { Promise.resolve(value).catch(() => {}); return null }
    if (!value) return null
    const { measuredAt, tokens, budget, mode, action, pruned, proposal } = value
    const count = n => Number.isSafeInteger(n) && n >= 0
    if (![measuredAt,tokens,budget,pruned].every(count) || !budget || !measuredAt || measuredAt > Date.now() ||
        !['observe','shadow','prune'].includes(mode) ||
        !['none','proposed','no-gain','unavailable','turn-unverified','blocked','pruned','unchanged','error'].includes(action)) return null
    const summary = { measuredAt, tokens, budget, mode, action, pruned }
    const usage = value.accounting
    if (count(usage?.pairs) && usage.pairs <= 32 && typeof usage.partial === 'boolean' &&
        count(usage.pages) && (usage.readTokens === null || count(usage.readTokens)) &&
        (usage.pairs ? Number.isSafeInteger(usage.reductionTokens) : usage.reductionTokens === null)) {
      summary.accounting = { pairs:usage.pairs, partial:usage.partial, reductionTokens:usage.reductionTokens,
        pages:usage.pages, readTokens:usage.readTokens }
    }
    if (count(value.reserve) && count(value.window) && value.window - value.reserve === budget)
      summary.reserve = value.reserve
    if (mode === 'shadow' && value.fallback === 'no-scoped-adapter') summary.previewOnly = true
    if (mode === 'shadow' && ['proposed','no-gain'].includes(action) &&
        count(proposal?.estimatedSavings) && typeof proposal.partial === 'boolean' &&
        Array.isArray(proposal.candidates) && proposal.candidates.length <= 32) {
      summary.preview = { savings: proposal.estimatedSavings, candidates: proposal.candidates.length, partial: proposal.partial }
    }
    return summary
  } catch { return null }
}

export function apply(ctx, raw = {}) {
  if (raw.enabled === false) return
  const traceConfig = traceSettings(raw.workflowTrace)
  const execution = executionSettings(raw.execution)
  const agentExecutionConfig = agentExecutionSettings(raw.agentExecution)
  const agentTraceConfig = agentTraceSettings(raw.agentTrace)
  const config = settings(raw, ctx.baseUrl), writer = createWriter({ ...config, execution, trace:traceConfig })
  if (typeof ctx.provide === 'function') ctx.effect(() => ctx.provide('taskDiagnostics', {
    create: createTaskDiagnostics,
    export: exportTaskDiagnostics,
  }), 'observability: owner-scoped managed task diagnostics')
  if (typeof ctx.provide === 'function') ctx.effect(() => ctx.provide('observabilityHealth', {
    async snapshot({provider,model,windowMinutes=60}={}) {
      if (!identifier(provider) || !identifier(model,true) || !Number.isInteger(windowMinutes) ||
          windowMinutes < 1 || windowMinutes > 1440) return null
      const to=Date.now()
      try { return await writer.query({view:'health',provider,model,from:to-windowMinutes*60000,to}) }
      catch { return null }
    }
  }), 'observability: recent provider health')
  // Aggregate usage advice reads only persisted workflow-trace events. It is
  // independent of execution monitoring and trace capture switches, and emits
  // counts only (no identifiers, model names, prompts, memory text or paths).
  ctx.inject(['tools'], sub => {
    if (!sub.tools?.register) return
    sub.effect(() => sub.tools.register({
      name:'usage_summary',
      description:'Read-only aggregate counts of Memory, Routing, Context and Model usage for a trailing window. Advisory only.',
      parameters:{type:'object',properties:{days:{type:'integer',minimum:1,maximum:3650,
        description:'Trailing window in days, default 30.'}},additionalProperties:false},
      output:{schema:{type:'object'},render:(_,value)=>[{type:'text',text:JSON.stringify(value)}]},
      isConcurrencySafe:()=>true,
      async execute(input) {
        const days = input?.days ?? 30
        if (!Number.isSafeInteger(days) || days < 1 || days > 3650) return { available:false, reason:'unavailable' }
        const to = Date.now(), from = to - days * day
        try { return { available:true, ...await writer.query({ view:'usage', from, to }) } }
        catch { return { available:false, reason:'unavailable' } }
      },
    }), 'observability: usage summary')
  })
  if (agentExecutionConfig.enabled) {
    const evidence = createAgentExecutionEvidence({ writer })
    if (typeof ctx.provide === 'function')
      ctx.effect(() => ctx.provide('agentExecutionEvidence', evidence), 'observability: agent execution evidence')
    ctx.effect(() => attachNativeAgentExecution(ctx, evidence), 'observability: native agent execution producer')
  }
  let agentTrace
  if (agentTraceConfig.enabled) {
    agentTrace = createAgentTrace()
    if (typeof ctx.provide === 'function') {
      ctx.effect(() => ctx.provide('agentTrace', Object.freeze({
        record: event => agentTrace.record(event),
        recordOverflow: (nativeRunId, count) => agentTrace.recordOverflow(nativeRunId, count),
        inspect: query => agentTrace.inspect(query),
      })), 'observability: agent trace')
    }
    ctx.effect(() => {
      const off = attachNativeAgentTrace(ctx, agentTrace)
      return () => {
        off()
        agentTrace.dispose()
      }
    }, 'observability: native agent trace lifecycle')
  }
  if (execution.enabled) {
    async function inspect(sid) {
      if (!identifier(sid)) return null
      return advice(await writer.query({ view:'execution',sid }))
    }
    if (typeof ctx.provide === 'function')
      ctx.effect(() => ctx.provide('workflowExecution', { inspect }), 'observability: workflow execution advice')
    ctx.inject(['tools'], sub => {
      if (!sub.tools?.register) return
      sub.effect(() => sub.tools.register({
        name:'workflow_status',
        description:'Check execution budget, repeated calls and handoff signals for this session before lengthy work. Advisory only.',
        parameters:{type:'object',properties:{},additionalProperties:false},
        output:{schema:{type:'object'},render:(_,value)=>[{type:'text',text:JSON.stringify(value)}]},
        isConcurrencySafe:()=>true,
        async execute(_,exec) {
          try { return await inspect(exec?.agent?.session?.id) ?? {available:false} }
          catch { return {available:false} }
        }
      }), 'observability: execution status')
    })
  }
  ctx.effect(() => () => writer.close(), 'observability: stop writer')
  const capture = createCapture(writer.push,writer.stats,execution.enabled), global = {global:true}
  const observe = fn => (...args) => {
    try { fn(...args) } catch { writer.stats.invalid++ }
  }
  ctx.on('session/event',observe(capture.event),global)
  ctx.on('agent/assistant-stream',observe(capture.stream),global)
  ctx.on('tools/result',observe(capture.tool),global)
  ctx.on('agent/error',observe(data => capture.note(data,'agent/error')),global)
  const requestError = observe(data => capture.note(data,'agent/request-error'))
  ctx.on('agent/request-error',(data,next) => { requestError(data); return next() },{global:true,prepend:true})
  const requestFinish = observe(capture.requestFinish)
  ctx.on('agent/request-finish',(data,next) => { requestFinish(data); return next() },{global:true,prepend:true})

  // Workflow trace is opt-in: with the switch off nothing is created or
  // subscribed, so ctx.get('workflowTrace') stays undefined for producers.
  let trace
  if (traceConfig.enabled) {
    trace = createTraceCapture(writer.pushTrace, writer.stats, traceConfig)
    const observeTrace = fn => (...args) => {
      try { fn(...args) } catch { writer.stats.trace.invalid++ }
    }
    const traceGlobal = { global:true }
    ctx.on('session/event', observeTrace(trace.sessionEvent), traceGlobal)
    ctx.on('agent/assistant-stream', observeTrace(trace.stream), traceGlobal)
    ctx.on('subagent/start', observeTrace(trace.subagentStart), traceGlobal)
    ctx.on('subagent/end', observeTrace(trace.subagentEnd), traceGlobal)
    ctx.effect(() => ctx.provide('workflowTrace', { ingest:event => trace.ingest(event) }),
      'observability: workflow trace ingest')
  }

  const frames = new WeakMap()
  ctx.inject(['sessionProjections'], sub => sub.effect(() => sub.sessionProjections.onEventChanged((session,changes,seq) => {
    const stats = changes.find(c => c.key === 'sessionStats')
    if (stats) frames.set(session,projected({asOfSeq:seq,values:{sessionStats:stats.val}},'live'))
  }), 'observability: projection changes'))
  async function summary(sid) {
    try {
      const live = ctx.sessions.get(sid), registry = ctx.get('sessionProjections')
      if (live && registry) return frames.get(live) ?? projected(registry.getProjections(live,['sessionStats']),'live')
      const cache = ctx.get('sessionProjectionCache')
      if (cache) {
        const records = await ctx.get('sessionQuery')?.listSessions()
        const header = records?.find(r => r.header.id === sid)?.header
        if (header) return projected(cache.cachedSnapshot(header,['sessionStats']),'checkpoint')
      }
    } catch { /* The SQL history remains available without a host projection. */ }
    return { mode:'history' }
  }
  // Resolve session titles through the optional host sessionQuery service.
  // Sessions without metadata stay identified by ID only.
  async function sessionTitles(ids) {
    const titles = Object.create(null)
    if (!ids.length) return titles
    let sq
    try { sq = ctx.get('sessionQuery') } catch { /* optional service */ }
    if (typeof sq?.readTitleSnapshots !== 'function') return titles
    for (let i = 0; i < ids.length; i += 100) {
      try {
        const results = await sq.readTitleSnapshots(ids.slice(i, i + 100))
        for (const r of results ?? []) {
          if (r?.status !== 'fulfilled') continue
          const title = r.value?.title?.title
          if (typeof title === 'string' && title.trim()) titles[r.sessionId] = title
        }
      } catch { /* Missing titles leave sessions identified by ID only. */ }
    }
    return titles
  }

  const hostVersion = version()
  ctx.inject(['webServer'], sub => {
    if (agentTraceConfig.enabled) {
      sub.effect(() => sub.webServer.register({
        kind:'exact', path:'/observability/agent-trace', auth:'required',
        handler:async (req,res,peer) => {
          function reply(code,body) {
            res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
            res.end(JSON.stringify(sanitize(body)))
          }
          if (peer?.principal?.kind !== 'owner') return reply(403,{error:'Owner access required'})
          if (req.method !== 'GET') return reply(405,{error:'GET required'})
          let query
          try { query = agentTraceQuery(new URL(req.url,'http://localhost')) }
          catch { return reply(400,{error:'Invalid filters'}) }
          try {
            const result = await agentTrace.inspect(query)
            if (!result?.available) return reply(404,{error:'Trace not found'})
            return reply(200,result)
          } catch { return reply(503,{error:'Trace temporarily unavailable'}) }
        },
      }), 'observability: agent-trace')
    }
    if (traceConfig.enabled) for (const view of ['traces','trace']) {
      sub.effect(() => sub.webServer.register({
        kind:'exact', path:'/observability/'+view, auth:'required',
        handler:async (req,res,peer) => {
          function reply(code,body) {
            res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
            res.end(JSON.stringify(sanitize(body)))
          }
          if (peer?.principal?.kind !== 'owner') return reply(403,{error:'Owner access required'})
          if (req.method !== 'GET') return reply(405,{error:'GET required'})
          let options
          try { options = traceQuery(new URL(req.url,'http://localhost'),view) }
          catch { return reply(400,{error:'Invalid filters'}) }
          try {
            const result = await writer.query(options)
            if (!result) return reply(404,{error:'Trace not found'})
            if (view === 'traces') return reply(200,result)
            // TraceDetail per contract §8: { trace, spans[], coverage, events }.
            const { spans = [], events = [], coverage, more, moreSpans, nextCursor, ...trace } = result
            return reply(200,{ trace, spans, coverage, events, more, moreSpans, nextCursor })
          } catch { return reply(503,{error:'Trace temporarily unavailable'}) }
        },
      }), 'observability: '+view)
    }
    for (const view of ['overview','timeline','status']) {
      sub.effect(() => sub.webServer.register({
        kind:'exact', path:'/observability/'+view, auth:'required',
        handler:async (req,res,peer) => {
          function reply(code,body) {
            res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'})
            res.end(JSON.stringify(body))
          }
          if (peer?.principal?.kind !== 'owner') return reply(403,{error:'Owner access required'})
          if (req.method !== 'GET') return reply(405,{error:'GET required'})
          if (view === 'status') return reply(200,{ ...writer.status(), databasePath:config.databasePath,
            profile:config.profile, retentionDays:config.retentionDays, hostVersion })
          let options
          try { options = queryOptions(new URL(req.url,'http://localhost'),view,config.retentionDays) }
          catch { return reply(400,{error:'Invalid filters'}) }
          try {
            const result = await writer.query(options)
            if (view === 'timeline') {
              if (options.sid) result.host = await summary(options.sid)
              const ids = new Set()
              for (const r of result.rows ?? []) {
                if (r.sid) ids.add(r.sid)
                if (r.parent) ids.add(r.parent)
                if (r.related?.sid) ids.add(r.related.sid)
                for (const e of r.expansions ?? []) if (e.sid) ids.add(e.sid)
              }
              for (const c of result.children ?? []) if (c.sid) ids.add(c.sid)
              result.sessionTitles = await sessionTitles([...ids])
              if (options.sid && !options.model) result.liveContext = liveContext(ctx,options)
            }
            return reply(200,result)
          } catch { return reply(503,{error:'History temporarily unavailable'}) }
        },
      }), 'observability: '+view)
    }
  })
}
