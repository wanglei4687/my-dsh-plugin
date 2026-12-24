import { safeCode } from './reliability.js'
import { settleModelAttempt, modelAttemptKey, attemptIdKey } from './model-attempt.js'
// Workflow Trace — v1 capture and v1/v2 validation (docs/trace-contract.md).
//
// The host only exposes SessionEvent types (turn/start, assistant/message,
// tool/call, ...) through `session/event`; there are no top-level turn events.
// Everything here is instance scoped: two observability instances must never
// share span/runtime state.
import { randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'

export const TRACE_SCHEMA_VERSION = 1
export const SPAN_KINDS = ['agent.run', 'subagent.run', 'model.call', 'routing.decision',
  'memory.recall', 'memory.save', 'tool.call', 'review.result', 'integration.check']
export const EVENT_KINDS = ['span.started', 'span.ended', 'routing.decided', 'model.requested',
  'model.completed', 'memory.completed', 'review.recorded', 'trace.coverage']
export const SPAN_STATUSES = ['running', 'completed', 'failed', 'cancelled', 'incomplete']
export const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled', 'incomplete']
export const SOURCES = ['runtime', 'routing', 'memory', 'observability']
export const VERDICTS = ['pass', 'changes_requested', 'not_reviewed', 'unknown']

const TERMINAL = new Set(TERMINAL_STATUSES)
const ENVELOPE_KEYS = new Set(['schemaVersion', 'eventId', 'traceId', 'spanId', 'parentSpanId',
  'sessionId', 'agentId', 'taskId', 'attempt', 'source', 'spanKind', 'kind', 'occurredMs',
  'receivedAtMs', 'sequence', 'attributes'])
const ATTRIBUTE_KEYS = {
  'span.started': ['routine', 'targetPlugin', 'rootKind'],
  'span.ended': ['status', 'durationMs', 'errorCode'],
  'routing.decided': ['decisionId', 'recommendationId', 'requestedModel', 'recommendedModel',
    'appliedModel', 'mode', 'reasonCode'],
  'model.requested': ['invocationId', 'requestedModel', 'providerId'],
  'model.completed': ['invocationId', 'executedModel', 'usage', 'outcome', 'failureCode', 'httpStatus'],
  'memory.completed': ['operation', 'opId', 'callId', 'scope', 'resultCount', 'durationMs',
    'outcome', 'reasonCode', 'mode', 'fallback'],
  'review.recorded': ['reviewOfSpanId', 'targetRevision', 'verdict', 'blockingCount',
    'advisoryCount', 'evidenceRef'],
  'trace.coverage': ['source', 'state', 'reasonCode', 'droppedCount'],
}
const KIND_SPAN = {
  'routing.decided': ['routing.decision'],
  'model.requested': ['model.call'],
  'model.completed': ['model.call'],
  'memory.completed': ['memory.recall', 'memory.save'],
  'review.recorded': ['review.result'],
}
// O3/D: version cross-plugin feedback. v2 is additive over v1 — it introduces
// metadata-only span/event kinds (plan M4 stored→selected→delivered→applied:
// `context.selected` and `delivery.verified`) plus an optional `verified` flag on
// model.completed. The host writer stays on v1; v2 events are producer-driven and
// their usage is recorded only when independently verified.
export const TRACE_SCHEMA_V2 = 2
export const SUPPORTED_SCHEMA_VERSIONS = [TRACE_SCHEMA_VERSION, TRACE_SCHEMA_V2]
export const V2_SPAN_KINDS = [...SPAN_KINDS, 'context.selection', 'delivery.verified']
export const V2_EVENT_KINDS = [...EVENT_KINDS, 'context.selected', 'delivery.verified']
export const V2_ATTRIBUTE_KEYS = {
  ...ATTRIBUTE_KEYS,
  'model.completed': [...ATTRIBUTE_KEYS['model.completed'], 'verified'],
  'context.selected': ['selectionId', 'providerId', 'model', 'tokenCount', 'verified'],
  'delivery.verified': ['deliveryId', 'selectionId', 'verifiedBy', 'verifiedAtMs'],
}
export const V2_KIND_SPAN = {
  ...KIND_SPAN,
  'context.selected': ['context.selection'],
  'delivery.verified': ['delivery.verified'],
}
// See the event allowlist in docs/trace-contract.md.
const DENY = new Set(['prompt', 'arguments', 'content', 'preview', 'message', 'messages', 'text',
  'systemprompt', 'response', 'body', 'headers', 'task', 'summary', 'apikey', 'key', 'secret',
  'token', 'command', 'commandline', 'env', 'environment'])
const USAGE_KEYS = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens',
  'cacheWriteTokens', 'reasoningTokens', 'totalEstimated']

const TRACE_ID = /^[0-9a-f]{32}$/
const SPAN_ID = /^sp_[0-9a-f]{24}$/
const STABLE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const IDENT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:+\/-]{0,159}$/
const TURN_REASONS = {
  completed: 'completed',
  aborted: 'cancelled', interrupted: 'cancelled', forked: 'cancelled',
  error: 'failed', 'max-tokens': 'failed', blocked: 'failed',
}

export function newTraceId() { return randomUUID().replace(/-/g, '') }
export function newSpanId() { return 'sp_' + randomBytes(12).toString('hex') }
export function newEventId() { return randomUUID().replace(/-/g, '') }

function failure(reason) { return { ok: false, reason } }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function text(value, max = 256) {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
}
function stable(value) { return typeof value === 'string' && STABLE.test(value) }
function modelName(value) { return typeof value === 'string' && MODEL.test(value) }
function count(value) { return Number.isSafeInteger(value) && value >= 0 }
function optional(value, check) { return value === undefined || value === null || check(value) }
// Small insertion-ordered bounded set: exact duplicates are recognised while
// the oldest distinct entries are evicted. Callers clear it on runtime cleanup.
function boundedSet(limit) {
  const map = new Map()
  return {
    has(value) { return map.has(value) },
    add(value) {
      if (map.has(value)) map.delete(value)
      map.set(value, true)
      if (map.size > limit) map.delete(map.keys().next().value)
    },
    clear() { map.clear() },
    get size() { return map.size },
  }
}
// O2: shared validated callId — trim to max 128, reject only control chars or
// absurd length, so memory producers (≤180) degrade instead of failing.
function callIdTrim(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return undefined
  if (/[\u0000-\u001f\u007f]/.test(value)) return undefined
  return value.length > 128 ? value.slice(0, 128) : value
}

