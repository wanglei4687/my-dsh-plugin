// Bounded, local-only keyword search over authorized Context evidence.
//
// Search reads visible surface messages, validated summaries and retained
// originals from the owning session only. It never calls a provider, falls back
// to another session or exposes text for an out-of-scope reference.
import { createHash } from 'node:crypto'
import {
  DEFAULT_BOUNDS, MAX_BOUNDS, normalizeBounds, sessionScope, sameScope, scopeKey,
  sessionGeneration, encodeCursor, decodeCursor, validateReplacement, eventText,
  resolveOriginal, contentDigest,
} from './catalog.js'

const isCount = value => Number.isSafeInteger(value) && value >= 0

export const DEFAULT_SEARCH_BOUNDS = DEFAULT_BOUNDS
export const SEARCH_BOUNDS = DEFAULT_BOUNDS

export function normalizeSearchBounds(input) {
  return normalizeBounds(input)
}

const MAX_QUERY = 512

export function parseQuery(query) {
  if (typeof query !== 'string') return null
  const raw = query.trim()
  if (!raw || raw.length > MAX_QUERY) return null
  const terms = raw.split(/\s+/).filter(Boolean)
  if (!terms.length || terms.length > 16) return null
  return {
    raw, terms,
    digest: createHash('sha256').update(raw).digest('base64url'),
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function scoreText(text, terms) {
  if (typeof text !== 'string' || !Array.isArray(terms) || !terms.length) {
    return { matched: false, score: 0, index: -1 }
  }
  let score = 0
  let firstIndex = -1
  for (const term of terms) {
    if (typeof term !== 'string' || !term) return { matched: false, score: 0, index: -1 }
    let pattern
    try { pattern = new RegExp(escapeRegExp(term), 'giu') } catch {
      return { matched: false, score: 0, index: -1 }
    }
    let count = 0
    let termIndex = -1
    let match
    while ((match = pattern.exec(text)) !== null) {
      if (!match[0].length) { pattern.lastIndex++; continue }
      count++
      if (termIndex < 0) termIndex = match.index
      if (count >= 512) break
    }
    if (!count) return { matched: false, score: 0, index: -1 }
    score += count
    if (firstIndex < 0 || termIndex < firstIndex) firstIndex = termIndex
  }
  return { matched: true, score, index: firstIndex }
}

function isHighSurrogate(code) {
  return code >= 0xD800 && code <= 0xDBFF
}

function isLowSurrogate(code) {
  return code >= 0xDC00 && code <= 0xDFFF
}

// Slice around the match without splitting a surrogate pair. Ellipses make
// truncation explicit and stay within the recorded UTF-16 unit budget.
export function boundedExcerpt(text, index, maxUnits) {
  if (typeof text !== 'string' || !Number.isSafeInteger(maxUnits) || maxUnits <= 0) return ''
  if (text.length <= maxUnits) return text
  if (maxUnits <= 2) {
    let tinyEnd = Math.min(text.length, maxUnits)
    if (tinyEnd > 0 && isHighSurrogate(text.charCodeAt(tinyEnd - 1))) tinyEnd--
    return text.slice(0, tinyEnd)
  }
  const center = isCount(index) ? index : 0
  const window = maxUnits - 2
  let start = Math.max(0, center - Math.floor(window / 2))
  let end = Math.min(text.length, start + window)
  if (start > 0 && isLowSurrogate(text.charCodeAt(start))) start--
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end--
  let suffix = end < text.length ? '…' : ''
  let prefix = start > 0 ? '…' : ''
  let total = prefix.length + (end - start) + suffix.length
  while (total > maxUnits && end > start) {
    if (end - start > 1 && isHighSurrogate(text.charCodeAt(end - 1))) end--
    end--
    if (end > start && isHighSurrogate(text.charCodeAt(end - 1))) end--
    suffix = end < text.length ? '…' : ''
    total = prefix.length + (end - start) + suffix.length
  }
  return prefix + text.slice(start, end) + suffix
}

function hashSurface(session, scope, nodes, generation, head) {
  const hash = createHash('sha256')
  hash.update(scopeKey(scope) || '')
  hash.update('|')
  hash.update(String(generation))
  hash.update('|')
  hash.update(String(head))
  hash.update('|')
  for (const seq of nodes) {
    hash.update(String(seq))
    hash.update(',')
  }
  return hash.digest('base64url').slice(0, 32)
}

function nowDefault() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now() : Date.now()
}

function emptyResponse(reason, extra = {}) {
  return { available: false, reason, results: [], next: null, ...extra }
}

function readerFor(session, { bounds, signal, now, started }) {
  let reads = 0
  let stopped = null
  if (signal?.aborted) stopped = 'cancelled'
  function tick() {
    if (stopped) return false
    if (signal?.aborted) { stopped = 'cancelled'; return false }
    try {
      if (now() - started > bounds.timeMs) { stopped = 'time'; return false }
    } catch { stopped = 'time'; return false }
    if (reads >= bounds.events) { stopped = 'events'; return false }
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
  return { eventAt, own, tick, get reads() { return reads }, get stopped() { return stopped } }
}

function encodeBookmark(scope, seq, text) {
  if (!scope || !isCount(seq) || typeof text !== 'string') return null
  return encodeCursor({
    v: 1, kind: 'ref', scope: scopeKey(scope), seq, digest: contentDigest(text),
  })
}

export function encodeReference(session, seq, text) {
  const scope = sessionScope(session)
  if (!scope) return null
  return encodeBookmark(scope, seq, text)
}

function serializeState(state) {
  return {
    anchorIndex: state.anchorIndex,
    stack: state.stack.map(item => [item.seq, item.role]),
    seen: [...state.seen],
    links: [...state.links.entries()],
    conflicts: [...state.conflicts],
  }
}

function stateSize(state) {
  return state.stack.length + state.seen.size + state.links.size + state.conflicts.size
}

function encodeSearchCursor(state, context) {
  return encodeCursor({
    v: 1, kind: 'search',
    scope: context.scope, generation: context.generation, head: context.head,
    surface: context.surface, query: context.queryDigest,
    ...serializeState(state),
  })
}

function isSeqArray(value) {
  return Array.isArray(value) && value.length <= MAX_BOUNDS.memory * 2 &&
    value.every(item => isCount(item))
}

function isPairArray(value) {
  return Array.isArray(value) && value.length <= MAX_BOUNDS.memory * 2 &&
    value.every(pair => Array.isArray(pair) && pair.length === 2 &&
      isCount(pair[0]) && isCount(pair[1]))
}

function decodeSearchCursor(token, context) {
  const payload = decodeCursor(token)
  if (!payload) return { ok: false, reason: 'denied' }
  if (payload.v !== 1 || payload.kind !== 'search') return { ok: false, reason: 'denied' }
  if (payload.scope !== context.scope) return { ok: false, reason: 'foreign' }
  if (payload.query !== context.queryDigest) return { ok: false, reason: 'stale' }
  if (payload.generation !== context.generation ||
      payload.head !== context.head || payload.surface !== context.surface) {
    return { ok: false, reason: 'stale' }
  }
  if (!isCount(payload.anchorIndex) ||
      !Array.isArray(payload.stack) || payload.stack.length > MAX_BOUNDS.memory * 2 ||
      !isSeqArray(payload.seen) || !isPairArray(payload.links) || !isSeqArray(payload.conflicts)) {
    return { ok: false, reason: 'denied' }
  }
  const stack = []
  for (const item of payload.stack) {
    if (!Array.isArray(item) || item.length !== 2 || !isCount(item[0]) ||
        !['original', 'marker'].includes(item[1])) {
      return { ok: false, reason: 'denied' }
    }
    stack.push({ seq: item[0], role: item[1] })
  }
  const state = {
    anchorIndex: payload.anchorIndex,
    stack,
    seen: new Set(payload.seen),
    links: new Map(payload.links),
    conflicts: new Set(payload.conflicts),
  }
  if (stateSize(state) > MAX_BOUNDS.memory * 2) return { ok: false, reason: 'denied' }
  return { ok: true, state }
}

// Main scoped search. The traversal is resumable through an opaque cursor bound
// to the session scope, content generation, log head, visible surface and query.
export function search(session, options = {}) {
  const scope = sessionScope(session)
  if (!scope) return emptyResponse('denied')
  if (options.expectedScope !== undefined && !sameScope(scope, options.expectedScope)) {
    return emptyResponse('foreign')
  }
  const query = parseQuery(options.query)
  if (!query) return emptyResponse('invalid-query')
  const nodes = Array.isArray(session.surface?.nodes) ? Array.from(session.surface.nodes) : null
  if (!nodes) return emptyResponse('denied')
  let head
  try { head = session.seq } catch { head = 0 }
  if (!isCount(head)) return emptyResponse('denied')
  const generation = sessionGeneration(session)
  const context = {
    scope: scopeKey(scope), generation, head,
    surface: hashSurface(session, scope, nodes, generation, head),
    queryDigest: query.digest,
  }
  let state
  if (options.cursor !== undefined) {
    if (typeof options.cursor !== 'string') return emptyResponse('denied')
    const decoded = decodeSearchCursor(options.cursor, context)
    if (!decoded.ok) return emptyResponse(decoded.reason)
    state = decoded.state
  } else {
    state = { anchorIndex: 0, stack: [], seen: new Set(), links: new Map(), conflicts: new Set() }
  }
  const bounds = normalizeBounds(options.bounds)
  if (isCount(options.limit) && options.limit > 0) {
    bounds.results = Math.min(options.limit, MAX_BOUNDS.results)
  }
  const signal = options.signal
  const now = typeof options.now === 'function' ? options.now : nowDefault
  let started
  try { started = now() } catch { started = 0 }
  const reader = readerFor(session, { bounds, signal, now, started })
  const results = []
  const reasons = { deleted: 0, redacted: 0, unsupported: 0, denied: 0, invalid: 0 }
  let workUsed = 0
  let anchorsExamined = 0
  let stopReason = null
  let complete = false

  function noteReason(reason) {
    if (reason === 'deleted') reasons.deleted++
    else if (reason === 'redacted') reasons.redacted++
    else if (reason === 'unsupported' || reason === 'empty') reasons.unsupported++
    else if (reason === 'denied') reasons.denied++
    else if (reason === 'invalid' || reason === 'partial') reasons.invalid++
  }

  while (true) {
    if (reader.stopped) { stopReason = reader.stopped; break }
    if (!reader.tick()) { stopReason = reader.stopped; break }
    const hasAnchor = state.anchorIndex < nodes.length
    const hasPending = state.stack.length > 0
    if (!hasAnchor && !hasPending) { complete = true; break }
    if (hasAnchor && anchorsExamined >= bounds.index) { stopReason = 'index'; break }
    if (workUsed >= bounds.work) { stopReason = 'work'; break }

    const isAnchor = hasAnchor
    let seq
    let role
    let currentItem = null
    if (isAnchor) {
      seq = nodes[state.anchorIndex]
      role = 'anchor'
    } else {
      currentItem = state.stack[state.stack.length - 1]
      seq = currentItem.seq
      role = currentItem.role
    }
    if (!isCount(seq)) {
      if (isAnchor) state.anchorIndex++
      else state.stack.pop()
      continue
    }
    if (!reader.own(seq)) {
      if (isAnchor) { state.anchorIndex++; anchorsExamined++; workUsed++ }
      else state.stack.pop()
      continue
    }
    if (role !== 'anchor' && state.conflicts.has(seq)) {
      state.stack.pop()
      continue
    }
    const event = reader.eventAt(seq)
    if (reader.stopped) { stopReason = reader.stopped; break }
    if (!event || typeof event !== 'object') {
      noteReason('deleted')
      if (isAnchor) { state.anchorIndex++; anchorsExamined++; workUsed++ }
      else state.stack.pop()
      continue
    }

    const replacementLike = event.surfaceOp?.op === 'replace'
    let expansion = null
    if (replacementLike) {
      const result = validateReplacement({
        replacement: event, seq, eventAt: reader.eventAt, isOwnSeq: reader.own,
      })
      if (reader.stopped) { stopReason = reader.stopped; break }
      if (result.ok) expansion = result
      else if (role !== 'anchor' || result.reason !== 'not-replacement') noteReason(result.reason)
    }
    if (role === 'original' && replacementLike && !expansion) {
      // A replaced event whose lineage is invalid or missing is not exposed as
      // an original (and never falls back to a raw read).
      if (isAnchor) state.anchorIndex++
      else state.stack.pop()
      continue
    }

    let textResult = null
    let match = null
    const shouldEmit = role === 'anchor' || role === 'marker' || (role === 'original' && !replacementLike)
    if (shouldEmit) {
      textResult = eventText(session, event)
      if (!textResult.ok) {
        noteReason(textResult.reason)
      } else {
        const scored = scoreText(textResult.text, query.terms)
        if (scored.matched) {
          const bookmark = encodeBookmark(scope, seq, textResult.text)
          const kind = role === 'anchor' ? 'visible' : role === 'marker' ? 'summary' : 'original'
          match = {
            seq, kind, score: scored.score,
            excerpt: boundedExcerpt(textResult.text, scored.index, bounds.excerpt),
            bookmark,
          }
        }
      }
    }
    if (reader.stopped) { stopReason = reader.stopped; break }
    if (!reader.tick()) { stopReason = reader.stopped; break }

    const nextSeen = new Set(state.seen)
    nextSeen.add(seq)
    const nextLinks = new Map(state.links)
    const nextConflicts = new Set(state.conflicts)
    const children = []
    if (expansion) {
      for (const original of expansion.originals) {
        const existing = nextLinks.get(original)
        if (existing !== undefined && existing !== seq) {
          nextConflicts.add(original)
          nextConflicts.add(seq)
          nextConflicts.add(existing)
        } else if (existing === undefined) {
          nextLinks.set(original, seq)
        }
      }
      if (expansion.kind === 'summary' && !nextSeen.has(expansion.markerSeq)) {
        nextSeen.add(expansion.markerSeq)
        children.push({ seq: expansion.markerSeq, role: 'marker' })
      }
      for (const original of expansion.originals) {
        if (nextConflicts.has(original)) continue
        if (!nextSeen.has(original)) {
          nextSeen.add(original)
          children.push({ seq: original, role: 'original' })
        }
      }
    }
    const popCount = isAnchor ? 0 : 1
    const prospectiveStack = state.stack.length - popCount + children.length
    const prospectiveSize = prospectiveStack + nextSeen.size + nextLinks.size + nextConflicts.size
    if (prospectiveSize > bounds.memory) {
      stopReason = 'memory'
      break
    }
    if (isAnchor) {
      state.anchorIndex++
      anchorsExamined++
    } else {
      state.stack.pop()
    }
    workUsed++
    state.seen = nextSeen
    state.links = nextLinks
    state.conflicts = nextConflicts
    for (const child of children) state.stack.push(child)
    if (match) results.push(match)
    if (results.length >= bounds.results && (state.anchorIndex < nodes.length || state.stack.length > 0)) {
      stopReason = 'results'
      break
    }
  }

  const filtered = []
  const seenResults = new Set()
  for (const result of results) {
    if (state.conflicts.has(result.seq)) continue
    if (seenResults.has(result.seq)) continue
    seenResults.add(result.seq)
    filtered.push(result)
  }
  filtered.sort((left, right) => right.score - left.score || right.seq - left.seq)
  const stopped = reader.stopped
  const status = complete ? 'complete' : stopped === 'cancelled' ? 'cancelled' : 'partial'
  const reason = complete ? null : stopped === 'cancelled' ? 'cancelled' : stopReason ?? 'partial'
  let next = null
  if (!complete) {
    next = encodeSearchCursor(state, context)
  }
  return {
    available: true,
    status,
    reason,
    partial: !complete,
    results: filtered,
    next,
    scanned: { anchors: anchorsExamined, items: workUsed, events: reader.reads },
    reasons,
  }
}

// Resolve one reference (legacy sequence or opaque bookmark) to a single
// authorized original. The authoritative payload is fetched through the
// injected exact reader (native session-query when available, the owned legacy
// eventAt otherwise). Failures carry only a bounded reason and no content.
export async function resolveReference(session, reference, options = {}) {
  const scope = sessionScope(session)
  if (!scope) return { available: false, reason: 'denied' }
  if (options.expectedScope !== undefined && !sameScope(scope, options.expectedScope)) {
    return { available: false, reason: 'foreign' }
  }
  let seq
  let bookmark
  if (typeof reference === 'number') {
    seq = reference
  } else if (typeof reference === 'string') {
    bookmark = reference
  } else if (reference && typeof reference === 'object') {
    seq = reference.seq
    bookmark = reference.bookmark
  } else {
    return { available: false, reason: 'denied' }
  }
  let expectedDigest = null
  if (bookmark !== undefined) {
    if (typeof bookmark !== 'string') return { available: false, reason: 'denied' }
    const payload = decodeCursor(bookmark)
    if (!payload) return { available: false, reason: 'denied' }
    if (payload.v !== 1 || payload.kind !== 'ref') return { available: false, reason: 'denied' }
    if (payload.scope !== scopeKey(scope)) return { available: false, reason: 'foreign' }
    if (!isCount(payload.seq) || typeof payload.digest !== 'string') {
      return { available: false, reason: 'denied' }
    }
    if (seq !== undefined && seq !== payload.seq) return { available: false, reason: 'stale' }
    seq = payload.seq
    expectedDigest = payload.digest
  }
  if (!isCount(seq)) return { available: false, reason: 'denied' }
  const resolved = resolveOriginal(session, seq, {
    expectedScope: scope, bounds: options.bounds, signal: options.signal, now: options.now,
  })
  if (!resolved.available) return { available: false, reason: resolved.reason }
  let event
  if (typeof options.exactReader === 'function') {
    const read = await options.exactReader(seq, options.signal)
    if (!read?.ok || !read.event || typeof read.event !== 'object') {
      return { available: false, reason: read?.reason ?? 'deleted' }
    }
    event = read.event
  } else {
    let raw
    try { raw = session.eventAt(seq) } catch { raw = undefined }
    if (!raw || typeof raw !== 'object') return { available: false, reason: 'deleted' }
    event = raw
  }
  const textResult = eventText(session, event)
  if (!textResult.ok) return { available: false, reason: textResult.reason }
  if (expectedDigest !== null && contentDigest(textResult.text) !== expectedDigest) {
    return { available: false, reason: 'stale' }
  }
  return {
    available: true, seq, kind: 'original', text: textResult.text,
    event, record: resolved.record,
  }
}

export { encodeBookmark }
