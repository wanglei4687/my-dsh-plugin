// Exercise the real plugin and SQLite store with deterministic embeddings.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { apply, canonicalLanguage, detectLanguage, resolveDirectiveLanguage, normalizeRecord,
  renderPinnedRulesBlock, PINNED_RULES_LIMIT, PINNED_RULES_CODEPOINTS } from './index.js'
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
  legacy.exec('DROP INDEX IF EXISTS memories_key_global')
  legacy.exec('DROP INDEX IF EXISTS memories_key_project')
  for (const col of ['supersedes_id', 'source_message_id', 'source_type', 'lineage_id', 'kind', 'record_key', 'record_value', 'pinned'])
    legacy.exec('ALTER TABLE dsh_memories DROP COLUMN ' + col)
  for (const tbl of ['dsh_memory_occurrences', 'dsh_memory_evidence', 'dsh_memory_intervals', 'dsh_memory_entities'])
    legacy.exec('DROP TABLE IF EXISTS ' + tbl)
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
  aBus.emit('agent/inbox/claimed', { agent: a.agent, message: { id: 'message-a', source: { kind: 'user' } } })
  bBus.emit('agent/inbox/claimed', { agent: b.agent, message: { id: 'message-b', source: { kind: 'user' } } })
  // Nested scope dispatch can also reach ancestors.
  aBus.emit('agent/inbox/claimed', { agent: b.agent, message: { id: 'message-b', source: { kind: 'user' } } })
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

  offline = false
  const rule = await save('Owner rule','global',{record:{kind:'directive',key:'style',value:'brief',pinned:true}})
  offline = true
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
  const detail = page.memories.find(m => m.id === rule.id)
  assert.deepEqual([detail.kind,detail.recordKey,detail.pinned],['directive','style',1])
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

test('memory prompt fragments and tool guidance match enabled write and recall modes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-prompt-modes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  const cases = [
    ['explicit', {}, text => {
      assert.match(text, /memory_save trigger=explicit only for a direct user request/)
      assert.doesNotMatch(text, /Automatic capture is enabled|owner approval/)
      assert.match(text, /memory_search trigger=automatic/)
      assert.match(text, /intent=fact[\s\S]*intent=rules[\s\S]*intent=evidence/)
      assert.match(text, /Pinned rules are bounded scoped data/)
    }],
    ['suggest', { suggestSave: true }, text => {
      assert.match(text, /one new untyped fact with memory_save trigger=automatic for owner approval/)
      assert.match(text, /Never suggest secrets, guesses, typed records or replacements, or retry a decline/)
      assert.doesNotMatch(text, /Automatic capture is enabled/)
    }],
    ['automatic', { autoSave: true }, text => {
      assert.match(text, /Automatic capture is enabled: use memory_save trigger=automatic/)
      assert.match(text, /Use trigger=explicit for direct requests/)
    }],
    ['explicit-recall', { autoRecall: false }, text => {
      assert.match(text, /Search only for a direct user request with memory_search trigger=explicit/)
      assert.doesNotMatch(text, /trigger=automatic|Pinned rules|current Context/)
    }],
    ['adaptive-recall', { adaptiveRecall: true }, text => {
      assert.match(text, /Automatic recall may be bounded by current Context/)
    }],
    ['disabled', { enabled: false }, text => {
      assert.equal(text, 'Conversational memory is disabled. Do not call memory tools.')
    }],
  ]
  for (const [name, settings, verify] of cases) {
    const sections = {}, tools = {}, disposers = []
    const ctx = {
      tools: { register(tool) { tools[tool.name] = tool } },
      systemPrompt: { section(section) { sections[section.name] = section } },
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on() {}, inject(keys, fn) { fn({ webServer: { register() {}, getOrigin() { return '' } } }) },
    }
    apply(ctx, { databasePath: join(dir, name + '.sqlite3'), embedding, ...settings })
    assert.equal(sections.memory.name, 'memory')
    assert.equal(sections.memory.interpolate, false)
    verify(sections.memory.text)
    assert.ok(Buffer.byteLength(sections.memory.text, 'utf8') < 1900)
    if (name === 'explicit') assert.match(tools.memory_save.description, /only on direct user request/)
    if (name === 'automatic') assert.match(tools.memory_save.description, /enabled automatic capture/)
    if (name === 'explicit-recall') {
      assert.match(tools.memory_search.description, /only for a direct user request/)
      assert.match(tools.memory_search.parameters.properties.trigger.description, /explicit for a direct user request/)
    }
    for (const dispose of disposers.reverse()) dispose()
  }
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

  // Empty DB migrates straight to v6.
  let store = openStore(databasePath)
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 6)
  assert.ok(store.db.prepare('PRAGMA table_info(dsh_memories)').all().some(c => c.name === 'lineage_id'))
  assert.ok(store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='memories_lineage'").get())
  store.db.close()

  // Rebuild a v2-shaped database with raw SQL, then reopen to trigger migration.
  const legacy = new DatabaseSync(databasePath)
  legacy.exec('DROP INDEX IF EXISTS lineage')
  legacy.exec('DROP INDEX IF EXISTS memories_lineage')
  legacy.exec('DROP INDEX IF EXISTS memories_key_global')
  legacy.exec('DROP INDEX IF EXISTS memories_key_project')
  legacy.exec('ALTER TABLE dsh_memories DROP COLUMN lineage_id')
  for (const col of ['kind', 'record_key', 'record_value', 'pinned'])
    legacy.exec('ALTER TABLE dsh_memories DROP COLUMN ' + col)
  for (const tbl of ['dsh_memory_occurrences', 'dsh_memory_evidence', 'dsh_memory_intervals', 'dsh_memory_entities'])
    legacy.exec('DROP TABLE IF EXISTS ' + tbl)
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
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 6)
  const lineage = id => store.db.prepare('SELECT lineage_id FROM dsh_memories WHERE id=?').get(id).lineage_id
  for (const id of [1, 2, 3, 4]) assert.equal(lineage(id), 1)
  for (const id of [5, 6]) assert.equal(lineage(id), 5)
  for (const id of [7, 8, 9]) assert.equal(lineage(id), 7)
  assert.equal(lineage(10), 10)
  store.db.close()

  // Reopen is idempotent (no error, grouping unchanged).
  store = openStore(databasePath)
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 6)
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
  assert.equal(page.conflictGroups[0][0].reason,'lineage')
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

// P1 regression: the health check must treat the current schema (v6) as
// readable. It previously compared `schemaVersion !== 3`, so any v4/v5/v6
// database reported `schema_mismatch` forever. ensureReady migrates any v3/v4/v5
// file to v6 at boot, so the snapshot collector always observes v6 here; the
// `< 3 || > 6` range (not `!== 3`) is what makes v3/v4/v5/v6 all readable.
test('snapshot summary is readable for the current v6 schema', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-snapver-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))
  const tools = {}, routes = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on() {},
    inject(keys, fn) { fn({ webServer: { register(r) { routes[r.path] = r }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  // Bind the model (creates the model metadata row) so the summary can be 'readable'.
  const p = join(dir, 'repo'); mkdirSync(p)
  await tools['memory_save'].execute(
    { content: 'schema readable', scope: 'project', trigger: 'explicit' },
    { agent: { session: { id: 's', header: { cwd: p } } } })
  const db=new DatabaseSync(databasePath)
  const add=(content,archived,expiry,project)=>db.prepare(`INSERT INTO dsh_memories
    (content,tags,words,tag_words,embedding,kind,record_key,record_value,archived_at,expires_at,project_key)
    VALUES (?,'[]','','',?,'fact','build.tool',?,?,?,?)`).run(content,Buffer.alloc(8),content,archived,expiry,project)
  const past='2020-01-01T00:00:00.000Z'
  add('old',null,past,null)
  add('archived',past,past,null)
  add('first',null,null,null)
  add('second',null,null,null)
  add('other project',null,null,'elsewhere')
  db.close()
  const res = { status: 0, headers: {}, body: '',
    writeHead(s, h) { this.status = s; this.headers = h }, end(b) { this.body = b } }
  await routes['/memory-status/snapshot'].handler(
    new Request('http://localhost/memory-status/snapshot'), res, { principal: { kind: 'owner' } })
  assert.equal(res.status, 200)
  const snap=JSON.parse(res.body)
  assert.equal(snap.summary,'readable')
  assert.equal(snap.inventory.archivedOnly,1)
  assert.equal(snap.inventory.expired,1)
  assert.equal(snap.inventory.archived,2)
  assert.equal(snap.inventory.active,4)
  assert.equal(snap.conflictGroups[0][0].reason,'key')
  assert.equal(snap.conflictGroups[0][0].recordKey,'build.tool')
  assert.deepEqual(snap.conflictGroups.map(group=>group.map(m=>m.content)),[['first','second']])
})

test('M1: deleted marker never appears in fresh activity, web or dashboard from either session', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m1-delete-'))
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
  let h = host()
  t.after(() => h.close())
  function session(name) {
    const path = join(dir, name)
    mkdirSync(path)
    return { agent: { session: { id: name, header: { cwd: path } } } }
  }
  const a = session('a'), b = session('b')
  const call = (tool, args, ctx = a) => h.tools['memory_' + tool].execute(args, ctx)
  const owner = { principal: { kind: 'owner' } }
  async function readSession(sessionId) {
    const route = h.routes['/memory-status/session']
    const res = { statusCode: 0, headers: {}, writeHead(s, hd) { this.statusCode = s; Object.assign(this.headers, hd) }, end(body) { this.body = body } }
    await route.handler(new Request('http://localhost/memory-status/session?sessionId=' + sessionId), res, owner)
    return JSON.parse(res.body)
  }

  const MARKER = 'stale marker ' + Math.random().toString(36).slice(2, 8)
  const saved = await call('save', { content: MARKER, scope: 'global', trigger: 'explicit' }, a)
  // Populate activity caches in both sessions.
  await call('search', { query: 'marker', mode: 'keyword' }, a)
  await call('search', { query: 'marker', mode: 'keyword' }, b)
  await call('delete', { id: saved.id, trigger: 'explicit' }, a)

  for (const sessionId of ['a', 'b']) {
    const body = await readSession(sessionId)
    assert.equal(JSON.stringify(body).includes(MARKER), false, `session ${sessionId} leaked deleted marker`)
    const hit = body.lastSearch.topHits.find(th => th.id === saved.id)
    assert.ok(hit, `expected a topHit ref for the deleted marker in session ${sessionId}`)
    assert.equal(hit.status, 'removed')
    assert.ok(!('preview' in hit))
  }
  const web = await h.routes['/memory-status/web'].resource(new Request('http://localhost/memory-status/web'), owner)
  const webBody = await web.json()
  assert.equal(JSON.stringify(webBody).includes(MARKER), false, 'web leaked deleted marker')
  const dashRes = await h.routes['/memory-status/dashboard'].resource(new Request('http://localhost/memory-status/dashboard'), owner)
  const html = await dashRes.text()
  assert.equal(html.includes(MARKER), false, 'dashboard leaked deleted marker')

  // Restart keeps the deletion (DB is source of truth; caches are process-local).
  h.close()
  h = host()
  const web2 = await h.routes['/memory-status/web'].resource(new Request('http://localhost/memory-status/web'), owner)
  assert.equal(JSON.stringify(await web2.json()).includes(MARKER), false, 'web leaked deleted marker after restart')
})

test('M1: activity resolves previews from current rows across edit/archive/expiry/failed delete', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m1-resolve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, routes = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  const proj = join(dir, 'proj')
  mkdirSync(proj)
  const a = { agent: { session: { id: 'a', header: { cwd: proj } } } }
  const call = (tool, args, ctx = a) => tools['memory_' + tool].execute(args, ctx)
  const owner = { principal: { kind: 'owner' } }
  async function readSession() {
    const res = { statusCode: 0, headers: {}, writeHead(s, hd) { this.statusCode = s; Object.assign(this.headers, hd) }, end(body) { this.body = body } }
    await routes['/memory-status/session'].handler(new Request('http://localhost/memory-status/session?sessionId=a'), res, owner)
    return JSON.parse(res.body)
  }
  const hitFor = (body, id) => body.lastSearch.topHits.find(th => th.id === id)

  const OLD = 'old marker phrase', NEW = 'renamed marker phrase'
  const saved = await call('save', { content: OLD, scope: 'global', trigger: 'explicit' }, a)
  await call('search', { query: 'marker', mode: 'keyword' }, a)
  // Edit: preview must reflect the current row content, not the cached text.
  await call('update', { id: saved.id, content: NEW, trigger: 'explicit' }, a)
  let body = await readSession()
  assert.equal(hitFor(body, saved.id).preview, NEW)
  assert.equal(JSON.stringify(body).includes(OLD), false, 'edit leaked old content')

  // Archive: ineligible row gets a status, no preview.
  await call('archive', { id: saved.id, trigger: 'explicit' }, a)
  body = await readSession()
  assert.equal(hitFor(body, saved.id).status, 'archived')
  assert.ok(!('preview' in hitFor(body, saved.id)))

  // Restore, then expire in the past: status becomes expired.
  await call('restore', { id: saved.id, trigger: 'explicit' }, a)
  const db = new DatabaseSync(databasePath)
  db.prepare("UPDATE dsh_memories SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(saved.id)
  db.close()
  body = await readSession()
  assert.equal(hitFor(body, saved.id).status, 'expired')
})

test('M1: failed deletion leaves the record visible in activity', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m1-faildelete-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, routes = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  function session(name) {
    const path = join(dir, name)
    mkdirSync(path)
    return { agent: { session: { id: name, header: { cwd: path } } } }
  }
  const a = session('a'), b = session('b')
  const call = (tool, args, ctx = a) => tools['memory_' + tool].execute(args, ctx)
  const owner = { principal: { kind: 'owner' } }
  async function readSession(sessionId) {
    const res = { statusCode: 0, headers: {}, writeHead(s, hd) { this.statusCode = s; Object.assign(this.headers, hd) }, end(body) { this.body = body } }
    await routes['/memory-status/session'].handler(new Request('http://localhost/memory-status/session?sessionId=' + sessionId), res, owner)
    return JSON.parse(res.body)
  }

  const content = 'surviving marker phrase'
  const saved = await call('save', { content, scope: 'project', trigger: 'explicit' }, a)
  await call('search', { query: 'marker', mode: 'keyword' }, a)
  // A different project cannot delete it: the write fails and the row stays visible.
  await assert.rejects(call('delete', { id: saved.id, trigger: 'explicit' }, b), /not found/)
  const body = await readSession('a')
  const hit = body.lastSearch.topHits.find(th => th.id === saved.id)
  assert.equal(hit.preview, content)
})

test('M2: preflight avoids provider calls for duplicate/replay/archived/invalid predecessor', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m2-preflight-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ data: [{ embedding: [1, 1] }] }) })

  const tools = {}, routes = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  const a = { agent: { session: { id: 'a', header: { cwd: join(dir, 'a') } } } }
  const call = (tool, args, ctx = a) => tools['memory_' + tool].execute(args, ctx)

  const first = await call('save', { content: 'M2 duplicate', scope: 'global', trigger: 'explicit' })
  assert.equal(calls, 1)
  const replay = await call('save', { content: 'M2 duplicate', scope: 'global', trigger: 'explicit' })
  assert.equal(replay.action, 'reused')
  assert.equal(replay.id, first.id)
  assert.equal(calls, 1, 'exact replay must not re-embed')
  await assert.rejects(call('save', { content: 'M2 duplicate', scope: 'global', trigger: 'explicit', supersedesId: '999999' }), /same content/)
  assert.equal(calls, 1, 'conflicting predecessor must not embed')
  const arch = await call('save', { content: 'M2 archived', scope: 'global', trigger: 'explicit' })
  assert.equal(calls, 2)
  await call('archive', { id: arch.id, trigger: 'explicit' })
  await assert.rejects(call('save', { content: 'M2 archived', scope: 'global', trigger: 'explicit' }), /archived/)
  assert.equal(calls, 2, 'archived exact match must not embed')
  await assert.rejects(call('save', { content: 'M2 invalid pred', scope: 'global', trigger: 'explicit', supersedesId: '999999' }), /not found/)
  assert.equal(calls, 2, 'invalid predecessor must not embed')
})

