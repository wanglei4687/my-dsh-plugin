import assert from 'node:assert/strict'
import test from 'node:test'
import { projectTaskEfficiency } from './helpers/task-efficiency.js'

const requested = { provider: 'synthetic', model: 'requested' }
const selected = { provider: 'synthetic', model: 'selected' }
const actual = { provider: 'synthetic', model: 'reported' }
const versions = { task: 'read-only-diff-review', registry: 'registry-v1', template: 'en-v1', profile: 'profile-v1', override: null, contract: 'review-v1' }
const scope = { owner: 'owner-a', profile: 'profile-a', sid: 'session-a', version: 4 }
const grant = { kind: 'owner', allowed: true, scope }
const charge = { amount: 0, currency: 'USD', source: 'provider' }
const usage = (input = 100, output = 10, reasoning = 5, cacheRead = 0) => ({ input, output, reasoning, cacheRead })
const attempt = (seq, patch = {}) => ({ seq, scope, owned: true, kind: 'model', patch: {
  requested, reported: actual, status: 'completed', cost: charge, usage: usage(), ...patch,
} })
const metadata = seq => ({ seq, scope, owned: true, value: { ...versions, reason: 'profile', selected } })
const task = (workId, value = {}) => ({ workId, scope, owned: true, value: {
  taskType: 'review', component: 'component-prompt-v1', contextProfile: 'task-specific', effort: 'low', outcome: 'completed',
  acceptance: 'passed', firstPassSuccess: false, retries: 0, toolCalls: 4, toolFailures: 0,
  repeatedReads: 1, handoffBytes: 900, latencyMs: 120, ...value,
} })
const link = (seq, workId) => ({ seq, workId, scope, owned: true })
const project = config => projectTaskEfficiency({
  scope, admitted: grant, current: grant,
  catalog: { versions: [versions], endpoints: [requested, selected, actual] },
  attempts: [], metadata: [], ...config,
})

test('completed task outcome is separate from attempts and duplicate deliveries do not inflate metrics', () => {
  const first = attempt(1, { status: 'error', usage: usage(100, 10, 5, 0) })
  const second = attempt(2, { cost: undefined, usage: usage(200, 20, 10, 50) })
  const finalTask = task('work-a', { retries: 1, toolFailures: 2 })
  const report = project({
    attempts: [first, second, second], metadata: [metadata(1), metadata(2)],
    tasks: [finalTask, finalTask], links: [link(1, 'work-a'), link(2, 'work-a'), link(2, 'work-a')],
  })
  assert.equal(report.decision, 'ok')
  assert.equal(report.tasks.length, 1)
  const row = report.tasks[0]
  assert.deepEqual([row.outcome, row.acceptance, row.retries, row.toolFailures], ['completed', 'passed', 1, 2])
  assert.deepEqual([row.component, row.firstPassSuccess, row.toolCalls, row.repeatedReads, row.handoffBytes, row.latencyMs],
    ['component-prompt-v1', false, 4, 1, 900, 120])
  assert.deepEqual(row.attempts.map(attempt => attempt.outcome), ['error', 'completed'])
  assert.deepEqual(row.attempts[0].requested, requested)
  assert.deepEqual(row.attempts[0].selected, selected)
  assert.deepEqual(row.attempts[0].actual, actual)
  assert.equal(row.attempts[0].template, 'en-v1')
  assert.deepEqual(row.costCoverage, { priced: 1, unpriced: 1, conflict: 0 })
  assert.deepEqual(row.usage.input, { knownTokens: 300, knownAttempts: 2, unknownAttempts: 0 })
  assert.deepEqual(row.usage.output, { knownTokens: 30, knownAttempts: 2, unknownAttempts: 0 })
  assert.deepEqual(row.usage.reasoning, { knownTokens: 15, knownAttempts: 2, unknownAttempts: 0 })
  assert.deepEqual(row.usage.cacheRead, { knownTokens: 50, knownAttempts: 2, unknownAttempts: 0 })
  assert.deepEqual([report.coverage.taskDuplicates, report.coverage.linkDuplicates, report.attemptCoverage.attemptDuplicates], [1, 1, 1])
})

test('owner denial happens before task or link evidence is read', () => {
  const poison = new Proxy([], { get() { assert.fail('denied request read task evidence') } })
  for (const current of [undefined, { ...grant, kind: 'guest' }, { ...grant, allowed: false },
    { ...grant, scope: { ...scope, owner: 'owner-b' } }]) {
    assert.deepEqual(project({ current, tasks: poison, links: poison }), { decision: 'deny' })
  }
})

