import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { apply } from '../index.js'
import { openDatabase } from '../database.js'
import { executionSettings } from '../execution.js'
import { createWriter } from '../writer.js'
import { agentExecutionSettings, createAgentExecutionEvidence, mergeAgentExecution } from '../agent-execution.js'

function hostHarness(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-exec-'))
  const effects = [], services = new Map(), routes = {}, hooks = {}, providedNames = []
  options.beforeApply?.(services)
  const ctx = {
    baseUrl: 'http://127.0.0.1',
    on(name, fn) { (hooks[name] ??= []).push(fn) },
    effect(fn) { const off = fn(); if (typeof off === 'function') effects.push(off) },
    provide(name, value) {
      providedNames.push(name)
      services.set(name, value)
      return () => { if (services.get(name) === value) services.delete(name) }
    },
    get(name) { return services.get(name) },
    inject(keys, fn) {
      const sub = {
        effect(f) { const off = f(); if (typeof off === 'function') effects.push(off) },
        sessionProjections: { onEventChanged: () => () => {} },
        webServer: { register: route => { routes[route.path] = route; return () => { delete routes[route.path] } } },
      }
      fn(sub)
    },
    sessions: { get: () => undefined },
  }
  const databasePath = options.databasePath ?? join(dir, 'observability.sqlite3')
  const config = { databasePath, profile: 'agent-test', retentionDays: 30, ...options.config }
  apply(ctx, config)
  t.after(() => {
    for (const off of [...effects].reverse()) { try { off() } catch {} }
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    ctx, services, routes, hooks, effects, databasePath, dir, providedNames,
    service: () => ctx.get('agentExecutionEvidence'),
    async unmount() {
      for (const off of effects.splice(0).reverse()) await off?.()
    },
  }
}

const runSessionKey = runId => 'agx_' + createHash('sha256').update(runId).digest('hex').slice(0, 40)

function source(kind, attemptId, providerId = 'codex') {
  return { kind, providerId, attemptId }
}

function usageSource(kind, attemptId, inputTokens, outputTokens, cachedTokens = null) {
  return { source: source(kind, attemptId), inputTokens, outputTokens, cachedTokens }
}

function costSource(kind, attemptId, currency, amount) {
  return { source: source(kind, attemptId), currency, amount }
}

test('agentExecution defaults off and validates config and unknown fields before touching disk', t => {
  assert.deepEqual(agentExecutionSettings(undefined), { enabled: false })
  assert.deepEqual(agentExecutionSettings({}), { enabled: false })
  assert.deepEqual(agentExecutionSettings({ enabled: false }), { enabled: false })
  for (const bad of [{ enabled: 'true' }, { enabled: 1 }, { extra: true }, [], 'enabled']) {
    assert.throws(() => agentExecutionSettings(bad))
  }

  const defaultOff = hostHarness(t, { config: { workflowTrace: { enabled: false } } })
  assert.equal(defaultOff.service(), undefined)
  assert.equal(defaultOff.ctx.get('agentExecution'), undefined)
  assert.ok(!defaultOff.providedNames.includes('agentExecutionEvidence'))
  assert.equal(defaultOff.routes['/observability/agent-executions'], undefined)

  const explicitOff = hostHarness(t, { config: { agentExecution: { enabled: false }, workflowTrace: { enabled: false } } })
  assert.equal(explicitOff.service(), undefined)

  const dir = mkdtempSync(join(tmpdir(), 'agent-exec-invalid-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const bad of [{ enabled: 'yes' }, { enabled: true, unknown: 1 }, null]) {
    const dbPath = join(dir, 'bad-' + (bad === null ? 'null' : Object.keys(bad).join('-')) + '.sqlite3')
    assert.throws(() => apply(hostHarnessContext(), { databasePath: dbPath, agentExecution: bad }), /agentExecution/)
    assert.equal(existsSync(dbPath), false)
  }

  function hostHarnessContext() {
    return {
      baseUrl: '', effect: () => {}, on: () => {}, provide: () => {}, inject: () => {}, sessions: { get: () => undefined },
    }
  }
})

test('legacy configuration and pre-existing databases load unchanged', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-exec-legacy-'))
  const dbPath = join(dir, 'legacy.sqlite3')
  const store = openDatabase({ databasePath: dbPath, profile: 'agent-test', retentionDays: 30, pricing: [] }, 'seed')
  store.close()
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const legacy = hostHarness(t, {
    databasePath: dbPath,
    config: {
      execution: { enabled: false },
      workflowTrace: { enabled: false, exportEnabled: false, capture: { rawPrompts: false } },
    },
  })
  assert.equal(legacy.service(), undefined)
  await legacy.unmount()

  const upgraded = hostHarness(t, {
    databasePath: dbPath,
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
  })
  assert.ok(upgraded.service())
  assert.deepEqual(await upgraded.service().inspect({ runId: 'missing' }), [])
})

test('service loads independently of workflowTrace and execution switches, persists across unload/reload', async t => {
  const first = hostHarness(t, {
    config: {
      agentExecution: { enabled: true },
      workflowTrace: { enabled: false },
      execution: { enabled: false },
    },
  })
  const service = first.service()
  const t0 = Date.now() - 60000
  assert.ok(service)
  assert.deepEqual(await service.record({ runId: 'persisted-run', startedMs: t0, status: 'running' }), { accepted: true })
  assert.deepEqual(await service.record({ runId: 'persisted-run', endedMs: t0 + 750, status: 'completed' }), { accepted: true })
  const before = await service.inspect({ runId: 'persisted-run' })
  assert.equal(before.length, 1)
  assert.equal(before[0].latencyMs, 750)
  assert.equal(first.service(), service)

  await first.unmount()
  assert.equal(first.service(), undefined)
  const afterClose = await service.record({ runId: 'after-unmount', status: 'completed' })
  assert.equal(afterClose.accepted, false)

  const second = hostHarness(t, {
    databasePath: first.databasePath,
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
  })
  const reloaded = second.service()
  assert.ok(reloaded)
  const afterReload = await reloaded.inspect({ runId: 'persisted-run' })
  assert.equal(afterReload.length, 1)
  assert.equal(afterReload[0].status, 'completed')
  assert.equal(afterReload[0].latencyMs, 750)
  await reloaded.record({ runId: 'persisted-run', usage: {
    coverage: 'full', sources: [usageSource('child-model-attempt', 'a1', 30, 10, 5)],
  } })
  const updated = await reloaded.inspect({ runId: 'persisted-run' })
  assert.equal(updated[0].status, 'completed')
  assert.equal(updated[0].usageTotals[0].inputTokens, 30)
})

test('real writer writes and upserts one span per run queryable by runId, recommendationId and parent sessionId', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  const baseMs = Date.now() - 60000
  await svc.record({
    runId: 'run-a', nativeRunId: 'native-a', sessionId: 'parent-dsh-1', externalSessionId: 'ext-sess-1',
    recommendationId: 'rec-1', requestedAgent: 'native-dsh', requestedModel: 'deepseek/a',
    recommendedAgent: 'codex', recommendedModel: 'gpt-x', actualAgent: 'codex', runtime: 'codex-acp', actualModel: 'gpt-x',
    producer: 'codex-adapter', startedMs: baseMs, status: 'running', reworkCount: 0,
  })
  await svc.record({
    runId: 'run-b', recommendationId: 'rec-1', sessionId: 'parent-dsh-1', startedMs: baseMs + 1000, status: 'failed',
    endedMs: baseMs + 1800, errorCategory: 'transport', stopReason: 'error',
  })
  await svc.record({
    runId: 'run-a', endedMs: baseMs + 2500, status: 'completed', stopReason: 'completed',
    reviewOutcome: 'accepted', reworkCount: 1,
  })

  const byRun = await svc.inspect({ runId: 'run-a' })
  assert.equal(byRun.length, 1)
  const row = byRun[0]
  assert.equal(row.nativeRunId, 'native-a')
  assert.equal(row.requestedAgent, 'native-dsh')
  assert.equal(row.requestedModel, 'deepseek/a')
  assert.equal(row.recommendedAgent, 'codex')
  assert.equal(row.recommendedModel, 'gpt-x')
  assert.equal(row.actualAgent, 'codex')
  assert.equal(row.runtime, 'codex-acp')
  assert.equal(row.actualModel, 'gpt-x')
  assert.equal(row.sessionId, 'parent-dsh-1')
  assert.equal(row.externalSessionId, 'ext-sess-1')
  assert.equal(row.recommendationId, 'rec-1')
  assert.equal(row.startedMs, baseMs)
  assert.equal(row.endedMs, baseMs + 2500)
  assert.equal(row.latencyMs, 2500)
  assert.equal(row.status, 'completed')
  assert.equal(row.reviewOutcome, 'accepted')
  assert.equal(row.reworkCount, 1)
  assert.equal(row.usage, null)

  assert.deepEqual((await svc.inspect({ recommendationId: 'rec-1' })).map(r => r.runId).sort(), ['run-a', 'run-b'])
  assert.deepEqual((await svc.inspect({ sessionId: 'parent-dsh-1', limit: 1 })).length, 1)
  assert.deepEqual(await svc.inspect({ runId: 'run-a', recommendationId: 'rec-other' }), [])
  assert.deepEqual(await svc.inspect({ recommendationId: 'rec-unknown' }), [])
  await assert.rejects(() => svc.inspect({}), /Invalid/)
  await assert.rejects(() => svc.inspect({ runId: '../escape' }), /Invalid/)
  await assert.rejects(() => svc.inspect({ runId: 'run-a', unknown: 1 }), /Invalid/)
  await assert.rejects(() => svc.inspect({ runId: 'run-a', limit: 0 }), /Invalid/)

  // Existing timeline view also reads the upserted span with computed duration.
  const timeline = h.routes['/observability/timeline']
  assert.ok(timeline)

  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    const counts = db.prepare(`SELECT
      (SELECT count(*) FROM spans WHERE kind='agent-execution') AS spans,
      (SELECT count(*) FROM events) AS events,
      (SELECT count(*) FROM trace_events) AS traceEvents,
      (SELECT count(*) FROM trace_spans) AS traceSpans`).get()
    assert.equal(counts.spans, 2)
    assert.equal(counts.events, 3)
    assert.equal(counts.traceEvents, 0)
    assert.equal(counts.traceSpans, 0)
  } finally {
    db.close()
  }
})

