import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_SCOPE = 'api'
export const SCOPES = [
  DEFAULT_SCOPE,
  'smoke', 'fast', 'affected',
  'memory', 'context', 'routing', 'observability', 'airtable', 'model-provider', 'agent-provider', 'agent-graph',
  'docs', 'plan', 'prompt', 'helpers', 'all', 'sdk', 'release', 'inspect',
]
export const SOURCE_PLUGINS = Object.freeze([
  'memory', 'context', 'routing', 'observability', 'agent-provider', 'agent-graph',
])

const componentPaths = Object.freeze([
  ['dsh-memory/', 'memory'],
  ['dsh-context/', 'context'],
  ['dsh-model-routing/', 'routing'],
  ['dsh-observability/', 'observability'],
  ['dsh-agent-provider/', 'agent-provider'],
  ['dsh-agent-graph/', 'agent-graph'],
  ['dsh-airtable/', 'airtable'],
  ['dsh-model-provider/', 'model-provider'],
  ['scripts/prompt-eval/', 'prompt-eval'],
  ['platform-contracts/', 'platform-contracts'],
  ['experiments/e1/', 'e1'],
  ['.agents/skills/dsh-plugin-dev/scripts/', 'helpers'],
])

const allComponents = Object.freeze([
  ...SOURCE_PLUGINS, 'airtable', 'model-provider', 'prompt-eval', 'platform-contracts', 'e1', 'helpers',
])
const selectableComponents = new Set([...allComponents, 'prompt', 'docs', 'plan'])
const directDependents = Object.freeze({
  observability: ['context', 'routing', 'agent-graph'],
  'agent-provider': ['routing', 'agent-graph'],
  'platform-contracts': [...SOURCE_PLUGINS, 'airtable', 'model-provider'],
})

function isHelperPath(path) {
  return path.startsWith('.agents/skills/dsh-plugin-dev/scripts/') ||
    (path.startsWith('scripts/') && !path.startsWith('scripts/prompt-eval/') &&
      !path.startsWith('scripts/acceptance/') && path !== 'scripts/release-matrix.mjs')
}

function isAffectedPath(path) {
  return path.startsWith('dsh-model-routing/') ||
    path.startsWith('platform-contracts/') ||
    /(?:^|\/)(?:contracts?|migrations?)(?:\/|\.)/.test(path) ||
    /(?:^|\/)(?:database|storage-sqlite|writer|writer-worker|migrate-[^/]+)\.(?:js|mjs)$/.test(path) ||
    /(?:^|\/)(?:package\.json|cordis\.patch\.yml)$/.test(path) ||
    /(?:^|\/)(?:tools|direct-tools)\.js$/.test(path) ||
    /(?:auth|authoriz|permission|credential|security)/i.test(path)
}

function needsSdk(path) {
  return path.startsWith('platform-contracts/') ||
    /(?:^|\/)contracts?\//.test(path) ||
    /(?:^|\/)(?:cordis\.patch\.yml|tools\.js|direct-tools\.js)$/.test(path)
}

function expandDependents(components) {
  const expanded = new Set(components)
  for (const component of components) {
    for (const dependent of directDependents[component] ?? []) expanded.add(dependent)
  }
  return allComponents.filter(component => expanded.has(component))
}

