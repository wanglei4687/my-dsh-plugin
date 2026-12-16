import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../dsh-memory/storage-sqlite.js'
import { diagnose, digestValue, searchOptions } from './compute-profile.mjs'
import { measureMemoryDiagnostics, measureMemoryScale, memoryVectorQueryVariants } from './compute-memory-scale.mjs'

const cli = fileURLToPath(new URL('./compute-memory-scale.mjs', import.meta.url))

test('large run requires a single explicit flag', async () => {
  for (const value of [undefined, 'baseline', 100000, '../store']) {
    await assert.rejects(measureMemoryScale(value), /Expected smoke or 100k/)
  }
  for (const args of [['--100k', '--100k'], ['--100K'], ['--path', 'mem.db'], ['--diag', '1'], ['--diag=abc']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Usage:/)
  }
})

test('default scale CLI runs small real searches and removes all fixture files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-scale-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [cli], {
    encoding: 'utf8', env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(dir), [])
  assert.ok(!result.stdout.includes(dir))
  const report = JSON.parse(result.stdout)
  assert.equal(report.scale, 'smoke')
  assert.equal(report.records, 100)
  assert.equal(report.dimension, 1024)
  assert.ok(report.peakSampledBytes > 0 && report.peakSampledBytes < report.budget.diskBytes)
  assert.deepEqual(Object.keys(report.groups), ['keyword', 'semantic', 'hybrid'])
  for (const group of Object.values(report.groups)) {
    assert.equal(group.wall.samples, 3)
    assert.equal(group.ids.length, 10)
    assert.equal(new Set(group.ids).size, 10)
    assert.equal(group.ids[0], '1')
    for (const branch of group.diagnostics.branches) {
      assert.ok(branch.plan.some(line => line.includes('project_key=? AND lineage_id=?')))
    }
  }
  assert.deepEqual(report.groups.hybrid.diagnostics.branches.map(b => b.channel), ['vector', 'fts'])
  assert.deepEqual(report.groups.keyword.diagnostics.branches[0].cosineOpcodeAddresses, [])
  assert.ok(report.groups.semantic.diagnostics.branches[0].cosineOpcodeAddresses.length > 0)
})

test('diagnostics replace alias re-evaluation with one cosine call per scanned row', async () => {
  const report = await measureMemoryDiagnostics({ records: 120, dimension: 8, warmup: 1, iterations: 3 })
  assert.equal(report.scale, 'diag')
  assert.equal(report.parity.rawSql, true)
  assert.equal(report.parity.fullSearch, true)
  assert.equal(report.invocationCounts.scanOnly, 0)
  assert.equal(report.invocationCounts.currentScoreFilter, report.rows.scanned + report.rows.scoreFiltered)
  assert.equal(report.invocationCounts.currentTwoReference, report.rows.scanned + report.rows.scoreFiltered)
  assert.equal(report.invocationCounts.singleEvaluation, report.rows.scanned)
  assert.ok(report.invocationCounts.singleEvaluation < report.invocationCounts.currentTwoReference)
  assert.ok(report.rows.scoreFiltered > 0 && report.rows.scoreFiltered < report.rows.scanned)
  assert.equal(report.rows.returned, report.limit)
  assert.equal(report.rows.baselineReturned, report.limit)
  assert.ok(report.plans.singleEvaluation.includes('MATERIALIZE scored'))
  assert.ok(report.plans.singleEvaluation.some(line => line.includes('project_key=? AND lineage_id=?')))
  assert.ok(!report.plans.baseline.includes('MATERIALIZE scored'))
  for (const timing of Object.values(report.timingsMs)) {
    assert.ok(timing.p50Ms >= 0 && timing.p95Ms >= 0 && timing.p99Ms >= 0)
  }
})

test('diag CLI runs a small default fixture and removes all temporary files', t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-scale-diag-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const result = spawnSync(process.execPath, [cli, '--diag'], {
    encoding: 'utf8', env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(dir), [])
  assert.ok(!result.stdout.includes(dir))
  const report = JSON.parse(result.stdout)
  assert.equal(report.scale, 'diag')
  assert.equal(report.records, 500)
  assert.equal(report.rows.returned, report.limit)
  assert.equal(report.invocationCounts.singleEvaluation, report.rows.scanned)
  assert.ok(report.invocationCounts.currentTwoReference > report.invocationCounts.singleEvaluation)
})

