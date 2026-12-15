// Read-only replacement catalog for authorized Context sessions.
//
// The host session log is the authority. This module never writes to a session,
// never enumerates sessions or profiles, and only reads sequences that
// `session.isOwnSeq` accepts for the session object supplied by the caller.
import { createHash } from 'node:crypto'

const isCount = value => Number.isSafeInteger(value) && value >= 0
const isPositive = value => Number.isSafeInteger(value) && value > 0
const isText = value => typeof value === 'string' && value.length > 0

export const DEFAULT_BOUNDS = Object.freeze({
  events: 2048,      // log events processed by one bounded pass
  work: 200000,      // random-access event reads (or candidate work) per pass
  results: 256,      // links or matches returned by one bounded pass
  excerpt: 240,      // UTF-16 units in one search excerpt
  memory: 4096,      // lineage/traversal entries retained across a cursor
  index: 4096,       // surface anchors (or replacement sources) per pass
  timeMs: 50,        // wall-clock budget for one bounded pass
})

export const MAX_BOUNDS = Object.freeze({
  events: 65536,
  work: 5000000,
  results: 512,
  excerpt: 4096,
  memory: 32768,
  index: 32768,
  timeMs: 1000,
})

function boundedNumber(value, fallback, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return Math.min(fallback, max)
  return Math.min(Math.floor(value), max)
}

export function normalizeBounds(input, defaults = DEFAULT_BOUNDS, maximum = MAX_BOUNDS) {
  const result = {}
  for (const key of Object.keys(DEFAULT_BOUNDS)) {
    result[key] = boundedNumber(input?.[key], defaults[key], maximum[key])
  }
  return result
}

function nowDefault() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now() : Date.now()
}

function validId(value) {
  return isText(value) && value.length <= 1024
}

// An absent fork marker means an ordinary unseeded session. Ambiguous or
// malformed identity is denied rather than widened to any global scan.
export function sessionScope(session) {
  const header = session?.header
  if (!header || typeof header !== 'object') return null
  if (!validId(header.id) || !validId(session?.id) || header.id !== session.id) return null
  if (!Number.isSafeInteger(header.version) || header.version < 0) return null
  if (!validId(header.cwd)) return null
  const origin = header.origin
  if (origin !== undefined && !['subagent', 'side', 'rewind'].includes(origin)) return null
  const parent = header.parentSession
  if (parent !== undefined && !validId(parent)) return null
  if (header.isSeeded !== undefined && typeof header.isSeeded !== 'boolean') return null
  if (header.agentPreset !== undefined && !validId(header.agentPreset)) return null
  if (header.delegationDepth !== undefined && !isCount(header.delegationDepth)) return null
  if (header.profile !== undefined && !validId(header.profile)) return null
  let inherited = null
  try {
    if (isCount(session.inheritedEventCount)) inherited = session.inheritedEventCount
  } catch { /* unavailable identity stays unknown, not global */ }
  let profile = null
  if (validId(header.profile)) profile = header.profile
  else if (validId(header.agentPreset)) profile = header.agentPreset
  else if (validId(session?.profileId)) profile = session.profileId
  else if (validId(session?.profile)) profile = session.profile
  else if (validId(session?.profile?.id)) profile = session.profile.id
  return Object.freeze({
    id: header.id,
    version: header.version,
    cwd: header.cwd,
    origin: origin ?? null,
    parentSession: parent ?? null,
    isSeeded: header.isSeeded === true,
    agentPreset: header.agentPreset ?? null,
    delegationDepth: header.delegationDepth ?? 0,
    profile,
    inherited,
  })
}

export function scopeKey(scope) {
  if (!scope || typeof scope !== 'object') return null
  return JSON.stringify([
    'context-scope-v1', scope.id, scope.version, scope.cwd, scope.origin,
    scope.parentSession, scope.isSeeded, scope.agentPreset, scope.delegationDepth,
    scope.profile, scope.inherited,
  ])
}

export function sameScope(left, right) {
  if (!left || !right) return false
  const a = scopeKey(left)
  const b = scopeKey(right)
  return a !== null && a === b
}

export function sessionGeneration(session) {
  const value = session?.surface?.contentGeneration
  return isCount(value) ? value : 0
}

function digestText(text) {
  return createHash('sha256').update(text).digest('base64url')
}

