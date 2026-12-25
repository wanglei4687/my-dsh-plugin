import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runAgentGraph } from '../../dsh-agent-provider/test/fixtures/agent-graph.js'

export const name = 'agent-graph-host-fixture'
export const inject = ['subagents', 'tools']

const provider = 'agent-graph-synthetic'
const graph = {
  version: 'agent-graph/v1',
  nodes: ['A', 'B', 'C', 'D'].map(id => ({ id, input: id })),
  edges: [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D']].map(([from, to]) => ({ from, to })),
  limits: { parallel: 2 },
}

export async function apply(ctx, { toolsModule, workspace }) {
  const { defineTool } = await import(pathToFileURL(toolsModule))
  const starts = [], ends = [], backend = []
  ctx.on('subagent/start', info => { if (info.provider === provider) starts.push(info) })
  ctx.on('subagent/end', info => { if (info.provider === provider) ends.push(info) })

  ctx.effect(() => ctx.subagents.registerProvider({
    name: provider,
    capabilities: { agentOptions: false, agentPreset: false, depthLimit: false },
    inheritsParentContext: false,
    async start({ cwd, prompt, parent }) {
      assert.equal(cwd, workspace)
      const { mode, text } = JSON.parse(prompt[0].text)
      const id = `agent-graph-fixture-${backend.length + 1}`
      const record = { id, mode, text, parentId: parent.id, disposals: 0 }
      backend.push(record)
      if (mode === 'sentinel') {
        // Characterize the direct activation boundary, not a real provider sandbox.
        // The synthetic provider can only attempt this fixed path in its disposable cwd.
        await writeFile(join(workspace, 'agent-graph-write-sentinel'), 'synthetic only', { flag: 'wx' })
      }
      const settled = Promise.withResolvers()
      if (mode !== 'hold') settled.resolve({ stopReason: 'completed', output: [{ type: 'text', text }] })
      return {
        id, result: settled.promise,
        async dispose() {
          record.disposals++
          settled.resolve({ stopReason: 'aborted', output: [] })
          if (mode === 'bad-cleanup') throw Error('synthetic cleanup failure')
        },
      }
    },
  }))

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'agentgraph_probe', host: 'independent',
    description: 'Run one synthetic Agent Graph lifecycle probe.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { json: { type: 'string', required: true } } },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    async execute(_args, exec) {
      assert.ok(exec.agent)
      const owned = []
      const activate = async (mode, text, signal = exec.signal, parent = exec.agent) => {
        const handle = await ctx.subagents.startActivation({
          provider, parent, cwd: workspace, label: 'synthetic graph fixture', signal,
          delivery: 'caller', prompt: [{ type: 'text', text: JSON.stringify({ mode, text }) }],
        })
        owned.push(handle)
        return handle
      }
      try {
        await assert.rejects(activate('denied', '', exec.signal, { id: exec.agent.id }), { code: 'UNAUTHORIZED' })
        assert.equal(backend.length, 0)
        const sibling = await activate('hold', 'sibling')
        const cancelled = await activate('hold', 'cancelled')
        await cancelled.dispose()
        assert.equal((await cancelled.result).stopReason, 'aborted')
        assert.equal(backend.find(record => record.id === sibling.childId).disposals, 0)
        const failedCleanup = await activate('bad-cleanup', 'finished text')
        assert.equal((await failedCleanup.result).stopReason, 'completed')
        await assert.rejects(failedCleanup.dispose(), { code: 'ACTIVATION_TEARDOWN_FAILED' })
        const sentinel = await activate('sentinel', 'sentinel')
        assert.equal((await sentinel.result).stopReason, 'completed')
        await sentinel.dispose()

        await runAgentGraph(graph, {
          signal: exec.signal, authorize: () => true, // Synthetic; no Routing or file authorization claim.
          start: ({ input, dependencies, signal }) => activate('graph',
            [input, ...dependencies.map(value => value.text)].join(':'), signal),
        })
        assert.equal(backend.find(record => record.mode === 'graph' && record.text.startsWith('D:'))?.text, 'D:B:A:C:A')
        await sibling.dispose()
        assert.equal((await sibling.result).stopReason, 'aborted')
        assert.equal(backend.length, 8)
        assert.ok(backend.every(record => record.parentId === exec.agent.id && record.disposals === 1))
        assert.equal(new Set(starts.map(info => info.runId)).size, 8)
        assert.equal(ends.length, 8)
        for (const started of starts) {
          const matching = ends.filter(ended => ended.runId === started.runId && ended.id === started.id
            && started.parentSessionId === exec.agent.id && ended.parentSessionId === exec.agent.id)
          assert.equal(matching.length, 1)
          if (started.id === failedCleanup.childId) assert.equal(matching[0].stopReason, 'error')
        }
        return { json: JSON.stringify({
          foreignParentStarted: false, diamond: true, lifecyclePairs: 8,
          exactCancelPreservedSibling: true, completedWithCleanupError: true,
          trustedCwdForwarded: true, nativeAuthorizationBridge: 'unverified', enforcedReadOnly: false,
        }) }
      } finally {
        // Native handles memoize disposal. Always drain accepted activations, including on assertion failure.
        await Promise.allSettled(owned.map(handle => handle.dispose()))
      }
    },
  })))
}
