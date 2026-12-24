import { readFileSync, existsSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { createAgentExecutionEvidence } from '../agent-execution.js'
import { attachNativeAgentExecution, NATIVE_CATALOG_LIMIT } from '../native-agent-execution.js'

function countExternalSpans(dbPath, runId) {
  if (!existsSync(dbPath)) return 0
  const db = new DatabaseSync(dbPath, { readOnly: true })
  db.exec('PRAGMA busy_timeout=5000')
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spans'").get()) return 0
    return runId === undefined
      ? db.prepare("SELECT count(*) AS n FROM spans WHERE kind='agent-execution'").get().n
      : db.prepare("SELECT count(*) AS n FROM spans WHERE kind='agent-execution' AND id=?").get(runId).n
  } finally {
    db.close()
  }
}

const REC_UUID = '123e4567-e89b-12d3-a456-426614174000'
const REC_UUID_2 = '223e4567-e89b-12d3-a456-426614174001'

function nativeHarness(t, { config = {}, services = {}, enabled = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'native-agx-'))
  const databasePath = join(dir, 'obs.sqlite3')
  const hooks = {}
  const registered = []
  const effects = []
  const serviceMap = new Map(Object.entries(services))
  const routes = {}
  const provided = []

  const ctx = {
    baseUrl: 'http://127.0.0.1',
    on(name, fn, opts) {
      (hooks[name] ??= []).push(fn)
      registered.push({ name, fn, opts })
      return () => {
        const list = hooks[name] ?? []
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    effect(fn) {
      const off = fn()
      if (typeof off === 'function') effects.push(off)
      return off
    },
    provide(name, value) {
      provided.push(name)
      serviceMap.set(name, value)
      return () => { if (serviceMap.get(name) === value) serviceMap.delete(name) }
    },
    get(name) { return serviceMap.get(name) },
    inject(keys, fn) {
      fn({
        effect: ctx.effect,
        sessionProjections: { onEventChanged: () => () => {} },
        webServer: { register: route => { routes[route.path] = route; return () => { delete routes[route.path] } } },
      })
    },
    sessions: { get: () => undefined },
  }

  apply(ctx, {
    databasePath, profile: 'native-test', retentionDays: 30,
    workflowTrace: { enabled: false },
    ...(enabled ? { agentExecution: { enabled: true } } : {}),
    ...config,
  })

  async function unmount() {
    for (const off of effects.splice(0).reverse()) await off?.()
  }
  t.after(async () => {
    await unmount()
    rmSync(dir, { recursive: true, force: true })
  })

  function emitSubagent(type, info) {
    const listeners = [...(hooks[type] ?? [])]
    for (const fn of listeners) {
      const returned = fn(info)
      assert.equal(returned, undefined, 'native lifecycle listeners must not return promises')
    }
  }

  function emitSessionEvent(session, data, { seq = 1, type = 'subagent/catalog', own = true } = {}) {
    const s = {
      id: session.id ?? session,
      isOwnSeq: () => own,
      header: { version: 4 },
    }
    const event = { seq, time: Date.now(), type, data }
    for (const fn of [...(hooks['session/event'] ?? [])]) fn(s, event)
  }

  const service = () => serviceMap.get('agentExecutionEvidence')
  async function inspect(query) { return service().inspect(query) }
  async function waitForRun(runId, predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const rows = await inspect({ runId })
      if (rows.length && predicate(rows[0])) return rows[0]
      await new Promise(r => setTimeout(r, 10))
    }
    throw Error('Timed out waiting for external run projection: ' + runId)
  }

  return {
    ctx, hooks, registered, serviceMap, services: serviceMap, routes, provided, databasePath, dir,
    service, inspect, waitForRun, unmount, emitSubagent, emitSessionEvent,
  }
}

function infoFor(runId, childId, overrides = {}) {
  return {
    runId, provider: 'codex-native', parentSessionId: 'parent-dsh-sess', id: childId, local: false,
    ...overrides,
  }
}

function codexDescriptors() {
  return [
    { provider: 'codex-native', id: 'codex', runtime: 'codex', staticModel: 'gpt-5.2-codex' },
    { provider: 'kimi-acp-native', id: 'kimi-acp', runtime: 'kimi-acp', staticModel: 'kimi-code/k2-model' },
  ]
}

