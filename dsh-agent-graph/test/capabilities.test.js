import test from 'node:test'
import assert from 'node:assert/strict'
import { CAPABILITY_CATALOG_SCHEMA, createCapabilityCatalog, discoverSdkModelCatalog } from '../core/capabilities.js'

const allow = () => true

test('capability catalog combines native tools, agents and connectors deterministically', async () => {
  const catalog = createCapabilityCatalog({
    tools: [[{ name: 'context_status', capabilities: { readOnly: true }, availability: 'available' }]],
    agents: [{ id: 'researcher', capabilities: { reasoning: true, tools: null }, locality: 'local', health: 'unknown' }],
    connectors: [{ id: 'airtable', kind: 'connector', credentialRef: 'mcp-client/airtable', availability: 'available' }],
    authorize: allow,
  })
  const result = await catalog.discover()
  assert.equal(result.schema, CAPABILITY_CATALOG_SCHEMA)
  assert.deepEqual(result.entries.map(entry => `${entry.kind}:${entry.id}`), [
    'agent:researcher', 'connector:airtable', 'tool:context_status',
  ])
  assert.equal(result.entries[0].capabilities.tools, null)
  assert.equal(result.entries[0].health, 'unknown')
  assert.equal(result.entries[1].credentialRef, 'mcp-client/airtable')
  assert.equal(result.status, 'ok')
})

test('duplicate identities are disclosed once and unavailable sources stay explicit', async () => {
  const catalog = createCapabilityCatalog({
    tools: [[{ id: 'same', availability: 'available' }], async () => { throw Object.assign(Error('private'), { code: 'source-failed' }) }],
    agents: [{ id: 'same', kind: 'tool', availability: 'disabled' }],
    authorize: allow,
  })
  const result = await catalog.discover()
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].id, 'same')
  assert.equal(result.duplicates, 1)
  assert.deepEqual(result.sources[1], { source: 'tools-2', status: 'unavailable', reason: 'source-failed' })
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('authorization denial and late revocation disclose no capabilities', async () => {
  const denied = createCapabilityCatalog({ tools: [[{ id: 'secret-tool' }]], authorize: () => false })
  assert.equal((await denied.discover()).status, 'denied')
  assert.deepEqual((await denied.discover()).entries, [])
  let authorizations = 0
  const revoked = createCapabilityCatalog({
    tools: [async () => [{ id: 'secret-tool' }]],
    authorize: () => authorizations++ === 0,
  })
  const result = await revoked.discover()
  assert.equal(result.status, 'denied')
  assert.deepEqual(result.entries, [])
  assert.deepEqual(result.sources, [])
})

test('catalog bounds results, redacts sensitive values and propagates cancellation', async () => {
  const controller = new AbortController()
  const catalog = createCapabilityCatalog({
    tools: [[{ id: 'tool', capabilities: { safe: true, apiKey: 'do-not-disclose' }, contextCapacity: -1 }]],
    authorize: allow,
  })
  const result = await catalog.discover()
  assert.deepEqual(result.entries[0].capabilities, { safe: true })
  assert.equal(result.entries[0].contextCapacity, null)
  controller.abort()
  await assert.rejects(catalog.discover({ signal: controller.signal }), error => error.code === 'execution-cancelled')
})

test('SDK discovery preserves supported managed-task capabilities with sanitized metadata diagnostics', async () => {
  const catalog = await discoverSdkModelCatalog({
    llm: {
      async listProviders() { return [{ id: 'sdk-provider', name: 'SDK provider' }] },
      async listModels(provider) {
        assert.equal(provider, 'sdk-provider')
        return [{ id: 'sdk-model' }]
      },
      async resolveModelInfo(provider, model) {
        assert.equal(provider, 'sdk-provider')
        assert.equal(model, 'sdk-model')
        return {
          id: model,
          context: { contextWindow: 32768 },
          inputModalities: ['text'],
          tools: false,
          capabilities: {
            inferenceLocation: 'local',
            research: true,
            source_evaluation: true,
            synthesis: true,
            critical_reasoning: true,
            future_unknown: true,
            authorization: 'do-not-disclose',
          },
        }
      },
    },
  })
  assert.equal(catalog.status, 'ok')
  assert.equal(catalog.models.length, 1)
  assert.equal(catalog.models[0].local, true)
  assert.deepEqual(catalog.models[0].capabilities, {
    answer: true,
    research: true,
    source_evaluation: true,
    synthesis: true,
    critical_reasoning: true,
    tools: false,
    images: false,
    contextWindow: 32768,
    inferenceLocation: 'local',
  })
  assert.deepEqual(catalog.sources.map(source => source.status), ['ok', 'ok', 'ok'])
  assert.doesNotMatch(JSON.stringify(catalog), /future_unknown|do-not-disclose/)
})