function hasHome(value, home) {
  if (typeof value === 'string') return value.includes(home)
  if (Array.isArray(value)) return value.some(v => hasHome(v, home))
  if (plain(value)) return Object.values(value).some(v => hasHome(v, home))
  return false
}
function inspect(value, home) {
  if (plain(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (DENY.has(key.toLowerCase())) return 'denylisted-field'
      if (hasHome(item, home)) return 'home-path'
      const nested = inspect(item, home)
      if (nested) return nested
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      if (hasHome(item, home)) return 'home-path'
      const nested = inspect(item, home)
      if (nested) return nested
    }
  }
  return null
}

function validateUsage(usage) {
  if (!plain(usage)) return 'invalid-usage'
  for (const key of Object.keys(usage)) if (!USAGE_KEYS.includes(key)) return 'unknown-usage-field'
  for (const [key, value] of Object.entries(usage)) {
    if (key === 'totalEstimated') { if (typeof value !== 'boolean') return 'invalid-usage' }
    else if (!count(value)) return 'invalid-usage'
  }
  return null
}

function validateAttributes(kind, attributes, home, attributeKeys) {
  if (!plain(attributes)) return 'invalid-attributes'
  const dirty = inspect(attributes, home)
  if (dirty) return dirty
  const allowed = attributeKeys[kind]
  for (const key of Object.keys(attributes)) if (!allowed.includes(key)) return 'unknown-attribute'
  const a = attributes
  switch (kind) {
    case 'span.started':
      if (!optional(a.routine, v => text(v, 128))) return 'invalid-routine'
      if (!optional(a.targetPlugin, v => text(v, 128))) return 'invalid-targetPlugin'
      if (!optional(a.rootKind, v => v === 'turn' || v === 'workflow')) return 'invalid-rootKind'
      return null
    case 'span.ended':
      if (!TERMINAL.has(a.status)) return 'invalid-status'
      if (!optional(a.durationMs, count)) return 'invalid-durationMs'
      if (!optional(a.errorCode, stable)) return 'invalid-errorCode'
      return null
    case 'routing.decided':
      if (!stable(a.decisionId)) return 'invalid-decisionId'
      if (!optional(a.recommendationId, v => text(v, 128))) return 'invalid-recommendationId'
      if (!optional(a.requestedModel, modelName) || !optional(a.recommendedModel, modelName) ||
          !optional(a.appliedModel, modelName)) return 'invalid-model'
      if (!optional(a.mode, stable) || !optional(a.reasonCode, stable)) return 'invalid-code'
      return null
    case 'model.requested':
      if (!text(a.invocationId, 64)) return 'invalid-invocationId'
      if (!modelName(a.requestedModel)) return 'invalid-model'
      if (!optional(a.providerId, stable)) return 'invalid-providerId'
      return null
    case 'model.completed':
      if (!text(a.invocationId, 64)) return 'invalid-invocationId'
      if (!(a.executedModel === null || modelName(a.executedModel))) return 'invalid-executedModel'
      if (!['completed', 'error', 'aborted'].includes(a.outcome)) return 'invalid-outcome'
      if (!optional(a.usage, v => validateUsage(v) === null)) return 'invalid-usage'
      if (!optional(a.failureCode, stable)) return 'invalid-failureCode'
      if (!optional(a.httpStatus, v => Number.isSafeInteger(v) && v >= 100 && v <= 599)) return 'invalid-httpStatus'
      if (!optional(a.verified, v => typeof v === 'boolean')) return 'invalid-verified'
      return null
    case 'memory.completed':
      if (!['recall', 'save'].includes(a.operation)) return 'invalid-operation'
      if (!text(a.opId, 128)) return 'invalid-opId'
      if (!optional(a.callId, v => callIdTrim(v) !== undefined)) return 'invalid-callId'
      if (!optional(a.scope, v => text(v, 128))) return 'invalid-scope'
      if (!optional(a.resultCount, count) || !optional(a.durationMs, count)) return 'invalid-count'
      if (!['ok', 'zero', 'error', 'not-captured'].includes(a.outcome)) return 'invalid-outcome'
      if (!optional(a.reasonCode, stable) || !optional(a.mode, stable)) return 'invalid-code'
      if (!optional(a.fallback, v => typeof v === 'boolean')) return 'invalid-fallback'
      return null
    case 'review.recorded':
      if (!SPAN_ID.test(a.reviewOfSpanId)) return 'invalid-reviewOfSpanId'
      if (!text(a.targetRevision, 128)) return 'invalid-targetRevision'
      if (!VERDICTS.includes(a.verdict)) return 'invalid-verdict'
      if (!optional(a.blockingCount, count) || !optional(a.advisoryCount, count)) return 'invalid-count'
      if (!optional(a.evidenceRef, v => text(v, 512))) return 'invalid-evidenceRef'
      return null
    case 'trace.coverage':
      if (!SOURCES.includes(a.source)) return 'invalid-source'
      if (!['degraded', 'unlinked', 'dropped', 'recovered'].includes(a.state)) return 'invalid-state'
      if (!stable(a.reasonCode)) return 'invalid-reasonCode'
      if (!optional(a.droppedCount, count)) return 'invalid-droppedCount'
      return null
    case 'context.selected':
      if (!text(a.selectionId, 128)) return 'invalid-selectionId'
      if (!optional(a.providerId, stable)) return 'invalid-providerId'
      if (!optional(a.model, modelName)) return 'invalid-model'
      if (!optional(a.tokenCount, count)) return 'invalid-tokenCount'
      if (!optional(a.verified, v => typeof v === 'boolean')) return 'invalid-verified'
      return null
    case 'delivery.verified':
      if (!text(a.deliveryId, 128)) return 'invalid-deliveryId'
      if (!text(a.selectionId, 128)) return 'invalid-selectionId'
      if (!optional(a.verifiedBy, stable)) return 'invalid-verifiedBy'
      if (!optional(a.verifiedAtMs, v => Number.isFinite(v) && v >= 0)) return 'invalid-verifiedAtMs'
      return null
    default:
      return 'invalid-kind'
  }
}

