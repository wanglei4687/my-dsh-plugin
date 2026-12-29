import {
  AIRTABLE_OAUTH_CREDENTIAL_KEY,
  AIRTABLE_SERVER_NAME,
  DEFAULT_AIRTABLE_ENDPOINT,
  DEFAULT_AIRTABLE_ORIGIN,
  PROBE_DEFAULT_MAX_TOOL_NAMES,
  PROBE_DEFAULT_TIMEOUT_MS,
  PROBE_MAX_TIMEOUT_MS,
  PROBE_MAX_TOOL_NAMES,
  describeAirtableCapabilities,
  endpointOrigin,
} from './capabilities.js'

const DEFAULT_AIRTABLE_MCP_URL = DEFAULT_AIRTABLE_ENDPOINT
const PACKAGE_NAME = '@local/dsh-airtable'
const SERVER_NAME = AIRTABLE_SERVER_NAME
const OAUTH_CREDENTIAL_KEY = AIRTABLE_OAUTH_CREDENTIAL_KEY
export const AIRTABLE_CAPABILITIES_SERVICE = 'airtableCapabilities'

const ACCOUNT_COPY = {
  title: {
    en: 'Airtable account',
  },
  connect: {
    en: 'Connect Airtable',
  },
  activation: {
    title: {
      en: 'Connect your Airtable account',
    },
    body: {
      en: 'Authorize DeepSeek Harness in your browser to access and manage the Airtable workspaces, bases, tables, records, interfaces, forms, and automations you select.',
    },
  },
  detail: {
    disconnected: {
      en: 'Connect your Airtable account to let the agent read and operate on your Airtable bases, records, interfaces, forms, and automations.',
    },
    waitingBrowser: {
      en: 'Select the Airtable workspaces, bases, or interfaces to grant access to and confirm authorization in your browser.',
    },
    authorizing: {
      en: 'Completing Airtable OAuth authorization and dynamic client registration…',
    },
    connecting: {
      en: 'Connecting to the Airtable MCP server (https://mcp.airtable.com/mcp)…',
    },
    connected: {
      en: 'Connected to Airtable MCP. You can manage accessible bases at airtable.com/?integrations=thirdParty or click Authorize again to update base access.',
    },
    rejected: {
      en: 'Airtable rejected the saved authorization grant. Connect again to re-authorize your Airtable bases.',
    },
    scope: {
      en: 'The current Airtable grant lacks required permissions for this operation. Connect again to grant the needed scopes.',
    },
  },
  signOut: {
    title: {
      en: 'Sign out of Airtable?',
    },
    body: {
      en: 'This removes the saved Airtable OAuth grant from DeepSeek Harness and disconnects the Airtable MCP tools until you connect again.',
    },
  },
  notice: {
    connected: {
      en: 'Airtable connected',
    },
    signedOut: {
      en: 'Signed out of Airtable',
    },
  },
}

const CONNECTED_GUIDANCE = [
  '# Airtable MCP usage guidelines',
  '- **Tool namespace**: Airtable MCP tools use the `mcp__airtable__*` namespace (or load them first with `mcp__airtable__load_tools` when `toolLoading` is `on-demand`).',
  '- **Batch record creation limit**: Creating records in Airtable via MCP is limited to **10 records per request**. Split larger record insertions into batches of at most 10 records.',
  '- **Creating bases**: Before calling `create_base`, call `list_workspaces` to find the target workspace ID. Creating a base requires workspace Owner or Creator permissions (base-level creator access cannot create a new base).',
  '- **Interface-only access**: When the user has interface-only access to a base, use `list_pages_for_base`, `list_records_for_page`, and `get_record_for_page`. If an unsupported interface page layout returns no records, suggest using a record list/grid page or requesting read-only base access.',
  '- **Automations**: MCP can inspect automations, create/update draft automations, and delete inactive automations. Turning an automation on (deploying), turning off an active automation before deletion, or adding/editing Script actions must be done in the Airtable UI.',
  '- **Permissions & rate limits**: Operations respect the user\'s Airtable role (Owner/Creator/Editor for read & write; Commenter/Read-only for read) and standard Airtable API rate limits. Development bases in managed apps return 403; target installed child/production bases instead.',
].join('\n')

