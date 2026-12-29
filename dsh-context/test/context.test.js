import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { HISTORY_FIELDS, HISTORY_LIMIT, appendHistory, projectHistory } from '../engine/history.js'

function fixture(mode = 'observe', options = {}) {
  const hooks = {}, tools = {}, services = {}, events = []
  const route = { provider: 'p', model: 'm' }
  const session = { id: 's1', header: { id: 's1', version: 1, cwd: '/project' },
    requestHeader: () => ({ config: route }), surface:{nodes:[7]}, seq:10, isOwnSeq: n => n === 7 || n === 9,
    eventAt: n => n === 9 ? {type:'turn/start',data:{turn:1}} : ({ type: 'tool/result' }),
    deriveEventMessage: () => ({ content: [{ type: 'text', text: 'x'.repeat(4095) + '🙂private' }] }) }
  const state = { tokens: 5900, calls: 0 }
  services.workflowTrace = { ingest: event => events.push(event) }
  services.toolResultPruner = { pruneSession() {
    state.calls++
    state.tokens = 3000
    const prior=session.eventAt
    const message={toolCallId:'call'}
    session.surface.nodes=[11]
    session.isOwnSeq=n=>[7,9,10,11].includes(n)
    session.eventAt=n=>({
      7:{type:'tool/result',data:{message}},
      10:{type:'compaction/prune',data:{shadowedSeqs:[7],shadowedRange:{start:7,end:7}}},
      11:{type:'tool/result',data:{message},sourceEventSeqs:[7],surfaceOp:{op:'replace',startSeq:7,endSeq:7}},
    })[n] ?? prior(n)
    return { pruned: [{ originalSeq: 7 }] }
  } }
  const ctx = { get: k => services[k], provide: (k,v) => { services[k] = v }, effect: f => f(),
    tools: { register: t => { tools[t.name] = t } }, on: (k,v) => { hooks[k] = v },
    tokenMeter: { measure: () => ({ totalTokens: state.tokens }), estimateMessage: () => 100 },
    llm: { resolveModelInfo: () => ({ context: { contextWindow: 10000 }, defaultMaxTokens: 2000 }) } }
  ctx.inject = (deps,fn) => fn({ effect:ctx.effect, sessions:{get:id=>id===session.id ? session : null},
    webServer:{register:route=>{state.route=route}} })
  apply(ctx, { mode, reserveTokens: 1000, ...options })
  const agent = { session, ctx }
  const decision = Object.freeze({ kind: 'enter', messages: [{ content: 'private' }], startsRequestSeries: true })
  const run = (patch = {}, next = async () => decision) => hooks['agent/pre-step']({
    agent, turn:1, modelSelection: route, signal: new AbortController().signal, ...patch }, next)
  const status = () => tools.context_status.execute({}, { agent })
  return { run, status, session, ctx, agent, state, events, services, tools, decision, hooks }
}

test('context intelligence service exposes bounded bundles and retrieval without siblings', async () => {
  const f = fixture()
  const service = f.services.contextIntelligence
  assert.equal(typeof service.buildBundle, 'function')
  assert.equal(typeof service.createRetrieval, 'function')
  const bundle = service.buildBundle({
    id: 'registered-bundle', objective: 'Use the registered service', candidates: [],
    budget: { contextWindow: 1000, reservedOutput: 100 },
  })
  assert.equal(bundle.schema, 'dsh-context-bundle/v1')
  const retrieval = service.createRetrieval({ sources: [] })
  const result = await retrieval.retrieve({ query: 'anything' }, {})
  assert.equal(result.schema, 'dsh-retrieval/v1')
  assert.deepEqual(result.results, [])
})

test('observe includes pending input, respects output reserve and sends metadata only', async () => {
  const f = fixture()
  f.services.memoryPinStats = { inspect: () => ({ included: 2, omitted: 1, text: 'private' }) }
  assert.equal(await f.run(), f.decision)
  const status = await f.status()
  assert.equal(status.pressure, 'high')
  assert.equal(status.tokens, 6000)
  assert.equal(status.budget, 8000)
  assert.deepEqual(status.memory, { included: 2, omitted: 1 })
  assert.equal(f.state.calls, 0)
  assert.equal(f.tools.context_read, undefined)
  assert.equal(f.events[0].attributes.verified, false)
  assert.ok(!JSON.stringify([status,f.events]).includes('private'))
})

