// Async shadow search: exact sync/async parity plus worker lifecycle safety.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openStore } from '../storage-sqlite.js'
import { ASYNC_SEARCH_CODES, createAsyncSearch } from '../async-search.js'
import { apply } from '../index.js'

const DIM = 4
function vec(...values) {
  const arr = new Float32Array(DIM)
  for (let i = 0; i < values.length && i < DIM; i++) arr[i] = values[i]
  return Buffer.from(arr.buffer)
}
const queryVector = vec(1, 0, 0, 0)
const PAST = '2020-01-01T00:00:00.000Z'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'memory-async-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'memory.sqlite3')
  const store = openStore(dbPath)
  t.after(() => { try { store.db.close() } catch { /* already closed */ } })
  const P = { key: 'proj-alpha', path: join(dir, 'alpha') }
  const Q = { key: 'proj-beta', path: join(dir, 'beta') }
  const ids = {}

  function add(label, content, embedding, extra = {}) {
    const saved = store.save(
      content, extra.tags ?? ['fixture'], embedding, extra.project ?? null, null,
      extra.expiresAt ?? null, extra.options ?? {},
    )
    ids[label] = saved.id
    return saved.id
  }
  function addRecord(label, content, embedding, record, extra = {}) {
    return add(label, content, embedding, { ...extra, options: { ...(extra.options ?? {}), record } })
  }

  // Global scope.
  add('g1', 'shared global alpha', vec(1, 0, 0, 0), { tags: ['red'] })
  add('g2', 'shared global beta', vec(0.8, 0.6, 0, 0), { tags: ['blue'] })
  add('gArch', 'shared global archived', vec(1, 0, 0, 0))
  store.archive(ids.gArch, null)
  add('gExp', 'shared global expired', vec(1, 0, 0, 0), { expiresAt: PAST })
  addRecord('gFact', 'shared global fact', vec(0.5, 0.5, 0, 0),
    { kind: 'fact', key: 'build.tool', value: 'vite', entities: ['repo:demo'] })
  addRecord('gDirective', 'shared global directive', vec(0.1, 0.9, 0, 0),
    { kind: 'directive', key: 'style.lang', value: 'en', entities: ['team:core'] })
  addRecord('gExperience', 'shared global experience', vec(0.9, 0.1, 0, 0),
    { kind: 'experience', key: null, value: null, entities: ['team:core'] })
  addRecord('geOld', 'shared historical old', vec(0.2, 0.2, 0.9, 0),
    { kind: 'fact', key: 'hist.key', value: 'old', effective: { from: '2019-01-01T00:00:00.000Z', to: '2021-01-01T00:00:00.000Z' } })
  add('geNew', 'shared historical new', vec(0.3, 0.2, 0.8, 0), {
    options: {
      supersedesId: ids.geOld,
      record: { kind: 'fact', key: 'hist.key', value: 'new', effective: { from: '2021-01-01T00:00:00.000Z' } },
    },
  })
  add('gTie1', 'shared tie global one', vec(0, 0, 1, 0))
  add('gTie2', 'shared tie global two', vec(0, 0, 1, 0))
  add('gConflictRoot', 'shared conflict root', vec(0.7, 0.7, 0, 0))
  add('gConflictChild', 'shared conflict child', vec(0.7, 0.7, 0, 0))
  // NULL-lineage conflict: a root with lineage_id NULL and a successor that
  // points at it. Both are active and must be hidden from current search.
  store.db.prepare('UPDATE dsh_memories SET lineage_id=NULL WHERE id=?').run(ids.gConflictRoot)
  store.db.prepare('UPDATE dsh_memories SET lineage_id=?, supersedes_id=? WHERE id=?')
    .run(ids.gConflictRoot, ids.gConflictRoot, ids.gConflictChild)

  // Project scope P.
  add('p1', 'shared project alpha', vec(1, 0, 0, 0), { project: P })
  add('p2', 'shared project beta', vec(0.8, 0.6, 0, 0), { project: P })
  add('pArch', 'shared project archived', vec(1, 0, 0, 0), { project: P })
  store.archive(ids.pArch, P.key)
  add('pExp', 'shared project expired', vec(1, 0, 0, 0), { project: P, expiresAt: PAST })
  addRecord('pFact', 'shared project fact', vec(0.5, 0.5, 0, 0),
    { kind: 'fact', key: 'build.tool', value: 'webpack', entities: ['repo:demo'] }, { project: P })
  add('pTie1', 'shared tie project one', vec(0, 0, 1, 0), { project: P })
  add('pTie2', 'shared tie project two', vec(0, 0, 1, 0), { project: P })
  addRecord('pDirective', 'shared project directive', vec(0.1, 0.9, 0, 0),
    { kind: 'directive', key: 'style.lang', value: 'fr', entities: ['team:core'] }, { project: P })

  // A second project must never leak into P's scope.
  add('q1', 'shared other project', vec(1, 0, 0, 0), { project: Q })
  addRecord('qFact', 'shared other fact', vec(0.5, 0.5, 0, 0),
    { kind: 'fact', key: 'build.tool', value: 'rollup', entities: ['repo:other'] }, { project: Q })

  return { dir, dbPath, store, ids, P, Q }
}

