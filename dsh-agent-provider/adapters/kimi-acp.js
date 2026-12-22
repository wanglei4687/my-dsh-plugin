import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'

import {
  CONTRACT_VERSION,
  acceptAgentResult,
  acceptAgentRun,
  authorizeDisclosure,
  beginAgentRun,
  classifyAgentOutcome,
  classifyCleanup,
  decideRunControl,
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

export class KimiAcpAdapterError extends Error {
  constructor(agentError, options) {
    super(`Kimi ACP ${agentError.operation ?? 'execution'} failed (${agentError.category})`, options)
    this.name = 'KimiAcpAdapterError'
    this.code = 'KIMI_ACP_AGENT_ERROR'
    this.agentError = agentError
  }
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
  if (!result || result.stopReason === 'completed' || result.stopReason === 'aborted') return null
  if (result.stopReason === 'refusal') return 'refusal'
  if (result.stopReason === 'max-tokens') return 'remote-limit'
  const diagnostic = result.diagnostic ?? ''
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

export function createKimiAcpAdapter({
  subagents,
  nativeProviderName = 'kimi-acp-native',
  providerId = 'kimi-acp',
  staticModel = null,
  inferenceLocation = 'unknown',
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

  function failureResult(request, state, nativeRunId, error, cleanup, output = []) {
    const outcome = classifyAgentOutcome({ errorCategory: error.category, cleanup })
    return {
      contractVersion: CONTRACT_VERSION,
      runId: state.runId,
      requestId: request.requestId,
      agentId: request.agentId,
      nativeRunId,
      ...outcome,
      error,
      output,
      requestedModel: request.model,
      selectedModel: request.model ?? staticModel,
      reportedModel: null,
      usage: { coverage: 'unknown', sources: [] },
      cost: { coverage: 'unknown', sources: [] },
      externalSession: null,
    }
  }

  async function start(request, signal) {
    const runId = createRunId()
    const startupController = new AbortController()
    let finishStartup
    const startupDone = new Promise(resolve => { finishStartup = resolve })
    const state = {
      runId,
      startupDone,
      activation: null,
      stopCause: null,
      deadlineTimer: null,
      disposal: null,
      disposeError: null,
      stop: null,
      disposeActivation: null,
      accepted: null,
    }
    states.add(state)

    const disposeActivation = () => {
      if (!state.activation) return Promise.resolve()
      state.disposal ??= state.activation.dispose().catch(error => {
        state.disposeError = error
        throw error
      })
      return state.disposal
    }
    const stop = cause => {
      state.stopCause ??= cause
      if (state.activation) {
        void disposeActivation().catch(() => {})
      } else {
        startupController.abort()
      }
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
    const clearStartWatchers = () => {
      signal?.removeEventListener('abort', onAbort)
      if (state.deadlineTimer !== null) clock.clearTimeout(state.deadlineTimer)
      state.deadlineTimer = null
    }

    const begin = async phase => {
      const snapshots = await resolveExecution({ request, runId, phase })
      const decision = beginAgentRun({
        request,
        runId,
        ...snapshots,
        capabilities,
        lifecycle: { cancelled: signal?.aborted === true, disposed: !active || state.stopCause === 'disposed' },
        nowMs: clock.now(),
      })
      if (!decision.ok) throwDecision(decision)
      return { decision, snapshots }
    }

    try {
      await begin('start')
      const initialSnapshots = await resolveExecution({ request, runId, phase: 'workspace' })
      const workspace = await resolveWorkspace({ request, binding: initialSnapshots.binding })
      if (typeof workspace !== 'string' || !isAbsolute(workspace)) {
        throw new KimiAcpAdapterError(makeError('invalid-request', 'start', 'workspace', 'invalid'))
      }
      const parent = await resolveParent({ request, binding: initialSnapshots.binding })
      if (!parent) {
        throw new KimiAcpAdapterError(makeError('unavailable', 'start', 'parentSession', 'missing'))
      }
      const { decision } = await begin('dispatch')
      if (signal?.aborted) stop('cancelled')
      signal?.addEventListener('abort', onAbort, { once: true })
      state.deadlineTimer = clock.setTimeout(onDeadline,
        Math.min(Math.max(0, request.deadlineMs - clock.now()), MAX_TIMER_DELAY_MS))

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
        if (state.stopCause) {
          const category = state.stopCause === 'deadline' ? 'timeout' : 'cancelled'
          throw new KimiAcpAdapterError(makeError(category, 'start',
            category === 'timeout' ? 'deadlineMs' : 'lifecycle',
            category === 'timeout' ? 'limit-exceeded' : 'cancelled'), { cause: error })
        }
        throw new KimiAcpAdapterError(makeError(nativeErrorCategory(error), 'start', 'execution', 'invalid'), { cause: error })
      }
      state.activation = activation
      if (state.stopCause || signal?.aborted) {
        if (!state.stopCause) state.stopCause = 'cancelled'
        await disposeActivation().catch(() => {})
        const category = state.stopCause === 'deadline' ? 'timeout' : 'cancelled'
        throw new KimiAcpAdapterError(makeError(category, 'start',
          category === 'timeout' ? 'deadlineMs' : 'lifecycle',
          category === 'timeout' ? 'limit-exceeded' : 'cancelled'))
      }

      let run
      const settle = async () => {
        let nativeResult = null
        let captureFailed = false
        try {
          nativeResult = await state.activation.result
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
          disclosureInput = await resolveExecution({ request, runId, phase: 'disclose' })
        } catch {
          return failureResult(request, state, activation.childId,
            makeError('unknown', 'disclose', 'binding', 'unknown'), cleanup)
        }
        const disclosure = authorizeDisclosure({
          request,
          runId,
          ...disclosureInput,
          accepted: state.accepted,
          capabilities,
          lifecycle: { cancelled: cancelled || signal?.aborted === true, disposed: state.stopCause === 'disposed' },
          disclosure: candidate.output,
          nowMs: clock.now(),
        })
        if (!disclosure.ok) {
          return failureResult(request, state, activation.childId, disclosure.error, cleanup)
        }
        if (state.stopCause) {
          const category = timedOut ? 'timeout' : 'cancelled'
          return failureResult(request, state, activation.childId,
            makeError(category, 'disclose', timedOut ? 'deadlineMs' : 'lifecycle',
              timedOut ? 'limit-exceeded' : 'cancelled'), cleanup)
        }
        return { ...acceptedResult.value, output: disclosure.disclosure }
      }

      run = {
        contractVersion: CONTRACT_VERSION,
        runId,
        requestId: request.requestId,
        agentId: request.agentId,
        nativeRunId: activation.childId,
        acceptedScope: decision.scopeTicket,
        result: Promise.resolve().then(settle),
        events: { status: 'unsupported' },
        async cancel() {
          const control = decideRunControl({ action: 'cancel', run, runId, capabilities })
          if (!control.ok) throw new KimiAcpAdapterError(control.error)
          stop('cancelled')
          await disposeActivation()
        },
        async dispose() {
          const control = decideRunControl({ action: 'dispose', run, runId, capabilities })
          if (!control.ok) throw new KimiAcpAdapterError(control.error)
          stop('disposed')
          await disposeActivation()
        },
      }
      const accepted = acceptAgentRun({ decision, request, run })
      if (!accepted.ok) {
        await disposeActivation().catch(() => {})
        throwDecision(accepted)
      }
      state.accepted = accepted.value
      void run.result.finally(() => {
        clearStartWatchers()
        states.delete(state)
      }).catch(() => {})
      return run
    } catch (error) {
      clearStartWatchers()
      states.delete(state)
      if (state.activation) await disposeActivation().catch(() => {})
      throw error
    } finally {
      finishStartup()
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
        const current = [...states]
        const results = await Promise.allSettled(current.map(async state => {
          state.stop('disposed')
          await state.startupDone
          await state.disposeActivation()
        }))
        if (results.some(result => result.status === 'rejected')) {
          throw new KimiAcpAdapterError(makeError('cleanup', 'dispose', 'cleanup', 'incomplete'))
        }
      })()
      return adapterDisposal
    },
  }
}

export async function loadKimiAcpComposition({
  ctx,
  nativeAcp,
  nativeProviderName = 'kimi-acp-native',
  command = 'kimi',
  env = {},
  permission = 'reject',
  disposeEofGraceMs = 6_000,
  disposeGraceMs = 3_000,
  ...adapterOptions
} = {}) {
  if (permission !== 'reject') {
    throw new KimiAcpAdapterError(makeError('denied', 'start', 'authorization', 'denied'))
  }
  if (!ctx || typeof ctx.plugin !== 'function' || !nativeAcp) {
    throw new KimiAcpAdapterError(makeError('unavailable', 'start', 'provider', 'missing'))
  }
  const fiber = await ctx.plugin(nativeAcp, {
    providerName: nativeProviderName,
    command,
    args: ['acp'],
    permission: 'reject',
    env,
    disposeEofGraceMs,
    disposeGraceMs,
  })
  let adapter
  try {
    adapter = createKimiAcpAdapter({
      ...adapterOptions,
      subagents: ctx.subagents,
      nativeProviderName,
    })
  } catch (error) {
    await fiber.dispose()
    throw error
  }
  let disposal
  const dispose = () => {
    disposal ??= (async () => {
      try {
        await adapter.dispose()
      } finally {
        await fiber.dispose()
      }
    })()
    return disposal
  }
  ctx.effect(() => dispose)
  return { provider: adapter.provider, dispose }
}
