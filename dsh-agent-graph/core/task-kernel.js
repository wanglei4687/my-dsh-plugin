import { randomUUID } from 'node:crypto'
import { createExecutionPlan, validateExecutionPlan } from './planning.js'
import { repairScope, summarizeVerification, verifyAcceptance } from './verification.js'
import { graphError } from './validation.js'

export const TASK_STATES = Object.freeze([
  'CREATED', 'PLANNING', 'READY', 'RUNNING', 'WAITING', 'PAUSED', 'VERIFYING',
  'REPAIRING', 'COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN',
])

const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN'])
const GRAPH_STATUS = {
  PENDING: 'READY', RUNNING: 'RUNNING', WAITING_APPROVAL: 'WAITING', PAUSED: 'PAUSED',
  SUCCEEDED: 'COMPLETED', FAILED: 'FAILED', CANCELLED: 'CANCELLED', UNKNOWN: 'UNKNOWN',
}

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
  const allowed = new Set(['maxRepairs', 'maxTokens', 'maxCost', 'warningThreshold'])
  if (Object.keys(budget).some(key => !allowed.has(key))) throw graphError('invalid-budget')
  const maxReplans = policy.maxReplans ?? 0
  const maxRepairs = budget.maxRepairs ?? Math.min(2, maxReplans)
  if (!Number.isSafeInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > maxReplans || maxRepairs > 4) {
    throw graphError('invalid-budget', 'maxRepairs')
  }
  for (const key of ['maxTokens', 'maxCost']) {
    const value = budget[key]
    if (value !== undefined && value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)) {
      throw graphError('invalid-budget', key)
    }
  }
  const warningThreshold = budget.warningThreshold ?? 0.8
  if (typeof warningThreshold !== 'number' || warningThreshold <= 0 || warningThreshold > 1) {
    throw graphError('invalid-budget', 'warningThreshold')
  }
  return Object.freeze({
    maxRepairs,
    maxTokens: budget.maxTokens ?? null,
    maxCost: budget.maxCost ?? null,
    warningThreshold,
    timeMs: policy.timeoutMs ?? 600_000,
    maxConcurrency: policy.maxConcurrency ?? 2,
    maxAttempts: policy.maxAttempts ?? 64,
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

function nodeOutputs(inspection) {
  return Object.fromEntries(inspection.nodes.map(node => [node.nodeId,
    node.result?.structured ?? node.result?.resultRef ?? null,
  ]))
}

function publicProgress(inspection) {
  const counts = {}
  for (const node of inspection.nodes) counts[node.status] = (counts[node.status] ?? 0) + 1
  const finished = inspection.nodes.filter(node => ['SUCCEEDED', 'SKIPPED', 'FAILED', 'CANCELLED'].includes(node.status)).length
  return {
    total: inspection.nodes.length,
    finished,
    ratio: inspection.nodes.length ? finished / inspection.nodes.length : 0,
    counts,
  }
}

function verificationSummary(results) {
  const summary = summarizeVerification(results)
  return { ...summary, results }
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
  findRepairScope = repairScope,
} = {}) {
  if (!runtime || !store || typeof authorize !== 'function') throw graphError('task-composition-required')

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

  function project(record, inspection = runtime.inspect(record.taskId)) {
    const graphStatus = GRAPH_STATUS[inspection.status] ?? 'UNKNOWN'
    let status = graphStatus
    if (['VERIFYING', 'REPAIRING'].includes(record.phase) && ['RUNNING', 'COMPLETED', 'FAILED'].includes(graphStatus)) {
      status = record.phase
    } else if (graphStatus === 'COMPLETED' && record.phase !== 'COMPLETED') {
      status = record.verification?.overall === 'UNKNOWN' ? 'BLOCKED' : record.phase === 'FAILED' ? 'FAILED' : 'VERIFYING'
    } else if (graphStatus === 'RUNNING' && record.phase === 'PAUSED') {
      status = 'PAUSED'
    }
    const artifacts = inspection.nodes.filter(node => node.result?.resultRef).map(node => ({
      nodeId: node.nodeId, artifactId: node.result.resultRef,
    }))
    return {
      schemaVersion: 1,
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
      progress: publicProgress(inspection),
      budget: record.budget,
      authorization: record.authorization,
      repairCount: record.repairCount,
      revision: record.revision,
      attempts: inspection.attempts,
      nodes: inspection.nodes,
      outputs: nodeOutputs(inspection),
      artifacts,
      evidence: {
        verification: record.verification,
        events: inspection.events,
      },
      failure: inspection.nodes.find(node => node.failure)?.failure ?? null,
      sessionId: inspection.sessionId,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      definition: inspection.definition,
    }
  }

  async function check(record, inspection, context = {}) {
    if (!record.acceptanceCriteria.length) {
      const verification = verificationSummary([])
      store.updateTask(record.taskId, { verification, phase: inspection.status === 'SUCCEEDED' ? 'COMPLETED' : 'FAILED', updatedAt: clock() })
      return project(store.getTask(record.taskId), inspection)
    }
    store.updateTask(record.taskId, { phase: 'VERIFYING', updatedAt: clock() })
    let results
    try {
      results = await verify(record.acceptanceCriteria, {
        ...context,
        outputs: nodeOutputs(inspection),
        task: project(store.getTask(record.taskId), inspection),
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
    const verification = verificationSummary(results)
    let phase
    if (inspection.status === 'UNKNOWN') phase = 'UNKNOWN'
    else if (inspection.status === 'CANCELLED') phase = 'CANCELLED'
    else if (verification.overall === 'UNKNOWN') phase = 'BLOCKED'
    else if (verification.overall === 'FAIL' || inspection.status !== 'SUCCEEDED') phase = 'FAILED'
    else phase = 'COMPLETED'
    store.updateTask(record.taskId, { verification, phase, updatedAt: clock() })
    return project(store.getTask(record.taskId), inspection)
  }

  async function settle(taskId, inspection, options) {
    let record = store.getTask(taskId)
    if (['PAUSED', 'WAITING_APPROVAL', 'UNKNOWN', 'CANCELLED'].includes(inspection.status)) {
      const phase = GRAPH_STATUS[inspection.status]
      store.updateTask(taskId, { phase, updatedAt: clock() })
      return project(store.getTask(taskId), inspection)
    }
    let completed = await check(record, inspection, options.verification)
    while (!TERMINAL.has(completed.status) || (completed.status === 'FAILED' || completed.status === 'BLOCKED')) {
      record = store.getTask(taskId)
      const overall = record.verification?.overall
      if (!['FAIL', 'UNKNOWN'].includes(overall) || record.repairCount >= record.budget.maxRepairs) break
      const definition = record.plan.definition ?? record.plan
      const scope = findRepairScope(record.verification.results, definition)
      const invalidated = Array.isArray(scope) ? scope : [...scope]
      if (!invalidated.length) break
      store.updateTask(taskId, {
        phase: 'REPAIRING', repairCount: record.repairCount + 1, updatedAt: clock(),
      })
      inspection = await runtime.replan(taskId, definition, {
        input: options.input ?? record.inputs,
        signal: options.signal,
        invalidate: invalidated,
      })
      record = store.getTask(taskId)
      if (['PAUSED', 'WAITING_APPROVAL', 'UNKNOWN', 'CANCELLED'].includes(inspection.status)) {
        store.updateTask(taskId, { phase: GRAPH_STATUS[inspection.status], updatedAt: clock() })
        return project(store.getTask(taskId), inspection)
      }
      completed = await check(record, inspection, options.verification)
    }
    return completed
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
      text(objective, 'objective')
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
        executionPlan = proposalPlan(await planCallback({ objective, constraints: safeConstraints, acceptanceCriteria: criteria, inputs: safeInputs, signal }))
      } else if (plan !== undefined) {
        executionPlan = proposalPlan(plan)
      } else {
        executionPlan = planner({
          objective,
          constraints: safeConstraints.map(constraint => typeof constraint === 'string' ? constraint : constraint?.description ?? JSON.stringify(constraint)),
          acceptanceCriteria: criteria.map(criterion => criterion.description),
          steps,
          id: 'managed-task',
          policy,
        })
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
          objective: { text: objective },
          constraints: safeConstraints,
          acceptanceCriteria: criteria,
          inputs: safeInputs,
          plan: executionPlan,
          budget: normalizedBudget,
          authorization: safeAuthorization,
          phase: 'READY',
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        if (authorize({ phase: 'create', task: store.getTask(taskId) }) !== true) throw graphError('unauthorized-task', taskId)
      })
      return project(store.getTask(taskId))
    },

    async start(taskId, { ownerKey: owner, input, signal, verification } = {}) {
      const record = owned(taskId, owner, 'start')
      if (runtime.inspect(taskId).status !== 'PENDING') throw graphError('invalid-task-transition', record.phase)
      store.updateTask(taskId, { phase: 'RUNNING', updatedAt: clock() })
      const inspection = await runtime.resume(taskId, {
        definition: record.plan.definition ?? record.plan,
        input: input ?? record.inputs,
        signal,
      })
      return settle(taskId, inspection, { input: input ?? record.inputs, signal, verification })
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
      owned(taskId, owner, 'pause')
      store.updateTask(taskId, { phase: 'PAUSED', updatedAt: clock() })
      const inspection = await runtime.pause(taskId)
      store.updateTask(taskId, { phase: 'PAUSED', updatedAt: clock() })
      return project(store.getTask(taskId), inspection)
    },

    async resume(taskId, { ownerKey: owner, input, signal, verification, repositoryState } = {}) {
      const record = owned(taskId, owner, 'resume')
      const current = runtime.inspect(taskId)
      store.updateTask(taskId, { phase: 'RUNNING', updatedAt: clock() })
      let inspection
      if (['PENDING', 'PAUSED'].includes(current.status)) {
        inspection = await runtime.resume(taskId, {
          definition: record.plan.definition ?? record.plan,
          input: input ?? record.inputs,
          signal,
        })
      } else if (['FAILED', 'CANCELLED'].includes(current.status)) {
        inspection = await runtime.recover(taskId, {
          definition: record.plan.definition ?? record.plan,
          input: input ?? record.inputs,
          signal,
          repositoryState,
        })
      } else {
        store.updateTask(taskId, { phase: GRAPH_STATUS[current.status] ?? 'UNKNOWN', updatedAt: clock() })
        throw graphError('invalid-task-transition', current.status)
      }
      return settle(taskId, inspection, { input: input ?? record.inputs, signal, verification })
    },

    async cancel(taskId, { ownerKey: owner } = {}) {
      owned(taskId, owner, 'cancel')
      const inspection = await runtime.cancel(taskId)
      const phase = inspection.status === 'UNKNOWN' ? 'UNKNOWN' : 'CANCELLED'
      store.updateTask(taskId, { phase, updatedAt: clock() })
      return project(store.getTask(taskId), inspection)
    },

    async reconcile(taskId, nodeId, { ownerKey: owner, verification, ...options } = {}) {
      const record = owned(taskId, owner, 'reconcile')
      const inspection = await runtime.reconcile(taskId, nodeId, {
        ...options,
        definition: record.plan.definition ?? record.plan,
        input: options.input ?? record.inputs,
      })
      return settle(taskId, inspection, { input: options.input ?? record.inputs, signal: options.signal, verification })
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
        progress: inspection.progress,
        repairCount: record.repairCount,
        verification: record.verification,
        nodes: inspection.nodes.map(node => ({ nodeId: node.nodeId, status: node.status, resultRef: node.result?.resultRef ?? null })),
        revalidate: true,
      }
      store.transaction(() => {
        store.createCheckpoint({ checkpointId, taskId, revision, state, createdAt: clock() })
        store.updateTask(taskId, { revision, updatedAt: clock() })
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
