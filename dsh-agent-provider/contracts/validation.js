import { outcomeForErrorCategory } from './classification.js'
import {
  CONTRACT_LIMITS,
  CONTRACT_VERSION,
  ERROR_CATEGORIES,
  EVENT_KINDS,
  OPERATION_NAMES,
  OPERATION_STATES,
} from './constants.js'

const EXECUTION_LOCATIONS = ['local', 'remote', 'unknown']
const INFERENCE_LOCATIONS = ['local', 'remote', 'mixed', 'unknown']
const RESULT_STATUSES = ['completed', 'failed', 'cancelled', 'timeout']
const STOP_REASONS = [
  'completed', 'denied', 'cancelled', 'deadline', 'error', 'cleanup',
  'refusal', 'remote-limit',
]
const CLEANUP_STATES = ['quiescent', 'incomplete', 'unknown']
const COVERAGE_STATES = ['full', 'partial', 'unknown']
const SOURCE_KINDS = ['parent-model-attempt', 'child-model-attempt', 'provider-billing']
const ERROR_OPERATIONS = [null, 'discover', 'start', 'disclose', 'resume', 'cancel', 'dispose']
const ERROR_REASONS = [
  'missing', 'invalid', 'unsupported-version', 'mismatch', 'stale', 'denied',
  'unknown', 'incomplete', 'limit-exceeded', 'conflict', 'cancelled', 'disposed',
]
const SAFE_FIELD_SEGMENTS = new Set([
  'accepted', 'acceptedRun', 'acceptedScope', 'action', 'agentAuthorizationRevision', 'agentId', 'amount', 'authorization',
  'authorizationRevision', 'binding', 'bindingId', 'bindingRevision', 'bytes', 'cancel',
  'capabilities', 'cleanup', 'content', 'contextSnapshot', 'continuation', 'contract', 'contractVersion',
  'cost', 'currency', 'data', 'deadlineMs', 'decision', 'details', 'disclosure', 'disclosurePolicy',
  'discover', 'dispose', 'error', 'errors', 'event', 'eventKinds', 'events', 'execution',
  'executionLocation', 'externalSession', 'field', 'finalResult', 'grantId', 'id', 'image',
  'inference', 'inferenceLocation', 'inputTokens', 'instanceId', 'items', 'key', 'kind',
  'lifecycle', 'limitations', 'limits', 'locality', 'localityPolicy', 'location', 'maxDisclosureBytes',
  'maxEventMetadataBytes', 'maxEvents', 'maxOutputBytes', 'maxTaskBytes', 'mediaType',
  'memoryGrant', 'metadata', 'metrics', 'mimeType', 'model', 'modelAuthorizationRevision',
  'nativeRunId', 'nowMs', 'occurredAtMs', 'operation', 'operations', 'originInstanceId',
  'output', 'outputTokens', 'cachedTokens', 'parentSession', 'parentSessionBinding', 'phase',
  'platform', 'principal', 'profileId', 'project', 'projectId', 'protocol', 'protocolVersion',
  'provider', 'providerId', 'reportedModel', 'request', 'requestedModel', 'requestId', 'resource', 'result',
  'resumeFrom', 'resumeMethod',
  'revision', 'run', 'runId', 'runIdentity', 'runtime', 'scopeTicket', 'selectedModel',
  'sequence', 'sessionId', 'snapshotId', 'source', 'sources', 'start', 'status', 'stopReason',
  'strictAgent', 'strictModel', 'subjectId', 'submit', 'task', 'text', 'type', 'usage',
  'version', 'workspace', 'workspaceBinding', 'workspaceId', 'issuer', 'name', 'generation',
  'structuredEvents', 'explicitModel', 'resume',
])
const EVENT_METADATA = {
  started: { phase: ['startup'] },
  progress: {
    phase: ['startup', 'running', 'finalizing', 'cleanup'],
    coverage: COVERAGE_STATES,
  },
  completed: {
    status: RESULT_STATUSES,
    stopReason: STOP_REASONS,
    cleanup: CLEANUP_STATES,
    coverage: COVERAGE_STATES,
  },
  failed: {
    status: RESULT_STATUSES,
    stopReason: STOP_REASONS,
    cleanup: CLEANUP_STATES,
    coverage: COVERAGE_STATES,
  },
  cancelled: {
    status: RESULT_STATUSES,
    stopReason: STOP_REASONS,
    cleanup: CLEANUP_STATES,
    coverage: COVERAGE_STATES,
  },
}

