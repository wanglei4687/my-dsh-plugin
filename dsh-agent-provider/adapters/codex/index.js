import {
  assertPositiveFinite,
  assertUsableCwd,
} from '@deepseek-ai/dsh-subagent'

import {
  codexStartupFailure,
  DEFAULT_DISPOSE_GRACE_MS,
  startCodexRun,
} from './run.js'
import {
  recordAgentTraceEvent,
  recordAgentTraceOverflow,
  resolveAgentTraceService,
} from '../trace.js'

export const name = 'agent-provider-codex'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'codex'
const MAX_TIMER_DELAY_MS = 2_147_483_647

function configurationError(message) {
  return new TypeError(`codex: ${message}`)
}

function resolveConfig(config) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw configurationError('config must be an object')
  }
  for (const key of Object.keys(config)) {
    if (!['providerName', 'model', 'env', 'permissionMode', 'disposeGraceMs'].includes(key)) {
      throw configurationError(`config.${key} is not supported`)
    }
  }
  const providerName = config.providerName ?? DEFAULT_PROVIDER_NAME
  if (typeof providerName !== 'string' || providerName.length === 0) {
    throw configurationError('providerName must be a non-empty string')
  }
  if (config.model !== undefined && config.model !== null &&
    (typeof config.model !== 'string' || config.model.length === 0)) {
    throw configurationError('model must be null or a non-empty string when configured')
  }
  const env = config.env ?? {}
  if (env === null || typeof env !== 'object' || Array.isArray(env) ||
    Object.values(env).some(value => typeof value !== 'string')) {
    throw configurationError('env must be an object of string values')
  }
  if (config.permissionMode !== undefined && config.permissionMode !== 'never') {
    throw configurationError('permissionMode must be never')
  }
  const disposeGraceMs = config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS
  assertPositiveFinite('codex', 'disposeGraceMs', disposeGraceMs)
  if (disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw configurationError(`disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  return {
    providerName,
    model: config.model ?? undefined,
    env: { ...env },
    disposeGraceMs,
  }
}

const CODEX_START_CAPABILITIES = Object.freeze({
  agentOptions: true,
  agentPreset: false,
  depthLimit: false,
})

class CodexProvider {
  capabilities = CODEX_START_CAPABILITIES
  inheritsParentContext = false

  constructor(name, ctx, config) {
    this.name = name
    this.ctx = ctx
    this.config = config
  }

  start(request) {
    let cwd
    try {
      cwd = assertUsableCwd('codex', 'child cwd', request.cwd)
    } catch (error) {
      if (request.signal.aborted) {
        throw new Error('codex: request was aborted before app-server startup')
      }
      throw codexStartupFailure(error)
    }
    const model = request.agentOptions?.model ?? this.config.model
    const effort = request.agentOptions?.reasoningEffort
    const hasTrace = resolveAgentTraceService(this.ctx) !== undefined
    return startCodexRun(request, {
      cwd,
      ...model === undefined ? {} : { model },
      effort,
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      ...(hasTrace ? {
        observe: event => recordAgentTraceEvent(this.ctx, event),
        onTraceOverflow: (nativeRunId, count) => recordAgentTraceOverflow(this.ctx, nativeRunId, count),
      } : {}),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `codex "${this.name}": child run failed (${stopReason}): ${error.message}`,
        )
      },
    })
  }
}

export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)
  ctx.subagents.registerProvider(new CodexProvider(resolved.providerName, ctx, resolved))
}
