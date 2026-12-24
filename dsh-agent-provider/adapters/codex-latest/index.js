import {
  assertPositiveFinite,
  assertUsableCwd,
  NO_START_CAPABILITIES,
} from '@deepseek-ai/dsh-subagent'

import {
  codexLatestStartupFailure,
  DEFAULT_DISPOSE_GRACE_MS,
  startCodexLatestRun,
} from './run.js'

export const name = 'agent-provider-codex-latest'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'codex-latest'
const MAX_TIMER_DELAY_MS = 2_147_483_647

function configurationError(message) {
  return new TypeError(`codex-latest: ${message}`)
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
  if (config.model !== undefined && (typeof config.model !== 'string' || config.model.length === 0)) {
    throw configurationError('model must be a non-empty string when configured')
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
  assertPositiveFinite('codex-latest', 'disposeGraceMs', disposeGraceMs)
  if (disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw configurationError(`disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  return {
    providerName,
    model: config.model,
    env: { ...env },
    disposeGraceMs,
  }
}

class CodexLatestProvider {
  capabilities = NO_START_CAPABILITIES
  inheritsParentContext = false

  constructor(name, ctx, config) {
    this.name = name
    this.ctx = ctx
    this.config = config
  }

  start(request) {
    let cwd
    try {
      cwd = assertUsableCwd('codex-latest', 'child cwd', request.cwd)
    } catch (error) {
      if (request.signal.aborted) {
        throw new Error('codex-latest: request was aborted before app-server startup')
      }
      throw codexLatestStartupFailure(error)
    }
    return startCodexLatestRun(request, {
      cwd,
      ...this.config.model === undefined ? {} : { model: this.config.model },
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `codex-latest "${this.name}": child run failed (${stopReason}): ${error.message}`,
        )
      },
    })
  }
}

export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)
  ctx.subagents.registerProvider(new CodexLatestProvider(resolved.providerName, ctx, resolved))
}
