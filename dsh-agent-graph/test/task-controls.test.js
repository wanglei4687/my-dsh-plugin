import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTaskRoutes } from '../task-routes.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { createNodeContextPreparer } from '../core/context.js'
import { adapter, fixture } from './helpers.js'

function ownerApi(tasks) {
  const routes = []
  const webServer = { register(route) { routes.push(route); return () => {} } }
  const dispose = registerTaskRoutes({ webServer }, {
    tasks,
    resolveOwnerKey: () => 'owner-a',
    resolveProjectKey: () => 'project-a',
  })
  return {
    dispose,
    async post(path, body) {
      const route = routes.find(candidate => candidate.path === path)
      assert.ok(route, path)
      return route.resource(new Request(`http://localhost${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), { principal: { kind: 'owner', id: 'owner-a' } })
    },
  }
}

function managed(operation) {
  const graph = fixture({ operations: new Map([['fixture.write', operation]]) })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  return { ...graph, tasks }
}

const writeRequest = (policy = {}) => ({
  ownerKey: 'owner-a', projectKey: 'project-a', objective: 'Recover a write',
  steps: [{ id: 'execute', objective: 'Write once', type: 'tool', action: 'fixture.write', access: 'write', resources: ['external:write'] }],
  policy,
})

test('exhausted retry is not advertised and rejection preserves revision', async t => {
  const current = managed({
    readOnly: true, sideEffect: false, safety: 'deterministic',
    execute: () => ({ status: 'FAILED', failure: { category: 'fixture-failure', retryable: true } }),
  })
  t.after(() => current.tasks.close())
  const failed = await current.tasks.run(writeRequest({ maxRetries: 0 }))
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.availableActions.retry, false)
  const before = current.tasks.inspect(failed.taskId, { ownerKey: 'owner-a' })
  await assert.rejects(current.tasks.retry(failed.taskId, { ownerKey: 'owner-a' }), error => error.code === 'retry-exhausted')
  const after = current.tasks.inspect(failed.taskId, { ownerKey: 'owner-a' })
  assert.equal(after.revision, before.revision)
  assert.equal(after.executionStatus, before.executionStatus)
  assert.equal(after.status, before.status)
})

test('write retry requires repository state without mutation and succeeds through owner API', async t => {
  let calls = 0
  const current = managed({
    sideEffect: true, safety: 'idempotent', idempotency: true,
    execute: () => {
      calls++
      return calls === 1
        ? { status: 'FAILED', failure: { category: 'fixture-failure', retryable: false } }
        : { status: 'SUCCEEDED', structured: { receipt: 'accepted' } }
    },
  })
  t.after(() => current.tasks.close())
  const failed = await current.tasks.run(writeRequest({ maxRetries: 1, maxAttempts: 3 }))
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.availableActions.retry, true)
  assert.equal(failed.actionRequirements.retry.repositoryState, true)
  const api = ownerApi(current.tasks)
  t.after(() => api.dispose())
  const missing = await api.post('/intelligence/tasks/retry', { taskId: failed.taskId })
  assert.equal(missing.status, 400)
  assert.match((await missing.json()).error, /repositoryState/)
  const rejected = current.tasks.inspect(failed.taskId, { ownerKey: 'owner-a' })
  assert.equal(rejected.revision, failed.revision)
  assert.equal(rejected.executionStatus, 'FAILED')
  assert.equal(calls, 1)
  const valid = await api.post('/intelligence/tasks/retry', { taskId: failed.taskId, repositoryState: 'fixture-clean-revision' })
  assert.equal(valid.status, 200)
  const completed = (await valid.json()).task
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.outputs.execute.receipt, 'accepted')
  assert.equal(calls, 2)
  assert.equal(current.tasks.inspect(failed.taskId, { ownerKey: 'owner-a' }).availableActions.retry, false)
})

test('deferred restart confirmation is enforced through restart and start HTTP routes', async t => {
  let calls = 0
  const current = managed({
    sideEffect: true, safety: 'irreversible',
    execute: () => { calls++; return { status: 'SUCCEEDED', structured: { receipt: 'accepted' } } },
  })
  t.after(() => current.tasks.close())
  const completed = await current.tasks.run(writeRequest())
  const api = ownerApi(current.tasks)
  t.after(() => api.dispose())
  const deferred = await api.post('/intelligence/tasks/restart', { taskId: completed.taskId, start: false })
  assert.equal(deferred.status, 200)
  const restarted = (await deferred.json()).task
  const immediate = await api.post('/intelligence/tasks/restart', { taskId: completed.taskId, start: true })
  assert.equal(immediate.status, 409)
  const denied = await api.post('/intelligence/tasks/start', { taskId: restarted.taskId })
  assert.equal(denied.status, 409)
  assert.equal(calls, 1)
  const confirmed = await api.post('/intelligence/tasks/start', { taskId: restarted.taskId, confirmReplay: true })
  assert.equal(confirmed.status, 200)
  assert.equal((await confirmed.json()).task.status, 'COMPLETED')
  assert.equal(calls, 2)
})

test('verification-blocked succeeded execution does not advertise illegal cancellation', async t => {
  const current = managed({
    readOnly: true, sideEffect: false, safety: 'deterministic',
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 1 } }),
  })
  t.after(() => current.tasks.close())
  const blocked = await current.tasks.run({
    ownerKey: 'owner-a', objective: 'Verify output',
    steps: [{ id: 'execute', objective: 'Answer', type: 'tool', action: 'fixture.write', access: 'read_only' }],
    acceptanceCriteria: [{ id: 'unknown', description: 'Unknown verification', type: 'custom', custom: 'unavailable' }],
  })
  assert.equal(blocked.executionStatus, 'SUCCEEDED')
  assert.equal(blocked.status, 'BLOCKED')
  assert.equal(blocked.availableActions.cancel, false)
  assert.equal(blocked.availableActions.reverify, true)
  const before = blocked.revision
  await assert.rejects(current.tasks.cancel(blocked.taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
  assert.equal(current.tasks.inspect(blocked.taskId, { ownerKey: 'owner-a' }).revision, before)
})


test('mandatory Context budget failure preserves actionable owner diagnostics without dispatch', async t => {
  let calls = 0
  const graph = fixture({
    adapter: adapter(async () => { calls++; return { status: 'SUCCEEDED', text: 'unexpected' } }),
    prepareContext: createNodeContextPreparer({ maxBytes: 32 }),
  })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  t.after(() => tasks.close())
  const failed = await tasks.run({
    ownerKey: 'owner-a', objective: `Return this mandatory evidence: ${'x'.repeat(512)}`,
    steps: [{ id: 'execute', objective: `Preserve ${'y'.repeat(512)}`, access: 'none' }],
  })
  assert.equal(failed.status, 'FAILED')
  assert.equal(calls, 0)
  assert.equal(failed.failure.category, 'context-budget-exceeded')
  assert.ok(Number.isSafeInteger(failed.failure.details.availableBytes))
  assert.ok(Number.isSafeInteger(failed.failure.details.requiredBytes))
  assert.ok(failed.failure.details.oversizedSections.length > 0)
  assert.ok(failed.failure.details.recoveryAction)
  assert.equal(JSON.stringify(failed.failure).includes('y'.repeat(512)), false)
})


test('missing, malformed, duplicate or extra verifier results cannot complete required acceptance', async t => {
  const responses = [[], [{}],
    [{ criterionId: 'answer', nodeId: 'execute', required: true, status: 'PASS' }, { criterionId: 'answer', nodeId: 'execute', required: true, status: 'PASS' }],
    [{ criterionId: 'other', nodeId: 'execute', required: true, status: 'PASS' }],
  ]
  for (const response of responses) {
    const graph = fixture({ operations: new Map([['fixture.write', {
      readOnly: true, sideEffect: false, execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
    }]]) })
    const tasks = createTaskKernel({
      runtime: graph.runtime, store: graph.store, authorize: () => true,
      verify: async () => response,
    })
    t.after(() => tasks.close())
    const result = await tasks.run({
      ownerKey: 'owner-a', objective: 'Require valid verification',
      steps: [{ id: 'execute', objective: 'Answer', type: 'tool', action: 'fixture.write', access: 'read_only' }],
      acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
    })
    assert.notEqual(result.status, 'COMPLETED')
    assert.equal(result.status, 'BLOCKED')
    assert.equal(result.verificationStatus, 'UNKNOWN')
    assert.equal(result.evidence.verification.results[0].failure.category, 'verification-invalid-result')
  }
})

test('null reconciliation with unresolved work is an intentional 409 without mutation', async t => {
  const current = managed({
    readOnly: true, sideEffect: false,
    execute: () => new Promise(() => {}),
  })
  t.after(() => current.tasks.close())
  const uncertain = await current.tasks.run(writeRequest({ timeoutMs: 5, cancellationGraceMs: 1 }))
  assert.equal(uncertain.status, 'UNKNOWN')
  const api = ownerApi(current.tasks)
  t.after(() => api.dispose())
  const response = await api.post('/intelligence/tasks/reconcile', { taskId: uncertain.taskId })
  assert.equal(response.status, 409)
  const after = current.tasks.inspect(uncertain.taskId, { ownerKey: 'owner-a' })
  assert.equal(after.revision, uncertain.revision)
  assert.equal(after.status, 'UNKNOWN')
})
