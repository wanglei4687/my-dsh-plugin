// Project and pin-scope classification fixtures (frozen plain data).
//
// Exports three frozen tables, each of shape { name, input, expected }:
//   project  — resolveDshProject cases (input = { cwd, git }).
//   pinScope — resolveDshPinScope cases (input = { enabled, autoRecall, cwd,
//              resolution, projectKey }).
//   vectors  — known SHA-256 key-material vectors (input = key material string,
//              expected = lowercase hex digest). The digest is computed by the
//              test with node:crypto; hashing is intentionally not in src/.

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) freeze(value[key])
  }
  return value
}

const MAIN = {
  cwd: '/srv/repos/acme',
  git: { kind: 'ok', commonDir: '/srv/repos/acme/.git', topLevel: '/srv/repos/acme' },
}

export const project = freeze([
  { name: 'main repository common directory', input: MAIN,
    expected: { status: 'resolved', source: 'git', keyMaterial: 'git:/srv/repos/acme/.git', path: '/srv/repos/acme' } },
  { name: 'linked worktree shares the common directory', input: {
      cwd: '/srv/repos/acme/worktrees/feature-x',
      git: { kind: 'ok', commonDir: '/srv/repos/acme/.git', topLevel: '/srv/repos/acme/worktrees/feature-x' },
    }, expected: { status: 'resolved', source: 'git', keyMaterial: 'git:/srv/repos/acme/.git', path: '/srv/repos/acme/worktrees/feature-x' } },
  { name: 'unrelated repository has a distinct common directory', input: {
      cwd: '/srv/repos/other',
      git: { kind: 'ok', commonDir: '/srv/repos/other/.git', topLevel: '/srv/repos/other' },
    }, expected: { status: 'resolved', source: 'git', keyMaterial: 'git:/srv/repos/other/.git', path: '/srv/repos/other' } },
  { name: 'nested directory resolves to the repository top level', input: {
      cwd: '/srv/repos/acme/nested/deeper',
      git: { kind: 'ok', commonDir: '/srv/repos/acme/.git', topLevel: '/srv/repos/acme' },
    }, expected: { status: 'resolved', source: 'git', keyMaterial: 'git:/srv/repos/acme/.git', path: '/srv/repos/acme' } },
  { name: 'git repository without a top level falls back to cwd path', input: {
      cwd: '/srv/repos/acme',
      git: { kind: 'ok', commonDir: '/srv/repos/acme/.git', topLevel: null },
    }, expected: { status: 'resolved', source: 'git', keyMaterial: 'git:/srv/repos/acme/.git', path: '/srv/repos/acme' } },
  { name: 'reliable non-repository falls back to a directory key', input: {
      cwd: '/srv/plain/beta',
      git: { kind: 'not-repository' },
    }, expected: { status: 'resolved', source: 'directory', keyMaterial: 'dir:/srv/plain/beta', path: '/srv/plain/beta' } },
  { name: 'nested non-Git directory falls back to its own directory key', input: {
      cwd: '/srv/plain/gamma/nested',
      git: { kind: 'not-repository' },
    }, expected: { status: 'resolved', source: 'directory', keyMaterial: 'dir:/srv/plain/gamma/nested', path: '/srv/plain/gamma/nested' } },
  { name: 'absent cwd is a genuine cwd-less session', input: { cwd: null, git: { kind: 'ok', commonDir: '/x/.git', topLevel: '/x' } },
    expected: { status: 'none' } },
  { name: 'blank cwd is a genuine cwd-less session', input: { cwd: '   ', git: { kind: 'ok', commonDir: '/x/.git', topLevel: '/x' } },
    expected: { status: 'none' } },
  { name: 'malformed non-string cwd is invalid', input: { cwd: 123, git: { kind: 'ok', commonDir: '/x/.git', topLevel: '/x' } },
    expected: { status: 'unavailable', reason: 'invalid-cwd' } },
  { name: 'no git capability fails closed', input: { cwd: '/srv/repos/acme', git: null },
    expected: { status: 'unavailable', reason: 'git-unavailable' } },
  { name: 'transient git timeout fails closed', input: { cwd: '/srv/repos/acme', git: { kind: 'error', reason: 'timeout' } },
    expected: { status: 'unavailable', reason: 'git-unavailable' } },
  { name: 'git spawn failure fails closed', input: { cwd: '/srv/repos/acme', git: { kind: 'error', reason: 'spawn' } },
    expected: { status: 'unavailable', reason: 'git-unavailable' } },
  { name: 'malformed git output fails closed', input: { cwd: '/srv/repos/acme', git: { kind: 'ok', commonDir: '', topLevel: '/srv/repos/acme' } },
    expected: { status: 'unavailable', reason: 'git-unavailable' } },
  { name: 'unknown git outcome fails closed', input: { cwd: '/srv/repos/acme', git: { kind: 'whatever' } },
    expected: { status: 'unavailable', reason: 'git-unavailable' } },
])

