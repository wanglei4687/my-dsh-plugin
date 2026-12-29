import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, Config, inject } from './index.js'
import { providerGet, buildTargetUrl } from './provider-service.js'
import { createTransport } from './provider-transport.js'
import { createCredentialResolver } from './provider-host.js'
import './test/capabilities.test.js'

const TOOL_NAMES = [
  'openrouter_check_credits',
  'openrouter_check_key',
  'openrouter_list_keys',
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
    inject: (dependencies, fn) => { if (dependencies.every(name=>name in ctx)) fn(ctx) },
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

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

// Minimal Cordis-like lifecycle harness for createCredentialResolver. It models
// the public host behavior the resolver depends on: `inject` runs its body on
// mount, re-runs it on replacement, and disposes its scoped effects on removal;
// `effect` starts immediately and returns a disposer; `get` hands every read of
// a tracked `credentials` service a fresh traceable proxy (as Cordis does for a
// Service), so proxy identity can never stand in for a stable mount.
function makeResolverContext(env = {}) {
  const provided = new Map()
  const fibers = []
  const ambientGets = []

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
        })
      } else if (!available && fiber.active) {
        fiber.active = false
        for (const dispose of fiber.effects.splice(0).reverse()) {
          if (typeof dispose === 'function') dispose()
        }
      }
    }
  }

  const ctx = {
    get(name) {
      if (name === 'launchEnvironment') {
        return {
          get: ref => {
            ambientGets.push(String(ref))
            const value = env[String(ref)]
            return value === undefined ? undefined : { value }
          },
        }
      }
      const value = provided.get(name)
      if (name === 'credentials' && value !== null && typeof value === 'object') {
        // Fresh traceable proxy per read, matching a tracked Cordis Service.
        return new Proxy(value, {
          get: (target, prop) => (prop === 'resolve' ? target.resolve : Reflect.get(target, prop)),
        })
      }
      return value
    },
    inject(deps, cb) {
      const fiber = { deps: Array.isArray(deps) ? deps : Object.keys(deps), cb, effects: [], active: false }
      fibers.push(fiber)
      refresh()
      return () => {
        if (fiber.active) {
          fiber.active = false
          for (const dispose of fiber.effects.splice(0).reverse()) {
            if (typeof dispose === 'function') dispose()
          }
        }
        const index = fibers.indexOf(fiber)
        if (index >= 0) fibers.splice(index, 1)
      }
    },
    provide(name, value) {
      provided.set(name, value)
      refresh()
      return () => {
        provided.delete(name)
        refresh()
      }
    },
  }
  return { ctx, provide: ctx.provide, ambientGets }
}

test('Config schema declares defaults and bounds modelsCap', () => {
  assert.equal(typeof Config, 'function')
  assert.equal(Config.type, 'object')

  const defaults = Config['~standard'].validate({})
  assert.equal(defaults.issues, undefined)
  assert.deepEqual(defaults.value, { tools: true, modelsCap: 100, deepseek: true, kimiAdmin: true })

  const minimum = Config['~standard'].validate({ modelsCap: 1 })
  assert.equal(minimum.issues, undefined)
  assert.equal(minimum.value.modelsCap, 1)
  assert.equal(minimum.value.tools, true)

  for (const modelsCap of [0, 501]) {
    const result = Config['~standard'].validate({ modelsCap })
    assert.ok(result.issues, `modelsCap ${modelsCap} must be rejected`)
    assert.match(result.issues[0].message, /modelsCap/)
  }
})

