import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'
import { openRoutingStore } from '../routing-store.js'
import { pickRoute, resolvePool } from '../auxiliary.js'
import { parseTaskBinding, parseTaskTarget, validateConfig } from '../policy.js'
import { classify, selectV2 } from '../intelligent-routing.js'

const stop = { type: 'finish', reason: { kind: 'stop' } }
const failure = { type: 'finish', reason: { kind: 'error', failure: { status: 429 } } }
const args = { task: 'review', summary: 'Review deployment', tokens: 9000, tools: true, localOnly: false, images: false }

// Full-plugin fixture mirroring test/routing.test.js so these are integration tests,
// not isolated helpers. Defaults to respectHostAuthorization:false so the configured
// routes are the whole authorization list.
async function fixture(t, config = {}, stream = () => [stop]) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-multi-model-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const logFile = join(dir, 'audit.jsonl')
  const calls = []
  let listener, tool
  const effects = []
  t.after(async () => { for (const off of effects) await off() })
  let stateRoute, outcomeRoute, eventListener
  const root = { id: 'root', header: {}, isOwnSeq: () => true }
  const sessions = new Map([[root.id, root]])
  const ctx = {
    on: (event, cb) => {
      if (event === 'llm/stream') listener = cb
      else if (event === 'session/event') eventListener = cb
    },
    effect: cb => { const off = cb(); if (typeof off === 'function') effects.push(off) },
    inject: (_, callback) => callback({
      webServer: { register: route => {
        if (route.path === '/model-routing/state') stateRoute = route
        else if (route.path === '/model-routing/outcome') outcomeRoute = route
      } },
    }),
    sessions, sessionProjections: { getProjections: session => ({ values: { subagent: session.identity } }) },
    get: () => ({ allowedRoutes: () => [] }),
    llm: { resolveModelInfo: async () => ({}), stream: o => listener(o, () => { calls.push(o); return stream(o) }) },
    tokenMeter: { estimateMessage: () => 4 },
    tools: { register: definition => { tool = definition } }, systemPrompt: { section() {} },
  }
  apply(ctx, { routes: [], respectHostAuthorization: false, logFile, ...config })
  async function records() {
    let payload
    await stateRoute.handler({ url: '/model-routing/state?limit=1000' }, {
      writeHead: status => assert.equal(status, 200), end: body => { payload = JSON.parse(body) },
    }, { principal: { kind: 'owner' } })
    return payload.rows.reverse()
  }
  async function state() {
    let payload
    await stateRoute.handler({ url: '/model-routing/state' }, {
      writeHead: () => {}, end: body => { payload = JSON.parse(body) },
    }, { principal: { kind: 'owner' } })
    return payload
  }
  return { ctx, calls, root, tool, records, state,
    run: o => Array.fromAsync(ctx.llm.stream(Object.freeze(o))),
    execute: (overrides = {}) => tool.execute({ ...args, ...overrides }, { agent: { session: root } }) }
}

// ---------------------------------------------------------------------------
// routes[].enabled
// ---------------------------------------------------------------------------

test('enabled defaults to true, must be an explicit boolean, and is rejected in metadata order', () => {
  validateConfig({ routes: [{ provider: 'p', model: 'm', tier: 'cheap' }] }) // omitted → true
  validateConfig({ routes: [{ provider: 'p', model: 'm', tier: 'cheap', enabled: true }] })
  for (const enabled of ['true', 1, 0, {}, []]) {
    assert.throws(() => validateConfig({ routes: [{ provider: 'p', model: 'm', tier: 'cheap', enabled }] }), /enabled/)
  }
})

test('disabled routes are excluded before any metadata lookup', async () => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 1000, enabled: false }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 }
  const lookedUp = []
  const ctx = { llm: { resolveModelInfo: async (provider, model) => { lookedUp.push(model); return {} } } }
  const pool = await resolvePool(ctx, [a, b], { tokens: 100, images: false, tools: false, localOnly: false },
    [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }])
  assert.deepEqual(pool.map(r => r.model), ['b'])
  assert.deepEqual(lookedUp, ['b']) // disabled route never reaches resolveModelInfo
})

