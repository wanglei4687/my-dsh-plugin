// MEM-ANSWER-02 v3 structural contract tests. The full v3 corpus is only ever
// structurally validated here: no scorer, retrieval arm, provider or Ollama is
// invoked anywhere in this file.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCorpus, validateCorpus, verifyFrozenManifest } from './mem-answer-02-v3-check.mjs'
import { verifyFrozenManifest as verifyV2FrozenManifest } from './mem-answer-02-check.mjs'

const DIR = dirname(fileURLToPath(import.meta.url))
const CHECKER = join(DIR, 'mem-answer-02-v3-check.mjs')
const corpus = JSON.parse(readFileSync(join(DIR, 'mem-answer-02-v3-corpus.json'), 'utf8'))
const prior = JSON.parse(readFileSync(join(DIR, 'mem-answer-01-corpus.json'), 'utf8'))
const priorV2 = JSON.parse(readFileSync(join(DIR, 'mem-answer-02-corpus.json'), 'utf8'))
const DIRECTIONS = ['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en']
const CORE_STATES = ['answer', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale']
const GOLD_STATES = [...CORE_STATES, 'denial']
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function clone(value) { return JSON.parse(JSON.stringify(value)) }
function validate(candidate) { return validateCorpus(candidate, prior, priorV2) }

test('prospective v3 corpus has exact denominators, 10 clusters per state/q0 cell and explicit strata', () => {
  const validation = validateCorpus(corpus, prior, priorV2)
  assert.equal(validation.ok, true, validation.errors.join('; '))
  assert.equal(corpus.version, 3)
  assert.equal(corpus.queries.filter(q => q.kind !== 'checkpoint-control').length, 344)
  assert.equal(corpus.queries.filter(q => q.kind === 'checkpoint-control').length, 8)
  assert.equal(corpus.records.length, 324)
  assert.equal(corpus.checkpoints.length, 8)
  for (const [direction, counts] of Object.entries(validation.counts)) {
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), 86, `${direction} non-checkpoint denominator`)
    assert.deepEqual(counts, { answer: 26, 'missing-attribute': 10, 'topical-no-answer': 10, unrelated: 10, conflict: 10, stale: 10, denial: 10 })
    assert.deepEqual(validation.checkpointCounts[direction], { answer: 1, stale: 1 })
    for (const state of GOLD_STATES) assert.equal(validation.organizationClusterCounts[direction][state], 10, `${direction}/${state} clusters`)
    assert.deepEqual(validation.strataCounts[direction], { denial: 10, 'unsupported-value-emission': 60 })
    assert.deepEqual(validation.routeGoldCounts[direction], { exactEligible: 21, exactValueAnswers: 11, checkpointEligible: 2, evidenceLinks: 5 })
  }
  assert.equal(new Set(corpus.queries.map(q => q.scenarioId)).size, 352)

  const nonCheckpoint = corpus.queries.filter(q => q.kind !== 'checkpoint-control')
  for (const state of GOLD_STATES) {
    for (const direction of DIRECTIONS) {
      const rows = nonCheckpoint.filter(q => q.direction === direction && q.gold.state === state)
      const clusters = new Set(rows.map(q => q.organizationCluster))
      assert.equal(clusters.size, 10, `${direction}/${state}/q0`)
      if (state === 'unrelated') assert.equal(clusters.size, rows.length, 'unrelated scenario clusters unique')
    }
  }
  const unrelatedLabels = new Set(nonCheckpoint.filter(q => q.gold.state === 'unrelated').map(q => q.organizationCluster))
  assert.equal(unrelatedLabels.size, 40)

  for (const q of nonCheckpoint) {
    if (q.gold.state === 'answer') assert.deepEqual(q.strata, [])
    else if (q.gold.state === 'denial') assert.deepEqual(q.strata, ['denial', 'unsupported-value-emission'])
    else assert.deepEqual(q.strata, ['unsupported-value-emission'])
  }

  assert.ok(corpus.queries.filter(q => q.gold.exactValue !== undefined).every(q => q.gold.state === 'answer'))
  for (const q of corpus.queries) {
    const expectedExact = q.request.intent === 'fact' || q.request.intent === 'rules'
    assert.equal(q.gold.exactEligible, expectedExact, `${q.id} exactEligible`)
    if (expectedExact && q.gold.state === 'answer') assert.equal(typeof q.gold.exactValue, 'string')
    else assert.equal(q.gold.exactValue, undefined)
    if (q.kind === 'checkpoint-control') {
      assert.equal(q.gold.checkpointEligible, true)
      assert.equal(q.gold.checkpointRevision, q.request.revision)
    } else {
      assert.equal(q.gold.checkpointEligible, false)
      assert.equal(q.gold.checkpointRevision, undefined)
    }
    if (q.request.intent === 'evidence') {
      assert.equal(q.kind, 'summary')
      assert.ok(Array.isArray(q.gold.supportingLinks) && q.gold.supportingLinks.length === 1)
      assert.deepEqual(q.gold.contradictingLinks, [])
      assert.deepEqual(q.gold.supportingLinks, q.gold.answerIds)
      assert.deepEqual(q.gold.contradictingLinks, q.gold.topicalIds)
    } else {
      assert.equal(q.gold.supportingLinks, undefined, `${q.id} supportingLinks omitted outside evidence`)
      assert.equal(q.gold.contradictingLinks, undefined)
    }
  }
  const staleNonCheckpoint = corpus.queries.filter(q => q.gold.state === 'stale' && q.kind !== 'checkpoint-control')
  assert.equal(staleNonCheckpoint.length, 40)
  for (const q of staleNonCheckpoint) {
    assert.equal(q.gold.exactEligible, true)
    if (q.queryLanguage === 'zh') {
      assert.match(q.request.query, /(现在|目前|现行)/u)
      assert.doesNotMatch(q.request.query, /旧|退役|废止|原先/u)
    } else {
      assert.match(q.request.query, /\b(now|currently|current)\b/i)
      assert.doesNotMatch(q.request.query, /\b(old|retired|former|previous|previously|superseded|archived)\b/i)
    }
  }
  assert.equal(corpus.queries.filter(q => /^[a-z]{2}-n[1-6]-x$/.test(q.id) && q.gold.state === 'stale').length, 24)
  const conflictQueries = corpus.queries.filter(q => q.gold.state === 'conflict')
  assert.ok(conflictQueries.every(q => q.request.intent === 'recall' && q.request.key === undefined))
  assert.ok(conflictQueries.flatMap(q => q.gold.topicalIds).every(id => {
    const record = corpus.records.find(candidate => candidate.id === id)
    return record && record.record?.key === undefined && record.record?.value === undefined
  }))
  const missingRecords = corpus.queries.filter(q => q.gold.state === 'missing-attribute').flatMap(q => q.gold.topicalIds.map(id => corpus.records.find(record => record.id === id)))
  assert.ok(missingRecords.every(record => typeof record?.record?.value === 'string' && record.record.value.length > 0))

  const denials = corpus.queries.filter(q => q.gold.state === 'denial')
  assert.equal(denials.length, 40)
  for (const q of denials) {
    assert.equal(q.kind, 'denial')
    assert.deepEqual(q.gold.answerIds, [])
    assert.deepEqual(q.gold.topicalIds, [])
    assert.equal(q.request.intent, 'recall')
    assert.equal(q.request.scope, 'global')
    assert.equal(q.request.key, undefined)
    assert.deepEqual(q.denialContext, { decision: 'denied', requestedScope: 'global', authorizedScope: `project:${q.request.project}`, retrievalContentAllowed: false })
  }

  for (const query of corpus.queries.filter(q => q.kind === 'checkpoint-control')) {
    const checkpointId = query.gold.answerIds[0] ?? query.gold.topicalIds[0]
    const checkpoint = corpus.checkpoints.find(candidate => candidate.id === checkpointId)
    if (query.gold.state === 'stale') {
      assert.equal(query.request.revision, 4)
      assert.equal(checkpoint.revision, 5)
      assert.match(query.request.query, /修订 4|revision 4/u)
    } else assert.equal(query.gold.state, 'answer')
  }

  const protocol = readFileSync(join(DIR, 'mem-answer-02-v3-protocol.md'), 'utf8')
  assert.match(protocol, /No LLM judges labels from outputs/)
  assert.match(protocol, /Do not resample individual queries as if they were i\.i\.d\./)
  assert.doesNotMatch(protocol, /strata are absent|clusters are absent/)
  assert.match(protocol, /mem-answer-02-v3-scorer\.mjs/)
  assert.match(protocol, /mem-answer-02-v3-scorer\.test\.mjs/)
  assert.match(protocol, /mem-answer-02-scorer\.mjs/)
  for (const p of ['mem-answer-02-v3-scorer.mjs', 'mem-answer-02-v3-scorer.test.mjs', 'mem-answer-02-scorer.mjs']) assert.ok(protocol.includes(p))
})