test('native producer disabled by default or enabled:false subscribes nothing and records nothing', async t => {
  for (const opts of [{ enabled: false }, { enabled: false, config: { agentExecution: { enabled: false } } }]) {
    let listCalls = 0
    const agentProviders = { list() { listCalls++; return codexDescriptors() } }
    const h = nativeHarness(t, { ...opts, services: { agentProviders } })
    assert.equal(h.service(), undefined)
    assert.equal(h.ctx.get('agentExecution'), undefined)
    assert.equal((h.hooks['subagent/start'] ?? []).length, 0)
    assert.equal((h.hooks['subagent/end'] ?? []).length, 0)
    assert.ok(!h.provided.includes('agentExecutionEvidence'))
    assert.ok(!h.provided.includes('agentExecution'))

    h.emitSessionEvent('parent-1', { mode: 'external', childId: 'c-off', label: `[route-${REC_UUID}] task` }, { seq: 1 })
    h.emitSubagent('subagent/start', infoFor('run-off', 'c-off'))
    h.emitSubagent('subagent/end', infoFor('run-off', 'c-off', { stopReason: 'completed' }))
    await new Promise(r => setTimeout(r, 25))
    assert.equal(listCalls, 0)

    assert.equal(countExternalSpans(h.databasePath), 0)
  }
})

test('Codex and Kimi descriptors map actualAgent/runtime/selectedModel while actualModel stays null', async t => {
  const agentProviders = { list: async () => codexDescriptors() }
  const h = nativeHarness(t, { services: { agentProviders } })
  assert.ok(h.service())

  h.emitSubagent('subagent/start', infoFor('run-codex', 'child-codex'))
  const codexStart = await h.waitForRun('run-codex', r => r.status === 'running')
  assert.equal(codexStart.actualAgent, 'codex')
  assert.equal(codexStart.runtime, 'codex')
  assert.equal(codexStart.selectedModel, 'gpt-5.2-codex')
  assert.equal(codexStart.actualModel, null)
  assert.equal(codexStart.nativeRunId, 'child-codex')
  assert.equal(codexStart.sessionId, 'parent-dsh-sess')
  assert.equal(codexStart.externalSessionId, null)
  assert.equal(codexStart.recommendationId, null)
  assert.equal(codexStart.usage, null)
  assert.equal(codexStart.cost, null)

  h.emitSubagent('subagent/end', infoFor('run-codex', 'child-codex', { stopReason: 'completed' }))
  const codexEnd = await h.waitForRun('run-codex', r => r.status === 'completed')
  assert.equal(codexEnd.actualAgent, 'codex')
  assert.equal(codexEnd.selectedModel, 'gpt-5.2-codex')
  assert.equal(codexEnd.actualModel, null)
  assert.equal(codexEnd.externalSessionId, null)
  assert.equal(codexEnd.stopReason, 'completed')
  assert.equal(codexEnd.errorCategory, null)
  assert.equal(codexEnd.cleanup, 'quiescent')
  assert.equal(typeof codexEnd.latencyMs, 'number')
  assert.ok(codexEnd.latencyMs >= 0)

  h.emitSubagent('subagent/start', infoFor('run-kimi', 'child-kimi', { provider: 'kimi-acp-native' }))
  h.emitSubagent('subagent/end', infoFor('run-kimi', 'child-kimi', { provider: 'kimi-acp-native', stopReason: 'completed' }))
  const kimiEnd = await h.waitForRun('run-kimi', r => r.status === 'completed')
  assert.equal(kimiEnd.actualAgent, 'kimi-acp')
  assert.equal(kimiEnd.runtime, 'kimi-acp')
  assert.equal(kimiEnd.selectedModel, 'kimi-code/k2-model')
  assert.equal(kimiEnd.actualModel, null)
})

