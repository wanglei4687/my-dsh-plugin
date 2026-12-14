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
  const { createMessage, createToolResultMessage } = sdk('@deepseek-ai/dsh-llm')
  const meta = {turn:1,step:1}
  const calls = ['ok','missing'].map(id=>({type:'tool-call',id,name:'read',arguments:'{}'}))
  session.append('assistant/message',{...meta,stream:[],message:createMessage({role:'assistant',content:calls,
    source:{kind:'model',provider:'fixture',model:'fixture'}})},{surfaceOp:'append'})
  for (const {id:callId,name} of calls) {
    const call = session.append('tool/call',{...meta,callId,name,arguments:'{}'})
    session.append('tool/result',{...meta,message:createToolResultMessage({callId,
      content:[{type:'text',text:'private-canary'}],isError:callId==='missing'})},
      {surfaceOp:'append',sourceEventSeqs:[call.seq]})
  }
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
  assert.equal(overview.reliability.toolEnded,2)
  assert.equal(overview.reliability.toolErrors,1)
  const runs = await read('traces')
  assert.equal(runs.traces.length,1)
  const trace = await read('trace','traceId='+runs.traces[0].traceId)
  const tools = trace.spans.filter(s=>s.kind==='tool.call')
  assert.equal(tools.length,overview.reliability.toolEnded)
  assert.equal(tools.filter(s=>s.status==='failed').length,overview.reliability.toolErrors)
  assert.equal(tools.filter(s=>s.status==='completed').length,1)
  const page=await read('timeline')
  assert.equal(page.rows.filter(r=>r.kind==='tool').length,2)
  assert.ok(!JSON.stringify([overview,trace,page]).includes('private-canary'))
  assert.equal(page.host.mode,'live')
  assert.equal(page.host.steps,1)
  console.log('Desktop SDK', (await read('status')).hostVersion, '· session, projection, writer, owner routes, tool counts and trace redaction passed')
} finally {
  detach?.()
  await data?.close()
  await app.fiber.dispose()
  await rm(dir,{recursive:true,force:true})
}