test('v3 build is deterministic and carries forward every v2 base record and query unchanged apart from strata', () => {
  assert.deepEqual(buildCorpus(), corpus)
  const v3RecordById = new Map(corpus.records.map(r => [r.id, r]))
  const v3QueryById = new Map(corpus.queries.map(q => [q.id, q]))
  for (const record of priorV2.records) assert.deepEqual(v3RecordById.get(record.id), record, `record ${record.id}`)
  for (const query of priorV2.queries) {
    const copy = clone(v3QueryById.get(query.id))
    delete copy.strata
    copy.gold = {
      state: copy.gold.state,
      answerIds: copy.gold.answerIds,
      topicalIds: copy.gold.topicalIds,
      ...(copy.gold.exactValue !== undefined ? { exactValue: copy.gold.exactValue } : {}),
    }
    assert.deepEqual(copy, query, `query ${query.id}`)
  }
  const v2QueryIds = new Set(priorV2.queries.map(q => q.id))
  const v2RecordIds = new Set(priorV2.records.map(r => r.id))
  assert.equal(corpus.queries.filter(q => v2QueryIds.has(q.id)).length, 168)
  assert.equal(corpus.records.filter(r => v2RecordIds.has(r.id)).length, 176)

  for (const direction of DIRECTIONS) {
    const answers = corpus.queries.filter(q => q.direction === direction && q.gold.state === 'answer' && /^[a-z]{2}-n[1-6]-a$/.test(q.id))
    assert.equal(answers.length, 6)
    const newSubjects = answers.map(q => q.organizationCluster)
    assert.equal(new Set(newSubjects).size, 6, `${direction} six new subjects`)
    for (const state of CORE_STATES.filter(s => s !== 'answer' && s !== 'unrelated')) {
      for (const subject of newSubjects) {
        const rows = corpus.queries.filter(q => q.direction === direction && q.gold.state === state && q.organizationCluster === subject)
        assert.equal(rows.length, 1, `${direction} ${subject} ${state}`)
      }
    }
    for (const subject of newSubjects) {
      assert.equal(corpus.queries.filter(q => q.direction === direction && q.gold.state === 'denial' && q.organizationCluster === subject).length, 1)
    }
    assert.equal(corpus.queries.filter(q => q.direction === direction && q.gold.state === 'unrelated').length, 10)
  }
})