test('own-seq external catalog parses route tag, discards label and correlates routing fields', async t => {
  const calls = []
  const routingRecommendations = {
    async inspect(id) {
      calls.push(id)
      return {
        requestedAgent: 'native-dsh', requestedModel: 'deepseek/v4',
        recommendedAgent: 'codex', recommendedModel: 'gpt-5.2-codex',
        extraField: 'CANARY_ROUTING_EXTRA_FIELD',
      }
    },
  }
  const agentProviders = { list: () => codexDescriptors() }
  const h = nativeHarness(t, { services: { agentProviders, routingRecommendations } })
  const labelCanary = 'CANARY_LABEL_PROMPT_PRIVATE_TASK'

  // Non-own seq and non-external mode catalogs are ignored.
  h.emitSessionEvent('parent-dsh-sess', { mode: 'external', childId: 'child-foreign', label: `[route-${REC_UUID_2}] ${labelCanary}` }, { seq: 10, own: false })
  h.emitSessionEvent('parent-dsh-sess', { mode: 'one-shot', childId: 'child-local-mode', label: `[route-${REC_UUID_2}] ${labelCanary}` }, { seq: 11, own: true })

  h.emitSessionEvent('parent-dsh-sess', {
    version: 3, childId: 'child-ext-1', mode: 'external', label: `[route-${REC_UUID}] ${labelCanary}`,
    name: 'CANARY_CHILD_NAME', task: 'CANARY_TASK_FIELD',
  }, { seq: 12 })

  h.emitSubagent('subagent/start', infoFor('run-ext-1', 'child-ext-1'))
  assert.deepEqual(await h.inspect({ recommendationId: REC_UUID_2 }), [])
  const row = await h.waitForRun('run-ext-1', r => r.recommendationId === REC_UUID && r.status === 'running')
  assert.equal(row.recommendationId, REC_UUID)
  assert.equal(row.requestedAgent, 'native-dsh')
  assert.equal(row.requestedModel, 'deepseek/v4')
  assert.equal(row.recommendedAgent, 'codex')
  assert.equal(row.recommendedModel, 'gpt-5.2-codex')
  assert.equal(row.sessionId, 'parent-dsh-sess')
  assert.ok(calls.includes(REC_UUID))

  h.emitSubagent('subagent/end', infoFor('run-ext-1', 'child-ext-1', { stopReason: 'completed' }))
  await h.waitForRun('run-ext-1', r => r.status === 'completed')
  await h.unmount()

  for (const suffix of ['', '-wal', '-shm']) {
    if (!existsSync(h.databasePath + suffix)) continue
    const bytes = readFileSync(h.databasePath + suffix)
    for (const canary of [labelCanary, 'CANARY_CHILD_NAME', 'CANARY_TASK_FIELD', 'CANARY_ROUTING_EXTRA_FIELD'])
      assert.equal(bytes.includes(Buffer.from(canary)), false, suffix + ' leaked ' + canary)
  }

  // Unmounted service removed; catalog correlation only exists on the real run.
  assert.equal(h.service(), undefined)
})

test('missing tag still records execution with recommendationId null and isOwnSeq:false ignored on start', async t => {
  let routingCalls = 0
  const routingRecommendations = { inspect: () => { routingCalls++; return {} } }
  const h = nativeHarness(t, { services: { routingRecommendations } })
  const labelCanary = 'CANARY_PLAIN_LABEL'
  h.emitSessionEvent('parent-dsh-sess', { mode: 'external', childId: 'child-plain', label: labelCanary }, { seq: 1 })
  h.emitSubagent('subagent/start', infoFor('run-plain', 'child-plain'))
  h.emitSubagent('subagent/end', infoFor('run-plain', 'child-plain', { stopReason: 'completed' }))
  const row = await h.waitForRun('run-plain', r => r.status === 'completed')
  assert.equal(row.recommendationId, null)
  assert.equal(row.status, 'completed')
  assert.equal(row.requestedAgent, null)
  assert.equal(row.recommendedAgent, null)
  assert.equal(routingCalls, 0)
  assert.ok(!JSON.stringify(row).includes(labelCanary))

  // Missing catalog marker entirely -> execution still recorded.
  h.emitSubagent('subagent/start', infoFor('run-no-cat', 'child-no-cat'))
  h.emitSubagent('subagent/end', infoFor('run-no-cat', 'child-no-cat', { stopReason: 'completed' }))
  const noCat = await h.waitForRun('run-no-cat', r => r.status === 'completed')
  assert.equal(noCat.recommendationId, null)
  assert.equal(noCat.actualAgent, 'codex-native')
})