export function encodeCursor(cursor) {
  if (!cursor || typeof cursor !== 'object') return null
  const body = JSON.stringify(cursor)
  if (body.length > 131072) return null
  const checksum = createHash('sha256').update(body).digest('base64url').slice(0, 22)
  return Buffer.from(JSON.stringify({ ...cursor, checksum }), 'utf8').toString('base64url')
}

export function decodeCursor(token) {
  if (typeof token !== 'string' || token.length < 8 || token.length > 196608) return null
  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (typeof parsed.checksum !== 'string' || typeof parsed.v !== 'number') return null
    const { checksum, ...rest } = parsed
    const expected = createHash('sha256').update(JSON.stringify(rest)).digest('base64url').slice(0, 22)
    if (checksum !== expected) return null
    return rest
  } catch { return null }
}

function safeOwn(isOwnSeq, seq) {
  if (!isCount(seq) || typeof isOwnSeq !== 'function') return false
  try { return isOwnSeq(seq) === true } catch { return false }
}

function readOwnEvent(eventAt, isOwnSeq, seq) {
  if (!isCount(seq)) return { ok: false, reason: 'invalid' }
  if (!safeOwn(isOwnSeq, seq)) return { ok: false, reason: 'denied' }
  let event
  try { event = eventAt(seq) } catch { return { ok: false, reason: 'denied' } }
  if (!event || typeof event !== 'object') return { ok: false, reason: 'deleted' }
  if (event.seq !== undefined && event.seq !== seq) return { ok: false, reason: 'invalid' }
  return { ok: true, event }
}

const ORIGINAL_TYPES = new Set([
  'user/message', 'assistant/message', 'system/message', 'developer/message', 'tool/result',
])

export function isRecoverableEventType(type) {
  return ORIGINAL_TYPES.has(type)
}