export const pinScope = freeze([
  { name: 'disabled omits pins', input: { enabled: false, autoRecall: true, cwd: '/srv/repos/acme', resolution: { status: 'resolved' }, projectKey: 'k' },
    expected: { status: 'omitted', reason: 'disabled' } },
  { name: 'automatic recall off omits pins', input: { enabled: true, autoRecall: false, cwd: '/srv/repos/acme', resolution: { status: 'resolved' }, projectKey: 'k' },
    expected: { status: 'omitted', reason: 'auto-recall-off' } },
  { name: 'cwd-less session keeps global-only pins', input: { enabled: true, autoRecall: true, cwd: null, resolution: { status: 'none' } },
    expected: { status: 'global-only', projectKey: null } },
  { name: 'blank cwd keeps global-only pins', input: { enabled: true, autoRecall: true, cwd: '', resolution: { status: 'none' } },
    expected: { status: 'global-only', projectKey: null } },
  { name: 'malformed cwd omits pins without widening to global', input: { enabled: true, autoRecall: true, cwd: 123, resolution: { status: 'none' } },
    expected: { status: 'omitted', reason: 'invalid-cwd' } },
  { name: 'transient git failure omits pins without global fallback', input: { enabled: true, autoRecall: true, cwd: '/srv/repos/acme', resolution: { status: 'unavailable', reason: 'git-unavailable' } },
    expected: { status: 'omitted', reason: 'git-unavailable' } },
  { name: 'invalid-cwd resolution omits pins', input: { enabled: true, autoRecall: true, cwd: '/srv', resolution: { status: 'unavailable', reason: 'invalid-cwd' } },
    expected: { status: 'omitted', reason: 'invalid-cwd' } },
  { name: 'resolved project with its trusted key keeps project pins', input: { enabled: true, autoRecall: true, cwd: '/srv/repos/acme', resolution: { status: 'resolved' }, projectKey: 'k-project' },
    expected: { status: 'project', projectKey: 'k-project' } },
  { name: 'resolved project without a trusted key is rejected', input: { enabled: true, autoRecall: true, cwd: '/srv/repos/acme', resolution: { status: 'resolved' }, projectKey: null },
    expected: { status: 'omitted', reason: 'unbound-project' } },
  { name: 'resolved project with a blank trusted key is rejected', input: { enabled: true, autoRecall: true, cwd: '/srv/repos/acme', resolution: { status: 'resolved' }, projectKey: '  ' },
    expected: { status: 'omitted', reason: 'unbound-project' } },
  { name: 'null resolution with a cwd-less session keeps global-only', input: { enabled: true, autoRecall: true, cwd: null, resolution: null },
    expected: { status: 'global-only', projectKey: null } },
  { name: 'null resolution with a valid cwd omits pins', input: { enabled: true, autoRecall: true, cwd: '/srv/x', resolution: null },
    expected: { status: 'omitted', reason: 'unresolved' } },
  { name: 'none resolution with a valid cwd omits pins', input: { enabled: true, autoRecall: true, cwd: '/srv/x', resolution: { status: 'none' } },
    expected: { status: 'omitted', reason: 'unresolved' } },
])

export const vectors = freeze([
  { name: 'main common directory', input: 'git:/srv/repos/acme/.git',
    expected: '52d7a653808aff09617ce4c37f24f493c6504c2ecda56ba986ff0db7fc4b3f22' },
  { name: 'linked worktree common directory', input: 'git:/srv/repos/acme/.git/worktrees/feature-x',
    expected: '7f8177f9a608aef89f53f7f4eeaf2c9a89e013df32deb0c6115ca6e330ea52c2' },
  { name: 'directory key beta', input: 'dir:/srv/plain/beta',
    expected: 'f05ec2e6d1bb33946e6faaf084cf7ad84f230334674fb3320d07b5046c03bade' },
  { name: 'directory key gamma nested', input: 'dir:/srv/plain/gamma/nested',
    expected: '69881a6f47e1edb642afcda23f551ddf59ccc654cf7a844d2e7063acfc2f3a5f' },
])
