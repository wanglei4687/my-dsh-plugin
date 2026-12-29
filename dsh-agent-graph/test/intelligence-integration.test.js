import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createAgentGraphHostComposition } from '../index.js'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { createExecutionPlan } from '../core/planning.js'
import { verifyAcceptance } from '../core/verification.js'
import { registerTaskRoutes } from '../task-routes.js'
import { createKnowledgeService } from '../../dsh-memory/knowledge-service.mjs'
import { openStore } from '../../dsh-memory/storage-sqlite.js'
import { buildContextBundle } from '../../dsh-context/bundle.js'
import {
  createArtifactRetrievalSource,
  createMemoryRetrievalSource,
  createRetrieval,
  createTaskRetrievalSource,
} from '../../dsh-context/retrieval.js'
import { fixture } from './helpers.js'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const CLI = join(ROOT, 'scripts', 'intelligence.mjs')
const OWNER = 'owner-a'
const PROJECT = 'project-a'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function temporaryDirectory(t, prefix = 'dsh-r4-connected-') {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function temporaryDatabase(t, prefix) {
  return join(temporaryDirectory(t, prefix), 'tasks.db')
}

function managed({ path = ':memory:', operations = new Map(), authorize = () => true, authorizeTask = () => true, verify, artifactContext } = {}) {
  const graph = fixture({ store: createGraphStore({ path }), operations, authorize, artifactContext })
  const tasks = createTaskKernel({
    runtime: graph.runtime,
    store: graph.store,
    authorize: authorizeTask,
    ...(verify ? { verify } : {}),
  })
  return { ...graph, tasks }
}

function ownerHost() {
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
    async request(path, { method = 'GET', body, kind = 'owner', id = OWNER } = {}) {
      const url = new URL(path, 'http://localhost')
      const route = routes.find(candidate => candidate.path === url.pathname)
      assert.ok(route, `${method} ${url.pathname}`)
      const init = { method }
      if (body !== undefined) {
        init.headers = { 'content-type': 'application/json' }
        init.body = JSON.stringify(body)
      }
      const response = await route.resource(new Request(url, init), { principal: { kind, id } })
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return response
    },
  }
}

function ownerRoutes(tasks) {
  const host = ownerHost()
  const dispose = registerTaskRoutes({ webServer: host.webServer }, {
    tasks,
    resolveOwnerKey: peer => peer.principal.id,
    resolveProjectKey: () => PROJECT,
  })
  return { host, dispose }
}

async function responseJson(response, status = 200) {
  if (response.status !== status) assert.equal(response.status, status, await response.text())
  return response.json()
}

function hostComposition({
  path,
  operations = new Map(),
  activate,
  select,
  authorize = () => true,
  authorizeTask = () => true,
  modelPlanning = false,
  ownerRoutes: routesEnabled = false,
  memoryKnowledge,
  contextIntelligence,
  emit,
} = {}) {
  const host = routesEnabled ? ownerHost() : null
  const parent = { id: 'parent', session: { id: 'session-parent' } }
  const activations = []
  let sequence = 0
  const ctx = {
    get(name) {
      if (name === 'memoryKnowledge') return memoryKnowledge
      if (name === 'contextIntelligence') return contextIntelligence
      return undefined
    },
    tools: {
      get: name => name === 'select_subagent_model' && select ? {
        execute: (args, exec) => select(args, exec),
      } : undefined,
    },
    subagents: {
      async startActivation(spec) {
        activations.push(spec)
        if (activate) return activate(spec)
        return {
          childId: `child-${++sequence}`,
          result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }] }),
          async dispose() {},
        }
      },
    },
    ...(host ? { webServer: host.webServer } : {}),
  }
  const composition = createAgentGraphHostComposition({
    ctx,
    config: { enabled: true, databasePath: path, modelPlanning, ownerRoutes: routesEnabled },
    trusted: {
      authorize,
      authorizeTask,
      resolveParent: () => parent,
      resolveExecution: () => ({ agent: parent }),
      resolveOwnerKey: peer => peer.principal.id,
      resolveProjectKey: () => PROJECT,
      operations,
      memoryKnowledge,
      emit,
      ...(select ? {} : { fallbackRoute: () => ({
        adapter: 'host',
        route: { provider: 'local', model: 'local' },
        locality: 'local',
      }) }),
    },
  })
  return { ...composition, activations, host, parent }
}

function answerRequest(extra = {}) {
  return {
    ownerKey: OWNER,
    projectKey: PROJECT,
    objective: 'Produce the connected answer',
    steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
    ...extra,
  }
}

function failedCriterion(criterion) {
  return {
    criterionId: criterion.id,
    nodeId: criterion.nodeId ?? null,
    required: criterion.required !== false,
    status: 'FAIL',
    failure: { category: 'fixture-verification', retryable: false },
  }
}