// A replacement must cite its earlier sources, its adjoining shadow range and
// the exact source marker. Unsupported shapes are denied, not guessed.
export function validateReplacement({ replacement, seq, eventAt, isOwnSeq }) {
  if (!replacement || typeof replacement !== 'object') return { ok: false, reason: 'invalid' }
  const replacementSeq = replacement.seq !== undefined && isCount(replacement.seq) ? replacement.seq : seq
  if (!isCount(replacementSeq)) return { ok: false, reason: 'invalid' }
  if (typeof isOwnSeq !== 'function' || typeof eventAt !== 'function') return { ok: false, reason: 'invalid' }
  if (!safeOwn(isOwnSeq, replacementSeq)) return { ok: false, reason: 'denied' }
  const op = replacement.surfaceOp
  if (!op || op.op !== 'replace') return { ok: false, reason: 'not-replacement' }
  if (!isCount(op.startSeq) || !isCount(op.endSeq) || op.startSeq > op.endSeq) {
    return { ok: false, reason: 'invalid' }
  }
  if (!safeOwn(isOwnSeq, op.startSeq) || !safeOwn(isOwnSeq, op.endSeq)) {
    return { ok: false, reason: 'denied' }
  }
  const sources = replacement.sourceEventSeqs
  if (!Array.isArray(sources) || sources.length === 0 || sources.length > MAX_BOUNDS.index) {
    return { ok: false, reason: 'invalid' }
  }
  const sourceSet = new Set()
  const sourceEvents = new Map()
  for (const source of sources) {
    if (!isCount(source) || source >= replacementSeq) return { ok: false, reason: 'invalid' }
    if (sourceSet.has(source)) return { ok: false, reason: 'invalid' }
    const read = readOwnEvent(eventAt, isOwnSeq, source)
    if (!read.ok) return { ok: false, reason: read.reason === 'deleted' ? 'deleted' : read.reason }
    sourceSet.add(source)
    sourceEvents.set(source, read.event)
  }

  // Direct prune pair: a single source replaced immediately after its prune
  // marker. The tool call ids must still agree with the original result.
  if (replacement.type === 'tool/result' && sources.length === 1 &&
      op.startSeq === sources[0] && op.endSeq === sources[0] && sources[0] < replacementSeq - 1) {
    const id = sources[0]
    const markerRead = readOwnEvent(eventAt, isOwnSeq, replacementSeq - 1)
    if (!markerRead.ok) return { ok: false, reason: markerRead.reason }
    const marker = markerRead.event
    const shadowedRange = marker.data?.shadowedRange
    const shadowedSeqs = marker.data?.shadowedSeqs
    if (marker.type === 'compaction/prune' &&
        shadowedRange?.start === id && shadowedRange?.end === id &&
        Array.isArray(shadowedSeqs) && shadowedSeqs.length === 1 && shadowedSeqs[0] === id) {
      const original = sourceEvents.get(id)
      const callId = original?.data?.message?.toolCallId
      if (original?.type !== 'tool/result' || !isText(callId)) {
        return { ok: false, reason: 'invalid' }
      }
      if (replacement.data?.message?.toolCallId !== callId) return { ok: false, reason: 'invalid' }
      return {
        ok: true, kind: 'prune', replacementSeq, markerSeq: replacementSeq - 1,
        range: { start: id, end: id }, originals: [id],
      }
    }
  }

  // Summary replacement: exactly one compaction/summary marker is cited, its
  // shadow range matches the replacement range, and every shadowed sequence is
  // cited and belongs to the authorized log before the summary marker.
  const markers = []
  for (const [source, event] of sourceEvents) {
    if (event.type === 'compaction/summary') markers.push({ seq: source, event })
  }
  if (markers.length !== 1) return { ok: false, reason: 'invalid' }
  const marker = markers[0]
  if (marker.seq >= replacementSeq) return { ok: false, reason: 'invalid' }
  const shadowedRange = marker.event.data?.shadowedRange
  const shadowedSeqs = marker.event.data?.shadowedSeqs
  if (shadowedRange?.start !== op.startSeq || shadowedRange?.end !== op.endSeq) {
    return { ok: false, reason: 'invalid' }
  }
  if (!Array.isArray(shadowedSeqs) || shadowedSeqs.length === 0 || shadowedSeqs.length > MAX_BOUNDS.index) {
    return { ok: false, reason: 'invalid' }
  }
  if (shadowedSeqs[0] !== op.startSeq || shadowedSeqs[shadowedSeqs.length - 1] !== op.endSeq) {
    return { ok: false, reason: 'invalid' }
  }
  const seen = new Set()
  for (const shadowed of shadowedSeqs) {
    if (!isCount(shadowed) || shadowed < op.startSeq || shadowed > op.endSeq) {
      return { ok: false, reason: 'invalid' }
    }
    if (shadowed >= marker.seq) return { ok: false, reason: 'invalid' }
    if (seen.has(shadowed)) return { ok: false, reason: 'invalid' }
    if (!sourceSet.has(shadowed)) return { ok: false, reason: 'invalid' }
    seen.add(shadowed)
    const event = sourceEvents.get(shadowed)
    if (!event) return { ok: false, reason: 'deleted' }
    if (!ORIGINAL_TYPES.has(event.type)) return { ok: false, reason: 'invalid' }
  }
  return {
    ok: true, kind: 'summary', replacementSeq, markerSeq: marker.seq,
    range: { start: op.startSeq, end: op.endSeq }, originals: [...shadowedSeqs],
  }
}

// Pure convenience wrapper: returns the validated link or null.
export function classifyReplacement(input) {
  const result = validateReplacement(input)
  return result.ok ? result : null
}

function redactedValue(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 5) return false
  if (Array.isArray(value)) return value.some(item => redactedValue(item, depth + 1))
  if (value.redacted === true || value.type === 'redacted_thinking') return true
  if (value.redaction !== undefined && value.redaction !== null && value.redaction !== false) return true
  for (const key of Object.keys(value)) {
    if (redactedValue(value[key], depth + 1)) return true
  }
  return false
}

export function isRedactedEvent(event) {
  if (!event || typeof event !== 'object') return false
  if (event.redacted === true) return true
  const data = event.data
  if (!data || typeof data !== 'object') return false
  if (data.redacted === true) return true
  if (data.redaction !== undefined && data.redaction !== null && data.redaction !== false) return true
  if (data.message?.redacted === true) return true
  return redactedValue(data.message) || redactedValue(data.summary) || redactedValue(data.content)
}

