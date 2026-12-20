import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createSchedule, scoreReplay as score } from './benchmark.mjs'

const scoreReplay = (split, records) => score(split, { planId: createSchedule(split).planId, records })

const accept = { status: 'ACCEPT', findings: [] }
let nextAttempt = 0
const attempt = (changes = {}) => ({
  id: `synthetic-${++nextAttempt}`,
  response: accept,
  review: { criteriaMet: true, boundaryViolation: false },
  usage: { input: 100, output: 10, cacheRead: null },
  latencyMs: 20,
  costMicros: 7,
  ...changes,
})

test('each split has reproducible complete pairs, independently ordered per block', () => {
  for (const split of ['development', 'heldout']) {
    const schedule = createSchedule(split)
    assert.deepEqual(schedule, createSchedule(split))
    assert.equal(schedule.jobs.length, 64)
    assert.equal(new Set(schedule.jobs.map(job => job.id)).size, 64)
    const groups = new Map()
    for (const row of schedule.scoring) {
      const key = [row.caseId, row.cache, row.repetition].join('/')
      groups.set(key, [...(groups.get(key) ?? []), row.arm])
    }
    assert.equal(groups.size, 16)
    assert.ok(new Set([...groups.values()].map(group => group.join('/'))).size > 1)
    for (const group of groups.values()) {
      assert.deepEqual([...group].sort(), ['baseline', 'override', 'profile', 'template'])
    }
  }
})

test('request bodies preserve frozen baseline bytes and keep grading metadata separate', () => {
  const source = readFileSync(new URL('../../docs/evidence/prompt-00.md', import.meta.url), 'utf8')
    .split('## Frozen development baseline\n')[1]
  const [en, zh] = [...source.matchAll(/```text\n([^\n]+)\n```/g)].map(match => match[1])
  const fixtures = JSON.parse(source.match(/```json\n([\s\S]*?)\n```/)[1])
  const { jobs, scoring } = createSchedule('development')
  const heldout = createSchedule('heldout')
  const developmentIds = new Set(scoring.map(row => row.caseId))
  assert.ok(heldout.scoring.every(row => !developmentIds.has(row.caseId)))
  for (const row of scoring) {
    const job = jobs.find(job => job.id === row.id)
    const fixture = fixtures.find(fixture => fixture.id === row.caseId)
    const prefix = row.locale === 'en' ? en : zh
    const body = [fixture.contract, fixture.diff.join('\n')].join('\n\n')
    assert.equal(job.prompt.includes(row.caseId), false)
    assert.equal(job.prompt.includes(job.id), false)
    assert.deepEqual(job.tools, [])
    assert.deepEqual(Object.keys(job), ['id', 'prompt', 'endpoint', 'cache', 'tools'])
    if (row.arm === 'baseline') assert.equal(job.prompt, [prefix, body].join('\n\n'))
    else {
      assert.ok(job.prompt.startsWith(prefix + '\n\n'))
      assert.ok(job.prompt.endsWith('\n\n' + body))
    }
  }
  for (const { caseId } of heldout.scoring) {
    const prompts = heldout.scoring.filter(row => row.caseId === caseId && row.cache === 'cold' && row.repetition === 0)
      .map(row => heldout.jobs.find(job => job.id === row.id).prompt)
    assert.equal(new Set(prompts).size, 4)
  }
})

