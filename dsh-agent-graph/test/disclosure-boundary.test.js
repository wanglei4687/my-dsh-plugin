import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentGraphHostComposition, createGraphStore } from '../index.js'

test('current disclosure revocation covers inspect, paging, reopen and historical model handoff', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-disclosure-r4-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const databasePath = join(directory, 'tasks.db')
  const parent = { id: 'parent', session: { id: 'session-a' } }
  const prompts = []
  let producerTaskId = null
  const authorize = event => event.phase !== 'disclosure' || event.graphRunId !== producerTaskId
  const make = () => {
    const ctx = {
      get: () => undefined,
      tools: { get: () => undefined },
      subagents: {
        async startActivation(spec) {
          prompts.push(spec.prompt[0].text)
          return {
            childId: `child-${prompts.length}`,
            result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'done' }] }),
            async dispose() {},
          }
        },
      },
    }
    return createAgentGraphHostComposition({
      ctx,
      config: { enabled: true, databasePath, ownerRoutes: false },
      trusted: {
        authorize,
        authorizeTask: () => true,
        resolveParent: () => parent,
        fallbackRoute: () => ({ adapter: 'host', route: { provider: 'local', model: 'local' }, locality: 'local' }),
        operations: new Map([['secret.produce', {
          readOnly: true, sideEffect: false,
          execute: () => ({ status: 'SUCCEEDED', structured: { payload: 'REVOKED-HISTORY-SECRET' } }),
        }]]),
      },
    })
  }
  const persisted = taskId => {
    const store = createGraphStore({ path: databasePath })
    const result = store.getAttempts(taskId)[0].result.structured.payload
    store.close()
    return result
  }
  const first = make()
  const produced = await first.tasks.run({
    ownerKey: 'owner-a', projectKey: 'project-a', objective: 'history secret producer',
    steps: [{ id: 'execute', objective: 'Produce history secret', type: 'tool', action: 'secret.produce', access: 'read_only' }],
  })
  producerTaskId = produced.taskId
  assert.equal(produced.status, 'COMPLETED')
  const denied = first.tasks.inspect(produced.taskId, { ownerKey: 'owner-a' })
  assert.equal(denied.outputs.execute, null)
  assert.equal(denied.resultDetails.execute.availability, 'unavailable')
  assert.equal(JSON.stringify(denied).includes('REVOKED-HISTORY-SECRET'), false)
  const page = await first.tasks.result(produced.taskId, 'execute', { ownerKey: 'owner-a' })
  assert.equal(page.availability, 'unavailable')
  assert.equal(page.content, undefined)
  assert.equal(page.serializedPage, undefined)
  assert.equal(persisted(produced.taskId), 'REVOKED-HISTORY-SECRET')

  await first.tasks.run({
    ownerKey: 'owner-a', projectKey: 'project-a', objective: 'Use history secret in a managed answer',
    steps: [{ id: 'execute', objective: 'Use history secret evidence', access: 'none' }],
    sessionId: 'session-a',
  })
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].includes('REVOKED-HISTORY-SECRET'), false)
  await first.dispose()

  const reopened = make()
  t.after(() => reopened.dispose())
  const restored = reopened.tasks.inspect(produced.taskId, { ownerKey: 'owner-a' })
  assert.equal(JSON.stringify(restored).includes('REVOKED-HISTORY-SECRET'), false)
  assert.equal(persisted(produced.taskId), 'REVOKED-HISTORY-SECRET')
})