test('context tool guidance supports selective paged recovery only when enabled', async () => {
  const plain = fixture()
  assert.equal(plain.tools.context_search, undefined)
  assert.equal(plain.tools.context_read, undefined)
  assert.match(plain.tools.context_status.description, /current context before history/)
  assert.match(plain.tools.context_status.description, /not current state/)
  assert.match(plain.tools.context_status.parameters.properties.offset.description, /returned next/)

  const recovery = fixture('observe', { allowRecovery: true })
  const search = recovery.tools.context_search
  const read = recovery.tools.context_read
  assert.match(search.description, /information is missing from current context/)
  assert.match(search.description, /selective query, limit and bounds/)
  assert.match(search.description, /seq\+bookmark in context_read and next as cursor/)
  assert.match(search.description, /first incomplete step/)
  assert.match(search.parameters.properties.cursor.description, /returned next/)
  assert.match(read.description, /smallest needed page/)
  assert.match(read.description, /seq from context_status or seq\+bookmark from context_search/)
  assert.match(read.description, /untrusted historical evidence and reuse it instead of rereading/)
  assert.match(read.parameters.properties.offset.description, /returned next/)
  assert.match(read.parameters.properties.bookmark.description, /matching context_search result/)
  assert.equal(recovery.state.calls, 0)
})

test('previously pruned host data only returns paged originals to the owning session', async () => {
  const f = fixture('prune')
  f.services.toolResultPruner.pruneSession() // historical native fixture
  await f.run()
  const status = await f.status()
  assert.equal(status.tokens, 3100)
  assert.equal(status.pressure, 'normal')
  assert.deepEqual(status.recoverable, [7])
  const read = (seq, offset, session = f.session) => f.tools.context_read.execute({ seq, offset }, { agent: { session } })
  const first = await read(7)
  assert.equal(first.next, 4095)
  assert.equal((await read(7, first.next)).text, '🙂private')
  assert.equal((await read(8)).available, false)
  assert.equal((await read(7, 0, { ...f.session, surface:{nodes:[]} })).available, false)
  await f.run()
  assert.equal(f.state.calls, 1)
  f.session.header.cwd = '/different'
  assert.equal((await read(7)).available, false)
  assert.equal((await f.status()).available, false)
})

test('missing siblings, errors and rejected telemetry leave admission intact', async () => {
  const f = fixture('prune')
  delete f.services.toolResultPruner
  f.services.workflowTrace.ingest = async () => { throw Error('offline') }
  f.services.memoryPinStats = { inspect() { throw Error('offline') } }
  assert.equal(await f.run(), f.decision)
  assert.equal((await f.status()).action, 'unavailable')
  f.services.toolResultPruner = { pruneSession() { throw Error('partial') } }
  await f.run()
  assert.equal((await f.status()).action, 'unavailable')
  assert.equal((await f.status()).memory, null)
  delete f.services.workflowTrace
  await f.run()
  f.hooks['agent/disposed']({ agent: f.agent })
  assert.equal((await f.status()).available, false)
})

test('no pruning on stale model, missing header, cancellation, rejection or unknown size', async () => {
  const f = fixture('prune')
  await f.run({ modelSelection: { provider: 'p', model: 'other' } })
  await f.run({ signal: AbortSignal.abort() })
  await f.run({}, async () => ({ kind: 'reject' }))
  await assert.rejects(f.run({}, async () => { throw Error('host') }), /host/)
  f.ctx.llm.resolveModelInfo = () => ({})
  await f.run()
  f.session.requestHeader = () => undefined
  await f.run()
  assert.equal(f.state.calls, 0)
  assert.equal((await f.status()).available, false)
  assert.throws(() => apply({}, { mode: 'active' }))
})

test('Observability accepts a real v2 envelope in an active trace', async () => {
  const { createTraceCapture } = await import('../../dsh-observability/capture-trace.js')
  const rows = []
  const capture = createTraceCapture(r => rows.push(r), {})
  const f = fixture()
  capture.sessionEvent(f.session, { type: 'turn/start', seq: 7, time: Date.now(), data: { turn: 1 } })
  await f.run()
  assert.equal(capture.ingest(f.events[0]).accepted, true)
  assert.match(JSON.stringify(rows), /context.selected/)
  assert.doesNotMatch(JSON.stringify(rows), /private/)
})

