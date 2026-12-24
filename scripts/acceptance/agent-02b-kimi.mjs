import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { startChatFixture } from './agent-00-fixture.mjs'
import {
  assertExternalLifecycle,
  assertPublicSafe,
  checkedVersion,
  cleanupTemporaryRoot,
  control,
  installedPackageStatus,
  reportTopLevelFailure,
  resources,
  root,
  runSdk,
  scrubbedEnv,
  waitFor,
} from './agent-00-sdk.mjs'

const kimi = process.env.AGENT02B_KIMI_BIN || '/opt/homebrew/bin/kimi'

const EXPECTED_PACKAGES = {
  '@deepseek-ai/dsh-subagent-acp': {
    version: '0.4.0-alpha.1',
    integrity: 'sha512-3ednMFGCUYyM9/uznLJay5Popi91u7yGCMXyQGY3uS1G2z8uCKueTZRSDITTIQwAQ47htwNAG1SaXnwIPsIoMQ==',
    resolved: 'https://registry.npmjs.org/@deepseek-ai/dsh-subagent-acp/-/dsh-subagent-acp-0.4.0-alpha.1.tgz',
  },
  '@agentclientprotocol/sdk': {
    version: '1.4.0',
    integrity: 'sha512-/eufudw+aFY1LKLolT6yFE6UMmYRl7fMJ/DEONSIyR6wI3slHWITBsANRGqXEY8FRzqUxwh7QEaGiZHcJPVThg==',
    resolved: 'https://registry.npmjs.org/@agentclientprotocol/sdk/-/sdk-1.4.0.tgz',
  },
}

