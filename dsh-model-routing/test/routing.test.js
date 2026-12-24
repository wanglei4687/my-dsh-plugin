import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { apply } from '../index.js'
import { openRoutingStore } from '../routing-store.js'
import { pickRoute, resolvePool } from '../auxiliary.js'
import { DatabaseSync } from 'node:sqlite'
import { estimateRequestTokens, shadowRequirements, validateConfig } from '../policy.js'

const small = { provider: 'local', model: 'a', tier: 'cheap', local: true, contextWindow: 16000 }
const strong = { provider: 'cloud', model: 'b', tier: 'frontier', tools: true, contextWindow: 32000 }
const stop = { type: 'finish', reason: { kind: 'stop' } }
const failure = { type: 'finish', reason: { kind: 'error', failure: { status: 429 } } }
const args = { task: 'review', summary: 'Review deployment', tokens: 9000, tools: true, localOnly: false, images: false }
async function fixture(t, config = {}, stream = () => [stop]) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-routing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const logFile = join(dir, 'audit.jsonl')
  const calls = []
  let listener, tool, allowed = [small, strong]
  const effects = []
  t.after(async () => { for (const off of effects) await off() })
  let stateRoute, outcomeRoute, eventListener
  const root = { id: 'root', header: {}, isOwnSeq: () => true }
  const sessions = new Map([[root.id, root]])
  const ctx = { on: (event, cb) => {
      if (event === 'llm/stream') listener = cb
      else if (event === 'session/event') eventListener = cb
    }, effect: cb => { const off = cb(); if (typeof off === 'function') effects.push(off) }, inject: (_, callback) => callback({
      webServer: { register: route => {
        if (route.path === '/model-routing/state') stateRoute = route
        else if (route.path === '/model-routing/outcome') outcomeRoute = route
      } },
    }),
    sessions, sessionProjections: { getProjections: session => ({ values: { subagent: session.identity } }) },
    get: () => ({ allowedRoutes: () => allowed }),
    llm: { resolveModelInfo: async () => ({}), stream: o => listener(o, () => { calls.push(o); return stream(o) }) },
    tokenMeter: { estimateMessage: () => 4 },
    tools: { register: definition => { tool = definition } }, systemPrompt: { section() {} } }
  apply(ctx, { routes: [small, strong], logFile, ...config })
  async function records() {
    let payload
    await stateRoute.handler({ url: '/model-routing/state?limit=1000' }, {
      writeHead: status => assert.equal(status, 200), end: body => { payload = JSON.parse(body) },
    }, { principal: { kind: 'owner' } })
    return payload.rows.reverse()
  }
  async function postOutcome(body, method = 'POST') {
    let status, payload
    const req = { method, url: '/model-routing/outcome', [Symbol.asyncIterator]: async function* () {
      yield JSON.stringify(body)
    } }
    await outcomeRoute.handler(req, {
      writeHead: s => { status = s }, end: b => { payload = b ? JSON.parse(b) : null },
    }, { principal: { kind: 'owner' } })
    return { status, payload }
  }
  return { ctx, calls, root, sessions, tool, logFile, stateRoute, outcomeRoute, event: (session, event) => eventListener(session, event), run: o => Array.fromAsync(ctx.llm.stream(Object.freeze(o))),
    authorize: list => { allowed = list }, records, postOutcome }
}

test('databasePath supports absolute and home-relative SQLite files with spaces', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-routing-path-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'Application Support', 'routing.sqlite3')
  const writer = await fixture(t, { databasePath: '~/' + relative(homedir(), file) })
  await writer.run({ provider: 'test', model: 'model' })
  assert.ok((await stat(file)).isFile())
  const reader = await fixture(t, { databasePath: file })
  assert.equal((await reader.records())[0].kind, 'shadow')
})

test('databasePath rejects ambiguous relative paths and invalid values', () => {
  for (const databasePath of ['db/routing.sqlite3', '   ', 3]) {
    assert.throws(() => apply({}, { databasePath }), /databasePath/)
  }
})

test('shadow forwards original options and chunk identities, records separate concurrent calls', async t => {
  const f = await fixture(t)
  const o = { provider: 'original', model: 'x', messages: [{ content: 'secret message' }] }
  const outputs = await Promise.all([f.run(o), f.run(o)])
  for (const out of outputs) assert.equal(out[0], stop)
  for (const call of f.calls) assert.equal(call, o)
  const rows = await f.records()
  assert.equal(new Set(rows.map(r => r.id)).size, 2)
  assert.ok(!JSON.stringify(rows).includes('secret message'))
})

test('native delegation honors live authorization, context, capabilities and task quality floor', async t => {
  const f = await fixture(t)
  const select = overrides => f.tool.execute({ ...args, ...overrides }, { agent: { session: f.root } })
  assert.deepEqual((await select({})).route, { provider: 'cloud', model: 'b' })
  for (const constraints of [{ tokens: 40000 }, { images: true }, { localOnly: true }]) {
    assert.equal((await select(constraints)).route, null)
  }
  f.authorize([small])
  assert.equal((await select({})).route, null)
  assert.equal((await select({ task: 'summary', tools: false })).route.model, 'a')
  f.ctx.llm.resolveModelInfo = async () => ({ context: { contextWindow: 100 } })
  assert.equal((await select({ task: 'summary', tools: false })).route, null)
})

test('auxiliary retries once before output, preserves purpose, correlates attempts', async t => {
  const f = await fixture(t, { routeAuxiliary: true }, o => o.model === 'a' ? [failure] : [stop])
  assert.deepEqual(await f.run({ sessionId: 'root', purpose: 'session-title', messages: [] }), [stop])
  assert.deepEqual(f.calls.map(o => [o.model, o.purpose]), [['a', 'session-title'], ['b', 'session-title']])
  const rows = await f.records()
  assert.equal(rows.length, 2)
  assert.equal(rows[0].logicalId, rows[1].logicalId)
})

test('no fallback after first tool delta or on cancellation', async t => {
  for (const chunks of [[{ type: 'tool-call-delta' }, failure], [{ type: 'finish', reason: { kind: 'aborted' } }]]) {
    const f = await fixture(t, { routeAuxiliary: true }, () => chunks)
    assert.deepEqual(await f.run({ purpose: 'compaction', messages: [] }), chunks)
    assert.equal(f.calls.length, 1)
  }
})

test('local-only exhaustion never dispatches to original or cloud', async t => {
  const f = await fixture(t, { routes: [strong], routeAuxiliary: true, localOnly: true })
  const result = await f.run({ provider: 'cloud', model: 'b', purpose: 'session-title', messages: [] })
  assert.equal(result[0].reason.failure.code, 'NO_ELIGIBLE_ROUTE')
  assert.equal(f.calls.length, 0)
})

test('image token budget stays unknown, invalid privacy config rejected', () => {
  assert.equal(shadowRequirements({ messages: [{ content: [{ type: 'image' }] }] }).tokens, null)
  assert.throws(() => validateConfig({ localOnly: 'true', routes: [] }))
  assert.throws(() => validateConfig({ routes: [small, small] }))
})

