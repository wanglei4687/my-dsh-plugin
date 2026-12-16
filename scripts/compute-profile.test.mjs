import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'

import {
  SCHEMA_VERSION, WORKLOAD_IDS, MAX_ITERATIONS, MAX_WARMUP, MAX_SEED,
  parseArgs, percentile, wallStats, stableStringify, digestValue,
  runProfile, DATASET_SHAPES, compareMemory, repeatWrites, pairedChanges,
} from './compute-profile.mjs'

// ---------------------------------------------------------------------------
// Argument bounds
// ---------------------------------------------------------------------------

test('parseArgs rejects unknown arguments', () => {
  assert.equal(parseArgs(['--bogus', '1']).error, 'Unknown argument: --bogus')
  assert.equal(parseArgs(['x']).error, 'Unknown argument: x')
  assert.ok(parseArgs(['--scale']).error) // missing value
  assert.ok(parseArgs(['--scale', 'huge']).error)
})

test('parseArgs rejects unsafe iterations and warmup', () => {
  assert.ok(parseArgs(['--iterations', '0']).error)
  assert.ok(parseArgs(['--iterations', String(MAX_ITERATIONS + 1)]).error)
  assert.ok(parseArgs(['--iterations', '1.5']).error)
  assert.ok(parseArgs(['--warmup', String(MAX_WARMUP + 1)]).error)
  assert.ok(parseArgs(['--warmup', '-1']).error)
  assert.ok(parseArgs(['--seed', String(MAX_SEED + 1)]).error)
})

test('parseArgs accepts valid bounded options', () => {
  const { opts, error } = parseArgs(['--scale', 'baseline', '--workloads', 'context,routing', '--iterations', '20', '--seed', '7'])
  assert.equal(error, undefined)
  assert.equal(opts.scale, 'baseline')
  assert.deepEqual(opts.workloads, ['context', 'routing'])
  assert.equal(opts.iterations, 20)
  assert.equal(opts.seed, 7)
})

test('parseArgs rejects unknown workloads', () => {
  assert.ok(parseArgs(['--workloads', 'context,nope']).error)
  assert.ok(parseArgs(['--workloads', '']).error)
})

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

test('percentile matches ceil-index convention and edges', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2) // ceil(2)-1 = index 1
  assert.equal(percentile([1, 2, 3, 4, 5], 0.95), 5) // ceil(4.75)-1 = index 4
  assert.equal(percentile([], 0.5), null)
  assert.equal(percentile([7], 0.5), 7)
  assert.equal(percentile([1, 2, 3], 0), 1)
  assert.equal(percentile([1, 2, 3], 1), 3)
})

test('wallStats computes deterministic summary', () => {
  const s = wallStats([1_000_000, 2_000_000, 3_000_000]) // 1ms, 2ms, 3ms
  assert.equal(s.samples, 3)
  assert.equal(s.minMs, 1)
  assert.equal(s.maxMs, 3)
  assert.equal(s.p50Ms, 2)
  assert.equal(s.totalMs, 6)
  assert.ok(s.throughputPerSecond > 0)
})

// ---------------------------------------------------------------------------
// Digest determinism
// ---------------------------------------------------------------------------

test('stableStringify and digestValue are deterministic and order-independent', () => {
  assert.equal(stableStringify({ b: 1, a: [2, 3] }), '{"a":[2,3],"b":1}')
  const a = digestValue({ z: 1, a: 'x' })
  const b = digestValue({ a: 'x', z: 1 })
  assert.equal(a, b)
  assert.match(a, /^[0-9a-f]{64}$/)
})

// ---------------------------------------------------------------------------
// Direct API option validation
// ---------------------------------------------------------------------------

test('runProfile rejects unknown and empty workloads', async () => {
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context', 'not-real'] }), /Unknown workload: not-real/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: [] }), /workloads must be a non-empty array/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: 'context' }), /workloads must be a non-empty array/)
})

test('runProfile rejects invalid scale', async () => {
  await assert.rejects(runProfile({ scale: 'huge', workloads: ['context'] }), /Invalid scale/)
  await assert.rejects(runProfile({ scale: 'baseline ', workloads: ['context'] }), /Invalid scale/)
})

test('runProfile rejects out-of-range and non-integer numeric options', async () => {
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], iterations: 0 }), /iterations/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], iterations: 1.5 }), /iterations/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], iterations: MAX_ITERATIONS + 1 }), /iterations/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], warmup: -1 }), /warmup/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], warmup: MAX_WARMUP + 1 }), /warmup/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], seed: MAX_SEED + 1 }), /seed/)
  await assert.rejects(runProfile({ scale: 'smoke', workloads: ['context'], seed: 0.5 }), /seed/)
})

// ---------------------------------------------------------------------------
// Smoke run through all four real workloads
// ---------------------------------------------------------------------------

