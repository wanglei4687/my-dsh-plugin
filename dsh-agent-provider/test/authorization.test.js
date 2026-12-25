import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  acceptAgentRun,
  authorizeDisclosure as rawAuthorizeDisclosure,
  authorizeResume as rawAuthorizeResume,
  beginAgentRun,
  createContractFixtures,
  decideAgentExecution,
  scopeTicketFromTrustedBinding,
} from '../contracts/index.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function authorizeDisclosure(value) {
  return rawAuthorizeDisclosure({ ...value, runId: 'run-1' })
}

function authorizeResume(value) {
  const request = clone(value.request)
  if (request.requestId === value.externalSession.requestId) request.requestId = 'request-2'
  return rawAuthorizeResume({ ...value, request })
}

function input(fixture = createContractFixtures()) {
  const value = {
    request: fixture.request,
    runId: 'run-2',
    binding: fixture.binding,
    authorization: fixture.authorization,
    agentAuthorization: fixture.agentAuthorization,
    modelAuthorization: fixture.modelAuthorization,
    localityPolicy: fixture.localityPolicy,
    capabilities: fixture.capabilities,
    externalSession: fixture.externalSession,
    lifecycle: { cancelled: false, disposed: false },
    nowMs: 1000,
  }
  const decision = beginAgentRun({ ...value, runId: fixture.run.runId })
  const accepted = acceptAgentRun({ decision, request: fixture.request, run: fixture.run })
  assert.equal(accepted.ok, true)
  value.accepted = accepted.value
  return { fixture, value }
}

function denied(result, category, field) {
  assert.equal(result.ok, false)
  assert.equal(result.error.category, category)
  assert.equal(result.fallback, 'none')
  assert.equal(Object.hasOwn(result, 'scopeTicket'), false)
  assert.equal(Object.hasOwn(result, 'disclosure'), false)
  if (field) assert.ok(result.error.details.some(detail => detail.field === field))
}

test('begin accepts a fresh authorized request and returns no alternate selection', () => {
  const { value } = input()
  const result = beginAgentRun(value)
  assert.equal(result.ok, true)
  assert.equal(result.selectedAgent, 'agent-1')
  assert.equal(result.selectedModel, 'fixture/model-a')
  assert.equal(result.fallback, 'none')
  assert.equal(result.runIdentity.runId, 'run-2')
  assert.equal(result.disclosure, null)
})

test('trusted ticket projection strips raw workspace paths', () => {
  const { fixture } = input()
  const result = scopeTicketFromTrustedBinding(fixture)
  assert.equal(result.ok, true)
  assert.equal(JSON.stringify(result.value).includes(fixture.binding.workspace.normalizedPath), false)
  assert.equal(Object.hasOwn(result.value, 'normalizedPath'), false)
})

test('revocation during startup is terminal and wins over cancellation', () => {
  const { value } = input()
  value.authorization.decision = 'deny'
  value.lifecycle.cancelled = true
  denied(beginAgentRun(value), 'denied', 'authorization')
})

test('revocation before disclosure releases no content', () => {
  const { value, fixture } = input()
  value.authorization.decision = 'deny'
  const result = authorizeDisclosure({ ...value, disclosure: fixture.disclosure })
  denied(result, 'denied', 'authorization')
  assert.equal(JSON.stringify(result).includes('Authorized fixture disclosure'), false)
})

test('revocation before resume releases no session authority', () => {
  const { value, fixture } = input()
  value.authorization.decision = 'deny'
  denied(authorizeResume({ ...value, externalSession: fixture.externalSession }), 'denied')
})

for (const [name, mutate, field] of [
  ['owner', binding => { binding.principal.subjectId = 'owner-2' }, 'principal'],
  ['project', binding => { binding.project.key = 'project-2' }, 'project'],
  ['workspace', binding => { binding.workspace.id = 'workspace-2' }, 'workspace'],
  ['parent session', binding => { binding.parentSession.id = 'session-2' }, 'parentSession'],
]) {
  test(`cross-${name} revalidation is stale and cannot disclose`, () => {
    const { value, fixture } = input()
    mutate(value.binding)
    denied(authorizeDisclosure({ ...value, disclosure: fixture.disclosure }), 'denied', field)
  })
}

