// Metadata-only execution trace for external subagents. The frozen event shape,
// correlation key, bounds and privacy rules are documented in
// docs/trace-contract.md ("External agent metadata trace").
export const AGENT_TRACE_KINDS = Object.freeze(['reasoning', 'toolCall', 'command', 'fileChange'])
export const AGENT_TRACE_PHASES = Object.freeze(['started', 'completed'])
export const AGENT_TRACE_STATUSES = Object.freeze(['completed', 'failed', 'declined'])
export const AGENT_TRACE_MAX_EVENTS = 200
export const AGENT_TRACE_MAX_ID_BYTES = 128
export const AGENT_TRACE_MAX_RUNS = 64
export const AGENT_TRACE_PENDING_TTL_MS = 60_000
export const AGENT_TRACE_RETENTION_MS = 1_800_000

const EVENT_KEYS = new Set(['nativeRunId', 'seq', 'kind', 'itemId', 'phase', 'status', 'ts'])
// The trace contract's content denylist plus common provider payload names.
// Any other unknown key is rejected as well; only the seven fields above survive.
const CONTENT_KEYS = new Set([
  'prompt', 'arguments', 'args', 'content', 'preview', 'message', 'messages', 'text',
  'systemprompt', 'response', 'body', 'headers', 'task', 'summary', 'apikey', 'key',
  'secret', 'token', 'command', 'commandline', 'path', 'paths', 'diff', 'patch',
  'rawinput', 'rawoutput', 'output', 'input', 'title', 'file', 'files', 'cwd',
  'env', 'environment',
])
const KIND_SET = new Set(AGENT_TRACE_KINDS)
const PHASE_SET = new Set(AGENT_TRACE_PHASES)
const STATUS_SET = new Set(AGENT_TRACE_STATUSES)
const IDENT = /^[\w.@:+-]{1,180}$/
const CONTROL = /[\u0000-\u001f\u007f]/
const CONFIG_KEYS = new Set(['enabled'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function isTraceIdentifier(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 180 &&
    !value.includes('..') && IDENT.test(value)
}

export function agentTraceSettings(raw) {
  if (raw === undefined) return { enabled: false }
  if (!isObject(raw) || Object.keys(raw).some(key => !CONFIG_KEYS.has(key))) {
    throw Error('Invalid agentTrace configuration')
  }
  const enabled = raw.enabled ?? false
  if (typeof enabled !== 'boolean') throw Error('Invalid agentTrace.enabled')
  return { enabled }
}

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

// Normalize one metadata event. Content-bearing and unknown fields are rejected
// before any run state is touched, so a producer can never smuggle text,
// commands, paths or arguments into the trace store.
export function normalizeAgentTraceEvent(input) {
  if (!isObject(input)) return { error: 'invalid' }
  for (const key of Object.keys(input)) {
    const lower = key.toLowerCase()
    if (CONTENT_KEYS.has(lower)) return { error: 'content' }
    if (!EVENT_KEYS.has(key)) return { error: 'invalid' }
  }
  const { nativeRunId, seq, kind, itemId, phase, status, ts } = input
  if (!isTraceIdentifier(nativeRunId)) return { error: 'invalid' }
  if (!Number.isSafeInteger(seq) || seq < 0) return { error: 'invalid' }
  if (!KIND_SET.has(kind)) return { error: 'invalid' }
  if (typeof itemId !== 'string' || itemId.length === 0 || CONTROL.test(itemId)) return { error: 'invalid' }
  if (!PHASE_SET.has(phase)) return { error: 'invalid' }
  if (status !== undefined) {
    if (phase !== 'completed' || !STATUS_SET.has(status)) return { error: 'invalid' }
  }
  if (!Number.isSafeInteger(ts) || ts < 0) return { error: 'invalid' }
  const boundedItemId = truncateUtf8(itemId, AGENT_TRACE_MAX_ID_BYTES)
  return {
    event: {
      nativeRunId,
      seq,
      kind,
      itemId: boundedItemId,
      phase,
      ...(status === undefined ? {} : { status }),
      ts,
    },
    truncated: boundedItemId !== itemId,
  }
}

function eventKey(event) {
  return `${event.seq}|${event.kind}|${event.itemId}|${event.phase}|${event.status ?? ''}`
}

function positiveOr(value, fallback) {
  return Number.isSafeInteger(value) && value >= 1 ? value : fallback
}

export function createAgentTrace({
  maxEvents = AGENT_TRACE_MAX_EVENTS,
  maxRuns = AGENT_TRACE_MAX_RUNS,
  pendingTtlMs = AGENT_TRACE_PENDING_TTL_MS,
  retentionMs = AGENT_TRACE_RETENTION_MS,
  now = Date.now,
} = {}) {
  const eventLimit = positiveOr(maxEvents, AGENT_TRACE_MAX_EVENTS)
  const runLimit = positiveOr(maxRuns, AGENT_TRACE_MAX_RUNS)
  const pendingTtl = positiveOr(pendingTtlMs, AGENT_TRACE_PENDING_TTL_MS)
  const keepMs = positiveOr(retentionMs, AGENT_TRACE_RETENTION_MS)
  const clock = typeof now === 'function' ? now : Date.now
  const runs = new Map()
  const byRunId = new Map()
  let order = 0
  let evictedRuns = 0
  let droppedEvents = 0

  function remove(nativeRunId) {
    const run = runs.get(nativeRunId)
    if (!run) return
    runs.delete(nativeRunId)
    if (run.runId !== null && byRunId.get(run.runId) === nativeRunId) byRunId.delete(run.runId)
  }

  function sweep() {
    const at = clock()
    for (const [nativeRunId, run] of runs) {
      if (run.status === 'pending' && at - run.createdAt > pendingTtl) remove(nativeRunId)
      else if (run.status !== 'pending' && at - run.updatedAt > keepMs) remove(nativeRunId)
    }
  }

  function evictOldest() {
    const oldest = runs.keys().next().value
    if (oldest === undefined) return
    remove(oldest)
    evictedRuns += 1
  }

  function runFor(nativeRunId) {
    let run = runs.get(nativeRunId)
    if (run) return run
    while (runs.size >= runLimit) evictOldest()
    const at = clock()
    run = {
      nativeRunId,
      runId: null,
      sessionId: null,
      provider: null,
      status: 'pending',
      events: [],
      seen: new Set(),
      dropped: 0,
      truncated: 0,
      createdAt: at,
      startedAt: null,
      endedAt: null,
      updatedAt: at,
    }
    runs.set(nativeRunId, run)
    return run
  }

  function record(event) {
    const normalized = normalizeAgentTraceEvent(event)
    if (normalized.error !== undefined) return { accepted: false, reason: normalized.error }
    sweep()
    const run = runFor(normalized.event.nativeRunId)
    const at = clock()
    const key = eventKey(normalized.event)
    if (run.seen.has(key)) return { accepted: true, duplicate: true }
    if (run.events.length >= eventLimit) {
      run.dropped += 1
      droppedEvents += 1
      run.updatedAt = at
      return { accepted: false, reason: 'overflow' }
    }
    run.seen.add(key)
    run.events.push({ ...normalized.event, _order: ++order })
    if (normalized.truncated) run.truncated += 1
    run.updatedAt = at
    return { accepted: true }
  }

  function recordOverflow(nativeRunId, count = 1) {
    if (!isTraceIdentifier(nativeRunId)) return { accepted: false, reason: 'invalid' }
    if (!Number.isSafeInteger(count) || count < 1 || count > 1_000_000) {
      return { accepted: false, reason: 'invalid' }
    }
    sweep()
    const run = runFor(nativeRunId)
    run.dropped += count
    droppedEvents += count
    run.updatedAt = clock()
    return { accepted: true }
  }

  const field = value => isTraceIdentifier(value) ? value : null

  function attach(info) {
    if (!isObject(info)) return { accepted: false, reason: 'invalid' }
    const nativeRunId = field(info.nativeRunId)
    const runId = field(info.runId)
    const sessionId = field(info.sessionId)
    if (nativeRunId === null || runId === null || sessionId === null) {
      return { accepted: false, reason: 'invalid' }
    }
    sweep()
    const at = clock()
    const run = runFor(nativeRunId)
    if (run.runId !== null && run.runId !== runId) byRunId.delete(run.runId)
    run.runId = runId
    run.sessionId = sessionId
    run.provider = field(info.provider)
    byRunId.set(runId, nativeRunId)
    if (run.startedAt === null) run.startedAt = at
    if (run.status !== 'ended') run.status = 'running'
    run.updatedAt = at
    return { accepted: true }
  }

  function end(info) {
    if (!isObject(info)) return { accepted: false, reason: 'invalid' }
    const nativeRunId = field(info.nativeRunId)
    const runId = field(info.runId)
    const sessionId = field(info.sessionId)
    if (nativeRunId === null || runId === null || sessionId === null) {
      return { accepted: false, reason: 'invalid' }
    }
    sweep()
    const at = clock()
    const run = runFor(nativeRunId)
    if (run.runId === null) {
      run.runId = runId
      byRunId.set(runId, nativeRunId)
    }
    if (run.sessionId === null) run.sessionId = sessionId
    if (run.provider === null) run.provider = field(info.provider)
    run.status = 'ended'
    run.endedAt ??= at
    run.updatedAt = at
    return { accepted: true }
  }

  async function inspect(query) {
    if (!isObject(query)) throw Error('Invalid agent trace query')
    for (const key of Object.keys(query)) {
      if (!['nativeRunId', 'runId', 'limit'].includes(key)) throw Error('Invalid agent trace query')
    }
    if (query.nativeRunId == null && query.runId == null) throw Error('Invalid agent trace query')
    if (query.nativeRunId != null && !isTraceIdentifier(query.nativeRunId)) {
      throw Error('Invalid agent trace query')
    }
    if (query.runId != null && !isTraceIdentifier(query.runId)) throw Error('Invalid agent trace query')
    const limit = query.limit === undefined ? eventLimit : query.limit
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > eventLimit) throw Error('Invalid limit')
    sweep()
    let run
    if (query.nativeRunId != null) run = runs.get(query.nativeRunId)
    else {
      const nativeRunId = byRunId.get(query.runId)
      run = nativeRunId === undefined ? undefined : runs.get(nativeRunId)
    }
    if (!run) {
      return {
        available: false,
        nativeRunId: query.nativeRunId ?? null,
        runId: query.runId ?? null,
        events: [],
        eventCount: 0,
        more: false,
        dropped: 0,
        truncated: 0,
      }
    }
    const ordered = run.events.slice().sort((a, b) => a.seq - b.seq || a._order - b._order)
    const events = ordered.slice(0, limit).map(({ _order, ...event }) => event)
    return {
      available: true,
      nativeRunId: run.nativeRunId,
      runId: run.runId,
      sessionId: run.sessionId,
      provider: run.provider,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      events,
      eventCount: ordered.length,
      more: ordered.length > events.length,
      dropped: run.dropped,
      truncated: run.truncated,
    }
  }

  return {
    record,
    recordOverflow,
    inspect,
    attach,
    end,
    sweep,
    stats: () => ({
      runs: runs.size,
      pending: [...runs.values()].filter(run => run.status === 'pending').length,
      evictedRuns,
      droppedEvents,
    }),
    dispose: () => {
      runs.clear()
      byRunId.clear()
    },
  }
}