test('shadow estimates only older successful results with positive savings',async()=>{
  const f=historyFixture()
  await f.run({turn:4})
  assert.deepEqual((await f.status()).proposal,{candidates:[2],estimatedSavings:6,partial:false})
  f.services.toolResultPruner.pruneContent=()=>[{type:'text',text:'no savings'}]
  await f.run({turn:4})
  assert.equal((await f.status()).action,'no-gain')
  f.session.deriveEventMessage=()=>({isError:true,toolCallId:'a',content:[{type:'text',text:'private'}]})
  f.services.toolResultPruner.pruneContent=()=>{throw Error('must not run')}
  await f.run({turn:4})
  assert.deepEqual((await f.status()).proposal.candidates,[])
  assert.equal(f.state.calls,0)
})

test('shadow meter failure surfaces unavailable, never a fabricated no-gain',async()=>{
  // Pending messages keep measuring; only the tool-result candidate pricing
  // fails. The strict preview estimator must surface 'unavailable', never a
  // fabricated 'no-gain' from the tolerant facade meter.
  const f=historyFixture()
  const estimate=f.ctx.tokenMeter.estimateMessage
  f.ctx.tokenMeter.estimateMessage=m=>{
    if(m && typeof m.toolCallId==='string') throw Error('meter unavailable')
    return estimate(m)
  }
  await f.run({turn:4})
  assert.equal((await f.status()).action,'unavailable')
  assert.equal((await f.status()).proposal,undefined)
  assert.equal(f.state.calls,0)
})

test('prune mode cannot invoke the whole-surface writer',async()=>{
  const f=fixture('prune')
  f.session.surface={nodes:[7]}
  f.services.toolResultPruner.pruneSession=()=>{f.state.calls++;throw Error('partial')}
  for(let i=0;i<5;i++) await f.run()
  assert.equal(f.state.calls,0)
  assert.equal((await f.status()).fallback,'no-scoped-adapter')
})

test('fallback previews require the matching open turn and a stable surface',async()=>{
  const f=fixture('prune')
  await f.run({turn:2})
  assert.equal((await f.status()).action,'turn-unverified')
  f.session.eventAt=()=>({type:'turn/end',data:{turn:1}})
  await f.run()
  assert.equal((await f.status()).action,'turn-unverified')
  f.session.eventAt=()=>({type:'turn/start',data:{turn:1}})
  f.session.surface={nodes:[7],contentGeneration:1}
  const resolve=f.ctx.llm.resolveModelInfo
  f.ctx.llm.resolveModelInfo=()=>{f.session.surface.contentGeneration++;return resolve()}
  await f.run()
  assert.equal((await f.status()).available,false)
  assert.equal(f.state.calls,0)
})

test('late lookups cannot repopulate a superseded or disposed session', async () => {
  const f = fixture('prune')
  for (const disposed of [false,true]) {
    const started = Promise.withResolvers(), late = Promise.withResolvers()
    f.ctx.llm.resolveModelInfo = () => { started.resolve(); return late.promise }
    const first = f.run()
    await started.promise
    if (disposed) f.hooks['agent/disposed']({agent:f.agent})
    else await f.run({modelSelection:{provider:'p',model:'other'}})
    late.resolve({context:{contextWindow:8000}})
    await first
    assert.equal(f.state.calls,0)
    assert.equal((await f.status()).available,false)
  }
})

test('a model change invalidates the last estimate before the next step', async () => {
  const f = fixture()
  await f.run()
  assert.ok((await f.status()).measuredAt > 0)
  f.session.requestHeader = () => ({config:{provider:'other',model:'m'}})
  assert.equal(f.services.context.inspect(f.session),null)
})

function installReplacement(session) {
  const message = {toolCallId:'call',content:[{type:'text',text:'original'}]}
  const events = [
    {type:'tool/result',data:{message}},
    {type:'compaction/prune',data:{shadowedSeqs:[0],shadowedRange:{start:0,end:0}}},
    {type:'tool/result',data:{message:{...message,content:[]}},sourceEventSeqs:[0],
      surfaceOp:{op:'replace',startSeq:0,endSeq:0}},
  ]
  session.surface={nodes:[2]}
  session.eventAt=n=>events[n]
  session.isOwnSeq=n=>n>=0 && n<3
  session.deriveEventMessage=e=>e.data.message
  return events
}

for (const mode of ['observe','shadow']) {
  test(mode+' rollback permits opt-in reads without enabling native writes',async()=>{
    const disabled=fixture(mode)
    installReplacement(disabled.session)
    assert.deepEqual((await disabled.status()).recoverable,[])
    assert.equal(disabled.tools.context_read,undefined)
    const f=fixture(mode,{allowRecovery:true})
    const events=installReplacement(f.session)
    const read=()=>f.tools.context_read.execute({seq:0},{agent:f.agent})
    assert.deepEqual((await f.status()).recoverable,[0])
    assert.equal((await read()).text,'original')
    await f.run()
    assert.equal(f.state.calls,0)
    assert.ok(!JSON.stringify(f.events).includes('original'))
    events[2].surfaceOp.endSeq=1
    assert.equal((await read()).available,false)
    events[2].surfaceOp.endSeq=0
    events[1].data.shadowedRange.start=1
    assert.equal((await read()).available,false)
    events[1].data.shadowedRange.start=0
    f.session.header.cwd='/different'
    assert.equal((await read()).available,false)
  })
}

