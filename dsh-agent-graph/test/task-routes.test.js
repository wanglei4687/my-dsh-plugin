import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTaskRoutes } from '../task-routes.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { fixture } from './helpers.js'

function graphError(code) {
  return Object.assign(new Error(`private ${code} canary`), { code })
}

function taskFixture() {
  const records = new Map()
  const calls = []
  let nextId = 1

  function owned(taskId, ownerKey) {
    const task = records.get(taskId)
    if (!task || task.ownerKey !== ownerKey) throw graphError('task-not-found')
    return task
  }

  function project(task) {
    return {
      schemaVersion: 1,
      ...task,
      progress: { total: 1, finished: task.status === 'COMPLETED' ? 1 : 0, ratio: 0, counts: {} },
      resources: { tokens: 10, status: 'within', warnings: [], exceeded: [] },
      nodes: [{ nodeId: 'work', nodeRunId: `${task.taskId}-node`, status: task.executionStatus, failure: null }],
      attempts: task.status === 'READY' ? [] : [{ status: 'RUNNING', privatePrompt: task.objective.text }],
      failure: null,
    }
  }

  return {
    calls,
    async create(request) {
      calls.push(['create', request])
      const task = {
        taskId: `task-${nextId++}`,
        parentTaskId: request.parentTaskId,
        rootTaskId: null,
        ownerKey: request.ownerKey,
        projectKey: request.projectKey,
        objective: { text: request.objective },
        status: 'READY',
        executionStatus: 'PENDING',
        verificationStatus: 'NOT_APPLICABLE',
        repairCount: 0,
        revision: 1,
        artifacts: [],
        createdAt: 1,
        updatedAt: 1,
      }
      task.rootTaskId = task.taskId
      records.set(task.taskId, task)
      return project(task)
    },
    async start(taskId, options) {
      calls.push(['start', taskId, options])
      const task = owned(taskId, options.ownerKey)
      task.status = 'RUNNING'
      task.executionStatus = 'RUNNING'
      task.artifacts = [{ nodeId: 'work', artifactId: `artifact-${taskId}` }]
      return project(task)
    },
    list({ ownerKey, parentTaskId = null, limit = 50 }) {
      calls.push(['list', { ownerKey, parentTaskId, limit }])
      return [...records.values()]
        .filter(task => task.ownerKey === ownerKey && (parentTaskId === null || task.parentTaskId === parentTaskId))
        .slice(0, limit)
        .map(project)
    },
    inspect(taskId, { ownerKey }) {
      calls.push(['inspect', taskId, { ownerKey }])
      return project(owned(taskId, ownerKey))
    },
    async pause(taskId, options) {
      calls.push(['pause', taskId, options])
      const task = owned(taskId, options.ownerKey)
      task.status = 'PAUSED'
      task.executionStatus = 'PAUSED'
      return project(task)
    },
    async resume(taskId, options) {
      calls.push(['resume', taskId, options])
      const task = owned(taskId, options.ownerKey)
      task.status = 'RUNNING'
      task.executionStatus = 'RUNNING'
      return project(task)
    },
    async cancel(taskId, options) {
      calls.push(['cancel', taskId, options])
      const task = owned(taskId, options.ownerKey)
      task.status = 'CANCELLED'
      task.executionStatus = 'CANCELLED'
      return project(task)
    },
    checkpoint(taskId, options) {
      calls.push(['checkpoint', taskId, options])
      const task = owned(taskId, options.ownerKey)
      task.revision++
      return { checkpointId: `checkpoint-${task.revision}`, taskId, revision: task.revision }
    },
  }
}

