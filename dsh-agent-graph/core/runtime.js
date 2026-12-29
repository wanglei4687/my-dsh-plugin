import { createHash, randomUUID } from 'node:crypto'
import { createGraphStore } from './store.js'
import { GRAPH_SCHEMA, graphError, resourcesConflict, validateGraph, valueAtPath } from './validation.js'
import { boundResultContent, canonicalResultValue, classifyResultContent, RESULT_CONTENT_LIMIT } from './results.js'
import { assertRequiredUpstreamAvailable } from './context.js'

const TERMINAL_SUCCESS = new Set(['SUCCEEDED', 'SKIPPED'])
const TERMINAL_FAILURE = new Set(['FAILED', 'BLOCKED', 'CANCELLED', 'UNKNOWN'])
const OUTCOMES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'])
const TRANSITIONS = {
  PENDING: ['READY', 'BLOCKED', 'CANCELLED', 'SKIPPED'],
  READY: ['RUNNING', 'FAILED', 'BLOCKED', 'CANCELLED', 'PENDING'],
  RUNNING: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN', 'BLOCKED'],
  FAILED: ['READY', 'PENDING', 'BLOCKED', 'CANCELLED'],
  BLOCKED: ['READY', 'PENDING', 'UNKNOWN', 'CANCELLED'],
  CANCELLED: ['PENDING', 'BLOCKED'],
  UNKNOWN: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'BLOCKED'],
  SUCCEEDED: ['PENDING'],
  SKIPPED: ['PENDING'],
}
const GRAPH_TRANSITIONS = {
  PENDING: ['RUNNING', 'CANCELLED', 'PAUSED'],
  RUNNING: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN', 'WAITING_APPROVAL', 'PAUSED'],
  WAITING_APPROVAL: ['RUNNING', 'CANCELLED', 'PAUSED'],
  PAUSED: ['RUNNING', 'CANCELLED'],
  FAILED: ['RUNNING', 'PAUSED'],
  UNKNOWN: ['RUNNING'],
  CANCELLED: ['RUNNING'],
  SUCCEEDED: ['RUNNING'],
}
const SENSITIVE = /^(?:api.?key|secrets?|credentials?|authorization|password|private.?key|access.?token|refresh.?token)$/i
const settled = promise => Promise.resolve(promise).then(value => ({ value }), error => ({ error }))
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function within(promise, ms) {
  let timer
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  }
  return value
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
}

const STORE_COORDINATORS = new WeakMap()

function resourceCoordinator(store) {
  let coordinator = STORE_COORDINATORS.get(store)
  if (!coordinator) {
    coordinator = { leases: new Set(), waiters: new Set(), activeRuns: new Set() }
    STORE_COORDINATORS.set(store, coordinator)
  }
  return coordinator
}

function persistedResourceConflict(store, node) {
  for (const run of store.listUnresolvedRuns()) {
    const definition = new Map(run.definition.nodes.map(candidate => [candidate.id, candidate]))
    for (const record of store.getNodes(run.graphRunId)) {
      const latest = store.getLatestAttempt(run.graphRunId, record.nodeId, record.nodeRunId)
      const unresolved = record.status === 'UNKNOWN' || record.approval?.reason === 'reconcile-unknown-outcome' ||
        (latest?.status === 'UNKNOWN' && record.status !== 'SUCCEEDED')
      if (!unresolved) continue
      const holder = definition.get(record.nodeId)
      if (!holder || resourcesConflict(node, holder)) return true
    }
  }
  return false
}

function sanitizedDefinition(definition) {
  return {
    ...definition,
    nodes: definition.nodes.map(node => ({
      ...node,
      ...(node.objective === undefined ? {} : { objective: '[omitted from graph state]' }),
      requirements: {
        ...node.requirements,
        ...(node.requirements.memory ? { memory: { ...node.requirements.memory, query: '[omitted from graph state]' } } : {}),
      },
    })),
  }
}

function persistedDefinition(definition) {
  return { ...sanitizedDefinition(definition), _identity: digest(definition) }
}

function safeJson(value, depth = 0) {
  if (depth > 8) return { safe: false, value: null }
  if (value === null || ['string', 'boolean'].includes(typeof value)) return { safe: true, value }
  if (typeof value === 'number') return { safe: Number.isFinite(value), value: Number.isFinite(value) ? value : null }
  if (Array.isArray(value)) {
    const rows = value.map(item => safeJson(item, depth + 1))
    return { safe: rows.every(row => row.safe), value: rows.map(row => row.value) }
  }
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const entries = Object.entries(value)
    if (entries.some(([key]) => SENSITIVE.test(key))) return { safe: false, value: null }
    const rows = entries.map(([key, item]) => [key, safeJson(item, depth + 1)])
    return { safe: rows.every(([, row]) => row.safe), value: Object.fromEntries(rows.map(([key, row]) => [key, row.value])) }
  }
  return { safe: false, value: null }
}

function persistedResult(result) {
  const structured = safeJson(result.structured)
  const blocks = safeJson(result.blocks)
  const omitInline = result.resultOmitted === true || ['omitted', 'unavailable', 'missing'].includes(result.availability)
  const retainedBlocks = blocks.safe && Array.isArray(blocks.value)
    ? omitInline ? blocks.value.filter(block => ['file', 'artifact'].includes(block?.type)) : blocks.value
    : null
  const bounded = boundResultContent({
    ...result,
    text: !omitInline && typeof result.text === 'string' ? result.text : null,
    blocks: retainedBlocks,
    structured: !omitInline && structured.safe ? structured.value : null,
  }, { limit: RESULT_CONTENT_LIMIT })
  const classification = classifyResultContent(bounded)
  const available = classification.meaningful
  const empty = ['explicitly-empty-output', 'whitespace-only-text'].includes(classification.classification)
  const availability = result.availability ?? (result.status === 'SUCCEEDED'
    ? available ? 'available' : empty ? 'empty' : 'missing'
    : 'unavailable')
  return {
    text: bounded.text,
    blocks: bounded.blocks,
    structured: bounded.structured,
    resultRef: result.resultRef ?? null,
    availability,
    resultType: classification.classification,
    contentSize: bounded.contentSize,
    persistedContentSize: bounded.persistedContentSize,
    truncated: bounded.truncated,
    partial: result.partial === true || bounded.truncated && result.status === 'SUCCEEDED' && result.partial === true,
    ...(bounded.omittedContent ? { omittedContent: bounded.omittedContent } : {}),
    sensitivity: result.sensitivity ?? 'owner',
    source: safeJson(result.source).safe ? result.source ?? null : null,
    verificationStatus: result.verificationStatus ?? 'PENDING',
    recovery: safeJson(result.recovery).safe ? result.recovery ?? null : null,
    sessionId: result.sessionId ?? null,
    traceId: result.traceId ?? null,
    spanId: result.spanId ?? null,
    runtime: result.runtime ?? null,
    model: result.model ?? null,
    usage: safeJson(result.usage).safe ? result.usage : null,
    cost: safeJson(result.cost).safe ? result.cost : null,
    outcome: result.status,
    resultOmitted: omitInline || !available && availability !== 'empty',
    physicalExecution: result.physicalExecution !== false,
    reusedFromAttemptId: result.reusedFromAttemptId ?? null,
  }
}

function publicRouting(routing) {
  if (!routing) return null
  const route = routing.route && { provider: routing.route.provider ?? null, model: routing.route.model ?? null }
  const agentRoute = routing.agentRoute && Object.fromEntries(['agentId', 'providerId', 'provider', 'toolName', 'runtime', 'model', 'modelSource', 'staticModel', 'revision']
    .filter(key => routing.agentRoute[key] !== undefined).map(key => [key, routing.agentRoute[key]]))
  return { route: route ?? null, agentRoute: agentRoute ?? null }
}

function publicFailure(error, fallback = 'execution-failed') {
  const category = typeof error?.category === 'string' ? error.category : error?.code ?? fallback
  const failure = { category, retryable: error?.retryable !== false }
  if (category.includes('unauthorized') || category.endsWith('-denied')) failure.retryable = false
  const details = error?.details
  if (!details || typeof details !== 'object' || !['context-budget-exceeded', 'required-upstream-unavailable'].includes(category)) return failure
  const boundedText = (value, max = 200) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, max) : null
  const boundedNumber = value => Number.isSafeInteger(value) && value >= 0 ? value : null
  failure.details = {
    availableBytes: boundedNumber(details.availableBytes),
    requiredBytes: boundedNumber(details.requiredBytes),
    oversizedSections: (Array.isArray(details.oversizedSections) ? details.oversizedSections : []).slice(0, 3).map(section => ({
      section: boundedText(section?.section, 128), source: boundedText(section?.source), bytes: boundedNumber(section?.bytes),
    })),
    oversizedSectionCount: boundedNumber(details.oversizedSectionCount),
    omittedSectionCount: boundedNumber(details.omittedSectionCount),
    inputs: (Array.isArray(details.inputs) ? details.inputs : []).slice(0, 8).map(input => ({
      input: boundedText(input?.input, 128), upstreamId: boundedText(input?.upstreamId, 128), reason: boundedText(input?.reason, 64),
    })),
    omittedFailureCount: boundedNumber(details.omittedFailureCount),
    recoveryAction: boundedText(details.recoveryAction),
  }
  return failure
}

function consumptionMetadata(result) {
  if (!result || typeof result !== 'object') return {}
  return Object.fromEntries(['usage', 'cost', 'runtime', 'model', 'sessionId', 'traceId', 'spanId']
    .filter(key => result[key] !== undefined).map(key => [key, result[key]]))
}

function normalizeResult(value) {
  if (value && OUTCOMES.has(value.status)) return value
  return { status: 'SUCCEEDED', structured: value === undefined ? null : value }
}

function compactUpstreamResult(result) {
  if (result === undefined || result === null) return result
  const compact = { status: result.status ?? 'SUCCEEDED' }
  for (const key of ['availability', 'resultOmitted', 'omittedContent', 'truncated', 'partial', 'contentSize', 'persistedContentSize']) {
    if (result[key] !== undefined) compact[key] = result[key]
  }
  const omitInline = result.resultOmitted === true || ['omitted', 'unavailable', 'missing'].includes(result.availability)
  if (!omitInline && result.structured !== null && result.structured !== undefined) compact.structured = result.structured
  if (!omitInline && typeof result.text === 'string' && result.text.trim()) compact.text = result.text
  if (result.resultRef) compact.resultRef = result.resultRef
  const blocks = (Array.isArray(result.blocks) ? result.blocks : []).filter(block => {
    if (block?.type === 'text') return !omitInline && compact.text === undefined && typeof block.text === 'string' && block.text.trim().length > 0
    if (['json', 'data', 'structured'].includes(block?.type)) return !omitInline && compact.structured === undefined
    return ['file', 'artifact'].includes(block?.type)
  })
  if (blocks.length) compact.blocks = blocks
  if (!Object.keys(compact).some(key => key !== 'status')) {
    const value = canonicalResultValue(result)
    if (value !== null) compact.structured = value
  }
  return compact
}

function upstreamFor(node, results) {
  const selected = node.type === 'tool' ? node.dependsOn : [...new Set(Object.values(node.inputs)
    .map(reference => reference.from).filter(from => from !== 'input'))]
  return new Map(selected.map(id => [id, compactUpstreamResult(results.get(id))]))
}