async function withApiKeyAndFetch(key, fetchImpl, run) {
  const credentials = typeof key === 'object' && key !== null ? key : {
    OPENROUTER_API_KEY:key, OPENROUTER_MANAGEMENT_KEY:key,
  }
  const saved = Object.fromEntries(Object.keys(credentials).map(name=>[name,process.env[name]]))
  const savedFetch = globalThis.fetch
  for (const [name,value] of Object.entries(credentials)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  globalThis.fetch = fetchImpl
  try {
    await run()
  } finally {
    globalThis.fetch = savedFetch
    for (const [name,value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test('legacy MCP config cannot register a server or account', () => {
  const ctx = makeContext('connected')
  apply(ctx,{openrouterMcp:true,url:'https://example.invalid/mcp',toolLoading:'eager',clientId:'legacy',scope:'openid'})
  assert.deepEqual(inject,[])
  assert.equal(ctx.servers.length+ctx.accounts.length+ctx.sections.length,0)
  assert.ok(findTool(ctx,'openrouter_check_credits'))
})

test('registers provider tools and retains OpenRouter tool names', () => {
  const ctx = makeContext('connected')
  apply(ctx, {})
  assert.deepEqual(ctx.toolsDefs.map(definition => definition.name).sort(), [...TOOL_NAMES,'deepseek_list_models','deepseek_check_balance','kimi_admin_get_organization',
    'kimi_admin_check_balance','kimi_admin_list_daily_bills','kimi_admin_get_usage'].sort())
  for (const definition of ctx.toolsDefs) {
    assert.equal(typeof definition.execute, 'function')
    assert.ok(definition.output && definition.output.schema)
    assert.equal(typeof definition.output.render, 'function')
  }
})

test('omits native tools when tools is false', () => {
  const ctx = makeContext('connected')
  apply(ctx, { tools: false })
  assert.equal(ctx.toolsDefs.length, 0)
  assert.equal(ctx.sections.length,0)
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
      keyType: 'management',
      label: 'unlimited',
      usage: 3,
      limit: null,
      limitRemaining: null,
      isFreeTier: true,
      isManagementKey: null,
      disabled: false,
    })
    assert.match(tool.output.render({}, value)[0].text, /isFreeTier/)
  })
})

test('rejects when no OpenRouter management key is configured', async () => {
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
  await withApiKeyAndFetch('sk-test', async (url, options) => {
    assert.equal(options.headers.Authorization,undefined)
    const path = url.pathname
    assert.ok(['/api/v1/model/openai/gpt-4o-mini','/api/v1/models/openai/gpt-4o-mini/endpoints'].includes(path))
    const {endpoints,...metadata} = model
    return { ok:true,status:200,json:async()=>({data:path.endsWith('/endpoints') ? {endpoints} : metadata}) }
  }, async () => {
    const ctx = makeContext('connected')
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_get_model')
    const value = await tool.execute({ id: 'openai/gpt-4o-mini' }, { signal: new AbortController().signal })
    assert.equal(value.id, 'openai/gpt-4o-mini')
    assert.equal(value.description.length, 400)
    assert.equal(value.architecture, 'text->text')
    assert.equal(value.imageCost, 0.007225)
    assert.equal(value.promptCost,0.15)
    assert.equal(value.completionCost,0.6)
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
    return { ok: true, status: 200, json: async () => ({ data: { endpoints } }) }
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
  assert.equal(ctx.toolsDefs.filter(tool=>tool.name.startsWith('openrouter_')).length,6)
})

test('credits uses only the management key and keeps malformed balances unknown', async () => {
  const ctx = makeContext('connected')
  apply(ctx,{})
  const tool = findTool(ctx,'openrouter_check_credits')
  await withApiKeyAndFetch({OPENROUTER_API_KEY:'inference',OPENROUTER_MANAGEMENT_KEY:undefined},
    async()=>assert.fail('must not send an inference token'),async()=>{
      await assert.rejects(tool.execute({},{}),/OPENROUTER_MANAGEMENT_KEY/)
    })
  await withApiKeyAndFetch({OPENROUTER_API_KEY:'inference',OPENROUTER_MANAGEMENT_KEY:'management'},
    async(url,options)=>{
      assert.equal(url.pathname,'/api/v1/credits')
      assert.equal(options.headers.Authorization,'Bearer management')
      assert.equal(options.redirect,'error')
      return Response.json({data:{total_credits:25}})
    },async()=>{ await assert.rejects(tool.execute({},{}),/missing credit amounts/) })
})

test('OpenRouter sends the documented provider query and preserves missing prices', async () => {
  await withApiKeyAndFetch({OPENROUTER_API_KEY:undefined,OPENROUTER_MANAGEMENT_KEY:'management-fixture'},async(url,options)=>{
    assert.equal(options.headers.Authorization,undefined)
    assert.equal(url.searchParams.get('providers'),'anthropic')
    assert.equal(url.searchParams.has('endpoint'),false)
    assert.equal(url.searchParams.get('supported_parameters'),'tools')
    return Response.json({data:[{id:'test/model',pricing:{prompt:'0'},supported_parameters:['tools','reasoning',7]}]})
  },async()=>{
    const ctx=makeContext('connected')
    apply(ctx,{})
    const result=await findTool(ctx,'openrouter_list_models').execute({endpoint:'anthropic',supportedParameters:'tools'}, {})
    assert.equal(result.models[0].promptCost,0)
    assert.equal(result.models[0].completionCost,null)
    assert.equal(result.models[0].contextLength,null)
    assert.deepEqual(result.models[0].supportedParameters,['tools','reasoning'])
  })
})

test('missing context_length maps to null across model tools and supportedParameters defaults to []', async () => {
  await withApiKeyAndFetch({OPENROUTER_API_KEY:undefined,OPENROUTER_MANAGEMENT_KEY:undefined},async url=>{
    const path = url.pathname
    if (path === '/api/v1/models') return Response.json({data:[{id:'test/no-ctx',name:'No Ctx'},{id:'test/ctx',context_length:64000,supported_parameters:['tools']}]})
    if (path === '/api/v1/model/test/no-ctx') return Response.json({data:{id:'test/no-ctx',name:'No Ctx'}})
    if (path === '/api/v1/models/test/no-ctx/endpoints') return Response.json({data:{endpoints:[{provider_name:'p1'}]}})
    throw Error('unexpected path '+path)
  },async()=>{
    const ctx=makeContext('connected')
    apply(ctx,{})
    const list = findTool(ctx,'openrouter_list_models')
    const listed = await list.execute({}, {})
    assert.deepEqual(listed.models[0], {
      id:'test/no-ctx',name:'No Ctx',contextLength:null,promptCost:null,completionCost:null,topProvider:'',supportedParameters:[],
    })
    assert.equal(listed.models[1].contextLength, 64000)
    assert.deepEqual(listed.models[1].supportedParameters, ['tools'])
    assert.match(list.output.render({}, listed)[0].text, /context unknown/)
    const detail = findTool(ctx,'openrouter_get_model')
    assert.equal(detail.output.schema.properties.contextLength.oneOf.some(s=>s.type==='null'), true)
    const model = await detail.execute({id:'test/no-ctx'}, {})
    assert.equal(model.contextLength, null)
    assert.equal(model.endpoints[0].contextLength, null)
    assert.match(detail.output.render({}, model)[0].text, /Context: unknown tokens/)
    const endpoints = findTool(ctx,'openrouter_get_model_endpoints')
    const eps = await endpoints.execute({id:'test/no-ctx'}, {})
    assert.equal(eps.endpoints[0].contextLength, null)
    assert.match(endpoints.output.render({}, eps)[0].text, /context unknown/)
  })
})

test('DeepSeek tools use isolated credentials and preserve official model capability and balance shapes',async()=>{
  const requests=[]
  await withApiKeyAndFetch({DEEPSEEK_API_KEY:'deepseek-fixture'},async(url,options)=>{
    requests.push(url.pathname)
    assert.equal(url.origin,'https://api.deepseek.com')
    assert.equal(options.headers.Authorization,'Bearer deepseek-fixture')
    if(url.pathname==='/models') return Response.json({data:[
      {id:'deepseek-flash',name:'Flash',context_window:100,max_output_tokens:30,input_modalities:['text','image'],
        effort:{supported_levels:['low','high'],default_level:'high'},
        api_capabilities:{anthropic_messages:{tool_update:'addition-only'}},private:'omit'},
      {id:'deepseek-basic'},
    ]})
    return Response.json({is_available:false,balance_infos:[
      {currency:'CNY',total_balance:'0.00',granted_balance:'0.00',topped_up_balance:'0.00'},
      {currency:'USD',total_balance:'-0.10',granted_balance:'0.00',topped_up_balance:'-0.10'},
    ]})
  },async()=>{
    const ctx=makeContext('connected')
    delete ctx.mcpManager
    apply(ctx,{})
    const models=await findTool(ctx,'deepseek_list_models').execute({}, {})
    assert.deepEqual(models.models[1],{id:'deepseek-basic'})
    assert.equal(models.models[0].api_capabilities.anthropic_messages.tool_update,'addition-only')
    assert.equal(models.models[0].effort.default_level,'high')
    assert.equal(models.models[0].private,undefined)
    const balance=await findTool(ctx,'deepseek_check_balance').execute({}, {})
    assert.equal(balance.is_available,false)
    assert.deepEqual(balance.balance_infos.map(row=>[row.currency,row.total_balance]),[['CNY','0.00'],['USD','-0.10']])
    assert.deepEqual(requests,['/models','/user/balance'])
    assert.equal(ctx.servers.length,0)
  })
})

test('Kimi Admin uses its own scope, bounded pages and fixed GET endpoints',async()=>{
  const prefix='/v1/admin/organizations'
  const requests=[]
  await withApiKeyAndFetch({MOONSHOT_ADMIN_KEY:'admin-fixture',MOONSHOT_API_KEY:'inference-fixture'},async(url,options)=>{
    assert.equal(url.origin,'https://api.moonshot.ai')
    assert.equal(options.headers.Authorization,'Bearer admin-fixture')
    assert.equal(options.method,'GET')
    assert.equal(options.redirect,'error')
    requests.push(url.pathname)
    if (url.pathname===prefix) return Response.json({id:'org',auth_name:'Fixture',created_by:'omitted'})
    if (url.pathname===prefix+'/account') return Response.json({
      available_balance:-5,total_consume:25,total_recharge_amount:20,total_voucher_amount:0,
    })
    assert.equal(url.searchParams.get('limit'),'5')
    assert.equal(url.searchParams.get('start'),'1790784000000')
    assert.equal(url.searchParams.get('cursor'),'a+B=')
    if (url.pathname===prefix+'/billings/daily_bills') return Response.json({
      data:[{date:'2026-10-01',total_fee:7,recharge_fee:7,voucher_fee:0,model_details:['omit']}],has_more:false,next:null,
    })
    assert.equal(url.pathname,prefix+'/usage/completions')
    assert.equal(url.searchParams.get('granularity'),'1h')
    return Response.json({data:[{bucket_time:'2026-10-01T00:00:00Z',model_id:'fixture',request_count:1,
      prompt_tokens:128,completion_tokens:32,cached_tokens:64}],has_more:true,next:'next-page'})
  },async()=>{
    const ctx=makeContext('connected')
    apply(ctx,{openrouterMcp:false})
    const call=(name,args={})=>findTool(ctx,'kimi_admin_'+name).execute(args,{})
    assert.deepEqual(await call('get_organization'),{id:'org',auth_name:'Fixture'})
    const account=await call('check_balance')
    assert.equal(account.available_balance,-5)
    assert.equal(account.unit,'milli-cent')
    const args={start:1790784000000,end:1790870400000,limit:5,cursor:'a+B='}
    const bills=await call('list_daily_bills',args)
    assert.equal(bills.data[0].model_details,undefined)
    assert.equal(bills.currency,'USD')
    const usage=await call('get_usage',{...args,granularity:'1h'})
    assert.equal(usage.next,'next-page')
    assert.equal(usage.data[0].cached_tokens,64)
    await assert.rejects(call('get_usage',{...args,end:args.end+1,granularity:'1m'}),/endpoint window/)
    await assert.rejects(call('list_daily_bills',{...args,limit:101}),/limit/)
    assert.equal(requests.length,4)
    assert.equal(ctx.servers.length,0)
  })
})

test('protected requests honor cancellation and redact upstream errors', async () => {
  const ctx = makeContext('connected')
  apply(ctx,{})
  const tool = findTool(ctx,'kimi_admin_check_balance')
  await withApiKeyAndFetch({MOONSHOT_ADMIN_KEY:'private-key'},async()=>Response.json({
    error:{message:'private-key raw upstream payload'},
  },{status:403}),async()=>{
    await assert.rejects(tool.execute({},{}),error=>{
      assert.match(error.message,/403.*billing:read/)
      assert.doesNotMatch(error.message,/private-key|upstream payload/)
      return true
    })
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(tool.execute({},{signal:controller.signal}),{name:'AbortError'})
  })
})

test('checks the selected key and lists workspace keys using the management credential', async () => {
  const ctx = makeContext('connected')
  apply(ctx,{})
  const workspaceId='0df9e665-d932-5740-b2c7-b52af166bc11'
  const seen=[]
  await withApiKeyAndFetch({OPENROUTER_API_KEY:'inference',OPENROUTER_MANAGEMENT_KEY:'management'},
    async(url,options)=>{
      const credential=options.headers.Authorization
      seen.push([url.pathname,credential])
      if (url.pathname === '/api/v1/key') {
        const isManagement=credential==='Bearer management'
        return Response.json({data:{label:isManagement?'admin':'production',usage:isManagement?0:12,
          limit:isManagement?null:20,is_management_key:isManagement}})
      }
      assert.equal(url.searchParams.get('offset'),'4')
      assert.equal(url.searchParams.get('workspace_id'),workspaceId)
      assert.equal(url.searchParams.get('include_disabled'),'true')
      return Response.json({data:[{label:'production',name:'Prod',usage:12,limit:20,limit_remaining:8,
        disabled:false,workspace_id:workspaceId,hash:'redact-hash',key:'redact-key'}]})
    }, async()=>{
      const check=findTool(ctx,'openrouter_check_key')
      assert.equal((await check.execute({},{})).isManagementKey,true)
      assert.equal((await check.execute({keyType:'inference'},{})).usage,12)
      const list=await findTool(ctx,'openrouter_list_keys').execute({offset:4,workspaceId,includeDisabled:true},{})
      assert.equal(list.nextOffset,5)
      assert.equal(list.keys[0].limitRemaining,8)
      assert.doesNotMatch(JSON.stringify(list),/redact/)
      assert.deepEqual(seen,[['/api/v1/key','Bearer management'],['/api/v1/key','Bearer inference'],
        ['/api/v1/keys','Bearer management']])
    })
})

test('mounted credential service missing a key denies before fetch without ambient fallback', async () => {
  let fetches = 0
  const fetchImpl = async () => { fetches += 1; assert.fail('fetch must not be called') }
  await withApiKeyAndFetch({ OPENROUTER_MANAGEMENT_KEY: 'ambient-key' }, fetchImpl, async () => {
    const ctx = makeContext('connected')
    ctx.get = name => name === 'credentials' ? { resolve: async () => undefined } : undefined
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_check_credits')
    await assert.rejects(
      tool.execute({}, { signal: new AbortController().signal }),
      /No OpenRouter API key.*OPENROUTER_MANAGEMENT_KEY/,
    )
    assert.equal(fetches, 0)
  })
})

test('mounted credential service store failure propagates without ambient fallback', async () => {
  let fetches = 0
  const fetchImpl = async () => { fetches += 1; assert.fail('fetch must not be called') }
  await withApiKeyAndFetch({ OPENROUTER_MANAGEMENT_KEY: 'ambient-key' }, fetchImpl, async () => {
    const ctx = makeContext('connected')
    ctx.get = name => name === 'credentials'
      ? { resolve: async () => { throw Error('credential store unavailable') } }
      : undefined
    apply(ctx, {})
    const tool = findTool(ctx, 'openrouter_check_credits')
    await assert.rejects(tool.execute({}, { signal: new AbortController().signal }), /credential store unavailable/)
    assert.equal(fetches, 0)
  })
})

test('anonymous catalog resolves no credential and sends no Authorization header', async () => {
  const resolved = []
  const sentHeaders = []
  const ctx = makeContext('connected')
  ctx.get = name => name === 'credentials'
    ? { resolve: async ref => { resolved.push(String(ref)); return 'must-not-be-read' } }
    : undefined
  const transport = async request => {
    sentHeaders.push(request.headers)
    return { data: [{ id: 'test/model' }] }
  }
  const body = await providerGet({}, {
    provider: 'OpenRouter', url: 'https://openrouter.ai/api/v1/models',
  }, {}, { transport })
  assert.deepEqual(resolved, [])
  assert.deepEqual(sentHeaders, [{ Accept: 'application/json' }])
  assert.equal(sentHeaders[0].Authorization, undefined)
  assert.deepEqual(body, { data: [{ id: 'test/model' }] })
})

test('cancellation during credential lookup initiates no request', async () => {
  const controller = new AbortController()
  let fetches = 0
  const resolve = async () => {
    controller.abort()
    return 'sk-key'
  }
  const fetchImpl = async () => { fetches += 1; throw Error('must not dispatch') }
  const transport = createTransport({ fetchImpl })
  const ctx = makeContext('connected')
  await assert.rejects(
    providerGet({ signal: controller.signal }, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/credits',
    }, {}, { resolve, transport }),
    { name: 'AbortError' },
  )
  assert.equal(fetches, 0)
})

test('buildTargetUrl folds query values without touching the origin', () => {
  const url = buildTargetUrl('https://openrouter.ai/api/v1/keys', {
    offset: 4, include_disabled: true, workspace_id: undefined, empty: '',
  })
  assert.equal(url.origin, 'https://openrouter.ai')
  assert.equal(url.pathname, '/api/v1/keys')
  assert.equal(url.searchParams.get('offset'), '4')
  assert.equal(url.searchParams.get('include_disabled'), 'true')
  assert.equal(url.searchParams.has('workspace_id'), false)
  assert.equal(url.searchParams.has('empty'), false)
})

test('transport rejects redirects and never forwards the credential', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push(init)
    return {
      ok: false, status: 302,
      headers: new Headers({ location: 'https://evil.example/' }),
      json: async () => ({ error: { message: 'raw-secret-body' } }),
    }
  }
  const transport = createTransport({ fetchImpl })
  await assert.rejects(
    transport({
      url: new URL('https://openrouter.ai/api/v1/credits'),
      headers: { Authorization: 'Bearer sk-secret' },
      signal: undefined, provider: 'OpenRouter', scope: 'management access',
      credential: 'OPENROUTER_MANAGEMENT_KEY',
    }),
    /OpenRouter API error: HTTP 302/,
  )
  assert.equal(seen[0].redirect, 'error')
})

