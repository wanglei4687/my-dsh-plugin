import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { apply as applyCodex } from '../adapters/codex/index.js'
import { apply as applyKimi } from '../adapters/kimi-code/index.js'

const fixtures = dirname(fileURLToPath(import.meta.url))
const codexFixture = join(fixtures, 'fixtures', 'codex-server.mjs')
const kimiFixture = join(fixtures, 'fixtures', 'kimi-code-agent.mjs')

function fixtureHandle(fixture, scenario) {
  const child = spawn(process.execPath, [fixture, scenario], { stdio: ['pipe', 'pipe', 'pipe'] })
  child.stderr.resume()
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

function makeProvider(adapter, getter, handle) {
  let provider
  const ctx = {
    subagents: { registerProvider(value) { provider = value } },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') throw new Error('unexpected effect')
    },
    get(name) {
      if (name !== 'agentTrace') return undefined
      return getter()
    },
    logger: { warn() {} },
    subprocess: { spawn: () => handle },
  }
  if (adapter === 'codex') {
    applyCodex(ctx, { providerName: 'codex-trace-test', env: {}, disposeGraceMs: 500 })
  } else {
    applyKimi(ctx, {
      providerName: 'kimi-trace-test',
      command: process.execPath,
      args: [kimiFixture, 'trace'],
      env: {},
      disposeEofGraceMs: 500,
      disposeGraceMs: 200,
    })
  }
  assert.ok(provider)
  return provider
}

async function exercise(adapter, scenario, getter) {
  const handle = fixtureHandle(adapter === 'codex' ? codexFixture : kimiFixture, scenario)
  const provider = makeProvider(adapter, getter, handle)
  const request = {
    prompt: [{ type: 'text', text: 'fixture task' }],
    cwd: process.cwd(),
    signal: new AbortController().signal,
  }
  const run = await provider.start(request)
  const result = await run.result
  await run.dispose()
  await handle.done.catch(() => {})
  return { result, run }
}

function expectedResult() {
  return {
    stopReason: 'completed',
    output: [{ type: 'text', text: 'trace answer' }],
  }
}

for (const adapter of ['codex', 'kimi-code']) {
  test(`${adapter} provider records metadata through a present agentTrace service`, async () => {
    const events = []
    const service = {
      record(event) { events.push(event); return { accepted: true } },
      recordOverflow() { return { accepted: true } },
    }
    const { result, run } = await exercise(adapter, 'trace', () => service)
    assert.equal(result.stopReason, expectedResult().stopReason)
    assert.deepEqual(result.output, expectedResult().output)
    assert.ok(events.length > 0)
    assert.ok(events.every(event => event.nativeRunId === run.id))
    assert.equal(JSON.stringify(events).includes('CANARY'), false)
  })

  test(`${adapter} provider keeps the result when agentTrace is absent, unloaded, throwing or rejecting`, async () => {
    const absent = await exercise(adapter, 'trace', () => undefined)
    assert.equal(absent.result.stopReason, 'completed')
    assert.deepEqual(absent.result.output, expectedResult().output)

    const lookupThrows = await exercise(adapter, 'trace', () => { throw new Error('lookup down') })
    assert.equal(lookupThrows.result.stopReason, 'completed')
    assert.deepEqual(lookupThrows.result.output, expectedResult().output)

    const recordThrows = await exercise(adapter, 'trace', () => ({
      record() { throw new Error('record down') },
      recordOverflow() { throw new Error('overflow down') },
    }))
    assert.equal(recordThrows.result.stopReason, 'completed')
    assert.deepEqual(recordThrows.result.output, expectedResult().output)

    const recordRejects = await exercise(adapter, 'trace', () => ({
      record: () => Promise.reject(new Error('record rejected')),
      recordOverflow: () => Promise.reject(new Error('overflow rejected')),
    }))
    assert.equal(recordRejects.result.stopReason, 'completed')
    assert.deepEqual(recordRejects.result.output, expectedResult().output)

    let lookups = 0
    const unloaded = await exercise(adapter, 'trace', () => {
      lookups += 1
      if (lookups > 1) return undefined
      return {
        record() { return { accepted: true } },
        recordOverflow() { return { accepted: true } },
      }
    })
    assert.equal(unloaded.result.stopReason, 'completed')
    assert.deepEqual(unloaded.result.output, expectedResult().output)
  })
}
