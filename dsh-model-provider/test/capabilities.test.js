import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { apply, Config } from '../index.js'
import {
  createCapabilitiesService, listCapabilities, inspectCapability, checkToolConfig, normalizeCapabilityConfig,
} from '../capabilities.js'

const ALL_TOOLS = [
  'openrouter_check_credits',
  'openrouter_check_key',
  'openrouter_list_keys',
  'openrouter_list_models',
  'openrouter_get_model',
  'openrouter_get_model_endpoints',
  'deepseek_list_models',
  'deepseek_check_balance',
  'kimi_admin_get_organization',
  'kimi_admin_check_balance',
  'kimi_admin_list_daily_bills',
  'kimi_admin_get_usage',
]

const EXPECTED_ORIGINS = {
  OpenRouter: 'https://openrouter.ai',
  DeepSeek: 'https://api.deepseek.com',
  'Kimi Admin': 'https://api.moonshot.ai',
}

const ALLOWED_REFS = new Set([
  'OPENROUTER_MANAGEMENT_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'MOONSHOT_ADMIN_KEY',
])

function makeHarness() {
  const provided = new Map()
  const fibers = []
  const rootDisposers = []
  const toolsDefs = []

  const refresh = () => {
    for (const fiber of fibers) {
      const available = fiber.deps.every(name => provided.has(name))
      if (available && !fiber.active) {
        fiber.active = true
        fiber.cb({
          effect: fn => {
            const dispose = fn()
            if (typeof dispose === 'function') fiber.effects.push(dispose)
            return dispose
          },
          tools: { register: definition => registerTool(definition) },
          get: name => ctx.get(name),
          provide: (name, value) => provide(name, value),
        })
      } else if (!available && fiber.active) {
        fiber.active = false
        for (const dispose of fiber.effects.splice(0).reverse()) dispose()
      }
    }
  }

  const registerTool = definition => {
    toolsDefs.push(definition)
    return () => {
      const index = toolsDefs.indexOf(definition)
      if (index >= 0) toolsDefs.splice(index, 1)
    }
  }

  const provide = (name, value) => {
    provided.set(name, value)
    refresh()
    return () => {
      if (provided.get(name) === value) provided.delete(name)
      refresh()
    }
  }

  const ctx = {
    toolsDefs,
    tools: { register: registerTool },
    get(name) { return provided.get(name) },
    provide(name, value) {
      const dispose = provide(name, value)
      rootDisposers.push(dispose)
      return dispose
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') rootDisposers.push(dispose)
      return dispose
    },
    inject(deps, cb) {
      const fiber = { deps: Array.isArray(deps) ? deps : Object.keys(deps), cb, effects: [], active: false }
      fibers.push(fiber)
      refresh()
      const dispose = () => {
        const index = fibers.indexOf(fiber)
        if (index < 0) return
        if (fiber.active) {
          fiber.active = false
          for (const d of fiber.effects.splice(0).reverse()) d()
        }
        fibers.splice(index, 1)
      }
      rootDisposers.push(dispose)
      return dispose
    },
  }

  provided.set('tools', ctx.tools)

  return {
    ctx,
    toolsDefs,
    getProvided: name => provided.get(name),
    dispose() {
      for (const dispose of rootDisposers.splice(0).reverse()) dispose()
      for (const fiber of fibers.splice(0)) {
        for (const d of fiber.effects.splice(0).reverse()) d()
      }
    },
  }
}

test('capabilities describe all 12 native tools with fixed origins, GET, credentialRef names and limits', () => {
  const list = listCapabilities({})
  assert.equal(list.length, 12)
  assert.deepEqual(list.map(tool => tool.name).sort(), [...ALL_TOOLS].sort())
  assert.deepEqual([...new Set(list.map(tool => tool.provider))].sort(), ['DeepSeek', 'Kimi Admin', 'OpenRouter'])
  for (const tool of list) {
    assert.equal(tool.readOnly, true, tool.name)
    assert.equal(tool.method, 'GET', tool.name)
    assert.equal(tool.origin, EXPECTED_ORIGINS[tool.provider], tool.name)
    assert.equal(new URL(tool.origin).origin, tool.origin)
    assert.ok(tool.path.startsWith('/'))
    assert.equal(tool.timeoutMs, 30_000)
    if (tool.credentialRef !== null) assert.ok(ALLOWED_REFS.has(tool.credentialRef), tool.credentialRef)
    for (const ref of tool.credentialRefs) assert.ok(ALLOWED_REFS.has(ref))
    assert.ok(tool.limits === null || typeof tool.limits === 'object')
    assert.ok(tool.modelCapabilityFields === null || Array.isArray(tool.modelCapabilityFields))
    assert.equal(tool.contextLengthMissing, 'null')
    assert.deepEqual(tool.configCheck, { enabled: true, toolsEnabled: true, providerEnabled: true, modelsCap: 100, reason: null })
  }
  assert.equal(inspectCapability('openrouter_list_keys').credentialRef, 'OPENROUTER_MANAGEMENT_KEY')
  assert.equal(inspectCapability('openrouter_list_models').credentialRef, null)
  assert.deepEqual(inspectCapability('deepseek_list_models').modelCapabilityFields, [
    'context_window', 'max_output_tokens', 'input_modalities', 'output_modalities', 'effort', 'api_capabilities',
  ])
  assert.equal(inspectCapability('kimi_admin_check_balance').modelCapabilityFields, null)
  assert.deepEqual(inspectCapability('openrouter_list_models').limits, {
    modelsCapFromConfig: 'modelsCap', defaultModelsCap: 100, minModelsCap: 1, maxModelsCap: 500,
  })
  assert.equal(inspectCapability('missing_tool'), null)
})