test('image-bearing auxiliary request passes through instead of failing', async t => {
  const f = await fixture(t, { routeAuxiliary: true })
  const o = { sessionId: 'root', purpose: 'session-title', messages: [{ content: [{ type: 'image' }] }] }
  assert.deepEqual(await f.run(o), [stop])
  assert.equal(f.calls[0], o) // original request object and chunks forwarded untouched
  const [row] = await f.records()
  assert.equal(row.kind, 'shadow')
  assert.equal(row.proposalReason, 'no-eligible-route')
  assert.equal(row.proposed, null)
  assert.deepEqual(row.proposals, { cheap: null, mid: null, frontier: null })
})

test('image passthrough still enforces pinned child locality', async t => {
  const local = { ...strong, provider: 'local', local: true }
  const f = await fixture(t, { routeAuxiliary: true, routes: [strong, local] })
  f.authorize([strong, local])
  const selected = await f.tool.execute({ ...args, localOnly: true }, { agent: { session: f.root } })
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'WRONG' }, isOwnSeq: () => true,
    identity: { label: selected.descriptionPrefix + ' x', seq: 1 } }
  f.sessions.set(child.id, child)
  const [finish] = await f.run({ provider: 'remote', model: 'z', sessionId: 'child', purpose: 'compaction',
    messages: [{ content: [{ type: 'image' }] }] })
  assert.equal(finish.reason.failure.code, 'LOCAL_ROUTE_REQUIRED')
  assert.equal(f.calls.length, 0)
})

test('shadow records a hypothetical choice per tier floor', async t => {
  const f = await fixture(t)
  await f.run({ sessionId: 'root', provider: 'original', model: 'x', messages: [{ content: 'hello' }] })
  const [row] = await f.records()
  assert.deepEqual(row.proposals, {
    cheap: { provider: 'local', model: 'a' },
    mid: { provider: 'cloud', model: 'b' },
    frontier: { provider: 'cloud', model: 'b' },
  })
  assert.deepEqual(row.proposed, { provider: 'cloud', model: 'b' }) // operative floor stays frontier
})

test('token estimate prices characters (chars/4), not UTF-8 bytes', () => {
  const cjk = '汉'.repeat(60) // 60 chars = 180 UTF-8 bytes
  const meter = { estimateMessage: m => m.content[0].text.length / 4 }
  assert.equal(estimateRequestTokens({ messages: [{ role: 'user', content: [{ type: 'text', text: cjk }] }] }, meter), 15)
  // The old byte heuristic would report >= 45 here (180 bytes / 4), over-rejecting CJK requests.
})

test('authorization review stays pinned while timeline routes at the configured floor', async t => {
  const f = await fixture(t, { routeAuxiliary: true, auxiliaryTiers: { 'timeline-report': 'frontier' } })
  const review = { provider: 'pinned', model: 'reviewer', sessionId: 'root', purpose: 'auto-review', messages: [] }
  await f.run(review)
  assert.equal(f.calls[0], review)
  await f.run({ ...review, purpose: 'timeline-report' })
  assert.equal(f.calls[1].model, 'b')
  assert.throws(() => validateConfig({ routes: [], auxiliaryTiers: { 'auto-review': 'cheap' } }))
})

test('delegation degrades to no route when the model-selection setting throws', async t => {
  const f = await fixture(t)
  f.ctx.get = key => key === 'subagentModelSelection'
    ? { allowedRoutes: () => { throw Error('INVALID_MODEL_SELECTION_SETTINGS') } }
    : { allowedRoutes: () => [] }
  assert.equal((await f.tool.execute(args, {})).route, null)
})

test('respectHostAuthorization:false makes the configured routes the authorization list', async t => {
  const f = await fixture(t, { respectHostAuthorization: false })
  f.authorize([]) // host gate rejects everything; bypass mode must ignore it
  assert.deepEqual((await f.tool.execute({ ...args }, { agent: { session: f.root } })).route,
    { provider: 'cloud', model: 'b' })
})

test('respectHostAuthorization validates as boolean and the default keeps the host gate', async t => {
  assert.throws(() => validateConfig({ routes: [], respectHostAuthorization: 'no' }), /respectHostAuthorization/)
  const f = await fixture(t)
  f.authorize([])
  assert.equal((await f.tool.execute(args, { agent: { session: f.root } })).route, null)
})

test('Jev receives bounded choices, handles uncertainty, and skips private tasks', async () => {
  const other = { ...strong, model: 'c' }
  let count = 0
  const decide = (overrides, choice, confidence) => pickRoute([strong, other], { ...args, ...overrides }, true, async () => 'test', undefined,
    async (_, init) => {
      count++
      const body = JSON.parse(init.body)
      assert.deepEqual(Object.keys(body.questions.route.criteria), ['candidate_0', 'candidate_1'])
      return Response.json({ answers: { route: { type: 'choice', choice, confidence } } })
    })
  assert.equal((await decide({}, 'candidate_1', 0.9)).route, other)
  assert.equal((await decide({}, 'candidate_3', 1)).route, strong)
  assert.equal((await decide({}, 'candidate_1', 0.4)).route, strong)
  await decide({ localOnly: true }, 'candidate_1', 1)
  assert.equal(count, 3)
})

test('Jev dispatch is recorded as one auxiliary attempt, and skipped dispatches record nothing', async () => {
  const other = { ...strong, model: 'c' }
  const rows = []
  const record = async fields => rows.push(fields)
  const decide = send => pickRoute([strong, other], args, true, async () => 'test', undefined, send, record)
  const chosen = await decide(async () => Response.json({ answers: { route: { type: 'choice', choice: 'candidate_1', confidence: .9 } } }))
  assert.equal(chosen.reason, 'jev')
  assert.deepEqual(rows, [{ attempt: 1, dispatched: { provider: 'openrouter', model: 'typesafe/jev-1.14' }, outcome: 'jev' }])
  const offline = await decide(async () => { throw Error('offline') })
  assert.equal(offline.reason, 'jev-unavailable')
  assert.deepEqual(rows.at(-1), { attempt: 1, dispatched: { provider: 'openrouter', model: 'typesafe/jev-1.14' }, outcome: 'jev-unavailable' })
  const before = rows.length
  await pickRoute([strong], args, true, async () => 'test', undefined, async () => { throw Error('must not send') }, record)
  await pickRoute([strong, other], { ...args, localOnly: true }, true, async () => 'test', undefined,
    async () => { throw Error('must not send') }, record)
  assert.equal(rows.length, before) // no dispatch, no auxiliary record
})

test('pickRoute skips the Jev dispatch when a strict target is resolved so it is never discarded', async () => {
  const other = { ...strong, model: 'c' }
  const strict = { provider: strong.provider, model: strong.model }
  const rows = []
  let sends = 0, keys = 0
  const result = await pickRoute([strong, other], { ...args, strictModel: strict }, true,
    async () => { keys++; return 'key' }, undefined,
    async () => { sends++; throw Error('must not send') }, async fields => rows.push(fields))
  assert.equal(keys, 0)
  assert.equal(sends, 0)
  assert.deepEqual(result, { reason: 'tier-rule', route: strong })
  assert.deepEqual(rows, [])
})

test('taskModel pin resolves a task to its model regardless of tier', async () => {
  const other = { ...strong, model: 'c', tier: 'cheap' }
  const decide = () => pickRoute([strong, other], { ...args, task: 'plan', taskModel: { plan: 'cloud/c' } },
    false, async () => 'test', undefined)
  assert.deepEqual(await decide(), { reason: 'task-rule', route: other })
})

