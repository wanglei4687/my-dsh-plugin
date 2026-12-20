import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkPlan } from './check-plan.mjs'

const DEFAULT_ROADMAP = `# Development roadmap

## Next development batch

| Order | Work | Deliverable | Exit decision |
| --- | --- | --- | --- |
| 1 | N0 · Reproduce the host behavior | Add \`dsh-context/test/native-engine-sdk.mjs\` and disposable fixtures. | E01–E02 identify the owner. |
| 2 | N0 · Establish the comparison workload | Add \`dsh-context/eval/long-session.mjs\` and a machine-readable report. | A run can reconstruct the decision. |
| 3 | **ACC-CORE-01** · Handoff | Record results in the register. | Select the next items. |

## Compute engine delivery order

| Order | Work | Deliverable | Exit decision |
| --- | --- | --- | --- |
| 1 | **CMP-00A** · Conditional | Compare within a disposable fixture. | Record the evidence or blocker. |

## Native engine delivery order

| Priority | Work package and status | Dependency | Definition of done |
| --- | --- | --- | --- |
| First | N0 · Exploratory evidence | none | E01–E02 |
| Next | N5a · Read-only reporting | N0 | Read-only E16 |
| Last | N5b · Automatic execution | all | E18 |
`

const DEFAULT_SPEC = `# Native Compression Engine for DSH

## Work packages and interfaces

| Order | Deliverable | Interface and responsibility | Exit |
| --- | --- | --- | --- |
| N0 | test/native-engine-sdk.mjs, test/fixtures/, eval/long-session.mjs | Exercise fixtures. | E01–E02 |
| N5a | index.js, status.js | Read-only reporting. | E16 |
| N5b | index.js, engine/service.js | Guarded execution. | E18 |

## Acceptance matrix

| ID | Stimulus | Pass condition |
| --- | --- | --- |
| E01 | One | Pass |
| E02 | Two | Pass |
| E16 | Three | Pass |
| E18 | Four | Pass |
`

const DEFAULT_DEVELOPMENT = `# Development

\`\`\`sh
verify=.dsh/skills/dsh-plugin-dev/scripts/verify.mjs
node "$verify" plan
node --test .dsh/skills/dsh-plugin-dev/scripts/*.test.mjs
\`\`\`

## Proposed files

| Order | Deliverable |
| --- | --- |
| N1 | \`dsh-context/engine/plan.js\` is proposed and absent from the repository |
`