test('capabilities config checks handle disabled flags, invalid modelsCap and missing info as null', () => {
  const normalized = normalizeCapabilityConfig({ modelsCap: 501, deepseek: false, tools: true })
  assert.deepEqual(normalized, { tools: true, modelsCap: 100, deepseek: false, kimiAdmin: true })
  assert.equal(normalizeCapabilityConfig({ modelsCap: 0 }).modelsCap, 100)
  assert.equal(normalizeCapabilityConfig({ modelsCap: 7 }).modelsCap, 7)
  const deepseekModel = inspectCapability('deepseek_list_models', { deepseek: false, modelsCap: 12 })
  assert.equal(deepseekModel.configCheck.enabled, false)
  assert.equal(deepseekModel.configCheck.modelsCap, 12)
  assert.match(deepseekModel.configCheck.reason, /deepseek=false/)
  const openrouter = inspectCapability('openrouter_list_models', { tools: false, deepseek: true })
  assert.equal(openrouter.configCheck.enabled, false)
  assert.equal(openrouter.configCheck.toolsEnabled, false)
  assert.equal(checkToolConfig({ configFlag: 'kimiAdmin' }, { kimiAdmin: false }).enabled, false)
  const service = createCapabilitiesService({ getConfig: () => ({ modelsCap: 'bad' }) })
  assert.equal(service.availability().tools.find(t => t.name === 'openrouter_list_models').available, null)
})

test('index provides modelProviderCapabilities once, registers no extra tools and honors config dynamically', () => {
  const harness = makeHarness()
  const rawConfig = { modelsCap: 25 }
  apply(harness.ctx, rawConfig)
  const service = harness.getProvided('modelProviderCapabilities')
  assert.ok(service)
  assert.deepEqual(Object.keys(service).sort(), ['availability', 'inspect', 'list'])
  assert.equal(harness.toolsDefs.length, 12)
  assert.equal(new Set(harness.toolsDefs.map(t => t.name)).size, 12)
  assert.equal(service.list().length, 12)
  assert.deepEqual(service.list({ provider: 'deepseek' }).map(t => t.name), ['deepseek_list_models', 'deepseek_check_balance'])
  assert.equal(service.inspect('deepseek_list_models').configCheck.modelsCap, 25)
  assert.equal(service.inspect('unknown'), null)

  service.inspect('openrouter_list_models').modelCapabilityFields.push('mutated')
  assert.ok(!service.inspect('openrouter_list_models').modelCapabilityFields.includes('mutated'))

  rawConfig.deepseek = false
  rawConfig.modelsCap = 40
  assert.equal(service.inspect('deepseek_list_models').configCheck.enabled, false)
  assert.equal(service.inspect('deepseek_list_models').configCheck.modelsCap, 40)
  assert.equal(service.list({ enabledOnly: true }).length, 10)
  assert.deepEqual(service.list({ enabledOnly: true, provider: 'DeepSeek' }), [])

  harness.dispose()
  assert.equal(harness.getProvided('modelProviderCapabilities'), undefined)
  assert.equal(harness.toolsDefs.length, 0)
})

test('capabilities remain discoverable with tools=false and report tools disabled', () => {
  const harness = makeHarness()
  apply(harness.ctx, { tools: false })
  const service = harness.getProvided('modelProviderCapabilities')
  assert.ok(service)
  assert.equal(harness.toolsDefs.length, 0)
  assert.equal(service.list().length, 12)
  assert.ok(service.list().every(tool => !tool.configCheck.enabled && tool.configCheck.toolsEnabled === false))
  const availability = service.availability()
  assert.equal(availability.toolsEnabled, false)
  assert.ok(availability.tools.every(tool => tool.status === 'disabled' && tool.available === false && tool.enabled === false))
  harness.dispose()
})

