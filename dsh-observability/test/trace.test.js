import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTraceCapture, validateTraceEvent, newTraceId, newSpanId, newEventId } from '../capture-trace.js'
import { openDatabase } from '../database.js'
import { apply } from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = name => JSON.parse(readFileSync(join(here, 'fixtures', name), 'utf8'))
const now = () => Date.now()

// The test traverses the producer-side deny set itself and cross-checks it
// against the frozen contract list, so a key silently added to or dropped from
// capture-trace.js fails here instead of shrinking coverage.
function denyKeys() {
  const source = readFileSync(join(here, '..', 'capture-trace.js'), 'utf8')
  const block = /const DENY = new Set\(\[([\s\S]*?)\]\)/.exec(source)
  assert.ok(block, 'capture-trace.js declares the DENY set')
  return [...block[1].matchAll(/'([^']+)'/g)].map(match => match[1])
}

function harness() {
  const rows = []
  const capture = createTraceCapture(row => rows.push(row), {})
  let clock = now() - 60000
  function session(id, parentSession) {
    const header = { id }
    if (parentSession) header.parentSession = parentSession
    return { header, isOwnSeq: () => true }
  }
  function feed(s, events) {
    for (const event of events) {
      clock += 10
      capture.sessionEvent(s, { type: event.type, seq: ++clock, time: clock, data: event.data })
    }
  }
  return { capture, rows, session, feed }
}

async function dbFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'trace.sqlite3')
  const db = openDatabase({ databasePath, profile: 'test', retentionDays: 30, pricing: [],
    trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'run')
  t.after(() => db.close())
  return db
}
function tracePage(db, extra = {}) {
  return db.query({ view: 'traces', from: 0, to: now() + 60000, limit: 100, ...extra })
}
function detail(db, traceId) {
  return db.query({ view: 'trace', traceId, limit: 100 })
}

test('t01 a single root turn completes the run, model and tool spans', async t => {
  const db = await dbFixture(t)
  const { capture, rows, session, feed } = harness()
  const s = session('sess-t01')
  feed(s, fixture('t01-root.json').events)

  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  const model = rows.find(r => r.spanKind === 'model.call' && r.kind === 'span.started')
  const tool = rows.find(r => r.spanKind === 'tool.call' && r.kind === 'span.started')
  assert.ok(run && model && tool)
  assert.equal(model.parentSpanId, run.spanId)
  assert.equal(tool.parentSpanId, run.spanId)
  assert.equal(tool.attributes.routine, 'read')
  assert.equal(new Set(rows.map(r => r.traceId)).size, 1)
  assert.equal(rows.find(r => r.kind === 'model.completed').attributes.executedModel,
    'deepseek-official/deepseek-v4-pro')
  assert.match(rows.find(r => r.kind === 'model.completed').attributes.invocationId, /^\d+$/)
  assert.equal(rows.filter(r => r.kind === 'span.ended' && r.attributes.status === 'completed').length, 3)
  assert.equal(JSON.stringify(rows).includes('hello'), false)
  assert.equal(JSON.stringify(rows).includes('"path"'), false)

  const written = db.writeTrace(rows)
  assert.equal(written.inserted, rows.length)
  const page = tracePage(db)
  assert.equal(page.traces.length, 1)
  assert.equal(page.traces[0].traceId, run.traceId)
  assert.equal(page.traces[0].status, 'completed')
  assert.equal(page.traces[0].spanCount, 3)
  const full = detail(db, run.traceId)
  assert.equal(full.spans.length, 3)
  assert.ok(full.spans.every(span => span.status === 'completed'))
  assert.equal(full.events.at(-1).kind, 'span.ended')
})