async function stageAcpPackage(directory) {
  const npmHome = join(directory, 'npm-home')
  const npmCache = join(directory, 'npm-cache')
  await mkdir(npmHome, { recursive: true })
  await mkdir(npmCache, { recursive: true })
  const userNpmrc = join(directory, 'empty.user.npmrc')
  const globalNpmrc = join(directory, 'empty.global.npmrc')
  await writeFile(userNpmrc, '')
  await writeFile(globalNpmrc, '')
  const registry = 'https://registry.npmjs.org'
  const configArgs = [
    '--userconfig', userNpmrc, '--globalconfig', globalNpmrc,
    '--cache', npmCache, '--registry', registry,
  ]
  const options = {
    cwd: directory,
    env: {
      PATH: process.env.PATH, HOME: npmHome, NPM_CONFIG_USERCONFIG: userNpmrc,
      NPM_CONFIG_GLOBALCONFIG: globalNpmrc, NPM_CONFIG_CACHE: npmCache,
      NPM_CONFIG_REGISTRY: registry, NPM_CONFIG_AUDIT: 'false', NPM_CONFIG_FUND: 'false',
      NPM_CONFIG_UPDATE_NOTIFIER: 'false', NPM_CONFIG_IGNORE_SCRIPTS: 'true',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 300_000,
    maxBuffer: 4 * 1024 * 1024,
  }
  const runNpm = (step, args) => {
    try {
      return execFileSync('npm', args, options)
    } catch {
      const error = new Error(`AGENT-02B npm ${step} failed`)
      error.code = 'AGENT00_NPM_STAGING'
      throw error
    }
  }
  const npmConfig = JSON.parse(runNpm('configuration probe', ['config', 'list', '--json', ...configArgs]))
  assert.equal(npmConfig.userconfig, userNpmrc)
  assert.equal(npmConfig.globalconfig, globalNpmrc)
  assert.equal(npmConfig.cache, npmCache)
  assert.equal(npmConfig.registry, `${registry}/`)
  const authEntries = Object.entries(npmConfig).filter(([key, value]) =>
    /(?:_auth|_authToken|_password|token|username|password)$/i.test(key)
    && value !== null && value !== undefined && value !== '')
  assert.deepEqual(authEntries, [])
  runNpm('package install', [
    'install', '--ignore-scripts', '--no-audit', '--no-fund', ...configArgs,
    '@deepseek-ai/dsh-subagent-acp@0.4.0-alpha.1',
  ])
  const lock = JSON.parse(await readFile(join(directory, 'package-lock.json'), 'utf8'))
  const versions = {}
  for (const [name, expected] of Object.entries(EXPECTED_PACKAGES)) {
    const manifest = JSON.parse(await readFile(join(directory, 'node_modules', name, 'package.json'), 'utf8'))
    const entry = lock.packages[`node_modules/${name}`]
    assert.ok(entry)
    const observed = {
      version: manifest.version,
      integrity: entry.integrity ?? null,
      resolved: entry.resolved ?? null,
    }
    assert.deepEqual(observed, expected)
    versions[name] = observed
  }
  return {
    versions,
    modules: { acp: join(directory, 'node_modules/@deepseek-ai/dsh-subagent-acp/lib/index.js') },
  }
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent02b-kimi-'))
  let chat
  let supervisorProof
  let nativeRanges = 'unknown'
  let fixturesClosed = false
  let primaryError

  function kimiEnv(home, userHome, key) {
    return {
      PATH: process.env.PATH,
      HOME: userHome,
      KIMI_CODE_HOME: home,
      AGENT02B_FAKE_KEY: key,
      KIMI_CODE_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    }
  }

  async function makeCase(name, staticModel = null) {
    const caseRoot = join(directory, name)
    const home = join(caseRoot, 'kimi-home')
    const userHome = join(caseRoot, 'user-home')
    const workspace = join(caseRoot, 'workspace')
    await Promise.all([
      mkdir(home, { recursive: true }),
      mkdir(userHome, { recursive: true }),
      mkdir(workspace, { recursive: true }),
    ])
    const key = `sk-agent02b-${name}`
    await writeFile(join(home, 'config.toml'), [
      `default_model = "${staticModel ?? 'fixture/model-a'}"`,
      'default_permission_mode = "manual"',
      'default_plan_mode = false',
      'telemetry = false',
      '',
      '[providers.fixture]',
      'type = "openai"',
      `base_url = "${chat.baseUrl}"`,
      'api_key_env = "AGENT02B_FAKE_KEY"',
      '',
      '[models."fixture/model-a"]',
      'provider = "fixture"',
      'model = "wire-model-a"',
      'max_context_size = 1000000',
      'max_output_size = 4096',
      'capabilities = ["tool_use"]',
      '',
      '[models."fixture/model-b"]',
      'provider = "fixture"',
      'model = "wire-model-b"',
      'max_context_size = 1000000',
      'max_output_size = 4096',
      'capabilities = ["tool_use"]',
      '',
    ].join('\n'))
    return {
      key,
      name,
      command: kimi,
      workspace,
      staticModel,
      env: kimiEnv(home, userHome, key),
    }
  }

  async function writeProbePatch(path, providers, stage) {
    const parent = join(root, 'scripts/acceptance/agent-00-parent.mjs')
    const host = join(root, 'scripts/acceptance/agent-02b-host.mjs')
    await writeFile(path, JSON.stringify([{
      insert: [
        {
          id: 'agent00-parent-adapter', name: parent,
          config: { llmModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js') },
        },
        {
          id: 'agent02b-control', name: host,
          config: {
            toolsModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js'),
            adapterModule: join(root, 'dsh-agent-provider/adapters/kimi-acp.js'),
            contractsModule: join(root, 'dsh-agent-provider/contracts/index.js'),
            nativeAcpModule: stage.modules.acp,
            providers,
          },
        },
      ],
    }]))
  }

  try {
    const version = checkedVersion(kimi, ['--version'], {
      cwd: directory,
      env: kimiEnv(join(directory, 'version-home'), directory, 'sk-agent02b-version'),
      encoding: 'utf8', timeout: 10_000,
    }).trim()
    assert.equal(version, '2.10.1')
    const stage = await stageAcpPackage(join(directory, 'stage'))
    const names = [
      'default', 'static', 'cancel', 'deadline', 'permission', 'fresh',
      'image', 'resource', 'model', 'effort', 'revoked', 'disclose', 'unload', 'drift',
    ]
    chat = await startChatFixture(join(directory, 'chat-ready'))
    const fixtures = {}
    for (const name of names) {
      fixtures[name] = await makeCase(name, name === 'static' ? 'fixture/model-b' : null)
    }
    fixtures.drift.deferMount = true
    const patch = join(directory, 'sdk-patch.json')
    await writeProbePatch(patch, Object.values(fixtures), stage)
    const cases = {}
    const sdk = await runSdk({
      directory, patch, env: scrubbedEnv(join(directory, 'sdk-home')), timeoutMs: 600_000,
    }, async (rpc, messages) => {
      const discovery = await control(rpc, messages, { operation: 'discover', caseId: 'discover', provider: 'default' })
      assert.equal(discovery.mounted, true)
      assert.equal(discovery.nativeRegistered, true)
      assert.equal(discovery.capabilities.operations.explicitModel, 'unsupported')
      assert.equal(discovery.capabilities.operations.resume, 'unsupported')
      assert.equal(discovery.capabilities.operations.structuredEvents, 'unsupported')
      assert.equal(discovery.capabilities.operations.usage, 'unsupported')
      assert.equal(discovery.capabilities.operations.cost, 'unsupported')
      assert.deepEqual(discovery.capabilities.content, { text: true, image: false, resource: false })

      for (const [name, task, expectedModel, selectedModel] of [
        ['default', 'KIMI_SUCCESS', 'wire-model-a', null],
        ['static', 'KIMI_STATIC', 'wire-model-b', 'fixture/model-b'],
      ]) {
        const started = await control(rpc, messages, { operation: 'start', caseId: name, provider: name, prompt: task })
        assert.equal(started.accepted, true)
        assert.equal(started.spawnDelta, 1)
        assert.equal(started.process.cwd, fixtures[name].workspace)
        assert.ok(started.process.envKeys.includes('KIMI_CODE_HOME'))
        assert.ok(started.process.envKeys.includes('HOME'))
        assert.ok(started.process.envKeys.includes('AGENT02B_FAKE_KEY'))
        const settled = await control(rpc, messages, { operation: 'result', caseId: name })
        assert.equal(settled.result.status, 'completed')
        assert.equal(settled.result.stopReason, 'completed')
        assert.equal(settled.result.cleanup, 'quiescent')
        assert.deepEqual(settled.result.output, [{ type: 'text', text: `KIMI_ANSWER:${task}` }])
        assert.equal(settled.result.requestedModel, null)
        assert.equal(settled.result.selectedModel, selectedModel)
        assert.equal(settled.result.reportedModel, null)
        assert.deepEqual(settled.result.usage, { coverage: 'unknown', sources: [] })
        assert.deepEqual(settled.result.cost, { coverage: 'unknown', sources: [] })
        assert.equal(settled.result.externalSession, null)
        const request = chat.requests.find(entry => entry.key === fixtures[name].key && entry.task === task)
        assert.equal(request.model, expectedModel)
        cases[name] = {
          completed: true,
          selectedModel: settled.result.selectedModel,
          wireModel: request.model,
          workspaceBound: true,
          cleanup: settled.result.cleanup,
        }
      }

      const driftBefore = chat.requests.length
      const drift = await control(rpc, messages, { operation: 'drift', caseId: 'drift', provider: 'drift' })
      assert.equal(drift.loaded, false)
      assert.equal(drift.spawnDelta, 0)
      assert.equal(drift.error.agentError.category, 'model-unauthorized')
      assert.equal(drift.discovery.nativeRegistered, false)
      assert.equal(chat.requests.length, driftBefore)
      cases.drift = { loaded: false, spawnDelta: 0, providerRequests: 0 }

      await control(rpc, messages, { operation: 'start', caseId: 'cancel', provider: 'cancel', prompt: 'KIMI_HOLD' })
      await waitFor(join(directory, 'chat-ready', `${fixtures.cancel.key}-1.json`))
      const cancelled = await control(rpc, messages, { operation: 'cancel', caseId: 'cancel' })
      assert.equal(cancelled.result.status, 'cancelled')
      assert.equal(cancelled.result.stopReason, 'cancelled')
      assert.equal(cancelled.result.error.category, 'cancelled')
      assert.equal(cancelled.result.cleanup, 'quiescent')
      cases.cancel = { status: cancelled.result.status, cleanup: cancelled.result.cleanup }

      await control(rpc, messages, {
        operation: 'start', caseId: 'deadline', provider: 'deadline', prompt: 'KIMI_DEADLINE', relativeDeadlineMs: 3_000,
      })
      await waitFor(join(directory, 'chat-ready', `${fixtures.deadline.key}-1.json`))
      const deadline = await control(rpc, messages, { operation: 'result', caseId: 'deadline' })
      assert.equal(deadline.result.status, 'timeout')
      assert.equal(deadline.result.stopReason, 'deadline')
      assert.equal(deadline.result.error.category, 'timeout')
      assert.equal(deadline.result.cleanup, 'quiescent')
      cases.deadline = { status: deadline.result.status, cleanup: deadline.result.cleanup }

      await control(rpc, messages, {
        operation: 'start', caseId: 'permission', provider: 'permission', prompt: 'KIMI_PERMISSION',
      })
      const permission = await control(rpc, messages, { operation: 'result', caseId: 'permission' })
      const permissionRequests = chat.requests.filter(entry => entry.key === fixtures.permission.key)
      assert.equal(permissionRequests.length, 2)
      assert.equal(permissionRequests[0].hasToolResult, false)
      assert.equal(permissionRequests[1].hasToolResult, true)
      assert.match(permissionRequests[1].toolResults[0], /denied|reject|permission|cancel/i)
      assert.equal(permission.result.status, 'completed')
      assert.deepEqual(permission.result.output, [{ type: 'text', text: 'KIMI_PERMISSION_DENIED_RESULT' }])
      assert.equal(existsSync(join(fixtures.permission.workspace, 'kimi-permission-side-effect')), false)
      cases.permission = { providerRequests: 2, denied: true, markerCreated: false }

      const freshRuns = []
      for (const [caseId, task] of [['fresh-first', 'KIMI_FRESH_FIRST'], ['fresh-second', 'KIMI_FRESH_SECOND']]) {
        const started = await control(rpc, messages, { operation: 'start', caseId, provider: 'fresh', prompt: task })
        const settled = await control(rpc, messages, { operation: 'result', caseId })
        assert.equal(settled.result.status, 'completed')
        freshRuns.push({ started, settled })
      }
      const freshRequests = chat.requests.filter(entry => entry.key === fixtures.fresh.key)
      assert.equal(freshRequests.length, 2)
      assert.ok(freshRequests[0].text.includes('KIMI_FRESH_FIRST'))
      assert.ok(freshRequests[1].text.includes('KIMI_FRESH_SECOND'))
      assert.equal(freshRequests[1].text.includes('KIMI_FRESH_FIRST'), false)
      assert.equal(freshRequests[1].text.includes('KIMI_ANSWER:KIMI_FRESH_FIRST'), false)
      assert.notEqual(freshRuns[0].started.runId, freshRuns[1].started.runId)
      assert.notEqual(freshRuns[0].started.nativeRunId, freshRuns[1].started.nativeRunId)
      cases.fresh = { freshIdentity: true, isolatedHistory: true }

      for (const [name, extra, expectedField] of [
        ['image', { taskBlocks: [{ type: 'image', mediaType: 'image/png', data: 'AA==' }] }, 'content.image'],
        ['resource', { taskBlocks: [{ type: 'resource', uri: 'file:///fixture.txt', mimeType: 'text/plain' }] }, 'content.resource'],
        ['model', { model: 'fixture/model-b' }, 'operations.explicitModel'],
        ['effort', { effort: 'high' }, 'request'],
        ['revoked', { revokeDispatch: true }, 'authorization'],
      ]) {
        const before = chat.requests.length
        const denied = await control(rpc, messages, {
          operation: 'start', caseId: name, provider: name, prompt: `KIMI_${name.toUpperCase()}`, ...extra,
        })
        assert.equal(denied.accepted, false)
        assert.equal(denied.spawnDelta, 0)
        assert.ok(denied.error.agentError.details.some(detail => detail.field === expectedField))
        assert.equal(chat.requests.length, before)
        assert.equal(chat.requests.some(entry => entry.key === fixtures[name].key), false)
        cases[name] = { accepted: false, spawnDelta: 0, providerRequests: 0, field: expectedField }
      }

      await control(rpc, messages, {
        operation: 'start', caseId: 'disclose', provider: 'disclose', prompt: 'KIMI_DISCLOSE',
      })
      const disclosed = await control(rpc, messages, { operation: 'revokeResult', caseId: 'disclose', provider: 'disclose' })
      assert.equal(disclosed.result.status, 'failed')
      assert.equal(disclosed.result.stopReason, 'denied')
      assert.deepEqual(disclosed.result.output, [])
      assert.equal(JSON.stringify(disclosed).includes('KIMI_ANSWER:KIMI_DISCLOSE'), false)
      cases.disclose = { revoked: true, outputReleased: false }

      const unloadFirst = await control(rpc, messages, {
        operation: 'start', caseId: 'unload-first', provider: 'unload', prompt: 'KIMI_UNLOAD_FIRST',
      })
      assert.equal((await control(rpc, messages, { operation: 'result', caseId: 'unload-first' })).result.status, 'completed')
      const unloaded = await control(rpc, messages, {
        operation: 'unload', caseId: 'unload-denied', provider: 'unload', prompt: 'KIMI_UNLOAD_DENIED',
      })
      assert.equal(unloaded.discovery.mounted, false)
      assert.equal(unloaded.discovery.nativeRegistered, false)
      assert.equal(unloaded.denied.accepted, false)
      assert.equal(unloaded.spawnDelta, 0)
      const remounted = await control(rpc, messages, { operation: 'remount', caseId: 'remount', provider: 'unload' })
      assert.equal(remounted.mounted, true)
      assert.equal(remounted.nativeRegistered, true)
      const unloadSecond = await control(rpc, messages, {
        operation: 'start', caseId: 'unload-second', provider: 'unload', prompt: 'KIMI_UNLOAD_SECOND',
      })
      assert.equal((await control(rpc, messages, { operation: 'result', caseId: 'unload-second' })).result.status, 'completed')
      assert.notEqual(unloadFirst.nativeRunId, unloadSecond.nativeRunId)
      const unloadRequests = chat.requests.filter(entry => entry.key === fixtures.unload.key)
      assert.equal(unloadRequests.length, 2)
      assert.equal(unloadRequests[1].text.includes('KIMI_UNLOAD_FIRST'), false)
      cases.unload = { unloaded: true, deniedWithoutSpawn: true, remounted: true, freshAfterRemount: true }

      const finalProcesses = await control(rpc, messages, { operation: 'processes', caseId: 'processes' })
      assert.equal(finalProcesses.count, 10)
      assert.equal(finalProcesses.quiescence.status, 'quiescent')
      nativeRanges = 'quiescent'
      const lifecycle = assertExternalLifecycle(finalProcesses.lifecycle, finalProcesses.acceptedChildIds, 10)
      return { lifecycle }
    })
    supervisorProof = sdk.cleanup
    assertPublicSafe(cases, sdk.value, sdk.messages, sdk.stderr)

    return {
      status: 'passed',
      runtime: { node: process.version, kimi: version, dsh: '0.4.0-alpha.1' },
      fixture: 'agent-provider adapter + native generic ACP + real kimi acp + isolated loopback Chat Completions',
      lifecycle: sdk.value.lifecycle,
      defaultAppPackage: installedPackageStatus('@deepseek-ai/dsh-subagent-acp'),
      stagedPackage: stage.versions['@deepseek-ai/dsh-subagent-acp'],
      cases,
      unsupported: {
        image: 'rejected-before-spawn',
        resource: 'rejected-before-spawn',
        explicitModel: 'unsupported',
        staticModelDrift: 'rejected-before-plugin-load',
        effort: 'invalid-request-before-spawn',
        resume: 'unsupported',
        structuredEvents: 'unsupported',
        usage: 'unknown',
        cost: 'unknown',
      },
    }
  } catch (error) {
    primaryError = error
    supervisorProof ??= error?.cleanup
    throw error
  } finally {
    try {
      await chat?.close()
      fixturesClosed = true
    } catch {
      console.error('AGENT-02B Chat fixture cleanup failed')
    }
    await cleanupTemporaryRoot(directory, {
      supervisor: supervisorProof,
      nativeRanges,
      fixturesClosed,
      directClientsClosed: 'not-applicable',
    }, { expectedFault: primaryError !== undefined })
  }
}

await main().then(report => {
  console.log(JSON.stringify(report, null, 2))
}).catch(reportTopLevelFailure)
