import { REQUEST_TIMEOUT_MS } from './provider-transport.js'

const OPENROUTER = { provider: 'OpenRouter', origin: 'https://openrouter.ai' }
const DEEPSEEK = { provider: 'DeepSeek', origin: 'https://api.deepseek.com' }
const KIMI = { provider: 'Kimi Admin', origin: 'https://api.moonshot.ai' }
const MANAGEMENT_REF = 'OPENROUTER_MANAGEMENT_KEY'
const INFERENCE_REF = 'OPENROUTER_API_KEY'
const DEEPSEEK_REF = 'DEEPSEEK_API_KEY'
const KIMI_REF = 'MOONSHOT_ADMIN_KEY'

const MODELS_CAP_LIMITS = {
  modelsCapFromConfig: 'modelsCap', defaultModelsCap: 100, minModelsCap: 1, maxModelsCap: 500,
}

const STATIC_TOOLS = Object.freeze([
  {
    ...OPENROUTER, name: 'openrouter_check_credits', method: 'GET', path: '/api/v1/credits',
    readOnly: true, credentialRef: MANAGEMENT_REF, credentialRefs: [MANAGEMENT_REF], scope: 'management access',
    timeoutMs: REQUEST_TIMEOUT_MS, limits: null, modelCapabilityFields: null, configFlag: 'tools',
  },
  {
    ...OPENROUTER, name: 'openrouter_check_key', method: 'GET', path: '/api/v1/key',
    readOnly: true, credentialRef: MANAGEMENT_REF, credentialRefs: [MANAGEMENT_REF, INFERENCE_REF],
    scope: 'management access', timeoutMs: REQUEST_TIMEOUT_MS, limits: null, modelCapabilityFields: null,
    configFlag: 'tools',
  },
  {
    ...OPENROUTER, name: 'openrouter_list_keys', method: 'GET', path: '/api/v1/keys',
    readOnly: true, credentialRef: MANAGEMENT_REF, credentialRefs: [MANAGEMENT_REF], scope: 'management access',
    timeoutMs: REQUEST_TIMEOUT_MS, limits: { maxKeys: 50 }, modelCapabilityFields: null, configFlag: 'tools',
  },
  {
    ...OPENROUTER, name: 'openrouter_list_models', method: 'GET', path: '/api/v1/models',
    readOnly: true, credentialRef: null, credentialRefs: [], scope: null,
    timeoutMs: REQUEST_TIMEOUT_MS, limits: { ...MODELS_CAP_LIMITS },
    modelCapabilityFields: ['contextLength', 'supportedParameters', 'promptCost', 'completionCost'],
    configFlag: 'tools',
  },
  {
    ...OPENROUTER, name: 'openrouter_get_model', method: 'GET', path: '/api/v1/model/{author}/{slug}',
    readOnly: true, credentialRef: null, credentialRefs: [], scope: null, timeoutMs: REQUEST_TIMEOUT_MS,
    limits: { maxEndpoints: 20, descriptionMaxChars: 400 },
    modelCapabilityFields: ['contextLength', 'architecture', 'promptCost', 'completionCost', 'imageCost'],
    configFlag: 'tools',
  },
  {
    ...OPENROUTER, name: 'openrouter_get_model_endpoints', method: 'GET',
    path: '/api/v1/models/{author}/{slug}/endpoints',
    readOnly: true, credentialRef: null, credentialRefs: [], scope: null, timeoutMs: REQUEST_TIMEOUT_MS,
    limits: { maxEndpoints: 100 },
    modelCapabilityFields: ['contextLength', 'supportedParameters', 'quantization', 'promptCost', 'completionCost'],
    configFlag: 'tools',
  },
  {
    ...DEEPSEEK, name: 'deepseek_list_models', method: 'GET', path: '/models',
    readOnly: true, credentialRef: DEEPSEEK_REF, credentialRefs: [DEEPSEEK_REF], scope: null,
    timeoutMs: REQUEST_TIMEOUT_MS, limits: { ...MODELS_CAP_LIMITS },
    modelCapabilityFields: [
      'context_window', 'max_output_tokens', 'input_modalities', 'output_modalities', 'effort', 'api_capabilities',
    ],
    configFlag: 'deepseek',
  },
  {
    ...DEEPSEEK, name: 'deepseek_check_balance', method: 'GET', path: '/user/balance',
    readOnly: true, credentialRef: DEEPSEEK_REF, credentialRefs: [DEEPSEEK_REF], scope: null,
    timeoutMs: REQUEST_TIMEOUT_MS, limits: null, modelCapabilityFields: null, configFlag: 'deepseek',
  },
  {
    ...KIMI, name: 'kimi_admin_get_organization', method: 'GET', path: '/v1/admin/organizations',
    readOnly: true, credentialRef: KIMI_REF, credentialRefs: [KIMI_REF], scope: 'org:read',
    timeoutMs: REQUEST_TIMEOUT_MS, limits: null, modelCapabilityFields: null, configFlag: 'kimiAdmin',
  },
  {
    ...KIMI, name: 'kimi_admin_check_balance', method: 'GET', path: '/v1/admin/organizations/account',
    readOnly: true, credentialRef: KIMI_REF, credentialRefs: [KIMI_REF], scope: 'billing:read',
    timeoutMs: REQUEST_TIMEOUT_MS, limits: null, modelCapabilityFields: null, configFlag: 'kimiAdmin',
  },
  {
    ...KIMI, name: 'kimi_admin_list_daily_bills', method: 'GET', path: '/v1/admin/organizations/billings/daily_bills',
    readOnly: true, credentialRef: KIMI_REF, credentialRefs: [KIMI_REF], scope: 'billing:read',
    timeoutMs: REQUEST_TIMEOUT_MS,
    limits: { minPageSize: 1, maxPageSize: 100, defaultPageSize: 50, maxWindowDays: 365 },
    modelCapabilityFields: null, configFlag: 'kimiAdmin',
  },
  {
    ...KIMI, name: 'kimi_admin_get_usage', method: 'GET', path: '/v1/admin/organizations/usage/completions',
    readOnly: true, credentialRef: KIMI_REF, credentialRefs: [KIMI_REF], scope: 'billing:read',
    timeoutMs: REQUEST_TIMEOUT_MS,
    limits: { minPageSize: 1, maxPageSize: 100, defaultPageSize: 50, maxWindowDaysByGranularity: { '1m': 1, '1h': 31, '1d': 93 } },
    modelCapabilityFields: null, configFlag: 'kimiAdmin',
  },
])

