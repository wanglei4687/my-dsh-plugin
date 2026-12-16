// Evaluation only: int8 quantization recall vs full-precision cosine on a
// deterministic disposable sqlite-vec corpus. No production store, schema,
// write path, default, profile, or provider is changed.
import { DatabaseSync } from 'node:sqlite'
import { load } from '../dsh-memory/node_modules/sqlite-vec/index.mjs'
import { mkdtempSync, rmSync, statSync, statfsSync } from 'node:fs'
import { tmpdir, cpus, platform, arch, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { digestValue, mulberry32, sqliteArtifacts, wallStats } from './compute-profile.mjs'

export const K_VALUES = Object.freeze([10, 20])
export const K_MAX = 20
export const DEFAULT_BUDGETS = Object.freeze({
  diskBytes: 2 * 1024 ** 3,
  timeMs: 480_000,
})

// Corpus presets. Only smoke/moderate/large exist; CLI overrides cannot enlarge
// the fixture beyond the large preset without calling the API directly.
export const SCALE_PRESETS = Object.freeze({
  smoke: { records: 200, dimension: 64, queries: 8, warmup: 1, iterations: 2 },
  moderate: { records: 2000, dimension: 256, queries: 40, warmup: 2, iterations: 5 },
  large: { records: 10000, dimension: 1024, queries: 50, warmup: 2, iterations: 5 },
})

const USAGE = 'Usage: node scripts/compute-quantize-eval.mjs [--scale smoke|moderate|large] [--seed <uint32>]'
const ALLOWED_OPTIONS = new Set([
  'scale', 'seed', 'queries', 'warmup', 'iterations', 'diskBudgetBytes', 'timeBudgetMs', 'tempRoot',
])

function isIntegerInRange(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

export function resolveQuantizeConfig(input = {}) {
  if (typeof input === 'string') input = { scale: input }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Expected options object or scale name')
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_OPTIONS.has(key)) throw new Error('Unknown option: ' + key)
  }
  const scale = input.scale ?? 'moderate'
  const preset = SCALE_PRESETS[scale]
  if (!preset) throw new Error('Expected scale smoke, moderate or large')
  const config = {
    scale,
    seed: input.seed ?? 42,
    queries: input.queries ?? preset.queries,
    warmup: input.warmup ?? preset.warmup,
    iterations: input.iterations ?? preset.iterations,
    diskBudgetBytes: input.diskBudgetBytes ?? DEFAULT_BUDGETS.diskBytes,
    timeBudgetMs: input.timeBudgetMs ?? DEFAULT_BUDGETS.timeMs,
    tempRoot: input.tempRoot ?? tmpdir(),
  }
  if (!isIntegerInRange(config.seed, 0, 0xffffffff)) throw new Error('seed must be a uint32')
  if (!isIntegerInRange(config.queries, 1, 10_000)) throw new Error('queries must be an integer in 1..10000')
  if (!isIntegerInRange(config.warmup, 0, 100)) throw new Error('warmup must be an integer in 0..100')
  if (!isIntegerInRange(config.iterations, 1, 1000)) throw new Error('iterations must be an integer in 1..1000')
  if (!Number.isSafeInteger(config.diskBudgetBytes) || config.diskBudgetBytes < 1) {
    throw new Error('diskBudgetBytes must be a positive safe integer')
  }
  if (!Number.isFinite(config.timeBudgetMs) || config.timeBudgetMs <= 0) {
    throw new Error('timeBudgetMs must be a positive finite number')
  }
  if (typeof config.tempRoot !== 'string' || !config.tempRoot) throw new Error('tempRoot must be a non-empty path')
  return config
}