test('transport timeout during dispatch reports a sanitized timeout', async () => {
  const fetchImpl = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason ?? Error('aborted')))
  })
  const transport = createTransport({ fetchImpl, timeoutMs: 20 })
  await assert.rejects(
    transport({
      url: new URL('https://api.deepseek.com/models'),
      headers: { Authorization: 'Bearer deepseek-fixture' },
      signal: undefined, provider: 'DeepSeek', scope: undefined,
      credential: 'DEEPSEEK_API_KEY',
    }),
    /DeepSeek API request timed out/,
  )
})

test('transport timeout includes the body read and reports a sanitized timeout', async () => {
  const fetchImpl = (_url, init) => ({
    ok: true, status: 200,
    json: () => new Promise((_resolve, reject) => {
      if (init.signal.aborted) return reject(init.signal.reason ?? Error('aborted'))
      init.signal.addEventListener('abort', () => reject(init.signal.reason ?? Error('aborted')))
    }),
  })
  const transport = createTransport({ fetchImpl, timeoutMs: 20 })
  await assert.rejects(
    transport({
      url: new URL('https://openrouter.ai/api/v1/models'),
      headers: { Accept: 'application/json' },
      signal: undefined, provider: 'OpenRouter', scope: undefined, credential: undefined,
    }),
    /OpenRouter API request timed out/,
  )
})

