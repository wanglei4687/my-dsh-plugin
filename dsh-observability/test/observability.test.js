import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { createCapture } from '../capture.js'
import { createTraceCapture } from '../capture-trace.js'
import { createWriter } from '../writer.js'
import { openDatabase } from '../database.js'
import { apply, settings } from '../index.js'
const secret = 'CANARY-content-should-never-be-stored'
const sample = id => ({id,header:{version:4,cwd:'/private/'+secret},isOwnSeq:seq=>seq>=0})
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'dsh-observability-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  return {dir, config:settings({databasePath:join(dir,'test.sqlite3'),pricing:[
    {provider:'mock',model:'fixture',currency:'USD',effectiveFrom:'2020-01-01',input:1,output:2,cacheRead:.5}]})}
}
const all = {from:0,to:Date.now()+86400000,offset:0}

test('V4 events, retry, fork, concurrent tools, exact usage, links and privacy through the worker',async t=>{
  const {config,dir} = await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('parent'), agent={session:s}
  const now=Date.now(), uuid='12345678-1111-2222-3333-444444444444'
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(-1,'turn/start',{turn:55})
  ev(0,'turn/start',{turn:1})
  ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'},tools:[secret]}})
  // Use the event fixture's clock for live frames even under worker contention.
  t.mock.timers.enable({apis:['Date'],now:now+2})
  c.stream({agent,frame:{type:'start',attemptId:'first',turn:1,step:1}})
  ev(3,'assistant/attempt',{turn:1,step:1,stream:[{type:'chunk',time:now+3,chunk:{type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:secret}}}}]})
  c.note({agent,turn:1,step:1,provider:'mock',failure:{code:'RATE_LIMIT',message:secret}},'agent/request-error')
  t.mock.timers.tick(2)
  c.stream({agent,frame:{type:'start',attemptId:'second',turn:1,step:1}})
  t.mock.timers.reset()
  const message = {turn:1,step:1,message:{source:{kind:'model',provider:'mock',model:'fixture'},content:[secret]},
    stream:[{type:'text-chunks',time0:now+5,texts:[secret],dt:[0]}],
    usage:{inputTokens:10,cacheReadTokens:3,outputTokens:4,reasoningTokens:2}}
  ev(5,'assistant/message',message)
  ev(5,'assistant/message',message)
  for (const [i,call] of ['a','b'].entries()) ev(6+i,'tool/call',{turn:1,step:1,name:'memory_search',callId:call,arguments:secret})
  for (const [i,call] of ['b','a'].entries()) {
    c.tool({agent,callId:call,name:'memory_search'},{isError:false,value:{memories:i ? [] : [{content:secret}],fallback:!i,mode:'keyword'}})
    ev(8+i,'tool/result',{turn:1,step:1,message:{toolCallId:call,content:[secret]}})
  }
  ev(10,'tool/call',{turn:1,step:1,name:'select_subagent_model',callId:'route'})
  c.tool({agent,callId:'route',name:'select_subagent_model'},{isError:false,value:{
    route:{provider:'mock',model:'fixture'},descriptionPrefix:'[route-'+uuid+']',reason:secret}})
  ev(11,'tool/result',{turn:1,step:1,message:{toolCallId:'route'}})
  const child=sample('child')
  Object.assign(child.header,{parentSession:'parent',origin:'subagent',delegationDepth:1})
  ev(12,'turn/start',{turn:2},child)
  ev(13,'subagent/descriptor',{label:'[route-'+uuid+'] '+secret,agentProvider:'mock',agentModel:'fixture'},child)
  ev(14,'turn/end',{turn:2,reason:{kind:'aborted'}},child)
  ev(15,'step/end',{turn:1,step:1})
  ev(16,'turn/end',{turn:1,reason:{kind:'completed'}})
  const q=await writer.query({...all,view:'overview'})
  const health=await writer.query({...all,view:'health',provider:'mock',model:'fixture'})
  assert.equal(health.successRate,.5)
  assert.equal(health.samples,2)
  assert.equal((await writer.query({...all,view:'health',provider:'other',model:'fixture'})).successRate,null)
  assert.equal(q.attempts,2); assert.equal(q.tokens.total,17); assert.equal(q.usageKnown,1)
  assert.equal(q.costs['USD estimate'],.0000195); assert.equal(q.turnP95,16)
  assert.equal(q.turns.aborted,1); assert.equal(q.turns.completed,1)
  const {rows} = await writer.query({...all,view:'timeline',sid:'parent'})
  assert.equal(rows.find(r=>r.call==='b').hits,1)
  assert.equal(rows.find(r=>r.call==='a').hits,0)
  assert.equal(rows.find(r=>r.call==='a').durationMs,3)
  assert.equal(rows.find(r=>r.call==='route').related.sid,'child')
  assert.equal(rows.find(r=>r.kind==='model' && r.usage).firstChunkMs,1)
  const childRows = await writer.query({...all,view:'timeline',sid:'child'})
  assert.equal(childRows.rows.find(r=>r.kind==='delegation').related.recommended.model,'fixture')
  for (const path of await readdir(dir)) assert.equal((await readFile(join(dir,path))).includes(secret),false)
})

test('format upgrades, out-of-order delivery, TTL, transactional writes and restart',async t=>{
  const {config}=await fixture(t)
  const now=Date.now(), data=[]
  const c=createCapture(r=>data.push(r),{invalid:0,unknown:0})
  for (const v of [3,4]) {
    const s=sample('one'); s.header.version=v
    c.event(s,{type:'turn/end',seq:8,time:now+40,data:{turn:2,reason:{kind:'completed'}}})
    c.event(s,{type:'turn/start',seq:7,time:now,data:{turn:2}})
  }
  let db=openDatabase(config,'first')
  db.write(data);db.write(data)
  assert.equal(db.query({...all,view:'overview'}).turns.completed,1)
  assert.equal(db.query({...all,sid:'one',version:3}).rows[0].durationMs,40)
  const row={...data[1],sid:'orphan',time:now-31*86400000,patch:{start:now-31*86400000}}
  db.write([row]);db.close()
  db=openDatabase(config,'next')
  assert.equal(db.query({...all,sid:'orphan'}).rows[0].status,'incomplete')
  db.prune(now)
  assert.equal(db.query({...all,sid:'orphan'}).rows.length,0)
  db.close()
})

test('owner-only routes, optional projections, waterfall integrity and worker failure isolation',async t=>{
  const {config}=await fixture(t), handlers={},routes={},off=[]
  const ctx={sessions:new Map(),baseUrl:'',get:()=>undefined,on:(key,cb)=>{handlers[key]=cb},
    webServer:{register(route){routes[route.path]=route; return ()=>delete routes[route.path]}},
    effect(fn){off.push(fn())}, inject(keys,fn){if(keys[0]==='webServer') fn(ctx)}}
  apply(ctx,{databasePath:config.databasePath})
  t.after(async()=>{for (const dispose of off.reverse()) await dispose?.()})
  const s=sample('one'),payload={agent:{session:s},turn:1,step:2}
  const nextResult={kind:'retry'}
  let calls=0
  assert.equal(await handlers['agent/request-error'](payload,()=>{calls++;return nextResult}),nextResult)
  assert.equal(calls,1)
  await assert.rejects(async()=>handlers['agent/request-error'](payload,()=>Promise.reject(Error('unchanged'))),/unchanged/)
  const finishPayload = { ...payload, config:{provider:'mock',model:'fixture'},
    reason:{kind:'error',failure:{code:'RATE_LIMIT',message:secret}} }
  assert.equal(await handlers['agent/request-finish'](finishPayload,()=>{calls++;return nextResult}),nextResult)
  assert.equal(await handlers['agent/request-finish']({...finishPayload,reason:{kind:'stop'}},()=>{calls++;return nextResult}),nextResult)
  assert.equal(calls,3)
  async function http(view,url,role,method='GET'){
    let status,body
    const route=routes['/observability/'+view]
    assert.equal(route.auth,'required')
    await route.handler({url,method},{writeHead(c){status=c},end(b){body=JSON.parse(b)}},{principal:{kind:role}})
    return {status,body}
  }
  assert.equal((await http('timeline','/?sessionId=one','member')).status,403)
  assert.equal((await http('timeline','/?offset=-1','owner')).status,400)
  assert.equal((await http('overview','/','owner','POST')).status,405)
  assert.equal((await http('overview','/','member')).status,403)
  const detail=await http('timeline','/?sessionId=one','owner')
  assert.equal(detail.status,200); assert.equal(detail.body.host.mode,'history')
  assert.equal(detail.body.rows.length,3)
  const finish = detail.body.rows.find(row=>row.provider==='mock' && row.failure?.code==='RATE_LIMIT')
  assert.equal(finish.turn,1)
  assert.equal(finish.step,2)
  assert.ok(!JSON.stringify(detail).includes(secret))
  assert.equal(detail.body.liveContext,null)
  ctx.sessions.set('one',s)
  const measuredAt = Date.now()
  const snapshot = {measuredAt,tokens:900,budget:1000,mode:'shadow',action:'proposed',pruned:0,
    proposal:{estimatedSavings:99,candidates:[789,999],partial:true},private:secret}
  let reads = 0
  ctx.get = key => key === 'context' ? {inspect(session){reads++;assert.equal(session,s);return snapshot}} : undefined
  const fetchContext = async (suffix='',role='owner') => (await http('timeline','/?sessionId=one'+suffix,role)).body.liveContext
  assert.equal(await fetchContext('','member'),undefined)
  assert.equal(await fetchContext('&version=3'),null)
  assert.equal(await fetchContext('&model=model'),undefined)
  assert.equal(reads,0)
  assert.deepEqual(await fetchContext('&version=4'),{measuredAt,tokens:900,budget:1000,mode:'shadow',action:'proposed',
    pruned:0,preview:{savings:99,candidates:2,partial:true}})
  Object.assign(snapshot,{fallback:'no-scoped-adapter',reserve:200,window:1200})
  assert.equal((await fetchContext()).reserve,200)
  assert.equal((await fetchContext()).previewOnly,true)
  Object.assign(snapshot,{fallback:secret,window:100})
  assert.equal((await fetchContext()).reserve,undefined)
  assert.equal((await fetchContext()).previewOnly,undefined)
  snapshot.accounting={pairs:1,partial:true,reductionTokens:150,pages:3,readTokens:null,secret}
  assert.deepEqual((await fetchContext()).accounting,{pairs:1,partial:true,reductionTokens:150,pages:3,readTokens:null})
  snapshot.accounting.pairs=0
  assert.equal((await fetchContext()).accounting,undefined)
  snapshot.action=secret
  assert.equal(await fetchContext(),null)
  for (const inspect of [()=>{throw Error(secret)},()=>Promise.reject(Error(secret)),()=>new Promise(()=>{})]) {
    ctx.get = k => k === 'context' ? {inspect} : undefined
    assert.equal(await fetchContext(),null)
  }
  ctx.get = () => undefined
  const lock=new DatabaseSync(config.databasePath)
  try {
    lock.exec('BEGIN IMMEDIATE')
    handlers['session/event'](s,{type:'turn/start',seq:0,time:Date.now(),data:{turn:1}})
    await http('timeline','/','owner')
    const st=await http('status','/','owner')
    assert.equal(st.body.dropped,1)
  } finally { lock.exec('ROLLBACK'); lock.close() }
  handlers['session/event'](s,{type:'turn/start',seq:1,time:Date.now(),data:{turn:2}})
  assert.equal((await http('overview','/','owner')).body.turns.incomplete,1)
})

