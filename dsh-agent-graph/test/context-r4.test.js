import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assertRequiredUpstreamAvailable,
  createNodeContextPreparer,
  createMemorySearch,
  createTaskHistoryCandidates,
} from '../core/context.js'
import { agent } from './helpers.js'

const graphRunId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const omitted = Symbol('omitted')

function requestFor(result) {
  return {
    node: agent('consume', {
      access: 'write',
      inputs: { required: { from: 'produce' } },
    }),
    inputs: { required: result === omitted ? false : result },
    upstream: result === omitted ? {} : { produce: result },
    graphRunId,
  }
}

test('required upstream preparation rejects omitted, null, unavailable and invalid data', async t => {
  const cyclic = { status: 'SUCCEEDED', structured: {} }
  cyclic.structured.self = cyclic.structured
  const cases = [
    ['omitted', omitted, 'omitted'],
    ['null', null, 'null'],
    ['unavailable', { status: 'SUCCEEDED', availability: 'unavailable', text: 'secret-unavailable' }, 'unavailable'],
    ['failed', { status: 'FAILED', text: 'secret-failed' }, 'unavailable'],
    ['missing content', { status: 'SUCCEEDED', structured: null, blocks: [] }, 'invalid'],
    ['invalid reference', { status: 'SUCCEEDED', blocks: [{ type: 'artifact', reference: '' }] }, 'invalid'],
    ['invalid structured data', cyclic, 'invalid'],
  ]
  const prepare = createNodeContextPreparer({ maxBytes: 4096 })
  for (const [name, result, reason] of cases) {
    await t.test(name, async () => {
      await assert.rejects(prepare(requestFor(result)), error => {
        assert.equal(error.code, 'required-upstream-unavailable')
        assert.equal(error.retryable, false)
        assert.equal(error.details.nodeId, 'consume')
        assert.equal(error.details.inputs[0].input, 'required')
        assert.equal(error.details.inputs[0].upstreamId, 'produce')
        assert.equal(error.details.inputs[0].reason, reason)
        assert.match(error.details.recoveryAction, /reconcile|rerun|repair/)
        assert.doesNotMatch(JSON.stringify(error.details), /secret-/)
        return true
      })
    })
  }
})

test('required upstream preparation accepts falsy, explicitly empty and reference results', async t => {
  const cases = [
    ['false', false, /false/],
    ['zero', 0, /0/],
    ['structured false', { status: 'SUCCEEDED', structured: false }, /"structured":false/],
    ['structured zero', { status: 'SUCCEEDED', structured: 0 }, /"structured":0/],
    ['empty', { status: 'SUCCEEDED', availability: 'empty', text: '', structured: null, blocks: [] }, /"availability":"empty"/],
    ['artifact reference', { status: 'SUCCEEDED', resultRef: 'artifact-1' }, /artifact-1/],
    ['file reference', { status: 'SUCCEEDED', blocks: [{ type: 'file', reference: 'src/result.js' }] }, /src\/result\.js/],
  ]
  const prepare = createNodeContextPreparer({ maxBytes: 4096 })
  for (const [name, result, expected] of cases) {
    await t.test(name, async () => {
      const prepared = await prepare(requestFor(result))
      assert.match(prepared.prompt, expected)
      assert.doesNotMatch(prepared.prompt, /\[unavailable\]/)
    })
  }
})

test('exported availability checks support runtime Maps without conflating falsy values with omission', () => {
  const node = agent('consume', {
    inputs: {
      decision: { from: 'decision' },
      count: { from: 'count' },
      initial: { from: 'input' },
    },
  })
  assert.doesNotThrow(() => assertRequiredUpstreamAvailable({
    node,
    upstream: new Map([
      ['decision', { status: 'SUCCEEDED', structured: false }],
      ['count', { status: 'SUCCEEDED', structured: 0 }],
    ]),
  }))
  assert.throws(() => assertRequiredUpstreamAvailable({ node, upstream: new Map() }),
    error => error.code === 'required-upstream-unavailable' && error.details.inputs.length === 2)
})

test('task history keeps relevant outputs from every node, including current tasks and falsy canonical values', () => {
  const tasks = [
    {
      taskId: 'current-task', ownerKey: 'owner-a', projectKey: 'project-a', updatedAt: 10,
      objective: { text: 'Cache authorization decisions' },
    },
    {
      taskId: 'historical-task', ownerKey: 'owner-a', projectKey: 'project-a', updatedAt: 9,
      objective: { text: 'Cache authorization decisions' },
    },
  ]
  const inspections = {
    'current-task': { nodes: [
      { nodeId: 'zero', updatedAt: 10, result: { status: 'SUCCEEDED', structured: 0, resultRef: 'artifact-zero' } },
    ] },
    'historical-task': { nodes: [
      { nodeId: 'summary', result: { status: 'SUCCEEDED', text: 'A summary does not replace later canonical outputs.' } },
      { nodeId: 'false', result: { status: 'SUCCEEDED', structured: false, resultRef: 'artifact-false' } },
      { nodeId: 'empty', result: { status: 'SUCCEEDED', availability: 'empty', text: '', structured: null, blocks: [] } },
    ] },
  }
  const candidates = createTaskHistoryCandidates({ tasks, inspect: taskId => inspections[taskId], query: 'cache' })
  assert.deepEqual(candidates.map(candidate => candidate.provenance.nodeId), ['zero', 'summary', 'false', 'empty'])
  assert.equal(candidates[0].content, 0)
  assert.equal(candidates[2].content, false)
  assert.equal(candidates[3].content, '')
  assert.deepEqual(candidates[0].provenance, {
    taskId: 'current-task', nodeId: 'zero', resultRef: 'artifact-zero', status: 'SUCCEEDED',
  })
  assert.deepEqual(candidates[0].scope, { ownerKey: 'owner-a', projectKey: 'project-a' })
  assert.equal(candidates[0].sourceRef, 'current-task')
  assert.equal(candidates[0].recoveryRef, 'current-task')
})