test('an all-disabled strategy cannot re-enter disabled candidates from the pool and audits model-disabled', async t => {
  const routes = [
    { provider: 'p', model: 'a', tier: 'frontier', contextWindow: 1000, enabled: false },
    { provider: 'p', model: 'b', tier: 'frontier', contextWindow: 1000, enabled: false },
  ]
  const f = await fixture(t, { routes, taskModel: { plan: { candidates: ['p/a', 'p/b'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'plan', summary: 'plan', tokens: 100, tools: false })
  assert.equal(out.route, null)
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.ok(rec.rejected.every(r => r.reason === 'model-disabled'))
  assert.equal(rec.selection.actualStrategy, 'priority')
  assert.equal(rec.selection.fallbackUsed, false)
  assert.deepEqual(rec.selection.candidateRejections.map(r => r.reason), ['model-disabled', 'model-disabled'])
})

test('auxiliary retry pool excludes disabled models and audits their exclusion', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', local: true, contextWindow: 16000 }
  const disabled = { provider: 'p', model: 'disabled', tier: 'cheap', local: true, contextWindow: 16000, enabled: false }
  const c = { provider: 'p', model: 'c', tier: 'cheap', local: true, contextWindow: 16000 }
  const f = await fixture(t, { routeAuxiliary: true, routes: [a, disabled, c] }, o => o.model === 'a' ? [failure] : [stop])
  assert.deepEqual(await f.run({ sessionId: 'root', purpose: 'session-title', messages: [] }), [stop])
  assert.deepEqual(f.calls.map(o => o.model), ['a', 'c']) // disabled never dispatched
  const attempts = (await f.records()).filter(r => r.kind === 'auxiliary')
  assert.equal(attempts.length, 2)
  assert.ok(attempts[0].rejected.some(r => r.provider === 'p' && r.model === 'disabled' && r.reason === 'model-disabled'))
})

// ---------------------------------------------------------------------------
// strategy schema validation
// ---------------------------------------------------------------------------

test('strategy bindings validate enums, emptiness, duplicates, references and mixed shapes', () => {
  const routes = [{ provider: 'p', model: 'a', tier: 'cheap' }, { provider: 'p', model: 'b', tier: 'cheap' }]
  validateConfig({ routes, taskModel: { plan: { candidates: ['p/a', { provider: 'p', model: 'b' }], strategy: 'priority', fallback: 'eligible' } } })
  assert.throws(() => validateConfig({ routes, taskModel: { plan: { candidates: ['p/a'], strategy: 'bogus', fallback: 'none' } } }), /taskModel/)
  assert.throws(() => validateConfig({ routes, taskModel: { plan: { candidates: ['p/a'], strategy: 'priority', fallback: 'bogus' } } }), /taskModel/)
  assert.throws(() => validateConfig({ routes, taskModel: { plan: { candidates: [], strategy: 'priority', fallback: 'none' } } }), /taskModel/)
  assert.throws(() => validateConfig({ routes, taskModel: { plan: { candidates: ['p/a', 'p/a'], strategy: 'priority', fallback: 'none' } } }), /taskModel/)
  assert.throws(() => validateConfig({ routes, taskModel: { plan: { candidates: ['p/missing'], strategy: 'priority', fallback: 'none' } } }), /taskModel/)
  assert.throws(() => validateConfig({ routes, taskModel: { plan: { provider: 'p', model: 'a', candidates: ['p/a'], strategy: 'priority', fallback: 'none' } } }), /taskModel/)
  // A legacy pin with a missing route reference remains valid at config time (runtime pin-not-configured).
  validateConfig({ routes, taskModel: { plan: 'p/missing' } })
  // Slash model ids survive: only the first '/' splits.
  const slash = { provider: 'x', model: 'vendor/model', tier: 'cheap' }
  validateConfig({ routes: [...routes, slash], taskModel: { plan: { candidates: ['x/vendor/model'], strategy: 'ranked', fallback: 'none' } } })
  assert.deepEqual(parseTaskBinding({ candidates: ['x/vendor/model'], strategy: 'ranked', fallback: 'none' }).candidates,
    [{ provider: 'x', model: 'vendor/model' }])
})

// ---------------------------------------------------------------------------
// V1 priority/ranked/eligible/none
// ---------------------------------------------------------------------------

test('V1 priority selects the first in-pool candidate in configured order, not pool order', async () => {
  const pool = [
    { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 },
    { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 1000 },
  ]
  const base = { task: 'summary', summary: 'x', tokens: 100, tools: false, localOnly: false, images: false }
  const d = await pickRoute(pool, { ...base, taskModel: { summary: { candidates: ['p/a', 'p/b'], strategy: 'priority', fallback: 'none' } } }, false)
  assert.equal(d.route.model, 'a')
  assert.equal(d.selection.actualStrategy, 'priority')
  assert.equal(d.selection.fallbackUsed, false)
})

test('V1 ranked behaves as list order', async () => {
  const pool = [
    { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 },
    { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 1000 },
  ]
  const d = await pickRoute(pool, { task: 'summary', summary: 'x', tokens: 100, tools: false, localOnly: false, images: false,
    taskModel: { summary: { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'none' } } }, false)
  assert.equal(d.route.model, 'a')
  assert.equal(d.selection.actualStrategy, 'priority') // V1 ranked still walks list order
  assert.equal(d.selection.configuredStrategy, 'ranked') // but the configured strategy stays ranked
})

test('eligible fallback runs the tier engine over the remaining pool only after candidates exhaust', async () => {
  const pool = [
    { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 },
    { provider: 'p', model: 'c', tier: 'frontier', contextWindow: 1000 },
  ]
  const d = await pickRoute(pool, { task: 'summary', summary: 'x', tokens: 100, tools: false, localOnly: false, images: false,
    taskModel: { summary: { candidates: ['p/a'], strategy: 'priority', fallback: 'eligible' } } }, false)
  assert.equal(d.route.model, 'b') // summary floor = cheap
  assert.equal(d.selection.fallbackUsed, true)
  assert.equal(d.selection.actualStrategy, 'tier')
})

test('none fallback returns null without any pool-out', async () => {
  const pool = [{ provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 }]
  const d = await pickRoute(pool, { task: 'summary', summary: 'x', tokens: 100, tools: false, localOnly: false, images: false,
    taskModel: { summary: { candidates: ['p/a'], strategy: 'priority', fallback: 'none' } } }, false)
  assert.equal(d.route, null)
  assert.equal(d.selection.fallbackUsed, false)
  assert.equal(d.selection.actualStrategy, 'priority') // fallback:none is not a strategy
})

test('no binding keeps the existing tier-rule behavior', async () => {
  const pool = [
    { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 },
    { provider: 'p', model: 'c', tier: 'frontier', contextWindow: 1000 },
  ]
  const d = await pickRoute(pool, { task: 'summary', summary: 'x', tokens: 100, tools: false, localOnly: false, images: false,
    taskModel: {} }, false)
  assert.equal(d.reason, 'tier-rule')
  assert.equal(d.route.model, 'b')
})

// ---------------------------------------------------------------------------
// V2 selectV2
// ---------------------------------------------------------------------------

const facts = () => ({ endpoints: {}, feedback: {}, previous: null })

test('V2 ranked only ranks candidates, applies tier/quality gates, and never treats the group as a pin', () => {
  const routes = [
    { provider: 'p', model: 'good', tier: 'frontier', capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 } },
    { provider: 'p', model: 'bad', tier: 'cheap', capabilities: { review: 20, reasoning: 20, coding: 20, context: 20 } },
    { provider: 'p', model: 'outside', tier: 'frontier', capabilities: { review: 99, reasoning: 99, coding: 99, context: 99 } },
  ]
  const req = { task: 'review', tokens: 9000, binding: { kind: 'strategy',
    candidates: [{ provider: 'p', model: 'good' }, { provider: 'p', model: 'bad' }], strategy: 'ranked', fallback: 'none' } }
  const out = selectV2(routes, req, classify(args), facts(), {})
  assert.equal(out.route.model, 'good') // 'outside' (99) is not a candidate
  assert.equal(out.selection.actualStrategy, 'ranked')
  assert.equal(out.selection.fallbackUsed, false)
  const bad = out.ranking.find(r => r.model === 'bad')
  assert.ok(bad.reasons.includes('quality'))
  assert.ok(bad.reasons.includes('tier'))
})

test('V2 priority exempts tier/quality/rework gates but still enforces structured output', () => {
  const routes = [
    { provider: 'p', model: 'first', tier: 'cheap', capabilities: { review: 10, reasoning: 10, coding: 10, context: 10 } },
    { provider: 'p', model: 'second', tier: 'cheap', capabilities: { review: 10, reasoning: 10, coding: 10, context: 10 }, structuredOutput: true },
  ]
  const binding = { kind: 'strategy', candidates: [{ provider: 'p', model: 'first' }, { provider: 'p', model: 'second' }], strategy: 'priority', fallback: 'none' }
  const plain = selectV2(routes, { task: 'review', tokens: 9000, binding }, classify(args), facts(), {})
  assert.equal(plain.route.model, 'first') // low quality + cheap tier are exempt for priority
  const structured = selectV2(routes, { task: 'review', tokens: 9000, structuredOutput: true, binding }, classify(args), facts(), {})
  assert.equal(structured.route.model, 'second') // hard constraint still binds
})

test('V2 eligible fallback ranks the remaining pool after candidates exhaust', () => {
  const routes = [
    { provider: 'p', model: 'alt1', tier: 'cheap', capabilities: { review: 60, reasoning: 60, coding: 60, context: 60 } },
    { provider: 'p', model: 'alt2', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
  ]
  const req = { task: 'review', tokens: 9000, binding: { kind: 'strategy',
    candidates: [{ provider: 'p', model: 'missing' }], strategy: 'priority', fallback: 'eligible' } }
  const out = selectV2(routes, req, classify(args), facts(), {})
  assert.equal(out.route.model, 'alt2')
  assert.equal(out.selection.fallbackUsed, true)
  assert.equal(out.selection.actualStrategy, 'tier')
})

test('V2 none fallback returns null without pool-out', () => {
  const routes = [{ provider: 'p', model: 'alt', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }]
  const req = { task: 'review', tokens: 9000, binding: { kind: 'strategy',
    candidates: [{ provider: 'p', model: 'missing' }], strategy: 'ranked', fallback: 'none' } }
  const out = selectV2(routes, req, classify(args), facts(), {})
  assert.equal(out.route, null)
  assert.equal(out.selection.fallbackUsed, false)
  assert.equal(out.selection.actualStrategy, 'ranked')
})

test('strictModel filters both candidates and pool-out without bypass', () => {
  const routes = [
    { provider: 'p', model: 'a', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'p', model: 'b', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
  ]
  // Candidate 'a' fails strictModel (strict=b), eligible fallback reaches 'b' which passes strict.
  const req = { task: 'review', tokens: 9000, strictModel: { provider: 'p', model: 'b' },
    binding: { kind: 'strategy', candidates: [{ provider: 'p', model: 'a' }], strategy: 'priority', fallback: 'eligible' } }
  assert.equal(selectV2(routes, req, classify(args), facts(), {}).route.model, 'b')
  // strict=a: candidate 'a' passes and wins; a mismatched pool-out would fail strict anyway.
  const req2 = { task: 'review', tokens: 9000, strictModel: { provider: 'p', model: 'a' },
    binding: { kind: 'strategy', candidates: [{ provider: 'p', model: 'a' }], strategy: 'priority', fallback: 'eligible' } }
  assert.equal(selectV2(routes, req2, classify(args), facts(), {}).route.model, 'a')
})

// ---------------------------------------------------------------------------
// V1 / v2-shadow / v2-active and activeTasks
// ---------------------------------------------------------------------------

test('V2 shadow returns the V1 decision while active adopts the V2 selection', async t => {
  const routes = [
    { provider: 'p', model: 'a', tier: 'frontier', tools: true, contextWindow: 32000, capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'p', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000, capabilities: { review: 99, reasoning: 99, coding: 99, context: 99 } },
  ]
  const binding = { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'none' }
  const shadow = await fixture(t, { routes, engineVersion: 'v2-shadow', taskModel: { review: binding } })
  const s = await shadow.execute()
  assert.equal(s.route.model, 'a') // V1 decision: first candidate in list order
  const rec = (await shadow.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.v2.route.model, 'b') // V2 comparison: ranked picks higher quality
  assert.equal(rec.v2.mode, 'shadow')

  const active = await fixture(t, { routes, engineVersion: 'v2-active', taskModel: { review: binding } })
  assert.equal((await active.execute()).route.model, 'b')
})

test('v2-active outside activeTasks still returns the V1 decision with a shadow comparison', async t => {
  const routes = [
    { provider: 'p', model: 'a', tier: 'frontier', tools: true, contextWindow: 32000, capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'p', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000, capabilities: { review: 99, reasoning: 99, coding: 99, context: 99 } },
  ]
  const f = await fixture(t, { routes, engineVersion: 'v2-active', v2: { activeTasks: ['plan'] },
    taskModel: { review: { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'none' } } })
  const out = await f.execute()
  assert.equal(out.reason, 'task-rule')
  assert.equal(out.route.model, 'a')
  assert.ok(!('engineVersion' in out)) // shadow-like output
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.v2.mode, 'shadow')
})

// ---------------------------------------------------------------------------
// editModels: old soft preference, new strategy, taskModel.edit precedence
// ---------------------------------------------------------------------------

test('old editModels pin stays a hard V1 pin but only a soft V2 preference', async t => {
  const flash = { provider: 'p', model: 'flash', tier: 'cheap', tools: true, contextWindow: 64000,
    capabilities: { coding: 40, tools: 40, debugging: 40, reasoning: 40, planning: 40, context: 40, instructions: 40 } }
  const pro = { provider: 'p', model: 'pro', tier: 'frontier', tools: true, contextWindow: 128000,
    capabilities: { coding: 95, tools: 95, debugging: 95, reasoning: 95, planning: 95, context: 95, instructions: 95 } }
  const f = await fixture(t, { routes: [flash, pro], engineVersion: 'v2-shadow', editModels: { routine: 'p/flash', complex: 'p/pro' } })
  const out = await f.execute({ task: 'edit', summary: '修复 README 的错别字' })
  assert.equal(out.route.model, 'flash') // V1 pin, task-rule
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.v2.route.model, 'pro') // soft preference cannot override tier/quality gates
  assert.equal(rec.v2.selection.configuredStrategy, null) // old editModels = no strategy binding
})

test('new editModels strategy binds candidates as a hard constraint', async t => {
  const flash = { provider: 'p', model: 'flash', tier: 'cheap', contextWindow: 64000 }
  const high = { provider: 'p', model: 'high', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [flash, high], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/flash', 'p/high'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/high'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'edit', summary: '修复 README 的错别字', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'flash') // routine priority: first candidate
  assert.equal(out.editScope, 'routine')
})

test('taskModel.edit overrides editModels and never enters editScope inference', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 64000 }
  const c = { provider: 'p', model: 'c', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [a, b, c], engineVersion: 'v2-active',
    taskModel: { edit: { candidates: ['p/a'], strategy: 'priority', fallback: 'none' } },
    editModels: { routine: { candidates: ['p/b'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/c'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'edit', summary: '跨三个模块重构并补齐回滚测试', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'a') // taskModel.edit wins
  assert.ok(!('editScope' in out)) // no scope inferred when taskModel.edit is set
})

// ---------------------------------------------------------------------------
// R1: inferred edit — editModels applies to the FINAL classified task, not just
// an explicit caller task='edit'. An unknown/design/review summary that signals
// change production must bind the same edit strategy as an explicit edit.
// ---------------------------------------------------------------------------

test('inferred edit (unknown task) binds editModels exactly like an explicit edit', async t => {
  const restricted = { provider: 'p', model: 'restricted', tier: 'frontier', contextWindow: 64000, enabled: false }
  const other = { provider: 'p', model: 'other', tier: 'frontier', contextWindow: 64000 }
  const editModels = { routine: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' },
    complex: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' } }
  for (const [scope, summary] of [['routine', '修改 README 拼写'], ['complex', '跨模块重构数据库迁移']]) {
    for (const task of ['edit', 'unknown']) {
      const f = await fixture(t, { routes: [restricted, other], engineVersion: 'v2-active', editModels })
      const out = await f.execute({ task, summary, tools: false, tokens: 100 })
      assert.equal(out.route, null, scope + '/' + task + ' must not escape the restricted candidate')
      assert.equal(out.reason, 'v2-no-eligible-route')
      assert.equal(out.editScope, scope)
      assert.equal(out.editScopeSource, 'summary')
      assert.equal(out.executionState.task, 'edit')
      assert.equal(out.executionState.editScope, scope)
      assert.equal(out.executionState.candidates.excluded['model-disabled'], 1)
      assert.equal(out.diagnostics.candidates.excluded['model-disabled'], 1)
    }
  }
})

test('inferred edit selects the enabled editModels candidate per scope', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [a, b], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/a'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/b'], strategy: 'priority', fallback: 'none' } } })
  const routine = await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })
  assert.equal(routine.route.model, 'a')
  assert.equal(routine.editScope, 'routine')
  const complex = await f.execute({ task: 'unknown', summary: '跨模块重构数据库迁移', tools: false, tokens: 100 })
  assert.equal(complex.route.model, 'b')
  assert.equal(complex.editScope, 'complex')
})

