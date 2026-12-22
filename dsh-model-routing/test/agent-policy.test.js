import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_AGENT_ID,
  createAgentRegistry,
  resolveAgentIdentity,
  selectAgent,
  validateAgentConfig,
} from '../agent-policy.js'

const nativeA = {
  provider: 'local', model: 'native-a', tier: 'frontier', enabled: true,
  local: true, tools: true, images: true, contextWindow: 16000,
}
const nativeB = { ...nativeA, model: 'native-b', local: false }
const request = { task: 'review', tokens: 1000, tools: false, images: false, localOnly: false }
const capabilities = {
  tools: true,
  images: true,
  contextWindow: 16000,
  inferenceLocation: 'remote',
  executionLocation: 'local',
  workspaces: ['workspace-a'],
}
const codex = {
  id: 'Codex', runtime: 'codex', enabled: true, providerId: 'codex-provider',
  provider: 'codex', toolName: 'codex_subagent', model: 'gpt-fixed', capabilities,
}
const kimi = {
  id: 'Kimi', runtime: 'acp', enabled: true, providerId: 'kimi-provider',
  provider: 'kimi', toolName: 'kimi_subagent', defaultModel: 'kimi-default',
  models: ['kimi-dynamic'], capabilities,
}
const available = { available: true }

function decide(config, overrides = {}, snapshot = {}) {
  const registry = createAgentRegistry(config)
  return selectAgent(registry, { ...request, ...overrides }, snapshot)
}

function externalConfig(agent = codex, extra = {}) {
  return { routes: [nativeA], agents: [agent], ...extra }
}

function externalSnapshot(agent = codex, observed = available, extra = {}) {
  return { discovery: { [agent.id]: {
    provider: agent.provider, staticModel: agent.model ?? agent.defaultModel ?? null, ...observed,
  } }, ...extra }
}

test('legacy config stays inactive and native DSH is the implicit canonical agent', () => {
  assert.equal(DEFAULT_AGENT_ID, 'dsh')
  const registry = createAgentRegistry({ routes: [nativeA] })
  assert.deepEqual(registry.agents.map(agent => [agent.id, agent.runtime]), [['dsh', 'native']])
  assert.deepEqual(selectAgent(registry, request), { active: false })
  const out = selectAgent(registry, { ...request, strictAgent: 'DSH' })
  assert.equal(out.reason, 'strict-agent')
  assert.deepEqual(out.route, { provider: 'local', model: 'native-a' })
  assert.equal(out.agentRoute, null)
  assert.equal(out.selected.advisory, false)
})

test('registry rejects malformed, duplicate, colliding and unknown configuration', () => {
  validateAgentConfig({})
  validateAgentConfig(externalConfig(codex, {
    agentAliases: { ' Code X ': 'codex' },
    taskAgent: { review: { candidates: ['code x', 'dsh'], fallback: 'eligible' } },
  }))
  for (const agents of [null, {}, 'codex', 1]) {
    assert.throws(() => validateAgentConfig({ agents }), /Invalid agents/)
  }
  assert.throws(() => validateAgentConfig({ agents: [{ id: 'x', runtime: 'other', enabled: true }] }), /runtime/)
  assert.throws(() => validateAgentConfig({ agents: [{ id: ' x', runtime: 'codex', enabled: true }] }), /identity/)
  assert.throws(() => validateAgentConfig({ agents: [{ id: 'other', runtime: 'native' }] }), /Native agent id/)
  assert.throws(() => validateAgentConfig({ agents: [{ id: 'dsh', runtime: 'codex', enabled: true }] }), /collides/)
  assert.throws(() => validateAgentConfig({ agents: [codex, { ...codex, id: 'CODEX' }] }), /Duplicate agent id/)
  assert.throws(() => validateAgentConfig({ agents: [
    { id: 'dsh', runtime: 'native' }, { id: 'DSH', runtime: 'native' },
  ] }), /Duplicate agent id/)
  assert.throws(() => validateAgentConfig(externalConfig(codex, {
    agentAliases: { 'Code X': 'codex', ' code   x ': 'codex' },
  })), /Duplicate agentAliases/)
  assert.throws(() => validateAgentConfig(externalConfig(codex, {
    agentAliases: { DSH: 'codex' },
  })), /collides/)
  assert.throws(() => validateAgentConfig(externalConfig(codex, {
    agentAliases: { code: 'missing' },
  })), /not configured/)
  assert.throws(() => validateAgentConfig(externalConfig(codex, {
    taskAgent: { nope: { candidates: ['codex'], fallback: 'none' } },
  })), /taskAgent task/)
  assert.throws(() => validateAgentConfig(externalConfig(codex, {
    taskAgent: { review: { candidates: ['missing'], fallback: 'none' } },
  })), /Unknown taskAgent candidate/)
  assert.throws(() => validateAgentConfig(externalConfig(codex, {
    agentAliases: { code: 'codex' },
    taskAgent: { review: { candidates: ['codex', 'code'], fallback: 'none' } },
  })), /Duplicate taskAgent candidate/)
  for (const taskAgent of [null, [], 'codex']) {
    assert.throws(() => validateAgentConfig({ taskAgent }), /Invalid taskAgent/)
  }
  for (const binding of [
    null, {}, { candidates: [], fallback: 'none' }, { candidates: ['dsh'], fallback: 'any' },
    { candidates: ['dsh'], fallback: 'none', strategy: 'ranked' },
  ]) {
    assert.throws(() => validateAgentConfig({ taskAgent: { review: binding } }), /Invalid taskAgent binding/)
  }
})

