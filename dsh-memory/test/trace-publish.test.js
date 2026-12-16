// P4 producer: dsh-memory pushes `memory.completed` trace events for
// memory_search (recall) and memory_save (save) only — contract
// docs/trace-contract.md §5. These tests verify the whitelist-only metadata,
// the recall/save mapping, and that a missing or failing workflowTrace service
// never affects the memory tools.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../index.js'

const HEX32 = /^[a-f0-9]{32}$/
const ALLOWED = new Set(['operation', 'opId', 'callId', 'scope', 'resultCount', 'durationMs',
  'outcome', 'reasonCode', 'mode', 'fallback'])
// §5 field-level denylist (subset relevant to a memory producer) — never present.
const DENYLIST = new Set(['prompt', 'arguments', 'content', 'preview', 'message', 'messages', 'text',
  'systemPrompt', 'response', 'body', 'headers', 'task', 'summary', 'apiKey', 'key', 'secret', 'token',
  'command', 'commandLine', 'env', 'environment'])

function mockEmbedding(t) {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))
}

// Real plugin + SQLite store, with a fake Cordis context. `get` is omitted
// entirely when withGet is false (a host without the service registry accessor).
function makeHost(t, { traceService, withGet = true, config = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'memory-trace-'))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  const tools = {}
  const routes = new Map(), sessions = new Map()
  const disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(_keys, fn) { fn({ sessions, effect:ctx.effect, webServer: {
      register(route) { routes.set(route.path,route); return () => routes.delete(route.path) }, getOrigin() { return '' },
    } }) },
  }
  if (withGet) ctx.get = name => (name === 'workflowTrace' ? traceService : undefined)
  apply(ctx, { databasePath, embedding, ...config })
  const host = { tools, dir, databasePath, routes, sessions, close() { for (const fn of disposers.reverse()) fn() } }
  t.after(() => { host.close(); rmSync(dir, { recursive: true, force: true }) })
  return host
}

function makeExec(dir, { sessionId = 'sess-1', callId } = {}) {
  const exec = { agent: { session: { id: sessionId, header: { cwd: dir } } } }
  if (callId !== undefined) exec.callId = callId
  return exec
}

function collectKeys(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out)
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.push(key)
      collectKeys(child, out)
    }
  }
  return out
}

// No denylisted field, no unexpected attribute, and no body/query text anywhere.
function assertNoLeak(events, ...needles) {
  const json = JSON.stringify(events)
  for (const needle of needles) assert.equal(json.includes(needle), false, `trace leaked ${needle}`)
  for (const key of collectKeys(events)) assert.equal(DENYLIST.has(key), false, `trace leaked denylisted key ${key}`)
  for (const event of events) {
    for (const key of Object.keys(event.attributes)) assert.ok(ALLOWED.has(key), `unexpected trace attribute ${key}`)
  }
}

test('memory_save publishes a whitelisted memory.save envelope', async t => {
  mockEmbedding(t)
  const captured = []
  const h = makeHost(t, { traceService: { ingest(event) { captured.push(event); return { accepted: true } } } })
  const result = await h.tools.memory_save.execute(
    { content: 'TRACE-SECRET-BODY durable preference', scope: 'global', trigger: 'explicit' },
    makeExec(h.dir, { sessionId: 'sess-save', callId: 'call-save-1' }),
  )
  assert.equal(result.action, 'created')
  assert.equal(captured.length, 1)
  const [event] = captured
  assert.equal(event.schemaVersion, 1)
  assert.match(event.eventId, HEX32)
  assert.equal(event.traceId, '')
  assert.equal(event.spanId, '')
  assert.equal(event.sessionId, 'sess-save')
  assert.equal(event.source, 'memory')
  assert.equal(event.spanKind, 'memory.save')
  assert.equal(event.kind, 'memory.completed')
  assert.ok(Number.isSafeInteger(event.occurredMs))
  assert.ok(Math.abs(Date.now() - event.occurredMs) < 5000)
  assert.deepEqual(Object.keys(event.attributes).sort(),
    ['callId', 'durationMs', 'opId', 'operation', 'outcome', 'scope'])
  assert.equal(event.attributes.operation, 'save')
  assert.equal(event.attributes.outcome, 'ok')
  assert.equal(event.attributes.scope, 'global')
  assert.equal(event.attributes.callId, 'call-save-1')
  assert.match(event.attributes.opId, HEX32)
  assert.ok(Number.isSafeInteger(event.attributes.durationMs) && event.attributes.durationMs >= 0)
  assertNoLeak(captured, 'TRACE-SECRET-BODY')
})

