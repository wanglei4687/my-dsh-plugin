import {
  assertPositiveFinite,
  assertUsableCwd,
  NO_START_CAPABILITIES,
} from '@deepseek-ai/dsh-subagent'

import {
  DEFAULT_DISPOSE_EOF_GRACE_MS,
  DEFAULT_DISPOSE_GRACE_MS,
  kimiCodeConfigurationFailure,
  startKimiCodeRun,
} from './run.js'
import {
  recordAgentTraceEvent,
  recordAgentTraceOverflow,
  resolveAgentTraceService,
} from '../trace.js'

export const name = 'agent-provider-kimi-code'
export const inject = ['subagents', 'subprocess']

const MAX_TIMER_DELAY_MS = 2_147_483_647
const CONFIG_KEYS = [
  'providerName', 'command', 'args', 'permission', 'env',
  'disposeEofGraceMs', 'disposeGraceMs',
]

function configurationError(message) {
  return new TypeError(`kimi-code: ${message}`)
}

function resolveConfig(config) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw configurationError('config must be an object')
  }
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.includes(key)) throw configurationError(`config.${key} is not supported`)
  }

  const providerName = config.providerName ?? 'kimi-code'
  if (typeof providerName !== 'string' || providerName.length === 0) {
    throw configurationError('providerName must be a non-empty string')
  }
  const command = config.command ?? 'kimi'
  if (typeof command !== 'string' || command.length === 0) {
    throw configurationError('command must be a non-empty string')
  }
  const args = config.args ?? ['acp']
  if (!Array.isArray(args) || args.some(value => typeof value !== 'string')) {
    throw configurationError('args must be an array of strings')
  }
  const permission = config.permission ?? 'reject'
  if (permission !== 'reject') throw configurationError('permission must be reject')
  const env = config.env ?? {}
  if (env === null || typeof env !== 'object' || Array.isArray(env) ||
    Object.values(env).some(value => typeof value !== 'string')) {
    throw configurationError('env must be an object of string values')
  }

  const disposeEofGraceMs = config.disposeEofGraceMs ?? DEFAULT_DISPOSE_EOF_GRACE_MS
  const disposeGraceMs = config.disposeGraceMs ?? DEFAULT_DISPOSE_GRACE_MS
  assertPositiveFinite('kimi-code', 'disposeEofGraceMs', disposeEofGraceMs)
  assertPositiveFinite('kimi-code', 'disposeGraceMs', disposeGraceMs)
  if (disposeEofGraceMs > MAX_TIMER_DELAY_MS) {
    throw configurationError(`disposeEofGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }
  if (disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw configurationError(`disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`)
  }

  return {
    providerName,
    command,
    args: [...args],
    permission,
    env: { ...env },
    disposeEofGraceMs,
    disposeGraceMs,
  }
}

class KimiCodeProvider {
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
      cwd = assertUsableCwd('kimi-code', 'child cwd', request.cwd)
    } catch (error) {
      if (request.signal.aborted) {
        throw new Error('kimi-code: request was aborted before the ACP child started')
      }
      const failure = kimiCodeConfigurationFailure(error)
      this.ctx.logger.warn(`kimi-code "${this.name}": child start failed: %o`, error)
      throw failure
    }
    const hasTrace = resolveAgentTraceService(this.ctx) !== undefined
    return startKimiCodeRun(request, {
      cwd,
      command: this.config.command,
      args: this.config.args,
      permission: this.config.permission,
      env: this.config.env,
      disposeEofGraceMs: this.config.disposeEofGraceMs,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      ...(hasTrace ? {
        observe: event => recordAgentTraceEvent(this.ctx, event),
        onTraceOverflow: (nativeRunId, count) => recordAgentTraceOverflow(this.ctx, nativeRunId, count),
      } : {}),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `kimi-code "${this.name}": child run failed (${stopReason}): ${error.message}`,
        )
      },
    })
  }
}

export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)
  ctx.subagents.registerProvider(new KimiCodeProvider(resolved.providerName, ctx, resolved))
}
