import { createAgentRegistry, selectAgent } from './agent-policy.js'
import { classify, providerProfile, selectV2 } from './intelligent-routing.js'
import {
  buildAliasIndex,
  checkResolvedRoute,
  normalizeAliasKey,
  parseTaskTarget,
  preflightRoute,
  resolveModelIdentity,
  sameEndpoint,
} from './policy.js'

export const CAPABILITY_ROUTING_SCHEMA = 'dsh-capability-routing/v1'

const PROVISIONAL_WEIGHTS = Object.freeze({
  quality: 40,
  capability: 25,
  reliability: 20,
  cost: 10,
  latency: 5,
})
const AGENT_FIELDS = [
  'id', 'runtime', 'enabled', 'authorized', 'providerId', 'provider', 'toolName',
  'model', 'defaultModel', 'models', 'capabilities', 'scores', 'revision',
]
const CAPABILITY_FIELDS = [
  'tools', 'images', 'contextWindow', 'inferenceLocation', 'executionLocation', 'workspaces', 'operations',
]
const SENSITIVITY_LEVELS = ['public', 'internal', 'confidential', 'restricted', 'secret']
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const routeKey = route => route.provider + '/' + route.model
const pair = route => ({ provider: route.provider, model: route.model })
const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

function reason(code, details = {}) {
  return { code, ...details }
}

function rejection(identity, reasons) {
  const list = Array.isArray(reasons) ? reasons : [isObject(reasons) && typeof reasons.code === 'string' ? reasons : reason(String(reasons))]
  return { ...identity, reason: list[0]?.code ?? 'no-eligible-route', reasons: list }
}

function normalizeRequirements(input, agentPool, policy) {
  if (!isObject(input)) throw Error('Invalid requirements')
  let request = {
    task: 'unknown', summary: '', tools: false, images: false, localOnly: false,
    ...input,
  }
  if (request.override !== undefined && request.override !== null) {
    const override = request.override
    if (typeof override === 'string') {
      const aliases = policy?.agentAliases ?? {}
      const key = normalizeAliasKey(override)
      const agent = agentPool.find(candidate => normalizeAliasKey(candidate.id) === key) ??
        agentPool.find(candidate => normalizeAliasKey(aliases[candidate.id]) === key)
      const aliasTarget = Object.entries(aliases).find(([alias]) => normalizeAliasKey(alias) === key)?.[1]
      if (agent || aliasTarget || normalizeAliasKey(override) === 'dsh') request.strictAgent = override
      else request.strictModel = override
    } else if (isObject(override)) {
      if (override.agentId !== undefined || override.agent !== undefined) {
        request.strictAgent = override.agentId ?? override.agent
      }
      if (override.provider !== undefined || override.model !== undefined) {
        if (override.provider !== undefined) request.strictModel = pair(override)
        else if (override.model !== undefined) request.strictModel = override.model
      }
    } else throw Error('Invalid override')
    delete request.preferredAgent
    delete request.preferredModel
  }
  if (!Number.isSafeInteger(request.tokens) || request.tokens < 1 || typeof request.task !== 'string' || !request.task ||
      typeof request.summary !== 'string' || !['tools', 'images', 'localOnly'].every(field => typeof request[field] === 'boolean')) {
    throw Error('Invalid capability routing requirements')
  }
  return request
}

function modelInfo(facts, route) {
  const info = facts.modelInfo
  if (!isObject(info)) return {}
  const key = routeKey(route).toLowerCase()
  return Object.entries(info).find(([id]) => id.toLowerCase() === key)?.[1] ?? {}
}

function healthEntry(facts, ...keys) {
  for (const source of [facts.health, facts.availability]) {
    if (!isObject(source)) continue
    for (const key of keys) {
      if (typeof key !== 'string') continue
      const match = Object.entries(source).find(([id]) => id.toLowerCase() === key.toLowerCase())
      if (match) return match[1]
    }
  }
  return undefined
}