test('inferred edit with fallback eligible reaches the remaining eligible pool', async t => {
  const restricted = { provider: 'p', model: 'restricted', tier: 'frontier', contextWindow: 64000, enabled: false }
  const alt = { provider: 'p', model: 'alt', tier: 'frontier', contextWindow: 64000 }
  const f = await fixture(t, { routes: [restricted, alt], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'eligible' },
      complex: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'eligible' } } })
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'alt')
  assert.equal(out.editScope, 'routine')
  assert.equal(out.executionState.fallbackUsed, true)
})

test('role-derived edit applies editModels without an edit keyword in the summary', async t => {
  const restricted = { provider: 'p', model: 'restricted', tier: 'frontier', contextWindow: 64000, enabled: false }
  const other = { provider: 'p', model: 'other', tier: 'frontier', contextWindow: 64000 }
  const f = await fixture(t, { routes: [restricted, other], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'unknown', role: 'executor', summary: 'Fix a typo in the README', tools: false, tokens: 100 })
  assert.equal(out.route, null)
  assert.equal(out.editScope, 'routine')
  assert.equal(out.executionState.task, 'edit')
})

test('taskModel.edit overrides editModels for an inferred unknown-task edit', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [a, b], engineVersion: 'v2-active',
    taskModel: { edit: { candidates: ['p/a'], strategy: 'priority', fallback: 'none' } },
    editModels: { routine: { candidates: ['p/b'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/b'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'a') // taskModel.edit wins over editModels
  assert.ok(!('editScope' in out)) // no scope inferred when taskModel.edit is set
})

test('a strict endpoint overrides the inferred edit binding through the eligible fallback', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'mid', contextWindow: 64000, capabilities: {coding:95,tools:95,debugging:95,reasoning:95,planning:95,context:95,instructions:95} }
  const f = await fixture(t, { routes: [a, b], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/a'], strategy: 'priority', fallback: 'eligible' },
      complex: { candidates: ['p/a'], strategy: 'priority', fallback: 'eligible' } } })
  // The inferred edit binding prefers p/a, but the strict endpoint forces p/b:
  // p/a fails strict-model, the eligible fallback reaches p/b which passes it.
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', strictModel: { provider: 'p', model: 'b' }, tools: false, tokens: 100 })
  assert.equal(out.route.model, 'b')
  assert.equal(out.editScope, 'routine')
  assert.equal(out.pinStatus, 'applied')
  assert.equal(out.executionState.fallbackUsed, true)
})