test('Workflow A: owner create/start/verify/result and reopen preserve stable identity and legal actions', async t => {
  const path = temporaryDatabase(t, 'dsh-r4-a-')
  let executions = 0
  const make = () => hostComposition({
    path,
    ownerRoutes: true,
    operations: new Map([['task.answer', {
      readOnly: true,
      sideEffect: false,
      execute: () => { executions++; return { status: 'SUCCEEDED', structured: { answer: 42 } } },
    }]]),
  })
  const first = make()
  t.after(() => first.dispose())
  const createdResponse = await first.host.request('/intelligence/tasks', {
    method: 'POST',
    body: {
      ...answerRequest({
        ownerKey: 'forged-owner',
        projectKey: 'forged-project',
        acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
      }),
      start: false,
    },
  })
  const created = (await responseJson(createdResponse)).task
  assert.equal(created.ownerKey, OWNER)
  assert.equal(created.projectKey, PROJECT)
  assert.equal(created.status, 'READY')
  assert.equal(created.availableActions.start, true)
  assert.equal(created.availableActions.reverify, false)

  const started = (await responseJson(await first.host.request('/intelligence/tasks/start', {
    method: 'POST', body: { taskId: created.taskId },
  }))).task
  assert.equal(started.taskId, created.taskId)
  assert.equal(started.status, 'COMPLETED')
  assert.equal(started.verificationStatus, 'PASS')
  assert.equal(started.availableActions.start, false)
  assert.equal(started.availableActions.reverify, true)
  assert.equal(started.availableActions.restart, true)
  const identity = {
    taskId: started.taskId,
    nodeRunId: started.nodes[0].nodeRunId,
    attemptId: started.attempts[0].attemptId,
  }
  const reverified = (await responseJson(await first.host.request('/intelligence/tasks/reverify', {
    method: 'POST', body: { taskId: created.taskId },
  }))).task
  assert.equal(reverified.status, 'COMPLETED')
  assert.equal(reverified.attempts.length, 1)
  assert.equal(executions, 1)
  const page = (await responseJson(await first.host.request(
    `/intelligence/tasks/result?taskId=${created.taskId}&nodeId=execute&offset=0&limit=100`,
  ))).result
  assert.deepEqual(JSON.parse(page.serializedPage), { answer: 42 })
  assert.equal(page.nextOffset, null)
  assert.equal(page.text, undefined)
  await first.dispose()

  const second = make()
  t.after(() => second.dispose())
  const reopened = (await responseJson(await second.host.request(
    `/intelligence/tasks/inspect?taskId=${created.taskId}`,
  ))).task
  assert.deepEqual({
    taskId: reopened.taskId,
    nodeRunId: reopened.nodes[0].nodeRunId,
    attemptId: reopened.attempts[0].attemptId,
  }, identity)
  assert.equal(reopened.status, 'COMPLETED')
  assert.equal(reopened.verificationStatus, 'PASS')
  assert.equal(reopened.availableActions.start, false)
  assert.equal(reopened.availableActions.reverify, true)
  assert.equal(executions, 1)
})

test('Workflow B: Unicode research DAG renders two realistic independent handoffs exactly once into synthesis', async t => {
  const path = temporaryDatabase(t, 'dsh-r4-b-')
  const primary = `PRIMARY-🙂-${'甲'.repeat(260)}`
  const alternative = `ALTERNATIVE-界-${'🙂'.repeat(190)}`
  assert.ok(Buffer.byteLength(primary, 'utf8') >= 750 && Buffer.byteLength(primary, 'utf8') <= 900)
  assert.ok(Buffer.byteLength(alternative, 'utf8') >= 750 && Buffer.byteLength(alternative, 'utf8') <= 900)
  let disposals = 0
  const current = hostComposition({
    path,
    async activate(spec) {
      const text = spec.label === 'research-primary' ? primary :
        spec.label === 'research-alternative' ? alternative :
          spec.label === 'synthesize' ? 'SYNTHESIS-最终🙂' : ''
      assert.ok(text, spec.label)
      return {
        childId: `child-${spec.label}`,
        result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text }] }),
        async dispose() { disposals++ },
      }
    },
  })
  t.after(() => current.dispose())
  const result = await current.tasks.run({
    ownerKey: OWNER,
    projectKey: PROJECT,
    objective: 'Research Unicode cache behavior, compare independent evidence, and synthesize conclusions',
    inputs: { question: '保留原始研究问题🙂' },
    sessionId: 'session-parent',
    policy: { maxConcurrency: 2 },
  })
  assert.equal(result.status, 'COMPLETED', JSON.stringify(result.failure))
  assert.equal(result.plan.strategy, 'DAG')
  assert.equal(result.finalOutput.content, 'SYNTHESIS-最终🙂')
  assert.deepEqual(current.activations.map(activation => activation.label).sort(), [
    'research-alternative', 'research-primary', 'synthesize',
  ])
  assert.equal(disposals, 3)
  const prompts = Object.fromEntries(current.activations.map(activation => [activation.label, activation.prompt[0].text]))
  for (const id of ['research-primary', 'research-alternative']) {
    assert.match(prompts[id], /保留原始研究问题🙂/)
    assert.match(prompts[id], /Research Unicode cache behavior/)
  }
  for (const evidence of [primary, alternative]) {
    assert.equal(prompts.synthesize.split(evidence).length - 1, 1)
  }
  assert.doesNotMatch(prompts['research-primary'], new RegExp(alternative))
  assert.doesNotMatch(prompts['research-alternative'], new RegExp(primary))
})

test('Workflow C: answers 1, 2 and 3 complete after two repairs and preserve accepted revisions after reopen', async t => {
  const path = temporaryDatabase(t, 'dsh-r4-c-')
  let answer = 0
  let executions = 0
  const make = () => managed({
    path,
    operations: new Map([['task.answer', {
      readOnly: true,
      sideEffect: false,
      safety: 'deterministic',
      execute: () => { executions++; return { status: 'SUCCEEDED', structured: { answer: ++answer } } },
    }]]),
  })
  const request = answerRequest({
    policy: { maxReplans: 2, maxRetries: 2, maxAttempts: 10 },
    budget: { maxRepairs: 2 },
    acceptanceCriteria: [{ id: 'answer', description: 'Answer is three', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 3 }],
  })
  let current = make()
  const completed = await current.tasks.run(request)
  const taskId = completed.taskId
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.verificationStatus, 'PASS')
  assert.deepEqual(current.store.getAttempts(taskId).map(attempt => attempt.result.structured.answer), [1, 2, 3])
  assert.deepEqual(completed.attempts.map(attempt => attempt.attemptNumber), [1, 2, 3])
  assert.deepEqual(completed.attempts.map(attempt => attempt.result?.outcome), ['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED'])
  assert.equal(completed.outputs.execute.answer, 3)
  assert.equal(completed.repairCount, 2)
  assert.equal(completed.definition.revision, 3)
  assert.equal(completed.plan.definition.revision, 3)
  assert.equal(completed.attempts.length, 3)
  assert.equal(executions, 3)
  await current.tasks.close()

  current = make()
  t.after(() => current.tasks.close())
  const reopened = current.tasks.inspect(taskId, { ownerKey: OWNER })
  assert.equal(reopened.taskId, taskId)
  assert.equal(reopened.status, 'COMPLETED')
  assert.equal(reopened.verificationStatus, 'PASS')
  assert.equal(reopened.outputs.execute.answer, 3)
  assert.equal(reopened.repairCount, 2)
  assert.equal(reopened.definition.revision, 3)
  assert.equal(reopened.plan.definition.revision, 3)
  assert.equal(executions, 3)
})

