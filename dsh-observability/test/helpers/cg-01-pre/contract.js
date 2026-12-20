// Test-local reference model for the CG-01-PRE usage-observation contract.
// Pure, side-effect-free aside from the createReducer() in-memory store. No
// production files, profiles, databases, or provider data are touched here.
//
// This module is a fixture/reference implementation only. Production admission
// requires an equivalent transactional policy; nothing here writes a database.
import { createHash } from 'node:crypto'

export const CONTRACT = 'cg-01-usage-observation.v1'

// The only synthetic token mappings admitted by the v1 test registry. These
// make no claim about any real provider. A DTO's `mapping` must deep-equal the
// entry named by `mapping.version`.
export const TOKEN_MAPPINGS = {
  'fixture-inclusive.tokens.v1': {
    version: 'fixture-inclusive.tokens.v1',
    provider: 'fixture-inclusive',
    nativeFields: {
      input: 'inputTokens', output: 'outputTokens', total: 'totalTokens',
      cacheRead: 'cacheReadTokens', cacheWrite: 'cacheWriteTokens',
      reasoning: 'reasoningTokens',
    },
    relations: {
      cacheRead: 'included_in_input',
      cacheWrite: 'disjoint_from_input',
      reasoning: 'included_in_output',
    },
    total: { kind: 'sum', dimensions: ['input', 'output', 'cacheWrite'] },
  },
  'fixture-exclusive.tokens.v1': {
    version: 'fixture-exclusive.tokens.v1',
    provider: 'fixture-exclusive',
    nativeFields: {
      input: 'inputTokens', output: 'outputTokens', total: 'totalTokens',
      cacheRead: 'cacheReadTokens', cacheWrite: 'cacheWriteTokens',
      reasoning: 'reasoningTokens',
    },
    relations: {
      cacheRead: 'disjoint_from_input',
      cacheWrite: 'disjoint_from_input',
      reasoning: 'disjoint_from_output',
    },
    total: { kind: 'sum', dimensions: ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] },
  },
  'fixture-unknown.tokens.v1': {
    version: 'fixture-unknown.tokens.v1',
    provider: 'fixture-unknown',
    nativeFields: {
      input: 'inputTokens', output: 'outputTokens', total: 'totalTokens',
      cacheRead: 'cacheReadTokens', cacheWrite: 'cacheWriteTokens',
      reasoning: 'reasoningTokens',
    },
    relations: {
      cacheRead: 'unknown',
      cacheWrite: 'unknown',
      reasoning: 'unknown',
    },
    total: { kind: 'unsupported' },
  },
}

const MAX_SAFE_BIGINT = 9007199254740991n

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex')
}

// Recursive canonical serializer: object keys sorted, array order preserved.
// Rejects undefined, non-finite numbers, unsafe integers, and non-JSON values.
function normalize(value) {
  if (value === null) return null
  const t = typeof value
  if (t === 'string' || t === 'boolean') return value
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number is not canonical')
    if (!Number.isSafeInteger(value)) throw new TypeError('unsafe integer is not canonical')
    return value
  }
  if (t === 'undefined' || t === 'bigint' || t === 'function' || t === 'symbol') {
    throw new TypeError(`non-JSON value of type ${t} is not canonical`)
  }
  if (Array.isArray(value)) return value.map(normalize)
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) throw new TypeError('non-plain object is not canonical')
  const out = {}
  for (const key of Object.keys(value).sort()) out[key] = normalize(value[key])
  return out
}

export function canonicalJson(value) {
  return JSON.stringify(normalize(value))
}

export function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null) return a === b
  if (typeof a !== 'object') return false
  const aa = Array.isArray(a)
  if (aa !== Array.isArray(b)) return false
  if (aa) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  const ak = Object.keys(a)
  const bk = Object.keys(b)
  if (ak.length !== bk.length) return false
  for (const k of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) return false
  }
  return true
}

// ---- Identity -----------------------------------------------------------

