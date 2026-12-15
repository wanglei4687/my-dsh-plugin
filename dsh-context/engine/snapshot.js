// Read-only ordered surface snapshot for N1 scoped planning.
// Nothing in this module writes to a session, appends events, or calls a model.
// It captures ordered references, balanced group boundaries, protection reasons
// and digests of visible events so a plan can be bound to an exact surface.
import { createHash } from 'node:crypto'

export const POLICY_REVISION = 'n1-scoped-plan-policy-v1'
export const SCAN_EVENTS = 4096
export const SCAN_NODES = 256
export const SURFACE_TYPES = Object.freeze([
  'system/message', 'developer/message', 'user/message', 'assistant/message', 'tool/result',
])
const SURFACE_TYPE_SET = new Set(SURFACE_TYPES)
const AMBIGUOUS_REASONS = new Set([
  'unpaired', 'ambiguous-turn', 'ambiguous-call', 'ambiguous-result', 'turn-unverified', 'unscanned',
])
const count = n => Number.isSafeInteger(n) && n >= 0

// JSON with stable key order for private digests and identity comparison.
function stableJson(value) {
  if (value === null) return 'null'
  const type = typeof value
  if (type === 'string' || type === 'boolean') return JSON.stringify(value)
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (type !== 'object') return undefined
  if (Array.isArray(value)) return '[' + value.map(item => stableJson(item) ?? 'null').join(',') + ']'
  const parts = []
  for (const key of Object.keys(value).sort()) {
    const serialized = stableJson(value[key])
    if (serialized !== undefined) parts.push(JSON.stringify(key) + ':' + serialized)
  }
  return '{' + parts.join(',') + '}'
}

// Stable identity for the current user, effective principal and approval.
export function identityKey(value) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value.trim() ? value : null
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value !== 'object') return null
  const serialized = stableJson(value)
  if (!serialized || serialized === '{}' || serialized === '[]' || serialized === 'null') return null
  return serialized
}

function countOf(value) {
  return Number.isSafeInteger(value) && value >= 0
}

// Current routed request header, with limits validated rather than guessed.
export function routeOf(session) {
  let request
  try { request = session?.requestHeader?.() } catch { return null }
  const config = request?.config
  if (!config || typeof config.provider !== 'string' || !config.provider ||
      typeof config.model !== 'string' || !config.model) return null
  if (config.maxTokens !== undefined && !countOf(config.maxTokens)) return null
  if (config.contextWindow !== undefined && !countOf(config.contextWindow)) return null
  return {
    provider: config.provider,
    model: config.model,
    ...(config.maxTokens !== undefined ? { maxTokens: config.maxTokens } : {}),
    ...(config.contextWindow !== undefined ? { contextWindow: config.contextWindow } : {}),
  }
}

export function routeKeyOf(route) {
  if (!route) return null
  return JSON.stringify([route.provider, route.model, route.maxTokens ?? null, route.contextWindow ?? null])
}

export function balancedBefore(snapshot, seq) {
  const index = snapshot?.nodes?.indexOf(seq) ?? -1
  return index >= 0 && snapshot.cuts[index] === true
}

export function balancedAfter(snapshot, seq) {
  const index = snapshot?.nodes?.indexOf(seq) ?? -1
  return index >= 0 && snapshot.cuts[index + 1] === true
}

