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
  await assert.rejects(tasks.resume(result.taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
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


test('invalid resume and pause preserve failed and completed task states', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const failed = await tasks.run(request({
    acceptanceCriteria: [{ id: 'answer', description: 'Expected a different answer', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 43 }],
  }))
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.executionStatus, 'SUCCEEDED')
  assert.equal(failed.verificationStatus, 'FAIL')
  const failedRevision = failed.revision
  await assert.rejects(tasks.resume(failed.taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
  await assert.rejects(tasks.pause(failed.taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
  const failedAfter = tasks.inspect(failed.taskId, { ownerKey: 'owner-a' })
  assert.equal(failedAfter.status, 'FAILED')
  assert.equal(failedAfter.executionStatus, 'SUCCEEDED')
  assert.equal(failedAfter.verificationStatus, 'FAIL')
  assert.equal(failedAfter.revision, failedRevision)

  const completed = await tasks.run(request())
  const completedRevision = completed.revision
  await assert.rejects(tasks.pause(completed.taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
  const completedAfter = tasks.inspect(completed.taskId, { ownerKey: 'owner-a' })
  assert.equal(completedAfter.status, 'COMPLETED')
  assert.equal(completedAfter.executionStatus, 'SUCCEEDED')
  assert.equal(completedAfter.revision, completedRevision)
})

test('acceptance failure cannot automatically repeat a successful side effect', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: false, sideEffect: true,
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { submission: 'confirmed' } } },
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request({
    steps: [{ id: 'execute', objective: 'Submit once', type: 'tool', action: 'task.answer', access: 'write', resources: ['external:write'] }],
    policy: { maxReplans: 1 },
    acceptanceCriteria: [{ id: 'acceptance', description: 'Downstream interpretation differs', type: 'required_output', nodeId: 'execute', path: 'submission', expected: 'different' }],
  }))
  assert.equal(result.status, 'BLOCKED')
  assert.equal(result.repairStatus, 'BLOCKED')
  assert.equal(result.failure.category, 'unsafe-repair-replay')
  assert.equal(calls, 1)
  assert.equal(result.attempts.length, 1)
})

test('sequential dispatch stops at exhaustion and every attempt contributes usage and cost', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => {
      calls++
      if (calls === 1) return {
        status: 'FAILED', failure: { category: 'retryable-fixture', retryable: true },
        usage: { total: 20 }, cost: { amount: 2, currency: 'USD' },
      }
      return {
        status: 'SUCCEEDED', structured: { answer: 42 },
        usage: { total: 20 }, cost: { amount: 2, currency: 'USD' },
      }
    },
  }]])
  const retried = kernel({ operations })
  t.after(() => retried.tasks.close())
  const completed = await retried.tasks.run(request({ policy: { maxRetries: 1, maxAttempts: 3 } }))
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.resources.tokens, 40)
  assert.equal(completed.resources.costs.USD.amount, 4)
  assert.equal(completed.attempts.length, 2)

  let sequentialCalls = 0
  const sequential = kernel({ operations: new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => {
      sequentialCalls++
      return { status: 'SUCCEEDED', structured: { answer: 42 }, usage: { total: 20 }, cost: { amount: 2, currency: 'USD' } }
    },
  }]]) })
  t.after(() => sequential.tasks.close())
  const exhausted = await sequential.tasks.run(request({
    steps: [
      { id: 'first', objective: 'First', type: 'tool', action: 'task.answer' },
      { id: 'second', objective: 'Second', type: 'tool', action: 'task.answer' },
    ],
    budget: { maxTokens: 10, maxCost: { amount: 1, currency: 'USD' } },
  }))
  assert.equal(exhausted.status, 'FAILED')
  assert.equal(sequentialCalls, 1)
  assert.equal(exhausted.attempts.length, 1)
  assert.equal(exhausted.nodes.find(node => node.nodeId === 'second').failure.category, 'token-budget-exceeded')
})

test('failed artifacts are rejected and authorized reused references remain listable and readable', async t => {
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
  const failed = await tasks.run(request({
    plan,
    acceptanceCriteria: [{ id: 'wrong', description: 'Reject the producer', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 43 }],
  }))
  assert.equal(failed.status, 'FAILED')
  assert.equal(tasks.artifacts(failed.taskId, { ownerKey: 'owner-a' })[0].publicationState, 'REJECTED')
  const verified = await tasks.run(request({ plan }))
  assert.equal(verified.status, 'COMPLETED')
  assert.equal(calls, 2)
  const reused = await tasks.run(request({ plan }))
  assert.equal(reused.status, 'COMPLETED')
  assert.equal(calls, 2)
  const artifactId = reused.artifacts[0].artifactId
  const listed = tasks.artifacts(reused.taskId, { ownerKey: 'owner-a' })
  assert.equal(listed.length, 1)
  assert.equal(listed[0].artifactId, artifactId)
  assert.equal(listed[0].producerTaskId, verified.taskId)
  assert.equal(listed[0].publicationState, 'REUSABLE')
  const readable = tasks.artifact(reused.taskId, artifactId, { ownerKey: 'owner-a' })
  assert.deepEqual(readable.value, { answer: 42 })
  assert.equal(readable.producerTaskId, verified.taskId)
  assert.throws(() => tasks.artifact(reused.taskId, artifactId, { ownerKey: 'owner-b' }), error => error.code === 'task-not-found')
})

