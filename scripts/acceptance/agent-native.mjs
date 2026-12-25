import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startResponsesFixture } from './agent-00-fixture.mjs'
import { startNativeChatFixture } from './agent-native-fixture.mjs'
import {
  assertExternalLifecycle,
  assertPublicSafe,
  checkedVersion,
  cleanupTemporaryRoot,
  reportTopLevelFailure,
  resources,
  scrubbedEnv,
  waitFor,
} from './agent-00-sdk.mjs'
import { runComposeSdk } from './agent-compose-sdk.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const kimi = process.env.AGENT02B_KIMI_BIN || '/opt/homebrew/bin/kimi'
const codexKey = 'sk-agent-native-synthetic-codex'
const kimiKey = 'sk-agent-native-synthetic-kimi'
const ambientKey = 'sk-agent-native-ambient-must-not-reach-child'
const CODEX_CONCURRENT_TASK = 'CODEX_FIRST'
const CODEX_SEPARATE_TASK = 'CODEX_SECOND'
const KIMI_CONCURRENT_TASK = 'KIMI_CONCURRENT_PLAN'
const KIMI_SEPARATE_TASK = 'KIMI_NATIVE_SINGLE'
const EXPECTED_PACKAGES = {
  '@openai/codex': '0.180.0',
  '@agentclientprotocol/sdk': '1.4.0',
}
const AGENTS = {
  codex: {
    id: 'codex', routeId: 'codex', provider: 'codex-native', tool: 'subagent_codex',
    adapter: 'codex', runtime: 'codex', descriptorRuntime: 'codex', explicitModel: 'supported',
    model: 'fixture-native-default-model', modelSource: 'fixed', task: 'edit',
  },
  kimi: {
    id: 'kimi-code', routeId: 'kimi-code', provider: 'kimi-acp-native', tool: 'subagent_kimi',
    adapter: 'kimi-code', runtime: 'acp', descriptorRuntime: 'kimi-code-cli', explicitModel: 'unsupported',
    model: 'fixture/model-a', modelSource: 'default', task: 'plan',
  },
}
const HANDOFF_SECTIONS = ['work_id', 'role', 'objective', 'allowed_files', 'relevant_references', 'current_state',
  'verified_evidence', 'constraints', 'acceptance', 'next_action', 'output_contract']
const CODEX_HANDOFF_MARKER = 'AGENT_HANDOFF_01_CODEX_TASK'
const KIMI_HANDOFF_MARKER = 'KIMI_HANDOFF_01_TASK'

function buildHandoffPrompt(marker) {
  return [
    'work_id: prompt-c03-handoff',
    'role: review',
    `objective: 把这段多行、Unicode 结构化交接原样送达 ${marker} 对应的运行时，不修改任何生产文件。`,
    'allowed_files: none (read-only)',
    '',
    'relevant_references:',
    '- `scripts/acceptance/agent-native.mjs`（仅作背景引用）',
    '',
    'current_state:',
    '当前处于一次性合成验收环境；已知事实包括中文「引号」、全角符号ＡＢＣ、重音字符 café、希腊字母 αβγ 与 emoji 🧪。',
    '第二行保留前导空格：  indented line；并保留一个真实制表符：\t(tab)。',
    '',
    'verified_evidence:',
    '- 既有聚焦测试已验证节注册与释放；本次验收只证明原始提示送达。',
    '',
    'constraints:',
    '- 保持调用者 cwd 与同一父 Session 绑定，沿用 descriptionPrefix。',
    '- 禁止访问真实账户、真实端点或凭据；不要执行 shell 命令。',
    '- 保留以下 fenced block 的换行与符号：',
    '  ```text',
    `  交接片段：${marker}`,
    '  第二行 / 特殊字符 <>&\\"',
    '  ```',
    '',
    'acceptance:',
    '合成运行时收到的用户提示逐字符等于本提示（不增删空格或换行）。',
    '',
    `next_action: 确认收到标记 ${marker} 并结束本轮，不要复述全文。`,
    '',
    'output_contract: 最终回复只是回执，不能替代对接收到的原始提示的核验。',
  ].join('\n')
}

const CODEX_HANDOFF_PROMPT = buildHandoffPrompt(CODEX_HANDOFF_MARKER)
const KIMI_HANDOFF_PROMPT = buildHandoffPrompt(KIMI_HANDOFF_MARKER)
const KIMI_HANDOFF_DIGEST = createHash('sha256').update(KIMI_HANDOFF_PROMPT).digest('hex').slice(0, 16)
let controlSequence = 0
let callSequence = 0

function progress(message) {
  if (process.env.AGENT00_PROGRESS === '1') console.error(`AGENT-NATIVE ${message}`)
}

function eventText(event) {
  const message = event.data?.message ?? event.data
  return message?.content?.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') ?? ''
}

function eventContent(event) {
  return (event.data?.message ?? event.data)?.content ?? []
}

function eventSource(event) {
  return (event.data?.message ?? event.data)?.source
}

function toolIsError(event) {
  return event.data.isError === true || event.data.message?.isError === true
}

function sessionEvents(messages, sessionId) {
  return messages.filter(message => message.method === 'session.event'
    && message.params?.sessionId === sessionId).map(message => message.params.event)
}

function toolEvent(messages, sessionId, callId) {
  const results = sessionEvents(messages, sessionId).filter(event => event.type === 'tool/result'
    && event.data.message.toolCallId === callId)
  assert.equal(results.length, 1, `exactly one tool result for ${callId}`)
  return results[0]
}

function settlementEvents(messages, sessionId) {
  return sessionEvents(messages, sessionId).filter(event => event.type === 'user/message'
    && eventSource(event)?.kind === 'subagent-settled')
}

function exactClosingText(event) {
  const content = eventContent(event)
  assert.equal(content[1]?.type, 'text')
  assert.equal(content[1]?.text, 'Its closing message:')
  assert.equal(content.length, 3, 'one exact closing block and no structured result or diagnostic')
  assert.equal(content[2]?.type, 'text')
  return content[2].text
}

async function waitForTool(rpc, messages, sessionId, callId) {
  await rpc.waitFor(message => message.method === 'session.event'
    && message.params?.sessionId === sessionId
    && message.params?.event?.type === 'tool/result'
    && message.params.event.data.message.toolCallId === callId)
  return toolEvent(messages, sessionId, callId)
}

async function invokeTool(rpc, messages, { sessionId, caseId, tool, args, wait = true }) {
  const callId = `agent-native-call-${++callSequence}`
  await rpc('session/prompt', {
    sessionId,
    contentBlocks: [{ type: 'text', text: `AGENTCOMPOSE ${JSON.stringify({
      operation: 'nativeCall', caseId, callId, tool, args,
    })}` }],
  })
  const result = await waitForTool(rpc, messages, sessionId, callId)
  if (wait) await rpc('session/wait', { sessionId })
  return { callId, result }
}