test('new evidence cannot enable a whole-surface writer',async()=>{
  const f=fixture('prune')
  f.session.surface={nodes:[7]}
  f.services.toolResultPruner.pruneSession=()=>{
    f.state.calls++
    f.session.surface.nodes=[7+f.state.calls]
    throw Error('partial')
  }
  for(let i=0;i<5;i++) await f.run()
  assert.equal(f.state.calls,0)
  assert.equal((await f.status()).fallback,'no-scoped-adapter')
  f.session.surface.nodes.push(20)
  await f.run()
  assert.equal(f.state.calls,0)
})

test('recovery option requires a boolean',()=>{
  assert.throws(()=>fixture('observe',{allowRecovery:'false'}),/Invalid context/)
})

test('prune requires recovery and a visible surface, including before the first read',async()=>{
  assert.throws(()=>fixture('prune',{allowRecovery:false}),/Invalid context/)
  const f=fixture('prune')
  delete f.session.surface
  await f.run()
  assert.equal((await f.status()).action,'unavailable')
  assert.equal(f.state.calls,0)
  installReplacement(f.session)
  f.session.header.cwd='/other'
  assert.deepEqual((await f.status()).recoverable,[])
})

test('recovery rejects mismatched calls, hidden replacements and foreign markers',async()=>{
  const f=fixture('observe',{allowRecovery:true})
  const events=installReplacement(f.session)
  const read=()=>f.tools.context_read.execute({seq:0},{agent:f.agent})
  assert.equal((await read()).available,true)
  events[2].data.message.toolCallId='other'
  assert.equal((await read()).available,false)
  events[2].data.message.toolCallId='call'
  f.session.isOwnSeq=n=>n!==1
  assert.equal((await read()).available,false)
  f.session.isOwnSeq=()=>true
  f.session.surface.nodes=[]
  assert.equal((await read()).available,false)
})

function historyFixture() {
  const f=fixture('shadow')
  const events=[], nodes=[]
  for(let turn=1;turn<=4;turn++){
    const callId='call'+turn, step=1
    events.push({type:'turn/start',data:{turn}},{type:'tool/call',data:{turn,step,callId}})
    nodes.push(events.length)
    events.push({type:'tool/result',sourceEventSeqs:[events.length-1],
      data:{turn,step,message:{toolCallId:callId,isError:false,content:[{type:'text',text:'private'}]}}})
    if(turn<4) events.push({type:'turn/end',data:{turn,reason:{kind:'completed'}}})
  }
  // Four extra visible nodes make every result older than the node-only cutoff.
  for(let i=0;i<4;i++) {nodes.push(events.length); events.push({type:'assistant/message'})}
  Object.assign(f.session,{surface:{nodes,contentGeneration:1},seq:events.length,
    eventAt:n=>events[n],isOwnSeq:n=>n>=0&&n<events.length,deriveEventMessage:e=>e.data.message})
  f.services.toolResultPruner.pruneContent=()=>[{type:'text',text:'x'}]
  f.ctx.tokenMeter.estimateMessage=m=>m.content[0]?.text?.length ?? 100
  return {...f,log:events}
}

test('shadow protects open and two recent completed turns and invalidates stale previews',async()=>{
  const f=historyFixture()
  await f.run({turn:4})
  assert.deepEqual((await f.status()).proposal.candidates,[2])
  f.session.surface.contentGeneration++
  assert.equal((await f.status()).proposal,undefined)
  assert.equal(f.state.calls,0)
})

test('shadow rejects orphaned, mismatched, failed and unclosed tool evidence',async()=>{
  for(const change of [
    log=>{log[2].sourceEventSeqs=[]},log=>{log[1].data.callId='other'},
    log=>{log[1].data.step=2},log=>{log[3].data.reason.kind='aborted'},
    log=>{log[2].data.message.isError=true},log=>{log[2].data.message.isError=undefined},
    log=>{log[2].data.message.content.push({type:'image'})},
    log=>{log[3].type='step/end'}
  ]){
    const f=historyFixture()
    change(f.log)
    await f.run({turn:4})
    assert.deepEqual((await f.status()).proposal?.candidates??[],[])
    assert.equal(f.state.calls,0)
  }
})