// Extract only authorized text blocks. A redacted or unsupported event yields
// a bounded reason and never a partial value.
export function eventText(session, event) {
  if (!event || typeof event !== 'object') return { ok: false, reason: 'deleted' }
  if (isRedactedEvent(event)) return { ok: false, reason: 'redacted' }
  let blocks
  if (event.type === 'compaction/summary') {
    blocks = event.data?.summary
  } else {
    let message
    try {
      if (typeof session?.deriveEventMessage === 'function') message = session.deriveEventMessage(event)
    } catch { message = undefined }
    if (!message) {
      message = event.data?.message ?? (event.type === 'user/message' || event.type === 'developer/message'
        ? event.data : undefined)
    }
    blocks = message?.content
  }
  if (!Array.isArray(blocks)) return { ok: false, reason: 'unsupported' }
  const texts = []
  let unsupported = false
  for (const block of blocks) {
    if (!block || typeof block !== 'object') { unsupported = true; continue }
    if (block.redacted === true || block.type === 'redacted_thinking') {
      return { ok: false, reason: 'redacted' }
    }
    if (block.type === 'text' && typeof block.text === 'string') texts.push(block.text)
    else unsupported = true
  }
  if (!texts.length) return { ok: false, reason: unsupported ? 'unsupported' : 'empty' }
  return { ok: true, text: texts.join('\n'), unsupported }
}

function readerFor(session, { bounds, signal, now, started, maxReads }) {
  let reads = 0
  let stopped = null
  if (signal?.aborted) stopped = 'cancelled'
  function tick() {
    if (stopped) return false
    if (signal?.aborted) { stopped = 'cancelled'; return false }
    try {
      if (now() - started > bounds.timeMs) { stopped = 'time'; return false }
    } catch { stopped = 'time'; return false }
    if (maxReads !== undefined && reads >= maxReads) { stopped = 'work'; return false }
    return true
  }
  function eventAt(seq) {
    if (!tick()) return undefined
    reads++
    try { return session.eventAt(seq) } catch { return undefined }
  }
  function own(seq) {
    try { return session.isOwnSeq(seq) === true } catch { return false }
  }
  return {
    eventAt, own, tick,
    get reads() { return reads },
    get stopped() { return stopped },
    stop(reason) { if (!stopped) stopped = reason },
  }
}

function emptyLineage(status, reason) {
  return {
    status, reason, originals: new Map(), links: new Map(), summaries: new Map(),
    visible: new Set(), reasons: new Map(), conflicts: new Set(), scope: null,
    scanned: { anchors: 0, events: 0 }, nextAnchor: null,
  }
}