function hostFixture() {
  const routes = []
  return {
    routes,
    webServer: {
      register(route) {
        routes.push(route)
        return () => {
          const index = routes.indexOf(route)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    },
    async request(path, { method = 'GET', body, kind = 'owner', headers } = {}) {
      const url = new URL(path, 'http://localhost')
      const route = routes.find(candidate => candidate.path === url.pathname)
      if (!route) return Response.json({ error: 'missing route' }, { status: 404 })
      const init = { method, headers }
      if (body !== undefined) {
        init.body = typeof body === 'string' ? body : JSON.stringify(body)
        init.headers = { 'content-type': 'application/json', ...headers }
      }
      return route.resource(new Request(url, init), { principal: { kind } })
    },
  }
}

function register(host, tasks, options = {}) {
  return registerTaskRoutes({ webServer: host.webServer }, {
    tasks,
    resolveOwnerKey: peer => peer.principal.kind === 'owner' ? 'trusted-owner' : 'guest-owner',
    resolveProjectKey: () => 'trusted-project',
    ...options,
  })
}

function cached(response) {
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return response
}

test('owner API runs task controls and exposes bounded artifact, memory, settings and diagnostics views', async t => {
  const host = hostFixture()
  const tasks = taskFixture()
  const memoryCalls = []
  const dispose = register(host, tasks, {
    memory: {
      async search(request) {
        memoryCalls.push(request)
        return [{ id: 'memory-1', content: 'owner result' }]
      },
    },
    settings: {
      settings: { theme: 'dark', preferredModel: 'local-model' },
      capabilities: { tasks: true, memory: true },
    },
  })
  t.after(dispose)

  assert.equal(host.routes.length, 24)
  assert.ok(host.routes.every(route => route.kind === 'exact' && route.auth === 'required'))

  const createdResponse = cached(await host.request('/intelligence/tasks', {
    method: 'POST',
    body: {
      objective: 'raw private objective canary',
      ownerKey: 'forged-owner',
      projectKey: 'forged-project',
      start: true,
      steps: [{ id: 'work', objective: 'private step', type: 'tool', action: 'task.answer' }],
    },
  }))
  assert.equal(createdResponse.status, 200)
  const created = (await createdResponse.json()).task
  assert.equal(created.status, 'RUNNING')
  assert.equal(created.ownerKey, 'trusted-owner')
  assert.equal(created.projectKey, 'trusted-project')
  assert.equal(tasks.calls[0][1].ownerKey, 'trusted-owner')
  assert.equal(tasks.calls[0][1].projectKey, 'trusted-project')
  assert.equal(tasks.calls[0][1].start, undefined)

  const listedResponse = cached(await host.request('/intelligence/tasks?limit=100&ownerKey=forged-owner'))
  const listedText = await listedResponse.text()
  const listed = JSON.parse(listedText)
  assert.equal(listed.tasks.length, 1)
  assert.equal(listed.tasks[0].taskId, created.taskId)
  assert.doesNotMatch(listedText, /raw private objective|private step|forged-owner/)
  assert.equal(listed.tasks[0].objective, undefined)
  assert.equal(listed.tasks[0].inputs, undefined)
  assert.equal(listed.tasks[0].plan, undefined)

  const inspected = cached(await host.request(`/intelligence/tasks/inspect?taskId=${created.taskId}&ownerKey=forged-owner`))
  assert.equal(inspected.status, 200)
  assert.equal((await inspected.json()).task.objective.text, 'raw private objective canary')

  const paused = cached(await host.request('/intelligence/tasks/pause', {
    method: 'POST', body: { taskId: created.taskId, ownerKey: 'forged-owner' },
  }))
  assert.equal((await paused.json()).task.status, 'PAUSED')
  const resumed = cached(await host.request('/intelligence/tasks/resume', {
    method: 'POST',
    body: {
      taskId: created.taskId,
      ownerKey: 'forged-owner',
      input: { revision: 2 },
      repositoryState: { head: 'abc123' },
    },
  }))
  assert.equal(resumed.status, 200)
  const resumeCall = tasks.calls.find(call => call[0] === 'resume')
  assert.deepEqual(resumeCall[2], {
    ownerKey: 'trusted-owner', input: { revision: 2 }, repositoryState: { head: 'abc123' },
  })
  const checkpoint = cached(await host.request('/intelligence/tasks/checkpoint', {
    method: 'POST', body: { taskId: created.taskId },
  }))
  assert.equal((await checkpoint.json()).checkpoint.revision, 2)
  const cancelled = cached(await host.request('/intelligence/tasks/cancel', {
    method: 'POST', body: { taskId: created.taskId },
  }))
  assert.equal((await cancelled.json()).task.status, 'CANCELLED')

  const artifacts = cached(await host.request(`/intelligence/tasks/artifacts?taskId=${created.taskId}`))
  assert.deepEqual((await artifacts.json()).artifacts, [{
    taskId: created.taskId, nodeId: 'work', artifactId: `artifact-${created.taskId}`,
  }])
  const allArtifacts = cached(await host.request('/intelligence/tasks/artifacts?limit=1'))
  assert.equal((await allArtifacts.json()).artifacts.length, 1)
  assert.equal(tasks.calls.at(-1)[1].limit, 1)

  const memory = cached(await host.request('/intelligence/memory?layer=project&query=release%20plan&limit=5&ownerKey=forged-owner'))
  assert.equal(memory.status, 200)
  assert.deepEqual((await memory.json()).records, [{ id: 'memory-1', content: 'owner result' }])
  assert.deepEqual(memoryCalls, [{
    layer: 'project', query: 'release plan', owner: 'trusted-owner', projectKey: 'trusted-project', limit: 5,
  }])

  const settings = cached(await host.request('/intelligence/settings'))
  assert.deepEqual(await settings.json(), {
    settings: { theme: 'dark', preferredModel: 'local-model' },
    capabilities: { tasks: true, memory: true },
  })
  const diagnostics = cached(await host.request(`/intelligence/diagnostics?taskId=${created.taskId}`))
  const diagnosticText = await diagnostics.text()
  const diagnostic = JSON.parse(diagnosticText).diagnostics
  assert.equal(diagnostic.taskId, created.taskId)
  assert.deepEqual(diagnostic.attempts, { total: 1, statuses: { RUNNING: 1 } })
  assert.doesNotMatch(diagnosticText, /raw private objective|privatePrompt|forged-owner/)
})

test('real TaskKernel create-start-inspect-pause-resume-checkpoint-cancel flows through HTTP routes', async t => {
  let firstStarted
  let releaseFirst
  const started = new Promise(resolve => { firstStarted = resolve })
  const release = new Promise(resolve => { releaseFirst = resolve })
  const calls = []
  const operations = new Map([['task.answer', {
    readOnly: true,
    sideEffect: false,
    async execute({ node }) {
      calls.push(node.id)
      if (node.id === 'first') {
        firstStarted()
        await release
      }
      return { status: 'SUCCEEDED', structured: { node: node.id } }
    },
  }]])
  const graph = fixture({ operations })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  const host = hostFixture()
  const dispose = register(host, tasks)
  t.after(() => tasks.close())
  t.after(dispose)

  const starting = host.request('/intelligence/tasks', {
    method: 'POST',
    body: {
      objective: 'real private objective',
      start: true,
      steps: [
        { id: 'first', objective: 'Complete first step', type: 'tool', action: 'task.answer' },
        { id: 'second', objective: 'Complete second step', type: 'tool', action: 'task.answer' },
      ],
    },
  })
  await started
  const runningList = cached(await host.request('/intelligence/tasks?ownerKey=forged-owner'))
  const runningText = await runningList.text()
  assert.doesNotMatch(runningText, /real private objective|Complete first step/)
  assert.equal(runningList.status, 200, runningText)
  assert.equal(JSON.parse(runningText).tasks.length, 1, runningText)
  const taskId = JSON.parse(runningText).tasks[0].taskId

  const pausing = host.request('/intelligence/tasks/pause', { method: 'POST', body: { taskId } })
  releaseFirst()
  const [startedResponse, pausedResponse] = await Promise.all([starting, pausing])
  assert.equal(startedResponse.status, 200)
  assert.equal(pausedResponse.status, 200)
  assert.equal((await pausedResponse.json()).task.status, 'PAUSED')
  assert.deepEqual(calls, ['first'])

  const inspected = cached(await host.request(`/intelligence/tasks/inspect?taskId=${taskId}`))
  assert.equal((await inspected.json()).task.status, 'PAUSED')
  const resumed = cached(await host.request('/intelligence/tasks/resume', {
    method: 'POST', body: { taskId, input: { source: 'owner' } },
  }))
  assert.equal(resumed.status, 200)
  assert.equal((await resumed.json()).task.status, 'COMPLETED')
  assert.deepEqual(calls, ['first', 'second'])

  const checkpoint = cached(await host.request('/intelligence/tasks/checkpoint', {
    method: 'POST', body: { taskId },
  }))
  assert.equal(checkpoint.status, 200)
  assert.equal((await checkpoint.json()).checkpoint.revision, 6)
  const cancellableResponse = cached(await host.request('/intelligence/tasks', {
    method: 'POST', body: { objective: 'cancel before execution' },
  }))
  const cancellableId = (await cancellableResponse.json()).task.taskId
  const cancelled = cached(await host.request('/intelligence/tasks/cancel', {
    method: 'POST', body: { taskId: cancellableId },
  }))
  assert.equal(cancelled.status, 200)
  assert.equal((await cancelled.json()).task.status, 'CANCELLED')
})

test('guest callers are rejected before every route and forged identities never reach dependencies', async t => {
  const host = hostFixture()
  const tasks = taskFixture()
  let resolutions = 0
  const dispose = register(host, tasks, {
    resolveOwnerKey: peer => {
      resolutions++
      return peer.principal.kind === 'owner' ? 'trusted-owner' : 'guest-owner'
    },
    memory: { search: () => [] },
    diagnostics: () => ({}),
  })
  t.after(dispose)

  const requests = [
    ['/intelligence/tasks', 'GET'],
    ['/intelligence/tasks', 'POST'],
    ['/intelligence/tasks/inspect?taskId=task-1', 'GET'],
    ['/intelligence/tasks/pause', 'POST'],
    ['/intelligence/tasks/resume', 'POST'],
    ['/intelligence/tasks/cancel', 'POST'],
    ['/intelligence/tasks/checkpoint', 'POST'],
    ['/intelligence/tasks/artifacts', 'GET'],
    ['/intelligence/memory?query=test', 'GET'],
    ['/intelligence/memory/update', 'POST'],
    ['/intelligence/memory/delete', 'POST'],
    ['/intelligence/settings', 'GET'],
    ['/intelligence/diagnostics?taskId=task-1', 'GET'],
  ]
  for (const [path, method] of requests) {
    const response = cached(await host.request(path, { method, body: method === 'POST' ? '{}' : undefined, kind: 'guest' }))
    assert.equal(response.status, 403, `${method} ${path}`)
  }
  assert.equal(resolutions, 0)
  assert.equal(tasks.calls.length, 0)

  const invalidIdentity = hostFixture()
  const disposeInvalid = registerTaskRoutes({ webServer: invalidIdentity.webServer }, {
    tasks, resolveOwnerKey: () => ({ ownerKey: 'not-a-string' }),
  })
  t.after(disposeInvalid)
  const response = cached(await invalidIdentity.request('/intelligence/tasks'))
  assert.equal(response.status, 403)
})

test('memory unavailable, recall fallback and injected diagnostics are explicit', async t => {
  const host = hostFixture()
  const tasks = taskFixture()
  const created = await tasks.create({ ownerKey: 'trusted-owner', projectKey: 'trusted-project', objective: 'detail' })
  const recallCalls = []
  const dispose = register(host, tasks, {
    memory: {
      async recall(request) {
        recallCalls.push(request)
        return { records: [{ id: 'record-1' }], mode: 'keyword', fallback: true }
      },
    },
    diagnostics: ({ taskId, ownerKey, projectKey, task }) => ({
      taskId, ownerKey, projectKey, status: task.status, source: 'observability',
    }),
  })
  t.after(dispose)

  const recalled = cached(await host.request('/intelligence/memory?query=decision'))
  assert.deepEqual(await recalled.json(), {
    available: true, records: [{ id: 'record-1' }], mode: 'keyword', fallback: true,
  })
  assert.equal(recallCalls[0].owner, 'trusted-owner')
  assert.equal(recallCalls[0].layer, 'personal')
  assert.equal(recallCalls[0].projectKey, null)
  const diagnostics = cached(await host.request(`/intelligence/diagnostics?taskId=${created.taskId}`))
  assert.deepEqual((await diagnostics.json()).diagnostics, {
    taskId: created.taskId, ownerKey: 'trusted-owner', projectKey: 'trusted-project', status: 'READY', source: 'observability',
  })
  const settings = cached(await host.request('/intelligence/settings'))
  assert.deepEqual(await settings.json(), { settings: {}, capabilities: [] })

  const unavailableHost = hostFixture()
  const disposeUnavailable = register(unavailableHost, taskFixture())
  t.after(disposeUnavailable)
  const unavailable = cached(await unavailableHost.request('/intelligence/memory?query=decision'))
  assert.deepEqual(await unavailable.json(), { available: false, status: 'unavailable', records: [] })
})

test('memory update and delete use trusted scopes and confirmed store results', async t => {
  const host = hostFixture()
  const updates = []
  const removals = []
  const knowledge = {
    async update(request) {
      updates.push(request)
      return { id: `version-${updates.length}`, supersedes: request.id, content: request.content ?? 'unchanged' }
    },
    async remove(request) {
      removals.push(request)
      return { deleted: true }
    },
  }
  const dispose = register(host, taskFixture(), { memory: { memoryKnowledge: knowledge } })
  t.after(dispose)

  const corrected = cached(await host.request('/intelligence/memory/update', {
    method: 'POST',
    body: {
      id: 'project-record', layer: 'project', content: 'corrected decision', tags: ['release', 'decision'],
      ownerKey: 'forged-owner', projectKey: 'forged-project',
    },
  }))
  assert.equal(corrected.status, 200)
  assert.deepEqual((await corrected.json()).record, {
    id: 'version-1', supersedes: 'project-record', content: 'corrected decision',
  })
  assert.deepEqual(updates[0], {
    id: 'project-record', layer: 'project', owner: 'trusted-owner', projectKey: 'trusted-project',
    content: 'corrected decision', tags: ['release', 'decision'],
  })
  assert.equal(Object.hasOwn(updates[0], 'ownerKey'), false)

  const personal = cached(await host.request('/intelligence/memory/update', {
    method: 'POST',
    body: { id: 'personal-record', layer: 'personal', content: 'global preference', projectKey: 'forged-project' },
  }))
  assert.equal(personal.status, 200)
  assert.equal(updates[1].owner, 'trusted-owner')
  assert.equal(updates[1].projectKey, null)

  const working = cached(await host.request('/intelligence/memory/update', {
    method: 'POST',
    body: { id: 'working-record', layer: 'working', content: 'session correction', sessionId: 'session-1' },
  }))
  assert.equal(working.status, 200)
  assert.deepEqual(updates[2], {
    id: 'working-record', layer: 'working', owner: 'trusted-owner', projectKey: 'trusted-project',
    sessionId: 'session-1', content: 'session correction',
  })

  const taskDeleted = cached(await host.request('/intelligence/memory/delete', {
    method: 'POST',
    body: {
      id: 'task-record', layer: 'task', taskId: 'task-1',
      ownerKey: 'forged-owner', projectKey: 'forged-project', content: 'ignored', tags: ['ignored'],
    },
  }))
  assert.equal(taskDeleted.status, 200)
  assert.deepEqual(await taskDeleted.json(), { deleted: true })
  assert.deepEqual(removals[0], {
    id: 'task-record', layer: 'task', owner: 'trusted-owner', projectKey: 'trusted-project', taskId: 'task-1',
  })

  const personalDeleted = cached(await host.request('/intelligence/memory/delete', {
    method: 'POST', body: { id: 'personal-record', layer: 'personal', projectKey: 'forged-project' },
  }))
  assert.equal(personalDeleted.status, 200)
  assert.equal(removals[1].projectKey, null)

  const callCounts = [updates.length, removals.length]
  for (const action of ['update', 'delete']) {
    const guest = cached(await host.request(`/intelligence/memory/${action}`, {
      method: 'POST', body: { id: 'guest-record', layer: 'personal' }, kind: 'guest',
    }))
    assert.equal(guest.status, 403)
  }
  assert.deepEqual([updates.length, removals.length], callCounts)
})

test('memory mutations expose unavailable, denial, not-found and invalid outcomes without false success', async t => {
  const unavailableHost = hostFixture()
  const disposeUnavailable = register(unavailableHost, taskFixture())
  t.after(disposeUnavailable)
  for (const action of ['update', 'delete']) {
    const response = cached(await unavailableHost.request(`/intelligence/memory/${action}`, {
      method: 'POST', body: { id: 'record-1', layer: 'personal' },
    }))
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), {
      available: false, status: 'unavailable', error: 'Memory knowledge unavailable',
    })
  }

  const host = hostFixture()
  const knowledge = {
    async update(request) {
      if (request.id === 'denied') throw graphError('ERR_MEMORY_KNOWLEDGE_DENIED')
      if (request.id === 'missing') throw graphError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND')
      return { id: request.id }
    },
    async remove(request) {
      if (request.id === 'denied') throw graphError('ERR_MEMORY_KNOWLEDGE_DENIED')
      if (request.id === 'missing') throw graphError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND')
      if (request.id === 'unconfirmed') return { deleted: false }
      return { deleted: true }
    },
  }
  const dispose = register(host, taskFixture(), { memory: knowledge })
  t.after(dispose)

  for (const action of ['update', 'delete']) {
    const denied = cached(await host.request(`/intelligence/memory/${action}`, {
      method: 'POST', body: { id: 'denied', layer: 'personal' },
    }))
    assert.equal(denied.status, 403)
    const deniedText = await denied.text()
    assert.deepEqual(JSON.parse(deniedText), { error: 'Access denied' })
    assert.doesNotMatch(deniedText, /canary|private/)
  }
  const missing = cached(await host.request('/intelligence/memory/delete', {
    method: 'POST', body: { id: 'missing', layer: 'personal' },
  }))
  assert.equal(missing.status, 404)
  const unconfirmed = cached(await host.request('/intelligence/memory/delete', {
    method: 'POST', body: { id: 'unconfirmed', layer: 'personal' },
  }))
  assert.equal(unconfirmed.status, 500)
  assert.deepEqual(await unconfirmed.json(), { error: 'Internal server error' })

  const invalidBodies = [
    { layer: 'personal' },
    { id: 'record-1', layer: 'personal', tags: 'not-an-array' },
    { id: 'record-1', layer: 'personal', tags: Array(65).fill('tag') },
    { id: 'record-1', layer: 'personal', content: 'x'.repeat(2049) },
    { id: 'x'.repeat(257), layer: 'personal' },
  ]
  for (const body of invalidBodies) {
    const response = cached(await host.request('/intelligence/memory/update', { method: 'POST', body }))
    assert.equal(response.status, 400)
  }
  const oversized = cached(await host.request('/intelligence/memory/update', {
    method: 'POST', body: 'x'.repeat(64 * 1024 + 1),
  }))
  assert.equal(oversized.status, 400)
  const method = cached(await host.request('/intelligence/memory/delete'))
  assert.equal(method.status, 405)
  assert.equal(method.headers.get('allow'), 'POST')
})

