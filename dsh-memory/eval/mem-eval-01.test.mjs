import test from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateCorpus } from './query-instruction-backend.mjs'
import {
  aggregateRun,
  pairedComparison,
  ABSENT_KINDS,
  DIRECTIONS,
  MEMORY_TYPES,
  summarizeCorpus,
} from './query-instruction-metrics.mjs'
import { queryInstructionVariants } from './query-instruction-variants.mjs'
import {
  parseArgs,
  runQueryInstructionEvaluation,
  splitDisjointness,
  verifyManifest,
} from './query-instruction-run.mjs'
import {
  applicableQueryIds,
  decidePromotion,
  validateReport,
} from './query-instruction-report.mjs'
import {
  MEM_EVAL_01_MODEL,
  MEM_EVAL_01_MODEL_DIGEST,
  checkInstalledEmbeddingModel,
} from './mem-eval-01/model-preflight.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(HERE, '..', '..')
const MEM_EVAL_DIR = join(HERE, 'mem-eval-01')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const development = readJson(join(MEM_EVAL_DIR, 'corpus.development.json'))
const heldout = readJson(join(MEM_EVAL_DIR, 'corpus.heldout.json'))
const manifest = readJson(join(MEM_EVAL_DIR, 'manifest.json'))
const oldDevelopment = readJson(join(HERE, 'query-instruction-corpus.development.json'))
const oldHeldout = readJson(join(HERE, 'query-instruction-corpus.heldout.json'))
const oldManifest = readJson(join(HERE, 'query-instruction-manifest.json'))
const schema = readJson(join(HERE, 'query-instruction-report.schema.json'))

const EXPECTED_HELDOUT_TYPES = Object.freeze({
  fact: 5,
  preference: 5,
  constraint: 6,
  decision: 5,
  troubleshooting: 5,
  task_context: 4,
})

function allIds(corpus) {
  const scenarioIds = new Set()
  const fixtureIds = new Set()
  const queryIds = new Set()
  for (const project of corpus.projects) {
    for (const record of project.records) {
      scenarioIds.add(record.scenarioId)
      fixtureIds.add(record.fixtureId)
    }
  }
  for (const query of corpus.queries) {
    scenarioIds.add(query.scenarioId)
    queryIds.add(query.queryId)
  }
  return { scenarioIds, fixtureIds, queryIds }
}

