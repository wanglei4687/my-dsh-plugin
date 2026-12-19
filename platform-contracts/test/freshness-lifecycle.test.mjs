import { test } from 'node:test'
import assert from 'node:assert/strict'

import { authorizeScope } from '../src/scope.mjs'
import freshness from '../fixtures/freshness.mjs'
import lifecycle from '../fixtures/lifecycle.mjs'

// Runs a disclosure scenario: mint a ticket at begin, revalidate at disclose,
// and reveal protected hits only when disclose succeeds.
function discloseHits({ begin, disclose, hits }) {
  const begun = authorizeScope(begin)
  if (!begun.ok) return { ok: false, reason: begun.reason, detail: begun.detail, hits: [] }
  const result = authorizeScope({ ...disclose, ticket: begun.ticket })
  if (!result.ok) return { ok: false, reason: result.reason, detail: result.detail, hits: [] }
  return { ok: true, hits }
}

for (const fixture of freshness) {
  test('freshness: ' + fixture.name, () => {
    assert.deepEqual(discloseHits(fixture.input), fixture.expected)
  })
}

for (const fixture of lifecycle) {
  test('lifecycle: ' + fixture.name, () => {
    assert.deepEqual(discloseHits(fixture.input), fixture.expected)
  })
}

// A stale retry cannot reuse an old ticket: disclose rejects, and only a new
// begin minting a fresh ticket may proceed.
test('a stale disclose forces a fresh begin before hits are returned', () => {
  const op = { name: 'memory.project.search', sessionRequired: true }
  const platform = { name: 'host', instanceId: 'inst-1', generation: 'gen-1' }
  const principal = { issuer: 'host', subjectId: 'alice', profileId: 'profile-a' }
  const project = { originInstanceId: 'inst-1', key: 'f05ec2e6d1bb33946e6faaf084cf7ad84f230334674fb3320d07b5046c03bade' }
  const workspace = { id: 'ws-a', normalizedPath: '/srv/workspaces/alice' }
  const session = { id: 'session-1', revision: 'rev-1' }
  const binding = { bindingId: 'b1', revision: 'rev-1', platform, principal, project, workspace, session }
  const capability = { platformInstanceId: 'inst-1', operation: op, status: 'supported' }
  const authorization = { bindingId: 'b1', operation: op, decision: 'allow', revision: 'auth-1' }
  const lifecycle0 = { cancelled: false, disposed: false }

  const begun = authorizeScope({ phase: 'begin', operation: op, binding, hostCapability: capability, authorization, lifecycle: lifecycle0 })
  assert.equal(begun.ok, true)

  const stale = authorizeScope({ phase: 'disclose', operation: op, binding: { ...binding, revision: 'rev-2' }, hostCapability: capability, authorization, lifecycle: lifecycle0, ticket: begun.ticket })
  assert.equal(stale.ok, false)
  assert.equal(stale.reason, 'stale')

  const retry = authorizeScope({ phase: 'begin', operation: op, binding: { ...binding, revision: 'rev-2' }, hostCapability: capability, authorization, lifecycle: lifecycle0 })
  assert.equal(retry.ok, true)
})