async function control(rpc, messages, operation) {
  progress(`control ${operation.operation} ${operation.caseId}`)
  const sequence = ++controlSequence
  const sessionId = `agent-native-control-${sequence}`
  const { result } = await invokeTool(rpc, messages, {
    sessionId, caseId: operation.caseId, tool: 'agentnative_control', args: operation,
  })
  assert.ok(!toolIsError(result), `control ${operation.operation} failed`)
  return JSON.parse(eventText(result))
}

async function prepareParent(rpc, sessionId, cwd) {
  const selected = await rpc('session/working-directory/set', { sessionId, path: cwd })
  assert.equal(realpathSync(selected.cwd), realpathSync(cwd))
}

function assertNoRoute(selection) {
  assert.equal(selection.route, null)
  assert.equal(selection.agentRoute, null)
  assert.equal(selection.selectedAgent, null)
  assert.equal(selection.recommendationId, null)
  assert.equal(selection.descriptionPrefix, undefined)
}

function assertHandoffContractPrompt(prompt, marker) {
  assert.ok(prompt.includes(marker))
  assert.ok(/[\u4e00-\u9fff]/.test(prompt))
  assert.ok(prompt.includes('\n') && prompt.includes('`') && prompt.includes('\t'))
  const lines = prompt.split('\n')
  const positions = HANDOFF_SECTIONS.map(field => lines.findIndex(line => line === field || line.startsWith(field + ':')))
  assert.ok(positions.every(position => position >= 0))
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b))
}

function assertListing(listing) {
  assert.equal(Array.isArray(listing.agents), true)
  for (const agent of Object.values(AGENTS)) {
    const row = listing.agents.find(candidate => candidate.id === agent.routeId)
    assert.ok(row, `missing list_available_agents row for ${agent.routeId}`)
    assert.equal(row.enabled, true)
    assert.equal(row.discovery, 'available')
    assert.equal(row.execution, 'requires-adapter-authorization')
    assert.equal(row.providerId, agent.id)
    assert.equal(row.provider, agent.provider)
    assert.equal(row.toolName, agent.tool)
    assert.equal(row.staticModel, agent.model)
    assert.equal(row.capabilities.content.text, true)
    assert.equal(row.capabilities.content.image, false)
    assert.equal(row.capabilities.operations.explicitModel, agent.explicitModel)
    for (const operation of ['resume', 'structuredEvents', 'usage', 'cost']) {
      assert.equal(row.capabilities.operations[operation], 'unsupported', `${agent.routeId}.${operation}`)
    }
    for (const limitation of ['one-shot', 'host-owned-execution']) {
      assert.ok(row.limitations.includes(limitation), `${agent.routeId} limitation ${limitation}`)
    }
  }
}

