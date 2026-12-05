// Exercise the real plugin and SQLite store with deterministic embeddings.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { apply } from './index.js'

test('memory policy, project boundaries, migration and dashboard routes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-policy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  let offline = false
  t.mock.method(globalThis, 'fetch', async () => {
    if (offline) throw new Error('offline')
    return Response.json({ data: [{ embedding: [1, 1] }] })
  })

  function host(settings = {}) {
    const tools = {}, routes = {}, events = {}, disposers = []
    const ctx = {
      tools: { register(tool) { tools[tool.name] = tool } },
      systemPrompt: { section() {} },
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on(name, callback) { events[name] = callback },
      inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
    }
    apply(ctx, { databasePath, embedding, ...settings })
    return { tools, routes, events, close() { for (const fn of disposers.reverse()) fn() } }
  }

  let h = host()
  t.after(() => h.close())
  function session(name) {
    const path = join(dir, name)
    mkdirSync(path)
    return { agent: { session: { id: name, header: { cwd: path } } } }
  }
  const a = session('a'), b = session('b'), none = { agent: { session: { id: 'none', header: {} } } }
  const call = (tool, args, ctx = a) => h.tools['memory_' + tool].execute(args, ctx)
  const save = (content, scope, more = {}, ctx = a) => call('save', { content, scope, trigger: 'explicit', ...more }, ctx)
  const search = (args, ctx = a) => call('search', { query: 'shared', ...args }, ctx)

  const global = await save('shared global', 'global')
  h.close()
  // Recreate the v1 on-disk shape around a populated record.
  const legacy = new DatabaseSync(databasePath)
  for (const col of ['supersedes_id', 'source_message_id', 'source_type'])
    legacy.exec('ALTER TABLE dsh_memories DROP COLUMN ' + col)
  legacy.exec('PRAGMA user_version=1')
  legacy.close()
  h = host()
  assert.equal((await search({ mode: 'keyword' })).memories[0].sourceType, null)
  function attach(agent) {
    const bus = new EventEmitter()
    agent.ctx = { on(name, fn) { bus.on(name, fn); return () => bus.off(name, fn) } }
    h.events['agent/created']({ agent })
    return bus
  }
  const aBus = attach(a.agent)
  const bBus = attach(b.agent)
  aBus.emit('agent/inbox/claimed', { agent: a.agent, message: { id: 'message-a' } })
  bBus.emit('agent/inbox/claimed', { agent: b.agent, message: { id: 'message-b' } })
  // Nested scope dispatch can also reach ancestors.
  aBus.emit('agent/inbox/claimed', { agent: b.agent, message: { id: 'message-b' } })
  aBus.emit('agent/turn-stopping', { agent: b.agent })
  const [first, duplicate] = await Promise.all([1, 2].map(() => save('shared decision', 'project', { trigger: 'explicit' })))
  assert.equal(first.id, duplicate.id)
  assert.deepEqual(new Set([first.action, duplicate.action]), new Set(['created', 'reused']))
  const foreign = await save('shared foreign', 'project', {}, b)
  assert.equal((await search({ scope: 'project' }, b)).memories[0].sourceMessageId, 'message-b')
  bBus.emit('agent/turn-stopping', { agent: b.agent })
  const afterStop = await save('after stopping', 'project', {}, b)
  assert.equal((await search({ query: 'stopping', mode: 'keyword' }, b)).memories[0].sourceMessageId, null)
  await call('delete', { id: afterStop.id, trigger: 'explicit' }, b)
  for (const mode of ['keyword', 'hybrid', 'semantic']) {
    for (const [ctx, ids] of [[a, [global.id, first.id]], [b, [global.id, foreign.id]], [none, [global.id]]]) {
      const result = await search({ mode }, ctx)
      assert.deepEqual(new Set(result.memories.map(m => m.id)), new Set(ids))
    }
  }
  for (const name of ['update', 'delete', 'archive', 'restore'])
    await assert.rejects(call(name, { id: foreign.id, content: 'correction', trigger: 'explicit' }), /not found/)
  await assert.rejects(save('ambiguous', 'project', {}, none), /current project/)
  await assert.rejects(save('denied', 'global', { trigger: 'automatic' }), /disabled/)
  await assert.rejects(save('shared invalid', 'project', { supersedesId: foreign.id }), /not found/)
  const replaced = await save('shared replacement', 'project', { supersedesId: first.id, trigger: 'explicit' })
  assert.equal(replaced.action, 'superseded')
  assert.equal((await save('shared replacement', 'project', { supersedesId: first.id })).action, 'reused')
  const replacement = (await search({ mode: 'keyword', scope: 'project' })).memories
  assert.deepEqual(replacement.map(m => m.id), [replaced.id])
  assert.equal(replacement[0].supersedesId, first.id)
  assert.equal(replacement[0].sourceMessageId, 'message-a')
  assert.deepEqual((await search({ archived: true, scope: 'project' })).memories.map(m => m.id), [first.id])

  offline = true
  const fallback = await search({ trigger: 'automatic' })
  assert.equal(fallback.fallback, true)
  assert.equal(fallback.mode, 'keyword')
  assert.ok(fallback.memories.length)
  await assert.rejects(search({ mode: 'semantic' }), /failed to embed/)
  await assert.rejects(save('failed write', 'global'), /failed to embed/)
  assert.deepEqual((await search({ mode: 'keyword', query: 'nonexistent' })).memories, [])

  const route = h.routes['/memory-status/web']
  const req = new Request('http://localhost/memory-status/web')
  assert.equal(route.auth, 'required')
  for (const peer of [undefined, { principal: { kind: 'agent' } }]) {
    const denied = await route.resource(req, peer)
    assert.equal(denied.status, 403)
    assert.equal(await denied.text(), '')
  }
  const response = await route.resource(req, { principal: { kind: 'owner' } })
  assert.match(response.headers.get('content-type'), /application\/json/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const page = await response.json()
  assert.equal(page.memories.find(m => m.id === replaced.id).sourceMessageId, 'message-a')
  const dashRoute = h.routes['/memory-status/dashboard']
  assert.equal(dashRoute.auth, 'anonymous')
  const dash = await dashRoute.resource(new Request('http://localhost/memory-status/dashboard'))
  assert.equal(dash.status, 200)
  assert.match(dash.headers.get('content-type'), /text\/html/)
  assert.equal(dash.headers.get('cache-control'), 'no-store')
  const html = await dash.text()
  assert.match(html, /Memory dashboard/)
  assert.match(html, /window\.__MEMORY_DATA__/)
  assert.match(html, /shared global/)
  for (const name of ['update', 'delete', 'archive', 'restore']) {
    assert.ok(h.tools['memory_' + name].parameters.properties.trigger)
    await assert.rejects(call(name, { trigger: 'automatic', id: replaced.id, content: 'change' }), /disabled/)
  }
  assert.ok(page.events.some(e => e.fallback && e.mode === 'keyword'))
  assert.ok(page.events.some(e => e.action === 'reused'))
  assert.ok(page.events.some(e => e.reasonCode === 'embedding_failed'))
  assert.ok(page.events.some(e => e.hitCount === 0 && e.outcome === 'ok'))

  offline = false
  await call('archive', { id: replaced.id, trigger: 'explicit' })
  await call('restore', { id: replaced.id, ttlDays: 1, trigger: 'explicit' })
  const db = new DatabaseSync(databasePath)
  db.prepare("UPDATE dsh_memories SET expires_at='2000-01-01' WHERE id=?").run(replaced.id)
  db.close()
  assert.equal((await search({ scope: 'project' })).memories.length, 0)
  await call('restore', { id: replaced.id, trigger: 'explicit' })
  await call('delete', { id: replaced.id, trigger: 'explicit' })
  for (const mode of ['semantic', 'keyword']) assert.equal((await search({ mode, scope: 'project' })).memories.length, 0)
  // Regression: a write with no explicit trigger fails closed (nothing saved),
  // while an explicitly requested write succeeds.
  await assert.rejects(call('save', { content: 'triggerless write', scope: 'global' }), /trigger is required/)
  await assert.rejects(call('update', { id: global.id, content: 'x' }), /trigger is required/)
  await assert.rejects(call('delete', { id: global.id }), /trigger is required/)
  await assert.rejects(call('archive', { id: global.id }), /trigger is required/)
  await assert.rejects(call('restore', { id: global.id }), /trigger is required/)
  assert.equal((await search({ mode: 'keyword', query: 'triggerless' })).memories.length, 0)
  const explicitWrite = await call('save', { content: 'explicit write', scope: 'global', trigger: 'explicit' })
  assert.equal(explicitWrite.action, 'created')
  await call('delete', { id: explicitWrite.id, trigger: 'explicit' })
  h.close()
  assert.equal(aBus.listenerCount('agent/inbox/claimed'), 0)
  h = host({ autoRecall: false, autoSave: true })
  await assert.rejects(search({ trigger: 'automatic' }), /disabled/)
  await search({ trigger: 'explicit' })
  assert.equal((await save('allowed', 'global', { trigger: 'automatic' })).action, 'created')
  h.close()
  h = host({ enabled: false })
  await assert.rejects(search({ mode: 'keyword' }), /disabled/)
  await assert.rejects(call('delete', { id: global.id }), /disabled/)
})
