import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../index.js'
import { openRoutingStore } from '../routing-store.js'
import { resolvePool } from '../auxiliary.js'
import * as policy from '../policy.js'
import { buildAliasIndex, normalizeAliasKey, resolveModelIdentity, validateConfig } from '../policy.js'

const pro = {
  provider: 'deepseek-official', model: 'deepseek-v4-pro', tier: 'frontier', tools: true, images: false, local: false,
  contextWindow: 128000,
  capabilities: { review: 95, reasoning: 95, coding: 95, context: 95, writing: 90, instructions: 90 },
}
const flash = {
  provider: 'deepseek-official', model: 'deepseek-flash', tier: 'frontier', tools: true, images: false, local: false,
  contextWindow: 128000,
  capabilities: { review: 85, reasoning: 85, coding: 85, context: 85, writing: 85, instructions: 84 },
}
const proPair = { provider: pro.provider, model: pro.model }
const flashPair = { provider: flash.provider, model: flash.model }
const args = {
  task: 'review', summary: 'Review deployment', tokens: 9000,
  tools: true, images: false, localOnly: false,
}
const traceWhitelist = new Set(['decisionId', 'recommendationId', 'requestedModel', 'recommendedModel',
  'appliedModel', 'mode', 'reasonCode'])

async function fixture(t, config = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-explicit-routing-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { routes = [pro, flash], databasePath = join(dir, 'routing.sqlite3'), ...rest } = config
  const logFile = join(dir, 'legacy.jsonl')
  const calls = []
  const traceEvents = []
  let allowed = routes.map(r => ({ provider: r.provider, model: r.model }))
  let listener, eventListener, tool, stateRoute
  const effects = []
  t.after(async () => { for (const off of effects) await off() })
  const root = { id: 'root', header: {}, isOwnSeq: () => true }
  const sessions = new Map([[root.id, root]])
  const stop = { type: 'finish', reason: { kind: 'stop' } }
  const ctx = {
    on: (event, cb) => {
      if (event === 'llm/stream') listener = cb
      else if (event === 'session/event') eventListener = cb
    },
    effect: cb => { const off = cb(); if (typeof off === 'function') effects.push(off) },
    inject: (_, callback) => callback({
      webServer: { register: route => {
        if (route.path === '/model-routing/state') stateRoute = route
      } },
    }),
    sessions, sessionProjections: { getProjections: session => ({ values: { subagent: session.identity } }) },
    get: key => {
      if (key === 'subagentModelSelection') return { allowedRoutes: () => allowed }
      if (key === 'workflowTrace') return { ingest: event => { traceEvents.push(event); return { accepted: true } } }
      return undefined
    },
    llm: {
      resolveModelInfo: async () => ({}),
      stream: o => listener(o, () => { calls.push(o); return [stop] }),
    },
    tokenMeter: { estimateMessage: () => 4 },
    tools: { register: definition => { tool = definition } },
    systemPrompt: { section() {} },
  }
  apply(ctx, { respectHostAuthorization: false, ...rest, routes, databasePath, logFile })
  async function requestState(principal = { kind: 'owner' }) {
    let status, payload
    await stateRoute.handler({ url: '/model-routing/state?limit=1000' }, {
      writeHead: code => { status = code },
      end: body => { payload = body ? JSON.parse(body) : null },
    }, { principal })
    return { status, payload }
  }
  async function state() {
    const result = await requestState()
    assert.equal(result.status, 200)
    return result.payload
  }
  async function records() {
    return (await state()).rows.reverse()
  }
  return {
    ctx, calls, traceEvents, tool, root, sessions, logFile, databasePath,
    state, records, requestState,
    event: (session, event) => eventListener(session, event),
    execute: (overrides = {}, exec = { agent: { session: root } }) => tool.execute({ ...args, ...overrides }, exec),
    authorize: list => { allowed = list.map(r => ({ provider: r.provider, model: r.model })) },
  }
}

// Stub the OpenRouter decisions endpoint and the credential lookup so the test can
// count remote classification dispatches (Jev model-decision and V2 task-classification)
// without a live key or network. Returns the array of captured decisions dispatches.
function stubOpenRouter(t, body = { answers: {} }) {
  const originalFetch = globalThis.fetch
  const originalKey = process.env.OPENROUTER_API_KEY
  const dispatches = []
  process.env.OPENROUTER_API_KEY = 'test-key'
  globalThis.fetch = async (url, init) => {
    dispatches.push({ url: String(url), body: init?.body ?? null })
    return Response.json(body)
  }
  t.after(() => {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = originalKey
  })
  return dispatches
}

// ---------------------------------------------------------------------------
// Policy exports, alias validation and resolution
// ---------------------------------------------------------------------------

test('policy keeps base eligibility out of policy.js and exports the explicit identity helpers', () => {
  assert.equal('eligible' in policy, false)
  for (const name of ['resolveModelIdentity', 'buildAliasIndex', 'normalizeAliasKey']) {
    assert.equal(typeof policy[name], 'function', name)
  }
  assert.equal(normalizeAliasKey('  DeepSeek   Flash  '), 'deepseek flash')
  assert.equal(normalizeAliasKey(''), null)
  assert.equal(normalizeAliasKey('   '), null)
  assert.equal(normalizeAliasKey(null), null)
  assert.equal(normalizeAliasKey('a\u0000b'), null)
  assert.equal(normalizeAliasKey('a'.repeat(129)), null)
})

test('modelAliases config validates duplicates, route collisions, unknown, ambiguous and malformed targets', () => {
  const routes = [pro, flash]
  validateConfig({ routes, modelAliases: {
    'deepseek-flash': 'deepseek-official/deepseek-flash',
    pro: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
  } })
  assert.throws(() => validateConfig({ routes, modelAliases: {
    'DeepSeek Flash': 'deepseek-official/deepseek-flash',
    ' deepseek   flash ': 'deepseek-official/deepseek-v4-pro',
  } }), /Duplicate modelAliases key: deepseek flash/)
  assert.throws(() => validateConfig({ routes, modelAliases: {
    'DEEPSEEK-OFFICIAL/DeepSeek-Flash': 'deepseek-official/deepseek-flash',
  } }), /collides with a route/)
  assert.throws(() => validateConfig({ routes, modelAliases: {
    flash: 'deepseek-official/missing',
  } }), /modelAliases target not configured/)
  for (const target of ['flash', { provider: 'deepseek-official' }, ' deepseek-official/deepseek-flash', null, 3]) {
    assert.throws(() => validateConfig({ routes, modelAliases: { flash: target } }),
      /Invalid modelAliases target/, String(target))
  }
  for (const modelAliases of [null, [], 'flash', 3]) {
    assert.throws(() => validateConfig({ routes, modelAliases }), /Invalid modelAliases/, String(modelAliases))
  }
  for (const key of ['', '   ', 'a\u0000b', 'a'.repeat(129)]) {
    assert.throws(() => validateConfig({ routes, modelAliases: {
      [key]: 'deepseek-official/deepseek-flash',
    } }), /Invalid modelAliases key/, JSON.stringify(key))
  }
  const caseDuplicates = [
    { provider: 'p', model: 'M', tier: 'cheap' },
    { provider: 'p', model: 'm', tier: 'cheap' },
  ]
  validateConfig({ routes: caseDuplicates })
  assert.throws(() => validateConfig({ routes: caseDuplicates, modelAliases: { alias: 'p/M' } }),
    /Ambiguous modelAliases target/)
})

test('alias resolution is case and whitespace insensitive, canonicalizes route casing and rejects invalid input', () => {
  const rawAliases = { '  DeepSeek   Flash  ': { provider: 'DEEPSEEK-OFFICIAL', model: 'DEEPSEEK-FLASH' } }
  validateConfig({ routes: [pro, flash], modelAliases: rawAliases })
  const index = buildAliasIndex(rawAliases, [pro, flash])
  assert.ok(index.has('deepseek flash'))
  assert.deepEqual(index.get('deepseek flash'), flashPair)
  assert.deepEqual(resolveModelIdentity('deepseek flash', [pro, flash], index),
    { target: flashPair, mode: 'alias' })
  assert.deepEqual(resolveModelIdentity('  DeepSeek   FLASH  ', [pro, flash], index),
    { target: flashPair, mode: 'alias' })
  assert.deepEqual(resolveModelIdentity('deepseek-official/deepseek-flash', [pro, flash], index),
    { target: flashPair, mode: 'strict' })
  assert.deepEqual(resolveModelIdentity('DEEPSEEK-OFFICIAL/DEEPSEEK-FLASH', [pro, flash], index),
    { target: flashPair, mode: 'strict' })
  assert.deepEqual(resolveModelIdentity({ provider: 'DEEPSEEK-OFFICIAL', model: 'DeepSeek-Flash' }, [pro, flash], index),
    { target: flashPair, mode: 'strict' })
  assert.deepEqual(resolveModelIdentity({ provider: 'deepseek-official', model: 'deepseek-v4-pro' }, [pro, flash], index),
    { target: proPair, mode: 'strict' })
  assert.deepEqual(resolveModelIdentity('missing', [pro, flash], index), { error: 'unknown-model' })
  assert.deepEqual(resolveModelIdentity('deepseek-official/missing', [pro, flash], index), { error: 'unknown-model' })
  for (const input of [{ provider: 'x' }, { provider: ' p', model: 'm' }, { provider: 'p', model: '' },
    { provider: 'p', model: 'm\n' }, 1, [], null, '', '   ']) {
    assert.deepEqual(resolveModelIdentity(input, [pro, flash], index), { error: 'invalid' }, JSON.stringify(input))
  }
})

