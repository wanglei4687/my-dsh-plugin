import { createHash, randomUUID } from 'node:crypto'
import { createExecutionPlan, validateExecutionPlan } from './planning.js'
import { repairScope, summarizeVerification, verifyAcceptance } from './verification.js'
import { graphError } from './validation.js'
import { createGraphReport } from './report.js'

export const TASK_STATES = Object.freeze([
  'CREATED', 'PLANNING', 'READY', 'RUNNING', 'WAITING', 'PAUSED', 'VERIFYING',
  'REPAIRING', 'COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN',
])

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN'])
const GRAPH_STATUS = {
  PENDING: 'READY', RUNNING: 'RUNNING', WAITING_APPROVAL: 'WAITING', PAUSED: 'PAUSED',
  SUCCEEDED: 'COMPLETED', FAILED: 'FAILED', CANCELLED: 'CANCELLED', UNKNOWN: 'UNKNOWN',
}
const RESULT_CONTENT_LIMIT = 1_000_000

function text(value, field, max = 16_384) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || !value.isWellFormed()) {
    throw graphError('invalid-task', field)
  }
  return value
}

function json(value, field, fallback) {
  const selected = value === undefined ? fallback : value
  try {
    if (JSON.stringify(selected) === undefined) throw Error()
    return structuredClone(selected)
  } catch {
    throw graphError('invalid-task', field)
  }
}

function ownerKey(value) {
  return text(value, 'ownerKey', 256)
}

function boundedBudget(budget = {}, policy = {}) {
  if (budget === null || typeof budget !== 'object' || Array.isArray(budget)) throw graphError('invalid-budget')
  const allowed = new Set(['maxRepairs', 'maxTokens', 'maxCost', 'warningThreshold', 'maxOptionalNodes'])
  if (Object.keys(budget).some(key => !allowed.has(key))) throw graphError('invalid-budget')
  const maxReplans = policy.maxReplans ?? 0
  const maxRepairs = budget.maxRepairs ?? Math.min(2, maxReplans)
  if (!Number.isSafeInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > maxReplans || maxRepairs > 4) {
    throw graphError('invalid-budget', 'maxRepairs')
  }
  for (const key of ['maxTokens', 'maxOptionalNodes']) {
    const value = budget[key]
    if (value !== undefined && value !== null && (!Number.isSafeInteger(value) || value <= 0)) {
      throw graphError('invalid-budget', key)
    }
  }
  const maxCost = budget.maxCost
  if (maxCost !== undefined && maxCost !== null && (typeof maxCost !== 'object' || Array.isArray(maxCost) ||
      typeof maxCost.amount !== 'number' || !Number.isFinite(maxCost.amount) || maxCost.amount <= 0 ||
      typeof maxCost.currency !== 'string' || !/^[A-Z]{3,8}$/.test(maxCost.currency))) {
    throw graphError('invalid-budget', 'maxCost')
  }
  const warningThreshold = budget.warningThreshold ?? 0.8
  if (typeof warningThreshold !== 'number' || warningThreshold <= 0 || warningThreshold > 1) {
    throw graphError('invalid-budget', 'warningThreshold')
  }
  return Object.freeze({
    maxRepairs,
    maxTokens: budget.maxTokens ?? null,
    maxCost: maxCost ? { amount: maxCost.amount, currency: maxCost.currency } : null,
    maxOptionalNodes: budget.maxOptionalNodes ?? null,
    warningThreshold,
    timeMs: policy.timeoutMs ?? 600_000,
    maxConcurrency: policy.maxConcurrency ?? 2,
    maxAttempts: policy.maxAttempts ?? 64,
    maxReplans,
  })
}

function normalizeCriteria(criteria) {
  if (!Array.isArray(criteria) || criteria.length > 64) throw graphError('invalid-task', 'acceptanceCriteria')
  return criteria.map(criterion => {
    if (!criterion || typeof criterion !== 'object' || Array.isArray(criterion)) throw graphError('invalid-task', 'acceptanceCriteria')
    text(criterion.id, 'criterion.id', 128)
    text(criterion.description, 'criterion.description', 2048)
    return json(criterion, 'acceptanceCriteria')
  })
}

function resultValue(result) {
  if (!result) return null
  if (result.structured !== null && result.structured !== undefined) return result.structured
  if (typeof result.text === 'string' && (result.text.length > 0 || !Array.isArray(result.blocks) || result.blocks.length === 0)) return result.text
  if (Array.isArray(result.blocks) && result.blocks.length) return result.blocks
  if (result.resultRef) return { artifactId: result.resultRef }
  return null
}

function resultAvailable(result) {
  return Boolean(result && (result.availability === 'empty' || result.availability === 'available' ||
    result.structured !== null && result.structured !== undefined || typeof result.text === 'string' ||
    Array.isArray(result.blocks) && result.blocks.length || result.resultRef))
}

function nodeOutputs(inspection) {
  return Object.fromEntries(inspection.nodes.map(node => [node.nodeId, resultValue(node.result)]))
}

function resultDetails(inspection, verificationStatus) {
  return Object.fromEntries(inspection.nodes.map(node => [node.nodeId, {
    nodeId: node.nodeId,
    taskId: inspection.graphRunId,
    availability: resultAvailable(node.result) ? node.result?.availability ?? 'available' : 'unavailable',
    type: node.result?.resultType ?? 'none',
    content: resultValue(node.result),
    text: node.result?.text ?? null,
    structured: node.result?.structured ?? null,
    blocks: node.result?.blocks ?? null,
    resultRef: node.result?.resultRef ?? null,
    contentSize: node.result?.contentSize ?? null,
    truncated: node.result?.truncated === true,
    partial: node.result?.partial === true,
    sensitivity: node.result?.sensitivity ?? 'owner',
    source: node.result?.source ?? { taskId: inspection.graphRunId, nodeId: node.nodeId },
    verificationStatus,
    recovery: node.result?.recovery ?? null,
  }]))
}

