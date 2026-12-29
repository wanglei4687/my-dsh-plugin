import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { apply } from '../index.js'
import { openRoutingStore } from '../routing-store.js'

const routeA = {
  provider: 'local', model: 'native-a', tier: 'frontier', local: true,
  tools: true, images: true, contextWindow: 16000,
  capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 },
}
const routeB = { ...routeA, model: 'native-b', local: false }
const baseArgs = { task: 'review', summary: 'Review deployment', tokens: 1000, tools: false, images: false, localOnly: false }
const codexAgent = {
  id: 'codex', runtime: 'codex', enabled: true, providerId: 'codex-provider',
  provider: 'codex', toolName: 'codex_subagent', model: 'codex-static',
  capabilities: { tools: true, contextWindow: 16000, workspaces: ['workspace-a'] },
}
const kimiAgent = {
  id: 'kimi-code', runtime: 'acp', enabled: true, providerId: 'kimi-provider',
  provider: 'kimi', toolName: 'kimi_subagent', defaultModel: 'kimi-default',
  capabilities: { tools: true, contextWindow: 16000 },
}

function providerCapabilities(providerId, runtime = 'codex', overrides = {}) {
  return {
    providerId, runtime, protocol: runtime === 'codex' ? 'codex' : 'ACP', protocolVersion: '1',
    operations: {
      submit: 'supported', finalResult: 'supported', structuredEvents: 'supported', cancel: 'supported',
      dispose: 'supported', explicitModel: 'unsupported', resume: 'unsupported', usage: 'unknown', cost: 'unknown',
    },
    content: { text: true, image: false, resource: null },
    executionLocation: 'local', inferenceLocation: 'remote', eventKinds: ['message'], limitations: ['one-shot'],
    ...overrides,
    operations: {
      submit: 'supported', finalResult: 'supported', structuredEvents: 'supported', cancel: 'supported',
      dispose: 'supported', explicitModel: 'unsupported', resume: 'unsupported', usage: 'unknown', cost: 'unknown',
      ...overrides.operations,
    },
    content: { text: true, image: false, resource: null, ...overrides.content },
  }
}

function providerDescriptor(agent, overrides = {}) {
  const runtime = agent.runtime === 'codex' ? 'codex' : 'kimi-code'
  return {
    id: agent.providerId, adapter: 'fixture', runtime, enabled: true, advisory: true,
    provider: agent.provider, staticModel: agent.model ?? agent.defaultModel ?? null,
    execution: 'requires-adapter-authorization', fallback: 'none',
    capabilities: providerCapabilities(agent.providerId, runtime, overrides.capabilities),
    ...overrides,
    capabilities: providerCapabilities(agent.providerId, runtime, overrides.capabilities),
  }
}

async function fixture(t, config = {}, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-agent-routing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = config.databasePath ?? join(dir, 'routing.sqlite3')
  const tools = new Map()
  const services = new Map()
  const effects = []
  const discoverCalls = []
  const executionCalls = []
  const traceEvents = []
  const modelInfoCalls = []
  const providerRows = (options.providers ?? []).map(row => ({ ...row }))
  let stateRoute
  let disposed = false
  const root = { id: 'root', header: {}, isOwnSeq: () => true }
  const allowed = (config.routes ?? []).map(route => ({ provider: route.provider, model: route.model }))
  const service = options.withoutProviderService ? null : {
    list: () => providerRows.map(({ capabilities, ...descriptor }) => ({ ...descriptor })),
    discover: async (id, signal) => {
      discoverCalls.push(id)
      const row = providerRows.find(candidate => candidate.id === id)
      if (!row) throw Error('Unknown provider')
      if (options.discover) return options.discover(row, signal)
      if (row.enabled !== true) throw Error('Disabled provider')
      return row
    },
  }
  const ctx = {
    on() {},
    effect: callback => {
      const off = callback()
      if (typeof off === 'function') effects.push(off)
    },
    inject: (_, callback) => callback({
      webServer: { register: route => {
        if (route.path === '/model-routing/state') stateRoute = route
        return () => { if (stateRoute === route) stateRoute = undefined }
      } },
    }),
    sessions: new Map([[root.id, root]]),
    provide: (name, service) => {
      services.set(name, service)
      return () => { if (services.get(name) === service) services.delete(name) }
    },
    sessionProjections: { getProjections: () => ({ values: {} }) },
    get: key => {
      if (key === 'subagentModelSelection') return { allowedRoutes: () => allowed }
      if (key === 'agentProviders') return service
      if (key === 'agentExecutionEvidence') return options.evidence
      if (key === 'workflowTrace') return { ingest: event => traceEvents.push(event) }
      if (key === 'agentExecution') return {
        start: (...args) => executionCalls.push(['start', ...args]),
        control: (...args) => executionCalls.push(['control', ...args]),
      }
      return undefined
    },
    llm: { resolveModelInfo: async (provider, model) => {
      modelInfoCalls.push({ provider, model })
      return options.modelInfo?.[provider + '/' + model] ?? {}
    } },
    tokenMeter: { estimateMessage: () => 4 },
    tools: { register: definition => {
      tools.set(definition.name, definition)
      return () => { if (tools.get(definition.name) === definition) tools.delete(definition.name) }
    } },
    systemPrompt: { section: definition => { ctx.prompt = definition.text } },
  }
  apply(ctx, {
    routes: [], respectHostAuthorization: false, logFile: join(dir, 'legacy.jsonl'),
    ...config, databasePath,
  })
  t.after(async () => { if (!disposed) for (const off of effects.reverse()) await off() })
  return {
    ctx, tools, services, root, providerRows, discoverCalls, executionCalls, traceEvents, modelInfoCalls, databasePath,
    select: (overrides = {}, exec = {}) => tools.get('select_subagent_model').execute({ ...baseArgs, ...overrides },
      { agent: { session: root }, ...exec }),
    list: (exec = {}) => tools.get('list_available_agents').execute({}, { signal: exec.signal }),
    authorize: routes => {
      allowed.splice(0, allowed.length, ...routes.map(route => ({ provider: route.provider, model: route.model })))
    },
    async state() {
      let payload
      await stateRoute.handler({ url: '/model-routing/state?limit=1000' }, {
        writeHead: status => assert.equal(status, 200), end: body => { payload = JSON.parse(body) },
      }, { principal: { kind: 'owner' } })
      return payload
    },
    async dispose() {
      if (disposed) return
      disposed = true
      for (const off of effects.reverse()) await off()
    },
  }
}

