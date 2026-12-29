import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createGraphStore } from '../core/store.js'
import { validateGraph } from '../core/validation.js'
import { agent, adapter, fixture, graph, tool } from './helpers.js'

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-recovery-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'graph.db')
}

test('checkpoint recovery preserves compatible completed work across store reopen', async t => {
  const path = temporary(t)
  const calls = []
  let fail = true
  const makeAdapter = () => adapter(async request => {
    calls.push(request.node.id)
    if (request.node.id === 'implement' && fail) throw Object.assign(Error('interrupted implementation'), { retryable: false })
    return { status: 'SUCCEEDED', structured: { node: request.node.id } }
  })
  const definition = graph([
    agent('explore'),
    agent('implement', { dependsOn: ['explore'] }),
    agent('review', { dependsOn: ['implement'] }),
  ], { maxRetries: 1 })
  const first = fixture({ store: createGraphStore({ path }), adapter: makeAdapter() })
  const failed = await first.runtime.run(definition)
  assert.equal(failed.status, 'FAILED')
  first.runtime.close()

  fail = false
  const second = fixture({ store: createGraphStore({ path }), adapter: makeAdapter() })
  t.after(() => second.runtime.close())
  await assert.rejects(second.runtime.recover(failed.graphRunId), error => error.code === 'definition-required')
  const recovered = await second.runtime.recover(failed.graphRunId, { definition })
  assert.equal(recovered.status, 'SUCCEEDED')
  assert.equal(calls.filter(id => id === 'explore').length, 1)
  assert.equal(calls.filter(id => id === 'implement').length, 2)
  assert.equal(calls.filter(id => id === 'review').length, 1)
  assert.equal(recovered.attempts.length, 4)
  assert.deepEqual(recovered.attempts.filter(attempt => attempt.nodeId === 'implement').map(attempt => attempt.attemptNumber).sort((a, b) => a - b), [1, 2])
  assert.equal(recovered.nodes.find(node => node.nodeId === 'implement').attemptCount, 2)
  assert.ok(recovered.events.some(event => event.type === 'graph.started'))
})

test('unknown outcomes wait for reconciliation and are never blindly replayed', async t => {
  const path = temporary(t)
  let calls = 0
  const definition = graph([
    agent('uncertain', { timeoutMs: 5 }),
    agent('dependent', { dependsOn: ['uncertain'] }),
  ], { cancellationGraceMs: 1 })
  const first = fixture({ store: createGraphStore({ path }), adapter: adapter(async () => { calls++; return new Promise(() => {}) }) })
  const uncertain = await first.runtime.run(definition)
  assert.equal(uncertain.status, 'UNKNOWN')
  first.runtime.close()

  const second = fixture({ store: createGraphStore({ path }), adapter: adapter(async request => { calls++; return { status: 'SUCCEEDED', text: request.node.id } }) })
  t.after(() => second.runtime.close())
  const before = second.runtime.inspect(uncertain.graphRunId)
  await assert.rejects(second.runtime.recover(uncertain.graphRunId, { definition }), error => error.code === 'reconciliation-required')
  assert.deepEqual(second.runtime.inspect(uncertain.graphRunId), before)
  assert.equal(calls, 1)
  await assert.rejects(second.runtime.approve(uncertain.graphRunId, 'uncertain'), error => error.code === 'reconciliation-required')
  assert.equal(calls, 1)
  const reconciled = await second.runtime.reconcile(uncertain.graphRunId, 'uncertain', {
    definition,
    nodeRunId: uncertain.nodes.find(node => node.nodeId === 'uncertain').nodeRunId,
    attemptId: uncertain.attempts.find(attempt => attempt.nodeId === 'uncertain').attemptId,
    outcome: { status: 'SUCCEEDED', structured: { confirmed: true }, resultRef: 'owner-verified-result' },
  })
  assert.equal(reconciled.status, 'SUCCEEDED')
  assert.equal(calls, 2)
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'uncertain').result.resultRef, 'owner-verified-result')
})

test('recovery reopens persisted final Agent text and continues without replaying upstream work', async t => {
  const path = temporary(t)
  const calls = []
  let fail = true
  const makeAdapter = () => adapter(async request => {
    calls.push(request.node.id)
    if (request.node.id === 'dependent' && fail) throw Object.assign(Error('interrupted downstream'), { retryable: false })
    return { status: 'SUCCEEDED', text: `text-${request.node.id}` }
  })
  const definition = graph([agent('upstream'), agent('dependent', { dependsOn: ['upstream'] })], { maxRetries: 1 })
  const first = fixture({ store: createGraphStore({ path }), adapter: makeAdapter() })
  const failed = await first.runtime.run(definition)
  first.runtime.close()
  fail = false
  const second = fixture({ store: createGraphStore({ path }), adapter: makeAdapter() })
  t.after(() => second.runtime.close())
  const recovered = await second.runtime.recover(failed.graphRunId, { definition })
  assert.equal(recovered.status, 'SUCCEEDED')
  assert.equal(recovered.nodes.find(node => node.nodeId === 'upstream').result.text, 'text-upstream')
  assert.equal(calls.filter(id => id === 'upstream').length, 1)
  assert.equal(calls.filter(id => id === 'dependent').length, 2)
})

