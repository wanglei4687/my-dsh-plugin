import { safeCode, reasonOf } from './reliability.js'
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
function failure(facts) {
  let code = safeCode(facts?.code)
  // Older adapters expose a subtype only in an error receipt. Match narrowly
  // in memory, without forwarding the receipt or parsing arbitrary payloads.
  const message = typeof facts?.message === 'string' ? facts.message.slice(0,1024) : ''
  if (code === 'SERVER' && message.startsWith('upstream stream ended before a completion event;'))
    code = 'STREAM_INTERRUPTED'
  if (code === 'RATE_LIMIT' && /^429:\s*\{/.test(message) && /"type"\s*:\s*"engine_overloaded_error"/.test(message))
    code = 'ENGINE_OVERLOADED'
  const status = count(facts?.status)
  return { code, httpStatus: status >= 400 && status <= 599 ? status : undefined }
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
  let cost = chargeOf(data.usage?.cost), finish, failureInfo, snap
  const stream = Array.isArray(data.stream) ? data.stream : []
  for (let i = stream.length - 1; i >= 0 && (snap === undefined || !finish || cost === undefined); --i) {
    const chunk = stream[i].chunk
    if (chunk?.type === 'usage') {
      if (snap === undefined) snap = usageOf(chunk.usage)
      if (cost === undefined) cost = chargeOf(chunk.usage?.cost)
    }
    if (!finish && chunk?.type === 'finish') {
      finish = chunk.reason?.kind
      if (finish === 'error') failureInfo = failure(chunk.reason?.failure)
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
  let status = type === 'assistant/attempt' ? 'unsettled' : 'completed'
  if (finish === 'error') status = 'error'
  if (data.interrupted || finish === 'aborted') status = 'aborted'
  return { status, start: started, firstChunkMs: started != null && firstChunkAt >= started ? firstChunkAt - started : undefined,
    firstVisibleTextMs: started != null && firstVisibleAt >= started ? firstVisibleAt - started : undefined,
    requested, reported, usage, cost, failure: failureInfo }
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
  const reason = reasonOf(patch.failure ?? pending.failure)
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
  function state(session) {
    let value = states.get(session)
    if (!value) { value = {}; states.set(session, value) }
    return value
  }
  function send(session, fields) {
    const sid = identifier(session?.id), version = count(session?.header?.version)
    if (!sid || version == null || count(fields.time) == null) { counters.invalid++; return }
    emit({ schemaVersion: 1, sid, version, parent: identifier(session.header.parentSession), child: session.header.origin === 'subagent',
      depth: count(session.header.delegationDepth), ...fields })
  }
  function event(session, e) {
    if (!session.isOwnSeq(e.seq)) return
    if (count(e.seq) == null) { counters.invalid++; return }
    const s = state(session), d = e.data
    let turn = count(d?.turn), step = count(d?.step), kind, id, patch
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
          s.turn = s.step = s.live = undefined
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
      case 'assistant/attempt':
        kind = 'model'
        id = String(e.seq)
        patch = settle(d, e.type, s.live?.turn === turn && s.live?.step === step ? s.live : undefined, s.requested)
        patch.end = e.time
        if (execution) patch.executionVersion = 1
        s.live = undefined
        break
      case 'llm/retry-started':
        if (!execution) return
        kind = 'retry'; id = String(e.seq); patch = { retry:count(d.retry) }
        break
      case 'tool/call':
      case 'tool/result': {
        const call = identifier(e.type === 'tool/call' ? d.callId : d.message?.toolCallId)
        if (!call) { counters.invalid++; return }
        kind = 'tool'; id = [turn, step, call].join(':')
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
    send(session, { source: 'session', seq: String(e.seq), time: e.time, turn, step, kind, id, patch })
  }
  function stream({ agent, frame }) {
    if (frame.type === 'chunk') return
    const s = state(agent.session)
    if (frame.type === 'start') s.live = { start: Date.now(), turn: frame.turn, step: frame.step, attempt: frame.attemptId }
    else if (s.live?.attempt === frame.attemptId) s.live = undefined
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
    const id = [s.turn, s.step, call].join(':')
    const pending = s.calls?.get(id)
    if (pending && result.isError) pending.failure = patch.failure
    send(session, { source: 'tools/result', seq: id, time: Date.now(), turn: s.turn, step: s.step,
      kind: 'tool', id, patch })
  }
  return { event, stream, note, tool }
}