function unhealthy(value) {
  return value === false || value === 'unavailable' || value === 'unhealthy' ||
    (isObject(value) && (value.available === false || value.healthy === false ||
      ['unavailable', 'unhealthy', 'disabled'].includes(value.status)))
}

function listedTarget(list, candidate, kind) {
  if (list === undefined) return true
  if (!Array.isArray(list)) return false
  if (kind === 'model') return list.some(target => {
    const parsed = parseTaskTarget(target)
    return parsed && sameEndpoint(parsed, candidate)
  })
  return list.some(target => typeof target === 'string' && normalizeAliasKey(target) === normalizeAliasKey(candidate.id))
}

function sensitivitySupported(candidate, required) {
  const raw = candidate.sensitivity ?? candidate.maxSensitivity ?? candidate.capabilities?.sensitivity ??
    candidate.capabilities?.sensitivities
  if (Array.isArray(raw)) return raw.includes(required)
  if (typeof raw !== 'string' || typeof required !== 'string') return false
  const supportedLevel = SENSITIVITY_LEVELS.indexOf(raw)
  const requiredLevel = SENSITIVITY_LEVELS.indexOf(required)
  return supportedLevel >= 0 && requiredLevel >= 0 ? supportedLevel >= requiredLevel : raw === required
}

function capabilityValue(candidate, name) {
  if (name === 'tools' || name === 'images' || name === 'structuredOutput' || name === 'contextWindow') {
    return candidate[name] ?? candidate.capabilities?.[name]
  }
  return candidate.capabilities?.[name] ?? candidate[name]
}

function capabilitySupported(actual, expected) {
  if (expected === true) return actual === true
  if (expected === false) return actual === false
  if (typeof expected === 'number') return Number.isFinite(actual) && actual >= expected
  if (typeof expected === 'string') return actual === expected || (Array.isArray(actual) && actual.includes(expected))
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every(value => actual.includes(value))
  return false
}

function requiredCapabilityReasons(candidate, request) {
  const required = request.requiredCapabilities ?? request.constraints?.requiredCapabilities ?? request.capabilities
  if (required === undefined) return []
  const entries = Array.isArray(required) ? required.map(name => [name, true])
    : isObject(required) ? Object.entries(required) : [['capabilities', true]]
  const reasons = []
  for (const [name, expected] of entries) {
    const actual = capabilityValue(candidate, name)
    if (!capabilitySupported(actual, expected)) reasons.push(reason('capability-required', {
      capability: name,
      required: expected,
      actual: actual == null || ['string', 'number', 'boolean'].includes(typeof actual) || Array.isArray(actual) ? actual ?? null : null,
    }))
  }
  return reasons
}

function commonConstraintReasons(candidate, request, kind) {
  const constraints = request.constraints ?? {}
  const reasons = []
  const runtime = request.runtime ?? request.requiredRuntime ?? constraints.runtime
  if (runtime !== undefined) {
    const supported = Array.isArray(runtime) ? runtime.includes(candidate.runtime) : candidate.runtime === runtime
    if (!supported) reasons.push(reason('runtime-required', { required: runtime, actual: candidate.runtime }))
  }
  const sensitivity = request.sensitivity ?? constraints.sensitivity
  if (sensitivity !== undefined && !sensitivitySupported(candidate, sensitivity)) {
    reasons.push(reason('sensitivity-required', { required: sensitivity }))
  }
  if (kind === 'model') {
    const allowedModels = request.allowedModels ?? constraints.models ?? constraints.allowedModels
    if (!listedTarget(allowedModels, candidate, 'model')) reasons.push(reason('explicit-constraint', { constraint: 'models' }))
    const providers = request.allowedProviders ?? constraints.providers ?? constraints.allowedProviders
    if (providers !== undefined && (!Array.isArray(providers) || !providers.some(provider => sameText(provider, candidate.provider)))) {
      reasons.push(reason('explicit-constraint', { constraint: 'providers' }))
    }
  } else {
    const allowedAgents = request.allowedAgents ?? constraints.agents ?? constraints.allowedAgents
    if (!listedTarget(allowedAgents, candidate, 'agent')) reasons.push(reason('explicit-constraint', { constraint: 'agents' }))
  }
  return reasons
}

