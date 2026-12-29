import { graphError } from './validation.js'

export const CAPABILITY_CATALOG_SCHEMA = 'dsh-capability-catalog/v1'

const TEXT_LIMIT = 256
const RESULT_LIMIT = 256

function text(value, fallback = null) {
  return typeof value === 'string' && value.trim() && value.length <= TEXT_LIMIT ? value : fallback
}

function bounded(value, depth = 0) {
  if (value === null || ['string', 'boolean'].includes(typeof value)) return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (depth > 5) return null
  if (Array.isArray(value)) return value.slice(0, 64).map(item => bounded(item, depth + 1))
  if (value && typeof value === 'object') {
    const result = {}
    for (const [key, item] of Object.entries(value).slice(0, 64)) {
      if (/^(?:api.?key|secrets?|credentials?|authorization|password|private.?key|access.?token|refresh.?token)$/i.test(key)) continue
      result[key] = bounded(item, depth + 1)
    }
    return result
  }
  return null
}

function normalize(raw, kind, source) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = text(raw.id ?? raw.name ?? raw.toolName ?? raw.providerId)
  if (!id) return null
  const availability = raw.enabled === false || raw.available === false ? 'disabled' :
    ['available', 'unavailable', 'disabled', 'unknown'].includes(raw.availability) ? raw.availability : 'unknown'
  const health = ['healthy', 'degraded', 'unhealthy', 'unknown'].includes(raw.health) ? raw.health : 'unknown'
  const locality = ['local', 'remote', 'unknown'].includes(raw.locality) ? raw.locality : 'unknown'
  return {
    id,
    kind: text(raw.kind, kind),
    source,
    discovered: true,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : null,
    authorized: typeof raw.authorized === 'boolean' ? raw.authorized : null,
    capabilities: bounded(raw.capabilities ?? raw.capability ?? null),
    availability,
    health,
    locality,
    execution: bounded(raw.execution ?? null),
    supportedModalities: Array.isArray(raw.supportedModalities) ? raw.supportedModalities.filter(item => typeof item === 'string').slice(0, 16) : null,
    contextCapacity: Number.isSafeInteger(raw.contextCapacity) && raw.contextCapacity >= 0 ? raw.contextCapacity : null,
    timeoutMs: Number.isSafeInteger(raw.timeoutMs) && raw.timeoutMs > 0 ? raw.timeoutMs : null,
    credentialRef: text(raw.credentialRef ?? raw.credentialName),
    provider: text(raw.provider),
    runtime: text(raw.runtime),
    limitations: Array.isArray(raw.limitations) ? raw.limitations.filter(item => typeof item === 'string').slice(0, 16) : [],
  }
}

async function resolve(source, context) {
  try {
    const value = typeof source.value === 'function' ? await source.value(context) : source.value
    const values = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : null
    if (!values) return { entries: [], status: 'unavailable', reason: 'invalid-catalog' }
    return {
      entries: values.slice(0, RESULT_LIMIT).map(item => normalize(item, source.kind, source.id)).filter(Boolean),
      status: 'ok',
      reason: null,
    }
  } catch (error) {
    if (context.signal?.aborted || error?.name === 'AbortError') return { entries: [], status: 'cancelled', reason: 'cancelled' }
    return { entries: [], status: 'unavailable', reason: text(error?.code, 'catalog-unavailable') }
  }
}

function catalogLimit(value, fallback, label) {
  const limit = value ?? fallback
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_LIMIT) throw graphError('invalid-catalog-limit', label)
  return limit
}

function diagnostic(error, fallback) {
  const code = text(error?.code)
  return code && /^[A-Za-z0-9_.:-]+$/.test(code) ? code : fallback
}

function cancelled(error, signal) {
  if (signal?.aborted || error?.name === 'AbortError') throw graphError('execution-cancelled')
}