test('agent and capability shapes are validated without confusing fixed, default and dynamic models', () => {
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, extra: true }] }), /Invalid agent/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, enabled: 1 }] }), /enabled/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, model: 'a', defaultModel: 'b' }] }), /Fixed agent model/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, model: undefined, models: ['A', 'a'] }] }), /Duplicate agent model/)
  assert.throws(() => validateAgentConfig({ agents: [{ id: 'dsh', runtime: 'native', model: 'native-a' }] }), /model routes/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, capabilities: { tools: 'yes' } }] }), /capabilities.tools/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, capabilities: { unknown: true } }] }), /Invalid agent capabilities/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, capabilities: {
    operations: { effort: ['low', 'LOW'] },
  } }] }), /Duplicate agent capabilities.operations.effort/)
  assert.throws(() => validateAgentConfig({ agents: [{ ...codex, capabilities: {
    operations: { explicitModel: 1 },
  } }] }), /operations.explicitModel/)
})

test('canonical and alias identity reuse normalized case and whitespace semantics', () => {
  const registry = createAgentRegistry(externalConfig(codex, { agentAliases: { ' Code   X ': 'CODEX' } }))
  assert.deepEqual(resolveAgentIdentity('codex', registry), {
    target: { agentId: 'Codex', runtime: 'codex' }, mode: 'canonical',
  })
  assert.deepEqual(resolveAgentIdentity('  code x ', registry), {
    target: { agentId: 'Codex', runtime: 'codex' }, mode: 'alias',
  })
  assert.deepEqual(resolveAgentIdentity('missing', registry), { error: 'unknown-agent' })
  for (const value of [null, 1, {}, [], '', '   ', 'a\u0000b']) {
    assert.deepEqual(resolveAgentIdentity(value, registry), { error: 'invalid' })
  }
  const out = selectAgent(registry, { ...request, strictAgent: ' CODE   X ' }, externalSnapshot())
  assert.equal(out.selected.agentId, 'Codex')
  assert.equal(out.requestedAgent, 'Codex')
})

test('external agents require explicit enabled config and discovery never registers or authorizes one', () => {
  const disabled = decide(externalConfig({ ...codex, enabled: false }, ), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(disabled.reason, 'agent-disabled')
  const omitted = decide(externalConfig({ ...codex, enabled: undefined }), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(omitted.reason, 'agent-disabled')
  const unknown = decide({ routes: [nativeA] }, { strictAgent: 'codex' }, {
    discovery: { codex: { available: true } }, authorizedAgents: ['codex'],
  })
  assert.equal(unknown.reason, 'unknown-agent')
  assert.equal(unknown.selected, null)
  assert.equal(unknown.fallbackUsed, false)
})

test('authorization, discovery availability and availability shape have stable fail-closed rejections', () => {
  const denied = decide(externalConfig({ ...codex, authorized: false }), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(denied.reason, 'unauthorized')
  const notAllowed = decide(externalConfig(), { strictAgent: 'codex' }, externalSnapshot(codex, available, {
    authorizedAgents: ['dsh'],
  }))
  assert.equal(notAllowed.reason, 'unauthorized')
  const missing = decide(externalConfig(), { strictAgent: 'codex' })
  assert.equal(missing.reason, 'discovery-unknown')
  const offline = decide(externalConfig(), { strictAgent: 'codex' }, externalSnapshot(codex, { available: false }))
  assert.equal(offline.reason, 'agent-unavailable')
  const malformed = decide(externalConfig(), { strictAgent: 'codex' }, externalSnapshot(codex, { available: 'yes' }))
  assert.equal(malformed.reason, 'discovery-unknown')
  const allowed = decide(externalConfig(), { strictAgent: 'codex' }, externalSnapshot(codex, available, {
    authorizedAgents: ['codex'],
  }))
  assert.equal(allowed.selected.agentId, 'Codex')
  const nativeDenied = decide({ routes: [nativeA] }, { strictAgent: 'dsh' }, { authorizedModels: [] })
  assert.equal(nativeDenied.reason, 'unauthorized')
  const malformedModels = decide({ routes: [nativeA] }, { strictAgent: 'dsh' }, { authorizedModels: null })
  assert.equal(malformedModels.reason, 'unauthorized')
})

test('strictAgent distinguishes invalid shape from unresolved identity and never falls back', () => {
  for (const strictAgent of [null, 1, {}, [], '', '   ']) {
    assert.throws(() => decide(externalConfig(), { strictAgent }, externalSnapshot()), /Invalid strictAgent/)
  }
  const out = decide(externalConfig(), { strictAgent: 'missing' }, externalSnapshot())
  assert.equal(out.selected, null)
  assert.equal(out.route, null)
  assert.equal(out.agentRoute, null)
  assert.equal(out.reason, 'unknown-agent')
  assert.equal(out.requestedAgent, null)
  assert.deepEqual(out.eligible, [])
  assert.deepEqual(out.rejected, [])
  assert.throws(() => decide(externalConfig(), {
    strictAgent: 'dsh', preferredAgent: 'codex',
  }, externalSnapshot()), /mutually exclusive/)
})

test('preferredAgent applies only when eligible and otherwise records fallback or unresolved', () => {
  const applied = decide(externalConfig(), { preferredAgent: 'codex' }, externalSnapshot())
  assert.equal(applied.selected.agentId, 'Codex')
  assert.equal(applied.preferredAgentStatus, 'applied')
  assert.equal(applied.fallbackUsed, false)
  assert.equal(applied.reason, 'preferred-agent')

  const fallback = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, inferenceLocation: 'remote',
  } }), { preferredAgent: 'codex', localOnly: true }, externalSnapshot())
  assert.equal(fallback.selected.agentId, 'dsh')
  assert.equal(fallback.preferredAgentStatus, 'fallback')
  assert.equal(fallback.fallbackUsed, true)
  assert.equal(fallback.rejected.find(row => row.agentId === 'Codex').reason, 'not-local')

  const unresolved = decide(externalConfig(), { preferredAgent: 'missing' }, externalSnapshot())
  assert.equal(unresolved.selected.agentId, 'dsh')
  assert.equal(unresolved.preferredAgentStatus, 'unresolved')
  assert.equal(unresolved.preferredAgentError, 'unknown-agent')
  assert.equal(unresolved.fallbackUsed, true)
})

