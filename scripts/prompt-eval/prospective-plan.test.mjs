import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyObservedCache,
  createProspectivePlan,
  validateProspectivePlan,
  verifyObservedCache,
} from './prospective-plan.mjs'
import { prospectiveAttempt, prospectiveInput, prospectivePlan } from './prospective-fixtures.mjs'

test('prospective plans are canonical, reproducible, immutable, and cover all frozen inputs', () => {
  const input = prospectiveInput()
  const plan = createProspectivePlan(input)
  const reordered = Object.fromEntries(Object.keys(input).reverse().map(key => [key, input[key]]))
  assert.deepEqual(createProspectivePlan(reordered), plan)
  assert.equal(validateProspectivePlan(plan), plan)
  assert.equal(plan.jobs.length, 64)
  assert.equal(plan.scoring.length, 64)
  assert.equal(plan.priming.length, 16)
  assert.equal(plan.evidenceKind, 'synthetic')
  assert.ok(Object.values(plan.authorization).every(value => value === false))
  assert.equal(plan.analysis.powerSignoff, false)
  assert.ok(Object.isFrozen(plan))
  assert.ok(Object.isFrozen(plan.jobs[0]))
  assert.ok(plan.jobs.every(job => !job.prompt.includes(job.id)))
  assert.throws(() => { plan.jobs[0].prompt = 'changed' }, TypeError)

  for (const change of [
    value => { value.jobs[0].prompt += ' ' },
    value => { value.analysis.riskDifferenceMin = 0.1 },
    value => {
      for (const endpoint of [value.endpoint, ...value.jobs.map(job => job.endpoint), ...value.priming.map(job => job.endpoint)]) {
        endpoint.providerRevision = 'snapshot-r2'
      }
    },
    value => { value.budget.maxTokens-- },
    value => { for (const row of value.scoring.slice(0, 4)) row.rubric.criteria = 'changed' },
    value => { value.authorization.protocolApproved = true },
  ]) {
    const next = prospectiveInput()
    change(next)
    assert.notEqual(createProspectivePlan(next).planId, plan.planId)
  }
})

test('every scenario-locale-cache-replicate group has four distinct arms', () => {
  const plan = prospectivePlan({ scenarioCount: 4 })
  assert.equal(plan.jobs.length, 128)
  const groups = new Map()
  for (const row of plan.scoring) {
    const key = [row.scenarioId, row.locale, row.cache, row.repetition].join('/')
    const group = groups.get(key) ?? []
    group.push(row.arm)
    groups.set(key, group)
  }
  assert.equal(groups.size, 32)
  assert.ok(new Set([...groups.values()].map(group => group.join('/'))).size > 1)
  for (const group of groups.values()) {
    assert.deepEqual([...group].sort(), ['baseline', 'override', 'profile', 'template'])
  }
  for (const prime of plan.priming) {
    assert.equal(prime.comparisonJobIds.length, 2)
    assert.equal(prime.costJobIds.length, 1)
    assert.ok(prime.comparisonJobIds.every(id => {
      const row = plan.scoring.find(candidate => candidate.id === id)
      const job = plan.jobs.find(candidate => candidate.id === id)
      return row.arm === prime.arm && row.cache === 'warm' && job.prompt === prime.prompt
    }))
    assert.equal(plan.scoring.find(row => row.id === prime.costJobIds[0]).repetition, 1)
  }
})

test('schedule seed changes both deterministic arm order and serialized request seeds', () => {
  const first = prospectivePlan({ scheduleSeed: 7401 })
  const second = prospectivePlan({ scheduleSeed: 7402 })
  assert.notEqual(first.planId, second.planId)
  assert.notDeepEqual(first.scoring.map(row => row.arm), second.scoring.map(row => row.arm))
  assert.notDeepEqual(first.scoring.map(row => row.seed), second.scoring.map(row => row.seed))
  for (const plan of [first, second]) {
    for (const row of plan.scoring) {
      const request = prospectiveAttempt(plan, row).serializedRequest
      assert.equal(request.seed, row.seed)
      assert.equal(request.maxOutputTokens, plan.jobs.find(job => job.id === row.id).tokenBudget.outputTokens)
    }
  }
})