test('same model name across providers resolves by provider and alias target', () => {
  const alpha = { provider: 'alpha', model: 'flash', tier: 'cheap' }
  const beta = { provider: 'beta', model: 'flash', tier: 'cheap' }
  const routes = [alpha, beta]
  const aliases = { flash: 'alpha/flash', 'beta flash': 'beta/flash' }
  validateConfig({ routes, modelAliases: aliases })
  const index = buildAliasIndex(aliases, routes)
  assert.deepEqual(resolveModelIdentity('flash', routes, index),
    { target: { provider: 'alpha', model: 'flash' }, mode: 'alias' })
  assert.deepEqual(resolveModelIdentity('beta flash', routes, index),
    { target: { provider: 'beta', model: 'flash' }, mode: 'alias' })
  assert.deepEqual(resolveModelIdentity('alpha/flash', routes, index),
    { target: { provider: 'alpha', model: 'flash' }, mode: 'strict' })
  assert.deepEqual(resolveModelIdentity({ provider: 'beta', model: 'flash' }, routes, index),
    { target: { provider: 'beta', model: 'flash' }, mode: 'strict' })
})

test('case-variant duplicate routes resolve to an ambiguous-model-alias error', () => {
  const routes = [
    { provider: 'p', model: 'M', tier: 'cheap' },
    { provider: 'p', model: 'm', tier: 'cheap' },
  ]
  assert.deepEqual(resolveModelIdentity({ provider: 'p', model: 'm' }, routes, new Map()),
    { error: 'ambiguous-model-alias' })
  assert.deepEqual(resolveModelIdentity('p/M', routes, new Map()),
    { error: 'ambiguous-model-alias' })
})

// ---------------------------------------------------------------------------
// Base eligibility stays in auxiliary.resolvePool
// ---------------------------------------------------------------------------

test('resolvePool records disabled, unauthorized, locality, tool, image and context rejections', async () => {
  const ctx = { llm: { resolveModelInfo: async () => ({}) } }
  const authorized = list => list.map(r => ({ provider: r.provider, model: r.model }))
  const req = { tokens: 9000, images: false, tools: false, localOnly: false }

  const disabled = { ...flash, enabled: false }
  let rejected = []
  let pool = await resolvePool(ctx, [disabled, pro], req, authorized([disabled, pro]), undefined, undefined, rejected)
  assert.deepEqual(pool.map(r => r.model), [pro.model])
  assert.deepEqual(rejected, [{ provider: flash.provider, model: flash.model, reason: 'model-disabled' }])

  rejected = []
  pool = await resolvePool(ctx, [pro, flash], req, authorized([pro]), undefined, undefined, rejected)
  assert.deepEqual(pool.map(r => r.model), [pro.model])
  assert.deepEqual(rejected, [{ provider: flash.provider, model: flash.model, reason: 'unauthorized' }])
  rejected = []
  pool = await resolvePool(ctx, [pro], req, [], undefined, undefined, rejected)
  assert.deepEqual(pool, [])
  assert.equal(rejected[0].reason, 'unauthorized')

  rejected = []
  pool = await resolvePool(ctx, [pro, flash], { ...req, localOnly: true }, authorized([pro, flash]),
    undefined, undefined, rejected)
  assert.deepEqual(pool, [])
  assert.ok(rejected.every(r => r.reason === 'not-local'))
  pool = await resolvePool(ctx, [pro, flash], req, authorized([pro, flash]))
  assert.deepEqual(pool.map(r => r.model), [pro.model, flash.model])
  const local = { ...pro, provider: 'local', model: 'a', local: true }
  pool = await resolvePool(ctx, [local], { ...req, localOnly: true }, authorized([local]))
  assert.deepEqual(pool.map(r => r.model), [local.model])

  rejected = []
  pool = await resolvePool(ctx, [{ ...flash, tools: false }, pro], { ...req, tools: true },
    authorized([flash, pro]), undefined, undefined, rejected)
  assert.deepEqual(pool.map(r => r.model), [pro.model])
  assert.deepEqual(rejected, [{ provider: flash.provider, model: flash.model, reason: 'tools-required' }])

  rejected = []
  pool = await resolvePool(ctx, [flash, { ...pro, images: true }], { ...req, images: true },
    authorized([flash, pro]), undefined, undefined, rejected)
  assert.deepEqual(pool.map(r => r.model), [pro.model])
  assert.deepEqual(rejected, [{ provider: flash.provider, model: flash.model, reason: 'images-required' }])
  rejected = []
  const imageInfoCtx = { llm: { resolveModelInfo: async () => ({ inputModalities: ['image'] }) } }
  pool = await resolvePool(imageInfoCtx, [{ ...flash, images: false }], { ...req, images: true },
    authorized([flash]), undefined, undefined, rejected)
  assert.deepEqual(pool, [])
  assert.equal(rejected[0].reason, 'images-required')

  rejected = []
  pool = await resolvePool(ctx, [{ ...flash, contextWindow: 8000 }, pro], req, authorized([flash, pro]),
    undefined, undefined, rejected)
  assert.deepEqual(pool.map(r => r.model), [pro.model])
  assert.deepEqual(rejected, [{ provider: flash.provider, model: flash.model, reason: 'context-too-small' }])
  rejected = []
  const narrowInfoCtx = { llm: { resolveModelInfo: async () => ({ context: { contextWindow: 8000 } }) } }
  pool = await resolvePool(narrowInfoCtx, [flash], req, authorized([flash]), undefined, undefined, rejected)
  assert.deepEqual(pool, [])
  assert.equal(rejected[0].reason, 'context-too-small')

  rejected = []
  const multiple = { ...flash, enabled: false, local: false }
  pool = await resolvePool(ctx, [multiple], { ...req, localOnly: true }, [], undefined, undefined, rejected)
  assert.deepEqual(pool, [])
  assert.deepEqual(rejected, [{ provider: flash.provider, model: flash.model, reason: 'model-disabled' }])
})

// ---------------------------------------------------------------------------
// Tool schema, routing modes and explicit selection
// ---------------------------------------------------------------------------

test('strictModel schema accepts object and string forms for every engine and rejects malformed inputs', async t => {
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, { engineVersion, routes: [pro, flash] })
    const schema = f.tool.parameters.properties.strictModel
    assert.ok(schema, engineVersion + ' must advertise strictModel')
    assert.equal(schema.oneOf.length, 2)
    assert.deepEqual(schema.oneOf.map(s => s.type), ['object', 'string'])
    assert.deepEqual(schema.oneOf[0].required, ['provider', 'model'])
    for (const strictModel of [null, {}, 3, [], { provider: 'p' }, { provider: '', model: 'm' },
      { provider: ' p', model: 'm' }, '   ']) {
      await assert.rejects(f.execute({ strictModel }), /Invalid strictModel/,
        engineVersion + ' ' + JSON.stringify(strictModel))
    }
  }
})

test('explicit Pro and Flash are selected across V1, v2-shadow and v2-active over task defaults', async t => {
  const targets = [
    { target: pro, defaultModel: flash.model },
    { target: flash, defaultModel: pro.model },
  ]
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    for (const { target, defaultModel } of targets) {
      const pair = { provider: target.provider, model: target.model }
      const f = await fixture(t, {
        engineVersion, routes: [pro, flash],
        taskModel: { review: 'deepseek-official/' + defaultModel },
      })
      const out = await f.execute({ strictModel: pair })
      const label = engineVersion + '/' + target.model
      assert.deepEqual(out.route, pair, label)
      assert.equal(out.reason, engineVersion === 'v2-active' ? 'v2-ranked' : 'task-rule', label)
      assert.equal(out.pinStatus, 'applied', label)
      assert.equal(out.diagnostics.requestMode, 'strict', label)
      assert.deepEqual(out.diagnostics.requested, pair, label)
      assert.equal(out.diagnostics.recommended.model, target.model, label)
      assert.equal(out.diagnostics.engine, engineVersion === 'v2-active' ? 'v2' : 'v1', label)
      const rec = (await f.records()).find(r => r.id === out.decisionEventId)
      assert.ok(rec, label + ' recommendation row')
      assert.equal(rec.kind, 'delegation-recommendation', label)
      assert.equal(rec.requestMode, 'strict', label)
      assert.deepEqual(rec.requestedModel, pair, label)
      assert.deepEqual(rec.route, pair, label)
      assert.equal(rec.pinStatus, 'applied', label)
      assert.deepEqual(rec.rejected, [], label)
      const d = (await f.state()).delegations[0]
      assert.equal(d.requestMode, 'strict', label)
      assert.deepEqual(d.requestedModel, pair, label)
      assert.deepEqual(d.route, pair, label)
      assert.equal(d.executed, null, label)
      assert.equal(d.status, 'recommended', label)
      assert.equal(d.pinStatus, 'applied', label)
    }
  }
})