test('streamed usage with embedded cost; top-level cost wins over stream',async t=>{
  const {config} = await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('stream')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    stream:[{type:'chunk',time:now+3,chunk:{type:'usage',usage:{inputTokens:8,outputTokens:2,cost:{amount:0.01,currency:'USD'}}}}]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  ev(6,'turn/start',{turn:2}); ev(7,'step/start',{turn:2,step:1})
  ev(8,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(9,'assistant/message',{turn:2,step:1,message:{source:{provider:'mock',model:'fixture'}},
    usage:{inputTokens:8,outputTokens:2,cost:{amount:0.02,currency:'USD'}},
    stream:[{type:'chunk',time:now+9,chunk:{type:'usage',usage:{inputTokens:8,outputTokens:2,cost:{amount:0.01,currency:'USD'}}}}]})
  ev(10,'step/end',{turn:2,step:1}); ev(11,'turn/end',{turn:2,reason:{kind:'completed'}})
  const {rows} = await writer.query({...all,view:'timeline',sid:'stream'})
  const m1 = rows.find(r=>r.kind==='model' && r.turn===1)
  const m2 = rows.find(r=>r.kind==='model' && r.turn===2)
  assert.equal(m1.usage.totalTokens,10)
  assert.deepEqual(m1.cost,{amount:0.01,currency:'USD',source:'provider'})
  assert.deepEqual(m2.cost,{amount:0.02,currency:'USD',source:'provider'})
  const q=await writer.query({...all,view:'overview'})
  assert.equal(q.tokens.total,20); assert.equal(q.costKnown,2)
  assert.ok(Math.abs(q.costs['USD provider']-0.03)<1e-12)
})

test('total-only streamed usage: retained, no estimate, counted once',async t=>{
  const {config} = await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('totalonly')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    stream:[{type:'chunk',time:now+3,chunk:{type:'usage',usage:{totalTokens:10}}}]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  const q=await writer.query({...all,view:'overview'})
  assert.equal(q.usageKnown,1); assert.equal(q.tokens.total,10); assert.equal(q.costKnown,0)
  assert.deepEqual(q.costs,{})
  const {rows} = await writer.query({...all,view:'timeline',sid:'totalonly'})
  const span = rows.find(r=>r.kind==='model')
  assert.equal(span.usage.totalTokens,10)
  assert.equal(span.usage.inputTokens,undefined)
  assert.equal(span.cost,undefined)
})

test('token knowledge counts split by input/output/total; zero total is known',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('tokens')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},usage:{inputTokens:120}})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  ev(6,'turn/start',{turn:2}); ev(7,'step/start',{turn:2,step:1})
  ev(8,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(9,'assistant/message',{turn:2,step:1,message:{source:{provider:'mock',model:'fixture'}},usage:{totalTokens:0}})
  ev(10,'step/end',{turn:2,step:1}); ev(11,'turn/end',{turn:2,reason:{kind:'completed'}})
  const q=await writer.query({...all,view:'overview'})
  assert.equal(q.attempts,2); assert.equal(q.usageKnown,2)
  assert.equal(q.inputKnown,1); assert.equal(q.outputKnown,0); assert.equal(q.totalKnown,1)
  assert.deepEqual(q.tokens,{input:120,output:0,total:0})
})

test('model call and first chunk latency percentiles are computed independently',async t=>{
  const {config}=await fixture(t)
  const db=openDatabase(config,'o2')
  t.after(()=>db.close())
  const base={sid:'latency',version:4,source:'session',parent:null,child:false,depth:0,kind:'model'}
  db.write([
    {...base,seq:1,time:1000,turn:0,step:1,id:'a',patch:{start:1000,end:1100,firstChunkMs:50}},
    {...base,seq:2,time:2000,turn:1,step:1,id:'b',patch:{start:2000,end:2200}},
  ])
  const q=db.query({...all,view:'overview'})
  assert.equal(q.attempts,2)
  assert.deepEqual(q.modelCalls,{p50:100,p95:200,samples:2})
  assert.deepEqual(q.firstChunk,{p50:50,p95:50,samples:1})
  assert.equal(q.turnSamples,0)
})

// --- V05: field-level usage merge ---
test('V05 standard sample: top total + stream input/output merge to 10/2/12 with estimate',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('merge')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    usage:{totalTokens:12},
    stream:[{type:'chunk',time:now+3,chunk:{type:'usage',usage:{inputTokens:10,outputTokens:2,totalTokens:12}}}]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  const {rows}=await writer.query({...all,view:'timeline',sid:'merge'})
  const m=rows.find(r=>r.kind==='model')
  assert.deepEqual(m.usage,{inputTokens:10,outputTokens:2,totalTokens:12})
  const q=await writer.query({...all,view:'overview'})
  assert.equal(q.attempts,1); assert.equal(q.usageKnown,1); assert.equal(q.costKnown,1)
  assert.ok(Math.abs(q.costs['USD estimate']-0.000014)<1e-12)
})

test('V05 explicit zero wins over stream and is recorded as a conflict',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('zero')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    usage:{inputTokens:0,outputTokens:0},
    stream:[{type:'chunk',time:now+3,chunk:{type:'usage',usage:{inputTokens:10,outputTokens:2,totalTokens:12}}}]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  const {rows}=await writer.query({...all,view:'timeline',sid:'zero'})
  const m=rows.find(r=>r.kind==='model')
  assert.equal(m.usage.inputTokens,0)
  assert.equal(m.usage.outputTokens,0)
  assert.equal(m.usage.totalTokens,12)
  assert.deepEqual(m.usage.conflict,['inputTokens','outputTokens'])
})

test('V05 partial overlap derives total and flags totalEstimated',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('partial')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    usage:{inputTokens:120},
    stream:[{type:'chunk',time:now+3,chunk:{type:'usage',usage:{outputTokens:5}}}]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  const {rows}=await writer.query({...all,view:'timeline',sid:'partial'})
  const m=rows.find(r=>r.kind==='model')
  assert.equal(m.usage.inputTokens,120)
  assert.equal(m.usage.outputTokens,5)
  assert.equal(m.usage.totalTokens,125)
  assert.equal(m.usage.totalEstimated,true)
  assert.equal(m.usage.conflict,undefined)
})

test('V05 repeated identical stream snapshots are taken once, not accumulated',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('dup')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    stream:[
      {type:'chunk',time:now+1,chunk:{type:'usage',usage:{inputTokens:10,outputTokens:2,totalTokens:12}}},
      {type:'chunk',time:now+3,chunk:{type:'usage',usage:{inputTokens:10,outputTokens:2,totalTokens:12}}},
    ]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  const {rows}=await writer.query({...all,view:'timeline',sid:'dup'})
  const m=rows.find(r=>r.kind==='model')
  assert.deepEqual(m.usage,{inputTokens:10,outputTokens:2,totalTokens:12})
})

test('V05 costs group by currency and source independently',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('fx')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},
    stream:[{type:'chunk',time:now+3,chunk:{type:'usage',usage:{inputTokens:10,outputTokens:2,cost:{amount:0.25,currency:'EUR'}}}}]})
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  ev(6,'turn/start',{turn:2}); ev(7,'step/start',{turn:2,step:1})
  ev(8,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  ev(9,'assistant/message',{turn:2,step:1,message:{source:{provider:'mock',model:'fixture'}},
    usage:{inputTokens:10,outputTokens:2}})
  ev(10,'step/end',{turn:2,step:1}); ev(11,'turn/end',{turn:2,reason:{kind:'completed'}})
  const q=await writer.query({...all,view:'overview'})
  assert.equal(q.costKnown,2)
  assert.deepEqual(Object.keys(q.costs).sort(),['EUR provider','USD estimate'])
  assert.ok(Math.abs(q.costs['EUR provider']-0.25)<1e-12)
  assert.ok(Math.abs(q.costs['USD estimate']-0.000014)<1e-12)
})

test('V05 duplicate event delivery does not double usage',async t=>{
  const {config}=await fixture(t), writer = createWriter(config)
  t.after(()=>writer.close())
  const c = createCapture(writer.push,writer.stats), s = sample('repeat')
  const now=Date.now()
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(0,'turn/start',{turn:1}); ev(1,'step/start',{turn:1,step:1})
  ev(2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}})
  const msg={turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},usage:{inputTokens:10,outputTokens:2}}
  ev(3,'assistant/message',msg)
  ev(3,'assistant/message',msg)
  ev(4,'step/end',{turn:1,step:1}); ev(5,'turn/end',{turn:1,reason:{kind:'completed'}})
  const q=await writer.query({...all,view:'overview'})
  assert.equal(q.attempts,1)
  assert.equal(q.tokens.total,12)
})

// --- V06: one delegation's decision → execution → memory are read-only linked ---
test('V06 concurrent child tasks link only by explicit evidence; replayed descriptors stay idempotent',async t=>{
  const {config}=await fixture(t)
  const writer=createWriter(config)
  t.after(()=>writer.close())
  const capture=createCapture(writer.push,writer.stats)
  const now=Date.now()
  const recA='aaaaaaaa-1111-2222-3333-444444444444', recB='bbbbbbbb-1111-2222-3333-444444444444'
  const child=(id,parent)=>{ const s=sample(id); Object.assign(s.header,{parentSession:parent,origin:'subagent',delegationDepth:1}); return s }
  const ev=(s,seq,type,data,time=now+seq)=>capture.event(s,{seq,time,type,data})
  const parent=sample('parent2'), agent={session:parent}
  ev(parent,0,'turn/start',{turn:1},now)
  ev(parent,1,'step/start',{turn:1,step:1},now+1)
  const recommendation=(seq,call,route,id,cost)=>{
    ev(parent,seq,'tool/call',{turn:1,step:1,name:'select_subagent_model',callId:call},now+seq)
    capture.tool({agent,callId:call,name:'select_subagent_model'},{isError:false,value:{route,
      recommendationId:id,policyId:'policy-1',decisionEventId:'event-'+call,decisionCostUsd:cost,
      descriptionPrefix:'[route-'+id+']',task:'redacted digest'}})
    ev(parent,seq+1,'tool/result',{turn:1,step:1,message:{toolCallId:call}},now+seq+1)
  }
  recommendation(2,'rc1',{provider:'mock',model:'A'},recA,.004)
  recommendation(4,'rc2',{provider:'mock',model:'B'},recB,.002)
  ev(parent,6,'step/end',{turn:1,step:1},now+6)
  ev(parent,7,'turn/end',{turn:1,reason:{kind:'completed'}},now+7)
  const childA=child('childA','parent2'), childB=child('childB','parent2'), childC=child('childC','parent2')
  function childRun(session,label,model,reported,cost){
    const a={session}, base=now+20
    ev(session,0,'turn/start',{turn:1},base)
    ev(session,1,'subagent/descriptor',{label:'[route-'+label+'] task',agentProvider:'mock',agentModel:'A'},base+1)
    ev(session,2,'request/header',{header:{config:{provider:'mock',model}}},base+2)
    capture.stream({agent:a,frame:{type:'start',attemptId:session.id,turn:1,step:1}})
    ev(session,3,'step/start',{turn:1,step:1},base+3)
    ev(session,4,'assistant/message',{turn:1,step:1,
      ...(reported?{message:{source:{provider:'mock',model:reported}}}:{message:{content:['no source']}}),
      stream:[{type:'chunk',time:Date.now()+10,chunk:{type:'text-delta',text:'visible'}}],
      usage:{inputTokens:5,outputTokens:1,cost:{amount:.01,currency:'USD'}}},base+20)
    ev(session,5,'step/end',{turn:1,step:1},base+21)
    ev(session,6,'turn/end',{turn:1,reason:{kind:'completed'}},base+22)
  }
  childRun(childA,recA,'B','C')
  childRun(childB,recB,'B2',null)
  childRun(childC,recA,'Q','R')
  const overview=async w=>w.query({...all,view:'overview'})
  const first=await overview(writer)
  assert.equal(first.attempts,3)
  assert.ok(Math.abs(first.costs['USD provider']-.03)<1e-12)
  assert.deepEqual(first.decisionCost,{'USD routing-decision':.006})
  assert.equal(first.decisionCostSamples,2)

  const detail=async w=>{
    const parentRows=(await w.query({...all,view:'timeline',sid:'parent2'})).rows
    const rc1=parentRows.find(r=>r.call==='rc1'), rc2=parentRows.find(r=>r.call==='rc2')
    assert.equal(rc1.recommended.model,'A')
    assert.equal(rc2.recommended.model,'B')
    // Two child sessions share the same tag: list both, mark ambiguity, never merge calls.
    assert.equal(rc1.expansions.length,2); assert.equal(rc1.ambiguous,true)
    const byChild=Object.fromEntries(rc1.expansions.map(e=>[e.sid,e]))
    assert.deepEqual(byChild.childA.calls.filter(c=>c.kind==='model').map(c=>c.reported?.model),['C'])
    assert.deepEqual(byChild.childC.calls.filter(c=>c.kind==='model').map(c=>c.reported?.model),['R'])
    // A different recommendation expands to exactly its own child.
    assert.equal(rc2.expansions.length,1); assert.equal(rc2.expansions[0].sid,'childB'); assert.equal(rc2.ambiguous,false)
    const bCall=rc2.expansions[0].calls.find(c=>c.kind==='model')
    assert.equal(bCall.requested.model,'B2'); assert.equal(bCall.reported,undefined)
    for (const [sid,model,report] of [['childA','B','C'],['childB','B2',undefined],['childC','Q','R']]) {
      const rows=(await w.query({...all,view:'timeline',sid})).rows
      assert.ok(rows.every(r=>r.sid===sid))
      const attempt=rows.find(r=>r.kind==='model')
      assert.equal(attempt.requested.model,model)
      assert.equal(attempt.reported?.model,report)
      const delegation=rows.find(r=>r.kind==='delegation')
      assert.equal(delegation.related.sid,'parent2')
      assert.equal(delegation.ambiguous,sid!=='childB')
    }
    return {parentRows}
  }
  await detail(writer)
  // Replay the same descriptors, then restart the plugin on the same database.
  childRun(childA,recA,'B','C'); childRun(childB,recB,'B2',null); childRun(childC,recA,'Q','R')
  assert.equal((await overview(writer)).attempts,3)
  await writer.close()
  const restarted=createWriter(config)
  t.after(()=>restarted.close())
  assert.equal((await overview(restarted)).attempts,3)
  await detail(restarted)
})