test('memory_search publishes a memory.recall envelope with hit metadata', async t => {
  mockEmbedding(t)
  const captured = []
  const h = makeHost(t, { traceService: { ingest(event) { captured.push(event) } } })
  await h.tools.memory_save.execute(
    { content: 'TRACE-RECALL-BODY durable preference', scope: 'global', trigger: 'explicit' },
    makeExec(h.dir),
  )
  captured.length = 0
  const result = await h.tools.memory_search.execute(
    { query: 'TRACE-QUERY-TEXT', mode: 'keyword', limit: 5 },
    makeExec(h.dir, { sessionId: 'sess-recall', callId: 'call-recall-9' }),
  )
  assert.equal(result.memories.length, 1)
  assert.equal(captured.length, 1)
  const [event] = captured
  assert.equal(event.source, 'memory')
  assert.equal(event.spanKind, 'memory.recall')
  assert.equal(event.kind, 'memory.completed')
  assert.equal(event.sessionId, 'sess-recall')
  assert.equal(event.traceId, '')
  assert.equal(event.spanId, '')
  assert.deepEqual(Object.keys(event.attributes).sort(),
    ['callId', 'durationMs', 'fallback', 'mode', 'opId', 'operation', 'outcome', 'resultCount'])
  assert.equal(event.attributes.operation, 'recall')
  assert.equal(event.attributes.outcome, 'ok')
  assert.equal(event.attributes.resultCount, 1)
  assert.equal(event.attributes.mode, 'keyword')
  assert.equal(event.attributes.fallback, false)
  assert.equal(event.attributes.scope, undefined) // unscoped recall has no scope attribute
  assert.equal(event.attributes.callId, 'call-recall-9')
  assert.match(event.attributes.opId, HEX32)
  assertNoLeak(captured, 'TRACE-RECALL-BODY', 'TRACE-QUERY-TEXT')
})

test('zero-hit recall reports outcome zero and resultCount 0', async t => {
  const captured = []
  const h = makeHost(t, { traceService: { ingest(event) { captured.push(event) } } })
  const result = await h.tools.memory_search.execute(
    { query: 'no-such-memory', mode: 'keyword' },
    makeExec(h.dir, { sessionId: 'sess-zero' }),
  )
  assert.deepEqual(result.memories, [])
  assert.equal(captured.length, 1)
  assert.equal(captured[0].attributes.operation, 'recall')
  assert.equal(captured[0].attributes.outcome, 'zero')
  assert.equal(captured[0].attributes.resultCount, 0)
  assert.equal(captured[0].attributes.callId, undefined)
  assertNoLeak(captured, 'no-such-memory')
})

test('failed operations report outcome error with a stable reasonCode', async t => {
  const captured = []
  const h = makeHost(t, { traceService: { ingest(event) { captured.push(event) } } })
  await assert.rejects(
    h.tools.memory_save.execute(
      { content: 'no trigger supplied', scope: 'global' },
      makeExec(h.dir, { sessionId: 'sess-err', callId: 'call-err-1' }),
    ),
    /trigger is required/,
  )
  assert.equal(captured.length, 1)
  const [event] = captured
  assert.equal(event.spanKind, 'memory.save')
  assert.equal(event.sessionId, 'sess-err')
  assert.equal(event.attributes.operation, 'save')
  assert.equal(event.attributes.outcome, 'error')
  assert.equal(event.attributes.reasonCode, 'invalid_args')
  assert.equal(event.attributes.callId, 'call-err-1')
  assert.ok(Number.isSafeInteger(event.attributes.durationMs))
  assertNoLeak(captured, 'no trigger supplied')
})

test('missing workflowTrace service and throwing ingest never affect the tools', async t => {
  mockEmbedding(t)
  const noGet = makeHost(t, { withGet: false })
  const saved = await noGet.tools.memory_save.execute(
    { content: 'service absent still works', scope: 'global', trigger: 'explicit' },
    makeExec(noGet.dir),
  )
  assert.equal(saved.action, 'created')
  const found = await noGet.tools.memory_search.execute(
    { query: 'absent', mode: 'keyword' },
    makeExec(noGet.dir),
  )
  assert.equal(found.memories.length, 1)

  const throwing = makeHost(t, { traceService: { ingest() { throw new Error('queue full') } } })
  const saved2 = await throwing.tools.memory_save.execute(
    { content: 'ingest failure still works', scope: 'global', trigger: 'explicit' },
    makeExec(throwing.dir),
  )
  assert.equal(saved2.action, 'created')
  const found2 = await throwing.tools.memory_search.execute(
    { query: 'failure', mode: 'keyword' },
    makeExec(throwing.dir),
  )
  assert.equal(found2.memories.length, 1)
})

