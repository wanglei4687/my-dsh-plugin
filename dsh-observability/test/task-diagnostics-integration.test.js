import test from 'node:test'
import assert from 'node:assert/strict'
import { createGraphStore } from '../../dsh-agent-graph/core/store.js'
import { createGraphRuntime } from '../../dsh-agent-graph/core/runtime.js'
import { createTaskKernel } from '../../dsh-agent-graph/core/task-kernel.js'
import { TASK_DIAGNOSTICS_SCHEMA, exportTaskDiagnostics } from '../task-diagnostics.js'

test('projects a real IP-01 Task Kernel inspection without reading Graph or Observability stores', async t => {
  const store = createGraphStore()
  let calls = 0
  const operations = new Map([['test.answer', {
    readOnly: true, sideEffect: false,
    execute: () => {
      calls++
      return {
        status: 'SUCCEEDED', structured: { answer: calls > 1 ? 42 : 0 },
        usage: { input: 11, output: 7, total: 18 }, cost: { amount: 0.004, currency: 'USD', estimated: true },
      }
    },
  }]])
  const runtime = createGraphRuntime({ store, operations, authorize: () => true, router: async () => null })
  const tasks = createTaskKernel({ runtime, store, authorize: () => true })
  t.after(() => tasks.close())

  const completed = await tasks.run({
    ownerKey: 'owner-real', projectKey: 'proj-real', sessionId: 'sess-real',
    objective: 'private objective',
    steps: [{ id: 'answer', type: 'tool', action: 'test.answer', objective: 'private node objective' }],
    policy: { maxRetries: 1, maxReplans: 1, maxAttempts: 4 },
    budget: { maxRepairs: 1 },
    acceptanceCriteria: [{ id: 'ans', description: 'answer is 42', type: 'required_output', nodeId: 'answer', path: 'answer', expected: 42 }],
  })

  const exported = exportTaskDiagnostics(completed, { ownerKey: 'owner-real', now: 123_456 })
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(exported.schema, TASK_DIAGNOSTICS_SCHEMA)
  assert.equal(exported.tasks.length, 1)
  const projected = exported.tasks[0]
  assert.equal(projected.taskId, completed.taskId)
  assert.equal(projected.attempts.length, 2)
  assert.equal(projected.repairCount, 1)
  assert.ok(projected.repairs.length >= 1)
  assert.equal(projected.toolMetadata[0].toolName, 'test.answer')
  assert.equal(projected.modelUsage.totals.total, 36)
  assert.equal(projected.cost.amount, 0.008)
  assert.equal(projected.completionEvidence.overall, 'PASS')
  assert.equal(projected.recovery.unknownAttempts, 0)
  assert.ok(!JSON.stringify(exported).includes('private objective'))
  assert.equal(projected.advisoryOnly, true)
  assert.ok(projected.actionHints.some(hint => hint.action === 'inspect' && hint.availability === 'available'))
  assert.ok(!projected.actionHints.some(hint => hint.action === 'resume'))
})

test('explains a real failed Task Kernel inspection cumulatively across failed attempts without executing controls', async t => {
  const store = createGraphStore()
  let calls = 0
  const operations = new Map([['test.fail', {
    readOnly: true, sideEffect: false,
    execute: () => {
      calls++
      return {
        status: 'FAILED', failure: { category: 'provider-timeout', retryable: true, message: 'PRIVATE CANARY' },
        usage: { input: 9, output: 2, total: 11 }, cost: { amount: 0.002, currency: 'USD' },
      }
    },
  }]])
  const runtime = createGraphRuntime({ store, operations, authorize: () => true, router: async () => null })
  const tasks = createTaskKernel({ runtime, store, authorize: () => true })
  t.after(() => tasks.close())

  const failed = await tasks.run({
    ownerKey: 'owner-r2', projectKey: 'proj-r2', objective: 'private goal',
    steps: [{ id: 'work', type: 'tool', action: 'test.fail', objective: 'private step' }],
    policy: { maxRetries: 1, maxReplans: 0, maxAttempts: 4 },
    acceptanceCriteria: [],
  })

  const inspection = tasks.inspect(failed.taskId, { ownerKey: 'owner-r2' })
  const exported = exportTaskDiagnostics(inspection, { ownerKey: 'owner-r2', projectKey: null, now: 99_000 })
  assert.equal(exported.tasks.length, 1)
  const projected = exported.tasks[0]
  assert.equal(projected.status, 'FAILED')
  assert.equal(projected.attempts.length, 2)
  const failedAttempts = projected.attempts.filter(attempt => attempt.status === 'FAILED')
  assert.equal(failedAttempts.length, 2)
  const expectedTokens = failedAttempts.length * 11
  assert.equal(projected.modelUsage.totals.total, 22)
  assert.equal(projected.modelUsage.totals.input, 18)
  assert.equal(projected.modelUsage.byStatus.FAILED.totals.total, expectedTokens)
  assert.equal(projected.cost.amount, Math.round(failedAttempts.length * 0.002 * 1e12) / 1e12)
  assert.equal(projected.cost.currency, 'USD')
  assert.equal(projected.explanations.retries.retryCount, 1)
  assert.equal(projected.explanations.failures.failureCount, 2)
  assert.equal(projected.explanations.costUnavailable.available, true)
  assert.equal(projected.recoveryGuidance.status, 'required')
  assert.ok(projected.actionHints.some(hint => hint.action === 'resume'))
  assert.ok(!JSON.stringify(exported).includes('PRIVATE CANARY'))
  assert.equal(tasks.inspect(failed.taskId, { ownerKey: 'owner-r2' }).status, failed.status)
})
