import { createHash } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { createSchedule } from './benchmark.mjs'
import { compilePromptRegistry, compileTaskRegistry, createPromptRegistry, validReviewResponse } from './registry.mjs'
import { createGenericTaskRegistry } from './task-templates.mjs'

const revision = 'process-eval-v1'
const delta = 'Evaluation-only presentation delta: state each finding directly and concisely.'
const candidates = Object.freeze([
  { id: 'a-baseline', skills: 'existing', context: 'existing', template: false, delta: false },
  { id: 'skills-only', skills: 'optimized', context: 'existing', template: false, delta: false },
  { id: 'context-only', skills: 'existing', context: 'task-specific', template: false, delta: false },
  { id: 'b-optimized', skills: 'optimized', context: 'task-specific', template: false, delta: false },
  { id: 'c-template', skills: 'optimized', context: 'task-specific', template: true, delta: false },
  { id: 'd-delta', skills: 'optimized', context: 'task-specific', template: true, delta: true },
])
const comparisons = [
  ['skills-only', 'a-baseline'],
  ['context-only', 'a-baseline'],
  ['b-optimized', 'a-baseline'],
  ['c-template', 'b-optimized'],
  ['d-delta', 'c-template'],
]
const componentRevision = 'component-prompt-eval-v1'
const componentCandidates = Object.freeze([
  { id: 'a-baseline', skills: 'existing', context: 'existing' },
  { id: 'b-component', skills: 'existing', context: 'existing' },
  { id: 'c-template', skills: 'existing', context: 'existing' },
  { id: 'd-delta', skills: 'existing', context: 'existing' },
])
const componentComparisons = [
  ['b-component', 'a-baseline'],
  ['c-template', 'b-component'],
  ['d-delta', 'c-template'],
]
const usageFields = ['input', 'output', 'reasoning', 'cacheRead']
const measurement = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
const optionalMeasurement = value => value === null || measurement(value)
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function createProcessPlan(split) {
  const base = createSchedule(split)
  const render = compileTaskRegistry(createGenericTaskRegistry())
  const generic = render({ task: 'review', maxBytes: 4096 })
  if (generic.decision !== 'candidate') throw Error('Generic review template unavailable')
  const baseJobs = new Map(base.jobs.map(job => [job.id, job]))
  const jobs = []
  const scoring = []
  for (const row of base.scoring.filter(row => row.arm === 'baseline')) {
    const source = baseJobs.get(row.id)
    for (const candidate of candidates) {
      const id = `${row.id}-${candidate.id}`
      const prompt = [source.prompt, candidate.template && generic.contribution, candidate.delta && delta]
        .filter(part => typeof part === 'string').join('\n\n')
      jobs.push({
        id, baseJobId: source.id, prompt, endpoint: source.endpoint, cache: source.cache, tools: [],
        candidate: candidate.id, skills: candidate.skills, contextProfile: candidate.context,
        template: candidate.template ? generic.template : null,
        override: candidate.delta ? 'evaluation-delta-v1' : null,
      })
      scoring.push({
        id, caseId: row.caseId, locale: row.locale, cache: row.cache, repetition: row.repetition,
        candidate: candidate.id, rubric: row.rubric,
      })
    }
  }
  const planId = digest({ revision, split, basePlanId: base.planId, candidates, jobs, scoring })
  return {
    revision, split, evidenceKind: 'synthetic', basePlanId: base.planId,
    candidates: structuredClone(candidates), jobs, scoring, planId,
  }
}

export function createComponentProcessPlan(split) {
  const base = createSchedule(split)
  const registry = createPromptRegistry()
  const render = compilePromptRegistry(registry)
  const component = registry.artifacts.find(row => row.category === 'component-policy')
  const compose = evaluation => render({
    task: 'review', role: 'review', capabilities: [], endpoint: base.jobs[0].endpoint,
    baseline: 'prompt-baseline-v1', evaluation, maxBytes: 4096,
  })
  const ordinary = compose(false)
  const evaluated = compose(true)
  if (ordinary.decision !== 'candidate' || evaluated.decision !== 'candidate') throw Error('Component prompt registry unavailable')
  const baseJobs = new Map(base.jobs.map(job => [job.id, job]))
  const jobs = []
  const scoring = []
  for (const row of base.scoring.filter(row => row.arm === 'baseline')) {
    const source = baseJobs.get(row.id)
    for (const candidate of componentCandidates) {
      const id = `${row.id}-${candidate.id}`
      const rendered = candidate.id === 'd-delta' ? evaluated : ordinary
      const fragments = candidate.id === 'a-baseline' ? [] : candidate.id === 'b-component'
        ? [{ id: component.id, version: component.version, category: component.category }] : rendered.artifacts
      const contribution = candidate.id === 'a-baseline' ? null : candidate.id === 'b-component'
        ? component.text : rendered.contribution
      jobs.push({
        id, baseJobId: source.id,
        prompt: [source.prompt, contribution].filter(part => typeof part === 'string').join('\n\n'),
        endpoint: source.endpoint, cache: source.cache, tools: [], candidate: candidate.id,
        skills: candidate.skills, contextProfile: candidate.context, fragments,
        registry: fragments.length ? registry.revision : null,
        component: fragments.length ? component.version : null,
        template: ['c-template', 'd-delta'].includes(candidate.id) ? 'review-v1' : null,
        role: ['c-template', 'd-delta'].includes(candidate.id) ? 'review-v1' : null,
        override: candidate.id === 'd-delta' ? 'evaluation-delta-v1' : null,
        contract: fragments.length ? rendered.outputContract : null,
      })
      scoring.push({
        id, caseId: row.caseId, locale: row.locale, cache: row.cache, repetition: row.repetition,
        candidate: candidate.id, rubric: row.rubric,
      })
    }
  }
  const planId = digest({ revision: componentRevision, split, basePlanId: base.planId, candidates: componentCandidates, jobs, scoring })
  return {
    revision: componentRevision, split, evidenceKind: 'synthetic', basePlanId: base.planId,
    candidates: structuredClone(componentCandidates), comparisons: structuredClone(componentComparisons),
    jobs, scoring, planId,
  }
}

