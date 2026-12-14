import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, inject } from './index.js'

const TOOL_NAMES = [
  'openrouter_check_credits',
  'openrouter_check_key',
  'openrouter_list_models',
  'openrouter_get_model',
  'openrouter_get_model_endpoints',
]

function makeContext(state) {
  const ctx = {
    servers: [],
    accounts: [],
    sections: [],
    toolsDefs: [],
    effect: fn => fn(),
    inject: (_dependencies, fn) => fn(ctx),
    get: () => undefined,
    mcpManager: {
      register: (...args) => { ctx.servers.push(args); return () => {} },
      list: () => [{ name: 'openrouter', status: { state } }],
    },
    mcpAccounts: { register: account => { ctx.accounts.push(account); return () => {} } },
    systemPrompt: {
      getSectionOrder: () => 1,
      section: spec => { ctx.sections.push(spec); return () => {} },
    },
    tools: {
      register: definition => { ctx.toolsDefs.push(definition); return () => {} },
    },
  }
  return ctx
}

function findTool(ctx, name) {
  return ctx.toolsDefs.find(definition => definition.name === name)
}

async function withApiKeyAndFetch(key, fetchImpl, run) {
  const savedKey = process.env.OPENROUTER_API_KEY
  const savedFetch = globalThis.fetch
  if (key === undefined) delete process.env.OPENROUTER_API_KEY
  else process.env.OPENROUTER_API_KEY = key
  globalThis.fetch = fetchImpl
  try {
    await run()
  } finally {
    globalThis.fetch = savedFetch
    if (savedKey === undefined) delete process.env.OPENROUTER_API_KEY
    else process.env.OPENROUTER_API_KEY = savedKey
  }
}

for (const config of [
  {},
  { url: 'https://example.com/mcp', toolLoading: 'eager', clientId: 'my-client', scope: 'openid' },
]) {
  test(`registers the OpenRouter MCP server and account (${JSON.stringify(config)})`, () => {
    const ctx = makeContext('connected')
    apply(ctx, config)

    assert.ok(inject.includes('mcpManager'))
    assert.ok(inject.includes('systemPrompt'))

    assert.equal(ctx.servers.length, 1)
    assert.equal(ctx.servers[0][0], 'openrouter')
    const entry = ctx.servers[0][1]
    assert.equal(entry.transport, 'streamable-http')
    assert.equal(entry.url, config.url ?? 'https://mcp.openrouter.ai/mcp')
    assert.equal(entry.toolLoading, config.toolLoading ?? 'on-demand')
    assert.equal(entry.oauth.credentialKey, 'mcp-client/openrouter')
    assert.equal(entry.oauth.clientId, config.clientId)
    assert.equal(entry.oauth.scope, config.scope)

    assert.equal(ctx.accounts.length, 1)
    const account = ctx.accounts[0]
    assert.equal(account.server, 'openrouter')
    assert.equal(account.packageName, '@local/dsh-openrouter')
    assert.equal(account.copy.connect.en, 'Connect OpenRouter')

    assert.equal(ctx.sections.length, 1)
    assert.equal(ctx.sections[0].name, 'openrouter:guidance')
    assert.match(ctx.sections[0].text(), /OpenRouter MCP usage guidelines/)
  })
}

test('registers five native account tools by default', () => {
  const ctx = makeContext('connected')
  apply(ctx, {})
  assert.deepEqual(ctx.toolsDefs.map(definition => definition.name).sort(), [...TOOL_NAMES].sort())
  for (const definition of ctx.toolsDefs) {
    assert.equal(typeof definition.execute, 'function')
    assert.ok(definition.output && definition.output.schema)
    assert.equal(typeof definition.output.render, 'function')
  }
  assert.match(ctx.sections[0].text(), /openrouter_check_credits/)
})

test('omits native tools when tools is false', () => {
  const ctx = makeContext('connected')
  apply(ctx, { tools: false })
  assert.equal(ctx.toolsDefs.length, 0)
  assert.doesNotMatch(ctx.sections[0].text(), /openrouter_check_credits/)
})

test('asks the user to connect when authorization is pending', () => {
  const ctx = makeContext('waiting-authorization')
  apply(ctx, {})
  const text = ctx.sections[0].text()
  assert.match(text, /Connect OpenRouter/)
  assert.doesNotMatch(text, /usage guidelines/)
  assert.match(text, /openrouter_check_credits/)
})

test('renders no guidance for other states', () => {
  for (const state of ['connecting', 'failed']) {
    const ctx = makeContext(state)
    apply(ctx, {})
    assert.equal(ctx.sections[0].text(), '')
  }
})

test('defaults the URL and keeps explicit toolLoading', () => {
  const ctx = makeContext('connected')
  apply(ctx, { url: '', toolLoading: 'eager' })
  const entry = ctx.servers[0][1]
  assert.equal(entry.url, 'https://mcp.openrouter.ai/mcp')
  assert.equal(entry.toolLoading, 'eager')
})

test('check_credits reads the API and reports the balance', async () => {
  await withApiKeyAndFetch('sk-test', async (url, init) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/credits')
    assert.equal(init.headers.Authorization, 'Bearer sk-test')
    return { ok: true, status: 200, json: async () => ({ data: { total_credits: 10.5, total_usage: 4.25 } }) }
  }, async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_check_credits')
    const value = await tool.execute({}, { signal: new AbortController().signal })
    assert.deepEqual(value, { totalCredits: 10.5, totalUsage: 4.25, remaining: 6.25 })
    assert.match(tool.output.render({}, value)[0].text, /remaining/)
  })
})

