import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { createExecutionPlan } from '../core/planning.js'
import { adapter, fixture } from './helpers.js'

function kernel({ operations, store, authorize, artifactContext } = {}) {
  const graph = fixture({ operations, store, artifactContext })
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

test('reported token and cost budgets stop completion and further work', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => {
      calls++
      return {
        status: 'SUCCEEDED', structured: { answer: 42 },
        usage: { input: 10, output: 10, total: 20 },
        cost: { amount: 2, currency: 'USD', estimated: false },
      }
    },
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request({
    budget: { maxTokens: 10, maxCost: { amount: 1, currency: 'USD' } },
  }))
  assert.equal(result.status, 'FAILED')
  assert.equal(result.resources.tokens, 20)
  assert.deepEqual(result.resources.cost, { amount: 2, currency: 'USD' })
  assert.deepEqual(result.resources.exceeded.sort(), ['cost-budget-exceeded', 'token-budget-exceeded'])
  await assert.rejects(tasks.resume(result.taskId, { ownerKey: 'owner-a' }), error => error.code === 'token-budget-exceeded')
  assert.equal(calls, 1)
})

test('missing usage and price remain unknown instead of zero', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request({
    budget: { maxTokens: 100, maxCost: { amount: 1, currency: 'USD' } },
  }))
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.resources.tokens, null)
  assert.equal(result.resources.cost.amount, null)
  assert.equal(result.resources.status, 'unknown')
  assert.equal(result.resources.coverage.tokens.complete, false)
  assert.equal(result.resources.coverage.cost.complete, false)
})

test('managed DAG runs authorized agents concurrently and aggregates their results', async t => {
  const calls = []
  let active = 0
  let peak = 0
  const agentAdapter = adapter(async request => {
    calls.push(request.node.id)
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 10))
    active--
    return { status: 'SUCCEEDED', structured: { finding: request.node.id } }
  })
  const graph = fixture({
    adapter: agentAdapter,
    operations: new Map([['task.aggregate', {
      readOnly: true, sideEffect: false,
      execute: ({ upstream }) => ({ status: 'SUCCEEDED', structured: { complete: true, findings: upstream } }),
    }]]),
  })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  t.after(() => tasks.close())
  const result = await tasks.run(request({
    objective: 'Research two independent topics and combine the findings',
    steps: [
      { id: 'research-a', objective: 'Research topic A', role: 'research', dependsOn: [] },
      { id: 'research-b', objective: 'Research topic B', role: 'research', dependsOn: [] },
      { id: 'aggregate', objective: 'Aggregate findings', type: 'tool', action: 'task.aggregate', dependsOn: ['research-a', 'research-b'] },
    ],
    policy: { maxConcurrency: 2 },
  }))
  assert.equal(result.status, 'COMPLETED')
  assert.equal(peak, 2)
  assert.deepEqual(calls.sort(), ['research-a', 'research-b'])
  assert.equal(result.outputs.aggregate.complete, true)
  assert.ok(result.outputs.aggregate.findings['research-a'])
  assert.ok(result.outputs.aggregate.findings['research-b'])
})

test('managed tasks discover and reuse an exact verified artifact without repeating work', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false, version: '1', build: 'test',
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { answer: 42 } } },
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const { tasks } = kernel({ operations, artifactContext })
  t.after(() => tasks.close())
  const plan = structuredClone(createExecutionPlan({
    objective: 'Produce a verified answer',
    steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
  }))
  plan.definition.nodes[0].output = { reuse: true }
  const first = await tasks.run(request({ plan }))
  const second = await tasks.run(request({ plan }))
  assert.equal(first.status, 'COMPLETED')
  assert.equal(second.status, 'COMPLETED')
  assert.equal(calls, 1)
  assert.equal(first.artifacts[0].artifactId, second.artifacts[0].artifactId)
  assert.ok(second.evidence.events.some(event => event.type === 'artifact.reused'))
  assert.deepEqual(second.outputs.execute, { answer: 42 })
})

test('required skipped or partial acceptance cannot claim completion', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const skipped = await tasks.run(request({
    acceptanceCriteria: [{ id: 'skipped', description: 'Required check was skipped', type: 'test', nodeId: 'execute', skip: true }],
  }))
  assert.equal(skipped.status, 'BLOCKED')
  assert.equal(skipped.verificationStatus, 'PASS')
  const partial = await tasks.run(request({
    acceptanceCriteria: [{ id: 'partial', description: 'Required coverage is partial', type: 'custom', nodeId: 'execute', check: 'partial' }],
  }), { verification: { customChecks: { partial: () => ({ status: 'PARTIAL' }) } } })
  assert.equal(partial.status, 'BLOCKED')
  assert.equal(partial.verificationStatus, 'PARTIAL')
})
