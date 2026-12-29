import test from 'node:test'
import assert from 'node:assert/strict'
import { createHostModelPlanner } from '../host.js'
import { createExecutionPlan } from '../core/planning.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const flush = () => new Promise(resolve => setImmediate(resolve))

function options(signal) {
  return {
    objective: 'Research the lifecycle and synthesize a verified answer',
    constraints: [],
    acceptanceCriteria: [],
    inputs: {},
    policy: {},
    sessionId: 'session-parent',
    signal,
  }
}

function baseline(value) {
  return createExecutionPlan({
    objective: value.objective,
    steps: [
      { id: 'research', objective: 'Research evidence', dependsOn: [], access: 'none' },
      { id: 'synthesis', objective: 'Synthesize evidence', dependsOn: ['research'], access: 'none' },
    ],
  })
}

function plannerFixture(overrides = {}) {
  const parent = { id: 'parent', session: { id: 'session-parent' } }
  return {
    parent,
    planner: createHostModelPlanner({
      ctx: { subagents: { startActivation: async () => { throw Error('unexpected activation') } } },
      resolveParent: () => parent,
      deterministicFallback: baseline,
      authorize: () => true,
      ...overrides,
    }),
  }
}

test('planner close during parent resolution rejects new work and prevents late activation', async () => {
  const parent = deferred()
  const resolving = deferred()
  let parentSignal
  let activations = 0
  let fallbacks = 0
  const { planner, parent: value } = plannerFixture({
    resolveParent: ({ signal }) => { parentSignal = signal; resolving.resolve(); return parent.promise },
    deterministicFallback: options => { fallbacks++; return baseline(options) },
    ctx: { subagents: { startActivation: async () => { activations++ } } },
  })
  const pending = planner(options())
  await resolving.promise
  const closing = planner.close()
  assert.equal(parentSignal.aborted, true)
  await assert.rejects(planner(options()), error => error.code === 'execution-cancelled')
  assert.equal(fallbacks, 1)
  parent.resolve(value)
  await assert.rejects(pending, error => error.code === 'execution-cancelled')
  await closing
  assert.equal(activations, 0)
})

test('planner close joins routing cancellation without starting a late activation', async () => {
  const route = deferred()
  const routing = deferred()
  let routeSignal
  let activations = 0
  const { planner } = plannerFixture({
    selectPlanningRoute: ({ signal }) => { routeSignal = signal; routing.resolve(); return route.promise },
    ctx: { subagents: { startActivation: async () => { activations++ } } },
  })
  const pending = planner(options())
  await routing.promise
  const closing = planner.close()
  assert.equal(routeSignal.aborted, true)
  route.resolve({ route: { provider: 'local', model: 'planner' }, locality: 'local' })
  await assert.rejects(pending, error => error.code === 'execution-cancelled')
  await closing
  assert.equal(activations, 0)
})

test('planner close joins a pending start and disposes a late activation handle once', async () => {
  const started = deferred()
  const activation = deferred()
  let activationSignal
  let disposals = 0
  const { planner } = plannerFixture({
    ctx: { subagents: { startActivation: ({ signal }) => {
      activationSignal = signal
      started.resolve()
      return activation.promise
    } } },
  })
  const pending = planner(options())
  await started.promise
  const closing = planner.close()
  assert.equal(activationSignal.aborted, true)
  let closed = false
  closing.then(() => { closed = true })
  await flush()
  assert.equal(closed, false)
  activation.resolve({
    childId: 'late-planning-child',
    result: new Promise(() => {}),
    async dispose() { disposals++ },
  })
  await assert.rejects(pending, error => error.code === 'execution-cancelled')
  await closing
  assert.equal(disposals, 1)
  await planner.dispose()
  assert.equal(disposals, 1)
})

test('planner close signals and joins pending activation and disposes its handle once', async () => {
  const started = deferred()
  const disposing = deferred()
  const finishDisposal = deferred()
  const result = deferred()
  let activationSignal
  let disposals = 0
  const { planner, parent } = plannerFixture({
    ctx: { subagents: { startActivation: async ({ signal }) => {
      activationSignal = signal
      started.resolve()
      return {
        childId: 'planning-child',
        result: result.promise,
        async dispose() {
          disposals++
          disposing.resolve()
          await finishDisposal.promise
        },
      }
    } } },
    resolveParent: () => parent,
  })
  const pending = planner(options())
  await started.promise
  const first = planner.close()
  const second = planner.close()
  assert.equal(first, second)
  assert.equal(activationSignal.aborted, true)
  await disposing.promise
  let closed = false
  first.then(() => { closed = true })
  await flush()
  assert.equal(closed, false)
  finishDisposal.resolve()
  await assert.rejects(pending, error => error.code === 'execution-cancelled')
  await first
  assert.equal(disposals, 1)
  result.resolve({ stopReason: 'aborted', output: [] })
  await flush()
  assert.equal(disposals, 1)
})
