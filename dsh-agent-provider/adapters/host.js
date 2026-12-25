import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

import {
  CONTRACT_VERSION,
  utf8ByteLength,
  validateAgentCapabilities,
} from '../contracts/index.js'

export const CODEX_ADAPTER_LIMITATIONS = Object.freeze([
  'text-only',
  'no-resume',
  'no-structured-events',
  'no-usage-or-cost',
  'fresh-ephemeral-thread-per-run',
])

const HOST_LIMITATIONS = Object.freeze([
  'host-owned-execution',
])
const KIMI_LIMITATIONS = Object.freeze([
  'Generic ACP accepts text prompts and returns final text only.',
  'Explicit model, resume, structured events, usage and cost are unsupported.',
  'The selected model is null for a native default unless staticModel is configured.',
])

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

function validateStaticModel(staticModel) {
  if (staticModel !== null && (typeof staticModel !== 'string' || staticModel.length === 0 ||
    utf8ByteLength(staticModel) > 256)) {
    throw configurationError('staticModel must be null or a non-empty bounded string')
  }
}

function validateKimiHomes(env, authorization) {
  const homes = env?.KIMI_CODE_HOME
  const userHome = env?.HOME
  if (typeof homes !== 'string' || typeof userHome !== 'string' ||
    !isAbsolute(homes) || !isAbsolute(userHome) || homes === '/' || userHome === '/' || homes === userHome ||
    authorization?.decision !== 'allow' || typeof authorization?.owner !== 'string' ||
    authorization.owner.length === 0 || authorization.KIMI_CODE_HOME !== homes ||
    authorization.HOME !== userHome) {
    throw configurationError('Kimi Host execution requires owner-bound distinct absolute homes')
  }
  return { homes, userHome }
}

async function validateKimiStaticModel(home, staticModel) {
  if (staticModel === null) return
  let source
  try {
    source = await readFile(join(home, 'config.toml'), 'utf8')
  } catch {
    throw configurationError('Kimi staticModel requires an isolated-home default_model')
  }
  const match = source.match(/^default_model\s*=\s*("(?:[^"\\]|\\.)*")\s*$/m)
  let configured
  try {
    configured = match ? JSON.parse(match[1]) : null
  } catch {
    configured = null
  }
  if (configured !== staticModel) {
    throw configurationError('Kimi staticModel conflicts with the isolated-home default_model')
  }
}

function checkedCapabilities(capabilities) {
  if (!validateAgentCapabilities(capabilities).ok) {
    throw configurationError('invalid Host capabilities configuration')
  }
  return deepFreeze(capabilities)
}

function createCodexCapabilities({
  providerId = 'codex',
  runtime = 'codex',
  protocolVersion = '0.180.0',
  inferenceLocation = 'remote',
  capabilitiesOverride,
} = {}) {
  const fixedOperations = {
    structuredEvents: 'unsupported',
    resume: 'unsupported',
    usage: 'unsupported',
    cost: 'unsupported',
  }
  for (const [operation, fixedState] of Object.entries(fixedOperations)) {
    const requested = capabilitiesOverride?.operations?.[operation]
    if (requested !== undefined && requested !== fixedState) {
      throw new TypeError(`codex-agent-provider: cannot override unsupported operation ${operation}`)
    }
  }
  for (const type of ['image', 'resource']) {
    if (capabilitiesOverride?.content?.[type] !== undefined && capabilitiesOverride.content[type] !== false) {
      throw new TypeError(`codex-agent-provider: cannot enable unsupported content ${type}`)
    }
  }
  const capabilities = {
    contractVersion: CONTRACT_VERSION,
    providerId,
    runtime,
    protocol: 'codex-app-server',
    protocolVersion,
    operations: {
      submit: 'supported',
      finalResult: 'supported',
      explicitModel: 'supported',
      ...fixedOperations,
      cancel: 'supported',
      dispose: 'supported',
      ...capabilitiesOverride?.operations,
      ...fixedOperations,
    },
    content: { text: true, image: false, resource: false, ...capabilitiesOverride?.content },
    executionLocation: 'local',
    inferenceLocation,
    eventKinds: [],
    limitations: [...CODEX_ADAPTER_LIMITATIONS],
  }
  const checked = validateAgentCapabilities(capabilities)
  if (!checked.ok) throw new TypeError('codex-agent-provider: invalid capabilities configuration')
  return deepFreeze(capabilities)
}

