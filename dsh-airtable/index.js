const DEFAULT_AIRTABLE_MCP_URL = 'https://mcp.airtable.com/mcp'
const PACKAGE_NAME = '@local/dsh-airtable'
const SERVER_NAME = 'airtable'
const OAUTH_CREDENTIAL_KEY = 'mcp-client/airtable'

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

export const name = 'airtable'
export const inject = ['mcpManager', 'systemPrompt', 'tools']

export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)

  // A host-owned namespace may point at a different endpoint. Leave its
  // credentials, result projection and prompt guidance to its owner.
  if (ctx.mcpManager.list?.().some(s => s.name === SERVER_NAME && s.configured === true)) return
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

  ctx.effect(() => ctx.mcpManager.register(SERVER_NAME, serverEntry), 'airtable: mcp server')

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