export function sourceKeyOf(source) {
  return 'src_' + sha256Hex(canonicalJson(['cg-01-source.v1', source]))
}
export function attemptIdOf(attempt) {
  return 'att_' + sha256Hex(canonicalJson(['cg-01-attempt.v1', attempt]))
}
export function observationIdOf(source) {
  return 'obs_' + sha256Hex(canonicalJson(['cg-01-observation.v1', source]))
}
export function payloadDigestOf(observation) {
  return sha256Hex(canonicalJson(observation))
}

// ---- Primitive validation ----------------------------------------------

function isBoundedString(v, max = 512) {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) return false
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i)
    if (c < 0x20 || c === 0x7f) return false
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = v.charCodeAt(i + 1)
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false
    }
  }
  return true
}
function isSafeNonNegInt(v) {
  return Number.isSafeInteger(v) && v >= 0
}
function isDecimalString(v) {
  if (typeof v !== 'string' || !/^(0|[1-9]\d*)$/.test(v)) return false
  return BigInt(v) <= MAX_SAFE_BIGINT
}
function hasExactKeys(obj, keys) {
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return false
  const own = Object.keys(obj)
  if (own.length !== keys.length) return false
  return keys.every(k => Object.prototype.hasOwnProperty.call(obj, k))
}
function isUnknownShape(v) {
  return hasExactKeys(v, ['state', 'reason']) && v.state === 'unknown' &&
    ['not_observed', 'unsupported', 'ambiguous'].includes(v.reason)
}

// ---- DTO validation -----------------------------------------------------

function checkEventFields(v, errors, structuralCode) {
  if (!isBoundedString(v.profile)) errors.push(structuralCode)
  if (!isBoundedString(v.sessionId)) errors.push(structuralCode)
  if (!isSafeNonNegInt(v.sessionVersion)) errors.push(structuralCode)
  if (v.source !== 'session') errors.push(structuralCode)
  if (!isDecimalString(v.sequence)) errors.push('invalid_sequence')
}

function readEventRef(v, errors, structuralCode) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) { errors.push(structuralCode); return null }
  if (!hasExactKeys(v, ['profile', 'sessionId', 'sessionVersion', 'source', 'sequence'])) {
    errors.push('extra_property')
  }
  checkEventFields(v, errors, structuralCode)
  return v
}

function readSourceRef(v, errors) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) { errors.push('invalid_source'); return null }
  if (!hasExactKeys(v, ['profile', 'sessionId', 'sessionVersion', 'source', 'sequence', 'part'])) {
    errors.push('extra_property')
  }
  checkEventFields(v, errors, 'invalid_source')
  const part = v.part
  const topOk = hasExactKeys(part, ['kind']) && part.kind === 'top'
  const streamOk = hasExactKeys(part, ['kind', 'index']) && part.kind === 'stream' && isSafeNonNegInt(part.index)
  if (!topOk && !streamOk) errors.push('invalid_part')
  return v
}

function readAttemptRef(v, errors) {
  if (v === null || v === undefined) { errors.push('missing_attempt'); return null }
  return readEventRef(v, errors, 'invalid_attempt')
}

function readEvidence(v, errors) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) { errors.push('invalid_evidence'); return null }
  if (!hasExactKeys(v, ['event', 'kind'])) errors.push('extra_property')
  readEventRef(v.event, errors, 'invalid_evidence')
  if (v.kind !== 'self' && v.kind !== 'explicit_field') errors.push('invalid_evidence')
  return v
}

function readLink(v, errors, refReader) {
  if (v === null || v === undefined) { errors.push('null_link'); return null }
  if (typeof v !== 'object' || Array.isArray(v)) { errors.push('invalid_link'); return null }
  if (isUnknownShape(v)) return v
  if (!hasExactKeys(v, ['state', 'ref', 'evidence'])) { errors.push('invalid_link'); return null }
  if (v.state !== 'linked') { errors.push('invalid_link'); return null }
  const ref = refReader(v.ref, errors)
  const evidence = readEvidence(v.evidence, errors)
  if (evidence && evidence.kind !== 'explicit_field') errors.push('invalid_evidence')
  return v
}

