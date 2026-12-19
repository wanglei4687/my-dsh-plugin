// Lifecycle conformance fixtures (frozen plain data).
//
// Each entry is { name, input, expected } where `input` is a disclosure
// scenario { begin, disclose, hits }. Cancellation and disposal are terminal
// for the invocation: a late, otherwise-allowable disclose still yields zero
// hits once the invocation has been cancelled or disposed.

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) freeze(value[key])
  }
  return value
}

const OPERATION = { name: 'memory.project.search', sessionRequired: true }
const PLATFORM = { name: 'host', instanceId: 'inst-1', generation: 'gen-1' }
const PRINCIPAL = { issuer: 'host', subjectId: 'alice', profileId: 'profile-a' }
const PROJECT = { originInstanceId: 'inst-1', key: 'f05ec2e6d1bb33946e6faaf084cf7ad84f230334674fb3320d07b5046c03bade' }
const WORKSPACE = { id: 'ws-a', normalizedPath: '/srv/workspaces/alice' }
const SESSION = { id: 'session-1', revision: 'rev-1' }

const BINDING = {
  bindingId: 'b1', revision: 'rev-1',
  platform: PLATFORM, principal: PRINCIPAL, project: PROJECT,
  workspace: WORKSPACE, session: SESSION,
}
const CAPABILITY = { platformInstanceId: 'inst-1', operation: OPERATION, status: 'supported' }
const AUTHORIZATION = { bindingId: 'b1', operation: OPERATION, decision: 'allow', revision: 'auth-1' }
const LIFECYCLE = { cancelled: false, disposed: false }

function args(phase, overrides = {}) {
  return {
    phase,
    operation: OPERATION,
    binding: BINDING,
    hostCapability: CAPABILITY,
    authorization: AUTHORIZATION,
    lifecycle: LIFECYCLE,
    ...overrides,
  }
}

const cancelled = { cancelled: true, disposed: false }
const disposed = { cancelled: false, disposed: true }

export default freeze([
  { name: 'cancelled before begin', input: {
      begin: args('begin', { lifecycle: cancelled }),
      disclose: args('disclose', { lifecycle: cancelled }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'cancelled', detail: 'lifecycle', hits: [] } },
  { name: 'cancelled after begin', input: {
      begin: args('begin'),
      disclose: args('disclose', { lifecycle: cancelled }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'cancelled', detail: 'lifecycle', hits: [] } },
  { name: 'disposed after begin', input: {
      begin: args('begin'),
      disclose: args('disclose', { lifecycle: disposed }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'disposed', detail: 'lifecycle', hits: [] } },
  { name: 'late success after cancellation is terminal', input: {
      begin: args('begin'),
      disclose: args('disclose', { lifecycle: cancelled, authorization: { ...AUTHORIZATION, revision: 'auth-2' } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'cancelled', detail: 'lifecycle', hits: [] } },
  { name: 'late success after disposal is terminal', input: {
      begin: args('begin'),
      disclose: args('disclose', { lifecycle: disposed, authorization: { ...AUTHORIZATION, revision: 'auth-2' } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'disposed', detail: 'lifecycle', hits: [] } },
])
