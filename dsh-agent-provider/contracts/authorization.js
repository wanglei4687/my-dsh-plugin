import { CONTRACT_LIMITS, CONTRACT_VERSION } from './constants.js'
import {
  contentBytes,
  utf8ByteLength,
  validateAgentCapabilities,
  validateAgentRequest,
  validateAgentResult,
  validateAgentRun,
  validateExternalSession,
  validateScopeTicket,
} from './validation.js'

const DECISION_SNAPSHOT = new WeakMap()
const ACCEPTED_SNAPSHOT = new WeakMap()

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function frozenCopy(value) {
  if (Array.isArray(value)) return deepFreeze(value.map(frozenCopy))
  if (value !== null && typeof value === 'object') {
    const copy = {}
    for (const [key, child] of Object.entries(value)) copy[key] = frozenCopy(child)
    return deepFreeze(copy)
  }
  return value
}

function brandDecision(decision) {
  const snapshot = frozenCopy(decision)
  deepFreeze(decision)
  DECISION_SNAPSHOT.set(decision, snapshot)
  return decision
}

function decisionSnapshot(decision) {
  return decision !== null && typeof decision === 'object'
    ? DECISION_SNAPSHOT.get(decision) ?? null : null
}

function acceptedSnapshot(accepted) {
  return accepted !== null && typeof accepted === 'object'
    ? ACCEPTED_SNAPSHOT.get(accepted) ?? null : null
}

function makeError(category, operation, field, reason) {
  return {
    category,
    operation,
    retryable: false,
    details: [{ field, reason }],
  }
}

function reject(category, operation, field, reason) {
  return { ok: false, error: makeError(category, operation, field, reason), fallback: 'none' }
}

function validationFailure(checked, operation) {
  if (checked.ok) return null
  return {
    ok: false,
    error: { ...checked.error, operation },
    fallback: 'none',
  }
}

function ticketFromBinding(binding, authorization) {
  return {
    contractVersion: CONTRACT_VERSION,
    operation: 'agent.execute',
    platform: {
      name: binding.platform.name,
      instanceId: binding.platform.instanceId,
      generation: binding.platform.generation,
    },
    principal: {
      issuer: binding.principal.issuer,
      subjectId: binding.principal.subjectId,
      profileId: binding.principal.profileId,
    },
    project: {
      originInstanceId: binding.project.originInstanceId,
      key: binding.project.key,
    },
    workspaceId: binding.workspace.id,
    parentSession: {
      id: binding.parentSession.id,
      revision: binding.parentSession.revision,
    },
    bindingId: binding.bindingId,
    bindingRevision: binding.revision,
    authorizationRevision: authorization.revision,
  }
}

export function scopeTicketFromTrustedBinding({ binding, authorization } = {}) {
  try {
    const ticket = ticketFromBinding(binding, authorization)
    return validateScopeTicket(ticket)
  } catch {
    return reject('invalid-request', 'start', 'binding', 'missing')
  }
}

function sameScope(ticket, binding, authorization) {
  if (!ticket || !binding || !authorization) return 'binding'
  if (ticket.platform.name !== binding.platform?.name ||
    ticket.platform.instanceId !== binding.platform?.instanceId ||
    ticket.platform.generation !== binding.platform?.generation) return 'platform'
  if (ticket.principal.issuer !== binding.principal?.issuer ||
    ticket.principal.subjectId !== binding.principal?.subjectId ||
    ticket.principal.profileId !== binding.principal?.profileId) return 'principal'
  if (ticket.project.originInstanceId !== binding.project?.originInstanceId ||
    ticket.project.key !== binding.project?.key) return 'project'
  if (ticket.workspaceId !== binding.workspace?.id) return 'workspace'
  if (ticket.parentSession.id !== binding.parentSession?.id ||
    ticket.parentSession.revision !== binding.parentSession?.revision) return 'parentSession'
  if (ticket.bindingId !== binding.bindingId) return 'bindingId'
  if (ticket.bindingRevision !== binding.revision) return 'bindingRevision'
  if (authorization.bindingId !== binding.bindingId || authorization.operation !== 'agent.execute') {
    return 'authorization'
  }
  if (ticket.authorizationRevision !== authorization.revision) return 'authorizationRevision'
  return null
}

