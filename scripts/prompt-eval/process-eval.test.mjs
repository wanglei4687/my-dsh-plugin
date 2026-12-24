import assert from 'node:assert/strict'
import test from 'node:test'
import { createSchedule } from './benchmark.mjs'
import { createComponentProcessPlan, createProcessPlan, runSyntheticProcess, scoreProcessReplay } from './process-eval.mjs'

const candidateIds = ['a-baseline', 'skills-only', 'context-only', 'b-optimized', 'c-template', 'd-delta']

test('process plans reuse frozen schedules and isolate Skills, context, template and evaluation delta variables', () => {
  for (const split of ['development', 'heldout']) {
    const plan = createProcessPlan(split)
    const base = createSchedule(split)
    assert.deepEqual(plan, createProcessPlan(split))
    assert.equal(plan.revision, 'process-eval-v1')
    assert.equal(plan.basePlanId, base.planId)
    assert.equal(plan.jobs.length, 96)
    assert.equal(plan.scoring.length, 96)
    assert.deepEqual(plan.candidates.map(row => row.id), candidateIds)
    const sourceJobs = new Map(base.jobs.map(job => [job.id, job]))
    for (const job of plan.jobs) {
      const source = sourceJobs.get(job.baseJobId).prompt
      if (['a-baseline', 'skills-only', 'context-only', 'b-optimized'].includes(job.candidate)) {
        assert.equal(job.prompt, source)
        assert.equal(job.template, null)
        assert.equal(job.override, null)
      } else {
        assert.ok(job.prompt.startsWith(source + '\n\nIntent:'))
        assert.equal(job.template, 'review-v1')
        assert.equal(job.override, job.candidate === 'd-delta' ? 'evaluation-delta-v1' : null)
        assert.equal(job.prompt.includes('Evaluation-only presentation delta'), job.candidate === 'd-delta')
      }
    }
  }
  const developmentIds = new Set(createProcessPlan('development').scoring.map(row => row.caseId))
  assert.ok(createProcessPlan('heldout').scoring.every(row => !developmentIds.has(row.caseId)))
})

test('component A-D plans add one bounded layer at a time without changing the frozen legacy plans', () => {
  assert.equal(createProcessPlan('development').planId, '96063ab97078da5fcde23f7820ee775a52bab61e625ad533e3cd27c9ff3f16a3')
  assert.equal(createProcessPlan('heldout').planId, '7b46838a36e6cc62347d89d100d776e4509f3f0dabd320b69972fb5a79ad5453')
  for (const split of ['development', 'heldout']) {
    const plan = createComponentProcessPlan(split)
    assert.equal(plan.revision, 'component-prompt-eval-v1')
    assert.equal(plan.jobs.length, 64)
    assert.deepEqual(plan.candidates.map(row => row.id), ['a-baseline', 'b-component', 'c-template', 'd-delta'])
    const source = new Map(createSchedule(split).jobs.map(job => [job.id, job]))
    for (const baseJobId of new Set(plan.jobs.map(job => job.baseJobId))) {
      const jobs = new Map(plan.jobs.filter(job => job.baseJobId === baseJobId).map(job => [job.candidate, job]))
      const a = jobs.get('a-baseline'), b = jobs.get('b-component'), c = jobs.get('c-template'), d = jobs.get('d-delta')
      assert.equal(a.prompt, source.get(baseJobId).prompt)
      assert.ok(b.prompt.startsWith(a.prompt + '\n\nUse only source-managed prompt artifacts'))
      assert.equal(b.template, null)
      assert.equal(b.fragments.length, 1)
      assert.ok(c.prompt.startsWith(b.prompt + '\n\nIntent:'))
      assert.ok(c.prompt.includes('Remain read-only and report evidence-based findings'))
      assert.equal(c.component, 'offline-composition-v1')
      assert.equal(c.template, 'review-v1')
      assert.equal(c.role, 'review-v1')
      assert.equal(d.prompt, c.prompt + '\n\nEvaluation-only presentation delta: state each finding directly and concisely.')
      assert.equal(d.override, 'evaluation-delta-v1')
      for (const job of [b, c, d]) {
        assert.deepEqual(job.endpoint, a.endpoint)
        assert.deepEqual(job.tools, a.tools)
        assert.equal(job.skills, a.skills)
        assert.equal(job.contextProfile, a.contextProfile)
        assert.equal(job.cache, a.cache)
        assert.equal(job.contract, 'task-output-v1')
      }
    }
    const report = scoreProcessReplay(split, runSyntheticProcess(plan))
    assert.equal(report.decision, 'HOLD')
    assert.equal(report.revision, 'component-prompt-eval-v1')
    assert.deepEqual([report.planned, report.observed, report.finalVerified], [64, 64, 64])
    assert.equal(report.byCandidate.length, 4)
    assert.deepEqual(report.comparisons.map(row => [row.candidate, row.reference, row.matched]), [
      ['b-component', 'a-baseline', 16], ['c-template', 'b-component', 16], ['d-delta', 'c-template', 16],
    ])
    assert.ok(report.repeatedReads > 0 && report.knownCostMicrosPerVerifiedSuccess > 0)
  }
})

