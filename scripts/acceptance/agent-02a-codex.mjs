import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { accessSync, constants, realpathSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startResponsesFixture } from './agent-00-fixture.mjs'
import {
  assertExternalLifecycle, assertPublicSafe, checkedVersion, cleanupTemporaryRoot,
  cli, installedPackageStatus, reportTopLevelFailure, runSdk, scrubbedEnv,
  stageNativePackages, waitFor,
} from './agent-00-sdk.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const EXPLICIT_CODEX_KEY = 'sk-agent02a-explicit-synthetic-key'
const AMBIENT_KEY = 'sk-agent02a-ambient-must-not-reach-child'
const AMBIENT_SECRET = 'AGENT02A_AMBIENT_MUST_BE_SCRUBBED'
let controlSequence = 0
const ACCEPTED_CASE_MANIFEST = Object.freeze([
  { caseId: 'default-run', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'static-run', instanceKey: 'static', bindingKey: 'binding-codex-b' },
  { caseId: 'fresh-first', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'fresh-second', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'concurrent-workspaces-a', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'concurrent-workspaces-b', instanceKey: 'default', bindingKey: 'binding-codex-b' },
  { caseId: 'disclosure-text-denied', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'disclosure-revoked-authority', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'permission-run', instanceKey: 'default', bindingKey: 'binding-codex-b' },
  { caseId: 'service-error-run', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'cancel-held-a', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'cancel-held-b', instanceKey: 'default', bindingKey: 'binding-codex-b' },
  { caseId: 'deadline-held', instanceKey: 'default', bindingKey: 'binding-codex-a' },
  { caseId: 'after-remount-run', instanceKey: 'static', bindingKey: 'binding-codex-a' },
])
assert.equal(ACCEPTED_CASE_MANIFEST.length, 14)
assert.equal(new Set(ACCEPTED_CASE_MANIFEST.map(item => item.caseId)).size, 14)

const EXPECTED_STAGED = {
  '@deepseek-ai/dsh-subagent-codex': {
    version: '0.4.0-alpha.1',
    integrity: 'sha512-ekk9eBlkMrLrvTzQcaCzHE8tpv1jMfyxKBaYNADKxB4otjMG6zDTNPGv5ScAz3dWcDrR9doBNxZATtiKsEaedA==',
    resolved: 'https://registry.npmjs.org/@deepseek-ai/dsh-subagent-codex/-/dsh-subagent-codex-0.4.0-alpha.1.tgz',
  },
  '@openai/codex': {
    version: '0.153.4',
    integrity: 'sha512-wbHDmit7S/YvBGVX1DQmk13xtWblZ2cApeJ/pB7xDZ10Cna+DZc5ij7f0F4OxdsXN4FW1oLT48OpogUI1+8Y2w==',
    resolved: 'https://registry.npmjs.org/@openai/codex/-/codex-0.153.4.tgz',
  },
}