test('taskAgent walks candidates in configured order and honors eligible or none fallback', () => {
  const config = externalConfig(codex, {
    agents: [codex, kimi],
    agentAliases: { code: 'codex', k: 'kimi' },
    taskAgent: { review: { candidates: ['k', 'code'], fallback: 'none' } },
  })
  const ordered = decide(config, {}, { discovery: { codex: available, kimi: available } })
  assert.equal(ordered.selected.agentId, 'Kimi')
  assert.equal(ordered.reason, 'task-agent')
  assert.equal(ordered.fallbackUsed, false)

  const closed = externalConfig({ ...codex, enabled: false }, {
    taskAgent: { review: { candidates: ['codex'], fallback: 'none' } },
  })
  const noRoute = decide(closed, {}, externalSnapshot({ ...codex, enabled: false }))
  assert.equal(noRoute.selected, null)
  assert.equal(noRoute.reason, 'no-eligible-agent')
  assert.equal(noRoute.fallbackUsed, false)

  const open = externalConfig({ ...codex, enabled: false }, {
    taskAgent: { review: { candidates: ['codex'], fallback: 'eligible' } },
  })
  const fallback = decide(open, {}, externalSnapshot({ ...codex, enabled: false }))
  assert.equal(fallback.selected.agentId, 'dsh')
  assert.equal(fallback.fallbackUsed, true)
  assert.equal(fallback.reason, 'eligible-agent')
})

test('preferredAgent has priority on success and respects a closed task binding on fallback', () => {
  const base = externalConfig(codex, {
    taskAgent: { review: { candidates: ['dsh'], fallback: 'none' } },
  })
  const preferred = decide(base, { preferredAgent: 'codex' }, externalSnapshot())
  assert.equal(preferred.selected.agentId, 'Codex')
  assert.equal(preferred.preferredAgentStatus, 'applied')

  const unavailable = externalConfig({ ...codex, enabled: false }, {
    taskAgent: { review: { candidates: ['dsh'], fallback: 'none' } },
  })
  const fallback = decide(unavailable, { preferredAgent: 'codex' }, externalSnapshot())
  assert.equal(fallback.selected.agentId, 'dsh')
  assert.equal(fallback.preferredAgentStatus, 'fallback')

  const closed = externalConfig({ ...codex, enabled: false }, {
    taskAgent: { review: { candidates: ['codex'], fallback: 'none' } },
  })
  const noRoute = decide(closed, { preferredAgent: 'codex' }, externalSnapshot())
  assert.equal(noRoute.selected, null)
  assert.equal(noRoute.fallbackUsed, true)
})

test('joint strict Agent and model selection is exact-or-null across native and external candidates', () => {
  const config = externalConfig(codex, { routes: [nativeA, nativeB] })
  const native = decide(config, {
    strictAgent: 'dsh', strictModel: 'LOCAL/NATIVE-B',
  }, externalSnapshot())
  assert.deepEqual(native.route, { provider: 'local', model: 'native-b' })
  assert.equal(native.agentRoute, null)
  assert.equal(native.reason, 'strict-agent')

  const missing = decide(config, { strictAgent: 'dsh', strictModel: 'local/missing' }, externalSnapshot())
  assert.equal(missing.selected, null)
  assert.equal(missing.reason, 'unknown-model')

  const external = decide(config, { strictAgent: 'codex', strictModel: 'GPT-FIXED' }, externalSnapshot())
  assert.equal(external.route, null)
  assert.deepEqual(external.agentRoute, {
    agentId: 'Codex', providerId: 'codex-provider', provider: 'codex', toolName: 'codex_subagent',
    runtime: 'codex', model: 'gpt-fixed', modelSource: 'fixed', staticModel: 'gpt-fixed', revision: 'default',
  })
  const mismatch = decide(config, { strictAgent: 'codex', strictModel: 'other' }, externalSnapshot())
  assert.equal(mismatch.selected, null)
  assert.equal(mismatch.reason, 'strict-model')
  assert.throws(() => decide(config, {
    strictAgent: 'dsh', strictModel: 'local/native-a', preferredModel: 'local/native-b',
  }, externalSnapshot()), /strictModel and preferredModel/)
})

