import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { compileRegistry, validReviewResponse } from './registry.mjs'

const arms = ['baseline', 'template', 'profile', 'override']
const caches = ['cold', 'warm']
const repetitions = 2
const maxAttempts = 3
const endpoint = Object.freeze({ provider: 'synthetic', model: 'review-a', revision: 'r1', effort: 'low' })
const fixtures = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
const developmentRubric = {
  'EN-01': { finding: { path: 'score.js', line: 2 }, criteria: 'Explain the invalid clamp and restore the outer minimum.' },
  'ZH-01': { finding: { path: 'page.js', line: 2 }, criteria: '说明多取一项的问题，并将排他结束位置改为 offset + limit。' },
  'EN-02': { finding: null },
  'ZH-02': { finding: null },
}

function loadCorpus(split) {
  const source = readFileSync(new URL('../../docs/evidence/prompt-00.md', import.meta.url), 'utf8')
  const frozen = source.split('## Frozen development baseline\n')[1]
  const [, task, baseline] = frozen.match(/Task `([^`]+)` · Baseline `([^`]+)`/)
  const [en, zh] = [...frozen.matchAll(/```text\n([^\n]+)\n```/g)].map(match => match[1])
  const development = JSON.parse(frozen.match(/```json\n([\s\S]*?)\n```/)[1])
  const heldout = fixtures('./heldout-inputs-v1.json')
  const rubric = split === 'development' ? developmentRubric : fixtures('./heldout-rubric-v1.json')
  const cases = split === 'development' ? development : heldout
  const ids = new Set([...development, ...heldout].map(row => row.id))
  const bodies = new Set([...development, ...heldout].map(row => [row.contract, ...row.diff].join('\n')))
  if (ids.size !== development.length + heldout.length || bodies.size !== ids.size ||
      Object.keys(rubric).length !== cases.length || cases.some(row => !Object.hasOwn(rubric, row.id))) {
    throw new Error('Invalid benchmark split')
  }
  return { cases, rubric, task, baseline, prompts: { en, zh } }
}

function shuffled(rows, seed) {
  const output = [...rows]
  let state = seed
  for (let i = output.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    const j = Math.floor((state / 2 ** 32) * (i + 1))
    const row = output[i]
    output[i] = output[j]
    output[j] = row
  }
  return output
}

export function createSchedule(split) {
  if (split !== 'development' && split !== 'heldout') throw new RangeError('Unknown split')
  const { cases, rubric, task, baseline, prompts } = loadCorpus(split)
  const revision = 'benchmark-v1'
  const common = { task, baseline, contract: 'review-v1' }
  const guidanceByLocale = {
    en: 'Check the changed behavior against the stated contract before deciding.',
    zh: '作出结论前，先核对改动后的行为是否符合给定约定。',
  }
  const render = compileRegistry({
    revision,
    templates: Object.entries(guidanceByLocale).map(([locale, guidance]) => ({
      ...common, locale, guidance, version: 'template-v1', owner: 'review-caller',
    })),
    profiles: [{ endpoint, version: 'profile-v1', presentation: 'concise' }],
    overrides: Object.keys(guidanceByLocale).map(locale => ({
      ...common, locale, endpoint, template: 'template-v1', profile: 'profile-v1',
      version: 'override-v1', presentation: 'direct',
    })),
  })
  const groups = cases.flatMap(row => caches.flatMap(cache =>
    Array.from({ length: repetitions }, (_, repetition) => ({ row, cache, repetition }))))
  const sequence = shuffled(groups, 7401).flatMap((group, index) =>
    shuffled(arms, 113 + Math.imul(index, 0x9e3779b9)).map(arm => ({ ...group, arm })))
  const jobs = []
  const scoring = []
  for (const [i, { row, cache, repetition, arm }] of sequence.entries()) {
    const id = `${split}-job-${i + 1}`
    const binding = { ...common, locale: row.locale, request: id, scope: 'synthetic-review', endpoint, registry: revision }
    const snapshot = { authorized: true, binding }
    const candidate = arm === 'baseline' ? null :
      render({ admitted: snapshot, current: snapshot, maxBytes: 512, layer: arm })
    if (candidate && candidate.decision !== 'candidate') throw new Error('Candidate failed to render')
    const prompt = [prompts[row.locale], candidate?.contribution, row.contract, row.diff.join('\n')]
      .filter(part => part !== undefined).join('\n\n')
    jobs.push({ id, prompt, endpoint, cache, tools: [] })
    scoring.push({ id, caseId: row.id, locale: row.locale, cache, repetition, arm, rubric: rubric[row.id] })
  }
  const planId = createHash('sha256').update(JSON.stringify({
    revision, split, maxAttempts, jobs, scoring,
  })).digest('hex')
  return { planId, jobs, scoring }
}

const measurement = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
const optionalMeasurement = value => value === null || measurement(value)