test('missing token and price coverage stays unknown rather than zero', () => {
  const report = project({
    attempts: [attempt(1, { cost: undefined, usage: { input: null, output: null, reasoning: null, cacheRead: null } })],
    metadata: [metadata(1)], tasks: [task('work-a', {
      component: null, firstPassSuccess: null, toolCalls: null, repeatedReads: null, handoffBytes: null, latencyMs: null,
    })], links: [link(1, 'work-a')],
  })
  const row = report.tasks[0]
  assert.deepEqual(row.costCoverage, { priced: 0, unpriced: 1, conflict: 0 })
  assert.deepEqual([row.component, row.firstPassSuccess, row.toolCalls, row.repeatedReads, row.handoffBytes, row.latencyMs],
    [null, null, null, null, null, null])
  for (const field of ['input', 'output', 'reasoning', 'cacheRead']) {
    assert.deepEqual(row.usage[field], { knownTokens: 0, knownAttempts: 0, unknownAttempts: 1 })
  }
})

test('conflicting tasks, links, attempts and usage cannot inflate captured measurements', () => {
  const conflict = project({
    attempts: [attempt(1)], metadata: [metadata(1)],
    tasks: [task('work-a'), task('work-a', { acceptance: 'failed' })], links: [link(1, 'work-a')],
  })
  assert.deepEqual(conflict.tasks, [{ workId: 'work-a', state: 'conflict' }])
  assert.equal(conflict.coverage.conflictTasks, 1)

  const linked = project({
    attempts: [attempt(1)], metadata: [metadata(1)],
    tasks: [task('work-a'), task('work-b')], links: [link(1, 'work-a'), link(1, 'work-b')],
  })
  assert.equal(linked.coverage.conflictLinks, 1)
  assert.equal(linked.coverage.unlinkedAttempts, 1)
  assert.ok(linked.tasks.every(row => row.attempts.length === 0))

  const usageConflict = project({
    attempts: [attempt(1, { usage: usage(100) }), attempt(1, { usage: usage(200) })],
    metadata: [metadata(1)], tasks: [task('work-a')], links: [link(1, 'work-a')],
  })
  assert.equal(usageConflict.coverage.usageConflicts, 1)
  assert.deepEqual(usageConflict.tasks[0].usage.input, { knownTokens: 0, knownAttempts: 0, unknownAttempts: 1 })

  const attemptConflict = project({
    attempts: [attempt(1), attempt(1, { cost: { ...charge, amount: 2 } })],
    metadata: [metadata(1)], tasks: [task('work-a')], links: [link(1, 'work-a')],
  })
  assert.deepEqual(attemptConflict.tasks[0].costCoverage, { priced: 0, unpriced: 0, conflict: 1 })
  assert.equal(attemptConflict.tasks[0].usage.input.knownAttempts, 0)
})

test('foreign, invalid, oversized and content-canary inputs stay bounded and optional absence is nonblocking', () => {
  const canary = 'PRIVATE_CANARY'
  const foreign = { ...task('foreign'), scope: { ...scope, owner: 'owner-b' } }
  const invalid = task('invalid')
  invalid.value.rawPrompt = canary
  const report = project({ tasks: [foreign, invalid], links: [] })
  assert.equal(report.decision, 'ok')
  assert.deepEqual(report.tasks, [])
  assert.equal(report.coverage.invalidTasks, 1)
  assert.equal(JSON.stringify(report).includes(canary), false)
  assert.deepEqual(project({ tasks: Array(257).fill(task('work-a')) }), { decision: 'unavailable' })
  assert.deepEqual(project({ links: Array(1025).fill(link(1, 'work-a')) }), { decision: 'unavailable' })
})

test('independent work IDs retain separate attempts, outcomes and usage', () => {
  const report = project({
    attempts: [attempt(1, { usage: usage(100) }), attempt(2, { usage: usage(200) })],
    metadata: [metadata(1), metadata(2)],
    tasks: [task('work-b', { outcome: 'aborted', acceptance: 'unverified' }), task('work-a')],
    links: [link(1, 'work-a'), link(2, 'work-b')],
  })
  assert.deepEqual(report.tasks.map(row => row.workId), ['work-a', 'work-b'])
  assert.equal(report.tasks[0].usage.input.knownTokens, 100)
  assert.equal(report.tasks[1].usage.input.knownTokens, 200)
  assert.deepEqual([report.tasks[1].outcome, report.tasks[1].acceptance], ['aborted', 'unverified'])
})