test('Workflow D: connected operation safety matrix enforces invocation counts and legacy fail-closed repair', async t => {
  const retryCases = [
    ['pure', { readOnly: true, sideEffect: false, safety: 'pure' }, 2],
    ['read_only', { readOnly: true, sideEffect: false, safety: 'read_only' }, 2],
    ['deterministic', { readOnly: true, sideEffect: false, safety: 'deterministic' }, 2],
    ['idempotent', { readOnly: false, sideEffect: true, safety: 'idempotent' }, 2],
    ['reversible', { readOnly: false, sideEffect: true, safety: 'reversible' }, 1],
    ['side_effecting', { readOnly: false, sideEffect: true, safety: 'side_effecting' }, 1],
    ['irreversible', { readOnly: false, sideEffect: true, safety: 'irreversible' }, 1],
    ['unknown', { readOnly: false, sideEffect: true, safety: 'unknown' }, 1],
    ['conflicting declarations', { readOnly: false, sideEffect: true, safety: 'idempotent', replaySafety: 'irreversible' }, 1],
    ['undeclared side effect', { readOnly: false, sideEffect: true }, 1],
  ]
  for (const [name, declaration, expectedCalls] of retryCases) {
    await t.test(`retry: ${name}`, async () => {
      const calls = []
      const current = managed({ operations: new Map([['task.answer', {
        ...declaration,
        execute: input => {
          calls.push(input)
          return calls.length === 1
            ? { status: 'FAILED', failure: { category: 'fixture-retry', retryable: true } }
            : { status: 'SUCCEEDED', structured: { answer: 42 } }
        },
      }]]) })
      t.after(() => current.tasks.close())
      const result = await current.tasks.run(answerRequest({
        steps: [{ id: 'execute', objective: 'Invoke once safely', type: 'tool', action: 'task.answer', access: 'write', resources: ['external:write'] }],
        policy: { maxRetries: 1, maxAttempts: 3 },
      }))
      assert.equal(calls.length, expectedCalls)
      assert.equal(result.attempts.length, expectedCalls)
      if (expectedCalls === 2) {
        assert.equal(result.status, 'COMPLETED')
        assert.equal(result.outputs.execute.answer, 42)
        assert.equal(calls.every(call => call.operationKey === calls[0].operationKey), true)
        assert.equal(calls.every(call => Boolean(call.idempotencyKey) === (declaration.safety === 'idempotent')), true)
      } else {
        assert.equal(result.status, 'FAILED')
        assert.equal(result.nodes[0].failure.category, 'unsafe-operation-retry')
      }
    })
  }

  const repairCases = [
    ['deterministic', { readOnly: true, sideEffect: false, safety: 'deterministic' }, 2, 'COMPLETED'],
    ['idempotent reuse', { readOnly: false, sideEffect: true, safety: 'idempotent' }, 1, 'COMPLETED'],
    ['reversible', { readOnly: false, sideEffect: true, safety: 'reversible' }, 1, 'BLOCKED'],
    ['side_effecting', { readOnly: false, sideEffect: true, safety: 'side_effecting' }, 1, 'BLOCKED'],
    ['irreversible', { readOnly: false, sideEffect: true, safety: 'irreversible' }, 1, 'BLOCKED'],
    ['unknown', { readOnly: false, sideEffect: true, safety: 'unknown' }, 1, 'BLOCKED'],
    ['conflicting declarations', { readOnly: false, sideEffect: true, safety: 'idempotent', replaySafety: 'irreversible' }, 1, 'BLOCKED'],
  ]
  for (const [name, declaration, expectedCalls, expectedStatus] of repairCases) {
    await t.test(`successful-result repair: ${name}`, async () => {
      let calls = 0
      let verificationRound = 0
      const current = managed({
        operations: new Map([['task.answer', {
          ...declaration,
          execute: () => { calls++; return { status: 'SUCCEEDED', structured: { answer: 42 }, usage: { total: 10 } } },
        }]]),
        verify: async (criteria, context) => verificationRound++ === 0
          ? criteria.map(failedCriterion)
          : verifyAcceptance(criteria, context),
      })
      t.after(() => current.tasks.close())
      const result = await current.tasks.run(answerRequest({
        steps: [{ id: 'execute', objective: 'Invoke and verify safely', type: 'tool', action: 'task.answer', access: 'write', resources: ['external:write'] }],
        policy: { maxReplans: 1, maxRetries: 2, maxAttempts: 4 },
        budget: { maxRepairs: 1 },
        acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
      }))
      assert.equal(calls, expectedCalls)
      assert.equal(result.status, expectedStatus, JSON.stringify(result.failure))
      assert.equal(result.attempts.length, expectedStatus === 'COMPLETED' ? 2 : 1)
      if (name === 'idempotent reuse') {
        assert.equal(result.repairCount, 1)
        assert.equal(result.attempts[1].result.physicalExecution, false)
        assert.equal(result.resources.tokens, 10)
      }
      if (expectedStatus === 'BLOCKED') assert.equal(result.failure.category, 'unsafe-repair-replay')
    })
  }

  await t.test('legacy successful idempotent write without a key never repeats after reopen', async () => {
    const path = temporaryDatabase(t, 'dsh-r4-d-legacy-')
    let calls = 0
    let reject = false
    const make = () => managed({
      path,
      operations: new Map([['task.answer', {
        readOnly: false,
        sideEffect: true,
        safety: 'idempotent',
        execute: () => { calls++; return { status: 'SUCCEEDED', structured: { answer: 42 } } },
      }]]),
      verify: async (criteria, context) => reject ? criteria.map(failedCriterion) : verifyAcceptance(criteria, context),
    })
    const first = make()
    const completed = await first.tasks.run(answerRequest({
      steps: [{ id: 'execute', objective: 'Legacy write', type: 'tool', action: 'task.answer', access: 'write', resources: ['external:write'] }],
      policy: { maxReplans: 1 },
      budget: { maxRepairs: 1 },
      acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
    }))
    assert.equal(completed.status, 'COMPLETED')
    await first.tasks.close()
    const db = new DatabaseSync(path)
    db.prepare('UPDATE attempts SET operation_key = NULL, replay_json = NULL WHERE graph_run_id = ?').run(completed.taskId)
    db.close()

    reject = true
    const reopened = make()
    t.after(() => reopened.tasks.close())
    assert.equal((await reopened.tasks.reverify(completed.taskId, { ownerKey: OWNER })).status, 'FAILED')
    await assert.rejects(reopened.tasks.repair(completed.taskId, { ownerKey: OWNER }), error =>
      error.code === 'unsafe-repair-replay' && error.message.includes('legacy-operation-identity-unproven'))
    assert.equal(calls, 1)
    assert.equal(reopened.store.getAttempts(completed.taskId).length, 1)
    assert.equal(reopened.store.getAttempts(completed.taskId)[0].result.structured.answer, 42)
  })
})