test('v2-shadow and v2-active accept strictModel for write while V1 keeps its task vocabulary', async t => {
  const v1 = await fixture(t, { engineVersion: 'v1', routes: [pro, flash] })
  await assert.rejects(v1.execute({
    task: 'write', summary: 'Draft an English guide', strictModel: flashPair,
  }), /Invalid delegation requirements/)
  for (const engineVersion of ['v2-shadow', 'v2-active']) {
    const f = await fixture(t, {
      engineVersion, routes: [pro, flash],
      taskModel: { write: 'deepseek-official/deepseek-v4-pro' },
    })
    const out = await f.execute({
      task: 'write', summary: 'Draft an English guide', strictModel: flashPair,
    })
    assert.deepEqual(out.route, flashPair, engineVersion)
    assert.equal(out.reason, engineVersion === 'v2-active' ? 'v2-ranked' : 'task-rule', engineVersion)
    assert.equal(out.task, 'write', engineVersion)
    assert.equal(out.diagnostics.requestMode, 'strict', engineVersion)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.task, 'write', engineVersion)
    assert.equal(rec.requestMode, 'strict', engineVersion)
    assert.deepEqual(rec.requestedModel, flashPair, engineVersion)
  }
})

test('v2-active keeps explicit strict selection on tasks outside activeTasks and preserves the shadow comparison', async t => {
  const f = await fixture(t, {
    engineVersion: 'v2-active', routes: [pro, flash], v2: { activeTasks: ['plan'] },
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const out = await f.execute({ strictModel: flashPair })
  assert.deepEqual(out.route, flashPair)
  assert.equal(out.reason, 'task-rule')
  assert.ok(!('engineVersion' in out))
  assert.equal(out.diagnostics.engine, 'v1')
  assert.equal(out.diagnostics.requestMode, 'strict')
  const rec = (await f.records()).find(r => r.id === out.decisionEventId)
  assert.equal(rec.v2.mode, 'shadow')
  assert.deepEqual(rec.v2.route, flashPair)
  assert.equal(rec.requestMode, 'strict')
  assert.deepEqual(rec.requestedModel, flashPair)
})

test('automatic routing is unchanged and explicit strict selection overrides score preference', async t => {
  const binding = {
    candidates: ['deepseek-official/deepseek-v4-pro', 'deepseek-official/deepseek-flash'],
    strategy: 'ranked', fallback: 'none',
  }
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, { engineVersion, routes: [pro, flash], taskModel: { review: binding } })
    const automatic = await f.execute()
    assert.deepEqual(automatic.route, proPair, engineVersion + ' automatic')
    const autoRec = (await f.records()).find(r => r.id === automatic.decisionEventId)
    assert.equal(autoRec.requestMode, null, engineVersion + ' automatic has no explicit request')
    assert.equal(autoRec.requestedModel, null, engineVersion + ' automatic has no explicit request')
    const explicit = await f.execute({ strictModel: flashPair })
    assert.deepEqual(explicit.route, flashPair, engineVersion + ' explicit Flash')
    assert.equal(explicit.diagnostics.requestMode, 'strict', engineVersion)
    assert.deepEqual(explicit.diagnostics.requested, flashPair, engineVersion)
    const rec = (await f.records()).find(r => r.id === explicit.decisionEventId)
    assert.equal(rec.requestMode, 'strict', engineVersion)
    assert.deepEqual(rec.requestedModel, flashPair, engineVersion)
  }
})

test('strict target outside a fallback:none strategy candidate set is rejected in V1 and shadow', async t => {
  const binding = {
    candidates: ['deepseek-official/deepseek-flash'],
    strategy: 'ranked', fallback: 'none',
  }
  for (const engineVersion of ['v1', 'v2-shadow']) {
    const f = await fixture(t, {
      engineVersion, routes: [pro, flash], taskModel: { review: binding },
    })
    const out = await f.execute({ strictModel: proPair })
    const label = engineVersion
    assert.equal(out.route, null, label + ' must not widen fallback:none')
    assert.equal(out.reason, 'no-eligible-route', label)
    assert.equal(out.recommendationId, null, label)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.route, null, label)
    assert.equal(rec.reason, 'no-eligible-route', label)
    assert.equal(rec.requestMode, 'strict', label)
    assert.deepEqual(rec.requestedModel, proPair, label)
    const d = (await f.state()).delegations[0]
    assert.equal(d.status, 'not-delegated', label)
    assert.equal(d.route, null, label)
    assert.equal(d.executed, null, label)
  }
})

test('V2 explicit Flash overrides a higher-quality configured preference', async t => {
  const binding = {
    candidates: ['deepseek-official/deepseek-v4-pro', 'deepseek-official/deepseek-flash'],
    strategy: 'ranked', fallback: 'none',
  }
  const f = await fixture(t, {
    engineVersion: 'v2-active', routes: [pro, { ...flash, capabilities: { review: 72, reasoning: 72, coding: 72, context: 72 } }],
    taskModel: { review: binding },
  })
  const automatic = await f.execute()
  assert.deepEqual(automatic.route, proPair)
  const explicit = await f.execute({ strictModel: flashPair })
  assert.deepEqual(explicit.route, flashPair)
  const rec = (await f.records()).find(r => r.id === explicit.decisionEventId)
  assert.equal(rec.selection.actualStrategy, 'ranked')
  assert.ok(rec.selection.candidateRejections.some(r =>
    r.provider === pro.provider && r.model === pro.model && r.reason === 'strict-model'))
})

test('v2-shadow never lets its comparison override the returned strict decision', async t => {
  const lowFlash = { ...flash, capabilities: { review: 20, reasoning: 20, coding: 20, context: 20 } }
  const f = await fixture(t, {
    engineVersion: 'v2-shadow', routes: [pro, lowFlash],
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const out = await f.execute({ strictModel: flashPair })
  assert.deepEqual(out.route, flashPair)
  assert.equal(out.reason, 'task-rule')
  assert.equal(out.diagnostics.engine, 'v1')
  const rec = (await f.records()).find(r => r.id === out.decisionEventId)
  assert.equal(rec.v2.mode, 'shadow')
  assert.equal(rec.v2.route, null)
  const flashRow = rec.v2.ranking.find(r => r.model === flash.model)
  assert.ok(flashRow.reasons.includes('quality'))
  assert.deepEqual(rec.route, flashPair)
  assert.equal((await f.state()).delegations[0].route.model, flash.model)
})

// ---------------------------------------------------------------------------
// Explicit unavailable requests, aliases and eligibility integration
// ---------------------------------------------------------------------------

test('unavailable explicit endpoints return null without silent fallback in every engine', async t => {
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, {
      engineVersion, routes: [pro, { ...flash, enabled: false }],
      taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
    })
    const out = await f.execute({ strictModel: flashPair })
    assert.equal(out.route, null, engineVersion)
    assert.equal(out.reason, engineVersion === 'v2-active' ? 'v2-no-eligible-route' : 'model-disabled', engineVersion)
    assert.equal(out.recommendationId, null, engineVersion)
    assert.equal(out.descriptionPrefix, undefined, engineVersion)
    assert.equal(out.pinStatus, 'model-disabled', engineVersion)
    assert.equal(out.diagnostics.recommended, null, engineVersion)
    assert.equal(out.diagnostics.candidates.excluded['model-disabled'], 1, engineVersion)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.reason, out.reason, engineVersion)
    assert.equal(rec.route, null, engineVersion)
    assert.equal(rec.recommendationId, null, engineVersion)
    assert.equal(rec.requestMode, 'strict', engineVersion)
    assert.deepEqual(rec.requestedModel, flashPair, engineVersion)
    assert.deepEqual(rec.rejected, [{ provider: flash.provider, model: flash.model, reason: 'model-disabled' }], engineVersion)
    if (engineVersion !== 'v1') assert.equal(rec.v2.route, null, engineVersion)
    const d = (await f.state()).delegations[0]
    assert.equal(d.status, 'not-delegated', engineVersion)
    assert.equal(d.route, null, engineVersion)
    assert.equal(d.executed, null, engineVersion)
    assert.equal(d.requestMode, 'strict', engineVersion)
    assert.deepEqual(d.requestedModel, flashPair, engineVersion)
    assert.deepEqual(d.rejected, [{ provider: flash.provider, model: flash.model, reason: 'model-disabled' }], engineVersion)
  }
})