test('non-recall/save tools publish nothing and eventIds are unique', async t => {
  mockEmbedding(t)
  const captured = []
  const h = makeHost(t, { traceService: { ingest(event) { captured.push(event) } } })
  const saved = await h.tools.memory_save.execute(
    { content: 'TRACE-ONLY-TWO-OPS', scope: 'global', trigger: 'explicit' },
    makeExec(h.dir, { sessionId: 'sess-ops' }),
  )
  captured.length = 0
  await h.tools.memory_archive.execute({ id: saved.id, trigger: 'explicit' }, makeExec(h.dir))
  await h.tools.memory_delete.execute({ id: saved.id, trigger: 'explicit' }, makeExec(h.dir))
  assert.equal(captured.length, 0)

  await h.tools.memory_search.execute({ query: 'two-ops', mode: 'keyword' }, makeExec(h.dir))
  await h.tools.memory_search.execute({ query: 'two-ops', mode: 'keyword' }, makeExec(h.dir))
  assert.equal(captured.length, 2)
  assert.notEqual(captured[0].eventId, captured[1].eventId)
  assert.notEqual(captured[0].attributes.opId, captured[1].attributes.opId)
  assertNoLeak(captured, 'TRACE-ONLY-TWO-OPS')
})

test('workflow checkpoint is project scoped, optimistic and independent of embeddings', async t=>{
  const host=makeHost(t)
  const tool=host.tools.workflow_checkpoint
  const run=(args,exec=makeExec(host.dir))=>tool.execute({trigger:'explicit',workflow:'improvement',...args},exec)
  const save={action:'save',completed:['M1'],pending:['R1'],failed:['routing'],revision:0}
  await assert.rejects(run({...save,trigger:'automatic'}),/disabled/)
  await assert.rejects(run({...save,blocked:['M1']}),/Conflicting/)
  await assert.rejects(run({...save,passed:['private body']}),/Invalid/)
  const child=makeExec(host.dir)
  child.agent.session.header.origin='subagent'
  await assert.rejects(run(save,child),/lead/)
  const result=await run(save)
  assert.equal(result.next,'routing')
  assert.equal(result.revalidate,true)
  await assert.rejects(run(save),/changed/)
  const resumed=await run({action:'read'},makeExec(host.dir,{sessionId:'next'}))
  assert.deepEqual(result,resumed)
  assert.equal((await run({action:'read'},makeExec(tmpdir()))).found,false)
  assert.equal((await run({action:'delete',revision:1})).found,false)
  await assert.rejects(run(save),/changed/)
})

test('checkpoint UI reads bounded owner-only summaries and details for the current lead project', async t=>{
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Checkpoint reads must not call embeddings'))
  const host = makeHost(t)
  const lead = makeExec(host.dir)
  const session = lead.agent.session
  session.header.version = 3
  host.sessions.set(session.id,session)
  const path = '/memory-status/checkpoints'
  const endpoint = host.routes.get(path)
  assert.equal(endpoint.auth,'required')
  async function read(query, { principal = 'owner', method = 'GET' } = {}) {
    let status, body, headers
    await endpoint.handler({ method, url:path+'?'+query },{
      writeHead(code,fields) { status=code; headers=fields }, end(text) { body=JSON.parse(text) },
    },{ principal:{kind:principal} })
    assert.equal(headers['cache-control'],'private, no-store')
    return { status, body }
  }
  const query = 'sessionId='+session.id
  assert.deepEqual(await read(query,{principal:'guest'}),{status:403,body:{}})
  assert.equal((await read(query,{method:'POST'})).status,405)
  for (const invalid of ['','sessionId=','sessionId=a&sessionId=b',query+'&workflow=bad%20slug',
    query+'&workflow=a&workflow=b',query+'&project=foreign']) assert.equal((await read(invalid)).status,400)
  assert.deepEqual((await read(query)).body,{
    sessionId:session.id,version:3,available:true,checkpoints:[],truncated:false,
  })
  const reader = new DatabaseSync(host.databasePath,{readOnly:true})
  try {
    assert.equal(reader.prepare("SELECT name FROM sqlite_schema WHERE name='workflow_checkpoints'").get(),undefined)
  } finally { reader.close() }
  const run = (args,exec=lead) => host.tools.workflow_checkpoint.execute({trigger:'explicit',...args},exec)
  for (let i=0;i<21;i++) await run({action:'save',workflow:'task-'+i,revision:0,pending:['check-ui'],failed:['test-ui']})
  const list = (await read(query)).body
  assert.equal(list.checkpoints.length,20)
  assert.equal(list.truncated,true)
  assert.deepEqual(list.checkpoints[0].counts,{completed:0,pending:1,blocked:0,passed:0,failed:1})
  assert.doesNotMatch(JSON.stringify(list),/check-ui|test-ui|payload|projectKey/)
  const detailQuery = query+'&workflow=task-0'
  const detail = (await read(detailQuery)).body.checkpoint
  assert.deepEqual(detail.pending,['check-ui'])
  assert.equal(detail.next,'test-ui')
  assert.equal(detail.revision,1)
  assert.equal(detail.revalidate,true)
  const foreign = makeExec(tmpdir(),{sessionId:'other'})
  foreign.agent.session.header.version = 1
  host.sessions.set('other',foreign.agent.session)
  assert.equal((await read('sessionId=other&workflow=task-0')).body.checkpoint,null)
  const pending = read(detailQuery)
  session.header.version++
  assert.equal((await pending).body.reason,'session-unavailable')
  session.header.parentSession = 'parent'
  assert.equal((await read(query)).body.reason,'session-unavailable')
  delete session.header.parentSession
  await run({action:'delete',workflow:'task-0',revision:1})
  assert.equal((await read(detailQuery)).body.checkpoint,null)
  assert.equal((await read(query)).body.truncated,false)
})

