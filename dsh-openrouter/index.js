import { registerResourceTools } from './tools.js'

const OPENROUTER_MCP_URL = 'https://mcp.openrouter.ai/mcp'
const PACKAGE_NAME = '@local/dsh-openrouter'
const SERVER_NAME = 'openrouter'
const OAUTH_CREDENTIAL_KEY = 'mcp-client/openrouter'

const ACCOUNT_COPY = {
  title: {
    en: 'OpenRouter account',
  },
  connect: {
    en: 'Connect OpenRouter',
  },
  activation: {
    title: {
      en: 'Connect your OpenRouter account',
    },
    body: {
      en: 'Authorize DeepSeek Harness in your browser to pull live OpenRouter data (models, prices, credits, rankings, docs) and send test messages. OpenRouter issues a dedicated MCP key for this connection with a 7-day expiry and a $10 default spend cap.',
    },
  },
  detail: {
    disconnected: {
      en: 'Connect your OpenRouter account to let the agent look up live models, prices, credits, benchmarks, rankings, and docs, and send test messages or generate images through OpenRouter.',
    },
    waitingBrowser: {
      en: 'Approve the connection on the OpenRouter consent page in your browser. A dedicated MCP key with a 7-day expiry and a $10 default spend cap is created for this connection.',
    },
    authorizing: {
      en: 'Completing OpenRouter OAuth authorization and dynamic client registration…',
    },
    connecting: {
      en: 'Connecting to the OpenRouter MCP server (https://mcp.openrouter.ai/mcp)…',
    },
    connected: {
      en: 'Connected to OpenRouter MCP. You can manage or revoke the dedicated MCP key at openrouter.ai/settings/keys, or click Connect again to renew it.',
    },
    rejected: {
      en: 'OpenRouter rejected the saved authorization grant. Connect again to re-authorize.',
    },
    scope: {
      en: 'The current OpenRouter grant lacks required permissions for this operation. Connect again to grant the needed scopes.',
    },
  },
  signOut: {
    title: {
      en: 'Sign out of OpenRouter?',
    },
    body: {
      en: 'This removes the saved OpenRouter OAuth grant from DeepSeek Harness and disconnects the OpenRouter MCP tools until you connect again.',
    },
  },
  notice: {
    connected: {
      en: 'OpenRouter connected',
    },
    signedOut: {
      en: 'Signed out of OpenRouter',
    },
  },
}

const CONNECTED_GUIDANCE = [
  '# OpenRouter MCP usage guidelines',
  '- **Tool namespace**: OpenRouter MCP tools use the `mcp__openrouter__*` namespace (or load them first with `mcp__openrouter__load_tools` when `toolLoading` is `on-demand`).',
  '- **Billable calls**: `send-message` and `generate-image` make billable inference calls, and `send-feedback` writes feedback on the user\'s own generations. Confirm with the user before spending credits, and check `get-credits` for the remaining balance.',
  '- **Model recommendations**: For any "which model should I use" question, defer to the live `list-benchmarks`, `list-daily-model-rankings`, and `list-models` tools instead of naming a model from memory.',
  '- **Model details**: Use `get-model` for one model\'s full details and `list-model-endpoints` to see which providers serve it with price, latency, and throughput.',
  '- **Model slugs**: `send-message` understands slug suffixes: `:online` for web search, `:nitro` for speed, `:floor` for the lowest price, and `:free` for a free endpoint. Every reply includes the call\'s generation id, which you can pass to `get-generation` to see exactly what it cost and which provider served it.',
  '- **Docs**: Use `search-docs` to answer "how do I…" questions about OpenRouter instead of guessing from memory.',
  '- **Key lifetime**: The OpenRouter MCP key expires within 7 days (or the account\'s maximum API key lifetime, whichever is shorter) and starts with a $10 spend cap. If tool calls fail with an auth error, ask the user to reconnect on the **Plugins** page.',
].join('\n')

const NATIVE_TOOLS_GUIDANCE = '- **Native account tools**: `openrouter_check_credits`, `openrouter_check_key`, `openrouter_list_models`, `openrouter_get_model`, and `openrouter_get_model_endpoints` read account resources through the OpenRouter API key and work even without the MCP connection.'

function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const url = typeof input.url === 'string' && input.url.trim() !== ''
    ? input.url.trim()
    : OPENROUTER_MCP_URL
  const toolLoading = input.toolLoading === 'eager' ? 'eager' : 'on-demand'
  const clientId = typeof input.clientId === 'string' && input.clientId.trim() !== ''
    ? input.clientId.trim()
    : undefined
  const scope = typeof input.scope === 'string' && input.scope.trim() !== ''
    ? input.scope.trim()
    : undefined
  const tools = input.tools !== false
  const modelsCap = Number.isInteger(input.modelsCap) && input.modelsCap >= 1 && input.modelsCap <= 500
    ? input.modelsCap
    : 100
  return { url, toolLoading, clientId, scope, tools, modelsCap }
}

export const name = 'openrouter'
export const inject = ['mcpManager', 'systemPrompt']

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  if (config.tools) {
    ctx.inject(['tools'], (scope) => {
      registerResourceTools(scope, config)
    })
  }

  // Native read-only tools remain available with a host-owned MCP server.
  if (ctx.mcpManager.list?.().some(s => s.name === SERVER_NAME && s.configured === true)) return
  ctx.effect(() => ctx.mcpManager.register(SERVER_NAME, {
    transport: 'streamable-http',
    url: config.url,
    toolLoading: config.toolLoading,
    oauth: {
      credentialKey: OAUTH_CREDENTIAL_KEY,
      ...(config.clientId === undefined ? {} : { clientId: config.clientId }),
      ...(config.scope === undefined ? {} : { scope: config.scope }),
    },
  }), 'openrouter: mcp server')

  ctx.inject(['mcpAccounts'], (scope) => {
    scope.effect(
      () => scope.mcpAccounts.register({
        server: SERVER_NAME,
        packageName: PACKAGE_NAME,
        copy: ACCOUNT_COPY,
      }),
      'openrouter: Plugins page account',
    )
  })

  ctx.effect(
    () => ctx.systemPrompt.section({
      name: 'openrouter:guidance',
      order: ctx.systemPrompt.getSectionOrder('MCP_SERVERS'),
      interpolate: false,
      text: () => {
        const entry = ctx.mcpManager.list().find(item => item.name === SERVER_NAME)
        if (entry === undefined) return ''
        const state = entry.status.state
        if (state === 'waiting-authorization') {
          const lines = [
            '# OpenRouter MCP status',
            'The OpenRouter MCP plugin (`@local/dsh-openrouter`) is installed, but the OpenRouter account is not authorized yet.',
            'When the user asks for live OpenRouter data (models, prices, credits, rankings) or to send a test message, ask them to open **Plugins** → **OpenRouter MCP** and click **Connect OpenRouter** to complete OAuth authorization in their browser.',
          ]
          if (config.tools) {
            lines.push('While disconnected, the plugin\'s native tools (`openrouter_check_credits`, `openrouter_check_key`, `openrouter_list_models`, `openrouter_get_model`, `openrouter_get_model_endpoints`) still read account resources through the configured OpenRouter API key.')
          }
          return lines.join('\n')
        }
        if (state === 'connected') {
          return config.tools ? `${CONNECTED_GUIDANCE}\n${NATIVE_TOOLS_GUIDANCE}` : CONNECTED_GUIDANCE
        }
        return ''
      },
    }),
    'openrouter: system prompt guidance',
  )
}
