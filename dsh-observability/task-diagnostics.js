export const TASK_DIAGNOSTICS_SCHEMA = 'dsh-task-diagnostics/v1'

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const MAX_RAW_EVENTS = 5_000
const MAX_TIMELINE_EVENTS = 500
const MAX_ATTEMPTS = 500
const MAX_RECENT_FAILURES = 20
const MAX_NODES = 2_000
const MAX_GROUP_SUMMARIES = 200
const MAX_SAMPLES = 100

const USAGE_FIELDS = ['input', 'output', 'total', 'cacheRead', 'cacheWrite', 'reasoning']
const AGENT_ROUTE_FIELDS = ['agentId', 'providerId', 'provider', 'toolName', 'runtime', 'model', 'modelSource', 'staticModel', 'revision']
const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN'])
const SETTLED_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED'])
const RECOVERY_EVENT_TYPES = new Set([
  'node.reconciled', 'graph.paused', 'graph.resumed', 'graph.pause_requested',
  'graph.cancelled', 'graph.replanned', 'checkpoint.created',
])
const RETRIEVAL_EVENT_TYPES = new Set([
  'retrieval.completed', 'retrieval.finished', 'context.retrieval', 'context.retrieved',
  'memory.retrieved', 'memory.search.completed', 'memory.completed',
])
const MODEL_USAGE_EVENT_TYPES = new Set([
  'node.completed', 'model.completed', 'model.usage', 'model.attempt.completed', 'attempt.completed',
  'node.failed', 'node.cancelled', 'node.usage', 'attempt.failed', 'attempt.cancelled',
])
const BLOCK_REASON_CODES = new Set([
  'dependency-failed', 'upstream-result-unavailable', 'resource-unresolved', 'reconcile-unknown-outcome', 'approval-required',
])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function nonNegInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function finiteNonNeg(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function epochMs(value) {
  if (nonNegInt(value) !== null) return value
  if (typeof value !== 'string' || value.trim() === '') return null
  const numeric = Number(value)
  if (Number.isSafeInteger(numeric) && numeric >= 0) return numeric
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function cleanString(value, max = 256) {
  if (typeof value !== 'string' || !value || value.length > max) return null
  if (/[\u0000-\u001f\u007f]/.test(value)) return null
  return value
}

function safeId(value, max = 200) {
  const text = cleanString(value, max)
  if (!text || /^(\/|\\|~\/|file:\/\/)/i.test(text)) return null
  return text
}

function safeToken(value, fallback = null, max = 128) {
  const text = cleanString(value, max)
  if (!text || !/^[A-Za-z0-9_.:@+-]+$/.test(text)) return fallback
  return text
}

function safeModel(value) {
  const text = cleanString(value, 200)
  if (!text || /\s/.test(text)) return null
  return text
}

function safeResources(value) {
  if (!Array.isArray(value)) return []
  return value.map(item => safeToken(item, null)).filter(Boolean).slice(0, 32)
}

function durationBetween(startedAt, endedAt) {
  return startedAt !== null && endedAt !== null && startedAt !== undefined && endedAt !== undefined
    ? Math.max(0, endedAt - startedAt) : null
}

function sumKnown(values) {
  let sum = 0
  let known = 0
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value
      known++
    }
  }
  return { sum: known ? sum : null, known }
}

function coverageOf(covered, expected) {
  if (expected <= 0 || covered <= 0) return 'unknown'
  return covered >= expected ? 'full' : 'partial'
}

function normalizeUsage(raw) {
  if (!isObject(raw)) return null
  const pick = (...keys) => {
    for (const key of keys) {
      const value = nonNegInt(raw[key])
      if (value !== null) return value
    }
    return null
  }
  const usage = {
    input: pick('input', 'inputTokens', 'promptTokens'),
    output: pick('output', 'outputTokens', 'completionTokens'),
    total: pick('total', 'totalTokens'),
    cacheRead: pick('cacheRead', 'cacheReadTokens', 'cachedTokens'),
    cacheWrite: pick('cacheWrite', 'cacheWriteTokens'),
    reasoning: pick('reasoning', 'reasoningTokens'),
  }
  if (!USAGE_FIELDS.some(field => usage[field] !== null)) return null
  usage.inputTokens = usage.input
  usage.outputTokens = usage.output
  usage.totalTokens = usage.total
  return usage
}

function mergeUsage(primary, secondary) {
  if (!primary) return secondary ?? null
  if (!secondary) return { ...primary }
  const merged = { ...primary }
  for (const field of USAGE_FIELDS) {
    if (merged[field] === null && secondary[field] !== null) merged[field] = secondary[field]
  }
  merged.inputTokens = merged.input
  merged.outputTokens = merged.output
  merged.totalTokens = merged.total
  return merged
}

function emptyUsageTotals() {
  const totals = Object.fromEntries(USAGE_FIELDS.map(field => [field, null]))
  totals.inputTokens = null
  totals.outputTokens = null
  totals.totalTokens = null
  return totals
}

function sumUsage(records) {
  const totals = emptyUsageTotals()
  for (const field of USAGE_FIELDS) {
    totals[field] = sumKnown(records.map(record => record.usage?.[field] ?? null)).sum
  }
  totals.inputTokens = totals.input
  totals.outputTokens = totals.output
  totals.totalTokens = totals.total
  return totals
}

function normalizeCost(raw) {
  if (!isObject(raw)) return null
  const source = isObject(raw.cost) && raw.amount === undefined ? raw.cost : raw
  const amount = finiteNonNeg(source.amount)
  const currency = typeof source.currency === 'string' && /^[A-Z]{3,8}$/.test(source.currency) ? source.currency : null
  if (amount === null || currency === null) return null
  return { amount, currency, estimated: source.estimated === true }
}

function mergeCost(primary, secondary) {
  return primary ?? secondary ?? null
}

function safeFailureCategory(failure, fallback = 'unknown') {
  if (!isObject(failure)) return fallback
  return safeToken(failure.category ?? failure.code, fallback)
}

function failureRetryable(failure) {
  return isObject(failure) && typeof failure.retryable === 'boolean' ? failure.retryable : null
}

function eventData(event) {
  return isObject(event?.data) ? event.data : {}
}

function eventNodeId(event) {
  return safeId(event?.nodeId ?? eventData(event).nodeId)
}

function eventOccurredMs(event) {
  return epochMs(event?.occurredMs ?? event?.at ?? event?.timestamp ?? event?.createdAt)
}

function eventFingerprint(event) {
  const data = eventData(event)
  const model = safeModel(data.model ?? data.route?.model)
  const provider = safeId(data.provider ?? data.route?.provider, 128)
  return JSON.stringify([
    event?.type ?? null, eventOccurredMs(event), event?.nodeRunId ?? null, event?.attemptId ?? null,
    eventNodeId(event), data.attempt ?? null, data.revision ?? null, data.outcome ?? null,
    model, provider, normalizeUsage(data.usage), normalizeCost(data.cost),
  ])
}

function mergeEventFallbacks(events) {
  const unique = new Map()
  let rawCount = 0
  let duplicates = 0
  let truncated = false
  for (const event of events) {
    if (!isObject(event)) continue
    rawCount++
    if (rawCount > MAX_RAW_EVENTS) {
      truncated = true
      break
    }
    const eventId = safeId(event.eventId)
    const key = eventId ? `id:${eventId}` : `anon:${eventFingerprint(event)}`
    if (unique.has(key)) {
      duplicates++
      const existing = unique.get(key)
      if ((!existing.data || Object.keys(existing.data).length === 0) && isObject(event.data)) {
        unique.set(key, { ...existing, data: event.data })
      }
      continue
    }
    unique.set(key, event)
  }
  const list = [...unique.values()].sort((left, right) => {
    const a = eventOccurredMs(left)
    const b = eventOccurredMs(right)
    if (a === null && b !== null) return 1
    if (a !== null && b === null) return -1
    if (a !== b) return (a ?? 0) - (b ?? 0)
    return String(left.eventId ?? '').localeCompare(String(right.eventId ?? ''))
  })
  return { events: list, rawCount, uniqueCount: list.length, duplicates, truncated }
}

function dedupeAttempts(attempts) {
  const byKey = new Map()
  const list = Array.isArray(attempts) ? attempts : []
  for (const attempt of list.slice(0, MAX_RAW_EVENTS)) {
    if (!isObject(attempt)) continue
    const attemptId = safeId(attempt.attemptId)
    const key = attemptId
      ? `id:${attemptId}`
      : `anon:${attempt.nodeId ?? ''}:${attempt.attemptNumber ?? ''}:${attempt.startedAt ?? ''}`
    if (!byKey.has(key)) {
      byKey.set(key, { ...attempt })
      continue
    }
    const existing = byKey.get(key)
    const mergedResult = { ...(isObject(existing.result) ? existing.result : {}), ...(isObject(attempt.result) ? attempt.result : {}) }
    byKey.set(key, { ...existing, ...Object.fromEntries(Object.entries(attempt).filter(([, value]) => value !== undefined && value !== null)), result: mergedResult })
  }
  return [...byKey.values()].sort((left, right) => {
    const a = epochMs(left.startedAt)
    const b = epochMs(right.startedAt)
    if (a !== b) return (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER)
    return (nonNegInt(left.attemptNumber) ?? 0) - (nonNegInt(right.attemptNumber) ?? 0)
  })
}

function definitionOf(task) {
  if (isObject(task.definition) && Array.isArray(task.definition.nodes)) return task.definition
  if (isObject(task.plan?.definition) && Array.isArray(task.plan.definition.nodes)) return task.plan.definition
  if (isObject(task.plan) && Array.isArray(task.plan.nodes)) return task.plan
  return null
}

function rawEventsOf(task, ownerKey) {
  const evidence = Array.isArray(task.evidence?.events) ? task.evidence.events : null
  const direct = Array.isArray(task.events) ? task.events : null
  const source = evidence ?? direct ?? []
  const filtered = []
  for (const event of source.slice(0, MAX_RAW_EVENTS)) {
    if (isObject(event) && (event.ownerKey === undefined || event.ownerKey === ownerKey)) filtered.push(event)
  }
  const available = evidence !== null || direct !== null
  return { events: filtered, available }
}

function telemetrySource(telemetry) {
  try {
    if (telemetry === null || telemetry === undefined) return { list: null, status: 'absent' }
    const list = Array.isArray(telemetry) ? telemetry : isObject(telemetry) && Array.isArray(telemetry.events) ? telemetry.events : null
    return list ? { list, status: 'applied' } : { list: null, status: 'unavailable' }
  } catch {
    return { list: null, status: 'unavailable' }
  }
}

function telemetryEventsFor(list, task, selectedTaskIds, selectedGraphRunIds, ownerKey) {
  if (!list) return []
  const out = []
  for (const item of list.slice(0, MAX_RAW_EVENTS)) {
    try {
      if (!isObject(item)) continue
      if (item.ownerKey !== undefined && item.ownerKey !== ownerKey) continue
      const linked = (item.taskId && selectedTaskIds.has(item.taskId)) ||
        (item.graphRunId && (selectedGraphRunIds.has(item.graphRunId) || item.graphRunId === task.taskId)) ||
        item.taskId === task.taskId
      if (linked) out.push(item)
    } catch {
      continue
    }
  }
  return out
}

function routeFields(data) {
  let route = null
  if (isObject(data.route)) {
    route = { provider: safeId(data.route.provider, 128), model: safeModel(data.route.model) }
    if (!route.provider && !route.model) route = null
  } else if (data.provider !== undefined || data.model !== undefined) {
    route = { provider: safeId(data.provider, 128), model: safeModel(data.model) }
    if (!route.provider && !route.model) route = null
  }
  let agentRoute = null
  const rawAgent = isObject(data.agentRoute) ? data.agentRoute : isObject(data.agent) ? data.agent : null
  if (rawAgent) {
    agentRoute = {}
    for (const key of AGENT_ROUTE_FIELDS) {
      if (rawAgent[key] === undefined) continue
      agentRoute[key] = key === 'revision' ? nonNegInt(rawAgent[key]) : key === 'model' ? safeModel(rawAgent[key]) : safeId(rawAgent[key], 200)
    }
    if (!Object.values(agentRoute).some(value => value !== null && value !== undefined)) agentRoute = null
  }
  return { route, agentRoute }
}

function cleanUsageView(usage) {
  return usage ? { ...usage } : null
}

