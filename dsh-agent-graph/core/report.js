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

function usage(inspection) {
  const totals = Object.fromEntries(USAGE_KEYS.map(key => [key, null]))
  let covered = 0
  for (const node of inspection.nodes) {
    const value = node.result?.usage
    if (!value || typeof value !== 'object') continue
    let known = false
    for (const key of USAGE_KEYS) {
      if (!Number.isSafeInteger(value[key]) || value[key] < 0) continue
      totals[key] = (totals[key] ?? 0) + value[key]
      known = true
    }
    if (known) covered++
  }
  return { totals, coveredNodes: covered, totalNodes: inspection.nodes.length }
}

function costs(inspection) {
  const byCurrency = {}
  let unknown = 0
  for (const node of inspection.nodes) {
    const cost = node.result?.cost
    if (!cost || typeof cost.amount !== 'number' || !Number.isFinite(cost.amount) || typeof cost.currency !== 'string') {
      unknown++
      continue
    }
    byCurrency[cost.currency] ??= { amount: 0, estimatedAmount: 0, reportedAmount: 0 }
    byCurrency[cost.currency].amount += cost.amount
    if (cost.estimated === true) byCurrency[cost.currency].estimatedAmount += cost.amount
    else byCurrency[cost.currency].reportedAmount += cost.amount
  }
  return { byCurrency, unknownNodes: unknown }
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
