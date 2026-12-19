import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  queryInstructionVariants,
  queryInstructionVariantIds,
  variantAppliesToQuery,
} from './query-instruction-variants.mjs'
import {
  aggregateRun,
  instructionOverhead,
  nearestRankPercentile,
  pairedComparison,
  scoreReturned,
  summarizeCorpus,
  summarizeRows,
  timingStats,
} from './query-instruction-metrics.mjs'
import {
  deterministicEmbed,
  fetchOllamaDigest,
  prepareReplayCache,
  runFixtureEvaluation,
  validateCorpus,
} from './query-instruction-backend.mjs'
import {
  validateReport,
  validateAgainstSchema,
} from './query-instruction-report.mjs'
import {
  parseArgs,
  runQueryInstructionEvaluation,
  splitDisjointness,
  verifyManifest,
} from './query-instruction-run.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const EVAL_DIR = HERE
const REPO_ROOT = join(HERE, '..', '..')
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const development = readJson(join(EVAL_DIR, 'query-instruction-corpus.development.json'))
const heldout = readJson(join(EVAL_DIR, 'query-instruction-corpus.heldout.json'))
const manifest = readJson(join(EVAL_DIR, 'query-instruction-manifest.json'))
const schema = readJson(join(EVAL_DIR, 'query-instruction-report.schema.json'))

function tinyCorpus() {
  return {
    schemaVersion: 'mem-query-01-corpus-v1',
    split: 'heldout',
    corpusVersion: 'query-instruction-test-v1',
    projects: [{
      fixtureProjectId: 'tiny-en-project',
      language: 'en',
      records: [
        {
          fixtureId: 'tiny-invoice-pg',
          scenarioId: 'tiny-invoice',
          text: 'The billing API stores invoices in PostgreSQL.',
          memoryType: 'fact',
          recordKind: 'fact',
          record: { kind: 'fact' },
          nearDuplicateOf: null,
          distractorFor: null,
          lifecycle: 'active',
        },
        {
          fixtureId: 'tiny-invoice-mysql',
          scenarioId: 'tiny-invoice',
          text: 'The billing API stores invoices in MySQL.',
          memoryType: 'fact',
          recordKind: 'fact',
          record: { kind: 'fact' },
          nearDuplicateOf: 'tiny-invoice-pg',
          distractorFor: 'tiny-invoice-pg',
          lifecycle: 'active',
        },
      ],
    }],
    queries: [
      {
        queryId: 'tiny-positive',
        scenarioId: 'tiny-invoice',
        projectId: 'tiny-en-project',
        text: 'Where are invoices stored?',
        direction: 'en-to-en',
        queryLanguage: 'en',
        documentLanguage: 'en',
        memoryType: 'fact',
        relevantIds: ['tiny-invoice-pg'],
        answerIds: ['tiny-invoice-pg'],
        absentKind: null,
        queryStyle: 'direct',
        explicitPurpose: null,
      },
      {
        queryId: 'tiny-absent',
        scenarioId: 'tiny-unrelated',
        projectId: 'tiny-en-project',
        text: 'How do I bake sourdough bread?',
        direction: 'en-to-en',
        queryLanguage: 'en',
        documentLanguage: 'en',
        memoryType: 'fact',
        relevantIds: [],
        answerIds: [],
        absentKind: 'unrelated',
        queryStyle: 'absent',
        explicitPurpose: null,
      },
    ],
  }
}

function metricRow({ queryId, returnedIds, relevantIds, answerIds, absentKind = null, direction = 'en-to-en', memoryType = 'fact', queryEmbeddings = 1 }) {
  return {
    queryId,
    scenarioId: queryId,
    projectId: 'p',
    direction,
    queryLanguage: 'en',
    documentLanguage: 'en',
    memoryType,
    queryStyle: absentKind ? 'absent' : 'direct',
    explicitPurpose: null,
    absentKind,
    relevantIds,
    answerIds,
    primary: {
      returnedIds,
      returnedCount: returnedIds.length,
      estimatedReturnedTokens: 10,
      queryEmbeddings,
      timings: { endToEndMs: 1, embeddingMs: 0.2, outsideEmbeddingMs: 0.8 },
    },
    keyword: null,
    semantic: null,
    strict: {},
  }
}

