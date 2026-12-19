import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executionSettings,advice } from '../execution.js'
import { openDatabase } from '../database.js'
import { createCapture } from '../capture.js'

function executionHarness(t, execution = executionSettings()) {
  const dir=mkdtempSync(join(tmpdir(),'workflow-cost-'))
  const store=openDatabase({databasePath:join(dir,'test.db'),profile:'test',retentionDays:30,pricing:[],execution},'run')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const capture=createCapture(row=>store.write([row,row]),{invalid:0,unknown:0})
  const session=(id,parentSession)=>({id,header:{version:4,parentSession,origin:parentSession?'subagent':'user'},isOwnSeq:()=>true})
  let seq=0
  const emit=(s,type,data={})=>capture.event(s,{seq:++seq,type,time:Date.now()+seq,data:{turn:1,step:1,...data}})
  return {store,capture,session,emit}
}
const near=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,`${actual} != ${expected}`)
const decision=(event,amount,extra={})=>({route:{provider:'mock',model:extra.model??'decision-model'},
  recommendationId:extra.recommendationId??'rec-'+event,policyId:'policy-1',decisionEventId:event,
  ...(amount===undefined?{}:{decisionCostUsd:amount})})
function selectDecision(capture,emit,session,call,value) {
  emit(session,'tool/call',{callId:call,name:'select_subagent_model',arguments:'PRIVATE_ARGS'})
  capture.tool({agent:{session},callId:call,name:'select_subagent_model'},{isError:false,value})
}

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

test('workflow decision costs count recognized USD once by decision event, separate from model costs',t=>{
  const {store,capture,session,emit}=executionHarness(t,
    executionSettings({workflow:{maxCostUsd:5},agent:{maxCostUsd:5}}))
  const lead=session('lead-private-sid'),child=session('child-private-sid','lead-private-sid')
  for (const s of [lead,child]) {
    emit(s,'turn/start',{})
    emit(s,'step/start',{})
    emit(s,'assistant/message',{usage:{inputTokens:10,outputTokens:1,cost:{amount:.25,currency:'USD'}},
      message:{source:{model:'same-model',provider:'p'}}})
  }
  selectDecision(capture,emit,lead,'c1',decision('event-1',.25))
  selectDecision(capture,emit,lead,'c2',decision('event-2',.25))
  // A later duplicate receipt with a different recommendation and model is still
  // the same decision, so the identity alone deduplicates it.
  selectDecision(capture,emit,lead,'c3',decision('event-1',.25,{recommendationId:'other-rec',model:'other-model'}))
  selectDecision(capture,emit,child,'c4',decision('event-3',.1))
  selectDecision(capture,emit,child,'c5',decision('event-3',.1,{recommendationId:'child-other'}))
  // A missing decisionCost contributes no recognized charge, whether no auxiliary
  // call occurred or cost was unavailable. It is neither a known zero nor a
  // counted invalid receipt; a clean coverage signal checks present evidence only.
  selectDecision(capture,emit,lead,'c6',decision('costless-1',undefined))
  emit(lead,'turn/end',{reason:{kind:'completed'}})
  emit(child,'turn/end',{reason:{kind:'completed'}})
  const report=store.query({view:'execution',sid:'lead-private-sid'})
  const [leadReport,childReport]=report.agents
  assert.deepEqual(report.agents.map(a=>a.sid),['lead-private-sid','child-private-sid'])
  near(leadReport.costs['USD provider'],.25)
  near(leadReport.costs['USD routing-decision'],.5)
  near(childReport.costs['USD provider'],.25)
  near(childReport.costs['USD routing-decision'],.1)
  near(report.total.costs['USD provider'],.5)
  near(report.total.costs['USD routing-decision'],.6)
  assert.deepEqual(Object.keys(report.total.costs).sort(),['USD provider','USD routing-decision'])
  assert.equal(leadReport.decisions,4)
  assert.equal(childReport.decisions,2)
  assert.equal(leadReport.decisionCostDuplicates,1)
  assert.equal(childReport.decisionCostDuplicates,1)
  assert.equal(report.total.decisionCostDuplicates,2)
  assert.equal(report.total.decisionCostUnknown,0)
  assert.equal(report.total.decisionCostAmbiguous,0)
  for (const row of [leadReport,childReport,report.total])
    assert.ok(!row.signals.some(s=>s.key==='costCoverage'||s.key==='maxCostUsd'))
  const guidance=advice(report)
  for (const secret of ['private','event-1','other-rec','same-model','PRIVATE'])
    assert.ok(!JSON.stringify(guidance).includes(secret))
})

