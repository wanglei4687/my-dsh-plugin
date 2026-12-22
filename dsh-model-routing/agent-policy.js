import {
  buildAliasIndex,
  normalizeAliasKey,
  parseTaskTarget,
  resolveModelIdentity,
  taskTiers,
} from './policy.js'

export const DEFAULT_AGENT_ID = 'dsh'

const CONTROL = /[\u0000-\u001f\u007f]/
const MAX_AGENT_ID = 128
const MAX_MODEL = 160
const MAX_EFFORTS = 32
const runtimes = new Set(['native', 'codex', 'acp'])
const locations = new Set(['local', 'remote'])
const agentFields = new Set([
  'id', 'runtime', 'enabled', 'authorized', 'providerId', 'provider', 'toolName',
  'model', 'defaultModel', 'models', 'capabilities', 'scores', 'revision',
])
const capabilityFields = new Set([
  'tools', 'images', 'contextWindow', 'inferenceLocation', 'executionLocation', 'workspaces', 'operations',
])
const operationFields = new Set(['explicitModel', 'effort', 'resume'])
const extraTasks = new Set(['debug', 'verify', 'write', 'analyze', 'research', 'vision', 'chat'])
const scoreFields = new Set(['coding', 'tools', 'debugging', 'reasoning', 'planning', 'context', 'instructions',
  'design', 'review', 'research', 'writing'])

const isObject = value => value && typeof value === 'object' && !Array.isArray(value)
const sameKey = (a, b) => a.toLowerCase() === b.toLowerCase()
const modelKey = model => model.provider.toLowerCase() + '/' + model.model.toLowerCase()

function normalizeAgentId(id) {
  if (typeof id !== 'string' || id.trim() !== id || !id || id.length > MAX_AGENT_ID || CONTROL.test(id)) return null
  return { id, key: normalizeAliasKey(id) }
}

function normalizeModelId(model) {
  if (typeof model !== 'string' || model.trim() !== model || !model || model.length > MAX_MODEL || CONTROL.test(model)) return null
  return model
}

function normalizeEfforts(value, label) {
  if (typeof value === 'boolean') return value
  if (!Array.isArray(value) || !value.length || value.length > MAX_EFFORTS) throw Error('Invalid ' + label)
  const seen = new Set()
  const efforts = value.map(effort => {
    const normalized = normalizeModelId(effort)
    if (!normalized) throw Error('Invalid ' + label)
    const key = normalized.toLowerCase()
    if (seen.has(key)) throw Error('Duplicate ' + label + ': ' + normalized)
    seen.add(key)
    return normalized
  })
  return efforts
}

function normalizeCapabilities(capabilities, label) {
  if (capabilities === undefined) return {}
  if (!isObject(capabilities) || Object.keys(capabilities).some(key => !capabilityFields.has(key))) {
    throw Error('Invalid ' + label)
  }
  const normalized = {}
  for (const field of ['tools', 'images']) {
    if (capabilities[field] !== undefined) {
      if (typeof capabilities[field] !== 'boolean') throw Error('Invalid ' + label + '.' + field)
      normalized[field] = capabilities[field]
    }
  }
  if (capabilities.contextWindow !== undefined) {
    if (!Number.isSafeInteger(capabilities.contextWindow) || capabilities.contextWindow < 1) {
      throw Error('Invalid ' + label + '.contextWindow')
    }
    normalized.contextWindow = capabilities.contextWindow
  }
  for (const field of ['inferenceLocation', 'executionLocation']) {
    if (capabilities[field] !== undefined) {
      if (!locations.has(capabilities[field])) throw Error('Invalid ' + label + '.' + field)
      normalized[field] = capabilities[field]
    }
  }
  if (capabilities.workspaces !== undefined) {
    if (!Array.isArray(capabilities.workspaces) || capabilities.workspaces.some(workspace =>
      typeof workspace !== 'string' || !workspace || CONTROL.test(workspace))) {
      throw Error('Invalid ' + label + '.workspaces')
    }
    if (new Set(capabilities.workspaces).size !== capabilities.workspaces.length) {
      throw Error('Duplicate ' + label + '.workspaces')
    }
    normalized.workspaces = [...capabilities.workspaces]
  }
  if (capabilities.operations !== undefined) {
    const operations = capabilities.operations
    if (!isObject(operations) || Object.keys(operations).some(key => !operationFields.has(key))) {
      throw Error('Invalid ' + label + '.operations')
    }
    normalized.operations = {}
    for (const field of ['explicitModel', 'resume']) {
      if (operations[field] !== undefined) {
        if (typeof operations[field] !== 'boolean') throw Error('Invalid ' + label + '.operations.' + field)
        normalized.operations[field] = operations[field]
      }
    }
    if (operations.effort !== undefined) {
      normalized.operations.effort = normalizeEfforts(operations.effort, label + '.operations.effort')
    }
  }
  return normalized
}