function readRetryLink(v, errors) {
  if (v === null || v === undefined) { errors.push('null_link'); return null }
  if (typeof v !== 'object' || Array.isArray(v)) { errors.push('invalid_link'); return null }
  if (isUnknownShape(v)) return v
  if (!hasExactKeys(v, ['state', 'ref', 'relation', 'evidence'])) { errors.push('invalid_link'); return null }
  if (v.state !== 'linked') { errors.push('invalid_link'); return null }
  if (v.relation !== 'host_retry') errors.push('invalid_link')
  readEventRef(v.ref, errors, 'invalid_link')
  const evidence = readEvidence(v.evidence, errors)
  if (evidence && evidence.kind !== 'explicit_field') errors.push('invalid_evidence')
  return v
}

function readProviderRequestRef(v, errors) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) { errors.push('invalid_link'); return null }
  if (!hasExactKeys(v, ['profile', 'provider', 'accountScope', 'endpointScope', 'localRequestId', 'providerRequestId'])) {
    errors.push('extra_property')
  }
  if (!isBoundedString(v.profile)) errors.push('invalid_link')
  if (!isBoundedString(v.provider)) errors.push('invalid_link')
  if (!isBoundedString(v.accountScope) || !isBoundedString(v.endpointScope) || !isBoundedString(v.localRequestId)) {
    errors.push('missing_request_scope')
  }
  if (v.providerRequestId !== null && !isBoundedString(v.providerRequestId)) errors.push('invalid_link')
  return v
}

function readScopedRef(v, errors, field) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) { errors.push('invalid_link'); return null }
  if (!hasExactKeys(v, ['profile', field])) errors.push('extra_property')
  if (!isBoundedString(v.profile)) errors.push('invalid_link')
  if (!isBoundedString(v[field])) errors.push('invalid_link')
  return v
}

const USAGE_KEYS = ['input', 'output', 'total', 'cacheRead', 'cacheWrite', 'reasoning']
const LINK_KEYS = ['providerRequest', 'retryPredecessor', 'execution', 'task']