test('t02 nested subagents form a three-level parent chain', async t => {
  const db = await dbFixture(t)
  const { capture, rows, session, feed } = harness()
  const data = fixture('t02-nested.json')
  const rootSession = session(data.root.sessionId)
  feed(rootSession, data.root.events)
  for (const child of data.children) {
    capture.subagentStart(child.info)
    feed(session(child.session.sessionId, child.session.parentSession), child.session.events)
  }
  for (const end of data.ends) capture.subagentEnd(end)
  feed(rootSession, data.rootEnd)

  const starts = rows.filter(r => r.kind === 'span.started' &&
    (r.spanKind === 'agent.run' || r.spanKind === 'subagent.run'))
  assert.equal(starts.length, 3)
  const [root, level1, level2] = starts
  assert.equal(new Set(starts.map(r => r.traceId)).size, 1)
  assert.equal(root.spanKind, 'agent.run')
  assert.equal(root.parentSpanId, undefined)
  assert.equal(level1.parentSpanId, root.spanId)
  assert.equal(level2.parentSpanId, level1.spanId)
  assert.equal(level1.attributes.routine, 'researcher')
  assert.equal(level2.attributes.routine, 'coder')

  assert.equal(db.writeTrace(rows).inserted, rows.length)
  const full = detail(db, root.traceId)
  assert.equal(full.spans.length, 3)
  const byId = new Map(full.spans.map(span => [span.spanId, span]))
  function depth(spanId) {
    let hops = 1, span = byId.get(spanId)
    while (span?.parentSpanId) { hops++; span = byId.get(span.parentSpanId) }
    return hops
  }
  assert.equal(depth(root.spanId), 1)
  assert.equal(depth(level1.spanId), 2)
  assert.equal(depth(level2.spanId), 3)
})

test('t05 sibling subagents share the parent trace and parent run span', async t => {
  const { capture, rows, session, feed } = harness()
  const data = fixture('t05-siblings.json')
  const parent = session(data.parent.sessionId)
  feed(parent, data.parent.events)
  const parentRun = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')

  capture.subagentStart(data.subagent)
  const child = session('sess-child', 'sess-parent')
  feed(child, data.child.events)
  capture.subagentEnd(data.end)

  const siblingInfo = { ...data.subagent, id: 'sess-child-2', runId: 'run-2' }
  capture.subagentStart(siblingInfo)
  const sibling = session('sess-child-2', 'sess-parent')
  feed(sibling, [ { type: 'turn/start', data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } ])
  capture.subagentEnd({ ...siblingInfo, stopReason: 'completed' })
  feed(parent, data.parentEnd)

  const childRuns = rows.filter(r => r.spanKind === 'subagent.run' && r.kind === 'span.started')
  assert.equal(childRuns.length, 2)
  for (const run of childRuns) {
    assert.equal(run.traceId, parentRun.traceId)
    assert.equal(run.parentSpanId, parentRun.spanId)
  }
  assert.equal(childRuns[0].attributes.routine, 'researcher')
  const childEnds = rows.filter(r => r.spanKind === 'subagent.run' && r.kind === 'span.ended')
  assert.ok(childEnds.every(r => r.attributes.status === 'completed'))
  assert.equal(rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.ended')
    .attributes.status, 'completed')
})

test('t06 a second turn in the same session opens a new trace', async t => {
  const { capture, rows, session, feed } = harness()
  feed(session('sess-t06'), fixture('t06-followup.json').events)
  const runs = rows.filter(r => r.spanKind === 'agent.run')
  const starts = runs.filter(r => r.kind === 'span.started')
  const ends = runs.filter(r => r.kind === 'span.ended')
  assert.equal(starts.length, 2)
  assert.notEqual(starts[0].traceId, starts[1].traceId)
  assert.equal(new Set(rows.filter(r => r.spanKind === 'model.call').map(r => r.traceId)).size, 2)
  assert.equal(ends[0].attributes.status, 'completed')
  assert.equal(ends[1].attributes.status, 'cancelled')
})

test('t09 routing producer events with empty ids attach to the active run span', () => {
  const { capture, rows, session, feed } = harness()
  const data = fixture('t09-routing.json')
  feed(session(data.sessionId), data.turn)
  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  assert.deepEqual(capture.ingest(data.event), { accepted: true })
  const routed = rows.at(-1)
  assert.equal(routed.traceId, run.traceId)
  assert.match(routed.spanId, /^sp_[0-9a-f]{24}$/)
  assert.notEqual(routed.spanId, run.spanId)
  assert.equal(routed.parentSpanId, run.spanId)
  assert.equal(routed.kind, 'routing.decided')
  assert.equal(routed.attributes.decisionId, 'decision-t09')
})