// Deterministic standard-normal direction, L2-normalized, then max-abs scaled
// into [-1,1]. Max-abs scaling preserves cosine exactly and lets the fixed
// 'unit' int8 scale use the available range at high dimensions.
export function makeVector(random, dimension) {
  const vector = new Float32Array(dimension)
  for (let i = 0; i < dimension; i += 2) {
    const u1 = Math.max(random(), 1e-300)
    const u2 = random()
    const radius = Math.sqrt(-2 * Math.log(u1))
    const theta = 2 * Math.PI * u2
    vector[i] = radius * Math.cos(theta)
    if (i + 1 < dimension) vector[i + 1] = radius * Math.sin(theta)
  }
  let norm = 0
  for (let i = 0; i < dimension; i++) norm += vector[i] * vector[i]
  norm = Math.sqrt(norm)
  let maxAbs = 0
  for (let i = 0; i < dimension; i++) {
    vector[i] /= norm
    maxAbs = Math.max(maxAbs, Math.abs(vector[i]))
  }
  for (let i = 0; i < dimension; i++) vector[i] /= maxAbs
  return vector
}

// Pure per-query comparison of two id rankings (both at least top-20).
export function scoreQuery(groundTruth, candidate) {
  if (!Array.isArray(groundTruth) || !Array.isArray(candidate) || groundTruth.length < K_MAX || candidate.length < K_MAX) {
    throw new Error('scoreQuery expects top-' + K_MAX + ' rankings for both systems')
  }
  const gt10 = new Set(groundTruth.slice(0, K_VALUES[0]))
  const gt20 = new Set(groundTruth.slice(0, K_VALUES[1]))
  const cand10 = candidate.slice(0, K_VALUES[0])
  const cand20 = candidate.slice(0, K_VALUES[1])
  const overlap10 = cand10.filter(id => gt10.has(id)).length
  const overlap20 = cand20.filter(id => gt20.has(id)).length
  const gtRank = new Map(groundTruth.map((id, index) => [id, index]))
  const candRank = new Map(candidate.map((id, index) => [id, index]))
  let rankDriftSum = 0
  let rankDriftMax = 0
  let rankDriftSamples = 0
  for (const id of new Set(candidate.slice(0, K_MAX))) {
    if (!gtRank.has(id)) continue
    const drift = Math.abs(gtRank.get(id) - candRank.get(id))
    rankDriftSum += drift
    rankDriftMax = Math.max(rankDriftMax, drift)
    rankDriftSamples++
  }
  const comparable = cand10.filter(id => gtRank.has(id))
  let orderingFlipCount = 0
  let orderingFlipPairs = 0
  for (let i = 0; i < comparable.length; i++) {
    for (let j = i + 1; j < comparable.length; j++) {
      orderingFlipPairs++
      if (gtRank.get(comparable[i]) > gtRank.get(comparable[j])) orderingFlipCount++
    }
  }
  return {
    recallAt10: overlap10 / K_VALUES[0],
    recallAt20: overlap20 / K_VALUES[1],
    hitAt1: groundTruth[0] === candidate[0] ? 1 : 0,
    gtTop1RetainedAt10: cand10.includes(groundTruth[0]),
    falseInclusionAt10: (K_VALUES[0] - overlap10) / K_VALUES[0],
    falseInclusionAt20: (K_VALUES[1] - overlap20) / K_VALUES[1],
    rankDriftSum,
    rankDriftMax,
    rankDriftSamples,
    meanRankDrift: rankDriftSamples ? rankDriftSum / rankDriftSamples : null,
    maxRankDrift: rankDriftSamples ? rankDriftMax : null,
    orderingFlipCount,
    orderingFlipPairs,
  }
}

export function aggregateQueryScores(scores) {
  if (!scores.length) throw new Error('No query scores to aggregate')
  const mean = key => scores.reduce((sum, score) => sum + score[key], 0) / scores.length
  const rankDriftSamples = scores.reduce((sum, score) => sum + score.rankDriftSamples, 0)
  const rankDriftSum = scores.reduce((sum, score) => sum + score.rankDriftSum, 0)
  const maxRankDriftSamples = scores.filter(score => score.maxRankDrift !== null)
  const orderingFlipCount = scores.reduce((sum, score) => sum + score.orderingFlipCount, 0)
  const orderingFlipPairs = scores.reduce((sum, score) => sum + score.orderingFlipPairs, 0)
  return {
    queries: scores.length,
    recallAt10: mean('recallAt10'),
    recallAt20: mean('recallAt20'),
    hitAt1: mean('hitAt1'),
    gtTop1RetainedAt10: scores.reduce((sum, score) => sum + (score.gtTop1RetainedAt10 ? 1 : 0), 0) / scores.length,
    falseInclusionAt10: mean('falseInclusionAt10'),
    falseInclusionAt20: mean('falseInclusionAt20'),
    meanRankDrift: rankDriftSamples ? rankDriftSum / rankDriftSamples : null,
    maxRankDrift: maxRankDriftSamples.length ? Math.max(...maxRankDriftSamples.map(score => score.maxRankDrift)) : null,
    rankDriftSamples,
    orderingFlipCount,
    orderingFlipPairs,
    orderingFlipRateAt10: orderingFlipPairs ? orderingFlipCount / orderingFlipPairs : 0,
    orderingFlipMaxPerQuery: Math.max(...scores.map(score => score.orderingFlipCount)),
  }
}

