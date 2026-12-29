import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import {
  AIRTABLE_CAPABILITIES,
  AIRTABLE_FAMILY_ORDER,
  AIRTABLE_OAUTH_CREDENTIAL_KEY,
  AIRTABLE_READ_ONLY_SCOPES,
  AIRTABLE_READ_WRITE_SCOPES,
  BATCH_CREATE_RECORD_LIMIT,
  DEFAULT_AIRTABLE_ORIGIN,
  PROBE_MAX_TIMEOUT_MS,
  PROBE_MAX_TOOL_NAMES,
  describeAirtableCapabilities,
  endpointOrigin,
} from '../capabilities.js'
import {
  AIRTABLE_CAPABILITIES_SERVICE,
  apply,
  createAirtableCapabilitiesService,
} from '../index.js'

const originalFetch = globalThis.fetch
before(() => {
  globalThis.fetch = (...args) => {
    throw new Error(`network is forbidden in Airtable capability tests: ${String(args[0])}`)
  }
})
after(() => {
  globalThis.fetch = originalFetch
})

function createHarness({ entries = [], probeImpl } = {}) {
  const servers = [...entries]
  const registered = []
  const events = []
  const prompts = []
  const accounts = []
  const provided = new Map()
  const probeCalls = []
  const stats = { list: 0 }

  const mcpManager = {
    list: () => {
      stats.list += 1
      return servers.map(item => ({ ...item }))
    },
    register: (name, entry) => {
      registered.push([name, entry])
      const view = { name, configured: true, status: { state: 'connecting', attempt: 0 } }
      servers.push(view)
      return () => {
        const index = servers.indexOf(view)
        if (index >= 0) servers.splice(index, 1)
      }
    },
    ...(probeImpl === null ? {} : {
      probe: async (name, options) => {
        probeCalls.push([name, options])
        if (probeImpl) return probeImpl(name, options)
        return {
          ok: true,
          serverInfo: { name: 'airtable-mcp', version: '1.0.0' },
          toolNames: ['list_bases', 'create_records_for_table'],
          truncated: false,
          durationMs: 12,
          closeConfirmed: true,
        }
      },
    }),
  }

  const ctx = {
    mcpManager,
    on: (...args) => { events.push(args) },
    effect: (fn) => fn(),
    provide: (name, service) => {
      if (provided.has(name)) throw new Error(`service ${name} already provided`)
      provided.set(name, service)
      return () => provided.delete(name)
    },
    get: name => provided.get(name),
    systemPrompt: {
      getSectionOrder: () => 10,
      section: section => {
        prompts.push(section)
        return () => {}
      },
    },
    inject: (_deps, fn) => fn(ctx),
    mcpAccounts: {
      register: account => {
        accounts.push(account)
        return () => {}
      },
    },
  }

  return { ctx, mcpManager, servers, registered, events, prompts, accounts, provided, probeCalls, stats }
}

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('package exports and files publish the pure capabilities module', () => {
  assert.equal(packageJson.exports['./capabilities'], './capabilities.js')
  assert.ok(packageJson.files.includes('capabilities.js'))
  assert.deepEqual(AIRTABLE_FAMILY_ORDER, ['bases', 'tables', 'records', 'interfaces', 'forms', 'automations'])
})