function costUsd(route, info, request) {
  const pricing = { ...info?.pricing, ...route.pricing }
  const reads = request.cacheReadTokens ?? 0
  const writes = request.cacheWriteTokens ?? 0
  const valid = value => Number.isFinite(value) && value >= 0
  if (request.outputTokens == null || !valid(pricing.input) || !valid(pricing.output) ||
      (reads > 0 && !valid(pricing.cacheRead)) || (writes > 0 && !valid(pricing.cacheWrite))) return null
  const uncached = request.tokens - request.outputTokens - reads - writes
  return (uncached * pricing.input + request.outputTokens * pricing.output +
    reads * (pricing.cacheRead ?? 0) + writes * (pricing.cacheWrite ?? 0)) / 1e6
}

function modelConstraintReasons(route, info, request, facts) {
  const reasons = commonConstraintReasons({ ...route, runtime: 'native' }, request, 'model')
  reasons.push(...requiredCapabilityReasons(route, request))
  if (request.structuredOutput && (route.structuredOutput ?? info.structuredOutput) !== true) {
    reasons.push(reason('structured-output-required'))
  }
  const health = healthEntry(facts, routeKey(route), route.provider + ':' + route.model)
  if (unhealthy(health)) reasons.push(reason('health-unavailable'))
  const costLimit = Math.min(request.maxCostUsd ?? Infinity, request.resourceLimits?.maxCostUsd ?? Infinity)
  if (Number.isFinite(costLimit)) {
    const cost = costUsd(route, info, request)
    if (cost === null || cost > costLimit) reasons.push(reason('budget', { maxCostUsd: costLimit, costUsd: cost }))
  }
  const latencyLimit = Math.min(request.maxLatencyMs ?? Infinity, request.resourceLimits?.maxLatencyMs ?? Infinity)
  if (Number.isFinite(latencyLimit)) {
    const observed = facts.endpoints?.[routeKey(route)]
    const latency = Number.isFinite(observed?.latencyMs) ? observed.latencyMs : null
    if (latency === null) reasons.push(reason('latency-unknown'))
    else if (latency > latencyLimit) reasons.push(reason('latency-limit', { maxLatencyMs: latencyLimit, latencyMs: latency }))
  }
  return reasons
}

function eligibleModels(routes, request, facts, policy) {
  const authorizedInput = facts.authorizedModels !== undefined ? facts.authorizedModels : policy.authorizedModels
  const authorized = authorizedInput === undefined ? routes.map(pair) : Array.isArray(authorizedInput) ? authorizedInput : []
  const eligible = []
  const rejected = []
  for (const route of routes) {
    const info = modelInfo(facts, route)
    const preflight = preflightRoute(route, request, authorized)
    if (preflight) {
      rejected.push(rejection(pair(route), reason(preflight)))
      continue
    }
    const checked = checkResolvedRoute(route, request, info, request.reasoningEffort)
    if (checked.reason) {
      rejected.push(rejection(pair(route), reason(checked.reason)))
      continue
    }
    const reasons = modelConstraintReasons(route, info, request, facts)
    if (reasons.length) rejected.push(rejection(pair(route), reasons))
    else eligible.push(route)
  }
  return { eligible, rejected, authorized: authorizedInput }
}

function projectAgent(agent) {
  const projected = {}
  for (const field of AGENT_FIELDS) if (agent[field] !== undefined) projected[field] = agent[field]
  if (isObject(agent.capabilities)) {
    projected.capabilities = {}
    for (const field of CAPABILITY_FIELDS) {
      if (agent.capabilities[field] !== undefined) projected.capabilities[field] = agent.capabilities[field]
    }
  }
  return projected
}

function agentConstraintReasons(agent, request) {
  const reasons = commonConstraintReasons(agent, request, 'agent')
  if (agent.runtime !== 'native') reasons.push(...requiredCapabilityReasons(agent, request))
  if (request.structuredOutput && agent.runtime !== 'native' &&
      (agent.structuredOutput ?? agent.capabilities?.structuredOutput) !== true) {
    reasons.push(reason('structured-output-required'))
  }
  return reasons
}