test('transport cancellation during body read rethrows the abort without raw errors', async () => {
  const controller = new AbortController()
  const fetchImpl = (_url, init) => ({
    ok: true, status: 200,
    json: () => new Promise((_resolve, reject) => {
      if (init.signal.aborted) return reject(init.signal.reason ?? Error('aborted'))
      init.signal.addEventListener('abort', () => reject(init.signal.reason ?? Error('aborted')))
    }),
  })
  const transport = createTransport({ fetchImpl })
  const promise = transport({
    url: new URL('https://api.moonshot.ai/v1/admin/organizations/account'),
    headers: { Authorization: 'Bearer admin-fixture' },
    signal: controller.signal, provider: 'Kimi Admin', scope: 'billing:read',
    credential: 'MOONSHOT_ADMIN_KEY',
  })
  setTimeout(() => controller.abort(), 5)
  await assert.rejects(promise, { name: 'AbortError' })
})

test('transport sanitizes invalid JSON and non-object bodies', async () => {
  const invalidJson = createTransport({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw Error('parse failed') } }),
  })
  await assert.rejects(
    invalidJson({ url: new URL('https://openrouter.ai/api/v1/models'), headers: {}, signal: undefined, provider: 'OpenRouter', scope: undefined, credential: undefined }),
    /OpenRouter returned invalid JSON/,
  )
  const nonObject = createTransport({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => [1, 2, 3] }),
  })
  await assert.rejects(
    nonObject({ url: new URL('https://openrouter.ai/api/v1/models'), headers: {}, signal: undefined, provider: 'OpenRouter', scope: undefined, credential: undefined }),
    /OpenRouter returned an invalid response/,
  )
})

