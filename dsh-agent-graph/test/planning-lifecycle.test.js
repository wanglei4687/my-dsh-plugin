import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentGraphHostComposition, createGraphStore } from '../index.js'

test('composition disposal during managed parent resolution prevents late planning tasks and activations', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-planning-close-r4-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const databasePath = join(directory, 'tasks.db')
  let resolveParent
  let parentCalls = 0
  let activations = 0
  const pendingParent = new Promise(resolve => { resolveParent = resolve })
  const ctx = {
    get: () => null,
    tools: { get: () => null },
    subagents: { startActivation: () => { activations++; throw new Error('unexpected activation') } },
  }
  const composition = createAgentGraphHostComposition({
    ctx,
    config: { enabled: true, databasePath, modelPlanning: true, ownerRoutes: false },
    trusted: {
      authorize: () => true,
      authorizeTask: () => true,
      resolveParent: () => { parentCalls++; return pendingParent },
    },
  })
  const creating = composition.tasks.create({
    ownerKey: 'owner-a',
    objective: 'Research two independent topics and synthesize a detailed report',
    sessionId: 'session-a',
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(parentCalls, 1)
  const disposing = composition.dispose()
  resolveParent(null)
  await assert.rejects(creating)
  await disposing
  assert.equal(activations, 0)
  await assert.rejects(composition.tasks.create({ ownerKey: 'owner-a', objective: 'Research another topic' }), error => error.code === 'runtime-closed')
  assert.equal(parentCalls, 1)
  const store = createGraphStore({ path: databasePath })
  t.after(() => store.close())
  assert.equal(store.listRuns().length, 0)
  await composition.dispose()
})
