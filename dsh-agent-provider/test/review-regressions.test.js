import { test } from 'node:test'
import assert from 'node:assert/strict'

import * as contracts from '../contracts/index.js'

const {
  acceptAgentResult,
  acceptAgentRun,
  authorizeDisclosure,
  authorizeResume,
  beginAgentRun,
  classifyCleanup,
  createContractFixtures,
  decideRunControl,
  validateAgentResult,
  validateCost,
} = contracts

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function localityPolicy(fixture) {
  return {
    execution: { location: 'local', state: 'supported' },
    inference: { location: 'remote', state: 'supported' },
    authorizationRevision: fixture.authorization.revision,
  }
}

function base() {
  const fixture = createContractFixtures()
  return {
    fixture,
    value: {
      request: fixture.request,
      runId: 'run-2',
      binding: fixture.binding,
      authorization: fixture.authorization,
      agentAuthorization: fixture.agentAuthorization,
      modelAuthorization: fixture.modelAuthorization,
      localityPolicy: localityPolicy(fixture),
      capabilities: fixture.capabilities,
      lifecycle: { cancelled: false, disposed: false },
      nowMs: 1000,
    },
  }
}

function acceptInitial(scenario) {
  const decision = beginAgentRun({ ...scenario.value, runId: scenario.fixture.run.runId })
  const accepted = acceptAgentRun({
    decision, request: scenario.fixture.request, run: scenario.fixture.run,
  })
  assert.equal(accepted.ok, true)
  return accepted.value
}

function disclosureInput() {
  const scenario = base()
  scenario.value.runId = scenario.fixture.run.runId
  scenario.value.accepted = acceptInitial(scenario)
  scenario.value.disclosure = scenario.fixture.disclosure
  return scenario
}

function resumeInput() {
  const scenario = base()
  scenario.value.accepted = acceptInitial(scenario)
  scenario.value.request = clone(scenario.fixture.request)
  scenario.value.request.requestId = 'request-2'
  scenario.value.runId = 'run-2'
  scenario.value.externalSession = scenario.fixture.result.externalSession
  return scenario
}

function expectRejection(result, category, field) {
  assert.equal(result?.ok, false)
  assert.equal(result.error.category, category)
  if (Object.hasOwn(result, 'fallback')) assert.equal(result.fallback, 'none')
  if (field) assert.ok(result.error.details.some(detail => detail.field === field))
}

test('P1-1 disclosure and resume cannot move an originally accepted run to another workspace, binding or revision', () => {
  for (const phase of ['disclose', 'resume']) {
    for (const change of ['workspace', 'binding', 'revision']) {
      const scenario = phase === 'disclose' ? disclosureInput() : resumeInput()
      const { request, binding, authorization } = scenario.value
      if (scenario.value.externalSession) {
        scenario.value.externalSession = clone(scenario.value.externalSession)
      }
      if (change === 'workspace') {
        binding.workspace.id = 'workspace-2'
        request.scopeTicket.workspaceId = 'workspace-2'
        request.workspaceBinding.workspaceId = 'workspace-2'
        if (scenario.value.externalSession) scenario.value.externalSession.scopeTicket.workspaceId = 'workspace-2'
      } else if (change === 'binding') {
        binding.bindingId = 'binding-2'
        authorization.bindingId = 'binding-2'
        request.scopeTicket.bindingId = 'binding-2'
        request.workspaceBinding.bindingId = 'binding-2'
        if (scenario.value.externalSession) scenario.value.externalSession.scopeTicket.bindingId = 'binding-2'
      } else {
        binding.revision = 'binding-rev-2'
        request.scopeTicket.bindingRevision = 'binding-rev-2'
        request.workspaceBinding.revision = 'binding-rev-2'
        if (scenario.value.externalSession) scenario.value.externalSession.scopeTicket.bindingRevision = 'binding-rev-2'
      }
      const decide = phase === 'disclose' ? authorizeDisclosure : authorizeResume
      const result = decide(scenario.value)
      expectRejection(result, 'denied', 'acceptedScope')
      assert.ok(result.error.details.some(detail => detail.reason === 'stale'))
      assert.equal(beginAgentRun({ ...scenario.value, runId: `fresh-${phase}-${change}` }).ok, true)
    }
  }
  const scenario = disclosureInput()
  scenario.value.runId = 'another-run'
  expectRejection(authorizeDisclosure(scenario.value), 'denied', 'runIdentity')
})

