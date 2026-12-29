import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { boundResultContent, canonicalResultValue } from '../core/results.js'
import { fixture } from './helpers.js'

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-result-r4-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return join(directory, 'tasks.db')
}

function managed(store, operations) {
  const graph = fixture({ store, operations })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  return { ...graph, tasks }
}

async function readAll(tasks, taskId, nodeId) {
  let offset = 0
  let content = ''
  for (let pages = 0; pages < 100; pages++) {
    const page = await tasks.result(taskId, nodeId, { ownerKey: 'owner-a', offset, limit: 65_536 })
    content += page.content ?? page.serializedPage ?? ''
    if (page.nextOffset === null) return content
    assert.ok(page.nextOffset > offset)
    offset = page.nextOffset
  }
  throw new Error('paging did not terminate')
}

test('large Task inspection is bounded while canonical text pages survive reopen', async t => {
  const path = temporary(t)
  const text = '汉语🙂'.repeat(60_000)
  const make = () => managed(createGraphStore({ path }), new Map([['large.result', {
    readOnly: true, sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', text }),
  }]]))
  const first = make()
  const completed = await first.tasks.run({
    ownerKey: 'owner-a', objective: 'Produce large text',
    steps: [{ id: 'execute', objective: 'Produce text', type: 'tool', action: 'large.result', access: 'read_only' }],
  })
  assert.equal(completed.status, 'COMPLETED')
  const serialized = JSON.stringify(completed)
  assert.ok(Buffer.byteLength(serialized, 'utf8') < 300_000, String(Buffer.byteLength(serialized, 'utf8')))
  assert.equal(completed.attempts[0].result.text, undefined)
  assert.equal(completed.nodes[0].result.text, undefined)
  assert.equal(completed.resultDetails.execute.content, null)
  assert.ok(completed.resultDetails.execute.preview.nextOffset > 0)
  assert.equal(completed.resultDetails.execute.contentSize, Buffer.byteLength(text, 'utf8'))
  assert.equal(await readAll(first.tasks, completed.taskId, 'execute'), text)
  assert.ok(JSON.stringify(first.tasks.list({ ownerKey: 'owner-a' })).length < 100_000)
  await first.tasks.close()

  const second = make()
  t.after(() => second.tasks.close())
  const reopened = second.tasks.inspect(completed.taskId, { ownerKey: 'owner-a' })
  assert.ok(Buffer.byteLength(JSON.stringify(reopened), 'utf8') < 300_000)
  assert.equal(await readAll(second.tasks, completed.taskId, 'execute'), text)
})

test('legacy oversized duplicated blocks are bounded on inspection and page canonical legacy text', async t => {
  const path = temporary(t)
  const first = managed(createGraphStore({ path }), new Map([['large.result', {
    readOnly: true, sideEffect: false, execute: () => ({ status: 'SUCCEEDED', text: 'small' }),
  }]]))
  const completed = await first.tasks.run({
    ownerKey: 'owner-a', objective: 'Legacy large result',
    steps: [{ id: 'execute', objective: 'Produce text', type: 'tool', action: 'large.result', access: 'read_only' }],
  })
  await first.tasks.close()
  const legacyText = '界🙂'.repeat(300_000)
  const db = new DatabaseSync(path)
  const legacy = {
    text: legacyText,
    structured: null,
    blocks: [{ type: 'text', text: legacyText }, { type: 'text', text: legacyText }],
    availability: 'available', resultOmitted: false, outcome: 'SUCCEEDED',
  }
  db.prepare('UPDATE node_runs SET result_json = ? WHERE graph_run_id = ?').run(JSON.stringify(legacy), completed.taskId)
  db.prepare('UPDATE attempts SET result_json = ? WHERE graph_run_id = ?').run(JSON.stringify(legacy), completed.taskId)
  db.close()

  const second = managed(createGraphStore({ path }), new Map())
  t.after(() => second.tasks.close())
  const inspected = second.tasks.inspect(completed.taskId, { ownerKey: 'owner-a' })
  assert.ok(Buffer.byteLength(JSON.stringify(inspected), 'utf8') < 300_000)
  assert.equal(await readAll(second.tasks, completed.taskId, 'execute'), legacyText)
})