test('pure catalog describes namespace, origin, loading, auth names, families, sensitivity, limits, and scope hints', () => {
  const oauth = describeAirtableCapabilities({ toolLoading: 'eager' })
  assert.equal(oauth.namespace, 'airtable')
  assert.equal(oauth.server, 'airtable')
  assert.equal(oauth.toolPrefix, 'mcp__airtable__')
  assert.equal(oauth.endpointOrigin, DEFAULT_AIRTABLE_ORIGIN)
  assert.equal(oauth.endpoint.origin, 'https://mcp.airtable.com')
  assert.equal(oauth.toolLoading, 'eager')
  assert.deepEqual(oauth.supportedToolLoading, ['on-demand', 'eager'])
  assert.equal(oauth.auth.mode, 'oauth')
  assert.deepEqual(oauth.auth.modes, ['oauth', 'tokenCredential'])
  assert.equal(oauth.auth.oauth.credentialKey, AIRTABLE_OAUTH_CREDENTIAL_KEY)
  assert.equal(oauth.auth.tokenCredential.credentialName, null)
  assert.equal(oauth.limits.batchCreateRecords, 10)
  assert.equal(BATCH_CREATE_RECORD_LIMIT, 10)

  const pat = describeAirtableCapabilities({ tokenCredential: 'AIRTABLE_PAT' })
  assert.equal(pat.auth.mode, 'tokenCredential')
  assert.equal(pat.auth.tokenCredential.credentialName, 'AIRTABLE_PAT')
  assert.equal(pat.toolLoading, 'on-demand')
  assert.equal(pat.auth.tokenCredential.scopeHint, pat.scopeHints.pat)
  assert.match(pat.scopeHints.pat, /OAuth scope config option cannot add scopes to a PAT/)
  assert.deepEqual(pat.scopeHints.readOnly, AIRTABLE_READ_ONLY_SCOPES)
  assert.deepEqual(pat.scopeHints.readWrite, AIRTABLE_READ_WRITE_SCOPES)

  for (const id of AIRTABLE_FAMILY_ORDER) {
    const family = pat.families[id]
    assert.equal(family.id, id)
    assert.deepEqual(family.access, { read: true, write: true })
    assert.ok(typeof family.sensitivity.read === 'string' && family.sensitivity.read.length > 0)
    assert.ok(typeof family.sensitivity.write === 'string' && family.sensitivity.write.length > 0)
    assert.ok(family.tools.read.length > 0)
    assert.ok(family.tools.write.length > 0)
  }
  assert.ok(pat.families.records.tools.write.includes('create_records_for_table'))
  assert.equal(pat.families.records.limits.maxBatchCreateRecords, 10)
  assert.ok(pat.families.bases.tools.read.includes('list_bases'))
  assert.ok(pat.families.tables.tools.read.includes('list_tables_for_base'))
  assert.ok(pat.families.interfaces.tools.read.includes('list_pages_for_base'))
  assert.ok(pat.families.forms.tools.write.includes('submit_form'))
  assert.ok(pat.families.automations.tools.write.includes('create_automation'))

  assert.equal(endpointOrigin('https://custom.example.test:8443/mcp?x=1'), 'https://custom.example.test:8443')
  assert.equal(endpointOrigin('not a url'), DEFAULT_AIRTABLE_ORIGIN)
  assert.ok(Object.isFrozen(AIRTABLE_CAPABILITIES))
  assert.ok(Object.isFrozen(AIRTABLE_CAPABILITIES.families.records.tools.write))
  assert.throws(() => { AIRTABLE_CAPABILITIES.limits.batchCreateRecords = 99 }, TypeError)
})

test('capabilities module never leaks Authorization templates or token values', () => {
  const patCanary = 'patSuperSecretCanary1234567890'
  const tokenCatalog = describeAirtableCapabilities({ tokenCredential: 'AIRTABLE_PAT' })
  assert.equal(JSON.stringify(tokenCatalog).includes(patCanary), false)
  assert.equal(JSON.stringify(tokenCatalog).includes('Bearer '), false)
  assert.equal(JSON.stringify(tokenCatalog).includes('headers'), false)
})

test('OAuth plugin-owned apply provides airtableCapabilities; describe has no Host side effects and status never probes by default', async () => {
  const h = createHarness()
  apply(h.ctx, { toolLoading: 'on-demand' })
  assert.equal(h.registered.length, 1)
  assert.equal(h.events.length, 1)
  assert.equal(h.prompts.length, 1)
  assert.equal(h.accounts.length, 1)

  const service = h.provided.get(AIRTABLE_CAPABILITIES_SERVICE)
  assert.ok(service)
  assert.deepEqual(Object.keys(service).sort(), ['describe', 'status'])

  const listsBefore = h.stats.list
  const described = service.describe()
  assert.equal(described.ownership, 'plugin')
  assert.equal(described.configurationSource, 'plugin')
  assert.equal(described.auth.mode, 'oauth')
  assert.equal(h.stats.list, listsBefore)
  assert.equal(h.probeCalls.length, 0)

  const passive = await service.status()
  assert.equal(passive.configured, true)
  assert.equal(passive.ownership, 'plugin')
  assert.equal(passive.state, 'connecting')
  assert.equal(passive.health, 'unknown')
  assert.equal(passive.probed, false)
  assert.equal(passive.probe, null)
  assert.equal(passive.auth.mode, 'oauth')
  assert.equal(h.probeCalls.length, 0)

  const explicitFalse = await service.status({ probe: false })
  assert.equal(explicitFalse.probed, false)
  const nonBoolean = await service.status({ probe: 'true' })
  assert.equal(nonBoolean.probed, false)
  assert.equal(h.probeCalls.length, 0)
})