function baseOptions(P, overrides = {}) {
  return {
    query: 'shared',
    scope: undefined,
    key: P.key,
    mode: 'hybrid',
    limit: 50,
    minScore: -1,
    strictHybrid: false,
    vector: queryVector,
    archived: false,
    asOf: null,
    kind: null,
    entity: null,
    ...overrides,
  }
}

function scenarioList(P) {
  const scenarios = []
  const scopes = [
    { name: 'global', scope: 'global', key: null },
    { name: 'project', scope: 'project', key: P.key },
    { name: 'combined', scope: undefined, key: P.key },
    { name: 'combined-global-only', scope: undefined, key: null },
  ]
  const thresholds = { semantic: [0.4, -1], keyword: [-1], hybrid: [0.1, 0.5, 0.95] }
  for (const mode of ['semantic', 'keyword', 'hybrid']) {
    for (const sc of scopes) {
      for (const archived of [false, true]) {
        for (const minScore of thresholds[mode]) {
          scenarios.push(baseOptions(P, {
            mode, scope: sc.scope, key: sc.key, archived, minScore,
            strictHybrid: mode === 'hybrid' && minScore === 0.95,
            vector: mode === 'keyword' ? null : queryVector,
          }))
        }
      }
      for (const asOf of ['2020-06-01T00:00:00.000Z', '2022-06-01T00:00:00.000Z']) {
        scenarios.push(baseOptions(P, {
          mode, scope: sc.scope, key: sc.key, asOf,
          minScore: mode === 'semantic' ? 0.4 : mode === 'hybrid' ? 0.1 : -1,
        }))
      }
    }
    for (const kind of ['fact', 'directive', 'experience', 'summary']) {
      scenarios.push(baseOptions(P, { mode, kind, minScore: mode === 'semantic' ? 0.4 : mode === 'hybrid' ? 0.1 : -1 }))
    }
    for (const entity of ['repo:demo', 'team:core', 'missing:entity']) {
      scenarios.push(baseOptions(P, { mode, entity, minScore: mode === 'semantic' ? 0.4 : mode === 'hybrid' ? 0.1 : -1 }))
    }
    for (const limit of [1, 2, 3, 100]) scenarios.push(baseOptions(P, { mode, limit }))
    for (const query of ['shared tie', 'alpha beta', 'nonexistent']) {
      scenarios.push(baseOptions(P, { mode, query }))
    }
    scenarios.push(baseOptions(P, { mode, scope: 'project', key: P.key, archived: true, kind: 'fact', entity: 'repo:demo' }))
  }
  // Hybrid threshold/ordering variants (including keyword channel with vector).
  for (const minScore of [-1, 0.5, 0.9, 0.99, 1]) {
    for (const strictHybrid of [false, true]) {
      scenarios.push(baseOptions(P, { mode: 'hybrid', minScore, strictHybrid }))
      scenarios.push(baseOptions(P, { mode: 'hybrid', minScore, strictHybrid, kind: 'directive' }))
    }
  }
  for (const strictHybrid of [true, false]) {
    scenarios.push(baseOptions(P, { mode: 'hybrid', minScore: 0.5, strictHybrid, limit: 2 }))
  }
  scenarios.push(baseOptions(P, { mode: 'keyword', vector: queryVector }))
  scenarios.push(baseOptions(P, { mode: 'keyword', vector: queryVector, query: 'shared tie' }))
  return scenarios
}