function createFixture({ roadmap = DEFAULT_ROADMAP, spec = DEFAULT_SPEC, development = DEFAULT_DEVELOPMENT } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-plan-'))
  mkdirSync(join(root, 'docs/plugins'), { recursive: true })
  mkdirSync(join(root, '.dsh/skills/dsh-plugin-dev/scripts'), { recursive: true })
  writeFileSync(join(root, 'docs/roadmap.md'), roadmap)
  writeFileSync(join(root, 'docs/plugins/native-compression-engine.md'), spec)
  writeFileSync(join(root, 'docs/development.md'), development)
  writeFileSync(join(root, '.dsh/skills/dsh-plugin-dev/scripts/verify.mjs'), '')
  writeFileSync(join(root, '.dsh/skills/dsh-plugin-dev/scripts/sample.test.mjs'), '')
  return {
    root,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('valid minimal plan fixture passes and keeps N5 slices distinct', t => {
  const fixture = createFixture()
  t.after(fixture.cleanup)
  const result = checkPlan({ root: fixture.root })
  assert.equal(result.ok, true, result.failures.join('\n'))
  assert.equal(result.counts.workPackages, 3)
  assert.equal(result.counts.scheduledPackages, 2)
  assert.equal(result.counts.acceptanceIds, 4)
  assert.equal(result.counts.artifactsCompared, 1)
  assert.equal(result.counts.commandsChecked, 2)
})

test('duplicate work-package IDs are rejected', t => {
  const roadmap = DEFAULT_ROADMAP.replace(
    '| Last | N5b · Automatic execution | all | E18 |',
    '| Last | N5b · Automatic execution | all | E18 |\n| Later | N5a · Duplicate slice | N0 | E16 |')
  const fixture = createFixture({ roadmap })
  t.after(fixture.cleanup)
  const result = checkPlan({ root: fixture.root })
  assert.equal(result.ok, false)
  assert.ok(result.failures.some(line => /Duplicate work-package ID.*N5a/.test(line)), result.failures.join('\n'))
})

test('project IDs have one primary schedule row across both queues', t => {
  const roadmap = DEFAULT_ROADMAP.replace('**ACC-CORE-01**', '**CMP-00A**')
  const fixture = createFixture({ roadmap })
  t.after(fixture.cleanup)
  assert.match(checkPlan({ root: fixture.root }).failures.join('\n'), /Duplicate scheduled work-package ID: CMP-00A/)
})

test('a malformed queue ID cannot bypass duplicate checking', t => {
  const fixture = createFixture({ roadmap: DEFAULT_ROADMAP.replace('**CMP-00A**', 'CMP 00A') })
  t.after(fixture.cleanup)
  assert.match(checkPlan({ root: fixture.root }).failures.join('\n'), /Compute engine delivery order row has no project work-package ID/)
})

test('pre-contract queue IDs are valid and remain distinct across both queues', t => {
  const roadmap = DEFAULT_ROADMAP
    .replace('**ACC-CORE-01**', '**CG-01-PRE**')
    .replace('**CMP-00A**', '**PORT-07-PRE**')
  const fixture = createFixture({ roadmap })
  t.after(fixture.cleanup)
  const result = checkPlan({ root: fixture.root })
  assert.equal(result.ok, true, result.failures.join('\n'))
  assert.equal(result.counts.scheduledPackages, 2)
})

test('duplicate rows cannot silently share a native acceptance ID', t => {
  const fixture = createFixture({ spec: DEFAULT_SPEC.replace('| E18 | Four | Pass |', '| E18 | Four | Pass |\n| E18 | Five | Pass |') })
  t.after(fixture.cleanup)
  assert.match(checkPlan({ root: fixture.root }).failures.join('\n'), /Duplicate native acceptance ID: E18/)
})

test('unknown acceptance IDs in roadmap gates are rejected', t => {
  const roadmap = DEFAULT_ROADMAP.replace('| Last | N5b · Automatic execution | all | E18 |',
    '| Last | N5b · Automatic execution | all | E19 |')
  const fixture = createFixture({ roadmap })
  t.after(fixture.cleanup)
  const result = checkPlan({ root: fixture.root })
  assert.equal(result.ok, false)
  assert.ok(result.failures.some(line => /Unknown acceptance ID in roadmap: E19/.test(line)),
    result.failures.join('\n'))
})

test('missing N0 artifact agreement is rejected in either direction', t => {
  const cases = [
    {
      name: 'roadmap artifact missing from specification',
      options: { spec: DEFAULT_SPEC.replace('test/fixtures/, eval/long-session.mjs', 'test/fixtures/') },
    },
    {
      name: 'specification artifact missing from roadmap',
      options: { roadmap: DEFAULT_ROADMAP.replace(
        'Add `dsh-context/eval/long-session.mjs` and a machine-readable report.',
        'Add a machine-readable report.') },
    },
  ]
  for (const entry of cases) {
    t.test(entry.name, t => {
      const fixture = createFixture(entry.options)
      t.after(fixture.cleanup)
      const result = checkPlan({ root: fixture.root })
      assert.equal(result.ok, false)
      assert.ok(result.failures.some(line =>
        /eval\/long-session\.mjs/.test(line) && /Work-package deliverable mismatch/.test(line)),
      result.failures.join('\n'))
    })
  }
})

test('proposed future paths in design tables do not require existing files', t => {
  const fixture = createFixture()
  t.after(fixture.cleanup)
  assert.equal(existsSync(join(fixture.root, 'dsh-context/engine/plan.js')), false)
  assert.equal(existsSync(join(fixture.root, 'dsh-context/eval/long-session.mjs')), false)
  const result = checkPlan({ root: fixture.root })
  assert.equal(result.ok, true, result.failures.join('\n'))
})

test('shell verification commands that point to missing scripts are rejected', t => {
  const development = DEFAULT_DEVELOPMENT + '\n```sh\nnode dsh-context/eval/long-session.mjs\n```\n'
  const fixture = createFixture({ development })
  t.after(fixture.cleanup)
  const result = checkPlan({ root: fixture.root })
  assert.equal(result.ok, false)
  assert.ok(result.failures.some(line =>
    line.includes('docs/development.md:') &&
    line.includes('verification command references missing script: dsh-context/eval/long-session.mjs')),
  result.failures.join('\n'))
})