test('recommendation metadata never creates execution success facts', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  assert.deepEqual(await svc.record({
    runId: 'rec-only', recommendationId: 'rec-7', requestedAgent: 'native-dsh', requestedModel: 'm0',
    recommendedAgent: 'kimi', recommendedModel: 'm1', endedMs: undefined,
  }), { accepted: true })
  const [row] = await svc.inspect({ recommendationId: 'rec-7' })
  assert.equal(row.status, 'unknown')
  assert.equal(row.executionObserved, false)
  assert.equal(row.startedMs, null)
  assert.equal(row.endedMs, null)
  assert.equal(row.latencyMs, null)
  assert.equal(row.actualAgent, null)
  assert.equal(row.actualModel, null)
  assert.equal(row.nativeRunId, null)
  assert.equal(row.reworkCount, null)
  assert.equal(row.usageTotals.length, 0)
  assert.equal(row.costTotals.length, 0)
  assert.equal('start' in row, false)
  assert.equal('end' in row, false)

  await svc.record({ runId: 'rec-only', recommendationId: 'rec-7', startedMs: Date.now() - 5000, status: 'running' })
  const [started] = await svc.inspect({ runId: 'rec-only' })
  assert.equal(started.status, 'running')
  assert.equal(started.executionObserved, true)
  assert.equal(started.latencyMs, null)
})

test('duplicate, reordered and late start/end events stay idempotent and first terminal wins', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()

  const base = Date.now() - 120000
  await svc.record({ runId: 'late-end-first', eventId: 'end-1', endedMs: base + 9000, status: 'completed', nativeRunId: 'n1' })
  await svc.record({ runId: 'late-end-first', eventId: 'start-1', startedMs: base + 1000, status: 'running' })
  await svc.record({ runId: 'late-end-first', eventId: 'late-start-dup', startedMs: base + 1500, status: 'running' })
  let [row] = await svc.inspect({ runId: 'late-end-first' })
  assert.equal(row.status, 'completed')
  assert.equal(row.nativeRunId, 'n1')
  assert.equal(row.startedMs, base + 1000)
  assert.equal(row.endedMs, base + 9000)
  assert.equal(row.latencyMs, 8000)

  await svc.record({ runId: 'late-end-first', eventId: 'end-2-conflict', endedMs: base + 12000, status: 'failed', errorCategory: 'process' })
  ;[row] = await svc.inspect({ runId: 'late-end-first' })
  assert.equal(row.status, 'completed')
  assert.equal(row.endedMs, base + 9000)
  assert.equal(row.errorCategory, null)

  // Reusing an eventId with a mutated body is a duplicate delivery, not an update.
  await svc.record({ runId: 'late-end-first', eventId: 'end-1', endedMs: base + 1, status: 'timeout' })
  ;[row] = await svc.inspect({ runId: 'late-end-first' })
  assert.equal(row.status, 'completed')
  assert.equal(row.endedMs, base + 9000)

  // Concurrent records for one run are serialized and never lose fields.
  await Promise.all([
    svc.record({ runId: 'concurrent', eventId: 'c1', startedMs: base + 2000, status: 'running', requestedAgent: 'native' }),
    svc.record({ runId: 'concurrent', eventId: 'c2', endedMs: base + 2600, status: 'cancelled', externalSessionId: 'ext-1' }),
    svc.record({ runId: 'concurrent', eventId: 'c3', endedMs: base + 2600, status: 'cancelled', cleanup: 'quiescent' }),
  ])
  const [concurrent] = await svc.inspect({ runId: 'concurrent' })
  assert.equal(concurrent.status, 'cancelled')
  assert.equal(concurrent.latencyMs, 600)
  assert.equal(concurrent.cleanup, 'quiescent')
  assert.equal(concurrent.requestedAgent, 'native')
  assert.equal(concurrent.externalSessionId, 'ext-1')

  // Duplicate payloads without explicit eventId collapse onto the same event seq.
  await svc.record({ runId: 'hash-dedup', startedMs: base + 10, status: 'running', producer: 'p' })
  await svc.record({ runId: 'hash-dedup', startedMs: base + 10, status: 'running', producer: 'p' })
  await svc.inspect({ runId: 'hash-dedup' })
  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM spans WHERE kind='agent-execution' AND id='concurrent'`).get().n, 1)
  } finally {
    db.close()
  }
  const db2 = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    assert.equal(db2.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
      WHERE s.kind='agent-execution' AND s.id='hash-dedup'`).get().n, 1)
  } finally {
    db2.close()
  }
})

test('usage and cost deduplicate by source identity and currency and preserve unknown as null', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  const usage = {
    coverage: 'full',
    sources: [
      usageSource('child-model-attempt', 'ext-att-1', 40, 20, 10),
      usageSource('parent-model-attempt', 'dsh-att-1', 100, null, null),
    ],
  }
  const cost = {
    coverage: 'full',
    sources: [
      costSource('provider-billing', 'bill-1', 'USD', '0.25'),
      costSource('provider-billing', 'bill-eur', 'EUR', '1.50'),
      costSource('provider-billing', 'bill-free-unknown', 'USD', null),
      costSource('child-model-attempt', 'ext-att-1', null, null),
    ],
  }
  const first = await svc.record({ runId: 'meters', startedMs: Date.now() - 5000, status: 'running', usage, cost })
  assert.equal(first.accepted, true)
  await svc.record({ runId: 'meters', endedMs: Date.now() - 4000, status: 'completed', usage, cost })
  await svc.record({
    runId: 'meters', eventId: 'merge-meters',
    usage: { coverage: 'full', sources: [
      usageSource('child-model-attempt', 'ext-att-1', 40, 20, 10),
      usageSource('child-model-attempt', 'ext-att-1', 40, 20, 10),
      usageSource('parent-model-attempt', 'dsh-att-1', 100, 50, null),
    ] },
    cost: { coverage: 'full', sources: [costSource('provider-billing', 'bill-1', 'USD', '0.25')] },
  })

  const [row] = await svc.inspect({ runId: 'meters' })
  assert.equal(row.usage.sources.length, 2)
  assert.deepEqual(row.usageTotals.map(g => [g.sourceKind, g.inputTokens, g.outputTokens]), [
    ['child-model-attempt', 40, 20],
    ['parent-model-attempt', 100, 50],
  ])
  assert.equal(row.cost.sources.length, 4)
  // bill-1 was reported three times and stays one source; the unknown-amount USD source
  // in the same currency/sourceKind group keeps the group sum null instead of treating unknown as 0.
  assert.equal(row.cost.sources.filter(c => c.source.attemptId === 'bill-1').length, 1)
  const usdBilling = row.costTotals.find(g => g.currency === 'USD' && g.sourceKind === 'provider-billing')
  assert.deepEqual(usdBilling, { currency: 'USD', sourceKind: 'provider-billing', sources: 2, amount: null })
  const eurBilling = row.costTotals.find(g => g.currency === 'EUR')
  assert.equal(eurBilling.amount, 1.5)
  const unknownCurrency = row.costTotals.find(g => g.currency === null)
  assert.deepEqual(unknownCurrency, { currency: null, sourceKind: 'child-model-attempt', sources: 1, amount: null })
  assert.equal(row.costTotals.some(g => g.sourceKind === 'child-model-attempt' && g.currency === 'USD'), false)

  // Unknown-only metrics never become zero; conflicting source values are marked partial and never summed twice.
  await svc.record({
    runId: 'meters-unknown', status: 'failed',
    usage: { coverage: 'partial', sources: [usageSource('child-model-attempt', 'u-unknown', null, null, null)] },
  })
  const [unknown] = await svc.inspect({ runId: 'meters-unknown' })
  assert.deepEqual(unknown.usageTotals, [{
    sourceKind: 'child-model-attempt', sources: 1, inputTokens: null, outputTokens: null, cachedTokens: null,
  }])
  assert.equal(unknown.reworkCount, null)

  await svc.record({
    runId: 'meters-conflict', usage: { coverage: 'full', sources: [usageSource('child-model-attempt', 'c1', 10, 5)] },
  })
  await svc.record({
    runId: 'meters-conflict', usage: { coverage: 'full', sources: [usageSource('child-model-attempt', 'c1', 99, 5)] },
  })
  const [conflict] = await svc.inspect({ runId: 'meters-conflict' })
  assert.equal(conflict.usage.coverage, 'partial')
  assert.equal(conflict.usageTotals[0].inputTokens, 10)
})