export function validateObservation(dto) {
  const errors = []
  if (typeof dto !== 'object' || dto === null || Array.isArray(dto)) {
    return { valid: false, errors: ['invalid_observation'] }
  }
  if (!hasExactKeys(dto, ['contract', 'source', 'attempt', 'attemptEvidence', 'observedAtMs', 'provider',
    'model', 'route', 'mapping', 'usage', 'links', 'supersedes'])) {
    errors.push('extra_property')
  }

  if (dto.contract !== CONTRACT) errors.push('unknown_contract')

  const source = readSourceRef(dto.source, errors)
  const attempt = readAttemptRef(dto.attempt, errors)
  const attemptEvidence = readEvidence(dto.attemptEvidence, errors)
  if (!isSafeNonNegInt(dto.observedAtMs)) errors.push('invalid_observed_at')
  if (!isBoundedString(dto.provider)) errors.push('invalid_provider')
  if (dto.model !== null && !isBoundedString(dto.model)) errors.push('invalid_model')
  if (dto.route !== null && !isBoundedString(dto.route)) errors.push('invalid_route')

  // Mapping must name an admitted registry version and deep-equal its snapshot.
  const mapping = dto.mapping
  if (typeof mapping !== 'object' || mapping === null || Array.isArray(mapping) ||
      !isBoundedString(mapping.version) || !Object.prototype.hasOwnProperty.call(TOKEN_MAPPINGS, mapping.version)) {
    errors.push('unknown_mapping')
  } else if (!deepEqual(mapping, TOKEN_MAPPINGS[mapping.version])) {
    errors.push('mapping_mismatch')
  } else if (dto.provider !== mapping.provider) {
    errors.push('mapping_mismatch')
  }

  const usage = dto.usage
  if (typeof usage !== 'object' || usage === null || Array.isArray(usage) || !hasExactKeys(usage, USAGE_KEYS)) {
    errors.push('invalid_usage')
  } else {
    for (const k of USAGE_KEYS) {
      if (usage[k] !== null && !isSafeNonNegInt(usage[k])) errors.push('invalid_usage')
    }
  }

  const links = dto.links
  if (typeof links !== 'object' || links === null || Array.isArray(links) || !hasExactKeys(links, LINK_KEYS)) {
    errors.push('invalid_link')
  } else {
    readLink(links.providerRequest, errors, readProviderRequestRef)
    readRetryLink(links.retryPredecessor, errors)
    readLink(links.execution, errors, (ref, e) => readScopedRef(ref, e, 'executionId'))
    readLink(links.task, errors, (ref, e) => readScopedRef(ref, e, 'taskId'))
  }

  if (dto.supersedes !== null) readSourceRef(dto.supersedes, errors)

  // Cross-profile: every referenced profile must equal source.profile.
  if (source && source.profile != null) {
    const p = source.profile
    const refs = []
    if (attempt) refs.push(['attempt', attempt.profile])
    if (attemptEvidence && attemptEvidence.event) refs.push(['attemptEvidence', attemptEvidence.event.profile])
    if (links && typeof links === 'object' && !Array.isArray(links)) {
      for (const k of LINK_KEYS) {
        const l = links[k]
        if (l && l.state === 'linked' && l.ref) refs.push([k, l.ref.profile])
        if (l && l.state === 'linked' && l.evidence && l.evidence.event) refs.push([k + '.evidence', l.evidence.event.profile])
      }
    }
    if (dto.supersedes) refs.push(['supersedes', dto.supersedes.profile])
    for (const [, rp] of refs) if (rp !== p) { errors.push('cross_profile_reference'); break }
  }

  // Self-attempt evidence is valid only when attempt equals the source's event
  // portion and the source has a top part.
  if (source && attempt && attemptEvidence && attemptEvidence.kind === 'self') {
    const eventPart = { profile: source.profile, sessionId: source.sessionId, sessionVersion: source.sessionVersion,
      source: source.source, sequence: source.sequence }
    if (!deepEqual(attempt, eventPart) || !(source.part && source.part.kind === 'top')) {
      errors.push('invalid_evidence')
    }
  }

  // A linked retry predecessor cannot be the observation's own attempt.
  if (source && attempt && links && typeof links === 'object' && !Array.isArray(links) &&
      links.retryPredecessor && links.retryPredecessor.state === 'linked' && links.retryPredecessor.ref) {
    if (attemptIdOf(links.retryPredecessor.ref) === attemptIdOf(attempt)) errors.push('retry_self_reference')
  }

  if (errors.length) return { valid: false, errors }

  const ids = {
    sourceKey: sourceKeyOf(source),
    attemptId: attemptIdOf(attempt),
    observationId: observationIdOf(source),
    payloadDigest: payloadDigestOf(dto),
  }
  return { valid: true, errors: [], ids }
}

// ---- Reducer ------------------------------------------------------------

function conflictIdOf(kind, involved, incomingDigest = null) {
  return 'cf_' + sha256Hex(canonicalJson([CONTRACT, kind, [...involved].sort(), incomingDigest]))
}

function semanticClass(dto) {
  return canonicalJson([dto.attempt, dto.provider, dto.model, dto.route, dto.mapping, dto.usage, dto.links])
}