const PROBE_UNAVAILABLE_REASON = 'Explicit network probe is unavailable in this capability catalog version; no request was sent.'
const DEFAULT_AVAILABILITY_REASON = 'Configuration and credential-store mount checked only; credential values and network were not checked.'
const PROBE_INFO = Object.freeze({
  supported: false, available: false, status: 'unavailable', reason: PROBE_UNAVAILABLE_REASON,
})

export function normalizeCapabilityConfig(config) {
  const input = config && typeof config === 'object' ? config : {}
  return {
    tools: input.tools !== false,
    modelsCap: Number.isInteger(input.modelsCap) && input.modelsCap >= 1 && input.modelsCap <= 500
      ? input.modelsCap : 100,
    deepseek: input.deepseek !== false,
    kimiAdmin: input.kimiAdmin !== false,
  }
}

export function checkToolConfig(tool, config) {
  const normalized = normalizeCapabilityConfig(config)
  const providerEnabled = tool.configFlag === 'tools' ? normalized.tools : normalized[tool.configFlag] !== false
  const enabled = normalized.tools && providerEnabled
  const reason = enabled ? null
    : !normalized.tools ? 'Native tools are disabled by config (tools=false).'
    : `Provider tools are disabled by config (${tool.configFlag}=false).`
  return { enabled, toolsEnabled: normalized.tools, providerEnabled, modelsCap: normalized.modelsCap, reason }
}

function describeTool(tool, config) {
  return {
    name: tool.name,
    provider: tool.provider,
    origin: tool.origin,
    method: tool.method,
    path: tool.path,
    readOnly: tool.readOnly,
    credentialRef: tool.credentialRef,
    credentialRefs: [...tool.credentialRefs],
    scope: tool.scope,
    timeoutMs: tool.timeoutMs,
    limits: tool.limits && Object.fromEntries(Object.entries(tool.limits).map(([key, value]) => [
      key, value && typeof value === 'object' ? { ...value } : value,
    ])),
    modelCapabilityFields: tool.modelCapabilityFields ? [...tool.modelCapabilityFields] : null,
    contextLengthMissing: 'null',
    configFlag: tool.configFlag,
    configCheck: checkToolConfig(tool, config),
  }
}

function matchesProvider(tool, provider) {
  if (provider === undefined || provider === null) return true
  const needle = String(provider).toLowerCase()
  return tool.provider.toLowerCase() === needle || tool.name.split('_')[0] === needle
}

export function listCapabilities(config = {}, filter = {}) {
  return STATIC_TOOLS
    .filter(tool => matchesProvider(tool, filter.provider))
    .map(tool => describeTool(tool, config))
    .filter(tool => filter.enabledOnly !== true || tool.configCheck.enabled)
}

export function inspectCapability(name, config = {}) {
  const tool = STATIC_TOOLS.find(entry => entry.name === name)
  return tool ? describeTool(tool, config) : null
}

export function createCapabilitiesService({ getConfig, isCredentialStoreMounted } = {}) {
  const readConfig = () => normalizeCapabilityConfig(typeof getConfig === 'function' ? getConfig() : undefined)
  const credentialStoreMounted = () => {
    if (typeof isCredentialStoreMounted !== 'function') return false
    try { return isCredentialStoreMounted() === true } catch { return false }
  }

  return Object.freeze({
    list(options = {}) {
      const filter = options && typeof options === 'object' ? options : {}
      return listCapabilities(readConfig(), filter)
    },
    inspect(name) {
      return inspectCapability(name, readConfig())
    },
    availability(options = {}) {
      const query = typeof options === 'string' ? { name: options } : (options && typeof options === 'object' ? options : {})
      const config = readConfig()
      const mounted = credentialStoreMounted()
      const probeRequested = query.probe === true
      const probe = { ...PROBE_INFO, requested: probeRequested }
      const tools = listCapabilities(config, { provider: query.provider })
        .filter(tool => query.name === undefined || tool.name === query.name)
        .map(tool => ({
          name: tool.name,
          provider: tool.provider,
          credentialRef: tool.credentialRef,
          credentialRefs: [...tool.credentialRefs],
          enabled: tool.configCheck.enabled,
          available: tool.configCheck.enabled ? null : false,
          status: tool.configCheck.enabled ? 'unknown' : 'disabled',
          reason: tool.configCheck.enabled ? DEFAULT_AVAILABILITY_REASON : tool.configCheck.reason,
          networkChecked: false,
          credentialValueChecked: false,
          credentialStoreMounted: mounted,
          credentialConfigured: 'unknown',
          timeoutMs: tool.timeoutMs,
          probe: { ...probe },
        }))
      return {
        toolsEnabled: config.tools,
        credentialStoreMounted: mounted,
        networkChecked: false,
        credentialValueChecked: false,
        probeSupported: false,
        probe,
        tools,
      }
    },
  })
}
