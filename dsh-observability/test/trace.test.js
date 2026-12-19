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
  // t01 carries an unconfirmed assistant/attempt before its successful message.
  // Each owned durable settlement is its own model span: 1 incomplete attempt
  // plus 1 completed message, alongside the run and tool spans.
  assert.equal(page.traces[0].spanCount, 4)
  const full = detail(db, run.traceId)
  assert.equal(full.spans.length, 4)
  assert.deepEqual(full.spans.filter(span => span.kind === 'model.call').map(span => span.status).sort(),
    ['completed', 'incomplete'])
  assert.equal(full.spans.filter(span => span.status === 'completed').length, 3)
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
  assert.equal(full.body.spans.length, 4)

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

test('model.call: durable attempts own sibling spans and a stream start supplies live timing only', async t => {
  const { capture, rows, session, feed } = harness()
  const s = session('sess-attempt')
  feed(s, [{ type: 'turn/start', data: { turn: 1 } }])
  // RC3 publishes {agent,frame}; a start is live evidence and opens no span.
  capture.stream({ agent: { session: s }, frame: { type: 'start', attemptId: 1, revision: 1,
    turn: 1, step: 1 } })
  assert.equal(rows.filter(r => r.spanKind === 'model.call').length, 0)
  feed(s, [{ type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [] } }])
  feed(s, [{ type: 'assistant/attempt', data: { turn: 1, step: 1, stream: [] } }])
  feed(s, [{ type: 'assistant/message', data: { turn: 1, step: 1,
    message: { role: 'assistant', content: [], source: { kind: 'model', provider: 'p', model: 'm' } },
    usage: { inputTokens: 1, outputTokens: 2 } } }])
  feed(s, [{ type: 'step/end', data: { turn: 1, step: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }])

  const started = rows.filter(r => r.spanKind === 'model.call' && r.kind === 'span.started')
  // Two unconfirmed attempts remain incomplete; each becomes its own span
  // instead of being merged by turn/step or failed with attempt-superseded.
  // Only the successful message has a confirmed model.completed outcome.
  assert.equal(started.length, 3)
  assert.deepEqual(started.map(r => r.attempt), [1, 2, 3])
  const ended = new Map(rows.filter(r => r.spanKind === 'model.call' && r.kind === 'span.ended')
    .map(r => [r.spanId, r.attributes]))
  assert.deepEqual(started.map(r => ended.get(r.spanId).status),
    ['incomplete', 'incomplete', 'completed'])
  assert.equal(ended.get(started[0].spanId).errorCode, undefined)
  assert.equal(ended.get(started[1].spanId).errorCode, undefined)
  const completed = rows.filter(r => r.kind === 'model.completed')
  assert.equal(completed.length, 1)
  assert.equal(completed[0].attributes.outcome, 'completed')
  assert.equal(completed[0].spanId, started[2].spanId)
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

const tracePrivate = 'CANARY-TRACE-PRIVATE-9f3c'

function versionedSession(id, version = 4) {
  return { header: { id, version }, isOwnSeq: () => true }
}
function modelMessage(turn, step, time, extra = {}) {
  return {
    turn, step,
    message: { role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'fixture' },
      content: [{ type: 'text', text: tracePrivate }] },
    stream: [{ type: 'chunk', time, chunk: { type: 'text-delta', text: tracePrivate } },
      { type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'stop' } } }],
    ...extra,
  }
}
function modelFailureAttempt(turn, step, time, details = {}) {
  return {
    turn, step,
    stream: [{ type: 'chunk', time, chunk: { type: 'finish',
      reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: tracePrivate, ...details } } } }],
  }
}
function modelAbortedAttempt(turn, step) {
  return { turn, step, stream: [{ chunk: { type: 'finish', reason: { kind: 'aborted' } } }] }
}
function modelInterruptedMessage(turn, step, time) {
  return modelMessage(turn, step, time, { interrupted: true, stream: [
    { type: 'chunk', time, chunk: { type: 'text-delta', text: tracePrivate } },
    { type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'aborted' } } }] })
}