test('omitted required upstream content blocks writes and authorized restoration continues once', async t => {
  const path = temporary(t)
  let writes = 0
  const make = () => managed(createGraphStore({ path }), new Map([
    ['large.result', {
      readOnly: true, sideEffect: false,
      execute: () => ({ status: 'SUCCEEDED', structured: { payload: 'x'.repeat(1_000_100) } }),
    }],
    ['downstream.write', {
      sideEffect: true, safety: 'irreversible',
      execute: () => { writes++; return { status: 'SUCCEEDED', structured: { written: true } } },
    }],
  ]))
  const first = make()
  const blocked = await first.tasks.run({
    ownerKey: 'owner-a', objective: 'Consume required evidence',
    steps: [
      { id: 'upstream', objective: 'Produce evidence', type: 'tool', action: 'large.result', access: 'read_only' },
      { id: 'write', objective: 'Write evidence', type: 'tool', action: 'downstream.write', access: 'write', resources: ['external:write'], dependsOn: ['upstream'], inputs: { evidence: { from: 'upstream' } } },
    ],
  })
  assert.notEqual(blocked.status, 'COMPLETED')
  assert.equal(writes, 0)
  assert.equal(blocked.nodes.find(node => node.nodeId === 'write').approval.reason, 'upstream-result-unavailable:upstream')
  await first.tasks.close()

  const second = make()
  t.after(() => second.tasks.close())
  const reopened = second.tasks.inspect(blocked.taskId, { ownerKey: 'owner-a' })
  assert.notEqual(reopened.status, 'COMPLETED')
  assert.equal(writes, 0)
  const upstream = reopened.nodes.find(node => node.nodeId === 'upstream')
  const attempt = reopened.attempts.find(candidate => candidate.nodeId === 'upstream')
  const restored = await second.tasks.reconcile(blocked.taskId, 'upstream', {
    ownerKey: 'owner-a', nodeRunId: upstream.nodeRunId, attemptId: attempt.attemptId,
    outcome: { status: 'SUCCEEDED', structured: { payload: 'authorized restored evidence' } },
  })
  assert.equal(restored.status, 'COMPLETED')
  assert.equal(writes, 1)
})


test('exact, oversized and mixed results share one UTF-8-safe content allowance', () => {
  const exact = 'a'.repeat(999_996) + '🙂'
  const exactBound = boundResultContent({ status: 'SUCCEEDED', text: exact })
  assert.equal(Buffer.byteLength(exactBound.text, 'utf8'), 1_000_000)
  assert.equal(exactBound.text, exact)
  assert.equal(exactBound.truncated, false)
  assert.equal(exactBound.persistedContentSize, 1_000_000)

  const oversized = boundResultContent({ status: 'SUCCEEDED', text: `${exact}x` })
  assert.equal(oversized.contentSize, 1_000_001)
  assert.equal(oversized.persistedContentSize, 1_000_000)
  assert.equal(oversized.truncated, true)
  assert.equal(oversized.text.endsWith('🙂'), true)
  assert.equal(oversized.omittedContent[0].representation, 'text')

  const mixed = boundResultContent({
    status: 'SUCCEEDED', text: 'meaningful text',
    structured: { zero: 0, false: false },
    blocks: [{ type: 'text', text: 'meaningful text' }, { type: 'structured', structured: { zero: 0, false: false } }],
  })
  assert.equal(mixed.text, 'meaningful text')
  assert.deepEqual(mixed.structured, { zero: 0, false: false })
  assert.equal(mixed.blocks.length, 2)
  assert.deepEqual(canonicalResultValue(mixed), [
    { type: 'text', text: 'meaningful text' },
    { type: 'structured', structured: { zero: 0, false: false } },
  ])
})


test('an omitted inline result with a valid reference remains eligible for dependent execution', async t => {
  let writes = 0
  const current = managed(createGraphStore(), new Map([
    ['large.result', {
      readOnly: true, sideEffect: false,
      execute: () => ({
        status: 'SUCCEEDED', resultRef: 'artifact-reference', resultOmitted: true,
        text: 'STALE-OMITTED-SECRET', structured: { stale: 'STALE-OMITTED-SECRET' },
        blocks: [{ type: 'text', text: 'STALE-OMITTED-SECRET' }, { type: 'artifact', reference: 'artifact-reference' }],
      }),
    }],
    ['downstream.write', {
      sideEffect: true, safety: 'irreversible',
      execute: ({ inputs }) => {
        writes++
        assert.equal(inputs.evidence.resultRef, 'artifact-reference')
        assert.equal(inputs.evidence.text ?? null, null)
        assert.equal(inputs.evidence.structured ?? null, null)
        assert.equal(JSON.stringify(inputs).includes('STALE-OMITTED-SECRET'), false)
        return { status: 'SUCCEEDED', structured: { written: true } }
      },
    }],
  ]))
  t.after(() => current.tasks.close())
  const result = await current.tasks.run({
    ownerKey: 'owner-a', objective: 'Use reference-only evidence',
    steps: [
      { id: 'upstream', objective: 'Produce reference', type: 'tool', action: 'large.result', access: 'read_only' },
      { id: 'write', objective: 'Consume reference', type: 'tool', action: 'downstream.write', access: 'write', resources: ['external:write'], dependsOn: ['upstream'], inputs: { evidence: { from: 'upstream' } } },
    ],
  })
  assert.equal(result.status, 'COMPLETED')
  assert.equal(writes, 1)
  const persisted = current.store.getNode(result.taskId, 'upstream').result
  assert.equal(persisted.resultOmitted, true)
  assert.equal(persisted.text, null)
  assert.equal(persisted.structured, null)
  assert.equal(JSON.stringify(persisted).includes('STALE-OMITTED-SECRET'), false)
})