function normalizeText(text) {
  return String(text).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function shingles(text, width = 4) {
  const normalized = normalizeText(text)
  const set = new Set()
  for (let index = 0; index + width <= normalized.length; index++) set.add(normalized.slice(index, index + width))
  return set
}

function similarity(left, right) {
  const leftSet = shingles(left)
  const rightSet = shingles(right)
  let intersection = 0
  for (const value of leftSet) if (rightSet.has(value)) intersection++
  const union = leftSet.size + rightSet.size - intersection
  return {
    jaccard: union === 0 ? 0 : intersection / union,
    containment: leftSet.size === 0 ? 0 : intersection / leftSet.size,
    reverseContainment: rightSet.size === 0 ? 0 : intersection / rightSet.size,
  }
}

test('MEM-EVAL-01 frozen manifest and held-out coverage meet the documented minimum', () => {
  const verification = verifyManifest(manifest, REPO_ROOT)
  assert.equal(verification.ok, true, verification.errors.join('\n'))
  assert.equal(validateCorpus(development).ok, true)
  assert.equal(validateCorpus(heldout).ok, true)
  assert.equal(splitDisjointness(development, heldout).ok, true)
  assert.equal(manifest.schemaVersion, 'mem-query-01-manifest-v1')
  assert.equal(manifest.suite, 'MEM-QUERY-01')
  assert.equal(manifest.evaluationSuite, 'MEM-EVAL-01')
  assert.equal(development.corpusVersion, manifest.corpusVersion)
  assert.equal(heldout.corpusVersion, manifest.corpusVersion)
  assert.deepEqual(summarizeCorpus(development), manifest.counts.development)
  assert.deepEqual(summarizeCorpus(heldout), manifest.counts.heldout)

  for (const direction of DIRECTIONS) {
    const entry = manifest.counts.heldout.directions[direction]
    assert.equal(entry.positives, 30)
    assert.equal(entry.absent, 15)
    assert.deepEqual(entry.absentByKind, {
      'missing-attribute': 5,
      'topical-no-answer': 5,
      unrelated: 5,
    })
    for (const kind of ABSENT_KINDS) assert.equal(entry.absentByKind[kind], 5)
    for (const type of MEMORY_TYPES) assert.ok(entry.memoryTypes[type] > 0, `${direction} has no ${type} positive`)
    assert.deepEqual(entry.memoryTypes, EXPECTED_HELDOUT_TYPES)
  }
  assert.equal(manifest.counts.heldout.projects, 2)
  assert.equal(manifest.counts.heldout.scenarios, 45)
  assert.equal(manifest.counts.heldout.records, 122)
  assert.equal(manifest.counts.heldout.queries, 180)
  assert.equal(manifest.counts.heldout.distractors, 56)
  assert.equal(manifest.counts.heldout.nearDuplicates, 54)
  assert.equal(manifest.counts.heldout.supportRecords, 6)

  // Every scenario is mirrored into both languages with one primary record and
  // a near-duplicate distractor per project; the task_context cases carry a
  // supporting context record.
  const newPositiveScenarios = ['me-nightly-backup', 'me-design-contract', 'me-staging-search']
  for (const scenarioId of newPositiveScenarios) {
    for (const project of heldout.projects) {
      const records = project.records.filter(record => record.scenarioId === scenarioId)
      const primary = records.filter(record => record.distractorFor === null)
      assert.equal(primary.length, 1)
      assert.equal(records.filter(record => record.nearDuplicateOf === primary[0].fixtureId).length, 1)
    }
  }

  const decisionQueries = heldout.queries.filter(query => query.explicitPurpose === 'project_decision')
  assert.equal(decisionQueries.length, 20)
  assert.equal(decisionQueries.every(query => query.memoryType === 'decision'), true)
  assert.equal(applicableQueryIds(queryInstructionVariants['Q5-decision-v1'], heldout.queries).length, 20)
  for (const queryId of manifest.frozenGates.requireGatewayTop1QueryIds) {
    assert.ok(heldout.queries.some(query => query.queryId === queryId), `missing gateway query ${queryId}`)
  }

  // MEM-QUERY-01 artifacts remain present and valid; the expansion is additive.
  assert.equal(verifyManifest(oldManifest, REPO_ROOT).ok, true)
  assert.equal(summarizeCorpus(oldHeldout).directions['en-to-en'].positives, 13)
  assert.equal(summarizeCorpus(oldHeldout).directions['en-to-en'].absent, 6)
})

test('split hygiene keeps development and held-out scenarios, fixtures, queries and paraphrases separate', () => {
  const conflicts = splitDisjointness(development, heldout)
  assert.equal(conflicts.ok, true)
  assert.deepEqual(conflicts.conflicts.scenarioIds, [])
  assert.deepEqual(conflicts.conflicts.fixtureIds, [])
  assert.deepEqual(conflicts.conflicts.queryIds, [])

  // Development fixture data is unchanged apart from the corpus version label.
  const strippedDevelopment = structuredClone(development)
  const strippedOldDevelopment = structuredClone(oldDevelopment)
  delete strippedDevelopment.corpusVersion
  delete strippedOldDevelopment.corpusVersion
  assert.deepEqual(strippedDevelopment, strippedOldDevelopment)

  // Held-out preserves every original fixture and query and only adds new ones.
  const oldFixtureIds = new Set(oldHeldout.projects.flatMap(project => project.records.map(record => record.fixtureId)))
  const newFixtureIds = new Set(heldout.projects.flatMap(project => project.records.map(record => record.fixtureId)))
  for (const fixtureId of oldFixtureIds) assert.ok(newFixtureIds.has(fixtureId), `original fixture removed: ${fixtureId}`)
  const oldQueryIds = new Set(oldHeldout.queries.map(query => query.queryId))
  const newQueryIds = new Set(heldout.queries.map(query => query.queryId))
  for (const queryId of oldQueryIds) assert.ok(newQueryIds.has(queryId), `original query removed: ${queryId}`)
  assert.equal(newQueryIds.size - oldQueryIds.size, 104)

  // Identifiers are disjoint across splits.
  const developmentIds = allIds(development)
  const heldoutIds = allIds(heldout)
  assert.equal([...developmentIds.scenarioIds].some(id => heldoutIds.scenarioIds.has(id)), false)
  assert.equal([...developmentIds.fixtureIds].some(id => heldoutIds.fixtureIds.has(id)), false)
  assert.equal([...developmentIds.queryIds].some(id => heldoutIds.queryIds.has(id)), false)

  // Record text is not paraphrased across splits (realistic near-duplicates are
  // contained within one split instead).
  const developmentRecords = development.projects.flatMap(project => project.records)
  const heldoutRecords = heldout.projects.flatMap(project => project.records)
  let worstJaccard = 0
  for (const left of developmentRecords) {
    for (const right of heldoutRecords) {
      const { jaccard, containment, reverseContainment } = similarity(left.text, right.text)
      worstJaccard = Math.max(worstJaccard, jaccard)
      assert.ok(jaccard < 0.35, `record text leakage: ${left.fixtureId} vs ${right.fixtureId} (${jaccard})`)
      assert.ok(containment < 0.6 && reverseContainment < 0.6,
        `record text containment leakage: ${left.fixtureId} vs ${right.fixtureId}`)
    }
  }
  assert.ok(worstJaccard > 0, 'similarity guard must actually compare non-empty text')

  const developmentQueries = new Set(development.queries.map(query => normalizeText(query.text)))
  const heldoutQueries = new Set(heldout.queries.map(query => normalizeText(query.text)))
  assert.equal([...developmentQueries].some(text => heldoutQueries.has(text)), false)
})

test('model identity and digest preflight is read-only and distinguishes verified, unavailable and mismatched installs', async () => {
  assert.equal(MEM_EVAL_01_MODEL, 'qwen3-embedding:0.6b')
  assert.equal(MEM_EVAL_01_MODEL_DIGEST, 'ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d')
  assert.equal(manifest.realEvaluation.model, MEM_EVAL_01_MODEL)
  assert.equal(manifest.realEvaluation.expectedDigest, MEM_EVAL_01_MODEL_DIGEST)
  assert.equal(manifest.realEvaluation.modelPullAllowed, false)
  assert.equal(manifest.realEvaluation.remoteFallbackAllowed, false)
  assert.deepEqual(manifest.realEvaluation.profiles, ['qwen3-legacy', 'qwen3', 'qwen3-256'])
  assert.deepEqual(manifest.realEvaluation.queryInstructionVariants, ['Q0', 'Q1', 'Q2', 'Q3', 'Q4'])
  assert.deepEqual(manifest.realEvaluation.boundedQueryInstructionVariants, ['Q5-decision-v1'])

  const calls = []
  const fakeFetch = models => async (url) => {
    calls.push(String(url))
    return {
      ok: true,
      status: 200,
      redirected: false,
      json: async () => ({ models }),
    }
  }
  const verified = await checkInstalledEmbeddingModel({
    fetchImpl: fakeFetch([{ name: MEM_EVAL_01_MODEL, digest: MEM_EVAL_01_MODEL_DIGEST }]),
  })
  assert.equal(verified.status, 'verified')
  assert.equal(verified.digest, MEM_EVAL_01_MODEL_DIGEST)
  assert.equal(verified.pulled, false)
  assert.equal(verified.remoteFallback, false)
  assert.deepEqual(calls, ['http://127.0.0.1:11434/api/tags'])

  const unavailable = await checkInstalledEmbeddingModel({ fetchImpl: fakeFetch([]) })
  assert.equal(unavailable.status, 'unavailable')
  assert.match(unavailable.reason, /unavailable/)

  const mismatch = await checkInstalledEmbeddingModel({
    fetchImpl: fakeFetch([{ name: MEM_EVAL_01_MODEL, digest: 'different-digest' }]),
  })
  assert.equal(mismatch.status, 'digest-mismatch')
  assert.equal(mismatch.digest, 'different-digest')

  // A failed read stays an unavailable preflight result, never a pull or a
  // remote fallback.
  const failedRead = await checkInstalledEmbeddingModel({
    fetchImpl: async (url) => { throw new Error('unexpected fetch ' + url) },
  })
  assert.equal(failedRead.status, 'unavailable')
  assert.match(failedRead.reason, /unexpected fetch/)
})

test('MEM-EVAL-01 requires a complete model pin', () => {
  for (const realEvaluation of [undefined, {}, { ...manifest.realEvaluation, expectedDigest: 'short' }]) {
    const result = verifyManifest({ ...manifest, realEvaluation }, REPO_ROOT)
    assert.equal(result.ok, false)
    assert.match(result.errors.join(' '), /expectedDigest/)
  }
})

test('live evaluation rechecks the manifest after a successful warm-up', async () => {
  let reads = 0
  let embeddings = 0
  const { report } = await runQueryInstructionEvaluation({
    backend: 'ollama-live', profiles: ['qwen3-legacy'], variantIds: ['Q0'], splits: ['heldout'],
    manifestPath: 'dsh-memory/eval/mem-eval-01/manifest.json', write: false,
    fetchImpl: async url => {
      if (String(url).endsWith('/api/tags')) {
        const digest = ++reads <= 2 ? MEM_EVAL_01_MODEL_DIGEST : '0'.repeat(64)
        return Response.json({ models: [{ name: MEM_EVAL_01_MODEL, digest }] })
      }
      embeddings++
      return Response.json({ data: [{ embedding: Array(1024).fill(1) }] })
    },
  })
  assert.equal(embeddings, 1)
  assert.equal(reads, 3)
  assert.equal(report.validity.providerDigest.ok, false)
  assert.equal(report.validity.overall, false)
  assert.equal(report.decision, 'hold')
})

for (const backend of ['ollama-replay', 'ollama-live']) {
  test(backend + ' rejects a stable replacement model before embedding', async () => {
    const calls = []
    await assert.rejects(runQueryInstructionEvaluation({
      backend, profiles: ['qwen3-legacy'], variantIds: ['Q0'], splits: ['heldout'],
      manifestPath: 'dsh-memory/eval/mem-eval-01/manifest.json', write: false,
      fetchImpl: async url => {
        calls.push(String(url))
        assert.equal(String(url), 'http://127.0.0.1:11434/api/tags')
        return Response.json({ models: [{ name: MEM_EVAL_01_MODEL, digest: '0'.repeat(64) }] })
      },
    }), /digest does not match/)
    assert.equal(calls.length, 1)
  })
}

test('alternate frozen manifest runs deterministically, meets held-out minimums and still holds', async () => {
  const result = await runQueryInstructionEvaluation({
    backend: 'deterministic',
    profiles: ['qwen3-legacy'],
    variantIds: ['Q0', 'Q1'],
    splits: ['heldout'],
    manifestPath: 'dsh-memory/eval/mem-eval-01/manifest.json',
    reportBasename: 'mem-eval-01-test-report',
    write: false,
  })
  const { report } = result
  assert.equal(report.validity.overall, true)
  assert.equal(report.manifest.file, 'dsh-memory/eval/mem-eval-01/manifest.json')
  assert.equal(report.hashes.heldoutCorpus.file, 'dsh-memory/eval/mem-eval-01/corpus.heldout.json')
  assert.equal(report.hashes.manifest.file, 'dsh-memory/eval/mem-eval-01/manifest.json')
  assert.equal(report.backend, 'deterministic')
  assert.match(report.evidenceClass, /synthetic-regression-only/)
  assert.equal(report.decision, 'hold')
  assert.ok(report.reasons.some(reason => /synthetic/i.test(reason)))
  assert.equal(report.reasons.some(reason => /below the proposed minimum/i.test(reason)), false)
  assert.ok(report.unresolvedTradeoffs.some(item => /meeting the proposed minimum/.test(item)))
  assert.equal(report.runs.length, 2)
  assert.equal(report.runs[0].queries.length, 180)
  assert.equal(report.runs[1].pairedVsQ0.commonQueryCount, 180)
  assert.equal(report.corpus.heldout.directions['zh-to-zh'].positives, 30)
  assert.equal(report.corpus.heldout.directions['zh-to-zh'].absent, 15)
  assert.equal(report.corpus.heldout.scenarios, 45)
  assert.equal(report.validity.reproducibility.ok, true)
  assert.equal(report.validity.reproducibility.checkedPasses, 2)
  const validation = validateReport(report, schema)
  assert.equal(validation.valid, true, validation.errors.slice(0, 10).join('\n'))
  assert.ok(result.markdown.includes('## Decision'))
})

test('CLI accepts manifest and report basename overrides while preserving defaults', () => {
  const defaults = parseArgs([])
  assert.equal(defaults.manifestPath, null)
  assert.equal(defaults.reportBasename, null)
  const custom = parseArgs([
    '--manifest=dsh-memory/eval/mem-eval-01/manifest.json',
    '--report-basename=mem-eval-01-report-v1',
  ])
  assert.equal(custom.manifestPath, 'dsh-memory/eval/mem-eval-01/manifest.json')
  assert.equal(custom.reportBasename, 'mem-eval-01-report-v1')
  assert.throws(() => parseArgs(['--manifest=']), /--manifest requires/)
  assert.throws(() => parseArgs(['--report-basename=../escape']), /safe file basename/)
})

test('archived real replay matches frozen model, query sets, scores and promotion decision', () => {
  const evidence = readJson(join(MEM_EVAL_DIR, 'evidence.json'))
  const { json, markdown } = evidence.realEvaluation.report
  for (const file of [json, markdown, evidence.identity.manifest]) {
    const bytes = readFileSync(join(REPO_ROOT, file.path))
    if (file !== evidence.identity.manifest) assert.equal(bytes.length, file.bytes, file.path)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, file.path)
  }
  const report = readJson(join(REPO_ROOT, json.path))
  const validation = validateReport(report)
  assert.ok(validation.valid, validation.errors.join('\n'))
  assert.equal(report.manifest.sha256, evidence.identity.manifest.sha256)
  assert.equal(report.backend, 'ollama-replay')
  assert.equal(report.validity.overall, true)
  assert.deepEqual(report.gates, manifest.frozenGates)
  const expected = manifest.realEvaluation
  const variants = [...expected.queryInstructionVariants, ...expected.boundedQueryInstructionVariants]
  assert.equal(report.runs.length, expected.profiles.length * variants.length)
  for (const profileId of expected.profiles) {
    const runs = report.runs.filter(run => run.profileId === profileId)
    const baseline = runs.find(run => run.variantId === 'Q0')
    // Persisted rows flatten the primary retrieval fields.
    const restore = run => run.queries.map(row => ({ ...row, primary: row }))
    const reference = restore(baseline)
    for (const variantId of variants) {
      const run = runs.find(item => item.variantId === variantId)
      assert.ok(run?.valid, profileId + '/' + variantId)
      assert.equal(run.profile.backendModel, expected.model)
      assert.equal(run.profile.modelDigest, expected.expectedDigest)
      assert.equal(run.split, 'heldout')
      const ids = applicableQueryIds(queryInstructionVariants[variantId], heldout.queries)
      assert.deepEqual(run.queries.map(row => row.queryId).sort(), [...ids].sort())
      const rows = restore(run)
      assert.deepEqual(aggregateRun(rows), run.metrics)
      if (variantId !== 'Q0') assert.deepEqual(pairedComparison(reference, rows), run.pairedVsQ0)
    }
  }
  const decision = decidePromotion({
    backend: report.backend, runs: report.runs,
    heldoutCounts: manifest.counts.heldout, gates: manifest.frozenGates,
  })
  assert.equal(decision.decision, 'hold')
  assert.equal(report.decision, decision.decision)
  assert.deepEqual(report.reasons, decision.reasons)
})
