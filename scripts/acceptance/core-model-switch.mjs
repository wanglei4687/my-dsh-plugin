import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

const expectedVersion = '0.4.0-alpha.1'
const provider = 'acc-model-switch'
const modelA = 'A'
const modelB = 'B'
const app = resolve(process.env.DSH_APP || '/Applications/DeepSeek Harness.app')
const resources = join(app, 'Contents/Resources')
const cli = join(resources, 'runtime/cli/bin/dsh')
const llmModule = join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js')

function modelPair(value) {
  return { provider: value?.provider, model: value?.model }
}

function only(values, message) {
  assert.equal(values.length, 1, message)
  return values[0]
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function persistedSelection(raw, expectedModel) {
  try {
    const rows = JSON.parse(raw)
    const entry = rows.find(row => row?.id === 'agent-default-model')
    if (entry?.config?.provider === provider && entry.config.model === expectedModel) return true
  } catch {}

  const start = raw.search(/^\s*-\s*id:\s*agent-default-model\s*$/m)
  if (start < 0) return false
  const tail = raw.slice(start)
  const next = tail.slice(1).search(/^\s*-\s*id:/m)
  const row = next < 0 ? tail : tail.slice(0, next + 1)
  const providerPattern = new RegExp(`^\\s*provider:\\s*['"]?${escapeRegExp(provider)}['"]?\\s*(?:#.*)?$`, 'm')
  const modelPattern = new RegExp(`^\\s*model:\\s*['"]?${escapeRegExp(expectedModel)}['"]?\\s*(?:#.*)?$`, 'm')
  return providerPattern.test(row) && modelPattern.test(row)
}

const fixturePlugin = String.raw`
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const provider = 'acc-model-switch'
const modelA = 'A'
const modelB = 'B'
const guestKind = 'acc-model-switch-guest'

export const inject = [
  'agentDefaultModel', 'connection', 'llm', 'remoteAccess',
  'sessionController', 'typertGateway',
]

function modelPair(value) {
  return { provider: value?.provider, model: value?.model }
}

function only(values, message) {
  assert.equal(values.length, 1, message)
  return values[0]
}

function persistedSelection(raw, expectedModel) {
  try {
    const rows = JSON.parse(raw)
    const entry = rows.find(row => row?.id === 'agent-default-model')
    if (entry?.config?.provider === provider && entry.config.model === expectedModel) return true
  } catch {}
  const start = raw.search(/^\s*-\s*id:\s*agent-default-model\s*$/m)
  if (start < 0) return false
  const tail = raw.slice(start)
  const next = tail.slice(1).search(/^\s*-\s*id:/m)
  const row = next < 0 ? tail : tail.slice(0, next + 1)
  const providerPattern = new RegExp('^\\s*provider:\\s*[\'\"]?' + provider + '[\'\"]?\\s*(?:#.*)?$', 'm')
  const modelPattern = new RegExp('^\\s*model:\\s*[\'\"]?' + expectedModel + '[\'\"]?\\s*(?:#.*)?$', 'm')
  return providerPattern.test(row) && modelPattern.test(row)
}

export async function apply(ctx, config) {
  assert.equal(ctx.get('webServer'), undefined, 'SDK fixture must not mount a Web listener')
  assert.equal(ctx.get('webApp'), undefined, 'SDK fixture must not mount a Web application')
  const { LlmAdapter } = await import(pathToFileURL(config.llmModule))
  const calls = []
  class FixtureAdapter extends LlmAdapter {
    async listModels(providerId) {
      assert.equal(providerId, provider)
      return [modelA, modelB].map(id => ({ provider, id, name: id, inputModalities: ['text'] }))
    }

    async resolveModel(providerId, model) {
      assert.equal(providerId, provider)
      assert.ok([modelA, modelB].includes(model))
      return {
        provider: providerId, id: model, name: model,
        inputModalities: ['text'], context: { contextWindow: 262_144 },
      }
    }

    async *stream(options) {
      calls.push({ provider: options.provider, model: options.model })
      assert.equal(options.provider, provider, 'only the scripted local provider may execute')
      assert.ok([modelA, modelB].includes(options.model))
      const block = { type: 'text', text: 'ACC model switch completed' }
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 5 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }

  ctx.effect(() => ctx.llm.registerAdapter([provider], new FixtureAdapter()))
  ctx.effect(() => ctx.on('llm/stream', (options, next) => {
    assert.equal(options.provider, provider, 'blocked a non-fixture model request before adapter dispatch')
    return next()
  }, { prepend: true }))
  ctx.effect(() => ctx.remoteAccess.registerPolicy(guestKind, { bindings: () => [] }))

  const runFixture = async () => {
    let guest
    let failure
    let report
    try {
    const owner = ctx.connection.browserPeer
    assert.equal(owner.principal.kind, 'owner')
    guest = ctx.connection.createPeer({ principal: { kind: guestKind }, interactions: 'none' })
    const invoke = (method, request, peer = owner) => ctx.typertGateway.invoke({
      namespace: 'session', method, args: { request }, peer,
      signal: AbortSignal.timeout(15_000),
    })
    const readEvents = async sessionId => {
      const page = await invoke('events', {
        address: { kind: 'session', sessionId }, maxMessages: 100,
      })
      return { cursor: page.cursor, events: page.records.map(record => record.event) }
    }
    const sessionOne = randomUUID()
    const sessionTwo = randomUUID()
    for (const sessionId of [sessionOne, sessionTwo]) {
      const created = await invoke('create', { sessionId, cwd: config.cwd })
      assert.equal(created.sessionId, sessionId)
    }

    const beforeDenied = await readEvents(sessionOne)
    await assert.rejects(
      invoke('selectModel', { sessionId: sessionOne, provider, model: modelB }, guest),
      error => error?.code === 'remote-access/denied',
    )
    assert.deepEqual(await readEvents(sessionOne), beforeDenied,
      'synthetic guest denial must not mutate or activate the target Session')

    const defaultFiles = [config.profilePatch, config.homePatch]
    async function waitForDefault(model) {
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        for (const file of defaultFiles) {
          try {
            const raw = await readFile(file, 'utf8')
            if (persistedSelection(raw, model)) return
          } catch {}
        }
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      const editor = ctx.get('configEditor')
      const diagnostics = {
        profileContextPresent: ctx.get('profileContext') !== undefined,
        configEditorPresent: editor !== undefined,
        liveDefault: ctx.agentDefaultModel.currentSelection(),
        defaultEntry: editor?.entries().filter(entry => entry.options.id === 'agent-default-model')
          .map(entry => ({ id: entry.options.id, active: entry.fiber !== undefined, config: entry.options.config })),
        files: [],
      }
      for (const file of defaultFiles) {
        try {
          const raw = await readFile(file, 'utf8')
          diagnostics.files.push({ name: file.split('/').at(-1), hasA: persistedSelection(raw, modelA), hasB: persistedSelection(raw, modelB) })
        } catch {}
      }
      throw Object.assign(new Error('timed out awaiting the temporary profile default save for model ' + model), { diagnostics })
    }

    async function select(sessionId, model) {
      const result = await invoke('selectModel', { sessionId, provider, model })
      assert.deepEqual(modelPair(result.selected), { provider, model })
      const selections = (await readEvents(sessionId)).events
        .filter(event => event.type === 'model/selection')
        .map(event => modelPair(event.data))
      assert.deepEqual(selections.at(-1), { provider, model },
        'Session selection must be Host-recorded by the public controller')
      await waitForDefault(model)
    }

    async function promptAndAssert(sessionId, expectedModel, label, requireNewHeader = true) {
      const before = await readEvents(sessionId)
      await invoke('prompt', {
        requestId: randomUUID(), sessionId, mode: 'queue',
        content: [{ type: 'text', text: 'ACC fixture ' + label }],
      })
      const wait = await invoke('wait', { sessionId, timeoutMs: 10_000 })
      assert.equal(wait.reason, 'idle', 'fixture turn did not finish normally')
      const after = await readEvents(sessionId)
      const added = after.events.filter(event => event.seq > before.cursor)
      const assistantEvents = added.filter(event => event.type === 'assistant/message')
      assert.equal(assistantEvents.length, 1,
        'one actual assistant message for ' + label + '; wait=' + JSON.stringify(wait)
        + '; events=' + JSON.stringify(added.map(event => ({
          type: event.type, seq: event.seq, turn: event.data?.turn, step: event.data?.step,
          reason: event.data?.reason, request: event.data?.header?.config,
          source: event.data?.message?.source, failure: event.data?.failure,
        }))) + '; adapterCalls=' + JSON.stringify(calls))
      const assistant = assistantEvents[0]
      const actual = modelPair(assistant.data.message.source)
      assert.deepEqual(actual, { provider, model: expectedModel },
        'assistant source must prove the actual model after ' + label)
      const headers = added.filter(event => event.type === 'request/header')
      if (requireNewHeader) {
        assert.equal(headers.length, 1, 'one recorded request header for ' + label)
      } else {
        assert.ok(headers.length <= 1, 'at most one recorded request header for ' + label)
      }
      const header = only(after.events.filter(event => event.type === 'request/header').slice(-1),
        'latest Session request header for ' + label)
      assert.deepEqual(modelPair(header.data.header.config), { provider, model: expectedModel },
        'Session request header must prove the executed model after ' + label)
      return { seq: assistant.seq, requestHeaderSeq: header.seq, newRequestHeader: headers.length === 1, actual }
    }

    const persistedModels = []
    await select(sessionOne, modelA)
    persistedModels.push(modelA)
    await select(sessionTwo, modelA)
    persistedModels.push(modelA)
    const initialOne = await promptAndAssert(sessionOne, modelA, 'session one initial A')
    const initialTwo = await promptAndAssert(sessionTwo, modelA, 'session two initial A')

    await select(sessionOne, modelB)
    persistedModels.push(modelB)
    const switchedB = await promptAndAssert(sessionOne, modelB, 'session one switched B')
    const isolatedAtB = await promptAndAssert(sessionTwo, modelA, 'session two remains A after session one B', false)

    await select(sessionOne, modelA)
    persistedModels.push(modelA)
    const switchedBackA = await promptAndAssert(sessionOne, modelA, 'session one switched back A')
    const isolatedAtA = await promptAndAssert(sessionTwo, modelA, 'session two remains A after session one A', false)

    const oneEvents = (await readEvents(sessionOne)).events
    const twoEvents = (await readEvents(sessionTwo)).events
    const selections = events => events.filter(event => event.type === 'model/selection')
      .map(event => modelPair(event.data))
    assert.deepEqual(selections(oneEvents), [modelA, modelB, modelA].map(model => ({ provider, model })))
    assert.deepEqual(selections(twoEvents), [{ provider, model: modelA }])
    assert.equal(oneEvents.some(event => event.type === 'tool/call' && event.data.name === 'subagent'), false,
      'child execution remains covered by the separate core API probe')
    assert.deepEqual(calls, [modelA, modelA, modelB, modelA, modelA, modelA]
      .map(model => ({ provider, model })), 'all six turns must use only scripted local model calls')
    await waitForDefault(modelA)

    report = {
      api: 'session/selectModel via installed in-process Typert Gateway',
      owner: 'connection.browserPeer', guestDenied: true, guestMutationFree: true,
      webServerMounted: false, profile: 'sdk',
      sessions: {
        one: { id: sessionOne, selections: selections(oneEvents), turns: [initialOne, switchedB, switchedBackA] },
        two: { id: sessionTwo, selections: selections(twoEvents), turns: [initialTwo, isolatedAtB, isolatedAtA] },
      },
      persistedDefaultModels: persistedModels,
      executedLocalModels: calls,
    }
    } catch (error) {
      failure = { message: String(error?.message ?? error), code: error?.code, diagnostics: error?.diagnostics }
    } finally {
      await guest?.dispose()
    }

    await writeFile(config.resultFile, JSON.stringify(failure ? { ok: false, failure } : { ok: true, report }))
  }

  ctx.effect(() => {
    const timer = setTimeout(() => {
      void runFixture().catch(async error => {
        await writeFile(config.resultFile, JSON.stringify({ ok: false, failure: { message: String(error) } }))
      })
    }, 0)
    return () => clearTimeout(timer)
  })
}
`

const directory = await mkdtemp(join(tmpdir(), 'dsh-acc-model-switch-'))
const dshHome = join(directory, 'dsh-home')
const home = join(directory, 'home')
const temp = join(directory, 'temp')
await Promise.all([mkdir(dshHome, { recursive: true }), mkdir(home, { recursive: true }), mkdir(temp, { recursive: true })])
const profilePatch = join(dshHome, 'profiles/sdk/cordis.patch.yml')
const homePatch = join(dshHome, 'cordis.patch.yml')
const patch = join(directory, 'fixture.json')
const plugin = join(directory, 'model-switch-fixture.mjs')
const resultFile = join(directory, 'result.json')
const env = {
  PATH: process.env.PATH,
  HOME: home,
  DSH_HOME: dshHome,
  TMPDIR: temp,
  DSH_TELEMETRY_DISABLED: '1',
  DSH_TELEMETRY_MODE: 'DISABLED',
  DSH_PRIMARY_RUNTIME: '',
  DSH_TOOLS_MODE: 'native',
  DSH_EXPECTED_VERSION: expectedVersion,
}

async function runFixture() {
  const version = execFileSync(cli, ['--version'], {
    cwd: directory, env, encoding: 'utf8', timeout: 5000,
  }).trim()
  assert.equal(version, process.env.DSH_EXPECTED_VERSION || expectedVersion)
  await writeFile(plugin, fixturePlugin)
  await writeFile(patch, JSON.stringify([
    { id: 'llm-retry', disabled: true },
    { id: 'session-log-deepseek', disabled: true },
    { id: 'llm-deepseek', disabled: true },
    { id: 'llm-deepseek-account', disabled: true },
    { id: 'llm-pi-ai', disabled: true },
    { id: 'tool-web', disabled: true },
    { id: 'session-title-llm', disabled: true },
    { insert: [
      { id: 'session-controller', name: '@deepseek-ai/dsh-api-session-controller' },
      { id: 'acc-model-switch-fixture', name: plugin, config: {
        llmModule, cwd: directory, profilePatch, homePatch, resultFile,
      } },
    ] },
  ]))

  const child = spawn(cli, ['--profile', 'sdk', '--patch', patch], {
    cwd: directory, env, signal: AbortSignal.timeout(90_000),
  })
  const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal })))
  let childError
  let stderr = ''
  const lines = createInterface({ input: child.stdout })
  const io = lines[Symbol.asyncIterator]()
  const messages = []
  let id = 0
  child.on('error', error => { childError = error })
  child.stdin.on('error', () => {})
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-8000) })

  async function rpc(method, params) {
    const requestId = ++id
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n')
    while (messages.length < 1000) {
      const line = await io.next()
      if (line.done) throw new Error('SDK closed output during ' + method, { cause: childError })
      if (!line.value.trim()) continue
      const message = JSON.parse(line.value)
      messages.push(message)
      if (message.id !== requestId) continue
      assert.ok(!message.error, JSON.stringify(message.error))
      return message.result
    }
    assert.fail('SDK fixture exceeded its message budget')
  }

  try {
    const runtime = await rpc('initialize', { cwd: directory, provider, model: modelA })
    assert.equal(runtime.serverInfo.name, 'deepseek-harness-sdk-runtime')
    const deadline = Date.now() + 30_000
    let result
    while (Date.now() < deadline) {
      try {
        result = JSON.parse(await readFile(resultFile, 'utf8'))
        break
      } catch {}
      const status = await Promise.race([closed.then(value => ({ closed: value })), new Promise(resolve => setTimeout(() => resolve(null), 25))])
      if (status?.closed) throw new Error('SDK exited before the fixture completed: ' + JSON.stringify(status.closed))
    }
    assert.ok(result, 'model switch fixture did not produce a result')
    assert.equal(result.ok, true, JSON.stringify(result.failure))
    assert.equal(result.report.api, 'session/selectModel via installed in-process Typert Gateway')
    assert.equal(result.report.webServerMounted, false)
    assert.deepEqual(result.report.sessions.one.selections, [modelA, modelB, modelA]
      .map(model => ({ provider, model })))
    assert.deepEqual(result.report.sessions.two.selections, [{ provider, model: modelA }])

    const finalPatch = await readFile(profilePatch, 'utf8')
    assert.ok(persistedSelection(finalPatch, modelA), 'final default model must be persisted before cleanup')
    await rpc('shutdown')
    child.stdin.end()
    assert.deepEqual(await closed, { code: 0, signal: null }, 'SDK fixture did not exit cleanly')
    console.log(JSON.stringify({ version, ...result.report,
      finalDefaultPersisted: true, sdkClosedCleanly: true }, null, 2))
  } catch (error) {
    let fixtureResult = ''
    try { fixtureResult = await readFile(resultFile, 'utf8') } catch {}
    throw new Error('Installed SDK model-switch fixture failed\n' + stderr
      + (fixtureResult ? '\nFixture result: ' + fixtureResult : ''), { cause: error })
  } finally {
    lines.close()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    await closed
  }
}

try {
  await runFixture()
} finally {
  await rm(directory, { recursive: true, force: true })
}