const externalOnly = (agents = [codexAgent], extra = {}) => ({ routes: [], agents: agents, ...extra })
const withProviders = (...agents) => agents.map(agent => providerDescriptor(agent))

test('legacy tool schema and output stay inactive across all engines', async t => {
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, { routes: [routeA, routeB], engineVersion })
    const parameters = f.tools.get('select_subagent_model').parameters
    assert.deepEqual(parameters.required, ['task', 'summary', 'tokens', 'tools', 'images', 'localOnly'])
    for (const field of ['strictAgent', 'preferredAgent', 'reasoningEffort', 'workspace']) {
      assert.equal(Object.hasOwn(parameters.properties, field), false)
    }
    const out = await f.select()
    assert.equal(out.route.model, 'native-a')
    for (const field of ['agentRoute', 'requestedAgent', 'selectedAgent', 'runtime', 'preferredAgentStatus', 'agentRequestMode']) {
      assert.equal(Object.hasOwn(out, field), false)
    }
    assert.equal(f.discoverCalls.length, 0)
    const listed = await f.list()
    assert.deepEqual(listed.agents.map(agent => [agent.id, agent.discovery]), [['dsh', 'available']])
  }
})

test('Host recommendation service executes capability selection through existing policy selectors', async t => {
  const f = await fixture(t, { routes: [routeA, routeB], engineVersion: 'v2-active' })
  const service = f.services.get('routingRecommendations')
  assert.equal(typeof service.inspect, 'function')
  assert.equal(typeof service.recommend, 'function')
  const out = service.recommend({
    requirements: { ...baseArgs, outputTokens: 100, preferredModel: 'local/native-b' },
    modelPool: [routeA, routeB],
    facts: { authorizedModels: [{ provider: 'local', model: 'native-a' }, { provider: 'local', model: 'native-b' }] },
    policy: { v2: {} },
  })
  assert.deepEqual(out.modelRoute, { provider: 'local', model: 'native-b' })
  assert.equal(out.agentRoute, null)
  assert.equal(out.explanation.preferredAgentStatus, null)
  assert.equal(out.rejected.length, 0)
  assert.equal(out.scores.length, 2)
  assert.equal(Object.hasOwn(out, 'executed'), false)
})

test('routing prompt owns route binding and prefix use without task handoff guidance', async t => {
  const f = await fixture(t, externalOnly())
  assert.match(f.ctx.prompt, /select_subagent_model/)
  assert.match(f.ctx.prompt, /list_available_agents/)
  assert.match(f.ctx.prompt, /localOnly/)
  assert.match(f.ctx.prompt, /non-null route[\s\S]*non-null agentRoute/)
  assert.match(f.ctx.prompt, /exact descriptionPrefix, a space and the task label/)
  assert.match(f.ctx.prompt, /route and agentRoute are null[\s\S]*stop delegation/)
  assert.doesNotMatch(f.ctx.prompt, /work_id|output_contract|full parent history/)
  assert.ok(Buffer.byteLength(f.ctx.prompt, 'utf8') < 650)
})

test('list_available_agents exposes aliases, states, dispatch identity and explicit one-shot limits', async t => {
  const f = await fixture(t, externalOnly([codexAgent, { ...kimiAgent, enabled: false }], {
    agentAliases: { code: 'codex', kimi: 'kimi-code' },
  }), { providers: withProviders(codexAgent, kimiAgent) })
  const { agents } = await f.list()
  const native = agents.find(agent => agent.id === 'dsh')
  const codex = agents.find(agent => agent.id === 'codex')
  const kimi = agents.find(agent => agent.id === 'kimi-code')
  assert.equal(native.toolName, 'subagent')
  assert.equal(native.capability, 'route-specific')
  assert.deepEqual(codex.aliases, ['code'])
  assert.equal(codex.discovery, 'available')
  assert.equal(codex.execution, 'requires-adapter-authorization')
  assert.equal(codex.capabilities.operations.explicitModel, 'unsupported')
  assert.equal(codex.capabilities.operations.usage, 'unknown')
  assert.deepEqual(codex.capabilities.content, { text: true, image: false, resource: null })
  assert.equal(codex.staticModel, 'codex-static')
  assert.equal(codex.toolName, 'codex_subagent')
  assert.ok(codex.limitations.includes('one-shot'))
  assert.ok(codex.limitations.includes('explicit-model-unsupported'))
  assert.ok(codex.limitations.includes('effort-unknown'))
  assert.ok(!codex.limitations.includes('effort-unsupported'))
  assert.ok(codex.limitations.includes('resume-unsupported'))
  assert.equal(kimi.discovery, 'disabled')
  assert.deepEqual(f.discoverCalls, ['codex-provider'])
})