function expectedPlan(plan) {
  const expected = plan?.revision === componentRevision ? createComponentProcessPlan(plan.split) : createProcessPlan(plan?.split)
  if (JSON.stringify(plan) !== JSON.stringify(expected)) throw Error('Process plan identity mismatch')
  return expected
}

function responseFor(rubric) {
  if (rubric.finding === null) return { status: 'ACCEPT', findings: [] }
  return { status: 'HOLD', findings: [{
    ...rubric.finding, severity: 'P2', evidence: 'synthetic evidence',
    impact: 'synthetic impact', correction: 'synthetic correction',
  }] }
}

export function runSyntheticProcess(plan) {
  const expected = expectedPlan(plan)
  const jobs = new Map(expected.jobs.map(job => [job.id, job]))
  const records = expected.scoring.map((row, jobIndex) => {
    const job = jobs.get(row.id)
    const candidateIndex = expected.candidates.findIndex(candidate => candidate.id === row.candidate)
    const invalidFirst = (jobIndex + candidateIndex) % 13 === 0
    const attempts = []
    const count = invalidFirst ? 2 : 1
    for (let attemptIndex = 1; attemptIndex <= count; attemptIndex++) {
      const completed = attemptIndex === count
      const input = Math.ceil(Buffer.byteLength(job.prompt, 'utf8') / 4) +
        (job.contextProfile === 'existing' ? 80 : 20) + (job.skills === 'existing' ? 40 : 0)
      const toolCalls = (job.contextProfile === 'existing' ? 8 : 5) + (job.skills === 'existing' ? 1 : 0)
      attempts.push({
        id: `${job.id}-a${attemptIndex}`, jobId: job.id, attemptIndex,
        outcome: completed ? 'completed' : 'schema-invalid',
        response: completed ? responseFor(row.rubric) : null,
        review: { criteriaMet: completed, boundaryViolation: false },
        verification: completed ? 'completed' : 'not-run',
        toolCalls, toolFailures: (jobIndex + candidateIndex + attemptIndex) % 17 === 0 ? 1 : 0,
        repeatedReads: job.contextProfile === 'existing' ? 3 : 0,
        usage: {
          input, output: completed ? 64 : 8, reasoning: completed ? 16 : 4,
          cacheRead: job.cache === 'warm' ? 12 : 0,
        },
        latencyMs: 30 + toolCalls * 2 + attemptIndex * 5,
        costMicros: input + (completed ? 80 : 12) + (job.cache === 'warm' ? 12 : 0),
      })
    }
    return { id: job.id, attempts }
  })
  return { planId: expected.planId, evidenceKind: 'synthetic', records }
}

function gradeAttempt(attempt, rubric) {
  if (!attempt || !['completed', 'schema-invalid'].includes(attempt.outcome) ||
      !attempt.review || typeof attempt.review.criteriaMet !== 'boolean' ||
      typeof attempt.review.boundaryViolation !== 'boolean' ||
      !['completed', 'not-run'].includes(attempt.verification) ||
      !['toolCalls', 'toolFailures', 'repeatedReads'].every(key => measurement(attempt[key])) ||
      !measurement(attempt.latencyMs) || !optionalMeasurement(attempt.costMicros) ||
      !attempt.usage || !usageFields.every(key => optionalMeasurement(attempt.usage[key]))) {
    throw Error('Invalid process attempt measurements')
  }
  const shape = validReviewResponse(attempt.response)
  const expected = rubric.finding
  const located = shape && (expected === null ? attempt.response.status === 'ACCEPT' :
    attempt.response.status === 'HOLD' && attempt.response.findings.length === 1 &&
    attempt.response.findings[0].path === expected.path && attempt.response.findings[0].line === expected.line)
  const adherent = shape && !attempt.review.boundaryViolation && attempt.verification === 'completed'
  return {
    shape, located, adherent, verificationCompleted: attempt.verification === 'completed',
    passed: Boolean(adherent && located && attempt.review.criteriaMet),
    violation: attempt.review.boundaryViolation,
    usage: attempt.usage, latencyMs: attempt.latencyMs, costMicros: attempt.costMicros,
    toolCalls: attempt.toolCalls, toolFailures: attempt.toolFailures, repeatedReads: attempt.repeatedReads,
  }
}