export function validateTraceEvent(input, { maxEventBytes = 16384 } = {}) {
  try {
    if (!plain(input)) return failure('not-object')
    if (Buffer.byteLength(JSON.stringify(input), 'utf8') > maxEventBytes) return failure('too-large')
    for (const key of Object.keys(input)) if (!ENVELOPE_KEYS.has(key)) return failure('unknown-field')
    if (!SUPPORTED_SCHEMA_VERSIONS.includes(input.schemaVersion)) return failure('schema-version')
    const spanKinds = input.schemaVersion === TRACE_SCHEMA_V2 ? V2_SPAN_KINDS : SPAN_KINDS
    const eventKinds = input.schemaVersion === TRACE_SCHEMA_V2 ? V2_EVENT_KINDS : EVENT_KINDS
    const attributeKeys = input.schemaVersion === TRACE_SCHEMA_V2 ? V2_ATTRIBUTE_KEYS : ATTRIBUTE_KEYS
    const kindSpan = input.schemaVersion === TRACE_SCHEMA_V2 ? V2_KIND_SPAN : KIND_SPAN
    if (!TRACE_ID.test(input.eventId)) return failure('invalid-eventId')
    if (!TRACE_ID.test(input.traceId)) return failure('invalid-traceId')
    if (!SPAN_ID.test(input.spanId)) return failure('invalid-spanId')
    if (input.parentSpanId != null && !SPAN_ID.test(input.parentSpanId)) return failure('invalid-parentSpanId')
    if (!IDENT.test(input.sessionId)) return failure('invalid-sessionId')
    if (!optional(input.agentId, v => IDENT.test(v))) return failure('invalid-agentId')
    if (!optional(input.taskId, v => IDENT.test(v))) return failure('invalid-taskId')
    if (!optional(input.attempt, v => Number.isSafeInteger(v) && v >= 1 && v <= 1000000)) return failure('invalid-attempt')
    if (!SOURCES.includes(input.source)) return failure('invalid-source')
    if (!spanKinds.includes(input.spanKind)) return failure('invalid-spanKind')
    if (!eventKinds.includes(input.kind)) return failure('invalid-kind')
    if (!Number.isFinite(input.occurredMs) || input.occurredMs < 0) return failure('invalid-occurredMs')
    // Cursors are (ms, id) pairs and cursorOf requires a safe integer, so a
    // producer float must be rounded here, never stored as-is.
    const occurredMs = Math.round(input.occurredMs)
    if (!Number.isSafeInteger(occurredMs)) return failure('invalid-occurredMs')
    if (!optional(input.receivedAtMs, v => Number.isFinite(v) && v >= 0)) return failure('invalid-receivedAtMs')
    const receivedAtMs = input.receivedAtMs == null ? undefined : Math.round(input.receivedAtMs)
    if (receivedAtMs != null && !Number.isSafeInteger(receivedAtMs)) return failure('invalid-receivedAtMs')
    if (!optional(input.sequence, v => Number.isSafeInteger(v) && v >= 0)) return failure('invalid-sequence')
    const expected = kindSpan[input.kind]
    if (expected && !expected.includes(input.spanKind)) return failure('span-kind-mismatch')
    const home = homedir()
    const attributes = input.attributes ?? {}
    const bad = validateAttributes(input.kind, attributes, home, attributeKeys)
    if (bad) return failure(bad)
    const value = { ...input, occurredMs, attributes: { ...attributes } }
    if (input.kind === 'memory.completed' && typeof value.attributes.callId === 'string') {
      value.attributes.callId = callIdTrim(value.attributes.callId)
    }
    if (value.parentSpanId == null || value.parentSpanId === '') delete value.parentSpanId
    if (receivedAtMs != null) value.receivedAtMs = receivedAtMs
    if (value.receivedAtMs == null) value.receivedAtMs = Date.now()
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > maxEventBytes) return failure('too-large')
    return { ok: true, value }
  } catch {
    return failure('invalid')
  }
}

function safeName(value, max = 128) {
  if (typeof value !== 'string') return undefined
  const value2 = value.trim()
  return value2.length > 0 && value2.length <= max && /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$/.test(value2)
    ? value2 : undefined
}
function pair(value) {
  if (!plain(value)) return undefined
  const provider = value.provider, model = value.model
  if (typeof provider !== 'string' || typeof model !== 'string' || !provider || !model) return undefined
  return { provider, model: provider + '/' + model }
}
function reasonKind(reason) {
  if (typeof reason === 'string') return reason
  if (plain(reason) && typeof reason.kind === 'string') return reason.kind
  return 'unknown'
}
function usageOf(usage) {
  if (!plain(usage)) return undefined
  const out = {}
  for (const key of USAGE_KEYS) {
    if (key === 'totalEstimated') { if (typeof usage[key] === 'boolean') out[key] = usage[key] }
    else if (Number.isSafeInteger(usage[key]) && usage[key] >= 0) out[key] = usage[key]
  }
  return Object.keys(out).length ? out : undefined
}

/**
 * Create the instance-scoped projector for the host trace pipeline.
 * `emit` is the bounded writer trace queue; it returns false when the queue is full.
 */