function publicProgress(inspection) {
  const counts = {}
  for (const node of inspection.nodes) counts[node.status] = (counts[node.status] ?? 0) + 1
  const finished = inspection.nodes.filter(node => ['SUCCEEDED', 'SKIPPED', 'FAILED', 'CANCELLED'].includes(node.status)).length
  return { total: inspection.nodes.length, finished, ratio: inspection.nodes.length ? finished / inspection.nodes.length : 0, counts }
}

function verificationSummary(results) {
  return { ...summarizeVerification(results), results }
}

function resourceSummary(inspection, budget) {
  const report = createGraphReport(inspection)
  const usage = report.usage.totals
  const tokens = Number.isSafeInteger(usage.total) ? usage.total :
    Number.isSafeInteger(usage.input) && Number.isSafeInteger(usage.output) ? usage.input + usage.output : null
  const costs = report.cost.byCurrency
  const selectedCost = budget.maxCost ? costs[budget.maxCost.currency]?.amount ?? null : null
  const warnings = []
  const exceeded = []
  const exhausted = []
  if (budget.maxTokens !== null && tokens !== null) {
    if (tokens > budget.maxTokens) exceeded.push('token-budget-exceeded')
    if (tokens >= budget.maxTokens) exhausted.push('token-budget-exceeded')
    else if (tokens >= budget.maxTokens * budget.warningThreshold) warnings.push('token-budget-warning')
  }
  if (budget.maxCost && selectedCost !== null) {
    if (selectedCost > budget.maxCost.amount) exceeded.push('cost-budget-exceeded')
    if (selectedCost >= budget.maxCost.amount) exhausted.push('cost-budget-exceeded')
    else if (selectedCost >= budget.maxCost.amount * budget.warningThreshold) warnings.push('cost-budget-warning')
  }
  const tokenCoverage = budget.maxTokens === null ? null : {
    coveredNodes: report.usage.coveredNodes,
    totalNodes: report.usage.totalNodes,
    coveredAttempts: report.usage.tokenCoveredAttempts,
    totalAttempts: report.usage.totalAttempts,
    complete: report.usage.totalAttempts > 0 && report.usage.tokenCoveredAttempts === report.usage.totalAttempts && tokens !== null,
  }
  const costCoverage = budget.maxCost ? {
    currency: budget.maxCost.currency,
    known: Object.hasOwn(costs, budget.maxCost.currency),
    unknownNodes: report.cost.unknownNodes,
    unknownAttempts: report.cost.unknownAttempts,
    totalAttempts: report.cost.totalAttempts,
    complete: report.cost.totalAttempts > 0 && report.cost.unknownAttempts === 0 && Object.hasOwn(costs, budget.maxCost.currency),
  } : null
  return {
    tokens,
    usage: report.usage,
    costs,
    cost: budget.maxCost ? { amount: selectedCost, currency: budget.maxCost.currency } : null,
    durationMs: report.schedulerDurationMs,
    warnings,
    exceeded,
    exhausted,
    remaining: {
      tokens: budget.maxTokens === null || tokens === null ? null : Math.max(0, budget.maxTokens - tokens),
      cost: budget.maxCost && selectedCost !== null ? {
        amount: Math.max(0, Math.round((budget.maxCost.amount - selectedCost) * 1_000_000) / 1_000_000),
        currency: budget.maxCost.currency,
      } : null,
      attempts: Math.max(0, budget.maxAttempts - inspection.attempts.length),
      repairs: Math.max(0, budget.maxRepairs - (inspection.taskRepairCount ?? 0)),
      replans: Math.max(0, budget.maxReplans - inspection.replanCount),
    },
    status: exceeded.length ? 'exceeded' : exhausted.length ? 'exhausted' : warnings.length ? 'warning' :
      (tokenCoverage?.complete === false || costCoverage?.complete === false) ? 'unknown' :
        budget.maxTokens !== null || budget.maxCost ? 'within' : 'not_configured',
    coverage: { tokens: tokenCoverage, cost: costCoverage },
    enforcement: {
      preDispatch: true,
      allAttempts: true,
      providerSpendingCapGuaranteed: false,
      unknownUsagePreserved: true,
    },
  }
}

function utf8Page(buffer, requestedOffset, limit) {
  let start = Math.min(requestedOffset, buffer.length)
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++
  let end = Math.min(start + limit, buffer.length)
  if (end < buffer.length) {
    while (end > start && (buffer[end] & 0xc0) === 0x80) end--
    if (end === start) {
      end = Math.min(start + 1, buffer.length)
      while (end < buffer.length && (buffer[end] & 0xc0) === 0x80) end++
    }
  }
  return { start, end, page: buffer.subarray(start, end) }
}

function criterionFailure(criterionId, category) {
  return { criterionId, nodeId: null, required: true, status: 'FAIL', failure: { category, retryable: false } }
}