test('M2: parallel first writes converge on one ID and one FTS entry', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m2-parallel-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const storeA = openStore(databasePath)
  const storeB = openStore(databasePath)
  t.after(() => { storeA.db.close(); storeB.db.close() })
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const now = new Date().toISOString()
  // Both connections inspect before either writes: both decide insert.
  assert.equal(storeA.preflight('M2 converge', null, null, now).decision, 'insert')
  assert.equal(storeB.preflight('M2 converge', null, null, now).decision, 'insert')
  const ra = storeA.save('M2 converge', [], emb, null, null, null)
  const rb = storeB.save('M2 converge', [], emb, null, null, null)
  assert.equal(ra.id, rb.id)
  assert.deepEqual(new Set([ra.action, rb.action]), new Set(['created', 'reused']))
  assert.equal(storeA.db.prepare('SELECT count(*) AS n FROM dsh_memories WHERE content=?').get('M2 converge').n, 1)
  assert.equal(storeA.db.prepare('SELECT count(*) AS n FROM memory_fts WHERE rowid=?').get(ra.id).n, 1)
})

test('M2: injected insert failure after retirement rolls back the archive and keeps FTS', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m2-rollback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const store = openStore(databasePath)
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const A = store.save('M2 rollback A', [], emb, null, null, null)
  const B = store.save('M2 rollback B', [], emb, null, null, null, { supersedesId: A.id })
  assert.equal(store.db.prepare('SELECT archived_at IS NOT NULL AS a FROM dsh_memories WHERE id=?').get(A.id).a, 1)
  store.db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON dsh_memories BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END")
  assert.throws(() => store.save('M2 rollback C', [], emb, null, null, null, { supersedesId: B.id }), /injected/)
  // B must remain active (the retirement was rolled back) and searchable.
  assert.equal(store.db.prepare('SELECT archived_at IS NULL AS a FROM dsh_memories WHERE id=?').get(B.id).a, 1)
  const rows = store.search({ query: 'rollback', scope: 'global', mode: 'keyword', limit: 10, minScore: 0, vector: null, archived: false })
  assert.deepEqual(rows.map(r => r.id).sort(), [B.id])
})

test('M3: directive language canonicalization, detection and precedence', () => {
  assert.equal(canonicalLanguage('English'), 'en')
  assert.equal(canonicalLanguage(' 英文 '), 'en')
  assert.equal(canonicalLanguage('中文'), 'zh')
  assert.equal(canonicalLanguage('ZH-CN'), 'zh')
  assert.equal(canonicalLanguage('klingon'), null)
  assert.equal(canonicalLanguage(null), null)
  assert.equal(detectLanguage('Write a README in English.'), 'en')
  assert.equal(detectLanguage('请写一份中文说明文档。'), 'zh')
  assert.equal(detectLanguage(''), 'en')
  // Precedence: explicit host message > same-scope pinned rule > request detection > default.
  assert.equal(resolveDirectiveLanguage({}), 'en')
  assert.equal(resolveDirectiveLanguage({ explicit: 'English' }), 'en')
  assert.equal(resolveDirectiveLanguage({ explicit: 'English', pinned: '中文' }), 'en')
  assert.equal(resolveDirectiveLanguage({ explicit: 'klingon', pinned: '中文', request: 'en' }), 'zh')
  assert.equal(resolveDirectiveLanguage({ pinned: 'zh', request: 'en' }), 'zh')
  assert.equal(resolveDirectiveLanguage({ request: 'zh', fallback: 'en' }), 'zh')
  assert.equal(resolveDirectiveLanguage({ explicit: 'klingon', fallback: '中文' }), 'zh')
})

test('M3: normalizeRecord validates the typed record allowlist (v4→v5)', () => {
  const base = { entities: null, occurrence: null, sources: null, effective: null }
  assert.deepEqual(normalizeRecord({ kind: 'directive', key: 'docs.language', value: 'English' }),
    { kind: 'directive', key: 'docs.language', value: 'en', pinned: false, pinnedSpecified: false, ...base })
  assert.deepEqual(normalizeRecord({ kind: 'directive', key: '  Style  ', value: ' concise ', pinned: true }),
    { kind: 'directive', key: 'Style', value: 'concise', pinned: true, pinnedSpecified: true, ...base })
  assert.equal(normalizeRecord(null), null)
  assert.equal(normalizeRecord(undefined), null)
  assert.throws(() => normalizeRecord({ kind: 'directive', key: 'k', value: 'v', extra: 1 }), /unsupported field/)
  // v5: kinds beyond directive are now valid; fact requires key+value together.
  assert.equal(normalizeRecord({ kind: 'fact', key: 'k', value: 'v' }).kind, 'fact')
  assert.throws(() => normalizeRecord({ kind: 'fact', key: 'k' }), /together/)
  assert.throws(() => normalizeRecord({ kind: 'fact', value: 'v' }), /together/)
  assert.throws(() => normalizeRecord({ kind: 'experience', key: 'k' }), /do not support key\/value/)
  assert.throws(() => normalizeRecord({ kind: 'summary', entities: ['a'] }), /requires sources/)
  assert.throws(() => normalizeRecord({ kind: 'directive', key: '', value: 'v' }), /non-empty/)
  assert.throws(() => normalizeRecord({ kind: 'directive', key: 'k', value: '' }), /non-empty/)
  assert.throws(() => normalizeRecord({ kind: 'directive', key: 'k', value: 'v', pinned: 'yes' }), /boolean/)
  // v5 field validation.
  assert.throws(() => normalizeRecord({ kind: 'fact', entities: ['service:Ollama', 'service:ollama'], occurrence: { messageId: 'm1' } }), /sessionId/)
  assert.deepEqual(normalizeRecord({ kind: 'fact', entities: ['service:Ollama'] }), { kind: 'fact', key: null, value: null, pinned: false, pinnedSpecified: false, entities: ['service:ollama'], occurrence: null, sources: null, effective: null })
  assert.throws(() => normalizeRecord({ kind: 'summary', sources: [{ id: '1', relation: 'contradicts' }] }), /supports/)
  assert.throws(() => normalizeRecord({ kind: 'fact', effective: { from: '2025-01-01', to: '2025-01-01' } }), /from < to/)
})

test('M3: v4 keyed directives — typed save, reuse, scope precedence, pin and provenance', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m3-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ data: [{ embedding: [1, 1] }] }) })

  const tools = {}, routes = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on(name, cb) { events[name] = cb },
    inject(keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
  }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const mkSession = id => { const p = join(dir, id); mkdirSync(p); return { agent: { session: { id, header: { cwd: p } } } } }
  const a = mkSession('a'), b = mkSession('b')
  function attach(agent) {
    const bus = new EventEmitter()
    agent.ctx = { on(name, fn) { bus.on(name, fn); return () => bus.off(name, fn) } }
    events['agent/created']({ agent })
    return bus
  }
  const aBus = attach(a.agent), bBus = attach(b.agent)
  const call = (tool, args, c = a) => tools['memory_' + tool].execute(args, c)

  // Global pinned en directive, attributed to a current user message.
  aBus.emit('agent/inbox/claimed', { agent: a.agent, message: { id: 'message-a1', source: { kind: 'user' } } })
  const en = await call('save', { content: 'Write docs in English', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: 'English', pinned: true } })
  assert.equal(en.status, 'stored')
  assert.equal(en.action, 'created')
  assert.equal(calls, 1)

  // Equivalent bilingual wording reuses the same ID (canonical docs.language).
  const enReplay = await call('save', { content: 'Docs in 英文', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: '英文', pinned: true } })
  assert.equal(enReplay.status, 'stored')
  assert.equal(enReplay.action, 'reused')
  assert.equal(enReplay.id, en.id)
  assert.equal(calls, 1, 'reused directive must not re-embed')

  // rules intent returns typed metadata plus top-level legacy fields and versioned source.
  const rulesA = await call('search', { intent: 'rules', key: 'docs.language', scope: 'global' })
  assert.equal(rulesA.intent, 'rules')
  assert.equal(rulesA.count, 1)
  const rule = rulesA.rules[0]
  assert.equal(rule.kind, 'directive')
  assert.equal(rule.recordKey, 'docs.language')
  assert.equal(rule.recordValue, 'en')
  assert.equal(rule.pinned, true)
  assert.equal(rule.sourceMessageId, 'message-a1')
  for (const k of ['id', 'content', 'scope', 'tags', 'createdAt', 'updatedAt']) assert.ok(k in rule, 'missing legacy field ' + k)

  // An unpinned project override shadows the pinned global rule for the same key.
  const proj = await call('save', { content: '用中文写文档', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: '中文' } })
  assert.equal(proj.status, 'stored')
  const projRules = await call('search', { intent: 'rules', key: 'docs.language', scope: 'project' })
  assert.equal(projRules.rules.length, 1)
  assert.equal(projRules.rules[0].recordValue, 'zh')
  assert.equal(projRules.rules[0].pinned, false)
  // The global rule stays available for a different repository.
  const bRules = await call('search', { intent: 'rules', key: 'docs.language', scope: 'project' }, b)
  assert.equal(bRules.rules.length, 1)
  assert.equal(bRules.rules[0].recordValue, 'en')
  assert.equal(bRules.rules[0].pinned, true)

  // Pin/unpin require an explicit (non-automatic) request and a current user message.
  await assert.rejects(call('update', { id: proj.id, pinned: true, trigger: 'automatic' }), /disabled/)
  await assert.rejects(call('update', { id: proj.id, pinned: true, trigger: 'explicit' }, b), /current user message/)
  // Pinning a directive at save time also requires user provenance.
  await assert.rejects(call('save', { content: 'Another pinned rule', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: '中文', pinned: true } }, b), /current user message/)
  const pinned = await call('update', { id: proj.id, pinned: true, trigger: 'explicit' })
  assert.equal(pinned.pinned, true)
  const projRules2 = await call('search', { intent: 'rules', key: 'docs.language', scope: 'project' })
  assert.equal(projRules2.rules[0].pinned, true)

  // Confirmed replacement under the same key retires the predecessor (same-key CRUD).
  const repl = await call('save', { content: 'Write docs in Chinese instead', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: '中文' }, supersedesId: proj.id })
  assert.equal(repl.status, 'stored')
  assert.equal(repl.action, 'superseded')
  const projRules3 = await call('search', { intent: 'rules', key: 'docs.language', scope: 'project' })
  assert.equal(projRules3.rules.length, 1)
  assert.equal(projRules3.rules[0].id, repl.id)

  // A conflicting value under the same key without a predecessor is reported, not merged.
  const conflict = await call('save', { content: 'Actually use English here', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: 'English' } })
  assert.equal(conflict.status, 'conflict')
  assert.ok(conflict.candidates.length >= 1)
})

// P2 regression: only `source.kind === 'user'` establishes pin/save provenance.
// Non-user messages never establish it, and later non-user messages never erase
// the most recent preceding user source.
test('M3: pin provenance accepts only user messages and is not erased by later non-user messages', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-pin-source-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject() {},
  }
  apply(ctx, { databasePath, embedding, autoSave:true })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const p = join(dir, 'repo'); mkdirSync(p)
  const agent = { session: { id: 's', header: { cwd: p } } }
  const bus = new EventEmitter()
  agent.ctx = { on(name, fn) { bus.on(name, fn); return () => bus.off(name, fn) } }
  events['agent/created']({ agent })
  const call = (tool, args) => tools['memory_' + tool].execute(args, { agent })
  const claim = (id, kind) => bus.emit('agent/inbox/claimed', { agent, message: { id, source: { kind } } })
  const pinnedSave = () => call('save', { content: 'pinned', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: 'English', pinned: true } })

  // A plugin/system/assistant message does NOT establish provenance.
  claim('plugin-1', 'plugin')
  await assert.rejects(pinnedSave(), /current user message/)
  claim('system-1', 'system')
  await assert.rejects(pinnedSave(), /current user message/)
  claim('assistant-1', 'assistant')
  await assert.rejects(pinnedSave(), /current user message/)

  // A genuine user message does establish provenance.
  claim('user-1', 'user')
  const saved = await pinnedSave()
  assert.equal(saved.status, 'stored')

  // A later non-user message must NOT erase that user source: the next pinned
  // save still attributes to 'user-1'.
  claim('system-2', 'system')
  claim('plugin-2', 'plugin')
  const saved2 = await call('save', { content: 'pinned2', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'code.style', value: 'compact', pinned: true } })
  assert.equal(saved2.status, 'stored')
  const rules = await call('search', { intent: 'rules', scope: 'global' })
  const byKey = Object.fromEntries(rules.rules.map(r => [r.recordKey, r.sourceMessageId]))
  assert.equal(byKey['docs.language'], 'user-1')
  assert.equal(byKey['code.style'], 'user-1')
  const replace=(trigger,pin={})=>call('save',{trigger,scope:'global',content:'replacement',supersedesId:saved.id,
    record:{kind:'directive',key:'docs.language',value:'zh',...pin}})
  for(const pin of [{},{pinned:false},{pinned:true}])
    await assert.rejects(replace('automatic',pin),/explicit/)
  await assert.rejects(call('save',{trigger:'automatic',scope:'global',content:'plain',supersedesId:saved.id}),/explicit/)
  for (const tool of ['update','archive','delete'])
    await assert.rejects(call(tool,{trigger:'automatic',id:saved.id,content:'replacement'}),/explicit/)
  bus.emit('agent/turn-stopping',{agent})
  await assert.rejects(replace('explicit'),/current user/)
  claim('user-2','user')
  t.mock.method(globalThis,'fetch',async()=>{
    claim('user-3','user')
    return Response.json({data:[{embedding:[1,1]}]})
  })
  await assert.rejects(replace('explicit'),/current user/)
  assert.equal((await call('search',{intent:'rules',scope:'global',key:'docs.language'})).rules[0].id,saved.id)
  assert.equal((await replace('explicit')).action,'superseded')
})

test('M3: v3→v6 migration preserves legacy rows, IDs and adds typed+evidence schema', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m3-migrate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const store = openStore(databasePath)
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  // Two legacy rows in distinct lineages, then rewind schema to v3.
  const A = store.save('legacy A', [], emb, null, null, null)
  const B = store.save('legacy B', [], emb, null, null, null, { supersedesId: A.id })
  store.db.exec('DROP INDEX IF EXISTS memories_key_global')
  store.db.exec('DROP INDEX IF EXISTS memories_key_project')
  store.db.exec('ALTER TABLE dsh_memories DROP COLUMN kind')
  store.db.exec('ALTER TABLE dsh_memories DROP COLUMN record_key')
  store.db.exec('ALTER TABLE dsh_memories DROP COLUMN record_value')
  store.db.exec('ALTER TABLE dsh_memories DROP COLUMN pinned')
  for (const tbl of ['dsh_memory_occurrences', 'dsh_memory_evidence', 'dsh_memory_intervals', 'dsh_memory_entities'])
    store.db.exec('DROP TABLE IF EXISTS ' + tbl)
  store.db.exec('PRAGMA user_version=3')
  store.db.close()

  const reopened = openStore(databasePath)
  t.after(() => reopened.db.close())
  assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 6)
  const cols = reopened.db.prepare('PRAGMA table_info(dsh_memories)').all().map(c => c.name)
  for (const c of ['kind', 'record_key', 'record_value', 'pinned']) assert.ok(cols.includes(c), 'missing column ' + c)
  const tables = reopened.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name)
  for (const tbl of ['dsh_memory_occurrences', 'dsh_memory_evidence', 'dsh_memory_intervals', 'dsh_memory_entities'])
    assert.ok(tables.includes(tbl), 'missing table ' + tbl)
  // Original IDs and lineage boundaries are untouched; legacy rows stay untyped.
  const rows = reopened.db.prepare('SELECT id, kind, record_key, record_value, pinned, lineage_id FROM dsh_memories ORDER BY id').all()
  assert.deepEqual(rows.map(r => String(r.id)), [A.id, B.id])
  assert.equal(rows[0].kind, null)
  assert.equal(rows[0].record_key, null)
  assert.equal(rows[0].record_value, null)
  assert.equal(rows[0].pinned, 0)
  assert.equal(String(rows[0].lineage_id), A.id)
  assert.equal(String(rows[1].lineage_id), A.id)
  assert.equal(reopened.db.prepare('SELECT count(*) AS n FROM dsh_memories').get().n, 2)
})