test('strictAgent composes with preferredModel and preferredAgent composes with strictModel', () => {
  const config = externalConfig(codex, { routes: [nativeA, nativeB] })
  const preferredModel = decide(config, {
    strictAgent: 'dsh', preferredModel: 'local/native-b',
  }, externalSnapshot())
  assert.equal(preferredModel.route.model, 'native-b')
  assert.equal(preferredModel.reason, 'strict-agent')

  const preferredAgent = decide(config, {
    preferredAgent: 'codex', strictModel: 'local/native-b',
  }, externalSnapshot())
  assert.equal(preferredAgent.selected.agentId, 'dsh')
  assert.equal(preferredAgent.route.model, 'native-b')
  assert.equal(preferredAgent.preferredAgentStatus, 'fallback')
})

test('localOnly checks inferenceLocation independently of local CLI execution', () => {
  const remote = decide(externalConfig(), { strictAgent: 'codex', localOnly: true }, externalSnapshot())
  assert.equal(remote.reason, 'not-local')
  assert.equal(remote.rejected[0].reason, 'not-local')
  assert.equal(remote.rejected[0].agentRoute.model, 'gpt-fixed')

  const local = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, inferenceLocation: 'local', executionLocation: 'local',
  } }), { strictAgent: 'codex', localOnly: true }, externalSnapshot())
  assert.equal(local.selected.agentId, 'Codex')
  assert.equal(local.capability.inferenceLocation, 'local')
  assert.equal(local.capability.executionLocation, 'local')

  const unknown = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, inferenceLocation: undefined,
  } }), { strictAgent: 'codex', localOnly: true }, externalSnapshot())
  assert.equal(unknown.reason, 'not-local')
})

test('workspace support and per-workspace authorization are independent hard constraints', () => {
  const allowed = decide(externalConfig(), { strictAgent: 'codex', workspace: 'workspace-a' }, externalSnapshot())
  assert.equal(allowed.selected.agentId, 'Codex')
  assert.equal(allowed.capability.workspace, true)
  const denied = decide(externalConfig(), { strictAgent: 'codex', workspace: 'workspace-b' }, externalSnapshot())
  assert.equal(denied.reason, 'workspace-not-authorized')
  const unsupported = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, workspaces: undefined,
  } }), { strictAgent: 'codex', workspace: 'workspace-a' }, externalSnapshot())
  assert.equal(unsupported.reason, 'workspace-unsupported')
})

test('tools, images and context reject unknown or insufficient capabilities before selection', () => {
  const noTools = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, tools: false,
  } }), { strictAgent: 'codex', tools: true }, externalSnapshot())
  assert.equal(noTools.reason, 'tools-required')
  const noImages = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, images: false,
  } }), { strictAgent: 'codex', images: true }, externalSnapshot())
  assert.equal(noImages.reason, 'images-required')
  const unknownContext = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, contextWindow: undefined,
  } }), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(unknownContext.reason, 'context-unknown')
  const smallContext = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, contextWindow: 500,
  } }), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(smallContext.reason, 'context-too-small')
  const observedSmall = decide(externalConfig(), { strictAgent: 'codex' }, externalSnapshot(codex, {
    available: true, capabilities: { contextWindow: 500 },
  }))
  assert.equal(observedSmall.reason, 'context-too-small')

  const unknown = decide(externalConfig({ ...codex, capabilities: {
    contextWindow: 16000,
  } }), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(unknown.capability.tools, null)
  assert.equal(unknown.capability.images, null)
  assert.notEqual(unknown.capability.tools, false)
})

test('fixed and default models do not imply dynamic explicitModel, effort or resume support', () => {
  const fixed = decide(externalConfig(), { strictAgent: 'codex', strictModel: 'gpt-fixed' }, externalSnapshot())
  assert.equal(fixed.agentRoute.modelSource, 'fixed')
  assert.equal(fixed.capability.operations.explicitModel, false)
  assert.equal(fixed.capability.operations.effort, null)
  assert.equal(fixed.capability.operations.resume, false)

  const defaultModel = decide(externalConfig(kimi), { strictAgent: 'kimi', strictModel: 'KIMI-DEFAULT' },
    externalSnapshot(kimi))
  assert.equal(defaultModel.agentRoute.modelSource, 'default')
  const dynamicUnsupported = decide(externalConfig(kimi), { strictAgent: 'kimi', strictModel: 'kimi-dynamic' },
    externalSnapshot(kimi))
  assert.equal(dynamicUnsupported.selected, null)
  assert.equal(dynamicUnsupported.reason, 'explicit-model-unsupported')
})