function agentHandoffUpstream(upstream) {
  return new Map([...upstream].map(([id, result]) => [id, result?.resultRef
    ? { status: result.status ?? 'SUCCEEDED', resultRef: result.resultRef }
    : compactUpstreamResult(result)]))
}

function sameNode(left, right) {
  const fields = ['id', 'type', 'objective', 'action', 'role', 'dependsOn', 'inputs', 'condition', 'requirements', 'access', 'resources', 'timeoutMs', 'retry', 'approval', 'output']
  return fields.every(field => JSON.stringify(left[field]) === JSON.stringify(right[field]))
}

function operationSafety(operation) {
  const classifications = ['pure', 'read_only', 'deterministic', 'idempotent', 'reversible', 'side_effecting', 'irreversible', 'unknown']
  const declared = operation?.safety ?? operation?.replaySafety
  if (operation?.safety !== undefined && operation?.replaySafety !== undefined && operation.safety !== operation.replaySafety) return 'unknown'
  if (operation?.sideEffect === true && operation?.readOnly === true) return 'unknown'
  if (operation?.sideEffect === true && ['pure', 'read_only', 'deterministic'].includes(declared)) return 'unknown'
  if (operation?.sideEffect === false && ['side_effecting', 'irreversible', 'unknown'].includes(declared)) return 'unknown'
  if (classifications.includes(declared)) return declared
  if (operation?.sideEffect === true) return 'side_effecting'
  if (operation?.readOnly === true) return 'read_only'
  if (operation?.sideEffect === false) return 'deterministic'
  return 'unknown'
}

function safeAutomaticReplay(operation) {
  return ['pure', 'read_only', 'deterministic', 'idempotent'].includes(operationSafety(operation))
}

function usageTotal(usage) {
  if (!usage || typeof usage !== 'object') return null
  if (Number.isSafeInteger(usage.total) && usage.total >= 0) return usage.total
  if (Number.isSafeInteger(usage.input) && usage.input >= 0 && Number.isSafeInteger(usage.output) && usage.output >= 0) {
    return usage.input + usage.output
  }
  return null
}

function costMicros(cost, currency) {
  if (!cost || cost.currency !== currency || typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || cost.amount < 0) return null
  return Math.round(cost.amount * 1_000_000)
}

function logicalOperationIdentity(store, runId, node, operation, inputs, upstream) {
  const task = store.getTask(runId)
  const run = store.getRun(runId)
  return {
    schema: 'dsh-logical-operation/v1',
    taskId: runId,
    rootTaskId: task?.rootTaskId ?? runId,
    nodeId: node.id,
    action: node.action,
    operationVersion: operation?.version ?? 'unversioned',
    operationBuild: operation?.build ?? null,
    generation: operation?.generation ?? 0,
    inputs,
    upstream: Object.fromEntries(upstream),
    executionScope: task ? { ownerKey: task.ownerKey, projectKey: task.projectKey, sessionId: run?.sessionId ?? null } : { graphRunId: runId },
  }
}