function buildMeasurements(task, attempts, events, routingDecisions) {
  const records = new Map()
  const attemptIdsWithUsage = new Set()
  const attemptIdsWithCost = new Set()
  const nodeIdsWithRecords = new Set()
  const attemptKeyById = new Map()
  const attemptKeyByNodeNumber = new Map()
  const attemptKeysByNodeRun = new Map()
  let missingCurrencyCostCount = 0

  const upsert = (key, patch, source, status = null) => {
    const current = records.get(key) ?? {
      key, attemptId: null, nodeId: null, status: null, model: null, provider: null,
      usage: null, cost: null, sources: [], usageSources: [], costSources: [],
    }
    const sources = source && !current.sources.includes(source) ? [...current.sources, source] : current.sources
    const usageSources = patch.usage && source && !current.usageSources.includes(source) ? [...current.usageSources, source] : current.usageSources
    const costSources = patch.cost && source && !current.costSources.includes(source) ? [...current.costSources, source] : current.costSources
    records.set(key, {
      ...current,
      ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null && value !== undefined)),
      status: current.status ?? status ?? null,
      usage: patch.usage !== undefined ? mergeUsage(current.usage, patch.usage) : current.usage,
      cost: patch.cost !== undefined ? mergeCost(current.cost, patch.cost) : current.cost,
      sources, usageSources, costSources,
    })
  }

  const attemptKey = (attempt, index) => safeId(attempt.attemptId)
    ? `attempt:${attempt.attemptId}` : `anon:${attempt.nodeId ?? ''}:${attempt.attemptNumber ?? ''}:${index}`

  attempts.forEach((attempt, index) => {
    const key = attemptKey(attempt, index)
    const attemptId = safeId(attempt.attemptId)
    const nodeId = safeId(attempt.nodeId)
    const nodeRunId = safeId(attempt.nodeRunId)
    const attemptNumber = nonNegInt(attempt.attemptNumber)
    if (attemptId) attemptKeyById.set(attemptId, key)
    if (nodeId && attemptNumber !== null) {
      if (!attemptKeyByNodeNumber.has(nodeId)) attemptKeyByNodeNumber.set(nodeId, new Map())
      if (!attemptKeyByNodeNumber.get(nodeId).has(attemptNumber)) attemptKeyByNodeNumber.get(nodeId).set(attemptNumber, key)
    }
    if (nodeRunId) {
      if (!attemptKeysByNodeRun.has(nodeRunId)) attemptKeysByNodeRun.set(nodeRunId, new Set())
      attemptKeysByNodeRun.get(nodeRunId).add(key)
    }
    const result = isObject(attempt.result) ? attempt.result : {}
    const failureUsage = isObject(attempt.failure) ? attempt.failure.usage : null
    const failureCost = isObject(attempt.failure) ? attempt.failure.cost : null
    const usage = normalizeUsage(result.usage ?? attempt.usage ?? failureUsage)
    const rawCost = result.cost ?? attempt.cost ?? result.usage?.cost ?? attempt.usage?.cost ?? failureCost
    const cost = normalizeCost(rawCost)
    if (rawCost !== undefined && rawCost !== null && !cost) missingCurrencyCostCount++
    if (usage) attemptIdsWithUsage.add(attempt.attemptId ?? key)
    if (cost) attemptIdsWithCost.add(attempt.attemptId ?? key)
    upsert(key, {
      attemptId, nodeId,
      model: safeModel(result.model ?? attempt.model),
      provider: safeId(result.provider ?? attempt.provider, 128),
      usage,
      cost,
    }, 'attempt.result', safeToken(attempt.status, 'UNKNOWN'))
    if (nodeId && (usage || cost)) nodeIdsWithRecords.add(nodeId)
  })

  const resolveEventKey = (event, data, attemptId, nodeId) => {
    if (attemptId) return attemptKeyById.get(attemptId) ?? `attempt:${attemptId}`
    const attemptNumber = nonNegInt(data.attempt)
    if (nodeId && attemptNumber !== null && attemptKeyByNodeNumber.get(nodeId)?.has(attemptNumber)) {
      return attemptKeyByNodeNumber.get(nodeId).get(attemptNumber)
    }
    const nodeRunId = safeId(event.nodeRunId ?? data.nodeRunId)
    if (nodeRunId && attemptKeysByNodeRun.get(nodeRunId)?.size === 1) {
      return [...attemptKeysByNodeRun.get(nodeRunId)][0]
    }
    return `event:${safeId(event.eventId) ?? eventFingerprint(event)}`
  }

  const routeByAttempt = new Map()
  for (const decision of routingDecisions) {
    if (decision.attemptId && !routeByAttempt.has(decision.attemptId)) routeByAttempt.set(decision.attemptId, decision)
  }
  for (const record of records.values()) {
    const route = record.attemptId ? routeByAttempt.get(record.attemptId) : null
    if (route) {
      record.model ??= route.route?.model ?? route.agentRoute?.model ?? null
      record.provider ??= route.route?.provider ?? route.agentRoute?.provider ?? null
    }
  }

  for (const event of events) {
    const type = event.type
    const data = eventData(event)
    const attemptId = safeId(event.attemptId)
    const nodeId = eventNodeId(event)
    if (MODEL_USAGE_EVENT_TYPES.has(type)) {
      const usage = normalizeUsage(data.usage ?? (USAGE_FIELDS.some(field => data[field] !== undefined) || data.inputTokens !== undefined ? data : null))
      const rawCost = data.cost ?? data.usage?.cost
      const cost = normalizeCost(rawCost)
      if (rawCost !== undefined && rawCost !== null && !cost) missingCurrencyCostCount++
      if (usage || cost) {
        const key = resolveEventKey(event, data, attemptId, nodeId)
        upsert(key, {
          attemptId, nodeId,
          model: safeModel(data.model), provider: safeId(data.provider, 128),
          usage, cost,
        }, `event:${type}`)
        if (usage && attemptId) attemptIdsWithUsage.add(attemptId)
        if (cost && attemptId) attemptIdsWithCost.add(attemptId)
        if (nodeId) nodeIdsWithRecords.add(nodeId)
      }
    } else if (type === 'graph.planner.completed') {
      const usage = normalizeUsage(data.usage)
      const cost = normalizeCost(data.cost)
      if (usage || cost) upsert(`planner:${safeId(event.eventId) ?? eventFingerprint(event)}`, { usage, cost }, 'event:graph.planner.completed')
    }
  }

  const rawNodes = Array.isArray(task.nodes) ? task.nodes : []
  for (const node of rawNodes.slice(0, MAX_NODES)) {
    if (!isObject(node) || !safeId(node.nodeId) || nodeIdsWithRecords.has(node.nodeId)) continue
    const result = isObject(node.result) ? node.result : {}
    const usage = normalizeUsage(result.usage)
    const cost = normalizeCost(result.cost)
    if (usage || cost) {
      upsert(`node:${node.nodeId}`, {
        nodeId: node.nodeId, model: safeModel(result.model), provider: safeId(result.provider, 128), usage, cost,
      }, 'node.result')
      nodeIdsWithRecords.add(node.nodeId)
    }
  }

  const allRecords = [...records.values()].filter(record => record.usage || record.cost)
  const usageRecords = allRecords.filter(record => record.usage)
  const costRecords = allRecords.filter(record => record.cost)

  return { allRecords, usageRecords, costRecords, attemptIdsWithUsage, attemptIdsWithCost, missingCurrencyCostCount }
}

function buildProvenance(records) {
  const sources = [...new Set(records.flatMap(record => record.sources))].sort()
  return {
    sources,
    attemptResultRecords: records.filter(record => record.sources.includes('attempt.result')).length,
    nodeResultRecords: records.filter(record => record.sources.includes('node.result')).length,
    eventOnlyRecords: records.filter(record => record.sources.length && record.sources.every(source => source.startsWith('event:'))).length,
    plannerRecords: records.filter(record => record.key.startsWith('planner:')).length,
    overlappingEvidenceMerged: records.filter(record => record.sources.length > 1).length,
  }
}

function buildModelUsage(measurements, attempts, definitionNodes) {
  const agentNodeIds = new Set(definitionNodes.filter(node => node.type === 'agent').map(node => node.id))
  const agentAttempts = attempts.filter(attempt => agentNodeIds.has(attempt.nodeId))
  const expected = agentAttempts.length || attempts.length || measurements.usageRecords.length
  let covered
  if (agentAttempts.length) {
    const keys = new Set()
    for (const attempt of agentAttempts) {
      const id = safeId(attempt.attemptId)
      if ((id && measurements.attemptIdsWithUsage.has(id)) || measurements.usageRecords.some(record => record.attemptId === id && id)) keys.add(id ?? attempt.nodeId)
    }
    covered = keys.size
  } else {
    covered = measurements.usageRecords.length
  }
  const coverage = expected > 0 ? coverageOf(covered, expected) : 'unknown'
  const totals = sumUsage(measurements.usageRecords)

  const byModelMap = new Map()
  for (const record of measurements.usageRecords) {
    const model = record.model
    const mapKey = JSON.stringify([model, record.provider])
    if (!byModelMap.has(mapKey)) byModelMap.set(mapKey, { model, provider: record.provider, records: [] })
    byModelMap.get(mapKey).records.push(record)
  }
  const byModel = [...byModelMap.values()].slice(0, 100).map(group => ({
    model: group.model,
    provider: group.provider,
    totals: sumUsage(group.records),
    samples: group.records.length,
    coverage: coverageOf(group.records.length, expected),
  }))

  const byStatus = {}
  for (const status of [...new Set(attempts.map(attempt => safeToken(attempt.status, 'UNKNOWN')))].sort()) {
    const matchedRecords = measurements.usageRecords.filter(record => record.status === status && (record.key.startsWith('attempt:') || record.key.startsWith('anon:')))
    byStatus[status] = {
      attempts: attempts.filter(attempt => safeToken(attempt.status, 'UNKNOWN') === status).length,
      usageRecords: matchedRecords.length,
      totals: sumUsage(matchedRecords),
    }
  }

  return {
    totals,
    samples: measurements.usageRecords.length,
    coveredAttempts: expected ? Math.min(covered, expected) : 0,
    totalAttempts: attempts.length,
    byModel,
    byStatus,
    provenance: buildProvenance(measurements.allRecords),
    coverage,
  }
}

function buildCostSummaryFromRecords(costRecords, expectedSamples) {
  const byCurrency = {}
  for (const record of costRecords) {
    const { amount, currency, estimated } = record.cost
    byCurrency[currency] ??= { amount: 0, reportedAmount: 0, estimatedAmount: 0, samples: 0, estimatedSamples: 0 }
    byCurrency[currency].amount += amount
    byCurrency[currency].samples++
    if (estimated) {
      byCurrency[currency].estimatedAmount += amount
      byCurrency[currency].estimatedSamples++
    } else {
      byCurrency[currency].reportedAmount += amount
    }
  }
  for (const entry of Object.values(byCurrency)) {
    for (const field of ['amount', 'reportedAmount', 'estimatedAmount']) {
      entry[field] = Math.round(entry[field] * 1e12) / 1e12
    }
  }
  const currencies = Object.keys(byCurrency).sort()
  const single = currencies.length === 1 ? currencies[0] : null
  const covered = costRecords.length
  const coverage = expectedSamples > 0 ? coverageOf(covered, expectedSamples) : 'unknown'
  return {
    amount: single ? byCurrency[single].amount : null,
    currency: single,
    knownAmount: single && byCurrency[single].samples > byCurrency[single].estimatedSamples ? byCurrency[single].reportedAmount : null,
    estimatedAmount: single && byCurrency[single].estimatedSamples > 0 ? byCurrency[single].estimatedAmount : null,
    byCurrency,
    samples: costRecords.length,
    unknownSamples: expectedSamples > 0 ? Math.max(0, expectedSamples - covered) : null,
    coverage,
  }
}

function buildCost(measurements, attempts, definitionNodes) {
  const agentNodeIds = new Set(definitionNodes.filter(node => node.type === 'agent').map(node => node.id))
  const expected = attempts.filter(attempt => agentNodeIds.has(attempt.nodeId)).length || attempts.length || measurements.costRecords.length
  const summary = buildCostSummaryFromRecords(measurements.costRecords, expected)
  summary.coveredAttempts = expected ? Math.min(summary.samples, expected) : 0
  summary.byStatus = {}
  for (const status of [...new Set(attempts.map(attempt => safeToken(attempt.status, 'UNKNOWN')))].sort()) {
    const statusRecords = measurements.costRecords.filter(record => record.status === status && (record.key.startsWith('attempt:') || record.key.startsWith('anon:')))
    summary.byStatus[status] = {
      attempts: attempts.filter(attempt => safeToken(attempt.status, 'UNKNOWN') === status).length,
      costRecords: statusRecords.length,
      byCurrency: buildCostSummaryFromRecords(statusRecords, statusRecords.length).byCurrency,
    }
  }
  summary.provenance = buildProvenance(measurements.costRecords)
  return summary
}