function traceMatrix(capture, id, variant) {
  const s = versionedSession(id, 4)
  let seq = 0
  let time = Date.now() - 60000
  const emit = (type, data, explicitTime) => {
    seq += 1
    if (explicitTime != null) time = explicitTime
    else time += 10
    capture.sessionEvent(s, { seq, time, type, data })
    return seq
  }
  const startStep = step => emit('step/start', { turn: 1, step })
  const endStep = step => emit('step/end', { turn: 1, step })
  emit('turn/start', { turn: 1 })
  emit('request/context', { provider: 'mock', model: 'fixture' })
  const failures = (step, count) => { for (let i = 0; i < count; i++) emit('assistant/attempt', modelFailureAttempt(1, step, time + 10)) }
  if (variant === 'separate') {
    for (let step = 1; step <= 9; step++) {
      startStep(step)
      emit('assistant/message', modelMessage(1, step, time + 10,
        { usage: { inputTokens: 10, outputTokens: 2 } }))
      endStep(step)
    }
    for (let step = 10; step <= 20; step++) {
      startStep(step)
      failures(step, 1)
      endStep(step)
    }
  } else if (variant === 'same' || variant === 'extended') {
    for (let step = 1; step <= 9; step++) {
      startStep(step)
      failures(step, step <= 2 ? 2 : 1)
      emit('assistant/message', modelMessage(1, step, time + 10,
        { usage: { inputTokens: 10, outputTokens: 2 } }))
      endStep(step)
    }
    if (variant === 'extended') {
      startStep(10)
      emit('assistant/message', modelInterruptedMessage(1, 10, time + 10))
      endStep(10)
      startStep(11)
      emit('assistant/attempt', modelAbortedAttempt(1, 11))
      endStep(11)
      startStep(12)
      emit('assistant/attempt', { turn: 1, step: 12, stream: [] })
      endStep(12)
    }
  } else if (variant === 'single') {
    startStep(1)
    failures(1, 1)
    emit('assistant/message', modelMessage(1, 1, time + 10))
    endStep(1)
  } else if (variant === 'abort') {
    startStep(1)
    emit('assistant/message', modelInterruptedMessage(1, 1, time + 10))
    endStep(1)
  } else if (variant === 'unconfirmed') {
    startStep(1)
    emit('assistant/attempt', { turn: 1, step: 1, stream: [] })
    endStep(1)
  }
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return s
}
function countBy(values) {
  const out = {}
  for (const value of values) out[value] = (out[value] ?? 0) + 1
  return out
}

