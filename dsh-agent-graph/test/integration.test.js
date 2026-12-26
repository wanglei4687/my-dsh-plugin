import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeContextPreparer } from '../core/context.js'
import { renderRoleHandoff } from '../../scripts/prompt-eval/role-handoffs.mjs'
import { agent } from './helpers.js'

test('node context reuses the existing role renderer and scopes upstream and Memory inputs', async () => {
  const memoryCalls = []
  const prepare = createNodeContextPreparer({
    renderRoleHandoff,
    memorySearch: async input => {
      memoryCalls.push(input)
      return { memories: [{ id: 'memory-1', content: 'Relevant project decision' }, { id: 'memory-2', content: 'Unrelated extra' }] }
    },
    resolveExecution: () => ({ agent: { session: { id: 'session-1' } } }),
    contextAllowance: () => ({ remainingTokens: 1024 }),
    references: ['AGENTS.md'],
  })
  const result = await prepare({
    node: agent('review', {
      role: 'review',
      inputs: {},
      requirements: { allowedFiles: [], memory: { query: 'project decision', limit: 1 } },
    }),
    inputs: {},
    upstream: { verify: { structured: { passed: true }, text: 'full transcript must not be copied', resultRef: 'artifact-1' } },
    graphRunId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    nodeRunId: 'node-1',
    attemptId: 'attempt-1',
  })
  assert.match(result.prompt, /role: review/)
  assert.match(result.prompt, /passed/)
  assert.match(result.prompt, /Relevant project decision/)
  assert.doesNotMatch(result.prompt, /full transcript/)
  assert.doesNotMatch(result.prompt, /Unrelated extra/)
  assert.equal(memoryCalls[0].trigger, 'explicit')
  assert.deepEqual(result.context.memoryReferences, ['memory-1'])
  assert.equal(result.context.upstreamReferences[0], 'verify:artifact-1')
})

test('missing optional renderer and Memory use a deterministic bounded baseline', async () => {
  const prepare = createNodeContextPreparer({ maxBytes: 512 })
  const result = await prepare({
    node: agent('explore', { role: 'exploration' }),
    inputs: {},
    upstream: {},
    graphRunId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  })
  assert.match(result.prompt, /role: research/)
  assert.ok(result.context.bytes <= 512)
  assert.deepEqual(result.context.memoryReferences, [])
})