test('taskModel pin falls back to the tier rule when the pinned model is absent', async () => {
  const decide = () => pickRoute([strong], { ...args, task: 'plan', taskModel: { plan: 'cloud/missing' } },
    false, async () => 'test', undefined)
  assert.deepEqual(await decide(), { reason: 'tier-rule', route: strong })
})

test('V1 pickRoute selects a resolved preferredModel when eligible and otherwise keeps tier/Jev', async () => {
  let keyCalls = 0, sends = 0
  const preferred = { provider: small.provider, model: small.model }
  const hit = await pickRoute([small, strong], { ...args, preferredModel: preferred }, true,
    async () => { keyCalls++; return 'key' }, undefined, async () => { sends++; throw Error('must not send') }, async () => {})
  assert.deepEqual(hit.route, small)
  assert.equal(hit.reason, 'preferred-model')
  assert.equal(hit.selection.source, 'preferred')
  assert.equal(hit.selection.actualStrategy, 'priority')
  assert.equal(hit.selection.fallbackUsed, false)
  assert.deepEqual(hit.selection.candidates, [{ provider: small.provider, model: small.model }])
  assert.equal(keyCalls, 0)
  assert.equal(sends, 0)

  const miss = await pickRoute([small, strong], { ...args, preferredModel: { provider: 'cloud', model: 'missing' } },
    true, async () => { keyCalls++; return 'unused' }, undefined, async () => { sends++; throw Error('must not send') })
  assert.equal(miss.route.model, strong.model)
  assert.equal(miss.reason, 'tier-rule')
  assert.equal(miss.selection, undefined)
})

test('taskModel validates task names, target shapes and map type', () => {
  assert.throws(() => validateConfig({ routes: [], taskModel: [] }), /taskModel/)
  assert.throws(() => validateConfig({ routes: [], taskModel: { code: 'a/b' } }), /taskModel/)
  assert.throws(() => validateConfig({ routes: [], taskModel: { plan: 'a' } }), /taskModel/)
  validateConfig({ routes: [], taskModel: { plan: 'a/b/c' } })
  assert.throws(() => validateConfig({ routes: [], taskModel: { plan: { provider: 'a' } } }), /taskModel/)
  validateConfig({ routes: [], taskModel: { plan: 'a/b', edit: { provider: 'c', model: 'd' } } })
})

test('shadow and active resolve the same runtime-only capacities and floor', async t => {
  for (const active of [false, true]) {
    const f = await fixture(t, { routes: [{ ...strong, contextWindow: undefined }], routeAuxiliary: active })
    f.ctx.llm.resolveModelInfo = async () => ({ context: { contextWindow: 16000 } })
    await f.run({ provider: 'original', model: 'x', purpose: 'session-title', sessionId: 'root' })
    const [row] = await f.records()
    assert.deepEqual(active ? row.dispatched : row.proposed, { provider: 'cloud', model: 'b' })
  }
})

test('private child inherits policy on resume, links its attempts and turn, and protects nested delegation', async t => {
  const local = { ...strong, provider: 'local', local: true }
  const cloud = { ...small, provider: 'remote', local: false }
  const f = await fixture(t, { routeAuxiliary: true, routes: [cloud, local] })
  f.authorize([cloud, local])
  const selected = await f.tool.execute({ ...args, localOnly: true }, { agent: { session: f.root } })
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'root' }, isOwnSeq: seq => seq >= 2,
    identity: { label: selected.descriptionPrefix + ' review database', seq: 2 } }
  f.sessions.set(child.id, child)
  await f.event(child, { seq: 2, type: 'subagent/descriptor', data: { agentProvider: 'local', agentModel: 'b' } })
  await f.run({ provider: 'remote', model: 'a', sessionId: child.id, purpose: 'compaction' })
  const [blocked] = await f.run({ provider: 'remote', model: 'a', sessionId: child.id, purpose: 'auto-review' })
  assert.equal(blocked.reason.failure.code, 'LOCAL_ROUTE_REQUIRED')
  const nested = await f.tool.execute({ ...args, task: 'summary', tools: false }, { agent: { session: child } })
  assert.ok(nested.route.provider === 'local')
  await f.event(child, { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await f.run({ provider: 'local', model: 'b', sessionId: child.id })
  const rows = await f.records()
  const linked = rows.filter(r => r.recommendationId === rows[0].recommendationId)
  assert.deepEqual(linked.map(r => r.kind), ['delegation-recommendation', 'delegation-start', 'auxiliary', 'privacy-block', 'delegation-turn', 'shadow'])
  assert.equal(linked[4].outcome, 'completed')
  assert.ok(f.calls.every(o => o.provider === 'local'))
})

test('unidentified auxiliary calls restrict candidates to local routes', async t => {
  const f = await fixture(t, { routeAuxiliary: true, routes: [strong] })
  const [finish] = await f.run({ purpose: 'session-title', messages: [] })
  assert.equal(finish.reason.failure.code, 'NO_ELIGIBLE_ROUTE')
  assert.equal(f.calls.length, 0)
})

test('context estimate reserves headroom, tool history and output', () => {
  const req = { messages: [{ content: [{ type: 'text', text: '汉'.repeat(60) }] }],
    toolHistory: { tools: [{ name: 'lookup' }], updates: [] }, maxTokens: 128 }
  const input = estimateRequestTokens(req, { estimateMessage: () => 15 })
  assert.ok(input > 15)
  assert.equal(shadowRequirements(req, false, () => input).tokens, Math.ceil(input * 1.25) + 128)
})

test('fresh plugin instance restores parent-bound recommendations and rejects cross-parent tags', async t => {
  const writer = await fixture(t)
  const privateResult = await writer.tool.execute({ ...args, task: 'summary', tools: false, localOnly: true },
    { agent: { session: writer.root } })
  const sharedResult = await writer.tool.execute(args, { agent: { session: writer.root } })
  const reader = await fixture(t, { logFile: writer.logFile, routeAuxiliary: true, auxiliaryTiers: { compaction: 'frontier' } })
  const child = { id: 'restored', header: { delegationDepth: 1, parentSession: 'root' }, isOwnSeq: () => true }
  reader.sessions.set(child.id, child)
  for (const [result, parent, blocked] of [[privateResult, 'root', true], [sharedResult, 'root', false], [sharedResult, 'other', true]]) {
    child.identity = { label: result.descriptionPrefix, seq: 1 }
    child.header.parentSession = parent
    const [finish] = await reader.run({ sessionId: child.id, purpose: 'compaction', messages: [] })
    assert.equal(finish.reason.kind, blocked ? 'error' : 'stop')
  }
  assert.deepEqual(reader.calls.map(c => c.model), ['b'])
})

test('boundary at estimated combined capacity includes Chinese input and output headroom', async t => {
  const opts = { sessionId: 'root', purpose: 'session-title', maxTokens: 100,
    messages: [{ role: 'user', content: [{ type: 'text', text: '汉'.repeat(1000) }] }] }
  const f = await fixture(t, { routeAuxiliary: true, routes: [small] })
  f.ctx.tokenMeter.estimateMessage = () => 254
  const required = Math.ceil(254 * 1.25) + 100
  for (const window of [required - 1, required]) {
    f.ctx.llm.resolveModelInfo = async () => ({ context: { contextWindow: window } })
    const [finish] = await f.run(opts)
    assert.equal(finish.reason.kind, window === required ? 'stop' : 'error')
  }
})