// --- V09: latency semantics use explicit evidence only ---
test('V09 call first chunk, first visible text, turn-first and call duration are measured separately',async t=>{
  const {config}=await fixture(t)
  t.mock.timers.enable({apis:['Date'],now:900})
  const writer=createWriter(config)
  t.after(()=>writer.close())
  const capture=createCapture(writer.push,writer.stats)
  const ev=(s,seq,type,data,time)=>capture.event(s,{seq,time,type,data})
  const s=sample('lat'), agent={session:s}
  ev(s,0,'turn/start',{turn:1},900)
  ev(s,1,'step/start',{turn:1,step:1},900)
  ev(s,2,'request/header',{header:{config:{provider:'mock',model:'fixture'}}},900)
  t.mock.timers.tick(100) // Date.now() === 1000: the call starts here
  capture.stream({agent,frame:{type:'start',attemptId:'a1',turn:1,step:1}})
  ev(s,3,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},stream:[
    {type:'chunk',time:1050,chunk:{type:'reasoning-delta',text:'thinking'}},
    {type:'chunk',time:1100,chunk:{type:'text-delta',text:'  '}},
    {type:'chunk',time:1200,chunk:{type:'text-delta',text:'Hello'}},
    {type:'chunk',time:1500,chunk:{type:'finish',reason:{kind:'stop'}}},
  ],usage:{inputTokens:10,outputTokens:2}},1500)
  ev(s,4,'step/end',{turn:1,step:1},1500)
  // Second call in the same turn is measured on its own.
  ev(s,5,'step/start',{turn:1,step:2},2000)
  t.mock.timers.tick(1000) // 2000
  capture.stream({agent,frame:{type:'start',attemptId:'a2',turn:1,step:2}})
  ev(s,6,'assistant/message',{turn:1,step:2,message:{source:{provider:'mock',model:'fixture'}},stream:[
    {type:'chunk',time:2050,chunk:{type:'reasoning-delta',text:'again'}},
    {type:'chunk',time:2300,chunk:{type:'text-delta',text:'later'}},
    {type:'chunk',time:2600,chunk:{type:'finish',reason:{kind:'stop'}}},
  ]},2600)
  ev(s,7,'step/end',{turn:1,step:2},2600)
  ev(s,8,'turn/end',{turn:1,reason:{kind:'completed'}},2600)
  // A tool-only response has a first chunk but no visible text.
  const toolOnly=sample('toolonly'), toolAgent={session:toolOnly}
  ev(toolOnly,0,'turn/start',{turn:1},3000)
  ev(toolOnly,1,'request/header',{header:{config:{provider:'mock',model:'fixture'}}},3000)
  t.mock.timers.tick(1100) // 3100
  capture.stream({agent:toolAgent,frame:{type:'start',attemptId:'t1',turn:1,step:1}})
  ev(toolOnly,2,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},stream:[
    {type:'chunk',time:3150,chunk:{type:'tool-call-delta',toolCall:{id:'x'}}},
    {type:'chunk',time:3350,chunk:{type:'finish',reason:{kind:'stop'}}},
  ]},3350)
  ev(toolOnly,3,'turn/end',{turn:1,reason:{kind:'completed'}},3350)
  // Missing start evidence leaves both offsets blank and adds no turn-first sample.
  const noStart=sample('nostart')
  ev(noStart,0,'turn/start',{turn:1},4000)
  ev(noStart,1,'request/header',{header:{config:{provider:'mock',model:'fixture'}}},4000)
  ev(noStart,2,'assistant/message',{turn:1,step:1,message:{source:{provider:'mock',model:'fixture'}},stream:[
    {type:'chunk',time:4050,chunk:{type:'text-delta',text:'x'}},
  ]},4100)

  const {rows}=await writer.query({...all,view:'timeline',sid:'lat'})
  const calls=rows.filter(r=>r.kind==='model').sort((a,b)=>a.time-b.time)
  assert.equal(calls[0].firstChunkMs,50)
  assert.equal(calls[0].firstVisibleTextMs,200)
  assert.equal(calls[0].durationMs,500)
  assert.equal(calls[1].firstChunkMs,50)
  assert.equal(calls[1].firstVisibleTextMs,300)
  assert.equal(calls[1].durationMs,600)
  const toolRows=(await writer.query({...all,view:'timeline',sid:'toolonly'})).rows
  assert.equal(toolRows.find(r=>r.kind==='model').firstChunkMs,50)
  assert.equal(toolRows.find(r=>r.kind==='model').firstVisibleTextMs,undefined)
  const noStartRows=(await writer.query({...all,view:'timeline',sid:'nostart'})).rows
  assert.equal(noStartRows.find(r=>r.kind==='model').firstChunkMs,undefined)
  assert.equal(noStartRows.find(r=>r.kind==='model').firstVisibleTextMs,undefined)
  const q=await writer.query({...all,view:'overview'})
  // Two complete turns (lat and the tool-only one) have both a turn start and a model first chunk.
  assert.equal(q.turnFirstChunk.samples,2)
  assert.equal(q.turnFirstChunk.p50,150)
  assert.equal(q.turnFirstChunk.p95,150)
  assert.equal(q.firstChunk.samples,3)
  assert.equal(q.firstChunk.p50,50)
  assert.equal(q.visibleText.samples,2)
  assert.equal(q.visibleText.p50,200)
  assert.equal(q.visibleText.p95,300)
  assert.equal(q.modelCalls.samples,3)
  assert.equal(q.modelCalls.p50,500)
})

// --- V10: storage/version/privacy boundaries ---
test('V10 unknown versions and duplicates are counted and skipped; retention and body privacy hold',async t=>{
  const {config,dir}=await fixture(t)
  const writer=createWriter(config)
  t.after(()=>writer.close())
  const now=Date.now(), secret='CANARY-v10-tool-body-marker'
  const base={sid:'ten',version:4,source:'tools/result',time:now,kind:'tool',id:'t1',turn:1,step:1,
    patch:{tool:'memory_search',call:'c1',hits:0,status:'zero'}}
  writer.push({...base,schemaVersion:1,seq:'a'})
  writer.push({...base,schemaVersion:1,seq:'a'})
  writer.push({...base,schemaVersion:2,seq:'b',sid:'future'})
  await writer.query({...all})
  assert.equal(writer.stats.duplicate,1)
  assert.equal(writer.stats.unknown,1)
  assert.equal((await writer.query({...all,sid:'ten'})).rows.length,1)
  assert.equal((await writer.query({...all,sid:'future'})).rows.length,0)
  // Data older than retentionDays stays stored but never enters the default summary window.
  writer.push({...base,sid:'old',seq:'old',time:now-40*86400000})
  await writer.query({...all})
  const window={view:'overview',from:now-30*86400000,to:now,offset:0}
  assert.equal((await writer.query(window)).attempts,0)
  // Body markers in tool arguments and replies never cross the capture whitelist,
  // and diagnostics never echo them either.
  const agent={session:sample('privacy')}
  const capture=createCapture(writer.push,writer.stats)
  const logged=[], original={warn:console.warn,error:console.error}
  console.warn=(...args)=>logged.push(args.join(' '))
  console.error=(...args)=>logged.push(args.join(' '))
  try {
    capture.event(agent.session,{seq:0,time:now,type:'turn/start',data:{turn:1}})
    capture.event(agent.session,{seq:1,time:now,type:'step/start',data:{turn:1,step:1}})
    capture.event(agent.session,{seq:2,time:now,type:'tool/call',
      data:{turn:1,step:1,name:'memory_search',callId:'secret-call',arguments:secret}})
    capture.tool({agent,callId:'secret-call',name:'memory_search'},
      {isError:false,value:{memories:[{content:secret}],mode:'keyword',fallback:false,truncated:false,
        returnedCount:0,estimatedReturnedTokens:0},content:[secret]})
    capture.event(agent.session,{seq:3,time:now,type:'tool/result',
      data:{turn:1,step:1,message:{toolCallId:'secret-call',content:[secret]}}})
  } finally { console.warn=original.warn; console.error=original.error }
  assert.equal(logged.some(line=>line.includes(secret)),false)
  await writer.query({...all})
  for (const path of await readdir(dir)) assert.equal((await readFile(join(dir,path))).includes(secret),false)
})

test('V10 plugin lifecycle: plugins mount alone and together, and unmounting one leaves the others reporting', async t=>{
  if (process.env.DSH_ISOLATED_PLUGIN === 'observability') {
    assert.ok(!existsSync(new URL('../../dsh-model-routing',import.meta.url)))
    assert.ok(!existsSync(new URL('../../dsh-memory',import.meta.url)))
    return t.skip('Cross-plugin lifecycle runs only in the full repository')
  }
  const { apply:routingApply } = await import('../../dsh-model-routing/index.js')
  const { apply:memoryApply } = await import('../../dsh-memory/index.js')
  const { apply:contextApply } = await import('../../dsh-context/index.js')
  async function host(label) {
    const dir=await mkdtemp(join(tmpdir(),'dsh-lifecycle-'+label+'-'))
    t.after(()=>rm(dir,{recursive:true,force:true}))
    const events={},routes={},tools={},effects=[],services=new Map()
    const sub=extra=>Object.assign(extra,{effect(fn){const off=fn();if(typeof off==='function')effects.push(off)}})
    const session={id:'life',header:{},isOwnSeq:()=>true}
    const ctx={
      baseUrl:'http://127.0.0.1',
      on:(name,cb)=>{ (events[name] ??= []).push(cb) },
      effect:fn=>{ const off=fn(); if(typeof off==='function') effects.push(off) },
      inject:(keys,fn)=>{
        if(keys.includes('webServer')) fn(sub({webServer:{register:r=>{routes[r.path]=r;return()=>{delete routes[r.path]}},getOrigin:()=>''}}))
        else fn(sub({sessionProjections:{onEventChanged:()=>()=>{}}}))
      },
      provide(key,value){ services.set(key,value);return ()=>services.delete(key) },
      get:key=>services.get(key), sessions:{get:id=>id==='life'?session:undefined},
      sessionProjections:{getProjections:()=>({values:{}}),onEventChanged:()=>()=>{}},
      llm:{resolveModelInfo:async()=>({}),stream:async function*(){yield{type:'finish',reason:{kind:'stop'}}}},
      tokenMeter:{estimateMessage:()=>4},
      tools:{register:tool=>{tools[tool.name]=tool;return()=>{delete tools[tool.name]}}},
      systemPrompt:{section:()=>()=>{}},
    }
    const paths={memory:join(dir,'memory.sqlite3'),routing:join(dir,'routing.sqlite3'),obs:join(dir,'observability.sqlite3')}
    const mounted={}
    t.after(async()=>{ for(const name of Object.keys(mounted).reverse()) await unmount(name)
      async function unmount(plugin){ for(const off of (mounted[plugin]??[]).reverse()) await off(); mounted[plugin]=[] } })
    return {dir,ctx,events,routes,tools,paths,
      mount(name){
        const before=effects.length
        if(name==='observability') apply(ctx,settings({databasePath:paths.obs}))
        if(name==='context') contextApply(ctx)
        if(name==='memory') memoryApply(ctx,{databasePath:paths.memory,embedding:{
          provider:'openai-compatible',baseUrl:'http://embedding.invalid/v1',model:'fixture',dimensions:2,revision:'1'}})
        if(name==='routing') routingApply(ctx,{routes:[{provider:'local',model:'a',tier:'cheap',local:true,contextWindow:16000}],
          databasePath:paths.routing,logFile:join(dir,'audit.jsonl')})
        mounted[name]=effects.slice(before)
      },
      async unmount(name){ for(const off of (mounted[name]??[]).reverse()) await off(); mounted[name]=[] }}
  }
  // Each plugin runs on its own, with its own SQLite file.
  for(const name of ['memory','routing','observability']){
    const h=await host(name)
    h.mount(name)
    const key={memory:'memory',routing:'routing',observability:'obs'}[name]
    assert.equal(h.paths[key].startsWith(h.dir),true)
    if(name==='memory'){ assert.ok(h.tools.memory_search); assert.ok(h.routes['/memory-status/session']) }
    if(name==='routing'){ assert.ok(h.tools.select_subagent_model); assert.ok(h.routes['/model-routing/state']) }
    if(name==='observability') assert.ok(h.routes['/observability/status'])
    if(name==='memory') assert.equal(existsSync(h.paths.memory),true)
    await h.unmount(name)
    assert.deepEqual(Object.keys(h.tools),[])
    assert.deepEqual(Object.keys(h.routes),[])
  }
  // All three share one host context but keep three independent SQLite files.
  const h=await host('all')
  h.mount('memory'); h.mount('routing'); h.mount('observability')
  assert.ok(h.tools.memory_search&&h.tools.select_subagent_model)
  assert.ok(h.routes['/memory-status/session']&&h.routes['/model-routing/state']&&h.routes['/observability/status'])
  h.mount('context')
  assert.ok(h.ctx.get('memoryPinStats') && h.ctx.get('workflowExecution'))
  const session=h.ctx.sessions.get('life')
  const modelSelection={provider:'local',model:'a'}
  session.requestHeader=()=>({config:modelSelection})
  h.ctx.tokenMeter.measure=()=>({totalTokens:12000})
  h.ctx.llm.resolveModelInfo=async()=>({context:{contextWindow:16000}})
  const agent={session,ctx:h.ctx}
  await h.events['agent/pre-step'][0]({agent,modelSelection,signal:new AbortController().signal},
    async()=>({kind:'enter',messages:[]}))
  assert.equal((await h.tools.context_status.execute({},{agent})).pressure,'high')
  const select=()=>h.tools.select_subagent_model.execute({
    task:'review',summary:'Check',tokens:900,localOnly:true,tools:false,images:false},{agent})
  assert.equal((await select()).advice.parentContext,'high-pressure-keep-handoff-concise')
  await h.unmount('context')
  assert.equal(h.tools.context_status,undefined)
  assert.equal((await select()).advice?.parentContext,undefined)
  // Unmounting routing must not take memory or observability down with it.
  await h.unmount('routing')
  assert.equal(h.tools.select_subagent_model,undefined)
  assert.equal(h.routes['/model-routing/state'],undefined)
  assert.ok(h.tools.memory_search&&h.routes['/memory-status/session']&&h.routes['/observability/status'])
  await h.unmount('memory'); await h.unmount('observability')
})

