// N1 scoped planning: read-only pressure evaluation, one immutable plan bound
// to the exact visible surface and its authorization, and pure validation.
// No function here writes to a session, appends events, or calls a model.
import { randomUUID } from 'node:crypto'
import { pressureBand } from '../planner.js'
import {
  balancedAfter,
  balancedBefore,
  captureSnapshot,
  identityKey,
  POLICY_REVISION,
  routeKeyOf,
  routeOf,
} from './snapshot.js'

export { pressureBand }

export const PLAN_TTL_MS = 60_000
export const MIN_SPAN_SAVINGS = 512
export const MIN_SPAN_SAVINGS_PERCENT = 15
export const FRAME_VERSION = 'n1-checkpoint-frame-v1'
const DEFAULT_PRESSURE_RATIO = 0.75
const DEFAULT_RESERVE_TOKENS = 4096
const MAX_SPAN_CANDIDATES = 2048
const BINDING = Symbol('dsh.context.engine.plan.binding')
const count = n => Number.isSafeInteger(n) && n >= 0

function readNow(source) {
  if (source && typeof source.now === 'number' && Number.isFinite(source.now)) return source.now
  if (source && typeof source.clock === 'function') {
    try {
      const value = source.clock()
      if (typeof value === 'number' && Number.isFinite(value)) return value
    } catch { /* fall back to the wall clock */ }
  }
  return Date.now()
}

// Deterministic checkpoint framing plus one required recovery reference per
// shadowed original. Deterministic means zero model calls; the host meter
// prices the resulting message like any other message.
export function frameMessage(seqs) {
  const refs = seqs.map(seq => `- source seq ${seq}`).join('\n')
  const total = seqs.length
  return {
    role: 'user',
    content: [{
      type: 'text',
      text: `[${FRAME_VERSION}] ${total} earlier visible message${total === 1 ? '' : 's'} ` +
        `${total === 1 ? 'is' : 'are'} represented by this checkpoint. ` +
        `Required recovery references for exact originals in this session, in visible order:\n${refs}`,
    }],
  }
}

function freezeState(state) {
  return Object.freeze(state)
}

// Current meter and pressure-band policy for one selected target. Route,
// selection, model limits and reserve are resolved before queued input is
// priced; a mismatched header never admits queued input under the old target.
export function pressureState(session, options = {}) {
  const meter = options.meter
  if (!meter || typeof meter.measure !== 'function' || typeof meter.estimateMessage !== 'function')
    return freezeState({ ok: false, reason: 'missing-meter' })
  const route = routeOf(session)
  const selection = options.selection
  if (!route || !selection || typeof selection.provider !== 'string' || !selection.provider ||
      typeof selection.model !== 'string' || !selection.model)
    return freezeState({ ok: false, reason: 'unknown-route' })
  if (selection.provider !== route.provider || selection.model !== route.model)
    return freezeState({ ok: false, reason: 'mismatched-header' })
  const info = options.modelInfo
  const window = info?.context?.contextWindow
  if (!count(window) || window <= 0) return freezeState({ ok: false, reason: 'unknown-model' })
  const reserveTokens = options.reserveTokens ?? DEFAULT_RESERVE_TOKENS
  if (!count(reserveTokens)) return freezeState({ ok: false, reason: 'invalid-reserve' })
  const defaultMax = info.defaultMaxTokens
  if (defaultMax !== undefined && !count(defaultMax))
    return freezeState({ ok: false, reason: 'unknown-model' })
  const reserve = Math.max(reserveTokens, route.maxTokens ?? defaultMax ?? 0)
  if (!count(reserve) || window <= reserve)
    return freezeState({ ok: false, reason: 'exhausted-reserve' })
  const budget = window - reserve
  let measurement
  try { measurement = meter.measure(session) } catch {
    return freezeState({ ok: false, reason: 'meter-unavailable' })
  }
  if (!count(measurement?.totalTokens))
    return freezeState({ ok: false, reason: 'meter-unavailable' })
  let tokens = measurement.totalTokens
  const pending = options.pending ?? []
  if (!Array.isArray(pending)) return freezeState({ ok: false, reason: 'invalid-pending' })
  for (const message of pending) {
    let size
    try { size = meter.estimateMessage(message) } catch {
      return freezeState({ ok: false, reason: 'meter-unavailable' })
    }
    if (!count(size) || !count(tokens + size))
      return freezeState({ ok: false, reason: 'meter-unavailable' })
    tokens += size
  }
  const ratio = options.pressureRatio ?? DEFAULT_PRESSURE_RATIO
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1)
    return freezeState({ ok: false, reason: 'invalid-pressure-ratio' })
  const trigger = options.trigger ?? 'pressure'
  if (trigger !== 'pressure' && trigger !== 'context-overflow' && trigger !== 'manual')
    return freezeState({ ok: false, reason: 'invalid-trigger' })
  const triggered = trigger !== 'pressure' || tokens >= budget * ratio
  return freezeState({
    ok: true,
    reason: triggered ? null : 'below-threshold',
    window,
    reserve,
    budget,
    tokens,
    pendingTokens: tokens - measurement.totalTokens,
    pressure: tokens / budget,
    band: pressureBand(tokens, budget),
    trigger,
    triggered,
    route,
    routeKey: routeKeyOf(route),
  })
}

