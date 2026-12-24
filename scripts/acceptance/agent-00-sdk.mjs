import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const root = new URL('../../', import.meta.url).pathname
export const app = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
export const resources = join(app, 'Contents/Resources')
export const cli = join(resources, 'runtime/cli/bin/dsh')

export function scrubbedEnv(home) {
  return {
    PATH: process.env.PATH,
    HOME: home,
    DSH_HOME: join(home, 'dsh-profile'),
    DSH_TELEMETRY_DISABLED: '1',
    DSH_PRIMARY_RUNTIME: '',
    DSH_TOOLS_MODE: 'native',
    AGENT00_AMBIENT_TOKEN: 'SYNTHETIC_AMBIENT_MUST_BE_SCRUBBED',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
  }
}

export function installedPackageStatus(name) {
  const require = createRequire(join(resources, 'app.asar/dsh/package.json'))
  try {
    return { name, resolved: require.resolve(`${name}/package.json`) }
  } catch (error) {
    return { name, resolved: null, code: error?.code ?? 'unknown' }
  }
}

const EXPECTED_PACKAGES = {
  '@deepseek-ai/dsh-subagent-codex': {
    version: '0.4.0-alpha.1',
    integrity: 'sha512-ekk9eBlkMrLrvTzQcaCzHE8tpv1jMfyxKBaYNADKxB4otjMG6zDTNPGv5ScAz3dWcDrR9doBNxZATtiKsEaedA==',
    resolved: 'https://registry.npmjs.org/@deepseek-ai/dsh-subagent-codex/-/dsh-subagent-codex-0.4.0-alpha.1.tgz',
  },
  '@deepseek-ai/dsh-subagent-acp': {
    version: '0.4.0-alpha.1',
    integrity: 'sha512-3ednMFGCUYyM9/uznLJay5Popi91u7yGCMXyQGY3uS1G2z8uCKueTZRSDITTIQwAQ47htwNAG1SaXnwIPsIoMQ==',
    resolved: 'https://registry.npmjs.org/@deepseek-ai/dsh-subagent-acp/-/dsh-subagent-acp-0.4.0-alpha.1.tgz',
  },
  '@openai/codex': {
    version: '0.153.4',
    integrity: 'sha512-wbHDmit7S/YvBGVX1DQmk13xtWblZ2cApeJ/pB7xDZ10Cna+DZc5ij7f0F4OxdsXN4FW1oLT48OpogUI1+8Y2w==',
    resolved: 'https://registry.npmjs.org/@openai/codex/-/codex-0.153.4.tgz',
  },
  '@agentclientprotocol/sdk': {
    version: '1.4.0',
    integrity: 'sha512-/eufudw+aFY1LKLolT6yFE6UMmYRl7fMJ/DEONSIyR6wI3slHWITBsANRGqXEY8FRzqUxwh7QEaGiZHcJPVThg==',
    resolved: 'https://registry.npmjs.org/@agentclientprotocol/sdk/-/sdk-1.4.0.tgz',
  },
}

