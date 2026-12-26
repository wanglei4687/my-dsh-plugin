import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canReuseIntegrationEvidence, classifyChildResult, collectChangedFiles, collectTestSuites, createInspection, DEFAULT_TIMEOUT_MS, inspectRoadmap, parseArguments, parseTimeoutMs, recommendVerification, SCOPES, selectedVerification, SOURCE_PLUGINS } from './verify.mjs'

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

test('agent provider and agent graph have focused scopes and join full source suites', () => {
  assert.equal(SCOPES.includes('agent-provider'), true)
  assert.equal(SCOPES.includes('agent-graph'), true)
  assert.deepEqual(SOURCE_PLUGINS, ['memory', 'context', 'routing', 'observability', 'agent-provider', 'agent-graph'])
})

test('the default and explicit API scopes reach verifier configuration', () => {
  const entry = fileURLToPath(new URL('./verify.mjs', import.meta.url))
  const env = { ...process.env, DSH_VERIFY_TIMEOUT_MS: 'invalid' }
  for (const args of [[], ['api'], ['agent-provider'], ['all'], ['release'], ['smoke'], ['fast'], ['affected'], ['prompt'], ['helpers']]) {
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
    'node .agents/skills/dsh-plugin-dev/scripts/verify.mjs helpers',
    'node .agents/skills/dsh-plugin-dev/scripts/verify.mjs prompt',
  ])
  assert.equal(result.integration, 'affected')
  assert.equal(recommendVerification([]).integration, null)
  assert.match(recommendVerification([]).reason, /no changed files/)
})

test('fast selection covers one component without unrelated plugin suites', () => {
  const result = recommendVerification(['dsh-memory/search-service.mjs'])
  assert.deepEqual(result.components, ['memory'])
  assert.deepEqual(result.focused, ['memory'])
  assert.equal(result.integration, 'fast')
  assert.equal(result.requiresSdk, false)
})

test('cross-component and routing changes escalate to affected integration', () => {
  const cross = recommendVerification(['dsh-memory/index.js', 'dsh-context/planner.js'])
  assert.equal(cross.integration, 'affected')
  assert.deepEqual(cross.affectedComponents, ['memory', 'context'])
  const routing = recommendVerification(['dsh-model-routing/policy.js'])
  assert.equal(routing.integration, 'affected')
  assert.deepEqual(routing.affectedComponents, ['routing'])
})

test('documentation and Skill changes select documentation without plugin suites', () => {
  for (const files of [['README.md'], ['docs/development.md'], ['.agents/skills/dsh-plugin-dev/SKILL.md']]) {
    const result = recommendVerification(files)
    assert.equal(result.integration, 'fast')
    assert.deepEqual(result.components, [])
    assert.deepEqual(result.focused, ['docs'])
  }
  const plan = recommendVerification(['docs/roadmap.md'])
  assert.deepEqual(plan.focused, ['docs', 'plan'])
})

test('helper and Prompt evaluation changes select their focused suites', () => {
  const helpers = recommendVerification(['.agents/skills/dsh-plugin-dev/scripts/verify.mjs'])
  assert.equal(helpers.integration, 'fast')
  assert.deepEqual(helpers.components, ['helpers'])
  assert.deepEqual(helpers.commands, ['node .agents/skills/dsh-plugin-dev/scripts/verify.mjs helpers'])
  const prompt = recommendVerification(['scripts/prompt-eval/registry.mjs'])
  assert.equal(prompt.integration, 'fast')
  assert.deepEqual(prompt.components, ['prompt-eval'])
  assert.deepEqual(prompt.commands, ['node .agents/skills/dsh-plugin-dev/scripts/verify.mjs prompt'])
})

test('shared contracts include direct consumers and Host SDK verification', () => {
  const shared = recommendVerification(['platform-contracts/src/scope.mjs'])
  assert.equal(shared.integration, 'affected')
  assert.deepEqual(shared.affectedComponents, [
    'memory', 'context', 'routing', 'observability', 'agent-provider', 'agent-graph', 'airtable', 'model-provider', 'platform-contracts',
  ])
  assert.equal(shared.requiresSdk, true)
  const observability = recommendVerification(['dsh-observability/capture-trace.js'])
  assert.equal(observability.integration, 'fast')
  assert.deepEqual(observability.affectedComponents, ['context', 'routing', 'observability', 'agent-graph'])
  assert.equal(recommendVerification(['dsh-memory/storage-sqlite.js']).integration, 'affected')
  assert.equal(recommendVerification(['dsh-memory/package.json']).integration, 'affected')
  const toolContract = recommendVerification(['dsh-airtable/cordis.patch.yml'])
  assert.equal(toolContract.integration, 'affected')
  assert.equal(toolContract.requiresSdk, true)
})

