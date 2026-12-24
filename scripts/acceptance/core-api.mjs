import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { provider, parentModel, childModel, rejectedModel } from './core-api-adapter.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const app = resolve(process.env.DSH_APP || '/Applications/DeepSeek Harness.app')
const resources = join(app, 'Contents/Resources')
const cli = join(resources, 'runtime/cli/bin/dsh')
const parentId = 'acc-parent'
const deniedId = 'acc-deny'
const failedId = 'acc-error'
const authorizedRoutes = [parentModel, childModel].map(model => ({ provider, model }))
const requested = { provider, model: childModel }

async function runSdk(fixture, inspect) {
  const child = spawn(cli, ['--profile', 'sdk', '--patch', fixture.patch], {
    cwd: fixture.directory, env: fixture.env, signal: AbortSignal.timeout(30_000),
  })
  const closed = new Promise(done => child.once('close', (code, signal) => done({ code, signal })))
  let childError
  child.on('error', error => { childError = error })
  const lines = createInterface({ input: child.stdout })
  const io = lines[Symbol.asyncIterator]()
  const messages = []
  let id = 0
  let stderr = ''
  child.stdin.on('error', () => {})
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr = (stderr + chunk).slice(-8000)
  })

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
    const runtime = await rpc('initialize', { cwd: fixture.directory, provider, model: parentModel })
    assert.equal(runtime.serverInfo.name, 'deepseek-harness-sdk-runtime')
    await inspect(rpc, messages)
    await rpc('shutdown')
    child.stdin.end()
    assert.deepEqual(await closed, { code: 0, signal: null }, 'SDK did not exit cleanly')
    return messages
  } catch (error) {
    throw new Error('Installed SDK fixture failed\n' + stderr, { cause: error })
  } finally {
    lines.close()
    child.kill()
    await closed
  }
}

function readStore(file, query) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return query(db)
  } finally {
    db.close()
  }
}

function only(values, what) {
  assert.equal(values.length, 1, what)
  return values[0]
}

function modelPair(value) {
  return { provider: value?.provider, model: value?.model }
}

function assertExecution(messages, routingDb) {
  const started = only(messages.filter(message => message.method === 'subagent.started'), 'one native child start')
  const finished = only(messages.filter(message => message.method === 'subagent.finished'), 'one native child finish')
  const childId = started.params.childSessionId
  assert.ok(childId && ![parentId, deniedId, failedId].includes(childId))
  assert.equal(started.params.parentSessionId, parentId)
  assert.deepEqual(finished.params, {
    provider: 'spawn', agentId: childId, parentSessionId: parentId, childSessionId: childId,
    status: 'ok', stopReason: 'completed',
    lastAssistantMessage: [{ type: 'text', text: 'ACC child completed' }],
  })

  const events = messages.filter(message => message.method === 'session.event').map(message => message.params)
  const childEvents = events.filter(event => event.sessionId === childId).map(({ event }) => event)
  const parentEvents = events.filter(event => event.sessionId === parentId).map(({ event }) => event)
  const deniedEvents = events.filter(event => event.sessionId === deniedId).map(({ event }) => event)
  const nativeCall = only(parentEvents.filter(event => event.type === 'tool/call' && event.data.name === 'subagent'),
    'one authorized native invocation')
  assert.equal(deniedEvents.some(event => event.type === 'tool/call' && event.data.name === 'subagent'), false)
  const args = JSON.parse(nativeCall.data.arguments)
  assert.deepEqual(modelPair(args), requested)
  const descriptor = only(childEvents.filter(event => event.type === 'subagent/descriptor'), 'one child descriptor')
  assert.equal(descriptor.data.label, args.description)
  const selection = only(childEvents.filter(event => event.type === 'model/selection'), 'one native child selection')
  assert.deepEqual(modelPair(selection.data), requested)
  const actual = only(childEvents.filter(event => event.type === 'assistant/message'), 'one child assistant execution')
  assert.deepEqual(modelPair(actual.data.message.source), requested)
  const terminal = only(childEvents.filter(event => event.type === 'turn/end'), 'one child turn terminal')
  assert.equal(terminal.data.reason.kind, 'completed')

  const chosen = readStore(routingDb, db => {
    const rows = db.prepare("SELECT kind, session_id, payload FROM routing_events WHERE kind LIKE 'delegation-%'").all()
      .map(row => ({ kind: row.kind, sid: row.session_id, payload: JSON.parse(row.payload) }))
    const recommendation = only(rows.filter(row => row.sid === parentId && row.kind === 'delegation-recommendation'),
      'one recommendation for the successful parent').payload
    assert.deepEqual(recommendation.requestedModel, requested)
    assert.equal(recommendation.requestMode, 'strict')
    assert.deepEqual(recommendation.route, requested)
    assert.equal(recommendation.localOnly, true)
    assert.equal(args.description, recommendation.descriptionPrefix + ' Check fixture child')
    const denial = only(rows.filter(row => row.sid === deniedId && row.kind === 'delegation-recommendation'),
      'one recommendation for the denied parent').payload
    assert.deepEqual(denial.requestedModel, { provider, model: rejectedModel })
    assert.equal(denial.reason, 'unauthorized')
    assert.equal(denial.route, null)
    const lifecycle = rows.filter(row => row.sid === childId)
    assert.deepEqual(lifecycle.map(row => row.kind).sort(), ['delegation-executed', 'delegation-start', 'delegation-turn'])
    lifecycle.forEach(({ payload }) => {
      assert.equal(payload.recommendationId, recommendation.recommendationId)
      assert.equal(payload.parentSessionId, parentId)
    })
    assert.deepEqual(lifecycle.find(row => row.kind === 'delegation-executed').payload.executed, requested)
    assert.equal(lifecycle.find(row => row.kind === 'delegation-turn').payload.outcome, 'completed')
    return { requested: recommendation.requestedModel, selected: recommendation.route }
  })
  return { childId, events, ...chosen, bound: modelPair(selection.data),
    actual: modelPair(actual.data.message.source), terminal: terminal.data.reason.kind }
}

