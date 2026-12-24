import { mkdtemp, rm } from 'node:fs/promises'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply as routingApply } from '../index.js'
import { openRoutingStore } from '../routing-store.js'
import { apply as observabilityApply } from '../../dsh-observability/index.js'

const codexAgent = {
  id: 'codex', runtime: 'codex', enabled: true, providerId: 'codex-provider',
  provider: 'codex', toolName: 'codex_subagent', model: 'codex-static',
  capabilities: { tools: true, contextWindow: 16000 },
}

function providerCapabilities(providerId) {
  return {
    providerId, runtime: 'codex', protocol: 'codex', protocolVersion: '1',
    operations: {
      submit: 'supported', finalResult: 'supported', structuredEvents: 'supported', cancel: 'supported',
      dispose: 'supported', explicitModel: 'unsupported', resume: 'unsupported', usage: 'unknown', cost: 'unknown',
    },
    content: { text: true, image: false, resource: null },
    executionLocation: 'local', inferenceLocation: 'remote', eventKinds: ['message'], limitations: ['one-shot'],
  }
}

function providerDescriptor() {
  return {
    id: codexAgent.providerId, adapter: 'fixture', runtime: 'codex', enabled: true, advisory: true,
    provider: codexAgent.provider, staticModel: codexAgent.model,
    execution: 'requires-adapter-authorization', fallback: 'none',
    capabilities: providerCapabilities(codexAgent.providerId),
  }
}

function baseSelectArgs() {
  return { task: 'review', summary: 'Review deployment', tokens: 1000, tools: false, images: false, localOnly: false }
}

function makeHost(t) {
  const services = new Map()
  const hooks = {}
  const tools = new Map()
  const routes = {}
  const routeOwners = new Map()
  const root = { id: 'parent-dsh-host-1', header: { version: 4 }, isOwnSeq: () => true }
  const sessions = new Map([[root.id, root]])
  let extraServices = {}

  function makeCtx(plugin, pluginEffects) {
    return {
      baseUrl: 'http://127.0.0.1',
      on(name, fn, opts) {
        const entry = { plugin, fn, opts }
        ;(hooks[name] ??= []).push(entry)
        return () => {
          const list = hooks[name] ?? []
          const idx = list.indexOf(entry)
          if (idx >= 0) list.splice(idx, 1)
        }
      },
      effect(fn) {
        const off = fn()
        if (typeof off === 'function') pluginEffects.push(off)
        return off
      },
      provide(name, value) {
        services.set(name, value)
        return () => { if (services.get(name) === value) services.delete(name) }
      },
      get(name) {
        if (Object.hasOwn(extraServices, name)) return extraServices[name]
        return services.get(name)
      },
      inject(keys, fn) {
        fn({
          effect: fn2 => {
            const off = fn2()
            if (typeof off === 'function') pluginEffects.push(off)
            return off
          },
          sessionProjections: { onEventChanged: () => () => {} },
          tools: { register: def => { tools.set(def.name, def); return () => { if (tools.get(def.name) === def) tools.delete(def.name) } } },
          webServer: {
            register: route => {
              routes[route.path] = route
              routeOwners.set(route.path, plugin)
              return () => { if (routes[route.path] === route) { delete routes[route.path]; routeOwners.delete(route.path) } }
            },
          },
        })
      },
      sessions,
      sessionProjections: { getProjections: () => ({ values: {} }) },
      llm: { resolveModelInfo: async () => ({}) },
      tokenMeter: { estimateMessage: () => 4 },
      tools: { register: definition => {
        tools.set(definition.name, definition)
        return () => { if (tools.get(definition.name) === definition) tools.delete(definition.name) }
      } },
      systemPrompt: { section: () => () => {} },
    }
  }

  async function mountPlugin(plugin, fn) {
    const pluginEffects = []
    fn(makeCtx(plugin, pluginEffects))
    let done = false
    return async () => {
      if (done) return
      done = true
      for (const off of pluginEffects.splice(0).reverse()) { try { await off?.() } catch {} }
      for (const name of Object.keys(hooks)) hooks[name] = hooks[name].filter(entry => entry.plugin !== plugin)
      for (const [path, owner] of [...routeOwners]) if (owner === plugin) {
        delete routes[path]
        routeOwners.delete(path)
      }
    }
  }

  return {
    services, hooks, tools, routes, root,
    setExtraServices(map) { extraServices = { ...extraServices, ...map } },
    mountObservability: config => mountPlugin('observability', ctx => observabilityApply(ctx, config)),
    mountRouting: config => mountPlugin('routing', ctx => routingApply(ctx, config)),
    mountManual: (name, fn) => mountPlugin(name, fn),
    emitSync(name, ...args) {
      for (const { fn } of [...(hooks[name] ?? [])]) fn(...args)
    },
    async emitSession(session, type, data, seq) {
      const pending = []
      for (const { fn } of [...(hooks['session/event'] ?? [])]) {
        const r = fn(session, { seq, time: Date.now(), type, data })
        if (r && typeof r.then === 'function') pending.push(Promise.resolve(r).catch(() => {}))
      }
      await Promise.all(pending)
    },
    async postOutcome(body, { peer = { principal: { kind: 'owner' } }, method = 'POST' } = {}) {
      const route = routes['/model-routing/outcome']
      assert.ok(route, '/model-routing/outcome route must be registered')
      const req = {
        method, url: '/model-routing/outcome',
        async *[Symbol.asyncIterator]() { if (body !== undefined) yield JSON.stringify(body) },
      }
      const res = { status: 0, body: null, writeHead(code) { this.status = code }, end(text) { this.body = JSON.parse(text) } }
      await route.handler(req, res, peer)
      return res
    },
    async getRoutingState(query = '') {
      const route = routes['/model-routing/state']
      assert.ok(route, '/model-routing/state route must be registered')
      const res = { status: 0, body: null, writeHead(code) { this.status = code }, end(text) { this.body = JSON.parse(text) } }
      await route.handler({ method: 'GET', url: '/model-routing/state' + query }, res, { principal: { kind: 'owner' } })
      assert.equal(res.status, 200)
      return res.body
    },
  }
}