test('strictModel cannot bypass the edit tier floor during eligible fallback', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [a, b], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/a'], strategy: 'priority', fallback: 'eligible' },
      complex: { candidates: ['p/a'], strategy: 'priority', fallback: 'eligible' } } })
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', strictModel: { provider: 'p', model: 'b' }, tools: false, tokens: 100 })
  assert.equal(out.route,null)
  assert.ok(out.diagnostics.candidates.excluded.tier)
})

test('classify resolves change-producing design/review summaries to edit', () => {
  assert.equal(classify({ task: 'unknown', summary: '设计界面并实现登录模块' }).task, 'edit')
  assert.equal(classify({ task: 'unknown', summary: '审查并重构认证逻辑' }).task, 'edit')
  assert.equal(classify({ task: 'unknown', summary: 'Review UI design' }).task, 'review') // inspection only
  assert.equal(classify({ task: 'unknown', summary: '交互设计' }).task, 'design') // design only
  assert.equal(classify({ task: 'edit', summary: 'Review UI design' }).task, 'edit') // caller task authoritative
})

test('classify treats a bare edit keyword as a mention, not the primary action', () => {
  // A noun mention of an edit keyword must not override the leading verb.
  assert.equal(classify({ task: 'unknown', summary: 'review the implementation' }).task, 'review')
  assert.equal(classify({ task: 'unknown', summary: 'plan the refactor' }).task, 'plan')
  // A coordinated compound action still resolves to edit.
  assert.equal(classify({ task: 'unknown', summary: 'design and implement the login' }).task, 'edit')
  assert.equal(classify({ task: 'unknown', summary: 'review and refactor the parser' }).task, 'edit')
  // The explicit role is preferred over the summary.
  assert.equal(classify({ task: 'unknown', summary: 'review the implementation', role: 'executor' }).task, 'edit')
})