function optionalNumber(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function modalities(value) {
  if (!Array.isArray(value)) return null
  return [...new Set(value.filter(item => typeof item === 'string' && item.length <= 64 && item.isWellFormed()))].slice(0, 16)
}

function locality(...values) {
  for (const value of values) {
    if (['local', 'remote'].includes(value)) return value
    if (value === 'unknown') return 'unknown'
  }
  return 'unknown'
}

function optionalBoolean(...values) {
  return values.find(value => typeof value === 'boolean') ?? null
}

function modelDescriptor(provider, listed, info, metadata) {
  const listedModel = typeof listed === 'string' ? { id: listed } : listed
  const model = text(info?.id) ?? text(listedModel?.id ?? listedModel?.model)
  const managedCapabilities = {}
  for (const name of ['research', 'source_evaluation', 'synthesis', 'critical_reasoning']) {
    const value = info?.capabilities?.[name] ?? listedModel?.capabilities?.[name]
    if (typeof value === 'boolean') managedCapabilities[name] = value
  }
  const inputModalities = modalities(info?.inputModalities) ?? modalities(listedModel?.inputModalities)
  const tools = optionalBoolean(info?.tools, info?.capabilities?.tools, listedModel?.tools, listedModel?.capabilities?.tools)
  const images = inputModalities === null ? null : inputModalities.includes('image')
  const contextWindow = optionalNumber(info?.context?.contextWindow) ?? optionalNumber(info?.contextWindow) ??
    optionalNumber(listedModel?.contextWindow)
  const inferenceLocation = locality(info?.capabilities?.inferenceLocation, info?.locality,
    listedModel?.capabilities?.inferenceLocation, listedModel?.locality)
  return {
    provider: provider.id,
    model,
    name: text(info?.name ?? listedModel?.name, model),
    discovered: true,
    available: true,
    enabled: optionalBoolean(info?.enabled, listedModel?.enabled),
    authorized: null,
    contextWindow,
    maxTokens: optionalNumber(info?.maxTokens) ?? optionalNumber(listedModel?.maxTokens),
    defaultMaxTokens: optionalNumber(info?.defaultMaxTokens),
    inputModalities,
    tools,
    images,
    locality: inferenceLocation,
    local: inferenceLocation === 'unknown' ? null : inferenceLocation === 'local',
    capabilities: {
      answer: true,
      ...managedCapabilities,
      tools,
      images,
      contextWindow,
      inferenceLocation,
    },
    metadataStatus: metadata.status,
    metadataReason: metadata.reason,
  }
}

export async function discoverSdkModelCatalog({
  llm, signal, providerLimit = 32, modelLimit = RESULT_LIMIT, limit = RESULT_LIMIT,
} = {}) {
  providerLimit = catalogLimit(providerLimit, 32, 'providers')
  modelLimit = catalogLimit(modelLimit, RESULT_LIMIT, 'models-per-provider')
  limit = catalogLimit(limit, RESULT_LIMIT, 'models')
  if (signal?.aborted) throw graphError('execution-cancelled')
  const sources = []
  let rawProviders
  try {
    if (typeof llm?.listProviders !== 'function') throw Object.assign(Error(), { code: 'providers-unsupported' })
    rawProviders = await llm.listProviders()
  } catch (error) {
    cancelled(error, signal)
    return {
      schema: CAPABILITY_CATALOG_SCHEMA,
      providers: [],
      models: [],
      sources: [{ source: 'llm.listProviders', status: 'unavailable', reason: diagnostic(error, 'providers-unavailable') }],
      status: 'unavailable',
      truncated: false,
      limits: { providers: providerLimit, modelsPerProvider: modelLimit, models: limit },
    }
  }
  if (!Array.isArray(rawProviders)) {
    return {
      schema: CAPABILITY_CATALOG_SCHEMA,
      providers: [],
      models: [],
      sources: [{ source: 'llm.listProviders', status: 'unavailable', reason: 'invalid-providers' }],
      status: 'unavailable',
      truncated: false,
      limits: { providers: providerLimit, modelsPerProvider: modelLimit, models: limit },
    }
  }
  sources.push({ source: 'llm.listProviders', status: 'ok', reason: null })
  const identities = new Set()
  const providers = []
  let invalid = false
  for (const raw of rawProviders.slice(0, providerLimit)) {
    const id = text(raw?.id)
    if (!id || identities.has(id)) {
      invalid = true
      continue
    }
    identities.add(id)
    providers.push({ id, name: text(raw.name, id), raw })
  }
  let truncated = rawProviders.length > providerLimit
  const selectedProviders = providers.slice(0, providerLimit)
  const listed = await Promise.all(selectedProviders.map(async provider => {
    try {
      if (typeof llm.listModels !== 'function') throw Object.assign(Error(), { code: 'models-unsupported' })
      const value = await llm.listModels(provider.id)
      if (signal?.aborted) throw graphError('execution-cancelled')
      const models = Array.isArray(value) ? value : Array.isArray(value?.models) ? value.models : null
      if (!models) throw Object.assign(Error(), { code: 'invalid-models' })
      if (models.length > modelLimit) truncated = true
      return {
        provider,
        models: models.slice(0, modelLimit),
        source: { source: `llm.listModels:${provider.id}`, status: 'ok', reason: null },
      }
    } catch (error) {
      cancelled(error, signal)
      return {
        provider,
        models: [],
        source: { source: `llm.listModels:${provider.id}`, status: 'unavailable', reason: diagnostic(error, 'models-unavailable') },
      }
    }
  }))
  sources.push(...listed.map(result => result.source))
  const candidates = []
  for (const result of listed) {
    const identities = new Set()
    for (const model of result.models) {
      const id = text(typeof model === 'string' ? model : model?.id ?? model?.model)
      if (!id || identities.has(id)) {
        invalid = true
        continue
      }
      identities.add(id)
      if (candidates.length >= limit) {
        truncated = true
        break
      }
      candidates.push({ provider: result.provider, listed: { ...(typeof model === 'string' ? {} : model), id } })
    }
  }
  const resolved = await Promise.all(candidates.map(async candidate => {
    let info = {}
    let metadata = { status: 'ok', reason: null }
    try {
      if (typeof llm.resolveModelInfo !== 'function') throw Object.assign(Error(), { code: 'metadata-unsupported' })
      info = await llm.resolveModelInfo(candidate.provider.id, candidate.listed.id, signal)
      if (signal?.aborted) throw graphError('execution-cancelled')
      if (!info || typeof info !== 'object' || Array.isArray(info)) {
        info = {}
        metadata = { status: 'unavailable', reason: 'invalid-metadata' }
      }
    } catch (error) {
      cancelled(error, signal)
      info = {}
      metadata = { status: 'unavailable', reason: diagnostic(error, 'metadata-unavailable') }
    }
    return {
      model: modelDescriptor(candidate.provider, candidate.listed, info, metadata),
      source: {
        source: `llm.resolveModelInfo:${candidate.provider.id}/${candidate.listed.id}`,
        status: metadata.status,
        reason: metadata.reason,
      },
    }
  }))
  const models = resolved.map(result => result.model)
  sources.push(...resolved.map(result => result.source))
  const providerEntries = listed.map(result => ({
    id: result.provider.id,
    name: result.provider.name,
    discovered: true,
    available: true,
    enabled: optionalBoolean(result.provider.raw.enabled),
    authorized: null,
    locality: locality(result.provider.raw.locality),
    catalogStatus: result.source.status,
    catalogReason: result.source.reason,
  }))
  const partial = invalid || truncated || sources.some(source => source.status !== 'ok')
  return {
    schema: CAPABILITY_CATALOG_SCHEMA,
    providers: providerEntries,
    models,
    sources,
    status: partial ? 'partial' : 'ok',
    truncated,
    limits: { providers: providerLimit, modelsPerProvider: modelLimit, models: limit },
  }
}

export function createCapabilityCatalog({ tools = [], agents = [], connectors = [], authorize } = {}) {
  if (typeof authorize !== 'function') throw graphError('authorization-required')
  const sources = [
    ...tools.map((value, index) => ({ id: `tools-${index + 1}`, kind: 'tool', value })),
    ...agents.map((value, index) => ({ id: `agents-${index + 1}`, kind: 'agent', value })),
    ...connectors.map((value, index) => ({ id: `connectors-${index + 1}`, kind: 'connector', value })),
  ]
  return Object.freeze({
    async discover({ signal, scope = null, limit = 100 } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_LIMIT) throw graphError('invalid-catalog-limit')
      if (signal?.aborted) throw graphError('execution-cancelled')
      if (authorize({ phase: 'begin', operation: 'capability-discovery', scope }) !== true) {
        return { schema: CAPABILITY_CATALOG_SCHEMA, entries: [], sources: [], status: 'denied', duplicates: 0 }
      }
      const settled = await Promise.all(sources.map(source => resolve(source, { signal, scope })))
      if (signal?.aborted) throw graphError('execution-cancelled')
      if (authorize({ phase: 'disclose', operation: 'capability-discovery', scope }) !== true) {
        return { schema: CAPABILITY_CATALOG_SCHEMA, entries: [], sources: [], status: 'denied', duplicates: 0 }
      }
      const byIdentity = new Map()
      let duplicates = 0
      for (const result of settled) {
        for (const entry of result.entries) {
          const identity = `${entry.kind}:${entry.id}`
          if (byIdentity.has(identity)) duplicates++
          else byIdentity.set(identity, entry)
        }
      }
      const entries = [...byIdentity.values()].sort((left, right) =>
        left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id)).slice(0, limit)
      return {
        schema: CAPABILITY_CATALOG_SCHEMA,
        entries,
        sources: settled.map((result, index) => ({ source: sources[index].id, status: result.status, reason: result.reason })),
        status: settled.some(result => result.status === 'cancelled') ? 'cancelled' :
          settled.every(result => result.status === 'unavailable') && settled.length ? 'unavailable' : 'ok',
        duplicates,
        truncated: byIdentity.size > entries.length,
      }
    },
  })
}