test('t10 memory.completed aligns to its tool.call by callId and falls back to the run span', () => {
  const { capture, rows, session, feed } = harness()
  const data = fixture('t10-memory.json')
  feed(session(data.sessionId), data.turn)
  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  const tool = rows.find(r => r.spanKind === 'tool.call' && r.kind === 'span.started')
  assert.ok(tool, 'memory recall tool.call opened a span')
  for (const event of data.events) assert.deepEqual(capture.ingest(event), { accepted: true })
  const memories = rows.filter(r => r.kind === 'memory.completed')
  assert.equal(memories.length, 2)
  assert.equal(memories[0].traceId, run.traceId)
  assert.equal(memories[0].parentSpanId, tool.spanId)
  assert.equal(memories[1].parentSpanId, run.spanId)
})

test('t08 stale running spans become incomplete and a late end reverses it', async t => {
  const db = await dbFixture(t)
  const crash = fixture('t08-crash.json')
  assert.equal(db.writeTrace([crash.start]).inserted, 1)
  assert.equal(db.traceStale(now(), 1000), 1)
  let full = detail(db, crash.traceId)
  assert.equal(full.spans[0].status, 'incomplete')
  assert.match(JSON.stringify(full.coverage), /stale/)

  assert.equal(db.writeTrace([crash.lateEnd]).inserted, 1)
  full = detail(db, crash.traceId)
  assert.equal(full.spans[0].status, 'completed')
  assert.equal(full.status, 'completed')
})

test('t13 duplicate span.ended is idempotent and a changed payload becomes coverage', async t => {
  const db = await dbFixture(t)
  const dupe = fixture('t13-dupe-end.json')
  db.writeTrace([dupe.start, dupe.end])
  const count = detail(db, dupe.traceId).events.length
  const again = db.writeTrace([dupe.end])
  assert.equal(again.inserted, 0)
  assert.equal(again.duplicate, 1)
  assert.equal(detail(db, dupe.traceId).events.length, count)
  assert.equal(detail(db, dupe.traceId).spans[0].status, 'completed')

  const mismatch = db.writeTrace([dupe.mismatch])
  assert.equal(mismatch.inserted, 0)
  assert.equal(mismatch.duplicate, 1)
  assert.match(JSON.stringify(detail(db, dupe.traceId).coverage), /duplicate-mismatch/)
  assert.equal(detail(db, dupe.traceId).spans[0].status, 'completed')
})

test('projector isolates self-parenting as unlinked and records coverage', async t => {
  const db = await dbFixture(t)
  const at = now(), traceId = newTraceId(), spanId = newSpanId()
  const event = { schemaVersion: 1, eventId: newEventId(), traceId, spanId, parentSpanId: spanId,
    sessionId: 'sess-self-parent', source: 'runtime', spanKind: 'tool.call', kind: 'span.started',
    occurredMs: at, receivedAtMs: at, attributes: {} }
  assert.equal(db.writeTrace([event]).inserted, 1)
  const full = detail(db, traceId)
  assert.equal(full.spans[0].parentSpanId, null)
  assert.match(JSON.stringify(full.coverage), /self-parent/)
})

test('projector isolates a parent chain cycle as unlinked and records coverage', async t => {
  const db = await dbFixture(t)
  const at = now(), traceId = newTraceId(), a = newSpanId(), b = newSpanId()
  const start = (spanId, parentSpanId) => ({ schemaVersion: 1, eventId: newEventId(), traceId, spanId,
    parentSpanId, sessionId: 'sess-cycle', source: 'runtime', spanKind: 'tool.call',
    kind: 'span.started', occurredMs: at, receivedAtMs: at, attributes: {} })
  assert.equal(db.writeTrace([start(a, b), start(b, a)]).inserted, 2)
  const full = detail(db, traceId)
  const spans = new Map(full.spans.map(span => [span.spanId, span]))
  assert.equal(spans.get(a).parentSpanId, b)
  assert.equal(spans.get(b).parentSpanId, null)
  assert.match(JSON.stringify(full.coverage), /parent-cycle/)
})

test('t15 review verdicts keep all four contract values and unknown is not pass', async t => {
  const db = await dbFixture(t)
  const { capture, rows, session, feed } = harness()
  const data = fixture('t15-review.json')
  feed(session(data.sessionId), data.turn)
  const run = rows.find(r => r.spanKind === 'agent.run' && r.kind === 'span.started')
  for (const event of data.events) {
    const accepted = capture.ingest({ ...event,
      attributes: { ...event.attributes, reviewOfSpanId: run.spanId } })
    assert.deepEqual(accepted, { accepted: true })
  }
  assert.equal(db.writeTrace(rows).inserted, rows.length)
  const full = detail(db, run.traceId)
  const verdicts = full.spans.filter(span => span.kind === 'review.result')
    .map(span => span.attributes.verdict).sort()
  assert.deepEqual(verdicts, ['changes_requested', 'not_reviewed', 'pass', 'unknown'])
  assert.notEqual(
    full.spans.find(span => span.attributes.verdict === 'unknown').attributes.verdict, 'pass')
})