test('request bounds, methods and task errors use sanitized no-store responses', async t => {
  const host = hostFixture()
  const tasks = taskFixture()
  const created = await tasks.create({ ownerKey: 'trusted-owner', projectKey: 'trusted-project', objective: 'detail' })
  const originalInspect = tasks.inspect
  tasks.inspect = (taskId, options) => {
    if (taskId === 'conflict') throw graphError('invalid-task-transition')
    if (taskId === 'explode') throw new Error('raw provider secret canary')
    return originalInspect(taskId, options)
  }
  const dispose = register(host, tasks)
  t.after(dispose)

  const method = cached(await host.request('/intelligence/tasks', { method: 'PUT', body: '{}' }))
  assert.equal(method.status, 405)
  assert.equal(method.headers.get('allow'), 'GET, POST')
  for (const body of ['{', '[]', 'x'.repeat(64 * 1024 + 1)]) {
    const response = cached(await host.request('/intelligence/tasks', { method: 'POST', body }))
    assert.equal(response.status, 400)
  }
  for (const limit of ['0', '101', '-1', '1.5', '01']) {
    const response = cached(await host.request(`/intelligence/tasks?limit=${encodeURIComponent(limit)}`))
    assert.equal(response.status, 400, `limit=${limit}`)
  }
  const longId = cached(await host.request(`/intelligence/tasks/inspect?taskId=${'x'.repeat(257)}`))
  assert.equal(longId.status, 400)
  const missingId = cached(await host.request('/intelligence/tasks/inspect'))
  assert.equal(missingId.status, 400)
  const longQuery = cached(await host.request(`/intelligence/memory?query=${'x'.repeat(2049)}`))
  assert.equal(longQuery.status, 400)
  const invalidStart = cached(await host.request('/intelligence/tasks', {
    method: 'POST', body: { objective: 'valid', start: 'yes' },
  }))
  assert.equal(invalidStart.status, 400)
  const notFound = cached(await host.request('/intelligence/tasks/inspect?taskId=absent'))
  assert.equal(notFound.status, 404)
  const conflict = cached(await host.request('/intelligence/tasks/inspect?taskId=conflict'))
  assert.equal(conflict.status, 400)
  const unknown = cached(await host.request('/intelligence/tasks/inspect?taskId=explode'))
  assert.equal(unknown.status, 500)
  const unknownText = await unknown.text()
  assert.deepEqual(JSON.parse(unknownText), { error: 'Internal server error' })
  assert.doesNotMatch(unknownText, /raw provider secret canary/)
  const valid = cached(await host.request(`/intelligence/tasks/inspect?taskId=${created.taskId}`))
  assert.equal(valid.status, 200)
})