function agentConfiguration(agents, request, policy) {
  const genericRejected = []
  const configured = []
  const allowedIds = new Set()
  let hasNative = false
  for (const agent of agents) {
    const reasons = agentConstraintReasons(agent, request)
    if (agent.runtime === 'native') hasNative = true
    if (reasons.length) {
      genericRejected.push(rejection({ agentId: agent.id, runtime: agent.runtime }, reasons))
      if (agent.runtime === 'native') {
        configured.push({ ...projectAgent(agent), id: 'dsh', enabled: false })
        allowedIds.add(normalizeAliasKey(agent.id))
      }
      continue
    }
    configured.push(projectAgent(agent))
    allowedIds.add(normalizeAliasKey(agent.id))
  }
  if (!hasNative) {
    const native = { id: 'dsh', runtime: 'native' }
    const reasons = commonConstraintReasons(native, request, 'agent')
    configured.push({ ...native, enabled: reasons.length === 0 })
    if (reasons.length) genericRejected.push(rejection({ agentId: 'dsh', runtime: 'native' }, reasons))
    else allowedIds.add('dsh')
  }

  const rawAliases = policy.agentAliases ?? {}
  const aliasTarget = alias => {
    const target = rawAliases[alias]
    return typeof target === 'string' ? normalizeAliasKey(target) : null
  }
  const agentAliases = Object.fromEntries(Object.entries(rawAliases).filter(([, target]) =>
    typeof target === 'string' && allowedIds.has(normalizeAliasKey(target))))
  const isConfigured = name => {
    const key = normalizeAliasKey(name)
    return allowedIds.has(key) || Object.keys(agentAliases).some(alias => normalizeAliasKey(alias) === key)
  }
  const taskAgent = {}
  let closedTaskWithoutCandidates = false
  for (const [task, binding] of Object.entries(policy.taskAgent ?? {})) {
    const candidates = binding.candidates.filter(isConfigured)
    if (candidates.length) taskAgent[task] = { ...binding, candidates }
    else if (task === request.task && binding.fallback === 'none') closedTaskWithoutCandidates = true
  }
  return {
    config: { routes: [], agents: configured, agentAliases, taskAgent },
    genericRejected,
    closedTaskWithoutCandidates,
    rawAliases,
  }
}

function discoverySnapshot(agents, facts) {
  const discovery = { ...(facts.discovery ?? {}) }
  for (const agent of agents.filter(candidate => candidate.runtime !== 'native')) {
    if (discovery[agent.id] !== undefined) continue
    const health = healthEntry(facts, agent.id, agent.providerId)
    if (health === undefined) continue
    if (unhealthy(health)) discovery[agent.id] = { available: false }
    else if (isObject(health) && (health.available === true || health.healthy === true)) {
      discovery[agent.id] = { ...health, available: true }
    }
  }
  return discovery
}

function modelIdentity(request, routes, aliases, field) {
  if (request[field] === undefined) return null
  return resolveModelIdentity(request[field], routes, aliases)
}

function scorerCandidates(eligible, agents, routes, facts) {
  return eligible.map(candidate => {
    if (candidate.runtime === 'native') {
      const route = routes.find(item => sameEndpoint(item, candidate.route))
      const info = modelInfo(facts, route)
      return { ...route, ...pair(candidate.route), runtimeProfile: providerProfile(info) }
    }
    const agent = agents.find(item => item.id === candidate.agentId)
    return {
      agentId: candidate.agentId,
      runtime: candidate.runtime,
      model: candidate.agentRoute.model,
      revision: candidate.agentRoute.revision ?? agent?.revision ?? 'default',
      providerId: candidate.agentRoute.providerId,
      provider: candidate.agentRoute.provider,
      scores: agent?.scores,
      contextReuse: candidate.capabilities.operations.resume === true,
    }
  })
}