function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const url = typeof input.url === 'string' && input.url.trim() !== ''
    ? input.url.trim()
    : DEFAULT_AIRTABLE_MCP_URL
  const toolLoading = input.toolLoading === 'eager' ? 'eager' : 'on-demand'
  const tokenCredential = typeof input.tokenCredential === 'string' && input.tokenCredential.trim() !== ''
    ? input.tokenCredential.trim()
    : undefined
  const clientId = typeof input.clientId === 'string' && input.clientId.trim() !== ''
    ? input.clientId.trim()
    : undefined
  const scope = typeof input.scope === 'string' && input.scope.trim() !== ''
    ? input.scope.trim()
    : undefined
  return { url, toolLoading, tokenCredential, clientId, scope }
}

// DSH 0.2.3-alpha.2 keeps structuredContent in the canonical MCP value but
// projects only content. Limit this compatibility fallback to empty Airtable
// results, and never override another post-execute policy's decision.
export async function projectAirtableStructuredResult(exec, result, next) {
  const prefix = 'mcp__airtable__'
  if (!exec.name.startsWith(prefix) || result.isError) return next()

  const value = result.value
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || !Array.isArray(value.content) || value.content.length !== 0
    || !Object.hasOwn(value, 'structuredContent') || value.structuredContent === undefined) {
    return next()
  }

  const placeholder = `(${exec.name.slice(prefix.length)} returned no model-visible content)`
  const isEmptyProjection = result.content.every(block => block.type === 'text'
    && (block.text.trim() === '' || block.text === placeholder))
  if (!isEmptyProjection) return next()

  exec.signal.throwIfAborted()
  const decision = await next()
  exec.signal.throwIfAborted()
  if (decision.kind !== 'accept' || Object.hasOwn(decision, 'content')
    || Object.hasOwn(decision, 'value')) return decision

  // Replace presentation only: preserve the canonical value for programmatic
  // callers, along with downstream additionalContexts and all other decisions.
  return {
    ...decision,
    content: [{ type: 'text', text: JSON.stringify(value.structuredContent, null, 2) }],
  }
}