test('memory recall spans keep zero-hit, tool-error and not-captured states distinct', async t => {
  const {config}=await fixture(t)
  const writer=createWriter(config)
  t.after(()=>writer.close())
  const capture=createCapture(writer.push,writer.stats)
  const s=sample('recall'), agent={session:s}, now=Date.now()
  capture.event(s,{seq:0,time:now,type:'turn/start',data:{turn:1}})
  capture.event(s,{seq:1,time:now,type:'step/start',data:{turn:1,step:1}})
  let seq=2
  const call=(callId,value,error)=>{
    capture.event(s,{seq:seq++,time:now,type:'tool/call',data:{turn:1,step:1,callId,name:'memory_search',arguments:secret}})
    const result=error?{isError:true,error:{message:'private body',info:{code:'NETWORK'}}}:{isError:false,value}
    capture.tool({agent,callId,name:'memory_search'},result)
  }
  call('zero',{memories:[],mode:'keyword',fallback:false,truncated:false,returnedCount:0,estimatedReturnedTokens:0})
  // The plain tool/result event must not overwrite the zero state recorded above.
  capture.event(s,{seq:seq++,time:now,type:'tool/result',data:{turn:1,step:1,message:{toolCallId:'zero'}}})
  call('error',null,true)
  call('uncaptured',{memories:undefined})
  const rows=(await writer.query({...all,view:'timeline',sid:'recall'})).rows.filter(r=>r.kind==='tool')
  const by=Object.fromEntries(rows.map(r=>[r.call,r]))
  assert.equal(by.zero.status,'zero')
  assert.equal(by.zero.hits,0)
  assert.equal(by.zero.mode,'keyword')
  assert.equal(by.zero.truncated,false)
  assert.equal(by.zero.estimatedTokens,0)
  assert.equal(by.error.status,'error')
  assert.equal(by.error.failure.code,'NETWORK')
  assert.equal(by.uncaptured.status,'not-captured')
  assert.equal(by.uncaptured.hits,undefined)
})

