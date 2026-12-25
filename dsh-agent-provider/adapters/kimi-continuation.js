import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import {
  CONTRACT_VERSION,
  acceptAgentResult,
  acceptAgentRun,
  authorizeDisclosure,
  authorizeResume,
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

export class KimiContinuationAdapterError extends Error {
  constructor(agentError) {
    super(`Kimi ACP ${agentError.operation ?? 'execution'} failed (${agentError.category})`)
    this.name = 'KimiContinuationAdapterError'
    this.code = 'KIMI_CONTINUATION_AGENT_ERROR'
    this.agentError = agentError
  }
}

function normalizedError(error, operation = 'start') {
  if (error instanceof KimiContinuationAdapterError) return error
  return new KimiContinuationAdapterError(makeError('unknown', operation, 'execution', 'unknown'))
}

function throwDecision(decision) {
  throw new KimiContinuationAdapterError(decision.error)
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
      resume: 'supported',
      usage: 'unsupported',
      cost: 'unsupported',
    }),
    content: Object.freeze({ text: true, image: false, resource: false }),
    executionLocation: 'local',
    inferenceLocation,
    eventKinds: Object.freeze([]),
    limitations: Object.freeze([
      'Kimi ACP continuation accepts text prompts and returns final text only.',
      'Explicit model, structured events, usage and cost are unsupported.',
      'Resume uses scope-bound ACP session references with no transcript export.',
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
    default: {
      const diagnostic = typeof error?.message === 'string' ? error.message : ''
      if (/category: protocol(?:;|\))/.test(diagnostic)) return 'protocol'
      if (/category: transport(?:;|\))/.test(diagnostic)) return 'transport'
      if (/category: process-(?:start|exit)(?:;|\))/.test(diagnostic)) return 'process'
      if (/category: configuration(?:;|\))/.test(diagnostic)) return 'invalid-request'
      return 'unknown'
    }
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
    throw new KimiContinuationAdapterError(makeError('invalid-request', 'start', 'agentId', 'missing'))
  }
  if (staticModel !== null && (typeof staticModel !== 'string' || staticModel.length === 0)) {
    throw new KimiContinuationAdapterError(makeError('invalid-request', 'start', 'model', 'invalid'))
  }
  if (!['local', 'remote', 'mixed', 'unknown'].includes(inferenceLocation)) {
    throw new KimiContinuationAdapterError(makeError('invalid-request', 'start', 'inferenceLocation', 'invalid'))
  }
}