test('P1-2 trusted locality cannot be widened by null caller constraints at any gate', () => {
  for (const phase of ['begin', 'disclose', 'resume']) {
    const scenario = phase === 'begin' ? base() : phase === 'disclose' ? disclosureInput() : resumeInput()
    scenario.value.request.locality = { execution: null, inference: null }
    scenario.value.capabilities.executionLocation = 'remote'
    const decide = phase === 'begin' ? beginAgentRun : phase === 'disclose' ? authorizeDisclosure : authorizeResume
    expectRejection(decide(scenario.value), 'denied', 'localityPolicy.execution')
  }
  let adapterCalls = 0
  for (const phase of ['begin', 'disclose', 'resume']) {
    for (const axis of ['execution', 'inference']) {
      for (const [state, category] of [
        ['denied', 'denied'], ['unsupported', 'unsupported'], ['unknown', 'unknown'],
      ]) {
        const scenario = phase === 'begin' ? base() : phase === 'disclose' ? disclosureInput() : resumeInput()
        scenario.value.localityPolicy[axis].state = state
        const decide = phase === 'begin' ? beginAgentRun : phase === 'disclose' ? authorizeDisclosure : authorizeResume
        const result = decide(scenario.value)
        if (result.ok) adapterCalls += 1
        expectRejection(result, category, `localityPolicy.${axis}`)
      }
    }
  }
  assert.equal(adapterCalls, 0)
  const stale = base()
  stale.value.localityPolicy.authorizationRevision = 'authorization-rev-0'
  expectRejection(beginAgentRun(stale.value), 'denied', 'localityPolicy')
})

test('P1-3 begin and resume require all terminal operations before any adapter call', () => {
  let adapterCalls = 0
  for (const phase of ['begin', 'resume']) {
    for (const operation of phase === 'begin' ? ['submit', 'finalResult'] : ['resume', 'finalResult']) {
      for (const [state, category] of [
        ['denied', 'denied'], ['unsupported', 'unsupported'], ['unknown', 'unknown'],
      ]) {
        const scenario = phase === 'begin' ? base() : resumeInput()
        scenario.value.capabilities.operations[operation] = state
        const decide = phase === 'begin' ? beginAgentRun : authorizeResume
        const decision = decide(scenario.value)
        if (decision.ok) adapterCalls += 1
        expectRejection(decision, category, `operations.${operation}`)
      }
    }
  }
  assert.equal(adapterCalls, 0)
})

test('P1-4 result acceptance binds accepted decisions and initial/resume session identity', () => {
  assert.equal(typeof acceptAgentResult, 'function')
  const initial = disclosureInput()
  assert.equal(acceptAgentResult({
    result: initial.fixture.result, accepted: initial.value.accepted,
  }).ok, true)

  const resume = resumeInput()
  const resumeDecision = authorizeResume(resume.value)
  assert.equal(resumeDecision.ok, true)
  const run = {
    ...resume.fixture.run,
    runId: 'run-2', requestId: 'request-2', nativeRunId: 'native-run-2',
  }
  const accepted = acceptAgentRun({ decision: resumeDecision, request: resume.value.request, run })
  assert.equal(accepted.ok, true)
  const result = clone(resume.fixture.result)
  result.runId = 'run-2'
  result.requestId = 'request-2'
  result.nativeRunId = 'native-run-2'
  assert.equal(acceptAgentResult({ result, accepted: accepted.value }).ok, true)

  const explicitUnknown = clone(resume.fixture.result)
  explicitUnknown.selectedModel = null
  expectRejection(acceptAgentResult({
    result: explicitUnknown, accepted: initial.value.accepted,
  }), 'invalid-result', 'selectedModel')

  for (const [field, value] of [
    ['runId', 'other-run'], ['requestId', 'other-request'],
    ['agentId', 'agent-2'], ['nativeRunId', 'other-native-run'],
  ]) {
    const mismatched = clone(resume.fixture.result)
    mismatched[field] = value
    expectRejection(acceptAgentResult({
      result: mismatched, accepted: initial.value.accepted,
    }), 'invalid-result', field)
  }
  const wrongRequestedModel = clone(resume.fixture.result)
  wrongRequestedModel.requestedModel = null
  expectRejection(acceptAgentResult({
    result: wrongRequestedModel, accepted: initial.value.accepted,
  }), 'invalid-result', 'requestedModel')

  const wrongInitialOrigin = clone(resume.fixture.result)
  wrongInitialOrigin.externalSession.runId = 'previous-run'
  expectRejection(acceptAgentResult({
    result: wrongInitialOrigin, accepted: initial.value.accepted,
  }), 'invalid-result', 'externalSession.runId')
  const wrongOrigin = clone(result)
  wrongOrigin.externalSession.runId = 'run-2'
  expectRejection(acceptAgentResult({
    result: wrongOrigin, accepted: accepted.value,
  }), 'invalid-result', 'externalSession.runId')
})

