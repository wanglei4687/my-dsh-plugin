import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createKnowledgeService } from '../knowledge-service.mjs'
import { apply } from '../index.js'
import { openStore } from '../storage-sqlite.js'

const allow = () => true
const embedding = Buffer.from(Float32Array.from([1, 1]).buffer)

function fixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-scope-'))
  const store = openStore(join(directory, 'memory.sqlite3'), options)
  const service = createKnowledgeService({ store, authorize: allow, ...options.service })
  t.after(() => {
    service.dispose()
    store.db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return { directory, store, service }
}

function rows(store) {
  return store.db.prepare(`SELECT id, content, archived_at AS archivedAt, pinned
    FROM dsh_memories ORDER BY id`).all()
}

test('authorized owners have independent durable reads, exact recall, history and duplicate content', async t => {
  const { service } = fixture(t)
  const a = { layer: 'project', owner: 'owner-a', projectKey: 'P', sessionId: 'session-a' }
  const b = { layer: 'project', owner: 'owner-b', projectKey: 'P', sessionId: 'session-b' }
  const savedA = await service.save({ ...a, content: 'same owner-scoped decision', kind: 'fact' })
  const savedB = await service.save({ ...b, content: 'same owner-scoped decision', kind: 'fact' })

  assert.notEqual(savedB.id, savedA.id)
  assert.deepEqual((await service.search({ ...a, query: 'owner-scoped' })).map(record => record.id), [savedA.id])
  assert.deepEqual((await service.search({ ...b, query: 'owner-scoped' })).map(record => record.id), [savedB.id])
  assert.deepEqual(await service.recall({ ...b, id: savedA.id }), [])
  assert.deepEqual(await service.history({ ...b, id: savedA.id }), [])
  assert.deepEqual((await service.search({ ...a, sessionId: 'session-b', query: 'owner-scoped' })), [])
})

for (const operation of ['update', 'pin', 'unpin', 'remove']) {
  test(`an authorized owner cannot ${operation} another owner's record`, async t => {
    const { service, store } = fixture(t)
    const a = { layer: 'project', owner: 'owner-a', projectKey: 'P', sessionId: 'session-a' }
    const saved = await service.save({
      ...a,
      content: `protected ${operation} directive`,
      key: `rule.${operation}`,
      value: 'original',
      source: { type: 'explicit', messageId: `message-${operation}` },
    })
    const before = rows(store)
    const request = {
      layer: 'project', owner: 'owner-b', projectKey: 'P', sessionId: 'session-a', id: saved.id,
      ...(operation === 'update' ? { content: 'cross-owner replacement', value: 'replacement' } : {}),
    }

    await assert.rejects(service[operation](request), error => {
      assert.ok(['ERR_MEMORY_KNOWLEDGE_NOT_FOUND', 'ERR_MEMORY_KNOWLEDGE_SCOPE_MISMATCH'].includes(error.code))
      return true
    })
    assert.deepEqual(rows(store), before)
  })
}

test('task identity is durable, tag forgery cannot cross scope, and deduplication is per task', async t => {
  const { service, store } = fixture(t)
  const task1 = { layer: 'task', owner: 'owner-a', projectKey: 'P', taskId: 'task-1', sessionId: 'session-1' }
  const task2 = { ...task1, taskId: 'task-2', sessionId: 'session-2' }
  const otherProject = { ...task1, projectKey: 'Q' }
  const saved1 = await service.save({ ...task1, content: 'equivalent task evidence', tags: ['task:task-2'] })
  const saved2 = await service.save({ ...task2, content: 'equivalent task evidence', tags: ['task:task-1'] })
  const duplicate = await service.save({ ...task1, content: 'equivalent task evidence', tags: ['task:task-2'] })
  const savedOtherProject = await service.save({ ...otherProject, content: 'equivalent task evidence' })

  assert.notEqual(saved1.id, saved2.id)
  assert.notEqual(saved1.id, savedOtherProject.id)
  assert.equal(duplicate.id, saved1.id)
  assert.equal(duplicate.action, 'reused')
  assert.deepEqual((await service.search({ ...task1, query: 'equivalent task' })).map(record => record.id), [saved1.id])
  assert.deepEqual((await service.search({ ...task2, query: 'equivalent task' })).map(record => record.id), [saved2.id])
  assert.deepEqual(await service.recall({ ...task2, id: saved1.id }), [])
  assert.deepEqual(await service.history({ ...task2, id: saved1.id }), [])
  assert.deepEqual((await service.search({ ...task1, sessionId: 'session-2', query: 'equivalent task' })), [])

  const before = rows(store)
  await assert.rejects(service.save({
    ...task2, content: 'cross-task supersession', supersedesId: saved1.id,
  }))
  await assert.rejects(service.update({ ...task2, id: saved1.id, content: 'cross-task replacement' }))
  await assert.rejects(service.remove({ ...task2, id: saved1.id }))
  assert.deepEqual(rows(store), before)

  const persisted = store.db.prepare('SELECT task_id AS taskId, tags FROM dsh_memories WHERE id=?').get(saved1.id)
  assert.equal(persisted.taskId, 'task-1')
  assert.ok(JSON.parse(persisted.tags).includes('task:task-2'))
})

test('working records enforce owner, project, task and session for reads and mutations', async t => {
  const { service } = fixture(t)
  const scope = {
    layer: 'working', owner: 'owner-a', projectKey: 'P', taskId: 'task-1', sessionId: 'session-1',
  }
  const saved = await service.save({ ...scope, content: 'working scope marker' })
  for (const mismatch of [
    { owner: 'owner-b' }, { projectKey: 'Q' }, { taskId: 'task-2' }, { sessionId: 'session-2' },
  ]) {
    const foreign = { ...scope, ...mismatch }
    assert.deepEqual(await service.search({ ...foreign, query: 'working scope' }), [])
    assert.deepEqual(await service.recall({ ...foreign, id: saved.id }), [])
    assert.deepEqual(await service.history({ ...foreign, id: saved.id }), [])
    await assert.rejects(service.update({ ...foreign, id: saved.id, content: 'invalid working update' }))
    await assert.rejects(service.pin({ ...foreign, id: saved.id }))
    await assert.rejects(service.unpin({ ...foreign, id: saved.id }))
    await assert.rejects(service.remove({ ...foreign, id: saved.id }))
  }
  assert.equal((await service.recall({ ...scope, id: saved.id }))[0].content, 'working scope marker')
})

test('experience uses one owner-global contract for direct save and reads', async t => {
  const { service } = fixture(t)
  await assert.rejects(service.save({
    layer: 'experience', owner: 'owner-a', projectKey: 'P', content: 'project experience must not diverge',
  }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_ARGUMENT')
  const saved = await service.save({ layer: 'experience', owner: 'owner-a', content: 'owner-global experience' })
  assert.equal(saved.scope, 'global')
  assert.deepEqual((await service.search({
    layer: 'experience', owner: 'owner-a', query: 'owner-global',
  })).map(record => record.id), [saved.id])
  await assert.rejects(service.search({
    layer: 'experience', owner: 'owner-a', projectKey: 'P', query: 'owner-global',
  }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_ARGUMENT')
  assert.deepEqual(await service.search({ layer: 'experience', owner: 'owner-b', query: 'owner-global' }), [])
})

test('v6 single-owner data migrates to an explicit owner without trusting legacy task tags', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-owner-migration-'))
  const path = join(directory, 'memory.sqlite3')
  let store = openStore(path)
  const project = { key: 'P', path: '/P' }
  const projectSaved = store.save('recoverable project fact', [], embedding, project, 'session-1', null, {
    record: { kind: 'fact', key: 'migration.fact', value: 'retained', pinned: false, pinnedSpecified: false },
  })
  const legacyTask = store.save('legacy task remains quarantined', ['task:legacy-task'], embedding, project, null, null, {
    record: { kind: 'task', key: null, value: null, pinned: false, pinnedSpecified: false },
  })
  const before = store.db.prepare('SELECT id,content,supersedes_id,lineage_id FROM dsh_memories ORDER BY id').all()
  const columns = new Set(store.db.prepare('PRAGMA table_info(dsh_memories)').all().map(column => column.name))
  if (columns.has('owner_key')) {
    store.db.exec(`DROP INDEX IF EXISTS task_content;
      DROP INDEX IF EXISTS memories_owner_scope;
      DROP INDEX IF EXISTS global_content;
      DROP INDEX IF EXISTS project_content;
      ALTER TABLE dsh_memories DROP COLUMN task_id;
      ALTER TABLE dsh_memories DROP COLUMN owner_key;
      CREATE UNIQUE INDEX global_content ON dsh_memories(content) WHERE project_key IS NULL;
      CREATE UNIQUE INDEX project_content ON dsh_memories(project_key,content) WHERE project_key IS NOT NULL;`)
  }
  store.db.exec('PRAGMA user_version=6')
  store.db.close()

  store = openStore(path, { legacyOwner: 'owner-a' })
  const service = createKnowledgeService({ store, authorize: allow })
  t.after(() => {
    service.dispose()
    store.db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 6)
  assert.deepEqual(store.db.prepare('SELECT id,content,supersedes_id,lineage_id FROM dsh_memories ORDER BY id').all(), before)
  assert.deepEqual(store.db.prepare('SELECT DISTINCT owner_key AS owner FROM dsh_memories').all().map(row => row.owner), ['owner-a'])
  assert.equal(store.db.prepare('SELECT task_id AS taskId FROM dsh_memories WHERE id=?').get(legacyTask.id).taskId, null)

  const scope = { layer: 'project', owner: 'owner-a', projectKey: 'P' }
  assert.deepEqual((await service.recall({ ...scope, id: projectSaved.id })).map(record => record.id), [projectSaved.id])
  assert.deepEqual(await service.recall({ ...scope, owner: 'owner-b', id: projectSaved.id }), [])
  assert.deepEqual(await service.recall({
    layer: 'task', owner: 'owner-a', projectKey: 'P', taskId: 'legacy-task', id: legacyTask.id,
  }), [])
})

test('local-only requires local storage and retrieval and never calls an unproven embedding', async t => {
  const unknown = fixture(t)
  const saved = await unknown.service.save({
    layer: 'project', owner: 'owner-a', projectKey: 'P', content: 'private local keyword',
  })
  await assert.rejects(unknown.service.search({
    layer: 'project', owner: 'owner-a', projectKey: 'P', query: 'private local', localOnly: true,
  }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_LOCALITY')

  let calls = 0
  const local = fixture(t, {
    service: {
      locality: { storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' },
      embedQuery: async () => { calls += 1; throw new Error('unproven query embedding called') },
      embedDocument: async () => { calls += 1; throw new Error('unproven document embedding called') },
    },
  })
  const localSaved = await local.service.save({
    layer: 'project', owner: 'owner-a', projectKey: 'P', content: 'private local keyword', localOnly: true,
  })
  assert.ok(localSaved.id)
  const result = await local.service.search({
    layer: 'project', owner: 'owner-a', projectKey: 'P', query: 'private local', mode: 'hybrid', localOnly: true,
  })
  assert.equal(calls, 0)
  assert.equal(result.mode, 'keyword')
  assert.equal(result.fallbackReason, 'embedding-locality-unproven')
  assert.deepEqual(result.map(record => record.id), [localSaved.id])
})


test('legacyOwner binds original Memory tool writes and Knowledge retrieval to one durable owner', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'knowledge-legacy-owner-'))
  const databasePath = join(directory, 'memory.sqlite3')
  const tools = {}
  const disposers = []
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ embedding: [1, 1] }] }))
  apply({
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
    on() {},
    inject(keys, fn) { fn({ webServer: { register() {}, getOrigin() { return '' } } }) },
  }, {
    databasePath,
    legacyOwner: 'owner-a',
    embedding: { provider: 'openai-compatible', model: 'test', revision: '1', dimensions: 2, baseUrl: 'http://embedding.invalid/v1' },
  })
  const projectPath = join(directory, 'project')
  mkdirSync(projectPath)
  const exec = { agent: { session: { id: 'session-a', header: { cwd: projectPath } } } }
  const content = 'shared original and managed decision'
  const saved = await tools.memory_save.execute({ content, scope: 'project', trigger: 'explicit' }, exec)
  const store = openStore(databasePath)
  const persisted = store.db.prepare('SELECT owner_key AS ownerKey, project_key AS projectKey FROM dsh_memories WHERE id=?').get(saved.id)
  assert.equal(persisted.ownerKey, 'owner-a')
  const service = createKnowledgeService({ store, authorize: allow })
  const scope = { layer: 'project', owner: 'owner-a', projectKey: persisted.projectKey, sessionId: 'session-a' }
  const reused = await service.save({ ...scope, content, kind: 'fact' })
  assert.equal(reused.id, saved.id, JSON.stringify({ saved, reused, persisted }))
  assert.equal(reused.action, 'reused')
  const originalSearch = await tools.memory_search.execute({ query: 'shared original', scope: 'project', mode: 'keyword' }, exec)
  assert.deepEqual(originalSearch.memories.map(record => record.id), [saved.id])
  assert.deepEqual((await service.search({ ...scope, query: 'shared original', mode: 'keyword' })).map(record => record.id), [saved.id])
  t.after(() => {
    service.dispose()
    store.db.close()
    for (const dispose of disposers.reverse()) dispose()
    rmSync(directory, { recursive: true, force: true })
  })
})