export async function stageNativePackages(directory) {
  const npmHome = join(directory, 'npm-home')
  const npmCache = join(directory, 'npm-cache')
  await mkdir(npmHome, { recursive: true })
  await mkdir(npmCache, { recursive: true })
  const userNpmrc = join(directory, 'empty.user.npmrc')
  const globalNpmrc = join(directory, 'empty.global.npmrc')
  await writeFile(userNpmrc, '')
  await writeFile(globalNpmrc, '')
  const registry = 'https://registry.npmjs.org'
  const configArgs = [
    '--userconfig', userNpmrc, '--globalconfig', globalNpmrc,
    '--cache', npmCache, '--registry', registry,
  ]
  const npmEnv = {
    PATH: process.env.PATH, HOME: npmHome, NPM_CONFIG_USERCONFIG: userNpmrc,
    NPM_CONFIG_GLOBALCONFIG: globalNpmrc, NPM_CONFIG_CACHE: npmCache,
    NPM_CONFIG_REGISTRY: registry, NPM_CONFIG_AUDIT: 'false', NPM_CONFIG_FUND: 'false',
    NPM_CONFIG_UPDATE_NOTIFIER: 'false', NPM_CONFIG_IGNORE_SCRIPTS: 'true',
    HTTP_PROXY: '', HTTPS_PROXY: '', ALL_PROXY: '', NO_PROXY: '127.0.0.1,localhost',
  }
  const npmOptions = {
    cwd: directory, env: npmEnv, stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 300_000, maxBuffer: 4 * 1024 * 1024,
  }
  const runNpm = (step, args, options = npmOptions) => {
    try {
      return execFileSync('npm', args, options)
    } catch (error) {
      const failure = new Error(`AGENT-00 npm ${step} failed (code: ${safeCode(error)}; stderrBytes: ${Buffer.byteLength(error?.stderr ?? '')})`)
      failure.code = 'AGENT00_NPM_STAGING'
      throw failure
    }
  }
  const npmConfig = JSON.parse(runNpm('configuration probe', ['config', 'list', '--json', ...configArgs], {
    ...npmOptions, encoding: 'utf8',
  }))
  assert.equal(npmConfig.userconfig, userNpmrc)
  assert.equal(npmConfig.globalconfig, globalNpmrc)
  assert.equal(npmConfig.cache, npmCache)
  assert.equal(npmConfig.registry, registry + '/')
  const authEntries = Object.entries(npmConfig).filter(([key, value]) =>
    /(?:_auth|_authToken|_password|token|username|password)$/i.test(key)
    && value !== null && value !== undefined && value !== '')
  assert.deepEqual(authEntries, [], 'npm authentication material must be absent')
  runNpm('package install', [
    'install', '--ignore-scripts', '--no-audit', '--no-fund',
    ...configArgs, '@deepseek-ai/dsh-subagent-codex@0.4.0-alpha.1',
    '@deepseek-ai/dsh-subagent-acp@0.4.0-alpha.1',
  ])
  const lock = JSON.parse(await readFile(join(directory, 'package-lock.json'), 'utf8'))
  const versions = {}
  for (const [name, expected] of Object.entries(EXPECTED_PACKAGES)) {
    const manifest = JSON.parse(await readFile(join(directory, 'node_modules', name, 'package.json'), 'utf8'))
    const entry = lock.packages[`node_modules/${name}`]
    assert.ok(entry, `missing exact top-level lock entry for ${name}`)
    const observed = {
      version: manifest.version,
      integrity: entry?.integrity ?? null,
      resolved: entry?.resolved ?? null,
    }
    assert.deepEqual(observed, expected, `staged package identity mismatch for ${name}`)
    versions[name] = observed
  }
  return {
    directory,
    versions,
    npmIsolation: {
      userconfig: userNpmrc, globalconfig: globalNpmrc, cache: npmCache,
      registry, authEntries: 0, home: npmHome,
    },
    modules: {
      codex: join(directory, 'node_modules/@deepseek-ai/dsh-subagent-codex/lib/index.js'),
      acp: join(directory, 'node_modules/@deepseek-ai/dsh-subagent-acp/lib/index.js'),
    },
  }
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

const SAFE_CODES = new Set([
  'ERR_ASSERTION', 'ENOENT', 'AGENT00_SDK_RPC', 'AGENT00_SDK_PROBE',
  'AGENT00_SDK_TIMEOUT', 'AGENT00_SDK_DEADLINE', 'AGENT00_PROCESS_CLEANUP',
  'AGENT00_NPM_STAGING', 'AGENT00_VERSION_PROBE', 'AGENT00_CLEANUP_INCOMPLETE',
  'AGENT00_WAIT_TIMEOUT',
])

function safeCode(error) {
  return SAFE_CODES.has(error?.code) ? error.code : 'unknown'
}

export function checkedVersion(command, args, options) {
  try {
    return execFileSync(command, args, { ...options, encoding: 'utf8' })
  } catch (error) {
    const exitStatus = Number.isInteger(error?.status) ? error.status : null
    const failure = new Error(`AGENT-00 version probe failed (code: ${safeCode(error)}; exitStatus: ${exitStatus}; stderrBytes: ${Buffer.byteLength(error?.stderr ?? '')})`)
    failure.code = 'AGENT00_VERSION_PROBE'
    throw failure
  }
}

export function reportTopLevelFailure(error) {
  let canary = false
  try {
    assertPublicSafe(error, error?.stack)
  } catch {
    canary = true
  }
  const causeCode = SAFE_CODES.has(error?.causeCode) ? error.causeCode : 'unknown'
  if (process.env.AGENT00_PROGRESS === '1' && !canary) console.error(String(error?.stack ?? '').slice(0, 2_000))
  console.error(canary
    ? 'AGENT-00 probe failed (public-output canary detected)'
    : `AGENT-00 probe failed (code: ${safeCode(error)}; causeCode: ${causeCode})`)
  process.exitCode = 1
}

export async function cleanupTemporaryRoot(directory, proof, { expectedFault = false } = {}) {
  const supervisors = Array.isArray(proof.supervisors) ? proof.supervisors : [proof.supervisor]
  const supervisorClose = supervisors.length > 0 && supervisors.every(entry => entry?.outcome !== undefined && entry?.outcome !== null)
  const groupEmpty = supervisors.length > 0 && supervisors.every(entry => entry?.groupEmpty === true)
  const nativeRanges = proof.nativeRanges ?? 'unknown'
  const nativeQuiescent = nativeRanges === 'quiescent' || nativeRanges === 'not-applicable'
  const fixturesClosed = proof.fixturesClosed === true
  const directClientsClosed = proof.directClientsClosed === true || proof.directClientsClosed === 'not-applicable'
  const complete = supervisorClose && groupEmpty && nativeQuiescent && fixturesClosed && directClientsClosed
  if (!complete) {
    console.error(`AGENT-00 temporary root preserved (supervisorClose: ${supervisorClose}; groupEmpty: ${groupEmpty}; nativeRanges: ${nativeRanges}; fixturesClosed: ${fixturesClosed}; directClientsClosed: ${directClientsClosed})`)
    const result = { removed: false, directory, supervisorClose, groupEmpty, nativeRanges, fixturesClosed, directClientsClosed }
    if (expectedFault) return result
    const error = new Error('AGENT-00 cleanup proof incomplete')
    error.code = 'AGENT00_CLEANUP_INCOMPLETE'
    throw error
  }
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    return { removed: true, directory, supervisorClose, groupEmpty, nativeRanges, fixturesClosed, directClientsClosed }
  } catch {
    console.error('AGENT-00 temporary root preserved (root removal failed)')
    if (expectedFault) return { removed: false, directory, removalFailed: true }
    const error = new Error('AGENT-00 cleanup proof incomplete')
    error.code = 'AGENT00_CLEANUP_INCOMPLETE'
    throw error
  }
}