test('ingest resolves empty producer ids, rejects denylisted fields and oversized events', () => {
  const { capture, rows, session, feed } = harness()
  feed(session('sess-producer'), [ { type: 'turn/start', data: { turn: 1 } } ])
  const run = rows.find(r => r.spanKind === 'agent.run')
  const accepted = capture.ingest({ schemaVersion: 1, traceId: '', spanId: '', sessionId: 'sess-producer',
    source: 'routing', spanKind: 'routing.decision', kind: 'span.started',
    occurredMs: now(), attributes: {} })
  assert.deepEqual(accepted, { accepted: true })
  const routed = rows.at(-1)
  assert.equal(routed.traceId, run.traceId)
  assert.match(routed.spanId, /^sp_[0-9a-f]{24}$/)
  assert.equal(routed.parentSpanId, run.spanId)

  // Contract §5 denylist: the source set must equal the frozen contract list,
  // and every key in it is exercised.
  const contractDeny = ['prompt', 'arguments', 'content', 'preview', 'message', 'messages', 'text',
    'systemprompt', 'response', 'body', 'headers', 'task', 'summary', 'apikey', 'key', 'secret',
    'token', 'command', 'commandline', 'env', 'environment']
  const deny = denyKeys()
  assert.equal(deny.length, 21)
  assert.deepEqual([...deny].sort(), [...contractDeny].sort())
  for (const key of deny) {
    const bad = validateTraceEvent({ schemaVersion: 1, eventId: newEventId(), traceId: run.traceId,
      spanId: newSpanId(), sessionId: 'sess-producer', source: 'routing',
      spanKind: 'routing.decision', kind: 'span.started', occurredMs: now(), attributes: { [key]: 'x' } })
    assert.equal(bad.ok, false, key)
    assert.equal(bad.reason, 'denylisted-field', key)
  }
  const huge = validateTraceEvent({ schemaVersion: 1, eventId: newEventId(), traceId: run.traceId,
    spanId: newSpanId(), sessionId: 'sess-producer', source: 'observability',
    spanKind: 'review.result', kind: 'review.recorded', occurredMs: now(),
    attributes: { reviewOfSpanId: newSpanId(), targetRevision: 'rev',
      verdict: 'pass', evidenceRef: 'x'.repeat(17000) } })
  assert.equal(huge.ok, false)
  assert.equal(huge.reason, 'too-large')
  const rejected = capture.ingest({ schemaVersion: 1, traceId: '', spanId: '', sessionId: 'sess-producer',
    source: 'routing', spanKind: 'routing.decision', kind: 'span.started', occurredMs: now(),
    attributes: { secret: 'x' } })
  assert.equal(rejected.accepted, false)
})