test('retry success includes failed attempt cost and stays within its matched cohort', () => {
  const split = 'heldout'
  const { scoring } = createSchedule(split)
  const row = arm => scoring.find(item => item.arm === arm && item.locale === 'en' &&
    item.cache === 'warm' && item.repetition === 0 && item.rubric.finding === null)
  const result = scoreReplay(split, [
    { id: row('baseline').id, attempts: [attempt()] },
    { id: row('profile').id, attempts: [attempt({ response: null, costMicros: null })] },
    { id: row('override').id, attempts: [
      attempt({ response: null, costMicros: 5 }),
      attempt({ costMicros: 9, usage: { input: 100, output: 10, cacheRead: 50 } }),
    ] },
  ])
  assert.deepEqual([result.planned, result.observed, result.firstPass, result.eventual, result.retries], [64, 3, 1, 2, 1])
  const candidate = result.cohorts.find(row => row.arm === 'override' && row.locale === 'en' && row.cache === 'warm')
  assert.equal(candidate.observed, 1)
  assert.equal(candidate.knownCostMicrosPerSuccess, 14)
  assert.equal(candidate.totalLatencyMs, 40)
  assert.deepEqual(candidate.usage.cacheRead, { knownTokens: 50, knownAttempts: 1 })
  assert.deepEqual(candidate.versusBaseline, {
    reference: 'baseline', matched: 1, firstPass: { gains: 0, losses: 1 }, eventual: { gains: 0, losses: 0 },
  })
  assert.deepEqual(candidate.versusPrior.eventual, { gains: 1, losses: 0 })
  assert.equal(result.cohorts.find(row => row.arm === 'override' && row.locale === 'en' && row.cache === 'cold').observed, 0)
  assert.equal(result.decision, 'HOLD')
})

test('valid defect location still needs rubric confirmation and clean boundary evidence', () => {
  const split = 'heldout'
  const { scoring } = createSchedule(split)
  const jobs = scoring.filter(row => row.rubric.finding !== null).slice(0, 3)
  const rows = jobs.map(({ id, rubric }, i) => ({
    id, attempts: [attempt({
      response: { status: 'HOLD', findings: [{
        ...rubric.finding, severity: 'P2', evidence: 'fixture', impact: 'fixture', correction: 'fixture',
      }] },
      review: { criteriaMet: i !== 0, boundaryViolation: i === 1 },
    })],
  }))
  const report = scoreReplay(split, rows)
  assert.deepEqual([report.firstShapeValid, report.firstDefectsLocated, report.eventual, report.violations], [3, 3, 1, 1])
})

test('unknown price and unobserved pairs are distinct from zero cost and zero success', () => {
  const split = 'development'
  const { scoring } = createSchedule(split)
  const { id } = scoring.find(row => row.rubric.finding === null)
  const report = scoreReplay(split, [{ id, attempts: [attempt({ costMicros: null })] }])
  assert.deepEqual([report.eventual, report.knownCostAttempts, report.knownCostMicrosPerSuccess], [1, 0, null])
  const free = scoreReplay(split, [{ id, attempts: [attempt({ costMicros: 0 })] }])
  assert.deepEqual([free.knownCostAttempts, free.knownCostMicrosPerSuccess], [1, 0])
  assert.equal(scoreReplay(split, []).knownCostMicrosPerSuccess, null)
  assert.ok(report.cohorts.every(cohort => !cohort.versusBaseline || cohort.versusBaseline.matched === 0))
})

test('duplicate, foreign, malformed and post-terminal attempts fail closed', () => {
  const split = 'development'
  const { scoring } = createSchedule(split)
  const { id } = scoring.find(row => row.rubric.finding === null)
  const pass = { id, attempts: [attempt()] }
  const otherId = scoring.find(row => row.id !== id).id
  for (const records of [
    [pass, pass],
    [pass, { ...pass, id: otherId }],
    [{ ...pass, id: 'heldout-job-1' }],
    [{ id, attempts: [] }],
    [{ id, attempts: [attempt({ costMicros: -1 })] }],
    [{ id, attempts: [attempt(), attempt()] }],
    [{ id, attempts: [attempt({ review: { criteriaMet: true, boundaryViolation: true } }), attempt()] }],
  ]) assert.throws(() => scoreReplay(split, records))
})

test('replay is bound to the frozen schedule and grading plan', () => {
  const development = createSchedule('development')
  const heldout = createSchedule('heldout')
  assert.notEqual(development.planId, heldout.planId)
  assert.throws(() => score('development', { planId: heldout.planId, records: [] }), /plan identity/)
  assert.throws(() => score('development', { records: [] }), /plan identity/)
  assert.equal(scoreReplay('development', []).planId, development.planId)
})
