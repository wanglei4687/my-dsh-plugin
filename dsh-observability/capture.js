import { reasonOf, mergeFailure } from './reliability.js'
import { classifyModelAttempt, modelFailure, modelAttemptKey, attemptIdKey } from './model-attempt.js'
// Only objects constructed here may cross the writer boundary.
import { createHash, randomUUID } from 'node:crypto'

export function identifier(value, model = false) {
  if (typeof value !== 'string' || value.length > 180) return undefined
  const pattern = model ? /^[\w.@:+-]+(?:\/[\w.@:+-]+)*$/ : /^[\w.@:+-]+$/
  return pattern.test(value) && !value.split('/').some(part => part === '..') ? value : undefined
}
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : undefined
const routeTag = /^\[route-([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})\](?:\s|$)/i
const turnStates = new Set(['completed', 'aborted', 'interrupted', 'error', 'max-tokens', 'blocked', 'forked'])
const callHistoryLimit = 512
// Bounded, lazily allocated retirement filter: 4096 words = 131072 bits
// (16 KiB), three deterministic SHA-256 positions per call ID. Set bits are
// never cleared for the lifetime of a capture state; no timers or scans.
const retiredWords = 4096
const retiredBits = retiredWords * 32
function retirementBits(call) {
  const digest = createHash('sha256').update(call).digest()
  return [digest.readUInt32BE(0), digest.readUInt32BE(4), digest.readUInt32BE(8)].map(n => n % retiredBits)
}
function retireCall(s, call) {
  const words = s.retiredCalls ?? (s.retiredCalls = new Uint32Array(retiredWords))
  for (const bit of retirementBits(call)) words[bit >>> 5] |= 1 << (bit & 31)
}
// A known retired ID always matches. A fresh ID can only collide with bits set
// by other retired IDs, which conservatively treats it as ambiguous: the hook
// is dropped and the existing unknown counter records the incomplete evidence.
function isRetiredCall(s, call) {
  const words = s.retiredCalls
  if (!words) return false
  return retirementBits(call).every(bit => (words[bit >>> 5] & (1 << (bit & 31))) !== 0)
}
// The tools/result hook has no turn or step of its own. Keep a bounded record
// of calls observed in the session log so a hook can only join the call it
// actually identifies; elapsed time or whatever step is current cannot do so.
// Evicted call IDs stay marked in the bounded filter as ambiguous: a later
// call reusing one cannot inherit an old hook, while a fresh ID still links
// unless all three of its filter bits were set by other retired IDs.
function rememberCall(s, version, call, turn, step, name) {
  if (version == null || turn == null || step == null) return
  const history = s.toolHistory ?? (s.toolHistory = [])
  const found = history.find(row => row.version === version && row.call === call && row.turn === turn && row.step === step)
  if (found) {
    if (found.name == null && name != null) found.name = name
    return
  }
  history.push({ version, call, turn, step, name })
  if (history.length > callHistoryLimit) {
    for (const row of history.splice(0, history.length - callHistoryLimit)) retireCall(s, row.call)
  }
}
function linkedCall(s, version, call, name, counters) {
  if (version == null || name == null || !s.toolHistory?.length) return
  let match
  for (const row of s.toolHistory) {
    if (row.call !== call) continue
    if (match) return
    match = row
  }
  // A hook carries no turn, step or sequence. Only one retained call of this
  // ID, in this session version, with the executed tool name can own it.
  if (!match || match.version !== version || match.name !== name) return
  if (isRetiredCall(s, call)) {
    counters.unknown = (counters.unknown ?? 0) + 1
    return
  }
  return match
}
function failure(facts) {
  return modelFailure(facts)
}