test('cancelled, aborted, failure and timeout terminal statuses and cleanup/review evidence', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: true } } })
  const svc = h.service()
  const cases = [
    ['c1', 'cancelled', 'cancelled', 'cancelled', 'quiescent'],
    ['c2', 'aborted', 'cancelled', 'cancelled', 'incomplete'],
    ['c3', 'failed', 'error', 'process', 'incomplete'],
    ['c4', 'timeout', 'deadline', 'timeout', 'unknown'],
  ]
  for (const [runId, status, stopReason, errorCategory, cleanup] of cases) {
    const t = Date.now() - 60000
    await svc.record({ runId, startedMs: t, status: 'running' })
    await svc.record({ runId, endedMs: t + 400, status, stopReason, errorCategory, cleanup })
    await svc.record({ runId, endedMs: t + 1000, status: 'completed', reviewOutcome: 'rework', reworkCount: 2 })
    const [row] = await svc.inspect({ runId })
    assert.equal(row.status, status)
    assert.equal(row.endedMs, t + 400)
    assert.equal(row.latencyMs, 400)
    assert.equal(row.stopReason, stopReason)
    assert.equal(row.errorCategory, errorCategory)
    assert.equal(row.cleanup, cleanup)
    // Review feedback can be recorded independently of terminal status.
    assert.equal(row.reviewOutcome, 'rework')
    assert.equal(row.reworkCount, 2)
  }
  // Even with workflowTrace enabled, agent execution uses history spans only.
  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM trace_events').get().n, 0)
    assert.equal(db.prepare(`SELECT count(*) AS n FROM spans WHERE kind='agent-execution'`).get().n, 4)
  } finally {
    db.close()
  }
})

test('strict whitelist rejects raw content, credentials, paths and unknown fields without writing', async t => {
  const secrets = ['PRIVATE_TASK_BODY', 'PRIVATE_OUTPUT_TEXT', 'sk-live-secret-token', '/Users/lei/private/path']
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  const badInputs = [
    { runId: 'bad-task', task: secrets[0], status: 'completed' },
    { runId: 'bad-output', output: secrets[1], status: 'completed' },
    { runId: 'bad-error', error: { message: secrets[0] }, status: 'failed' },
    { runId: 'bad-metadata', metadata: { anything: 'goes' } },
    { runId: 'bad-key', apiKey: secrets[2] },
    { runId: 'bad-path', nativeRunId: secrets[3] },
    { runId: 'bad-attempt-path', usage: { sources: [{ source: source('child-model-attempt', secrets[3]), inputTokens: 1 }] } },
    { runId: 'bad-model-path', actualModel: secrets[3] },
    { runId: 'bad-error-text', status: 'failed', errorCategory: 'Error: raw failure stack trace' },
    { runId: '../path-run', status: 'completed' },
    { runId: 'bad-status', status: 'succeeded' },
    { runId: 'bad-time', startedMs: -5 },
    { runId: 'bad-rework', reworkCount: -1 },
    { runId: 'bad-currency', cost: { sources: [costSource('provider-billing', 'b', 'usd', '1')] } },
    { runId: 'bad-amount-currency', cost: { sources: [costSource('provider-billing', 'b', null, '1')] } },
    { runId: 'bad-usage-extra', usage: { sources: [{ ...usageSource('child-model-attempt', 'a', 1, 2), raw: 'x' }] } },
  ]
  for (const input of badInputs) {
    assert.deepEqual(await svc.record(input), { accepted: false, reason: 'invalid' }, JSON.stringify(Object.keys(input)))
  }
  assert.deepEqual(await svc.inspect({ sessionId: 'none', limit: 5 }), [])
  assert.deepEqual(await svc.inspect({ runId: 'bad-task' }), [])

  await svc.record({
    runId: 'clean', sessionId: 'parent-1', status: 'completed', startedMs: Date.now() - 100, endedMs: Date.now(), errorCategory: null,
  })
  const [clean] = await svc.inspect({ runId: 'clean' })
  const serialized = JSON.stringify(clean)
  for (const secret of secrets) assert.equal(serialized.includes(secret), false)

  await h.unmount()
  for (const suffix of ['', '-wal', '-shm']) {
    if (!existsSync(h.databasePath + suffix)) continue
    const { readFileSync } = await import('node:fs')
    const bytes = readFileSync(h.databasePath + suffix)
    for (const secret of secrets) assert.equal(bytes.includes(Buffer.from(secret)), false)
  }
})

test('external execution never enters model health, overview, usage summary or parent workflow cost', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  // Seed one real native DSH model turn through the normal capture hooks.
  const session = { id: 'native-lead', header: { version: 4 }, isOwnSeq: () => true }
  const emit = (seq, type, data) => {
    for (const fn of h.hooks['session/event'] ?? []) fn(session, { seq, time: Date.now() + seq, type, data: { turn: 1, step: 1, ...data } })
  }
  emit(1, 'turn/start', {})
  emit(2, 'assistant/message', {
    usage: { inputTokens: 10, outputTokens: 5, cost: { amount: 0.01, currency: 'USD' } },
    message: { source: { provider: 'native-p', model: 'shared-model' } },
  })
  emit(3, 'turn/end', { reason: { kind: 'completed' } })

  const svc = h.service()
  const reader = createWriter({
    databasePath: h.databasePath, profile: 'agent-test', retentionDays: 30,
    pricing: [], execution: executionSettings(), trace: { queueSize: 64 },
  })
  t.after(() => reader.close())
  const window = { from: Date.now() - 3600000, to: Date.now() + 3600000 }
  // Barrier flushes plugin capture rows into SQLite before the baseline read.
  await svc.inspect({ sessionId: 'native-lead' })

  const overviewBefore = await reader.query({ view: 'overview', ...window })
  const workflowBefore = await reader.query({ view: 'execution', sid: 'native-lead' })
  const healthBefore = await reader.query({ view: 'health', provider: 'native-p', model: 'shared-model', ...window })
  const usageBefore = await reader.query({ view: 'usage', ...window })
  assert.equal(overviewBefore.attempts, 1)
  assert.equal(workflowBefore.total.calls, 1)
  assert.equal(healthBefore.samples, 1)

  await svc.record({
    runId: 'ext-run', sessionId: 'native-lead', externalSessionId: 'external-thread', nativeRunId: 'native-ext-1',
    actualAgent: 'codex', runtime: 'codex', actualModel: 'native-p/shared-model', status: 'completed',
    startedMs: Date.now() - 500, endedMs: Date.now(),
    usage: { coverage: 'full', sources: [
      usageSource('parent-model-attempt', 'p-attempt', 1000, 500),
      usageSource('child-model-attempt', 'c-attempt', 200, 100),
    ] },
    cost: { coverage: 'full', sources: [costSource('provider-billing', 'b-1', 'USD', '99.00')] },
  })

  assert.deepEqual(await reader.query({ view: 'overview', ...window }), overviewBefore)
  const workflowAfter = await reader.query({ view: 'execution', sid: 'native-lead' })
  assert.deepEqual({ ...workflowAfter, asOf: 0 }, { ...workflowBefore, asOf: 0 })
  assert.deepEqual(await reader.query({ view: 'health', provider: 'native-p', model: 'shared-model', ...window }), healthBefore)
  assert.deepEqual(await reader.query({ view: 'usage', ...window }), usageBefore)

  const timeline = await reader.query({ view: 'timeline', sid: 'native-lead', ...window, offset: 0 })
  assert.ok(timeline.rows.length > 0)
  assert.ok(timeline.rows.every(r => r.kind !== 'agent-execution'))
  assert.deepEqual(timeline.children, [])

  const externalRows = await svc.inspect({ sessionId: 'native-lead' })
  assert.equal(externalRows.length, 1)
  assert.equal(externalRows[0].runId, 'ext-run')
  assert.equal(externalRows[0].externalSessionId, 'external-thread')
  assert.equal(externalRows[0].nativeRunId, 'native-ext-1')
  assert.deepEqual(externalRows[0].usageTotals.map(g => [g.sourceKind, g.inputTokens]), [
    ['child-model-attempt', 200], ['parent-model-attempt', 1000],
  ])
})

