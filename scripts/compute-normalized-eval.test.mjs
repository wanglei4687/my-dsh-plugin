import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measureNormalizedEval } from './compute-normalized-eval.mjs'

test('smoke normalized eval: L2 equals cosine on unit vectors with parity and cleanup', async () => {
  const report = await measureNormalizedEval('smoke')
  assert.equal(report.scale, 'smoke')
  assert.equal(report.records, 100)
  assert.equal(report.dimension, 1024)
  assert.equal(report.parity.idsIdentical, true)
  assert.ok(report.parity.maxScoreDiff <= 1e-6, 'score diff ' + report.parity.maxScoreDiff)
  assert.equal(report.parity.returned, 10)
  assert.ok(report.parity.ids[0] === '1')
  // L2 on unit vectors must match cosine scores (cos = 1 - L2/2) within float error.
  assert.ok(report.cosine.wall.samples === 3)
  assert.ok(report.l2.wall.samples === 3)
  assert.ok(Number.isFinite(report.l2.eventLoopP99Ms))
  assert.ok(Number.isFinite(report.reduction.p95Ms))
})

test('normalized eval rejects invalid scales', async () => {
  await assert.rejects(measureNormalizedEval('huge'), /Expected smoke or 100k/)
})