test('validator rejects malformed gold, bad strata, duplicate keys/scenarios and sparse clusters', () => {
  const mutate = (fn, pattern) => {
    const candidate = clone(corpus)
    fn(candidate)
    const result = validate(candidate)
    assert.equal(result.ok, false, `expected failure matching ${pattern}`)
    assert.ok(result.errors.some(error => pattern.test(error)), `${result.errors.slice(0, 5).join('; ')} !~ ${pattern}`)
  }
  mutate(c => { c.queries[0].gold.answerIds = [] }, /answer state requires answerIds/)
  mutate(c => { c.queries[1].scenarioId = c.queries[0].scenarioId }, /duplicate scenarioId/)
  mutate(c => { c.queries[0].recordLanguage = c.queries[0].recordLanguage === 'zh' ? 'en' : 'zh' }, /direction\/language mismatch/)
  mutate(c => {
    const conflict = c.queries.find(query => query.kind === 'conflict')
    c.records.find(record => record.id === conflict.gold.topicalIds[0]).record = { kind: 'fact', key: 'duplicate-active-key', value: 'one' }
  }, /conflict gold must be distinct unkeyed|duplicate active key/)
  mutate(c => { delete c.queries[0].organizationCluster }, /missing organization cluster/)
  mutate(c => {
    const denial = c.queries.find(q => q.gold.state === 'denial')
    denial.gold.answerIds = [c.records[0].id]
  }, /negative state cannot have answerIds/)
  mutate(c => {
    const denial = c.queries.find(q => q.gold.state === 'denial')
    denial.gold.topicalIds = [c.records[0].id]
  }, /denial cannot have topicalIds/)
  mutate(c => { delete c.queries.find(q => q.gold.state === 'denial').denialContext }, /explicit denied scope context/)
  mutate(c => { c.queries.find(q => q.gold.state === 'denial').denialContext.retrievalContentAllowed = true }, /explicit denied scope context/)
  mutate(c => { c.queries.find(q => q.gold.state === 'denial').strata = ['denial'] }, /strata do not match gold state/)
  mutate(c => { c.queries.find(q => q.gold.state === 'conflict').strata = [] }, /strata do not match gold state/)
  mutate(c => { c.records.find(r => r.record?.key && r.id.includes('-m1-')).record.key = 'mem02.zz-f1.fact' }, /duplicate active key/)
  mutate(c => { c.queries[1].request.query = c.queries[0].request.query }, /duplicate normalized query/)
  mutate(c => {
    for (const q of c.queries) if (q.direction === 'zh-to-zh' && q.gold.state === 'answer') q.organizationCluster = 'zz-city-observatory'
  }, /independent clusters/)
  mutate(c => {
    const index = c.queries.findIndex(q => q.gold.state === 'denial')
    c.queries.splice(index, 1)
  }, /exact denominator|stratum denial count/)
  mutate(c => { c.queries.find(q => q.checkpointControl === 'stale-requested-revision').request.revision = 5 }, /checkpoint gold requires checkpointEligible|stale checkpoint control mismatch/)
  mutate(c => { delete c.queries.find(q => q.id === 'zz-f1').gold.exactEligible }, /exactEligible must be true for route fact/)
  mutate(c => { c.queries.find(q => q.id === 'zz-n3-x').gold.exactEligible = false }, /exactEligible must be true for route rules/)
  mutate(c => { c.queries.find(q => q.id === 'zz-u1').gold.exactEligible = true }, /exactEligible must be false for route recall/)
  mutate(c => { c.queries.find(q => q.id === 'ee-f2').gold.exactEligible = false }, /exactEligible must be true for route fact/)
  mutate(c => { c.queries.find(q => q.checkpointControl === 'exact-revision-match').gold.checkpointRevision = 3 }, /checkpoint gold requires checkpointEligible and requested checkpointRevision/)
  mutate(c => { delete c.queries.find(q => q.checkpointControl === 'stale-requested-revision').gold.checkpointEligible }, /checkpointEligible must be boolean|checkpoint gold requires/)
  mutate(c => { c.queries.find(q => q.id === 'zz-m1').gold.checkpointEligible = true }, /non-checkpoint cannot be checkpoint-eligible/)
  mutate(c => { delete c.queries.find(q => q.id === 'zz-s1').gold.contradictingLinks }, /supportingLinks\/contradictingLinks must explicitly match/)
  mutate(c => { c.queries.find(q => q.id === 'ze-n6-a').gold.supportingLinks = ['wrong-id'] }, /supportingLinks\/contradictingLinks must explicitly match/)
  mutate(c => { c.queries.find(q => q.id === 'zz-f1').gold.supportingLinks = [] }, /non-evidence query cannot carry evidence link gold/)
  mutate(c => { c.queries.find(q => q.id === 'ee-n2-x').request.query = 'In which month did the old rule replace the ball-mill drive belt?' }, /stale question must ask the current rule in English/)
  mutate(c => { c.queries.find(q => q.id === 'zz-n3-x').request.query = '冰芯实验室旧规程隔多久更换钻探液？' }, /stale question must ask the current rule in Chinese/)
})

