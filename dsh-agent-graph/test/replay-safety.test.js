import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { createExecutionPlan } from '../core/planning.js'
import { verifyAcceptance } from '../core/verification.js'
import { fixture } from './helpers.js'

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-replay-r4-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'tasks.db')
}

function request(extra = {}) {
  return {
    ownerKey: 'owner-a',
    projectKey: 'project-a',
    objective: 'Submit one external operation',
    steps: [{ id: 'execute', objective: 'Submit once', type: 'tool', action: 'external.write', access: 'write', resources: ['external:write'] }],
    ...extra,
  }
}

function managed({ store, execute, failVerification = () => false, authorize = () => true }) {
  const graph = fixture({ store, operations: new Map([['external.write', {
    sideEffect: true, safety: 'idempotent', idempotency: true, execute,
  }]]) , authorize })
  const tasks = createTaskKernel({
    runtime: graph.runtime,
    store: graph.store,
    authorize: () => true,
    verify: async (criteria, context) => failVerification()
      ? criteria.map(criterion => ({ criterionId: criterion.id, nodeId: criterion.nodeId, required: true, status: 'FAIL', failure: { category: 'fixture-verification', retryable: false } }))
      : verifyAcceptance(criteria, context),
  })
  return { ...graph, tasks }
}

const criterion = { id: 'receipt', description: 'Receipt is current', type: 'required_output', nodeId: 'execute', path: 'receipt', expected: 'accepted' }

test('legacy successful external writes fail closed after reopen instead of replaying', async t => {
  const path = temporary(t)
  let calls = 0
  let failed = false
  const execute = () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } }
  const first = managed({ store: createGraphStore({ path }), execute, failVerification: () => failed })
  const created = await first.tasks.run(request({ acceptanceCriteria: [criterion], policy: { maxReplans: 2 }, budget: { maxRepairs: 2 } }))
  assert.equal(created.status, 'COMPLETED', JSON.stringify({ failure: created.failure, verification: created.verificationStatus, nodes: created.nodes }))
  await first.tasks.close()
  const legacy = new DatabaseSync(path)
  legacy.prepare('UPDATE attempts SET operation_key = NULL, replay_json = NULL').run()
  legacy.close()

  const second = managed({ store: createGraphStore({ path }), execute, failVerification: () => failed })
  t.after(() => second.tasks.close())
  failed = true
  const rejected = await second.tasks.reverify(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(rejected.status, 'FAILED')
  await assert.rejects(second.tasks.repair(created.taskId, { ownerKey: 'owner-a' }), error =>
    error.code === 'unsafe-repair-replay' && error.message.includes('legacy-operation-identity-unproven'))
  const repaired = second.tasks.inspect(created.taskId, { ownerKey: 'owner-a' })
  assert.equal(repaired.status, 'FAILED')
  assert.equal(repaired.verificationStatus, 'FAIL')
  assert.equal(calls, 1)
  assert.equal(repaired.attempts.length, 1)

  await second.tasks.close()
  const third = managed({ store: createGraphStore({ path }), execute, failVerification: () => failed })
  t.after(() => third.tasks.close())
  await assert.rejects(third.tasks.repair(created.taskId, { ownerKey: 'owner-a' }), error =>
    error.code === 'unsafe-repair-replay' && error.message.includes('legacy-operation-identity-unproven'))
  assert.equal(calls, 1)
})