function criticalPathDuration(definitionNodes, attempts) {
  if (!definitionNodes.length) return null
  const latestSuccess = new Map()
  for (const attempt of attempts) {
    if (attempt.status !== 'SUCCEEDED') continue
    const duration = durationBetween(epochMs(attempt.startedAt), epochMs(attempt.endedAt)) ?? finiteNonNeg(attempt.durationMs)
    if (duration === null) continue
    const previous = latestSuccess.get(attempt.nodeId)
    if (!previous || (attempt.attemptNumber ?? 0) > (previous.attemptNumber ?? 0)) {
      latestSuccess.set(attempt.nodeId, { attemptNumber: attempt.attemptNumber ?? 0, duration })
    }
  }
  const byId = new Map(definitionNodes.map(node => [node.id, node]))
  const memo = new Map()
  const visiting = new Set()
  const visit = id => {
    if (memo.has(id)) return memo.get(id)
    if (visiting.has(id)) return null
    visiting.add(id)
    const node = byId.get(id)
    if (!node) return null
    let total = latestSuccess.get(id)?.duration ?? null
    if (total === null) return null
    for (const parent of Array.isArray(node.dependsOn) ? node.dependsOn : []) {
      const parentDuration = visit(parent)
      if (parentDuration === null) return null
      total += parentDuration
    }
    visiting.delete(id)
    memo.set(id, total)
    return total
  }
  const values = definitionNodes.map(node => visit(node.id))
  return values.every(value => value !== null) ? Math.max(0, ...values) : null
}

function safeTokenList(values, limit = 50) {
  return [...new Set((Array.isArray(values) ? values : []).map(value => safeToken(value, null)).filter(Boolean))].slice(0, limit)
}

function safeIdList(values, limit = 50) {
  return [...new Set((Array.isArray(values) ? values : []).map(value => safeId(value)).filter(Boolean))].slice(0, limit)
}

function approvalReasonCode(approval) {
  if (!isObject(approval)) return null
  const raw = typeof approval.reason === 'string' ? approval.reason : ''
  if (raw.startsWith('upstream-result-unavailable')) return 'upstream-result-unavailable'
  if (raw === 'reconcile-unknown-outcome') return 'reconcile-unknown-outcome'
  if (approval.required === true && approval.approved !== true) return 'approval-required'
  return null
}

function safeProgress(progress) {
  if (!isObject(progress)) return null
  const counts = {}
  if (isObject(progress.counts)) {
    for (const [key, value] of Object.entries(progress.counts)) {
      if (!/^[A-Z][A-Z0-9_]{0,31}$/.test(key)) continue
      const count = nonNegInt(value)
      if (count !== null) counts[key] = count
    }
  }
  return {
    total: nonNegInt(progress.total),
    finished: nonNegInt(progress.finished),
    ratio: finiteNumber(progress.ratio),
    counts,
  }
}

function buildResourceBudget(task) {
  const rawBudget = isObject(task.budget) ? task.budget : null
  const rawResources = isObject(task.resources) ? task.resources : null
  const maxCost = isObject(rawBudget?.maxCost) && finiteNonNeg(rawBudget.maxCost.amount) !== null && safeToken(rawBudget.maxCost.currency, null) !== null
    ? { amount: finiteNonNeg(rawBudget.maxCost.amount), currency: safeToken(rawBudget.maxCost.currency, null) } : null
  const tokenCoverageComplete = typeof rawResources?.coverage?.tokens?.complete === 'boolean' ? rawResources.coverage.tokens.complete : null
  const costCoverageComplete = typeof rawResources?.coverage?.cost?.complete === 'boolean' ? rawResources.coverage.cost.complete : null
  return {
    maxTokens: nonNegInt(rawBudget?.maxTokens),
    maxCost,
    maxRepairs: nonNegInt(rawBudget?.maxRepairs),
    maxAttempts: nonNegInt(rawBudget?.maxAttempts),
    warningThreshold: finiteNumber(rawBudget?.warningThreshold),
    status: safeToken(rawResources?.status, null),
    warnings: safeTokenList(rawResources?.warnings),
    exceeded: safeTokenList(rawResources?.exceeded),
    costAmount: finiteNonNeg(rawResources?.cost?.amount),
    costCurrency: safeToken(rawResources?.cost?.currency, null),
    tokenCoverageComplete,
    costCoverageComplete,
    coverage: rawResources ? (rawResources.status === 'unknown' ? 'partial' : 'full') : rawBudget ? 'partial' : 'unknown',
  }
}

function buildResourceHotspots(attempts, definitionNodes, measurements, contextPressure, cost, modelUsage, resourceBudget, events) {
  const nodeIds = new Set([
    ...attempts.map(attempt => safeId(attempt.nodeId)),
    ...definitionNodes.map(node => safeId(node.id)),
  ].filter(Boolean))
  const totalDurationKnown = attempts.reduce((sum, attempt) => {
    const duration = durationBetween(epochMs(attempt.startedAt), epochMs(attempt.endedAt))
    return duration !== null ? sum + duration : sum
  }, 0)
  const knownDurationAttempts = attempts.filter(attempt => durationBetween(epochMs(attempt.startedAt), epochMs(attempt.endedAt)) !== null).length

  const perNode = []
  const contextBytesByNode = new Map()
  for (const event of events) {
    if (event.type !== 'context.prepared') continue
    const nodeId = eventNodeId(event)
    const bytes = nonNegInt(eventData(event).bytes)
    if (nodeId && bytes !== null) contextBytesByNode.set(nodeId, (contextBytesByNode.get(nodeId) ?? 0) + bytes)
  }

  for (const nodeId of nodeIds) {
    const nodeAttempts = attempts.filter(attempt => safeId(attempt.nodeId) === nodeId)
    const durations = nodeAttempts.map(attempt => durationBetween(epochMs(attempt.startedAt), epochMs(attempt.endedAt))).filter(value => value !== null)
    const attemptDurationMs = durations.length ? durations.reduce((a, b) => a + b, 0) : null
    const nodeRecords = measurements.usageRecords.filter(record => record.nodeId === nodeId)
    const usageTotals = sumUsage(nodeRecords)
    const tokenTotal = usageTotals.total ?? (usageTotals.input !== null && usageTotals.output !== null ? usageTotals.input + usageTotals.output : null)
    perNode.push({ nodeId, attemptDurationMs, attempts: nodeAttempts.length, tokenTotal, contextBytes: contextBytesByNode.get(nodeId) ?? null })
  }

  const slowestNodes = perNode.filter(entry => entry.attemptDurationMs !== null && entry.attemptDurationMs > 0)
    .sort((a, b) => b.attemptDurationMs - a.attemptDurationMs).slice(0, 5).map(entry => ({
      nodeId: entry.nodeId,
      attemptDurationMs: entry.attemptDurationMs,
      attempts: entry.attempts,
      share: totalDurationKnown > 0 ? Math.round((entry.attemptDurationMs / totalDurationKnown) * 10_000) / 10_000 : null,
    }))
  const tokenHotspots = perNode.filter(entry => entry.tokenTotal !== null && entry.tokenTotal > 0)
    .sort((a, b) => b.tokenTotal - a.tokenTotal).slice(0, 5).map(entry => ({ nodeId: entry.nodeId, totalTokens: entry.tokenTotal }))

  const costGroups = new Map()
  for (const record of measurements.costRecords) {
    if (!record.nodeId) continue
    const key = JSON.stringify([record.nodeId, record.cost.currency])
    costGroups.set(key, { nodeId: record.nodeId, currency: record.cost.currency, amount: (costGroups.get(key)?.amount ?? 0) + record.cost.amount, samples: (costGroups.get(key)?.samples ?? 0) + 1 })
  }
  const costHotspots = [...costGroups.values()]
    .sort((a, b) => a.currency === b.currency ? b.amount - a.amount : a.currency.localeCompare(b.currency))
    .slice(0, 5).map(entry => ({ ...entry, amount: Math.round(entry.amount * 1e12) / 1e12 }))

  const retryGaps = []
  let expectedGaps = 0
  const byNode = new Map()
  for (const attempt of attempts) {
    const nodeId = safeId(attempt.nodeId)
    if (!nodeId) continue
    if (!byNode.has(nodeId)) byNode.set(nodeId, [])
    byNode.get(nodeId).push(attempt)
  }
  for (const list of byNode.values()) {
    const sorted = [...list].sort((a, b) => (epochMs(a.startedAt) ?? 0) - (epochMs(b.startedAt) ?? 0))
    for (let i = 1; i < sorted.length; i++) {
      expectedGaps++
      const previousEnd = epochMs(sorted[i - 1].endedAt)
      const nextStart = epochMs(sorted[i].startedAt)
      if (previousEnd !== null && nextStart !== null && nextStart >= previousEnd) retryGaps.push(nextStart - previousEnd)
    }
  }

  const resourceConflictNodeIds = []
  for (const event of events) {
    if (event.type !== 'node.blocked') continue
    if (eventData(event).reason === 'resource-unresolved') resourceConflictNodeIds.push(eventNodeId(event))
  }

  return {
    slowestNodes,
    tokenHotspots,
    costHotspots,
    retryWaitMs: {
      total: sumKnown(retryGaps).sum,
      knownGaps: retryGaps.length,
      expectedGaps,
      coverage: coverageOf(retryGaps.length, expectedGaps),
    },
    resourceConflicts: { count: resourceConflictNodeIds.filter(Boolean).length, nodeIds: safeIdList(resourceConflictNodeIds) },
    declaredResources: safeTokenList(definitionNodes.flatMap(node => Array.isArray(node.resources) ? node.resources : []), 50),
    warnings: resourceBudget.warnings,
    exceeded: resourceBudget.exceeded,
    contextPressure: { score: contextPressure.score, band: contextPressure.band, high: contextPressure.high },
    domainCoverage: {
      duration: coverageOf(knownDurationAttempts, attempts.length),
      tokens: modelUsage.coverage,
      cost: cost.coverage,
    },
    coverage: overallCoverage([coverageOf(knownDurationAttempts, attempts.length), modelUsage.coverage]),
  }
}

