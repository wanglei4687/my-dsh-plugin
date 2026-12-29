import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { apply, validateConfig } from '../index.js'
import { embeddingProfiles, getEmbeddingLocality } from '../embedding-profiles.js'
import { createKnowledgeService } from '../knowledge-service.mjs'
import { openStore } from '../storage-sqlite.js'

const allow = () => true
const embedding = Buffer.from(Float32Array.from([1, 1]).buffer)

function temporaryDirectory(t, prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function close(service, store) {
  service?.dispose()
  store?.db.close()
}

test('project decision survives a fresh service, supersedes by a new row and exposes complete history', async t => {
  const directory = temporaryDirectory(t, 'knowledge-reopen-')
  const path = join(directory, 'memory.sqlite3')
  let store = openStore(path)
  let service = createKnowledgeService({ store, authorize: allow })
  t.after(() => close(service, store))
  const scope = { layer: 'project', owner: 'owner', projectKey: 'project-a', projectPath: '/project-a', sessionId: 'session-1' }
  const saved = await service.save({
    ...scope,
    content: 'release decision: retain SQLite storage',
    tags: ['release', 'decision'],
    source: { type: 'explicit', messageId: 'message-1' },
    provenance: { occurrence: { messageId: 'message-1', sessionId: 'session-1', occurredAt: '2026-01-01T00:00:00.000Z' } },
    confidence: 0.85,
    importance: 0.7,
    sensitivity: 'internal',
  })
  assert.equal(saved.action, 'created')
  assert.equal(saved.layer, 'project')
  assert.equal(saved.scope, 'project')
  assert.equal(saved.confidence, 0.85)
  assert.equal(saved.importance, 0.7)
  assert.equal(saved.sensitivity, 'internal')
  assert.equal(saved.untrusted, true)
  assert.equal(saved.relationships.sources.length, 0)
  assert.equal(saved.validity.archivedAt, null)
  close(service, store)

  store = openStore(path)
  service = createKnowledgeService({ store, authorize: allow })
  const recalled = await service.recall({ ...scope, query: 'release decision', mode: 'semantic' })
  assert.equal(recalled.mode, 'keyword')
  assert.equal(recalled.fallback, true)
  assert.equal(recalled.records, recalled)
  assert.deepEqual(recalled.map(record => record.id), [saved.id])
  assert.equal(recalled[0].content, 'release decision: retain SQLite storage')
  assert.equal(recalled[0].provenance.occurrences[0].sourceId, 'message-1')

  const updated = await service.update({
    ...scope,
    id: saved.id,
    content: 'release decision: retain versioned SQLite storage',
    importance: 0.9,
  })
  assert.notEqual(updated.id, saved.id)
  assert.equal(updated.action, 'superseded')
  assert.equal(updated.supersedes, saved.id)
  assert.equal(updated.confidence, 0.85)
  assert.equal(updated.importance, 0.9)
  assert.equal(updated.sensitivity, 'internal')

  const current = await service.search({ ...scope, query: 'release decision' })
  assert.deepEqual(current.map(record => record.id), [updated.id])
  assert.equal(store.get(saved.id, 'other-project'), null)
  assert.deepEqual(store.listHistory(updated.id, 'other-project'), [])
  const history = await service.history({ ...scope, id: updated.id })
  assert.deepEqual(history.map(record => record.content), [
    'release decision: retain SQLite storage',
    'release decision: retain versioned SQLite storage',
  ])
  assert.ok(history[0].validity.archivedAt)
  assert.equal(history[0].provenance.occurrences[0].sourceKind, 'message')
  assert.equal(history[1].validity.archivedAt, null)
  assert.equal(history[1].supersedes, saved.id)
  assert.equal(history[0].access.projectKey, 'project-a')
})

test('five layers stay scoped, working is temporary and owner/disclose denial discloses nothing', async t => {
  const directory = temporaryDirectory(t, 'knowledge-layers-')
  const path = join(directory, 'memory.sqlite3')
  const store = openStore(path)
  let allowed = true
  const phases = []
  const authorize = request => {
    phases.push(`${request.operation}:${request.phase}`)
    return allowed && request.scope.owner === 'owner'
  }
  let service = createKnowledgeService({
    store,
    authorize,
    embedDocument: async () => [1, 1],
    embedQuery: async () => {
      allowed = false
      return [1, 1]
    },
  })
  t.after(() => close(service, store))
  const a = { layer: 'project', owner: 'owner', projectKey: 'A' }
  const b = { layer: 'project', owner: 'owner', projectKey: 'B' }
  const savedA = await service.save({ ...a, content: 'shared project decision A' })
  const savedB = await service.save({ ...b, content: 'shared project decision B' })
  assert.deepEqual((await service.search({ ...a, query: 'shared project', mode: 'keyword' })).map(record => record.id), [savedA.id])
  assert.deepEqual((await service.search({ ...b, query: 'shared project', mode: 'keyword' })).map(record => record.id), [savedB.id])
  assert.deepEqual(await service.history({ ...a, id: savedB.id }), [])
  await assert.rejects(service.search({ ...a, owner: 'other', query: 'shared project', mode: 'keyword' }), error => {
    assert.equal(error.code, 'ERR_MEMORY_KNOWLEDGE_DENIED')
    assert.doesNotMatch(error.message, /shared project decision/)
    return true
  })

  const task = { layer: 'task', owner: 'owner', projectKey: 'A', taskId: 'task-1' }
  const taskSaved = await service.save({ ...task, content: 'task scratch decision' })
  assert.ok(taskSaved.tags.includes('task:task-1'))
  assert.deepEqual((await service.search({ ...task, query: 'task scratch', mode: 'keyword' })).map(record => record.id), [taskSaved.id])
  assert.deepEqual(await service.search({ ...a, query: 'task scratch', mode: 'keyword' }), [])
  const experience = { layer: 'experience', owner: 'owner' }
  const experienceSaved = await service.save({ ...experience, content: 'experience from a failed release' })
  assert.deepEqual((await service.search({ ...experience, query: 'failed release', mode: 'keyword' })).map(record => record.id), [experienceSaved.id])
  const personal = { layer: 'personal', owner: 'owner' }
  const personalSaved = await service.save({ ...personal, content: 'personal preference for concise reports' })
  assert.equal(personalSaved.scope, 'global')
  assert.deepEqual((await service.search({ ...personal, query: 'concise reports', mode: 'keyword' })).map(record => record.id), [personalSaved.id])
  assert.deepEqual(await service.search({ ...personal, query: 'failed release', mode: 'keyword' }), [])

  const durableCount = store.db.prepare('SELECT count(*) AS count FROM dsh_memories').get().count
  const workingScope = { layer: 'working', owner: 'owner', sessionId: 'session-working' }
  const workingSaved = await service.save({ ...workingScope, content: 'temporary working decision' })
  assert.equal(workingSaved.scope, 'session')
  assert.deepEqual((await service.search({ ...workingScope, query: 'temporary' })).map(record => record.id), [workingSaved.id])
  assert.deepEqual(await service.search({ ...workingScope, sessionId: 'another-session', query: 'temporary' }), [])
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM dsh_memories').get().count, durableCount)
  service.dispose()
  service = createKnowledgeService({ store, authorize: allow })
  assert.deepEqual(await service.recall({ ...workingScope, id: workingSaved.id }), [])

  service.dispose()
  service = createKnowledgeService({
    store,
    authorize,
    embedQuery: async () => {
      allowed = false
      return [1, 1]
    },
  })
  allowed = true
  await assert.rejects(service.search({ ...a, query: 'shared project', mode: 'hybrid' }), error => {
    assert.equal(error.code, 'ERR_MEMORY_KNOWLEDGE_DENIED')
    return true
  })
  assert.ok(phases.includes('search:disclose'))
  service.dispose()
  service = createKnowledgeService({ store })
  await assert.rejects(service.search({ ...a, query: 'shared project', mode: 'keyword' }), error => {
    assert.equal(error.code, 'ERR_MEMORY_KNOWLEDGE_AUTH_UNAVAILABLE')
    return true
  })
})

test('v5 migration preserves rows, indexes, FTS and lineage and adds scoped ownership', t => {
  const directory = temporaryDirectory(t, 'knowledge-migration-')
  const path = join(directory, 'memory.sqlite3')
  let store = openStore(path)
  const project = { key: 'P', path: '/P' }
  const record = value => ({ kind: 'fact', key: 'release.decision', value, pinned: false, pinnedSpecified: false })
  const first = store.save('migration release alpha', [], embedding, project, null, null, { record: record('alpha') })
  const second = store.save('migration release beta', [], embedding, project, null, null, { record: record('beta'), supersedesId: first.id })
  const beforeRows = store.db.prepare('SELECT id,project_key,content,supersedes_id,lineage_id FROM dsh_memories ORDER BY id').all()
  const beforeFts = store.db.prepare('SELECT rowid,words,tag_words FROM memory_fts ORDER BY rowid').all()
  store.db.exec(`DROP INDEX IF EXISTS task_content;
    DROP INDEX IF EXISTS memories_owner_scope;
    DROP INDEX IF EXISTS global_content;
    DROP INDEX IF EXISTS project_content;
    ALTER TABLE dsh_memories DROP COLUMN task_id;
    ALTER TABLE dsh_memories DROP COLUMN owner_key;
    CREATE UNIQUE INDEX global_content ON dsh_memories(content) WHERE project_key IS NULL;
    CREATE UNIQUE INDEX project_content ON dsh_memories(project_key,content) WHERE project_key IS NOT NULL;`)
  for (const column of ['confidence', 'importance', 'sensitivity']) store.db.exec(`ALTER TABLE dsh_memories DROP COLUMN ${column}`)
  store.db.exec('PRAGMA user_version=5')
  const beforeIndexes = store.db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all()
  store.db.close()

  store = openStore(path)
  t.after(() => store.db.close())
  assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 6)
  assert.deepEqual(store.db.prepare('SELECT id,project_key,content,supersedes_id,lineage_id FROM dsh_memories ORDER BY id').all(), beforeRows)
  const retainedIndexes = indexes => indexes.filter(index => !['global_content', 'project_content', 'task_content', 'memories_owner_scope'].includes(index.name))
  const afterIndexes = store.db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all()
  assert.deepEqual(retainedIndexes(afterIndexes), retainedIndexes(beforeIndexes))
  assert.match(afterIndexes.find(index => index.name === 'project_content').sql, /owner_key/)
  assert.ok(afterIndexes.some(index => index.name === 'task_content'))
  assert.deepEqual(store.db.prepare('SELECT rowid,words,tag_words FROM memory_fts ORDER BY rowid').all(), beforeFts)
  const columns = store.db.prepare('PRAGMA table_info(dsh_memories)').all()
  for (const [name, type] of [['confidence', 'REAL'], ['importance', 'REAL'], ['sensitivity', 'TEXT'], ['owner_key', 'TEXT'], ['task_id', 'TEXT']]) {
    const column = columns.find(column => column.name === name)
    assert.equal(column.type, type)
    assert.equal(column.notnull, 0)
    if (name === 'owner_key') assert.equal(column.dflt_value, "'legacy'")
    else assert.ok(column.dflt_value == null || column.dflt_value === 'NULL')
  }
  const history = store.listHistory(second.id, 'P')
  assert.deepEqual(history.map(row => row.id), [first.id, second.id])
  assert.ok(history.every(row => row.confidence == null && row.importance == null && row.sensitivity == null))
  const current = store.search({ query: 'migration release', scope: 'project', key: 'P', mode: 'keyword', limit: 10 })
  assert.deepEqual(current.map(row => row.id), [second.id])

  const saved = store.save('metadata values', [], embedding, project, null, null, {
    record: { kind: 'experience', key: null, value: null }, confidence: 0.4, importance: 0.8, sensitivity: 'confidential',
  })
  const projected = store.search({ query: 'metadata', scope: 'project', key: 'P', mode: 'keyword', limit: 10 })
  assert.deepEqual(projected.map(row => [row.id, row.confidence, row.importance, row.sensitivity]), [[saved.id, 0.4, 0.8, 'confidential']])

  const futurePath = join(directory, 'future.sqlite3')
  const future = new DatabaseSync(futurePath)
  future.exec('PRAGMA user_version=7')
  future.close()
  assert.throws(() => openStore(futurePath), /Unsupported memory schema version 7/)
})

