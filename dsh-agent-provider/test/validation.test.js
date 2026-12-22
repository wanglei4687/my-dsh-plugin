import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  CONTRACT_LIMITS,
  CONTRACT_VERSION,
  ERROR_CATEGORIES,
  createContractFixtures,
  validateAgentCapabilities,
  validateAgentEvent,
  validateAgentEvents,
  validateAgentProvider,
  validateAgentRequest,
  validateAgentResult,
  validateAgentRun,
  validateScopeTicket,
} from '../contracts/index.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function rejects(check, field) {
  assert.equal(check.ok, false)
  if (field) assert.ok(check.error.details.some(detail => detail.field.includes(field)))
}

test('all versioned valid fixtures conform, including runtime interfaces', () => {
  const fixture = createContractFixtures()
  assert.equal(validateAgentProvider(fixture.provider).ok, true)
  assert.equal(validateAgentCapabilities(fixture.capabilities).ok, true)
  assert.equal(validateAgentRequest(fixture.request).ok, true)
  assert.equal(validateAgentRun(fixture.run).ok, true)
  assert.equal(validateAgentResult(fixture.result).ok, true)
  assert.equal(validateAgentEvent(fixture.event).ok, true)
  assert.equal(validateScopeTicket(fixture.scopeTicket).ok, true)
})

test('legacy and unknown versions fail closed across data contracts', () => {
  const fixture = createContractFixtures()
  for (const version of ['agent-provider/v0', 'agent-provider/v2', 1, null]) {
    for (const [validate, value] of [
      [validateAgentCapabilities, clone(fixture.capabilities)],
      [validateAgentRequest, clone(fixture.request)],
      [validateAgentResult, clone(fixture.result)],
      [validateAgentEvent, clone(fixture.event)],
      [validateScopeTicket, clone(fixture.scopeTicket)],
    ]) {
      value.contractVersion = version
      const checked = validate(value)
      rejects(checked, 'contractVersion')
      assert.equal(checked.error.details[0].reason, 'unsupported-version')
    }
  }
  assert.equal(CONTRACT_VERSION, 'agent-provider/v1')
})

test('provider and run runtime methods are mandatory and never invoked by validation', () => {
  const fixture = createContractFixtures()
  fixture.provider.start = null
  rejects(validateAgentProvider(fixture.provider), 'start')
  const run = fixture.run
  run.cancel = null
  rejects(validateAgentRun(run), 'cancel')
})

test('request rejects malformed task data without throwing', () => {
  const fixture = createContractFixtures()
  fixture.request.task = null
  assert.doesNotThrow(() => validateAgentRequest(fixture.request))
  rejects(validateAgentRequest(fixture.request), 'task')
})

test('raw workspace paths and caller authority fields are not accepted', () => {
  const fixture = createContractFixtures()
  fixture.request.workspaceBinding.normalizedPath = '/private/caller-selected'
  rejects(validateAgentRequest(fixture.request), 'workspaceBinding')
  const second = createContractFixtures()
  second.request.cwd = '/private/caller-selected'
  rejects(validateAgentRequest(second.request), 'request')
  assert.equal(JSON.stringify(second.request.scopeTicket).includes('normalizedPath'), false)
})

test('content item and UTF-8 byte limits are enforced', () => {
  const fixture = createContractFixtures()
  fixture.request.task = Array.from({ length: CONTRACT_LIMITS.maxContentBlocks + 1 }, () => ({ type: 'text', text: 'x' }))
  rejects(validateAgentRequest(fixture.request), 'content.items')
  const second = createContractFixtures()
  second.request.task = [{ type: 'text', text: '界'.repeat(2000) }]
  second.request.limits.maxTaskBytes = 4096
  rejects(validateAgentRequest(second.request), 'content.bytes')
  const third = createContractFixtures()
  third.result.output = [{ type: 'text', text: 'x'.repeat(CONTRACT_LIMITS.maxContentBytes + 1) }]
  rejects(validateAgentResult(third.result), 'content')
})

test('request limits cannot raise hard maxima', () => {
  const fixture = createContractFixtures()
  fixture.request.limits.maxEvents = CONTRACT_LIMITS.maxEvents + 1
  rejects(validateAgentRequest(fixture.request), 'limits.maxEvents')
  fixture.request.limits.maxEvents = 0
  rejects(validateAgentRequest(fixture.request), 'limits.maxEvents')
})

test('event batches enforce count, contiguous sequence and run identity', () => {
  const fixture = createContractFixtures()
  const events = [clone(fixture.event), { ...clone(fixture.event), sequence: 2 }]
  assert.equal(validateAgentEvents(events, { maxEvents: 2, maxEventMetadataBytes: 256 }).ok, true)
  events[1].sequence = 3
  rejects(validateAgentEvents(events, { maxEvents: 2, maxEventMetadataBytes: 256 }), 'events.1')
  rejects(validateAgentEvents(events, { maxEvents: 1, maxEventMetadataBytes: 256 }), 'events')
})

test('event metadata rejects prompt, response, environment and private path channels', () => {
  for (const [key, value] of [
    ['prompt', 'RAW_PROMPT'],
    ['response', 'RAW_RESPONSE'],
    ['env', 'SECRET_ENV'],
    ['privatePath', '/private/raw-path'],
    ['phase', '/private/raw-path'],
  ]) {
    const fixture = createContractFixtures()
    fixture.event.metadata[key] = value
    rejects(validateAgentEvent(fixture.event), 'metadata')
    assert.equal(JSON.stringify(fixture.event).includes(value), true)
    assert.equal(JSON.stringify(validateAgentEvent(fixture.event)).includes(value), false)
  }
})