test('unknown paths conservatively require comprehensive API verification', () => {
  const result = recommendVerification(['unowned/artifact.txt'])
  assert.equal(result.integration, 'api')
  assert.deepEqual(result.unknownPaths, ['unowned/artifact.txt'])
  assert.match(result.reason, /unknown paths/)
})

test('a clean committed range includes renamed and deleted paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-verify-git-'))
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  try {
    git('init', '--quiet')
    git('config', 'user.name', 'Verification Fixture')
    git('config', 'user.email', 'verification@example.invalid')
    writeFileSync(join(root, 'README.md'), '# Before\n')
    writeFileSync(join(root, 'obsolete.js'), '// remove\n')
    git('add', 'README.md', 'obsolete.js')
    git('commit', '--quiet', '-m', 'base')
    const base = git('rev-parse', 'HEAD')
    renameSync(join(root, 'README.md'), join(root, 'GUIDE.md'))
    unlinkSync(join(root, 'obsolete.js'))
    git('add', '--all')
    git('commit', '--quiet', '-m', 'current')
    assert.equal(git('status', '--porcelain'), '')
    const changed = collectChangedFiles(root, { base })
    assert.equal(changed.base, base)
    assert.deepEqual(changed.files, ['GUIDE.md', 'README.md', 'obsolete.js'])
    writeFileSync(join(root, 'GUIDE.md'), '# Working tree\n')
    writeFileSync(join(root, 'staged.txt'), 'staged\n')
    writeFileSync(join(root, 'untracked.txt'), 'untracked\n')
    git('add', 'staged.txt')
    assert.deepEqual(collectChangedFiles(root).files, ['GUIDE.md', 'staged.txt', 'untracked.txt'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('clean selection requires an explicit scope and argument parsing remains compatible', () => {
  assert.throws(() => selectedVerification({ mode: 'fast', components: [], tests: [] }, [], repoRoot), /No changed files/)
  assert.deepEqual(parseArguments([]), { mode: 'api', base: null, components: [], tests: [] })
  assert.deepEqual(parseArguments(['api']), { mode: 'api', base: null, components: [], tests: [] })
  assert.deepEqual(parseArguments(['affected', '--base', 'HEAD~1', '--component', 'memory,docs', '--test', 'dsh-memory/test/search-service.test.js']), {
    mode: 'affected', base: 'HEAD~1', components: ['memory', 'docs'], tests: ['dsh-memory/test/search-service.test.js'],
  })
  assert.deepEqual(parseArguments(['smoke', '--test', 'dsh-memory/test/search-service.test.js']), {
    mode: 'smoke', base: null, components: [], tests: ['dsh-memory/test/search-service.test.js'],
  })
  assert.throws(() => parseArguments(['api', '--base', 'HEAD~1']), /--base is available/)
  assert.throws(() => parseArguments(['fast', '--unknown']), /Expected one scope/)
  const affected = selectedVerification({ mode: 'affected', components: ['agent-provider'], tests: [] }, [], repoRoot)
  assert.deepEqual(affected.components, ['routing', 'agent-provider', 'agent-graph'])
  const routing = selectedVerification({ mode: 'fast', components: ['routing'], tests: [] }, [], repoRoot)
  assert.equal(routing.effectiveMode, 'affected')
  const automatic = selectedVerification({ mode: 'affected', components: [], tests: [] }, ['dsh-observability/capture-trace.js'], repoRoot)
  assert.deepEqual(automatic.components, ['context', 'routing', 'observability', 'agent-graph'])
  const shared = selectedVerification({ mode: 'fast', components: [], tests: [] }, ['platform-contracts/src/scope.mjs'], repoRoot)
  assert.equal(shared.effectiveMode, 'affected')
  assert.equal(shared.sdk, true)
  const docs = selectedVerification({ mode: 'fast', components: [], tests: [] }, ['README.md'], repoRoot)
  assert.deepEqual(docs.components, [])
  assert.equal(docs.docs, true)
})

test('smoke selects only representative primary-flow tests and applicable documentation checks', () => {
  const testPath = 'dsh-memory/test/search-service.test.js'
  const selected = selectedVerification({ mode: 'smoke', components: [], tests: [testPath] }, ['dsh-memory/search-service.mjs'], repoRoot)
  assert.equal(selected.effectiveMode, 'smoke')
  assert.deepEqual(selected.components, [])
  assert.deepEqual(selected.tests, [testPath])
  assert.equal(selected.docs, false)
  assert.equal(selected.sdk, false)

  const docs = selectedVerification({ mode: 'smoke', components: [], tests: [] }, ['docs/development.md'], repoRoot)
  assert.equal(docs.effectiveMode, 'smoke')
  assert.equal(docs.docs, true)
  assert.equal(docs.plan, false)
  assert.throws(() => selectedVerification({ mode: 'smoke', components: [], tests: [] }, ['dsh-memory/search-service.mjs'], repoRoot), /representative --test/)
  assert.throws(() => selectedVerification({ mode: 'smoke', components: ['memory'], tests: [testPath] }, [], repoRoot), /use fast --component/)
})

test('smoke preserves risk escalation and comprehensive gates', () => {
  const testPath = 'dsh-memory/test/search-service.test.js'
  const affected = selectedVerification({ mode: 'smoke', components: [], tests: [testPath] }, ['dsh-memory/storage-sqlite.js'], repoRoot)
  assert.equal(affected.effectiveMode, 'affected')
  assert.deepEqual(affected.components, ['memory'])
  assert.deepEqual(affected.tests, [testPath])

  const shared = selectedVerification({ mode: 'smoke', components: [], tests: [testPath] }, ['platform-contracts/src/scope.mjs'], repoRoot)
  assert.equal(shared.effectiveMode, 'affected')
  assert.equal(shared.sdk, true)
  const api = selectedVerification({ mode: 'smoke', components: [], tests: [testPath] }, ['unowned/artifact.txt'], repoRoot)
  assert.equal(api.effectiveMode, 'api')
})

test('prompt and development policies preserve admission, adaptive Agents and independent maturity evidence', () => {
  const prompt = readFileSync(join(repoRoot, '.agents/skills/dsh-dev-prompt/SKILL.md'), 'utf8')
  assert.match(prompt, /Active roadmap admission/)
  assert.match(prompt, /available native Agent types/)
  assert.match(prompt, /Smoke, Fast, Affected Integration or Full/)
  assert.match(prompt, /functional maturity/)
  assert.match(prompt, /use Chinese by default/)
  assert.match(prompt, /Never reduce an explicit task gate/)

  const development = readFileSync(join(repoRoot, 'docs/development.md'), 'utf8')
  assert.match(development, /\*\*A — Rapid Development\*\*/)
  assert.match(development, /\*\*B — Balanced Development\*\*/)
  assert.match(development, /\*\*C — Release Hardening\*\*/)
  assert.match(development, /L1 — Functional/)
  assert.match(development, /L4 — Optimized/)
  assert.match(development, /PASS/)
  assert.match(development, /FAIL/)
})

test('integration evidence reuse requires equivalent content, inputs, environment and complete evidence', () => {
  const valid = {
    cleanFastForward: true,
    contentEquivalent: true,
    inputsUnchanged: true,
    environmentApplicable: true,
    evidenceComplete: true,
    taskRequiresFresh: false,
  }
  assert.equal(canReuseIntegrationEvidence(valid), true)
  for (const key of Object.keys(valid)) {
    assert.equal(canReuseIntegrationEvidence({ ...valid, [key]: !valid[key] }), false, key)
  }
})

test('roadmap inspection reports dependencies and delivered evidence consistency without authorizing work', () => {
  const roadmap = `## Current work and prerequisites
### Active feature-first development policy
| Work | Status and dependencies | File ownership and minimum exit |
| --- | --- | --- |
| **DEV-FAST-01** · Policy | **Active** | Development policy and verifier. |
### Active context and prompt program
| Work | Status and dependencies | File ownership and minimum exit |
| --- | --- | --- |
| **CTX-P01** · Rules | **Delivered** | [Evidence](plugins/implementation.md#ctx-p01). |
| **CTX-P02** · Context | **Active after CTX-P01 and PROMPT-01** | Documentation. |
| **CTX-P03** · Missing evidence | **Delivered** | Source. |
## Next development batch
`
  const result = inspectRoadmap(roadmap)
  assert.deepEqual(result.work.map(row => row.id), ['DEV-FAST-01', 'CTX-P01', 'CTX-P02', 'CTX-P03'])
  assert.deepEqual(result.work[2].dependencies, [
    { id: 'CTX-P01', status: 'Delivered' },
    { id: 'PROMPT-01', status: 'not-in-current-table' },
  ])
  assert.equal(result.work[1].evidence, 'linked')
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

  for (const mode of ['all', 'api', 'release']) {
    const full = collectTestSuites(mode, repoRoot).suites
    assert.equal(new Set(full).size, full.length)
    assert.deepEqual(full.filter(path => path.startsWith('dsh-memory/eval/')), expectedEval)
  }
  assert.deepEqual(collectTestSuites('release', repoRoot).suites, collectTestSuites('api', repoRoot).suites)
  assert.deepEqual(collectTestSuites('context', repoRoot).suites.filter(path => path.startsWith('dsh-memory/')), [])
  assert.ok(collectTestSuites('prompt', repoRoot).suites.every(path => path.startsWith('scripts/prompt-eval/')))
  assert.deepEqual(collectTestSuites('prompt-eval', repoRoot).suites, collectTestSuites('prompt', repoRoot).suites)
  assert.ok(collectTestSuites('helpers', repoRoot).suites.includes('.agents/skills/dsh-plugin-dev/scripts/verify.test.mjs'))
})

test('inspection keeps evidence unverified and distinguishes recommendations from acceptance', () => {
  const report = createInspection({ revision: 'abc', changedFiles: ['dsh-context/index.js'], roadmap: '## Current work and prerequisites\n' })
  assert.equal(report.evidence.status, 'unverified')
  assert.deepEqual(report.evidence.affected, ['context'])
  assert.match(report.evidence.reason, /Changed inputs/)
  assert.match(report.evidence.note, /do not create authorization|replace mandatory acceptance/)
  assert.deepEqual(report.focused, ['context'])
  assert.equal(report.integration, 'fast')
  assert.match(report.roadmap.inconsistencies[0], /no inspectable rows/)
})

test('inspect scope emits bounded JSON with current task, dependency and unverified evidence status', () => {
  const entry = fileURLToPath(new URL('./verify.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [entry, 'inspect'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.match(report.revision, /^[a-f0-9]{40}$/)
  assert.equal(report.integration, recommendVerification(collectChangedFiles(process.cwd()).files).integration)
  assert.equal(report.evidence.status, 'unverified')
  assert.ok(report.roadmap.work.some(row => row.id === 'CTX-P06'))
  assert.equal(report.roadmap.work.some(row => row.id === 'AGENT-02C'), false)
  assert.equal(SCOPES.includes('inspect'), true)
})

test('unavailable SDK remains visible and fails the requested scope', () => {
  const entry = fileURLToPath(new URL('./verify.mjs', import.meta.url))
  const missing = join(tmpdir(), 'dsh-verify-missing-sdk')
  const result = spawnSync(process.execPath, [entry, 'sdk'], {
    env: { ...process.env, DSH_APP: missing }, encoding: 'utf8',
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /UNAVAILABLE installed SDK/)
  assert.match(result.stdout, /Unavailable: Installed SDK/)
  assert.match(result.stdout, /Skipped checks: Installed SDK probes/)
})

test('fast CLI compacts successful tests and preserves complete failures and exit status', () => {
  const temporaryRoot = join(repoRoot, '.dsh-tmp')
  mkdirSync(temporaryRoot, { recursive: true })
  const directory = mkdtempSync(join(temporaryRoot, 'verify-output-'))
  const file = join(directory, 'fixture.test.mjs')
  const entry = fileURLToPath(new URL('./verify.mjs', import.meta.url))
  const selection = relative(repoRoot, file)
  try {
    writeFileSync(file, `import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('compact passing example', () => assert.equal(1, 1))\n`)
    const passing = spawnSync(process.execPath, [entry, 'fast', '--test', selection], { encoding: 'utf8' })
    assert.equal(passing.status, 0, passing.stderr)
    assert.match(passing.stdout, /Tests: 1 total, 1 passed, 0 failed, 0 skipped, 0 unverified/)
    assert.match(passing.stdout, /Passed: fast/)
    assert.doesNotMatch(passing.stdout, /compact passing example/)

    const smoke = spawnSync(process.execPath, [entry, 'smoke', '--test', selection], { encoding: 'utf8' })
    assert.equal(smoke.status, 0, smoke.stderr)
    assert.match(smoke.stdout, /Tests: 1 total, 1 passed, 0 failed, 0 skipped, 0 unverified/)
    assert.match(smoke.stdout, /Passed: smoke/)
    assert.doesNotMatch(smoke.stdout, /compact passing example/)

    writeFileSync(file, `import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('visible failing example', () => assert.equal(1, 2))\n`)
    const failing = spawnSync(process.execPath, [entry, 'fast', '--test', selection], { encoding: 'utf8' })
    const output = failing.stdout + failing.stderr
    assert.equal(failing.status, 1)
    assert.match(output, /visible failing example/)
    assert.match(output, /AssertionError/)
    assert.match(output, /fixture\.test\.mjs/)
    assert.match(output, /Failed: Repository tests/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
