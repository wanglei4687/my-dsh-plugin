const MAX_BODY_BYTES = 64 * 1024
const MAX_ID_LENGTH = 256
const MAX_QUERY_LENGTH = 2048
const MAX_OBJECTIVE_LENGTH = 16_384
const DEFAULT_LIMIT = 50

function reply(status, value, headers = {}) {
  return Response.json(value, { status, headers: { 'cache-control': 'no-store', ...headers } })
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status, publicMessage: message })
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedText(value, field, max = MAX_ID_LENGTH) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || !value.isWellFormed()) {
    throw httpError(400, `${field} is invalid`)
  }
  return value.trim()
}

function optionalId(value, field) {
  return value == null ? null : boundedText(value, field)
}

function limitOf(url) {
  const raw = url.searchParams.get('limit')
  if (raw === null) return DEFAULT_LIMIT
  if (!/^[1-9][0-9]{0,2}$/.test(raw)) throw httpError(400, 'limit is invalid')
  const limit = Number(raw)
  if (limit > 100) throw httpError(400, 'limit is invalid')
  return limit
}

async function bodyOf(req) {
  const length = req.headers.get('content-length')
  if (length !== null && (!/^[0-9]+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
    throw httpError(400, 'Request body is too large')
  }
  const text = await req.text()
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw httpError(400, 'Request body is too large')
  }
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw httpError(400, 'Request body must be valid JSON')
  }
  if (!record(body)) throw httpError(400, 'Request body must be a JSON object')
  return body
}

function taskIdOf(body) {
  if (!Object.hasOwn(body, 'taskId')) throw httpError(400, 'taskId is required')
  return boundedText(body.taskId, 'taskId')
}

function memoryMutationRequest(body, { ownerKey, projectKey }, update) {
  if (!Object.hasOwn(body, 'id')) throw httpError(400, 'id is required')
  const layer = boundedText(body.layer, 'layer', 32)
  const request = {
    id: boundedText(body.id, 'id'),
    layer,
    owner: ownerKey,
    projectKey: layer === 'personal' ? null : projectKey,
  }
  const taskId = optionalId(body.taskId, 'taskId')
  const sessionId = optionalId(body.sessionId, 'sessionId')
  if (taskId) request.taskId = taskId
  if (sessionId) request.sessionId = sessionId
  if (update && body.content !== undefined) request.content = boundedText(body.content, 'content', MAX_QUERY_LENGTH)
  if (update && body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.length > 64) throw httpError(400, 'tags is invalid')
    request.tags = body.tags.map(tag => boundedText(tag, 'tag', 64))
  }
  return request
}

