import { outcomeForErrorCategory } from './classification.js'
import { ERROR_CATEGORIES } from './constants.js'
import { validateAgentCapabilities, validateAgentRun } from './validation.js'

function error(category, operation, field, reason) {
  return {
    category,
    operation,
    retryable: false,
    details: [{ field, reason }],
  }
}

export function classifyCleanup({
  cancelRequested,
  cancelConfirmed,
  disposeCompleted,
  processExitObserved,
} = {}) {
  if (disposeCompleted === false || processExitObserved === false) return 'incomplete'
  const cancellationValid = cancelRequested === true
    ? [true, false, 'unknown'].includes(cancelConfirmed)
    : cancelRequested === false && cancelConfirmed === 'not-applicable'
  if (!cancellationValid) return 'unknown'
  if (cancelRequested === true && cancelConfirmed === false) return 'incomplete'
  if (disposeCompleted !== true || processExitObserved !== true) return 'unknown'
  if (cancelRequested === true && cancelConfirmed !== true) return 'unknown'
  return 'quiescent'
}

export function classifyAgentOutcome({
  cancelled = false,
  deadlineExceeded = false,
  errorCategory = null,
  cleanup = 'unknown',
} = {}) {
  if (cancelled) {
    return { status: 'cancelled', stopReason: 'cancelled', error: error('cancelled', null, 'lifecycle', 'cancelled'), cleanup }
  }
  if (deadlineExceeded) {
    return { status: 'timeout', stopReason: 'deadline', error: error('timeout', null, 'deadlineMs', 'limit-exceeded'), cleanup }
  }
  if (errorCategory !== null) {
    const category = ERROR_CATEGORIES.includes(errorCategory) ? errorCategory : 'unknown'
    const outcome = outcomeForErrorCategory(category)
    return {
      ...outcome,
      error: error(category, null, outcome.status === 'failed' ? 'execution' : 'lifecycle', 'invalid'),
      cleanup,
    }
  }
  if (cleanup !== 'quiescent') {
    return { status: 'failed', stopReason: 'cleanup', error: error('cleanup', 'dispose', 'cleanup', 'incomplete'), cleanup }
  }
  return { status: 'completed', stopReason: 'completed', error: null, cleanup }
}

export function decideRunControl({ action, run, runId, capabilities } = {}) {
  if (action !== 'cancel' && action !== 'dispose') {
    return { ok: false, error: error('invalid-request', null, 'action', 'invalid'), fallback: 'none' }
  }
  const runCheck = validateAgentRun(run)
  if (!runCheck.ok) return { ...runCheck, fallback: 'none' }
  const capabilityCheck = validateAgentCapabilities(capabilities)
  if (!capabilityCheck.ok) return { ...capabilityCheck, fallback: 'none' }
  if (capabilities.providerId !== run.agentId) {
    return { ok: false, error: error('agent-unauthorized', action, 'providerId', 'mismatch'), fallback: 'none' }
  }
  if (run.runId !== runId) {
    return { ok: false, error: error('denied', action, 'runId', 'mismatch'), fallback: 'none' }
  }
  const state = capabilities.operations[action]
  if (state !== 'supported') {
    const category = state === 'denied' ? 'denied' : state === 'unsupported' ? 'unsupported' : 'unknown'
    return { ok: false, error: error(category, action, `operations.${action}`, state), fallback: 'none' }
  }
  return { ok: true, action, runId, fallback: 'none' }
}
