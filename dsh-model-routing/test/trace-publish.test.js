import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'

const small = { provider: 'local', model: 'a', tier: 'cheap', local: true, contextWindow: 16000 }
const strong = { provider: 'cloud', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000 }
const args = { task: 'review', summary: 'Review deployment', tokens: 9000, tools: true, localOnly: false, images: false }
// Contract §5 whitelist for routing.decided; anything else is a leak.
const whitelist = new Set(['decisionId', 'recommendationId', 'requestedModel', 'recommendedModel',
  'appliedModel', 'mode', 'reasonCode'])
// Contract §5 field-level denylist: producer must never emit these (task/summary
// exist on the persisted routing row).
const denylist = ['prompt', 'arguments', 'content', 'preview', 'message', 'messages', 'text', 'systemPrompt',
  'response', 'body', 'headers', 'task', 'summary', 'apiKey', 'key', 'secret', 'token', 'command',
  'commandLine', 'env', 'environment']

async function fixture(t, { trace = 'capture', config = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-routing-trace-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const events = []
  let tool
  const root = { id: 'root-session', header: {}, isOwnSeq: () => true }
  const ctx = {
    on() {},
    effect: callback => callback(),
    inject: (_, callback) => callback({ webServer: { register: () => () => {} } }),
    sessions: new Map([[root.id, root]]),
    sessionProjections: { getProjections: () => ({ values: {} }) },
    get(key) {
      if (key === 'workflowTrace') {
        if (trace === 'missing') return undefined
        if (trace === 'throwing-get') throw new Error('workflowTrace unavailable')
        if (trace === 'throwing-ingest') return { ingest() { throw new Error('ingest rejected') } }
        return { ingest(event) { events.push(event); return { accepted: true } } }
      }
      if (key === 'subagentModelSelection') return { allowedRoutes: () => [small, strong] }
      return undefined
    },
    llm: { resolveModelInfo: async () => ({}) },
    tokenMeter: { estimateMessage: () => 4 },
    tools: { register: definition => { tool = definition } },
    systemPrompt: { section() {} },
  }
  apply(ctx, { routes: [small, strong], databasePath: join(dir, 'routing.sqlite3'), ...config })
  return {
    events,
    root,
    tool,
    run: (extra = {}, exec) => tool.execute({ ...args, ...extra },
      exec ?? { agent: { session: root }, callId: 'call-1' }),
  }
}

test('a routing decision publishes one routing.decided envelope with escaped metadata only', async t => {
  const f = await fixture(t)
  const output = await f.run()
  assert.ok(output.route, 'the decision still selects a route')
  assert.equal(f.events.length, 1)
  const [event] = f.events

  assert.equal(event.schemaVersion, 1)
  assert.match(event.eventId, /^[0-9a-f]{32}$/)
  assert.equal(event.traceId, '')
  assert.equal(event.spanId, '')
  assert.equal(event.sessionId, 'root-session')
  assert.equal(event.source, 'routing')
  assert.equal(event.spanKind, 'routing.decision')
  assert.equal(event.kind, 'routing.decided')
  assert.ok(Number.isSafeInteger(event.occurredMs) && event.occurredMs > 0)
  assert.notEqual(event.eventId, output.decisionEventId, 'the trace event id is its own uuid')

  assert.equal(event.attributes.decisionId, output.decisionEventId)
  assert.equal(event.attributes.recommendationId, output.recommendationId)
  assert.equal(event.attributes.recommendedModel, `${output.route.provider}/${output.route.model}`)
  assert.match(event.attributes.reasonCode, /^[a-z0-9-]+$/)
  for (const key of Object.keys(event.attributes)) assert.ok(whitelist.has(key), `unexpected attribute ${key}`)
  assert.deepEqual(new Set(Object.keys(event.attributes)),
    new Set(['decisionId', 'recommendationId', 'recommendedModel', 'reasonCode']))
})

test('the envelope never carries the persisted task/summary text', async t => {
  const f = await fixture(t)
  const output = await f.run({ summary: 'secret task summary that must stay out of trace' })
  assert.equal(output.summary, 'secret task summary that must stay out of trace')
  const [event] = f.events
  const serialized = JSON.stringify(event)
  assert.ok(!serialized.includes('secret task summary'))
  for (const key of denylist) {
    assert.ok(!(key in event.attributes), `denylisted attribute ${key}`)
    assert.ok(!(key in event), `denylisted envelope field ${key}`)
  }
})

test('a pinned task model is published as provider/model in requested and recommended', async t => {
  const f = await fixture(t, { config: { taskModel: { review: 'cloud/b' } } })
  const output = await f.run()
  assert.deepEqual(output.route, { provider: 'cloud', model: 'b' })
  const [event] = f.events
  assert.equal(event.attributes.requestedModel, 'cloud/b')
  assert.equal(event.attributes.recommendedModel, 'cloud/b')
  assert.ok(whitelist.has('requestedModel'))
})

test('V2 decisions expose their mode as a whitelisted attribute', async t => {
  const f = await fixture(t, { config: { engineVersion: 'v2-shadow' } })
  await f.run()
  const [event] = f.events
  assert.equal(event.attributes.mode, 'shadow')
})

test('a missing, throwing or rejecting workflowTrace service never affects the decision', async t => {
  for (const trace of ['missing', 'throwing-get', 'throwing-ingest']) {
    const f = await fixture(t, { trace })
    const output = await f.run()
    assert.ok(output.decisionEventId, trace)
    assert.deepEqual(output.route, { provider: 'cloud', model: 'b' }, trace)
    assert.equal(typeof output.recommendationId, 'string', trace)
    assert.equal(f.events.length, 0, trace)
  }
})

test('a decision without a session is still returned and publishes nothing', async t => {
  const f = await fixture(t)
  const output = await f.run({}, {})
  assert.equal(typeof output.decisionEventId, 'string')
  assert.equal(f.events.length, 0)
})