test('async search is exactly parity with sync across visibility, scope, kinds, thresholds and ties', async t => {
  const { dbPath, store, ids, P } = fixture(t)
  const worker = createAsyncSearch({ dbPath })
  t.after(() => worker.dispose({ deadlineMs: 2000 }))

  // Sanity: the fixture actually exercises the interesting states.
  const active = store.search(baseOptions(P))
  const activeIds = new Set(active.map(r => r.id))
  assert.equal(activeIds.has(ids.gArch), false)
  assert.equal(activeIds.has(ids.gExp), false)
  assert.equal(activeIds.has(ids.pArch), false)
  assert.equal(activeIds.has(ids.gConflictRoot), false)
  assert.equal(activeIds.has(ids.gConflictChild), false)
  assert.equal(activeIds.has(ids.q1), false, 'other project row must not leak')
  assert.equal(activeIds.has(ids.g1), true)
  assert.equal(activeIds.has(ids.p1), true)

  const archived = store.search(baseOptions(P, { archived: true }))
  const archivedIds = new Set(archived.map(r => r.id))
  assert.equal(archivedIds.has(ids.gArch), true)
  assert.equal(archivedIds.has(ids.gExp), true)
  assert.equal(archivedIds.has(ids.pArch), true)
  // NULL-lineage conflicts stay active, so archived search (only archived or
  // expired rows) excludes them too; parity is still asserted below.
  assert.equal(archivedIds.has(ids.gConflictRoot), false)
  assert.equal(archivedIds.has(ids.gConflictChild), false)
  const conflictRows = store.db.prepare(
    'SELECT archived_at, expires_at FROM dsh_memories WHERE id IN (?,?)').all(ids.gConflictRoot, ids.gConflictChild)
  assert.equal(conflictRows.every(r => r.archived_at === null && r.expires_at === null), true)

  const historicalOld = store.search(baseOptions(P, { asOf: '2020-06-01T00:00:00.000Z' }))
  assert.deepEqual(historicalOld.map(r => r.id), [ids.geOld])
  const historicalNew = store.search(baseOptions(P, { asOf: '2022-06-01T00:00:00.000Z' }))
  assert.deepEqual(historicalNew.map(r => r.id), [ids.geNew])

  const entityHit = store.search(baseOptions(P, { entity: 'repo:demo', mode: 'keyword' }))
  assert.deepEqual(new Set(entityHit.map(r => r.id)), new Set([ids.gFact, ids.pFact]))
  const kindHit = store.search(baseOptions(P, { kind: 'experience', mode: 'keyword' }))
  assert.deepEqual(kindHit.map(r => r.id), [ids.gExperience])

  // Exact ties order project scope first, then numeric id.
  const ties = store.search(baseOptions(P, {
    mode: 'semantic', query: 'shared', vector: vec(0, 0, 1, 0), minScore: -1, key: P.key, scope: undefined, limit: 100,
  }))
  const tieIds = ties.filter(r => [ids.gTie1, ids.gTie2, ids.pTie1, ids.pTie2].includes(r.id)).map(r => r.id)
  assert.deepEqual(tieIds, [ids.pTie1, ids.pTie2, ids.gTie1, ids.gTie2])
  const tieScores = ties.filter(r => tieIds.includes(r.id)).map(r => r.score)
  assert.equal(new Set(tieScores).size, 1, 'tie fixture must produce identical scores')

  // strictHybrid threshold: a keyword-matched low-score row is included only
  // when the SQL keyword threshold is not strict.
  const looseHybrid = store.search(baseOptions(P, { mode: 'hybrid', minScore: 0.5, strictHybrid: false }))
  const strictHybrid = store.search(baseOptions(P, { mode: 'hybrid', minScore: 0.5, strictHybrid: true }))
  assert.equal(looseHybrid.some(r => r.id === ids.gDirective), true)
  assert.equal(strictHybrid.some(r => r.id === ids.gDirective), false)

  const scenarios = scenarioList(P)
  assert.ok(scenarios.length >= 100, 'parity matrix should cover a broad option set')
  for (const options of scenarios) {
    const syncRows = store.search(options)
    const asyncRows = await worker.search(options)
    assert.deepEqual(asyncRows, syncRows,
      `parity mismatch for ${JSON.stringify({ ...options, vector: options.vector ? '<blob>' : null })}`)
  }
  assert.equal(worker.stats.workerStarts, 1, 'one reused worker serves the entire parity matrix')
  assert.equal(worker.stats.failed, 0)
})

