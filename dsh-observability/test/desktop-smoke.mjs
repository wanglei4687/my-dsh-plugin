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
try {
  await app.plugin(sdk('@deepseek-ai/dsh-session').default)
  await app.plugin(sdk('@deepseek-ai/dsh-session-projection').default)
  await app.plugin(sdk('@deepseek-ai/dsh-session-stats'))
  app.provide('webServer',{register(route) {
    routes.set(route.path,route)
    return () => routes.delete(route.path)
  }})
  await app.plugin(plugin,{databasePath:join(dir,'smoke.sqlite3')})
  const session = app.sessions.create('desktop-smoke')
  session.append('turn/start',{turn:1})
  session.append('step/start',{turn:1,step:1})
  session.append('step/end',{turn:1,step:1})
  session.append('turn/end',{turn:1,reason:{kind:'completed'}})
  async function read(view) {
    const path='/observability/'+view
    let status, body
    await routes.get(path).handler({method:'GET',url:path+'?sessionId=desktop-smoke'},
      {writeHead(code){status=code},end(data){body=JSON.parse(data)}},{principal:{kind:'owner'}})
    assert.equal(status,200,JSON.stringify(body))
    return body
  }
  assert.equal((await read('overview')).turns.completed,1)
  const page=await read('timeline')
  assert.equal(page.rows.length,2)
  assert.equal(page.host.mode,'live')
  assert.equal(page.host.steps,1)
  console.log('Desktop SDK', (await read('status')).hostVersion, '· session, projection, writer, owner routes passed')
} finally {
  await app.fiber.dispose()
  await rm(dir,{recursive:true,force:true})
}