function createAdapter({
  nativeProvider,
  providerId = 'kimi-code',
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
  if (!nativeProvider || typeof nativeProvider.start !== 'function' ||
    ![resolveExecution, resolveWorkspace, resolveParent].every(fn => typeof fn === 'function') ||
    typeof clock?.now !== 'function' || typeof clock?.setTimeout !== 'function' ||
    typeof clock?.clearTimeout !== 'function' || typeof createRunId !== 'function') {
    throw new KimiContinuationAdapterError(makeError('invalid-request', 'start', 'binding', 'missing'))
  }

  const capabilities = capabilitiesFor(providerId, inferenceLocation)
  const states = new Set()
  const runStates = new WeakMap()
  let active = true
  let adapterDisposal

  function stopError(state, operation) {
    const timedOut = state.stopCause === 'deadline'
    return new KimiContinuationAdapterError(makeError(timedOut ? 'timeout' : 'cancelled', operation,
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

  async function start(originalRequest, signal, continuation = null) {
    let request
    try {
      request = frozenSnapshot(originalRequest)
    } catch {
      throw new KimiContinuationAdapterError(makeError('invalid-request', 'start', 'request', 'invalid'))
    }
    const requestCheck = validateAgentRequest(request)
    if (!requestCheck.ok) {
      throw new KimiContinuationAdapterError({ ...requestCheck.error, operation: 'start' })
    }

    let runId
    try {
      runId = createRunId()
    } catch {
      throw new KimiContinuationAdapterError(makeError('unknown', 'start', 'runId', 'unknown'))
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
        throw new KimiContinuationAdapterError(makeError('cleanup', 'dispose', 'cleanup', 'incomplete'))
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
      const input = {
        request,
        runId,
        ...snapshots,
        capabilities,
        lifecycle: {
          cancelled: signal?.aborted === true || state.stopCause === 'cancelled',
          disposed: !active || state.stopCause === 'disposed',
        },
        nowMs: clock.now(),
      }
      const decision = continuation === null
        ? beginAgentRun(input)
        : authorizeResume({
          ...input,
          accepted: continuation.accepted,
          externalSession: continuation.externalSession,
        })
      if (!decision.ok) throwDecision(decision)
      if (state.stopCause) throw stopError(state, 'start')
      if (runtimeOwner !== null && snapshots.binding?.principal?.subjectId !== runtimeOwner) {
        throw new KimiContinuationAdapterError(makeError('denied', 'start', 'principal', 'mismatch'))
      }
      return { decision, binding: frozenSnapshot(snapshots.binding) }
    }

    try {
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) onAbort()
      state.deadlineTimer = clock.setTimeout(onDeadline,
        Math.min(Math.max(0, request.deadlineMs - clock.now()), MAX_TIMER_DELAY_MS))

      const initial = await begin(continuation === null ? 'start' : 'resume')
      const workspace = await invoke('start', () => resolveWorkspace({
        request, binding: initial.binding, signal: startupController.signal,
      }))
      if (typeof workspace !== 'string' || !isAbsolute(workspace)) {
        throw new KimiContinuationAdapterError(makeError('invalid-request', 'start', 'workspace', 'invalid'))
      }
      const parent = await invoke('start', () => resolveParent({
        request, binding: initial.binding, signal: startupController.signal,
      }))
      if (!parent) {
        throw new KimiContinuationAdapterError(makeError('unavailable', 'start', 'parentSession', 'missing'))
      }
      const dispatch = await begin('dispatch')
      if (!isDeepStrictEqual(initial.binding, dispatch.binding) ||
        !isDeepStrictEqual(initial.decision.scopeTicket, dispatch.decision.scopeTicket)) {
        throw new KimiContinuationAdapterError(makeError('denied', 'start', 'binding', 'stale'))
      }
      if (state.stopCause) throw stopError(state, 'start')

      let activation
      try {
        const native = await nativeProvider.start({
          prompt: [
            ...request.task,
            ...(request.contextSnapshot?.content ?? []),
            ...(request.memoryGrant?.content ?? []),
          ],
          cwd: workspace,
          signal: startupController.signal,
          ...(continuation === null ? {} : {
            resumeSessionId: continuation.externalSession.sessionId,
            resumeMethod: continuation.method,
          }),
        })
        activation = {
          childId: native?.id,
          externalSessionId: native?.externalSessionId,
          result: native?.result,
          dispose: () => native.dispose(),
        }
        if (typeof activation.childId !== 'string' || typeof activation.externalSessionId !== 'string' ||
          typeof activation.result?.then !== 'function' || typeof native?.dispose !== 'function') {
          await native?.dispose?.().catch(() => {})
          throw new KimiContinuationAdapterError(makeError('invalid-result', 'start', 'execution', 'invalid'))
        }
      } catch (error) {
        if (state.stopCause) throw stopError(state, 'start')
        if (error instanceof KimiContinuationAdapterError) throw error
        throw new KimiContinuationAdapterError(makeError(nativeErrorCategory(error), 'start', 'execution', 'invalid'))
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
        if (continuation !== null && activation.externalSessionId !== continuation.externalSession.sessionId) {
          return failureResult(request, state, activation.childId,
            makeError('invalid-result', 'disclose', 'externalSession.sessionId', 'mismatch'), cleanup)
        }
        const externalSession = {
          sessionId: activation.externalSessionId,
          runId: continuation?.externalSession.runId ?? runId,
          requestId: continuation?.externalSession.requestId ?? request.requestId,
          agentId: request.agentId,
          nativeRunId: continuation?.externalSession.nativeRunId ?? activation.childId,
          model: continuation?.externalSession.model ?? request.model,
          scopeTicket: continuation?.externalSession.scopeTicket ?? dispatch.decision.scopeTicket,
        }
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
          externalSession,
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
        state.completedResult = { ...acceptedResult.value, output: disclosure.disclosure }
        return state.completedResult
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
          if (!control.ok) throw new KimiContinuationAdapterError(control.error)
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
          if (!control.ok) throw new KimiContinuationAdapterError(control.error)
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
      runStates.set(run, state)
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
    async resume({ run, request, externalSession, method = 'resume' } = {}, signal) {
      const previous = run !== null && (typeof run === 'object' || typeof run === 'function')
        ? runStates.get(run)
        : undefined
      if (!previous?.completedResult || previous.runId !== run?.runId ||
        !isDeepStrictEqual(previous.completedResult.externalSession, externalSession)) {
        throw new KimiContinuationAdapterError(makeError('denied', 'resume', 'externalSession', 'mismatch'))
      }
      if (!['resume', 'load'].includes(method)) {
        throw new KimiContinuationAdapterError(makeError('invalid-request', 'resume', 'resumeMethod', 'invalid'))
      }
      let session
      try {
        session = frozenSnapshot(externalSession)
      } catch {
        throw new KimiContinuationAdapterError(makeError('invalid-request', 'resume', 'externalSession', 'invalid'))
      }
      return start(request, signal, {
        accepted: previous.accepted,
        externalSession: session,
        method,
      })
    },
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
          throw new KimiContinuationAdapterError(makeError('cleanup', 'dispose', 'cleanup', 'incomplete'))
        }
      })()
      return adapterDisposal
    },
  }
}

export function createKimiContinuationAdapter(options = {}) {
  return createAdapter(options)
}