test('missing, throwing or malformed agentProviders and routingRecommendations degrade to null fields only', async t => {
  // Completely absent services.
  const h1 = nativeHarness(t, {})
  h1.emitSessionEvent('parent-dsh-sess', { mode: 'external', childId: 'c1', label: `[route-${REC_UUID}] label` }, { seq: 1 })
  h1.emitSubagent('subagent/start', infoFor('run-missing-svc', 'c1', { provider: 'kimi-acp-native' }))
  h1.emitSubagent('subagent/end', infoFor('run-missing-svc', 'c1', { provider: 'kimi-acp-native', stopReason: 'completed' }))
  const r1 = await h1.waitForRun('run-missing-svc', r => r.status === 'completed')
  assert.equal(r1.recommendationId, REC_UUID)
  assert.equal(r1.actualAgent, 'kimi-acp-native')
  assert.equal(r1.runtime, null)
  assert.equal(r1.selectedModel, null)
  assert.equal(r1.actualModel, null)
  assert.equal(r1.requestedAgent, null)
  assert.equal(r1.recommendedModel, null)

  // Throwing sync/async and malformed services must never break execution recording.
  let mode = 'reject'
  const agentProviders = {
    list() {
      if (mode === 'throw') throw Error('list failed CANARY_PROVIDER_ERR')
      if (mode === 'reject') return Promise.reject(Error('list rejected CANARY_PROVIDER_ERR'))
      if (mode === 'non-array') return { providers: [] }
      return []
    },
  }
  const routingRecommendations = {
    inspect() {
      if (mode === 'throw') throw Error('inspect failed CANARY_ROUTE_ERR')
      if (mode === 'reject') return Promise.reject(Error('inspect rejected CANARY_ROUTE_ERR'))
      return 'not-an-object CANARY_ROUTE_ERR'
    },
  }
  const unhandled = []
  const onUnhandled = e => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.removeListener('unhandledRejection', onUnhandled))

  const h2 = nativeHarness(t, { services: { agentProviders, routingRecommendations } })
  for (const m of ['throw', 'reject', 'non-array']) {
    mode = m
    const runId = 'run-degraded-' + m
    h2.emitSessionEvent('parent-dsh-sess', { mode: 'external', childId: 'c-' + m, label: `[route-${REC_UUID}] x` }, { seq: 10 + routingSeedSeq(m) })
    h2.emitSubagent('subagent/start', infoFor(runId, 'c-' + m))
    h2.emitSubagent('subagent/end', infoFor(runId, 'c-' + m, { stopReason: 'error' }))
    const row = await h2.waitForRun(runId, r => r.status === 'failed')
    assert.equal(row.stopReason, 'error')
    assert.equal(row.errorCategory, 'unknown')
    assert.equal(row.recommendationId, REC_UUID)
    assert.equal(row.actualAgent, 'codex-native')
    assert.equal(row.runtime, null)
    assert.equal(row.requestedAgent, null)
    assert.ok(!JSON.stringify(row).includes('CANARY_'))
  }
  await new Promise(r => setTimeout(r, 30))
  assert.deepEqual(unhandled, [])
})

function routingSeedSeq(name) {
  return name === 'throw' ? 1 : name === 'reject' ? 2 : 3
}

test('local runs ignored, duplicate start/end deduped to one span, late start and out-of-order end handled', async t => {
  const h = nativeHarness(t, {})
  // local:true and missing local are never treated as external runs.
  h.emitSubagent('subagent/start', infoFor('run-local', 'child-local', { local: true }))
  h.emitSubagent('subagent/end', infoFor('run-local', 'child-local', { local: true, stopReason: 'completed' }))
  h.emitSubagent('subagent/start', infoFor('run-no-local-flag', 'child-x', { local: undefined }))
  await new Promise(r => setTimeout(r, 25))
  assert.deepEqual(await h.inspect({ runId: 'run-local' }), [])
  assert.deepEqual(await h.inspect({ runId: 'run-no-local-flag' }), [])

  // Duplicate start/end deliveries (same stable eventId) deduplicate in SQLite.
  h.emitSubagent('subagent/start', infoFor('run-dup', 'child-dup'))
  const first = await h.waitForRun('run-dup', r => r.status === 'running')
  h.emitSubagent('subagent/start', infoFor('run-dup', 'child-dup'))
  h.emitSubagent('subagent/start', infoFor('run-dup', 'child-dup'))
  await new Promise(r => setTimeout(r, 20))
  h.emitSubagent('subagent/end', infoFor('run-dup', 'child-dup', { stopReason: 'completed' }))
  const ended = await h.waitForRun('run-dup', r => r.status === 'completed')
  h.emitSubagent('subagent/end', infoFor('run-dup', 'child-dup', { stopReason: 'completed' }))
  h.emitSubagent('subagent/end', infoFor('run-dup', 'child-dup', { stopReason: 'error' }))
  await new Promise(r => setTimeout(r, 25))
  const finalRows = await h.inspect({ runId: 'run-dup' })
  assert.equal(finalRows.length, 1)
  assert.equal(finalRows[0].status, 'completed')
  assert.equal(finalRows[0].startedMs, first.startedMs)
  assert.equal(finalRows[0].endedMs, ended.endedMs)

  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM spans WHERE kind='agent-execution' AND id='run-dup'`).get().n, 1)
    assert.equal(db.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
      WHERE s.kind='agent-execution' AND s.id='run-dup'`).get().n, 2)
  } finally {
    db.close()
  }

  // End without start still records terminal outcome; late start fills start without changing end/status.
  h.emitSubagent('subagent/end', infoFor('run-late-start', 'child-late', { stopReason: 'aborted' }))
  const earlyEnd = await h.waitForRun('run-late-start', r => r.status === 'cancelled')
  assert.equal(earlyEnd.startedMs, null)
  assert.equal(earlyEnd.latencyMs, null)
  h.emitSubagent('subagent/start', infoFor('run-late-start', 'child-late'))
  const withStart = await h.waitForRun('run-late-start', r => r.startedMs !== null)
  assert.equal(withStart.status, 'cancelled')
  assert.equal(withStart.endedMs, earlyEnd.endedMs)
  // Observation receipt time of late start follows end; inverted interval never reports a negative latency.
  assert.equal(withStart.latencyMs, null)
})

