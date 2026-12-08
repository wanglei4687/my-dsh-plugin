import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { resolvePool } from '../auxiliary.js'
import { parseTaskTarget, pickRoute, validateConfig } from '../policy.js'

const here = dirname(fileURLToPath(import.meta.url))
const yamlPath = join(here, '..', 'cordis.patch.yml')

// Minimal structure extraction from the shipped cordis.patch.yml. This file's
// shape is controlled: taskModel is four `key: value` lines and each route is a
// `- provider:` block with model/tier/tools/images/contextWindow. No YAML
// dependency; a shape change is allowed to fail loudly here.
function extractConfig(text) {
  const taskModel = {}
  const routes = []
  let current = null
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (line.trim() === 'taskModel:') { continue }
    if (current == null && /^\s+[A-Za-z][A-Za-z0-9-]*:\s*\S+/.test(line)
        && /^\s+(plan|review|edit|unknown):\s*(\S+)/.exec(line)) {
      const m = /^\s+(plan|review|edit|unknown):\s*(\S+)/.exec(line)
      taskModel[m[1]] = m[2]
      continue
    }
    const p = /^\s*-\s+provider:\s*(\S+)/.exec(line)
    if (p) { if (current) routes.push(current); current = { provider: p[1] }; continue }
    if (!current) continue
    const m = /^\s*model:\s*(\S+)/.exec(line)
    const tier = /^\s*tier:\s*(\S+)/.exec(line)
    const tools = /^\s*tools:\s*(\S+)/.exec(line)
    const images = /^\s*images:\s*(\S+)/.exec(line)
    const contextWindow = /^\s*contextWindow:\s*(\d+)/.exec(line)
    if (m) current.model = m[1]
    else if (tier) current.tier = tier[1]
    else if (tools) current.tools = tools[1] === 'true'
    else if (images) current.images = images[1] === 'true'
    else if (contextWindow) current.contextWindow = Number(contextWindow[1])
  }
  if (current) routes.push(current)
  return { taskModel, routes }
}

async function shippedConfig() {
  return extractConfig(await readFile(yamlPath, 'utf8'))
}

test('shipped cordis.patch.yml passes validation and pins all match routes', async () => {
  const { taskModel, routes } = await shippedConfig()
  validateConfig({ routes, taskModel })
  assert.deepEqual(Object.keys(taskModel).sort(), ['edit', 'plan', 'review', 'unknown'])
  const routeKeys = new Set(routes.map(r => r.provider + '/' + r.model))
  for (const [task, target] of Object.entries(taskModel)) {
    const pair = parseTaskTarget(target)
    assert.ok(pair, task + ' pin must parse')
    assert.ok(routeKeys.has(pair.provider + '/' + pair.model), task + ' pin must name a configured route')
  }
  // The shipped edit pin must be the corrected flash spelling, not the typo.
  assert.deepEqual(parseTaskTarget(taskModel.edit), { provider: 'deepseek-official', model: 'deepseek-flash' })
})

test('shipped config routes the edit task to deepseek-flash in both authorization modes', async () => {
  const { taskModel, routes } = await shippedConfig()
  const ctx = { llm: { resolveModelInfo: async () => ({}) } }
  const req = { task: 'edit', summary: 'Apply a focused edit', tokens: 8192, tools: true, images: false, localOnly: false, taskModel }
  for (const authorized of [routes.map(r => ({ provider: r.provider, model: r.model })), // respectHostAuthorization:false
    routes.map(r => ({ provider: r.provider, model: r.model }))]) { // true mode with the host allowing the same routes
    const rejected = []
    const pool = await resolvePool(ctx, routes, req, authorized, undefined, undefined, rejected)
    const decision = await pickRoute(pool, req, false, async () => null, undefined)
    assert.equal(decision.reason, 'task-rule')
    assert.deepEqual({ provider: decision.route.provider, model: decision.route.model },
      { provider: 'deepseek-official', model: 'deepseek-flash' })
  }
})