test('stale binding and authorization revisions require a fresh ticket', () => {
  const first = input()
  first.value.binding.revision = 'binding-rev-2'
  denied(beginAgentRun(first.value), 'denied', 'bindingRevision')
  const second = input()
  second.value.authorization.revision = 'authorization-rev-2'
  denied(beginAgentRun(second.value), 'denied', 'authorizationRevision')
  const third = input()
  third.value.agentAuthorization.authorizationRevision = 'authorization-rev-0'
  denied(beginAgentRun(third.value), 'denied', 'agentAuthorizationRevision')
})

test('strict agent is exact-or-null and null never selects a replacement', () => {
  const first = input()
  first.value.agentAuthorization.strictAgent = null
  denied(beginAgentRun(first.value), 'agent-unauthorized', 'strictAgent')
  const second = input()
  second.value.agentAuthorization.strictAgent = 'agent-2'
  denied(beginAgentRun(second.value), 'agent-unauthorized', 'strictAgent')
})

test('strict model is exact-or-null in both directions', () => {
  const first = input()
  first.value.modelAuthorization.strictModel = null
  denied(beginAgentRun(first.value), 'model-unauthorized', 'strictModel')
  const second = input()
  second.value.request.model = null
  second.value.modelAuthorization.strictModel = 'fixture/model-a'
  denied(beginAgentRun(second.value), 'model-unauthorized', 'strictModel')
  const third = input()
  third.value.request.model = null
  third.value.modelAuthorization.strictModel = null
  assert.equal(beginAgentRun(third.value).ok, true)
})

for (const [state, category] of [
  ['denied', 'agent-unauthorized'], ['unsupported', 'unsupported'], ['unknown', 'unknown'],
]) {
  test(`agent ${state} does not trigger fallback`, () => {
    const { value } = input()
    value.agentAuthorization.state = state
    denied(beginAgentRun(value), category)
  })
}

for (const [state, category] of [
  ['denied', 'model-unauthorized'], ['unsupported', 'unsupported'], ['unknown', 'unknown'],
]) {
  test(`model ${state} does not trigger fallback`, () => {
    const { value } = input()
    value.modelAuthorization.state = state
    denied(beginAgentRun(value), category)
  })
}

test('unsupported, unknown and denied execution operations never fall back', () => {
  for (const [state, category] of [
    ['unsupported', 'unsupported'], ['unknown', 'unknown'], ['denied', 'denied'],
  ]) {
    const { value } = input()
    value.capabilities.operations.submit = state
    denied(beginAgentRun(value), category, 'operations.submit')
  }
})

test('explicit model denial is independent and static null needs no override capability', () => {
  const first = input()
  first.value.capabilities.operations.explicitModel = 'denied'
  denied(beginAgentRun(first.value), 'model-unauthorized', 'operations.explicitModel')
  const second = input()
  second.value.capabilities.operations.explicitModel = 'unsupported'
  denied(beginAgentRun(second.value), 'unsupported', 'operations.explicitModel')
  second.value.request.model = null
  second.value.modelAuthorization.strictModel = null
  assert.equal(beginAgentRun(second.value).ok, true)
})

test('non-text ACP content is rejected before dispatch', () => {
  const { value } = input()
  value.request.task = [{ type: 'image', mediaType: 'image/png', data: 'AA==' }]
  value.capabilities.content.image = false
  denied(beginAgentRun(value), 'unsupported', 'content.image')
})

test('execution and inference locality are checked independently', () => {
  const first = input()
  first.value.capabilities.executionLocation = 'remote'
  denied(beginAgentRun(first.value), 'denied', 'localityPolicy.execution')
  const second = input()
  second.value.capabilities.inferenceLocation = 'local'
  denied(beginAgentRun(second.value), 'denied', 'localityPolicy.inference')
  const third = input()
  third.value.capabilities.executionLocation = 'remote'
  third.value.capabilities.inferenceLocation = 'local'
  third.value.request.locality = { execution: 'remote', inference: 'local' }
  third.value.localityPolicy.execution.location = 'remote'
  third.value.localityPolicy.inference.location = 'local'
  assert.equal(beginAgentRun(third.value).ok, true)
})

test('expired deadline and cancellation fail before startup', () => {
  const first = input()
  first.value.nowMs = first.value.request.deadlineMs
  denied(beginAgentRun(first.value), 'timeout', 'deadlineMs')
  const second = input()
  second.value.lifecycle.cancelled = true
  denied(beginAgentRun(second.value), 'cancelled', 'lifecycle')
})

