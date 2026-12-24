import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { apply } from '../index.js'
import { parseTaskBinding, parseTaskTarget, validateConfig } from '../policy.js'

const here = dirname(fileURLToPath(import.meta.url))
const yamlPath = join(here, '..', 'cordis.patch.yml')

// Minimal structure extraction from the shipped cordis.patch.yml. This file's
// shape is controlled: each binding under taskModel/editModels is either a scalar
// 'provider/model' pin or a multi-candidate object
//   { candidates: [...], strategy: priority|ranked, fallback: eligible|none }
// and each route is a `- provider:` block with model/tier/tools/images/contextWindow
// plus an optional `enabled` flag. Aliases are scalar endpoint IDs.
// No YAML dependency; a shape change is allowed to
// fail loudly here.
function extractConfig(text) {
  const taskModel = {}
  const editModels = {}
  const modelAliases = {}
  const weights = {}
  let engineVersion
  let respectHostAuthorization
  const routes = []
  const sections = { modelAliases, taskModel, editModels }
  let section = null
  let strategyKey = null   // key of the strategy object currently being built
  let current = null       // route block currently being built
  for (const line of text.split('\n')) {
    const engine = /^ +engineVersion: (\S+)/.exec(line)
    if (engine) engineVersion = engine[1]
    const authorization = /^ +respectHostAuthorization: (true|false)$/.exec(line)
    if (authorization) respectHostAuthorization = authorization[1] === 'true'
    const mix = /^ +(trivial|low|medium|high|expert): \{ (.+) \}$/.exec(line)
    if (mix) weights[mix[1]] = Object.fromEntries(mix[2].split(', ').map(field => {
      const [key, value] = field.split(': ')
      return [key, Number(value)]
    }))

    const configGroup = /^        (\w+):$/.exec(line)
    if (configGroup) {
      section = sections[configGroup[1]] ?? null
      strategyKey = null
      continue
    }

    const route = /^\s*-\s+provider:\s*(\S+)/.exec(line)
    if (route) { if (current) routes.push(current); current = { provider: route[1] }; continue }
    if (current) {
      const scores = /^\s*capabilities: \{ (.+) \}$/.exec(line)
      if (scores) current.capabilities = Object.fromEntries(scores[1].split(', ').map(field => {
        const [name, value] = field.split(': ')
        return [name, Number(value)]
      }))
      const revision = /^\s*revision: (\S+)/.exec(line)
      if (revision) current.revision = revision[1]
      const enabled = /^\s*enabled:\s*(true|false)/.exec(line)
      if (enabled) current.enabled = enabled[1] === 'true'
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
      continue
    }

    if (!section) continue
    // Strategy header: `key:` with no scalar value opens a multi-candidate object.
    const open = /^          (\w+):\s*$/.exec(line)
    if (open) { strategyKey = open[1]; section[strategyKey] = { candidates: [] }; continue }
    // Scalar pin: `key: provider/model`.
    const scalar = /^          ([\w-]+): (\S+)$/.exec(line)
    if (scalar) { strategyKey = null; section[scalar[1]] = scalar[2]; continue }
    if (!strategyKey) continue
    const candidate = /^              -\s*(\S+)\s*$/.exec(line)
    if (candidate) { section[strategyKey].candidates.push(candidate[1]); continue }
    const strategy = /^            strategy:\s*(\S+)\s*$/.exec(line)
    if (strategy) { section[strategyKey].strategy = strategy[1]; continue }
    const fallback = /^            fallback:\s*(\S+)\s*$/.exec(line)
    if (fallback) { section[strategyKey].fallback = fallback[1]; continue }
  }
  if (current) routes.push(current)
  return { taskModel, editModels, modelAliases, routes, engineVersion, respectHostAuthorization, v2: { weights } }
}

async function shippedConfig() {
  return extractConfig(await readFile(yamlPath, 'utf8'))
}

