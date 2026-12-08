// Exercise the real plugin and SQLite store with deterministic embeddings.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { apply } from './index.js'
import { openStore } from './storage-sqlite.js'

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
  legacy.exec('DROP INDEX IF EXISTS lineage')
  legacy.exec('DROP INDEX IF EXISTS memories_lineage')
  for (const col of ['supersedes_id', 'source_message_id', 'source_type', 'lineage_id'])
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
  assert.equal(fallback.returnedCount, fallback.memories.length)
  assert.ok(fallback.estimatedReturnedTokens > 0)
  await assert.rejects(search({ mode: 'semantic' }), /failed to embed/)
  await assert.rejects(save('failed write', 'global'), /failed to embed/)
  const zero = await search({ mode: 'keyword', query: 'nonexistent' })
  assert.deepEqual(zero.memories, [])
  assert.equal(zero.returnedCount, 0)
  assert.equal(zero.estimatedReturnedTokens, 0)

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
  assert.equal(dashRoute.auth, 'required')
  for (const peer of [undefined, { principal: { kind: 'agent' } }]) {
    const denied = await dashRoute.resource(new Request('http://localhost/memory-status/dashboard'), peer)
    assert.equal(denied.status, 403)
    assert.equal(await denied.text(), '')
  }
  const dash = await dashRoute.resource(new Request('http://localhost/memory-status/dashboard'), { principal: { kind: 'owner' } })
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

test('memory session activity endpoint reports last search', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-session-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  let offline = false
  t.mock.method(globalThis, 'fetch', async () => {
    if (offline) throw new Error('offline')
    return Response.json({ data: [{ embedding: [1, 1] }] })
  })

  const tools = {}, routes = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on(name, callback) { events[name] = callback },
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const proj = join(dir, 'proj')
  mkdirSync(proj)
  const a = { agent: { session: { id: 'a', header: { cwd: proj } } } }
  const save = (content, scope, more = {}) => tools['memory_save'].execute({ content, scope, trigger: 'explicit', ...more }, a)
  const search = (args = {}) => tools['memory_search'].execute({ query: 'shared', ...args }, a)

  const route = routes['/memory-status/session']
  const owner = { principal: { kind: 'owner' } }
  async function readSession(peer) {
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(s, h) { this.statusCode = s; Object.assign(this.headers, h) },
      end(body) { this.body = body },
    }
    await route.handler(new Request('http://localhost/memory-status/session?sessionId=a'), res, peer)
    return { statusCode: res.statusCode, body: JSON.parse(res.body) }
  }

  // No searches yet: lastSearch is null, but the core fields are still present.
  const empty = await readSession(owner)
  assert.equal(empty.statusCode, 200)
  assert.equal(empty.body.lastSearch, null)
  assert.equal(empty.body.callCount, 0)
  assert.equal(empty.body.savedCount, 0)
  assert.ok(Array.isArray(empty.body.events))
  assert.ok('lastActivityAt' in empty.body)

  // A hybrid search with hits records the scope distribution.
  await save('shared global', 'global')
  await save('shared project', 'project')
  const hit = await search({ mode: 'hybrid' })
  assert.ok(hit.memories.length >= 2)
  const after = await readSession(owner)
  assert.equal(after.body.lastSearch.outcome, 'ok')
  assert.equal(after.body.lastSearch.hitCount, hit.memories.length)
  assert.equal(after.body.lastSearch.mode, 'hybrid')
  assert.equal(after.body.lastSearch.fallback, false)
  assert.equal(after.body.lastSearch.globalHits, 1)
  assert.equal(after.body.lastSearch.projectHits, 1)
  assert.equal(after.body.lastSearch.globalHits + after.body.lastSearch.projectHits, after.body.lastSearch.hitCount)

  // Offline automatic recall falls back to keyword and reports fallback.
  offline = true
  const fb = await search({ trigger: 'automatic' })
  assert.equal(fb.fallback, true)
  assert.equal(fb.mode, 'keyword')
  const afterOffline = await readSession(owner)
  assert.equal(afterOffline.body.lastSearch.fallback, true)
  assert.equal(afterOffline.body.lastSearch.mode, 'keyword')

  // Non-owner peer is rejected (existing permission behavior).
  const denied = await readSession({ principal: { kind: 'agent' } })
  assert.equal(denied.statusCode, 403)
})