function unavailable(reason, attrs = {}) {
  const coverageInput = attrs.coverage
  const coverage = coverageInput && typeof coverageInput === 'object'
    ? Object.freeze({
        partial: coverageInput.partial === true,
        basis: coverageInput.basis === 'host-meter' ? 'host-meter' : 'none',
      })
    : Object.freeze({ partial: true, basis: 'none' })
  return Object.freeze({
    handle: null,
    reason,
    protectedCount: count(attrs.protectedCount) ? attrs.protectedCount : 0,
    eligibleCount: count(attrs.eligibleCount) ? attrs.eligibleCount : 0,
    spans: Object.freeze([]),
    estimatedSavings: 0,
    coverage,
    generatedAt: count(attrs.generatedAt) ? attrs.generatedAt : 0,
    expiresAt: null,
  })
}

function safeEventAt(session, seq) {
  try { return session.eventAt(seq) } catch { return undefined }
}

function safeDerive(session, event) {
  try { return session.deriveEventMessage(event) } catch { return undefined }
}

function makeHandle(options) {
  const injected = options.handle ?? options.randomHandle
  if (typeof injected === 'function') {
    try {
      const value = injected()
      if (typeof value === 'string' && value) return value
    } catch { /* fall through to a random handle */ }
  } else if (typeof injected === 'string' && injected) {
    return injected
  }
  try { return randomUUID() } catch { return null }
}

// Fewer changed prefix tokens wins a tie after net savings, then the oldest
// visible span. "Changed prefix tokens" is the token size of the rewritten span.
function betterSpan(candidate, best) {
  if (candidate.savings !== best.savings) return candidate.savings > best.savings
  if (candidate.changedTokens !== best.changedTokens) return candidate.changedTokens < best.changedTokens
  if (candidate.startPos !== best.startPos) return candidate.startPos < best.startPos
  return candidate.endPos < best.endPos
}