test('stopReason mapping covers completed/aborted/cancelled/refusal/error/max-tokens/unknown and never leaks raw text', async t => {
  const h = nativeHarness(t, {})
  const cases = [
    ['m-completed', 'completed', ['completed', 'completed', null, 'quiescent']],
    ['m-aborted', 'aborted', ['cancelled', 'cancelled', 'cancelled', 'unknown']],
    ['m-cancelled', 'cancelled', ['cancelled', 'cancelled', 'cancelled', 'unknown']],
    ['m-refusal', 'refusal', ['failed', 'refusal', 'refusal', 'unknown']],
    ['m-error', 'error', ['failed', 'error', 'unknown', 'unknown']],
    ['m-max-tokens', 'max-tokens', ['failed', 'error', 'unknown', 'unknown']],
    ['m-timeout', 'timeout', ['failed', 'error', 'unknown', 'unknown']],
    ['m-unknown-canary', 'CANARY_RAW_STOP_REASON_SECRET', ['failed', 'error', 'unknown', 'unknown']],
    ['m-undefined', undefined, ['failed', 'error', 'unknown', 'unknown']],
  ]
  for (const [runId, reason] of cases) {
    const info = infoFor(runId, 'child-' + runId, {
      lastAssistantMessage: [{ type: 'text', text: 'CANARY_ASSISTANT_OUTPUT' }],
      diagnostic: 'CANARY_DIAGNOSTIC_MESSAGE',
      output: ['CANARY_OUTPUT'],
    })
    if (reason !== undefined) info.stopReason = reason
    h.emitSubagent('subagent/end', info)
  }
  for (const [runId, , expected] of cases) {
    const row = await h.waitForRun(runId, r => r.executionObserved)
    assert.deepEqual([row.status, row.stopReason, row.errorCategory, row.cleanup], expected, runId)
    assert.equal(row.startedMs, null)
    assert.equal(row.usage, null)
    assert.equal(row.cost, null)
  }

  await h.unmount()
  for (const suffix of ['', '-wal', '-shm']) {
    if (!existsSync(h.databasePath + suffix)) continue
    const bytes = readFileSync(h.databasePath + suffix)
    for (const canary of ['CANARY_RAW_STOP_REASON_SECRET', 'CANARY_ASSISTANT_OUTPUT', 'CANARY_DIAGNOSTIC_MESSAGE', 'CANARY_OUTPUT'])
      assert.equal(bytes.includes(Buffer.from(canary)), false, suffix)
  }
})