function buildInsights({
  task, status, executionStatus, definitionNodes, nodeRecords, attempts, attemptViews, events, rawEventsAvailable,
  routingDecisions, modelUsage, cost, failures, retryCount, repairCount, replanCount,
  contextPressure, artifactReuse, completionEvidence, recovery, resourceBudget, measurements,
}) {
  const resourceHotspots = buildResourceHotspots(attempts, definitionNodes, measurements, contextPressure, cost, modelUsage, resourceBudget, events)

  const failedNodeIds = safeIdList(failures.map(failure => failure.nodeId))
  const recoveredFailureNodeIds = failedNodeIds.filter(nodeId => nodeRecords.get(nodeId)?.status === 'SUCCEEDED')
  const retryableCount = failures.filter(failure => failure.retryable === true).length
  const nonRetryableCount = failures.filter(failure => failure.retryable === false).length
  const categoryCounts = new Map()
  for (const failure of failures) {
    const category = safeToken(failure.category, 'unknown')
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1)
  }
  const failureExplanation = {
    failureCount: failures.length,
    nodeIds: failedNodeIds,
    attemptIds: safeIdList(failures.map(failure => failure.attemptId)),
    categories: [...categoryCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([category, count]) => ({ category, count })),
    retryableCount,
    nonRetryableCount,
    recoveredNodeIds: recoveredFailureNodeIds,
    unresolvedNodeIds: failedNodeIds.filter(nodeId => !recoveredFailureNodeIds.includes(nodeId)),
    codes: failures.length
      ? safeTokenList(['failures-observed', retryableCount ? 'retryable-failures-present' : null, nonRetryableCount ? 'non-retryable-failures-present' : null, recoveredFailureNodeIds.length ? 'some-failed-nodes-later-succeeded' : null])
      : ['no-failures-observed'],
    coverage: failures.length || rawEventsAvailable || attempts.length ? 'partial' : 'unknown',
  }

  const modelMap = new Map()
  for (const decision of routingDecisions) {
    if (decision.denied) continue
    const model = decision.route?.model ?? decision.agentRoute?.model ?? null
    const provider = decision.route?.provider ?? decision.agentRoute?.provider ?? null
    const agentId = decision.agentRoute?.agentId ?? null
    if (!model && !provider) continue
    const key = JSON.stringify([model, provider, agentId])
    modelMap.set(key, { model, provider, agentId, count: (modelMap.get(key)?.count ?? 0) + 1 })
  }
  const modelsByNode = new Map()
  for (const view of attemptViews) {
    if (!view.nodeId || !view.model) continue
    if (!modelsByNode.has(view.nodeId)) modelsByNode.set(view.nodeId, { models: new Set(), attempts: 0 })
    const entry = modelsByNode.get(view.nodeId)
    entry.models.add(view.model)
    entry.attempts++
  }
  const changedAcrossAttempts = [...modelsByNode.entries()]
    .filter(([, entry]) => entry.models.size > 1)
    .slice(0, 50)
    .map(([nodeId, entry]) => ({ nodeId, models: [...entry.models].sort().slice(0, 20), attempts: entry.attempts }))
  const deniedNodeIds = safeIdList(routingDecisions.filter(decision => decision.denied).map(decision => decision.nodeId))
  const agentNodeIds = definitionNodes.filter(node => node.type === 'agent').map(node => safeId(node.id)).filter(Boolean)
  const routedNodeIds = new Set(routingDecisions.filter(decision => !decision.denied && (decision.route || decision.agentRoute)).map(decision => decision.nodeId).filter(Boolean))
  const unroutedAttemptNodeIds = [...new Set(attempts.map(attempt => safeId(attempt.nodeId)).filter(Boolean))]
    .filter(nodeId => agentNodeIds.includes(nodeId) && !routedNodeIds.has(nodeId)).slice(0, 50)
  const modelSelection = {
    decisionCount: routingDecisions.length,
    deniedCount: routingDecisions.filter(decision => decision.denied).length,
    deniedNodeIds,
    models: [...modelMap.values()].slice(0, 50),
    modelSources: safeTokenList(routingDecisions.map(decision => decision.agentRoute?.modelSource)),
    changedAcrossAttempts,
    unroutedAttemptNodeIds,
    codes: safeTokenList([
      routingDecisions.length ? 'routing-decisions-recorded' : 'no-routing-decisions-observed',
      deniedNodeIds.length ? 'routing-denied-observed' : null,
      changedAcrossAttempts.length ? 'model-changed-across-attempts' : null,
      unroutedAttemptNodeIds.length ? 'agent-attempts-without-allowed-route' : null,
    ]),
    coverage: routingDecisions.length ? coverageOf(routingDecisions.length, attempts.length || routingDecisions.length) : 'unknown',
  }

  const attemptsByNode = new Map()
  for (const attempt of attempts) {
    const nodeId = safeId(attempt.nodeId)
    if (!nodeId) continue
    if (!attemptsByNode.has(nodeId)) attemptsByNode.set(nodeId, [])
    attemptsByNode.get(nodeId).push(attempt)
  }
  const retriedNodes = [...attemptsByNode.entries()].filter(([, list]) => list.length > 1).slice(0, 50).map(([nodeId, list]) => ({
    nodeId,
    attempts: list.length,
    lastStatus: safeToken(list.at(-1).status, 'UNKNOWN'),
    recovered: nodeRecords.get(nodeId)?.status === 'SUCCEEDED',
  }))
  const maxRetries = nonNegInt(task.policy?.maxRetries ?? definitionOf(task)?.policy?.maxRetries)
  const retryExplanation = {
    retryCount,
    retriedNodeCount: retriedNodes.length,
    retriedNodes,
    recoveredNodeCount: retriedNodes.filter(node => node.recovered).length,
    maxRetries,
    budgetExhausted: maxRetries !== null ? retriedNodes.some(node => node.attempts - 1 >= maxRetries && node.lastStatus === 'FAILED') : null,
    codes: safeTokenList([
      (retryCount ?? 0) > 0 ? 'retries-observed' : 'no-retries-observed',
      retriedNodes.some(node => node.recovered) ? 'retry-recovered-nodes' : null,
      retriedNodes.some(node => !node.recovered) ? 'retried-nodes-not-recovered' : null,
    ]),
    coverage: attempts.length || retryCount !== null ? 'partial' : 'unknown',
  }

  const failedCriterionIds = safeIdList((completionEvidence.results ?? []).filter(result => result.status === 'FAIL' || result.status === 'FAILED').map(result => result.criterionId))
  const unknownCriterionIds = safeIdList((completionEvidence.results ?? []).filter(result => result.status === 'UNKNOWN').map(result => result.criterionId))
  const repairBudgetExhausted = resourceBudget.maxRepairs !== null && repairCount !== null ? repairCount >= resourceBudget.maxRepairs : null
  const repairExplanation = {
    repairCount,
    replanCount,
    maxRepairs: resourceBudget.maxRepairs,
    budgetExhausted: repairBudgetExhausted,
    verificationOverall: completionEvidence.overall,
    failedCriterionIds,
    unknownCriterionIds,
    codes: safeTokenList([
      (repairCount ?? 0) > 0 ? 'repairs-recorded' : repairCount === 0 ? 'no-repairs-recorded' : 'repair-count-unknown',
      failedCriterionIds.length ? 'failed-verification-criteria-present' : null,
      unknownCriterionIds.length ? 'unknown-verification-criteria-present' : null,
      repairBudgetExhausted ? 'repair-budget-exhausted' : null,
    ]),
    coverage: repairCount !== null ? 'partial' : 'unknown',
  }

  const blockedEventByNode = new Map()
  for (const event of events) {
    if (event.type !== 'node.blocked' && event.type !== 'node.approval-required') continue
    const nodeId = eventNodeId(event)
    if (nodeId && !blockedEventByNode.has(nodeId)) {
      blockedEventByNode.set(nodeId, { ...eventData(event), fallbackReasonCode: event.type === 'node.approval-required' ? 'approval-required' : 'node-blocked' })
    }
  }
  const blockedNodeMap = new Map()
  for (const [nodeId, node] of nodeRecords) {
    const eventDataForNode = blockedEventByNode.get(nodeId) ?? {}
    const eventReason = typeof eventDataForNode.reason === 'string' ? eventDataForNode.reason : null
    const failureCategory = isObject(node.failure) ? safeToken(node.failure.category, null) : null
    const approvalCode = approvalReasonCode(node.approval)
    const reasonCode = [eventReason, failureCategory, approvalCode].find(value => value && BLOCK_REASON_CODES.has(value)) ??
      (node.status === 'BLOCKED' ? failureCategory ?? approvalCode ?? 'node-blocked' : approvalCode)
    if (!reasonCode && !blockedEventByNode.has(nodeId)) continue
    if (node.status !== 'BLOCKED' && !approvalCode && !blockedEventByNode.has(nodeId)) continue
    const def = definitionNodes.find(entry => entry.id === nodeId)
    const upstreamNodeIds = (Array.isArray(def?.dependsOn) ? def.dependsOn : [])
      .filter(dep => ['FAILED', 'UNKNOWN', 'CANCELLED'].includes(nodeRecords.get(dep)?.status))
    blockedNodeMap.set(nodeId, {
      nodeId,
      reasonCode: reasonCode ?? 'node-blocked',
      resourceNodeIds: safeIdList([node.failure?.resourceNodeId, eventDataForNode.resourceNodeId]),
      upstreamNodeIds: safeIdList(upstreamNodeIds),
    })
  }
  for (const [nodeId, data] of blockedEventByNode) {
    if (blockedNodeMap.has(nodeId)) continue
    const eventReason = typeof data.reason === 'string' && BLOCK_REASON_CODES.has(data.reason) ? data.reason : data.fallbackReasonCode
    blockedNodeMap.set(nodeId, { nodeId, reasonCode: eventReason, resourceNodeIds: safeIdList([data.resourceNodeId]), upstreamNodeIds: [] })
  }
  const blockedNodes = [...blockedNodeMap.values()].slice(0, 100)
  const unknownNodeIds = safeIdList([
    ...attempts.filter(attempt => attempt.status === 'UNKNOWN').map(attempt => attempt.nodeId),
    ...[...nodeRecords.values()].filter(node => node.status === 'UNKNOWN').map(node => node.nodeId),
  ])
  const blockedReasonCodes = safeTokenList([
    ...blockedNodes.map(node => node.reasonCode),
    ...(resourceBudget.exceeded.length ? ['resource-budget-exceeded'] : []),
    ...(status === 'BLOCKED' && completionEvidence.overall === 'UNKNOWN' ? ['verification-unknown'] : []),
  ])
  const blockedExplanation = {
    blocked: status === 'BLOCKED' || executionStatus === 'WAITING_APPROVAL' || status === 'WAITING' || blockedNodes.length > 0,
    status,
    blockedNodes,
    unknownNodeIds,
    reasonCodes: blockedReasonCodes.length ? blockedReasonCodes : safeTokenList([status === 'BLOCKED' ? 'task-blocked-reason-unrecorded' : null]),
    coverage: nodeRecords.size || rawEventsAvailable ? 'partial' : 'unknown',
  }

  const reusedNodeIds = []
  for (const event of events) {
    if (event.type === 'artifact.reused' || (event.type === 'node.completed' && eventData(event).reused === true)) {
      reusedNodeIds.push(eventNodeId(event))
    }
  }
  const reuseEnabledNodeIds = definitionNodes.filter(node => node.output?.reuse === true).map(node => safeId(node.id)).filter(Boolean).slice(0, 50)
  const reuseExplanation = {
    reusedCount: artifactReuse.reusedCount,
    reusedArtifactIds: artifactReuse.reusedArtifactIds,
    reusedNodeIds: safeIdList(reusedNodeIds),
    reuseEnabledCount: reuseEnabledNodeIds.length,
    reuseEnabledNodeIds,
    codes: safeTokenList([
      (artifactReuse.reusedCount ?? 0) > 0 ? 'artifact-reuse-observed' : reuseEnabledNodeIds.length ? 'reuse-enabled-no-hit-observed' : 'no-artifact-reuse-observed',
      artifactReuse.reusedCount === null ? 'reuse-count-unknown' : null,
    ]),
    coverage: artifactReuse.coverage,
  }

  const costReasonCodes = []
  if (cost.samples === 0) costReasonCodes.push('no-cost-reported')
  if (cost.coverage === 'partial') costReasonCodes.push('partial-attempt-cost-coverage')
  if (measurements.usageRecords.length > cost.samples) costReasonCodes.push('usage-reported-without-cost')
  if (measurements.missingCurrencyCostCount > 0) costReasonCodes.push('cost-currency-missing-or-invalid')
  if (Object.keys(cost.byCurrency).length > 1) costReasonCodes.push('multiple-currencies-not-merged')
  if (resourceBudget.maxCost && resourceBudget.costCoverageComplete === false) costReasonCodes.push('budget-cost-coverage-incomplete')
  if (!costReasonCodes.length) costReasonCodes.push(cost.amount !== null && cost.coverage === 'full' ? 'cost-fully-reported' : 'cost-coverage-unknown')
  const costUnavailable = {
    amount: cost.amount,
    currency: cost.currency,
    available: cost.amount !== null,
    coverage: cost.coverage,
    unknownAttempts: cost.unknownSamples,
    reasonCodes: safeTokenList(costReasonCodes),
  }

  const explanations = {
    failures: failureExplanation,
    modelSelection,
    retries: retryExplanation,
    repairs: repairExplanation,
    blocked: blockedExplanation,
    reuse: reuseExplanation,
    costUnavailable,
    resourceHotspots,
  }

  const items = []
  const pushItem = (kind, priority, action, reasonCode, nodeIds = []) => {
    if (items.length >= 20 || items.some(item => item.kind === kind && item.reasonCode === reasonCode)) return
    items.push({ kind, priority, action, reasonCode, nodeIds: safeIdList(nodeIds, 20) })
  }

  if (recovery.status === 'unknown-attempts' || unknownNodeIds.length) {
    pushItem('reconcile-unknown-outcome', 'high', 'reconcile', 'unknown-attempt-outcome', unknownNodeIds)
  }
  if (modelSelection.deniedCount > 0) {
    pushItem('review-model-routing', 'high', 'inspect', 'routing-denied', deniedNodeIds)
  }
  if (resourceBudget.exceeded.length > 0) {
    pushItem('review-resource-budget', 'high', 'inspect', 'resource-budget-exceeded', resourceHotspots.slowestNodes.map(entry => entry.nodeId))
  }
  if (blockedExplanation.blocked && !unknownNodeIds.length) {
    pushItem('resolve-blocked-task', 'high', 'inspect', blockedReasonCodes[0] ?? 'node-blocked', blockedNodes.map(node => node.nodeId))
  }
  if (status === 'PAUSED' || executionStatus === 'PAUSED') {
    pushItem('resume-paused-task', 'medium', 'resume', 'task-paused', [])
  }
  const kernelResumeSupported = ['PENDING', 'PAUSED', 'FAILED', 'CANCELLED'].includes(executionStatus)
  if (status === 'FAILED' || executionStatus === 'FAILED') {
    const recoverable = resourceBudget.exceeded.length === 0 && kernelResumeSupported
    pushItem(
      'recover-failed-task',
      'high',
      recoverable ? 'resume' : 'inspect',
      !kernelResumeSupported ? 'verification-failed-after-graph-completion' : resourceBudget.exceeded.length ? 'resource-budget-exceeded' : (nonRetryableCount > retryableCount && retryableCount === 0 ? 'failed-task-with-non-retryable-failures' : 'failed-task-recoverable'),
      failedNodeIds,
    )
  }
  if (completionEvidence.overall === 'FAIL' || completionEvidence.overall === 'UNKNOWN') {
    if (status !== 'FAILED' && status !== 'CANCELLED') {
      pushItem('review-verification', completionEvidence.overall === 'FAIL' ? 'medium' : 'low', 'inspect', `verification-${String(completionEvidence.overall).toLowerCase()}`, completionEvidence.results.filter(r => r.status === 'FAIL' || r.status === 'UNKNOWN').map(r => r.nodeId))
    }
  }
  if (repairBudgetExhausted && (completionEvidence.overall === 'FAIL' || completionEvidence.overall === 'UNKNOWN')) {
    pushItem('repair-budget-exhausted-review', 'medium', 'checkpoint', 'repair-budget-exhausted', failedNodeIds)
  }
  if (retryExplanation.budgetExhausted) {
    pushItem('review-retry-budget', 'medium', 'inspect', 'retry-budget-may-be-exhausted', retriedNodes.filter(node => !node.recovered).map(node => node.nodeId))
  }
  if (resourceBudget.warnings.length > 0) {
    pushItem('review-resource-warning', 'low', 'inspect', 'resource-budget-warning', resourceHotspots.slowestNodes.slice(0, 3).map(entry => entry.nodeId))
  }
  if (cost.coverage !== 'full') {
    pushItem('review-cost-coverage', 'low', 'inspect', costUnavailable.reasonCodes[0], [])
  }

  const guidanceStatus = items.some(item => item.priority === 'high') ? 'required'
    : items.length ? 'recommended'
      : status === 'COMPLETED' || recovery.status === 'not-required' ? 'not-needed' : 'unknown'
  const recoveryGuidance = {
    advisoryOnly: true,
    status: guidanceStatus,
    items,
    reasonCodes: safeTokenList(items.map(item => item.reasonCode)),
    coverage: attempts.length || rawEventsAvailable || nodeRecords.size ? 'partial' : 'unknown',
  }

  const isRunning = status === 'RUNNING' || executionStatus === 'RUNNING'
  const graphTerminal = ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(executionStatus) || (executionStatus === null && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(status))
  const resumeSupported = kernelResumeSupported || (!executionStatus && ['PAUSED', 'READY'].includes(status))
  const actionHints = []
  actionHints.push({ action: 'inspect', availability: 'available', reasonCode: 'owner-scoped-read-only-inspection', nodeIds: [], requiresConfirmation: false })
  actionHints.push({ action: 'checkpoint', availability: 'available', reasonCode: 'owner-scoped-checkpoint', nodeIds: [], requiresConfirmation: false })
  if (isRunning) {
    actionHints.push({ action: 'pause', availability: 'available', reasonCode: 'task-running', nodeIds: [], requiresConfirmation: false })
  }
  if (resumeSupported) {
    actionHints.push({
      action: 'resume',
      availability: resourceBudget.exceeded.length ? 'conditional' : 'available',
      reasonCode: resourceBudget.exceeded.length ? 'resource-budget-exceeded-blocks-resume' : executionStatus === 'FAILED' ? 'resume-recovers-failed-task' : 'resume-supported-for-state',
      nodeIds: [],
      requiresConfirmation: true,
    })
  }
  if (!graphTerminal) {
    actionHints.push({ action: 'cancel', availability: 'available', reasonCode: 'task-not-terminal', nodeIds: [], requiresConfirmation: true })
  }
  if (unknownNodeIds.length) {
    actionHints.push({
      action: 'reconcile',
      availability: 'conditional',
      reasonCode: 'requires-explicit-outcome-per-unknown-node',
      nodeIds: unknownNodeIds.slice(0, 20),
      requiresConfirmation: true,
    })
  }

  return { explanations, recoveryGuidance, actionHints, progress: safeProgress(task.progress) }
}