test('P1-5 every gate requires valid trusted nowMs and rejects expiry without adapter calls', () => {
  let adapterCalls = 0
  for (const phase of ['begin', 'disclose', 'resume']) {
    for (const nowMs of [undefined, null, 'unknown', -1, 1.5]) {
      const scenario = phase === 'begin' ? base() : phase === 'disclose' ? disclosureInput() : resumeInput()
      scenario.value.nowMs = nowMs
      const decide = phase === 'begin' ? beginAgentRun : phase === 'disclose' ? authorizeDisclosure : authorizeResume
      const result = decide(scenario.value)
      if (result.ok) adapterCalls += 1
      expectRejection(result, 'invalid-request', 'nowMs')
    }
    const expired = phase === 'begin' ? base() : phase === 'disclose' ? disclosureInput() : resumeInput()
    expired.value.nowMs = expired.value.request.deadlineMs
    const decide = phase === 'begin' ? beginAgentRun : phase === 'disclose' ? authorizeDisclosure : authorizeResume
    expectRejection(decide(expired.value), 'timeout', 'deadlineMs')
  }
  assert.equal(adapterCalls, 0)
})

test('P2-1 missing resume session is a contract rejection rather than an exception', () => {
  const scenario = resumeInput()
  delete scenario.value.externalSession
  let result
  assert.doesNotThrow(() => { result = authorizeResume(scenario.value) })
  expectRejection(result, 'invalid-request', 'externalSession')
  assert.equal(result.error.details[0].reason, 'missing')
})

test('P2-2 cross-provider cancel and dispose are denied', () => {
  for (const action of ['cancel', 'dispose']) {
    const fixture = createContractFixtures()
    fixture.capabilities.providerId = 'agent-2'
    expectRejection(decideRunControl({
      action, run: fixture.run, runId: fixture.run.runId, capabilities: fixture.capabilities,
    }), 'agent-unauthorized', 'providerId')
  }
})

test('P2-3 contradictory status, stop reason and error category are rejected', () => {
  for (const [status, stopReason, category] of [
    ['cancelled', 'completed', 'cancelled'],
    ['failed', 'completed', 'transport'],
    ['timeout', 'cancelled', 'timeout'],
  ]) {
    const fixture = createContractFixtures()
    fixture.result.status = status
    fixture.result.stopReason = stopReason
    fixture.result.error = { category, operation: null, retryable: false, details: [] }
    expectRejection(validateAgentResult(fixture.result), 'invalid-result')
  }
})

test('P2-4 cost amounts and begin run IDs share the 256-byte UTF-8 boundary', () => {
  for (const size of [256, 257]) {
    const fixture = createContractFixtures()
    fixture.cost.sources[0].currency = 'USD'
    fixture.cost.sources[0].amount = '1'.repeat(size)
    assert.equal(validateCost(fixture.cost).ok, size === 256)
    const scenario = base()
    scenario.value.runId = 'r'.repeat(size)
    assert.equal(beginAgentRun(scenario.value).ok, size === 256)
  }
})

test('P2-5 cleanup distinguishes normal completion, confirmed, failed and unknown cancellation', () => {
  const settled = { disposeCompleted: true, processExitObserved: true }
  assert.equal(classifyCleanup({ ...settled, cancelRequested: false, cancelConfirmed: 'not-applicable' }), 'quiescent')
  assert.equal(classifyCleanup({ ...settled, cancelRequested: true, cancelConfirmed: true }), 'quiescent')
  assert.equal(classifyCleanup({ ...settled, cancelRequested: true, cancelConfirmed: false }), 'incomplete')
  assert.equal(classifyCleanup({ ...settled, cancelRequested: true, cancelConfirmed: 'unknown' }), 'unknown')
  assert.equal(classifyCleanup({ ...settled, cancelRequested: 'unknown', cancelConfirmed: 'unknown' }), 'unknown')
  assert.equal(classifyCleanup({ ...settled, cancelRequested: false, cancelConfirmed: true }), 'unknown')
  assert.equal(classifyCleanup({ cancelRequested: false, cancelConfirmed: 'not-applicable', disposeCompleted: false, processExitObserved: true }), 'incomplete')
})


test('accepted records require the actual gated decision and matching provider run', () => {
  const scenario = base()
  const decision = beginAgentRun(scenario.value)
  assert.equal(decision.ok, true)
  expectRejection(acceptAgentRun({
    decision, request: scenario.fixture.request, run: scenario.fixture.run,
  }), 'invalid-request', 'runId')
  expectRejection(acceptAgentRun({
    decision: clone(decision), request: scenario.fixture.request, run: scenario.fixture.run,
  }), 'invalid-request', 'decision')

  const run = {
    ...scenario.fixture.run,
    runId: decision.runId,
    acceptedScope: clone(scenario.fixture.scopeTicket),
  }
  run.acceptedScope.workspaceId = 'provider-workspace-2'
  expectRejection(acceptAgentRun({
    decision, request: scenario.fixture.request, run,
  }), 'invalid-request', 'acceptedScope')
})

