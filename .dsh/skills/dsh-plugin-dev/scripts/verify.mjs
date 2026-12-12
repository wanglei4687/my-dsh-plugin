import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../../..')
const mode = process.argv[2]
const modes = ['memory','routing','observability','ui','all','sdk','release']
if (process.argv.length !== 3 || !modes.includes(mode)) {
  console.error('Expected one scope: ' + modes.join(' | '))
  process.exit(2)
}
process.chdir(root)
const failures = []
function run(label, bin, args, env = process.env) {
  console.log('\n--- ' + label + ' ---')
  const child = spawnSync(bin, args, { stdio:'inherit', env })
  if (child.status !== 0) {
    console.error(label, child.error?.message ?? child.signal ?? 'exit ' + child.status)
    failures.push(label)
  }
}
const full = mode === 'all' || mode === 'release'
const suites = []
function tests(dir, pattern) {
  const paths = readdirSync(dir).filter(name=>pattern.test(name)).sort().map(name=>join(dir,name))
  if (!paths.length) throw Error('No tests in ' + dir)
  suites.push(...paths)
}
for (const id of ['memory','routing','observability']) {
  if (!full && mode !== id && mode !== 'ui') continue
  const dir = id === 'routing' ? 'dsh-model-routing' : 'dsh-' + id
  if (id === 'memory' && mode !== 'ui') suites.push(dir + '/test-memory-policy.mjs')
  tests(dir+'/test',mode === 'ui' ? /^(client|ui-contract)\.test\.js$/ : /\.test\.js$/)
}
if (full || mode === 'ui') suites.push('scripts/ui/shared-ui-kit.test.js')
if (full) {
  if (existsSync('experiments/e1/test')) tests('experiments/e1/test',/\.test\.mjs$/)
  else console.warn('SKIP E1: experiments/e1/test absent')
}
if (suites.length) {
  const env = { ...process.env }
  delete env.DSH_ISOLATED_PLUGIN
  run('Repository tests',process.execPath,['--test',...suites],env)
}
if (mode === 'release') run('Isolated packages',process.execPath,['scripts/release-matrix.mjs'])
if (mode === 'sdk' || mode === 'release') {
  const app = resolve(process.env.DSH_APP || '/Applications/DeepSeek Harness.app')
  run('Desktop SDK',join(app,'Contents/MacOS/DeepSeek Harness'),[join(import.meta.dirname,'sdk-smoke.mjs'),app],
    {...process.env,ELECTRON_RUN_AS_NODE:'1'})
}
run('Working tree whitespace','git',['diff','--check'])
run('Staged whitespace','git',['diff','--cached','--check'])
if (failures.length) {
  console.error('Failed or unavailable: '+failures.join(', '))
  process.exitCode = 1
} else console.log('Passed: '+mode)
