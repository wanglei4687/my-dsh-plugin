import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startChatFixture, startResponsesFixture } from './agent-00-fixture.mjs'
import {
  assertExternalLifecycle,
  assertPublicSafe,
  checkedVersion,
  cleanupTemporaryRoot,
  reportTopLevelFailure,
  resources,
  scrubbedEnv,
  stageNativePackages,
  waitFor,
} from './agent-00-sdk.mjs'
import { runComposeSdk } from './agent-compose-sdk.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const kimi = process.env.AGENT02B_KIMI_BIN || '/opt/homebrew/bin/kimi'
const codexKey = 'sk-agent-compose-synthetic-codex'
const kimiKey = 'sk-agent-compose-synthetic-kimi'
const ambientKey = 'sk-agent-compose-ambient-must-not-reach-child'
const CODEX_TASK = 'CODEX_FIRST'
const KIMI_TASK = 'KIMI_CONCURRENT_PLAN'
let controlSequence = 0

function progress(message) {
  if (process.env.AGENT00_PROGRESS === '1') console.error(`AGENT-COMPOSE ${message}`)
}

function eventText(event) {
  const message = event.data?.message ?? event.data
  return message?.content?.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') ?? ''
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

async function waitForTool(rpc, messages, sessionId, callId) {
  await rpc.waitFor(message => message.method === 'session.event'
    && message.params?.sessionId === sessionId
    && message.params?.event?.type === 'tool/result'
    && message.params.event.data.message.toolCallId === callId)
  return toolEvent(messages, sessionId, callId)
}

async function control(rpc, messages, operation) {
  progress(`control ${operation.operation} ${operation.caseId}`)
  const sequence = ++controlSequence
  const caseId = operation.caseId
  const callId = `agent-compose-control-${sequence}`
  const sessionId = `agent-compose-control-${sequence}`
  const args = { ...operation, caseId }
  await rpc('session/prompt', {
    sessionId,
    contentBlocks: [{ type: 'text', text: `AGENTCOMPOSE ${JSON.stringify({
      operation: 'control', caseId, callId, args,
    })}` }],
  })
  const result = await waitForTool(rpc, messages, sessionId, callId)
  await rpc('session/wait', { sessionId })
  assert.ok(!toolIsError(result), `control ${operation.operation} failed`)
  const parsed = JSON.parse(eventText(result))
  assert.equal(parsed.hostFailure, undefined,
    `host failure in ${operation.operation}: ${parsed.error?.name ?? 'unknown'}/${parsed.error?.code ?? 'unknown'}`)
  return parsed
}

async function prepareParent(rpc, sessionId, cwd) {
  progress(`prepare ${sessionId}`)
  const selected = await rpc('session/working-directory/set', { sessionId, path: cwd })
  assert.equal(realpathSync(selected.cwd), realpathSync(cwd))
}

async function startNative(rpc, messages, {
  caseId, sessionId, tool, name, prompt, extraArgs = {},
}) {
  progress(`native ${caseId} ${tool}`)
  const callId = `agent-compose-${caseId}`
  const args = { description: caseId, name, prompt, ...extraArgs }
  await rpc('session/prompt', {
    sessionId,
    contentBlocks: [{ type: 'text', text: `AGENTCOMPOSE ${JSON.stringify({
      operation: 'nativeCall', caseId, callId, tool, args,
    })}` }],
  })
  const acknowledgement = await waitForTool(rpc, messages, sessionId, callId)
  return { caseId, sessionId, tool, name, callId, acknowledgement }
}

async function finishNative(rpc, messages, started, expectedText) {
  if (toolIsError(started.acknowledgement)) return started
  assert.equal(eventText(started.acknowledgement), `started subagent ${started.name}`)
  await rpc('session/wait', { sessionId: started.sessionId })
  const completions = settlementEvents(messages, started.sessionId)
    .filter(event => eventText(event).includes(expectedText))
  assert.equal(completions.length, 1, `one separate completion for ${started.caseId}`)
  const completion = completions[0]
  assert.ok(completion.seq > started.acknowledgement.seq, 'completion must follow activation acknowledgement')
  assert.equal(eventSource(completion).stopReason, 'completed')
  assert.ok(eventSource(completion).senderSessionId)
  assert.ok(eventText(completion).includes(`Background subagent ${started.name} finished`))
  return { ...started, completion }
}

async function main() {
  const startedAt = Date.now()
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent-compose-'))
  let responses
  let chat
  let supervisorProof
  let nativeRanges = 'unknown'
  let fixturesClosed = false
  let primaryError

  try {
    const stage = await stageNativePackages(join(directory, 'stage'))
    const stagedRoot = join(stage.directory, 'node_modules/@local/dsh-agent-provider')
    await mkdir(stagedRoot, { recursive: true })
    for (const entry of ['adapters', 'contracts']) {
      await cp(join(root, 'dsh-agent-provider', entry), join(stagedRoot, entry), { recursive: true })
    }
    for (const entry of ['index.js', 'package.json', 'cordis.patch.yml', 'README.md']) {
      await cp(join(root, 'dsh-agent-provider', entry), join(stagedRoot, entry))
    }
    for (const entry of ['index.js', 'adapters/codex.js', 'adapters/kimi-acp.js']) {
      assert.deepEqual(await readFile(join(stagedRoot, entry), 'utf8'),
        await readFile(join(root, 'dsh-agent-provider', entry), 'utf8'))
    }

    const workspaces = {}
    for (const name of ['codex', 'kimi', 'codex-permission', 'kimi-permission']) {
      workspaces[name] = join(directory, `worktree-${name}`)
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
    chat = await startChatFixture(join(directory, 'chat-ready'), {
      [kimiKey]: realpathSync(workspaces.kimi),
    })
    await writeFile(join(codexHome, 'config.toml'), [
      'model = "fixture-native-default-model"',
      'model_provider = "fixture"',
      'approval_policy = "on-request"',
      'sandbox_mode = "read-only"',
      'disable_response_storage = true',
      'check_for_update_on_startup = false',
      '',
      '[model_providers.fixture]',
      'name = "AGENT-COMPOSE loopback"',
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
      'default_model = "fixture/model-a"',
      'default_permission_mode = "manual"',
      'default_plan_mode = false',
      'telemetry = false',
      '',
      '[providers.fixture]',
      'type = "openai"',
      `base_url = "${chat.baseUrl}"`,
      'api_key_env = "AGENT_COMPOSE_FAKE_KEY"',
      '',
      '[models."fixture/model-a"]',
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
      AGENT_COMPOSE_FAKE_KEY: kimiKey,
      KIMI_CODE_DISABLE_TELEMETRY: '1',
      DO_NOT_TRACK: '1',
      HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
    }
    const enabledConfig = {
      agents: {
        codex: {
          adapter: 'codex', enabled: true,
          nativeConfig: {
            providerName: 'codex-native', permissionMode: 'never', env: codexEnv, disposeGraceMs: 500,
          },
          adapterOptions: { inferenceLocation: 'remote' },
        },
        'kimi-acp': {
          adapter: 'kimi-acp', enabled: true,
          adapterOptions: {
            nativeProviderName: 'kimi-acp-native', command: kimi, env: kimiEnv,
            homeAuthorization: {
              decision: 'allow', owner: 'agent-compose-owner',
              HOME: kimiUserHome, KIMI_CODE_HOME: kimiHome,
            },
            inferenceLocation: 'remote', disposeEofGraceMs: 1_000, disposeGraceMs: 1_000,
          },
        },
      },
    }

    const patch = join(directory, 'agent-compose-patch.json')
    await writeFile(patch, JSON.stringify([{
      insert: [
        {
          id: 'agent-compose-parent', name: join(root, 'scripts/acceptance/agent-compose-parent.mjs'),
          config: { llmModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js') },
        },
        {
          id: 'agent-compose-control', name: join(root, 'scripts/acceptance/agent-compose-host.mjs'),
          config: {
            toolsModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js'),
            rootModule: join(stagedRoot, 'index.js'), enabledConfig, workspaces,
          },
        },
        {
          id: 'agent-provider-codex-tool', name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: 'codex-native', toolName: 'subagent_codex', maxDepth: 'provider-managed' },
        },
        {
          id: 'agent-provider-kimi-tool', name: '@deepseek-ai/dsh-tool-subagent',
          config: { provider: 'kimi-acp-native', toolName: 'subagent_kimi', maxDepth: 'provider-managed' },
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
    assert.equal(kimiVersion, '2.10.1')

    const cases = {}
    const sdk = await runComposeSdk({
      directory, patch,
      env: { ...scrubbedEnv(sdkHome), OPENAI_API_KEY: ambientKey },
      timeoutMs: 600_000, inspectTimeoutMs: 480_000,
    }, async (rpc, messages) => {
      const disabled = await control(rpc, messages, { operation: 'snapshot', caseId: 'disabled' })
      assert.deepEqual(disabled.providers, { 'codex-native': false, 'kimi-acp-native': false })
      assert.deepEqual(Object.values(disabled.tools).map(tool => tool.registered), [false, false])
      assert.deepEqual(disabled.services, { agentProviders: true, agentExecution: false })
      assert.deepEqual(disabled.descriptors.map(entry => [entry.id, entry.enabled]), [
        ['codex', false], ['kimi-acp', false],
      ])
      assert.equal(disabled.processCount, 0)
      assert.equal(disabled.lifecycleCount, 0)
      cases.disabled = { providers: 0, tools: 0, processes: 0, lifecycle: 0 }

      const enabled = await control(rpc, messages, { operation: 'enable', caseId: 'enable' })
      assert.deepEqual(enabled.snapshot.providers, { 'codex-native': true, 'kimi-acp-native': true })
      for (const [name, tool] of Object.entries(enabled.snapshot.tools)) {
        assert.equal(tool.registered, true, name)
        assert.deepEqual(tool.parameterNames, ['description', 'name', 'prompt'])
        assert.deepEqual([...tool.required].sort(), ['description', 'prompt'])
        assert.equal(tool.parameterNames.includes('model'), false)
        assert.equal(tool.parameterNames.includes('reasoning_effort'), false)
      }
      assert.equal(enabled.snapshot.processCount, 0)
      assert.equal(enabled.discovery.length, 2)
      for (const descriptor of enabled.discovery) {
        assert.equal(descriptor.execution, 'requires-adapter-authorization')
        assert.equal(descriptor.fallback, 'none')
        assert.equal(descriptor.operations.explicitModel, 'unsupported')
        assert.equal(descriptor.operations.resume, 'unsupported')
      }
      cases.enabled = { providers: 2, tools: 2, processesBeforeCalls: 0, discovery: 2 }

      const codexSession = 'agent-compose-codex-parent'
      const kimiSession = 'agent-compose-kimi-parent'
      await prepareParent(rpc, kimiSession, workspaces.kimi)
      const kimiStarted = await startNative(rpc, messages, {
        caseId: 'kimi-plan', sessionId: kimiSession, tool: 'subagent_kimi', name: 'compose-kimi',
        prompt: `Plan/review task ${KIMI_TASK}. Review a two-step synthetic change and return a concise plan.`,
      })
      assert.ok(!toolIsError(kimiStarted.acknowledgement))
      assert.equal(eventText(kimiStarted.acknowledgement), 'started subagent compose-kimi')
      await waitFor(join(directory, 'chat-ready', `${kimiKey}-1.json`))

      await prepareParent(rpc, codexSession, workspaces.codex)
      const codexStarted = await startNative(rpc, messages, {
        caseId: 'codex-coding', sessionId: codexSession, tool: 'subagent_codex', name: 'compose-codex',
        prompt: `Coding task ${CODEX_TASK}. Return a small synthetic JavaScript function as text; do not modify files.`,
      })
      assert.ok(!toolIsError(codexStarted.acknowledgement))
      assert.equal(eventText(codexStarted.acknowledgement), 'started subagent compose-codex')
      await waitFor(join(directory, 'responses-ready', `${CODEX_TASK}.json`))

      const inFlight = await control(rpc, messages, { operation: 'snapshot', caseId: 'parallel-in-flight' })
      assert.equal(inFlight.processCount, 2)
      assert.deepEqual(inFlight.processes.map(record => realpathSync(record.cwd)).sort(),
        [realpathSync(workspaces.codex), realpathSync(workspaces.kimi)].sort())
      assert.ok(inFlight.lifecycleCount >= 2)
      await writeFile(join(directory, 'chat-ready', `${KIMI_TASK}.release`), 'release')

      const codexDone = await finishNative(rpc, messages, codexStarted, 'CODEX_ANSWER_FIRST')
      const kimiDone = await finishNative(rpc, messages, kimiStarted,
        `${realpathSync(workspaces.kimi)}:${KIMI_TASK}`)
      assert.ok(codexDone.completion && kimiDone.completion)
      const codexCompletionText = eventText(codexDone.completion)
      const kimiCompletionText = eventText(kimiDone.completion)
      assert.equal(codexCompletionText.includes(KIMI_TASK), false)
      assert.equal(kimiCompletionText.includes(CODEX_TASK), false)
      assert.equal(kimiCompletionText.includes(realpathSync(workspaces.codex)), false)
      assert.equal(settlementEvents(messages, codexSession).some(event => eventText(event).includes(KIMI_TASK)), false)
      assert.equal(settlementEvents(messages, kimiSession).some(event => eventText(event).includes(CODEX_TASK)), false)
      cases.parallel = {
        activationAcknowledgements: 2, separateCompletions: 2, distinctWorkspaces: true,
        distinctParents: codexSession !== kimiSession, freshContext: true, crossTaskMarkers: 0,
      }

      const codexPermissionSession = 'agent-compose-codex-permission-parent'
      await prepareParent(rpc, codexPermissionSession, workspaces['codex-permission'])
      const codexPermission = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'codex-permission', sessionId: codexPermissionSession,
        tool: 'subagent_codex', name: 'compose-codex-permission', prompt: 'CODEX_PERMISSION',
      }), 'CODEX_PERMISSION_DENIED_FINAL')
      const kimiPermissionSession = 'agent-compose-kimi-permission-parent'
      await prepareParent(rpc, kimiPermissionSession, workspaces['kimi-permission'])
      const kimiPermission = await finishNative(rpc, messages, await startNative(rpc, messages, {
        caseId: 'kimi-permission', sessionId: kimiPermissionSession,
        tool: 'subagent_kimi', name: 'compose-kimi-permission', prompt: 'KIMI_PERMISSION',
      }), 'KIMI_PERMISSION_DENIED_RESULT')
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
        await assert.rejects(readFile(join(workspace, marker), 'utf8'), error => error?.code === 'ENOENT')
      }
      cases.permission = {
        codex: { mode: 'never', providerRequests: 2, denied: true, markerCreated: false,
          completionAfterAck: codexPermission.completion.seq > codexPermission.acknowledgement.seq },
        kimi: { mode: 'reject', providerRequests: 2, denied: true, markerCreated: false,
          completionAfterAck: kimiPermission.completion.seq > kimiPermission.acknowledgement.seq },
      }

      const beforeUnsupported = await control(rpc, messages, { operation: 'snapshot', caseId: 'before-unsupported' })
      const providerRequestsBefore = responses.requests.length + chat.requests.length
      const unsupported = []
      for (const [tool, task] of [['subagent_codex', 'CODEX_UNSUPPORTED'], ['subagent_kimi', 'KIMI_UNSUPPORTED']]) {
        for (const [field, value] of [['model', 'fixture/not-authorized'], ['reasoning_effort', 'high']]) {
          const caseId = `${tool}-${field}`
          const sessionId = `agent-compose-deny-${tool}-${field}`
          const outcome = await startNative(rpc, messages, {
            caseId, sessionId, tool, name: `deny-${field === 'model' ? 'model' : 'effort'}`,
            prompt: `${task} schema-only rejection fixture`, extraArgs: { [field]: value },
          })
          await rpc('session/wait', { sessionId })
          if (process.env.AGENT00_PROGRESS === '1') {
            assertPublicSafe(outcome.acknowledgement.data)
            progress(`unsupported result ${caseId}: ${JSON.stringify(outcome.acknowledgement.data).slice(0, 2_000)}`)
          }
          const rejected = toolIsError(outcome.acknowledgement)
          const completions = settlementEvents(messages, sessionId)
          progress(`unsupported completions ${caseId}: ${completions.length}`)
          assert.equal(completions.length, rejected ? 0 : 1)
          if (!rejected) {
            assert.equal(eventText(outcome.acknowledgement), `started subagent ${outcome.name}`)
            assert.equal(eventSource(completions[0]).stopReason, 'completed')
          }
          const code = outcome.acknowledgement.data.error?.code ?? null
          if (rejected) assert.equal(code, 'MODEL_SELECTION_DISABLED')
          unsupported.push({ tool, field, rejected, accepted: !rejected, code, completionCount: completions.length })
        }
      }
      const afterUnsupported = await control(rpc, messages, { operation: 'snapshot', caseId: 'after-unsupported' })
      cases.unsupported = {
        outcomes: unsupported,
        additionalProcesses: afterUnsupported.processCount - beforeUnsupported.processCount,
        additionalLifecycle: afterUnsupported.lifecycleCount - beforeUnsupported.lifecycleCount,
        additionalProviderRequests: responses.requests.length + chat.requests.length - providerRequestsBefore,
      }
      const acceptedUnsupported = unsupported.filter(outcome => outcome.accepted).length

      const beforeUnloadRequests = responses.requests.length + chat.requests.length
      const unloaded = await control(rpc, messages, { operation: 'unload', caseId: 'unload' })
      assert.deepEqual(unloaded.providers, { 'codex-native': false, 'kimi-acp-native': false })
      assert.deepEqual(Object.values(unloaded.tools).map(tool => tool.registered), [false, false])
      assert.deepEqual(unloaded.services, { agentProviders: false, agentExecution: false })
      const afterUnload = []
      for (const tool of ['subagent_codex', 'subagent_kimi']) {
        const sessionId = `agent-compose-after-unload-${tool}`
        const rejected = await startNative(rpc, messages, {
          caseId: `after-unload-${tool}`, sessionId, tool, name: 'after-unload', prompt: 'unloaded tool rejection',
        })
        await rpc('session/wait', { sessionId })
        assert.equal(toolIsError(rejected.acknowledgement), true)
        afterUnload.push({ tool, rejected: true })
      }
      const finalProcesses = await control(rpc, messages, { operation: 'processes', caseId: 'final-processes' })
      assert.equal(finalProcesses.count, 4 + acceptedUnsupported)
      assert.equal(finalProcesses.status, 'quiescent')
      assert.equal(finalProcesses.allExitObserved, true)
      assert.equal(responses.requests.length + chat.requests.length, beforeUnloadRequests)
      nativeRanges = 'quiescent'

      const lifecycle = assertExternalLifecycle(finalProcesses.lifecycle, finalProcesses.acceptedChildIds, 4 + acceptedUnsupported)
      const acceptedCodexUnsupported = unsupported.filter(outcome => outcome.accepted && outcome.tool === 'subagent_codex').length
      const acceptedKimiUnsupported = unsupported.filter(outcome => outcome.accepted && outcome.tool === 'subagent_kimi').length
      assert.equal(finalProcesses.lifecycle.filter(event => event.kind === 'start' && event.provider === 'codex-native').length,
        2 + acceptedCodexUnsupported)
      assert.equal(finalProcesses.lifecycle.filter(event => event.kind === 'start' && event.provider === 'kimi-acp-native').length,
        2 + acceptedKimiUnsupported)
      assert.ok(finalProcesses.lifecycle.every(event => event.kind === 'start' || event.stopReason === 'completed'))
      const startsByParent = new Map(finalProcesses.lifecycle.filter(event => event.kind === 'start')
        .map(event => [`${event.parentSessionId}:${event.provider}`, event]))
      for (const [sessionId, provider] of [
        [codexSession, 'codex-native'], [kimiSession, 'kimi-acp-native'],
        [codexPermissionSession, 'codex-native'], [kimiPermissionSession, 'kimi-acp-native'],
      ]) {
        const start = startsByParent.get(`${sessionId}:${provider}`)
        assert.ok(start?.runId && start.childId)
        const completion = settlementEvents(messages, sessionId)[0]
        assert.equal(eventSource(completion).senderSessionId, start.childId)
      }

      const codexManifest = JSON.parse(await readFile(join(stage.directory,
        'node_modules/@openai/codex/package.json'), 'utf8'))
      const expectedCodexWrapper = join(stage.directory, 'node_modules/@openai/codex', codexManifest.bin.codex)
      const codexProcesses = finalProcesses.records.filter(record => record.argv.includes('app-server'))
      const kimiProcesses = finalProcesses.records.filter(record => record.argv.includes('acp'))
      assert.equal(codexProcesses.length, 2 + acceptedCodexUnsupported)
      assert.equal(kimiProcesses.length, 2 + acceptedKimiUnsupported)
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
      for (const cwd of [workspaces.codex, workspaces['codex-permission']]) {
        assert.ok(codexProcesses.some(record => realpathSync(record.cwd) === realpathSync(cwd)))
      }
      for (const cwd of [workspaces.kimi, workspaces['kimi-permission']]) {
        assert.ok(kimiProcesses.some(record => realpathSync(record.cwd) === realpathSync(cwd)))
      }

      const codexMainRequest = responses.requests.find(request => request.task === CODEX_TASK)
      const kimiMainRequest = chat.requests.find(request => request.task === KIMI_TASK)
      assert.ok(codexMainRequest.texts.join('\n').includes(CODEX_TASK))
      assert.equal(codexMainRequest.texts.join('\n').includes(KIMI_TASK), false)
      assert.ok(kimiMainRequest.text.includes(KIMI_TASK))
      assert.equal(kimiMainRequest.text.includes(CODEX_TASK), false)
      assert.equal(kimiMainRequest.text.includes('CODEX_ANSWER_FIRST'), false)
      assert.equal(responses.requests.length, 3 + acceptedCodexUnsupported)
      assert.equal(chat.requests.length, 3 + acceptedKimiUnsupported)
      assert.ok(responses.requests.every(request => request.authorization === `Bearer ${codexKey}`))
      assert.ok(chat.requests.every(request => request.key === kimiKey))
      assert.equal(messages.filter(message => message.method === 'subagent.started').length, 0)
      assert.equal(messages.filter(message => message.method === 'subagent.finished').length, 0)
      if (acceptedUnsupported > 0) {
        assert.fail(`AGENT-COMPOSE Host accepted unsupported per-call fields: ${unsupported
          .filter(outcome => outcome.accepted).map(outcome => `${outcome.tool}.${outcome.field}`).join(', ')}`)
      }

      return {
        lifecycle,
        processCount: finalProcesses.count,
        processStatus: finalProcesses.status,
        responsesRequests: responses.requests.length,
        chatRequests: chat.requests.length,
        sdkMessages: messages.length,
        externalSdkNotifications: 0,
        postUnload: afterUnload,
      }
    })
    supervisorProof = sdk.cleanup
    assertPublicSafe(cases, sdk.value, sdk.messages, sdk.stderr)
    assert.equal(JSON.stringify(sdk.messages).includes(ambientKey), false)
    assert.equal(JSON.stringify(sdk.messages).includes('AGENT00_AMBIENT_MUST_BE_SCRUBBED'), false)

    return {
      status: 'passed',
      command: 'node scripts/acceptance/agent-compose.mjs',
      runtime: { node: process.version, dsh: dshVersion, kimi: kimiVersion },
      stagedPackages: stage.versions,
      rootComposition: {
        stagedPackage: '@local/dsh-agent-provider',
        officialImports: 'default bare specifiers; no nativeModules option',
        loader: 'installed DSH SDK profile with real Loader-mounted test host and Host tool entries',
      },
      npmIsolation: stage.npmIsolation,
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
      await Promise.all([responses?.close(), chat?.close()])
      fixturesClosed = true
    } catch {
      console.error('AGENT-COMPOSE loopback fixture cleanup failed')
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