function normalizeAgent(raw) {
  if (!isObject(raw) || Object.keys(raw).some(key => !agentFields.has(key))) throw Error('Invalid agent')
  const identity = normalizeAgentId(raw.id)
  if (!identity || !runtimes.has(raw.runtime)) throw Error('Invalid agent identity or runtime')
  if (raw.runtime === 'native' && identity.key !== DEFAULT_AGENT_ID) throw Error('Native agent id must be dsh')
  if (raw.runtime !== 'native' && identity.key === DEFAULT_AGENT_ID) throw Error('External agent id collides with dsh')
  for (const field of ['enabled', 'authorized']) {
    if (raw[field] !== undefined && typeof raw[field] !== 'boolean') throw Error('Invalid agent ' + field)
  }
  for (const field of ['model', 'defaultModel', 'providerId', 'provider', 'toolName']) {
    if (raw[field] !== undefined && !normalizeModelId(raw[field])) throw Error('Invalid agent ' + field)
  }
  if (raw.runtime === 'native' && ['providerId', 'provider', 'toolName'].some(field => raw[field] !== undefined)) {
    throw Error('Native agent uses the original subagent tool')
  }
  if (raw.runtime !== 'native' && (!raw.provider || !raw.toolName)) {
    throw Error('External agent requires provider and toolName')
  }
  if (raw.model !== undefined && (raw.defaultModel !== undefined || raw.models !== undefined)) {
    throw Error('Fixed agent model cannot be combined with defaultModel or models')
  }
  let models
  if (raw.models !== undefined) {
    if (raw.runtime === 'native' || !Array.isArray(raw.models) || !raw.models.length) throw Error('Invalid agent models')
    const seen = new Set()
    models = raw.models.map(model => {
      const normalized = normalizeModelId(model)
      if (!normalized) throw Error('Invalid agent models')
      const key = normalized.toLowerCase()
      if (seen.has(key)) throw Error('Duplicate agent model: ' + normalized)
      seen.add(key)
      return normalized
    })
  }
  if (raw.runtime === 'native' && (raw.model !== undefined || raw.defaultModel !== undefined)) {
    throw Error('Native agent uses configured model routes')
  }
  if (raw.revision !== undefined && !normalizeModelId(raw.revision)) throw Error('Invalid agent revision')
  if (raw.scores !== undefined && (!isObject(raw.scores) || Object.entries(raw.scores).some(([name, value]) =>
    !scoreFields.has(name) || !Number.isFinite(value) || value < 0 || value > 100))) throw Error('Invalid agent scores')
  if (raw.runtime === 'native' && (raw.scores !== undefined || raw.revision !== undefined)) {
    throw Error('Native agent scores belong to model routes')
  }
  return {
    id: identity.id,
    key: identity.key,
    runtime: raw.runtime,
    enabled: raw.runtime === 'native' ? raw.enabled !== false : raw.enabled === true,
    authorized: raw.authorized !== false,
    providerId: raw.runtime === 'native' ? null : raw.providerId ?? identity.id,
    provider: raw.runtime === 'native' ? null : raw.provider,
    toolName: raw.runtime === 'native' ? 'subagent' : raw.toolName,
    model: raw.model,
    defaultModel: raw.defaultModel,
    models,
    scores: raw.scores ? { ...raw.scores } : undefined,
    revision: raw.revision ?? 'default',
    capabilities: normalizeCapabilities(raw.capabilities, 'agent capabilities'),
  }
}

