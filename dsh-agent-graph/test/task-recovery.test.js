import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createGraphStore } from '../core/store.js'
import { createTaskKernel } from '../core/task-kernel.js'
import { fixture } from './helpers.js'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(check, timeout = 5000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = check()
    if (value) return value
    await delay(10)
  }
  throw new Error('fixture timeout')
}

test('a killed writer reopens as exact-identity recoverable UNKNOWN without replay', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-interrupt-r4-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const databasePath = join(directory, 'tasks.db')
  const marker = join(directory, 'writes.txt')
  const runtimeUrl = new URL('../core/runtime.js', import.meta.url).href
  const storeUrl = new URL('../core/store.js', import.meta.url).href
  const taskUrl = new URL('../core/task-kernel.js', import.meta.url).href
  const source = `
    import { appendFileSync } from 'node:fs'
    import { createGraphRuntime } from ${JSON.stringify(runtimeUrl)}
    import { createGraphStore } from ${JSON.stringify(storeUrl)}
    import { createTaskKernel } from ${JSON.stringify(taskUrl)}
    const store = createGraphStore({ path: ${JSON.stringify(databasePath)} })
    const runtime = createGraphRuntime({ store, authorize: () => true, operations: new Map([['fixture.write', {
      sideEffect: true, safety: 'irreversible',
      execute() { appendFileSync(${JSON.stringify(marker)}, 'write\\n'); return new Promise(() => {}) },
    }]]) })
    const tasks = createTaskKernel({ runtime, store, authorize: () => true })
    const created = await tasks.create({ ownerKey: 'owner-a', objective: 'Interrupt a write', steps: [{
      id: 'execute', objective: 'Write and wait', type: 'tool', action: 'fixture.write', access: 'write', resources: ['external:write'],
    }], policy: { timeoutMs: 600000 } })
    console.log(JSON.stringify({ taskId: created.taskId }))
    await tasks.start(created.taskId, { ownerKey: 'owner-a' })
  `
  const child = spawn(process.execPath, ['--input-type=module', '--eval', source], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  let exited = false
  child.once('exit', () => { exited = true })
  t.after(() => { if (!exited) child.kill('SIGKILL') })
  let output = ''
  const taskId = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`child fixture timeout: ${stderr}`)), 5000)
    child.stdout.on('data', chunk => {
      output += chunk
      const line = output.split('\n').find(value => value.trim())
      if (!line) return
      clearTimeout(timeout)
      try { resolve(JSON.parse(line).taskId) } catch (error) { reject(error) }
    })
    child.once('error', reject)
  })
  await waitFor(() => {
    const db = new DatabaseSync(databasePath, { readOnly: true })
    try { return db.prepare("SELECT status FROM attempts WHERE graph_run_id = ? AND status = 'RUNNING'").get(taskId) } finally { db.close() }
  })
  child.kill('SIGKILL')
  await new Promise(resolve => child.once('exit', resolve))
  exited = true
  assert.equal(readFileSync(marker, 'utf8'), 'write\n')

  const graph = fixture({ store: createGraphStore({ path: databasePath }), operations: new Map([['fixture.write', {
    sideEffect: true, safety: 'irreversible', execute: () => { throw new Error('must not replay') },
  }]]) })
  const tasks = createTaskKernel({ runtime: graph.runtime, store: graph.store, authorize: () => true })
  t.after(() => tasks.close())
  const interrupted = tasks.inspect(taskId, { ownerKey: 'owner-a' })
  assert.equal(interrupted.status, 'UNKNOWN')
  assert.equal(interrupted.nodes[0].status, 'UNKNOWN')
  assert.equal(interrupted.attempts[0].status, 'UNKNOWN')
  assert.equal(interrupted.availableActions.reconcile, true)
  assert.equal(interrupted.availableActions.resume, false)
  await assert.rejects(tasks.pause(taskId, { ownerKey: 'owner-a' }), error => error.code === 'invalid-task-transition')
  await assert.rejects(tasks.reconcile(taskId, null, { ownerKey: 'owner-a' }), error => error.code === 'reconciliation-required')
  const durable = JSON.stringify(tasks.inspect(taskId, { ownerKey: 'owner-a' }))
  await assert.rejects(tasks.reconcile(taskId, 'execute', {
    ownerKey: 'owner-a', outcome: { status: 'SUCCEEDED', structured: { answer: 42 } },
  }), error => error.code === 'invalid-reconciliation')
  await assert.rejects(tasks.reconcile(taskId, 'execute', {
    ownerKey: 'owner-a', nodeRunId: 'wrong-node-run', attemptId: 'wrong-attempt', outcome: { status: 'SUCCEEDED', structured: { answer: 42 } },
  }), error => error.code === 'invalid-reconciliation')
  assert.equal(JSON.stringify(tasks.inspect(taskId, { ownerKey: 'owner-a' })), durable)

  const recovered = await tasks.reconcile(taskId, 'execute', {
    ownerKey: 'owner-a',
    nodeRunId: interrupted.nodes[0].nodeRunId,
    attemptId: interrupted.attempts[0].attemptId,
    outcome: { status: 'SUCCEEDED', structured: { answer: 42 } },
  })
  assert.equal(recovered.status, 'COMPLETED')
  assert.equal(recovered.outputs.execute.answer, 42)
  assert.equal(recovered.attempts.some(attempt => attempt.status === 'RUNNING'), false)
  assert.equal(readFileSync(marker, 'utf8'), 'write\n')
})
