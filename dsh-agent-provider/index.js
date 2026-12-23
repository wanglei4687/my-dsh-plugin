import { createCodexComposition } from './adapters/codex.js'
import { createHostComposition } from './adapters/host.js'
import { loadKimiAcpComposition } from './adapters/kimi-acp.js'
import {
  decideRunControl,
  utf8ByteLength,
  validateAgentCapabilities,
  validateAgentProvider,
} from './contracts/index.js'

export const name = 'agent-provider'
export const inject = ['subagents']

const ADAPTERS = new Set(['codex', 'kimi-acp'])
const COMMON_KEYS = ['enabled', 'adapter', 'adapterOptions', 'execution']
const CODEX_KEYS = [...COMMON_KEYS, 'mountNative', 'nativeConfig']
const CODEX_OPTION_KEYS = [
  'runtime', 'version', 'protocolVersion', 'inferenceLocation', 'capabilitiesOverride', 'staticModel',
]
const KIMI_OPTION_KEYS = [
  'nativeProviderName', 'command', 'env', 'homeAuthorization', 'disposeEofGraceMs',
  'disposeGraceMs', 'staticModel', 'inferenceLocation',
]
const CODEX_TRUSTED_KEYS = [
  'resolveSnapshots', 'resolveWorkspace', 'resolveParent', 'parent', 'nativeAttestation',
  'now', 'createRunId',
]
const KIMI_TRUSTED_KEYS = [
  'resolveExecution', 'resolveWorkspace', 'resolveParent', 'clock', 'createRunId',
]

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
    assertKeys(source, source?.adapter === 'codex' ? CODEX_KEYS : COMMON_KEYS, `config.agents.${id}`)
    if (!source || !ADAPTERS.has(source.adapter) || typeof source.enabled !== 'boolean') {
      throw configurationError(`config.agents.${id} requires a known adapter and boolean enabled`)
    }
    assertKeys(source, source.adapter === 'codex' ? CODEX_KEYS : COMMON_KEYS, `config.agents.${id}`)
    const optionKeys = source.adapter === 'codex' ? CODEX_OPTION_KEYS : KIMI_OPTION_KEYS
    assertKeys(source.adapterOptions, optionKeys, `config.agents.${id}.adapterOptions`)
    const execution = source.execution === undefined ? 'neutral' : source.execution
    if (!['host', 'neutral'].includes(execution)) {
      throw configurationError(`config.agents.${id}.execution must be host or neutral`)
    }
    if (execution === 'host' && source.adapter === 'codex' && source.mountNative === false) {
      throw configurationError(`config.agents.${id}.mountNative must be true in Host mode`)
    }
    if (source.adapter === 'codex') {
      if (source.mountNative !== undefined && typeof source.mountNative !== 'boolean') {
        throw configurationError(`config.agents.${id}.mountNative must be boolean`)
      }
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
      execution,
      adapterOptions: { ...source.adapterOptions },
      ...(source.nativeConfig ? { nativeConfig: { ...source.nativeConfig } } : {}),
    })
  }
  return normalized
}

function trustedOptions(trusted, id, adapter) {
  if (!Object.hasOwn(trusted, id)) return {}
  const options = trusted[id]
  if (options === undefined) return {}
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw configurationError(`trusted composition options for ${id} must be an object`)
  }
  const allowed = adapter === 'codex' ? CODEX_TRUSTED_KEYS : KIMI_TRUSTED_KEYS
  const selected = {}
  for (const key of allowed) {
    if (Object.hasOwn(options, key)) selected[key] = options[key]
  }
  return selected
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
      : '@deepseek-ai/dsh-subagent-acp')
  } catch {
    throw new Error(`agent-provider: official ${adapter} native module is unavailable`)
  }
}