const APPLIED_CONTEXTS = new WeakSet()
const MAX_DIAGNOSTIC_LENGTH = 400
const REDACTION_RULES = [
  [/Authorization\s*:\s*[^\s,;]+\s+[^\s,;]+/gi, 'Authorization: [redacted]'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\bpat[A-Za-z0-9]{8,}\b/g, '[redacted-token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g, '[redacted-token]'],
  [/((?:access_token|refresh_token|id_token|api_key|apikey|password|secret|token)=)[^&\s]+/gi, '$1[redacted]'],
]

function redactDiagnostic(value, maxLength = MAX_DIAGNOSTIC_LENGTH) {
  const raw = typeof value === 'string' ? value : value instanceof Error ? value.message : String(value ?? '')
  let text = raw
  for (const [pattern, replacement] of REDACTION_RULES) text = text.replace(pattern, replacement)
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeListEntries(mcpManager) {
  try {
    const listed = mcpManager?.list?.()
    return Array.isArray(listed) ? listed : []
  } catch {
    return []
  }
}

function passiveHealth(state) {
  if (state === 'connected') return 'healthy'
  if (state === 'failed' || state === 'closed') return 'unhealthy'
  return 'unknown'
}

function sanitizeStatus(status) {
  if (!isRecord(status)) return { state: 'unknown' }
  const state = typeof status.state === 'string' ? status.state : 'unknown'
  const result = {}
  for (const key of ['toolCount', 'attempt', 'maxAttempts', 'nextRetryAtMs', 'connectedAt']) {
    if (Number.isFinite(status[key])) result[key] = status[key]
  }
  if (typeof status.reason === 'string') result.reason = redactDiagnostic(status.reason, 80)
  if (typeof status.lastError === 'string') result.lastError = redactDiagnostic(status.lastError)
  if (typeof status.result?.closeConfirmed === 'boolean') result.closeConfirmed = status.result.closeConfirmed
  if (typeof status.closeConfirmed === 'boolean') result.closeConfirmed = status.closeConfirmed
  return { state, ...result }
}

function sanitizeAuthorization(authorization) {
  if (!isRecord(authorization) || typeof authorization.phase !== 'string') return null
  return {
    phase: authorization.phase,
    ...(typeof authorization.lastError === 'string' ? { lastError: redactDiagnostic(authorization.lastError) } : {}),
  }
}

function structuredError(category, code, message, retryable, extra = {}) {
  return {
    category,
    code,
    message: redactDiagnostic(message),
    retryable: Boolean(retryable),
    ...extra,
  }
}

function errorCategoryForMessage(message) {
  if (/unauthor|forbidden|\b401\b|\b403\b|scope|credential/i.test(message)) return 'authorization'
  if (/timeout|timed out/i.test(message)) return 'timeout'
  if (/abort|cancel/i.test(message)) return 'cancelled'
  return 'unavailable'
}

function normalizeProbeBudget(options) {
  const timeoutMs = options.timeoutMs ?? PROBE_DEFAULT_TIMEOUT_MS
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { error: structuredError('validation', 'INVALID_TIMEOUT', 'timeoutMs must be a positive finite number', false) }
  }
  const maxToolNames = options.maxToolNames ?? PROBE_DEFAULT_MAX_TOOL_NAMES
  if (!Number.isSafeInteger(maxToolNames) || maxToolNames < 1) {
    return { error: structuredError('validation', 'INVALID_MAX_TOOL_NAMES', 'maxToolNames must be a positive safe integer', false) }
  }
  if (options.signal !== undefined
    && (typeof options.signal !== 'object' || typeof options.signal.aborted !== 'boolean'
      || typeof options.signal.addEventListener !== 'function')) {
    return { error: structuredError('validation', 'INVALID_SIGNAL', 'signal must be an AbortSignal', false) }
  }
  return {
    timeoutMs: Math.min(timeoutMs, PROBE_MAX_TIMEOUT_MS),
    maxToolNames: Math.min(maxToolNames, PROBE_MAX_TOOL_NAMES),
    signal: options.signal,
  }
}

async function runAirtableProbe(mcpManager, { signal: callerSignal, timeoutMs, maxToolNames }) {
  const controller = new AbortController()
  let timedOut = false
  const onCallerAbort = () => controller.abort(callerSignal.reason)
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason)
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('probe timeout'))
  }, timeoutMs)
  timer.unref?.()

  let removeRaceListener = () => {}
  try {
    const abortPromise = new Promise((_, reject) => {
      const onAbort = () => reject(Object.assign(new Error('probe aborted'), { probeAborted: true }))
      if (controller.signal.aborted) onAbort()
      else {
        controller.signal.addEventListener('abort', onAbort, { once: true })
        removeRaceListener = () => controller.signal.removeEventListener('abort', onAbort)
      }
    })
    const result = await Promise.race([
      Promise.resolve().then(() => mcpManager.probe(SERVER_NAME, {
        signal: controller.signal,
        timeoutMs,
        maxToolNames,
      })),
      abortPromise,
    ])
    if (!isRecord(result) || result.ok !== true) {
      const message = redactDiagnostic(isRecord(result) ? result.message ?? 'Airtable MCP probe failed' : 'Invalid Airtable MCP probe result')
      const stage = isRecord(result) && (result.stage === 'connect' || result.stage === 'list') ? result.stage : undefined
      const category = errorCategoryForMessage(message)
      const error = structuredError(category, category === 'timeout' ? 'PROBE_TIMEOUT' : 'PROBE_FAILED', message,
        category !== 'authorization', stage === undefined ? {} : { stage })
      return {
        probed: true,
        health: 'unhealthy',
        probe: {
          ok: false,
          health: 'unhealthy',
          ...(stage === undefined ? {} : { stage }),
          ...(typeof result?.durationMs === 'number' ? { durationMs: result.durationMs } : {}),
          ...(typeof result?.closeConfirmed === 'boolean' ? { closeConfirmed: result.closeConfirmed } : {}),
          ...(typeof result?.cleanupError === 'string' ? { cleanupError: redactDiagnostic(result.cleanupError) } : {}),
          error,
        },
        error,
      }
    }
    const rawNames = Array.isArray(result.toolNames) ? result.toolNames.filter(name => typeof name === 'string') : []
    const toolNames = rawNames.slice(0, maxToolNames)
    const closeConfirmed = result.closeConfirmed !== false
    const serverInfo = isRecord(result.serverInfo)
      && typeof result.serverInfo.name === 'string' && typeof result.serverInfo.version === 'string'
      ? { name: redactDiagnostic(result.serverInfo.name, 120), version: redactDiagnostic(result.serverInfo.version, 60) }
      : undefined
    return {
      probed: true,
      health: closeConfirmed ? 'healthy' : 'unknown',
      probe: {
        ok: true,
        health: closeConfirmed ? 'healthy' : 'unknown',
        toolNames,
        truncated: Boolean(result.truncated) || rawNames.length > maxToolNames,
        ...(typeof result.durationMs === 'number' ? { durationMs: result.durationMs } : {}),
        ...(serverInfo === undefined ? {} : { serverInfo }),
        ...(typeof result.closeConfirmed === 'boolean' ? { closeConfirmed } : {}),
        ...(typeof result.cleanupError === 'string' ? { cleanupError: redactDiagnostic(result.cleanupError) } : {}),
      },
      error: null,
    }
  } catch (caught) {
    const cancelled = !timedOut && (callerSignal?.aborted === true || controller.signal.aborted || caught?.name === 'AbortError')
    const isAbort = timedOut || cancelled || caught?.probeAborted === true
    const error = isAbort
      ? structuredError(
          cancelled ? 'cancelled' : 'timeout',
          cancelled ? 'PROBE_CANCELLED' : 'PROBE_TIMEOUT',
          cancelled ? 'Airtable MCP probe was cancelled' : `Airtable MCP probe timed out after ${timeoutMs} ms`,
          true,
        )
      : structuredError('unavailable', 'PROBE_ERROR', caught instanceof Error ? caught.message : String(caught), true)
    return {
      probed: true,
      health: 'unknown',
      probe: { ok: false, health: 'unknown', toolNames: [], error },
      error,
    }
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
    removeRaceListener()
  }
}