test('shipped cordis.patch.yml passes validation and pins all match routes', async () => {
  const config = await shippedConfig()
  validateConfig(config)
  assert.deepEqual(Object.keys(config.taskModel).sort(), ['analyze', 'chat', 'debug', 'design', 'format', 'plan', 'research', 'retrieval', 'review', 'summary', 'unknown', 'verify', 'vision', 'write'])
  assert.deepEqual(Object.keys(config.modelAliases).sort(), ['claude-sonnet', 'deepseek-flash', 'deepseek-pro', 'gpt-luna', 'gpt-sol', 'kimi-pro'])
  assert.equal(config.routes.length, 6)
  assert.ok(config.routes.every(r => r.enabled === true), 'all six shipped routes are explicitly enabled')
  assert.equal(config.engineVersion, 'v2-shadow')
  const keys = config.routes.map(r => r.provider + '/' + r.model)
  for (const [task, target] of [...Object.entries(config.taskModel), ...Object.entries(config.editModels)]) {
    const binding = parseTaskBinding(target)
    assert.ok(binding, 'binding parses for ' + task)
    const models = binding.kind === 'strategy' ? binding.candidates : [{ provider: binding.provider, model: binding.model }]
    for (const { provider, model } of models) {
      assert.ok(keys.includes(provider + '/' + model), provider + '/' + model + ' for ' + task)
    }
  }
})

test('shipped shadow policy uses the intended defaults and falls through authorized candidates', async t => {
  const config = await shippedConfig()
  const f = await fixture(t, config)
  const flash = parseTaskTarget(config.modelAliases['deepseek-flash'])
  const pro = parseTaskTarget(config.modelAliases['deepseek-pro'])
  const gpt = parseTaskTarget(config.modelAliases['gpt-sol'])
  const claude = parseTaskTarget(config.modelAliases['claude-sonnet'])
  for (const task of ['chat', 'format', 'retrieval', 'summary', 'verify', 'write']) {
    assert.deepEqual((await f.execute({ task })).route, flash, task)
  }
  assert.deepEqual((await f.execute({ task: 'debug' })).route, pro)
  f.setAllowed([gpt, claude, pro])
  assert.deepEqual((await f.execute({ task: 'edit', editScope: 'routine' })).route, pro)
  assert.deepEqual((await f.execute({ task: 'plan' })).route, gpt)
  assert.deepEqual((await f.execute({ task: 'write' })).route, claude)
  assert.deepEqual((await f.execute({ task: 'summary' })).route, gpt)
  assert.deepEqual((await f.execute({ task: 'retrieval' })).route, gpt)
  assert.deepEqual((await f.execute({ task: 'verify', strictModel: 'gpt-sol' })).route, gpt)
  assert.deepEqual((await f.execute({ task: 'review', strictModel: 'gpt-sol' })).route, gpt)
  assert.equal((await f.execute({ task: 'review', strictModel: 'gpt-sol', localOnly: true })).route, null)
  assert.equal((await f.execute({ task: 'write', strictModel: 'deepseek-flash' })).route, null)
  assert.equal((await f.execute({ task: 'retrieval', strictModel: 'claude-sonnet' })).route, null)
  f.setAllowed([claude])
  assert.equal((await f.execute({ task: 'retrieval' })).route, null)
  assert.equal((await f.execute({ task: 'verify' })).route, null)
})

test('shipped vision routes respect host model IDs and context limits', async t => {
  const config = await shippedConfig()
  assert.equal(config.respectHostAuthorization, true)
  assert.equal(config.routes.length, 6)
  const f = await fixture(t, config)
  for (const [provider, model, tokens] of [
    ['moonshotai', 'kimi-k3.1-pro', 1048576],
    ['openrouter', 'openai/gpt-6.2-sol', 1050000],
    ['openrouter-anthropic', 'anthropic/claude-sonnet-5.5', 1000000],
  ]) {
    f.setAllowed([{ provider, model }])
    assert.deepEqual((await f.execute({ images: true, tokens })).route, { provider, model })
    assert.equal((await f.execute({ images: true, tokens: tokens + 1 })).route, null)
  }
})

