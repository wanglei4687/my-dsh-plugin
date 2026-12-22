import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { assertPublicSafe, cli, ProcessSupervisor } from './agent-00-sdk.mjs'

export async function runComposeSdk(fixture, inspect) {
  const supervisor = new ProcessSupervisor(cli, ['--profile', 'sdk', '--patch', fixture.patch], {
    cwd: fixture.directory,
    env: fixture.env,
  })
  const child = supervisor.child
  let childError
  child.on('error', error => { childError = error })
  const lines = createInterface({ input: child.stdout })
  const io = lines[Symbol.asyncIterator]()
  const messages = []
  let id = 0
  let stderr = ''
  let failure
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr = (stderr + chunk).slice(-24_000)
  })

  async function read(method) {
    while (messages.length < 5000) {
      const line = await io.next()
      if (line.done) throw new Error(`SDK closed output during ${method}`, { cause: childError })
      if (!line.value.trim()) continue
      let message
      try {
        message = JSON.parse(line.value)
      } catch (error) {
        throw new Error(`SDK emitted invalid JSON during ${method}`, { cause: error })
      }
      messages.push(message)
      return message
    }
    assert.fail('SDK fixture exceeded its message budget')
  }

  async function rpc(method, params) {
    const requestId = ++id
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n')
    while (true) {
      const message = await read(method)
      if (message.id !== requestId) continue
      if (message.error) {
        if (process.env.AGENT00_PROGRESS === '1') {
          assertPublicSafe(message.error)
          console.error(`AGENT-COMPOSE SDK ${method} error: ${JSON.stringify(message.error).slice(0, 4_000)}`)
        }
        const error = new Error(`SDK ${method} returned JSON-RPC ${message.error.code ?? 'unknown'}`)
        error.code = 'AGENT00_SDK_RPC'
        throw error
      }
      return message.result
    }
  }
  rpc.waitFor = async predicate => {
    const existing = messages.find(predicate)
    if (existing) return existing
    while (true) {
      const message = await read('notification wait')
      if (predicate(message)) return message
    }
  }

  function bounded(promise, ms, code) {
    let timer
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(code === 'AGENT00_SDK_TIMEOUT'
            ? 'AGENT-COMPOSE SDK inspection deadline exceeded'
            : 'AGENT-COMPOSE SDK deadline exceeded')
          error.code = code
          reject(error)
        }, ms)
      }),
    ]).finally(() => clearTimeout(timer))
  }

  try {
    const value = await bounded((async () => {
      const runtime = await rpc('initialize', {
        cwd: fixture.directory, provider: 'agent-compose-fixture', model: 'parent',
      })
      assert.equal(runtime.serverInfo.name, 'deepseek-harness-sdk-runtime')
      const inspected = await bounded(Promise.resolve().then(() => inspect(rpc, messages)),
        fixture.inspectTimeoutMs ?? fixture.timeoutMs ?? 600_000, 'AGENT00_SDK_TIMEOUT')
      await rpc('shutdown')
      return inspected
    })(), fixture.timeoutMs ?? 600_000, 'AGENT00_SDK_DEADLINE')
    const cleanup = await supervisor.dispose()
    assert.deepEqual(cleanup.outcome, { code: 0, signal: null }, 'SDK did not exit cleanly')
    assert.equal(cleanup.groupEmpty, true)
    lines.close()
    return { messages, value, stderr, cleanup }
  } catch (error) {
    if (process.env.AGENT00_PROGRESS === '1') {
      assertPublicSafe(error?.stack)
      console.error(String(error?.stack ?? '').slice(0, 4_000))
    }
    failure = new Error(
      `AGENT-COMPOSE SDK fixture failed (cause: ${error instanceof Error ? error.name : 'unknown'}; code: ${error?.code ?? 'unknown'}; stderrBytes: ${Buffer.byteLength(stderr)})`,
    )
    failure.code = 'AGENT00_SDK_PROBE'
    failure.causeCode = error?.code ?? 'unknown'
    throw failure
  } finally {
    lines.close()
    try {
      const cleanup = await supervisor.dispose({ gracefulMs: 100, termMs: 500, killMs: 3_000 })
      if (failure) failure.cleanup = cleanup
    } catch {
      if (failure) failure.cleanup = { groupEmpty: false, error: 'bounded process cleanup failed' }
      else throw new Error('AGENT-COMPOSE bounded process cleanup failed')
    }
  }
}