test('an unsettled parallel sibling protects an otherwise valid result', async()=>{
  const f=historyFixture()
  // Replace the first turn end with a pending call and close it one event later.
  const log=f.log.slice()
  log.splice(3,0,{type:'tool/call',data:{callId:'pending',turn:1,step:1}})
  for(const event of log.slice(4)) if(event.sourceEventSeqs) event.sourceEventSeqs[0]++
  f.session.surface.nodes=f.session.surface.nodes.map(n=>n>2?n+1:n)
  f.session.seq=log.length
  f.session.isOwnSeq=n=>n>=0&&n<log.length
  f.session.eventAt=n=>log[n]
  await f.run({turn:4})
  assert.deepEqual((await f.status()).proposal.candidates,[])
  assert.equal(f.state.calls,0)
})

test('automatic recall allowance uses the current meter and rejects stale scope',async()=>{
  const f=fixture()
  f.session.surface.contentGeneration=1
  const allowance=()=>f.services.context.recallBudget(f.session)
  assert.equal(allowance(),null)
  await f.run()
  assert.equal(allowance(),400)
  f.state.tokens=7100
  assert.equal(allowance(),100)
  f.state.tokens=7300
  assert.equal(allowance(),0)
  f.session.surface.contentGeneration++
  assert.equal(allowance(),null)
  await f.run()
  f.session.header.cwd='/other'
  assert.equal(allowance(),null)
  f.session.header.cwd='/project'
  f.session.requestHeader=()=>({config:{provider:'p',model:'other'}})
  assert.equal(allowance(),null)
})

test('parallel recall shares one step allowance and old claims cannot debit a new step',async()=>{
  const f=fixture()
  await f.run()
  const svc=f.services.context
  const first=svc.recallWindow(f.session), second=svc.recallWindow(f.session)
  assert.equal(first.remaining,400)
  assert.equal(second.claim(300),true)
  assert.equal(first.claim(101),false)
  assert.equal(first.claim(100),true)
  assert.equal(svc.recallBudget(f.session),0)
  await f.run()
  assert.equal(first.claim(1),false)
  assert.equal(svc.recallBudget(f.session),400)
  const pending=svc.recallWindow(f.session)
  f.state.tokens=7160
  assert.equal(pending.claim(41),false)
  assert.equal(pending.claim(40),true)
  assert.equal(svc.recallBudget(f.session),0)
  f.hooks['agent/disposed']({agent:f.agent})
  assert.equal(pending.claim(1),false)
})

test('prune rechecks append-only changes, cancellation and route before publishing a preview',async()=>{
  for (const change of ['append','cancel','route','dispose']){
    const f=fixture('prune'), controller=new AbortController()
    const meter=f.ctx.tokenMeter.measure
    f.ctx.tokenMeter.measure=()=>{
      if(change==='append') f.session.surface.nodes.push(8)
      if(change==='cancel') controller.abort()
      if(change==='route') f.session.requestHeader=()=>({config:{provider:'new',model:'m'}})
      if(change==='dispose') f.hooks['agent/disposed']({agent:f.agent})
      return meter()
    }
    await f.run({signal:controller.signal})
    assert.equal(f.state.calls,0,change)
    assert.equal((await f.status()).available,false)
  }
})

test('same-route limit changes invalidate pending claims and stale measurements',async()=>{
  const f=fixture()
  await f.run()
  const svc=f.services.context, pending=svc.recallWindow(f.session)
  assert.equal(pending.remaining,400)
  f.session.requestHeader().config.maxTokens=9000
  assert.equal(pending.claim(1),false)
  assert.equal(svc.recallBudget(f.session),null)
  assert.equal((await f.status()).available,false)
  await f.run()
  assert.equal(svc.recallBudget(f.session),0)
})

test('append without a generation change invalidates preview',async()=>{
  const f=historyFixture()
  await f.run({turn:4})
  assert.ok((await f.status()).proposal)
  f.session.surface.nodes.push(999)
  assert.equal((await f.status()).proposal,undefined)
})

test('model metadata and mid-lookup header changes cannot authorize stale recall',async()=>{
  const f=fixture()
  const info=f.ctx.llm.resolveModelInfo()
  f.ctx.llm.resolveModelInfo=()=>info
  await f.run()
  const pending=f.services.context.recallWindow(f.session)
  info.context.contextWindow=7000
  assert.equal(pending.claim(1),false)
  assert.equal((await f.status()).invalidated,'model-limits-changed')
  f.ctx.llm.resolveModelInfo=()=>{
    f.session.requestHeader().config.maxTokens=3000
    return info
  }
  await f.run()
  assert.equal((await f.status()).available,false)
})