test('compatible result reuse rechecks disclosure and never bills a second physical execution', async t => {
  let calls = 0
  let failed = false
  let disclose = true
  const current = managed({
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' }, usage: { total: 10 }, cost: { amount: 1, currency: 'USD' } } },
    failVerification: () => failed,
    authorize: event => {
      if (event.phase === 'replan' && disclose) failed = false
      return event.phase !== 'disclosure' || disclose
    },
  })
  t.after(() => current.tasks.close())
  const completed = await current.tasks.run(request({ acceptanceCriteria: [criterion], policy: { maxReplans: 3, maxRetries: 4, maxAttempts: 10 }, budget: { maxTokens: 100, maxCost: { amount: 10, currency: 'USD' }, maxRepairs: 3 } }))
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.resources.tokens, 10)
  failed = true
  await current.tasks.reverify(completed.taskId, { ownerKey: 'owner-a' })
  const reused = await current.tasks.repair(completed.taskId, { ownerKey: 'owner-a' })
  assert.equal(calls, 1)
  assert.equal(reused.status, 'COMPLETED')
  assert.equal(reused.attempts.length, 2, JSON.stringify({ status: reused.status, failure: reused.failure, repairStatus: reused.repairStatus, repairCount: reused.repairCount, verification: reused.verificationStatus }))
  assert.equal(reused.attempts[1].replay.decision, 'reuse-success')
  assert.equal(reused.resources.tokens, 10)
  assert.equal(reused.resources.costs.USD.amount, 1)

  disclose = false
  failed = true
  await current.tasks.reverify(completed.taskId, { ownerKey: 'owner-a' })
  const denied = await current.tasks.repair(completed.taskId, { ownerKey: 'owner-a' })
  assert.equal(calls, 1)
  assert.notEqual(denied.status, 'COMPLETED')
  assert.equal(denied.nodes[0].failure.category, 'unauthorized-disclosure', JSON.stringify({ attempts: denied.attempts.map(attempt => ({ status: attempt.status, failure: attempt.failure, replay: attempt.replay })), failure: denied.failure, repairCount: denied.repairCount }))
  assert.equal(denied.attempts.at(-1).result.structured ?? null, null)
  assert.equal(JSON.stringify(denied.failure).includes('accepted'), false)
})

test('deferred restart retains replay confirmation across reopen and confirms only the intended task', async t => {
  const path = temporary(t)
  let calls = 0
  const make = () => managed({ store: createGraphStore({ path }), execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } } })
  const first = make()
  const original = await first.tasks.run(request())
  assert.equal(original.status, 'COMPLETED')
  const restarted = await first.tasks.restart(original.taskId, { ownerKey: 'owner-a', start: false })
  assert.notEqual(restarted.taskId, original.taskId)
  assert.equal(restarted.status, 'READY')
  assert.equal(restarted.replayConfirmation.required, true)
  assert.equal(restarted.replayConfirmation.confirmed, false)
  const revision = restarted.revision
  await assert.rejects(first.tasks.start(restarted.taskId, { ownerKey: 'owner-a' }), error => error.code === 'restart-confirmation-required')
  assert.equal(first.tasks.inspect(restarted.taskId, { ownerKey: 'owner-a' }).revision, revision)
  await first.tasks.close()

  const second = make()
  t.after(() => second.tasks.close())
  await assert.rejects(second.tasks.start(restarted.taskId, { ownerKey: 'owner-a' }), error => error.code === 'restart-confirmation-required')
  const confirmed = await second.tasks.start(restarted.taskId, { ownerKey: 'owner-a', confirmReplay: true })
  assert.equal(confirmed.status, 'COMPLETED')
  assert.equal(confirmed.replayConfirmation.confirmed, true)
  assert.equal(calls, 2)
  assert.equal(second.tasks.inspect(original.taskId, { ownerKey: 'owner-a' }).status, 'COMPLETED')
})

test('safe read-only restart does not require replay confirmation', async t => {
  let calls = 0
  const graph = fixture({ operations: new Map([['external.write', {
    readOnly: true, sideEffect: false, safety: 'read_only',
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } },
  }]]) })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  t.after(() => tasks.close())
  const original = await tasks.run(request({ steps: [{ id: 'execute', objective: 'Read once', type: 'tool', action: 'external.write', access: 'read_only' }] }))
  const restarted = await tasks.restart(original.taskId, { ownerKey: 'owner-a', start: true })
  assert.equal(restarted.status, 'COMPLETED')
  assert.equal(restarted.replayConfirmation.required, false)
  assert.equal(calls, 2)
})