test('knowledge candidates retain empty evidence and omit unavailable placeholders', async () => {
  const prepare = createNodeContextPreparer({
    maxBytes: 4096,
    knowledgeSearch: async () => ({
      candidates: [
        { id: 'false', content: false },
        { id: 'zero', content: 0 },
        { id: 'empty', content: '' },
        { id: 'missing', content: undefined },
      ],
      sources: [{ source: 'task-history', status: 'ok', count: 3 }],
    }),
  })
  const result = await prepare({
    node: agent('history'),
    inputs: {},
    upstream: {},
    task: { taskId: 'task-a', ownerKey: 'owner-a', objective: 'Retrieve cache history' },
    graphRunId,
  })
  assert.match(result.prompt, /- \[false\] false/)
  assert.match(result.prompt, /- \[zero\] 0/)
  assert.match(result.prompt, /- \[empty\] /)
  assert.doesNotMatch(result.prompt, /missing|\[unavailable\]/)
  assert.deepEqual(result.context.memoryReferences, ['false', 'zero', 'empty'])
})

test('budget errors expose bounded sanitized structured diagnostics after optional evidence is removed', async () => {
  const secret = 'PRIVATE-OBJECTIVE-MUST-NOT-ENTER-ERROR-DETAILS'
  const prepare = createNodeContextPreparer({
    maxBytes: 1,
    references: ['OPTIONAL-REFERENCE-' + 'x'.repeat(4000)],
    constraints: ['mandatory constraint ' + 'c'.repeat(1000)],
    acceptance: ['mandatory acceptance ' + 'a'.repeat(1000)],
    memorySearch: async () => ({ memories: [{ id: 'optional-memory', content: 'm'.repeat(4000) }] }),
    resolveExecution: () => ({ agent: {} }),
  })
  await assert.rejects(prepare({
    node: agent('budget', {
      objective: secret,
      requirements: { memory: { query: 'optional', limit: 1 } },
    }),
    inputs: {},
    upstream: {},
    graphRunId,
  }), error => {
    assert.equal(error.code, 'context-budget-exceeded')
    assert.equal(error.retryable, false)
    const details = error.details
    assert.equal(details.availableBytes, 1)
    assert.ok(Number.isSafeInteger(details.requiredBytes) && details.requiredBytes > 1)
    assert.ok(details.oversizedSections.length > 0 && details.oversizedSections.length <= 3)
    assert.ok(details.oversizedSectionCount >= details.oversizedSections.length)
    assert.equal(details.omittedSectionCount, details.oversizedSectionCount - details.oversizedSections.length)
    assert.match(details.recoveryAction, /increase|reduce/)
    for (const section of details.oversizedSections) {
      assert.ok(section.section.length <= 128)
      assert.ok(section.source.length <= 200)
      assert.ok(Number.isSafeInteger(section.bytes) && section.bytes >= 0)
      assert.ok(!['references', 'currentState', 'memory'].includes(section.section))
    }
    assert.doesNotMatch(error.message, /PRIVATE-OBJECTIVE/)
    assert.doesNotMatch(JSON.stringify(details), /PRIVATE-OBJECTIVE|OPTIONAL-REFERENCE|optional-memory/)
    return true
  })
})


test('explicit Memory recall inherits task and node local-only restrictions', async () => {
  for (const source of ['task', 'node']) {
    const calls = []
    const ctx = {
      tools: {
        get: name => name === 'memory_search' ? {
          execute: async (args, execution) => { calls.push({ args, execution }); return { memories: [] } },
        } : undefined,
      },
    }
    const prepare = createNodeContextPreparer({
      memorySearch: createMemorySearch({ ctx }),
      resolveExecution: () => ({ agent: { id: 'agent-a' } }),
    })
    await prepare({
      node: agent('execute', {
        access: 'none',
        requirements: {
          memory: { query: 'private query', scope: 'global' },
          ...(source === 'node' ? { localOnly: true } : {}),
        },
      }),
      task: { authorization: { localOnly: source === 'task' } },
      graphRunId,
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].args.localOnly, true)
    assert.equal(calls[0].args.query, 'private query')
    assert.equal(calls[0].args.trigger, 'explicit')
  }
})