export function createGraphRuntime({
  store = createGraphStore(),
  adapters = {},
  operations = new Map(),
  router,
  prepareContext,
  authorize,
  emit,
  clock = () => Date.now(),
  createId = () => randomUUID(),
  artifactContext,
} = {}) {
  if (typeof authorize !== 'function') throw graphError('authorization-required')
  const operationMap = operations instanceof Map ? operations : new Map(Object.entries(operations))
  const adapterMap = adapters instanceof Map ? adapters : new Map(Object.entries(adapters))
  const runtimeOwner = randomUUID()
  const active = new Map()
  const controllers = new Map()
  const pauseRequests = new Set()
  const resources = resourceCoordinator(store)
  const resultCache = new Map()
  const definitionCache = new Map()
  const taskConfigurations = new Map()
  const budgetReservations = new Map()
  const pendingWork = new Set()
  const pendingCleanups = new Set()
  let cleanupError = null
  let cleanupFailed = false
  let closePromise = null
  let closed = false
  let closing = false

  const opened = () => { if (closed || closing) throw graphError('runtime-closed') }
  const now = () => clock()
  const readOnlyError = node => Object.assign(graphError('read-only-unenforced', node.id), { retryable: false })
  const trackWork = promise => {
    pendingWork.add(promise)
    promise.then(() => pendingWork.delete(promise), () => pendingWork.delete(promise))
    return promise
  }
  const trackCleanup = (promise, graceMs) => {
    const record = { promise: Promise.resolve(promise), graceMs }
    pendingCleanups.add(record)
    record.promise.then(() => pendingCleanups.delete(record), error => {
      cleanupFailed = true
      cleanupError ??= error ?? graphError('cleanup-failed')
      pendingCleanups.delete(record)
    })
    record.promise.catch(() => {})
    return record.promise
  }
  const cleanupGrace = runId => store.getRun(runId)?.definition.policy.cancellationGraceMs ?? 0
  const stoppedOutcome = (stopReason, error) => {
    if (stopReason && error?.name === 'AbortError') {
      return {
        status: 'UNKNOWN',
        failure: { category: stopReason === 'cancelled' ? 'cancellation-unconfirmed' : stopReason, retryable: false },
      }
    }
    return null
  }
  const inactive = runId => {
    opened()
    if (active.has(runId)) throw graphError('run-active', runId)
  }
  const unresolvedUnknown = runId => store.getNodes(runId).some(record => {
    if (record.status === 'UNKNOWN' || record.approval?.reason === 'reconcile-unknown-outcome') return true
    const attempt = store.getLatestAttempt(runId, record.nodeId, record.nodeRunId)
    return attempt?.status === 'UNKNOWN' && record.status !== 'SUCCEEDED'
  })
  function normalizeInterrupted(runId) {
    if (active.has(runId) || resources.activeRuns.has(runId)) return
    const run = store.getRun(runId)
    if (!run) return
    const runningAttempts = store.getAttempts(runId).filter(attempt => attempt.status === 'RUNNING')
    const runningNodes = store.getNodes(runId).filter(node => node.status === 'RUNNING')
    if (!runningAttempts.length && !runningNodes.length) return
    if (run.executionOwner && run.executionOwner !== runtimeOwner && Number.isSafeInteger(run.executionPid)) {
      try {
        process.kill(run.executionPid, 0)
        return
      } catch (error) {
        if (error?.code !== 'ESRCH') return
      }
    }
    store.transaction(() => {
      const timestamp = now()
      for (const attempt of runningAttempts) {
        store.updateAttempt(attempt.attemptId, {
          status: 'UNKNOWN', failure: { category: 'interrupted', retryable: false }, endedAt: timestamp,
        })
      }
      for (const node of runningNodes) {
        nodeStatus(runId, node.nodeId, 'UNKNOWN', {
          failure: { category: 'interrupted', retryable: false }, result: null,
        })
      }
      store.updateRun(runId, { status: 'UNKNOWN', updatedAt: timestamp })
      if (run.executionOwner) store.releaseExecution(runId, run.executionOwner)
    })
  }
  const continuable = runId => {
    inactive(runId)
    const run = store.getRun(runId)
    if (!run) throw graphError('run-not-found', runId)
    normalizeInterrupted(runId)
    configurationFor(runId)
    if (unresolvedUnknown(runId)) throw graphError('reconciliation-required', runId)
    return store.getRun(runId)
  }
  const ids = () => {
    const value = createId()
    if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) throw graphError('invalid-id')
    return value
  }

  function releaseResources(lease) {
    if (!lease || !resources.leases.delete(lease)) return
    for (const notify of [...resources.waiters]) notify()
  }

  function releaseAttemptResources(runId, nodeId, nodeRunId) {
    for (const lease of [...resources.leases]) {
      if (lease.runId === runId && lease.nodeId === nodeId && lease.nodeRunId === nodeRunId) releaseResources(lease)
    }
  }

  async function acquireResources(runId, node, nodeRunId, signal) {
    const lease = { runId, nodeId: node.id, nodeRunId, node }
    while (true) {
      if (signal?.aborted) return null
      const conflict = [...resources.leases].some(holder => resourcesConflict(node, holder.node)) || persistedResourceConflict(store, node)
      if (!conflict) {
        resources.leases.add(lease)
        return lease
      }
      await new Promise(resolve => {
        let timer
        const done = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', done)
          resources.waiters.delete(done)
          resolve()
        }
        resources.waiters.add(done)
        timer = setTimeout(done, 5)
        signal?.addEventListener('abort', done, { once: true })
      })
    }
  }

  function currentAttempt(runId, node, context) {
    const { nodeRunId, attemptId, revision, definitionIdentity, signal } = context
    opened()
    if (signal?.aborted) throw graphError(signal.reason?.code === 'runtime-close' ? 'runtime-closed' : 'execution-cancelled', node.id)
    const run = store.getRun(runId)
    const record = store.getNode(runId, node.id)
    const attempt = store.getAttempt(attemptId)
    const latest = record && store.getLatestAttempt(runId, node.id, record.nodeRunId)
    const currentDefinition = definitionCache.get(runId)
    const currentNode = currentDefinition?.nodes.find(candidate => candidate.id === node.id)
    if (!run || run.revision !== revision || !record || record.nodeRunId !== nodeRunId || record.status !== 'RUNNING' ||
        !attempt || attempt.nodeRunId !== nodeRunId || attempt.status !== 'RUNNING' || latest?.attemptId !== attemptId ||
        !currentDefinition || digest(currentDefinition) !== definitionIdentity || !currentNode || !sameNode(currentNode, node)) {
      throw graphError('stale-attempt', node.id)
    }
    return currentNode
  }

  function authorizeCurrent(phase, runId, node, context, routing, extra = {}) {
    const currentNode = currentAttempt(runId, node, context)
    const event = {
      phase,
      graphRunId: runId,
      node: currentNode,
      nodeRunId: context.nodeRunId,
      attemptId: context.attemptId,
      task: configurationFor(runId)?.context ?? null,
      authorization: configurationFor(runId)?.context?.authorization ?? null,
      ...(routing === undefined ? {} : { routing }),
      ...extra,
    }
    if (!authorize(event)) {
      throw graphError(phase === 'route' ? 'unauthorized-route' : phase === 'disclosure' ? 'unauthorized-disclosure' : 'unauthorized-node', node.id)
    }
  }

  function canDisclose(runId, nodeId, result) {
    const record = store.getNode(runId, nodeId)
    const run = store.getRun(runId)
    if (!record || !run) return false
    const task = configurationFor(runId)?.context ?? null
    const definition = definitionCache.get(runId) ?? task?.task?.plan?.definition ?? task?.plan?.definition ?? task?.plan ?? run.definition
    const node = definition?.nodes?.find(candidate => candidate.id === nodeId)
    if (!node) return false
    const attempt = store.getLatestAttempt(runId, nodeId, record.nodeRunId)
    try {
      return authorize({
        phase: 'disclosure', graphRunId: runId, node, nodeRunId: record.nodeRunId,
        attemptId: attempt?.attemptId ?? null, task, authorization: task?.authorization ?? null,
        outcome: result?.status ?? result?.outcome ?? record.status, result,
      }) === true
    } catch {
      return false
    }
  }

  function createEvent(type, { graphRunId, nodeRunId, attemptId, data = {} }) {
    return { eventId: ids(), graphRunId, nodeRunId: nodeRunId ?? null, attemptId: attemptId ?? null,
      sessionId: store.getRun(graphRunId)?.sessionId ?? null, type, occurredMs: now(), data }
  }

  function emitEvents(events) {
    for (const event of events) {
      try {
        const pending = emit?.(event)
        Promise.resolve(pending).catch(() => {})
      } catch { /* optional event sink */ }
    }
  }

  function publish(type, details) {
    const event = createEvent(type, details)
    store.appendEvent(event)
    emitEvents([event])
  }

  function graphStatus(runId, status) {
    const run = store.getRun(runId)
    if (!run || run.status === status) return
    if (!GRAPH_TRANSITIONS[run.status]?.includes(status)) throw graphError('invalid-graph-transition', `${run.status}:${status}`)
    store.updateRun(runId, { status, updatedAt: now() })
  }

  function commitGraphStatus(runId, status, type, data = {}) {
    let event
    store.transaction(() => {
      graphStatus(runId, status)
      event = createEvent(type, { graphRunId: runId, data })
      store.appendEvent(event)
    })
    emitEvents([event])
  }

  function nodeStatus(runId, nodeId, status, patch = {}) {
    const current = store.getNode(runId, nodeId)
    if (!current) throw graphError('node-not-found', nodeId)
    if (current.status !== status && !TRANSITIONS[current.status]?.includes(status)) {
      throw graphError('invalid-node-transition', `${current.status}:${status}`)
    }
    return store.updateNode(runId, nodeId, { ...patch, status, updatedAt: now() })
  }

  function resultsFor(runId) {
    if (!resultCache.has(runId)) {
      resultCache.set(runId, new Map(store.getNodes(runId)
        .filter(node => node.status === 'SUCCEEDED' && node.result)
        .map(node => [node.nodeId, { ...node.result, status: 'SUCCEEDED' }])))
    }
    return resultCache.get(runId)
  }

  function requeueEligible(runId) {
    const definition = definitionCache.get(runId) ?? store.getRun(runId).definition
    for (const node of definition.nodes) {
      const record = store.getNode(runId, node.id)
      if (!record || record.status !== 'BLOCKED') continue
      const upstreamUnavailable = record.approval?.reason?.startsWith('upstream-result-unavailable:')
      if (record.approval?.required === true && record.approval.approved !== true && !upstreamUnavailable) continue
      const eligible = upstreamUnavailable || ['dependency-failed', 'resource-unresolved'].includes(record.failure?.category)
      if (!eligible || !node.dependsOn.every(id => TERMINAL_SUCCESS.has(store.getNode(runId, id)?.status))) continue
      nodeStatus(runId, node.id, 'PENDING', { failure: null, approval: null })
    }
  }

  function resolveInputs(node, input, results) {
    const values = {}
    for (const [name, reference] of Object.entries(node.inputs)) {
      const source = reference.from === 'input' ? input : results.get(reference.from)
      if (source === undefined) throw graphError('missing-input-value', `${node.id}:${name}`)
      values[name] = reference.path === undefined ? source : valueAtPath(source, reference.path)
      if (values[name] === undefined) throw graphError('missing-input-value', `${node.id}:${name}`)
    }
    return values
  }

  function conditionPassed(node, results) {
    if (!node.condition) return true
    const source = results.get(node.condition.from)
    const actual = valueAtPath(source, node.condition.path)
    if (Object.hasOwn(node.condition, 'equals')) return JSON.stringify(actual) === JSON.stringify(node.condition.equals)
    return (actual !== undefined && actual !== null && actual !== false) === node.condition.exists
  }

  async function routeNode(node, context) {
    if (!router) return { adapter: node.requirements.runtime ?? 'default', route: null, agentRoute: null }
    const routing = await router({
      node,
      requirements: node.requirements,
      graphRunId: context.graphRunId,
      nodeRunId: context.nodeRunId,
      attemptId: context.attemptId,
      sessionId: store.getRun(context.graphRunId)?.sessionId ?? null,
      taskLocalOnly: configurationFor(context.graphRunId)?.context?.authorization?.localOnly === true,
      task: configurationFor(context.graphRunId)?.context ?? null,
      signal: context.signal,
    })
    if (!routing || (!routing.route && !routing.agentRoute && !routing.adapter)) return null
    return routing
  }

  function requireArtifactContext(node) {
    if (!artifactContext || typeof artifactContext.repositoryState !== 'string' || !artifactContext.repositoryState ||
        typeof artifactContext.environment !== 'string' || !artifactContext.environment ||
        typeof artifactContext.authorizationScope !== 'string' || !artifactContext.authorizationScope) {
      throw graphError('artifact-context-required', node.id)
    }
  }

  function assertReusableOperation(node) {
    if (operationMap.get(node.action)?.sideEffect !== false) throw graphError('invalid-artifact-operation', node.id)
  }

  function artifactKey(runId, node, inputs, upstream) {
    requireArtifactContext(node)
    const run = store.getRun(runId)
    return digest({
      schema: GRAPH_SCHEMA,
      graph: { id: run.graphId, version: run.graphVersion, revision: run.revision },
      node,
      operation: {
        action: node.action,
        version: operationMap.get(node.action)?.version ?? null,
        build: operationMap.get(node.action)?.build ?? null,
      },
      inputs,
      upstream: Object.fromEntries(upstream),
      repositoryState: artifactContext.repositoryState,
      environment: artifactContext.environment,
      authorizationScope: artifactContext.authorizationScope,
      ...(store.getTask(runId) ? {
        taskScope: {
          ownerKey: store.getTask(runId).ownerKey,
          projectKey: store.getTask(runId).projectKey,
        },
      } : {}),
    })
  }

  function authorizeArtifact(runId, node, key, artifact) {
    const consumerTask = store.getTask(runId)
    const producerTask = store.getTask(artifact.graphRunId)
    if (consumerTask && producerTask && (consumerTask.ownerKey !== producerTask.ownerKey ||
        consumerTask.projectKey !== producerTask.projectKey)) {
      throw graphError('unauthorized-artifact', node.id)
    }
    if (!authorize({
      phase: 'artifact', graphRunId: runId, node, artifactId: artifact.artifactId, identityKey: key,
      consumerTask, producerTask,
      consumerScope: consumerTask ? { ownerKey: consumerTask.ownerKey, projectKey: consumerTask.projectKey } : null,
      producerScope: producerTask ? { ownerKey: producerTask.ownerKey, projectKey: producerTask.projectKey } : null,
    })) {
      throw graphError('unauthorized-artifact', node.id)
    }
  }

  function reusable(runId, node, inputs, upstream) {
    if (!node.output.reuse) return null
    assertReusableOperation(node)
    const key = artifactKey(runId, node, inputs, upstream)
    const found = store.findArtifact(key)
    if (found) {
      const producerTask = store.getTask(found.graphRunId)
      if (producerTask && (producerTask.phase !== 'COMPLETED' ||
          !['PASS', 'NOT_APPLICABLE'].includes(producerTask.verification?.overall ?? 'NOT_APPLICABLE'))) {
        return { key, artifact: null, rejected: 'producer-verification-not-reusable' }
      }
      authorizeArtifact(runId, node, key, found)
    }
    return { key, artifact: found }
  }

  function persistSuccess(runId, node, result, attemptId, {
    reused = false, identityKey = null, artifact = null, reconciled = false, prepare = null, requeue = false,
  } = {}) {
    let compact
    let didReuse = reused
    let published = result
    const events = []
    store.transaction(() => {
      prepare?.()
      if (artifact) {
        const existing = store.putArtifact(artifact)
        if (existing.artifactId !== artifact.artifactId) {
          authorizeArtifact(runId, node, identityKey, existing)
          didReuse = true
        }
        published = { ...published, resultRef: existing.artifactId }
      }
      compact = persistedResult(published)
      nodeStatus(runId, node.id, 'SUCCEEDED', { result: compact, failure: null })
      const attempt = store.getAttempt(attemptId)
      if (!attempt) throw graphError('stale-attempt', node.id)
      store.updateAttempt(attemptId, { status: 'SUCCEEDED', result: compact, endedAt: now() })
      if (requeue) requeueEligible(runId)
      const nodeRunId = store.getNode(runId, node.id).nodeRunId
      events.push(createEvent('node.completed', {
        graphRunId: runId,
        nodeRunId,
        attemptId,
        data: {
          nodeId: node.id,
          outcome: 'SUCCEEDED',
          reused: didReuse,
          resultRef: compact.resultRef,
          sessionId: compact.sessionId,
          traceId: compact.traceId,
          spanId: compact.spanId,
          runtime: compact.runtime,
          model: compact.model,
          usage: compact.usage,
          cost: compact.cost,
        },
      }))
      if (didReuse && identityKey) {
        events.push(createEvent('artifact.reused', {
          graphRunId: runId, nodeRunId, attemptId,
          data: { nodeId: node.id, artifactId: compact.resultRef, identityKey },
        }))
      }
      if (reconciled) {
        events.push(createEvent('node.reconciled', {
          graphRunId: runId, nodeRunId, attemptId,
          data: { nodeId: node.id, outcome: 'SUCCEEDED' },
        }))
      }
      for (const event of events) store.appendEvent(event)
    })
    releaseBudget(attemptId)
    resultsFor(runId).set(node.id, { ...compact, status: 'SUCCEEDED' })
    emitEvents(events)
    return published
  }

  function persistOutcome(runId, node, attemptId, status, result, {
    lifecycle = true, reconciled = false, prepare = null, requeue = false,
  } = {}) {
    const failure = publicFailure(result.failure, status.toLowerCase())
    const compact = persistedResult(result)
    const events = []
    store.transaction(() => {
      prepare?.()
      store.updateAttempt(attemptId, { status, result: compact, failure, endedAt: now() })
      nodeStatus(runId, node.id, status, { result: compact, failure })
      if (requeue) requeueEligible(runId)
      const nodeRunId = store.getNode(runId, node.id).nodeRunId
      if (lifecycle) {
        events.push(createEvent(status === 'CANCELLED' ? 'node.cancelled' : 'node.failed', {
          graphRunId: runId, nodeRunId, attemptId,
          data: { nodeId: node.id, attempt: store.getAttempt(attemptId).attemptNumber, outcome: status, failure },
        }))
      }
      if (reconciled) {
        events.push(createEvent('node.reconciled', {
          graphRunId: runId, nodeRunId, attemptId,
          data: { nodeId: node.id, outcome: status },
        }))
      }
      for (const event of events) store.appendEvent(event)
    })
    releaseBudget(attemptId)
    emitEvents(events)
    return failure
  }

  function lateSettlement(runId, node, context, promise) {
    settled(promise).then(outcome => {
      if (closed || closing) return
      const run = store.getRun(runId)
      const record = store.getNode(runId, node.id)
      const attempt = store.getAttempt(context.attemptId)
      const latest = record && store.getLatestAttempt(runId, node.id, record.nodeRunId)
      const definition = definitionCache.get(runId)
      const currentNode = definition?.nodes.find(candidate => candidate.id === node.id)
      if (!run || run.revision !== context.revision || !record || record.nodeRunId !== context.nodeRunId ||
          record.status !== 'UNKNOWN' || !attempt || attempt.status !== 'UNKNOWN' ||
          attempt.nodeRunId !== context.nodeRunId || latest?.attemptId !== context.attemptId ||
          !definition || digest(definition) !== context.definitionIdentity || !currentNode || !sameNode(currentNode, node)) return
      const result = outcome.error
        ? { status: 'FAILED', failure: publicFailure(outcome.error, 'late-outcome') }
        : normalizeResult(outcome.value)
      configurationFor(runId)
      if (!authorize({ phase: 'reconcile', graphRunId: runId, node: currentNode, nodeRunId: context.nodeRunId,
        attemptId: context.attemptId, outcome: result, task: configurationFor(runId)?.context ?? null })) return
      if (result.status === 'SUCCEEDED' && !authorize({ phase: 'disclosure', graphRunId: runId, node: currentNode,
        nodeRunId: context.nodeRunId, attemptId: context.attemptId, outcome: result, result })) return
      if (result.status === 'SUCCEEDED') {
        persistSuccess(runId, currentNode, result, context.attemptId, { reconciled: true, requeue: true })
        releaseAttemptResources(runId, node.id, context.nodeRunId)
      } else {
        const status = OUTCOMES.has(result.status) ? result.status : 'UNKNOWN'
        persistOutcome(runId, currentNode, context.attemptId, status, result, {
          lifecycle: false, reconciled: true, requeue: status !== 'UNKNOWN',
        })
        if (status !== 'UNKNOWN') releaseAttemptResources(runId, node.id, context.nodeRunId)
      }
    }).catch(() => {})
  }

  async function performAttempt(runId, node, routing, request, context) {
    const { attemptId, signal: externalSignal } = context
    const adapter = adapterMap.get(routing.adapter ?? 'default')
    if (!adapter || typeof adapter.start !== 'function') throw graphError('unsupported-runtime', routing.adapter)
    if (node.access === 'read_only' && adapter.capabilities?.readOnly !== true) {
      throw readOnlyError(node)
    }
    const graceMs = cleanupGrace(runId)
    const controller = new AbortController()
    let handle
    let disposal
    let stopReason = null
    let stopResolve
    const stopped = new Promise(resolve => { stopResolve = resolve })
    const disposeHandle = () => {
      if (!handle) return Promise.resolve()
      disposal ??= trackCleanup(Promise.resolve().then(() => handle.dispose(controller.signal)), graceMs)
      return disposal
    }
    const awaitDisposal = async () => {
      const cleanup = await within(settled(disposeHandle()), graceMs)
      if (cleanup === null) return { status: 'UNKNOWN', failure: { category: 'cleanup-timeout', retryable: false } }
      if (Object.hasOwn(cleanup, 'error')) return { status: 'UNKNOWN', failure: publicFailure(cleanup.error, 'cleanup-failed') }
      return null
    }
    const stop = reason => {
      if (stopReason) return
      stopReason = reason
      controller.abort()
      stopResolve({ stopReason: true })
      if (handle) disposeHandle()
    }
    const timer = setTimeout(() => stop('timeout'), node.timeoutMs)
    const aborted = () => stop(externalSignal?.reason?.code === 'graph-timeout' ? 'timeout' : 'cancelled')
    if (externalSignal?.aborted) aborted()
    else externalSignal?.addEventListener('abort', aborted, { once: true })
    try {
      const starting = Promise.resolve().then(() => {
        authorizeCurrent('dispatch', runId, node, context, routing)
        return adapter.start({ ...request, routing }, {
          signal: controller.signal,
          attemptId,
          revalidate: parent => authorizeCurrent('dispatch', runId, node, context, routing, { parent }),
        })
      })
      const startingSettled = settled(starting)
      let started = await Promise.race([startingSettled, stopped])
      if (started?.stopReason) {
        const late = await within(startingSettled, graceMs)
        if (!late) {
          trackCleanup((async () => {
            const accepted = await startingSettled
            if (!accepted.value) return
            handle = accepted.value
            await disposeHandle()
            if (typeof handle.result?.then === 'function') lateSettlement(runId, node, context, handle.result)
          })(), graceMs)
          return { status: 'UNKNOWN', failure: { category: stopReason === 'cancelled' ? 'cancellation-unconfirmed' : stopReason, retryable: false } }
        }
        started = late
      }
      if (started.error) {
        const unconfirmed = stoppedOutcome(stopReason, started.error)
        if (unconfirmed) return unconfirmed
        if (stopReason) return { status: 'UNKNOWN', failure: publicFailure(started.error, stopReason) }
        return { status: 'FAILED', failure: publicFailure(started.error) }
      }
      handle = started.value
      if (!handle || typeof handle.executionId !== 'string' || !handle.executionId || typeof handle.result?.then !== 'function' ||
          typeof handle.dispose !== 'function') throw graphError('invalid-execution-handle', node.id)
      store.updateAttempt(attemptId, { executionId: handle.executionId })
      if (stopReason) disposeHandle()
      const executing = settled(handle.result)
      let outcome = await Promise.race([executing, stopped])
      if (outcome?.stopReason) {
        const late = await within(executing, graceMs)
        if (!late) {
          lateSettlement(runId, node, context, handle.result)
          const cleanupFailure = await awaitDisposal()
          return cleanupFailure ?? { status: 'UNKNOWN', failure: { category: stopReason === 'cancelled' ? 'cancellation-unconfirmed' : stopReason, retryable: false } }
        }
        outcome = late
      }
      const cleanupFailure = await awaitDisposal()
      if (cleanupFailure && !outcome.error) outcome = { value: cleanupFailure }
      if (outcome.error) {
        const unconfirmed = stoppedOutcome(stopReason, outcome.error)
        if (unconfirmed) return unconfirmed
        if (stopReason) return { status: 'UNKNOWN', failure: publicFailure(outcome.error, stopReason) }
        return { status: 'FAILED', failure: publicFailure(outcome.error) }
      }
      const result = normalizeResult(outcome.value)
      if (stopReason === 'timeout' && result.status === 'CANCELLED') return { ...result, status: 'UNKNOWN', failure: { category: 'timeout', retryable: false } }
      return result
    } finally {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', aborted)
    }
  }

  async function performOperation(runId, node, inputs, upstream, context) {
    const { signal, attemptId } = context
    const operation = operationMap.get(node.action)
    if (!operation || typeof operation.execute !== 'function') throw graphError('unsupported-operation', node.action)
    if (node.access === 'read_only' && operation.readOnly !== true) throw readOnlyError(node)
    if (node.output.reuse && operation.sideEffect !== false) throw graphError('invalid-artifact-operation', node.id)
    const safety = operationSafety(operation)
    const identity = logicalOperationIdentity(store, runId, node, operation, inputs, upstream)
    const operationKey = `dsh-operation:v1:${digest(identity)}`
    const previous = store.getAttempts(runId).filter(attempt => attempt.nodeId === node.id && attempt.attemptId !== attemptId)
    const external = !['pure', 'read_only', 'deterministic'].includes(safety)
    const previousSuccesses = previous.filter(attempt => attempt.status === 'SUCCEEDED' && attempt.result)
    const successful = external
      ? [...previousSuccesses].reverse().find(attempt => attempt.operationKey === operationKey)
      : null
    const legacySuccess = previousSuccesses.some(attempt => !attempt.operationKey)
    const changedSuccess = previousSuccesses.some(attempt => attempt.operationKey && attempt.operationKey !== operationKey)
    store.updateAttempt(attemptId, {
      operationKey,
      replay: { schema: identity.schema, generation: identity.generation, safety, decision: successful ? 'reuse-success' : 'execute' },
    })
    if (successful) {
      authorizeCurrent('disclosure', runId, node, context, undefined, { outcome: successful.result, result: successful.result })
      publish('node.replay', {
        graphRunId: runId,
        nodeRunId: context.nodeRunId,
        attemptId,
        data: { nodeId: node.id, decision: 'reuse-success', reason: 'compatible-successful-operation', operationKey, safety },
      })
      return {
        ...successful.result,
        status: 'SUCCEEDED',
        usage: null,
        cost: null,
        physicalExecution: false,
        reusedFromAttemptId: successful.attemptId,
        replayedOperation: true,
      }
    }
    if (external && legacySuccess) throw graphError('legacy-operation-identity-unproven', node.id)
    if (external && previousSuccesses.length && operation.repairSafe !== true) {
      throw graphError(changedSuccess ? 'operation-identity-changed' : 'unsafe-successful-side-effect-replay', node.id)
    }
    const controller = new AbortController()
    let stopReason = null
    let stopResolve
    const stopped = new Promise(resolve => { stopResolve = resolve })
    const stop = reason => {
      if (stopReason) return
      stopReason = reason
      controller.abort()
      stopResolve({ stopped: true })
    }
    const timer = setTimeout(() => stop('timeout'), node.timeoutMs)
    const abort = () => stop(signal?.reason?.code === 'graph-timeout' ? 'timeout' : 'cancelled')
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    try {
      const executingPromise = Promise.resolve().then(() => {
        authorizeCurrent('dispatch', runId, node, context)
        return operation.execute({
          node,
          inputs,
          upstream: Object.fromEntries(upstream),
          signal: controller.signal,
          attemptId,
          operationId: `${node.action}:${operation.version ?? 'unversioned'}`,
          idempotencyKey: operation.idempotency === true || safety === 'idempotent' ? operationKey : null,
          operationKey,
          logicalOperationId: operationKey,
          safety,
        })
      })
      const executing = settled(executingPromise)
      let outcome = await Promise.race([executing, stopped])
      if (outcome?.stopped) {
        const late = await within(executing, cleanupGrace(runId))
        if (!late) {
          lateSettlement(runId, node, context, executingPromise)
          return { status: 'UNKNOWN', failure: { category: stopReason === 'cancelled' ? 'cancellation-unconfirmed' : stopReason, retryable: false } }
        }
        outcome = late
      }
      if (outcome.error) {
        const unconfirmed = stoppedOutcome(stopReason, outcome.error)
        if (unconfirmed) return unconfirmed
        if (stopReason) return { status: 'UNKNOWN', failure: publicFailure(outcome.error, stopReason) }
        return { status: 'FAILED', failure: publicFailure(outcome.error) }
      }
      return normalizeResult(outcome.value)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }

  function restoreTaskConfiguration(runId) {
    opened()
    const run = store.getRun(runId)
    if (!run) throw graphError('run-not-found', runId)
    const record = store.getTask(runId)
    if (!record) return taskConfigurations.get(runId) ?? null
    try {
      if (record.taskId !== runId || typeof record.ownerKey !== 'string' || !record.ownerKey ||
          typeof record.objective?.text !== 'string' || !record.objective.text ||
          !record.budget || typeof record.budget !== 'object' || !record.authorization || typeof record.authorization !== 'object' ||
          !record.inputs || typeof record.inputs !== 'object' || Array.isArray(record.inputs) ||
          !Array.isArray(record.constraints) || !Array.isArray(record.acceptanceCriteria)) throw Error('invalid managed task record')
      const parent = record.parentTaskId ? store.getTask(record.parentTaskId) : null
      if (record.parentTaskId && !parent) throw Error('missing parent task record')
      const root = record.rootTaskId ? store.getTask(record.rootTaskId) : null
      if (record.rootTaskId && !root) throw Error('missing root task record')
      const definition = record.plan?.definition ?? record.plan
      const restored = {
        budget: structuredClone(record.budget),
        context: {
          taskId: record.taskId,
          ownerKey: record.ownerKey,
          parentTaskId: record.parentTaskId,
          rootTaskId: record.rootTaskId,
          root,
          projectKey: record.projectKey,
          sessionId: run.sessionId ?? null,
          objective: record.objective.text,
          originalObjective: record.objective.text,
          constraints: structuredClone(record.constraints),
          parentConstraints: parent ? structuredClone(parent.constraints) : [],
          acceptanceCriteria: structuredClone(record.acceptanceCriteria),
          inputs: structuredClone(record.inputs),
          originalInputs: structuredClone(record.inputs),
          authorization: structuredClone(record.authorization),
          localOnly: record.authorization.localOnly === true,
          budget: structuredClone(record.budget),
          policy: structuredClone(definition?.policy ?? run.definition.policy),
          planningEvidence: structuredClone(record.lifecycle?.planningEvidence ?? null),
          parent,
        },
      }
      taskConfigurations.set(runId, restored)
      return restored
    } catch (error) {
      throw graphError('task-configuration-required', `${runId}:${error.message}`)
    }
  }

  function configurationFor(runId) {
    return store.getTask(runId) ? restoreTaskConfiguration(runId) : taskConfigurations.get(runId) ?? null
  }

  function configureTask(runId, { budget = null, context = null } = {}) {
    opened()
    if (!store.getRun(runId)) throw graphError('run-not-found', runId)
    if (store.getTask(runId)) return restoreTaskConfiguration(runId)
    taskConfigurations.set(runId, {
      budget: budget ? structuredClone(budget) : null,
      context: context ? structuredClone(context) : null,
    })
    return taskConfigurations.get(runId)
  }

  function consumedBudget(runId) {
    const configuration = configurationFor(runId)
    const budget = configuration?.budget
    const consumed = { tokens: 0, costMicros: 0, unknownTokens: 0, unknownCost: 0 }
    if (!budget) return consumed
    for (const attempt of store.getAttempts(runId)) {
      if (attempt.result?.physicalExecution === false) continue
      const tokens = usageTotal(attempt.result?.usage)
      if (tokens === null) consumed.unknownTokens++
      else consumed.tokens += tokens
      if (budget.maxCost) {
        const cost = costMicros(attempt.result?.cost, budget.maxCost.currency)
        if (cost === null) consumed.unknownCost++
        else consumed.costMicros += cost
      }
    }
    const planning = configuration?.context?.planningEvidence
    const planningTokens = usageTotal(planning?.usage)
    if (planningTokens !== null) consumed.tokens += planningTokens
    else if (planning?.modelAttempted === true) consumed.unknownTokens++
    if (budget.maxCost) {
      const planningCost = costMicros(planning?.cost, budget.maxCost.currency)
      if (planningCost !== null) consumed.costMicros += planningCost
      else if (planning?.modelAttempted === true) consumed.unknownCost++
    }
    return consumed
  }

  function reserveBudget(runId, node, attemptId) {
    const budget = configurationFor(runId)?.budget
    if (!budget) return
    const consumed = consumedBudget(runId)
    const reserved = [...budgetReservations.values()].filter(value => value.runId === runId)
    const reservedTokens = reserved.reduce((sum, value) => sum + value.tokens, 0)
    const reservedCost = reserved.reduce((sum, value) => sum + value.costMicros, 0)
    const exhaustion = (code, detail) => Object.assign(graphError(code, detail), { retryable: false })
    if (budget.maxTokens !== null && consumed.tokens >= budget.maxTokens) throw exhaustion('token-budget-exceeded', runId)
    if (budget.maxCost && consumed.costMicros >= Math.round(budget.maxCost.amount * 1_000_000)) {
      throw exhaustion('cost-budget-exceeded', runId)
    }
    const tokens = node.requirements?.tokens ?? node.requirements?.outputTokens ?? 0
    const operation = node.type === 'tool' ? operationMap.get(node.action) : null
    const estimatedCost = budget.maxCost ? costMicros(operation?.costEstimate ?? operation?.estimatedCost, budget.maxCost.currency) ?? 0 : 0
    if (budget.maxTokens !== null && consumed.tokens + reservedTokens + tokens > budget.maxTokens) {
      throw exhaustion('token-budget-exceeded', node.id)
    }
    if (budget.maxCost && consumed.costMicros + reservedCost + estimatedCost > Math.round(budget.maxCost.amount * 1_000_000)) {
      throw exhaustion('cost-budget-exceeded', node.id)
    }
    budgetReservations.set(attemptId, { runId, tokens, costMicros: estimatedCost })
  }

  function releaseBudget(attemptId) {
    budgetReservations.delete(attemptId)
  }

  function budgetSerializes(runId, node, running, definition) {
    const budget = configurationFor(runId)?.budget
    if (!budget || (!budget.maxTokens && !budget.maxCost) || running.size === 0) return false
    if (budget.maxCost) return true
    if (!node.requirements?.tokens) return true
    return [...running.keys()].some(id => !definition.nodes.find(candidate => candidate.id === id)?.requirements?.tokens)
  }

  function replayEligibility(runId, nodeIds) {
    const definition = definitionCache.get(runId) ?? store.getRun(runId)?.definition
    if (!definition) throw graphError('run-not-found', runId)
    const blocked = []
    const reusable = []
    for (const nodeId of nodeIds) {
      const node = definition.nodes.find(candidate => candidate.id === nodeId)
      const record = store.getNode(runId, nodeId)
      if (!node || !record) {
        blocked.push({ nodeId, reason: 'invalid-repair-scope', safety: 'unknown' })
        continue
      }
      const latest = store.getLatestAttempt(runId, nodeId, record.nodeRunId)
      if (record.status === 'UNKNOWN' || latest?.status === 'UNKNOWN') {
        blocked.push({ nodeId, reason: 'reconciliation-required', safety: 'unknown' })
        continue
      }
      const attempts = store.getAttempts(runId).filter(attempt => attempt.nodeId === nodeId)
      const successes = attempts.filter(attempt => attempt.status === 'SUCCEEDED' && attempt.result)
      const hasRecordedSuccess = successes.some(attempt => attempt.operationKey)
      const hasLegacySuccess = successes.some(attempt => !attempt.operationKey)
      const safety = node.type === 'tool' ? operationSafety(operationMap.get(node.action)) : node.access === 'write' ? 'side_effecting' : 'read_only'
      const external = node.type === 'agent' ? node.access === 'write' : !['pure', 'read_only', 'deterministic'].includes(safety)
      if (hasLegacySuccess && external) {
        blocked.push({ nodeId, reason: 'legacy-operation-identity-unproven', safety })
        continue
      }
      if (record.status !== 'SUCCEEDED') {
        const replayable = hasRecordedSuccess || (node.type === 'agent' ? node.access !== 'write' : safeAutomaticReplay(operationMap.get(node.action)))
        if (attempts.length && !replayable) blocked.push({ nodeId, reason: 'unsafe-operation-retry', safety })
        continue
      }
      const replayable = hasRecordedSuccess || (node.type === 'agent' ? node.access === 'read_only' : safeAutomaticReplay(operationMap.get(node.action)))
      if (hasRecordedSuccess && node.type === 'tool' && external) {
        reusable.push({ nodeId, reason: 'compatible-successful-operation', safety })
      }
      const repeatable = node.type === 'tool' && operationMap.get(node.action)?.repairSafe === true
      if (!replayable && !repeatable) {
        blocked.push({ nodeId, reason: 'unsafe-successful-side-effect-replay', safety })
      }
    }
    return { eligible: blocked.length === 0, blocked, reusable }
  }

  async function executeNode(runId, node, input, signal) {
    const record = store.getNode(runId, node.id)
    const lease = await acquireResources(runId, node, record.nodeRunId, signal)
    if (!lease) {
      nodeStatus(runId, node.id, 'CANCELLED')
      return
    }
    let retainResources = false
    try {
      while (true) {
      const current = store.getNode(runId, node.id)
      const latest = store.getLatestAttempt(runId, node.id, current.nodeRunId)
      const cumulativeAttempts = Math.max(current.attemptCount, latest?.attemptNumber ?? 0)
      if (cumulativeAttempts >= node.retry.maxRetries + 1) {
        nodeStatus(runId, node.id, 'FAILED', { failure: { category: 'retry-exhausted', retryable: false } })
        return
      }
      if (store.getAttempts(runId).length >= store.getRun(runId).definition.policy.maxAttempts) {
        nodeStatus(runId, node.id, 'FAILED', { failure: { category: 'attempt-limit', retryable: false } })
        return
      }
      const attemptNumber = cumulativeAttempts + 1
      const attemptId = ids()
      try {
        reserveBudget(runId, node, attemptId)
      } catch (error) {
        nodeStatus(runId, node.id, 'FAILED', { failure: publicFailure(error) })
        return
      }
      const startedAt = now()
      const revision = store.getRun(runId).revision
      const definitionIdentity = digest(definitionCache.get(runId))
      const startedEvent = createEvent('node.started', {
        graphRunId: runId, nodeRunId: current.nodeRunId, attemptId,
        data: { nodeId: node.id, attempt: attemptNumber },
      })
      store.transaction(() => {
        store.createAttempt({
          attemptId, graphRunId: runId, nodeId: node.id, nodeRunId: current.nodeRunId,
          attemptNumber, status: 'RUNNING', startedAt,
        })
        nodeStatus(runId, node.id, 'RUNNING', { attemptCount: attemptNumber, failure: null })
        store.appendEvent(startedEvent)
      })
      emitEvents([startedEvent])
      let result
      let resultValue
      let routing
      const attemptContext = { graphRunId: runId, nodeRunId: current.nodeRunId, attemptId, revision, definitionIdentity, signal }
      try {
        if (node.type === 'agent' && node.access === 'read_only') {
          const selected = node.requirements.runtime ? [adapterMap.get(node.requirements.runtime)] : [...new Set(adapterMap.values())]
          if (!selected.some(candidate => candidate?.capabilities?.readOnly === true)) throw readOnlyError(node)
        }
        assertRequiredUpstreamAvailable({ node, upstream: resultsFor(runId) })
        const upstreamResults = upstreamFor(node, resultsFor(runId))
        const inputs = resolveInputs(node, input, node.type === 'agent' ? upstreamResults : resultsFor(runId))
        const handoffUpstream = node.type === 'agent' ? agentHandoffUpstream(upstreamResults) : upstreamResults
        if (node.output.reuse) {
          const reuse = reusable(runId, node, inputs, upstreamResults)
          if (reuse.artifact) {
            const result = {
              status: 'SUCCEEDED', structured: reuse.artifact.value, resultRef: reuse.artifact.artifactId,
              usage: null, cost: null, physicalExecution: false,
            }
            authorizeCurrent('disclosure', runId, node, attemptContext, undefined, { outcome: result, result })
            persistSuccess(runId, node, result, attemptId, { reused: true, identityKey: reuse.key })
            return
          }
        }
        if (node.type === 'tool') {
          resultValue = await performOperation(runId, node, inputs, upstreamResults, attemptContext)
          if (resultValue?.replayedOperation === true) {
            const { replayedOperation: _replayedOperation, ...replayed } = resultValue
            persistSuccess(runId, node, replayed, attemptId, { reused: true })
            return
          }
        } else {
          authorizeCurrent('dispatch', runId, node, attemptContext)
          routing = await routeNode(node, attemptContext)
          currentAttempt(runId, node, attemptContext)
          publish('node.routing', {
            graphRunId: runId, nodeRunId: current.nodeRunId, attemptId,
            data: {
              nodeId: node.id,
              recommendationId: routing?.recommendationId ?? null,
              route: publicRouting(routing)?.route ?? null,
              agentRoute: publicRouting(routing)?.agentRoute ?? null,
              denied: routing === null,
              capability: routing?.capability ?? null,
            },
          })
          if (!routing) throw graphError('routing-denied', node.id)
          authorizeCurrent('route', runId, node, attemptContext, routing)
          const routedAdapter = adapterMap.get(routing.adapter ?? 'default')
          if (node.access === 'read_only' && routedAdapter?.capabilities?.readOnly !== true) throw readOnlyError(node)
          const upstream = Object.fromEntries(handoffUpstream)
          const context = prepareContext ? await prepareContext({
            node, inputs, upstream, routing, graphRunId: runId, nodeRunId: current.nodeRunId, attemptId, signal,
            task: configurationFor(runId)?.context ?? null,
          }) : { prompt: node.objective }
          currentAttempt(runId, node, attemptContext)
          publish('context.prepared', {
            graphRunId: runId, nodeRunId: current.nodeRunId, attemptId,
            data: {
              nodeId: node.id,
              bytes: context.context?.bytes ?? Buffer.byteLength(context.prompt ?? context.text ?? node.objective, 'utf8'),
              upstreamReferences: context.context?.upstreamReferences?.length ?? node.dependsOn.length,
              memoryReferences: context.context?.memoryReferences?.length ?? 0,
            },
          })
          authorizeCurrent('dispatch', runId, node, attemptContext, routing)
          resultValue = await performAttempt(runId, node, routing, {
            node,
            inputs,
            upstream,
            prompt: context.prompt ?? context.text ?? node.objective,
            context: context.context ?? null,
            graphRunId: runId,
            nodeRunId: current.nodeRunId,
            sessionId: store.getRun(runId).sessionId,
          }, attemptContext)
        }
        result = normalizeResult(resultValue)
        if (result.status === 'SUCCEEDED') {
          authorizeCurrent('disclosure', runId, node, attemptContext, routing, { outcome: result, result })
        }
      } catch (error) {
        result = { status: 'FAILED', ...consumptionMetadata(result ?? resultValue), failure: publicFailure(error) }
      }
      if (result.status === 'SUCCEEDED') {
        let artifact = null
        let identityKey = null
        if (node.output.reuse) {
          assertReusableOperation(node)
          const currentResults = resultsFor(runId)
          const inputs = resolveInputs(node, input, currentResults)
          identityKey = artifactKey(runId, node, inputs, upstreamFor(node, currentResults))
          const safe = safeJson(result.structured)
          if (!safe.safe) {
            result = { status: 'FAILED', ...consumptionMetadata(result), failure: { category: 'sensitive-artifact', retryable: false } }
          } else {
            artifact = { artifactId: ids(), identityKey, graphRunId: runId, nodeId: node.id, value: safe.value, createdAt: now() }
          }
        }
        if (result.status === 'SUCCEEDED') {
          try {
            persistSuccess(runId, node, result, attemptId, { artifact, identityKey })
            return
          } catch (error) {
            if (error.code !== 'unauthorized-artifact') throw error
            result = { status: 'FAILED', ...consumptionMetadata(result), failure: publicFailure(error) }
          }
        }
      }
      const status = OUTCOMES.has(result.status) ? result.status : 'UNKNOWN'
      if (status === 'UNKNOWN') retainResources = true
      const failure = persistOutcome(runId, node, attemptId, status, result)
      if (status !== 'FAILED' || failure.retryable === false || ['routing-denied', 'unauthorized-node', 'unauthorized-route', 'read-only-unenforced', 'invalid-artifact-operation', 'token-budget-exceeded', 'cost-budget-exceeded'].includes(failure.category)) return
      if (node.type === 'agent' && node.access === 'write') {
        nodeStatus(runId, node.id, 'FAILED', {
          failure: { category: 'unsafe-operation-retry', retryable: false, cause: failure.category, safety: 'side_effecting' },
        })
        return
      }
      if (node.type === 'tool' && !safeAutomaticReplay(operationMap.get(node.action))) {
        nodeStatus(runId, node.id, 'FAILED', {
          failure: { category: 'unsafe-operation-retry', retryable: false, cause: failure.category, safety: operationSafety(operationMap.get(node.action)) },
        })
        return
      }
      if (attemptNumber <= node.retry.maxRetries) {
        publish('node.retry', {
          graphRunId: runId, nodeRunId: current.nodeRunId, attemptId,
          data: { nodeId: node.id, attempt: attemptNumber + 1, previousAttemptId: attemptId },
        })
        nodeStatus(runId, node.id, 'READY')
        if (node.retry.backoffMs) {
          const completed = await new Promise(resolve => {
            const timer = setTimeout(() => resolve(true), node.retry.backoffMs)
            signal?.addEventListener('abort', () => {
              clearTimeout(timer)
              resolve(false)
            }, { once: true })
          })
          if (!completed || signal?.aborted) {
            nodeStatus(runId, node.id, 'CANCELLED', { failure: { category: 'cancelled', retryable: false } })
            return
          }
        }
        continue
      }
      if (attemptNumber > 1) {
        nodeStatus(runId, node.id, 'FAILED', { failure: { category: 'retry-exhausted', retryable: false, cause: failure.category } })
      }
      return
      }
    } finally {
      if (!retainResources) releaseResources(lease)
    }
  }

  function finalStatus(runId, signal, timedOut = false) {
    const nodes = store.getNodes(runId)
    const definition = definitionCache.get(runId) ?? store.getRun(runId).definition
    const states = new Map(nodes.map(node => [node.nodeId, node.status]))
    const relevant = definition.nodes.map(node => states.get(node.id))
    if (relevant.includes('UNKNOWN')) return 'UNKNOWN'
    if (relevant.includes('WAITING_APPROVAL') || nodes.some(node => node.approval?.required && node.approval?.approved !== true && node.status === 'BLOCKED')) return 'WAITING_APPROVAL'
    if (relevant.includes('FAILED')) return 'FAILED'
    if (timedOut && !relevant.every(status => TERMINAL_SUCCESS.has(status))) return 'UNKNOWN'
    if (signal?.aborted || relevant.includes('CANCELLED')) return 'CANCELLED'
    if (relevant.includes('BLOCKED')) return 'FAILED'
    if (relevant.every(status => TERMINAL_SUCCESS.has(status))) return 'SUCCEEDED'
    return 'UNKNOWN'
  }

  function interruptPersistence(runId) {
    store.transaction(() => {
      const timestamp = now()
      for (const attempt of store.getAttempts(runId)) {
        if (attempt.status === 'RUNNING') {
          store.updateAttempt(attempt.attemptId, {
            status: 'UNKNOWN', failure: { category: 'persistence-interrupted', retryable: false }, endedAt: timestamp,
          })
        }
      }
      for (const node of store.getNodes(runId)) {
        if (node.status === 'RUNNING') {
          nodeStatus(runId, node.nodeId, 'UNKNOWN', {
            failure: { category: 'persistence-interrupted', retryable: false }, result: null,
          })
        }
      }
      store.updateRun(runId, { status: 'UNKNOWN', updatedAt: timestamp })
    })
  }

  function drive(runId, { input = {}, signal } = {}) {
    continuable(runId)
    pauseRequests.delete(runId)
    store.claimExecution(runId, runtimeOwner)
    resources.activeRuns.add(runId)
    const controller = new AbortController()
    controllers.set(runId, controller)
    if (signal?.aborted) controller.abort()
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    let graphTimedOut = false
    let deadline
    const promise = (async () => {
      await Promise.resolve()
      const startedAt = now()
      const policy = (definitionCache.get(runId) ?? store.getRun(runId).definition).policy
      deadline = setTimeout(() => {
        graphTimedOut = true
        controller.abort({ code: 'graph-timeout' })
      }, policy.timeoutMs)
      const running = new Map()
      try {
        commitGraphStatus(runId, 'RUNNING', 'graph.started', {
          mode: store.getRun(runId).mode, revision: store.getRun(runId).revision,
        })
        while (true) {
          const run = store.getRun(runId)
          const definition = definitionCache.get(runId) ?? run.definition
          const records = new Map(store.getNodes(runId).map(record => [record.nodeId, record]))
          let waiting = run.status === 'WAITING_APPROVAL' || pauseRequests.has(runId)
          for (const node of definition.nodes) {
            const record = records.get(node.id)
            if (!record || record.status !== 'BLOCKED' || record.approval?.approved === true) continue
            waiting = true
          }
          for (const node of definition.nodes) {
            const record = records.get(node.id)
            if (!record || TERMINAL_SUCCESS.has(record.status) || TERMINAL_FAILURE.has(record.status) || running.has(node.id) || record.status === 'RUNNING') continue
            const dependencies = node.dependsOn.map(id => store.getNode(runId, id)?.status)
            if (dependencies.some(status => TERMINAL_FAILURE.has(status))) {
              if (!['BLOCKED', 'CANCELLED', 'UNKNOWN', 'FAILED'].includes(record.status)) {
                nodeStatus(runId, node.id, 'BLOCKED', { failure: { category: 'dependency-failed', retryable: false } })
                publish('node.blocked', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId: node.id, reason: 'dependency-failed' } })
              }
              continue
            }
            if (!dependencies.every(status => TERMINAL_SUCCESS.has(status))) continue
            if (record.status === 'BLOCKED') continue
            const requiredUpstream = node.type === 'tool'
              ? node.dependsOn
              : [...new Set(Object.values(node.inputs).map(reference => reference.from).filter(from => from !== 'input'))]
            const unavailableUpstream = requiredUpstream.find(id => {
              const upstreamRecord = store.getNode(runId, id)
              if (upstreamRecord?.status !== 'SUCCEEDED') return false
              const result = resultsFor(runId).get(id) ?? upstreamRecord.result
              return !classifyResultContent(result).meaningful
            })
            if (unavailableUpstream) {
              nodeStatus(runId, node.id, 'BLOCKED', {
                approval: { required: true, approved: false, reason: `upstream-result-unavailable:${unavailableUpstream}` },
              })
              graphStatus(runId, 'WAITING_APPROVAL')
              waiting = true
              publish('node.blocked', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId: node.id, reason: 'upstream-result-unavailable' } })
              continue
            }
            if (!conditionPassed(node, resultsFor(runId))) {
              nodeStatus(runId, node.id, 'SKIPPED')
              publish('node.skipped', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId: node.id } })
              continue
            }
            if (node.approval?.required && record.approval?.approved !== true) {
              nodeStatus(runId, node.id, 'BLOCKED', { approval: { required: true, approved: false, reason: node.approval.reason ?? null } })
              graphStatus(runId, 'WAITING_APPROVAL')
              waiting = true
              publish('node.approval-required', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId: node.id, reason: node.approval.reason ?? null } })
              continue
            }
            if (controller.signal.aborted) {
              if (record.status !== 'CANCELLED') nodeStatus(runId, node.id, 'CANCELLED')
              continue
            }
            const unresolvedResource = definition.nodes.find(holder => {
              if (holder.id === node.id) return false
              const holderRecord = records.get(holder.id)
              if (!holderRecord) return false
              const latest = store.getLatestAttempt(runId, holder.id, holderRecord.nodeRunId)
              const unresolved = holderRecord.status === 'UNKNOWN' ||
                holderRecord.approval?.reason === 'reconcile-unknown-outcome' ||
                (latest?.status === 'UNKNOWN' && holderRecord.status !== 'SUCCEEDED')
              return unresolved && resourcesConflict(node, holder)
            })
            if (unresolvedResource) {
              nodeStatus(runId, node.id, 'BLOCKED', {
                failure: { category: 'resource-unresolved', retryable: false, resourceNodeId: unresolvedResource.id },
              })
              publish('node.blocked', {
                graphRunId: runId, nodeRunId: record.nodeRunId,
                data: { nodeId: node.id, reason: 'resource-unresolved', resourceNodeId: unresolvedResource.id },
              })
              continue
            }
            if (waiting && !node.approval?.required || running.size >= definition.policy.maxConcurrency) continue
            if (budgetSerializes(runId, node, running, definition)) continue
            const conflict = [...running.keys()].some(id => resourcesConflict(node, definition.nodes.find(candidate => candidate.id === id)))
            if (conflict) continue
            if (!['READY', 'RUNNING'].includes(record.status)) nodeStatus(runId, node.id, 'READY')
            publish('node.ready', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId: node.id } })
            const job = executeNode(runId, node, input, controller.signal).finally(() => running.delete(node.id))
            running.set(node.id, job)
          }
          if (!running.size) break
          await Promise.race(running.values())
        }
        const outcome = finalStatus(runId, controller.signal, graphTimedOut)
        const pausable = store.getNodes(runId).some(node => ['PENDING', 'READY', 'RUNNING'].includes(node.status))
        const status = pauseRequests.has(runId) && pausable ? 'PAUSED' : outcome
        commitGraphStatus(runId, status, status === 'PAUSED' ? 'graph.paused' : 'graph.completed', {
          outcome: status, schedulerDurationMs: Math.max(0, now() - startedAt),
        })
        return inspect(runId)
      } catch (error) {
        try { interruptPersistence(runId) } catch { /* preserve the original persistence failure */ }
        throw error
      } finally {
        clearTimeout(deadline)
        controllers.delete(runId)
        active.delete(runId)
        resources.activeRuns.delete(runId)
        store.releaseExecution(runId, runtimeOwner)
        signal?.removeEventListener('abort', abort)
      }
    })()
    active.set(runId, promise)
    return promise
  }

  function createRun(definition, { mode, input, signal, sessionId }) {
    opened()
    const validated = validateGraph(definition, { operations: operationMap, authorize })
    if (validated.nodes.some(node => node.output.reuse)) {
      for (const node of validated.nodes) if (node.output.reuse) requireArtifactContext(node)
    }
    const graphRunId = ids()
    const timestamp = now()
    store.transaction(() => {
      store.createRun({
        graphRunId,
        graphId: validated.id,
        graphVersion: validated.version,
        revision: validated.revision,
        mode,
        status: 'PENDING',
        sessionId: sessionId ?? null,
        definition: persistedDefinition(validated),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      for (const node of validated.nodes) {
        store.createNode({
          graphRunId, nodeId: node.id, nodeRunId: ids(), status: 'PENDING', updatedAt: timestamp,
        })
      }
    })
    resultCache.set(graphRunId, new Map())
    definitionCache.set(graphRunId, validated)
    const executable = { ...store.getRun(graphRunId), definition: validated }
    store.updateRun(graphRunId, { definition: persistedDefinition(validated), updatedAt: timestamp })
    return { graphRunId, executable, input, signal }
  }

  function matchingDefinition(runId, supplied) {
    const stored = store.getRun(runId)
    if (!stored) throw graphError('run-not-found', runId)
    const validated = validateGraph(supplied, { operations: operationMap, authorize })
    const { _identity, ...storedDefinition } = stored.definition
    if (JSON.stringify(sanitizedDefinition(validated)) !== JSON.stringify(storedDefinition) ||
        (Object.hasOwn(stored.definition, '_identity') && digest(validated) !== _identity)) {
      throw graphError('definition-mismatch', runId)
    }
    return validated
  }

  function materialize(runId, supplied) {
    const validated = matchingDefinition(runId, supplied)
    store.updateRun(runId, { definition: persistedDefinition(validated), updatedAt: now() })
    definitionCache.set(runId, validated)
    return validated
  }

  function executableDefinition(runId, supplied) {
    if (supplied) return materialize(runId, supplied)
    if (definitionCache.has(runId)) return definitionCache.get(runId)
    const stored = store.getRun(runId)
    if (!stored) throw graphError('run-not-found', runId)
    if (stored.definition.nodes.some(node => node.objective === '[omitted from graph state]')) {
      throw graphError('definition-required', runId)
    }
    const { _identity, ...definition } = stored.definition
    return validateGraph(definition, { operations: operationMap, authorize })
  }

  function installDefinition(runId, definition) {
    const run = store.getRun(runId)
    const previousNodes = new Map(store.getNodes(runId).map(node => [node.nodeId, node]))
    definitionCache.set(runId, definition)
    store.updateRun(runId, { definition: persistedDefinition(definition), updatedAt: now() })
    for (const node of definition.nodes) {
      if (!previousNodes.has(node.id)) {
        store.createNode({ graphRunId: runId, nodeId: node.id, nodeRunId: ids(), status: 'PENDING', updatedAt: now() })
      }
    }
  }

  function inspect(runId) {
    if (closed) throw graphError('runtime-closed')
    normalizeInterrupted(runId)
    const run = store.getRun(runId)
    if (!run) return null
    return {
      ...run,
      nodes: store.getNodes(runId),
      attempts: store.getAttempts(runId),
      events: store.getEvents(runId),
    }
  }

  return Object.freeze({
    create(definition, options = {}) {
      const created = createRun(definition, { ...options, mode: options.mode ?? 'STATIC_GRAPH' })
      return inspect(created.graphRunId)
    },

    run(definition, options = {}) {
      const created = createRun(definition, { ...options, mode: options.mode ?? 'STATIC_GRAPH' })
      installDefinition(created.graphRunId, created.executable.definition)
      return drive(created.graphRunId, created)
    },

    runDynamic({ planner, input = {}, signal, sessionId } = {}) {
      opened()
      if (typeof planner !== 'function') throw graphError('planner-required')
      const planning = (async () => {
        const started = now()
        const proposal = await planner({ input, signal })
        opened()
        const definition = proposal?.definition ?? proposal
        const created = createRun(definition, { mode: 'DYNAMIC_GRAPH', input, signal, sessionId })
        installDefinition(created.graphRunId, created.executable.definition)
        publish('graph.planner.completed', {
          graphRunId: created.graphRunId,
          data: { durationMs: Math.max(0, now() - started), usage: proposal?.usage ?? null, cost: proposal?.cost ?? null },
        })
        return drive(created.graphRunId, created)
      })()
      return trackWork(planning)
    },

    async execute({ mode = 'DIRECT', definition, direct, planner, ...options } = {}) {
      if (mode === 'DIRECT') {
        opened()
        if (typeof direct !== 'function') throw graphError('direct-executor-required')
        return trackWork(Promise.resolve(direct(options.input ?? {}, options.signal)))
      }
      if (mode === 'STATIC_GRAPH') return this.run(definition, options)
      if (mode === 'DYNAMIC_GRAPH') return this.runDynamic({ planner, ...options })
      throw graphError('invalid-execution-mode')
    },

    resume(runId, options = {}) {
      if (options.definition) materialize(runId, options.definition)
      return drive(runId, options)
    },

    async recover(runId, { definition, input = {}, signal, repositoryState } = {}) {
      inactive(runId)
      const existing = store.getRun(runId)
      if (!existing) throw graphError('run-not-found', runId)
      configurationFor(runId)
      const interrupted = store.getAttempts(runId).some(attempt => attempt.status === 'RUNNING') ||
        store.getNodes(runId).some(node => node.status === 'RUNNING')
      if (interrupted) normalizeInterrupted(runId)
      else continuable(runId)
      const executable = executableDefinition(runId, definition)
      if (!authorize({ phase: 'recover', graphRunId: runId, definition: executable, repositoryState })) {
        throw graphError('unauthorized-recovery', runId)
      }
      if (executable.nodes.some(node => node.access === 'write') && typeof repositoryState !== 'string') {
        throw graphError('repository-state-required', runId)
      }
      const replayNodes = executable.nodes.filter(node => {
        const record = store.getNode(runId, node.id)
        return record && ['FAILED', 'CANCELLED'].includes(record.status) && !record.approval?.required
      }).map(node => node.id)
      const eligibility = replayEligibility(runId, replayNodes)
      if (!eligibility.eligible) throw graphError('unsafe-retry-replay', JSON.stringify(eligibility.blocked))
      let waiting = false
      store.transaction(() => {
        installDefinition(runId, executable)
        for (const node of executable.nodes) {
          const record = store.getNode(runId, node.id)
          if (record.status === 'RUNNING') {
            for (const attempt of store.getAttempts(runId).filter(attempt => attempt.nodeId === node.id &&
                attempt.nodeRunId === record.nodeRunId && attempt.status === 'RUNNING')) {
              store.updateAttempt(attempt.attemptId, { status: 'UNKNOWN', failure: { category: 'interrupted', retryable: false }, endedAt: now() })
            }
            nodeStatus(runId, node.id, 'UNKNOWN', { failure: { category: 'interrupted', retryable: false } })
          }
          const current = store.getNode(runId, node.id)
          if (current.status === 'UNKNOWN') {
            nodeStatus(runId, node.id, 'BLOCKED', { approval: { required: true, approved: false, reason: 'reconcile-unknown-outcome' } })
            continue
          }
          if (current.approval?.required && current.approval.approved !== true) continue
          if (!TERMINAL_SUCCESS.has(current.status)) nodeStatus(runId, node.id, 'PENDING', { failure: null, result: null })
        }
        if (unresolvedUnknown(runId)) {
          if (store.getRun(runId).status !== 'RUNNING') graphStatus(runId, 'RUNNING')
          graphStatus(runId, 'WAITING_APPROVAL')
          waiting = true
        }
      })
      if (waiting) return inspect(runId)
      return drive(runId, { input, signal })
    },

    async reconcile(runId, nodeId, { attemptId, nodeRunId, outcome, definition, input = {}, signal } = {}) {
      inactive(runId)
      configurationFor(runId)
      const node = store.getRun(runId)?.definition.nodes.find(node => node.id === nodeId)
      const executable = definition ? matchingDefinition(runId, definition) : executableDefinition(runId)
      const definitionNode = executable.nodes.find(node => node.id === nodeId)
      const record = store.getNode(runId, nodeId)
      if (!node || !definitionNode || !record || !OUTCOMES.has(outcome?.status) ||
          typeof nodeRunId !== 'string' || nodeRunId !== record.nodeRunId) {
        throw graphError('invalid-reconciliation', nodeId)
      }
      const attempt = store.getLatestAttempt(runId, nodeId, record.nodeRunId)
      const supplyingMissingResult = outcome.status === 'SUCCEEDED' && record.status === 'SUCCEEDED' &&
        record.result?.resultOmitted === true && attempt?.status === 'SUCCEEDED'
      const reconcilingUnknown = attempt?.status === 'UNKNOWN' &&
        (record.status === 'UNKNOWN' || (record.status === 'BLOCKED' && record.approval?.reason === 'reconcile-unknown-outcome'))
      if (!attempt || typeof attemptId !== 'string' || attempt.attemptId !== attemptId ||
          (!reconcilingUnknown && !supplyingMissingResult) ||
          !authorize({ phase: 'reconcile', graphRunId: runId, node: definitionNode, nodeRunId: record.nodeRunId,
            attemptId: attempt.attemptId, outcome, task: configurationFor(runId)?.context ?? null })) {
        throw graphError('invalid-reconciliation', nodeId)
      }
      if (outcome.status === 'SUCCEEDED' && !authorize({ phase: 'disclosure', graphRunId: runId, node: definitionNode,
        nodeRunId: record.nodeRunId, attemptId: attempt.attemptId, outcome, result: outcome })) {
        throw graphError('unauthorized-disclosure', nodeId)
      }
      if (definition) materialize(runId, definition)
      const prepare = () => {
        if (record.status === 'BLOCKED') nodeStatus(runId, nodeId, 'UNKNOWN', { approval: null })
      }
      if (outcome.status === 'SUCCEEDED') {
        persistSuccess(runId, definitionNode, outcome, attempt.attemptId, { reconciled: true, prepare, requeue: true })
        releaseAttemptResources(runId, nodeId, record.nodeRunId)
      } else {
        persistOutcome(runId, definitionNode, attempt.attemptId, outcome.status, outcome, {
          lifecycle: false, reconciled: true, prepare, requeue: outcome.status !== 'UNKNOWN',
        })
        if (outcome.status !== 'UNKNOWN') releaseAttemptResources(runId, nodeId, record.nodeRunId)
      }
      if (unresolvedUnknown(runId)) return inspect(runId)
      return drive(runId, { input, signal })
    },

    async approve(runId, nodeId, { input = {}, signal, approved = true, definition: suppliedDefinition } = {}) {
      continuable(runId)
      const record = store.getNode(runId, nodeId)
      const definition = executableDefinition(runId, suppliedDefinition)
      const node = definition.nodes.find(node => node.id === nodeId)
      if (!record || !node || record.status !== 'BLOCKED' || record.approval?.required !== true ||
          !authorize({ phase: 'approval', graphRunId: runId, node, approved })) throw graphError('approval-denied', nodeId)
      if (record.approval.reason === 'reconcile-unknown-outcome' || record.approval.reason?.startsWith('upstream-result-unavailable:')) {
        throw graphError('reconciliation-required', nodeId)
      }
      if (!approved) {
        let rejectedEvent
        store.transaction(() => {
          nodeStatus(runId, nodeId, 'CANCELLED', {
            approval: { ...record.approval, approved: false, rejected: true },
            failure: { category: 'approval-rejected', retryable: false },
          })
          const remaining = store.getNodes(runId).some(candidate => candidate.status === 'BLOCKED' &&
            candidate.approval?.required === true && candidate.approval?.approved !== true)
          graphStatus(runId, remaining ? 'WAITING_APPROVAL' : 'CANCELLED')
          rejectedEvent = createEvent('node.rejected', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId } })
          store.appendEvent(rejectedEvent)
        })
        emitEvents([rejectedEvent])
        return inspect(runId)
      }
      let event
      store.transaction(() => {
        nodeStatus(runId, nodeId, 'PENDING', { approval: { ...record.approval, approved: true } })
        graphStatus(runId, 'RUNNING')
        event = createEvent('node.approved', { graphRunId: runId, nodeRunId: record.nodeRunId, data: { nodeId } })
        store.appendEvent(event)
      })
      emitEvents([event])
      return drive(runId, { input, signal })
    },

    async replan(runId, proposal, { input = {}, signal, invalidate = [], previousDefinition, onAccepted } = {}) {
      const current = continuable(runId)
      if (onAccepted !== undefined && typeof onAccepted !== 'function') throw graphError('invalid-repair-scope', runId)
      if (!Array.isArray(invalidate) || invalidate.some(id => typeof id !== 'string')) throw graphError('invalid-repair-scope', runId)
      const requestedInvalidation = new Set(invalidate)
      const previous = executableDefinition(runId, previousDefinition)
      if ([...requestedInvalidation].some(id => !previous.nodes.some(node => node.id === id))) {
        throw graphError('invalid-repair-scope', runId)
      }
      if (current.replanCount >= current.definition.policy.maxReplans) throw graphError('replan-limit', runId)
      const next = validateGraph({ ...proposal, id: previous.id, version: previous.version, revision: previous.revision + 1 }, {
        operations: operationMap,
        authorize: event => authorize({ ...event, phase: 'validate' }),
      })
      if (!authorize({ phase: 'replan', graphRunId: runId, previous, next })) throw graphError('unauthorized-replan', runId)
      const previousRecords = new Map(store.getNodes(runId).map(node => [node.nodeId, node]))
      const invalidated = new Set()
      for (const node of next.nodes) {
        const oldNode = previous.nodes.find(candidate => candidate.id === node.id)
        const record = previousRecords.get(node.id)
        if (!record || !oldNode || requestedInvalidation.has(node.id) || !sameNode(oldNode, node) || !TERMINAL_SUCCESS.has(record.status)) invalidated.add(node.id)
      }
      let expanded = true
      while (expanded) {
        expanded = false
        for (const node of next.nodes) {
          if (!invalidated.has(node.id) && node.dependsOn.some(id => invalidated.has(id))) {
            invalidated.add(node.id)
            expanded = true
          }
        }
      }
      const existingInvalidated = [...invalidated].filter(nodeId => previousRecords.has(nodeId))
      const eligibility = replayEligibility(runId, existingInvalidated)
      if (!eligibility.eligible) throw graphError('unsafe-repair-replay', JSON.stringify(eligibility.blocked))
      for (const node of next.nodes) {
        const oldNode = previous.nodes.find(candidate => candidate.id === node.id)
        const record = previousRecords.get(node.id)
        if (!oldNode || !record || sameNode(oldNode, node) || !invalidated.has(node.id) || node.type !== 'tool') continue
        const safety = operationSafety(operationMap.get(node.action))
        const hasSuccess = store.getAttempts(runId).some(attempt => attempt.nodeId === node.id && attempt.status === 'SUCCEEDED' && attempt.operationKey)
        if (hasSuccess && ['reversible', 'side_effecting', 'irreversible', 'unknown'].includes(safety) && operationMap.get(node.action)?.repairSafe !== true) {
          throw graphError('unsafe-successful-side-effect-replay', node.id)
        }
      }
      let event
      store.transaction(() => {
        store.updateRun(runId, {
          definition: persistedDefinition(next),
          revision: next.revision,
          replanCount: current.replanCount + 1,
          updatedAt: now(),
        })
        onAccepted?.(next)
        for (const node of next.nodes) {
          const record = previousRecords.get(node.id)
          if (!record) {
            store.createNode({ graphRunId: runId, nodeId: node.id, nodeRunId: ids(), status: 'PENDING', updatedAt: now() })
          } else if (invalidated.has(node.id)) {
            nodeStatus(runId, node.id, 'PENDING', { result: null, failure: null, approval: null })
          }
        }
        event = createEvent('graph.replanned', {
          graphRunId: runId, data: { revision: next.revision, replanCount: current.replanCount + 1 },
        })
        store.appendEvent(event)
      })
      definitionCache.set(runId, next)
      for (const nodeId of invalidated) resultsFor(runId).delete(nodeId)
      for (const nodeId of previousRecords.keys()) {
        if (!next.nodes.some(node => node.id === nodeId)) resultsFor(runId).delete(nodeId)
      }
      emitEvents([event])
      return drive(runId, { input, signal })
    },

    async pause(runId) {
      opened()
      const controller = controllers.get(runId)
      if (controller) {
        pauseRequests.add(runId)
        publish('graph.pause_requested', { graphRunId: runId, data: {} })
        return active.get(runId)
      }
      const run = store.getRun(runId)
      if (!run) throw graphError('run-not-found', runId)
      commitGraphStatus(runId, 'PAUSED', 'graph.paused', { outcome: 'PAUSED' })
      return inspect(runId)
    },

    async cancel(runId) {
      const controller = controllers.get(runId)
      if (controller) {
        controller.abort()
        publish('graph.cancelled', { graphRunId: runId, data: {} })
        return active.get(runId)
      }
      const run = store.getRun(runId)
      if (!run) throw graphError('run-not-found', runId)
      store.transaction(() => {
        for (const node of store.getNodes(runId)) {
          if (node.status === 'RUNNING') {
            for (const attempt of store.getAttempts(runId)) {
              if (attempt.nodeId === node.nodeId && attempt.nodeRunId === node.nodeRunId && attempt.status === 'RUNNING') {
                store.updateAttempt(attempt.attemptId, {
                  status: 'UNKNOWN', failure: { category: 'cancellation-unconfirmed', retryable: false }, endedAt: now(),
                })
              }
            }
            nodeStatus(runId, node.nodeId, 'UNKNOWN', { failure: { category: 'cancellation-unconfirmed', retryable: false } })
          } else if (['PENDING', 'READY'].includes(node.status)) nodeStatus(runId, node.nodeId, 'CANCELLED')
        }
        graphStatus(runId, store.getNodes(runId).some(node => node.status === 'UNKNOWN') ? 'UNKNOWN' : 'CANCELLED')
      })
      return inspect(runId)
    },

    inspect,
    configureTask,
    canDisclose,
    replayEligibility,
    listRuns(limit) { return store.listRuns(limit) },
    close() {
      if (closePromise) return closePromise
      closing = true
      for (const controller of controllers.values()) controller.abort({ code: 'runtime-close' })
      closePromise = (async () => {
        try {
          const work = [...new Set([...pendingWork, ...active.values()])]
          if (work.length) await Promise.allSettled(work)
          const observed = new Set()
          while (true) {
            const cleanups = [...pendingCleanups].filter(record => !observed.has(record))
            if (!cleanups.length) break
            for (const record of cleanups) {
              observed.add(record)
              const outcome = await within(settled(record.promise), record.graceMs)
              if (outcome === null) {
                cleanupFailed = true
                cleanupError ??= graphError('cleanup-timeout')
              } else if (Object.hasOwn(outcome, 'error')) {
                cleanupFailed = true
                cleanupError ??= outcome.error ?? graphError('cleanup-failed')
              }
            }
          }
        } finally {
          closed = true
          resultCache.clear()
          definitionCache.clear()
          taskConfigurations.clear()
          budgetReservations.clear()
          try {
            store.close()
          } catch (error) {
            cleanupFailed = true
            cleanupError ??= error ?? graphError('cleanup-failed')
          }
        }
        if (cleanupFailed) throw cleanupError
      })()
      return closePromise
    },
  })
}