test('dynamic proposals are validated and replanning preserves compatible nodes within its bound', async t => {
  const calls = []
  let fail = true
  const runtimeAdapter = adapter(async request => {
    calls.push(request.node.id)
    if (request.node.id === 'implement' && fail) throw Object.assign(Error('needs a bounded revision'), { retryable: false })
    return { status: 'SUCCEEDED', structured: { node: request.node.id } }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const definition = graph([
    agent('explore'),
    agent('implement', { dependsOn: ['explore'] }),
  ], { maxReplans: 1, maxRetries: 1 })
  const failed = await runtime.runDynamic({ planner: () => ({ definition, usage: null, cost: null }) })
  assert.equal(failed.status, 'FAILED')
  fail = false
  const revised = await runtime.replan(failed.graphRunId, definition)
  assert.equal(revised.status, 'SUCCEEDED')
  assert.equal(revised.revision, 2)
  assert.equal(revised.definition.revision, 2)
  assert.equal(revised.replanCount, 1)
  assert.equal(calls.filter(id => id === 'explore').length, 1)
  assert.equal(calls.filter(id => id === 'implement').length, 2)
  await assert.rejects(runtime.replan(failed.graphRunId, definition), error => error.code === 'replan-limit')
})

test('invalid planner output and unauthorized replanning cannot create or mutate execution', async t => {
  const { runtime, store } = fixture()
  t.after(() => runtime.close())
  await assert.rejects(runtime.runDynamic({ planner: () => graph([agent('a'), agent('a')]) }), error => error.code === 'duplicate-node')
  assert.equal(store.listRuns().length, 0)
})

test('replan authorization denies scope expansion before changing the stored revision', async t => {
  const definition = graph([agent('safe')], { maxReplans: 1 })
  const { runtime } = fixture({ authorize: event => event.phase !== 'replan' })
  t.after(() => runtime.close())
  const completed = await runtime.run(definition)
  const expanded = graph([agent('safe'), agent('unsafe', { access: 'write', resources: ['repository:write'] })], { maxReplans: 1 })
  await assert.rejects(runtime.replan(completed.graphRunId, expanded), error => error.code === 'unauthorized-replan')
  const current = runtime.inspect(completed.graphRunId)
  assert.equal(current.revision, 1)
  assert.equal(current.replanCount, 0)
  assert.equal(current.definition.nodes.length, 1)
})


test('UNKNOWN rejects every continuation atomically and reconciles without replay', async t => {
  let calls = 0
  const { runtime } = fixture({ adapter: adapter(async () => { calls++; return new Promise(() => {}) }) })
  t.after(() => runtime.close())
  const definition = graph([agent('uncertain', { timeoutMs: 5 })], { cancellationGraceMs: 1, maxReplans: 1 })
  const uncertain = await runtime.run(definition)
  assert.equal(uncertain.status, 'UNKNOWN')
  const before = runtime.inspect(uncertain.graphRunId)
  assert.throws(() => runtime.resume(uncertain.graphRunId), error => error.code === 'reconciliation-required')
  await assert.rejects(runtime.replan(uncertain.graphRunId, definition), error => error.code === 'reconciliation-required')
  await assert.rejects(runtime.recover(uncertain.graphRunId, { definition }), error => error.code === 'reconciliation-required')
  await assert.rejects(runtime.approve(uncertain.graphRunId, 'uncertain'), error => error.code === 'reconciliation-required')
  assert.deepEqual(runtime.inspect(uncertain.graphRunId), before)
  assert.equal(calls, 1)

  const reconciled = await runtime.reconcile(uncertain.graphRunId, 'uncertain', {
    nodeRunId: uncertain.nodes[0].nodeRunId,
    attemptId: uncertain.attempts[0].attemptId,
    outcome: { status: 'SUCCEEDED', structured: { ownerConfirmed: true } },
  })
  assert.equal(reconciled.status, 'SUCCEEDED')
  assert.equal(calls, 1)
  assert.equal(reconciled.attempts.length, 1)
})

test('active recovery and revision APIs reject before any persisted mutation', async t => {
  let calls = 0
  let start
  let finish
  const started = new Promise(resolve => { start = resolve })
  const { runtime } = fixture({ adapter: adapter(() => {
    calls++
    start()
    return new Promise(resolve => { finish = resolve })
  }) })
  t.after(() => runtime.close())
  const definition = graph([agent('busy')], { maxReplans: 1 })
  const running = runtime.run(definition)
  await started
  const active = runtime.inspect(runtime.listRuns()[0].graphRunId)
  while (!runtime.inspect(active.graphRunId).attempts[0]?.executionId) await new Promise(resolve => setImmediate(resolve))
  const before = runtime.inspect(active.graphRunId)
  const attemptId = before.attempts[0].attemptId
  assert.throws(() => runtime.resume(active.graphRunId), error => error.code === 'run-active')
  await assert.rejects(runtime.recover(active.graphRunId, { definition }), error => error.code === 'run-active')
  await assert.rejects(runtime.replan(active.graphRunId, definition), error => error.code === 'run-active')
  await assert.rejects(runtime.reconcile(active.graphRunId, 'busy', {
    attemptId, outcome: { status: 'SUCCEEDED' },
  }), error => error.code === 'run-active')
  await assert.rejects(runtime.approve(active.graphRunId, 'busy'), error => error.code === 'run-active')
  assert.deepEqual(runtime.inspect(active.graphRunId), before)
  assert.equal(calls, 1)
  finish({ status: 'SUCCEEDED' })
  assert.equal((await running).status, 'SUCCEEDED')
})

test('reconciliation requires authorization and exact latest attempt identity', async t => {
  let allowReconcile = false
  const calls = new Map()
  const runtimeAdapter = adapter(async request => {
    calls.set(request.node.id, (calls.get(request.node.id) ?? 0) + 1)
    if (request.node.id === 'uncertain') return new Promise(() => {})
    return { status: 'SUCCEEDED' }
  })
  const { runtime, store } = fixture({
    adapter: runtimeAdapter,
    authorize: event => event.phase !== 'reconcile' || allowReconcile,
  })
  t.after(() => runtime.close())
  const definition = graph([
    agent('uncertain', { timeoutMs: 5 }),
    agent('peer'),
  ], { cancellationGraceMs: 1 })
  const uncertain = await runtime.run(definition)
  const other = await runtime.run(graph([agent('other')]))
  const target = uncertain.nodes.find(node => node.nodeId === 'uncertain')
  const originalAttempt = uncertain.attempts.find(attempt => attempt.nodeId === 'uncertain')
  store.createAttempt({
    attemptId: 'higher-unknown', graphRunId: uncertain.graphRunId, nodeId: 'uncertain',
    nodeRunId: target.nodeRunId, attemptNumber: 2, status: 'UNKNOWN', startedAt: 0,
  })
  const before = runtime.inspect(uncertain.graphRunId)
  const invalidAttempts = [
    { definition, outcome: { status: 'SUCCEEDED' } },
    { attemptId: other.attempts[0].attemptId, outcome: { status: 'SUCCEEDED' } },
    { attemptId: uncertain.attempts.find(attempt => attempt.nodeId === 'peer').attemptId, outcome: { status: 'SUCCEEDED' } },
    { nodeRunId: 'foreign-node-run', outcome: { status: 'SUCCEEDED' } },
    { attemptId: originalAttempt.attemptId, outcome: { status: 'SUCCEEDED' } },
  ]
  for (const options of invalidAttempts) {
    await assert.rejects(runtime.reconcile(uncertain.graphRunId, 'uncertain', options), error => error.code === 'invalid-reconciliation')
    assert.deepEqual(runtime.inspect(uncertain.graphRunId), before)
  }
  allowReconcile = true
  const reconciled = await runtime.reconcile(uncertain.graphRunId, 'uncertain', {
    attemptId: 'higher-unknown', nodeRunId: target.nodeRunId,
    outcome: { status: 'SUCCEEDED', resultRef: 'latest-owner-result' },
  })
  assert.equal(reconciled.status, 'SUCCEEDED')
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'uncertain').result.resultRef, 'latest-owner-result')
  assert.equal(reconciled.attempts.find(attempt => attempt.attemptId === 'higher-unknown').status, 'SUCCEEDED')
  assert.equal(reconciled.attempts.find(attempt => attempt.attemptId === originalAttempt.attemptId).status, 'UNKNOWN')
  assert.equal(calls.get('uncertain'), 1)
})

