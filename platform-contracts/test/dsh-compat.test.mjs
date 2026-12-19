import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { resolveDshProject, resolveDshPinScope } from '../src/dsh-compat.mjs'
import { project, pinScope, vectors } from '../fixtures/dsh.mjs'

for (const fixture of project) {
  test('project: ' + fixture.name, () => {
    assert.deepEqual(resolveDshProject(fixture.input), fixture.expected)
  })
}

for (const fixture of pinScope) {
  test('pin scope: ' + fixture.name, () => {
    assert.deepEqual(resolveDshPinScope(fixture.input), fixture.expected)
  })
}

for (const fixture of vectors) {
  test('vector: ' + fixture.name, () => {
    assert.equal(createHash('sha256').update(fixture.input, 'utf8').digest('hex'), fixture.expected)
  })
}

test('a main repository and its linked worktree derive the same project key', () => {
  const main = project.find(f => f.name === 'main repository common directory')
  const linked = project.find(f => f.name === 'linked worktree shares the common directory')
  assert.ok(main && linked)

  const mainRes = resolveDshProject(main.input)
  const linkedRes = resolveDshProject(linked.input)
  assert.equal(mainRes.keyMaterial, linkedRes.keyMaterial)

  const mainKey = createHash('sha256').update(mainRes.keyMaterial, 'utf8').digest('hex')
  const linkedKey = createHash('sha256').update(linkedRes.keyMaterial, 'utf8').digest('hex')
  assert.equal(mainKey, linkedKey)
  assert.equal(mainKey, '52d7a653808aff09617ce4c37f24f493c6504c2ecda56ba986ff0db7fc4b3f22')
})

test('a transient git failure never yields project or global pins', () => {
  const resolution = resolveDshProject({ cwd: '/srv/repos/acme', git: { kind: 'error', reason: 'timeout' } })
  assert.deepEqual(resolution, { status: 'unavailable', reason: 'git-unavailable' })

  const scope = resolveDshPinScope({ enabled: true, autoRecall: true, cwd: '/srv/repos/acme', resolution })
  assert.deepEqual(scope, { status: 'omitted', reason: 'git-unavailable' })
})