function pair(value) {
  return { provider: identifier(value?.provider), model: identifier(value?.model, true) }
}
const usageFields = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
function usageOf(raw) {
  if (raw == null) return undefined
  const usage = {}
  for (const k of usageFields) {
    if (count(raw[k]) !== undefined) usage[k] = raw[k]
  }
  if (usage.inputTokens === undefined && usage.outputTokens === undefined && usage.totalTokens === undefined) return undefined
  return usage
}
// Merge top-level usage with the single most-recent stream snapshot. Top-level
// fields win; conflicting fields are recorded; total is derived (and flagged)
// only once both inputs and outputs are known after the merge.
function mergeUsage(top, snap) {
  if (!top && !snap) return undefined
  const usage = {}
  const conflict = []
  for (const k of usageFields) {
    if (top?.[k] !== undefined) {
      usage[k] = top[k]
      if (snap?.[k] !== undefined && snap[k] !== top[k]) conflict.push(k)
    } else if (snap?.[k] !== undefined) {
      usage[k] = snap[k]
    }
  }
  if (conflict.length) usage.conflict = conflict
  if (usage.totalTokens === undefined && usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
    usage.totalTokens = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    usage.totalEstimated = true
  }
  return usage
}
// The host has no standardized monetary field. Accept only an explicitly
// denominated charge when a provider supplies the extension on usage.
function chargeOf(rawCost) {
  return Number.isFinite(rawCost?.amount) && rawCost.amount >= 0 && /^[A-Z]{3}$/.test(rawCost.currency ?? '')
    ? { amount: rawCost.amount, currency: rawCost.currency, source: 'provider' } : undefined
}
function settle(data, type, live, requested) {
  const top = usageOf(data.usage)
  let cost = chargeOf(data.usage?.cost), snap
  const stream = Array.isArray(data.stream) ? data.stream : []
  for (let i = stream.length - 1; i >= 0 && (snap === undefined || cost === undefined); --i) {
    const chunk = stream[i].chunk
    if (chunk?.type === 'usage') {
      if (snap === undefined) snap = usageOf(chunk.usage)
      if (cost === undefined) cost = chargeOf(chunk.usage?.cost)
    }
  }
  const usage = mergeUsage(top, snap)
  const firstChunkAt = count(stream[0]?.time ?? stream[0]?.time0)
  // User-visible text starts at the first non-empty text delta, not at the
  // first stream chunk: a tool-only response can have a chunk and no text.
  let firstVisibleAt
  for (const item of stream) {
    const text = item?.chunk?.type === 'text-delta' ? item.chunk.text : undefined
    if (typeof text === 'string' && text.trim().length > 0) {
      firstVisibleAt = count(item.time ?? item.time0)
      break
    }
  }
  const started = live?.start
  // A missing message source is missing evidence: leave it blank instead of
  // persisting an empty pair that would look like an answer.
  const source = type === 'assistant/message' ? pair(data.message?.source) : undefined
  const reported = source?.provider || source?.model ? source : undefined
  const classification = classifyModelAttempt(type, data)
  return { status: classification.sessionStatus, start: started,
    firstChunkMs: started != null && firstChunkAt >= started ? firstChunkAt - started : undefined,
    firstVisibleTextMs: started != null && firstVisibleAt >= started ? firstVisibleAt - started : undefined,
    requested, reported, usage, cost, failure: classification.failure }
}

// Compare signatures only in memory. A terminal result must precede the
// next start. An overlapping call cannot be the retry of a pending one.
function trackFailures(s,e,id,signature,patch) {
  if (!s.calls || s.trackedTurn !== e.data.turn || e.seq <= s.toolSeq) return
  s.toolSeq = e.seq
  if (e.type === 'tool/call') {
    if (!signature) return
    if (s.calls.size >= 128) {
      patch.expiredRuns = [...s.failures.values()].filter(run => run.count >= 2).map(run => run.first)
      s.calls.clear()
      s.failures.clear()
    }
    const overlap = [...s.calls.values()].some(call => call.signature === signature)
    if (overlap) {
      const run = s.failures.get(signature)
      if (run?.count >= 2) patch.expiredRuns = [run.first]
      s.failures.delete(signature)
      for (const call of s.calls.values()) if (call.signature === signature) call.overlap = true
    }
    s.calls.set(id,{signature,overlap})
    return
  }
  const pending = s.calls.get(id)
  s.calls.delete(id)
  if (!pending || pending.overlap) return
  const key = pending.signature
  const prior = s.failures.get(key)
  s.failures.delete(key)
  const failed = patch.status === 'error'
  const reason = reasonOf(mergeFailure(patch.failure, pending.failure))
  if (failed && reason !== 'unknown') {
    if (prior?.count >= 2 && prior.reason !== reason) patch.supersededRun = prior.first
    const run = prior?.reason === reason ? prior : {first:e.seq,count:0,reason}
    run.count++
    if (s.failures.size >= 128) {
      const [oldest, expired] = s.failures.entries().next().value
      if (expired.count >= 2) patch.expiredRuns = [expired.first]
      s.failures.delete(oldest)
    }
    s.failures.set(key,run)
    if (run.count >= 2) {
      patch.failureRun = run.first
      patch.warningStart = run.count === 2
    }
  } else if (!failed && e.data.message?.isError === false && !pending.failure && prior?.count >= 2) {
    patch.failureRun = prior.first
    patch.matchedSuccess = true
  } else if (prior?.count >= 2) patch.expiredRuns = [prior.first]
}