test('provider refactor preserves the 12 native tool schemas', () => {
  const ctx = makeContext('connected')
  apply(ctx, {})
  const expected = [
    ...TOOL_NAMES,
    'deepseek_list_models', 'deepseek_check_balance', 'kimi_admin_get_organization',
    'kimi_admin_check_balance', 'kimi_admin_list_daily_bills', 'kimi_admin_get_usage',
  ].sort()
  assert.deepEqual(ctx.toolsDefs.map(definition => definition.name).sort(), expected)
  for (const definition of ctx.toolsDefs) {
    assert.equal(definition.output.schema.type, 'object')
    assert.equal(definition.output.schema.additionalProperties, false)
    assert.equal(typeof definition.execute, 'function')
    assert.equal(typeof definition.output.render, 'function')
  }
})

test('revocation after the response is denied before disclosure', async () => {
  const resolveCalls = []
  let revoked = false
  const resolve = async () => {
    resolveCalls.push(revoked)
    return revoked ? undefined : 'fixture-key'
  }
  const transport = async () => {
    revoked = true
    return { data: [{ id: 'fixture-private-result' }] }
  }
  await assert.rejects(
    providerGet({}, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/models',
    }, {}, { resolve, transport }),
    /credential was revoked during request/,
  )
  assert.equal(resolveCalls[0], false)
  assert.ok(resolveCalls.some(Boolean), 'a later re-resolution must observe the revocation')
})

