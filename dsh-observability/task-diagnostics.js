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

  const upsert = (key, patch) => {
    const current = records.get(key) ?? { key, attemptId: null, nodeId: null, model: null, provider: null, usage: null, cost: null }
    records.set(key, {
      ...current,
      ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== null && value !== undefined)),
      usage: patch.usage !== undefined ? mergeUsage(current.usage, patch.usage) : current.usage,
      cost: patch.cost !== undefined ? mergeCost(current.cost, patch.cost) : current.cost,
    })
  }

  const attemptKey = (attempt, index) => safeId(attempt.attemptId)
    ? `attempt:${attempt.attemptId}` : `anon:${attempt.nodeId ?? ''}:${attempt.attemptNumber ?? ''}:${index}`

  attempts.forEach((attempt, index) => {
    const key = attemptKey(attempt, index)
    const result = isObject(attempt.result) ? attempt.result : {}
    const usage = normalizeUsage(result.usage ?? attempt.usage)
    const cost = normalizeCost(result.cost ?? attempt.cost ?? result.usage?.cost ?? attempt.usage?.cost)
    if (usage) attemptIdsWithUsage.add(attempt.attemptId ?? key)
    if (cost) attemptIdsWithCost.add(attempt.attemptId ?? key)
    upsert(key, {
      attemptId: safeId(attempt.attemptId),
      nodeId: safeId(attempt.nodeId),
      model: safeModel(result.model ?? attempt.model),
      provider: safeId(result.provider ?? attempt.provider, 128),
      usage,
      cost,
    })
    if (safeId(attempt.nodeId)) nodeIdsWithRecords.add(attempt.nodeId)
  })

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
      const cost = normalizeCost(data.cost ?? data.usage?.cost)
      if (usage || cost) {
        const key = attemptId ? `attempt:${attemptId}` : `event:${safeId(event.eventId) ?? eventFingerprint(event)}`
        upsert(key, {
          attemptId, nodeId,
          model: safeModel(data.model), provider: safeId(data.provider, 128),
          usage, cost,
        })
        if (usage && attemptId) attemptIdsWithUsage.add(attemptId)
        if (cost && attemptId) attemptIdsWithCost.add(attemptId)
        if (nodeId) nodeIdsWithRecords.add(nodeId)
      }
    } else if (type === 'graph.planner.completed') {
      const usage = normalizeUsage(data.usage)
      const cost = normalizeCost(data.cost)
      if (usage || cost) upsert(`planner:${safeId(event.eventId) ?? eventFingerprint(event)}`, { usage, cost })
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
      })
      nodeIdsWithRecords.add(node.nodeId)
    }
  }

  const allRecords = [...records.values()].filter(record => record.usage || record.cost)
  const usageRecords = allRecords.filter(record => record.usage)
  const costRecords = allRecords.filter(record => record.cost)

  return { allRecords, usageRecords, costRecords, attemptIdsWithUsage, attemptIdsWithCost }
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

  return {
    totals,
    samples: measurements.usageRecords.length,
    coveredAttempts: expected ? Math.min(covered, expected) : 0,
    totalAttempts: attempts.length,
    byModel,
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
      usage: cleanUsageView(normalizeUsage(result.usage ?? attempt.usage)),
      cost: normalizeCost(result.cost ?? attempt.cost),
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
  const source = Array.isArray(tasks) ? tasks : isObject(tasks) && Array.isArray(tasks.tasks) ? tasks.tasks : isObject(tasks) ? [tasks] : []
  const owned = []
  for (const task of source) {
    if (!isObject(task) || task.ownerKey !== owner) continue
    if (projectKey !== undefined && task.projectKey !== projectKey) continue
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
