import test from 'node:test'
import assert from 'node:assert/strict'
import { CAPABILITY_ROUTING_SCHEMA, recommendCandidate } from '../capability-recommend.js'

const scores = { review: 95, reasoning: 95, coding: 95, context: 95 }
const routeA = {
  provider: 'fixture', model: 'a', tier: 'frontier', enabled: true,
  local: true, tools: true, images: true, structuredOutput: true, contextWindow: 16000,
  capabilities: scores, pricing: { input: 1, output: 2 },
}
const routeB = { ...routeA, model: 'b', local: false }
const requirements = {
  task: 'review', summary: 'Review the deployment', tokens: 1000, outputTokens: 100,
  tools: false, images: false, localOnly: false,
}
const agent = {
  id: 'codex', runtime: 'codex', enabled: true, providerId: 'codex-provider',
  provider: 'codex', toolName: 'codex_subagent', model: 'agent-static', revision: 'agent-r1',
  scores,
  capabilities: {
    tools: true, images: true, structuredOutput: true, contextWindow: 16000,
    inferenceLocation: 'local', executionLocation: 'local', workspaces: ['workspace-a'],
  },
}
const discovered = {
  codex: { available: true, provider: 'codex', staticModel: 'agent-static' },
}
const recommend = (overrides = {}) => recommendCandidate({
  requirements,
  modelPool: [routeA],
  agentPool: [],
  ...overrides,
})

test('exports the versioned schema and returns deterministic two-stage routing output', () => {
  const input = { requirements, modelPool: [routeA, routeB], facts: { now: 1000000 } }
  const first = recommendCandidate(input)
  const second = recommendCandidate(input)
  assert.equal(CAPABILITY_ROUTING_SCHEMA, 'dsh-capability-routing/v1')
  assert.equal(first.schema, CAPABILITY_ROUTING_SCHEMA)
  assert.deepEqual(first, second)
  assert.deepEqual(first.modelRoute, { provider: 'fixture', model: 'a' })
  assert.equal(first.agentRoute, null)
  assert.equal(first.selected.agentId, 'dsh')
  assert.equal(first.explanation.stages[0].stage, 'eligibility')
  assert.equal(first.explanation.stages[1].stage, 'ranking')
  assert.equal(first.recommendationId, null)
  assert.equal(Object.hasOwn(first, 'descriptionPrefix'), false)
  assert.equal(Object.hasOwn(first, 'executed'), false)
})

test('model Stage1 rejects authorization, locality, capabilities, context, budget and health with structured reasons', async t => {
  const cases = [
    { name: 'disabled', route: { ...routeA, enabled: false }, reason: 'model-disabled' },
    { name: 'unauthorized', route: routeA, facts: { authorizedModels: [] }, reason: 'unauthorized' },
    { name: 'locality', route: { ...routeA, local: false }, request: { localOnly: true }, reason: 'not-local' },
    { name: 'tools false', route: { ...routeA, tools: false }, request: { tools: true }, reason: 'tools-required' },
    { name: 'tools unknown', route: { ...routeA, tools: undefined }, request: { tools: true }, reason: 'tools-required' },
    { name: 'images', route: { ...routeA, images: false }, request: { images: true }, reason: 'images-required' },
    { name: 'structured unknown', route: { ...routeA, structuredOutput: undefined }, request: { structuredOutput: true }, reason: 'structured-output-required' },
    { name: 'context', route: { ...routeA, contextWindow: 10 }, reason: 'context-too-small' },
    { name: 'required capability unknown', route: routeA, request: { requiredCapabilities: { specialTool: true } }, reason: 'capability-required' },
    { name: 'sensitivity', route: { ...routeA, sensitivity: 'internal' }, request: { sensitivity: 'restricted' }, reason: 'sensitivity-required' },
    { name: 'runtime', route: routeA, request: { runtime: 'codex' }, reason: 'runtime-required' },
    { name: 'explicit provider constraint', route: routeA, request: { allowedProviders: ['other'] }, reason: 'explicit-constraint' },
    { name: 'budget', route: routeA, request: { maxCostUsd: 0 }, reason: 'budget' },
    { name: 'latency resource unknown', route: routeA, request: { maxLatencyMs: 100 }, reason: 'latency-unknown' },
    { name: 'health', route: routeA, facts: { health: { 'fixture/a': false } }, reason: 'health-unavailable' },
  ]
  for (const item of cases) await t.test(item.name, () => {
    const out = recommend({
      modelPool: [item.route],
      requirements: { ...requirements, ...item.request, strictModel: { provider: 'fixture', model: 'a' } },
      facts: item.facts,
    })
    assert.equal(out.selected, null)
    assert.equal(out.modelRoute, null)
    assert.equal(out.agentRoute, null)
    assert.equal(out.explanation.reason, item.reason, JSON.stringify(out))
    assert.equal(out.rejected[0].reason, item.reason)
    assert.equal(out.rejected[0].reasons[0].code, item.reason)
    assert.equal(out.recommendationId, null)
  })
})