test('resume decisions must match the new request and provider run', () => {
  const scenario = resumeInput()
  const decision = authorizeResume(scenario.value)
  assert.equal(decision.ok, true)
  const wrongRun = {
    ...scenario.fixture.run,
    runId: 'run-3', requestId: 'request-2', nativeRunId: 'native-run-3',
  }
  expectRejection(acceptAgentRun({
    decision, request: scenario.value.request, run: wrongRun,
  }), 'invalid-request', 'runId')

  const run = {
    ...scenario.fixture.run,
    runId: 'run-2', requestId: 'request-2', nativeRunId: 'native-run-2',
  }
  const wrongRequest = clone(scenario.value.request)
  wrongRequest.requestId = 'request-3'
  expectRejection(acceptAgentRun({
    decision, request: wrongRequest, run,
  }), 'invalid-request', 'runIdentity')
})

test('accepted identity and scope are deep snapshots immune to shared ticket mutation', () => {
  const scenario = base()
  const sharedTicket = clone(scenario.fixture.scopeTicket)
  scenario.fixture.request.scopeTicket = sharedTicket
  scenario.fixture.run.acceptedScope = sharedTicket
  const decision = beginAgentRun({ ...scenario.value, runId: scenario.fixture.run.runId })
  const accepted = acceptAgentRun({
    decision, request: scenario.fixture.request, run: scenario.fixture.run,
  })
  assert.equal(accepted.ok, true)

  sharedTicket.workspaceId = 'workspace-2'
  sharedTicket.bindingRevision = 'binding-rev-2'
  const pristineRequest = createContractFixtures().request
  assert.equal(authorizeDisclosure({
    ...scenario.value,
    request: pristineRequest,
    runId: scenario.fixture.run.runId,
    accepted: accepted.value,
    disclosure: scenario.fixture.disclosure,
  }).ok, true)

  scenario.value.binding.workspace.id = 'workspace-2'
  scenario.value.binding.revision = 'binding-rev-2'
  scenario.fixture.request.workspaceBinding.workspaceId = 'workspace-2'
  scenario.fixture.request.workspaceBinding.revision = 'binding-rev-2'
  const moved = authorizeDisclosure({
    ...scenario.value,
    runId: scenario.fixture.run.runId,
    accepted: accepted.value,
    disclosure: scenario.fixture.disclosure,
  })
  expectRejection(moved, 'denied', 'acceptedScope')
  assert.ok(moved.error.details.some(detail => detail.reason === 'stale'))
})


test('copying every own symbol cannot forge decision or accepted object identity', () => {
  const scenario = disclosureInput()
  const decision = beginAgentRun({ ...base().value, runId: scenario.fixture.run.runId })
  const accepted = scenario.value.accepted
  assert.deepEqual(Object.getOwnPropertySymbols(decision), [])
  assert.deepEqual(Object.getOwnPropertySymbols(accepted), [])

  const forgedDecision = clone(decision)
  for (const symbol of Object.getOwnPropertySymbols(decision)) {
    Object.defineProperty(forgedDecision, symbol, { value: decision[symbol] })
  }
  expectRejection(acceptAgentRun({
    decision: forgedDecision, request: scenario.fixture.request, run: scenario.fixture.run,
  }), 'invalid-request', 'decision')

  const forgedAccepted = clone(accepted)
  for (const symbol of Object.getOwnPropertySymbols(accepted)) {
    Object.defineProperty(forgedAccepted, symbol, { value: accepted[symbol] })
  }
  expectRejection(authorizeDisclosure({
    ...scenario.value, accepted: forgedAccepted,
  }), 'invalid-request', 'accepted')
  expectRejection(acceptAgentResult({
    result: scenario.fixture.result, accepted: forgedAccepted,
  }), 'invalid-request', 'accepted')
})

test('decision and accepted identities fail closed across module instances', async () => {
  const isolated = await import('../contracts/authorization.js?isolated-review')
  const original = disclosureInput()
  expectRejection(isolated.authorizeDisclosure(original.value), 'invalid-request', 'accepted')

  const foreign = disclosureInput()
  const foreignDecision = isolated.beginAgentRun({
    ...foreign.value, runId: foreign.fixture.run.runId,
  })
  expectRejection(acceptAgentRun({
    decision: foreignDecision, request: foreign.fixture.request, run: foreign.fixture.run,
  }), 'invalid-request', 'decision')

  const foreignAccepted = isolated.acceptAgentRun({
    decision: foreignDecision, request: foreign.fixture.request, run: foreign.fixture.run,
  })
  assert.equal(foreignAccepted.ok, true)
  expectRejection(authorizeDisclosure({
    ...foreign.value, accepted: foreignAccepted.value,
  }), 'invalid-request', 'accepted')
})