test('smoke run profiles all four real workloads with correct digests', async () => {
  const { report, tmpDir } = await runProfile({ scale: 'smoke', seed: 1, workloads: WORKLOAD_IDS.slice() })

  assert.equal(report.schemaVersion, SCHEMA_VERSION)
  assert.deepEqual(report.run.config.workloads, WORKLOAD_IDS)
  for (const wl of WORKLOAD_IDS) assert.ok(report.workloads[wl], 'missing workload ' + wl)

  // Context: plan() found 12 candidates and predicted 1440 chars of savings.
  assert.deepEqual(report.workloads.context.checked.plan, { candidates: 12, estimatedSavings: 1440, partial: false })

  // Routing: tier strategy selects deepseek-v4-pro over the cheap flash route.
  assert.deepEqual(report.workloads.routing.checked.route, { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
  assert.equal(report.workloads.routing.checked.selection.actualStrategy, 'tier')
  assert.deepEqual(report.workloads.routing.checked.ranking[1].reasons, ['tier'])

  // Memory: keyword path returns the deterministic 'alpha' matches (id asc on bm25 tie),
  // semantic path ranks the exact-vector record first with cosine 1, hybrid merges both.
  const mem = report.workloads.memory.checked
  assert.deepEqual(mem.keyword.map(r => r.id).slice(0, 3), ['1', '4', '7'])
  assert.equal(mem.keyword[0].matchedBy[0], 'keyword')
  assert.equal(mem.semantic[0].id, '1')
  assert.equal(mem.semantic[0].score, 1)
  assert.deepEqual(mem.hybrid[0].matchedBy, ['vector', 'keyword'])
  assert.equal(mem.hybrid[0].id, '1')

  // Observability: one completed turn, two model attempts, deterministic tokens.
  assert.deepEqual(report.workloads.observability.checked.turns, { completed: 1, error: 0, aborted: 0, incomplete: 0, other: 0 })
  assert.equal(report.workloads.observability.checked.attempts, 2)
  assert.deepEqual(report.workloads.observability.checked.tokens, { input: 1200, output: 600, total: 1800 })

  // Metric coverage: every workload has wall/cpu/rss/event-loop metrics and a digest.
  for (const wl of WORKLOAD_IDS) {
    const w = report.workloads[wl]
    assert.match(w.digest.value, /^[0-9a-f]{64}$/)
    assert.equal(w.digest.algorithm, 'sha256')
    assert.ok(w.totalUnits >= 1)
    for (const g of Object.values(w.groups)) {
      assert.equal(g.wall.samples, g.iterations)
      assert.ok(g.wall.p50Ms !== null)
      assert.ok(g.wall.p95Ms !== null)
      assert.ok(g.wall.p99Ms !== null)
      assert.ok(Number.isFinite(g.cpu.userMs))
      assert.ok(Number.isFinite(g.cpu.systemMs))
      assert.ok(Number.isFinite(g.rss.maxSampledBytes))
      assert.ok(Number.isFinite(g.eventLoopDelayMs.max))
      assert.ok(typeof g.resourceCounters.fsRead === 'number')
      assert.ok(typeof g.resourceCounters.fsWrite === 'number')
    }
  }

  // SQLite artifacts recorded for the two database-backed workloads.
  assert.ok(report.workloads.memory.sqliteArtifactBytes && report.workloads.memory.sqliteArtifactBytes['mem.db'] > 0)
  assert.ok(report.workloads.observability.sqliteArtifactBytes && report.workloads.observability.sqliteArtifactBytes['obs.db'] > 0)
  assert.equal(report.workloads.context.sqliteArtifactBytes, null)
  assert.equal(report.workloads.routing.sqliteArtifactBytes, null)

  // Cleanup: temporary directory removed; report contains no temp absolute path.
  assert.equal(existsSync(tmpDir), false)
  const serialized = JSON.stringify(report)
  assert.ok(!serialized.includes(tmpDir), 'report must not include temp absolute path')
})

// ---------------------------------------------------------------------------
// Baseline run scales every dataset and cleans up
// ---------------------------------------------------------------------------

test('baseline run scales all datasets, hits real caps, and cleans up', async () => {
  const { report, tmpDir } = await runProfile({ scale: 'baseline', seed: 1, workloads: WORKLOAD_IDS.slice(), iterations: 5, warmup: 1 })

  assert.equal(report.run.scale, 'baseline')
  const shapes = report.run.config.datasetShapes

  // The reported dataset shapes are the baseline shapes, and they are exact.
  assert.deepEqual(shapes.memory, DATASET_SHAPES.baseline.memory)
  assert.deepEqual(shapes.observability, DATASET_SHAPES.baseline.observability)
  assert.deepEqual(shapes.routing, DATASET_SHAPES.baseline.routing)
  assert.equal(shapes.memory.records, 2000)
  assert.equal(shapes.memory.dimension, 64)
  assert.equal(shapes.observability.turns, 2000)
  assert.equal(shapes.routing.candidates, 128)

  // Context: two deterministic cases — one hitting the 4096-event/256-node/32-candidate
  // bounds, and one hitting the 500000-char bound.
  const ctx = report.workloads.context.checked
  assert.deepEqual(ctx.candidateBound, { candidates: 32, estimatedSavings: 384000, partial: true })
  assert.deepEqual(ctx.charBound, { candidates: 5, estimatedSavings: 485000, partial: true })
  assert.deepEqual(Object.keys(report.workloads.context.groups).sort(), ['candidateBound', 'charBound'])

  // Memory: 2000 records still yield the deterministic anchor results.
  const mem = report.workloads.memory.checked
  assert.deepEqual(mem.keyword.map(r => r.id).slice(0, 3), ['1', '4', '7'])
  assert.equal(mem.semantic[0].id, '1')
  assert.equal(mem.semantic[0].score, 1)
  assert.equal(mem.hybrid[0].id, '1')

  // Observability: 2000 completed turns, 4000 model attempts, 4000 tools, exact tokens.
  const obs = report.workloads.observability.checked
  assert.equal(obs.turns.completed, 2000)
  assert.equal(obs.attempts, 4000)
  assert.equal(obs.decisionCostSamples, 2000)
  assert.deepEqual(obs.tokens, { input: 2000 * 1200, output: 2000 * 600, total: 2000 * 1800 })

  // Routing: 128 candidates ranked, tier strategy still selects deepseek-v4-pro.
  const rout = report.workloads.routing.checked
  assert.deepEqual(rout.route, { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
  assert.equal(rout.ranking.length, 128)

  // Every measured group ran with the overridden iteration count.
  for (const wl of WORKLOAD_IDS) {
    for (const g of Object.values(report.workloads[wl].groups)) {
      assert.equal(g.wall.samples, 5)
    }
  }

  // Cleanup: temporary directory removed; report carries no temp absolute path.
  assert.equal(existsSync(tmpDir), false)
  assert.ok(!JSON.stringify(report).includes(tmpDir), 'report must not include temp absolute path')
})

test('CMP-00A is opt-in and rejects overrides of its paired protocol', async () => {
  assert.equal(parseArgs([]).opts.compareMemory, undefined)
  assert.equal(parseArgs(['--compare-memory']).opts.compareMemory, true)
  for (const [key, value] of [['seed', '1'], ['iterations', '2'], ['warmup', '0'], ['workloads', 'memory']]) {
    assert.match(parseArgs(['--' + key, value, '--compare-memory']).error, /fixed presets/)
  }
  await assert.rejects(compareMemory('other'), /Invalid comparison/)
})

test('CMP-00A takes the median of paired changes and flags direction changes', () => {
  const variant = p95Ms => ({ groups: { hybrid: { wall: { p95Ms } } } })
  const pairs = [[100, 50], [10, 11], [40, 10]].map(([a, b]) => ({ original: variant(a), candidate: variant(b) }))
  assert.deepEqual(pairedChanges(pairs).hybrid, { reductionMs: 30, reductionPercent: 50, consistentDirection: false })
})

test('CMP-00A checks both real WAL query plans, exact rows, replay and edge cases', async () => {
  const report = await compareMemory('smoke')
  const [{ original, candidate }] = report.pairs
  assert.deepEqual(candidate.digests, original.digests)
  assert.equal(Object.keys(original.digests).length, 4)
  for (const variant of [original, candidate]) {
    assert.equal(variant.environment.journal, 'wal')
    assert.deepEqual(Object.keys(variant.groups), ['keyword', 'semantic', 'hybrid', 'strict', 'save', 'update'])
    for (const group of Object.values(variant.groups)) assert.equal(group.wall.samples, 2)
    const branches = variant.diagnostics.hybrid.branches
    assert.deepEqual(branches.map(b => b.channel), ['vector', 'fts'])
    for (const branch of branches) {
      assert.ok(branch.rows > 0)
      // Both schemas can now resolve conflicts through the original index.
      // The optional expression index may still serve the outer scan.
      assert.ok(branch.plan.some(line => /SEARCH x .*memories_lineage .*project_key=\? AND lineage_id=\?/.test(line)))
      assert.ok(branch.plan.some(line => /SEARCH root USING INTEGER PRIMARY KEY/.test(line)))
      if (variant === original) assert.ok(branch.plan.every(line => !line.includes('cmp_active_lineage')))
    }
  }
  assert.equal(original.disk.buildWalBytes, 0)
  assert.ok(candidate.disk.buildWalBytes > 0)
  assert.equal(report.hybridJsReplay.candidate.samples, 30)
  assert.equal(report.parity[0].comparisons, 44)
  assert.deepEqual(report.parity[0].historicalIds, ['27'])
  // Row 4 wins on keyword rank but falls below the best semantic score minus 0.03.
  assert.deepEqual(report.parity[0].ordinaryIds, ['2', '4', '1', '3', '5', '7', '6'])
  assert.deepEqual(report.parity[0].thresholdIds, ['2', '1', '3', '4', '5', '7'])
  assert.ok(!JSON.stringify(report).includes('cmp-00a-'))
})

test('CMP-00A write recheck uses fresh clones and does not repeat read timings', async () => {
  const { pairs, changes } = await repeatWrites('smoke')
  assert.deepEqual(Object.keys(changes), ['save', 'update'])
  assert.equal(pairs[0].original.reopenHybridMs, null)
  assert.equal(pairs[0].candidate.groups.update.wall.samples, 2)
})
