import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createKimiContinuationAdapter } from '../../dsh-agent-provider/adapters/kimi-continuation.js'
import { startKimiCodeRun } from '../../dsh-agent-provider/adapters/kimi-code/run.js'
import { createContractFixtures } from '../../dsh-agent-provider/contracts/index.js'
import { startChatFixture } from './agent-00-fixture.mjs'
import { checkedVersion, cleanupTemporaryRoot, ProcessSupervisor } from './agent-00-sdk.mjs'

const kimi = process.env.AGENT05_KIMI_BIN || '/opt/homebrew/bin/kimi'

function fixture() {
  const value = createContractFixtures()
  value.request.agentId = 'kimi-code'
  value.request.model = null
  value.request.deadlineMs = Date.now() + 60_000
  value.request.locality = { execution: 'local', inference: 'remote' }
  value.agentAuthorization.strictAgent = 'kimi-code'
  value.modelAuthorization.strictModel = null
  return value
}

function snapshots(value) {
  return {
    binding: value.binding,
    authorization: value.authorization,
    agentAuthorization: value.agentAuthorization,
    modelAuthorization: value.modelAuthorization,
    localityPolicy: value.localityPolicy,
  }
}

function request(value, text) {
  return {
    ...structuredClone(value.request),
    requestId: `request-${text}`,
    task: [{ type: 'text', text }],
  }
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-agent05-kimi-'))
  const supervisors = new Set()
  const adapters = new Set()
  const runs = new Set()
  let chat
  let fixturesClosed = false
  try {
    const version = checkedVersion(kimi, ['--version'], {
      env: { PATH: process.env.PATH, HOME: directory },
      timeout: 15_000,
    }).trim()
    const workspace = join(directory, 'workspace')
    const home = join(directory, 'kimi-home')
    const userHome = join(directory, 'user-home')
    const crossHome = join(directory, 'cross-kimi-home')
    const crossUserHome = join(directory, 'cross-user-home')
    for (const path of [workspace, home, userHome, crossHome, crossUserHome]) {
      await mkdir(path, { recursive: true })
    }
    chat = await startChatFixture(join(directory, 'chat-ready'))
    const config = [
      'default_model = "fixture/model-a"',
      'default_permission_mode = "manual"',
      'default_plan_mode = false',
      'telemetry = false',
      '',
      '[providers.fixture]',
      'type = "openai"',
      `base_url = "${chat.baseUrl}"`,
      'api_key_env = "AGENT05_FAKE_KEY"',
      '',
      '[models."fixture/model-a"]',
      'provider = "fixture"',
      'model = "wire-model-a"',
      'max_context_size = 1000000',
      'max_output_size = 4096',
      'capabilities = ["tool_use"]',
      '',
    ].join('\n')
    await writeFile(join(home, 'config.toml'), config)
    await writeFile(join(crossHome, 'config.toml'), config)

    function environment(homePath, userPath) {
      return {
        HOME: userPath,
        KIMI_CODE_HOME: homePath,
        AGENT05_FAKE_KEY: 'sk-agent05-synthetic',
        KIMI_CODE_DISABLE_TELEMETRY: '1',
        DO_NOT_TRACK: '1',
        HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
      }
    }

    function spawn(spec) {
      const supervisor = new ProcessSupervisor(spec.argv[0], spec.argv.slice(1), {
        cwd: spec.cwd,
        env: { PATH: process.env.PATH, ...spec.env },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      supervisors.add(supervisor)
      const child = supervisor.child
      child.stderr.resume()
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        done: supervisor.closed.then(outcome => ({ exitCode: outcome.code, signal: outcome.signal })),
        terminate() { supervisor.signalGroup('SIGTERM') },
        async waitForExit(signal) {
          if (supervisor.outcome) return true
          if (signal?.aborted) return false
          return new Promise(resolve => {
            const onAbort = () => {
              signal?.removeEventListener('abort', onAbort)
              resolve(false)
            }
            signal?.addEventListener('abort', onAbort, { once: true })
            supervisor.closed.then(() => {
              signal?.removeEventListener('abort', onAbort)
              resolve(true)
            })
          })
        },
      }
    }

    function nativeProvider(resolveEnvironment) {
      return {
        start(request) {
          return startKimiCodeRun(request, {
            command: kimi,
            args: ['acp'],
            cwd: request.cwd,
            permission: 'reject',
            env: resolveEnvironment(),
            disposeEofGraceMs: 2_000,
            disposeGraceMs: 2_000,
            spawn,
          })
        },
      }
    }

    const value = fixture()
    function adapter(resolveEnvironment) {
      const created = createKimiContinuationAdapter({
        nativeProvider: nativeProvider(resolveEnvironment),
        providerId: 'kimi-code',
        staticModel: 'fixture/model-a',
        inferenceLocation: 'remote',
        runtimeOwner: 'owner-1',
        resolveExecution: () => snapshots(value),
        resolveWorkspace: () => workspace,
        resolveParent: () => ({ id: value.request.parentSessionBinding.id }),
      })
      adapters.add(created)
      return created
    }

    let activeEnvironment = environment(home, userHome)
    const primary = adapter(() => activeEnvironment)
    const first = await primary.provider.start(request(value, 'KIMI_RESUME_FIRST'), new AbortController().signal)
    runs.add(first)
    const firstResult = await first.result
    assert.equal(firstResult.status, 'completed')
    assert.equal(firstResult.output[0].text, 'KIMI_ANSWER:KIMI_RESUME_FIRST')
    assert.ok(firstResult.externalSession.sessionId)

    const second = await primary.provider.resume({
      run: first,
      request: request(value, 'KIMI_RESUME_FOLLOWUP'),
      externalSession: firstResult.externalSession,
    }, new AbortController().signal)
    runs.add(second)
    const secondResult = await second.result
    assert.equal(secondResult.status, 'completed')
    assert.deepEqual(secondResult.output, [{ type: 'text', text: 'KIMI_ANSWER:KIMI_RESUME_FIRST' }])
    assert.equal(secondResult.externalSession.sessionId, firstResult.externalSession.sessionId)
    assert.notEqual(second.runId, first.runId)

    const third = await primary.provider.resume({
      run: second,
      request: request(value, 'KIMI_LOAD_FOLLOWUP'),
      externalSession: secondResult.externalSession,
      method: 'load',
    }, new AbortController().signal)
    runs.add(third)
    const thirdResult = await third.result
    assert.equal(thirdResult.status, 'completed')
    assert.deepEqual(thirdResult.output, [{ type: 'text', text: 'KIMI_ANSWER:KIMI_RESUME_FIRST' }])
    const resumedRequest = chat.requests.at(-1)
    assert.ok(resumedRequest.text.includes('KIMI_RESUME_FIRST'))
    assert.ok(resumedRequest.text.includes('KIMI_RESUME_FOLLOWUP'))
    assert.ok(resumedRequest.text.includes('KIMI_LOAD_FOLLOWUP'))

    const fresh = await primary.provider.start(request(value, 'KIMI_FRESH_SECOND'), new AbortController().signal)
    runs.add(fresh)
    const freshResult = await fresh.result
    assert.equal(freshResult.status, 'completed')
    assert.notEqual(freshResult.externalSession.sessionId, firstResult.externalSession.sessionId)
    const freshRequest = chat.requests.at(-1)
    assert.ok(freshRequest.text.includes('KIMI_FRESH_SECOND'))
    assert.doesNotMatch(freshRequest.text, /KIMI_RESUME_FIRST/)

    activeEnvironment = environment(crossHome, crossUserHome)
    const beforeDenied = chat.requests.length
    await assert.rejects(primary.provider.resume({
      run: first,
      request: request(value, 'KIMI_CROSS_HOME'),
      externalSession: firstResult.externalSession,
    }, new AbortController().signal))
    assert.equal(chat.requests.length, beforeDenied)
    activeEnvironment = environment(home, userHome)

    await primary.dispose()
    adapters.delete(primary)
    await chat.close()
    fixturesClosed = true
    const supervisorProof = await Promise.all([...supervisors].map(async supervisor => ({
      outcome: await supervisor.closed,
      groupEmpty: await supervisor.groupIsEmpty(),
    })))
    const cleanup = await cleanupTemporaryRoot(directory, {
      supervisors: supervisorProof,
      nativeRanges: 'not-applicable',
      fixturesClosed,
      directClientsClosed: 'not-applicable',
    })
    assert.equal(cleanup.removed, true)
    return {
      status: 'passed',
      runtime: { node: process.version, kimi: version },
      first: 'completed', resume: 'completed', load: 'completed', freshIsolation: true,
      historyRetainedAtProvider: true,
      replayExcludedFromOutput: true,
      crossHomeDenied: true,
      providerRequests: chat.requests.length,
      lifecyclePairs: supervisors.size,
      cleanup: 'quiescent',
    }
  } finally {
    await Promise.allSettled([...runs].map(run => run.dispose()))
    await Promise.allSettled([...adapters].map(adapter => adapter.dispose()))
    await Promise.allSettled([...supervisors].map(supervisor => supervisor.dispose({
      gracefulMs: 500, termMs: 500, killMs: 1_000,
    })))
    if (!fixturesClosed) await chat?.close().catch(() => {})
  }
}

main().then(result => {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}).catch(error => {
  if (process.env.AGENT05_DEBUG === '1') console.error(error?.stack)
  console.error('AGENT-05 Kimi continuation probe failed')
  process.exitCode = 1
})