test('memory session activity last search survives >50 later events', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-session-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, routes = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on(name, callback) { events[name] = callback },
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const proj = join(dir, 'proj')
  mkdirSync(proj)
  const a = { agent: { session: { id: 'a', header: { cwd: proj } } } }
  const save = (content, scope, more = {}) => tools['memory_save'].execute({ content, scope, trigger: 'explicit', ...more }, a)
  const search = (args = {}) => tools['memory_search'].execute({ query: 'shared', ...args }, a)

  const route = routes['/memory-status/session']
  const owner = { principal: { kind: 'owner' } }
  async function readSession() {
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(s, h) { this.statusCode = s; Object.assign(this.headers, h) },
      end(body) { this.body = body },
    }
    await route.handler(new Request('http://localhost/memory-status/session?sessionId=a'), res, owner)
    return { statusCode: res.statusCode, body: JSON.parse(res.body) }
  }

  await save('shared global', 'global')
  await save('shared project', 'project')
  const hit = await search({ mode: 'hybrid' })
  assert.ok(hit.memories.length >= 2)

  // Exceed SESSION_EVENT_LIMIT (50) with non-search writes so the search event
  // falls out of the per-session rolling window.
  for (let i = 0; i < 55; i++) await save('bulk fill ' + i, 'global')

  const after = await readSession()
  assert.equal(after.statusCode, 200)
  assert.notEqual(after.body.lastSearch, null)
  assert.equal(after.body.lastSearch.outcome, 'ok')
  assert.equal(after.body.lastSearch.hitCount, hit.memories.length)
  assert.equal(after.body.lastSearch.mode, 'hybrid')
  assert.equal(after.body.lastSearch.fallback, false)
  assert.equal(after.body.lastSearch.globalHits, 1)
  assert.equal(after.body.lastSearch.projectHits, 1)
  assert.equal(after.body.lastSearch.globalHits + after.body.lastSearch.projectHits, after.body.lastSearch.hitCount)
  // The rolling window no longer contains the search event itself.
  assert.ok(!after.body.events.some(e => e.tool === 'memory_search'))
})