test('duplicate, conflict, expiry and pinned writes retain store policy and require pin authorization', async t => {
  const directory = temporaryDirectory(t, 'knowledge-policy-')
  const store = openStore(join(directory, 'memory.sqlite3'))
  let pinAllowed = false
  const service = createKnowledgeService({
    store,
    authorize: request => request.operation === 'pin' || request.operation === 'unpin' ? pinAllowed : true,
  })
  t.after(() => close(service, store))
  const scope = { layer: 'project', owner: 'owner', projectKey: 'P' }
  const saved = await service.save({ ...scope, content: 'keyed release alpha', key: 'release.state', value: 'alpha' })
  const duplicate = await service.save({ ...scope, content: 'keyed release alpha', key: 'release.state', value: 'alpha' })
  assert.equal(duplicate.id, saved.id)
  assert.equal(duplicate.action, 'reused')
  const conflict = await service.save({ ...scope, content: 'keyed release beta', key: 'release.state', value: 'beta' })
  assert.equal(conflict.status, 'conflict')
  assert.deepEqual(conflict.candidates.map(candidate => candidate.id), [saved.id])

  await assert.rejects(service.pin({ ...scope, id: saved.id }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_DENIED')
  assert.equal(store.get(saved.id, 'P', 'owner').pinned, false)
  pinAllowed = true
  assert.equal((await service.pin({ ...scope, id: saved.id })).access.pinned, true)
  pinAllowed = false
  await assert.rejects(service.update({ ...scope, id: saved.id, content: 'keyed release gamma', value: 'gamma' }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_DENIED')
  await assert.rejects(service.remove({ ...scope, id: saved.id }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_DENIED')
  assert.equal(store.get(saved.id, 'P', 'owner').content, 'keyed release alpha')
  pinAllowed = true
  assert.equal((await service.unpin({ ...scope, id: saved.id })).access.pinned, false)

  const expired = await service.save({
    ...scope,
    content: 'expired project decision',
    validity: { expiresAt: '2000-01-01T00:00:00.000Z' },
  })
  assert.deepEqual(await service.search({ ...scope, query: 'expired project', mode: 'keyword' }), [])
  const history = await service.history({ ...scope, id: expired.id })
  assert.equal(history[0].validity.expiresAt, '2000-01-01T00:00:00.000Z')
})

test('plugin composition provides explicit knowledge without changing autoSave or inventing authorization', async t => {
  const directory = temporaryDirectory(t, 'knowledge-compose-')
  const config = {
    databasePath: join(directory, 'memory.sqlite3'),
    embedding: { provider: 'openai-compatible', baseUrl: 'http://embedding.invalid/v1', model: 'fixture', revision: '1', dimensions: 2 },
  }
  assert.equal(validateConfig(config).autoSave, false)
  assert.equal(validateConfig({ ...config, legacyOwner: ' legacy-owner ' }).legacyOwner, 'legacy-owner')
  assert.throws(() => validateConfig({ ...config, legacyOwner: '' }), /legacyOwner/)

  function host(settings = {}) {
    const provided = {}
    const disposers = []
    let closed = false
    const ctx = {
      provide(name, value) { provided[name] = value; return () => { delete provided[name] } },
      tools: { register() {} },
      systemPrompt: { section() {} },
      effect(fn) { const dispose = fn(); if (dispose) disposers.push(dispose) },
      on() {},
      inject() {},
    }
    apply(ctx, { ...config, ...settings })
    return { provided, close() {
      if (closed) return
      closed = true
      for (const dispose of disposers.reverse()) dispose()
    } }
  }

  let hostInstance = host()
  t.after(() => hostInstance.close())
  const scope = { layer: 'working', owner: 'owner', sessionId: 'session' }
  await assert.rejects(hostInstance.provided.memoryKnowledge.search({ ...scope, query: 'temporary' }), error => {
    assert.equal(error.code, 'ERR_MEMORY_KNOWLEDGE_AUTH_UNAVAILABLE')
    return true
  })
  hostInstance.close()

  hostInstance = host({ knowledgeAuthorize: request => request.scope.owner === 'owner' })
  const service = hostInstance.provided.memoryKnowledge
  assert.deepEqual({ ...service.locality }, {
    storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown',
  })
  const saved = await service.save({ ...scope, content: 'temporary composed working record' })
  assert.deepEqual((await service.recall({ ...scope, id: saved.id })).map(record => record.id), [saved.id])
  hostInstance.close()
  await assert.rejects(service.recall({ ...scope, id: saved.id }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_DISPOSED')
})


test('embedding locality is independent and unproven configurations remain unknown', () => {
  const base = { model: 'fixture', dimensions: 2 }
  assert.equal(getEmbeddingLocality({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' }), 'local')
  assert.equal(getEmbeddingLocality({ provider: 'ollama', baseUrl: 'http://localhost:11434/v1' }), 'local')
  assert.equal(getEmbeddingLocality({ provider: 'ollama', baseUrl: 'http://[::1]:11434/v1' }), 'local')
  assert.equal(getEmbeddingLocality({ provider: 'ollama', baseUrl: 'http://ollama.example/v1' }), 'remote')
  assert.equal(getEmbeddingLocality({ provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1' }), 'unknown')
  assert.equal(getEmbeddingLocality({}), 'unknown')
  assert.equal(embeddingProfiles.qwen3.inferenceLocality, 'local')
  assert.equal(validateConfig({ ...base, databasePath: '/tmp/memory-locality.sqlite3', embedding: {
    ...base, provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1',
  } }).embedding.inferenceLocality, 'local')
  assert.equal(validateConfig({ ...base, databasePath: '/tmp/memory-locality.sqlite3', embedding: {
    ...base, provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:8080/v1', revision: '1',
  } }).embedding.inferenceLocality, 'unknown')
})

test('private and local-only knowledge search requires local storage and falls back for unproven embeddings', async t => {
  const directory = temporaryDirectory(t, 'knowledge-locality-')
  const store = openStore(join(directory, 'memory.sqlite3'))
  t.after(() => store.db.close())
  const project = { key: 'P', path: '/P' }
  const saved = store.save('private locality decision', [], embedding, project, null, null, { ownerKey: 'owner' })
  const scope = { layer: 'project', owner: 'owner', projectKey: 'P' }

  const unprovenStore = createKnowledgeService({ store, authorize: allow })
  await assert.rejects(unprovenStore.search({
    ...scope, query: 'private locality', mode: 'keyword', localOnly: true,
  }), error => error.code === 'ERR_MEMORY_KNOWLEDGE_LOCALITY')
  unprovenStore.dispose()

  for (const embeddingLocality of ['unknown', 'remote']) {
    let embeddingCalls = 0
    const locality = {
      storage: 'local', retrieval: 'local', embedding: embeddingLocality, modelInference: embeddingLocality,
    }
    const service = createKnowledgeService({
      store, authorize: allow, locality,
      embedQuery: async () => { embeddingCalls++; throw new Error('remote embedding must not run') },
    })
    const result = await service.search({ ...scope, query: 'private locality', mode: 'hybrid', localOnly: true })
    assert.equal(embeddingCalls, 0)
    assert.equal(result.mode, 'keyword')
    assert.equal(result.fallback, true)
    assert.equal(result.fallbackReason, 'embedding-locality-unproven')
    assert.deepEqual(result.map(record => record.id), [saved.id])
    assert.equal(result[0].retrievalEvidence.mode, 'keyword')
    assert.equal(result[0].retrievalEvidence.fallbackReason, 'embedding-locality-unproven')
    assert.equal(service.locality.storage, 'local')
    assert.equal(service.locality.embedding, embeddingLocality)
    assert.equal(service.disclosureAuthorization, 'begin-disclose')
    const privateResult = await service.search({ ...scope, query: 'private locality', mode: 'semantic', accessScope: 'private' })
    assert.equal(privateResult.mode, 'keyword')
    assert.equal(privateResult.fallback, true)
    assert.equal(embeddingCalls, 0)
    service.dispose()
  }

  let localCalls = 0
  const localService = createKnowledgeService({
    store, authorize: allow,
    locality: { storage: 'local', retrieval: 'local', embedding: 'local', modelInference: 'local' },
    embedQuery: async () => { localCalls++; return [1, 1] },
  })
  const localResult = await localService.search({ ...scope, query: 'private locality', mode: 'hybrid', localOnly: true })
  assert.equal(localCalls, 1)
  assert.equal(localResult.mode, 'hybrid')
  assert.equal(localResult.fallback, false)
  localService.dispose()
})

test('knowledge disclosure revalidates the resolved project after asynchronous embedding', async t => {
  const directory = temporaryDirectory(t, 'knowledge-refresh-')
  const store = openStore(join(directory, 'memory.sqlite3'))
  t.after(() => store.db.close())
  store.save('project scoped decision', [], embedding, { key: 'A', path: '/A' }, null, null)
  const scope = { layer: 'project', owner: 'owner', projectKey: 'A' }
  const phases = []
  let currentProject = 'A'
  const service = createKnowledgeService({
    store,
    authorize: request => { phases.push(`${request.operation}:${request.phase}`); return true },
    locality: { storage: 'local', retrieval: 'local', embedding: 'local', modelInference: 'local' },
    embedQuery: async () => { currentProject = 'B'; return [1, 1] },
  })
  await assert.rejects(service.search({
    ...scope, query: 'project scoped', mode: 'hybrid', localOnly: true,
    refreshScope: async () => ({ ...scope, projectKey: currentProject }),
  }), error => {
    assert.equal(error.code, 'ERR_MEMORY_KNOWLEDGE_STALE')
    assert.doesNotMatch(error.message, /project scoped decision/)
    return true
  })
  assert.deepEqual(phases, ['search:begin'])
  service.dispose()
})