export function plan(session, options = {}) {
  const now = readNow(options)
  if (!Number.isFinite(now)) return unavailable('invalid-clock', { generatedAt: 0 })
  const base = { generatedAt: now }
  const ttlMs = options.ttlMs ?? PLAN_TTL_MS
  if (!count(ttlMs) || ttlMs <= 0) return unavailable('invalid-ttl', base)
  const currentUser = identityKey(options.currentUser)
  if (!currentUser) return unavailable('missing-current-user', base)
  if (options.delegatedChild === true || options.child === true)
    return unavailable('delegated-child', base)
  const policyRevision = typeof options.policyRevision === 'string' && options.policyRevision
    ? options.policyRevision : POLICY_REVISION
  const capture = captureSnapshot(session, {
    turn: options.turn,
    step: options.step,
    currentUser: options.currentUser,
    principal: options.principal ?? options.currentUser,
    approval: options.approval,
    policyRevision,
    profile: options.profile,
    delegatedChild: false,
    pinnedSeqs: options.pinnedSeqs ?? options.pinSeqs ?? options.pins,
    approvalSeqs: options.approvalSeqs,
    approvals: options.approvals,
  })
  if (!capture.ok) return unavailable(capture.reason, base)
  const snapshot = capture.snapshot
  const counts = {
    protectedCount: snapshot.protectedCount,
    eligibleCount: snapshot.eligibleCount,
  }
  if (snapshot.nodes.length === 0)
    return unavailable('empty-surface', { ...base, ...counts, coverage: snapshot.coverage })
  if (snapshot.turn === null || !snapshot.turnVerified)
    return unavailable('turn-unverified', { ...base, ...counts })

  const pressure = pressureState(session, {
    meter: options.meter,
    selection: options.selection,
    modelInfo: options.modelInfo,
    reserveTokens: options.reserveTokens,
    pending: options.pending,
    trigger: options.trigger,
    pressureRatio: options.pressureRatio,
  })
  if (!pressure.ok) {
    return unavailable(pressure.reason, {
      ...base,
      ...counts,
      coverage: { partial: true, basis: 'none' },
    })
  }
  if (!pressure.triggered) {
    return unavailable('below-threshold', {
      ...base,
      ...counts,
      coverage: { partial: snapshot.coverage.partial, basis: 'none' },
    })
  }
  if (snapshot.eligibleCount === 0) {
    return unavailable('no-eligible', {
      ...base,
      ...counts,
      coverage: { partial: snapshot.coverage.partial, basis: 'none' },
    })
  }

  const meter = options.meter
  const groups = snapshot.groups
  let partial = snapshot.coverage.partial
  let eligibleCount = snapshot.eligibleCount
  let protectedCount = snapshot.protectedCount
  let pricedAny = false
  const priced = new Array(groups.length).fill(null)
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]
    if (!group.eligible) continue
    let total = 0
    let ok = true
    for (const seq of group.seqs) {
      const event = safeEventAt(session, seq)
      if (!event) { ok = false; break }
      const message = safeDerive(session, event)
      if (!message) { ok = false; break }
      let tokens
      try { tokens = meter.estimateMessage(message) } catch { ok = false; break }
      if (!count(tokens) || !count(total + tokens)) { ok = false; break }
      total += tokens
    }
    if (!ok) {
      // Pricing evidence is incomplete for this group: exclude the whole group
      // and report partial coverage rather than inventing a number.
      partial = true
      eligibleCount = Math.max(0, eligibleCount - group.resultSeqs.length)
      protectedCount += group.seqs.length
      continue
    }
    pricedAny = true
    priced[i] = total
  }

  const maxCandidates = count(options.maxSpanCandidates) && options.maxSpanCandidates > 0
    ? options.maxSpanCandidates : MAX_SPAN_CANDIDATES
  let best = null
  let candidates = 0
  outer: for (let g = 0; g < groups.length; g++) {
    if (priced[g] === null) continue
    let before = 0
    for (let h = g; h < groups.length; h++) {
      if (priced[h] === null) break
      if (!count(before + priced[h])) { partial = true; break }
      before += priced[h]
      const first = groups[g]
      const last = groups[h]
      if (!balancedBefore(snapshot, first.startSeq) || !balancedAfter(snapshot, last.endSeq)) continue
      const seqs = snapshot.nodes.slice(first.startPos, last.endPos + 1)
      let frameTokens
      try { frameTokens = meter.estimateMessage(frameMessage(seqs)) } catch {
        partial = true
        continue
      }
      if (!count(frameTokens)) { partial = true; continue }
      const savings = before - frameTokens
      if (!count(savings) || savings <= 0) continue
      if (savings < MIN_SPAN_SAVINGS) continue
      if (savings * 100 < before * MIN_SPAN_SAVINGS_PERCENT) continue
      candidates++
      if (candidates > maxCandidates) {
        partial = true
        break outer
      }
      const candidate = {
        startPos: first.startPos,
        endPos: last.endPos,
        startSeq: first.startSeq,
        endSeq: last.endSeq,
        seqs,
        savings,
        changedTokens: before,
      }
      if (best === null || betterSpan(candidate, best)) best = candidate
    }
  }

  if (best === null) {
    return unavailable('no-gain', {
      ...base,
      protectedCount,
      eligibleCount,
      coverage: { partial, basis: pricedAny ? 'host-meter' : 'none' },
    })
  }

  const expiresAt = now + ttlMs
  if (!Number.isFinite(expiresAt)) return unavailable('invalid-ttl', base)
  const handle = makeHandle(options)
  if (!handle) return unavailable('invalid-handle', base)
  const sourceDigests = {}
  for (const seq of best.seqs) sourceDigests[String(seq)] = snapshot.digests[String(seq)]
  const binding = Object.freeze({
    handle,
    profile: snapshot.profile,
    session: snapshot.session,
    route: snapshot.route,
    routeKey: snapshot.routeKey,
    limits: Object.freeze({
      window: pressure.window,
      reserve: pressure.reserve,
      budget: pressure.budget,
    }),
    turn: snapshot.turn,
    step: snapshot.step,
    policyRevision: snapshot.policyRevision,
    currentUser: snapshot.currentUser,
    principal: snapshot.principal,
    approval: snapshot.approval,
    delegatedChild: snapshot.delegatedChild,
    contentGeneration: snapshot.contentGeneration,
    replaceGeneration: snapshot.replaceGeneration,
    seq: snapshot.seq,
    nodes: snapshot.nodes,
    sourceDigests: Object.freeze(sourceDigests),
    frameVersion: FRAME_VERSION,
    generatedAt: now,
  })
  const span = Object.freeze({
    // Inclusive surface seqs in visible order; seqs can be non-monotonic after
    // replacements, so callers must not sort or compare them numerically.
    start: best.startSeq,
    end: best.endSeq,
    seqs: Object.freeze([...best.seqs]),
    savings: best.savings,
    protected: false,
  })
  const result = {
    handle,
    reason: null,
    protectedCount,
    eligibleCount,
    spans: Object.freeze([span]),
    estimatedSavings: best.savings,
    coverage: Object.freeze({ partial, basis: 'host-meter' }),
    generatedAt: now,
    expiresAt,
  }
  Object.defineProperty(result, BINDING, {
    value: binding,
    enumerable: false,
    configurable: false,
    writable: false,
  })
  return Object.freeze(result)
}