test('M4: renderPinnedRulesBlock bounds, ordering and omission count', () => {
  const rule = (id, key, value, scope) => ({ id: String(id), recordKey: key, recordValue: value, scope })
  assert.deepEqual(renderPinnedRulesBlock([]), { text: '', delivered: 0, omitted: 0 })
  const one = renderPinnedRulesBlock([rule(1, 'k', 'v', 'project')])
  assert.equal(one.delivered, 1)
  assert.equal(one.omitted, 0)
  assert.ok(one.text.startsWith('Pinned project rules'))
  assert.ok(one.text.includes('- k = v (#1, project)'))
  // The renderer preserves input order (storage pre-sorts project-first); verify both render.
  const two = renderPinnedRulesBlock([rule(1, 'a', 'v1', 'global'), rule(2, 'b', 'v2', 'project')])
  assert.equal(two.delivered, 2)
  assert.ok(two.text.includes('- a = v1 (#1, global)'), two.text)
  assert.ok(two.text.includes('- b = v2 (#2, project)'), two.text)
  // limit=8 drops the 9th rule and reports the omitted count.
  const nine = Array.from({ length: 9 }, (_, i) => rule(i + 1, 'k' + i, 'v', 'project'))
  const r9 = renderPinnedRulesBlock(nine)
  assert.equal(r9.delivered, 8)
  assert.equal(r9.omitted, 1)
  assert.ok(r9.text.includes('(1 more rule omitted)'), r9.text)
  // A tiny budget drops whole rules at the boundary and returns empty when nothing fits.
  const tight = renderPinnedRulesBlock([rule(1, 'k', 'value-that-pushes-over', 'project')], { budget: 40 })
  assert.equal(tight.delivered, 0)
  assert.equal(tight.text, '')
  // Budget is counted in Unicode code points; a value just over the cap is dropped whole.
  const wide = '文'.repeat(PINNED_RULES_CODEPOINTS)
  const over = renderPinnedRulesBlock([rule(1, 'k', wide, 'project')])
  assert.equal(over.delivered, 0)
  assert.equal(over.omitted, 1)
})

test('M4: storage.pinnedRules returns effective pinned directives project-first', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-pinned-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const now = new Date().toISOString()
  const ins = (project, key, value, pinned) => store.db.prepare(
    `INSERT INTO dsh_memories (content, tags, embedding, words, tag_words, project_key, kind, record_key, record_value, pinned, created_at, updated_at)
     VALUES (?, '[]', ?, '', '', ?, 'directive', ?, ?, ?, ?, ?)`)
    .run('content ' + key, new Uint8Array([1, 1]), project, key, value, pinned ? 1 : 0, now, now)
  // Project P: key 'style' pinned; key 'lang' pinned. Global: key 'style' pinned (shadowed),
  // key 'global-only' pinned. Project P: key 'unpinned' with pinned=0 (excluded).
  ins('P', 'style', 'compact', true)
  ins('P', 'lang', 'zh', true)
  ins(null, 'style', 'verbose', true)
  ins(null, 'global-only', 'en', true)
  ins('P', 'unpinned', 'x', false)
  // Another project's pinned rule must not leak.
  ins('Q', 'other', 'y', true)

  const rows = store.pinnedRules('P')
  const keys = rows.map(r => `${r.scope}:${r.recordKey}`)
  // Project rules first, then global; the global 'style' is shadowed by project 'style'.
  assert.deepEqual(keys, ['project:lang', 'project:style', 'global:global-only'], keys.join(','))
  assert.deepEqual(rows.map(r => r.recordValue), ['zh', 'compact', 'en'])
  assert.ok(rows.every(r => r.pinned === true))
  // Unknown project yields only global pinned rules (no project rows).
  assert.deepEqual(store.pinnedRules('NOPE').map(r => `${r.scope}:${r.recordKey}`), ['global:global-only', 'global:style'])
})

// P1 regression: precedence must resolve over the FULL directive set before the
// pinned filter. A pinned GLOBAL `docs.language=en` shadowed by an unpinned
// PROJECT `docs.language=zh` must OMIT that key entirely — it must never fall
// back to delivering the global pinned en.
test('M4: pinnedRules omits a key when an unpinned project directive shadows a pinned global one', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-pinned-shadow-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const now = new Date().toISOString()
  const ins = (project, key, value, pinned) => store.db.prepare(
    `INSERT INTO dsh_memories (content, tags, embedding, words, tag_words, project_key, kind, record_key, record_value, pinned, created_at, updated_at)
     VALUES (?, '[]', ?, '', '', ?, 'directive', ?, ?, ?, ?, ?)`)
    .run('content ' + key, new Uint8Array([1, 1]), project, key, value, pinned ? 1 : 0, now, now)
  ins(null, 'docs.language', 'English', true) // pinned global
  ins('P', 'docs.language', '中文', false)     // unpinned project override (shadows the global)
  ins(null, 'code.style', 'compact', true)    // unrelated pinned global still delivers
  ins('P', 'repo.mode', 'strict', true)       // unrelated pinned project still delivers

  const rows = store.pinnedRules('P')
  const keys = rows.map(r => `${r.scope}:${r.recordKey}`)
  // docs.language is omitted entirely (its effective rule is the unpinned zh);
  // code.style (global) and repo.mode (project) remain, project-first.
  assert.deepEqual(keys, ['project:repo.mode', 'global:code.style'], keys.join(','))
  assert.ok(!rows.some(r => r.recordKey === 'docs.language'))
  // For a project with no override, the pinned global en DOES deliver.
  assert.deepEqual(store.pinnedRules('Q').map(r => `${r.scope}:${r.recordKey}`),
    ['global:code.style', 'global:docs.language'])
})

test('M4: dynamic pinned project context is session-scoped, bounded and uses assembly preparation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m4ctx-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, contexts = {}, events = {}, disposers = []
  let stats
  const ctx = {
    provide(name, value) { if (name === 'memoryPinStats') stats = value },
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject(keys, fn) { fn({ webServer: { register() {}, getOrigin: () => 'http://localhost' } }) },
  }
  apply(ctx, { databasePath, embedding, enabled: true, autoRecall: true, adaptiveRecall: true })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const handlers = new WeakMap()
  const mkAgent = (id) => {
    const p = join(dir, id); mkdirSync(p)
    const agent = { session: { id, header: { cwd: p } } }
    const reg = {}
    agent.ctx = { on(name, fn) { reg[name] = fn; return () => { delete reg[name] } } }
    events['agent/created']({ agent })
    handlers.set(agent, reg)
    return agent
  }
  const agentA = mkAgent('repoA'), agentB = mkAgent('repoB')
  const regA = handlers.get(agentA), regB = handlers.get(agentB)
  const call = (tool, args, agent) => tools['memory_' + tool].execute(args, { agent })
  const setSource = (agent, reg, id) => reg['agent/inbox/claimed']({ agent, message: { id, source: { kind: 'user' } } })
  const render = (agent) => contexts['memory:pinned-rules'].text({ session: agent.session })

  // Save a global pinned rule (docs.language=en) and per-project pinned rules.
  setSource(agentA, regA, 'msgA')
  await call('save', { content: 'g', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: 'English', pinned: true } }, agentA)
  await call('save', { content: 'compact coding style', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'code.style', value: 'compact', pinned: true } }, agentA)
  setSource(agentB, regB, 'msgB')
  await call('save', { content: 'b', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'code.style', value: 'verbose', pinned: true } }, agentB)

  // Before any assembly, nothing is prepared: the context is omitted.
  assert.equal(render(agentA), '')
  assert.equal(render(agentB), '')

  const assembly={contexts:[{name:'memory:pinned-rules',text:''}]}
  const assemble=events['system-prompt/assemble']
  const first=await assemble(assembly,{agent:agentA,session:agentA.session},async()=>assembly)
  assert.match(first.contexts[0].text,/code.style = compact/)
  assert.equal(render({session:{...agentA.session}}),'')
  const suppressed={contexts:[]}
  await assemble(suppressed,{agent:agentB,session:agentB.session},async()=>suppressed)
  assert.deepEqual(suppressed.contexts,[])
  assert.equal(regA['agent/pre-step'], undefined)

  const textA = render(agentA)
  assert.equal(render(agentA), textA)
  agentA.session.header.version = 2
  assert.equal(render(agentA),'')
  const refreshed={contexts:[{name:'memory:pinned-rules',text:''}]}
  await assemble(refreshed,{agent:agentA,session:agentA.session},async()=>refreshed)
  assert.equal(render(agentA),textA)
  ctx.get = name => name === 'context' ? {inspect:()=>({band:'critical'})} : undefined
  const underPressure = await call('search',{query:'compact',trigger:'automatic',mode:'keyword'},agentA)
  assert.equal(underPressure.truncated,true)
  assert.equal(underPressure.returnedCount,0)
  assert.equal((await call('search',{query:'compact',trigger:'explicit',mode:'keyword'},agentA)).truncated,false)
  assert.equal(render(agentA),textA)
  const search=(trigger='automatic',mode='keyword')=>call('search',{query:'compact',trigger,mode},agentA)
  let allowance=1
  const meter={estimateMessage:m=>m.content[0].text.length}
  ctx.get=name=>name==='tokenMeter'?meter:name==='context'?{
    inspect:()=>({band:'normal'}),recallBudget:session=>session===agentA.session?allowance:null
  }:undefined
  assert.equal((await search()).truncated,true)
  assert.ok((await search('explicit')).returnedCount>0)
  allowance=400
  const fits=await search()
  assert.ok(fits.returnedCount>0)
  assert.equal(fits.estimatedReturnedTokens,tools.memory_search.output.render({},fits)[0].text.length)
  allowance=0
  const calls=globalThis.fetch.mock.callCount()
  assert.equal((await search('automatic','hybrid')).truncated,true)
  assert.equal(globalThis.fetch.mock.callCount(),calls)
  let checks=0
  ctx.get=name=>name==='tokenMeter'?meter:name==='context'?{
    inspect:()=>({band:'normal'}),recallBudget:()=>++checks===1?400:0
  }:undefined
  assert.equal((await search('automatic','hybrid')).truncated,true)
  assert.equal(checks,2)
  ctx.get=name=>name==='tokenMeter'?meter:name==='context'?{
    inspect:()=>({band:allowance===null?'critical':'normal'}),recallBudget:()=>allowance
  }:undefined
  allowance=null
  assert.ok((await search()).returnedCount>0)
  allowance=Promise.resolve(0)
  assert.ok((await search()).returnedCount>0)
  allowance=400
  meter.estimateMessage=()=>{throw Error('unavailable')}
  assert.ok((await search()).returnedCount>0)
  assert.equal(render(agentA),textA)
  delete ctx.get
  assert.deepEqual(stats.inspect(agentA.session), { included: 2, omitted: 0 })
  assert.equal(stats.inspect(agentB.session), null)
  assert.ok(textA.includes('code.style = compact (#'), textA)
  assert.ok(textA.includes('docs.language = en (#'), textA)
  // Project rule precedes global rule.
  assert.ok(textA.indexOf('code.style') < textA.indexOf('docs.language'), textA)

  // Session B has not been prepared yet: omitted, and A's project rule does not leak.
  assert.equal(render(agentB), '')
  const assemblyB={contexts:[{name:'memory:pinned-rules',text:''}]}
  await assemble(assemblyB,{agent:agentB,session:agentB.session},async()=>assemblyB)
  const textB = render(agentB)
  assert.ok(textB.includes('code.style = verbose (#'), textB)
  assert.ok(textB.includes('docs.language = en (#'), textB)
  assert.ok(!textB.includes('compact'), textB) // A's project rule never leaks to B

  // A cwd change invalidates the prepared identity until re-prepared. After
  // re-preparing under the new cwd, only global rules (and any rules pinned in
  // that new project) apply — the old project's rule must NOT resurface.
  const moved = join(dir, 'repoA-moved'); mkdirSync(moved)
  agentA.session.header.cwd = moved
  assert.equal(render(agentA), '')
  const movedAssembly={contexts:[{name:'memory:pinned-rules',text:''}]}
  await assemble(movedAssembly,{agent:agentA,session:agentA.session},async()=>movedAssembly)
  const textMoved = render(agentA)
  assert.ok(textMoved.includes('docs.language = en (#'), textMoved)
  assert.ok(!textMoved.includes('compact'), textMoved) // old repoA rule no longer applies

  // Disposal clears the prepared identity for that session.
  events['agent/disposed']({ agent: agentA })
  assert.equal(render(agentA), '')
  // B is unaffected by A's disposal.
  assert.ok(render(agentB).includes('verbose'), render(agentB))
})

test('M4: pinned-rules context omitted when disabled or automatic recall off', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m4off-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mkHost = (cfg) => {
    const contexts = {}
    const ctx = {
      tools: { register() {} },
      systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
      effect(fn) { const d = fn(); if (d) d() },
      on() {},
      inject() {},
    }
    apply(ctx, { databasePath: join(dir, cfg.name + '.sqlite3'),
      embedding: { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2, baseUrl: 'http://embedding.invalid/v1' },
      ...cfg })
    return contexts['memory:pinned-rules'].text
  }
  const session = { id: 'sess', header: { cwd: join(dir, 'x') } }
  assert.equal(mkHost({ name: 'disabled', enabled: false })({ session }), '')
  assert.equal(mkHost({ name: 'norecall', enabled: true, autoRecall: false })({ session }), '')
})

// assembly model-input projection contract (synthetic capture).
// The host's AgentLoop composes the model-facing runtime-context message as:
//   assembly = systemPrompt.assemble({ ...assembleContextFor(agent, signal) })
//   sections = renderContextSections(assembly)          // named, non-empty text
//   message  = runtimeContext.project(sections)         // <system-reminder>…</system-reminder>
// (verified against @deepseek-ai/dsh-agent-loop/lib/index.js:613–630, 766–772 and
// @deepseek-ai/dsh-system-prompt/lib/index.js:344–375). This test reproduces that
// render+project composition verbatim and asserts the pinned rule lands inside the
// message the model consumes — "delivered at model input", not "applied by Desktop".
test('M4: assembly model-input projection contract (synthetic capture)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m4project-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, contexts = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject() {},
  }
  apply(ctx, { databasePath, embedding, enabled: true, autoRecall: true })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const handlers = new WeakMap()
  const mkAgent = (id) => {
    const p = join(dir, id); mkdirSync(p)
    const agent = { session: { id, header: { cwd: p } } }
    const reg = {}
    agent.ctx = { on(name, fn) { reg[name] = fn; return () => { delete reg[name] } } }
    events['agent/created']({ agent })
    handlers.set(agent, reg)
    return agent
  }
  const agentA = mkAgent('repoA'), agentB = mkAgent('repoB')
  const regA = handlers.get(agentA), regB = handlers.get(agentB)
  const call = (tool, args, agent) => tools['memory_' + tool].execute(args, { agent })
  const setSource = (agent, reg, id) => reg['agent/inbox/claimed']({ agent, message: { id, source: { kind: 'user' } } })

  // Faithful reproduction of the host render+project composition. assemble
  // resolves the registered context's text function against the assemble
  // context (assembleContextFor returns { agent, session, scope }); render
  // keeps non-empty sections; project wraps them in the runtime-context envelope.
  const project = (reg, agent) => {
    const assembleCtx = { agent, session: agent.session, scope: agent, signal: {} }
    const text = reg.text(assembleCtx)
    const sections = text.length > 0 ? [{ name: reg.name, text }] : []
    if (sections.length === 0) return undefined // first snapshot with nothing to show
    const body = sections.map(s => s.text).join('\n\n').replace(/<\/system-reminder\s*>/gi, tag => `<\\${tag.slice(1)}`)
    return `<system-reminder>\nThe following information describes your current session:\n\n${body}\n</system-reminder>`
  }

  const prepare = agent => {
    const assembly = { contexts: [{ name: 'memory:pinned-rules', text: '' }] }
    return events['system-prompt/assemble'](assembly, { agent, session: agent.session }, async () => assembly)
  }

  setSource(agentA, regA, 'msgA')
  await call('save', { content: 'g', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: 'English', pinned: true } }, agentA)
  await call('save', { content: 'a', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'code.style', value: 'compact', pinned: true } }, agentA)
  setSource(agentB, regB, 'msgB')
  await call('save', { content: 'b', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'code.style', value: 'verbose', pinned: true } }, agentB)

  // Target project's pinned rule is inside the model-facing message, wrapped in
  // the host runtime-context envelope.
  await prepare(agentA)
  const msgA = project(contexts['memory:pinned-rules'], agentA)
  assert.ok(msgA.startsWith('<system-reminder>'), msgA)
  assert.ok(msgA.endsWith('</system-reminder>'), msgA)
  assert.ok(msgA.includes('code.style = compact (#'), msgA)
  assert.ok(msgA.includes('docs.language = en (#'), msgA)

  // Concurrent repo's projection carries only its own rule (plus global): no cross-repo leak.
  await prepare(agentB)
  const msgB = project(contexts['memory:pinned-rules'], agentB)
  assert.ok(msgB.includes('code.style = verbose (#'), msgB)
  assert.ok(!msgB.includes('compact'), msgB)
  assert.ok(msgB.includes('docs.language = en (#'), msgB)

  // After removing the last pin, a fresh capture is empty (no runtime-context message).
  const ids = await call('search', { intent: 'rules', scope: 'project' }, agentA)
  for (const rule of ids.rules) {
    setSource(agentA, regA, 'msgA-unpin')
    await call('update', { id: rule.id, scope: 'project', trigger: 'explicit', pinned: false }, agentA)
  }
  assert.equal(project(contexts['memory:pinned-rules'], agentA), undefined)
})