export class ProcessSupervisor {
  constructor(command, args, options) {
    this.child = spawn(command, args, {
      ...options,
      detached: process.platform !== 'win32',
    })
    this.closed = new Promise(resolve => {
      this.child.once('close', (code, signal) => resolve({ code, signal }))
    })
    this.outcome = undefined
    void this.closed.then(outcome => { this.outcome = outcome })
    this.child.stdin?.on('error', () => {})
    this.disposal = undefined
  }

  async waitForClose(ms) {
    if (this.outcome) return this.outcome
    let timer
    try {
      return await Promise.race([
        this.closed,
        new Promise(resolve => { timer = setTimeout(() => resolve(undefined), ms) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  signalGroup(signal) {
    if (this.outcome && process.platform === 'win32') return
    const pid = this.child.pid
    if (pid === undefined) return
    try {
      if (process.platform === 'win32') this.child.kill(signal)
      else process.kill(-pid, signal)
    } catch (error) {
      if (error?.code !== 'ESRCH') throw new Error(`AGENT-00 process-group ${signal} failed`, { cause: error })
    }
  }

  groupIsEmpty() {
    if (this.forceGroupObservationFailure === true) return false
    if (process.platform === 'win32') return this.outcome !== undefined
    const pid = this.child.pid
    if (pid === undefined) return true
    try {
      process.kill(-pid, 0)
      return false
    } catch (error) {
      if (error?.code === 'ESRCH') return true
      throw new Error('AGENT-00 process-group observation failed', { cause: error })
    }
  }

  async waitForGroup(ms) {
    const deadline = Date.now() + ms
    while (!this.groupIsEmpty()) {
      if (Date.now() >= deadline) return false
      await delay(20)
    }
    return true
  }

  dispose(options = {}) {
    this.disposal ??= this.disposeOwned(options)
    return this.disposal
  }

  async disposeOwned({ gracefulMs = 1_000, termMs = 1_000, killMs = 5_000 } = {}) {
    this.child.stdin?.end()
    let outcome = await this.waitForClose(gracefulMs)
    if (outcome && await this.waitForGroup(gracefulMs)) {
      return { outcome, escalation: 'none', groupEmpty: true }
    }
    this.signalGroup('SIGTERM')
    outcome = await this.waitForClose(termMs)
    if (outcome && await this.waitForGroup(termMs)) {
      return { outcome, escalation: 'term', groupEmpty: true }
    }
    this.signalGroup('SIGKILL')
    outcome = await this.waitForClose(killMs)
    const groupEmpty = await this.waitForGroup(killMs)
    if (!outcome || !groupEmpty) {
      const error = new Error('AGENT-00 bounded process cleanup failed')
      error.code = 'AGENT00_PROCESS_CLEANUP'
      throw error
    }
    return { outcome, escalation: 'kill', groupEmpty: true }
  }
}

export function assertPublicSafe(...values) {
  const canaries = [
    'AGENT00_PRIVATE_CANARY', '/private/agent00', 'SECRET_TOKEN',
    'approval-side-effect', 'kimi-permission-side-effect',
    'touch approval-side-effect', 'touch kimi-permission-side-effect',
  ]
  const serialized = values.map(value => {
    if (value instanceof Error) return value.message
    if (typeof value === 'string') return value
    try { return JSON.stringify(value) } catch { return '<unserializable>' }
  }).join('\n')
  for (const canary of canaries) {
    if (serialized.includes(canary)) throw new Error('AGENT-00 public-output canary detected')
  }
}

export function assertExternalLifecycle(events, acceptedChildIds, expectedTotal) {
  assert.ok(Array.isArray(acceptedChildIds))
  assert.equal(acceptedChildIds.length, expectedTotal)
  assert.equal(new Set(acceptedChildIds).size, expectedTotal)
  const starts = new Map()
  const ends = new Map()
  const childIds = new Set()
  for (const event of events) {
    assert.equal(event.local, false)
    assert.ok(event.runId && event.childId && event.provider)
    const target = event.kind === 'start' ? starts : event.kind === 'end' ? ends : undefined
    assert.ok(target, 'unknown external lifecycle kind')
    assert.ok(!target.has(event.runId), 'duplicate runId in lifecycle phase')
    target.set(event.runId, event)
    if (event.kind === 'start') {
      assert.ok(!childIds.has(event.childId), 'external childId was reused')
      childIds.add(event.childId)
    }
  }
  assert.equal(starts.size, expectedTotal)
  assert.equal(ends.size, expectedTotal)
  assert.deepEqual([...childIds].sort(), [...acceptedChildIds].sort())
  for (const [runId, start] of starts) {
    const end = ends.get(runId)
    assert.ok(end, 'missing external lifecycle end')
    assert.equal(end.childId, start.childId)
    assert.equal(end.provider, start.provider)
    assert.equal(end.parentSessionId, start.parentSessionId)
  }
  return { started: starts.size, finished: ends.size, freshChildIds: childIds.size }
}

export async function runSdk(fixture, inspect) {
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
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr = (stderr + chunk).slice(-24_000)
  })
  let failure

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
            ? 'AGENT-00 SDK inspection deadline exceeded'
            : 'AGENT-00 SDK deadline exceeded')
          error.code = code
          reject(error)
        }, ms)
      }),
    ]).finally(() => clearTimeout(timer))
  }

  try {
    const value = await bounded((async () => {
      const runtime = await rpc('initialize', {
        cwd: fixture.directory, provider: 'agent00-fixture', model: 'parent',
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
    failure = new Error(
      `AGENT-00 SDK fixture failed (cause: ${error instanceof Error ? error.name : 'unknown'}; code: ${safeCode(error)}; stderrBytes: ${Buffer.byteLength(stderr)})`,
    )
    failure.code = 'AGENT00_SDK_PROBE'
    failure.causeCode = safeCode(error)
    throw failure
  } finally {
    lines.close()
    try {
      const cleanup = await supervisor.dispose({ gracefulMs: 100, termMs: 500, killMs: 3_000 })
      if (failure) failure.cleanup = cleanup
    } catch (error) {
      if (failure) failure.cleanup = { groupEmpty: false, error: 'bounded process cleanup failed' }
      else throw error
    }
  }
}

function toolResult(messages, sessionId, caseId) {
  const events = messages.filter(message => message.method === 'session.event'
    && message.params?.sessionId === sessionId).map(message => message.params.event)
  const results = events.filter(event => event.type === 'tool/result')
  assert.equal(results.length, 1, `one control result for ${caseId}`)
  const result = results[0]
  assert.ok(!result.data.isError, `control tool failed for ${caseId}`)
  const text = result.data.message.content.find(block => block.type === 'text')?.text
  assert.ok(text, `missing control text for ${caseId}`)
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`control ${caseId} returned non-JSON text: ${text}`, { cause: error })
  }
}

export async function control(rpc, messages, request) {
  if (process.env.AGENT00_PROGRESS === '1') console.error(`AGENT00 ${request.operation} ${request.caseId}`)
  const sessionId = `agent00-${request.caseId}-${request.operation}`
  await rpc('session/prompt', {
    sessionId,
    contentBlocks: [{ type: 'text', text: `AGENT00 ${JSON.stringify(request)}` }],
  })
  if (request.operation === 'start') {
    await rpc.waitFor(message => message.method === 'session.event'
      && message.params?.sessionId === sessionId && message.params?.event?.type === 'tool/result')
  } else {
    await rpc('session/wait', { sessionId })
  }
  return toolResult(messages, sessionId, request.caseId)
}

export async function writePatch(path, providers, stage) {
  const host = join(root, 'scripts/acceptance/agent-00-host.mjs')
  const parent = join(root, 'scripts/acceptance/agent-00-parent.mjs')
  assert.ok(existsSync(host) && existsSync(parent))
  await writeFile(path, JSON.stringify([{
    insert: [
      {
        id: 'agent00-parent-adapter', name: parent,
        config: { llmModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js') },
      },
      {
        id: 'agent00-control', name: host,
        config: {
          toolsModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js'),
          modules: stage.modules,
          providers,
        },
      },
    ],
  }]))
}

export async function waitFor(path, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (!existsSync(path)) {
    if (Date.now() >= deadline) {
      const error = new Error('AGENT-00 fixture wait timed out')
      error.code = 'AGENT00_WAIT_TIMEOUT'
      throw error
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}
