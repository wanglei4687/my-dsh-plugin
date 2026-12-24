import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyChildResult, collectTestSuites, createInspection, DEFAULT_TIMEOUT_MS, inspectRoadmap, parseTimeoutMs, recommendVerification, SCOPES, SOURCE_PLUGINS } from './verify.mjs'

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url))

test('timeout configuration accepts positive integers and rejects invalid values', () => {
  assert.equal(parseTimeoutMs({}), DEFAULT_TIMEOUT_MS)
  assert.equal(parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: '2500' }), 2500)
  assert.throws(() => parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: '0' }), /positive integer/)
  assert.throws(() => parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: '-1' }), /positive integer/)
  assert.throws(() => parseTimeoutMs({ DSH_VERIFY_TIMEOUT_MS: 'soon' }), /positive integer/)
})

test('timed out subprocess is classified as timeout', () => {
  const timeoutError = Object.assign(new Error('spawnSync ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const synthetic = classifyChildResult({ status: null, signal: 'SIGTERM', error: timeoutError }, 1234)
  assert.equal(synthetic.kind, 'timeout')
  assert.match(synthetic.message, /timed out after 1234 ms/)
  const actual = spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { timeout: 50 })
  assert.equal(classifyChildResult(actual, 50).kind, 'timeout')
})

test('non-timeout subprocess results are classified clearly', () => {
  assert.equal(classifyChildResult({ status: 0, signal: null }, 100).kind, 'passed')
  assert.equal(classifyChildResult({ status: 1, signal: null }, 100).kind, 'failed')
  const missing = Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' })
  assert.equal(classifyChildResult({ status: null, signal: null, error: missing }, 100).kind, 'unavailable')
})

test('agent provider has a focused scope and joins full source suites without replacing existing plugins', () => {
  assert.equal(SCOPES.includes('agent-provider'), true)
  assert.deepEqual(SOURCE_PLUGINS, ['memory', 'context', 'routing', 'observability', 'agent-provider'])
})

test('the default and explicit API scopes reach verifier configuration', () => {
  const entry = fileURLToPath(new URL('./verify.mjs', import.meta.url))
  const env = { ...process.env, DSH_VERIFY_TIMEOUT_MS: 'invalid' }
  for (const args of [[], ['api'], ['agent-provider'], ['all']]) {
    const result = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8' })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /DSH_VERIFY_TIMEOUT_MS must be a positive integer/)
  }
  for (const args of [[''], ['api', 'release']]) {
    const result = spawnSync(process.execPath, [entry, ...args], { env, encoding: 'utf8' })
    assert.equal(result.status, 2)
    assert.match(result.stderr, /Expected one scope/)
  }
})

test('changed files map to affected components and compatible focused verification recommendations', () => {
  const result = recommendVerification([
    'docs/roadmap.md',
    'dsh-memory/index.js',
    'scripts/prompt-eval/registry.mjs',
    '.agents/skills/dsh-plugin-dev/scripts/verify.mjs',
    'dsh-memory/index.js',
  ])
  assert.deepEqual(result.components, ['memory', 'prompt-eval', 'helpers'])
  assert.deepEqual(result.focused, ['docs', 'memory', 'plan'])
  assert.deepEqual(result.commands, [
    'node --test .agents/skills/dsh-plugin-dev/scripts/*.test.mjs',
    'node --test scripts/prompt-eval/*.test.mjs',
  ])
  assert.equal(result.integration, 'api')
  assert.deepEqual(recommendVerification([]), { components: [], focused: [], commands: [], integration: 'api' })
})

test('roadmap inspection reports dependencies and delivered evidence consistency without authorizing work', () => {
  const roadmap = `## Current work and prerequisites
### Active context and prompt program
| Work | Status and dependencies | File ownership and minimum exit |
| --- | --- | --- |
| **CTX-P01** · Rules | **Delivered** | [Evidence](plugins/implementation.md#ctx-p01). |
| **CTX-P02** · Context | **Active after CTX-P01 and PROMPT-01** | Documentation. |
| **CTX-P03** · Missing evidence | **Delivered** | Source. |
## Next development batch
`
  const result = inspectRoadmap(roadmap)
  assert.deepEqual(result.work.map(row => row.id), ['CTX-P01', 'CTX-P02', 'CTX-P03'])
  assert.deepEqual(result.work[1].dependencies, [
    { id: 'CTX-P01', status: 'Delivered' },
    { id: 'PROMPT-01', status: 'not-in-current-table' },
  ])
  assert.equal(result.work[0].evidence, 'linked')
  assert.deepEqual(result.inconsistencies, ['CTX-P03: delivered row lacks implementation evidence'])
})

test('roadmap inspection parses VAL five-column rows alongside legacy Active and Waiting tables', () => {
  const roadmap = `## Current work and prerequisites
### Active real-world validation and evidence program
| Work | Priority and current status | Objective, existing implementation and reusable evidence | Authorized scope, dependencies and execution prerequisites | Acceptance |
| --- | --- | --- | --- | --- |
| **VAL-00** · Admission | P0 · **Delivered** | Baseline. | Lead docs only; [Evidence](plugins/implementation.md#val-00). | Plan passes. |
| **VAL-01** · Offline scope | P0 · **Delivered at disposable offline scope** | Agent check. | Depends on VAL-00. Scoped paths; [Evidence](plugins/implementation.md#val-01). | Offline pass. |
| **VAL-03** · Scoring HOLD | P1 · **Delivered at offline readiness scope; scoring HOLD** | Memory eval. | Depends on VAL-00. Frozen corpora. | Scorer refuses. |
| **VAL-06** · Tooling | P1 · **Active** | Tooling fixes. | Depends on integrated VAL-01–VAL-03 and VAL-05 findings. Limited paths. | Checks pass. |
### Active optimization program
| Work | Status and dependencies | File ownership and minimum exit |
| --- | --- | --- |
| **OPT-01** · Legacy | **Delivered** | Legacy scope. [Delivery evidence](plugins/implementation.md#opt-01). |
### Waiting for evidence or an owner decision
| Work | Status | Exact re-entry condition |
| --- | --- | --- |
| **CG-01** · Ledger | **HOLD / NO-GO now** | Gates. |
## Next development batch
`
  const result = inspectRoadmap(roadmap)
  assert.deepEqual(result.work.map(row => row.id), ['VAL-00', 'VAL-01', 'VAL-03', 'VAL-06', 'OPT-01', 'CG-01'])
  assert.deepEqual(result.work.map(row => row.status), [
    'Delivered',
    'Delivered at disposable offline scope',
    'Delivered at offline readiness scope; scoring HOLD',
    'Active',
    'Delivered',
    'HOLD / NO-GO now',
  ])
  assert.deepEqual(result.work[3].dependencies.map(dep => dep.id), ['VAL-01', 'VAL-02', 'VAL-03', 'VAL-05'])
  assert.deepEqual(result.work[3].dependencies.map(dep => dep.status), [
    'Delivered at disposable offline scope',
    'not-in-current-table',
    'Delivered at offline readiness scope; scoring HOLD',
    'not-in-current-table',
  ])
  assert.deepEqual(result.work[0].dependencies, [])
  assert.deepEqual(result.work.map(row => row.evidence), ['linked', 'linked', 'missing', 'not-required', 'linked', 'not-required'])
  assert.deepEqual(result.inconsistencies, ['VAL-03: delivered row lacks implementation evidence'])
})

test('focused memory suites include deterministic eval tests once without live inference scripts', () => {
  const evalDir = join(repoRoot, 'dsh-memory/eval')
  const expectedEval = readdirSync(evalDir).filter(name => name.endsWith('.test.mjs')).sort()
    .map(name => join('dsh-memory/eval', name))
  assert.ok(expectedEval.length > 0)

  const focused = collectTestSuites('memory', repoRoot).suites
  assert.deepEqual(focused.filter(path => path.startsWith('dsh-memory/eval/')), expectedEval)
  assert.ok(focused.includes('dsh-memory/test-memory-policy.mjs'))
  assert.ok(focused.some(path => path.startsWith('dsh-memory/test/') && path.endsWith('.test.js')))
  assert.equal(focused.some(path => path.startsWith('dsh-context/')), false)
  assert.equal(new Set(focused).size, focused.length)

  for (const mode of ['all', 'api']) {
    const full = collectTestSuites(mode, repoRoot).suites
    assert.equal(new Set(full).size, full.length)
    assert.deepEqual(full.filter(path => path.startsWith('dsh-memory/eval/')), expectedEval)
  }
  assert.deepEqual(collectTestSuites('context', repoRoot).suites.filter(path => path.startsWith('dsh-memory/')), [])
})

test('inspection keeps evidence unverified and distinguishes recommendations from acceptance', () => {
  const report = createInspection({ revision: 'abc', changedFiles: ['dsh-context/index.js'], roadmap: '## Current work and prerequisites\n' })
  assert.equal(report.evidence.status, 'unverified')
  assert.deepEqual(report.evidence.affected, ['context'])
  assert.match(report.evidence.reason, /Changed inputs/)
  assert.match(report.evidence.note, /do not create authorization|replace mandatory acceptance/)
  assert.deepEqual(report.focused, ['context'])
  assert.equal(report.integration, 'api')
  assert.match(report.roadmap.inconsistencies[0], /no inspectable rows/)
})

test('inspect scope emits bounded JSON with current task, dependency and unverified evidence status', () => {
  const entry = fileURLToPath(new URL('./verify.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [entry, 'inspect'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.match(report.revision, /^[a-f0-9]{40}$/)
  assert.equal(report.integration, 'api')
  assert.equal(report.evidence.status, 'unverified')
  assert.ok(report.roadmap.work.some(row => row.id === 'CTX-P06'))
  assert.equal(report.roadmap.work.some(row => row.id === 'AGENT-02C'), false)
  assert.equal(SCOPES.includes('inspect'), true)
})
