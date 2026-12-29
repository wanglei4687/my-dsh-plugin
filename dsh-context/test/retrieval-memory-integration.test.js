import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledgeService } from '../../dsh-memory/knowledge-service.mjs'
import { openStore } from '../../dsh-memory/storage-sqlite.js'
import { createRetrieval, createMemoryRetrievalSource } from '../retrieval.js'

test('managed experience retrieval uses the owner-global Memory contract without writes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'context-memory-experience-'))
  const path = join(directory, 'memory.sqlite3')
  let store = openStore(path)
  let service = createKnowledgeService({
    store,
    authorize: () => true,
    locality: { storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' },
  })
  const scope = { layer: 'experience', owner: 'owner', ownerKey: 'owner', projectKey: null, taskId: null, sessionId: null }
  const saved = await service.save({ ...scope, content: 'reusable experience' })
  service.dispose()
  store.db.close()

  store = openStore(path)
  service = createKnowledgeService({
    store,
    authorize: () => true,
    locality: { storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' },
  })
  t.after(() => {
    service.dispose()
    store.db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const memory = createMemoryRetrievalSource({ service, resolveScope: async () => scope })
  const before = store.db.prepare('SELECT count(*) AS count FROM dsh_memories').get().count
  const result = await createRetrieval({ sources: [memory] }).retrieve(
    { query: 'reusable experience' },
    { ownerKey: 'owner', projectKey: 'project', taskId: 'task-current', localOnly: true },
  )

  assert.equal(store.db.prepare('SELECT count(*) AS count FROM dsh_memories').get().count, before)
  assert.deepEqual(result.results.map(item => item.recoveryReference.id), [saved.id])
  assert.equal(result.results[0].metadata.layer, 'experience')
  assert.equal(result.results[0].accessScope, 'global')

  const deniedService = createKnowledgeService({
    store,
    authorize: () => false,
    locality: { storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' },
  })
  t.after(() => deniedService.dispose())
  const deniedMemory = createMemoryRetrievalSource({
    id: 'memory-denied', service: deniedService, resolveScope: async () => scope,
  })
  const denied = await createRetrieval({ sources: [deniedMemory] }).retrieve(
    { query: 'reusable experience' }, { ownerKey: 'owner', projectKey: 'project', localOnly: true },
  )
  assert.deepEqual(denied.results, [])
  assert.equal(denied.sources.find(item => item.id === 'memory-denied').status, 'denied')
  assert.equal(denied.sources.find(item => item.id === 'memory-denied').reason, 'ERR_MEMORY_KNOWLEDGE_DENIED')
  assert.equal(store.db.prepare('SELECT count(*) AS count FROM dsh_memories').get().count, before)
})