test('PAT plugin-owned status and describe expose only the credential name', async () => {
  const h = createHarness()
  apply(h.ctx, { tokenCredential: 'AIRTABLE_PAT' })
  const service = h.provided.get('airtableCapabilities')
  assert.equal(service.describe().auth.mode, 'tokenCredential')
  assert.equal(service.describe().auth.tokenCredential.credentialName, 'AIRTABLE_PAT')
  const status = await service.status()
  assert.deepEqual(status.auth, { mode: 'tokenCredential', credentialName: 'AIRTABLE_PAT' })
  assert.equal(status.toolLoading, 'on-demand')
  assert.equal(JSON.stringify(status).includes('Bearer '), false)
  assert.equal(h.accounts.length, 0)
  assert.equal(h.probeCalls.length, 0)
})

test('Host-owned namespace keeps ownership host, skips server/hook/prompt/account registration, and reports list status', async () => {
  const h = createHarness({
    entries: [{
      name: 'airtable',
      configured: true,
      config: { url: 'https://host-airtable.example.test/mcp', toolLoading: 'eager', oauth: { credentialKey: 'host/airtable' } },
      status: { state: 'connected', toolCount: 37, connectedAt: 1234 },
      authorization: {
        phase: 'authorized',
        authorizationUrl: 'https://auth.example.test/authorize?state=secret-state-value',
      },
    }],
  })
  apply(h.ctx, { tokenCredential: 'PLUGIN_PAT_MUST_NOT_APPLY' })
  assert.equal(h.registered.length, 0)
  assert.equal(h.events.length, 0)
  assert.equal(h.prompts.length, 0)
  assert.equal(h.accounts.length, 0)

  const service = h.provided.get('airtableCapabilities')
  assert.ok(service)
  assert.equal(service.describe().ownership, 'host')
  const status = await service.status()
  assert.equal(status.ownership, 'host')
  assert.equal(status.configured, true)
  assert.equal(status.state, 'connected')
  assert.equal(status.health, 'healthy')
  assert.equal(status.status.toolCount, 37)
  assert.equal(status.toolLoading, 'eager')
  assert.equal(status.endpointOrigin, 'https://host-airtable.example.test')
  assert.deepEqual(status.auth, { mode: 'oauth', credentialKey: 'host/airtable' })
  assert.deepEqual(status.authorization, { phase: 'authorized' })
  assert.equal(JSON.stringify(status).includes('secret-state-value'), false)
  assert.equal(h.probeCalls.length, 0)
})

test('minimal Host-owned context without provide/effect and unknown status remains safe', async () => {
  apply({ mcpManager: { list: () => [{ name: 'airtable', configured: true }] } }, {})
  const h = createHarness({ entries: [{ name: 'airtable', configured: true }] })
  apply(h.ctx, {})
  const status = await h.provided.get('airtableCapabilities').status()
  assert.equal(status.ownership, 'host')
  assert.equal(status.state, 'unknown')
  assert.equal(status.health, 'unknown')
  assert.equal(status.auth.mode, 'unknown')
})

test('explicit probe:true runs a bounded synthetic probe and reports healthy health', async () => {
  const h = createHarness()
  apply(h.ctx, {})
  const service = h.provided.get('airtableCapabilities')
  const result = await service.status({ probe: true, timeoutMs: 2500, maxToolNames: 10 })
  assert.equal(h.probeCalls.length, 1)
  assert.equal(h.probeCalls[0][0], 'airtable')
  assert.equal(h.probeCalls[0][1].timeoutMs, 2500)
  assert.equal(h.probeCalls[0][1].maxToolNames, 10)
  assert.ok(h.probeCalls[0][1].signal instanceof AbortSignal)
  assert.equal(result.probed, true)
  assert.equal(result.health, 'healthy')
  assert.equal(result.probe.ok, true)
  assert.deepEqual(result.probe.toolNames, ['list_bases', 'create_records_for_table'])
  assert.equal(result.probe.serverInfo.name, 'airtable-mcp')
  assert.equal(result.error, null)
})