test('Q0-Q5 registry preserves the exact versioned instruction strings and Q5 purpose bound', () => {
  assert.deepEqual(queryInstructionVariantIds, ['Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5-decision-v1'])
  assert.equal(queryInstructionVariants.Q0.prefix, '')
  assert.equal(queryInstructionVariants.Q1.prefix,
    'Instruct: Retrieve relevant project memories and engineering decisions\nQuery: ')
  assert.equal(queryInstructionVariants.Q2.prefix,
    'Instruct: Retrieve stored memories relevant to answering the query.\nQuery: ')
  assert.equal(queryInstructionVariants.Q3.prefix,
    'Instruct: Retrieve memories that contain information needed to answer the query, including facts, preferences, decisions, constraints and past experiences.\nQuery: ')
  assert.equal(queryInstructionVariants.Q4.prefix,
    'Instruct: 检索能够回答查询的相关记忆，包括事实、偏好、决策、约束和历史经验。\nQuery: ')
  assert.equal(queryInstructionVariants['Q5-decision-v1'].prefix,
    'Instruct: Retrieve applicable project decisions and their reasons relevant to answering the query.\nQuery: ')
  assert.equal(queryInstructionVariants['Q5-decision-v1'].requiresPurpose, 'project_decision')
  assert.equal(variantAppliesToQuery(queryInstructionVariants['Q5-decision-v1'], { explicitPurpose: null }), false)
  assert.equal(variantAppliesToQuery(queryInstructionVariants['Q5-decision-v1'], { explicitPurpose: 'project_decision' }), true)
  assert.equal(variantAppliesToQuery(queryInstructionVariants.Q1, { explicitPurpose: null }), true)
  assert.equal(new Set(queryInstructionVariantIds.map(id => queryInstructionVariants[id].prefixSha256)).size,
    queryInstructionVariantIds.length)
})

test('deterministic embedder mirrors the existing 64-dimensional NFKC/lowercase FNV-1a algorithm', () => {
  function mirrored(text, dimensions = 64) {
    const v = new Float32Array(dimensions)
    const s = String(text).normalize('NFKC').toLowerCase()
    const bump = (str) => {
      let h = 2166136261
      for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619)
      v[(h >>> 0) % dimensions] += 1
    }
    for (let i = 0; i + 2 < s.length; i++) bump(s.slice(i, i + 3))
    for (const w of s.split(/[^\p{L}\p{N}]+/u)) if (w) bump(w)
    bump(s)
    let n = 0
    for (let i = 0; i < dimensions; i++) n += v[i] * v[i]
    n = Math.sqrt(n) || 1
    for (let i = 0; i < dimensions; i++) v[i] /= n
    return Array.from(v)
  }
  const text = 'The billing API stores invoices in PostgreSQL。开发环境备份保留七天。'
  const actual = deterministicEmbed(text)
  assert.deepEqual(actual, mirrored(text))
  assert.equal(actual.length, 64)
  assert.ok(actual.some(value => value !== 0))
  assert.ok(Math.abs(Math.sqrt(actual.reduce((sum, value) => sum + value * value, 0)) - 1) < 1e-6)
  assert.deepEqual(deterministicEmbed('ＡＢＣ'), deterministicEmbed('abc'))
  assert.equal(deterministicEmbed('abc', 1024).length, 1024)
  assert.ok(deterministicEmbed('abc', 1024).slice(0, 256).some(value => value !== 0))
  assert.notDeepEqual(deterministicEmbed('abc', 64), deterministicEmbed('abc', 128))
})

