import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { startChatFixture } from './agent-00-fixture.mjs'
import {
  ProcessSupervisor, assertExternalLifecycle, assertPublicSafe, checkedVersion, cleanupTemporaryRoot,
  cli, control, installedPackageStatus, reportTopLevelFailure, root, runSdk, scrubbedEnv,
  stageNativePackages, waitFor, writePatch,
} from './agent-00-sdk.mjs'

const kimi = process.env.AGENT00_KIMI_BIN || '/opt/homebrew/bin/kimi'
const directClients = []

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent00-kimi-'))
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
    AGENT00_FAKE_KEY: key,
    KIMI_CODE_DISABLE_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
  }
}

async function makeCase(name, defaultAlias = 'fixture/model-a') {
  const root = join(directory, name)
  const home = join(root, 'kimi-home')
  const userHome = join(root, 'user-home')
  const workspace = join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(userHome, { recursive: true })
  await mkdir(workspace, { recursive: true })
  const key = `sk-agent00-${name}`
  await writeFile(join(home, 'config.toml'), [
    `default_model = "${defaultAlias}"`,
    'default_permission_mode = "manual"',
    'default_plan_mode = false',
    'telemetry = false',
    '',
    '[providers.fixture]',
    'type = "openai"',
    `base_url = "${chat.baseUrl}"`,
    'api_key_env = "AGENT00_FAKE_KEY"',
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
  return { name, root, home, userHome, workspace, key, env: kimiEnv(home, userHome, key) }
}

class AcpClient {
  constructor(fixture) {
    this.fixture = fixture
    directClients.push(this)
    this.id = 0
    this.pending = new Map()
    this.notifications = []
    this.permissions = []
    this.stderr = ''
    this.supervisor = new ProcessSupervisor(fixture.command ?? kimi, fixture.args ?? ['acp'], {
      cwd: fixture.workspace,
      env: fixture.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = this.supervisor.child
    this.child.stderr.setEncoding('utf8').on('data', chunk => {
      this.stderr = (this.stderr + chunk).slice(-16_000)
    })
    this.closed = this.supervisor.closed
    this.lines = createInterface({ input: this.child.stdout })
    this.lines.on('line', line => this.onLine(line))
  }

  onLine(line) {
    if (!line.trim()) return
    const message = JSON.parse(line)
    if (message.method && message.id !== undefined) {
      if (message.method === 'session/request_permission') {
        this.permissions.push(message.params)
        this.child.stdin.write(JSON.stringify({
          jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } },
        }) + '\n')
      } else {
        this.child.stdin.write(JSON.stringify({
          jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'fixture does not implement reverse method' },
        }) + '\n')
      }
      return
    }
    if (message.method) {
      this.notifications.push(message)
      return
    }
    const pending = this.pending.get(message.id)
    if (!pending) return
    this.pending.delete(message.id)
    clearTimeout(pending.timer)
    if (message.error) pending.resolve({ error: message.error })
    else pending.resolve({ result: message.result })
  }

  async request(method, params, allowError = false) {
    const id = ++this.id
    const response = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Kimi ACP ${method} timed out`))
      }, 45_000)
      this.pending.set(id, { resolve, reject, timer })
    })
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    const value = await response
    if (value.error && !allowError) throw new Error(`Kimi ACP ${method} returned JSON-RPC ${value.error.code ?? 'unknown'}`)
    return value
  }

  async initialize() {
    const response = await this.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
    this.initialized = response.result
    return response.result
  }

  async newSession() {
    const response = await this.request('session/new', { cwd: this.fixture.workspace, mcpServers: [] })
    this.sessionId = response.result.sessionId
    this.newSessionResult = response.result
    return response.result
  }

  async prompt(text) {
    const before = this.notifications.length
    const response = await this.request('session/prompt', {
      sessionId: this.sessionId, prompt: [{ type: 'text', text }],
    })
    return {
      ...response.result,
      text: this.notifications.slice(before).flatMap(message => {
        const update = message.params?.update
        return update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text'
          ? [update.content.text] : []
      }).join(''),
    }
  }

  async close() {
    if (this.sessionId) await this.request('session/close', { sessionId: this.sessionId }, true)
    const cleanup = await this.supervisor.dispose({ gracefulMs: 10_000, termMs: 1_000, killMs: 3_000 })
    this.lines.close()
    assert.deepEqual(cleanup.outcome, { code: 0, signal: null },
      `Kimi ACP close failed (stderrBytes: ${Buffer.byteLength(this.stderr)})`)
    assert.equal(cleanup.groupEmpty, true)
    this.cleanupProof = cleanup
    return cleanup
  }

  async dispose() {
    this.lines.close()
    const cleanup = await this.supervisor.dispose({ gracefulMs: 100, termMs: 250, killMs: 3_000 })
    this.cleanupProof = cleanup
    return cleanup
  }
}

try {
  const version = checkedVersion(kimi, ['--version'], {
    cwd: directory, env: kimiEnv(join(directory, 'version-home'), directory, 'sk-agent00-version'),
    encoding: 'utf8', timeout: 10_000,
  }).trim()
  assert.equal(version, '2.10.1')
  const dshVersion = checkedVersion(cli, ['--version'], {
    cwd: directory, env: scrubbedEnv(directory), encoding: 'utf8', timeout: 10_000,
  }).trim()
  assert.equal(dshVersion, '0.4.0-alpha.1')
  const stage = await stageNativePackages(join(directory, 'stage'))
  const names = ['success', 'static', 'concurrent-a', 'concurrent-b', 'cancel', 'deadline', 'permission', 'fresh', 'image', 'protocol', 'cross-home']
  const workspacesByKey = {}
  chat = await startChatFixture(join(directory, 'chat-ready'), workspacesByKey)
  const fixtures = {}
  for (const name of names) {
    fixtures[name] = await makeCase(name, name === 'static' ? 'fixture/model-b' : 'fixture/model-a')
    workspacesByKey[fixtures[name].key] = fixtures[name].workspace
  }
  const providers = names.filter(name => name !== 'protocol' && name !== 'cross-home').map(name => ({
    key: `kimi-${name}`, type: 'acp',
    config: {
      providerName: `kimi-${name}`, command: kimi, args: ['acp'], permission: 'reject',
      env: fixtures[name].env, disposeEofGraceMs: 1_000, disposeGraceMs: 1_000,
    },
  }))
  const patch = join(directory, 'sdk-patch.json')
  await writePatch(patch, providers, stage)
  const cases = {}
  const sdk = await runSdk({
    directory, patch, env: scrubbedEnv(join(directory, 'sdk-home')), timeoutMs: 600_000,
  }, async (rpc, messages) => {
    for (const [name, task, expectedModel, expectedAnswer] of [
      ['success', 'KIMI_SUCCESS', 'wire-model-a', 'KIMI_ANSWER:KIMI_SUCCESS'],
      ['static', 'KIMI_STATIC', 'wire-model-b', 'KIMI_ANSWER:KIMI_STATIC'],
    ]) {
      const started = await control(rpc, messages, {
        operation: 'start', caseId: name, provider: `kimi-${name}`,
        prompt: task, cwd: fixtures[name].workspace,
      })
      assert.equal(started.accepted, true)
      assert.equal(started.processes[0].cwd, fixtures[name].workspace)
      assert.ok(started.processes[0].envKeys.includes('KIMI_CODE_HOME'))
      assert.ok(started.processes[0].envKeys.includes('AGENT00_FAKE_KEY'))
      const settled = await control(rpc, messages, { operation: 'result', caseId: name })
      assert.equal(settled.result.stopReason, 'completed')
      assert.equal(settled.result.output.at(-1).text, expectedAnswer)
      assert.equal(settled.cleanup.status, 'quiescent')
      const request = chat.requests.find(entry => entry.key === fixtures[name].key && entry.task === task)
      assert.equal(request.model, expectedModel)
      cases[name] = { started, settled, request: { model: request.model, key: request.key, path: request.path } }
    }

    for (const name of ['concurrent-a', 'concurrent-b']) {
      await control(rpc, messages, {
        operation: 'start', caseId: name, provider: `kimi-${name}`,
        prompt: name === 'concurrent-a' ? 'KIMI_CONCURRENT_A' : 'KIMI_CONCURRENT_B',
        cwd: fixtures[name].workspace,
      })
    }
    await Promise.all(['KIMI_CONCURRENT_A', 'KIMI_CONCURRENT_B'].map(task =>
      waitFor(join(directory, 'chat-ready', `${fixtures[task === 'KIMI_CONCURRENT_A' ? 'concurrent-a' : 'concurrent-b'].key}-1.json`))))
    await Promise.all(['KIMI_CONCURRENT_A', 'KIMI_CONCURRENT_B'].map(task =>
      writeFile(join(directory, 'chat-ready', `${task}.release`), 'release')))
    for (const [name, task] of [['concurrent-a', 'KIMI_CONCURRENT_A'], ['concurrent-b', 'KIMI_CONCURRENT_B']]) {
      const settled = await control(rpc, messages, { operation: 'result', caseId: name })
      assert.equal(settled.result.stopReason, 'completed')
      assert.equal(settled.result.output.at(-1).text, `partial:${task}${fixtures[name].workspace}:${task}`)
      assert.equal(settled.cleanup.status, 'quiescent')
      cases[name] = settled
    }

    await control(rpc, messages, {
      operation: 'start', caseId: 'cancel', provider: 'kimi-cancel', prompt: 'KIMI_HOLD', cwd: fixtures.cancel.workspace,
    })
    await waitFor(join(directory, 'chat-ready', `${fixtures.cancel.key}-1.json`))
    cases.cancel = await control(rpc, messages, { operation: 'cancel', caseId: 'cancel' })
    assert.equal(cases.cancel.result.stopReason, 'aborted')
    assert.equal(cases.cancel.cleanup.status, 'quiescent')

    const deadlineStarted = await control(rpc, messages, {
      operation: 'start', caseId: 'deadline', provider: 'kimi-deadline', prompt: 'KIMI_DEADLINE',
      cwd: fixtures.deadline.workspace, deadlineMs: 500,
    })
    assert.equal(deadlineStarted.deadlineArmed, true)
    assert.equal(deadlineStarted.deadlineMs, 500)
    await waitFor(join(directory, 'chat-ready', `${fixtures.deadline.key}-1.json`))
    cases.deadline = await control(rpc, messages, { operation: 'result', caseId: 'deadline' })
    assert.equal(cases.deadline.result.stopReason, 'aborted')
    assert.equal(cases.deadline.callerDeadlineFired, true)
    assert.equal(cases.deadline.callerStopClass, 'timeout')
    assert.equal(cases.deadline.cleanup.status, 'quiescent')

    await control(rpc, messages, {
      operation: 'start', caseId: 'permission', provider: 'kimi-permission',
      prompt: 'KIMI_PERMISSION', cwd: fixtures.permission.workspace,
    })
    const permission = await control(rpc, messages, { operation: 'result', caseId: 'permission' })
    const permissionRequests = chat.requests.filter(entry => entry.key === fixtures.permission.key)
    assert.equal(permissionRequests.length, 2)
    assert.equal(permissionRequests[0].hasToolResult, false)
    assert.equal(permissionRequests[1].hasToolResult, true)
    assert.equal(permissionRequests[1].toolResults.length, 1)
    assert.match(permissionRequests[1].toolResults[0], /denied|reject|permission|cancel/i)
    assert.ok(permissionRequests.every(entry => entry.path === '/v1/chat/completions' && entry.model === 'wire-model-a'))
    assert.deepEqual(permission.result, {
      output: [{ type: 'text', text: 'KIMI_PERMISSION_DENIED_RESULT' }], stopReason: 'completed',
    })
    assert.equal(existsSync(join(fixtures.permission.workspace, 'kimi-permission-side-effect')), false)
    assert.equal(permission.cleanup.status, 'quiescent')
    cases.permission = {
      ...permission,
      providerRequests: permissionRequests.map((entry, index) => ({
        sequence: index + 1, hasToolResult: entry.hasToolResult,
        denialToolResult: entry.toolResults.length === 1, model: entry.model,
      })),
      markerCreated: false,
    }

    const freshStarts = []
    for (const task of ['KIMI_FRESH_FIRST', 'KIMI_FRESH_SECOND']) {
      const caseId = task.toLowerCase()
      const started = await control(rpc, messages, {
        operation: 'start', caseId, provider: 'kimi-fresh', prompt: task, cwd: fixtures.fresh.workspace,
      })
      const settled = await control(rpc, messages, { operation: 'result', caseId })
      assert.equal(settled.result.stopReason, 'completed')
      freshStarts.push({ started, settled })
    }
    const freshRequests = chat.requests.filter(entry => entry.key === fixtures.fresh.key)
    assert.equal(freshRequests.length, 2)
    assert.ok(freshRequests[0].text.includes('KIMI_FRESH_FIRST'))
    assert.ok(freshRequests[1].text.includes('KIMI_FRESH_SECOND'))
    assert.ok(!freshRequests[1].text.includes('KIMI_FRESH_FIRST'))
    assert.ok(!freshRequests[1].text.includes('KIMI_ANSWER:KIMI_FRESH_FIRST'))
    assert.notEqual(freshStarts[0].started.childId, freshStarts[1].started.childId)
    cases.fresh = {
      runs: freshStarts,
      isolatedHistory: true,
    }

    await control(rpc, messages, {
      operation: 'start', caseId: 'image', provider: 'kimi-image', cwd: fixtures.image.workspace,
      promptBlocks: [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'AA==' } }],
    })
    const image = await control(rpc, messages, { operation: 'result', caseId: 'image' })
    assert.deepEqual(image.result, {
      output: [{ type: 'text', text: 'KIMI_ANSWER:KIMI_UNKNOWN' }], stopReason: 'completed',
    })
    assert.equal(image.cleanup.status, 'quiescent')
    const imageRequests = chat.requests.filter(entry => entry.key === fixtures.image.key)
    assert.equal(imageRequests.length, 1)
    assert.equal(imageRequests[0].task, 'KIMI_UNKNOWN')
    assert.equal(imageRequests[0].userTaskText, '')
    cases.image = {
      ...image,
      explicitUnsupported: false,
      providerRequests: imageRequests.length,
      providerTask: imageRequests[0].task,
      userTask: 'empty-after-system-reminder',
    }

    const explicit = await control(rpc, messages, {
      operation: 'start', caseId: 'explicit-model', provider: 'kimi-success', prompt: 'KIMI_EXPLICIT',
      cwd: fixtures.success.workspace, agentOptions: { provider: 'fixture', model: 'fixture/model-b' },
    })
    assert.equal(explicit.accepted, false)
    assert.equal(explicit.error.code, 'UNSUPPORTED_CAPABILITY')
    assert.equal(explicit.spawnDelta, 0)
    cases.explicitModel = explicit

    const finalProcesses = await control(rpc, messages, { operation: 'processes', caseId: 'processes' })
    assert.equal(finalProcesses.quiescence.status, 'quiescent')
    nativeRanges = 'quiescent'
    const lifecycle = assertExternalLifecycle(finalProcesses.lifecycle, finalProcesses.acceptedChildIds, 10)
    assert.equal(lifecycle.started, lifecycle.freshChildIds)
    return { ...finalProcesses, lifecycleSummary: lifecycle }
  })
  supervisorProof = sdk.cleanup

  const protocol = new AcpClient(fixtures.protocol)
  let protocolEvidence
  let crossHomeEvidence
  try {
    const initialized = await protocol.initialize()
    assert.equal(initialized.agentInfo.name, 'Kimi Code CLI')
    assert.equal(initialized.agentInfo.version, version)
    assert.equal(initialized.agentCapabilities.loadSession, true)
    assert.ok(initialized.agentCapabilities.sessionCapabilities.resume)
    const created = await protocol.newSession()
    assert.ok(created.sessionId)
    const first = await protocol.prompt('KIMI_RESUME_FIRST')
    assert.equal(first.stopReason, 'end_turn')
    assert.equal(first.text, 'KIMI_ANSWER:KIMI_RESUME_FIRST')
    const setModel = await protocol.request('session/set_model', {
      sessionId: protocol.sessionId, modelId: 'fixture/model-b',
    })
    assert.deepEqual(setModel.result, {})
    const afterModel = await protocol.prompt('KIMI_SET_MODEL_AFTER')
    assert.equal(afterModel.stopReason, 'end_turn')
    const protocolRequests = () => chat.requests.filter(entry => entry.key === fixtures.protocol.key)
    assert.equal(protocolRequests()[0].model, 'wire-model-a')
    assert.equal(protocolRequests()[1].model, 'wire-model-b')
    assert.ok(protocolRequests()[1].text.includes('KIMI_RESUME_FIRST'))
    const invalidModel = await protocol.request('session/set_model', {
      sessionId: protocol.sessionId, modelId: 'fixture/not-allowed',
    }, true)
    assert.ok(invalidModel.error)
    const eventKinds = [...new Set(protocol.notifications.map(message => message.params?.update?.sessionUpdate).filter(Boolean))]
    assert.ok(eventKinds.includes('agent_message_chunk'))
    protocolEvidence = {
      agentInfo: initialized.agentInfo,
      protocolVersion: initialized.protocolVersion,
      agentCapabilities: initialized.agentCapabilities,
      configOptions: created.configOptions,
      setModel: { supported: true, before: 'wire-model-a', after: 'wire-model-b', invalidDenied: true },
      eventKinds,
    }
  } finally {
    await protocol.close().catch(async error => {
      await protocol.dispose()
      throw error
    })
  }

  const resumed = new AcpClient(fixtures.protocol)
  try {
    await resumed.initialize()
    resumed.sessionId = protocol.sessionId
    const beforeResume = resumed.notifications.length
    const resume = await resumed.request('session/resume', {
      sessionId: protocol.sessionId, cwd: fixtures.protocol.workspace, mcpServers: [],
    })
    assert.ok(resume.result.configOptions)
    const replayed = resumed.notifications.slice(beforeResume).filter(message =>
      message.params?.update?.sessionUpdate === 'user_message_chunk'
      || message.params?.update?.sessionUpdate === 'agent_message_chunk')
    assert.equal(replayed.length, 0)
    const followed = await resumed.prompt('KIMI_RESUME_FOLLOWUP')
    assert.equal(followed.stopReason, 'end_turn')
    const requests = chat.requests.filter(entry => entry.key === fixtures.protocol.key)
    const resumedRequest = requests.at(-1)
    assert.ok(resumedRequest.text.includes('KIMI_RESUME_FIRST'))
    assert.ok(resumedRequest.text.includes('KIMI_SET_MODEL_AFTER'))
    assert.ok(resumedRequest.text.includes('KIMI_RESUME_FOLLOWUP'))
    assert.equal(resumedRequest.model, 'wire-model-b')
    protocolEvidence.resume = {
      supported: true, historyReplayMessages: replayed.length,
      retainedHistory: true, retainedModel: resumedRequest.model,
    }
  } finally {
    await resumed.close().catch(async error => {
      await resumed.dispose()
      throw error
    })
  }

  const crossHome = new AcpClient(fixtures['cross-home'])
  try {
    await crossHome.initialize()
    crossHome.sessionId = protocol.sessionId
    const before = chat.requests.length
    const denied = await crossHome.request('session/resume', {
      sessionId: protocol.sessionId, cwd: fixtures['cross-home'].workspace, mcpServers: [],
    }, true)
    assert.equal(denied.error?.code, -32602)
    assert.equal(chat.requests.length, before)
    crossHomeEvidence = { crossHomeResumeDenied: true, errorCode: denied.error.code, providerRequests: 0 }
  } finally {
    await crossHome.close().catch(async () => { await crossHome.dispose() })
  }

  const directFault = new AcpClient({
    ...fixtures['cross-home'],
    command: process.execPath,
    args: [join(root, 'scripts/acceptance/agent-00-fixture.mjs')],
    env: {
      PATH: process.env.PATH, HOME: fixtures['cross-home'].userHome,
      AGENT00_IGNORE_SIGTERM: '1', MOCK_IGNORE_EOF: '1',
    },
  })
  const faultStarted = Date.now()
  const directFaultCleanup = await directFault.dispose()
  assert.equal(directFaultCleanup.escalation, 'kill')
  assert.equal(directFaultCleanup.outcome.signal, 'SIGKILL')
  assert.equal(directFaultCleanup.groupEmpty, true)
  assert.ok(Date.now() - faultStarted < 5_000)

  const cleanupFaultDirectory = join(directory, 'direct-cleanup-fault')
  await mkdir(cleanupFaultDirectory)
  const cleanupFaultProcess = new ProcessSupervisor(process.execPath,
    [join(root, 'scripts/acceptance/agent-00-fixture.mjs')], {
      cwd: cleanupFaultDirectory,
      env: { PATH: process.env.PATH, HOME: fixtures['cross-home'].userHome },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  cleanupFaultProcess.forceGroupObservationFailure = true
  let cleanupFaultError
  try {
    await cleanupFaultProcess.dispose({ gracefulMs: 20, termMs: 20, killMs: 40 })
  } catch (error) {
    cleanupFaultError = error
  }
  assert.equal(cleanupFaultError?.code, 'AGENT00_PROCESS_CLEANUP')
  assert.ok(cleanupFaultProcess.outcome)
  assert.ok(cleanupFaultProcess.outcome.code === 0 || cleanupFaultProcess.outcome.signal === 'SIGTERM')
  const cleanupFault = await cleanupTemporaryRoot(cleanupFaultDirectory, {
    supervisor: { outcome: cleanupFaultProcess.outcome, groupEmpty: false },
    nativeRanges: 'not-applicable', fixturesClosed: true, directClientsClosed: true,
  }, { expectedFault: true })
  assert.equal(cleanupFault.removed, false)
  assert.equal(existsSync(cleanupFaultDirectory), true)
  assert.equal(sdk.cleanup.groupEmpty, true)
  assertPublicSafe(cases, protocolEvidence, crossHomeEvidence, sdk.messages, sdk.stderr,
    protocol.stderr, resumed.stderr, crossHome.stderr, directFault.stderr)

  return {
    status: 'passed',
    cleanupFaultInjection: {
      kind: 'supervisor group-empty observation failure',
      code: cleanupFaultError.code,
      rootPreserved: true,
      directory: cleanupFaultDirectory,
      actualProcessExit: cleanupFaultProcess.outcome,
      outerCleanup: 'main-root-after-proof',
    },
    lifecycle: sdk.value.lifecycleSummary,
    directCliFaultInjection: {
      kind: 'SIGTERM-ignoring direct ACP CLI fixture',
      boundedMs: Date.now() - faultStarted,
      cleanup: directFaultCleanup,
    },
    runtime: { node: process.version, dsh: dshVersion, kimi: version },
    package: stage.versions,
    defaultAppPackages: [installedPackageStatus('@deepseek-ai/dsh-subagent-acp')],
    fixture: 'generic ACP through disposable SDK + real kimi acp + isolated loopback OpenAI Chat Completions',
    sdkMessages: sdk.messages.length,
    cases,
    cliProtocol: protocolEvidence,
    crossHome: crossHomeEvidence,
    adapterProtocolSeparation: {
      sourceDerived: 'Harness RC4 dsh-subagent-acp src/run.ts and capabilities',
      genericAcpExplicitModel: 'unsupported',
      genericAcpResume: 'unsupported',
      genericAcpStructuredEvents: 'unsupported',
      kimiCliSetModel: 'supported-runtime-verified',
      kimiCliResume: 'supported-runtime-verified',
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
      console.error('AGENT-00 Chat fixture cleanup failed')
    }
    const directClientsClosed = directClients.every(client => client.cleanupProof?.groupEmpty === true
      && client.cleanupProof?.outcome !== undefined)
    await cleanupTemporaryRoot(directory, {
      supervisor: supervisorProof, nativeRanges, fixturesClosed, directClientsClosed,
    }, { expectedFault: primaryError !== undefined })
  }
}

await main().then(report => {
  console.log(JSON.stringify(report, null, 2))
}).catch(reportTopLevelFailure)