function deriveSelected(record) {
  const dto = record.dto
  const usage = dto.usage
  const mapping = dto.mapping
  const nativeTotal = usage.total
  let derivedCheck = null
  if (mapping.total && mapping.total.kind === 'sum') {
    const vals = mapping.total.dimensions.map(d => usage[d])
    if (vals.every(v => typeof v === 'number')) derivedCheck = vals.reduce((a, b) => a + b, 0)
  }
  let effectiveTotal
  let totalStatus
  if (nativeTotal != null && derivedCheck != null && nativeTotal !== derivedCheck) {
    effectiveTotal = null
    totalStatus = 'conflict'
  } else if (nativeTotal != null) {
    effectiveTotal = nativeTotal
    totalStatus = 'reported'
  } else if (derivedCheck != null) {
    effectiveTotal = derivedCheck
    totalStatus = 'derived'
  } else {
    effectiveTotal = null
    totalStatus = 'unknown'
  }
  return {
    attemptId: record.attemptId,
    sourceKey: record.sourceKey,
    observationId: record.observationId,
    native: usage,
    effectiveTotal,
    reportedTotal: nativeTotal,
    derivedCheck,
    totalStatus,
    links: {
      providerRequest: dto.links.providerRequest.state === 'linked',
      retryPredecessor: dto.links.retryPredecessor.state === 'linked',
      execution: dto.links.execution.state === 'linked',
      task: dto.links.task.state === 'linked',
    },
    cost: { status: 'unknown', reason: 'not_observed', amount: null, currency: null },
  }
}