function sameTicket(left, right) {
  return left.contractVersion === right.contractVersion && left.operation === right.operation &&
    left.platform.name === right.platform.name &&
    left.platform.instanceId === right.platform.instanceId &&
    left.platform.generation === right.platform.generation &&
    left.principal.issuer === right.principal.issuer &&
    left.principal.subjectId === right.principal.subjectId &&
    left.principal.profileId === right.principal.profileId &&
    left.project.originInstanceId === right.project.originInstanceId &&
    left.project.key === right.project.key && left.workspaceId === right.workspaceId &&
    left.parentSession.id === right.parentSession.id &&
    left.parentSession.revision === right.parentSession.revision &&
    left.bindingId === right.bindingId && left.bindingRevision === right.bindingRevision &&
    left.authorizationRevision === right.authorizationRevision
}

function matchingScopeDenial(binding, authorization) {
  return binding && authorization && authorization.bindingId === binding.bindingId &&
    authorization.operation === 'agent.execute' && authorization.decision === 'deny'
}

function checkRequestBindings(request, binding) {
  const workspace = request.workspaceBinding
  if (workspace.bindingId !== binding.bindingId || workspace.revision !== binding.revision ||
    workspace.workspaceId !== binding.workspace.id) return 'workspaceBinding'
  const parent = request.parentSessionBinding
  if (parent.id !== binding.parentSession.id || parent.revision !== binding.parentSession.revision) {
    return 'parentSessionBinding'
  }
  return null
}

function checkSelectionPolicy(policy, strictField, requested, category, operation) {
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy) ||
    Object.keys(policy).length !== 3 || !Object.hasOwn(policy, strictField) ||
    !Object.hasOwn(policy, 'state') || !Object.hasOwn(policy, 'authorizationRevision')) {
    return reject(category, operation, strictField, 'missing')
  }
  if (policy.state === 'denied') return reject(category, operation, strictField, 'denied')
  if (policy[strictField] !== requested) return reject(category, operation, strictField, 'mismatch')
  if (policy.state === 'unsupported') return reject('unsupported', operation, strictField, 'unsupported')
  if (policy.state !== 'supported') return reject('unknown', operation, strictField, 'unknown')
  return null
}

function checkOperation(capabilities, name, operation, category = null) {
  const state = capabilities.operations[name]
  if (state === 'supported') return null
  if (state === 'denied') return reject(category ?? 'denied', operation, `operations.${name}`, 'denied')
  if (state === 'unsupported') {
    return reject('unsupported', operation, `operations.${name}`, 'unsupported')
  }
  return reject('unknown', operation, `operations.${name}`, 'unknown')
}

function contentTypes(content) {
  return new Set(content.map(block => block.type))
}

function checkContentSupport(capabilities, content, operation) {
  for (const type of contentTypes(content)) {
    if (capabilities.content[type] !== true) {
      return reject('unsupported', operation, `content.${type}`, 'unsupported')
    }
  }
  return null
}

function requestContent(request) {
  return [
    ...request.task,
    ...(request.contextSnapshot?.content ?? []),
    ...(request.memoryGrant?.content ?? []),
  ]
}

function checkTrustedLocality(policy, capabilities, authorizationRevision, operation) {
  if (policy === null || typeof policy !== 'object' || Array.isArray(policy) ||
    Object.keys(policy).length !== 3 || !Object.hasOwn(policy, 'execution') ||
    !Object.hasOwn(policy, 'inference') || !Object.hasOwn(policy, 'authorizationRevision')) {
    return reject('denied', operation, 'localityPolicy', 'missing')
  }
  if (policy.authorizationRevision !== authorizationRevision) {
    return reject('denied', operation, 'localityPolicy', 'stale')
  }
  for (const axis of ['execution', 'inference']) {
    const fact = policy[axis]
    const field = `localityPolicy.${axis}`
    if (fact === null || typeof fact !== 'object' || Array.isArray(fact) ||
      Object.keys(fact).length !== 2 || !Object.hasOwn(fact, 'location') ||
      !Object.hasOwn(fact, 'state')) {
      return reject('unknown', operation, field, 'unknown')
    }
    if (fact.state === 'denied') return reject('denied', operation, field, 'denied')
    if (fact.state === 'unsupported') return reject('unsupported', operation, field, 'unsupported')
    if (fact.state !== 'supported') return reject('unknown', operation, field, 'unknown')
    const locations = axis === 'execution' ? ['local', 'remote'] : ['local', 'remote', 'mixed']
    if (fact.location !== null && !locations.includes(fact.location)) {
      return reject('unknown', operation, field, 'unknown')
    }
    const capabilityField = axis === 'execution' ? 'executionLocation' : 'inferenceLocation'
    if (fact.location !== null && capabilities[capabilityField] !== fact.location) {
      return reject('denied', operation, field, 'mismatch')
    }
  }
  return null
}