export function createCapture(emit, counters, execution = true) {
  const states = new WeakMap()
  // Bounded instance-scoped identity and live-correlation state. The capture
  // instance belongs to one writer profile; profile isolation is the writer's.
  const modelSeen = new Map()
  const modelSeenLimit = 4096
  const agentTokens = new WeakMap()
  let nextAgentToken = 0
  const liveLimit = 64
  const liveTtl = 300000
  function state(session) {
    let value = states.get(session)
    if (!value) { value = {}; states.set(session, value) }
    return value
  }
  function send(session, fields) {
    const sid = identifier(session?.id), version = count(session?.header?.version)
    if (!sid || version == null || count(fields.time) == null) { counters.invalid++; return false }
    emit({ schemaVersion: 1, sid, version, parent: identifier(session.header.parentSession), child: session.header.origin === 'subagent',
      depth: count(session.header.delegationDepth), ...fields })
    return true
  }
  function agentToken(agent) {
    let token = agentTokens.get(agent)
    if (token === undefined) { token = ++nextAgentToken; agentTokens.set(agent, token) }
    return token
  }
  function pruneLive(s, now) {
    const live = s.live
    if (!live?.size) return live
    for (const [key, row] of live)
      if (!Number.isFinite(row.start) || now - row.start > liveTtl) live.delete(key)
    while (live.size > liveLimit) live.delete(live.keys().next().value)
    return live
  }
  function rememberModel(key) {
    if (!key) return
    if (modelSeen.has(key)) return
    modelSeen.set(key, true)
    if (modelSeen.size > modelSeenLimit) modelSeen.delete(modelSeen.keys().next().value)
  }
  function takeLive(s, session, turn, step, eventTime) {
    if (count(eventTime) == null) return undefined
    const live = pruneLive(s, Date.now())
    if (!live?.size) return undefined
    const sid = identifier(session.id), version = count(session.header?.version)
    const matches = []
    for (const [key, row] of live) {
      if (row.sid !== sid || row.version !== version || row.turn !== turn || row.step !== step) continue
      if (row.start > eventTime || eventTime - row.start > liveTtl) continue
      matches.push([key, row])
    }
    // More than one candidate is ambiguous: no timing is invented, and no
    // unrelated live attempt is consumed or cleared.
    if (matches.length !== 1) return undefined
    const [key, row] = matches[0]
    live.delete(key)
    return row
  }
  function event(session, e) {
    if (typeof session?.isOwnSeq !== 'function' || !session.isOwnSeq(e.seq)) return
    if (count(e.seq) == null) { counters.invalid++; return }
    const s = state(session), d = e.data
    let turn = count(d?.turn), step = count(d?.step), kind, id, patch, modelKey
    switch (e.type) {
      case 'request/context':
      case 'request/header':
        s.requested = pair(e.type === 'request/header' ? d.header?.config : d)
        return
      case 'turn/start':
      case 'turn/end':
        kind = 'turn'
        id = String(turn)
        if (e.type === 'turn/start') {
          if (execution) { s.calls=new Map(); s.failures=new Map(); s.toolSeq=e.seq; s.trackedTurn=turn; s.version=session.header.version }
          s.turn = turn; s.step = undefined; s.lastCall = undefined; s.repeat = 0
          patch = { start: e.time }
        } else {
          const reason = d.reason?.kind
          patch = { end: e.time, status: turnStates.has(reason) ? reason : 'unknown' }
          s.calls = s.failures = undefined
          s.turn = s.step = undefined
        }
        break
      case 'step/start':
      case 'step/end':
        kind = 'step'
        id = [turn, step].join(':')
        if (e.type === 'step/start') {
          s.turn = turn; s.step = step
          patch = { start: e.time }
        } else {
          s.step = undefined
          patch = { end: e.time, status: 'closed' }
        }
        break
      case 'assistant/message':
      case 'assistant/attempt': {
        modelKey = modelAttemptKey('capture', identifier(session.id), count(session.header?.version), e.seq)
        if (modelKey && modelSeen.has(modelKey)) return
        kind = 'model'
        id = String(e.seq)
        const live = takeLive(s, session, turn, step, e.time)
        patch = settle(d, e.type, live, s.requested)
        patch.end = e.time
        if (execution) patch.executionVersion = 1
        break
      }
      case 'llm/retry-started': {
        if (!execution) return
        kind = 'retry'; id = String(e.seq)
        const attempt = count(d.retry)
        // A retry is linked to its originating failure only when the Host also
        // supplies an explicit retry identifier. The attempt number alone, or a
        // matching session version/step, never establishes a retry link (no
        // timing or adjacency guess). Missing identifiers stay explicitly
        // unlinked, and a later step completion is never a retry outcome.
        const retryId = identifier(d.retryId) ?? identifier(d.retryIdentifier)
        patch = { ...(attempt !== undefined ? { retry: attempt } : {}) }
        if (retryId) { patch.retryId = retryId; patch.retryLinked = true }
        else patch.retryLinked = false
        break
      }
      case 'tool/call':
      case 'tool/result': {
        const call = identifier(e.type === 'tool/call' ? d.callId : d.message?.toolCallId)
        if (!call) { counters.invalid++; return }
        kind = 'tool'; id = [turn, step, call].join(':')
        rememberCall(s, count(session.header.version), call, turn, step,
          e.type === 'tool/call' ? identifier(d.name) : undefined)
        // A completed tool result never overrides the richer state the tool hook
        // recorded (zero hits / ok), so only errors are asserted here.
        // Compare only in memory. Neither the arguments nor their digest is persisted.
        let signature
        if (execution && e.type === 'tool/call' && (s.toolSeq == null || e.seq > s.toolSeq)) {
          signature = identifier(d.name) && typeof d.arguments === 'string' && d.arguments.length <= 65536 &&
            !['wait_agent','job_output','list_agents'].includes(d.name)
            ? createHash('sha256').update(d.name + '\0' + d.arguments).digest('hex') : null
          s.repeat = signature && signature === s.lastCall ? s.repeat + 1 : 1
          s.lastCall = signature
        }
        patch = e.type === 'tool/call' ? { start: e.time, tool: identifier(d.name), call, ...(s.repeat >= 3 ? {repeat:s.repeat} : {}) }
          : { end: e.time, call, ...(d.message?.isError || d.error ? { status: 'error' } : {}),
              ...(d.error?.code ? { failure: failure(d.error) } : {}) }
        if (execution && s.version === session.header.version && turn != null && step != null && e.surfaceOp?.op !== 'replace')
          trackFailures(s,e,id,signature,patch)
        break
      }
      case 'subagent/descriptor':
        kind = 'delegation'; id = String(e.seq); turn = s.turn
        patch = { recommendation: routeTag.exec(d.label ?? '')?.[1],
          requested: pair({ provider: d.agentProvider, model: d.agentModel }) }
        break
      default:
        // Known host events that carry no diagnostics need no projection.
        if (!/^(user|system|developer|session|approval|permission|workspace|model|goal|todo|agent|plan|team|compaction|feedback|llm|command|image|sandbox|subagent|working-directory|workspace-root|action-cards|agent-preset|schedule|job|tool|session-log-deepseek)\//.test(e.type)) counters.unknown++
        return
    }
    if (kind !== 'delegation' && (turn == null || (kind !== 'turn' && step == null))) { counters.invalid++; return }
    const sent = send(session, { source: 'session', seq: String(e.seq), time: e.time, turn, step, kind, id, patch })
    if (sent && modelKey) rememberModel(modelKey)
  }
  function stream(payload, legacyFrame) {
    let agent, frame
    if (legacyFrame !== undefined) { agent = { session: payload }; frame = legacyFrame }
    else if (payload && typeof payload === 'object') { agent = payload.agent; frame = payload.frame }
    if (!agent || typeof agent !== 'object' || !frame || typeof frame !== 'object' || typeof frame.type !== 'string') return
    if (frame.type === 'chunk') return
    const session = agent.session
    if (!session || typeof session !== 'object') return
    const attempt = attemptIdKey(frame.attemptId)
    if (attempt === undefined) return
    const s = state(session), now = Date.now()
    const live = pruneLive(s, now) ?? (s.live = new Map())
    // Revision is monotonic per FRAME, not per attempt. AttemptId is unique
    // within one attached agent, so the stable lookup key is agent + attemptId
    // (with the session/turn/step/version kept on the started record).
    const key = agentToken(agent) + '\0' + attempt
    if (frame.type === 'start') {
      if (!Number.isSafeInteger(frame.turn) || !Number.isSafeInteger(frame.step)) return
      if (live.has(key)) return
      if (live.size >= liveLimit) live.delete(live.keys().next().value)
      live.set(key, { attempt, start: now, turn: frame.turn, step: frame.step,
        version: count(session.header?.version), sid: identifier(session.id) })
    } else if (frame.type === 'end') {
      const record = live.get(key)
      // A late end only removes its own attempt; a newer attempt with a
      // different ID (or a replaced agent) is untouched.
      if (record?.attempt === attempt) live.delete(key)
    }
  }
  function note({ agent, turn, step, provider, failure: facts, error }, source) {
    const id = randomUUID()
    send(agent.session, { source, seq: id, time: Date.now(), kind: 'error', id, turn: count(turn), step: count(step),
      patch: { status: 'error', provider: identifier(provider), failure: failure(facts ?? error), source } })
  }
  function tool(exec, result) {
    const session = exec.agent?.session
    if (!session || exec.parent || !identifier(exec.name) || (!result.isError && !['memory_search', 'select_subagent_model'].includes(exec.name))) return
    const call = identifier(exec.callId)
    if (!call) return
    const v = result.isError ? undefined : result.value, s = state(session)
    const link = linkedCall(s, count(session.header?.version), call, exec.name, counters)
    if (!link) return
    const patch = { call, tool: exec.name }
    if (result.isError) {
      // Only the stable error code crosses the boundary; message/content stay out.
      patch.status = 'error'
      patch.failure = failure({ code: result.error?.info?.code ?? result.error?.code })
    } else if (exec.name === 'memory_search') {
      patch.hits = Array.isArray(v?.memories) ? v.memories.length : undefined
      patch.mode = ['semantic','hybrid','keyword'].includes(v?.mode) ? v.mode : undefined
      patch.fallback = typeof v?.fallback === 'boolean' ? v.fallback : undefined
      patch.truncated = typeof v?.truncated === 'boolean' ? v.truncated : undefined
      patch.estimatedTokens = count(v?.estimatedReturnedTokens)
      patch.status = patch.hits === undefined ? 'not-captured' : patch.hits === 0 ? 'zero' : 'ok'
    } else {
      patch.status = 'completed'
      patch.recommended = pair(v?.route)
      patch.recommendation = identifier(v?.recommendationId) ?? routeTag.exec(v?.descriptionPrefix ?? '')?.[1]
      patch.policy = identifier(v?.policyId)
      patch.decisionEvent = identifier(v?.decisionEventId)
      patch.verdict = 'pending'
      if (Number.isFinite(v?.decisionCostUsd) && v.decisionCostUsd >= 0 && v.decisionCostUsd <= 1e6) {
        patch.decisionCost = { amount: v.decisionCostUsd, currency: 'USD', source: 'routing-decision' }
      }
    }
    const id = [link.turn, link.step, call].join(':')
    const pending = s.calls?.get(id)
    if (pending && result.isError) pending.failure = mergeFailure(pending.failure, patch.failure)
    send(session, { source: 'tools/result', seq: id, time: Date.now(), turn: link.turn, step: link.step,
      kind: 'tool', id, patch })
  }
  return { event, stream, note, tool }
}