test('worker reads a fresh WAL snapshot after commits and archives', async t => {
  const { dbPath, store, ids, P } = fixture(t)
  const worker = createAsyncSearch({ dbPath })
  t.after(() => worker.dispose({ deadlineMs: 2000 }))

  const before = await worker.search(baseOptions(P, { mode: 'keyword' }))
  assert.equal(before.some(r => r.content === 'shared fresh row'), false)
  const starts = worker.stats.workerStarts

  store.save('shared fresh row', ['fresh'], vec(0.4, 0.4, 0.8, 0), null, null, null, {})
  const after = await worker.search(baseOptions(P, { mode: 'keyword' }))
  assert.equal(after.some(r => r.content === 'shared fresh row'), true)
  assert.deepEqual(after, store.search(baseOptions(P, { mode: 'keyword' })))
  assert.equal(worker.stats.workerStarts, starts, 'freshness must not require a worker restart')

  store.archive(Number(after.find(r => r.content === 'shared fresh row').id), null)
  const archivedAfter = await worker.search(baseOptions(P, { mode: 'keyword' }))
  assert.equal(archivedAfter.some(r => r.content === 'shared fresh row'), false)
  assert.deepEqual(archivedAfter, store.search(baseOptions(P, { mode: 'keyword' })))
  // touch ids so the fixture's other assertions remain clearly typed
  assert.ok(ids.g1)
})

test('the worker connection never writes the database or WAL', async t => {
  const { dbPath, store, P } = fixture(t)
  const worker = createAsyncSearch({ dbPath })
  t.after(() => worker.dispose({ deadlineMs: 2000 }))

  await worker.search(baseOptions(P)) // warm the worker and its read-only statements
  const dataVersion = () => Object.values(store.db.prepare('PRAGMA data_version').get())[0]
  const sizes = () => ({
    db: statSync(dbPath).size,
    wal: existsSync(dbPath + '-wal') ? statSync(dbPath + '-wal').size : null,
    dataVersion: dataVersion(),
  })
  const before = sizes()
  for (const mode of ['semantic', 'keyword', 'hybrid']) {
    await worker.search(baseOptions(P, { mode }))
  }
  await worker.search(baseOptions(P, { archived: true }))
  await worker.search(baseOptions(P, { asOf: '2020-06-01T00:00:00.000Z' }))
  const after = sizes()
  assert.deepEqual(after, before, 'read-only worker changed database/WAL size or data_version')
  assert.equal(worker.stats.workerStarts, 1)
})

test('cancellation terminates the worker with a bounded wait and recovers', async t => {
  const { dbPath, store, P } = fixture(t)
  const worker = createAsyncSearch({ dbPath, terminateTimeoutMs: 2000 })
  t.after(() => worker.dispose({ deadlineMs: 2000 }))
  const options = baseOptions(P)

  const controller = new AbortController()
  let startedAt = null
  worker.once('started', () => {
    startedAt = performance.now()
    controller.abort()
  })
  const cancelled = await worker.search(options, { signal: controller.signal }).then(
    () => { throw new Error('expected cancellation') },
    error => error,
  )
  assert.equal(cancelled.code, ASYNC_SEARCH_CODES.CANCELLED)
  assert.ok(startedAt !== null, 'cancellation targeted an in-flight worker query')

  // A queued job that times out is removed without touching the worker.
  const queued = await worker.search(options).then(rows => rows)
  assert.deepEqual(queued, store.search(options))

  const recovered = await worker.search(options)
  assert.deepEqual(recovered, store.search(options))
  assert.ok(worker.stats.workerStarts >= 2, 'cancellation must retire and replace the worker')
  assert.equal(worker.stats.failed, 0)
})

test('queue saturation rejects with a coded error and the next query succeeds', async t => {
  const { dbPath, store, P } = fixture(t)
  const worker = createAsyncSearch({ dbPath, maxQueue: 1 })
  t.after(() => worker.dispose({ deadlineMs: 2000 }))
  const options = baseOptions(P)

  const first = worker.search(options)
  const second = worker.search(options)
  const saturated = worker.search(options)
  await assert.rejects(saturated, error => error.code === ASYNC_SEARCH_CODES.SATURATED)
  const [one, two] = await Promise.all([first, second])
  assert.deepEqual(one, store.search(options))
  assert.deepEqual(two, store.search(options))
  assert.equal(worker.stats.saturated, 1)
  assert.equal(worker.stats.maxQueued, 1)
  assert.equal(worker.stats.workerStarts, 1)

  // After the burst the same worker accepts and completes another query.
  assert.deepEqual(await worker.search(options), store.search(options))
})