test('final text results are outputs and support bounded owner paging', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', text: 'The actual final answer' }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request())
  assert.equal(result.status, 'COMPLETED')
  assert.equal(result.outputs.execute, 'The actual final answer')
  assert.equal(result.finalOutput.content, 'The actual final answer')
  const page = tasks.result(result.taskId, 'execute', { ownerKey: 'owner-a', offset: 0, limit: 9 })
  assert.equal(page.content, 'The actua')
  assert.equal(page.nextOffset, 9)
  const rest = tasks.result(result.taskId, 'execute', { ownerKey: 'owner-a', offset: page.nextOffset, limit: 100 })
  assert.equal(rest.content, 'l final answer')
  assert.equal(rest.nextOffset, null)
})


test('task-level reconciliation continues after a late UNKNOWN outcome is persisted', async t => {
  let resolveUpstream
  const upstreamResult = new Promise(resolve => { resolveUpstream = resolve })
  const calls = []
  const runtimeAdapter = {
    capabilities: { readOnly: true },
    start(request) {
      calls.push(request.node.id)
      return {
        executionId: `execution-${request.node.id}`,
        result: request.node.id === 'upstream' ? upstreamResult : Promise.resolve({ status: 'SUCCEEDED', text: 'dependent completed' }),
        async dispose() {},
      }
    },
  }
  const graphFixture = fixture({ adapter: runtimeAdapter })
  const tasks = createTaskKernel({ runtime: graphFixture.runtime, store: graphFixture.store, authorize: () => true })
  t.after(() => tasks.close())
  const plan = structuredClone(createExecutionPlan({
    objective: 'Recover late work',
    steps: [
      { id: 'upstream', objective: 'Complete uncertain upstream work', access: 'read_only' },
      { id: 'dependent', objective: 'Continue after reconciliation', access: 'read_only' },
    ],
    policy: { cancellationGraceMs: 0 },
  }))
  plan.definition.nodes[0].timeoutMs = 2
  const uncertain = await tasks.run(request({ plan }))
  assert.equal(uncertain.status, 'UNKNOWN')
  resolveUpstream({ status: 'SUCCEEDED', text: 'late upstream answer' })
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  const settled = tasks.inspect(uncertain.taskId, { ownerKey: 'owner-a' })
  assert.equal(settled.nodes.find(node => node.nodeId === 'upstream').status, 'SUCCEEDED')
  assert.equal(settled.attempts.some(attempt => attempt.status === 'UNKNOWN'), false)
  const recovered = await tasks.reconcile(uncertain.taskId, null, { ownerKey: 'owner-a' })
  assert.equal(recovered.status, 'COMPLETED')
  assert.equal(recovered.outputs.dependent, 'dependent completed')
  assert.deepEqual(calls, ['upstream', 'dependent'])
})


test('empty Agent results require an explicit allowEmpty acceptance contract', async t => {
  const emptyAdapter = adapter(async () => ({ status: 'SUCCEEDED', text: '', blocks: [], availability: 'empty', resultType: 'none' }))
  const graphFixture = fixture({ adapter: emptyAdapter })
  const tasks = createTaskKernel({ runtime: graphFixture.runtime, store: graphFixture.store, authorize: () => true })
  t.after(() => tasks.close())
  const empty = await tasks.run({
    ownerKey: 'owner-a', objective: 'Return an answer',
    steps: [{ id: 'execute', objective: 'Return an answer', access: 'read_only' }],
  })
  assert.equal(empty.status, 'FAILED')
  assert.equal(empty.verificationStatus, 'FAIL')
  assert.equal(empty.failure.category, 'required-output-missing')
  const allowed = await tasks.run({
    ownerKey: 'owner-a', objective: 'Return an optionally empty answer',
    steps: [{ id: 'execute', objective: 'Return an optionally empty answer', access: 'read_only' }],
    acceptanceCriteria: [{ id: 'empty', description: 'Empty is explicitly acceptable', type: 'required_output', nodeId: 'execute', allowEmpty: true }],
  })
  assert.equal(allowed.status, 'COMPLETED')
  assert.equal(allowed.verificationStatus, 'PASS')
})

