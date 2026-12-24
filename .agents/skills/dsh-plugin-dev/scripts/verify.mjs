import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_SCOPE = 'api'
export const SCOPES = [
  DEFAULT_SCOPE,
  'memory', 'context', 'routing', 'observability', 'airtable', 'model-provider', 'agent-provider',
  'docs', 'plan', 'all', 'sdk', 'release', 'inspect',
]
export const SOURCE_PLUGINS = Object.freeze([
  'memory', 'context', 'routing', 'observability', 'agent-provider',
])

const componentPaths = Object.freeze([
  ['dsh-memory/', 'memory'],
  ['dsh-context/', 'context'],
  ['dsh-model-routing/', 'routing'],
  ['dsh-observability/', 'observability'],
  ['dsh-agent-provider/', 'agent-provider'],
  ['dsh-airtable/', 'airtable'],
  ['dsh-model-provider/', 'model-provider'],
  ['scripts/prompt-eval/', 'prompt-eval'],
  ['.agents/skills/dsh-plugin-dev/scripts/', 'helpers'],
])

export function recommendVerification(files) {
  const paths = [...new Set(files)].sort()
  const components = componentPaths.filter(([prefix]) => paths.some(path => path.startsWith(prefix)))
    .map(([, component]) => component)
  const focused = new Set(components.filter(component => !['prompt-eval', 'helpers'].includes(component)))
  if (paths.some(path => path === 'AGENTS.md' || path.endsWith('.md') || path.startsWith('examples/'))) focused.add('docs')
  if (paths.some(path => ['docs/roadmap.md', 'docs/plugins/implementation.md', 'docs/plugins/prompt-optimization-development-plan.md'].includes(path))) focused.add('plan')
  const commands = []
  if (components.includes('helpers')) commands.push('node --test .agents/skills/dsh-plugin-dev/scripts/*.test.mjs')
  if (components.includes('prompt-eval')) commands.push('node --test scripts/prompt-eval/*.test.mjs')
  return { components, focused: [...focused].sort(), commands, integration: 'api' }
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

export function createInspection({ revision, changedFiles, roadmap }) {
  const verification = recommendVerification(changedFiles)
  return {
    revision,
    changedFiles: [...new Set(changedFiles)].sort(),
    ...verification,
    roadmap: inspectRoadmap(roadmap),
    evidence: {
      status: 'unverified',
      affected: verification.components,
      reason: changedFiles.length ? 'Changed inputs require the recommended focused and integration checks' : 'Inspection does not validate runtime, dependencies, fixtures or test outcomes',
      note: 'Recommendations do not create authorization or replace mandatory acceptance',
    },
  }
}

function collectInspection(root) {
  const git = args => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    const outcome = classifyChildResult(result)
    if (outcome.kind !== 'passed') throw Error(`git ${args.join(' ')}: ${outcome.message}`)
    return result.stdout.trim()
  }
  const changed = [
    ...git(['diff', '--name-only', 'HEAD']).split('\n'),
    ...git(['ls-files', '--others', '--exclude-standard']).split('\n'),
  ].filter(Boolean)
  return createInspection({
    revision: git(['rev-parse', 'HEAD']), changedFiles: changed,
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

function createRunner(timeoutMs) {
  const state = { failures: [], skipped: [], unverified: [] }

  function run(label, bin, args, env = process.env, options = {}) {
    const capture = options.capture === true
    console.log('\n--- ' + label + ' ---')
    const spawnOptions = {
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      env,
      timeout: timeoutMs,
    }
    if (capture) spawnOptions.encoding = 'utf8'
    const child = spawnSync(bin, args, spawnOptions)
    if (capture) {
      if (child.stdout) process.stdout.write(child.stdout)
      if (child.stderr) process.stderr.write(child.stderr)
    }
    const outcome = classifyChildResult(child, timeoutMs)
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
    } else if (capture && typeof child.stdout === 'string' &&
        child.stdout.includes('Passed with unverified references')) {
      const match = child.stdout.match(/Passed with unverified references: (\d+)/)
      state.unverified.push({ label, count: match ? Number(match[1]) : null })
    }
    return outcome
  }

  return { run, state }
}

function printSummary(mode, state) {
  const labels = kind => state.failures.filter(failure => failure.kind === kind)
    .map(failure => failure.label)
  const failed = labels('failed')
  const timedOut = labels('timeout')
  const unavailable = labels('unavailable')
  const unverified = state.unverified.map(entry =>
    entry.label + (entry.count === null ? '' : ' (' + entry.count + ' unverified references)'))
  console.log('\n--- Summary ---')
  console.log('Failed: ' + (failed.length ? failed.join(', ') : 'none'))
  console.log('Timed out: ' + (timedOut.length ? timedOut.join(', ') : 'none'))
  console.log('Unavailable: ' + (unavailable.length ? unavailable.join(', ') : 'none'))
  console.log('Skipped: ' + (state.skipped.length ? state.skipped.join(', ') : 'none'))
  console.log('Unverified: ' + (unverified.length ? unverified.join(', ') : 'none'))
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
  function tests(dir, pattern) {
    const paths = readdirSync(join(root, dir)).filter(name => pattern.test(name)).sort()
      .map(name => join(dir, name))
    if (!paths.length) throw Error('No tests in ' + dir)
    suites.push(...paths)
  }
  for (const id of plugins) {
    if (!full && mode !== id) continue
    const dir = id === 'routing' ? 'dsh-model-routing' : 'dsh-' + id
    if (id === 'memory') {
      suites.push(dir + '/test-memory-policy.mjs')
      // Deterministic Memory evaluations only; live Ollama/provider scripts
      // in dsh-memory/eval are not *.test.mjs and stay outside verify.mjs.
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
  return { suites, skipped }
}

function main() {
  const root = resolve(import.meta.dirname, '../../../..')
  const mode = process.argv.length === 2 ? DEFAULT_SCOPE : process.argv[2]
  if (process.argv.length > 3 || !SCOPES.includes(mode)) {
    console.error('Expected one scope: ' + SCOPES.join(' | '))
    process.exit(2)
  }
  let timeoutMs
  try {
    timeoutMs = parseTimeoutMs(process.env)
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  process.chdir(root)
  if (mode === 'inspect') {
    try {
      console.log(JSON.stringify(collectInspection(root), null, 2))
    } catch (error) {
      console.error('Unavailable inspection: ' + error.message)
      process.exitCode = 1
    }
    return
  }
  const { run, state } = createRunner(timeoutMs)
  const api = mode === DEFAULT_SCOPE || mode === 'release'
  const { suites, skipped } = collectTestSuites(mode, root)
  for (const entry of skipped) {
    console.warn('SKIP E1: experiments/e1/test absent')
    state.skipped.push(entry)
  }
  if (suites.length) {
    const env = { ...process.env }
    delete env.DSH_ISOLATED_PLUGIN
    run('Repository tests', process.execPath, ['--test', ...suites], env)
  }
  if (mode === 'docs' || mode === 'plan' || api) {
    run('Documentation', process.execPath, [join(import.meta.dirname, 'check-docs.mjs')],
      process.env, { capture: true })
  }
  if (mode === 'plan' || api) {
    run('Plan', process.execPath, [join(import.meta.dirname, 'check-plan.mjs')],
      process.env, { capture: true })
  }
  if (mode === 'release') run('Isolated packages', process.execPath, ['scripts/release-matrix.mjs'])
  if (mode === 'sdk' || api) {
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
      run('Host package compatibility', process.execPath, ['--test', 'scripts/desktop-compatibility.test.mjs'], env)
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
  printSummary(mode, state)
}

function isMain() {
  const entry = process.argv[1]
  return Boolean(entry) && resolve(entry) === fileURLToPath(import.meta.url)
}

if (isMain()) main()
