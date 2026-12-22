import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  CONTRACT_VERSION,
  acceptAgentResult,
  acceptAgentRun,
  authorizeDisclosure,
  beginAgentRun,
  classifyAgentOutcome,
  classifyCleanup,
  decideRunControl,
  validateAgentRequest,
} from '../contracts/index.js'

const MAX_TIMER_DELAY_MS = 2_147_483_647

function makeError(category, operation, field, reason) {
  return {
    category,
    operation,
    retryable: false,
    details: [{ field, reason }],
  }
}

function frozenSnapshot(value) {
  if (Array.isArray(value)) return Object.freeze(value.map(frozenSnapshot))
  if (value !== null && typeof value === 'object') {
    const copy = {}
    for (const [key, child] of Object.entries(value)) copy[key] = frozenSnapshot(child)
    return Object.freeze(copy)
  }
  return value
}

function deferred() {
  let resolve
  const promise = new Promise(res => { resolve = res })
  return { promise, resolve }
}

export class KimiAcpAdapterError extends Error {
  constructor(agentError) {
    super(`Kimi ACP ${agentError.operation ?? 'execution'} failed (${agentError.category})`)
    this.name = 'KimiAcpAdapterError'
    this.code = 'KIMI_ACP_AGENT_ERROR'
    this.agentError = agentError
  }
}

function normalizedError(error, operation = 'start') {
  if (error instanceof KimiAcpAdapterError) return error
  return new KimiAcpAdapterError(makeError('unknown', operation, 'execution', 'unknown'))
}

function throwDecision(decision) {
  throw new KimiAcpAdapterError(decision.error)
}

function capabilitiesFor(providerId, inferenceLocation) {
  return Object.freeze({
    contractVersion: CONTRACT_VERSION,
    providerId,
    runtime: 'kimi-code-cli',
    protocol: 'acp',
    protocolVersion: '1',
    operations: Object.freeze({
      submit: 'supported',
      finalResult: 'supported',
      structuredEvents: 'unsupported',
      cancel: 'supported',
      dispose: 'supported',
      explicitModel: 'unsupported',
      resume: 'unsupported',
      usage: 'unsupported',
      cost: 'unsupported',
    }),
    content: Object.freeze({ text: true, image: false, resource: false }),
    executionLocation: 'local',
    inferenceLocation,
    eventKinds: Object.freeze([]),
    limitations: Object.freeze([
      'Generic ACP accepts text prompts and returns final text only.',
      'Explicit model, resume, structured events, usage and cost are unsupported.',
      'The selected model is null for a native default unless staticModel is configured.',
    ]),
  })
}

function nativeErrorCategory(error) {
  switch (error?.code) {
    case 'UNAUTHORIZED': return 'denied'
    case 'UNSUPPORTED_CAPABILITY': return 'unsupported'
    case 'INVALID_CWD': return 'invalid-request'
    case 'NO_PROVIDER':
    case 'PROVIDER_CHANGED':
    case 'ACTIVATION_LIMIT_REACHED':
    case 'CONTINUATION_UNAVAILABLE': return 'unavailable'
    default: return 'unknown'
  }
}

function nativeResultCategory(result) {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return 'invalid-result'
  if (result.stopReason === 'completed') return null
  if (result.stopReason === 'aborted') return 'cancelled'
  if (result.stopReason === 'refusal') return 'refusal'
  if (result.stopReason === 'max-tokens') return 'remote-limit'
  if (result.stopReason !== 'error') return 'unknown'
  const diagnostic = typeof result.diagnostic === 'string' ? result.diagnostic : ''
  if (/category: protocol(?:;|\))/.test(diagnostic)) return 'protocol'
  if (/category: transport(?:;|\))/.test(diagnostic)) return 'transport'
  if (/category: process-(?:start|exit)(?:;|\))/.test(diagnostic)) return 'process'
  if (/category: remote-limit(?:;|\))/.test(diagnostic)) return 'remote-limit'
  if (/category: configuration(?:;|\))/.test(diagnostic)) return 'invalid-request'
  return 'unknown'
}

function validateConfig({ providerId, staticModel, inferenceLocation }) {
  if (typeof providerId !== 'string' || providerId.length === 0) {
    throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'agentId', 'missing'))
  }
  if (staticModel !== null && (typeof staticModel !== 'string' || staticModel.length === 0)) {
    throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'model', 'invalid'))
  }
  if (!['local', 'remote', 'mixed', 'unknown'].includes(inferenceLocation)) {
    throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'inferenceLocation', 'invalid'))
  }
}