test('disclosure enforces bytes, item count and per-type policy', () => {
  const first = input()
  const disclosure = [{ type: 'text', text: 'authorized' }]
  assert.equal(authorizeDisclosure({ ...first.value, disclosure }).ok, true)
  const second = input()
  denied(authorizeDisclosure({ ...second.value, disclosure: [{ type: 'text', text: 'x'.repeat(5000) }] }), 'invalid-result', 'disclosure')
  const third = input()
  denied(authorizeDisclosure({
    ...third.value,
    disclosure: [{ type: 'image', mediaType: 'image/png', data: 'AA==' }],
  }), 'denied', 'disclosurePolicy.image')
})

test('resume requires fresh run/request identity and the same agent/model/session scope', () => {
  const first = input()
  assert.equal(authorizeResume({ ...first.value, externalSession: first.fixture.externalSession }).ok, true)
  const second = input()
  denied(authorizeResume({
    ...second.value,
    runId: second.fixture.externalSession.runId,
    externalSession: second.fixture.externalSession,
  }), 'invalid-request', 'runIdentity')
  const third = input()
  third.fixture.externalSession.agentId = 'agent-2'
  denied(authorizeResume({ ...third.value, externalSession: third.fixture.externalSession }), 'denied', 'externalSession')
  const fourth = input()
  fourth.fixture.externalSession.scopeTicket = clone(fourth.fixture.scopeTicket)
  fourth.fixture.externalSession.scopeTicket.workspaceId = 'workspace-2'
  denied(authorizeResume({ ...fourth.value, externalSession: fourth.fixture.externalSession }), 'denied', 'externalSession.scopeTicket')
})

test('unknown lifecycle phases fail closed', () => {
  const { value } = input()
  denied(decideAgentExecution({ ...value, phase: 'restart' }), 'invalid-request', 'phase')
})


test('platform instance and generation changes are stale', () => {
  for (const [field, value] of [['instanceId', 'instance-2'], ['generation', 'generation-2']]) {
    const scenario = input()
    scenario.value.binding.platform[field] = value
    denied(beginAgentRun(scenario.value), 'denied', 'platform')
  }
})

test('agent and model revocation is rechecked before disclosure and resume', () => {
  for (const phase of ['disclose', 'resume']) {
    for (const [field, category] of [
      ['agentAuthorization', 'agent-unauthorized'],
      ['modelAuthorization', 'model-unauthorized'],
    ]) {
      const scenario = input()
      scenario.value[field].state = 'denied'
      const extra = phase === 'disclose'
        ? { disclosure: scenario.fixture.disclosure }
        : { externalSession: scenario.fixture.externalSession }
      const decide = phase === 'disclose' ? authorizeDisclosure : authorizeResume
      denied(decide({ ...scenario.value, ...extra }), category)
    }
  }
})

test('repeated resume retains the accepted origin session lineage', () => {
  const scenario = input()
  const firstRequest = { ...clone(scenario.fixture.request), requestId: 'request-2' }
  const firstDecision = rawAuthorizeResume({
    ...scenario.value,
    request: firstRequest,
    externalSession: scenario.fixture.externalSession,
  })
  assert.equal(firstDecision.ok, true)
  const resumedRun = {
    ...scenario.fixture.run,
    runId: 'run-2',
    requestId: 'request-2',
    nativeRunId: 'native-run-2',
  }
  const accepted = acceptAgentRun({ decision: firstDecision, request: firstRequest, run: resumedRun })
  assert.equal(accepted.ok, true)
  const secondDecision = rawAuthorizeResume({
    ...scenario.value,
    accepted: accepted.value,
    request: { ...clone(scenario.fixture.request), requestId: 'request-3' },
    runId: 'run-3',
    externalSession: scenario.fixture.externalSession,
  })
  assert.equal(secondDecision.ok, true)
})

test('resume rejects reuse of the prior request identity', () => {
  const scenario = input()
  scenario.value.request.requestId = scenario.fixture.externalSession.requestId
  denied(rawAuthorizeResume({
    ...scenario.value,
    externalSession: scenario.fixture.externalSession,
  }), 'invalid-request', 'runIdentity')
})

test('disclosure item limits reject even zero-byte text blocks', () => {
  const scenario = input()
  const disclosure = Array.from({ length: 33 }, () => ({ type: 'text', text: '' }))
  denied(authorizeDisclosure({ ...scenario.value, disclosure }), 'invalid-result', 'disclosure')
})
