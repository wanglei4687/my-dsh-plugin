import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compare, loadArchive, render } from './mem-recall-01.mjs'

const archive = loadArchive()
const results = compare(archive)
const { policies } = results.find(row => row.profile === 'qwen3-256')

test('false returns complement rejections and paired losses are counted separately', () => {
  const { Q0, Q4 } = policies
  assert.equal(Q0.metrics.absentRejection.candidate.numerator, 3)
  assert.equal(Q4.metrics.absentRejection.candidate.numerator, 12)
  assert.equal(Q4.byAbsentKind.unrelated.absentRejection.gained, 9)
  assert.equal(Q4.metrics.top1.gained, 4)
  assert.equal(Q4.metrics.top1.lost, 3)
  const table = render([results.find(row => row.profile === 'qwen3-256')])
  assert.ok(table.includes('| 3/60 | 57/60 |'))
  assert.ok(table.includes('| 12/60 (+9/−0) | 48/60 (+0/−9) |'))
  for (const { policies } of results) {
    for (const policy of Object.values(policies)) {
      const counts = Object.values(policy.byAbsentKind)
      assert.equal(counts.reduce((n, group) => n + group.absentQueryCount, 0), policy.absentQueryCount)
      assert.equal(counts.reduce((n, group) => n + group.absentRejection.candidate.numerator, 0),
        policy.metrics.absentRejection.candidate.numerator)
    }
  }
})

test('only explicit decisions switch to Q5, with no absent evidence inferred from the subset', () => {
  const subset = policies['Q5 subset']
  assert.equal(subset.commonQueryCount, 20)
  assert.equal(subset.metrics.absentRejection.candidate.value, null)
  const copy = structuredClone(archive)
  const run = copy.report.runs.find(r => r.profileId === 'qwen3-256' && r.variantId === 'Q5-decision-v1')
  for (const row of run.queries) row.returnedIds = []
  run.queries.reverse()
  const mixed = compare(copy).find(row => row.profile === 'qwen3-256').policies['Q5 + Q0 fallback']
  assert.equal(mixed.commonQueryCount, 180)
  assert.equal(mixed.metrics.top1.lost, 19)
  assert.deepEqual(mixed.metrics.absentRejection, policies.Q0.metrics.absentRejection)
  assert.deepEqual(mixed.metrics.top1.lostQueryIds.sort(), run.queries.filter(q => q.top1).map(q => q.queryId).sort())
})

test('reject incomplete, duplicated, wrong-split or unpinned replay inputs', () => {
  const copy = structuredClone(archive)
  const run = copy.report.runs[0]
  const first = run.queries[0]
  run.queries[0] = run.queries[1]
  assert.throws(() => compare(copy), /duplicate query/)
  run.queries[0] = first
  run.split = 'development'
  assert.throws(() => compare(copy), /heldout/)
  run.split = 'heldout'
  run.profile.modelDigest = 'replacement'
  assert.throws(() => compare(copy), /replacement/)
  run.profile.modelDigest = copy.pin.expectedDigest
  run.queries.pop()
  assert.throws(() => compare(copy), /incomplete query set/)
})

test('committed offline report is reproducible', () => {
  assert.equal(render(results), readFileSync(new URL('./mem-recall-01.md', import.meta.url), 'utf8'))
})