test('shadow keeps the V1 winner while V2 comparison applies the inferred edit binding', async t => {
  const restricted = { provider: 'p', model: 'restricted', tier: 'frontier', contextWindow: 64000, enabled: false }
  const other = { provider: 'p', model: 'other', tier: 'frontier', contextWindow: 64000 }
  const f = await fixture(t, { routes: [restricted, other], engineVersion: 'v2-shadow',
    editModels: { routine: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'other') // V1 unknown → tier rule picks the eligible frontier model
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.v2.mode, 'shadow')
  assert.equal(rec.v2.route, null) // V2 comparison restricted to the disabled candidate
})

test('replay reproduces the inferred edit binding offline', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-inferred-replay-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const restricted = { provider: 'p', model: 'restricted', tier: 'frontier', contextWindow: 64000, enabled: false }
  const other = { provider: 'p', model: 'other', tier: 'frontier', contextWindow: 64000 }
  const f = await fixture(t, { databasePath, routes: [restricted, other], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' } } })
  assert.equal((await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })).route, null)
  const { execFileSync } = await import('node:child_process')
  const rows = execFileSync(process.execPath, [join(import.meta.dirname,'..','replay.js'), databasePath, 'recorded'], { encoding: 'utf8' })
    .trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].changed, false)
  assert.equal(rows[0].recorded, null)
  assert.equal(rows[0].replayed, null)
})

// ---------------------------------------------------------------------------
// R1/R2 contract: task unification, null-result diagnostics, declared editScope,
// selected-vs-executed evidence.
// ---------------------------------------------------------------------------

test('an inferred edit reports effective task, requestTask and summary consistently across tool/owner/replay', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [a, b], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/a'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/b'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'a')
  assert.equal(out.task, 'edit')             // effective task, not the summary
  assert.equal(out.requestTask, 'unknown')   // original caller task kept separately
  assert.equal(out.summary, '修改 README 拼写')
  assert.equal(out.diagnostics.task, 'edit')
  assert.equal(out.diagnostics.inputTask, 'unknown')
  assert.equal(out.diagnostics.engine, 'v2')
  // The raw persisted snapshot carries the same unification.
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.task, 'edit')
  assert.equal(rec.requestTask, 'unknown')
  assert.equal(rec.summary, '修改 README 拼写')
  assert.deepEqual(rec.diagnostics, out.diagnostics)
  // The owner projection reads the same persisted snapshot.
  const d = (await f.state()).delegations[0]
  assert.equal(d.task, 'edit')
  assert.equal(d.requestTask, 'unknown')
  assert.equal(d.summary, '修改 README 拼写')
  assert.equal(d.diagnostics.task, 'edit')
  assert.equal(d.diagnostics.inputTask, 'unknown')
})