test('read API is owner-only, paginated, parameterized and sanitized', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-api-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const routes = {}, handlers = {}, services = {}, off = []
  const ctx = {
    sessions: new Map(), baseUrl: '', get: () => undefined,
    on(key, cb) { (handlers[key] ??= []).push(cb) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') off.push(dispose) },
    provide(name, value) { services[name] = value; return () => { delete services[name] } },
    inject(keys, fn) {
      if (keys.includes('webServer')) fn({
        webServer: { register(route) { routes[route.path] = route; return () => { delete routes[route.path] } } },
        effect(fn) { const dispose = fn(); if (typeof dispose === 'function') off.push(dispose) },
      })
    },
  }
  apply(ctx, { databasePath: join(dir, 'api.sqlite3'), workflowTrace: { enabled: true } })
  t.after(async () => { for (const dispose of off.reverse()) await dispose?.() })
  assert.equal(typeof services.workflowTrace?.ingest, 'function')

  const s = { header: { id: 'sess-api' }, isOwnSeq: () => true }
  let clock = now() - 10000
  for (const event of fixture('t01-root.json').events) {
    clock += 10
    for (const handler of handlers['session/event']) handler(s, { type: event.type, seq: ++clock, time: clock, data: event.data })
  }

  async function http(view, url, role = 'owner', method = 'GET') {
    let status, text
    const route = routes['/observability/' + view]
    assert.ok(route, view)
    assert.equal(route.auth, 'required')
    await route.handler({ url, method }, { writeHead(code) { status = code }, end(body) { text = body } },
      { principal: { kind: role } })
    return { status, text, body: text ? JSON.parse(text) : undefined }
  }

  assert.equal((await http('traces', '/?window=all', 'member')).status, 403)
  assert.equal((await http('traces', '/?window=all', 'owner', 'POST')).status, 405)
  assert.equal((await http('traces', '/?limit=101', 'owner')).status, 400)
  const page = await http('traces', '/?window=all')
  assert.equal(page.status, 200)
  assert.equal(page.body.traces.length, 1)
  assert.equal(page.body.traces[0].sessionId, 'sess-api')
  assert.match(page.body.traces[0].traceId, /^[0-9a-f]{32}$/)
  const traceId = page.body.traces[0].traceId
  assert.equal((await http('trace', '/?traceId=../../etc/passwd')).status, 400)
  const full = await http('trace', '/?traceId=' + traceId)
  assert.equal(full.status, 200)
  assert.equal(full.body.trace.traceId, traceId)
  assert.equal(full.body.trace.status, 'completed')
  assert.equal(full.body.spans.length, 3)

  const review = services.workflowTrace.ingest({ schemaVersion: 1, traceId: '', spanId: '',
    sessionId: 'sess-api', source: 'observability', spanKind: 'review.result', kind: 'review.recorded',
    occurredMs: now(), attributes: { reviewOfSpanId: full.body.spans[0].spanId, targetRevision: 'r1',
      verdict: 'pass', evidenceRef: '<b>ok</b>' } })
  assert.deepEqual(review, { accepted: true })
  const after = await http('trace', '/?traceId=' + traceId)
  assert.equal(after.status, 200)
  assert.equal(after.text.includes('<b>'), false)
  assert.ok(after.body.events.some(event => event.kind === 'review.recorded'))
})

test('model.call: a stream frame calibrates and a retry becomes a sibling attempt', async t => {
  const { capture, rows, session, feed } = harness()
  const s = session('sess-attempt')
  feed(s, [{ type: 'turn/start', data: { turn: 1 } }])
  capture.stream(s, { type: 'start', turn: 1, step: 1 })
  feed(s, [{ type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [] } }])
  feed(s, [{ type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [] } }])
  feed(s, [{ type: 'assistant/message', data: { turn: 1, step: 1,
    message: { role: 'assistant', content: [], source: { kind: 'model', provider: 'p', model: 'm' } },
    usage: { inputTokens: 1, outputTokens: 2 } } }])
  feed(s, [{ type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }])

  const started = rows.filter(r => r.spanKind === 'model.call' && r.kind === 'span.started')
  assert.equal(started.length, 2)
  assert.deepEqual(started.map(r => r.attempt), [1, 2])
  const ended = new Map(rows.filter(r => r.spanKind === 'model.call' && r.kind === 'span.ended')
    .map(r => [r.spanId, r.attributes]))
  assert.equal(ended.get(started[0].spanId).status, 'failed')
  assert.equal(ended.get(started[0].spanId).errorCode, 'attempt-superseded')
  assert.equal(ended.get(started[1].spanId).status, 'completed')
})

test('occurredMs is rounded to a safe integer so stored cursors stay valid', () => {
  const { capture, rows, session, feed } = harness()
  feed(session('sess-round'), [{ type: 'turn/start', data: { turn: 1 } }])
  const accepted = capture.ingest({ schemaVersion: 1, traceId: '', spanId: '', sessionId: 'sess-round',
    source: 'routing', spanKind: 'routing.decision', kind: 'span.started',
    occurredMs: now() + 0.75, attributes: {} })
  assert.deepEqual(accepted, { accepted: true })
  assert.ok(Number.isSafeInteger(rows.at(-1).occurredMs))

  const invalid = validateTraceEvent({ schemaVersion: 1, eventId: newEventId(), traceId: newTraceId(),
    spanId: newSpanId(), sessionId: 'sess-round', source: 'runtime', spanKind: 'agent.run',
    kind: 'span.started', occurredMs: Number.MAX_SAFE_INTEGER + 0.5, attributes: {} })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.reason, 'invalid-occurredMs')
})