function createAdapter({
  subagents,
  nativeProviderName = 'kimi-acp-native',
  providerId = 'kimi-acp',
  staticModel = null,
  inferenceLocation = 'unknown',
  runtimeOwner = null,
  resolveExecution,
  resolveWorkspace,
  resolveParent,
  clock = { now: () => Date.now(), setTimeout, clearTimeout },
  createRunId = randomUUID,
} = {}) {
  validateConfig({ providerId, staticModel, inferenceLocation })
  if (!subagents || typeof subagents.startActivation !== 'function' ||
    ![resolveExecution, resolveWorkspace, resolveParent].every(fn => typeof fn === 'function') ||
    typeof clock?.now !== 'function' || typeof clock?.setTimeout !== 'function' ||
    typeof clock?.clearTimeout !== 'function' || typeof createRunId !== 'function') {
    throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'binding', 'missing'))
  }

  const capabilities = capabilitiesFor(providerId, inferenceLocation)
  const states = new Set()
  let active = true
  let adapterDisposal

  function stopError(state, operation) {
    const timedOut = state.stopCause === 'deadline'
    return new KimiAcpAdapterError(makeError(timedOut ? 'timeout' : 'cancelled', operation,
      timedOut ? 'deadlineMs' : 'lifecycle',
      timedOut ? 'limit-exceeded' : state.stopCause === 'disposed' ? 'disposed' : 'cancelled'))
  }

  function failureResult(request, state, nativeRunId, error, cleanup) {
    const terminalError = state.stopCause ? stopError(state, 'disclose').agentError : error
    const outcome = classifyAgentOutcome({ errorCategory: terminalError.category, cleanup })
    return {
      contractVersion: CONTRACT_VERSION,
      runId: state.runId,
      requestId: request.requestId,
      agentId: request.agentId,
      nativeRunId,
      ...outcome,
      error: terminalError,
      output: [],
      requestedModel: request.model,
      selectedModel: request.model ?? staticModel,
      reportedModel: null,
      usage: { coverage: 'unknown', sources: [] },
      cost: { coverage: 'unknown', sources: [] },
      externalSession: null,
    }
  }

  async function start(originalRequest, signal) {
    let request
    try {
      request = frozenSnapshot(originalRequest)
    } catch {
      throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'request', 'invalid'))
    }
    const requestCheck = validateAgentRequest(request)
    if (!requestCheck.ok) {
      throw new KimiAcpAdapterError({ ...requestCheck.error, operation: 'start' })
    }

    let runId
    try {
      runId = createRunId()
    } catch {
      throw new KimiAcpAdapterError(makeError('unknown', 'start', 'runId', 'unknown'))
    }
    const startupController = new AbortController()
    const stopped = deferred()
    const startup = deferred()
    const settlement = deferred()
    const state = {
      runId,
      activation: null,
      stopCause: null,
      deadlineTimer: null,
      disposal: null,
      disposeError: null,
      published: false,
      accepted: null,
      stop: null,
      disposeActivation: null,
      stopPromise: stopped.promise,
      startupDone: startup.promise,
      settlementDone: settlement.promise,
    }
    states.add(state)

    const clearWatchers = () => {
      signal?.removeEventListener('abort', onAbort)
      if (state.deadlineTimer !== null) clock.clearTimeout(state.deadlineTimer)
      state.deadlineTimer = null
    }
    const disposeActivation = () => {
      if (!state.activation) return Promise.resolve()
      state.disposal ??= state.activation.dispose().catch(error => {
        state.disposeError = error
        throw new KimiAcpAdapterError(makeError('cleanup', 'dispose', 'cleanup', 'incomplete'))
      })
      return state.disposal
    }
    const stop = cause => {
      if (state.stopCause) return
      state.stopCause = cause
      stopped.resolve(cause)
      startupController.abort()
      if (state.activation) void disposeActivation().catch(() => {})
    }
    state.stop = stop
    state.disposeActivation = disposeActivation
    const onAbort = () => stop('cancelled')
    const onDeadline = () => {
      const remaining = request.deadlineMs - clock.now()
      if (remaining > 0) {
        state.deadlineTimer = clock.setTimeout(onDeadline, Math.min(remaining, MAX_TIMER_DELAY_MS))
        return
      }
      stop('deadline')
    }

    async function invoke(operation, callback) {
      const task = Promise.resolve().then(callback)
      const outcome = await Promise.race([
        task.then(value => ({ kind: 'value', value }), error => ({ kind: 'error', error })),
        state.stopPromise.then(cause => ({ kind: 'stop', cause })),
      ])
      if (outcome.kind === 'stop' || state.stopCause) throw stopError(state, operation)
      if (outcome.kind === 'error') throw normalizedError(outcome.error, operation)
      return outcome.value
    }

    const begin = async phase => {
      const snapshots = await invoke('start', () => resolveExecution({
        request, runId, phase, signal: startupController.signal,
      }))
      const decision = beginAgentRun({
        request,
        runId,
        ...snapshots,
        capabilities,
        lifecycle: {
          cancelled: signal?.aborted === true || state.stopCause === 'cancelled',
          disposed: !active || state.stopCause === 'disposed',
        },
        nowMs: clock.now(),
      })
      if (!decision.ok) throwDecision(decision)
      if (state.stopCause) throw stopError(state, 'start')
      if (runtimeOwner !== null && snapshots.binding?.principal?.subjectId !== runtimeOwner) {
        throw new KimiAcpAdapterError(makeError('denied', 'start', 'principal', 'mismatch'))
      }
      return { decision, binding: frozenSnapshot(snapshots.binding) }
    }

    try {
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
      state.deadlineTimer = clock.setTimeout(onDeadline,
        Math.min(Math.max(0, request.deadlineMs - clock.now()), MAX_TIMER_DELAY_MS))

      const initial = await begin('start')
      const workspace = await invoke('start', () => resolveWorkspace({
        request, binding: initial.binding, signal: startupController.signal,
      }))
      if (typeof workspace !== 'string' || !isAbsolute(workspace)) {
        throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'workspace', 'invalid'))
      }
      const parent = await invoke('start', () => resolveParent({
        request, binding: initial.binding, signal: startupController.signal,
      }))
      if (!parent) {
        throw new KimiAcpAdapterError(makeError('unavailable', 'start', 'parentSession', 'missing'))
      }
      const dispatch = await begin('dispatch')
      if (!isDeepStrictEqual(initial.binding, dispatch.binding) ||
        !isDeepStrictEqual(initial.decision.scopeTicket, dispatch.decision.scopeTicket)) {
        throw new KimiAcpAdapterError(makeError('denied', 'start', 'binding', 'stale'))
      }
      if (state.stopCause) throw stopError(state, 'start')

      let activation
      try {
        activation = await subagents.startActivation({
          provider: nativeProviderName,
          label: 'Kimi ACP external run',
          prompt: [
            ...request.task,
            ...(request.contextSnapshot?.content ?? []),
            ...(request.memoryGrant?.content ?? []),
          ],
          cwd: workspace,
          parent,
          signal: startupController.signal,
          delivery: 'caller',
        })
      } catch (error) {
        if (state.stopCause) throw stopError(state, 'start')
        throw new KimiAcpAdapterError(makeError(nativeErrorCategory(error), 'start', 'execution', 'invalid'))
      }
      state.activation = activation
      if (state.stopCause || signal?.aborted) {
        if (!state.stopCause) stop('cancelled')
        await disposeActivation().catch(() => {})
        throw stopError(state, 'start')
      }

      const settle = async () => {
        let nativeResult = null
        let captureFailed = false
        try {
          nativeResult = await activation.result
        } catch {
          captureFailed = true
        }
        await disposeActivation().catch(() => {})
        const cancelRequested = state.stopCause !== null
        const cleanup = classifyCleanup({
          cancelRequested,
          cancelConfirmed: cancelRequested ? state.disposeError === null : 'not-applicable',
          disposeCompleted: state.disposeError === null,
          processExitObserved: state.disposeError === null,
        })
        const timedOut = state.stopCause === 'deadline'
        const cancelled = state.stopCause === 'cancelled' || state.stopCause === 'disposed'
        const nativeCategory = captureFailed ? 'unknown' : nativeResultCategory(nativeResult)
        const outcome = classifyAgentOutcome({
          cancelled,
          deadlineExceeded: timedOut,
          errorCategory: cancelled || timedOut ? null : nativeCategory,
          cleanup,
        })
        const candidate = {
          contractVersion: CONTRACT_VERSION,
          runId,
          requestId: request.requestId,
          agentId: request.agentId,
          nativeRunId: activation.childId,
          ...outcome,
          output: nativeResult?.output ?? [],
          requestedModel: request.model,
          selectedModel: request.model ?? staticModel,
          reportedModel: null,
          usage: { coverage: 'unknown', sources: [] },
          cost: { coverage: 'unknown', sources: [] },
          externalSession: null,
        }
        const acceptedResult = acceptAgentResult({ result: candidate, accepted: state.accepted })
        if (!acceptedResult.ok) {
          return failureResult(request, state, activation.childId, acceptedResult.error, cleanup)
        }
        let disclosureInput
        try {
          disclosureInput = await invoke('disclose', () => resolveExecution({
            request, runId, phase: 'disclose', signal: startupController.signal,
          }))
        } catch (error) {
          return failureResult(request, state, activation.childId,
            normalizedError(error, 'disclose').agentError, cleanup)
        }
        const disclosure = authorizeDisclosure({
          request,
          runId,
          ...disclosureInput,
          accepted: state.accepted,
          capabilities,
          lifecycle: {
            cancelled: cancelled || signal?.aborted === true || state.stopCause === 'cancelled',
            disposed: state.stopCause === 'disposed',
          },
          disclosure: candidate.output,
          nowMs: clock.now(),
        })
        if (!disclosure.ok || state.stopCause) {
          const error = state.stopCause ? stopError(state, 'disclose').agentError : disclosure.error
          return failureResult(request, state, activation.childId, error, cleanup)
        }
        return { ...acceptedResult.value, output: disclosure.disclosure }
      }

      const run = {
        contractVersion: CONTRACT_VERSION,
        runId,
        requestId: request.requestId,
        agentId: request.agentId,
        nativeRunId: activation.childId,
        acceptedScope: dispatch.decision.scopeTicket,
        result: Promise.resolve().then(settle).catch(error => failureResult(request, state,
          activation.childId, normalizedError(error, 'disclose').agentError, 'unknown')),
        events: { status: 'unsupported' },
        async cancel() {
          const control = decideRunControl({ action: 'cancel', run, runId, capabilities })
          if (!control.ok) throw new KimiAcpAdapterError(control.error)
          stop('cancelled')
          let failure
          try {
            await disposeActivation()
          } catch (error) {
            failure = normalizedError(error, 'cancel')
          }
          await state.settlementDone
          if (failure) throw failure
        },
        async dispose() {
          const control = decideRunControl({ action: 'dispose', run, runId, capabilities })
          if (!control.ok) throw new KimiAcpAdapterError(control.error)
          stop('disposed')
          let failure
          try {
            await disposeActivation()
          } catch (error) {
            failure = normalizedError(error, 'dispose')
          }
          await state.settlementDone
          if (failure) throw failure
        },
      }
      state.published = true
      void run.result.finally(() => {
        clearWatchers()
        states.delete(state)
        settlement.resolve()
      }).catch(() => {})
      const accepted = acceptAgentRun({ decision: dispatch.decision, request, run })
      if (!accepted.ok) throwDecision(accepted)
      state.accepted = accepted.value
      return run
    } catch (error) {
      clearWatchers()
      if (state.activation) await disposeActivation().catch(() => {})
      if (state.published) await state.settlementDone
      states.delete(state)
      throw normalizedError(error, 'start')
    } finally {
      startup.resolve()
    }
  }

  const provider = {
    contractVersion: CONTRACT_VERSION,
    id: providerId,
    runtime: 'kimi-code-cli',
    version: '0.1.0',
    discover() { return capabilities },
    start,
  }

  return {
    provider,
    dispose() {
      adapterDisposal ??= (async () => {
        active = false
        const results = await Promise.allSettled([...states].map(async state => {
          state.stop('disposed')
          await state.startupDone
          let failure
          try {
            await state.disposeActivation()
          } catch (error) {
            failure = error
          }
          if (state.published) await state.settlementDone
          if (failure) throw failure
        }))
        if (results.some(result => result.status === 'rejected')) {
          throw new KimiAcpAdapterError(makeError('cleanup', 'dispose', 'cleanup', 'incomplete'))
        }
      })()
      return adapterDisposal
    },
  }
}

