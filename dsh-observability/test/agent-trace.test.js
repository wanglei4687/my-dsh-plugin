import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'
import {
  AGENT_TRACE_MAX_EVENTS,
  AGENT_TRACE_MAX_ID_BYTES,
  agentTraceSettings,
  createAgentTrace,
  normalizeAgentTraceEvent,
} from '../agent-trace.js'

const NATIVE_RUN_ID = '123e4567-e89b-12d3-a456-426614174000'
const HOST_RUN_ID = '223e4567-e89b-12d3-a456-426614174001'

const event = (seq, overrides = {}) => ({
  nativeRunId: NATIVE_RUN_ID,
  seq,
  kind: 'command',
  itemId: 'item-' + seq,
  phase: 'completed',
  status: 'completed',
  ts: 1000 + seq,
  ...overrides,
})

test('agentTrace defaults off and validates configuration', () => {
  assert.deepEqual(agentTraceSettings(undefined), { enabled: false })
  assert.deepEqual(agentTraceSettings({}), { enabled: false })
  assert.deepEqual(agentTraceSettings({ enabled: true }), { enabled: true })
  for (const bad of [{ enabled: 'yes' }, { enabled: true, extra: 1 }, null, [], 'enabled']) {
    assert.throws(() => agentTraceSettings(bad), /agentTrace/)
  }
})

test('normalization rejects content and unknown fields, validates phases and bounds identifiers', () => {
  for (const key of ['text', 'content', 'command', 'path', 'args', 'arguments', 'preview', 'prompt', 'rawInput']) {
    const result = normalizeAgentTraceEvent({ ...event(1), [key]: 'CANARY_CONTENT' })
    assert.deepEqual(result, { error: 'content' }, key)
  }
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), extra: 'CANARY_EXTRA' }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), kind: 'message' }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), phase: 'progress' }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), phase: 'started' }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), status: 'declined', phase: 'started' }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), seq: -1 }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), ts: -1 }), { error: 'invalid' })
  assert.deepEqual(normalizeAgentTraceEvent({ ...event(1), nativeRunId: '../bad' }), { error: 'invalid' })

  const long = normalizeAgentTraceEvent(event(1, { itemId: 'x'.repeat(AGENT_TRACE_MAX_ID_BYTES + 10) }))
  assert.equal(long.error, undefined)
  assert.equal(Buffer.byteLength(long.event.itemId, 'utf8'), AGENT_TRACE_MAX_ID_BYTES)
  assert.equal(long.truncated, true)
  assert.deepEqual(Object.keys(long.event).sort(), ['itemId', 'kind', 'nativeRunId', 'phase', 'seq', 'status', 'ts'])
})

test('events are ordered by seq, duplicates are idempotent and content is never stored', async () => {
  const trace = createAgentTrace({ now: () => 5000 })
  assert.deepEqual(trace.record(event(3, { ts: 3 })), { accepted: true })
  assert.deepEqual(trace.record(event(1, { ts: 1 })), { accepted: true })
  assert.deepEqual(trace.record(event(2, { ts: 2 })), { accepted: true })
  assert.deepEqual(trace.record(event(2, { ts: 2 })), { accepted: true, duplicate: true })
  assert.deepEqual(trace.record({ ...event(4), command: 'CANARY_COMMAND' }), { accepted: false, reason: 'content' })

  const result = await trace.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(result.available, true)
  assert.equal(result.status, 'pending')
  assert.equal(result.runId, null)
  assert.deepEqual(result.events.map(item => item.seq), [1, 2, 3])
  assert.equal(JSON.stringify(result).includes('CANARY'), false)
  assert.equal(result.eventCount, 3)
  assert.equal(result.dropped, 0)
  assert.equal(result.truncated, 0)
})

test('per-run event bound drops excess events and records a counter', async () => {
  const trace = createAgentTrace({ now: () => 1000 })
  for (let seq = 1; seq <= AGENT_TRACE_MAX_EVENTS + 5; seq++) trace.record(event(seq))
  const result = await trace.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(result.events.length, AGENT_TRACE_MAX_EVENTS)
  assert.equal(result.eventCount, AGENT_TRACE_MAX_EVENTS)
  assert.equal(result.dropped, 5)
  assert.equal(result.more, false)
  // Producer-side overflow reporting is additive.
  assert.deepEqual(trace.recordOverflow(NATIVE_RUN_ID, 2), { accepted: true })
  const after = await trace.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(after.dropped, 7)
  assert.equal(after.truncated, 0)
})