test('Workflow E: killed verification and repair processes reopen as actionable tasks and reverify without dispatch', async t => {
  for (const stage of ['verification', 'repair']) {
    await t.test(stage, async () => {
      const directory = temporaryDirectory(t, `dsh-r4-e-${stage}-`)
      const path = join(directory, 'tasks.db')
      const marker = join(directory, 'stage.txt')
      const physical = join(directory, 'physical.txt')
      const runtimeUrl = pathToFileURL(join(ROOT, 'dsh-agent-graph/core/runtime.js')).href
      const storeUrl = pathToFileURL(join(ROOT, 'dsh-agent-graph/core/store.js')).href
      const taskUrl = pathToFileURL(join(ROOT, 'dsh-agent-graph/core/task-kernel.js')).href
      const verificationUrl = pathToFileURL(join(ROOT, 'dsh-agent-graph/core/verification.js')).href
      const source = `
        import { appendFileSync } from 'node:fs'
        import { createGraphRuntime } from ${JSON.stringify(runtimeUrl)}
        import { createGraphStore } from ${JSON.stringify(storeUrl)}
        import { createTaskKernel } from ${JSON.stringify(taskUrl)}
        import { verifyAcceptance } from ${JSON.stringify(verificationUrl)}
        let answer = ${stage === 'verification' ? 1 : 0}
        let verificationRound = 0
        const store = createGraphStore({ path: ${JSON.stringify(path)} })
        const runtime = createGraphRuntime({ store, operations: new Map([['task.answer', {
          readOnly: true, sideEffect: false, safety: 'deterministic',
          execute() {
            appendFileSync(${JSON.stringify(physical)}, 'physical\\n')
            return { status: 'SUCCEEDED', structured: { answer: ++answer } }
          },
        }]]), authorize: () => true })
        const tasks = createTaskKernel({ runtime, store, authorize: () => true, verify(criteria, context) {
          verificationRound++
          if (${JSON.stringify(stage)} === 'verification' || verificationRound === 2) {
            appendFileSync(${JSON.stringify(marker)}, 'ready\\n')
            return new Promise(() => {})
          }
          return verifyAcceptance(criteria, context)
        } })
        const created = await tasks.create({
          ownerKey: 'owner-a', projectKey: 'project-a', objective: 'Interrupt ${stage}',
          steps: [{ id: 'execute', objective: 'Produce answer', type: 'tool', action: 'task.answer' }],
          policy: { maxReplans: ${stage === 'repair' ? 1 : 0}, maxRetries: 2, maxAttempts: 4 },
          budget: { maxRepairs: ${stage === 'repair' ? 1 : 0} },
          acceptanceCriteria: [{ id: 'answer', description: 'Answer is two', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 2 }],
        })
        console.log(JSON.stringify({ taskId: created.taskId }))
        await tasks.start(created.taskId, { ownerKey: 'owner-a' })
      `
      const child = spawn(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: ROOT,
        env: { PATH: process.env.PATH ?? '', HOME: directory },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      let stdout = ''
      let exited = false
      child.stderr.on('data', chunk => { stderr += chunk })
      const exit = new Promise(resolve => child.once('exit', () => { exited = true; resolve() }))
      t.after(() => { if (!exited) child.kill('SIGKILL') })
      const taskId = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`child task timeout: ${stderr}`)), 5000)
        child.stdout.on('data', chunk => {
          stdout += chunk
          const line = stdout.split('\n').find(value => value.trim())
          if (!line) return
          clearTimeout(timeout)
          try { resolve(JSON.parse(line).taskId) } catch (error) { reject(error) }
        })
        child.once('error', reject)
      })
      const deadline = Date.now() + 5000
      while ((!existsSync(marker) || !readFileSync(marker, 'utf8').includes('ready')) && Date.now() < deadline) await delay(10)
      assert.equal(readFileSync(marker, 'utf8'), 'ready\n', stderr)
      child.kill('SIGKILL')
      await exit

      const reopened = managed({ path, operations: new Map([['task.answer', {
        readOnly: true,
        sideEffect: false,
        execute: () => { throw new Error('reverification must not dispatch') },
      }]]) })
      t.after(() => reopened.tasks.close())
      const interrupted = reopened.tasks.inspect(taskId, { ownerKey: OWNER })
      assert.equal(interrupted.taskId, taskId)
      assert.equal(interrupted.status, 'BLOCKED')
      assert.equal(interrupted.executionStatus, 'SUCCEEDED')
      assert.equal(interrupted.availableActions.reverify, true)
      assert.equal(interrupted.availableActions.cancel, false)
      assert.equal(interrupted.attempts.length, stage === 'repair' ? 2 : 1)
      if (stage === 'repair') assert.equal(interrupted.repairCount, 1)
      const completed = await reopened.tasks.reverify(taskId, { ownerKey: OWNER })
      assert.equal(completed.status, 'COMPLETED')
      assert.equal(completed.verificationStatus, 'PASS')
      assert.equal(completed.outputs.execute.answer, 2)
      assert.equal(completed.attempts.length, interrupted.attempts.length)
      assert.equal(readFileSync(physical, 'utf8'), 'physical\n'.repeat(stage === 'repair' ? 2 : 1))
      if (stage === 'repair') assert.equal(interrupted.repairStatus, 'INTERRUPTED')
    })
  }
})