function checkCallerLocality(request, capabilities, operation) {
  if (request.locality.execution !== null &&
    request.locality.execution !== capabilities.executionLocation) {
    return reject('denied', operation, 'executionLocation', 'mismatch')
  }
  if (request.locality.inference !== null &&
    request.locality.inference !== capabilities.inferenceLocation) {
    return reject('denied', operation, 'inferenceLocation', 'mismatch')
  }
  return null
}

function checkDisclosure(request, capabilities, disclosure) {
  const bytes = contentBytes(disclosure)
  if (bytes === null) return reject('invalid-result', 'disclose', 'disclosure', 'invalid')
  if (bytes > request.limits.maxDisclosureBytes || bytes > request.limits.maxOutputBytes ||
    disclosure.length > CONTRACT_LIMITS.maxContentBlocks) {
    return reject('invalid-result', 'disclose', 'disclosure', 'limit-exceeded')
  }
  for (const type of contentTypes(disclosure)) {
    if (request.disclosurePolicy.content[type] !== true) {
      return reject('denied', 'disclose', `disclosurePolicy.${type}`, 'denied')
    }
  }
  return checkContentSupport(capabilities, disclosure, 'disclose')
}

function checkAcceptedExecution({ phase, request, runId, accepted, binding, authorization, externalSession }) {
  const record = acceptedSnapshot(accepted)
  if (record === null) return reject('invalid-request', phase, 'accepted', 'missing')
  const acceptedRun = record.run
  if (record.decision.runId !== acceptedRun.runId ||
    record.decision.requestId !== acceptedRun.requestId ||
    record.decision.agentId !== acceptedRun.agentId ||
    !sameTicket(record.decision.scopeTicket, acceptedRun.acceptedScope) ||
    !sameTicket(record.request.scopeTicket, acceptedRun.acceptedScope)) {
    return reject('denied', phase, 'accepted', 'mismatch')
  }
  if (!sameTicket(request.scopeTicket, acceptedRun.acceptedScope) ||
    sameScope(acceptedRun.acceptedScope, binding, authorization) !== null) {
    return reject('denied', phase, 'acceptedScope', 'stale')
  }
  if (request.agentId !== acceptedRun.agentId) {
    return reject('denied', phase, 'runIdentity', 'mismatch')
  }
  if (phase === 'disclose') {
    if (runId !== acceptedRun.runId || request.requestId !== acceptedRun.requestId) {
      return reject('denied', phase, 'runIdentity', 'mismatch')
    }
    return null
  }
  if (runId === acceptedRun.runId || request.requestId === acceptedRun.requestId) {
    return reject('invalid-request', phase, 'runIdentity', 'conflict')
  }
  if (externalSession == null) return reject('invalid-request', phase, 'externalSession', 'missing')
  const sessionCheck = validateExternalSession(externalSession)
  if (!sessionCheck.ok) return validationFailure(sessionCheck, phase)
  if (!sameTicket(externalSession.scopeTicket, acceptedRun.acceptedScope)) {
    return reject('denied', phase, 'externalSession.scopeTicket', 'stale')
  }
  const sessionRun = record.decision.phase === 'resume' ? record.decision.resumeFrom : acceptedRun
  if (externalSession.runId !== sessionRun.runId ||
    externalSession.requestId !== sessionRun.requestId ||
    externalSession.agentId !== sessionRun.agentId ||
    externalSession.nativeRunId !== sessionRun.nativeRunId ||
    externalSession.model !== request.model) {
    return reject('denied', phase, 'externalSession', 'mismatch')
  }
  return null
}