test('frozen corpora, manifest hashes, counts and split boundaries are consistent', () => {
  assert.equal(verifyManifest(manifest, REPO_ROOT).ok, true)
  assert.equal(validateCorpus(development).ok, true)
  assert.equal(validateCorpus(heldout).ok, true)
  assert.equal(splitDisjointness(development, heldout).ok, true)
  assert.equal(development.split, 'development')
  assert.equal(heldout.split, 'heldout')
  assert.equal(development.corpusVersion, manifest.corpusVersion)
  assert.equal(heldout.corpusVersion, manifest.corpusVersion)
  const developmentCounts = summarizeCorpus(development)
  const heldoutCounts = summarizeCorpus(heldout)
  assert.deepEqual(developmentCounts, manifest.counts.development)
  assert.deepEqual(heldoutCounts, manifest.counts.heldout)

  for (const direction of ['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en']) {
    assert.equal(developmentCounts.directions[direction].positives, 8)
    assert.equal(developmentCounts.directions[direction].absent, 4)
    assert.equal(heldoutCounts.directions[direction].positives, 13)
    assert.equal(heldoutCounts.directions[direction].absent, 6)
    assert.deepEqual(heldoutCounts.directions[direction].absentByKind,
      { 'missing-attribute': 2, 'topical-no-answer': 2, unrelated: 2 })
    assert.equal(developmentCounts.directions[direction].absentByKind['missing-attribute'], 2)
    assert.equal(developmentCounts.directions[direction].absentByKind['topical-no-answer'], 1)
    assert.equal(developmentCounts.directions[direction].absentByKind.unrelated, 1)
  }
  assert.equal(developmentCounts.records, 38)
  assert.equal(heldoutCounts.records, 52)
  assert.equal(developmentCounts.queries, 48)
  assert.equal(heldoutCounts.queries, 76)

  for (const corpus of [development, heldout]) {
    for (const project of corpus.projects) {
      const records = project.records
      const distractors = records.filter(record => record.distractorFor !== null)
      assert.ok(distractors.length >= 6)
      assert.ok(records.some(record => record.nearDuplicateOf !== null))
      const ids = new Set(records.map(record => record.fixtureId))
      for (const record of records.filter(record => record.nearDuplicateOf !== null)) {
        assert.ok(ids.has(record.nearDuplicateOf))
      }
    }
    const answered = new Set(corpus.queries.flatMap(query => query.answerIds))
    for (const project of corpus.projects) {
      assert.ok(project.records.some(record => !answered.has(record.fixtureId) && record.distractorFor === null &&
        record.nearDuplicateOf === null))
    }
    for (const query of corpus.queries) {
      for (const id of query.answerIds) assert.ok(query.relevantIds.includes(id))
      if (query.relevantIds.length > 0) {
        assert.equal(query.absentKind, null)
        assert.ok(query.relevantIds.length >= query.answerIds.length)
      } else {
        assert.ok(['missing-attribute', 'topical-no-answer', 'unrelated'].includes(query.absentKind))
      }
    }
    assert.ok(corpus.queries.some(query => query.relevantIds.length > query.answerIds.length))
    assert.ok(corpus.queries.some(query => query.queryStyle === 'ambiguous-answerable'))
    assert.equal(corpus.queries.filter(query => query.explicitPurpose === 'project_decision').length > 0, true)
  }
  assert.equal(manifest.legacyDiagnostic.cases, 24)
  assert.equal(manifest.legacyDiagnostic.mergedIntoScores, false)
  assert.equal(manifest.frozenGates.requireGatewayTop1QueryIds.length, 4)
})