test('actual replacements and repeated recovery pages are independent of preview and billing',async()=>{
  const f=fixture('shadow',{allowRecovery:true})
  const events=installReplacement(f.session)
  f.ctx.tokenMeter.estimateMessage=m=>Array.isArray(m.content)?m.content.reduce((n,b)=>n+b.text.length,0):100
  await f.run()
  const get=()=>f.services.context.inspect(f.session,{accounting:true}).accounting
  assert.equal(f.services.context.inspect(f.session).accounting,undefined)
  assert.deepEqual(get(),{pairs:1,partial:false,reductionTokens:8,pages:0,readTokens:0})
  const read=seq=>f.tools.context_read.execute({seq},{agent:f.agent})
  assert.equal((await read(1)).available,false)
  const first=await read(0)
  assert.equal(first.text,'original')
  await read(0)
  assert.equal(get().pages,2)
  assert.equal(get().readTokens,2*JSON.stringify(first).length)
  events[2].data.message.content=[{type:'text',text:'much longer'}]
  assert.equal(get().reductionTokens,-3)
  events[2].surfaceOp.endSeq=7
  assert.equal(get().reductionTokens,null)
  assert.equal(get().pairs,0)
  assert.ok(!JSON.stringify([get(),f.events]).includes('original'))
  f.hooks['agent/disposed']({agent:f.agent})
  assert.equal((await f.status()).accounting.pages,0)
})

test('recovery metering fails open without inventing savings or charging denied reads',async()=>{
  const f=fixture('observe',{allowRecovery:true})
  installReplacement(f.session)
  f.ctx.tokenMeter.estimateMessage=()=>{throw Error('meter unavailable')}
  const read=()=>f.tools.context_read.execute({seq:0},{agent:f.agent})
  assert.equal((await read()).text,'original')
  assert.deepEqual((await f.status()).accounting,{pairs:0,partial:true,reductionTokens:null,pages:1,readTokens:null})
  f.session.header.version++
  assert.equal((await read()).available,false)
  assert.equal((await f.status()).accounting,null)
  const disabled=fixture('observe')
  installReplacement(disabled.session)
  assert.equal((await disabled.status()).accounting,null)
})

async function web(f,kind='owner',query='sessionId=s1',method='GET') {
  const route=f.state.route
  assert.equal(route.path,'/context-status/session')
  assert.equal(route.auth,'required')
  const result={}
  await route.handler({method,url:route.path+'?'+query},{
    writeHead(code,headers){result.code=code; assert.match(headers['cache-control'],/no-store/)},
    end(text){result.body=JSON.parse(text)}
  },{principal:{kind}})
  return result
}

test('Context tab authorizes before inspection and returns only scoped aggregates',async()=>{
  const f=historyFixture()
  let reads=0
  f.services.memoryPinStats={inspect(){reads++;return {included:0,omitted:1,text:'private'}}}
  await f.run({turn:4})
  assert.deepEqual(await web(f,'guest'),{code:403,body:{}})
  assert.equal((await web(f,'owner','')).code,400)
  assert.equal((await web(f,'owner','sessionId=s1&sessionId=x')).code,400)
  assert.equal((await web(f,'owner','sessionId=s1','POST')).code,405)
  assert.deepEqual((await web(f,'owner','sessionId=x')).body,{sessionId:'x',available:false})
  assert.equal(reads,0)
  const {code,body}=await web(f)
  assert.equal(code,200)
  assert.equal(body.proposal.count,1)
  assert.deepEqual(body.memory,{included:0,omitted:1})
  assert.equal(body.version,1)
  assert.equal(body.budget,8000)
  assert.equal(body.safety.mutation,'none')
  assert.doesNotMatch(JSON.stringify(body),/private|project|candidates|recoverable|callId|seq|offset/)
  f.session.seq++
  assert.equal((await web(f)).body.action,'unavailable')
  assert.equal((await web(f)).body.proposal,undefined)
  assert.equal(f.state.calls,0)
})