test('a declared editScope is preferred for an inferred unknown-task edit', async t => {
  const a = { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 64000 }
  const b = { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 64000 }
  const f = await fixture(t, { routes: [a, b], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/a'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/b'], strategy: 'priority', fallback: 'none' } } })
  // The summary alone would infer 'routine'; the declared scope must win.
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', editScope: 'complex', tools: false, tokens: 100 })
  assert.equal(out.route.model, 'b')
  assert.equal(out.editScope, 'complex')
  assert.equal(out.editScopeSource, 'caller')
})

test('a null v2-active decision exposes a full diagnostics contract', async t => {
  const restricted = { provider: 'p', model: 'restricted', tier: 'frontier', contextWindow: 64000, enabled: false }
  const other = { provider: 'p', model: 'other', tier: 'frontier', contextWindow: 64000 }
  const f = await fixture(t, { routes: [restricted, other], engineVersion: 'v2-active',
    editModels: { routine: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' },
      complex: { candidates: ['p/restricted'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute({ task: 'unknown', summary: '修改 README 拼写', tools: false, tokens: 100 })
  assert.equal(out.route, null)
  assert.equal(out.reason, 'v2-no-eligible-route')
  assert.equal(out.diagnostics.engine, 'v2')
  assert.equal(out.diagnostics.task, 'edit')
  assert.equal(out.diagnostics.inputTask, 'unknown')
  assert.deepEqual(out.diagnostics.binding, { source: 'strategy', candidates: [{ provider: 'p', model: 'restricted' }],
    strategy: 'priority', fallback: 'none' })
  assert.deepEqual(out.diagnostics.candidates, { total: 2, eligible: 1, excluded: { 'model-disabled': 1 } })
  assert.equal(out.diagnostics.recommended, null)
})

test('a selected route is never reported as executed without a delegation-executed record', async t => {
  const local = { provider: 'local', model: 'a', tier: 'cheap', local: true, contextWindow: 16000 }
  const strong = { provider: 'cloud', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000 }
  const f = await fixture(t, { routes: [local, strong], engineVersion: 'v2-shadow' })
  const out = await f.execute({ task: 'review', summary: 'Review deployment', tools: true, tokens: 9000 })
  assert.equal(out.route.model, 'b') // selected/recommended
  const d = (await f.state()).delegations[0]
  assert.equal(d.route.model, 'b')  // recommended stays separate
  assert.equal(d.executed, null)    // no delegation-executed evidence → not executed
})

// ---------------------------------------------------------------------------
// state / delegations new fields + old-record safety
// ---------------------------------------------------------------------------

test('state exposes enabled flags, route counts and structured bindings', async t => {
  const routes = [
    { provider: 'p', model: 'a', tier: 'cheap', contextWindow: 1000, enabled: false },
    { provider: 'p', model: 'b', tier: 'cheap', contextWindow: 1000 },
  ]
  const f = await fixture(t, { routes, taskModel: { plan: { candidates: ['p/b'], strategy: 'ranked', fallback: 'none' } } })
  const s = await f.state()
  assert.equal(s.routesConfigured, 2)
  assert.equal(s.routesEnabled, 1)
  assert.deepEqual(s.routes.map(r => r.enabled), [false, true])
  assert.deepEqual(s.taskModel.plan, { candidates: ['p/b'], strategy: 'ranked', fallback: 'none' })
})

test('delegations return a null selection and empty rejected list for old records', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-old-rec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = await openRoutingStore(join(dir, 'routing.sqlite3'), join(dir, 'legacy.jsonl'), undefined)
  t.after(() => store.close())
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid', task: 'review', summary: 'x', reason: 'tier-rule', route: { provider: 'p', model: 'b' }, policyId: 'pol' })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.selection, null)
  assert.deepEqual(d.rejected, [])
})

// ---------------------------------------------------------------------------
// replay: schemaVersion 2 and legacy
// ---------------------------------------------------------------------------

test('replay reproduces strategy selection across recorded/learn/static', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-strategy-replay-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const routes = [
    { provider: 'p', model: 'a', tier: 'frontier', tools: true, contextWindow: 32000, capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'p', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000, capabilities: { review: 99, reasoning: 99, coding: 99, context: 99 } },
  ]
  const f = await fixture(t, { databasePath, routes, engineVersion: 'v2-active',
    taskModel: { review: { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'eligible' } } })
  assert.equal((await f.execute()).route.model, 'b')
  const { execFileSync } = await import('node:child_process')
  for (const variant of ['recorded', 'learn', 'static']) {
    const rows = execFileSync(process.execPath, [join(import.meta.dirname,'..','replay.js'), databasePath, variant], { encoding: 'utf8' }).trim().split('\n').map(JSON.parse)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].changed, false, variant + ' replay unchanged')
    assert.deepEqual(rows[0].replayed, { provider: 'p', model: 'b' })
  }
})

test('legacy replay records without schemaVersion keep the single-pin rank path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-legacy-replay-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'test.sqlite3')
  const store = await openRoutingStore(databasePath, join(dir, 'legacy.jsonl'), undefined)
  const candidates = [
    { provider: 'p', model: 'x', tier: 'cheap', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'p', model: 'y', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
  ]
  store.insert({ id: 'legacy-rec', time: new Date().toISOString(), sessionId: 'root', kind: 'delegation-recommendation',
    recommendationId: null, policyId: 'legacy',
    v2: { route: { provider: 'p', model: 'x' }, mode: 'shadow', baseline: null, ranking: [], rejected: [] },
    replay: { candidates, request: { task: 'review', tokens: 9000, taskModel: { review: 'p/x' } },
      profile: { task: 'review', complexity: 'medium', role: null, project: null },
      facts: { endpoints: {}, feedback: {}, previous: null }, settings: {}, now: Date.now() } })
  store.close()
  const { execFileSync } = await import('node:child_process')
  const rows = execFileSync(process.execPath, [join(import.meta.dirname,'..','replay.js'), databasePath], { encoding: 'utf8' }).trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].changed, false)
  assert.deepEqual(rows[0].replayed, { provider: 'p', model: 'x' }) // single pin exempts the cheap tier
})

