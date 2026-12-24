import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { providerGet } from './provider-service.js'
import { REQUEST_TIMEOUT_MS } from './provider-transport.js'
import { createCredentialResolver } from './provider-host.js'

const API_BASE = 'https://openrouter.ai/api/v1'
const MODEL_ENDPOINT_PREVIEW_CAP = 20
const ENDPOINT_LIST_CAP = 100
const DESCRIPTION_CAP = 400

const MODEL_ID_PARAM = {
  id: {
    type: 'string',
    required: true,
    description: 'Model identifier in "author/slug" form, e.g. "openai/gpt-4o-mini".',
  },
}

function toNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function truncate(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function textOf(value) {
  return typeof value === 'string' ? value : ''
}

function splitModelId(raw) {
  const id = String(raw ?? '').trim()
  const [author, slug, ...rest] = id.split('/')
  const valid = part => /^[a-z0-9_][a-z0-9_.:-]*$/i.test(part ?? '')
  if (rest.length || !valid(author) || !valid(slug)) {
    throw new ToolArgsError(['id must be "author/slug", e.g. "openai/gpt-4o-mini"'])
  }
  return { author, slug }
}

const managementCredential = 'OPENROUTER_MANAGEMENT_KEY'
const inferenceCredential = 'OPENROUTER_API_KEY'

function amount(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}
function tokenPrice(value) {
  const price = amount(value)
  return price === null || !Number.isFinite(price * 1e6) ? null : price * 1e6
}
const nullableNumber = { oneOf:[{type:'number'},{type:'null'}] }
const formatPrice = (value, unit) => value === null ? 'unknown' : `$${value}/${unit}`
function requiredData(body) {
  if (!body.data || typeof body.data !== 'object') throw Error('OpenRouter response is missing data.')
  return body.data
}
function endpointRows(body) {
  const data = requiredData(body)
  if (!Array.isArray(data.endpoints) && !Array.isArray(data))
    throw Error('OpenRouter response is missing endpoint data.')
  return Array.isArray(data) ? data : data.endpoints
}

function checkCreditsTool(get) {
  return defineTool({
    name: 'openrouter_check_credits',
    description:
      'Check the OpenRouter account balance: total credits purchased, total usage in dollars, and the remaining '
      + 'balance. Use this before any billable OpenRouter call and whenever the user asks about their credits.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          totalCredits: { type: 'number' },
          totalUsage: { type: 'number' },
          remaining: { type: 'number' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `OpenRouter balance: $${value.totalCredits.toFixed(4)} total credits, `
          + `$${value.totalUsage.toFixed(4)} used, $${value.remaining.toFixed(4)} remaining.`,
      }],
    },
    timeoutMs: REQUEST_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const body = await get(exec, '/credits', undefined, managementCredential)
      const data = requiredData(body)
      const totalCredits = amount(data.total_credits), totalUsage = amount(data.total_usage)
      if (totalCredits === null || totalUsage === null) throw Error('OpenRouter response is missing credit amounts.')
      return { totalCredits, totalUsage, remaining: totalCredits - totalUsage }
    },
  })
}