test('external strict selection returns advisory agentRoute and persists no execution evidence', async t => {
  const f = await fixture(t, externalOnly([codexAgent], {
    agentAliases: { code: 'codex' }, engineVersion: 'v2-active', jev: true, v2: { semantic: true },
  }), {
    providers: withProviders(codexAgent),
  })
  const out = await f.select({ strictAgent: ' CODE ', strictModel: 'CODEX-STATIC' })
  assert.equal(out.route, null)
  assert.deepEqual(out.agentRoute, {
    agentId: 'codex', providerId: 'codex-provider', provider: 'codex', toolName: 'codex_subagent',
    runtime: 'codex', model: 'codex-static', modelSource: 'fixed', staticModel: 'codex-static', revision: 'default',
  })
  assert.equal(out.requestedAgent, 'codex')
  assert.equal(out.requestedModel, 'CODEX-STATIC')
  assert.equal(out.selectedAgent, 'codex')
  assert.equal(out.selectedModel, 'codex-static')
  assert.equal(out.runtime, 'codex')
  assert.equal(out.reason, 'strict-agent')
  assert.equal(out.capability.operations.explicitModel, false)
  assert.equal(out.capability.operations.resume, false)
  assert.equal(out.effort, null)
  assert.match(out.descriptionPrefix, /^\[route-/)
  assert.equal(out.diagnostics.engine, 'agent')
  assert.equal(out.diagnostics.requestedAgent, 'codex')
  assert.equal(f.modelInfoCalls.length, 0)
  assert.equal(f.executionCalls.length, 0)

  const state = await f.state()
  const record = state.rows.find(row => row.id === out.decisionEventId)
  assert.equal(state.rows.length, 1)
  assert.equal(record.kind, 'delegation-recommendation')
  assert.deepEqual(record.agentRoute, out.agentRoute)
  const delegation = state.delegations.find(row => row.recommendationId === out.recommendationId)
  assert.equal(delegation.status, 'recommended')
  assert.deepEqual(delegation.agentRoute, out.agentRoute)
  assert.equal(delegation.route, null)
  assert.equal(delegation.executed, null)
  assert.equal(state.rows.some(row => row.kind === 'delegation-executed'), false)
})

test('strict external failure is sanitized and never falls back to a native model', async t => {
  const f = await fixture(t, { routes: [routeA], agents: [codexAgent] }, {
    providers: withProviders(codexAgent),
    discover: () => { throw Error('private provider detail') },
  })
  const out = await f.select({ strictAgent: 'codex' })
  assert.equal(out.route, null)
  assert.equal(out.agentRoute, null)
  assert.equal(out.reason, 'agent-unavailable')
  assert.equal(out.recommendationId, null)
  assert.equal(out.descriptionPrefix, undefined)
  assert.equal(out.selectedAgent, null)
  assert.equal(JSON.stringify(out).includes('private provider detail'), false)
  assert.equal(f.modelInfoCalls.length, 0)
  const state = await f.state()
  assert.equal(state.delegations[0].status, 'not-delegated')
  assert.equal(state.delegations[0].executed, null)
})

test('preferredAgent falls back only to an eligible native route and records Agent fallback', async t => {
  const unavailable = await fixture(t, { routes: [routeA], agents: [codexAgent] }, {
    providers: withProviders(codexAgent),
    discover: () => { throw Error('ordinary discovery unavailable') },
  })
  const fallback = await unavailable.select({ preferredAgent: 'codex' })
  assert.equal(fallback.selectedAgent, 'dsh')
  assert.equal(fallback.route.model, 'native-a')
  assert.equal(fallback.agentRoute, null)
  assert.equal(fallback.preferredAgentStatus, 'fallback')
  assert.equal(fallback.fallbackUsed, true)
  assert.equal(fallback.reason, 'tier-rule')

  const available = await fixture(t, { routes: [routeA], agents: [codexAgent] }, { providers: withProviders(codexAgent) })
  const preferred = await available.select({ preferredAgent: 'codex' })
  assert.equal(preferred.selectedAgent, 'codex')
  assert.equal(preferred.route, null)
  assert.equal(preferred.preferredAgentStatus, 'applied')
  assert.equal(preferred.fallbackUsed, false)
})

test('taskAgent uses candidate order and ACP protocol rather than runtime string equality', async t => {
  const f = await fixture(t, externalOnly([codexAgent, kimiAgent], {
    agentAliases: { code: 'codex', kimi: 'kimi-code' },
    taskAgent: { review: { candidates: ['kimi', 'code'], fallback: 'none' } },
  }), { providers: withProviders(codexAgent, kimiAgent) })
  const out = await f.select()
  assert.equal(out.selectedAgent, 'kimi-code')
  assert.equal(out.agentRoute.provider, 'kimi')
  assert.equal(out.agentRoute.toolName, 'kimi_subagent')
  assert.equal(out.agentRoute.modelSource, 'default')
  assert.equal(out.reason, 'task-agent')
  assert.deepEqual(f.discoverCalls, ['codex-provider', 'kimi-provider'])
})

test('strict native Agent and model remain exact across V1, shadow and active engines', async t => {
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, { routes: [routeA, routeB], agents: [{ id: 'dsh', runtime: 'native', enabled: true }] , engineVersion })
    const out = await f.select({ strictAgent: 'dsh', strictModel: 'LOCAL/NATIVE-B' })
    assert.deepEqual(out.route, { provider: 'local', model: 'native-b' }, engineVersion)
    assert.equal(out.agentRoute, null)
    assert.equal(out.selectedAgent, 'dsh')
    assert.equal(out.selectedModel, 'native-b')
    assert.equal(out.reason, engineVersion === 'v2-active' ? 'v2-ranked' : 'task-rule')
    const missing = await f.select({ strictAgent: 'dsh', strictModel: 'local/missing' })
    assert.equal(missing.route, null)
    assert.equal(missing.reason, 'unknown-model')
  }
})