test('workflow checkpoint list discovers bounded current-project rows without a slug', async t=>{
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Checkpoint reads must not call embeddings'))
  const host=makeHost(t)
  const tool=host.tools.workflow_checkpoint
  const lead=makeExec(host.dir)
  const run=(args,exec=lead)=>tool.execute({trigger:'explicit',...args},exec)

  // A fresh store: no slug, no checkpoint table, no write.
  assert.deepEqual(await run({action:'list'}),{checkpoints:[],truncated:false})
  const reader=new DatabaseSync(host.databasePath,{readOnly:true})
  try {
    assert.equal(reader.prepare("SELECT name FROM sqlite_schema WHERE name='workflow_checkpoints'").get(),undefined)
  } finally { reader.close() }

  const child=makeExec(host.dir,{sessionId:'child'})
  child.agent.session.header.origin='subagent'
  await assert.rejects(run({action:'list'},child),/lead/)

  // Automatic discovery follows autoRecall and does not enable automatic saves.
  assert.deepEqual(await run({action:'list',trigger:'automatic'}),{checkpoints:[],truncated:false})
  await assert.rejects(run({action:'save',workflow:'auto-write',revision:0,pending:['M1'],trigger:'automatic'}),/disabled/)

  // Fixed clock proves deterministic ordering: updated_at DESC, workflow ASC.
  const now=1_700_000_000_000
  t.mock.method(Date,'now',()=>now)
  for (let i=0;i<21;i++) await run({action:'save',workflow:'task-'+String(i).padStart(2,'0'),revision:0,
    completed:['done-task'],pending:['wait-task'],passed:['pass-task'],failed:['fail-task']})
  const listed=await run({action:'list'})
  assert.equal(listed.checkpoints.length,20)
  assert.equal(listed.truncated,true)
  assert.deepEqual(listed.checkpoints.map(row=>row.workflow),
    Array.from({length:20},(_,i)=>'task-'+String(i).padStart(2,'0')))
  const [row]=listed.checkpoints
  assert.deepEqual(row,{
    workflow:'task-00',revision:1,
    counts:{completed:1,pending:1,blocked:0,passed:1,failed:1},
    next:'fail-task',updatedAt:now,revalidate:true,
  })
  assert.deepEqual(Object.keys(row).sort(),
    ['counts','next','revalidate','revision','updatedAt','workflow'])
  assert.deepEqual(Object.keys(row.counts).sort(),
    ['blocked','completed','failed','passed','pending'])
  const serialized=JSON.stringify(listed)
  for (const leaked of ['done-task','wait-task','pass-task','payload','projectKey'])
    assert.equal(serialized.includes(leaked),false,'list leaked '+leaked)
})

test('automatic checkpoint discovery requires autoRecall without enabling writes', async t=>{
  const host=makeHost(t,{config:{autoRecall:false}})
  const tool=host.tools.workflow_checkpoint
  const lead=makeExec(host.dir)
  const run=(args,exec=lead)=>tool.execute({trigger:'explicit',...args},exec)
  await assert.rejects(run({action:'list',trigger:'automatic'}),/disabled/)
  assert.deepEqual(await run({action:'list'}),{checkpoints:[],truncated:false})
  await run({action:'save',workflow:'explicit-only',revision:0,pending:['M1']})
  assert.equal((await run({action:'list'})).checkpoints[0].workflow,'explicit-only')
  await assert.rejects(run({action:'read',workflow:'explicit-only',trigger:'automatic'}),/disabled/)
  await assert.rejects(run({action:'save',workflow:'auto-only',revision:0,pending:['M1'],trigger:'automatic'}),/disabled/)
})