test('cross-instance recovery holds interrupted writes until confirmed cancellation', async t => {
  const path = temporary(t)
  const definition = graph([agent('write', { access: 'write', resources: ['repository:write'] })], { cancellationGraceMs: 0 })
  let start
  const started = new Promise(resolve => { start = resolve })
  const first = fixture({ store: createGraphStore({ path }), adapter: adapter(() => {
    start()
    return new Promise(() => {})
  }) })
  const running = first.runtime.run(definition)
  await started
  await first.runtime.close()
  assert.equal((await running).status, 'UNKNOWN')

  const crashed = createGraphStore({ path })
  const run = crashed.listRuns()[0]
  const node = crashed.getNodes(run.graphRunId)[0]
  const attempt = crashed.getAttempts(run.graphRunId)[0]
  crashed.updateRun(run.graphRunId, { status: 'RUNNING' })
  crashed.updateNode(run.graphRunId, 'write', { status: 'RUNNING', failure: null })
  crashed.updateAttempt(attempt.attemptId, { status: 'RUNNING', endedAt: null })
  crashed.close()

  let recoveryCalls = 0
  const second = fixture({
    store: createGraphStore({ path }),
    adapter: adapter(async () => { recoveryCalls++; return { status: 'SUCCEEDED' } }),
  })
  t.after(() => second.runtime.close())
  const waiting = await second.runtime.recover(run.graphRunId, { definition, repositoryState: 'disposable-clean' })
  assert.equal(waiting.status, 'WAITING_APPROVAL')
  assert.equal(waiting.nodes[0].status, 'BLOCKED')
  assert.equal(waiting.nodes[0].approval.reason, 'reconcile-unknown-outcome')
  assert.equal(waiting.attempts[0].status, 'UNKNOWN')
  assert.equal(waiting.attempts[0].failure.category, 'interrupted')
  assert.equal(recoveryCalls, 0)
  const before = second.runtime.inspect(run.graphRunId)
  await assert.rejects(second.runtime.recover(run.graphRunId, { definition, repositoryState: 'disposable-clean' }), error => error.code === 'reconciliation-required')
  assert.throws(() => second.runtime.resume(run.graphRunId), error => error.code === 'reconciliation-required')
  assert.deepEqual(second.runtime.inspect(run.graphRunId), before)

  const cancelled = await second.runtime.reconcile(run.graphRunId, 'write', {
    attemptId: attempt.attemptId, nodeRunId: node.nodeRunId,
    outcome: { status: 'CANCELLED', failure: { category: 'owner-confirmed-cancellation', retryable: false } },
  })
  assert.equal(cancelled.status, 'CANCELLED')
  assert.equal(cancelled.nodes[0].status, 'CANCELLED')
  assert.equal(cancelled.nodes[0].failure.category, 'owner-confirmed-cancellation')
  assert.equal(recoveryCalls, 0)
})