// Resolve originals reachable from the current visible surface through
// validated replacement links, including nested summary replacements. This
// anchored traversal cannot read an arbitrary sequence from another lineage.
export function visibleLineage(session, options = {}) {
  const scope = sessionScope(session)
  if (!scope) return emptyLineage('denied', 'denied')
  if (options.expectedScope !== undefined && !sameScope(scope, options.expectedScope)) {
    return emptyLineage('denied', 'foreign')
  }
  const bounds = normalizeBounds(options.bounds)
  const signal = options.signal
  const now = typeof options.now === 'function' ? options.now : nowDefault
  let started
  try { started = now() } catch { started = 0 }
  const reader = readerFor(session, { bounds, signal, now, started, maxReads: bounds.work })
  const nodes = Array.isArray(session.surface?.nodes) ? Array.from(session.surface.nodes) : null
  if (!nodes) return { ...emptyLineage('denied', 'denied'), scope }
  const originals = new Map()
  const links = new Map()
  const summaries = new Map()
  const visible = new Set()
  const reasons = new Map()
  const conflicts = new Set()
  const replacementVisited = new Set()
  let anchors = 0
  let nextAnchor = null

  function reserve(extra) {
    if (links.size + summaries.size + originals.size + extra > bounds.memory) {
      reader.stop('memory')
      return false
    }
    return true
  }

  function walkReplacement(seq, chain) {
    if (reader.stopped) return
    if (replacementVisited.has(seq)) return
    replacementVisited.add(seq)
    const eventRead = readOwnEvent(reader.eventAt, reader.own, seq)
    if (reader.stopped) return
    if (!eventRead.ok) {
      if (eventRead.reason !== 'denied') reasons.set(seq, eventRead.reason)
      return
    }
    const event = eventRead.event
    if (event.surfaceOp?.op !== 'replace') return
    const result = validateReplacement({
      replacement: event, seq, eventAt: reader.eventAt, isOwnSeq: reader.own,
    })
    if (reader.stopped) return
    if (!result.ok) {
      reasons.set(seq, result.reason === 'deleted' ? 'deleted' : 'denied')
      return
    }
    const newOriginals = result.originals.filter(original => !links.has(original))
    const newSummary = result.kind === 'summary' && !summaries.has(result.markerSeq)
    const extra = newOriginals.length + (newSummary ? 1 : 0)
    if (!reserve(extra)) return
    for (const original of result.originals) {
      const existing = links.get(original)
      if (existing && existing.replacementSeq !== seq) {
        conflicts.add(original)
        conflicts.add(seq)
        conflicts.add(existing.replacementSeq)
      } else if (!existing) {
        links.set(original, {
          originalSeq: original, replacementSeq: seq, kind: result.kind,
          markerSeq: result.markerSeq, range: result.range,
        })
      }
    }
    if (result.kind === 'summary' && !summaries.has(result.markerSeq)) {
      summaries.set(result.markerSeq, {
        seq: result.markerSeq, replacementSeq: seq, kind: result.kind,
      })
    }
    for (const original of result.originals) {
      if (reader.stopped) return
      if (conflicts.has(original)) continue
      const originalRead = readOwnEvent(reader.eventAt, reader.own, original)
      if (reader.stopped) return
      if (!originalRead.ok) {
        if (originalRead.reason !== 'denied') reasons.set(original, originalRead.reason)
        continue
      }
      const originalEvent = originalRead.event
      if (originalEvent.surfaceOp?.op === 'replace') {
        walkReplacement(original, [seq, ...chain])
      } else {
        if (originals.size >= bounds.results) { reader.stop('results'); return }
        if (!reserve(1)) return
        originals.set(original, {
          seq: original, replacementSeq: seq, kind: result.kind,
          chain: [seq, ...chain],
        })
      }
    }
  }

  const anchorLimit = Math.min(bounds.events, bounds.index)
  for (let index = 0; index < nodes.length; index++) {
    if (reader.stopped) break
    if (anchors >= anchorLimit) { reader.stop(anchors >= bounds.events ? 'events' : 'index'); break }
    const seq = nodes[index]
    anchors++
    if (!isCount(seq) || !reader.own(seq)) continue
    const eventRead = readOwnEvent(reader.eventAt, reader.own, seq)
    if (reader.stopped) { nextAnchor = index; break }
    if (!eventRead.ok) {
      if (eventRead.reason !== 'denied') reasons.set(seq, eventRead.reason)
      continue
    }
    visible.add(seq)
    if (eventRead.event.surfaceOp?.op === 'replace') {
      walkReplacement(seq, [])
      if (reader.stopped) { nextAnchor = index; break }
    }
  }

  for (const seq of conflicts) {
    originals.delete(seq)
    links.delete(seq)
  }
  for (const [seq, record] of Array.from(originals)) {
    if (record.chain.some(item => conflicts.has(item))) originals.delete(seq)
  }
  for (const [seq, record] of Array.from(summaries)) {
    if (conflicts.has(record.replacementSeq)) summaries.delete(seq)
  }
  const stopped = reader.stopped
  return {
    status: stopped === null ? 'complete' : stopped === 'cancelled' ? 'cancelled' : 'partial',
    reason: stopped, originals, links, summaries, visible, reasons, conflicts, scope,
    scanned: { anchors, events: reader.reads }, nextAnchor,
  }
}

// Validate that one sequence is a current, visible-lineage original and return
// its event. A missing, foreign, replacement or unsupported reference is denied.
export function resolveOriginal(session, seq, options = {}) {
  if (!isCount(seq)) return { available: false, reason: 'denied' }
  const scope = sessionScope(session)
  if (!scope) return { available: false, reason: 'denied' }
  if (options.expectedScope !== undefined && !sameScope(scope, options.expectedScope)) {
    return { available: false, reason: 'foreign' }
  }
  let own = false
  try { own = session.isOwnSeq(seq) === true } catch { own = false }
  if (!own) return { available: false, reason: 'denied' }
  let event
  try { event = session.eventAt(seq) } catch { event = undefined }
  if (!event || typeof event !== 'object') return { available: false, reason: 'deleted' }
  if (isRedactedEvent(event)) return { available: false, reason: 'redacted' }
  if (event.surfaceOp?.op === 'replace') return { available: false, reason: 'denied' }
  const lineage = visibleLineage(session, {
    expectedScope: scope, bounds: options.bounds, signal: options.signal, now: options.now,
  })
  if (lineage.status === 'denied') {
    return { available: false, reason: lineage.reason === 'foreign' ? 'foreign' : 'denied' }
  }
  if (lineage.status === 'cancelled') return { available: false, reason: 'cancelled' }
  if (lineage.conflicts.has(seq)) return { available: false, reason: 'denied' }
  const record = lineage.originals.get(seq)
  if (!record) {
    return { available: false, reason: lineage.status === 'partial' ? 'denied' : 'denied' }
  }
  let current
  try { current = session.eventAt(seq) } catch { current = undefined }
  if (!current) return { available: false, reason: 'deleted' }
  return { available: true, event: current, record, scope }
}

