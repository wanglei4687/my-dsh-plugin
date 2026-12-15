import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { classifyChildResult, DEFAULT_TIMEOUT_MS, parseTimeoutMs } from './verify.mjs'

test('timeout configuration accepts positive integers and rejects invalid values', () => {
  assert.equal(parseTimeoutMs({}), DEFAULT_TIMEOUT_MS)
  assert.equal(parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: '2500' }), 2500)
  assert.throws(() => parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: '0' }), /positive integer/)
  assert.throws(() => parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: '-1' }), /positive integer/)
  assert.throws(() => parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: 'soon' }), /positive integer/)
})

test('timed out subprocess is classified as timeout', () => {
  const timeoutError = Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const synthetic = classifyChildResult({ status: null, signal: 'SIGTERM', error: timeoutError }, 1234)
  assert.equal(synthetic.kind, 'timeout')
  assert.match(synthetic.message, /timed out after 1234 ms/)
  const actual = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { timeout: 50 })
  assert.equal(classifyChildResult(actual, 50).kind, 'timeout')
})

test('non-timeout subprocess results are classified clearly', () => {
  assert.equal(classifyChildResult({ status: 0, signal: null }, 100).kind, 'passed')
  assert.equal(classifyChildResult({ status: 1, signal: null }, 100).kind, 'failed')
  const missing = Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' })
  assert.equal(classifyChildResult({ status: null, signal: null, error: missing }, 100).kind, 'unavailable')
})