function assertMatchedAttempts(events, obsDb) {
  const attempts = events.filter(({ event }) => event.type === 'assistant/message' || event.type === 'assistant/attempt')
  assert.ok(attempts.length > 0)
  const identity = (sid, seq) => JSON.stringify([sid, String(seq)])
  const expected = attempts.map(({ sessionId, event }) => identity(sessionId, event.seq)).sort()
  return readStore(obsDb, db => {
    const sessionRows = db.prepare("SELECT sid,id,data FROM spans WHERE profile=? AND kind='model'").all(provider)
    const traceRows = db.prepare("SELECT payload_json FROM trace_events WHERE profile=? AND kind='model.completed'").all(provider)
      .map(row => JSON.parse(row.payload_json))
    assert.deepEqual(sessionRows.map(row => identity(row.sid, row.id)).sort(), expected)
    assert.deepEqual(traceRows.map(row => identity(row.sessionId, row.attributes.invocationId)).sort(), expected)
    const traceSpans = db.prepare(`
      SELECT trace_id AS traceId, span_id AS spanId, status, ended_ms AS endedAt, attributes_json AS attributes
      FROM trace_spans WHERE profile=? AND kind='model.call'
    `).all(provider)
    const spanKey = ({ traceId, spanId }) => JSON.stringify([traceId, spanId])
    assert.deepEqual(traceSpans.map(spanKey).sort(), traceRows.map(spanKey).sort())
    let failed = 0
    for (const { sessionId, event } of attempts) {
      const session = JSON.parse(sessionRows.find(row => row.sid === sessionId && row.id === String(event.seq)).data)
      const trace = traceRows.find(row => row.sessionId === sessionId && row.attributes.invocationId === String(event.seq))
      const traceSpan = traceSpans.find(span => spanKey(span) === spanKey(trace))
      assert.equal(trace.occurredMs, event.time)
      assert.equal(traceSpan.endedAt, event.time)
      assert.equal(JSON.parse(traceSpan.attributes).invocationId, String(event.seq))
      if (sessionId === failedId) {
        assert.equal(session.status, 'error')
        assert.equal(trace.attributes.outcome, 'error')
        assert.equal(traceSpan.status, 'failed')
        assert.equal(session.failure.code, 'RATE_LIMIT')
        assert.equal(trace.attributes.failureCode, 'RATE_LIMIT')
        failed++
      } else {
        assert.equal(event.type, 'assistant/message')
        assert.equal(session.status, 'completed')
        assert.equal(trace.attributes.outcome, 'completed')
        assert.equal(traceSpan.status, 'completed')
        const actual = modelPair(event.data.message.source)
        assert.deepEqual(session.reported, actual)
        assert.equal(trace.attributes.executedModel, actual.provider + '/' + actual.model)
      }
    }
    assert.equal(failed, 1, 'one failed model attempt survives both projections')
    return { sdk: expected.length, session: sessionRows.length, trace: traceSpans.length,
      completed: expected.length - failed, failed }
  })
}

