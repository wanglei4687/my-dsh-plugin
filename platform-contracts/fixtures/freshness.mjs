// Freshness conformance fixtures (frozen plain data).
//
// Each entry is { name, input, expected } where `input` is a disclosure
// scenario { begin, disclose, hits }. Missing identity is exercised at begin;
// stale binding/session/platform/authorization and late revocation are
// exercised between begin and disclose. Every failure must yield zero hits.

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

function pair(beginOverrides, discloseOverrides) {
  return {
    begin: args('begin', beginOverrides),
    disclose: args('disclose', discloseOverrides),
  }
}

export default freeze([
  { name: 'null binding', input: { ...pair({ binding: null }, { binding: null }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'missing', detail: 'binding', hits: [] } },
  { name: 'missing principal', input: { ...pair({ binding: { ...BINDING, principal: null } }, { binding: { ...BINDING, principal: null } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'missing', detail: 'principal', hits: [] } },
  { name: 'missing project', input: { ...pair({ binding: { ...BINDING, project: null } }, { binding: { ...BINDING, project: null } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'missing', detail: 'project', hits: [] } },
  { name: 'missing session for a session-required operation', input: { ...pair({ binding: { ...BINDING, session: null } }, { binding: { ...BINDING, session: null } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'missing', detail: 'session', hits: [] } },
  { name: 'stale binding revision', input: { ...pair({}, { binding: { ...BINDING, revision: 'rev-2' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'bindingRevision', hits: [] } },
  { name: 'stale session revision', input: { ...pair({}, { binding: { ...BINDING, session: { id: 'session-1', revision: 'rev-2' } } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'session', hits: [] } },
  { name: 'stale platform generation', input: { ...pair({}, { binding: { ...BINDING, platform: { ...PLATFORM, generation: 'gen-2' } } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'platform', hits: [] } },
  { name: 'stale authorization revision', input: { ...pair({}, { authorization: { ...AUTHORIZATION, revision: 'auth-2' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'authorizationRevision', hits: [] } },
  { name: 'foreign authorization', input: { ...pair({}, { authorization: { ...AUTHORIZATION, bindingId: 'b-other' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'stale', detail: 'authorization', hits: [] } },
  { name: 'revoked membership after begin', input: { ...pair({}, { authorization: { ...AUTHORIZATION, decision: 'deny' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'denied', detail: 'authorization', hits: [] } },
  { name: 'changed host support before disclose', input: { ...pair({}, { hostCapability: { ...CAPABILITY, status: 'unsupported' } }), hits: ['hit-a'] },
    expected: { ok: false, reason: 'unsupported', detail: 'hostCapability', hits: [] } },
])
