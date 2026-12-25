import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  KimiContinuationAdapterError,
  createKimiContinuationAdapter,
} from '../adapters/kimi-continuation.js'
import {
  createContractFixtures,
  validateAgentCapabilities,
  validateAgentProvider,
  validateAgentResult,
  validateAgentRun,
} from '../contracts/index.js'

function clone(value) {
  return structuredClone(value)
}

function fixture() {
  const value = createContractFixtures()
  value.request.agentId = 'kimi-code'
  value.request.model = null
  value.request.deadlineMs = Date.now() + 10_000
  value.request.locality = { execution: 'local', inference: 'remote' }
  value.agentAuthorization.strictAgent = 'kimi-code'
  value.modelAuthorization.strictModel = null
  return value
}

function snapshots(value) {
  return {
    binding: value.binding,
    authorization: value.authorization,
    agentAuthorization: value.agentAuthorization,
    modelAuthorization: value.modelAuthorization,
    localityPolicy: value.localityPolicy,
  }
}

function nextRequest(value, text) {
  const request = clone(value.request)
  request.requestId = `request-${text}`
  request.task = [{ type: 'text', text }]
  return request
}

function nativeProvider({ hold = false, mismatchOnResume = false } = {}) {
  const starts = []
  const handles = []
  return {
    starts,
    handles,
    async start(request) {
      starts.push(request)
      let settle
      const terminal = new Promise(resolve => { settle = resolve })
      const handle = {
        id: `native-${starts.length}`,
        externalSessionId: mismatchOnResume && request.resumeSessionId
          ? 'different-session'
          : request.resumeSessionId ?? `session-${starts.length}`,
        result: hold ? terminal : Promise.resolve({
          output: [{ type: 'text', text: `answer:${request.prompt[0].text}` }],
          stopReason: 'completed',
        }),
        disposeCalls: 0,
        async dispose() {
          handle.disposeCalls += 1
          if (hold) settle({ output: [], stopReason: 'aborted' })
        },
      }
      handles.push(handle)
      return handle
    },
  }
}

function setup({ value = fixture(), native = nativeProvider(), execution } = {}) {
  const adapter = createKimiContinuationAdapter({
    nativeProvider: native,
    providerId: 'kimi-code',
    inferenceLocation: 'remote',
    runtimeOwner: 'owner-1',
    resolveExecution: input => execution ? execution(input, value) : snapshots(value),
    resolveWorkspace: () => '/trusted/resolved',
    resolveParent: () => ({ id: 'live-parent' }),
    createRunId: (() => {
      let id = 0
      return () => `run-${++id}`
    })(),
  })
  return { adapter, native, value }
}

async function rejection(promise, category, field) {
  await assert.rejects(promise, error => {
    assert.ok(error instanceof KimiContinuationAdapterError)
    assert.equal(error.agentError.category, category)
    if (field) assert.ok(error.agentError.details.some(detail => detail.field === field))
    return true
  })
}

test('continuation provider exposes validated resume capabilities', () => {
  const { adapter } = setup()
  assert.equal(validateAgentProvider(adapter.provider).ok, true)
  const capabilities = adapter.provider.discover()
  assert.equal(validateAgentCapabilities(capabilities).ok, true)
  assert.equal(capabilities.operations.resume, 'supported')
  assert.equal(capabilities.operations.explicitModel, 'unsupported')
  assert.equal(capabilities.operations.structuredEvents, 'unsupported')
})

test('fresh start and repeated resume preserve scope and chain new run identities', async () => {
  const { adapter, native, value } = setup()
  const first = await adapter.provider.start(nextRequest(value, 'first'), new AbortController().signal)
  assert.equal(validateAgentRun(first).ok, true)
  const firstResult = await first.result
  assert.equal(validateAgentResult(firstResult).ok, true)
  assert.equal(firstResult.status, 'completed')
  assert.equal(firstResult.output[0].text, 'answer:first')
  assert.equal(firstResult.externalSession.sessionId, 'session-1')
  assert.equal(firstResult.externalSession.runId, first.runId)

  const second = await adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'second'),
    externalSession: firstResult.externalSession,
  }, new AbortController().signal)
  const secondResult = await second.result
  assert.equal(validateAgentResult(secondResult).ok, true)
  assert.equal(secondResult.output[0].text, 'answer:second')
  assert.notEqual(second.runId, first.runId)
  assert.notEqual(second.requestId, first.requestId)
  assert.equal(native.starts[1].resumeSessionId, firstResult.externalSession.sessionId)
  assert.equal(native.starts[1].resumeMethod, 'resume')
  assert.equal(secondResult.externalSession.runId, first.runId)
  assert.equal(secondResult.externalSession.requestId, first.requestId)
  assert.equal(secondResult.externalSession.nativeRunId, first.nativeRunId)

  const third = await adapter.provider.resume({
    run: second,
    request: nextRequest(value, 'third'),
    externalSession: secondResult.externalSession,
    method: 'load',
  }, new AbortController().signal)
  const thirdResult = await third.result
  assert.equal(validateAgentResult(thirdResult).ok, true)
  assert.equal(native.starts[2].resumeMethod, 'load')
  assert.notEqual(third.runId, second.runId)
  assert.equal(thirdResult.externalSession.runId, first.runId)
  assert.equal(thirdResult.externalSession.requestId, first.requestId)
  assert.equal(thirdResult.externalSession.nativeRunId, first.nativeRunId)
  assert.equal(thirdResult.externalSession.sessionId, firstResult.externalSession.sessionId)
})

