// Opt-in source benchmark. No live store, embeddings service or host required.
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statfsSync } from 'node:fs'
import { arch, cpus, platform, tmpdir, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../dsh-memory/storage-sqlite.js'
import { diagnose, digestValue, measureGroup, mulberry32, searchOptions, sqliteArtifacts, wallStats } from './compute-profile.mjs'

const diskBytes = 2 * 1024 ** 3
const timeMs = 480_000

function storageHash() {
  const source = readFileSync(new URL('../dsh-memory/storage-sqlite.js', import.meta.url))
  return createHash('sha256').update(source).digest('hex')
}
const storageSha256 = storageHash()

export async function measureMemoryScale(scale) {
  if (scale !== 'smoke' && scale !== '100k') throw Error('Expected smoke or 100k')
  const large = scale === '100k'
  const records = large ? 100_000 : 100
  const dimension = 1024
  const config = large ? { warmup: 5, iterations: 100 } : { warmup: 1, iterations: 3 }
  const start = performance.now()
  const fs = statfsSync(tmpdir())
  if (large && fs.bavail * fs.bsize < diskBytes) throw Error('Insufficient temporary disk space')
  const dir = mkdtempSync(join(tmpdir(), 'compute-memory-scale-'))
  const path = join(dir, 'fixture.db')
  let store
  let peakSampledBytes = 0
  function checkBudget() {
    const files = sqliteArtifacts([path])
    const bytes = Object.values(files).reduce((a, b) => a + b, 0)
    peakSampledBytes = Math.max(peakSampledBytes, bytes)
    if (bytes > diskBytes || performance.now() - start > timeMs) throw Error('Scale run exceeded budget')
    return files
  }
  try {
    store = openStore(path)
    const random = mulberry32(1)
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
    const { db } = store
    const runtime = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get()
    const count = db.prepare('SELECT count(*) AS n FROM dsh_memories WHERE length(embedding)=?').get(dimension * 4)
    if (count.n !== records) throw Error('Invalid fixture')
    const groups = {}
    for (const mode of ['keyword', 'semantic', 'hybrid']) {
      const options = searchOptions(queryVector, mode)
      const search = () => {
        if (performance.now() - start > timeMs) throw Error('Scale run timed out')
        return store.search(options)
      }
      const first = search()
      if (first.length !== 10 || first.some(row => row.scope !== 'global') ||
          (mode !== 'keyword' && (first[0].id !== '1' || first[0].score < 0.99999))) {
        throw Error('Unexpected search anchor: ' + mode)
      }
      const digest = digestValue(first)
      const stats = await measureGroup(search, config)
      if (digestValue(search()) !== digest) throw Error('Unstable results: ' + mode)
      groups[mode] = { ...stats, ids: first.map(row => row.id), diagnostics: diagnose(store, options) }
      checkBudget()
    }
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Integrity failure')
    const fileBytes = checkBudget()
    if (storageHash() !== storageSha256) throw Error('Storage source changed during benchmark')
    return {
      scale, records, dimension, seed: 1, query: 'alpha', limit: 10, config,
      budget: { diskBytes, timeMs }, fileBytes, peakSampledBytes, setupMs, elapsedMs: performance.now() - start,
      environment: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0].model,
        totalMemoryBytes: totalmem(), ...runtime },
      storageSha256,
      groups,
    }
  } finally {
    try { store?.db.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

// Recover the shared FROM/WHERE predicate from the optimized vector query so
// the diagnostic can execute the previous two-reference SQL and the component
// prefixes against the real search predicate (including its bound arguments).
const vectorSqlShape = /^WITH scored AS MATERIALIZED \(SELECT m\.id AS memory_id, 1-vec_distance_cosine\(embedding,\?\) AS score FROM dsh_memories m WHERE ([\s\S]*?)\)\nSELECT ([\s\S]*?), scored\.score AS score FROM scored JOIN dsh_memories m ON m\.id=scored\.memory_id WHERE scored\.score>=\? ORDER BY scored\.score DESC, scope DESC, m\.id LIMIT \?$/

export function memoryVectorQueryVariants(sql) {
  const match = vectorSqlShape.exec(sql)
  if (!match) throw new Error('Unexpected vector search SQL shape')
  const [, where, fields] = match
  return {
    fields,
    where,
    baseline: `SELECT ${fields}, 1-vec_distance_cosine(embedding,?) AS score FROM dsh_memories m WHERE ${where} AND score>=? ORDER BY score DESC, scope DESC, m.id LIMIT ?`,
    scanOnly: `SELECT count(*) AS n FROM dsh_memories m WHERE ${where}`,
    scoreFilter: `SELECT ${fields}, 1-vec_distance_cosine(embedding,?) AS score FROM dsh_memories m WHERE ${where} AND score>=?`,
    singleEvaluation: sql,
  }
}

function probeWrap(sql) {
  return sql.replace(/vec_distance_cosine\(([^()]*)\)/g, 'probe(vec_distance_cosine($1))')
}

function compactStats(stats) {
  return {
    p50Ms: +stats.p50Ms.toFixed(3),
    p95Ms: +stats.p95Ms.toFixed(3),
    p99Ms: +stats.p99Ms.toFixed(3),
  }
}

function timeOperation(op, warmup, iterations) {
  for (let i = 0; i < warmup; i++) op()
  const samples = []
  for (let i = 0; i < iterations; i++) {
    const start = process.hrtime.bigint()
    op()
    samples.push(Number(process.hrtime.bigint() - start))
  }
  return compactStats(wallStats(samples))
}

function searchWithPrepared(store, options, statement, args) {
  const db = store.db
  const prepare = db.prepare.bind(db)
  db.prepare = () => ({ all: () => statement.all(...args) })
  try { return store.search(options) } finally { db.prepare = prepare }
}

// Diagnostic-only probe: compare the previous two-reference alias SQL with the
// single-evaluation CTE variant on a small disposable synthetic fixture. It
// never touches the scale benchmark contract or any live profile/store.
export async function measureMemoryDiagnostics({ records = 500, dimension = 64, warmup = 2, iterations = 15, limit = 10, minScore = 0.75 } = {}) {
  if (!Number.isSafeInteger(records) || records < 2 || records > 5000) throw Error('diag records must be 2..5000')
  if (!Number.isSafeInteger(dimension) || dimension < 2 || dimension > 1024) throw Error('diag dimension must be 2..1024')
  if (!Number.isSafeInteger(warmup) || warmup < 0 || warmup > 100) throw Error('diag warmup must be 0..100')
  if (!Number.isSafeInteger(iterations) || iterations < 1 || iterations > 1000) throw Error('diag iterations must be 1..1000')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > records) throw Error('diag limit must be 1..records')
  if (typeof minScore !== 'number' || !Number.isFinite(minScore)) throw Error('diag minScore must be finite')
  const startedAt = performance.now()
  const dir = mkdtempSync(join(tmpdir(), 'compute-memory-diag-'))
  let store
  try {
    store = openStore(join(dir, 'fixture.db'))
    const { db } = store
    const runtime = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get()
    const random = mulberry32(2)
    const vector = new Float32Array(dimension)
    const blob = Buffer.from(vector.buffer)
    let queryVector
    for (let i = 0; i < records; i++) {
      for (let j = 0; j < dimension; j++) vector[j] = random()
      if (!i) queryVector = Buffer.from(blob)
      const group = ['alpha', 'bravo', 'charlie'][i % 3]
      const project = i % 4 === 0 ? { key: 'fixture', path: 'synthetic-fixture' } : null
      store.save('doc' + i + ' ' + group, ['synthetic', group], blob, project, null, null)
    }
    const options = searchOptions(queryVector, 'semantic', { scope: 'all', key: 'fixture', limit, minScore })

    const calls = []
    const originalPrepare = db.prepare.bind(db)
    db.prepare = sql => {
      const statement = originalPrepare(sql)
      return {
        all(...args) {
          calls.push({ sql, args })
          return statement.all(...args)
        },
      }
    }
    let firstSearchRows
    try { firstSearchRows = store.search(options) } finally { db.prepare = originalPrepare }
    const vectorCall = calls.find(call => call.sql.includes('WITH scored AS MATERIALIZED'))
    if (!vectorCall) throw new Error('Semantic search did not prepare the vector query')
    const variants = memoryVectorQueryVariants(vectorCall.sql)
    const sqlArgs = vectorCall.args
    const whereArgs = sqlArgs.slice(1, -2)
    const filterArgs = [sqlArgs[0], ...whereArgs, sqlArgs[sqlArgs.length - 2]]

    const baselineStmt = db.prepare(variants.baseline)
    const singleStmt = db.prepare(variants.singleEvaluation)
    const filterStmt = db.prepare(variants.scoreFilter)
    const scanStmt = db.prepare(variants.scanOnly)
    const baselineRows = baselineStmt.all(...sqlArgs)
    const singleRows = singleStmt.all(...sqlArgs)
    const filterRows = filterStmt.all(...filterArgs)
    const scanRow = scanStmt.get(...whereArgs)
    const baselineSearchRows = searchWithPrepared(store, options, baselineStmt, sqlArgs)
    const singleSearchRows = store.search(options)
    const rawParity = digestValue(baselineRows) === digestValue(singleRows)
    const searchParity = digestValue(baselineSearchRows) === digestValue(singleSearchRows)
    if (!rawParity || !searchParity) throw new Error('Diagnostic parity failure')

    let probeCalls = 0
    db.function('probe', { deterministic: true }, value => { probeCalls++; return value })
    const countInvocations = (sql, args) => {
      probeCalls = 0
      db.prepare(probeWrap(sql)).all(...args)
      return probeCalls
    }
    const invocationCounts = {
      scanOnly: 0,
      currentScoreFilter: countInvocations(variants.scoreFilter, filterArgs),
      currentTwoReference: countInvocations(variants.baseline, sqlArgs),
      singleEvaluation: countInvocations(variants.singleEvaluation, sqlArgs),
    }

    const fullCurrentSemantic = timeOperation(
      () => searchWithPrepared(store, options, baselineStmt, sqlArgs), warmup, iterations)
    const fullOptimizedSearch = timeOperation(() => store.search(options), warmup, iterations)
    const scanOnly = timeOperation(() => scanStmt.get(...whereArgs), warmup, iterations)
    const scoreFilter = timeOperation(() => filterStmt.all(...filterArgs), warmup, iterations)
    // `baseline` is the pre-change two-reference SQL (score filter + ORDER BY/LIMIT),
    // so name it by that shape rather than as an isolated order+limit stage.
    const twoReference = timeOperation(() => baselineStmt.all(...sqlArgs), warmup, iterations)
    const singleEvaluation = timeOperation(() => singleStmt.all(...sqlArgs), warmup, iterations)
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + variants.singleEvaluation).all(...sqlArgs).map(row => row.detail)
    const baselinePlan = db.prepare('EXPLAIN QUERY PLAN ' + variants.baseline).all(...sqlArgs).map(row => row.detail)
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Integrity failure')

    return {
      scale: 'diag',
      records,
      dimension,
      seed: 2,
      query: options.query,
      scope: options.scope,
      limit,
      minScore,
      config: { warmup, iterations },
      environment: {
        node: process.version,
        platform: platform(),
        arch: arch(),
        sqlite: runtime.sqlite,
        vec: runtime.vec,
      },
      rows: {
        scanned: scanRow.n,
        scoreFiltered: filterRows.length,
        returned: singleRows.length,
        baselineReturned: baselineRows.length,
        firstSearchReturned: firstSearchRows.length,
      },
      invocationCounts,
      timingsMs: {
        fullCurrentSemantic,
        scanOnly,
        scoreFilter,
        twoReference,
        singleEvaluation,
        fullOptimizedSearch,
      },
      parity: { rawSql: rawParity, fullSearch: searchParity },
      plans: { baseline: baselinePlan, singleEvaluation: plan },
      elapsedMs: +(performance.now() - startedAt).toFixed(3),
    }
  } finally {
    try { store?.db.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let report
  if (args.length === 0) report = await measureMemoryScale('smoke')
  else if (args.length === 1 && args[0] === '--100k') report = await measureMemoryScale('100k')
  else if (args.length === 1 && args[0] === '--diag') report = await measureMemoryDiagnostics()
  else if (args.length === 1 && /^--diag=[0-9]+$/.test(args[0])) {
    report = await measureMemoryDiagnostics({ records: Number(args[0].slice('--diag='.length)) })
  } else throw Error('Usage: node scripts/compute-memory-scale.mjs [--100k | --diag[=records]]')
  console.log(JSON.stringify(report, null, 2))
}