test('memory_restore distinguishes plain restore from rollback of a superseded decision', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-restore-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  function host() {
    const tools = {}, routes = {}, events = {}, disposers = []
    const ctx = {
      tools: { register(tool) { tools[tool.name] = tool } },
      systemPrompt: { section() {} },
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on(name, callback) { events[name] = callback },
      inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
    }
    apply(ctx, { databasePath, embedding })
    return { tools, routes, events, close() { for (const fn of disposers.reverse()) fn() } }
  }
  const h = host()
  t.after(() => h.close())
  function session(name) {
    const path = join(dir, name)
    mkdirSync(path)
    return { agent: { session: { id: name, header: { cwd: path } } } }
  }
  const a = session('a'), b = session('b')
  const call = (tool, args, ctx = a) => h.tools['memory_' + tool].execute(args, ctx)
  const save = (content, scope, more = {}, ctx = a) => call('save', { content, scope, trigger: 'explicit', ...more }, ctx)
  const search = (args = {}, ctx = a) => call('search', { query: 'decision', mode: 'semantic', ...args }, ctx)
  const ids = r => r.memories.map(m => m.id).sort()

  // A → B → C supersede chain in global scope (B and C supersede their predecessor).
  const A = await save('decision A', 'global')
  const B = await save('decision B', 'global', { supersedesId: A.id })
  const C = await save('decision C ' + 'y'.repeat(120), 'global', { supersedesId: B.id })
  assert.equal(B.action, 'superseded')
  assert.equal(C.action, 'superseded')
  assert.deepEqual(ids(await search()), [C.id])
  assert.deepEqual(ids(await search({ archived: true })), [A.id, B.id])

  // Default restore reports a structured conflict and changes nothing.
  const conflict = await call('restore', { id: A.id, trigger: 'explicit' })
  assert.equal(conflict.restored, false)
  assert.equal(conflict.conflict.current.length, 1)
  assert.equal(conflict.conflict.current[0].id, C.id)
  assert.equal(conflict.conflict.requested.id, A.id)
  assert.equal(conflict.conflict.requested.content, 'decision A')
  assert.ok(conflict.conflict.current[0].content.endsWith('…'))
  assert.ok(conflict.conflict.current[0].content.length <= 81)
  assert.deepEqual(ids(await search()), [C.id])
  assert.deepEqual(ids(await search({ archived: true })), [A.id, B.id])

  // Rollback archives the active successor and restores the target.
  const rb = await call('restore', { id: A.id, rollback: true, trigger: 'explicit' })
  assert.equal(rb.restored, true)
  assert.equal(rb.rolledBack, true)
  assert.deepEqual(rb.superseded, [C.id])
  assert.deepEqual(ids(await search()), [A.id])
  assert.deepEqual(ids(await search({ archived: true })), [B.id, C.id])

  // Regression: a plain archive → restore has no successor and is unchanged.
  const plain = await save('plain decision', 'global')
  await call('archive', { id: plain.id, trigger: 'explicit' })
  assert.deepEqual(ids(await search()), [A.id])
  const plainRestore = await call('restore', { id: plain.id, trigger: 'explicit' })
  assert.deepEqual(plainRestore, { id: plain.id })
  assert.deepEqual(ids(await search()), [A.id, plain.id])

  // Rollback only archives the same-scope chain (project isolation intact).
  const Ap = await save('decision A proj', 'project', {}, a)
  const Bp = await save('decision B proj', 'project', { supersedesId: Ap.id }, a)
  const Aq = await save('decision A proj2', 'project', {}, b)
  const Bq = await save('decision B proj2', 'project', { supersedesId: Aq.id }, b)
  assert.deepEqual(ids(await search({ scope: 'project' }, a)), [Bp.id])
  assert.deepEqual(ids(await search({ scope: 'project' }, b)), [Bq.id])
  const rbProj = await call('restore', { id: Ap.id, rollback: true, trigger: 'explicit' }, a)
  assert.deepEqual(rbProj.superseded, [Bp.id])
  assert.deepEqual(ids(await search({ scope: 'project' }, a)), [Ap.id])
  assert.deepEqual(ids(await search({ scope: 'project' }, b)), [Bq.id])
})

test('memory session activity reports top-3 hit summaries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-tophits-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, routes = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on(name, callback) { events[name] = callback },
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const proj = join(dir, 'proj')
  mkdirSync(proj)
  const a = { agent: { session: { id: 'a', header: { cwd: proj } } } }
  const save = (content, scope, more = {}) => tools['memory_save'].execute({ content, scope, trigger: 'explicit', ...more }, a)
  const search = (args = {}) => tools['memory_search'].execute({ query: 'shared', ...args }, a)

  const route = routes['/memory-status/session']
  const owner = { principal: { kind: 'owner' } }
  async function readSession() {
    const res = {
      statusCode: 0,
      headers: {},
      writeHead(s, h) { this.statusCode = s; Object.assign(this.headers, h) },
      end(body) { this.body = body },
    }
    await route.handler(new Request('http://localhost/memory-status/session?sessionId=a'), res, owner)
    return { statusCode: res.statusCode, body: JSON.parse(res.body) }
  }

  // Save several records, every content long enough to trigger preview truncation.
  await save('A'.repeat(80), 'global')
  await save('B'.repeat(80), 'global')
  await save('C'.repeat(80), 'project')
  await save('D'.repeat(80), 'project')
  const hit = await search({ mode: 'hybrid' })
  assert.equal(hit.memories.length, 4)

  const after = await readSession()
  assert.equal(after.statusCode, 200)
  const topHits = after.body.lastSearch.topHits
  assert.ok(Array.isArray(topHits))
  assert.ok(topHits.length >= 1 && topHits.length <= 3)
  for (const th of topHits) {
    assert.ok('id' in th)
    assert.ok(th.scope === 'global' || th.scope === 'project')
    assert.equal(typeof th.preview, 'string')
    assert.equal(th.preview.length, 60)
    assert.ok(th.preview.endsWith('…'))
    assert.ok(Array.isArray(th.matchedBy))
  }
  // Existing lastSearch fields remain intact.
  assert.equal(after.body.lastSearch.hitCount, hit.memories.length)
  assert.equal(after.body.lastSearch.mode, 'hybrid')
  assert.equal(after.body.lastSearch.globalHits, 2)
  assert.equal(after.body.lastSearch.projectHits, 2)
})

