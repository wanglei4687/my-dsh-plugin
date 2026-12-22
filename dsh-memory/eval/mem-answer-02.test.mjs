// MEM-ANSWER-02 structural contract plus a disjoint deterministic mechanics
// control. The 168-query prospective corpus is never supplied to a scorer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateCorpus, verifyFrozenManifest } from './mem-answer-02-check.mjs'
import { runEvaluation, tinyFixture } from './mem-answer-01.mjs'

const DIR = dirname(fileURLToPath(import.meta.url))
const corpus = JSON.parse(readFileSync(join(DIR, 'mem-answer-02-corpus.json'), 'utf8'))
const prior = JSON.parse(readFileSync(join(DIR, 'mem-answer-01-corpus.json'), 'utf8'))

function clone(value) { return JSON.parse(JSON.stringify(value)) }

test('prospective corpus has labeled direction counts and explicit HOLD gates', () => {
  const validation = validateCorpus(corpus, prior)
  assert.equal(validation.ok, true, validation.errors.join('; '))
  assert.equal(corpus.version, 2)
  assert.equal(corpus.queries.filter(q => q.kind !== 'checkpoint-control').length, 160)
  assert.equal(corpus.queries.filter(q => q.kind === 'checkpoint-control').length, 8)
  assert.equal(corpus.records.length, 176)
  assert.equal(corpus.checkpoints.length, 8)
  for (const [direction, counts] of Object.entries(validation.counts)) {
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 40, `${direction} denominator`)
    assert.deepEqual(counts, { answer: 20, 'missing-attribute': 4, 'topical-no-answer': 4, unrelated: 4, conflict: 4, stale: 4 })
    assert.deepEqual(validation.checkpointCounts[direction], { answer: 1, stale: 1 })
  }
  assert.equal(new Set(corpus.queries.map(q => q.scenarioId)).size, 168)
  assert.ok(corpus.queries.every(q => q.gold && Array.isArray(q.gold.answerIds) && Array.isArray(q.gold.topicalIds)))
  assert.ok(corpus.queries.filter(q => q.gold.exactValue !== undefined).every(q => q.gold.state === 'answer'))
  const conflictQueries = corpus.queries.filter(q => q.gold.state === 'conflict')
  assert.ok(conflictQueries.every(q => q.request.intent === 'recall' && q.request.key === undefined))
  assert.ok(conflictQueries.flatMap(q => q.gold.topicalIds).every(id => {
    const record = corpus.records.find(candidate => candidate.id === id)
    return record && record.record?.key === undefined && record.record?.value === undefined
  }))
  const missingRecords = corpus.queries.filter(q => q.gold.state === 'missing-attribute').flatMap(q => q.gold.topicalIds.map(id => corpus.records.find(record => record.id === id)))
  assert.ok(missingRecords.every(record => typeof record?.record?.value === 'string' && !/(location|role|position|storage|identifier)/iu.test(record.record.value) && !/(位置|步骤|角色|存放|地点)/u.test(record.record.value)))
  for (const query of corpus.queries.filter(q => q.kind === 'checkpoint-control')) {
    const checkpointId = query.gold.answerIds[0] ?? query.gold.topicalIds[0]
    const checkpoint = corpus.checkpoints.find(candidate => candidate.id === checkpointId)
    if (query.gold.state === 'stale') {
      assert.equal(query.request.revision, 4)
      assert.equal(checkpoint.revision, 5)
      assert.match(query.request.query, /修订 4|revision 4/u)
    }
  }
  assert.match(readFileSync(join(DIR, 'mem-answer-02-protocol.md'), 'utf8'), /No LLM judges labels from outputs/)
  assert.match(readFileSync(join(DIR, 'mem-answer-02-protocol.md'), 'utf8'), /Do not resample individual queries as if they were i\.i\.d\./)
})

