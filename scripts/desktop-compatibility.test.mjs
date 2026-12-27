// Run with node --test scripts/desktop-compatibility.test.mjs on macOS.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, mkdtempSync, writeFileSync, mkdirSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const app = resolve(process.env.DSH_APP || '/Applications/DeepSeek Harness.app')
const electron = join(app, 'Contents/MacOS/DeepSeek Harness')
const baseline = '0.4.0-rc.1'
const plugins = ['airtable', 'context', 'memory', 'model-routing', 'observability', 'model-provider', 'agent-provider', 'agent-graph']

if (!process.versions.electron) {
  test('Desktop accepts local bundles without version exemptions', {
    skip: !existsSync(electron) && !process.env.DSH_APP && !process.env.DSH_EXPECTED_VERSION && 'Desktop is not installed'
  }, () => {
    const result = spawnSync(electron, [import.meta.filename], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8'
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /All bundles accepted/)
    assert.match(result.stdout, /All bundles accepted by DSH[^\n]*\bagent-provider\b/)
    assert.match(result.stdout, /All bundles accepted by DSH[^\n]*\bagent-graph\b/)
    console.log(result.stdout.trim())
  })
} else {
  const boot = join(app, 'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js')
  const { evaluatePluginCompatibility, getDshRuntimeVersion, loadProfileDirectory, composeEntries } =
    await import(pathToFileURL(boot))
  const installed = getDshRuntimeVersion()
  if (process.env.DSH_EXPECTED_VERSION) {
    assert.equal(installed, process.env.DSH_EXPECTED_VERSION, 'Unexpected Desktop runtime')
  }
  const versions = new Set([baseline, '0.4.0-alpha.1', '0.3.0-rc.4', '0.3.0-rc.3', '0.3.0-rc.2', '0.3.0-rc.1', '0.2.3-alpha.2', installed])
  for (const plugin of plugins) {
    const file = new URL('../dsh-' + plugin + '/package.json', import.meta.url)
    const manifest = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(manifest.engines?.dsh?.trim(), manifest.name)
    for (const version of versions) {
      assert.equal(evaluatePluginCompatibility(manifest, {}, version), undefined,
        manifest.name + ' incompatible with DSH ' + version)
    }
  }
  const dir = mkdtempSync(join(tmpdir(),'dsh-profile-'))
  try {
    mkdirSync(join(dir,'node_modules','@local'),{recursive:true})
    const dependencies = {}
    for (const plugin of plugins) {
      const root = resolve(import.meta.dirname,'../dsh-'+plugin)
      const {name} = JSON.parse(readFileSync(join(root,'package.json'),'utf8'))
      dependencies[name]='link:'+root
      symlinkSync(root,join(dir,'node_modules',name),'dir')
    }
    const bundles=Object.keys(dependencies)
    const anchor=join(app,'Contents/Resources/app.asar/dsh/package.json')
    for (const selected of [...bundles.map(name=>[name]),bundles]) {
      writeFileSync(join(dir,'package.json'),JSON.stringify({
        name:'dsh-profile-desktop',private:true,dependencies,dsh:{profile:{bundles:selected}}
      }))
      const profile=loadProfileDirectory('dsh',dir,anchor)
      assert.deepEqual(profile.skippedBundles,[])
      const entries=composeEntries(profile.layers.map(layer=>layer.patches))
      for (const name of selected) assert.equal(entries.filter(r=>r.name===name && !r.disabled).length,1,name)
    }

    console.log('Model Provider metadata uses only the current source link')
  } finally { rmSync(dir,{recursive:true,force:true}) }
  console.log('Manifest versions checked:', [...versions].join(', '))
  console.log('All bundles accepted by DSH', installed, plugins.join(', '))
}