function assertRealpathContained(root, candidate) {
  const rootReal = realpathSync(root)
  const candidateReal = realpathSync(candidate)
  const child = relative(rootReal, candidateReal)
  assert.ok(child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`)),
    'staged payload escaped its realpath root')
  return candidateReal
}

function verifyStageLock(stageDir, { localTarballs = false } = {}) {
  const lock = JSON.parse(readFileSync(join(stageDir, 'package-lock.json'), 'utf8'))
  const versions = {}
  for (const [name, expected] of Object.entries(EXPECTED_STAGED)) {
    const manifest = JSON.parse(readFileSync(join(stageDir, 'node_modules', name, 'package.json'), 'utf8'))
    const entry = lock.packages[`node_modules/${name}`]
    assert.ok(entry, `missing exact top-level lock entry for ${name}`)
    assert.equal(manifest.version, expected.version)
    assert.equal(entry.version, expected.version)
    assert.equal(entry.integrity, expected.integrity)
    assert.equal(typeof entry.resolved, 'string')
    if (!localTarballs) assert.equal(entry.resolved, expected.resolved)
    versions[name] = { version: entry.version, integrity: entry.integrity, resolved: entry.resolved }
  }
  const codexLib = join(stageDir, 'node_modules/@deepseek-ai/dsh-subagent-codex/lib/index.js')
  accessSync(codexLib, constants.R_OK)
  assertRealpathContained(stageDir, codexLib)
  const codexVendorBin = join(stageDir, 'node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex')
  accessSync(codexVendorBin, constants.X_OK)
  assertRealpathContained(stageDir, codexVendorBin)
  return versions
}

async function stageVerifiedTarballs(directory) {
  const target = join(directory, 'stage')
  await mkdir(target)
  const selected = [
    ['@deepseek-ai/dsh-subagent-codex', process.env.AGENT02A_PROVIDER_TARBALL],
    ['@openai/codex', process.env.AGENT02A_CODEX_TARBALL],
  ]
  const tarballs = []
  const tarballDirectory = join(directory, 'verified-tarballs')
  await mkdir(tarballDirectory)
  for (const [name, filename] of selected) {
    assert.equal(typeof filename, 'string', `missing verified tarball path for ${name}`)
    const payload = await readFile(filename)
    const integrity = `sha512-${createHash('sha512').update(payload).digest('base64')}`
    assert.equal(integrity, EXPECTED_STAGED[name].integrity, `tarball SHA-512 mismatch for ${name}`)
    const verifiedTarball = join(tarballDirectory, EXPECTED_STAGED[name].resolved.split('/').at(-1))
    await writeFile(verifiedTarball, payload)
    assertRealpathContained(tarballDirectory, verifiedTarball)
    tarballs.push(verifiedTarball)
  }

  const npmHome = join(directory, 'npm-home')
  const npmCache = join(directory, 'npm-cache')
  await mkdir(npmHome)
  await mkdir(npmCache)
  const cacheSource = process.env.AGENT02A_NPM_CACHE_SOURCE
  if (cacheSource !== undefined) {
    await cp(realpathSync(cacheSource), join(npmCache, '_cacache'), { recursive: true })
  }
  const userNpmrc = join(directory, 'empty.user.npmrc')
  const globalNpmrc = join(directory, 'empty.global.npmrc')
  await writeFile(userNpmrc, '')
  await writeFile(globalNpmrc, '')
  const registry = 'https://registry.npmjs.org'
  const configArgs = [
    '--userconfig', userNpmrc, '--globalconfig', globalNpmrc,
    '--cache', npmCache, '--registry', registry,
  ]
  const env = {
    PATH: process.env.PATH, HOME: npmHome, NPM_CONFIG_USERCONFIG: userNpmrc,
    NPM_CONFIG_GLOBALCONFIG: globalNpmrc, NPM_CONFIG_CACHE: npmCache,
    NPM_CONFIG_REGISTRY: registry, NPM_CONFIG_AUDIT: 'false', NPM_CONFIG_FUND: 'false',
    NPM_CONFIG_UPDATE_NOTIFIER: 'false', NPM_CONFIG_IGNORE_SCRIPTS: 'true',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
  }
  const options = { cwd: target, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000, maxBuffer: 4 * 1024 * 1024 }
  let npmConfig
  try {
    npmConfig = JSON.parse(execFileSync('npm', ['config', 'list', '--json', ...configArgs], {
      ...options, encoding: 'utf8',
    }))
  } catch (error) {
    const failure = new Error(`AGENT-02A npm configuration failed (stderrBytes: ${Buffer.byteLength(error?.stderr ?? '')})`)
    failure.code = 'AGENT00_NPM_STAGING'
    throw failure
  }
  assert.equal(npmConfig.userconfig, userNpmrc)
  assert.equal(npmConfig.globalconfig, globalNpmrc)
  assert.equal(npmConfig.cache, npmCache)
  assert.equal(npmConfig.registry, `${registry}/`)
  const authEntries = Object.entries(npmConfig).filter(([key, value]) =>
    /(?:_auth|_authToken|_password|token|username|password)$/i.test(key)
    && value !== null && value !== undefined && value !== '')
  assert.deepEqual(authEntries, [])
  try {
    execFileSync('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund',
      ...cacheSource === undefined ? [] : ['--offline'], ...configArgs, ...tarballs,
    ], options)
  } catch (error) {
    const failure = new Error(`AGENT-02A verified tarball install failed (stderrBytes: ${Buffer.byteLength(error?.stderr ?? '')})`)
    failure.code = 'AGENT00_NPM_STAGING'
    throw failure
  }
  const versions = verifyStageLock(target, { localTarballs: true })
  assertRealpathContained(directory, target)
  return {
    directory: target,
    versions,
    npmIsolation: {
      mode: 'sha512-verified-local-tarballs-and-isolated-npm-install',
      freshNpmRun: true,
      emptyStageCreated: true,
      tarballSha512Verified: true,
      offlineCacheCopied: cacheSource !== undefined,
      lockIntegrityVerified: true,
      realpathContainmentVerified: true,
      authEntries: 0,
      registry,
    },
    modules: { codex: join(target, 'node_modules/@deepseek-ai/dsh-subagent-codex/lib/index.js') },
  }
}

async function stagePackages(directory) {
  if (process.env.AGENT02A_PROVIDER_TARBALL !== undefined || process.env.AGENT02A_CODEX_TARBALL !== undefined) {
    return stageVerifiedTarballs(directory)
  }
  const stage = await stageNativePackages(join(directory, 'stage'))
  const versions = verifyStageLock(stage.directory)
  assertRealpathContained(directory, stage.directory)
  return {
    ...stage,
    versions,
    npmIsolation: {
      ...stage.npmIsolation,
      mode: 'fresh-empty-stage-isolated-npm-install',
      freshNpmRun: true,
      emptyStageCreated: true,
      lockIntegrityAndResolvedVerified: true,
      manifestVersionsVerified: true,
      realpathContainmentVerified: true,
    },
  }
}

async function control(rpc, messages, request, timeoutMs = 120_000) {
  const sessionId = 'agent02a-shared-live-parent'
  const invocation = ++controlSequence
  const toolCallId = `agent02a-call-${invocation}`
  const operation = { ...request, controlCallId: String(invocation) }
  await rpc('session/prompt', {
    sessionId,
    contentBlocks: [{ type: 'text', text: `AGENT02A ${JSON.stringify(operation)}` }],
  })
  let timer
  let toolResultNotification
  const deadline = () => new Promise((_, reject) => {
    timer = setTimeout(() => {
      const failure = new Error('AGENT-02A control deadline exceeded')
      failure.code = 'AGENT00_SDK_TIMEOUT'
      reject(failure)
    }, timeoutMs)
  })
  try {
    toolResultNotification = await Promise.race([
      rpc.waitFor(message => message.method === 'session.event'
        && message.params?.sessionId === sessionId
        && message.params?.event?.type === 'tool/result'
        && message.params.event.data.message.toolCallId === toolCallId),
      deadline(),
    ])
  } finally {
    clearTimeout(timer)
  }
  const resultSequence = toolResultNotification.params.event.seq
  try {
    await Promise.race([
      rpc.waitFor(message => message.method === 'session.event'
        && message.params?.sessionId === sessionId
        && message.params?.event?.type === 'turn/end'
        && message.params.event.seq > resultSequence),
      deadline(),
    ])
  } finally {
    clearTimeout(timer)
  }
  const results = messages
    .filter(message => message.method === 'session.event' && message.params?.sessionId === sessionId)
    .map(message => message.params.event)
    .filter(event => event.type === 'tool/result' && event.data.message.toolCallId === toolCallId)
  assert.equal(results.length, 1, `exactly one control result for ${request.operation}`)
  const result = results[0]
  assert.ok(!result.data.isError, `control tool succeeded for ${request.operation} ${request.caseId}`)
  const text = result.data.message.content.find(block => block.type === 'text')?.text
  const parsed = JSON.parse(text)
  assert.equal(parsed.hostFailure, undefined,
    `host failure in ${request.operation} (${parsed.code ?? 'unknown'}; ${parsed.name ?? 'unknown'}; ${parsed.debug ?? 'none'})`)
  return parsed
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent02a-codex-'))
  let responses
  const supervisorProofs = []
  let nativeRanges = 'unknown'
  let fixturesClosed = false
  let primaryError

  try {
    const stage = await stagePackages(directory)
    responses = await startResponsesFixture(join(directory, 'responses-ready'))

    const workspaces = {}
    for (const name of ['a', 'b', 'permission', 'cancel', 'timeout', 'startup', 'broken']) {
      workspaces[name] = join(directory, `workspace-${name}`)
      await mkdir(workspaces[name], { recursive: true })
    }

    const codexHome = join(directory, 'codex-home')
    const codexUserHome = join(directory, 'codex-user-home')
    const codexXdg = join(directory, 'codex-xdg')
    const brokenCodexHome = join(directory, 'codex-home-broken')
    await mkdir(codexHome, { recursive: true })
    await mkdir(codexUserHome, { recursive: true })
    await mkdir(codexXdg, { recursive: true })
    await mkdir(brokenCodexHome, { recursive: true })

    await writeFile(join(codexHome, 'config.toml'), [
      'model = "fixture-native-default-model"',
      'model_provider = "fixture"',
      'approval_policy = "on-request"',
      'sandbox_mode = "read-only"',
      'disable_response_storage = true',
      'check_for_update_on_startup = false',
      '',
      '[model_providers.fixture]',
      'name = "AGENT-02A loopback"',
      `base_url = "${responses.baseUrl}"`,
      'env_key = "OPENAI_API_KEY"',
      'wire_api = "responses"',
      'requires_openai_auth = false',
      '',
      '[analytics]',
      'enabled = false',
      '',
    ].join('\n'))
    await writeFile(join(brokenCodexHome, 'config.toml'), [
      'model = "fixture-broken-model"',
      'model_provider = "provider-that-does-not-exist"',
      '',
    ].join('\n'))

    const codexEnv = {
      PATH: process.env.PATH,
      HOME: codexUserHome,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: codexXdg,
      OPENAI_API_KEY: EXPLICIT_CODEX_KEY,
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    }
    const brokenEnv = { ...codexEnv, CODEX_HOME: brokenCodexHome }

    const version = checkedVersion(cli, ['--version'], {
      cwd: directory, env: scrubbedEnv(directory), encoding: 'utf8', timeout: 10_000,
    }).trim()
    assert.equal(version, '0.4.0-alpha.1')

    const appResources = join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app', 'Contents/Resources')
    const patch = join(directory, 'agent02a-patch.json')
    await writeFile(patch, JSON.stringify([{
      insert: [
        {
          id: 'agent02a-parent-adapter',
          name: join(root, 'scripts/acceptance/agent-02a-parent.mjs'),
          config: { llmModule: join(appResources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js') },
        },
        {
          id: 'agent02a-control',
          name: join(root, 'scripts/acceptance/agent-02a-host.mjs'),
          config: {
            toolsModule: join(appResources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js'),
            nodeExecutable: process.execPath,
            nativeCodexModule: stage.modules.codex,
            workspaces: { a: workspaces.a, b: workspaces.b },
            explicitKeyMarker: EXPLICIT_CODEX_KEY,
            ambientKeyMarker: AMBIENT_KEY,
            ambientSecretMarker: AMBIENT_SECRET,
            temporaryRootPrefix: directory,
            debugErrors: process.env.AGENT02A_DEBUG === '1',
            instances: {
              default: {
                agentId: 'codex-default-agent',
                serviceName: 'agentCodexDefault',
                nativeConfig: {
                  providerName: 'codex-native-default', env: codexEnv, permissionMode: 'never', disposeGraceMs: 500,
                },
              },
              static: {
                agentId: 'codex-static-agent',
                serviceName: 'agentCodexStatic',
                nativeConfig: {
                  providerName: 'codex-native-static', model: 'fixture-static-model', env: codexEnv,
                  permissionMode: 'never', disposeGraceMs: 500,
                },
              },
              broken: {
                agentId: 'codex-broken-agent',
                serviceName: 'agentCodexBroken',
                nativeConfig: {
                  providerName: 'codex-native-broken', env: brokenEnv, permissionMode: 'never', disposeGraceMs: 300,
                },
              },
            },
          },
        },
      ],
    }]))

    const sdkEnv = {
      ...scrubbedEnv(directory),
      OPENAI_API_KEY: AMBIENT_KEY,
      AGENT02A_AMBIENT_SECRET: AMBIENT_SECRET,
    }

    const cases = {}
    const loopbackSummary = {}
    let currentStep = 'sdk-initialize'
    const runInspection = async (rpc, messages) => {
      currentStep = 'discover'
      for (const [key, expectedProvider] of [['default', 'codex-default-agent'], ['static', 'codex-static-agent']]) {
        const found = await control(rpc, messages, { operation: 'discover', caseId: `discover-${key}`, instanceKey: key })
        assert.equal(found.mounted, true)
        assert.equal(found.nativeRegistered, true)
        assert.equal(found.servicePresent, true)
        assert.equal(found.capabilitiesValid, true)
        assert.equal(found.capabilities.providerId, expectedProvider)
        assert.equal(found.capabilities.operations.explicitModel, 'unsupported')
        assert.equal(found.capabilities.operations.resume, 'unsupported')
        assert.equal(found.capabilities.operations.structuredEvents, 'unsupported')
        assert.equal(found.capabilities.operations.usage, 'unsupported')
        assert.equal(found.capabilities.operations.cost, 'unsupported')
        assert.deepEqual(found.capabilities.content, { text: true, image: false, resource: false })
        cases[`discover-${key}`] = { ok: true, providerId: found.capabilities.providerId, operations: found.capabilities.operations }
      }

      currentStep = 'default-run'
      const defaultRun = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'default-run', instanceKey: 'default', bindingKey: 'binding-codex-a',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_DEFAULT' }] },
      })
      assert.equal(defaultRun.accepted, true)
      assert.equal(defaultRun.settlement.resultValid, true)
      assert.equal(defaultRun.settlement.result.status, 'completed')
      assert.deepEqual(defaultRun.settlement.result.output, [{ type: 'text', text: 'CODEX_ANSWER:CODEX_DEFAULT' }])
      assert.equal(defaultRun.settlement.result.selectedModel, null)
      assert.equal(defaultRun.settlement.result.reportedModel, null)
      assert.equal(defaultRun.settlement.result.requestedModel, null)
      assert.equal(defaultRun.settlement.result.cleanup, 'quiescent')
      assert.equal(defaultRun.settlement.result.externalSession, null)
      assert.equal(defaultRun.settlement.result.usage.coverage, 'unknown')
      assert.equal(defaultRun.settlement.result.cost.coverage, 'unknown')
      assert.equal(defaultRun.eventsStatus, 'unsupported')
      assert.equal(defaultRun.settlement.processQuiescent, true)
      assert.deepEqual(defaultRun.processCwds, [workspaces.a])
      assert.equal(defaultRun.scopeWorkspaceId, 'ws-codex-a')
      assert.equal(defaultRun.scopePrincipal, 'owner-a')
      cases.defaultRun = defaultRun.settlement.result

      currentStep = 'static-run'
      const staticRun = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'static-run', instanceKey: 'static', bindingKey: 'binding-codex-b',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_STATIC' }] },
      })
      assert.equal(staticRun.accepted, true)
      assert.equal(staticRun.settlement.result.status, 'completed')
      assert.equal(staticRun.settlement.result.selectedModel, 'fixture-static-model')
      assert.equal(staticRun.settlement.result.reportedModel, null)
      assert.deepEqual(staticRun.settlement.result.output, [{ type: 'text', text: 'CODEX_ANSWER:CODEX_STATIC' }])
      assert.deepEqual(staticRun.processCwds, [workspaces.b])
      assert.equal(staticRun.scopeWorkspaceId, 'ws-codex-b')
      assert.equal(staticRun.scopePrincipal, 'owner-b')
      cases.staticRun = staticRun.settlement.result

      currentStep = 'fresh-threads'
      const first = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'fresh-first', instanceKey: 'default',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_FIRST' }] },
      })
      const second = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'fresh-second', instanceKey: 'default',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_SECOND' }] },
      })
      assert.equal(first.settlement.result.output[0].text, 'CODEX_ANSWER_FIRST')
      assert.equal(second.settlement.result.output[0].text, 'CODEX_ANSWER_SECOND')
      assert.notEqual(first.nativeRunId, second.nativeRunId)
      const secondRequest = responses.requests.filter(r => r.task === 'CODEX_SECOND').at(-1)
      assert.equal(secondRequest.texts.some(t => t.includes('CODEX_FIRST') || t.includes('CODEX_ANSWER_FIRST')), false)
      cases.freshThreads = { distinctNativeRunIds: true, secondRequestSawFirstTask: false }

      currentStep = 'concurrent'
      // Concurrent workspace bindings through trusted resolver only.
      const prepA = await control(rpc, messages, { operation: 'prepare', caseId: 'con-a', bindingKey: 'binding-codex-a', instanceKey: 'default', requestOverrides: { task: [{ type: 'text', text: 'CODEX_FIRST' }] } })
      const prepB = await control(rpc, messages, { operation: 'prepare', caseId: 'con-b', bindingKey: 'binding-codex-b', instanceKey: 'default', requestOverrides: { task: [{ type: 'text', text: 'CODEX_SECOND' }] } })
      const pair = await control(rpc, messages, {
        operation: 'concurrentPair', caseId: 'concurrent-workspaces', instanceKey: 'default', instanceKeyB: 'default',
        requestA: prepA.request, requestB: prepB.request,
      })
      assert.equal(pair.a.accepted && pair.b.accepted, true)
      assert.notEqual(pair.a.nativeRunId, pair.b.nativeRunId)
      assert.deepEqual(pair.a.processCwds, [workspaces.a])
      assert.deepEqual(pair.b.processCwds, [workspaces.b])
      assert.equal(pair.a.settlement.result.output[0].text, 'CODEX_ANSWER_FIRST')
      assert.equal(pair.b.settlement.result.output[0].text, 'CODEX_ANSWER_SECOND')
      assert.equal(pair.a.settlement.result.acceptedScope?.workspaceId ?? pair.a.scopeWorkspaceId, 'ws-codex-a')
      cases.concurrentWorkspaces = { cwdA: pair.a.processCwds[0] === workspaces.a, cwdB: pair.b.processCwds[0] === workspaces.b }

      currentStep = 'denials'
      // Denial matrix: zero process spawn and zero additional loopback model calls.
      const loopbackCountBefore = responses.requests.length
      const denials = []
      const denialChecks = [
        { key: 'explicit-per-call-model', instanceKey: 'static', requestOverrides: { model: 'fixture-static-model' }, expectCategory: ['unsupported', 'model-unauthorized'] },
        { key: 'strict-model-vs-static-null', instanceKey: 'static', policyMode: 'strict-static-model', expectCategory: ['model-unauthorized'] },
        { key: 'model-policy-denied', instanceKey: 'default', policyMode: 'model-denied', expectCategory: ['model-unauthorized'] },
        { key: 'agent-policy-denied', instanceKey: 'default', policyMode: 'agent-denied', expectCategory: ['agent-unauthorized'] },
        { key: 'scope-authorization-denied', instanceKey: 'default', policyMode: 'deny-authorization', expectCategory: ['denied'] },
        { key: 'scope-stale-authorization', instanceKey: 'default', policyMode: 'stale-authorization', expectCategory: ['denied'] },
        { key: 'caller-inference-locality-mismatch', instanceKey: 'default', requestOverrides: { locality: { execution: 'local', inference: 'local' } }, expectCategory: ['denied'] },
        { key: 'caller-execution-locality-mismatch', instanceKey: 'default', requestOverrides: { locality: { execution: 'remote', inference: null } }, expectCategory: ['denied'] },
        { key: 'trusted-inference-locality-mismatch', instanceKey: 'default', policyMode: 'inference-local-policy', expectCategory: ['denied'] },
        { key: 'trusted-inference-locality-unknown', instanceKey: 'default', policyMode: 'inference-unknown-policy', expectCategory: ['unknown'] },
        { key: 'image-task-block', instanceKey: 'default', requestOverrides: { task: [{ type: 'image', mediaType: 'image/png', data: 'AA==' }] }, expectCategory: ['unsupported'] },
        { key: 'resource-task-block', instanceKey: 'default', requestOverrides: { task: [{ type: 'resource', uri: 'file:///forbidden-local-resource', mimeType: 'text/plain' }] }, expectCategory: ['unsupported'] },
        { key: 'wrong-workspace-binding', instanceKey: 'default', requestOverrides: { workspaceBinding: { bindingId: 'binding-codex-b', revision: 'binding-rev-1', workspaceId: 'ws-codex-b' } }, expectCategory: ['denied'] },
      ]
      for (const item of denialChecks) {
        const prep = await control(rpc, messages, { operation: 'prepare', caseId: `prep-${item.key}`, instanceKey: item.instanceKey })
        const req = { ...prep.request, ...item.requestOverrides }
        const out = await control(rpc, messages, {
          operation: 'runOnce', caseId: `deny-${item.key}`, instanceKey: item.instanceKey, request: req, policyMode: item.policyMode,
        })
        assert.equal(out.accepted, false, `${item.key} unexpectedly accepted`)
        assert.ok(item.expectCategory.includes(out.category), `${item.key} category ${out.category}`)
        assert.equal(out.spawnDelta, 0, `${item.key} spawnDelta`)
        assert.equal(out.lifecycleDelta, 0, `${item.key} lifecycleDelta`)
        denials.push({ key: item.key, category: out.category, spawnDelta: out.spawnDelta, lifecycleDelta: out.lifecycleDelta })
      }

      // Cross-owner scope ticket substitution and raw caller path smuggling.
      const basePrep = await control(rpc, messages, { operation: 'prepare', caseId: 'cross-base', instanceKey: 'default' })
      const crossTicket = {
        ...basePrep.request.scopeTicket,
        principal: { ...basePrep.request.scopeTicket.principal, subjectId: 'owner-b' },
      }
      for (const [key, extra] of [
        ['cross-owner-ticket', { scopeTicket: crossTicket }],
        ['raw-cwd-path-field', { cwd: workspaces.b, path: workspaces.b }],
      ]) {
        const out = await control(rpc, messages, {
          operation: 'runOnce', caseId: `deny-${key}`, instanceKey: 'default',
          request: { ...basePrep.request, requestId: `req-${key}`, ...extra },
        })
        assert.equal(out.accepted, false, key)
        assert.equal(out.spawnDelta, 0, `${key} spawnDelta`)
        assert.ok(['denied', 'invalid-request'].includes(out.category), `${key} ${out.category}`)
        denials.push({ key, category: out.category, spawnDelta: out.spawnDelta, lifecycleDelta: out.lifecycleDelta })
      }

      assert.equal(responses.requests.length, loopbackCountBefore, 'denied requests must not reach loopback model endpoint')
      cases.denials = denials

      currentStep = 'disclosure'
      // Disclosure gate blocks output after acceptAgentResult when policy or current authority denies.
      for (const [key, overrides, policyMode] of [
        ['disclosure-text-denied', { disclosurePolicy: { content: { text: false, image: false, resource: false }, includeUsage: false, includeCost: false } }, 'normal'],
        ['disclosure-revoked-authority', {}, 'revoke-before-disclose'],
      ]) {
        const out = await control(rpc, messages, {
          operation: 'runOnce', caseId: key, instanceKey: 'default', requestOverrides: { task: [{ type: 'text', text: 'CODEX_DEFAULT' }], ...overrides }, policyMode,
        })
        assert.equal(out.accepted, true)
        assert.equal(out.settlement.result.status, 'failed')
        assert.equal(out.settlement.result.stopReason, 'denied')
        assert.equal(out.settlement.result.error.category, 'denied')
        assert.deepEqual(out.settlement.result.output, [])
        assert.equal(out.settlement.resultValid, true)
        assert.ok(!JSON.stringify(out.settlement.result).includes('CODEX_ANSWER'))
        cases[key] = out.settlement.result
      }

      currentStep = 'permission'
      // Real unattended permission denial under native permissionMode never.
      const permission = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'permission-run', instanceKey: 'default', bindingKey: 'binding-codex-b',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_PERMISSION' }] },
      })
      assert.equal(permission.accepted, true)
      assert.equal(permission.settlement.result.status, 'completed')
      assert.deepEqual(permission.settlement.result.output, [{ type: 'text', text: 'CODEX_PERMISSION_DENIED_FINAL' }])
      const permissionRequests = responses.requests.filter(r => r.task === 'CODEX_PERMISSION')
      assert.equal(permissionRequests.length, 2)
      assert.equal(existsSync(join(workspaces.b, 'approval-side-effect')), false)
      assert.equal(existsSync(join(directory, 'approval-side-effect')), false)
      cases.permission = { status: 'completed', requestCount: permissionRequests.length, markerCreated: false }

      currentStep = 'service-error'
      // Real remote 503 sanitized failure classification.
      const serviceError = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'service-error-run', instanceKey: 'default',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_SERVICE_ERROR' }] },
      }, 180_000)
      assert.equal(serviceError.accepted, true)
      assert.equal(serviceError.settlement.result.status, 'failed')
      assert.equal(serviceError.settlement.result.stopReason, 'error')
      assert.ok(['unavailable', 'transport', 'remote-limit', 'unknown'].includes(serviceError.settlement.result.error.category), serviceError.settlement.result.error.category)
      assert.equal(serviceError.settlement.resultValid, true)
      assert.ok(!JSON.stringify(serviceError.settlement.result).includes('AGENT00_PRIVATE_CANARY'))
      assert.ok(!JSON.stringify(serviceError.settlement.result).includes('/private/agent00'))
      cases.serviceError = {
        status: serviceError.settlement.result.status,
        category: serviceError.settlement.result.error.category,
        cleanup: serviceError.settlement.result.cleanup,
        processQuiescent: serviceError.settlement.processQuiescent,
      }

      currentStep = 'broken-startup'
      // Native startup failure before publication (missing model provider in isolated config).
      const broken = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'broken-startup-run', instanceKey: 'broken', bindingKey: 'binding-codex-b',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_DEFAULT' }] },
      }, 90_000)
      assert.equal(broken.accepted, false)
      assert.ok(broken.category !== null && broken.code === null, JSON.stringify({ category: broken.category, code: broken.code }))
      assert.ok(broken.spawnDelta >= 0)
      assert.equal(broken.lifecycleDelta, 0)
      cases.brokenStartup = broken

      currentStep = 'startup-abort'
      // Startup cancellation during initialize/thread-start via caller signal.
      const startupAborts = []
      for (const abortAfterMs of [0, 1]) {
        const startupAbort = await control(rpc, messages, {
          operation: 'startupAbort', caseId: `startup-abort-${abortAfterMs}`, instanceKey: 'default', abortAfterMs,
          requestOverrides: { task: [{ type: 'text', text: 'CODEX_DEFAULT' }] },
        }, 60_000)
        assert.equal(startupAbort.acceptedLate === true, false)
        assert.equal(startupAbort.category, 'cancelled')
        assert.equal(startupAbort.ownedAllExited, true)
        assert.equal(startupAbort.lifecycleDelta, 0)
        startupAborts.push({ branch: 'pre-publication-rejected', abortAfterMs, category: startupAbort.category, ownedAllExited: true })
      }
      assert.ok(startupAborts.some(item => item.branch === 'pre-publication-rejected'), 'at least one pre-publication abort')
      cases.startupAborts = startupAborts

      currentStep = 'cancel'
      // Cross-run control denial plus real cancel on held turn.
      const heldCancel = await control(rpc, messages, {
        operation: 'start', caseId: 'cancel-held-a', instanceKey: 'default', bindingKey: 'binding-codex-a',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_HOLD' }] },
      })
      assert.equal(heldCancel.accepted, true)
      await waitFor(join(directory, 'responses-ready', 'CODEX_HOLD.json'))
      const heldPeer = await control(rpc, messages, {
        operation: 'start', caseId: 'cancel-held-b', instanceKey: 'default', bindingKey: 'binding-codex-b',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_HOLD' }] },
      })
      assert.equal(heldPeer.accepted, true)
      const crossControl = await control(rpc, messages, {
        operation: 'crossRunControl', caseId: 'cancel-held-a', otherCaseId: 'cancel-held-b',
      })
      assert.equal(crossControl.ok, false)
      assert.equal(crossControl.category, 'denied')
      const cancelled = await control(rpc, messages, { operation: 'result', caseId: 'cancel-held-a', cancel: true })
      assert.equal(cancelled.result.status, 'cancelled')
      assert.equal(cancelled.result.stopReason, 'cancelled')
      assert.equal(cancelled.result.error.category, 'cancelled')
      assert.equal(cancelled.result.cleanup, 'quiescent')
      assert.equal(cancelled.processQuiescent, true)
      assert.deepEqual(cancelled.nativeEndStopReasons, ['aborted'])
      assert.equal(cancelled.nativeEndCount, 1)
      cases.crossRunControl = crossControl
      cases.cancel = { result: cancelled.result, nativeEndStopReasons: cancelled.nativeEndStopReasons, processQuiescent: cancelled.processQuiescent }
      await control(rpc, messages, { operation: 'result', caseId: 'cancel-held-b', cancel: true })

      currentStep = 'timeout'
      // Real trusted wall-clock deadline while CODEX_DEADLINE turn is in-flight.
      const heldTimeout = await control(rpc, messages, {
        operation: 'start', caseId: 'deadline-held', instanceKey: 'default',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_DEADLINE' }], deadlineMs: Date.now() + 5_000 },
      })
      assert.equal(heldTimeout.accepted, true)
      await waitFor(join(directory, 'responses-ready', 'CODEX_DEADLINE.json'))
      const timedOut = await control(rpc, messages, { operation: 'result', caseId: 'deadline-held' }, 60_000)
      assert.equal(timedOut.result.status, 'timeout')
      assert.equal(timedOut.result.stopReason, 'deadline')
      assert.equal(timedOut.result.error.category, 'timeout')
      assert.equal(timedOut.result.cleanup, 'quiescent')
      assert.equal(timedOut.processQuiescent, true)
      assert.deepEqual(timedOut.nativeEndStopReasons, ['aborted'])
      cases.timeout = { result: timedOut.result, nativeEndStopReasons: timedOut.nativeEndStopReasons }

      currentStep = 'load-unload'
      // Independent unload disables native provider and neutral service; remount restores.
      const beforeUnload = responses.requests.length
      const unloaded = await control(rpc, messages, { operation: 'unmount', caseId: 'unmount-static', instanceKey: 'static' })
      assert.equal(unloaded.unmounted, true)
      assert.equal(unloaded.nativeRegistered, false)
      assert.equal(unloaded.servicePresent, false)
      const afterUnloadDiscover = await control(rpc, messages, { operation: 'discover', caseId: 'discover-unloaded', instanceKey: 'static' })
      assert.equal(afterUnloadDiscover.mounted, false)
      assert.equal(afterUnloadDiscover.nativeRegistered, false)
      const rejectedAfterUnload = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'after-unload-run', instanceKey: 'static',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_STATIC' }] },
      })
      assert.equal(rejectedAfterUnload.accepted, false)
      assert.equal(rejectedAfterUnload.spawnDelta, 0)
      assert.equal(responses.requests.length, beforeUnload)
      const remounted = await control(rpc, messages, { operation: 'remount', caseId: 'remount-static', instanceKey: 'static' })
      assert.equal(remounted.mounted && remounted.nativeRegistered, true)
      const afterRemount = await control(rpc, messages, {
        operation: 'runOnce', caseId: 'after-remount-run', instanceKey: 'static',
        requestOverrides: { task: [{ type: 'text', text: 'CODEX_STATIC' }] },
      })
      assert.equal(afterRemount.accepted, true)
      assert.equal(afterRemount.settlement.result.status, 'completed')
      assert.equal(afterRemount.settlement.result.selectedModel, 'fixture-static-model')
      cases.loadUnload = {
        unloaded, afterUnloadDiscover: { mounted: false }, rejectedSpawnDelta: rejectedAfterUnload.spawnDelta,
        remountedCompleted: true,
      }

      currentStep = 'final-environment'
      const finalEnvironment = await control(rpc, messages, { operation: 'environmentProbe', caseId: 'final-environment' })
      assert.deepEqual(finalEnvironment, {
        ambientCredentialAbsent: true,
        hasExplicitSyntheticKey: true,
        usesTemporaryHome: true,
      })
      cases.finalEnvironment = finalEnvironment

      currentStep = 'final-processes'
      const finalProcesses = await control(rpc, messages, { operation: 'processes', caseId: 'final-processes' })
      assert.equal(finalProcesses.quiescence.status, 'quiescent')
      assert.equal(finalProcesses.quiescence.allExitObserved, true)
      nativeRanges = 'quiescent'

      assert.equal(finalProcesses.acceptedCount, 14)
      assert.equal(finalProcesses.acceptedRuns.length, ACCEPTED_CASE_MANIFEST.length)
      assert.deepEqual(
        finalProcesses.acceptedRuns.map(item => item.caseId).sort(),
        ACCEPTED_CASE_MANIFEST.map(item => item.caseId).sort(),
      )
      const acceptedByCase = new Map(finalProcesses.acceptedRuns.map(item => [item.caseId, item]))
      for (const expected of ACCEPTED_CASE_MANIFEST) {
        const actual = acceptedByCase.get(expected.caseId)
        assert.ok(actual, `missing accepted manifest case ${expected.caseId}`)
        assert.equal(actual.agentId, expected.instanceKey === 'static' ? 'codex-static-agent' : 'codex-default-agent')
        assert.equal(actual.nativeProviderName, expected.instanceKey === 'static' ? 'codex-native-static' : 'codex-native-default')
        assert.equal(actual.acceptedScope.bindingId, expected.bindingKey)
        assert.equal(actual.acceptedScope.workspaceId, expected.bindingKey === 'binding-codex-a' ? 'ws-codex-a' : 'ws-codex-b')
        assert.equal(actual.acceptedScope.principal.subjectId, expected.bindingKey === 'binding-codex-a' ? 'owner-a' : 'owner-b')
        assert.equal(actual.parentSessionId, actual.acceptedScope.parentSession.id)
        assert.ok(actual.runId && actual.requestId && actual.nativeRunId && actual.nativeLifecycleRunId)
        const nativeStart = finalProcesses.lifecycle.find(event => event.kind === 'start' && event.runId === actual.nativeLifecycleRunId)
        assert.ok(nativeStart)
        assert.equal(nativeStart.childId, actual.nativeRunId)
        assert.equal(nativeStart.parentSessionId, actual.acceptedScope.parentSession.id)
      }
      const lifecycleCheck = assertExternalLifecycle(finalProcesses.lifecycle, finalProcesses.acceptedNativeIds, 14)
      assert.equal(lifecycleCheck.started, 14)
      for (const event of finalProcesses.lifecycle) {
        assert.ok(['codex-native-default', 'codex-native-static'].includes(event.provider), event.provider)
      }
      const codexManifest = JSON.parse(await readFile(join(stage.directory, 'node_modules/@openai/codex/package.json'), 'utf8'))
      const expectedCodexWrapper = join(stage.directory, 'node_modules/@openai/codex', codexManifest.bin.codex)
      assertRealpathContained(stage.directory, expectedCodexWrapper)
      for (const record of finalProcesses.records) {
        assert.deepEqual(Object.keys(record).sort(), ['argv', 'cwd', 'outcome'])
        assert.equal(realpathSync(record.argv[1]), realpathSync(expectedCodexWrapper))
        assert.deepEqual(record.argv.slice(2), ['app-server', '--stdio'])
      }
      assert.equal(messages.filter(m => m.method === 'subagent.started').length, 0)
      assert.equal(messages.filter(m => m.method === 'subagent.finished').length, 0)

      loopbackSummary.count = responses.requests.length
      loopbackSummary.defaultModelUsed = responses.requests.filter(r => r.task === 'CODEX_DEFAULT').every(r => r.model === 'fixture-native-default-model')
      loopbackSummary.staticModelUsed = responses.requests.filter(r => r.task === 'CODEX_STATIC').every(r => r.model === 'fixture-static-model')
      loopbackSummary.allUsedExplicitSyntheticBearer = responses.requests.every(r => r.authorization === `Bearer ${EXPLICIT_CODEX_KEY}`)
      assert.equal(loopbackSummary.defaultModelUsed, true)
      assert.equal(loopbackSummary.staticModelUsed, true)
      assert.equal(loopbackSummary.allUsedExplicitSyntheticBearer, true)

      return {
        lifecycleCheck, processes: { count: finalProcesses.count, quiescence: finalProcesses.quiescence.status },
        loopbackSummary,
        sdkExternalNotifications: 0,
      }
    }
    let sdk
    try {
      sdk = await runSdk({
        directory, patch, env: sdkEnv, timeoutMs: 600_000, inspectTimeoutMs: 480_000,
      }, async (rpc, messages) => {
        try {
          return await runInspection(rpc, messages)
        } catch (error) {
          if (process.env.AGENT02A_DEBUG === '1') {
            try {
              assertPublicSafe(error?.message)
              console.error(`inner assertion at ${currentStep}: ${String(error?.message).slice(0, 800)}`)
            } catch {
              console.error(`inner assertion at ${currentStep} contained a canary`)
            }
          }
          throw error
        }
      })
    } catch (error) {
      if (process.env.AGENT02A_DEBUG === '1' && error?.cleanup) supervisorProofs.push(error.cleanup)
      console.error(`AGENT-02A failing step: ${currentStep}`)
      if (error?.cleanup) console.error(`fault supervisor cleanup: groupEmpty=${error.cleanup.groupEmpty} escalation=${error.cleanup.escalation}`)
      throw error
    }

    supervisorProofs.push(sdk.cleanup)
    assert.equal(sdk.cleanup.groupEmpty, true)
    assertPublicSafe(cases, sdk.messages, sdk.stderr)
    assert.ok(!sdk.stderr.includes('AGENT02A_AMBIENT_MUST_BE_SCRUBBED'))
    assert.ok(!JSON.stringify(cases).includes(AMBIENT_KEY))
    assert.ok(!JSON.stringify(sdk.messages).includes(AMBIENT_KEY))

    return {
      status: 'passed',
      runtime: { node: process.version, dsh: version, codex: stage.versions['@openai/codex'].version, provider: stage.versions['@deepseek-ai/dsh-subagent-codex'].version },
      defaultAppPackages: [installedPackageStatus('@deepseek-ai/dsh-subagent-codex'), installedPackageStatus('@openai/codex')],
      stagedPackages: stage.versions,
      npmIsolation: stage.npmIsolation,
      loopbackSummary: sdk.value.loopbackSummary,
      lifecycle: sdk.value.lifecycleCheck,
      processes: sdk.value.processes,
      sdkExternalNotifications: sdk.value.sdkExternalNotifications,
      cases,
      supervisor: { outcome: sdk.cleanup.outcome, groupEmpty: sdk.cleanup.groupEmpty, escalation: sdk.cleanup.escalation },
    }
  } catch (error) {
    primaryError = error
    if (error?.cleanup && !supervisorProofs.includes(error.cleanup)) supervisorProofs.push(error.cleanup)
    throw error
  } finally {
    try {
      await responses?.close()
      fixturesClosed = true
    } catch {
      console.error('AGENT-02A Responses fixture cleanup failed')
    }
    await cleanupTemporaryRoot(directory, {
      supervisors: supervisorProofs, nativeRanges, fixturesClosed, directClientsClosed: 'not-applicable',
    }, { expectedFault: primaryError !== undefined })
  }
}

await main().then(report => {
  console.log(JSON.stringify(report, null, 2))
}).catch(reportTopLevelFailure)
