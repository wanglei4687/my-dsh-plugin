// Run with the packaged Electron executable and ELECTRON_RUN_AS_NODE=1.
// Under plain `node --test` (no Electron resources) this smoke has nothing to
// boot; skip cleanly so the unit-test command stays green.
if (process.resourcesPath === undefined) process.exit(0)
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as plugin from '../index.js'

const sdk = createRequire(join(process.resourcesPath, 'app.asar/dsh/package.json'))
const { Context } = sdk('@deepseek-ai/cordis')
const app = new Context(), routes = new Map()
const dir = await mkdtemp(join(tmpdir(),'observability-desktop-'))
let data, detach
try {
  await app.plugin(sdk('@deepseek-ai/dsh-session-persistence-jsonl'),{root:dir,compression:'zstd'})
  await app.plugin(sdk('@deepseek-ai/dsh-session-data-persisted').default)
  await app.plugin(sdk('@deepseek-ai/dsh-session-store').default)
  await app.plugin(sdk('@deepseek-ai/dsh-session-projection').default)
  await app.plugin(sdk('@deepseek-ai/dsh-session-stats'))
  await app.plugin(sdk('@deepseek-ai/dsh-system-prompt').default)
  await app.plugin(sdk('@deepseek-ai/dsh-tools').default)
  await app.plugin(sdk('@deepseek-ai/dsh-tool-registry-native'))
  app.provide('webServer',{register(route) {
    routes.set(route.path,route)
    return () => routes.delete(route.path)
  }})
  await app.plugin(plugin,{workflowTrace:{enabled:true},databasePath:join(dir,'smoke.sqlite3')})
  const { buildSessionHeader } = sdk('@deepseek-ai/dsh-session')
  data = await app.sessionData.create(buildSessionHeader('desktop-smoke'),{seed:[]})
  const session = app.sessions.prepare(data,{mode:'create'})
  detach = app.sessions.enter(session)
  app.sessions.announce(session)
  session.append('turn/start',{turn:1})
  session.append('step/start',{turn:1,step:1})
  const { createMessage, HarnessError } = sdk('@deepseek-ai/dsh-llm')
  const meta = {turn:1,step:1}
  const resultEvents = new Map()
  app.on('tools/result', (exec, result) => {
    resultEvents.set(exec.callId, result.error?.info?.code)
  })
  app.tools.register({
    name: 'compress',
    description: 'Synthetic tool result fixture',
    parameters: {kind:{type:'string'}},
    output: {schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
    async execute({kind}) {
      if (kind === 'plain') throw new Error('COMPRESSION_INVALID private-canary')
      if (kind === 'structured') throw new HarnessError('private-canary','COMPRESSION_INVALID')
      return 'private-canary'
    },
  })
  const calls = ['ok','plain','structured'].map(id=>({
    type:'tool-call',id,name:'compress',arguments:JSON.stringify({kind:id}),
  }))
  session.append('assistant/message',{...meta,stream:[],message:createMessage({role:'assistant',content:calls,
    source:{kind:'model',provider:'fixture',model:'fixture'}})},{surfaceOp:'append'})
  const {results} = await app.tools.execute({
    calls,signal:new AbortController().signal,agent:{ctx:app,session},log:meta,
  })
  assert.deepEqual(results.map(({result})=>result.isError),[false,true,true])
  const expectedCodes = [['ok',undefined],['plain',undefined],['structured','COMPRESSION_INVALID']]
  assert.deepEqual(resultEvents,new Map(expectedCodes))
  const sessionResults = session.surface.nodes
    .map(seq=>session.eventAt(seq))
    .filter(event=>event?.type==='tool/result')
  assert.deepEqual(sessionResults.map(({data})=>[data.message.toolCallId,data.error?.code]),expectedCodes)
  await app.waterfall('agent/request-finish', {
    agent:{session}, turn:1, step:1, config:{provider:'fixture',model:'fixture'},
    reason:{kind:'error',failure:{code:'RATE_LIMIT',message:'private-canary'}},
  }, () => Promise.resolve(undefined))
  session.append('step/end',{turn:1,step:1})
  session.append('turn/end',{turn:1,reason:{kind:'completed'}})
  async function read(view,query='sessionId=desktop-smoke') {
    const path='/observability/'+view
    let status, body
    await routes.get(path).handler({method:'GET',url:path+'?'+query},
      {writeHead(code){status=code},end(data){body=JSON.parse(data)}},{principal:{kind:'owner'}})
    assert.equal(status,200,JSON.stringify(body))
    return body
  }
  const overview = await read('overview')
  assert.equal(overview.turns.completed,1)
  assert.equal(overview.reliability.toolEnded,3)
  assert.equal(overview.reliability.toolErrors,2)
  assert.deepEqual(overview.reliability.toolReasons,{unknown:1,compression_invalid:1})
  const runs = await read('traces')
  assert.equal(runs.traces.length,1)
  const trace = await read('trace','traceId='+runs.traces[0].traceId)
  const tools = trace.spans.filter(s=>s.kind==='tool.call')
  assert.equal(tools.length,overview.reliability.toolEnded)
  assert.equal(tools.filter(s=>s.status==='failed').length,overview.reliability.toolErrors)
  assert.equal(tools.filter(s=>s.status==='completed').length,1)
  const page=await read('timeline')
  assert.equal(page.rows.filter(r=>r.kind==='tool').length,3)
  const requestError = page.rows.find(r=>r.kind==='error' && r.provider==='fixture')
  assert.equal(requestError.failure.code,'RATE_LIMIT')
  assert.equal(requestError.turn,1)
  assert.equal(requestError.step,1)
  assert.ok(!JSON.stringify([overview,trace,page]).includes('private-canary'))
  assert.equal(page.host.mode,'live')
  assert.equal(page.host.steps,1)
  console.log('Desktop SDK', (await read('status')).hostVersion, '· native tool failures, session and hook codes, owner routes and trace redaction passed')
} finally {
  detach?.()
  await data?.close()
  await app.fiber.dispose()
  await rm(dir,{recursive:true,force:true})
}
