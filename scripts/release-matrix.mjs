#!/usr/bin/env node
// Isolated, synthetic release verification. This script never installs a plugin,
// opens a live DSH database, or contacts a model/embedding provider.
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, symlinkSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
const requested = process.argv.slice(2)
const definitions = [
  { id: 'memory', source: 'dsh-memory', policy: 'test-memory-policy.mjs', dependency: 'sqlite-vec', required: ['embedding-profiles.js','migrate-embeddings.mjs'] },
  { id: 'context', source: 'dsh-context', required: ['status.js','planner.js'],
    siblingFiles: ['retrieval-memory-integration.test.js'],
    siblingTest: '^Observability accepts a real v2 envelope in an active trace$' },
  { id: 'airtable', source: 'dsh-airtable', rootTest: true, required: ['icon.svg'] },
  { id: 'model-provider', source: 'dsh-model-provider', rootTest: true, required: ['icon.svg','tools.js','direct-tools.js','provider-service.js','provider-transport.js'],
    hostPackages: ['dsh-tools','dsh-credentials','schemastery'] },
  { id: 'routing', source: 'dsh-model-routing', siblingFile: 'agent-execution.test.js',
    siblingTest: '^shipped external Agent defaults match the shared native provider and tool composition$' },
  { id: 'observability', source: 'dsh-observability', siblingFile: 'task-diagnostics-integration.test.js' },
  { id: 'agent-provider', source: 'dsh-agent-provider', required: ['adapters/host.js'], install: 'pnpm' },
  { id: 'agent-graph', source: 'dsh-agent-graph', required: ['host.js', 'core/runtime.js', 'core/store.js', 'core/report.js'],
    siblingFiles: ['integration.test.js', 'intelligence-integration.test.js'],
    testAssets: ['scripts/prompt-eval/registry.mjs', 'scripts/prompt-eval/task-templates.mjs', 'scripts/prompt-eval/role-handoffs.mjs'] },
]
const selected = requested.length
  ? definitions.filter(item => requested.includes(item.id))
  : definitions
assert.equal(selected.length, requested.length || definitions.length,
  `Unknown plugin. Choose from ${definitions.map(item => item.id).join(', ')}`)

const temporary = mkdtempSync(join(tmpdir(), 'dsh-release-matrix-'))
const results = []
function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, DSH_ISOLATED_PLUGIN:basename(dirname(cwd)), NO_COLOR: '1', NPM_CONFIG_UPDATE_NOTIFIER: 'false' },
  })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  assert.equal(result.status, 0, `${command} ${args.join(' ')} failed in ${cwd}`)
  return result
}
try {
  for (const definition of selected) {
    const caseRoot = join(temporary, definition.id)
    const plugin = join(caseRoot, 'plugin')
    cpSync(resolve(root, definition.source), plugin, {
      recursive: true,
      filter(source) {
        return !source.includes(`${process.platform === 'win32' ? '\\' : '/'}node_modules${process.platform === 'win32' ? '\\' : '/'}`) &&
          !source.endsWith('/node_modules')
      },
    })
    // Only expose the SDK imports normally provided by the host. Node resolves
    // their transitive dependencies from the real package directories.
    for (const name of definition.hostPackages ?? []) {
      const target = join(plugin,'node_modules','@deepseek-ai',name)
      const source = resolve(root,definition.source,'node_modules','@deepseek-ai',name)
      mkdirSync(dirname(target), { recursive:true })
      symlinkSync(realpathSync(source),target,'dir')
    }
    if (definition.dependency) {
      // Include the native optional dependency selected for this platform.
      const dependency = realpathSync(resolve(root, definition.source, 'node_modules', definition.dependency))
      cpSync(dependency, join(plugin, 'node_modules', definition.dependency), { recursive: true })
      const native = 'sqlite-vec-' + (process.platform === 'win32' ? 'windows' : process.platform) + '-' + process.arch
      const nativePath = [join(dirname(dependency),native),join(dependency,'node_modules',native),
        resolve(root,definition.source,'node_modules',native),resolve(root,'node_modules',native)].find(path => existsSync(path))
      assert.ok(nativePath, 'Missing platform package ' + native)
      cpSync(realpathSync(nativePath), join(plugin,'node_modules',native), { recursive:true })
    }
    if (definition.install) {
      run(definition.install, ['install', '--frozen-lockfile', '--ignore-scripts'], plugin)
    }
    for (const asset of definition.testAssets ?? []) {
      const target = join(caseRoot, asset)
      mkdirSync(dirname(target), { recursive: true })
      cpSync(resolve(root, asset), target)
    }
    const testsDir = join(plugin, 'test')
    const siblingFiles = [...(definition.siblingFile ? [definition.siblingFile] : []), ...(definition.siblingFiles ?? [])]
    const tests = definition.rootTest ? ['index.test.js'] : readdirSync(testsDir).filter(name => name.endsWith('.test.js')).sort().map(name => `test/${name}`)
      .filter(name => !siblingFiles.includes(name.slice('test/'.length)))
    const args = ['--test', '--test-reporter=tap', ...(definition.policy ? [definition.policy] : []), ...tests]
    for (const siblingFile of siblingFiles) console.log('Repository only:', `test/${siblingFile}`)
    // Only the repository suite can import another plugin. Keep the exclusion visible.
    if (definition.siblingTest) {
      console.log('Repository only:',definition.siblingTest)
      args.splice(2,0,'--test-skip-pattern='+definition.siblingTest)
    }
    const testRun = run(process.execPath, args, plugin)
    const count = label => Number(testRun.stdout.match(new RegExp(`^# ${label} (\\d+)$`, 'm'))?.[1] ?? -1)

    assert.ok(count('pass') > 0, definition.id+' ran no passing tests')
    const cache = join(caseRoot, 'npm-cache')
    const packed = run('npm', ['pack', '--dry-run', '--ignore-scripts', '--json', '--cache', cache], plugin)
    const metadata = JSON.parse(packed.stdout)
    assert.equal(metadata.length, 1)
    const files = metadata[0].files.map(file => file.path)
    const requiredFiles = ['index.js','cordis.patch.yml','package.json',...(definition.required ?? [])]
    for (const required of requiredFiles) {
      assert.ok(files.includes(required), `${definition.id} package is missing ${required}`)
    }
    assert.equal(files.includes('client.js'), definition.id === 'agent-graph',
      `${definition.id} package client boundary does not match its declaration`)
    assert.equal(files.some(file => file === 'index.test.js' || /^(test|eval|experiments|artifacts)\//.test(file)), false,
      `${definition.id} package contains development-only files`)
    assert.equal(existsSync(join(caseRoot, 'dsh-memory')), false)
    assert.equal(existsSync(join(caseRoot, 'dsh-model-routing')), false)
    assert.equal(existsSync(join(caseRoot, 'dsh-observability')), false)
    results.push({ plugin: definition.id, tests: count('tests'), passed: count('pass'), failed: count('fail'), skipped: count('skipped'),
      packageFiles: files.length, unpackedBytes: metadata[0].unpackedSize, isolated: true })
  }
  console.log('\nRELEASE MATRIX: PASS (isolated synthetic fixtures; no live provider or Desktop claim)')
  console.log(JSON.stringify(results, null, 2))
} finally {
  rmSync(temporary, { recursive: true, force: true })
}
