import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executionSettings,advice } from '../execution.js'
import { openDatabase } from '../database.js'
import { createCapture } from '../capture.js'

test('advisory limits validate supplied values',()=>{
  for (const bad of [{mode:'enforce'},{workflow:{maxTokens:-1}},{context:{warningTokens:100000}},
    {budget:{criticalRatio:.1}}, {agent:{maxCalls:1}}]) assert.throws(()=>executionSettings(bad))
  assert.equal(executionSettings({enabled:false}).enabled,false)
})

test('retained workflow counts, retry, loop, cost coverage and direct-child isolation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'workflow-test-'))
  const config={databasePath:join(dir,'test.db'),profile:'test',retentionDays:30,pricing:[],
    execution:executionSettings({agent:{maxToolCalls:3},workflow:{maxTokens:500,maxConcurrentAgents:1,maxCostUsd:1}})}
  const store=openDatabase(config,'run')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const capture=createCapture(row=>store.write([row,row]),{invalid:0,unknown:0})
  const session=(id,parentSession)=>({id,header:{version:4,parentSession,origin:parentSession?'subagent':'user'},isOwnSeq:()=>true})
  const lead=session('lead'),child=session('child','lead'),nested=session('other','child')
  let seq=0
  const emit=(s,type,data)=>capture.event(s,{seq:++seq,type,time:Date.now()+seq,data:{turn:1,step:1,...data}})
  for (const s of [lead,child,nested]) {
    emit(s,'turn/start',{})
    emit(s,'assistant/message',{usage:{inputTokens:40,cacheReadTokens:100000,cacheWriteTokens:15,outputTokens:10,
      ...(s===lead?{cost:{amount:1,currency:'USD'}}:{})},message:{source:{model:'m',provider:'p'}}})
  }
  for (let n=0;n<3;n++) emit(child,'tool/call',{name:'read',callId:'call'+n,arguments:'PRIVATE'})
  emit(child,'llm/retry-started',{retry:1})
  emit(lead,'turn/end',{reason:{kind:'aborted'}})
  const r=store.query({view:'execution',sid:'lead'})
  assert.deepEqual(r.agents.map(a=>a.sid),['lead','child'])
  assert.equal(r.total.tokens,200130)
  assert.equal(r.total.activeChildren,1)
  assert.equal(r.total.costs['USD provider'],1)
  assert.equal(r.total.unpriced,1)
  assert.equal(r.total.retries,1)
  assert.equal(r.agents[0].status,'aborted')
  assert.ok(r.agents[1].signals.some(s=>s.key==='repeatedCall'))
  assert.ok(r.agents[1].signals.some(s=>s.level==='handoff'))
  assert.equal(advice(r).pauseDelegation,true)
  assert.equal(advice(r).checkpoint,true)
  assert.ok(!JSON.stringify(r).includes('PRIVATE'))
  assert.ok(!JSON.stringify(advice(r)).includes('"sid"'))
  assert.equal(store.query({view:'execution',sid:'absent'}),null)
  const query={view:'timeline',sid:'lead',from:0,to:Date.now()+10000,offset:0}
  assert.equal(store.query(query).workflow.total.calls,2)
  assert.equal(store.query({...query,version:4}).workflow,undefined)
})

test('status tool always inspects the caller and exposes aggregate guidance only',async t=>{
  const {apply}=await import('../index.js')
  const dir=mkdtempSync(join(tmpdir(),'workflow-service-'))
  const hooks={},dispose=[]
  let tool,service
  const ctx={
    effect(fn){dispose.push(fn())},
    on(name,fn){hooks[name]=fn},
    provide(name,value){if(name==='workflowExecution') service=value},
    inject(keys,fn){if(keys.includes('tools')) fn({effect:ctx.effect,tools:{register(t){tool=t}}})}
  }
  apply(ctx,{databasePath:join(dir,'test.db'),execution:{agent:{maxModelCalls:1}}})
  t.after(async()=>{for(const end of dispose.reverse()) await end?.();rmSync(dir,{recursive:true,force:true})})
  const session={id:'private-id',header:{version:4},isOwnSeq:()=>true}
  hooks['session/event'](session,{seq:1,time:Date.now(),type:'assistant/message',
    data:{turn:1,step:1,message:{source:{model:'private-model'}}}})
  assert.equal(tool.name,'workflow_status')
  const result=await tool.execute({sid:'wrong'},{agent:{session}})
  assert.deepEqual(result,await service.inspect(session.id))
  assert.equal(result.checkpoint,true)
  assert.ok(!JSON.stringify(result).includes('private'))
  assert.equal((await tool.execute({},{})).available,false)
})