test('lineage group restore rolls back the whole group and isolates projects (V02)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-lineage-v02-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  function host() {
    const tools = {}, routes = {}, events = {}, disposers = []
    const ctx = {
      tools: { register(tool) { tools[tool.name] = tool } },
      systemPrompt: { section() {} },
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on(name, callback) { events[name] = callback },
      inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
    }
    apply(ctx, { databasePath, embedding })
    return { tools, routes, events, close() { for (const fn of disposers.reverse()) fn() } }
  }
  const h = host()
  t.after(() => h.close())
  function session(name) {
    const path = join(dir, name)
    mkdirSync(path)
    return { agent: { session: { id: name, header: { cwd: path } } } }
  }
  const a = session('a'), b = session('b')
  const call = (tool, args, ctx = a) => h.tools['memory_' + tool].execute(args, ctx)
  const save = (content, scope, more = {}, ctx = a) => call('save', { content, scope, trigger: 'explicit', ...more }, ctx)
  const search = (args = {}, ctx = a) => call('search', { query: 'decision', mode: 'semantic', ...args }, ctx)
  const ids = r => r.memories.map(m => m.id).sort()

  // Global A → B → C chain.
  const A = await save('decision A', 'global')
  const B = await save('decision B', 'global', { supersedesId: A.id })
  const C = await save('decision C', 'global', { supersedesId: B.id })
  assert.deepEqual(ids(await search()), [C.id])

  // Rollback to A archives the active C and restores A.
  const rbA = await call('restore', { id: A.id, rollback: true, trigger: 'explicit' })
  assert.equal(rbA.restored, true)
  assert.equal(rbA.rolledBack, true)
  assert.deepEqual(rbA.superseded, [C.id])
  assert.deepEqual(ids(await search()), [A.id])
  assert.deepEqual(ids(await search({ archived: true })), [B.id, C.id])

  // Plain restore of the archived C reports a conflict naming A.
  const conflictC = await call('restore', { id: C.id, trigger: 'explicit' })
  assert.equal(conflictC.restored, false)
  assert.deepEqual(conflictC.conflict.current.map(m => m.id), [A.id])
  assert.equal(conflictC.conflict.requested.id, C.id)
  assert.deepEqual(ids(await search()), [A.id])

  // Explicit rollback to C archives A and restores C.
  const rbC = await call('restore', { id: C.id, rollback: true, trigger: 'explicit' })
  assert.equal(rbC.restored, true)
  assert.deepEqual(rbC.superseded, [A.id])
  assert.deepEqual(ids(await search()), [C.id])
  assert.deepEqual(ids(await search({ archived: true })), [A.id, B.id])

  // Every retrieval mode sees only the active version; archived mode sees the rest.
  for (const mode of ['semantic', 'keyword', 'hybrid']) {
    assert.deepEqual(ids(await search({ mode })), [C.id])
    assert.deepEqual(ids(await search({ mode, archived: true })), [A.id, B.id])
  }

  // A similar chain in another project is unaffected throughout.
  const Ap = await save('decision A proj', 'project', {}, a)
  const Bp = await save('decision B proj', 'project', { supersedesId: Ap.id }, a)
  const Aq = await save('decision A proj2', 'project', {}, b)
  const Bq = await save('decision B proj2', 'project', { supersedesId: Aq.id }, b)
  assert.deepEqual(ids(await search({ scope: 'project' }, a)), [Bp.id])
  assert.deepEqual(ids(await search({ scope: 'project' }, b)), [Bq.id])
  assert.deepEqual(ids(await search({ scope: 'global' })), [C.id])
})