test('checkpoint list omits deleted and foreign-project rows and rejects list payloads', async t=>{
  const host=makeHost(t)
  const tool=host.tools.workflow_checkpoint
  const lead=makeExec(host.dir)
  const run=(args,exec=lead)=>tool.execute({trigger:'explicit',...args},exec)
  const now=1_700_000_000_000
  t.mock.method(Date,'now',()=>now)
  const foreignDir=join(host.dir,'foreign')
  mkdirSync(foreignDir)
  const foreign=makeExec(foreignDir,{sessionId:'foreign'})
  await run({action:'save',workflow:'shared',revision:0,completed:['a-done'],failed:['a-fail']})
  await run({action:'save',workflow:'only-a',revision:0,pending:['a-wait']})
  await run({action:'save',workflow:'deleted',revision:0,pending:['gone']})
  await run({action:'delete',workflow:'deleted',revision:1})
  await run({action:'save',workflow:'shared',revision:0,completed:['b-done'],failed:['b-fail']},foreign)
  await run({action:'save',workflow:'only-b',revision:0,pending:['b-wait']},foreign)
  const aList=await run({action:'list'})
  assert.deepEqual(aList,{
    checkpoints:[
      {workflow:'only-a',revision:1,counts:{completed:0,pending:1,blocked:0,passed:0,failed:0},
        next:'a-wait',updatedAt:now,revalidate:true},
      {workflow:'shared',revision:1,counts:{completed:1,pending:0,blocked:0,passed:0,failed:1},
        next:'a-fail',updatedAt:now,revalidate:true},
    ],
    truncated:false,
  })
  const bList=await run({action:'list'},foreign)
  assert.deepEqual(bList.checkpoints.map(row=>row.workflow),['only-b','shared'])
  assert.equal(bList.checkpoints[1].next,'b-fail')
  const aJson=JSON.stringify(aList)
  assert.equal(aJson.includes('b-done'),false)
  assert.equal(aJson.includes('deleted'),false)
  for (const invalid of [
    {action:'list',workflow:'shared'},
    {action:'list',revision:0},
    {action:'list',pending:['M1']},
  ]) await assert.rejects(run(invalid),/Invalid checkpoint request/)
})

test('workflow checkpoint input schema is object-rooted with an optional workflow for list', t=>{
  const { tools } = makeHost(t)
  const schema = tools.workflow_checkpoint.parameters
  assert.equal(schema.type,'object')
  assert.equal(schema.additionalProperties,false)
  assert.deepEqual(schema.required.toSorted(),['action','trigger'])
  assert.equal(schema.required.includes('workflow'),false)
  assert.deepEqual(schema.properties.action.enum.toSorted(),['delete','list','read','save'])
  assert.equal(schema.properties.action.type,'string')
  assert.ok(schema.properties.workflow)
  assert.deepEqual(schema.properties.trigger.enum.toSorted(),['automatic','explicit'])
  for (const field of ['completed','pending','blocked','passed','failed'])
    assert.equal(schema.properties[field].type,'array')
})

test('Desktop registration accepts a typed object or a union of typed output branches', t => {
  // DSH checks output schemas during tools.register, before mounting the web routes.
  // The host stub used by the other tests does not perform this check.
  const { tools } = makeHost(t)
  function inspect(schema, path) {
    if (schema.oneOf) {
      assert.equal(Object.hasOwn(schema, 'type'), false, path + ' cannot declare both type and oneOf')
      assert.ok(schema.oneOf.length >= 2, path)
      schema.oneOf.forEach((branch, i) => inspect(branch, path + '.oneOf[' + i + ']'))
    }
    if (schema.properties) {
      assert.equal(schema.type, 'object', path)
      for (const [key, child] of Object.entries(schema.properties)) inspect(child, path + '.' + key)
    }
    if (schema.items) inspect(schema.items, path + '.items')
  }
  for (const tool of Object.values(tools)) inspect(tool.output.schema, tool.name)
  for (const name of ['memory_save', 'memory_search', 'memory_update']) {
    assert.ok(tools[name].output.schema.oneOf.every(branch => branch.type === 'object'))
  }
})