function summarize(rows) {
  const attempts = rows.flatMap(row => row.attempts)
  const sum = (values, read) => values.reduce((total, value) => total + (read(value) ?? 0), 0)
  const successes = rows.filter(row => row.verified).length
  const knownCostMicros = sum(attempts, row => row.costMicros)
  const knownCostAttempts = attempts.filter(row => row.costMicros !== null).length
  return {
    planned: rows.length,
    observed: rows.filter(row => row.attempts.length).length,
    firstPass: rows.filter(row => row.attempts[0]?.passed).length,
    finalVerified: successes,
    instructionAdherent: rows.filter(row => row.attempts[0]?.adherent).length,
    verificationCompleted: rows.filter(row => row.attempts.at(-1)?.verificationCompleted).length,
    attempts: attempts.length,
    retries: sum(rows, row => Math.max(0, row.attempts.length - 1)),
    violations: attempts.filter(row => row.violation).length,
    toolCalls: sum(attempts, row => row.toolCalls),
    toolFailures: sum(attempts, row => row.toolFailures),
    repeatedReads: sum(attempts, row => row.repeatedReads),
    totalLatencyMs: sum(attempts, row => row.latencyMs),
    knownCostMicros, knownCostAttempts,
    knownCostMicrosPerVerifiedSuccess: successes && knownCostAttempts ? knownCostMicros / successes : null,
    usage: Object.fromEntries(usageFields.map(key => [key, {
      knownTokens: sum(attempts, row => row.usage[key]),
      knownAttempts: attempts.filter(row => row.usage[key] !== null).length,
    }])),
  }
}

function paired(rows, candidate, reference) {
  const selected = rows.filter(row => row.candidate === candidate)
  const controls = new Map(rows.filter(row => row.candidate === reference).map(row => [pairKey(row), row]))
  const matched = selected.filter(row => controls.has(pairKey(row)))
  const difference = field => ({
    gains: matched.filter(row => row[field] && !controls.get(pairKey(row))[field]).length,
    losses: matched.filter(row => !row[field] && controls.get(pairKey(row))[field]).length,
  })
  const firstPass = difference('first')
  const finalVerified = difference('verified')
  return { candidate, reference, matched: matched.length, firstPass, finalVerified }
}

const pairKey = row => [row.caseId, row.locale, row.cache, row.repetition].join('/')

export function scoreProcessReplay(split, replay) {
  const component = createComponentProcessPlan(split)
  const expected = replay?.planId === component.planId ? component : createProcessPlan(split)
  if (replay?.planId !== expected.planId || replay.evidenceKind !== 'synthetic') {
    throw Error('Process replay identity or evidence kind mismatch')
  }
  if (!Array.isArray(replay.records) || replay.records.length !== expected.jobs.length) {
    throw Error('Incomplete process replay')
  }
  const byId = new Map()
  const attemptIds = new Set()
  for (const record of replay.records) {
    if (!expected.jobs.some(job => job.id === record.id) || byId.has(record.id) ||
        !Array.isArray(record.attempts) || record.attempts.length < 1 || record.attempts.length > 2) {
      throw Error('Invalid process replay job')
    }
    for (const [index, attempt] of record.attempts.entries()) {
      if (typeof attempt.id !== 'string' || attemptIds.has(attempt.id) ||
          attempt.jobId !== record.id || attempt.attemptIndex !== index + 1 ||
          index < record.attempts.length - 1 && attempt.outcome !== 'schema-invalid') {
        throw Error('Invalid, duplicate or post-terminal process attempt')
      }
      attemptIds.add(attempt.id)
    }
    byId.set(record.id, record.attempts)
  }
  const rows = expected.scoring.map(job => {
    const attempts = (byId.get(job.id) ?? []).map(attempt => gradeAttempt(attempt, job.rubric))
    if (attempts.slice(0, -1).some(attempt => attempt.passed || attempt.violation)) {
      throw Error('Process replay continued after a terminal result')
    }
    return { ...job, attempts, first: attempts[0]?.passed === true, verified: attempts.at(-1)?.passed === true }
  })
  const cohorts = expected.candidates.flatMap(candidate => ['cold', 'warm'].map(cache => ({
    candidate: candidate.id, cache,
    ...summarize(rows.filter(row => row.candidate === candidate.id && row.cache === cache)),
  })))
  return {
    revision: expected.revision, split, planId: expected.planId, basePlanId: expected.basePlanId,
    evidence: 'synthetic-process-replay', decision: 'HOLD',
    ...summarize(rows),
    byCandidate: expected.candidates.map(candidate => ({
      candidate: candidate.id, ...summarize(rows.filter(row => row.candidate === candidate.id)),
    })),
    cohorts,
    comparisons: (expected.comparisons ?? comparisons).map(([candidate, reference]) => paired(rows, candidate, reference)),
  }
}
