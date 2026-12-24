import test from 'node:test'
import assert from 'node:assert/strict'
import { utf8ByteLength, validateAgentCapabilities } from '../contracts/index.js'

function capabilities() {
  return {
    contractVersion: 'agent-provider/v1', providerId: 'codex', runtime: 'codex',
    protocol: 'codex-app-server', protocolVersion: '0.153.4',
    operations: {
      submit: 'supported', finalResult: 'supported', structuredEvents: 'unsupported',
      cancel: 'supported', dispose: 'supported', explicitModel: 'unsupported',
      resume: 'unsupported', usage: 'unsupported', cost: 'unsupported',
    },
    content: { text: true, image: false, resource: false },
    executionLocation: 'local', inferenceLocation: 'remote', eventKinds: [], limitations: ['one-shot'],
  }
}

test('capability contracts retain exact UTF-8 byte bounds', () => {
  assert.equal(utf8ByteLength('a中🙂'), 8)
  assert.equal(utf8ByteLength('\uD800'), 3)
})

test('capability validation accepts the Host discovery contract', () => {
  assert.deepEqual(validateAgentCapabilities(capabilities()), { ok: true, value: capabilities() })
})

test('capability validation rejects unknown fields and invalid operation states', () => {
  assert.equal(validateAgentCapabilities({ ...capabilities(), extra: true }).ok, false)
  const invalid = capabilities()
  invalid.operations.resume = 'maybe'
  assert.equal(validateAgentCapabilities(invalid).ok, false)
  assert.equal(validateAgentCapabilities({ ...capabilities(), eventKinds: ['started', 'started'] }).ok, false)
})
