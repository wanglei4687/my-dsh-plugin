import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { startCodexRun } from '../adapters/codex/run.js'

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'codex-server.mjs')

function fixtureHandle(scenario) {
  const child = spawn(process.execPath, [fixture, scenario], { stdio: ['pipe', 'pipe', 'pipe'] })
  const done = new Promise((resolve, reject) => {
    child.once('exit', (exitCode, signal) => resolve({ exitCode, signal }))
    child.once('error', reject)
  })
  return {
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    done,
    terminate() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    },
    async waitForExit() {
      await done.catch(() => {})
      return true
    },
  }
}

async function startRun(scenario, {
  model, effort, signal = new AbortController().signal, observe, onTraceOverflow,
} = {}) {
  const handle = fixtureHandle(scenario)
  const request = { prompt: [{ type: 'text', text: 'fixture task' }], cwd: process.cwd(), signal }
  const spec = {
    cwd: process.cwd(),
    model,
    effort,
    env: {},
    disposeGraceMs: 500,
    spawn: () => handle,
    ...(observe === undefined ? {} : { observe }),
    ...(onTraceOverflow === undefined ? {} : { onTraceOverflow }),
  }
  return { handle, run: await startCodexRun(request, spec), request }
}

async function settle(scenario, options) {
  const { handle, run } = await startRun(scenario, options)
  const result = await run.result
  await run.dispose()
  await handle.done.catch(() => {})
  return result
}

test('a completed turn returns the final answer and disposes to quiescence', async () => {
  const result = await settle('success')
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'fixture answer' }])
  assert.equal(result.diagnostic, undefined)
})

test('thread model and turn effort reach their app-server requests', async () => {
  const result = await settle('model-effort', { model: 'gpt-6.3-astra', effort: 'high' })
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'model effort answer' }])
})

test('answer selection prefers final, then partial, then unphased text', async () => {
  assert.deepEqual((await settle('mixed-phases')).output, [{ type: 'text', text: 'final text' }])
  assert.deepEqual((await settle('partial-only')).output, [{ type: 'text', text: 'partial text' }])
  assert.deepEqual((await settle('unphased-only')).output, [{ type: 'text', text: 'unphased text' }])
})

test('a completed turn without an answer fails as invalid-result', async () => {
  const result = await settle('no-answer')
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /stage: turn; category: invalid-result/)
})

test('0.180.0 modelNotFound maps to a safe product-error diagnostic', async () => {
  const result = await settle('failed-model')
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /stage: turn; category: product-error/)
  assert.doesNotMatch(result.diagnostic, /native detail stays in fixture/)
})

test('stream failures retain the numeric HTTP status in the diagnostic', async () => {
  const result = await settle('failed-transport')
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /category: transport; HTTP status: 503/)
})

test('context window exhaustion preserves partial output as max-tokens', async () => {
  const result = await settle('max-tokens')
  assert.equal(result.stopReason, 'max-tokens')
  assert.deepEqual(result.output, [{ type: 'text', text: 'partial text' }])
  assert.match(result.diagnostic, /category: limit/)
})

test('unattended approval is cancelled and recorded without native detail', async () => {
  const result = await settle('approval')
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'after approval' }])
})

test('an unsupported new server request fails the run without hanging', async () => {
  const result = await settle('unsupported-request')
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /stage: turn/)
})

test('an early process exit rolls startup back with safe initialize facts', async () => {
  const handle = fixtureHandle('early-exit')
  await assert.rejects(startCodexRun(
    { prompt: [{ type: 'text', text: 'fixture task' }], cwd: process.cwd(), signal: new AbortController().signal },
    { cwd: process.cwd(), env: {}, disposeGraceMs: 500, spawn: () => handle },
  ), /stage: initialize/)
  const outcome = await handle.done
  assert.equal(outcome.exitCode, 3)
})

test('a non-ephemeral thread is rejected before publication', async () => {
  const handle = fixtureHandle('non-ephemeral')
  await assert.rejects(startCodexRun(
    { prompt: [{ type: 'text', text: 'fixture task' }], cwd: process.cwd(), signal: new AbortController().signal },
    { cwd: process.cwd(), env: {}, disposeGraceMs: 500, spawn: () => handle },
  ), /ephemeral|stage: thread-start/)
  await handle.done.catch(() => {})
})

test('a mid-turn process exit flattens to a process failure result', async () => {
  const result = await settle('mid-turn-exit')
  assert.equal(result.stopReason, 'error')
  assert.match(result.diagnostic, /stage: process; category: process; exit code: 7/)
})

test('local cancellation settles as aborted and tears the child down', async () => {
  const controller = new AbortController()
  const { handle, run } = await startRun('cancel', { signal: controller.signal })
  controller.abort(new Error('test cancellation'))
  const result = await run.result
  assert.equal(result.stopReason, 'aborted')
  await run.dispose()
  await handle.done.catch(() => {})
})

test('metadata trace captures codex items with only the frozen fields and no content', async () => {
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
    ['command', 'command-1', 'started', undefined],
    ['command', 'command-1', 'completed', 'completed'],
    ['fileChange', 'file-1', 'started', undefined],
    ['fileChange', 'file-1', 'completed', 'declined'],
    ['toolCall', 'tool-1', 'started', undefined],
    ['toolCall', 'tool-1', 'completed', 'failed'],
  ])
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.ok(events.every(event => event.nativeRunId === run.id))
  for (const event of events) {
    const keys = Object.keys(event)
    assert.ok(keys.every(key => ['nativeRunId', 'seq', 'kind', 'itemId', 'phase', 'status', 'ts'].includes(key)))
    assert.equal(typeof event.ts, 'number')
  }
  assert.equal(JSON.stringify(events).includes('CANARY'), false)
})

test('metadata trace reuses the wire early-notification replay', async () => {
  const events = []
  const { handle, run } = await startRun('trace-early', { observe: event => events.push(event) })
  const result = await run.result
  await run.dispose()
  await handle.done.catch(() => {})

  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'early trace answer' }])
  assert.deepEqual(events.map(event => [event.kind, event.itemId, event.phase, event.status]), [
    ['reasoning', 'early-reasoning', 'started', undefined],
    ['reasoning', 'early-reasoning', 'completed', 'completed'],
  ])
  assert.equal(JSON.stringify(events).includes('CANARY'), false)
})

test('a missing, throwing or rejecting trace observer never changes the run result', async () => {
  const baseline = await settle('trace')
  const throwing = await settle('trace', { observe() { throw new Error('observability down') } })
  const rejecting = await settle('trace', {
    observe: () => Promise.reject(new Error('observability down')),
    onTraceOverflow() { throw new Error('overflow down') },
  })
  for (const result of [baseline, throwing, rejecting]) {
    assert.equal(result.stopReason, 'completed')
    assert.deepEqual(result.output, [{ type: 'text', text: 'trace answer' }])
  }
})