test('pure scoring reports complete numerators/denominators, subgroups and paired gains/losses', () => {
  const positiveA = metricRow({
    queryId: 'p1', returnedIds: ['x', 'support', 'answer'], relevantIds: ['support', 'answer'],
    answerIds: ['answer'], queryEmbeddings: 1,
  })
  const positiveB = metricRow({
    queryId: 'p2', returnedIds: ['answer', 'x'], relevantIds: ['answer'], answerIds: ['answer'], queryEmbeddings: 1,
  })
  const absentRejected = metricRow({
    queryId: 'a1', returnedIds: [], relevantIds: [], answerIds: [], absentKind: 'unrelated', queryEmbeddings: 0,
  })
  const absentReturned = metricRow({
    queryId: 'a2', returnedIds: ['x'], relevantIds: [], answerIds: [], absentKind: 'missing-attribute', queryEmbeddings: 0,
  })
  const summary = summarizeRows([positiveA, positiveB, absentRejected, absentReturned])
  assert.deepEqual(summary.top1, { value: 0.5, numerator: 1, denominator: 2 })
  assert.deepEqual(summary.recall5, { value: 1, numerator: 2, denominator: 2 })
  assert.equal(summary.mrr5.value, 0.75)
  assert.equal(summary.mrr5.numerator, 1.5)
  assert.equal(summary.mrr5.denominator, 2)
  assert.deepEqual(summary.answerRecall5, { value: 1, numerator: 2, denominator: 2 })
  assert.deepEqual(summary.answerPrecision5, { value: 0.2, numerator: 2, denominator: 10 })
  assert.deepEqual(summary.absentRejection, { value: 0.5, numerator: 1, denominator: 2 })
  assert.equal(summary.rejectionByKind.unrelated.value, 1)
  assert.equal(summary.rejectionByKind['missing-attribute'].value, 0)
  assert.equal(summary.rejectionByKind['topical-no-answer'].value, null)

  const aggregate = aggregateRun([positiveA, positiveB, absentRejected, absentReturned])
  assert.equal(aggregate.byDirection['en-to-en'].counts.positives, 2)
  assert.equal(aggregate.byType.fact.counts.positives, 2)
  assert.equal(aggregate.byDirectionType['en-to-en|fact'].counts.absent, 2)
  assert.equal(aggregate.byAbsentKind.unrelated.numerator, 1)
  assert.equal(scoreReturned(positiveA, positiveA.primary.returnedIds).answerHits, 1)
  assert.equal(scoreReturned(absentReturned, []).rejected, true)
  assert.equal(scoreReturned(absentReturned, ['x']).rejected, false)

  const baseline = [
    metricRow({ queryId: 'p1', returnedIds: ['answer'], relevantIds: ['answer'], answerIds: ['answer'] }),
    metricRow({ queryId: 'p2', returnedIds: ['x'], relevantIds: ['answer'], answerIds: ['answer'] }),
    metricRow({ queryId: 'a1', returnedIds: ['x'], relevantIds: [], answerIds: [], absentKind: 'unrelated' }),
    metricRow({ queryId: 'a2', returnedIds: [], relevantIds: [], answerIds: [], absentKind: 'missing-attribute' }),
  ]
  const candidate = [
    metricRow({ queryId: 'p1', returnedIds: ['x', 'answer'], relevantIds: ['answer'], answerIds: ['answer'] }),
    metricRow({ queryId: 'p2', returnedIds: ['answer'], relevantIds: ['answer'], answerIds: ['answer'] }),
    metricRow({ queryId: 'a1', returnedIds: [], relevantIds: [], answerIds: [], absentKind: 'unrelated' }),
    metricRow({ queryId: 'a2', returnedIds: [], relevantIds: [], answerIds: [], absentKind: 'missing-attribute' }),
  ]
  const paired = pairedComparison(baseline, candidate)
  assert.equal(paired.commonQueryCount, 4)
  assert.equal(paired.metrics.top1.gained, 1)
  assert.equal(paired.metrics.top1.lost, 1)
  assert.equal(paired.metrics.top1.delta, 0)
  assert.deepEqual(paired.metrics.top1.gainedQueryIds, ['p2'])
  assert.deepEqual(paired.metrics.top1.lostQueryIds, ['p1'])
  assert.equal(paired.metrics.recall5.gained, 1)
  assert.equal(paired.metrics.recall5.lost, 0)
  assert.equal(paired.metrics.recall5.delta, 0.5)
  assert.equal(paired.metrics.mrr5.delta, 0.25)
  assert.equal(paired.metrics.answerPrecision5.delta, 0.1)
  assert.equal(paired.metrics.absentRejection.gained, 1)
  assert.equal(paired.metrics.absentRejection.lost, 0)
  assert.equal(paired.metrics.absentRejection.delta, 0.5)
  assert.equal(paired.byDirection['en-to-en'].metrics?.top1, undefined)
  assert.equal(paired.byDirection['en-to-en'].top1.delta, 0)
  assert.equal(paired.byAbsentKind.unrelated.absentRejection.gained, 1)
  assert.equal(paired.queryEmbeddingCalls.delta, 0)
})