test('shadow records why candidate evaluation was skipped', async t => {
  const options = { sessionId: 'root', provider: 'p', model: 'm' }
  const empty = await fixture(t, { routes: [] })
  await empty.run(options)
  assert.equal((await empty.records())[0].proposalReason, 'no-routes')
  const f = await fixture(t)
  await f.run({ ...options, purpose: 'auto-review' })
  await f.run({ ...options, signal: AbortSignal.abort() })
  assert.deepEqual((await f.records()).map(r => r.proposalReason), ['purpose-skipped', 'aborted'])
})

test('state endpoint filters within the session before the row cap and summarizes all stored history', async t => {
  const f = await fixture(t)
  const rows = [{ sessionId: 'other', kind: 'privacy-block' }, { sessionId: 'root', kind: 'privacy-block' },
    ...Array.from({ length: 201 }, () => ({ sessionId: 'root', kind: 'shadow' }))]
  await writeFile(f.logFile, rows.map(row => JSON.stringify(row)).join('\n'))
  let payload
  await f.stateRoute.handler({ url: '/model-routing/state?sessionId=root&kind=privacy-block' }, {
    writeHead: status => assert.equal(status, 200), end: body => { payload = JSON.parse(body) },
  }, { principal: { kind: 'owner' } })
  assert.deepEqual(payload.rows, [rows[1]])
  assert.equal(payload.summary.total, 202)
  assert.equal(payload.truncated, false)
})

async function storeFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-routing-store-'))
  const store = await openRoutingStore(join(dir, 'routing.sqlite3'), join(dir, 'legacy.jsonl'), undefined)
  t.after(() => { store.close(); return rm(dir, { recursive: true, force: true }) })
  return store
}

test('delegation correlation links recommendation, start and turns in parent scope', async t => {
  const store = await storeFixture(t)
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-1', task: 'review', summary: 'Review the deployment', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  store.insert({ id: 'start', time: '2026-01-01T00:00:01.000Z', sessionId: 'child', kind: 'delegation-start',
    recommendationId: 'rid-1', parentSessionId: 'parent', requested: { provider: 'cloud', model: 'b' } })
  store.insert({ id: 'turn-1', time: '2026-01-01T00:00:02.000Z', sessionId: 'child', kind: 'delegation-turn',
    recommendationId: 'rid-1', turn: 1, outcome: 'completed' })
  store.insert({ id: 'turn-2', time: '2026-01-01T00:00:03.000Z', sessionId: 'child', kind: 'delegation-turn',
    recommendationId: 'rid-1', turn: 2, outcome: 'error' })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.status, 'error')
  assert.equal(d.lastOutcome, 'error')
  assert.equal(d.turnCount, 2)
  assert.equal(d.childSessionId, 'child')
  assert.deepEqual(d.childRequestedModel, { provider: 'cloud', model: 'b' })
  assert.equal(d.requestedModel, null)
  assert.equal(d.recommendationId, 'rid-1')
  assert.equal(d.summary, 'Review the deployment')
})

test('delegation correlation reports recommended before any start', async t => {
  const store = await storeFixture(t)
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-2', task: 'summary', summary: 'Summarize', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.status, 'recommended')
  assert.equal(d.turnCount, 0)
  assert.equal(d.childSessionId, null)
  assert.equal(d.lastOutcome, null)
})

test('delegation correlation reports started after a start row', async t => {
  const store = await storeFixture(t)
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-3', task: 'edit', summary: 'Edit file', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  store.insert({ id: 'start', time: '2026-01-01T00:00:01.000Z', sessionId: 'child', kind: 'delegation-start',
    recommendationId: 'rid-3', parentSessionId: 'parent', requested: { provider: 'cloud', model: 'b' } })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.status, 'started')
  assert.equal(d.turnCount, 0)
  assert.equal(d.childSessionId, 'child')
  assert.equal(d.lastOutcome, null)
})

test('delegation correlation stays empty in the child scope', async t => {
  const store = await storeFixture(t)
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-4', task: 'review', summary: 'Review', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  store.insert({ id: 'start', time: '2026-01-01T00:00:01.000Z', sessionId: 'child', kind: 'delegation-start',
    recommendationId: 'rid-4', parentSessionId: 'parent', requested: { provider: 'cloud', model: 'b' } })
  assert.deepEqual(store.state({ sessionId: 'child' }).delegations, [])
})

test('recommendation persists a summary truncated to 120 characters', async t => {
  const f = await fixture(t)
  const longSummary = 'x'.repeat(200)
  await f.tool.execute({ ...args, summary: longSummary }, { agent: { session: f.root } })
  const db = new DatabaseSync(f.logFile + '.sqlite3', { readOnly: true })
  try {
    const row = db.prepare("SELECT payload FROM routing_events WHERE kind = 'delegation-recommendation'").get()
    assert.ok(row, 'recommendation row should exist')
    const parsed = JSON.parse(row.payload)
    assert.equal(parsed.summary.length, 120)
    assert.equal(parsed.summary, longSummary.slice(0, 120))
  } finally {
    db.close()
  }
})

test('failed selection records per-candidate rejection reasons', async t => {
  const f = await fixture(t)
  const result = await f.tool.execute({ ...args, images: true }, { agent: { session: f.root } })
  assert.equal(result.route, null)
  assert.ok(result.decisionEventId, 'decisionEventId is returned even with no eligible route')
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.ok(rec, 'delegation-recommendation row should exist')
  assert.equal(rec.id, result.decisionEventId, 'persisted record id is the decisionEventId')
  assert.equal(rec.reason, 'no-eligible-route')
  assert.ok(Array.isArray(rec.rejected), 'rejected should be an array')
  const textModel = rec.rejected.find(r => r.provider === 'cloud' && r.model === 'b')
  assert.ok(textModel, 'the text-only frontier model should be reported as rejected')
  assert.equal(textModel.reason, 'images-required')
  assert.equal(rec.requestedModel, null)
})

test('successful fallback records the specified model and its rejection reason', async t => {
  const vision = { provider: 'cloud', model: 'vision', tier: 'frontier', tools: true, images: true, contextWindow: 32000 }
  const f = await fixture(t, { routes: [small, strong, vision], taskModel: { review: 'cloud/b' } })
  f.authorize([small, strong, vision])
  const result = await f.tool.execute({ ...args, images: true }, { agent: { session: f.root } })
  assert.deepEqual(result.route, { provider: 'cloud', model: 'vision' })
  assert.equal(result.reason, 'tier-rule')
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.deepEqual(rec.requestedModel, { provider: 'cloud', model: 'b' })
  const pinned = rec.rejected.find(r => r.provider === 'cloud' && r.model === 'b')
  assert.equal(pinned.reason, 'images-required')
  assert.deepEqual(rec.route, { provider: 'cloud', model: 'vision' })
})