const nullableBoolean = { oneOf:[{type:'boolean'},{type:'null'}] }
const keyFields = {
  label:{type:'string'}, usage:nullableNumber, limit:nullableNumber, limitRemaining:nullableNumber,
  isFreeTier:nullableBoolean, isManagementKey:nullableBoolean, disabled:nullableBoolean,
}
const booleanOrNull = value => typeof value === 'boolean' ? value : null
function keyDetails(data) {
  return {
    label:textOf(data.label),
    usage:amount(data.usage),
    limit:amount(data.limit),
    limitRemaining:amount(data.limit_remaining),
    isFreeTier:booleanOrNull(data.is_free_tier),
    isManagementKey:booleanOrNull(data.is_management_key ?? data.is_provisioning_key),
    disabled:booleanOrNull(data.disabled),
  }
}

  function checkKeyTool(get) {
  return defineTool({
    name:'openrouter_check_key',
    description:'Inspect the credential sent to OpenRouter. Defaults to the management key. Select inference to inspect the configured inference key.',
    parameters:{ keyType:{type:'string',enum:['management','inference'],description:'Credential to inspect. Default is management.'} },
    output:{
      schema:{type:'object',additionalProperties:false,properties:{ keyType:{type:'string'}, ...keyFields }},
      render:(_args,value)=>[{type:'text',text:JSON.stringify(value,null,2)}],
    },
    timeoutMs:REQUEST_TIMEOUT_MS,
    isConcurrencySafe:()=>true,
    async execute({keyType='management'},exec) {
      if (keyType !== 'management' && keyType !== 'inference') throw new ToolArgsError(['Invalid key type.'])
      const credential = keyType === 'management' ? managementCredential : inferenceCredential
      const data = requiredData(await get(exec,'/key',undefined,credential))
      if (Array.isArray(data)) throw Error('OpenRouter returned invalid key details.')
      return { keyType, ...keyDetails(data) }
    },
  })
}

  function listKeysTool(get) {
  return defineTool({
    name:'openrouter_list_keys',
    description:'List OpenRouter API key metadata and spend limits in a workspace using the management key. Returns up to 50 entries without secret key values.',
    parameters:{
      offset:{type:'integer',description:'Number of keys to skip. Default is zero.'},
      includeDisabled:{type:'boolean',description:'Include disabled keys.'},
      workspaceId:{type:'string',description:'Workspace UUID. Omit to query the default workspace.'},
    },
    output:{
      schema:{type:'object',additionalProperties:false,properties:{
        count:{type:'integer'}, nextOffset:nullableNumber,
        keys:{type:'array',items:{type:'object',additionalProperties:false,properties:{
          ...keyFields, name:{type:'string'}, workspaceId:{type:'string'},
        }}},
      }},
      render:(_args,value)=>[{type:'text',text:JSON.stringify(value,null,2)}],
    },
    timeoutMs:REQUEST_TIMEOUT_MS,
    isConcurrencySafe:()=>true,
    async execute({offset=0,includeDisabled,workspaceId},exec) {
      if (!Number.isSafeInteger(offset) || offset<0 || offset>Number.MAX_SAFE_INTEGER-50)
        throw new ToolArgsError(['Invalid key offset.'])
      if (workspaceId !== undefined && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(workspaceId))
        throw new ToolArgsError(['workspaceId must be a UUID.'])
      const body = await get(exec,'/keys',{
        offset,include_disabled:includeDisabled,workspace_id:workspaceId,
      },managementCredential)
      if (!Array.isArray(body.data) || body.data.some(row=>!row || typeof row!=='object' || Array.isArray(row)))
        throw Error('OpenRouter response is missing key rows.')
      const keys = body.data.slice(0,50).map(row=>({
        ...keyDetails(row), name:textOf(row.name), workspaceId:textOf(row.workspace_id),
      }))
      // The API exposes offsets. A further read can establish the end of a server page.
      return { count:keys.length, nextOffset:keys.length ? offset+keys.length : null, keys }
    },
  })
}

