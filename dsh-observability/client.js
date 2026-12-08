// Browser entry loaded by the DSH Web surface (also embedded in Desktop).
window.__ModuleLoader__.load({
  id: '@local/dsh-observability',
  factory(require) {
    const React = require('react')
    const { createElement:h, useState, useEffect } = React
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
    const states = {open:'in progress',incomplete:'incomplete',completed:'completed',error:'error',aborted:'aborted',interrupted:'interrupted',
      closed:'closed',unsettled:'no final message',blocked:'blocked','max-tokens':'token limit reached',forked:'forked',unknown:'unknown'}
    function overview(data) {
      const t = data.turns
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
      const token = (known, value) => known ? fmt(value) : '—'
      return h('section',null,
        h('div',{style:bar},metric('Completed turns',fmt(t.completed)),metric('Errors',fmt(t.error)),metric('Aborted',fmt(t.aborted)),
          metric('Incomplete',fmt(t.incomplete)),metric('Other finals',fmt(t.other)),metric('Error rate',data.errorRate == null ? '—' : (data.errorRate*100).toFixed(1)+'%')),
        h('hr'),h('div',{style:bar},
          metric('Turn P50',ms(data.turnP50)),metric('Turn P95',ms(data.turnP95)),metric('Turn samples',fmt(data.turnSamples))),
        h('div',{style:bar},
          metric('Model call P50',ms(data.modelCalls?.p50)),metric('Model call P95',ms(data.modelCalls?.p95)),metric('Model call samples',fmt(data.modelCalls?.samples)),
          metric('First chunk P50',ms(data.firstChunk?.p50)),metric('First chunk P95',ms(data.firstChunk?.p95)),metric('First chunk samples',fmt(data.firstChunk?.samples))),
        h('div',{style:bar},
          metric('Known input',token(data.inputKnown,data.tokens.input)),
          metric('Known output',token(data.outputKnown,data.tokens.output)),
          metric('Known total',data.totalKnown ? fmt(data.tokens.total) : 'unknown'),
          metric('Total coverage',data.totalKnown+' / '+data.attempts)),
        h('p',null,costLine))
    }
    function describe(r) {
      if (r.kind === 'model') {
        const parts = ['Request '+pair(r.requested),'Response '+pair(r.reported),'First chunk '+ms(r.firstChunkMs),
          'tokens '+fmt(r.usage?.totalTokens)]
        if (r.usage) parts.push('Input '+fmt(r.usage.inputTokens),'Output '+fmt(r.usage.outputTokens),
          'Cache read '+fmt(r.usage.cacheReadTokens),'Cache write '+fmt(r.usage.cacheWriteTokens),'Reasoning '+fmt(r.usage.reasoningTokens))
        if (r.usage?.conflict?.length) parts.push('conflict: '+r.usage.conflict.join(', '))
        if (r.cost) parts.push(r.cost.amount+' '+r.cost.currency+' · '+r.cost.source)
        if (r.failure) parts.push(r.failure.code)
        return parts.join(' · ')
      }
      if (r.tool === 'memory_search') return 'Recall hits '+fmt(r.hits)+' · '+(r.mode ?? 'mode unknown')+' · '+
        (r.fallback == null ? 'fallback unknown' : r.fallback ? 'degraded' : 'not degraded')
      if (r.tool === 'select_subagent_model' || r.kind === 'delegation') return 'Recommended '+pair(r.recommended ?? r.related?.recommended)+
        ' · Subagent requested '+pair(r.requested)+(r.recommendation && !r.related && r.kind === 'tool' ? ' · execution unknown' : '')
      if (r.kind === 'error') return [r.source,r.provider,r.failure?.code,r.failure?.httpStatus].filter(Boolean).join(' · ')
      return ''
    }
    function timeline(data, open) {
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
        return h('details',{key,style:line},h('summary',{style:{cursor:'pointer'},title:r.sid},
          h('span',{style:{fontWeight: sidTitle ? 600 : 400}}, sidTitle ?? r.sid),
          ' · v'+r.version+' · '+(r.turn == null ? 'session activity' : 'turn '+r.turn)+
          (turn ? ' · '+(states[turn.status] ?? turn.status)+' · '+ms(turn.durationMs) : ''),
          sidTitle && h('div',{style:{fontFamily:'monospace',fontSize:'11px',opacity:.55,
            overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',maxWidth:'34ch'}},r.sid)),
          h('div',{style:bar},control('Open this session',() => open(r.sid,r.version)),
            r.parent && control('Open parent',() => open(r.parent,null))),
          rows.map(item => h('div',{key:item.kind+':'+item.id,style:line},
            h('small',null,date(item.time)+' · '+(item.step == null ? 'turn' : 'step '+item.step)),
            h('div',null,h('strong',null,item.tool ?? ({model:'model call',step:'step',turn:'turn',error:'error',delegation:'subagent'}[item.kind] ?? item.kind)),
              ' · '+(states[item.status] ?? item.status)+' · '+ms(item.durationMs)),
            h('small',null,describe(item)),
            item.related && control('Open related session',() => open(item.related.sid,item.related.version)))))
      })
    }
    async function get(path,signal) {
      const res = await fetch(path,{signal,credentials:'same-origin'})
      if (!res.ok) throw Error('HTTP '+res.status)
      return res.json()
    }
    function Dashboard({sessionId}) {
      const [view,setView] = useState(sessionId ? 'timeline' : 'overview')
      const [sid,setSid] = useState(sessionId ?? ''), [version,setVersion] = useState('')
      const [days,setDays] = useState(7), [model,setModel] = useState('')
      const [offset,setOffset] = useState(0), [revision,setRevision] = useState(0)
      const [result,setResult] = useState(null), [extra,setExtra] = useState(null)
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
        data && view === 'overview' && overview(data),
        data && view === 'status' && h('section',null,h('div',{style:bar},metric('Database',data.ready ? 'connected' : 'connecting'),
          metric('Queued',fmt(data.queued)),metric('Dropped',fmt(data.dropped)),metric('Invalid',fmt(data.invalid)),metric('Unknown',fmt(data.unknown))),
          h('p',null,'Profile · '+data.profile+'　Host SDK · '+(data.hostVersion ?? 'unknown')),
          h('p',null,'Since start · '+date(data.started)+'　Last write · '+date(data.lastWrite)),
          h('p',null,'Retained '+data.retentionDays+' days · '+data.databasePath),data.error && h('p',{role:'alert'},data.error)),
        data && view === 'timeline' && h(React.Fragment,null,
          data.host && h('p',null,data.host.mode === 'history' ? 'Showing SQLite history' :
            'Host summary · '+(data.host.mode === 'live' ? 'live' : 'checkpoint')+' · '+fmt(data.host.turns)+' turns / '+fmt(data.host.steps)+' steps · model '+ms(data.host.llmMs)+' · tool '+ms(data.host.toolMs)),
          data.children?.length > 0 && h('div',{style:bar},'Child sessions',data.children.map(r =>
            h('button',{key:r.sid+':'+r.version,title:r.sid,onClick:()=>open(r.sid,r.version)},
              data.sessionTitles?.[r.sid] ?? shortId(r.sid)))),
          timeline(data,open),
          (offset > 0 || data.more) && h('div',{style:bar},control('Previous',()=>setOffset(offset-100),!offset),
            control('Next',()=>setOffset(offset+100),!data.more)),
          sid && extra?.sid === sid && (extra.shadow.length + extra.recall.length > 0) && h('details',null,h('summary',null,'Recent plugin activity (session-scoped)'),
            extra.shadow.map((r,i)=>h('p',{key:'r'+i},date(r.time)+' · shadow suggestion · '+r.model)),
            extra.recall.map((r,i)=>h('p',{key:'m'+i},date(r.time)+' · recall hits '+fmt(r.hits)+' · '+r.mode+
              (r.fallback === true ? ' · degraded' : ''))))),
        data?.coverage && h('small',null,'History coverage · '+date(data.coverage.since)+' — '+date(data.coverage.through)))
    }
    function apply(ctx) {
      for (const name of ['conversation.view','settings.section']) {
        ctx.slots.inject(name,() => ctx.slots.register({name,id:'local-observability',order:48,label:()=>'Observability'},
          props => h(Dashboard,{key:props?.sessionId ?? 'overview',sessionId:props?.sessionId})))
      }
    }
    return {inject:['slots'],apply}
  },
})
