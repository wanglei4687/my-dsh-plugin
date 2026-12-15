import test from 'node:test'
import assert from 'node:assert/strict'
import { assessFixtureOwners } from './fixtures/native-admission.mjs'
const one = { broken: null, activeOwners: ['engine'], constructedOwners: ['instance'] }
test('fixture admission requires one active and one constructed owner', () => {
  assert.deepEqual(assessFixtureOwners(one), { admitted: true, reason: 'one-fixture-owner' })
})
test('fixture admission rejects two active realms even if a resolver returns only the first', () => {
  assert.deepEqual(assessFixtureOwners({ ...one, activeOwners: ['engine', 'engine'],
    constructedOwners: ['first', 'second'] }), { admitted: false, reason: 'multiple-owners' })
  assert.equal(assessFixtureOwners({ ...one, activeOwners: ['a', 'b'] }).admitted, false)
  assert.equal(assessFixtureOwners({ ...one, constructedOwners: ['a', 'b'] }).admitted, false)
})
test('fixture admission rejects missing, failed and unknown ownership', () => {
  for (const patch of [{ activeOwners: [] }, { constructedOwners: [] }, { broken: 'failed' },
    { broken: undefined }, { activeOwners: undefined }, { constructedOwners: [null] }])
    assert.equal(assessFixtureOwners({ ...one, ...patch }).admitted, false)
})

test('fixture admission counts distinct module copies without collapsing shared package identity', () => {
  const evidence = { broken: null, activeOwners: ['fixture/stock-engine', 'fixture/copied-engine'],
    constructedOwners: ['installed-instance', 'copied-instance'] }
  assert.equal(assessFixtureOwners(evidence).reason, 'multiple-owners')
  assert.equal(assessFixtureOwners({ ...one, activeOwners: ['fixture/copied-engine'] }).admitted, true)
})
