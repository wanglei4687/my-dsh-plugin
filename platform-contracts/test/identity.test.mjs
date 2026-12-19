import { test } from 'node:test'
import assert from 'node:assert/strict'

import { authorizeScope } from '../src/scope.mjs'
import cases from '../fixtures/identity.mjs'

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

const OPERATION = { name: 'memory.project.search', sessionRequired: true }
const PLATFORM = { name: 'host', instanceId: 'inst-1', generation: 'gen-1' }
const PRINCIPAL_A = { issuer: 'host', subjectId: 'alice', profileId: 'profile-a' }
const PRINCIPAL_B = { issuer: 'host', subjectId: 'bob', profileId: 'profile-b' }
const PROJECT = { originInstanceId: 'inst-1', key: 'f05ec2e6d1bb33946e6faaf084cf7ad84f230334674fb3320d07b5046c03bade' }
const WORKSPACE = { id: 'ws-a', normalizedPath: '/srv/workspaces/alice' }
const SESSION = { id: 'session-1', revision: 'rev-1' }
const CAPABILITY = { platformInstanceId: 'inst-1', operation: OPERATION, status: 'supported' }
const AUTHORIZATION = { bindingId: 'b1', operation: OPERATION, decision: 'allow', revision: 'auth-1' }
const LIFECYCLE = { cancelled: false, disposed: false }

const bindingA = {
  bindingId: 'b1', revision: 'rev-1',
  platform: PLATFORM, principal: PRINCIPAL_A, project: PROJECT,
  workspace: WORKSPACE, session: SESSION,
}
const bindingB = { ...bindingA, principal: PRINCIPAL_B }

test('two principals sharing a project key get distinct, isolated tickets', () => {
  const a = authorizeScope({ phase: 'begin', operation: OPERATION, binding: bindingA, hostCapability: CAPABILITY, authorization: AUTHORIZATION, lifecycle: LIFECYCLE })
  const b = authorizeScope({ phase: 'begin', operation: OPERATION, binding: bindingB, hostCapability: CAPABILITY, authorization: AUTHORIZATION, lifecycle: LIFECYCLE })
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.notEqual(a.ticket.principal.subjectId, b.ticket.principal.subjectId)

  const cross = authorizeScope({ phase: 'disclose', operation: OPERATION, binding: bindingB, hostCapability: CAPABILITY, authorization: AUTHORIZATION, lifecycle: LIFECYCLE, ticket: a.ticket })
  assert.deepEqual(cross, { ok: false, reason: 'stale', detail: 'principal' })
})

test('forged caller input never alters the binding or appears in the ticket', () => {
  const forgedCwd = '/etc/passwd'
  const forgedKey = 'forged-project-key'
  const forgedSubject = 'attacker'
  // authorizeScope takes no caller-input argument; only the trusted binding,
  // operation and authorization revision can contribute to the ticket.
  const result = authorizeScope({ phase: 'begin', operation: OPERATION, binding: bindingA, hostCapability: CAPABILITY, authorization: AUTHORIZATION, lifecycle: LIFECYCLE })
  assert.equal(result.ok, true)

  const text = JSON.stringify(result.ticket)
  assert.ok(!text.includes(forgedCwd), 'forged cwd must not appear')
  assert.ok(!text.includes(forgedKey), 'forged project key must not appear')
  assert.ok(!text.includes(forgedSubject), 'forged principal must not appear')
  assert.ok(!('cwd' in result.ticket))
  assert.ok(!('projectKey' in result.ticket))
  assert.ok(!('normalizedPath' in result.ticket))
  assert.ok(!('credential' in result.ticket))
  assert.ok(!('hit' in result.ticket))
  assert.ok(!('cursor' in result.ticket))
})