test('recovery and replanning preserve exhausted per-node attempt ceilings', async t => {
  let calls = 0
  const { runtime } = fixture({ adapter: adapter(async () => { calls++; throw Error('failed once') }) })
  t.after(() => runtime.close())
  const definition = graph([agent('bounded')], { maxReplans: 1 })
  const failed = await runtime.run(definition)
  assert.equal(failed.status, 'FAILED')
  assert.equal(calls, 1)
  const recovered = await runtime.recover(failed.graphRunId, { definition })
  assert.equal(recovered.status, 'FAILED')
  assert.equal(recovered.nodes[0].failure.category, 'retry-exhausted')
  assert.equal(calls, 1)
  const revised = await runtime.replan(failed.graphRunId, definition)
  assert.equal(revised.status, 'FAILED')
  assert.equal(calls, 1)
  assert.equal(revised.attempts.length, 1)
  assert.equal(revised.nodes[0].attemptCount, 1)
})

test('recovery and replanning retain the cumulative graph attempt ceiling', async t => {
  let calls = 0
  const { runtime } = fixture({ adapter: adapter(async () => { calls++; throw Error('always fails') }) })
  t.after(() => runtime.close())
  const definition = graph([agent('bounded', { retry: { maxRetries: 2, backoffMs: 0 } })], {
    maxRetries: 2, maxAttempts: 2, maxReplans: 1,
  })
  const failed = await runtime.run(definition)
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.nodes[0].failure.category, 'attempt-limit')
  assert.equal(calls, 2)
  const recovered = await runtime.recover(failed.graphRunId, { definition })
  assert.equal(recovered.nodes[0].failure.category, 'attempt-limit')
  const revised = await runtime.replan(failed.graphRunId, definition)
  assert.equal(revised.nodes[0].failure.category, 'attempt-limit')
  assert.equal(calls, 2)
  assert.deepEqual(revised.attempts.map(attempt => attempt.attemptNumber).sort((a, b) => a - b), [1, 2])
  assert.equal(revised.nodes[0].attemptCount, 2)
})