test('shipped edit preferences select Flash or Pro through the delegation tool and persist the evidence', async t => {
  const f = await fixture(t, await shippedConfig())
  for (const [summary, expectedScope, model] of [
    ['修复 README 的拼写错误', 'routine', 'deepseek-flash'],
    ['跨三个模块重构并补齐测试', 'complex', 'deepseek-v4-pro'],
    ['Implement a schema migration', 'complex', 'deepseek-v4-pro'],
  ]) {
    const out = await f.execute({ summary })
    assert.equal(out.route.model, model)
    assert.equal(out.editScope, expectedScope)
    assert.equal(out.editScopeSource, 'summary')
    const row = (await f.records()).find(r => r.id === out.decisionEventId)
    assert.equal(row.editScope, expectedScope)
  }
  const override = await f.execute({ summary: 'Fix typo in schema migration docs', editScope: 'routine' })
  assert.equal(override.route.model, 'deepseek-flash')
  assert.equal(override.editScopeSource, 'caller')
  const image = await f.execute({ editScope: 'complex', images: true })
  assert.ok(!('pinStatus' in image)) // a multi-candidate strategy never fakes a single pin
  assert.equal(image.route.model, 'openai/gpt-6.2-sol') // pro is images:false; ranked falls to the next eligible candidate
  f.setAllowed([])
  assert.equal((await f.execute({ editScope: 'complex' })).route, null)
})

test('edit scope respects fixed pins and validates new config and tool inputs', async t => {
  const config = await shippedConfig()
  assert.throws(() => validateConfig({ ...config, editModels: { routine: 'test/a' } }), /editModels/)
  const f = await fixture(t, { ...config, taskModel: { ...config.taskModel, edit: config.editModels.routine } })
  const fixed = await f.execute({ editScope: 'complex' })
  assert.equal(fixed.route.model, 'deepseek-flash')
  assert.equal(fixed.editScope, undefined)
  await assert.rejects(f.execute({ editScope: 'bad' }), /editScope/)
  assert.equal((await f.execute({ task: 'plan' })).route.model, 'kimi-k3.1-pro')
  assert.equal((await f.execute({ task: 'review' })).route.model, 'deepseek-v4-pro')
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
    sessions, sessionProjections: { getProjections: s => ({ values: { subagent: s.identity } }) },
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
  const { routes } = await shippedConfig()
  const taskModel = { edit: 'deepseek-official/deepseek-flash' }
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
  const { routes } = await shippedConfig()
  const taskModel = { edit: 'deepseek-official/deepseek-flash' }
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
  const { routes } = await shippedConfig()
  const taskModel = { edit: 'deepseek-official/deepseek-flash' }
  const f = await fixture(t, { routes, taskModel, respectHostAuthorization: false })
  f.setAllowed([]) // host rejects everything; bypass mode ignores it
  const out = await f.execute({})
  assert.equal(out.pinStatus, 'applied')
  assert.deepEqual(out.route, { provider: 'deepseek-official', model: 'deepseek-flash' })
})

test('respectHostAuthorization:true still selects the flash pin when the host allows it', async t => {
  const { routes } = await shippedConfig()
  const taskModel = { edit: 'deepseek-official/deepseek-flash' }
  const f = await fixture(t, { routes, taskModel, respectHostAuthorization: true })
  f.setAllowed(routes.map(r => ({ provider: r.provider, model: r.model })))
  const out = await f.execute({})
  assert.equal(out.pinStatus, 'applied')
  assert.deepEqual(out.route, { provider: 'deepseek-official', model: 'deepseek-flash' })
})

test('shipped V2 weights prefer Flash for a routine edit and GPT for a complex ranked edit', async t => {
  const config = await shippedConfig()
  assert.equal(config.engineVersion,'v2-shadow')
  const f = await fixture(t,{ ...config,engineVersion:'v2-active' })
  const small = await f.execute({ summary:'修复 README 的错别字' })
  const large = await f.execute({ summary:'跨三个模块重构并补齐回滚测试' })
  assert.equal(small.route.model,'deepseek-flash') // routine priority: first candidate
  assert.equal(large.route.model,'openai/gpt-6.2-sol') // complex ranked: gpt tops the edit weights
})