test('Workflow F: actual owner HTTP controls gate retry/restart/reconcile and persist checkpoints and pages', async t => {
  let writes = 0
  let waits = 0
  const current = managed({ operations: new Map([
    ['fixture.write', {
      readOnly: false,
      sideEffect: true,
      safety: 'idempotent',
      execute: () => {
        writes++
        return writes === 1
          ? { status: 'FAILED', failure: { category: 'fixture-failed', retryable: false } }
          : { status: 'SUCCEEDED', structured: { receipt: 'accepted' } }
      },
    }],
    ['fixture.wait', {
      readOnly: true,
      sideEffect: false,
      execute: () => { waits++; return new Promise(() => {}) },
    }],
  ]) })
  t.after(() => current.tasks.close())
  const api = ownerRoutes(current.tasks)
  t.after(() => api.dispose())

  const failed = (await responseJson(await api.host.request('/intelligence/tasks', {
    method: 'POST',
    body: {
      ownerKey: 'forged', projectKey: 'forged', objective: 'Control an external write', start: true,
      steps: [{ id: 'execute', objective: 'Write once', type: 'tool', action: 'fixture.write', access: 'write', resources: ['external:write'] }],
      policy: { maxRetries: 1, maxAttempts: 4 },
    },
  }))).task
  assert.equal(failed.status, 'FAILED')
  assert.equal(failed.availableActions.retry, true)
  assert.equal(failed.actionRequirements.retry.repositoryState, true)
  await responseJson(await api.host.request('/intelligence/tasks/retry', {
    method: 'POST', body: { taskId: failed.taskId },
  }), 400)
  assert.equal(current.tasks.inspect(failed.taskId, { ownerKey: OWNER }).revision, failed.revision)
  assert.equal(writes, 1)
  const retried = (await responseJson(await api.host.request('/intelligence/tasks/retry', {
    method: 'POST', body: { taskId: failed.taskId, repositoryState: 'disposable-clean-revision' },
  }))).task
  assert.equal(retried.status, 'COMPLETED')
  assert.equal(writes, 2)

  const restarted = (await responseJson(await api.host.request('/intelligence/tasks/restart', {
    method: 'POST', body: { taskId: failed.taskId, start: false },
  }))).task
  assert.notEqual(restarted.taskId, failed.taskId)
  assert.equal(restarted.status, 'READY')
  assert.equal(restarted.replayConfirmation.required, true)
  await responseJson(await api.host.request('/intelligence/tasks/start', {
    method: 'POST', body: { taskId: restarted.taskId },
  }), 409)
  assert.equal(writes, 2)
  const confirmed = (await responseJson(await api.host.request('/intelligence/tasks/start', {
    method: 'POST', body: { taskId: restarted.taskId, confirmReplay: true },
  }))).task
  assert.equal(confirmed.status, 'COMPLETED')
  assert.equal(confirmed.replayConfirmation.confirmed, true)
  assert.equal(writes, 3)
  assert.equal(current.tasks.inspect(failed.taskId, { ownerKey: OWNER }).status, 'COMPLETED')
  const checkpoint = (await responseJson(await api.host.request('/intelligence/tasks/checkpoint', {
    method: 'POST', body: { taskId: restarted.taskId },
  }))).checkpoint
  assert.equal(checkpoint.taskId, restarted.taskId)
  assert.equal(checkpoint.state.revalidate, true)
  assert.equal(current.tasks.checkpoints(restarted.taskId, { ownerKey: OWNER }).length, 1)
  const writePage = (await responseJson(await api.host.request(
    `/intelligence/tasks/result?taskId=${restarted.taskId}&nodeId=execute&offset=0&limit=100`,
  ))).result
  assert.deepEqual(JSON.parse(writePage.serializedPage), { receipt: 'accepted' })

  const uncertain = (await responseJson(await api.host.request('/intelligence/tasks', {
    method: 'POST',
    body: {
      objective: 'Reconcile exact interrupted identity', start: true,
      steps: [{ id: 'execute', objective: 'Wait for owner evidence', type: 'tool', action: 'fixture.wait', access: 'read_only' }],
      policy: { timeoutMs: 5, cancellationGraceMs: 0 },
    },
  }))).task
  assert.equal(uncertain.status, 'UNKNOWN')
  assert.equal(uncertain.availableActions.reconcile, true)
  const target = uncertain.reconcileTargets[0]
  const beforeRejected = current.tasks.inspect(uncertain.taskId, { ownerKey: OWNER })
  await responseJson(await api.host.request('/intelligence/tasks/reconcile', {
    method: 'POST',
    body: {
      taskId: uncertain.taskId, nodeId: 'execute', nodeRunId: target.nodeRunId, attemptId: 'wrong-attempt',
      outcome: { status: 'SUCCEEDED', structured: { recovered: true } },
    },
  }), 400)
  const afterRejected = current.tasks.inspect(uncertain.taskId, { ownerKey: OWNER })
  assert.equal(afterRejected.revision, beforeRejected.revision)
  assert.equal(afterRejected.status, 'UNKNOWN')
  assert.equal(waits, 1)
  const reconciled = (await responseJson(await api.host.request('/intelligence/tasks/reconcile', {
    method: 'POST',
    body: {
      taskId: uncertain.taskId, nodeId: 'execute', nodeRunId: target.nodeRunId, attemptId: target.attemptId,
      outcome: { status: 'SUCCEEDED', structured: { recovered: true } },
    },
  }))).task
  assert.equal(reconciled.status, 'COMPLETED')
  assert.deepEqual(reconciled.outputs.execute, { recovered: true })
  assert.equal(reconciled.attempts.length, 1)
  assert.equal(waits, 1)
})