test('vector branch parity, bounded top-K, threshold and tie ordering', t => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-vector-parity-'))
  const store = openStore(join(dir, 'fixture.db'))
  t.after(() => {
    try { store.db.close() } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  const dimension = 4
  const vector = (...values) => {
    const out = new Float32Array(dimension)
    values.forEach((value, i) => { out[i] = value })
    return Buffer.from(out.buffer)
  }
  const q = vector(1, 0, 0, 0)
  const project = { key: 'p', path: 'synthetic-fixture' }
  store.save('alpha one', ['synthetic'], q, null, null, null)
  store.save('alpha two', ['synthetic'], q, project, null, null)
  store.save('alpha three', ['synthetic'], q, null, null, null)
  store.save('alpha four', ['synthetic'], vector(0.6, 0.8, 0, 0), null, null, null)
  store.save('alpha five', ['synthetic'], vector(0, 1, 0, 0), null, null, null)
  store.save('alpha six', ['synthetic'], q, { key: 'other', path: 'synthetic-fixture' }, null, null)
  store.save('alpha archived', ['synthetic'], q, null, null, null)
  store.archive('7', null)

  function captureSearch(options) {
    const prepare = store.db.prepare.bind(store.db)
    const capture = []
    store.db.prepare = sql => {
      const statement = prepare(sql)
      return { all(...args) {
        if (sql.includes('WITH scored AS MATERIALIZED')) capture.push({ sql, args })
        return statement.all(...args)
      } }
    }
    try {
      const rows = store.search(options)
      return { rows, vectorCall: capture[0] }
    } finally { delete store.db.prepare }
  }

  function baselineSearch(options, vectorSql) {
    const prepare = store.db.prepare.bind(store.db)
    const baseline = prepare(memoryVectorQueryVariants(vectorSql).baseline)
    store.db.prepare = sql => sql.includes('WITH scored AS MATERIALIZED')
      ? { all: (...args) => baseline.all(...args) }
      : prepare(sql)
    try { return store.search(options) } finally { delete store.db.prepare }
  }

  const options = searchOptions(q, 'semantic', { scope: 'all', key: 'p', limit: 2, minScore: 0.9 })
  const captured = captureSearch(options)
  assert.ok(captured.vectorCall, 'semantic search must prepare the vector query')
  assert.equal((captured.vectorCall.sql.match(/vec_distance_cosine\(/g) ?? []).length, 1)
  const variant = memoryVectorQueryVariants(captured.vectorCall.sql)
  assert.ok(!variant.baseline.includes('WITH scored AS MATERIALIZED'))
  assert.ok(variant.singleEvaluation.includes('WITH scored AS MATERIALIZED'))
  const plan = diagnose(store, options).branches.find(branch => branch.channel === 'vector').plan
  assert.ok(plan.includes('MATERIALIZE scored'))
  assert.ok(plan.includes('SCAN scored'))
  assert.ok(plan.some(line => line.includes('project_key=? AND lineage_id=?')))

  const cases = [
    { name: 'tie top-K', options: { scope: 'all', key: 'p', limit: 2, minScore: 0.9 }, expected: ['2', '1'] },
    { name: 'threshold', options: { scope: 'all', key: 'p', limit: 10, minScore: 0.5 }, expected: ['2', '1', '3', '4'] },
    { name: 'project scope', options: { scope: 'project', key: 'p', limit: 10, minScore: 0.5 }, expected: ['2'] },
    { name: 'global scope', options: { scope: 'global', key: null, limit: 10, minScore: 0.5 }, expected: ['1', '3', '4'] },
    { name: 'archived visibility', options: { archived: true, scope: 'all', key: 'p', limit: 10, minScore: 0.5 }, expected: ['7'] },
  ]
  for (const mode of ['semantic', 'hybrid', 'strict']) {
    for (const entry of cases) {
      const current = searchOptions(q, mode, entry.options)
      const optimized = captureSearch(current)
      assert.ok(optimized.vectorCall, mode + ' search must prepare the vector query')
      const old = baselineSearch(current, optimized.vectorCall.sql)
      assert.equal(digestValue(optimized.rows), digestValue(old), `${mode}: ${entry.name}`)
      if (mode === 'semantic') {
        assert.deepEqual(optimized.rows.map(row => row.id), entry.expected, entry.name)
        if (entry.name === 'tie top-K') assert.ok(optimized.rows.length <= current.limit)
      }
    }
  }
})
