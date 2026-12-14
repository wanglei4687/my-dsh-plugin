import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createCapture } from '../capture.js'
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
  const detail=await http('timeline','/?sessionId=one','owner')
  assert.equal(detail.status,200); assert.equal(detail.body.host.mode,'history')
  assert.equal(detail.body.rows.length,2)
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
      sessionProjections:{snapshot:()=>({values:{}}),onEventChanged:()=>()=>{}},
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
  const call=(callId,value,error)=>{
    const result=error?{isError:true,error:{message:'private body',info:{code:'NETWORK'}}}:{isError:false,value}
    capture.tool({agent,callId,name:'memory_search'},result)
  }
  call('zero',{memories:[],mode:'keyword',fallback:false,truncated:false,returnedCount:0,estimatedReturnedTokens:0})
  // The plain tool/result event must not overwrite the zero state recorded above.
  capture.event(s,{seq:2,time:now,type:'tool/result',data:{turn:1,step:1,message:{toolCallId:'zero'}}})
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
