// Identity conformance fixtures (frozen plain data).
//
// Each entry is { name, input, expected } where `input` is a disclosure
// scenario { begin, disclose, hits } and `expected` is the result of running
// begin then disclose. These cases drive cross-principal, cross-platform,
// cross-clone and session-reuse isolation through the scope predicate.

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) freeze(value[key])
  }
  return value
}

const OPERATION = { name: 'memory.project.search', sessionRequired: true }
const PLATFORM = { name: 'host', instanceId: 'inst-1', generation: 'gen-1' }
const PRINCIPAL_A = { issuer: 'host', subjectId: 'alice', profileId: 'profile-a' }
const PRINCIPAL_B = { issuer: 'host', subjectId: 'bob', profileId: 'profile-b' }
const PROJECT = { originInstanceId: 'inst-1', key: 'f05ec2e6d1bb33946e6faaf084cf7ad84f230334674fb3320d07b5046c03bade' }
const PROJECT_CLONE = { originInstanceId: 'inst-1', key: '69881a6f47e1edb642afcda23f551ddf59ccc654cf7a844d2e7063acfc2f3a5f' }
const WORKSPACE_A = { id: 'ws-a', normalizedPath: '/srv/workspaces/alice' }
const WORKSPACE_B = { id: 'ws-b', normalizedPath: '/srv/workspaces/alice' }
const SESSION = { id: 'session-1', revision: 'rev-1' }

const BINDING_A = {
  bindingId: 'b1', revision: 'rev-1',
  platform: PLATFORM, principal: PRINCIPAL_A, project: PROJECT,
  workspace: WORKSPACE_A, session: SESSION,
}
const CAPABILITY = { platformInstanceId: 'inst-1', operation: OPERATION, status: 'supported' }
const AUTHORIZATION = { bindingId: 'b1', operation: OPERATION, decision: 'allow', revision: 'auth-1' }
const LIFECYCLE = { cancelled: false, disposed: false }

function args(phase, overrides = {}) {
  return {
    phase,
    operation: OPERATION,
    binding: BINDING_A,
    hostCapability: CAPABILITY,
    authorization: AUTHORIZATION,
    lifecycle: LIFECYCLE,
    ...overrides,
  }
}

const bindingB = {
  ...BINDING_A,
  principal: PRINCIPAL_B,
  workspace: WORKSPACE_B,
}

export default freeze([
  { name: 'same-path different-owner isolation', input: {
      begin: args('begin'),
      disclose: args('disclose', { binding: bindingB }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'stale', detail: 'principal', hits: [] } },
  { name: 'same principal and path on a second platform origin', input: {
      begin: args('begin'),
      disclose: args('disclose', { binding: { ...BINDING_A, project: { ...PROJECT, originInstanceId: 'inst-2' } } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'stale', detail: 'project', hits: [] } },
  { name: 'unrelated clone keys', input: {
      begin: args('begin'),
      disclose: args('disclose', { binding: { ...BINDING_A, project: PROJECT_CLONE } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'stale', detail: 'project', hits: [] } },
  { name: 'owner-bound shared project rejects a second owner', input: {
      begin: args('begin'),
      disclose: args('disclose', { binding: { ...BINDING_A, principal: PRINCIPAL_B } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'stale', detail: 'principal', hits: [] } },
  { name: 'reused session id with a new revision', input: {
      begin: args('begin'),
      disclose: args('disclose', { binding: { ...BINDING_A, session: { id: 'session-1', revision: 'rev-2' } } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'stale', detail: 'session', hits: [] } },
  { name: 'reused session id across owners', input: {
      begin: args('begin'),
      disclose: args('disclose', { binding: bindingB }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'stale', detail: 'principal', hits: [] } },
])