export function createReducer() {
  const profiles = new Map()
  const counters = { inserted: 0, exactDuplicates: 0, sourceConflicts: 0, invalid: 0 }
  const lossMarks = { retention_deleted: 0, owner_deleted: 0 }

  function stateOf(profile) {
    let st = profiles.get(profile)
    if (!st) {
      st = { observations: new Map(), sourceConflicts: new Map(), purged: false }
      profiles.set(profile, st)
    }
    return st
  }

  function select(st) {
    const byAttempt = new Map()
    for (const rec of st.observations.values()) {
      if (!byAttempt.has(rec.attemptId)) byAttempt.set(rec.attemptId, [])
      byAttempt.get(rec.attemptId).push(rec)
    }
    const selected = []
    const unselected = []
    const conflicts = []
    const addConflict = (kind, attemptId, involved) => {
      const id = conflictIdOf(kind, involved)
      if (!st.sourceConflicts.has(id) && !conflicts.some(c => c.conflictId === id)) {
        conflicts.push({ conflictId: id, kind, attemptId, involved: [...involved].sort(), incomingDigest: null, detectedMs: null })
      }
    }
    for (const [attemptId, recs] of byAttempt) {
      recs.sort((a, b) => (a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0))
      let crossAttempt = false
      let pending = false
      const edgeMap = new Map()
      for (const rec of recs) {
        const s = rec.dto.supersedes
        if (s == null) continue
        const targetKey = sourceKeyOf(s)
        const target = st.observations.get(targetKey)
        if (!target) { pending = true; continue }
        if (target.attemptId !== attemptId) { crossAttempt = true; continue }
        if (!edgeMap.has(targetKey)) edgeMap.set(targetKey, [])
        edgeMap.get(targetKey).push(rec)
      }
      if (pending) { unselected.push(attemptId); continue }
      if (crossAttempt) {
        unselected.push(attemptId)
        addConflict('correction_conflict', attemptId, recs.filter(r => r.dto.supersedes != null).map(r => r.observationId))
        continue
      }
      let fork = false
      for (const [, corrections] of edgeMap) if (corrections.length > 1) { fork = true; break }
      // Cycle detection via Kahn's algorithm over correction edges.
      const nodes = recs.map(r => r.sourceKey)
      const indeg = new Map(nodes.map(n => [n, 0]))
      const adj = new Map(nodes.map(n => [n, []]))
      for (const [targetKey, corrections] of edgeMap) {
        for (const c of corrections) {
          adj.get(targetKey).push(c.sourceKey)
          indeg.set(c.sourceKey, indeg.get(c.sourceKey) + 1)
        }
      }
      const queue = nodes.filter(n => indeg.get(n) === 0)
      let seen = 0
      while (queue.length) {
        const n = queue.shift()
        seen++
        for (const m of adj.get(n)) {
          indeg.set(m, indeg.get(m) - 1)
          if (indeg.get(m) === 0) queue.push(m)
        }
      }
      const cycle = seen < nodes.length
      if (cycle || fork) {
        unselected.push(attemptId)
        addConflict('correction_conflict', attemptId, recs.filter(r => r.dto.supersedes != null).map(r => r.observationId))
        continue
      }
      const heads = recs.filter(r => !edgeMap.has(r.sourceKey))
      const classMap = new Map()
      for (const h of heads) {
        const sc = semanticClass(h.dto)
        if (!classMap.has(sc)) classMap.set(sc, [])
        classMap.get(sc).push(h)
      }
      if (classMap.size === 1) {
        const reps = classMap.values().next().value
        reps.sort((a, b) => (a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0))
        const view = deriveSelected(reps[0])
        selected.push(view)
        if (view.totalStatus === 'conflict') addConflict('total_conflict', attemptId, [reps[0].observationId])
      } else {
        unselected.push(attemptId)
        addConflict('semantic_conflict', attemptId, heads.map(h => h.observationId))
      }
    }
    return { selected, unselected, conflicts }
  }

  function snapshot(profile) {
    const base = { counters: { ...counters }, lossMarks: { ...lossMarks },
      observations: [], conflicts: [], selected: [], unselectedAttempts: [], conflictKinds: [] }
    const st = profiles.get(profile)
    if (!st) return { profile, ...base }
    const { selected, unselected, conflicts } = select(st)
    const observations = [...st.observations.values()]
      .sort((a, b) => (a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0))
    const allConflicts = [...st.sourceConflicts.values(), ...conflicts]
      .sort((a, b) => (a.conflictId < b.conflictId ? -1 : a.conflictId > b.conflictId ? 1 : 0))
    return {
      profile,
      counters: { ...counters },
      lossMarks: { ...lossMarks },
      observations,
      conflicts: allConflicts,
      selected: selected.sort((a, b) => (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0)),
      unselectedAttempts: [...unselected].sort(),
      conflictKinds: [...new Set(allConflicts.map(c => c.kind))].sort(),
    }
  }

  function view() {
    const merged = {
      counters: { ...counters },
      lossMarks: { ...lossMarks },
      observations: [],
      conflicts: [],
      selected: [],
      unselectedAttempts: [],
      conflictKinds: [],
    }
    const kinds = new Set()
    for (const profile of [...profiles.keys()].sort()) {
      const s = snapshot(profile)
      merged.observations.push(...s.observations)
      merged.conflicts.push(...s.conflicts)
      merged.selected.push(...s.selected)
      merged.unselectedAttempts.push(...s.unselectedAttempts)
      for (const k of s.conflictKinds) kinds.add(k)
    }
    merged.observations.sort((a, b) => (a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0))
    merged.conflicts.sort((a, b) => (a.conflictId < b.conflictId ? -1 : a.conflictId > b.conflictId ? 1 : 0))
    merged.selected.sort((a, b) => (a.attemptId < b.attemptId ? -1 : a.attemptId > b.attemptId ? 1 : 0))
    merged.unselectedAttempts.sort()
    merged.conflictKinds = [...kinds].sort()
    return merged
  }

  function ingest(dto, receivedAtMs) {
    const v = validateObservation(dto)
    if (!v.valid) {
      counters.invalid++
      return { status: 'invalid', code: v.errors[0], errors: v.errors }
    }
    const { ids } = v
    const st = stateOf(dto.source.profile)
    if (st.purged) {
      counters.invalid++
      return { status: 'invalid', code: 'owner_purged', errors: ['owner_purged'] }
    }
    const existing = st.observations.get(ids.sourceKey)
    if (existing) {
      if (existing.payloadDigest === ids.payloadDigest) {
        counters.exactDuplicates++
        return { status: 'duplicate', observationId: ids.observationId, sourceKey: ids.sourceKey, attemptId: ids.attemptId }
      }
      counters.sourceConflicts++
      const conflictId = conflictIdOf('source_conflict', [ids.sourceKey], ids.payloadDigest)
      if (!st.sourceConflicts.has(conflictId)) {
        st.sourceConflicts.set(conflictId, {
          conflictId, kind: 'source_conflict', attemptId: ids.attemptId,
          involved: [ids.sourceKey], incomingDigest: ids.payloadDigest,
          originalDigest: existing.payloadDigest, incoming: dto, detectedMs: receivedAtMs,
        })
      }
      return { status: 'source_conflict', conflictId, observationId: ids.observationId, sourceKey: ids.sourceKey, attemptId: ids.attemptId }
    }
    counters.inserted++
    st.observations.set(ids.sourceKey, {
      observationId: ids.observationId, sourceKey: ids.sourceKey, attemptId: ids.attemptId,
      payloadDigest: ids.payloadDigest, receivedAtMs, observedAtMs: dto.observedAtMs,
      source: dto.source, attempt: dto.attempt, dto,
    })
    return { status: 'inserted', observationId: ids.observationId, sourceKey: ids.sourceKey, attemptId: ids.attemptId }
  }

  function prune(nowMs, retentionDays) {
    const cutoff = nowMs - retentionDays * 86400000
    let removed = 0
    for (const st of profiles.values()) {
      if (st.purged) continue
      const byAttempt = new Map()
      for (const rec of st.observations.values()) {
        if (!byAttempt.has(rec.attemptId)) byAttempt.set(rec.attemptId, [])
        byAttempt.get(rec.attemptId).push(rec)
      }
      for (const [, recs] of byAttempt) {
        const anchor = Math.max(...recs.map(r => r.observedAtMs))
        if (anchor >= cutoff) continue
        const sourceKeys = new Set(recs.map(r => r.sourceKey))
        for (const r of recs) st.observations.delete(r.sourceKey)
        for (const c of [...st.sourceConflicts.values()]) {
          if (c.involved.some(sk => sourceKeys.has(sk))) st.sourceConflicts.delete(c.conflictId)
        }
        removed++
      }
    }
    lossMarks.retention_deleted += removed
    return removed
  }

  function purgeProfile(profile) {
    const st = profiles.get(profile)
    if (!st) return { removedObservations: 0, removedConflicts: 0 }
    const attempts = new Set([...st.observations.values()].map(r => r.attemptId)).size
    const removedObservations = st.observations.size
    const removedConflicts = st.sourceConflicts.size
    st.observations.clear()
    st.sourceConflicts.clear()
    st.purged = true
    lossMarks.owner_deleted += attempts
    return { removedObservations, removedConflicts }
  }

  return { ingest, prune, purgeProfile, snapshot, view, counters, lossMarks }
}