export function recommendVerification(files) {
  const paths = [...new Set(files)].sort()
  const components = componentPaths.filter(([prefix]) => paths.some(path => path.startsWith(prefix)))
    .map(([, component]) => component)
  for (const path of paths) {
    if (isHelperPath(path) && !components.includes('helpers')) components.push('helpers')
  }
  const recognized = new Set(componentPaths.flatMap(([prefix]) =>
    paths.filter(path => path.startsWith(prefix))))
  const unknownPaths = paths.filter(path => {
    if (recognized.has(path) || isHelperPath(path)) return false
    return !(path === 'AGENTS.md' || path === 'README.md' || path === 'LICENSE' ||
      path.endsWith('.md') || path.startsWith('docs/') || path.startsWith('examples/') ||
      path.startsWith('.agents/skills/') || path === '.gitignore')
  })
  const affectedComponents = expandDependents(components)
  const runtimeComponents = components.filter(component => !['helpers', 'e1'].includes(component))
  const crossComponent = runtimeComponents.length > 1
  const shared = components.includes('platform-contracts')
  const affected = crossComponent || shared || paths.some(isAffectedPath)
  const integration = !paths.length ? null : unknownPaths.length ? 'api' : affected ? 'affected' : 'fast'
  const selected = integration === 'affected' ? affectedComponents : components
  const focused = new Set(selected.filter(component => !['prompt-eval', 'helpers'].includes(component)))
  if (paths.some(path => path === 'AGENTS.md' || path === 'README.md' || path.endsWith('.md') ||
      path.startsWith('docs/') || path.startsWith('examples/') || path.startsWith('.agents/skills/'))) {
    focused.add('docs')
  }
  if (paths.some(path => ['docs/roadmap.md', 'docs/plugins/implementation.md',
    'docs/plugins/prompt-optimization-development-plan.md'].includes(path))) focused.add('plan')
  const commands = []
  if (components.includes('helpers')) commands.push('node .agents/skills/dsh-plugin-dev/scripts/verify.mjs helpers')
  if (components.includes('prompt-eval')) commands.push('node .agents/skills/dsh-plugin-dev/scripts/verify.mjs prompt')
  const reasons = []
  if (unknownPaths.length) reasons.push('unknown paths require the comprehensive API scope')
  if (crossComponent) reasons.push('cross-component changes require affected integration')
  if (shared) reasons.push('shared contracts require all direct consumers')
  if (!affected && components.includes('routing')) reasons.push('routing changes require affected integration')
  if (!paths.length) reasons.push('no changed files; select a base revision or explicit component/test scope')
  return {
    components,
    affectedComponents,
    focused: [...focused].sort(),
    commands,
    integration,
    unknownPaths,
    requiresSdk: integration === 'affected' && paths.some(needsSdk),
    reason: reasons.join('; ') || (integration === 'affected' ? 'risk-sensitive paths require affected integration' : 'focused changes use fast verification'),
  }
}

export function canReuseIntegrationEvidence({
  cleanFastForward = false,
  contentEquivalent = false,
  inputsUnchanged = false,
  environmentApplicable = false,
  evidenceComplete = false,
  taskRequiresFresh = false,
} = {}) {
  return cleanFastForward && contentEquivalent && inputsUnchanged && environmentApplicable &&
    evidenceComplete && !taskRequiresFresh
}

function extractDependencyIds(text) {
  const expanded = text.replace(/\b([A-Z]{2,})-(\d+)[–—](?:([A-Z]{2,})-)?(\d+)\b/g,
    (match, prefix, start, endPrefix, end) => {
      if (endPrefix && endPrefix !== prefix) return match
      const from = Number(start)
      const to = Number(end)
      if (to < from || to - from > 50) return match
      const width = start.length
      const ids = []
      for (let value = from; value <= to; value++) {
        ids.push(`${prefix}-${String(value).padStart(width, '0')}`)
      }
      return ids.join(' ')
    })
  return [...new Set([...expanded.matchAll(/\b[A-Z]{2,}(?:-[A-Z0-9]+)+\b/g)].map(row => row[0]))]
}