test('independent fresh starts never share ACP sessions or replay earlier prompts', async () => {
  const { adapter, native, value } = setup()
  const first = await adapter.provider.start(nextRequest(value, 'first'), new AbortController().signal)
  const second = await adapter.provider.start(nextRequest(value, 'second'), new AbortController().signal)
  const firstResult = await first.result
  const secondResult = await second.result
  assert.notEqual(firstResult.externalSession.sessionId, secondResult.externalSession.sessionId)
  assert.equal(native.starts[1].resumeSessionId, undefined)
  assert.deepEqual(native.starts[1].prompt, [{ type: 'text', text: 'second' }])
  assert.doesNotMatch(JSON.stringify(secondResult), /answer:first/)
})

test('cross-owner revalidation denies resume before native dispatch', async () => {
  const { adapter, native, value } = setup()
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  const firstResult = await first.result
  value.binding.principal.subjectId = 'owner-2'
  await rejection(adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'denied'),
    externalSession: firstResult.externalSession,
  }, new AbortController().signal), 'denied', 'principal')
  assert.equal(native.starts.length, 1)
})

test('stale authorization revisions deny resume before native dispatch', async () => {
  const { adapter, native, value } = setup()
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  const firstResult = await first.result
  value.authorization.revision = 'authorization-rev-2'
  await rejection(adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'stale'),
    externalSession: firstResult.externalSession,
  }, new AbortController().signal), 'denied')
  assert.equal(native.starts.length, 1)
})

test('cloned runs and arbitrary session ids cannot acquire continuation authority', async () => {
  const { adapter, native, value } = setup()
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  const firstResult = await first.result
  await rejection(adapter.provider.resume({
    run: { ...first },
    request: nextRequest(value, 'clone'),
    externalSession: firstResult.externalSession,
  }, new AbortController().signal), 'denied', 'externalSession')
  await rejection(adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'forged'),
    externalSession: { ...firstResult.externalSession, sessionId: 'arbitrary-session' },
  }, new AbortController().signal), 'denied', 'externalSession')
  assert.equal(native.starts.length, 1)
})

test('an unfinished prior run cannot be resumed', async () => {
  const native = nativeProvider({ hold: true })
  const { adapter, value } = setup({ native })
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  await rejection(adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'early'),
    externalSession: createContractFixtures().externalSession,
  }, new AbortController().signal), 'denied', 'externalSession')
  await first.cancel()
  assert.equal((await first.result).status, 'cancelled')
  assert.equal(native.handles[0].disposeCalls, 1)
})

test('disclosure revocation during resume returns no generated text', async () => {
  let denyDisclosure = false
  const { adapter, value } = setup({
    execution: (input, current) => {
      const currentSnapshots = snapshots(current)
      if (denyDisclosure && input.phase === 'disclose') {
        currentSnapshots.authorization = { ...current.authorization, decision: 'deny' }
      }
      return currentSnapshots
    },
  })
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  const firstResult = await first.result
  denyDisclosure = true
  const second = await adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'secret-output'),
    externalSession: firstResult.externalSession,
  }, new AbortController().signal)
  const secondResult = await second.result
  assert.equal(secondResult.status, 'failed')
  assert.equal(secondResult.error.category, 'denied')
  assert.deepEqual(secondResult.output, [])
  assert.doesNotMatch(JSON.stringify(secondResult.output), /secret-output/)
  assert.doesNotMatch(JSON.stringify(secondResult.error), /secret-output/)
})

test('a changed native session id fails result acceptance without disclosure', async () => {
  const native = nativeProvider({ mismatchOnResume: true })
  const { adapter, value } = setup({ native })
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  const firstResult = await first.result
  const second = await adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'must-not-leak'),
    externalSession: firstResult.externalSession,
  }, new AbortController().signal)
  const secondResult = await second.result
  assert.equal(secondResult.status, 'failed')
  assert.equal(secondResult.error.category, 'invalid-result')
  assert.deepEqual(secondResult.output, [])
})

test('invalid continuation methods and runtime owner mismatches fail before native work', async () => {
  const { adapter, native, value } = setup()
  const first = await adapter.provider.start(value.request, new AbortController().signal)
  const firstResult = await first.result
  await rejection(adapter.provider.resume({
    run: first,
    request: nextRequest(value, 'invalid-method'),
    externalSession: firstResult.externalSession,
    method: 'fork',
  }, new AbortController().signal), 'invalid-request', 'resumeMethod')
  assert.equal(native.starts.length, 1)

  value.binding.principal.subjectId = 'other-runtime-owner'
  await rejection(adapter.provider.start(nextRequest(value, 'wrong-owner'), new AbortController().signal),
    'denied', 'principal')
  assert.equal(native.starts.length, 1)
})

test('unload cancels owned active work and blocks later starts', async () => {
  const native = nativeProvider({ hold: true })
  const { adapter, value } = setup({ native })
  const run = await adapter.provider.start(value.request, new AbortController().signal)
  await adapter.dispose()
  await adapter.dispose()
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.cleanup, 'quiescent')
  assert.equal(native.handles[0].disposeCalls, 1)
  await rejection(adapter.provider.start(nextRequest(value, 'after-unload'), new AbortController().signal),
    'cancelled', 'lifecycle')
  assert.equal(native.starts.length, 1)
})