test('native external spans stay separate from parent session model/workflow/timeline aggregations', async t => {
  const h = nativeHarness(t, {})
  const parentSession = {
    id: 'parent-dsh-sess', header: { version: 4 }, isOwnSeq: () => true,
  }
  for (const fn of h.hooks['session/event'] ?? []) {
    fn(parentSession, { seq: 1, time: Date.now(), type: 'assistant/message', data: {
      turn: 1, step: 1,
      usage: { inputTokens: 12, outputTokens: 6, cost: { amount: 0.02, currency: 'USD' } },
      message: { source: { provider: 'deepseek', model: 'v4' } },
    } })
  }
  h.emitSubagent('subagent/start', infoFor('run-ext-sep', 'child-ext-sep', { parentSessionId: 'parent-dsh-sess' }))
  h.emitSubagent('subagent/end', infoFor('run-ext-sep', 'child-ext-sep', { parentSessionId: 'parent-dsh-sess', stopReason: 'completed' }))
  await h.waitForRun('run-ext-sep', r => r.status === 'completed')

  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    const models = db.prepare("SELECT count(*) AS n FROM spans WHERE kind='model'").get().n
    assert.equal(models, 1)
    const parentSpans = db.prepare("SELECT count(*) AS n FROM spans WHERE sid='parent-dsh-sess' AND kind='agent-execution'").get().n
    assert.equal(parentSpans, 0)
  } finally {
    db.close()
  }
  const [row] = await h.inspect({ runId: 'run-ext-sep' })
  assert.equal(row.sessionId, 'parent-dsh-sess')
  assert.notEqual(row.sessionId, row.nativeRunId)
  assert.equal(row.nativeRunId, 'child-ext-sep')
})

test('unload removes native producer listeners, clears bounded catalog, and ignores late invocations', async t => {
  const h = nativeHarness(t, {})
  const extraService = { value: 1 }
  h.serviceMap.set('unrelated-service', extraService)
  const producerSessionListeners = h.registered.filter(r => r.name === 'session/event' && r.opts?.global === true)
  // Both index.js capture and native producer use global session/event; count subagent listeners precisely.
  assert.equal(h.hooks['subagent/start'].length, 1)
  assert.equal(h.hooks['subagent/end'].length, 1)
  assert.equal(h.hooks['subagent/start'][0].opts?.global, undefined)
  void producerSessionListeners

  const beforeSessionCount = h.hooks['session/event'].length
  const startRef = h.hooks['subagent/start'][0]
  const endRef = h.hooks['subagent/end'][0]
  const producerCatalogReg = h.registered.filter(r => r.name === 'session/event')[0]
  const captureSessionRef = h.registered.filter(r => r.name === 'session/event')[1].fn
  const producerCatalogRef = producerCatalogReg.fn

  h.emitSessionEvent('parent-dsh-sess', { mode: 'external', childId: 'child-before-unload', label: `[route-${REC_UUID}] x` }, { seq: 1 })
  await h.unmount()

  assert.equal(h.hooks['subagent/start'].length, 0)
  assert.equal(h.hooks['subagent/end'].length, 0)
  assert.equal(h.hooks['session/event'].length, beforeSessionCount - 1)
  assert.ok(!h.hooks['session/event'].includes(producerCatalogRef))
  assert.deepEqual(h.hooks['session/event'], [captureSessionRef])
  assert.equal(h.service(), undefined)
  assert.equal(h.serviceMap.get('unrelated-service'), extraService)

  // Simulate late Host callbacks invoking captured references after disposal.
  startRef(infoFor('run-after-unload', 'child-after-unload'))
  endRef(infoFor('run-after-unload', 'child-after-unload', { stopReason: 'completed' }))
  producerCatalogRef({ id: 'parent-dsh-sess', isOwnSeq: () => true }, {
    seq: 2, type: 'subagent/catalog', data: { mode: 'external', childId: 'child-after-unload', label: `[route-${REC_UUID}] x` },
  })
  await new Promise(r => setTimeout(r, 30))

  assert.equal(countExternalSpans(h.databasePath, 'run-after-unload'), 0)
})

test('bounded catalog mapping evicts old child entries within NATIVE_CATALOG_LIMIT', async t => {
  const listeners = {}
  const ctx = {
    on(name, fn) { (listeners[name] ??= []).push(fn); return () => {} },
    get() { return undefined },
  }
  const records = []
  const evidence = { record: async input => { records.push(input); return { accepted: true } } }
  const off = attachNativeAgentExecution(ctx, evidence)
  t.after(off)
  for (let i = 0; i < NATIVE_CATALOG_LIMIT + 25; i++) {
    for (const fn of listeners['session/event']) {
      fn({ id: 'p1', isOwnSeq: () => true }, {
        seq: i, type: 'subagent/catalog',
        data: { mode: 'external', childId: 'child-' + i, label: `[route-${REC_UUID}] n${i}` },
      })
    }
  }
  // Oldest evicted entries start with recommendationId null; recent ones keep the tag.
  for (const fn of listeners['subagent/start']) fn(infoFor('r-old', 'child-0'))
  for (const fn of listeners['subagent/start']) fn(infoFor('r-recent', `child-${NATIVE_CATALOG_LIMIT + 24}`))
  await new Promise(r => setTimeout(r, 20))
  const oldStart = records.find(r => r.runId === 'r-old')
  const recentStart = records.find(r => r.runId === 'r-recent')
  assert.equal(oldStart.recommendationId, null)
  assert.equal(recentStart.recommendationId, REC_UUID)
})