test('Model reliability deduplicates retries and notifications and redacts tool failures',async t=>{
  const {config}=await fixture(t), writer=createWriter(config)
  t.after(()=>writer.close())
  const s=sample('replay'), child=sample('separate'), agent={session:s}, now=Date.now()
  const c=createCapture(writer.push,writer.stats)
  const ev=(seq,type,data,session=s)=>c.event(session,{seq,time:now+seq,type,data})
  ev(1,'turn/start',{turn:1})
  ev(2,'step/start',{turn:1,step:1})
  for(let step=1;step<=9;step++){
    const data={turn:1,step}
    ev(step*10+4,'assistant/message',data)
    for(let j=0;j<(step<=2?2:1);j++){
      const attempt={...data,stream:[{type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT'}}}}]}
      for(let i=0;i<2;i++) ev(step*10+j,'assistant/attempt',attempt)
      c.note({agent,...data,failure:{code:'RATE_LIMIT'}},'agent/request-error')
    }
  }
  // Neither cancellation shape nor an unfinished attempt is a retry success.
  for(const i of [0,1]){
    ev(97,'assistant/attempt',{turn:1,step:10,interrupted:true})
    ev(98,'assistant/attempt',{turn:1,step:10,stream:[{chunk:{type:'finish',reason:{kind:'aborted'}}}]})
    ev(99,'assistant/attempt',{turn:1,step:10})
  }
  for(const [i,code] of ['FS_NOT_FOUND',secret].entries()){
    const callId='call'+i
    ev(100+i,'tool/call',{turn:1,step:1,name:'read',callId})
    c.tool({agent,name:'read',callId},{isError:true,error:{info:{code},message:secret}})
    ev(102+i,'tool/result',{turn:1,step:1,message:{toolCallId:callId,isError:true}})
  }
  const query=async()=> (await writer.query({...all,view:'overview'})).reliability
  assert.equal((await writer.query({...all,view:'overview'})).attempts,23)
  assert.deepEqual(await query(),{failedAttempts:11,abortedAttempts:2,unsettledAttempts:1,affectedSteps:9,recoveredSteps:9,unlinkedFailures:0,
    retriesObserved:0,retriesIdentified:0,retriesCorrelated:0,retriesUnlinked:0,retryOutcomes:{succeeded:0,failed:0,unknown:0},
    failureGroups:0,groupedFailures:0,failureGroupsPartial:false,
    modelReasons:{rate_limited:11},toolReasons:{path_missing:1,unknown:1},toolErrors:2,toolEnded:2,toolOpen:0,repeatedToolErrors:0,repeatsPartial:false})
  ev(105,'assistant/attempt',{turn:1,step:1,stream:[{chunk:{type:'finish',reason:{kind:'error'}}}]})
  ev(106,'assistant/message',{turn:1,step:1},child)
  ev(107,'assistant/attempt',{turn:1,step:1,interrupted:true})
  ev(108,'assistant/attempt',{turn:1,step:1})
  assert.equal((await query()).recoveredSteps,8)
  assert.ok(!JSON.stringify(await writer.query({...all,view:'timeline',sid:s.id})).includes(secret))
})

test('historical provider error shapes normalize locally without forwarding raw text',()=>{
  const rows=[], c=createCapture(row=>rows.push(row),{}), agent={session:sample('receipts')}
  for(const [code,message] of [['SERVER','upstream stream ended before a completion event; '+secret],
    ['RATE_LIMIT','429: {"type":"engine_overloaded_error","message":"'+secret+'"}'],
    ['SERVER',secret],['RATE_LIMIT',secret]]) c.note({agent,failure:{code,message}},'agent/request-error')
  assert.deepEqual(rows.map(r=>r.patch.failure.code),['STREAM_INTERRUPTED','ENGINE_OVERLOADED','SERVER','RATE_LIMIT'])
  assert.ok(!JSON.stringify(rows).includes(secret))
})

test('repeat counts exclude unknown causes and isolate children, turns, tools and versions',async t=>{
  const {config}=await fixture(t), writer=createWriter(config)
  t.after(()=>writer.close())
  const c=createCapture(writer.push,writer.stats)
  const parent=sample('lead'), child=sample('child'), older=sample('lead')
  older.header.version=3
  const query=async()=> (await writer.query({...all,view:'overview'})).reliability
  let seq=0
  function fail(session=parent,turn=1,name='read',code='FS_NOT_FOUND',delay=false){
    const callId='c'+(++seq), step=seq, time=Date.now()+seq*100
    c.event(session,{seq:seq*2,time,type:'tool/call',data:{turn,step,name,callId,arguments:secret}})
    const end=()=>c.event(session,{seq:step*2+1,time:time+1,type:'tool/result',
      data:{turn,step,message:{toolCallId:callId,isError:true},error:{code}}})
    if(!delay) end()
    return end
  }
  fail(older)
  fail()
  fail(child)
  fail(parent,2)
  fail(parent,1,'grep')
  fail(parent,1,'read','TIMEOUT')
  fail(parent,1,'read',secret)
  fail(parent,1,'read',secret)
  const late=fail(parent,1,'read','ENOENT',true)
  assert.equal((await query()).repeatedToolErrors,0)
  late()
  late()
  fail()
  const result=await query()
  assert.equal(result.repeatedToolErrors,2)
  assert.equal(result.toolOpen,0)
  assert.ok(!JSON.stringify(result).includes(secret))
})

test('repeat tracking reports a lower bound after 4096 distinct error groups',async()=>{
  const {reliability}=await import('../reliability.js')
  const counts=reliability()
  const fail=turn=>counts.tool({sid:'s',version:1,turn},{tool:'read',end:1,status:'error',failure:{code:'ENOENT'}})
  for(let i=0;i<=4096;i++) fail(i)
  fail(0)
  fail(4096)
  const result=counts.finish()
  assert.equal(result.repeatsPartial,true)
  assert.equal(result.repeatedToolErrors,1)
  assert.equal(result.toolErrors,4099)
})

test('tool failure evidence joins both result paths by verified call identity and deduplicates', async t => {
  const {config,dir}=await fixture(t), writer=createWriter(config)
  t.after(()=>writer.close())
  const c=createCapture(writer.push,writer.stats), s=sample('tool-paths'), agent={session:s}, now=Date.now()
  let seq=0
  const ev=(type,data={})=>c.event(s,{seq:++seq,time:now+seq,type,data:{turn:1,step:1,...data}})
  ev('turn/start',{turn:1}); ev('step/start',{turn:1,step:1})
  const start=callId=>{
    ev('tool/call',{callId,name:'edit',arguments:secret})
    return {
      hook:code=>c.tool({agent,callId,name:'edit'},{isError:true,
        error:{message:secret,reason:secret,...(code===undefined?{}:{info:{name:'edit',code,reason:secret}})}}),
      result:code=>ev('tool/result',{message:{toolCallId:callId,isError:true,content:[{type:'text',text:secret}]},
        ...(code===undefined?{}:{error:{name:'edit',code,reason:secret}})}),
    }
  }
  // Both arrival orders, plus duplicate replays of the same evidence.
  const one=start('one'); one.hook('FS_EDIT_NOT_FOUND'); one.result('FS_EDIT_NOT_FOUND')
  one.hook('FS_EDIT_NOT_FOUND'); one.result('FS_EDIT_NOT_FOUND')
  const two=start('two'); two.result('FS_AMBIGUOUS_EDIT'); two.hook('FS_AMBIGUOUS_EDIT')
  // A later generic result from either path cannot erase a specific code.
  const three=start('three'); three.result('FS_NOT_FOUND'); three.hook(undefined)
  const four=start('four'); four.hook('TIMEOUT'); four.result(undefined)
  // Distinct specific codes stay unknown, including after further replays.
  const five=start('five'); five.hook('ENOENT'); five.result('TIMEOUT')
  five.hook('ENOENT'); five.result('ENOENT'); five.hook('TIMEOUT')
  // Unverified, invalid and missing codes take the unknown fallback.
  const six=start('six'); six.hook('PROVIDER_UNREGISTERED'); six.result('PROVIDER_UNREGISTERED')
  const seven=start('seven'); seven.hook('INSPECT_PROVIDER_NOT_FOUND'); seven.result('INSPECT_PROVIDER_NOT_FOUND')
  const eight=start('eight'); eight.hook('INSPECT_INVALID_INPUT'); eight.result('INSPECT_INVALID_INPUT')
  const nine=start('nine'); nine.result(undefined)
  const ten=start('ten'); ten.hook(42); ten.result(42)
  const timeline=await writer.query({...all,view:'timeline',sid:s.id})
  const rows=timeline.rows.filter(r=>r.kind==='tool'), by=Object.fromEntries(rows.map(r=>[r.call,r]))
  assert.equal(rows.length,10)
  assert.equal(by.one.failure.code,'FS_EDIT_NOT_FOUND')
  assert.equal(by.two.failure.code,'FS_AMBIGUOUS_EDIT')
  assert.equal(by.three.failure.code,'FS_NOT_FOUND')
  assert.equal(by.four.failure.code,'TIMEOUT')
  assert.deepEqual([by.five.failure.code,by.five.failure.conflict],['other',true])
  assert.equal(by.six.failure.code,'other')
  assert.equal(by.seven.failure.code,'INSPECT_PROVIDER_NOT_FOUND')
  assert.equal(by.eight.failure.code,'INSPECT_INVALID_INPUT')
  assert.equal(by.nine.failure,undefined)
  assert.equal(by.ten.failure.code,'other')
  const overview=await writer.query({...all,view:'overview'})
  assert.deepEqual(overview.reliability.toolReasons,{anchor_mismatch:2,path_missing:1,timeout:1,unknown:4,
    provider_unregistered:1,argument_invalid:1})
  assert.equal(overview.reliability.toolErrors,10)
  assert.equal(overview.reliability.toolEnded,10)
  assert.equal(overview.reliability.toolOpen,0)
  assert.equal(overview.reliability.repeatedToolErrors,1)
  for(const path of await readdir(dir))
    assert.equal((await readFile(join(dir,path))).includes(secret),false)
  for(const path of await readdir(dir))
    assert.equal((await readFile(join(dir,path))).includes('PROVIDER_UNREGISTERED'),false)
})

test('tool failure linkage isolates call ID reuse across steps, turns, versions and children', async t => {
  const {config}=await fixture(t), writer=createWriter(config)
  t.after(()=>writer.close())
  const c=createCapture(writer.push,writer.stats), now=Date.now()
  let seq=0
  const session=id=>sample(id)
  const ev=(s,type,data={})=>c.event(s,{seq:++seq,time:now+seq,type,data:{turn:1,step:1,...data}})
  const hook=(s,call,code)=>c.tool({agent:{session:s},callId:call,name:'edit'},
    {isError:true,error:{info:{code},message:secret}})
  const pair=(s,call,code,data={})=>{
    ev(s,'tool/call',{callId:call,name:'edit',arguments:secret,...data})
    hook(s,call,code)
    ev(s,'tool/result',{message:{toolCallId:call,isError:true},error:{code},...data})
  }
  const toolRows=async(id,version)=>(await writer.query({...all,view:'timeline',sid:id,version}))
    .rows.filter(r=>r.kind==='tool')
  const parent=session('reuse')
  ev(parent,'turn/start',{turn:1}); ev(parent,'step/start',{turn:1,step:1})
  pair(parent,'same','ENOENT',{turn:1,step:1})
  ev(parent,'step/end',{turn:1,step:1}); ev(parent,'step/start',{turn:1,step:2})
  pair(parent,'same','TIMEOUT',{turn:1,step:2})
  ev(parent,'step/end',{turn:1,step:2}); ev(parent,'turn/end',{turn:1,reason:{kind:'completed'}})
  ev(parent,'turn/start',{turn:2}); ev(parent,'step/start',{turn:2,step:1})
  pair(parent,'same','RATE_LIMIT',{turn:2,step:1})
  ev(parent,'step/end',{turn:2,step:1}); ev(parent,'turn/end',{turn:2,reason:{kind:'completed'}})
  const p=await toolRows('reuse',4)
  assert.deepEqual(p.map(r=>[r.id,r.failure.code]).sort(),
    [['1:1:same','ENOENT'],['1:2:same','TIMEOUT'],['2:1:same','RATE_LIMIT']].sort())
  // A late hook with a reused call ID has three candidates and joins none.
  hook(parent,'same','FS_NOT_FOUND')
  // An unmatched hook cannot create a row in the current step.
  hook(parent,'never','FS_NOT_FOUND')
  assert.deepEqual((await toolRows('reuse',4)).map(r=>[r.id,r.failure.code]).sort(),
    [['1:1:same','ENOENT'],['1:2:same','TIMEOUT'],['2:1:same','RATE_LIMIT']].sort())

  const child=session('kid')
  ev(child,'turn/start',{}); ev(child,'step/start',{})
  pair(child,'same','FS_EDIT_NOT_FOUND')
  assert.deepEqual((await toolRows('kid',4)).map(r=>[r.id,r.failure.code]),[['1:1:same','FS_EDIT_NOT_FOUND']])

  const versioned=session('versioned')
  ev(versioned,'turn/start',{}); ev(versioned,'step/start',{})
  ev(versioned,'tool/call',{callId:'versioned',name:'edit',arguments:secret})
  versioned.header.version=5
  hook(versioned,'versioned','ENOENT')
  ev(versioned,'tool/result',{message:{toolCallId:'versioned',isError:true}})
  ev(versioned,'tool/call',{callId:'fresh',name:'edit',arguments:secret})
  hook(versioned,'fresh','ENOENT')
  ev(versioned,'tool/result',{message:{toolCallId:'fresh',isError:true},error:{code:'ENOENT'}})
  const v=await toolRows('versioned',5)
  const vb=Object.fromEntries(v.map(r=>[r.call,r]))
  assert.equal(v.length,2)
  assert.equal(vb.versioned.failure,undefined)
  assert.equal(vb.fresh.failure.code,'ENOENT')

  // A unique terminal call is still joined by its recorded turn and step after
  // the turn advanced; the current step is never used as a time-based relabel.
  const late=session('late')
  ev(late,'turn/start',{turn:1}); ev(late,'step/start',{turn:1,step:1})
  ev(late,'tool/call',{callId:'solo',name:'edit',arguments:secret})
  ev(late,'tool/result',{message:{toolCallId:'solo',isError:true}})
  ev(late,'step/end',{turn:1,step:1}); ev(late,'turn/end',{turn:1,reason:{kind:'completed'}})
  ev(late,'turn/start',{turn:2}); ev(late,'step/start',{turn:2,step:1})
  hook(late,'solo','ENOENT')
  const l=await toolRows('late',4)
  assert.equal(l.length,1)
  assert.equal(l[0].id,'1:1:solo')
  assert.equal(l[0].failure.code,'ENOENT')
  assert.equal(l.some(r=>r.id==='2:1:solo'),false)
})

test('a delayed reused-ID hook is dropped while authoritative results remain classified', async t => {
  const {config}=await fixture(t), writer=createWriter(config)
  t.after(()=>writer.close())
  const c=createCapture(writer.push,writer.stats), now=Date.now()
  let seq=0
  const ev=(s,type,data={})=>c.event(s,{seq:++seq,time:now+seq,type,data:{turn:1,step:1,...data}})
  const hook=(s,call,code,name='edit')=>c.tool({agent:{session:s},callId:call,name},
    {isError:true,error:{info:{code},message:secret}})
  const toolRows=async(id,version)=>(await writer.query({...all,view:'timeline',sid:id,version}))
    .rows.filter(r=>r.kind==='tool')
  // Step 1 ends with a generic code. Step 2 reuses the call ID and is still
  // open when step 1's delayed hook arrives. The hook must not attach to it.
  const s=sample('delayed')
  ev(s,'turn/start',{turn:1}); ev(s,'step/start',{turn:1,step:1})
  ev(s,'tool/call',{callId:'same',name:'edit',arguments:secret})
  ev(s,'tool/result',{message:{toolCallId:'same',isError:true},error:{code:'UNCLASSIFIED'}})
  ev(s,'step/end',{turn:1,step:1}); ev(s,'step/start',{turn:1,step:2})
  ev(s,'tool/call',{step:2,callId:'same',name:'edit',arguments:secret})
  hook(s,'same','FS_EDIT_NOT_FOUND')
  let rows=await toolRows('delayed')
  let by=Object.fromEntries(rows.map(r=>[r.id,r]))
  assert.equal(rows.length,2)
  assert.equal(by['1:1:same'].failure.code,'other')
  assert.equal(by['1:1:same'].failure.conflict,undefined)
  assert.equal(by['1:2:same'].failure,undefined)
  assert.equal(by['1:2:same'].status,'open')
  // Step 2's own authoritative result still carries the exact step and code.
  ev(s,'tool/result',{step:2,message:{toolCallId:'same',isError:true},error:{code:'FS_AMBIGUOUS_EDIT'}})
  rows=await toolRows('delayed'); by=Object.fromEntries(rows.map(r=>[r.id,r]))
  assert.equal(by['1:1:same'].failure.code,'other')
  assert.equal(by['1:2:same'].failure.code,'FS_AMBIGUOUS_EDIT')
  const overview=await writer.query({...all,view:'overview'})
  assert.ok(overview.reliability.toolReasons.anchor_mismatch >= 1)
  // A retained same-ID call from another version is also ambiguous.
  const v=sample('cross-version')
  ev(v,'turn/start',{turn:1}); ev(v,'step/start',{turn:1,step:1})
  ev(v,'tool/call',{callId:'cross',name:'edit',arguments:secret})
  v.header.version=5
  ev(v,'tool/call',{callId:'cross',name:'edit',arguments:secret})
  hook(v,'cross','FS_EDIT_NOT_FOUND')
  let cross=await toolRows('cross-version',5)
  assert.equal(cross.length,1)
  assert.equal(cross[0].failure,undefined)
  ev(v,'tool/result',{message:{toolCallId:'cross',isError:true},error:{code:'FS_EDIT_NOT_FOUND'}})
  cross=await toolRows('cross-version',5)
  assert.equal(cross.length,1)
  assert.equal(cross[0].failure.code,'FS_EDIT_NOT_FOUND')
  // The hook name is validated against the recorded tool name.
  const named=sample('named')
  ev(named,'turn/start',{turn:1}); ev(named,'step/start',{turn:1,step:1})
  ev(named,'tool/call',{callId:'only',name:'read',arguments:secret})
  hook(named,'only','FS_EDIT_NOT_FOUND')
  assert.equal((await toolRows('named',4)).some(r=>r.failure!==undefined),false)
})

test('evicted call IDs stay ambiguous and count unknown while fresh calls beyond 512 still link hooks', () => {
  const emitted=[]
  const counters={invalid:0,unknown:0}
  const c=createCapture(row=>emitted.push(row),counters)
  const s=sample('evicted'), now=Date.now()
  let seq=0
  const ev=(type,data={})=>c.event(s,{seq:++seq,time:now+seq,type,data:{turn:1,step:1,...data}})
  const hook=(call,name='edit')=>c.tool({agent:{session:s},callId:call,name},
    {isError:true,error:{info:{code:'FS_EDIT_NOT_FOUND'}}})
  ev('turn/start',{turn:1}); ev('step/start',{turn:1,step:1})
  ev('tool/call',{callId:'old',name:'edit',arguments:secret})
  for(let i=0;i<511;i++) ev('tool/call',{callId:'c'+i,name:'edit',arguments:secret})
  // The 513th row evicts the retained row for "old", but its ID stays retired.
  ev('tool/call',{callId:'evict',name:'edit',arguments:secret})
  ev('tool/call',{callId:'old',name:'edit',arguments:secret})
  const before=emitted.length
  const unknownBefore=counters.unknown
  // The retained row for "old" is otherwise a unique eligible candidate, but
  // the retirement filter still rejects the hook and records incomplete evidence.
  hook('old')
  assert.equal(emitted.length,before)
  assert.equal(counters.unknown,unknownBefore+1)
  const retiredRejections=counters.unknown
  // A fresh unique call still accepts its hook after the row window evicted.
  ev('tool/call',{callId:'fresh',name:'memory_search',arguments:secret})
  const afterFreshCall=emitted.length
  c.tool({agent:{session:s},callId:'fresh',name:'memory_search'},{isError:false,
    value:{memories:[],mode:'keyword'}})
  assert.equal(emitted.length,afterFreshCall+1)
  const last=emitted.at(-1)
  assert.equal(last.source,'tools/result')
  assert.equal(last.id,'1:1:fresh')
  assert.equal(last.patch.status,'zero')
  // The executed name must match the recorded call for a hook to link.
  const mismatch=emitted.length
  hook('fresh')
  assert.equal(emitted.length,mismatch)
  // A tool-name mismatch is not an otherwise eligible hook, so it is not counted.
  assert.equal(counters.unknown,retiredRejections)
})

test('a deliberate retirement bit collision drops only the hook while the authoritative result still classifies',async t => {
  const {config}=await fixture(t), writer=createWriter(config)
  t.after(()=>writer.close())
  const emitted=[]
  const c=createCapture(row=>{emitted.push(row);writer.push(row)},writer.stats)
  const s=sample('collision'), now=Date.now()
  let seq=0
  const ev=(type,data={})=>c.event(s,{seq:++seq,time:now+seq,type,data:{turn:1,step:1,...data}})
  const bits=call=>{
    const digest=createHash('sha256').update(call).digest()
    return [digest.readUInt32BE(0),digest.readUInt32BE(4),digest.readUInt32BE(8)].map(n=>n%131072)
  }
  // Deterministic fixture: each retired ID sets one of the three bits of
  // "collide-fresh" (indices 21158, 82694, 68508). After more than 512 calls
  // the filter therefore treats that retained, unique call as ambiguous.
  const retired=['ret-17356','ret-5883','ret-52953']
  const collision='collide-fresh', control='control-0'
  assert.deepEqual(bits(collision),[21158,82694,68508])
  assert.ok(retired.every(call=>bits(call).some(bit=>bits(collision).includes(bit))))
  assert.equal(bits(control).some(bit=>retired.some(call=>bits(call).includes(bit))),false)
  ev('turn/start',{turn:1}); ev('step/start',{turn:1,step:1})
  for(const call of retired) ev('tool/call',{callId:call,name:'edit',arguments:secret})
  for(let i=0;i<512;i++) ev('tool/call',{callId:'filler'+i,name:'edit',arguments:secret})
  ev('tool/call',{callId:collision,name:'edit',arguments:secret})
  const hook=(call,name='edit')=>c.tool({agent:{session:s},callId:call,name},
    {isError:true,error:{info:{code:'FS_EDIT_NOT_FOUND'}}})
  const hookUnknown=writer.stats.unknown
  hook(collision)
  assert.equal(writer.stats.unknown,hookUnknown+1)
  assert.equal(emitted.some(row=>row.source==='tools/result'&&row.patch?.call===collision),false)
  // The authoritative RC3 session result carries its own turn, step and code.
  ev('tool/result',{message:{toolCallId:collision,isError:true},error:{code:'FS_EDIT_NOT_FOUND'}})
  let rows=(await writer.query({...all,view:'timeline',sid:'collision',version:4})).rows
    .filter(row=>row.kind==='tool'&&row.id==='1:1:'+collision)
  assert.equal(rows.length,1)
  assert.equal(rows[0].failure.code,'FS_EDIT_NOT_FOUND')
  assert.equal(rows[0].failure.conflict,undefined)
  assert.equal(rows[0].status,'error')
  // After 519 rows a fresh non-colliding call beyond the 512-row window still
  // links its hook normally.
  ev('tool/call',{callId:control,name:'edit',arguments:secret})
  hook(control)
  rows=(await writer.query({...all,view:'timeline',sid:'collision',version:4})).rows
    .filter(row=>row.kind==='tool'&&row.id==='1:1:'+control)
  assert.equal(rows.length,1)
  assert.equal(rows[0].failure.code,'FS_EDIT_NOT_FOUND')
})

test('failure merging in the store is restricted to tool spans', async t => {
  const {config}=await fixture(t)
  const db=openDatabase(config,'guard')
  t.after(()=>db.close())
  const now=Date.now()
  const row=(kind,id,source,seq,failure)=>({schemaVersion:1,sid:'guarded',version:1,source,seq:String(seq),
    time:now+seq,kind,id,turn:1,step:1,patch:{status:'error',failure}})
  db.write([
    row('model','m','session',1,{code:'RATE_LIMIT'}),
    row('error','e','agent/error',2,{code:'ENOENT'}),
    // Another source bypasses per-source sequence deduplication of the identity.
    row('model','m','agent/error',3,{code:'TIMEOUT'}),
    row('error','e','session',4,{code:'TIMEOUT'}),
  ])
  const rows=db.query({...all,view:'timeline',sid:'guarded',version:1}).rows
  const by=Object.fromEntries(rows.map(r=>[r.kind+':'+r.id,r]))
  assert.deepEqual(by['model:m'].failure,{code:'TIMEOUT'})
  assert.deepEqual(by['error:e'].failure,{code:'TIMEOUT'})
  assert.equal(by['model:m'].failure.conflict,undefined)
  assert.equal(by['error:e'].failure.conflict,undefined)
})

test('verified edit and inspect codes classify while unverified and conflicting codes stay unknown', async () => {
  const {safeCode,reasonOf,mergeFailure}=await import('../reliability.js')
  const cases=[['FS_EDIT_NOT_FOUND','anchor_mismatch'],['FS_AMBIGUOUS_EDIT','anchor_mismatch'],
    ['FS_PATCH_MISMATCH','anchor_mismatch'],['INSPECT_PROVIDER_NOT_FOUND','provider_unregistered'],
    ['INSPECT_INVALID_INPUT','argument_invalid'],['INSPECT_TIMEOUT','timeout'],
    ['INSPECT_METHOD_NOT_FOUND','tool_failure'],['TOOL_CONTEXT_UNAVAILABLE','tool_failure']]
  for(const [code,reason] of cases){assert.equal(safeCode(code),code); assert.equal(reasonOf({code}),reason)}
  for(const code of ['PROVIDER_UNREGISTERED','FS_EDIT_UNKNOWN',42,undefined]) assert.equal(safeCode(code),'other')
  assert.deepEqual(mergeFailure({code:'ENOENT'},{code:'ENOENT'}),{code:'ENOENT'})
  assert.deepEqual(mergeFailure({code:'ENOENT'},{code:'other'}),{code:'ENOENT'})
  assert.deepEqual(mergeFailure({code:'other'},{code:'TIMEOUT'}),{code:'TIMEOUT'})
  assert.deepEqual(mergeFailure({code:'ENOENT'},{code:'TIMEOUT'}),{code:'other',conflict:true})
  assert.deepEqual(mergeFailure({code:'other',conflict:true},{code:'ENOENT'}),{code:'other',conflict:true})
})

function obsCount(values) {
  const out = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}
function obsModelMessage(turn, step, time, usage = true) {
  return { turn, step,
    message: { role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'fixture' },
      content: [{ type: 'text', text: secret }] },
    stream: [{ type: 'chunk', time, chunk: { type: 'text-delta', text: secret } },
      { type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'stop' } } }],
    ...(usage ? { usage: { inputTokens: 10, outputTokens: 2, cost: { amount: .01, currency: 'USD' } } } : {}) }
}
function obsModelFailure(turn, step, time, failure = { code: 'RATE_LIMIT', message: secret, status: 429 }) {
  return { turn, step, stream: [{ type: 'chunk', time,
    chunk: { type: 'finish', reason: { kind: 'error', failure } } }] }
}

