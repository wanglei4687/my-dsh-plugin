import assert from 'node:assert/strict'
import test from 'node:test'
import { createCapture } from '../capture.js'
import { projectPromptMetadata } from './helpers/prompt-metadata.js'

const requested = { provider: 'synthetic', model: 'requested' }
const selected = { provider: 'synthetic', model: 'selected' }
const actual = { provider: 'synthetic', model: 'reported' }
const versions = { task: 'read-only-diff-review', registry: 'registry-v1',
  template: 'en-v1', profile: 'profile-v1', override: null, contract: 'review-v1' }
const baseline = { ...versions, template: null, profile: null }
const scope = { owner: 'owner-a', profile: 'profile-a', sid: 'session-a', version: 4 }
const grant = { kind: 'owner', allowed: true, scope }
const charge = { amount: 0, currency: 'USD', source: 'provider' }
const metadata = (seq, value = { ...versions, reason: 'profile', selected }) => ({ seq, value, scope, owned: true })
const attempt = (seq, patch = {}) => ({ seq, scope, owned: true, kind: 'model', patch })
const project = config => projectPromptMetadata({
  scope, admitted: grant, current: grant, catalog: { versions: [versions, baseline], endpoints: [requested, selected, actual] },
  attempts: [], metadata: [], ...config,
})

test('actual Session capture supplies the attempt outcome and provider charge evidence', () => {
  const captured = []
  const capture = createCapture(row => captured.push(row), { invalid: 0, unknown: 0 })
  const session = { id: scope.sid, header: { version: scope.version }, isOwnSeq: seq => seq !== 6 }
  function emit(seq, type, data) {
    capture.event(session, { seq, type, time: 1700000000000 + seq, data })
  }
  emit(1, 'request/header', { header: { config: requested } })
  emit(2, 'assistant/attempt', { turn: 1, step: 1, interrupted: true })
  const message = { turn: 1, step: 1, message: { source: actual, content: ['PRIVATE_CANARY'] },
    usage: { cost: { amount: 0, currency: 'USD' } } }
  emit(3, 'assistant/message', message)
  emit(3, 'assistant/message', message)
  emit(6, 'assistant/message', message)
  const attempts = captured.filter(row => row.kind === 'model').map(row => ({
    seq: Number(row.seq), kind: row.kind, patch: row.patch, owned: true,
    scope: { ...scope, sid: row.sid, version: row.version },
  }))
  const report = project({ attempts, metadata: [metadata(3)] })
  assert.deepEqual(report.rows, [
    { seq: 2, state: 'missing', version: null, requested, actual: null, outcome: 'aborted', cost: 'unpriced' },
    { seq: 3, state: 'captured', version: { ...versions, reason: 'profile', selected },
      requested, actual, outcome: 'completed', cost: 'priced' },
  ])
  assert.deepEqual(report.coverage, { eligible: 2, captured: 1, missing: 1, conflict: 0,
    attemptDuplicates: 0, metadataDuplicates: 0, unlinked: 0, invalidMetadata: 0, priced: 1, unpriced: 1, costConflict: 0 })
  assert.equal(JSON.stringify(report).includes('PRIVATE_CANARY'), false)
})

test('scope and owner are rechecked before reading any evidence', () => {
  for (const current of [undefined, { ...grant, kind: 'guest' }, { ...grant, allowed: false },
    { ...grant, scope: { ...scope, version: 5 } }, { ...grant, scope: { ...scope, owner: 'owner-b' } }]) {
    const poison = new Proxy([], { get() { assert.fail('denied request read evidence') } })
    assert.deepEqual(project({ current, attempts: poison }), { decision: 'deny' })
  }
  assert.deepEqual(project({ admitted: undefined }), { decision: 'deny' })
})

test('session, version, profile and ownership must match before correlation', () => {
  const variants = [{ profile: 'profile-b' }, { sid: 'session-b' }, { owner: 'owner-b' }, { version: 9 }]
  const report = project({
    attempts: [attempt(3), ...variants.map(v => ({ ...attempt(3, { cost: charge }), scope: { ...scope, ...v } })),
      { ...attempt(3, { cost: charge }), owned: false }, { ...attempt(8), kind: 'retry' }],
    metadata: [...variants.map(v => ({ ...metadata(3), scope: { ...scope, ...v } })),
      { ...metadata(3), owned: false }, metadata(8), metadata(9)],
  })
  assert.equal(report.rows.length, 1)
  assert.deepEqual([report.coverage.missing, report.coverage.unlinked, report.coverage.priced], [1, 2, 0])
})

test('duplicate records count once and conflicting records remain order independent', () => {
  const a = attempt(3, { cost: charge })
  const b = attempt(3, { cost: { ...charge, amount: 1 } })
  const other = attempt(4, { cost: charge })
  const meta = metadata(3)
  const fallback = metadata(4, { ...baseline, reason: 'budget', selected: null })
  const variant = metadata(4)
  const attempts = [a, b, b, other, other]
  const evidence = [meta, meta, fallback, variant, variant]
  const result = project({ attempts, metadata: evidence })
  assert.deepEqual(result, project({ attempts: [...attempts].reverse(), metadata: [...evidence].reverse() }))
  assert.deepEqual(result.coverage, { eligible: 2, captured: 0, missing: 0, conflict: 2,
    attemptDuplicates: 2, metadataDuplicates: 2, unlinked: 0, invalidMetadata: 0, priced: 1, unpriced: 0, costConflict: 1 })
  assert.equal(result.rows[1].cost, 'priced')
  assert.equal(result.rows[1].version, null)
})

test('metadata uses approved tuples only and carries no raw content or inferred endpoint', () => {
  const good = { ...versions, reason: 'profile', selected }
  const canary = 'PRIVATE_CANARY'
  const bad = [
    { ...good, prompt: canary },
    { ...good, template: canary },
    { ...good, selected: { ...selected, raw: canary } },
    { ...good, selected: { provider: 'synthetic', model: canary } },
    { ...good, reason: canary },
    { ...good, reason: 'override' },
  ]
  for (const value of bad) {
    const report = project({
      attempts: [attempt(3, { requested, reported: { provider: 'synthetic', model: canary },
        response: canary, cost: { ...charge, source: 'routing-decision' } })],
      metadata: [metadata(3, value), metadata(3, value)],
    })
    assert.deepEqual(report.rows[0], {
      seq: 3, state: 'missing', version: null, requested, actual: null, outcome: 'unknown', cost: 'unpriced',
    })
    assert.equal(JSON.stringify(report).includes(canary), false)
    assert.equal(report.coverage.invalidMetadata, 2)
    assert.equal(report.coverage.metadataDuplicates, 0)
  }
  const report = project({ attempts: [attempt(3)], metadata: [metadata(3, { ...baseline, reason: 'budget', selected: null })] })
  assert.equal(report.rows[0].version.selected, null)
})

test('oversized and invalid inputs return unavailable without a partial projection', () => {
  assert.deepEqual(project({ attempts: Array(257).fill(attempt(1)) }), { decision: 'unavailable' })
  assert.deepEqual(project({ metadata: Array(257).fill(metadata(1)) }), { decision: 'unavailable' })
  assert.deepEqual(project({ catalog: { versions: [{ ...versions, profile: null, override: 'orphan' }],
    endpoints: [] } }), { decision: 'unavailable' })
  assert.deepEqual(project({ catalog: { versions: Array(1), endpoints: [] } }), { decision: 'unavailable' })
})