test('failed write Agents never auto-replay side effects', async t => {
  let calls = 0
  const writeAdapter = adapter(async () => {
    calls++
    throw Object.assign(Error('failed after write'), { code: 'write-failed', retryable: true })
  })
  const graphFixture = fixture({ adapter: writeAdapter })
  const tasks = createTaskKernel({ runtime: graphFixture.runtime, store: graphFixture.store, authorize: () => true })
  t.after(() => tasks.close())
  const result = await tasks.run({
    ownerKey: 'owner-a', objective: 'Modify a file',
    steps: [{ id: 'execute', objective: 'Modify a file', access: 'write', resources: ['repository:write'] }],
    policy: { maxRetries: 2, maxAttempts: 3 },
  })
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'unsafe-operation-retry')
  assert.equal(calls, 1)
  assert.equal(result.attempts.length, 1)
})

test('mixed usage shapes accumulate canonically and reaching the budget prevents completion', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => {
      calls++
      return calls === 1 ? {
        status: 'FAILED', failure: { category: 'retryable', retryable: true }, usage: { total: 20 },
      } : {
        status: 'SUCCEEDED', structured: { answer: 42 }, usage: { input: 10, output: 10 },
      }
    },
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request({
    policy: { maxRetries: 1, maxAttempts: 2 },
    budget: { maxTokens: 40 },
  }))
  assert.equal(result.resources.tokens, 40)
  assert.equal(result.resources.status, 'exhausted')
  assert.equal(result.status, 'FAILED')
  assert.equal(calls, 2)
})

test('post-execution disclosure denial omits content but preserves known consumption', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({
      status: 'SUCCEEDED', structured: { private: 'omitted' },
      usage: { total: 20 }, cost: { amount: 2, currency: 'USD' },
    }),
  }]])
  const graphFixture = fixture({ operations, authorize: event => event.phase !== 'disclosure' })
  const tasks = createTaskKernel({ runtime: graphFixture.runtime, store: graphFixture.store, authorize: () => true })
  t.after(() => tasks.close())
  const result = await tasks.run(request())
  assert.equal(result.status, 'FAILED')
  assert.equal(result.nodes[0].failure.category, 'unauthorized-disclosure')
  assert.equal(result.resources.tokens, 20)
  assert.equal(result.resources.costs.USD.amount, 2)
  assert.doesNotMatch(JSON.stringify(result.nodes[0].result), /omitted/)
})

test('artifact identity enforces owner and project isolation', async t => {
  let calls = 0
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false, version: '1', build: 'test',
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { answer: 42 } } },
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'shared-static-scope' }
  const { tasks } = kernel({ operations, artifactContext })
  t.after(() => tasks.close())
  const plan = structuredClone(createExecutionPlan({
    objective: 'Produce a verified answer',
    steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
  }))
  plan.definition.nodes[0].output = { reuse: true }
  const first = await tasks.run(request({ plan }))
  const otherOwner = await tasks.run(request({ plan, ownerKey: 'owner-b' }))
  const otherProject = await tasks.run(request({ plan, projectKey: 'project-b' }))
  assert.equal(calls, 3)
  assert.notEqual(first.artifacts[0].artifactId, otherOwner.artifacts[0].artifactId)
  assert.notEqual(first.artifacts[0].artifactId, otherProject.artifacts[0].artifactId)
  const repeated = await tasks.run(request({ plan }))
  assert.equal(repeated.status, 'COMPLETED')
  assert.equal(calls, 3)
})

test('owner approval continues a waiting managed task without resume', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { approved: true } }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const plan = structuredClone(createExecutionPlan({
    objective: 'Wait for approval',
    steps: [{ id: 'execute', objective: 'Run after approval', type: 'tool', action: 'task.answer' }],
  }))
  plan.definition.nodes[0].approval = { required: true, reason: 'Owner review' }
  const waiting = await tasks.run(request({ plan }))
  assert.equal(waiting.status, 'WAITING')
  const waitingInspection = tasks.inspect(waiting.taskId, { ownerKey: 'owner-a' })
  assert.equal(waitingInspection.availableActions.approve, true)
  assert.equal(waitingInspection.availableActions.resume, false)
  const approved = await tasks.approve(waiting.taskId, 'execute', { ownerKey: 'owner-a', approved: true })
  assert.equal(approved.status, 'COMPLETED')
  assert.deepEqual(approved.outputs.execute, { approved: true })
})

test('result paging preserves Unicode boundaries and omits the full payload', async t => {
  const operations = new Map([['task.answer', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', text: 'A🙂B中文C' }),
  }]])
  const { tasks } = kernel({ operations })
  t.after(() => tasks.close())
  const result = await tasks.run(request())
  const emoji = tasks.result(result.taskId, 'execute', { ownerKey: 'owner-a', offset: 1, limit: 2 })
  assert.equal(emoji.content, '🙂')
  assert.equal(emoji.nextOffset, 5)
  assert.equal(emoji.text, undefined)
  assert.equal(emoji.structured, undefined)
  assert.equal(emoji.blocks, undefined)
  const rest = tasks.result(result.taskId, 'execute', { ownerKey: 'owner-a', offset: 5, limit: 100 })
  assert.equal(rest.content, 'B中文C')
  assert.doesNotMatch(`${emoji.content}${rest.content}`, /\uFFFD/)
})
