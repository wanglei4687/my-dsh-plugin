import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyAcceptance } from '../core/verification.js'

async function statuses(criteria, outputs) {
  return verifyAcceptance(criteria, { outputs })
}

test('R4-06 missing explicit output selectors never fall back to whole output', async () => {
  const results = await statuses([
    { id: 'key', type: 'required_output', nodeId: 'build', output: 'missing' },
    { id: 'path', type: 'required_output', nodeId: 'build', path: 'nested.missing' },
    { id: 'reference', type: 'required_output', reference: { from: 'build', path: 'nested.missing' } },
    { id: 'unknown-reference', type: 'required_output', reference: { from: 'other', path: 'nested.value' } },
  ], {
    build: { nested: { value: 'present' } },
    missing: 'unrelated top-level output',
    other: null,
  })
  assert.deepEqual(results.map(result => result.status), ['FAIL', 'FAIL', 'FAIL', 'FAIL'])
  assert.ok(results.every(result => result.failure.code === 'OUTPUT_MISSING'))
})

test('R4-06 node-qualified selectors stay within their source node', async () => {
  const results = await statuses([
    { id: 'nested-key', type: 'required_output', nodeId: 'build', key: 'nested.false', expected: false },
    { id: 'nested-path', type: 'required_output', sourceNodeId: 'build', path: 'nested.zero', expected: 0 },
    { id: 'nested-reference', type: 'required_output', reference: { from: 'build', path: 'nested.empty' }, expected: '', allowEmpty: true },
    { id: 'shadowed-key', type: 'required_output', nodeId: 'build', output: 'answer', expected: 'node-value' },
  ], {
    build: { answer: 'node-value', nested: { false: false, zero: 0, empty: '' } },
    answer: 'unrelated-value',
    nested: { false: true, zero: 1 },
  })
  assert.deepEqual(results.map(result => result.status), ['PASS', 'PASS', 'PASS', 'PASS'])
})

test('R4-06 valid falsy values pass while semantic null and whitespace follow allowEmpty', async () => {
  const results = await statuses([
    { id: 'false', type: 'required_output', output: 'false' },
    { id: 'zero', type: 'required_output', output: 'zero' },
    { id: 'empty', type: 'required_output', output: 'empty' },
    { id: 'whitespace', type: 'required_output', output: 'whitespace' },
    { id: 'allowed', type: 'required_output', output: 'whitespace', allowEmpty: true },
    { id: 'null', type: 'required_output', output: 'null', allowEmpty: true },
  ], { false: false, zero: 0, empty: '', whitespace: ' \n\t', null: null })
  assert.deepEqual(results.map(result => result.status), ['PASS', 'PASS', 'FAIL', 'FAIL', 'PASS', 'FAIL'])
})
