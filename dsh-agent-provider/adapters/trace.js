// Metadata-only execution trace producer shared by the external adapters.
// The frozen event shape and bounds are documented in docs/trace-contract.md.
export const TRACE_KINDS = Object.freeze(['reasoning', 'toolCall', 'command', 'fileChange'])
export const TRACE_PHASES = Object.freeze(['started', 'completed'])
export const TRACE_STATUSES = Object.freeze(['completed', 'failed', 'declined'])
export const TRACE_MAX_EVENTS = 200
export const TRACE_MAX_ID_BYTES = 128
export const TRACE_SERVICE = 'agentTrace'

const KIND_SET = new Set(TRACE_KINDS)
const PHASE_SET = new Set(TRACE_PHASES)
const STATUS_SET = new Set(TRACE_STATUSES)
const CONTROL = /[\u0000-\u001f\u007f]/

export function truncateUtf8(value, maxBytes) {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  let out = ''
  let bytes = 0
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > maxBytes) break
    out += character
    bytes += size
  }
  return out
}

function validIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 180 &&
    !CONTROL.test(value) && !value.includes('..')
}

// Bounded metadata event builder. A producer emits at most TRACE_MAX_EVENTS
// events per run; later valid events are dropped and reported once each through
// the optional overflow callback. Observation failures never reach the run.
export function createMetadataTrace({ nativeRunId, observe, onOverflow, now = Date.now } = {}) {
  const runId = validIdentifier(nativeRunId) ? nativeRunId : null
  let seq = 0
  let dropped = 0

  function emit(input) {
    if (runId === null || input === null || typeof input !== 'object' || Array.isArray(input)) return false
    const { kind, itemId, phase, status } = input
    if (!KIND_SET.has(kind) || !PHASE_SET.has(phase)) return false
    if (typeof itemId !== 'string' || itemId.length === 0 || CONTROL.test(itemId)) return false
    if (status !== undefined && (!STATUS_SET.has(status) || phase !== 'completed')) return false
    if (seq >= TRACE_MAX_EVENTS) {
      dropped += 1
      try { onOverflow?.(1) } catch {}
      return false
    }
    seq += 1
    const rawTs = typeof now === 'function' ? now() : Date.now()
    const ts = Number.isSafeInteger(rawTs) && rawTs >= 0 ? rawTs : Date.now()
    const event = {
      nativeRunId: runId,
      seq,
      kind,
      itemId: truncateUtf8(itemId, TRACE_MAX_ID_BYTES),
      phase,
      ...(status === undefined ? {} : { status }),
      ts,
    }
    if (typeof observe === 'function') {
      try {
        const result = observe(event)
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // Observability is optional and cannot change the child result.
      }
    }
    return true
  }

  return {
    emit,
    get nativeRunId() { return runId },
    get count() { return seq },
    get dropped() { return dropped },
  }
}

// Resolve Observability's optional service through the guarded service lookup.
export function resolveAgentTraceService(ctx) {
  try {
    if (typeof ctx?.get !== 'function') return undefined
    const service = ctx.get(TRACE_SERVICE)
    return service && typeof service.record === 'function' ? service : undefined
  } catch {
    return undefined
  }
}

export function recordAgentTraceEvent(ctx, event) {
  try {
    const service = resolveAgentTraceService(ctx)
    if (!service) return
    const result = service.record(event)
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {
    // Missing, unloaded or throwing Observability must leave the run unchanged.
  }
}

export function recordAgentTraceOverflow(ctx, nativeRunId, count) {
  try {
    const service = resolveAgentTraceService(ctx)
    if (!service || typeof service.recordOverflow !== 'function') return
    const result = service.recordOverflow(nativeRunId, count)
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {
    // Missing, unloaded or throwing Observability must leave the run unchanged.
  }
}