test('availability never touches network or credential values and reports explicit probe unavailable', async () => {
  const secret = 'sk-supersecret-live-value-7f3c9a21'
  const savedFetch = globalThis.fetch
  const savedEnv = {
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    OPENROUTER_MANAGEMENT_KEY: process.env.OPENROUTER_MANAGEMENT_KEY,
    DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY,
    MOONSHOT_ADMIN_KEY: process.env.MOONSHOT_ADMIN_KEY,
  }
  let fetches = 0
  let resolves = 0
  globalThis.fetch = async () => { fetches += 1; throw Error('network must not be called') }
  for (const key of Object.keys(savedEnv)) process.env[key] = secret
  try {
    const harness = makeHarness()
    const mount = () => harness.ctx.provide('credentials', {
      resolve: async () => { resolves += 1; return { value: secret, source: 'memory' } },
    })
    const unmount = mount()
    apply(harness.ctx, {})
    const service = harness.getProvided('modelProviderCapabilities')

    const plain = service.availability()
    assert.equal(plain.credentialStoreMounted, true)
    assert.equal(plain.networkChecked, false)
    assert.equal(plain.credentialValueChecked, false)
    assert.equal(plain.probeSupported, false)
    assert.equal(plain.probe.status, 'unavailable')
    assert.equal(plain.probe.requested, false)
    assert.equal(plain.tools.length, 12)
    for (const tool of plain.tools) {
      assert.equal(tool.networkChecked, false)
      assert.equal(tool.credentialValueChecked, false)
      assert.equal(tool.credentialStoreMounted, true)
      assert.equal(tool.credentialConfigured, 'unknown')
      assert.equal(tool.status, 'unknown')
      assert.equal(tool.available, null)
      assert.equal(tool.probe.supported, false)
      assert.equal(tool.probe.available, false)
      assert.equal(tool.probe.status, 'unavailable')
      assert.equal(tool.probe.requested, false)
    }

    const probed = service.availability({ probe: true })
    assert.equal(probed.probe.requested, true)
    assert.equal(probed.probe.status, 'unavailable')
    assert.equal(probed.probe.available, false)
    assert.ok(probed.tools.every(tool => tool.probe.requested === true && tool.probe.status === 'unavailable'))
    assert.equal(fetches, 0)
    assert.equal(resolves, 0)

    const single = service.availability('deepseek_list_models')
    assert.equal(single.tools.length, 1)
    assert.equal(single.tools[0].name, 'deepseek_list_models')
    assert.equal(single.tools[0].credentialRef, 'DEEPSEEK_API_KEY')
    const byProvider = service.availability({ provider: 'Kimi Admin' })
    assert.equal(byProvider.tools.length, 4)
    assert.ok(byProvider.tools.every(tool => tool.provider === 'Kimi Admin'))
    assert.equal(service.availability('no_such_tool').tools.length, 0)

    unmount()
    const afterUnmount = service.availability()
    assert.equal(afterUnmount.credentialStoreMounted, false)
    assert.ok(afterUnmount.tools.every(tool => tool.credentialStoreMounted === false && tool.available === null))
    assert.equal(fetches, 0)
    assert.equal(resolves, 0)

    const serialized = JSON.stringify([
      service.list(), service.inspect('openrouter_check_key'), plain, probed, afterUnmount,
      listCapabilities(), inspectCapability('deepseek_check_balance'),
    ])
    assert.doesNotMatch(serialized, new RegExp(secret))
    assert.ok(serialized.includes('MOONSHOT_ADMIN_KEY'))
    assert.ok(serialized.includes('OPENROUTER_MANAGEMENT_KEY'))
    harness.dispose()
  } finally {
    globalThis.fetch = savedFetch
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('model tool schemas and package manifest expose nullable contextLength, supportedParameters and capabilities', async () => {
  const harness = makeHarness()
  apply(harness.ctx, {})
  const byName = Object.fromEntries(harness.toolsDefs.map(tool => [tool.name, tool]))
  for (const name of ['openrouter_list_models', 'openrouter_get_model', 'openrouter_get_model_endpoints']) {
    const schema = byName[name].output.schema
    if (name === 'openrouter_list_models') {
      assert.ok(schema.properties.models.items.properties.contextLength.oneOf.some(s => s.type === 'null'))
      assert.deepEqual(schema.properties.models.items.properties.supportedParameters, { type: 'array', items: { type: 'string' } })
    } else if (name === 'openrouter_get_model') {
      assert.ok(schema.properties.contextLength.oneOf.some(s => s.type === 'null'))
      assert.ok(schema.properties.endpoints.items.properties.contextLength.oneOf.some(s => s.type === 'null'))
    } else {
      assert.ok(schema.properties.endpoints.items.properties.contextLength.oneOf.some(s => s.type === 'null'))
    }
  }
  harness.dispose()

  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.exports['./capabilities'], './capabilities.js')
  assert.ok(pkg.files.includes('capabilities.js'))
  const suite = await readFile(new URL('../index.test.js', import.meta.url), 'utf8')
  assert.match(suite, /import ['"]\.\/test\/capabilities\.test\.js['"]/)
  assert.equal(typeof Config, 'function')
})
