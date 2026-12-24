import { createHostComposition } from './adapters/host.js'
import { utf8ByteLength, validateAgentCapabilities } from './contracts/index.js'

export const name = 'agent-provider'
export const inject = ['subagents']

const ADAPTERS = new Set(['codex', 'codex-latest', 'kimi-acp'])
const COMMON_KEYS = ['enabled', 'adapter', 'adapterOptions']
const CODEX_KEYS = [...COMMON_KEYS, 'nativeConfig']
const CODEX_OPTION_KEYS = [
  'runtime', 'version', 'protocolVersion', 'inferenceLocation', 'capabilitiesOverride', 'staticModel',
]
const KIMI_OPTION_KEYS = [
  'nativeProviderName', 'command', 'env', 'homeAuthorization', 'disposeEofGraceMs',
  'disposeGraceMs', 'staticModel', 'inferenceLocation',
]

function isCodexAdapter(adapter) {
  return adapter === 'codex' || adapter === 'codex-latest'
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function configurationError(message) {
  return new TypeError(`agent-provider: ${message}`)
}

function assertStatic(value, path = 'config', ancestors = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (typeof value !== 'object') throw configurationError(`${path} must be JSON/YAML data`)
  if (ancestors.has(value)) throw configurationError(`${path} must not contain cycles`)
  const prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw configurationError(`${path} must contain only plain objects and arrays`)
  }
  ancestors.add(value)
  for (const [key, child] of Object.entries(value)) assertStatic(child, `${path}.${key}`, ancestors)
  ancestors.delete(value)
}

function assertKeys(value, allowed, path) {
  if (value === undefined) return
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw configurationError(`${path} must be an object`)
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw configurationError(`${path}.${key} is not supported`)
  }
}

function normalizeConfig(config) {
  assertStatic(config)
  config = structuredClone(config)
  assertKeys(config, ['agents'], 'config')
  if (config.agents === undefined) return new Map()
  if (config.agents === null || typeof config.agents !== 'object' || Array.isArray(config.agents)) {
    throw configurationError('config.agents must be an object keyed by exact agent ID')
  }
  const normalized = new Map()
  for (const [id, source] of Object.entries(config.agents)) {
    if (!id || utf8ByteLength(id) > 256) throw configurationError('config.agents has an invalid agent ID')
    assertKeys(source, isCodexAdapter(source?.adapter) ? CODEX_KEYS : COMMON_KEYS, `config.agents.${id}`)
    if (!source || !ADAPTERS.has(source.adapter) || typeof source.enabled !== 'boolean') {
      throw configurationError(`config.agents.${id} requires a known adapter and boolean enabled`)
    }
    const optionKeys = isCodexAdapter(source.adapter) ? CODEX_OPTION_KEYS : KIMI_OPTION_KEYS
    assertKeys(source.adapterOptions, optionKeys, `config.agents.${id}.adapterOptions`)
    if (isCodexAdapter(source.adapter)) {
      if (source.nativeConfig !== undefined &&
        (source.nativeConfig === null || typeof source.nativeConfig !== 'object' || Array.isArray(source.nativeConfig))) {
        throw configurationError(`config.agents.${id}.nativeConfig must be an object`)
      }
      if (source.nativeConfig?.permissionMode !== undefined && source.nativeConfig.permissionMode !== 'never') {
        throw configurationError(`config.agents.${id} Codex permissionMode must be never`)
      }
      if (source.adapterOptions?.permissionMode !== undefined) {
        throw configurationError(`config.agents.${id}.adapterOptions.permissionMode is not configurable`)
      }
    } else if (source.adapterOptions?.permission !== undefined && source.adapterOptions.permission !== 'reject') {
      throw configurationError(`config.agents.${id} Kimi permission must be reject`)
    }
    normalized.set(id, {
      ...source,
      adapterOptions: { ...source.adapterOptions },
      ...(source.nativeConfig ? { nativeConfig: { ...source.nativeConfig } } : {}),
    })
  }
  return normalized
}

async function nativeModule(nativeModules, adapter) {
  if (Object.hasOwn(nativeModules, adapter)) {
    if (!nativeModules[adapter] || !['object', 'function'].includes(typeof nativeModules[adapter])) {
      throw configurationError(`nativeModules.${adapter} must be a Host-local module`)
    }
    return nativeModules[adapter]
  }
  try {
    return await import(adapter === 'codex'
      ? '@deepseek-ai/dsh-subagent-codex'
      : adapter === 'codex-latest'
        ? './adapters/codex-latest/index.js'
        : '@deepseek-ai/dsh-subagent-acp')
  } catch {
    throw new Error(`agent-provider: ${adapter === 'codex-latest' ? 'local' : 'official'} ${adapter} native module is unavailable`)
  }
}

