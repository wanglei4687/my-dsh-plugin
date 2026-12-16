// Dev-only, opt-in evaluation of offloading the Memory semantic vector SQL to
// ONE worker_thread. It uses a disposable synthetic fixture and never changes
// the production store, any default, live profiles, credentials or routing.
//
// Shape: a disposable SQLite fixture (seed 1, WAL, 100k global records at
// 1024-dim FP32 for --100k; a small fast smoke fixture by default) is built
// with openStore()/save(). The exact single-evaluation semantic SQL and bound
// args are captured from one real store.search() (the same db.prepare
// instrumentation technique as measureMemoryDiagnostics), then the sync
// baseline runs the real store.search() on the main thread with its
// db.prepare call redirected to the captured prepared SQL and args (so both
// paths execute exactly that SQL once prepared), and the async path runs the
// captured SQL in scripts/compute-async-worker.mjs over one reused worker
// (bounded concurrency 1, no queue). Both paths therefore prepare once; they
// differ in thread placement and message passing, not SQL compilation.
// As specified, the worker returns only ordered id+score rows while the sync
// store.search() baseline still performs its normal main-thread row hydration
// and merge, so the measured steady-state overhead can be near zero or slightly
// negative; one-time worker startup is reported separately.
//
// Timings: wall P50/P95/P99 and the perf_hooks.monitorEventLoopDelay P99 are
// recorded for both paths. Async per-query wall is the post-ready request to
// result round trip on a reused worker; one-time worker startup is measured
// separately and reported (not hidden). The sync baseline executes the
// captured SQL text and captured args through store.search() on the main
// connection; the worker executes the same captured SQL and args verbatim on
// its own read-only connection.
//
// Safety semantics (also asserted and reported):
// - Cancellation: a worker query is started, then worker.terminate() is called
//   while it is in flight (after the worker's 'started' notification, before a
//   result). Terminating a worker abandons its read-only SQLite connection.
//   A reader never writes the database or WAL, so abandoning it cannot corrupt
//   the fixture; PRAGMA integrity_check must still return ok and the main loop
//   must recover.
// - Snapshot freshness: after a main-thread store.save() commit, a FRESH
//   read-only worker connection sees the new row. The worker uses read-only
//   autocommit, so each statement starts a fresh read transaction and sees the
//   latest committed WAL snapshot (no long-lived snapshot).
// - No writes: the worker connection is opened readOnly, and the fixture file
//   and WAL sizes must be unchanged by a worker query.
//
// Budgets mirror compute-memory-scale.mjs: 2 GiB temporary disk and 480 s.
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs'
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'
import { openStore } from '../dsh-memory/storage-sqlite.js'
import { digestValue, mulberry32, searchOptions, sqliteArtifacts, wallStats } from './compute-profile.mjs'

const diskBytes = 2 * 1024 ** 3
const timeMs = 480_000
const workerUrl = new URL('./compute-async-worker.mjs', import.meta.url)
const SCALES = {
  smoke: { records: 10_000, dimension: 128, warmup: 2, iterations: 15 },
  '100k': { records: 100_000, dimension: 1024, warmup: 3, iterations: 30 },
}

function storageHash() {
  const source = readFileSync(new URL('../dsh-memory/storage-sqlite.js', import.meta.url))
  return createHash('sha256').update(source).digest('hex')
}
const storageSha256 = storageHash()

function roundMs(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(3)) : value
}

function compactWall(stats) {
  return {
    samples: stats.samples,
    minMs: roundMs(stats.minMs),
    maxMs: roundMs(stats.maxMs),
    meanMs: roundMs(stats.meanMs),
    p50Ms: roundMs(stats.p50Ms),
    p95Ms: roundMs(stats.p95Ms),
    p99Ms: roundMs(stats.p99Ms),
  }
}

function compactDelay(delay) {
  return {
    resolutionMs: delay.resolutionMs,
    samples: delay.samples,
    meanMs: roundMs(delay.meanMs),
    p50Ms: roundMs(delay.p50Ms),
    p95Ms: roundMs(delay.p95Ms),
    p99Ms: roundMs(delay.p99Ms),
    maxMs: roundMs(delay.maxMs),
  }
}

