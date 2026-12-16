import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_THRESHOLDS,
  ELIGIBLE_SCALES,
  evaluateRecallAdmission,
  parseRecallArgs,
  runRecallProtocol,
} from './compute-recall-eval.mjs'

const cli = fileURLToPath(new URL('./compute-recall-eval.mjs', import.meta.url))

function passingReport(overrides = {}) {
  return {
    scale: overrides.scale ?? 'moderate',
    metrics: {
      recallAt10: 0.98,
      recallAt20: 0.98,
      hitAt1: 0.9,
      meanRankDrift: 0.5,
      maxRankDrift: 3,
      falseInclusionAt10: 0.02,
      falseInclusionAt20: 0.02,
      orderingFlipRateAt10: 0.02,
      ...(overrides.metrics ?? {}),
    },
    latency: { p50Ratio: 0.8, ...(overrides.latency ?? {}) },
    storage: { ratio: 0.25, ...(overrides.storage ?? {}) },
  }
}

test('protocol default thresholds are the documented concrete values', () => {
  assert.deepEqual(DEFAULT_THRESHOLDS, {
    minRecallAt10: 0.95,
    minRecallAt20: 0.95,
    minHitAt1: 0.85,
    maxMeanRankDrift: 1.0,
    maxMaxRankDrift: 5,
    maxFalseInclusionAt10: 0.05,
    maxFalseInclusionAt20: 0.05,
    maxOrderingFlipRateAt10: 0.10,
    maxInt8P50LatencyRatio: 1.0,
    maxInt8StorageRatio: 0.30,
    requireReproducible: true,
  })
  assert.equal(Object.isFrozen(DEFAULT_THRESHOLDS), true)
  assert.deepEqual(ELIGIBLE_SCALES, ['moderate', 'large'])
})

test('admission checks enforce each threshold at its boundary', () => {
  const base = evaluateRecallAdmission(passingReport(), { reproducible: true })
  assert.equal(base.admitted, true)
  assert.deepEqual(base.failures, [])
  assert.equal(base.checks.length, 12)
  assert.deepEqual(base.checks.map(check => check.name), [
    'recallAt10', 'recallAt20', 'hitAt1', 'meanRankDrift', 'maxRankDrift',
    'falseInclusionAt10', 'falseInclusionAt20', 'orderingFlipRateAt10',
    'int8P50LatencyRatio', 'int8StorageRatio', 'scaleEligible', 'reproducible',
  ])
  assert.ok(base.checks.every(check => check.pass === true))

  const boundaries = [
    ['recallAt10', 0.95, 0.949999],
    ['recallAt20', 0.95, 0.949999],
    ['hitAt1', 0.85, 0.849999],
    ['meanRankDrift', 1.0, 1.000001],
    ['maxRankDrift', 5, 5.000001],
    ['falseInclusionAt10', 0.05, 0.050001],
    ['falseInclusionAt20', 0.05, 0.050001],
    ['orderingFlipRateAt10', 0.10, 0.100001],
  ]
  for (const [metric, passing, failing] of boundaries) {
    const atBoundary = evaluateRecallAdmission(passingReport({ metrics: { [metric]: passing } }), { reproducible: true })
    assert.equal(atBoundary.admitted, true, metric + ' should pass at boundary')
    const over = evaluateRecallAdmission(passingReport({ metrics: { [metric]: failing } }), { reproducible: true })
    assert.equal(over.admitted, false, metric + ' should fail beyond boundary')
    assert.deepEqual(over.failures, [metric])
  }

  const latencyAtBoundary = evaluateRecallAdmission(passingReport({ latency: { p50Ratio: 1.0 } }), { reproducible: true })
  assert.equal(latencyAtBoundary.admitted, true)
  const latencyOver = evaluateRecallAdmission(passingReport({ latency: { p50Ratio: 1.000001 } }), { reproducible: true })
  assert.deepEqual(latencyOver.failures, ['int8P50LatencyRatio'])

  const storageAtBoundary = evaluateRecallAdmission(passingReport({ storage: { ratio: 0.30 } }), { reproducible: true })
  assert.equal(storageAtBoundary.admitted, true)
  const storageOver = evaluateRecallAdmission(passingReport({ storage: { ratio: 0.300001 } }), { reproducible: true })
  assert.deepEqual(storageOver.failures, ['int8StorageRatio'])

  const noDrift = evaluateRecallAdmission(passingReport({ metrics: { meanRankDrift: null } }), { reproducible: true })
  assert.equal(noDrift.admitted, false)
  assert.ok(noDrift.failures.includes('meanRankDrift'))

  const smoke = evaluateRecallAdmission(passingReport({ scale: 'smoke' }), { reproducible: true })
  assert.equal(smoke.admitted, false)
  assert.deepEqual(smoke.failures, ['scaleEligible'])
  const large = evaluateRecallAdmission(passingReport({ scale: 'large' }), { reproducible: true })
  assert.equal(large.admitted, true)

  const notReproducible = evaluateRecallAdmission(passingReport(), { reproducible: false })
  assert.equal(notReproducible.admitted, false)
  assert.deepEqual(notReproducible.failures, ['reproducible'])
  const noReproGate = evaluateRecallAdmission(passingReport(), {
    reproducible: false,
    thresholds: { ...DEFAULT_THRESHOLDS, requireReproducible: false },
  })
  assert.equal(noReproGate.admitted, true)
  assert.ok(!noReproGate.checks.some(check => check.name === 'reproducible'))
})

