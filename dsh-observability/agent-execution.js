import { createHash, randomUUID } from 'node:crypto'

export const AGENT_EXECUTION_KIND = 'agent-execution'
const VERSION = 1
const MAX_SOURCES = 32
const MAX_MERGED_SOURCES = 64
const READ_TIMEOUT_MS = 1500
const MAX_PENDING_RECORDS = 128
const MAX_CONCURRENT_RUNS = 8

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'timeout', 'aborted'])
const STATUSES = new Set(['running', ...TERMINAL])
const STORED_STATUSES = new Set(['unknown', ...STATUSES])
const COVERAGE = new Set(['full', 'partial', 'unknown'])
const SOURCE_KINDS = new Set(['parent-model-attempt', 'child-model-attempt', 'provider-billing'])
const CLEANUP_STATES = new Set(['quiescent', 'incomplete', 'unknown'])
const ERROR_CATEGORIES = new Set([
  'denied', 'agent-unauthorized', 'model-unauthorized', 'unsupported',
  'invalid-request', 'unavailable', 'timeout', 'cancelled', 'protocol',
  'transport', 'process', 'remote-limit', 'refusal', 'invalid-result',
  'cleanup', 'unknown',
])
const STOP_REASONS = new Set([
  'completed', 'denied', 'cancelled', 'deadline', 'error', 'cleanup',
  'refusal', 'remote-limit',
])
const REVIEW_OUTCOMES = new Set([
  'accepted', 'rework', 'pass', 'changes_requested', 'not_reviewed', 'unknown',
])
const USAGE_METRICS = ['inputTokens', 'outputTokens', 'cachedTokens']
const MODEL_FIELDS = new Set(['actualModel', 'requestedModel', 'recommendedModel', 'selectedModel'])

const ID_RE = /^[\w.@:+-]{1,180}$/
const MODEL_RE = /^[\w.@:+-]+(?:\/[\w.@:+-]+)*$/
const CURRENCY_RE = /^[A-Z]{3}$/
const AMOUNT_RE = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/

const INVALID = Symbol('invalid')
const CONFIG_KEYS = new Set(['enabled'])
const INPUT_KEYS = new Set([
  'runId', 'nativeRunId', 'requestedAgent', 'requestedModel', 'recommendedAgent',
  'recommendedModel', 'actualAgent', 'runtime', 'actualModel', 'selectedModel', 'recommendationId',
  'sessionId', 'externalSessionId', 'producer', 'eventId', 'startedMs', 'endedMs',
  'status', 'stopReason', 'errorCategory', 'cleanup', 'reviewOutcome', 'reworkCount',
  'usage', 'cost',
])
const FILL_FIELDS = [
  'nativeRunId', 'requestedAgent', 'requestedModel', 'recommendedAgent',
  'recommendedModel', 'actualAgent', 'runtime', 'actualModel', 'selectedModel', 'recommendationId',
  'sessionId', 'externalSessionId', 'producer',
]

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const hasOnly = (value, allowed, required = []) =>
  isObject(value) && required.every(key => Object.hasOwn(value, key)) &&
  Object.keys(value).every(key => allowed.has(key))
const nonNegativeInt = value => Number.isSafeInteger(value) && value >= 0
const epochMs = value => value === undefined || value === null ? null : nonNegativeInt(value) ? value : INVALID

function identifier(value, model = false) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > 180 || value.includes('..')) return INVALID
  return (model ? MODEL_RE : ID_RE).test(value) ? value : INVALID
}

export function agentExecutionSettings(raw) {
  if (raw === undefined) return { enabled: false }
  if (!hasOnly(raw, CONFIG_KEYS)) throw Error('Invalid agentExecution configuration')
  const enabled = raw.enabled ?? false
  if (typeof enabled !== 'boolean') throw Error('Invalid agentExecution.enabled')
  return { enabled }
}

function measurementSource(raw) {
  if (!hasOnly(raw, new Set(['kind', 'providerId', 'attemptId']), ['kind', 'providerId', 'attemptId']))
    return INVALID
  if (!SOURCE_KINDS.has(raw.kind)) return INVALID
  const providerId = identifier(raw.providerId)
  const attemptId = identifier(raw.attemptId)
  if (providerId === INVALID || attemptId === INVALID || providerId === null || attemptId === null) return INVALID
  return { kind: raw.kind, providerId, attemptId }
}