// Full-log resumable catalog scan. State accumulates validated links; the
// opaque cursor binds progress to the session lineage and content generation.
export function openCatalog(session, { expectedScope } = {}) {
  const scope = sessionScope(session)
  if (!scope) return null
  if (expectedScope !== undefined && !sameScope(scope, expectedScope)) return null
  return {
    scope,
    generation: sessionGeneration(session),
    nextSeq: 0,
    scanned: 0,
    complete: false,
    links: new Map(),
    summaries: new Map(),
    conflicts: new Set(),
    reasons: new Map(),
    lastCursor: null,
  }
}

function catalogCursor(state, session) {
  let head = 0
  try { head = session.seq } catch { head = 0 }
  return encodeCursor({
    v: 1,
    kind: 'catalog',
    scope: scopeKey(state.scope),
    generation: state.generation,
    head: isCount(head) ? head : 0,
    next: state.nextSeq,
  })
}

function readCatalogCursor(token, state, session) {
  const payload = decodeCursor(token)
  if (!payload) return { ok: false, reason: 'denied' }
  if (payload.v !== 1 || payload.kind !== 'catalog') return { ok: false, reason: 'denied' }
  if (payload.scope !== scopeKey(state.scope)) return { ok: false, reason: 'foreign' }
  if (payload.generation !== state.generation ||
      payload.generation !== sessionGeneration(session)) return { ok: false, reason: 'stale' }
  if (!isCount(payload.next) || !isCount(payload.head)) return { ok: false, reason: 'denied' }
  if (payload.next !== state.nextSeq) return { ok: false, reason: 'stale' }
  let seq
  try { seq = session.seq } catch { return { ok: false, reason: 'denied' } }
  if (!isCount(seq) || payload.head > seq || payload.next > seq) return { ok: false, reason: 'stale' }
  return { ok: true }
}