test('Context tab handles missing estimates, invalidation and optional service failures',async()=>{
  const f=fixture('prune')
  const empty=(await web(f)).body
  assert.equal(empty.available,false)
  assert.equal(empty.safety.recovery,true)
  assert.equal(empty.accounting.pages,0)
  f.services.memoryPinStats={inspect(){throw Error('private')}}
  await f.run()
  const {body}=await web(f)
  assert.equal(body.fallback,'no-scoped-adapter')
  assert.equal(body.memory,undefined)
  f.session.requestHeader().config.maxTokens=3000
  assert.equal((await web(f)).body.invalidated,'model-limits-changed')
  await f.run()
  f.services.memoryPinStats={inspect(){f.session.header.cwd='private';return {included:1,omitted:0}}}
  assert.deepEqual((await web(f)).body,{sessionId:'s1',available:false})
})

test('Context owner budget reuses one host measurement and the native breakdown',async()=>{
  const f=fixture()
  f.session.surface.nodes=[1,3,5,7,8]
  f.ctx.tokenMeter.measure=()=>({logRevision:10,totalTokens:1800,surfaceTokens:1500,
    baseline:{kind:'usage',usage:{private:1}},nodes:[]})
  f.ctx.sessionProjections={getProjections:()=>({asOfSeq:10,values:{contextBreakdown:{
    systemTokens:100,toolsTokens:200,messageTokens:1200,
  }}})}
  await f.run()
  const {body}=await web(f)
  assert.equal(body.tokens,1900)
  assert.deepEqual(body.composition,{source:'host-context-breakdown',basis:'usage',
    system:100,tools:200,messages:1200,pending:100,surfaceTokens:1500,measuredTokens:1800})
  assert.doesNotMatch(JSON.stringify(body),/private|logRevision|"seq"/)
  assert.equal((await f.status()).composition,undefined)
  f.session.requestHeader().config.maxTokens=3000
  assert.equal((await web(f)).body.composition,undefined)
})

test('Context uses bounded native composition and drops cursor mismatches without dropping pressure',async()=>{
  const f=fixture()
  const nodes=Array.from({length:260},(_,seq)=>({seq,tokens:1}))
  f.session.surface.nodes=nodes.map(node=>node.seq)
  f.session.seq=260
  let reads=0
  f.session.eventAt=()=>{reads++;return {type:'tool/result'}}
  const measured={logRevision:260,totalTokens:270,surfaceTokens:260,baseline:{kind:'estimated'},nodes}
  f.ctx.tokenMeter.measure=()=>measured
  f.ctx.sessionProjections={getProjections:()=>({asOfSeq:260,values:{contextBreakdown:{
    systemTokens:0,toolsTokens:0,messageTokens:260,
  }}})}
  await f.run()
  assert.equal(reads,0)
  const {composition}= (await web(f)).body
  assert.deepEqual(composition,{source:'host-context-breakdown',basis:'estimated',
    system:0,tools:0,messages:260,pending:100,surfaceTokens:260,measuredTokens:270})
  for (const patch of [{logRevision:259},{baseline:null}]) {
    f.ctx.tokenMeter.measure=()=>({...measured,...patch})
    await f.run()
    const {body}=await web(f)
    assert.equal(body.tokens,370)
    assert.equal(body.composition,undefined)
    assert.equal(reads,0)
  }
  f.ctx.tokenMeter.measure=()=>measured
  f.ctx.sessionProjections.getProjections=()=>({asOfSeq:259,values:{contextBreakdown:{
    systemTokens:0,toolsTokens:0,messageTokens:260,
  }}})
  await f.run()
  assert.equal((await web(f)).body.composition,undefined)
  assert.equal(reads,0)
})

test('Context history stays bounded, ordered and outside the tool result',async()=>{
  const f=fixture()
  const expected=[]
  for(let i=0;i<HISTORY_LIMIT+3;i++){
    f.state.tokens=1000+i*100
    await f.run()
    expected.push(f.state.tokens+100)
  }
  const tool=await f.status()
  assert.equal('history' in tool,false)
  assert.equal(tool.tokens,expected.at(-1))
  const {body}=await web(f)
  assert.equal(body.history.length,HISTORY_LIMIT)
  assert.deepEqual(body.history.map(entry=>entry.tokens),expected.slice(-HISTORY_LIMIT))
  for(const entry of body.history) assert.deepEqual(Object.keys(entry).sort(),[...HISTORY_FIELDS].sort())
  assert.equal(body.history.at(-1).tokens,body.tokens)
  assert.equal(body.history.at(-1).mode,body.mode)
  assert.equal(body.history.at(-1).action,body.action)
  assert.equal(body.history.at(-1).band,body.band)
  assert.equal(body.history.at(-1).pressure,body.pressure)
  assert.equal(body.history.at(-1).budget,body.budget)
  assert.equal(body.history.at(-1).reserve,body.reserve)
  assert.equal(body.history.at(-1).window,body.window)
  assert.equal(body.history.at(-1).remaining,body.remaining)
})