function sourceKey(entry, withCurrency = false) {
  const key = [entry.source.kind, entry.source.providerId, entry.source.attemptId]
  return JSON.stringify(withCurrency ? [...key, entry.currency] : key)
}

function usageOf(raw, maxCount = MAX_SOURCES) {
  if (raw === undefined || raw === null) return null
  if (!hasOnly(raw, new Set(['coverage', 'sources']), ['sources']) ||
      !Array.isArray(raw.sources) || raw.sources.length > maxCount) return INVALID
  const coverage = raw.coverage === undefined ? 'unknown' : raw.coverage
  if (!COVERAGE.has(coverage)) return INVALID
  const sources = []
  for (const entry of raw.sources) {
    if (!hasOnly(entry, new Set(['source', ...USAGE_METRICS]), ['source'])) return INVALID
    const source = measurementSource(entry.source)
    if (source === INVALID) return INVALID
    const out = { source }
    for (const field of USAGE_METRICS) {
      const value = entry[field]
      if (value !== undefined && value !== null && !nonNegativeInt(value)) return INVALID
      out[field] = value ?? null
    }
    sources.push(out)
  }
  sources.sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)))
  return { coverage, sources }
}

function costOf(raw, maxCount = MAX_SOURCES) {
  if (raw === undefined || raw === null) return null
  if (!hasOnly(raw, new Set(['coverage', 'sources']), ['sources']) ||
      !Array.isArray(raw.sources) || raw.sources.length > maxCount) return INVALID
  const coverage = raw.coverage === undefined ? 'unknown' : raw.coverage
  if (!COVERAGE.has(coverage)) return INVALID
  const sources = []
  for (const entry of raw.sources) {
    if (!hasOnly(entry, new Set(['source', 'currency', 'amount']), ['source'])) return INVALID
    const source = measurementSource(entry.source)
    if (source === INVALID) return INVALID
    const currency = entry.currency === undefined || entry.currency === null ? null
      : typeof entry.currency === 'string' && CURRENCY_RE.test(entry.currency) ? entry.currency : INVALID
    if (currency === INVALID) return INVALID
    let amount = null
    if (entry.amount !== undefined && entry.amount !== null) {
      if (typeof entry.amount === 'number' && Number.isFinite(entry.amount) && entry.amount >= 0 && entry.amount <= 1e9)
        amount = String(entry.amount)
      else if (typeof entry.amount === 'string' && entry.amount.length <= 40 && AMOUNT_RE.test(entry.amount))
        amount = entry.amount
      else return INVALID
    }
    if (currency === null && amount !== null) return INVALID
    sources.push({ source, currency, amount })
  }
  sources.sort((a, b) => sourceKey(a, true).localeCompare(sourceKey(b, true)))
  return { coverage, sources }
}

function normalizeInput(input) {
  if (!hasOnly(input, INPUT_KEYS, ['runId'])) return INVALID
  const runId = identifier(input.runId)
  if (runId === INVALID || runId === null) return INVALID
  const out = { runId }
  for (const field of FILL_FIELDS) {
    const value = identifier(input[field], MODEL_FIELDS.has(field))
    if (value === INVALID) return INVALID
    out[field] = value
  }
  const eventId = identifier(input.eventId)
  if (eventId === INVALID) return INVALID
  out.eventId = eventId
  out.startedMs = epochMs(input.startedMs)
  out.endedMs = epochMs(input.endedMs)
  if (out.startedMs === INVALID || out.endedMs === INVALID) return INVALID
  if (input.status !== undefined && input.status !== null && !STATUSES.has(input.status)) return INVALID
  out.status = input.status ?? null
  if (input.stopReason !== undefined && input.stopReason !== null && !STOP_REASONS.has(input.stopReason)) return INVALID
  out.stopReason = input.stopReason ?? null
  if (input.errorCategory !== undefined && input.errorCategory !== null && !ERROR_CATEGORIES.has(input.errorCategory)) return INVALID
  out.errorCategory = input.errorCategory ?? null
  if (input.cleanup !== undefined && input.cleanup !== null && !CLEANUP_STATES.has(input.cleanup)) return INVALID
  out.cleanup = input.cleanup ?? null
  if (input.reviewOutcome !== undefined && input.reviewOutcome !== null && !REVIEW_OUTCOMES.has(input.reviewOutcome)) return INVALID
  out.reviewOutcome = input.reviewOutcome ?? null
  if (input.reworkCount !== undefined && input.reworkCount !== null && !nonNegativeInt(input.reworkCount)) return INVALID
  out.reworkCount = input.reworkCount ?? null
  out.usage = usageOf(input.usage)
  out.cost = costOf(input.cost)
  if (out.usage === INVALID || out.cost === INVALID) return INVALID
  return out
}

