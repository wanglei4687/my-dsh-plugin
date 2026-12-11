// P4 producer: dsh-memory pushes `memory.completed` trace events for
// memory_search (recall) and memory_save (save) only — contract
// docs/trace-contract.md §5. These tests verify the whitelist-only metadata,
// the recall/save mapping, and that a missing or failing workflowTrace service
// never affects the memory tools.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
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
function makeHost(t, { traceService, withGet = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'memory-trace-'))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  const tools = {}
  const disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(_keys, fn) { fn({ webServer: { register() { return () => {} }, getOrigin() { return '' } } }) },
  }
  if (withGet) ctx.get = name => (name === 'workflowTrace' ? traceService : undefined)
  apply(ctx, { databasePath, embedding })
  const host = { tools, dir, close() { for (const fn of disposers.reverse()) fn() } }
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