test('disposal waits for every route off, is idempotent and registration failure rolls back', async () => {
  const host = hostFixture()
  const tasks = taskFixture()
  const offs = []
  const releases = []
  host.webServer.register = route => {
    host.routes.push(route)
    return () => {
      offs.push(route.path)
      return new Promise(resolve => releases.push(() => {
        const index = host.routes.indexOf(route)
        if (index >= 0) host.routes.splice(index, 1)
        resolve()
      }))
    }
  }
  const dispose = register(host, tasks)
  const first = dispose()
  const second = dispose()
  assert.equal(first, second)
  await Promise.resolve()
  assert.equal(offs.length, 24)
  assert.equal(new Set(offs).size, 24)
  while (releases.length) releases.shift()()
  await first
  await second
  assert.equal(host.routes.length, 0)
  await dispose()
  assert.equal(offs.length, 24)

  const rollback = []
  let count = 0
  const failingServer = {
    register(route) {
      count++
      if (count === 4) throw new Error('registration failed')
      return () => rollback.push(route.path)
    },
  }
  assert.throws(() => registerTaskRoutes({ webServer: failingServer }, {
    tasks, resolveOwnerKey: () => 'trusted-owner',
  }), /registration failed/)
  assert.deepEqual(rollback, [
    '/intelligence/tasks/start',
    '/intelligence/tasks/inspect',
    '/intelligence/tasks',
  ])
})

