import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  CONTRACT_VERSION,
  acceptAgentResult,
  acceptAgentRun,
  authorizeDisclosure,
  beginAgentRun,
  classifyAgentOutcome,
  classifyCleanup,
  decideRunControl,
  utf8ByteLength,
  validateAgentCapabilities,
  validateAgentRequest,
  validateAgentRun,
} from '../contracts/index.js'

export const name = 'dsh-agent-provider-codex'
export const inject = ['subagents', 'subprocess']

export const CODEX_ADAPTER_LIMITATIONS = Object.freeze([
  'text-only',
  'instance-static-or-default-model',
  'no-per-call-model-or-effort',
  'no-resume',
  'no-structured-events',
  'no-usage-or-cost',
  'fresh-ephemeral-thread-per-run',
])

const DEFAULT_PERMISSION_MODES = Object.freeze(['never'])
const MAX_TIMER_DELAY_MS = 2_147_483_647
const MAX_WORKSPACE_BYTES = 4_096
const MAX_NATIVE_ID_BYTES = 256

const SAFE_ERROR_OPERATIONS = new Set([
  null, 'discover', 'start', 'disclose', 'resume', 'cancel', 'dispose',
])

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function makeAgentError(category, operation, field, reason) {
  return {
    category,
    operation: SAFE_ERROR_OPERATIONS.has(operation) ? operation : null,
    retryable: false,
    details: [{ field, reason }],
  }
}

export class CodexAgentAdapterError extends Error {
  constructor(agentError) {
    super(`codex-agent-provider: ${agentError.category}`)
    this.name = 'CodexAgentAdapterError'
    this.code = agentError.category
    this.agentError = deepFreeze(structuredClone(agentError))
  }
}

function throwAgentError(agentError) {
  throw new CodexAgentAdapterError(agentError)
}

function diagnosticFacts(diagnostic) {
  if (typeof diagnostic !== 'string') return {}
  const match = diagnostic.match(/Product subagent failure \(([^)\n]{0,500})\)/)
  if (!match) return {}
  const facts = {}
  for (const part of match[1].split('; ')) {
    const separator = part.indexOf(': ')
    if (separator < 0) continue
    const key = part.slice(0, separator)
    if (['product', 'stage', 'category', 'HTTP status', 'exit code', 'signal'].includes(key)) {
      facts[key] = part.slice(separator + 2)
    }
  }
  return facts
}

function mapNativeErrorCategory(stopReason, diagnostic, rejectedError) {
  if (stopReason === 'refusal') return 'refusal'
  if (stopReason === 'max-tokens') return 'remote-limit'
  const facts = diagnosticFacts(diagnostic)
  const category = facts.category
  if (category === 'limit') return 'remote-limit'
  if (category === 'access-policy') return 'denied'
  if (category === 'transport') return 'transport'
  if (category === 'service') return 'unavailable'
  if (category === 'process' || facts.stage === 'process') return 'process'
  if (category === 'invalid-result') return 'invalid-result'
  if (category === 'product-error') {
    const status = Number(facts['HTTP status'])
    return Number.isInteger(status) && status >= 500 ? 'unavailable' : 'unknown'
  }
  if (rejectedError !== undefined) {
    const code = rejectedError?.code
    if (code === 'NO_PROVIDER' || code === 'PROVIDER_CHANGED') return 'unavailable'
    if (code === 'UNSUPPORTED_CAPABILITY') return 'unsupported'
    if (code === 'UNAUTHORIZED') return 'denied'
    return 'process'
  }
  return 'unknown'
}

function textOutputOf(nativeResult) {
  if (!Array.isArray(nativeResult?.output)) return []
  return nativeResult.output
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => ({ type: 'text', text: block.text }))
}

function unknownUsage() {
  return { coverage: 'unknown', sources: [] }
}

function unknownCost() {
  return { coverage: 'unknown', sources: [] }
}