test('producer contains stub record rejections and sync throws without unhandled rejections', async t => {
  const listeners = {}
  const ctx = {
    on(name, fn) { (listeners[name] ??= []).push(fn); return () => {} },
    get() { return undefined },
  }
  let calls = 0
  const evidence = {
    record() {
      calls++
      if (calls % 2 === 1) return Promise.reject(Error('async telemetry down'))
      throw Error('sync telemetry down')
    },
  }
  const unhandled = []
  const onUnhandled = e => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.removeListener('unhandledRejection', onUnhandled))

  const off = attachNativeAgentExecution(ctx, evidence)
  t.after(off)
  for (let i = 0; i < 6; i++) {
    for (const fn of listeners['subagent/start']) assert.equal(fn(infoFor('r-' + i, 'c-' + i)), undefined)
    for (const fn of listeners['subagent/end']) assert.equal(fn(infoFor('r-' + i, 'c-' + i, { stopReason: 'completed' })), undefined)
  }
  await new Promise(r => setTimeout(r, 50))
  assert.ok(calls >= 4)
  assert.deepEqual(unhandled, [])
  const beforeOff = calls
  off()
  off() // idempotent disposer
  for (const fn of listeners['subagent/start']) fn(infoFor('r-after-off', 'c-after-off'))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(calls, beforeOff, 'closed producer ignores late invocations even if host still calls stale fn')
})

test('review updates only observed runs idempotently, supports accepted->rework, never fabricates reworkCount or execution', async t => {
  const h = nativeHarness(t, {})
  const svc = h.service()
  const t0 = Date.now() - 60000
  // Two observed external runs under REC_UUID, one recommendation-only run, one unrelated run.
  assert.equal((await svc.record({ runId: 'rev-run-a', recommendationId: REC_UUID, startedMs: t0, endedMs: t0 + 100, status: 'completed' })).accepted, true)
  assert.equal((await svc.record({ runId: 'rev-run-b', recommendationId: REC_UUID, startedMs: t0, endedMs: t0 + 200, status: 'failed', stopReason: 'error', errorCategory: 'process' })).accepted, true)
  assert.equal((await svc.record({ runId: 'rev-rec-only', recommendationId: REC_UUID, recommendedAgent: 'codex' })).accepted, true)
  assert.equal((await svc.record({ runId: 'rev-other', recommendationId: REC_UUID_2, startedMs: t0, status: 'running' })).accepted, true)

  assert.deepEqual(await svc.review({ recommendationId: REC_UUID, outcome: 'accepted' }), { accepted: true, updated: 2, truncated: false })
  for (const id of ['rev-run-a', 'rev-run-b']) {
    const [r] = await svc.inspect({ runId: id })
    assert.equal(r.reviewOutcome, 'accepted')
    assert.equal(r.reworkCount, null)
  }
  const [onlyBefore] = await svc.inspect({ runId: 'rev-rec-only' })
  assert.equal(onlyBefore.reviewOutcome, null)
  assert.equal(onlyBefore.status, 'unknown')
  assert.equal(onlyBefore.executionObserved, false)

  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  const eventsBefore = db.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
    WHERE s.kind='agent-execution' AND s.id LIKE 'rev-run-%'`).get().n
  db.close()

  // Same verdict repeated is a no-op write-wise (idempotent).
  assert.deepEqual(await svc.review({ recommendationId: REC_UUID, outcome: 'accepted' }), { accepted: true, updated: 0, truncated: false })
  const db2 = new DatabaseSync(h.databasePath, { readOnly: true })
  const eventsAfter = db2.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
    WHERE s.kind='agent-execution' AND s.id LIKE 'rev-run-%'`).get().n
  db2.close()
  assert.equal(eventsAfter, eventsBefore)

  // accepted -> rework updates verdict, keeps reworkCount null (unknown, not fabricated).
  assert.deepEqual(await svc.review({ recommendationId: REC_UUID, outcome: 'rework' }), { accepted: true, updated: 2, truncated: false })
  for (const [id, status] of [['rev-run-a', 'completed'], ['rev-run-b', 'failed']]) {
    const [r] = await svc.inspect({ runId: id })
    assert.equal(r.reviewOutcome, 'rework')
    assert.equal(r.reworkCount, null)
    assert.equal(r.status, status)
  }
  const [other] = await svc.inspect({ runId: 'rev-other' })
  assert.equal(other.reviewOutcome, null)

  // Unknown recommendationId and invalid inputs never create rows.
  assert.deepEqual(await svc.review({ recommendationId: 'rec-unknown-none', outcome: 'accepted' }), { accepted: true, updated: 0, truncated: false })
  for (const bad of [
    {}, { recommendationId: REC_UUID }, { recommendationId: REC_UUID, outcome: 'pass' },
    { recommendationId: '../bad', outcome: 'accepted' },
    { recommendationId: REC_UUID, outcome: 'rework', extra: 1 },
  ]) assert.deepEqual(await svc.review(bad), { accepted: false, reason: 'invalid' })
})