test('specified model passing records task-rule with an empty rejection list', async t => {
  const f = await fixture(t, { taskModel: { review: 'cloud/b' } })
  f.authorize([small, strong])
  const result = await f.tool.execute({ ...args, tools: false }, { agent: { session: f.root } })
  assert.deepEqual(result.route, { provider: 'cloud', model: 'b' })
  assert.equal(result.reason, 'task-rule')
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.deepEqual(rec.rejected, [])
  assert.deepEqual(rec.requestedModel, { provider: 'cloud', model: 'b' })
})

test('resolvePool keeps vision candidates with unverified context only for image requests', async t => {
  const vision = { provider: 'cloud', model: 'vision', tier: 'frontier', tools: true, images: true, contextWindow: 32000 }
  const ctx = { llm: { resolveModelInfo: async () => ({}) } }
  const authorized = [strong, vision].map(r => ({ provider: r.provider, model: r.model }))
  const imagePool = await resolvePool(ctx, [strong, vision],
    { tokens: null, images: true, tools: false, localOnly: false }, authorized)
  assert.deepEqual(imagePool.map(r => r.model), ['vision'])
  assert.equal(imagePool[0].contextVerified, false)
  const textPool = await resolvePool(ctx, [strong, vision],
    { tokens: 9000, images: false, tools: false, localOnly: false }, authorized)
  assert.ok(textPool.every(r => r.contextVerified !== false))
})

test('shadow marks image-bearing candidates with unverified context capacity', async t => {
  const vision = { provider: 'cloud', model: 'vision', tier: 'frontier', tools: true, images: true, contextWindow: 32000 }
  const f = await fixture(t, { routes: [small, vision] })
  await f.run({ sessionId: 'root', provider: 'original', model: 'x',
    messages: [{ content: [{ type: 'image' }] }] })
  const [row] = await f.records()
  assert.equal(row.proposed.model, 'vision')
  assert.equal(row.proposed.contextVerified, false)
  assert.equal(row.proposals.frontier.contextVerified, false)
})

test('outcome endpoint records a verdict and updates the per-task summary', async t => {
  const f = await fixture(t)
  await f.tool.execute(args, { agent: { session: f.root } })
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  const ok = await f.postOutcome({ recommendationId: rec.recommendationId, verdict: 'accepted' })
  assert.equal(ok.status, 200)
  assert.equal(ok.payload.verdict, 'accepted')
  const outcomeRow = (await f.records()).find(r => r.kind === 'delegation-outcome')
  assert.equal(outcomeRow.verdict, 'accepted')
  assert.equal(outcomeRow.recommendationId, rec.recommendationId)
  let state
  await f.stateRoute.handler({ url: '/model-routing/state' }, {
    writeHead: () => {}, end: body => { state = JSON.parse(body) },
  }, { principal: { kind: 'owner' } })
  assert.deepEqual(state.taskOutcomes[args.task], { samples: 1, accepted: 1, acceptRate: 1 })
})

test('outcome endpoint rejects invalid verdicts and unknown recommendation ids', async t => {
  const f = await fixture(t)
  const invalid = await f.postOutcome({ recommendationId: 'rid', verdict: 'bogus' })
  assert.equal(invalid.status, 400)
  const unknown = await f.postOutcome({ recommendationId: 'missing', verdict: 'accepted' })
  assert.equal(unknown.status, 404)
})

test('V07 auxiliary attempts are independent records; no replay after output, and shadow adds no attempt or cost', async t => {
  // 429 before the first chunk retries the next candidate as a second, independently recorded attempt.
  const f = await fixture(t, { routeAuxiliary: true }, o => o.model === 'a' ? [failure] : [stop])
  await f.run({ sessionId: 'root', purpose: 'session-title', messages: [] })
  const attempts = (await f.records()).filter(r => r.kind === 'auxiliary')
  assert.equal(attempts.length, 2)
  assert.equal(new Set(attempts.map(r => r.logicalId)).size, 1)
  assert.deepEqual(attempts.map(r => r.attempt), [1, 2])
  assert.deepEqual(attempts.map(r => [r.dispatched.provider, r.dispatched.model]), [['local', 'a'], ['cloud', 'b']])
  assert.deepEqual(attempts.map(r => r.outcome), ['error', 'stop'])
  assert.deepEqual(attempts.map(r => r.retry), [true, false])
  assert.ok(attempts.every(r => Number.isFinite(r.elapsedMs)))
  // Same logical id and session, but the dispatches are distinct records.
  assert.ok(attempts.every(r => r.sessionId === 'root' && r.purpose === 'session-title'))
  assert.notDeepEqual(attempts[0].dispatched, attempts[1].dispatched)

  // A 5xx after the first chunk is not replayed: one record, one dispatch.
  const after = await fixture(t, { routeAuxiliary: true },
    () => [{ type: 'text-delta', text: 'partial' }, { type: 'finish', reason: { kind: 'error', failure: { status: 500 } } }])
  await after.run({ sessionId: 'root', purpose: 'compaction', messages: [] })
  const afterRows = (await after.records()).filter(r => r.kind === 'auxiliary')
  assert.equal(afterRows.length, 1)
  assert.equal(afterRows[0].attempt, 1)
  assert.equal(afterRows[0].retry, false)
  assert.equal(afterRows[0].outcome, 'error')
  assert.equal(after.calls.length, 1)

  // A tool delta before the failure also forbids replay.
  const toolFault = await fixture(t, { routeAuxiliary: true },
    () => [{ type: 'tool-call-delta' }, { type: 'finish', reason: { kind: 'error', failure: { status: 503 } } }])
  await toolFault.run({ sessionId: 'root', purpose: 'session-title', messages: [] })
  assert.equal(toolFault.calls.length, 1)
  const toolRows = (await toolFault.records()).filter(r => r.kind === 'auxiliary')
  assert.equal(toolRows.length, 1)
  assert.equal(toolRows[0].retry, false)

  // User cancellation: one attempt, no replay.
  const aborted = await fixture(t, { routeAuxiliary: true }, () => [{ type: 'finish', reason: { kind: 'aborted' } }])
  await aborted.run({ sessionId: 'root', purpose: 'compaction', messages: [] })
  assert.equal(aborted.calls.length, 1)
  assert.equal((await aborted.records()).filter(r => r.kind === 'auxiliary')[0].outcome, 'aborted')

  // Shadow is a hypothetical observation only: the original request runs once,
  // and the shadow row carries no dispatched attempt or charge.
  const shadow = await fixture(t)
  const view = { provider: 'original', model: 'x', messages: [{ content: 'body' }] }
  await Promise.all([shadow.run(view), shadow.run(view)])
  const shadowRows = await shadow.records()
  assert.equal(shadowRows.length, 2)
  assert.ok(shadowRows.every(r => r.kind === 'shadow'))
  assert.ok(shadowRows.every(r => r.attempt === undefined && r.dispatched === undefined && r.cost === undefined))
  assert.equal(shadow.calls.length, 2) // exactly the two original forwards, no shadow dispatch
})