async function loadAgent(ctx, id, spec, nativeModules, trusted) {
  if (spec.execution === 'host') {
    const composition = await createHostComposition({
      ctx,
      id,
      spec,
      nativeModule: await nativeModule(nativeModules, spec.adapter),
    })
    return { composition, staticModel: composition.staticModel }
  }
  const options = { ...spec.adapterOptions, ...trustedOptions(trusted, id, spec.adapter) }
  if (spec.adapter === 'codex') {
    const mountNative = spec.mountNative ?? true
    const nativeConfig = {
      ...spec.nativeConfig,
      providerName: spec.nativeConfig?.providerName ?? `${id}-native`,
      permissionMode: 'never',
    }
    const composition = await createCodexComposition({
      ctx,
      nativeModule: mountNative ? await nativeModule(nativeModules, 'codex') : undefined,
      nativeConfig,
      adapterOptions: { ...options, id },
      mountNative,
    })
    return {
      composition,
      staticModel: mountNative ? nativeConfig.model ?? null : options.nativeAttestation?.model ?? null,
    }
  }
  const composition = await loadKimiAcpComposition({
    ...options,
    ctx,
    nativeAcp: await nativeModule(nativeModules, 'kimi-acp'),
    nativeProviderName: options.nativeProviderName ?? `${id}-native`,
    providerId: id,
    permission: 'reject',
  })
  return { composition, staticModel: options.staticModel ?? null }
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

export async function createAgentProviderComposition({
  ctx,
  config = {},
  nativeModules = {},
  trusted = {},
} = {}) {
  if (!ctx || typeof ctx.effect !== 'function' || typeof ctx.provide !== 'function') {
    throw new TypeError('agent-provider: ctx.effect and ctx.provide are required')
  }
  if (nativeModules === null || typeof nativeModules !== 'object' || Array.isArray(nativeModules) ||
    trusted === null || typeof trusted !== 'object' || Array.isArray(trusted)) {
    throw new TypeError('agent-provider: nativeModules and trusted must be Host-local option objects')
  }
  const agents = normalizeConfig(config)
  const loaded = new Map()
  const runs = new WeakMap()
  let disposed = false
  let disposePromise
  let removeServices = null

  const dispose = () => {
    if (disposePromise) return disposePromise
    disposed = true
    disposePromise = (async () => {
      const tasks = [...loaded.values()].reverse().map(entry =>
        Promise.resolve().then(() => entry.composition.dispose()))
      tasks.push(Promise.resolve().then(() => removeServices?.()))
      const results = await Promise.allSettled(tasks)
      removeServices = null
      if (results.some(result => result.status === 'rejected')) {
        throw serviceError('cleanup', 'dispose', 'cleanup', 'incomplete')
      }
    })()
    return disposePromise
  }

  try {
    for (const [id, spec] of agents) {
      if (!spec.enabled) continue
      const loadedAgent = await loadAgent(ctx, id, spec, nativeModules, trusted)
      const { composition } = loadedAgent
      const providerCheck = validateAgentProvider(composition.provider)
      loaded.set(id, {
        id,
        spec,
        provider: composition.provider,
        composition,
        runtime: composition.provider?.runtime,
        staticModel: loadedAgent.staticModel,
      })
      if (!providerCheck.ok || composition.provider.id !== id || typeof composition.dispose !== 'function') {
        throw new Error('agent-provider: adapter returned a mismatched provider')
      }
    }

    const requireActive = operation => {
      if (disposed) throw serviceError('unavailable', operation, 'lifecycle', 'disposed')
    }
    const descriptor = (id, spec) => Object.freeze({
      id,
      adapter: spec.adapter,
      runtime: loaded.get(id)?.runtime ?? (spec.adapter === 'codex' ? 'codex' : 'kimi-code-cli'),
      provider: spec.adapter === 'codex'
        ? spec.nativeConfig?.providerName ?? `${id}-native`
        : spec.adapterOptions.nativeProviderName ?? `${id}-native`,
      staticModel: loaded.get(id)?.staticModel ?? null,
      enabled: spec.enabled,
      executionMode: spec.execution,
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
        const capabilities = await entry.provider.discover(signal)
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

    const agentExecution = Object.freeze({
      async start(id, request, signal) {
        const entry = select(id, 'start')
        if (entry.spec.execution === 'host') {
          throw serviceError('unsupported', 'start', 'execution', 'unsupported')
        }
        if (request?.agentId !== id) {
          throw serviceError('agent-unauthorized', 'start', 'agentId', 'mismatch')
        }
        const run = await entry.provider.start(request, signal)
        requireActive('start')
        runs.set(run, { agentId: id, provider: entry.provider, runId: run.runId })
        return run
      },
      async control(id, { action, run, runId } = {}) {
        const operation = action === 'cancel' ? 'cancel' : 'dispose'
        const entry = select(id, operation)
        if (entry.spec.execution === 'host') {
          return {
            ok: false,
            error: serviceError('unsupported', operation, 'execution', 'unsupported').agentError,
            fallback: 'none',
          }
        }
        const registered = run !== null && (typeof run === 'object' || typeof run === 'function')
          ? runs.get(run)
          : undefined
        if (!registered || registered.provider !== entry.provider || registered.agentId !== id) {
          return {
            ok: false,
            error: serviceError(registered ? 'agent-unauthorized' : 'denied', operation, 'run', 'mismatch').agentError,
            fallback: 'none',
          }
        }
        if (registered.runId !== runId) {
          return {
            ok: false,
            error: serviceError('denied', operation, 'runId', 'mismatch').agentError,
            fallback: 'none',
          }
        }
        const capabilities = await entry.provider.discover()
        const decision = decideRunControl({ action, run, runId, capabilities })
        if (!decision.ok) return decision
        requireActive(action)
        if (action === 'cancel') await run.cancel()
        else await run.dispose()
        return { ok: true, action, runId, fallback: 'none' }
      },
    })

    ctx.effect(() => {
      let removeProviders
      let removeExecution
      let removalPromise
      removeServices = () => {
        removalPromise ??= (async () => {
          const results = await Promise.allSettled([
            Promise.resolve().then(() => removeExecution?.()),
            Promise.resolve().then(() => removeProviders?.()),
          ])
          if (results.some(result => result.status === 'rejected')) {
            throw serviceError('cleanup', 'dispose', 'cleanup', 'incomplete')
          }
        })()
        return removalPromise
      }
      removeProviders = ctx.provide('agentProviders', agentProviders)
      removeExecution = ctx.provide('agentExecution', agentExecution)
      return dispose
    }, 'agent-provider: join adapter and async service disposal')

    return Object.freeze({
      agentProviders,
      agentExecution,
      dispose,
      get disposed() { return disposed },
    })
  } catch (error) {
    await dispose()
    throw error
  }
}

export async function apply(ctx, config = {}, compositionOptions = {}) {
  return createAgentProviderComposition({
    ctx,
    config,
    nativeModules: compositionOptions.nativeModules,
    trusted: compositionOptions.trusted,
  })
}