export function createKimiAcpAdapter(options = {}) {
  if (options.staticModel !== undefined && options.staticModel !== null) {
    throw new KimiAcpAdapterError(makeError('model-unauthorized', 'start', 'model', 'missing'))
  }
  return createAdapter({ ...options, staticModel: null })
}

function validateHomes(env, authorization) {
  const homes = env?.KIMI_CODE_HOME
  const userHome = env?.HOME
  if (typeof homes !== 'string' || typeof userHome !== 'string' ||
    !isAbsolute(homes) || !isAbsolute(userHome) || homes === '/' || userHome === '/' || homes === userHome ||
    authorization?.decision !== 'allow' || typeof authorization?.owner !== 'string' ||
    authorization.owner.length === 0 || authorization.KIMI_CODE_HOME !== homes ||
    authorization.HOME !== userHome) {
    throw new KimiAcpAdapterError(makeError('denied', 'start', 'binding', 'missing'))
  }
  return { owner: authorization.owner, homes, userHome }
}

async function validateStaticModel(home, staticModel) {
  if (staticModel === null) return
  let source
  try {
    source = await readFile(join(home, 'config.toml'), 'utf8')
  } catch {
    throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'model', 'missing'))
  }
  const match = source.match(/^default_model\s*=\s*("(?:[^"\\]|\\.)*")\s*$/m)
  let configured
  try {
    configured = match ? JSON.parse(match[1]) : null
  } catch {
    configured = null
  }
  if (configured !== staticModel) {
    throw new KimiAcpAdapterError(makeError('model-unauthorized', 'start', 'model', 'mismatch'))
  }
}