export function createAirtableCapabilitiesService({ mcpManager, config, isPluginOwned = () => false }) {
  const ownedConfig = normalizeConfig(config)

  function describe() {
    const owned = isPluginOwned() === true
    return Object.freeze({
      ...describeAirtableCapabilities(owned ? ownedConfig : {}),
      ownership: owned ? 'plugin' : 'host',
      configurationSource: owned ? 'plugin' : 'catalog-default',
    })
  }

  async function status(rawOptions = {}) {
    const options = isRecord(rawOptions) ? rawOptions : {}
    const entry = safeListEntries(mcpManager).find(item => item?.name === SERVER_NAME)
    const configured = entry?.configured !== undefined ? entry.configured === true : entry !== undefined
    const pluginOwned = isPluginOwned() === true
    const ownership = pluginOwned ? 'plugin' : configured ? 'host' : 'none'
    const statusView = sanitizeStatus(entry?.status)
    const authorization = sanitizeAuthorization(entry?.authorization)

    let viewConfig = ownedConfig
    let toolLoading = ownedConfig.toolLoading
    let auth
    if (pluginOwned) {
      auth = ownedConfig.tokenCredential === undefined
        ? { mode: 'oauth', credentialKey: OAUTH_CREDENTIAL_KEY }
        : { mode: 'tokenCredential', credentialName: ownedConfig.tokenCredential }
    } else {
      const hostConfig = isRecord(entry?.config) ? entry.config : {}
      viewConfig = { ...ownedConfig, url: typeof hostConfig.url === 'string' ? hostConfig.url : ownedConfig.url }
      toolLoading = hostConfig.toolLoading === 'eager' || hostConfig.toolLoading === 'on-demand'
        ? hostConfig.toolLoading
        : 'unknown'
      if (isRecord(hostConfig.oauth)) {
        auth = {
          mode: 'oauth',
          ...(typeof hostConfig.oauth.credentialKey === 'string' ? { credentialKey: hostConfig.oauth.credentialKey } : {}),
        }
      } else if (typeof hostConfig.tokenCredential === 'string' && hostConfig.tokenCredential !== '') {
        auth = { mode: 'tokenCredential', credentialName: hostConfig.tokenCredential }
      } else {
        auth = { mode: 'unknown' }
      }
    }

    const base = {
      schema: 'airtable-capabilities-status/v1',
      server: SERVER_NAME,
      namespace: 'airtable',
      ownership,
      configured,
      present: entry !== undefined,
      endpointOrigin: endpointOrigin(viewConfig.url),
      toolLoading,
      auth,
      state: statusView.state,
      health: passiveHealth(statusView.state),
      status: statusView,
      authorization,
      probed: false,
      probe: null,
      error: null,
    }

    if (options.probe !== true) return base

    const budget = normalizeProbeBudget(options)
    if (budget.error !== undefined) return { ...base, health: 'unknown', error: budget.error }
    if (budget.signal?.aborted) {
      const error = structuredError('cancelled', 'PROBE_CANCELLED', 'Airtable MCP probe was cancelled before it started', true)
      return { ...base, health: 'unknown', error }
    }
    if (entry === undefined || !configured) {
      const error = structuredError('dependency', 'SERVER_NOT_CONFIGURED', 'Airtable MCP server is not configured', false)
      return { ...base, health: 'unknown', error }
    }
    if (typeof mcpManager?.probe !== 'function') {
      const error = structuredError('capability', 'PROBE_UNSUPPORTED', 'mcpManager.probe is unavailable', false)
      return { ...base, health: 'unknown', error }
    }

    const outcome = await runAirtableProbe(mcpManager, budget)
    return {
      ...base,
      health: outcome.health,
      probed: outcome.probed,
      probe: outcome.probe,
      error: outcome.error,
    }
  }

  return Object.freeze({ describe, status })
}

