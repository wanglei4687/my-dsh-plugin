// Authorization and capability conformance fixtures (frozen plain data).
//
// Each entry is { name, input, expected } where `input` is a disclosure
// scenario { begin, disclose, hits } and `expected` is the result of running
// begin then disclose (a ticket is minted by begin and injected into
// disclose). Protected hits are revealed only on a successful disclose.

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

function both(overrides = {}) {
  return { begin: args('begin', overrides), disclose: args('disclose', overrides) }
}

export default freeze([
  { name: 'supported + allow', input: { ...both(), hits: ['hit-a', 'hit-b'] },
    expected: { ok: true, hits: ['hit-a', 'hit-b'] } },
  { name: 'supported + deny', input: { ...both({ authorization: { ...AUTHORIZATION, decision: 'deny' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'denied', detail: 'authorization', hits: [] } },
  { name: 'supported + missing authorization decision', input: { ...both({ authorization: { ...AUTHORIZATION, decision: 'missing' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'missing', detail: 'authorization', hits: [] } },
  { name: 'supported + absent authorization record', input: { ...both({ authorization: null }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'missing', detail: 'authorization', hits: [] } },
  { name: 'supported + stale authorization decision', input: { ...both({ authorization: { ...AUTHORIZATION, decision: 'stale' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'authorization', hits: [] } },
  { name: 'unsupported + allow', input: { ...both({ hostCapability: { ...CAPABILITY, status: 'unsupported' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'unsupported', detail: 'hostCapability', hits: [] } },
  { name: 'unknown capability + allow', input: { ...both({ hostCapability: { ...CAPABILITY, status: 'unknown' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'unknown', detail: 'hostCapability', hits: [] } },
  { name: 'absent capability + allow', input: { ...both({ hostCapability: null }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'unknown', detail: 'hostCapability', hits: [] } },
  { name: 'wrong operation', input: { ...both({ hostCapability: { ...CAPABILITY, operation: { name: 'memory.recall', sessionRequired: true } } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'unknown', detail: 'hostCapability', hits: [] } },
  { name: 'wrong platform', input: { ...both({ hostCapability: { ...CAPABILITY, platformInstanceId: 'inst-other' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'unknown', detail: 'hostCapability', hits: [] } },
  { name: 'wrong binding (foreign authorization)', input: { ...both({ authorization: { ...AUTHORIZATION, bindingId: 'b-other' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'authorization', hits: [] } },
  { name: 'denial + cancellation (denial wins)', input: {
      begin: args('begin', { authorization: { ...AUTHORIZATION, decision: 'deny' }, lifecycle: { cancelled: true, disposed: false } }),
      disclose: args('disclose', { authorization: { ...AUTHORIZATION, decision: 'deny' }, lifecycle: { cancelled: true, disposed: false } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'denied', detail: 'authorization', hits: [] } },
  { name: 'backend-supported + host-denied (denial wins)', input: {
      begin: args('begin', { authorization: { ...AUTHORIZATION, decision: 'deny' } }),
      disclose: args('disclose', { authorization: { ...AUTHORIZATION, decision: 'deny' } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'denied', detail: 'authorization', hits: [] } },
  { name: 'host-supported + backend-unsupported (capability gates)', input: {
      begin: args('begin', { hostCapability: { ...CAPABILITY, status: 'unsupported' } }),
      disclose: args('disclose', { hostCapability: { ...CAPABILITY, status: 'unsupported' } }),
      hits: ['hit-a'],
    }, expected: { ok: false, reason: 'unsupported', detail: 'hostCapability', hits: [] } },
])