test('Session model emissions are one per owned sequence with shared statuses and no invented timing', t => {
  const rows = []
  const c = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const s = sample('attempt-matrix'), now = Date.now() - 60000
  let seq = 0, time = now
  const ev = (type, data) => { seq += 1; time += 10; c.event(s, { seq, time, type, data }) }
  ev('turn/start', { turn: 1 })
  ev('request/header', { header: { config: { provider: 'mock', model: 'fixture' } } })
  for (let step = 1; step <= 9; step++) {
    ev('step/start', { turn: 1, step })
    for (let i = 0; i < (step <= 2 ? 2 : 1); i++) ev('assistant/attempt', obsModelFailure(1, step, time + 10))
    const message = obsModelMessage(1, step, time + 10)
    ev('assistant/message', message)
    // Exact duplicate notifications are idempotent before persistence too.
    c.event(s, { seq, time, type: 'assistant/message', data: message })
    ev('step/end', { turn: 1, step })
  }
  ev('step/start', { turn: 1, step: 10 })
  ev('assistant/message', { turn: 1, step: 10, interrupted: true,
    message: { role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'fixture' },
      content: [{ type: 'text', text: secret }] },
    stream: [{ type: 'chunk', time, chunk: { type: 'text-delta', text: secret } },
      { type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'aborted' } } }] })
  ev('step/end', { turn: 1, step: 10 })
  ev('step/start', { turn: 1, step: 11 })
  ev('assistant/attempt', { turn: 1, step: 11, stream: [
    { chunk: { type: 'finish', reason: { kind: 'aborted' } } }] })
  ev('step/end', { turn: 1, step: 11 })
  ev('step/start', { turn: 1, step: 12 })
  ev('assistant/attempt', { turn: 1, step: 12, stream: [] })
  ev('step/end', { turn: 1, step: 12 })
  ev('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const model = rows.filter(r => r.kind === 'model' && r.source === 'session')
  assert.equal(model.length, 23)
  assert.deepEqual(obsCount(model.map(r => r.patch.status)),
    { completed: 9, error: 11, aborted: 2, unsettled: 1 })
  assert.equal(new Set(model.map(r => r.id)).size, 23)
  assert.equal(model.filter(r => r.patch.status === 'error').length, 11)
  assert.ok(model.filter(r => r.patch.usage).length === 9)
  assert.equal(JSON.stringify(rows).includes(secret), false)

  // Out-of-order durable sequences are both retained and keep their own ids.
  const late = []
  const lc = createCapture(row => late.push(row), { invalid: 0, unknown: 0 })
  const ls = sample('attempt-late')
  let lseq = 0
  const lev = (seqNumber, type, data) => lc.event(ls, { seq: seqNumber, time: now + seqNumber, type, data })
  lev(++lseq, 'turn/start', { turn: 1 }); lev(++lseq, 'step/start', { turn: 1, step: 1 })
  lev(20, 'assistant/message', obsModelMessage(1, 1, now + 20, false))
  lev(10, 'assistant/attempt', obsModelFailure(1, 1, now + 10))
  const lateModel = late.filter(r => r.kind === 'model')
  assert.deepEqual(lateModel.map(r => r.patch.status).sort(), ['completed', 'error'])
  assert.deepEqual(lateModel.map(r => r.id).sort(), ['10', '20'])

  // A dynamic session version recycles the sequence namespace.
  const versioned = []
  const vc = createCapture(row => versioned.push(row), { invalid: 0, unknown: 0 })
  const vs = sample('attempt-version')
  vc.event(vs, { seq: 1, time: now, type: 'turn/start', data: { turn: 1 } })
  vc.event(vs, { seq: 2, time: now + 1, type: 'step/start', data: { turn: 1, step: 1 } })
  vc.event(vs, { seq: 3, time: now + 2, type: 'assistant/message', data: obsModelMessage(1, 1, now + 2) })
  vs.header.version = 5
  vc.event(vs, { seq: 3, time: now + 3, type: 'assistant/message', data: obsModelMessage(1, 1, now + 3) })
  assert.deepEqual(versioned.filter(r => r.kind === 'model').map(r => r.version), [4, 5])

  // A late settlement with an earlier timestamp cannot borrow or clear a
  // newer live attempt; the newer attempt retains its own live timing.
  const timed = []
  const tc = createCapture(row => timed.push(row), { invalid: 0, unknown: 0 })
  const ts = sample('attempt-timing')
  const clock = { now: 1000 }
  t.mock.method(Date, 'now', () => clock.now)
  t.after(() => t.mock.restoreAll())
  tc.event(ts, { seq: 1, time: 500, type: 'turn/start', data: { turn: 1 } })
  tc.event(ts, { seq: 2, time: 510, type: 'step/start', data: { turn: 1, step: 1 } })
  tc.stream({ agent: { session: ts }, frame: { type: 'start', attemptId: 'new', turn: 1, step: 1 } })
  tc.event(ts, { seq: 3, time: 900, type: 'assistant/attempt', data: obsModelFailure(1, 1, 900, { code: 'RATE_LIMIT' }) })
  tc.event(ts, { seq: 4, time: 1200, type: 'assistant/message',
    data: { turn: 1, step: 1, message: { source: { provider: 'mock', model: 'fixture' } },
      stream: [{ type: 'chunk', time: 1100, chunk: { type: 'text-delta', text: 'visible' } },
        { type: 'chunk', time: 1150, chunk: { type: 'finish', reason: { kind: 'stop' } } }] } })
  const oldRow = timed.find(r => r.kind === 'model' && r.id === '3')
  const newRow = timed.find(r => r.kind === 'model' && r.id === '4')
  assert.equal(oldRow.patch.start, undefined)
  assert.equal(newRow.patch.start, 1000)
  assert.equal(newRow.patch.firstChunkMs, 100)
})

test('Session model failure normalization stays allowlisted and redacted', () => {
  const rows = []
  const c = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const s = sample('normalized-model')
  c.event(s, { seq: 1, time: 100, type: 'turn/start', data: { turn: 1 } })
  c.event(s, { seq: 2, time: 101, type: 'step/start', data: { turn: 1, step: 1 } })
  c.event(s, { seq: 3, time: 102, type: 'assistant/attempt', data: obsModelFailure(1, 1, 102,
    { code: 'SERVER', status: 502, message: 'upstream stream ended before a completion event; ' + secret }) })
  c.event(s, { seq: 4, time: 103, type: 'assistant/attempt', data: obsModelFailure(1, 1, 103,
    { code: 'RATE_LIMIT', status: 429, message: '429: {"type":"engine_overloaded_error","message":"' + secret + '"}' }) })
  c.event(s, { seq: 5, time: 104, type: 'assistant/attempt', data: obsModelFailure(1, 1, 104,
    { code: secret, status: 700, message: secret }) })
  const model = rows.filter(r => r.kind === 'model')
  assert.deepEqual(model.map(r => r.patch.failure.code), ['STREAM_INTERRUPTED', 'ENGINE_OVERLOADED', 'other'])
  assert.equal(model[0].patch.failure.httpStatus, 502)
  assert.equal(model[1].patch.failure.httpStatus, 429)
  assert.equal(model[2].patch.failure.httpStatus, undefined)
  assert.equal(JSON.stringify(rows).includes(secret), false)
})

