import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { measureComputeAsyncEval } from './compute-async-eval.mjs'

const cli = fileURLToPath(new URL('./compute-async-eval.mjs', import.meta.url))

test('smoke async eval proves parity, responsiveness, cancellation, freshness, no-write and cleanup', async t => {
  const report = await measureComputeAsyncEval('smoke')

  await t.test('smoke shape, captured single-evaluation SQL and budgets', () => {
    assert.equal(report.scale, 'smoke')
    assert.equal(report.records, 10_000)
    assert.equal(report.dimension, 128)
    assert.equal(report.seed, 1)
    assert.equal(report.query, 'alpha')
    assert.equal(report.limit, 10)
    assert.equal(report.minScore, 0)
    assert.equal(report.config.warmup, 2)
    assert.equal(report.config.iterations, 15)
    assert.equal(report.capturedQuery.argCount, 6)
    assert.equal((report.capturedQuery.sql.match(/vec_distance_cosine\(/g) ?? []).length, 1)
    assert.ok(report.capturedQuery.sql.includes('WITH scored AS MATERIALIZED'))
    assert.equal(report.capturedQuery.args[0].type, 'blob')
    assert.equal(report.capturedQuery.args[0].bytes, report.dimension * 4)
    assert.equal(report.capturedQuery.args.at(-2), 0)
    assert.equal(report.capturedQuery.args.at(-1), 10)
    assert.equal(report.capturedQuery.syncBaselineUsesCapturedSqlAndArgs, true)
    assert.equal(report.capturedQuery.workerUsesCapturedSqlAndArgs, true)
    assert.ok(report.peakSampledBytes > 0 && report.peakSampledBytes < report.budget.diskBytes)
    assert.ok(report.fileBytes['fixture.db'] > 0)
    assert.ok(report.elapsedMs < report.budget.timeMs)
  })

  await t.test('worker top-K ids and scores match sync store.search', () => {
    const sync = report.syncBaseline
    const async = report.async
    assert.equal(sync.wall.samples, report.config.iterations)
    assert.equal(async.wall.samples, report.config.iterations)
    assert.equal(sync.ids.length, 10)
    assert.equal(new Set(sync.ids).size, 10)
    assert.equal(sync.ids[0], '1')
    assert.equal(async.ids[0], '1')
    assert.deepEqual(async.ids, sync.ids)
    assert.deepEqual(async.parity, { idsIdentical: true, scoresIdentical: true, rowDigestIdentical: true })
    assert.equal(async.worker.reused, true)
    assert.equal(async.worker.concurrency, 1)
    assert.ok(async.worker.startupMs > 0)
    for (const timing of [sync.wall, async.wall, sync.eventLoopDelayMs, async.eventLoopDelayMs]) {
      for (const key of ['p50Ms', 'p95Ms', 'p99Ms']) assert.ok(Number.isFinite(timing[key]) && timing[key] >= 0, key)
    }
    for (const key of ['p50Ms', 'p95Ms', 'p99Ms']) assert.ok(Number.isFinite(async.overheadMs[key]), key)
  })

  await t.test('main event-loop P99 during worker offload is below the sync baseline', () => {
    const syncP99 = report.syncBaseline.eventLoopDelayMs.p99Ms
    const asyncP99 = report.async.eventLoopDelayMs.p99Ms
    assert.ok(asyncP99 < syncP99, `worker P99 ${asyncP99}ms must be below sync P99 ${syncP99}ms`)
    assert.equal(report.eventLoopComparison.offloadKeptMainLoopResponsive, true)
    assert.ok(report.eventLoopComparison.p99ReducedByMs > 0)
    assert.ok(report.async.eventLoopDelayMs.samples > 0)
    assert.ok(report.syncBaseline.eventLoopDelayMs.samples > 0)
  })

  await t.test('terminating an in-flight worker leaves integrity ok and the main loop recovered', () => {
    const cancellation = report.cancellation
    assert.equal(cancellation.started, true)
    assert.equal(cancellation.terminatedBeforeResult, true)
    assert.equal(cancellation.integrity, 'ok')
    assert.equal(cancellation.mainLoopRecovered, true)
    assert.ok(cancellation.mainLoopRecoveryMs >= 0 && cancellation.mainLoopRecoveryMs < 1000)
    assert.equal(cancellation.mainSearchStillWorks, true)
    assert.equal(cancellation.abandonedReadOnlyConnection, true)
    assert.ok(cancellation.terminationMs > 0)
    assert.equal(report.integrity.afterCancellation, 'ok')
    assert.equal(report.integrity.final, 'ok')
  })

  await t.test('fresh read-only worker sees a row committed on the main connection after its own start', () => {
    const freshness = report.snapshotFreshness
    assert.equal(freshness.savedId, '10001')
    assert.equal(freshness.mainThreadSeesCommittedRow, true)
    assert.equal(freshness.freshReadOnlyWorkerSeesCommittedRow, true)
    assert.equal(freshness.workerIdsIncludeNewRow, true)
  })

  await t.test('read-only worker query changes neither fixture file nor WAL size and does not bump data_version', () => {
    const noWrite = report.noWrite
    assert.equal(noWrite.databaseBytesUnchanged, true)
    assert.equal(noWrite.walBytesUnchanged, true)
    assert.equal(noWrite.dataVersionUnchanged, true)
    assert.equal(noWrite.before.database, noWrite.after.database)
    assert.equal(noWrite.before.wal, noWrite.after.wal)
    assert.ok(noWrite.before.database > 0 && noWrite.before.wal > 0)
  })

  await t.test('temporary fixture cleanup', () => {
    assert.deepEqual(report.cleanup, { temporaryDirectoryRemoved: true })
  })
})

test('eval rejects invalid scales and CLI flags', async () => {
  for (const scale of [undefined, 'fast', '100K', 100000, '../fixture']) {
    await assert.rejects(measureComputeAsyncEval(scale), /Expected smoke or 100k/)
  }
  for (const args of [['--100k', '--100k'], ['--100K'], ['--scale', 'smoke'], ['--path', 'fixture.db']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Usage:/)
    assert.equal(result.stdout, '')
  }
})

test('default smoke CLI removes all fixture files from a private TMPDIR', t => {
  const dir = mkdtempSync(join(tmpdir(), 'compute-async-eval-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [cli], {
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
    timeout: 120_000,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(dir), [])
  assert.ok(!result.stdout.includes(dir))
  const report = JSON.parse(result.stdout)
  assert.equal(report.scale, 'smoke')
  assert.equal(report.records, 10_000)
  assert.equal(report.dimension, 128)
  assert.equal(report.async.parity.idsIdentical, true)
  assert.equal(report.eventLoopComparison.offloadKeptMainLoopResponsive, true)
  assert.equal(report.cancellation.integrity, 'ok')
  assert.equal(report.snapshotFreshness.freshReadOnlyWorkerSeesCommittedRow, true)
  assert.equal(report.noWrite.walBytesUnchanged, true)
  assert.equal(report.cleanup.temporaryDirectoryRemoved, true)
})
