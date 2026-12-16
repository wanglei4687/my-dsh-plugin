import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  aggregateQueryScores,
  measureQuantizeEval,
  parseQuantizeArgs,
  scoreQuery,
} from './compute-quantize-eval.mjs'

const cli = fileURLToPath(new URL('./compute-quantize-eval.mjs', import.meta.url))
const ranking = Array.from({ length: 20 }, (_, i) => i)

test('smoke int8 eval is deterministic, measures metrics/latency/storage, and cleans up', async t => {
  const root = mkdtempSync(join(tmpdir(), 'quantize-eval-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const first = await measureQuantizeEval({ scale: 'smoke', tempRoot: root })
  assert.deepEqual(readdirSync(root), [])
  const second = await measureQuantizeEval({ scale: 'smoke', tempRoot: root })
  assert.deepEqual(readdirSync(root), [])

  assert.equal(first.scale, 'smoke')
  assert.equal(first.records, 200)
  assert.equal(first.dimension, 64)
  assert.equal(first.queries, 8)
  assert.deepEqual(first.kValues, [10, 20])
  assert.equal(first.determinism.digest, second.determinism.digest)
  assert.deepEqual(first.metrics, second.metrics)
  assert.deepEqual(first.perQuery, second.perQuery)
  assert.deepEqual(first.storage, second.storage)

  const metrics = first.metrics
  assert.equal(metrics.queries, 8)
  for (const key of ['recallAt10', 'recallAt20', 'hitAt1', 'falseInclusionAt10', 'falseInclusionAt20', 'orderingFlipRateAt10']) {
    assert.ok(Number.isFinite(metrics[key]) && metrics[key] >= 0 && metrics[key] <= 1, key)
  }
  assert.ok(metrics.meanRankDrift >= 0 && metrics.maxRankDrift <= 19)
  assert.ok(metrics.orderingFlipCount <= metrics.orderingFlipPairs)
  assert.equal(first.perQuery.length, 8)
  for (const row of first.perQuery) {
    assert.equal(row.groundTruthTop20.length, 20)
    assert.equal(row.int8Top20.length, 20)
    assert.equal(row.recallAt10, (10 - row.falseInclusionAt10 * 10) / 10)
  }

  assert.equal(first.latency.fullPrecision.samples, 16)
  assert.equal(first.latency.int8.samples, 16)
  for (const latency of [first.latency.fullPrecision, first.latency.int8]) {
    assert.ok(latency.p50Ms > 0 && latency.p95Ms >= latency.p50Ms)
    assert.ok(Number.isFinite(latency.eventLoopDelayMs.p95Ms))
    assert.ok(Number.isFinite(latency.eventLoopDelayMs.maxMs))
    assert.ok(latency.eventLoopDelayMs.samples > 0)
  }
  assert.ok(Number.isFinite(first.latency.p50Ratio) && first.latency.p50Ratio > 0)

  assert.equal(first.storage.fullPrecision.payloadBytes, 200 * 64 * 4)
  assert.equal(first.storage.int8.payloadBytes, 200 * 64)
  assert.equal(first.storage.ratio, 0.25)
  assert.equal(first.storage.fullPrecision.bytesPerVector, 256)
  assert.equal(first.storage.int8.bytesPerVector, 64)
  assert.ok(first.budget.peakSampledBytes > 0 && first.budget.peakSampledBytes <= first.budget.diskBytes)
  assert.ok(first.budget.elapsedMs <= first.budget.timeMs)

  const otherSeed = await measureQuantizeEval({ scale: 'smoke', seed: 43, tempRoot: root })
  assert.notEqual(otherSeed.determinism.digest, first.determinism.digest)
  assert.deepEqual(readdirSync(root), [])
})

test('ranking scores compute recall, hit, drift, flips, and aggregation', () => {
  const perfect = scoreQuery(ranking, ranking)
  assert.equal(perfect.recallAt10, 1)
  assert.equal(perfect.recallAt20, 1)
  assert.equal(perfect.hitAt1, 1)
  assert.equal(perfect.meanRankDrift, 0)
  assert.equal(perfect.maxRankDrift, 0)
  assert.equal(perfect.orderingFlipCount, 0)
  assert.equal(perfect.orderingFlipPairs, 45)
  assert.equal(perfect.falseInclusionAt10, 0)
  assert.equal(perfect.orderingFlipRateAt10, undefined)

  const swapped = [...ranking]
  swapped[0] = 1
  swapped[1] = 0
  const swap = scoreQuery(ranking, swapped)
  assert.equal(swap.recallAt10, 1)
  assert.equal(swap.hitAt1, 0)
  assert.equal(swap.meanRankDrift, 0.1)
  assert.equal(swap.maxRankDrift, 1)
  assert.equal(swap.orderingFlipCount, 1)
  assert.equal(swap.orderingFlipPairs, 45)

  const partial = ranking.slice(0, 5).concat(Array.from({ length: 15 }, (_, i) => 100 + i))
  const miss = scoreQuery(ranking, partial)
  assert.equal(miss.recallAt10, 0.5)
  assert.equal(miss.recallAt20, 0.25)
  assert.equal(miss.falseInclusionAt10, 0.5)
  assert.equal(miss.falseInclusionAt20, 0.75)
  assert.equal(miss.hitAt1, 1)
  assert.equal(miss.orderingFlipCount, 0)
  assert.equal(miss.orderingFlipPairs, 10)
  assert.equal(miss.meanRankDrift, 0)

  const aggregated = aggregateQueryScores([perfect, swap, miss])
  assert.equal(aggregated.queries, 3)
  assert.ok(Math.abs(aggregated.recallAt10 - 2.5 / 3) < 1e-12)
  assert.ok(Math.abs(aggregated.recallAt20 - 2.25 / 3) < 1e-12)
  assert.ok(Math.abs(aggregated.hitAt1 - 2 / 3) < 1e-12)
  assert.equal(aggregated.orderingFlipCount, 1)
  assert.equal(aggregated.orderingFlipPairs, 100)
  assert.equal(aggregated.orderingFlipRateAt10, 0.01)
  assert.equal(aggregated.maxRankDrift, 1)

  assert.throws(() => scoreQuery([1, 2], [1, 2]), /top-20/)
  assert.throws(() => aggregateQueryScores([]), /No query scores/)
})

test('argument validation rejects bad options and budget failures clean temp files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'quantize-eval-budget-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  await assert.rejects(measureQuantizeEval('huge'), /Expected scale smoke, moderate or large/)
  await assert.rejects(measureQuantizeEval(null), /Expected options object/)
  await assert.rejects(measureQuantizeEval({ scale: 'smoke', unknown: 1 }), /Unknown option/)
  const invalid = [
    [{ seed: -1 }, /seed must be a uint32/],
    [{ seed: 1.5 }, /seed must be a uint32/],
    [{ seed: 0x1_0000_0000 }, /seed must be a uint32/],
    [{ queries: 0 }, /queries must be an integer/],
    [{ queries: 1.5 }, /queries must be an integer/],
    [{ warmup: 101 }, /warmup must be an integer/],
    [{ iterations: 0 }, /iterations must be an integer/],
    [{ iterations: 1.5 }, /iterations must be an integer/],
    [{ diskBudgetBytes: 0 }, /diskBudgetBytes must be a positive safe integer/],
    [{ diskBudgetBytes: 1.5 }, /diskBudgetBytes must be a positive safe integer/],
    [{ timeBudgetMs: 0 }, /timeBudgetMs must be a positive finite number/],
    [{ timeBudgetMs: Number.POSITIVE_INFINITY }, /timeBudgetMs must be a positive finite number/],
    [{ tempRoot: '' }, /tempRoot must be a non-empty path/],
  ]
  for (const [override, pattern] of invalid) {
    await assert.rejects(measureQuantizeEval({ scale: 'smoke', tempRoot: root, ...override }), pattern)
  }
  assert.deepEqual(readdirSync(root), [])

  await assert.rejects(
    measureQuantizeEval({ scale: 'smoke', tempRoot: root, diskBudgetBytes: 1024 }),
    /exceeded disk budget/,
  )
  assert.deepEqual(readdirSync(root), [])

  await assert.rejects(
    measureQuantizeEval({ scale: 'smoke', tempRoot: root, timeBudgetMs: 1e-6 }),
    /exceeded time budget/,
  )
  assert.deepEqual(readdirSync(root), [])

  await assert.rejects(
    measureQuantizeEval({ scale: 'smoke', tempRoot: root, diskBudgetBytes: 2 ** 52 }),
    /Insufficient temporary disk space/,
  )
  assert.deepEqual(readdirSync(root), [])
})

test('CLI validates arguments and a smoke run removes its temporary directory', t => {
  const root = mkdtempSync(join(tmpdir(), 'quantize-eval-cli-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  for (const args of [
    ['--scale', 'huge'], ['--seed', '-1'], ['--seed', 'x'], ['--seed', '4294967296'],
    ['--scale'], ['--bogus'], ['positional'], ['--scale', 'smoke', '--scale', 'smoke'],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, /Usage:/)
  }
  assert.throws(() => parseQuantizeArgs(['--seed']), /Missing value/)
  assert.deepEqual(parseQuantizeArgs([]), {})

  const tmp = join(root, 'tmp')
  mkdirSync(tmp)
  const result = spawnSync(process.execPath, [cli, '--scale', 'smoke', '--seed', '7'], {
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(tmp), [])
  assert.ok(!result.stdout.includes(tmp))
  const report = JSON.parse(result.stdout)
  assert.equal(report.scale, 'smoke')
  assert.equal(report.seed, 7)
  assert.equal(report.records, 200)
  assert.equal(report.dimension, 64)
})