test('validator rejects malformed negatives, duplicate scenarios, and wrong direction metadata', () => {
  const badNegative = clone(corpus)
  badNegative.queries[0].gold.answerIds = []
  assert.equal(validateCorpus(badNegative, prior).ok, false)
  const duplicateScenario = clone(corpus)
  duplicateScenario.queries[1].scenarioId = duplicateScenario.queries[0].scenarioId
  assert.equal(validateCorpus(duplicateScenario, prior).ok, false)
  const wrongDirection = clone(corpus)
  wrongDirection.queries[0].recordLanguage = 'en'
  assert.equal(validateCorpus(wrongDirection, prior).ok, false)
  const keyedConflict = clone(corpus)
  const conflict = keyedConflict.queries.find(query => query.kind === 'conflict')
  keyedConflict.records.find(record => record.id === conflict.gold.topicalIds[0]).record = { kind: 'fact', key: 'duplicate-active-key', value: 'one' }
  assert.equal(validateCorpus(keyedConflict, prior).ok, false)
  const missingCluster = clone(corpus)
  delete missingCluster.queries[0].organizationCluster
  assert.equal(validateCorpus(missingCluster, prior).ok, false)
})

test('organization clusters follow authored scenario subjects, including zz conflict and checkpoint exceptions', () => {
  const organizations = {
    zz: ['zz-city-observatory', 'zz-old-town-weather-station', 'zz-community-theatre', 'zz-estuary-station'],
    ze: ['ze-marsh-sound-survey', 'ze-tram-restoration-depot', 'ze-ridge-radar-team', 'ze-harbor-beacon-crew'],
    ez: ['ez-night-train-signal-team', 'ez-historic-theatre', 'ez-canal-lock-crew', 'ez-cliff-weather-team'],
    ee: ['ee-floodplain-water-lab', 'ee-community-radio-archive', 'ee-north-point-light', 'ee-seafloor-cable-station'],
  }
  const conflictOrganizations = {
    zz: ['zz-community-theatre', 'zz-city-observatory', 'zz-estuary-station', 'zz-old-town-weather-station'],
    ze: organizations.ze,
    ez: organizations.ez,
    ee: organizations.ee,
  }
  const checkpointOrganizations = {
    zz: ['zz-city-observatory', 'zz-community-theatre'],
    ze: ['ze-marsh-sound-survey', 'ze-tram-restoration-depot'],
    ez: ['ez-night-train-signal-team', 'ez-historic-theatre'],
    ee: ['ee-floodplain-water-lab', 'ee-community-radio-archive'],
  }
  const queryById = new Map(corpus.queries.map(query => [query.id, query]))
  const checkpointById = new Map(corpus.checkpoints.map(checkpoint => [checkpoint.id, checkpoint]))
  for (const [prefix, expected] of Object.entries(organizations)) {
    for (let i = 0; i < expected.length; i++) {
      assert.equal(queryById.get(`${prefix}-f${i + 1}`).organizationCluster, expected[i], `${prefix}-f${i + 1}`)
      assert.equal(queryById.get(`${prefix}-c${i + 1}`).organizationCluster, conflictOrganizations[prefix][i], `${prefix}-c${i + 1}`)
    }
    for (const [suffix, index] of [['current', 0], ['stale', 1]]) {
      const query = queryById.get(`${prefix}-checkpoint-${suffix}`)
      const checkpointId = query.gold.answerIds[0] ?? query.gold.topicalIds[0]
      assert.equal(query.organizationCluster, checkpointOrganizations[prefix][index], `${prefix}-checkpoint-${suffix}`)
      assert.equal(checkpointById.get(checkpointId).organizationCluster, checkpointOrganizations[prefix][index], `${checkpointId}`)
    }
  }
})