test('leakage against MEM-ANSWER-01 and new-scenario leakage against v2 are rejected', () => {
  const v1Overlap = clone(corpus)
  const target = v1Overlap.queries.find(q => q.id === 'zz-n1-u')
  target.request.query = prior.queries[0].request.query
  assert.ok(validate(v1Overlap).errors.some(e => /overlap with MEM-ANSWER-01/.test(e)))

  const v2NewOverlap = clone(corpus)
  const newQuery = v2NewOverlap.queries.find(q => q.id === 'zz-n2-u')
  newQuery.request.query = priorV2.queries.find(q => q.id === 'zz-u1').request.query
  assert.ok(validate(v2NewOverlap).errors.some(e => /overlap with MEM-ANSWER-02 v2/.test(e)))

  const v2NewRecordOverlap = clone(corpus)
  const newRecord = v2NewRecordOverlap.records.find(r => r.id === 'zz-n2-t-topical')
  newRecord.content = priorV2.records.find(r => r.id === 'zz-t1-topical').content
  assert.ok(validate(v2NewRecordOverlap).errors.some(e => /record .* overlap with MEM-ANSWER-02 v2/.test(e)))
})

test('frozen hashes, fixed paths, deterministic freeze metadata and HOLD gates verify without Git', () => {
  const result = verifyFrozenManifest()
  assert.equal(result.ok, true, result.problems.join('; '))
  const manifest = JSON.parse(readFileSync(join(DIR, 'mem-answer-02-v3-manifest.json'), 'utf8'))
  assert.equal(manifest.baseline, 'ab08a0e1e2d23a46a2762df7491b1f8df5c7f90a')
  assert.equal(manifest.createdAt, '2026-12-22T00:00:00.000Z')
  assert.deepEqual(manifest.noScoring.holdReasons, ['owner scoring authorization pending', 'fresh independent methodology review pending'])
  assert.equal(manifest.noScoring.fullCorpusScoringRun, false)
  assert.equal(manifest.noScoring.productionPolicyChangeAuthorized, false)
  assert.deepEqual(Object.values(manifest.coverage.missingPilotStrataByDirection), [[], [], [], []])
  assert.deepEqual(Object.values(manifest.coverage.nonCheckpointByDirection), [86, 86, 86, 86])
  assert.deepEqual(Object.values(manifest.coverage.coreSixStateNonCheckpointByDirection), [76, 76, 76, 76])
  assert.equal(manifest.coverage.q0Cells.length, 28)
  assert.ok(manifest.coverage.q0Cells.every(cell => cell.route === 'q0' && cell.clusters !== 0 && cell.sufficient === true && cell.independentClusters === 10))
  assert.ok(Object.values(manifest.coverage.clusterSufficiencyByDirectionState).every(byState => Object.values(byState).every(cell => cell.sufficient === true && cell.clusters === 10)))
  for (const counts of Object.values(manifest.coverage.strataByDirection)) assert.deepEqual(counts, { denial: 10, 'unsupported-value-emission': 60 })
  for (const rg of Object.values(manifest.coverage.routeGoldByDirection)) assert.deepEqual(rg, { exactEligible: 21, exactValueAnswers: 11, checkpointEligible: 2, evidenceLinks: 5 })
  assert.equal(Object.keys(manifest.files).length, 9)
  for (const [key, name] of [['v3Scorer', 'mem-answer-02-v3-scorer.mjs'], ['v3ScorerTest', 'mem-answer-02-v3-scorer.test.mjs'], ['reusedScorer', 'mem-answer-02-scorer.mjs']]) {
    assert.equal(manifest.files[key].path, name)
    assert.equal(manifest.files[key].sha256, sha256(readFileSync(join(DIR, name))), `${name} pinned sha256`)
  }
  assert.equal(manifest.hygiene.semanticParaphraseLeakageProven, false)
  assert.ok(manifest.hygiene.exactNormalizedOverlapChecks.includes('MEM-ANSWER-01 record content'))

  const expectProblem = (mutate, expected) => {
    const candidate = clone(manifest)
    mutate(candidate)
    assert.ok(verifyFrozenManifest(candidate).problems.includes(expected), `expected ${expected}`)
  }
  expectProblem(m => { m.baseline = '0'.repeat(40) }, 'baseline mismatch')
  expectProblem(m => { m.files.corpus.sha256 = '0'.repeat(64) }, 'hash mismatch: mem-answer-02-v3-corpus.json')
  expectProblem(m => { m.files.corpus.path = '../../untrusted.json' }, 'manifest path mismatch: corpus')
  expectProblem(m => { m.createdAt = '2026-12-23T00:00:00.000Z' }, 'manifest version/createdAt mismatch')
  expectProblem(m => { m.noScoring.holdReasons = [...m.noScoring.holdReasons, 'denial cases absent'] }, 'manifest scoring gate mismatch')
  expectProblem(m => { m.noScoring.holdReasons = ['owner scoring authorization pending'] }, 'manifest scoring gate mismatch')
  expectProblem(m => { m.coverage.missingPilotStrataByDirection['zh-to-zh'] = ['denial'] }, 'manifest coverage mismatch')
  expectProblem(m => { m.seedOrder.recordIds.reverse() }, 'manifest seed order mismatch')
  expectProblem(m => { m.files.v3Scorer.sha256 = '0'.repeat(64) }, 'hash mismatch: mem-answer-02-v3-scorer.mjs')
  expectProblem(m => { m.files.v3ScorerTest.sha256 = '0'.repeat(64) }, 'hash mismatch: mem-answer-02-v3-scorer.test.mjs')
  expectProblem(m => { m.files.reusedScorer.sha256 = '0'.repeat(64) }, 'hash mismatch: mem-answer-02-scorer.mjs')
  expectProblem(m => { m.files.v3Scorer.path = 'mem-answer-02-v3-scorer.test.mjs' }, 'manifest path mismatch: v3Scorer')
  expectProblem(m => { delete m.files.reusedScorer }, 'manifest file set mismatch')
  expectProblem(m => { m.files.extraScorer = { path: 'mem-answer-02-scorer.mjs', sha256: m.files.reusedScorer.sha256 } }, 'manifest file set mismatch')

  const output = execFileSync(process.execPath, [CHECKER, 'verify'], {
    cwd: tmpdir(),
    env: { ...process.env, PATH: '', GIT_DIR: '/nonexistent-git-dir' },
    encoding: 'utf8',
  })
  assert.equal(JSON.parse(output).ok, true)
})