function combineCoverage(left, right, conflict) {
  if (!left) return right ?? null
  if (!right) return left
  if (left === 'unknown' || right === 'unknown') return 'unknown'
  if (conflict || left === 'partial' || right === 'partial') return 'partial'
  return 'full'
}

function cleanSourceEntry(entry, currencyKey) {
  const source = { kind: entry.source.kind, providerId: entry.source.providerId, attemptId: entry.source.attemptId }
  if (currencyKey) {
    return { source, currency: entry.currency ?? null, amount: entry.amount ?? null }
  }
  const out = { source }
  for (const field of USAGE_METRICS) out[field] = entry[field] ?? null
  return out
}

function mergeSources(previous, incoming, currencyKey) {
  const fields = currencyKey ? ['amount'] : USAGE_METRICS
  const map = new Map()
  for (const raw of previous ?? []) {
    const entry = cleanSourceEntry(raw, currencyKey)
    map.set(sourceKey(entry, currencyKey), entry)
  }
  let conflict = false
  for (const raw of incoming ?? []) {
    const entry = cleanSourceEntry(raw, currencyKey)
    const key = sourceKey(entry, currencyKey)
    const existing = map.get(key)
    if (!existing) {
      if (map.size >= MAX_MERGED_SOURCES) { conflict = true; continue }
      map.set(key, entry)
      continue
    }
    for (const field of fields) {
      // json_patch or prior sparse rows may omit unknown keys (undefined) instead of storing null.
      if (existing[field] == null && entry[field] != null) existing[field] = entry[field]
      else if (existing[field] != null && entry[field] != null && existing[field] !== entry[field]) conflict = true
    }
  }
  const sources = [...map.values()].sort((a, b) =>
    sourceKey(a, currencyKey).localeCompare(sourceKey(b, currencyKey)))
  return { sources, conflict }
}

function mergeUsage(previous, incoming) {
  if (!previous && !incoming) return null
  const { sources, conflict } = mergeSources(previous?.sources, incoming?.sources, false)
  return { coverage: combineCoverage(previous?.coverage, incoming?.coverage, conflict), sources }
}

function mergeCost(previous, incoming) {
  if (!previous && !incoming) return null
  const { sources, conflict } = mergeSources(previous?.sources, incoming?.sources, true)
  return { coverage: combineCoverage(previous?.coverage, incoming?.coverage, conflict), sources }
}

function enumUpdate(previous, incoming) {
  if (incoming === null || incoming === 'unknown') return previous ?? (incoming ?? null)
  return incoming
}

export function mergeAgentExecution(previous, incoming) {
  const base = previous ?? {}
  const patch = { agentExecution: 1, runId: incoming.runId }
  for (const field of FILL_FIELDS) patch[field] = base[field] ?? incoming[field] ?? null

  const starts = [base.start, incoming.startedMs].filter(value => value !== null && value !== undefined)
  patch.start = starts.length ? Math.min(...starts) : null

  const prevTerminal = base.status != null && TERMINAL.has(base.status)
  const incTerminal = incoming.status != null && TERMINAL.has(incoming.status)
  const sameTerminal = prevTerminal && incTerminal && incoming.status === base.status
  if (prevTerminal) {
    patch.status = base.status
    patch.end = base.end ?? (sameTerminal ? incoming.endedMs ?? null : null)
  } else if (incTerminal) {
    patch.status = incoming.status
    patch.end = incoming.endedMs ?? base.end ?? null
  } else {
    patch.end = base.end ?? incoming.endedMs ?? null
    patch.status = patch.end != null ? (base.status && base.status !== 'running' ? base.status : 'unknown')
      : patch.start != null || incoming.status === 'running' ? 'running' : 'unknown'
  }

  patch.executionObserved = patch.start != null || patch.end != null || patch.status !== 'unknown'
  const canBackfillOutcome = !prevTerminal || sameTerminal
  patch.stopReason = base.stopReason ?? (canBackfillOutcome ? incoming.stopReason ?? null : null)
  patch.errorCategory = base.errorCategory ?? (canBackfillOutcome ? incoming.errorCategory ?? null : null)
  patch.cleanup = enumUpdate(base.cleanup, incoming.cleanup)
  patch.reviewOutcome = enumUpdate(base.reviewOutcome, incoming.reviewOutcome)
  // reworkCount is an absolute reported total, never a delta to accumulate.
  patch.reworkCount = incoming.reworkCount ?? base.reworkCount ?? null
  patch.usage = mergeUsage(base.usage ?? null, incoming.usage)
  patch.cost = mergeCost(base.cost ?? null, incoming.cost)
  return patch
}

