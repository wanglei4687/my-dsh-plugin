import test from 'node:test'
import assert from 'node:assert/strict'
import { resourcesConflict, validateGraph, valueAtPath } from '../core/validation.js'
import { agent, graph, tool } from './helpers.js'

const operations = new Map([['project.test', { execute: () => true, readOnly: true, sideEffect: false }]])

test('validation normalizes a static DAG and deterministic references', () => {
  const value = validateGraph(graph([
    tool('verify'),
    agent('review', { dependsOn: ['verify'], inputs: { verdict: { from: 'verify', path: 'structured.passed' } } }),
  ]), { operations })
  assert.equal(value.policy.maxConcurrency, 2)
  assert.equal(value.nodes[1].inputs.verdict.path, 'structured.passed')
  assert.equal(valueAtPath({ structured: { passed: true } }, 'structured.passed'), true)
})

test('validation rejects malformed and unsafe graphs before execution', () => {
  const cases = [
    [graph([agent('a'), agent('a')]), 'duplicate-node'],
    [graph([agent('a', { dependsOn: ['missing'] })]), 'missing-dependency'],
    [graph([agent('a', { dependsOn: ['b'] }), agent('b', { dependsOn: ['a'] })]), 'cyclic-dependencies'],
    [graph([agent('a', { type: 'unknown' })]), 'invalid-node'],
    [graph([tool('a', 'shell.exec')]), 'unsupported-operation'],
    [graph([agent('a', { resources: ['bad'] })]), 'invalid-resources'],
    [graph([agent('a')], { maxConcurrency: 0 }), 'invalid-policy'],
    [graph([agent('a', { retry: { maxRetries: 99 } })], { maxRetries: 1 }), 'invalid-retry'],
    [graph([agent('a', { inputs: { x: { from: 'b' } } }), agent('b')]), 'invalid-input-reference'],
    [graph([tool('a'), agent('b', { dependsOn: ['a'], condition: { from: 'a', path: 'x' } })]), 'invalid-condition'],
  ]
  for (const [definition, code] of cases) {
    assert.throws(() => validateGraph(definition, { operations }), error => error.code === code, code)
  }
})

test('validation denies unauthorized nodes and resources without dispatch', () => {
  assert.throws(() => validateGraph(graph([agent('a')]), { authorize: () => false }), error => error.code === 'unauthorized-node')
  assert.throws(() => validateGraph(graph([agent('a', { access: 'write', resources: ['repository:write'] })]), {
    resources: new Set(['repository:read']),
  }), error => error.code === 'unauthorized-resource')
})

test('resource conflicts serialize writes and repository-wide mutations', () => {
  const read = agent('read', { resources: ['repository:read'] })
  const otherRead = agent('other', { resources: ['repository:read'] })
  const write = agent('write', { access: 'write', resources: ['repository:write'] })
  const testWrite = agent('test', { access: 'write', resources: ['repository:test'] })
  assert.equal(resourcesConflict(read, otherRead), false)
  assert.equal(resourcesConflict(write, testWrite), true)
  assert.equal(resourcesConflict(read, testWrite), true)
  assert.equal(resourcesConflict(read, write), true)
})