test('instruction overhead, nearest-rank percentiles and timing summaries are explicit', () => {
  const overhead = instructionOverhead(queryInstructionVariants.Q4.prefix)
  assert.equal(overhead.utf16Length, queryInstructionVariants.Q4.prefix.length)
  assert.equal(overhead.codePointLength, [...queryInstructionVariants.Q4.prefix].length)
  assert.equal(overhead.estimatedTokens, Math.ceil(queryInstructionVariants.Q4.prefix.length / 4))
  assert.match(overhead.estimateMethod, /rough/)
  assert.deepEqual(instructionOverhead('😀'), {
    utf16Length: 2,
    codePointLength: 1,
    estimatedTokens: 1,
    estimateMethod: 'ceil(utf16 code units / 4); rough estimate, not a tokenizer',
    codePointMethod: 'Unicode code points via string iteration',
  })
  assert.equal(nearestRankPercentile([4, 1, 3, 2], 50), 2)
  assert.equal(nearestRankPercentile([4, 1, 3, 2], 95), 4)
  assert.equal(nearestRankPercentile([], 50), null)
  assert.deepEqual(timingStats([1, 2, 3]), {
    count: 3, p50: 2, p95: 3, min: 1, max: 3, nearestRank: true,
  })
})

test('deterministic backend is isolated, reusable across fresh hosts and restores fetch', async (t) => {
  const originalFetch = globalThis.fetch
  const blockedFetch = () => { throw new Error('network must not be used by deterministic backend') }
  globalThis.fetch = blockedFetch
  t.after(() => { globalThis.fetch = originalFetch })
  const corpus = tinyCorpus()
  assert.equal(validateCorpus(corpus).ok, true)
  const options = {
    corpus,
    backend: 'deterministic',
    profileId: 'qwen3-legacy',
    variant: queryInstructionVariants.Q0,
    includeDiagnostics: true,
    includeStrict: false,
  }
  const first = await runFixtureEvaluation(options)
  const second = await runFixtureEvaluation(options)
  assert.equal(first.valid, true)
  assert.equal(second.valid, true)
  assert.equal(first.rows.length, 2)
  assert.deepEqual(
    first.rows.map(row => row.primary.returnedIds),
    second.rows.map(row => row.primary.returnedIds),
  )
  assert.equal(first.documentEmbeddingCalls, 2)
  for (const row of first.rows) {
    assert.equal(row.primary.queryEmbeddings, 1)
    assert.equal(row.keyword.queryEmbeddings, 0)
    assert.equal(row.semantic.queryEmbeddings, 1)
    assert.equal(row.strict && Object.keys(row.strict).length, 0)
  }
  assert.equal(globalThis.fetch, blockedFetch)
  assert.equal(first.modelDigest, second.modelDigest)
  assert.equal(first.digestKind, 'synthetic')

  const invalidQuery = structuredClone(corpus)
  invalidQuery.queries[0].relevantIds = ['missing-fixture']
  invalidQuery.queries[0].answerIds = ['missing-fixture']
  const invalid = await runFixtureEvaluation({ ...options, corpus: invalidQuery })
  assert.equal(invalid.valid, false)
  assert.equal(invalid.invalidations[0].code, 'corpus-invalid')
  assert.equal(invalid.rows.length, 0)
})