test('protocol runs the same seed twice, compares digests, and cleans its temp root', async t => {
  const root = mkdtempSync(join(tmpdir(), 'recall-eval-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const result = await runRecallProtocol({ scale: 'smoke', seed: 7, tempRoot: root })
  assert.deepEqual(readdirSync(root), [])
  assert.equal(result.protocol, 'int8-recall-quality-admission-v1')
  assert.equal(result.scale, 'smoke')
  assert.equal(result.seed, 7)
  assert.equal(result.runs.length, 2)
  assert.equal(result.reproducibility.runs, 2)
  assert.equal(result.reproducibility.identical, true)
  assert.equal(result.reproducibility.digests.length, 2)
  assert.equal(result.reproducibility.digests[0], result.runs[0].determinism.digest)
  assert.equal(result.reproducibility.digests[0], result.reproducibility.digests[1])
  assert.deepEqual(result.runs[0].metrics, result.runs[1].metrics)
  assert.equal(result.checks.find(check => check.name === 'reproducible').pass, true)
  assert.equal(result.checks.find(check => check.name === 'scaleEligible').pass, false)
  assert.equal(result.admitted, result.failures.length === 0)
  assert.equal(result.admitted, false)
  assert.ok(result.failures.includes('scaleEligible'))
  assert.equal(result.budgets.diskBytes, 2 * 1024 ** 3)
  assert.equal(result.budgets.timeMs, 480000)
})

test('protocol argument validation, CLI usage errors, smoke run, and --enforce exit code', async t => {
  const root = mkdtempSync(join(tmpdir(), 'recall-eval-cli-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const tmp = join(root, 'tmp')
  mkdirSync(tmp)
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }

  for (const args of [
    ['--scale', 'huge'], ['--seed', '-1'], ['--seed', 'x'], ['--seed', '4294967296'],
    ['--scale'], ['--bogus'], ['positional'], ['--enforce', '--enforce'],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, /Usage:/)
  }
  assert.throws(() => parseRecallArgs(['--scale']), /Missing value/)
  assert.deepEqual(parseRecallArgs(['--scale', 'moderate', '--seed', '3', '--enforce']), {
    scale: 'moderate', seed: 3, enforce: true,
  })

  const smoke = spawnSync(process.execPath, [cli, '--scale', 'smoke', '--seed', '7'], { encoding: 'utf8', env })
  assert.equal(smoke.status, 0, smoke.stderr)
  assert.deepEqual(readdirSync(tmp), [])
  const report = JSON.parse(smoke.stdout)
  assert.equal(report.scale, 'smoke')
  assert.equal(report.reproducibility.identical, true)
  assert.equal(report.admitted, false)
  assert.ok(report.failures.includes('scaleEligible'))

  const enforced = spawnSync(process.execPath, [cli, '--scale', 'smoke', '--seed', '7', '--enforce'], { encoding: 'utf8', env })
  assert.equal(enforced.status, 1)
  assert.equal(JSON.parse(enforced.stdout).admitted, false)
  assert.deepEqual(readdirSync(tmp), [])

  const rejectedScale = await runRecallProtocol({ scale: 'huge' }).catch(error => error)
  assert.match(rejectedScale.message, /Expected scale/)
  const rejectedSeed = await runRecallProtocol({ scale: 'smoke', seed: -1 }).catch(error => error)
  assert.match(rejectedSeed.message, /seed must be a uint32/)
})
