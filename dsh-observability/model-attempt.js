// Pure model-attempt policy shared by Session capture and Workflow Trace.
// Callers own bounded storage of the returned identities; this module keeps no
// mutable state and does not retain prompts, content or raw messages.
import { safeCode } from './reliability.js'

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined

// Only allowlisted failure labels and an HTTP status may cross the writer
// boundary. Two known legacy provider shapes are normalized locally from a
// bounded in-memory message prefix; the prefix is never returned or stored.
export function modelFailure(facts) {
  let code = safeCode(facts?.code)
  const message = typeof facts?.message === 'string' ? facts.message.slice(0, 1024) : ''
  if (code === 'SERVER' && message.startsWith('upstream stream ended before a completion event;'))
    code = 'STREAM_INTERRUPTED'
  if (code === 'RATE_LIMIT' && /^429:\s*\{/.test(message) && /"type"\s*:\s*"engine_overloaded_error"/.test(message))
    code = 'ENGINE_OVERLOADED'
  const status = count(facts?.status)
  return { code, httpStatus: status >= 400 && status <= 599 ? status : undefined }
}

// Last finish chunk is the attempt's terminal stream evidence. Missing stream
// or missing finish is deliberately treated as absent, not inferred.
export function modelFinish(data) {
  const stream = Array.isArray(data?.stream) ? data.stream : []
  let finish, failure
  for (let i = stream.length - 1; i >= 0; --i) {
    const chunk = stream[i]?.chunk
    if (chunk?.type !== 'finish') continue
    finish = typeof chunk.reason?.kind === 'string' ? chunk.reason.kind : undefined
    failure = chunk.reason?.failure
    break
  }
  return { finish, failure }
}

// Single precedence for both projections:
// interrupted/aborted -> Session aborted / Trace cancelled / outcome aborted
// error finish -> Session error / Trace failed / outcome error
// successful assistant/message -> completed / completed / completed
// assistant/attempt without a confirmed terminal finish -> unsettled / incomplete
export function classifyModelAttempt(type, data) {
  if (type !== 'assistant/attempt' && type !== 'assistant/message') return null
  const { finish, failure: failureFacts } = modelFinish(data)
  const interrupted = data?.interrupted === true || finish === 'aborted'
  const error = finish === 'error' || (type === 'assistant/message' && data?.message?.error != null)
  const failure = error ? modelFailure(failureFacts ?? data?.message?.error) : undefined
  let sessionStatus, traceStatus, outcome
  if (interrupted) { sessionStatus = 'aborted'; traceStatus = 'cancelled'; outcome = 'aborted' }
  else if (error) { sessionStatus = 'error'; traceStatus = 'failed'; outcome = 'error' }
  else if (type === 'assistant/message') { sessionStatus = 'completed'; traceStatus = 'completed'; outcome = 'completed' }
  else { sessionStatus = 'unsettled'; traceStatus = 'incomplete'; outcome = undefined }
  return { sessionStatus, traceStatus, outcome, confirmed: outcome != null, failure, finish }
}

const usageFields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
function usageOf(raw) {
  if (raw == null) return undefined
  const usage = {}
  for (const key of usageFields) {
    if (count(raw[key]) !== undefined) usage[key] = raw[key]
  }
  if (usage.inputTokens === undefined && usage.outputTokens === undefined && usage.totalTokens === undefined) return undefined
  return usage
}

function mergeUsage(top, snapshot) {
  if (!top && !snapshot) return undefined
  const usage = {}
  const conflict = []
  for (const key of usageFields) {
    if (top?.[key] !== undefined) {
      usage[key] = top[key]
      if (snapshot?.[key] !== undefined && snapshot[key] !== top[key]) conflict.push(key)
    } else if (snapshot?.[key] !== undefined) {
      usage[key] = snapshot[key]
    }
  }
  if (conflict.length) usage.conflict = conflict
  if (usage.totalTokens === undefined && usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
    usage.totalTokens = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    usage.totalEstimated = true
  }
  return usage
}

function chargeOf(rawCost) {
  return Number.isFinite(rawCost?.amount) && rawCost.amount >= 0 && /^[A-Z]{3}$/.test(rawCost.currency ?? '')
    ? { amount: rawCost.amount, currency: rawCost.currency, source: 'provider' } : undefined
}

// Canonical model settlement shared by Session and Trace. Top-level usage wins
// over the latest stream snapshot; conflicting fields remain explicit in the
// Session projection, while Trace applies its existing wire allowlist last.
export function settleModelAttempt(type, data) {
  const classification = classifyModelAttempt(type, data)
  if (!classification) return null
  const top = usageOf(data.usage)
  let cost = chargeOf(data.usage?.cost), snapshot
  const stream = Array.isArray(data.stream) ? data.stream : []
  for (let i = stream.length - 1; i >= 0 && (snapshot === undefined || cost === undefined); --i) {
    const chunk = stream[i].chunk
    if (chunk?.type === 'usage') {
      if (snapshot === undefined) snapshot = usageOf(chunk.usage)
      if (cost === undefined) cost = chargeOf(chunk.usage?.cost)
    }
  }
  const usage = mergeUsage(top, snapshot)
  const firstChunkAt = count(stream[0]?.time ?? stream[0]?.time0)
  let firstVisibleAt
  for (const item of stream) {
    const text = item?.chunk?.type === 'text-delta' ? item.chunk.text : undefined
    if (typeof text === 'string' && text.trim().length > 0) {
      firstVisibleAt = count(item.time ?? item.time0)
      break
    }
  }
  return { classification, usage, cost, firstChunkAt, firstVisibleAt }
}

// Identity = writer owner (implicit in the instance-scoped store) + current
// session ID + current header.version + owned event.seq. turn/step never form
// part of this key; attempt ordinals are presentation only.
export function modelAttemptKey(owner, sid, version, seq) {
  if (typeof sid !== 'string' || !sid || !Number.isSafeInteger(seq)) return null
  const versionKey = Number.isSafeInteger(version) ? String(version) : '~'
  return JSON.stringify([owner ?? '', sid, versionKey, String(seq)])
}

// A supported attempt ID is a bounded non-control string or a non-negative
// safe integer. Unsupported values carry no live correlation evidence.
export function attemptIdKey(value) {
  if (typeof value === 'string') {
    if (value.length === 0 || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)) return undefined
    return value
  }
  if (Number.isSafeInteger(value) && value >= 0) return String(value)
  return undefined
}
