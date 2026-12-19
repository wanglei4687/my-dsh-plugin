// Calibrate on development fixtures and apply the frozen policy to held-out data.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prepareReplayCache, runFixtureEvaluation, STRICT_FLOORS, validateCorpus } from './query-instruction-backend.mjs'
import { pairedComparison } from './query-instruction-metrics.mjs'
import { splitDisjointness, verifyManifest } from './query-instruction-run.mjs'
import { queryInstructionVariants } from './query-instruction-variants.mjs'

const here = new URL('./', import.meta.url)
const root = new URL('../../', here)
const q0 = queryInstructionVariants.Q0

function compareFloor(rows, floor) {
  return pairedComparison(rows, rows.map(row => {
    const primary = floor === null ? row.primary : row.strict?.[String(floor)]
    assert.ok(Array.isArray(primary?.returnedIds), 'Missing ranking for ' + row.queryId)
    return { ...row, primary }
  }))
}

function eligibility(comparison) {
  const groups = [comparison.metrics, ...Object.values(comparison.byDirection), ...Object.values(comparison.byType)]
  const noLoss = groups.every(group => ['top1', 'recall5', 'answerRecall5']
    .every(key => group[key].delta === null || group[key].delta >= 0))
  const noRejectionRegression = [...Object.values(comparison.byDirection), ...Object.values(comparison.byAbsentKind)]
    .every(group => group.absentRejection.delta === null || group.absentRejection.delta >= 0)
  return noLoss && noRejectionRegression && comparison.metrics.absentRejection.delta > 0
}

export function chooseFloor(rows, floors = STRICT_FLOORS) {
  let floor = null
  let best = 0
  const diagnostics = [...floors].sort((a, b) => a - b).map(candidate => {
    const comparison = compareFloor(rows, candidate)
    const { gained, lost } = comparison.metrics.absentRejection
    const eligible = eligibility(comparison)
    if (eligible && gained - lost > best) {
      floor = candidate
      best = gained - lost
    }
    return { floor: candidate, eligible, gained, lost }
  })
  return { floor, diagnostics }
}

function counts(metric) {
  const { baseline, candidate, gained, lost } = metric
  return { denominator: baseline.denominator, before: baseline.numerator, after: candidate.numerator, gained, lost }
}

export function measure(rows, floor) {
  const comparison = compareFloor(rows, floor)
  const summarize = group => Object.fromEntries(
    ['top1', 'recall5', 'answerRecall5', 'absentRejection'].map(key => [key, counts(group[key])]),
  )
  return {
    eligible: eligibility(comparison),
    overall: summarize(comparison.metrics),
    byDirection: Object.fromEntries(Object.entries(comparison.byDirection).map(([key, group]) => [key, summarize(group)])),
    byType: Object.fromEntries(Object.entries(comparison.byType).map(([key, group]) => [key, summarize(group)])),
    byAbsentKind: Object.fromEntries(Object.entries(comparison.byAbsentKind).map(([key, group]) => [key, counts(group.absentRejection)])),
  }
}

async function evaluateSplit(corpus, { backend, profiles, identity, floorsByProfile }) {
  const replay = backend === 'ollama-replay' ? await prepareReplayCache({
    profiles, identity, corpora: [corpus], variants: [q0],
  }) : null
  const results = new Map()
  for (const profileId of profiles) {
    const floors = floorsByProfile.get(profileId)
    const result = await runFixtureEvaluation({
      corpus, backend, identity, profileId, variant: q0, replay,
      includeDiagnostics: false, includeStrict: floors.length > 0, strictFloors: floors,
    })
    assert.ok(result.valid, profileId + ' ' + corpus.split + ': ' + JSON.stringify(result.invalidations))
    assert.deepEqual(result.rows.map(row => row.queryId), corpus.queries.map(query => query.queryId))
    results.set(profileId, result.rows)
  }
  return results
}

async function main(backend) {
  assert.ok(['deterministic', 'ollama-replay'].includes(backend), 'Use deterministic or ollama-replay')
  const read = path => JSON.parse(readFileSync(new URL(path, root)))
  const manifest = read('dsh-memory/eval/mem-eval-01/manifest.json')
  const verified = verifyManifest(manifest, fileURLToPath(root))
  assert.ok(verified.ok, verified.errors.join('\n'))
  const identity = manifest.realEvaluation
  const profiles = identity.profiles
  const development = read(manifest.files.developmentCorpus.path)
  assert.equal(development.split, 'development')
  assert.ok(validateCorpus(development).ok)
  const devRows = await evaluateSplit(development, {
    backend, profiles, identity, floorsByProfile: new Map(profiles.map(profile => [profile, STRICT_FLOORS])),
  })
  const locked = new Map(profiles.map(profile => [profile, chooseFloor(devRows.get(profile))]))

  const heldout = read(manifest.files.heldoutCorpus.path)
  assert.equal(heldout.split, 'heldout')
  assert.ok(validateCorpus(heldout).ok)
  assert.ok(splitDisjointness(development, heldout).ok)
  const heldoutRows = await evaluateSplit(heldout, {
    backend, profiles, identity, floorsByProfile: new Map(profiles.map(profile => {
      const { floor } = locked.get(profile)
      return [profile, floor === null ? [] : [floor]]
    })),
  })
  return {
    backend,
    evidence: backend === 'deterministic' ? 'synthetic mechanics only' : 'local model replay over frozen fixtures',
    modelDigest: backend === 'ollama-replay' ? identity.expectedDigest : null,
    corpusHashes: [manifest.files.developmentCorpus.sha256, manifest.files.heldoutCorpus.sha256],
    decision: 'hold',
    profiles: profiles.map(profile => {
      const calibration = locked.get(profile)
      return { profile, calibration, heldout: measure(heldoutRows.get(profile), calibration.floor) }
    }),
  }
}

if (import.meta.main) console.log(JSON.stringify(await main(process.argv[2] ?? 'deterministic'), null, 2))
