#!/usr/bin/env node
// Development-only Node 26 ESM profiler for CMP-00 (compute engine baseline).
//
// Exercises the REAL current implementations with deterministic synthetic
// temporary fixtures: Context plan(), Memory openStore().search (keyword and
// vector/hybrid paths, fixed precomputed vectors — no embedding generation),
// Observability openDatabase().query({view:'overview'}) seeded through its
// public write() contract, and Routing selectV2().
//
// Every dataset has an explicit per-scale configuration (DATASET_SHAPES) that
// drives BOTH its builder and report.run.config.datasetShapes. Smoke stays tiny
// and fast; baseline materially scales every workload and records exact shapes.
//
// No production registration, no Rust, no network/provider/Desktop/live-profile
// access. Every database lives under mkdtemp and is removed on completion. The
// report never contains private content or absolute temporary paths.

import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, cpus, totalmem, platform, arch } from 'node:os'
import { basename, join, resolve, dirname } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { plan } from '../dsh-context/planner.js'
import { openStore } from '../dsh-memory/storage-sqlite.js'
import { openDatabase } from '../dsh-observability/database.js'
import { classify, selectV2 } from '../dsh-model-routing/intelligent-routing.js'

export const SCHEMA_VERSION = 1
export const WORKLOAD_IDS = ['context', 'memory', 'observability', 'routing']
export const MAX_ITERATIONS = 100000
export const MAX_WARMUP = 10000
export const MAX_SEED = 2147483647

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const IMPLEMENTATIONS = {
  context: 'dsh-context/planner.js#plan',
  memory: 'dsh-memory/storage-sqlite.js#openStore().search',
  observability: 'dsh-observability/database.js#openDatabase().query',
  routing: 'dsh-model-routing/intelligent-routing.js#selectV2',
}
const UNITS = {
  context: 'plan(session, pruner, meter, turn) invocation',
  memory: 'search({query, scope, mode, limit, minScore, vector}) invocation',
  observability: 'query({view:"overview"}) invocation',
  routing: 'selectV2(pool, req, profile, facts, opts, now) invocation',
}

// Explicit per-scale dataset configurations. Each workload builder consumes the
// exact same object that the report echoes under run.config.datasetShapes, so the
// reported shape is always the shape that was actually measured.
//
// Context runs one measured group per `case`. The 32-candidate cap and the
// 500000-char cap cannot fire in the same plan() call (the candidate cap breaks
// first), so the baseline defines two deterministic cases: one that exercises
// the 4096-event window, the 256-node cap and the 32-candidate cap, and one that
// exercises the 500000-char cap.
export const DATASET_SHAPES = {
  smoke: {
    context: {
      cases: [
        { name: 'plan', completedTurns: 3, resultsPerTurn: [12, 2, 2], openTurn: 1, contentChars: 240, prunedChars: 120 },
      ],
    },
    memory: { records: 40, dimension: 8, query: 'alpha', limit: 10, modes: ['keyword', 'semantic', 'hybrid'] },
    observability: { turns: 1, modelCalls: 2, toolCalls: 1, windowMs: [0, 2000] },
    routing: { candidates: 2 },
  },
  baseline: {
    context: {
      cases: [
        // 32 completed turns × 64 results/turn = 2048 surface nodes (>256) and
        // 4161 events (>4096), so both window and node caps set partial; the
        // 32-candidate cap stops the loop before the 500000-char cap (480000 chars).
        { name: 'candidateBound', completedTurns: 32, resultsPerTurn: 64, openTurn: 1, contentChars: 15000, prunedChars: 3000 },
        // 4 completed turns × 4 results/turn = 16 nodes; the sixth candidate
        // takes the character accumulator to 600000, above the 500000 cap.
        { name: 'charBound', completedTurns: 4, resultsPerTurn: 4, openTurn: 1, contentChars: 100000, prunedChars: 3000 },
      ],
    },
    // 2000 records (50x smoke) keeps the default baseline bounded while still
    // exercising real FTS + brute-force 64-dim vector + hybrid paths. This is
    // not a large-capacity claim or an isolated SQL-query-plan analysis.
    memory: { records: 2000, dimension: 64, query: 'alpha', limit: 10, modes: ['keyword', 'semantic', 'hybrid'] },
    observability: { turns: 2000, modelCalls: 2, toolCalls: 1, windowMs: [0, 22000] },
    routing: { candidates: 128 },
  },
}

export const SCALES = {
  smoke: { warmup: 3, iterations: 50 },
  baseline: { warmup: 5, iterations: 150 },
}

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------

export function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function digestValue(value, algorithm = 'sha256') {
  return createHash(algorithm).update(stableStringify(value)).digest('hex')
}

