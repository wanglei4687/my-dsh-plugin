// Exercise the installed Desktop Session, Cordis and JSONL backend on disposable records.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { apply } from '../index.js'
import { ownsOpenTurn, plan } from '../planner.js'

const sdk = name => import(pathToFileURL(join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai',name,'lib/index.js')))
const { getDshRuntimeVersion } = await sdk('dsh-app-boot')
const { Context } = await sdk('cordis')
const jsonl = await sdk('dsh-session-persistence-jsonl')
const { Session } = await sdk('dsh-session-store')
const { buildSessionHeader } = await sdk('dsh-session')
const { createMessage, createToolResultMessage } = await sdk('dsh-llm')
const { PersistedSessionDataService } = await sdk('dsh-session-data-persisted')
const { ToolResultPruner } = await sdk('dsh-compaction-tool-result-pruner')
const restoring = process.argv[2] === '--restore'
const root = restoring ? process.argv[3] : await mkdtemp(join(tmpdir(),'context-reopen-'))
const originalSeqs = []
const originalText = turn => 'x'.repeat(6000)+'marker-'+turn+'🙂'+'z'.repeat(6000)
const id = 'context-reopen'
async function withSession(mode, run) {
  const ctx = new Context()
  let data
  try {
    await ctx.plugin(jsonl,{root,compression:'zstd'})
    const service = new PersistedSessionDataService(ctx)
    data = mode === 'create' ? await service.create(buildSessionHeader(id), {seed:[]})
      : await service.open(id,{mode:'write'})
    const session = Session.fromData(data,{mode})
    const tools = {}
    ctx.provide('tokenMeter',{estimateMessage:m=>m.content[0].text.length})
    ctx.provide('tools',{register(t){tools[t.name]=t;return ()=>{delete tools[t.name]}}})
    ctx.provide('llm',{})
    let route
    ctx.provide('sessions',{ get:key=>key===id ? session : undefined })
    ctx.provide('webServer',{ register(value){route=value;return ()=>{route=null}} })
    await ctx.plugin({name:'context',apply},restoring ? {mode:'observe',allowRecovery:true} : {mode:'prune'})
    assert.equal(route.path,'/context-status/session')
    assert.equal(route.auth,'required')
    await run(ctx,session,tools)
    const beforeRead=session.seq
    for (const kind of ['guest','owner']) {
      let status, body
      await route.handler({method:'GET',url:route.path+'?sessionId='+id},{
        writeHead(code,headers){status=code;assert.match(headers['cache-control'],/no-store/)},
        end(text){body=JSON.parse(text)}
      },{principal:{kind}})
      if (kind==='guest') {
        assert.equal(status,403)
        assert.deepEqual(body,{})
      } else {
        assert.equal(status,200)
        assert.equal(body.version,session.header.version)
        assert.equal(body.safety.mutation,'none')
        assert.equal(body.accounting.pages,restoring ? 195 : 0)
        assert.doesNotMatch(JSON.stringify(body),/marker-|recoverable|candidates|shadowedSeqs/)
      }
    }
    assert.equal(session.seq,beforeRead)
    console.log('PASS Context owner/guest session projection',mode)
    await data.flush()
  } finally {
    try { await data?.close() } finally { await ctx.fiber.dispose() }
  }
}
if (!restoring) {
  try {
    await withSession('create',async(ctx,s)=>{
      for(let turn=1;turn<=65;turn++){
        const callId='call-'+turn
        const text=originalText(turn)
        const meta={turn,step:1}
        s.append('turn/start',{turn})
        s.append('step/start',meta)
        s.append('assistant/message',{...meta,stream:[],message:createMessage({role:'assistant',
          content:[{type:'tool-call',id:callId,name:'read',arguments:'{}'}],
          source:{kind:'model',provider:'fixture',model:'fixture'}})},{surfaceOp:'append'})
        const call=s.append('tool/call',{...meta,callId,name:'read',arguments:'{}'})
        const result=s.append('tool/result',{...meta,message:createToolResultMessage({
          callId,content:[{type:'text',text}],isError:turn===1})},{surfaceOp:'append',sourceEventSeqs:[call.seq]})
        originalSeqs.push(result.seq)
        s.append('step/end',meta)
        s.append('turn/end',{turn,reason:{kind:'completed'}})
      }
      assert.equal(ownsOpenTurn(s,65),false)
      s.append('turn/start',{turn:66})
      assert.equal(ownsOpenTurn(s,66),true)
      const pruner=new ToolResultPruner(ctx,{thresholdChars:8192,headChars:4096,tailChars:1024})
      const before=s.seq
      const preview=plan(s,pruner,ctx.tokenMeter,66)
      assert.deepEqual(preview.candidates,originalSeqs.slice(1,33))
      assert.equal(preview.candidates.includes(originalSeqs[0]),false)
      assert.equal(preview.partial,true)
      assert.equal(s.seq,before)
      // Negative capability probe on disposable data only. The native API
      // receives no candidate list and can shorten protected evidence.
      const landed=pruner.pruneSession(s).pruned
      assert.equal(landed.length,65)
      const protectedIds=[originalSeqs[0],...originalSeqs.slice(-2)]
      for(const id of protectedIds){
        assert.ok(!preview.candidates.includes(id))
        const replacement=landed.find(r=>r.originalSeq===id)
        assert.ok(replacement)
        const msg=s.deriveEventMessage(s.eventAt(replacement.replacementSeq))
        assert.ok(!msg.content[0].text.includes('marker-'))
      }
      console.log('PASS negative safety probe: native whole-surface pruning shortened one failed and two recent results')
      s.append('turn/end',{turn:66,reason:{kind:'completed'}})
    })
    execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--restore',root,JSON.stringify(originalSeqs)],
      {stdio:'inherit',timeout:30000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}})
  } finally { await rm(root,{recursive:true,force:true}) }
} else {
  const expectedSeqs = JSON.parse(process.argv[4])
  assert.equal(expectedSeqs.length,65)
  await withSession('restore',async(ctx,session,tools)=>{
    const previous=session.seq
    const exec={agent:{session,ctx}}
    const refs=await tools.context_status.execute({},exec)
    assert.deepEqual(refs.safety,{selective:false,reason:'no-scoped-adapter',recovery:true,mutation:'none'})
    assert.deepEqual(refs.recoverable,expectedSeqs)
    // Independently price the persisted pair lengths, including both sides
    // of each replacement in the character budget.
    let units=0, measured=0, reduction=0
    for (const seq of Array.from(session.surface.nodes).slice(-256)) {
      const event=session.eventAt(seq)
      if (event.type!=='tool/result' || event.surfaceOp?.op!=='replace') continue
      const originalIndex=expectedSeqs.indexOf(event.surfaceOp.startSeq)
      assert.ok(originalIndex>=0)
      const before=originalText(originalIndex+1).length
      const after=session.deriveEventMessage(event).content[0].text.length
      if (units+before+after>500000 || measured===32) break
      units+=before+after
      reduction+=before-after
      measured++
    }
    assert.ok(measured>0 && reduction>0)
    assert.equal(refs.accounting.pairs,measured)
    assert.equal(refs.accounting.partial,true)
    assert.equal(refs.accounting.reductionTokens,reduction)
    assert.equal(refs.accounting.pages,0)
    for(const [index,seq] of expectedSeqs.entries()){
      let offset=0, text=''
      while(offset!==null){
        const page=await tools.context_read.execute({seq,offset},exec)
        assert.equal(page.available,true)
        text+=page.text
        offset=page.next
      }
      assert.equal(text,originalText(index+1))
    }
    const totals=(await tools.context_status.execute({},exec)).accounting
    assert.equal(totals.pages,195)
    console.log('PASS bounded replacement pairs',measured,'and recovery pages',totals.pages)
    assert.ok(totals.readTokens>0)
    assert.equal(session.seq,previous)
  })
  console.log('PASS DSH', getDshRuntimeVersion(), 'zstd JSONL close, new Electron process, observe rollback and exact recovery of 65/65 results')
}