export function utf8ByteLength(value) {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff &&
      index + 1 < value.length && value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasKeys(value, keys) {
  if (!isObject(value)) return false
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function isString(value, maxBytes = CONTRACT_LIMITS.maxStringBytes) {
  return typeof value === 'string' && value.length > 0 && utf8ByteLength(value) <= maxBytes
}

function isRevision(value) {
  return isString(value) || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
}

function isNullableModel(value) {
  return value === null || isString(value)
}

function isCount(value, maximum) {
  return Number.isSafeInteger(value) && value >= 1 && value <= maximum
}

function safeField(field) {
  if (typeof field !== 'string' || utf8ByteLength(field) > CONTRACT_LIMITS.maxStringBytes) {
    return 'contract'
  }
  const segments = field.split('.')
  return segments.every(segment => /^\d+$/.test(segment) || SAFE_FIELD_SEGMENTS.has(segment))
    ? field : 'contract'
}

function fail(category, field, reason = 'invalid') {
  return {
    ok: false,
    error: {
      category,
      operation: null,
      retryable: false,
      details: [{ field: safeField(field), reason }],
    },
  }
}

function pass(value) {
  return { ok: true, value }
}

function checkVersion(value) {
  return value === CONTRACT_VERSION ? null : { field: 'contractVersion', reason: 'unsupported-version' }
}

function checkPlatform(platform) {
  if (!hasKeys(platform, ['name', 'instanceId', 'generation'])) return 'platform'
  return isString(platform.name) && isString(platform.instanceId) && isRevision(platform.generation)
    ? null : 'platform'
}

function checkPrincipal(principal) {
  if (!hasKeys(principal, ['issuer', 'subjectId', 'profileId'])) return 'principal'
  return isString(principal.issuer) && isString(principal.subjectId) && isString(principal.profileId)
    ? null : 'principal'
}

function checkProject(project) {
  if (!hasKeys(project, ['originInstanceId', 'key'])) return 'project'
  return isString(project.originInstanceId) && isString(project.key) ? null : 'project'
}

function checkParentSession(session) {
  if (!hasKeys(session, ['id', 'revision'])) return 'parentSession'
  return isString(session.id) && isRevision(session.revision) ? null : 'parentSession'
}

function checkScopeTicket(ticket) {
  const keys = [
    'contractVersion', 'operation', 'platform', 'principal', 'project', 'workspaceId',
    'parentSession', 'bindingId', 'bindingRevision', 'authorizationRevision',
  ]
  if (!hasKeys(ticket, keys)) return 'scopeTicket'
  if (checkVersion(ticket.contractVersion)) return 'scopeTicket.contractVersion'
  if (ticket.operation !== 'agent.execute') return 'scopeTicket.operation'
  return checkPlatform(ticket.platform) || checkPrincipal(ticket.principal) ||
    checkProject(ticket.project) || checkParentSession(ticket.parentSession) ||
    (!isString(ticket.workspaceId) ? 'scopeTicket.workspaceId' : null) ||
    (!isString(ticket.bindingId) ? 'scopeTicket.bindingId' : null) ||
    (!isRevision(ticket.bindingRevision) ? 'scopeTicket.bindingRevision' : null) ||
    (!isRevision(ticket.authorizationRevision) ? 'scopeTicket.authorizationRevision' : null)
}

export function validateScopeTicket(ticket) {
  if (isObject(ticket) && checkVersion(ticket.contractVersion)) {
    return fail('invalid-request', 'scopeTicket.contractVersion', 'unsupported-version')
  }
  const field = checkScopeTicket(ticket)
  return field ? fail('invalid-request', field) : pass(ticket)
}

function checkContentBlock(block) {
  if (!isObject(block) || !['text', 'image', 'resource'].includes(block.type)) return 'type'
  if (block.type === 'text') {
    if (!hasKeys(block, ['type', 'text']) || typeof block.text !== 'string') return 'text'
    return utf8ByteLength(block.text) <= CONTRACT_LIMITS.maxContentBlockBytes ? null : 'text'
  }
  if (block.type === 'image') {
    if (!hasKeys(block, ['type', 'mediaType', 'data'])) return 'image'
    if (!isString(block.mediaType) || !isString(block.data, CONTRACT_LIMITS.maxContentBlockBytes)) {
      return 'image'
    }
    if (block.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(block.data)) return 'image.data'
    return null
  }
  if (!hasKeys(block, ['type', 'uri', 'mimeType'])) return 'resource'
  if (!isString(block.uri, CONTRACT_LIMITS.maxResourceUriBytes) ||
    !isString(block.mimeType)) return 'resource'
  return null
}

function contentByteLength(content) {
  let total = 0
  for (const block of content) {
    if (block.type === 'text') total += utf8ByteLength(block.text)
    else if (block.type === 'image') total += utf8ByteLength(block.data)
    else total += utf8ByteLength(block.uri)
  }
  return total
}

function checkContent(content, maxBytes) {
  if (!Array.isArray(content) || content.length > CONTRACT_LIMITS.maxContentBlocks) {
    return 'content.items'
  }
  for (let index = 0; index < content.length; index += 1) {
    const field = checkContentBlock(content[index])
    if (field) return `content.${index}.${field}`
  }
  return contentByteLength(content) <= maxBytes ? null : 'content.bytes'
}

function checkLimits(limits) {
  const keys = [
    'maxTaskBytes', 'maxOutputBytes', 'maxEvents', 'maxEventMetadataBytes',
    'maxDisclosureBytes',
  ]
  if (!hasKeys(limits, keys)) return 'limits'
  if (!isCount(limits.maxTaskBytes, CONTRACT_LIMITS.maxContentBytes)) return 'limits.maxTaskBytes'
  if (!isCount(limits.maxOutputBytes, CONTRACT_LIMITS.maxContentBytes)) return 'limits.maxOutputBytes'
  if (!isCount(limits.maxEvents, CONTRACT_LIMITS.maxEvents)) return 'limits.maxEvents'
  if (!isCount(limits.maxEventMetadataBytes, CONTRACT_LIMITS.maxEventMetadataBytes)) {
    return 'limits.maxEventMetadataBytes'
  }
  if (!isCount(limits.maxDisclosureBytes, CONTRACT_LIMITS.maxDisclosureBytes)) {
    return 'limits.maxDisclosureBytes'
  }
  return null
}

function checkDisclosurePolicy(policy) {
  if (!hasKeys(policy, ['content', 'includeUsage', 'includeCost'])) return 'disclosurePolicy'
  if (!hasKeys(policy.content, ['text', 'image', 'resource'])) return 'disclosurePolicy.content'
  return ['text', 'image', 'resource'].every(type => typeof policy.content[type] === 'boolean') &&
    typeof policy.includeUsage === 'boolean' && typeof policy.includeCost === 'boolean'
    ? null : 'disclosurePolicy'
}

function checkSnapshot(snapshot, idKey) {
  if (snapshot === null) return null
  if (!hasKeys(snapshot, [idKey, 'revision', 'content'])) return idKey
  if (!isString(snapshot[idKey]) || !isRevision(snapshot.revision)) return idKey
  return checkContent(snapshot.content, CONTRACT_LIMITS.maxContentBytes)
}

function checkLocality(locality) {
  if (!hasKeys(locality, ['execution', 'inference'])) return 'locality'
  const execution = locality.execution === null || ['local', 'remote'].includes(locality.execution)
  const inference = locality.inference === null ||
    ['local', 'remote', 'mixed'].includes(locality.inference)
  return execution && inference ? null : 'locality'
}

export function validateAgentRequest(request) {
  const keys = [
    'contractVersion', 'requestId', 'agentId', 'scopeTicket', 'task',
    'workspaceBinding', 'parentSessionBinding', 'model', 'deadlineMs', 'limits',
    'disclosurePolicy', 'contextSnapshot', 'memoryGrant', 'locality',
  ]
  if (!hasKeys(request, keys)) return fail('invalid-request', 'request')
  const version = checkVersion(request.contractVersion)
  if (version) return fail('invalid-request', version.field, version.reason)
  if (!isString(request.requestId)) return fail('invalid-request', 'requestId')
  if (!isString(request.agentId)) return fail('invalid-request', 'agentId')
  const scopeField = checkScopeTicket(request.scopeTicket)
  if (scopeField) return fail('invalid-request', scopeField)
  if (!hasKeys(request.workspaceBinding, ['bindingId', 'revision', 'workspaceId']) ||
    !isString(request.workspaceBinding.bindingId) || !isRevision(request.workspaceBinding.revision) ||
    !isString(request.workspaceBinding.workspaceId)) {
    return fail('invalid-request', 'workspaceBinding')
  }
  if (!hasKeys(request.parentSessionBinding, ['id', 'revision']) ||
    !isString(request.parentSessionBinding.id) || !isRevision(request.parentSessionBinding.revision)) {
    return fail('invalid-request', 'parentSessionBinding')
  }
  if (!isNullableModel(request.model)) return fail('invalid-request', 'model')
  if (!Number.isSafeInteger(request.deadlineMs) || request.deadlineMs < 0) {
    return fail('invalid-request', 'deadlineMs')
  }
  const limitField = checkLimits(request.limits)
  if (limitField) return fail('invalid-request', limitField)
  const policyField = checkDisclosurePolicy(request.disclosurePolicy)
  if (policyField) return fail('invalid-request', policyField)
  const snapshotField = checkSnapshot(request.contextSnapshot, 'snapshotId')
  if (snapshotField) return fail('invalid-request', `contextSnapshot.${snapshotField}`)
  const grantField = checkSnapshot(request.memoryGrant, 'grantId')
  if (grantField) return fail('invalid-request', `memoryGrant.${grantField}`)
  const localityField = checkLocality(request.locality)
  if (localityField) return fail('invalid-request', localityField)
  if (!Array.isArray(request.task)) return fail('invalid-request', 'task')
  const allContent = [
    ...request.task,
    ...(request.contextSnapshot?.content ?? []),
    ...(request.memoryGrant?.content ?? []),
  ]
  const contentField = checkContent(allContent, request.limits.maxTaskBytes)
  return contentField ? fail('invalid-request', contentField, 'limit-exceeded') : pass(request)
}

export function validateAgentCapabilities(capabilities) {
  const keys = [
    'contractVersion', 'providerId', 'runtime', 'protocol', 'protocolVersion',
    'operations', 'content', 'executionLocation', 'inferenceLocation', 'eventKinds',
    'limitations',
  ]
  if (!hasKeys(capabilities, keys)) return fail('invalid-result', 'capabilities')
  const version = checkVersion(capabilities.contractVersion)
  if (version) return fail('invalid-result', version.field, version.reason)
  for (const field of ['providerId', 'runtime', 'protocol', 'protocolVersion']) {
    if (!isString(capabilities[field])) return fail('invalid-result', field)
  }
  if (!hasKeys(capabilities.operations, OPERATION_NAMES)) return fail('invalid-result', 'operations')
  for (const name of OPERATION_NAMES) {
    if (!OPERATION_STATES.includes(capabilities.operations[name])) {
      return fail('invalid-result', `operations.${name}`)
    }
  }
  if (!hasKeys(capabilities.content, ['text', 'image', 'resource'])) {
    return fail('invalid-result', 'content')
  }
  for (const type of ['text', 'image', 'resource']) {
    if (typeof capabilities.content[type] !== 'boolean') {
      return fail('invalid-result', `content.${type}`)
    }
  }
  if (!EXECUTION_LOCATIONS.includes(capabilities.executionLocation)) {
    return fail('invalid-result', 'executionLocation')
  }
  if (!INFERENCE_LOCATIONS.includes(capabilities.inferenceLocation)) {
    return fail('invalid-result', 'inferenceLocation')
  }
  if (!Array.isArray(capabilities.eventKinds) ||
    capabilities.eventKinds.length > CONTRACT_LIMITS.maxEventKinds ||
    new Set(capabilities.eventKinds).size !== capabilities.eventKinds.length ||
    capabilities.eventKinds.some(kind => !EVENT_KINDS.includes(kind))) {
    return fail('invalid-result', 'eventKinds')
  }
  if (!Array.isArray(capabilities.limitations) ||
    capabilities.limitations.length > CONTRACT_LIMITS.maxLimitations ||
    capabilities.limitations.some(item => !isString(item))) {
    return fail('invalid-result', 'limitations')
  }
  return pass(capabilities)
}

export function validateAgentProvider(provider) {
  if (!isObject(provider)) return fail('invalid-result', 'provider')
  const required = ['contractVersion', 'id', 'runtime', 'version', 'discover', 'start']
  const allowed = [...required, 'resume']
  const keys = Object.keys(provider)
  if (keys.some(key => !allowed.includes(key)) || required.some(key => !Object.hasOwn(provider, key))) {
    return fail('invalid-result', 'provider')
  }
  const version = checkVersion(provider.contractVersion)
  if (version) return fail('invalid-result', version.field, version.reason)
  for (const field of ['id', 'runtime', 'version']) {
    if (!isString(provider[field])) return fail('invalid-result', field)
  }
  if (typeof provider.discover !== 'function') return fail('invalid-result', 'discover')
  if (typeof provider.start !== 'function') return fail('invalid-result', 'start')
  if (Object.hasOwn(provider, 'resume') && typeof provider.resume !== 'function') {
    return fail('invalid-result', 'resume')
  }
  return pass(provider)
}

export function validateAgentRun(run) {
  const keys = [
    'contractVersion', 'runId', 'requestId', 'agentId', 'nativeRunId', 'acceptedScope',
    'result', 'events', 'cancel', 'dispose',
  ]
  if (!hasKeys(run, keys)) return fail('invalid-result', 'run')
  const version = checkVersion(run.contractVersion)
  if (version) return fail('invalid-result', version.field, version.reason)
  for (const field of ['runId', 'requestId', 'agentId']) {
    if (!isString(run[field])) return fail('invalid-result', field)
  }
  if (run.nativeRunId !== null && !isString(run.nativeRunId)) {
    return fail('invalid-result', 'nativeRunId')
  }
  const scopeField = checkScopeTicket(run.acceptedScope)
  if (scopeField) return fail('invalid-result', scopeField)
  if (!isObject(run.result) || typeof run.result.then !== 'function') {
    return fail('invalid-result', 'result')
  }
  const eventsSupported = run.events !== null && typeof run.events === 'object' &&
    typeof run.events[Symbol.asyncIterator] === 'function'
  const eventsUnsupported = hasKeys(run.events, ['status']) && run.events.status === 'unsupported'
  if (!eventsSupported && !eventsUnsupported) return fail('invalid-result', 'events')
  if (typeof run.cancel !== 'function') return fail('invalid-result', 'cancel')
  if (typeof run.dispose !== 'function') return fail('invalid-result', 'dispose')
  return pass(run)
}

function checkMeasurementSource(source) {
  if (!hasKeys(source, ['kind', 'providerId', 'attemptId'])) return 'source'
  return SOURCE_KINDS.includes(source.kind) && isString(source.providerId) && isString(source.attemptId)
    ? null : 'source'
}

function isNullableMetric(value) {
  return value === null || (Number.isSafeInteger(value) && value >= 0)
}

function checkUsage(usage) {
  if (!hasKeys(usage, ['coverage', 'sources']) || !COVERAGE_STATES.includes(usage.coverage) ||
    !Array.isArray(usage.sources) || usage.sources.length > CONTRACT_LIMITS.maxMeasurementSources) {
    return 'usage'
  }
  for (const entry of usage.sources) {
    if (!hasKeys(entry, ['source', 'inputTokens', 'outputTokens', 'cachedTokens'])) return 'usage.sources'
    if (checkMeasurementSource(entry.source)) return 'usage.sources.source'
    if (![entry.inputTokens, entry.outputTokens, entry.cachedTokens].every(isNullableMetric)) {
      return 'usage.sources.metrics'
    }
  }
  return null
}

function isAmount(value) {
  return value === null || (typeof value === 'string' &&
    utf8ByteLength(value) <= CONTRACT_LIMITS.maxStringBytes &&
    /^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value))
}

function checkCost(cost) {
  if (!hasKeys(cost, ['coverage', 'sources']) || !COVERAGE_STATES.includes(cost.coverage) ||
    !Array.isArray(cost.sources) || cost.sources.length > CONTRACT_LIMITS.maxMeasurementSources) {
    return 'cost'
  }
  for (const entry of cost.sources) {
    if (!hasKeys(entry, ['source', 'currency', 'amount'])) return 'cost.sources'
    if (checkMeasurementSource(entry.source)) return 'cost.sources.source'
    if (entry.currency !== null && (typeof entry.currency !== 'string' || !/^[A-Z]{3}$/.test(entry.currency))) {
      return 'cost.sources.currency'
    }
    if (!isAmount(entry.amount)) return 'cost.sources.amount'
    if ((entry.amount === null) !== (entry.currency === null) && entry.currency === null) {
      return 'cost.sources.currency'
    }
  }
  return null
}

function checkError(error) {
  if (error === null) return null
  if (!hasKeys(error, ['category', 'operation', 'retryable', 'details'])) return 'error'
  if (!ERROR_CATEGORIES.includes(error.category) || !ERROR_OPERATIONS.includes(error.operation) ||
    typeof error.retryable !== 'boolean' || !Array.isArray(error.details) ||
    error.details.length > CONTRACT_LIMITS.maxErrorDetails) return 'error'
  for (const detail of error.details) {
    if (!hasKeys(detail, ['field', 'reason']) || !isString(detail.field) ||
      safeField(detail.field) !== detail.field || !ERROR_REASONS.includes(detail.reason)) {
      return 'error.details'
    }
  }
  return null
}

export function validateUsage(usage) {
  const field = checkUsage(usage)
  return field ? fail('invalid-result', field) : pass(usage)
}

export function validateCost(cost) {
  const field = checkCost(cost)
  return field ? fail('invalid-result', field) : pass(cost)
}

function checkExternalSession(session) {
  if (session === null) return null
  const keys = ['sessionId', 'runId', 'requestId', 'agentId', 'nativeRunId', 'model', 'scopeTicket']
  if (!hasKeys(session, keys)) return 'externalSession'
  for (const field of ['sessionId', 'runId', 'requestId', 'agentId']) {
    if (!isString(session[field])) return `externalSession.${field}`
  }
  if (session.nativeRunId !== null && !isString(session.nativeRunId)) return 'externalSession.nativeRunId'
  if (!isNullableModel(session.model)) return 'externalSession.model'
  const scopeField = checkScopeTicket(session.scopeTicket)
  return scopeField ? `externalSession.${scopeField}` : null
}

export function validateExternalSession(session) {
  const field = checkExternalSession(session)
  return field ? fail('invalid-result', field) : pass(session)
}

export function validateAgentResult(result) {
  const keys = [
    'contractVersion', 'runId', 'requestId', 'agentId', 'nativeRunId', 'status',
    'stopReason', 'output', 'requestedModel', 'selectedModel', 'reportedModel', 'usage',
    'cost', 'externalSession', 'error', 'cleanup',
  ]
  if (!hasKeys(result, keys)) return fail('invalid-result', 'result')
  const version = checkVersion(result.contractVersion)
  if (version) return fail('invalid-result', version.field, version.reason)
  for (const field of ['runId', 'requestId', 'agentId']) {
    if (!isString(result[field])) return fail('invalid-result', field)
  }
  if (result.nativeRunId !== null && !isString(result.nativeRunId)) {
    return fail('invalid-result', 'nativeRunId')
  }
  if (!RESULT_STATUSES.includes(result.status)) return fail('invalid-result', 'status')
  if (!STOP_REASONS.includes(result.stopReason)) return fail('invalid-result', 'stopReason')
  if (!CLEANUP_STATES.includes(result.cleanup)) return fail('invalid-result', 'cleanup')
  const contentField = checkContent(result.output, CONTRACT_LIMITS.maxContentBytes)
  if (contentField) return fail('invalid-result', contentField, 'limit-exceeded')
  for (const field of ['requestedModel', 'selectedModel', 'reportedModel']) {
    if (!isNullableModel(result[field])) return fail('invalid-result', field)
  }
  if (result.requestedModel !== null && result.selectedModel !== null &&
    result.requestedModel !== result.selectedModel) {
    return fail('invalid-result', 'selectedModel', 'mismatch')
  }
  const usageField = checkUsage(result.usage)
  if (usageField) return fail('invalid-result', usageField)
  const costField = checkCost(result.cost)
  if (costField) return fail('invalid-result', costField)
  const sessionField = checkExternalSession(result.externalSession)
  if (sessionField) return fail('invalid-result', sessionField)
  const errorField = checkError(result.error)
  if (errorField) return fail('invalid-result', errorField)
  if (result.status === 'completed' && (result.stopReason !== 'completed' || result.error !== null)) {
    return fail('invalid-result', 'status', 'conflict')
  }
  if (result.status === 'completed' && result.cleanup !== 'quiescent') {
    return fail('invalid-result', 'cleanup', 'incomplete')
  }
  if (result.status !== 'completed') {
    if (result.error === null) return fail('invalid-result', 'error', 'missing')
    const expected = outcomeForErrorCategory(result.error.category)
    if (result.status !== expected.status || result.stopReason !== expected.stopReason) {
      return fail('invalid-result', 'status', 'conflict')
    }
  }
  return pass(result)
}

export function validateAgentEvent(event) {
  const keys = ['contractVersion', 'runId', 'sequence', 'occurredAtMs', 'kind', 'metadata']
  if (!hasKeys(event, keys)) return fail('invalid-result', 'event')
  const version = checkVersion(event.contractVersion)
  if (version) return fail('invalid-result', version.field, version.reason)
  if (!isString(event.runId)) return fail('invalid-result', 'runId')
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
    return fail('invalid-result', 'sequence')
  }
  if (!Number.isSafeInteger(event.occurredAtMs) || event.occurredAtMs < 0) {
    return fail('invalid-result', 'occurredAtMs')
  }
  if (!EVENT_KINDS.includes(event.kind)) return fail('invalid-result', 'kind')
  if (!isObject(event.metadata)) return fail('invalid-result', 'metadata')
  const allowed = EVENT_METADATA[event.kind]
  for (const [key, value] of Object.entries(event.metadata)) {
    if (!Object.hasOwn(allowed, key) || !allowed[key].includes(value)) {
      return fail('invalid-result', 'metadata')
    }
  }
  if (utf8ByteLength(JSON.stringify(event.metadata)) > CONTRACT_LIMITS.maxEventMetadataBytes) {
    return fail('invalid-result', 'metadata', 'limit-exceeded')
  }
  return pass(event)
}