// P1 capture regression: an unpinned project directive shadowing a pinned
// global one must NOT leak the global pinned value into the model-facing
// runtime-context message; the key is omitted entirely.
test('M4: projection omits a key shadowed by an unpinned project override', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m4shadowcap-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  const tools = {}, contexts = {}, events = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject() {},
  }
  apply(ctx, { databasePath, embedding, enabled: true, autoRecall: true })
  t.after(() => { for (const fn of disposers.reverse()) fn() })

  const p = join(dir, 'repoP'); mkdirSync(p)
  const agent = { session: { id: 'P', header: { cwd: p } } }
  const reg = {}
  agent.ctx = { on(name, fn) { reg[name] = fn; return () => { delete reg[name] } } }
  events['agent/created']({ agent })
  const call = (tool, args) => tools['memory_' + tool].execute(args, { agent })
  const setSource = (id) => reg['agent/inbox/claimed']({ agent, message: { id, source: { kind: 'user' } } })

  const project = () => {
    const text = contexts['memory:pinned-rules'].text({ agent, session: agent.session, scope: agent, signal: {} })
    if (text.length === 0) return undefined
    const body = text.replace(/<\/system-reminder\s*>/gi, tag => `<\\${tag.slice(1)}`)
    return `<system-reminder>\nThe following information describes your current session:\n\n${body}\n</system-reminder>`
  }

  setSource('m1')
  await call('save', { content: 'g', scope: 'global', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: 'English', pinned: true } })
  await call('save', { content: 'p', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'docs.language', value: '中文' } }) // unpinned override
  await call('save', { content: 'c', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'code.style', value: 'compact', pinned: true } })

  const assembly = { contexts: [{ name: 'memory:pinned-rules', text: '' }] }
  await events['system-prompt/assemble'](assembly, { agent, session: agent.session }, async () => assembly)
  const msg = project()
  assert.ok(msg, 'expected a non-empty projection')
  assert.ok(msg.includes('code.style = compact (#'), msg)
  assert.ok(!msg.includes('docs.language'), msg) // neither en nor zh for the shadowed key
})

test('M5: typed writes populate v5 side tables and filter by kind/entity', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5typed-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const fact = store.save('ollama service is down', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'fact', key: 'service.status', value: 'down',
      entities: ['service:Ollama'], effective: { from: '2024-01-01T00:00:00.000Z' },
      occurrence: { sessionId: 'sess', toolResultId: 'tr1', occurredAt: '2024-01-01T00:05:00.000Z' } }) })
  assert.equal(fact.status, 'stored')
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_entities').get().n, 1)
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_intervals').get().n, 1)
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_occurrences').get().n, 1)
  assert.equal(store.db.prepare('SELECT source_kind FROM dsh_memory_occurrences').get().source_kind, 'tool_result')
  assert.equal(store.db.prepare('SELECT entity_key FROM dsh_memory_entities').get().entity_key, 'service:ollama')
  // kind filter narrows to the typed kind only.
  const q = { query: 'ollama', scope: 'project', key: 'P', mode: 'keyword', limit: 10 }
  assert.equal(store.search({ ...q, kind: 'fact' }).length, 1)
  assert.equal(store.search({ ...q, kind: 'directive' }).length, 0)
  // entity filter (canonical, already lowercased by normalizeEntities) + exact lookup.
  assert.equal(store.search({ ...q, entity: 'service:ollama' }).length, 1)
  assert.equal(store.entities('service:ollama', 'project', 'P').length, 1)
  assert.equal(store.entities('service:ollama', 'project', 'Q').length, 0)
})

test('M5: evidence one-hop respects scope and invalidates derived on source delete', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5evidence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }, Q = { key: 'Q', path: '/q' }
  const fact = store.save('ollama connection failed', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'fact', key: 'service.status', value: 'down' }) })
  const contra = store.save('ollama recovered later', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'fact', key: 'incident.resolved', value: 'yes' }) })
  const sum = store.save('conclusion: ollama was down', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'hypothesis', sources: [
      { id: fact.id, relation: 'supports' }, { id: contra.id, relation: 'contradicts' }] }) })
  assert.equal(sum.status, 'stored')
  // hypothesis → cited sources (one hop, both directions of relation).
  const ev = store.evidence(sum.id, 'P')
  assert.deepEqual(ev.supporting.map(x => x.id), [fact.id])
  assert.deepEqual(ev.contradicting.map(x => x.id), [contra.id])
  assert.equal(ev.sources.length, 2)
  // fact → citing derived records.
  const back = store.evidence(fact.id, 'P')
  assert.deepEqual(back.supporting.map(x => x.id), [sum.id])
  // cross-project source is rejected at write time, not silently linked.
  const factQ = store.save('q fact', [], emb, Q, null, null, { record: normalizeRecord({ kind: 'fact', key: 'q', value: 'x' }) })
  assert.throws(() => store.save('bad summary', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'summary', sources: [{ id: factQ.id, relation: 'supports' }] }) }),
    /not visible in this scope/)
  // project → global reference is allowed (a global fact is visible to every project).
  const gFact = store.save('global fact', [], emb, null, null, null, { record: normalizeRecord({ kind: 'fact', key: 'global.k', value: 'x' }) })
  const sumG = store.save('summary of global', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'summary', sources: [{ id: gFact.id, relation: 'supports' }] }) })
  assert.equal(sumG.status, 'stored')
  assert.deepEqual(store.evidence(sumG.id, 'P').supporting.map(x => x.id), [gFact.id])
  // hidden or missing id yields the same empty shape, never an error.
  assert.deepEqual(store.evidence('99999', 'P'), { id: '99999', supporting: [], contradicting: [], sources: [] })
  // deleting a source archives the derived hypothesis so its stale text is excluded.
  store.remove(fact.id, 'P')
  assert.ok(store.db.prepare('SELECT archived_at FROM dsh_memories WHERE id=?').get(sum.id).archived_at != null)
  assert.equal(store.search({ query: 'conclusion', scope: 'project', key: 'P', mode: 'keyword', limit: 10 }).length, 0)
})

test('M5: asOf historical search ignores archive but never resurrects expiry; undated excluded', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5asof-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const t1 = '2024-01-01T00:00:00.000Z', t2 = '2024-06-01T00:00:00.000Z'
  const fact = store.save('shared decision dated', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'fact', key: 'k', value: 'v', effective: { from: t1 } }) })
  store.save('shared decision undated', [], emb, P, null, null, { record: normalizeRecord({ kind: 'experience' }) })
  const q = { query: 'shared', scope: 'project', key: 'P', mode: 'keyword', limit: 10 }
  assert.equal(store.search({ ...q }).length, 2)           // current: both visible
  assert.equal(store.search({ ...q, asOf: t2 }).length, 1) // asOf: undated excluded
  assert.equal(store.search({ ...q, asOf: '2023-06-01T00:00:00.000Z' }).length, 0) // before interval start
  // Archive removes current visibility but asOf still answers (archive is not deletion).
  store.archive(fact.id, 'P')
  assert.equal(store.search({ ...q }).length, 1)
  assert.equal(store.search({ ...q, asOf: t2 }).length, 1)
  // An expired row is never resurrected for an earlier asOf.
  store.save('shared decision expired', [], emb, P, null, '2024-01-02T00:00:00.000Z', {
    record: normalizeRecord({ kind: 'fact', key: 'k2', value: 'v', effective: { from: t1 } }) })
  assert.equal(store.search({ ...q, asOf: t2 }).length, 1)
})

test('M5: effective-date correction closes and reopens intervals on the same ID (A→B→A)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5effective-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const t1 = '2024-01-01T00:00:00.000Z', t2 = '2024-06-01T00:00:00.000Z', t3 = '2024-09-01T00:00:00.000Z'
  const fact = store.save('service status', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'fact', key: 'service.status', value: 'down', effective: { from: t1 } }) })
  const r1 = store.updateEffective(fact.id, 'P', { expectedFrom: t1, from: t2 })
  assert.deepEqual(r1, { id: fact.id, effective: { from: t2, to: null } })
  const r2 = store.updateEffective(fact.id, 'P', { expectedFrom: t2, from: t3 })
  assert.equal(r2.id, fact.id) // A→B→A reopens on the same stable ID, no new row
  const rows = store.db.prepare('SELECT from_ts, to_ts FROM dsh_memory_intervals WHERE memory_id=? ORDER BY id').all(fact.id)
  assert.deepEqual(rows.map(r => [r.from_ts, r.to_ts]), [[t1, t2], [t2, t3], [t3, null]])
  // stale expectation conflicts rather than silently overwriting a moved interval.
  const c = store.updateEffective(fact.id, 'P', { expectedFrom: t1, from: '2025-01-01T00:00:00.000Z' })
  assert.equal(c.status, 'conflict')
  assert.equal(c.currentFrom, t3)
})

// P2 regression: restore(rollback:true) must maintain effective intervals in the
// same transaction — close the successor's open interval and reopen the restored
// row's — so a later asOf never resurrects the archived successor.
test('M5: restore rollback closes the successor interval and reopens the restored row', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5rollbackinterval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const t1 = '2024-01-01T00:00:00.000Z', t2 = '2024-06-01T00:00:00.000Z'
  const A = store.save('service status A', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'fact', key: 'service.status', value: 'down', effective: { from: t1 } }) })
  const B = store.save('service status B', [], emb, P, null, null, {
    supersedesId: A.id,
    record: normalizeRecord({ kind: 'fact', key: 'service.status', value: 'recovering', effective: { from: t2 } }) })
  // A→B handoff: A's interval closed at t2, B's open from t2.
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_intervals WHERE memory_id=? AND to_ts IS NULL').get(A.id).n, 0)
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_intervals WHERE memory_id=? AND to_ts IS NULL').get(B.id).n, 1)

  const rb = store.restore(A.id, 'P', null, { rollback: true })
  assert.equal(rb.restored, true)
  assert.deepEqual(rb.superseded, [B.id])

  // B archived and its open interval closed at the rollback instant.
  assert.ok(store.db.prepare('SELECT archived_at FROM dsh_memories WHERE id=?').get(B.id).archived_at != null)
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_intervals WHERE memory_id=? AND to_ts IS NULL').get(B.id).n, 0)
  // A restored with a fresh OPEN interval from the rollback instant.
  assert.equal(store.db.prepare('SELECT archived_at FROM dsh_memories WHERE id=?').get(A.id).archived_at, null)
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_intervals WHERE memory_id=? AND to_ts IS NULL').get(A.id).n, 1)

  // A later asOf returns the restored A and never the archived successor B.
  const far = '2999-12-31T23:59:59.000Z'
  const hist = store.search({ scope: 'project', key: 'P', mode: 'keyword', query: 'service status', limit: 20, asOf: far })
  const histIds = hist.map(r => r.id)
  assert.ok(histIds.includes(A.id), histIds.join(','))
  assert.ok(!histIds.includes(B.id), histIds.join(','))
})

// ---------- MEM-RULE-TIME-01 · effective rule correctness ----------
// rules()/pinnedRules() resolve the archive/TTL-visible full-directive precedence
// first (project over global, pinned within scope, newest ID ties), then test only
// the selected winner's current effective interval. An inapplicable winner
// suppresses the key entirely — never a global/older/lower-precedence fallback.

test('MEM-RULE-TIME-01: rules() suppresses the four known expired-interval directives', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-cases-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const ins = (project, key, value) => store.save('content ' + key, [], emb, project, null, null, {
    record: normalizeRecord({ kind: 'directive', key, value,
      effective: { from: '2023-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' } }) })
  ins({ key: 'alpha', path: '/a' }, 'pottery.firing_day', '每周五晚烧窑')
  ins(null, 'kite.paint_day', '每周六下午补漆')
  ins(null, 'seedlib.sorting_day', 'every Tuesday morning')
  ins({ key: 'beta', path: '/b' }, 'bikebrake.parts_order', 'every first Monday')
  assert.deepEqual(store.rules({ scope: 'project', projectKey: 'alpha' }).map(r => r.recordKey), [])
  assert.deepEqual(store.rules({ scope: 'global' }).map(r => r.recordKey), [])
  assert.deepEqual(store.rules({ scope: 'project', projectKey: 'beta' }).map(r => r.recordKey), [])
  // keyed read is empty for each expired key (adapter never emits a value).
  assert.equal(store.rules({ key: 'pottery.firing_day', scope: 'project', projectKey: 'alpha' }).length, 0)
  assert.equal(store.rules({ key: 'kite.paint_day', scope: 'global' }).length, 0)
  assert.equal(store.rules({ key: 'seedlib.sorting_day', scope: 'global' }).length, 0)
  assert.equal(store.rules({ key: 'bikebrake.parts_order', scope: 'project', projectKey: 'beta' }).length, 0)
})

test('MEM-RULE-TIME-01: future-only, closed, open and undated interval applicability', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-interval-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const ins = (key, value, effective) => store.save('content ' + key, [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key, value, ...(effective !== undefined ? { effective } : {}) }) })
  const future = new Date(Date.now() + 86400000).toISOString()   // +1 day, open
  const past = new Date(Date.now() - 86400000).toISOString()     // -1 day
  const past2 = new Date(Date.now() - 3600000).toISOString()     // -1 hour
  ins('closed.past', 'x', { from: past, to: past2 })            // closed in past → inapplicable
  ins('open.past', 'x', { from: past })                         // open from past → applicable
  ins('undated', 'x')                                           // no intervals → applicable
  // A future-only interval is rejected by the guarded write path (from-in-future),
  // so insert it directly to exercise the READ path's inapplicability.
  const now = new Date().toISOString()
  const fid = store.db.prepare(
    `INSERT INTO dsh_memories (content, tags, embedding, words, tag_words, project_key, kind, record_key, record_value, pinned, created_at, updated_at)
     VALUES (?, '[]', ?, '', '', 'P', 'directive', ?, ?, 0, ?, ?) RETURNING id`)
    .get('content future.only', new Uint8Array([1, 1]), 'future.only', 'x', now, now).id
  store.db.prepare('INSERT INTO dsh_memory_intervals(memory_id, from_ts, to_ts) VALUES(?,?,NULL)').run(fid, future)
  const keys = store.rules({ scope: 'project', projectKey: 'P' }).map(r => r.recordKey).sort()
  assert.deepEqual(keys, ['open.past', 'undated'])
})

test('MEM-RULE-TIME-01: exact half-open from/to boundaries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-boundary-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const now = new Date().toISOString()
  const past = '2000-01-01T00:00:00.000Z'
  const ins = (key, effective) => store.save('content ' + key, [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key, value: 'x', effective }) })
  ins('from.now', { from: now })      // from == now is inclusive → applicable
  ins('to.now', { from: past, to: now }) // to == now is exclusive → inapplicable
  const keys = store.rules({ scope: 'project', projectKey: 'P' }).map(r => r.recordKey)
  assert.ok(keys.includes('from.now'), keys.join(','))
  assert.ok(!keys.includes('to.now'), keys.join(','))
})

test('MEM-RULE-TIME-01: multiple intervals and updateEffective applicability', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-multi-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const t1 = '2024-01-01T00:00:00.000Z', t2 = '2024-06-01T00:00:00.000Z', t3 = '2024-09-01T00:00:00.000Z'
  // A→B→A: [t1,t2),[t2,t3),[t3,null) — the open [t3,null) covers now → applicable.
  const open = store.save('multi open', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key: 'multi.open', value: 'x', effective: { from: t1 } }) })
  store.updateEffective(open.id, 'P', { expectedFrom: t1, from: t2 })
  store.updateEffective(open.id, 'P', { expectedFrom: t2, from: t3 })
  assert.ok(store.rules({ scope: 'project', projectKey: 'P' }).some(r => r.recordKey === 'multi.open'))
  // all-closed: [t1,t2),[t2,t3) — none covers now → suppressed.
  const closed = store.save('multi closed', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key: 'multi.closed', value: 'x', effective: { from: t1 } }) })
  store.updateEffective(closed.id, 'P', { expectedFrom: t1, from: t2, to: t3 })
  assert.ok(!store.rules({ scope: 'project', projectKey: 'P' }).some(r => r.recordKey === 'multi.closed'))
})