function normalizeRegistry(config) {
  if (!isObject(config)) throw Error('Invalid agent config')
  if (config.agents !== undefined && !Array.isArray(config.agents)) throw Error('Invalid agents')
  const configuredAgents = (config.agents ?? []).map(normalizeAgent)
  const hasNative = configuredAgents.some(agent => agent.runtime === 'native')
  const agents = hasNative ? configuredAgents : [normalizeAgent({
    id: DEFAULT_AGENT_ID, runtime: 'native',
  }), ...configuredAgents]
  const canonical = new Map()
  for (const agent of agents) {
    if (canonical.has(agent.key)) throw Error('Duplicate agent id: ' + agent.id)
    canonical.set(agent.key, agent)
  }
  const providerIds = new Set()
  for (const agent of agents.filter(agent => agent.runtime !== 'native')) {
    const providerKey = normalizeAliasKey(agent.providerId)
    if (providerIds.has(providerKey)) throw Error('Duplicate agent providerId: ' + agent.providerId)
    providerIds.add(providerKey)
  }

  if (config.agentAliases !== undefined && !isObject(config.agentAliases)) throw Error('Invalid agentAliases')
  const aliases = new Map()
  for (const [rawAlias, rawTarget] of Object.entries(config.agentAliases ?? {})) {
    const key = normalizeAliasKey(rawAlias)
    if (!key) throw Error('Invalid agentAliases key: ' + rawAlias)
    if (aliases.has(key)) throw Error('Duplicate agentAliases key: ' + key)
    if (canonical.has(key)) throw Error('agentAliases key collides with an agent: ' + rawAlias)
    if (typeof rawTarget !== 'string') throw Error('Invalid agentAliases target for ' + rawAlias)
    const target = canonical.get(normalizeAliasKey(rawTarget))
    if (!target) throw Error('agentAliases target not configured: ' + rawAlias)
    aliases.set(key, target)
  }

  if (config.taskAgent !== undefined && !isObject(config.taskAgent)) throw Error('Invalid taskAgent')
  const taskAgent = new Map()
  for (const [task, rawBinding] of Object.entries(config.taskAgent ?? {})) {
    if (!taskTiers.has(task) && !extraTasks.has(task)) throw Error('Invalid taskAgent task: ' + task)
    if (!isObject(rawBinding) || Object.keys(rawBinding).some(key => !['candidates', 'fallback'].includes(key)) ||
        !Array.isArray(rawBinding.candidates) || !rawBinding.candidates.length ||
        !['eligible', 'none'].includes(rawBinding.fallback)) {
      throw Error('Invalid taskAgent binding for ' + task)
    }
    const seen = new Set()
    const candidates = rawBinding.candidates.map(rawCandidate => {
      if (typeof rawCandidate !== 'string') throw Error('Invalid taskAgent candidate for ' + task)
      const key = normalizeAliasKey(rawCandidate)
      const agent = canonical.get(key) ?? aliases.get(key)
      if (!agent) throw Error('Unknown taskAgent candidate for ' + task + ': ' + rawCandidate)
      if (seen.has(agent.key)) throw Error('Duplicate taskAgent candidate for ' + task + ': ' + rawCandidate)
      seen.add(agent.key)
      return agent
    })
    taskAgent.set(task, { candidates, fallback: rawBinding.fallback })
  }

  const routes = config.routes ?? []
  return {
    configured: config.agents !== undefined || config.agentAliases !== undefined || config.taskAgent !== undefined,
    agents,
    canonical,
    aliases,
    taskAgent,
    routes,
    modelAliases: buildAliasIndex(config.modelAliases, routes),
  }
}

export function validateAgentConfig(config = {}) {
  normalizeRegistry(config)
}

export function createAgentRegistry(config = {}) {
  return normalizeRegistry(config)
}

export function resolveAgentIdentity(input, registry) {
  const key = typeof input === 'string' ? normalizeAliasKey(input) : null
  if (!key) return { error: 'invalid' }
  const canonical = registry.canonical.get(key)
  if (canonical) return { target: { agentId: canonical.id, runtime: canonical.runtime }, mode: 'canonical' }
  const alias = registry.aliases.get(key)
  if (alias) return { target: { agentId: alias.id, runtime: alias.runtime }, mode: 'alias' }
  return { error: 'unknown-agent' }
}

function validateModelRequest(input, label) {
  if (input === undefined) return undefined
  if (typeof input === 'string') {
    if (!input.trim() || input.length > MAX_MODEL || CONTROL.test(input)) throw Error('Invalid ' + label)
    return input
  }
  if (!parseTaskTarget(input)) throw Error('Invalid ' + label)
  return parseTaskTarget(input)
}

function validateRequest(request) {
  if (!isObject(request) || !Number.isSafeInteger(request.tokens) || request.tokens < 1 ||
      !['tools', 'images', 'localOnly'].every(field => typeof request[field] === 'boolean') ||
      typeof request.task !== 'string' || !request.task) {
    throw Error('Invalid agent routing requirements')
  }
  if (request.strictAgent !== undefined && request.preferredAgent !== undefined) {
    throw Error('Invalid strictAgent and preferredAgent are mutually exclusive')
  }
  if (request.strictModel !== undefined && request.preferredModel !== undefined) {
    throw Error('Invalid strictModel and preferredModel are mutually exclusive')
  }
  for (const field of ['strictAgent', 'preferredAgent']) {
    if (request[field] !== undefined && (typeof request[field] !== 'string' || !normalizeAliasKey(request[field]))) {
      throw Error('Invalid ' + field)
    }
  }
  if (request.reasoningEffort !== undefined && !normalizeModelId(request.reasoningEffort)) {
    throw Error('Invalid reasoningEffort')
  }
  if (request.workspace !== undefined &&
      (typeof request.workspace !== 'string' || !request.workspace || CONTROL.test(request.workspace))) {
    throw Error('Invalid workspace')
  }
  return {
    strictModel: validateModelRequest(request.strictModel, 'strictModel'),
    preferredModel: validateModelRequest(request.preferredModel, 'preferredModel'),
  }
}