export function inspectRoadmap(markdown) {
  const section = [
    '### Active Agent Graph delivery program\n',
    '### Active feature-first development policy\n',
    '### Active testing optimization program\n',
    '### Active real-world validation and evidence program\n',
    '### Active optimization program\n',
    '### Active context and prompt program\n',
    '### Waiting for evidence or an owner decision\n',
  ].map(heading => markdown.split(heading)[1]?.split('\n### ')[0] ?? '').join('\n')
  const work = []
  const inconsistencies = []
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim())
    if (cells.length !== 3 && cells.length !== 5) continue
    const workMatch = cells[0].match(/^\*\*([A-Z][A-Z0-9-]+)\*\* · (.+)$/)
    if (!workMatch) continue
    const [, id, title] = workMatch
    const rawStatus = cells[1]
    const ownership = cells[cells.length === 5 ? 3 : 2]
    const status = rawStatus.replaceAll('**', '').replace(/^P\d+\s*·\s*/, '').trim()
    const delivered = /^(Delivered|Accepted)\b/.test(status)
    const hasEvidence = /plugins\/implementation\.md#/.test(ownership)
    if (delivered && !hasEvidence) inconsistencies.push(`${id}: delivered row lacks implementation evidence`)
    const dependencySources = []
    if (status.includes(' after ')) dependencySources.push(status)
    if (cells.length === 5) {
      for (const dep of ownership.matchAll(/\bDepends on\b([^.]*)/gi)) dependencySources.push(dep[1])
    }
    const dependencies = [...new Set(dependencySources.flatMap(extractDependencyIds))].filter(dep => dep !== id)
    work.push({ id, title: title.trim(), status, dependencies, evidence: hasEvidence ? 'linked' : delivered ? 'missing' : 'not-required' })
  }
  const byId = new Map(work.map(row => [row.id, row]))
  for (const row of work) {
    row.dependencies = row.dependencies.map(id => ({ id, status: byId.get(id)?.status ?? 'not-in-current-table' }))
  }
  if (!work.length) inconsistencies.push('Current work table contains no inspectable rows')
  return { work, inconsistencies }
}

export function createInspection({ revision, changedFiles, roadmap, base = null }) {
  const verification = recommendVerification(changedFiles)
  return {
    revision,
    base,
    changedFiles: [...new Set(changedFiles)].sort(),
    ...verification,
    roadmap: inspectRoadmap(roadmap),
    evidence: {
      status: 'unverified',
      affected: verification.affectedComponents,
      reason: changedFiles.length ? 'Changed inputs require the recommended focused and integration checks' : 'A clean tree does not establish verification; select a task base, commit range or explicit scope',
      note: 'Recommendations do not create authorization, waive task-specific acceptance or replace mandatory gates',
    },
  }
}

function gitOutput(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  const outcome = classifyChildResult(result)
  if (outcome.kind !== 'passed') {
    const detail = (result.stderr ?? '').trim()
    throw Error(`git ${args.join(' ')}: ${detail || outcome.message}`)
  }
  return result.stdout.trim()
}

function gitLines(root, args) {
  const output = gitOutput(root, args)
  return output ? output.split('\n') : []
}