export async function loadKimiAcpComposition({
  ctx,
  nativeAcp,
  nativeProviderName = 'kimi-acp-native',
  command = 'kimi',
  env,
  homeAuthorization,
  permission = 'reject',
  disposeEofGraceMs = 6_000,
  disposeGraceMs = 3_000,
  staticModel = null,
  ...adapterOptions
} = {}) {
  if (permission !== 'reject') {
    throw new KimiAcpAdapterError(makeError('denied', 'start', 'authorization', 'denied'))
  }
  if (!ctx || typeof ctx.plugin !== 'function' || typeof ctx.effect !== 'function' || !nativeAcp) {
    throw new KimiAcpAdapterError(makeError('unavailable', 'start', 'provider', 'missing'))
  }
  let explicitEnv
  let explicitAuthorization
  try {
    explicitEnv = frozenSnapshot(env)
    explicitAuthorization = frozenSnapshot(homeAuthorization)
  } catch {
    throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'binding', 'invalid'))
  }
  const { owner, homes, userHome } = validateHomes(explicitEnv, explicitAuthorization)
  await validateStaticModel(homes, staticModel)
  const isolatedEnv = { ...explicitEnv, KIMI_CODE_HOME: homes, HOME: userHome }
  let fiber
  try {
    fiber = await ctx.plugin(nativeAcp, {
      providerName: nativeProviderName,
      command,
      args: ['acp'],
      permission: 'reject',
      env: isolatedEnv,
      disposeEofGraceMs,
      disposeGraceMs,
    })
  } catch (error) {
    throw normalizedError(error, 'start')
  }
  let adapter
  try {
    adapter = createAdapter({
      ...adapterOptions,
      staticModel,
      subagents: ctx.subagents,
      nativeProviderName,
      runtimeOwner: owner,
    })
  } catch (error) {
    await fiber.dispose().catch(() => {})
    throw normalizedError(error, 'start')
  }
  let disposal
  const dispose = () => {
    disposal ??= (async () => {
      let failed = false
      try {
        await adapter.dispose()
      } catch {
        failed = true
      }
      try {
        await fiber.dispose()
      } catch {
        failed = true
      }
      if (failed) {
        throw new KimiAcpAdapterError(makeError('cleanup', 'dispose', 'cleanup', 'incomplete'))
      }
    })()
    return disposal
  }
  try {
    ctx.effect(() => dispose)
  } catch (error) {
    await dispose().catch(() => {})
    throw normalizedError(error, 'start')
  }
  return { provider: adapter.provider, dispose }
}