function artifactBytes(dbPath) {
  let total = 0
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    try { total += statSync(dbPath + suffix).size } catch { /* absent */ }
  }
  return total
}

function eventLoopSummary(eld) {
  const value = percentile => {
    const raw = eld.percentile(percentile)
    return Number.isFinite(raw) ? raw / 1e6 : 0
  }
  return {
    samples: typeof eld.count === 'number' ? eld.count : null,
    p50Ms: value(50),
    p95Ms: value(95),
    p99Ms: value(99),
    maxMs: Number.isFinite(eld.max) ? eld.max / 1e6 : 0,
  }
}

export async function measureQuantizeEval(input = {}) {
  const config = resolveQuantizeConfig(input)
  const { scale, seed, queries, warmup, iterations, diskBudgetBytes, timeBudgetMs } = config
  const preset = SCALE_PRESETS[scale]
  const records = preset.records
  const dimension = preset.dimension
  const startedAt = performance.now()

  const fs = statfsSync(config.tempRoot)
  if (fs.bavail * fs.bsize < diskBudgetBytes) throw new Error('Insufficient temporary disk space for disk budget')

  const dir = mkdtempSync(join(config.tempRoot, 'quantize-eval-'))
  const dbPath = join(dir, 'vectors.db')
  let db
  let peakSampledBytes = 0
  let elapsedAtSample = 0

  function checkBudget() {
    const bytes = artifactBytes(dbPath)
    if (bytes > peakSampledBytes) peakSampledBytes = bytes
    const elapsed = performance.now() - startedAt
    elapsedAtSample = elapsed
    if (bytes > diskBudgetBytes) {
      throw new Error('Quantize eval exceeded disk budget (' + bytes + ' > ' + diskBudgetBytes + ' bytes)')
    }
    if (elapsed > timeBudgetMs) {
      throw new Error('Quantize eval exceeded time budget (' + Math.round(elapsed) + ' > ' + timeBudgetMs + ' ms)')
    }
  }

  try {
    db = new DatabaseSync(dbPath, { allowExtension: true })
    load(db)
    db.exec('PRAGMA journal_mode = DELETE')
    db.exec(`
      CREATE TABLE full_vectors (id INTEGER PRIMARY KEY, embedding BLOB NOT NULL);
      CREATE TABLE int8_vectors (id INTEGER PRIMARY KEY, embedding BLOB NOT NULL);
    `)

    const corpusRandom = mulberry32(seed)
    const insertFull = db.prepare('INSERT INTO full_vectors (id, embedding) VALUES (?, ?)')
    const progressEvery = Math.max(1, Math.floor(records / 20))
    db.exec('BEGIN')
    for (let i = 0; i < records; i++) {
      const vector = makeVector(corpusRandom, dimension)
      insertFull.run(i, Buffer.from(vector.buffer))
      if (i % progressEvery === 0) checkBudget()
    }
    db.exec('COMMIT')
    checkBudget()

    const quantizeStart = performance.now()
    db.exec(`INSERT INTO int8_vectors (id, embedding)
      SELECT id, vec_quantize_int8(embedding, 'unit') FROM full_vectors ORDER BY id`)
    const corpusQuantizeMs = performance.now() - quantizeStart
    checkBudget()

    const shape = db.prepare(`SELECT
      (SELECT count(*) FROM full_vectors) AS fullCount,
      (SELECT count(*) FROM int8_vectors) AS int8Count,
      (SELECT min(length(embedding)) FROM full_vectors) AS fullMin,
      (SELECT max(length(embedding)) FROM full_vectors) AS fullMax,
      (SELECT min(length(embedding)) FROM int8_vectors) AS int8Min,
      (SELECT max(length(embedding)) FROM int8_vectors) AS int8Max`).get()
    if (shape.fullCount !== records || shape.int8Count !== records ||
        shape.fullMin !== dimension * 4 || shape.fullMax !== dimension * 4 ||
        shape.int8Min !== dimension || shape.int8Max !== dimension) {
      throw new Error('Invalid quantize fixture shapes')
    }

    const queryRandom = mulberry32((seed + 0x9e3779b9) >>> 0)
    const queryBlobs = []
    for (let i = 0; i < queries; i++) {
      const vector = makeVector(queryRandom, dimension)
      queryBlobs.push(Buffer.from(vector.buffer))
    }

    const quantizeQueryStmt = db.prepare("SELECT vec_quantize_int8(?, 'unit') AS blob")
    const queryQuantizeStart = performance.now()
    const int8QueryBlobs = queryBlobs.map(blob => Buffer.from(quantizeQueryStmt.get(blob).blob))
    const queryQuantizeMs = performance.now() - queryQuantizeStart
    if (int8QueryBlobs.some(blob => blob.length !== dimension)) throw new Error('Invalid quantized query shape')
    checkBudget()

    const fullSql = `SELECT id FROM full_vectors
      ORDER BY vec_distance_cosine(embedding, ?) ASC, id ASC LIMIT ${K_MAX}`
    const int8Sql = `SELECT id FROM int8_vectors
      ORDER BY vec_distance_cosine(vec_int8(embedding), vec_int8(?)) ASC, id ASC LIMIT ${K_MAX}`
    const fullStmt = db.prepare(fullSql)
    const int8Stmt = db.prepare(int8Sql)

    // One result pass per query supplies rankings for the metrics; warmup loops
    // soften page-cache effects before the timed phases.
    const fullResults = []
    const int8Results = []
    for (let qi = 0; qi < queries; qi++) {
      fullResults.push(fullStmt.all(queryBlobs[qi]).map(row => Number(row.id)))
      int8Results.push(int8Stmt.all(int8QueryBlobs[qi]).map(row => Number(row.id)))
    }
    for (let w = 0; w < warmup; w++) {
      for (let qi = 0; qi < queries; qi++) {
        fullStmt.all(queryBlobs[qi])
        int8Stmt.all(int8QueryBlobs[qi])
      }
    }
    checkBudget()

    async function timedPhase(stmt, blobs) {
      const eld = monitorEventLoopDelay({ resolution: 1 })
      eld.enable()
      const ns = []
      let operations = 0
      try {
        for (let iteration = 0; iteration < iterations; iteration++) {
          for (let qi = 0; qi < queries; qi++) {
            const t0 = process.hrtime.bigint()
            stmt.all(blobs[qi])
            const t1 = process.hrtime.bigint()
            ns.push(Number(t1 - t0))
            operations++
            if ((operations & 15) === 0) checkBudget()
            // Let the event-loop delay monitor tick between timed calls; the
            // yield itself is outside the per-call wall measurement.
            await new Promise(resolve => setTimeout(resolve, 0))
          }
        }
      } finally {
        eld.disable()
      }
      checkBudget()
      return { ...wallStats(ns), eventLoopDelayMs: eventLoopSummary(eld) }
    }

    const fullLatency = await timedPhase(fullStmt, queryBlobs)
    const int8Latency = await timedPhase(int8Stmt, int8QueryBlobs)
    checkBudget()

    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Fixture integrity failure')

    const fullPayloadBytes = Number(db.prepare('SELECT COALESCE(SUM(length(embedding)), 0) AS bytes FROM full_vectors').get().bytes)
    const int8PayloadBytes = Number(db.prepare('SELECT COALESCE(SUM(length(embedding)), 0) AS bytes FROM int8_vectors').get().bytes)
    const storage = {
      fullPrecision: {
        table: 'full_vectors', payloadBytes: fullPayloadBytes, bytesPerVector: dimension * 4,
      },
      int8: {
        table: 'int8_vectors', payloadBytes: int8PayloadBytes, bytesPerVector: dimension,
      },
      ratio: int8PayloadBytes / fullPayloadBytes,
      sqliteArtifacts: sqliteArtifacts([dbPath]),
    }

    const perQuery = fullResults.map((groundTruth, qi) => ({
      query: qi,
      groundTruthTop20: groundTruth,
      int8Top20: int8Results[qi],
      ...scoreQuery(groundTruth, int8Results[qi]),
    }))
    const metrics = aggregateQueryScores(perQuery)

    const runtime = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get()
    const determinism = digestValue({
      schema: 1,
      scale,
      seed,
      records,
      dimension,
      queries,
      kValues: K_VALUES,
      metricNames: Object.keys(metrics).sort(),
      metrics,
      rankings: fullResults.map((groundTruth, qi) => ({ query: qi, groundTruth, int8: int8Results[qi] })),
    })

    return {
      kind: 'int8-quantize-eval',
      schemaVersion: 1,
      scale,
      seed,
      records,
      dimension,
      queries,
      kValues: K_VALUES,
      config: { warmup, iterations, latencyOperationsPerSystem: queries * iterations },
      budget: {
        diskBytes: diskBudgetBytes,
        timeMs: timeBudgetMs,
        peakSampledBytes,
        elapsedMs: performance.now() - startedAt,
      },
      environment: {
        node: process.version,
        platform: platform(),
        arch: arch(),
        cpu: cpus()[0]?.model ?? 'unknown',
        totalMemoryBytes: totalmem(),
        sqlite: runtime.sqlite,
        sqliteVec: runtime.vec,
      },
      quantization: {
        storedMethod: "vec_quantize_int8(embedding, 'unit')",
        queryMethod: "vec_quantize_int8(query, 'unit')",
        preScale: 'L2-normalize, then max-abs scale into [-1,1] (cosine-invariant)',
        searchMode: 'exact scan, no ANN index',
        fullPrecisionSql: fullSql,
        int8Sql,
        corpusQuantizeMs,
        queryQuantizeMs,
        queryQuantizePerQueryMs: queryQuantizeMs / queries,
        int8QueryBytesPerQuery: dimension,
      },
      latency: {
        fullPrecision: fullLatency,
        int8: int8Latency,
        p50Ratio: fullLatency.p50Ms > 0 ? int8Latency.p50Ms / fullLatency.p50Ms : null,
        p95Ratio: fullLatency.p95Ms > 0 ? int8Latency.p95Ms / fullLatency.p95Ms : null,
      },
      storage,
      metrics,
      perQuery,
      determinism: {
        algorithm: 'sha256',
        digest: determinism,
        covers: 'scale, seed, dimensions, quantized storage ratio, metrics, top-20 rankings; excludes timings and environment',
      },
    }
  } finally {
    try { db?.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

export function parseQuantizeArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg !== '--scale' && arg !== '--seed') throw new Error('Unknown argument: ' + arg + '\n' + USAGE)
    const key = arg.slice(2)
    if (key in options) throw new Error('Duplicate argument: ' + arg + '\n' + USAGE)
    if (i + 1 >= argv.length) throw new Error('Missing value for ' + arg + '\n' + USAGE)
    const value = argv[++i]
    if (key === 'scale') {
      if (!Object.hasOwn(SCALE_PRESETS, value)) throw new Error('Invalid scale: ' + value + '\n' + USAGE)
      options.scale = value
    } else {
      if (!/^\d+$/.test(value) || Number(value) > 0xffffffff) throw new Error('Invalid seed: ' + value + '\n' + USAGE)
      options.seed = Number(value)
    }
  }
  return options
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = await measureQuantizeEval(parseQuantizeArgs(process.argv.slice(2)))
    console.log(JSON.stringify(report, null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