test('base eligibility rejections keep explicit strict selection null with the first reason', async t => {
  const cases = [
    { name: 'unauthorized', config: { respectHostAuthorization: true }, prepare: f => f.authorize([pro]),
      expected: 'unauthorized' },
    { name: 'not-local', config: {}, overrides: { localOnly: true }, expected: 'not-local' },
    { name: 'tools-required', config: { routes: [pro, { ...flash, tools: false }] }, expected: 'tools-required' },
    { name: 'images-required', config: { routes: [pro, flash] }, overrides: { images: true }, expected: 'images-required' },
    { name: 'context-too-small', config: { routes: [pro, { ...flash, contextWindow: 8000 }] }, expected: 'context-too-small' },
  ]
  for (const item of cases) {
    const f = await fixture(t, {
      ...(item.config ?? {}),
      routes: item.config.routes ?? [pro, flash],
      taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
    })
    item.prepare?.(f)
    const out = await f.execute({ strictModel: flashPair, ...(item.overrides ?? {}) })
    assert.equal(out.route, null, item.name)
    assert.equal(out.reason, item.expected, item.name)
    assert.equal(out.recommendationId, null, item.name)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.route, null, item.name)
    assert.equal(rec.requestMode, 'strict', item.name)
    assert.deepEqual(rec.requestedModel, flashPair, item.name)
    const rejection = rec.rejected.find(r => r.provider === flash.provider && r.model === flash.model)
    assert.equal(rejection?.reason, item.expected, item.name)
    const d = (await f.state()).delegations[0]
    assert.equal(d.status, 'not-delegated', item.name)
    assert.equal(d.executed, null, item.name)
  }
})

test('v2-active budget violations reject the explicit endpoint with a ranking reason', async t => {
  const pricedFlash = { ...flash, pricing: { input: 10, output: 10 } }
  const f = await fixture(t, {
    engineVersion: 'v2-active', routes: [pricedFlash], taskModel: { review: 'deepseek-official/deepseek-flash' },
  })
  const out = await f.execute({ strictModel: flashPair, outputTokens: 3000, maxCostUsd: 0.001 })
  assert.equal(out.route, null)
  assert.equal(out.reason, 'v2-no-eligible-route')
  assert.equal(out.pinStatus, 'budget')
  assert.deepEqual(out.diagnostics.candidates, { total: 1, eligible: 0, excluded: { budget: 1 } })
  const rec = (await f.records()).find(r => r.id === out.decisionEventId)
  assert.equal(rec.requestMode, 'strict')
  assert.deepEqual(rec.requestedModel, flashPair)
  assert.ok(rec.v2.ranking.find(r => r.model === flash.model).reasons.includes('budget'))
  assert.equal((await f.state()).delegations[0].status, 'not-delegated')
})

