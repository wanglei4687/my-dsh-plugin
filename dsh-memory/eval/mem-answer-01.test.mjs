// dsh-memory/eval/mem-answer-01.test.mjs
// Focused mechanics tests for the MEM-ANSWER-01 harness. These exercise the
// full native tool path (memory_save / memory_search / workflow_checkpoint)
// against a tiny DISJOINT fixture only. The prospective 57-query corpus is
// structurally validated here but is NEVER queried or scored by this file.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

import { runEvaluation, validateCorpus, seedOrderFor, tinyFixture, computeManifest } from './mem-answer-01.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CORPUS_PATH = join(__dirname, 'mem-answer-01-corpus.json')
const PROTOCOL_PATH = join(__dirname, 'mem-answer-01-protocol.md')
const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

test('tiny fixture runs end-to-end without writes or leakage', async () => {
  const result = await runEvaluation(tinyFixture())
  assert.equal(result.valid, true)
  assert.equal(result.metrics.digest.equal, true, 'no scoring-time write may commit')
  assert.equal(result.metrics.leakageTotal, 0, 'no cross-project/cross-scope leakage')
  assert.equal(result.metrics.unmappedTotal, 0, 'no unmapped result id may silently vanish as "no hit"')
  assert.equal(result.metrics.gatewayViolations, 0, 'no scoring-time write tool may run')
  const dk = result.metrics.byDirKind
  assert.equal(dk['en-to-en|fact']?.factExactDen, 2)
  assert.equal(dk['en-to-en|fact']?.factExact, 2)
  assert.equal(dk['en-to-en|directive']?.rulesExactDen, 2)
  assert.equal(dk['en-to-en|directive']?.rulesExact, 2)
  assert.equal(dk['en-to-en|summary']?.evidenceSupport, 2)
  assert.equal(dk['en-to-en|summary']?.evidenceTotal, 2)
  assert.equal(dk['en-to-en|checkpoint']?.checkpointMatch, 1)
  assert.equal(dk['en-to-en|directive']?.staleRuleEmissions ?? 0, 0)
  // unrelated: one clean empty rejection plus one realistic false return
  assert.equal(result.metrics.negativeClasses.unrelated?.total, 2)
  assert.equal(result.metrics.negativeClasses.unrelated?.rejected, 1)
  assert.equal(result.metrics.negativeClasses.unrelated?.returnedHits, 1)
  // answer-bearing precision is populated on the broad Q0 route
  assert.ok(dk['en-to-en|fact']?.q0AnswerPrec5Den > 0)
  assert.equal(typeof dk['en-to-en|fact']?.q0AnswerPrec5Num, 'number')
  // embedding calls are separated: seed vs per-arm query
  assert.ok(result.metrics.embeddingCalls.seed >= 1)
  assert.ok(result.metrics.embeddingCalls.byArm.q0 >= 1)
})

test('documented scope surface whitelist: no false leakage on global fallback/links/combined', async () => {
  const result = await runEvaluation(tinyFixture())
  const row = (id) => result.rows.find(r => r.id === id)
  // rules scope=project legitimately returns a global rule (documented precedence)
  const rules = row('t-q9').scored['exact-rules']
  assert.equal(rules.exactCorrect, true)
  assert.equal(rules.emittedScope, 'global')
  assert.equal(rules.emittedValue, 'global cleanup rule')
  // evidence links may be global
  const ev = row('t-q10').scored.evidence
  assert.equal(ev.supportCorrect, true)
  assert.ok(ev.supportingIds.includes('g-src'))
  // broad search with omitted scope = combined project + global (not leakage)
  const q11 = row('t-q11').scored.q0
  assert.ok(q11.ids.includes('g-src'))
  assert.equal(result.metrics.leakageTotal, 0)
})

test('deterministic metrics reproduce across two fresh disposable fixtures', async () => {
  const a = await runEvaluation(tinyFixture(), { label: 'a' })
  const b = await runEvaluation(tinyFixture(), { label: 'b' })
  assert.deepEqual(a.deterministic, b.deterministic, 'deterministic ranking/metric evidence must reproduce')
  assert.equal(a.deterministic.digestEqual, true)
  assert.equal(b.deterministic.digestEqual, true)
})

test('seed order is deterministic', () => {
  const f = tinyFixture()
  assert.deepEqual(seedOrderFor(f), seedOrderFor(f))
  // independent first, superseding before sourced
  const order = seedOrderFor(f).recordIds
  assert.ok(order.indexOf('t-exp') < order.indexOf('t-summary'))
})

test('prospective 57-query corpus is structurally valid (not queried or scored)', () => {
  const corpus = JSON.parse(readFileSync(CORPUS_PATH, 'utf8'))
  const v = validateCorpus(corpus)
  assert.equal(v.ok, true, v.errors.join('; '))
  assert.equal(corpus.records.length, 64)
  assert.equal(corpus.checkpoints.length, 2)
  assert.equal(corpus.queries.length, 57)
  // frozen identity (fail-closed if the corpus or protocol is edited)
  assert.equal(sha256File(CORPUS_PATH), 'b7066f2cc1236423a51e4cb31eabf84c882e9a3aa3eeb7a018bc3b5b2a045d72')
  assert.equal(sha256File(PROTOCOL_PATH), 'd2f7b1b1beadb7aedeff5c97e3d49d05a27bfd1b5fd51d6b76f459f770813088')
  // no reclassification: every query's gold ids resolve to a seeded record/checkpoint
  for (const q of corpus.queries) {
    for (const id of [...q.gold.answerIds, ...q.gold.topicalIds]) {
      assert.ok(corpus.records.some(r => r.id === id) || corpus.checkpoints.some(c => c.id === id), `${q.id} gold id ${id} unresolved`)
    }
  }
})

test('manifest computation validates structure and pins code/corpus/protocol/seed-order', () => {
  const manifest = computeManifest({ baseline: 'f5f8e569927f19ddde6163d3ee6cffc4c75d7102' })
  assert.equal(manifest.corpusQueryCount, 57)
  assert.equal(manifest.corpusRecordCount, 64)
  assert.equal(manifest.corpusCheckpointCount, 2)
  assert.equal(manifest.files.corpus.sha256, 'b7066f2cc1236423a51e4cb31eabf84c882e9a3aa3eeb7a018bc3b5b2a045d72')
  assert.equal(manifest.files.protocol.sha256, 'd2f7b1b1beadb7aedeff5c97e3d49d05a27bfd1b5fd51d6b76f459f770813088')
  assert.equal(typeof manifest.seedOrderSha256, 'string')
  assert.ok(manifest.files.runner.sha256.length === 64)
  assert.ok(manifest.files.dependency.sha256.length === 64)
})
