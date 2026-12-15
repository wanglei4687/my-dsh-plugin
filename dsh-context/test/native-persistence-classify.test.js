// Portable source tests for the pure replay-classification helper.
import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyReplay } from './native-persistence-sdk.mjs'

test('confirms Durable only when the reopened surface and replacement digest match', () => {
  assert.equal(classifyReplay({
    beforeSurface: [2, 7, 12],
    afterSurface: [18, 7, 12],
    observedSurface: [18, 7, 12],
    expectedReplacementDigests: { '18': 'replacement-digest' },
    observedReplacementDigests: { '18': 'replacement-digest' }
  }), 'Durable')
})

test('classifies Absent when the reopened log proves the replacement never landed', () => {
  assert.equal(classifyReplay({
    beforeSurface: [2, 7, 12],
    afterSurface: [18, 7, 12],
    observedSurface: [2, 7, 12],
    expectedReplacementDigests: { '18': 'replacement-digest' },
    observedReplacementDigests: {}
  }), 'Absent')
})

test('classifies Uncertain on partial or mismatched replacement evidence', () => {
  assert.equal(classifyReplay({
    beforeSurface: [2, 7, 12],
    afterSurface: [18, 7, 12],
    observedSurface: [18, 7, 12],
    expectedReplacementDigests: { '18': 'replacement-digest' },
    observedReplacementDigests: { '18': 'different-digest' }
  }), 'Uncertain')
  assert.equal(classifyReplay({
    beforeSurface: [2, 7, 12],
    afterSurface: [18, 7, 12],
    observedSurface: [18, 7, 12],
    expectedReplacementDigests: { '18': 'replacement-digest' },
    observedReplacementDigests: {}
  }), 'Uncertain')
})