test('telemetry storage failure never throws or changes execution outcome', async t => {
  for (const mode of ['push-false', 'push-throw', 'query-reject', 'both-throw']) {
    const writer = {
      push() {
        if (mode === 'push-throw' || mode === 'both-throw') throw Error('simulated writer crash')
        return mode !== 'push-false'
      },
      async query() {
        if (mode === 'query-reject' || mode === 'both-throw') throw Error('simulated storage unavailable')
        return { rows: [] }
      },
    }
    const svc = createAgentExecutionEvidence({ writer })
    async function simulatedExecution() {
      const result = { status: 'completed', tokens: 42 }
      await svc.record({ runId: 't-' + mode, startedMs: Date.now() - 200, status: 'running' })
      await svc.record({ runId: 't-' + mode, endedMs: Date.now() - 100, status: 'completed' })
      return result
    }
    assert.deepEqual(await simulatedExecution(), { status: 'completed', tokens: 42 })
    const outcomes = await Promise.allSettled(Array.from({ length: 10 }, (_, i) =>
      svc.record({ runId: 'storm-' + mode + '-' + i, status: 'failed' })))
    assert.ok(outcomes.every(o => o.status === 'fulfilled' && o.value.accepted === false))
  }

  // Caller-side optional service absence: ctx.get('agentExecutionEvidence') is undefined when disabled.
  const h = hostHarness(t, { config: { agentExecution: { enabled: false } } })
  assert.equal(h.ctx.get('agentExecution'), undefined)
  const optional = h.ctx.get('agentExecutionEvidence')
  const outcome = await (optional ? optional.record({ runId: 'x' }) : Promise.resolve('executed-without-telemetry'))
  assert.equal(outcome, 'executed-without-telemetry')
})

test('openDatabase view agent-execution self-validates filters and legacy timeline excludes external spans', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-exec-store-'))
  const dbPath = join(dir, 'store.sqlite3')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openDatabase({ databasePath: dbPath, profile: 'agent-test', retentionDays: 30, pricing: [] }, 'run1')
  t.after(() => store.close())
  const now = Date.now() - 1000
  const rows = []
  // 105 native tool rows and 20 newer external rows for global timeline pagination checks.
  for (let i = 0; i < 105; i++) {
    rows.push({
      schemaVersion: 1, sid: 'native-session', version: 1, source: 'test', seq: 'n' + i, time: now + i,
      kind: 'tool', id: 'call-' + i, turn: 1, step: i, patch: { start: now + i, end: now + i + 5, status: 'completed', tool: 'read' },
    })
  }
  for (let i = 0; i < 20; i++) {
    rows.push({
      schemaVersion: 1, sid: 'agx_synthetic_' + i, version: 1, source: 'agent-execution', seq: 'e' + i, time: now + 1000 + i,
      kind: 'agent-execution', id: 'r' + i,
      patch: { agentExecution: 1, runId: 'r' + i, start: now + 1000 + i, end: now + 1060 + i, status: 'completed',
        executionObserved: true, recommendationId: 'rec-shared', sessionId: 'native-session' },
    })
  }
  store.write(rows)

  assert.throws(() => store.query({ view: 'agent-execution' }), /Invalid agent execution filter/)
  assert.throws(() => store.query({ view: 'agent-execution', limit: 10 }), /Invalid agent execution filter/)
  for (const bad of [
    { view: 'agent-execution', runId: 'r1', limit: 0 },
    { view: 'agent-execution', runId: 'r1', limit: 101 },
    { view: 'agent-execution', runId: 'r1', limit: '10' },
    { view: 'agent-execution', runId: 'r1', limit: null },
  ]) assert.throws(() => store.query(bad), /Invalid limit/)
  for (const bad of [
    { view: 'agent-execution', runId: '../x' },
    { view: 'agent-execution', runId: 'bad id' },
    { view: 'agent-execution', sessionId: 'a/b' },
    { view: 'agent-execution', recommendationId: 'x/y' },
    { view: 'agent-execution', runId: 'r1', unknownKey: true },
    { view: 'agent-execution', runId: 'r1', from: 0 },
  ]) assert.throws(() => store.query(bad), /Invalid agent execution filter/)
  assert.throws(() => store.query(null))

  const result = store.query({ view: 'agent-execution', runId: 'r0', limit: 10 })
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].latencyMs, 60)
  assert.equal(store.query({ view: 'agent-execution', recommendationId: 'rec-shared' }).rows.length, 20)
  assert.equal(store.query({ view: 'agent-execution', sessionId: 'native-session' }).rows.length, 20)

  // Session timeline and global paginated timeline never return external spans,
  // and external rows do not consume page slots.
  const sessionTimeline = store.query({ view: 'timeline', sid: 'native-session', from: 0, to: now + 100000, offset: 0 })
  assert.equal(sessionTimeline.rows.length, 100)
  assert.ok(sessionTimeline.rows.every(r => r.kind !== 'agent-execution'))
  assert.equal(sessionTimeline.more, true)
  assert.deepEqual(sessionTimeline.children, [])

  const page0 = store.query({ view: 'timeline', from: 0, to: now + 100000, offset: 0 })
  assert.equal(page0.rows.length, 100)
  assert.equal(page0.more, true)
  assert.ok(page0.rows.every(r => r.kind !== 'agent-execution'))
  const page1 = store.query({ view: 'timeline', from: 0, to: now + 100000, offset: 100 })
  assert.equal(page1.rows.length, 5)
  assert.equal(page1.more, false)
  assert.ok(page1.rows.every(r => r.kind !== 'agent-execution'))
  const extSidTimeline = store.query({ view: 'timeline', sid: 'agx_synthetic_0', from: 0, to: now + 100000, offset: 0 })
  assert.deepEqual(extSidTimeline.rows, [])

  const other = openDatabase({ databasePath: dbPath, profile: 'other-profile', retentionDays: 30, pricing: [] }, 'run2')
  try {
    assert.deepEqual(other.query({ view: 'agent-execution', runId: 'r0' }).rows, [])
  } finally {
    other.close()
  }
})

test('disabled feature reload keeps external spans out of owner global and session timeline routes', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const t0 = Date.now() - 60000
  await h.service().record({ runId: 'reload-ext', sessionId: 'native-parent', status: 'completed', startedMs: t0, endedMs: t0 + 50 })
  await h.unmount()

  const off = hostHarness(t, {
    databasePath: h.databasePath,
    config: { agentExecution: { enabled: false }, workflowTrace: { enabled: false } },
  })
  assert.equal(off.service(), undefined)
  assert.equal(off.ctx.get('agentExecution'), undefined)
  const handler = off.routes['/observability/timeline'].handler
  const globalRes = await callTimeline(handler, '')
  assert.equal(globalRes.code, 200)
  assert.ok(globalRes.body.rows.every(r => r.kind !== 'agent-execution'))
  assert.deepEqual(globalRes.body.rows, [])
})

async function callTimeline(handler, search) {
  const res = { code: 0, body: null, writeHead(c) { this.code = c }, end(b) { this.body = JSON.parse(b) } }
  await handler({ method: 'GET', url: '/observability/timeline' + search }, res, { principal: { kind: 'owner' } })
  return res
}

test('service agentExecutionEvidence coexists with Agent Provider agentExecution service', async t => {
  const providerService = { start() {}, control() {} }
  const h = hostHarness(t, {
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
    beforeApply(services) { services.set('agentExecution', providerService) },
  })
  assert.equal(h.ctx.get('agentExecution'), providerService)
  assert.ok(h.service())
  assert.notEqual(h.service(), providerService)
  assert.ok(h.providedNames.includes('agentExecutionEvidence'))
  assert.ok(!h.providedNames.includes('agentExecution'))

  assert.deepEqual(await h.service().record({ runId: 'coexist-run', status: 'running', startedMs: Date.now() - 100 }), { accepted: true })
  assert.deepEqual(await providerService.control(), undefined)

  await h.unmount()
  assert.equal(h.ctx.get('agentExecutionEvidence'), undefined)
  assert.equal(h.ctx.get('agentExecution'), providerService)
})