function delayStats(histogram) {
  return {
    resolutionMs: 1,
    samples: typeof histogram.count === 'number' ? histogram.count : null,
    meanMs: typeof histogram.mean === 'number' ? histogram.mean / 1e6 : null,
    p50Ms: histogram.percentile(50) / 1e6,
    p95Ms: histogram.percentile(95) / 1e6,
    p99Ms: histogram.percentile(99) / 1e6,
    maxMs: histogram.max / 1e6,
  }
}

const yieldOnce = () => new Promise(resolve => setTimeout(resolve, 0))

const sha256 = value => createHash('sha256').update(value).digest('hex')

function describeArg(arg) {
  if (Buffer.isBuffer(arg) || arg instanceof Uint8Array) {
    const bytes = Buffer.isBuffer(arg) ? arg : Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength)
    return { type: 'blob', bytes: bytes.length, sha256: sha256(bytes) }
  }
  return arg
}

// Instrument only the disposable main connection around ONE real search, like
// measureMemoryDiagnostics. Returns the exact vector SQL text and its bound
// args (query vector blob, visibility timestamps, minScore, limit).
function captureSemanticVectorCall(store, options) {
  const db = store.db
  const prepare = db.prepare.bind(db)
  const calls = []
  let rows
  try {
    db.prepare = sql => {
      const statement = prepare(sql)
      return {
        all(...args) {
          calls.push({ sql, args })
          return statement.all(...args)
        },
      }
    }
    rows = store.search(options)
  } finally {
    delete db.prepare
  }
  if (calls.length !== 1) throw new Error('Expected exactly one semantic vector query, saw ' + calls.length)
  const call = calls[0]
  if (!call.sql.includes('WITH scored AS MATERIALIZED') || (call.sql.match(/vec_distance_cosine\(/g) ?? []).length !== 1) {
    throw new Error('Semantic vector search did not prepare the expected single-evaluation SQL')
  }
  return { sql: call.sql, args: call.args, rows }
}

// One worker connection plus its request/response protocol. At most one request
// is ever outstanding (bounded concurrency 1); no queue is needed.
class SingleVectorWorker {
  constructor(dbPath, sql, args) {
    this.nextRunId = 1
    this.pending = new Map()
    this.exited = false
    this.exitCode = null
    this.failure = null
    this.terminating = false
    this.readySettled = false
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    this.exitPromise = new Promise(resolve => { this.resolveExit = resolve })
    this.worker = new Worker(workerUrl, {
      workerData: { dbPath, sql, args },
      execArgv: [],
      name: 'compute-async-vector',
    })
    this.worker.on('message', message => this.onMessage(message))
    this.worker.on('error', error => this.fail(error))
    this.worker.on('exit', code => {
      this.exited = true
      this.exitCode = code
      const error = this.failure ?? new Error('Vector worker exited' + (this.terminating ? ' after terminate()' : '') + ' (code ' + code + ')')
      if (!this.readySettled) { this.readySettled = true; this.rejectReady(error) }
      for (const entry of this.pending.values()) entry.reject(error)
      this.pending.clear()
      this.resolveExit(code)
    })
  }

  fail(error) {
    if (!this.failure) this.failure = error
    if (!this.readySettled) { this.readySettled = true; this.rejectReady(error) }
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
  }

  onMessage(message) {
    if (message?.kind === 'ready') {
      if (!this.readySettled) { this.readySettled = true; this.resolveReady() }
      return
    }
    if (message?.kind === 'fatal') {
      this.fail(new Error('Vector worker open/load failed: ' + message.name + ': ' + message.message))
      return
    }
    const entry = this.pending.get(message?.runId)
    if (message?.kind === 'started') {
      entry?.onStarted?.()
      return
    }
    if (message?.kind === 'result') {
      if (entry) { this.pending.delete(message.runId); entry.resolve(message.rows) }
      return
    }
    if (message?.kind === 'error') {
      if (entry) { this.pending.delete(message.runId); entry.reject(new Error(message.name + ': ' + message.message)) }
    }
  }

  run({ onStarted } = {}) {
    if (this.exited || this.failure) return Promise.reject(this.failure ?? new Error('Vector worker already exited'))
    const runId = this.nextRunId++
    return new Promise((resolve, reject) => {
      this.pending.set(runId, { resolve, reject, onStarted })
      this.worker.postMessage({ kind: 'run', runId })
    })
  }

  async terminate() {
    if (this.exited) return this.exitCode
    this.terminating = true
    try { await this.worker.terminate() } catch (error) { if (!this.exited) throw error }
    return this.exitPromise
  }
}

async function freshWorkerQuery(dbPath, sql, args) {
  const worker = new SingleVectorWorker(dbPath, sql, args)
  try {
    await worker.ready
    return await worker.run()
  } finally {
    await worker.terminate().catch(() => {})
  }
}

function assertAnchor(rows, expectedLength = 10) {
  if (!Array.isArray(rows) || rows.length !== expectedLength) throw new Error('Unexpected top-K length: ' + rows?.length)
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Duplicate ids in top-K')
  if (rows[0]?.id !== '1' || !(rows[0].score >= 0.99999)) throw new Error('Unexpected top-K anchor')
}

function assertScoreParity(syncRows, workerRows) {
  if (workerRows.length !== syncRows.length) return false
  for (let i = 0; i < syncRows.length; i++) {
    if (workerRows[i].id !== syncRows[i].id) return false
    if (!Object.is(Number(workerRows[i].score), Number(syncRows[i].score))) return false
  }
  return true
}

async function measureSyncBaseline(store, options, config, checkBudget, statement, args) {
  const db = store.db
  // Same instrumentation idea as measureMemoryDiagnostics: keep the real
  // store.search() on the main thread but make its vector statement execute the
  // captured SQL with the captured args (prepared once, like the worker).
  db.prepare = () => ({ all: () => statement.all(...args) })
  let measurements
  try {
    for (let i = 0; i < config.warmup; i++) {
      checkBudget()
      store.search(options)
      await yieldOnce()
    }
    const eld = monitorEventLoopDelay({ resolution: 1 })
    const wallNs = []
    let firstRows
    let firstDigest
    eld.enable()
    try {
      for (let i = 0; i < config.iterations; i++) {
        checkBudget()
        const t0 = process.hrtime.bigint()
        const rows = store.search(options)
        wallNs.push(Number(process.hrtime.bigint() - t0))
        const digest = digestValue(rows)
        if (!firstRows) { firstRows = rows; firstDigest = digest }
        else if (digest !== firstDigest) throw new Error('Unstable sync search results')
        await yieldOnce()
      }
    } finally {
      eld.disable()
    }
    measurements = { wall: wallStats(wallNs), eventLoopDelayMs: delayStats(eld), rows: firstRows }
  } finally {
    delete db.prepare
  }
  return measurements
}

async function measureAsyncOffload(dbPath, sql, args, config, checkBudget) {
  const worker = new SingleVectorWorker(dbPath, sql, args)
  const createdAt = performance.now()
  try {
    await worker.ready
    const startupMs = performance.now() - createdAt
    for (let i = 0; i < config.warmup; i++) {
      checkBudget()
      await worker.run()
      await yieldOnce()
    }
    const eld = monitorEventLoopDelay({ resolution: 1 })
    const wallNs = []
    let firstRows
    let firstDigest
    eld.enable()
    try {
      for (let i = 0; i < config.iterations; i++) {
        checkBudget()
        const t0 = process.hrtime.bigint()
        const rows = await worker.run()
        wallNs.push(Number(process.hrtime.bigint() - t0))
        const digest = digestValue(rows)
        if (!firstRows) { firstRows = rows; firstDigest = digest }
        else if (digest !== firstDigest) throw new Error('Unstable worker search results')
        await yieldOnce()
      }
    } finally {
      eld.disable()
    }
    return {
      wall: wallStats(wallNs),
      eventLoopDelayMs: delayStats(eld),
      rows: firstRows,
      worker: {
        reused: true,
        concurrency: 1,
        startupMs: roundMs(startupMs),
        warmupQueries: config.warmup,
        measuredQueries: config.iterations,
        // Async wall is the post-ready request round trip; worker startup is
        // intentionally outside per-query timing and reported separately.
      },
    }
  } finally {
    await worker.terminate().catch(() => {})
  }
}

function measureCancellation(dbPath, store, options, sql, args, baselineIds) {
  return (async () => {
    const worker = new SingleVectorWorker(dbPath, sql, args)
    try {
      await worker.ready
      const eld = monitorEventLoopDelay({ resolution: 1 })
      let started = false
      let returnedRows = null
      let termination = null
      let outcome
      const startedAt = performance.now()
      eld.enable()
      try {
        outcome = await worker.run({
          onStarted: () => {
            started = true
            termination = worker.terminate()
          },
        }).then(rows => { returnedRows = rows; return { returned: true, error: null } },
          error => ({ returned: false, error: error.message }))
        if (termination) await termination
      } finally {
        eld.disable()
      }
      const cancellationMs = performance.now() - startedAt
      if (!started) throw new Error('Cancellation worker did not reach the started state: ' + (outcome.error ?? 'result returned'))
      if (outcome.returned || returnedRows) {
        throw new Error('Vector query returned before worker termination; cancellation was not tested in flight')
      }
      const integrity = store.db.prepare('PRAGMA integrity_check').get().integrity_check
      if (integrity !== 'ok') throw new Error('Integrity failure after worker cancellation: ' + integrity)
      const recoveryStart = performance.now()
      await new Promise(resolve => setImmediate(resolve))
      await yieldOnce()
      const mainLoopRecoveryMs = performance.now() - recoveryStart
      if (mainLoopRecoveryMs > 1000) throw new Error('Main event loop did not recover after cancellation: ' + mainLoopRecoveryMs + 'ms')
      const afterRows = store.search(options)
      const mainSearchStillWorks = digestValue(afterRows.map(row => row.id)) === digestValue(baselineIds)
      if (!mainSearchStillWorks) throw new Error('Main store search changed after worker cancellation')
      return {
        started,
        terminatedBeforeResult: true,
        workerExitCode: worker.exitCode,
        terminationMs: roundMs(cancellationMs),
        eventLoopDelayMs: compactDelay(delayStats(eld)),
        integrity,
        mainLoopRecovered: true,
        mainLoopRecoveryMs: roundMs(mainLoopRecoveryMs),
        mainSearchStillWorks,
        // A terminated worker abandons a read-only SQLite connection. Readers
        // do not write the database or WAL; an in-progress read transaction is
        // simply discarded, so there is no WAL write and no corruption risk.
        abandonedReadOnlyConnection: true,
      }
    } finally {
      await worker.terminate().catch(() => {})
    }
  })()
}

export async function measureComputeAsyncEval(scale) {
  if (scale !== 'smoke' && scale !== '100k') throw new Error('Expected smoke or 100k')
  const preset = SCALES[scale]
  const large = scale === '100k'
  const start = performance.now()
  const fs = statfsSync(tmpdir())
  if (large && fs.bavail * fs.bsize < diskBytes) throw new Error('Insufficient temporary disk space')
  const dir = mkdtempSync(join(tmpdir(), 'compute-async-eval-'))
  const path = join(dir, 'fixture.db')
  const dbName = basename(path)
  let store
  let peakSampledBytes = 0
  function checkBudget() {
    const files = sqliteArtifacts([path])
    const bytes = Object.values(files).reduce((total, value) => total + value, 0)
    peakSampledBytes = Math.max(peakSampledBytes, bytes)
    if (bytes > diskBytes || performance.now() - start > timeMs) throw new Error('Async eval run exceeded budget')
    return files
  }
  function mainConnectionSizes() {
    const artifacts = checkBudget()
    return { database: artifacts[dbName], wal: artifacts[dbName + '-wal'] }
  }
  let report
  try {
    store = openStore(path)
    const { db } = store
    const runtime = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get()
    const random = mulberry32(1)
    const { records, dimension } = preset
    const vector = new Float32Array(dimension)
    const blob = Buffer.from(vector.buffer)
    let queryVector
    for (let i = 0; i < records; i++) {
      for (let j = 0; j < dimension; j++) vector[j] = random()
      if (!i) queryVector = Buffer.from(blob)
      const group = ['alpha', 'bravo', 'charlie'][i % 3]
      store.save('doc' + i + ' ' + group, ['synthetic', 'group' + (i % 4)], blob, null, null, null)
      if (i % 500 === 0) checkBudget()
    }
    checkBudget()
    store.db.close()
    store = undefined
    const setupMs = performance.now() - start
    store = openStore(path)
    const count = store.db.prepare('SELECT count(*) AS n FROM dsh_memories WHERE length(embedding)=?').get(dimension * 4)
    if (count.n !== records) throw new Error('Invalid fixture')
    const options = searchOptions(queryVector, 'semantic', { scope: 'global', limit: 10, minScore: 0 })
    const captured = captureSemanticVectorCall(store, options)
    assertAnchor(captured.rows)
    const sql = captured.sql
    const args = captured.args
    const capturedStatement = store.db.prepare(sql)
    const sync = await measureSyncBaseline(store, options, preset, checkBudget, capturedStatement, args)
    assertAnchor(sync.rows)
    const baselineIds = sync.rows.map(row => row.id)
    const baselineRows = sync.rows.map(row => ({ id: row.id, score: Number(row.score) }))
    const asyncResult = await measureAsyncOffload(path, sql, args, preset, checkBudget)
    const idsIdentical = asyncResult.rows.length === baselineIds.length &&
      asyncResult.rows.every((row, i) => row.id === baselineIds[i])
    const scoresIdentical = assertScoreParity(baselineRows, asyncResult.rows)
    const rowDigestIdentical = digestValue(asyncResult.rows) === digestValue(baselineRows)
    if (!idsIdentical || !scoresIdentical || !rowDigestIdentical) throw new Error('Worker/sync top-K parity failure')
    const overhead = {
      p50Ms: roundMs(asyncResult.wall.p50Ms - sync.wall.p50Ms),
      p95Ms: roundMs(asyncResult.wall.p95Ms - sync.wall.p95Ms),
      p99Ms: roundMs(asyncResult.wall.p99Ms - sync.wall.p99Ms),
      meanMs: roundMs(asyncResult.wall.meanMs - sync.wall.meanMs),
    }
    const syncEventLoopP99 = sync.eventLoopDelayMs.p99Ms
    const asyncEventLoopP99 = asyncResult.eventLoopDelayMs.p99Ms

    const cancellation = await measureCancellation(path, store, options, sql, args, baselineIds)

    // Snapshot freshness + no-write probe. Save on the main connection (WAL
    // commit), then open a FRESH read-only worker: read-only autocommit sees the
    // latest committed WAL snapshot on its first statement.
    const saved = store.save('alpha snapshot fresh', ['synthetic'], queryVector, null, null, null)
    const newId = String(saved.id)
    const sizesAfterSave = mainConnectionSizes()
    const dataVersionBefore = store.db.prepare('PRAGMA data_version').get().data_version
    const freshRows = await freshWorkerQuery(path, sql, args)
    const sizesAfterWorker = mainConnectionSizes()
    const dataVersionAfter = store.db.prepare('PRAGMA data_version').get().data_version
    const workerSeesNewRow = freshRows.some(row => row.id === newId)
    const mainAfterSave = store.search(options)
    const mainSeesNewRow = mainAfterSave.some(row => row.id === newId)
    if (!workerSeesNewRow) throw new Error('Fresh read-only worker did not see the committed WAL row')
    if (!mainSeesNewRow) throw new Error('Main store search did not see its own committed row')
    const databaseBytesUnchanged = sizesAfterSave.database === sizesAfterWorker.database
    const walBytesUnchanged = sizesAfterSave.wal === sizesAfterWorker.wal
    if (!databaseBytesUnchanged || !walBytesUnchanged) throw new Error('Read-only worker query changed fixture database/WAL size')
    if (dataVersionBefore !== dataVersionAfter) throw new Error('Fixture data_version changed during read-only worker query')
    const finalIntegrity = store.db.prepare('PRAGMA integrity_check').get().integrity_check
    if (finalIntegrity !== 'ok') throw new Error('Final integrity failure: ' + finalIntegrity)
    const fileBytes = checkBudget()
    if (storageHash() !== storageSha256) throw new Error('Storage source changed during async eval')

    report = {
      scale,
      records,
      dimension,
      seed: 1,
      query: 'alpha',
      limit: 10,
      minScore: 0,
      config: { warmup: preset.warmup, iterations: preset.iterations },
      budget: { diskBytes, timeMs },
      fileBytes,
      peakSampledBytes,
      setupMs: roundMs(setupMs),
      elapsedMs: roundMs(performance.now() - start),
      environment: {
        node: process.version,
        platform: platform(),
        arch: arch(),
        cpu: cpus()[0].model,
        totalMemoryBytes: totalmem(),
        ...runtime,
      },
      storageSha256,
      capturedQuery: {
        sql,
        sqlSha256: sha256(sql),
        argCount: args.length,
        args: args.map(describeArg),
        syncBaselineUsesCapturedSqlAndArgs: true,
        workerUsesCapturedSqlAndArgs: true,
      },
      syncBaseline: {
        wall: compactWall(sync.wall),
        eventLoopDelayMs: compactDelay(sync.eventLoopDelayMs),
        ids: baselineIds,
      },
      async: {
        wall: compactWall(asyncResult.wall),
        eventLoopDelayMs: compactDelay(asyncResult.eventLoopDelayMs),
        ids: asyncResult.rows.map(row => row.id),
        overheadMs: overhead,
        parity: { idsIdentical, scoresIdentical, rowDigestIdentical },
        worker: asyncResult.worker,
      },
      eventLoopComparison: {
        syncP99Ms: roundMs(sync.eventLoopP99),
        asyncP99Ms: roundMs(asyncEventLoopP99),
        p99ReducedByMs: roundMs(syncEventLoopP99 - asyncEventLoopP99),
        offloadKeptMainLoopResponsive: asyncEventLoopP99 < syncEventLoopP99,
      },
      cancellation,
      snapshotFreshness: {
        savedId: newId,
        mainThreadSeesCommittedRow: mainSeesNewRow,
        freshReadOnlyWorkerSeesCommittedRow: workerSeesNewRow,
        workerIdsIncludeNewRow: workerSeesNewRow,
        // Read-only autocommit: the fresh worker's first statement starts a new
        // read transaction and sees the latest committed WAL snapshot.
        semantics: 'read-only autocommit sees latest committed WAL snapshot',
      },
      noWrite: {
        fixtureFile: dbName,
        walFile: dbName + '-wal',
        before: sizesAfterSave,
        after: sizesAfterWorker,
        databaseBytesUnchanged,
        walBytesUnchanged,
        dataVersionBefore,
        dataVersionAfter,
        dataVersionUnchanged: dataVersionBefore === dataVersionAfter,
        workerConnection: 'readOnly: true, allowExtension: true; load(); enableLoadExtension(false)',
      },
      integrity: {
        afterCancellation: cancellation.integrity,
        final: finalIntegrity,
      },
    }
  } finally {
    try { store?.db.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  if (existsSync(dir)) throw new Error('Temporary fixture cleanup failed')
  report.cleanup = { temporaryDirectoryRemoved: true }
  return report
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let report
  if (args.length === 0) report = await measureComputeAsyncEval('smoke')
  else if (args.length === 1 && args[0] === '--100k') report = await measureComputeAsyncEval('100k')
  else throw new Error('Usage: node scripts/compute-async-eval.mjs [--100k]')
  console.log(JSON.stringify(report, null, 2))
}
