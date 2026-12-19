import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkDocs, describeDocsReport } from './check-docs.mjs'

const DEFAULT_FILES = {
  'docs/index.md': '# Index\n\nSee [root](../README.md).\n',
  'docs/README.md': '# Handbook\n',
  'docs/development.md': '# Development\n',
  'docs/roadmap.md': '# Roadmap\n',
  'docs/plugins/architecture.md': '# Architecture\n',
  'docs/plugins/implementation.md': '# Implementation\n',
  'docs/plugins/future-capabilities.md': '# Future capabilities\n',
  'README.md': '# Readme\n',
  'AGENTS.md': '# Agents\n',
  'dsh-context/README.md': '# Context\n',
  'dsh-model-routing/README.md': '# Model routing\n',
  'dsh-observability/README.md': '# Observability\n',
  '.agents/skills/dsh-harness-upgrade/SKILL.md': '# Upgrade\n',
  '.agents/skills/dsh-plugin-dev/SKILL.md': '# Skill\n',
  '.agents/skills/dsh-usage-advisor/SKILL.md': '# Usage advisor\n',
}

function createDocsFixture(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-docs-'))
  for (const [file, content] of Object.entries({ ...DEFAULT_FILES, ...overrides })) {
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('valid minimal documentation fixture passes', t => {
  const fixture = createDocsFixture()
  t.after(fixture.cleanup)
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, true, report.failures.join('\n'))
  assert.equal(report.status, 'passed')
  assert.equal(report.counts.documents, 15)
  assert.equal(report.counts.links, 1)
  assert.equal(report.counts.unverifiedReferences, 0)
  assert.match(describeDocsReport(report), /^Passed:/)
})

test('missing optional Harness checkout is nonfatal and reported as unverified', t => {
  const index = [
    '# Index',
    '',
    '[Root](../README.md)',
    '',
    '[Engine](../deepseek-harness/packages/compaction/compaction/src/index.ts)',
    '',
  ].join('\n')
  const fixture = createDocsFixture({ 'docs/index.md': index })
  t.after(fixture.cleanup)
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, true, report.failures.join('\n'))
  assert.equal(report.status, 'passed-with-unverified')
  assert.equal(report.counts.unverifiedReferences, 1)
  assert.equal(report.unverifiedReferences.length, 1)
  assert.equal(report.counts.links, 1)
  assert.ok(describeDocsReport(report).includes(
    'Passed with unverified references: 1 optional deepseek-harness checkout reference(s) not checked'))
})

test('a missing Harness file is a failure when the optional checkout is present', t => {
  const index = [
    '# Index',
    '',
    '[Engine](../deepseek-harness/packages/compaction/compaction/src/index.ts)',
    '',
  ].join('\n')
  const fixture = createDocsFixture({ 'docs/index.md': index })
  t.after(fixture.cleanup)
  mkdirSync(join(fixture.root, 'deepseek-harness'), { recursive: true })
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, false)
  assert.ok(report.failures.some(line => line.includes('missing target')), report.failures.join('\n'))
})

test('hard local documentation failures are reported', t => {
  const a = [
    '# A',
    '',
    'Trailing whitespace line. ',
    '[Missing](missing.md)',
    '[Bad anchor](#does-not-exist)',
    '',
    '```json',
    '{"broken": }',
    '```',
    '',
  ].join('\n')
  const b = [
    '# B',
    '',
    '```sh',
    'echo unclosed',
    '',
  ].join('\n')
  const fixture = createDocsFixture({ 'docs/a.md': a, 'docs/b.md': b })
  t.after(fixture.cleanup)
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, false)
  const failures = report.failures.join('\n')
  assert.match(failures, /trailing whitespace/)
  assert.match(failures, /missing target missing\.md/)
  assert.match(failures, /missing heading #does-not-exist/)
  assert.match(failures, /invalid JSON example starting at/)
  assert.match(failures, /unclosed code fence/)
  assert.match(describeDocsReport(report), /^Failed:/)
})

test('duplicate heading anchors receive unique suffixes', t => {
  const index = [
    '# Index',
    '',
    '## Section',
    '',
    '[first](#section)',
    '',
    '## Section',
    '',
    '[second](#section-1)',
    '',
  ].join('\n')
  const fixture = createDocsFixture({ 'docs/index.md': index })
  t.after(fixture.cleanup)
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, true, report.failures.join('\n'))
  assert.equal(report.counts.anchors, 2)
})

test('missing mandatory documentation entry point is rejected', t => {
  const fixture = createDocsFixture()
  t.after(fixture.cleanup)
  rmSync(join(fixture.root, 'docs/development.md'))
  assert.match(checkDocs({ root: fixture.root }).failures.join('\n'), /Missing documentation entry point: docs\/development\.md/)
})

test('evidence must be reachable from the implementation register', t => {
  const fixture = createDocsFixture({
    'docs/index.md': '# Index\n\n[Incidental link](evidence/orphan.md)\n',
    'docs/plugins/implementation.md': '# Implementation\n\n[Dated results](../evidence/record.md#run)\n',
    'docs/evidence/record.md': '# Record\n\n## Run\n\n[Data](fixtures/result.json)\n',
    'docs/evidence/fixtures/result.json': '{}\n',
    'docs/evidence/orphan.md': '# Orphan\n\n[Self](#orphan)\n',
  })
  t.after(fixture.cleanup)
  assert.deepEqual(checkDocs({ root: fixture.root }).failures, [
    'Evidence is not reachable from the implementation register: docs/evidence/orphan.md',
  ])
})

test('checks links in upgrade, additional directory and flat skills', t => {
  const fixture = createDocsFixture({
    '.agents/skills/dsh-harness-upgrade/SKILL.md': '[missing](upgrade-missing.md)',
    '.agents/skills/extra/SKILL.md': '[missing](extra-missing.md)',
    '.agents/skills/flat.md': '[missing](flat-missing.md)',
    '.agents/skills/extra/references/notes.md': '[ignored](unrelated.md)',
  })
  t.after(fixture.cleanup)
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, false)
  assert.equal(report.failures.length, 3)
  for (const name of ['upgrade', 'extra', 'flat']) {
    assert.ok(report.failures.some(line => line.includes(name + '-missing.md')))
  }
})

test('an entry in the legacy root does not satisfy a required project skill', t => {
  const entry = 'dsh-usage-advisor/SKILL.md'
  const fixture = createDocsFixture({ ['.dsh/skills/' + entry]: '# Legacy advisor\n' })
  t.after(fixture.cleanup)
  rmSync(join(fixture.root, '.agents/skills', entry))
  const report = checkDocs({ root: fixture.root })
  assert.equal(report.ok, false)
  assert.equal(report.failures.length, 1)
  assert.ok(report.failures[0].startsWith('.agents/skills/' + entry + ':'))
})
