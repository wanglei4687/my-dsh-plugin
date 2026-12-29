import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGraphStore } from '../../dsh-agent-graph/core/store.js'
import { createGraphRuntime } from '../../dsh-agent-graph/core/runtime.js'
import { createTaskKernel } from '../../dsh-agent-graph/core/task-kernel.js'
import { createExecutionPlan } from '../../dsh-agent-graph/core/planning.js'
import {
  createArtifactRetrievalSource,
  createRetrieval,
  createTaskRetrievalSource,
} from '../../dsh-context/retrieval.js'
import { createProjectFileSource } from '../../dsh-context/file-source.js'

test('unified retrieval queries real task, artifact and bounded project-document sources', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-intelligence-sources-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  writeFileSync(join(directory, 'runbook.md'), '# Answer runbook\nUse the verified answer 42.\n')
  writeFileSync(join(directory, 'other.txt'), 'Unrelated notes.\n')
  const store = createGraphStore()
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const runtime = createGraphRuntime({
    store, operations, authorize: () => true,
    artifactContext: { repositoryState: 'commit-a', environment: 'test', authorizationScope: 'owner-a' },
  })
  const tasks = createTaskKernel({ runtime, store, authorize: () => true })
  t.after(() => tasks.close())
  const plan = structuredClone(createExecutionPlan({
    objective: 'Produce a verified answer',
    steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
  }))
  plan.definition.nodes[0].output = { reuse: true }
  const completed = await tasks.run({
    ownerKey: 'owner-a', projectKey: 'project-a', objective: 'Produce a verified answer', plan,
  })
  const resolveScope = trusted => ({ ownerKey: trusted.owner, projectKey: trusted.projectKey })
  const retrieval = createRetrieval({ sources: [
    createTaskRetrievalSource({ service: tasks, resolveScope }),
    createArtifactRetrievalSource({ service: tasks, resolveScope }),
    createProjectFileSource({ resolveRoot: () => directory }),
  ] })
  const trusted = { owner: 'owner-a', projectKey: 'project-a', private: true }
  const combined = await retrieval.retrieve({ query: 'answer', limit: 10 }, trusted)
  assert.ok(combined.results.some(hit => hit.sourceType === 'task' && hit.recoveryReference.id === completed.taskId))
  assert.ok(combined.results.some(hit => hit.sourceType === 'file' && hit.recoveryReference.path === 'runbook.md'))
  assert.ok(combined.results.every(hit => hit.untrusted))

  const exactTask = await retrieval.retrieve({ exactId: completed.taskId, sources: ['tasks'] }, trusted)
  assert.equal(exactTask.results.length, 1)
  assert.equal(exactTask.results[0].recoveryReference.id, completed.taskId)

  const artifactId = completed.artifacts[0].artifactId
  const exactArtifact = await retrieval.retrieve({ exactId: artifactId, sources: ['artifacts'] }, trusted)
  assert.equal(exactArtifact.results.length, 1)
  assert.match(exactArtifact.results[0].excerpt, /42/)
  assert.equal(exactArtifact.results[0].recoveryReference.taskId, completed.taskId)

  const foreign = await retrieval.retrieve({ exactId: completed.taskId, sources: ['tasks'] }, { ...trusted, owner: 'owner-b' })
  assert.deepEqual(foreign.results, [])
  assert.equal(foreign.sources[0].status, 'unavailable')
})