test('events buffer before subagent/start and attach by nativeRunId to the Host run', async () => {
  const trace = createAgentTrace({ now: () => 1000 })
  trace.record(event(2))
  trace.record(event(1))
  assert.deepEqual(trace.attach({ nativeRunId: NATIVE_RUN_ID, runId: HOST_RUN_ID, sessionId: 'parent-session', provider: 'codex-native' }), { accepted: true })
  const running = await trace.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(running.status, 'running')
  assert.equal(running.runId, HOST_RUN_ID)
  assert.equal(running.sessionId, 'parent-session')
  assert.equal(running.provider, 'codex-native')
  assert.deepEqual(running.events.map(item => item.seq), [1, 2])

  // The Host runId resolves back to the same trace, never as a separate bucket.
  const byHostId = await trace.inspect({ runId: HOST_RUN_ID })
  assert.equal(byHostId.nativeRunId, NATIVE_RUN_ID)
  assert.deepEqual(byHostId.events.map(item => item.seq), [1, 2])
  trace.record(event(3))
  assert.equal((await trace.inspect({ runId: HOST_RUN_ID })).eventCount, 3)

  trace.end({ nativeRunId: NATIVE_RUN_ID, runId: HOST_RUN_ID, sessionId: 'parent-session', provider: 'codex-native' })
  const ended = await trace.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(ended.status, 'ended')
  assert.equal(typeof ended.startedAt, 'number')
  assert.equal(typeof ended.endedAt, 'number')

  // Local lifecycle entries are not correlated and unknown ids are unavailable.
  assert.deepEqual(trace.attach({ nativeRunId: 'nope', runId: 'r', sessionId: 's' }), { accepted: true })
  assert.equal((await trace.inspect({ nativeRunId: 'unknown' })).available, false)
  await assert.rejects(trace.inspect({}), /Invalid agent trace query/)
  await assert.rejects(trace.inspect({ nativeRunId: NATIVE_RUN_ID, extra: 1 }), /Invalid agent trace query/)
  await assert.rejects(trace.inspect({ nativeRunId: '../bad' }), /Invalid agent trace query/)
  await assert.rejects(trace.inspect({ nativeRunId: NATIVE_RUN_ID, limit: 0 }), /Invalid limit/)
})

test('orphan pending traces, ended traces and excess runs are bounded and swept', async () => {
  let clock = 10_000
  const trace = createAgentTrace({
    now: () => clock,
    pendingTtlMs: 1_000,
    retentionMs: 5_000,
    maxRuns: 2,
  })
  trace.record({ ...event(1), nativeRunId: 'orphan-a' })
  clock += 1_001
  trace.sweep()
  assert.equal((await trace.inspect({ nativeRunId: 'orphan-a' })).available, false)

  trace.record({ ...event(1), nativeRunId: 'ended-a' })
  trace.end({ nativeRunId: 'ended-a', runId: 'host-ended-a', sessionId: 'parent-session' })
  clock += 5_001
  trace.sweep()
  assert.equal((await trace.inspect({ nativeRunId: 'ended-a' })).available, false)

  trace.record({ ...event(1), nativeRunId: 'run-1' })
  trace.record({ ...event(1), nativeRunId: 'run-2' })
  trace.record({ ...event(1), nativeRunId: 'run-3' })
  assert.equal(trace.stats().runs, 2)
  assert.ok(trace.stats().evictedRuns >= 1)
})

function hostHarness(t, config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-trace-'))
  const effects = [], services = new Map(), routes = {}, hooks = {}, provided = []
  const ctx = {
    baseUrl: 'http://127.0.0.1',
    on(name, fn) {
      (hooks[name] ??= []).push(fn)
      return () => {
        const list = hooks[name] ?? []
        const index = list.indexOf(fn)
        if (index >= 0) list.splice(index, 1)
      }
    },
    effect(fn) {
      const off = fn()
      if (typeof off === 'function') effects.push(off)
      return off
    },
    provide(name, value) {
      provided.push(name)
      services.set(name, value)
      return () => { if (services.get(name) === value) services.delete(name) }
    },
    get(name) { return services.get(name) },
    inject(keys, fn) {
      const sub = {
        effect(f) { const off = f(); if (typeof off === 'function') effects.push(off); return off },
        sessionProjections: { onEventChanged: () => () => {} },
        tools: { register: () => () => {} },
        webServer: {
          register(route) { routes[route.path] = route; return () => { delete routes[route.path] } },
        },
      }
      fn(sub)
    },
    sessions: { get: () => undefined },
  }
  apply(ctx, {
    databasePath: join(dir, 'observability.sqlite3'),
    profile: 'agent-trace-test',
    retentionDays: 30,
    workflowTrace: { enabled: false },
    execution: { enabled: false },
    ...config,
  })
  async function unmount() {
    for (const off of effects.splice(0).reverse()) await off?.()
  }
  t.after(async () => {
    await unmount()
    rmSync(dir, { recursive: true, force: true })
  })
  function emitSubagent(type, info) {
    for (const fn of [...(hooks[type] ?? [])]) {
      assert.equal(fn(info), undefined, 'lifecycle listeners must not return promises')
    }
  }
  return { ctx, services, routes, hooks, provided, unmount, emitSubagent }
}