function sameOrderedRefs(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false
  return true
}

function ledgerOf(current) {
  for (const key of ['consumedHandles', 'consumed', 'usedHandles']) {
    const value = current?.[key]
    if (value === undefined || value === null || typeof value === 'string') continue
    try {
      if (value instanceof Set) return Array.from(value)
      if (Array.isArray(value) || typeof value[Symbol.iterator] === 'function')
        return Array.from(value)
    } catch { /* ignore bad ledger */ }
  }
  return []
}

function handleConsumed(current, handle) {
  return ledgerOf(current).includes(handle)
}

const rejected = reason => Object.freeze({ ok: false, reason })
const accepted = () => Object.freeze({ ok: true, reason: null })

// Pure validation of a plan against the current host state. It never mutates
// the plan, the session or a replay ledger. Pass `current.consumedHandles` to
// reject a handle already consumed by `claimPlan`.
export function validatePlan(plan, current = {}) {
  if (!plan || typeof plan !== 'object') return rejected('invalid-plan')
  const binding = plan[BINDING]
  if (!binding || typeof plan.handle !== 'string' || !plan.handle ||
      binding.handle !== plan.handle || plan.reason !== null)
    return rejected(plan?.reason ?? 'invalid-plan')
  const now = readNow(current)
  if (!Number.isFinite(now)) return rejected('invalid-clock')
  if (!Number.isFinite(plan.expiresAt)) return rejected('invalid-plan')
  if (now >= plan.expiresAt) return rejected('expired')

  const userKey = identityKey(current.currentUser)
  if (!userKey) return rejected('missing-current-user')
  if (current.ownerRevoked === true) return rejected('principal-changed')
  if (userKey !== binding.currentUser) return rejected('principal-changed')
  const principalKey = identityKey(current.principal) ?? userKey
  if (principalKey !== binding.principal) return rejected('principal-changed')
  if (current.approvalRevoked === true) return rejected('approval-changed')
  if (identityKey(current.approval) !== binding.approval) return rejected('approval-changed')
  if (current.delegatedChild === true || binding.delegatedChild === true)
    return rejected('delegated-child')
  const policyRevision = typeof current.policyRevision === 'string' && current.policyRevision
    ? current.policyRevision : POLICY_REVISION
  if (policyRevision !== binding.policyRevision) return rejected('policy-changed')
  if (handleConsumed(current, plan.handle)) return rejected('replayed-handle')

  let snapshot
  if (current.snapshot) {
    const raw = current.snapshot
    if (raw && raw.ok === false) return rejected(raw.reason ?? 'invalid-surface')
    snapshot = raw && raw.ok === true && raw.snapshot ? raw.snapshot : raw
    if (!snapshot || !Array.isArray(snapshot.nodes) || !snapshot.session)
      return rejected('invalid-current')
  } else if (current.session) {
    const capture = captureSnapshot(current.session, {
      turn: current.turn,
      step: current.step ?? binding.step,
      currentUser: current.currentUser,
      principal: current.principal,
      approval: current.approval,
      policyRevision: current.policyRevision,
      profile: current.profile,
      delegatedChild: current.delegatedChild === true,
      pinnedSeqs: current.pinnedSeqs ?? current.pinSeqs ?? current.pins,
      approvalSeqs: current.approvalSeqs,
      approvals: current.approvals,
    })
    if (!capture.ok) return rejected(capture.reason)
    snapshot = capture.snapshot
  } else {
    return rejected('invalid-current')
  }

  if (!snapshot.session || snapshot.session.id !== binding.session.id)
    return rejected('cross-session')
  if (snapshot.session.version !== binding.session.version ||
      snapshot.session.cwd !== binding.session.cwd)
    return rejected('scope-changed')
  if (!snapshot.routeKey || snapshot.routeKey !== binding.routeKey)
    return rejected('route-changed')
  if (current.selection !== undefined) {
    if (!current.selection ||
        current.selection.provider !== snapshot.route?.provider ||
        current.selection.model !== snapshot.route?.model)
      return rejected('route-changed')
  }
  if (current.modelInfo !== undefined) {
    const window = current.modelInfo?.context?.contextWindow
    if (!count(window) || window !== binding.limits.window) return rejected('route-changed')
  }
  if (current.limits !== undefined) {
    const limits = current.limits
    if (!limits || limits.window !== binding.limits.window ||
        limits.reserve !== binding.limits.reserve || limits.budget !== binding.limits.budget)
      return rejected('route-changed')
  }
  if (snapshot.turn !== binding.turn) return rejected('turn-changed')
  if (snapshot.seq !== binding.seq) return rejected('seq-changed')
  if (snapshot.contentGeneration !== binding.contentGeneration ||
      snapshot.replaceGeneration !== binding.replaceGeneration)
    return rejected('generation-changed')
  if (snapshot.step !== binding.step) return rejected('step-changed')
  if (!sameOrderedRefs(snapshot.nodes, binding.nodes)) return rejected('surface-changed')
  for (const seq of Object.keys(binding.sourceDigests)) {
    if (!snapshot.digests || snapshot.digests[seq] !== binding.sourceDigests[seq])
      return rejected('source-changed')
  }
  return accepted()
}

// Purely claim a single-use handle. The caller persists the returned ledger and
// supplies it to later validation; nothing is mutated here.
export function claimPlan(plan, current = {}) {
  const valid = validatePlan(plan, current)
  if (!valid.ok) return valid
  const ledger = ledgerOf(current)
  const next = ledger.includes(plan.handle) ? ledger : [...ledger, plan.handle]
  return Object.freeze({
    ok: true,
    reason: null,
    handle: plan.handle,
    consumedHandles: Object.freeze(next),
  })
}