function taskSummary(task) {
  return {
    schemaVersion: task.schemaVersion,
    taskId: task.taskId,
    parentTaskId: task.parentTaskId ?? null,
    rootTaskId: task.rootTaskId ?? null,
    projectKey: task.projectKey ?? null,
    status: task.status,
    executionStatus: task.executionStatus,
    verificationStatus: task.verificationStatus,
    progress: task.progress,
    budget: task.budget,
    resources: task.resources,
    repairCount: task.repairCount,
    revision: task.revision,
    artifacts: artifactRefs(task),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function artifactRefs(task, taskId = null) {
  return (Array.isArray(task?.artifacts) ? task.artifacts : []).map(artifact => ({
    ...(taskId === null ? {} : { taskId }),
    nodeId: artifact.nodeId,
    artifactId: artifact.artifactId,
  }))
}

function failureSummary(failure) {
  if (!record(failure)) return null
  return {
    category: failure.category ?? 'unknown',
    retryable: failure.retryable === true,
  }
}

function diagnosticFallback(task) {
  const attempts = Array.isArray(task.attempts) ? task.attempts : []
  const attemptStatuses = {}
  for (const attempt of attempts) {
    const status = typeof attempt.status === 'string' ? attempt.status : 'UNKNOWN'
    attemptStatuses[status] = (attemptStatuses[status] ?? 0) + 1
  }
  return {
    taskId: task.taskId,
    status: task.status,
    executionStatus: task.executionStatus,
    verificationStatus: task.verificationStatus,
    progress: task.progress,
    resources: task.resources,
    repairCount: task.repairCount,
    revision: task.revision,
    attempts: { total: attempts.length, statuses: attemptStatuses },
    nodes: (Array.isArray(task.nodes) ? task.nodes : []).map(node => ({
      nodeId: node.nodeId,
      nodeRunId: node.nodeRunId,
      status: node.status,
      failure: failureSummary(node.failure),
    })),
    failure: failureSummary(task.failure),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

function settingsSummary(value) {
  const summary = value ?? {}
  if (record(summary) && (Object.hasOwn(summary, 'settings') || Object.hasOwn(summary, 'capabilities') ||
      Object.hasOwn(summary, 'capability'))) {
    return {
      settings: summary.settings ?? {},
      capabilities: summary.capabilities ?? summary.capability ?? [],
    }
  }
  return { settings: summary, capabilities: [] }
}

function errorReply(error) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 500) {
    return reply(error.status, { error: error.publicMessage ?? 'Request failed' })
  }
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'task-not-found' || code === 'ERR_MEMORY_KNOWLEDGE_NOT_FOUND' || code.endsWith('-not-found')) {
    return reply(404, { error: 'Not found' })
  }
  if (code.includes('unauthorized') || code.includes('denied') || code === 'ERR_MEMORY_KNOWLEDGE_DENIED') {
    return reply(403, { error: 'Access denied' })
  }
  if (code.startsWith('invalid-') || code.startsWith('missing-') || code.startsWith('duplicate-') ||
      code.startsWith('cyclic-') || code.startsWith('unsupported-') || code.endsWith('-budget-exceeded') ||
      code === 'ERR_MEMORY_KNOWLEDGE_ARGUMENT' || code === 'planner-required') {
    return reply(400, { error: 'Request conflicts with the current task or is invalid' })
  }
  return reply(500, { error: 'Internal server error' })
}

export function registerTaskRoutes(ctx, {
  tasks,
  resolveOwnerKey,
  resolveProjectKey,
  diagnostics,
  memory,
  settings,
} = {}) {
  const webServer = ctx?.webServer
  if (!webServer || typeof webServer.register !== 'function') throw new TypeError('webServer.register is required')
  if (!tasks || typeof resolveOwnerKey !== 'function') throw new TypeError('tasks and resolveOwnerKey are required')

  async function identity(peer) {
    let ownerKey
    try {
      ownerKey = await resolveOwnerKey(peer)
    } catch {
      throw httpError(403, 'Owner access required')
    }
    if (typeof ownerKey !== 'string' || !ownerKey.trim() || ownerKey.length > MAX_ID_LENGTH || !ownerKey.isWellFormed()) {
      throw httpError(403, 'Owner access required')
    }
    const projectKey = resolveProjectKey ? await resolveProjectKey(peer) : null
    if (projectKey != null && (typeof projectKey !== 'string' || !projectKey.trim() ||
        projectKey.length > MAX_ID_LENGTH || !projectKey.isWellFormed())) {
      throw new Error('Trusted project identity is invalid')
    }
    return { ownerKey, projectKey: projectKey ?? null }
  }

  function route(path, methods, handle) {
    return {
      kind: 'exact',
      path,
      auth: 'required',
      resource: async (req, peer) => {
        if (peer?.principal?.kind !== 'owner') return reply(403, { error: 'Owner access required' })
        if (!methods.includes(req.method)) {
          return reply(405, { error: 'Method not allowed' }, { allow: methods.join(', ') })
        }
        try {
          return await handle(req, await identity(peer))
        } catch (error) {
          return errorReply(error)
        }
      },
    }
  }

  const routes = [
    route('/intelligence/tasks', ['GET', 'POST'], async (req, { ownerKey, projectKey }) => {
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'GET') {
        const parentTaskId = optionalId(url.searchParams.get('parentTaskId'), 'parentTaskId')
        const listed = await tasks.list({
          ownerKey,
          ...(parentTaskId === null ? {} : { parentTaskId }),
          limit: limitOf(url),
        })
        return reply(200, { tasks: listed.map(taskSummary) })
      }
      const body = await bodyOf(req)
      if (body.start !== undefined && typeof body.start !== 'boolean') throw httpError(400, 'start is invalid')
      if (body.objective !== undefined) boundedText(body.objective, 'objective', MAX_OBJECTIVE_LENGTH)
      const parentTaskId = optionalId(body.parentTaskId, 'parentTaskId')
      const sessionId = optionalId(body.sessionId, 'sessionId')
      const { start = false, ownerKey: _ownerKey, projectKey: _projectKey, ...request } = body
      const created = await tasks.create({
        ...request,
        ownerKey,
        projectKey,
        parentTaskId,
        sessionId,
      })
      const task = start ? await tasks.start(created.taskId, { ownerKey }) : created
      return reply(200, { task })
    }),
    route('/intelligence/tasks/inspect', ['GET'], async (req, { ownerKey }) => {
      const url = new URL(req.url, 'http://localhost')
      const taskId = boundedText(url.searchParams.get('taskId'), 'taskId')
      return reply(200, { task: await tasks.inspect(taskId, { ownerKey }) })
    }),
    ...['pause', 'resume', 'cancel', 'checkpoint'].map(action => route(`/intelligence/tasks/${action}`, ['POST'], async (req, { ownerKey }) => {
      const body = await bodyOf(req)
      const taskId = taskIdOf(body)
      const options = { ownerKey }
      if (action === 'resume') {
        if (body.input !== undefined) options.input = body.input
        if (body.repositoryState !== undefined) options.repositoryState = body.repositoryState
      }
      const result = await tasks[action](taskId, options)
      return reply(200, action === 'checkpoint' ? { checkpoint: result } : { task: result })
    })),
    route('/intelligence/tasks/artifacts', ['GET'], async (req, { ownerKey }) => {
      const url = new URL(req.url, 'http://localhost')
      const rawTaskId = url.searchParams.get('taskId')
      if (rawTaskId !== null) {
        const taskId = boundedText(rawTaskId, 'taskId')
        const task = await tasks.inspect(taskId, { ownerKey })
        return reply(200, { artifacts: artifactRefs(task, task.taskId) })
      }
      const limit = limitOf(url)
      const listed = await tasks.list({ ownerKey, limit })
      const artifacts = listed.flatMap(task => artifactRefs(task, task.taskId))
      return reply(200, { artifacts })
    }),
    route('/intelligence/memory', ['GET'], async (req, { ownerKey, projectKey }) => {
      const url = new URL(req.url, 'http://localhost')
      const layer = boundedText(url.searchParams.get('layer') ?? 'personal', 'layer', 32)
      const query = boundedText(url.searchParams.get('query'), 'query', MAX_QUERY_LENGTH)
      const limit = limitOf(url)
      const taskId = optionalId(url.searchParams.get('taskId'), 'taskId')
      const sessionId = optionalId(url.searchParams.get('sessionId'), 'sessionId')
      const knowledge = memory?.memoryKnowledge ?? memory
      const search = typeof knowledge?.search === 'function' ? knowledge.search :
        typeof knowledge?.recall === 'function' ? knowledge.recall : null
      if (!search) return reply(200, { available: false, status: 'unavailable', records: [] })
      const request = {
        layer,
        query,
        owner: ownerKey,
        projectKey: layer === 'personal' ? null : projectKey,
        limit,
      }
      if (taskId) request.taskId = taskId
      if (sessionId) request.sessionId = sessionId
      const result = await search.call(knowledge, request)
      const records = Array.isArray(result) ? [...result] : result?.records ?? result?.results ?? []
      return reply(200, {
        available: true,
        records,
        mode: result?.mode ?? null,
        fallback: result?.fallback === true,
      })
    }),
    ...['update', 'delete'].map(action => route(`/intelligence/memory/${action}`, ['POST'], async (req, identity) => {
      const body = await bodyOf(req)
      const request = memoryMutationRequest(body, identity, action === 'update')
      const knowledge = memory?.memoryKnowledge ?? memory
      const operation = action === 'update' ? knowledge?.update : knowledge?.remove
      if (typeof operation !== 'function') {
        return reply(503, { available: false, status: 'unavailable', error: 'Memory knowledge unavailable' })
      }
      const result = await operation.call(knowledge, request)
      if (action === 'update') return reply(200, { record: result })
      if (result?.deleted !== true) throw new Error('Memory deletion was not confirmed')
      return reply(200, { deleted: true })
    })),
    route('/intelligence/settings', ['GET'], async (_req, identity) => {
      const injected = typeof settings === 'function' ? await settings(identity) : settings
      return reply(200, settingsSummary(injected))
    }),
    route('/intelligence/diagnostics', ['GET'], async (req, { ownerKey, projectKey }) => {
      const url = new URL(req.url, 'http://localhost')
      const taskId = boundedText(url.searchParams.get('taskId'), 'taskId')
      const task = await tasks.inspect(taskId, { ownerKey })
      let value
      if (typeof diagnostics === 'function') value = await diagnostics({ taskId, ownerKey, projectKey, task })
      else if (typeof diagnostics?.getTaskDiagnostics === 'function') {
        value = await diagnostics.getTaskDiagnostics(taskId, { ownerKey, projectKey })
      }
      if (value === undefined) value = diagnosticFallback(task)
      return reply(200, { diagnostics: value })
    }),
  ]

  const offs = []
  try {
    for (const definition of routes) offs.push(webServer.register(definition))
  } catch (error) {
    for (const off of offs.reverse()) {
      try {
        const result = typeof off === 'function' ? off() : null
        if (result && typeof result.then === 'function') result.catch(() => {})
      } catch {}
    }
    throw error
  }

  let disposal
  return () => {
    disposal ??= (async () => {
      const results = await Promise.allSettled(offs.map(off => Promise.resolve().then(() => {
        if (typeof off === 'function') return off()
      })))
      if (results.some(result => result.status === 'rejected')) throw new Error('Could not dispose task routes')
    })()
    return disposal
  }
}