test('two successive automatic repairs share the accepted current definition', async t => {
  let answer = 0
  const graph = fixture({ operations: new Map([['external.write', {
    readOnly: true, sideEffect: false, safety: 'deterministic',
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: ++answer } }),
  }]]) })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  t.after(() => tasks.close())
  const completed = await tasks.run({
    ownerKey: 'owner-a', objective: 'Produce answer three',
    steps: [{ id: 'execute', objective: 'Produce answer', type: 'tool', action: 'external.write', access: 'read_only' }],
    policy: { maxReplans: 2, maxRetries: 2, maxAttempts: 10 },
    acceptanceCriteria: [{ id: 'answer', description: 'Answer is three', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 3 }],
  })
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.outputs.execute.answer, 3)
  assert.equal(completed.repairCount, 2)
  assert.equal(completed.definition.revision, 3)
  assert.equal(completed.plan.definition.revision, 3)
  assert.equal(completed.attempts.length, 3)
})


test('actual Round 2 SQLite fixture upgrades without repeating its successful write', async t => {
  const path = temporary(t)
  copyFileSync(new URL('./fixtures/round2-idempotent-success.db', import.meta.url), path)
  const legacy = new DatabaseSync(path, { readOnly: true })
  assert.equal(legacy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(legacy.prepare('PRAGMA table_info(attempts)').all().some(column => column.name === 'operation_key'), false)
  legacy.close()
  let calls = 0
  const current = managed({
    store: createGraphStore({ path }),
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } },
    failVerification: () => true,
  })
  t.after(() => current.tasks.close())
  const legacyTask = current.store.listTasks({ ownerKey: 'owner-a' })[0]
  assert.ok(legacyTask)
  const before = current.tasks.inspect(legacyTask.taskId, { ownerKey: 'owner-a' })
  assert.equal(before.status, 'COMPLETED')
  assert.equal(before.attempts[0].operationKey, null)
  assert.equal(current.store.getAttempts(legacyTask.taskId)[0].result.structured.receipt, 'accepted')
  const failed = await current.tasks.reverify(legacyTask.taskId, { ownerKey: 'owner-a' })
  assert.equal(failed.status, 'FAILED')
  await assert.rejects(current.tasks.repair(legacyTask.taskId, { ownerKey: 'owner-a' }), error =>
    error.code === 'unsafe-repair-replay' && error.message.includes('legacy-operation-identity-unproven'))
  assert.equal(calls, 0)
  assert.equal(current.store.listCheckpoints(legacyTask.taskId).length, 0)
  await current.tasks.close()
  const reopened = createGraphStore({ path })
  t.after(() => reopened.close())
  assert.equal(reopened.getTask(legacyTask.taskId).verification.overall, 'FAIL')
  assert.equal(reopened.getAttempts(legacyTask.taskId)[0].result.structured.receipt, 'accepted')
  assert.equal(reopened.getRun(legacyTask.taskId).definition.nodes.length, 1)
})


test('restart preserves historical planning evidence without charging it to the new execution', async t => {
  let calls = 0
  const current = managed({ execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } } })
  t.after(() => current.tasks.close())
  const original = await current.tasks.run(request({
    budget: { maxTokens: 100 },
    planner: async options => ({
      plan: createExecutionPlan({ objective: options.objective, steps: options.steps, policy: options.policy }),
      planningEvidence: { modelAttempted: true, accepted: true, usage: { total: 10 }, cost: { amount: 1, currency: 'USD' } },
    }),
  }))
  assert.equal(original.resources.tokens, 10)
  const restarted = await current.tasks.restart(original.taskId, { ownerKey: 'owner-a', start: false, confirmReplay: true })
  assert.equal(restarted.planningEvidence, null)
  assert.equal(restarted.historicalPlanningEvidence.usage.total, 10)
  assert.equal(restarted.resources.tokens, null)
  const completed = await current.tasks.start(restarted.taskId, { ownerKey: 'owner-a' })
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.resources.tokens, null)
  assert.equal(completed.historicalPlanningEvidence.usage.total, 10)
  assert.equal(calls, 2)
})