test('replanning invalidates direct and transitive descendants but preserves compatible completions', async t => {
  const calls = []
  const { runtime } = fixture({ adapter: adapter(async request => {
    calls.push(request.node.id)
    return { status: 'SUCCEEDED', structured: { objective: request.node.objective } }
  }) })
  t.after(() => runtime.close())
  const nodes = [
    agent('root'),
    agent('changed', { dependsOn: ['root'] }),
    agent('child', { dependsOn: ['changed'] }),
    agent('grandchild', { dependsOn: ['child'] }),
    agent('independent'),
  ]
  const definition = graph(nodes, { maxReplans: 1, maxRetries: 1 })
  const completed = await runtime.run(definition)
  assert.equal(completed.status, 'SUCCEEDED')
  const revised = await runtime.replan(completed.graphRunId, graph(nodes.map(node =>
    node.id === 'changed' ? { ...node, objective: 'revised-objective' } : node
  ), { maxReplans: 1, maxRetries: 1 }))
  assert.equal(revised.status, 'SUCCEEDED')
  for (const id of ['root', 'independent']) assert.equal(calls.filter(call => call === id).length, 1)
  for (const id of ['changed', 'child', 'grandchild']) {
    assert.equal(calls.filter(call => call === id).length, 2)
    assert.equal(revised.nodes.find(node => node.nodeId === id).attemptCount, 2)
  }
  assert.equal(revised.nodes.find(node => node.nodeId === 'root').attemptCount, 1)
})


test('new definition identity mismatches reject atomically without persisting sensitive fields', async t => {
  const { runtime, store } = fixture()
  t.after(() => runtime.close())
  const definition = graph([agent('safe', {
    objective: 'synthetic-private-objective',
    requirements: { memory: { query: 'synthetic-private-query' } },
  })])
  const completed = await runtime.run(definition)
  const before = runtime.inspect(completed.graphRunId)
  const changed = graph([agent('safe', {
    objective: 'changed-objective',
    requirements: { memory: { query: 'synthetic-private-query' } },
  })])
  await assert.rejects(runtime.recover(completed.graphRunId, { definition: changed }), error => error.code === 'definition-mismatch')
  assert.deepEqual(runtime.inspect(completed.graphRunId), before)
  const persisted = store.getRun(completed.graphRunId).definition
  assert.match(persisted._identity, /^[a-f0-9]{64}$/)
  assert.equal(persisted.nodes[0].objective, '[omitted from graph state]')
  assert.equal(persisted.nodes[0].requirements.memory.query, '[omitted from graph state]')
  assert.doesNotMatch(JSON.stringify(store.getRun(completed.graphRunId)), /synthetic-private-objective|synthetic-private-query|changed-objective/)
})


