import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { validReviewResponse } from './registry.mjs'
import { verifyObservedCache } from './prospective-plan.mjs'
import { prospectiveAttempt, prospectivePlan, prospectiveReviews } from './prospective-fixtures.mjs'

test('synthetic attempts bind response identity, request bytes, endpoint, and reservations', () => {
  const plan = prospectivePlan()
  for (const row of plan.scoring) {
    const attempt = prospectiveAttempt(plan, row)
    const job = plan.jobs.find(candidate => candidate.id === row.id)
    assert.equal(attempt.planId, plan.planId)
    assert.equal(attempt.jobId, row.id)
    assert.equal(attempt.providerRevision, plan.endpoint.providerRevision)
    assert.equal(attempt.serializedRequestDigest,
      createHash('sha256').update(JSON.stringify(attempt.serializedRequest)).digest('hex'))
    assert.equal(attempt.serializedRequest.prompt, job.prompt)
    assert.equal(attempt.serializedRequest.effort, plan.endpoint.effort)
    assert.equal(attempt.attestationSource, 'synthetic-transport')
    assert.deepEqual(attempt.reservation, job.reserve)
    assert.equal(validReviewResponse(attempt.response), true)
    assert.equal(verifyObservedCache({
      scheduled: row.cache,
      usage: attempt.usage,
      prefixAttributed: attempt.prefixAttributed,
      isolationVerified: attempt.isolationVerified,
      allInputMissesVerified: attempt.allInputMissesVerified,
    }).verified, true)
  }
})

test('cold namespaces are unique per attempt while warm namespaces stay within arm and prompt prefix', () => {
  const plan = prospectivePlan()
  const cold = plan.scoring.filter(row => row.cache === 'cold')
  const coldNamespaces = cold.map(row => prospectiveAttempt(plan, row).cacheNamespace)
  assert.equal(new Set(coldNamespaces).size, coldNamespaces.length)
  const warm = plan.scoring.filter(row => row.cache === 'warm' && row.arm === 'baseline' && row.caseId === cold[0].caseId)
  assert.ok(warm.length > 0)
  assert.equal(new Set(warm.map(row => prospectiveAttempt(plan, row).cacheNamespace)).size, 1)
  for (const row of warm) {
    const prompt = plan.jobs.find(job => job.id === row.id).prompt
    const prefix = createHash('sha256').update(prompt).digest('hex')
    assert.equal(prospectiveAttempt(plan, row).cacheNamespace, `${plan.cachePolicy.namespace}/${row.arm}/${prefix}`)
  }
})

test('synthetic reviews start independent and never include arm or grading data in attempts', () => {
  const plan = prospectivePlan()
  const attempt = prospectiveAttempt(plan, plan.scoring[0])
  const reviews = prospectiveReviews(attempt)
  assert.equal(new Set(reviews.map(review => review.reviewerId)).size, 2)
  assert.ok(reviews.every(review => review.attemptId === attempt.id && !Object.hasOwn(review, 'arm')))
  assert.equal(Object.hasOwn(attempt, 'review'), false)
  assert.equal(Object.hasOwn(attempt, 'arm'), false)
})
