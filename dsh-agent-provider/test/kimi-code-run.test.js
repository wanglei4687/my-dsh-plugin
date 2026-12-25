import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { startKimiCodeRun } from '../adapters/kimi-code/run.js'

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'kimi-code-agent.mjs')

function fixtureHandle(scenario) {
  const child = spawn(process.execPath, [fixture, scenario], { stdio: ['pipe', 'pipe', 'pipe'] })
  child.stderr.resume()
  let terminateCalls = 0
  let signalPromptReady
  let signalCancelReceived
  const promptReady = new Promise(resolve => { signalPromptReady = resolve })
  const cancelReceived = new Promise(resolve => { signalCancelReceived = resolve })
  child.stderr.on('data', data => {
    const text = data.toString()
    if (text.includes('prompt-ready')) signalPromptReady(true)
    if (text.includes('cancel-received')) signalCancelReceived(true)
  })
  const done = new Promise((resolve, reject) => {
    child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }))
    child.once('error', reject)
  })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    done,
    promptReady,
    cancelReceived,
    get terminateCalls() { return terminateCalls },
    terminate() {
      terminateCalls += 1
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    },
    async waitForExit(signal) {
      if (child.exitCode !== null || child.signalCode !== null) return true
      if (signal?.aborted) return false
      return new Promise(resolve => {
        const onAbort = () => {
          signal.removeEventListener('abort', onAbort)
          resolve(false)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        done.then(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve(true)
        }, () => {
          signal?.removeEventListener('abort', onAbort)
          resolve(true)
        })
      })
    },
  }
}

async function observed(promise, message) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => { reject(new Error(message)) }, 2_000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function startRun(scenario, {
  signal = new AbortController().signal, observe, onTraceOverflow, continuation,
} = {}) {
  const handle = fixtureHandle(scenario)
  const request = {
    prompt: [{ type: 'text', text: 'fixture task' }],
    cwd: process.cwd(),
    signal,
    ...continuation,
  }
  let spawnSpec
  const spec = {
    command: process.execPath,
    args: [fixture, scenario],
    cwd: process.cwd(),
    permission: 'reject',
    env: { FIXTURE_SYNTHETIC_VALUE: 'synthetic-only' },
    disposeEofGraceMs: 500,
    disposeGraceMs: 200,
    spawn: value => {
      spawnSpec = value
      return handle
    },
    ...(observe === undefined ? {} : { observe }),
    ...(onTraceOverflow === undefined ? {} : { onTraceOverflow }),
  }
  const run = await startKimiCodeRun(request, spec)
  assert.deepEqual(spawnSpec, {
    argv: [process.execPath, fixture, scenario],
    cwd: process.cwd(),
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
    graceMs: 200,
    env: { FIXTURE_SYNTHETIC_VALUE: 'synthetic-only' },
  })
  return { handle, run }
}

async function settle(scenario, options) {
  const { handle, run } = await startRun(scenario, options)
  const result = await run.result
  await run.dispose()
  const outcome = await handle.done
  return { result, outcome, terminateCalls: handle.terminateCalls }
}

test('success concatenates only agent message chunks and exits on stdin EOF', async () => {
  const { result, outcome, terminateCalls } = await settle('success')
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'fixture answer' }])
  assert.equal(result.diagnostic, undefined)
  assert.deepEqual(outcome, { exitCode: 0, signal: null })
  assert.equal(terminateCalls, 0)
})

test('fresh runs expose the ACP session only on the programmatic handle', async () => {
  const { handle, run } = await startRun('success')
  assert.equal(run.externalSessionId, 'kimi-fixture-session')
  const result = await run.result
  assert.equal(result.externalSessionId, undefined)
  await run.dispose()
  await handle.done
})

