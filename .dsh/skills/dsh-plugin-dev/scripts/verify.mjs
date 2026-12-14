import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../../..')
const mode = process.argv[2]
const plugins = ['memory','context','routing','observability']
const connectors = ['airtable','openrouter']
const modes = [...plugins,...connectors,'ui','docs','all','sdk','release']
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
for (const id of plugins) {
  if (!full && mode !== id && mode !== 'ui') continue
  // The Context conversation tests live in the shared kit suite.
  if (mode === 'ui' && id === 'context') continue
  const dir = id === 'routing' ? 'dsh-model-routing' : 'dsh-' + id
  if (id === 'memory' && mode !== 'ui') suites.push(dir + '/test-memory-policy.mjs')
  tests(dir+'/test',mode === 'ui' ? /^(client|ui-contract)\.test\.js$/ : /\.test\.js$/)
}
for (const id of connectors) {
  if (full || mode === id) suites.push('dsh-'+id+'/index.test.js')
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
if (mode === 'docs' || mode === 'release') {
  run('Documentation',process.execPath,[join(import.meta.dirname,'check-docs.mjs')])
}
if (mode === 'release') run('Isolated packages',process.execPath,['scripts/release-matrix.mjs'])
if (mode === 'sdk' || mode === 'release') {
  const app = resolve(process.env.DSH_APP || '/Applications/DeepSeek Harness.app')
  const electron = join(app,'Contents/MacOS/DeepSeek Harness')
  const env = { ...process.env, DSH_APP:app }
  delete env.ELECTRON_RUN_AS_NODE
  if (!existsSync(electron)) {
    console.error('Desktop unavailable:',electron)
    failures.push('Desktop SDK')
  } else {
    run('Desktop profile compatibility',process.execPath,['--test','scripts/desktop-compatibility.test.mjs'],env)
    const probes = [
      ['Desktop SDK',join(import.meta.dirname,'sdk-smoke.mjs'),app],
      ['Context tools','dsh-context/test/sdk.mjs'],
      ['Context persistence','dsh-context/test/persistence.mjs'],
      ['Memory approval','dsh-memory/test/approval-sdk.mjs'],
      ['Observability Desktop','dsh-observability/test/desktop-smoke.mjs'],
    ]
    for (const [label,...args] of probes) run(label,electron,args,{...env,ELECTRON_RUN_AS_NODE:'1'})
    console.log('Native engine E01–E18 and live Desktop acceptance are outside this suite.')
  }
}
run('Working tree whitespace','git',['diff','--check'])
run('Staged whitespace','git',['diff','--cached','--check'])
if (failures.length) {
  console.error('Failed or unavailable: '+failures.join(', '))
  process.exitCode = 1
} else console.log('Passed: '+mode)