test('previousFor distinguishes confirmed-missing from unavailable read/timeout and never writes or caches on failure', async t => {
  const t0 = Date.now() - 60000
  const storedRow = {
    agentExecution: 1, executionObserved: true,
    runId: 'read-guard', status: 'running', start: t0, end: null, requestedAgent: 'from-db-agent',
    nativeRunId: 'from-db-native', usage: null, cost: null,
  }
  let queryBehavior = 'reject'
  let pushCalls = 0
  const pushed = []
  const writer = {
    async query() {
      if (queryBehavior === 'reject') throw Error('storage unavailable')
      if (queryBehavior === 'hang') return new Promise(() => {})
      if (queryBehavior === 'malformed') return { rows: null }
      if (queryBehavior === 'existing') return { rows: [structuredClone(storedRow)] }
      return { rows: [] }
    },
    push(row) {
      pushCalls++
      pushed.push(structuredClone(row))
      return true
    },
  }
  const svc = createAgentExecutionEvidence({ writer, readTimeoutMs: 25 })

  for (const mode of ['reject', 'hang', 'malformed']) {
    queryBehavior = mode
    assert.deepEqual(await svc.record({ runId: 'read-guard', endedMs: t0 + 9000, status: 'completed' }),
      { accepted: false, reason: 'unavailable' }, mode)
  }
  assert.equal(pushCalls, 0)

  // Recovery must still read the persisted row (no failed lookup or empty state cached).
  queryBehavior = 'existing'
  assert.deepEqual(await svc.record({ runId: 'read-guard', endedMs: t0 + 5000, status: 'completed' }), { accepted: true })
  assert.equal(pushCalls, 1)
  const written = pushed[0].patch
  assert.equal(written.requestedAgent, 'from-db-agent')
  assert.equal(written.nativeRunId, 'from-db-native')
  assert.equal(written.status, 'completed')
  assert.equal(written.start, t0)
  assert.equal(written.end, t0 + 5000)
})

test('without cache every record flushes and reads DB, and dropped/throwing push never leaks uncommitted patch', async t => {
  const t0 = Date.now() - 60000
  let pushMode = 'false'
  let queryCalls = 0, pushCalls = 0
  const dbByRun = new Map()
  const writer = {
    async query({ runId }) {
      queryCalls++
      return { rows: dbByRun.has(runId) ? [structuredClone(dbByRun.get(runId))] : [] }
    },
    push(row) {
      pushCalls++
      if (pushMode === 'throw') throw Error('queue push threw')
      if (pushMode !== 'true') return false
      dbByRun.set(row.id, { ...structuredClone(row.patch), latencyMs: null })
      return true
    },
  }
  const svc = createAgentExecutionEvidence({ writer })

  assert.deepEqual(await svc.record({ runId: 'no-cache-drop', startedMs: t0 + 9999, status: 'running' }), { accepted: false, reason: 'dropped' })
  assert.equal(queryCalls, 1)
  assert.equal(pushCalls, 1)
  assert.equal(dbByRun.size, 0)

  pushMode = 'true'
  assert.deepEqual(await svc.record({ runId: 'no-cache-drop', startedMs: t0, status: 'running' }), { accepted: true })
  assert.equal(queryCalls, 2)
  assert.equal(dbByRun.get('no-cache-drop').start, t0)

  pushMode = 'false'
  assert.deepEqual(await svc.record({ runId: 'no-cache-drop', nativeRunId: 'polluted' }), { accepted: false, reason: 'dropped' })
  assert.equal(dbByRun.get('no-cache-drop').nativeRunId ?? null, null)
  pushMode = 'true'
  assert.deepEqual(await svc.record({ runId: 'no-cache-drop', reviewOutcome: 'accepted' }), { accepted: true })
  assert.equal(queryCalls, 4)
  assert.equal(dbByRun.get('no-cache-drop').nativeRunId ?? null, null)

  queryCalls = 0
  pushMode = 'throw'
  assert.deepEqual(await svc.record({ runId: 'no-cache-throw', status: 'failed', errorCategory: 'process' }), { accepted: false, reason: 'unavailable' })
  pushMode = 'true'
  assert.deepEqual(await svc.record({ runId: 'no-cache-throw', status: 'completed' }), { accepted: true })
  assert.equal(queryCalls, 2)
})

test('reload late enrichment fills missing persisted null metrics without false conflicts and keeps conflict on partial', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-exec-enrich-'))
  const dbPath = join(dir, 'enrich.sqlite3')
  const t0 = Date.now() - 60000
  const seedStore = openDatabase({ databasePath: dbPath, profile: 'agent-test', retentionDays: 30, pricing: [] }, 'seed')
  const usageSourceEntry = (attemptId, metrics) => ({
    source: source('child-model-attempt', attemptId, 'codex'), ...metrics,
  })
  // Omit outputTokens on a1 and inputTokens on a2 entirely (persisted omission), keep cachedTokens null on a1.
  seedStore.write([{
    schemaVersion: 1, sid: runSessionKey('enrich-run'), version: 1, source: 'agent-execution', seq: 'seed-1', time: t0,
    kind: 'agent-execution', id: 'enrich-run',
    patch: {
      agentExecution: 1, runId: 'enrich-run', status: 'running', executionObserved: true, start: t0, requestedAgent: 'native-dsh',
      // nativeRunId: null is omitted by json_patch on insert; provide later after reload.
      usage: { coverage: 'full', sources: [
        usageSourceEntry('a1', { inputTokens: 10, cachedTokens: null }),
        usageSourceEntry('a2', { outputTokens: 5 }),
      ] },
      cost: { coverage: 'full', sources: [
        { source: source('provider-billing', 'b1'), currency: 'USD' },          // amount omitted
        { source: source('provider-billing', 'b2'), currency: null, amount: null },
      ] },
    },
  }])
  seedStore.close()
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Confirm the on-disk JSON really omitted those keys.
  const rawDb = new DatabaseSync(dbPath, { readOnly: true })
  const rawData = JSON.parse(rawDb.prepare("SELECT data FROM spans WHERE kind='agent-execution'").get().data)
  rawDb.close()
  assert.equal('outputTokens' in rawData.usage.sources[0], false)
  assert.equal('inputTokens' in rawData.usage.sources[1], false)
  assert.equal('amount' in rawData.cost.sources[0], false)
  assert.equal('nativeRunId' in rawData, false)

  const h = hostHarness(t, {
    databasePath: dbPath,
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
  })
  const svc = h.service()
  // Also verify the pure merge helper handles undefined/missing fields directly.
  const pure = mergeAgentExecution(rawData, {
    runId: 'enrich-run', startedMs: null, endedMs: null, nativeRunId: 'native-filled',
    usage: { coverage: 'full', sources: [usageSource('child-model-attempt', 'a1', 10, 20, 3)] },
  })
  assert.equal(pure.nativeRunId, 'native-filled')
  assert.equal(pure.usage.coverage, 'full')
  assert.deepEqual(pure.usage.sources[0], usageSource('child-model-attempt', 'a1', 10, 20, 3))

  assert.deepEqual(await svc.record({
    runId: 'enrich-run', nativeRunId: 'native-filled',
    usage: { coverage: 'full', sources: [
      usageSource('child-model-attempt', 'a1', 10, 20, null),   // output 10->20 fill? a1 output was missing; input 10 matches
      usageSource('child-model-attempt', 'a2', 15, 5, null),    // a2 input was missing -> fill 15
    ] },
    cost: { coverage: 'full', sources: [
      costSource('provider-billing', 'b1', 'USD', '0.40'),      // b1 amount was missing -> fill '0.40'
      costSource('provider-billing', 'b2', null, null),         // same source+currency key, still unknown
    ] },
  }), { accepted: true })

  let [row] = await svc.inspect({ runId: 'enrich-run' })
  assert.equal(row.nativeRunId, 'native-filled')
  assert.equal(row.status, 'running')
  assert.equal(row.usage.coverage, 'full')
  const a1 = row.usage.sources.find(s => s.source.attemptId === 'a1')
  const a2 = row.usage.sources.find(s => s.source.attemptId === 'a2')
  assert.deepEqual(a1, usageSource('child-model-attempt', 'a1', 10, 20, null))
  assert.deepEqual(a2, usageSource('child-model-attempt', 'a2', 15, 5, null))
  assert.equal(row.cost.coverage, 'full')
  assert.deepEqual(row.cost.sources, [
    costSource('provider-billing', 'b1', 'USD', '0.40'),
    costSource('provider-billing', 'b2', null, null),
  ])
  const usdGroup = row.costTotals.find(g => g.currency === 'USD')
  assert.deepEqual(usdGroup, { currency: 'USD', sourceKind: 'provider-billing', sources: 1, amount: 0.4 })
  const unknownCurrencyGroup = row.costTotals.find(g => g.currency === null)
  assert.deepEqual(unknownCurrencyGroup, { currency: null, sourceKind: 'provider-billing', sources: 1, amount: null })

  // Conflicting values on now-known metrics still keep first values and downgrade coverage.
  await svc.record({
    runId: 'enrich-run',
    usage: { coverage: 'full', sources: [usageSource('child-model-attempt', 'a1', 10, 99, null)] },
    cost: { coverage: 'full', sources: [costSource('provider-billing', 'b1', 'USD', '9.99')] },
  })
  ;[row] = await svc.inspect({ runId: 'enrich-run' })
  assert.equal(row.usage.coverage, 'partial')
  assert.equal(row.cost.coverage, 'partial')
  assert.deepEqual(row.usage.sources.find(s => s.source.attemptId === 'a1'), usageSource('child-model-attempt', 'a1', 10, 20, null))
  assert.equal(row.cost.sources.find(s => s.source.attemptId === 'b1').amount, '0.40')
})