test('pause and resume cannot erase an outstanding restart confirmation', async t => {
  const path = temporary(t)
  let calls = 0
  const make = () => managed({ store: createGraphStore({ path }), execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } } })
  const first = make()
  const original = await first.tasks.run(request())
  const restarted = await first.tasks.restart(original.taskId, { ownerKey: 'owner-a', start: false })
  const paused = await first.tasks.pause(restarted.taskId, { ownerKey: 'owner-a' })
  assert.equal(paused.status, 'PAUSED')
  assert.equal(paused.actionRequirements.resume.confirmReplay, true)
  await assert.rejects(first.tasks.resume(restarted.taskId, { ownerKey: 'owner-a' }), error => error.code === 'restart-confirmation-required')
  assert.equal(calls, 1)
  assert.equal(first.tasks.inspect(restarted.taskId, { ownerKey: 'owner-a' }).revision, paused.revision)
  await first.tasks.close()
  const second = make()
  t.after(() => second.tasks.close())
  await assert.rejects(second.tasks.resume(restarted.taskId, { ownerKey: 'owner-a' }), error => error.code === 'restart-confirmation-required')
  const completed = await second.tasks.resume(restarted.taskId, { ownerKey: 'owner-a', confirmReplay: true })
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(calls, 2)
})


test('manual repair rounds preserve accepted definitions across close and reopen', async t => {
  const path = temporary(t)
  let answer = 0
  let manual = false
  let final = false
  const make = () => {
    const store = createGraphStore({ path })
    const graph = fixture({ store, operations: new Map([['external.write', {
      readOnly: true, sideEffect: false, safety: 'deterministic',
      execute: () => ({ status: 'SUCCEEDED', structured: { answer: ++answer } }),
    }]]) })
    const tasks = createTaskKernel({
      runtime: graph.runtime, store, authorize: () => true,
      findRepairScope: (results, definition) => results.some(result => result.status === 'FAIL') && manual &&
        ((definition.revision ?? 1) === 1 || final) ? ['execute'] : [],
    })
    return { ...graph, tasks }
  }
  const request = {
    ownerKey: 'owner-a', objective: 'Repair across reopen',
    steps: [{ id: 'execute', objective: 'Produce answer', type: 'tool', action: 'external.write', access: 'read_only' }],
    policy: { maxReplans: 2, maxRetries: 2, maxAttempts: 10 },
    acceptanceCriteria: [{ id: 'answer', description: 'Answer is three', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 3 }],
  }
  const first = make()
  const initial = await first.tasks.run(request)
  assert.equal(initial.status, 'FAILED')
  assert.equal(initial.outputs.execute.answer, 1)
  await first.tasks.close()

  const second = make()
  manual = true
  const repairedOnce = await second.tasks.repair(initial.taskId, { ownerKey: 'owner-a' })
  assert.equal(repairedOnce.status, 'FAILED')
  assert.equal(repairedOnce.outputs.execute.answer, 2)
  assert.equal(repairedOnce.plan.definition.revision, 2)
  await second.tasks.close()

  const third = make()
  final = true
  t.after(() => third.tasks.close())
  const restored = third.tasks.inspect(initial.taskId, { ownerKey: 'owner-a' })
  assert.equal(restored.plan.definition.revision, 2)
  const completed = await third.tasks.repair(initial.taskId, { ownerKey: 'owner-a' })
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.outputs.execute.answer, 3)
  assert.equal(completed.plan.definition.revision, 3)
  assert.equal(completed.repairCount, 2)
  assert.deepEqual(third.store.getAttempts(initial.taskId).map(attempt => attempt.result.structured.answer), [1, 2, 3])
})