test('V2 shadow, active, feedback, replay and rollback use the normal selector and one persisted database', async t => {
  const other = { ...strong, model: 'other', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } }
  const first = { ...strong, capabilities: { review: 82, reasoning: 82, coding: 82, context: 82 } }
  const routes = [first,other]
  const databasePath = join(await mkdtemp(join(tmpdir(),'dsh-v2-integration-')), 'test.sqlite3')
  t.after(() => rm(join(databasePath,'..'),{ recursive: true,force: true }))
  const shadow = await fixture(t,{ databasePath,routes,engineVersion: 'v2-shadow',respectHostAuthorization: false })
  const select = (f, extra = {}) => f.tool.execute({ ...args,...extra },{ agent: { session: f.root } })
  const initial = await select(shadow)
  assert.equal(initial.route.model,first.model)
  const comparison = (await shadow.records())[0].v2
  assert.equal(comparison.route.model,other.model)
  assert.equal(comparison.mode,'shadow')
  assert.equal(shadow.calls.length,0)

  const active = await fixture(t,{ databasePath,routes,engineVersion: 'v2-active',respectHostAuthorization: false,
    v2: { learning: true,minSamples: 1, escalation: true } })
  const winner = await select(active)
  assert.equal(winner.route.model,other.model)
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'root', version: 1 }, isOwnSeq: () => true,
    identity: { label: winner.descriptionPrefix + ' task', seq: 1 } }
  for (let i = 0; i < 2; i++) await active.event(child,{ type: 'assistant/message', seq: 2, data: { message: { source: winner.route } } })
  await active.event(child,{ type: 'turn/end', seq: 3, data: { turn: 1, reason: { kind: 'completed' } } })
  await active.postOutcome({ recommendationId: winner.recommendationId,verdict: 'accepted' })
  await active.postOutcome({ recommendationId: winner.recommendationId,verdict: 'rework' })
  const next = await select(active)
  assert.equal(next.route.model,first.model)
  const rows = await active.records()
  assert.equal(rows.filter(r => r.kind === 'delegation-executed').length,1)
  const scored = rows.find(r => r.id === next.decisionEventId).v2
  assert.equal(scored.escalated,true)
  const revised = scored.ranking.find(r => r.model === other.model)
  assert.equal(revised.samples,1)
  assert.equal(revised.learned,true)
  assert.ok(revised.reasons.includes('rework-escalation'))
  const { execFileSync } = await import('node:child_process')
  const replayed = execFileSync(process.execPath,[join(import.meta.dirname,'..','replay.js'),databasePath],{ encoding:'utf8' }).trim().split('\n').map(JSON.parse)
  assert.equal(replayed.length,3)
  assert.ok(replayed.every(r => !r.changed))
  const rollback = await fixture(t,{ routes,databasePath,respectHostAuthorization: false,engineVersion: 'v1' })
  assert.equal((await select(rollback)).route.model,first.model)
  assert.equal((await rollback.records()).filter(r => r.v2).length,3)
})

test('V2 active allowlist, authorization, local-only, capacity and budget constrain fallback', async t => {
  const f = await fixture(t,{ engineVersion: 'v2-active', v2: { activeTasks: ['review'], maxCostUsd: .1 },
    routes: [{ ...strong, pricing: { input: 1, output: 1 } }], taskModel: { review: 'cloud/b' } })
  const select = extra => f.tool.execute({ ...args,...extra },{ agent: { session: f.root } })
  for (const x of [{},{ outputTokens: 100,localOnly: true },{ outputTokens: 100,tokens: 50000 },
    { outputTokens: 100,images: true },{ outputTokens: 100,structuredOutput: true }]) assert.equal((await select(x)).route,null)
  assert.equal((await select({ outputTokens: 100 })).route.model,'b')
  assert.equal((await select({ task: 'plan' })).reason,'tier-rule')
  f.authorize([])
  assert.equal((await select({ outputTokens: 100 })).route,null)
})

test('linked stream health cools down only the endpoint that returned 429 and excludes it even when pinned', async t => {
  const alternative = { ...strong, model: 'healthy', capabilities: { reasoning: 95, coding: 95, review: 95, context: 95 } }
  const f = await fixture(t,{ engineVersion: 'v2-active',routes: [strong,alternative],respectHostAuthorization: false,
    taskModel: { review: 'cloud/b' } },() => [failure])
  await f.run({ sessionId: 'root',provider:'cloud',model:'b',messages:[] })
  const out = await f.tool.execute(args,{ agent:{ session:f.root } })
  assert.equal(out.route.model,'healthy')
  assert.equal(out.pinStatus,'cooldown')
})

test('feedback with missing, mixed or unconfirmed execution contributes zero learning samples', async t => {
  const f = await fixture(t,{ engineVersion:'v2-active',taskModel:{ review:'cloud/b' } })
  for (const sources of [[],[strong,small]]) {
    const result = await f.tool.execute(args,{ agent:{ session:f.root } })
    const child = { id:'child-' + result.recommendationId,header:{ origin:'subagent',parentSession:'root' },isOwnSeq:()=>true,
      identity:{ label:result.descriptionPrefix + ' task',seq:1 } }
    for (const [i,source] of sources.entries()) await f.event(child,{ type:'assistant/message',seq:i+2,data:{ message:{ source } } })
    await f.event(child,{ type:'turn/end',seq:10,data:{ turn:1,reason:{ kind:'completed' } } })
    await f.postOutcome({ recommendationId:result.recommendationId,verdict:'accepted' })
  }
  const final = await f.tool.execute(args,{ agent:{ session:f.root } })
  const row = (await f.records()).find(r => r.id === final.decisionEventId)
  assert.ok(row.v2.ranking.every(r => r.samples === 0))
})


test('task targets retain provider-qualified model IDs and reject malformed objects', async () => {
  const { parseTaskTarget, validateConfig } = await import('../policy.js')
  assert.deepEqual(parseTaskTarget('openrouter-anthropic/anthropic/claude-sonnet-5.5'),
    { provider: 'openrouter-anthropic', model: 'anthropic/claude-sonnet-5.5' })
  assert.deepEqual(parseTaskTarget('openrouter/openai/gpt-6.2-sol'),
    { provider: 'openrouter', model: 'openai/gpt-6.2-sol' })
  for (const target of ['provider', '/model', 'provider/', { provider: 1, model: 'm' }, { provider: 'p', model: ' ' }]) {
    assert.equal(parseTaskTarget(target), null)
  }
  validateConfig({ routes: [], taskModel: { design: { provider: 'p', model: 'vendor/model' } } })
})

// ---------------------------------------------------------------------------
// R2: locality provenance — configured / requested / inherited are captured
// before the OR, exposed as requestLocalityRequirement + inheritanceReason /
// inheritanceSource / inheritedLocalityRequirement, and wrapped into a bounded
// JSON-safe executionState.
// ---------------------------------------------------------------------------

test('root delegation exposes null locality provenance and a bounded executionState', async t => {
  const f = await fixture(t)
  const out = await f.tool.execute({ ...args }, { agent: { session: f.root } })
  assert.equal(out.requestLocalityRequirement, false)
  assert.equal(out.inheritanceReason, null)
  assert.equal(out.inheritanceSource, null)
  assert.equal(out.inheritedLocalityRequirement, false)
  assert.deepEqual(out.executionState.locality, { configured: false, requested: false, inherited: false, effective: false, inheritanceReason: null })
  assert.equal(out.executionState.task, 'review')
  assert.equal(out.executionState.recommended.model, 'b')
})