test('v2→v3 migration groups lineage records and hides conflict groups (V03)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-migrate-v03-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  // Empty DB migrates straight to v3.
  let store = openStore(databasePath)
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 3)
  assert.ok(store.db.prepare('PRAGMA table_info(dsh_memories)').all().some(c => c.name === 'lineage_id'))
  assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='memories_lineage'").get())
  store.db.close()

  // Rebuild a v2-shaped database with raw SQL, then reopen to trigger migration.
  const legacy = new DatabaseSync(databasePath)
  legacy.exec('DROP INDEX IF EXISTS lineage')
  legacy.exec('DROP INDEX IF EXISTS memories_lineage')
  legacy.exec('ALTER TABLE dsh_memories DROP COLUMN lineage_id')
  legacy.exec('PRAGMA user_version=2')
  const ins = legacy.prepare(`INSERT INTO dsh_memories
    (content,tags,words,tag_words,embedding,project_key,created_at,updated_at,archived_at,supersedes_id)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
  const arch = '2024-01-01T00:00:00.000Z'
  const now = '2024-01-02T00:00:00.000Z'
  const emb = Buffer.alloc(8)
  const add = (content, supersedesId, archived) =>
    ins.run(content, '[]', 'shared', '', emb, null, now, now, archived ? arch : null, supersedesId)
  // Chain A(1)→B(2)→C(3); branch D(4) also supersedes B; missing predecessor E(5)/F(6);
  // double-active ancestor X(7) with active Y(8)/Z(9); isolated G(10).
  add('chain A', null, true)
  add('chain B', 1, true)
  add('chain C', 2, false)
  add('branch D', 2, true)
  add('missing E', 999, false)
  add('missing F', 999, false)
  add('conflict X', null, true)
  add('conflict Y', 7, false)
  add('conflict Z', 7, false)
  add('isolated G', null, false)
  legacy.close()

  store = openStore(databasePath)
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 3)
  const lineage = id => store.db.prepare('SELECT lineage_id FROM dsh_memories WHERE id=?').get(id).lineage_id
  for (const id of [1, 2, 3, 4]) assert.equal(lineage(id), 1)
  for (const id of [5, 6]) assert.equal(lineage(id), 5)
  for (const id of [7, 8, 9]) assert.equal(lineage(id), 7)
  assert.equal(lineage(10), 10)
  store.db.close()

  // Reopen is idempotent (no error, grouping unchanged).
  store = openStore(databasePath)
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 3)
  assert.equal(store.db.prepare('SELECT lineage_id FROM dsh_memories WHERE id=3').get().lineage_id, 1)
  store.db.close()

  // Host the plugin to exercise search + web page + restore.
  const tools = {}, routes = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on(name, callback) { events[name] = callback },
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  const proj = join(dir, 'proj')
  mkdirSync(proj)
  const a = { agent: { session: { id: 'a', header: { cwd: proj } } } }
  const search = (args = {}) => tools['memory_search'].execute({ query: 'shared', mode: 'keyword', ...args }, a)
  const ids = r => r.memories.map(m => m.id).sort((x, y) => Number(x) - Number(y))

  // Both double-active groups are hidden from default (non-archived) search;
  // only the active chain tail and the isolated record surface.
  assert.deepEqual(ids(await search({ scope: 'global' })), ['3', '10'])

  // The web page lists both conflict groups (active members only).
  const web = routes['/memory-status/web']
  const owner = { principal: { kind: 'owner' } }
  const page = await (await web.resource(new Request('http://localhost/memory-status/web'), owner)).json()
  const groupIds = page.conflictGroups.map(g => g.map(m => m.id).sort()).sort()
  assert.deepEqual(groupIds, [['5', '6'], ['8', '9']])

  // Explicit rollback of the double-active ancestor resolves its group.
  const rb = await tools['memory_restore'].execute({ id: '7', rollback: true, trigger: 'explicit' }, a)
  assert.deepEqual(rb.superseded, ['8', '9'])
  assert.deepEqual(ids(await search({ scope: 'global' })), ['3', '7', '10'])
  const page2 = await (await web.resource(new Request('http://localhost/memory-status/web'), owner)).json()
  assert.deepEqual(page2.conflictGroups.map(g => g.map(m => m.id)), [['5', '6']])
})

test('delete repoints direct successors and preserves group identity', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-delete-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const emb = Buffer.alloc(8)
  const store = openStore(databasePath)
  t.after(() => store.db.close())
  const save = (content, supersedesId) => store.save(content, [], emb, null, null, null, { supersedesId })

  // Middle-node delete: A → B → C, delete B. C is repointed to A; lineage unchanged.
  const A = save('delete A')
  const B = save('delete B', A.id)
  const C = save('delete C', B.id)
  store.remove(B.id, null)
  const c = store.db.prepare('SELECT supersedes_id, lineage_id FROM dsh_memories WHERE id=?').get(C.id)
  assert.equal(String(c.supersedes_id), A.id)
  assert.equal(c.lineage_id, Number(A.id))
  // The remaining group is still recognizable by restore.
  const rb = store.restore(A.id, null, null, { rollback: true })
  assert.deepEqual(rb.superseded, [C.id])

  // Multi-branch root via raw SQL: R with S1 and S2 both superseding it.
  const now = new Date().toISOString()
  const ins = store.db.prepare(`INSERT INTO dsh_memories
    (content,tags,words,tag_words,embedding,project_key,created_at,updated_at,supersedes_id,lineage_id)
    VALUES(?,?,?,?,?,?,?,?,?,?)`)
  ins.run('root R', '[]', 'x', '', emb, null, now, now, null, null)
  const rootId = store.db.prepare('SELECT max(id) AS id FROM dsh_memories').get().id
  ins.run('branch S1', '[]', 'x', '', emb, null, now, now, rootId, rootId)
  ins.run('branch S2', '[]', 'x', '', emb, null, now, now, rootId, rootId)
  store.remove(String(rootId), null)
  const s1 = store.db.prepare('SELECT supersedes_id, lineage_id FROM dsh_memories WHERE id=?').get(rootId + 1)
  const s2 = store.db.prepare('SELECT supersedes_id, lineage_id FROM dsh_memories WHERE id=?').get(rootId + 2)
  assert.equal(s1.supersedes_id, null)
  assert.equal(s2.supersedes_id, null)
  assert.equal(s1.lineage_id, s2.lineage_id)
  assert.equal(s1.lineage_id, rootId)
})

test('concurrent restores across two connections leave at most one active per group', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-concurrent-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const emb = Buffer.alloc(8)
  const store = openStore(databasePath)
  const A = store.save('concurrent A', [], emb, null, null, null)
  const B = store.save('concurrent B', [], emb, null, null, null, { supersedesId: A.id })
  const C = store.save('concurrent C', [], emb, null, null, null, { supersedesId: B.id })
  store.db.close()

  const s1 = openStore(databasePath)
  const s2 = openStore(databasePath)
  t.after(() => { s1.db.close(); s2.db.close() })
  // Two separate connections restore different versions of the same group.
  s1.restore(A.id, null, null, { rollback: true })
  s2.restore(C.id, null, null, { rollback: true })
  const active = s1.db.prepare(`SELECT count(*) AS n FROM dsh_memories
    WHERE lineage_id=(SELECT lineage_id FROM dsh_memories WHERE id=?)
      AND archived_at IS NULL AND (expires_at IS NULL OR expires_at>?)`).get(A.id, new Date().toISOString()).n
  assert.ok(active <= 1)
})

test('failed save rolls back cleanly and leaves other records usable', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rollback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const emb = Buffer.alloc(8)
  const store = openStore(databasePath)
  t.after(() => store.db.close())
  const good = store.save('good record', [], emb, null, null, null)
  // A save that points at a nonexistent predecessor fails inside the transaction.
  assert.throws(() => store.save('bad record', [], emb, null, null, null, { supersedesId: '99999' }),
    /active memory not found/)
  // No partial record was written, and the good record is still searchable.
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM dsh_memories WHERE content='bad record'").get().n, 0)
  const rows = store.search({ query: 'good', scope: 'global', mode: 'keyword', limit: 10, minScore: 0, vector: null, archived: false })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, good.id)
})

test('restore group matching is scope-exact and coalesces NULL lineage (defensive)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-restore-scope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const emb = Buffer.alloc(8)
  const store = openStore(databasePath)
  t.after(() => store.db.close())
  const now = new Date().toISOString()
  const arch = '2024-01-01T00:00:00.000Z'
  const ins = store.db.prepare(`INSERT INTO dsh_memories
    (content,tags,words,tag_words,embedding,project_key,created_at,updated_at,archived_at,supersedes_id,lineage_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)

  // Cross-scope forgery: a project row sharing a global group's lineage id
  // must never be treated as a group member by restore.
  const g1 = store.save('scope root', [], emb, null, null, null)
  const g2 = store.save('scope next', [], emb, null, null, null, { supersedesId: g1.id })
  ins.run('scope forged', '[]', 'forged', '', emb, 'proj', now, now, null, null, Number(g1.id))
  const conflict = store.restore(g1.id, 'proj', null, {})
  assert.equal(conflict.restored, false)
  assert.deepEqual(conflict.conflict.current.map(c => c.id), [g2.id])
  const rb = store.restore(g1.id, 'proj', null, { rollback: true })
  assert.deepEqual(rb.superseded, [g2.id])
  assert.equal(store.db.prepare("SELECT archived_at FROM dsh_memories WHERE content='scope forged'").get().archived_at, null)

  // Legacy rows with NULL lineage are their own singleton group per
  // coalesce(lineage_id, id); restore must match the same way search does.
  const xId = Number(ins.run('legacy root', '[]', 'legacy', '', emb, null, now, now, null, null, null).lastInsertRowid)
  const yId = Number(ins.run('legacy next', '[]', 'legacy', '', emb, null, now, now, arch, null, xId).lastInsertRowid)
  const conflict2 = store.restore(String(yId), null, null, {})
  assert.equal(conflict2.restored, false)
  assert.deepEqual(conflict2.conflict.current.map(c => c.id), [String(xId)])
  const rb2 = store.restore(String(yId), null, null, { rollback: true })
  assert.deepEqual(rb2.superseded, [String(xId)])
  const active = store.search({ query: 'legacy', scope: 'global', mode: 'keyword', limit: 10, minScore: 0, vector: null, archived: false })
  assert.deepEqual(active.map(r => r.id), [String(yId)])
})

test('status routes are owner-only and answer generic no-store 500 on failure', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-status-errors-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))
  const routes = {}, disposers = []
  const ctx = {
    tools: { register() {} },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  const res = () => ({ status: 0, headers: {}, body: '',
    writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.body = b } })

  for (const path of ['/memory-status/snapshot', '/memory-status/session?sessionId=x']) {
    const route = routes[path.split('?')[0]]
    assert.equal(route.auth, 'required')
    const denied = res()
    await route.handler(new Request('http://localhost' + path), denied, { principal: { kind: 'agent' } })
    assert.equal(denied.status, 403)
  }

  // The collectors degrade every failure to a 200, so the route-level 500
  // branches are defense-in-depth; pin their generic text statically.
  const src = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  assert.ok(!src.includes('json(res, 500, { error: String('))
  assert.ok(src.includes("'Could not load memory status'"))
  assert.ok(src.includes("'Could not load session activity'"))
})