export function createTaskKernel({
  runtime,
  store,
  authorize,
  createId = () => randomUUID(),
  clock = () => Date.now(),
  planner = createExecutionPlan,
  validatePlan = validateExecutionPlan,
  verify = verifyAcceptance,
  verificationContext = {},
  findRepairScope = repairScope,
} = {}) {
  if (!runtime || !store || typeof authorize !== 'function') throw graphError('task-composition-required')
  const controls = new Map()

  function proposalPlan(proposal) {
    const operations = new Set((proposal?.definition?.nodes ?? [])
      .filter(node => node?.type === 'tool' && typeof node.action === 'string')
      .map(node => node.action))
    return validatePlan(proposal, { operations })
  }

  function owned(taskId, owner, phase) {
    const record = store.getTask(taskId)
    if (!record || record.ownerKey !== ownerKey(owner)) throw graphError('task-not-found', taskId)
    if (authorize({ phase, task: record }) !== true) throw graphError('unauthorized-task', taskId)
    return record
  }

  function mutate(record, patch) {
    return store.updateTask(record.taskId, {
      ...patch,
      lifecycle: { ...record.lifecycle, ...patch.lifecycle },
      revision: record.revision + 1,
      expectedRevision: record.revision,
      updatedAt: clock(),
    })
  }

  function configure(record) {
    runtime.configureTask?.(record.taskId, {
      budget: record.budget,
      context: {
        taskId: record.taskId,
        ownerKey: record.ownerKey,
        parentTaskId: record.parentTaskId,
        rootTaskId: record.rootTaskId,
        projectKey: record.projectKey,
        sessionId: runtime.inspect(record.taskId)?.sessionId ?? null,
        objective: record.objective.text,
        constraints: record.constraints,
        acceptanceCriteria: record.acceptanceCriteria,
        inputs: record.inputs,
        authorization: record.authorization,
        budget: record.budget,
        parent: record.parentTaskId ? store.getTask(record.parentTaskId) : null,
      },
    })
  }

  function assertBudget(record) {
    const resources = resourceSummary(runtime.inspect(record.taskId), record.budget)
    const code = resources.exceeded[0] ?? resources.exhausted[0]
    if (code) throw graphError(code, record.taskId)
    return resources
  }

  function requiredOutputResults(record, inspection) {
    if (inspection.status !== 'SUCCEEDED') return []
    const definition = record.plan.definition ?? record.plan
    const missing = inspection.nodes.filter(node => {
      const definitionNode = definition.nodes.find(candidate => candidate.id === node.nodeId)
      if (definitionNode?.type !== 'agent' || node.status !== 'SUCCEEDED') return false
      const hasPayload = node.result?.structured !== null && node.result?.structured !== undefined ||
        typeof node.result?.text === 'string' && node.result.text.trim().length > 0 ||
        Array.isArray(node.result?.blocks) && node.result.blocks.length > 0 || Boolean(node.result?.resultRef)
      const emptyAllowed = node.result?.availability === 'empty' && record.acceptanceCriteria.some(criterion =>
        criterion.type === 'required_output' && criterion.nodeId === node.nodeId && criterion.allowEmpty === true)
      return !hasPayload && !emptyAllowed
    })
    return missing.map(node => ({ ...criterionFailure(`required-output:${node.nodeId}`, 'required-output-missing'), nodeId: node.nodeId }))
  }

  function availableActions(record, inspection) {
    const active = controls.has(record.taskId)
    const verification = record.verification?.overall
    const resources = resourceSummary(inspection, record.budget)
    const exhausted = resources.exceeded.length + resources.exhausted.length > 0
    const approvalNodes = inspection.nodes.filter(node => node.status === 'BLOCKED' && node.approval?.required === true &&
      node.approval?.approved !== true && node.approval?.reason !== 'reconcile-unknown-outcome' &&
      !String(node.approval?.reason ?? '').startsWith('upstream-result-unavailable:'))
    return {
      start: !active && record.phase === 'READY' && inspection.status === 'PENDING' && !exhausted,
      pause: ['READY', 'RUNNING', 'WAITING', 'VERIFYING', 'REPAIRING', 'PAUSED'].includes(record.phase) &&
        ['PENDING', 'RUNNING', 'WAITING_APPROVAL'].includes(inspection.status),
      resume: !active && record.phase === 'PAUSED' && inspection.status === 'PAUSED' && !exhausted,
      cancel: !['COMPLETED', 'FAILED', 'CANCELLED'].includes(record.phase) && inspection.status !== 'UNKNOWN',
      retry: !active && record.phase === 'FAILED' && inspection.status === 'FAILED' && !exhausted,
      repair: !active && ['FAILED', 'BLOCKED'].includes(record.phase) && inspection.status === 'SUCCEEDED' &&
        ['FAIL', 'UNKNOWN', 'PARTIAL'].includes(verification) && record.repairCount < record.budget.maxRepairs && !exhausted,
      reverify: !active && inspection.status === 'SUCCEEDED' && !['VERIFYING', 'REPAIRING'].includes(record.phase),
      approve: !active && inspection.status === 'WAITING_APPROVAL' && approvalNodes.length === 1,
      reconcile: ['UNKNOWN', 'WAITING_APPROVAL'].includes(inspection.status),
      restart: ['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN'].includes(record.phase) && !active,
    }
  }

  function project(record, inspection = runtime.inspect(record.taskId)) {
    const resources = resourceSummary({ ...inspection, taskRepairCount: record.repairCount }, record.budget)
    const missingOutputs = requiredOutputResults(record, inspection)
    const staleInterruption = ['VERIFYING', 'REPAIRING'].includes(record.phase) && !controls.has(record.taskId) &&
      ['SUCCEEDED', 'FAILED'].includes(inspection.status)
    let status = GRAPH_STATUS[inspection.status] ?? 'UNKNOWN'
    if (inspection.status === 'SUCCEEDED') {
      if (record.phase === 'BLOCKED' || staleInterruption || record.verification?.overall === 'UNKNOWN') status = 'BLOCKED'
      else if (record.phase === 'FAILED' || record.verification?.overall === 'FAIL' || missingOutputs.length || resources.exceeded.length || resources.exhausted.length) status = 'FAILED'
      else if (['VERIFYING', 'REPAIRING'].includes(record.phase)) status = record.phase
      else if (record.phase !== 'COMPLETED') status = 'VERIFYING'
    } else if (inspection.status === 'RUNNING' && record.phase === 'PAUSED') status = 'PAUSED'
    else if (['VERIFYING', 'REPAIRING'].includes(record.phase) && ['RUNNING', 'FAILED'].includes(inspection.status) && !staleInterruption) status = record.phase
    if (staleInterruption) status = 'BLOCKED'
    const details = resultDetails(inspection, record.verification?.overall ?? 'PENDING')
    const artifacts = inspection.nodes.filter(node => node.result?.resultRef).map(node => ({
      nodeId: node.nodeId,
      artifactId: node.result.resultRef,
      producerTaskId: store.getArtifact(node.result.resultRef)?.graphRunId ?? null,
    }))
    const definition = record.plan.definition ?? record.plan
    const current = inspection.nodes.find(node => ['RUNNING', 'UNKNOWN', 'BLOCKED'].includes(node.status)) ??
      inspection.nodes.find(node => !['SUCCEEDED', 'SKIPPED'].includes(node.status))
    const outputs = nodeOutputs(inspection)
    const sinkIds = definition.nodes.filter(node => !definition.nodes.some(candidate => candidate.dependsOn?.includes(node.id))).map(node => node.id)
    const sinkValues = sinkIds.map(id => details[id]).filter(detail => detail && detail.availability !== 'unavailable')
    return {
      schemaVersion: 2,
      taskId: record.taskId,
      parentTaskId: record.parentTaskId,
      rootTaskId: record.rootTaskId,
      ownerKey: record.ownerKey,
      projectKey: record.projectKey,
      objective: record.objective,
      constraints: record.constraints,
      acceptanceCriteria: record.acceptanceCriteria,
      inputs: record.inputs,
      plan: record.plan,
      status,
      executionStatus: inspection.status,
      verificationStatus: record.verification?.overall ?? 'NOT_APPLICABLE',
      repairStatus: staleInterruption && record.phase === 'REPAIRING' ? 'INTERRUPTED' : record.lifecycle?.repairStatus ?? (record.repairCount ? 'APPLIED' : 'NOT_STARTED'),
      externalOutcomeStatus: inspection.nodes.some(node => node.status === 'UNKNOWN') ? 'UNKNOWN' : 'SETTLED',
      resultAvailability: Object.values(details).some(detail => detail.availability !== 'unavailable') ? 'AVAILABLE' : 'UNAVAILABLE',
      resourceStatus: resources.status,
      progress: publicProgress(inspection),
      currentStep: current ? { nodeId: current.nodeId, status: current.status } : null,
      assignedAgents: definition.nodes.filter(node => node.type === 'agent').map(node => ({ nodeId: node.id, role: node.role ?? null, agentId: node.requirements?.agentId ?? null })),
      budget: record.budget,
      resources,
      authorization: record.authorization,
      repairCount: record.repairCount,
      revision: record.revision,
      attempts: inspection.attempts,
      nodes: inspection.nodes,
      outputs,
      resultDetails: details,
      finalOutput: sinkValues.length === 1 ? sinkValues[0] : sinkValues.length ? sinkValues : null,
      artifacts,
      availableActions: availableActions(record, inspection),
      evidence: { verification: record.verification, events: inspection.events },
      failure: record.lifecycle?.failure ?? inspection.nodes.find(node => node.failure)?.failure ?? null,
      sessionId: inspection.sessionId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      definition: inspection.definition,
    }
  }

  function beginControl(record, kind) {
    if (controls.has(record.taskId)) throw graphError('task-control-conflict', controls.get(record.taskId).kind)
    const control = { kind, id: createId(), revision: record.revision }
    controls.set(record.taskId, control)
    return control
  }

  function endControl(record, control) {
    if (controls.get(record.taskId)?.id === control.id) controls.delete(record.taskId)
  }

  function preserveControlFailure(record, error, phase = 'FAILED') {
    const latest = store.getTask(record.taskId)
    if (['PAUSED', 'CANCELLED', 'COMPLETED'].includes(latest.phase)) return
    mutate(latest, {
      phase,
      lifecycle: {
        controlState: 'IDLE',
        repairStatus: latest.phase === 'REPAIRING' ? 'FAILED' : latest.lifecycle?.repairStatus,
        failure: { category: error?.code ?? 'execution-failed', retryable: error?.retryable === true },
      },
    })
  }

  async function check(record, inspection, context = {}) {
    configure(record)
    const outputFailures = requiredOutputResults(record, inspection)
    if (!record.acceptanceCriteria.length && !outputFailures.length) {
      const verification = verificationSummary([])
      const resources = resourceSummary(inspection, record.budget)
      const phase = resources.exceeded.length || resources.exhausted.length || inspection.status !== 'SUCCEEDED' ? 'FAILED' : 'COMPLETED'
      const updated = mutate(record, {
        verification,
        phase,
        lifecycle: {
          failure: phase === 'FAILED' ? { category: resources.exceeded[0] ?? resources.exhausted[0] ?? 'execution-failed', retryable: false } : null,
        },
      })
      return project(updated, inspection)
    }
    const verifying = mutate(record, { phase: 'VERIFYING', lifecycle: { failure: null } })
    let results
    try {
      results = await verify(record.acceptanceCriteria, {
        ...verificationContext,
        ...context,
        outputs: nodeOutputs(inspection),
        resultDetails: resultDetails(inspection, 'PENDING'),
        task: project(verifying, inspection),
      })
      if (!Array.isArray(results)) throw Error('verification result must be an array')
    } catch (error) {
      results = record.acceptanceCriteria.map(criterion => ({
        criterionId: criterion.id,
        nodeId: criterion.nodeId ?? null,
        required: criterion.required !== false,
        status: 'UNKNOWN',
        failure: { category: error?.code ?? 'verification-unavailable', retryable: false },
      }))
    }
    results.push(...outputFailures)
    const verification = verificationSummary(results)
    const requiredIncomplete = results.some(result => result.required !== false && ['UNKNOWN', 'PARTIAL', 'SKIPPED'].includes(result.status))
    let phase
    if (inspection.status === 'UNKNOWN') phase = 'UNKNOWN'
    else if (inspection.status === 'CANCELLED') phase = 'CANCELLED'
    else if (verification.overall === 'UNKNOWN' || requiredIncomplete) phase = 'BLOCKED'
    else if (verification.overall === 'FAIL' || inspection.status !== 'SUCCEEDED') phase = 'FAILED'
    else phase = 'COMPLETED'
    const resources = resourceSummary(inspection, record.budget)
    if (resources.exceeded.length || resources.exhausted.length) phase = 'FAILED'
    const latest = store.getTask(record.taskId)
    if (['PAUSED', 'CANCELLED'].includes(latest.phase) && !['CANCELLED'].includes(phase)) return project(latest, inspection)
    const failure = phase === 'COMPLETED' ? null : results.find(result => ['FAIL', 'UNKNOWN'].includes(result.status))?.failure ??
      ((resources.exceeded.length || resources.exhausted.length) ? { category: resources.exceeded[0] ?? resources.exhausted[0], retryable: false } : null)
    const updated = mutate(latest, { verification, phase, lifecycle: { failure } })
    return project(updated, inspection)
  }

  async function settle(taskId, inspection, options = {}) {
    let record = store.getTask(taskId)
    if (['PAUSED', 'WAITING_APPROVAL', 'UNKNOWN', 'CANCELLED'].includes(inspection.status)) {
      const phase = GRAPH_STATUS[inspection.status]
      const updated = record.phase === phase ? record : mutate(record, { phase, lifecycle: { failure: inspection.nodes.find(node => node.failure)?.failure ?? null } })
      return project(updated, inspection)
    }
    let completed = await check(record, inspection, options.verification)
    while (options.autoRepair !== false && ['FAILED', 'BLOCKED'].includes(completed.status)) {
      record = store.getTask(taskId)
      if (resourceSummary(runtime.inspect(taskId), record.budget).exhausted.length) break
      const overall = record.verification?.overall
      if (!['FAIL', 'UNKNOWN', 'PARTIAL'].includes(overall) || record.repairCount >= record.budget.maxRepairs) break
      const definition = record.plan.definition ?? record.plan
      const scope = findRepairScope(record.verification.results, definition)
      const invalidated = Array.isArray(scope) ? scope : [...scope]
      if (!invalidated.length) break
      const eligibility = runtime.replayEligibility?.(taskId, invalidated) ?? { eligible: true, blocked: [] }
      if (!eligibility.eligible) {
        const blocked = mutate(record, {
          phase: 'BLOCKED',
          lifecycle: {
            repairStatus: 'BLOCKED',
            failure: { category: 'unsafe-repair-replay', retryable: false, operations: eligibility.blocked },
          },
        })
        return project(blocked, runtime.inspect(taskId))
      }
      const repairing = mutate(record, {
        phase: 'REPAIRING',
        repairCount: record.repairCount + 1,
        lifecycle: { repairStatus: 'RUNNING', failure: null },
      })
      inspection = await runtime.replan(taskId, definition, {
        input: options.input ?? record.inputs,
        signal: options.signal,
        invalidate: invalidated,
      })
      record = store.getTask(taskId)
      if (['PAUSED', 'WAITING_APPROVAL', 'UNKNOWN', 'CANCELLED'].includes(inspection.status)) {
        const phase = GRAPH_STATUS[inspection.status]
        const updated = mutate(record, { phase, lifecycle: { repairStatus: 'INTERRUPTED' } })
        return project(updated, inspection)
      }
      completed = await check(record, inspection, options.verification)
      record = store.getTask(taskId)
      mutate(record, { lifecycle: { repairStatus: completed.status === 'COMPLETED' ? 'SUCCEEDED' : 'FAILED' } })
    }
    return project(store.getTask(taskId), runtime.inspect(taskId))
  }

  async function executeControl(record, kind, inspection, options = {}) {
    const control = beginControl(record, kind)
    try {
      configure(record)
      const running = mutate(record, { phase: 'RUNNING', lifecycle: { controlState: kind, failure: null } })
      const result = await runtime.resume(record.taskId, {
        definition: record.plan.definition ?? record.plan,
        input: options.input ?? record.inputs,
        signal: options.signal,
      })
      return await settle(record.taskId, result, { input: options.input ?? record.inputs, signal: options.signal, verification: options.verification })
    } catch (error) {
      const latest = store.getTask(record.taskId)
      if (!['PAUSED', 'CANCELLED', 'COMPLETED'].includes(latest.phase)) {
        mutate(latest, { phase: 'FAILED', lifecycle: { failure: { category: error?.code ?? 'execution-failed', retryable: error?.retryable !== false } } })
      }
      throw error
    } finally {
      endControl(record, control)
    }
  }

  function artifactState(item) {
    const producer = store.getTask(item.graphRunId)
    if (!producer) return { publicationState: 'REUSABLE', verificationStatus: 'NOT_APPLICABLE', reusable: true }
    const verification = producer.verification?.overall ?? 'NOT_APPLICABLE'
    if (producer.phase === 'COMPLETED' && ['PASS', 'NOT_APPLICABLE'].includes(verification)) {
      return { publicationState: 'REUSABLE', verificationStatus: verification, reusable: true }
    }
    if (['FAILED', 'CANCELLED'].includes(producer.phase) || verification === 'FAIL') {
      return { publicationState: 'REJECTED', verificationStatus: verification, reusable: false }
    }
    return { publicationState: 'PENDING_VERIFICATION', verificationStatus: verification, reusable: false }
  }

  function artifactView(item, consumerTaskId) {
    return {
      artifactId: item.artifactId,
      identityKey: item.identityKey,
      taskId: consumerTaskId,
      producerTaskId: item.graphRunId,
      nodeId: item.nodeId,
      createdAt: item.createdAt,
      contentDigest: createHash('sha256').update(JSON.stringify(item.value)).digest('hex'),
      ...artifactState(item),
    }
  }

  function referencedArtifact(taskId, artifactId, owner) {
    const consumer = owned(taskId, owner, 'artifact-read')
    const inspection = runtime.inspect(taskId)
    if (!inspection.nodes.some(node => node.result?.resultRef === artifactId)) throw graphError('artifact-not-found', artifactId)
    const item = store.getArtifact(artifactId)
    if (!item) throw graphError('artifact-not-found', artifactId)
    const producer = store.getTask(item.graphRunId)
    if (producer && (producer.ownerKey !== consumer.ownerKey || producer.projectKey !== consumer.projectKey)) throw graphError('artifact-not-found', artifactId)
    if (producer && authorize({ phase: 'artifact-disclose', task: consumer, producerTask: producer, artifactId }) !== true) {
      throw graphError('unauthorized-task', taskId)
    }
    return { item, view: artifactView(item, taskId) }
  }

  return Object.freeze({
    async create({
      ownerKey: owner,
      projectKey = null,
      parentTaskId = null,
      objective,
      constraints = [],
      acceptanceCriteria = [],
      inputs = {},
      authorization = {},
      budget = {},
      steps,
      plan,
      planner: planCallback,
      policy = {},
      sessionId = null,
      signal,
    } = {}) {
      ownerKey(owner)
      const objectiveText = typeof objective === 'object' && objective !== null && !Array.isArray(objective) ? objective.text : objective
      text(objectiveText, 'objective')
      const criteria = normalizeCriteria(acceptanceCriteria)
      const safeConstraints = json(constraints, 'constraints')
      const safeInputs = json(inputs, 'inputs')
      const safeAuthorization = json(authorization, 'authorization')
      if (!Array.isArray(safeConstraints) || safeConstraints.length > 64 || safeAuthorization === null ||
          typeof safeAuthorization !== 'object' || Array.isArray(safeAuthorization)) throw graphError('invalid-task')
      let parent = null
      if (parentTaskId !== null) parent = owned(parentTaskId, owner, 'create-child')
      let executionPlan
      if (planCallback !== undefined) {
        if (typeof planCallback !== 'function') throw graphError('invalid-planner')
        executionPlan = proposalPlan(await planCallback({
          objective: objectiveText,
          constraints: safeConstraints,
          acceptanceCriteria: criteria,
          inputs: safeInputs,
          ownerKey: owner,
          projectKey,
          sessionId,
          authorization: safeAuthorization,
          policy,
          signal,
        }))
      } else if (plan !== undefined) {
        executionPlan = proposalPlan(plan)
      } else {
        executionPlan = await planner({
          objective: objectiveText,
          constraints: safeConstraints.map(constraint => typeof constraint === 'string' ? constraint : constraint?.description ?? JSON.stringify(constraint)),
          acceptanceCriteria: criteria.map(criterion => criterion.description),
          steps,
          id: 'managed-task',
          policy,
        })
        executionPlan = proposalPlan(executionPlan)
      }
      const definition = executionPlan.definition ?? executionPlan
      const normalizedBudget = boundedBudget(budget, definition.policy)
      let taskId
      store.transaction(() => {
        const created = runtime.create(definition, { input: safeInputs, sessionId, mode: 'STATIC_GRAPH' })
        taskId = created.graphRunId
        const timestamp = clock()
        store.createTask({
          taskId,
          parentTaskId: parent?.taskId ?? null,
          rootTaskId: parent?.rootTaskId ?? taskId,
          ownerKey: owner,
          projectKey,
          objective: { text: objectiveText },
          constraints: safeConstraints,
          acceptanceCriteria: criteria,
          inputs: safeInputs,
          plan: executionPlan,
          budget: normalizedBudget,
          authorization: safeAuthorization,
          phase: 'READY',
          lifecycle: { repairStatus: 'NOT_STARTED', controlState: 'IDLE', failure: null },
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        if (authorize({ phase: 'create', task: store.getTask(taskId) }) !== true) throw graphError('unauthorized-task', taskId)
        configure(store.getTask(taskId))
      })
      return project(store.getTask(taskId))
    },

    async start(taskId, { ownerKey: owner, input, signal, verification } = {}) {
      const record = owned(taskId, owner, 'start')
      const inspection = runtime.inspect(taskId)
      if (record.phase !== 'READY' || inspection.status !== 'PENDING') throw graphError('invalid-task-transition', record.phase)
      assertBudget(record)
      return executeControl(record, 'start', inspection, { input, signal, verification })
    },

    async run(request, options = {}) {
      const created = await this.create(request)
      return this.start(created.taskId, { ownerKey: request.ownerKey, ...options })
    },

    inspect(taskId, { ownerKey: owner } = {}) {
      return project(owned(taskId, owner, 'inspect'))
    },

    list({ ownerKey: owner, parentTaskId, limit } = {}) {
      ownerKey(owner)
      if (authorize({ phase: 'list', ownerKey: owner }) !== true) throw graphError('unauthorized-task')
      return store.listTasks({ ownerKey: owner, parentTaskId, limit }).map(record => project(record))
    },

    async pause(taskId, { ownerKey: owner } = {}) {
      const record = owned(taskId, owner, 'pause')
      const current = runtime.inspect(taskId)
      if (!['PENDING', 'RUNNING', 'WAITING_APPROVAL'].includes(current.status)) throw graphError('invalid-task-transition', current.status)
      const previous = record.phase
      const pausing = mutate(record, { phase: 'PAUSED', lifecycle: { controlState: 'PAUSE_REQUESTED' } })
      try {
        const inspection = await runtime.pause(taskId)
        const latest = store.getTask(taskId)
        const updated = latest.phase === 'PAUSED' ? latest : mutate(latest, { phase: 'PAUSED' })
        return project(updated, inspection)
      } catch (error) {
        const latest = store.getTask(taskId)
        if (latest.phase === 'PAUSED') mutate(latest, { phase: previous, lifecycle: { controlState: 'IDLE' } })
        throw error
      }
    },

    async resume(taskId, { ownerKey: owner, input, signal, verification } = {}) {
      const record = owned(taskId, owner, 'resume')
      const current = runtime.inspect(taskId)
      if (record.phase !== 'PAUSED' || current.status !== 'PAUSED') throw graphError('invalid-task-transition', current.status)
      assertBudget(record)
      return executeControl(record, 'resume', current, { input, signal, verification })
    },

    async retry(taskId, { ownerKey: owner, input, signal, verification, repositoryState } = {}) {
      const record = owned(taskId, owner, 'retry')
      const current = runtime.inspect(taskId)
      if (record.phase !== 'FAILED' || current.status !== 'FAILED') throw graphError('invalid-task-transition', current.status)
      assertBudget(record)
      const failed = current.nodes.filter(node => node.status === 'FAILED').map(node => node.nodeId)
      const eligibility = runtime.replayEligibility?.(taskId, failed) ?? { eligible: true, blocked: [] }
      if (!eligibility.eligible) throw graphError('unsafe-retry-replay', JSON.stringify(eligibility.blocked))
      const control = beginControl(record, 'retry')
      try {
        configure(record)
        mutate(record, { phase: 'RUNNING', lifecycle: { controlState: 'RETRY', failure: null } })
        const inspection = await runtime.recover(taskId, {
          definition: record.plan.definition ?? record.plan,
          input: input ?? record.inputs,
          signal,
          repositoryState,
        })
        return await settle(taskId, inspection, { input: input ?? record.inputs, signal, verification })
      } catch (error) {
        preserveControlFailure(record, error)
        throw error
      } finally {
        endControl(record, control)
      }
    },

    async repair(taskId, { ownerKey: owner, input, signal, verification } = {}) {
      const record = owned(taskId, owner, 'repair')
      const current = runtime.inspect(taskId)
      if (!['FAILED', 'BLOCKED'].includes(record.phase) || current.status !== 'SUCCEEDED' || record.repairCount >= record.budget.maxRepairs) {
        throw graphError('invalid-task-transition', record.phase)
      }
      assertBudget(record)
      const control = beginControl(record, 'repair')
      try {
        return await settle(taskId, current, { input: input ?? record.inputs, signal, verification, autoRepair: true })
      } catch (error) {
        preserveControlFailure(record, error)
        throw error
      } finally {
        endControl(record, control)
      }
    },

    async reverify(taskId, { ownerKey: owner, verification } = {}) {
      const record = owned(taskId, owner, 'reverify')
      const current = runtime.inspect(taskId)
      if (current.status !== 'SUCCEEDED' || ['VERIFYING', 'REPAIRING'].includes(record.phase) && controls.has(taskId)) {
        throw graphError('invalid-task-transition', current.status)
      }
      const control = beginControl(record, 'reverify')
      try {
        return await check(record, current, verification)
      } finally {
        endControl(record, control)
      }
    },

    async restart(taskId, { ownerKey: owner, start = false, ...options } = {}) {
      const record = owned(taskId, owner, 'restart')
      if (!TERMINAL.has(record.phase)) throw graphError('invalid-task-transition', record.phase)
      const created = await this.create({
        ownerKey: owner,
        projectKey: record.projectKey,
        parentTaskId: record.parentTaskId,
        objective: record.objective,
        constraints: record.constraints,
        acceptanceCriteria: record.acceptanceCriteria,
        inputs: record.inputs,
        authorization: record.authorization,
        budget: record.budget,
        plan: structuredClone(record.plan),
        sessionId: runtime.inspect(taskId).sessionId,
      })
      if (!start) return created
      return this.start(created.taskId, { ownerKey: owner, ...options })
    },

    async cancel(taskId, { ownerKey: owner } = {}) {
      const record = owned(taskId, owner, 'cancel')
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'].includes(record.phase)) throw graphError('invalid-task-transition', record.phase)
      const inspection = await runtime.cancel(taskId)
      if (!['CANCELLED', 'UNKNOWN'].includes(inspection.status)) throw graphError('invalid-task-transition', inspection.status)
      const phase = inspection.status === 'UNKNOWN' ? 'UNKNOWN' : 'CANCELLED'
      const updated = mutate(store.getTask(taskId), { phase, lifecycle: { controlState: 'IDLE', failure: inspection.nodes.find(node => node.failure)?.failure ?? null } })
      return project(updated, inspection)
    },

    async approve(taskId, nodeId, { ownerKey: owner, approved = true, input, signal, verification } = {}) {
      const record = owned(taskId, owner, 'approve')
      const current = runtime.inspect(taskId)
      const target = current.nodes.find(node => node.nodeId === nodeId)
      if (current.status !== 'WAITING_APPROVAL' || typeof nodeId !== 'string' || !target ||
          target.status !== 'BLOCKED' || target.approval?.required !== true || target.approval?.approved === true ||
          target.approval?.reason === 'reconcile-unknown-outcome' || String(target.approval?.reason ?? '').startsWith('upstream-result-unavailable:')) {
        throw graphError('invalid-task-transition', current.status)
      }
      if (typeof approved !== 'boolean') throw graphError('invalid-task', 'approved')
      const control = beginControl(record, 'approve')
      try {
        configure(record)
        mutate(record, { phase: 'RUNNING', lifecycle: { controlState: 'APPROVE', failure: null } })
        const inspection = await runtime.approve(taskId, nodeId, {
          approved,
          input: input ?? record.inputs,
          signal,
        })
        return await settle(taskId, inspection, { input: input ?? record.inputs, signal, verification })
      } catch (error) {
        preserveControlFailure(record, error)
        throw error
      } finally {
        endControl(record, control)
      }
    },

    async reconcile(taskId, nodeId, { ownerKey: owner, verification, ...options } = {}) {
      const record = owned(taskId, owner, 'reconcile')
      const current = runtime.inspect(taskId)
      if (!['UNKNOWN', 'WAITING_APPROVAL'].includes(current.status)) throw graphError('invalid-task-transition', current.status)
      const unresolved = current.nodes.some(node => node.status === 'UNKNOWN') || current.attempts.some(attempt => attempt.status === 'UNKNOWN')
      if (nodeId === null && (current.status !== 'UNKNOWN' || unresolved)) throw graphError('reconciliation-required', taskId)
      if (nodeId !== null && typeof nodeId !== 'string') throw graphError('invalid-reconciliation', taskId)
      const control = beginControl(record, 'reconcile')
      try {
        if (nodeId === null) {
          configure(record)
          mutate(record, { phase: 'RUNNING', lifecycle: { controlState: 'RECONCILE', failure: null } })
          const inspection = await runtime.resume(taskId, {
            definition: record.plan.definition ?? record.plan,
            input: options.input ?? record.inputs,
            signal: options.signal,
          })
          return await settle(taskId, inspection, { input: options.input ?? record.inputs, signal: options.signal, verification })
        }
        const inspection = await runtime.reconcile(taskId, nodeId, {
          ...options,
          definition: record.plan.definition ?? record.plan,
          input: options.input ?? record.inputs,
        })
        return await settle(taskId, inspection, { input: options.input ?? record.inputs, signal: options.signal, verification })
      } finally {
        endControl(record, control)
      }
    },

    result(taskId, nodeId, { ownerKey: owner, offset = 0, limit = 65_536 } = {}) {
      owned(taskId, owner, 'result-read')
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_CONTENT_LIMIT) {
        throw graphError('invalid-task', 'result-page')
      }
      const inspection = runtime.inspect(taskId)
      const node = inspection.nodes.find(candidate => candidate.nodeId === nodeId)
      if (!node) throw graphError('node-not-found', nodeId)
      const detail = resultDetails(inspection, store.getTask(taskId).verification?.overall ?? 'PENDING')[nodeId]
      const serialized = typeof detail.content === 'string' ? detail.content : JSON.stringify(detail.content)
      const buffer = Buffer.from(serialized ?? '', 'utf8')
      const { start, end, page } = utf8Page(buffer, offset, limit)
      const {
        content: _content,
        text: _text,
        structured: _structured,
        blocks: _blocks,
        ...metadata
      } = detail
      return {
        ...metadata,
        content: typeof detail.content === 'string' ? page.toString('utf8') : undefined,
        serializedPage: typeof detail.content === 'string' ? undefined : page.toString('utf8'),
        offset: start,
        nextOffset: end < buffer.length ? end : null,
        totalSize: buffer.length,
      }
    },

    artifacts(taskId, { ownerKey: owner } = {}) {
      owned(taskId, owner, 'artifact-list')
      const ids = new Set([
        ...store.listArtifacts(taskId).map(item => item.artifactId),
        ...runtime.inspect(taskId).nodes.map(node => node.result?.resultRef).filter(Boolean),
      ])
      return [...ids].map(id => {
        const item = store.getArtifact(id)
        return item ? artifactView(item, taskId) : { artifactId: id, taskId, publicationState: 'EXPIRED', reusable: false, available: false }
      })
    },

    artifact(taskId, artifactId, { ownerKey: owner } = {}) {
      const { item, view } = referencedArtifact(taskId, artifactId, owner)
      return { ...item, ...view, available: true }
    },

    checkpoint(taskId, { ownerKey: owner } = {}) {
      const record = owned(taskId, owner, 'checkpoint')
      const inspection = project(record)
      const revision = record.revision + 1
      const checkpointId = createId()
      const state = {
        taskId,
        executionStatus: inspection.executionStatus,
        status: inspection.status,
        verificationStatus: inspection.verificationStatus,
        repairStatus: inspection.repairStatus,
        resultAvailability: inspection.resultAvailability,
        progress: inspection.progress,
        repairCount: record.repairCount,
        verification: record.verification,
        nodes: inspection.nodes.map(node => ({ nodeId: node.nodeId, status: node.status, resultRef: node.result?.resultRef ?? null })),
        revalidate: true,
      }
      store.transaction(() => {
        store.createCheckpoint({ checkpointId, taskId, revision, state, createdAt: clock() })
        store.updateTask(taskId, { revision, expectedRevision: record.revision, updatedAt: clock() })
      })
      return store.getCheckpoint(taskId, revision)
    },

    checkpoints(taskId, { ownerKey: owner, limit } = {}) {
      owned(taskId, owner, 'checkpoint-list')
      return store.listCheckpoints(taskId, limit)
    },

    close() { return runtime.close() },
  })
}