test('resolver exceptions are sanitized and never leak their payload', async () => {
  let fetched = 0
  const resolve = async () => { throw Error('fixture-private-resolver-payload') }
  const fetchImpl = async () => { fetched += 1; throw Error('must not dispatch') }
  await assert.rejects(
    providerGet({}, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/credits',
    }, {}, { resolve, transport: createTransport({ fetchImpl }) }),
    error => {
      assert.doesNotMatch(error.message, /fixture-private-resolver-payload/)
      assert.match(error.message, /credential store unavailable/)
      return true
    },
  )
  assert.equal(fetched, 0)
})

test('credential rotation before dispatch is denied with no request', async () => {
  let calls = 0
  let fetched = 0
  const resolve = async () => { calls += 1; return calls === 1 ? 'key-a' : 'key-b' }
  const fetchImpl = async () => { fetched += 1; throw Error('must not dispatch') }
  await assert.rejects(
    providerGet({}, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/credits',
    }, {}, { resolve, transport: createTransport({ fetchImpl }) }),
    /credential changed during request/,
  )
  assert.equal(fetched, 0)
})

test('mount removal mid-request is denied without ambient fallback', async () => {
  let calls = 0
  let fetched = 0
  const resolve = async () => {
    calls += 1
    return calls === 1 ? { source: 'svc', key: 'key-a' } : { source: undefined, key: undefined }
  }
  const fetchImpl = async () => { fetched += 1; throw Error('must not dispatch') }
  await assert.rejects(
    providerGet({}, {
      provider: 'DeepSeek', credential: 'DEEPSEEK_API_KEY',
      url: 'https://api.deepseek.com/models',
    }, {}, { resolve, transport: createTransport({ fetchImpl }) }),
    /credential source changed during request/,
  )
  assert.equal(fetched, 0)
})