test('event metadata and event kind allowlists are closed', () => {
  const fixture = createContractFixtures()
  fixture.event.kind = 'assistant-message'
  rejects(validateAgentEvent(fixture.event), 'kind')
  const second = createContractFixtures()
  second.event.metadata = { phase: 'startup', extra: 'x' }
  rejects(validateAgentEvent(second.event), 'metadata')
})

test('result identity and exact selected model cannot be rewritten', () => {
  const fixture = createContractFixtures()
  fixture.result.selectedModel = 'fixture/model-b'
  rejects(validateAgentResult(fixture.result), 'selectedModel')
  const second = createContractFixtures()
  second.result.requestId = ''
  rejects(validateAgentResult(second.result), 'requestId')
})

test('external session requires run, request, native session and complete scope identity', () => {
  const fixture = createContractFixtures()
  delete fixture.result.externalSession.sessionId
  rejects(validateAgentResult(fixture.result), 'externalSession')
  const second = createContractFixtures()
  second.result.externalSession.scopeTicket.normalizedPath = '/private/path'
  rejects(validateAgentResult(second.result), 'externalSession')
})

test('error taxonomy is stable and public error details are bounded', () => {
  assert.deepEqual(ERROR_CATEGORIES, [
    'denied', 'agent-unauthorized', 'model-unauthorized', 'unsupported',
    'invalid-request', 'unavailable', 'timeout', 'cancelled', 'protocol',
    'transport', 'process', 'remote-limit', 'refusal', 'invalid-result',
    'cleanup', 'unknown',
  ])
  const fixture = createContractFixtures()
  fixture.result.status = 'failed'
  fixture.result.stopReason = 'error'
  fixture.result.error = {
    category: 'protocol', operation: 'start', retryable: false,
    details: [{ field: 'response', reason: 'RAW_RESPONSE' }],
  }
  const checked = validateAgentResult(fixture.result)
  rejects(checked, 'error')
  assert.equal(JSON.stringify(checked).includes('RAW_RESPONSE'), false)
})

test('malformed capability states and duplicate event kinds fail closed', () => {
  const fixture = createContractFixtures()
  fixture.capabilities.operations.submit = 'yes'
  rejects(validateAgentCapabilities(fixture.capabilities), 'operations.submit')
  const second = createContractFixtures()
  second.capabilities.eventKinds = ['started', 'started']
  rejects(validateAgentCapabilities(second.capabilities), 'eventKinds')
})


test('provider and run legacy versions also fail closed', () => {
  for (const version of ['agent-provider/v0', 'agent-provider/v2']) {
    const first = createContractFixtures()
    first.provider.contractVersion = version
    const providerResult = validateAgentProvider(first.provider)
    rejects(providerResult, 'contractVersion')
    assert.equal(providerResult.error.details[0].reason, 'unsupported-version')
    const second = createContractFixtures()
    second.run.contractVersion = version
    const runResult = validateAgentRun(second.run)
    rejects(runResult, 'contractVersion')
    assert.equal(runResult.error.details[0].reason, 'unsupported-version')
  }
})

test('identifier field bytes and diagnostic item counts are bounded', () => {
  const fixture = createContractFixtures()
  fixture.request.requestId = 'x'.repeat(CONTRACT_LIMITS.maxStringBytes + 1)
  rejects(validateAgentRequest(fixture.request), 'requestId')
  const second = createContractFixtures()
  second.result.status = 'failed'
  second.result.stopReason = 'error'
  second.result.error = {
    category: 'unknown', operation: null, retryable: false,
    details: Array.from({ length: CONTRACT_LIMITS.maxErrorDetails + 1 }, () => ({ field: 'result', reason: 'unknown' })),
  }
  rejects(validateAgentResult(second.result), 'error')
})

test('malicious public field names and private paths are not reflected in diagnostics', () => {
  const fixture = createContractFixtures()
  fixture.event.metadata = { '/private/raw-path': 'RAW_PROMPT' }
  const eventResult = validateAgentEvent(fixture.event)
  rejects(eventResult)
  assert.equal(JSON.stringify(eventResult).includes('/private/raw-path'), false)
  const second = createContractFixtures()
  second.result.status = 'failed'
  second.result.stopReason = 'error'
  second.result.error = {
    category: 'protocol', operation: 'start', retryable: false,
    details: [{ field: '/private/raw-path', reason: 'invalid' }],
  }
  const result = validateAgentResult(second.result)
  rejects(result, 'error')
  assert.equal(JSON.stringify(result).includes('/private/raw-path'), false)
})

test('public events reject additional raw payload fields', () => {
  for (const [key, value] of [
    ['prompt', 'RAW_PROMPT'], ['response', 'RAW_RESPONSE'],
    ['env', 'SECRET_ENV'], ['privatePath', '/private/raw-path'],
  ]) {
    const fixture = createContractFixtures()
    fixture.event[key] = value
    const checked = validateAgentEvent(fixture.event)
    rejects(checked, 'event')
    assert.equal(JSON.stringify(checked).includes(value), false)
  }
})