test('Workflow G: real Memory and Context supply scoped false/zero history without automatic writes or cross-scope disclosure', async t => {
  const directory = temporaryDirectory(t, 'dsh-r4-g-')
  const memoryStore = openStore(join(directory, 'memory.sqlite3'))
  const memory = createKnowledgeService({
    store: memoryStore,
    authorize: () => true,
    locality: { storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' },
  })
  const retrievalResults = []
  const bundles = []
  const memorySearches = []
  const sourceCreations = []
  const memoryKnowledge = {
    ...memory,
    async search(request) {
      try {
        const result = await memory.search(request)
        memorySearches.push({ request, result })
        return result
      } catch (error) {
        memorySearches.push({ request, error: { code: error.code, message: error.message } })
        throw error
      }
    },
  }
  const contextIntelligence = {
    buildBundle(input) {
      const bundle = buildContextBundle(input)
      bundles.push(bundle)
      return bundle
    },
    createRetrieval(options) {
      const retrieval = createRetrieval(options)
      return {
        async retrieve(...args) {
          const result = await retrieval.retrieve(...args)
          retrievalResults.push(result)
          return result
        },
      }
    },
    createMemorySource(options) {
      try {
        const source = createMemoryRetrievalSource(options)
        sourceCreations.push({ type: 'memory', scope: options.resolveScope() })
        return source
      } catch (error) {
        sourceCreations.push({ type: 'memory', error: { code: error.code, message: error.message } })
        throw error
      }
    },
    createTaskSource(options) {
      try {
        const source = createTaskRetrievalSource(options)
        sourceCreations.push({ type: 'task', scope: options.resolveScope() })
        return source
      } catch (error) {
        sourceCreations.push({ type: 'task', error: { code: error.code, message: error.message } })
        throw error
      }
    },
    createArtifactSource(options) {
      try {
        const source = createArtifactRetrievalSource(options)
        sourceCreations.push({ type: 'artifact', scope: options.resolveScope() })
        return source
      } catch (error) {
        sourceCreations.push({ type: 'artifact', error: { code: error.code, message: error.message } })
        throw error
      }
    },
  }
  const seeds = [
    [{ layer: 'project', owner: OWNER, projectKey: PROJECT }, 'cache authorization decision: AUTHORIZED-MEMORY'],
    [{ layer: 'project', owner: 'owner-b', projectKey: PROJECT }, 'cache authorization decision: FOREIGN-OWNER-MEMORY'],
    [{ layer: 'project', owner: OWNER, projectKey: 'project-b' }, 'cache authorization decision: FOREIGN-PROJECT-MEMORY'],
  ]
  for (const [scope, content] of seeds) await memory.save({ ...scope, content, kind: 'fact' })
  const operations = new Map()
  for (const [action, value] of [['history.false', false], ['history.zero', 0], ['history.foreign', 'FOREIGN-TASK']]) {
    operations.set(action, {
      readOnly: true,
      sideEffect: false,
      execute: () => ({ status: 'SUCCEEDED', structured: value }),
    })
  }
  const events = []
  const current = hostComposition({
    path: join(directory, 'tasks.db'),
    operations,
    memoryKnowledge,
    contextIntelligence,
    emit: event => events.push(event),
    activate: async spec => ({
      childId: `child-${spec.label}`,
      result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'scoped answer' }] }),
      async dispose() {},
    }),
  })
  t.after(async () => {
    await current.dispose()
    memory.dispose()
    memoryStore.db.close()
  })
  const history = [
    await current.tasks.run({ ownerKey: OWNER, projectKey: PROJECT, objective: 'cache authorization false history', steps: [{ id: 'execute', objective: 'Produce false', type: 'tool', action: 'history.false' }] }),
    await current.tasks.run({ ownerKey: OWNER, projectKey: PROJECT, objective: 'cache authorization zero history', steps: [{ id: 'execute', objective: 'Produce zero', type: 'tool', action: 'history.zero' }] }),
    await current.tasks.run({ ownerKey: 'owner-b', projectKey: PROJECT, objective: 'cache authorization foreign owner', steps: [{ id: 'execute', objective: 'Produce foreign', type: 'tool', action: 'history.foreign' }] }),
    await current.tasks.run({ ownerKey: OWNER, projectKey: 'project-b', objective: 'cache authorization foreign project', steps: [{ id: 'execute', objective: 'Produce foreign', type: 'tool', action: 'history.foreign' }] }),
  ]
  assert.ok(history.every(task => task.status === 'COMPLETED'))
  const seededCount = Number(memoryStore.db.prepare('SELECT COUNT(*) AS n FROM dsh_memories').get().n)
  assert.equal(seededCount, 3)

  const result = await current.tasks.run({
    ownerKey: OWNER,
    projectKey: PROJECT,
    objective: 'Use cache authorization history and scoped decisions',
    steps: [{ id: 'execute', objective: 'Answer from cache authorization evidence', access: 'none' }],
    authorization: { localOnly: true },
    sessionId: 'session-parent',
  })
  assert.equal(result.status, 'COMPLETED', JSON.stringify(result.failure))
  assert.equal(current.activations.length, 1)
  const prompt = current.activations[0].prompt[0].text
  assert.equal(retrievalResults.length, 1, JSON.stringify({ memorySearches, sourceCreations }))
  assert.ok(retrievalResults[0].results.some(hit => hit.excerpt.includes('AUTHORIZED-MEMORY')), JSON.stringify(retrievalResults[0]))
  assert.ok(bundles.some(bundle => bundle.items.some(item => item.excerpt.includes('AUTHORIZED-MEMORY'))))
  assert.match(prompt, /AUTHORIZED-MEMORY/)
  assert.match(prompt, /\] false/)
  assert.match(prompt, /\] 0/)
  for (const marker of ['FOREIGN-OWNER-MEMORY', 'FOREIGN-PROJECT-MEMORY', 'FOREIGN-TASK']) {
    assert.doesNotMatch(prompt, new RegExp(marker))
  }
  assert.equal(Number(memoryStore.db.prepare('SELECT COUNT(*) AS n FROM dsh_memories').get().n), seededCount)
  const prepared = events.find(event => event.type === 'context.prepared' && event.data.nodeId === 'execute')
  assert.ok(prepared.data.memoryReferences >= 3)
})