test('native credential source-layer changes are denied even when the value is stable', async () => {
  const { ctx, provide } = makeResolverContext()
  let source = 'file'
  const dispose = provide('credentials', { resolve: async () => ({ value: 'same-key', source }) })
  const resolve = createCredentialResolver(ctx)
  await assert.rejects(providerGet({}, {
    provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
    url: 'https://openrouter.ai/api/v1/models',
  }, {}, { resolve, transport: async () => {
    source = 'user-env'
    return { data: [] }
  } }), /credential source changed during request/)
  dispose()
})

test('host resolver tags the mount epoch, never a per-get proxy', async () => {
  const { ctx, provide } = makeResolverContext()
  const dispose = provide('credentials', { resolve: async () => ({ value: 'service-key', source: 'memory' }) })
  const resolve = createCredentialResolver(ctx)
  const first = await resolve('OPENROUTER_MANAGEMENT_KEY')
  assert.equal(first.key, 'service-key')
  assert.equal(first.source, '1:memory')
  // A fresh per-get proxy on the same mount must read as the same source.
  const again = await resolve('OPENROUTER_MANAGEMENT_KEY')
  assert.equal(again.source, first.source)
  dispose()
  const after = await resolve('OPENROUTER_MANAGEMENT_KEY')
  assert.equal(after.key, undefined)
  assert.equal(after.source, 'env')
  assert.notEqual(first.source, after.source)
})

test('fresh per-get proxies on one mount never report a source change', async () => {
  const { ctx, provide } = makeResolverContext()
  const dispose = provide('credentials', { resolve: async () => ({ value: 'sk-fresh' }) })
  const resolve = createCredentialResolver(ctx)
  let fetches = 0
  const fetchImpl = async (_url, init) => {
    fetches += 1
    assert.equal(init.headers.Authorization, 'Bearer sk-fresh')
    return Response.json({ data: [{ id: 'test/model' }] })
  }
  const body = await providerGet({}, {
    provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
    url: 'https://openrouter.ai/api/v1/models',
  }, {}, { resolve, transport: createTransport({ fetchImpl }) })
  assert.deepEqual(body, { data: [{ id: 'test/model' }] })
  assert.equal(fetches, 1)
  dispose()
})

test('a remount during the initial credential lookup cannot adopt the old result', async () => {
  const { ctx, provide, ambientGets } = makeResolverContext()
  const entry = deferred()
  const started = deferred()
  const remove = provide('credentials', { resolve: () => { started.resolve(); return entry.promise } })
  const resolve = createCredentialResolver(ctx)
  let fetched = 0
  const pending = providerGet({}, {
    provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
    url: 'https://openrouter.ai/api/v1/credits',
  }, {}, { resolve, transport: async () => { fetched++; return {} } })
  await started.promise
  remove()
  provide('credentials', { resolve: async () => ({ value: 'fixture-same-key' }) })
  entry.resolve({ value: 'fixture-same-key' })
  await assert.rejects(pending, /credential source changed during request/)
  assert.equal(fetched, 0)
  assert.deepEqual(ambientGets, [])
})

test('unmount denies revalidation without reading the ambient environment', async () => {
  const { ctx, provide, ambientGets } = makeResolverContext({ OPENROUTER_MANAGEMENT_KEY: 'sk-ambient' })
  const dispose = provide('credentials', { resolve: async () => ({ value: 'sk-ambient' }) })
  const resolve = createCredentialResolver(ctx)
  const transport = async () => {
    dispose()
    return { data: [{ id: 'fixture-private-result' }] }
  }
  await assert.rejects(
    providerGet({}, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/credits',
    }, {}, { resolve, transport }),
    /credential source changed during request/,
  )
  assert.deepEqual(ambientGets, [])
})