async function crossFixture(t, { withObservability = true, obsConfig = {}, routeConfig = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'routing-obs-exec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const host = makeHost(t)
  const providerDesc = providerDescriptor()
  const agentProviders = {
    list: () => [{ ...providerDesc }],
    discover: async id => {
      assert.equal(id, codexAgent.providerId)
      return providerDesc
    },
  }
  host.setExtraServices({ agentProviders })

  const routingDb = join(dir, 'routing.sqlite3')
  const routingConfig = {
    routes: [], agents: [codexAgent], databasePath: routingDb, logFile: join(dir, 'legacy.jsonl'),
    respectHostAuthorization: false, ...routeConfig,
  }
  const obsDatabasePath = join(dir, 'observability.sqlite3')
  const obsConfigFull = {
    databasePath: obsDatabasePath, profile: 'cross-test', retentionDays: 30,
    workflowTrace: { enabled: false }, agentExecution: { enabled: true }, ...obsConfig,
  }

  let unmountRouting = await host.mountRouting(routingConfig)
  let unmountObs = withObservability ? await host.mountObservability(obsConfigFull) : null
  t.after(async () => { await unmountObs?.(); await unmountRouting?.() })

  return {
    host, dir, routingDb, obsDatabasePath, routingConfig, obsConfigFull,
    service: name => host.services.get(name),
    async select(extra = {}) {
      return host.tools.get('select_subagent_model').execute(
        { ...baseSelectArgs(), ...extra }, { agent: { session: host.root }, callId: 'tool-call-1' },
      )
    },
    async unmountRoutingNow() { await unmountRouting?.(); unmountRouting = null },
    async remountRouting() { await unmountRouting?.(); unmountRouting = await host.mountRouting(routingConfig) },
    async unmountObservabilityNow() { await unmountObs?.(); unmountObs = null },
    async remountObservability() {
      await unmountObs?.()
      unmountObs = await host.mountObservability(obsConfigFull)
    },
  }
}

async function waitUntil(check, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise(r => setTimeout(r, 10))
  }
  throw Error('Timed out waiting for cross-plugin condition')
}

function readSpanCount(dbPath, runId) {
  if (!existsSync(dbPath)) return 0
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='spans'").get()) return 0
    return runId === undefined
      ? db.prepare("SELECT count(*) AS n FROM spans WHERE kind='agent-execution'").get().n
      : db.prepare("SELECT count(*) AS n FROM spans WHERE kind='agent-execution' AND id=?").get(runId).n
  } finally {
    db.close()
  }
}