export function decideAgentExecution({
  phase,
  request,
  runId,
  binding,
  authorization,
  agentAuthorization,
  modelAuthorization,
  localityPolicy,
  capabilities,
  lifecycle = {},
  accepted = null,
  externalSession = null,
  disclosure = null,
  nowMs,
} = {}) {
  const operation = phase === 'disclose' ? 'disclose' : phase === 'resume' ? 'resume' : 'start'
  if (!['begin', 'disclose', 'resume'].includes(phase)) {
    return reject('invalid-request', null, 'phase', 'invalid')
  }
  const requestCheck = validateAgentRequest(request)
  if (!requestCheck.ok) return validationFailure(requestCheck, operation)
  const capabilityCheck = validateAgentCapabilities(capabilities)
  if (!capabilityCheck.ok) return validationFailure(capabilityCheck, operation)
  if (typeof runId !== 'string' || runId.length === 0) {
    return reject('invalid-request', operation, 'runId', 'missing')
  }
  if (utf8ByteLength(runId) > CONTRACT_LIMITS.maxStringBytes) {
    return reject('invalid-request', operation, 'runId', 'limit-exceeded')
  }

  if (matchingScopeDenial(binding, authorization)) {
    return reject('denied', operation, 'authorization', 'denied')
  }
  if (lifecycle.cancelled === true) {
    return reject('cancelled', operation, 'lifecycle', 'cancelled')
  }
  if (lifecycle.disposed === true) {
    return reject('cancelled', operation, 'lifecycle', 'disposed')
  }
  if (!binding || !authorization) return reject('denied', operation, 'binding', 'missing')
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    return reject('invalid-request', operation, 'nowMs', nowMs == null ? 'missing' : 'invalid')
  }
  if (nowMs >= request.deadlineMs) {
    return reject('timeout', operation, 'deadlineMs', 'limit-exceeded')
  }

  const staleField = sameScope(request.scopeTicket, binding, authorization)
  if (staleField) return reject('denied', operation, staleField, 'stale')
  const bindingField = checkRequestBindings(request, binding)
  if (bindingField) return reject('denied', operation, bindingField, 'stale')
  if (authorization.decision === 'stale') {
    return reject('denied', operation, 'authorization', 'stale')
  }
  if (authorization.decision !== 'allow') {
    return reject('denied', operation, 'authorization', 'missing')
  }
  if (capabilities.providerId !== request.agentId) {
    return reject('agent-unauthorized', operation, 'agentId', 'mismatch')
  }

  const agentFailure = checkSelectionPolicy(
    agentAuthorization, 'strictAgent', request.agentId, 'agent-unauthorized', operation,
  )
  if (agentFailure) return agentFailure
  const modelFailure = checkSelectionPolicy(
    modelAuthorization, 'strictModel', request.model, 'model-unauthorized', operation,
  )
  if (modelFailure) return modelFailure
  if (agentAuthorization.authorizationRevision !== authorization.revision) {
    return reject('denied', operation, 'agentAuthorizationRevision', 'stale')
  }
  if (modelAuthorization.authorizationRevision !== authorization.revision) {
    return reject('denied', operation, 'modelAuthorizationRevision', 'stale')
  }

  const trustedLocalityFailure = checkTrustedLocality(
    localityPolicy, capabilities, authorization.revision, operation,
  )
  if (trustedLocalityFailure) return trustedLocalityFailure
  const callerLocalityFailure = checkCallerLocality(request, capabilities, operation)
  if (callerLocalityFailure) return callerLocalityFailure

  const operationNames = phase === 'begin'
    ? ['submit', 'finalResult']
    : phase === 'resume' ? ['resume', 'finalResult'] : ['finalResult']
  for (const name of operationNames) {
    const operationFailure = checkOperation(capabilities, name, operation)
    if (operationFailure) return operationFailure
  }
  if (request.model !== null) {
    const modelFailure = checkOperation(capabilities, 'explicitModel', operation, 'model-unauthorized')
    if (modelFailure) return modelFailure
  }

  if (phase !== 'disclose') {
    const contentFailure = checkContentSupport(capabilities, requestContent(request), operation)
    if (contentFailure) return contentFailure
  }
  if (phase !== 'begin') {
    const acceptedFailure = checkAcceptedExecution({
      phase, request, runId, accepted, binding, authorization, externalSession,
    })
    if (acceptedFailure) return acceptedFailure
  }
  if (phase === 'disclose') {
    const disclosureFailure = checkDisclosure(request, capabilities, disclosure)
    if (disclosureFailure) return disclosureFailure
  }

  const acceptedRecord = phase === 'begin' ? null : acceptedSnapshot(accepted)
  const resumeFrom = phase === 'resume'
    ? acceptedRecord.decision.phase === 'resume' ? acceptedRecord.decision.resumeFrom : acceptedRecord.run
    : null
  return brandDecision({
    ok: true,
    phase,
    runId,
    requestId: request.requestId,
    agentId: request.agentId,
    runIdentity: {
      runId,
      requestId: request.requestId,
      agentId: request.agentId,
      nativeRunId: phase === 'disclose' ? acceptedRecord.run.nativeRunId : null,
    },
    selectedAgent: request.agentId,
    selectedModel: request.model,
    scopeTicket: ticketFromBinding(binding, authorization),
    resumeFrom: frozenCopy(resumeFrom),
    disclosure: phase === 'disclose' ? disclosure : null,
    fallback: 'none',
  })
}