test('legacy schema and digest-less definitions recover compatibly and backfill JSON identity', async t => {
  const path = temporary(t)
  const definition = graph([
    agent('explore', { objective: 'legacy-private-objective' }),
    agent('implement', {
      dependsOn: ['explore'],
      objective: 'legacy-implementation-objective',
      requirements: { memory: { query: 'legacy-private-query' } },
    }),
  ], { maxRetries: 1 })
  const validated = validateGraph(definition, { authorize: () => true })
  const legacyDefinition = {
    ...validated,
    nodes: validated.nodes.map(node => ({
      ...node,
      objective: '[omitted from graph state]',
      requirements: {
        ...node.requirements,
        ...(node.requirements.memory ? { memory: { ...node.requirements.memory, query: '[omitted from graph state]' } } : {}),
      },
    })),
  }
  const legacy = new DatabaseSync(path)
  legacy.exec(`CREATE TABLE graph_runs (
    graph_run_id TEXT PRIMARY KEY,
    graph_id TEXT NOT NULL,
    graph_version INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    session_id TEXT,
    definition_json TEXT NOT NULL,
    replan_count INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`)
  legacy.prepare('INSERT INTO graph_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'legacy-run', validated.id, validated.version, validated.revision, 'STATIC_GRAPH', 'FAILED', null,
    JSON.stringify(legacyDefinition), 0, 1, 1,
  )
  legacy.close()

  const store = createGraphStore({ path })
  store.createNode({
    graphRunId: 'legacy-run', nodeId: 'explore', nodeRunId: 'legacy-explore', status: 'SUCCEEDED', attemptCount: 1,
    result: { structured: { node: 'explore' }, resultRef: null, outcome: 'SUCCEEDED', resultOmitted: false }, updatedAt: 1,
  })
  store.createNode({
    graphRunId: 'legacy-run', nodeId: 'implement', nodeRunId: 'legacy-implement', status: 'FAILED', updatedAt: 1,
  })
  const calls = []
  const { runtime } = fixture({
    store,
    adapter: adapter(async request => {
      calls.push(request.node.id)
      return { status: 'SUCCEEDED', structured: { node: request.node.id } }
    }),
  })
  t.after(() => runtime.close())
  const recovered = await runtime.recover('legacy-run', { definition })
  assert.equal(recovered.status, 'SUCCEEDED')
  assert.deepEqual(calls, ['implement'])
  assert.equal(recovered.nodes.find(node => node.nodeId === 'explore').nodeRunId, 'legacy-explore')
  assert.equal(recovered.nodes.find(node => node.nodeId === 'explore').attemptCount, 1)
  assert.equal(recovered.nodes.find(node => node.nodeId === 'implement').attemptCount, 1)
  assert.match(recovered.definition._identity, /^[a-f0-9]{64}$/)

  const reopened = new DatabaseSync(path)
  t.after(() => reopened.close())
  assert.deepEqual(reopened.prepare('PRAGMA table_info(graph_runs)').all().map(column => column.name), [
    'graph_run_id', 'graph_id', 'graph_version', 'revision', 'mode', 'status', 'session_id',
    'definition_json', 'replan_count', 'created_at', 'updated_at', 'execution_owner', 'execution_pid',
  ])
  const persisted = reopened.prepare('SELECT definition_json FROM graph_runs WHERE graph_run_id = ?').get('legacy-run').definition_json
  assert.match(JSON.parse(persisted)._identity, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(persisted, /legacy-private-objective|legacy-implementation-objective|legacy-private-query/)
})

test('shutdown retains UNKNOWN write protection across reopen until exact reconciliation', async t => {
  const path = temporary(t)
  const calls = []
  const operations = new Map([['repository.write', {
    readOnly: false,
    sideEffect: true,
    execute: ({ node }) => {
      calls.push(node.id)
      return node.id === 'uncertain' ? new Promise(() => {}) : { status: 'SUCCEEDED', structured: { node: node.id } }
    },
  }]])
  const definition = graph([tool('uncertain', 'repository.write', {
    access: 'write', resources: ['repository:write'], timeoutMs: 5,
  })], { cancellationGraceMs: 1 })
  const first = fixture({ store: createGraphStore({ path }), operations })
  const running = first.runtime.run(definition)
  const uncertain = await running
  assert.equal(uncertain.status, 'UNKNOWN')
  await first.runtime.close()

  const second = fixture({ store: createGraphStore({ path }), operations })
  t.after(() => second.runtime.close())
  const conflicting = second.runtime.run(graph([tool('after', 'repository.write', {
    access: 'write', resources: ['repository:write'],
  })]))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(calls, ['uncertain'])
  const reconciled = await second.runtime.reconcile(uncertain.graphRunId, 'uncertain', {
    definition,
    attemptId: uncertain.attempts[0].attemptId,
    nodeRunId: uncertain.nodes[0].nodeRunId,
    outcome: { status: 'CANCELLED', failure: { category: 'owner-confirmed-cancellation', retryable: false } },
  })
  assert.equal(reconciled.status, 'CANCELLED')
  assert.equal((await conflicting).status, 'SUCCEEDED')
  assert.deepEqual(calls, ['uncertain', 'after'])
})

test('attempt startup rolls back atomically and reopens without stranded RUNNING state', async t => {
  const path = temporary(t)
  createGraphStore({ path }).close()
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_node_started BEFORE INSERT ON graph_events
    WHEN NEW.type = 'node.started' BEGIN SELECT RAISE(ABORT, 'injected node.started failure'); END;`)
  db.close()
  const first = fixture({ store: createGraphStore({ path }) })
  await assert.rejects(first.runtime.run(graph([agent('only')])))
  const interrupted = first.runtime.inspect(first.runtime.listRuns()[0].graphRunId)
  assert.equal(interrupted.status, 'UNKNOWN')
  assert.equal(interrupted.attempts.length, 0)
  assert.notEqual(interrupted.nodes[0].status, 'RUNNING')
  await first.runtime.close()

  const reopened = new DatabaseSync(path)
  reopened.exec('DROP TRIGGER fail_node_started')
  reopened.close()
  const second = fixture({ store: createGraphStore({ path }) })
  t.after(() => second.runtime.close())
  const recovered = await second.runtime.recover(interrupted.graphRunId, { definition: graph([agent('only')]) })
  assert.equal(recovered.status, 'SUCCEEDED')
  assert.equal(recovered.attempts.length, 1)
})

test('node success and event failure roll back together and recover as UNKNOWN', async t => {
  const path = temporary(t)
  createGraphStore({ path }).close()
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_node_completed BEFORE INSERT ON graph_events
    WHEN NEW.type = 'node.completed' BEGIN SELECT RAISE(ABORT, 'injected node.completed failure'); END;`)
  db.close()
  const definition = graph([agent('only')])
  const first = fixture({ store: createGraphStore({ path }) })
  await assert.rejects(first.runtime.run(definition))
  const interrupted = first.runtime.inspect(first.runtime.listRuns()[0].graphRunId)
  assert.equal(interrupted.status, 'UNKNOWN')
  assert.equal(interrupted.nodes[0].status, 'UNKNOWN')
  assert.equal(interrupted.attempts[0].status, 'UNKNOWN')
  assert.equal(interrupted.nodes[0].result, null)
  await first.runtime.close()

  const reopened = new DatabaseSync(path)
  reopened.exec('DROP TRIGGER fail_node_completed')
  reopened.close()
  const second = fixture({ store: createGraphStore({ path }) })
  t.after(() => second.runtime.close())
  await assert.rejects(second.runtime.recover(interrupted.graphRunId, { definition }), error => error.code === 'reconciliation-required')
  const reconciled = await second.runtime.reconcile(interrupted.graphRunId, 'only', {
    definition,
    attemptId: interrupted.attempts[0].attemptId,
    nodeRunId: interrupted.nodes[0].nodeRunId,
    outcome: { status: 'CANCELLED', failure: { category: 'owner-confirmed-cancellation', retryable: false } },
  })
  assert.equal(reconciled.status, 'CANCELLED')
})