test('check_key reports key status, including null limits', async () => {
  await withApiKeyAndFetch('sk-test', async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: { label: 'unlimited', usage: 3, limit: null, limit_remaining: null, is_free_tier: true, disabled: false },
    }),
  }), async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_check_key')
    const value = await tool.execute({}, { signal: new AbortController().signal })
    assert.deepEqual(value, {
      label: 'unlimited',
      usage: 3,
      limit: null,
      limitRemaining: null,
      isFreeTier: true,
      disabled: false,
    })
    assert.match(tool.output.render({}, value)[0].text, /no limit/)
    assert.match(tool.output.render({}, value)[0].text, /Free tier/)
  })
})

test('rejects when no OpenRouter API key is configured', async () => {
  await withApiKeyAndFetch(undefined, async () => {
    assert.fail('fetch must not be called without an API key')
  }, async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_check_key')
    await assert.rejects(
      tool.execute({}, { signal: new AbortController().signal }),
      /No OpenRouter API key/,
    )
  })
})

test('list_models filters by query and caps at modelsCap', async () => {
  const models = [
    { id: 'openai/gpt-4o-mini', name: 'GPT-4o mini', context_length: 128000, pricing: { prompt: '0.00000015', completion: '0.0000006' }, top_provider: 'openai' },
    { id: 'anthropic/claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015' }, top_provider: 'anthropic' },
  ]
  await withApiKeyAndFetch('sk-test', async () => ({ ok: true, status: 200, json: async () => ({ data: models }) }), async () => {
    const ctx = makeContext('connected')
    apply(ctx, { modelsCap: 1 })
    const tool = findTool(ctx, 'openrouter_list_models')
    const signal = { signal: new AbortController().signal }

    const filtered = await tool.execute({ query: 'claude' }, signal)
    assert.equal(filtered.models.length, 1)
    assert.equal(filtered.models[0].id, 'anthropic/claude-3.5-sonnet')
    assert.equal(filtered.truncated, false)

    const all = await tool.execute({}, signal)
    assert.equal(all.models.length, 1)
    assert.equal(all.truncated, true)
    assert.match(tool.output.render({}, all)[0].text, /truncated/)
  })
})

test('get_model maps details and caps the endpoint preview at 20', async () => {
  const model = {
    id: 'openai/gpt-4o-mini',
    name: 'GPT-4o mini',
    description: 'x'.repeat(500),
    context_length: 128000,
    architecture: { modality: 'text->text' },
    pricing: { prompt: '0.00000015', completion: '0.0000006', image: '0.007225' },
    top_provider: 'openai',
    endpoints: Array.from({ length: 25 }, (_, i) => ({
      provider_name: `provider-${i}`,
      status: 'online',
      context_length: 128000,
      pricing: { prompt: '1', completion: '2' },
      quantization: 'fp16',
    })),
  }
  await withApiKeyAndFetch('sk-test', async (url) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/models/openai/gpt-4o-mini')
    return { ok: true, status: 200, json: async () => ({ data: model }) }
  }, async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_get_model')
    const value = await tool.execute({ id: 'openai/gpt-4o-mini' }, { signal: new AbortController().signal })
    assert.equal(value.id, 'openai/gpt-4o-mini')
    assert.equal(value.description.length, 400)
    assert.equal(value.architecture, 'text->text')
    assert.equal(value.imageCost, 0.007225)
    assert.equal(value.endpointCount, 25)
    assert.equal(value.endpointsTruncated, true)
    assert.equal(value.endpoints.length, 20)
    assert.match(tool.output.render({}, value)[0].text, /first 20 listed/)
  })
})

test('id-based tools reject malformed model ids', async () => {
  const ctx = makeContext('connected')
  apply(ctx, {})
  for (const name of ['openrouter_get_model', 'openrouter_get_model_endpoints']) {
    const tool = findTool(ctx, name)
    for (const id of ['no-slash', 'slash/', '/leading']) {
      await assert.rejects(
        tool.execute({ id }, { signal: new AbortController().signal }),
        /author\/slug/,
      )
    }
  }
})

test('get_model_endpoints lists endpoints with supported parameters', async () => {
  const endpoints = [
    {
      provider_name: 'openai',
      status: 'online',
      context_length: 128000,
      pricing: { prompt: '0.00000015', completion: '0.0000006' },
      quantization: 'fp8',
      supported_parameters: ['tools', 'structured_outputs'],
    },
  ]
  await withApiKeyAndFetch('sk-test', async (url) => {
    assert.equal(String(url), 'https://openrouter.ai/api/v1/models/openai/gpt-4o-mini/endpoints')
    return { ok: true, status: 200, json: async () => ({ data: endpoints }) }
  }, async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_get_model_endpoints')
    const value = await tool.execute({ id: 'openai/gpt-4o-mini' }, { signal: new AbortController().signal })
    assert.equal(value.model, 'openai/gpt-4o-mini')
    assert.equal(value.endpoints.length, 1)
    assert.deepEqual(value.endpoints[0].supportedParameters, ['tools', 'structured_outputs'])
    assert.match(tool.output.render({}, value)[0].text, /supports: tools, structured_outputs/)
  })
})

test('surfaces OpenRouter API errors', async () => {
  await withApiKeyAndFetch('sk-test', async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: { message: 'invalid key' } }),
  }), async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_check_credits')
    await assert.rejects(
      tool.execute({}, { signal: new AbortController().signal }),
      /rejected \(401\)/,
    )
  })
})

test('host-owned MCP keeps native tools without claiming server credentials', () => {
  const ctx=makeContext('connected')
  ctx.mcpManager.list=()=>[{name:'openrouter',configured:true}]
  apply(ctx,{})
  assert.equal(ctx.servers.length+ctx.accounts.length+ctx.sections.length,0)
  assert.equal(ctx.toolsDefs.length,5)
})
