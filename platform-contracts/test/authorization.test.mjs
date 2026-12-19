import { test } from 'node:test'
import assert from 'node:assert/strict'

import { authorizeScope } from '../src/scope.mjs'
import cases from '../fixtures/authorization.mjs'

// Runs a disclosure scenario: mint a ticket at begin, revalidate at disclose,
// and reveal protected hits only when disclose succeeds.
function discloseHits({ begin, disclose, hits }) {
  const begun = authorizeScope(begin)
  if (!begun.ok) return { ok: false, reason: begun.reason, detail: begun.detail, hits: [] }
  const result = authorizeScope({ ...disclose, ticket: begun.ticket })
  if (!result.ok) return { ok: false, reason: result.reason, detail: result.detail, hits: [] }
  return { ok: true, hits }
}

for (const fixture of cases) {
  test(fixture.name, () => {
    assert.deepEqual(discloseHits(fixture.input), fixture.expected)
  })
}

const SESSION_OP = { name: 'memory.project.search', sessionRequired: true }
const NO_SESSION_OP = { name: 'memory.project.search', sessionRequired: false }
const PLATFORM = { name: 'host', instanceId: 'inst-1', generation: 'gen-1' }
const PRINCIPAL = { issuer: 'host', subjectId: 'alice', profileId: 'profile-a' }
const PROJECT = { originInstanceId: 'inst-1', key: 'f05ec2e6d1bb33946e6faaf084cf7ad84f230334674fb3320d07b5046c03bade' }
const WORKSPACE = { id: 'ws-a', normalizedPath: '/srv/workspaces/alice' }
const CAPABILITY = { platformInstanceId: 'inst-1', operation: SESSION_OP, status: 'supported' }
const AUTHORIZATION = { bindingId: 'b1', operation: SESSION_OP, decision: 'allow', revision: 'auth-1' }
const LIFECYCLE = { cancelled: false, disposed: false }

test('a non-session operation mints a session-less ticket and discloses cleanly', () => {
  const binding = {
    bindingId: 'b1', revision: 'rev-1',
    platform: PLATFORM, principal: PRINCIPAL, project: PROJECT,
    workspace: WORKSPACE, session: null,
  }
  const begin = authorizeScope({ phase: 'begin', operation: NO_SESSION_OP, binding, hostCapability: CAPABILITY, authorization: AUTHORIZATION, lifecycle: LIFECYCLE })
  assert.equal(begin.ok, true)
  assert.equal(begin.ticket.session, null)

  const disclose = authorizeScope({ phase: 'disclose', operation: NO_SESSION_OP, binding, hostCapability: CAPABILITY, authorization: AUTHORIZATION, lifecycle: LIFECYCLE, ticket: begin.ticket })
  assert.equal(disclose.ok, true)
  assert.equal(disclose.ticket.session, null)
})
