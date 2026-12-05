import test from 'node:test'
import assert from 'node:assert/strict'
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
  c.stream({agent,frame:{type:'start',attemptId:'first',turn:1,step:1}})
  ev(3,'assistant/attempt',{turn:1,step:1,stream:[{type:'chunk',time:now+3,chunk:{type:'finish',reason:{kind:'error',failure:{code:'RATE_LIMIT',message:secret}}}}]})
  c.note({agent,turn:1,step:1,provider:'mock',failure:{code:'RATE_LIMIT',message:secret}},'agent/request-error')
  c.stream({agent,frame:{type:'start',attemptId:'second',turn:1,step:1}})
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
  assert.equal(q.attempts,2); assert.equal(q.tokens,17); assert.equal(q.usageKnown,1)
  assert.equal(q.costs['USD estimate'],.0000195); assert.equal(q.p95,16)
  assert.equal(q.turns.aborted,1); assert.equal(q.turns.completed,1)
  const {rows} = await writer.query({...all,view:'timeline',sid:'parent'})
  assert.equal(rows.find(r=>r.call==='b').hits,1)
  assert.equal(rows.find(r=>r.call==='a').hits,0)
  assert.equal(rows.find(r=>r.call==='a').durationMs,3)
  assert.equal(rows.find(r=>r.call==='route').related.sid,'child')
  assert.equal(rows.find(r=>r.kind==='model' && r.usage).firstChunkMs>=0,true)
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