test('malformed, unsupported and ambiguous decision costs stay partial and out of known USD',t=>{
  const {store,capture,session,emit}=executionHarness(t,
    executionSettings({workflow:{maxCostUsd:10},agent:{maxCostUsd:10}}))
  const lead=session('lead-private'),child=session('child-private','lead-private')
  for (const s of [lead,child]) { emit(s,'turn/start',{}); emit(s,'step/start',{}) }
  selectDecision(capture,emit,lead,'ok-call',decision('known-1',.2))
  selectDecision(capture,emit,lead,'free-call',decision('costless-1',undefined))
  let raw=0
  const inject=(s,id,extra)=>store.write([{schemaVersion:1,sid:s.id,version:4,source:'malformed-fixture',
    seq:'raw-'+(++raw),time:Date.now()+100+raw,kind:'tool',id:'raw-'+id,turn:1,step:1,
    patch:{call:id,tool:'select_subagent_model',...extra}}])
  const usd=amount=>({amount,currency:'USD',source:'routing-decision'})
  inject(lead,'missing-id',{decisionCost:usd(.3)})
  inject(lead,'unsupported-1',{decisionEvent:'unsupported-1',decisionCost:{amount:.4,currency:'USD',source:'provider'}})
  inject(lead,'eur-1',{decisionEvent:'eur-1',decisionCost:{amount:.5,currency:'EUR',source:'routing-decision'}})
  inject(lead,'huge-1',{decisionEvent:'huge-1',decisionCost:usd(1000001)})
  inject(lead,'negative-1',{decisionEvent:'negative-1',decisionCost:usd(-1)})
  inject(lead,'bad-identity',{decisionEvent:'bad identity',decisionCost:usd(.2)})
  inject(lead,'null-1',{decisionEvent:'null-1',decisionCost:null})
  inject(lead,'conflict-1a',{decisionEvent:'conflict-1',decisionCost:usd(.4)})
  inject(lead,'conflict-1b',{decisionEvent:'conflict-1',decisionCost:usd(.5)})
  // Invalid evidence sharing a recognized identity makes that identity ambiguous.
  inject(lead,'mixed-1a',{decisionEvent:'mixed-1',decisionCost:usd(.1)})
  inject(lead,'mixed-1b',{decisionEvent:'mixed-1',decisionCost:{amount:.1,currency:'EUR',source:'routing-decision'}})
  // Identical evidence owned by two agents has no safe owner.
  inject(lead,'shared-1a',{decisionEvent:'shared-1',decisionCost:usd(.6)})
  inject(child,'shared-1b',{decisionEvent:'shared-1',decisionCost:usd(.6)})
  const report=store.query({view:'execution',sid:'lead-private'})
  const [leadReport,childReport]=report.agents
  assert.deepEqual(Object.keys(report.total.costs),['USD routing-decision'])
  near(leadReport.costs['USD routing-decision'],.2)
  assert.equal(childReport.costs['USD routing-decision'],undefined)
  near(report.total.costs['USD routing-decision'],.2)
  assert.equal(leadReport.decisionCostUnknown,8)
  assert.equal(childReport.decisionCostUnknown,0)
  assert.equal(leadReport.decisionCostAmbiguous,4)
  assert.equal(childReport.decisionCostAmbiguous,1)
  assert.equal(report.total.decisionCostUnknown,8)
  assert.equal(report.total.decisionCostAmbiguous,5)
  assert.equal(report.total.decisionCostDuplicates,0)
  for (const row of [leadReport,childReport,report.total])
    assert.ok(row.signals.some(s=>s.key==='costCoverage'&&s.level==='partial'))
  assert.ok(!leadReport.signals.some(s=>s.key==='maxCostUsd'))
  const guidance=advice(report)
  for (const secret of ['private','known-1','conflict-1','shared-1','mixed-1','EUR','huge-1'])
    assert.ok(!JSON.stringify(guidance).includes(secret))
  assert.equal(guidance.pauseDelegation,false)
})

