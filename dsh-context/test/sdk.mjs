// Run using the installed Desktop Electron as Node. No live profile is loaded.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { apply } from '../index.js'

const sdk = name => import(pathToFileURL(join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai', 'dsh-' + name, 'lib/index.js')))
const { assertSupportedJsonSchema, validateJsonSchemaValue } = await sdk('tools')
const { ToolResultPruner } = await sdk('compaction-tool-result-pruner')
const services = {}, hooks = {}, tools = {}
let statusRoute
const route = { provider: 'local', model: 'synthetic' }
const original = { role: 'tool', source: { kind: 'tool', callId: 'call' }, toolCallId: 'call',
  content: [{ type: 'text', text: 'a'.repeat(12000) }] }
const events = [{ type: 'tool/result', data: { message: original } }]
const session = {
  id: 'demo', header: { cwd: '/demo', version: 1 }, surface: { nodes: [0] },
  requestHeader: () => ({ config: route }), isOwnSeq: () => true,
  get seq(){return events.length},
  eventAt: seq => events[seq], deriveEventMessage: event => event.data.message,
  append(type, data, options) {
    const event = { type, data, seq: events.length, ...options }
    events.push(event)
    if (options?.surfaceOp) this.surface.nodes = this.surface.nodes.map(n=>n===options.surfaceOp.startSeq ? event.seq : n)
    return event
  },
}
const ctx = {
  get: key => services[key], provide(key, value) { services[key] = value },
  effect: fn => fn(), on(key, cb) { hooks[key] = cb },
  sessions: new Map([[session.id, session]]),
  webServer: { register(route) { statusRoute = route } },
  inject(keys, fn) { if (keys.every(key => key in ctx)) fn(ctx) },
  tools: { register(t) {
    assertSupportedJsonSchema(t.output.schema)
    tools[t.name] = t
  } },
  llm: { resolveModelInfo: () => ({ context: { contextWindow: 16000 } }) },
  tokenMeter: { estimateMessage: m => m.content[0].text.length,
    measure: s => ({ totalTokens: s.eventAt(s.surface.nodes[0]).data.message.content[0].text.length }) },
}
// Exercise the installed implementation on an in-memory session without starting Cordis.
services.toolResultPruner = Object.create(ToolResultPruner.prototype, {
  ctx: { value: ctx }, config: { value: { thresholdChars: 1000, headChars: 250, tailChars: 250 } },
})
apply(ctx, { mode: 'prune' })
const agent = { session, ctx }
session.append('turn/start',{turn:1})
await hooks['agent/pre-step']({ agent, turn:1, modelSelection: route, signal: new AbortController().signal },
  async () => ({ kind: 'enter', messages: [] }))
async function call(name, args) {
  const t = tools[name]
  assert.deepEqual(validateJsonSchemaValue(t.parameters, args), [])
  const result = await t.execute(args, { agent })
  assert.deepEqual(validateJsonSchemaValue(t.output.schema, result), [])
  return result
}
const status = await call('context_status', {})
assert.equal(status.mode,'shadow')
assert.equal(status.fallback,'no-scoped-adapter')
assert.equal(status.safety.mutation,'none')
assert.equal(events.length,2)
assert.equal(status.tokens,status.before)

async function readStatus(kind) {
  let code, body
  await statusRoute.handler(new Request('http://localhost/context-status/session?sessionId=demo'), {
    writeHead(status) { code = status },
    end(text) { body = JSON.parse(text) },
  }, { principal: { kind } })
  return { code, body }
}
assert.equal(statusRoute.auth, 'required')
assert.deepEqual(await readStatus('guest'), { code: 403, body: {} })
const owner = await readStatus('owner')
assert.equal(owner.code, 200)
assert.equal(owner.body.available, true)
assert.equal(owner.body.tokens, status.tokens)
assert.equal(owner.body.safety.mutation, 'none')
assert.deepEqual(owner.body.history.map(({ tokens, action }) => ({ tokens, action })),
  [{ tokens: status.tokens, action: status.action }])
assert.equal(events.length, 2)
console.log('PASS Context owner estimate and read-only history; guest denial')
// Probe the host independently to seed a real historical replacement.
services.toolResultPruner.pruneSession(session)
assert.deepEqual(events.map(e => e.type), ['tool/result','turn/start','compaction/prune','tool/result'])
assert.ok(ctx.tokenMeter.measure(session).totalTokens < status.before)
assert.equal((await call('context_read', { seq: 0 })).text.length, 4096)
console.log('PASS Desktop SDK schemas, native pruning and recovery', status)

// Simulate a fresh session object over durable events after a native pass.
events.length = 0
for(let i=0;i<65;i++){
  const id='tool-'+i
  events.push({type:'tool/result',seq:i,data:{message:{...original,toolCallId:id,source:{kind:'tool',callId:id},
    content:[{type:'text',text:'x'.repeat(6000)+'marker-'+i+'z'.repeat(6000)}]}}})
}
session.surface.nodes=events.map(e=>e.seq)
services.toolResultPruner.pruneSession(session)
const reopened = {...session,header:{...session.header}}
const exec={agent:{session:reopened}}
const refs=await tools.context_status.execute({},exec)
assert.equal(refs.available,false)
assert.equal(refs.recoverable.length,65)
for(const seq of refs.recoverable){
  const page=await tools.context_read.execute({seq,offset:4096},exec)
  assert.ok(page.text.includes('marker-'+seq+'z'))
}
reopened.isOwnSeq=n=>n!==0
assert.equal((await tools.context_read.execute({seq:0},exec)).available,false)
reopened.surface={nodes:[]}
assert.equal((await tools.context_read.execute({seq:1},exec)).available,false)
console.log('PASS 65 native originals after session reconstruction and stale/inherited denial')

// A real native pass can commit the first result before pricing the next fails.
events.length=0
for(const callId of ['first','second']){
  events.push({type:'tool/result',seq:events.length,data:{message:{...original,toolCallId:callId,source:{kind:'tool',callId}}}})
}
session.surface.nodes=[0,1]
session.append('turn/start',{turn:2})
let prices=0
ctx.tokenMeter.estimateMessage=()=>{if(++prices===2) throw Error('fixture meter unavailable');return 12000}
ctx.tokenMeter.measure=()=>({totalTokens:24000})
const step=()=>hooks['agent/pre-step']({agent,turn:2,modelSelection:route,signal:new AbortController().signal},
  async()=>({kind:'enter',messages:[]}))
await step()
assert.equal(events.length,3)
prices=0
assert.throws(()=>services.toolResultPruner.pruneSession(session),/fixture meter unavailable/)
const partial=await call('context_status',{})
assert.equal(partial.safety.mutation,'none')
assert.deepEqual(partial.recoverable,[0])
const last=events.length
await step()
assert.equal(events.length,last)
console.log('PASS read-only fallback and independent native partial commit recovery')
