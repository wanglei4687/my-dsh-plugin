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

test('failure warnings match ordered identical calls, not parallel or unrelated successes',t=>{
  const dir=mkdtempSync(join(tmpdir(),'workflow-recovery-'))
  const store=openDatabase({databasePath:join(dir,'test.db'),profile:'test',retentionDays:30,
    pricing:[],execution:executionSettings()},'run')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const session={id:'lead',header:{version:1},isOwnSeq:()=>true}
  const capture=createCapture(row=>{assert.ok(!JSON.stringify(row).includes('PRIVATE'));store.write([row,row])},{})
  let seq=0,step=0
  const emit=(type,data)=>capture.event(session,{seq:++seq,time:Date.now()+seq,type,data:{turn:1,step,...data}})
  const start=(args='PRIVATE')=>{
    const callId='c'+(++step),n=step
    emit('step/start',{})
    emit('tool/call',{callId,name:'read',arguments:args})
    return code=>emit('tool/result',{step:n,message:{toolCallId:callId,isError:!!code},...(code?{error:{code}}:{})})
  }
  const report=()=>store.query({view:'execution',sid:'lead'})
  emit('turn/start',{})
  start()('ENOENT')
  assert.equal(advice(report()).inspectLoops,false)
  start()('FS_NOT_FOUND')
  assert.equal(advice(report()).inspectLoops,true)
  assert.equal(report().total.failureWarnings,1)
  assert.equal(advice(report()).failureWarnings,1)
  assert.ok(advice(report()).signals.some(s=>s.key==='failureLoop' && s.level==='inspect'))
  assert.equal(advice(report()).pauseDelegation,false)
  start()()
  assert.equal(report().total.matchedSuccesses,1)
  assert.equal(advice(report()).matchedSuccesses,1)
  assert.equal(report().total.failureWarnings,0)
  assert.equal(advice(report()).inspectLoops,false)
  start()('ENOENT')
  start()('ENOENT')
  start('PRIVATE_other')()
  assert.equal(report().total.failureWarnings,1)
  assert.equal(report().total.matchedSuccesses,1)
  const first=start(),second=start()
  first('ENOENT')
  second()
  assert.equal(report().total.matchedSuccesses,1)
  for(const code of ['ENOENT','ENOENT','TIMEOUT','TIMEOUT',null]) start('PRIVATE_change')(code)
  assert.equal(report().total.failureWarnings,0)
  assert.equal(report().total.matchedSuccesses,2)
  assert.equal(advice(report()).inspectLoops,false)
  emit('turn/end',{reason:{kind:'completed'}})
  assert.equal(advice(report()).inspectLoops,false)
  assert.equal(report().total.failureWarnings,0)
})

test('failure matching rejects missing outcomes, changed causes, other turns and disabled collection',()=>{
  for (const scenario of ['changed','unknown','open','new-turn','disabled','overlap','version','replacement']){
    const rows=[]
    const c=createCapture(r=>rows.push(r),{},scenario!=='disabled')
    const s={id:'test',header:{version:1},isOwnSeq:()=>true}
    let seq=0,turn=1
    const emit=(type,data,extra={})=>c.event(s,{type,seq:++seq,time:seq,data:{turn,step:1,...data},...extra})
    const call=callId=>emit('tool/call',{name:'read',callId,arguments:'same'})
    const end=(toolCallId,code,extra)=>emit('tool/result',{message:{toolCallId,isError:true},error:{code}},extra)
    emit('turn/start',{})
    call('a')
    if (scenario==='overlap') call('b')
    if (scenario!=='open') end('a',scenario==='unknown'?'UNKNOWN':'ENOENT')
    if (scenario==='new-turn') {turn++; emit('turn/start',{})}
    if (scenario==='version') s.header.version++
    if (scenario!=='overlap') call('b')
    end('b',scenario==='changed'?'TIMEOUT':scenario==='unknown'?'UNKNOWN':'ENOENT',
      scenario==='replacement'?{surfaceOp:{op:'replace'}}:{})
    assert.ok(rows.every(r=>r.patch.failureRun==null),scenario)
  }
})

test('overview trend uses warning onset, keeps unmatched groups and excludes model-filtered tools',t=>{
  const dir=mkdtempSync(join(tmpdir(),'trend-'))
  const store=openDatabase({databasePath:join(dir,'test.db'),profile:'test',retentionDays:30,
    pricing:[],execution:executionSettings()},'run')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const session={id:'lead',header:{version:1},isOwnSeq:()=>true}
  const capture=createCapture(row=>store.write([row,row]),{})
  const from=Date.now()
  let seq=0
  const emit=(type,time,data)=>capture.event(session,{seq:++seq,time:from+time,type,data:{turn:1,step:1,...data}})
  emit('turn/start',0,{})
  for(const [i,code] of ['ENOENT','ENOENT','TIMEOUT','TIMEOUT','TIMEOUT',null].entries()){
    const callId='call'+i
    emit('tool/call',i*100+1,{callId,name:'read',arguments:'PRIVATE'})
    emit('tool/result',i*100+2,{message:{toolCallId:callId,isError:!!code},...(code?{error:{code}}:{})})
  }
  const trend=(args={})=>store.query({view:'overview',from,to:from+599,...args}).toolTrend
  const report=trend()
  assert.deepEqual(report.buckets.map(b=>b.errors),[1,1,1,1,1,0])
  assert.equal(report.warnings,2)
  assert.equal(report.matched,1)
  assert.equal(report.unmatched,1)
  assert.equal(report.meanMs,200)
  assert.equal(report.causes.path_missing.meanMs,null)
  assert.equal(report.causes.timeout.meanMs,200)
  assert.equal(report.buckets[3].causes.timeout,1)
  for (const cutoff of [400,500]) {
    const clipped=trend({from:from+cutoff})
    assert.equal(clipped.missingStart,1)
    assert.equal(clipped.warnings,0)
    assert.equal(clipped.meanMs,null)
  }
  assert.equal(trend({model:'x'}),undefined)
  assert.ok(!JSON.stringify(report).includes('PRIVATE'))
})