test('requested localOnly builds the effective requirement without a false inherited claim', async t => {
  const f = await fixture(t)
  const out = await f.tool.execute({ ...args, localOnly: true }, { agent: { session: f.root } })
  assert.equal(out.requestLocalityRequirement, true)
  assert.equal(out.inheritanceReason, null)
  assert.equal(out.inheritedLocalityRequirement, false)
  assert.deepEqual(out.executionState.locality, { configured: false, requested: true, inherited: false, effective: true, inheritanceReason: null })
  assert.equal(out.route, null) // the only local route lacks tools
})

test('configured localOnly requires local routes without a caller request', async t => {
  const f = await fixture(t, { localOnly: true })
  const out = await f.tool.execute({ ...args }, { agent: { session: f.root } })
  assert.equal(out.requestLocalityRequirement, true)
  assert.equal(out.inheritanceReason, null)
  assert.deepEqual(out.executionState.locality, { configured: true, requested: false, inherited: false, effective: true, inheritanceReason: null })
  assert.equal(out.route, null)
})

test('a decision without a session inherits local with reason missing-session', async t => {
  const f = await fixture(t)
  const out = await f.tool.execute(args, {})
  assert.equal(out.requestLocalityRequirement, true)
  assert.equal(out.inheritanceReason, 'missing-session')
  assert.equal(out.inheritanceSource, 'unverified-child')
  assert.equal(out.inheritedLocalityRequirement, true)
  assert.deepEqual(out.executionState.locality, { configured: false, requested: false, inherited: true, effective: true, inheritanceReason: 'missing-session' })
})

test('an unmarked child inherits local with reason missing-marker', async t => {
  const f = await fixture(t)
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'root' }, isOwnSeq: () => true,
    identity: { label: 'no route tag', seq: 1 } }
  f.sessions.set(child.id, child)
  const out = await f.tool.execute(args, { agent: { session: child } })
  assert.equal(out.inheritanceReason, 'missing-marker')
  assert.equal(out.inheritanceSource, 'unverified-child')
  assert.equal(out.requestLocalityRequirement, true)
})

test('a valid tag with no persisted record inherits local with reason missing-record', async t => {
  const f = await fixture(t)
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'root' }, isOwnSeq: () => true,
    identity: { label: '[route-00000000-0000-4000-8000-000000000000] x', seq: 1 } }
  f.sessions.set(child.id, child)
  const out = await f.tool.execute(args, { agent: { session: child } })
  assert.equal(out.inheritanceReason, 'missing-record')
  assert.equal(out.inheritanceSource, 'unverified-child')
  assert.equal(out.requestLocalityRequirement, true)
})

test('a cross-parent tag inherits local with reason parent-mismatch', async t => {
  const f = await fixture(t)
  const selected = await f.tool.execute(args, { agent: { session: f.root } })
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'WRONG' }, isOwnSeq: () => true,
    identity: { label: selected.descriptionPrefix + ' x', seq: 1 } }
  f.sessions.set(child.id, child)
  const out = await f.tool.execute(args, { agent: { session: child } })
  assert.equal(out.inheritanceReason, 'parent-mismatch')
  assert.equal(out.inheritanceSource, 'unverified-child')
  assert.equal(out.requestLocalityRequirement, true)
})

test('a private child inherits local with reason issued-local and source parent', async t => {
  const local = { ...strong, provider: 'local', local: true }
  const f = await fixture(t, { routes: [strong, local] })
  f.authorize([strong, local])
  const selected = await f.tool.execute({ ...args, localOnly: true }, { agent: { session: f.root } })
  const child = { id: 'child', header: { origin: 'subagent', parentSession: 'root' }, isOwnSeq: seq => seq >= 2,
    identity: { label: selected.descriptionPrefix + ' x', seq: 2 } }
  f.sessions.set(child.id, child)
  const out = await f.tool.execute({ ...args, task: 'summary', tools: false }, { agent: { session: child } })
  assert.equal(out.inheritanceReason, 'issued-local')
  assert.equal(out.inheritanceSource, 'parent')
  assert.equal(out.inheritedLocalityRequirement, true)
  assert.equal(out.requestLocalityRequirement, true)
})

test('a null V1 decision exposes diagnostics with the returned engine and a candidates aggregate', async t => {
  const f = await fixture(t, { engineVersion: 'v1', routes: [
    { ...small, enabled: false }, { ...strong, enabled: false },
  ] })
  const out = await f.tool.execute(args, { agent: { session: f.root } })
  assert.equal(out.route, null)
  assert.equal(out.reason, 'no-eligible-route')
  assert.equal(out.diagnostics.engine, 'v1')
  assert.equal(out.diagnostics.task, 'review')
  assert.equal(out.diagnostics.inputTask, 'review')
  assert.equal(out.diagnostics.recommended, null)
  assert.equal(out.diagnostics.binding.source, 'tier')
  assert.equal(out.diagnostics.binding.strategy, 'tier')
  assert.deepEqual(out.diagnostics.candidates, { total: 2, eligible: 0, excluded: { 'model-disabled': 2 } })
})

test('a null V2-shadow decision keeps the V1 engine in diagnostics with the V2 comparison separate', async t => {
  const f = await fixture(t, { engineVersion: 'v2-shadow', routes: [
    { ...small, enabled: false }, { ...strong, enabled: false },
  ] })
  const out = await f.tool.execute(args, { agent: { session: f.root } })
  assert.equal(out.route, null)
  assert.equal(out.reason, 'no-eligible-route')
  assert.equal(out.diagnostics.engine, 'v1') // shadow returns the V1 winner, null here
  assert.equal(out.diagnostics.task, 'review')
  assert.deepEqual(out.diagnostics.candidates, { total: 2, eligible: 0, excluded: { 'model-disabled': 2 } })
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.v2.mode, 'shadow') // V2 comparison is stored separately, never merged
  assert.equal(rec.v2.route, null)
})

test('context pressure advises without changing child eligibility', async t => {
  const f = await fixture(t)
  const get = f.ctx.get
  f.ctx.get = key => key === 'context' ? { inspect: session => session === f.root ? { pressure: 'high' } : null } : get(key)
  const select = tokens => f.tool.execute({ ...args, tokens }, { agent: { session: f.root } })
  const result = await select(9000)
  assert.equal(result.advice.parentContext, 'high-pressure-keep-handoff-concise')
  assert.deepEqual(result.route, { provider: 'cloud', model: 'b' })
  assert.equal((await select(99999)).route, null)
  f.ctx.get = key => key === 'context' ? { inspect() { throw Error('offline') } } : get(key)
  assert.deepEqual((await select(9000)).route, result.route)
})

test('Endpoint health applies to shadow replay only and never holds up routing',async t=>{
  const f=await fixture(t,{engineVersion:'v2-shadow'})
  const get=f.ctx.get
  const select=()=>f.tool.execute(args,{agent:{session:f.root}})
  const baseline=await select()
  let snapshot=async()=>({samples:20,failed:19})
  f.ctx.get=k=>k==='observabilityHealth'?{snapshot}:get(k)
  assert.deepEqual((await select()).route,baseline.route)
  const rows=await f.records()
  assert.equal(rows[0].v2.ranking[0].components.reliability,50)
  assert.equal(rows[1].v2.ranking[0].components.reliability,200/22)
  snapshot=()=>new Promise(()=>{})
  assert.deepEqual((await select()).route,baseline.route)
  snapshot=()=>{throw Error('offline')}
  assert.deepEqual((await select()).route,baseline.route)
})

