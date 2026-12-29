import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProjectFileSource } from '../file-source.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-project-file-source-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', 'decision.md'), '# Decision\nUse local SQLite.\n')
  writeFileSync(join(root, 'docs', 'other.txt'), 'Other notes.\n')
  return root
}

test('project file source reads exact bounded relative documents with recovery references', async t => {
  const root = fixture(t)
  const source = createProjectFileSource({ resolveRoot: () => root })
  const hits = await source.search({ exactId: 'docs/decision.md', limit: 5 }, { trustedScope: {} })
  assert.equal(hits.length, 1)
  assert.match(hits[0].excerpt, /local SQLite/)
  assert.deepEqual(hits[0].recoveryReference, { source: 'file', path: 'docs/decision.md' })
  assert.equal(hits[0].accessScope, 'project')
  assert.equal(hits[0].provenance.name, 'docs/decision.md')
  assert.ok(!JSON.stringify(hits).includes(root))
})

test('project file source rejects traversal and enforces scan/result limits', async t => {
  const root = fixture(t)
  const source = createProjectFileSource({ resolveRoot: () => root, maxFiles: 1 })
  await assert.rejects(source.search({ exactId: '../outside.md' }, { trustedScope: {} }), /project-file-invalid-identity/)
  await assert.rejects(source.search({ exactId: '/etc/passwd' }, { trustedScope: {} }), /project-file-invalid-identity/)
  const hits = await source.search({ query: 'notes', limit: 100 }, { trustedScope: {} })
  assert.ok(hits.length <= 1)
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(source.search({ query: 'notes' }, { trustedScope: {}, signal: controller.signal }), error => error.name === 'AbortError')
})