export function scanCatalog(state, session, options = {}) {
  if (!state || !(state.links instanceof Map) || !state.scope) {
    return { status: 'denied', reason: 'denied', cursor: null, complete: false, entries: [] }
  }
  const scope = sessionScope(session)
  if (!scope || !sameScope(scope, state.scope)) {
    return { status: 'denied', reason: 'foreign', cursor: null, complete: false, entries: [] }
  }
  if (sessionGeneration(session) !== state.generation) {
    return { status: 'denied', reason: 'stale', cursor: null, complete: false, entries: [] }
  }
  if (options.cursor !== undefined) {
    const checked = readCatalogCursor(options.cursor, state, session)
    if (!checked.ok) {
      return { status: 'denied', reason: checked.reason, cursor: null, complete: false, entries: [] }
    }
  }
  const bounds = normalizeBounds(options.bounds)
  const signal = options.signal
  const now = typeof options.now === 'function' ? options.now : nowDefault
  let started
  try { started = now() } catch { started = 0 }
  const reader = readerFor(session, { bounds, signal, now, started, maxReads: bounds.work })
  let end
  try { end = session.seq } catch { end = 0 }
  if (!isCount(end)) return { status: 'denied', reason: 'denied', cursor: null, complete: false, entries: [] }
  let processed = 0
  const entries = []
  let stopReason = null

  while (state.nextSeq < end) {
    if (reader.stopped) { stopReason = reader.stopped; break }
    if (!reader.tick()) { stopReason = reader.stopped; break }
    if (processed >= bounds.events) { stopReason = 'events'; break }
    const seq = state.nextSeq
    if (!reader.own(seq)) {
      state.nextSeq = seq + 1
      processed++
      state.scanned++
      continue
    }
    const event = reader.eventAt(seq)
    if (reader.stopped) { stopReason = reader.stopped; break }
    if (!event || typeof event !== 'object') {
      state.reasons.set(seq, 'deleted')
      state.nextSeq = seq + 1
      processed++
      state.scanned++
      continue
    }
    if (event.surfaceOp?.op === 'replace') {
      const result = validateReplacement({
        replacement: event, seq, eventAt: reader.eventAt, isOwnSeq: reader.own,
      })
      if (reader.stopped) { stopReason = reader.stopped; break }
      if (result.ok) {
        if (result.originals.length > bounds.index) { stopReason = 'index'; break }
        const newLinks = result.originals.filter(original => !state.links.has(original))
        const newSummary = result.kind === 'summary' && !state.summaries.has(result.markerSeq)
        const wouldBeMemory = state.links.size + newLinks.length + (newSummary ? 1 : 0)
        if (wouldBeMemory > bounds.memory) { stopReason = 'memory'; break }
        if (entries.length + newLinks.length > bounds.results) { stopReason = 'results'; break }
        for (const original of result.originals) {
          const existing = state.links.get(original)
          if (existing && existing.replacementSeq !== seq) {
            state.conflicts.add(original)
            state.conflicts.add(seq)
            state.conflicts.add(existing.replacementSeq)
          } else if (!existing) {
            const record = {
              originalSeq: original, replacementSeq: seq, kind: result.kind,
              markerSeq: result.markerSeq, range: result.range,
            }
            state.links.set(original, record)
            entries.push(record)
          }
        }
        if (result.kind === 'summary' && !state.summaries.has(result.markerSeq)) {
          state.summaries.set(result.markerSeq, {
            seq: result.markerSeq, replacementSeq: seq, kind: result.kind,
          })
        }
      } else if (result.reason !== 'not-replacement' && result.reason !== 'denied') {
        state.reasons.set(seq, result.reason)
      }
    }
    state.nextSeq = seq + 1
    processed++
    state.scanned++
    if (reader.stopped) { stopReason = reader.stopped; break }
    if (!reader.tick()) { stopReason = reader.stopped; break }
  }

  let complete = false
  let cursor = null
  if (state.nextSeq >= end) {
    if (!reader.stopped) {
      complete = true
      state.complete = true
      state.lastCursor = null
    } else {
      // Every event was consumed; the bound only stopped after completing it.
      complete = true
      state.complete = true
      state.lastCursor = null
    }
  } else {
    cursor = catalogCursor(state, session)
    state.lastCursor = cursor
  }
  state.complete = complete
  for (const seq of state.conflicts) {
    state.links.delete(seq)
  }
  const filteredEntries = entries.filter(entry =>
    !state.conflicts.has(entry.originalSeq) && !state.conflicts.has(entry.replacementSeq))
  return {
    status: complete ? 'complete' : stopReason === 'cancelled' ? 'cancelled' : 'partial',
    reason: complete ? null : stopReason ?? 'partial',
    cursor,
    complete,
    entries: filteredEntries,
    scanned: { events: processed, reads: reader.reads, links: state.links.size },
  }
}

export function catalogEntries(state, { offset = 0, limit } = {}) {
  if (!state || !(state.links instanceof Map) || !isCount(offset)) return []
  const all = [...state.links.values()].sort((left, right) => left.originalSeq - right.originalSeq)
  const max = limit === undefined ? all.length : isCount(limit) ? limit : 0
  return all.slice(offset, offset + max)
}

export function catalogLineage(state, seq, { maxDepth = 32 } = {}) {
  if (!state || !(state.links instanceof Map) || !isCount(seq)) {
    return { ok: false, reason: 'denied' }
  }
  const chain = []
  const seen = new Set()
  let current = seq
  const depthLimit = isPositive(maxDepth) ? maxDepth : 32
  while (state.links.has(current)) {
    if (seen.has(current) || chain.length >= depthLimit) return { ok: false, reason: 'invalid' }
    seen.add(current)
    const link = state.links.get(current)
    if (state.conflicts.has(current) || state.conflicts.has(link.replacementSeq)) {
      return { ok: false, reason: 'denied' }
    }
    chain.push(link.replacementSeq)
    current = link.replacementSeq
  }
  return { ok: true, chain, root: current }
}

export { digestText as contentDigest }