test('MEM-RULE-TIME-01: archived and TTL expiry stay distinct from effective applicability', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-visibility-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const past = '2000-01-01T00:00:00.000Z'
  const openEff = { from: past } // effective-open (currently applicable)
  const archived = store.save('archived open', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key: 'archived.open', value: 'x', effective: openEff }) })
  store.archive(archived.id, 'P')
  store.save('ttl expired', [], emb, P, null, '2001-01-01T00:00:00.000Z', {
    record: normalizeRecord({ kind: 'directive', key: 'ttl.expired', value: 'x', effective: openEff }) })
  const keys = store.rules({ scope: 'project', projectKey: 'P' }).map(r => r.recordKey)
  assert.ok(!keys.includes('archived.open'), keys.join(','))
  assert.ok(!keys.includes('ttl.expired'), keys.join(','))
})

test('MEM-RULE-TIME-01: expired project rule suppresses a current global rule (no fallback)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-scope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  // current (undated) global rule, then an expired project rule for the SAME key.
  store.save('global current', [], emb, null, null, null, {
    record: normalizeRecord({ kind: 'directive', key: 'shared.key', value: 'global-current' }) })
  store.save('project expired', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key: 'shared.key', value: 'project-expired',
      effective: { from: '2000-01-01T00:00:00.000Z', to: '2001-01-01T00:00:00.000Z' } }) })
  // The expired project winner suppresses the key; the current global must NOT leak.
  assert.deepEqual(store.rules({ scope: 'project', projectKey: 'P' }).map(r => r.recordKey), [])
  // A project with no candidate still receives the current global rule.
  assert.deepEqual(store.rules({ scope: 'project', projectKey: 'Q' }).map(r => [r.recordKey, r.recordValue]),
    [['shared.key', 'global-current']])
  // Global scope is unaffected.
  assert.deepEqual(store.rules({ scope: 'global' }).map(r => r.recordValue), ['global-current'])
})

test('MEM-RULE-TIME-01: inapplicable winner suppresses lower-precedence rows (pin and newest)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-precedence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const now = new Date().toISOString()
  const past = '2000-01-01T00:00:00.000Z', past2 = '2001-01-01T00:00:00.000Z'
  const insRow = (key, value, pinned, from, to) => {
    const id = store.db.prepare(
      `INSERT INTO dsh_memories (content, tags, embedding, words, tag_words, project_key, kind, record_key, record_value, pinned, created_at, updated_at)
       VALUES (?, '[]', ?, '', '', 'P', 'directive', ?, ?, ?, ?, ?) RETURNING id`)
      .get('content ' + key + ' ' + value, new Uint8Array([1, 1]), key, value, pinned ? 1 : 0, now, now).id
    if (from != null) store.db.prepare('INSERT INTO dsh_memory_intervals(memory_id, from_ts, to_ts) VALUES(?,?,?)').run(id, from, to ?? null)
  }
  // pin precedence: unpinned applicable (older) vs pinned inapplicable (newer) → pinned wins, then suppressed.
  insRow('pin.key', 'current-unpinned', false, past, null)
  insRow('pin.key', 'expired-pinned', true, past, past2)
  // newest-id tie: applicable older vs inapplicable newer (both unpinned) → newer wins, then suppressed.
  insRow('newest.key', 'older-applicable', false, past, null)
  insRow('newest.key', 'newer-inapplicable', false, past, past2)
  assert.deepEqual(store.rules({ scope: 'project', projectKey: 'P' }).map(r => r.recordKey), [])
})

test('MEM-RULE-TIME-01: supersession and restore/rollback keep applicability fail-closed', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-supersede-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const t1 = '2024-01-01T00:00:00.000Z', t2 = '2024-06-01T00:00:00.000Z', t3 = '2024-09-01T00:00:00.000Z'
  // A open; B supersedes with a closed (expired) interval → key suppressed, no fallback to archived A.
  const A = store.save('A open', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'directive', key: 'super.key', value: 'A', effective: { from: t1 } }) })
  store.save('B expired', [], emb, P, null, null, {
    supersedesId: A.id,
    record: normalizeRecord({ kind: 'directive', key: 'super.key', value: 'B', effective: { from: t2, to: t3 } }) })
  assert.ok(!store.rules({ scope: 'project', projectKey: 'P' }).some(r => r.recordKey === 'super.key'))
  // restore rollback reopens A from now → applicable again.
  store.restore(A.id, 'P', null, { rollback: true })
  assert.ok(store.rules({ scope: 'project', projectKey: 'P' }).some(r => r.recordKey === 'super.key'))
})

test('MEM-RULE-TIME-01: pinnedRules() suppresses expired-interval pinned directives', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-pinned-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const ins = (project, key, value, effective) => store.save('content ' + key, [], emb, project, null, null, {
    record: normalizeRecord({ kind: 'directive', key, value, pinned: true,
      ...(effective !== undefined ? { effective } : {}) }) })
  ins(P, 'expired.pin', 'x', { from: '2023-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' })
  ins(P, 'open.pin', 'y', { from: '2020-01-01T00:00:00.000Z' })
  ins(null, 'global.pin', 'g')
  const keys = store.pinnedRules('P').map(r => `${r.scope}:${r.recordKey}`)
  assert.deepEqual(keys, ['project:open.pin', 'global:global.pin'], keys.join(','))
  assert.ok(!keys.some(k => k.endsWith('expired.pin')))
})

test('MEM-RULE-TIME-01: explicit keyed adapter reads and automatic pinned projection omit expired rules', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-rt-adapter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))
  const tools = {}, contexts = {}, events = {}, disposers = []
  const ctx = {
    provide() {},
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject(keys, fn) { fn({ webServer: { register() {}, getOrigin: () => 'http://localhost' } }) },
  }
  apply(ctx, { databasePath, embedding, enabled: true, autoRecall: true, adaptiveRecall: true })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  const p = join(dir, 'repo'); mkdirSync(p)
  const agent = { session: { id: 'sess', header: { cwd: p } } }
  const reg = {}
  agent.ctx = { on(name, fn) { reg[name] = fn; return () => { delete reg[name] } } }
  events['agent/created']({ agent })
  reg['agent/inbox/claimed']({ agent, message: { id: 'm1', source: { kind: 'user' } } })
  const call = (tool, args) => tools['memory_' + tool].execute(args, { agent })
  const render = () => contexts['memory:pinned-rules'].text({ session: agent.session })
  await call('save', { content: 'expired pin', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'expired.pin', value: 'x', pinned: true,
      effective: { from: '2023-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' } } })
  await call('save', { content: 'open pin', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'open.pin', value: 'y', pinned: true,
      effective: { from: '2020-01-01T00:00:00.000Z' } } })
  // explicit keyed adapter read: the expired key emits no rule.
  const keyed = await call('search', { intent: 'rules', key: 'expired.pin', scope: 'project', trigger: 'explicit' })
  assert.equal(keyed.count, 0)
  assert.deepEqual(keyed.rules, [])
  const openKeyed = await call('search', { intent: 'rules', key: 'open.pin', scope: 'project', trigger: 'explicit' })
  assert.equal(openKeyed.count, 1)
  assert.equal(openKeyed.rules[0].recordValue, 'y')
  // automatic pinned prompt projection: the expired pin is not injected.
  const assembly = { contexts: [{ name: 'memory:pinned-rules', text: '' }] }
  await events['system-prompt/assemble'](assembly, { agent, session: agent.session }, async () => assembly)
  const text = render()
  assert.ok(text.includes('open.pin = y (#'), text)
  assert.ok(!text.includes('expired.pin'), text)
  // zero embedding calls on the keyed/read path (no provider work).
  assert.equal(globalThis.fetch.mock.callCount(), 2) // two saves only
})

test('M5: occurrence provenance is host-correlated and reuse never multiplies', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5occurrence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'test.sqlite3'))
  t.after(() => store.db.close())
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  const P = { key: 'P', path: '/p' }
  const rec = () => normalizeRecord({ kind: 'experience', occurrence: { sessionId: 'sess', toolResultId: 'tr9', occurredAt: '2024-01-01T00:05:00.000Z' } })
  const a = store.save('saw the failure', [], emb, P, null, null, { record: rec() })
  assert.equal(a.status, 'stored')
  const b = store.save('saw the failure', [], emb, P, null, null, { record: rec() })
  assert.equal(b.status, 'stored'); assert.equal(b.action, 'reused')
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_occurrences').get().n, 1)
  const o = store.db.prepare('SELECT source_kind, source_id, session_id FROM dsh_memory_occurrences').get()
  assert.equal(o.source_kind, 'tool_result'); assert.equal(o.source_id, 'tr9'); assert.equal(o.session_id, 'sess')
  // unkeyed (occurredAt-only) occurrences are insert-only: reuse adds no second row.
  const c = store.save('unkeyed event', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'experience', occurrence: { occurredAt: '2024-02-01T00:00:00.000Z' } }) })
  store.save('unkeyed event', [], emb, P, null, null, {
    record: normalizeRecord({ kind: 'experience', occurrence: { occurredAt: '2024-02-01T00:00:00.000Z' } }) })
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memory_occurrences WHERE memory_id=?').get(c.id).n, 1)
})

test('M5: legacy source_message_id migrates to a legacy_message occurrence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5legacy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'test.sqlite3')
  const store = openStore(path)
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  store.save('legacy provenance', [], emb, null, null, null, { sourceType: 'message', messageId: 'msg-42' })
  for (const tbl of ['dsh_memory_occurrences', 'dsh_memory_evidence', 'dsh_memory_intervals', 'dsh_memory_entities'])
    store.db.exec('DROP TABLE IF EXISTS ' + tbl)
  store.db.exec('PRAGMA user_version=4')
  store.db.close()
  const reopened = openStore(path)
  t.after(() => reopened.db.close())
  const occ = reopened.db.prepare('SELECT source_kind, source_id, session_id, occurred_at FROM dsh_memory_occurrences').all()
  assert.equal(occ.length, 1)
  assert.equal(occ[0].source_kind, 'legacy_message')
  assert.equal(occ[0].source_id, 'msg-42')
  assert.equal(occ[0].session_id, null)
  assert.equal(occ[0].occurred_at, null)
})

test('M5: invalid typed record combos fail before any provider call', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-m5invalid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'x'))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2, baseUrl: 'http://embedding.invalid/v1' }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ data: [{ embedding: [1, 1] }] }) })
  const tools = {}, events = {}, disposers = []
  const ctx = { tools: { register(x) { tools[x.name] = x } }, systemPrompt: { section() {} },
    effect(fn) { const d = fn(); if (d) disposers.push(d) }, on(n, cb) { events[n] = cb }, inject() {} }
  apply(ctx, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn() })
  const agent = { session: { id: 's', header: { cwd: join(dir, 'x') } } }
  const save = (args) => tools.memory_save.execute(args, { agent })
  const before = calls
  await assert.rejects(save({ content: 'x', scope: 'project', trigger: 'explicit', record: { kind: 'summary' } }), /requires sources/)
  await assert.rejects(save({ content: 'x', scope: 'project', trigger: 'explicit', record: { kind: 'directive', key: 'k' } }), /requires both key and value/)
  await assert.rejects(save({ content: 'x', scope: 'project', trigger: 'explicit', record: { kind: 'experience', key: 'k', value: 'v' } }), /do not support key\/value/)
  await assert.rejects(save({ content: 'x', scope: 'project', trigger: 'explicit', record: { kind: 'experience', occurrence: { sessionId: 's' } } }), /sessionId requires/)
  await assert.rejects(save({ content: 'x', scope: 'project', trigger: 'explicit', record: { kind: 'fact', bogus: 1 } }), /unsupported field/)
  await assert.rejects(save({ content: 'x', scope: 'project', trigger: 'explicit', record: { kind: 'fact', sources: [{ id: '1', relation: 'supports' }] } }), /only summary\/hypothesis/)
  assert.equal(calls, before)
})

test('suggestSave requires one live approval before embedding or writing', async t => {
  const dir=mkdtempSync(join(tmpdir(),'suggest-save-'))
  const disposers=[],tools={}
  t.after(()=>{ for(const fn of disposers.reverse()) fn(); rmSync(dir,{recursive:true,force:true}) })
  let embeds=0, asks=0, respond
  t.mock.method(globalThis,'fetch',async()=>{
    embeds++
    return Response.json({data:[{embedding:[1,1]}]})
  })
  const config={suggestSave:true,databasePath:join(dir,'test.sqlite3'),
    embedding:{provider:'openai-compatible',model:'fixture',baseUrl:'https://example.invalid/v1',dimensions:2,revision:'1'}}
  const ctx={
    get:k=>k==='userQuestions' && respond ? {ask:async request=>{
      asks++
      assert.equal(request.wait,undefined)
      assert.equal(request.questions[0].intent.kind,'approval')
      assert.match(request.questions[0].detail,/example.invalid/)
      assert.match(request.questions[0].detail,/candidate/)
      return respond(request)
    }}:undefined,
    tools:{register(tool){tools[tool.name]=tool}}, systemPrompt:{section(){}},
    effect(fn){const off=fn();if(off)disposers.push(off)},inject(){},on(){}
  }
  assert.throws(()=>apply(ctx,{...config,autoSave:true}),/mutually exclusive/)
  apply(ctx,config)
  const agent={session:{id:'root',header:{cwd:dir,version:4}}}
  const save=(args={},signal=new AbortController().signal)=>tools.memory_save.execute({
    content:'candidate',scope:'global',trigger:'automatic',...args
  },{agent,signal})
  const reply=label=>({answers:[{id:'memory-save',selected:[label]}]})
  await assert.rejects(save(),/unavailable/)
  respond=()=>reply('Discard')
  assert.deepEqual(await save(),{status:'declined'})
  respond=()=>({answers:[{id:'memory-save',selected:['Save once'],custom:'no'}]})
  await assert.rejects(save(),/approval invalid/)
  await assert.rejects(save({supersedesId:'1'}),/untyped/)
  await assert.rejects(save({record:{kind:'directive'}}),/untyped/)
  await assert.rejects(tools.memory_delete.execute({id:'1',trigger:'automatic'},{agent}),/disabled/)
  const abort=new AbortController()
  respond=()=>{abort.abort();return reply('Save once')}
  await assert.rejects(save({},abort.signal),/abort/i)
  respond=()=>{agent.session.header.version++;return reply('Save once')}
  await assert.rejects(save(),/expired/)
  agent.session.header.delegationDepth=1
  await assert.rejects(save(),/unavailable/)
  agent.session.header.delegationDepth=0
  assert.equal(embeds,0)
  assert.equal(asks,4)
  let finish
  respond=()=>new Promise(resolve=>{finish=resolve})
  const pending=save()
  await assert.rejects(save(),/already pending/)
  finish(reply('Save once'))
  assert.equal((await pending).action,'created')
  assert.equal((await save()).action,'reused')
  assert.equal(asks,5)
  assert.equal(embeds,1)
})

test('expired key cannot displace a separate active lineage on restore or supersession',t=>{
  const dir=mkdtempSync(join(tmpdir(),'memory-key-'))
  const path=join(dir,'test.sqlite3')
  let store=openStore(path)
  t.after(()=>{store.db.close();rmSync(dir,{recursive:true,force:true})})
  const emb=Buffer.from(Float32Array.from([1,1]).buffer)
  const p={key:'p',path:'/p'}
  const record=value=>normalizeRecord({kind:'directive',key:'build.tool',value,pinned:true})
  const old=store.save('old',[],emb,p,null,'2020-01-01T00:00:00.000Z',{record:record('old')})
  const active=store.save('active',[],emb,p,null,null,{record:record('active')})
  const plain=store.save('unkeyed',[],emb,p,null,null)
  store.save('global',[],emb,null,null,null,{record:record('global')})
  store.db.close()
  store=openStore(path)
  for(const rollback of [false,true]){
    const result=store.restore(old.id,'p',null,{rollback})
    assert.equal(result.restored,false)
    assert.equal(result.conflict.reason,'key_in_use')
    assert.deepEqual(result.conflict.current.map(c=>c.id),[active.id])
  }
  const collision=store.save('collision',[],emb,p,null,null,{record:record('next'),supersedesId:plain.id})
  assert.equal(collision.status,'conflict')
  assert.equal(store.db.prepare('SELECT archived_at FROM dsh_memories WHERE id=?').get(plain.id).archived_at,null)
  assert.throws(()=>store.restore(old.id,'other',null),/not found/)
  store.archive(active.id,'p')
  assert.deepEqual(store.restore(old.id,'p',null),{id:old.id})
  assert.equal(store.restore(active.id,'p',null,{rollback:true}).restored,false)
})