for (const method of ['resume', 'load']) {
  test(`${method} reuses the authorized ACP session without replaying history`, async () => {
    const { handle, run } = await startRun('success', {
      continuation: { resumeSessionId: 'kimi-fixture-session', resumeMethod: method },
    })
    assert.equal(run.externalSessionId, 'kimi-fixture-session')
    const result = await run.result
    assert.equal(result.stopReason, 'completed')
    assert.deepEqual(result.output, [{ type: 'text', text: 'fixture answer' }])
    assert.doesNotMatch(JSON.stringify(result), /historical replay/)
    await run.dispose()
    await handle.done
  })
}

test('unsupported continuation fails closed without raw provider diagnostics', async () => {
  const handle = fixtureHandle('continuation-unsupported')
  await assert.rejects(startKimiCodeRun({
    prompt: [{ type: 'text', text: 'fixture task' }],
    cwd: process.cwd(),
    signal: new AbortController().signal,
    resumeSessionId: 'kimi-fixture-session',
    resumeMethod: 'resume',
  }, {
    command: process.execPath,
    args: [fixture, 'continuation-unsupported'],
    cwd: process.cwd(),
    permission: 'reject',
    env: {},
    disposeEofGraceMs: 500,
    disposeGraceMs: 200,
    spawn: () => handle,
  }), error => {
    assert.match(error.message, /stage: resume-session; category: protocol/)
    assert.doesNotMatch(error.message, /private|fixture unknown/)
    return true
  })
  assert.deepEqual(await handle.done, { exitCode: 0, signal: null })
})

test('dispose terminates a settled child that ignores stdin EOF', async () => {
  const { result, outcome, terminateCalls } = await settle('ignore-eof')
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'fixture answer' }])
  assert.equal(terminateCalls, 1)
  assert.deepEqual(outcome, { exitCode: null, signal: 'SIGTERM' })
})

test('max_tokens preserves partial output and maps to max-tokens', async () => {
  const { result } = await settle('max_tokens')
  assert.equal(result.stopReason, 'max-tokens')
  assert.deepEqual(result.output, [{ type: 'text', text: 'partial text' }])
  assert.equal(result.diagnostic, undefined)
})

test('refusal preserves output and maps to refusal', async () => {
  const { result } = await settle('refusal')
  assert.equal(result.stopReason, 'refusal')
  assert.deepEqual(result.output, [{ type: 'text', text: 'refusal text' }])
  assert.equal(result.diagnostic, undefined)
})

test('max_turn_requests maps to error with a safe remote-limit diagnostic', async () => {
  const { result } = await settle('max_turn_requests')
  assert.equal(result.stopReason, 'error')
  assert.deepEqual(result.output, [{ type: 'text', text: 'limited text' }])
  assert.equal(result.diagnostic,
    'Subagent failure (provider: ACP; stage: prompt; category: remote-limit; stop reason: max_turn_requests)')
})

test('permission requests are denied and recorded without tool details', async () => {
  const { result } = await settle('permission')
  assert.equal(result.stopReason, 'refusal')
  assert.deepEqual(result.output, [{ type: 'text', text: 'after denied permission' }])
  assert.equal(result.diagnostic,
    'ACP unattended decision (policy: reject; request: execute; decision: denied)')
  assert.doesNotMatch(result.diagnostic, /fixture private side effect/)
})

test('end_turn after a denied permission omits the permission diagnostic', async () => {
  const { result } = await settle('permission-end-turn')
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'after denied permission' }])
  assert.equal(result.diagnostic, undefined)
})

test('JSON-RPC startup errors roll back and dispose a still-active child', async () => {
  for (const [scenario, stage] of [
    ['initialize-error', 'initialize'],
    ['new-session-error', 'new-session'],
  ]) {
    const handle = fixtureHandle(scenario)
    await assert.rejects(startKimiCodeRun(
      { prompt: [{ type: 'text', text: 'fixture task' }], cwd: process.cwd(), signal: new AbortController().signal },
      {
        command: process.execPath,
        args: [fixture, scenario],
        cwd: process.cwd(),
        permission: 'reject',
        env: {},
        disposeEofGraceMs: 500,
        disposeGraceMs: 200,
        spawn: () => handle,
      },
    ), error => {
      assert.equal(error.message,
        `kimi-code: Subagent failure (provider: ACP; stage: ${stage}; category: transport)`)
      assert.doesNotMatch(error.message, /fixture private|initialize failure|new-session failure/)
      return true
    })
    assert.deepEqual(await handle.done, { exitCode: 0, signal: null })
    assert.equal(handle.terminateCalls, 0)
  }
})

