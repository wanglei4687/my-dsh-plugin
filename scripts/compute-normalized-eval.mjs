// Opt-in source benchmark: does pre-normalized dot-product retrieval
// (vec_distance_l2 on unit vectors, scored as 1 - d*d/2) beat
// vec_distance_cosine for exact 100K retrieval, and at what score/order parity?
// Development only. No production store, default, schema, write path, live
// profile or provider is changed.
import { mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { tmpdir, cpus, platform, arch, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../dsh-memory/storage-sqlite.js'
import { digestValue, measureGroup, mulberry32, searchOptions, sqliteArtifacts } from './compute-profile.mjs'
import { memoryVectorQueryVariants } from './compute-memory-scale.mjs'

const diskBytes = 2 * 1024 ** 3
const timeMs = 480_000

function normalize(v) {
  let sum = 0
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i]
  const norm = Math.sqrt(sum)
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] /= norm
  return v
}

export async function measureNormalizedEval(scale) {
  if (scale !== 'smoke' && scale !== '100k') throw Error('Expected smoke or 100k')
  const large = scale === '100k'
  const records = large ? 100_000 : 100
  const dimension = 1024
  const config = large ? { warmup: 5, iterations: 100 } : { warmup: 1, iterations: 3 }
  const startedAt = performance.now()
  const fs = statfsSync(tmpdir())
  if (large && fs.bavail * fs.bsize < diskBytes) throw Error('Insufficient temporary disk space')
  const dir = mkdtempSync(join(tmpdir(), 'compute-normalized-'))
  const path = join(dir, 'fixture.db')
  let peakSampledBytes = 0
  let store
  function checkBudget() {
    const bytes = Object.values(sqliteArtifacts([path])).reduce((a, b) => a + b, 0)
    peakSampledBytes = Math.max(peakSampledBytes, bytes)
    if (bytes > diskBytes || performance.now() - startedAt > timeMs) throw Error('Run exceeded budget')
  }
  try {
    store = openStore(path)
    const random = mulberry32(1)
    const vector = new Float32Array(dimension)
    let queryVector
    for (let i = 0; i < records; i++) {
      for (let j = 0; j < dimension; j++) vector[j] = random()
      normalize(vector)
      const blob = Buffer.from(vector.buffer)
      if (!i) queryVector = Buffer.from(blob)
      const group = ['alpha', 'bravo', 'charlie'][i % 3]
      store.save('doc' + i + ' ' + group, ['synthetic', 'group' + (i % 4)], blob, null, null, null)
      if (i % 500 === 0) checkBudget()
    }
    checkBudget()
    store.db.close()
    store = openStore(path)
    const db = store.db
    const runtime = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get()
    const count = db.prepare('SELECT count(*) AS n FROM dsh_memories WHERE length(embedding)=?').get(dimension * 4)
    if (count.n !== records) throw Error('Invalid fixture')

    // Capture the exact single-evaluation vector SQL + frozen args from the real store.
    const calls = []
    const originalPrepare = db.prepare.bind(db)
    db.prepare = sql => {
      const stmt = originalPrepare(sql)
      return { all(...args) { calls.push({ sql, args }); return stmt.all(...args) } }
    }
    let firstSearchRows
    try { firstSearchRows = store.search(searchOptions(queryVector, 'semantic')) } finally { db.prepare = originalPrepare }
    const vectorCall = calls.find(call => call.sql.includes('WITH scored AS MATERIALIZED'))
    if (!vectorCall) throw Error('Semantic search did not prepare the vector query')
    const cosineSql = vectorCall.sql
    const args = vectorCall.args
    const { fields, where } = memoryVectorQueryVariants(cosineSql)
    // On unit vectors, cosine(a,b) = 1 - |a-b|^2/2. Compute l2 once per row in
    // the materialized CTE, then square the stored distance in the outer query
    // (cheap float math, no second vec call).
    const l2Sql = `WITH scored AS MATERIALIZED (SELECT m.id AS memory_id, vec_distance_l2(embedding,?) AS d FROM dsh_memories m WHERE ${where})
SELECT ${fields}, 1 - scored.d*scored.d/2 AS score FROM scored JOIN dsh_memories m ON m.id=scored.memory_id WHERE (1 - scored.d*scored.d/2) >= ? ORDER BY score DESC, scope DESC, m.id LIMIT ?`

    const cosineStmt = db.prepare(cosineSql)
    const l2Stmt = db.prepare(l2Sql)
    const cosineRows = cosineStmt.all(...args)
    const l2Rows = l2Stmt.all(...args)
    const maxScoreDiff = Math.max(...cosineRows.map((r, i) => Math.abs(r.score - l2Rows[i].score)))
    const idsIdentical = JSON.stringify(cosineRows.map(r => r.id)) === JSON.stringify(l2Rows.map(r => r.id))
    if (JSON.stringify(cosineRows.map(r => r.id)) !== JSON.stringify(firstSearchRows.map(r => r.id)))
      throw Error('Captured SQL anchor differs from store.search')

    const cosine = await measureGroup(() => cosineStmt.all(...args), config)
    const l2 = await measureGroup(() => l2Stmt.all(...args), config)
    checkBudget()
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Integrity failure')

    return {
      scale, records, dimension, seed: 1, query: 'alpha', limit: 10, minScore: 0, config,
      budget: { diskBytes, timeMs }, peakSampledBytes, elapsedMs: performance.now() - startedAt,
      environment: { node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0].model,
        totalMemoryBytes: totalmem(), ...runtime },
      sql: { cosineSql, l2Sql, sha256: digestValue({ cosineSql, l2Sql }) },
      parity: { idsIdentical, maxScoreDiff, returned: cosineRows.length, ids: cosineRows.map(r => r.id) },
      cosine: { wall: cosine.wall, eventLoopP99Ms: cosine.eventLoopDelayMs.p99 },
      l2: { wall: l2.wall, eventLoopP99Ms: l2.eventLoopDelayMs.p99 },
      reduction: {
        p50Ms: cosine.wall.p50Ms - l2.wall.p50Ms,
        p95Ms: cosine.wall.p95Ms - l2.wall.p95Ms,
        p99Ms: cosine.wall.p99Ms - l2.wall.p99Ms,
      },
    }
  } finally {
    try { store?.db.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--100k')) throw Error('Usage: node scripts/compute-normalized-eval.mjs [--100k]')
  const report = await measureNormalizedEval(args.length ? '100k' : 'smoke')
  console.log(JSON.stringify(report, null, 2))
}