test('known decision costs contribute to advisory USD warning thresholds',t=>{
  const {store,capture,session,emit}=executionHarness(t,
    executionSettings({workflow:{maxCostUsd:1},agent:{maxCostUsd:1}}))
  const lead=session('budget-private-lead')
  emit(lead,'turn/start',{})
  emit(lead,'step/start',{})
  emit(lead,'assistant/message',{usage:{inputTokens:10,outputTokens:1,cost:{amount:.25,currency:'USD'}},
    message:{source:{model:'budget-model',provider:'p'}}})
  const level=()=>{
    const row=store.query({view:'execution',sid:'budget-private-lead'})
    assert.equal(row.agents[0].signals.find(s=>s.key==='maxCostUsd')?.level,
      row.total.signals.find(s=>s.key==='maxCostUsd')?.level)
    return row.total.signals.find(s=>s.key==='maxCostUsd')?.level ?? null
  }
  assert.equal(level(),null)
  selectDecision(capture,emit,lead,'b1',decision('budget-event-1',.5))
  assert.equal(level(),'warning')
  assert.equal(advice(store.query({view:'execution',sid:'budget-private-lead'})).pauseDelegation,false)
  selectDecision(capture,emit,lead,'b2',decision('budget-event-2',.1875))
  assert.equal(level(),'critical')
  selectDecision(capture,emit,lead,'b3',decision('budget-event-3',.0625))
  assert.equal(level(),'limit')
  const report=store.query({view:'execution',sid:'budget-private-lead'})
  near(report.total.costs['USD provider'],.25)
  near(report.total.costs['USD routing-decision'],.75)
  assert.ok(!report.total.signals.some(s=>s.key==='costCoverage'))
  const guidance=advice(report)
  assert.equal(guidance.pauseDelegation,true)
  for (const secret of ['private','budget-event-1','rec-budget-event-1','budget-model'])
    assert.ok(!JSON.stringify(guidance).includes(secret))
})

test('verified hook codes still drive warning runs while conflicting codes stay unknown',t=>{
  const {store,capture,session,emit}=executionHarness(t)
  const s=session('hook-warning')
  emit(s,'turn/start',{})
  emit(s,'step/start',{})
  const pair=(id,args,hookCode,sessionCode)=>{
    emit(s,'tool/call',{callId:id,name:'edit',arguments:args})
    capture.tool({agent:{session:s},callId:id,name:'edit'},
      {isError:true,...(hookCode===undefined?{}:{error:{info:{code:hookCode}}})})
    emit(s,'tool/result',{message:{toolCallId:id,isError:true},
      ...(sessionCode===undefined?{}:{error:{code:sessionCode}})})
  }
  const report=()=>store.query({view:'execution',sid:'hook-warning'})
  pair('a','first','FS_EDIT_NOT_FOUND',undefined)
  pair('b','first','FS_EDIT_NOT_FOUND',undefined)
  assert.equal(report().total.failureWarnings,1)
  // Different specific codes from the two paths conflict and cannot warn.
  pair('c','second','ENOENT','TIMEOUT')
  pair('d','second','ENOENT','TIMEOUT')
  assert.equal(report().total.failureWarnings,1)
  // A generic hook cannot erase the session result's verified code.
  pair('e','third',undefined,'FS_AMBIGUOUS_EDIT')
  pair('f','third',undefined,'FS_AMBIGUOUS_EDIT')
  assert.equal(report().total.failureWarnings,2)
  const rows=store.query({view:'execution',sid:'hook-warning'}).agents[0]
  assert.equal(rows.repeat,0)
  assert.ok(!JSON.stringify(rows).includes('first'))
})