function sumMetric(entries, field) {
  let total = 0
  for (const entry of entries) {
    if (entry[field] == null) return null
    total += Number(entry[field])
  }
  return total
}

function usageTotals(usage) {
  if (!usage?.sources?.length) return []
  const groups = new Map()
  for (const entry of usage.sources) {
    const list = groups.get(entry.source.kind) ?? []
    list.push(entry)
    groups.set(entry.source.kind, list)
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([sourceKind, entries]) => ({
    sourceKind,
    sources: entries.length,
    inputTokens: sumMetric(entries, 'inputTokens'),
    outputTokens: sumMetric(entries, 'outputTokens'),
    cachedTokens: sumMetric(entries, 'cachedTokens'),
  }))
}

function costTotals(cost) {
  if (!cost?.sources?.length) return []
  const groups = new Map()
  for (const entry of cost.sources) {
    const key = JSON.stringify([entry.currency, entry.source.kind])
    const group = groups.get(key) ?? { currency: entry.currency, sourceKind: entry.source.kind, entries: [] }
    group.entries.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()]
    .sort((a, b) => (a.currency ?? '').localeCompare(b.currency ?? '') || a.sourceKind.localeCompare(b.sourceKind))
    .map(group => ({
      currency: group.currency,
      sourceKind: group.sourceKind,
      sources: group.entries.length,
      amount: group.currency === null ? null : sumMetric(group.entries, 'amount'),
    }))
}

function shapeRow(row) {
  const out = { runId: row.runId, status: row.status }
  for (const field of [...FILL_FIELDS]) out[field] = row[field] ?? null
  out.executionObserved = row.executionObserved === true
  out.startedMs = row.start ?? null
  out.endedMs = row.end ?? null
  out.latencyMs = row.start != null && row.end != null && row.end >= row.start ? row.end - row.start : null
  out.stopReason = row.stopReason ?? null
  out.errorCategory = row.errorCategory ?? null
  out.cleanup = row.cleanup ?? null
  out.reviewOutcome = row.reviewOutcome ?? null
  out.reworkCount = row.reworkCount ?? null
  out.usage = row.usage && Array.isArray(row.usage.sources)
    ? { coverage: row.usage.coverage ?? 'unknown', sources: row.usage.sources.map(e => cleanSourceEntry(e, false)) }
    : null
  out.cost = row.cost && Array.isArray(row.cost.sources)
    ? { coverage: row.cost.coverage ?? 'unknown', sources: row.cost.sources.map(e => cleanSourceEntry(e, true)) }
    : null
  out.usageTotals = usageTotals(row.usage)
  out.costTotals = costTotals(row.cost)
  return out
}

function stableJson(value) {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']'
  if (isObject(value)) return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + stableJson(value[key])).join(',') + '}'
  return JSON.stringify(value)
}

const digest = value => createHash('sha256').update(value).digest('hex')
const sessionKey = runId => 'agx_' + digest(runId).slice(0, 40)