function snapshotEntry(snapshot, agent) {
  if (!isObject(snapshot)) return undefined
  const matches = Object.entries(snapshot).filter(([id]) => normalizeAliasKey(id) === agent.key)
  if (matches.length > 1) return { error: 'discovery-ambiguous' }
  return matches[0]?.[1]
}

function observedIdentityMatches(agent, observed) {
  if (!isObject(observed)) return false
  const capabilities = isObject(observed.capabilities) ? observed.capabilities : {}
  const providerId = observed.providerId ?? capabilities.providerId
  const provider = observed.provider ?? capabilities.provider
  const runtime = observed.runtime ?? capabilities.runtime
  const protocol = observed.protocol ?? capabilities.protocol
  if (providerId !== undefined && providerId !== agent.providerId) return false
  if (provider !== undefined && provider !== agent.provider) return false
  if (agent.runtime === 'codex') {
    if (runtime !== undefined && runtime !== 'codex') return false
    if (protocol !== undefined && protocol !== 'codex') return false
  } else if (agent.runtime === 'acp') {
    if (runtime !== undefined && ['native', 'codex'].includes(String(runtime).toLowerCase())) return false
    if (protocol !== undefined && (typeof protocol !== 'string' || protocol.toLowerCase() !== 'acp')) return false
  }
  return true
}

function booleanValue(value) {
  return typeof value === 'boolean' ? value : undefined
}

function mergeBoolean(configured, discovered, fallback = null) {
  const a = booleanValue(configured)
  const b = booleanValue(discovered)
  if (a === false || b === false) return false
  if (a === true || b === true) return true
  return fallback
}