// ---------------------------------------------------------------------------
// audit: legacy pin fallbackUsed/actualStrategy, candidateRejections accuracy
// ---------------------------------------------------------------------------

test('legacy pin V1 audits hit as priority/false and pool-out as tier/true with real reasons', async t => {
  const pin = { provider: 'p', model: 'pin', tier: 'frontier', tools: true, contextWindow: 32000 }
  const alt = { provider: 'p', model: 'alt', tier: 'frontier', tools: true, contextWindow: 32000 }

  // Hit: pin is eligible → task-rule, priority, no fallback, no rejections.
  const hit = await fixture(t, { routes: [pin, alt], taskModel: { review: 'p/pin' } })
  const h = await hit.execute()
  assert.equal(h.route.model, 'pin')
  assert.equal(h.reason, 'task-rule')
  const hitRec = (await hit.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(hitRec.selection.actualStrategy, 'priority')
  assert.equal(hitRec.selection.fallbackUsed, false)
  assert.deepEqual(hitRec.selection.candidateRejections, [])
  assert.equal(hitRec.pinStatus, 'applied')
  assert.deepEqual(hitRec.requestedModel, { provider: 'p', model: 'pin' })

  // Disabled pin → tier over the remaining pool with a real model-disabled reason.
  const disabled = await fixture(t, { routes: [{ ...pin, enabled: false }, alt], taskModel: { review: 'p/pin' } })
  const d = await disabled.execute()
  assert.equal(d.route.model, 'alt')
  const disRec = (await disabled.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(disRec.selection.actualStrategy, 'tier')
  assert.equal(disRec.selection.fallbackUsed, true)
  assert.deepEqual(disRec.selection.candidateRejections.map(r => r.reason), ['model-disabled'])
  assert.equal(disRec.pinStatus, 'model-disabled')

  // Other hard-constraint rejection (context too small) → tier/true.
  const small = await fixture(t, { routes: [{ ...pin, contextWindow: 10 }, alt], taskModel: { review: 'p/pin' } })
  const sm = await small.execute()
  assert.equal(sm.route.model, 'alt')
  const smallRec = (await small.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(smallRec.selection.actualStrategy, 'tier')
  assert.equal(smallRec.selection.fallbackUsed, true)
  assert.deepEqual(smallRec.selection.candidateRejections.map(r => r.reason), ['context-too-small'])

  // Missing route reference → pin-not-configured.
  const missing = await fixture(t, { routes: [alt], taskModel: { review: 'p/pin' } })
  const m = await missing.execute()
  assert.equal(m.route.model, 'alt')
  const missRec = (await missing.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(missRec.selection.actualStrategy, 'tier')
  assert.equal(missRec.selection.fallbackUsed, true)
  assert.deepEqual(missRec.selection.candidateRejections, [{ provider: 'p', model: 'pin', reason: 'pin-not-configured' }])
  assert.equal(missRec.pinStatus, 'pin-not-configured')

  // Eligible fallback attempted but no route remains → still tier/true.
  const none = await fixture(t, { routes: [{ ...pin, enabled: false }], taskModel: { review: 'p/pin' } })
  const n = await none.execute()
  assert.equal(n.route, null)
  const noneRec = (await none.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(noneRec.selection.actualStrategy, 'tier')
  assert.equal(noneRec.selection.fallbackUsed, true)
  assert.deepEqual(noneRec.selection.candidateRejections.map(r => r.reason), ['model-disabled'])
})

test('legacy pin V2 active audits hit as priority/false and disabled as tier/true', async t => {
  const pin = { provider: 'p', model: 'pin', tier: 'frontier', tools: true, contextWindow: 32000,
    capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }
  const alt = { provider: 'p', model: 'alt', tier: 'frontier', tools: true, contextWindow: 32000,
    capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 } }
  const v2 = { activeTasks: ['review'] }

  const hit = await fixture(t, { engineVersion: 'v2-active', v2, routes: [pin, alt], taskModel: { review: 'p/pin' } })
  const h = await hit.execute()
  assert.equal(h.route.model, 'pin')
  const hitRec = (await hit.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(hitRec.selection.actualStrategy, 'priority')
  assert.equal(hitRec.selection.fallbackUsed, false)
  assert.deepEqual(hitRec.selection.candidateRejections, [])

  const disabled = await fixture(t, { engineVersion: 'v2-active', v2, routes: [{ ...pin, enabled: false }, alt], taskModel: { review: 'p/pin' } })
  const d = await disabled.execute()
  assert.equal(d.route.model, 'alt')
  const disRec = (await disabled.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(disRec.selection.actualStrategy, 'tier')
  assert.equal(disRec.selection.fallbackUsed, true)
  assert.deepEqual(disRec.selection.candidateRejections.map(r => r.reason), ['model-disabled'])
})

test('selectV2 legacy pin: hit is priority/false, miss is tier/true even with no route', () => {
  const pin = { provider: 'p', model: 'pin', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }
  const alt = { provider: 'p', model: 'alt', tier: 'frontier', capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 } }
  const req = { task: 'review', tokens: 9000, binding: { kind: 'pin', provider: 'p', model: 'pin' } }

  const hit = selectV2([pin, alt], req, classify(args), facts(), {})
  assert.equal(hit.route.model, 'pin')
  assert.equal(hit.selection.actualStrategy, 'priority')
  assert.equal(hit.selection.fallbackUsed, false)

  const miss = selectV2([alt], req, classify(args), facts(), {})
  assert.equal(miss.route.model, 'alt')
  assert.equal(miss.selection.actualStrategy, 'tier')
  assert.equal(miss.selection.fallbackUsed, true)

  const none = selectV2([], req, classify(args), facts(), {})
  assert.equal(none.route, null)
  assert.equal(none.selection.actualStrategy, 'tier')
  assert.equal(none.selection.fallbackUsed, true)
})

test('candidateRejections omits eligible candidates that were simply not selected', async t => {
  const a = { provider: 'p', model: 'a', tier: 'frontier', tools: true, contextWindow: 32000 }
  const b = { provider: 'p', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000 }
  const f = await fixture(t, { routes: [a, b],
    taskModel: { review: { candidates: ['p/a', 'p/b'], strategy: 'priority', fallback: 'none' } } })
  const out = await f.execute()
  assert.equal(out.route.model, 'a') // first candidate wins
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  // 'b' was eligible but not selected: it must not be fabricated as a rejection.
  assert.deepEqual(rec.selection.candidateRejections, [])
})

test('candidateRejections records real V2 ranking reasons such as strict-model', async t => {
  const a = { provider: 'p', model: 'a', tier: 'frontier', tools: true, contextWindow: 32000,
    capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }
  const b = { provider: 'p', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000,
    capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }
  const f = await fixture(t, { engineVersion: 'v2-active', v2: { activeTasks: ['review'] }, routes: [a, b],
    taskModel: { review: { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'none' } } })
  const out = await f.execute({ strictModel: { provider: 'p', model: 'a' } })
  assert.equal(out.route.model, 'a') // only 'a' matches strictModel
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.selection.actualStrategy, 'ranked')
  assert.deepEqual(rec.selection.candidateRejections.map(r => r.reason), ['strict-model'])
})

test('candidateRejections records a real cooldown reason for the cooled endpoint', async t => {
  const a = { provider: 'p', model: 'a', tier: 'frontier', tools: true, contextWindow: 32000,
    capabilities: { review: 99, reasoning: 99, coding: 99, context: 99 } }
  const b = { provider: 'p', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000,
    capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }
  const f = await fixture(t, { engineVersion: 'v2-active', v2: { activeTasks: ['review'] }, routes: [a, b],
    taskModel: { review: { candidates: ['p/a', 'p/b'], strategy: 'ranked', fallback: 'none' } } },
    o => o.model === 'a' ? [failure] : [stop])
  // Cool down 'a' by observing a 429 on it before the decision.
  await f.run({ sessionId: 'root', provider: 'p', model: 'a', messages: [] })
  const out = await f.execute()
  assert.equal(out.route.model, 'b') // 'a' is cooled down
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  const aRej = rec.selection.candidateRejections.find(r => r.model === 'a')
  assert.equal(aRej.reason, 'cooldown')
})

test('workflow advice stays optional and cannot relax locality or override a decision',async t=>{
  const f=await fixture(t,{routes:[{provider:'p',model:'a',tier:'frontier',tools:true,contextWindow:64000}]})
  f.ctx.get = key => key === 'workflowExecution' ? { inspect:async sid=>({pauseDelegation:sid==='root'}) } : null
  const result=await f.execute({workId:'R1'})
  assert.equal(result.advice.usage.pauseDelegation,true)
  assert.equal(result.route.model,'a')
  const local=await f.execute({localOnly:true})
  assert.equal(local.route,null)
  assert.match(local.advice.locality,/check-caller/)
  f.ctx.get = () => ({inspect:async()=>{throw Error('offline')}})
  assert.equal((await f.execute()).route.model,'a')
  await assert.rejects(f.execute({workId:'secret body'}),/workId/)
})

test('history advice needs completed source-confirmed verdicts of the matching revision',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'dsh-history-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const databasePath=join(dir,'routing.sqlite3')
  const store=await openRoutingStore(databasePath,join(dir,'legacy.jsonl'))
  const route={provider:'p',model:'a'}
  for(let i=0;i<5;i++){
    const base={time:new Date().toISOString(),recommendationId:'rec'+i,sessionId:'root'}
    store.insert({...base,id:'r'+i,kind:'delegation-recommendation',task:'review',route})
    store.insert({...base,id:'x'+i,kind:'delegation-executed',executed:route,revision:'v1',sessionId:'c'+i,parentSessionId:'root'})
    store.insert({...base,id:'t'+i,kind:'delegation-turn',outcome:'completed',sessionId:'c'+i})
    store.insert({...base,id:'v'+i,kind:'delegation-outcome',verdict:'accepted'})
  }
  store.close()
  for(const revision of ['v1','v2']){
    const f=await fixture(t,{databasePath,engineVersion:'v2-shadow',v2:{learning:false},
      routes:[{...route,tier:'frontier',tools:true,contextWindow:64000,revision,
        capabilities:{review:95,reasoning:95,coding:95,context:95}}]})
    const r=await f.execute()
    assert.equal(r.route.model,'a')
    assert.equal(r.advice?.history?.samples,revision==='v1'?5:undefined)
  }
})
