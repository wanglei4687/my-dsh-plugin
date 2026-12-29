import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { fixture } from './helpers.js'

function kernel({ operations, store, authorize } = {}) {
  const graph = fixture({ operations, store })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: authorize ?? (() => true) })
  return { ...graph, tasks }
}

function request(extra = {}) {
  return {
    ownerKey: 'owner-a',
    projectKey: 'project-a',
    objective: 'Produce a verified answer',
    steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
    ...extra,
  }
}

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-task-kernel-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'tasks.db')
}

test('managed direct task executes, verifies acceptance and exposes inspectable outputs', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const created = await tasks.create(request({
    acceptanceCriteria: [{ id: 'answer', description: 'The answer is exact', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
  }))
  assert.equal(created.status, 'READY')
  const completed = await tasks.start(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.verificationStatus, 'PASS')
  assert.deepEqual(completed.outputs.execute, { answer: 42 })
  assert.equal(completed.progress.ratio, 1)
  assert.equal(completed.attempts.length, 1)
  assert.equal(tasks.inspect(created.taskId, { ownerKey: 'owner-a' }).objective.text, 'Produce a verified answer')
  assert.throws(() => tasks.inspect(created.taskId, { ownerKey: 'owner-b' }), error => error.code === 'task-not-found')
  assert.deepEqual(tasks.list({ ownerKey: 'owner-b' }), [])
})

test('pause stops new dispatch and resume preserves completed work', async t => {
  const calls = []
  let started
  let release
  const firstStarted = new Promise(resolve => { started = resolve })
  const firstRelease = new Promise(resolve => { release = resolve })
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: async ({ node }) => {
      calls.push(node.id)
      if (node.id === 'first') {
        started()
        await firstRelease
      }
      return { status: 'SUCCEEDED', structured: { node: node.id } }
    },
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const created = await tasks.create(request({
    steps: [
      { id: 'first', objective: 'Complete first step', type: 'tool', action: 'task.answer' },
      { id: 'second', objective: 'Complete second step', type: 'tool', action: 'task.answer' },
    ],
  }))
  const running = tasks.start(created.taskId, { ownerKey: 'owner-a' })
  await firstStarted
  const pausing = tasks.pause(created.taskId, { ownerKey: 'owner-a' })
  release()
  const paused = await pausing
  assert.equal(paused.status, 'PAUSED')
  assert.deepEqual(calls, ['first'])
  assert.equal((await running).status, 'PAUSED')
  const resumed = await tasks.resume(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(resumed.status, 'COMPLETED')
  assert.deepEqual(calls, ['first', 'second'])
  assert.equal(resumed.attempts.length, 2)
})

test('failed acceptance repairs only the responsible node and rechecks', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: calls++ === 0 ? 0 : 1 } }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request({
    policy: { maxReplans: 1, maxRetries: 1, maxAttempts: 3 },
    acceptanceCriteria: [{ id: 'answer', description: 'The repaired answer is one', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 1 }],
  }))
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.verificationStatus, 'PASS')
  assert.equal(result.repairCount, 1)
  assert.equal(calls, 2)
  assert.equal(result.attempts.length, 2)
  assert.ok(result.evidence.events.some(event => event.type === 'graph.replanned'))
})

test('task definition, metadata and checkpoints survive store reopen', async t => {
  const path = temporary(t)
  const makeOperations = () => new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const first = kernel({ operations: makeOperations(), store: createGraphStore({ path }) })
  const created = await first.tasks.create(request())
  const checkpoint = first.tasks.checkpoint(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(checkpoint.revision, 2)
  assert.equal(checkpoint.state.revalidate, true)
  await first.tasks.close()

  const second = kernel({ operations: makeOperations(), store: createGraphStore({ path }) })
  t.after(() => second.tasks.close())
  const restored = second.tasks.inspect(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(restored.status, 'READY')
  assert.equal(restored.plan.definition.nodes[0].objective, 'Produce the answer')
  assert.equal(second.tasks.checkpoints(created.taskId, { ownerKey: 'owner-a' }).length, 1)
  const completed = await second.tasks.start(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(completed.status, 'COMPLETED')
  assert.deepEqual(completed.outputs.execute, { answer: 42 })
})

test('unknown execution requires exact reconciliation and never replays the operation', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => { calls++; return new Promise(() => {}) },
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const created = await tasks.create(request({
    policy: { timeoutMs: 5, cancellationGraceMs: 1 },
    acceptanceCriteria: [{ id: 'answer', description: 'Owner confirms the answer', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
  }))
  const uncertain = await tasks.start(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(uncertain.status, 'UNKNOWN')
  assert.equal(calls, 1)
  await assert.rejects(tasks.resume(created.taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
  const target = uncertain.nodes[0]
  const attempt = uncertain.attempts[0]
  const reconciled = await tasks.reconcile(created.taskId, 'execute', {
    ownerKey: 'owner-a',
    nodeRunId: target.nodeRunId,
    attemptId: attempt.attemptId,
    outcome: { status: 'SUCCEEDED', structured: { answer: 42 } },
  })
  assert.equal(reconciled.status, 'COMPLETED')
  assert.equal(reconciled.verificationStatus, 'PASS')
  assert.equal(calls, 1)
  assert.equal(reconciled.attempts.length, 1)
})
