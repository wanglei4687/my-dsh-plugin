const USAGE_KEYS = ['input', 'output', 'total', 'cacheRead', 'cacheWrite', 'reasoning']

function duration(attempt) {
  return Number.isSafeInteger(attempt.endedAt) && Number.isSafeInteger(attempt.startedAt)
    ? Math.max(0, attempt.endedAt - attempt.startedAt) : null
}

function criticalPath(inspection) {
  const attempts = new Map()
  for (const attempt of inspection.attempts) {
    if (attempt.status !== 'SUCCEEDED' || duration(attempt) === null) continue
    const previous = attempts.get(attempt.nodeId)
    if (!previous || attempt.attemptNumber > previous.attemptNumber) attempts.set(attempt.nodeId, attempt)
  }
  const byId = new Map(inspection.definition.nodes.map(node => [node.id, node]))
  const memo = new Map()
  const visiting = new Set()
  function visit(id) {
    if (memo.has(id)) return memo.get(id)
    if (visiting.has(id)) return null
    visiting.add(id)
    const node = byId.get(id)
    if (!node) return null
    const parents = node.dependsOn.map(visit)
    if (parents.some(value => value === null)) return null
    const own = duration(attempts.get(id) ?? {}) ?? 0
    const value = Math.max(0, ...parents) + own
    visiting.delete(id)
    memo.set(id, value)
    return value
  }
  const values = inspection.definition.nodes.map(node => visit(node.id))
  return values.some(value => value === null) ? null : Math.max(0, ...values)
}

function accountedRecords(inspection) {
  return Array.isArray(inspection.attempts) && inspection.attempts.length ? inspection.attempts : inspection.nodes
}

function usage(inspection) {
  const totals = Object.fromEntries(USAGE_KEYS.map(key => [key, null]))
  const records = accountedRecords(inspection).filter(record => record.result?.physicalExecution !== false)
  let covered = 0
  let tokenCovered = 0
  const coveredNodeIds = new Set()
  for (const record of records) {
    const value = record.result?.usage
    if (!value || typeof value !== 'object') continue
    let known = false
    for (const key of USAGE_KEYS.filter(key => key !== 'total')) {
      if (!Number.isSafeInteger(value[key]) || value[key] < 0) continue
      totals[key] = (totals[key] ?? 0) + value[key]
      known = true
    }
    const inputOutputKnown = Number.isSafeInteger(value.input) && value.input >= 0 &&
      Number.isSafeInteger(value.output) && value.output >= 0
    const total = Number.isSafeInteger(value.total) && value.total >= 0 ? value.total :
      inputOutputKnown ? value.input + value.output : null
    if (total !== null) {
      totals.total = (totals.total ?? 0) + total
      tokenCovered++
      known = true
    }
    if (known) {
      covered++
      coveredNodeIds.add(record.nodeId)
    }
  }
  return {
    totals,
    coveredNodes: coveredNodeIds.size,
    totalNodes: inspection.nodes.length,
    coveredAttempts: covered,
    tokenCoveredAttempts: tokenCovered,
    totalAttempts: records.length,
    accountingScope: 'all-attempts',
  }
}

function costs(inspection) {
  const byCurrency = {}
  const records = accountedRecords(inspection).filter(record => record.result?.physicalExecution !== false)
  let unknown = 0
  let unknownAttempts = 0
  for (const record of records) {
    const cost = record.result?.cost
    if (!cost || typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || cost.amount < 0 || typeof cost.currency !== 'string') {
      unknownAttempts++
      if (inspection.nodes.some(node => node.nodeId === record.nodeId)) unknown++
      continue
    }
    byCurrency[cost.currency] ??= { amount: 0, estimatedAmount: 0, reportedAmount: 0, micros: 0, estimatedMicros: 0, reportedMicros: 0 }
    const entry = byCurrency[cost.currency]
    const micros = Math.round(cost.amount * 1_000_000)
    entry.micros += micros
    if (cost.estimated === true) entry.estimatedMicros += micros
    else entry.reportedMicros += micros
    entry.amount = entry.micros / 1_000_000
    entry.estimatedAmount = entry.estimatedMicros / 1_000_000
    entry.reportedAmount = entry.reportedMicros / 1_000_000
  }
  for (const entry of Object.values(byCurrency)) {
    delete entry.micros
    delete entry.estimatedMicros
    delete entry.reportedMicros
  }
  return {
    byCurrency,
    unknownNodes: Math.min(unknown, inspection.nodes.length),
    unknownAttempts,
    totalAttempts: records.length,
    accountingScope: 'all-attempts',
  }
}

