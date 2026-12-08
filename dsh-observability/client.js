// Browser entry loaded by the DSH Web surface (also embedded in Desktop).
window.__ModuleLoader__.load({
  id: '@local/dsh-observability',
  factory(require) {
    const React = require('react')
    const { createElement:h, useState, useEffect } = React
    const NS = 'dsh-observability'
    const en = {
      ui_first_chunk: 'Model call first chunk', ui_visible_text: 'First visible text',
      ui_turn_first_chunk: 'Turn first chunk', ui_samples: 'samples',
      ui_first_chunk_hint: 'Model call first chunk: host assistant-stream start → committed first stream chunk. Not comparable to a provider TTFT.',
      ui_req_known_resp_unknown: 'request model known / response model unknown',
      ui_request: 'Request', ui_response: 'Response', ui_no_start_evidence: 'No launch evidence yet',
      ui_ambiguous: 'Same tag on multiple child sessions — ambiguous, not linked',
      ui_unlinked: 'unlinked records', ui_decision_cost: 'Routing decision cost',
      ui_pending: 'awaiting evaluation', ui_truncated: 'truncated', ui_not_captured: 'not captured',
      ui_zero_hits: 'zero hits', ui_recall_error: 'recall error', ui_calls: 'Related calls',
      ui_child: 'child session', ui_verdict: 'Verdict', ui_unknown: 'unknown',
      ui_recommendation: 'Recommendation', ui_call: 'call',
    }
    const zh = {
      ui_first_chunk: '模型调用首块', ui_visible_text: '首段可见文本',
      ui_turn_first_chunk: '整轮首块', ui_samples: '样本',
      ui_first_chunk_hint: '模型调用首块：宿主 assistant-stream start → 已提交 stream 首块。不可与提供方 TTFT 比较。',
      ui_req_known_resp_unknown: '请求模型已知 / 响应模型未知',
      ui_request: '请求', ui_response: '响应', ui_no_start_evidence: '尚无启动证据',
      ui_ambiguous: '同一标记对应多个子会话——歧义，不建立连接',
      ui_unlinked: '未关联记录', ui_decision_cost: '路由决策成本',
      ui_pending: '待评价', ui_truncated: '已截断', ui_not_captured: '未采集',
      ui_zero_hits: '零命中', ui_recall_error: '召回错误', ui_calls: '相关调用',
      ui_child: '子会话', ui_verdict: '评价', ui_unknown: '未知',
      ui_recommendation: '推荐', ui_call: '调用',
    }
    function interp(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (_, k) =>
        params && params[k] != null ? String(params[k]) : `{${k}}`)
    }
    const fmt = n => Number.isFinite(n) ? n.toLocaleString() : '—'
    const ms = n => Number.isFinite(n) ? (n >= 1000 ? (n/1000).toFixed(2)+' s' : fmt(n)+' ms') : '—'
    const date = n => n != null ? new Date(n).toLocaleString() : '—'
    const pair = r => r?.model ? [r.provider,r.model].filter(Boolean).join(' / ') : '—'
    const shortId = id => typeof id === 'string' && id.length > 26 ? id.slice(0,25)+'…' : id
    const stack = {display:'grid',gap:'14px',padding:'16px',minWidth:0,overflowWrap:'anywhere'}
    const bar = {display:'flex',gap:'12px',alignItems:'center',flexWrap:'wrap'}
    const line = {borderBottom:'1px solid rgba(128,128,128,.28)',padding:'8px 0'}
    function control(label, action, disabled = false) {
      return h('button',{type:'button',onClick:action,disabled},label)
    }
    function metric(label,value) {
      return h('div',{key:label},h('small',null,label),h('div',{style:{fontSize:20,fontVariantNumeric:'tabular-nums'}},value))
    }
    const states = {open:'in progress',incomplete:'incomplete','not-captured':'not captured',completed:'completed',error:'error',aborted:'aborted',interrupted:'interrupted',
      closed:'closed',unsettled:'no final message',blocked:'blocked','max-tokens':'token limit reached',forked:'forked',unknown:'unknown'}
    function overview(data, t) {
      const turns = data.turns
      const bySource = new Map()
      for (const [key,value] of Object.entries(data.costs ?? {})) {
        const sep = key.lastIndexOf(' ')
        const source = sep >= 0 ? key.slice(sep+1) : key
        const currency = sep >= 0 ? key.slice(0,sep) : ''
        if (!bySource.has(source)) bySource.set(source, new Map())
        const byCurrency = bySource.get(source)
        byCurrency.set(currency,(byCurrency.get(currency) ?? 0)+value)
      }
      const parts = []
      for (const [source,byCurrency] of bySource) for (const [currency,amount] of byCurrency)
        parts.push(source+' '+amount.toLocaleString(undefined,{maximumFractionDigits:8})+(currency ? ' '+currency : ''))
      const unknown = data.attempts - data.costKnown
      const costLine = parts.length ? 'Cost · '+parts.join(' · ')+(unknown > 0 ? ' · unknown '+unknown+' calls' : '')
        : (data.attempts ? 'Cost · unknown for all '+data.attempts+' calls' : '—')
      const decisionParts = Object.entries(data.decisionCost ?? {}).map(([key,amount]) => {
        const sep = key.lastIndexOf(' ')
        const currency = sep >= 0 ? key.slice(0,sep) : '', source = sep >= 0 ? key.slice(sep+1) : key
        return t('ui_decision_cost')+' · '+amount.toLocaleString(undefined,{maximumFractionDigits:8})+' '+currency+' · '+source
      })
      const token = (known, value) => known ? fmt(value) : '—'
      const latency = (label, stats) => [
        metric(label+' P50',ms(stats?.p50)), metric(label+' P95',ms(stats?.p95)), metric(label+' '+t('ui_samples'),fmt(stats?.samples))]
      return h('section',null,
        h('div',{style:bar},metric('Completed turns',fmt(turns.completed)),metric('Errors',fmt(turns.error)),metric('Aborted',fmt(turns.aborted)),
          metric('Incomplete',fmt(turns.incomplete)),metric('Other finals',fmt(turns.other)),metric('Error rate',data.errorRate == null ? '—' : (data.errorRate*100).toFixed(1)+'%')),
        h('hr'),h('div',{style:bar},...latency('Turn',{p50:data.turnP50,p95:data.turnP95,samples:data.turnSamples})),
        h('div',{style:bar},...latency('Model call',data.modelCalls)),
        h('div',{style:bar},...latency(t('ui_first_chunk'),data.firstChunk)),
        h('div',{style:bar},...latency(t('ui_visible_text'),data.visibleText)),
        h('div',{style:bar},...latency(t('ui_turn_first_chunk'),data.turnFirstChunk)),
        h('p',{style:{fontSize:12,opacity:.7}},t('ui_first_chunk_hint')),
        h('div',{style:bar},
          metric('Known input',token(data.inputKnown,data.tokens.input)),
          metric('Known output',token(data.outputKnown,data.tokens.output)),
          metric('Known total',data.totalKnown ? fmt(data.tokens.total) : 'unknown'),
          metric('Total coverage',data.totalKnown+' / '+data.attempts)),
        h('p',null,costLine),
        decisionParts.length ? h('p',null,decisionParts.join(' · ')+' · '+t('ui_samples')+' '+fmt(data.decisionCostSamples)) : null)
    }
    function describe(r, t) {
      if (r.kind === 'model') {
        const parts = []
        parts.push(r.requested?.model ? t('ui_request')+' '+pair(r.requested) : t('ui_request')+' '+t('ui_unknown'))
        if (r.reported?.model) parts.push(t('ui_response')+' '+pair(r.reported))
        else if (r.requested?.model) parts.push(t('ui_req_known_resp_unknown'))
        else parts.push(t('ui_response')+' '+t('ui_unknown'))
        parts.push(t('ui_first_chunk')+' '+ms(r.firstChunkMs))
        if (Number.isFinite(r.firstVisibleTextMs)) parts.push(t('ui_visible_text')+' '+ms(r.firstVisibleTextMs))
        parts.push('tokens '+fmt(r.usage?.totalTokens))
        if (r.usage) parts.push('Input '+fmt(r.usage.inputTokens),'Output '+fmt(r.usage.outputTokens),
          'Cache read '+fmt(r.usage.cacheReadTokens),'Cache write '+fmt(r.usage.cacheWriteTokens),'Reasoning '+fmt(r.usage.reasoningTokens))
        if (r.usage?.conflict?.length) parts.push('conflict: '+r.usage.conflict.join(', '))
        if (r.cost) parts.push(r.cost.amount+' '+r.cost.currency+' · '+r.cost.source)
        if (r.failure) parts.push(r.failure.code)
        return parts.join(' · ')
      }
      if (r.tool === 'memory_search') {
        if (r.status === 'error') return t('ui_recall_error')+' · '+(r.failure?.code ?? 'error')
        if (!Number.isFinite(r.hits)) return t('ui_not_captured')
        const parts = ['hits '+fmt(r.hits), r.mode ?? 'mode unknown',
          r.fallback == null ? 'fallback unknown' : r.fallback ? 'degraded' : 'not degraded']
        if (r.hits === 0) parts.push(t('ui_zero_hits'))
        if (r.truncated) parts.push(t('ui_truncated'))
        if (Number.isFinite(r.estimatedTokens)) parts.push('≈'+fmt(r.estimatedTokens)+' tokens')
        return parts.join(' · ')
      }
      if (r.tool === 'select_subagent_model' || r.kind === 'delegation') {
        const parts = [t('ui_recommendation')+' '+pair(r.recommended ?? r.related?.recommended),
          t('ui_request')+' '+pair(r.requested)]
        if (r.recommendation) parts.push('recommendation '+shortId(r.recommendation))
        if (r.policy) parts.push('policy '+shortId(r.policy))
        if (r.decisionEvent) parts.push('decision '+shortId(r.decisionEvent))
        if (r.decisionCost) parts.push(t('ui_decision_cost')+' '+r.decisionCost.amount+' '+r.decisionCost.currency)
        if (r.kind === 'tool') parts.push(t('ui_verdict')+' '+t('ui_pending'))
        if (r.kind === 'tool' && r.recommendation && !r.related && !r.expansions?.length) parts.push(t('ui_no_start_evidence'))
        return parts.join(' · ')
      }
      if (r.kind === 'error') return [r.source,r.provider,r.failure?.code,r.failure?.httpStatus].filter(Boolean).join(' · ')
      return ''
    }
    function expansionCalls(call, titles, t) {
      const kind = call.kind === 'model' ? 'model call' : call.kind
      return h('div',{key:call.kind+':'+call.id,style:{fontSize:'12px',paddingLeft:'10px'}},
        date(call.time)+' · '+kind+(call.turn != null ? ' · turn '+call.turn : '')+
        (call.step != null ? ' · step '+call.step : '')+
        (call.call ? ' · '+t('ui_call')+' '+call.call : '')+
        (call.recommendation ? ' · '+t('ui_recommendation')+' '+shortId(call.recommendation) : '')+
        ' · '+(states[call.status] ?? call.status ?? '')+
        ' · '+ms(call.durationMs)+' · '+describe(call,t))
    }
    function timeline(data, open, t) {
      if (!data.rows.length) return h('p',null,'No observations in this range.')
      const groups = new Map()
      for (const r of data.rows) {
        const key = JSON.stringify([r.sid,r.version,r.turn])
        if (!groups.has(key)) groups.set(key,[])
        groups.get(key).push(r)
      }
      return [...groups.entries()].map(([key,rows]) => {
        const r = rows[0], turn = rows.find(e => e.kind === 'turn')
        const sidTitle = data.sessionTitles?.[r.sid]
        rows.sort((a,b) => a.time-b.time)
        const summary = h('summary',{style:{cursor:'pointer'},title:r.sid},
          h('span',{style:{fontWeight: sidTitle ? 600 : 400}}, sidTitle ?? r.sid),
          ' · v'+r.version+' · '+(r.turn == null ? 'session activity' : 'turn '+r.turn),
          turn ? ' · '+(states[turn.status] ?? turn.status)+' · '+ms(turn.durationMs) : '',
          sidTitle && h('div',{style:{fontFamily:'monospace',fontSize:'11px',opacity:.55,
            overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:'34ch'}},r.sid),
          h('div',{style:bar},control('Open this session',() => open(r.sid,r.version)),
            r.parent && control('Open parent',() => open(r.parent,null))))
        const items = rows.map(item => {
          const title = item.tool ?? ({model:'model call',step:'step',turn:'turn',error:'error',delegation:'subagent'}[item.kind] ?? item.kind)
          return h('div',{key:item.kind+':'+item.id,style:line},
            h('small',null,date(item.time)+' · '+(item.step == null ? 'turn' : 'step '+item.step)),
            h('div',null,h('strong',null,title),' · '+(states[item.status] ?? item.status)+' · '+ms(item.durationMs)),
            h('small',null,describe(item,t)),
            item.related && control('Open related session',() => open(item.related.sid,item.related.version)),
            item.ambiguous && h('div',{style:{fontSize:'12px',opacity:.8}},t('ui_ambiguous')),
            item.expansions?.length
              ? h('div',{style:{marginTop:'4px'}},
                  h('small',null,t('ui_calls')),
                  item.expansions.map(e => h('div',{key:e.sid+e.version,style:{marginTop:'4px'}},
                    h('div',null,
                      control(data.sessionTitles?.[e.sid] ?? shortId(e.sid),() => open(e.sid,e.version)),
                      ' · '+t('ui_child')+(e.ambiguous ? ' · '+t('ui_ambiguous') : '')),
                    e.calls.map(call => expansionCalls(call,data.sessionTitles,t)))))
              : (item.recommendation && !item.related ? h('small',null,t('ui_no_start_evidence')) : null))
        })
        return h('details',{key,style:line},summary,...items)
      })
    }
    async function get(path,signal) {
      const res = await fetch(path,{signal,credentials:'same-origin'})
      if (!res.ok) throw Error('HTTP '+res.status)
      return res.json()
    }
    function Dashboard({sessionId,t,subscribeLocale}) {
      const [view,setView] = useState(sessionId ? 'timeline' : 'overview')
      const [sid,setSid] = useState(sessionId ?? ''), [version,setVersion] = useState('')
      const [days,setDays] = useState(7), [model,setModel] = useState('')
      const [offset,setOffset] = useState(0), [revision,setRevision] = useState(0)
      const [result,setResult] = useState(null), [extra,setExtra] = useState(null)
      useEffect(() => {
        const off = subscribeLocale?.(() => setRevision(n => n+1))
        return () => { if (typeof off === 'function') off() }
      },[])
      const key = JSON.stringify([view,sid,version,days,model,offset,revision])
      const open = (id,v) => { setSid(id); setVersion(v ?? ''); setOffset(0); setView('timeline') }
      useEffect(() => {
        const ac = new AbortController()
        let timer
        async function load() {
          try {
            const q = new URLSearchParams({from:String(Date.now()-days*86400000),offset:String(offset)})
            if (model) q.set('model',model)
            if (view === 'timeline' && sid) q.set('sessionId',sid)
            if (view === 'timeline' && version) q.set('version',String(version))
            const data = await get('/observability/'+view+'?'+q,ac.signal)
            if (!ac.signal.aborted) setResult({key,data})
          } catch (error) { if (!ac.signal.aborted) setResult({key,error:error.message}) }
          if (!ac.signal.aborted && offset === 0) timer = setTimeout(load,8000)
        }
        load()
        return () => { ac.abort(); clearTimeout(timer) }
      },[key])
      // Older sibling records have session scope only. Never infer a tool
      // match from wall-clock proximity. Read only the owner summary routes.
      useEffect(() => {
        if (!sid || view !== 'timeline') return
        const ac = new AbortController(), suffix = '?sessionId='+encodeURIComponent(sid)
        Promise.all([
          get('/model-routing/state'+suffix+'&kind=shadow&limit=20',ac.signal).catch(() => null),
          get('/memory-status/session'+suffix,ac.signal).catch(() => null),
        ]).then(([routing,memory]) => {
          if (ac.signal.aborted) return
          const shadow = routing?.rows?.filter(r => r.kind === 'shadow').map(r => ({time:r.time,model:pair(r.proposed)})) ?? []
          const recall = memory?.events?.filter(r => r.tool === 'memory_search').slice(0,20).map(r => ({
            time:r.at,hits:r.hitCount,mode:['hybrid','semantic','keyword'].includes(r.mode) ? r.mode : '—',fallback:r.fallback })) ?? []
          setExtra({sid,shadow,recall})
        })
        return () => ac.abort()
      },[sid,view,revision])
      const data = result?.key === key && result.data
      const select = (label,value,choices,onChange) => h('label',null,label+' ',h('select',{value,
        onChange:e => {setOffset(0);onChange(e.target.value)}},choices.map(([v,name]) => h('option',{key:v,value:v},name))))
      return h('div',{style:stack},
        h('div',{style:bar},...Object.entries({overview:'Overview',timeline:'Sessions',status:'Capture status'}).map(([v,label]) =>
          h('button',{key:v,type:'button','aria-pressed':view===v,onClick:() => {setOffset(0);setView(v)}},label)),
          control('Refresh',() => setRevision(n=>n+1))),
        view !== 'status' && h('div',{style:bar},select('Time',days,[[1,'24 hours'],[7,'7 days'],[30,'30 days'],[365,'365 days']],setDays),
          view === 'overview' && select('Model',model,[['','All'],...[...new Set([...(data?.models ?? []),model].filter(Boolean))].map(m=>[m,m])],setModel),
          view === 'timeline' && model && control('Clear model filter · '+model,() => setModel('')),
          view === 'timeline' && sid && control('All sessions',() => open('',null)),
          view === 'timeline' && sessionId && sid !== sessionId && control('Current session',() => open(sessionId,null)),
          view === 'timeline' && sid && select('Session format',version,[['','Auto'],...(data?.versions ?? []).map(r=>[r.version,'v'+r.version])],setVersion)),
        result?.key === key && result.error ? h('p',{role:'alert'},'Load failed · '+result.error) : !data ? h('p',null,'Loading…') : null,
        data && view === 'overview' && overview(data,t),
        data && view === 'status' && h('section',null,h('div',{style:bar},metric('Database',data.ready ? 'connected' : 'connecting'),
          metric('Queued',fmt(data.queued)),metric('Dropped',fmt(data.dropped)),metric('Invalid',fmt(data.invalid)),
          metric('Unknown',fmt(data.unknown)),metric('Duplicates',fmt(data.duplicate))),
          h('p',null,'Profile · '+data.profile+'　Host SDK · '+(data.hostVersion ?? 'unknown')),
          h('p',null,'Since start · '+date(data.started)+'　Last write · '+date(data.lastWrite)),
          h('p',null,'Retained '+data.retentionDays+' days · '+data.databasePath),data.error && h('p',{role:'alert'},data.error)),
        data && view === 'timeline' && h(React.Fragment,null,
          data.host && h('p',null,data.host.mode === 'history' ? 'Showing SQLite history' :
            'Host summary · '+(data.host.mode === 'live' ? 'live' : 'checkpoint')+' · '+fmt(data.host.turns)+' turns / '+fmt(data.host.steps)+' steps · model '+ms(data.host.llmMs)+' · tool '+ms(data.host.toolMs)),
          data.unlinked > 0 && h('p',null,t('ui_unlinked')+' · '+fmt(data.unlinked)),
          data.children?.length > 0 && h('div',{style:bar},'Child sessions',data.children.map(r =>
            h('button',{key:r.sid+':'+r.version,title:r.sid,onClick:()=>open(r.sid,r.version)},
              data.sessionTitles?.[r.sid] ?? shortId(r.sid)))),
          timeline(data,open,t),
          (offset > 0 || data.more) && h('div',{style:bar},control('Previous',()=>setOffset(offset-100),!offset),
            control('Next',()=>setOffset(offset+100),!data.more)),
          sid && extra?.sid === sid && (extra.shadow.length + extra.recall.length > 0) && h('details',null,h('summary',null,'Recent plugin activity (session-scoped)'),
            extra.shadow.map((r,i)=>h('p',{key:'r'+i},date(r.time)+' · shadow suggestion · '+r.model)),
            extra.recall.map((r,i)=>h('p',{key:'m'+i},date(r.time)+' · recall hits '+fmt(r.hits)+' · '+r.mode+
              (r.fallback === true ? ' · degraded' : ''))))),
        data?.coverage && h('small',null,'History coverage · '+date(data.coverage.since)+' — '+date(data.coverage.through)))
    }
    function apply(ctx) {
      ctx.effect(() => {
        const offEn = ctx.locale.register(NS,'en',en)
        const offZh = ctx.locale.register(NS,'zh',zh)
        return () => { offEn?.(); offZh?.() }
      }, 'observability: locale')
      const t = ctx.locale.bind(NS)
      const subscribeLocale = cb => typeof ctx.on === 'function' ? ctx.on('locale/change',cb) : undefined
      for (const name of ['conversation.view','settings.section']) {
        ctx.slots.inject(name,() => ctx.slots.register({name,id:'local-observability',order:48,label:()=>'Observability',locale:NS},
          props => h(Dashboard,{key:props?.sessionId ?? 'overview',sessionId:props?.sessionId,t,subscribeLocale})))
      }
    }
    return {inject:['slots','locale'],apply}
  },
})