function validContext(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function validLocation(value) {
  return locations.has(value) ? value : undefined
}

function mergeLocations(configured, discovered, discoveredPresent = discovered !== undefined) {
  const a = validLocation(configured)
  if (!discoveredPresent) return a ?? null
  const b = validLocation(discovered)
  if (!b) return null
  return a && a !== b ? null : b
}

function validWorkspaces(value) {
  return Array.isArray(value) && value.every(workspace => typeof workspace === 'string') ? value : undefined
}

function normalizeObservedEfforts(value) {
  if (typeof value === 'boolean') return value
  if (!Array.isArray(value) || !value.length || value.length > MAX_EFFORTS) return undefined
  const seen = new Set()
  const efforts = []
  for (const entry of value) {
    const raw = typeof entry === 'string' ? entry : isObject(entry) ? entry.id : null
    const effort = normalizeModelId(raw)
    const key = effort?.toLowerCase()
    if (!effort || seen.has(key)) return undefined
    seen.add(key)
    efforts.push(effort)
  }
  return efforts
}

function mergeEfforts(configured, discovered) {
  const a = normalizeObservedEfforts(configured)
  const b = normalizeObservedEfforts(discovered)
  if (a === false || b === false) return false
  if (Array.isArray(a) && Array.isArray(b)) {
    const supported = new Set(b.map(effort => effort.toLowerCase()))
    return a.filter(effort => supported.has(effort.toLowerCase()))
  }
  if (Array.isArray(a)) return a
  if (Array.isArray(b)) return b
  return a ?? b ?? null
}

function supportsEffort(supported, requested) {
  if (supported === true) return true
  return Array.isArray(supported) && supported.some(effort => sameKey(effort, requested))
}

function mergeWorkspaces(configured, discovered) {
  const authorized = validWorkspaces(configured)
  if (!authorized) return null
  const available = validWorkspaces(discovered)
  if (!available) return authorized
  const supported = new Set(available)
  return authorized.filter(workspace => supported.has(workspace))
}

function externalCapabilities(agent, observed) {
  const configured = agent.capabilities
  const discovered = isObject(observed?.capabilities) ? observed.capabilities : {}
  const configuredOperations = configured.operations ?? {}
  const discoveredOperations = isObject(discovered.operations) ? discovered.operations : {}
  const workspaces = mergeWorkspaces(configured.workspaces, discovered.workspaces)
  const contextWindows = [validContext(configured.contextWindow), validContext(discovered.contextWindow)].filter(Boolean)
  return {
    capabilities: {
      tools: mergeBoolean(configured.tools, discovered.tools),
      images: mergeBoolean(configured.images, discovered.images),
      contextWindow: contextWindows.length ? Math.min(...contextWindows) : null,
      inferenceLocation: mergeLocations(configured.inferenceLocation, discovered.inferenceLocation,
        Object.hasOwn(discovered, 'inferenceLocation')),
      executionLocation: mergeLocations(configured.executionLocation, discovered.executionLocation,
        Object.hasOwn(discovered, 'executionLocation')),
      workspace: workspaces === null ? null : workspaces.length > 0,
      operations: {
        explicitModel: mergeBoolean(configuredOperations.explicitModel, discoveredOperations.explicitModel,
          Object.hasOwn(discoveredOperations, 'explicitModel') ? null : false),
        effort: mergeEfforts(configuredOperations.effort, discoveredOperations.effort),
        resume: mergeBoolean(configuredOperations.resume, discoveredOperations.resume,
          Object.hasOwn(discoveredOperations, 'resume') ? null : false),
      },
    },
    workspaces,
  }
}

function nativeCapabilities(agent, route, info, observed) {
  const base = externalCapabilities(agent, observed)
  const configuredEffort = agent.capabilities.operations?.effort
  const observedEffort = observed?.capabilities?.operations?.effort
  const routeEffort = route.reasoning?.efforts
  const infoEffort = info?.reasoning?.efforts
  const contextWindows = [base.capabilities.contextWindow, route.contextWindow, info?.context?.contextWindow]
    .map(validContext).filter(Boolean)
  const discoveredImages = Array.isArray(info?.inputModalities) ? info.inputModalities.includes('image') : undefined
  const observedCapabilities = isObject(observed?.capabilities) ? observed.capabilities : {}
  const routeInference = route.local === true ? 'local' : route.local === false ? 'remote' : undefined
  const baseInferencePresent = agent.capabilities.inferenceLocation !== undefined ||
    Object.hasOwn(observedCapabilities, 'inferenceLocation')
  const baseExecutionPresent = agent.capabilities.executionLocation !== undefined ||
    Object.hasOwn(observedCapabilities, 'executionLocation')
  return {
    ...base,
    capabilities: {
      ...base.capabilities,
      tools: mergeBoolean(base.capabilities.tools, mergeBoolean(route.tools, info?.tools)),
      images: route.images === false ? false
        : mergeBoolean(base.capabilities.images, mergeBoolean(route.images, discoveredImages)),
      contextWindow: contextWindows.length ? Math.min(...contextWindows) : null,
      inferenceLocation: baseInferencePresent
        ? mergeLocations(routeInference, base.capabilities.inferenceLocation, true) : routeInference ?? null,
      executionLocation: baseExecutionPresent
        ? mergeLocations('local', base.capabilities.executionLocation, true) : 'local',
      operations: {
        explicitModel: true,
        effort: mergeEfforts(mergeEfforts(configuredEffort, observedEffort), mergeEfforts(routeEffort, infoEffort)),
        resume: base.capabilities.operations.resume,
      },
    },
  }
}

function agentAuthorization(agent, snapshot) {
  if (!agent.authorized) return false
  if (snapshot.authorizedAgents === undefined) return true
  if (!Array.isArray(snapshot.authorizedAgents)) return false
  const registry = snapshot.registry
  return snapshot.authorizedAgents.some(identity => {
    if (typeof identity !== 'string') return false
    const key = normalizeAliasKey(identity)
    return key === agent.key || registry.aliases.get(key)?.key === agent.key
  })
}

function modelInfo(snapshot, route) {
  const info = snapshot.modelInfo
  if (!isObject(info)) return {}
  return Object.entries(info).find(([id]) => id.toLowerCase() === modelKey(route))?.[1] ?? {}
}

function nativeCandidates(agent, registry, request, models, snapshot, observed) {
  const strict = models.strictModel
  const preferred = models.preferredModel
  const strictIdentity = strict === undefined ? null : resolveModelIdentity(strict, registry.routes, registry.modelAliases)
  const preferredIdentity = preferred === undefined ? null : resolveModelIdentity(preferred, registry.routes, registry.modelAliases)
  if (strictIdentity?.error === 'invalid') throw Error('Invalid strictModel')
  if (preferredIdentity?.error === 'invalid') throw Error('Invalid preferredModel')
  return registry.routes.map(route => {
    const info = modelInfo(snapshot, route)
    const capability = nativeCapabilities(agent, route, info, observed)
    let modelReason = null
    const strictMatch = strictIdentity?.target && sameKey(strictIdentity.target.provider, route.provider) &&
      sameKey(strictIdentity.target.model, route.model)
    if (strictIdentity && !strictIdentity.target) modelReason = strictIdentity.error
    else if (strictIdentity && !strictMatch) modelReason = 'strict-model'
    else if (route.enabled === false) modelReason = 'model-disabled'
    else if (snapshot.authorizedModels !== undefined && (!Array.isArray(snapshot.authorizedModels) ||
        !snapshot.authorizedModels.some(authorized => isObject(authorized) &&
          typeof authorized.provider === 'string' && typeof authorized.model === 'string' &&
          sameKey(authorized.provider, route.provider) && sameKey(authorized.model, route.model)))) {
      modelReason = 'unauthorized'
    }
    return {
      agentId: agent.id,
      runtime: agent.runtime,
      route: { provider: route.provider, model: route.model },
      agentRoute: null,
      capabilities: capability.capabilities,
      effort: request.reasoningEffort ?? null,
      advisory: false,
      modelReason,
      deferModelChecks: snapshot.deferNativeModelChecks === true,
      workspaceIds: capability.workspaces,
      preferredModel: !!preferredIdentity?.target && sameKey(preferredIdentity.target.provider, route.provider) &&
        sameKey(preferredIdentity.target.model, route.model),
    }
  })
}

function staticModelProof(observed) {
  const present = Object.hasOwn(observed, 'staticModel')
  const raw = observed.staticModel
  return { present, value: raw === null ? null : normalizeModelId(raw) }
}

function staticModelRejection(agent, proof) {
  const declared = agent.model ?? agent.defaultModel
  if (proof.present && proof.value && declared && !sameKey(proof.value, declared)) return 'static-model-mismatch'
  if (proof.present && !proof.value && declared) return 'static-model-unverified'
  return null
}

function externalModel(agent, requested, capabilities) {
  if (requested === undefined) return {
    model: agent.model ?? agent.defaultModel ?? null,
    source: agent.model ? 'fixed' : agent.defaultModel ? 'default' : 'runtime-default',
  }
  if (typeof requested !== 'string') return {
    model: agent.model ?? agent.defaultModel ?? null,
    source: agent.model ? 'fixed' : agent.defaultModel ? 'default' : 'runtime-default',
    reason: 'model-endpoint-unsupported',
  }
  const normalized = requested.trim()
  if (agent.model && sameKey(agent.model, normalized)) {
    return { model: agent.model, source: 'fixed' }
  }
  if (agent.model && capabilities.operations.explicitModel !== true) return {
    model: agent.model,
    source: 'fixed',
    reason: 'strict-model',
  }
  if (agent.defaultModel && sameKey(agent.defaultModel, normalized)) {
    return { model: agent.defaultModel, source: 'default' }
  }
  if (capabilities.operations.explicitModel !== true) return {
    model: agent.defaultModel ?? null,
    source: agent.defaultModel ? 'default' : 'runtime-default',
    reason: capabilities.operations.explicitModel === null ? 'explicit-model-unknown' : 'explicit-model-unsupported',
  }
  const dynamic = agent.models?.find(model => sameKey(model, normalized))
  return dynamic ? { model: dynamic, source: 'dynamic' } : {
    model: agent.model ?? agent.defaultModel ?? null,
    source: agent.model ? 'fixed' : agent.defaultModel ? 'default' : 'runtime-default',
    reason: 'model-unauthorized',
  }
}

function externalCandidates(agent, request, models, snapshot, observed) {
  const capability = externalCapabilities(agent, observed)
  const proof = staticModelProof(observed)
  const declared = agent.model ?? agent.defaultModel
  const effectiveAgent = proof.value && !declared ? { ...agent, model: proof.value } : agent
  const staticReason = staticModelRejection(agent, proof)
  const make = (selection, preferredModel = false) => {
    if (proof.value && selection.source !== 'dynamic') selection = { ...selection, model: proof.value }
    return {
      agentId: agent.id,
      runtime: agent.runtime,
      route: null,
      agentRoute: {
        agentId: agent.id,
        providerId: agent.providerId,
        provider: agent.provider,
        toolName: agent.toolName,
        runtime: agent.runtime,
        model: selection.model,
        modelSource: selection.source,
        staticModel: proof.value,
        revision: agent.revision,
      },
      capabilities: capability.capabilities,
      effort: request.reasoningEffort ?? null,
      advisory: true,
      modelReason: staticReason ?? selection.reason ?? null,
      workspaceIds: capability.workspaces,
      preferredModel,
    }
  }
  const ordinary = externalModel(effectiveAgent, undefined, capability.capabilities)
  if (models.strictModel !== undefined) return [make(externalModel(effectiveAgent, models.strictModel, capability.capabilities))]
  if (typeof models.preferredModel === 'string') {
    const preferred = externalModel(effectiveAgent, models.preferredModel, capability.capabilities)
    if (!preferred.reason && (preferred.source === 'dynamic' || preferred.model !== ordinary.model)) {
      return [make(preferred, true), make(ordinary)]
    }
    if (!preferred.reason && preferred.model === ordinary.model) return [make(ordinary, true)]
  }
  return [make(ordinary)]
}

function rejection(candidate, reason) {
  return {
    agentId: candidate.agentId,
    runtime: candidate.runtime,
    reason,
    ...(candidate.route ? { route: candidate.route } : {}),
    ...(candidate.agentRoute ? { agentRoute: candidate.agentRoute } : {}),
  }
}

function candidateRejection(candidate, request) {
  if (candidate.modelReason) return candidate.modelReason
  if (request.workspace !== undefined) {
    if (candidate.workspaceIds === null || candidate.workspaceIds.length === 0) return 'workspace-unsupported'
    if (!candidate.workspaceIds.includes(request.workspace)) return 'workspace-not-authorized'
  }
  if (request.localOnly && candidate.capabilities.inferenceLocation !== 'local') return 'not-local'
  if (!candidate.deferModelChecks) {
    if (request.tools && candidate.capabilities.tools !== true) return 'tools-required'
    if (request.images && candidate.capabilities.images !== true) return 'images-required'
    if (candidate.capabilities.contextWindow === null) return 'context-unknown'
    if (candidate.capabilities.contextWindow < request.tokens) return 'context-too-small'
    if (request.reasoningEffort !== undefined) {
      const supported = candidate.capabilities.operations.effort
      if (supported === null) return 'effort-unknown'
      if (!supportsEffort(supported, request.reasoningEffort)) return 'effort-unsupported'
    }
  }
  return null
}

function publicCandidate(candidate) {
  const { modelReason, deferModelChecks, workspaceIds, preferredModel, ...visible } = candidate
  return visible
}

function unresolvedResult(models, reason) {
  return {
    active: true,
    requestedAgent: null,
    requestedModel: models.strictModel ?? models.preferredModel ?? null,
    eligible: [],
    selected: null,
    reason,
    rejected: [],
    preferredAgentStatus: null,
    fallbackUsed: false,
    route: null,
    agentRoute: null,
    capability: null,
    effort: null,
  }
}

export function selectAgent(registry, request, snapshot = {}) {
  snapshot.signal?.throwIfAborted()
  if (!registry.configured && request.strictAgent === undefined && request.preferredAgent === undefined &&
      request.reasoningEffort === undefined && request.workspace === undefined) return { active: false }
  const models = validateRequest(request)
  const strict = request.strictAgent === undefined ? null : resolveAgentIdentity(request.strictAgent, registry)
  const preferred = request.preferredAgent === undefined ? null : resolveAgentIdentity(request.preferredAgent, registry)
  if (strict?.error === 'invalid') throw Error('Invalid strictAgent')
  if (preferred?.error === 'invalid') throw Error('Invalid preferredAgent')
  if (strict?.error) {
    const result = unresolvedResult(models, strict.error)
    snapshot.signal?.throwIfAborted()
    return result
  }

  const eligible = []
  const rejected = []
  const deniedAgents = new Set()
  const operationDeniedAgents = new Set()
  const agents = strict ? registry.agents.filter(agent => agent.key === normalizeAliasKey(strict.target.agentId)) : registry.agents
  for (const agent of agents) {
    const observed = snapshotEntry(snapshot.discovery, agent)
    let reason = null
    if (!agent.enabled) reason = 'agent-disabled'
    else if (!agentAuthorization(agent, { ...snapshot, registry })) {
      reason = 'unauthorized'
      deniedAgents.add(agent.key)
    } else if (observed?.error) reason = observed.error
    else if (agent.runtime !== 'native' && !isObject(observed)) reason = 'discovery-unknown'
    else if (agent.runtime !== 'native' && !observedIdentityMatches(agent, observed)) reason = 'discovery-mismatch'
    else if (agent.runtime !== 'native' && observed.operationDenied === true) {
      reason = 'operation-denied'
      operationDeniedAgents.add(agent.key)
    } else if (agent.runtime !== 'native' && observed.available !== true) {
      reason = observed.available === false ? 'agent-unavailable' : 'discovery-unknown'
    }
    if (reason) {
      rejected.push({ agentId: agent.id, runtime: agent.runtime, reason })
      continue
    }
    const candidates = agent.runtime === 'native'
      ? nativeCandidates(agent, registry, request, models, snapshot, observed)
      : externalCandidates(agent, request, models, snapshot, observed)
    for (const candidate of candidates) {
      const candidateReason = candidateRejection(candidate, request)
      if (candidateReason) rejected.push(rejection(candidate, candidateReason))
      else eligible.push(candidate)
    }
  }

  const preferredAgent = preferred?.target?.agentId ?? null
  const binding = registry.taskAgent.get(request.task)
  let selected = null
  let reason = 'eligible-agent'
  let fallbackUsed = false
  const first = candidates => candidates.find(candidate => candidate.preferredModel) ?? candidates[0] ?? null
  const denialReason = key => deniedAgents.has(key) ? 'unauthorized'
    : operationDeniedAgents.has(key) ? 'operation-denied' : null
  const preferredDenialReason = preferredAgent ? denialReason(normalizeAliasKey(preferredAgent)) : null
  const preferredDenied = !!preferredDenialReason
  let authorizationStopped = false
  if (preferredDenied) reason = preferredDenialReason
  else if (preferredAgent) {
    selected = first(eligible.filter(candidate => sameKey(candidate.agentId, preferredAgent)))
    if (selected) reason = 'preferred-agent'
  }
  if (!selected && !preferredDenied && binding) {
    for (const agent of binding.candidates) {
      const denied = denialReason(agent.key)
      if (denied) {
        authorizationStopped = true
        reason = denied
        break
      }
      selected = first(eligible.filter(candidate => candidate.agentId === agent.id))
      if (selected) {
        reason = 'task-agent'
        break
      }
    }
    if (!selected && !authorizationStopped && binding.fallback === 'eligible') {
      const bound = new Set(binding.candidates.map(agent => agent.key))
      selected = first(eligible.filter(candidate => !bound.has(normalizeAliasKey(candidate.agentId))))
      fallbackUsed = true
      if (selected) reason = 'eligible-agent'
    }
  }
  if (!selected && !preferredDenied && !authorizationStopped && !binding) selected = first(eligible)
  if (strict) {
    selected = first(eligible)
    reason = selected ? 'strict-agent' : null
  }

  let preferredAgentStatus = null
  if (preferred) {
    if (preferred.error) preferredAgentStatus = 'unresolved'
    else if (preferredDenied) preferredAgentStatus = 'denied'
    else preferredAgentStatus = selected && sameKey(selected.agentId, preferredAgent) ? 'applied' : 'fallback'
    fallbackUsed = preferredAgentStatus === 'fallback' || preferredAgentStatus === 'unresolved'
  }
  if (!selected) {
    const strictDenialReason = strict?.target ? denialReason(normalizeAliasKey(strict.target.agentId)) : null
    if (preferredDenied || authorizationStopped || strictDenialReason) {
      reason = preferredDenialReason ?? strictDenialReason ?? reason
    } else {
      const terminal = rejected.find(candidate => candidate.reason !== 'strict-model') ?? rejected[0]
      if (strict?.target?.runtime === 'native' && models.strictModel !== undefined && !terminal && !registry.routes.length) {
        reason = resolveModelIdentity(models.strictModel, registry.routes, registry.modelAliases).error ?? 'unknown-model'
      } else reason = (strict || request.strictModel !== undefined) && terminal ? terminal.reason : 'no-eligible-agent'
    }
  }
  const visibleEligible = eligible.map(publicCandidate)
  const visibleSelected = selected ? publicCandidate(selected) : null
  const result = {
    active: true,
    requestedAgent: strict?.target?.agentId ?? preferred?.target?.agentId ?? null,
    requestedModel: models.strictModel ?? models.preferredModel ?? null,
    eligible: visibleEligible,
    selected: visibleSelected,
    reason,
    rejected,
    preferredAgentStatus,
    ...(preferred?.error ? { preferredAgentError: preferred.error } : {}),
    fallbackUsed,
    route: visibleSelected?.route ?? null,
    agentRoute: visibleSelected?.agentRoute ?? null,
    capability: visibleSelected?.capabilities ?? null,
    effort: visibleSelected?.effort ?? null,
  }
  snapshot.signal?.throwIfAborted()
  return result
}