// Mulberry32: small, deterministic, seed-able PRNG for synthetic fixtures.
export function mulberry32(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function percentile(sorted, p) {
  if (!sorted.length) return null
  if (p <= 0) return sorted[0]
  if (p >= 1) return sorted[sorted.length - 1]
  return sorted[Math.ceil(sorted.length * p) - 1]
}

export function wallStats(nsValues) {
  const sorted = [...nsValues].sort((a, b) => a - b)
  const ms = sorted.map(n => n / 1e6)
  const totalMs = sorted.reduce((s, n) => s + n, 0) / 1e6
  return {
    samples: sorted.length,
    minMs: ms[0] ?? null,
    maxMs: ms[ms.length - 1] ?? null,
    totalMs,
    meanMs: sorted.length ? totalMs / sorted.length : null,
    p50Ms: percentile(ms, 0.5),
    p95Ms: percentile(ms, 0.95),
    p99Ms: percentile(ms, 0.99),
    throughputPerSecond: totalMs > 0 ? sorted.length / (totalMs / 1000) : null,
  }
}

// ---------------------------------------------------------------------------
// Argument parsing and bounds
// ---------------------------------------------------------------------------

function parseBoundInt(str, name, min, max) {
  if (!/^-?\d+$/.test(str)) return 'Invalid ' + name + ' (must be an integer): ' + str
  const n = Number(str)
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    return 'Unsafe ' + name + ' (expected ' + min + '..' + max + '): ' + str
  }
  return n
}

export function parseArgs(argv) {
  const opts = { scale: 'smoke', workloads: WORKLOAD_IDS.slice(), output: null, iterations: null, warmup: null, seed: 1, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { opts.help = true; continue }
    if (a === '--compare-memory') { opts.compareMemory = true; continue }
    if (!a.startsWith('--')) return { error: 'Unknown argument: ' + a }
    const val = argv[++i]
    if (val === undefined) return { error: 'Missing value for ' + a }
    let err
    switch (a) {
      case '--scale':
        if (!['smoke', 'baseline'].includes(val)) return { error: 'Invalid --scale (expected smoke|baseline): ' + val }
        opts.scale = val
        break
      case '--workloads': {
        const parts = val.split(',').map(s => s.trim()).filter(Boolean)
        if (!parts.length) return { error: 'Empty --workloads list' }
        for (const p of parts) if (!WORKLOAD_IDS.includes(p)) return { error: 'Unknown workload: ' + p }
        opts.workloads = [...new Set(parts)]
        break
      }
      case '--output': opts.output = val; break
      case '--iterations': err = parseBoundInt(val, '--iterations', 1, MAX_ITERATIONS); if (typeof err === 'string') return { error: err }; opts.iterations = err; break
      case '--warmup': err = parseBoundInt(val, '--warmup', 0, MAX_WARMUP); if (typeof err === 'string') return { error: err }; opts.warmup = err; break
      case '--seed': err = parseBoundInt(val, '--seed', 0, MAX_SEED); if (typeof err === 'string') return { error: err }; opts.seed = err; break
      default: return { error: 'Unknown argument: ' + a }
    }
  }
  if (opts.compareMemory && (opts.iterations !== null || opts.warmup !== null || argv.some(a => ['--seed', '--workloads'].includes(a)))) {
    return { error: 'Memory comparison uses fixed presets. Only --scale and --output are supported.' }
  }
  return { opts }
}

// ---------------------------------------------------------------------------
// Direct API option validation (mirrors parseArgs strictness)
// ---------------------------------------------------------------------------

function assertIntOption(value, name, min, max) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(name + ' must be a safe integer in ' + min + '..' + max + ': ' + value)
  }
}

// ---------------------------------------------------------------------------
// Environment facts (read-only, no side effects)
// ---------------------------------------------------------------------------

function gitInfo() {
  try {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    const rev = execFileSync('git', ['--no-optional-locks', 'rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8', env }).trim()
    const dirty = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8', env })
    return { rev: rev || null, dirty: dirty.length > 0 }
  } catch {
    return { rev: null, dirty: null }
  }
}

// ---------------------------------------------------------------------------
// Measurement loop
// ---------------------------------------------------------------------------

export async function measureGroup(op, { warmup, iterations }) {
  const yieldOnce = () => new Promise(r => setTimeout(r, 0))
  for (let i = 0; i < warmup; i++) {
    await op()
    await yieldOnce()
  }
  const eld = monitorEventLoopDelay({ resolution: 1 })
  const cpuStart = process.cpuUsage()
  const ruStart = process.resourceUsage()
  const rssSamples = [process.memoryUsage().rss]
  const wallNs = []
  eld.enable()
  try {
    for (let i = 0; i < iterations; i++) {
      const t0 = process.hrtime.bigint()
      await op()
      const t1 = process.hrtime.bigint()
      wallNs.push(Number(t1 - t0))
      rssSamples.push(process.memoryUsage().rss)
      await yieldOnce()
    }
  } finally {
    eld.disable()
  }
  const cpuEnd = process.cpuUsage()
  const ruEnd = process.resourceUsage()
  return {
    warmup,
    iterations,
    unitsPerIteration: 1,
    units: iterations,
    wall: wallStats(wallNs),
    cpu: { userMs: (cpuEnd.user - cpuStart.user) / 1000, systemMs: (cpuEnd.system - cpuStart.system) / 1000 },
    rss: { sampledBytes: rssSamples[0], maxSampledBytes: Math.max(...rssSamples) },
    maxRssRaw: ruEnd.maxRSS,
    resourceCounters: { fsRead: ruEnd.fsRead - ruStart.fsRead, fsWrite: ruEnd.fsWrite - ruStart.fsWrite },
    eventLoopDelayMs: {
      samples: typeof eld.count === 'number' ? eld.count : null,
      p50: eld.percentile(50) / 1e6,
      p95: eld.percentile(95) / 1e6,
      p99: eld.percentile(99) / 1e6,
      max: eld.max / 1e6,
    },
  }
}

