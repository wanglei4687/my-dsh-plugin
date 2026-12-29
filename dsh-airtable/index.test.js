import assert from 'node:assert/strict'
import test from 'node:test'
import { apply, inject, projectAirtableStructuredResult as project } from './index.js'
import './test/capabilities.test.js'

const name = 'mcp__airtable__list_workspaces'
const placeholder = '(list_workspaces returned no model-visible content)'
const exec = (signal = new AbortController().signal) => ({ name, signal })
const text = value => [{ type: 'text', text: value }]
const result = (structuredContent = { workspaces: [{ name: 'Example', permissionLevel: 'owner' }] }) => ({
  isError: false,
  value: { content: [], structuredContent },
  content: text(placeholder),
})

for (const data of [{ workspaces: [{ name: 'Example' }] }, { bases: [] }, {}, [], null, false, 0, '']) {
  test(`renders structured-only success: ${JSON.stringify(data)}`, async () => {
    const input = result(data)
    const before = structuredClone(input)
    const additionalContexts = [{ role: 'user', content: text('context') }]
    let calls = 0
    const decision = await project(exec(), input, async () => {
      calls++
      return { kind: 'accept', additionalContexts }
    })
    assert.equal(calls, 1)
    assert.equal(decision.kind, 'accept')
    assert.deepEqual(JSON.parse(decision.content[0].text), data)
    assert.equal(decision.additionalContexts, additionalContexts)
    assert.equal(Object.hasOwn(decision, 'value'), false)
    assert.deepEqual(input, before)
  })
}

for (const content of [[], text(''), text(' \n')]) {
  test(`handles empty projection ${JSON.stringify(content)}`, async () => {
    const input = { ...result(), content }
    const decision = await project(exec(), input, async () => ({ kind: 'accept' }))
    assert.deepEqual(JSON.parse(decision.content[0].text), input.value.structuredContent)
  })
}

const unchanged = [
  ['other server', { ...exec(), name: 'mcp__other__list_workspaces' }, result()],
  ['similar namespace', { ...exec(), name: 'mcp__airtable_extra__list_workspaces' }, result()],
  ['failure', exec(), { isError: true, error: { message: 'denied' }, content: text('denied') }],
  ['null value', exec(), { ...result(), value: null }],
  ['primitive value', exec(), { ...result(), value: 'loader output' }],
  ['array value', exec(), { ...result(), value: [] }],
  ['missing raw content', exec(), { ...result(), value: { structuredContent: {} } }],
  ['missing structured content', exec(), { ...result(), value: { content: [] } }],
  ['undefined structured content', exec(), { ...result(), value: { content: [], structuredContent: undefined } }],
  ['existing upstream text', exec(), { ...result(), value: { content: text('existing'), structuredContent: {} } }],
  ['existing upstream image', exec(), { ...result(), value: { content: [{ type: 'image' }], structuredContent: {} } }],
  ['existing projected text', exec(), { ...result(), content: text('redacted by policy') }],
  ['existing projected image', exec(), { ...result(), content: [{ type: 'image', attachment: {} }] }],
]
for (const [label, execution, input] of unchanged) {
  test(`leaves ${label} unchanged`, async () => {
    const decision = { kind: 'accept' }
    let calls = 0
    assert.equal(await project(execution, input, async () => { calls++; return decision }), decision)
    assert.equal(calls, 1)
  })
}

for (const decision of [
  { kind: 'block', feedback: text('blocked') },
  { kind: 'accept', content: text('redacted') },
  { kind: 'accept', content: [] },
  { kind: 'accept', value: null },
  { kind: 'accept', value: { content: [], structuredContent: { redacted: true } } },
]) {
  test(`preserves downstream decision ${JSON.stringify(decision)}`, async () => {
    assert.equal(await project(exec(), result(), async () => decision), decision)
  })
}

test('observes cancellation before downstream processing', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(project(exec(controller.signal), result(), async () => {
    assert.fail('must not call next after cancellation')
  }), { name: 'AbortError' })
})

test('observes cancellation after downstream processing', async () => {
  const controller = new AbortController()
  await assert.rejects(project(exec(controller.signal), result(), async () => {
    controller.abort()
    return { kind: 'accept' }
  }), { name: 'AbortError' })
})

test('propagates downstream errors', async () => {
  const error = new Error('policy failure')
  await assert.rejects(project(exec(), result(), async () => { throw error }), error)
})

for (const config of [{ tokenCredential: 'AIRTABLE_PAT' }, {}]) {
  test(`registers the hook without changing ${config.tokenCredential ? 'PAT' : 'OAuth'} authentication`, () => {
    const events = []
    const servers = []
    const accounts = []
    const ctx = {
      on: (...args) => events.push(args),
      effect: fn => fn(),
      inject: (_dependencies, fn) => fn(ctx),
      mcpManager: { register: (...args) => { servers.push(args); return () => {} } },
      mcpAccounts: { register: account => { accounts.push(account); return () => {} } },
      systemPrompt: { getSectionOrder: () => 1, section: () => () => {} },
    }
    apply(ctx, config)
    assert.ok(inject.includes('tools'))
    assert.deepEqual(events, [['tools/post-execute', project]])
    assert.equal(servers.length, 1)
    assert.equal(servers[0][0], 'airtable')
    const entry = servers[0][1]
    assert.equal(entry.transport, 'streamable-http')
    assert.equal(entry.toolLoading, 'on-demand')
    if (config.tokenCredential) {
      assert.equal(entry.headers.Authorization, 'Bearer ${credential:AIRTABLE_PAT}')
      assert.equal(entry.oauth, undefined)
      assert.equal(accounts.length, 0)
    } else {
      assert.equal(entry.headers, undefined)
      assert.equal(entry.oauth.credentialKey, 'mcp-client/airtable')
      assert.equal(accounts.length, 1)
    }
  })
}

test('host-owned Airtable namespace is left untouched', () => {
  apply({mcpManager:{list:()=>[{name:'airtable',configured:true}]}},{})
})
