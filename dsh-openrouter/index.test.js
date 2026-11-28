import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, inject } from './index.js'

function makeContext(state) {
  const ctx = {
    servers: [],
    accounts: [],
    sections: [],
    effect: fn => fn(),
    inject: (_dependencies, fn) => fn(ctx),
    mcpManager: {
      register: (...args) => { ctx.servers.push(args); return () => {} },
      list: () => [{ name: 'openrouter', status: { state } }],
    },
    mcpAccounts: { register: account => { ctx.accounts.push(account); return () => {} } },
    systemPrompt: {
      getSectionOrder: () => 1,
      section: spec => { ctx.sections.push(spec); return () => {} },
    },
  }
  return ctx
}

for (const config of [
  {},
  { url: 'https://example.com/mcp', toolLoading: 'eager', clientId: 'my-client', scope: 'openid' },
]) {
  test(`registers the OpenRouter MCP server and account (${JSON.stringify(config)})`, () => {
    const ctx = makeContext('connected')
    apply(ctx, config)

    assert.ok(inject.includes('mcpManager'))
    assert.ok(inject.includes('systemPrompt'))

    assert.equal(ctx.servers.length, 1)
    assert.equal(ctx.servers[0][0], 'openrouter')
    const entry = ctx.servers[0][1]
    assert.equal(entry.transport, 'streamable-http')
    assert.equal(entry.url, config.url ?? 'https://mcp.openrouter.ai/mcp')
    assert.equal(entry.toolLoading, config.toolLoading ?? 'on-demand')
    assert.equal(entry.oauth.credentialKey, 'mcp-client/openrouter')
    assert.equal(entry.oauth.clientId, config.clientId)
    assert.equal(entry.oauth.scope, config.scope)

    assert.equal(ctx.accounts.length, 1)
    const account = ctx.accounts[0]
    assert.equal(account.server, 'openrouter')
    assert.equal(account.packageName, '@local/dsh-openrouter')
    assert.equal(account.copy.connect.en, 'Connect OpenRouter')

    assert.equal(ctx.sections.length, 1)
    assert.equal(ctx.sections[0].name, 'openrouter:guidance')
    assert.match(ctx.sections[0].text(), /OpenRouter MCP usage guidelines/)
  })
}

test('asks the user to connect when authorization is pending', () => {
  const ctx = makeContext('waiting-authorization')
  apply(ctx, {})
  const text = ctx.sections[0].text()
  assert.match(text, /Connect OpenRouter/)
  assert.doesNotMatch(text, /usage guidelines/)
})

test('renders no guidance for other states', () => {
  for (const state of ['connecting', 'failed']) {
    const ctx = makeContext(state)
    apply(ctx, {})
    assert.equal(ctx.sections[0].text(), '')
  }
})

test('defaults the URL and keeps explicit toolLoading', () => {
  const ctx = makeContext('connected')
  apply(ctx, { url: '', toolLoading: 'eager' })
  const entry = ctx.servers[0][1]
  assert.equal(entry.url, 'https://mcp.openrouter.ai/mcp')
  assert.equal(entry.toolLoading, 'eager')
})