function scoreIdentity(row) {
  return row.agentId !== undefined
    ? JSON.stringify(['agent', row.agentId, row.runtime, row.model ?? null])
    : JSON.stringify(['model', row.provider, row.model])
}

function candidateIdentity(candidate) {
  return candidate.runtime === 'native'
    ? JSON.stringify(['model', candidate.route.provider, candidate.route.model])
    : JSON.stringify(['agent', candidate.agentId, candidate.runtime, candidate.agentRoute.model ?? null])
}

function publicScore(row, index) {
  const qualityKnown = row.coverage === 100 || row.learned
  const reliabilityKnown = Number.isFinite(row.calls) && row.calls > 0
  const samplesKnown = row.samples > 0
  const costKnown = row.costUsd !== null
  const latencyKnown = row.latencyMs !== null
  const components = {
    quality: qualityKnown ? row.components.quality : null,
    capability: row.coverage > 0 ? row.coverage : null,
    reliability: reliabilityKnown ? row.components.reliability : null,
    cost: costKnown ? row.components.cost : null,
    latency: latencyKnown ? row.components.latency : null,
  }
  return {
    ...(row.agentId !== undefined
      ? { agentId: row.agentId, runtime: row.runtime, model: row.model ?? null }
      : { provider: row.provider, model: row.model }),
    revision: row.revision,
    score: null,
    components,
    reasons: [...row.reasons],
    coverage: row.coverage,
    sources: { ...row.sources },
    qualityStatus: qualityKnown ? 'known' : row.coverage > 0 ? 'partial' : 'insufficient',
    reliabilityStatus: reliabilityKnown ? 'observed' : 'insufficient',
    costStatus: costKnown ? 'known' : 'unknown',
    costUsd: row.costUsd,
    latencyMs: row.latencyMs,
    samples: samplesKnown ? row.samples : null,
    effectiveSamples: samplesKnown ? row.effectiveSamples : null,
    sampleStatus: samplesKnown ? 'observed' : 'insufficient',
    learned: row.learned,
    calls: reliabilityKnown ? row.calls : null,
    index,
  }
}

function customWeights(policy) {
  const candidate = policy.ranking?.weights ?? policy.rankingPolicy?.weights ?? policy.weights
  if (!isObject(candidate)) return null
  const names = Object.keys(PROVISIONAL_WEIGHTS)
  if (!names.every(name => Number.isFinite(candidate[name]) && candidate[name] >= 0) ||
      names.reduce((sum, name) => sum + candidate[name], 0) <= 0) throw Error('Invalid capability ranking weights')
  return Object.fromEntries(names.map(name => [name, candidate[name]]))
}

function rankEligible(eligible, agents, routes, request, profile, facts, policy, now) {
  const configuredWeights = customWeights(policy)
  const custom = !!configuredWeights || (!policy.v2 && !policy.scoring)
  if (!eligible.length) return {
    ranked: null, rows: [], weights: custom ? configuredWeights ?? PROVISIONAL_WEIGHTS : null, custom,
  }
  const candidates = scorerCandidates(eligible, agents, routes, facts)
  const settings = { ...(policy.v2 ?? policy.scoring ?? {}) }
  const weights = configuredWeights ?? PROVISIONAL_WEIGHTS
  const aliases = buildAliasIndex(policy.modelAliases ?? {}, routes)
  const strict = modelIdentity(request, routes, aliases, 'strictModel')
  const preferred = modelIdentity(request, routes, aliases, 'preferredModel')
  const preferredAgentModel = typeof request.preferredModel === 'string'
    ? candidates.find(candidate => candidate.agentId !== undefined && sameText(candidate.model, request.preferredModel.trim()))?.model
    : undefined
  const scoreRequest = {
    ...request,
    strictModel: strict?.target,
    preferredModel: preferred?.target ?? (preferredAgentModel ? undefined : parseTaskTarget(request.preferredModel) ?? undefined),
    preferredAgentModel,
    taskModel: policy.taskModel,
    binding: policy.binding,
  }
  const ranked = selectV2(candidates, scoreRequest, profile, facts, settings, now)
  const rows = ranked.ranking.map((row, index) => {
    const output = publicScore(row, index)
    if (!custom) {
      output.score = output.components.quality === null ? null : row.score
      return output
    }
    const names = Object.keys(PROVISIONAL_WEIGHTS)
    let weighted = 0
    let available = 0
    for (const name of names) {
      const value = output.components[name]
      if (value === null) continue
      weighted += value * weights[name]
      available += weights[name]
    }
    if (output.components.quality !== null && output.components.capability !== null && available > 0) {
      output.score = weighted / available
      output.evidenceCoverage = available / names.reduce((sum, name) => sum + weights[name], 0)
    } else output.evidenceCoverage = null
    return output
  })
  if (custom) rows.sort((a, b) => Number(!!a.reasons.length) - Number(!!b.reasons.length) ||
    Number(b.score !== null) - Number(a.score !== null) || (b.score ?? 0) - (a.score ?? 0) || a.index - b.index)
  return { ranked, rows, weights, custom }
}