test('probe maxToolNames and timeoutMs ceilings and tool-name truncation are enforced even if probe ignores caps', async () => {
  const h = createHarness({
    probeImpl: () => ({
      ok: true,
      toolNames: Array.from({ length: 500 }, (_, i) => `tool_${i}`),
      truncated: false,
      closeConfirmed: true,
    }),
  })
  apply(h.ctx, {})
  const service = h.provided.get('airtableCapabilities')
  const result = await service.status({ probe: true, maxToolNames: 100_000, timeoutMs: 999_999 })
  assert.equal(h.probeCalls[0][1].maxToolNames, PROBE_MAX_TOOL_NAMES)
  assert.equal(h.probeCalls[0][1].timeoutMs, PROBE_MAX_TIMEOUT_MS)
  assert.equal(result.probe.toolNames.length, PROBE_MAX_TOOL_NAMES)
  assert.equal(result.probe.truncated, true)
})

test('probe failure and thrown errors produce redacted structured errors without rejecting', async () => {
  const secret = 'patABCDEFGHIJKLMNOPQRSTUVWXYZ'
  const h = createHarness({
    probeImpl: () => ({
      ok: false,
      stage: 'connect',
      message: `401 unauthorized Authorization: Bearer ${secret} access_token=${secret}`,
      durationMs: 33,
      closeConfirmed: true,
    }),
  })
  apply(h.ctx, {})
  const failed = await h.provided.get('airtableCapabilities').status({ probe: true })
  assert.equal(failed.probe.ok, false)
  assert.equal(failed.health, 'unhealthy')
  assert.equal(failed.error.code, 'PROBE_FAILED')
  assert.equal(failed.error.category, 'authorization')
  assert.equal(failed.probe.error, failed.error)
  assert.equal(JSON.stringify(failed).includes(secret), false)
  assert.equal(JSON.stringify(failed).includes('Bearer ' + secret), false)

  const throwing = createHarness({
    probeImpl: () => { throw new Error(`transport blew up with Bearer ${secret}`) },
  })
  apply(throwing.ctx, {})
  const thrown = await throwing.provided.get('airtableCapabilities').status({ probe: true })
  assert.equal(thrown.probe.ok, false)
  assert.equal(thrown.health, 'unknown')
  assert.equal(thrown.error.code, 'PROBE_ERROR')
  assert.equal(thrown.error.category, 'unavailable')
  assert.equal(JSON.stringify(thrown).includes(secret), false)
})

test('passive status and authorization diagnostics are redacted and capped', async () => {
  const secret = 'patSecretCanary1234567890123'
  const h = createHarness({
    entries: [{
      name: 'airtable',
      configured: true,
      status: { state: 'waiting-authorization', reason: 'scope', lastError: `Bearer ${secret} failed`, extra: secret },
      authorization: { phase: 'failed', lastError: `token=${secret}`, authorizationUrl: `https://x.test/?state=${secret}` },
    }],
  })
  apply(h.ctx, {})
  const status = await h.provided.get('airtableCapabilities').status()
  assert.equal(JSON.stringify(status).includes(secret), false)
  assert.equal(status.status.lastError.includes('[redacted]'), true)
  assert.equal(status.authorization.lastError.includes('[redacted]'), true)
})