test('dynamic models require explicitModel support and a configured model allowlist', () => {
  const dynamicKimi = {
    ...kimi,
    capabilities: { ...capabilities, operations: { explicitModel: true } },
  }
  const config = externalConfig(dynamicKimi)
  const snapshot = externalSnapshot(dynamicKimi)
  const dynamic = decide(config, { strictAgent: 'kimi', strictModel: 'KIMI-DYNAMIC' }, snapshot)
  assert.equal(dynamic.agentRoute.model, 'kimi-dynamic')
  assert.equal(dynamic.agentRoute.modelSource, 'dynamic')
  assert.equal(dynamic.route, null)
  const denied = decide(config, { strictAgent: 'kimi', strictModel: 'other' }, snapshot)
  assert.equal(denied.reason, 'model-unauthorized')
  const preferred = decide(config, { strictAgent: 'kimi', preferredModel: 'kimi-dynamic' }, snapshot)
  assert.equal(preferred.agentRoute.modelSource, 'dynamic')
  assert.equal(preferred.selected.agentRoute.model, 'kimi-dynamic')
  const endpoint = decide(config, {
    strictAgent: 'kimi', strictModel: { provider: 'not-a-provider', model: 'kimi-dynamic' },
  }, snapshot)
  assert.equal(endpoint.reason, 'model-endpoint-unsupported')
})

test('reasoningEffort requires explicit support and preserves unknown versus unsupported', () => {
  const unsupported = decide(externalConfig(), { strictAgent: 'codex', reasoningEffort: 'low' }, externalSnapshot())
  assert.equal(unsupported.reason, 'effort-unknown')
  assert.equal(unsupported.effort, null)

  const effortAgent = { ...codex, capabilities: {
    ...capabilities, operations: { effort: ['low'] },
  } }
  const supported = decide(externalConfig(effortAgent), { strictAgent: 'codex', reasoningEffort: 'LOW' },
    externalSnapshot(effortAgent))
  assert.equal(supported.selected.agentId, 'Codex')
  assert.equal(supported.effort, 'LOW')
  assert.deepEqual(supported.capability.operations.effort, ['low'])
  const wrong = decide(externalConfig(effortAgent), { strictAgent: 'codex', reasoningEffort: 'high' },
    externalSnapshot(effortAgent))
  assert.equal(wrong.reason, 'effort-unsupported')

  const nativeUnknown = decide({ routes: [nativeA] }, { strictAgent: 'dsh', reasoningEffort: 'low' })
  assert.equal(nativeUnknown.reason, 'effort-unknown')
  const native = decide({ routes: [nativeA] }, { strictAgent: 'dsh', reasoningEffort: 'low' }, {
    modelInfo: { 'local/native-a': { reasoning: { efforts: [{ id: 'low' }] } } },
  })
  assert.equal(native.effort, 'low')
  const nativeSupported = decide({ routes: [nativeA] }, { strictAgent: 'dsh', reasoningEffort: 'low' }, {
    modelInfo: { 'local/native-a': { reasoning: { efforts: ['low'] } } },
  })
  assert.equal(nativeSupported.effort, 'low')
})

test('policy behavior is engine-version independent and output contains only structured routing data', () => {
  const outputs = ['v1', 'v2-shadow', 'v2-active'].map(engineVersion => decide(
    externalConfig(codex, { engineVersion }),
    { preferredAgent: 'codex', reasoningEffort: undefined },
    externalSnapshot(),
  ))
  assert.deepEqual(outputs[1], outputs[0])
  assert.deepEqual(outputs[2], outputs[0])
  const out = decide(externalConfig(), { strictAgent: 'codex', summary: 'private raw summary' }, externalSnapshot())
  assert.equal(Object.hasOwn(out, 'summary'), false)
  assert.equal(JSON.stringify(out).includes('private raw summary'), false)
  assert.equal(out.selected.route, null)
  assert.equal(out.selected.agentRoute.runtime, 'codex')
  assert.equal(out.selected.advisory, true)
  assert.equal(Object.hasOwn(out.selected, 'modelReason'), false)
  assert.equal(Object.hasOwn(out.selected, 'workspaceIds'), false)
})

test('denied preferredAgent is terminal and cannot fall back to implicit dsh', () => {
  const configuredDenial = decide(externalConfig({ ...codex, authorized: false }), { preferredAgent: 'codex' }, externalSnapshot())
  const currentDenial = decide(externalConfig(), { preferredAgent: 'codex' },
    externalSnapshot(codex, available, { authorizedAgents: ['dsh'] }))
  for (const out of [configuredDenial, currentDenial]) {
    assert.equal(out.selected, null)
    assert.equal(out.route, null)
    assert.equal(out.agentRoute, null)
    assert.equal(out.reason, 'unauthorized')
    assert.equal(out.preferredAgentStatus, 'denied')
    assert.equal(out.fallbackUsed, false)
  }
})

test('taskAgent stops at a denied candidate but preserves an earlier eligible selection', () => {
  const agents = [{ ...codex, authorized: false }, kimi]
  const denied = decide(externalConfig(codex, {
    agents,
    taskAgent: { review: { candidates: ['codex', 'kimi'], fallback: 'eligible' } },
  }), {}, { discovery: { codex: available, kimi: available } })
  assert.equal(denied.selected, null)
  assert.equal(denied.reason, 'unauthorized')
  assert.equal(denied.route, null)

  const earlier = decide(externalConfig(codex, {
    agents,
    taskAgent: { review: { candidates: ['kimi', 'codex'], fallback: 'eligible' } },
  }), {}, { discovery: { codex: available, kimi: available } })
  assert.equal(earlier.selected.agentId, 'Kimi')
  assert.equal(earlier.reason, 'task-agent')
})

