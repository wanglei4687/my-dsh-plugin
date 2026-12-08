import { homedir } from 'node:os'
import { join, isAbsolute, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createCapture, identifier } from './capture.js'
import { createWriter } from './writer.js'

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
function projected(block, mode) {
  const raw = block?.values?.sessionStats
  if (!raw) return {mode:'history'}
  const summary = {mode, asOfSeq:block.asOfSeq}
  for (const k of ['turns','steps','llmMs','toolMs']) if (Number.isFinite(raw[k])) summary[k] = raw[k]
  return summary
}
export function apply(ctx, raw = {}) {
  if (raw.enabled === false) return
  const config = settings(raw, ctx.baseUrl), writer = createWriter(config)
  ctx.effect(() => () => writer.close(), 'observability: stop writer')
  const capture = createCapture(writer.push,writer.stats), global = {global:true}
  const observe = fn => (...args) => {
    try { fn(...args) } catch { writer.stats.invalid++ }
  }
  ctx.on('session/event',observe(capture.event),global)
  ctx.on('agent/assistant-stream',observe(capture.stream),global)
  ctx.on('tools/result',observe(capture.tool),global)
  ctx.on('agent/error',observe(data => capture.note(data,'agent/error')),global)
  const requestError = observe(data => capture.note(data,'agent/request-error'))
  ctx.on('agent/request-error',(data,next) => { requestError(data); return next() },{global:true,prepend:true})

  const frames = new WeakMap()
  ctx.inject(['sessionProjections'], sub => sub.effect(() => sub.sessionProjections.onEventChanged((session,changes,seq) => {
    const stats = changes.find(c => c.key === 'sessionStats')
    if (stats) frames.set(session,projected({asOfSeq:seq,values:{sessionStats:stats.val}},'live'))
  }), 'observability: projection changes'))
  async function summary(sid) {
    try {
      const live = ctx.sessions.get(sid), registry = ctx.get('sessionProjections')
      if (live && registry) return frames.get(live) ?? projected(registry.snapshot(live,['sessionStats']),'live')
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
            }
            return reply(200,result)
          } catch { return reply(503,{error:'History temporarily unavailable'}) }
        },
      }), 'observability: '+view)
    }
  })
}