test('early process exit rolls startup back with safe process facts', async () => {
  const handle = fixtureHandle('early-exit')
  await assert.rejects(startKimiCodeRun(
    { prompt: [{ type: 'text', text: 'fixture task' }], cwd: process.cwd(), signal: new AbortController().signal },
    {
      command: process.execPath,
      args: [fixture, 'early-exit'],
      cwd: process.cwd(),
      permission: 'reject',
      env: {},
      disposeEofGraceMs: 500,
      disposeGraceMs: 200,
      spawn: () => handle,
    },
  ), error => {
    assert.match(error.message, /^kimi-code: Subagent failure \(provider: ACP; stage: initialize; category: process-exit; exit code: 3\)$/)
    assert.doesNotMatch(error.message, /fixture|private|stderr/)
    return true
  })
  assert.deepEqual(await handle.done, { exitCode: 3, signal: null })
})

test('mid-prompt process exit preserves partial output and reports process facts', async () => {
  const { result } = await settle('mid-prompt-exit')
  assert.equal(result.stopReason, 'error')
  assert.deepEqual(result.output, [{ type: 'text', text: 'partial process text' }])
  assert.equal(result.diagnostic,
    'Subagent failure (provider: ACP; stage: process; category: process-exit; exit code: 7)')
})

test('local cancellation settles aborted, notifies the agent, and disposes to silence', async () => {
  const controller = new AbortController()
  const { handle, run } = await startRun('cancel', { signal: controller.signal })
  try {
    await observed(handle.promptReady, 'fixture prompt did not start')
    controller.abort(new Error('test cancellation'))
    const result = await run.result
    assert.equal(result.stopReason, 'aborted')
    assert.equal(await observed(handle.cancelReceived, 'session/cancel did not reach the fixture'), true)
  } finally {
    await run.dispose()
  }
  assert.deepEqual(await handle.done, { exitCode: 0, signal: null })
  assert.equal(handle.terminateCalls, 0)
})

test('metadata trace captures Kimi reasoning and folded tool calls without content', async () => {
  const events = []
  const { handle, run } = await startRun('trace', { observe: event => events.push(event) })
  const result = await run.result
  await run.dispose()
  await handle.done.catch(() => {})

  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'trace answer' }])
  assert.deepEqual(events.map(event => [event.kind, event.itemId, event.phase, event.status]), [
    ['reasoning', 'reasoning-1', 'started', undefined],
    ['reasoning', 'reasoning-1', 'completed', 'completed'],
    ['command', 'tool-1', 'started', undefined],
    ['command', 'tool-1', 'completed', 'completed'],
    ['fileChange', 'tool-2', 'started', undefined],
    ['fileChange', 'tool-2', 'completed', 'failed'],
    ['toolCall', 'tool-3', 'started', undefined],
    ['toolCall', 'tool-3', 'completed', 'failed'],
  ])
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.ok(events.every(event => event.nativeRunId === run.id))
  assert.equal(JSON.stringify(events).includes('CANARY'), false)
})

test('a missing, throwing or rejecting Kimi trace observer never changes the run result', async () => {
  const baseline = await settle('trace')
  const throwing = await settle('trace', { observe() { throw new Error('observability down') } })
  const rejecting = await settle('trace', {
    observe: () => Promise.reject(new Error('observability down')),
    onTraceOverflow() { throw new Error('overflow down') },
  })
  for (const { result } of [baseline, throwing, rejecting]) {
    assert.equal(result.stopReason, 'completed')
    assert.deepEqual(result.output, [{ type: 'text', text: 'trace answer' }])
  }
})