test('registered capture and Trace reconcile the extended model matrix with no duplicate Usage accounting', async t => {
  const { config } = await fixture(t)
  const handlers = {}, routes = {}, services = {}, tools = {}, off = []
  const ctx = {
    sessions: new Map(), baseUrl: '', get: () => undefined,
    on(key, cb) { (handlers[key] ??= []).push(cb) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') off.push(dispose) },
    provide(name, value) { services[name] = value; return () => { delete services[name] } },
    inject(keys, fn) {
      const sub = { effect(fn) { const dispose = fn(); if (typeof dispose === 'function') off.push(dispose) } }
      if (keys.includes('tools')) fn({ ...sub, tools: { register(definition) {
        tools[definition.name] = definition; return () => { delete tools[definition.name] } } } })
      if (keys.includes('webServer')) fn({ ...sub, webServer: { register(route) {
        routes[route.path] = route; return () => { delete routes[route.path] } } } })
      if (keys.includes('sessionProjections')) fn({ ...sub,
        sessionProjections: { onEventChanged() { return () => {} } } })
    },
  }
  apply(ctx, { databasePath: config.databasePath, execution: { enabled: false }, workflowTrace: { enabled: true } })
  t.after(async () => { for (const dispose of off.reverse()) await dispose?.() })
  assert.equal(typeof services.workflowTrace?.ingest, 'function')
  assert.equal(handlers['agent/assistant-stream'].length, 2)

  const s = sample('registered-extended'), agent = { session: s }
  const base = Date.now() - 30000
  let seq = 0, time = base
  const emit = (type, data) => {
    seq += 1; time += 10
    const event = { seq, time, type, data }
    for (const handler of handlers['session/event'] ?? []) handler(s, event)
  }
  const frame = (attemptId, type, turn, step, extra = {}) => {
    for (const handler of handlers['agent/assistant-stream'] ?? [])
      handler({ agent, frame: { type, attemptId, revision: seq, turn, step, ...extra } })
  }
  emit('turn/start', { turn: 1 })
  emit('request/header', { header: { config: { provider: 'mock', model: 'fixture' } } })
  for (let step = 1; step <= 9; step++) {
    emit('step/start', { turn: 1, step })
    for (let i = 0; i < (step <= 2 ? 2 : 1); i++) {
      const attemptId = 'attempt-' + seq
      frame(attemptId, 'start', 1, step)
      frame(attemptId, 'chunk', 1, step, { index: 0, time, chunk: { type: 'text-delta', text: secret } })
      emit('assistant/attempt', obsModelFailure(1, step, time + 10))
      frame(attemptId, 'end', 1, step, { index: 1, outcome: { kind: 'committed', eventType: 'assistant/attempt', seq } })
    }
    const attemptId = 'attempt-' + seq
    frame(attemptId, 'start', 1, step)
    emit('assistant/message', obsModelMessage(1, step, time + 10))
    frame(attemptId, 'end', 1, step, { index: 1, outcome: { kind: 'committed', eventType: 'assistant/message', seq } })
    emit('step/end', { turn: 1, step })
  }
  emit('step/start', { turn: 1, step: 10 })
  emit('assistant/message', { turn: 1, step: 10, interrupted: true,
    message: { role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'fixture' },
      content: [{ type: 'text', text: secret }] },
    stream: [{ type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'aborted' } } }] })
  emit('step/end', { turn: 1, step: 10 })
  emit('step/start', { turn: 1, step: 11 })
  emit('assistant/attempt', { turn: 1, step: 11, stream: [
    { chunk: { type: 'finish', reason: { kind: 'aborted' } } }] })
  emit('step/end', { turn: 1, step: 11 })
  emit('step/start', { turn: 1, step: 12 })
  emit('assistant/attempt', { turn: 1, step: 12, stream: [] })
  emit('step/end', { turn: 1, step: 12 })
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } })

  async function http(view, url, role = 'owner', method = 'GET') {
    let status, body
    const route = routes['/observability/' + view]
    assert.ok(route, view)
    await route.handler({ url, method }, { writeHead(code) { status = code }, end(payload) { body = JSON.parse(payload) } },
      { principal: { kind: role } })
    return { status, body }
  }
  const to = Date.now() + 1
  const overview = await http('overview', `/?from=0&to=${to}`)
  assert.equal(overview.status, 200)
  assert.equal(overview.body.attempts, 23)
  const reliability = overview.body.reliability
  assert.equal(reliability.failedAttempts, 11)
  assert.equal(reliability.abortedAttempts, 2)
  assert.equal(reliability.unsettledAttempts, 1)
  assert.equal(reliability.affectedSteps, 9)
  assert.equal(reliability.recoveredSteps, 9)
  assert.deepEqual(reliability.modelReasons, { rate_limited: 11 })
  assert.equal(overview.body.usageKnown, 9)
  assert.equal(overview.body.costKnown, 9)
  assert.deepEqual(overview.body.tokens, { input: 90, output: 18, total: 108 })
  assert.ok(Math.abs(overview.body.costs['USD provider'] - .09) < 1e-12)

  const timeline = await http('timeline', `/?sessionId=${s.id}&from=0&to=${to}`)
  assert.equal(timeline.status, 200)
  const sessionModels = timeline.body.rows.filter(row => row.kind === 'model')
  assert.equal(sessionModels.length, 23)
  assert.deepEqual(obsCount(sessionModels.map(row => row.status)),
    { completed: 9, error: 11, aborted: 2, unsettled: 1 })

  const traces = await http('traces', '/?window=all&limit=100')
  assert.equal(traces.status, 200)
  const found = traces.body.traces.find(trace => trace.sessionId === s.id)
  assert.ok(found)
  assert.equal(found.status, 'completed')
  const full = await http('trace', '/?traceId=' + found.traceId + '&limit=100')
  assert.equal(full.status, 200)
  const traceModels = full.body.spans.filter(span => span.kind === 'model.call')
  assert.equal(traceModels.length, 23)
  assert.deepEqual(obsCount(traceModels.map(span => span.status)),
    { completed: 9, failed: 11, cancelled: 2, incomplete: 1 })
  const completed = full.body.events.filter(event => event.kind === 'model.completed')
  assert.equal(completed.length, 22)
  assert.deepEqual(obsCount(completed.map(event => event.attributes.outcome)),
    { completed: 9, error: 11, aborted: 2 })
  assert.ok(completed.some(event => event.attributes.failureCode === 'RATE_LIMIT'))
  assert.ok(full.body.events.some(event => event.kind === 'model.requested'))
  assert.equal(JSON.stringify(full.body).includes(secret), false)
  assert.equal(JSON.stringify(timeline.body).includes(secret), false)
  assert.equal(JSON.stringify(overview.body).includes(secret), false)

  assert.equal(typeof tools.usage_summary?.execute, 'function')
  const usage = await tools.usage_summary.execute({ days: 1 })
  assert.equal(usage.available, true)
  assert.equal(usage.model.reduce((sum, row) => sum + row.n, 0), 22)
  const outcomes = {}
  for (const row of usage.model) outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + row.n
  assert.deepEqual(outcomes, { completed: 9, error: 11, aborted: 2 })
  assert.equal(usage.usage.usageKnown, 9)
  assert.equal(usage.usage.costKnown, 9)
  assert.deepEqual(usage.usage.tokens, { input: 90, output: 18, total: 108, cacheRead: 0, cacheWrite: 0 })
  assert.ok(Math.abs(usage.usage.costs['USD provider'] - .09) < 1e-12)
})

test('profiles and Overview-inclusive/Usage-exclusive windows keep model counts aligned', async t => {
  const { config } = await fixture(t)
  const a = { ...config, profile: 'attempt-a' }, b = { ...config, profile: 'attempt-b' }
  const dbA = openDatabase(a, 'attempt-a-test'), dbB = openDatabase(b, 'attempt-b-test')
  t.after(() => { dbA.close(); dbB.close() })
  const at = Date.now() - 5000
  const rowsA = [], traceRowsA = []
  const ta = createTraceCapture(row => traceRowsA.push(row), {})
  const ca = createCapture(row => rowsA.push(row), { invalid: 0, unknown: 0 }), sa = sample('shared-id')
  const emitA = (seq, type, data, time) => {
    const event = { seq, time, type, data }
    ca.event(sa, event)
    ta.sessionEvent(sa, event)
  }
  emitA(1, 'turn/start', { turn: 1 }, at - 3)
  emitA(2, 'step/start', { turn: 1, step: 1 }, at - 2)
  emitA(3, 'assistant/message', obsModelMessage(1, 1, at), at)
  emitA(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }, at + 1)
  dbA.write(rowsA)
  dbA.writeTrace(traceRowsA)

  const rowsB = []
  const cb = createCapture(row => rowsB.push(row), { invalid: 0, unknown: 0 }), sb = sample('shared-id')
  cb.event(sb, { seq: 1, time: at - 2, type: 'turn/start', data: { turn: 1 } })
  cb.event(sb, { seq: 2, time: at - 1, type: 'step/start', data: { turn: 1, step: 1 } })
  cb.event(sb, { seq: 3, time: at, type: 'assistant/message', data: obsModelMessage(1, 1, at, false) })
  cb.event(sb, { seq: 4, time: at + 1, type: 'assistant/message', data: obsModelMessage(1, 1, at + 1, false) })
  cb.event(sb, { seq: 5, time: at + 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  dbB.write(rowsB)

  const overviewA = dbA.query({ ...all, view: 'overview', from: at, to: at })
  assert.equal(overviewA.attempts, 1)
  const overviewB = dbB.query({ ...all, view: 'overview', from: at - 10, to: at + 10 })
  assert.equal(overviewB.attempts, 2)
  // The upper bound belongs to Overview (BETWEEN) so the model at exactly
  // `at` is counted here.
  assert.equal(dbA.query({ ...all, view: 'overview', from: at, to: at }).attempts, 1)

  const usageAt = dbA.query({ ...all, view: 'usage', from: at - 10, to: at })
  assert.equal(usageAt.model.reduce((sum, row) => sum + row.n, 0), 0)
  assert.equal(usageAt.usage.usageKnown, 0)
  const usageAfter = dbA.query({ ...all, view: 'usage', from: at - 10, to: at + 1 })
  assert.equal(usageAfter.model.reduce((sum, row) => sum + row.n, 0), 1)
  assert.equal(usageAfter.usage.usageKnown, 1)
  assert.deepEqual(usageAfter.usage.tokens, { input: 10, output: 2, total: 12, cacheRead: 0, cacheWrite: 0 })
  assert.ok(Math.abs(usageAfter.usage.costs['USD provider'] - .01) < 1e-12)
})

test('Session live lookup ignores per-frame revision across an abandoned retry', t => {
  const rows = []
  const c = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const s = sample('revision-live'), agent = { session: s }
  const clock = { now: 5000 }
  t.mock.method(Date, 'now', () => clock.now)
  t.after(() => t.mock.restoreAll())
  let seq = 0
  const ev = (type, data, time) => c.event(s, { seq: ++seq, time, type, data })
  ev('turn/start', { turn: 1 }, 5001)
  ev('step/start', { turn: 1, step: 1 }, 5003)
  clock.now = 5100
  c.stream({ agent, frame: { type: 'start', attemptId: 'A', revision: 1, turn: 1, step: 1 } })
  clock.now = 5150
  c.stream({ agent, frame: { type: 'end', attemptId: 'A', revision: 3, index: 0,
    outcome: { kind: 'abandoned' } } })
  clock.now = 5200
  c.stream({ agent, frame: { type: 'start', attemptId: 'B', revision: 4, turn: 1, step: 1 } })
  ev('assistant/message', { turn: 1, step: 1,
    message: { source: { provider: 'mock', model: 'fixture' } },
    stream: [{ type: 'chunk', time: 5250, chunk: { type: 'text-delta', text: 'visible' } },
      { type: 'chunk', time: 5300, chunk: { type: 'finish', reason: { kind: 'stop' } } }] }, 5300)
  const model = rows.filter(r => r.kind === 'model')
  assert.equal(model.length, 1)
  assert.equal(model[0].patch.start, 5200, 'B retry keeps its own live start')
  assert.equal(model[0].patch.firstChunkMs, 50)
  assert.equal(model[0].patch.end, 5300)
})

// --- OBS-MODEL-01: synchronized failure grouping and retry linkage ---
function obsFailureRow({ sid, version = 4, seq, time, parent = null, child = false, depth = 0, turn = 1, step = 1, code = 'RATE_LIMIT' }) {
  return { schemaVersion: 1, sid, version, source: 'session', seq: String(seq), time, turn, step,
    kind: 'model', id: String(seq), parent, child, depth,
    patch: { status: 'error', failure: { code }, start: time, end: time } }
}

test('OBS-MODEL-01 eight synchronized parent/child pairs replay as eight groups and sixteen failures', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'pairs')
  t.after(() => db.close())
  const base = Date.now(), rows = []
  let seq = 0
  for (let i = 0; i < 8; i++) {
    const at = base + i * 100
    rows.push(obsFailureRow({ sid: 'lead-' + i, seq: ++seq, time: at }))
    rows.push(obsFailureRow({ sid: 'child-' + i, seq: ++seq, time: at + 30, parent: 'lead-' + i, child: true, depth: 1 }))
  }
  db.write(rows)
  const q = db.query({ ...all, view: 'overview' })
  assert.equal(q.attempts, 16)
  assert.equal(q.reliability.failedAttempts, 16)
  assert.equal(q.reliability.failureGroups, 8)
  assert.equal(q.reliability.groupedFailures, 16)
})