// ---- Coverage -----------------------------------------------------------

const DIMENSIONS = ['input', 'output', 'total', 'cacheRead', 'cacheWrite', 'reasoning']

function fraction(n, d) {
  return d === 0
    ? { numerator: 0, denominator: 0, ratio: null, status: 'not_applicable' }
    : { numerator: n, denominator: d, ratio: null, status: 'ok' }
}

export function coverageReport(manifest, view, lossMarks) {
  if (!manifest) return null
  const expectedSources = manifest.expectedSources ?? []
  const expectedAttempts = manifest.expectedAttempts ?? []
  const expectedRetryAttempts = manifest.expectedRetryAttempts ?? []
  const expectedTaskAttempts = manifest.expectedTaskAttempts ?? []

  const expectedSourceKeys = expectedSources.map(sourceKeyOf)
  const expectedAttemptIds = expectedAttempts.map(attemptIdOf)
  const expectedRetryIds = expectedRetryAttempts.map(attemptIdOf)
  const expectedTaskIds = expectedTaskAttempts.map(attemptIdOf)

  const obsBySourceKey = new Map(view.observations.map(o => [o.sourceKey, o]))
  const obsByAttempt = new Map()
  for (const o of view.observations) {
    if (!obsByAttempt.has(o.attemptId)) obsByAttempt.set(o.attemptId, [])
    obsByAttempt.get(o.attemptId).push(o)
  }
  const selectedByAttempt = new Map(view.selected.map(s => [s.attemptId, s]))
  const sourceConflictKeys = new Set(
    view.conflicts.filter(c => c.kind === 'source_conflict').map(c => c.involved[0]),
  )

  let sourceCount = 0
  for (const sk of expectedSourceKeys) if (obsBySourceKey.has(sk) || sourceConflictKeys.has(sk)) sourceCount++
  const sources = fraction(sourceCount, expectedSourceKeys.length)

  let observedCount = 0
  for (const id of expectedAttemptIds) if (obsByAttempt.has(id)) observedCount++
  const attemptsObserved = fraction(observedCount, expectedAttemptIds.length)

  const selectedExpectedIds = []
  for (const id of expectedAttemptIds) if (selectedByAttempt.has(id)) selectedExpectedIds.push(id)
  const selected = fraction(selectedExpectedIds.length, expectedAttemptIds.length)

  const nativeSelected = {}
  const nativeExpected = {}
  const sumsNative = {}
  for (const d of DIMENSIONS) {
    let known = 0
    let sum = 0
    for (const id of selectedExpectedIds) {
      const val = selectedByAttempt.get(id).native[d]
      if (typeof val === 'number') { known++; sum += val }
    }
    nativeSelected[d] = fraction(known, selectedExpectedIds.length)
    nativeExpected[d] = fraction(known, expectedAttemptIds.length)
    sumsNative[d] = { sum, count: known }
  }

  let etKnown = 0
  let etSum = 0
  for (const id of selectedExpectedIds) {
    const val = selectedByAttempt.get(id).effectiveTotal
    if (typeof val === 'number') { etKnown++; etSum += val }
  }
  const effectiveTotal = {
    selected: fraction(etKnown, selectedExpectedIds.length),
    expected: fraction(etKnown, expectedAttemptIds.length),
  }

  const linkCount = (ids, pred) => {
    let n = 0
    for (const id of ids) { const s = selectedByAttempt.get(id); if (s && pred(s)) n++ }
    return n
  }
  const links = {
    providerRequest: fraction(linkCount(expectedAttemptIds, s => s.links.providerRequest), expectedAttemptIds.length),
    execution: fraction(linkCount(expectedAttemptIds, s => s.links.execution), expectedAttemptIds.length),
    task: fraction(linkCount(expectedTaskIds, s => s.links.task), expectedTaskIds.length),
    retry: fraction(linkCount(expectedRetryIds, s => s.links.retryPredecessor), expectedRetryIds.length),
  }

  const cost = { exact: fraction(0, expectedAttemptIds.length), unknown: expectedAttemptIds.length }

  return {
    sources,
    attemptsObserved,
    selected,
    native: { selected: nativeSelected, expected: nativeExpected },
    effectiveTotal,
    links,
    cost,
    sums: { native: sumsNative, effectiveTotal: { sum: etSum, count: etKnown } },
    lossMarks: {
      capture_dropped: lossMarks?.capture_dropped ?? 0,
      queue_dropped: lossMarks?.queue_dropped ?? 0,
      invalid: lossMarks?.invalid ?? 0,
      retention_deleted: lossMarks?.retention_deleted ?? 0,
      owner_deleted: lossMarks?.owner_deleted ?? 0,
    },
  }
}

// ---- Legacy numeric classification -------------------------------------

export function classifyLegacyNumeric(value) {
  const result = classification => ({ classification, exact: false, amount: null, currency: null })
  if (value === null || value === undefined) return result('unknown')
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return result('invalid_legacy_cost')
    return result('legacy_unvalidated_nonexact')
  }
  if (typeof value === 'string') return result('legacy_unvalidated_nonexact')
  if (typeof value !== 'object' || Array.isArray(value)) return result('invalid_legacy_cost')
  const amount = value.amount
  if (amount === undefined || amount === null) return result('unknown')
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount) || amount < 0) return result('invalid_legacy_cost')
    if (/^[A-Z]{3}$/.test(value.currency ?? '') && ['provider', 'estimate'].includes(value.source)) {
      return result('legacy_numeric_nonexact')
    }
    return result('invalid_legacy_cost')
  }
  return result('legacy_unvalidated_nonexact')
}