function buildTaskDiagnostics(task, options) {
  const { ownerKey } = options
  const taskId = safeId(task.taskId)
  const graphRunId = safeId(task.graphRunId ?? task.taskId)
  const projectKey = safeId(task.projectKey)
  const sessionId = safeId(task.sessionId)
  const status = safeToken(task.status, 'UNKNOWN')
  const executionStatus = safeToken(task.executionStatus, null)
  const verificationStatus = safeToken(task.verificationStatus, null)
  const createdAt = epochMs(task.createdAt)
  const updatedAt = epochMs(task.updatedAt)
  const revision = nonNegInt(task.revision)

  const definitionNodes = definitionOf(task)?.nodes.filter(isObject).slice(0, MAX_NODES) ?? []
  const nodeRecords = new Map((Array.isArray(task.nodes) ? task.nodes : [])
    .filter(isObject).slice(0, MAX_NODES).map(node => [node.nodeId, node]))

  const rawEvents = rawEventsOf(task, ownerKey)
  const extraTelemetry = telemetryEventsFor(options.telemetrySource.list, task, options.selectedTaskIds, options.selectedGraphRunIds, ownerKey)
  const mergedRaw = mergeEventFallbacks([...rawEvents.events, ...extraTelemetry])
  const events = mergedRaw.events

  const allAttempts = dedupeAttempts(task.attempts)
  const attemptsTruncated = allAttempts.length > MAX_ATTEMPTS
  const attempts = allAttempts.slice(0, MAX_ATTEMPTS)

  const routingDecisions = []
  for (const event of events) {
    if (event.type !== 'node.routing') continue
    const data = eventData(event)
    const { route, agentRoute } = routeFields(data)
    routingDecisions.push({
      eventId: safeId(event.eventId),
      nodeId: eventNodeId(event),
      nodeRunId: safeId(event.nodeRunId),
      attemptId: safeId(event.attemptId),
      recommendationId: safeId(data.recommendationId),
      route,
      agentRoute,
      denied: typeof data.denied === 'boolean' ? data.denied : null,
      occurredMs: eventOccurredMs(event),
    })
  }

  const agentAssignments = routingDecisions.filter(decision => !decision.denied && (decision.route || decision.agentRoute)).map(decision => ({
    nodeId: decision.nodeId,
    nodeRunId: decision.nodeRunId,
    attemptId: decision.attemptId,
    agentId: decision.agentRoute?.agentId ?? null,
    provider: decision.agentRoute?.provider ?? decision.route?.provider ?? null,
    model: decision.agentRoute?.model ?? decision.route?.model ?? null,
    runtime: decision.agentRoute?.runtime ?? null,
    toolName: decision.agentRoute?.toolName ?? null,
    recommendationId: decision.recommendationId,
    occurredMs: decision.occurredMs,
  }))

  const attemptViews = attempts.map(attempt => {
    const result = isObject(attempt.result) ? attempt.result : {}
    const failure = isObject(attempt.failure) ? attempt.failure : null
    const startedAt = epochMs(attempt.startedAt)
    const endedAt = epochMs(attempt.endedAt)
    const route = routingDecisions.find(decision => decision.attemptId && decision.attemptId === attempt.attemptId)
    return {
      attemptId: safeId(attempt.attemptId),
      nodeId: safeId(attempt.nodeId),
      nodeRunId: safeId(attempt.nodeRunId),
      attemptNumber: nonNegInt(attempt.attemptNumber),
      executionId: safeId(attempt.executionId),
      status: safeToken(attempt.status, 'UNKNOWN'),
      startedAt,
      endedAt,
      durationMs: durationBetween(startedAt, endedAt) ?? finiteNonNeg(attempt.durationMs),
      model: safeModel(result.model ?? attempt.model) ?? route?.route?.model ?? route?.agentRoute?.model ?? null,
      provider: safeId(result.provider ?? attempt.provider, 128) ?? route?.route?.provider ?? route?.agentRoute?.provider ?? null,
      runtime: safeToken(result.runtime ?? attempt.runtime, null),
      sessionId: safeId(result.sessionId ?? attempt.sessionId),
      traceId: safeId(result.traceId ?? attempt.traceId),
      spanId: safeId(result.spanId ?? attempt.spanId),
      failureCategory: failure ? safeFailureCategory(failure) : null,
      retryable: failureRetryable(failure),
      usage: cleanUsageView(normalizeUsage(result.usage ?? attempt.usage ?? failure?.usage)),
      cost: normalizeCost(result.cost ?? attempt.cost ?? result.usage?.cost ?? attempt.usage?.cost ?? failure?.cost),
    }
  })

  const measurements = buildMeasurements(task, attempts, events, routingDecisions)
  const modelUsage = buildModelUsage(measurements, attempts, definitionNodes)
  const cost = buildCost(measurements, attempts, definitionNodes)

  const timelineAll = events.map(event => {
    const data = eventData(event)
    const { route, agentRoute } = event.type === 'node.routing' ? routeFields(data) : { route: null, agentRoute: null }
    return {
      eventId: safeId(event.eventId),
      type: safeToken(event.type, 'unknown'),
      occurredMs: eventOccurredMs(event),
      nodeId: eventNodeId(event),
      nodeRunId: safeId(event.nodeRunId),
      attemptId: safeId(event.attemptId),
      sessionId: safeId(event.sessionId),
      traceId: safeId(event.traceId ?? data.traceId),
      spanId: safeId(event.spanId ?? data.spanId),
      attempt: nonNegInt(data.attempt),
      revision: nonNegInt(data.revision),
      outcome: safeToken(data.outcome, null),
      failureCategory: data.failure ? safeFailureCategory(data.failure) : null,
      model: safeModel(data.model) ?? route?.model ?? agentRoute?.model ?? null,
      provider: safeId(data.provider, 128) ?? route?.provider ?? null,
      runtime: safeToken(data.runtime ?? agentRoute?.runtime, null),
      bytes: nonNegInt(data.bytes),
      reused: typeof data.reused === 'boolean' ? data.reused : null,
    }
  })
  const timelineTruncated = timelineAll.length > MAX_TIMELINE_EVENTS
  const timeline = timelineAll.slice(0, MAX_TIMELINE_EVENTS)

  const traceIds = [...new Set([
    ...attemptViews.map(view => view.traceId),
    ...timeline.map(entry => entry.traceId),
  ].filter(Boolean))].slice(0, 100)
  const spanIds = [...new Set([
    ...attemptViews.map(view => view.spanId),
    ...timeline.map(entry => entry.spanId),
  ].filter(Boolean))].slice(0, 200)

  const toolNodes = definitionNodes.filter(node => node.type === 'tool' || (node.type !== 'agent' && safeToken(node.action, null) !== null))
  const toolIds = new Set(toolNodes.map(node => node.id))
  for (const node of nodeRecords.values()) {
    if (node.toolName && safeId(node.nodeId)) toolIds.add(node.nodeId)
  }
  const toolMetadata = [...toolIds].slice(0, 500).map(id => {
    const def = definitionNodes.find(node => node.id === id) ?? {}
    const record = nodeRecords.get(id)
    const toolAttempts = attempts.filter(attempt => attempt.nodeId === id)
    const durations = toolAttempts.map(attempt => durationBetween(epochMs(attempt.startedAt), epochMs(attempt.endedAt)))
    const allKnown = durations.length > 0 && durations.every(value => value !== null)
    const eventDurations = events.filter(event => eventNodeId(event) === id && event.type.startsWith('tool.') && event.type.endsWith('completed'))
      .map(event => nonNegInt(eventData(event).durationMs)).filter(value => value !== null)
    return {
      nodeId: id,
      toolName: safeToken(def.action ?? record?.toolName ?? eventData(events.find(event => eventNodeId(event) === id) ?? {}).toolName, null),
      action: safeToken(def.action, null),
      access: safeToken(def.access, null),
      resources: safeResources(def.resources),
      status: safeToken(record?.status, null),
      attemptCount: nonNegInt(record?.attemptCount) ?? (toolAttempts.length || null),
      attempts: toolAttempts.length,
      successCount: toolAttempts.filter(attempt => attempt.status === 'SUCCEEDED').length,
      failureCount: toolAttempts.filter(attempt => attempt.status === 'FAILED').length,
      durationMs: allKnown ? durations.reduce((a, b) => a + b, 0) : eventDurations.length ? sumKnown(eventDurations).sum : null,
      reuseEnabled: typeof def.output?.reuse === 'boolean' ? def.output.reuse : null,
    }
  })

  const dependencies = definitionNodes.map(node => {
    const id = safeId(node.id)
    return {
      nodeId: id,
      dependsOn: Array.isArray(node.dependsOn) ? [...new Set(node.dependsOn.map(dep => safeId(dep)).filter(Boolean))].slice(0, 200) : [],
      dependents: [],
      status: safeToken(nodeRecords.get(node.id)?.status, null),
      type: safeToken(node.type, null),
    }
  }).filter(entry => entry.nodeId)
  const depById = new Map(dependencies.map(entry => [entry.nodeId, entry]))
  const dependencyEdges = []
  for (const entry of dependencies) {
    for (const parent of entry.dependsOn) {
      if (depById.has(parent)) depById.get(parent).dependents.push(entry.nodeId)
      dependencyEdges.push({ from: parent, to: entry.nodeId })
    }
  }

  const failureMap = new Map()
  for (const attempt of attempts) {
    const failed = attempt.status === 'FAILED' || isObject(attempt.failure)
    if (!failed) continue
    const key = safeId(attempt.attemptId) ?? `anon:${attempt.nodeId}:${attempt.attemptNumber}`
    failureMap.set(key, {
      attemptId: safeId(attempt.attemptId),
      nodeId: safeId(attempt.nodeId),
      nodeRunId: safeId(attempt.nodeRunId),
      eventId: null,
      category: safeFailureCategory(attempt.failure, attempt.status === 'FAILED' ? 'failed' : 'unknown'),
      retryable: failureRetryable(attempt.failure),
      outcome: safeToken(attempt.status, 'UNKNOWN'),
      occurredMs: epochMs(attempt.endedAt ?? attempt.startedAt),
    })
  }
  for (const event of events) {
    if (event.type !== 'node.failed' && event.type !== 'node.cancelled') continue
    const attemptId = safeId(event.attemptId)
    if (attemptId && failureMap.has(attemptId)) continue
    const data = eventData(event)
    const key = attemptId ?? `event:${safeId(event.eventId) ?? eventFingerprint(event)}`
    if (failureMap.has(key)) continue
    failureMap.set(key, {
      attemptId,
      nodeId: eventNodeId(event),
      nodeRunId: safeId(event.nodeRunId),
      eventId: safeId(event.eventId),
      category: safeFailureCategory(data.failure, event.type === 'node.cancelled' ? 'cancelled' : 'failed'),
      retryable: failureRetryable(data.failure),
      outcome: safeToken(data.outcome, event.type === 'node.cancelled' ? 'CANCELLED' : 'FAILED'),
      occurredMs: eventOccurredMs(event),
    })
  }
  for (const node of nodeRecords.values()) {
    if (!isObject(node.failure)) continue
    if (failuresHasNodeCurrent(failureMap, node.nodeId, node.attemptCount)) continue
    const key = `node:${node.nodeId}`
    if (!failureMap.has(key)) {
      failureMap.set(key, {
        attemptId: null, nodeId: safeId(node.nodeId), nodeRunId: safeId(node.nodeRunId), eventId: null,
        category: safeFailureCategory(node.failure), retryable: failureRetryable(node.failure),
        outcome: safeToken(node.status, 'FAILED'), occurredMs: epochMs(node.updatedAt),
      })
    }
  }
  const failures = [...failureMap.values()].sort((a, b) => (b.occurredMs ?? -1) - (a.occurredMs ?? -1))

  const retryEvents = events.filter(event => event.type === 'node.retry')
  const retries = retryEvents.length ? retryEvents.slice(0, MAX_SAMPLES).map(event => {
    const data = eventData(event)
    return {
      nodeId: eventNodeId(event),
      attemptId: safeId(event.attemptId),
      previousAttemptId: safeId(data.previousAttemptId),
      attempt: nonNegInt(data.attempt),
      occurredMs: eventOccurredMs(event),
      source: 'event',
    }
  }) : (() => {
    const derived = []
    const byNode = new Map()
    for (const attempt of attempts) {
      if (!byNode.has(attempt.nodeId)) byNode.set(attempt.nodeId, [])
      byNode.get(attempt.nodeId).push(attempt)
    }
    for (const [nodeId, list] of byNode) {
      if (list.length < 2) continue
      for (let i = 1; i < list.length; i++) {
        derived.push({
          nodeId: safeId(nodeId), attemptId: safeId(list[i].attemptId), previousAttemptId: safeId(list[i - 1].attemptId),
          attempt: nonNegInt(list[i].attemptNumber), occurredMs: epochMs(list[i].startedAt), source: 'attempt-history',
        })
      }
    }
    return derived.slice(0, MAX_SAMPLES)
  })()
  const retryCount = retryEvents.length ? retryEvents.length
    : Array.isArray(task.attempts) ? (retries.length || 0) : nonNegInt(task.retryCount)

  const replanEvents = events.filter(event => event.type === 'graph.replanned')
  const repairs = replanEvents.slice(0, MAX_SAMPLES).map(event => {
    const data = eventData(event)
    return {
      eventId: safeId(event.eventId),
      revision: nonNegInt(data.revision),
      replanCount: nonNegInt(data.replanCount),
      occurredMs: eventOccurredMs(event),
    }
  })
  const repairCount = nonNegInt(task.repairCount) ?? (replanEvents.length || (rawEvents.available ? 0 : null))
  const lastReplanCount = replanEvents.length ? nonNegInt(eventData(replanEvents.at(-1)).replanCount) : null
  const replanCount = nonNegInt(task.replanCount) ?? lastReplanCount ?? (replanEvents.length || (rawEvents.available ? 0 : null))

  const graphCompletedEvent = [...events].reverse().find(event => event.type === 'graph.completed') ?? null
  const graphCompletedSchedulerMs = graphCompletedEvent ? finiteNonNeg(eventData(graphCompletedEvent).schedulerDurationMs) : null
  const schedulerDurationMs = finiteNonNeg(task.resources?.durationMs) ?? graphCompletedSchedulerMs
  const durationMs = schedulerDurationMs
    ?? (TERMINAL_STATUSES.has(status) && createdAt !== null && updatedAt !== null ? Math.max(0, updatedAt - createdAt) : null)
  const executionDurations = attempts.map(attempt => durationBetween(epochMs(attempt.startedAt), epochMs(attempt.endedAt)))
  const executionDurationMs = attempts.length && executionDurations.every(value => value !== null)
    ? executionDurations.reduce((a, b) => a + b, 0) : null
  const criticalPathDurationMs = criticalPathDuration(definitionNodes, attempts)

  const contextSamples = []
  let totalContextBytes = null
  const contextByteEvents = []
  for (const event of events) {
    if (!['context.prepared', 'context.pressure', 'context.bundle', 'context.bundle.created', 'context.compiled'].includes(event.type)) continue
    const data = eventData(event)
    const budget = isObject(data.budget) ? data.budget : {}
    const pressure = isObject(data.pressure) ? data.pressure : data
    const bytes = nonNegInt(data.bytes)
    if (event.type === 'context.prepared' && bytes !== null) contextByteEvents.push(bytes)
    contextSamples.push({
      eventId: safeId(event.eventId),
      occurredMs: eventOccurredMs(event),
      nodeId: eventNodeId(event),
      attemptId: safeId(event.attemptId),
      score: finiteNumber(pressure.score ?? pressure.ratio),
      ratio: finiteNumber(pressure.ratio ?? pressure.score),
      band: safeToken(pressure.band ?? pressure.level, null),
      high: typeof pressure.high === 'boolean' ? pressure.high : null,
      bytes,
      pressureFactor: finiteNumber(data.pressureFactor ?? budget.pressureFactor),
      tokenBudget: nonNegInt(budget.tokenBudget ?? budget.budgetTokens ?? data.tokenBudget),
      usedTokens: nonNegInt(budget.usedTokens ?? data.usedTokens),
      remainingTokens: nonNegInt(budget.remainingTokens ?? data.remainingTokens),
      memoryReferences: nonNegInt(data.memoryReferences) ?? (Array.isArray(data.memoryReferences) ? data.memoryReferences.length : null),
      upstreamReferences: nonNegInt(data.upstreamReferences) ?? (Array.isArray(data.upstreamReferences) ? data.upstreamReferences.length : null),
    })
  }
  const fallbackPressure = task.contextPressure ?? (isObject(task.context?.pressure) ? task.context.pressure : null) ?? task.contextBundle?.pressure ?? task.bundle?.pressure ?? null
  const fallbackBudget = task.contextBundle?.budget ?? task.bundle?.budget ?? null
  const lastSample = [...contextSamples].reverse().find(sample => sample.score !== null || sample.bytes !== null) ?? contextSamples.at(-1) ?? null
  const scoreSample = [...contextSamples].reverse().find(sample => sample.score !== null || sample.ratio !== null)
  const score = finiteNumber(scoreSample?.score ?? scoreSample?.ratio) ?? finiteNumber(fallbackPressure?.score ?? fallbackPressure?.ratio ?? (typeof fallbackPressure === 'number' ? fallbackPressure : null))
  const ratio = finiteNumber(scoreSample?.ratio ?? scoreSample?.score) ?? finiteNumber(fallbackPressure?.ratio ?? fallbackPressure?.score) ?? score
  if (contextByteEvents.length) totalContextBytes = sumKnown(contextByteEvents).sum
  const pressureCoverage = score !== null
    ? (contextSamples.some(sample => sample.score !== null || sample.ratio !== null) ? coverageOf(contextSamples.filter(sample => sample.score !== null || sample.ratio !== null).length, contextSamples.length) : 'partial')
    : 'unknown'
  const contextPressure = {
    score,
    ratio,
    band: safeToken(scoreSample?.band ?? fallbackPressure?.band ?? fallbackPressure?.level, null),
    high: typeof (scoreSample?.high ?? fallbackPressure?.high) === 'boolean' ? (scoreSample?.high ?? fallbackPressure?.high) : null,
    bytes: lastSample?.bytes ?? nonNegInt(task.contextBundle?.bytes) ?? null,
    totalBytes: totalContextBytes,
    tokenBudget: lastSample?.tokenBudget ?? nonNegInt(fallbackBudget?.tokenBudget),
    usedTokens: lastSample?.usedTokens ?? nonNegInt(fallbackBudget?.usedTokens),
    remainingTokens: lastSample?.remainingTokens ?? nonNegInt(fallbackBudget?.remainingTokens),
    pressureFactor: lastSample?.pressureFactor ?? finiteNumber(fallbackBudget?.pressureFactor),
    samples: contextSamples.slice(0, MAX_SAMPLES),
    sampleCount: contextSamples.length,
    memoryReferences: sumKnown(contextSamples.map(sample => sample.memoryReferences)).sum,
    upstreamReferences: sumKnown(contextSamples.map(sample => sample.upstreamReferences)).sum,
    coverage: pressureCoverage,
    evidenceCoverage: contextSamples.length || fallbackPressure ? 'partial' : 'unknown',
  }

  const retrievalEvents = events.filter(event => RETRIEVAL_EVENT_TYPES.has(event.type) || safeToken(event.type, '').includes('retrieval'))
  const retrievalSources = []
  let retrievalHits = sumKnown(retrievalEvents.map(event => {
    const data = eventData(event)
    return nonNegInt(data.hits ?? data.hitCount ?? data.count ?? data.resultCount) ?? (Array.isArray(data.results) ? data.results.length : null)
  }))
  let retrievalTokens = sumKnown(retrievalEvents.map(event => nonNegInt(eventData(event).estimatedTokens)))
  let retrievalDuration = sumKnown(retrievalEvents.map(event => nonNegInt(eventData(event).durationMs)))
  let retrievalTruncated = null
  for (const event of retrievalEvents) {
    const data = eventData(event)
    if (typeof data.truncated === 'boolean') retrievalTruncated = retrievalTruncated === true || data.truncated
    if (Array.isArray(data.sources)) {
      for (const source of data.sources.slice(0, 20)) {
        if (!isObject(source) || retrievalSources.length >= 50) continue
        retrievalSources.push({
          source: safeToken(source.source ?? source.id ?? source.type, null),
          status: safeToken(source.status, null),
          count: nonNegInt(source.count),
        })
      }
    }
  }
  const fallbackRetrieval = isObject(task.retrievalStats) ? task.retrievalStats : isObject(task.retrieval) ? task.retrieval : null
  if (fallbackRetrieval && !retrievalEvents.length) {
    retrievalHits = { sum: nonNegInt(fallbackRetrieval.hits ?? fallbackRetrieval.totalHits), known: nonNegInt(fallbackRetrieval.hits ?? fallbackRetrieval.totalHits) !== null ? 1 : 0 }
    retrievalTokens = { sum: nonNegInt(fallbackRetrieval.estimatedTokens), known: nonNegInt(fallbackRetrieval.estimatedTokens) !== null ? 1 : 0 }
    retrievalDuration = { sum: nonNegInt(fallbackRetrieval.durationMs), known: nonNegInt(fallbackRetrieval.durationMs) !== null ? 1 : 0 }
    retrievalTruncated = typeof fallbackRetrieval.truncated === 'boolean' ? fallbackRetrieval.truncated : null
  }
  const retrieval = {
    requests: retrievalEvents.length ? retrievalEvents.length : nonNegInt(fallbackRetrieval?.requests ?? fallbackRetrieval?.queries),
    hits: retrievalHits.sum,
    memoryReferences: contextPressure.memoryReferences,
    upstreamReferences: contextPressure.upstreamReferences,
    estimatedTokens: retrievalTokens.sum,
    durationMs: retrievalDuration.sum,
    truncated: retrievalTruncated,
    sources: retrievalSources,
    coverage: retrievalEvents.length ? (retrievalHits.sum !== null ? 'full' : 'partial') : fallbackRetrieval ? 'partial' : 'unknown',
  }

  const reusedKeys = new Set()
  const reusedArtifactIds = new Set()
  for (const event of events) {
    const data = eventData(event)
    if (event.type === 'artifact.reused') {
      const artifactId = safeId(data.artifactId)
      if (artifactId) reusedArtifactIds.add(artifactId)
      reusedKeys.add(artifactId ?? safeId(event.attemptId) ?? `event:${safeId(event.eventId) ?? eventFingerprint(event)}`)
    } else if (event.type === 'node.completed' && data.reused === true) {
      const artifactId = safeId(data.resultRef)
      if (artifactId) reusedArtifactIds.add(artifactId)
      reusedKeys.add(artifactId ?? safeId(event.attemptId) ?? `event:${safeId(event.eventId) ?? eventFingerprint(event)}`)
    }
  }
  const artifactIds = [...new Set((Array.isArray(task.artifacts) ? task.artifacts : [])
    .map(item => safeId(isObject(item) ? item.artifactId ?? item.id : item)).filter(Boolean))].slice(0, 200)
  const artifactReuse = {
    reusedCount: rawEvents.available || reusedKeys.size ? reusedKeys.size : nonNegInt(task.artifactReuseCount),
    reusedArtifactIds: [...reusedArtifactIds].sort().slice(0, 200),
    artifactIds,
    coverage: rawEvents.available || reusedKeys.size ? 'full' : 'unknown',
  }

  const verification = isObject(task.evidence?.verification) ? task.evidence.verification : isObject(task.verification) ? task.verification : null
  const completedEvents = events.filter(event => event.type === 'graph.completed')
  const verificationResults = Array.isArray(verification?.results) ? verification.results.slice(0, 200).map(result => ({
    criterionId: safeId(result?.criterionId ?? result?.id),
    nodeId: safeId(result?.nodeId),
    status: safeToken(result?.status, null),
    required: typeof result?.required === 'boolean' ? result.required : typeof result?.critical === 'boolean' ? result.critical : null,
  })) : []
  const verificationCounts = {}
  for (const key of ['PASS', 'FAIL', 'PARTIAL', 'UNKNOWN']) {
    verificationCounts[key] = nonNegInt(verification?.counts?.[key])
  }
  const completionEvidence = {
    status: verificationStatus,
    overall: safeToken(verification?.overall, verificationStatus),
    total: nonNegInt(verification?.total) ?? (Array.isArray(verification?.results) ? verification.results.length : null),
    counts: verificationCounts,
    results: verificationResults,
    graphCompleted: completedEvents.length ? true : rawEvents.available ? false : null,
    completedAt: completedEvents.length ? eventOccurredMs(completedEvents.at(-1)) : status === 'COMPLETED' ? updatedAt : null,
    coverage: verification || verificationStatus ? 'full' : completedEvents.length ? 'partial' : 'unknown',
  }

  const unknownAttempts = Array.isArray(task.attempts) ? attempts.filter(attempt => attempt.status === 'UNKNOWN').length : null
  const reconciledEvents = events.filter(event => event.type === 'node.reconciled')
  const interruptedCount = attempts.filter(attempt => safeFailureCategory(attempt.failure, '') === 'interrupted').length
  const recoveryEvents = events.filter(event => RECOVERY_EVENT_TYPES.has(event.type) || safeToken(event.type, '').includes('recover'))
    .slice(0, MAX_SAMPLES).map(event => ({
      eventId: safeId(event.eventId), type: safeToken(event.type, 'unknown'), occurredMs: eventOccurredMs(event),
      nodeId: eventNodeId(event), attemptId: safeId(event.attemptId),
    }))
  const recoveryStatus = unknownAttempts > 0 || status === 'UNKNOWN' ? 'unknown-attempts'
    : reconciledEvents.length ? 'reconciled'
      : interruptedCount > 0 ? 'interrupted'
        : recoveryEvents.length ? 'recorded'
          : attempts.length || rawEvents.available ? 'not-required' : 'unknown'
  const recovery = {
    required: unknownAttempts > 0 || status === 'UNKNOWN' ? true : attempts.length || rawEvents.available ? false : null,
    status: recoveryStatus,
    unknownAttempts,
    reconciledCount: rawEvents.available ? reconciledEvents.length : null,
    interruptedCount: Array.isArray(task.attempts) ? interruptedCount : null,
    revision,
    events: recoveryEvents,
    coverage: attempts.length || rawEvents.available || recoveryStatus === 'unknown-attempts' ? 'full' : 'unknown',
  }

  const resourceBudget = buildResourceBudget(task)
  const insights = buildInsights({
    task, status, executionStatus, definitionNodes, nodeRecords, attempts, attemptViews, events,
    rawEventsAvailable: rawEvents.available, routingDecisions, modelUsage, cost, failures,
    retryCount, repairCount, replanCount, contextPressure, artifactReuse, completionEvidence,
    recovery, resourceBudget, measurements,
  })

  return {
    task: {
      taskId,
      parentTaskId: safeId(task.parentTaskId),
      rootTaskId: safeId(task.rootTaskId),
      graphRunId,
      projectKey,
      sessionId,
      status,
      executionStatus,
      verificationStatus,
      advisoryOnly: true,
      progress: insights.progress,
      resourceBudget,
      createdAt,
      updatedAt,
      durationMs,
      durations: {
        durationMs,
        executionDurationMs,
        schedulerDurationMs,
        criticalPathDurationMs,
        coverage: durationMs !== null ? 'full' : 'unknown',
      },
      correlation: {
        taskId, rootTaskId: safeId(task.rootTaskId), parentTaskId: safeId(task.parentTaskId),
        graphRunId, sessionId, traceIds, spanIds,
      },
      timeline,
      eventCount: events.length,
      attempts: attemptViews,
      attemptsTruncated,
      agentAssignments,
      routingDecisions,
      modelUsage,
      cost,
      toolMetadata,
      dependencies,
      dependencyEdges,
      failures,
      retries,
      retryCount,
      repairs,
      repairCount,
      replanCount,
      contextPressure,
      retrieval,
      artifactReuse,
      completionEvidence,
      recovery,
      explanations: insights.explanations,
      recoveryGuidance: insights.recoveryGuidance,
      actionHints: insights.actionHints,
    },
    eventStats: {
      available: rawEvents.available,
      rawCount: mergedRaw.rawCount,
      uniqueCount: mergedRaw.uniqueCount,
      duplicates: mergedRaw.duplicates,
      truncated: mergedRaw.truncated || timelineTruncated,
    },
  }
}

