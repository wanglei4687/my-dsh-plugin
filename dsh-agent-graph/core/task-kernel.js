import { createHash, randomUUID } from 'node:crypto'
import { createExecutionPlan, validateExecutionPlan } from './planning.js'
import { repairScope, summarizeVerification, verifyAcceptance, VERIFICATION_STATUSES } from './verification.js'
import { graphError } from './validation.js'
import { createGraphReport } from './report.js'
import { canonicalResultValue, classifyResultContent, pageResultContent } from './results.js'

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
const RESULT_PREVIEW_LIMIT = 65_536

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

function externalBudget(budget) {
  return {
    maxRepairs: budget.maxRepairs,
    maxTokens: budget.maxTokens,
    maxCost: budget.maxCost ? { ...budget.maxCost } : null,
    maxOptionalNodes: budget.maxOptionalNodes,
    warningThreshold: budget.warningThreshold,
  }
}

function withAcceptedDefinition(plan, definition) {
  return plan?.definition ? { ...plan, definition } : definition
}

function withInitialInputs(proposal, inputs) {
  if (!proposal || Object.keys(inputs).length === 0) return proposal
  const copy = structuredClone(proposal)
  const definition = copy.definition ?? copy
  for (const node of definition.nodes ?? []) {
    if (node.inputs === undefined || Object.keys(node.inputs).length === 0) node.inputs = { initial: { from: 'input' } }
  }
  return copy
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

function allowsEmptyOutput(record, nodeId) {
  return record.acceptanceCriteria.some(criterion => criterion.type === 'required_output' &&
    criterion.nodeId === nodeId && criterion.allowEmpty === true)
}

function nodeOutputs(record, inspection) {
  return Object.fromEntries(inspection.nodes.map(node => [node.nodeId, canonicalResultValue(node.result, {
    allowEmpty: allowsEmptyOutput(record, node.nodeId),
  })]))
}

function resultMetadata(result) {
  if (!result) return null
  return Object.fromEntries([
    'availability', 'resultType', 'resultRef', 'contentSize', 'persistedContentSize', 'truncated', 'partial',
    'resultOmitted', 'omittedContent', 'sensitivity', 'source', 'verificationStatus', 'recovery', 'sessionId',
    'traceId', 'spanId', 'runtime', 'model', 'usage', 'cost', 'outcome', 'physicalExecution', 'reusedFromAttemptId',
  ].filter(key => result[key] !== undefined).map(key => [key, result[key]]))
}

function redactedResult(result) {
  return {
    ...resultMetadata(result),
    availability: 'unavailable',
    resultType: 'redacted',
    resultRef: null,
    resultOmitted: true,
    recovery: null,
  }
}

function resultDetails(record, inspection, verificationStatus) {
  return Object.fromEntries(inspection.nodes.map(node => {
    const options = { allowEmpty: allowsEmptyOutput(record, node.nodeId) }
    const classification = classifyResultContent(node.result, options)
    const page = pageResultContent(node.result, { ...options, offset: 0, limit: RESULT_PREVIEW_LIMIT })
    const complete = page.nextOffset === null && classification.meaningful
    const content = complete ? canonicalResultValue(node.result, options) : null
    const preview = !complete && (page.content !== undefined || page.serializedPage !== undefined) ? {
      ...(page.content !== undefined ? { text: page.content } : {}),
      ...(page.serializedPage !== undefined ? { structured: page.serializedPage } : {}),
      offset: page.offset,
      nextOffset: page.nextOffset,
      totalSize: page.totalSize,
    } : null
    return [node.nodeId, {
      nodeId: node.nodeId,
      taskId: inspection.graphRunId,
      availability: classification.availability,
      classification: classification.classification,
      type: node.result?.resultType ?? 'none',
      content,
      text: complete ? node.result?.text ?? null : null,
      structured: complete ? node.result?.structured ?? null : null,
      blocks: complete ? node.result?.blocks ?? null : null,
      preview,
      loadedContentSize: page.totalSize === 0 ? 0 : Buffer.byteLength(page.content ?? page.serializedPage ?? '', 'utf8'),
      resultRef: node.result?.resultRef ?? null,
      contentSize: node.result?.contentSize ?? null,
      persistedContentSize: node.result?.persistedContentSize ?? null,
      originalContentSize: classification.originalContentSize ?? node.result?.contentSize ?? null,
      omittedContent: node.result?.omittedContent ?? null,
      truncated: node.result?.truncated === true,
      partial: node.result?.partial === true,
      sensitivity: node.result?.sensitivity ?? 'owner',
      source: node.result?.source ?? { taskId: inspection.graphRunId, nodeId: node.nodeId },
      verificationStatus,
      recovery: node.result?.recovery ?? null,
    }]
  }))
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

function requireVerificationCoverage(results, criteria) {
  const statuses = new Set(VERIFICATION_STATUSES)
  const seen = new Set()
  if (!Array.isArray(results) || results.length !== criteria.length) throw graphError('verification-invalid-result')
  for (const result of results) {
    const criterion = criteria.find(candidate => candidate.id === result?.criterionId)
    const required = criterion ? Boolean(criterion.required ?? criterion.critical ?? true) : null
    if (!criterion || seen.has(criterion.id) || !result || typeof result !== 'object' || Array.isArray(result) ||
        (result.nodeId ?? null) !== (criterion.nodeId ?? null) || typeof result.required !== 'boolean' || result.required !== required ||
        !statuses.has(result.status)) throw graphError('verification-invalid-result')
    seen.add(criterion.id)
  }
}

function usageTokens(usage) {
  if (Number.isSafeInteger(usage?.total) && usage.total >= 0) return usage.total
  if (Number.isSafeInteger(usage?.input) && usage.input >= 0 && Number.isSafeInteger(usage?.output) && usage.output >= 0) {
    return usage.input + usage.output
  }
  return null
}

function resourceSummary(inspection, budget, planning = null) {
  const report = createGraphReport(inspection)
  const usage = report.usage.totals
  const noPhysicalExecution = report.usage.totalAttempts === 0 && report.cost.totalAttempts === 0 && planning?.modelAttempted !== true
  const executionTokens = noPhysicalExecution ? 0 : usageTokens(usage)
  const planningTokens = usageTokens(planning?.usage)
  const tokens = executionTokens === null ? planningTokens : planningTokens === null ? executionTokens : executionTokens + planningTokens
  const costs = { ...report.cost.byCurrency }
  if (planning?.cost && typeof planning.cost.amount === 'number' && Number.isFinite(planning.cost.amount) &&
      planning.cost.amount >= 0 && typeof planning.cost.currency === 'string') {
    const previous = costs[planning.cost.currency]?.amount ?? 0
    costs[planning.cost.currency] = { amount: previous + planning.cost.amount, currency: planning.cost.currency }
  }
  const planningCostKnown = Boolean(budget.maxCost && planning?.cost?.currency === budget.maxCost.currency &&
    typeof planning.cost.amount === 'number' && Number.isFinite(planning.cost.amount) && planning.cost.amount >= 0)
  const selectedCost = budget.maxCost ? noPhysicalExecution ? 0 : costs[budget.maxCost.currency]?.amount ?? null : null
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
    complete: noPhysicalExecution || report.usage.totalAttempts > 0 && report.usage.tokenCoveredAttempts === report.usage.totalAttempts && tokens !== null &&
      (planning?.modelAttempted !== true || planningTokens !== null),
    planning: { attempted: planning?.modelAttempted === true, known: planning?.modelAttempted === true ? planningTokens !== null : null, tokens: planningTokens },
  }
  const costCoverage = budget.maxCost ? {
    currency: budget.maxCost.currency,
    known: Object.hasOwn(costs, budget.maxCost.currency),
    unknownNodes: report.cost.unknownNodes,
    unknownAttempts: report.cost.unknownAttempts + (planning?.modelAttempted === true && !planningCostKnown ? 1 : 0),
    totalAttempts: report.cost.totalAttempts,
    complete: noPhysicalExecution || report.cost.totalAttempts > 0 && report.cost.unknownAttempts === 0 && Object.hasOwn(costs, budget.maxCost.currency) &&
      (planning?.modelAttempted !== true || planningCostKnown),
    planning: { attempted: planning?.modelAttempted === true, known: planning?.modelAttempted === true ? planningCostKnown : null },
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

  function plannerResult(proposal) {
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal) || !Object.hasOwn(proposal, 'plan')) {
      return { plan: proposal, planningEvidence: null }
    }
    if (Object.keys(proposal).some(key => !['plan', 'planningEvidence'].includes(key))) throw graphError('invalid-planner')
    const planningEvidence = json(proposal.planningEvidence, 'planningEvidence', null)
    if (Buffer.byteLength(JSON.stringify(planningEvidence), 'utf8') > 16_384) {
      throw graphError('invalid-planner', 'planningEvidence')
    }
    return { plan: proposal.plan, planningEvidence }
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

  function configure(taskId) {
    const record = store.getTask(taskId)
    const run = store.getRun(taskId)
    const definition = record?.plan?.definition ?? record?.plan
    const parent = record?.parentTaskId ? store.getTask(record.parentTaskId) : null
    const root = record?.rootTaskId ? store.getTask(record.rootTaskId) : null
    if (!record || !run || !root || record.rootTaskId !== root.taskId ||
        (record.parentTaskId !== null && !parent) || typeof runtime.configureTask !== 'function' ||
        typeof record.objective?.text !== 'string' || !record.objective.text ||
        !Array.isArray(record.constraints) || !Array.isArray(record.acceptanceCriteria) ||
        !record.inputs || typeof record.inputs !== 'object' || Array.isArray(record.inputs) ||
        !record.authorization || typeof record.authorization !== 'object' || Array.isArray(record.authorization) ||
        !record.budget || typeof record.budget !== 'object' || Array.isArray(record.budget) ||
        !definition?.policy || typeof definition.policy !== 'object' || Array.isArray(definition.policy)) {
      throw graphError('task-configuration-required', taskId)
    }
    runtime.configureTask(taskId, {
      budget: record.budget,
      context: {
        taskId: record.taskId,
        ownerKey: record.ownerKey,
        parentTaskId: record.parentTaskId,
        rootTaskId: record.rootTaskId,
        projectKey: record.projectKey,
        sessionId: run.sessionId ?? null,
        objective: record.objective.text,
        originalObjective: record.objective.text,
        constraints: record.constraints,
        parentConstraints: parent?.constraints ?? [],
        acceptanceCriteria: record.acceptanceCriteria,
        inputs: record.inputs,
        originalInputs: record.inputs,
        authorization: record.authorization,
        localOnly: record.authorization.localOnly === true,
        budget: record.budget,
        policy: definition.policy,
        task: record,
        root,
        parent,
      },
    })
    return record
  }

  function disclosedInspection(record, inspection) {
    const nodes = inspection.nodes.map(node => {
      if (!node.result) return node
      const allowed = typeof runtime.canDisclose === 'function'
        ? runtime.canDisclose(record.taskId, node.nodeId, node.result)
        : authorize({ phase: 'disclosure', task: record, node }) === true
      return allowed ? node : { ...node, result: redactedResult(node.result) }
    })
    return nodes === inspection.nodes ? inspection : { ...inspection, nodes }
  }

  function requiredOutputResults(record, inspection) {
    if (inspection.status !== 'SUCCEEDED') return []
    const definition = record.plan.definition ?? record.plan
    const missing = inspection.nodes.filter(node => {
      const definitionNode = definition.nodes.find(candidate => candidate.id === node.nodeId)
      if (definitionNode?.type !== 'agent' || node.status !== 'SUCCEEDED') return false
      return !classifyResultContent(node.result, { allowEmpty: allowsEmptyOutput(record, node.nodeId) }).meaningful
    })
    return missing.map(node => ({ ...criterionFailure(`required-output:${node.nodeId}`, 'required-output-missing'), nodeId: node.nodeId }))
  }

  function ordinaryApprovals(inspection) {
    return inspection.nodes.filter(node => node.status === 'BLOCKED' && node.approval?.required === true &&
      node.approval?.approved !== true && node.approval?.reason !== 'reconcile-unknown-outcome' &&
      !String(node.approval?.reason ?? '').startsWith('upstream-result-unavailable:'))
  }

  function replayEligibility(taskId, nodeIds) {
    return runtime.replayEligibility?.(taskId, nodeIds) ?? { eligible: true, blocked: [] }
  }

  function actionState(record, inspection, { ignoreActive = false } = {}) {
    const active = controls.has(record.taskId)
    const idle = ignoreActive || !active
    const resources = resourceSummary({ ...inspection, taskRepairCount: record.repairCount }, record.budget, record.lifecycle?.planningEvidence)
    const resourceBlocked = resources.exceeded.length > 0 || resources.exhausted.length > 0
    const dispatch = !resourceBlocked && resources.remaining.attempts > 0
    const approvals = ordinaryApprovals(inspection)
    const verification = record.verification?.overall
    const interrupted = ['VERIFYING', 'REPAIRING'].includes(record.phase) && !active && ['SUCCEEDED', 'FAILED'].includes(inspection.status)
    const effectivePhase = interrupted ? inspection.status === 'FAILED' ? 'FAILED' : 'BLOCKED' : record.phase
    const definition = record.plan.definition ?? record.plan
    const failed = inspection.nodes.filter(node => node.status === 'FAILED').map(node => node.nodeId)
    const retryAttemptsEligible = failed.length > 0 && failed.every(nodeId => {
      const node = definition.nodes.find(candidate => candidate.id === nodeId)
      const record = inspection.nodes.find(candidate => candidate.nodeId === nodeId)
      const latest = inspection.attempts.filter(attempt => attempt.nodeId === nodeId && attempt.nodeRunId === record?.nodeRunId)
        .sort((left, right) => right.attemptNumber - left.attemptNumber).at(0)
      const maxRetries = node?.retry?.maxRetries ?? definition.policy.maxRetries ?? 0
      return node && Math.max(record?.attemptCount ?? 0, latest?.attemptNumber ?? 0) < maxRetries + 1
    })
    const base = {
      start: idle && effectivePhase === 'READY' && inspection.status === 'PENDING',
      pause: ['READY', 'RUNNING', 'WAITING', 'VERIFYING', 'REPAIRING', 'PAUSED'].includes(effectivePhase) &&
        ['PENDING', 'RUNNING', 'WAITING_APPROVAL'].includes(inspection.status),
      resume: idle && effectivePhase === 'PAUSED' && inspection.status === 'PAUSED',
      cancel: ['PENDING', 'RUNNING', 'WAITING_APPROVAL', 'PAUSED'].includes(inspection.status) &&
        !['COMPLETED', 'FAILED', 'CANCELLED', 'UNKNOWN'].includes(effectivePhase),
      retry: idle && effectivePhase === 'FAILED' && inspection.status === 'FAILED' && retryAttemptsEligible,
      repair: idle && ['FAILED', 'BLOCKED'].includes(effectivePhase) && inspection.status === 'SUCCEEDED' &&
        ['FAIL', 'UNKNOWN', 'PARTIAL'].includes(verification) && record.repairCount < record.budget.maxRepairs,
      reverify: idle && inspection.status === 'SUCCEEDED' && !['VERIFYING', 'REPAIRING'].includes(effectivePhase),
      approve: idle && inspection.status === 'WAITING_APPROVAL' && approvals.length > 0,
      restart: TERMINAL.has(effectivePhase) && idle,
    }
    const retryReplay = failed.length ? replayEligibility(record.taskId, failed) : { eligible: false, blocked: [] }
    const invalidated = base.repair ? [...(findRepairScope(record.verification?.results ?? [], definition) ?? [])] : []
    const repairAttemptsEligible = invalidated.every(nodeId => {
      const node = definition.nodes.find(candidate => candidate.id === nodeId)
      const current = inspection.nodes.find(candidate => candidate.nodeId === nodeId)
      const latest = inspection.attempts.filter(attempt => attempt.nodeId === nodeId && attempt.nodeRunId === current?.nodeRunId)
        .sort((left, right) => right.attemptNumber - left.attemptNumber).at(0)
      const maxRetries = node?.retry?.maxRetries ?? definition.policy.maxRetries ?? 0
      return node && Math.max(current?.attemptCount ?? 0, latest?.attemptNumber ?? 0) < maxRetries + 1
    })
    const repairReplay = invalidated.length ? replayEligibility(record.taskId, invalidated) : { eligible: false, blocked: [] }
    const unresolved = inspection.nodes.some(node => node.status === 'UNKNOWN') || inspection.attempts.some(attempt => attempt.status === 'UNKNOWN')
    const reconcileNodes = inspection.nodes.filter(node => {
      const latest = inspection.attempts.filter(attempt => attempt.nodeId === node.nodeId && attempt.nodeRunId === node.nodeRunId)
        .sort((left, right) => right.attemptNumber - left.attemptNumber).at(0)
      if (node.status === 'SUCCEEDED' && node.result?.resultOmitted === true) return latest?.status === 'SUCCEEDED'
      if (node.status !== 'UNKNOWN' && !(node.status === 'BLOCKED' && node.approval?.reason === 'reconcile-unknown-outcome')) return false
      return latest?.status === 'UNKNOWN'
    })
    const exactReconcile = idle && ['UNKNOWN', 'WAITING_APPROVAL'].includes(inspection.status) && reconcileNodes.length > 0
    const nullReconcile = idle && inspection.status === 'UNKNOWN' && !unresolved
    return {
      active,
      effectivePhase,
      resources,
      resourceBlocked,
      dispatch,
      approvals,
      retry: { scope: failed, replay: retryReplay },
      repair: { scope: invalidated, replay: repairReplay, attemptsEligible: repairAttemptsEligible },
      reconcileNodes,
      nullReconcile,
      base,
      actions: {
        start: base.start && dispatch,
        pause: base.pause,
        resume: base.resume && dispatch,
        cancel: base.cancel,
        retry: base.retry && dispatch && retryReplay.eligible,
        repair: base.repair && dispatch && resources.remaining.replans > 0 && repairReplay.eligible && repairAttemptsEligible,
        reverify: base.reverify,
        approve: base.approve && dispatch,
        reconcile: exactReconcile || nullReconcile && dispatch,
        restart: base.restart,
      },
    }
  }

  function requireAction(action, record, inspection) {
    const state = actionState(record, inspection)
    if (state.actions[action]) return state
    if (action === 'retry' && record.phase === 'FAILED' && inspection.status === 'FAILED' && state.retry.scope.length > 0 && !state.base.retry) {
      throw graphError('retry-exhausted', record.taskId)
    }
    const base = action === 'reconcile' ? state.nullReconcile : state.base[action]
    if (base && state.resourceBlocked) {
      throw graphError(state.resources.exceeded[0] ?? state.resources.exhausted[0], record.taskId)
    }
    if (base && action !== 'reverify' && action !== 'restart' && state.resources.remaining.attempts <= 0) {
      throw graphError('attempt-limit', record.taskId)
    }
    if (action === 'repair' && state.base.repair && state.resources.remaining.replans <= 0) {
      throw graphError('replan-limit', record.taskId)
    }
    if (action === 'retry' && state.base.retry && state.retry.scope.length > 0 && !state.retry.replay.eligible) {
      throw graphError('unsafe-retry-replay', JSON.stringify(state.retry.replay.blocked))
    }
    if (action === 'repair' && state.base.repair && state.repair.scope.length > 0 && !state.repair.replay.eligible) {
      throw graphError('unsafe-repair-replay', JSON.stringify(state.repair.replay.blocked))
    }
    throw graphError('invalid-task-transition', record.phase)
  }

  function project(record, inspection = runtime.inspect(record.taskId), { includeResults = true } = {}) {
    const state = actionState(record, inspection)
    const resources = state.resources
    const readable = disclosedInspection(record, inspection)
    const missingOutputs = requiredOutputResults(record, readable)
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
    if (staleInterruption) status = state.effectivePhase
    const details = includeResults ? resultDetails(record, readable, record.verification?.overall ?? 'PENDING') : {}
    const artifacts = includeResults ? readable.nodes.filter(node => node.result?.resultRef).map(node => ({
      nodeId: node.nodeId,
      artifactId: node.result.resultRef,
      producerTaskId: store.getArtifact(node.result.resultRef)?.graphRunId ?? null,
    })) : []
    const definition = record.plan.definition ?? record.plan
    const pendingApprovals = state.approvals.map(node => {
      const requested = definition.nodes.find(candidate => candidate.id === node.nodeId)
      return {
        nodeId: node.nodeId,
        objective: requested?.objective ?? null,
        reason: node.approval?.reason ?? null,
        resources: structuredClone(requested?.resources ?? []),
        action: requested?.action ?? null,
        requestedAction: requested?.action ?? null,
        risk: requested?.requirements?.risk ?? null,
        access: requested?.access ?? null,
        state: node.status,
      }
    })
    const current = inspection.nodes.find(node => ['RUNNING', 'UNKNOWN', 'BLOCKED'].includes(node.status)) ??
      inspection.nodes.find(node => !['SUCCEEDED', 'SKIPPED'].includes(node.status))
    const outputs = includeResults ? Object.fromEntries(Object.entries(details).map(([nodeId, detail]) => [nodeId, detail.content])) : {}
    const sinkIds = definition.nodes.filter(node => !definition.nodes.some(candidate => candidate.dependsOn?.includes(node.id))).map(node => node.id)
    const sinkValues = sinkIds.map(id => details[id]).filter(detail => detail?.availability === 'available')
    const restart = record.lifecycle?.restart ?? null
    const retryNeedsRepository = state.retry.scope.some(nodeId => definition.nodes.find(node => node.id === nodeId)?.access === 'write')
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
      repairStatus: staleInterruption && record.lifecycle?.repairStatus === 'RUNNING' ? 'INTERRUPTED' : record.lifecycle?.repairStatus ?? (record.repairCount ? 'APPLIED' : 'NOT_STARTED'),
      externalOutcomeStatus: inspection.nodes.some(node => node.status === 'UNKNOWN') || inspection.attempts.some(attempt => attempt.status === 'UNKNOWN') ? 'UNKNOWN' : 'SETTLED',
      resultAvailability: Object.values(details).some(detail => detail.availability === 'available') ? 'AVAILABLE' : 'UNAVAILABLE',
      resourceStatus: resources.status,
      progress: publicProgress(inspection),
      currentStep: current ? { nodeId: current.nodeId, status: current.status } : null,
      assignedAgents: definition.nodes.filter(node => node.type === 'agent').map(node => ({ nodeId: node.id, role: node.role ?? null, agentId: node.requirements?.agentId ?? null })),
      budget: record.budget,
      resources,
      authorization: record.authorization,
      repairCount: record.repairCount,
      revision: record.revision,
      attempts: includeResults ? inspection.attempts.map(attempt => {
        const allowed = !attempt.result || (typeof runtime.canDisclose === 'function'
          ? runtime.canDisclose(record.taskId, attempt.nodeId, attempt.result)
          : authorize({ phase: 'disclosure', task: record, node: attempt }) === true)
        return { ...attempt, result: allowed ? resultMetadata(attempt.result) : redactedResult(attempt.result) }
      }) : [],
      nodes: includeResults ? readable.nodes.map(node => ({ ...node, result: resultMetadata(node.result) })) : [],
      outputs,
      resultDetails: details,
      finalOutput: sinkValues.length === 1 ? sinkValues[0] : sinkValues.length ? sinkValues : null,
      artifacts,
      availableActions: state.actions,
      actionRequirements: {
        start: restart?.required && !restart.confirmed ? { confirmReplay: true } : {},
        resume: restart?.required && !restart.confirmed ? { confirmReplay: true } : {},
        retry: retryNeedsRepository ? { repositoryState: true } : {},
      },
      replayConfirmation: {
        required: restart?.required === true,
        confirmed: restart ? restart.confirmed === true : true,
        sourceTaskId: restart?.sourceTaskId ?? null,
        confirmedAt: restart?.confirmedAt ?? null,
      },
      reconcileTargets: state.reconcileNodes.map(node => {
        const attempt = inspection.attempts.filter(candidate => candidate.nodeId === node.nodeId && candidate.nodeRunId === node.nodeRunId)
          .sort((left, right) => right.attemptNumber - left.attemptNumber).at(0)
        return { nodeId: node.nodeId, nodeRunId: node.nodeRunId, attemptId: attempt?.attemptId ?? null }
      }),
      pendingApprovals,
      planningEvidence: record.lifecycle?.planningEvidence ?? null,
      historicalPlanningEvidence: record.lifecycle?.historicalPlanningEvidence ?? null,
      evidence: {
        verification: record.verification,
        planningEvidence: record.lifecycle?.planningEvidence ?? null,
        events: includeResults ? inspection.events : [],
      },
      failure: inspection.nodes.find(node => node.failure?.details)?.failure ?? record.lifecycle?.failure ?? inspection.nodes.find(node => node.failure)?.failure ?? null,
      sessionId: inspection.sessionId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      definition: inspection.definition,
    }
  }

  function applyReplayConfirmation(record, confirmed) {
    const restart = record.lifecycle?.restart
    if (!restart?.required || restart.confirmed) return record
    if (confirmed !== true) throw graphError('restart-confirmation-required', record.taskId)
    return mutate(record, { lifecycle: { restart: { ...restart, confirmed: true, confirmedAt: clock() } } })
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
    record = configure(record.taskId)
    const readable = disclosedInspection(record, inspection)
    const outputFailures = requiredOutputResults(record, readable)
    if (!record.acceptanceCriteria.length && !outputFailures.length) {
      const verification = verificationSummary([])
      const resources = resourceSummary(inspection, record.budget, record.lifecycle?.planningEvidence)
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
        outputs: nodeOutputs(record, readable),
        resultDetails: resultDetails(record, readable, 'PENDING'),
        task: project(verifying, inspection),
      })
      if (!Array.isArray(results)) throw Error('verification result must be an array')
      requireVerificationCoverage(results, record.acceptanceCriteria)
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
    else if (['UNKNOWN', 'PARTIAL'].includes(verification.overall) || requiredIncomplete) phase = 'BLOCKED'
    else if (verification.overall === 'FAIL' || inspection.status !== 'SUCCEEDED') phase = 'FAILED'
    else phase = 'COMPLETED'
    const resources = resourceSummary(inspection, record.budget, record.lifecycle?.planningEvidence)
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
      record = configure(taskId)
      inspection = runtime.inspect(taskId)
      const state = actionState(record, inspection, { ignoreActive: true })
      if (!state.base.repair || !state.repair.scope.length || !state.dispatch || state.resources.remaining.replans <= 0) break
      if (!state.repair.replay.eligible) {
        const blocked = mutate(record, {
          phase: 'BLOCKED',
          lifecycle: {
            repairStatus: 'BLOCKED',
            failure: { category: 'unsafe-repair-replay', retryable: false, operations: state.repair.replay.blocked },
          },
        })
        return project(blocked, inspection)
      }
      const reusable = state.repair.replay.reusable ?? []
      if (state.repair.scope.every(nodeId => reusable.some(operation => operation.nodeId === nodeId && operation.safety !== 'idempotent'))) {
        const blocked = mutate(record, {
          phase: 'BLOCKED',
          lifecycle: {
            repairStatus: 'BLOCKED',
            failure: { category: 'unsafe-repair-replay', retryable: false, operations: reusable },
          },
        })
        return project(blocked, inspection)
      }
      if (!state.repair.attemptsEligible) break
      const definition = record.plan.definition ?? record.plan
      mutate(record, {
        phase: 'REPAIRING',
        repairCount: record.repairCount + 1,
        lifecycle: { repairStatus: 'RUNNING', failure: null },
      })
      inspection = await runtime.replan(taskId, definition, {
        previousDefinition: definition,
        input: options.input ?? record.inputs,
        signal: options.signal,
        invalidate: state.repair.scope,
        onAccepted(next) {
          const latest = store.getTask(taskId)
          mutate(latest, { plan: withAcceptedDefinition(latest.plan, next) })
        },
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

  async function executeControl(record, kind, options = {}) {
    const control = beginControl(record, kind)
    try {
      record = configure(record.taskId)
      const running = mutate(record, { phase: 'RUNNING', lifecycle: { controlState: kind, failure: null } })
      const result = await runtime.resume(record.taskId, {
        definition: running.plan.definition ?? running.plan,
        input: options.input ?? running.inputs,
        signal: options.signal,
      })
      await settle(record.taskId, result, { input: options.input ?? running.inputs, signal: options.signal, verification: options.verification })
    } catch (error) {
      const latest = store.getTask(record.taskId)
      if (!['PAUSED', 'CANCELLED', 'COMPLETED'].includes(latest.phase)) {
        mutate(latest, { phase: 'FAILED', lifecycle: { failure: { category: error?.code ?? 'execution-failed', retryable: error?.retryable !== false } } })
      }
      throw error
    } finally {
      endControl(record, control)
    }
    return project(store.getTask(record.taskId), runtime.inspect(record.taskId))
  }

  function artifactState(item) {
    const producer = store.getTask(item.graphRunId)
    const verification = producer?.verification?.overall ?? 'NOT_APPLICABLE'
    if (item.publicationState === 'REPLACED') {
      return { publicationState: 'REPLACED', verificationStatus: verification, reusable: false }
    }
    if (!producer) return { publicationState: 'REUSABLE', verificationStatus: 'NOT_APPLICABLE', reusable: true }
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
      generation: item.generation ?? 1,
      replacedBy: item.replacedBy ?? null,
      historicalPublicationState: item.publicationState ?? 'CURRENT',
      contentDigest: createHash('sha256').update(JSON.stringify(item.value)).digest('hex'),
      ...artifactState(item),
    }
  }

  function referencedArtifact(taskId, artifactId, owner) {
    const consumer = owned(taskId, owner, 'artifact-read')
    const inspection = runtime.inspect(taskId)
    const item = store.getArtifact(artifactId)
    if (!item) throw graphError('artifact-not-found', artifactId)
    const currentReferences = inspection.nodes.map(node => node.result?.resultRef).filter(Boolean)
    const producedByConsumer = store.listArtifacts(taskId).some(candidate => candidate.artifactId === artifactId)
    const sameLogicalGeneration = currentReferences.some(reference => store.getArtifact(reference)?.identityKey === item.identityKey)
    if (!currentReferences.includes(artifactId) && !producedByConsumer && !sameLogicalGeneration) throw graphError('artifact-not-found', artifactId)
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
      const planningBudget = plan === undefined ? boundedBudget(budget, policy) : null
      if (plan === undefined && authorize({ phase: 'planning', task: {
        taskId: null, parentTaskId, rootTaskId: parent?.rootTaskId ?? null, ownerKey: owner, projectKey,
        objective: { text: objectiveText }, constraints: safeConstraints, acceptanceCriteria: criteria,
        inputs: safeInputs, authorization: safeAuthorization, budget: planningBudget, policy, parent,
      } }) !== true) throw graphError('unauthorized-planning')
      let executionPlan
      let planningEvidence = null
      if (planCallback !== undefined) {
        if (typeof planCallback !== 'function') throw graphError('invalid-planner')
        const result = plannerResult(await planCallback({
          objective: objectiveText,
          constraints: safeConstraints,
          acceptanceCriteria: criteria,
          inputs: safeInputs,
          steps,
          ownerKey: owner,
          projectKey,
          sessionId,
          authorization: safeAuthorization,
          budget: planningBudget,
          policy,
          signal,
        }))
        executionPlan = proposalPlan(withInitialInputs(result.plan, safeInputs))
        planningEvidence = result.planningEvidence
      } else if (plan !== undefined) {
        const result = plannerResult(plan)
        executionPlan = proposalPlan(withInitialInputs(result.plan, safeInputs))
        planningEvidence = result.planningEvidence
      } else {
        const result = plannerResult(await planner({
          objective: objectiveText,
          constraints: safeConstraints,
          acceptanceCriteria: criteria,
          inputs: safeInputs,
          steps,
          ownerKey: owner,
          projectKey,
          sessionId,
          authorization: safeAuthorization,
          budget: planningBudget,
          id: 'managed-task',
          policy,
          signal,
        }))
        executionPlan = proposalPlan(withInitialInputs(result.plan, safeInputs))
        planningEvidence = result.planningEvidence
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
          lifecycle: { repairStatus: 'NOT_STARTED', controlState: 'IDLE', failure: null, planningEvidence },
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        if (authorize({ phase: 'create', task: store.getTask(taskId) }) !== true) throw graphError('unauthorized-task', taskId)
        configure(taskId)
      })
      return project(store.getTask(taskId))
    },

    async start(taskId, { ownerKey: owner, input, signal, verification, confirmReplay } = {}) {
      owned(taskId, owner, 'start')
      let record = configure(taskId)
      const inspection = runtime.inspect(taskId)
      requireAction('start', record, inspection)
      record = applyReplayConfirmation(record, confirmReplay)
      return executeControl(record, 'start', { input, signal, verification })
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
      return store.listTasks({ ownerKey: owner, parentTaskId, limit }).map(record => project(record, runtime.inspect(record.taskId), { includeResults: false }))
    },

    async pause(taskId, { ownerKey: owner } = {}) {
      const record = owned(taskId, owner, 'pause')
      const current = runtime.inspect(taskId)
      requireAction('pause', record, current)
      const previous = record.phase
      mutate(record, { phase: 'PAUSED', lifecycle: { controlState: 'PAUSE_REQUESTED' } })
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

    async resume(taskId, { ownerKey: owner, input, signal, verification, confirmReplay } = {}) {
      owned(taskId, owner, 'resume')
      let record = configure(taskId)
      const current = runtime.inspect(taskId)
      requireAction('resume', record, current)
      record = applyReplayConfirmation(record, confirmReplay)
      return executeControl(record, 'resume', { input, signal, verification })
    },

    async retry(taskId, { ownerKey: owner, input, signal, verification, repositoryState } = {}) {
      owned(taskId, owner, 'retry')
      let record = configure(taskId)
      const current = runtime.inspect(taskId)
      requireAction('retry', record, current)
      const definition = record.plan.definition ?? record.plan
      if (definition.nodes.some(node => node.access === 'write') &&
          (typeof repositoryState !== 'string' || !repositoryState.trim())) {
        throw graphError('repository-state-required', taskId)
      }
      const control = beginControl(record, 'retry')
      try {
        record = configure(taskId)
        const running = mutate(record, { phase: 'RUNNING', lifecycle: { controlState: 'RETRY', failure: null } })
        const inspection = await runtime.recover(taskId, {
          definition: running.plan.definition ?? running.plan,
          input: input ?? running.inputs,
          signal,
          repositoryState,
        })
        await settle(taskId, inspection, { input: input ?? running.inputs, signal, verification })
      } catch (error) {
        preserveControlFailure(record, error)
        throw error
      } finally {
        endControl(record, control)
      }
      return project(store.getTask(taskId), runtime.inspect(taskId))
    },

    async repair(taskId, { ownerKey: owner, input, signal, verification } = {}) {
      owned(taskId, owner, 'repair')
      const record = configure(taskId)
      const current = runtime.inspect(taskId)
      requireAction('repair', record, current)
      const control = beginControl(record, 'repair')
      try {
        await settle(taskId, current, { input: input ?? record.inputs, signal, verification, autoRepair: true })
      } catch (error) {
        preserveControlFailure(record, error)
        throw error
      } finally {
        endControl(record, control)
      }
      return project(store.getTask(taskId), runtime.inspect(taskId))
    },

    async reverify(taskId, { ownerKey: owner, verification } = {}) {
      const record = owned(taskId, owner, 'reverify')
      const current = runtime.inspect(taskId)
      requireAction('reverify', record, current)
      const control = beginControl(record, 'reverify')
      try {
        await check(record, current, verification)
      } finally {
        endControl(record, control)
      }
      return project(store.getTask(taskId), runtime.inspect(taskId))
    },

    async restart(taskId, { ownerKey: owner, start = false, ...options } = {}) {
      const record = owned(taskId, owner, 'restart')
      const current = runtime.inspect(taskId)
      requireAction('restart', record, current)
      if (typeof start !== 'boolean') throw graphError('invalid-task', 'start')
      const definition = record.plan.definition ?? record.plan
      const repeatedRisk = current.attempts.some(attempt => attempt.status === 'UNKNOWN') ||
        definition.nodes.some(node => node.access === 'write')
      if (start && repeatedRisk && options.confirmReplay !== true) throw graphError('restart-confirmation-required', taskId)
      const created = await this.create({
        ownerKey: owner,
        projectKey: record.projectKey,
        parentTaskId: record.parentTaskId,
        objective: record.objective,
        constraints: record.constraints,
        acceptanceCriteria: record.acceptanceCriteria,
        inputs: record.inputs,
        authorization: record.authorization,
        budget: externalBudget(record.budget),
        plan: {
          plan: structuredClone(record.plan),
          planningEvidence: null,
        },
        policy: structuredClone(definition.policy),
        sessionId: store.getRun(taskId).sessionId,
      })
      const confirmed = !repeatedRisk || options.confirmReplay === true
      const restarted = mutate(store.getTask(created.taskId), {
        lifecycle: {
          historicalPlanningEvidence: structuredClone(record.lifecycle?.planningEvidence ?? null),
          restart: {
            sourceTaskId: taskId,
            sourceRevision: record.revision,
            required: repeatedRisk,
            confirmed,
            confirmedAt: repeatedRisk && confirmed ? clock() : null,
          },
        },
      })
      if (!start) return project(restarted)
      return this.start(restarted.taskId, { ownerKey: owner, ...options })
    },

    async cancel(taskId, { ownerKey: owner } = {}) {
      const record = owned(taskId, owner, 'cancel')
      requireAction('cancel', record, runtime.inspect(taskId))
      const inspection = await runtime.cancel(taskId)
      if (!['CANCELLED', 'UNKNOWN'].includes(inspection.status)) throw graphError('invalid-task-transition', inspection.status)
      const phase = inspection.status === 'UNKNOWN' ? 'UNKNOWN' : 'CANCELLED'
      const updated = mutate(store.getTask(taskId), { phase, lifecycle: { controlState: 'IDLE', failure: inspection.nodes.find(node => node.failure)?.failure ?? null } })
      return project(updated, inspection)
    },

    async approve(taskId, nodeId, { ownerKey: owner, approved = true, input, signal, verification } = {}) {
      owned(taskId, owner, 'approve')
      let record = configure(taskId)
      const current = runtime.inspect(taskId)
      if (typeof approved !== 'boolean') throw graphError('invalid-task', 'approved')
      const target = ordinaryApprovals(current).find(node => node.nodeId === nodeId)
      if (typeof nodeId !== 'string' || !target) throw graphError('invalid-task-transition', current.status)
      requireAction('approve', record, current)
      const control = beginControl(record, 'approve')
      try {
        record = configure(taskId)
        const running = mutate(record, { phase: 'RUNNING', lifecycle: { controlState: 'APPROVE', failure: null } })
        const inspection = await runtime.approve(taskId, nodeId, {
          approved,
          definition: running.plan.definition ?? running.plan,
          input: input ?? running.inputs,
          signal,
        })
        await settle(taskId, inspection, { input: input ?? running.inputs, signal, verification })
      } catch (error) {
        preserveControlFailure(record, error)
        throw error
      } finally {
        endControl(record, control)
      }
      return project(store.getTask(taskId), runtime.inspect(taskId))
    },

    async reconcile(taskId, nodeId, { ownerKey: owner, verification, ...options } = {}) {
      owned(taskId, owner, 'reconcile')
      const record = configure(taskId)
      const current = runtime.inspect(taskId)
      if (!['UNKNOWN', 'WAITING_APPROVAL'].includes(current.status)) throw graphError('invalid-task-transition', current.status)
      const unresolved = current.nodes.some(node => node.status === 'UNKNOWN') || current.attempts.some(attempt => attempt.status === 'UNKNOWN')
      if (nodeId === null && (current.status !== 'UNKNOWN' || unresolved)) throw graphError('reconciliation-required', taskId)
      if (nodeId !== null && typeof nodeId !== 'string') throw graphError('invalid-reconciliation', taskId)
      if (nodeId === null) requireAction('reconcile', record, current)
      const control = beginControl(record, 'reconcile')
      try {
        if (nodeId === null) {
          const running = mutate(record, { phase: 'RUNNING', lifecycle: { controlState: 'RECONCILE', failure: null } })
          const inspection = await runtime.resume(taskId, {
            definition: running.plan.definition ?? running.plan,
            input: options.input ?? running.inputs,
            signal: options.signal,
          })
          await settle(taskId, inspection, { input: options.input ?? running.inputs, signal: options.signal, verification })
        } else {
          const inspection = await runtime.reconcile(taskId, nodeId, {
            ...options,
            definition: record.plan.definition ?? record.plan,
            input: options.input ?? record.inputs,
          })
          await settle(taskId, inspection, { input: options.input ?? record.inputs, signal: options.signal, verification })
        }
      } finally {
        endControl(record, control)
      }
      return project(store.getTask(taskId), runtime.inspect(taskId))
    },

    result(taskId, nodeId, { ownerKey: owner, offset = 0, limit = 65_536 } = {}) {
      owned(taskId, owner, 'result-read')
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_CONTENT_LIMIT) {
        throw graphError('invalid-task', 'result-page')
      }
      const inspection = runtime.inspect(taskId)
      const record = store.getTask(taskId)
      const readable = disclosedInspection(record, inspection)
      const node = readable.nodes.find(candidate => candidate.nodeId === nodeId)
      if (!node) throw graphError('node-not-found', nodeId)
      const detail = resultDetails(record, readable, record.verification?.overall ?? 'PENDING')[nodeId]
      const page = pageResultContent(node.result, { allowEmpty: allowsEmptyOutput(record, nodeId), offset, limit })
      const {
        content: _content,
        text: _text,
        structured: _structured,
        blocks: _blocks,
        preview: _preview,
        ...metadata
      } = detail
      return { ...metadata, ...page }
    },

    artifacts(taskId, { ownerKey: owner } = {}) {
      owned(taskId, owner, 'artifact-list')
      const ids = new Set([
        ...store.listArtifacts(taskId).map(item => item.artifactId),
        ...runtime.inspect(taskId).nodes.map(node => node.result?.resultRef).filter(Boolean),
      ])
      const consumer = store.getTask(taskId)
      return [...ids].map(id => {
        const item = store.getArtifact(id)
        if (!item) return { artifactId: id, taskId, publicationState: 'EXPIRED', reusable: false, available: false }
        const producer = store.getTask(item.graphRunId)
        if (producer && (producer.ownerKey !== consumer.ownerKey || producer.projectKey !== consumer.projectKey)) return null
        if (producer && authorize({ phase: 'artifact-disclose', task: consumer, producerTask: producer, artifactId: id }) !== true) return null
        return artifactView(item, taskId)
      }).filter(Boolean)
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
