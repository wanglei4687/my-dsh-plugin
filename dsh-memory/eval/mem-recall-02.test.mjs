import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseFloor, measure } from './mem-recall-02.mjs'

const rank = (...returnedIds) => ({ returnedIds })
const row = (queryId, direction, relevantIds, primary, strict) => ({
  queryId, direction, memoryType: 'fact', relevantIds, answerIds: relevantIds,
  absentKind: relevantIds.length ? null : 'unrelated', primary, strict,
})
const positive = row('positive', 'en-to-en', ['answer'], rank('answer'), {
  0.3: rank('answer'), 0.4: rank('answer'), 0.6: rank(),
})
const absent = row('absent', 'en-to-en', [], rank('distractor'), {
  0.3: rank(), 0.4: rank(), 0.6: rank(),
})

test('development calibration picks the lowest equally effective eligible floor', () => {
  const result = chooseFloor([positive, absent], [0.6, 0.4, 0.3])
  assert.equal(result.floor, 0.3)
  assert.equal(result.diagnostics.find(x => x.floor === 0.6).eligible, false)
  assert.equal(chooseFloor([positive, absent], [0.6]).floor, null)
  assert.equal(chooseFloor([positive], [0.3]).floor, null)
})

test('a gain in one direction does not hide a loss in another', () => {
  const gained = row('gained', 'zh-to-zh', ['target'], rank(), { 0.6: rank('target') })
  const result = measure([positive, gained, absent], 0.6)
  assert.equal(result.overall.top1.before, result.overall.top1.after)
  assert.equal(result.byDirection['en-to-en'].top1.lost, 1)
  assert.equal(result.eligible, false)
})

test('held-out scoring uses the locked floor or the unchanged control', () => {
  const locked = chooseFloor([positive, absent], [0.3, 0.4])
  const observed = row('heldout', 'en-to-en', ['answer'], rank('answer'), {
    0.3: rank(), 0.4: rank('answer'),
  })
  assert.equal(measure([observed], locked.floor).overall.top1.lost, 1)
  assert.equal(measure([observed], null).overall.top1.lost, 0)
  assert.throws(() => measure([observed], 0.6), /Missing ranking/)
})