test('unknown external capabilities fail closed and Host denial cannot fall back to a native model', () => {
  const external = { ...agent, capabilities: { ...agent.capabilities, tools: undefined } }
  const unknown = recommend({
    agentPool: [external],
    requirements: { ...requirements, strictAgent: 'codex', tools: true },
    facts: { discovery: discovered },
  })
  assert.equal(unknown.selected, null)
  assert.equal(unknown.explanation.reason, 'tools-required')

  for (const facts of [
    { discovery: discovered, authorizedAgents: ['dsh'] },
    { discovery: { codex: { ...discovered.codex, operationDenied: true } }, authorizedAgents: ['codex', 'dsh'] },
  ]) {
    const out = recommend({
      agentPool: [agent], requirements: { ...requirements, preferredAgent: 'codex' }, facts,
    })
    assert.equal(out.selected, null)
    assert.equal(out.modelRoute, null)
    assert.equal(out.agentRoute, null)
    assert.ok(['unauthorized', 'operation-denied'].includes(out.explanation.reason))
    assert.equal(out.explanation.fallbackUsed, false)
  }
})

test('strict and preferred Agent/Model choices preserve exact-or-null and authorized fallback', () => {
  const strict = recommend({
    modelPool: [routeA, routeB],
    requirements: { ...requirements, strictModel: 'fixture/b' },
  })
  assert.deepEqual(strict.modelRoute, { provider: 'fixture', model: 'b' })

  const preferred = recommend({
    modelPool: [routeA, routeB],
    requirements: { ...requirements, preferredModel: 'fixture/b' },
  })
  assert.deepEqual(preferred.modelRoute, { provider: 'fixture', model: 'b' })

  const missing = recommend({
    modelPool: [routeA],
    requirements: { ...requirements, strictModel: 'fixture/missing' },
  })
  assert.equal(missing.selected, null)
  assert.equal(missing.explanation.reason, 'unknown-model')

  const fallback = recommend({
    modelPool: [routeA], agentPool: [agent],
    requirements: { ...requirements, preferredAgent: 'codex' },
    facts: { discovery: { codex: { available: false } } },
  })
  assert.deepEqual(fallback.modelRoute, { provider: 'fixture', model: 'a' })
  assert.equal(fallback.agentRoute, null)
  assert.equal(fallback.explanation.preferredAgentStatus, 'fallback')
  assert.equal(fallback.explanation.fallbackUsed, true)
})

test('Agent denial and unresolved strictAgent take precedence over model prefilter rejections', () => {
  const disabled = { ...routeA, enabled: false }
  const unresolved = recommend({
    modelPool: [disabled], agentPool: [agent], facts: { discovery: discovered },
    requirements: { ...requirements, strictAgent: 'missing', strictModel: 'fixture/a' },
  })
  assert.equal(unresolved.explanation.reason, 'unknown-agent')
  assert.equal(unresolved.selected, null)

  const denied = recommend({
    modelPool: [disabled], agentPool: [agent],
    facts: { discovery: discovered, authorizedAgents: ['dsh'] },
    requirements: { ...requirements, preferredAgent: 'codex', strictModel: 'fixture/a' },
  })
  assert.equal(denied.explanation.reason, 'unauthorized')
  assert.equal(denied.modelRoute, null)
  assert.equal(denied.agentRoute, null)
})

test('taskAgent and explicit override select only an eligible authorized external Agent', () => {
  const config = {
    modelPool: [routeA], agentPool: [agent], facts: { discovery: discovered },
    policy: { taskAgent: { review: { candidates: ['codex'], fallback: 'none' } } },
  }
  const task = recommend(config)
  assert.equal(task.agentRoute.agentId, 'codex')
  assert.equal(task.modelRoute, null)
  assert.equal(task.explanation.reason, 'task-agent')

  const override = recommend({
    ...config,
    policy: {},
    requirements: { ...requirements, override: { agentId: 'codex' } },
  })
  assert.equal(override.agentRoute.agentId, 'codex')
  assert.equal(override.explanation.reason, 'strict-agent')

  const denied = recommend({
    ...config,
    requirements: { ...requirements, override: { agentId: 'codex' } },
    facts: { discovery: discovered, authorizedAgents: ['dsh'] },
  })
  assert.equal(denied.selected, null)
  assert.equal(denied.modelRoute, null)
  assert.equal(denied.explanation.reason, 'unauthorized')

  const deniedTask = recommend({
    ...config,
    policy: { taskAgent: { review: { candidates: ['codex'], fallback: 'eligible' } } },
    facts: { discovery: discovered, authorizedAgents: ['dsh'] },
  })
  assert.equal(deniedTask.selected, null)
  assert.equal(deniedTask.modelRoute, null)
  assert.equal(deniedTask.explanation.reason, 'unauthorized')
})