function markerMatcher(value) {
  const set = new Set()
  let predicate = null
  if (typeof value === 'function') predicate = value
  else if (value !== null && value !== undefined && typeof value !== 'string' &&
      typeof value[Symbol.iterator] === 'function') {
    try { for (const item of value) if (count(item)) set.add(item) } catch { /* ignore bad iterable */ }
  }
  return (seq, event) => {
    if (set.has(seq)) return true
    if (predicate !== null) {
      try { if (predicate(seq, event) === true) return true } catch { /* ignore predicate */ }
    }
    return false
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

// Capture one immutable view of the visible surface. A structural problem in
// the surface or an unproven open turn yields a reason and no snapshot.
export function captureSnapshot(session, options = {}) {
  if (!session || typeof session !== 'object') return { ok: false, reason: 'invalid-session' }
  const header = session.header
  const id = session.id
  if (typeof id !== 'string' || !id || !header || !countOf(header.version) ||
      typeof header.cwd !== 'string' || (header.id !== undefined && header.id !== id))
    return { ok: false, reason: 'invalid-session' }
  const seq = session.seq
  if (!countOf(seq)) return { ok: false, reason: 'invalid-surface' }
  const surface = session.surface
  if (!surface || surface.nodes === null || surface.nodes === undefined)
    return { ok: false, reason: 'invalid-surface' }
  let raw
  try { raw = Array.from(surface.nodes) } catch { return { ok: false, reason: 'invalid-surface' } }
  const nodes = []
  const seen = new Set()
  for (const node of raw) {
    if (!countOf(node) || node >= seq || seen.has(node)) return { ok: false, reason: 'invalid-surface' }
    seen.add(node)
    nodes.push(node)
  }
  let contentGeneration = null
  let replaceGeneration = null
  if (surface.contentGeneration !== undefined) {
    if (!countOf(surface.contentGeneration)) return { ok: false, reason: 'invalid-surface' }
    contentGeneration = surface.contentGeneration
  }
  if (surface.replaceGeneration !== undefined) {
    if (!countOf(surface.replaceGeneration)) return { ok: false, reason: 'invalid-surface' }
    replaceGeneration = surface.replaceGeneration
  }

  const eventAt = value => { try { return session.eventAt(value) } catch { return undefined } }
  const isOwn = value => { try { return session.isOwnSeq(value) === true } catch { return false } }

  // Prove the owning open turn with the same bounded backward scan as the
  // existing planner. An empty surface may be reported before turn checks.
  let openTurn = null
  let turnVerified = false
  let boundaryPartial = false
  if (nodes.length > 0) {
    const lower = Math.max(0, seq - SCAN_EVENTS)
    let found = false
    for (let s = seq - 1; s >= lower; s--) {
      if (!isOwn(s)) { boundaryPartial = true; break }
      const event = eventAt(s)
      if (!event) { boundaryPartial = true; break }
      if (event.type === 'turn/end') { found = true; break }
      if (event.type === 'turn/start') {
        const turn = event.data?.turn
        if (count(turn)) { openTurn = turn; turnVerified = true }
        found = true
        break
      }
    }
    if (!found) boundaryPartial = true
    if (options.turn !== undefined) {
      if (!count(options.turn) || !turnVerified || openTurn !== options.turn)
        return { ok: false, reason: 'turn-unverified' }
    }
    if (!turnVerified || openTurn === null) return { ok: false, reason: 'turn-unverified' }
  } else if (options.turn !== undefined && !count(options.turn)) {
    return { ok: false, reason: 'turn-unverified' }
  }

  let step = 0
  if (options.step !== undefined) {
    if (!count(options.step)) return { ok: false, reason: 'invalid-step' }
    step = options.step
  } else if (openTurn !== null) {
    const lower = Math.max(0, seq - SCAN_EVENTS)
    for (let s = seq - 1; s >= lower; s--) {
      if (!isOwn(s)) break
      const event = eventAt(s)
      if (!event) break
      if (event.type === 'turn/start') break
      if (count(event.data?.step)) { step = event.data.step; break }
    }
  }

  // Completed turn numbers in log order. Only the two most recent completed
  // turns are protected; a truncated history marks coverage partial.
  const scanLower = Math.max(0, seq - SCAN_EVENTS)
  let scanPartial = scanLower > 0 || boundaryPartial
  const completedTurns = []
  for (let s = scanLower; s < seq; s++) {
    if (!isOwn(s)) { scanPartial = true; continue }
    const event = eventAt(s)
    if (!event) { scanPartial = true; continue }
    if (event.type === 'turn/end' && event.data?.reason?.kind === 'completed') {
      const turn = event.data.turn
      if (count(turn)) completedTurns.push(turn)
      else scanPartial = true
    }
  }
  const recentTurns = new Set(completedTurns.slice(-2))

  const itemFor = []
  const digests = {}
  const cuts = new Array(nodes.length + 1).fill(false)
  cuts[0] = true
  let openCalls = 0
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (!isOwn(node)) return { ok: false, reason: 'invalid-surface' }
    const event = eventAt(node)
    if (!event || !SURFACE_TYPE_SET.has(event.type)) return { ok: false, reason: 'invalid-surface' }
    const serialized = stableJson(event)
    if (serialized === undefined) return { ok: false, reason: 'invalid-surface' }
    digests[String(node)] = createHash('sha256').update(serialized).digest('hex')
    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content
      if (!Array.isArray(content)) return { ok: false, reason: 'invalid-surface' }
      let calls = 0
      for (const block of content) if (block?.type === 'tool-call') calls++
      openCalls += calls
    } else if (event.type === 'tool/result') {
      openCalls -= 1
    }
    if (openCalls < 0) return { ok: false, reason: 'invalid-surface' }
    cuts[i + 1] = openCalls === 0
    itemFor.push({ seq: node, event })
  }

  const pinMatcher = markerMatcher(options.pinnedSeqs ?? options.pinSeqs ?? options.pins)
  const approvalMatcher = markerMatcher(options.approvalSeqs ?? options.approvals)

  function nodeReasons(node, event) {
    const reasons = []
    if (event.type === 'system/message') reasons.push('system')
    if (event.type === 'developer/message') reasons.push('developer')
    if (event.type === 'user/message') reasons.push('user')
    if (event.type === 'assistant/message') {
      const content = event.data?.message?.content ?? []
      let reasoning = false
      let media = false
      const callIds = new Set()
      for (const block of content) {
        if (!block || typeof block !== 'object') { reasons.push('ambiguous-call'); continue }
        if (block.type === 'text') continue
        if (block.type === 'tool-call') {
          if (typeof block.id !== 'string' || !block.id || callIds.has(block.id)) reasons.push('ambiguous-call')
          else callIds.add(block.id)
          continue
        }
        if (block.type === 'reasoning') { reasoning = true; continue }
        if (block.type === 'image' || block.type === 'file') { media = true; continue }
        reasons.push('mixed-media')
      }
      if (reasoning) reasons.push('reasoning')
      if (media) reasons.push('opaque-media')
    }
    if (event.type === 'tool/result') {
      const message = event.data?.message
      if (event.surfaceOp?.op === 'replace') reasons.push('replaced')
      if (!message || typeof message !== 'object') {
        reasons.push('ambiguous-result')
      } else {
        if (message.redacted === true) reasons.push('redacted')
        if (event.data?.error || message.isError === true) reasons.push('failed')
        else if (message.isError !== false) reasons.push('unverified-result')
        const content = message.content
        if (!Array.isArray(content) || content.length === 0) reasons.push('non-text')
        else {
          let media = false
          let nonText = false
          for (const block of content) {
            if (!block || typeof block !== 'object') { nonText = true; continue }
            if (block.type === 'redacted') { reasons.push('redacted'); continue }
            if (block.type !== 'text') { media = true; continue }
            if (typeof block.text !== 'string') nonText = true
          }
          if (media) reasons.push('mixed-media')
          if (nonText) reasons.push('non-text')
        }
        if (typeof message.toolCallId !== 'string' || !message.toolCallId) reasons.push('unpaired')
        if (message.source?.kind !== undefined && message.source.kind !== 'tool') reasons.push('unpaired')
        if (message.source?.callId !== undefined && message.source.callId !== message.toolCallId)
          reasons.push('unpaired')
        const sources = event.sourceEventSeqs
        if (!Array.isArray(sources) || sources.length !== 1 || !count(sources[0])) reasons.push('unpaired')
        else {
          const callSeq = sources[0]
          const call = eventAt(callSeq)
          if (!isOwn(callSeq) || !call || call.type !== 'tool/call') reasons.push('unpaired')
          else {
            const callData = call.data
            const resultData = event.data
            if (typeof callData?.callId !== 'string' || callData.callId !== message.toolCallId)
              reasons.push('unpaired')
            if (!count(callData?.turn) || callData.turn !== resultData?.turn ||
                !count(callData?.step) || callData.step !== resultData?.step) reasons.push('unpaired')
            if (!count(resultData?.turn) || !count(resultData?.step)) reasons.push('ambiguous-result')
          }
        }
      }
    }
    if (event.redacted === true || event.data?.redacted === true) reasons.push('redacted')
    if (pinMatcher(node, event) || event.pinned === true || event.data?.pinned === true) reasons.push('pinned')
    if (approvalMatcher(node, event) || event.approval === true || event.data?.approval === true)
      reasons.push('approval')
    return [...new Set(reasons)]
  }

  const analysis = itemFor.map(item => ({ ...item, reasons: nodeReasons(item.seq, item.event) }))
  const recentNodeStart = Math.max(0, nodes.length - 4)
  const scanStartPos = Math.max(0, nodes.length - SCAN_NODES)

  function parseGroup(startPos, endPos, closed) {
    const seqs = nodes.slice(startPos, endPos + 1)
    const items = analysis.slice(startPos, endPos + 1)
    const reasons = new Set()
    const resultSeqs = []
    const assistantCalls = new Map()
    const turns = new Set()
    let hasToolCall = false
    if (!closed) reasons.add('active-work')
    if (startPos < scanStartPos) reasons.add('unscanned')
    if (endPos >= recentNodeStart) reasons.add('recent-node')
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      for (const reason of item.reasons) reasons.add(reason)
      if (item.event.type === 'tool/result') {
        resultSeqs.push(item.seq)
        if (count(item.event.data?.turn)) turns.add(item.event.data.turn)
      } else if (item.event.type === 'assistant/message') {
        const data = item.event.data
        if (count(data?.turn)) turns.add(data.turn)
        const content = data?.message?.content ?? []
        for (const block of content) {
          if (block?.type !== 'tool-call') continue
          hasToolCall = true
          if (typeof block.id !== 'string' || !block.id) { reasons.add('ambiguous-call'); continue }
          if (assistantCalls.has(block.id)) { reasons.add('ambiguous-call'); continue }
          assistantCalls.set(block.id, { turn: data?.turn, step: data?.step })
        }
      } else if (item.event.type === 'system/message' || item.event.type === 'developer/message') {
        if (count(item.event.data?.turn)) turns.add(item.event.data.turn)
      }
    }
    if (resultSeqs.length === 0) reasons.add('non-tool')
    if (resultSeqs.length > 0 || hasToolCall) {
      const resultIds = new Set()
      for (const item of items) {
        if (item.event.type !== 'tool/result') continue
        const data = item.event.data
        const message = data?.message
        const resultId = message?.toolCallId
        if (typeof resultId !== 'string' || !resultId) { reasons.add('unpaired'); continue }
        if (resultIds.has(resultId)) { reasons.add('unpaired'); continue }
        resultIds.add(resultId)
        const assistantCall = assistantCalls.get(resultId)
        if (!assistantCall) { reasons.add('unpaired'); continue }
        if (assistantCall.turn !== data?.turn || assistantCall.step !== data?.step)
          reasons.add('unpaired')
      }
      for (const id of assistantCalls.keys()) if (!resultIds.has(id)) reasons.add('unpaired')
      if (resultIds.size !== assistantCalls.size) reasons.add('unpaired')
    }
    if (turns.size > 1) reasons.add('ambiguous-turn')
    const groupTurn = turns.size === 1 ? [...turns][0] : null
    for (const item of items) {
      const turn = item.event.data?.turn
      if (!count(turn)) continue
      if (openTurn !== null && turn === openTurn) reasons.add('open-turn')
      if (recentTurns.has(turn)) reasons.add('recent-turn')
    }
    const eligible = closed && startPos >= scanStartPos && reasons.size === 0 && resultSeqs.length > 0
    return {
      startPos,
      endPos,
      startSeq: nodes[startPos],
      endSeq: nodes[endPos],
      seqs,
      resultSeqs,
      closed,
      scanned: startPos >= scanStartPos,
      eligible,
      protected: !eligible,
      reasons: [...reasons],
      turn: groupTurn,
    }
  }

  const groups = []
  let groupStart = 0
  for (let i = 0; i < nodes.length; i++) {
    if (!cuts[i + 1]) continue
    groups.push(parseGroup(groupStart, i, true))
    groupStart = i + 1
  }
  if (groupStart < nodes.length) groups.push(parseGroup(groupStart, nodes.length - 1, false))

  let partial = scanPartial || nodes.length > SCAN_NODES
  for (const group of groups) {
    if (!group.eligible && group.reasons.some(reason => AMBIGUOUS_REASONS.has(reason))) partial = true
  }
  // Counts describe visible nodes: eligibleCount is eligible tool results,
  // protectedCount is every visible node in a non-eligible group.
  const eligibleSeqs = []
  const protectedSeqs = []
  for (const group of groups) {
    if (group.eligible) eligibleSeqs.push(...group.resultSeqs)
    else protectedSeqs.push(...group.seqs)
  }

  const policyRevision = typeof options.policyRevision === 'string' && options.policyRevision
    ? options.policyRevision : POLICY_REVISION
  const currentUser = identityKey(options.currentUser)
  const principal = identityKey(options.principal) ?? currentUser
  const approval = identityKey(options.approval)
  const profile = identityKey(options.profile)
  const route = routeOf(session)

  return Object.freeze({
    ok: true,
    snapshot: deepFreeze({
      session: { id, version: header.version, cwd: header.cwd },
      profile,
      route,
      routeKey: routeKeyOf(route),
      seq,
      contentGeneration,
      replaceGeneration,
      turn: openTurn,
      step,
      turnVerified,
      policyRevision,
      currentUser,
      principal,
      approval,
      delegatedChild: options.delegatedChild === true,
      nodes,
      cuts,
      groups,
      eligibleSeqs,
      protectedSeqs,
      digests,
      eligibleCount: eligibleSeqs.length,
      protectedCount: protectedSeqs.length,
      coverage: { partial, basis: 'ordered-surface' },
    }),
  })
}