test('configured aliases resolve case and whitespace normalized requests and refuse unknown names', async t => {
  const aliases = {
    'DeepSeek Flash': 'deepseek-official/deepseek-flash',
    pro: { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
  }
  const f = await fixture(t, {
    routes: [pro, flash], modelAliases: aliases,
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const s = await f.state()
  assert.deepEqual(s.modelAliases, {
    'DeepSeek Flash': 'deepseek-official/deepseek-flash',
    pro: 'deepseek-official/deepseek-v4-pro',
  })

  const aliasOut = await f.execute({ strictModel: '  deepseek   FLASH  ' })
  assert.deepEqual(aliasOut.route, flashPair)
  assert.equal(aliasOut.reason, 'task-rule')
  assert.equal(aliasOut.pinStatus, 'applied')
  assert.equal(aliasOut.diagnostics.requestMode, 'alias')
  assert.deepEqual(aliasOut.diagnostics.requested, flashPair)
  const aliasRec = (await f.records()).find(r => r.id === aliasOut.decisionEventId)
  assert.equal(aliasRec.requestMode, 'alias')
  assert.deepEqual(aliasRec.requestedModel, flashPair)

  const canonicalOut = await f.execute({ strictModel: 'deepseek-official/deepseek-flash' })
  assert.deepEqual(canonicalOut.route, flashPair)
  assert.equal(canonicalOut.pinStatus, 'applied')
  assert.deepEqual(canonicalOut.diagnostics.requested, flashPair)
  assert.equal(canonicalOut.diagnostics.requestMode, 'strict')
  const canonicalRec = (await f.records()).find(r => r.id === canonicalOut.decisionEventId)
  assert.deepEqual(canonicalRec.requestedModel, flashPair)
  assert.equal(canonicalRec.requestMode, 'strict')

  const unknown = await f.execute({ strictModel: 'missing-alias' })
  assert.equal(unknown.route, null)
  assert.equal(unknown.reason, 'unknown-model')
  assert.equal(unknown.recommendationId, null)
  assert.equal(unknown.diagnostics.requestMode, 'alias')
  const unknownRec = (await f.records()).find(r => r.id === unknown.decisionEventId)
  assert.equal(unknownRec.requestedModel, null)
  assert.equal(unknownRec.requestMode, 'alias')
  assert.equal(unknownRec.reason, 'unknown-model')
  const d = (await f.state()).delegations[0]
  assert.equal(d.status, 'not-delegated')
  assert.equal(d.requestMode, 'alias')
  assert.equal(d.requestedModel, null)
})

test('unknown explicit models and aliases refuse without fallback in V1 and shadow', async t => {
  for (const engineVersion of ['v1', 'v2-shadow']) {
    for (const strictModel of ['missing-alias', { provider: 'deepseek-official', model: 'missing' }]) {
      const f = await fixture(t, {
        engineVersion, routes: [pro, flash],
        taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
      })
      const out = await f.execute({ strictModel })
      const label = engineVersion + '/' + JSON.stringify(strictModel)
      assert.equal(out.route, null, label)
      assert.equal(out.reason, 'unknown-model', label)
      assert.equal(out.recommendationId, null, label)
      assert.equal(out.descriptionPrefix, undefined, label)
      const rec = (await f.records()).find(r => r.id === out.decisionEventId)
      assert.equal(rec.route, null, label)
      assert.equal(rec.reason, 'unknown-model', label)
      if (typeof strictModel === 'string') {
        assert.equal(rec.requestMode, 'alias', label)
        assert.equal(rec.requestedModel, null, label)
      } else {
        assert.equal(rec.requestMode, 'strict', label)
        assert.deepEqual(rec.requestedModel, strictModel, label)
      }
      if (engineVersion !== 'v1') assert.equal(rec.v2.mode, 'shadow', label)
      const d = (await f.state()).delegations[0]
      assert.equal(d.status, 'not-delegated', label)
      assert.equal(d.route, null, label)
      assert.equal(d.executed, null, label)
    }
  }
})

test('ambiguous route references return ambiguous-model-alias without fallback in V1 and shadow', async t => {
  const routes = [
    { provider: 'alpha', model: 'Flash', tier: 'frontier', tools: true, contextWindow: 32000 },
    { provider: 'alpha', model: 'flash', tier: 'frontier', tools: true, contextWindow: 32000 },
  ]
  for (const engineVersion of ['v1', 'v2-shadow']) {
    const f = await fixture(t, { engineVersion, routes, taskModel: { review: 'alpha/Flash' } })
    const out = await f.execute({ strictModel: { provider: 'alpha', model: 'FLASH' } })
    assert.equal(out.route, null, engineVersion)
    assert.equal(out.reason, 'ambiguous-model-alias', engineVersion)
    assert.equal(out.recommendationId, null, engineVersion)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.reason, 'ambiguous-model-alias', engineVersion)
    assert.equal(rec.requestMode, 'strict', engineVersion)
    assert.deepEqual(rec.requestedModel, { provider: 'alpha', model: 'FLASH' }, engineVersion)
    assert.equal((await f.state()).delegations[0].status, 'not-delegated', engineVersion)
  }
})

test('v2-active refuses unresolved explicit requests instead of silently falling back', async t => {
  for (const strictModel of ['missing-alias', { provider: 'deepseek-official', model: 'missing' }]) {
    const f = await fixture(t, {
      engineVersion: 'v2-active', routes: [pro, flash],
      taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
    })
    const out = await f.execute({ strictModel })
    const label = JSON.stringify(strictModel)
    assert.equal(out.route, null, 'unresolved explicit request must not fall back: ' + label)
    assert.equal(out.reason, 'unknown-model', label)
    assert.equal(out.recommendationId, null, label)
    const d = (await f.state()).delegations[0]
    assert.equal(d.status, 'not-delegated', label)
    assert.equal(d.executed, null, label)
  }
  const caseDuplicates = [
    { provider: 'alpha', model: 'Flash', tier: 'frontier', tools: true, contextWindow: 32000,
      capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'alpha', model: 'flash', tier: 'frontier', tools: true, contextWindow: 32000,
      capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
  ]
  const ambiguous = await fixture(t, { engineVersion: 'v2-active', routes: caseDuplicates })
  const out = await ambiguous.execute({ strictModel: { provider: 'alpha', model: 'FLASH' } })
  assert.equal(out.route, null, 'ambiguous explicit request must not fall back')
  assert.equal(out.reason, 'ambiguous-model-alias')
  assert.equal((await ambiguous.state()).delegations[0].status, 'not-delegated')
})

// ---------------------------------------------------------------------------
// requestMode persistence and legacy records
// ---------------------------------------------------------------------------

test('requestMode persists strict, alias and preferred with present-null distinct from legacy Unknown', async t => {
  const f = await fixture(t, {
    routes: [pro, flash], modelAliases: { 'deepseek flash': 'deepseek-official/deepseek-flash' },
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const strictOut = await f.execute({ strictModel: flashPair })
  assert.equal((await f.records()).find(r => r.id === strictOut.decisionEventId).requestMode, 'strict')
  const aliasOut = await f.execute({ strictModel: 'deepseek flash' })
  assert.equal((await f.records()).find(r => r.id === aliasOut.decisionEventId).requestMode, 'alias')
  const preferredOut = await f.execute()
  const preferredRec = (await f.records()).find(r => r.id === preferredOut.decisionEventId)
  assert.equal(preferredRec.requestMode, 'preferred')
  assert.deepEqual(preferredRec.requestedModel, proPair)
  assert.equal(preferredOut.diagnostics.requestMode, 'preferred')
  assert.deepEqual(preferredOut.diagnostics.requested, proPair)
  assert.equal(preferredOut.pinStatus, 'applied')

  const automatic = await fixture(t, { routes: [pro, flash] })
  const automaticOut = await automatic.execute()
  const automaticRec = (await automatic.records()).find(r => r.id === automaticOut.decisionEventId)
  assert.equal(automaticRec.requestMode, null)
  assert.equal(automaticRec.requestedModel, null)
  assert.equal((await automatic.state()).delegations[0].requestMode, null)

  const dir = await mkdtemp(join(tmpdir(), 'dsh-explicit-legacy-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = await openRoutingStore(join(dir, 'routing.sqlite3'), join(dir, 'legacy.jsonl'), undefined)
  t.after(() => store.close())
  store.insert({ id: 'legacy', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-legacy', task: 'review', summary: 'x', reason: 'tier-rule',
    route: proPair, requestedModel: proPair, policyId: 'pol' })
  store.insert({ id: 'null-mode', time: '2026-01-01T00:00:01.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-null', task: 'review', summary: 'x', reason: 'tier-rule',
    route: proPair, requestedModel: null, requestMode: null, policyId: 'pol' })
  const delegations = store.state({ sessionId: 'parent' }).delegations
  const legacy = delegations.find(d => d.recommendationId === 'rid-legacy')
  assert.equal(legacy.requestMode, 'Unknown')
  assert.deepEqual(legacy.requestedModel, proPair)
  const presentNull = delegations.find(d => d.recommendationId === 'rid-null')
  assert.equal(presentNull.requestMode, null)
  assert.equal(presentNull.requestedModel, null)
})

// ---------------------------------------------------------------------------
// Delegation lifecycle, execution evidence, traces and state endpoint
// ---------------------------------------------------------------------------

test('V1 decision correlates to child start, execution, mismatch evidence and routing.decided without appliedModel', async t => {
  const f = await fixture(t, {
    engineVersion: 'v1', routes: [pro, flash],
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const out = await f.execute({ strictModel: flashPair })
  assert.deepEqual(out.route, flashPair)
  assert.equal(typeof out.recommendationId, 'string')
  assert.equal(typeof out.descriptionPrefix, 'string')
  assert.equal(f.traceEvents.length, 1)
  const [event] = f.traceEvents
  assert.equal(event.kind, 'routing.decided')
  assert.equal(event.sessionId, f.root.id)
  assert.equal(event.attributes.decisionId, out.decisionEventId)
  assert.equal(event.attributes.recommendationId, out.recommendationId)
  assert.equal(event.attributes.requestedModel, 'deepseek-official/deepseek-flash')
  assert.equal(event.attributes.recommendedModel, 'deepseek-official/deepseek-flash')
  assert.equal(event.attributes.reasonCode, 'task-rule')
  assert.ok(!('appliedModel' in event.attributes))
  for (const key of Object.keys(event.attributes)) assert.ok(traceWhitelist.has(key), key)

  const child = {
    id: 'child', header: { origin: 'subagent', parentSession: 'root', version: 1 }, isOwnSeq: () => true,
    identity: { label: out.descriptionPrefix + ' review task', seq: 1 },
  }
  f.sessions.set(child.id, child)
  await f.event(child, { seq: 2, type: 'subagent/descriptor',
    data: { agentProvider: flash.provider, agentModel: flash.model } })
  await f.event(child, { seq: 3, type: 'assistant/message',
    data: { turn: 1, message: { source: proPair } } })
  await f.event(child, { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

  const rows = await f.records()
  const linked = rows.filter(r => r.recommendationId === out.recommendationId)
  assert.deepEqual(linked.map(r => r.kind),
    ['delegation-recommendation', 'delegation-start', 'delegation-executed', 'delegation-turn'])
  assert.deepEqual(linked[1].requested, flashPair)
  assert.deepEqual(linked[2].executed, proPair)
  assert.equal(linked[2].turn, 1)
  assert.equal(linked[2].revision, 'default')
  assert.equal(linked[3].outcome, 'completed')
  assert.equal(f.traceEvents.length, 1)
  assert.ok(!('appliedModel' in f.traceEvents[0].attributes))

  const d = (await f.state()).delegations[0]
  assert.equal(d.recommendationId, out.recommendationId)
  assert.deepEqual(d.requestedModel, flashPair)
  assert.equal(d.requestMode, 'strict')
  assert.deepEqual(d.route, flashPair)
  assert.deepEqual(d.childRequestedModel, flashPair)
  assert.deepEqual(d.executed, proPair)
  assert.equal(d.status, 'completed')
  assert.equal(d.turnCount, 1)
  assert.equal(d.lastOutcome, 'completed')
  assert.equal(d.childSessionId, 'child')
})

test('routing.decided publishes strict requested/recommended metadata without appliedModel for all engines', async t => {
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, {
      engineVersion, routes: [pro, flash],
      taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
    })
    const out = await f.execute({ strictModel: flashPair })
    assert.equal(f.traceEvents.length, 1, engineVersion)
    const [event] = f.traceEvents
    assert.equal(event.attributes.requestedModel, 'deepseek-official/deepseek-flash', engineVersion)
    assert.equal(event.attributes.recommendedModel, 'deepseek-official/deepseek-flash', engineVersion)
    assert.ok(!('appliedModel' in event.attributes), engineVersion)
    assert.equal(event.attributes.mode, engineVersion === 'v1' ? undefined
      : engineVersion === 'v2-shadow' ? 'shadow' : 'active', engineVersion)
    for (const key of Object.keys(event.attributes)) assert.ok(traceWhitelist.has(key), key)
  }
})

test('delegation rejection leaves no recommendation prefix or executed evidence', async t => {
  const f = await fixture(t, {
    engineVersion: 'v1', routes: [pro, { ...flash, enabled: false }],
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const out = await f.execute({ strictModel: flashPair })
  assert.equal(out.route, null)
  assert.equal(out.recommendationId, null)
  assert.equal(out.descriptionPrefix, undefined)
  const rows = await f.records()
  assert.equal(rows.some(r => r.kind === 'delegation-executed'), false)
  const d = (await f.state()).delegations[0]
  assert.equal(d.status, 'not-delegated')
  assert.equal(d.route, null)
  assert.equal(d.requestedModel.model, flash.model)
  assert.equal(d.requestMode, 'strict')
  assert.equal(d.executed, null)
  assert.equal(d.childSessionId, null)
  assert.equal(d.childRequestedModel, null)
})

test('owner state exposes modelAliases, requested/rejected and execution evidence and denies guests', async t => {
  const f = await fixture(t, {
    engineVersion: 'v1', routes: [pro, flash],
    modelAliases: { 'deepseek flash': 'deepseek-official/deepseek-flash' },
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const ok = await f.execute({ strictModel: flashPair })
  const rejectedOut = await f.execute({ strictModel: flashPair, images: true })
  assert.equal(rejectedOut.route, null)
  const child = {
    id: 'child', header: { origin: 'subagent', parentSession: 'root', version: 1 }, isOwnSeq: () => true,
    identity: { label: ok.descriptionPrefix + ' review task', seq: 1 },
  }
  f.sessions.set(child.id, child)
  await f.event(child, { seq: 2, type: 'subagent/descriptor',
    data: { agentProvider: flash.provider, agentModel: flash.model } })
  await f.event(child, { seq: 3, type: 'assistant/message',
    data: { turn: 1, message: { source: proPair } } })
  await f.event(child, { seq: 4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

  const state = await f.state()
  assert.deepEqual(state.modelAliases, { 'deepseek flash': 'deepseek-official/deepseek-flash' })
  const rec = state.rows.find(r => r.id === ok.decisionEventId)
  assert.deepEqual(rec.requestedModel, flashPair)
  assert.equal(rec.requestMode, 'strict')
  assert.deepEqual(rec.route, flashPair)
  const rejected = state.rows.find(r => r.id === rejectedOut.decisionEventId)
  assert.equal(rejected.route, null)
  assert.equal(rejected.reason, 'images-required')
  assert.deepEqual(rejected.rejected.map(r => [r.provider, r.model, r.reason]),
    [[pro.provider, pro.model, 'images-required'], [flash.provider, flash.model, 'images-required']])
  const okDelegation = state.delegations.find(d => d.recommendationId === ok.recommendationId)
  assert.deepEqual(okDelegation.requestedModel, flashPair)
  assert.equal(okDelegation.requestMode, 'strict')
  assert.deepEqual(okDelegation.route, flashPair)
  assert.deepEqual(okDelegation.executed, proPair)
  assert.equal(okDelegation.status, 'completed')
  const rejectedDelegation = state.delegations.find(d => d.recommendationId === null)
  assert.equal(rejectedDelegation.status, 'not-delegated')
  assert.equal(rejectedDelegation.route, null)
  assert.deepEqual(rejectedDelegation.requestedModel, flashPair)
  assert.equal(rejectedDelegation.executed, null)

  const guest = await f.requestState({ kind: 'guest' })
  assert.equal(guest.status, 403)
  assert.equal(guest.payload.error, 'Owner access required')
})

test('config reload keeps stored records readable and resolves the new alias map and policy', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-explicit-reload-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'routing.sqlite3')
  const writer = await fixture(t, {
    databasePath, routes: [pro, flash],
    modelAliases: { flash: 'deepseek-official/deepseek-flash' },
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' },
  })
  const first = await writer.execute({ strictModel: 'flash' })
  assert.deepEqual(first.route, flashPair)
  const firstRec = (await writer.records()).find(r => r.id === first.decisionEventId)

  const reader = await fixture(t, {
    databasePath, routes: [pro, flash],
    modelAliases: { writer: 'deepseek-official/deepseek-v4-pro' },
    taskModel: { review: 'deepseek-official/deepseek-flash' },
  })
  const reloadedState = await reader.state()
  assert.deepEqual(reloadedState.modelAliases, { writer: 'deepseek-official/deepseek-v4-pro' })
  const oldRec = reloadedState.rows.find(r => r.id === first.decisionEventId)
  assert.deepEqual(oldRec, firstRec)
  assert.equal(oldRec.requestMode, 'alias')
  assert.deepEqual(oldRec.requestedModel, flashPair)

  const unknownAlias = await reader.execute({ strictModel: 'flash' })
  assert.equal(unknownAlias.route, null)
  assert.equal(unknownAlias.reason, 'unknown-model')
  assert.equal((await reader.records()).find(r => r.id === unknownAlias.decisionEventId).requestMode, 'alias')

  const newAlias = await reader.execute({ strictModel: 'writer' })
  assert.deepEqual(newAlias.route, proPair)
  assert.equal(newAlias.reason, 'task-rule')
  assert.equal(newAlias.diagnostics.requestMode, 'alias')
  const newRec = (await reader.records()).find(r => r.id === newAlias.decisionEventId)
  assert.deepEqual(newRec.requestedModel, proPair)
  assert.notEqual(newRec.policyId, firstRec.policyId)
})

// ---------------------------------------------------------------------------
// preferredModel: soft preference, persistence, replay and fallback
// ---------------------------------------------------------------------------

test('preferredModel schema accepts object and string forms and rejects malformed or combined input', async t => {
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, { engineVersion, routes: [pro, flash] })
    const schema = f.tool.parameters.properties.preferredModel
    assert.ok(schema, engineVersion + ' must advertise preferredModel')
    assert.equal(schema.oneOf.length, 2)
    assert.deepEqual(schema.oneOf.map(s => s.type), ['object', 'string'])
    assert.deepEqual(schema.oneOf[0].required, ['provider', 'model'])
    for (const preferredModel of [null, {}, 3, [], { provider: 'p' }, { provider: '', model: 'm' },
      { provider: ' p', model: 'm' }, '   ']) {
      await assert.rejects(f.execute({ preferredModel }), /Invalid preferredModel/,
        engineVersion + ' ' + JSON.stringify(preferredModel))
    }
    for (const input of [
      { strictModel: flashPair, preferredModel: flashPair },
      { strictModel: 'deepseek-official/deepseek-flash', preferredModel: 'missing-alias' },
    ]) {
      await assert.rejects(f.execute(input), /Invalid strictModel and preferredModel are mutually exclusive/,
        engineVersion + ' ' + JSON.stringify(input))
    }
  }
})

test('V1 resolves preferredModel object, canonical string and alias to the eligible route', async t => {
  const aliases = { 'DeepSeek Flash': { provider: 'DEEPSEEK-OFFICIAL', model: 'DEEPSEEK-FLASH' } }
  const cases = [
    ['object', flashPair],
    ['canonical', 'deepseek-official/deepseek-flash'],
    ['canonical-case', 'DEEPSEEK-OFFICIAL/DeepSeek-FLASH'],
    ['alias', '  deepseek   FLASH  '],
  ]
  for (const [label, preferredModel] of cases) {
    const f = await fixture(t, { routes: [pro, flash], modelAliases: aliases })
    const out = await f.execute({ preferredModel })
    assert.equal(out.reason, 'preferred-model', label)
    assert.deepEqual(out.route, flashPair, label)
    assert.equal(out.diagnostics.requestMode, 'preferred', label)
    assert.deepEqual(out.diagnostics.requested, flashPair, label)
    assert.equal(out.diagnostics.preferredModelStatus, 'applied', label)
    assert.deepEqual(out.diagnostics.preferredModel, flashPair, label)
    assert.equal(out.pinStatus, 'applied', label)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.requestMode, 'preferred', label)
    assert.deepEqual(rec.requestedModel, flashPair, label)
    assert.deepEqual(rec.preferredModel, flashPair, label)
    assert.equal(rec.preferredModelStatus, 'applied', label)
    assert.equal(rec.selection.source, 'preferred', label)
    assert.equal(rec.selection.actualStrategy, 'priority', label)
    assert.equal(rec.selection.fallbackUsed, false, label)
    assert.deepEqual(rec.selection.candidates, [flashPair], label)
    assert.equal(rec.reason, 'preferred-model', label)
    const d = (await f.state()).delegations[0]
    assert.equal(d.requestMode, 'preferred', label)
    assert.deepEqual(d.requestedModel, flashPair, label)
    assert.equal(d.pinStatus, 'applied', label)
  }
})

test('V1 preferredModel falls back to the ordinary decision when the target is unavailable or unresolved', async t => {
  const resolvedCases = [
    { label: 'disabled', config: { routes: [pro, { ...flash, enabled: false }] },
      expected: 'model-disabled' },
    { label: 'unauthorized', config: { routes: [pro, flash], respectHostAuthorization: true },
      prepare: f => f.authorize([pro]), expected: 'unauthorized' },
    { label: 'out-of-context', config: { routes: [pro, { ...flash, contextWindow: 8000 }] },
      expected: 'context-too-small' },
  ]
  for (const item of resolvedCases) {
    const f = await fixture(t, item.config)
    item.prepare?.(f)
    const out = await f.execute({ preferredModel: flashPair })
    assert.deepEqual(out.route, proPair, item.label)
    assert.equal(out.reason, 'tier-rule', item.label)
    assert.equal(out.diagnostics.requestMode, 'preferred', item.label)
    assert.deepEqual(out.diagnostics.requested, flashPair, item.label)
    assert.equal(out.diagnostics.preferredModelStatus, 'fallback', item.label)
    assert.equal(out.pinStatus, item.expected, item.label)
    const rec = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(rec.requestMode, 'preferred', item.label)
    assert.deepEqual(rec.requestedModel, flashPair, item.label)
    assert.deepEqual(rec.preferredModel, flashPair, item.label)
    assert.equal(rec.preferredModelStatus, 'fallback', item.label)
    assert.equal(rec.pinStatus, item.expected, item.label)
    assert.equal(rec.selection.source, 'preferred', item.label)
    assert.equal(rec.selection.actualStrategy, 'tier', item.label)
    assert.equal(rec.selection.fallbackUsed, true, item.label)
    assert.deepEqual(rec.selection.candidateRejections,
      [{ provider: flash.provider, model: flash.model, reason: item.expected }], item.label)
  }

  const absent = await fixture(t, { routes: [pro] })
  const absentOut = await absent.execute({ preferredModel: flashPair })
  assert.deepEqual(absentOut.route, proPair)
  assert.equal(absentOut.reason, 'tier-rule')
  assert.equal(absentOut.diagnostics.requestMode, 'preferred')
  assert.equal(Object.hasOwn(absentOut.diagnostics, 'requested'), false)
  assert.equal(absentOut.diagnostics.preferredModel, null)
  assert.equal(absentOut.diagnostics.preferredModelStatus, 'unresolved')
  assert.equal(absentOut.diagnostics.preferredModelError, 'unknown-model')
  assert.equal(absentOut.pinStatus, undefined)
  const absentRec = (await absent.records()).find(r => r.id === absentOut.decisionEventId)
  assert.equal(absentRec.requestMode, 'preferred')
  assert.equal(absentRec.requestedModel, null)
  assert.equal(absentRec.preferredModel, null)
  assert.equal(absentRec.preferredModelStatus, 'unresolved')
  assert.equal(absentRec.preferredModelError, 'unknown-model')
  assert.equal(absentRec.selection.source, 'preferred')
  assert.equal(absentRec.selection.actualStrategy, 'tier')
  assert.equal(absentRec.selection.fallbackUsed, true)
  assert.equal(absentRec.selection.candidates, null)

  const ambiguousRoutes = [
    { provider: 'alpha', model: 'Flash', tier: 'frontier', tools: true, contextWindow: 32000 },
    { provider: 'alpha', model: 'flash', tier: 'frontier', tools: true, contextWindow: 32000 },
  ]
  const ambiguous = await fixture(t, { routes: ambiguousRoutes })
  const ambiguousOut = await ambiguous.execute({ preferredModel: { provider: 'alpha', model: 'FLASH' } })
  assert.equal(ambiguousOut.route.model, 'Flash')
  assert.equal(ambiguousOut.diagnostics.preferredModelStatus, 'unresolved')
  assert.equal(ambiguousOut.diagnostics.preferredModelError, 'ambiguous-model-alias')
  const ambiguousRec = (await ambiguous.records()).find(r => r.id === ambiguousOut.decisionEventId)
  assert.equal(ambiguousRec.requestMode, 'preferred')
  assert.equal(ambiguousRec.requestedModel, null)
  assert.equal(ambiguousRec.preferredModelError, 'ambiguous-model-alias')
})

test('v2-active preferredModel is a soft score preference and preserves active pin precedence', async t => {
  const nearPro = { ...pro, capabilities: { review: 91, reasoning: 91, coding: 91, context: 91, writing: 90, instructions: 90 } }
  const nearFlash = { ...flash, capabilities: { review: 90, reasoning: 90, coding: 90, context: 90, writing: 90, instructions: 90 } }
  const nearFlashPair = { provider: nearFlash.provider, model: nearFlash.model }
  const nearProPair = { provider: nearPro.provider, model: nearPro.model }

  const f = await fixture(t, { engineVersion: 'v2-active', routes: [nearPro, nearFlash] })
  const automatic = await f.execute()
  assert.deepEqual(automatic.route, nearProPair)
  const winner = await fixture(t, { engineVersion: 'v2-active', routes: [nearPro, nearFlash] })
  const won = await winner.execute({ preferredModel: nearFlashPair })
  assert.deepEqual(won.route, nearFlashPair)
  assert.equal(won.reason, 'v2-ranked')
  assert.equal(won.diagnostics.requestMode, 'preferred')
  assert.deepEqual(won.diagnostics.requested, nearFlashPair)
  assert.equal(won.diagnostics.preferredModelStatus, 'applied')
  const wonRec = (await winner.records()).find(r => r.id === won.decisionEventId)
  assert.equal(wonRec.requestMode, 'preferred')
  assert.deepEqual(wonRec.requestedModel, nearFlashPair)
  assert.deepEqual(wonRec.preferredModel, nearFlashPair)
  assert.equal(wonRec.preferredModelStatus, 'applied')
  const { DatabaseSync } = await import('node:sqlite')
  const wonDb = new DatabaseSync(winner.databasePath, { readOnly: true })
  try {
    const stored = JSON.parse(wonDb.prepare('SELECT payload FROM routing_events WHERE event_id = ?')
      .get(won.decisionEventId).payload)
    assert.deepEqual(stored.replay.request.preferredModel, nearFlashPair)
    assert.deepEqual(stored.preferredModel, nearFlashPair)
  } finally {
    wonDb.close()
  }
  assert.equal(wonRec.v2.ranking.find(r => r.model === nearFlash.model).components.preference, 100)
  assert.equal(wonRec.v2.ranking.find(r => r.model === nearPro.model).components.preference, 50)
  assert.ok(!wonRec.v2.ranking.some(r => r.reasons.includes('strict-model')))

  const strongPro = { ...pro, capabilities: { review: 96, reasoning: 96, coding: 96, context: 96, writing: 95, instructions: 95 } }
  const g = await fixture(t, { engineVersion: 'v2-active', routes: [strongPro, nearFlash] })
  const lost = await g.execute({ preferredModel: nearFlashPair })
  assert.deepEqual(lost.route, { provider: strongPro.provider, model: strongPro.model })
  assert.equal(lost.reason, 'v2-ranked')
  assert.equal(lost.diagnostics.preferredModelStatus, 'fallback')
  assert.equal(lost.pinStatus, 'preferred-not-selected')
  const lostRec = (await g.records()).find(r => r.id === lost.decisionEventId)
  assert.equal(lostRec.requestMode, 'preferred')
  assert.deepEqual(lostRec.requestedModel, nearFlashPair)
  assert.equal(lostRec.preferredModelStatus, 'fallback')
  assert.equal(lostRec.pinStatus, 'preferred-not-selected')
  assert.ok(!lostRec.v2.ranking.some(r => r.reasons.includes('strict-model')))

  const pinned = await fixture(t, { engineVersion: 'v2-active', routes: [nearPro, nearFlash],
    taskModel: { review: 'deepseek-official/deepseek-v4-pro' } })
  const pinnedOut = await pinned.execute({ preferredModel: nearFlashPair })
  assert.deepEqual(pinnedOut.route, nearProPair)
  assert.equal(pinnedOut.diagnostics.preferredModelStatus, 'fallback')
  const pinnedRec = (await pinned.records()).find(r => r.id === pinnedOut.decisionEventId)
  assert.equal(pinnedRec.selection.source, 'pin')
  assert.equal(pinnedRec.selection.actualStrategy, 'priority')
  assert.equal(pinnedRec.selection.fallbackUsed, false)
  assert.deepEqual(pinnedRec.requestedModel, nearFlashPair)
})

test('preferredModel persists requestMode preferred with resolved target or present null when unresolved', async t => {
  const f = await fixture(t, {
    routes: [pro, flash], modelAliases: { flash: 'deepseek-official/deepseek-flash' },
  })
  const resolved = await f.execute({ preferredModel: 'flash' })
  let rec = (await f.records()).find(r => r.id === resolved.decisionEventId)
  assert.equal(rec.requestMode, 'preferred')
  assert.deepEqual(rec.requestedModel, flashPair)
  assert.deepEqual(rec.preferredModel, flashPair)
  assert.equal(rec.preferredModelStatus, 'applied')
  assert.equal(resolved.diagnostics.preferredModelStatus, 'applied')

  const unresolved = await f.execute({ preferredModel: 'missing-alias' })
  assert.notEqual(unresolved.route, null)
  assert.equal(unresolved.reason, 'tier-rule')
  assert.equal(unresolved.diagnostics.requestMode, 'preferred')
  assert.equal(unresolved.diagnostics.preferredModelStatus, 'unresolved')
  assert.equal(unresolved.diagnostics.preferredModelError, 'unknown-model')
  rec = (await f.records()).find(r => r.id === unresolved.decisionEventId)
  assert.equal(rec.requestMode, 'preferred')
  assert.equal(rec.requestedModel, null)
  assert.equal(rec.preferredModel, null)
  assert.equal(rec.preferredModelStatus, 'unresolved')
  assert.equal(rec.preferredModelError, 'unknown-model')
  assert.equal(Object.hasOwn(rec, 'requestedModel'), true)
  const d = (await f.state()).delegations.find(x => x.recommendationId === unresolved.recommendationId)
  assert.equal(d.requestMode, 'preferred')
  assert.equal(d.requestedModel, null)

  const automatic = await fixture(t, { routes: [pro, flash] })
  const automaticOut = await automatic.execute()
  const automaticRec = (await automatic.records()).find(r => r.id === automaticOut.decisionEventId)
  assert.equal(automaticRec.requestMode, null)
  assert.equal(automaticRec.requestedModel, null)
  assert.equal(automaticRec.preferredModel, null)
})

test('replay reproduces a preferredModel decision and keeps older replay records readable', async t => {
  const nearPro = { ...pro, capabilities: { review: 91, reasoning: 91, coding: 91, context: 91, writing: 90, instructions: 90 } }
  const nearFlash = { ...flash, capabilities: { review: 90, reasoning: 90, coding: 90, context: 90, writing: 90, instructions: 90 } }
  const nearFlashPair = { provider: nearFlash.provider, model: nearFlash.model }
  const f = await fixture(t, { engineVersion: 'v2-active', routes: [nearPro, nearFlash] })
  const out = await f.execute({ preferredModel: nearFlashPair })
  assert.deepEqual(out.route, nearFlashPair)
  const { DatabaseSync } = await import('node:sqlite')
  const sourceDb = new DatabaseSync(f.databasePath, { readOnly: true })
  try {
    const stored = JSON.parse(sourceDb.prepare('SELECT payload FROM routing_events WHERE event_id = ?')
      .get(out.decisionEventId).payload)
    assert.deepEqual(stored.replay.request.preferredModel, nearFlashPair)
  } finally {
    sourceDb.close()
  }

  const { execFileSync } = await import('node:child_process')
  const replayPath = join(import.meta.dirname, '..', 'replay.js')
  const rows = execFileSync(process.execPath, [replayPath, f.databasePath], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(JSON.parse)
  const replayed = rows.find(r => r.id === out.decisionEventId)
  assert.ok(replayed)
  assert.equal(replayed.changed, false)
  assert.deepEqual(replayed.replayed, nearFlashPair)

  const dir = await mkdtemp(join(tmpdir(), 'dsh-preferred-legacy-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const databasePath = join(dir, 'routing.sqlite3')
  const store = await openRoutingStore(databasePath, join(dir, 'legacy.jsonl'), undefined)
  const candidates = [
    { provider: 'p', model: 'a', tier: 'frontier', capabilities: { review: 95, reasoning: 95, coding: 95, context: 95 } },
    { provider: 'p', model: 'b', tier: 'frontier', capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 } },
  ]
  store.insert({ id: 'older-v2', time: new Date(1000000).toISOString(), sessionId: 'root',
    kind: 'delegation-recommendation', recommendationId: null,
    v2: { route: { provider: 'p', model: 'a' }, mode: 'active', baseline: null },
    replay: { schemaVersion: 2, candidates,
      request: { task: 'review', tokens: 9000, outputTokens: 1000 },
      profile: { task: 'review', complexity: 'medium', role: null, project: null },
      facts: { endpoints: {}, feedback: {}, previous: null }, settings: {}, now: 1000000 } })
  store.close()
  const olderRows = execFileSync(process.execPath, [replayPath, databasePath], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).map(JSON.parse)
  assert.equal(olderRows.length, 1)
  assert.equal(olderRows[0].changed, false)
  assert.deepEqual(olderRows[0].replayed, { provider: 'p', model: 'a' })
})

test('strict+Jev issues zero discarded auxiliary model calls in V1, v2-shadow and v2-active', async t => {
  const dispatches = stubOpenRouter(t)
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, {
      engineVersion, routes: [pro, flash], jev: true,
      ...(engineVersion === 'v2-active' ? { v2: { activeTasks: ['plan'] } } : {}),
    })
    const before = dispatches.length
    const out = await f.execute({ strictModel: flashPair })
    assert.equal(dispatches.length, before, engineVersion + ' strict must not dispatch Jev')
    assert.deepEqual(out.route, flashPair, engineVersion)
    const modelDecision = (await f.records()).filter(r => r.kind === 'auxiliary' && r.purpose === 'model-decision')
    assert.equal(modelDecision.length, 0, engineVersion + ' strict must not record a discarded Jev dispatch')
  }
  const control = await fixture(t, { engineVersion: 'v1', routes: [pro, flash], jev: true })
  const before = dispatches.length
  assert.ok((await control.execute()).route, 'unqualified control still routes')
  assert.ok(dispatches.length > before, 'unqualified Jev control must still dispatch')
  assert.ok((await control.records()).some(r => r.kind === 'auxiliary' && r.purpose === 'model-decision'))
})

test('strict+semantic issues no remote refinement in V1 and v2-shadow, keeping local classification and replay evidence', async t => {
  const dispatches = stubOpenRouter(t)
  const { DatabaseSync } = await import('node:sqlite')
  for (const engineVersion of ['v1', 'v2-shadow']) {
    const f = await fixture(t, { engineVersion, routes: [pro, flash], v2: { semantic: true } })
    const before = dispatches.length
    const out = await f.execute({ task: 'unknown', summary: 'Miscellaneous ambiguous request', strictModel: flashPair })
    assert.equal(dispatches.length, before, engineVersion + ' strict must not dispatch semantic classification')
    assert.deepEqual(out.route, flashPair, engineVersion)
    const classification = (await f.records()).filter(r => r.kind === 'auxiliary' && r.purpose === 'task-classification')
    assert.equal(classification.length, 0, engineVersion)
    if (engineVersion !== 'v1') {
      const rec = (await f.records()).find(r => r.id === out.decisionEventId)
      assert.ok(rec.v2, engineVersion + ' comparison preserved')
      assert.equal(rec.v2.profile.task, 'unknown', engineVersion + ' local classification preserved')
      const db = new DatabaseSync(f.databasePath, { readOnly: true })
      try {
        const stored = JSON.parse(db.prepare('SELECT payload FROM routing_events WHERE event_id = ?')
          .get(out.decisionEventId).payload)
        assert.ok(stored.replay, engineVersion + ' replay preserved')
        assert.equal(stored.replay.profile.task, 'unknown', engineVersion + ' replay keeps local classification')
      } finally {
        db.close()
      }
    }
  }
})

test('v2-active strict retains the ambiguous semantic refinement and returns the same mid-tier route', async t => {
  const mid = { provider: 'deepseek-official', model: 'deepseek-mid', tier: 'mid', tools: true, images: false, local: false,
    contextWindow: 128000,
    capabilities: { coding: 80, tools: 80, debugging: 80, reasoning: 80, planning: 80, context: 80, instructions: 80 } }
  const midPair = { provider: mid.provider, model: mid.model }
  const dispatches = stubOpenRouter(t, { answers: {
    task: { type: 'choice', choice: 'edit', confidence: 0.9 },
    complexity: { type: 'choice', choice: 'low', confidence: 0.9 },
  } })
  const { DatabaseSync } = await import('node:sqlite')
  const f = await fixture(t, { engineVersion: 'v2-active', routes: [mid, pro], v2: { semantic: true } })
  const before = dispatches.length
  const out = await f.execute({ task: 'unknown', summary: 'Miscellaneous ambiguous request', strictModel: midPair })
  assert.equal(dispatches.length, before + 1, 'ambiguous active strict must still dispatch semantic classification')
  assert.deepEqual(out.route, midPair, 'refined edit/low reclassifies the mid-tier strict target as eligible')
  assert.equal(out.reason, 'v2-ranked')
  assert.equal(out.task, 'edit')
  const classification = (await f.records()).filter(r => r.kind === 'auxiliary' && r.purpose === 'task-classification')
  assert.equal(classification.length, 1, 'exactly one task-classification auxiliary record')
  assert.equal(classification[0].dispatched.model, 'typesafe/jev-1.14')
  assert.equal(classification[0].outcome, 'classified')
  const rec = (await f.records()).find(r => r.id === out.decisionEventId)
  assert.equal(rec.v2.profile.task, 'edit', 'refined profile persisted')
  assert.equal(rec.v2.profile.complexity, 'low', 'refined complexity persisted')
  const db = new DatabaseSync(f.databasePath, { readOnly: true })
  try {
    const stored = JSON.parse(db.prepare('SELECT payload FROM routing_events WHERE event_id = ?')
      .get(out.decisionEventId).payload)
    assert.ok(stored.replay, 'replay preserved')
    assert.equal(stored.replay.profile.task, 'edit', 'replay keeps the refined classification')
    assert.equal(stored.replay.profile.complexity, 'low')
  } finally {
    db.close()
  }
})

test('unresolved and denied targets never send a discarded classifier request', async t => {
  const dispatches = stubOpenRouter(t)
  for (const engineVersion of ['v1', 'v2-shadow', 'v2-active']) {
    const f = await fixture(t, { engineVersion, jev: true, v2: { semantic: true }, respectHostAuthorization: true })
    const unresolved = await f.execute({ strictModel: 'unknown-alias' })
    assert.equal(unresolved.route, null)
    f.authorize([pro])
    const denied = await f.execute({ task: 'unknown', summary: 'Miscellaneous ambiguous request', strictModel: flashPair })
    assert.equal(denied.route, null)
    f.authorize([])
    const empty = await f.execute({ task: 'unknown', summary: 'Miscellaneous ambiguous request' })
    assert.equal(empty.route, null)
  }
  assert.equal(dispatches.length, 0)
})

test('revoking authorization while resolution or credential lookup is pending stops dispatch', async t => {
  const dispatches = stubOpenRouter(t)
  const f = await fixture(t, { engineVersion: 'v1', jev: true, respectHostAuthorization: true })
  const originalResolve = f.ctx.llm.resolveModelInfo
  const lookups = []
  f.ctx.llm.resolveModelInfo = async (provider, model) => {
    lookups.push(model)
    f.authorize([])
    return {}
  }
  await assert.rejects(f.execute(), /authorization changed/)
  assert.deepEqual(lookups, [pro.model])
  assert.equal(dispatches.length, 0)
  assert.equal(f.traceEvents.length, 0)

  f.authorize([pro, flash])
  f.ctx.llm.resolveModelInfo = originalResolve
  const get = f.ctx.get
  f.ctx.get = name => name === 'credentials' ? { resolve: async () => {
    f.authorize([])
    return { value: 'fixture' }
  } } : get(name)
  await assert.rejects(f.execute(), /authorization changed/)
  assert.equal(dispatches.length, 0)
  assert.equal(f.traceEvents.length, 0)
})

test('authorization loss after selection prevents issuing and saving a recommendation', async t => {
  const f = await fixture(t, { engineVersion: 'v1', respectHostAuthorization: true })
  const get = f.ctx.get
  f.ctx.get = name => name === 'workflowExecution' ? { inspect: async () => {
    f.authorize([])
    return null
  } } : get(name)
  await assert.rejects(f.execute(), /authorization changed/)
  assert.equal(f.traceEvents.length, 0)
  assert.equal((await f.records()).length, 0)
})

test('unqualified semantic classification still dispatches and routes', async t => {
  const dispatches = stubOpenRouter(t)
  const control = await fixture(t, { engineVersion: 'v2-active', routes: [pro, flash], v2: { semantic: true } })
  const before = dispatches.length
  assert.ok((await control.execute({ task: 'unknown', summary: 'Miscellaneous ambiguous request' })).route, 'semantic control routes')
  assert.ok(dispatches.length > before, 'unqualified semantic control must still dispatch')
  assert.ok((await control.records()).some(r => r.kind === 'auxiliary' && r.purpose === 'task-classification'))
})