test('RC3 {agent,frame} stream starts provide live timing only and durable attempts own spans', async t => {
  const rows = []
  const capture = createTraceCapture(row => rows.push(row), {})
  const s = versionedSession('sess-rc3', 4)
  const agent = { session: s }
  let seq = 0
  const base = Date.now()
  const feed = (type, data, time) => {
    seq += 1
    capture.sessionEvent(s, { seq, time, type, data })
  }
  feed('turn/start', { turn: 1 }, base - 100)
  feed('request/context', { provider: 'mock', model: 'fixture' }, base - 90)
  feed('step/start', { turn: 1, step: 1 }, base - 80)

  // Malformed/foreign frames are safe and a start/chunk/end never creates a span.
  const before = Date.now()
  capture.stream({ agent, frame: { type: 'start', attemptId: 1, revision: 1, turn: 1, step: 1 } })
  const after = Date.now()
  capture.stream(undefined)
  capture.stream(null)
  capture.stream({})
  capture.stream({ agent, frame: { type: 'chunk', attemptId: 1, revision: 1, index: 0, time: base,
    chunk: { type: 'text-delta', text: tracePrivate } } })
  capture.stream({ agent: {}, frame: { type: 'start', attemptId: 2, revision: 1, turn: 1, step: 1 } })
  capture.stream({ agent, frame: { type: 'start', turn: 1, step: 1 } })
  capture.stream({ agent, frame: { type: 'end', attemptId: 'missing', revision: 1, index: 0,
    outcome: { kind: 'abandoned' } } })
  assert.equal(rows.filter(r => r.spanKind === 'model.call').length, 0)

  // Durable settlement precedes the stream end and is classified independently;
  // a retry inside the same step has its own live attempt and durable sequence.
  feed('assistant/attempt', modelFailureAttempt(1, 1, base + 100), base + 100)
  const retryBefore = Date.now()
  capture.stream({ agent, frame: { type: 'start', attemptId: 2, revision: 2, turn: 1, step: 1 } })
  const retryAfter = Date.now()
  feed('assistant/message', modelMessage(1, 1, base + 200), base + 200)
  capture.stream({ agent, frame: { type: 'end', attemptId: 1, revision: 1, index: 1,
    outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 4 } } })
  capture.stream({ agent, frame: { type: 'end', attemptId: 2, revision: 2, index: 1,
    outcome: { kind: 'committed', eventType: 'assistant/message', seq: 5 } } })
  feed('step/end', { turn: 1, step: 1 }, base + 210)
  feed('turn/end', { turn: 1, reason: { kind: 'completed' } }, base + 220)

  const started = rows.filter(r => r.spanKind === 'model.call' && r.kind === 'span.started')
  const ended = new Map(rows.filter(r => r.spanKind === 'model.call' && r.kind === 'span.ended')
    .map(r => [r.spanId, r.attributes]))
  const completed = rows.filter(r => r.kind === 'model.completed')
  assert.equal(started.length, 2)
  assert.deepEqual(started.map(r => ended.get(r.spanId).status), ['failed', 'completed'])
  assert.deepEqual(completed.map(r => r.attributes.outcome), ['error', 'completed'])
  assert.equal(completed[0].attributes.failureCode, 'RATE_LIMIT')
  assert.equal(completed[0].attributes.invocationId, '4')
  assert.equal(completed[1].attributes.invocationId, '5')
  assert.equal(completed[0].spanId, started[0].spanId)
  assert.equal(completed[1].spanId, started[1].spanId)
  // Live timing is attached only after the durable settlement exists; it must
  // not manufacture a span before that point, and a late end cannot replace it.
  assert.ok(started[0].occurredMs >= before && started[0].occurredMs <= after)
  assert.ok(started[1].occurredMs >= retryBefore && started[1].occurredMs <= retryAfter)
  assert.deepEqual(started.map(r => r.attempt), [1, 2])
  assert.ok(rows.some(r => r.kind === 'model.requested' && r.spanId === started[0].spanId))
  assert.equal(JSON.stringify(rows).includes(tracePrivate), false)
  assert.deepEqual(countBy(rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call').map(r => r.attempt)), { 1: 1, 2: 1 })
})

test('model attempt matrix reconciles statuses and outcomes for all six fixtures', () => {
  const cases = {
    separate: { spans: { completed: 9, failed: 11 }, outcomes: { completed: 9, error: 11 }, confirmed: 20, total: 20 },
    same: { spans: { completed: 9, failed: 11 }, outcomes: { completed: 9, error: 11 }, confirmed: 20, total: 20 },
    extended: { spans: { completed: 9, failed: 11, cancelled: 2, incomplete: 1 },
      outcomes: { completed: 9, error: 11, aborted: 2 }, confirmed: 22, total: 23 },
    single: { spans: { completed: 1, failed: 1 }, outcomes: { completed: 1, error: 1 }, confirmed: 2, total: 2 },
    abort: { spans: { cancelled: 1 }, outcomes: { aborted: 1 }, confirmed: 1, total: 1 },
    unconfirmed: { spans: { incomplete: 1 }, outcomes: {}, confirmed: 0, total: 1 },
  }
  for (const [variant, expected] of Object.entries(cases)) {
    const rows = []
    const capture = createTraceCapture(row => rows.push(row), {})
    traceMatrix(capture, 'sess-' + variant, variant)
    const started = rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call')
    const ended = rows.filter(r => r.kind === 'span.ended' && r.spanKind === 'model.call')
    const completed = rows.filter(r => r.kind === 'model.completed')
    assert.equal(started.length, expected.total, variant)
    assert.equal(ended.length, expected.total, variant)
    assert.equal(new Set(started.map(r => r.spanId)).size, expected.total, variant)
    assert.deepEqual(countBy(ended.map(r => r.attributes.status)), expected.spans, variant)
    assert.equal(completed.length, expected.confirmed, variant)
    assert.deepEqual(countBy(completed.map(r => r.attributes.outcome)), expected.outcomes, variant)
    for (const span of started) {
      const endings = ended.filter(r => r.spanId === span.spanId)
      const outcomes = completed.filter(r => r.spanId === span.spanId)
      assert.equal(endings.length, 1, variant)
      assert.ok(outcomes.length === 1 || outcomes.length === 0, variant)
      if (outcomes.length) assert.match(outcomes[0].attributes.invocationId, /^\d+$/)
    }
    assert.equal(JSON.stringify(rows).includes(tracePrivate), false, variant)
  }
})

test('model settlement identity uses dynamic version and owned sequence without a monotonic drop', () => {
  const rows = []
  const capture = createTraceCapture(row => rows.push(row), {})
  const s = versionedSession('sess-identity', 4)
  let seq = 0
  let time = Date.now() - 30000
  const emit = (type, data, at = ++time) => capture.sessionEvent(s, { seq: ++seq, time: at, type, data })
  emit('turn/start', { turn: 1 })
  emit('step/start', { turn: 1, step: 1 })
  seq += 5
  emit('assistant/message', modelMessage(1, 1, time + 10))
  const firstSeq = seq
  // Exact duplicate notification keeps one model span and one outcome.
  capture.sessionEvent(s, { seq: firstSeq, time, type: 'assistant/message',
    data: modelMessage(1, 1, time + 10) })
  assert.equal(rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call').length, 1)

  // A distinct lower (late/out-of-order) sequence is its own settlement.
  const lowerSeq = firstSeq - 1
  capture.sessionEvent(s, { seq: lowerSeq, time: time + 5, type: 'assistant/attempt',
    data: modelFailureAttempt(1, 1, time + 5) })
  assert.equal(rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call').length, 2)
  assert.deepEqual(countBy(rows.filter(r => r.kind === 'model.completed').map(r => r.attributes.outcome)),
    { completed: 1, error: 1 })

  // A session-version change recycles the sequence namespace.
  s.header.version = 5
  const versionedSeq = lowerSeq
  capture.sessionEvent(s, { seq: versionedSeq, time: time + 20, type: 'assistant/message',
    data: modelMessage(1, 1, time + 20) })
  assert.equal(rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call').length, 3)
  capture.sessionEvent(s, { seq: versionedSeq, time: time + 20, type: 'assistant/message',
    data: modelMessage(1, 1, time + 20) })
  assert.equal(rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call').length, 3)

  // Inherited / non-owned sequences never create durable model evidence.
  const inherited = { header: { id: 'sess-identity', version: 5 }, isOwnSeq: () => false }
  capture.sessionEvent(inherited, { seq: 99, time: time + 30, type: 'assistant/message',
    data: modelMessage(1, 1, time + 30) })
  assert.equal(rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call').length, 3)
})

test('model attempt ambiguity is explicit and late stream ends cannot clear a newer attempt', t => {
  const rows = []
  const capture = createTraceCapture(row => rows.push(row), {})
  const s = versionedSession('sess-ambiguous', 4)
  const agent = { session: s }
  let seq = 0
  const base = Date.now()
  const feed = (type, data, time) => capture.sessionEvent(s, { seq: ++seq, time, type, data })
  feed('turn/start', { turn: 1 }, base - 100)
  feed('request/context', { provider: 'mock', model: 'fixture' }, base - 90)
  feed('step/start', { turn: 1, step: 1 }, base - 80)
  capture.stream({ agent, frame: { type: 'start', attemptId: 10, revision: 1, turn: 1, step: 1 } })
  capture.stream({ agent, frame: { type: 'start', attemptId: 11, revision: 2, turn: 1, step: 1 } })
  feed('assistant/message', modelMessage(1, 1, base + 100), base + 100)
  const started = rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call')
  assert.equal(started.length, 1)
  assert.equal(started[0].occurredMs, base + 100, 'ambiguous live timing is not guessed')
  const coverage = rows.find(r => r.kind === 'trace.coverage' && r.attributes.reasonCode === 'model-live-ambiguous')
  assert.ok(coverage, 'ambiguous live correlation is explicit')
  assert.equal(coverage.attributes.state, 'degraded')

  // End frames identify their own attempt and never clear a different newer one.
  const lateRows = []
  const lateCapture = createTraceCapture(row => lateRows.push(row), {})
  const lateSession = versionedSession('sess-late-end', 4)
  const lateAgent = { session: lateSession }
  const clock = { now: 5000 }
  t.mock.method(Date, 'now', () => clock.now)
  t.after(() => t.mock.restoreAll())
  const lateFeed = (type, data, time) => lateCapture.sessionEvent(lateSession, { seq: ++seq, time, type, data })
  lateFeed('turn/start', { turn: 1 }, 5001)
  lateFeed('step/start', { turn: 1, step: 1 }, 5002)
  lateCapture.stream({ agent: lateAgent, frame: { type: 'start', attemptId: 20, revision: 1, turn: 1, step: 1 } })
  clock.now = 5100
  lateCapture.stream({ agent: lateAgent, frame: { type: 'start', attemptId: 21, revision: 2, turn: 1, step: 1 } })
  clock.now = 5200
  lateCapture.stream({ agent: lateAgent, frame: { type: 'end', attemptId: 20, revision: 1, index: 0,
    outcome: { kind: 'abandoned' } } })
  lateFeed('assistant/message', modelMessage(1, 1, 5300), 5300)
  const lateStarted = lateRows.find(r => r.kind === 'span.started' && r.spanKind === 'model.call')
  assert.equal(lateStarted.occurredMs, 5100)

  // Two unrelated children may reuse the same turn/step/sequence namespace.
  const childRows = []
  const childCapture = createTraceCapture(row => childRows.push(row), {})
  const parent = versionedSession('sess-parent', 4)
  childCapture.sessionEvent(parent, { seq: 1, time: 6000, type: 'turn/start', data: { turn: 1 } })
  for (const id of ['sess-parent', 'sess-child']) {
    const child = versionedSession(id, 4)
    childCapture.sessionEvent(child, { seq: 1, time: 6001, type: 'turn/start', data: { turn: 1 } })
    childCapture.sessionEvent(child, { seq: 2, time: 6010, type: 'assistant/message',
      data: modelMessage(1, 1, 6010) })
  }
  assert.equal(childRows.filter(r => r.kind === 'model.completed').length, 2)
  assert.equal(new Set(childRows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call')
    .map(r => r.sessionId)).size, 2)
})

test('historical stored trace rows stay readable with v1/v2 schemas', async t => {
  const db = await dbFixture(t)
  const traceId = newTraceId(), spanId = newSpanId(), at = now()
  const row = (kind, schemaVersion, attributes, eventId = newEventId()) => ({
    schemaVersion, eventId, traceId, spanId, sessionId: 'historical', source: 'runtime',
    spanKind: 'model.call', kind, occurredMs: at, attributes,
  })
  const rows = [
    row('span.started', 1, {}),
    row('model.completed', 1, { invocationId: '17', executedModel: 'mock/fixture', outcome: 'error',
      failureCode: 'RATE_LIMIT', usage: { inputTokens: 3 }, verified: undefined }),
    row('span.ended', 1, { status: 'failed', errorCode: 'RATE_LIMIT' }),
  ]
  assert.equal(db.writeTrace(rows).inserted, 3)
  const full = detail(db, traceId)
  assert.equal(full.spans.length, 1)
  assert.equal(full.spans[0].status, 'failed')
  assert.equal(full.spans[0].kind, 'model.call')
  assert.equal(full.events.filter(e => e.kind === 'model.completed')[0].attributes.failureCode, 'RATE_LIMIT')
})

test('Trace disabled registration creates no trace spans or workflowTrace service', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-trace-disabled-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const handlers = {}, services = {}, off = []
  const ctx = {
    sessions: new Map(), baseUrl: '', get: () => undefined,
    on(key, cb) { (handlers[key] ??= []).push(cb) },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') off.push(dispose) },
    provide(name, value) { services[name] = value; return () => { delete services[name] } },
    inject() {},
  }
  const databasePath = join(dir, 'disabled.sqlite3')
  apply(ctx, { databasePath, workflowTrace: { enabled: false } })
  assert.equal(services.workflowTrace, undefined)
  assert.equal(handlers['agent/assistant-stream']?.length, 1)
  const s = versionedSession('sess-disabled', 4)
  let seq = 0, time = Date.now() - 1000
  const emit = (type, data) => {
    const event = { seq: ++seq, time: time += 10, type, data }
    for (const handler of handlers['session/event'] ?? []) handler(s, event)
  }
  emit('turn/start', { turn: 1 })
  emit('step/start', { turn: 1, step: 1 })
  emit('assistant/message', modelMessage(1, 1, time + 10))
  emit('step/end', { turn: 1, step: 1 })
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
  for (const dispose of off.reverse()) await dispose?.()
  const db = openDatabase({ databasePath, profile: 'desktop', retentionDays: 30, pricing: [],
    trace: { retentionDays: 30, budgetMiB: 256, staleSpanGraceMs: 1000 } }, 'read-disabled')
  t.after(() => db.close())
  const page = db.query({ view: 'traces', from: 0, to: Date.now() + 60000, limit: 100 })
  assert.equal(page.traces.length, 0)
})

test('RC3 monotonic frame revision keeps abandoned attempt cleanup stable for a retry', t => {
  const rows = []
  const capture = createTraceCapture(row => rows.push(row), {})
  const s = versionedSession('sess-revision', 4)
  const agent = { session: s }
  const clock = { now: 5000 }
  t.mock.method(Date, 'now', () => clock.now)
  t.after(() => t.mock.restoreAll())
  let seq = 0
  const feed = (type, data, time) => capture.sessionEvent(s, { seq: ++seq, time, type, data })
  feed('turn/start', { turn: 1 }, 5001)
  feed('request/context', { provider: 'mock', model: 'fixture' }, 5002)
  feed('step/start', { turn: 1, step: 1 }, 5003)
  clock.now = 5100
  capture.stream({ agent, frame: { type: 'start', attemptId: 'A', revision: 1, turn: 1, step: 1 } })
  // Revision advances per frame, not per attempt; A was abandoned with no durable event.
  clock.now = 5150
  capture.stream({ agent, frame: { type: 'end', attemptId: 'A', revision: 3, index: 0,
    outcome: { kind: 'abandoned' } } })
  clock.now = 5200
  capture.stream({ agent, frame: { type: 'start', attemptId: 'B', revision: 4, turn: 1, step: 1 } })
  feed('assistant/message', modelMessage(1, 1, 5300), 5300)
  feed('step/end', { turn: 1, step: 1 }, 5301)
  feed('turn/end', { turn: 1, reason: { kind: 'completed' } }, 5302)

  const started = rows.filter(r => r.kind === 'span.started' && r.spanKind === 'model.call')
  assert.equal(started.length, 1)
  assert.equal(started[0].occurredMs, 5200, 'B keeps its own start, not A or durable time')
  const ended = rows.find(r => r.kind === 'span.ended' && r.spanId === started[0].spanId)
  assert.equal(ended.attributes.durationMs, 100)
  assert.equal(ended.attributes.status, 'completed')
  assert.equal(rows.filter(r => r.kind === 'model.completed').length, 1)
  assert.equal(rows.filter(r => r.kind === 'trace.coverage' &&
    r.attributes.reasonCode === 'model-live-ambiguous').length, 0)
})