test('native Agent pins scope Stage2 to model routes instead of crossing into an external Agent', () => {
  for (const item of [
    { requirements: { ...requirements, strictAgent: 'dsh' }, policy: {} },
    { requirements, policy: { taskAgent: { review: { candidates: ['dsh'], fallback: 'none' } } } },
  ]) {
    const out = recommend({
      modelPool: [routeA], agentPool: [agent], facts: { discovery: discovered }, ...item,
    })
    assert.deepEqual(out.modelRoute, { provider: 'fixture', model: 'a' })
    assert.equal(out.agentRoute, null)
    assert.ok(out.scores.every(score => score.agentId === undefined))
  }
})

test('capability matching uses declared execution capabilities rather than text or score priors', () => {
  const capable = recommend({
    agentPool: [agent], modelPool: [],
    requirements: {
      ...requirements, strictAgent: 'codex', tools: true, images: true, structuredOutput: true,
      workspace: 'workspace-a', localOnly: true, requiredCapabilities: { tools: true, contextWindow: 1000 },
    },
    facts: { discovery: discovered },
  })
  assert.equal(capable.agentRoute.agentId, 'codex')
  assert.equal(capable.selected.capabilities.tools, true)
  assert.equal(capable.selected.capabilities.images, true)

  const wrongWorkspace = recommend({
    agentPool: [agent], modelPool: [routeA],
    requirements: { ...requirements, strictAgent: 'codex', workspace: 'workspace-b' },
    facts: { discovery: discovered },
  })
  assert.equal(wrongWorkspace.selected, null)
  assert.equal(wrongWorkspace.explanation.reason, 'workspace-not-authorized')
})

test('provisional ranking exposes quality/capability/reliability/cost/latency explanations', () => {
  const weaker = {
    ...routeB,
    capabilities: { review: 85, reasoning: 85, coding: 85, context: 85 },
    pricing: { input: 10, output: 10 },
  }
  const facts = {
    now: 1000000,
    endpoints: {
      'fixture/a': { calls: 10, ok: 9, latencyMs: 100 },
      'fixture/b': { calls: 10, ok: 5, latencyMs: 5000 },
    },
  }
  const out = recommend({ modelPool: [weaker, routeA], facts })
  assert.equal(out.modelRoute.model, 'a')
  assert.deepEqual(out.rankingPolicy, {
    source: 'provisional', provisional: true,
    weights: { quality: 40, capability: 25, reliability: 20, cost: 10, latency: 5 },
  })
  const winner = out.scores[0]
  assert.equal(winner.model, 'a')
  assert.equal(winner.components.quality, 95)
  assert.equal(winner.components.capability, 100)
  assert.equal(winner.reliabilityStatus, 'observed')
  assert.equal(winner.costStatus, 'known')
  assert.equal(winner.samples, null)
  assert.equal(winner.sampleStatus, 'insufficient')
  assert.equal(out.coverage.cost.known, 2)
})

test('unknown quality, cost, reliability and samples remain null or insufficient', () => {
  const unknown = {
    ...routeB, capabilities: {}, pricing: undefined,
  }
  const out = recommend({ modelPool: [routeA, unknown] })
  const row = out.scores.find(score => score.model === 'b')
  assert.equal(row.components.quality, null)
  assert.equal(row.qualityStatus, 'insufficient')
  assert.equal(row.costUsd, null)
  assert.equal(row.components.cost, null)
  assert.equal(row.costStatus, 'unknown')
  assert.equal(row.components.reliability, null)
  assert.equal(row.reliabilityStatus, 'insufficient')
  assert.equal(row.samples, null)
  assert.equal(row.effectiveSamples, null)
  assert.equal(row.sampleStatus, 'insufficient')
  assert.equal(row.calls, null)
  assert.equal(row.score, null)
  assert.notEqual(row.components.reliability, 50)
  assert.notEqual(row.samples, 0)
})

test('explicit custom policy replaces provisional weights without changing production configuration', () => {
  const weights = { quality: 20, capability: 20, reliability: 20, cost: 20, latency: 20 }
  const out = recommend({ policy: { ranking: { weights } } })
  assert.equal(out.rankingPolicy.source, 'policy')
  assert.equal(out.rankingPolicy.provisional, false)
  assert.deepEqual(out.rankingPolicy.weights, weights)
  assert.deepEqual(recommend().rankingPolicy.weights,
    { quality: 40, capability: 25, reliability: 20, cost: 10, latency: 5 })
})

