import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createAgentGraphHostComposition } from '../index.js'
import { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter } from '../host.js'
import { agent, graph } from './helpers.js'

function activationFixture(stopReason = 'completed') {
  const calls = []
  let disposals = 0
  const parent = { id: 'parent', session: { id: 'session-parent' } }
  const ctx = {
    subagents: {
      async startActivation(spec) {
        calls.push(spec)
        return {
          childId: 'child-1',
          result: Promise.resolve({ stopReason, output: [{ type: 'text', text: 'done' }] }),
          async dispose() { disposals++ },
        }
      },
    },
  }
  return { ctx, calls, parent, disposals: () => disposals }
}

test('DSH adapter binds native routes to caller-delivered activations', async () => {
  const fixture = activationFixture()
  const adapter = createDshExecutionAdapter({ ctx: fixture.ctx, resolveParent: () => fixture.parent })
  const handle = await adapter.start({
    node: agent('native', { access: 'write', requirements: { effort: 'high', outputTokens: 1024 } }),
    routing: { route: { provider: 'model-provider', model: 'model-a' }, descriptionPrefix: 'ROUTE' },
    prompt: 'task',
  }, { signal: new AbortController().signal })
  const result = await handle.result
  await handle.dispose()
  assert.equal(fixture.calls[0].provider, 'spawn')
  assert.equal(fixture.calls[0].delivery, 'caller')
  assert.equal(fixture.calls[0].label, 'ROUTE native')
  assert.deepEqual(fixture.calls[0].agentOptions, { provider: 'model-provider', model: 'model-a', reasoningEffort: 'high', maxTokens: 1024 })
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(result.text, 'done')
  assert.equal(result.model, null)
  assert.equal(result.usage, null)
  assert.equal(result.cost, null)
  assert.equal(fixture.disposals(), 1)
})

test('DSH adapter reuses external static binding and rejects incomplete dynamic binding', async () => {
  const fixture = activationFixture()
  const adapter = createDshExecutionAdapter({ ctx: fixture.ctx, resolveParent: () => fixture.parent })
  const request = agentRoute => ({
    node: agent('external', { access: 'write' }),
    routing: { agentRoute },
    prompt: 'task',
  })
  const handle = await adapter.start(request({ provider: 'codex-native', model: 'static-model', modelSource: 'fixed' }), {
    signal: new AbortController().signal,
  })
  assert.equal((await handle.result).status, 'SUCCEEDED')
  assert.equal(fixture.calls[0].provider, 'codex-native')
  assert.equal(fixture.calls[0].agentOptions, undefined)
  await assert.rejects(adapter.start(request({ provider: 'codex-native', model: 'dynamic-model', modelSource: 'dynamic' }), {
    signal: new AbortController().signal,
  }), error => error.code === 'external-model-binding-unavailable')
  assert.equal(fixture.calls.length, 1)
})

test('Host routing preserves null decisions and forwards structured requirements', async () => {
  const calls = []
  const parent = { session: { id: 'parent-session' } }
  const selected = { route: { provider: 'p', model: 'm' }, recommendationId: 'recommendation-1', descriptionPrefix: 'PREFIX' }
  const ctx = { tools: { get: () => ({ execute: async (args, exec) => { calls.push({ args, exec }); return selected } }) } }
  const route = createHostRouting({ ctx, resolveExecution: () => ({ agent: parent }) })
  const node = agent('review-node', {
    role: 'review',
    requirements: { tokens: 12345, localOnly: true, provider: 'p', model: 'm', modelSource: 'strict' },
  })
  const result = await route({ node, requirements: node.requirements, signal: new AbortController().signal })
  assert.equal(result.adapter, 'host')
  assert.equal(result.recommendationId, 'recommendation-1')
  assert.equal(calls[0].args.task, 'review')
  assert.equal(calls[0].args.tokens, 12345)
  assert.equal(calls[0].args.localOnly, true)
  assert.deepEqual(calls[0].args.strictModel, { provider: 'p', model: 'm' })
  assert.equal(calls[0].exec.agent, parent)
  ctx.tools.get = () => ({ execute: () => ({ route: null, agentRoute: null }) })
  assert.equal(await route({ node, requirements: node.requirements }), null)
})

test('Workflow Trace bridge uses existing identifiers and metadata-only spans', () => {
  const events = []
  const emitter = createWorkflowTraceEmitter({ ctx: { get: () => ({ ingest: event => { events.push(event); return { accepted: true } } }) } })
  const base = { graphRunId: 'graph-1', nodeRunId: 'node-1', attemptId: 'attempt-1', sessionId: 'session-1', occurredMs: 100 }
  emitter({ ...base, type: 'graph.started', data: {} })
  emitter({ ...base, type: 'node.started', data: { attempt: 2 } })
  emitter({ ...base, type: 'node.failed', data: { outcome: 'UNKNOWN', failure: { category: 'timeout' } } })
  assert.equal(events.length, 3)
  assert.equal(events[0].taskId, 'graph-1')
  assert.equal(events[0].attributes.rootKind, 'workflow')
  assert.equal(events[1].parentSpanId, events[0].spanId)
  assert.equal(events[1].attempt, 2)
  assert.equal(events[2].attributes.status, 'incomplete')
  assert.equal(JSON.stringify(events).includes('objective'), false)
})

test('disabled plugin has no registration and enabled trusted composition executes and unloads', async t => {
  const provided = new Map()
  const fixture = activationFixture()
  const selections = []
  const traces = []
  const ctx = {
    ...fixture.ctx,
    tools: { get: name => name === 'select_subagent_model' ? {
      execute: () => {
        selections.push(name)
        return { route: { provider: 'model-provider', model: 'model-a' }, descriptionPrefix: 'ROUTE' }
      },
    } : undefined },
    get: name => name === 'workflowTrace' ? { ingest: event => { traces.push(event); return { accepted: true } } } : undefined,
    provide(name, value) { provided.set(name, value); return () => provided.delete(name) },
  }
  apply(ctx, { enabled: false })
  assert.equal(provided.size, 0)
  assert.throws(() => apply(ctx, { enabled: true }), error => error.code === 'trusted-composition-required')
  const directory = mkdtempSync(join(tmpdir(), 'dsh-agent-graph-host-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const composition = createAgentGraphHostComposition({
    ctx,
    config: { enabled: true, databasePath: join(directory, 'graph.db'), resources: ['repository:write'] },
    trusted: {
      authorize: () => true,
      resolveParent: () => fixture.parent,
    },
  })
  assert.equal(provided.get('agentGraphRuntime'), composition.runtime)
  const result = await composition.runtime.run(graph([
    agent('implement', { role: 'coding', access: 'write', resources: ['repository:write'], requirements: { allowedFiles: ['dsh-agent-graph'] } }),
  ]), { sessionId: 'session-parent' })
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(fixture.calls[0].provider, 'spawn')
  assert.equal(selections.length, 1)
  assert.ok(traces.some(event => event.taskId === result.graphRunId))
  await composition.dispose()
  assert.equal(provided.size, 0)
  assert.throws(() => composition.runtime.inspect(result.graphRunId), /store closed|runtime-closed/)
})