test('OBS-MODEL-01 five-way transport burst replays as one group and five failures', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'burst')
  t.after(() => db.close())
  const base = Date.now(), rows = []
  rows.push(obsFailureRow({ sid: 'lead', seq: 1, time: base }))
  for (let i = 0; i < 4; i++) {
    rows.push(obsFailureRow({ sid: 'child-' + i, seq: 2 + i, time: base + [5, 12, 20, 33][i], parent: 'lead', child: true, depth: 1 }))
  }
  db.write(rows)
  const q = db.query({ ...all, view: 'overview' })
  assert.equal(q.attempts, 5)
  assert.equal(q.reliability.failedAttempts, 5)
  assert.equal(q.reliability.failureGroups, 1)
  assert.equal(q.reliability.groupedFailures, 5)
})

test('OBS-MODEL-01 unrelated sessions never group even inside the window', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'unrelated')
  t.after(() => db.close())
  const base = Date.now()
  db.write([
    obsFailureRow({ sid: 'lead-a', seq: 1, time: base }),
    obsFailureRow({ sid: 'lead-b', seq: 2, time: base + 5 }),
  ])
  const q = db.query({ ...all, view: 'overview' })
  assert.equal(q.reliability.failedAttempts, 2)
  assert.equal(q.reliability.failureGroups, 0)
  assert.equal(q.reliability.groupedFailures, 0)
})

test('OBS-MODEL-01 a reused session version keeps its own parent, not a newer version parent', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'version-reuse')
  t.after(() => db.close())
  const base = Date.now()
  db.write([
    obsFailureRow({ sid: 'lead-x', seq: 1, time: base }),
    obsFailureRow({ sid: 'child', version: 4, seq: 2, time: base + 10, parent: 'lead-x', child: true, depth: 1 }),
    obsFailureRow({ sid: 'lead-y', seq: 3, time: base + 1000 }),
    obsFailureRow({ sid: 'child', version: 5, seq: 4, time: base + 1010, parent: 'lead-y', child: true, depth: 1 }),
  ])
  const q = db.query({ ...all, view: 'overview' })
  assert.equal(q.attempts, 4)
  assert.equal(q.reliability.failedAttempts, 4)
  assert.equal(q.reliability.failureGroups, 2, 'each version groups with its own parent, never the newer version parent')
  assert.equal(q.reliability.groupedFailures, 4)
})

test('OBS-MODEL-01 duplicate and late events do not inflate group or attempt counts', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'dup-group')
  t.after(() => db.close())
  const base = Date.now()
  const rows = [
    obsFailureRow({ sid: 'lead', seq: 1, time: base }),
    obsFailureRow({ sid: 'child', seq: 2, time: base + 20, parent: 'lead', child: true, depth: 1 }),
  ]
  // Replay the exact same events: the store deduplicates by attempt identity.
  db.write(rows)
  db.write(rows)
  // A late duplicate of one member also stays idempotent at the group level.
  db.write([obsFailureRow({ sid: 'child', seq: 2, time: base + 20, parent: 'lead', child: true, depth: 1 })])
  const q = db.query({ ...all, view: 'overview' })
  assert.equal(q.attempts, 2)
  assert.equal(q.reliability.failedAttempts, 2)
  assert.equal(q.reliability.failureGroups, 1)
  assert.equal(q.reliability.groupedFailures, 2)
})

test('OBS-MODEL-01 existing attempt and cost totals stay unchanged with grouping derived read-only', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'totals')
  t.after(() => db.close())
  const base = Date.now()
  db.write([
    obsFailureRow({ sid: 'lead', seq: 1, time: base }),
    obsFailureRow({ sid: 'child', seq: 2, time: base + 10, parent: 'lead', child: true, depth: 1 }),
    { schemaVersion: 1, sid: 'lead', version: 4, source: 'session', seq: '3', time: base + 100, turn: 1, step: 1,
      kind: 'model', id: '3', parent: null, child: false, depth: 0,
      patch: { status: 'completed', start: base + 100, end: base + 150, reported: { provider: 'mock', model: 'fixture' },
        usage: { inputTokens: 10, outputTokens: 2 }, cost: { amount: .01, currency: 'USD', source: 'provider' } } },
  ])
  const q = db.query({ ...all, view: 'overview' })
  assert.equal(q.attempts, 3)
  assert.equal(q.usageKnown, 1)
  assert.equal(q.costKnown, 1)
  assert.deepEqual(q.tokens, { input: 10, output: 2, total: 0 })
  assert.ok(Math.abs(q.costs['USD provider'] - .01) < 1e-12)
  assert.equal(q.reliability.failedAttempts, 2)
  assert.equal(q.reliability.failureGroups, 1)
  assert.equal(q.reliability.groupedFailures, 2)
})

test('OBS-MODEL-01 an identifier alone is identified but unlinked, never correlated; step recovery is separate', async t => {
  const { config } = await fixture(t), writer = createWriter(config)
  t.after(() => writer.close())
  const c = createCapture(writer.push, writer.stats)
  const s = sample('retry-link'), now = Date.now()
  const ev = (seq, type, data) => c.event(s, { seq, time: now + seq, type, data })
  ev(0, 'turn/start', { turn: 1 })
  ev(1, 'step/start', { turn: 1, step: 1 })
  ev(2, 'assistant/attempt', obsModelFailure(1, 1, now + 2))
  // A later step completion is step recovery, never a confirmed retry outcome.
  ev(3, 'assistant/message', obsModelMessage(1, 1, now + 3))
  // One retry carries an identifier (identified but unlinked); one carries none.
  ev(4, 'llm/retry-started', { turn: 1, step: 1, retry: 1, retryId: 'retry-1' })
  ev(5, 'llm/retry-started', { turn: 1, step: 1, retry: 2 })
  ev(6, 'step/end', { turn: 1, step: 1 })
  ev(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  const r = (await writer.query({ ...all, view: 'overview' })).reliability
  assert.equal(r.failedAttempts, 1)
  assert.equal(r.recoveredSteps, 1)
  assert.equal(r.retriesObserved, 2)
  assert.equal(r.retriesIdentified, 1)
  assert.equal(r.retriesCorrelated, 0, 'an identifier alone must never count as correlated')
  assert.equal(r.retriesUnlinked, 2)
  assert.deepEqual(r.retryOutcomes, { succeeded: 0, failed: 0, unknown: 2 })
})

test('OBS-MODEL-01 failure grouping is bounded and reports a lower bound past 4096 tracked failures', async () => {
  const { failureGroups, MODEL_FAILURE_GROUP_WINDOW_MS } = await import('../reliability.js')
  assert.equal(MODEL_FAILURE_GROUP_WINDOW_MS, 50)
  const groups = failureGroups()
  for (let i = 0; i < 5000; i++) {
    groups.add({ root: 'lead', sid: i % 2 ? 'lead' : 'child', end: i, key: 'k' + i })
  }
  const result = groups.finish()
  assert.equal(result.failureGroupsPartial, true)
  assert.ok(result.groupedFailures <= 4096)
  assert.ok(result.groupedFailures > 0)
})

test('ambiguous, missing, cyclic and over-depth ancestry never creates a synchronized group', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'lineage')
  t.after(() => db.close())
  const base = Date.now()
  const rows = []
  function failure(sid, parent, offset = 0, version = 4) {
    rows.push(obsFailureRow({ sid, version, seq: rows.length + 1, time: base + offset, parent, child: true }))
  }
  failure('orphan-a', 'absent')
  failure('orphan-b', 'absent')
  failure('cycle-a', 'cycle-b')
  failure('cycle-b', 'cycle-a')
  failure('cycle-sibling', 'cycle-b')
  failure('changed', 'one')
  failure('changed', 'two')
  failure('descendant', 'changed')
  failure('ambiguous-a', 'reused')
  failure('ambiguous-b', 'reused')
  rows.push(obsFailureRow({ sid: 'one', seq: 30, time: base }))
  rows.push(obsFailureRow({ sid: 'reused', seq: 31, time: base }))
  rows.push(obsFailureRow({ sid: 'reused', version: 5, seq: 32, time: base + 200 }))
  for (let i = 1; i <= 8; i++) failure('level-' + i, i === 1 ? 'one' : 'level-' + (i - 1), 500 * i)
  failure('too-deep-a', 'level-8')
  failure('too-deep-b', 'level-8')
  db.write(rows)
  const result = db.query({ ...all, view: 'overview' })
  assert.equal(result.attempts, rows.length)
  assert.equal(result.reliability.failureGroups, 0)
  assert.equal(result.reliability.failureGroupsPartial, true)
})

test('an absent parent in this profile can be resolved by a late local event only', async t => {
  const { config } = await fixture(t)
  const local = openDatabase({ ...config, profile: 'local' }, 'local')
  const foreign = openDatabase({ ...config, profile: 'foreign' }, 'foreign')
  t.after(() => { local.close(); foreign.close() })
  const base = Date.now()
  const parent = obsFailureRow({ sid: 'parent', seq: 1, time: base })
  foreign.write([parent])
  local.write(['a', 'b'].map((sid, i) => obsFailureRow({
    sid, seq: i + 2, time: base + 10, parent: 'parent', child: true,
  })))
  const overview = () => local.query({ ...all, view: 'overview' }).reliability
  assert.equal(overview().failureGroups, 0)
  assert.equal(overview().failureGroupsPartial, true)
  local.write([parent, parent])
  const result = overview()
  assert.equal(result.failureGroups, 1)
  assert.equal(result.groupedFailures, 3)
  assert.equal(result.failureGroupsPartial, false)
})

test('failure grouping limits ancestry lookups even for unresolved failures', async () => {
  const { failureGroups } = await import('../reliability.js')
  let lookups = 0
  const groups = failureGroups(() => {
    lookups++
    return null
  })
  for (let i = 0; i < 10000; i++) groups.add({ sid: 'child', key: String(i), end: i })
  assert.equal(lookups, 4096)
  assert.equal(groups.finish().failureGroupsPartial, true)
})

test('historical retryLinked flags are never evidence of a verified correlation', async () => {
  const { reliability } = await import('../reliability.js')
  const counts = reliability()
  counts.retry({}, { retryId: 'old', retryLinked: true })
  counts.retry({}, { retryLinked: false })
  const result = counts.finish()
  assert.equal(result.retriesIdentified, 1)
  assert.equal(result.retriesCorrelated, 0)
  assert.equal(result.retriesUnlinked, 2)
  assert.equal(result.retryOutcomes.unknown, 2)
})

test('distinct retry starts can share a retry ID and legacy timeline flags stay unlinked', async t => {
  const { config } = await fixture(t)
  const db = openDatabase(config, 'retry-sequence')
  t.after(() => db.close())
  const rows = []
  const capture = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const session = sample('sequence')
  const now = Date.now()
  for (const retry of [1, 2]) {
    capture.event(session, { type: 'llm/retry-started', seq: retry, time: now + retry,
      data: { retryId: 'shared', turn: 1, step: 1, retry } })
  }
  db.write([...rows, ...rows, { ...rows[0], id: 'legacy', seq: '3',
    patch: { retryId: 'old', retryLinked: true, retry: 3 } }])
  const summary = db.query({ ...all, view: 'overview' }).reliability
  assert.equal(summary.retriesObserved, 3)
  assert.equal(summary.retriesIdentified, 3)
  assert.equal(summary.retriesCorrelated, 0)
  assert.equal(summary.retryOutcomes.unknown, 3)
  const timeline = db.query({ ...all, view: 'timeline', sid: session.id })
  const legacy = timeline.rows.find(row => row.id === 'legacy')
  assert.equal(legacy.retryLinked, undefined)
  assert.equal(legacy.retryIdentified, true)
  assert.equal(legacy.retryCorrelated, false)
})