function failuresHasNodeCurrent(failureMap, nodeId, attemptCount) {
  const count = nonNegInt(attemptCount)
  for (const failure of failureMap.values()) {
    if (failure.nodeId !== nodeId) continue
    if (failure.attemptId !== null || count === null || count <= 1) return true
  }
  return false
}

function statusCounts(tasks) {
  const counts = {}
  for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1
  return counts
}

function aggregateGroup(keyField, key, tasks) {
  const counts = statusCounts(tasks)
  const durations = tasks.map(task => task.durationMs).filter(value => value !== null)
  const tokens = tasks.map(task => task.modelUsage.totals.total)
  const knownTokens = tokens.filter(value => value !== null)
  const byCurrency = {}
  for (const task of tasks) {
    for (const [currency, entry] of Object.entries(task.cost.byCurrency)) {
      byCurrency[currency] ??= { amount: 0, reportedAmount: 0, estimatedAmount: 0 }
      for (const field of ['amount', 'reportedAmount', 'estimatedAmount']) byCurrency[currency][field] += entry[field]
    }
  }
  for (const entry of Object.values(byCurrency)) {
    for (const field of ['amount', 'reportedAmount', 'estimatedAmount']) entry[field] = Math.round(entry[field] * 1e12) / 1e12
  }
  const currencies = Object.keys(byCurrency).sort()
  const single = currencies.length === 1 ? currencies[0] : null
  return {
    [keyField]: key,
    taskCount: tasks.length,
    completed: counts.COMPLETED ?? 0,
    failed: counts.FAILED ?? 0,
    cancelled: counts.CANCELLED ?? 0,
    running: counts.RUNNING ?? 0,
    unknown: counts.UNKNOWN ?? 0,
    statusCounts: counts,
    failureCount: tasks.reduce((sum, task) => sum + task.failures.length, 0),
    retryCount: sumKnown(tasks.map(task => task.retryCount)).sum,
    durationMs: {
      total: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
      average: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
      known: durations.length,
      expected: tasks.length,
      coverage: coverageOf(durations.length, tasks.length),
    },
    totalTokens: knownTokens.length ? knownTokens.reduce((a, b) => a + b, 0) : null,
    cost: {
      amount: single ? byCurrency[single].amount : null,
      currency: single,
      byCurrency,
      coverage: coverageOf(tasks.filter(task => task.cost.amount !== null || Object.keys(task.cost.byCurrency).length > 0).length, tasks.length),
    },
    lastUpdatedAt: tasks.reduce((max, task) => task.updatedAt !== null && (max === null || task.updatedAt > max) ? task.updatedAt : max, null),
  }
}