test('the proposed confirmation scale freezes 768 comparison jobs and 48 primary pairs per cohort', () => {
  const plan = prospectivePlan({ scenarioCount: 24 })
  assert.equal(plan.jobs.length, 768)
  for (const cache of ['cold', 'warm']) {
    const rows = plan.scoring.filter(row => row.cache === cache && row.repetition === 1 &&
      ['baseline', 'override'].includes(row.arm))
    assert.equal(rows.length / 2, 48)
    assert.equal(new Set(rows.map(row => `${row.scenarioId}/${row.locale}`)).size, 48)
  }
  assert.equal(plan.priming.length, 192)
  assert.equal(new Set(plan.priming.map(prime => `${prime.arm}/${prime.prompt}`)).size, 192)
  for (const prime of plan.priming) {
    assert.equal(prime.comparisonJobIds.length, 2)
    assert.equal(prime.costJobIds.length, 1)
  }
})

test('foreign, duplicate, incomplete, and ambiguous plan rows fail closed', () => {
  const invalid = [
    input => { input.jobs[0].id = input.jobs[1].id },
    input => { input.scoring.pop() },
    input => { input.scoring[0].scenarioId = 'other-scenario' },
    input => { input.scoring[0].arm = input.scoring[1].arm },
    input => { input.scoring[1].seed++ },
    input => { input.scoring[0].caseId = input.scoring[16].caseId },
    input => { input.scoring[1].rubric = { ...input.scoring[1].rubric, criteria: 'arm-specific' } },
    input => { input.jobs[0].tools.push('read') },
    input => { input.priming[0].comparisonJobIds = ['job-1'] },
    input => { input.priming[0].costJobIds = [] },
    input => { input.jobs[0].tokenBudget.outputTokens++ },
    input => { input.jobs[1].tokenBudget.outputTokens++; input.jobs[1].reserve.tokens++ },
    input => { input.evidenceKind = 'real' },
    input => {
      for (const endpoint of [input.endpoint, ...input.jobs.map(job => job.endpoint), ...input.priming.map(job => job.endpoint)]) {
        endpoint.provider = 'p/a'
        endpoint.model = 'b'
      }
      input.jobs[0].endpoint.provider = 'p'
      input.jobs[0].endpoint.model = 'a/b'
    },
    input => { input.analysis.correctedAlpha = input.analysis.alpha },
    input => { input.analysis.costReplicate = 2 },
    input => { input.cachePolicy.coldNamespace = 'shared' },
    input => { input.budget.tokenAccounting = 'input-only' },
    input => { input.analysis.powerSignoff = true },
  ]
  for (const change of invalid) {
    const input = prospectiveInput()
    change(input)
    assert.throws(() => createProspectivePlan(input))
  }
  const plan = prospectivePlan()
  assert.throws(() => validateProspectivePlan({ ...plan, planId: '0'.repeat(64) }), /identity mismatch/)
  assert.throws(() => validateProspectivePlan({ ...plan, extra: true }), TypeError)
})

test('cache observations require usage, attribution, isolation, and full-miss evidence', () => {
  const cold = { input: 100, cacheRead: 0, cacheMiss: 100 }
  const warm = { input: 100, cacheRead: 40, cacheMiss: 60 }
  assert.equal(classifyObservedCache(cold), 'cold')
  assert.equal(classifyObservedCache(warm), 'warm')
  for (const usage of [
    { input: 100, cacheRead: null, cacheMiss: null },
    { input: null, cacheRead: 0, cacheMiss: 100 },
    { input: 0, cacheRead: 0, cacheMiss: 0 },
    { input: 20, cacheRead: 40, cacheMiss: 0 },
    { input: 100, cacheRead: 0, cacheMiss: 99 },
    { input: 100, cacheRead: 0 },
  ]) assert.equal(classifyObservedCache(usage), 'unknown')

  assert.deepEqual(verifyObservedCache({
    scheduled: 'cold', usage: cold, isolationVerified: true, allInputMissesVerified: true,
  }), { observed: 'cold', verified: true, mismatch: false, reason: null })
  assert.equal(verifyObservedCache({
    scheduled: 'cold', usage: cold, isolationVerified: true,
  }).verified, false)
  assert.equal(verifyObservedCache({
    scheduled: 'warm', usage: warm, prefixAttributed: true,
  }).verified, true)
  assert.deepEqual(verifyObservedCache({
    scheduled: 'cold', usage: warm, prefixAttributed: true,
  }), { observed: 'warm', verified: false, mismatch: true, reason: 'cohort-mismatch' })
  assert.equal(verifyObservedCache({
    scheduled: 'cold', usage: { input: 100, cacheRead: null, cacheMiss: null },
  }).reason, 'unknown')
})