function listModelsTool(get, config) {
  const cap = config.modelsCap
  return defineTool({
    name: 'openrouter_list_models',
    description:
      `List models from the live OpenRouter catalog with id, name, context length, price per million tokens, `
      + `and top provider. Returns at most ${cap} models; use the filters to narrow the list.`,
    parameters: {
      query: { type: 'string', description: 'Case-insensitive substring matched against the model id or name.' },
      endpoint: { type: 'string', description: 'Provider slug to filter by, e.g. "openai" or "anthropic".' },
      supportedParameters: {
        type: 'string',
        description: 'Comma-separated feature names the model must support, e.g. "tools,images".',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          count: { type: 'number' },
          truncated: { type: 'boolean' },
          models: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                contextLength: { type: 'number' },
                promptCost: nullableNumber,
                completionCost: nullableNumber,
                topProvider: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.models.length === 0) return [{ type: 'text', text: 'No OpenRouter models matched.' }]
        const lines = value.models.map(model =>
          `- ${model.id} — ${model.name} (context ${model.contextLength}, `
          + `${formatPrice(model.promptCost,'M')} prompt, ${formatPrice(model.completionCost,'M')} completion, `
          + `top provider ${model.topProvider === '' ? 'n/a' : model.topProvider})`,
        )
        if (value.truncated) {
          lines.push(`(truncated: only the first ${value.count} matches are listed; narrow the filter to see more)`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: REQUEST_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const body = await get(exec, '/models', {
        providers: args.endpoint,
        supported_parameters: args.supportedParameters,
      })
      const all = requiredData(body)
      if (!Array.isArray(all)) throw Error('OpenRouter response is missing model rows.')
      const needle = typeof args.query === 'string' && args.query.trim() !== ''
        ? args.query.trim().toLowerCase()
        : undefined
      const matched = all
        .filter(model => {
          if (typeof model?.id !== 'string' || !model.id) return false
          if (needle === undefined) return true
          const id = textOf(model.id).toLowerCase()
          const name = textOf(model.name).toLowerCase()
          return id.includes(needle) || name.includes(needle)
        })
        .map(model => ({
          id: textOf(model.id),
          name: textOf(model.name),
          contextLength: toNumber(model.context_length),
          promptCost: tokenPrice(model.pricing?.prompt),
          completionCost: tokenPrice(model.pricing?.completion),
          topProvider: textOf(model.top_provider),
        }))
      const truncated = matched.length > cap
      const models = matched.slice(0, cap)
      return { count: models.length, truncated, models }
    },
  })
}

function mapEndpoint(endpoint) {
  return {
    provider: textOf(endpoint.provider_name),
    status: Number.isFinite(endpoint.status) ? String(endpoint.status) : textOf(endpoint.status) || 'unknown',
    contextLength: toNumber(endpoint.context_length),
    promptCost: tokenPrice(endpoint.pricing?.prompt),
    completionCost: tokenPrice(endpoint.pricing?.completion),
    quantization: textOf(endpoint.quantization),
  }
}

function getModelTool(get) {
  return defineTool({
    name: 'openrouter_get_model',
    description:
      'Get one OpenRouter model\'s full details: description, context length, architecture, price per million '
      + 'tokens, top provider, and the first 20 endpoints that serve it with provider, status, price, and '
      + 'quantization. Fails when the id does not exist.',
    parameters: MODEL_ID_PARAM,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          contextLength: { type: 'number' },
          architecture: { type: 'string' },
          promptCost: nullableNumber,
          completionCost: nullableNumber,
          imageCost: nullableNumber,
          topProvider: { type: 'string' },
          endpointCount: { type: 'number' },
          endpointsTruncated: { type: 'boolean' },
          endpoints: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                provider: { type: 'string' },
                status: { type: 'string' },
                contextLength: { type: 'number' },
                promptCost: nullableNumber,
                completionCost: nullableNumber,
                quantization: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines = [
          `# ${value.id} — ${value.name}`,
          value.description === '' ? '' : `> ${value.description}`,
          `- Context: ${value.contextLength} tokens; architecture: ${value.architecture === '' ? 'n/a' : value.architecture}`,
          `- Pricing: ${formatPrice(value.promptCost,'M')} prompt, ${formatPrice(value.completionCost,'M')} completion`
            + `${value.imageCost > 0 ? `, $${value.imageCost}/image` : ''}`,
          `- Top provider: ${value.topProvider === '' ? 'n/a' : value.topProvider}; `
            + `${value.endpointCount} endpoint(s)${value.endpointsTruncated ? ' (first 20 listed)' : ''}`,
          ...value.endpoints.map(endpoint =>
            `  - ${endpoint.provider} — ${endpoint.status} (context ${endpoint.contextLength}, `
            + `${formatPrice(endpoint.promptCost,'M')} prompt, ${formatPrice(endpoint.completionCost,'M')} completion`
            + `${endpoint.quantization === '' ? '' : `, ${endpoint.quantization}`})`,
          ),
        ]
        return [{ type: 'text', text: lines.filter(line => line !== '').join('\n') }]
      },
    },
    timeoutMs: REQUEST_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const { author, slug } = splitModelId(args.id)
      const modelPath = `${encodeURIComponent(author)}/${encodeURIComponent(slug)}`
      const [modelBody, endpointBody] = await Promise.all([
        get(exec, `/model/${modelPath}`),
        get(exec, `/models/${modelPath}/endpoints`),
      ])
      const data = requiredData(modelBody)
      if (typeof data.id !== 'string') throw Error('OpenRouter returned no model identifier.')
      const endpoints = endpointRows(endpointBody)
      return {
        id: textOf(data.id),
        name: textOf(data.name),
        description: truncate(textOf(data.description), DESCRIPTION_CAP),
        contextLength: toNumber(data.context_length),
        architecture: textOf(data.architecture && data.architecture.modality),
        promptCost: tokenPrice(data.pricing?.prompt),
        completionCost: tokenPrice(data.pricing?.completion),
        imageCost: amount(data.pricing?.image),
        topProvider: textOf(data.top_provider),
        endpointCount: endpoints.length,
        endpointsTruncated: endpoints.length > MODEL_ENDPOINT_PREVIEW_CAP,
        endpoints: endpoints.slice(0, MODEL_ENDPOINT_PREVIEW_CAP).map(mapEndpoint),
      }
    },
  })
}

