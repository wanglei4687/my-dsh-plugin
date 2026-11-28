import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'

const API_BASE = 'https://openrouter.ai/api/v1'
const REQUEST_TIMEOUT_MS = 30_000
const API_KEY_REF = credentialRef('OPENROUTER_API_KEY')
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
  const slash = id.indexOf('/')
  if (slash <= 0 || slash === id.length - 1) {
    throw new ToolArgsError(['id must be "author/slug", e.g. "openai/gpt-4o-mini"'])
  }
  return { author: id.slice(0, slash), slug: id.slice(slash + 1) }
}

async function openrouterGet(ctx, exec, path, query = {}) {
  const apiKey = await resolveCredentialRef(ctx, API_KEY_REF)
  if (apiKey === undefined) {
    throw new Error(
      'No OpenRouter API key is configured. Set the OPENROUTER_API_KEY credential in Settings → Credentials, '
      + 'or export it in the environment — the same key used for the OpenRouter LLM provider.',
    )
  }
  const url = new URL(API_BASE + path)
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string' && value !== '') url.searchParams.set(key, value)
  }
  let response
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.any([exec.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    })
  } catch (error) {
    throw new Error(`OpenRouter API request failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  let body
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  if (response.status === 401) {
    throw new Error(
      'The configured OpenRouter API key was rejected (401). It is invalid or revoked — '
      + 'update the OPENROUTER_API_KEY credential in Settings → Credentials.',
    )
  }
  if (!response.ok) {
    const message = body && body.error && typeof body.error.message === 'string'
      ? body.error.message
      : `HTTP ${response.status}`
    throw new Error(`OpenRouter API error: ${message}`)
  }
  return body
}

function checkCreditsTool(ctx) {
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
      const body = await openrouterGet(ctx, exec, '/credits')
      const data = body && typeof body === 'object' ? body.data : undefined
      const totalCredits = toNumber(data && data.total_credits)
      const totalUsage = toNumber(data && data.total_usage)
      return { totalCredits, totalUsage, remaining: totalCredits - totalUsage }
    },
  })
}

function checkKeyTool(ctx) {
  return defineTool({
    name: 'openrouter_check_key',
    description:
      'Check the configured OpenRouter API key: label, usage, optional spend limit with the remaining amount, '
      + 'and whether it is a disabled or free-tier key. Use this to verify the key works and to see how close '
      + 'it is to its limit.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: { type: 'string' },
          usage: { type: 'number' },
          limit: { oneOf: [{ type: 'number' }, { type: 'null' }] },
          limitRemaining: { oneOf: [{ type: 'number' }, { type: 'null' }] },
          isFreeTier: { type: 'boolean' },
          disabled: { type: 'boolean' },
        },
      },
      render: (_args, value) => {
        const lines = [
          `OpenRouter API key: ${value.label === '' ? 'unnamed' : value.label}`,
          value.disabled
            ? '- Status: DISABLED — the key cannot be used until you re-enable it at openrouter.ai/settings/keys.'
            : '- Status: active',
          `- Usage: $${value.usage.toFixed(4)}${
            value.limit === null
              ? ' (no limit)'
              : ` of $${value.limit.toFixed(4)} ($${value.limitRemaining.toFixed(4)} remaining)`
          }`,
        ]
        if (value.isFreeTier) lines.push('- Free tier: $1 per day limit on model requests, and some models are unavailable.')
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: REQUEST_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const body = await openrouterGet(ctx, exec, '/key')
      const data = body && typeof body === 'object' ? body.data : undefined
      const limit = data && data.limit !== null && data.limit !== undefined ? toNumber(data.limit) : null
      const limitRemaining = data && data.limit_remaining !== null && data.limit_remaining !== undefined
        ? toNumber(data.limit_remaining)
        : null
      return {
        label: textOf(data && data.label),
        usage: toNumber(data && data.usage),
        limit,
        limitRemaining,
        isFreeTier: Boolean(data && data.is_free_tier),
        disabled: Boolean(data && data.disabled),
      }
    },
  })
}

function listModelsTool(ctx, config) {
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
                promptCost: { type: 'number' },
                completionCost: { type: 'number' },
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
          + `$${model.promptCost}/M prompt, $${model.completionCost}/M completion, `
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
      const body = await openrouterGet(ctx, exec, '/models', {
        endpoint: args.endpoint,
        supported_parameters: args.supportedParameters,
      })
      const all = body && Array.isArray(body.data) ? body.data : []
      const needle = typeof args.query === 'string' && args.query.trim() !== ''
        ? args.query.trim().toLowerCase()
        : undefined
      const matched = all
        .filter(model => {
          if (needle === undefined) return true
          const id = textOf(model.id).toLowerCase()
          const name = textOf(model.name).toLowerCase()
          return id.includes(needle) || name.includes(needle)
        })
        .map(model => ({
          id: textOf(model.id),
          name: textOf(model.name),
          contextLength: toNumber(model.context_length),
          promptCost: toNumber(model.pricing && model.pricing.prompt),
          completionCost: toNumber(model.pricing && model.pricing.completion),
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
    status: textOf(endpoint.status) || 'unknown',
    contextLength: toNumber(endpoint.context_length),
    promptCost: toNumber(endpoint.pricing && endpoint.pricing.prompt),
    completionCost: toNumber(endpoint.pricing && endpoint.pricing.completion),
    quantization: textOf(endpoint.quantization),
  }
}

function getModelTool(ctx) {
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
          promptCost: { type: 'number' },
          completionCost: { type: 'number' },
          imageCost: { type: 'number' },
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
                promptCost: { type: 'number' },
                completionCost: { type: 'number' },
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
          `- Pricing: $${value.promptCost}/M prompt, $${value.completionCost}/M completion`
            + `${value.imageCost > 0 ? `, $${value.imageCost}/image` : ''}`,
          `- Top provider: ${value.topProvider === '' ? 'n/a' : value.topProvider}; `
            + `${value.endpointCount} endpoint(s)${value.endpointsTruncated ? ' (first 20 listed)' : ''}`,
          ...value.endpoints.map(endpoint =>
            `  - ${endpoint.provider} — ${endpoint.status} (context ${endpoint.contextLength}, `
            + `$${endpoint.promptCost}/M prompt, $${endpoint.completionCost}/M completion`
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
      const body = await openrouterGet(
        ctx,
        exec,
        `/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}`,
      )
      const data = body && typeof body === 'object' ? body.data : undefined
      if (data === undefined || typeof data !== 'object') {
        throw new Error('OpenRouter returned no data for this model — the id may not exist.')
      }
      const endpoints = Array.isArray(data.endpoints) ? data.endpoints : []
      return {
        id: textOf(data.id),
        name: textOf(data.name),
        description: truncate(textOf(data.description), DESCRIPTION_CAP),
        contextLength: toNumber(data.context_length),
        architecture: textOf(data.architecture && data.architecture.modality),
        promptCost: toNumber(data.pricing && data.pricing.prompt),
        completionCost: toNumber(data.pricing && data.pricing.completion),
        imageCost: toNumber(data.pricing && data.pricing.image),
        topProvider: textOf(data.top_provider),
        endpointCount: endpoints.length,
        endpointsTruncated: endpoints.length > MODEL_ENDPOINT_PREVIEW_CAP,
        endpoints: endpoints.slice(0, MODEL_ENDPOINT_PREVIEW_CAP).map(mapEndpoint),
      }
    },
  })
}

function getModelEndpointsTool(ctx) {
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
                promptCost: { type: 'number' },
                completionCost: { type: 'number' },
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
            + `$${endpoint.promptCost}/M prompt, $${endpoint.completionCost}/M completion`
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
      const body = await openrouterGet(
        ctx,
        exec,
        `/models/${encodeURIComponent(author)}/${encodeURIComponent(slug)}/endpoints`,
      )
      const all = body && Array.isArray(body.data) ? body.data : []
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
    const disposers = [
      ctx.tools.register(checkCreditsTool(ctx)),
      ctx.tools.register(checkKeyTool(ctx)),
      ctx.tools.register(listModelsTool(ctx, config)),
      ctx.tools.register(getModelTool(ctx)),
      ctx.tools.register(getModelEndpointsTool(ctx)),
    ]
    return () => {
      for (const dispose of disposers) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }, 'openrouter: account tools')
}