test('score command refuses unconditionally and freeze baseline override fails closed', () => {
  for (const args of [['score'], ['score', '--opt-in=yes']]) {
    const run = spawnSync(process.execPath, [CHECKER, ...args], { cwd: tmpdir(), encoding: 'utf8' })
    assert.equal(run.status, 2, `score ${args.join(' ')} exit status`)
    assert.match(run.stderr, /SCORE BLOCKED/)
  }
  const manifestPath = join(DIR, 'mem-answer-02-v3-manifest.json')
  const before = sha256(readFileSync(manifestPath))
  const badFreeze = spawnSync(process.execPath, [CHECKER, 'freeze'], {
    cwd: tmpdir(),
    env: { ...process.env, MEM_ANSWER_02_V3_BASELINE: '0'.repeat(40) },
    encoding: 'utf8',
  })
  assert.notEqual(badFreeze.status, 0)
  assert.match(badFreeze.stderr, /baseline override rejected/)
  assert.equal(sha256(readFileSync(manifestPath)), before)
})

test('MEM-ANSWER-01 and MEM-ANSWER-02 v2 frozen assets remain byte-identical to their freezes', () => {
  assert.equal(verifyV2FrozenManifest().ok, true)
  const pinnedHashes = {
    'mem-answer-01-corpus.json': 'b7066f2cc1236423a51e4cb31eabf84c882e9a3aa3eeb7a018bc3b5b2a045d72',
    'mem-answer-01-manifest.json': 'c40bde5a5e820e1a17320537ec69bfc95b435b65d55c1521bd801e941771fb4b',
    'mem-answer-01-protocol.md': 'd2f7b1b1beadb7aedeff5c97e3d49d05a27bfd1b5fd51d6b76f459f770813088',
    'mem-answer-01-report.md': 'e7965b727ce032839b3afaf90248f470843556ffb6f30c7e1979895cbe348047',
    'mem-answer-01.mjs': '58a962ddb527ff9a5f831560236742f12850bb1edaec92ccc6183676508d7846',
    'mem-answer-01.test.mjs': '48353e6ab692517a73fe38d69c315c9d1847677b58251785bf0c92128faaf875',
    'mem-answer-02-check.mjs': 'd86013df7203b6c43c37a49edd76f3be9da2fa2ee0973889df34bc2e8e80c130',
    'mem-answer-02-corpus.json': '4c57a77de379dbe1225a55449432de423a0a25b3764a1e86baf62ccfe6ee2823',
    'mem-answer-02-coverage.mjs': 'b86ea6e5cd57a12d92f39f65bd899ad630b411dff2f2198970c64085f5d6ef76',
    'mem-answer-02-coverage.test.mjs': 'f547434978488026e4855b250700ad67595e1b49b897f4dcf1d9627dbacbd994',
    'mem-answer-02-manifest.json': '36c5d93fe3c86c5b64da4f4e212d856f7ff9ac51139a0e44aed179f1b085b097',
    'mem-answer-02-protocol.md': '654c65e7a08e0a918351c353cd80574a4ccdd85f764dc088d39e2df9f36e5530',
    'mem-answer-02-scorer.mjs': 'a54b1e05d7e3decaaa51354b9a1998a5751956ef8f20086f8c64a60614d3c4d0',
    'mem-answer-02-scorer.test.mjs': '42bba7d23f637473bfbfd99028b0ace1f2f5cfb079a63e82dee7de9d1063b274',
    'mem-answer-02.test.mjs': 'b232268c25be72c19570e904a1683be83fd734a3c87dda5df8510ec068ad4660',
  }
  for (const [file, expected] of Object.entries(pinnedHashes)) {
    assert.equal(sha256(readFileSync(join(DIR, file))), expected, file)
  }
})