test('failed node and event persistence roll back without a false terminal outcome', async t => {
  const path = temporary(t)
  createGraphStore({ path }).close()
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_node_failed BEFORE INSERT ON graph_events
    WHEN NEW.type = 'node.failed' BEGIN SELECT RAISE(ABORT, 'injected node.failed failure'); END;`)
  db.close()
  const first = fixture({
    store: createGraphStore({ path }),
    adapter: adapter(async () => { throw Object.assign(Error('execution failed'), { retryable: false }) }),
  })
  await assert.rejects(first.runtime.run(graph([agent('only')])))
  const interrupted = first.runtime.inspect(first.runtime.listRuns()[0].graphRunId)
  assert.equal(interrupted.status, 'UNKNOWN')
  assert.equal(interrupted.nodes[0].status, 'UNKNOWN')
  assert.equal(interrupted.attempts[0].status, 'UNKNOWN')
  assert.equal(interrupted.events.some(event => event.type === 'node.failed'), false)
  await first.runtime.close()
})

test('artifact insertion failure rolls back publication and node success atomically', async t => {
  const path = temporary(t)
  createGraphStore({ path }).close()
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_artifact BEFORE INSERT ON artifacts
    BEGIN SELECT RAISE(ABORT, 'injected artifact failure'); END;`)
  db.close()
  const operations = new Map([['project.test', {
    readOnly: true, sideEffect: false, execute: () => ({ passed: true }),
  }]])
  const artifactContext = { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'owner-a' }
  const first = fixture({ store: createGraphStore({ path }), operations, artifactContext })
  await assert.rejects(first.runtime.run(graph([tool('verify', 'project.test', { output: { reuse: true } })])))
  const interrupted = first.runtime.inspect(first.runtime.listRuns()[0].graphRunId)
  assert.equal(interrupted.status, 'UNKNOWN')
  assert.equal(interrupted.nodes[0].status, 'UNKNOWN')
  assert.equal(interrupted.attempts[0].status, 'UNKNOWN')
  const reopened = new DatabaseSync(path)
  t.after(() => reopened.close())
  assert.equal(reopened.prepare('SELECT COUNT(*) AS count FROM artifacts').get().count, 0)
  await first.runtime.close()
})