test('synthetic full-process replay is reproducible, paired, cold/warm separated and always HOLD', () => {
  const plan = createProcessPlan('development')
  const replay = runSyntheticProcess(plan)
  assert.deepEqual(replay, runSyntheticProcess(plan))
  const report = scoreProcessReplay('development', replay)
  assert.equal(report.decision, 'HOLD')
  assert.equal(report.evidence, 'synthetic-process-replay')
  assert.deepEqual([report.planned, report.observed, report.finalVerified], [96, 96, 96])
  assert.ok(report.firstPass < report.finalVerified)
  assert.ok(report.retries > 0)
  assert.ok(report.toolCalls > 0 && report.toolFailures > 0 && report.repeatedReads > 0)
  assert.equal(report.verificationCompleted, 96)
  assert.equal(report.knownCostAttempts, report.attempts)
  assert.ok(report.knownCostMicrosPerVerifiedSuccess > 0)
  for (const field of ['input', 'output', 'reasoning', 'cacheRead']) {
    assert.equal(report.usage[field].knownAttempts, report.attempts)
  }
  assert.equal(report.byCandidate.length, 6)
  assert.equal(report.cohorts.length, 12)
  for (const cohort of report.cohorts) assert.equal(cohort.planned, 8)
  assert.deepEqual(report.comparisons.map(row => [row.candidate, row.reference]), [
    ['skills-only', 'a-baseline'], ['context-only', 'a-baseline'], ['b-optimized', 'a-baseline'],
    ['c-template', 'b-optimized'], ['d-delta', 'c-template'],
  ])
  assert.ok(report.comparisons.every(row => row.matched === 16))
  assert.equal(JSON.stringify(report).includes('synthetic evidence'), false)
})

test('unknown token and cost coverage remain unknown and zero success has undefined cost per success', () => {
  const plan = createProcessPlan('heldout')
  const replay = runSyntheticProcess(plan)
  const original = scoreProcessReplay('heldout', replay)
  const target = replay.records[0].attempts[0]
  const cost = target.costMicros
  const input = target.usage.input
  target.costMicros = null
  target.usage.input = null
  const partial = scoreProcessReplay('heldout', replay)
  assert.equal(partial.knownCostAttempts, original.knownCostAttempts - 1)
  assert.equal(partial.knownCostMicros, original.knownCostMicros - cost)
  assert.equal(partial.usage.input.knownAttempts, original.usage.input.knownAttempts - 1)
  assert.equal(partial.usage.input.knownTokens, original.usage.input.knownTokens - input)
  const fresh = runSyntheticProcess(plan)
  for (const record of fresh.records) record.attempts.at(-1).review.criteriaMet = false
  const unsuccessful = scoreProcessReplay('heldout', fresh)
  assert.equal(unsuccessful.finalVerified, 0)
  assert.equal(unsuccessful.knownCostMicrosPerVerifiedSuccess, null)
})

test('plan tampering, incomplete or duplicate replay, illegal retries and invalid measurements fail closed', () => {
  const plan = createProcessPlan('development')
  const tampered = structuredClone(plan)
  tampered.jobs[0].prompt += '\nunapproved'
  assert.throws(() => runSyntheticProcess(tampered), /identity mismatch/)
  const replay = runSyntheticProcess(plan)
  assert.throws(() => scoreProcessReplay('development', { ...replay, planId: 'other' }), /identity or evidence kind/)
  assert.throws(() => scoreProcessReplay('development', { ...replay, evidenceKind: 'real' }), /identity or evidence kind/)
  assert.throws(() => scoreProcessReplay('development', { ...replay, records: replay.records.slice(1) }), /Incomplete/)
  const duplicate = structuredClone(replay)
  duplicate.records.at(-1).id = duplicate.records[0].id
  assert.throws(() => scoreProcessReplay('development', duplicate), /Invalid process replay job/)
  const duplicateAttempt = structuredClone(replay)
  duplicateAttempt.records[1].attempts[0].id = duplicateAttempt.records[0].attempts[0].id
  assert.throws(() => scoreProcessReplay('development', duplicateAttempt), /duplicate|post-terminal/)
  const illegalRetry = structuredClone(replay)
  const retried = illegalRetry.records.find(record => record.attempts.length === 2)
  retried.attempts[0].outcome = 'completed'
  assert.throws(() => scoreProcessReplay('development', illegalRetry), /post-terminal/)
  const invalid = structuredClone(replay)
  invalid.records[0].attempts[0].toolCalls = -1
  assert.throws(() => scoreProcessReplay('development', invalid), /measurements/)
})

test('legacy frozen benchmark schedule retains its original four arms and size', () => {
  for (const split of ['development', 'heldout']) {
    const schedule = createSchedule(split)
    assert.equal(schedule.jobs.length, 64)
    assert.deepEqual([...new Set(schedule.scoring.map(row => row.arm))].sort(), ['baseline', 'override', 'profile', 'template'])
  }
})