test('health facts feed the existing cooldown scorer and deterministic offline replay', () => {
  const facts = {
    now: 1000000,
    endpoints: { 'fixture/a': { calls: 4, ok: 4, latencyMs: 100, failureAt: 999999 } },
  }
  const input = { modelPool: [routeA, routeB], facts }
  const out = recommend(input)
  assert.equal(out.modelRoute.model, 'b')
  assert.ok(out.scores.find(row => row.model === 'a').reasons.includes('cooldown'))
  assert.deepEqual(recommend(input), out)
})

test('null routes, Agent routes and injected policy metadata never fabricate execution', () => {
  const policy = {
    recommendation: { recommendationId: 'injected-recommendation', descriptionPrefix: '[route-injected]' },
  }
  const external = recommend({
    agentPool: [agent], modelPool: [routeA], facts: { discovery: discovered }, policy,
    requirements: { ...requirements, strictAgent: 'codex' },
  })
  assert.equal(external.modelRoute, null)
  assert.equal(external.agentRoute.agentId, 'codex')
  assert.equal(external.selected.advisory, true)
  assert.equal(external.recommendationId, 'injected-recommendation')
  assert.equal(external.descriptionPrefix, '[route-injected]')
  assert.equal(Object.hasOwn(external, 'executed'), false)

  const empty = recommend({ modelPool: [], policy })
  assert.equal(empty.selected, null)
  assert.equal(empty.modelRoute, null)
  assert.equal(empty.agentRoute, null)
  assert.equal(empty.recommendationId, null)
  assert.equal(Object.hasOwn(empty, 'descriptionPrefix'), false)
})

test('shadow and replay inputs are deterministic and cancellation propagates', () => {
  const shadow = recommend({
    modelPool: [routeA, routeB],
    requirements: { ...requirements, strictModel: 'fixture/b' },
    facts: { now: 1234 },
    policy: { shadow: true },
  })
  assert.equal(shadow.shadow.mode, 'shadow')
  assert.deepEqual(shadow.shadow.baseline.modelRoute, { provider: 'fixture', model: 'b' })

  const nested = recommend({
    modelPool: [routeA],
    policy: { shadow: { requirements: { strictModel: 'fixture/missing' }, facts: { now: 1234 } } },
  })
  assert.equal(nested.shadow.mode, 'shadow')
  assert.equal(nested.shadow.recommendation.selected, null)
  assert.equal(nested.shadow.recommendation.explanation.reason, 'unknown-model')

  const controller = new AbortController()
  controller.abort()
  assert.throws(() => recommend({ signal: controller.signal }), error => error.name === 'AbortError')
})

test('SDK-shaped managed-task capabilities survive recommendation while unknown, remote and unauthorized routes stay excluded', () => {
  const sdkRoute = {
    provider: 'sdk-provider', model: 'sdk-model', enabled: true, local: true,
    tools: false, images: false, contextWindow: 32768,
    capabilities: {
      answer: true, research: true, source_evaluation: true, synthesis: true, critical_reasoning: true,
      tools: false, images: false, contextWindow: 32768, inferenceLocation: 'local',
    },
  }
  const requiredCapabilities = ['research', 'source_evaluation', 'synthesis', 'critical_reasoning']
  const capable = recommendCandidate({
    requirements: {
      ...requirements, localOnly: true, requiredCapabilities,
      strictModel: { provider: 'sdk-provider', model: 'sdk-model' },
    },
    modelPool: [sdkRoute],
  })
  assert.deepEqual(capable.modelRoute, { provider: 'sdk-provider', model: 'sdk-model' })
  assert.equal(capable.rejected.length, 0)

  const unknown = recommendCandidate({
    requirements: {
      ...requirements, localOnly: true, requiredCapabilities: [...requiredCapabilities, 'future_unknown'],
      strictModel: { provider: 'sdk-provider', model: 'sdk-model' },
    },
    modelPool: [sdkRoute],
  })
  assert.equal(unknown.selected, null)
  assert.equal(unknown.explanation.reason, 'capability-required')
  assert.equal(unknown.rejected[0].reasons[0].capability, 'future_unknown')

  const remote = recommendCandidate({
    requirements: { ...requirements, localOnly: true, requiredCapabilities, strictModel: 'fixture/a' },
    modelPool: [{ ...sdkRoute, provider: 'fixture', model: 'a', local: false,
      capabilities: { ...sdkRoute.capabilities, inferenceLocation: 'remote' } }],
  })
  assert.equal(remote.selected, null)
  assert.equal(remote.explanation.reason, 'not-local')

  const unauthorized = recommendCandidate({
    requirements: { ...requirements, localOnly: true, requiredCapabilities,
      strictModel: { provider: 'sdk-provider', model: 'sdk-model' } },
    modelPool: [sdkRoute], facts: { authorizedModels: [] },
  })
  assert.equal(unauthorized.selected, null)
  assert.equal(unauthorized.explanation.reason, 'unauthorized')
})