test('replacement (remount) denies without reading the ambient environment', async () => {
  const { ctx, provide, ambientGets } = makeResolverContext({ OPENROUTER_MANAGEMENT_KEY: 'sk-ambient' })
  const dispose = provide('credentials', { resolve: async () => ({ value: 'sk-ambient' }) })
  const resolve = createCredentialResolver(ctx)
  const transport = async () => {
    dispose()
    provide('credentials', { resolve: async () => ({ value: 'sk-ambient' }) })
    return { data: [{ id: 'fixture-private-result' }] }
  }
  await assert.rejects(
    providerGet({}, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/credits',
    }, {}, { resolve, transport }),
    /credential source changed during request/,
  )
  assert.deepEqual(ambientGets, [])
})

test('resolver rejection with a forged AbortError name is sanitized', async () => {
  let fetched = 0
  const resolve = async () => {
    const error = Error('fixture-private-abort-payload')
    error.name = 'AbortError'
    throw error
  }
  const fetchImpl = async () => { fetched += 1; throw Error('must not dispatch') }
  await assert.rejects(
    providerGet({}, {
      provider: 'OpenRouter', credential: 'OPENROUTER_MANAGEMENT_KEY',
      url: 'https://openrouter.ai/api/v1/credits',
    }, {}, { resolve, transport: createTransport({ fetchImpl }) }),
    error => {
      assert.doesNotMatch(error.message, /fixture-private-abort-payload/)
      assert.doesNotMatch(error.message, /AbortError/)
      assert.match(error.message, /credential store unavailable/)
      return true
    },
  )
  assert.equal(fetched, 0)
})

test('disposal revokes old protected and public tool closures', async () => {
  const ctx = makeContext('connected')
  const disposers = []
  ctx.effect = fn => { const dispose = fn(); disposers.push(dispose); return dispose }
  apply(ctx, {})
  const protectedTool = findTool(ctx, 'openrouter_check_credits')
  const publicTool = findTool(ctx, 'openrouter_list_models')
  disposers.forEach(dispose => dispose())
  let fetches = 0
  const fetchImpl = async () => { fetches += 1; throw Error('must not dispatch') }
  await withApiKeyAndFetch('sk-test', fetchImpl, async () => {
    await assert.rejects(protectedTool.execute({}, { signal: new AbortController().signal }), /unloaded/)
    await assert.rejects(publicTool.execute({}, { signal: new AbortController().signal }), /unloaded/)
    assert.equal(fetches, 0)
  })
})

test('Kimi data_not_ready is mapped without exposing the error body', async () => {
  const resolve = async () => 'admin-fixture'
  const fetchImpl = async () => ({
    ok: false, status: 400,
    json: async () => ({ error: { code: 'data_not_ready', message: 'raw-billing-detail' } }),
  })
  const transport = createTransport({ fetchImpl })
  await assert.rejects(
    providerGet({}, {
      provider: 'Kimi Admin', credential: 'MOONSHOT_ADMIN_KEY',
      url: 'https://api.moonshot.ai/v1/admin/organizations/account', scope: 'billing:read',
    }, {}, { resolve, transport }),
    error => {
      assert.match(error.message, /data is not ready \(400\)/)
      assert.doesNotMatch(error.message, /raw-billing-detail/)
      return true
    },
  )
})

test('unrecognized HTTP error code values are never disclosed', async () => {
  const payload = { error: { code: 'fixture_private_bill_25000' } }
  let jsonReads = 0
  for (const [provider, status] of [['OpenRouter', 422], ['Kimi Admin', 400]]) {
    const transport = createTransport({ fetchImpl: async () => ({
      status, ok: false, async json() { jsonReads++; return payload },
    }) })
    await assert.rejects(transport({
      url: new URL('https://fixture.invalid/'), headers: {}, provider,
    }), error => error.status === status && error.code === null && !error.message.includes(payload.error.code))
  }
  assert.equal(jsonReads, 1, 'only Kimi HTTP 400 needs body parsing')
})

test('cancellation landing between fetch resolve and status handling is a clean abort', async () => {
  const gate = deferred()
  const controller = new AbortController()
  const fetchImpl = async () => gate.promise
  const transport = createTransport({ fetchImpl })
  const pending = transport({
    url: new URL('https://openrouter.ai/api/v1/credits'),
    headers: { Authorization: 'Bearer sk-secret' },
    signal: controller.signal, provider: 'OpenRouter', scope: undefined,
    credential: 'OPENROUTER_MANAGEMENT_KEY',
  })
  controller.abort()
  gate.resolve({ ok: true, status: 200, json: async () => ({ data: [] }) })
  await assert.rejects(pending, { name: 'AbortError' })
})