export const name = 'airtable'
export const inject = ['mcpManager', 'systemPrompt', 'tools']

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  if (APPLIED_CONTEXTS.has(ctx)) return
  APPLIED_CONTEXTS.add(ctx)

  // A host-owned namespace may point at a different endpoint. Leave its
  // registration, credentials, result projection and prompt guidance to its
  // owner, while still exposing the read-only capability catalog and status.
  const hostOwned = safeListEntries(ctx.mcpManager).some(s => s?.name === SERVER_NAME && s.configured === true)
  let pluginRegistered = false

  if (typeof ctx.provide === 'function' && typeof ctx.effect === 'function') {
    const service = createAirtableCapabilitiesService({
      mcpManager: ctx.mcpManager,
      config,
      isPluginOwned: () => pluginRegistered,
    })
    ctx.effect(() => {
      try {
        return ctx.provide(AIRTABLE_CAPABILITIES_SERVICE, service)
      } catch {
        return undefined
      }
    }, 'airtable: capabilities service')
  }

  if (hostOwned) return
  ctx.on('tools/post-execute', projectAirtableStructuredResult)

  const serverEntry = config.tokenCredential !== undefined
    ? {
        transport: 'streamable-http',
        url: config.url,
        toolLoading: config.toolLoading,
        headers: {
          Authorization: `Bearer \${credential:${config.tokenCredential}}`,
        },
      }
    : {
        transport: 'streamable-http',
        url: config.url,
        toolLoading: config.toolLoading,
        oauth: {
          credentialKey: OAUTH_CREDENTIAL_KEY,
          ...(config.clientId === undefined ? {} : { clientId: config.clientId }),
          ...(config.scope === undefined ? {} : { scope: config.scope }),
        },
      }

  ctx.effect(() => {
    let dispose
    try {
      dispose = ctx.mcpManager.register(SERVER_NAME, serverEntry)
    } catch (error) {
      pluginRegistered = false
      throw error
    }
    pluginRegistered = true
    return () => {
      pluginRegistered = false
      if (typeof dispose === 'function') return dispose()
    }
  }, 'airtable: mcp server')

  if (config.tokenCredential === undefined) {
    ctx.inject(['mcpAccounts'], (scope) => {
      scope.effect(
        () => scope.mcpAccounts.register({
          server: SERVER_NAME,
          packageName: PACKAGE_NAME,
          copy: ACCOUNT_COPY,
        }),
        'airtable: Plugins page account',
      )
    })
  }

  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'airtable:guidance',
      order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
      interpolate: false,
      text: () => {
        const entry = ctx.mcpManager.list().find(item => item.name === SERVER_NAME)
        if (entry === undefined) return ''
        const state = entry.status.state
        if (state === 'waiting-authorization') {
          return [
            '# Airtable MCP status',
            'The Airtable MCP plugin (`@local/dsh-airtable`) is installed, but the Airtable account is not authorized yet.',
            'When the user asks to read or operate on Airtable data, ask them to open **Plugins** → **Airtable MCP** and click **Connect Airtable** to complete OAuth authorization in their browser (or configure `tokenCredential` with an Airtable Personal Access Token).',
          ].join('\n')
        }
        if (state === 'waiting-credentials') {
          return [
            '# Airtable MCP status',
            `The Airtable MCP plugin is waiting for the Personal Access Token credential \`${config.tokenCredential ?? 'AIRTABLE_PAT'}\`.`,
            'Ask the user to set that credential in their DSH environment or switch to OAuth authorization on the **Plugins** page.',
          ].join('\n')
        }
        if (state === 'connected') {
          return CONNECTED_GUIDANCE
        }
        return ''
      },
    }),
    'airtable: system prompt guidance',
  )
}