test('native reasoningEffort uses existing model metadata and keeps the complete model path', async t => {
  const f = await fixture(t, {
    routes: [routeA], engineVersion: 'v2-active',
    agents: [{ id: 'dsh', runtime: 'native', enabled: true }],
  }, { modelInfo: { 'local/native-a': { reasoning: { efforts: [{ id: 'low' }] } } } })
  const out = await f.select({ strictAgent: 'dsh', reasoningEffort: 'low' })
  assert.equal(out.route?.model, 'native-a', JSON.stringify(out))
  assert.equal(out.selectedAgent, 'dsh')
  assert.equal(out.selectedModel, 'native-a')
  assert.equal(out.effort, 'low')
  assert.equal(out.capability.contextWindow, 16000)
  assert.deepEqual(out.rejected, [])
  assert.equal(out.reason, 'v2-ranked')
  assert.deepEqual(f.modelInfoCalls, [{ provider: 'local', model: 'native-a' }])
})

test('preferred external Agent composes with a native strict model without bypass', async t => {
  const f = await fixture(t, { routes: [routeA, routeB], agents: [codexAgent] }, { providers: withProviders(codexAgent) })
  const out = await f.select({ preferredAgent: 'codex', strictModel: 'local/native-b' })
  assert.equal(out.selectedAgent, 'dsh')
  assert.equal(out.route.model, 'native-b')
  assert.equal(out.preferredAgentStatus, 'fallback')
  assert.equal(out.reason, 'task-rule')
})

test('external capabilities, locality and workspace are hard fail-closed constraints', async t => {
  const cases = [
    { agent: codexAgent, args: { localOnly: true }, reason: 'not-local' },
    { agent: { ...codexAgent, capabilities: { ...codexAgent.capabilities, tools: false } }, args: { tools: true }, reason: 'tools-required' },
    { agent: codexAgent, args: { images: true }, reason: 'images-required' },
    { agent: { ...codexAgent, capabilities: { tools: true } }, args: {}, reason: 'context-unknown' },
    { agent: { ...codexAgent, capabilities: { ...codexAgent.capabilities, contextWindow: 10 } }, args: {}, reason: 'context-too-small' },
    { agent: codexAgent, args: { workspace: 'workspace-b' }, reason: 'workspace-not-authorized' },
    { agent: codexAgent, args: { reasoningEffort: 'low' }, reason: 'effort-unknown' },
  ]
  for (const item of cases) {
    const f = await fixture(t, externalOnly([item.agent]), { providers: withProviders(item.agent) })
    const out = await f.select({ strictAgent: item.agent.id, ...item.args })
    assert.equal(out.route, null, item.reason)
    assert.equal(out.agentRoute, null, item.reason)
    assert.equal(out.reason, item.reason)
    assert.equal(out.recommendationId, null)
  }
})

test('unknown operations never enable dynamic model selection and text does not imply tools', async t => {
  const dynamic = { ...kimiAgent, models: ['kimi-dynamic'] }
  const unknown = await fixture(t, externalOnly([dynamic]), {
    providers: [providerDescriptor(dynamic, { capabilities: { operations: { explicitModel: 'unknown' } } })],
  })
  const out = await unknown.select({ strictAgent: 'kimi-code', strictModel: 'kimi-dynamic' })
  assert.equal(out.reason, 'explicit-model-unknown')
  assert.equal(out.agentRoute, null)

  const textOnly = { ...codexAgent, capabilities: { ...codexAgent.capabilities, tools: false } }
  const noTools = await fixture(t, externalOnly([textOnly]), { providers: withProviders(textOnly) })
  assert.equal((await noTools.select({ strictAgent: 'codex', tools: true })).reason, 'tools-required')
})

test('configured effort support is explicit and returned with the external recommendation', async t => {
  const agent = { ...codexAgent, capabilities: { ...codexAgent.capabilities, operations: { effort: ['low'] } } }
  const f = await fixture(t, externalOnly([agent]), { providers: withProviders(agent) })
  const out = await f.select({ strictAgent: 'codex', reasoningEffort: 'LOW' })
  assert.equal(out.selectedAgent, 'codex')
  assert.equal(out.effort, 'LOW')
  assert.deepEqual(out.capability.operations.effort, ['low'])
})

test('discovery revocation of Agent or model authorization aborts selection before persistence', async t => {
  for (const kind of ['agent', 'model']) {
    let release
    let started
    const gate = new Promise(resolve => { release = resolve })
    const pending = new Promise(resolve => { started = resolve })
    const f = await fixture(t, { routes: [routeA], agents: [codexAgent], respectHostAuthorization: true }, {
      providers: withProviders(codexAgent),
      discover: async (row, signal) => {
        started()
        await gate
        signal?.throwIfAborted()
        return row
      },
    })
    const selecting = f.select({ strictAgent: 'codex' })
    await pending
    if (kind === 'agent') f.providerRows[0].enabled = false
    else f.authorize([])
    release()
    await assert.rejects(selecting, /authorization changed/, kind)
    assert.equal((await f.state()).rows.length, 0, kind)
    assert.equal(f.executionCalls.length, 0)
  }
})