test('cross-plugin end-to-end: strict Codex -> native external run -> owner verdict review, dedup and no model misrecord', async t => {
  const canarySummary = 'CANARY_TASK_SUMMARY_DO_NOT_LEAK'
  const canaryLabel = 'CANARY_EXTERNAL_LABEL_PROMPT_TEXT'
  const f = await crossFixture(t)
  const { host } = f

  assert.equal(typeof f.service('routingRecommendations')?.inspect, 'function')
  assert.equal(typeof f.service('agentExecutionEvidence')?.review, 'function')

  const out = await f.select({ strictAgent: 'codex', strictModel: 'codex-static', summary: canarySummary })
  assert.equal(out.route, null)
  assert.equal(out.agentRoute.agentId, 'codex')
  const recId = out.recommendationId
  assert.ok(recId)
  assert.equal(out.descriptionPrefix, `[route-${recId}]`)

  const recInfo = await f.service('routingRecommendations').inspect(recId)
  assert.deepEqual(Object.keys(recInfo).sort(),
    ['recommendationId', 'recommendedAgent', 'recommendedModel', 'requestedAgent', 'requestedModel'].sort())
  assert.deepEqual(recInfo, {
    recommendationId: recId, requestedAgent: 'codex', requestedModel: 'codex-static',
    recommendedAgent: 'codex', recommendedModel: 'codex-static',
  })

  const childId = 'external-child-codex-01'
  await host.emitSession(host.root, 'subagent/catalog', {
    version: 3, childId, mode: 'external', label: `${out.descriptionPrefix} ${canaryLabel}`,
  }, 1)

  const nativeInfo = {
    runId: 'native-run-codex-1', provider: 'codex', parentSessionId: host.root.id, id: childId, local: false,
  }
  host.emitSync('subagent/start', { ...nativeInfo })
  const evidence = () => f.service('agentExecutionEvidence')
  const started = await waitUntil(async () => {
    const rows = await evidence().inspect({ runId: nativeInfo.runId })
    return rows[0]?.status === 'running' ? rows[0] : null
  })
  assert.equal(started.nativeRunId, childId)
  assert.equal(started.sessionId, host.root.id)
  assert.equal(started.externalSessionId, null)
  assert.equal(started.recommendationId, recId)
  assert.equal(started.requestedAgent, 'codex')
  assert.equal(started.requestedModel, 'codex-static')
  assert.equal(started.recommendedAgent, 'codex')
  assert.equal(started.recommendedModel, 'codex-static')
  assert.equal(started.actualAgent, 'codex-provider')
  assert.equal(started.runtime, 'codex')
  assert.equal(started.selectedModel, 'codex-static')
  assert.equal(started.actualModel, null)
  assert.equal(started.usage, null)
  assert.equal(started.cost, null)

  host.emitSync('subagent/end', { ...nativeInfo, stopReason: 'completed' })
  const completed = await waitUntil(async () => {
    const rows = await evidence().inspect({ runId: nativeInfo.runId })
    return rows[0]?.status === 'completed' ? rows[0] : null
  })
  assert.equal(completed.actualModel, null)
  assert.equal(completed.selectedModel, 'codex-static')
  assert.equal(completed.stopReason, 'completed')
  assert.equal(completed.cleanup, 'quiescent')
  assert.ok(Number.isSafeInteger(completed.latencyMs) && completed.latencyMs >= 0)

  // Late event on a second external run: end arrives before start without inventing start timestamps.
  const lateInfo = { runId: 'native-run-codex-late', provider: 'codex', parentSessionId: host.root.id, id: 'external-child-late', local: false }
  host.emitSync('subagent/end', { ...lateInfo, stopReason: 'aborted' })
  await waitUntil(async () => (await evidence().inspect({ runId: lateInfo.runId }))[0]?.status === 'cancelled')
  host.emitSync('subagent/start', lateInfo)
  const lateRow = await waitUntil(async () => {
    const [r] = await evidence().inspect({ runId: lateInfo.runId })
    return r?.startedMs != null ? r : null
  })
  assert.equal(lateRow.status, 'cancelled')
  assert.equal(lateRow.externalSessionId, null)
  assert.equal(lateRow.actualModel, null)
  assert.equal(readSpanCount(f.obsDatabasePath, lateInfo.runId), 1)

  // Duplicate start/end are idempotent; native run identity and actualModel stay fixed.
  host.emitSync('subagent/start', { ...nativeInfo })
  host.emitSync('subagent/end', { ...nativeInfo, stopReason: 'error' })
  await new Promise(r => setTimeout(r, 25))
  const afterDup = await evidence().inspect({ runId: nativeInfo.runId })
  assert.equal(afterDup.length, 1)
  assert.equal(afterDup[0].status, 'completed')
  assert.equal(afterDup[0].endedMs, completed.endedMs)

  // Owner verdicts accepted -> rework -> accepted write review into evidence; repeat is idempotent.
  for (const verdict of ['accepted', 'rework', 'accepted']) {
    const res = await host.postOutcome({ recommendationId: recId, verdict })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true, recommendationId: recId, verdict })
    await waitUntil(async () => {
      const [r] = await evidence().inspect({ runId: nativeInfo.runId })
      return r?.reviewOutcome === verdict
    })
  }
  const repeat = await host.postOutcome({ recommendationId: recId, verdict: 'accepted' })
  assert.equal(repeat.status, 200)

  // Allow the review bridge to finish if any background work existed (it is awaited inline anyway).
  const finalEvidence = (await evidence().inspect({ runId: nativeInfo.runId }))[0]
  assert.equal(finalEvidence.reviewOutcome, 'accepted')
  assert.equal(finalEvidence.reworkCount, null)

  const obsDb = new DatabaseSync(f.obsDatabasePath, { readOnly: true })
  try {
    const eventCount = obsDb.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
      WHERE s.kind='agent-execution' AND s.id=?`).get(nativeInfo.runId).n
    // 1 start + 1 end + 3 effective review verdict writes (final repeated accepted is no-op).
    assert.equal(eventCount, 5)
  } finally {
    obsDb.close()
  }

  const state = await host.getRoutingState('?kind=delegation-executed&limit=100')
  assert.equal(state.rows.length, 0)
  assert.equal(state.summary.byKind['delegation-executed'] ?? 0, 0)
  assert.ok((state.summary.byKind['delegation-outcome'] ?? 0) >= 4)

  await f.unmountRoutingNow()
  for (const suffix of ['', '-wal', '-shm']) {
    if (!existsSync(f.obsDatabasePath + suffix)) continue
    const bytes = readFileSync(f.obsDatabasePath + suffix)
    for (const canary of [canarySummary, canaryLabel]) assert.equal(bytes.includes(Buffer.from(canary)), false, canary)
  }
})

test('routingRecommendations.inspect strict whitelist, latest valid candidate and lifecycle cleanup', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'routing-inspect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const dbPath = join(dir, 'routing.sqlite3')
  const legacy = join(dir, 'legacy.jsonl')
  const seed = await openRoutingStore(dbPath, legacy)
  const idMain = '123e4567-e89b-12d3-a456-426614174000'
  const idObjModel = '223e4567-e89b-12d3-a456-426614174001'
  seed.insert({ id: 'r-old', kind: 'delegation-recommendation', recommendationId: idMain, sessionId: 'p1',
    requestedAgent: 'old-agent', requestedModel: 'old-model', agentRoute: { agentId: 'old-selected', model: 'old-rec-model' } })
  // Non-recommendation rows on same recommendationId must be ignored.
  seed.insert({ id: 'o-later', kind: 'delegation-outcome', recommendationId: idMain, sessionId: 'p1', verdict: 'accepted', requestedModel: 'outcome-model' })
  seed.insert({ id: 'r-new', kind: 'delegation-recommendation', recommendationId: idMain, sessionId: 'p1',
    requestedAgent: 'codex', requestedModel: 'codex-static', agentRoute: { agentId: 'codex', model: 'rec-model' },
    executed: { provider: 'p', model: 'actual-model-must-not-be-used' }, selectedAgent: 'sel-should-not-win',
    summary: 'PRIVATE_SUMMARY', task: 'PRIVATE_TASK', route: { provider: 'private', model: 'private-route' },
    diagnostics: { secret: 'DIAGNOSTIC_SECRET' } })
  // Newest row with mismatched payload recommendationId is invalid and skipped in favor of r-new.
  seed.insert({ id: 'r-mismatch', kind: 'delegation-recommendation', recommendationId: idMain, sessionId: 'p1',
    requestedAgent: 'wrong-id-row', requestedModel: 'wrong' })
  seed.insert({ id: 'r-obj', kind: 'delegation-recommendation', recommendationId: idObjModel, sessionId: 'p1',
    requestedAgent: 'codex', requestedModel: { provider: 'nested', model: 'nested-model-secret' },
    agentRoute: { agentId: 'codex', model: 'agent-route-model' } })
  seed.close()

  const rawDb = new DatabaseSync(dbPath)
  rawDb.exec(`UPDATE routing_events SET payload=json_set(payload,'$.recommendationId','other-payload-id') WHERE event_id='r-mismatch'`)
  rawDb.close()

  const host = makeHost(t)
  const unmount = await host.mountRouting({
    routes: [], agents: [codexAgent], databasePath: dbPath, logFile: legacy, respectHostAuthorization: false,
  })
  const svc = host.services.get('routingRecommendations')
  assert.ok(svc)

  const main = await svc.inspect(idMain)
  assert.deepEqual(main, {
    recommendationId: idMain, requestedAgent: 'codex', requestedModel: 'codex-static',
    recommendedAgent: 'codex', recommendedModel: 'rec-model',
  })
  assert.deepEqual(Object.keys(main).sort(),
    ['recommendationId', 'recommendedAgent', 'recommendedModel', 'requestedAgent', 'requestedModel'].sort())

  const obj = await svc.inspect(idObjModel)
  assert.equal(obj.requestedModel, null)
  assert.equal(obj.recommendedModel, 'agent-route-model')
  assert.ok(!JSON.stringify(obj).includes('nested-model-secret'))

  for (const bad of ['', '../bad', 'bad id', 'a/b', 'x'.repeat(181), null, undefined, 123, {}, ['id']])
    assert.equal(await svc.inspect(bad), null)
  assert.equal(await svc.inspect('323e4567-e89b-12d3-a456-426614174002'), null)

  await unmount()
  assert.equal(host.services.get('routingRecommendations'), undefined)
  assert.equal(await svc.inspect(idMain), null, 'retained reference after unload fails closed to null')
})

test('outcome review bridge tolerates missing, throwing, rejecting or hanging review and gates on persist success', async t => {
  for (const mode of ['absent', 'throw', 'reject', 'hang']) {
    const host = makeHost(t)
    host.setExtraServices({ agentProviders: { list: () => [providerDescriptor()], discover: async () => providerDescriptor() } })
    const reviewCalls = []
    const mockEvidence = {
      review(input) {
        reviewCalls.push(input)
        if (mode === 'throw') throw Error('sync review boom')
        if (mode === 'reject') return Promise.reject(Error('async review boom'))
        if (mode === 'hang') return new Promise(() => {})
        return Promise.resolve({ accepted: true, updated: 0 })
      },
    }
    const unhandled = []
    const onUnhandled = e => unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    t.after(() => process.removeListener('unhandledRejection', onUnhandled))

    const dir = await mkdtemp(join(tmpdir(), 'outcome-review-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const unmount = await host.mountRouting({
      routes: [], agents: [codexAgent], databasePath: join(dir, 'r.sqlite3'), logFile: join(dir, 'l.jsonl'),
      respectHostAuthorization: false,
    })
    if (mode !== 'absent') host.setExtraServices({ agentExecutionEvidence: mockEvidence })

    const selection = await host.tools.get('select_subagent_model').execute(
      { ...baseSelectArgs(), strictAgent: 'codex', strictModel: 'codex-static' },
      { agent: { session: host.root }, callId: 'c' },
    )
    assert.ok(selection.recommendationId)

    // Non-owner, wrong method, invalid verdict, unknown recommendation: review is never invoked.
    assert.equal((await host.postOutcome({ recommendationId: selection.recommendationId, verdict: 'accepted' }, { peer: { principal: { kind: 'user' } } })).status, 403)
    assert.equal((await host.postOutcome({ recommendationId: selection.recommendationId, verdict: 'accepted' }, { method: 'GET' })).status, 405)
    assert.equal((await host.postOutcome({ recommendationId: selection.recommendationId, verdict: 'bad' })).status, 400)
    assert.equal((await host.postOutcome({ recommendationId: '123e4567-e89b-12d3-a456-426614174099', verdict: 'accepted' })).status, 404)
    assert.equal(reviewCalls.length, 0)

    const startedAt = Date.now()
    const res = await host.postOutcome({ recommendationId: selection.recommendationId, verdict: 'rework' })
    const elapsed = Date.now() - startedAt
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true, recommendationId: selection.recommendationId, verdict: 'rework' })
    assert.ok(elapsed < 1800, `${mode} bounded wait too long: ${elapsed}ms`)
    if (mode === 'absent') assert.equal(reviewCalls.length, 0)
    else assert.deepEqual(reviewCalls, [{ recommendationId: selection.recommendationId, outcome: 'rework' }])

    // Verdict was persisted in Routing's own store.
    const state = await host.getRoutingState('?kind=delegation-outcome&limit=10')
    assert.equal(state.rows.length, 1)
    assert.equal(state.rows[0].verdict, 'rework')
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(unhandled, [])
    await unmount()
  }
})

test('outcome bridge never manufactures execution facts on recommendation-only or unknown runs', async t => {
  const f = await crossFixture(t)
  const out = await f.select({ strictAgent: 'codex', strictModel: 'codex-static' })
  const res = await f.host.postOutcome({ recommendationId: out.recommendationId, verdict: 'accepted' })
  assert.equal(res.status, 200)
  const rows = await f.service('agentExecutionEvidence').inspect({ recommendationId: out.recommendationId })
  assert.deepEqual(rows, [], 'verdict without observed execution creates no execution span')
  assert.equal(readSpanCount(f.obsDatabasePath), 0)

  // Also with a recommendation-only span written explicitly, review must not turn it into execution.
  await f.service('agentExecutionEvidence').record({ runId: 'rec-only-manual', recommendationId: out.recommendationId, recommendedAgent: 'codex' })
  assert.equal((await f.host.postOutcome({ recommendationId: out.recommendationId, verdict: 'rework' })).status, 200)
  const after = await f.service('agentExecutionEvidence').inspect({ recommendationId: out.recommendationId })
  assert.equal(after.length, 1)
  assert.equal(after[0].executionObserved, false)
  assert.equal(after[0].status, 'unknown')
  assert.equal(after[0].reviewOutcome, null)
})

test('selection and outcome work without Observability; independent unmount and remount clean services and keep persisted correlation', async t => {
  const f = await crossFixture(t, { withObservability: false })
  assert.equal(f.service('agentExecutionEvidence'), undefined)
  assert.equal(typeof f.service('routingRecommendations')?.inspect, 'function')

  const outNoObs = await f.select({ strictAgent: 'codex', strictModel: 'codex-static' })
  assert.ok(outNoObs.recommendationId)
  const outcomeNoObs = await f.host.postOutcome({ recommendationId: outNoObs.recommendationId, verdict: 'accepted' })
  assert.deepEqual(outcomeNoObs.body, { ok: true, recommendationId: outNoObs.recommendationId, verdict: 'accepted' })

  // Mount Observability later while Routing is already running.
  let unmountObs = await f.host.mountObservability(f.obsConfigFull)
  t.after(() => unmountObs())
  assert.ok(f.service('agentExecutionEvidence'))

  const out = await f.select({ strictAgent: 'codex', strictModel: 'codex-static' })
  const recId = out.recommendationId
  const childId = 'child-remount-1'
  await f.host.emitSession(f.host.root, 'subagent/catalog', {
    mode: 'external', childId, label: `${out.descriptionPrefix} external`,
  }, 1)
  const info = { runId: 'native-remount-run', provider: 'codex', parentSessionId: f.host.root.id, id: childId, local: false }
  f.host.emitSync('subagent/start', info)
  f.host.emitSync('subagent/end', { ...info, stopReason: 'completed' })
  const evidence = () => f.service('agentExecutionEvidence')
  await waitUntil(async () => (await evidence().inspect({ runId: info.runId }))[0]?.status === 'completed')
  const firstCount = readSpanCount(f.obsDatabasePath)

  // Unmount Observability only: native listeners removed, service gone, Routing selection/outcome still healthy.
  await unmountObs(); unmountObs = null
  assert.equal(f.service('agentExecutionEvidence'), undefined)
  assert.equal(f.service('routingRecommendations') !== undefined, true)
  assert.equal((f.host.hooks['subagent/start'] ?? []).filter(e => e.plugin === 'observability').length, 0)
  const outWhileOff = await f.select({ strictAgent: 'codex', strictModel: 'codex-static' })
  assert.equal((await f.host.postOutcome({ recommendationId: outWhileOff.recommendationId, verdict: 'rework' })).status, 200)
  f.host.emitSync('subagent/start', { ...info, runId: 'run-while-obs-off' })
  await new Promise(r => setTimeout(r, 30))
  assert.equal(readSpanCount(f.obsDatabasePath), firstCount, 'disabled/unmounted Observability records nothing')

  // Remount Observability on the same DB: prior run is still correlated and review from Routing reaches it.
  unmountObs = await f.host.mountObservability(f.obsConfigFull)
  const prior = (await evidence().inspect({ runId: info.runId }))[0]
  assert.equal(prior.status, 'completed')
  assert.equal(prior.recommendationId, recId)

  assert.equal((await f.host.postOutcome({ recommendationId: recId, verdict: 'rework' })).status, 200)
  await waitUntil(async () => (await evidence().inspect({ runId: info.runId }))[0]?.reviewOutcome === 'rework')
  assert.equal(readSpanCount(f.obsDatabasePath, info.runId), 1, 'remount/review never duplicates run span')
})


test('Agent V2 learns accepted/rework only from completed matching execution with known actualModel', async t => {
  const scored = { ...codexAgent, scores: { review: 95, reasoning: 90, coding: 90, context: 90 } }
  const f = await crossFixture(t, { routeConfig: {
    engineVersion: 'v2-shadow', agents: [scored], v2: { learning: true, minSamples: 1 },
  } })
  async function select() {
    return f.select({ strictAgent: 'codex', strictModel: 'codex-static' })
  }
  async function execute(recId, runId, actualModel, actualAgent = 'codex-provider') {
    const now = Date.now()
    await f.service('agentExecutionEvidence').record({
      runId, sessionId: f.host.root.id, recommendationId: recId,
      requestedAgent: 'codex', requestedModel: 'codex-static', recommendedAgent: 'codex', recommendedModel: 'codex-static',
      actualAgent, runtime: 'codex', actualModel, selectedModel: 'codex-static',
      startedMs: now - 20, endedMs: now, status: 'completed', stopReason: 'completed',
    })
  }
  function row(out) {
    return out.agentShadow.ranking.find(candidate => candidate.agentId === 'codex')
  }

  const unknownModel = await select()
  await execute(unknownModel.recommendationId, 'agent-v2-unknown-model', null)
  await f.host.postOutcome({ recommendationId: unknownModel.recommendationId, verdict: 'accepted' })
  const notLearned = await select()
  assert.equal(row(notLearned).samples, 0)
  assert.equal(row(notLearned).learned, false)
  assert.equal(row(notLearned).calls, 1)

  const accepted = await select()
  await execute(accepted.recommendationId, 'agent-v2-accepted', 'codex-static')
  await f.host.postOutcome({ recommendationId: accepted.recommendationId, verdict: 'accepted' })
  const learned = await select()
  assert.equal(row(learned).samples, 1)
  assert.equal(row(learned).learned, true)
  const acceptedQuality = row(learned).components.quality

  await f.host.postOutcome({ recommendationId: accepted.recommendationId, verdict: 'rework' })
  const reworked = await select()
  assert.equal(row(reworked).samples, 1)
  assert.equal(row(reworked).components.quality < acceptedQuality, true)

  const mismatch = await select()
  await execute(mismatch.recommendationId, 'agent-v2-mismatch', 'codex-static', 'other-provider')
  await f.host.postOutcome({ recommendationId: mismatch.recommendationId, verdict: 'accepted' })
  const isolated = await select()
  assert.equal(row(isolated).samples, 1)
  assert.equal(row(isolated).calls, 2)
})