test('review never rejects when storage query fails', async () => {
  const svc = createAgentExecutionEvidence({
    writer: { query: async () => { throw Error('db down') }, push: () => true },
  })
  assert.deepEqual(await svc.review({ recommendationId: REC_UUID, outcome: 'rework' }), { accepted: false, reason: 'unavailable' })
})

test('catalog arriving between start and end fills recommendationId on end without rewriting execution', async t => {
  const h = nativeHarness(t, {})
  h.emitSubagent('subagent/start', infoFor('run-mid-cat', 'child-mid-cat'))
  const started = await h.waitForRun('run-mid-cat', r => r.status === 'running')
  assert.equal(started.recommendationId, null)
  h.emitSessionEvent('parent-dsh-sess', {
    mode: 'external', childId: 'child-mid-cat', label: `[route-${REC_UUID}] late tag`,
  }, { seq: 50 })
  h.emitSubagent('subagent/end', infoFor('run-mid-cat', 'child-mid-cat', { stopReason: 'completed' }))
  const ended = await h.waitForRun('run-mid-cat', r => r.status === 'completed')
  assert.equal(ended.recommendationId, REC_UUID)
  assert.equal(ended.startedMs, started.startedMs)
  assert.equal(ended.actualModel, null)
})

test('Codex and Kimi ACP one-shot native runs never produce externalSessionId (info.id stays nativeRunId only)', async t => {
  const agentProviders = { list: () => codexDescriptors() }
  const h = nativeHarness(t, { services: { agentProviders } })
  const cases = [
    ['codex-oneshot-run', 'codex-child-one', 'codex-native', 'codex', 'gpt-5.2-codex'],
    ['kimi-oneshot-run', 'kimi-acp-session-child', 'kimi-acp-native', 'kimi-acp', 'kimi-code/k2-model'],
  ]
  for (const [runId, childId, provider] of cases) {
    // Include catalog and an untrusted externalSessionId-shaped extra field on info; neither is a verified ExternalSession.
    h.emitSessionEvent('parent-dsh-sess', { mode: 'external', childId, label: `[route-${REC_UUID}] one-shot task` }, { seq: runId.length })
    h.emitSubagent('subagent/start', infoFor(runId, childId, {
      provider, externalSessionId: 'unverified-info-external-session', externalSession: { id: 'unverified' },
    }))
    h.emitSubagent('subagent/end', infoFor(runId, childId, {
      provider, stopReason: 'completed', externalSessionId: 'unverified-info-external-session',
    }))
    const row = await h.waitForRun(runId, r => r.status === 'completed')
    assert.equal(row.nativeRunId, childId)
    assert.equal(row.sessionId, 'parent-dsh-sess')
    assert.equal(row.externalSessionId, null)
    assert.equal(row.recommendationId, REC_UUID)
    assert.equal(row.actualModel, null)
  }
  for (const [, childId, provider, agentId, staticModel] of cases) {
    const [row] = await h.inspect({ sessionId: 'parent-dsh-sess' }).then(rows => rows.filter(r => r.nativeRunId === childId))
    assert.ok(row, provider + ' row present')
    assert.equal(row.actualAgent, agentId)
    assert.equal(row.selectedModel, staticModel)
    assert.equal(row.externalSessionId, null)
  }
})