test('graph completion event failure cannot persist false success and can recover after reopen', async t => {
  const path = temporary(t)
  createGraphStore({ path }).close()
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_graph_completed BEFORE INSERT ON graph_events
    WHEN NEW.type = 'graph.completed' BEGIN SELECT RAISE(ABORT, 'injected graph.completed failure'); END;`)
  db.close()
  const definition = graph([agent('only')])
  let calls = 0
  const first = fixture({
    store: createGraphStore({ path }),
    adapter: adapter(async () => { calls++; return { status: 'SUCCEEDED' } }),
  })
  await assert.rejects(first.runtime.run(definition))
  const runId = first.runtime.listRuns()[0].graphRunId
  const interrupted = first.runtime.inspect(runId)
  assert.equal(interrupted.status, 'UNKNOWN')
  assert.equal(interrupted.nodes[0].status, 'SUCCEEDED')
  assert.equal(interrupted.events.some(event => event.type === 'graph.completed'), false)
  await first.runtime.close()

  const reopened = new DatabaseSync(path)
  reopened.exec('DROP TRIGGER fail_graph_completed')
  reopened.close()
  const second = fixture({
    store: createGraphStore({ path }),
    adapter: adapter(async () => { calls++; return { status: 'SUCCEEDED' } }),
  })
  t.after(() => second.runtime.close())
  const recovered = await second.runtime.recover(runId, { definition })
  assert.equal(recovered.status, 'SUCCEEDED')
  assert.equal(calls, 1)
})


test('replan rolls back definition, nodes, event and caches when new-node insertion fails', async t => {
  const path = temporary(t)
  const { runtime } = fixture({ store: createGraphStore({ path }) })
  t.after(() => runtime.close())
  const definition = graph([agent('safe')], { maxReplans: 1 })
  const completed = await runtime.run(definition)
  const before = runtime.inspect(completed.graphRunId)
  const revised = graph([agent('safe'), agent('added')], { maxReplans: 1 })
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_replan_node BEFORE INSERT ON node_runs
    WHEN NEW.node_id = 'added' BEGIN SELECT RAISE(ABORT, 'injected replan node failure'); END;`)
  db.close()
  await assert.rejects(runtime.replan(completed.graphRunId, revised))
  const cleanup = new DatabaseSync(path)
  cleanup.exec('DROP TRIGGER fail_replan_node')
  cleanup.close()
  assert.deepEqual(runtime.inspect(completed.graphRunId), before)

  const replanned = await runtime.replan(completed.graphRunId, revised)
  assert.equal(replanned.status, 'SUCCEEDED')
  assert.equal(replanned.revision, 2)
  assert.equal(replanned.replanCount, 1)
  assert.equal(replanned.nodes.length, 2)
  assert.equal(replanned.attempts.filter(attempt => attempt.nodeId === 'safe').length, 1)
})

test('approval event failure rolls back node approval and graph running state', async t => {
  const path = temporary(t)
  const { runtime } = fixture({ store: createGraphStore({ path }) })
  t.after(() => runtime.close())
  const definition = graph([agent('write', {
    access: 'write', approval: { required: true, reason: 'owner-approval' },
  })])
  const waiting = await runtime.run(definition)
  const before = runtime.inspect(waiting.graphRunId)
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_node_approved BEFORE INSERT ON graph_events
    WHEN NEW.type = 'node.approved' BEGIN SELECT RAISE(ABORT, 'injected approval event failure'); END;`)
  db.close()
  await assert.rejects(runtime.approve(waiting.graphRunId, 'write'))
  const cleanup = new DatabaseSync(path)
  cleanup.exec('DROP TRIGGER fail_node_approved')
  cleanup.close()
  assert.deepEqual(runtime.inspect(waiting.graphRunId), before)

  const approved = await runtime.approve(waiting.graphRunId, 'write')
  assert.equal(approved.status, 'SUCCEEDED')
  assert.equal(approved.attempts.length, 1)
  assert.equal(approved.events.filter(event => event.type === 'node.approved').length, 1)
})

test('reconciliation and eligible dependent requeue roll back together', async t => {
  const path = temporary(t)
  const calls = []
  const runtimeAdapter = adapter(async request => {
    calls.push(request.node.id)
    if (request.node.id === 'uncertain') return new Promise(() => {})
    return { status: 'SUCCEEDED' }
  })
  const { runtime } = fixture({ store: createGraphStore({ path }), adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const uncertain = await runtime.run(graph([
    agent('uncertain', { timeoutMs: 2 }),
    agent('dependent', { dependsOn: ['uncertain'] }),
  ], { cancellationGraceMs: 0 }))
  const before = runtime.inspect(uncertain.graphRunId)
  const db = new DatabaseSync(path)
  db.exec(`CREATE TRIGGER fail_requeue BEFORE UPDATE ON node_runs
    WHEN NEW.node_id = 'dependent' AND NEW.status = 'PENDING'
    BEGIN SELECT RAISE(ABORT, 'injected requeue failure'); END;`)
  db.close()
  const target = uncertain.nodes.find(node => node.nodeId === 'uncertain')
  const options = {
    attemptId: uncertain.attempts.find(attempt => attempt.nodeId === 'uncertain').attemptId,
    nodeRunId: target.nodeRunId,
    outcome: { status: 'SUCCEEDED', structured: { confirmed: true } },
  }
  await assert.rejects(runtime.reconcile(uncertain.graphRunId, 'uncertain', options))
  const cleanup = new DatabaseSync(path)
  cleanup.exec('DROP TRIGGER fail_requeue')
  cleanup.close()
  assert.deepEqual(runtime.inspect(uncertain.graphRunId), before)

  const reconciled = await runtime.reconcile(uncertain.graphRunId, 'uncertain', options)
  assert.equal(reconciled.status, 'SUCCEEDED')
  assert.deepEqual(calls, ['uncertain', 'dependent'])
  assert.equal(reconciled.attempts.filter(attempt => attempt.nodeId === 'uncertain').length, 1)
})