test('ollama replay uses only loopback tags/embeddings, validates vectors and replays exact cache keys', async () => {
  const corpus = tinyCorpus()
  const calls = []
  const digest = 'fixture-replay-digest'
  const fakeFetch = async (url, init = {}) => {
    const target = String(url)
    calls.push(target)
    if (target === 'http://127.0.0.1:11434/api/tags') {
      return {
        ok: true, status: 200, redirected: false,
        json: async () => ({ models: [{ name: 'qwen3-embedding:0.6b', digest }] }),
      }
    }
    assert.equal(target, 'http://127.0.0.1:11434/v1/embeddings')
    assert.equal(init.redirect, 'error')
    const body = JSON.parse(init.body)
    assert.equal(body.model, 'qwen3-embedding:0.6b')
    const inputs = Array.isArray(body.input) ? body.input : [body.input]
    return {
      ok: true, status: 200, redirected: false,
      json: async () => ({
        data: inputs.map((input, index) => ({
          index,
          embedding: deterministicEmbed(input, 1024),
        })),
      }),
    }
  }
  const replay = await prepareReplayCache({
    profiles: ['qwen3-legacy'],
    variants: [queryInstructionVariants.Q0],
    corpora: [corpus],
    fetchImpl: fakeFetch,
    batchSize: 4,
  })
  assert.equal(replay.cachedVectors, 4)
  assert.equal(replay.batches.length, 1)
  assert.equal(replay.digests['qwen3-embedding:0.6b'], digest)
  assert.ok(calls.every(url => url === 'http://127.0.0.1:11434/api/tags' ||
    url === 'http://127.0.0.1:11434/v1/embeddings'))
  calls.length = 0
  const run = await runFixtureEvaluation({
    corpus,
    backend: 'ollama-replay',
    profileId: 'qwen3-legacy',
    variant: queryInstructionVariants.Q0,
    replay,
    fetchImpl: fakeFetch,
    includeDiagnostics: true,
    includeStrict: false,
  })
  assert.equal(run.valid, true)
  assert.equal(run.rows.length, 2)
  assert.equal(run.modelDigest, digest)
  assert.equal(run.rawDimensions, 1024)
  assert.equal(run.outputDimensions, 1024)
  assert.equal(run.documentEmbeddingCalls, 2)
  assert.ok(calls.every(url => url === 'http://127.0.0.1:11434/api/tags'))

  await assert.rejects(
    fetchOllamaDigest(async () => ({
      ok: true, status: 200, redirected: true,
      json: async () => ({ models: [{ name: 'qwen3-embedding:0.6b', digest }] }),
    }), 'qwen3-embedding:0.6b'),
    /rejects redirects/,
  )
  await assert.rejects(
    prepareReplayCache({
      profiles: ['qwen3-legacy'],
      variants: [queryInstructionVariants.Q0],
      corpora: [corpus],
      fetchImpl: async (url, init = {}) => {
        if (String(url).endsWith('/api/tags')) {
          return {
            ok: true, status: 200, redirected: false,
            json: async () => ({ models: [{ name: 'qwen3-embedding:0.6b', digest }] }),
          }
        }
        const body = JSON.parse(init.body)
        const inputs = Array.isArray(body.input) ? body.input : [body.input]
        return {
          ok: true, status: 200, redirected: false,
          json: async () => ({
            data: inputs.map((input, index) => ({ index, embedding: deterministicEmbed(input, 64) })),
          }),
        }
      },
    }),
    /raw dimensions/,
  )
})