export function validateAgentEvents(events, limits) {
  if (!Array.isArray(events) || !isObject(limits)) return fail('invalid-result', 'events')
  const maxEvents = limits.maxEvents ?? CONTRACT_LIMITS.maxEvents
  const maxMetadata = limits.maxEventMetadataBytes ?? CONTRACT_LIMITS.maxEventMetadataBytes
  if (!isCount(maxEvents, CONTRACT_LIMITS.maxEvents) ||
    !isCount(maxMetadata, CONTRACT_LIMITS.maxEventMetadataBytes)) {
    return fail('invalid-request', 'limits')
  }
  if (events.length > maxEvents) return fail('invalid-result', 'events', 'limit-exceeded')
  const runId = events[0]?.runId
  for (let index = 0; index < events.length; index += 1) {
    const checked = validateAgentEvent(events[index])
    if (!checked.ok) return checked
    if (events[index].sequence !== index + 1 || events[index].runId !== runId) {
      return fail('invalid-result', `events.${index}`, 'mismatch')
    }
    if (utf8ByteLength(JSON.stringify(events[index].metadata)) > maxMetadata) {
      return fail('invalid-result', `events.${index}.metadata`, 'limit-exceeded')
    }
  }
  return pass(events)
}

export function contentBytes(content) {
  if (!Array.isArray(content) || content.some(block => checkContentBlock(block) !== null)) return null
  return contentByteLength(content)
}