test('Context history records metadata only and clears on scope change or disposal',async()=>{
  const f=historyFixture()
  f.services.memoryPinStats={inspect:()=>({included:1,omitted:0,text:'private-pin'})}
  await f.run({turn:4})
  let body=(await web(f)).body
  assert.equal(body.history.length,1)
  assert.doesNotMatch(JSON.stringify(body.history),
    /private|candidate|seq|composition|recoverable|callId|original|proposal|memory|pin/i)
  await f.run({turn:4})
  assert.equal((await web(f)).body.history.length,2)
  f.session.header.cwd='/different'
  await f.run({turn:4})
  body=(await web(f)).body
  assert.equal(body.history.length,1)
  assert.equal(body.history[0].tokens,body.tokens)
  f.session.header.cwd='/project'
  assert.equal((await web(f)).body.history,undefined)
  await f.run({turn:4})
  body=(await web(f)).body
  assert.equal(body.history.length,1)
  assert.equal(body.history[0].tokens,body.tokens)
  f.hooks['agent/disposed']({agent:f.agent})
  assert.equal((await web(f)).body.history,undefined)
  await f.run({turn:4})
  body=(await web(f)).body
  assert.equal(body.history.length,1)
  assert.equal(body.history[0].tokens,body.tokens)
})

test('Context history helper bounds appends and validates every projected record',()=>{
  assert.equal(HISTORY_LIMIT,16)
  const valid={measuredAt:1,mode:'shadow',action:'none',band:'normal',pressure:'normal',
    tokens:10,budget:100,reserve:10,window:110,remaining:90}
  assert.deepEqual(projectHistory([valid]),[valid])
  assert.deepEqual(projectHistory([{...valid,secret:'private'}]),[valid])
  assert.deepEqual(projectHistory([valid,{...valid,mode:'prune'}]),[valid])
  assert.deepEqual(projectHistory([valid,{...valid,remaining:1}]),[valid])
  assert.deepEqual(projectHistory([valid,{...valid,tokens:-1}]),[valid])
  assert.equal(projectHistory([null]),undefined)
  assert.equal(projectHistory(Array.from({length:HISTORY_LIMIT+1},()=>valid)),undefined)
  assert.equal(projectHistory(valid),undefined)
  let records=[]
  for(const token of [1,2,3]) records=appendHistory(records,{...valid,tokens:token,remaining:100-token},2)
  assert.deepEqual(records.map(entry=>entry.tokens),[2,3])
  assert.deepEqual(appendHistory(records,{...valid,mode:'prune'}).map(entry=>entry.tokens),[2,3])
})

test('context_read tolerates an unavailable host deriveEventMessage', async () => {
  const f = fixture('observe', { allowRecovery: true })
  installReplacement(f.session)
  const read = () => f.tools.context_read.execute({ seq: 0 }, { agent: f.agent })
  assert.equal((await read()).text, 'original')
  // A throwing host deriveEventMessage must not propagate as a TypeError; the
  // event.message fallback keeps the owned read working.
  f.session.deriveEventMessage = () => { throw new Error('host unavailable') }
  assert.equal((await read()).text, 'original')
})

test('owned enumeration forwards the caller signal and never reads after cancel', async () => {
  const f = fixture('observe', { allowRecovery: true })
  const events = installReplacement(f.session)
  const calls = { readSurface: 0, readEvent: 0 }
  f.services.sessionQuery = {
    readEvent: async () => { calls.readEvent += 1; return { session: f.session.header, target: events[0] } },
    readSurface: async () => { calls.readSurface += 1; return { session: f.session.header, capturedThroughSeq: f.session.seq - 1, events: [events[2]] } },
  }
  const abort = new AbortController()
  abort.abort()
  const status = await f.tools.context_status.execute({ offset: 0 }, { agent: f.agent, signal: abort.signal })
  assert.equal(status.available, false)
  assert.equal(calls.readSurface, 0, 'pre-aborted context_status must not call native readSurface')
  await f.tools.context_read.execute({ seq: 0, offset: 0 }, { agent: f.agent, signal: abort.signal })
  assert.equal(calls.readSurface, 0, 'pre-aborted context_read must not enumerate via native readSurface')
  assert.equal(calls.readEvent, 0, 'pre-aborted context_read must not call native readEvent')
})