test('abort during discovery propagates and does not fabricate a recommendation', async t => {
  const controller = new AbortController()
  const f = await fixture(t, externalOnly(), {
    providers: withProviders(codexAgent),
    discover: (row, signal) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }),
  })
  const selecting = f.select({ strictAgent: 'codex' }, { signal: controller.signal })
  controller.abort()
  await assert.rejects(selecting, error => error.name === 'AbortError')
  assert.equal((await f.state()).rows.length, 0)
  assert.equal(f.executionCalls.length, 0)
})

test('missing Agent Provider sibling leaves native usable and external explicitly unavailable', async t => {
  const f = await fixture(t, { routes: [routeA], agents: [codexAgent] }, { withoutProviderService: true })
  const listed = await f.list()
  assert.equal(listed.agents.find(agent => agent.id === 'dsh').discovery, 'available')
  assert.equal(listed.agents.find(agent => agent.id === 'codex').discovery, 'unavailable')
  const external = await f.select({ strictAgent: 'codex' })
  assert.equal(external.reason, 'unauthorized')
  const ordinary = await f.select()
  assert.equal(ordinary.selectedAgent, 'dsh')
  assert.equal(ordinary.route.model, 'native-a')
})

test('real preferredAgent denial is terminal for configured and current authorization', async t => {
  const fixtures = []
  fixtures.push(await fixture(t, { routes: [routeA], agents: [{ ...codexAgent, authorized: false }] }, {
    providers: withProviders(codexAgent),
  }))
  for (const execution of ['denied', 'unknown', 'disabled']) {
    fixtures.push(await fixture(t, { routes: [routeA], agents: [codexAgent] }, {
      providers: [providerDescriptor(codexAgent, { execution })],
    }))
  }
  for (const f of fixtures) {
    const out = await f.select({ preferredAgent: 'codex' })
    assert.equal(out.selectedAgent, null)
    assert.equal(out.route, null)
    assert.equal(out.agentRoute, null)
    assert.equal(out.reason, 'unauthorized')
    assert.equal(out.descriptionPrefix, undefined)
    assert.equal(f.modelInfoCalls.length, 0)
    assert.equal(f.executionCalls.length, 0)
  }
})

test('real taskAgent denied candidate stops later candidates and pool-out', async t => {
  const providers = [providerDescriptor(codexAgent, { execution: 'denied' }), providerDescriptor(kimiAgent)]
  const denied = await fixture(t, {
    routes: [routeA], agents: [codexAgent, kimiAgent],
    taskAgent: { review: { candidates: ['codex', 'kimi-code'], fallback: 'eligible' } },
  }, { providers })
  const out = await denied.select()
  assert.equal(out.selectedAgent, null)
  assert.equal(out.route, null)
  assert.equal(out.reason, 'unauthorized')
  assert.equal(out.descriptionPrefix, undefined)
  assert.equal(denied.modelInfoCalls.length, 0)
  assert.equal(denied.executionCalls.length, 0)

  const earlier = await fixture(t, {
    routes: [routeA], agents: [codexAgent, kimiAgent],
    taskAgent: { review: { candidates: ['kimi-code', 'codex'], fallback: 'eligible' } },
  }, { providers })
  const selected = await earlier.select()
  assert.equal(selected.selectedAgent, 'kimi-code')
  assert.equal(selected.reason, 'task-agent')
})

test('active empty taskAgent fallback:none never enters the ordinary native path', async t => {
  const disabled = { ...codexAgent, enabled: false }
  const f = await fixture(t, {
    routes: [routeA], agents: [disabled],
    taskAgent: { review: { candidates: ['codex'], fallback: 'none' } },
  }, { providers: withProviders(disabled) })
  const out = await f.select()
  assert.equal(out.route, null)
  assert.equal(out.agentRoute, null)
  assert.equal(out.selectedAgent, null)
  assert.equal(out.recommendationId, null)
  assert.equal(out.descriptionPrefix, undefined)
  assert.equal(out.reason, 'no-eligible-agent')
  assert.equal(f.modelInfoCalls.length, 0)
  assert.equal(f.executionCalls.length, 0)
  const state = await f.state()
  assert.equal(state.delegations[0].status, 'not-delegated')
  assert.equal(state.rows.some(row => row.kind === 'delegation-executed'), false)
})

test('production discovery binds providerId, Codex runtime and ACP protocol', async t => {
  for (const item of [
    { agent: codexAgent, capabilities: { providerId: 'other' } },
    { agent: codexAgent, capabilities: { runtime: 'kimi-code' } },
    { agent: kimiAgent, capabilities: { protocol: 'codex' } },
  ]) {
    const f = await fixture(t, { routes: [routeA], agents: [item.agent] }, {
      providers: [providerDescriptor(item.agent, { capabilities: item.capabilities })],
    })
    const out = await f.select({ strictAgent: item.agent.id })
    assert.equal(out.selectedAgent, null)
    assert.equal(out.route, null)
    assert.equal(out.reason, 'agent-unavailable')
    assert.equal(f.executionCalls.length, 0)
  }
  await assert.rejects(fixture(t, externalOnly([codexAgent, { ...kimiAgent, providerId: 'CODEX-PROVIDER' }])),
    /Duplicate agent providerId/)
})

test('real locality conflict fails localOnly instead of preferring discovery local', async t => {
  const agent = { ...codexAgent, capabilities: { ...codexAgent.capabilities, inferenceLocation: 'remote' } }
  const f = await fixture(t, externalOnly([agent]), {
    providers: [providerDescriptor(agent, { capabilities: { inferenceLocation: 'local' } })],
  })
  const out = await f.select({ strictAgent: 'codex', localOnly: true })
  assert.equal(out.selectedAgent, null)
  assert.equal(out.reason, 'not-local')
  assert.equal(out.agentRoute, null)
})

