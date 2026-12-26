import test from 'node:test'
import assert from 'node:assert/strict'
import { codeReviewGraph, createTemplateOperations, featureDevelopmentGraph } from '../core/templates.js'
import { adapter, fixture } from './helpers.js'

function operations() {
  return new Map([
    ...createTemplateOperations(),
    ['project.test', { readOnly: false, sideEffect: true, execute: () => ({ passed: true }) }],
    ['project.verify_evidence', { readOnly: true, sideEffect: false, execute: () => ({ verified: true }) }],
  ])
}

function runtimeAdapter(order) {
  return adapter(async request => {
    order.push(request.node.id)
    return { status: 'SUCCEEDED', structured: { node: request.node.id, evidence: 'compact' } }
  })
}

test('feature development template executes its complete ordered main flow', async t => {
  const order = []
  const { runtime } = fixture({ adapter: runtimeAdapter(order), operations: operations() })
  t.after(() => runtime.close())
  const definition = featureDevelopmentGraph({ allowedFiles: ['dsh-agent-graph'] })
  const result = await runtime.run(definition)
  assert.equal(result.status, 'SUCCEEDED')
  assert.deepEqual(order, ['explore', 'plan', 'implement', 'review'])
  assert.deepEqual(result.nodes.map(node => node.status), Array(6).fill('SUCCEEDED'))
  assert.ok(result.attempts.every(attempt => attempt.status === 'SUCCEEDED'))
})

test('code review template executes parallel read-only analyses and deterministic aggregation', async t => {
  const order = []
  const { runtime } = fixture({ adapter: runtimeAdapter(order), operations: operations() })
  t.after(() => runtime.close())
  const result = await runtime.run(codeReviewGraph())
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(order[0], 'scope-discovery')
  assert.deepEqual(new Set(order.slice(1, 3)), new Set(['correctness-analysis', 'authorization-analysis']))
  assert.deepEqual(result.nodes.map(node => node.status), Array(6).fill('SUCCEEDED'))
  const aggregation = result.nodes.find(node => node.nodeId === 'finding-aggregation')
  assert.deepEqual(Object.keys(aggregation.result.structured.findings).sort(), ['authorization-analysis', 'correctness-analysis'])
})

test('feature template requires explicit implementation scope', () => {
  assert.throws(() => featureDevelopmentGraph(), /authorized implementation files/)
})
