export const AIRTABLE_SERVER_NAME = 'airtable'
export const AIRTABLE_NAMESPACE = 'airtable'
export const AIRTABLE_TOOL_PREFIX = 'mcp__airtable__'
export const DEFAULT_AIRTABLE_ENDPOINT = 'https://mcp.airtable.com/mcp'
export const DEFAULT_AIRTABLE_ORIGIN = 'https://mcp.airtable.com'
export const AIRTABLE_OAUTH_CREDENTIAL_KEY = 'mcp-client/airtable'
export const BATCH_CREATE_RECORD_LIMIT = 10

export const PROBE_DEFAULT_TIMEOUT_MS = 10_000
export const PROBE_MAX_TIMEOUT_MS = 30_000
export const PROBE_DEFAULT_MAX_TOOL_NAMES = 64
export const PROBE_MAX_TOOL_NAMES = 128

export const AIRTABLE_READ_ONLY_SCOPES = Object.freeze([
  'data.records:read',
  'schema.bases:read',
  'user.email:read',
  'data.recordComments:read',
  'workspacesAndBases:read',
])

export const AIRTABLE_READ_WRITE_SCOPES = Object.freeze([
  'data.records:read',
  'data.records:write',
  'schema.bases:read',
  'schema.bases:write',
  'data.recordComments:read',
  'data.recordComments:write',
  'workspacesAndBases:read',
])

const SCOPE_HINTS = Object.freeze({
  readOnly: AIRTABLE_READ_ONLY_SCOPES,
  readWrite: AIRTABLE_READ_WRITE_SCOPES,
  oauth: 'OAuth grants scopes selected during browser consent; request read-only scopes for read-only use, or read-write scopes for schema, record, interface, and draft automation writes. The scope config option only applies to OAuth.',
  pat: 'Personal Access Token scopes are fixed when the token is created in Airtable; the OAuth scope config option cannot add scopes to a PAT. Use a PAT restricted to the listed read-only scopes for read-only access.',
  baseAccess: 'Effective access also depends on the user role (Owner/Creator/Editor for write, Commenter/Read-only for read), granted bases or interfaces, and Airtable API rate limits.',
})

const FAMILY_DEFINITIONS = Object.freeze({
  bases: {
    id: 'bases',
    description: 'Discover workspaces and bases, search bases, create bases, and inspect base permission sets.',
    sensitivity: { read: 'internal', write: 'confidential' },
    tools: {
      read: ['list_workspaces', 'list_bases', 'search_bases', 'list_permission_sets'],
      write: ['create_base'],
    },
  },
  tables: {
    id: 'tables',
    description: 'Inspect table schemas and views; create, rename, or delete tables and create or update fields.',
    sensitivity: { read: 'internal', write: 'confidential' },
    tools: {
      read: ['list_tables_for_base', 'get_table_schema', 'list_views_for_table'],
      write: ['create_table', 'update_table', 'delete_table', 'create_field', 'update_field'],
    },
  },
  records: {
    id: 'records',
    description: 'Search, list, create, update, revert, or delete records, and render interactive record views.',
    sensitivity: { read: 'confidential', write: 'confidential' },
    tools: {
      read: ['list_records_for_table', 'search_records', 'search_candidate_linked_records', 'display_records_for_table'],
      write: ['create_records_for_table', 'update_records_for_table', 'delete_records_for_table', 'revert_action'],
    },
    limits: { maxBatchCreateRecords: BATCH_CREATE_RECORD_LIMIT },
  },
  interfaces: {
    id: 'interfaces',
    description: 'Read interfaces and interface-page records (including interface-only access), and build or edit pages, elements, and custom elements.',
    sensitivity: { read: 'confidential', write: 'confidential' },
    tools: {
      read: [
        'list_pages_for_base',
        'list_records_for_page',
        'get_record_for_page',
        'get_page_layout',
        'describe_page_element',
        'describe_page_type',
        'describe_custom_element',
        'get_custom_element_documentation',
      ],
      write: [
        'create_interface',
        'delete_interface',
        'create_page',
        'update_page',
        'delete_page',
        'create_custom_element',
        'build_custom_element',
        'update_custom_element_config',
      ],
    },
  },
  forms: {
    id: 'forms',
    description: "Inspect standalone or interface form schemas and submit forms on the user's behalf.",
    sensitivity: { read: 'internal', write: 'confidential' },
    tools: {
      read: ['get_form_schema'],
      write: ['submit_form'],
    },
  },
  automations: {
    id: 'automations',
    description: 'Inspect automations, fetch input options, and create, update, test, or delete draft automations.',
    sensitivity: { read: 'internal', write: 'confidential' },
    tools: {
      read: [
        'list_automations',
        'get_automation',
        'get_create_automation_instructions',
        'fetch_automation_input_data',
        'test_automation_webhook_trigger',
      ],
      write: ['create_automation', 'update_automation', 'delete_automation'],
    },
  },
})