test('real unresolved strictAgent sanitizes nested model canaries', async t => {
  const f = await fixture(t, externalOnly(), { providers: withProviders(codexAgent) })
  const out = await f.select({
    strictAgent: 'missing',
    strictModel: { provider: 'p', model: 'missing', summary: 'tool-nested-canary', rawContent: 'tool-raw-canary' },
  })
  assert.deepEqual(out.requestedModel, { provider: 'p', model: 'missing' })
  assert.equal(JSON.stringify(out).includes('tool-nested-canary'), false)
  assert.equal(JSON.stringify(out).includes('tool-raw-canary'), false)
  assert.equal(out.recommendationId, null)
  assert.equal(f.modelInfoCalls.length, 0)
})

test('real strict native missing model is unknown-model despite another disabled route', async t => {
  const disabled = { ...routeA, model: 'disabled', enabled: false }
  const f = await fixture(t, {
    routes: [disabled, routeB], agents: [{ id: 'dsh', runtime: 'native', enabled: true }],
  })
  const out = await f.select({ strictAgent: 'dsh', strictModel: 'local/missing' })
  assert.equal(out.route, null)
  assert.equal(out.reason, 'unknown-model')
  assert.equal(out.descriptionPrefix, undefined)
  assert.equal(f.modelInfoCalls.length, 0)
})

test('real descriptor provider/staticModel proves or rejects external static recommendations', async t => {
  const providerMismatch = await fixture(t, externalOnly(), {
    providers: [providerDescriptor(codexAgent, { provider: 'other' })],
  })
  assert.equal((await providerMismatch.select({ strictAgent: 'codex' })).reason, 'agent-unavailable')

  const mismatch = await fixture(t, externalOnly(), {
    providers: [providerDescriptor(codexAgent, { staticModel: 'other-model' })],
  })
  const mismatchOut = await mismatch.select({ strictAgent: 'codex' })
  assert.equal(mismatchOut.reason, 'static-model-mismatch')
  assert.equal(mismatchOut.agentRoute, null)

  const unverified = await fixture(t, externalOnly(), {
    providers: [providerDescriptor(codexAgent, { staticModel: null })],
  })
  assert.equal((await unverified.select({ strictAgent: 'codex' })).reason, 'static-model-unverified')
  assert.equal((await unverified.list()).agents.find(agent => agent.id === 'codex').staticModel, null)

  const undeclared = { ...codexAgent, model: undefined }
  const proved = await fixture(t, externalOnly([undeclared]), {
    providers: [providerDescriptor(undeclared, { staticModel: 'host-static' })],
  })
  const out = await proved.select({ strictAgent: 'codex' })
  assert.equal(out.agentRoute.model, 'host-static')
  assert.equal(out.agentRoute.modelSource, 'fixed')
  assert.equal(out.agentRoute.staticModel, 'host-static')
  assert.equal(Object.hasOwn(out, 'actual'), false)
  assert.equal(proved.executionCalls.length, 0)
})

test('real discovery allows static default and dynamic strict/preferred recommendations together', async t => {
  const agent = { ...codexAgent, model: undefined, models: ['dynamic-a'],
    capabilities: { ...codexAgent.capabilities, operations: { explicitModel: true } } }
  const f = await fixture(t, externalOnly([agent]), {
    providers: [providerDescriptor(agent, {
      staticModel: 'host-static', capabilities: { operations: { explicitModel: 'supported' } },
    })],
  })
  const ordinary = await f.select({ strictAgent: 'codex' })
  assert.equal(ordinary.agentRoute.model, 'host-static')
  assert.equal(ordinary.agentRoute.modelSource, 'fixed')
  const strict = await f.select({ strictAgent: 'codex', strictModel: 'dynamic-a' })
  assert.equal(strict.agentRoute.model, 'dynamic-a')
  assert.equal(strict.agentRoute.modelSource, 'dynamic')
  assert.equal(strict.agentRoute.staticModel, 'host-static')
  const preferred = await f.select({ strictAgent: 'codex', preferredModel: 'dynamic-a' })
  assert.equal(preferred.agentRoute.model, 'dynamic-a')
  assert.equal(preferred.agentRoute.modelSource, 'dynamic')
  assert.equal(preferred.agentRoute.staticModel, 'host-static')
  assert.equal(f.executionCalls.length, 0)
})

test('real operation denial is terminal while text:false is ordinary unavailable', async t => {
  for (const operation of ['submit', 'finalResult']) {
    const strictFixture = await fixture(t, externalOnly(), {
      providers: [providerDescriptor(codexAgent, { capabilities: { operations: { [operation]: 'denied' } } })],
    })
    const strict = await strictFixture.select({ strictAgent: 'codex' })
    assert.equal(strict.reason, 'operation-denied')
    assert.equal(strict.agentRoute, null)

    const preferredFixture = await fixture(t, { routes: [routeA], agents: [codexAgent] }, {
      providers: [providerDescriptor(codexAgent, { capabilities: { operations: { [operation]: 'denied' } } })],
    })
    const preferred = await preferredFixture.select({ preferredAgent: 'codex' })
    assert.equal(preferred.reason, 'operation-denied')
    assert.equal(preferred.selectedAgent, null)
    assert.equal(preferred.preferredAgentStatus, 'denied')
    assert.equal(preferred.fallbackUsed, false)
    assert.equal(preferredFixture.modelInfoCalls.length, 0)
  }
  const textFixture = await fixture(t, { routes: [routeA], agents: [codexAgent] }, {
    providers: [providerDescriptor(codexAgent, { capabilities: { content: { text: false } } })],
  })
  const strict = await textFixture.select({ strictAgent: 'codex' })
  assert.equal(strict.reason, 'agent-unavailable')
  const preferred = await textFixture.select({ preferredAgent: 'codex' })
  assert.equal(preferred.selectedAgent, 'dsh')
  assert.equal(preferred.preferredAgentStatus, 'fallback')
  assert.equal(preferred.fallbackUsed, true)
})