function validStoredRow(row, runId) {
  if (!isObject(row) || row.agentExecution !== 1 || row.runId !== runId) return INVALID
  if (typeof row.status !== 'string' || !STORED_STATUSES.has(row.status)) return INVALID
  if (typeof row.executionObserved !== 'boolean') return INVALID
  for (const field of ['start', 'end']) {
    if (row[field] != null && !nonNegativeInt(row[field])) return INVALID
  }
  for (const field of FILL_FIELDS) {
    if (row[field] != null && identifier(row[field], MODEL_FIELDS.has(field)) !== row[field]) return INVALID
  }
  if (row.stopReason != null && !STOP_REASONS.has(row.stopReason)) return INVALID
  if (row.errorCategory != null && !ERROR_CATEGORIES.has(row.errorCategory)) return INVALID
  if (row.cleanup != null && !CLEANUP_STATES.has(row.cleanup)) return INVALID
  if (row.reviewOutcome != null && !REVIEW_OUTCOMES.has(row.reviewOutcome)) return INVALID
  if (row.reworkCount != null && !nonNegativeInt(row.reworkCount)) return INVALID
  if (row.latencyMs != null && !nonNegativeInt(row.latencyMs)) return INVALID
  const usage = row.usage == null ? null : usageOf(row.usage, MAX_MERGED_SOURCES)
  const cost = row.cost == null ? null : costOf(row.cost, MAX_MERGED_SOURCES)
  if (usage === INVALID || cost === INVALID) return INVALID
  return { ...row, usage, cost }
}

const positiveIntOr = (value, fallback) =>
  Number.isSafeInteger(value) && value >= 1 ? value : fallback