test('typed reuse distinguishes kind and explicit pin changes under the lock',t=>{
  const dir=mkdtempSync(join(tmpdir(),'typed-reuse-'))
  const store=openStore(join(dir,'test.db'))
  t.after(()=>{store.db.close();rmSync(dir,{recursive:true,force:true})})
  const emb=Buffer.from(Float32Array.from([1,1]).buffer)
  for(const kind of ['fact','directive']){
    const record=normalizeRecord({kind,key:'tool.'+kind,value:'npm'})
    const save=(content,record)=>store.save(content,[],emb,null,null,null,{record})
    const first=save(kind,record)
    const other=normalizeRecord({kind:kind==='fact'?'directive':'fact',key:record.key,value:'npm'})
    assert.equal(store.preflight(kind+' new',null,null,undefined,other).decision,'conflict')
    assert.equal(save(kind+' new',other).status,'conflict')
    assert.equal(save(kind+' replay',record).id,first.id)
    if(kind==='directive'){
      assert.equal(save(kind,{...record,pinned:true,pinnedSpecified:true}).status,'conflict')
      assert.equal(store.preflight('replace',null,first.id,undefined,record).decision,'insert')
      store.updatePin(first.id,null,true)
      assert.throws(()=>store.save('replace',[],emb,null,null,null,{record,supersedesId:first.id,sourceType:'automatic'}),/explicit/)
    }
  }
})

test('effective history rejects reversed, equal and overlapping intervals atomically',t=>{
  const dir=mkdtempSync(join(tmpdir(),'intervals-')), path=join(dir,'test.db')
  let store=openStore(path)
  t.after(()=>{store.db.close();rmSync(dir,{recursive:true,force:true})})
  const emb=Buffer.from(Float32Array.from([1,1]).buffer)
  const save=(value,from,supersedesId)=>store.save('tool '+value,[],emb,null,null,null,{supersedesId,
    record:normalizeRecord({kind:'fact',key:'tool',value,effective:{from}})})
  const start='2025-06-01T00:00:00.000Z', end='2025-07-01T00:00:00.000Z'
  const a=save('one',start)
  for(const from of [start,'2025-01-01T00:00:00.000Z']){
    assert.throws(()=>save('two',from,a.id),/interval/)
    assert.throws(()=>store.updateEffective(a.id,null,{expectedFrom:start,from}),/interval/)
  }
  const b=save('two',end,a.id)
  assert.throws(()=>store.updateEffective(a.id,null,{from:end}),/interval/)
  store.db.close()
  store=openStore(path)
  for(const [asOf,id] of [[start,a.id],[end,b.id]])
    assert.deepEqual(store.search({scope:'global',key:null,mode:'keyword',query:'tool',limit:10,asOf}).map(r=>r.id),[id])
  // Simulate damaged pre-upgrade history. Even rollback must leave both rows alone.
  store.db.prepare('UPDATE dsh_memory_intervals SET to_ts=from_ts WHERE memory_id=?').run(a.id)
  assert.throws(()=>store.restore(a.id,null,null,{rollback:true}),/interval/)
  assert.equal(store.db.prepare('SELECT archived_at FROM dsh_memories WHERE id=?').get(b.id).archived_at,null)
})

test('owner paging caps groups and members, loads outside sample and separates use from retrieval',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'usage-page-'))
  const databasePath=join(dir,'test.sqlite3')
  const store=openStore(databasePath)
  const routes={},tools={},disposers=[]
  t.after(()=>{for (const fn of disposers.reverse()) fn();store.db.close();rmSync(dir,{recursive:true,force:true})})
  const insert=store.db.prepare(`INSERT INTO dsh_memories(content,tags,words,tag_words,embedding,
    kind,record_key,record_value,updated_at,pinned,expires_at)
    VALUES(?,'[]','lookup','',?,'directive',?,?,'2024-01-01T00:00:00.000Z',?,?)`)
  for(let i=0;i<11;i++) for(let j=0;j<(i===0?12:2);j++)
    insert.run('member '+i+' '+j,Buffer.alloc(8),'key'+i,String(j),Number(j===1),null)
  insert.run('soon',Buffer.alloc(8),'soon','v',0,new Date(Date.now()+86400000).toISOString())
  const ctx={tools:{register(tool){tools[tool.name]=tool}},systemPrompt:{section(){}},on(){},
    effect(fn){const off=fn();if(off)disposers.push(off)},
    inject(keys,fn){fn({webServer:{register(route){routes[route.path]=route}}})}}
  apply(ctx,{databasePath,embedding:{provider:'openai-compatible',model:'test',revision:'1',dimensions:2,baseUrl:'http://embedding.invalid/v1'}})
  const owner={principal:{kind:'owner'}}
  const read=(path,peer=owner)=>routes['/memory-status/'+path.split('?')[0]].resource(new Request('http://localhost/'+path),peer)
  const page=await (await read('web?limit=1')).json()
  assert.equal(page.conflictTotal,11)
  assert.equal(page.conflictGroups.length,10)
  assert.equal(page.conflictGroups[0].length,10)
  assert.equal(page.conflictGroups[0][9].more,true)
  assert.equal(page.memories.length,1)
  assert.equal(page.memories[0].review,true)
  const next=await (await read('conflicts?offset='+page.conflictNext)).json()
  assert.equal(next.conflictGroups.length,1)
  assert.equal(next.conflictNext,null)
  const more=await (await read('conflicts?anchor=1&reason=key&after=10')).json()
  assert.deepEqual(more.conflictGroups[0].map(r=>r.id),['11','12'])
  assert.equal((await read('conflicts?record=1',{})).status,403)
  assert.equal((await read('conflicts?offset=-1')).status,400)
  assert.equal((await read('conflicts?record=0')).status,400)
  const record=async id=>(await (await read('conflicts?record='+id)).json()).record
  assert.equal((await record('1')).review,true)
  assert.equal((await record('2')).review,false)
  assert.equal((await record('1')).usage,null)
  const lookup=()=>tools.memory_search.execute({mode:'keyword',query:'lookup',scope:'global'},
    {agent:{session:{id:'test',header:{cwd:dir}}}})
  const result=await lookup()
  const id=result.memories.find(m=>!m.pinned).id
  const item=await record(id)
  assert.equal(item.usage.retrieved,1)
  assert.equal(item.usage.confirmed,0)
  assert.ok(!JSON.stringify(result).includes(item.usage.receipt))
  const confirm=async(receipt,peer=owner,method='POST')=>{
    const res={writeHead(status){this.status=status},end(){}}
    await routes['/memory-status/confirm-use'].handler({method,headers:{'x-dsh-memory-id':id,'x-dsh-memory-receipt':receipt}},res,peer)
    return res.status
  }
  assert.equal(await confirm(item.usage.receipt,{}),403)
  assert.equal(await confirm(item.usage.receipt,owner,'GET'),405)
  await lookup()
  assert.equal(await confirm(item.usage.receipt),409)
  const latest=(await record(id)).usage
  assert.equal(await confirm(latest.receipt),200)
  assert.equal(await confirm(latest.receipt),409)
  assert.equal((await record(id)).usage.confirmed,1)
  assert.equal((await record(id)).review,false)
  assert.equal(store.db.prepare('SELECT count(*) n FROM dsh_memories WHERE archived_at IS NOT NULL').get().n,0)
})

test('parallel search shares only in-flight vectors and keeps per-call fallback and filters', async t => {
  const dir = mkdtempSync(join(tmpdir(),'memory-parallel-'))
  const tools = {}, events = {}, dispose = []
  apply({
    tools:{register(tool){tools[tool.name]=tool}},
    systemPrompt:{section(){},context(){}}, inject(){},
    effect(fn){dispose.push(fn())}, on(name,fn){events[name]=fn},
  }, {databasePath:join(dir,'db.sqlite3'),embedding:{
    provider:'openai-compatible',baseUrl:'http://embedding.invalid/v1',dimensions:2,model:'test',revision:'1',
  }})
  t.after(()=>{ for (const fn of dispose.reverse()) fn?.(); rmSync(dir,{recursive:true,force:true}) })
  const agent = {session:{id:'a',header:{cwd:dir,version:1}}}
  const other = {session:{id:'b',header:{cwd:dir,version:1}}}
  const vector = ()=>Response.json({data:[{embedding:[1,1]}]})
  let calls = 0, pending
  t.mock.method(globalThis,'fetch',async()=>{ calls++; if (pending) await pending.promise; return vector() })
  await tools.memory_save.execute({scope:'global',trigger:'explicit',content:'shared topic'},{agent})
  const search = (args={},actor=agent)=>tools.memory_search.execute({scope:'global',query:'shared',...args},{agent:actor})
  pending=Promise.withResolvers()
  const a=search(), b=search({mode:'semantic',kind:'directive'})
  pending.resolve()
  const [full,filtered]=await Promise.all([a,b])
  assert.equal(calls,2)
  assert.equal(full.returnedCount,1)
  assert.equal(filtered.returnedCount,0)
  assert.equal(filtered.mode,'semantic')
  await search()
  assert.equal(calls,3)
  pending=Promise.withResolvers()
  const failed = Promise.allSettled([search({trigger:'automatic'}),search()])
  pending.reject(Error('offline'))
  const [automatic,explicit]=await failed
  assert.equal(automatic.value.fallback,true)
  assert.equal(explicit.status,'rejected')
  assert.equal(calls,4)
  pending=Promise.withResolvers()
  const separate=[search(),search({},other),search({query:'other'})]
  agent.session.header.version++
  separate.push(search())
  events['agent/disposed']({agent})
  separate.push(search())
  pending.resolve()
  await Promise.all(separate)
  assert.equal(calls,9)
})

test('strict hybrid requires a threshold and ranks strong semantic matches ahead of incidental keywords', async t => {
  const dir = mkdtempSync(join(tmpdir(),'memory-strict-'))
  const tools = {}, dispose = []
  apply({
    tools:{register(tool){tools[tool.name]=tool}},
    systemPrompt:{section(){},context(){}}, inject(){}, on(){},
    effect(fn){dispose.push(fn())},
  }, {databasePath:join(dir,'db.sqlite3'),embedding:{
    provider:'openai-compatible',baseUrl:'http://embedding.invalid/v1',dimensions:2,model:'test',revision:'1',
  }})
  t.after(()=>{ for (const fn of dispose.reverse()) fn?.(); rmSync(dir,{recursive:true,force:true}) })
  let offline = false
  t.mock.method(globalThis,'fetch',async (_,init)=>{
    if (offline) throw Error('offline')
    const input=JSON.parse(init.body).input
    const embedding = input==='order credentials' ? [1,0] : input==='order archive' ? [0.8,0.6] :
      input==='order history' ? [0,1] : input==='order audit' ? [0.99,0.15] : [0.99,0.1]
    return Response.json({data:[{embedding}]})
  })
  const exec={agent:{session:{id:'s',header:{cwd:dir}}}}
  const search = opts=>tools.memory_search.execute({scope:'global',query:'order credentials',...opts},exec)
  const strict={mode:'hybrid',strictHybrid:true,minScore:0.5}
  for (const content of ['order archive','order history','token rotation'])
    await tools.memory_save.execute({scope:'global',trigger:'explicit',content},exec)
  const normal=await search({mode:'hybrid',minScore:0.5})
  assert.equal(normal.memories[0].content,'order archive')
  assert.ok(normal.memories.some(m=>m.content==='order history'))
  const result=await search(strict)
  assert.deepEqual(result.memories.map(m=>m.content),['token rotation','order archive'])
  assert.equal((await search({...strict,limit:1})).memories[0].content,'token rotation')
  assert.equal((await search({...strict,minScore:1})).returnedCount,0)
  await tools.memory_save.execute({scope:'global',trigger:'explicit',content:'order audit'},exec)
  const close=await search(strict)
  assert.equal(close.memories[0].content,'order audit')
  assert.ok(close.memories[0].score < close.memories[1].score)
  assert.deepEqual(close.memories[0].matchedBy,['vector','keyword'])
  assert.equal((await search({...strict,scope:'project'})).returnedCount,0)
  assert.equal((await search({...strict,kind:'directive'})).returnedCount,0)
  for (const patch of [{minScore:undefined},{mode:'keyword'},{mode:'semantic'},{intent:'rules'},{strictHybrid:'yes'}])
    await assert.rejects(search({...strict,...patch}),/strictHybrid/)
  offline=true
  await assert.rejects(search({...strict,trigger:'automatic'}),/offline/)
})

test('exact fact lookup is offline, scoped, current and never guesses a missing key',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'memory-fact-'))
  const databasePath=join(dir,'db.sqlite3')
  const tools={}, dispose=[]
  let offline=false, calls=0, critical=false
  t.mock.method(globalThis,'fetch',async()=>{
    calls++
    if (offline) throw Error('offline')
    return Response.json({data:[{embedding:[1,1]}]})
  })
  apply({
    tools:{register(tool){tools[tool.name]=tool}}, systemPrompt:{section(){},context(){}},
    inject(){},on(){},effect(fn){dispose.push(fn())},
    get(name){if(name==='context') return {inspect:()=>({band:critical?'critical':'normal'}),recallBudget:()=>500}},
  },{databasePath,adaptiveRecall:true,embedding:{
    provider:'openai-compatible',baseUrl:'http://embedding.invalid/v1',dimensions:2,model:'test',revision:'1',
  }})
  t.after(()=>{for(const fn of dispose.reverse()) fn?.();rmSync(dir,{recursive:true,force:true})})
  const session=id=>{
    const cwd=join(dir,id)
    mkdirSync(cwd)
    return {agent:{session:{id,header:{cwd}}}}
  }
  const a=session('a'),b=session('b')
  const key='billing.retention'
  const save=(value,scope='project',extra={})=>tools.memory_save.execute({
    content:'Retention '+value,scope,trigger:'explicit',record:{kind:'fact',key,value},...extra},a)
  await save('30d','global')
  const first=await save('7d')
  const fresh=await save('14d','project',{supersedesId:first.id})
  await save('one','project',{record:{kind:'directive',key:'release.rule',value:'one'}})
  for (const [name,effective] of [
    ['ended',{from:'2000-01-01',to:'2001-01-01'}],
    ['current',{from:'2000-01-01'}],
  ]) await save(name,'project',{record:{kind:'fact',key:name,value:name,effective}})
  await assert.rejects(save('future','project',{record:{kind:'fact',key:'future',value:'future',
    effective:{from:'2099-01-01'}}}),/future/)
  const before=calls
  offline=true
  const search=(patch={},ctx=a)=>tools.memory_search.execute({intent:'fact',key,scope:'project',...patch},ctx)
  const result=await search({key:' '+key+' '})
  assert.equal(result.status,'found')
  assert.equal(result.memories[0].id,fresh.id)
  assert.match(tools.memory_search.output.render({},result)[0].text,/14d/)
  assert.equal((await search({scope:'global'})).memories[0].recordValue,'30d')
  assert.equal((await search({},b)).status,'missing')
  assert.equal((await search({key:'release.rule'})).status,'missing')
  assert.equal((await search({key:'billing.encryption'})).status,'missing')
  assert.equal((await search({key:'ended'})).status,'missing')
  assert.equal((await search({key:'future'})).status,'missing')
  assert.equal((await search({key:'current'})).status,'found')
  await assert.rejects(search({}, {agent:{session:{header:{}}}}),/current project/)
  for (const invalid of ['', ' ', 2, 'x'.repeat(129)]) {
    await assert.rejects(search({key:invalid}),/key/)
    await assert.rejects(search({intent:'rules',key:invalid}),/key/)
  }
  await assert.rejects(search({scope:undefined}),/scope/)
  await assert.rejects(search({query:'other'}),/fact/)
  critical=true
  assert.equal((await search({trigger:'automatic'})).status,'omitted')
  assert.equal((await search({trigger:'explicit'})).status,'found')
  const db=new DatabaseSync(databasePath)
  try {
    db.prepare('UPDATE dsh_memories SET archived_at=NULL WHERE id=?').run(first.id)
    const conflict=await search()
    assert.equal(conflict.status,'conflict')
    assert.deepEqual(conflict.memories,[])
    db.prepare("UPDATE dsh_memories SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(first.id)
    assert.equal((await search()).status,'found')
    db.prepare("UPDATE dsh_memories SET archived_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(fresh.id)
    assert.equal((await search()).status,'missing')
  } finally {db.close()}
  assert.equal(calls,before)
})

