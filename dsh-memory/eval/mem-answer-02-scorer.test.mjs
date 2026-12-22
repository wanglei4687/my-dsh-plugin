import test from 'node:test'
import assert from 'node:assert/strict'
import { scoreObservation, pairedClusterBootstrap } from './mem-answer-02-scorer.mjs'

test('scores retrieval, exact equality, eligible abstention and explicit negatives', () => {
  const hit = scoreObservation({ returnedIds: ['a', 'top'], success: true, exactValue: 'v', gold: { state: 'answer', answerIds: ['a'], topicalIds: ['top'], exactEligible: true, exactValue: 'v' } })
  assert.equal(hit.answerSlots, 1)
  assert.equal(hit.topicalHit, 1)
  assert.equal(hit.exactCorrect, 1)
  const abstain = scoreObservation({ returnedIds: [], success: true, gold: { state: 'denial', exactEligible: true, exactValue: 'v' } })
  assert.equal(abstain.exactEligible, true)
  assert.equal(abstain.exactCorrect, 0)
  assert.equal(abstain.exactCovered, 0)
  assert.equal(abstain.negativeValueEmission, 0)
  const checkpoint = scoreObservation({ success: true, checkpointRevision: 3, gold: { state: 'answer', answerIds: ['a'], checkpointEligible: true, checkpointRevision: 4 } })
  assert.equal(checkpoint.checkpointAvailable, 1)
  assert.equal(checkpoint.checkpointMatch, 0)
  const absentCheckpoint = scoreObservation({ success: true, gold: { state: 'answer', answerIds: ['a'], checkpointEligible: true, checkpointRevision: 4 } })
  assert.equal(absentCheckpoint.checkpointAvailable, 0)
  assert.equal(absentCheckpoint.checkpointMatch, 0)
})

test('unrelated rejection requires successful complete non-fallback empty result', () => {
  const gold = { state: 'unrelated' }
  assert.equal(scoreObservation({ returnedIds: [], success: true, gold }).unrelatedRejected, 1)
  for (const outcome of [
    { returnedIds: [], success: false },
    { returnedIds: [], success: true, error: true },
    { returnedIds: [], success: true, truncated: true },
    { returnedIds: [], success: true, fallback: true },
    { success: true },
  ]) assert.equal(scoreObservation({ ...outcome, gold }).unrelatedRejected, 0)
})

test('negative emissions and evidence sets distinguish missing from empty', () => {
  const conflict = scoreObservation({ returnedIds: [], success: true, exactValue: 'x', supportingLinks: [], gold: { state: 'conflict', topicalIds: ['t'], supportingLinks: [] } })
  assert.equal(conflict.negativeValueEmission, 1)
  assert.equal(conflict.conflictEmission, 1)
  assert.equal(conflict.supportingSetAccuracy, 1)
  assert.equal(scoreObservation({ gold: { state: 'stale', topicalIds: ['t'], contradictingLinks: [] } }).contradictingSetAccuracy, null)
  assert.equal(scoreObservation({ exactValue: 'old', gold: { state: 'stale', topicalIds: ['t'] } }).staleEmission, 1)
})

test('duplicate and unmapped retrieval IDs fail closed', () => {
  assert.throws(() => scoreObservation({ returnedIds: ['a', 'a'], gold: { state: 'answer', answerIds: ['a'] } }), /duplicate ID/)
  assert.throws(() => scoreObservation({ returnedIds: ['x'], gold: { state: 'answer', answerIds: ['a'] } }, { knownIds: ['a'] }), /unmapped ID/)
})

test('gold state consistency rejects unrelated content and missing topical labels', () => {
  assert.throws(() => scoreObservation({ gold: { state: 'unrelated', topicalIds: ['t'] } }), /unrelated state/)
  assert.throws(() => scoreObservation({ gold: { state: 'conflict' } }), /requires topical IDs/)
  assert.throws(() => scoreObservation({ gold: { state: 'stale', topicalIds: [] } }), /requires topical IDs/)
})

test('cluster bootstrap is reproducible, paired, and rejects sparse or malformed cells', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ cell: 'en-to-en/answer/q0', cluster: `org${i}`, scenario: `s${i}`, q0: 0, candidate: i % 3 }))
  rows.push({ cell: 'en-to-en/answer/q0', cluster: 'org0', scenario: 's0b', q0: 0, candidate: 2 })
  const first = pairedClusterBootstrap(rows)
  assert.deepEqual(first, pairedClusterBootstrap(rows))
  assert.equal(first.status, 'descriptive')
  assert.ok(first.interval[0] < first.interval[1])
  assert.deepEqual(first.interval, [0.5454545454545454, 1.4545454545454546])
  assert.equal(pairedClusterBootstrap(rows.slice(0, 9)).status, 'HOLD')
  assert.throws(() => pairedClusterBootstrap([{ ...rows[0], candidate: Infinity }]), /finite/)
  assert.throws(() => pairedClusterBootstrap([rows[0], { ...rows[1], cell: 'other' }]), /mixed/)
  assert.throws(() => pairedClusterBootstrap([{ ...rows[0], scenario: '' }]), /metadata/)
  assert.throws(() => pairedClusterBootstrap([rows[0], { ...rows[1], scenario: rows[0].scenario }]), /multiple clusters/)
  assert.throws(() => pairedClusterBootstrap([{ ...rows[0], cell: 'bad' }]), /malformed/)
  assert.throws(() => pairedClusterBootstrap(rows.map(row => ({ ...row, cell: 'en-to-en/unrelated/q0', cluster: 'shared' }))), /unique scenario clusters/)
  assert.throws(() => pairedClusterBootstrap(rows.map((row, i) => ({ ...row, q0: i === 0 ? -Number.MAX_VALUE : 0, candidate: i === 0 ? Number.MAX_VALUE : 0 }))), /differences must be finite/)
})
