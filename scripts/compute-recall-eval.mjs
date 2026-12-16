// Recall-quality admission protocol for int8 quantization (evaluation only).
// This is the executable draft of docs/plugins/compute-engine-proposal.md#recall-quality-protocol-for-int8-quantization.
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_BUDGETS, measureQuantizeEval } from './compute-quantize-eval.mjs'

export const PROTOCOL_ID = 'int8-recall-quality-admission-v1'
export const ELIGIBLE_SCALES = Object.freeze(['moderate', 'large'])

// Proposed DEFAULT admission thresholds. Mirrors the table in
// docs/plugins/compute-engine-proposal.md#recall-quality-protocol-for-int8-quantization; change both together.
export const DEFAULT_THRESHOLDS = Object.freeze({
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

const USAGE = 'Usage: node scripts/compute-recall-eval.mjs [--scale smoke|moderate|large] [--seed <uint32>] [--enforce]'
const ALLOWED_SCALES = new Set(['smoke', 'moderate', 'large'])

function numericCheck(name, actual, comparison, threshold) {
  const finite = typeof actual === 'number' && Number.isFinite(actual)
  const pass = finite && (comparison === '>=' ? actual >= threshold : actual <= threshold)
  return { name, kind: 'numeric', actual, comparison, threshold, pass }
}

function booleanCheck(name, actual, threshold) {
  return { name, kind: 'boolean', actual, comparison: '===', threshold, pass: actual === threshold }
}

// Pure threshold evaluation. `report` is one measureQuantizeEval report;
// `reproducible` compares the deterministic digests of two same-seed runs.
export function evaluateRecallAdmission(report, options = {}) {
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS
  const reproducible = options.reproducible === true
  const metrics = report.metrics
  const checks = [
    numericCheck('recallAt10', metrics.recallAt10, '>=', thresholds.minRecallAt10),
    numericCheck('recallAt20', metrics.recallAt20, '>=', thresholds.minRecallAt20),
    numericCheck('hitAt1', metrics.hitAt1, '>=', thresholds.minHitAt1),
    numericCheck('meanRankDrift', metrics.meanRankDrift, '<=', thresholds.maxMeanRankDrift),
    numericCheck('maxRankDrift', metrics.maxRankDrift, '<=', thresholds.maxMaxRankDrift),
    numericCheck('falseInclusionAt10', metrics.falseInclusionAt10, '<=', thresholds.maxFalseInclusionAt10),
    numericCheck('falseInclusionAt20', metrics.falseInclusionAt20, '<=', thresholds.maxFalseInclusionAt20),
    numericCheck('orderingFlipRateAt10', metrics.orderingFlipRateAt10, '<=', thresholds.maxOrderingFlipRateAt10),
    numericCheck('int8P50LatencyRatio', report.latency?.p50Ratio ?? null, '<=', thresholds.maxInt8P50LatencyRatio),
    numericCheck('int8StorageRatio', report.storage?.ratio ?? null, '<=', thresholds.maxInt8StorageRatio),
    booleanCheck('scaleEligible', ELIGIBLE_SCALES.includes(report.scale), true),
  ]
  if (thresholds.requireReproducible) checks.push(booleanCheck('reproducible', reproducible, true))
  const failures = checks.filter(check => !check.pass).map(check => check.name)
  return { admitted: failures.length === 0, checks, failures }
}

export async function runRecallProtocol(options = {}) {
  const scale = options.scale ?? 'moderate'
  const seed = options.seed ?? 42
  const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS
  if (!ALLOWED_SCALES.has(scale)) throw new Error('Expected scale smoke, moderate or large')
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be a uint32')

  const runs = []
  for (let run = 0; run < 2; run++) {
    runs.push(await measureQuantizeEval({
      scale,
      seed,
      ...(options.tempRoot ? { tempRoot: options.tempRoot } : {}),
    }))
  }
  const digests = runs.map(run => run.determinism.digest)
  const identical = digests[0] === digests[1]
  const verdict = evaluateRecallAdmission(runs[0], { reproducible: identical, thresholds })

  return {
    kind: 'int8-recall-quality-protocol',
    protocol: PROTOCOL_ID,
    scale,
    seed,
    thresholds,
    budgets: {
      diskBytes: runs[0].budget.diskBytes,
      timeMs: runs[0].budget.timeMs,
      observedElapsedMs: runs.map(run => run.budget.elapsedMs),
      observedPeakSampledBytes: runs.map(run => run.budget.peakSampledBytes),
      defaultBudgets: DEFAULT_BUDGETS,
    },
    reproducibility: {
      runs: 2,
      identical,
      digests,
      covers: runs[0].determinism.covers,
    },
    checks: verdict.checks,
    failures: verdict.failures,
    admitted: verdict.admitted,
    runs,
  }
}

export function parseRecallArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--enforce') {
      if ('enforce' in options) throw new Error('Duplicate argument: ' + arg + '\n' + USAGE)
      options.enforce = true
      continue
    }
    if (arg !== '--scale' && arg !== '--seed') throw new Error('Unknown argument: ' + arg + '\n' + USAGE)
    const key = arg.slice(2)
    if (key in options) throw new Error('Duplicate argument: ' + arg + '\n' + USAGE)
    if (i + 1 >= argv.length) throw new Error('Missing value for ' + arg + '\n' + USAGE)
    const value = argv[++i]
    if (key === 'scale') {
      if (!ALLOWED_SCALES.has(value)) throw new Error('Invalid scale: ' + value + '\n' + USAGE)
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
    const options = parseRecallArgs(process.argv.slice(2))
    const report = await runRecallProtocol({
      ...(options.scale ? { scale: options.scale } : {}),
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
    })
    console.log(JSON.stringify(report, null, 2))
    if (options.enforce && !report.admitted) process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
