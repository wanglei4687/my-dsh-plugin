import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../../dsh-memory/storage-sqlite.js'
import { createKnowledgeService } from '../../dsh-memory/knowledge-service.mjs'
import { buildContextBundle } from '../../dsh-context/bundle.js'
import { createMemoryRetrievalSource, createRetrieval } from '../../dsh-context/retrieval.js'

test('cross-session project knowledge flows through unified retrieval into a bounded context bundle', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-intelligence-knowledge-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'memory.db')
  const scope = { layer: 'project', owner: 'owner-a', projectKey: 'project-a', projectPath: '/disposable/project-a' }
  const firstStore = openStore(path)
  const first = createKnowledgeService({ store: firstStore, authorize: () => true })
  const saved = await first.save({
    ...scope,
    content: 'The deployment color is blue.',
    tags: ['decision', 'deployment'],
    importance: 0.9,
    confidence: 1,
    sensitivity: 'internal',
    source: 'explicit-user',
  })
  first.dispose()
  firstStore.db.close()

  const freshStore = openStore(path)
  t.after(() => freshStore.db.close())
  const fresh = createKnowledgeService({ store: freshStore, authorize: () => true })
  t.after(() => fresh.dispose())
  const source = createMemoryRetrievalSource({
    service: fresh,
    resolveScope: trusted => ({ layer: 'project', owner: trusted.owner, projectKey: trusted.projectKey, projectPath: '/disposable/project-a' }),
  })
  const retrieval = createRetrieval({ sources: [source] })
  const trusted = { private: true, owner: 'owner-a', projectKey: 'project-a' }
  const before = await retrieval.retrieve({ query: 'deployment color', limit: 5 }, trusted)
  assert.equal(before.results.length, 1)
  assert.match(before.results[0].excerpt, /blue/)
  assert.equal(before.results[0].sourceType, 'memory')
  assert.equal(before.results[0].untrusted, true)

  const updated = await fresh.update({
    ...scope,
    id: saved.id,
    content: 'The deployment color is green.',
  })
  assert.notEqual(updated.id, saved.id)
  const after = await retrieval.retrieve({ query: 'deployment color', limit: 5 }, trusted)
  assert.equal(after.results.length, 1)
  assert.match(after.results[0].excerpt, /green/)
  assert.doesNotMatch(after.results[0].excerpt, /blue/)
  const history = await fresh.history({ ...scope, id: updated.id })
  assert.equal(history.length, 2)

  const bundle = buildContextBundle({
    id: 'research-context',
    objective: 'Report the current deployment color',
    scope: 'project-a',
    acceptanceCriteria: ['Use the current project decision'],
    candidates: after.results.map(hit => ({
      id: hit.sourceId,
      sourceType: 'memory',
      content: hit.excerpt,
      sourceRef: `memory://${hit.sourceId}`,
      recoveryRef: hit.recoveryReference.id,
      scope: 'project-a',
      updatedAt: new Date().toISOString(),
    })),
    budget: { contextWindow: 2000, reservedOutput: 400 },
  })
  assert.equal(bundle.items.length, 1)
  assert.match(bundle.items[0].excerpt, /green/)
  assert.equal(bundle.items[0].canInstruct, false)
  assert.ok(bundle.items[0].recoveryRef)
  assert.ok(bundle.budget.usedTokens > 0)
})