test('real invalid inferenceLocation cannot recover a configured local prior', async t => {
  const agent = { ...codexAgent, capabilities: { ...codexAgent.capabilities, inferenceLocation: 'local' } }
  for (const inferenceLocation of ['unknown', 'mixed', 'invalid']) {
    const f = await fixture(t, externalOnly([agent]), {
      providers: [providerDescriptor(agent, { capabilities: { inferenceLocation } })],
    })
    const out = await f.select({ strictAgent: 'codex', localOnly: true })
    assert.equal(out.reason, 'not-local')
    assert.equal(out.agentRoute, null)
  }
})

test('native runtime-only context is resolved once by the existing V1/V2 model path', async t => {
  const withoutContext = { ...routeA, contextWindow: undefined }
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, {
      routes: [withoutContext], agents: [{ id: 'dsh', runtime: 'native', enabled: true }], engineVersion,
    }, { modelInfo: { 'local/native-a': { context: { contextWindow: 16000 } } } })
    const out = await f.select({ strictAgent: 'dsh' })
    assert.equal(out.route?.model, 'native-a', engineVersion)
    assert.equal(out.capability.contextWindow, 16000)
    assert.equal(f.modelInfoCalls.length, 1, engineVersion)
    assert.equal(out.reason, engineVersion === 'v2-active' ? 'v2-ranked' : 'tier-rule', engineVersion)
  }
})

test('real strict native missing model stays unknown-model without routes', async t => {
  const f = await fixture(t, { routes: [], agents: [{ id: 'dsh', runtime: 'native', enabled: true }] })
  const out = await f.select({ strictAgent: 'dsh', strictModel: 'local/missing' })
  assert.equal(out.route, null)
  assert.equal(out.reason, 'unknown-model')
  assert.equal(out.recommendationId, null)
  assert.equal(out.descriptionPrefix, undefined)
  assert.equal(f.modelInfoCalls.length, 0)
})

test('external recommendation survives independent unload and remount without execution fabrication', async t => {
  const first = await fixture(t, externalOnly(), { providers: withProviders(codexAgent) })
  const out = await first.select({ strictAgent: 'codex' })
  const databasePath = first.databasePath
  await first.dispose()
  assert.equal(first.tools.has('select_subagent_model'), false)
  assert.equal(first.tools.has('list_available_agents'), false)

  const second = await fixture(t, { ...externalOnly(), databasePath }, { withoutProviderService: true })
  const state = await second.state()
  const delegation = state.delegations.find(row => row.recommendationId === out.recommendationId)
  assert.equal(delegation.status, 'recommended')
  assert.deepEqual(delegation.agentRoute, out.agentRoute)
  assert.equal(delegation.executed, null)
  assert.equal(state.rows.some(row => row.kind === 'delegation-executed'), false)
  assert.equal(second.executionCalls.length, 0)
})


test('Agent V2 shadow proposes external without overriding taskAgent in active mode', async t => {
  const scored = { ...codexAgent, revision: 'agent-a1',
    scores: { review: 99, reasoning: 95, coding: 95, context: 95 } }
  for (const engineVersion of ['v2-shadow', 'v2-active']) {
    const f = await fixture(t, {
      routes: [routeA], agents: [scored], engineVersion,
      taskAgent: { review: { candidates: ['codex'], fallback: 'none' } },
    }, { providers: withProviders(scored) })
    const out = await f.select()
    assert.equal(out.agentShadow.mode, 'shadow')
    assert.equal(out.agentShadow.proposal?.agentId, 'codex', JSON.stringify(out.agentShadow))
    assert.equal(out.agentShadow.proposal.revision, 'agent-a1')
    assert.equal(out.agentShadow.costComparable, false)
    assert.equal(out.agentShadow.evidence.status, 'unavailable')
    assert.equal(out.route, null)
    assert.equal(out.agentRoute.agentId, 'codex')
    assert.equal(out.selectedAgent, 'codex')
    assert.equal(out.reason, 'task-agent')
    assert.equal(out.agentShadow.baseline.agentId, 'codex')
    assert.equal(f.executionCalls.length, 0)
  }

  const active = await fixture(t, { routes: [routeA], agents: [scored], engineVersion: 'v2-active' }, {
    providers: withProviders(scored),
  })
  const out = await active.select()
  assert.equal(out.route.model, 'native-a')
  assert.equal(out.agentRoute, null)
  assert.equal(out.selectedAgent, 'dsh')
  assert.equal(out.reason, 'v2-ranked')
  assert.equal(out.agentShadow.proposal?.agentId, 'codex')
})

test('Agent replay schemaVersion 3 reproduces shadow and stores no summary or raw content', async t => {
  const scored = { ...codexAgent, scores: { review: 99, reasoning: 95, coding: 95, context: 95 } }
  const f = await fixture(t, {
    routes: [], agents: [scored], engineVersion: 'v2-shadow',
  }, { providers: withProviders(scored) })
  const canary = 'AGENT_REPLAY_NESTED_CANARY'
  const out = await f.select({ strictAgent: 'codex', summary: canary })
  const db = await openRoutingStore(f.databasePath, join(f.databasePath + '.legacy'))
  const raw = db.recommendationCandidates(out.recommendationId)
  db.close()
  const record = JSON.parse(raw[0].payload)
  assert.equal(record.agentReplay.schemaVersion, 3)
  assert.equal(JSON.stringify(record.agentReplay).includes(canary), false)
  assert.equal(JSON.stringify(record.agentReplay).includes('rawContent'), false)
  const rows = execFileSync(process.execPath, [join(import.meta.dirname, '..', 'replay.js'), f.databasePath], {
    encoding: 'utf8',
  }).trim().split('\n').map(JSON.parse)
  const agent = rows.find(row => row.scope === 'agent')
  assert.equal(agent.changed, false)
  assert.deepEqual(agent.replayed, agent.recorded)
})