test('duplicate eventId variant never pollutes later totals in hot or reload cold path', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const t0 = Date.now() - 60000
  const e1 = { runId: 'hot-dup', eventId: 'e1', startedMs: t0, status: 'running', usage: {
    coverage: 'full', sources: [usageSource('child-model-attempt', 'u-main', 10, 5)],
  } }
  const variant = { runId: 'hot-dup', eventId: 'e1', endedMs: t0 + 400, status: 'completed', usage: {
    coverage: 'full', sources: [
      usageSource('child-model-attempt', 'u-main', 10, 5),
      usageSource('child-model-attempt', 'u-extra-100', 100, 50),
    ],
  } }
  const e2 = { runId: 'hot-dup', eventId: 'e2', endedMs: t0 + 500, status: 'completed' }

  // Hot back-to-back without an inspect barrier before e2.
  assert.deepEqual(await h.service().record(e1), { accepted: true })
  assert.deepEqual(await h.service().record(variant), { accepted: true })
  assert.deepEqual(await h.service().record(e2), { accepted: true })
  let [row] = await h.service().inspect({ runId: 'hot-dup' })
  assert.equal(row.usage.sources.length, 1)
  assert.equal(row.usage.sources[0].source.attemptId, 'u-main')
  assert.equal(row.usageTotals.reduce((sum, g) => sum + g.inputTokens, 0), 10)

  // Reload cold path with explicit sequence: e1=10, variant e1 (+100), inspect, e2.
  await h.unmount()
  const beforeReload = hostHarness(t, {
    databasePath: h.databasePath,
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
  })
  const coldE1 = { ...e1, runId: 'cold-dup' }
  const coldVariant = { ...variant, runId: 'cold-dup' }
  const coldE2 = { ...e2, runId: 'cold-dup' }
  assert.deepEqual(await beforeReload.service().record(coldE1), { accepted: true })
  await beforeReload.unmount()

  // Cold instance only sees e1 on disk; variant must read persisted state and be dropped by SQLite.
  const cold = hostHarness(t, {
    databasePath: h.databasePath,
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
  })
  assert.deepEqual(await cold.service().record(coldVariant), { accepted: true })
  const [afterInspect] = await cold.service().inspect({ runId: 'cold-dup' })
  assert.equal(afterInspect.usageTotals.reduce((sum, g) => sum + g.inputTokens, 0), 10)
  assert.equal(afterInspect.usage.sources.length, 1)
  assert.deepEqual(await cold.service().record(coldE2), { accepted: true })
  const [finalRow] = await cold.service().inspect({ runId: 'cold-dup' })
  assert.equal(finalRow.usageTotals.reduce((sum, g) => sum + g.inputTokens, 0), 10)
  assert.equal(finalRow.usage.sources.length, 1)
  assert.equal(finalRow.status, 'completed')
  assert.equal(finalRow.latencyMs, 500)

  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    const eventCount = db.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
      WHERE s.kind='agent-execution' AND s.id='cold-dup'`).get().n
    assert.equal(eventCount, 2)
  } finally {
    db.close()
  }
})

test('previousFor rejects malformed or ambiguous persisted rows before push (mock parameterized)', async t => {
  const t0 = Date.now() - 60000
  const good = {
    agentExecution: 1, runId: 'p-row', status: 'running', executionObserved: true, start: t0, end: null,
  }
  const badResults = [
    null, {}, { rows: null }, { rows: 'bad' }, { rows: [null] }, { rows: [{}] }, { rows: ['bad'] },
    { rows: [good, { ...good }] },
    { rows: [{ ...good, agentExecution: 2 }] },
    { rows: [{ ...good, agentExecution: '1' }] },
    { rows: [{ ...good, runId: 'other-run' }] },
    { rows: [{ ...good, runId: 123 }] },
    { rows: [{ ...good, status: 'bogus' }] },
    { rows: [{ ...good, status: 'succeeded' }] },
    { rows: [{ ...good, status: null }] },
    { rows: [{ ...good, executionObserved: 'true' }] },
    { rows: [{ ...good, executionObserved: undefined }] },
    { rows: [{ ...good, start: -1 }] },
    { rows: [{ ...good, start: '10' }] },
    { rows: [{ ...good, end: 1.5 }] },
    { rows: [{ ...good, nativeRunId: '/Users/private/path' }] },
    { rows: [{ ...good, requestedModel: '/abs/model' }] },
    { rows: [{ ...good, actualModel: 'has space' }] },
    { rows: [{ ...good, stopReason: 'raw-error' }] },
    { rows: [{ ...good, errorCategory: 'secret' }] },
    { rows: [{ ...good, cleanup: 'done' }] },
    { rows: [{ ...good, reviewOutcome: 'looks-good' }] },
    { rows: [{ ...good, reworkCount: -2 }] },
    { rows: [{ ...good, reworkCount: 1.2 }] },
    { rows: [{ ...good, usage: { coverage: 'weird', sources: [] } }] },
    { rows: [{ ...good, usage: { coverage: 'full', sources: [{}] } }] },
    { rows: [{ ...good, usage: { coverage: 'full', sources: [usageSource('child-model-attempt', 'a', -1, 2)] } }] },
    { rows: [{ ...good, usage: { coverage: 'full', sources: Array.from({ length: 65 }, (_, i) => usageSource('child-model-attempt', 'a' + i, 1, 1)) } }] },
    { rows: [{ ...good, cost: { coverage: 'full', sources: [costSource('provider-billing', 'b', 'usd', '1')] } }] },
    { rows: [{ ...good, cost: { coverage: 'full', sources: [costSource('provider-billing', 'b', 'USD', '1e-5')] } }] },
    { rows: [{ ...good, latencyMs: 'bad' }] },
  ]
  for (const rowsOrResult of badResults) {
    const payload = rowsOrResult !== null && typeof rowsOrResult === 'object' && 'rows' in rowsOrResult
      ? rowsOrResult
      : { rows: rowsOrResult }
    let pushes = 0
    const writer = {
      async query() { return payload },
      push() { pushes++; return true },
    }
    const svc = createAgentExecutionEvidence({ writer })
    const result = await svc.record({ runId: 'p-row', status: 'completed', endedMs: t0 + 100 })
    assert.deepEqual(result, { accepted: false, reason: 'unavailable' }, JSON.stringify(payload))
    assert.equal(pushes, 0)
  }

  // Sparse persisted row with omitted json_patch null keys is valid and merges cleanly.
  let pushed = null
  const sparseWriter = {
    async query() { return { rows: [{ agentExecution: 1, runId: 'p-row', status: 'unknown', executionObserved: false }] } },
    push(row) { pushed = row; return true },
  }
  const sparseSvc = createAgentExecutionEvidence({ writer: sparseWriter })
  assert.deepEqual(await sparseSvc.record({ runId: 'p-row', startedMs: t0, status: 'running', nativeRunId: 'n-1' }), { accepted: true })
  assert.ok(pushed)
  assert.equal(pushed.patch.nativeRunId, 'n-1')
  assert.equal(pushed.patch.status, 'running')
})

test('real DB rows failing persisted validation reject record without overwriting existing row', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-exec-badrow-'))
  const dbPath = join(dir, 'badrow.sqlite3')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const seed = openDatabase({ databasePath: dbPath, profile: 'agent-test', retentionDays: 30, pricing: [] }, 'seed')
  const t0 = Date.now() - 10000
  seed.write([
    {
      schemaVersion: 1, sid: runSessionKey('bad-real-runid'), version: 1, source: 'agent-execution', seq: 'b1', time: t0,
      kind: 'agent-execution', id: 'bad-real-runid',
      patch: { agentExecution: 1, runId: 'different-run', status: 'running', executionObserved: true },
    },
    {
      schemaVersion: 1, sid: runSessionKey('bad-real-status'), version: 1, source: 'agent-execution', seq: 'b2', time: t0,
      kind: 'agent-execution', id: 'bad-real-status',
      patch: { agentExecution: 1, runId: 'bad-real-status', status: 'corrupted', executionObserved: true },
    },
  ])
  seed.close()

  const h = hostHarness(t, {
    databasePath: dbPath,
    config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } },
  })
  assert.deepEqual(await h.service().record({ runId: 'bad-real-runid', status: 'completed', endedMs: t0 + 1 }),
    { accepted: false, reason: 'unavailable' })
  assert.deepEqual(await h.service().record({ runId: 'bad-real-status', status: 'completed', endedMs: t0 + 1 }),
    { accepted: false, reason: 'unavailable' })

  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const rows = db.prepare(`SELECT data FROM spans WHERE kind='agent-execution'`).all().map(r => JSON.parse(r.data))
    assert.equal(rows.length, 2)
    assert.ok(rows.every(r => r.status !== 'completed'))
  } finally {
    db.close()
  }
})

test('first terminal without end only accepts backfill from same terminal for end/stopReason/errorCategory', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  const t0 = Date.now() - 60000
  await svc.record({ runId: 'term-no-end', startedMs: t0, status: 'running', actualAgent: 'codex' })
  await svc.record({ runId: 'term-no-end', status: 'completed' })
  let [row] = await svc.inspect({ runId: 'term-no-end' })
  assert.equal(row.status, 'completed')
  assert.equal(row.endedMs, null)
  assert.equal(row.latencyMs, null)

  await svc.record({ runId: 'term-no-end', status: 'failed', endedMs: t0 + 500, stopReason: 'error', errorCategory: 'process' })
  await svc.record({ runId: 'term-no-end', status: 'running', endedMs: t0 + 600, stopReason: 'error', errorCategory: 'timeout' })
  ;[row] = await svc.inspect({ runId: 'term-no-end' })
  assert.equal(row.status, 'completed')
  assert.equal(row.endedMs, null)
  assert.equal(row.latencyMs, null)
  assert.equal(row.stopReason, null)
  assert.equal(row.errorCategory, null)

  // First terminal identity is kept while a missing identity gap can still be filled.
  await svc.record({ runId: 'term-no-end', actualAgent: 'other-agent', nativeRunId: 'native-1', endedMs: t0 + 700 })
  ;[row] = await svc.inspect({ runId: 'term-no-end' })
  assert.equal(row.actualAgent, 'codex')
  assert.equal(row.nativeRunId, 'native-1')
  assert.equal(row.endedMs, null)
  assert.equal(row.stopReason, null)

  // Only the same terminal status may backfill missing end/stopReason/errorCategory.
  await svc.record({ runId: 'term-no-end', status: 'completed', endedMs: t0 + 300, stopReason: 'completed' })
  ;[row] = await svc.inspect({ runId: 'term-no-end' })
  assert.equal(row.status, 'completed')
  assert.equal(row.endedMs, t0 + 300)
  assert.equal(row.latencyMs, 300)
  assert.equal(row.stopReason, 'completed')
  assert.equal(row.errorCategory, null)

  await svc.record({ runId: 'term-no-end', status: 'completed', endedMs: t0 + 999 })
  ;[row] = await svc.inspect({ runId: 'term-no-end' })
  assert.equal(row.endedMs, t0 + 300)
})

test('errorCategory and stopReason enums match agent-provider contract and reject secrets/raw error words', async t => {
  const ERROR_CATEGORIES = [
    'denied', 'agent-unauthorized', 'model-unauthorized', 'unsupported',
    'invalid-request', 'unavailable', 'timeout', 'cancelled', 'protocol',
    'transport', 'process', 'remote-limit', 'refusal', 'invalid-result',
    'cleanup', 'unknown',
  ]
  const STOP_REASONS = [
    'completed', 'denied', 'cancelled', 'deadline', 'error', 'cleanup',
    'refusal', 'remote-limit',
  ]
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  const t0 = Date.now() - 60000
  for (let i = 0; i < ERROR_CATEGORIES.length; i++) {
    const runId = 'ec-' + i
    assert.deepEqual(await svc.record({ runId, status: 'failed', startedMs: t0, endedMs: t0 + 10, errorCategory: ERROR_CATEGORIES[i] }), { accepted: true })
  }
  for (const [i, sr] of STOP_REASONS.entries()) {
    const runId = 'sr-' + i
    assert.deepEqual(await svc.record({ runId, status: 'cancelled', startedMs: t0, endedMs: t0 + 10, stopReason: sr }), { accepted: true })
  }
  for (const [i, ec] of ERROR_CATEGORIES.entries()) assert.equal((await svc.inspect({ runId: 'ec-' + i }))[0].errorCategory, ec)
  for (const [i, sr] of STOP_REASONS.entries()) assert.equal((await svc.inspect({ runId: 'sr-' + i }))[0].stopReason, sr)

  const badError = ['secret', 's3cr3t', 'raw-error', 'Error: secret token leaked', 'TIMEOUT', 'authentication', 'aborted']
  const badStop = ['secret', 'aborted', 'timeout', 'stopped', 'raw error message', 'OK']
  let n = 0
  for (const errorCategory of badError) {
    const runId = 'bad-ec-' + (n++)
    assert.deepEqual(await svc.record({ runId, status: 'failed', errorCategory }), { accepted: false, reason: 'invalid' })
    assert.deepEqual(await svc.inspect({ runId }), [])
  }
  for (const stopReason of badStop) {
    const runId = 'bad-sr-' + (n++)
    assert.deepEqual(await svc.record({ runId, status: 'failed', stopReason }), { accepted: false, reason: 'invalid' })
    assert.deepEqual(await svc.inspect({ runId }), [])
  }
  await h.unmount()
  for (const suffix of ['', '-wal', '-shm']) {
    const file = h.databasePath + suffix
    if (!existsSync(file)) continue
    const { readFileSync } = await import('node:fs')
    const bytes = readFileSync(file)
    for (const marker of ['s3cr3t', 'Error: secret token leaked', 'raw error message'])
      assert.equal(bytes.includes(Buffer.from(marker)), false)
  }
})

function deferred() {
  let resolve
  const promise = new Promise(r => { resolve = r })
  return { promise, resolve }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('per-run serial chains do not block other runs and same-run order is preserved', async t => {
  const t0 = Date.now() - 60000
  const gateA = deferred()
  const map = new Map()
  let queriesA = 0
  const pushedIds = []
  const writer = {
    async query({ runId }) {
      if (runId === 'run-A') {
        queriesA++
        if (queriesA === 1) await gateA.promise
      }
      return { rows: map.has(runId) ? [{ ...structuredClone(map.get(runId)), runId, latencyMs: null }] : [] }
    },
    push(row) {
      map.set(row.id, structuredClone(row.patch))
      pushedIds.push(row.patch.eventId ?? row.seq)
      return true
    },
  }
  const unhandled = []
  const onUnhandled = e => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.removeListener('unhandledRejection', onUnhandled))

  const svc = createAgentExecutionEvidence({ writer, readTimeoutMs: 5000, maxConcurrentRuns: 4 })
  const pA1 = svc.record({ runId: 'run-A', eventId: 'a1', startedMs: t0, status: 'running' })
  for (let i = 0; i < 20 && queriesA === 0; i++) await tick()
  assert.equal(queriesA, 1)
  const pA2 = svc.record({ runId: 'run-A', eventId: 'a2', endedMs: t0 + 100, status: 'completed' })
  for (let i = 0; i < 5; i++) await tick()
  assert.equal(queriesA, 1, 'second same-run record must wait behind first run chain')

  assert.deepEqual(await svc.record({ runId: 'run-B', eventId: 'b1', startedMs: t0, endedMs: t0 + 10, status: 'completed' }), { accepted: true })
  gateA.resolve()
  assert.deepEqual(await Promise.all([pA1, pA2]), [{ accepted: true }, { accepted: true }])
  assert.equal(queriesA, 2)
  assert.ok(pushedIds.indexOf('e:b1') < pushedIds.indexOf('e:a1') && pushedIds.indexOf('e:a1') < pushedIds.indexOf('e:a2'))
  assert.equal(map.get('run-A').status, 'completed')
  assert.equal(map.get('run-A').start, t0)
  assert.equal(map.get('run-A').end, t0 + 100)
  await tick()
  assert.deepEqual(unhandled, [])
})

test('pending record cap returns busy without touching writer, bounds concurrency, and cleans up', async t => {
  const t0 = Date.now() - 60000
  let activeQueries = 0, maxActiveQueries = 0, b3Queries = 0
  const gates = new Map()
  let releaseFirst
  const firstStarted = new Promise(r => { releaseFirst = r })
  let startedSecond
  const secondStarted = new Promise(r => { startedSecond = r })
  let queriesSeen = 0
  const writer = {
    async query({ runId }) {
      if (runId === 'b3') b3Queries++
      activeQueries++
      maxActiveQueries = Math.max(maxActiveQueries, activeQueries)
      try {
        if (queriesSeen === 0) { queriesSeen++; releaseFirst() }
        else if (queriesSeen === 1) { queriesSeen++; startedSecond() }
        else queriesSeen++
        if (runId === 'b1') await gates.get('b1').promise
        if (runId === 'b2') await gates.get('b2').promise
        return { rows: [] }
      } finally {
        activeQueries--
      }
    },
    push() { return true },
  }
  gates.set('b1', deferred())
  gates.set('b2', deferred())

  const unhandled = []
  const onUnhandled = e => unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  t.after(() => process.removeListener('unhandledRejection', onUnhandled))

  const svc = createAgentExecutionEvidence({ writer, readTimeoutMs: 5000, maxPendingRecords: 2, maxConcurrentRuns: 1 })
  const p1 = svc.record({ runId: 'b1', startedMs: t0, status: 'running' })
  await firstStarted
  const p2 = svc.record({ runId: 'b2', startedMs: t0, status: 'running' })
  await tick()

  assert.deepEqual(await svc.record({ runId: 'b3', startedMs: t0, status: 'running' }), { accepted: false, reason: 'busy' })
  assert.equal(b3Queries, 0, 'busy rejection must not enter writer')

  gates.get('b1').resolve()
  await secondStarted
  assert.equal(activeQueries, 1)
  gates.get('b2').resolve()
  assert.deepEqual(await Promise.all([p1, p2]), [{ accepted: true }, { accepted: true }])
  assert.equal(maxActiveQueries, 1)
  assert.deepEqual(await svc.record({ runId: 'b3', startedMs: t0, status: 'running' }), { accepted: true })
  assert.equal(b3Queries, 1)

  // Multi-run burst with maxConcurrentRuns=2 never exceeds its slot budget.
  const burstGates = Array.from({ length: 8 }, () => deferred())
  let burstActive = 0, burstMax = 0
  const burstWriter = {
    async query() {
      burstActive++
      burstMax = Math.max(burstMax, burstActive)
      await Promise.race(burstGates.map(g => g.promise))
      burstActive--
      return { rows: [] }
    },
    push() { return true },
  }
  const burstSvc = createAgentExecutionEvidence({ writer: burstWriter, readTimeoutMs: 5000, maxConcurrentRuns: 2 })
  const burst = burstGates.map((g, i) => {
    const p = burstSvc.record({ runId: 'burst-' + i, startedMs: t0 + i, status: 'running' })
    setTimeout(() => g.resolve(), 10 + i * 5).unref?.()
    return p
  })
  const burstResults = await Promise.all(burst)
  assert.ok(burstResults.every(r => r.accepted === true))
  assert.equal(burstMax, 2)
  await tick()
  assert.deepEqual(unhandled, [])
})

test('review repeated cycles, multi-run concurrent duplicates and updated counts match inspect and SQLite', async t => {
  const h = hostHarness(t, { config: { agentExecution: { enabled: true }, workflowTrace: { enabled: false } } })
  const svc = h.service()
  const t0 = Date.now() - 60000
  const recId = 'rec-cycle-multi'
  const runIds = ['cycle-run-1', 'cycle-run-2', 'cycle-run-3']
  for (const id of runIds) {
    assert.deepEqual(await svc.record({ runId: id, recommendationId: recId, startedMs: t0, endedMs: t0 + 100, status: 'completed' }), { accepted: true })
  }
  assert.deepEqual(await svc.record({ runId: 'cycle-rec-only', recommendationId: recId }), { accepted: true })

  const dbVerdicts = () => {
    const db = new DatabaseSync(h.databasePath, { readOnly: true })
    try {
      return db.prepare(`SELECT id, json_extract(data,'$.reviewOutcome') AS verdict
        FROM spans WHERE kind='agent-execution' AND id LIKE 'cycle-%' ORDER BY id`).all().map(r => [r.id, r.verdict])
    } finally {
      db.close()
    }
  }
  const inspectVerdicts = async () => {
    const rows = await svc.inspect({ recommendationId: recId, limit: 100 })
    return rows.map(r => [r.runId, r.reviewOutcome]).sort(([a], [b]) => a.localeCompare(b))
  }

  // Four full transitions including repeating accepted->rework twice.
  for (const [outcome, updated] of [['accepted', 3], ['rework', 3], ['accepted', 3], ['rework', 3]]) {
    assert.deepEqual(await svc.review({ recommendationId: recId, outcome }), { accepted: true, updated, truncated: false })
    const fromInspect = await inspectVerdicts()
    const fromDb = dbVerdicts()
    assert.deepEqual(fromInspect, fromDb)
    assert.deepEqual(fromDb.filter(([id]) => id !== 'cycle-rec-only').map(([, v]) => v), [outcome, outcome, outcome])
    assert.deepEqual(fromDb.find(([id]) => id === 'cycle-rec-only'), ['cycle-rec-only', null])
  }

  // Concurrent duplicate same-verdict transitions: at most one update per run across all callers.
  const concurrentResults = await Promise.all(
    Array.from({ length: 12 }, () => svc.review({ recommendationId: recId, outcome: 'accepted' })),
  )
  assert.ok(concurrentResults.every(r => r.accepted === true))
  assert.equal(concurrentResults.reduce((sum, r) => sum + r.updated, 0), 3)
  assert.deepEqual(await inspectVerdicts(), dbVerdicts())
  assert.deepEqual(dbVerdicts().filter(([id]) => id !== 'cycle-rec-only').map(([, v]) => v), ['accepted', 'accepted', 'accepted'])

  // Repeating already-current verdict concurrently performs zero writes.
  const noopResults = await Promise.all(
    Array.from({ length: 10 }, () => svc.review({ recommendationId: recId, outcome: 'accepted' })),
  )
  assert.ok(noopResults.every(r => r.accepted === true && r.updated === 0))

  const db = new DatabaseSync(h.databasePath, { readOnly: true })
  try {
    // 4 review transitions x 3 runs + 1 concurrent effective transition x 3 runs = 15 review events.
    const reviewEvents = db.prepare(`SELECT count(*) AS n FROM events e JOIN spans s ON e.span=s.pk
      WHERE s.kind='agent-execution' AND s.id LIKE 'cycle-run-%' AND e.seq LIKE 'e:review:%'`).get().n
    assert.equal(reviewEvents, 15)
  } finally {
    db.close()
  }
})

test('review write failures never report success or count updated, and retry with fresh eventId persists', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'review-fail-'))
  const dbPath = join(dir, 'review.sqlite3')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openDatabase({ databasePath: dbPath, profile: 'review-test', retentionDays: 30, pricing: [] }, 'run')
  t.after(() => store.close())

  let failMode = null // 'false' | 'throw' | null
  let failForRunId = null
  const writer = {
    async query(options) { return store.query(options) },
    push(row) {
      if (failMode !== null && row.id === (failForRunId ?? row.id)) {
        if (failMode === 'throw') throw Error('injected write failure')
        return false
      }
      store.write([row])
      return true
    },
  }
  const svc = createAgentExecutionEvidence({ writer })
  const t0 = Date.now() - 60000
  const recId = 'rec-fail-retry'
  for (const id of ['rf-run-a', 'rf-run-b']) {
    assert.deepEqual(await svc.record({ runId: id, recommendationId: recId, startedMs: t0, endedMs: t0 + 100, status: 'completed' }), { accepted: true })
  }

  // All-push failure (false): rejected, DB/inspect unchanged, retry works.
  failMode = 'false'
  failForRunId = null
  const failedFalse = await svc.review({ recommendationId: recId, outcome: 'accepted' })
  assert.equal(failedFalse.accepted, false)
  assert.equal(failedFalse.updated, 0)
  assert.deepEqual((await svc.inspect({ recommendationId: recId })).map(r => r.reviewOutcome).sort(), [null, null])

  // Partial failure: run-a committed (counted in updated), run-b failed (not counted); inspect agrees with updated.
  failMode = 'throw'
  failForRunId = 'rf-run-b'
  const partial = await svc.review({ recommendationId: recId, outcome: 'accepted' })
  assert.equal(partial.accepted, false)
  assert.equal(partial.updated, 1)
  const afterPartial = await svc.inspect({ recommendationId: recId })
  assert.equal(afterPartial.find(r => r.runId === 'rf-run-a').reviewOutcome, 'accepted')
  assert.equal(afterPartial.find(r => r.runId === 'rf-run-b').reviewOutcome, null)

  // Retry only has remaining work: run-a already at target (no-op), run-b writes once and succeeds.
  failMode = null
  failForRunId = null
  assert.deepEqual(await svc.review({ recommendationId: recId, outcome: 'accepted' }), { accepted: true, updated: 1, truncated: false })
  const finalRows = await svc.inspect({ recommendationId: recId })
  const byId = rows => rows.map(r => [r.runId, r.reviewOutcome]).sort(([a], [b]) => a.localeCompare(b))
  assert.deepEqual(byId(finalRows), [['rf-run-a', 'accepted'], ['rf-run-b', 'accepted']])
  const dbRows = store.query({ view: 'agent-execution', recommendationId: recId, limit: 100 }).rows
  assert.deepEqual(byId(dbRows), [['rf-run-a', 'accepted'], ['rf-run-b', 'accepted']])

  // Write throw on single run never marks success and retry commits (new eventId on each attempt).
  failMode = 'throw'
  const failedThrow = await svc.review({ recommendationId: recId, outcome: 'rework' })
  assert.equal(failedThrow.accepted, false)
  assert.equal(failedThrow.updated, 0)
  assert.deepEqual((await svc.inspect({ recommendationId: recId })).map(r => r.reviewOutcome).sort(), ['accepted', 'accepted'])
  failMode = null
  assert.deepEqual(await svc.review({ recommendationId: recId, outcome: 'rework' }), { accepted: true, updated: 2, truncated: false })
  assert.deepEqual(store.query({ view: 'agent-execution', recommendationId: recId, limit: 100 }).rows.map(r => r.reviewOutcome).sort(), ['rework', 'rework'])
})