function buildSummaries(tasks) {
  const sessionGroups = new Map()
  const projectGroups = new Map()
  for (const task of tasks) {
    if (task.sessionId) {
      if (!sessionGroups.has(task.sessionId)) sessionGroups.set(task.sessionId, [])
      sessionGroups.get(task.sessionId).push(task)
    }
    if (task.projectKey) {
      if (!projectGroups.has(task.projectKey)) projectGroups.set(task.projectKey, [])
      projectGroups.get(task.projectKey).push(task)
    }
  }
  const sortGroups = groups => [...groups.values()]
    .map(group => ({ group, last: group.reduce((max, task) => task.updatedAt !== null && (max === null || task.updatedAt > max) ? task.updatedAt : max, null) }))
    .sort((a, b) => (b.last ?? -1) - (a.last ?? -1))
    .slice(0, MAX_GROUP_SUMMARIES)
    .map(entry => entry.group)

  const sessionSummaries = sortGroups(sessionGroups).map(group => aggregateGroup('sessionId', group[0].sessionId, group))
  const projectSummaries = sortGroups(projectGroups).map(group => aggregateGroup('projectKey', group[0].projectKey, group))

  const recentFailures = tasks.flatMap(task => task.failures.map(failure => ({
    taskId: task.taskId,
    projectKey: task.projectKey,
    sessionId: task.sessionId,
    nodeId: failure.nodeId,
    attemptId: failure.attemptId,
    category: failure.category,
    retryable: failure.retryable,
    occurredMs: failure.occurredMs,
  }))).sort((left, right) => (right.occurredMs ?? -1) - (left.occurredMs ?? -1)).slice(0, MAX_RECENT_FAILURES)

  const counts = statusCounts(tasks)
  const durations = tasks.map(task => task.durationMs).filter(value => value !== null)
  const settled = (counts.COMPLETED ?? 0) + (counts.FAILED ?? 0) + (counts.CANCELLED ?? 0)
  const costByCurrency = {}
  for (const task of tasks) {
    for (const [currency, entry] of Object.entries(task.cost.byCurrency)) {
      costByCurrency[currency] ??= { amount: 0, reportedAmount: 0, estimatedAmount: 0 }
      for (const field of ['amount', 'reportedAmount', 'estimatedAmount']) costByCurrency[currency][field] += entry[field]
    }
  }
  for (const entry of Object.values(costByCurrency)) {
    for (const field of ['amount', 'reportedAmount', 'estimatedAmount']) entry[field] = Math.round(entry[field] * 1e12) / 1e12
  }
  const currencies = Object.keys(costByCurrency).sort()
  const single = currencies.length === 1 ? currencies[0] : null
  const costTasks = tasks.filter(task => Object.keys(task.cost.byCurrency).length > 0).length

  const performanceSummary = {
    tasks: tasks.length,
    completed: counts.COMPLETED ?? 0,
    failed: counts.FAILED ?? 0,
    cancelled: counts.CANCELLED ?? 0,
    statusCounts: counts,
    successRate: settled > 0 ? (counts.COMPLETED ?? 0) / settled : null,
    durationMs: {
      total: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
      average: durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null,
      min: durations.length ? Math.min(...durations) : null,
      max: durations.length ? Math.max(...durations) : null,
      known: durations.length,
      expected: tasks.length,
      coverage: coverageOf(durations.length, tasks.length),
    },
    failureCount: tasks.reduce((sum, task) => sum + task.failures.length, 0),
    retryCount: sumKnown(tasks.map(task => task.retryCount)).sum,
    repairCount: sumKnown(tasks.map(task => task.repairCount)).sum,
  }
  const hasReportedCost = tasks.some(task => task.cost.knownAmount !== null)
  const hasEstimatedCost = tasks.some(task => task.cost.estimatedAmount !== null)
  const costSummary = {
    amount: single ? costByCurrency[single].amount : null,
    currency: single,
    knownAmount: single && hasReportedCost ? costByCurrency[single].reportedAmount : null,
    estimatedAmount: single && hasEstimatedCost ? costByCurrency[single].estimatedAmount : null,
    byCurrency: costByCurrency,
    coverage: coverageOf(costTasks, tasks.length),
    tasksWithCost: costTasks,
    totalTasks: tasks.length,
  }

  return { sessionSummaries, projectSummaries, recentFailures, performanceSummary, costSummary }
}