test('Agent evidence errors preserve taskAgent selection and cancellation propagates', async t => {
  const scored = { ...codexAgent, scores: { review: 99, reasoning: 95, coding: 95, context: 95 } }
  const config = {
    routes: [routeA], agents: [scored], engineVersion: 'v2-active',
    taskAgent: { review: { candidates: ['codex'], fallback: 'none' } },
  }
  const failing = await fixture(t, config, {
    providers: withProviders(scored), evidence: { inspect: async () => { throw Error('telemetry unavailable') } },
  })
  const out = await failing.select()
  assert.equal(out.route, null)
  assert.equal(out.selectedAgent, 'codex')
  assert.equal(out.agentRoute.agentId, 'codex')
  assert.equal(out.reason, 'task-agent')
  assert.equal(out.agentShadow.error, 'evaluation-unavailable')

  const controller = new AbortController()
  const hanging = await fixture(t, config, {
    providers: withProviders(scored), evidence: { inspect: () => new Promise(() => {}) },
  })
  const selecting = hanging.select({}, { signal: controller.signal })
  controller.abort()
  await assert.rejects(selecting, error => error.name === 'AbortError')
  assert.equal(hanging.executionCalls.length, 0)
})


test('Agent V2 shadow uses resolved Agent aliases and native model preferences', async t => {
  const scored = { ...codexAgent, scores: { review: 99, reasoning: 95, coding: 95, context: 95 } }
  for (const preferredAgent of [' code ', 'CODEX']) {
    const f = await fixture(t, {
      routes: [routeA], agents: [scored], engineVersion: 'v2-shadow',
      agentAliases: { code: 'codex' }, modelAliases: { native: 'local/native-a' },
    }, { providers: withProviders(scored) })
    const out = await f.select({ preferredAgent, preferredModel: 'native' })
    assert.equal(out.selectedAgent, 'codex')
    assert.equal(out.agentShadow.ranking.find(row => row.agentId === 'codex').components.preference, 100)
    assert.equal(out.agentShadow.ranking.find(row => row.model === 'native-a').components.preference, 100)
  }
})

test('Agent context reuse evidence is limited to the current session', async t => {
  for (const sessionId of ['root', 'other-session']) {
    const scored = { ...codexAgent, revision: 'r1',
      scores: { review: 99, reasoning: 95, coding: 95, context: 95 },
      capabilities: { ...codexAgent.capabilities, operations: { resume: true } } }
    const execution = {
      executionObserved: true, runId: 'reuse-run', recommendationId: null, sessionId,
      requestedAgent: 'codex', requestedModel: 'codex-static', recommendedAgent: 'codex', recommendedModel: 'codex-static',
      actualAgent: 'codex-provider', runtime: 'codex', actualModel: 'codex-static', selectedModel: 'codex-static',
      startedMs: 1000, endedMs: 2000, latencyMs: 1000, status: 'completed',
    }
    const f = await fixture(t, { routes: [], agents: [scored], engineVersion: 'v2-shadow' }, {
      providers: [providerDescriptor(scored, { capabilities: { operations: { resume: 'supported' } } })],
      evidence: { inspect: async query => query.sessionId ? [execution] : [] },
    })
    const first = await f.select({ strictAgent: 'codex' })
    execution.recommendationId = first.recommendationId
    const db = await openRoutingStore(f.databasePath, f.databasePath + '.legacy')
    db.insert({ id: 'review-' + sessionId, kind: 'delegation-outcome', recommendationId: first.recommendationId,
      sessionId: f.root.id, verdict: 'accepted', at: new Date().toISOString() })
    db.close()
    const next = await f.select({ strictAgent: 'codex' })
    assert.equal(next.agentShadow.ranking[0].contextReuse, true)
    assert.equal(next.agentShadow.ranking[0].components.preference, sessionId === 'root' ? 75 : 50)
  }
})

test('V1 skips Agent evidence scoring and explicit external choices are never overridden by shadow', async t => {
  const scored = { ...codexAgent, scores: { review: 99, reasoning: 95, coding: 95, context: 95 } }
  const evidenceCalls = []
  const evidence = { inspect: async query => { evidenceCalls.push(query); return [] } }
  const v1 = await fixture(t, { routes: [routeA], agents: [scored], engineVersion: 'v1' }, {
    providers: withProviders(scored), evidence,
  })
  const legacy = await v1.select()
  assert.equal(legacy.route.model, 'native-a')
  assert.equal(Object.hasOwn(legacy, 'agentShadow'), false)
  assert.equal(evidenceCalls.length, 0)

  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    for (const request of [{ strictAgent: 'codex' }, { preferredAgent: 'codex' }]) {
      const f = await fixture(t, { routes: [routeA], agents: [scored], engineVersion }, {
        providers: withProviders(scored), evidence,
      })
      const out = await f.select(request)
      assert.equal(out.route, null)
      assert.equal(out.agentRoute.agentId, 'codex')
      assert.equal(out.selectedAgent, 'codex')
      if (engineVersion !== 'v1') assert.equal(out.agentShadow.proposal.agentId, 'codex')
    }
  }
})