function getModelEndpointsTool(get) {
  return defineTool({
    name: 'openrouter_get_model_endpoints',
    description:
      'List up to 100 endpoints that serve one OpenRouter model: provider, status, context length, price per '
      + 'million tokens, quantization, and supported parameters. Use this to see which providers are online and '
      + 'what each charges. Fails when the id does not exist.',
    parameters: MODEL_ID_PARAM,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          model: { type: 'string' },
          count: { type: 'number' },
          truncated: { type: 'boolean' },
          endpoints: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                provider: { type: 'string' },
                status: { type: 'string' },
                contextLength: { type: 'number' },
                promptCost: nullableNumber,
                completionCost: nullableNumber,
                quantization: { type: 'string' },
                supportedParameters: { type: 'array', items: { type: 'string' } },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.endpoints.length === 0) {
          return [{ type: 'text', text: `No endpoints found for ${value.model} — the id may not exist.` }]
        }
        const lines = [`Endpoints for ${value.model}:`]
        for (const endpoint of value.endpoints) {
          lines.push(
            `- ${endpoint.provider} — ${endpoint.status} (context ${endpoint.contextLength}, `
            + `${formatPrice(endpoint.promptCost,'M')} prompt, ${formatPrice(endpoint.completionCost,'M')} completion`
            + `${endpoint.quantization === '' ? '' : `, ${endpoint.quantization}`}`
            + `${endpoint.supportedParameters.length === 0 ? '' : `, supports: ${endpoint.supportedParameters.join(', ')}`})`,
          )
        }
        if (value.truncated) lines.push(`(truncated: only the first ${value.count} endpoints are listed)`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: REQUEST_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const { author, slug } = splitModelId(args.id)
      const body = await get(
        exec,
        `/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`,
      )
      const all = endpointRows(body)
      const endpoints = all.slice(0, ENDPOINT_LIST_CAP).map(endpoint => ({
        ...mapEndpoint(endpoint),
        supportedParameters: Array.isArray(endpoint.supported_parameters)
          ? endpoint.supported_parameters.filter(parameter => typeof parameter === 'string')
          : [],
      }))
      return { model: String(args.id).trim(), count: endpoints.length, truncated: all.length > ENDPOINT_LIST_CAP, endpoints }
    },
  })
}

export function registerResourceTools(ctx, config) {
  ctx.effect(() => {
    // One lifetime per registration. Disposal revokes every old tool closure
    // (public and protected reads) and aborts in-flight requests before the
    // registered tools are removed.
    const controller = new AbortController()
    const state = { disposed: false }
    const resolve = createCredentialResolver(ctx)
    const deps = { resolve, signal: controller.signal, disposed: () => state.disposed }
    const get = (exec, path, query, credential) => providerGet(exec, {
      provider: 'OpenRouter',
      url: API_BASE + path,
      credential,
      scope: credential === managementCredential ? 'management access' : undefined,
    }, query, deps)
    const disposers = [
      ctx.tools.register(checkCreditsTool(get)),
      ctx.tools.register(checkKeyTool(get)),
      ctx.tools.register(listKeysTool(get)),
      ctx.tools.register(listModelsTool(get, config)),
      ctx.tools.register(getModelTool(get)),
      ctx.tools.register(getModelEndpointsTool(get)),
    ]
    return () => {
      state.disposed = true
      controller.abort()
      for (const dispose of disposers) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }, 'openrouter: account tools')
}