const infoFor = (nativeRunId, runId, overrides = {}) => ({
  id: nativeRunId,
  runId,
  parentSessionId: 'parent-session',
  provider: 'codex-native',
  local: false,
  ...overrides,
})

test('Observability provides agentTrace, attaches pending events on subagent/start and exposes an owner route', async t => {
  const h = hostHarness(t, { agentTrace: { enabled: true } })
  const service = h.ctx.get('agentTrace')
  assert.ok(service)
  assert.equal(typeof service.record, 'function')
  assert.equal(typeof service.inspect, 'function')
  assert.equal(typeof service.recordOverflow, 'function')
  assert.equal(h.hooks['subagent/start'].length, 1)
  assert.equal(h.hooks['subagent/end'].length, 1)
  assert.equal(h.routes['/observability/agent-trace']?.auth, 'required')

  // Adapter events arrive before the Host emits subagent/start.
  assert.deepEqual(service.record(event(2, { kind: 'reasoning', status: 'completed', ts: 20 })), { accepted: true })
  assert.deepEqual(service.record(event(1, { kind: 'command', ts: 10 })), { accepted: true })
  assert.deepEqual(service.record({ ...event(3), content: 'CANARY_CONTENT' }), { accepted: false, reason: 'content' })
  const pending = await service.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(pending.status, 'pending')
  assert.equal(pending.runId, null)
  assert.deepEqual(pending.events.map(item => item.seq), [1, 2])

  h.emitSubagent('subagent/start', infoFor(NATIVE_RUN_ID, HOST_RUN_ID))
  const running = await service.inspect({ nativeRunId: NATIVE_RUN_ID })
  assert.equal(running.status, 'running')
  assert.equal(running.runId, HOST_RUN_ID)
  assert.equal(running.sessionId, 'parent-session')
  assert.equal(running.provider, 'codex-native')
  assert.deepEqual(running.events.map(item => item.seq), [1, 2])
  assert.equal(JSON.stringify(running).includes('CANARY'), false)

  // Local runs are ignored by the lifecycle correlation.
  h.emitSubagent('subagent/start', infoFor('local-native', 'local-host', { local: true }))
  assert.equal((await service.inspect({ nativeRunId: 'local-native' })).available, false)

  h.emitSubagent('subagent/end', infoFor(NATIVE_RUN_ID, HOST_RUN_ID, { stopReason: 'completed' }))
  const ended = await service.inspect({ runId: HOST_RUN_ID })
  assert.equal(ended.status, 'ended')
  assert.equal(ended.nativeRunId, NATIVE_RUN_ID)
  assert.deepEqual(ended.events.map(item => item.seq), [1, 2])

  async function http(url, role = 'owner', method = 'GET') {
    const route = h.routes['/observability/agent-trace']
    let status, body
    await route.handler(
      { url, method },
      { writeHead(code) { status = code }, end(payload) { body = JSON.parse(payload) } },
      { principal: { kind: role } },
    )
    return { status, body }
  }
  const owner = await http(`/?nativeRunId=${NATIVE_RUN_ID}`)
  assert.equal(owner.status, 200)
  assert.equal(owner.body.available, true)
  assert.deepEqual(owner.body.events.map(item => item.seq), [1, 2])
  const byHost = await http(`/?runId=${HOST_RUN_ID}`)
  assert.equal(byHost.status, 200)
  assert.equal(byHost.body.nativeRunId, NATIVE_RUN_ID)
  assert.equal((await http(`/?nativeRunId=${NATIVE_RUN_ID}`, 'user')).status, 403)
  assert.equal((await http(`/?nativeRunId=${NATIVE_RUN_ID}`, 'owner', 'POST')).status, 405)
  assert.equal((await http('/?missing=1')).status, 400)
  assert.equal((await http('/?nativeRunId=unknown-run')).status, 404)

  await h.unmount()
  assert.equal(h.ctx.get('agentTrace'), undefined)
})

test('agentTrace off provides no service, listeners or route', async t => {
  const h = hostHarness(t, {})
  assert.equal(h.ctx.get('agentTrace'), undefined)
  assert.equal(h.hooks['subagent/start'], undefined)
  assert.equal(h.hooks['subagent/end'], undefined)
  assert.equal(h.routes['/observability/agent-trace'], undefined)
  assert.ok(!h.provided.includes('agentTrace'))
})

test('attachment ignores non-external or malformed lifecycle info without throwing', async t => {
  const h = hostHarness(t, { agentTrace: { enabled: true } })
  h.emitSubagent('subagent/start', { id: 'not-external', runId: 'r', parentSessionId: 's', provider: 'p', local: true })
  h.emitSubagent('subagent/start', null)
  h.emitSubagent('subagent/start', { local: false })
  h.emitSubagent('subagent/end', { id: 'x', runId: 'y', parentSessionId: 'z', provider: 'p' })
  assert.equal((await h.ctx.get('agentTrace').inspect({ nativeRunId: 'x' })).available, false)
  await h.unmount()
})
