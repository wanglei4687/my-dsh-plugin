import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  ERROR_CATEGORIES,
  classifyAgentOutcome,
  classifyCleanup,
  createContractFixtures,
  decideRunControl,
  normalizeCost,
  normalizeUsage,
  validateAgentResult,
} from '../contracts/index.js'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function cancellationError(category) {
  return { category, operation: null, retryable: false, details: [] }
}

test('cleanup is quiescent only after disposal, exit and applicable cancellation succeed', () => {
  assert.equal(classifyCleanup({ cancelRequested: false, cancelConfirmed: 'not-applicable', disposeCompleted: true, processExitObserved: true }), 'quiescent')
  assert.equal(classifyCleanup({ cancelRequested: true, cancelConfirmed: false, disposeCompleted: true, processExitObserved: true }), 'incomplete')
  assert.equal(classifyCleanup({ cancelRequested: true, cancelConfirmed: true, disposeCompleted: true }), 'unknown')
  assert.equal(classifyCleanup({ cancelRequested: false, cancelConfirmed: true, disposeCompleted: true, processExitObserved: true }), 'unknown')
})

test('cancellation and deadline have stable neutral classifications', () => {
  const cancelled = classifyAgentOutcome({ cancelled: true, deadlineExceeded: true, cleanup: 'incomplete' })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.error.category, 'cancelled')
  assert.equal(cancelled.cleanup, 'incomplete')
  const timeout = classifyAgentOutcome({ deadlineExceeded: true, cleanup: 'quiescent' })
  assert.equal(timeout.status, 'timeout')
  assert.equal(timeout.stopReason, 'deadline')
  assert.equal(timeout.error.category, 'timeout')
})

test('incomplete or unknown cleanup prevents an ordinary successful outcome', () => {
  for (const cleanup of ['incomplete', 'unknown']) {
    const outcome = classifyAgentOutcome({ cleanup })
    assert.equal(outcome.status, 'failed')
    assert.equal(outcome.stopReason, 'cleanup')
    assert.equal(outcome.error.category, 'cleanup')
  }
  assert.equal(classifyAgentOutcome({ cleanup: 'quiescent' }).status, 'completed')
})

test('provider failure taxonomy is retained and unknown classes stay unknown', () => {
  assert.equal(classifyAgentOutcome({ errorCategory: 'transport', cleanup: 'quiescent' }).error.category, 'transport')
  assert.equal(classifyAgentOutcome({ errorCategory: 'not-a-class', cleanup: 'quiescent' }).error.category, 'unknown')
})

test('completed results cannot claim non-successful cleanup', () => {
  for (const cleanup of ['incomplete', 'unknown']) {
    const fixture = createContractFixtures()
    fixture.result.cleanup = cleanup
    const checked = validateAgentResult(fixture.result)
    assert.equal(checked.ok, false)
    assert.equal(checked.error.details[0].field, 'cleanup')
  }
  const fixture = createContractFixtures()
  fixture.result.status = 'cancelled'
  fixture.result.stopReason = 'cancelled'
  fixture.result.cleanup = 'incomplete'
  fixture.result.error = cancellationError('cancelled')
  assert.equal(validateAgentResult(fixture.result).ok, true)
})

test('cancel and dispose address only the exact accepted run', () => {
  const fixture = createContractFixtures()
  assert.equal(decideRunControl({ action: 'cancel', run: fixture.run, runId: 'run-1', capabilities: fixture.capabilities }).ok, true)
  const wrong = decideRunControl({ action: 'cancel', run: fixture.run, runId: 'run-2', capabilities: fixture.capabilities })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.error.category, 'denied')
  assert.equal(wrong.fallback, 'none')
})

test('unsupported cancel and dispose do not fall back', () => {
  for (const action of ['cancel', 'dispose']) {
    const fixture = createContractFixtures()
    fixture.capabilities.operations[action] = 'unsupported'
    const result = decideRunControl({ action, run: fixture.run, runId: 'run-1', capabilities: fixture.capabilities })
    assert.equal(result.ok, false)
    assert.equal(result.error.category, 'unsupported')
    assert.equal(result.fallback, 'none')
  }
})

