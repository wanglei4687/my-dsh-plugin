import { createAgentGraphRunner } from './adapters/agent-graph.js'
import { createHostComposition } from './adapters/host.js'
import { createKimiContinuationAdapter } from './adapters/kimi-continuation.js'
import { utf8ByteLength, validateAgentCapabilities } from './contracts/index.js'

export const name = 'agent-provider'
export const inject = ['subagents', 'systemPrompt']

const ADAPTERS = new Set(['codex', 'kimi-code'])
const COMMON_KEYS = ['enabled', 'adapter', 'adapterOptions']
const CODEX_KEYS = [...COMMON_KEYS, 'nativeConfig']
const CODEX_OPTION_KEYS = [
  'runtime', 'version', 'protocolVersion', 'inferenceLocation', 'capabilitiesOverride', 'staticModel',
  'continuation',
]
const KIMI_OPTION_KEYS = [
  'nativeProviderName', 'command', 'env', 'homeAuthorization', 'disposeEofGraceMs',
  'disposeGraceMs', 'staticModel', 'inferenceLocation', 'continuation',
]
const CONTINUATION_TRUSTED_KEYS = [
  'resolveExecution', 'resolveWorkspace', 'resolveParent', 'clock', 'createRunId', 'authorizeGraph',
]

export const PROMPT_HANDOFF_SECTION_NAME = 'agent-provider:prompt-handoff'
export const PROMPT_HANDOFF_GUIDANCE = [
  'When delegating to subagent_codex or subagent_kimi, write any structured handoff directly into the tool prompt argument; adapters forward prompt verbatim.',
  'When structure helps, use these fields in order: work_id, role, objective, allowed_files, relevant_references, current_state, verified_evidence, constraints, acceptance, next_action, output_contract.',
  'Include only task-needed values and accessible evidence references; keep ordinary prompts unchanged when no handoff is needed.',
  'Keep Routing\'s exact descriptionPrefix in the tool description, never in the handoff or other routing parameters.',
  'Use the existing caller cwd and task-relevant path citations instead of project trees or full parent history. Do not assume shared history or continuation; external calls remain one-shot under the same parent.',
].join('\n')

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
    const optionKeys = source.adapter === 'codex' ? CODEX_OPTION_KEYS : KIMI_OPTION_KEYS
    assertKeys(source.adapterOptions, optionKeys, `config.agents.${id}.adapterOptions`)
    if (source.adapterOptions?.continuation !== undefined &&
      typeof source.adapterOptions.continuation !== 'boolean') {
      throw configurationError(`config.agents.${id}.adapterOptions.continuation must be boolean`)
    }
    if (source.adapter === 'codex' && source.adapterOptions?.continuation === true) {
      throw configurationError(`config.agents.${id} Codex continuation is unsupported`)
    }
    if (source.adapter === 'codex') {
      if (source.nativeConfig !== undefined &&
        (source.nativeConfig === null || typeof source.nativeConfig !== 'object' || Array.isArray(source.nativeConfig))) {
        throw configurationError(`config.agents.${id}.nativeConfig must be an object`)
      }
      if (source.nativeConfig?.permissionMode !== undefined && source.nativeConfig.permissionMode !== 'never') {
        throw configurationError(`config.agents.${id} Codex permissionMode must be never`)
      }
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
      ? './adapters/codex/index.js'
      : './adapters/kimi-code/index.js')
  } catch {
    throw new Error(`agent-provider: local ${adapter} native module is unavailable`)
  }
}