test('Workflow H: DIRECT/explicit planning, denial, cancellation, metadata, locality and final sink selection stay connected', async t => {
  await t.test('DIRECT and explicit plans preserve metadata, local-only selection and the final sink', async () => {
    const path = temporaryDatabase(t, 'dsh-r4-h-main-')
    const selections = []
    let disposals = 0
    const current = hostComposition({
      path,
      modelPlanning: true,
      select: args => {
        selections.push(args)
        return { route: { provider: 'local', model: 'local', locality: 'local' }, descriptionPrefix: 'SELECTED' }
      },
      activate: async spec => {
        const nodeId = spec.label.replace(/^SELECTED /, '')
        const text = nodeId === 'producer' ? 'INTERMEDIATE' : nodeId === 'final' ? 'FINAL-ANSWER' : '42'
        return {
          childId: `child-${nodeId}`,
          result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text }] }),
          async dispose() { disposals++ },
        }
      },
    })
    t.after(() => current.dispose())
    const direct = await current.tasks.run({
      ownerKey: OWNER,
      projectKey: PROJECT,
      objective: 'What is 40 + 2?',
      sessionId: 'session-parent',
    })
    assert.equal(direct.status, 'COMPLETED')
    assert.equal(direct.plan.strategy, 'DIRECT')
    assert.equal(direct.planningEvidence.actualMode, 'DIRECT')
    assert.equal(direct.planningEvidence.modelAttempted, false)
    assert.equal(direct.finalOutput.content, '42')
    assert.equal(direct.attempts[0].result.runtime, 'spawn')
    assert.equal(direct.attempts[0].result.model, null)
    assert.equal(direct.attempts[0].result.usage, null)
    assert.equal(direct.attempts[0].result.sessionId, 'child-execute')

    const explicit = await current.tasks.run({
      ownerKey: OWNER,
      projectKey: PROJECT,
      objective: 'Use the explicit two-node plan',
      authorization: { localOnly: true },
      sessionId: 'session-parent',
      steps: [
        { id: 'producer', objective: 'Produce intermediate evidence', dependsOn: [], access: 'none' },
        { id: 'final', objective: 'Select the final answer', dependsOn: ['producer'], inputs: { evidence: { from: 'producer' } }, access: 'none' },
      ],
    })
    assert.equal(explicit.status, 'COMPLETED')
    assert.equal(explicit.planningEvidence.actualMode, 'EXPLICIT')
    assert.equal(explicit.planningEvidence.fallbackReason, 'explicit-steps')
    assert.equal(explicit.outputs.producer, 'INTERMEDIATE')
    assert.equal(explicit.finalOutput.content, 'FINAL-ANSWER')
    assert.equal(current.activations.length, 3)
    assert.equal(selections.length, 3)
    assert.deepEqual(selections.slice(1).map(args => args.localOnly), [true, true])
    assert.equal(disposals, 3)
  })

  await t.test('planning dispatch denial creates no run and no activation', async () => {
    const path = temporaryDatabase(t, 'dsh-r4-h-denial-')
    let activations = 0
    const current = hostComposition({
      path,
      modelPlanning: true,
      select: () => ({ route: { provider: 'local', model: 'local', locality: 'local' } }),
      authorize: event => event.phase !== 'planning-dispatch',
      activate: async () => { activations++; throw new Error('planning activation must not start') },
    })
    await assert.rejects(current.tasks.create({
      ownerKey: OWNER,
      objective: 'Research two independent topics and synthesize a detailed report',
      sessionId: 'session-parent',
    }), error => error.code === 'unauthorized-planning')
    assert.equal(activations, 0)
    await current.dispose()
    const store = createGraphStore({ path })
    t.after(() => store.close())
    assert.equal(store.listRuns().length, 0)
  })

  await t.test('planning cancellation disposes the accepted activation and persists no task', async () => {
    const path = temporaryDatabase(t, 'dsh-r4-h-cancel-')
    const started = deferred()
    let disposals = 0
    const current = hostComposition({
      path,
      modelPlanning: true,
      select: () => ({ route: { provider: 'local', model: 'local', locality: 'local' } }),
      activate: async () => {
        started.resolve()
        return { childId: 'planning-child', result: new Promise(() => {}), async dispose() { disposals++ } }
      },
    })
    const controller = new AbortController()
    const creating = current.tasks.create({
      ownerKey: OWNER,
      objective: 'Research two independent topics and synthesize a detailed report',
      sessionId: 'session-parent',
      signal: controller.signal,
    })
    await started.promise
    controller.abort()
    await assert.rejects(creating, error => error.code === 'execution-cancelled')
    assert.equal(disposals, 1)
    await current.dispose()
    assert.equal(disposals, 1)
    const store = createGraphStore({ path })
    t.after(() => store.close())
    assert.equal(store.listRuns().length, 0)
  })
})

test('Workflow I: Artifact replacement, reverify and reopen preserve historical identity without restoring reuse', async t => {
  const path = temporaryDatabase(t, 'dsh-r4-i-')
  let calls = 0
  let reject = true
  const make = () => managed({
    path,
    operations: new Map([['task.answer', {
      readOnly: true,
      sideEffect: false,
      version: '1',
      build: 'connected-fixture',
      execute: () => { calls++; return { status: 'SUCCEEDED', structured: { answer: 42 } } },
    }]]),
    artifactContext: { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: OWNER },
    verify: async (criteria, context) => reject ? criteria.map(failedCriterion) : verifyAcceptance(criteria, context),
  })
  const plan = structuredClone(createExecutionPlan({
    objective: 'Produce a replaceable artifact',
    steps: [{ id: 'execute', objective: 'Produce answer', type: 'tool', action: 'task.answer', access: 'read_only' }],
  }))
  plan.definition.nodes[0].output = { reuse: true }
  const request = answerRequest({
    plan,
    acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 42 }],
  })
  const first = make()
  const failed = await first.tasks.run(request)
  assert.equal(failed.status, 'FAILED')
  const oldId = failed.artifacts[0].artifactId
  reject = false
  const replacement = await first.tasks.run(request)
  assert.equal(replacement.status, 'COMPLETED')
  const currentId = replacement.artifacts[0].artifactId
  assert.notEqual(currentId, oldId)
  assert.equal(calls, 2)
  const reverified = await first.tasks.reverify(failed.taskId, { ownerKey: OWNER })
  assert.equal(reverified.status, 'COMPLETED')
  const historical = first.tasks.artifact(failed.taskId, oldId, { ownerKey: OWNER })
  assert.equal(historical.generation, 1)
  assert.equal(historical.replacedBy, currentId)
  assert.equal(historical.publicationState, 'REPLACED')
  assert.equal(historical.reusable, false)
  assert.deepEqual(historical.value, { answer: 42 })
  await first.tasks.close()

  const reopened = make()
  t.after(() => reopened.tasks.close())
  const restored = reopened.tasks.artifact(failed.taskId, oldId, { ownerKey: OWNER })
  assert.equal(restored.artifactId, oldId)
  assert.equal(restored.replacedBy, currentId)
  assert.equal(restored.reusable, false)
  assert.deepEqual(restored.value, { answer: 42 })
  const current = reopened.tasks.artifact(replacement.taskId, currentId, { ownerKey: OWNER })
  assert.equal(current.generation, 2)
  assert.equal(current.publicationState, 'REUSABLE')
  assert.equal(current.reusable, true)
  const reused = await reopened.tasks.run(request)
  assert.equal(reused.status, 'COMPLETED')
  assert.equal(reused.artifacts[0].artifactId, currentId)
  assert.equal(reused.evidence.events.some(event => event.type === 'artifact.reused'), true)
  assert.equal(calls, 2)
})