test('disposal awaits all offs even when one off fails', async () => {
  const host = hostFixture()
  let registrations = 0
  let finished = 0
  host.webServer.register = route => {
    host.routes.push(route)
    registrations++
    return async () => {
      await Promise.resolve()
      finished++
      if (route.path === '/intelligence/tasks/pause') throw new Error('off failed')
    }
  }
  const dispose = register(host, taskFixture())
  await assert.rejects(dispose(), /Could not dispose task routes/)
  assert.equal(finished, 24)
  await assert.rejects(dispose(), /Could not dispose task routes/)
  assert.equal(finished, 24)
})


test('Memory authorization capability absence degrades to explicit unavailable responses', async t => {
  const host = hostFixture()
  const unavailable = Object.assign(new Error('authorization unavailable'), { code: 'ERR_MEMORY_KNOWLEDGE_AUTH_UNAVAILABLE' })
  const dispose = register(host, taskFixture(), {
    memory: {
      search: () => { throw unavailable },
      update: () => { throw unavailable },
    },
  })
  t.after(dispose)
  const searched = await host.request('/intelligence/memory?query=decision')
  assert.equal(searched.status, 200)
  assert.deepEqual(await searched.json(), { available: false, status: 'unavailable', records: [] })
  const updated = await host.request('/intelligence/memory/update', {
    method: 'POST', body: { id: 'record-1', layer: 'personal' },
  })
  assert.equal(updated.status, 503)
  assert.deepEqual(await updated.json(), { available: false, status: 'unavailable', error: 'Memory knowledge unavailable' })
})