export function createGraphReport(input) {
  if (Array.isArray(input)) {
    const reports = input.map(createGraphReport)
    const byMode = {}
    for (const report of reports) {
      byMode[report.mode] ??= { runs: 0, succeeded: 0, failed: 0, unknown: 0 }
      byMode[report.mode].runs++
      if (report.outcome === 'SUCCEEDED') byMode[report.mode].succeeded++
      else if (report.outcome === 'UNKNOWN') byMode[report.mode].unknown++
      else byMode[report.mode].failed++
    }
    return { runCount: reports.length, byMode, reports }
  }
  const inspection = input
  const nodeAttempts = new Map()
  for (const attempt of inspection.attempts) nodeAttempts.set(attempt.nodeId, (nodeAttempts.get(attempt.nodeId) ?? 0) + 1)
  const failureCategories = {}
  for (const attempt of inspection.attempts) {
    const category = attempt.failure?.category
    if (category) failureCategories[category] = (failureCategories[category] ?? 0) + 1
  }
  const criticalPathDurationMs = criticalPath(inspection)
  const completion = [...inspection.events].reverse().find(event => event.type === 'graph.completed')
  const schedulerDurationMs = completion?.data?.schedulerDurationMs ?? null
  const executionDurations = inspection.attempts.map(duration)
  const executionDurationMs = executionDurations.every(value => value !== null)
    ? executionDurations.reduce((sum, value) => sum + value, 0) : null
  const contextTransferBytes = inspection.events.filter(event => event.type === 'context.prepared')
    .reduce((sum, event) => sum + (Number.isSafeInteger(event.data?.bytes) ? event.data.bytes : 0), 0)
  const agentNodes = inspection.nodes.filter(node => inspection.definition.nodes.find(definition => definition.id === node.nodeId)?.type === 'agent')
  const succeededAgentNodes = agentNodes.filter(node => node.status === 'SUCCEEDED').length
  return {
    graphRunId: inspection.graphRunId,
    mode: inspection.mode,
    outcome: inspection.status,
    graphSuccess: inspection.status === 'SUCCEEDED',
    nodeCount: inspection.nodes.length,
    succeededNodes: inspection.nodes.filter(node => node.status === 'SUCCEEDED').length,
    nodeSuccessRate: inspection.nodes.length ? inspection.nodes.filter(node => node.status === 'SUCCEEDED').length / inspection.nodes.length : null,
    retriedNodes: [...nodeAttempts.values()].filter(count => count > 1).length,
    retryFrequency: inspection.nodes.length ? [...nodeAttempts.values()].filter(count => count > 1).length / inspection.nodes.length : null,
    failureCategories,
    executionDurationMs,
    criticalPathDurationMs,
    schedulerDurationMs,
    schedulerOverhead: {
      milliseconds: schedulerDurationMs !== null && criticalPathDurationMs !== null
        ? Math.max(0, schedulerDurationMs - criticalPathDurationMs) : null,
      estimated: true,
    },
    contextTransferBytes,
    additionalPlannerCalls: inspection.events.filter(event => event.type === 'graph.planner.completed').length,
    repeatedWorkAttempts: Math.max(0, inspection.attempts.length - inspection.nodes.filter(node => node.status === 'SUCCEEDED').length),
    artifactReuse: inspection.events.filter(event => event.type === 'artifact.reused').length,
    usage: usage(inspection),
    cost: costs(inspection),
    delegationEffectiveness: {
      agentNodes: agentNodes.length,
      succeededAgentNodes,
      completionRate: agentNodes.length ? succeededAgentNodes / agentNodes.length : null,
      qualityMeasured: false,
    },
  }
}