export function collectChangedFiles(root, { base } = {}) {
  let resolvedBase = null
  const committed = []
  if (base) {
    resolvedBase = gitOutput(root, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`])
    const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', resolvedBase, 'HEAD'], { cwd: root })
    if (ancestor.error) throw Error(`git merge-base: ${ancestor.error.message}`)
    if (ancestor.status !== 0) throw Error(`Verification base is not an ancestor of HEAD: ${base}`)
    committed.push(...gitLines(root, ['diff', '--name-only', '--no-renames', resolvedBase, 'HEAD']))
  }
  const changed = [
    ...committed,
    ...gitLines(root, ['diff', '--name-only', '--no-renames', 'HEAD']),
    ...gitLines(root, ['ls-files', '--others', '--exclude-standard']),
  ]
  return { base: resolvedBase, files: [...new Set(changed.filter(Boolean))].sort() }
}

function collectInspection(root, options = {}) {
  const changed = collectChangedFiles(root, options)
  return createInspection({
    revision: gitOutput(root, ['rev-parse', 'HEAD']), base: changed.base, changedFiles: changed.files,
    roadmap: readFileSync(join(root, 'docs/roadmap.md'), 'utf8'),
  })
}

export function parseTimeoutMs(env = process.env) {
  const raw = env.DSH_VERIFY_TIMEOUT_MS
  if (raw === undefined || raw.trim() === '') return DEFAULT_TIMEOUT_MS
  const text = raw.trim()
  if (!/^\d+$/.test(text)) {
    throw Error('DSH_VERIFY_TIMEOUT_MS must be a positive integer number of milliseconds')
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw Error('DSH_VERIFY_TIMEOUT_MS must be a positive integer number of milliseconds')
  }
  return value
}

export function classifyChildResult(child, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (child.error) {
    const timedOut = child.error.code === 'ETIMEDOUT' || /timed? out/i.test(child.error.message ?? '')
    if (timedOut) return { kind: 'timeout', message: 'timed out after ' + timeoutMs + ' ms' }
    return { kind: 'unavailable', message: child.error.message ?? String(child.error) }
  }
  if (child.signal) return { kind: 'failed', message: 'terminated by ' + child.signal }
  if (child.status !== 0) {
    return { kind: 'failed', message: child.status === null ? 'no exit status' : 'exit ' + child.status }
  }
  return { kind: 'passed', message: '' }
}

function testCount(output, name) {
  const prefix = `ℹ ${name} `
  return output.split('\n').filter(row => row.startsWith(prefix))
    .reduce((total, row) => total + Number(row.slice(prefix.length).trim()), 0)
}

function createRunner(timeoutMs) {
  const state = {
    failures: [], skipped: [], unverified: [], suites: [],
    tests: { total: 0, passed: 0, failed: 0, skipped: 0, unverified: 0 },
    durationMs: 0,
  }

  function run(label, bin, args, env = process.env, options = {}) {
    const started = Date.now()
    const childEnv = { ...env }
    delete childEnv.NODE_TEST_CONTEXT
    const child = spawnSync(bin, args, {
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
      timeout: timeoutMs,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    const durationMs = Date.now() - started
    state.durationMs += durationMs
    const outcome = classifyChildResult(child, timeoutMs)
    const stdout = typeof child.stdout === 'string' ? child.stdout : ''
    const stderr = typeof child.stderr === 'string' ? child.stderr : ''
    if (options.test) {
      const report = stdout + '\n' + stderr
      state.suites.push(...(options.suites ?? [label]))
      state.tests.total += testCount(report, 'tests')
      state.tests.passed += testCount(report, 'pass')
      state.tests.failed += testCount(report, 'fail') + testCount(report, 'cancelled')
      state.tests.skipped += testCount(report, 'skipped') + testCount(report, 'todo')
    }
    if (outcome.kind !== 'passed') {
      if (stdout) process.stdout.write(stdout)
      if (stderr) process.stderr.write(stderr)
    }
    if (outcome.kind === 'timeout') {
      const message = 'TIMEOUT ' + label + ': ' + outcome.message
      console.error(message)
      state.failures.push({ label, kind: 'timeout', message: outcome.message })
    } else if (outcome.kind === 'failed') {
      const message = 'FAILED ' + label + ': ' + outcome.message
      console.error(message)
      state.failures.push({ label, kind: 'failed', message: outcome.message })
    } else if (outcome.kind === 'unavailable') {
      const message = 'UNAVAILABLE ' + label + ': ' + outcome.message
      console.error(message)
      state.failures.push({ label, kind: 'unavailable', message: outcome.message })
    } else {
      console.log(`OK ${label} (${(durationMs / 1000).toFixed(3)}s)`)
      if (stdout.includes('Passed with unverified references')) {
        const match = stdout.match(/Passed with unverified references: (\d+)/)
        const count = match ? Number(match[1]) : null
        state.unverified.push({ label, count })
      }
    }
    return outcome
  }

  return { run, state }
}

function printSummary(mode, state, requestedMode = mode) {
  const labels = kind => state.failures.filter(failure => failure.kind === kind)
    .map(failure => failure.label)
  const failed = labels('failed')
  const timedOut = labels('timeout')
  const unavailable = labels('unavailable')
  const unverified = state.unverified.map(entry =>
    entry.label + (entry.count === null ? '' : ' (' + entry.count + ' unverified references)'))
  console.log('\n--- Summary ---')
  console.log('Scope: ' + mode + (requestedMode === mode ? '' : ` (requested ${requestedMode})`))
  const displayedSuites = state.suites.slice(0, 8)
  const remainingSuites = state.suites.length - displayedSuites.length
  console.log('Selected suites: ' + (state.suites.length ? displayedSuites.join(', ') +
    (remainingSuites > 0 ? `, … ${remainingSuites} more` : '') : 'checks only'))
  console.log(`Tests: ${state.tests.total} total, ${state.tests.passed} passed, ${state.tests.failed} failed, ` +
    `${state.tests.skipped} skipped, ${state.tests.unverified} unverified`)
  console.log('Duration: ' + (state.durationMs / 1000).toFixed(3) + 's')
  console.log('Failed: ' + (failed.length ? failed.join(', ') : 'none'))
  console.log('Timed out: ' + (timedOut.length ? timedOut.join(', ') : 'none'))
  console.log('Unavailable: ' + (unavailable.length ? unavailable.join(', ') : 'none'))
  console.log('Skipped checks: ' + (state.skipped.length ? state.skipped.join(', ') : 'none'))
  console.log('Unverified checks: ' + (unverified.length ? unverified.join(', ') : 'none'))
  console.log('Live Host API evidence, optional GUI observations, and native E01-E18 cases are tracked separately.')
  if (state.failures.length) {
    process.exitCode = 1
  } else {
    console.log('Passed: ' + mode)
  }
}

export function collectTestSuites(mode, root = process.cwd()) {
  const plugins = SOURCE_PLUGINS
  const connectors = ['airtable', 'model-provider']
  const full = mode === 'all' || mode === DEFAULT_SCOPE || mode === 'release'
  const suites = []
  const skipped = []
  function tests(dir, pattern, required = true) {
    const directory = join(root, dir)
    if (!required && !existsSync(directory)) return
    const paths = readdirSync(directory).filter(name => pattern.test(name)).sort()
      .map(name => join(dir, name))
    if (!paths.length && required) throw Error('No tests in ' + dir)
    suites.push(...paths)
  }
  if (mode === 'prompt' || mode === 'prompt-eval') tests('scripts/prompt-eval', /\.test\.mjs$/)
  if (mode === 'helpers') {
    tests('.agents/skills/dsh-plugin-dev/scripts', /\.test\.mjs$/)
    tests('scripts', /\.test\.mjs$/)
  }
  if (mode === 'platform-contracts') tests('platform-contracts/test', /\.test\.mjs$/)
  if (mode === 'e1') {
    if (existsSync(join(root, 'experiments/e1/test'))) tests('experiments/e1/test', /\.test\.mjs$/)
    else skipped.push('E1 experiments (experiments/e1/test absent)')
  }
  for (const id of plugins) {
    if (!full && mode !== id) continue
    const dir = id === 'routing' ? 'dsh-model-routing' : 'dsh-' + id
    if (id === 'memory') {
      suites.push(dir + '/test-memory-policy.mjs')
      // Deterministic Memory evaluations only; live inference stays outside verify.mjs.
      tests('dsh-memory/eval', /\.test\.mjs$/)
    }
    tests(dir + '/test', /\.test\.js$/)
  }
  for (const id of connectors) {
    if (full || mode === id) suites.push('dsh-' + id + '/index.test.js')
  }
  if (full) {
    tests('platform-contracts/test', /\.test\.mjs$/)
    if (existsSync(join(root, 'experiments/e1/test'))) tests('experiments/e1/test', /\.test\.mjs$/)
    else skipped.push('E1 experiments (experiments/e1/test absent)')
  }
  return { suites: [...new Set(suites)], skipped }
}

export function parseArguments(argv) {
  const mode = argv.length ? argv[0] : DEFAULT_SCOPE
  if (!SCOPES.includes(mode)) throw Error('Expected one scope: ' + SCOPES.join(' | '))
  const options = { mode, base: null, components: [], tests: [] }
  for (let index = 1; index < argv.length; index++) {
    const flag = argv[index]
    if (!['--base', '--component', '--test'].includes(flag) || index + 1 >= argv.length) {
      throw Error('Expected one scope with optional --base <revision>, --component <id>, or --test <path>')
    }
    const value = argv[++index]
    if (flag === '--base') {
      if (options.base !== null) throw Error('--base may be supplied only once')
      options.base = value
    } else if (flag === '--component') {
      options.components.push(...value.split(',').filter(Boolean))
    } else {
      options.tests.push(value)
    }
  }
  if (options.base !== null && !['smoke', 'fast', 'affected', 'inspect'].includes(mode)) {
    throw Error('--base is available only for smoke, fast, affected, or inspect')
  }
  if ((options.components.length || options.tests.length) && !['smoke', 'fast', 'affected'].includes(mode)) {
    throw Error('--component and --test are available only for smoke, fast, or affected')
  }
  return options
}

function normalizeTest(root, path) {
  const absolute = resolve(root, path)
  const normalized = relative(root, absolute)
  if (!normalized || normalized.startsWith('..' + sep) || normalized === '..' || isAbsolute(normalized)) {
    throw Error('Explicit tests must be inside the repository: ' + path)
  }
  if (!/\.test\.(?:js|mjs)$/.test(normalized) || !existsSync(absolute) || !statSync(absolute).isFile()) {
    throw Error('Explicit test is not an existing .test.js or .test.mjs file: ' + path)
  }
  return normalized.split(sep).join('/')
}

export function selectedVerification(options, changed, root) {
  const explicit = options.components.length > 0 || options.tests.length > 0
  const recommendation = recommendVerification(changed)
  if (!explicit && !changed.length) {
    throw Error('No changed files; use --base <revision>, --component <id>, or --test <path>')
  }
  const components = options.components.map(component => component === 'prompt' ? 'prompt-eval' : component)
  for (const component of components) {
    if (!selectableComponents.has(component)) throw Error('Unknown component: ' + component)
  }
  const tests = options.tests.map(path => normalizeTest(root, path))
  if (options.mode === 'smoke') {
    if (components.some(component => !['docs', 'plan'].includes(component))) {
      throw Error('Smoke uses representative --test paths instead of runtime component suites; use fast --component for focused regression')
    }
    if (recommendation.integration === 'api') {
      return { effectiveMode: 'api', components: [], tests: [], docs: false, plan: false, sdk: false }
    }
    const docs = components.includes('docs') || components.includes('plan') || recommendation.focused.includes('docs')
    const plan = components.includes('plan') || recommendation.focused.includes('plan')
    if (recommendation.integration === 'affected') {
      return {
        effectiveMode: 'affected',
        components: recommendation.affectedComponents,
        tests,
        docs,
        plan,
        sdk: recommendation.requiresSdk,
      }
    }
    if (!tests.length && recommendation.components.length) {
      throw Error('Smoke requires a representative --test for code changes; use fast for component regression suites')
    }
    return { effectiveMode: 'smoke', components, tests, docs, plan, sdk: false }
  }
  if (explicit) {
    const effectiveMode = options.mode === 'fast' && components.some(component =>
      ['routing', 'platform-contracts'].includes(component)) ? 'affected' : options.mode
    const expanded = effectiveMode === 'affected' ? expandDependents(components) : components
    return {
      effectiveMode,
      components: expanded,
      tests,
      docs: expanded.includes('docs') || expanded.includes('plan'),
      plan: expanded.includes('plan'),
      sdk: effectiveMode === 'affected' && components.includes('platform-contracts'),
    }
  }
  const effectiveMode = recommendation.integration === 'api' ? 'api' :
    recommendation.integration === 'affected' ? 'affected' : options.mode
  const selectedComponents = effectiveMode === 'affected' ? recommendation.affectedComponents : recommendation.components
  return {
    effectiveMode,
    components: selectedComponents,
    tests,
    docs: recommendation.focused.includes('docs') || recommendation.focused.includes('plan'),
    plan: recommendation.focused.includes('plan'),
    sdk: effectiveMode === 'affected' && recommendation.requiresSdk,
  }
}

function main() {
  const root = resolve(import.meta.dirname, '../../../..')
  let options
  let timeoutMs
  try {
    options = parseArguments(process.argv.slice(2))
    timeoutMs = parseTimeoutMs(process.env)
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  process.chdir(root)
  let changed = { base: null, files: [] }
  if (['smoke', 'fast', 'affected', 'inspect'].includes(options.mode)) {
    try {
      changed = collectChangedFiles(root, options)
    } catch (error) {
      console.error('Unavailable change inspection: ' + error.message)
      process.exitCode = 1
      return
    }
  }
  if (options.mode === 'inspect') {
    try {
      console.log(JSON.stringify(createInspection({
        revision: gitOutput(root, ['rev-parse', 'HEAD']), base: changed.base, changedFiles: changed.files,
        roadmap: readFileSync(join(root, 'docs/roadmap.md'), 'utf8'),
      }), null, 2))
    } catch (error) {
      console.error('Unavailable inspection: ' + error.message)
      process.exitCode = 1
    }
    return
  }
  const { run, state } = createRunner(timeoutMs)
  let mode = options.mode
  let selection = null
  if (mode === 'smoke' || mode === 'fast' || mode === 'affected') {
    try {
      selection = selectedVerification(options, changed.files, root)
      mode = selection.effectiveMode
    } catch (error) {
      console.error(error.message)
      process.exit(2)
    }
  }
  const api = mode === DEFAULT_SCOPE || mode === 'release'
  let suites = []
  let skipped = []
  if (selection && mode !== 'api') {
    for (const component of selection.components) {
      const collected = collectTestSuites(component, root)
      suites.push(...collected.suites)
      skipped.push(...collected.skipped)
    }
    suites.push(...selection.tests)
    suites = [...new Set(suites)]
  } else {
    ;({ suites, skipped } = collectTestSuites(mode, root))
  }
  for (const entry of skipped) {
    console.warn('SKIP E1: experiments/e1/test absent')
    state.skipped.push(entry)
  }
  if (suites.length) {
    const env = { ...process.env }
    delete env.DSH_ISOLATED_PLUGIN
    run('Repository tests', process.execPath, ['--test', '--test-reporter=spec', ...suites], env, { test: true, suites })
  }
  if (mode === 'docs' || mode === 'plan' || api || selection?.docs) {
    run('Documentation', process.execPath, [join(import.meta.dirname, 'check-docs.mjs')], process.env)
  }
  if (mode === 'plan' || api || selection?.plan) {
    run('Plan', process.execPath, [join(import.meta.dirname, 'check-plan.mjs')], process.env)
  }
  if (mode === 'release') {
    run('Isolated packages', process.execPath, ['scripts/release-matrix.mjs'], process.env,
      { test: true, suites: ['isolated plugin packages'] })
  }
  if (mode === 'sdk' || api || selection?.sdk) {
    const app = resolve(process.env.DSH_APP || '/Applications/DeepSeek Harness.app')
    const electron = join(app, 'Contents/MacOS/DeepSeek Harness')
    const env = { ...process.env, DSH_APP: app }
    delete env.ELECTRON_RUN_AS_NODE
    if (!existsSync(electron)) {
      const message = 'Electron executable missing: ' + electron
      console.error('UNAVAILABLE installed SDK: ' + message)
      state.failures.push({ label: 'Installed SDK', kind: 'unavailable', message })
      state.skipped.push('Installed SDK probes')
    } else {
      run('Host package compatibility', process.execPath,
        ['--test', '--test-reporter=spec', 'scripts/desktop-compatibility.test.mjs'], env,
        { test: true, suites: ['scripts/desktop-compatibility.test.mjs'] })
      const probes = [
        ['Installed SDK validators', join(import.meta.dirname, 'sdk-smoke.mjs'), app],
        ['Context tools', 'dsh-context/test/sdk.mjs'],
        ['Context persistence', 'dsh-context/test/persistence.mjs'],
        ['Memory approval', 'dsh-memory/test/approval-sdk.mjs'],
        ['Observability SDK', 'dsh-observability/test/desktop-smoke.mjs'],
      ]
      for (const [label, ...args] of probes) {
        run(label, electron, args, { ...env, ELECTRON_RUN_AS_NODE: '1' })
      }
    }
  }
  run('Working tree whitespace', 'git', ['diff', '--check'])
  run('Staged whitespace', 'git', ['diff', '--cached', '--check'])
  printSummary(mode, state, options.mode)
}

function isMain() {
  const entry = process.argv[1]
  return Boolean(entry) && resolve(entry) === fileURLToPath(import.meta.url)
}

if (isMain()) main()