function checkSessionForRun(session, run, request) {
  if (session.runId !== run.runId || session.requestId !== run.requestId ||
    session.agentId !== run.agentId || session.nativeRunId !== run.nativeRunId ||
    session.model !== request.model || !sameTicket(session.scopeTicket, run.acceptedScope)) {
    return 'externalSession'
  }
  return null
}

export function acceptAgentRun({ decision, request, run } = {}) {
  const acceptedDecision = decisionSnapshot(decision)
  const operation = acceptedDecision?.phase === 'resume' ? 'resume' : 'start'
  if (acceptedDecision === null || !['begin', 'resume'].includes(acceptedDecision.phase)) {
    return reject('invalid-request', operation, 'decision', 'missing')
  }
  const requestCheck = validateAgentRequest(request)
  if (!requestCheck.ok) return validationFailure(requestCheck, operation)
  const runCheck = validateAgentRun(run)
  if (!runCheck.ok) return validationFailure(runCheck, operation)
  if (acceptedDecision.runId !== acceptedDecision.runIdentity.runId ||
    acceptedDecision.requestId !== acceptedDecision.runIdentity.requestId ||
    acceptedDecision.agentId !== acceptedDecision.runIdentity.agentId) {
    return reject('invalid-request', operation, 'decision', 'mismatch')
  }
  for (const field of ['runId', 'requestId', 'agentId']) {
    if (acceptedDecision[field] !== run[field]) {
      return reject('invalid-request', operation, field, 'mismatch')
    }
  }
  if (run.requestId !== request.requestId || run.agentId !== request.agentId ||
    acceptedDecision.selectedAgent !== request.agentId ||
    acceptedDecision.selectedModel !== request.model) {
    return reject('invalid-request', operation, 'runIdentity', 'mismatch')
  }
  if (!sameTicket(acceptedDecision.scopeTicket, request.scopeTicket) ||
    !sameTicket(run.acceptedScope, request.scopeTicket)) {
    return reject('invalid-request', operation, 'acceptedScope', 'mismatch')
  }
  if (acceptedDecision.phase === 'resume') {
    const origin = acceptedDecision.resumeFrom
    if (origin === null || origin.runId === run.runId || origin.requestId === run.requestId ||
      origin.agentId !== run.agentId || !sameTicket(origin.acceptedScope, run.acceptedScope)) {
      return reject('invalid-request', operation, 'resumeFrom', 'mismatch')
    }
  }
  const record = Object.freeze({})
  ACCEPTED_SNAPSHOT.set(record, frozenCopy({
    decision: acceptedDecision,
    request,
    run: {
      runId: run.runId,
      requestId: run.requestId,
      agentId: run.agentId,
      nativeRunId: run.nativeRunId,
      acceptedScope: run.acceptedScope,
    },
  }))
  return { ok: true, value: record, fallback: 'none' }
}

export function acceptAgentResult({ result, accepted } = {}) {
  const record = acceptedSnapshot(accepted)
  if (record === null) return reject('invalid-request', 'disclose', 'accepted', 'missing')
  const operation = record.decision.phase === 'resume' ? 'resume' : 'disclose'
  const resultCheck = validateAgentResult(result)
  if (!resultCheck.ok) return validationFailure(resultCheck, operation)
  const { request, run } = record
  for (const field of ['runId', 'requestId', 'agentId', 'nativeRunId']) {
    if (result[field] !== run[field]) return reject('invalid-result', operation, field, 'mismatch')
  }
  if (result.requestedModel !== request.model) {
    return reject('invalid-result', operation, 'requestedModel', 'mismatch')
  }
  if (request.model !== null && result.selectedModel !== request.model) {
    return reject('invalid-result', operation, 'selectedModel', 'mismatch')
  }
  const outputBytes = contentBytes(result.output)
  if (outputBytes === null || outputBytes > request.limits.maxOutputBytes) {
    return reject('invalid-result', operation, 'output', 'limit-exceeded')
  }
  const sessionRun = record.decision.phase === 'resume' ? record.decision.resumeFrom : run
  if (result.externalSession !== null) {
    const field = checkSessionForRun(result.externalSession, sessionRun, request)
    if (field) {
      const detail = result.externalSession.runId !== sessionRun.runId ? 'externalSession.runId' : field
      return reject('invalid-result', operation, detail, 'mismatch')
    }
  }
  return { ok: true, value: result, fallback: 'none' }
}

export function beginAgentRun(input) {
  return decideAgentExecution({ ...input, phase: 'begin' })
}

export function authorizeDisclosure(input) {
  return decideAgentExecution({ ...input, phase: 'disclose' })
}

export function authorizeResume(input) {
  return decideAgentExecution({ ...input, phase: 'resume' })
}