test('duplicate providerIds and normalized discovery keys fail closed', () => {
  assert.throws(() => validateAgentConfig({ agents: [codex, { ...kimi, providerId: 'CODEX-PROVIDER' }] }),
    /Duplicate agent providerId/)
  const duplicate = decide(externalConfig(), { strictAgent: 'codex' }, {
    discovery: { Codex: available, ' codex ': available },
  })
  assert.equal(duplicate.selected, null)
  assert.equal(duplicate.reason, 'discovery-ambiguous')
})

test('explicit discovery identity mismatches cannot supply another runtime capabilities', () => {
  for (const observed of [
    { ...available, providerId: 'other' },
    { ...available, runtime: 'kimi-code' },
    { ...available, protocol: 'acp' },
  ]) {
    const out = decide(externalConfig(), { strictAgent: 'codex' }, { discovery: { codex: observed } })
    assert.equal(out.selected, null)
    assert.equal(out.reason, 'discovery-mismatch')
  }
  const wrongAcp = decide(externalConfig(kimi), { strictAgent: 'kimi' }, {
    discovery: { kimi: { ...available, runtime: 'codex', protocol: 'codex' } },
  })
  assert.equal(wrongAcp.reason, 'discovery-mismatch')
  const acp = decide(externalConfig(kimi), { strictAgent: 'kimi' }, {
    discovery: { kimi: { ...available, runtime: 'kimi-code', protocol: 'ACP' } },
  })
  assert.equal(acp.selected.agentId, 'Kimi')
})

