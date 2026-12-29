import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { createExecutionPlan } from '../core/planning.js'
import { verifyAcceptance } from '../core/verification.js'
import { fixture } from './helpers.js'

test('replaced Artifact generations stay readable but never regain reuse eligibility', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-artifact-r4-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'tasks.db')
  let reject = true
  let disclose = true
  const make = () => {
    const store = createGraphStore({ path })
    const graph = fixture({
      store,
      operations: new Map([['task.answer', {
        readOnly: true, sideEffect: false, version: '1', build: 'test',
        execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 }, usage: { total: 10 }, cost: { amount: 1, currency: 'USD' } }),
      }]]),
      artifactContext: { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' },
    })
    const tasks = createTaskKernel({
      runtime: graph.runtime, store: graph.store,
      authorize: event => event.phase !== 'artifact-disclose' || disclose,
      verify: async (criteria, context) => reject
        ? criteria.map(criterion => ({ criterionId: criterion.id, nodeId: criterion.nodeId, required: true, status: 'FAIL', failure: { category: 'fixture-rejected', retryable: false } }))
        : verifyAcceptance(criteria, context),
    })
    return { ...graph, tasks }
  }
  const plan = structuredClone(createExecutionPlan({
    objective: 'Produce an artifact',
    steps: [{ id: 'execute', objective: 'Produce answer', type: 'tool', action: 'task.answer', access: 'read_only' }],
  }))
  plan.definition.nodes[0].output = { reuse: true }
  const request = {
    ownerKey: 'owner-a', projectKey: 'project-a', objective: 'Produce an artifact', plan,
    budget: { maxTokens: 100, maxCost: { amount: 10, currency: 'USD' } },
    acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
  }
  const first = make()
  const failed = await first.tasks.run(request)
  assert.equal(failed.status, 'FAILED')
  const oldId = failed.artifacts[0].artifactId
  reject = false
  const replacement = await first.tasks.run(request)
  assert.equal(replacement.status, 'COMPLETED')
  const currentId = replacement.artifacts[0].artifactId
  assert.notEqual(currentId, oldId)
  assert.equal(first.tasks.artifacts(replacement.taskId, { ownerKey: 'owner-a' })[0].reusable, true)
  const reused = await first.tasks.run(request)
  assert.equal(reused.status, 'COMPLETED')
  assert.equal(reused.attempts[0].result.physicalExecution, false)
  assert.equal(reused.attempts[0].result.usage, null)
  assert.equal(reused.resources.tokens, 0)
  assert.equal(reused.resources.coverage.tokens.totalAttempts, 0)
  assert.equal(reused.resources.coverage.tokens.complete, true)
  const reverified = await first.tasks.reverify(failed.taskId, { ownerKey: 'owner-a' })
  assert.equal(reverified.status, 'COMPLETED')
  const historical = first.tasks.artifact(failed.taskId, oldId, { ownerKey: 'owner-a' })
  assert.equal(historical.historicalPublicationState, 'REPLACED')
  assert.equal(historical.publicationState, 'REPLACED')
  assert.equal(historical.reusable, false)
  assert.deepEqual(historical.value, { answer: 42 })
  await first.tasks.close()

  const reopened = make()
  t.after(() => reopened.tasks.close())
  const restored = reopened.tasks.artifact(failed.taskId, oldId, { ownerKey: 'owner-a' })
  assert.equal(restored.reusable, false)
  assert.equal(restored.historicalPublicationState, 'REPLACED')
  assert.deepEqual(restored.value, { answer: 42 })
  disclose = false
  assert.throws(() => reopened.tasks.artifact(failed.taskId, oldId, { ownerKey: 'owner-a' }), error => error.code === 'unauthorized-task')
  assert.deepEqual(reopened.tasks.artifacts(failed.taskId, { ownerKey: 'owner-a' }), [])
  disclose = true
  assert.equal(reopened.tasks.artifact(replacement.taskId, currentId, { ownerKey: 'owner-a' }).reusable, true)
})