export function createCodexCapabilities({
  providerId = 'codex',
  runtime = 'codex',
  protocolVersion = '0.153.4',
  inferenceLocation = 'remote',
  capabilitiesOverride,
} = {}) {
  const fixedOperations = {
    structuredEvents: 'unsupported',
    explicitModel: 'unsupported',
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

function ownedRequest(request) {
  const checked = validateAgentRequest(request)
  if (!checked.ok) throwAgentError({ ...checked.error, operation: 'start' })
  if (!Array.isArray(request.task) || request.task.length === 0 ||
    request.task.some(block => block.type === 'text' && block.text.trim().length === 0)) {
    throwAgentError(makeAgentError('invalid-request', 'start', 'task', 'invalid'))
  }
  try {
    return deepFreeze(structuredClone(request))
  } catch {
    throwAgentError(makeAgentError('invalid-request', 'start', 'request', 'invalid'))
  }
}

function sameScopeTicket(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function createCodexAdapter(options = {}) {
  const {
    subagents,
    subprocess,
    id = 'codex',
    nativeProviderName = 'codex',
    runtime = 'codex',
    version = '0.1.0',
    protocolVersion = '0.153.4',
    staticModel,
    inferenceLocation = 'remote',
    permissionMode = 'never',
    allowedPermissionModes = DEFAULT_PERMISSION_MODES,
    capabilitiesOverride,
    nativeAttestation,
    resolveSnapshots,
    resolveWorkspace,
    parent,
    resolveParent,
    now = () => Date.now(),
    createRunId = () => randomUUID(),
  } = options

  if (!subagents || typeof subagents.startActivation !== 'function') {
    throw new TypeError('codex-agent-provider: subagents.startActivation is required')
  }
  if (subprocess !== undefined && typeof subprocess.spawn !== 'function') {
    throw new TypeError('codex-agent-provider: subprocess must be the Host subprocess service')
  }
  if (typeof id !== 'string' || id.length === 0 || utf8ByteLength(id) > 256 ||
    typeof nativeProviderName !== 'string' || nativeProviderName.length === 0) {
    throw new TypeError('codex-agent-provider: invalid provider identity')
  }
  if (staticModel !== undefined && (typeof staticModel !== 'string' || staticModel.length === 0 || utf8ByteLength(staticModel) > 256)) {
    throw new TypeError('codex-agent-provider: invalid static model')
  }
  if (!['local', 'remote', 'mixed', 'unknown'].includes(inferenceLocation)) {
    throw new TypeError('codex-agent-provider: invalid inference location')
  }
  if (!Array.isArray(allowedPermissionModes) || !allowedPermissionModes.includes('never') || permissionMode !== 'never') {
    throw new Error('codex-agent-provider: permission mode is not allowed')
  }
  if (typeof subagents.getProvider !== 'function' ||
    !nativeAttestation || nativeAttestation.permissionMode !== 'never' ||
    subagents.getProvider(nativeProviderName) !== nativeAttestation.provider) {
    throw new Error('codex-agent-provider: trusted native registration and never-permission attestation are required')
  }
  const attestedProvider = nativeAttestation.provider
  const nativeModel = nativeAttestation.model ?? null
  if (nativeModel !== null && (typeof nativeModel !== 'string' || nativeModel.length === 0 || utf8ByteLength(nativeModel) > 256)) {
    throw new TypeError('codex-agent-provider: invalid attested native model')
  }
  if (staticModel !== undefined && staticModel !== nativeModel) {
    throw new Error('codex-agent-provider: static model conflicts with the registered native configuration')
  }
  if (typeof resolveSnapshots !== 'function' || typeof resolveWorkspace !== 'function') {
    throw new TypeError('codex-agent-provider: trusted resolveSnapshots and resolveWorkspace are required')
  }
  if (typeof now !== 'function' || typeof createRunId !== 'function') {
    throw new TypeError('codex-agent-provider: now and createRunId must be functions')
  }
  if (parent === undefined && typeof resolveParent !== 'function') {
    throw new TypeError('codex-agent-provider: parent or resolveParent is required')
  }

  const capabilities = createCodexCapabilities({
    providerId: id, runtime, protocolVersion, inferenceLocation, capabilitiesOverride,
  })
  const assertAttestedNativeProvider = () => {
    let registered
    try {
      registered = subagents.getProvider(nativeProviderName)
    } catch {
      throwAgentError(makeAgentError('unavailable', 'start', 'provider', 'stale'))
    }
    if (registered !== attestedProvider) {
      throwAgentError(makeAgentError('unavailable', 'start', 'provider', 'stale'))
    }
  }
  const controller = {
    disposed: false,
    disposePromise: undefined,
    active: new Set(),
    pendingStarts: new Set(),
    startupControllers: new Set(),
    lateDisposals: new Set(),
  }

  function startupFailure(runState, signal) {
    if (runState.deadlineExceeded) {
      return new CodexAgentAdapterError(makeAgentError('timeout', 'start', 'deadlineMs', 'limit-exceeded'))
    }
    if (controller.disposed) {
      return new CodexAgentAdapterError(makeAgentError('cancelled', 'start', 'lifecycle', 'disposed'))
    }
    if (signal?.aborted || runState.startupController.signal.aborted) {
      return new CodexAgentAdapterError(makeAgentError('cancelled', 'start', 'lifecycle', 'cancelled'))
    }
    return null
  }

  function assertStartupActive(request, runState, signal) {
    const failure = startupFailure(runState, signal)
    if (failure) throw failure
    if (now() >= request.deadlineMs) {
      runState.deadlineExceeded = true
      runState.startupController.abort(new Error('codex-agent-provider: deadline exceeded'))
      throw new CodexAgentAdapterError(makeAgentError('timeout', 'start', 'deadlineMs', 'limit-exceeded'))
    }
  }

  async function awaitStartup(value, request, runState, signal) {
    const outcome = await Promise.race([
      Promise.resolve(value).then(
        result => ({ ok: true, value: result }),
        error => ({ ok: false, error }),
      ),
      runState.cutoff.promise.then(() => ({ cutoff: true })),
    ])
    assertStartupActive(request, runState, signal)
    if (outcome.cutoff) throw startupFailure(runState, signal)
    if (!outcome.ok) throw outcome.error
    return outcome.value
  }

  function trackLateDisposal(promise) {
    controller.lateDisposals.add(promise)
    void promise.finally(() => controller.lateDisposals.delete(promise)).catch(() => {})
  }

  function disposeLateActivation(observedStart) {
    void observedStart.then(outcome => {
      if (!outcome.ok || !outcome.value || typeof outcome.value.dispose !== 'function') return undefined
      const disposal = Promise.resolve().then(() => outcome.value.dispose())
      trackLateDisposal(disposal)
      return disposal
    }).catch(() => {})
  }

  async function startOwned(request, signal, runState) {
    const { startupController } = runState
    const onStartupAbort = () => runState.cutoff.resolve()
    startupController.signal.addEventListener('abort', onStartupAbort, { once: true })
    if (startupController.signal.aborted) runState.cutoff.resolve()

    const disposeNative = () => {
      const activation = runState.activation
      if (!activation || typeof activation.dispose !== 'function') return Promise.resolve()
      if (runState.disposalPromise) return runState.disposalPromise
      runState.disposalPromise = (async () => {
        try {
          await activation.dispose()
          runState.disposeCompleted = true
        } catch (error) {
          runState.disposeCompleted = false
          throw error
        }
      })()
      void runState.disposalPromise.catch(() => {})
      return runState.disposalPromise
    }

    const onExternalAbort = () => {
      if (runState.settled) return
      if (!runState.activation) {
        startupController.abort(new Error('codex-agent-provider: caller aborted startup'))
        return
      }
      runState.cancelRequested = true
      startupController.abort(new Error('codex-agent-provider: caller aborted run'))
      void disposeNative()
    }
    signal?.addEventListener('abort', onExternalAbort, { once: true })
    if (signal?.aborted) onExternalAbort()

    const tickDeadline = () => {
      if (runState.settled) return
      const remaining = request.deadlineMs - now()
      if (remaining <= 0) {
        runState.deadlineExceeded = true
        startupController.abort(new Error('codex-agent-provider: deadline exceeded'))
        if (runState.activation) void disposeNative()
        return
      }
      runState.timer = setTimeout(tickDeadline, Math.min(remaining, MAX_TIMER_DELAY_MS))
    }
    tickDeadline()

    const detachRunSignals = () => {
      if (runState.timer !== undefined) clearTimeout(runState.timer)
      runState.timer = undefined
      signal?.removeEventListener('abort', onExternalAbort)
      startupController.signal.removeEventListener('abort', onStartupAbort)
      controller.startupControllers.delete(startupController)
    }

    const resolveTrustedSnapshots = async phase => {
      let snapshots
      try {
        assertStartupActive(request, runState, signal)
        snapshots = await awaitStartup(resolveSnapshots({
          request, phase, signal: startupController.signal,
        }), request, runState, signal)
        return deepFreeze(structuredClone(snapshots))
      } catch (error) {
        if (error instanceof CodexAgentAdapterError) throw error
        throwAgentError(makeAgentError('denied', phase === 'disclose' ? 'disclose' : 'start', 'binding', 'missing'))
      }
    }

    const decideBegin = snapshots => beginAgentRun({
      request,
      runId: runState.runId,
      binding: snapshots?.binding,
      authorization: snapshots?.authorization,
      agentAuthorization: snapshots?.agentAuthorization,
      modelAuthorization: snapshots?.modelAuthorization,
      localityPolicy: snapshots?.localityPolicy,
      capabilities,
      lifecycle: { cancelled: signal?.aborted === true, disposed: controller.disposed },
      nowMs: now(),
    })

    try {
      const initialSnapshots = await resolveTrustedSnapshots('begin')
      const initialDecision = decideBegin(initialSnapshots)
      if (!initialDecision.ok) throwAgentError(initialDecision.error)

      let cwd
      try {
        cwd = await awaitStartup(resolveWorkspace({
          request,
          workspaceBinding: request.workspaceBinding,
          binding: initialSnapshots.binding,
          signal: startupController.signal,
        }), request, runState, signal)
      } catch (error) {
        if (error instanceof CodexAgentAdapterError) throw error
        throwAgentError(makeAgentError('denied', 'start', 'workspaceBinding', 'denied'))
      }
      if (typeof cwd !== 'string' || !isAbsolute(cwd) || utf8ByteLength(cwd) > MAX_WORKSPACE_BYTES) {
        throwAgentError(makeAgentError('invalid-request', 'start', 'workspaceBinding', 'invalid'))
      }
      assertStartupActive(request, runState, signal)

      let nativeParent = parent
      if (typeof resolveParent === 'function') {
        try {
          nativeParent = await awaitStartup(resolveParent({
            request,
            binding: initialSnapshots.binding,
            signal: startupController.signal,
          }), request, runState, signal)
        } catch (error) {
          if (error instanceof CodexAgentAdapterError) throw error
          throwAgentError(makeAgentError('denied', 'start', 'parentSession', 'missing'))
        }
      }

      const finalSnapshots = await resolveTrustedSnapshots('begin')
      const decision = decideBegin(finalSnapshots)
      if (!decision.ok) throwAgentError(decision.error)
      if (!sameScopeTicket(initialDecision.scopeTicket, decision.scopeTicket)) {
        throwAgentError(makeAgentError('denied', 'start', 'binding', 'stale'))
      }
      const parentSessionId = decision.scopeTicket.parentSession.id
      if (!nativeParent || typeof nativeParent !== 'object' ||
        nativeParent.id !== parentSessionId || nativeParent.session?.id !== parentSessionId) {
        throwAgentError(makeAgentError('denied', 'start', 'parentSession', 'mismatch'))
      }
      assertStartupActive(request, runState, signal)

      const prompt = [
        ...request.task,
        ...(request.contextSnapshot?.content ?? []),
        ...(request.memoryGrant?.content ?? []),
      ].map(block => ({ type: 'text', text: block.text }))
      const spec = {
        provider: nativeProviderName,
        label: id,
        prompt,
        parent: nativeParent,
        signal: startupController.signal,
        delivery: 'caller',
        cwd,
      }

      let observedStart
      try {
        assertStartupActive(request, runState, signal)
        assertAttestedNativeProvider()
        observedStart = Promise.resolve(subagents.startActivation(spec)).then(
          value => ({ ok: true, value }), error => ({ ok: false, error }),
        )
      } catch (error) {
        if (error instanceof CodexAgentAdapterError) throw error
        throwAgentError(makeAgentError(
          mapNativeErrorCategory(undefined, error?.message, error), 'start', 'execution', 'invalid',
        ))
      }

      let startOutcome
      try {
        startOutcome = await awaitStartup(observedStart, request, runState, signal)
      } catch (error) {
        disposeLateActivation(observedStart)
        throw error
      }
      if (!startOutcome.ok) {
        const failedError = startOutcome.error
        assertStartupActive(request, runState, signal)
        throwAgentError(makeAgentError(
          mapNativeErrorCategory(undefined, failedError?.message, failedError),
          'start', 'execution', 'invalid',
        ))
      }

      runState.activation = startOutcome.value
      const activation = runState.activation
      if (!activation || typeof activation.dispose !== 'function' || !activation.result ||
        typeof activation.childId !== 'string' || activation.childId.length === 0 ||
        utf8ByteLength(activation.childId) > MAX_NATIVE_ID_BYTES) {
        await disposeNative().catch(() => {})
        throwAgentError(makeAgentError('invalid-result', 'start', 'nativeRunId', 'invalid'))
      }
      try {
        assertStartupActive(request, runState, signal)
      } catch (error) {
        await disposeNative().catch(() => {})
        throw error
      }

      const nativeRunId = activation.childId
      const activeEntry = {
        dispose: disposeNative,
        requestDispose: () => {
          runState.disposeRequested = true
          startupController.abort(new Error('codex-agent-provider: adapter disposed run'))
          return disposeNative()
        },
        done: null,
      }
      controller.active.add(activeEntry)

      const baseFields = {
        contractVersion: CONTRACT_VERSION,
        runId: runState.runId,
        requestId: request.requestId,
        agentId: request.agentId,
        nativeRunId,
        requestedModel: request.model,
        selectedModel: nativeModel,
        reportedModel: null,
        usage: unknownUsage(),
        cost: unknownCost(),
        externalSession: null,
      }
      const runHolder = { accepted: null }
      const acceptOrThrow = result => {
        const acceptedCheck = acceptAgentResult({ result, accepted: runHolder.accepted })
        return acceptedCheck.ok ? acceptedCheck.value : null
      }

      const settleResult = async () => {
        const nativeOutcome = await Promise.resolve(activation.result).then(
          value => ({ ok: true, value }), error => ({ ok: false, error }),
        )
        try {
          await disposeNative()
        } catch {
          runState.disposeCompleted = false
        }

        const cancelRequested = runState.cancelRequested || runState.disposeRequested || runState.deadlineExceeded
        const cleanup = classifyCleanup({
          cancelRequested,
          cancelConfirmed: !cancelRequested
            ? 'not-applicable'
            : nativeOutcome.ok
              ? runState.disposeCompleted === true
              : 'unknown',
          disposeCompleted: runState.disposeCompleted === true,
          processExitObserved: runState.disposeCompleted === true,
        })
        const nativeResult = nativeOutcome.ok ? nativeOutcome.value : null
        const cancelled = !runState.deadlineExceeded && (
          runState.cancelRequested || runState.disposeRequested || nativeResult?.stopReason === 'aborted'
        )
        const errorCategory = cancelled || runState.deadlineExceeded
          ? null
          : nativeOutcome.ok && nativeResult?.stopReason === 'completed'
            ? null
            : mapNativeErrorCategory(
              nativeResult?.stopReason, nativeResult?.diagnostic, nativeOutcome.ok ? undefined : nativeOutcome.error,
            )
        const outcome = classifyAgentOutcome({
          cancelled, deadlineExceeded: runState.deadlineExceeded, errorCategory, cleanup,
        })
        const output = outcome.status === 'completed' ? textOutputOf(nativeResult) : []
        let finalResult = acceptOrThrow({
          ...baseFields,
          status: outcome.status,
          stopReason: outcome.stopReason,
          output,
          error: outcome.error,
          cleanup: outcome.cleanup,
        })
        if (finalResult === null) {
          const fallback = classifyAgentOutcome({ errorCategory: 'invalid-result', cleanup })
          finalResult = acceptOrThrow({
            ...baseFields,
            status: fallback.status,
            stopReason: fallback.stopReason,
            output: [],
            error: fallback.error,
            cleanup: fallback.cleanup,
          })
        }
        if (finalResult === null) {
          throwAgentError(makeAgentError('invalid-result', 'disclose', 'result', 'mismatch'))
        }

        let disclosureDecision
        let disclosureSnapshots = null
        if (!controller.disposed && !startupController.signal.aborted) {
          try {
            disclosureSnapshots = await resolveTrustedSnapshots('disclose')
          } catch (error) {
            if (!(error instanceof CodexAgentAdapterError)) throw error
          }
        }
        if (controller.disposed || startupController.signal.aborted) {
          const category = runState.deadlineExceeded ? 'timeout' : 'cancelled'
          disclosureDecision = {
            ok: false,
            error: makeAgentError(category, 'disclose', 'lifecycle', runState.deadlineExceeded ? 'cancelled' : 'disposed'),
          }
        } else if (!disclosureSnapshots) {
          disclosureDecision = {
            ok: false,
            error: makeAgentError('denied', 'disclose', 'binding', 'missing'),
          }
        } else {
          disclosureDecision = authorizeDisclosure({
            request,
            runId: runState.runId,
            accepted: runHolder.accepted,
            disclosure: finalResult.output,
            binding: disclosureSnapshots.binding,
            authorization: disclosureSnapshots.authorization,
            agentAuthorization: disclosureSnapshots.agentAuthorization,
            modelAuthorization: disclosureSnapshots.modelAuthorization,
            localityPolicy: disclosureSnapshots.localityPolicy,
            capabilities,
            lifecycle: { cancelled: controller.disposed, disposed: controller.disposed },
            nowMs: now(),
          })
        }
        if (!disclosureDecision.ok) {
          const deniedOutcome = classifyAgentOutcome({
            cancelled: disclosureDecision.error?.category === 'cancelled',
            deadlineExceeded: disclosureDecision.error?.category === 'timeout',
            errorCategory: disclosureDecision.error?.category ?? 'denied',
            cleanup,
          })
          const deniedError = disclosureDecision.error ?? deniedOutcome.error
          let deniedResult = acceptOrThrow({
            ...baseFields,
            status: deniedOutcome.status,
            stopReason: deniedOutcome.stopReason,
            output: [],
            error: deniedError,
            cleanup,
          })
          if (deniedResult === null) {
            deniedResult = acceptOrThrow({
              ...baseFields,
              status: deniedOutcome.status,
              stopReason: deniedOutcome.stopReason,
              output: [],
              error: deniedOutcome.error,
              cleanup,
            })
          }
          if (deniedResult === null) throwAgentError(makeAgentError('invalid-result', 'disclose', 'result', 'mismatch'))
          return deniedResult
        }
        return {
          ...finalResult,
          output: disclosureDecision.disclosure.map(block => ({ ...block })),
        }
      }

      const resultDeferred = Promise.withResolvers()
      const neutralRun = {
        contractVersion: CONTRACT_VERSION,
        runId: runState.runId,
        requestId: request.requestId,
        agentId: request.agentId,
        nativeRunId,
        acceptedScope: structuredClone(decision.scopeTicket),
        result: resultDeferred.promise,
        events: { status: 'unsupported' },
        cancel() {
          if (runState.settled) return Promise.resolve()
          runState.cancelRequested = true
          startupController.abort(new Error('codex-agent-provider: run cancelled'))
          return disposeNative().catch(() => {})
        },
        dispose() {
          if (runState.settled) return runState.disposalPromise ?? Promise.resolve()
          runState.disposeRequested = true
          startupController.abort(new Error('codex-agent-provider: run disposed'))
          return disposeNative().catch(() => {})
        },
      }
      const acceptedCheck = acceptAgentRun({ decision, request, run: neutralRun })
      if (!acceptedCheck.ok) {
        runState.settled = true
        detachRunSignals()
        controller.active.delete(activeEntry)
        await activation.dispose().catch(() => {})
        throwAgentError(acceptedCheck.error)
      }
      runHolder.accepted = acceptedCheck.value

      activeEntry.done = (async () => {
        try {
          resultDeferred.resolve(await settleResult())
        } catch (error) {
          resultDeferred.reject(error)
        } finally {
          runState.settled = true
          detachRunSignals()
          controller.active.delete(activeEntry)
        }
      })()
      void resultDeferred.promise.catch(() => {})
      return neutralRun
    } catch (error) {
      runState.settled = true
      detachRunSignals()
      if (runState.activation) {
        runState.disposeRequested = true
        await disposeNative().catch(() => {})
      }
      throw error
    }
  }

  function startTracked(input, signal) {
    let request
    try {
      request = ownedRequest(input)
    } catch (error) {
      return Promise.reject(error)
    }
    const startupController = new AbortController()
    const runState = {
      runId: undefined,
      activation: undefined,
      startupController,
      cutoff: Promise.withResolvers(),
      cancelRequested: false,
      disposeRequested: false,
      deadlineExceeded: false,
      settled: false,
      timer: undefined,
      disposeCompleted: undefined,
      disposalPromise: undefined,
    }
    const published = Promise.withResolvers()
    controller.pendingStarts.add(published.promise)
    controller.startupControllers.add(startupController)
    if (controller.disposed) startupController.abort(new Error('codex-agent-provider: adapter disposed'))
    try {
      runState.runId = createRunId()
    } catch (error) {
      published.reject(error)
      controller.pendingStarts.delete(published.promise)
      controller.startupControllers.delete(startupController)
      return published.promise
    }
    void startOwned(request, signal, runState).then(published.resolve, published.reject).finally(() => {
      controller.pendingStarts.delete(published.promise)
    })
    void published.promise.catch(() => {})
    return published.promise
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
    start(request, signal) {
      return startTracked(request, signal)
    },
  })

  const dispose = () => {
    if (controller.disposePromise) return controller.disposePromise
    controller.disposed = true
    controller.disposePromise = (async () => {
      for (const startup of [...controller.startupControllers]) {
        startup.abort(new Error('codex-agent-provider: adapter disposed'))
      }
      for (const entry of [...controller.active]) void entry.requestDispose().catch(() => {})
      await Promise.allSettled([...controller.pendingStarts])
      for (const startup of [...controller.startupControllers]) {
        startup.abort(new Error('codex-agent-provider: adapter disposed'))
      }
      const remaining = [...controller.active]
      const results = await Promise.allSettled(remaining.map(entry => entry.requestDispose()))
      await Promise.allSettled(remaining.map(entry => entry.done))
      await Promise.allSettled([...controller.lateDisposals])
      if (results.some(result => result.status === 'rejected')) {
        throw new CodexAgentAdapterError(makeAgentError('cleanup', 'dispose', 'cleanup', 'incomplete'))
      }
    })()
    return controller.disposePromise
  }

  const control = async ({ action, run, runId } = {}) => {
    const decision = decideRunControl({ action, run, runId, capabilities })
    if (!decision.ok) return decision
    if (action === 'cancel') await run.cancel()
    else await run.dispose()
    return { ok: true, action, runId, fallback: 'none' }
  }

  return { provider, dispose, control }
}

export async function createCodexComposition({
  ctx,
  nativeModule,
  nativeConfig = {},
  adapterOptions = {},
  serviceName = 'agentCodex',
  mountNative = true,
} = {}) {
  if (!ctx?.subagents) throw new TypeError('codex-agent-provider: composition requires ctx.subagents')
  const nativeProviderName = nativeConfig.providerName ?? adapterOptions.nativeProviderName ?? 'codex'
  const allowedModes = adapterOptions.allowedPermissionModes ?? DEFAULT_PERMISSION_MODES
  const permissionMode = nativeConfig.permissionMode ?? 'never'
  if (!Array.isArray(allowedModes) || !allowedModes.includes('never') || permissionMode !== 'never' ||
    (adapterOptions.permissionMode !== undefined && adapterOptions.permissionMode !== permissionMode)) {
    throw new Error('codex-agent-provider: permission mode is not allowed')
  }
  if (mountNative && adapterOptions.staticModel !== undefined && adapterOptions.staticModel !== (nativeConfig.model ?? null)) {
    throw new Error('codex-agent-provider: static model conflicts with the registered native configuration')
  }
  const resolvedAdapterOptions = {
    ...adapterOptions,
    subagents: ctx.subagents,
    subprocess: adapterOptions.subprocess ?? ctx.subprocess,
    nativeProviderName,
    staticModel: mountNative ? nativeConfig.model : adapterOptions.staticModel,
    permissionMode,
  }

  let nativeFiber
  if (mountNative) {
    if (typeof ctx.plugin !== 'function') {
      throw new TypeError('codex-agent-provider: ctx.plugin is required to mount the native provider')
    }
    const nativePlugin = typeof nativeModule === 'string'
      ? await import(nativeModule.startsWith('file:') ? nativeModule : pathToFileURL(nativeModule).href)
      : nativeModule
    if (!nativePlugin) throw new TypeError('codex-agent-provider: nativeModule is required when mountNative is true')
    nativeFiber = await ctx.plugin(nativePlugin, { ...nativeConfig, providerName: nativeProviderName })
    const registeredProvider = ctx.subagents.getProvider(nativeProviderName)
    if (!registeredProvider) {
      await nativeFiber.dispose().catch(() => {})
      throw new Error('codex-agent-provider: mounted native provider is unavailable')
    }
    resolvedAdapterOptions.nativeAttestation = {
      provider: registeredProvider,
      permissionMode,
      model: nativeConfig.model ?? null,
    }
  }

  let adapterController
  try {
    adapterController = createCodexAdapter(resolvedAdapterOptions)
  } catch (error) {
    if (nativeFiber) await nativeFiber.dispose().catch(() => {})
    throw error
  }

  let disposed = false
  let disposePromise
  let removeService = null
  const dispose = () => {
    if (disposePromise) return disposePromise
    disposed = true
    disposePromise = (async () => {
      const failures = []
      try {
        await adapterController.dispose()
      } catch {
        failures.push('adapter')
      }
      try {
        if (nativeFiber) await nativeFiber.dispose()
      } catch {
        failures.push('native')
      } finally {
        if (removeService) {
          const remove = removeService
          removeService = null
          try {
            remove()
          } catch {
            failures.push('service')
          }
        }
      }
      if (failures.length > 0) {
        throw new CodexAgentAdapterError(makeAgentError('cleanup', 'dispose', 'cleanup', 'incomplete'))
      }
    })()
    return disposePromise
  }

  const composition = {
    provider: adapterController.provider,
    adapter: adapterController,
    nativeProviderName,
    get disposed() { return disposed },
    dispose,
    async mountCordis() {
      ctx.effect(() => {
        let active = true
        const rawDisposer = ctx.provide(serviceName, adapterController.provider)
        const cleanup = () => {
          if (!active) return
          active = false
          rawDisposer()
        }
        removeService = cleanup
        return cleanup
      }, `${name}: ${serviceName} service`)
      ctx.effect(() => () => dispose(), `${name}: dispose`)
      return composition
    },
  }
  return composition
}

export async function apply(ctx, config = {}) {
  const composition = await createCodexComposition({
    ctx,
    nativeModule: config.nativeModule,
    nativeConfig: config.nativeConfig,
    adapterOptions: config.adapterOptions,
    serviceName: config.serviceName ?? 'agentCodex',
    mountNative: config.mountNative ?? true,
  })
  await composition.mountCordis()
  return composition
}