test('duplicate usage source identity counts once without changing unknown to zero', () => {
  const fixture = createContractFixtures()
  const usage = clone(fixture.usage)
  usage.sources.push(clone(usage.sources[0]))
  const result = normalizeUsage(usage)
  assert.equal(result.ok, true)
  assert.equal(result.value.sources.length, 1)
  assert.equal(result.value.sources[0].inputTokens, null)
  assert.equal(result.value.sources[0].inputTokens === 0, false)
  assert.equal(result.value.coverage, 'unknown')
})

test('conflicting duplicate usage observations fail closed', () => {
  const fixture = createContractFixtures()
  const usage = clone(fixture.usage)
  usage.sources[0].inputTokens = 10
  usage.coverage = 'partial'
  usage.sources.push({ ...clone(usage.sources[0]), inputTokens: 11 })
  const result = normalizeUsage(usage)
  assert.equal(result.ok, false)
  assert.equal(result.error.category, 'invalid-result')
})

test('parent, child and provider source identities remain distinct', () => {
  const fixture = createContractFixtures()
  const entry = clone(fixture.usage.sources[0])
  entry.inputTokens = 5
  const usage = { coverage: 'full', sources: [
    entry,
    { ...clone(entry), source: { ...entry.source, kind: 'parent-model-attempt' } },
    { ...clone(entry), source: { ...entry.source, kind: 'provider-billing' } },
  ] }
  const result = normalizeUsage(usage)
  assert.equal(result.ok, true)
  assert.equal(result.value.sources.length, 3)
})

test('duplicate cost source and currency counts once', () => {
  const fixture = createContractFixtures()
  const entry = {
    source: { kind: 'provider-billing', providerId: 'agent-1', attemptId: 'bill-1' },
    currency: 'USD', amount: '0.125',
  }
  const result = normalizeCost({ coverage: 'full', sources: [entry, clone(entry)] })
  assert.equal(result.ok, true)
  assert.equal(result.value.sources.length, 1)
  assert.equal(result.value.sources[0].amount, '0.125')
})

test('different currencies remain separate and conflicting duplicates fail', () => {
  const entry = {
    source: { kind: 'provider-billing', providerId: 'agent-1', attemptId: 'bill-1' },
    currency: 'USD', amount: '0.125',
  }
  const result = normalizeCost({ coverage: 'full', sources: [entry, { ...clone(entry), currency: 'EUR' }] })
  assert.equal(result.ok, true)
  assert.equal(result.value.sources.length, 2)
  assert.deepEqual(new Set(result.value.sources.map(item => item.currency)), new Set(['USD', 'EUR']))
  const conflict = normalizeCost({ coverage: 'full', sources: [entry, { ...clone(entry), amount: '0.126' }] })
  assert.equal(conflict.ok, false)
})

test('unknown cost values remain null and are never defaulted to zero', () => {
  const fixture = createContractFixtures()
  const result = normalizeCost(fixture.cost)
  assert.equal(result.ok, true)
  assert.equal(result.value.sources[0].amount, null)
  assert.equal(result.value.sources[0].currency, null)
  assert.equal(JSON.stringify(result.value).includes('"0"'), false)
})


test('measurement source item limits are enforced before deduplication', () => {
  const fixture = createContractFixtures()
  const entry = clone(fixture.usage.sources[0])
  const usage = {
    coverage: 'unknown',
    sources: Array.from({ length: 129 }, (_, index) => ({
      ...clone(entry), source: { ...entry.source, attemptId: `attempt-${index}` },
    })),
  }
  const result = normalizeUsage(usage)
  assert.equal(result.ok, false)
  assert.equal(result.error.category, 'invalid-result')
})


test('every classified error category produces a validator-consistent result', () => {
  for (const category of ERROR_CATEGORIES) {
    const fixture = createContractFixtures()
    const outcome = classifyAgentOutcome({ errorCategory: category, cleanup: 'quiescent' })
    Object.assign(fixture.result, outcome)
    assert.equal(validateAgentResult(fixture.result).ok, true, category)
  }
  const fixture = createContractFixtures()
  Object.assign(fixture.result, classifyAgentOutcome({ cleanup: 'quiescent' }))
  assert.equal(validateAgentResult(fixture.result).ok, true)
})