function overallCoverage(domainValues) {
  const list = domainValues.filter(value => typeof value === 'string')
  if (!list.length || list.every(value => value === 'unknown')) return 'unknown'
  return list.every(value => value === 'full') ? 'full' : 'partial'
}

function validateOwnerKey(ownerKey) {
  if (typeof ownerKey !== 'string' || !ownerKey.trim() || ownerKey.length > 256 || /[\u0000-\u001f\u007f]/.test(ownerKey)) {
    const error = new TypeError('ownerKey is required and must be a non-empty string of at most 256 characters')
    error.code = 'owner-key-required'
    throw error
  }
  return ownerKey
}

function normalizeLimit(limit) {
  if (limit === undefined || limit === null) return DEFAULT_LIMIT
  const value = typeof limit === 'string' && limit.trim() !== '' ? Number(limit) : limit
  if (!Number.isInteger(value) || value < 0) return DEFAULT_LIMIT
  return Math.min(value, MAX_LIMIT)
}

export function createTaskDiagnostics(tasks, { ownerKey, projectKey, limit, now, telemetry } = {}) {
  const owner = validateOwnerKey(ownerKey)
  const effectiveLimit = normalizeLimit(limit)
  const nowMs = (() => {
    try {
      const value = typeof now === 'function' ? now() : now
      return epochMs(value) ?? Date.now()
    } catch {
      return Date.now()
    }
  })()

  // Owner (and optional project) scope is applied before reading nested task data, deduplicating, or sorting.
  const source = Array.isArray(tasks) ? tasks
    : isObject(tasks) && Array.isArray(tasks.tasks) ? tasks.tasks
      : isObject(tasks) && isObject(tasks.task) ? [tasks.task]
        : isObject(tasks) ? [tasks] : []
  const owned = []
  for (const task of source) {
    if (!isObject(task) || task.ownerKey !== owner) continue
    if (projectKey !== undefined && projectKey !== null && task.projectKey !== projectKey) continue
    owned.push(task)
  }

  const byTaskId = new Map()
  owned.forEach((task, index) => {
    const taskId = safeId(task.taskId)
    const key = taskId ?? `__index_${index}`
    if (!byTaskId.has(key)) {
      byTaskId.set(key, task)
      return
    }
    const existing = byTaskId.get(key)
    const existingTime = epochMs(existing.updatedAt) ?? epochMs(existing.createdAt) ?? -1
    const nextTime = epochMs(task.updatedAt) ?? epochMs(task.createdAt) ?? -1
    const primary = nextTime >= existingTime ? task : existing
    const secondary = primary === task ? existing : task
    const primaryEvents = Array.isArray(primary.evidence?.events) ? primary.evidence.events : Array.isArray(primary.events) ? primary.events : []
    const secondaryEvents = Array.isArray(secondary.evidence?.events) ? secondary.evidence.events : Array.isArray(secondary.events) ? secondary.events : []
    byTaskId.set(key, {
      ...primary,
      evidence: { ...(isObject(primary.evidence) ? primary.evidence : {}), events: [...primaryEvents, ...secondaryEvents] },
    })
  })

  const sortedOwned = [...byTaskId.values()].sort((left, right) => {
    const a = epochMs(left.updatedAt) ?? epochMs(left.createdAt)
    const b = epochMs(right.updatedAt) ?? epochMs(right.createdAt)
    if (a !== b) return (b ?? -1) - (a ?? -1)
    return String(left.taskId ?? '').localeCompare(String(right.taskId ?? ''))
  })
  const selectedRaw = sortedOwned.slice(0, effectiveLimit)
  const selectedTaskIds = new Set(selectedRaw.map(task => safeId(task.taskId)).filter(Boolean))
  const selectedGraphRunIds = new Set(selectedRaw.map(task => safeId(task.graphRunId ?? task.taskId)).filter(Boolean))
  const resolvedTelemetry = telemetrySource(telemetry)

  const built = selectedRaw.map(task => buildTaskDiagnostics(task, {
    ownerKey: owner, telemetrySource: resolvedTelemetry, selectedTaskIds, selectedGraphRunIds,
  }))
  const taskViews = built.map(entry => entry.task)
  const summaries = buildSummaries(taskViews)

  const domainList = keys => taskViews.map(task => keys.reduce((value, key) => value ?? task[key]?.coverage ?? null, null))
  const domains = {
    timeline: coverageOf(taskViews.filter(task => task.eventCount > 0).length, taskViews.length),
    attempts: coverageOf(taskViews.filter(task => task.attempts.length > 0 || task.status === 'READY').length, taskViews.length),
    routing: coverageOf(taskViews.filter(task => task.routingDecisions.length > 0).length, taskViews.length),
    modelUsage: overallCoverage(domainList(['modelUsage'])),
    cost: overallCoverage(domainList(['cost'])),
    tools: coverageOf(taskViews.filter(task => task.toolMetadata.length > 0).length, taskViews.length),
    contextPressure: overallCoverage(domainList(['contextPressure'])),
    retrieval: overallCoverage(domainList(['retrieval'])),
    artifactReuse: overallCoverage(domainList(['artifactReuse'])),
    completionEvidence: overallCoverage(domainList(['completionEvidence'])),
    recovery: overallCoverage(domainList(['recovery'])),
  }
  const telemetryStatus = resolvedTelemetry.status

  return {
    schema: TASK_DIAGNOSTICS_SCHEMA,
    version: 1,
    generatedAt: nowMs,
    ownerKey: owner,
    projectKey: projectKey === undefined ? null : safeId(projectKey),
    query: {
      projectKey: projectKey === undefined ? null : safeId(projectKey),
      limit: effectiveLimit,
      matched: sortedOwned.length,
      returned: taskViews.length,
      truncated: sortedOwned.length > taskViews.length,
    },
    tasks: taskViews,
    ...summaries,
    dataCoverage: {
      coverage: overallCoverage(Object.values(domains)),
      tasks: { matched: sortedOwned.length, returned: taskViews.length, limit: effectiveLimit, truncated: sortedOwned.length > taskViews.length },
      events: {
        tasksWithEvents: built.filter(entry => entry.eventStats.available).length,
        totalTasks: taskViews.length,
        observedEvents: built.reduce((sum, entry) => sum + entry.eventStats.rawCount, 0),
        uniqueEvents: built.reduce((sum, entry) => sum + entry.eventStats.uniqueCount, 0),
        duplicatesRemoved: built.reduce((sum, entry) => sum + entry.eventStats.duplicates, 0),
        truncatedTasks: built.filter(entry => entry.eventStats.truncated).length,
      },
      attemptsTruncatedTasks: taskViews.filter(task => task.attemptsTruncated).length,
      domains,
      telemetry: telemetryStatus,
    },
  }
}

const EXPORT_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const FORBIDDEN_EXPORT_KEYS = new Set([
  'objective', 'objectives', 'objectivetext', 'inputs', 'rawinputs', 'prompt', 'prompttext', 'rawprompt', 'systemprompt',
  'userprompt', 'content', 'rawcontent', 'responsetext', 'text', 'rawtext', 'structured', 'result', 'outputs', 'output',
  'input', 'value', 'values', 'actual', 'actualvalue',
  'expectedvalue', 'description', 'descriptions', 'message', 'messages', 'errormessage', 'stack', 'stacktrace',
  'failure', 'error', 'cause', 'reason', 'path', 'paths', 'filepath', 'filepaths', 'filename', 'filenames',
  'dirname', 'cwd', 'workdir', 'directory', 'directories', 'workspace', 'workspacepath', 'allowedfiles', 'privatepath',
  'repositorypath', 'homedir', 'authorization', 'credential', 'credentials', 'apikey', 'secret', 'secrets', 'password',
  'passwd', 'privatekey', 'accesskey', 'accesstoken', 'refreshtoken', 'idtoken', 'bearer', 'cookie', 'cookies', 'setcookie',
  'headers', 'header', 'env', 'plan', 'definition', 'raw', 'rawevent', 'body', 'payload', 'args', 'arguments', 'params',
  'parameters', 'toolinput', 'toolargs', 'toolresult', 'stdout', 'stderr', 'config', 'extra', 'metadata', 'data', 'trace',
])
const PRIVATE_VALUE_RE = /(?:file:\/\/|^[A-Za-z]:\\|^\\\\|(?:^|[\s"'(])\/(?:Users|home|private|var\/folders|etc|tmp)\/|~\/|\bsk-[A-Za-z0-9]{10,}|\bBearer\s+[A-Za-z0-9._-]{8,}|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b)/

function cleanExport(value, parentKey = '', depth = 0) {
  if (depth > 12) return undefined
  if (value === null) return null
  const type = typeof value
  if (type === 'number') return Number.isFinite(value) ? value : null
  if (type === 'boolean') return value
  if (type === 'string') {
    if (value.length > 512 || /[\u0000-\u001f\u007f]/.test(value) || PRIVATE_VALUE_RE.test(value)) return null
    return value
  }
  if (Array.isArray(value)) {
    const out = []
    for (const item of value.slice(0, 2_000)) {
      const cleaned = cleanExport(item, parentKey, depth + 1)
      if (cleaned !== undefined) out.push(cleaned)
    }
    return out
  }
  if (type !== 'object') return undefined
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return undefined
  const out = {}
  const usageContainer = parentKey === 'totals' || parentKey === 'usage' || parentKey === 'modelUsage'
  for (const [key, item] of Object.entries(value)) {
    if (!EXPORT_KEY_RE.test(key)) continue
    const lower = key.toLowerCase()
    if (FORBIDDEN_EXPORT_KEYS.has(lower)) {
      const usageValue = usageContainer && (lower === 'input' || lower === 'output') && (item === null || typeof item === 'number')
      if (!usageValue) continue
    }
    const cleaned = cleanExport(item, key, depth + 1)
    if (cleaned !== undefined) out[key] = cleaned
  }
  return out
}

export function exportTaskDiagnostics(input, options = {}) {
  let diagnostics
  if (isObject(input) && input.schema === TASK_DIAGNOSTICS_SCHEMA && Array.isArray(input.tasks)) {
    diagnostics = input
  } else if (isObject(input) && isObject(input.diagnostics) && input.diagnostics.schema === TASK_DIAGNOSTICS_SCHEMA) {
    diagnostics = input.diagnostics
  } else {
    diagnostics = createTaskDiagnostics(input, options ?? {})
  }
  return cleanExport(diagnostics)
}