function candidateForScore(eligible, row) {
  const identity = scoreIdentity(row)
  return eligible.find(candidate => candidateIdentity(candidate) === identity) ?? null
}

function candidateForRankedRoute(eligible, ranked) {
  if (ranked?.route) return eligible.find(candidate => candidate.runtime === 'native' && sameEndpoint(candidate.route, ranked.route)) ?? null
  if (ranked?.agentRoute) {
    const route = ranked.agentRoute
    return eligible.find(candidate => candidate.runtime !== 'native' && candidate.agentId === route.agentId &&
      candidate.runtime === route.runtime && candidate.agentRoute.model === route.model) ?? null
  }
  return null
}

function injectedMetadata(policy, selected) {
  if (!selected) return { recommendationId: null }
  const injected = policy.recommendation ?? policy.result ?? policy
  return {
    recommendationId: typeof injected.recommendationId === 'string' ? injected.recommendationId : null,
    ...(typeof injected.descriptionPrefix === 'string' ? { descriptionPrefix: injected.descriptionPrefix } : {}),
  }
}

function coverage(eligible, rejected, scores) {
  const known = (field, status, value) => scores.filter(row => row[field] === status).length
  return {
    total: eligible.length + rejected.length,
    eligible: eligible.length,
    rejected: rejected.length,
    scored: scores.length,
    quality: { known: known('qualityStatus', 'known'), insufficient: scores.filter(row => row.qualityStatus !== 'known').length },
    reliability: { observed: known('reliabilityStatus', 'observed'), insufficient: known('reliabilityStatus', 'insufficient') },
    cost: { known: known('costStatus', 'known'), unknown: known('costStatus', 'unknown') },
    samples: { observed: known('sampleStatus', 'observed'), insufficient: known('sampleStatus', 'insufficient') },
  }
}

function requestedAgentRejection(request, field, rejected, aliases) {
  const value = request[field]
  if (typeof value !== 'string') return null
  const key = normalizeAliasKey(value)
  const aliasTarget = Object.entries(aliases).find(([alias]) => normalizeAliasKey(alias) === key)?.[1]
  return rejected.find(row => normalizeAliasKey(row.agentId) === key ||
    (aliasTarget && normalizeAliasKey(row.agentId) === normalizeAliasKey(aliasTarget))) ?? null
}

function requestedModelRejection(request, rejected, routes, aliases) {
  if (request.strictModel === undefined) return null
  const resolved = resolveModelIdentity(request.strictModel, routes, aliases)
  if (!resolved.target) return null
  return rejected.find(row => row.provider && sameEndpoint(row, resolved.target)) ?? null
}

