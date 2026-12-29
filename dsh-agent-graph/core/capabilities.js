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