// ---------------------------------------------------------------------------
// Workload fixtures (all synthetic, deterministic)
// ---------------------------------------------------------------------------

function buildContextFixture(shape, seed, tmpDir) {
  void seed; void tmpDir
  const groups = {}
  const ops = {}
  for (const cs of shape.cases) {
    const { name, completedTurns, resultsPerTurn, contentChars, prunedChars, openTurn } = cs
    const events = []
    const resultSeqs = []
    const perTurn = Array.isArray(resultsPerTurn) ? t => resultsPerTurn[t - 1] : () => resultsPerTurn
    // Precompute content once: plan() reads it many times per measured iteration,
    // so a per-call 'x'.repeat(contentChars) would add unbounded allocation on top
    // of the implementation's own prune slice.
    const content = [{ type: 'text', text: 'x'.repeat(contentChars) }]
    const startTurn = n => events.push({ type: 'turn/start', data: { turn: n } })
    const endTurn = n => events.push({ type: 'turn/end', data: { turn: n, reason: { kind: 'completed' } } })
    const addPairs = (n, pairs) => {
      for (let i = 0; i < pairs; i++) {
        const callSeq = events.length
        events.push({ type: 'tool/call', data: { turn: n, step: i + 1, callId: 'call-' + n + '-' + i } })
        const rs = events.length
        events.push({ type: 'tool/result', data: { turn: n, step: i + 1, message: { toolCallId: 'call-' + n + '-' + i, isError: false } }, sourceEventSeqs: [callSeq] })
        resultSeqs.push(rs)
      }
    }
    for (let t = 1; t <= completedTurns; t++) {
      startTurn(t)
      addPairs(t, perTurn(t))
      endTurn(t)
    }
    const turnNumber = completedTurns + openTurn
    startTurn(turnNumber) // open turn — plan() only predicts for a currently-open turn
    const session = {
      seq: events.length,
      surface: { nodes: resultSeqs },
      isOwnSeq: () => true,
      eventAt: s => events[s],
      deriveEventMessage: e => ({ isError: false, toolCallId: e.data.message.toolCallId, content }),
    }
    const pruner = { pruneContent: c => [{ type: 'text', text: c[0].text.slice(0, prunedChars) }] }
    const meter = { estimateMessage: m => m.content.reduce((n, b) => n + b.text.length, 0) }
    const op = () => plan(session, pruner, meter, turnNumber)
    ops[name] = op
    groups[name] = { unit: UNITS.context + ' (' + name + ')', op }
  }
  const check = () => {
    const out = {}
    for (const cs of shape.cases) {
      const r = ops[cs.name]()
      out[cs.name] = { candidates: r.candidates.length, estimatedSavings: r.estimatedSavings, partial: r.partial }
    }
    return out
  }
  return { groups, check, teardown: () => {}, sqlitePaths: [] }
}

function buildMemoryFixture(shape, seed, tmpDir) {
  const { records, dimension, query, limit, modes } = shape
  const rng = mulberry32(seed)
  const dbPath = join(tmpDir, 'mem.db')
  const store = openStore(dbPath)
  const toBlob = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength)
  const vec = []
  for (let i = 0; i < records; i++) {
    const group = i % 3 === 0 ? 'alpha' : i % 3 === 1 ? 'bravo' : 'charlie'
    const v = new Float32Array(dimension)
    for (let j = 0; j < dimension; j++) v[j] = rng()
    vec.push(v)
    store.save('doc' + i + ' ' + group, ['synthetic', 'group' + (i % 4)], toBlob(v), null, null, null, {})
  }
  const qv = toBlob(vec[0])
  function run(mode) {
    return store.search({ query, scope: 'global', key: null, mode, limit, minScore: 0, vector: mode === 'keyword' ? undefined : qv })
  }
  const check = () => ({
    keyword: run('keyword').map(r => ({ id: r.id, matchedBy: r.matchedBy })),
    semantic: run('semantic').map(r => ({ id: r.id, score: r.score, matchedBy: r.matchedBy })),
    hybrid: run('hybrid').map(r => ({ id: r.id, matchedBy: r.matchedBy, rrfScore: r.rrfScore })),
  })
  const groups = {}
  for (const mode of modes) {
    const label = mode === 'keyword' ? 'keyword mode' : mode === 'semantic' ? 'semantic (vector) mode' : 'hybrid mode'
    groups[mode] = { unit: 'search() ' + label, op: () => run(mode) }
  }
  return { groups, check, teardown: () => store.db.close(), sqlitePaths: [dbPath] }
}