test('frozen hashes, fixed paths and provenance verify without a Git or score dependency', () => {
  const result = verifyFrozenManifest()
  assert.equal(result.ok, true, result.problems.join('; '))
  const manifest = JSON.parse(readFileSync(join(DIR, 'mem-answer-02-manifest.json'), 'utf8'))
  const wrongBaseline = clone(manifest)
  wrongBaseline.baseline = '0'.repeat(40)
  assert.ok(verifyFrozenManifest(wrongBaseline).problems.includes('baseline mismatch'))
  const wrongHash = clone(manifest)
  wrongHash.files.corpus.sha256 = '0'.repeat(64)
  assert.ok(verifyFrozenManifest(wrongHash).problems.includes('hash mismatch: mem-answer-02-corpus.json'))
  const wrongPath = clone(manifest)
  wrongPath.files.corpus.path = '../../untrusted.json'
  assert.ok(verifyFrozenManifest(wrongPath).problems.includes('manifest path mismatch: corpus'))
  assert.equal(manifest.noScoring.fullCorpusScoringRun, false)
  assert.equal(manifest.noScoring.productionPolicyChangeAuthorized, false)
  assert.deepEqual(manifest.noScoring.holdReasons, [
    'denial cases absent',
    'unsupported-value-emission cases absent',
    'fewer than 10 independent clusters in every current direction/state cell',
    'fresh independent DeepSeek Pro methodology review pending',
  ])
  assert.deepEqual(manifest.coverage.missingPilotStrataByDirection['zh-to-zh'], ['denial', 'unsupported-value-emission'])
  assert.equal(manifest.coverage.minimumIndependentClustersPerCell, 10)
  assert.ok(Object.values(manifest.coverage.clusterSufficiencyByDirectionState).every(byState => Object.values(byState).every(cell => cell.sufficient === false)))
  assert.equal(manifest.hygiene.semanticParaphraseLeakageProven, false)
  assert.ok(manifest.hygiene.exactNormalizedOverlapChecks.includes('within MEM-ANSWER-02 record content'))

  // PATH deliberately has no Git executable. Verification must rely only on
  // the fixed-name files and frozen baseline metadata, never the current HEAD.
  const output = execFileSync(process.execPath, [join(DIR, 'mem-answer-02-check.mjs'), 'verify'], {
    cwd: DIR,
    env: { ...process.env, PATH: '' },
    encoding: 'utf8',
  })
  assert.equal(JSON.parse(output).ok, true)
})

test('disjoint MEM-ANSWER-01 tiny deterministic control passes; MEM-ANSWER-02 stays unopened', async () => {
  const result = await runEvaluation(tinyFixture(), { label: 'mem-answer-02-disjoint-control' })
  assert.equal(result.valid, true)
  assert.equal(result.metrics.digest.equal, true)
  assert.equal(result.metrics.leakageTotal, 0)
  assert.equal(result.metrics.unmappedTotal, 0)
  assert.equal(result.metrics.gatewayViolations, 0)
  assert.deepEqual(result.rows.map(row => row.id), tinyFixture().queries.map(query => query.id))
  assert.ok(!result.rows.some(row => corpus.queries.some(query => query.id === row.id)))
})

test('tiny public-tool control seeds unkeyed competing observations for broad recall', async () => {
  const fixture = {
    version: 1,
    records: [
      { id: 't-conflict-south', language: 'en', project: 'alpha', content: 'The Harbor Ceramics Circle sends its bisque-fired tiles to the south kiln.' },
      { id: 't-conflict-north', language: 'en', project: 'alpha', content: 'The Harbor Ceramics Circle sends its bisque-fired tiles to the north kiln.' },
    ],
    checkpoints: [],
    queries: [{
      id: 't-conflict-broad-recall',
      direction: 'en-to-en',
      kind: 'conflict',
      request: { query: 'Which kiln does the Harbor Ceramics Circle use for its bisque-fired tiles?', project: 'alpha', scope: 'project', intent: 'recall' },
      gold: { state: 'conflict', answerIds: [], topicalIds: ['t-conflict-south', 't-conflict-north'] },
    }],
  }
  const result = await runEvaluation(fixture, { label: 'mem-answer-02-unkeyed-conflict-control' })
  assert.equal(result.valid, true)
  const row = result.rows.find(candidate => candidate.id === 't-conflict-broad-recall')
  assert.ok(row)
  assert.equal(row.arms.q0.error, null)
  assert.deepEqual(new Set(row.scored.q0.ids.filter(id => id.startsWith('t-conflict-'))), new Set(['t-conflict-south', 't-conflict-north']))
  assert.equal(row.arms['exact-fact'], undefined)
  assert.equal(row.scored.q0.answerHit, false)
  assert.equal(row.scored.q0.projection, null)
})