function assertRoute(selection, agent) {
  assert.equal(selection.route, null)
  assert.deepEqual(selection.agentRoute, {
    agentId: agent.routeId,
    providerId: agent.id,
    provider: agent.provider,
    toolName: agent.tool,
    runtime: agent.runtime,
    model: agent.model,
    modelSource: agent.modelSource,
    staticModel: agent.model,
    revision: 'default',
  })
  assert.equal(selection.selectedAgent, agent.routeId)
  assert.equal(selection.selectedModel, agent.model)
  assert.match(selection.descriptionPrefix, /^\[route-/)
}

async function selectFlow(rpc, messages, { sessionId, cwd, agent, caseId }) {
  await prepareParent(rpc, sessionId, cwd)
  const listingResult = await invokeTool(rpc, messages, {
    sessionId, caseId: `${caseId}-list`, tool: 'list_available_agents', args: {},
  })
  assert.ok(!toolIsError(listingResult.result))
  const listing = JSON.parse(eventText(listingResult.result))
  assertListing(listing)
  const selectionResult = await invokeTool(rpc, messages, {
    sessionId, caseId: `${caseId}-select`, tool: 'select_subagent_model', args: {
      workId: `AGENT02C_${caseId.replaceAll('-', '_')}`,
      task: agent.task,
      summary: `Synthetic ${caseId} ordinary-static Host delegation`,
      tokens: 8192,
      tools: false,
      images: false,
      localOnly: false,
      strictAgent: agent.routeId,
      ...(agent.task === 'edit' ? { editScope: 'routine' } : {}),
    },
  })
  assert.ok(!toolIsError(selectionResult.result))
  const selection = JSON.parse(eventText(selectionResult.result))
  assertRoute(selection, agent)
  return selection
}

async function startNative(rpc, messages, {
  caseId, sessionId, tool, name, prompt, descriptionPrefix, extraArgs = {},
}) {
  progress(`native ${caseId} ${tool}`)
  const description = descriptionPrefix ? `${descriptionPrefix} ${caseId}` : caseId
  const { callId, result } = await invokeTool(rpc, messages, {
    sessionId, caseId, tool,
    args: { description, name, prompt, ...extraArgs }, wait: false,
  })
  return { caseId, sessionId, tool, name, callId, acknowledgement: result }
}

async function finishNative(rpc, messages, started, expectedText) {
  assert.ok(!toolIsError(started.acknowledgement), `native start ${started.caseId} failed`)
  assert.equal(eventText(started.acknowledgement), `started subagent ${started.name}`)
  assert.equal(eventText(started.acknowledgement).includes(expectedText), false)
  await rpc('session/wait', { sessionId: started.sessionId })
  const completions = settlementEvents(messages, started.sessionId)
  assert.equal(completions.length, 1, `one separate completion for ${started.caseId}`)
  const completion = completions[0]
  assert.ok(completion.seq > started.acknowledgement.seq, 'completion must follow activation acknowledgement')
  assert.equal(eventSource(completion).stopReason, 'completed')
  assert.ok(eventSource(completion).senderSessionId)
  assert.equal(exactClosingText(completion), expectedText)
  return { ...started, completion, finalText: expectedText }
}

function assertCleanSnapshot(snapshot) {
  assert.deepEqual(snapshot.providers, { 'codex-native': false, 'kimi-acp-native': false })
  assert.deepEqual(Object.values(snapshot.tools).map(tool => tool.registered), [false, false])
  assert.deepEqual(snapshot.services, { agentProviders: false, agentExecution: false })
  assert.equal(snapshot.processCount, 0)
  assert.equal(snapshot.activeProcessCount, 0)
  assert.equal(snapshot.lifecycleCount, 0)
}

function assertMissingPackage(result) {
  assert.equal(result.hostFailure, true)
  assert.equal(typeof result.error.name, 'string')
  assertCleanSnapshot(result.snapshot)
}

function assertDiscovery(discovery) {
  assert.equal(discovery.length, 2)
  for (const agent of Object.values(AGENTS)) {
    const row = discovery.find(candidate => candidate.id === agent.id)
    assert.ok(row, `missing discovery for ${agent.id}`)
    assert.equal(row.enabled, true)
    assert.equal(row.provider, agent.provider)
    assert.equal(row.staticModel, agent.model)
    assert.equal(row.execution, 'requires-adapter-authorization')
    assert.equal(row.executionMode, 'host')
    assert.equal(row.fallback, 'none')
    assert.equal(row.capabilities.providerId, agent.id)
    assert.equal(row.capabilities.content.text, true)
    assert.equal(row.capabilities.content.image, false)
    assert.equal(row.capabilities.content.resource, false)
    assert.equal(row.capabilities.operations.submit, 'supported')
    assert.equal(row.capabilities.operations.finalResult, 'supported')
    assert.equal(row.capabilities.operations.explicitModel, agent.explicitModel)
    for (const operation of ['resume', 'structuredEvents', 'usage', 'cost']) {
      assert.equal(row.capabilities.operations[operation], 'unsupported', `${agent.id}.${operation}`)
    }
    for (const limitation of ['host-owned-execution']) {
      assert.ok(row.capabilities.limitations.includes(limitation), `${agent.id} limitation ${limitation}`)
    }
  }
}

function npmEnvironment(directory) {
  const npmHome = join(directory, 'npm-home')
  const userconfig = join(directory, 'empty.user.npmrc')
  const globalconfig = join(directory, 'empty.global.npmrc')
  const cache = join(directory, 'npm-cache')
  const registry = 'https://registry.npmjs.org'
  return {
    npmHome, userconfig, globalconfig, cache, registry,
    configArgs: ['--userconfig', userconfig, '--globalconfig', globalconfig, '--cache', cache, '--registry', registry],
    env: {
      PATH: process.env.PATH, HOME: npmHome, NPM_CONFIG_USERCONFIG: userconfig,
      NPM_CONFIG_GLOBALCONFIG: globalconfig, NPM_CONFIG_CACHE: cache,
      NPM_CONFIG_REGISTRY: registry, NPM_CONFIG_AUDIT: 'false', NPM_CONFIG_FUND: 'false',
      NPM_CONFIG_UPDATE_NOTIFIER: 'false', NPM_CONFIG_IGNORE_SCRIPTS: 'true',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    },
  }
}

async function installPackedPlugin(directory) {
  const npm = npmEnvironment(directory)
  await mkdir(npm.npmHome, { recursive: true })
  await mkdir(npm.cache, { recursive: true })
  await writeFile(npm.userconfig, '')
  await writeFile(npm.globalconfig, '')
  const runNpm = (step, args, cwd = directory) => {
    try {
      return execFileSync('npm', args, {
        cwd, env: npm.env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
        timeout: 900_000, maxBuffer: 4 * 1024 * 1024,
      })
    } catch (error) {
      const failure = new Error(`AGENT-NATIVE npm ${step} failed (exitStatus: ${Number.isInteger(error?.status) ? error.status : 'unknown'}; stderrBytes: ${Buffer.byteLength(error?.stderr ?? '')})`)
      failure.code = 'AGENT00_NPM_STAGING'
      throw failure
    }
  }
  const npmConfig = JSON.parse(runNpm('configuration probe', ['config', 'list', '--json', ...npm.configArgs]))
  assert.equal(npmConfig.userconfig, npm.userconfig)
  assert.equal(npmConfig.globalconfig, npm.globalconfig)
  assert.equal(npmConfig.cache, npm.cache)
  assert.equal(npmConfig.registry, npm.registry + '/')
  const authEntries = Object.entries(npmConfig).filter(([key, value]) =>
    /(?:_auth|_authToken|_password|token|username|password)$/i.test(key)
    && value !== null && value !== undefined && value !== '')
  assert.deepEqual(authEntries, [], 'npm authentication material must be absent')

  const packDirectory = join(directory, 'pack')
  const installDirectory = join(directory, 'install')
  await mkdir(packDirectory, { recursive: true })
  await mkdir(installDirectory, { recursive: true })
  const packed = JSON.parse(runNpm('pack', [
    'pack', join(root, 'dsh-agent-provider'), '--ignore-scripts', '--json',
    '--pack-destination', packDirectory, ...npm.configArgs,
  ]))
  assert.equal(packed.length, 1)
  const tarball = join(packDirectory, packed[0].filename)
  const files = packed[0].files.map(file => file.path)
  for (const required of [
    'index.js', 'package.json', 'cordis.patch.yml', 'adapters/host.js', 'contracts/index.js',
    'adapters/codex/index.js', 'adapters/kimi-code/index.js',
  ]) {
    assert.ok(files.includes(required), `packed plugin is missing ${required}`)
  }
  assert.equal(files.some(file => file.startsWith('test/')), false)
  await writeFile(join(installDirectory, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2))
  runNpm('install', [
    'install', '--ignore-scripts', '--no-audit', '--no-fund', ...npm.configArgs, tarball,
  ], installDirectory)
  const lock = JSON.parse(await readFile(join(installDirectory, 'package-lock.json'), 'utf8'))
  const versions = {}
  for (const [name, expected] of Object.entries(EXPECTED_PACKAGES)) {
    const manifest = JSON.parse(await readFile(join(installDirectory, 'node_modules', name, 'package.json'), 'utf8'))
    const entry = lock.packages[`node_modules/${name}`]
    assert.ok(entry, `missing standard npm lock entry for ${name}`)
    assert.equal(manifest.version, expected)
    assert.equal(entry.version, expected)
    assert.equal(typeof entry.integrity, 'string')
    versions[name] = { version: manifest.version, integrity: entry.integrity, resolved: entry.resolved }
  }
  return {
    installDirectory,
    rootModule: join(installDirectory, 'node_modules/@local/dsh-agent-provider/index.js'),
    versions,
    packageFiles: files.length,
    npmIsolation: {
      userconfig: npm.userconfig, globalconfig: npm.globalconfig, cache: npm.cache,
      registry: npm.registry, authEntries: 0, home: npm.npmHome,
    },
  }
}

function localAdapterPath(installDirectory, name) {
  return join(installDirectory, 'node_modules', '@local', 'dsh-agent-provider', 'adapters', name)
}

async function restoreMissingPackages(installDirectory) {
  for (const name of ['codex', 'kimi-code']) {
    const present = localAdapterPath(installDirectory, name)
    const missing = `${present}.agent-native-missing`
    if (!existsSync(present) && existsSync(missing)) await rename(missing, present)
  }
}

async function runMissingPackageCase({ directory, installDirectory, patch, nativePackagePaths, missingName, responses, chat }) {
  await restoreMissingPackages(installDirectory)
  const present = nativePackagePaths[missingName]
  await rename(present, `${present}.agent-native-missing`)
  try {
    const sdkHome = join(directory, missingName === 'codex' ? 'sdk-home-missing-codex' : 'sdk-home-missing-acp')
    await mkdir(sdkHome, { recursive: true })
    const requestsBefore = responses.requests.length + chat.requests.length
    const sdk = await runComposeSdk({
      directory, patch, env: scrubbedEnv(sdkHome), timeoutMs: 60_000, inspectTimeoutMs: 30_000,
    }, async (rpc, messages) => {
      const disabled = await control(rpc, messages, {
        operation: 'snapshot', caseId: `${missingName}-disabled`,
      })
      assert.equal(disabled.services.agentProviders, true)
      assert.equal(disabled.services.agentExecution, false)
      assert.equal(disabled.processCount, 0)
      assert.equal(disabled.lifecycleCount, 0)
      const failed = await control(rpc, messages, {
        operation: 'enable', caseId: `${missingName}-missing`,
      })
      assertMissingPackage(failed)
      return { failed }
    })
    assert.equal(responses.requests.length + chat.requests.length, requestsBefore)
    assertPublicSafe(sdk.value, sdk.messages, sdk.stderr)
    assert.equal(JSON.stringify(sdk.messages).includes(ambientKey), false)
    return { package: missingName, processes: 0, lifecycle: 0, providerRequests: 0, cleanShutdown: true }
  } finally {
    if (!existsSync(present) && existsSync(`${present}.agent-native-missing`)) {
      await rename(`${present}.agent-native-missing`, present)
    }
    await restoreMissingPackages(installDirectory)
  }
}

async function main() {
  const startedAt = Date.now()
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent-native-'))
  let responses
  let chat
  let supervisorProof
  let nativeRanges = 'unknown'
  let fixturesClosed = false
  let primaryError
  let installation

  try {
    assertHandoffContractPrompt(CODEX_HANDOFF_PROMPT, CODEX_HANDOFF_MARKER)
    assertHandoffContractPrompt(KIMI_HANDOFF_PROMPT, KIMI_HANDOFF_MARKER)
    assert.notEqual(CODEX_HANDOFF_PROMPT, KIMI_HANDOFF_PROMPT)
    installation = await installPackedPlugin(directory)
    const workspaces = {}
    for (const name of [
      'codex-separate', 'kimi-separate', 'codex-concurrent', 'kimi-concurrent',
      'codex-permission', 'kimi-permission', 'codex-handoff', 'kimi-handoff',
    ]) {
      workspaces[name] = join(directory, `workspace-${name}`)
      await mkdir(workspaces[name], { recursive: true })
    }
    const codexHome = join(directory, 'codex-home')
    const codexUserHome = join(directory, 'codex-user-home')
    const kimiHome = join(directory, 'kimi-code-home')
    const kimiUserHome = join(directory, 'kimi-user-home')
    const sdkHome = join(directory, 'sdk-home')
    for (const home of [codexHome, codexUserHome, kimiHome, kimiUserHome, sdkHome]) {
      await mkdir(home, { recursive: true })
    }

    responses = await startResponsesFixture(join(directory, 'responses-ready'))
    chat = await startNativeChatFixture(join(directory, 'chat-ready'), {
      [kimiKey]: realpathSync(workspaces['kimi-concurrent']),
    }, { [KIMI_HANDOFF_MARKER]: KIMI_HANDOFF_PROMPT })
    await writeFile(join(codexHome, 'config.toml'), [
      `model = "${AGENTS.codex.model}"`,
      'model_provider = "fixture"',
      'approval_policy = "on-request"',
      'sandbox_mode = "read-only"',
      'disable_response_storage = true',
      'check_for_update_on_startup = false',
      '',
      '[model_providers.fixture]',
      'name = "AGENT-NATIVE loopback"',
      `base_url = "${responses.baseUrl}"`,
      'env_key = "OPENAI_API_KEY"',
      'wire_api = "responses"',
      'requires_openai_auth = false',
      '',
      '[analytics]',
      'enabled = false',
      '',
    ].join('\n'))
    await writeFile(join(kimiHome, 'config.toml'), [
      `default_model = "${AGENTS.kimi.model}"`,
      'default_permission_mode = "manual"',
      'default_plan_mode = false',
      'telemetry = false',
      '',
      '[providers.fixture]',
      'type = "openai"',
      `base_url = "${chat.baseUrl}"`,
      'api_key_env = "AGENT_NATIVE_FAKE_KEY"',
      '',
      `[models."${AGENTS.kimi.model}"]`,
      'provider = "fixture"',
      'model = "wire-model-a"',
      'max_context_size = 1000000',
      'max_output_size = 4096',
      'capabilities = ["tool_use"]',
      '',
    ].join('\n'))

    const codexEnv = {
      PATH: process.env.PATH,
      HOME: codexUserHome,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: join(directory, 'codex-xdg'),
      OPENAI_API_KEY: codexKey,
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    }
    const kimiEnv = {
      PATH: process.env.PATH,
      HOME: kimiUserHome,
      KIMI_CODE_HOME: kimiHome,
      AGENT_NATIVE_FAKE_KEY: kimiKey,
      KIMI_CODE_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    }
    const disabledConfig = {
      agents: {
        codex: { adapter: 'codex', enabled: false },
        'kimi-code': { adapter: 'kimi-code', enabled: false },
      },
    }
    const enabledConfig = {
      agents: {
        codex: {
          adapter: 'codex', enabled: true,
          nativeConfig: {
            providerName: AGENTS.codex.provider, model: AGENTS.codex.model,
            permissionMode: 'never', env: codexEnv, disposeGraceMs: 500,
          },
          adapterOptions: { inferenceLocation: 'remote' },
        },
        'kimi-code': {
          adapter: 'kimi-code', enabled: true,
          adapterOptions: {
            nativeProviderName: AGENTS.kimi.provider, command: kimi, env: kimiEnv,
            staticModel: AGENTS.kimi.model,
            homeAuthorization: {
              decision: 'allow', owner: 'agent-native-owner',
              HOME: kimiUserHome, KIMI_CODE_HOME: kimiHome,
            },
            inferenceLocation: 'remote', disposeEofGraceMs: 1_000, disposeGraceMs: 1_000,
          },
        },
      },
    }
    const routingConfig = {
      enabled: true,
      databasePath: join(directory, 'routing.sqlite3'),
      logFile: join(directory, 'routing.jsonl'),
      respectHostAuthorization: false,
      engineVersion: 'v1',
      localOnly: false,
      jev: false,
      routes: [{
        provider: 'agent-compose-fixture', model: 'parent', tier: 'frontier', local: true,
        tools: true, images: false, contextWindow: 65_536,
      }],
      agents: [
        { id: 'dsh', runtime: 'native', enabled: true },
        {
          id: AGENTS.codex.routeId, runtime: 'codex', enabled: true,
          providerId: AGENTS.codex.id, provider: AGENTS.codex.provider, toolName: AGENTS.codex.tool,
          model: AGENTS.codex.model,
          capabilities: { tools: true, contextWindow: 200_000, operations: { effort: false } },
        },
        {
          id: AGENTS.kimi.routeId, runtime: 'acp', enabled: true,
          providerId: AGENTS.kimi.id, provider: AGENTS.kimi.provider, toolName: AGENTS.kimi.tool,
          defaultModel: AGENTS.kimi.model,
          capabilities: { tools: true, contextWindow: 262_144, operations: { effort: false } },
        },
      ],
      agentAliases: { code: 'codex', kimi: 'kimi-code' },
    }
    const patch = join(directory, 'agent-native-patch.json')
    await writeFile(patch, JSON.stringify([{
      insert: [
        {
          id: 'agent-native-parent', name: join(root, 'scripts/acceptance/agent-compose-parent.mjs'),
          config: { llmModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js') },
        },
        {
          id: 'agent-native-control', name: join(root, 'scripts/acceptance/agent-native-control.mjs'),
          config: {
            toolsModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js'),
            rootModule: installation.rootModule, disabledConfig, enabledConfig,
          },
        },
        {
          id: 'agent-native-routing', name: join(root, 'dsh-model-routing/index.js'), config: routingConfig,
        },
        {
          id: 'agent-native-codex-tool', name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: AGENTS.codex.provider, toolName: AGENTS.codex.tool, maxDepth: 'provider-managed' },
        },
        {
          id: 'agent-native-kimi-tool', name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: AGENTS.kimi.provider, toolName: AGENTS.kimi.tool, maxDepth: 'provider-managed' },
        },
      ],
    }]))

    const dshVersion = checkedVersion(join(resources, 'runtime/cli/bin/dsh'), ['--version'], {
      cwd: directory, env: scrubbedEnv(sdkHome), encoding: 'utf8', timeout: 10_000,
    }).trim()
    assert.equal(dshVersion, '0.4.0-alpha.1')
    const kimiVersion = checkedVersion(kimi, ['--version'], {
      cwd: directory, env: kimiEnv, encoding: 'utf8', timeout: 10_000,
    }).trim()
    assert.equal(kimiVersion, process.env.AGENT_NATIVE_EXPECT_KIMI_VERSION ?? '2.11.0')

    const nativePackagePaths = Object.fromEntries([
      'codex', 'kimi-code',
    ].map(name => [name, localAdapterPath(installation.installDirectory, name)]))
    for (const path of Object.values(nativePackagePaths)) await rename(path, `${path}.agent-native-missing`)

    const cases = {}
    const accepted = []
    const sdk = await runComposeSdk({
      directory, patch,
      env: { ...scrubbedEnv(sdkHome), OPENAI_API_KEY: ambientKey },
      timeoutMs: 600_000, inspectTimeoutMs: 480_000,
    }, async (rpc, messages) => {
      const disabled = await control(rpc, messages, { operation: 'snapshot', caseId: 'disabled' })
      assert.deepEqual(disabled.providers, { 'codex-native': false, 'kimi-acp-native': false })
      assert.deepEqual(Object.values(disabled.tools).map(tool => tool.registered), [false, false])
      assert.deepEqual(disabled.services, { agentProviders: true, agentExecution: false })
      assert.deepEqual(disabled.descriptors.map(entry => [entry.id, entry.enabled, entry.executionMode]), [
        ['codex', false, 'host'], ['kimi-code', false, 'host'],
      ])
      assert.equal(disabled.processCount, 0)
      assert.equal(disabled.lifecycleCount, 0)
      assert.equal(responses.requests.length + chat.requests.length, 0)
      cases.disabled = { providers: 0, tools: 0, processes: 0, lifecycle: 0, nativePackagesPresent: false }

      await restoreMissingPackages(installation.installDirectory)
      const enabled = await control(rpc, messages, { operation: 'enable', caseId: 'enable' })
      assert.equal(enabled.hostFailure, undefined)
      assert.deepEqual(enabled.snapshot.providers, { 'codex-native': true, 'kimi-acp-native': true })
      for (const [name, tool] of Object.entries(enabled.snapshot.tools)) {
        assert.equal(tool.registered, true, name)
        assert.deepEqual(tool.parameterNames, ['description', 'name', 'prompt'])
        assert.deepEqual([...tool.required].sort(), ['description', 'prompt'])
        assert.equal(tool.parameterNames.includes('model'), false)
        assert.equal(tool.parameterNames.includes('reasoning_effort'), false)
      }
      assert.deepEqual(enabled.snapshot.services, { agentProviders: true, agentExecution: false })
      assert.equal(enabled.snapshot.processCount, 0)
      assertDiscovery(enabled.discovery)
      cases.enabled = { providers: 2, tools: 2, processesBeforeCalls: 0, discovery: 2 }

      const deniedBefore = await control(rpc, messages, { operation: 'snapshot', caseId: 'before-denied-selections' })
      const deniedSelections = []
      for (const [index, agent] of Object.values(AGENTS).entries()) {
        for (const [kind, extra] of [
          ['effort', { reasoningEffort: 'high' }],
          ['model', { strictModel: 'fixture/not-authorized' }],
        ]) {
          const sessionId = `agent-native-denied-${agent.routeId}-${kind}`
          await prepareParent(rpc, sessionId, workspaces[`${index === 0 ? 'codex' : 'kimi'}-separate`])
          const deniedResult = await invokeTool(rpc, messages, {
            sessionId, caseId: `denied-${agent.routeId}-${kind}`, tool: 'select_subagent_model', args: {
              task: agent.task, summary: 'Denied synthetic selection must not fall back', tokens: 8192,
              tools: false, images: false, localOnly: false, strictAgent: agent.routeId,
              ...(agent.task === 'edit' ? { editScope: 'routine' } : {}), ...extra,
            },
          })
          assert.ok(!toolIsError(deniedResult.result))
          const selection = JSON.parse(eventText(deniedResult.result))
          assertNoRoute(selection)
          deniedSelections.push({ agent: agent.routeId, kind, reason: selection.reason })
        }
      }
      const deniedAfter = await control(rpc, messages, { operation: 'snapshot', caseId: 'after-denied-selections' })
      assert.equal(deniedAfter.processCount, deniedBefore.processCount)
      assert.equal(deniedAfter.lifecycleCount, deniedBefore.lifecycleCount)
      assert.equal(responses.requests.length + chat.requests.length, 0)
      cases.deniedSelections = { count: deniedSelections.length, fallbackRoutes: 0, processes: 0, providerRequests: 0 }

      const codexSeparateSession = 'agent-native-codex-separate-parent'
      const codexSeparateSelection = await selectFlow(rpc, messages, {
        sessionId: codexSeparateSession, cwd: workspaces['codex-separate'], agent: AGENTS.codex, caseId: 'codex-separate',
      })
      const codexSeparate = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'codex-separate', sessionId: codexSeparateSession, tool: AGENTS.codex.tool,
        name: 'native-codex-separate', prompt: `Coding task ${CODEX_SEPARATE_TASK}. Return text only.`,
        descriptionPrefix: codexSeparateSelection.descriptionPrefix,
      }), 'CODEX_ANSWER_SECOND')
      accepted.push({ done: codexSeparate, agent: AGENTS.codex, workspace: workspaces['codex-separate'] })

      const kimiSeparateSession = 'agent-native-kimi-separate-parent'
      const kimiSeparateSelection = await selectFlow(rpc, messages, {
        sessionId: kimiSeparateSession, cwd: workspaces['kimi-separate'], agent: AGENTS.kimi, caseId: 'kimi-separate',
      })
      const kimiSeparate = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'kimi-separate', sessionId: kimiSeparateSession, tool: AGENTS.kimi.tool,
        name: 'native-kimi-separate', prompt: `Plan task ${KIMI_SEPARATE_TASK}. Return text only.`,
        descriptionPrefix: kimiSeparateSelection.descriptionPrefix,
      }), `KIMI_ANSWER:${KIMI_SEPARATE_TASK}`)
      accepted.push({ done: kimiSeparate, agent: AGENTS.kimi, workspace: workspaces['kimi-separate'] })
      cases.separate = {
        codex: { exactFinalText: true, parentSession: codexSeparateSession },
        kimi: { exactFinalText: true, parentSession: kimiSeparateSession },
      }

      const codexHandoffSession = 'agent-native-codex-handoff-parent'
      const codexHandoffSelection = await selectFlow(rpc, messages, {
        sessionId: codexHandoffSession, cwd: workspaces['codex-handoff'], agent: AGENTS.codex, caseId: 'codex-handoff',
      })
      const codexHandoff = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'codex-handoff', sessionId: codexHandoffSession, tool: AGENTS.codex.tool,
        name: 'native-codex-handoff', prompt: CODEX_HANDOFF_PROMPT,
        descriptionPrefix: codexHandoffSelection.descriptionPrefix,
      }), 'CODEX_ANSWER:CODEX_UNKNOWN')
      accepted.push({ done: codexHandoff, agent: AGENTS.codex, workspace: workspaces['codex-handoff'] })

      const kimiHandoffSession = 'agent-native-kimi-handoff-parent'
      const kimiHandoffSelection = await selectFlow(rpc, messages, {
        sessionId: kimiHandoffSession, cwd: workspaces['kimi-handoff'], agent: AGENTS.kimi, caseId: 'kimi-handoff',
      })
      const kimiHandoff = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'kimi-handoff', sessionId: kimiHandoffSession, tool: AGENTS.kimi.tool,
        name: 'native-kimi-handoff', prompt: KIMI_HANDOFF_PROMPT,
        descriptionPrefix: kimiHandoffSelection.descriptionPrefix,
      }), `KIMI_HANDOFF_PROOF:${KIMI_HANDOFF_DIGEST}`)
      accepted.push({ done: kimiHandoff, agent: AGENTS.kimi, workspace: workspaces['kimi-handoff'] })
      cases.handoff = {
        sections: HANDOFF_SECTIONS, multilineUnicodeMarkdown: true, descriptionPrefixPreserved: true,
        codex: { exactFinalText: true, parentSession: codexHandoffSession },
        kimi: { exactPromptDigest: KIMI_HANDOFF_DIGEST, parentSession: kimiHandoffSession },
      }

      const kimiConcurrentSession = 'agent-native-kimi-concurrent-parent'
      const kimiConcurrentSelection = await selectFlow(rpc, messages, {
        sessionId: kimiConcurrentSession, cwd: workspaces['kimi-concurrent'], agent: AGENTS.kimi, caseId: 'kimi-concurrent',
      })
      const kimiConcurrentStarted = await startNative(rpc, messages, {
        caseId: 'kimi-concurrent', sessionId: kimiConcurrentSession, tool: AGENTS.kimi.tool,
        name: 'native-kimi-concurrent', prompt: `Plan/review task ${KIMI_CONCURRENT_TASK}. Return a concise plan.`,
        descriptionPrefix: kimiConcurrentSelection.descriptionPrefix,
      })
      assert.ok(!toolIsError(kimiConcurrentStarted.acknowledgement))
      await waitFor(join(directory, 'chat-ready', `${kimiKey}-2.json`))
      const kimiHeld = await control(rpc, messages, { operation: 'snapshot', caseId: 'kimi-held' })
      const heldProcesses = kimiHeld.processes.filter(record => record.outcome === null
        && realpathSync(record.cwd) === realpathSync(workspaces['kimi-concurrent']))
      assert.equal(heldProcesses.length, 1)

      const codexConcurrentSession = 'agent-native-codex-concurrent-parent'
      const codexConcurrentSelection = await selectFlow(rpc, messages, {
        sessionId: codexConcurrentSession, cwd: workspaces['codex-concurrent'], agent: AGENTS.codex, caseId: 'codex-concurrent',
      })
      const codexConcurrentStarted = await startNative(rpc, messages, {
        caseId: 'codex-concurrent', sessionId: codexConcurrentSession, tool: AGENTS.codex.tool,
        name: 'native-codex-concurrent', prompt: `Coding task ${CODEX_CONCURRENT_TASK}. Return text only.`,
        descriptionPrefix: codexConcurrentSelection.descriptionPrefix,
      })
      assert.ok(!toolIsError(codexConcurrentStarted.acknowledgement))
      await waitFor(join(directory, 'responses-ready', `${CODEX_CONCURRENT_TASK}.json`))
      assert.equal(settlementEvents(messages, kimiConcurrentSession).length, 0)
      const overlapping = await control(rpc, messages, { operation: 'snapshot', caseId: 'overlap' })
      assert.equal(overlapping.processCount, 6)
      assert.ok(overlapping.processes.some(record => record.outcome === null
        && realpathSync(record.cwd) === realpathSync(workspaces['kimi-concurrent'])))
      await writeFile(join(directory, 'chat-ready', `${KIMI_CONCURRENT_TASK}.release`), 'release')

      const codexConcurrent = await finishNative(rpc, messages, codexConcurrentStarted, 'CODEX_ANSWER_FIRST')
      const kimiConcurrentExpected = `${realpathSync(workspaces['kimi-concurrent'])}:${KIMI_CONCURRENT_TASK}`
      const kimiConcurrent = await finishNative(rpc, messages, kimiConcurrentStarted, kimiConcurrentExpected)
      accepted.push(
        { done: codexConcurrent, agent: AGENTS.codex, workspace: workspaces['codex-concurrent'] },
        { done: kimiConcurrent, agent: AGENTS.kimi, workspace: workspaces['kimi-concurrent'] },
      )
      assert.equal(eventText(codexConcurrent.completion).includes(KIMI_CONCURRENT_TASK), false)
      assert.equal(eventText(kimiConcurrent.completion).includes(CODEX_CONCURRENT_TASK), false)
      assert.equal(eventText(kimiConcurrent.completion).includes(realpathSync(workspaces['codex-concurrent'])), false)
      cases.concurrent = {
        activations: 2, exactFinalTexts: 2, distinctParents: true, distinctWorkspaces: true,
        overlap: 'Kimi response held while Codex request was observed', crossTaskMarkers: 0,
      }

      const codexPermissionSession = 'agent-native-codex-permission-parent'
      await prepareParent(rpc, codexPermissionSession, workspaces['codex-permission'])
      const codexPermission = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'codex-permission', sessionId: codexPermissionSession, tool: AGENTS.codex.tool,
        name: 'native-codex-permission', prompt: 'CODEX_PERMISSION',
      }), 'CODEX_PERMISSION_DENIED_FINAL')
      accepted.push({ done: codexPermission, agent: AGENTS.codex, workspace: workspaces['codex-permission'] })
      const kimiPermissionSession = 'agent-native-kimi-permission-parent'
      await prepareParent(rpc, kimiPermissionSession, workspaces['kimi-permission'])
      const kimiPermission = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'kimi-permission', sessionId: kimiPermissionSession, tool: AGENTS.kimi.tool,
        name: 'native-kimi-permission', prompt: 'KIMI_PERMISSION',
      }), 'KIMI_PERMISSION_DENIED_RESULT')
      accepted.push({ done: kimiPermission, agent: AGENTS.kimi, workspace: workspaces['kimi-permission'] })
      const codexPermissionRequests = responses.requests.filter(request => request.task === 'CODEX_PERMISSION')
      const kimiPermissionRequests = chat.requests.filter(request => request.task === 'KIMI_PERMISSION')
      assert.equal(codexPermissionRequests.length, 2)
      assert.equal(kimiPermissionRequests.length, 2)
      assert.match(codexPermissionRequests[1].toolOutputs[0], /denied|reject|approval|permission|never/i)
      assert.match(kimiPermissionRequests[1].toolResults[0], /denied|reject|permission|cancel/i)
      for (const [workspace, marker] of [
        [workspaces['codex-permission'], 'approval-side-effect'],
        [workspaces['kimi-permission'], 'kimi-permission-side-effect'],
      ]) {
        assert.equal(existsSync(join(workspace, marker)), false)
      }
      cases.permission = {
        codex: { mode: 'never', providerRequests: 2, denied: true, markerCreated: false, exactFinalText: true },
        kimi: { mode: 'reject', providerRequests: 2, denied: true, markerCreated: false, exactFinalText: true },
      }

      const beforeRejected = await control(rpc, messages, { operation: 'snapshot', caseId: 'before-rejected-tools' })
      const providerRequestsBeforeRejected = responses.requests.length + chat.requests.length
      const rejectedTools = []
      for (const agent of Object.values(AGENTS)) {
        for (const [field, value] of [['model', 'fixture/not-authorized'], ['reasoning_effort', 'high']]) {
          const caseId = `rejected-${agent.routeId}-${field}`
          const sessionId = `agent-native-${caseId}`
          const rejected = await startNative(rpc, messages, {
            caseId, sessionId, tool: agent.tool, name: `rejected-${field}`,
            prompt: 'schema-only unsupported field rejection', extraArgs: { [field]: value },
          })
          await rpc('session/wait', { sessionId })
          assert.equal(toolIsError(rejected.acknowledgement), true)
          assert.equal(rejected.acknowledgement.data.error?.code, 'MODEL_SELECTION_DISABLED')
          assert.equal(settlementEvents(messages, sessionId).length, 0)
          rejectedTools.push({ agent: agent.routeId, field, rejected: true })
        }
      }
      const afterRejected = await control(rpc, messages, { operation: 'snapshot', caseId: 'after-rejected-tools' })
      assert.equal(afterRejected.processCount, beforeRejected.processCount)
      assert.equal(afterRejected.lifecycleCount, beforeRejected.lifecycleCount)
      assert.equal(responses.requests.length + chat.requests.length, providerRequestsBeforeRejected)
      cases.unsupportedToolFields = { count: rejectedTools.length, processes: 0, lifecycle: 0, providerRequests: 0 }

      const codexMainRequest = responses.requests.find(request => request.task === CODEX_CONCURRENT_TASK)
      const kimiMainRequest = chat.requests.find(request => request.task === KIMI_CONCURRENT_TASK)
      assert.ok(codexMainRequest.texts.join('\n').includes(CODEX_CONCURRENT_TASK))
      assert.equal(codexMainRequest.texts.join('\n').includes(KIMI_CONCURRENT_TASK), false)
      assert.ok(kimiMainRequest.text.includes(KIMI_CONCURRENT_TASK))
      assert.equal(kimiMainRequest.text.includes(CODEX_CONCURRENT_TASK), false)
      assert.equal(kimiMainRequest.text.includes('CODEX_ANSWER_FIRST'), false)

      const codexHandoffRequests = responses.requests.filter(request => request.texts.includes(CODEX_HANDOFF_PROMPT))
      assert.equal(codexHandoffRequests.length, 1, 'one Codex request carries the exact full handoff prompt text')
      const codexHandoffRequest = codexHandoffRequests[0]
      assert.equal(codexHandoffRequest.texts.filter(text => text === CODEX_HANDOFF_PROMPT).length, 1)
      assert.equal(codexHandoffRequest.texts.some(text => text.includes(KIMI_HANDOFF_MARKER)), false)
      for (const request of responses.requests) {
        if (request !== codexHandoffRequest) {
          assert.equal(request.texts.some(text => text.includes(CODEX_HANDOFF_MARKER)), false)
          assert.equal(request.texts.some(text => text.includes(CODEX_HANDOFF_PROMPT)), false)
        }
      }
      const kimiHandoffRequests = chat.requests.filter(request => request.userTexts.includes(KIMI_HANDOFF_PROMPT))
      assert.equal(kimiHandoffRequests.length, 1, 'one Kimi request carries the exact full handoff prompt text')
      const kimiHandoffRequest = kimiHandoffRequests[0]
      assert.equal(kimiHandoffRequest.task, KIMI_HANDOFF_MARKER)
      assert.equal(kimiHandoffRequest.userTexts.filter(text => text === KIMI_HANDOFF_PROMPT).length, 1)
      assert.equal(kimiHandoffRequest.userTexts.some(text => text.includes(CODEX_HANDOFF_MARKER)), false)
      for (const request of chat.requests) {
        if (request !== kimiHandoffRequest) {
          assert.equal(request.userTexts.some(text => text.includes(KIMI_HANDOFF_MARKER)), false)
          assert.equal(request.userTexts.some(text => text.includes(KIMI_HANDOFF_PROMPT)), false)
        }
      }
      cases.handoff.codex.exactPromptRequests = codexHandoffRequests.length
      cases.handoff.kimi.exactPromptRequests = kimiHandoffRequests.length
      cases.handoff.crossHandoffLeaks = 0

      assert.equal(responses.requests.length, 5)
      assert.equal(chat.requests.length, 5)
      assert.ok(responses.requests.every(request => request.authorization === `Bearer ${codexKey}`))
      assert.ok(chat.requests.every(request => request.key === kimiKey))
      assert.equal(messages.filter(message => message.method === 'subagent.started').length, 0)
      assert.equal(messages.filter(message => message.method === 'subagent.finished').length, 0)

      const beforeUnloadRequests = responses.requests.length + chat.requests.length
      const unloaded = await control(rpc, messages, { operation: 'unload', caseId: 'unload' })
      assert.deepEqual(unloaded.providers, { 'codex-native': false, 'kimi-acp-native': false })
      assert.deepEqual(Object.values(unloaded.tools).map(tool => tool.registered), [false, false])
      assert.deepEqual(unloaded.services, { agentProviders: false, agentExecution: false })
      const afterUnload = []
      for (const agent of Object.values(AGENTS)) {
        const sessionId = `agent-native-after-unload-${agent.routeId}`
        const rejected = await startNative(rpc, messages, {
          caseId: `after-unload-${agent.routeId}`, sessionId, tool: agent.tool,
          name: 'after-unload', prompt: 'unloaded tool rejection',
        })
        await rpc('session/wait', { sessionId })
        assert.equal(toolIsError(rejected.acknowledgement), true)
        afterUnload.push({ tool: agent.tool, rejected: true })
      }
      const finalProcesses = await control(rpc, messages, { operation: 'processes', caseId: 'final-processes' })
      assert.equal(finalProcesses.count, 8)
      assert.equal(finalProcesses.status, 'quiescent')
      assert.equal(finalProcesses.allExitObserved, true)
      assert.equal(responses.requests.length + chat.requests.length, beforeUnloadRequests)
      nativeRanges = 'quiescent'

      const lifecycle = assertExternalLifecycle(finalProcesses.lifecycle, finalProcesses.acceptedChildIds, 8)
      assert.equal(finalProcesses.lifecycle.filter(event => event.kind === 'start' && event.provider === AGENTS.codex.provider).length, 4)
      assert.equal(finalProcesses.lifecycle.filter(event => event.kind === 'start' && event.provider === AGENTS.kimi.provider).length, 4)
      assert.ok(finalProcesses.lifecycle.every(event => event.kind === 'start' || event.stopReason === 'completed'))
      const startsByParent = new Map(finalProcesses.lifecycle.filter(event => event.kind === 'start')
        .map(event => [`${event.parentSessionId}:${event.provider}`, event]))
      for (const { done, agent } of accepted) {
        const start = startsByParent.get(`${done.sessionId}:${agent.provider}`)
        assert.ok(start?.runId && start.childId)
        assert.equal(eventSource(done.completion).senderSessionId, start.childId)
      }

      const codexManifest = JSON.parse(await readFile(join(installation.installDirectory,
        'node_modules/@openai/codex/package.json'), 'utf8'))
      const expectedCodexWrapper = join(installation.installDirectory,
        'node_modules/@openai/codex', codexManifest.bin.codex)
      const codexProcesses = finalProcesses.records.filter(record => record.argv.includes('app-server'))
      const kimiProcesses = finalProcesses.records.filter(record => record.argv.includes('acp'))
      assert.equal(codexProcesses.length, 4)
      assert.equal(kimiProcesses.length, 4)
      for (const record of codexProcesses) {
        assert.equal(realpathSync(record.argv[1]), realpathSync(expectedCodexWrapper))
        assert.deepEqual(record.argv.slice(2), ['app-server', '--stdio'])
        assert.equal(record.explicitEnvKeys.includes('OPENAI_API_KEY'), true)
        assert.equal(record.explicitEnvKeys.includes('AGENT00_AMBIENT_TOKEN'), false)
      }
      for (const record of kimiProcesses) {
        assert.equal(realpathSync(record.argv[0]), realpathSync(kimi))
        assert.deepEqual(record.argv.slice(1), ['acp'])
        assert.equal(record.explicitEnvKeys.includes('KIMI_CODE_HOME'), true)
        assert.equal(record.explicitEnvKeys.includes('AGENT00_AMBIENT_TOKEN'), false)
      }
      for (const { agent, workspace } of accepted) {
        const records = agent === AGENTS.codex ? codexProcesses : kimiProcesses
        assert.ok(records.some(record => realpathSync(record.cwd) === realpathSync(workspace)))
      }

      return {
        lifecycle,
        processCount: finalProcesses.count,
        processStatus: finalProcesses.status,
        responsesRequests: responses.requests.length,
        chatRequests: chat.requests.length,
        sdkMessages: messages.length,
        externalSdkNotifications: 0,
        exactClosingTexts: accepted.length,
        parentSessionBindings: accepted.length,
        callerWorkspaces: accepted.length,
        postUnload: afterUnload,
      }
    })
    supervisorProof = sdk.cleanup
    const missingPackageCases = []
    for (const missingName of ['codex', 'kimi-code']) {
      missingPackageCases.push(await runMissingPackageCase({
        directory, installDirectory: installation.installDirectory, patch,
        nativePackagePaths, missingName, responses, chat,
      }))
    }
    cases.missingPackages = {
      attempts: missingPackageCases.length, sdkRuntimes: missingPackageCases.length,
      partialProviders: 0, partialTools: 0, partialServices: 0,
      processes: 0, lifecycle: 0, providerRequests: 0,
      cleanShutdowns: missingPackageCases.filter(entry => entry.cleanShutdown).length,
    }
    assertPublicSafe(cases, sdk.value, sdk.messages, sdk.stderr)
    assert.equal(JSON.stringify(sdk.messages).includes(ambientKey), false)
    assert.equal(JSON.stringify(sdk.messages).includes('AGENT00_AMBIENT_MUST_BE_SCRUBBED'), false)

    return {
      status: 'passed',
      command: 'node scripts/acceptance/agent-native.mjs',
      runtime: { node: process.version, dsh: dshVersion, kimi: kimiVersion },
      installedPackages: installation.versions,
      rootComposition: {
        package: '@local/dsh-agent-provider',
        installation: 'npm pack followed by ordinary isolated npm install',
        applyArguments: 2,
        nativeModules: false,
        trustedThirdArgument: false,
        loader: 'installed DSH SDK profile with normal patch entries for test parent/control/Routing and official Host tools',
      },
      npmIsolation: installation.npmIsolation,
      packageFiles: installation.packageFiles,
      elapsedMs: Date.now() - startedAt,
      ...sdk.value,
      cases,
      supervisor: {
        outcome: sdk.cleanup.outcome, groupEmpty: sdk.cleanup.groupEmpty, escalation: sdk.cleanup.escalation,
      },
      cleanup: { nativeRanges, fixtures: 'closed', temporaryRoot: 'removed after proof' },
    }
  } catch (error) {
    primaryError = error
    supervisorProof ??= error?.cleanup
    throw error
  } finally {
    try {
      if (installation) await restoreMissingPackages(installation.installDirectory)
    } catch {
      console.error('AGENT-NATIVE disposable package restoration failed')
    }
    try {
      await Promise.all([responses?.close(), chat?.close()])
      fixturesClosed = true
    } catch {
      console.error('AGENT-NATIVE loopback fixture cleanup failed')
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