export function createAgentExecutionEvidence({
  writer,
  readTimeoutMs = READ_TIMEOUT_MS,
  maxPendingRecords = MAX_PENDING_RECORDS,
  maxConcurrentRuns = MAX_CONCURRENT_RUNS,
}) {
  const timeoutMs = Number.isFinite(readTimeoutMs) && readTimeoutMs >= 0 ? readTimeoutMs : READ_TIMEOUT_MS
  const maxPending = positiveIntOr(maxPendingRecords, MAX_PENDING_RECORDS)
  const maxConcurrent = positiveIntOr(maxConcurrentRuns, MAX_CONCURRENT_RUNS)
  const tails = new Map()
  const slotWaiters = []
  let pending = 0, active = 0

  function acquireSlot() {
    if (active < maxConcurrent) { active++; return Promise.resolve() }
    return new Promise(resolve => slotWaiters.push(resolve))
  }

  function releaseSlot() {
    const wake = slotWaiters.shift()
    if (wake) wake()
    else active--
  }

  function enqueue(runId, task) {
    if (pending >= maxPending) return Promise.resolve({ accepted: false, reason: 'busy' })
    pending++
    const prev = tails.get(runId) ?? Promise.resolve()
    const finish = value => {
      pending--
      if (tails.get(runId) === run) tails.delete(runId)
      return value
    }
    const run = prev.then(async () => {
      await acquireSlot()
      try {
        return await task()
      } catch {
        return { accepted: false, reason: 'unavailable' }
      } finally {
        releaseSlot()
      }
    }).then(
      value => finish(value),
      () => finish({ accepted: false, reason: 'unavailable' }),
    )
    tails.set(runId, run)
    return run
  }

  // Every record flushes and reads persisted state (no merged-state cache). A
  // duplicate eventId variant is rejected by the events primary key in SQLite and
  // therefore cannot leave polluted merge state behind for later events.
  async function previousFor(runId) {
    let timer
    const timeoutToken = Symbol('timeout')
    try {
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve(timeoutToken), timeoutMs)
        timer.unref?.()
      })
      const result = await Promise.race([
        writer.query({ view: 'agent-execution', runId, limit: 1 }),
        timeout,
      ])
      if (result === timeoutToken || !isObject(result) || !Array.isArray(result.rows) ||
          result.rows.length > 1 || result.more === true) {
        return { ok: false }
      }
      if (result.rows.length === 0) return { ok: true, previous: null }
      const row = validStoredRow(result.rows[0], runId)
      return row === INVALID ? { ok: false } : { ok: true, previous: row }
    } catch {
      return { ok: false }
    } finally {
      clearTimeout(timer)
    }
  }

  function buildRow(incoming, patch) {
    const { eventId, ...hashable } = incoming
    const seq = eventId !== null ? 'e:' + eventId : 'h:' + digest(stableJson(hashable))
    return {
      schemaVersion: 1,
      sid: sessionKey(incoming.runId),
      version: VERSION,
      source: 'agent-execution',
      seq,
      time: incoming.endedMs ?? incoming.startedMs ?? patch.end ?? patch.start ?? Date.now(),
      kind: AGENT_EXECUTION_KIND,
      id: incoming.runId,
      turn: null,
      step: null,
      parent: null,
      child: 0,
      depth: 0,
      patch,
    }
  }

  async function recordOne(input) {
    try {
      const incoming = normalizeInput(input)
      if (incoming === INVALID) return { accepted: false, reason: 'invalid' }
      const lookup = await previousFor(incoming.runId)
      if (!lookup.ok) return { accepted: false, reason: 'unavailable' }
      const patch = mergeAgentExecution(lookup.previous, incoming)
      if (!writer.push(buildRow(incoming, patch))) return { accepted: false, reason: 'dropped' }
      return { accepted: true }
    } catch {
      return { accepted: false, reason: 'unavailable' }
    }
  }

  async function reviewOne(runId, recommendationId, outcome) {
    const lookup = await previousFor(runId)
    if (!lookup.ok) return { accepted: false, reason: 'unavailable' }
    const base = lookup.previous
    if (base.executionObserved !== true || base.recommendationId !== recommendationId)
      return { accepted: true, updated: 0 }
    if (base.reviewOutcome === outcome) return { accepted: true, updated: 0 }
    const eventId = 'review:' + randomUUID()
    const incoming = normalizeInput({ runId, eventId, reviewOutcome: outcome })
    if (incoming === INVALID) return { accepted: false, reason: 'invalid' }
    const patch = mergeAgentExecution(base, incoming)
    if (!writer.push(buildRow(incoming, patch))) return { accepted: false, reason: 'dropped' }
    return { accepted: true, updated: 1 }
  }

  async function review(input) {
    try {
      if (!hasOnly(input, new Set(['recommendationId', 'outcome']), ['recommendationId', 'outcome']))
        return { accepted: false, reason: 'invalid' }
      const recommendationId = identifier(input.recommendationId)
      if (recommendationId === INVALID || recommendationId === null) return { accepted: false, reason: 'invalid' }
      if (input.outcome !== 'accepted' && input.outcome !== 'rework') return { accepted: false, reason: 'invalid' }
      let result
      try {
        result = await writer.query({ view: 'agent-execution', recommendationId, limit: 100 })
      } catch {
        return { accepted: false, reason: 'unavailable' }
      }
      if (!isObject(result) || !Array.isArray(result.rows)) return { accepted: false, reason: 'unavailable' }
      const rows = result.rows.slice(0, 100)
      const truncated = result.more === true || result.rows.length > 100
      let updated = 0, failed = 0
      for (const row of rows) {
        if (!isObject(row) || row.executionObserved !== true || row.recommendationId !== recommendationId) continue
        if (typeof row.runId !== 'string' || validStoredRow(row, row.runId) === INVALID) continue
        const outcome = await enqueue(row.runId, () => reviewOne(row.runId, recommendationId, input.outcome))
        if (outcome.accepted) updated += outcome.updated
        else failed++
      }
      return failed > 0
        ? { accepted: false, reason: 'unavailable', updated }
        : { accepted: true, updated, truncated }
    } catch {
      return { accepted: false, reason: 'unavailable' }
    }
  }

  return {
    record(input) {
      let key = ''
      try { if (isObject(input) && typeof input.runId === 'string') key = input.runId } catch {}
      return enqueue(key, () => recordOne(input)).catch(() => ({ accepted: false, reason: 'unavailable' }))
    },
    review,
    async inspect(query) {
      if (!hasOnly(query, new Set(['runId', 'recommendationId', 'sessionId', 'limit'])) ||
          (query.runId == null && query.recommendationId == null && query.sessionId == null))
        throw Error('Invalid agent execution query')
      for (const key of ['runId', 'recommendationId', 'sessionId']) {
        if (query[key] != null && identifier(query[key]) !== query[key]) throw Error('Invalid agent execution query')
      }
      const limit = query.limit === undefined ? 50 : query.limit
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('Invalid limit')
      const result = await writer.query({
        view: 'agent-execution',
        runId: query.runId ?? null,
        recommendationId: query.recommendationId ?? null,
        sessionId: query.sessionId ?? null,
        limit,
      })
      if (!result || !Array.isArray(result.rows)) throw Error('Agent execution query unavailable')
      return result.rows.map(shapeRow)
    },
  }
}