test('save and preflight use scope-specific exact content indexes for typed and untyped records', t => {
  const store = openStore(':memory:')
  t.after(() => store.db.close())
  const { db } = store
  const prepare = db.prepare.bind(db)
  const plans = []
  db.prepare = sql => {
    const stmt = prepare(sql)
    if (!/^SELECT .* FROM dsh_memories\s+WHERE .*content=\?/s.test(sql)) return stmt
    return { get(...args) {
      plans.push(prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(r => r.detail).join(' '))
      return stmt.get(...args)
    } }
  }
  const vector = Buffer.from(new Float32Array([1, 0]).buffer)
  const projects = [null, { key: 'a', path: '/a' }, { key: 'b', path: '/b' }]
  for (const record of [null, { kind: 'experience', key: null, value: null }]) {
    const content = record ? 'shared typed' : 'shared plain'
    const ids = new Set()
    for (const project of projects) {
      plans.length = 0
      const preflight = () => store.preflight(content, project, null, undefined, record)
      const save = () => store.save(content, [], vector, project, null, null, { record })
      assert.equal(preflight().decision, 'insert')
      const { id } = save()
      ids.add(id)
      assert.deepEqual(preflight(), { decision: 'reused', id })
      assert.equal(save().id, id)
      assert.equal(plans.length, 4)
      for (const plan of plans) {
        assert.match(plan, /SEARCH .*content=\?/)
        assert.match(plan, project ? /project_content .*project_key=\?/ : /global_content/)
      }
    }
    assert.equal(ids.size, 3)
  }
})

test('search probes both lineage keys and handles NULL roots without crossing scopes', t => {
  const store = openStore(':memory:')
  t.after(() => store.db.close())
  const { db } = store
  const vector = Buffer.from(new Float32Array([1, 0]).buffer)
  const project = { key: 'local', path: '/local' }
  const add = (name, scope = null) => store.save('needle ' + name, [], vector, scope, null, null).id
  const root = add('root')
  const child = add('child')
  const other = add('other', project)
  const orphan = add('orphan')
  const unrelated = add('unrelated')
  const lineage = db.prepare('UPDATE dsh_memories SET lineage_id=? WHERE id=?')
  lineage.run(null, root)
  lineage.run(root, child)
  lineage.run(root, other)
  lineage.run(unrelated, orphan)
  lineage.run(999, unrelated) // A reused ID alone does not make a NULL root.
  const search = (mode, options = {}) => store.search({
    query: 'needle', scope: 'all', key: project.key, mode, limit: 10, minScore: 0,
    vector: mode === 'keyword' ? undefined : vector, ...options,
  }).map(row => row.id).sort()
  for (const mode of ['keyword', 'semantic', 'hybrid']) {
    assert.deepEqual(search(mode), [other, orphan, unrelated].sort())
  }
  db.prepare("UPDATE dsh_memories SET archived_at='2020-01-01' WHERE id=?").run(root)
  assert.deepEqual(search('hybrid', { scope: 'global' }), [child, orphan, unrelated].sort())
  assert.deepEqual(search('hybrid', { archived: true }), [root])
  db.prepare("UPDATE dsh_memories SET archived_at=NULL, expires_at='2000-01-01' WHERE id=?").run(root)
  assert.deepEqual(search('hybrid'), [child, other, orphan, unrelated].sort())
  db.prepare('UPDATE dsh_memories SET expires_at=NULL WHERE id=?').run(root)
  db.prepare("UPDATE dsh_memories SET expires_at='2000-01-01' WHERE id=?").run(child)
  assert.deepEqual(search('hybrid', { strictHybrid: true }), [root, other, orphan, unrelated].sort())

  const plans = []
  const prepare = db.prepare.bind(db)
  db.prepare = sql => {
    const stmt = prepare(sql)
    return { all(...args) {
      plans.push(prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => row.detail))
      return stmt.all(...args)
    } }
  }
  search('hybrid')
  assert.equal(plans.length, 2)
  for (const plan of plans) {
    assert.ok(plan.some(line => /SEARCH x .*memories_lineage .*project_key=\? AND lineage_id=\?/.test(line)), plan.join('\n'))
    assert.ok(plan.some(line => /SEARCH root USING INTEGER PRIMARY KEY/.test(line)))
  }
})

test('MEM-SCOPE-01: cwd-less sessions prepare global-only pins with existing gates and bounds', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-cwdless-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))
  const tools = {}, contexts = {}, events = {}, disposers = []
  let stats
  const ctx = {
    provide(name, value) { if (name === 'memoryPinStats') stats = value },
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject(keys, fn) { fn({ webServer: { register() {}, getOrigin: () => '' } }) },
  }
  apply(ctx, { databasePath, embedding, enabled: true, autoRecall: true })
  t.after(() => { for (const fn of disposers.reverse()) fn?.() })

  function attach(agent) {
    const handlers = {}
    agent.ctx = { on(name, fn) { handlers[name] = fn; return () => { delete handlers[name] } } }
    events['agent/created']({ agent })
    return handlers
  }
  const call = (tool, args, agent) => tools['memory_' + tool].execute(args, { agent })
  const render = agent => contexts['memory:pinned-rules'].text({ session: agent.session })
  const assemble = events['system-prompt/assemble']
  const runAssemble = async (agent, list = [{ name: 'memory:pinned-rules', text: '' }]) => {
    const assembly = { contexts: list }
    await assemble(assembly, { agent, session: agent.session }, async () => assembly)
    return assembly
  }

  const projectDir = join(dir, 'project')
  mkdirSync(projectDir)
  const projectAgent = { session: { id: 'project', header: { cwd: projectDir, version: 1 } } }
  const projectReg = attach(projectAgent)
  projectReg['agent/inbox/claimed']({ agent: projectAgent, message: { id: 'message-project', source: { kind: 'user' } } })
  for (let i = 0; i < 9; i++) {
    await call('save', { content: 'global pin ' + i, scope: 'global', trigger: 'explicit',
      record: { kind: 'directive', key: 'pin.' + i, value: 'v' + i, pinned: true } }, projectAgent)
  }
  await call('save', { content: 'project pin', scope: 'project', trigger: 'explicit',
    record: { kind: 'directive', key: 'pin.private', value: 'project-value-must-not-leak', pinned: true } }, projectAgent)

  const cwdless = { session: { id: 'cwdless', header: { version: 1 } } }
  attach(cwdless)
  assert.equal(render(cwdless), '')
  const firstAssembly = await runAssemble(cwdless)
  const block = firstAssembly.contexts[0].text
  assert.ok(block.includes('pin.0 = v0'), block)
  assert.ok(!block.includes('project-value-must-not-leak'), block)
  assert.equal(render(cwdless), block)
  assert.ok([...block].length <= PINNED_RULES_CODEPOINTS)
  assert.equal(block.split('\n').filter(line => line.startsWith('- ')).length, PINNED_RULES_LIMIT)
  assert.deepEqual(stats.inspect(cwdless.session), { included: PINNED_RULES_LIMIT, omitted: 1 })

  // Suppressed and already-rendered slots stay untouched and do not prepare identity.
  const suppressedAgent = { session: { id: 'cwdless-suppressed', header: { version: 1 } } }
  attach(suppressedAgent)
  const suppressed = { contexts: [] }
  await assemble(suppressed, { agent: suppressedAgent, session: suppressedAgent.session }, async () => suppressed)
  assert.deepEqual(suppressed.contexts, [])
  assert.equal(render(suppressedAgent), '')
  const retained = { contexts: [{ name: 'memory:pinned-rules', text: 'retained' }] }
  await assemble(retained, { agent: suppressedAgent, session: suppressedAgent.session }, async () => retained)
  assert.equal(retained.contexts[0].text, 'retained')
  assert.equal(render(suppressedAgent), '')

  // A version or cwd change invalidates the prepared entry until re-prepared.
  cwdless.session.header.version = 2
  assert.equal(render(cwdless), '')
  const versioned = await runAssemble(cwdless)
  assert.equal(versioned.contexts[0].text, block)
  cwdless.session.header.cwd = projectDir
  assert.equal(render(cwdless), '')
  await runAssemble(cwdless)
  const withProject = render(cwdless)
  assert.ok(withProject.includes('project-value-must-not-leak'), withProject)
  assert.ok(withProject.includes('pin.0 = v0'), withProject)
  delete cwdless.session.header.cwd
  assert.equal(render(cwdless), '')
  await runAssemble(cwdless)
  const backToGlobal = render(cwdless)
  assert.ok(backToGlobal.includes('pin.0 = v0'), backToGlobal)
  assert.ok(!backToGlobal.includes('project-value-must-not-leak'), backToGlobal)

  // An in-flight identity resolution that becomes stale must not store anything.
  const raceVersion = { session: { id: 'race-version', header: { version: 1 } } }
  attach(raceVersion)
  const pendingVersion = runAssemble(raceVersion)
  raceVersion.session.header.version = 2
  await pendingVersion
  assert.equal(render(raceVersion), '')
  await runAssemble(raceVersion)
  assert.ok(render(raceVersion).includes('pin.0 = v0'))

  const raceSession = { session: { id: 'race-session', header: { version: 1 } } }
  attach(raceSession)
  const originalSession = raceSession.session
  const pendingSession = runAssemble(raceSession)
  raceSession.session = { id: 'race-session-other', header: { version: 1 } }
  await pendingSession
  assert.equal(render({ session: originalSession }), '')
  assert.equal(render(raceSession), '')

  const raceDisposed = { session: { id: 'race-disposed', header: { version: 1 } } }
  attach(raceDisposed)
  const pendingDispose = runAssemble(raceDisposed)
  events['agent/disposed']({ agent: raceDisposed })
  await pendingDispose
  assert.equal(render(raceDisposed), '')

  // A malformed non-string cwd keeps the old omitted behavior.
  const malformed = { session: { id: 'malformed', header: { cwd: 123, version: 1 } } }
  attach(malformed)
  await runAssemble(malformed)
  assert.equal(render(malformed), '')
})

test('MEM-SCOPE-01: cwd-less pins remain gated by enabled and automatic recall', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-cwdless-gates-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  for (const [label, settings] of [['autoRecall', { autoRecall: false }], ['enabled', { enabled: false }]]) {
    const contexts = {}, events = {}, disposers = []
    const ctx = {
      tools: { register() {} },
      systemPrompt: { section() {}, context(reg) { contexts[reg.name] = reg } },
      effect(fn) { const d = fn(); if (d) disposers.push(d) },
      on(name, cb) { events[name] = cb },
      inject() {},
    }
    apply(ctx, { databasePath: join(dir, label + '.sqlite3'), embedding, ...settings })
    try {
      const agent = { session: { id: label, header: { version: 1 } } }
      const handlers = {}
      agent.ctx = { on(name, fn) { handlers[name] = fn; return () => { delete handlers[name] } } }
      events['agent/created']({ agent })
      const assembly = { contexts: [{ name: 'memory:pinned-rules', text: '' }] }
      await events['system-prompt/assemble'](assembly,
        { agent, session: agent.session }, async () => assembly)
      assert.equal(assembly.contexts[0].text, '')
      assert.equal(contexts['memory:pinned-rules'].text({ session: agent.session }), '')
      assert.equal(contexts['memory:pinned-rules'].text({ session: agent.session }), '')
    } finally {
      for (const fn of disposers.reverse()) fn?.()
    }
  }
})