function continuationTrustedOptions(trusted, id) {
  if (!Object.hasOwn(trusted, id)) return {}
  const options = trusted[id]
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw configurationError(`trusted continuation options for ${id} must be an object`)
  }
  const selected = {}
  for (const key of CONTINUATION_TRUSTED_KEYS) {
    if (Object.hasOwn(options, key)) selected[key] = options[key]
  }
  return selected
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
  let disposed = false
  let disposePromise
  let removeService = null
  let removeContinuationService = null
  let removeGraphService = null
  let removePromptSection = null

  const dispose = () => {
    if (disposePromise) return disposePromise
    disposed = true
    disposePromise = (async () => {
      const tasks = [...loaded.values()].reverse().map(async entry => {
        let failed = false
        try {
          await entry.continuation?.dispose()
        } catch {
          failed = true
        }
        try {
          await entry.composition.dispose()
        } catch {
          failed = true
        }
        if (failed) throw serviceError('cleanup', 'dispose', 'cleanup', 'incomplete')
      })
      tasks.push(Promise.resolve().then(() => removeService?.()))
      tasks.push(Promise.resolve().then(() => removeContinuationService?.()))
      tasks.push(Promise.resolve().then(() => removeGraphService?.()))
      tasks.push(Promise.resolve().then(() => removePromptSection?.()))
      const results = await Promise.allSettled(tasks)
      removeService = null
      removeContinuationService = null
      removeGraphService = null
      removePromptSection = null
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
      let continuation
      let graphAuthorize
      try {
        if (spec.adapterOptions.continuation === true) {
          const continuationOptions = continuationTrustedOptions(trusted, id)
          graphAuthorize = continuationOptions.authorizeGraph
          continuation = createKimiContinuationAdapter({
            nativeProvider: composition.continuationProvider,
            providerId: id,
            staticModel: composition.staticModel,
            inferenceLocation: spec.adapterOptions.inferenceLocation,
            runtimeOwner: spec.adapterOptions.homeAuthorization.owner,
            ...continuationOptions,
          })
        }
      } catch (error) {
        await composition.dispose().catch(() => {})
        throw error
      }
      loaded.set(id, { id, spec, composition, continuation, graphAuthorize, runtime: composition.provider.runtime })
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

    const hasContinuation = [...loaded.values()].some(entry => entry.continuation !== undefined)
    const agentContinuation = hasContinuation ? Object.freeze({
      async discover(id, signal) {
        const entry = select(id, 'discover')
        if (!entry.continuation) {
          throw serviceError('unsupported', 'discover', 'continuation', 'unsupported')
        }
        const capabilities = await entry.continuation.provider.discover(signal)
        requireActive('discover')
        const checked = validateAgentCapabilities(capabilities)
        if (!checked.ok || capabilities.providerId !== id || capabilities.operations.resume !== 'supported') {
          throw serviceError('invalid-result', 'discover', 'capabilities', 'mismatch')
        }
        return deepFreeze(structuredClone(capabilities))
      },
      async start(id, request, signal) {
        const entry = select(id, 'start')
        if (!entry.continuation) {
          throw serviceError('unsupported', 'start', 'continuation', 'unsupported')
        }
        if (request?.agentId !== id) {
          throw serviceError('agent-unauthorized', 'start', 'agentId', 'mismatch')
        }
        const run = await entry.continuation.provider.start(request, signal)
        requireActive('start')
        return run
      },
      async resume(id, input, signal) {
        const entry = select(id, 'resume')
        if (!entry.continuation) {
          throw serviceError('unsupported', 'resume', 'continuation', 'unsupported')
        }
        if (input?.request?.agentId !== id) {
          throw serviceError('agent-unauthorized', 'resume', 'agentId', 'mismatch')
        }
        const run = await entry.continuation.provider.resume(input, signal)
        requireActive('resume')
        return run
      },
    }) : null

    const graphAuthorizers = new Map([...loaded.values()]
      .filter(entry => entry.continuation && typeof entry.graphAuthorize === 'function')
      .map(entry => [entry.id, entry.graphAuthorize]))
    const agentGraph = agentContinuation !== null && graphAuthorizers.size > 0
      ? createAgentGraphRunner({
        continuation: agentContinuation,
        authorize(event) {
          return graphAuthorizers.get(event.request.agentId)?.(event) === true
        },
      })
      : null

    ctx.effect(() => {
      const removeProviders = ctx.provide('agentProviders', agentProviders)
      let removalPromise
      removeService = () => {
        removalPromise ??= Promise.resolve().then(() => removeProviders?.())
        return removalPromise
      }
      const removeContinuation = agentContinuation === null
        ? null
        : ctx.provide('agentContinuation', agentContinuation)
      let continuationRemovalPromise
      removeContinuationService = () => {
        continuationRemovalPromise ??= Promise.resolve().then(() => removeContinuation?.())
        return continuationRemovalPromise
      }
      const removeGraph = agentGraph === null ? null : ctx.provide('agentGraph', agentGraph)
      let graphRemovalPromise
      removeGraphService = () => {
        graphRemovalPromise ??= Promise.resolve().then(() => removeGraph?.())
        return graphRemovalPromise
      }
      return dispose
    }, 'agent-provider: join native adapter and service disposal')

    if ([...agents.values()].some(spec => spec.enabled) && typeof ctx.systemPrompt?.section === 'function') {
      ctx.effect(() => {
        const off = ctx.systemPrompt.section({
          name: PROMPT_HANDOFF_SECTION_NAME,
          order: 910,
          interpolate: false,
          text: PROMPT_HANDOFF_GUIDANCE,
        })
        let removalPromise
        const remove = () => {
          removalPromise ??= Promise.resolve().then(() => off?.())
          return removalPromise
        }
        removePromptSection = remove
        return remove
      }, 'agent-provider: external Agent prompt handoff guidance')
    }

    return Object.freeze({
      agentProviders,
      agentContinuation,
      agentGraph,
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