async function readAll(tasks, taskId, nodeId = 'execute') {
  let offset = 0
  let content = ''
  for (let pages = 0; pages < 100; pages++) {
    const page = await tasks.result(taskId, nodeId, { ownerKey: OWNER, offset, limit: 65_536 })
    content += page.content ?? page.serializedPage ?? ''
    if (page.nextOffset === null) return content
    assert.ok(page.nextOffset > offset)
    offset = page.nextOffset
  }
  throw new Error('result paging did not terminate')
}

test('Workflow J: large and legacy results stay bounded through reopen and offline CLI reads without dispatch', async t => {
  const directory = temporaryDirectory(t, 'dsh-r4-j-')
  const path = join(directory, 'tasks.db')
  const largeText = '汉🙂'.repeat(50_000)
  const legacyText = '界🙂'.repeat(200_000)
  let largeCalls = 0
  let legacyCalls = 0
  const first = managed({ path, operations: new Map([
    ['large.result', {
      readOnly: true, sideEffect: false,
      execute: () => { largeCalls++; return { status: 'SUCCEEDED', text: largeText } },
    }],
    ['legacy.result', {
      readOnly: true, sideEffect: false,
      execute: () => { legacyCalls++; return { status: 'SUCCEEDED', text: 'small-before-legacy-upgrade' } },
    }],
  ]) })
  const large = await first.tasks.run(answerRequest({
    objective: 'Produce large Unicode result',
    steps: [{ id: 'execute', objective: 'Produce large text', type: 'tool', action: 'large.result' }],
  }))
  const legacy = await first.tasks.run(answerRequest({
    objective: 'Produce legacy Unicode result',
    steps: [{ id: 'execute', objective: 'Produce legacy text', type: 'tool', action: 'legacy.result' }],
  }))
  assert.equal(large.status, 'COMPLETED')
  assert.equal(legacy.status, 'COMPLETED')
  assert.ok(Buffer.byteLength(JSON.stringify(large), 'utf8') < 300_000)
  assert.equal(large.attempts[0].result.text, undefined)
  assert.equal(large.resultDetails.execute.contentSize, Buffer.byteLength(largeText, 'utf8'))
  await first.tasks.close()

  const db = new DatabaseSync(path)
  const legacyResult = {
    text: legacyText,
    structured: null,
    blocks: [{ type: 'text', text: legacyText }, { type: 'text', text: legacyText }],
    availability: 'available',
    resultOmitted: false,
    outcome: 'SUCCEEDED',
  }
  db.prepare('UPDATE node_runs SET result_json = ? WHERE graph_run_id = ?').run(JSON.stringify(legacyResult), legacy.taskId)
  db.prepare('UPDATE attempts SET result_json = ? WHERE graph_run_id = ?').run(JSON.stringify(legacyResult), legacy.taskId)
  db.close()

  const reopened = managed({ path, operations: new Map() })
  const reopenedLarge = reopened.tasks.inspect(large.taskId, { ownerKey: OWNER })
  const reopenedLegacy = reopened.tasks.inspect(legacy.taskId, { ownerKey: OWNER })
  assert.ok(Buffer.byteLength(JSON.stringify(reopenedLarge), 'utf8') < 300_000)
  assert.ok(Buffer.byteLength(JSON.stringify(reopenedLegacy), 'utf8') < 300_000)
  assert.equal(reopenedLegacy.status, 'COMPLETED')
  assert.equal(await readAll(reopened.tasks, large.taskId), largeText)
  assert.equal(await readAll(reopened.tasks, legacy.taskId), legacyText)
  const expectedLargePage = reopened.tasks.result(large.taskId, 'execute', { ownerKey: OWNER, offset: 0, limit: 128 })
  const expectedLegacyPage = reopened.tasks.result(legacy.taskId, 'execute', { ownerKey: OWNER, offset: 0, limit: 128 })
  await reopened.tasks.close()

  const cli = args => {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
      env: { PATH: process.env.PATH ?? '', HOME: directory },
    })
    assert.equal(result.error, undefined, result.error?.message)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  for (const [task, text, expectedPage] of [[large, largeText, expectedLargePage], [legacy, legacyText, expectedLegacyPage]]) {
    const inspected = cli(['inspect', task.taskId, '--db', path, '--owner', OWNER])
    assert.equal(inspected.taskId, task.taskId)
    assert.equal(inspected.status, 'COMPLETED')
    assert.ok(Buffer.byteLength(JSON.stringify(inspected), 'utf8') < 300_000)
    const page = cli(['result', task.taskId, '--node', 'execute', '--db', path, '--owner', OWNER, '--offset', '0', '--limit', '128'])
    assert.equal(page.content, expectedPage.content)
    assert.equal(page.nextOffset, expectedPage.nextOffset)
    assert.equal(page.totalSize, Buffer.byteLength(text, 'utf8'))
    assert.equal(page.text, undefined)
    assert.equal(page.blocks, undefined)
    const health = cli(['health', '--db', path, '--owner', OWNER])
    assert.equal(health.database.integrityCheck, 'ok')
    assert.equal(health.counts.tasks, 2)
  }
  assert.equal(largeCalls, 1)
  assert.equal(legacyCalls, 1)
})