test('pre-aborted signal cancels without calling probe; not-configured and missing probe never touch network', async () => {
  const h = createHarness()
  apply(h.ctx, {})
  const service = h.provided.get('airtableCapabilities')
  const controller = new AbortController()
  controller.abort()
  const aborted = await service.status({ probe: true, signal: controller.signal })
  assert.equal(aborted.health, 'unknown')
  assert.equal(aborted.error.category, 'cancelled')
  assert.equal(aborted.error.code, 'PROBE_CANCELLED')
  assert.equal(h.probeCalls.length, 0)

  const empty = createHarness({ entries: [] })
  // Force Host-owned-style status harness without plugin registration via factory.
  const unconfiguredService = createAirtableCapabilitiesService({
    mcpManager: empty.mcpManager,
    config: {},
    isPluginOwned: () => false,
  })
  const unconfigured = await unconfiguredService.status({ probe: true })
  assert.equal(unconfigured.configured, false)
  assert.equal(unconfigured.error.code, 'SERVER_NOT_CONFIGURED')
  assert.equal(empty.probeCalls.length, 0)

  const unsupportedMcp = {
    list: () => [{ name: 'airtable', configured: true, status: { state: 'connected' } }],
    register: () => () => {},
  }
  const unsupported = createAirtableCapabilitiesService({ mcpManager: unsupportedMcp, config: {} })
  const unsupportedResult = await unsupported.status({ probe: true })
  assert.equal(unsupportedResult.error.code, 'PROBE_UNSUPPORTED')
  assert.equal(unsupportedResult.health, 'unknown')

  for (const options of [{ maxToolNames: 0 }, { maxToolNames: 1.5 }, { timeoutMs: -1 }, { timeoutMs: Infinity }, { signal: 'bad' }]) {
    const invalid = await service.status({ probe: true, ...options })
    assert.equal(invalid.error.category, 'validation')
    assert.equal(invalid.health, 'unknown')
  }
  assert.equal(h.probeCalls.length, 0)
})

test('in-flight caller cancellation aborts the forwarded signal and settles with structured cancellation', async () => {
  let forwardedSignal
  const h = createHarness({
    probeImpl: (_name, options) => {
      forwardedSignal = options.signal
      return new Promise(() => {})
    },
  })
  apply(h.ctx, {})
  const controller = new AbortController()
  const pending = h.provided.get('airtableCapabilities').status({ probe: true, signal: controller.signal, timeoutMs: 10_000 })
  setTimeout(() => controller.abort(), 20)
  const result = await pending
  assert.equal(forwardedSignal.aborted, true)
  assert.equal(result.health, 'unknown')
  assert.equal(result.error.category, 'cancelled')
  assert.equal(result.error.code, 'PROBE_CANCELLED')
  assert.equal(result.probe.ok, false)
})

test('probe timeout settles promptly even when synthetic probe ignores signal and timeout', async () => {
  let forwardedSignal
  const h = createHarness({
    probeImpl: (_name, options) => {
      forwardedSignal = options.signal
      return new Promise(() => {})
    },
  })
  apply(h.ctx, {})
  const startedAt = Date.now()
  const result = await h.provided.get('airtableCapabilities').status({ probe: true, timeoutMs: 30 })
  assert.ok(Date.now() - startedAt < 1000)
  assert.equal(forwardedSignal.aborted, true)
  assert.equal(result.health, 'unknown')
  assert.equal(result.error.category, 'timeout')
  assert.equal(result.error.code, 'PROBE_TIMEOUT')
})

test('repeated apply on the same context is idempotent and never double-registers services, hooks, or servers', () => {
  const h = createHarness()
  apply(h.ctx, { tokenCredential: 'AIRTABLE_PAT' })
  apply(h.ctx, { tokenCredential: 'AIRTABLE_PAT' })
  apply(h.ctx, { tokenCredential: 'AIRTABLE_PAT' })
  assert.equal(h.registered.length, 1)
  assert.equal(h.events.length, 1)
  assert.equal(h.prompts.length, 1)
  assert.equal(h.provided.size, 1)

  const passiveService = h.provided.get('airtableCapabilities')
  assert.ok(passiveService)
})

test('capabilities service exposes clean frozen service identity and factory works standalone', async () => {
  const mcpManager = {
    list: () => [{ name: 'airtable', configured: true, status: { state: 'reconnecting', attempt: 2 } }],
  }
  const service = createAirtableCapabilitiesService({ mcpManager, config: {} })
  assert.ok(Object.isFrozen(service))
  assert.equal(service.describe().auth.mode, 'oauth')
  const status = await service.status()
  assert.equal(status.ownership, 'host')
  assert.equal(status.health, 'unknown')
  assert.equal(status.state, 'reconnecting')
})