export class AgentProviderServiceError extends Error {
  constructor(category, operation, field, reason) {
    super(`agent-provider: ${category}`)
    this.name = 'AgentProviderServiceError'
    this.code = category
    this.agentError = deepFreeze({
      category, operation, retryable: false, details: [{ field, reason }],
    })
  }
}

function serviceError(category, operation, field, reason) {
  return new AgentProviderServiceError(category, operation, field, reason)
}

export async function createAgentProviderComposition({ ctx, config = {}, nativeModules = {} } = {}) {
  if (!ctx || typeof ctx.effect !== 'function' || typeof ctx.provide !== 'function') {
    throw new TypeError('agent-provider: ctx.effect and ctx.provide are required')
  }
  if (nativeModules === null || typeof nativeModules !== 'object' || Array.isArray(nativeModules)) {
    throw new TypeError('agent-provider: nativeModules must be a Host-local option object')
  }
  const agents = normalizeConfig(config)
  const loaded = new Map()
  let disposed = false
  let disposePromise
  let removeService = null

  const dispose = () => {
    if (disposePromise) return disposePromise
    disposed = true
    disposePromise = (async () => {
      const tasks = [...loaded.values()].reverse().map(entry =>
        Promise.resolve().then(() => entry.composition.dispose()))
      tasks.push(Promise.resolve().then(() => removeService?.()))
      const results = await Promise.allSettled(tasks)
      removeService = null
      if (results.some(result => result.status === 'rejected')) {
        throw serviceError('cleanup', 'dispose', 'cleanup', 'incomplete')
      }
    })()
    return disposePromise
  }

  try {
    for (const [id, spec] of agents) {
      if (!spec.enabled) continue
      const composition = await createHostComposition({
        ctx,
        id,
        spec,
        nativeModule: await nativeModule(nativeModules, spec.adapter),
      })
      loaded.set(id, { id, spec, composition, runtime: composition.provider.runtime })
    }

    const requireActive = operation => {
      if (disposed) throw serviceError('unavailable', operation, 'lifecycle', 'disposed')
    }
    const descriptor = (id, spec) => Object.freeze({
      id,
      adapter: spec.adapter,
      runtime: loaded.get(id)?.runtime ?? (spec.adapter === 'kimi-acp' ? 'kimi-code-cli' : 'codex'),
      provider: isCodexAdapter(spec.adapter)
        ? spec.nativeConfig?.providerName ?? `${id}-native`
        : spec.adapterOptions.nativeProviderName ?? `${id}-native`,
      staticModel: loaded.get(id)?.composition.staticModel ?? null,
      enabled: spec.enabled,
      executionMode: 'host',
      advisory: true,
      execution: spec.enabled ? 'requires-adapter-authorization' : 'disabled',
      fallback: 'none',
    })
    const select = (id, operation) => {
      requireActive(operation)
      const entry = loaded.get(id)
      if (!entry) {
        if (agents.get(id)?.enabled === false) {
          throw serviceError('denied', operation, 'agentId', 'denied')
        }
        throw serviceError('agent-unauthorized', operation, 'agentId', 'missing')
      }
      return entry
    }

    const agentProviders = Object.freeze({
      list() {
        requireActive('discover')
        return Object.freeze([...agents].map(([id, spec]) => descriptor(id, spec)))
      },
      async discover(id, signal) {
        const entry = select(id, 'discover')
        const capabilities = await entry.composition.provider.discover(signal)
        requireActive('discover')
        const checked = validateAgentCapabilities(capabilities)
        if (!checked.ok || capabilities.providerId !== id) {
          throw serviceError('invalid-result', 'discover', 'providerId', 'mismatch')
        }
        return deepFreeze({
          ...descriptor(id, entry.spec),
          capabilities: structuredClone(capabilities),
        })
      },
    })

    ctx.effect(() => {
      const removeProviders = ctx.provide('agentProviders', agentProviders)
      let removalPromise
      removeService = () => {
        removalPromise ??= Promise.resolve().then(() => removeProviders?.())
        return removalPromise
      }
      return dispose
    }, 'agent-provider: join native adapter and service disposal')

    return Object.freeze({
      agentProviders,
      dispose,
      get disposed() { return disposed },
    })
  } catch (error) {
    await dispose()
    throw error
  }
}

export async function apply(ctx, config = {}) {
  await createAgentProviderComposition({ ctx, config })
}