function buildObservabilityFixture(shape, seed, tmpDir) {
  void seed
  const { turns, modelCalls, toolCalls, windowMs } = shape
  const [from, to] = windowMs
  const dbPath = join(tmpDir, 'obs.db')
  const profile = 'cmp-profiler'
  const db = openDatabase({ databasePath: dbPath, profile, retentionDays: 30, pricing: [] }, 'cmp-profiler')
  const USAGE = [
    { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
    { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
  ]
  const step = Math.max(1, Math.floor((to - from) / (turns + 1)))
  const rowsPerTurn = 1 + modelCalls + toolCalls
  const BATCH_TURNS = 200
  let seq = 0
  const rows = []
  const flush = () => { if (rows.length) { db.write(rows); rows.length = 0 } }
  for (let t = 1; t <= turns; t++) {
    const turnStart = from + t * step
    const turnEnd = turnStart + Math.max(1, Math.floor(step / 2))
    rows.push({ sid: 's1', version: 1, source: 's', seq: String(++seq), time: turnEnd, kind: 'turn', id: 'turn-' + t, turn: t, patch: { start: turnStart, end: turnEnd, status: 'completed' } })
    for (let m = 1; m <= modelCalls; m++) {
      const u = USAGE[(m - 1) % USAGE.length]
      const at = turnStart + m
      rows.push({ sid: 's1', version: 1, source: 's', seq: String(++seq), time: at, kind: 'model', id: 'm-' + t + '-' + m, turn: t, step: m, patch: { start: at, end: at + 1, status: 'completed', usage: { inputTokens: u.inputTokens, outputTokens: u.outputTokens, totalTokens: u.totalTokens }, firstChunkMs: 20, firstVisibleTextMs: 25, reported: { provider: 'deepseek', model: m % 2 === 1 ? 'model-a' : 'model-b' } } })
    }
    for (let c = 1; c <= toolCalls; c++) {
      const at = turnStart + modelCalls + c
      rows.push({ sid: 's1', version: 1, source: 's', seq: String(++seq), time: at, kind: 'tool', id: 't-' + t + '-' + c, turn: t, step: c, patch: { start: at, end: at + 1, status: 'completed', tool: 'select_subagent_model', decisionCost: { currency: 'USD', source: 'estimate', amount: 0.01 } } })
    }
    if (rows.length >= BATCH_TURNS * rowsPerTurn) flush()
  }
  flush()
  const op = () => db.query({ view: 'overview', from, to })
  const check = () => {
    const r = op()
    return {
      turns: r.turns, attempts: r.attempts, tokens: r.tokens, models: r.models,
      modelCalls: r.modelCalls, turnP50: r.turnP50, decisionCostSamples: r.decisionCostSamples,
      coverage: r.coverage,
    }
  }
  return { groups: { overview: { unit: UNITS.observability, op } }, check, teardown: () => db.close(), sqlitePaths: [dbPath] }
}

function buildRoutingFixture(shape, seed) {
  void seed
  const { candidates } = shape
  const req = { summary: 'Implement the search feature', task: 'edit', editScope: 'routine', role: 'executor', localOnly: false, tools: true, images: false, structuredOutput: false, tokens: 10000, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 }
  const profile = classify(req)
  const pool = [
    { provider: 'deepseek-official', model: 'deepseek-v4-pro', tier: 'frontier', revision: '1', canonicalModel: 'deepseek-official/deepseek-v4-pro' },
    { provider: 'deepseek-official', model: 'deepseek-flash', tier: 'cheap', revision: '1', canonicalModel: 'deepseek-official/deepseek-flash' },
  ]
  for (let i = 2; i < candidates; i++) {
    // Deliberately replicate one capability profile: this measures scoring
    // throughput, not diverse capability-resolution branches.
    pool.push({ provider: 'synth-' + i, model: 'model-' + i, tier: 'frontier', revision: '1', canonicalModel: 'deepseek-official/deepseek-v4-pro' })
  }
  const facts = { previous: null, endpoints: {}, feedback: {} }
  const opts = { learning: false, escalation: false, semantic: false, cooldownMs: 60000, minSamples: 5, halfLifeDays: 30 }
  const now = Date.parse('2026-01-01T00:00:00Z')
  const op = () => selectV2(pool, req, profile, facts, opts, now)
  const check = () => {
    const r = op()
    return {
      route: r.route, selection: r.selection,
      ranking: r.ranking.map(x => ({ id: x.provider + '/' + x.model, score: x.score, reasons: x.reasons, pinned: x.pinned })),
    }
  }
  return { groups: { selectV2: { unit: UNITS.routing, op } }, check, teardown: () => {}, sqlitePaths: [] }
}

const BUILDERS = { context: buildContextFixture, memory: buildMemoryFixture, observability: buildObservabilityFixture, routing: buildRoutingFixture }

// ---------------------------------------------------------------------------
// SQLite artifact bytes
// ---------------------------------------------------------------------------

export function sqliteArtifacts(paths) {
  const out = {}
  for (const p of paths) {
    for (const suffix of ['', '-wal', '-shm']) {
      const fp = p + suffix
      try { out[basename(fp)] = statSync(fp).size } catch { /* absent */ }
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Report assembly
// ---------------------------------------------------------------------------

export async function runProfile(options) {
  const scale = options.scale ?? 'smoke'
  if (!['smoke', 'baseline'].includes(scale)) throw new Error('Invalid scale (expected smoke|baseline): ' + scale)
  const requested = options.workloads ?? WORKLOAD_IDS.slice()
  if (!Array.isArray(requested) || requested.length === 0) throw new Error('workloads must be a non-empty array')
  for (const w of requested) if (!WORKLOAD_IDS.includes(w)) throw new Error('Unknown workload: ' + w)
  const workloads = [...new Set(requested)]

  const preset = SCALES[scale]
  const warmup = options.warmup ?? preset.warmup
  const iterations = options.iterations ?? preset.iterations
  const seed = options.seed ?? 1
  assertIntOption(iterations, 'iterations', 1, MAX_ITERATIONS)
  assertIntOption(warmup, 'warmup', 0, MAX_WARMUP)
  assertIntOption(seed, 'seed', 0, MAX_SEED)

  const cpuList = cpus()
  const git = gitInfo()
  const tmpDir = mkdtempSync(join(tmpdir(), 'cmp-profile-'))
  const report = {
    schemaVersion: SCHEMA_VERSION,
    generatedBy: 'scripts/compute-profile.mjs',
    run: {
      id: randomUUID(),
      startedAt: new Date().toISOString(),
      scale, seed,
      config: { warmup, iterations, workloads, datasetShapes: Object.fromEntries(workloads.map(w => [w, DATASET_SHAPES[scale][w]])) },
    },
    environment: {
      node: process.version,
      platform: platform(),
      arch: arch(),
      cpu: { model: cpuList[0]?.model ?? null, cores: cpuList.length },
      memory: { totalBytes: totalmem() },
      sourceRevision: git.rev,
      sourceDirty: git.dirty,
    },
    workloads: {},
    limits: { scales: SCALES, maxIterations: MAX_ITERATIONS, maxWarmup: MAX_WARMUP, maxSeed: MAX_SEED, workloads: WORKLOAD_IDS, noNetwork: true },
    exclusions: [
      'embedding generation (memory uses fixed precomputed float32 vectors)',
      'network / provider / Desktop / live-profile access',
      'Rust or any native compression implementation',
      'production registration or packaging',
      'cross-workload latency comparison (fixtures, unit counts, and invocation shapes differ)',
      'process.resourceUsage().fsRead/fsWrite are counters (operations), not bytes',
      'process.resourceUsage().maxRSS is reported raw in KiB by Node 26',
    ],
    notes: [
      'event-loop delay sampled with perf_hooks.monitorEventLoopDelay(resolution 1ms); reported in milliseconds',
      'wall latencies measure a single operation invocation with process.hrtime.bigint()',
      'each measured iteration yields to the event loop (setTimeout 0) so event-loop observations are meaningful',
      'CPU and process counters (process.cpuUsage and process.resourceUsage deltas) include the per-iteration timer yields and any other process work during the measurement interval; wall time and throughputPerSecond exclude those yields',
      'maxRssRaw is the whole-process resident set high-water mark from process.resourceUsage().maxRSS, not a per-loop delta',
      'these synchronous operations block the event loop, so their event-loop delay tracks operation wall time and is not a background-work SLO measurement',
      'the baseline Routing pool replicates one capability profile and does not measure diverse capability-resolution branches',
      'setup/seeding and one correctness check invocation are excluded from measured loops',
    ],
  }
  try {
    for (const wl of workloads) {
      const t0 = process.hrtime.bigint()
      const fixture = BUILDERS[wl](DATASET_SHAPES[scale][wl], seed, tmpDir)
      let thrown = null
      try {
        const setupMs = Number(process.hrtime.bigint() - t0) / 1e6
        const checked = fixture.check()
        const groups = {}
        for (const [gid, g] of Object.entries(fixture.groups)) {
          groups[gid] = await measureGroup(g.op, { warmup, iterations })
        }
        const totalUnits = Object.values(groups).reduce((s, g) => s + g.units, 0)
        const artifacts = fixture.sqlitePaths.length ? sqliteArtifacts(fixture.sqlitePaths) : null
        report.workloads[wl] = {
          implementation: IMPLEMENTATIONS[wl],
          unit: UNITS[wl],
          warmup, iterations, totalUnits,
          setupMs,
          groups,
          sqliteArtifactBytes: artifacts,
          checked,
          digest: { algorithm: 'sha256', value: digestValue({ implementation: IMPLEMENTATIONS[wl], checks: checked }) },
        }
      } catch (error) {
        thrown = error
        throw error
      } finally {
        // Teardown must run even when the check or measurement throws. A teardown
        // failure only surfaces when it is the first error; otherwise it is
        // attached to the original error so it never masks the real cause.
        try {
          fixture.teardown()
        } catch (teardownError) {
          if (thrown) thrown.teardownError = teardownError
          else throw teardownError
        }
      }
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
  return { report, tmpDir }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

// CMP-00A is deliberately separate from the historical profile presets.
const candidateDDL = 'CREATE INDEX cmp_active_lineage ON dsh_memories(project_key, coalesce(lineage_id, id)) WHERE archived_at IS NULL'
const baselineDigest = '75a5572f831f3245fa77dca5d6a3aa95e8ff83a119903cc281d2eb05865c88c2'
const searchModes = ['keyword', 'semantic', 'hybrid', 'strict']

export function searchOptions(vector, mode, options = {}) {
  return { query: 'alpha', scope: 'global', key: null, limit: 10, minScore: 0,
    mode: mode === 'strict' ? 'hybrid' : mode, strictHybrid: mode === 'strict',
    vector: mode === 'keyword' ? undefined : vector, ...options }
}

function elapsed(op) {
  const start = process.hrtime.bigint()
  const result = op()
  return { result, ms: Number(process.hrtime.bigint() - start) / 1e6 }
}

// Instrument only this disposable connection, outside the primary timing loop.
// The residual includes SQL construction, preparation, JS merge and instrumentation.
export function diagnose(store, options) {
  const db = store.db
  const prepare = db.prepare.bind(db)
  const calls = []
  try {
    db.prepare = sql => {
      const stmt = prepare(sql)
      return { all(...args) {
        const { result, ms } = elapsed(() => stmt.all(...args))
        calls.push({ sql, args, ms, rows: result.length })
        return result
      } }
    }
    const { result, ms } = elapsed(() => store.search(options))
    return { returned: result.length, residualMs: ms - calls.reduce((sum, c) => sum + c.ms, 0),
      branches: calls.map(({ sql, args, ms, rows }) => ({
        channel: sql.includes('memory_fts') ? 'fts' : 'vector', ms, rows,
        plan: prepare('EXPLAIN QUERY PLAN ' + sql).all(...args).map(row => row.detail),
        // Static call sites, not a count of runtime invocations.
        cosineOpcodeAddresses: prepare('EXPLAIN ' + sql).all(...args)
          .filter(row => row.opcode === 'Function' && row.p4?.startsWith('vec_distance_cosine('))
          .map(row => row.addr),
      })) }
  } finally { delete db.prepare }
}

async function measureVariant(path, candidate, config, writesOnly) {
  let store = openStore(path)
  try {
    const db = store.db
    const scalar = sql => Object.values(db.prepare(sql).get())[0]
    const bytes = () => scalar('PRAGMA page_count') * scalar('PRAGMA page_size')
    const wal = () => statSync(path + '-wal').size
    const environment = db.prepare('SELECT sqlite_version() AS sqlite, vec_version() AS vec').get()
    environment.stats = scalar("SELECT count(*) FROM sqlite_schema WHERE name='sqlite_stat1'")
    environment.journal = scalar('PRAGMA journal_mode')
    if (environment.journal !== 'wal') throw Error('WAL required')
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const baseBytes = bytes()
    const buildMs = candidate ? elapsed(() => db.exec(candidateDDL)).ms : 0
    const disk = { baseBytes, growthBytes: bytes() - baseBytes, buildWalBytes: wal(), buildMs }
    const vector = scalar('SELECT embedding FROM dsh_memories WHERE id=1')
    db.close()
    store = openStore(path)
    const reopenHybridMs = writesOnly ? null : elapsed(() => store.search(searchOptions(vector, 'hybrid'))).ms
    const groups = {}, digests = {}, diagnostics = {}
    async function record(name, op) {
      const { wall, eventLoopDelayMs } = await measureGroup(op, config)
      groups[name] = { wall, loopP99Ms: eventLoopDelayMs.p99 }
    }
    if (!writesOnly) {
      for (const mode of searchModes) {
        const options = searchOptions(vector, mode)
        const search = () => store.search(options)
        digests[mode] = digestValue(search())
        await record(mode, search)
      }
      for (const mode of searchModes) diagnostics[mode] = diagnose(store, searchOptions(vector, mode))
    }
    let counter = 0
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    await record('save', () => store.save('insert ' + counter++, [], vector, null, null, null, {}))
    disk.saveWalBytes = wal()
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    await record('update', () => store.update('1', null, 'changed ' + counter++, vector))
    disk.updateWalBytes = wal()
    if (store.db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Integrity failure')
    return { environment, disk, reopenHybridMs, groups, digests, diagnostics }
  } finally { store.db.close() }
}

// Exercise cases absent from the uniform CMP-00 seed. Each comparison uses
// the same rows before and after DDL, including timestamps and vector bytes.
function edgeParity(dir, records, dimension) {
  const store = openStore(join(dir, 'edge-' + dimension + '-' + records + '.db'))
  const { db } = store
  function vector(cosine) {
    const v = new Float32Array(dimension)
    v[0] = cosine
    v[1] = Math.sqrt(1 - cosine * cosine)
    return Buffer.from(v.buffer)
  }
  try {
    const queryVector = vector(1)
    const scores = [1, 1, 0.97001, 0.96999, 0.8, 0.79999, 0.80001]
    db.exec('BEGIN')
    const insert = db.prepare(`INSERT INTO dsh_memories
      (content,words,tag_words,tags,embedding,project_key,lineage_id)
      VALUES(?,?,'fixture','["fixture"]',?,?,?)`)
    const filler = vector(0.4)
    for (let id = 1; id <= records; id++) {
      const term = id === 1 ? 'rare' : id === 8 ? 'foreign' : 'common'
      const words = id === 4 ? 'common boundary boundary boundary' : id <= 7 ? term + ' boundary' : id >= 9 && id <= 26 ? term + ' lineage' : term
      const key = id === 8 ? 'other' : id === 2 || (id > 32 && id % 2) ? 'local' : null
      insert.run(words + ' ' + id, words, id <= 7 ? vector(scores[id - 1]) : filler, key, id)
    }
    db.exec(`
      UPDATE dsh_memories SET lineage_id=NULL, kind='directive', pinned=1 WHERE id=1;
      UPDATE dsh_memories SET lineage_id=9 WHERE id BETWEEN 10 AND 24;
      UPDATE dsh_memories SET lineage_id=25, expires_at='2000-01-01' WHERE id=26;
      UPDATE dsh_memories SET archived_at='2020-01-01' WHERE id=27;
      INSERT INTO dsh_memory_entities VALUES(1,'test');
      INSERT INTO dsh_memory_intervals(memory_id,from_ts) VALUES(27,'2010-01-01');
      COMMIT`)
    const cases = {
      common: {}, rare: { query: 'rare' }, missing: { query: 'none' },
      lineage: { query: 'lineage' }, project: { scope: 'project' }, foreign: { query: 'foreign' },
      pinned: { query: 'rare', kind: 'directive' }, entity: { query: 'rare', entity: 'test' },
      archived: { archived: true }, historical: { asOf: '2015-01-01' },
      threshold: { query: 'boundary', minScore: 0.8 },
    }
    function run() {
      const results = {}
      for (const [name, options] of Object.entries(cases)) {
        for (const mode of searchModes) {
          const rows = store.search(searchOptions(queryVector, mode, {
            scope: 'all', key: 'local', query: 'common', limit: 32, ...options,
          }))
          if (rows.some(row => row.id === '8')) throw Error('Foreign row visible')
          results[name + '-' + mode] = rows
        }
      }
      return results
    }
    const original = run()
    db.exec(candidateDDL)
    const candidate = run()
    const digest = digestValue(original)
    if (digest !== digestValue(candidate)) throw Error('Edge parity failure')
    const ids = name => original[name].map(row => row.id)
    const common = ids('common-keyword')
    if (ids('lineage-keyword').join() !== '25' || common.some(id => +id >= 9 && +id <= 24) || ids('missing-keyword').length ||
        ids('foreign-keyword').length || !original['pinned-keyword'][0]?.pinned ||
        ids('entity-keyword').join() !== '1' || ids('historical-keyword').join() !== '27' ||
        !ids('archived-keyword').includes('27') || ids('threshold-strict').includes('6') ||
        !ids('threshold-strict').includes('7')) throw Error('Visibility or scoring invariant failed')
    return { records, dimension, digest, comparisons: Object.keys(original).length,
      ordinaryIds: ids('threshold-hybrid'), thresholdIds: ids('threshold-strict'), historicalIds: ids('historical-keyword') }
  } finally { db.close() }
}

export function pairedChanges(pairs) {
  const median = values => percentile([...values].sort((a, b) => a - b), 0.5)
  return Object.fromEntries(Object.keys(pairs[0].original.groups).map(name => {
    const delta = pairs.map(pair => {
      const before = pair.original.groups[name].wall.p95Ms
      const after = pair.candidate.groups[name].wall.p95Ms
      return { ms: before - after, percent: 100 * (before - after) / before }
    })
    return [name, { reductionMs: median(delta.map(d => d.ms)), reductionPercent: median(delta.map(d => d.percent)),
      consistentDirection: delta.every(d => Math.sign(d.ms) === Math.sign(delta[0].ms)) }]
  }))
}

// Replay the real merge with the already materialized bound SQL results.
// This also includes JS tokenization, query construction and stub dispatch.
function replaySearch(dir, candidate) {
  const path = join(dir, 'mem.db')
  const store = openStore(path)
  const { db } = store
  try {
    if (candidate) db.exec(candidateDDL)
    const vector = db.prepare('SELECT embedding FROM dsh_memories WHERE id=1').get().embedding
    const options = searchOptions(vector, 'hybrid')
    const prepare = db.prepare.bind(db)
    const cached = new Map()
    db.prepare = sql => ({ all(...args) {
      if (!cached.has(sql)) cached.set(sql, prepare(sql).all(...args))
      return cached.get(sql)
    } })
    const expected = digestValue(store.search(options))
    const samples = []
    for (let i = 0; i < 30; i++) {
      const { result, ms } = elapsed(() => store.search(options))
      if (digestValue(result) !== expected) throw Error('Unstable JS replay')
      samples.push(ms * 1e6)
    }
    delete db.prepare
    if (digestValue(store.search(options)) !== expected) throw Error('JS replay mismatch')
    return wallStats(samples)
  } finally { db.close() }
}

function comparisonEvidence(primary) {
  const dir = mkdtempSync(join(tmpdir(), 'cmp-parity-'))
  try {
    const sizes = primary.scale === 'baseline' ? [[2000, 64], [2000, 1024], [10000, 64]] : [[40, 8]]
    const fixture = buildMemoryFixture(DATASET_SHAPES[primary.scale].memory, 1, dir)
    fixture.teardown()
    const hybridJsReplay = { original: replaySearch(dir, false), candidate: replaySearch(dir, true) }
    return { ...primary, changes: pairedChanges(primary.pairs), hybridJsReplay,
      parity: sizes.map(([rows, dims]) => edgeParity(dir, rows, dims)) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

async function measurePairs(scale, writesOnly) {
  if (!['smoke', 'baseline'].includes(scale)) throw Error('Invalid comparison scale')
  const full = scale === 'baseline'
  const config = full ? { warmup: 5, iterations: 150 } : { warmup: 1, iterations: 2 }
  const dir = mkdtempSync(join(tmpdir(), 'cmp-00a-'))
  try {
    const shape = DATASET_SHAPES[scale].memory
    const fixture = buildMemoryFixture(shape, 1, dir)
    let digest
    try { digest = digestValue({ implementation: IMPLEMENTATIONS.memory, checks: fixture.check() }) }
    finally { fixture.teardown() }
    if (full && digest !== baselineDigest) throw Error('CMP-00 digest changed')
    const pairs = []
    for (let i = 0; i < (full ? 3 : 1); i++) {
      const pair = {}
      for (const name of i % 2 ? ['candidate', 'original'] : ['original', 'candidate']) {
        const path = join(dir, name + i + '.db')
        copyFileSync(fixture.sqlitePaths[0], path)
        pair[name] = await measureVariant(path, name === 'candidate', config, writesOnly)
      }
      if (!writesOnly && digestValue(pair.original.digests) !== digestValue(pair.candidate.digests)) throw Error('Search parity failure')
      pairs.push(pair)
    }
    return { scale, config, shape, seed: 1, digest, candidateDDL, git: gitInfo(), node: process.version,
      cpu: cpus()[0].model, platform: platform(), arch: arch(), pairs }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

export async function repeatWrites(scale) {
  const { pairs } = await measurePairs(scale, true)
  return { pairs, changes: pairedChanges(pairs) }
}

export async function compareMemory(scale) {
  const report = comparisonEvidence(await measurePairs(scale, false))
  if (['save', 'update'].some(key => !report.changes[key].consistentDirection)) {
    report.writeRecheck = await repeatWrites(scale)
  }
  return report
}

const USAGE = `Usage: node scripts/compute-profile.mjs [options]

Development-only compute-engine profiler (CMP-00). Exercises real current
implementations with deterministic synthetic fixtures. No network or live data.

Options:
  --compare-memory           CMP-00A paired comparison (fixed seed, counts and modes)
  --scale <smoke|baseline>   Bounded scale preset (default: smoke)
  --workloads <a,b,c,d>      Comma-separated subset of:
                             context,memory,observability,routing (default: all)
  --iterations <n>           Override measured iterations (1..${MAX_ITERATIONS})
  --warmup <n>               Override warmup iterations (0..${MAX_WARMUP})
  --seed <n>                 Fixture seed (0..${MAX_SEED}, default 1)
  --output <path>            Write JSON report to <path> instead of stdout
  --help, -h                 Show this help
`

export async function main(argv = process.argv.slice(2)) {
  const { opts, error } = parseArgs(argv)
  if (error) { process.stderr.write('error: ' + error + '\n'); return 2 }
  if (opts.help) { process.stdout.write(USAGE); return 0 }
  const report = opts.compareMemory ? await compareMemory(opts.scale) : (await runProfile(opts)).report
  const json = JSON.stringify(report, null, 2) + '\n'
  if (opts.output) {
    writeFileSync(resolve(opts.output), json, { flag: opts.compareMemory ? 'wx' : 'w' })
    process.stderr.write('wrote ' + opts.output + '\n')
  } else {
    process.stdout.write(json)
  }
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await main()
  process.exitCode = code
}