export function recommendCandidate({ requirements, agentPool = [], modelPool = [], facts = {}, policy = {}, signal } = {}) {
  signal?.throwIfAborted()
  if (!Array.isArray(agentPool) || !Array.isArray(modelPool) || !isObject(facts) || !isObject(policy)) {
    throw Error('Invalid capability routing pools or policy')
  }
  const request = normalizeRequirements(requirements, agentPool, policy)
  const now = facts.now ?? policy.now ?? 0
  if (!Number.isFinite(now)) throw Error('Invalid routing clock')
  const aliases = buildAliasIndex(policy.modelAliases ?? {}, modelPool)
  const modelStage = eligibleModels(modelPool, request, facts, policy)
  const agentStage = agentConfiguration(agentPool, request, policy)
  const registry = createAgentRegistry({ ...agentStage.config, routes: modelStage.eligible })
  const snapshot = {
    discovery: discoverySnapshot(agentPool, facts),
    ...(facts.authorizedAgents !== undefined || policy.authorizedAgents !== undefined
      ? { authorizedAgents: facts.authorizedAgents ?? policy.authorizedAgents } : {}),
    ...(modelStage.authorized !== undefined ? { authorizedModels: modelStage.authorized } : {}),
    modelInfo: facts.modelInfo ?? {},
    signal,
  }
  const agentDecision = selectAgent(registry, request, snapshot)
  signal?.throwIfAborted()

  const genericAgentKeys = new Set(agentStage.genericRejected.map(row => JSON.stringify([row.agentId, row.runtime])))
  const rejected = [
    ...modelStage.rejected,
    ...agentStage.genericRejected,
    ...agentDecision.rejected.filter(row => !genericAgentKeys.has(JSON.stringify([row.agentId, row.runtime]))).map(row =>
      rejection(row, reason(row.reason))),
  ]
  const eligible = agentDecision.eligible
  const preferredApplied = agentDecision.selected && agentDecision.preferredAgentStatus === 'applied'
  const agentPinned = request.strictAgent !== undefined || preferredApplied || agentDecision.reason === 'task-agent'
  const rankingEligible = agentPinned && agentDecision.selected?.runtime === 'native'
    ? eligible.filter(candidate => candidate.runtime === 'native')
    : eligible
  const profile = classify(request, facts.previous)
  const scoreFacts = {
    endpoints: facts.endpoints ?? {}, feedback: facts.feedback ?? {}, previous: facts.previous ?? null,
    agentEndpoints: facts.agentEndpoints ?? {}, agentFeedback: facts.agentFeedback ?? {},
    previousAgent: facts.previousAgent ?? null,
  }
  const ranking = rankEligible(rankingEligible, agentPool, modelPool, request, profile, scoreFacts, policy, now)
  signal?.throwIfAborted()

  const strictAgentRejection = requestedAgentRejection(request, 'strictAgent', agentStage.genericRejected, agentStage.rawAliases)
  const preferredAgentRejection = requestedAgentRejection(request, 'preferredAgent', agentStage.genericRejected, agentStage.rawAliases)
  const requestedAgent = registry.agents.find(agent => agent.id === agentDecision.requestedAgent)
  const nativeModelRequest = request.strictAgent === undefined || agentDecision.selected?.runtime === 'native' ||
    requestedAgent?.runtime === 'native'
  const strictModelRejection = nativeModelRequest
    ? requestedModelRejection(request, modelStage.rejected, modelPool, aliases)
    : null
  const strictModel = modelIdentity(request, modelPool, aliases, 'strictModel')
  const strictEligible = strictModel?.target ? rankingEligible.find(candidate => candidate.runtime === 'native' &&
    sameEndpoint(candidate.route, strictModel.target)) : null
  let selected = null
  let selectionSource = 'ranking'
  const hasModelBinding = request.strictModel !== undefined || request.preferredModel !== undefined ||
    policy.binding !== undefined || policy.taskModel?.[request.task] !== undefined
  if (agentDecision.selected && !strictAgentRejection && !strictModelRejection) {
    if (agentDecision.selected.runtime !== 'native' && agentPinned) {
      selected = agentDecision.selected
      selectionSource = 'agent-policy'
    } else if (agentStage.closedTaskWithoutCandidates && !preferredApplied && request.strictAgent === undefined) {
      selected = null
      selectionSource = 'agent-policy'
    } else if (hasModelBinding || !ranking.custom) {
      selected = strictEligible ?? candidateForRankedRoute(rankingEligible, ranking.ranked)
    } else {
      const row = ranking.rows.find(candidate => !candidate.reasons.length && candidate.score !== null)
      selected = row ? candidateForScore(rankingEligible, row) : null
    }
  }

  let resultReason
  if (selected) {
    resultReason = selectionSource === 'agent-policy' ? agentDecision.reason
      : request.strictAgent !== undefined || agentDecision.reason === 'task-agent' ? agentDecision.reason
      : ranking.custom && !policy.v2 && !policy.scoring && !customWeights(policy) ? 'provisional-ranked' : 'v2-ranked'
  } else {
    const terminalAgentReason = ['unknown-agent', 'unauthorized', 'operation-denied'].includes(agentDecision.reason)
      ? agentDecision.reason
      : null
    resultReason = strictAgentRejection?.reason ?? terminalAgentReason ?? strictModelRejection?.reason ?? agentDecision.reason
    if (agentDecision.selected && !selected) resultReason = 'no-eligible-route'
    if (preferredAgentRejection && selected) resultReason = agentDecision.reason
  }
  const preferredAgentStatus = preferredAgentRejection && selected ? 'fallback' : agentDecision.preferredAgentStatus
  const fallbackUsed = preferredAgentRejection && selected ? true : agentDecision.fallbackUsed
  const scores = ranking.rows.map(({ index, ...row }) => row)
  const output = {
    schema: CAPABILITY_ROUTING_SCHEMA,
    modelRoute: selected?.runtime === 'native' ? pair(selected.route) : null,
    agentRoute: selected?.runtime !== 'native' && selected ? selected.agentRoute : null,
    selected,
    eligible,
    rejected,
    explanation: {
      reason: selected ? resultReason : resultReason ?? 'no-eligible-route',
      selectionSource,
      selection: ranking.ranked?.selection ?? null,
      preferredAgentStatus,
      preferredAgentError: agentDecision.preferredAgentError,
      fallbackUsed,
      stages: [
        { stage: 'eligibility', eligible: eligible.length, rejected: rejected.length },
        { stage: 'ranking', scored: scores.length },
      ],
    },
    scores,
    rankingPolicy: {
      source: ranking.custom && !customWeights(policy) && !policy.v2 && !policy.scoring ? 'provisional' : 'policy',
      provisional: ranking.custom && !customWeights(policy) && !policy.v2 && !policy.scoring,
      weights: ranking.ranked && !ranking.custom ? ranking.ranked.weights
        : ranking.weights ? { ...ranking.weights } : null,
      ...(ranking.ranked && !ranking.custom ? { threshold: ranking.ranked.threshold, revision: ranking.ranked.revision } : {}),
    },
    coverage: coverage(eligible, rejected, scores),
    ...injectedMetadata(policy, selected),
  }

  const shadow = policy.shadow ?? request.shadow
  if (shadow) {
    if (shadow === true) {
      output.shadow = {
        mode: 'shadow',
        baseline: { modelRoute: output.modelRoute, agentRoute: output.agentRoute },
        proposal: {
          modelRoute: ranking.ranked?.route ?? null,
          agentRoute: ranking.ranked?.agentRoute ?? null,
        },
      }
    } else if (isObject(shadow)) {
      const nestedPolicy = { ...policy, ...(shadow.policy ?? {}) }
      delete nestedPolicy.shadow
      const nestedRequirements = { ...request, ...(shadow.requirements ?? {}) }
      delete nestedRequirements.shadow
      const recommendation = recommendCandidate({
        requirements: nestedRequirements,
        agentPool: shadow.agentPool ?? agentPool,
        modelPool: shadow.modelPool ?? modelPool,
        facts: shadow.facts ?? facts,
        policy: nestedPolicy,
        signal,
      })
      output.shadow = { mode: 'shadow', recommendation }
    } else throw Error('Invalid shadow input')
  }
  signal?.throwIfAborted()
  return output
}