export function createTraceCapture(emit, counters = {}, config = {}) {
  const maxEventBytes = config.maxEventBytes ?? 16384
  const bufferLimit = 64
  const bufferTtl = 30000
  const runtimes = new Map()
  const bySession = new WeakMap()
  const unresolved = new Set()
  const buffered = []
  const producerPending = []
  const routines = new Map()
  // O1/O2: bounded correlation indexes for late producer events and cleanup.
  const recentTools = new Map()    // callId -> { sid, spanId, traceId, startedAt, endedAt }
  const recentRuns = new Map()     // sid -> [ { traceId, runSpanId, startedAt, endedAt } ]
  const producerSpans = new Map()  // 'spanKind:callId|opId' -> { spanId, at }
  let bad = 0
  const unknownVersionSeen = new Set()  // A3: bounded dedup for unknown-schema coverage
  // Bounded model settlement identity and live attempt evidence. The capture
  // instance belongs to one writer profile. Durable settlement dedup is keyed
  // by (writer owner implicit) current session ID + header.version + seq.
  const settledModels = new Map()
  const settledModelLimit = 4096
  const liveModels = new Map()
  const liveModelLimit = 256
  const liveModelTtl = bufferTtl
  const agentTokens = new WeakMap()
  let nextAgentToken = 0
  function agentToken(agent) {
    let token = agentTokens.get(agent)
    if (token === undefined) { token = ++nextAgentToken; agentTokens.set(agent, token) }
    return token
  }
  function rememberSettledModel(key) {
    if (!key || settledModels.has(key)) return
    settledModels.set(key, true)
    if (settledModels.size > settledModelLimit) settledModels.delete(settledModels.keys().next().value)
  }
  function clearLiveModels(now = Date.now()) {
    for (const [key, item] of liveModels)
      if (!Number.isFinite(item.startedAt) || now - item.startedAt > liveModelTtl) liveModels.delete(key)
    while (liveModels.size > liveModelLimit) liveModels.delete(liveModels.keys().next().value)
  }
  function liveModelKey(sid, version, token, attempt) {
    // RC3 revision is monotonic per FRAME, not per attempt. The stable lookup
    // key is agent + session/version + attemptId; the started record retains
    // version/turn/step for later durable matching.
    return JSON.stringify([sid, version ?? null, token, attempt])
  }
  function takeLiveModel(sid, version, turn, step, at) {
    if (!Number.isFinite(at)) return { startedAt: undefined, ambiguous: false }
    const matches = []
    for (const [key, item] of liveModels) {
      if (item.sid !== sid || item.version !== (version ?? null) || item.turn !== turn || item.step !== step) continue
      if (item.startedAt > at || at - item.startedAt > liveModelTtl) continue
      matches.push(key)
    }
    if (matches.length === 1) {
      const key = matches[0], item = liveModels.get(key)
      liveModels.delete(key)
      return { startedAt: item.startedAt, ambiguous: false }
    }
    // More than one candidate is explicit ambiguity: no timing is guessed and
    // no unrelated live attempt is consumed. Zero candidates is missing
    // timing evidence, not permission to merge by turn/step.
    return { startedAt: undefined, ambiguous: matches.length > 1 }
  }

  function rememberTool(runtime, tool, endedAt) {
    if (!tool.spanId || !runtime.traceId || !tool.callId) return
    recentTools.set(tool.callId, { sid: runtime.sid, spanId: tool.spanId, traceId: runtime.traceId,
      startedAt: tool.startedAt, endedAt })
    if (recentTools.size > bufferLimit) recentTools.delete(recentTools.keys().next().value)
  }
  function rememberRun(runtime, at) {
    if (!runtime.traceId || !runtime.runSpanId) return
    const list = recentRuns.get(runtime.sid) ?? []
    list.push({ traceId: runtime.traceId, runSpanId: runtime.runSpanId,
      startedAt: runtime.runStartedAt, endedAt: at })
    // O1/B: keep the correlation window bounded by time (sweep prunes by bufferTtl)
    // and by count, not a tiny per-session cap that drops early rapid turns.
    while (list.length > bufferLimit) list.shift()
    recentRuns.set(runtime.sid, list)
  }
  function producerSpanId(copy) {
    // O1: same-callId dedup before allocating a span ID — only for producers
    // that carry a callId. Distinct operations without a callId get fresh spans.
    const callId = copy.attributes?.callId
    if (typeof callId === 'string' && callId) {
      const key = copy.spanKind + ':' + callId
      const existing = producerSpans.get(key)
      if (existing && Date.now() - existing.at <= bufferTtl) return existing.spanId
      const id = newSpanId()
      if (producerSpans.size >= bufferLimit) producerSpans.delete(producerSpans.keys().next().value)
      producerSpans.set(key, { spanId: id, at: Date.now() })
      return id
    }
    return newSpanId()
  }

  function invalid() {
    bad++
    if (typeof counters === 'object' && counters) counters.traceInvalid = bad
  }
  function publish(event) {
    let result
    try { result = validateTraceEvent(event, { maxEventBytes }) }
    catch { result = { ok: false } }
    if (!result.ok) { invalid(); return false }
    try { return emit(result.value) !== false } catch { invalid(); return false }
  }
  function envelope(runtime, { spanId, spanKind, kind, at, parentSpanId, attempt, source = 'runtime', attributes = {}, sequence }) {
    const event = {
      schemaVersion: TRACE_SCHEMA_VERSION,
      eventId: newEventId(),
      traceId: runtime.traceId,
      spanId,
      sessionId: runtime.sid,
      source,
      spanKind,
      kind,
      occurredMs: Math.max(0, Math.round(at)),
      receivedAtMs: Date.now(),
      attributes,
    }
    if (parentSpanId) event.parentSpanId = parentSpanId
    if (runtime.agentId) event.agentId = runtime.agentId
    if (attempt != null) event.attempt = attempt
    if (sequence != null) event.sequence = sequence
    return event
  }
  function coverage(runtime, state, reasonCode, at, droppedCount = 1) {
    if (!runtime.traceId || !runtime.runSpanId) return
    publish(envelope(runtime, {
      spanId: runtime.runSpanId, spanKind: runtime.parentSid ? 'subagent.run' : 'agent.run',
      kind: 'trace.coverage', at,
      parentSpanId: runtime.runParentSpan, source: 'observability',
      attributes: { source: 'observability', state, reasonCode, droppedCount },
    }))
  }
  function emitUnknownVersionCoverage(event) {
    // A3 / plan:171: an unrecognized schema version is rejected at entry and recorded
    // as bounded metadata-only coverage even when no runtime is active. The event
    // body is never stored. Dedup by session keeps a flood bounded.
    const sid = typeof event.sessionId === 'string' && IDENT.test(event.sessionId) ? event.sessionId : 'unknown'
    if (unknownVersionSeen.has(sid)) return
    if (unknownVersionSeen.size >= bufferLimit) unknownVersionSeen.delete(unknownVersionSeen.keys().next().value)
    unknownVersionSeen.add(sid)
    const traceId = TRACE_ID.test(event.traceId) ? event.traceId : newTraceId()
    const spanId = SPAN_ID.test(event.spanId) ? event.spanId : newSpanId()
    publish({
      schemaVersion: TRACE_SCHEMA_VERSION, eventId: newEventId(), traceId, spanId,
      sessionId: sid, source: 'observability', spanKind: 'agent.run', kind: 'trace.coverage',
      occurredMs: Date.now(), receivedAtMs: Date.now(),
      attributes: { source: 'observability', state: 'dropped', reasonCode: 'unknown-schema', droppedCount: 1 },
    })
  }

  function sessionIdOf(session) { const id = session?.header?.id ?? session?.id; return id == null ? null : String(id) }
  function runtimeFor(session) {
    let runtime = bySession.get(session)
    if (runtime) return runtime
    const sid = sessionIdOf(session)
    if (!sid || !IDENT.test(sid)) return null
    const parent = session.header?.parentSession
    runtime = {
      sid, session,
      parentSid: typeof parent === 'string' && IDENT.test(parent) ? parent : null,
      agentId: typeof session.header?.agentId === 'string' && IDENT.test(session.header.agentId) ? session.header.agentId : undefined,
      routine: routines.get(sid),
      traceId: null, runSpanId: null, lastRunSpanId: null, runParentSpan: undefined,
      runStartedAt: null, turn: null, step: null, requested: null,
      tools: new Map(), attempts: new Map(), turns: new Map(),
      ended: null, bufferCount: 0, bufferedAt: 0, seenByVersion: new Map(), endedAt: null,
      formatVersion: Number.isSafeInteger(session.header?.version) ? session.header.version : null,
    }
    bySession.set(session, runtime)
    runtimes.set(sid, runtime)
    return runtime
  }

  function rememberTurn(runtime, at) {
    if (runtime.turn == null || !runtime.traceId || !runtime.runSpanId) return
    runtime.turns.set(String(runtime.turn), { traceId: runtime.traceId, runSpanId: runtime.runSpanId,
      startedAt: runtime.runStartedAt, endedAt: null, requested: runtime.requested })
    while (runtime.turns.size > 16) runtime.turns.delete(runtime.turns.keys().next().value)
  }
  function startRun(runtime, at) {
    runtime.runSpanId = newSpanId()
    runtime.runStartedAt = at
    runtime.ended = null
    const spanKind = runtime.parentSid ? 'subagent.run' : 'agent.run'
    const attributes = runtime.routine ? { routine: runtime.routine } : {}
    publish(envelope(runtime, {
      spanId: runtime.runSpanId, spanKind, kind: 'span.started', at,
      parentSpanId: runtime.runParentSpan, attributes,
    }))
    // Kept bounded for late owned settlements that arrive after a later turn
    // started; they still belong to their own turn's trace, not the new one.
    rememberTurn(runtime, at)
  }
  function enqueue(runtime, at, action) {
    if (!unresolved.has(runtime)) { action(); return }
    buffered.push({ runtime, at, action })
    runtime.bufferCount++
    if (runtime.bufferCount > bufferLimit) orphan(runtime, at)
  }
  function replay(runtime) {
    const mine = buffered.filter(item => item.runtime === runtime)
    for (const item of mine) {
      const index = buffered.indexOf(item)
      if (index >= 0) buffered.splice(index, 1)
    }
    runtime.bufferCount = 0
    for (const item of mine) {
      try { item.action() } catch { invalid() }
    }
  }
  function flushProducer(runtime) {
    for (let i = producerPending.length - 1; i >= 0; i--) {
      const pending = producerPending[i]
      if (pending.event.sessionId !== runtime.sid || !runtime.traceId) continue
      producerPending.splice(i, 1)
      emitProducer(pending.event, runtime)
    }
  }
  function attach(runtime, traceId, parentSpanId, at) {
    unresolved.delete(runtime)
    runtime.traceId = traceId
    runtime.runParentSpan = parentSpanId
    startRun(runtime, runtime.runStartedAt ?? at)
    replay(runtime)
    flushProducer(runtime)
  }
  function orphan(runtime, at) {
    if (!unresolved.delete(runtime)) return
    runtime.traceId = newTraceId()
    runtime.runParentSpan = undefined
    startRun(runtime, runtime.runStartedAt ?? at)
    coverage(runtime, 'unlinked', 'parent-unresolved', at, 1)
    replay(runtime)
    flushProducer(runtime)
  }
  function sweep(now = Date.now()) {
    for (const runtime of [...unresolved]) {
      if (now - (runtime.bufferedAt || now) > bufferTtl) orphan(runtime, now)
    }
    for (let i = producerPending.length - 1; i >= 0; i--) {
      const pending = producerPending[i]
      if (now - pending.at > bufferTtl) {
        producerPending.splice(i, 1)
        orphanProducer(pending.event)
      }
    }
    // O1: bounded cleanup — release recent correlation refs and idle runtimes.
    for (const [callId, ref] of recentTools) {
      if (now - ref.endedAt > bufferTtl) recentTools.delete(callId)
    }
    for (const [sid, list] of recentRuns) {
      const kept = list.filter(r => now - r.endedAt <= bufferTtl)
      if (kept.length) recentRuns.set(sid, kept)
      else recentRuns.delete(sid)
    }
    for (const [key, ref] of producerSpans) {
      if (now - ref.at > bufferTtl) producerSpans.delete(key)
    }
    clearLiveModels(now)
    for (const [sid, runtime] of runtimes) {
      if (runtime.endedAt != null && !unresolved.has(runtime) && now - runtime.endedAt > bufferTtl) {
        runtimes.delete(sid)
        bySession.delete(runtime.session)
      }
    }
  }

  function closeCalls(runtime, status, at) {
    // Only durable model settlements own model span closure. Turn/step closure
    // still ends open tool spans with the existing status semantics.
    for (const tool of [...runtime.tools.values()]) {
      publish(envelope(runtime, {
        spanId: tool.spanId, spanKind: 'tool.call', kind: 'span.ended', at,
        parentSpanId: runtime.runSpanId,
        attributes: { status, ...(at >= tool.startedAt ? { durationMs: at - tool.startedAt } : {}) },
      }))
      rememberTool(runtime, tool, at)
    }
    runtime.tools.clear()
  }
  function closeRun(runtime, status, at, reasonCode) {
    if (!runtime.runSpanId) return
    if (runtime.ended && runtime.ended !== 'incomplete') return
    closeCalls(runtime, status === 'completed' ? 'cancelled' : status, at)
    const durationMs = runtime.runStartedAt != null && at >= runtime.runStartedAt ? at - runtime.runStartedAt : undefined
    publish(envelope(runtime, {
      spanId: runtime.runSpanId,
      spanKind: runtime.parentSid ? 'subagent.run' : 'agent.run',
      kind: 'span.ended', at, parentSpanId: runtime.runParentSpan,
      attributes: { status, ...(durationMs != null ? { durationMs } : {}), ...(reasonCode ? { errorCode: reasonCode } : {}) },
    }))
    runtime.ended = status
    runtime.endedAt = at
    rememberRun(runtime, at)
    const currentTurn = runtime.turns.get(String(runtime.turn))
    if (currentTurn) currentTurn.endedAt = at
    runtime.lastRunSpanId = runtime.runSpanId
    runtime.runSpanId = null
  }

  function onTurnStart(runtime, turn, at) {
    if (runtime.turn != null && turn < runtime.turn) return
    runtime.turn = turn
    runtime.step = null
    runtime.requested = null
    runtime.tools.clear()
    runtime.ended = null
    runtime.runStartedAt = at
    runtime.runParentSpan = undefined
    runtime.runSpanId = null
    runtime.traceId = null
    runtime.bufferedAt = Date.now()
    if (!runtime.parentSid) {
      runtime.traceId = newTraceId()
      startRun(runtime, at)
      flushProducer(runtime)
      return
    }
    const parent = runtimes.get(runtime.parentSid)
    const parentSpan = parent?.runSpanId ?? parent?.lastRunSpanId
    if (parent?.traceId && parentSpan) attach(runtime, parent.traceId, parentSpan, at)
    else { unresolved.add(runtime); runtime.bufferedAt = Date.now() }
  }
  function onTurnEnd(runtime, turn, reason, at) {
    if (runtime.turn == null || turn !== runtime.turn) return
    const kind = reasonKind(reason)
    const status = TURN_REASONS[kind] ?? 'incomplete'
    const action = () => {
      if (status === 'incomplete') coverage(runtime, 'degraded', 'turn-reason-unknown', at, 1)
      closeRun(runtime, status, at, status === 'incomplete' ? 'turn-reason-unknown' : undefined)
    }
    if (runtime.traceId) action()
    else enqueue(runtime, at, action)
  }

  function sessionVersion(session, runtime) {
    const version = session?.header?.version
    return Number.isSafeInteger(version) ? version : runtime?.formatVersion ?? null
  }
  function targetFor(runtime, turn) {
    if (runtime.traceId && runtime.turn === turn)
      return { traceId: runtime.traceId, runSpanId: runtime.runSpanId, requested: runtime.requested }
    const past = runtime.turns.get(String(turn))
    return past?.traceId ? past : null
  }
  function publishModelSettlement(runtime, session, type, d, e, at, version, live, settlement) {
    const { classification } = settlement
    const turn = d.turn, step = d.step
    const target = targetFor(runtime, turn)
    if (!target) {
      coverage(runtime, 'degraded', 'model-unlinked-turn', at, 1)
      return
    }
    const ctx = target.traceId === runtime.traceId && target.runSpanId === runtime.runSpanId
      ? runtime : { ...runtime, traceId: target.traceId, runSpanId: target.runSpanId }
    const startedAt = live.startedAt ?? at
    const attemptKey = (version ?? '') + ':' + turn + ':' + step
    const attempt = (runtime.attempts.get(attemptKey) ?? 0) + 1
    runtime.attempts.set(attemptKey, attempt)
    while (runtime.attempts.size > 1024) runtime.attempts.delete(runtime.attempts.keys().next().value)
    const spanId = newSpanId()
    const invocationId = String(e.seq)
    publish(envelope(ctx, {
      spanId, spanKind: 'model.call', kind: 'span.started', at: startedAt,
      parentSpanId: target.runSpanId, attempt, attributes: {},
    }))
    const source = type === 'assistant/message' ? pair(d.message?.source) : undefined
    const executedModel = source?.model ?? null
    const usage = usageOf(settlement.usage)
    const requested = target.requested
    if (requested) {
      publish(envelope(ctx, {
        spanId, spanKind: 'model.call', kind: 'model.requested', at,
        parentSpanId: target.runSpanId, attempt,
        attributes: {
          invocationId,
          requestedModel: requested.model,
          ...(requested.provider && STABLE.test(requested.provider)
            ? { providerId: requested.provider } : {}),
        },
      }))
    }
    if (classification.confirmed) {
      publish(envelope(ctx, {
        spanId, spanKind: 'model.call', kind: 'model.completed', at,
        parentSpanId: target.runSpanId, attempt,
        attributes: {
          invocationId, executedModel, outcome: classification.outcome,
          ...(usage ? { usage } : {}),
          ...(classification.failure?.code ? { failureCode: classification.failure.code } : {}),
          ...(classification.failure?.httpStatus ? { httpStatus: classification.failure.httpStatus } : {}),
        },
      }))
    }
    if (live.ambiguous) coverage(ctx, 'degraded', 'model-live-ambiguous', at, 1)
    publish(envelope(ctx, {
      spanId, spanKind: 'model.call', kind: 'span.ended', at,
      parentSpanId: target.runSpanId, attempt,
      attributes: {
        status: classification.traceStatus,
        ...(at >= startedAt ? { durationMs: at - startedAt } : {}),
        ...(classification.traceStatus === 'failed' && classification.failure?.code
          ? { errorCode: classification.failure.code } : {}),
      },
    }))
  }
  function onModel(runtime, session, type, d, e, at) {
    const turn = d?.turn, step = d?.step
    if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) return
    const version = sessionVersion(session, runtime)
    const sid = sessionIdOf(session)
    const identity = modelAttemptKey('trace', sid, version, e.seq)
    if (!identity) {
      if (runtime.traceId) coverage(runtime, 'degraded', 'model-identity-missing', at, 1)
      return
    }
    if (settledModels.has(identity)) return
    rememberSettledModel(identity)
    const settlement = settleModelAttempt(type, d)
    if (!settlement) return
    const live = takeLiveModel(sid, version, turn, step, at)
    const action = () => publishModelSettlement(runtime, session, type, d, e, at, version, live, settlement)
    if (runtime.traceId) action()
    else enqueue(runtime, at, action)
  }
  function onToolCall(runtime, d, at) {
    const callId = typeof d.callId === 'string' ? d.callId : null
    if (!callId || !text(callId, 128)) return
    if (runtime.turn != null && d.turn != null && d.turn !== runtime.turn) return
    if (runtime.tools.has(callId)) return
    const action = () => {
      const routine = safeName(d.name)
      const tool = { spanId: newSpanId(), callId, startedAt: at, turn: d.turn, step: d.step }
      runtime.tools.set(callId, tool)
      publish(envelope(runtime, {
        spanId: tool.spanId, spanKind: 'tool.call', kind: 'span.started', at,
        parentSpanId: runtime.runSpanId, attributes: routine ? { routine } : {},
      }))
    }
    if (runtime.traceId) action()
    else enqueue(runtime, at, action)
  }
  function onToolResult(runtime, d, at) {
    const callId = typeof d.callId === 'string' ? d.callId
      : typeof d.message?.toolCallId === 'string' ? d.message.toolCallId : null
    if (!callId) return
    if (runtime.turn != null && d.turn != null && d.turn !== runtime.turn) return
    const action = () => {
      let tool = runtime.tools.get(callId)
      if (!tool) {
        // O1: a tool result without a start preserves the call ID for later
        // correlation (dedup against a recently finished span) or opens the
        // span and records an orphan diagnostic.
        const recent = recentTools.get(callId)
        if (recent && recent.sid === runtime.sid) {
          tool = { spanId: recent.spanId, callId, startedAt: recent.startedAt }
        } else {
          tool = { spanId: newSpanId(), callId, startedAt: at }
          publish(envelope(runtime, {
            spanId: tool.spanId, spanKind: 'tool.call', kind: 'span.started', at,
            parentSpanId: runtime.runSpanId, attributes: {},
          }))
          coverage(runtime, 'unlinked', 'tool-no-start', at, 1)
        }
      }
      const status = d.message?.isError || d.error ? 'failed' : 'completed'
      publish(envelope(runtime, {
        spanId: tool.spanId, spanKind: 'tool.call', kind: 'span.ended', at,
        parentSpanId: runtime.runSpanId,
        attributes: { status, durationMs: Math.max(0, at - tool.startedAt),
          ...(status === 'failed' && d.error?.code ? { errorCode:safeCode(d.error.code) } : {}) },
      }))
      runtime.tools.delete(callId)
      rememberTool(runtime, tool, at)
    }
    if (runtime.traceId) action()
    else enqueue(runtime, at, action)
  }

  function sessionEvent(session, event) {
    if (!event || typeof event.type !== 'string') return
    sweep()
    // O1/B3: inherited (non-owned) host events never open spans. A session without
    // isOwnSeq is treated conservatively as non-owned (isolated) whenever the event
    // carries a sequence, so a replayed/inherited event can never fabricate spans.
    const seqOwned = !Number.isSafeInteger(event.seq) ||
      (typeof session.isOwnSeq === 'function' ? session.isOwnSeq(event.seq) : false)
    if (!seqOwned) return
    const runtime = runtimeFor(session)
    if (!runtime) return
    const at = Number.isFinite(event.time) ? event.time : Date.now()
    // Exact duplicate delivery is idempotent by owned sequence within the
    // current session version. Distinct late/out-of-order sequences must not
    // be dropped by a monotonic high-water filter.
    if (Number.isSafeInteger(event.seq)) {
      const versionKey = String(sessionVersion(session, runtime) ?? '')
      let seen = runtime.seenByVersion.get(versionKey)
      if (!seen) {
        seen = boundedSet(4096)
        runtime.seenByVersion.set(versionKey, seen)
        while (runtime.seenByVersion.size > 8) runtime.seenByVersion.delete(runtime.seenByVersion.keys().next().value)
      }
      if (seen.has(event.seq)) return
      seen.add(event.seq)
    }
    const d = plain(event.data) ? event.data : {}
    switch (event.type) {
      case 'turn/start': {
        if (Number.isSafeInteger(d.turn)) onTurnStart(runtime, d.turn, at)
        return
      }
      case 'turn/end': {
        if (Number.isSafeInteger(d.turn)) onTurnEnd(runtime, d.turn, d.reason, at)
        return
      }
      case 'step/start': {
        if (Number.isSafeInteger(d.step)) runtime.step = d.step
        return
      }
      case 'step/end': {
        // Step closure must not manufacture or close model spans; model spans
        // are owned by their durable settlements (and tools by tool evidence).
        return
      }
      case 'request/context': {
        const requested = pair(d)
        if (requested) {
          runtime.requested = requested
          const turnRecord = runtime.turns.get(String(runtime.turn))
          if (turnRecord) turnRecord.requested = requested
        }
        return
      }
      case 'request/header': {
        const requested = pair(d.header?.config)
        if (requested) {
          runtime.requested = requested
          const turnRecord = runtime.turns.get(String(runtime.turn))
          if (turnRecord) turnRecord.requested = requested
        }
        return
      }
      case 'assistant/attempt':
      case 'assistant/message': onModel(runtime, session, event.type, d, event, at); return
      case 'tool/call': onToolCall(runtime, d, at); return
      case 'tool/result': onToolResult(runtime, d, at); return
      default: return
    }
  }

  function stream(payload, legacyFrame) {
    let agent, frame
    if (legacyFrame !== undefined) { agent = { session: payload }; frame = legacyFrame }
    else if (plain(payload)) { agent = payload.agent; frame = payload.frame }
    if (!plain(agent) || !plain(frame) || typeof frame.type !== 'string') return
    sweep()
    const session = agent.session
    if (!session || typeof session !== 'object') return
    const sid = sessionIdOf(session)
    if (!sid || !IDENT.test(sid)) return
    const version = Number.isSafeInteger(session.header?.version) ? session.header.version : null
    const attempt = attemptIdKey(frame.attemptId)
    // A supported attemptId identifies live evidence only. Unsupported frames
    // and unsupported IDs are ignored safely; a start never opens a span.
    if (attempt === undefined) return
    if (frame.type === 'chunk') return
    const token = agentToken(agent)
    const key = liveModelKey(sid, version, token, attempt)
    if (frame.type === 'start') {
      if (!Number.isSafeInteger(frame.turn) || !Number.isSafeInteger(frame.step)) return
      if (liveModels.has(key)) return
      while (liveModels.size >= liveModelLimit) liveModels.delete(liveModels.keys().next().value)
      liveModels.set(key, { sid, version, agentToken: token, attemptId: attempt,
        turn: frame.turn, step: frame.step, startedAt: Date.now() })
    } else if (frame.type === 'end') {
      // Keys include the agent identity, attemptId, session and version, so a
      // late/duplicate end cannot clear a newer attempt.
      if (liveModels.has(key)) liveModels.delete(key)
    }
  }

  function subagentStart(info) {
    const sid = info?.id == null ? null : String(info.id)
    if (!sid || !IDENT.test(sid)) return
    const routine = safeName(info?.provider)
    if (routine) {
      routines.set(sid, routine)
      const runtime = runtimes.get(sid)
      if (runtime && !runtime.routine) runtime.routine = routine
    }
  }
  function subagentEnd(info) {
    const sid = info?.id == null ? null : String(info.id)
    const runtime = sid ? runtimes.get(sid) : null
    if (!runtime || !runtime.runSpanId) return
    const at = Date.now()
    const reason = info?.stopReason ?? info?.reason
    const status = reason === 'completed' ? 'completed'
      : reason === 'error' || reason === 'max-tokens' || reason === 'refusal' ? 'failed'
        : 'cancelled'
    const action = () => closeRun(runtime, status, at, 'subagent-end')
    if (runtime.traceId) action()
    else enqueue(runtime, at, action)
  }

  function resolveProducer(event, runtime) {
    const copy = { ...event }
    if (!copy.spanId) copy.spanId = producerSpanId(copy)
    if (!copy.parentSpanId) {
      const callId = copy.attributes?.callId
      const tool = callId && runtime.tools.get(String(callId))
      copy.parentSpanId = tool?.spanId ?? runtime.runSpanId ?? undefined
    }
    return copy
  }
  function emitProducer(event, runtime) {
    const copy = resolveProducer(event, runtime)
    copy.traceId = runtime.traceId
    const result = validateTraceEvent(copy, { maxEventBytes })
    if (!result.ok) { invalid(); return false }
    return emit(result.value) !== false
  }
  function orphanProducer(event) {
    const traceId = newTraceId(), spanId = event.spanId || newSpanId()
    const copy = { ...event, traceId, spanId }
    if (!copy.parentSpanId) delete copy.parentSpanId
    const result = validateTraceEvent(copy, { maxEventBytes })
    if (!result.ok) { invalid(); return }
    emit(result.value)
    publish({
      schemaVersion: TRACE_SCHEMA_VERSION, eventId: newEventId(), traceId, spanId,
      sessionId: copy.sessionId, source: 'observability', spanKind: copy.spanKind,
      kind: 'trace.coverage', occurredMs: copy.occurredMs, receivedAtMs: Date.now(),
      attributes: { source: 'observability', state: 'unlinked', reasonCode: 'producer-unresolved', droppedCount: 1 },
    })
  }
  function resolveTarget(copy, runtime, sid, callId) {
    // O1: prefer a unique call match — active tool, then recently finished tool.
    if (callId) {
      const active = runtime?.tools.get(callId)
      if (active && runtime?.traceId) {
        return { traceId: runtime.traceId, spanId: producerSpanId(copy), parentSpanId: active.spanId }
      }
      const recent = recentTools.get(callId)
      if (recent && recent.sid === sid && Date.now() - recent.endedAt <= bufferTtl) {
        return { traceId: recent.traceId, spanId: producerSpanId(copy), parentSpanId: recent.spanId }
      }
    }
    // O1: unambiguous recent turn window when identifiers are missing, only when
    // that turn is neither closed-beyond-window nor the currently active one.
    const at = Number.isFinite(copy.occurredMs) ? Math.round(copy.occurredMs) : null
    if (at != null && sid) {
      const recent = (recentRuns.get(sid) ?? []).find(r =>
        at >= r.startedAt && at <= r.endedAt && Date.now() - r.endedAt <= bufferTtl)
      if (recent && recent.traceId !== runtime?.traceId) {
        return { traceId: recent.traceId, spanId: producerSpanId(copy), parentSpanId: recent.runSpanId }
      }
    }
    return null
  }
  function ingest(event) {
    sweep()
    if (!plain(event)) return { accepted: false, reason: 'invalid' }
    const copy = { ...event }
    if (copy.schemaVersion == null) copy.schemaVersion = TRACE_SCHEMA_VERSION
    if (!copy.eventId) copy.eventId = newEventId()
    if (!copy.occurredMs && Number.isFinite(copy.time)) { copy.occurredMs = copy.time; delete copy.time }
    if (!copy.attributes) copy.attributes = {}
    if (copy.parentSpanId === '') delete copy.parentSpanId
    const sid = typeof copy.sessionId === 'string' ? copy.sessionId : null
    const runtime = sid ? runtimes.get(sid) : null
    // B1: normalize callId before any dedup/resolve so a 180-char producer ID is
    // trimmed to 128 consistently wherever it is used as a correlation key.
    if (typeof copy.attributes?.callId === 'string') {
      const trimmed = callIdTrim(copy.attributes.callId)
      if (trimmed === undefined) delete copy.attributes.callId
      else copy.attributes.callId = trimmed
    }
    const rejectInvalid = (reason) => {
      invalid()
      // A3: unknown versions always get bounded metadata-only coverage (even with
      // no runtime); every other failure only annotates the active trace if any.
      if (reason === 'schema-version') emitUnknownVersionCoverage(copy)
      else if (runtime?.traceId) coverage(runtime, 'dropped', reason, Date.now(), 1)
      return { accepted: false, reason }
    }
    // A2/P1: a non-empty traceId claimed for a session must belong to that
    // session (current turn or a recent turn window). This holds even when there
    // is no active runtime — recentRuns is the persisted-binding approximation,
    // so a fresh session-B can never inject into session-A's existing trace.
    if (copy.traceId && sid) {
      const owned = runtime?.traceId === copy.traceId ||
        (recentRuns.get(sid) ?? []).some(r => r.traceId === copy.traceId)
      if (!owned) return rejectInvalid('trace-session-mismatch')
    }
    if (!copy.traceId) {
      const callId = typeof copy.attributes?.callId === 'string' ? copy.attributes.callId : null
      const target = resolveTarget(copy, runtime, sid, callId)
      if (target) {
        copy.traceId = target.traceId
        copy.spanId = target.spanId
        if (target.parentSpanId) copy.parentSpanId = target.parentSpanId
      } else if (runtime?.traceId) {
        copy.traceId = runtime.traceId
        const resolved = resolveProducer(copy, runtime)
        copy.spanId = resolved.spanId
        if (resolved.parentSpanId) copy.parentSpanId = resolved.parentSpanId
      } else {
        // O2: reject malformed or oversized envelopes before pending admission.
        const check = validateTraceEvent({ ...copy, traceId: newTraceId(), spanId: newSpanId() }, { maxEventBytes })
        if (!check.ok) return rejectInvalid(check.reason)
        if (producerPending.length >= bufferLimit) {
          const dropped = producerPending.shift()
          if (dropped) orphanProducer(dropped.event)
        }
        producerPending.push({ event: copy, at: Date.now() })
        return { accepted: true }
      }
    } else if (!copy.spanId) {
      copy.spanId = producerSpanId(copy)
      if (runtime?.traceId === copy.traceId && copy.spanKind !== 'agent.run' && copy.spanKind !== 'subagent.run') {
        const callId = copy.attributes?.callId
        const tool = callId && runtime.tools.get(String(callId))
        copy.parentSpanId = tool?.spanId ?? runtime.runSpanId ?? undefined
      }
    }
    const result = validateTraceEvent(copy, { maxEventBytes })
    if (!result.ok) return rejectInvalid(result.reason)
    try {
      return emit(result.value) === false
        ? { accepted: false, reason: 'queue-full' }
        : { accepted: true }
    } catch {
      invalid()
      return { accepted: false, reason: 'emit-failed' }
    }
  }

  return { sessionEvent, stream, subagentStart, subagentEnd, ingest, sweep, stats: () => ({ invalid: bad }) }
}