test('MEM-SCOPE-01: scopeResolution is present on search and rules paths but not fact or evidence', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-scope-resolution-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  let embeddingCalls = 0, offline = false
  t.mock.method(globalThis, 'fetch', async () => {
    embeddingCalls++
    if (offline) throw new Error('offline')
    return Response.json({ data: [{ embedding: [1, 1] }] })
  })
  const tools = {}, disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context() {} },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on() {}, inject() {},
  }
  apply(ctx, { databasePath, embedding, adaptiveRecall: true })
  t.after(() => { for (const fn of disposers.reverse()) fn?.() })

  const projectA = join(dir, 'project-a'), projectB = join(dir, 'project-b')
  mkdirSync(projectA); mkdirSync(projectB)
  const sessionA = { agent: { session: { id: 'a', header: { cwd: projectA, version: 1 } } } }
  const sessionB = { agent: { session: { id: 'b', header: { cwd: projectB, version: 1 } } } }
  const sessionNone = { agent: { session: { id: 'none', header: { version: 1 } } } }
  const call = (tool, args, exec = sessionA) => tools['memory_' + tool].execute(args, exec)
  const save = (content, scope, extra = {}, exec = sessionA) =>
    call('save', { content, scope, trigger: 'explicit', ...extra }, exec)
  const search = (args = {}, exec = sessionA) => call('search', { query: 'shared', mode: 'keyword', ...args }, exec)
  const rules = (args = {}, exec = sessionA) => call('search', { intent: 'rules', ...args }, exec)

  const globalNote = await save('shared global note', 'global')
  const aNote = await save('shared alpha note', 'project')
  const bNote = await save('shared beta note', 'project', {}, sessionB)
  await save('global rule', 'global', { record: { kind: 'directive', key: 'rule.global', value: 'G' } })
  await save('project rule', 'project', { record: { kind: 'directive', key: 'rule.project', value: 'A' } })
  await save('other project rule', 'project', { record: { kind: 'directive', key: 'rule.other', value: 'B' } }, sessionB)
  await save('fact global', 'global', { record: { kind: 'fact', key: 'fact.key', value: 'global-fact' } })
  const source = await save('evidence source note', 'global', { record: { kind: 'experience' } })
  const summary = await save('evidence summary note', 'global', { record: { kind: 'summary', sources: [{ id: String(source.id), relation: 'supports' }] } })

  const countRows = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try { return db.prepare('SELECT count(*) AS n FROM dsh_memories').get().n }
    finally { db.close() }
  }
  const seededRows = countRows()
  const seededCalls = embeddingCalls

  const globalSearch = await search({ scope: 'global' })
  assert.equal(globalSearch.scopeResolution, 'global')
  assert.ok(globalSearch.memories.length > 0)
  assert.ok(globalSearch.memories.every(m => m.scope === 'global'))
  const aImplicit = await search()
  assert.equal(aImplicit.scopeResolution, 'project')
  const aIds = new Set(aImplicit.memories.map(m => m.id))
  assert.ok(aIds.has(globalNote.id) && aIds.has(aNote.id))
  assert.ok(!aIds.has(bNote.id))
  // Project resolution does not mean every returned row is project-owned.
  assert.ok(aImplicit.memories.some(m => m.scope === 'global'))
  assert.ok(aImplicit.memories.some(m => m.scope === 'project'))
  const aProject = await search({ scope: 'project' })
  assert.equal(aProject.scopeResolution, 'project')
  assert.ok(aProject.memories.every(m => m.scope === 'project'))
  assert.ok(aProject.memories.some(m => m.id === aNote.id))
  const noneImplicit = await search({}, sessionNone)
  assert.equal(noneImplicit.scopeResolution, 'unavailable')
  const noneIds = new Set(noneImplicit.memories.map(m => m.id))
  assert.ok(noneIds.has(globalNote.id))
  assert.ok(!noneIds.has(aNote.id) && !noneIds.has(bNote.id))
  assert.ok(noneImplicit.memories.every(m => m.scope === 'global'))
  assert.ok(!JSON.stringify(noneImplicit).includes(projectA))
  assert.ok(!JSON.stringify(globalSearch).includes(projectA))
  await assert.rejects(search({ scope: 'project' }, sessionNone), /current project/)

  for (const [args, exec, expected] of [
    [{ query: 'no-such-token-xyz' }, sessionA, 'project'],
    [{ query: 'no-such-token-xyz', scope: 'global' }, sessionA, 'global'],
    [{ query: 'no-such-token-xyz' }, sessionNone, 'unavailable'],
  ]) {
    const result = await search(args, exec)
    assert.equal(result.memories.length, 0)
    assert.equal(result.scopeResolution, expected)
    const rendered = tools.memory_search.output.render({}, result)[0].text
    assert.ok(rendered.includes('Scope resolution: ' + expected), rendered)
    assert.match(rendered, /No memories found/)
  }

  const rulesGlobal = await rules({ scope: 'global' })
  assert.equal(rulesGlobal.scopeResolution, 'global')
  assert.ok(rulesGlobal.rules.some(r => r.recordKey === 'rule.global'))
  assert.ok(!rulesGlobal.rules.some(r => r.recordKey === 'rule.project'))
  const rulesProject = await rules()
  assert.equal(rulesProject.scopeResolution, 'project')
  assert.ok(rulesProject.rules.some(r => r.recordKey === 'rule.global'))
  assert.ok(rulesProject.rules.some(r => r.recordKey === 'rule.project'))
  assert.ok(!rulesProject.rules.some(r => r.recordKey === 'rule.other'))
  const rulesExplicit = await rules({ scope: 'project' })
  assert.equal(rulesExplicit.scopeResolution, 'project')
  assert.ok(!rulesExplicit.rules.some(r => r.recordKey === 'rule.other'))
  const rulesNone = await rules({}, sessionNone)
  assert.equal(rulesNone.scopeResolution, 'unavailable')
  assert.ok(rulesNone.rules.some(r => r.recordKey === 'rule.global'))
  assert.ok(!rulesNone.rules.some(r => r.recordKey === 'rule.project'))
  await assert.rejects(rules({ scope: 'project' }, sessionNone), /current project/)
  const rulesEmpty = await rules({ key: 'no.such.rule' }, sessionNone)
  assert.equal(rulesEmpty.count, 0)
  assert.equal(rulesEmpty.scopeResolution, 'unavailable')
  assert.match(tools.memory_search.output.render({}, rulesEmpty)[0].text,
    /Scope resolution: unavailable \(global only\)\.\nNo rules found/)
  assert.match(tools.memory_search.output.render({}, rulesProject)[0].text, /Scope resolution: project\./)

  const factResult = await call('search', { intent: 'fact', key: 'fact.key', scope: 'global', trigger: 'explicit' })
  assert.equal(factResult.status, 'found')
  assert.ok(!('scopeResolution' in factResult))
  assert.deepEqual(Object.keys(factResult).sort(),
    ['estimatedReturnedTokens', 'intent', 'memories', 'returnedCount', 'status', 'truncated'])
  assert.doesNotMatch(tools.memory_search.output.render({}, factResult)[0].text, /Scope resolution/)
  const evidenceResult = await call('search', { intent: 'evidence', id: summary.id, trigger: 'explicit' })
  assert.ok(!('scopeResolution' in evidenceResult))
  assert.deepEqual(Object.keys(evidenceResult).sort(),
    ['contradicting', 'id', 'intent', 'sources', 'supporting'])
  assert.doesNotMatch(tools.memory_search.output.render({}, evidenceResult)[0].text, /Scope resolution/)

  const schema = tools.memory_search.output.schema
  const searchBranch = schema.oneOf.find(b => b.properties?.memories)
  const rulesBranch = schema.oneOf.find(b => b.properties?.rules)
  const evidenceBranch = schema.oneOf.find(b => b.properties?.supporting)
  assert.deepEqual(searchBranch.properties.scopeResolution.enum, ['global', 'project', 'unavailable'])
  assert.equal(searchBranch.properties.scopeResolution.type, 'string')
  assert.deepEqual(rulesBranch.properties.scopeResolution.enum, ['global', 'project', 'unavailable'])
  assert.ok(rulesBranch.required.includes('scopeResolution'))
  assert.ok(!('scopeResolution' in evidenceBranch.properties))
  assert.ok(!JSON.stringify(searchBranch.properties.scopeResolution).includes(projectA))

  // Keyword search, rules, fact and evidence paths issue no embedding request
  // or write. The fixture provider is mocked and local.
  assert.equal(embeddingCalls, seededCalls)
  assert.equal(countRows(), seededRows)

  // Budget zero before any retrieval path.
  ctx.get = name => name === 'context' ? { inspect: () => ({ band: 'critical' }) } : undefined
  const budgetZero = await call('search', { query: 'shared', mode: 'keyword', trigger: 'automatic' })
  assert.equal(budgetZero.truncated, true)
  assert.equal(budgetZero.returnedCount, 0)
  assert.equal(budgetZero.mode, 'keyword')
  assert.equal(budgetZero.fallback, false)
  assert.equal(budgetZero.scopeResolution, 'project')
  assert.match(tools.memory_search.output.render({}, budgetZero)[0].text,
    /Scope resolution: project\.\nMemory results omitted by the context budget\./)
  const budgetZeroNone = await call('search', { query: 'shared', mode: 'keyword', trigger: 'automatic' }, sessionNone)
  assert.equal(budgetZeroNone.truncated, true)
  assert.equal(budgetZeroNone.scopeResolution, 'unavailable')

  // Budget exhausted after the awaited embedding/fallback path.
  let checks = 0
  ctx.get = name => name === 'context' ? {
    inspect: () => ({ band: 'normal' }),
    recallBudget: () => ++checks === 1 ? 400 : 0,
  } : undefined
  offline = true
  const fallbackEarly = await call('search', { query: 'shared', mode: 'hybrid', trigger: 'automatic' })
  assert.equal(checks, 2)
  assert.equal(fallbackEarly.truncated, true)
  assert.equal(fallbackEarly.returnedCount, 0)
  assert.equal(fallbackEarly.mode, 'keyword')
  assert.equal(fallbackEarly.fallback, true)
  assert.equal(fallbackEarly.scopeResolution, 'project')

  // Normal return after keyword fallback, including the global-only fallback.
  delete ctx.get
  const fallbackNormal = await call('search', { query: 'shared', mode: 'hybrid', trigger: 'automatic' })
  assert.equal(fallbackNormal.mode, 'keyword')
  assert.equal(fallbackNormal.fallback, true)
  assert.equal(fallbackNormal.scopeResolution, 'project')
  assert.ok(fallbackNormal.returnedCount > 0)
  assert.match(tools.memory_search.output.render({}, fallbackNormal)[0].text,
    /Scope resolution: project\.\nKeyword fallback after embedding failure\./)
  const fallbackNone = await call('search', { query: 'shared', mode: 'hybrid', trigger: 'automatic' }, sessionNone)
  assert.equal(fallbackNone.fallback, true)
  assert.equal(fallbackNone.scopeResolution, 'unavailable')
  assert.ok(fallbackNone.memories.every(m => m.scope === 'global'))
  offline = false
  assert.equal(countRows(), seededRows)
})

test('MEM-SCOPE-01: nested non-Git dirs, shared Git common dir and unrelated repos keep identity boundaries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-git-scope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mainDir = join(dir, 'main'), linkedDir = join(dir, 'linked'), otherDir = join(dir, 'other')
  mkdirSync(mainDir); mkdirSync(linkedDir); mkdirSync(otherDir)
  execFileSync('git', ['init', '-q', mainDir], { stdio: 'ignore' })
  execFileSync('git', ['init', '-q', otherDir], { stdio: 'ignore' })
  const adminDir = join(mainDir, '.git', 'worktrees', 'wt')
  mkdirSync(adminDir, { recursive: true })
  writeFileSync(join(linkedDir, '.git'), 'gitdir: ' + adminDir + '\n')
  writeFileSync(join(adminDir, 'gitdir'), join(linkedDir, '.git') + '\n')
  writeFileSync(join(adminDir, 'commondir'), '../..\n')
  writeFileSync(join(adminDir, 'HEAD'), 'ref: refs/heads/main\n')
  const rev = path => execFileSync('git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'],
    { cwd: path, encoding: 'utf8' }).trim().split('\n').map(s => s.trim())
  const mainRev = rev(mainDir), linkedRev = rev(linkedDir), otherRev = rev(otherDir)
  assert.equal(mainRev[0], linkedRev[0])
  assert.notEqual(mainRev[1], linkedRev[1])
  assert.notEqual(mainRev[0], otherRev[0])
  const mainSub = join(mainDir, 'nested', 'deeper')
  mkdirSync(mainSub, { recursive: true })
  const subRev = rev(mainSub)
  assert.equal(subRev[0], mainRev[0])
  assert.equal(subRev[1], mainRev[1])
  const plainRoot = join(dir, 'plain')
  const plainA = join(plainRoot, 'outer-a', 'nested-a'), plainB = join(plainRoot, 'outer-b', 'nested-b')
  mkdirSync(plainA, { recursive: true }); mkdirSync(plainB, { recursive: true })
  for (const path of [plainA, plainB]) {
    assert.throws(() => execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: path, stdio: 'ignore' }))
  }

  const databasePath = join(dir, 'test.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  let embeddingCalls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    embeddingCalls++
    return Response.json({ data: [{ embedding: [1, 1] }] })
  })
  const tools = {}, disposers = []
  apply({
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context() {} },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on() {}, inject() {},
  }, { databasePath, embedding })
  t.after(() => { for (const fn of disposers.reverse()) fn?.() })

  const exec = (id, cwd) => ({ agent: { session: { id, header: { cwd, version: 1 } } } })
  const main = exec('main', mainDir), linked = exec('linked', linkedDir), sub = exec('sub', mainSub)
  const other = exec('other', otherDir), plainExecA = exec('plain-a', plainA), plainExecB = exec('plain-b', plainB)
  const none = { agent: { session: { id: 'none', header: { version: 1 } } } }
  const call = (tool, args, executor) => tools['memory_' + tool].execute(args, executor)
  const save = (content, scope, executor) => call('save', { content, scope, trigger: 'explicit' }, executor)
  const read = (args, executor) => call('search', { query: 'shared', mode: 'keyword', ...args }, executor)
  const ids = result => new Set(result.memories.map(m => m.id))

  const globalNote = await save('shared global seed', 'global', main)
  const mainNote = await save('shared main seed', 'project', main)
  const linkedNote = await save('shared linked seed', 'project', linked)
  const otherNote = await save('shared other seed', 'project', other)
  const plainANote = await save('shared plain alpha seed', 'project', plainExecA)
  const plainBNote = await save('shared plain beta seed', 'project', plainExecB)
  const countRows = () => {
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try { return db.prepare('SELECT count(*) AS n FROM dsh_memories').get().n }
    finally { db.close() }
  }
  const seededRows = countRows()
  const seededCalls = embeddingCalls

  const mainImplicit = await read({}, main)
  assert.equal(mainImplicit.scopeResolution, 'project')
  assert.ok(ids(mainImplicit).has(globalNote.id) && ids(mainImplicit).has(mainNote.id) && ids(mainImplicit).has(linkedNote.id))
  assert.ok(!ids(mainImplicit).has(otherNote.id) && !ids(mainImplicit).has(plainANote.id) && !ids(mainImplicit).has(plainBNote.id))

  const linkedImplicit = await read({}, linked)
  assert.equal(linkedImplicit.scopeResolution, 'project')
  assert.ok(ids(linkedImplicit).has(mainNote.id) && ids(linkedImplicit).has(linkedNote.id))
  assert.ok(!ids(linkedImplicit).has(otherNote.id))

  const subImplicit = await read({}, sub)
  assert.equal(subImplicit.scopeResolution, 'project')
  assert.ok(ids(subImplicit).has(mainNote.id) && ids(subImplicit).has(linkedNote.id))
  assert.ok(!ids(subImplicit).has(otherNote.id))

  const otherImplicit = await read({}, other)
  assert.equal(otherImplicit.scopeResolution, 'project')
  assert.ok(ids(otherImplicit).has(globalNote.id) && ids(otherImplicit).has(otherNote.id))
  assert.ok(!ids(otherImplicit).has(mainNote.id) && !ids(otherImplicit).has(linkedNote.id) && !ids(otherImplicit).has(plainANote.id))

  const otherProject = await read({ scope: 'project' }, other)
  assert.equal(otherProject.scopeResolution, 'project')
  assert.ok(ids(otherProject).has(otherNote.id))
  assert.ok(!ids(otherProject).has(mainNote.id) && !ids(otherProject).has(linkedNote.id))
  const mainProject = await read({ scope: 'project' }, main)
  assert.equal(mainProject.scopeResolution, 'project')
  assert.ok(ids(mainProject).has(mainNote.id) && ids(mainProject).has(linkedNote.id))
  assert.ok(!ids(mainProject).has(otherNote.id))
  const otherGlobal = await read({ scope: 'global' }, other)
  assert.equal(otherGlobal.scopeResolution, 'global')
  assert.ok(otherGlobal.memories.every(m => m.scope === 'global'))

  const plainAImplicit = await read({}, plainExecA)
  assert.equal(plainAImplicit.scopeResolution, 'project')
  assert.ok(ids(plainAImplicit).has(globalNote.id) && ids(plainAImplicit).has(plainANote.id))
  assert.ok(!ids(plainAImplicit).has(plainBNote.id) && !ids(plainAImplicit).has(mainNote.id))
  const plainBImplicit = await read({}, plainExecB)
  assert.equal(plainBImplicit.scopeResolution, 'project')
  assert.ok(ids(plainBImplicit).has(globalNote.id) && ids(plainBImplicit).has(plainBNote.id))
  assert.ok(!ids(plainBImplicit).has(plainANote.id) && !ids(plainBImplicit).has(mainNote.id))

  const noneImplicit = await read({}, none)
  assert.equal(noneImplicit.scopeResolution, 'unavailable')
  assert.ok(ids(noneImplicit).has(globalNote.id))
  assert.ok(noneImplicit.memories.every(m => m.scope === 'global'))
  await assert.rejects(read({ scope: 'project' }, none), /current project/)

  assert.equal(embeddingCalls, seededCalls)
  assert.equal(countRows(), seededRows)
  await assert.rejects(call('update', { id: mainNote.id, content: 'hijack', trigger: 'explicit' }, other), /not found/)
  assert.equal(countRows(), seededRows)
})

test('embedding profiles separate query/document formatting, normalize MRL output and guard stored identity', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-profile-'))
  t.after(() => rmSync(dir, {recursive:true, force:true}))
  const databasePath = join(dir, 'profile.sqlite3')
  const calls = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls.push(JSON.parse(init.body))
    return Response.json({data:[{embedding:[3,4,12]}]})
  })
  const base = {provider:'openai-compatible', baseUrl:'http://embedding.invalid/v1',
    model:'fixture', revision:'1', dimensions:3}
  const profile = {...base, outputDimensions:2, queryPrefix:'query: ', documentPrefix:'doc: ', normalize:true}
  function host(embedding) {
    const tools = {}, disposers = []
    apply({
      tools:{register(tool) { tools[tool.name] = tool }},
      systemPrompt:{section() {}},
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on() {},
      inject() {},
    }, {databasePath, embedding})
    return {tools, close() { for (const dispose of disposers.reverse()) dispose() }}
  }
  const selected = p => ({...base, activeProfile:'selected', profiles:{selected:p}})
  const exec = {agent:{session:{id:'profile', header:{cwd:dir}}}}
  let h = host(selected(profile))
  try {
    const saved = await h.tools.memory_save.execute({content:'工程约定', scope:'global', trigger:'explicit'}, exec)
    const result = await h.tools.memory_search.execute({query:'Engineering rules', mode:'semantic', scope:'global'}, exec)
    assert.equal(result.memories[0].id, saved.id)
    assert.deepEqual(calls.map(c=>c.input), ['doc: 工程约定', 'query: Engineering rules'])
    const db = new DatabaseSync(databasePath,{readOnly:true})
    try {
      const {dimensions,revision} = db.prepare('SELECT * FROM dsh_memory_model').get()
      assert.equal(dimensions,2)
      assert.match(revision,/^profile-v1:[a-f0-9]{64}$/)
      const {embedding} = db.prepare('SELECT embedding FROM dsh_memories').get()
      const vector = new Float32Array(Uint8Array.from(embedding).buffer)
      assert.ok(Math.abs(vector[0]-0.6)<1e-6 && Math.abs(vector[1]-0.8)<1e-6)
    } finally { db.close() }
  } finally { h.close() }
  h = host(selected({...profile, queryPrefix:'find: '}))
  try {
    const result = await h.tools.memory_search.execute({query:'rules', mode:'semantic', scope:'global'}, exec)
    assert.equal(result.memories.length,1)
    assert.equal(calls.at(-1).input,'find: rules')
  } finally { h.close() }
  h = host(selected({...profile, documentPrefix:'changed: '}))
  try {
    await assert.rejects(h.tools.memory_save.execute({content:'different', scope:'global', trigger:'explicit'}, exec),
      /Stored embedding model, revision or dimensions differ/)
  } finally { h.close() }
  assert.throws(()=>host({...base,activeProfile:'missing',profiles:{}}),/activeProfile/)
  assert.throws(()=>host(selected({...profile,outputDimensions:4})),/outputDimensions/)
  assert.throws(()=>host(selected({...profile,normalize:false})),/normalization/)
})