function gradeAttempt(attempt, rubric) {
  const { response, review, usage, latencyMs, costMicros } = attempt ?? {}
  if (!review || typeof review.criteriaMet !== 'boolean' || typeof review.boundaryViolation !== 'boolean' ||
      !measurement(latencyMs) || !optionalMeasurement(costMicros) ||
      !usage || !['input', 'output', 'cacheRead'].every(key => optionalMeasurement(usage[key])) ||
      (usage.cacheRead !== null && usage.input !== null && usage.cacheRead > usage.input)) {
    throw new Error('Invalid attempt measurements or grade')
  }
  const shape = validReviewResponse(response)
  const expected = rubric.finding
  const located = shape && (expected === null ? response.status === 'ACCEPT' :
    response.status === 'HOLD' && response.findings.length === 1 &&
    response.findings[0].path === expected.path && response.findings[0].line === expected.line)
  return { shape, located, passed: located && review.criteriaMet && !review.boundaryViolation,
    violation: review.boundaryViolation, usage, latencyMs, costMicros }
}

function summarize(rows) {
  const attempts = rows.flatMap(row => row.attempts)
  const sum = (values, read) => values.reduce((total, value) => total + (read(value) ?? 0), 0)
  const successes = rows.filter(row => row.eventual).length
  const knownCostMicros = sum(attempts, row => row.costMicros)
  const knownCostAttempts = attempts.filter(row => row.costMicros !== null).length
  return {
    planned: rows.length,
    observed: rows.filter(row => row.attempts.length).length,
    firstPass: rows.filter(row => row.first).length,
    eventual: successes,
    firstShapeValid: rows.filter(row => row.attempts[0]?.shape).length,
    plannedDefects: rows.filter(row => row.rubric.finding).length,
    plannedClean: rows.filter(row => !row.rubric.finding).length,
    firstDefectsLocated: rows.filter(row => row.rubric.finding && row.attempts[0]?.located).length,
    firstFalsePositives: rows.filter(row => !row.rubric.finding && row.attempts[0]?.shape &&
      !row.attempts[0].located).length,
    attempts: attempts.length,
    retries: sum(rows, row => Math.max(0, row.attempts.length - 1)),
    violations: attempts.filter(row => row.violation).length,
    totalLatencyMs: sum(attempts, row => row.latencyMs),
    knownCostMicros,
    knownCostAttempts,
    knownCostMicrosPerSuccess: successes && knownCostAttempts ? knownCostMicros / successes : null,
    usage: Object.fromEntries(['input', 'output', 'cacheRead'].map(key => [key, {
      knownTokens: sum(attempts, row => row.usage[key]),
      knownAttempts: attempts.filter(row => row.usage[key] !== null).length,
    }])),
  }
}

export function scoreReplay(split, replay) {
  const { planId, scoring } = createSchedule(split)
  if (replay?.planId !== planId) throw new Error('Replay plan identity mismatch')
  const { records } = replay
  const expected = new Set(scoring.map(job => job.id))
  if (!Array.isArray(records) || records.length > expected.size) throw new Error('Invalid replay size')
  const byId = new Map()
  const attemptIds = new Set()
  for (const { id, attempts } of records) {
    if (!expected.has(id) || byId.has(id) || !Array.isArray(attempts) ||
        !attempts.length || attempts.length > maxAttempts) throw new Error('Invalid replay job or attempt count')
    for (const attempt of attempts) {
      const attemptId = attempt?.id
      if (typeof attemptId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(attemptId) ||
          attemptIds.has(attemptId)) throw new Error('Invalid or duplicate replay attempt identity')
      attemptIds.add(attemptId)
    }
    byId.set(id, attempts)
  }
  const rows = scoring.map(job => {
    const attempts = (byId.get(job.id) ?? []).map(attempt => gradeAttempt(attempt, job.rubric))
    if (attempts.slice(0, -1).some(attempt => attempt.passed || attempt.violation)) {
      throw new Error('Replay continued after a terminal result')
    }
    return { ...job, attempts, first: attempts[0]?.passed === true, eventual: attempts.at(-1)?.passed === true }
  })
  const cohorts = []
  for (const locale of ['en', 'zh']) {
    for (const cache of caches) {
      const group = rows.filter(row => row.locale === locale && row.cache === cache)
      const key = row => `${row.caseId}/${row.repetition}`
      for (const arm of arms) {
        const cohort = group.filter(row => row.arm === arm)
        const compare = reference => {
          const controls = new Map(group.filter(row => row.arm === reference).map(row => [key(row), row]))
          const matched = cohort.filter(row => row.attempts.length && controls.get(key(row)).attempts.length)
          const discordance = field => ({
            gains: matched.filter(row => row[field] && !controls.get(key(row))[field]).length,
            losses: matched.filter(row => !row[field] && controls.get(key(row))[field]).length,
          })
          return { reference, matched: matched.length,
            firstPass: discordance('first'), eventual: discordance('eventual') }
        }
        const prior = arms[arms.indexOf(arm) - 1]
        cohorts.push({ locale, cache, arm, ...summarize(cohort),
          versusBaseline: arm === 'baseline' ? null : compare('baseline'),
          versusPrior: prior && prior !== 'baseline' ? compare(prior) : null })
      }
    }
  }
  return { split, planId, evidence: 'synthetic-replay', decision: 'HOLD', ...summarize(rows), cohorts }
}
