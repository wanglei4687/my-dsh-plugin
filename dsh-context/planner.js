const valid = n => Number.isSafeInteger(n) && n >= 0

export function pressureBand(tokens,budget) {
  const r = tokens / budget
  return r >= .9 ? 'critical' : r >= .8 ? 'high' : r >= .7 ? 'elevated' : r >= .5 ? 'normal' : 'healthy'
}

// Only fully observed, closed turns can contribute candidates. An incomplete
// parallel batch protects the entire turn, including its successful siblings.
function closedResults(session, turn) {
  const end = session.seq
  if (!valid(end) || !valid(turn)) return null
  const start = Math.max(0, end - 4096)
  const completed = []
  let active, partial = start > 0
  for (let seq=start; seq<end; seq++) {
    if (!session.isOwnSeq(seq)) { active = null; partial = true; continue }
    const event = session.eventAt(seq)
    if (!event) { active = null; partial = true; continue }
    const d = event.data
    if (event.type === 'turn/start') {
      active = { turn:d.turn, calls:new Map(), ids:new Set(), results:[], unsafe:!valid(d.turn) }
    } else if (active && event.type === 'turn/end') {
      if (active.turn === d.turn && d.reason?.kind === 'completed') {
        completed.push(active.unsafe || active.calls.size ? [] : active.results)
      }
      active = null
    } else if (active && event.type === 'tool/call') {
      if (d.turn !== active.turn || !valid(d.step) || typeof d.callId !== 'string' ||
          !d.callId || active.ids.has(d.callId)) active.unsafe = true
      active.ids.add(d.callId)
      active.calls.set(seq,d)
    } else if (active && event.type === 'tool/result' && event.surfaceOp?.op !== 'replace') {
      const source = event.sourceEventSeqs
      const call = Array.isArray(source) && source.length === 1 && active.calls.get(source[0])
      if (!call || d.turn !== active.turn || d.step !== call.step ||
          d.message?.toolCallId !== call.callId || d.message.isError !== false || d.error) {
        active.unsafe = true
      } else {
        active.calls.delete(source[0])
        active.results.push(seq)
      }
    }
  }
  if (active?.turn !== turn || session.seq !== end) return null
  return { ids:new Set(completed.slice(0,-2).flat()), partial }
}

// Only predict savings for older, owned, successful text results. The native
// whole-surface executor cannot enforce this subset and must never run here.
export function plan(session,pruner,meter,turn) {
  if (typeof pruner?.pruneContent !== 'function' || !session.surface?.nodes) return null
  const closed = closedResults(session,turn)
  if (!closed) return null
  const nodes = Array.from(session.surface.nodes)
  const candidates = []
  let savings = 0, chars = 0, partial = closed.partial || nodes.length > 256
  for (const seq of nodes.slice(-256,-4)) {
    if (!closed.ids.has(seq) || !session.isOwnSeq(seq)) continue
    const event = session.eventAt(seq)
    if (event?.type !== 'tool/result' || event.data?.error || event.surfaceOp?.op === 'replace') continue
    const m = session.deriveEventMessage(event)
    if (m?.isError !== false || m.toolCallId !== event.data.message.toolCallId || !m.content?.every(b=>b.type === 'text' && typeof b.text === 'string')) continue
    chars += m.content.reduce((n,b)=>n+b.text.length,0)
    if (chars > 500000) { partial = true; break }
    const content = pruner.pruneContent(m.content)
    if (!Array.isArray(content) || !content.length || !content.every(b=>b?.type === 'text' && typeof b.text === 'string')) continue
    const before = meter.estimateMessage(m), after = meter.estimateMessage({...m,content})
    if (!valid(before) || !valid(after) || before <= after || !valid(savings+before-after)) continue
    candidates.push(seq)
    savings += before-after
    if (candidates.length === 32) { partial = true; break }
  }
  return { candidates, estimatedSavings:savings, partial }
}

// Reconstruct links only while the corresponding replacement remains visible.
// Source references alone are insufficient evidence of a native prune.
function* recoveryPairs(session, nodes) {
  for (const seq of nodes) {
    if (!valid(seq) || seq < 2 || !session.isOwnSeq(seq) || !session.isOwnSeq(seq-1)) continue
    const event = session.eventAt(seq)
    if (event?.type !== 'tool/result' || event.surfaceOp?.op !== 'replace' || event.sourceEventSeqs?.length !== 1) continue
    const id = event.sourceEventSeqs[0]
    if (!valid(id) || id >= seq-1 || !session.isOwnSeq(id)) continue
    if (event.surfaceOp.startSeq !== id || event.surfaceOp.endSeq !== id) continue
    const marker = session.eventAt(seq-1)
    if (marker?.type !== 'compaction/prune' || marker.data?.shadowedRange?.start !== id ||
        marker.data.shadowedRange.end !== id || marker.data.shadowedSeqs?.length !== 1 ||
        marker.data.shadowedSeqs[0] !== id) continue
    const original = session.eventAt(id)
    const call = original?.data?.message?.toolCallId
    if (original?.type === 'tool/result' && call && call === event.data?.message?.toolCallId)
      yield {id, original, replacement:event}
  }
}

export function recoveryIds(session) {
  return new Set(Array.from(recoveryPairs(session,session.surface.nodes),pair=>pair.id))
}

// This is the current meter applied to real, visible host replacements. Preview
// candidates and unrelated changes to the session never enter the calculation.
export function replacementUsage(session,estimate) {
  const nodes = session.surface.nodes
  const seen = new Set()
  let before=0, after=0, pairs=0, chars=0, partial=nodes.length>256
  for (const pair of recoveryPairs(session,nodes.slice(-256))) {
    if (seen.has(pair.id)) { partial=true; continue }
    if (seen.size >= 32) { partial=true; break }
    seen.add(pair.id)
    const messages = [pair.original,pair.replacement].map(e=>session.deriveEventMessage(e))
    if (!messages.every(m=>Array.isArray(m?.content) &&
        m.content.every(b=>b?.type==='text' && typeof b.text==='string'))) {
      partial=true
      continue
    }
    for (const m of messages) for (const b of m.content) chars += b.text.length
    if (chars>500000) { partial=true; break }
    const [a,b] = messages.map(estimate)
    if (!valid(a) || !valid(b) || !valid(before+a) || !valid(after+b)) { partial=true; continue }
    before+=a
    after+=b
    pairs++
  }
  return {pairs,partial,reductionTokens:pairs ? before-after : null}
}

// The DSH log reader rejects replacement tool results outside an open turn.
// Use a bounded scan and decline mutation if the boundary cannot be proved.
export function ownsOpenTurn(session, turn) {
  if (!valid(turn) || !valid(session.seq)) return false
  const lower = Math.max(0, session.seq - 4096)
  for (let seq = session.seq - 1; seq >= lower; seq--) {
    if (!session.isOwnSeq(seq)) return false
    const event = session.eventAt(seq)
    if (!event || event.type === 'turn/end') return false
    if (event.type === 'turn/start') return event.data?.turn === turn
  }
  return false
}
