// Offline comparison over frozen rankings. No provider or storage dependencies.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pairedComparison } from './query-instruction-metrics.mjs'

const read = name => readFileSync(new URL('./mem-eval-01/' + name, import.meta.url))
const decision = 'Q5-decision-v1'

function verified(name, digest) {
  const bytes = read(name)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, name)
  return JSON.parse(bytes)
}

export function loadArchive() {
  const evidence = JSON.parse(read('evidence.json'))
  const manifest = verified('manifest-archived.json', evidence.identity.manifest.sha256)
  const report = verified('mem-eval-01-real-report-v1.json', evidence.realEvaluation.report.json.sha256)
  assert.equal(report.manifest.sha256, evidence.identity.manifest.sha256)
  assert.equal(report.hashes.heldoutCorpus.sha256, manifest.files.heldoutCorpus.sha256)
  const corpus = verified('corpus.heldout.json', manifest.files.heldoutCorpus.sha256)
  assert.equal(corpus.split, 'heldout')
  return { report, queries: corpus.queries, pin: manifest.realEvaluation }
}

// Pair by ID, taking labels and purpose from the corpus, never from predicted hits.
function align(run, queries, pin) {
  assert.equal(run.split, 'heldout')
  assert.equal(run.valid, true)
  assert.equal(run.profile.backendModel, pin.model)
  assert.equal(run.profile.modelDigest, pin.expectedDigest)
  const rows = new Map(run.queries.map(row => [row.queryId, row]))
  assert.equal(rows.size, run.queries.length, 'duplicate query')
  assert.equal(rows.size, queries.length, 'incomplete query set')
  return queries.map(query => {
    const primary = rows.get(query.queryId)
    assert.ok(Array.isArray(primary?.returnedIds), 'missing ranking for ' + query.queryId)
    return { ...query, primary }
  })
}

export function compare({ report, queries, pin }) {
  assert.equal(report.backend, 'ollama-replay')
  assert.equal(report.validity.overall, true)
  assert.equal(new Set(queries.map(q => q.queryId)).size, queries.length)
  const explicit = queries.filter(q => q.explicitPurpose === 'project_decision')
  return pin.profiles.map(profile => {
    const runs = report.runs.filter(run => run.profileId === profile)
    const variants = new Map(runs.map(run => [run.variantId, run]))
    assert.equal(variants.size, runs.length, 'duplicate variant')
    const baseline = align(variants.get('Q0'), queries, pin)
    const policies = {}
    for (const id of pin.queryInstructionVariants) {
      policies[id] = pairedComparison(baseline, align(variants.get(id), queries, pin))
    }
    const subset = align(variants.get(decision), explicit, pin)
    const byId = new Map(subset.map(row => [row.queryId, row]))
    policies['Q5 + Q0 fallback'] = pairedComparison(baseline, baseline.map(row => byId.get(row.queryId) ?? row))
    policies['Q5 subset'] = pairedComparison(baseline.filter(row => byId.has(row.queryId)), subset)
    return { profile, policies }
  })
}

function count(metric, invert = false) {
  const { numerator, denominator } = metric.candidate
  if (!denominator) return '—'
  const value = invert ? denominator - numerator : numerator
  const gain = invert ? metric.lost : metric.gained
  const loss = invert ? metric.gained : metric.lost
  return value + '/' + denominator + (gain || loss ? ' (+' + gain + '/−' + loss + ')' : '')
}

export function render(results) {
  const lines = [
    '# MEM-RECALL-01 offline comparison',
    '',
    'Decision remains **HOLD**. These are archived Ollama replay rankings. No live latency, threshold tuning or production changes.',
    '',
    'Run `node dsh-memory/eval/mem-recall-01.mjs` from the repository root to reproduce this report.',
    'Each cell counts queries. Parentheses show paired additions and removals versus same-profile Q0. A dash means no eligible queries.',
    'A false return means any hit on an absent query. Correct rejections and false returns partition that denominator. Fewer false returns are better.',
    'Q5 applies only to explicit project decisions. The subset compares those queries alone. The fallback row keeps Q0 everywhere else.',
  ]
  for (const { profile, policies } of results) {
    lines.push('', '## ' + profile, '',
      '| Policy | Top-1 | Recall@5 | Answer recall@5 | Correct rejections | False returns |',
      '| --- | --- | --- | --- | --- | --- |')
    for (const [id, { metrics: m }] of Object.entries(policies)) {
      lines.push('| ' + [id, count(m.top1), count(m.recall5), count(m.answerRecall5),
        count(m.absentRejection), count(m.absentRejection, true)].join(' | ') + ' |')
    }
    const entries = Object.entries(policies)
    const header = entries.map(([id]) => id).join(' | ')
    for (const [title, field, metric] of [
      ['False returns by absence kind', 'byAbsentKind', 'absentRejection'],
      ['False returns by direction', 'byDirection', 'absentRejection'],
      ['Top-1 by direction', 'byDirection', 'top1'],
      ['Top-1 by memory type', 'byType', 'top1'],
      ['Answer recall@5 by memory type', 'byType', 'answerRecall5'],
    ]) {
      lines.push('', '| ' + title + ' | ' + header + ' |', '|' + ' --- |'.repeat(entries.length + 1))
      for (const key of Object.keys(policies.Q0[field])) {
        const cells = entries.map(([, policy]) => count(policy[field][key][metric], metric === 'absentRejection'))
        lines.push('| ' + key + ' | ' + cells.join(' | ') + ' |')
      }
    }
  }
  return lines.join('\n') + '\n'
}

if (import.meta.main) process.stdout.write(render(compare(loadArchive())))