function codexCapabilities(id, options) {
  const capabilities = createCodexCapabilities({
    providerId: id,
    runtime: options.runtime ?? 'codex',
    protocolVersion: options.protocolVersion ?? '0.180.0',
    inferenceLocation: options.inferenceLocation ?? 'remote',
    capabilitiesOverride: options.capabilitiesOverride,
  })
  return checkedCapabilities({
    ...capabilities,
    limitations: [...capabilities.limitations, ...HOST_LIMITATIONS],
  })
}

function kimiCapabilities(id, inferenceLocation = 'unknown') {
  return checkedCapabilities({
    contractVersion: CONTRACT_VERSION,
    providerId: id,
    runtime: 'kimi-code-cli',
    protocol: 'acp',
    protocolVersion: '1',
    operations: {
      submit: 'supported',
      finalResult: 'supported',
      structuredEvents: 'unsupported',
      explicitModel: 'unsupported',
      resume: 'unsupported',
      usage: 'unsupported',
      cost: 'unsupported',
      cancel: 'supported',
      dispose: 'supported',
    },
    content: { text: true, image: false, resource: false },
    executionLocation: 'local',
    inferenceLocation,
    eventKinds: [],
    limitations: [...KIMI_LIMITATIONS, ...HOST_LIMITATIONS],
  })
}

export async function createHostComposition({ ctx, id, spec, nativeModule } = {}) {
  const options = spec.adapterOptions
  let nativeProviderName
  let nativeConfig
  let capabilities
  let runtime
  let version
  let staticModel

  if (spec.adapter === 'codex') {
    staticModel = spec.nativeConfig?.model ?? null
    validateStaticModel(staticModel)
    if (options.staticModel !== undefined && options.staticModel !== staticModel) {
      throw configurationError('Codex staticModel conflicts with nativeConfig.model')
    }
    nativeProviderName = spec.nativeConfig?.providerName ?? `${id}-native`
    nativeConfig = {
      ...spec.nativeConfig,
      providerName: nativeProviderName,
      permissionMode: 'never',
    }
    runtime = options.runtime ?? 'codex'
    version = options.version ?? '0.1.0'
    capabilities = codexCapabilities(id, {
      ...options,
      protocolVersion: options.protocolVersion ?? '0.180.0',
    })
  } else {
    staticModel = options.staticModel ?? null
    validateStaticModel(staticModel)
    const { homes, userHome } = validateKimiHomes(options.env, options.homeAuthorization)
    await validateKimiStaticModel(homes, staticModel)
    nativeProviderName = options.nativeProviderName ?? `${id}-native`
    nativeConfig = {
      providerName: nativeProviderName,
      command: options.command ?? 'kimi',
      args: ['acp'],
      permission: 'reject',
      env: { ...options.env, KIMI_CODE_HOME: homes, HOME: userHome },
      disposeEofGraceMs: options.disposeEofGraceMs ?? 6_000,
      disposeGraceMs: options.disposeGraceMs ?? 3_000,
    }
    runtime = 'kimi-code-cli'
    version = '0.1.0'
    capabilities = kimiCapabilities(id, options.inferenceLocation)
  }

  if (!ctx || typeof ctx.plugin !== 'function' || !nativeModule) {
    throw configurationError('Host execution requires ctx.plugin and an official native module')
  }
  const nativeFiber = await ctx.plugin(nativeModule, nativeConfig)
  let continuationProvider
  if (options.continuation === true) {
    try {
      continuationProvider = ctx.subagents.getProvider(nativeProviderName)
    } catch {
      await nativeFiber.dispose().catch(() => {})
      throw configurationError('Kimi continuation requires the mounted native provider')
    }
    if (typeof continuationProvider?.start !== 'function') {
      await nativeFiber.dispose().catch(() => {})
      throw configurationError('Kimi continuation requires the mounted native provider')
    }
  }
  const provider = Object.freeze({
    contractVersion: CONTRACT_VERSION,
    id,
    runtime,
    version,
    discover(signal) {
      signal?.throwIfAborted()
      return structuredClone(capabilities)
    },
  })
  let disposePromise
  const dispose = () => {
    disposePromise ??= Promise.resolve().then(() => nativeFiber.dispose())
    return disposePromise
  }
  return { provider, staticModel, continuationProvider, dispose }
}