async function fixture(t, config) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-shipped-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const logFile = join(dir, 'audit.jsonl')
  let tool, stateRoute
  const effects = []
  t.after(async () => { for (const off of effects) await off() })
  const root = { id: 'root', header: {}, isOwnSeq: () => true }
  const sessions = new Map([[root.id, root]])
  let allowed = (config.routes ?? []).map(r => ({ provider: r.provider, model: r.model }))
  const ctx = {
    on: () => {},
    effect: cb => { const off = cb(); if (typeof off === 'function') effects.push(off) },
    inject: (_, cb) => cb({ webServer: { register: route => {
      if (route.path === '/model-routing/state') stateRoute = route
    } } }),
    sessions, sessionProjections: { snapshot: s => ({ values: { subagent: s.identity } }) },
    get: key => key === 'subagentModelSelection' ? { allowedRoutes: () => allowed } : undefined,
    llm: { resolveModelInfo: async () => ({}) },
    tokenMeter: { estimateMessage: () => 4 },
    tools: { register: def => { tool = def } }, systemPrompt: { section() {} },
  }
  apply(ctx, { logFile, ...config })
  const execute = overrides => tool.execute({ task: 'edit', summary: 'Apply edit', tokens: 8192,
    tools: true, images: false, localOnly: false, ...overrides }, { agent: { session: root } })
  async function records() {
    let payload
    await stateRoute.handler({ url: '/model-routing/state?limit=1000' }, {
      writeHead: () => {}, end: body => { payload = JSON.parse(body) },
    }, { principal: { kind: 'owner' } })
    return payload.rows.reverse()
  }
  return { execute, records, setAllowed: list => { allowed = list } }
}

test('pinStatus reports applied when the pinned model is selected', async t => {
  const { routes, taskModel } = await shippedConfig()
  const f = await fixture(t, { routes, taskModel })
  const out = await f.execute({})
  assert.equal(out.pinStatus, 'applied')
  assert.deepEqual(out.route, { provider: 'deepseek-official', model: 'deepseek-flash' })
  const rec = (await f.records()).find(r => r.kind === 'delegation-recommendation')
  assert.equal(rec.pinStatus, 'applied')
})

test('pinStatus reports pin-not-configured for a pin absent from routes', async t => {
  const { routes } = await shippedConfig()
  const f = await fixture(t, { routes, taskModel: { edit: 'example/missing' } })
  const out = await f.execute({})
  assert.equal(out.pinStatus, 'pin-not-configured')
  assert.equal(out.reason, 'tier-rule') // pin absent, so the tier rule takes over
  assert.deepEqual(out.route, { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
})

test('pinStatus reports the runtime rejection reason when the pin is filtered', async t => {
  const { routes, taskModel } = await shippedConfig()
  const f = await fixture(t, { routes, taskModel })
  const out = await f.execute({ images: true }) // flash has images:false, so it is rejected
  assert.equal(out.pinStatus, 'images-required')
  assert.equal(out.reason, 'tier-rule')
})

test('pinStatus is omitted when the task has no pin', async t => {
  const { routes } = await shippedConfig()
  const f = await fixture(t, { routes, taskModel: {} })
  const out = await f.execute({})
  assert.ok(!('pinStatus' in out))
})

test('respectHostAuthorization:false selects the flash pin even when the host gate is empty', async t => {
  const { routes, taskModel } = await shippedConfig()
  const f = await fixture(t, { routes, taskModel, respectHostAuthorization: false })
  f.setAllowed([]) // host rejects everything; bypass mode ignores it
  const out = await f.execute({})
  assert.equal(out.pinStatus, 'applied')
  assert.deepEqual(out.route, { provider: 'deepseek-official', model: 'deepseek-flash' })
})

test('respectHostAuthorization:true still selects the flash pin when the host allows it', async t => {
  const { routes, taskModel } = await shippedConfig()
  const f = await fixture(t, { routes, taskModel, respectHostAuthorization: true })
  f.setAllowed(routes.map(r => ({ provider: r.provider, model: r.model })))
  const out = await f.execute({})
  assert.equal(out.pinStatus, 'applied')
  assert.deepEqual(out.route, { provider: 'deepseek-official', model: 'deepseek-flash' })
})