test('shipped task assignments work in shadow and active modes with complete capability coverage', async t => {
  const config = await shippedConfig()
  for (const engineVersion of ['v2-shadow', 'v2-active']) {
    const f = await fixture(t, { ...config, engineVersion })
    for (const [task, target] of Object.entries(config.taskModel)) {
      const binding = parseTaskBinding(target)
      const out = await f.execute({ task })
      if (binding.kind === 'strategy') {
        const key = out.route.provider + '/' + out.route.model
        const keys = binding.candidates.map(c => c.provider + '/' + c.model)
        assert.ok(keys.includes(key), task + ' in ' + engineVersion + ' → ' + key)
        if (binding.strategy === 'priority') {
          assert.equal(key, binding.candidates[0].provider + '/' + binding.candidates[0].model, task + ' priority order in ' + engineVersion)
        }
      } else {
        assert.deepEqual(out.route, { provider: binding.provider, model: binding.model }, task + ' in ' + engineVersion)
      }
    }
    const out = await f.execute({ task: 'design', images: true })
    assert.equal(out.route.model, 'anthropic/claude-sonnet-5.5')
    const row = (await f.records()).find(row => row.id === out.decisionEventId)
    assert.ok(row.v2.ranking.every(candidate => candidate.coverage === 100))
    const inferred = await f.execute({ task: 'unknown', summary: 'Design a settings screen' })
    assert.equal(inferred.route.model, engineVersion === 'v2-active' ? 'anthropic/claude-sonnet-5.5' : 'deepseek-v4-pro')
    // In shadow the 'unknown' pin (deepseek-v4-pro) still applies; in active the
    // classified 'design' strategy is a multi-candidate binding, so no single pin.
    if (engineVersion === 'v2-active') assert.ok(!('pinStatus' in inferred))
    else assert.equal(inferred.pinStatus, 'applied')
    f.setAllowed([{ provider: 'openrouter', model: 'openai/gpt-6.2-sol' }])
    assert.deepEqual((await f.execute({ task: 'design', images: true })).route,
      { provider: 'openrouter', model: 'openai/gpt-6.2-sol' })
    assert.equal((await f.execute({ task: 'design', images: true, tokens: 1050001 })).route, null)
  }
})


test('V1 accepts design and resolves the namespaced Claude target', async t => {
  const f = await fixture(t, { ...await shippedConfig(), engineVersion: 'v1' })
  assert.deepEqual((await f.execute({ task: 'design' })).route,
    { provider: 'openrouter-anthropic', model: 'anthropic/claude-sonnet-5.5' })
})

test('shipped external Agent defaults match the shared native provider and tool composition', async () => {
  const text = await readFile(yamlPath, 'utf8')
  assert.match(text, /- \{ id: dsh, runtime: native, enabled: true \}/)
  const codex = /- id: codex\n\s+runtime: codex\n\s+enabled: true\n\s+providerId: codex\n\s+provider: codex-native\n\s+toolName: subagent_codex/
  const kimi = /- id: kimi-code\n\s+runtime: acp\n\s+enabled: false\n\s+providerId: kimi-code\n\s+provider: kimi-acp-native\n\s+toolName: subagent_kimi/
  assert.match(text, codex)
  assert.match(text, kimi)

  const providerPatch = await readFile(join(here, '..', '..', 'dsh-agent-provider', 'cordis.patch.yml'), 'utf8')
  assert.match(providerPatch, /codex:\n\s+adapter: codex\n\s+enabled: true/)
  assert.match(providerPatch,
    /kimi-code:\n\s+adapter: kimi-code\n\s+enabled: false\n\s+adapterOptions:\n\s+nativeProviderName: kimi-acp-native/)
  assert.match(providerPatch, /provider: codex-native\n\s+toolName: subagent_codex/)
  assert.match(providerPatch, /provider: kimi-acp-native\n\s+toolName: subagent_kimi/)
})
