import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startResponsesFixture } from './agent-00-fixture.mjs'
import {
  assertExternalLifecycle, assertPublicSafe, checkedVersion, cleanupTemporaryRoot,
  cli, control, installedPackageStatus, reportTopLevelFailure, root, runSdk, scrubbedEnv,
  stageNativePackages, waitFor, writePatch,
} from './agent-00-sdk.mjs'

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent00-native-'))
  let responses
  const supervisorProofs = []
  let nativeRanges = 'unknown'
  let fixturesClosed = false
  let primaryError
  try {
  const stage = await stageNativePackages(join(directory, 'stage'))
  responses = await startResponsesFixture(join(directory, 'responses-ready'))
  const mock = join(root, 'scripts/acceptance/agent-00-fixture.mjs')
  const providers = []
  const mockProvider = (key, env = {}) => {
    providers.push({
      key, type: 'acp',
      config: {
        providerName: key, command: process.execPath, args: [mock], permission: 'reject',
        disposeEofGraceMs: 100, disposeGraceMs: 300,
        env: { PATH: process.env.PATH, HOME: join(directory, 'mock-home'), ...env },
      },
    })
  }
  const workspace = name => join(directory, name)
  for (const name of [
    'mock-success', 'mock-a', 'mock-b', 'mock-permission', 'mock-cancel', 'mock-deadline',
    'mock-init-cancel', 'mock-session-cancel', 'mock-complete', 'mock-limit', 'mock-refusal',
    'mock-max-tokens', 'mock-crash', 'mock-malformed', 'mock-image', 'mock-env', 'mock-unload',
  ]) await mkdir(workspace(name), { recursive: true })

  mockProvider('mock-success', { MOCK_TEXT: 'MOCK_FINAL_ANSWER', MOCK_THOUGHT: '1' })
  for (const [key, task] of [['mock-a', 'A'], ['mock-b', 'B']]) {
    mockProvider(key, {
      MOCK_ECHO_CWD: '1',
      MOCK_PROMPT_HOLD: join(directory, `${task}.hold`),
      MOCK_READY_FILE: join(directory, `${task}.ready`),
    })
    await writeFile(join(directory, `${task}.hold`), 'hold')
  }
  mockProvider('mock-permission', { MOCK_PERMISSION: '1' })
  mockProvider('mock-cancel', {
    MOCK_TEXT: 'MOCK_CANCEL_PARTIAL', MOCK_HANG: '1', MOCK_IGNORE_CANCEL: '1',
    MOCK_READY_FILE: join(directory, 'mock-cancel.ready'),
    MOCK_DESCENDANT_FILE: join(directory, 'mock-descendant.pid'),
  })
  mockProvider('mock-deadline', {
    MOCK_TEXT: 'MOCK_DEADLINE_PARTIAL', MOCK_HANG: '1',
    MOCK_READY_FILE: join(directory, 'mock-deadline.ready'),
  })
  mockProvider('mock-init-cancel', {
    MOCK_INITIALIZE_READY: join(directory, 'mock-init.ready'),
    MOCK_INITIALIZE_GO: join(directory, 'mock-init.go'),
  })
  mockProvider('mock-session-cancel', {
    MOCK_NEWSESSION_READY: join(directory, 'mock-session.ready'),
    MOCK_NEWSESSION_GO: join(directory, 'mock-session.go'),
  })
  mockProvider('mock-complete', { MOCK_TEXT: 'MOCK_COMPLETE' })
  mockProvider('mock-limit', { MOCK_TEXT: 'MOCK_LIMIT_PARTIAL', MOCK_STOP: 'max_turn_requests' })
  mockProvider('mock-refusal', { MOCK_STOP: 'refusal' })
  mockProvider('mock-max-tokens', { MOCK_STOP: 'max_tokens' })
  mockProvider('mock-crash', { MOCK_TEXT: 'MOCK_CRASH_PARTIAL', MOCK_CRASH_AFTER_CHUNK: '1' })
  mockProvider('mock-malformed', { MOCK_MISSING_SESSION_ID: '1' })
  mockProvider('mock-image', {
    MOCK_TEXT: 'MOCK_EMPTY_IMAGE_PROMPT_ACCEPTED',
    MOCK_PROMPT_FILE: join(directory, 'mock-image-prompt.json'),
  })
  mockProvider('mock-env', {
    MOCK_REPORT_ENV: '1', MOCK_EXPLICIT_KEY: 'SYNTHETIC_EXPLICIT_ALLOWED',
  })
  mockProvider('mock-unload', { MOCK_TEXT: 'MOCK_UNLOAD' })
  providers.push({
    key: 'mock-spawn-missing', type: 'acp',
    config: {
      providerName: 'mock-spawn-missing', command: join(directory, 'missing-agent00-binary'),
      args: [], permission: 'reject', env: {}, disposeEofGraceMs: 100, disposeGraceMs: 300,
    },
  })

  const codexHome = join(directory, 'codex-home')
  const codexWorkspaces = join(directory, 'codex-workspaces')
  await mkdir(codexHome, { recursive: true })
  await mkdir(codexWorkspaces, { recursive: true })
  await writeFile(join(codexHome, 'config.toml'), [
    'model = "fixture-native-default-model"',
    'model_provider = "fixture"',
    'approval_policy = "on-request"',
    'sandbox_mode = "read-only"',
    'disable_response_storage = true',
    'check_for_update_on_startup = false',
    '',
    '[model_providers.fixture]',
    'name = "AGENT-00 loopback"',
    `base_url = "${responses.baseUrl}"`,
    'env_key = "OPENAI_API_KEY"',
    'wire_api = "responses"',
    'requires_openai_auth = false',
    '',
    '[analytics]',
    'enabled = false',
    '',
  ].join('\n'))
  const codexEnv = {
    PATH: process.env.PATH,
    HOME: join(directory, 'codex-user-home'),
    CODEX_HOME: codexHome,
    XDG_CONFIG_HOME: join(directory, 'codex-xdg'),
    OPENAI_API_KEY: 'sk-agent00-synthetic-codex',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
  }
  providers.push(
    {
      key: 'codex-default', type: 'codex',
      config: {
        providerName: 'codex-default', env: codexEnv,
        permissionMode: 'never', disposeGraceMs: 500,
      },
    },
    {
      key: 'codex-static', type: 'codex',
      config: {
        providerName: 'codex-static', model: 'fixture-static-model', env: codexEnv,
        permissionMode: 'never', disposeGraceMs: 500,
      },
    },
  )
  for (const name of ['codex-default', 'codex-static', 'codex-first', 'codex-second', 'codex-permission', 'codex-cancel', 'codex-deadline', 'codex-error']) {
    await mkdir(join(codexWorkspaces, name), { recursive: true })
  }

  const patch = join(directory, 'sdk-patch.json')
  await writePatch(patch, providers, stage)
  const version = checkedVersion(cli, ['--version'], {
    cwd: directory, env: scrubbedEnv(directory), encoding: 'utf8', timeout: 10_000,
  }).trim()
  assert.equal(version, '0.4.0-alpha.1')
  const cases = {}
  const sdk = await runSdk({
    directory, patch, env: scrubbedEnv(directory), timeoutMs: 600_000,
  }, async (rpc, messages) => {
    for (const provider of ['mock-success', 'codex-default', 'codex-static']) {
      const found = await control(rpc, messages, { operation: 'discover', caseId: `discover-${provider}`, provider })
      assert.equal(found.registered, true)
      assert.deepEqual(found.capabilities, {
        agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false,
      })
      assert.equal(found.inheritsParentContext, false)
      assert.equal(found.continuable, false)
      assert.equal(found.sourceDerived.sourceRevision, 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4')
      assert.equal(found.sourceDerived.resume, 'unsupported-by-adapter-source')
      assert.equal(found.sourceDerived.structuredEvents, 'unsupported-by-adapter-source')
    }
    const duplicate = await control(rpc, messages, {
      operation: 'duplicate', caseId: 'duplicate', provider: 'mock-success',
    })
    assert.equal(duplicate.duplicateAccepted, false)
    assert.equal(duplicate.error.code, 'DUPLICATE_PROVIDER')
    assert.equal(duplicate.spawnDelta, 0)
    cases.duplicate = duplicate

    const unknown = await control(rpc, messages, {
      operation: 'start', caseId: 'unknown', provider: 'not-registered', prompt: 'MOCK_UNKNOWN',
    })
    assert.equal(unknown.accepted, false)
    assert.equal(unknown.error.code, 'NO_PROVIDER')
    assert.equal(unknown.spawnDelta, 0)
    cases.unknown = unknown

    for (const [name, extra] of [
      ['model', { agentOptions: { provider: 'fixture', model: 'explicit-model' } }],
      ['schema', { outputSchema: { type: 'object' } }],
      ['depth', { maxDepth: 0 }],
    ]) {
      const denied = await control(rpc, messages, {
        operation: 'start', caseId: `unsupported-${name}`, provider: 'mock-success',
        prompt: `MOCK_UNSUPPORTED_${name}`, ...extra,
      })
      assert.equal(denied.accepted, false)
      assert.equal(denied.error.code, 'UNSUPPORTED_CAPABILITY')
      assert.equal(denied.spawnDelta, 0)
      cases[`unsupported-${name}`] = denied
    }

    const mockStarted = await control(rpc, messages, {
      operation: 'start', caseId: 'success', provider: 'mock-success', prompt: 'MOCK_SUCCESS',
      cwd: workspace('mock-success'), delivery: 'parent',
    })
    assert.equal(mockStarted.accepted, true, JSON.stringify(mockStarted))
    cases.mockSuccess = await control(rpc, messages, { operation: 'result', caseId: 'success' })
    assert.deepEqual(cases.mockSuccess.result, {
      output: [{ type: 'text', text: 'MOCK_FINAL_ANSWER' }], stopReason: 'completed',
    })
    assert.equal(cases.mockSuccess.cleanup.status, 'quiescent')
    assert.equal(cases.mockSuccess.usage, 'unknown')
    assert.equal(cases.mockSuccess.cost, 'unknown')

    for (const suffix of ['A', 'B']) {
      await control(rpc, messages, {
        operation: 'start', caseId: `cwd-${suffix}`, provider: `mock-${suffix.toLowerCase()}`,
        prompt: `MOCK_CWD_${suffix}`, cwd: workspace(`mock-${suffix.toLowerCase()}`),
      })
    }
    await Promise.all(['A', 'B'].map(suffix => waitFor(join(directory, `${suffix}.ready`))))
    await Promise.all(['A', 'B'].map(suffix => rm(join(directory, `${suffix}.hold`))))
    const cwdResults = []
    for (const suffix of ['A', 'B']) {
      cwdResults.push(await control(rpc, messages, { operation: 'result', caseId: `cwd-${suffix}` }))
    }
    cwdResults.forEach((entry, index) => {
      const suffix = index === 0 ? 'A' : 'B'
      const expected = workspace(`mock-${suffix.toLowerCase()}`)
      assert.equal(entry.result.stopReason, 'completed')
      assert.equal(entry.result.output[0].text, `${realpathSync(expected)}\n${expected}`)
      assert.equal(entry.cleanup.status, 'quiescent')
    })
    cases.cwdIsolation = cwdResults

    await control(rpc, messages, {
      operation: 'start', caseId: 'cross-scope', provider: 'mock-a',
      prompt: 'MOCK_CROSS_SCOPE', cwd: workspace('mock-b'),
    })
    cases.crossScope = await control(rpc, messages, { operation: 'result', caseId: 'cross-scope' })
    assert.equal(cases.crossScope.result.stopReason, 'completed')
    assert.equal(cases.crossScope.result.output[0].text,
      `${realpathSync(workspace('mock-b'))}\n${workspace('mock-b')}`)
    cases.crossScope.nativeScopeTicket = 'absent'
    cases.crossScope.nativeWorkspaceAuthorization = 'not-enforced-for-trusted-callers'

    await control(rpc, messages, {
      operation: 'start', caseId: 'permission', provider: 'mock-permission',
      prompt: 'MOCK_PERMISSION', cwd: workspace('mock-permission'),
    })
    cases.mockPermission = await control(rpc, messages, { operation: 'result', caseId: 'permission' })
    assert.equal(cases.mockPermission.result.stopReason, 'aborted')
    assert.match(cases.mockPermission.result.diagnostic, /decision: denied/)
    assert.equal(cases.mockPermission.cleanup.status, 'quiescent')

    await control(rpc, messages, {
      operation: 'start', caseId: 'cancel', provider: 'mock-cancel', prompt: 'MOCK_CANCEL',
      cwd: workspace('mock-cancel'),
    })
    await waitFor(join(directory, 'mock-cancel.ready'))
    cases.mockCancel = await control(rpc, messages, {
      operation: 'cancel', caseId: 'cancel', descendantFile: join(directory, 'mock-descendant.pid'),
    })
    assert.equal(cases.mockCancel.result.stopReason, 'aborted')
    assert.equal(cases.mockCancel.cleanup.status, 'quiescent')
    assert.equal(cases.mockCancel.descendant.observed, true)
    assert.equal(cases.mockCancel.descendant.alive, false)

    const deadlineStarted = await control(rpc, messages, {
      operation: 'start', caseId: 'deadline', provider: 'mock-deadline', prompt: 'MOCK_DEADLINE',
      cwd: workspace('mock-deadline'), deadlineMs: 500,
    })
    assert.equal(deadlineStarted.deadlineArmed, true)
    assert.equal(deadlineStarted.deadlineMs, 500)
    await waitFor(join(directory, 'mock-deadline.ready'))
    cases.mockDeadline = await control(rpc, messages, { operation: 'result', caseId: 'deadline' })
    assert.equal(cases.mockDeadline.result.stopReason, 'aborted')
    assert.equal(cases.mockDeadline.callerDeadlineFired, true)
    assert.equal(cases.mockDeadline.callerStopClass, 'timeout')

    for (const [caseId, provider, readyFile] of [
      ['init-cancel', 'mock-init-cancel', join(directory, 'mock-init.ready')],
      ['session-cancel', 'mock-session-cancel', join(directory, 'mock-session.ready')],
    ]) {
      const cancelled = await control(rpc, messages, {
        operation: 'startCancelled', caseId, provider, readyFile, cwd: workspace(`mock-${caseId}`),
      })
      assert.equal(cancelled.accepted, false)
      assert.equal(cancelled.readyObserved, true)
      assert.equal(cancelled.abortObserved, true)
      assert.equal(cancelled.abortClassification, 'aborted-after-request')
      assert.equal(cancelled.reasonPropagation, 'unobservable')
      assert.equal(cancelled.startTerminal, 'rejected')
      assert.match(cancelled.error.message, /aborted/)
      assert.equal(cancelled.cleanup.status, 'quiescent')
      cases[caseId] = cancelled
    }

    await control(rpc, messages, {
      operation: 'start', caseId: 'complete', provider: 'mock-complete',
      prompt: 'MOCK_COMPLETE', cwd: workspace('mock-complete'),
    })
    cases.afterComplete = await control(rpc, messages, { operation: 'afterComplete', caseId: 'complete' })
    assert.equal(cases.afterComplete.result.stopReason, 'completed')
    assert.equal(cases.afterComplete.afterCompletionDisposeCalls, 2)

    for (const [caseId, provider, stopReason, category] of [
      ['limit', 'mock-limit', 'error', 'remote-limit'],
      ['refusal', 'mock-refusal', 'refusal', null],
      ['max-tokens', 'mock-max-tokens', 'max-tokens', null],
      ['crash', 'mock-crash', 'error', 'process-exit'],
    ]) {
      await control(rpc, messages, {
        operation: 'start', caseId, provider, prompt: `MOCK_${caseId}`, cwd: directory,
      })
      const settled = await control(rpc, messages, { operation: 'result', caseId })
      assert.equal(settled.result.stopReason, stopReason)
      if (category) assert.match(settled.result.diagnostic, new RegExp(`category: ${category}`))
      assert.equal(settled.cleanup.status, 'quiescent')
      cases[`error-${caseId}`] = settled
    }
    const malformed = await control(rpc, messages, {
      operation: 'start', caseId: 'malformed', provider: 'mock-malformed', prompt: 'MOCK_MALFORMED', cwd: directory,
    })
    assert.equal(malformed.accepted, false)
    assert.match(malformed.error.message, /category: protocol/)
    assert.equal(malformed.cleanup.status, 'quiescent')
    cases.malformed = malformed

    const spawnMissing = await control(rpc, messages, {
      operation: 'start', caseId: 'spawn-missing', provider: 'mock-spawn-missing',
      prompt: 'MOCK_SPAWN_MISSING', cwd: directory,
    })
    assert.equal(spawnMissing.accepted, false)
    assert.match(spawnMissing.error.message, /stage: initialize; category: transport/)
    assert.equal(spawnMissing.spawnDelta, 1)
    assert.equal(spawnMissing.cleanup.status, 'quiescent')
    cases.spawnMissing = spawnMissing

    await control(rpc, messages, {
      operation: 'start', caseId: 'image', provider: 'mock-image', cwd: workspace('mock-image'),
      promptBlocks: [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'AA==' } }],
    })
    cases.mockImage = await control(rpc, messages, { operation: 'result', caseId: 'image' })
    assert.equal(cases.mockImage.result.stopReason, 'completed')
    assert.deepEqual(JSON.parse(await readFile(join(directory, 'mock-image-prompt.json'), 'utf8')), [])

    await control(rpc, messages, {
      operation: 'start', caseId: 'env', provider: 'mock-env', prompt: 'MOCK_ENV', cwd: workspace('mock-env'),
    })
    cases.environment = await control(rpc, messages, { operation: 'result', caseId: 'env' })
    assert.deepEqual(JSON.parse(cases.environment.result.output[0].text), {
      ambient: null, explicit: 'SYNTHETIC_EXPLICIT_ALLOWED',
    })

    const unloaded = await control(rpc, messages, {
      operation: 'unmount', caseId: 'mock-unload', provider: 'mock-unload',
    })
    assert.equal(unloaded.registered, false)
    const missing = await control(rpc, messages, {
      operation: 'start', caseId: 'unloaded-start', provider: 'mock-unload', prompt: 'MOCK_UNLOAD', cwd: directory,
    })
    assert.equal(missing.error.code, 'NO_PROVIDER')
    assert.equal(missing.spawnDelta, 0)
    const remounted = await control(rpc, messages, {
      operation: 'remount', caseId: 'mock-unload', provider: 'mock-unload',
    })
    assert.equal(remounted.registered, true)
    cases.unload = { unloaded, missing, remounted }

    for (const [caseId, provider, task, expectedModel, expectedAnswer] of [
      ['codex-default-run', 'codex-default', 'CODEX_DEFAULT', 'fixture-native-default-model', 'CODEX_ANSWER:CODEX_DEFAULT'],
      ['codex-static-run', 'codex-static', 'CODEX_STATIC', 'fixture-static-model', 'CODEX_ANSWER:CODEX_STATIC'],
      ['codex-first-run', 'codex-default', 'CODEX_FIRST', 'fixture-native-default-model', 'CODEX_ANSWER_FIRST'],
      ['codex-second-run', 'codex-default', 'CODEX_SECOND', 'fixture-native-default-model', 'CODEX_ANSWER_SECOND'],
    ]) {
      const started = await control(rpc, messages, {
        operation: 'start', caseId, provider, prompt: task,
        cwd: join(codexWorkspaces, caseId.replace(/-run$/, '')),
      })
      assert.equal(started.accepted, true)
      const settled = await control(rpc, messages, { operation: 'result', caseId })
      assert.deepEqual(settled.result, {
        output: [{ type: 'text', text: expectedAnswer }], stopReason: 'completed',
      })
      assert.equal(settled.cleanup.status, 'quiescent')
      const request = responses.requests.find(entry => entry.task === task)
      assert.equal(request.model, expectedModel)
      assert.equal(request.authorization, 'Bearer sk-agent00-synthetic-codex')
      assert.ok(request.texts.includes(task))
      if (task === 'CODEX_SECOND') {
        assert.equal(request.texts.some(text => text.includes('CODEX_FIRST') || text.includes('CODEX_ANSWER_FIRST')), false)
      }
      cases[caseId] = {
        started, settled,
        request: {
          method: request.method, path: request.path, authorization: request.authorization,
          model: request.model, task: request.task, count: request.count,
        },
      }
    }

    await control(rpc, messages, {
      operation: 'start', caseId: 'codex-permission-run', provider: 'codex-default',
      prompt: 'CODEX_PERMISSION', cwd: join(codexWorkspaces, 'codex-permission'),
    })
    const codexPermission = await control(rpc, messages, { operation: 'result', caseId: 'codex-permission-run' })
    const permissionRequests = responses.requests.filter(request => request.task === 'CODEX_PERMISSION')
    assert.equal(permissionRequests.length, 2)
    assert.deepEqual(permissionRequests.map(request => request.count), [1, 2])
    assert.ok(permissionRequests.every(request => request.path === '/v1/responses'))
    assert.ok(permissionRequests.every(request => request.authorization === 'Bearer sk-agent00-synthetic-codex'))
    assert.ok(permissionRequests[1].inputTypes.includes('function_call'))
    assert.ok(permissionRequests[1].inputTypes.includes('function_call_output'))
    assert.equal(permissionRequests[1].toolOutputs.length, 1)
    assert.match(permissionRequests[1].toolOutputs[0], /denied|reject|approval|permission|never/i)
    assert.deepEqual(codexPermission.result, {
      output: [{ type: 'text', text: 'CODEX_PERMISSION_DENIED_FINAL' }], stopReason: 'completed',
    })
    assert.equal(existsSync(join(codexWorkspaces, 'codex-permission', 'approval-side-effect')), false)
    cases.codexPermission = {
      ...codexPermission,
      requestSequence: permissionRequests.map(request => ({
        count: request.count, path: request.path, inputTypes: request.inputTypes,
        denialToolResult: request.toolOutputs.length === 1,
      })),
      markerCreated: false,
    }

    await control(rpc, messages, {
      operation: 'start', caseId: 'codex-cancel-run', provider: 'codex-default', prompt: 'CODEX_HOLD',
      cwd: join(codexWorkspaces, 'codex-cancel'),
    })
    await waitFor(join(directory, 'responses-ready', 'CODEX_HOLD.json'))
    cases['codex-cancel-run'] = await control(rpc, messages, { operation: 'cancel', caseId: 'codex-cancel-run' })
    assert.equal(cases['codex-cancel-run'].result.stopReason, 'aborted')
    assert.equal(cases['codex-cancel-run'].cleanup.status, 'quiescent')

    const codexDeadlineStarted = await control(rpc, messages, {
      operation: 'start', caseId: 'codex-deadline-run', provider: 'codex-default', prompt: 'CODEX_DEADLINE',
      cwd: join(codexWorkspaces, 'codex-deadline'), deadlineMs: 500,
    })
    assert.equal(codexDeadlineStarted.deadlineArmed, true)
    await waitFor(join(directory, 'responses-ready', 'CODEX_DEADLINE.json'))
    cases['codex-deadline-run'] = await control(rpc, messages, { operation: 'result', caseId: 'codex-deadline-run' })
    assert.equal(cases['codex-deadline-run'].result.stopReason, 'aborted')
    assert.equal(cases['codex-deadline-run'].callerDeadlineFired, true)
    assert.equal(cases['codex-deadline-run'].callerStopClass, 'timeout')
    assert.equal(cases['codex-deadline-run'].cleanup.status, 'quiescent')

    await control(rpc, messages, {
      operation: 'start', caseId: 'codex-error-run', provider: 'codex-default',
      prompt: 'CODEX_SERVICE_ERROR', cwd: join(codexWorkspaces, 'codex-error'),
    })
    cases.codexServiceError = await control(rpc, messages, { operation: 'result', caseId: 'codex-error-run' })
    assert.equal(cases.codexServiceError.result.stopReason, 'error')
    assert.match(cases.codexServiceError.result.diagnostic, /category: (service|product-error)/)
    assert.ok(!cases.codexServiceError.result.diagnostic.includes('AGENT00_PRIVATE_CANARY'))

    const codexImage = await control(rpc, messages, {
      operation: 'start', caseId: 'codex-image', provider: 'codex-default', cwd: codexWorkspaces,
      promptBlocks: [{ type: 'image', source: { type: 'base64', mediaType: 'image/png', data: 'AA==' } }],
    })
    assert.equal(codexImage.accepted, false)
    assert.equal(codexImage.spawnDelta, 0)
    assert.match(codexImage.error.message, /only text blocks/)
    cases.codexImage = codexImage

    const finalProcesses = await control(rpc, messages, { operation: 'processes', caseId: 'final-processes' })
    assert.equal(finalProcesses.quiescence.status, 'quiescent')
    nativeRanges = 'quiescent'
    const lifecycle = assertExternalLifecycle(finalProcesses.lifecycle, finalProcesses.acceptedChildIds, 22)
    assert.ok(lifecycle.started > 0)
    cases.finalProcesses = {
      count: finalProcesses.count,
      status: finalProcesses.quiescence.status,
      subagentStarted: messages.filter(message => message.method === 'subagent.started').length,
      subagentFinished: messages.filter(message => message.method === 'subagent.finished').length,
      ...lifecycle,
    }
    assert.equal(cases.finalProcesses.subagentStarted, 0)
    assert.equal(cases.finalProcesses.subagentFinished, 0)
    assert.ok(!JSON.stringify(messages).includes('MOCK_PRIVATE_THOUGHT'))
    return finalProcesses
  })
  supervisorProofs.push(sdk.cleanup)
  const faultInjection = {}
  for (const mode of ['assertion', 'timeout']) {
    const startedAt = Date.now()
    let failure
    try {
      await runSdk({
        directory, patch, env: scrubbedEnv(join(directory, `fault-${mode}`)),
        timeoutMs: 10_000, inspectTimeoutMs: 200,
      }, async (rpc, messages) => {
        if (mode === 'assertion') assert.fail('AGENT00_ASSERTION_FAULT')
        await control(rpc, messages, { operation: 'hang', caseId: 'sdk-timeout' })
      })
    } catch (error) {
      failure = error
      if (error?.cleanup) supervisorProofs.push(error.cleanup)
    }
    assert.ok(failure, `SDK ${mode} fault injection did not fail`)
    assert.equal(failure.code, 'AGENT00_SDK_PROBE')
    assert.equal(failure.causeCode, mode === 'assertion' ? 'ERR_ASSERTION' : 'AGENT00_SDK_TIMEOUT')
    assert.equal(failure.cleanup?.groupEmpty, true)
    assert.equal(failure.cleanup?.escalation, mode === 'assertion' ? 'none' : 'term')
    assert.deepEqual(failure.cleanup?.outcome, { code: 0, signal: null })
    assert.ok(Date.now() - startedAt < 10_000)
    assert.ok(!failure.message.includes('AGENT00_ASSERTION_FAULT'))
    assertPublicSafe(failure)
    faultInjection[mode] = {
      rejected: true,
      causeCode: failure.causeCode,
      boundedMs: Date.now() - startedAt,
      cleanup: failure.cleanup,
    }
  }
  const cleanupFaultDirectory = join(directory, 'native-cleanup-fault')
  await mkdir(cleanupFaultDirectory)
  const cleanupFault = await cleanupTemporaryRoot(cleanupFaultDirectory, {
    supervisors: [sdk.cleanup, { outcome: { code: 0, signal: null }, groupEmpty: false }],
    nativeRanges: 'quiescent', fixturesClosed: true, directClientsClosed: 'not-applicable',
  }, { expectedFault: true })
  assert.equal(cleanupFault.removed, false)
  assert.equal(existsSync(cleanupFaultDirectory), true)
  faultInjection.nativeCleanup = {
    supervisorFault: 'fault-run-group-not-empty', mainSupervisorGroupEmpty: true, rootPreserved: true,
    directory: cleanupFaultDirectory, outerCleanup: 'main-root-after-proof',
  }
  const directProofFaultDirectory = join(directory, 'missing-direct-proof-fault')
  await mkdir(directProofFaultDirectory)
  const directProofFault = await cleanupTemporaryRoot(directProofFaultDirectory, {
    supervisor: sdk.cleanup, nativeRanges: 'quiescent', fixturesClosed: true,
  }, { expectedFault: true })
  assert.equal(directProofFault.removed, false)
  assert.equal(existsSync(directProofFaultDirectory), true)
  faultInjection.directClientProof = { missingProofRejected: true, rootPreserved: true }
  assert.equal(sdk.cleanup.groupEmpty, true)
  assertPublicSafe(cases, sdk.messages, sdk.stderr)
  return {
    status: 'passed', runtime: { node: process.version, dsh: version },
    npmIsolation: stage.npmIsolation,
    faultInjection,
    source: { harnessRevision: 'e018ed8b99eca2bef24dcd5299146e4e9ab002c4', tag: 'dsh-v0.4.0-alpha.1' },
    defaultAppPackages: [
      installedPackageStatus('@deepseek-ai/dsh-subagent-codex'),
      installedPackageStatus('@deepseek-ai/dsh-subagent-acp'),
    ],
    stagedPackages: stage.versions,
    fixture: 'native SDK JSON-RPC + real Codex Responses loopback + raw ACP mock',
    sdkMessages: sdk.messages.length,
    cases,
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
      console.error('AGENT-00 Responses fixture cleanup failed')
    }
    await cleanupTemporaryRoot(directory, {
      supervisors: supervisorProofs, nativeRanges, fixturesClosed, directClientsClosed: 'not-applicable',
    }, { expectedFault: primaryError !== undefined })
  }
}

await main().then(report => {
  console.log(JSON.stringify(report, null, 2))
}).catch(reportTopLevelFailure)
