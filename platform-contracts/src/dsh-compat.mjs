// Project and pin-scope classification (compatibility contract, v1).
//
// Pure, synchronous, side-effect-free ES module with no imports. This module
// classifies a trusted project identity and pinned-rule scope from
// adapter-supplied facts; it performs no git, hashing, or path work itself.
// The normative lowercase SHA-256 project key of the UTF-8 key
// material is derived by the host adapter and verified by the test suite
// against precomputed vectors.

function isBlankOrAbsent(value) {
  return value == null || (typeof value === 'string' && value.trim() === '')
}

// git is an adapter-supplied outcome object (plain data):
//   { kind: 'ok', commonDir, topLevel }   — already realpath-normalized
// | { kind: 'not-repository' }            — reliable non-repository answer
// | { kind: 'error', reason? }            — timeout, spawn failure, malformed
// | null                                   — no git capability available
export function resolveDshProject({ cwd, git = null } = {}) {
  if (isBlankOrAbsent(cwd)) return { status: 'none' }
  if (typeof cwd !== 'string') return { status: 'unavailable', reason: 'invalid-cwd' }
  if (git == null) return { status: 'unavailable', reason: 'git-unavailable' }

  if (git.kind === 'ok') {
    if (typeof git.commonDir !== 'string' || git.commonDir.length === 0) {
      return { status: 'unavailable', reason: 'git-unavailable' }
    }
    const topLevel = (typeof git.topLevel === 'string' && git.topLevel.length > 0)
      ? git.topLevel
      : null
    return {
      status: 'resolved',
      source: 'git',
      keyMaterial: 'git:' + git.commonDir,
      path: topLevel != null ? topLevel : cwd,
    }
  }

  if (git.kind === 'not-repository') {
    // The only case that may fall back to a directory key. A transient
    // failure never falls back here and never widens scope.
    return {
      status: 'resolved',
      source: 'directory',
      keyMaterial: 'dir:' + cwd,
      path: cwd,
    }
  }

  // kind === 'error' or any unknown outcome: fail closed, no fallback.
  return { status: 'unavailable', reason: 'git-unavailable' }
}

// Classifies the pinned-rule scope for an automatic-recall session.
//
// - disabled / automatic-recall off: omit pins.
// - genuinely absent or blank cwd: global-only pins (never project).
// - malformed non-string cwd: omit pins (no widening to global).
// - invalid or transient resolution: omit pins (no global fallback).
// - resolved project: require its trusted derived key, else reject.
export function resolveDshPinScope({ enabled, autoRecall, cwd, resolution, projectKey = null } = {}) {
  if (enabled !== true) return { status: 'omitted', reason: 'disabled' }
  if (autoRecall !== true) return { status: 'omitted', reason: 'auto-recall-off' }

  if (isBlankOrAbsent(cwd)) return { status: 'global-only', projectKey: null }
  if (typeof cwd !== 'string') return { status: 'omitted', reason: 'invalid-cwd' }

  if (resolution == null) return { status: 'omitted', reason: 'unresolved' }
  if (resolution.status === 'none') return { status: 'omitted', reason: 'unresolved' }
  if (resolution.status === 'unavailable') {
    return { status: 'omitted', reason: resolution.reason || 'unavailable' }
  }
  if (resolution.status === 'resolved') {
    if (typeof projectKey !== 'string' || projectKey.trim() === '') {
      return { status: 'omitted', reason: 'unbound-project' }
    }
    return { status: 'project', projectKey }
  }

  return { status: 'omitted', reason: 'unknown-resolution' }
}
