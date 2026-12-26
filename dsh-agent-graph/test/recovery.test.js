import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createGraphStore } from '../core/store.js'
import { agent, adapter, fixture, graph } from './helpers.js'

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
    if (request.node.id === 'implement' && fail) throw Error('interrupted implementation')
    return { status: 'SUCCEEDED', structured: { node: request.node.id } }
  })
  const definition = graph([
    agent('explore'),
    agent('implement', { dependsOn: ['explore'] }),
    agent('review', { dependsOn: ['implement'] }),
  ])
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
  const waiting = await second.runtime.recover(uncertain.graphRunId, { definition })
  assert.equal(waiting.status, 'WAITING_APPROVAL')
  assert.equal(calls, 1)
  await assert.rejects(second.runtime.approve(uncertain.graphRunId, 'uncertain'), error => error.code === 'reconciliation-required')
  assert.equal(calls, 1)
  const reconciled = await second.runtime.reconcile(uncertain.graphRunId, 'uncertain', {
    outcome: { status: 'SUCCEEDED', structured: { confirmed: true }, resultRef: 'owner-verified-result' },
  })
  assert.equal(reconciled.status, 'SUCCEEDED')
  assert.equal(calls, 2)
  assert.equal(reconciled.nodes.find(node => node.nodeId === 'uncertain').result.resultRef, 'owner-verified-result')
})

test('recovery waits for a reference when an upstream Agent left only non-persisted text', async t => {
  const path = temporary(t)
  const calls = []
  let fail = true
  const makeAdapter = () => adapter(async request => {
    calls.push(request.node.id)
    if (request.node.id === 'dependent' && fail) throw Error('interrupted downstream')
    return { status: 'SUCCEEDED', text: `text-${request.node.id}` }
  })
  const definition = graph([agent('upstream'), agent('dependent', { dependsOn: ['upstream'] })])
  const first = fixture({ store: createGraphStore({ path }), adapter: makeAdapter() })
  const failed = await first.runtime.run(definition)
  first.runtime.close()
  fail = false
  const second = fixture({ store: createGraphStore({ path }), adapter: makeAdapter() })
  t.after(() => second.runtime.close())
  const waiting = await second.runtime.recover(failed.graphRunId, { definition })
  assert.equal(waiting.status, 'WAITING_APPROVAL')
  assert.equal(calls.filter(id => id === 'upstream').length, 1)
  assert.equal(calls.filter(id => id === 'dependent').length, 1)
  const recovered = await second.runtime.reconcile(failed.graphRunId, 'upstream', {
    outcome: { status: 'SUCCEEDED', resultRef: 'authorized-upstream-artifact' },
  })
  assert.equal(recovered.status, 'SUCCEEDED')
  assert.equal(calls.filter(id => id === 'dependent').length, 2)
})

test('dynamic proposals are validated and replanning preserves compatible nodes within its bound', async t => {
  const calls = []
  let fail = true
  const runtimeAdapter = adapter(async request => {
    calls.push(request.node.id)
    if (request.node.id === 'implement' && fail) throw Error('needs a bounded revision')
    return { status: 'SUCCEEDED', structured: { node: request.node.id } }
  })
  const { runtime } = fixture({ adapter: runtimeAdapter })
  t.after(() => runtime.close())
  const definition = graph([
    agent('explore'),
    agent('implement', { dependsOn: ['explore'] }),
  ], { maxReplans: 1 })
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