test('conflicting configured, discovered and route locality becomes unknown', () => {
  const observed = { available: true, capabilities: { inferenceLocation: 'local' } }
  const conflict = decide(externalConfig(), { strictAgent: 'codex' }, { discovery: { codex: observed } })
  assert.equal(conflict.selected.agentId, 'Codex')
  assert.equal(conflict.capability.inferenceLocation, null)
  const localOnly = decide(externalConfig(), { strictAgent: 'codex', localOnly: true }, { discovery: { codex: observed } })
  assert.equal(localOnly.reason, 'not-local')

  const nativeConflict = decide({ routes: [nativeA] }, { strictAgent: 'dsh', localOnly: true }, {
    discovery: { dsh: { available: true, capabilities: { inferenceLocation: 'remote' } } },
  })
  assert.equal(nativeConflict.reason, 'not-local')
  const unknownExecution = decide(externalConfig({ ...codex, capabilities: {
    ...capabilities, executionLocation: undefined,
  } }), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(unknownExecution.capability.executionLocation, null)
})

test('discovery can shrink but never grant workspace authorization', () => {
  const unconfigured = { ...codex, capabilities: { ...capabilities, workspaces: undefined } }
  const noGrant = decide(externalConfig(unconfigured), { strictAgent: 'codex', workspace: 'workspace-b' }, {
    discovery: { codex: { available: true, capabilities: { workspaces: ['workspace-b'] } } },
  })
  assert.equal(noGrant.selected, null)
  assert.equal(noGrant.reason, 'workspace-unsupported')
  const shrunk = decide(externalConfig(), { strictAgent: 'codex', workspace: 'workspace-a' }, {
    discovery: { codex: { available: true, capabilities: { workspaces: ['workspace-b'] } } },
  })
  assert.equal(shrunk.reason, 'workspace-unsupported')
})

test('effort false wins, true is a wildcard input and finite lists intersect', () => {
  const run = (configured, discovered, reasoningEffort) => {
    const agent = { ...codex, capabilities: { ...capabilities, operations: { effort: configured } } }
    return decide(externalConfig(agent), { strictAgent: 'codex', reasoningEffort }, {
      discovery: { codex: { available: true, capabilities: { operations: { effort: discovered } } } },
    })
  }
  assert.deepEqual(run(true, ['low'], 'low').capability.operations.effort, ['low'])
  assert.equal(run(true, ['low'], 'high').reason, 'effort-unsupported')
  assert.deepEqual(run(['low'], true, 'low').capability.operations.effort, ['low'])
  assert.equal(run(['low'], true, 'high').reason, 'effort-unsupported')
  assert.equal(run(false, true, 'low').reason, 'effort-unsupported')
  assert.equal(run(['low', 'high'], ['low'], 'high').reason, 'effort-unsupported')

  const native = { ...nativeA, reasoning: { efforts: ['low', 'high'] } }
  const config = { routes: [native], agents: [{ id: 'dsh', runtime: 'native', capabilities: { operations: { effort: true } } }] }
  const snapshot = { modelInfo: { 'local/native-a': { reasoning: { efforts: [{ id: 'low' }] } } } }
  assert.equal(decide(config, { strictAgent: 'dsh', reasoningEffort: 'high' }, snapshot).reason, 'effort-unsupported')
  assert.equal(decide(config, { strictAgent: 'dsh', reasoningEffort: 'low' }, snapshot).selected.agentId, 'dsh')
})

test('unknown external effort and explicitModel stay distinct from unsupported', () => {
  const unknown = decide(externalConfig(), { strictAgent: 'codex' }, externalSnapshot())
  assert.equal(unknown.capability.operations.effort, null)
  assert.equal(decide(externalConfig(), { strictAgent: 'codex', reasoningEffort: 'low' }, externalSnapshot()).reason,
    'effort-unknown')
  const unsupportedAgent = { ...codex, capabilities: { ...capabilities, operations: { effort: false } } }
  assert.equal(decide(externalConfig(unsupportedAgent), { strictAgent: 'codex', reasoningEffort: 'low' },
    externalSnapshot(unsupportedAgent)).reason, 'effort-unsupported')

  const dynamic = { ...kimi, models: ['kimi-dynamic'] }
  const snapshot = { discovery: { kimi: { available: true, capabilities: { operations: { explicitModel: undefined } } } } }
  assert.equal(decide(externalConfig(dynamic), { strictAgent: 'kimi' }, snapshot).capability.operations.explicitModel, null)
  assert.equal(decide(externalConfig(dynamic), { strictAgent: 'kimi', strictModel: 'kimi-dynamic' }, snapshot).reason,
    'explicit-model-unknown')
})

test('unresolved strictAgent uses only the validated model projection and drops nested canaries', () => {
  const out = decide(externalConfig(), {
    strictAgent: 'missing',
    strictModel: { provider: 'p', model: 'missing', summary: 'nested-canary', rawContent: { secret: 'raw-canary' } },
  }, externalSnapshot())
  assert.deepEqual(out.requestedModel, { provider: 'p', model: 'missing' })
  assert.equal(JSON.stringify(out).includes('nested-canary'), false)
  assert.equal(JSON.stringify(out).includes('raw-canary'), false)
})

test('invalid observed effort IDs are neither echoed nor able to expand configured support', () => {
  const invalidValues = [
    ['bad\nid'], ['x'.repeat(161)], ['low', 'LOW'], Array.from({ length: 33 }, (_, i) => 'effort-' + i),
  ]
  for (const effort of invalidValues) {
    const out = decide(externalConfig(), { strictAgent: 'codex' }, {
      discovery: { codex: { available: true, capabilities: { operations: { effort } } } },
    })
    assert.equal(out.capability.operations.effort, null)
    assert.equal(JSON.stringify(out).includes('bad\nid'), false)
  }
  const agent = { ...codex, capabilities: { ...capabilities, operations: { effort: ['low'] } } }
  const constrained = decide(externalConfig(agent), { strictAgent: 'codex', reasoningEffort: 'high' }, {
    discovery: { codex: { available: true, capabilities: { operations: { effort: ['bad\nid'] } } } },
  })
  assert.equal(constrained.reason, 'effort-unsupported')
})

test('strict native model reasons come from the resolved target, not another route', () => {
  const disabled = { ...nativeA, model: 'disabled', enabled: false }
  const missing = decide({ routes: [disabled, nativeB] }, { strictAgent: 'dsh', strictModel: 'local/missing' })
  assert.equal(missing.reason, 'unknown-model')
  const targetDisabled = decide({ routes: [disabled, nativeB] }, { strictAgent: 'dsh', strictModel: 'local/disabled' })
  assert.equal(targetDisabled.reason, 'model-disabled')
  const targetDenied = decide({ routes: [nativeA, nativeB] }, { strictAgent: 'dsh', strictModel: 'local/native-a' }, {
    authorizedModels: [{ provider: 'local', model: 'native-b' }],
  })
  assert.equal(targetDenied.reason, 'unauthorized')
  const external = decide(externalConfig(), { strictAgent: 'codex', strictModel: 'other' }, externalSnapshot())
  assert.equal(external.reason, 'strict-model')
  assert.equal(external.rejected.some(row => row.reason === 'unknown-model'), false)
})

test('staticModel proves fixed/default identity and rejects provider or model mismatches', () => {
  const providerMismatch = decide(externalConfig(), { strictAgent: 'codex' }, {
    discovery: { codex: { ...available, provider: 'other', staticModel: 'gpt-fixed' } },
  })
  assert.equal(providerMismatch.reason, 'discovery-mismatch')
  const mismatch = decide(externalConfig(), { strictAgent: 'codex' }, {
    discovery: { codex: { ...available, provider: 'codex', staticModel: 'other-model' } },
  })
  assert.equal(mismatch.selected, null)
  assert.equal(mismatch.reason, 'static-model-mismatch')
  const unverified = decide(externalConfig(), { strictAgent: 'codex' }, {
    discovery: { codex: { ...available, provider: 'codex', staticModel: null } },
  })
  assert.equal(unverified.selected, null)
  assert.equal(unverified.reason, 'static-model-unverified')

  const undeclared = { ...kimi, defaultModel: undefined, models: undefined }
  const proved = decide(externalConfig(undeclared), { strictAgent: 'kimi' }, {
    discovery: { kimi: { ...available, provider: 'kimi', runtime: 'kimi-code', protocol: 'acp', staticModel: 'host-static' } },
  })
  assert.equal(proved.agentRoute.model, 'host-static')
  assert.equal(proved.agentRoute.modelSource, 'fixed')
  assert.equal(proved.agentRoute.staticModel, 'host-static')
  assert.equal(Object.hasOwn(proved, 'actual'), false)
  const unconfiguredRuntimeDefault = decide(externalConfig(undeclared), { strictAgent: 'kimi' }, {
    discovery: { kimi: { ...available, provider: 'kimi', runtime: 'kimi-code', protocol: 'acp', staticModel: null } },
  })
  assert.equal(unconfiguredRuntimeDefault.agentRoute.model, null)
  assert.equal(unconfiguredRuntimeDefault.agentRoute.modelSource, 'runtime-default')
})

test('real static proof coexists with strict and preferred dynamic allowlist selection', () => {
  const agent = { ...kimi, defaultModel: undefined, models: ['dynamic-a'],
    capabilities: { ...capabilities, operations: { explicitModel: true } } }
  const snapshot = { discovery: { kimi: {
    ...available, provider: 'kimi', runtime: 'kimi-code', protocol: 'acp', staticModel: 'host-static',
    capabilities: { operations: { explicitModel: true } },
  } } }
  const ordinary = decide(externalConfig(agent), { strictAgent: 'kimi' }, snapshot)
  assert.equal(ordinary.agentRoute.model, 'host-static')
  assert.equal(ordinary.agentRoute.modelSource, 'fixed')
  const strict = decide(externalConfig(agent), { strictAgent: 'kimi', strictModel: 'dynamic-a' }, snapshot)
  assert.equal(strict.agentRoute.model, 'dynamic-a')
  assert.equal(strict.agentRoute.modelSource, 'dynamic')
  assert.equal(strict.agentRoute.staticModel, 'host-static')
  const preferred = decide(externalConfig(agent), { strictAgent: 'kimi', preferredModel: 'dynamic-a' }, snapshot)
  assert.equal(preferred.agentRoute.model, 'dynamic-a')
  assert.equal(preferred.agentRoute.modelSource, 'dynamic')
  const staticRequest = decide(externalConfig(agent), { strictAgent: 'kimi', strictModel: 'host-static' }, snapshot)
  assert.equal(staticRequest.agentRoute.modelSource, 'fixed')
  assert.equal(decide(externalConfig(agent), { strictAgent: 'kimi', strictModel: 'other' }, snapshot).reason,
    'model-unauthorized')
})

test('operation denied is terminal and preferred denial is not a fallback', () => {
  const snapshot = { discovery: { codex: { ...available, available: false, operationDenied: true } } }
  const strict = decide(externalConfig(), { strictAgent: 'codex' }, snapshot)
  assert.equal(strict.reason, 'operation-denied')
  assert.equal(strict.selected, null)
  const preferred = decide(externalConfig(), { preferredAgent: 'codex' }, snapshot)
  assert.equal(preferred.reason, 'operation-denied')
  assert.equal(preferred.selected, null)
  assert.equal(preferred.preferredAgentStatus, 'denied')
  assert.equal(preferred.fallbackUsed, false)
  const task = decide(externalConfig(codex, {
    agents: [codex, kimi],
    taskAgent: { review: { candidates: ['codex', 'kimi'], fallback: 'eligible' } },
  }), {}, { discovery: { codex: { available: false, operationDenied: true }, kimi: available } })
  assert.equal(task.selected, null)
  assert.equal(task.reason, 'operation-denied')
})

test('explicit invalid locations never fall back to configured or route local priors', () => {
  const localAgent = { ...codex, capabilities: { ...capabilities, inferenceLocation: 'local' } }
  for (const inferenceLocation of ['unknown', 'mixed', 'local ', 0]) {
    const out = decide(externalConfig(localAgent), { strictAgent: 'codex', localOnly: true }, {
      discovery: { codex: { available: true, staticModel: 'gpt-fixed', capabilities: { inferenceLocation } } },
    })
    assert.equal(out.reason, 'not-local')
  }
  const missing = decide(externalConfig(localAgent), { strictAgent: 'codex', localOnly: true }, {
    discovery: { codex: { available: true, staticModel: 'gpt-fixed', capabilities: {} } },
  })
  assert.equal(missing.selected.agentId, 'Codex')
  const native = decide({ routes: [nativeA] }, { strictAgent: 'dsh', localOnly: true }, {
    discovery: { dsh: { available: true, capabilities: { inferenceLocation: 'unknown' } } },
  })
  assert.equal(native.reason, 'not-local')
})

test('strict native missing model stays unknown-model with an empty route registry', () => {
  const out = decide({ routes: [] }, { strictAgent: 'dsh', strictModel: 'local/missing' })
  assert.equal(out.selected, null)
  assert.equal(out.reason, 'unknown-model')
})

test('an accepted abort signal is never swallowed, including on the legacy path', () => {
  const controller = new AbortController()
  controller.abort()
  for (const config of [{ routes: [nativeA] }, externalConfig()]) {
    assert.throws(() => decide(config, { strictAgent: config.agents ? 'codex' : undefined }, {
      ...externalSnapshot(), signal: controller.signal,
    }), error => error.name === 'AbortError')
  }
})