test('CLI argument parsing is strict and defaults to all frozen profiles/variants/splits', () => {
  const defaults = parseArgs([])
  assert.equal(defaults.backend, 'deterministic')
  assert.deepEqual(defaults.profiles, ['qwen3-legacy', 'qwen3', 'qwen3-256'])
  assert.deepEqual(defaults.variantIds, ['Q0', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5-decision-v1'])
  assert.deepEqual(defaults.splits, ['development', 'heldout'])
  assert.equal(defaults.write, true)
  const custom = parseArgs([
    '--backend=ollama-replay',
    '--profiles=qwen3',
    '--variants=Q0,Q5-decision-v1',
    '--splits=heldout',
    '--batch-size=2',
    '--no-write=true',
  ])
  assert.equal(custom.backend, 'ollama-replay')
  assert.deepEqual(custom.profiles, ['qwen3'])
  assert.deepEqual(custom.variantIds, ['Q0', 'Q5-decision-v1'])
  assert.deepEqual(custom.splits, ['heldout'])
  assert.equal(custom.batchSize, 2)
  assert.equal(custom.write, false)
  assert.throws(() => parseArgs(['--backend=unknown']), /Unknown backend/)
  assert.throws(() => parseArgs(['--variants=Q9']), /Unknown variant/)
  assert.throws(() => parseArgs(['--profiles=bge-m3']), /Unknown profile/)
  assert.throws(() => parseArgs(['--splits=train']), /Unknown split/)
})

test('runner builds a schema-valid, paired deterministic report without claiming improvement', async () => {
  const result = await runQueryInstructionEvaluation({
    backend: 'deterministic',
    profiles: ['qwen3-legacy'],
    variantIds: ['Q0', 'Q1'],
    splits: ['heldout'],
    write: false,
  })
  const report = result.report
  assert.equal(report.schemaVersion, 'mem-query-01-report-v1')
  assert.equal(report.suite, 'MEM-QUERY-01')
  assert.equal(report.backend, 'deterministic')
  assert.match(report.evidenceClass, /synthetic-regression-only/)
  assert.equal(report.validity.overall, true)
  assert.equal(report.validity.reproducibility.ok, true)
  assert.equal(report.validity.reproducibility.checkedPasses, 2)
  assert.equal(report.runs.length, 2)
  assert.equal(report.runs[0].queries.length, 76)
  assert.ok(report.runs[0].diagnostics.keyword)
  assert.ok(report.runs[0].diagnostics.semantic)
  assert.equal('keyword' in report.runs[0].queries[0], false)
  assert.equal(report.runs[1].pairedVsQ0.commonQueryCount, 76)
  assert.equal(report.decision, 'hold')
  assert.ok(report.reasons.some(reason => /synthetic/i.test(reason)))
  assert.ok(report.reasons.some(reason => /proposed minimum/i.test(reason)))
  assert.equal(report.corpus.heldout.directions['zh-to-zh'].positives, 13)
  assert.equal(report.corpus.heldout.directions['zh-to-zh'].absent, 6)
  assert.equal(report.corpus.development.directions['en-to-en'].positives, 8)
  assert.ok(report.unresolvedTradeoffs.some(item => /Chinese-directed suite remains a separate unchanged diagnostic/.test(item)))
  assert.equal(report.memRecall01Requirements.length >= 6, true)
  const validation = validateReport(report, schema)
  assert.equal(validation.valid, true, validation.errors.join('\n'))
  assert.ok(result.markdown.includes('# MEM-QUERY-01 query-instruction recall evaluation'))
  assert.ok(result.markdown.includes('## Decision'))
  assert.ok(result.markdown.includes('## Overall results'))
  assert.ok(result.markdown.includes('## Paired changes vs Q0'))
  assert.ok(result.markdown.includes('## MEM-RECALL-01 requirements'))
  const mutated = structuredClone(report)
  mutated.decision = 'promote'
  assert.equal(validateReport(mutated, schema).valid, false)
  assert.ok(validateAgainstSchema(schema, mutated, '$', []).length > 0)
})