export const AIRTABLE_FAMILY_ORDER = Object.freeze([
  'bases',
  'tables',
  'records',
  'interfaces',
  'forms',
  'automations',
])

const NOTES = Object.freeze([
  'On-demand tool loading exposes mcp__airtable__load_tools first; eager loading registers Airtable tools up front.',
  `Record creation is limited to ${BATCH_CREATE_RECORD_LIMIT} records per request; split larger inserts into batches of at most ${BATCH_CREATE_RECORD_LIMIT}.`,
  'Call list_workspaces before create_base; base creation requires workspace Owner or Creator permissions.',
  'Interface-only users should use list_pages_for_base, list_records_for_page, and get_record_for_page.',
  'MCP manages draft automations and deletes only inactive automations; turning automations on or off and editing Script actions require the Airtable UI.',
  'Development bases in managed apps return 403; target installed child or production bases instead.',
])

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key])
  return Object.freeze(value)
}

export function endpointOrigin(url) {
  const candidate = typeof url === 'string' && url.trim() !== '' ? url.trim() : DEFAULT_AIRTABLE_ENDPOINT
  try {
    return new URL(candidate).origin
  } catch {
    return DEFAULT_AIRTABLE_ORIGIN
  }
}

function normalizeCatalogConfig(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const url = typeof input.url === 'string' && input.url.trim() !== ''
    ? input.url.trim()
    : DEFAULT_AIRTABLE_ENDPOINT
  const toolLoading = input.toolLoading === 'eager' ? 'eager' : 'on-demand'
  const tokenCredential = typeof input.tokenCredential === 'string' && input.tokenCredential.trim() !== ''
    ? input.tokenCredential.trim()
    : undefined
  const scope = typeof input.scope === 'string' && input.scope.trim() !== ''
    ? input.scope.trim()
    : undefined
  return { url, toolLoading, tokenCredential, scope }
}

function buildFamilies() {
  const families = {}
  for (const id of AIRTABLE_FAMILY_ORDER) {
    const definition = FAMILY_DEFINITIONS[id]
    families[id] = {
      id: definition.id,
      description: definition.description,
      access: { read: true, write: true },
      sensitivity: { ...definition.sensitivity },
      tools: {
        read: [...definition.tools.read],
        write: [...definition.tools.write],
      },
      ...(definition.limits === undefined ? {} : { limits: { ...definition.limits } }),
    }
  }
  return families
}

export function describeAirtableCapabilities(rawConfig = {}) {
  const config = normalizeCatalogConfig(rawConfig)
  const mode = config.tokenCredential === undefined ? 'oauth' : 'tokenCredential'
  return deepFreeze({
    schema: 'airtable-capabilities/v1',
    namespace: AIRTABLE_NAMESPACE,
    server: AIRTABLE_SERVER_NAME,
    toolNamespace: AIRTABLE_TOOL_PREFIX,
    toolPrefix: AIRTABLE_TOOL_PREFIX,
    toolPattern: `${AIRTABLE_TOOL_PREFIX}*`,
    loaderTool: `${AIRTABLE_TOOL_PREFIX}load_tools`,
    endpointOrigin: endpointOrigin(config.url),
    endpoint: { url: config.url, origin: endpointOrigin(config.url) },
    toolLoading: config.toolLoading,
    supportedToolLoading: ['on-demand', 'eager'],
    authMode: mode,
    auth: {
      mode,
      modes: ['oauth', 'tokenCredential'],
      oauth: {
        credentialKey: AIRTABLE_OAUTH_CREDENTIAL_KEY,
        dynamicClientRegistration: true,
        scope: config.scope ?? null,
        scopeHint: SCOPE_HINTS.oauth,
      },
      tokenCredential: {
        credentialName: config.tokenCredential ?? null,
        configured: config.tokenCredential !== undefined,
        scopeHint: SCOPE_HINTS.pat,
      },
    },
    scopeHints: {
      readOnly: [...SCOPE_HINTS.readOnly],
      readWrite: [...SCOPE_HINTS.readWrite],
      oauth: SCOPE_HINTS.oauth,
      pat: SCOPE_HINTS.pat,
      baseAccess: SCOPE_HINTS.baseAccess,
    },
    sensitivity: { read: 'confidential', write: 'confidential' },
    familyOrder: [...AIRTABLE_FAMILY_ORDER],
    families: buildFamilies(),
    limits: {
      batchCreateRecords: BATCH_CREATE_RECORD_LIMIT,
      maxBatchCreateRecords: BATCH_CREATE_RECORD_LIMIT,
      probe: {
        defaultTimeoutMs: PROBE_DEFAULT_TIMEOUT_MS,
        maxTimeoutMs: PROBE_MAX_TIMEOUT_MS,
        defaultMaxToolNames: PROBE_DEFAULT_MAX_TOOL_NAMES,
        maxToolNames: PROBE_MAX_TOOL_NAMES,
      },
    },
    notes: [...NOTES],
  })
}

export const AIRTABLE_CAPABILITIES = describeAirtableCapabilities()