test('health replay isolates ranking changes and attributes only confirmed owner outcomes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'routing-health-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const databasePath=join(dir,'test.sqlite3')
  const routes=['a','b'].map(model=>({...strong,model,capabilities:{review:95,reasoning:95,coding:95,context:95}}))
  const f=await fixture(t,{databasePath,routes,engineVersion:'v2-shadow',respectHostAuthorization:false})
  const select=()=>f.tool.execute(args,{agent:{session:f.root}})
  await select()
  const get=f.ctx.get
  f.ctx.get=k=>k==='observabilityHealth'?{snapshot:({model})=>({samples:50,failed:model==='a'?48:0})}:get(k)
  const chosen=await select()
  assert.equal(chosen.route.model,'a')
  const {execFileSync}=await import('node:child_process')
  const report=(...opts)=>JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,'..','replay.js'),databasePath,'health',...opts],{encoding:'utf8',stdio:'pipe'}))
  const before=report()
  assert.equal(before.shadow,2)
  assert.equal(before.paired,1)
  assert.equal(before.unavailable,1)
  assert.equal(before.unjudged,1)
  assert.equal(before.byTask.review.readiness.status,'keepShadow')
  assert.ok(before.byTask.review.readiness.reasons.includes('unjudged'))
  assert.equal(before.quality.evidence,'unjudged')
  assert.equal(before.quality.withHealth.acceptRate,null)
  assert.deepEqual(before.unjudgedReasons,{missingVerdict:1})
  assert.deepEqual(before.byTask.review.unjudgedReasons,{missingVerdict:1})
  assert.equal(before.byTask.review.unjudged,1)
  assert.equal(before.changed,1)
  const child={id:'child',header:{origin:'subagent',parentSession:'root',version:1},isOwnSeq:()=>true,
    identity:{label:chosen.descriptionPrefix+' task',seq:1}}
  await f.event(child,{type:'assistant/message',seq:2,data:{turn:1,message:{source:chosen.route}}})
  await f.event({...child,id:'other'},{type:'turn/end',seq:3,data:{turn:1,reason:{kind:'completed'}}})
  await f.postOutcome({recommendationId:chosen.recommendationId,verdict:'accepted'})
  assert.deepEqual(report().unjudgedReasons,{mismatchedCompletion:1})
  await f.event(child,{type:'turn/end',seq:3,data:{turn:1,reason:{kind:'completed'}}})
  await f.postOutcome({recommendationId:chosen.recommendationId,verdict:'accepted'})
  await f.postOutcome({recommendationId:chosen.recommendationId,verdict:'rework'})
  const after=report()
  assert.equal(after.unjudged,0)
  assert.deepEqual(after.unjudgedReasons,{})
  assert.deepEqual(after.byTask.review.unjudgedReasons,{})
  assert.equal(after.byTask.review.unjudged,0)
  assert.deepEqual(after.observed.withoutHealth,{accepted:0,rework:1})
  assert.deepEqual(after.observed.withHealth,{accepted:0,rework:0})
  assert.equal(after.quality.evidence,'oneSided')
  assert.equal(after.byTask.review.quality.withoutHealth.acceptRate,0)
  assert.equal(after.quality.withoutHealth.wilson95[0],0)
  assert.ok(after.quality.withoutHealth.wilson95[1]>.79)
  const second=await select()
  const other={...child,id:'other-2',identity:{label:second.descriptionPrefix+' second',seq:1}}
  await f.event(other,{type:'assistant/message',seq:2,data:{turn:1,message:{source:{provider:'cloud',model:'b'}}}})
  await f.event(other,{type:'turn/end',seq:3,data:{turn:1,reason:{kind:'completed'}}})
  await f.postOutcome({recommendationId:second.recommendationId,verdict:'accepted'})
  const both=report()
  assert.equal(both.byTask.review.readiness.status,'keepShadow')
  assert.ok(both.byTask.review.readiness.reasons.includes('lowWeight'))
  assert.ok(both.byTask.review.readiness.weights.withHealth>0.99)
  assert.equal(both.quality.evidence,'bothObserved')
  assert.equal(both.quality.withHealth.acceptRate,1)
  assert.equal(both.quality.changeCoverage,1)
  assert.equal(both.quality.judgedChanges,2)
  assert.deepEqual(report('--weight-at-ms',String(both.evaluatedAt)),both)
  const later=report('--weight-at-ms',String(both.evaluatedAt + 30*86400000))
  assert.deepEqual(later.quality,both.quality)
  for (const arm of ['withHealth','withoutHealth']) {
    const weight=both.byTask.review.readiness.weights[arm]
    assert.ok(Math.abs(later.byTask.review.readiness.weights[arm]-weight/2)<1e-12)
  }
  assert.throws(()=>report('--weight-at-ms','invalid'),err=>err.status===2)
  const db=new DatabaseSync(databasePath)
  try {
    db.prepare("UPDATE routing_events SET payload=json_set(payload,'$.revision','other') WHERE recommendation_id=? AND kind='delegation-executed'").run(second.recommendationId)
    const revised=report()
    assert.equal(revised.unjudgedReasons.revisionMismatch,1)
    assert.equal(revised.byTask.review.unjudgedReasons.revisionMismatch,1)
    assert.equal(revised.quality.changeCoverage,0.5)
    assert.equal(revised.quality.evidence,'oneSided')
  } finally { db.close() }

})

test('child handoff sets a lower bound on context without relaxing locality or host authorization', async t => {
  const handoff = { system:1000, tools:500, task:500, evidence:13000, images:0, output:2000 }
  for (const engineVersion of ['v1','v2-shadow','v2-active']) {
    const capabilities = {review:95,reasoning:95,coding:95,context:95}
    const routes = [{...small,tier:'frontier',tools:true,capabilities},{...strong,capabilities}]
    const f = await fixture(t,{engineVersion,routes})
    const choose = patch => f.tool.execute(Object.freeze({...args,handoff,...patch}),{agent:{session:f.root}})
    const result = await choose({})
    assert.equal(result.route?.model,strong.model,engineVersion)
    assert.deepEqual(result.advice.childBudget,{requested:9000,componentTotal:17000,required:17000,
      window:32000,remaining:15000,output:2000})
    assert.equal((await choose({tokens:32001})).route,null)
    assert.equal((await choose({localOnly:true,handoff:undefined})).route.model,small.model)
    assert.equal((await choose({localOnly:true})).route,null)
    f.authorize([small])
    assert.equal((await choose({})).advice.childBudget.window,null)
  }
})

test('handoff rejects incomplete, inconsistent, unsafe or unpriced inputs', async t => {
  const f = await fixture(t,{engineVersion:'v2-shadow'})
  const handoff = { system:0, tools:1, task:500, evidence:0, images:0, output:2000 }
  for (const patch of [{images:true},{outputTokens:1},{handoff:null},{handoff:{}},
      ...[{tools:0},{evidence:-1},{extra:0},{system:Number.MAX_SAFE_INTEGER}].map(x=>({handoff:{...handoff,...x}}))]) {
    await assert.rejects(f.tool.execute({...args,handoff,...patch},{agent:{session:f.root}}),/Invalid handoff/)
  }
})