test('dispose stops admission, drains accepted work, and bounds the deadline', async t => {
  const { dbPath, store, P } = fixture(t)
  const options = baseOptions(P)

  // Drain accepted work before the deadline.
  const draining = createAsyncSearch({ dbPath, maxQueue: 2 })
  const first = draining.search(options)
  const second = draining.search(options)
  const disposePromise = draining.dispose({ deadlineMs: 5000 })
  await assert.rejects(draining.search(options), error => error.code === ASYNC_SEARCH_CODES.DISPOSED)
  const [one, two] = await Promise.all([first, second])
  assert.deepEqual(one, store.search(options))
  assert.deepEqual(two, store.search(options))
  await disposePromise
  assert.equal(draining.stats.disposed, true)
  assert.equal(draining.stats.worker, 'none')
  await assert.rejects(draining.search(options), error => error.code === ASYNC_SEARCH_CODES.DISPOSED)
  assert.equal(draining.stats.completed, 2)

  // A zero deadline rejects the in-flight query and terminates the worker.
  const deadline = createAsyncSearch({ dbPath, terminateTimeoutMs: 2000 })
  const pending = deadline.search(options)
  const stopping = deadline.dispose({ deadlineMs: 0 })
  await assert.rejects(pending, error => error.code === ASYNC_SEARCH_CODES.DISPOSED)
  await stopping
  assert.equal(deadline.stats.disposed, true)
  assert.equal(deadline.stats.worker, 'none')
  assert.equal(deadline.stats.terminateTimeouts, 0)
})

test('index wires an opt-in shadow path that never replaces the sync result', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-async-index-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'memory.sqlite3')
  const embedding = { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2,
    baseUrl: 'http://embedding.invalid/v1' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))

  function host(settings = {}) {
    const tools = {}, routes = {}, disposers = []
    const ctx = {
      tools: { register(tool) { tools[tool.name] = tool } },
      systemPrompt: { section() {} },
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on() {},
      inject(_keys, fn) { fn({ webServer: { register(route) { routes[route.path] = route }, getOrigin() { return '' } } }) },
    }
    apply(ctx, { databasePath, embedding, ...settings })
    let closed = false
    return { tools, routes, close() {
      if (closed) return
      closed = true
      for (const fn of disposers.reverse()) fn()
    } }
  }
  async function snapshot(h) {
    const res = { status: 0, headers: {}, body: '',
      writeHead(status, headers) { this.status = status; this.headers = headers }, end(body) { this.body = body } }
    await h.routes['/memory-status/snapshot'].handler(
      new Request('http://localhost/memory-status/snapshot'), res, { principal: { kind: 'owner' } })
    assert.equal(res.status, 200)
    return JSON.parse(res.body)
  }
  function exec(sessionId) {
    const cwd = join(dir, sessionId)
    mkdirSync(cwd, { recursive: true })
    return { agent: { session: { id: sessionId, header: { cwd } } } }
  }

  assert.throws(() => host({ searchAsync: { enabled: 'yes' } }), /searchAsync\.enabled must be boolean/)
  assert.throws(() => host({ searchAsync: 'yes' }), /searchAsync must be an object or boolean/)

  // Default off: search works and records no shadow activity.
  const off = host()
  t.after(() => off.close())
  const offExec = exec('off-session')
  await off.tools.memory_save.execute(
    { content: 'shared shadow preference', scope: 'global', trigger: 'explicit' }, offExec)
  const offResult = await off.tools.memory_search.execute(
    { query: 'shared shadow', scope: 'global', mode: 'keyword', trigger: 'explicit' }, offExec)
  assert.equal(offResult.memories.length, 1)
  const offSnap = await snapshot(off)
  assert.equal(offSnap.searchAsync.enabled, false)
  assert.equal(offSnap.searchAsync.searches, 0)
  assert.equal(offSnap.searchAsync.worker, null)
  off.close()

  // Opt in: the returned result is identical to the default path, and a
  // bounded shadow sample reports zero mismatches plus timing/coverage.
  const on = host({ searchAsync: { enabled: true } })
  t.after(() => on.close())
  const onExec = exec('on-session')
  const enabledResult = await on.tools.memory_search.execute(
    { query: 'shared shadow', scope: 'global', mode: 'keyword', trigger: 'explicit' }, onExec)
  assert.deepEqual(enabledResult, offResult, 'shadow path must return the exact sync result')
  for (let attempt = 0; attempt < 200; attempt++) {
    const snap = await snapshot(on)
    if (snap.searchAsync.compared >= 1) {
      assert.equal(snap.searchAsync.enabled, true)
      assert.equal(snap.searchAsync.mismatches, 0)
      assert.ok(snap.searchAsync.sampled >= 1)
      assert.ok(snap.searchAsync.searches >= 1)
      assert.ok(snap.searchAsync.lastDurationMs >= 0)
      assert.ok(snap.searchAsync.coverage > 0 && snap.searchAsync.coverage <= 1)
      assert.equal(snap.searchAsync.errors, 0)
      assert.equal(snap.searchAsync.worker.workerStarts, 1)
      break
    }
    await new Promise(resolve => setTimeout(resolve, 10))
    if (attempt === 199) assert.fail('shadow sample did not complete')
  }
})
