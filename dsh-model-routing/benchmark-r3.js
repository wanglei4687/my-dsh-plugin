// R3 reproducible synthetic benchmark. No live providers, no secrets, no private
// records. Measures pure selection throughput, endpoint-health cooldown decision cost,
// cost-unknown handling, and replay re-evaluation across recorded/learn/static.
// Emits a JSON report to stdout and writes it under artifacts/r3/benchmark-r3.json.
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classify, selectV2 } from './intelligent-routing.js'
import { openRoutingStore } from './routing-store.js'

const T = 1_700_000_000_000
const review = (provider, model, over = {}) => ({ provider, model, tier: 'frontier', ...over })
const caps = n => ({ review: n, reasoning: n, coding: n, context: n })
const profile = classify({ task: 'review', summary: 'Review deployment', localOnly: false, tools: true, images: false })
const req = { task: 'review', tokens: 10000, outputTokens: 1000 }
const emptyFacts = () => ({ endpoints: {}, feedback: {}, previous: null })

const pct = values => {
  const sorted = [...values].sort((a, b) => a - b)
  const pick = p => +sorted[Math.ceil(p * sorted.length / 100) - 1].toFixed(4)
  return { p50: pick(50), p95: pick(95), n: values.length }
}
const time = async (fn, n) => {
  const out = []
  for (let i = 0; i < n; i++) {
    const s = performance.now()
    await fn(i)
    out.push(performance.now() - s)
  }
  return pct(out)
}

// A pool spanning cold, cooled, priced, unpriced, and multiple tiers so the selector
// exercises the full gate set (cooldown, tier, budget, quality, cost) each pass.
const pool = [
  review('p', 'cold', { capabilities: caps(95) }),
  review('p', 'cooled', { capabilities: caps(95) }),
  review('p', 'priced', { capabilities: caps(90), pricing: { input: 1, output: 2 } }),
  review('p', 'unpriced', { capabilities: caps(90) }),
  review('p', 'cheap', { tier: 'cheap', capabilities: caps(99) }),
]

const runs = 3000
const report = { synthetic: true, node: process.version, task: 'review', candidates: pool.length, runs, now: T }

// 1) plain tier selection (no facts)
report.selectTierMs = await time(() => selectV2(pool, req, profile, emptyFacts(), {}, T), runs)

// 2) cooldown active on one candidate
const cooledFacts = { endpoints: { 'p/cooled': { calls: 1, ok: 0, failureAt: T } }, feedback: {}, previous: null }
report.selectCooldownMs = await time(() => selectV2(pool, req, profile, cooledFacts, {}, T + 1), runs)

// 3) cost unknown on all routes + budget cap → every route carries the budget reason
const budgeted = { ...req, maxCostUsd: 0.005 }
report.selectBudgetUnknownMs = await time(() => selectV2(pool, budgeted, profile, emptyFacts(), {}, T), runs)

// 4) learning active with rework feedback on the top route
const learnFacts = { endpoints: {}, previous: null, feedback: { 'p/cold': [
  { task: 'review', revision: 'default', at: T, verdict: 'rework' },
  { task: 'review', revision: 'default', at: T, verdict: 'rework' },
] } }
report.selectLearningMs = await time(() => selectV2(pool, req, profile, learnFacts, { learning: true, minSamples: 2 }, T), runs)

// 5) replay re-evaluation across recorded/learn/static over a synthetic store
const dir = await mkdtemp(join(tmpdir(), 'dsh-r3-bench-'))
const databasePath = join(dir, 'test.sqlite3')
const store = await openRoutingStore(databasePath, join(dir, 'legacy.jsonl'), undefined)
const candidates = [
  { provider: 'p', model: 'a', tier: 'frontier', capabilities: caps(95) },
  { provider: 'p', model: 'b', tier: 'frontier', capabilities: caps(90) },
]
const replayFacts = { endpoints: {}, previous: null, feedback: { 'p/a': [
  { task: 'review', revision: 'default', at: T, verdict: 'rework' },
  { task: 'review', revision: 'default', at: T, verdict: 'rework' },
] } }
const replay = { schemaVersion: 2, candidates, request: req, profile,
  facts: replayFacts, settings: { minSamples: 2 }, now: T }
for (let i = 0; i < 200; i++) {
  store.insert({ id: `r3-${i}`, time: new Date(T).toISOString(), sessionId: 'root', kind: 'delegation-recommendation',
    recommendationId: null, v2: { route: { provider: 'p', model: 'a' }, mode: 'active', baseline: null }, replay })
}
store.close()
const { execFileSync } = await import('node:child_process')
const replayPath = fileURLToPath(new URL('./replay.js', import.meta.url))
report.replayMs = {}
report.replayChanges = {}
for (const variant of ['recorded', 'learn', 'static']) {
  const s = performance.now()
  const out = execFileSync(process.execPath, [replayPath, databasePath, variant], { encoding: 'utf8' })
  report.replayMs[variant] = +(performance.now() - s).toFixed(3)
  const rows = out.trim().split('\n').filter(Boolean).map(JSON.parse)
  report.replayChanges[variant] = rows.filter(r => r.changed).length
}

await rm(dir, { recursive: true, force: true })

const json = JSON.stringify(report, null, 2)
console.log(json)
const outDir = join(dirname(fileURLToPath(import.meta.url)), 'artifacts', 'r3')
await mkdir(outDir, { recursive: true })
await writeFile(join(outDir, 'benchmark-r3.json'), json + '\n')