async function assertNativeUsage(events, obsDb, nativeUsagePath) {
  const native = JSON.parse(await readFile(nativeUsagePath, 'utf8'))
  const sessionIds = [...new Set(events.filter(({ event }) =>
    event.type === 'assistant/message' || event.type === 'assistant/attempt').map(({ sessionId }) => sessionId))]
  return readStore(obsDb, db => {
    const sessionRows = db.prepare("SELECT sid,data FROM spans WHERE profile=? AND kind='model'").all(provider)
      .map(row => ({ sid: row.sid, usage: JSON.parse(row.data).usage }))
    const traceRows = db.prepare("SELECT payload_json FROM trace_events WHERE profile=? AND kind='model.completed'").all(provider)
      .map(row => JSON.parse(row.payload_json))
      .map(row => ({ sid: row.sessionId, usage: row.attributes.usage }))
    for (const sid of sessionIds) {
      const expected = native[sid]
      assert.ok(expected, 'native tokenUsage projection for ' + sid)
      const project = rows => {
        const owned = rows.filter(row => row.sid === sid)
        const sum = field => owned.reduce((total, row) => total + (row.usage?.[field] ?? 0), 0)
        return {
          uncachedInputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'),
          cacheReadTokens: sum('cacheReadTokens'), cacheWriteTokens: sum('cacheWriteTokens'),
        }
      }
      assert.deepEqual(project(sessionRows), expected, sid + ' Session/native usage')
      assert.deepEqual(project(traceRows), expected, sid + ' Trace/native usage')
    }
    return { sessions: sessionIds.length }
  })
}

const directory = await mkdtemp(join(tmpdir(), 'dsh-acc-core-api-'))
try {
  const patch = join(directory, 'fixture.yml')
  const routingDb = join(directory, 'routing.sqlite3')
  const obsDb = join(directory, 'observability.sqlite3')
  const nativeUsagePath = join(directory, 'native-usage.json')
  const env = { PATH: process.env.PATH, DSH_HOME: join(directory, 'profile'),
    DSH_TELEMETRY_DISABLED: '1', DSH_PRIMARY_RUNTIME: '', DSH_TOOLS_MODE: 'native' }
  const version = execFileSync(cli, ['--version'], { cwd: directory, env, encoding: 'utf8', timeout: 5000 }).trim()
  assert.equal(version, process.env.DSH_EXPECTED_VERSION || '0.4.0-alpha.1')
  const routes = [...authorizedRoutes, { provider, model: rejectedModel }]
    .map(route => ({ ...route, enabled: true, local: true, tier: 'frontier', tools: true, contextWindow: 65_536 }))
  await writeFile(patch, JSON.stringify([
    { id: 'llm-retry', disabled: true },
    { id: 'tool-subagent', config: { provider: 'spawn', toolName: 'subagent', modelSelection: true } },
    { insert: [
      { id: 'acc-fixture-adapter', name: join(root, 'scripts/acceptance/core-api-adapter.mjs'),
        config: { llmModule: join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js'), nativeUsagePath } },
      { id: 'subagent-model-selection-settings', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings',
        config: { enabled: true, allowedModels: authorizedRoutes } },
      { id: 'model-routing', name: join(root, 'dsh-model-routing/index.js'),
        config: { databasePath: routingDb, enabled: true, engineVersion: 'v2-shadow', routes, respectHostAuthorization: true } },
      { id: 'local-observability', name: join(root, 'dsh-observability/index.js'),
        config: { databasePath: obsDb, enabled: true, profile: provider, workflowTrace: { enabled: true } } },
    ] },
  ]))

  const fixture = { directory, env, patch }
  const messages = await runSdk(fixture, async rpc => {
    for (const [sessionId, text] of [[parentId, 'ACC success fixture'], [deniedId, 'ACC deny fixture'], [failedId, 'ACC error fixture']]) {
      await rpc('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] })
      await rpc('session/wait', { sessionId })
    }
  })
  const { events, ...execution } = assertExecution(messages, routingDb)
  const attempts = assertMatchedAttempts(events, obsDb)
  const nativeUsage = await assertNativeUsage(events, obsDb, nativeUsagePath)
  const reopened = await runSdk(fixture, async rpc => {
    await rpc('session/resume', { sessionId: parentId })
    await rpc('session/wait', { sessionId: parentId })
  })
  assert.equal(reopened.some(message => message.method?.startsWith('subagent.')), false)
  assert.deepEqual(assertMatchedAttempts(events, obsDb), attempts)
  assert.deepEqual(await assertNativeUsage(events, obsDb, nativeUsagePath), nativeUsage)
  console.log(JSON.stringify({ version, fixtureAdapter: provider, ...execution,
    unauthorizedRouteRejected: true, serviceReopened: true, attempts, nativeUsage }, null, 2))
} finally {
  await rm(directory, { recursive: true, force: true })
}
