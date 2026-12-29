import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createGraphStore } from '../dsh-agent-graph/core/store.js'
import { createGraphRuntime } from '../dsh-agent-graph/core/runtime.js'
import { createTaskKernel } from '../dsh-agent-graph/core/task-kernel.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'scripts', 'intelligence.mjs')
const OWNER = 'owner-a'
const GUEST = 'guest'
const SECRET = 'SECRET-OBJECTIVE-FOR-OWNER-B'

function runCli(args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
  })
  assert.equal(result.error, undefined, result.error?.message)
  return result
}

function okJson(args) {
  const result = runCli(args)
  assert.equal(result.status, 0, `expected exit 0 for ${args.join(' ')}, stderr=${result.stderr}`)
  assert.ok(result.stdout.trim(), 'expected JSON on stdout')
  return JSON.parse(result.stdout)
}

function failJson(args, expectedCategory) {
  const result = runCli(args)
  assert.notEqual(result.status, 0, `expected non-zero exit for ${args.join(' ')}`)
  assert.equal(result.stdout, '', `errors must not print partial stdout: ${result.stdout}`)
  const body = JSON.parse(result.stderr)
  assert.equal(body.ok, false)
  assert.equal(typeof body.error?.category, 'string')
  assert.equal(typeof body.error?.code, 'string')
  assert.equal(typeof body.error?.message, 'string')
  if (expectedCategory) assert.equal(body.error.category, expectedCategory)
  return { ...result, body }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function temporaryDirectory(t, prefix) {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

function step(id = 'execute') {
  return { id, type: 'tool', action: 'task.answer', objective: `Run ${id}` }
}

async function createFixture(t) {
  const directory = temporaryDirectory(t, 'dsh-intelligence-cli-')
  const dbPath = join(directory, 'graph.db')
  const store = createGraphStore({ path: dbPath })
  const operations = new Map([['task.answer', {
    readOnly: true,
    sideEffect: false,
    execute: () => ({ status: 'SUCCEEDED', structured: { answer: 42 } }),
  }]])
  const runtime = createGraphRuntime({ store, operations, adapters: {}, authorize: () => true })
  const kernel = createTaskKernel({ runtime, store, authorize: () => true })
  let closed = false
  const close = async () => {
    if (!closed) {
      closed = true
      await runtime.close()
    }
  }
  t.after(close)

  const ready = await kernel.create({ ownerKey: OWNER, objective: 'Ready owner-a task', steps: [step()] })
  const completed = await kernel.run({ ownerKey: OWNER, objective: 'Completed owner-a task', steps: [step()] })
  assert.equal(completed.status, 'COMPLETED')
  const completedNode = store.getNodes(completed.taskId)[0]
  const artifactId = 'artifact-owner-a-1'
  store.putArtifact({
    artifactId,
    identityKey: 'identity-owner-a-1',
    graphRunId: completed.taskId,
    nodeId: completedNode.nodeId,
    value: { answer: 42, full: 'ARTIFACT-PAYLOAD-OWNER-A' },
    createdAt: Date.now(),
  })
  store.updateNode(completed.taskId, completedNode.nodeId, {
    result: { ...completedNode.result, resultRef: artifactId },
    updatedAt: Date.now(),
  })

  const paused = await kernel.create({ ownerKey: OWNER, objective: 'Paused owner-a task', steps: [step('pause-step')] })
  const pausedNode = store.getNodes(paused.taskId)[0]
  store.updateRun(paused.taskId, { status: 'PAUSED', updatedAt: Date.now() })
  store.updateTask(paused.taskId, { phase: 'PAUSED', updatedAt: Date.now() })
  store.updateNode(paused.taskId, pausedNode.nodeId, {
    result: { status: 'SUCCEEDED', text: 'Hello result paging world', availability: 'available', resultType: 'text', contentSize: 25 },
    updatedAt: Date.now(),
  })

  const blockedAcceptance = await kernel.run({ ownerKey: OWNER, objective: 'Blocked acceptance owner-a task', steps: [step('verify-step')] })
  store.updateTask(blockedAcceptance.taskId, {
    phase: 'BLOCKED',
    verification: { overall: 'UNKNOWN', total: 1, counts: {}, results: [] },
    updatedAt: Date.now(),
  })

  const waiting = await kernel.create({ ownerKey: OWNER, objective: 'Waiting owner-a task', steps: [step('wait-step')] })
  const waitingNode = store.getNodes(waiting.taskId)[0]
  store.updateNode(waiting.taskId, waitingNode.nodeId, {
    status: 'BLOCKED',
    approval: { required: true, approved: false, reason: 'owner-approval' },
    updatedAt: Date.now(),
  })
  store.updateRun(waiting.taskId, { status: 'WAITING_APPROVAL', updatedAt: Date.now() })
  store.updateTask(waiting.taskId, { phase: 'WAITING', updatedAt: Date.now() })

  const unknown = await kernel.create({ ownerKey: OWNER, objective: 'Unknown owner-a task', steps: [step('uncertain')] })
  const unknownNode = store.getNodes(unknown.taskId)[0]
  const unknownAttempt = store.createAttempt({
    attemptId: 'attempt-unknown-1',
    graphRunId: unknown.taskId,
    nodeId: unknownNode.nodeId,
    nodeRunId: unknownNode.nodeRunId,
    attemptNumber: 1,
    executionId: 'execution-unknown-1',
    status: 'UNKNOWN',
    failure: { category: 'timeout-unconfirmed', retryable: false },
    startedAt: Date.now(),
  })
  store.updateNode(unknown.taskId, unknownNode.nodeId, {
    status: 'UNKNOWN',
    attemptCount: 1,
    failure: { category: 'timeout-unconfirmed', retryable: false },
    approval: { required: true, approved: false, reason: 'reconcile-unknown-outcome' },
    updatedAt: Date.now(),
  })
  store.updateRun(unknown.taskId, { status: 'UNKNOWN', updatedAt: Date.now() })
  store.updateTask(unknown.taskId, { phase: 'UNKNOWN', updatedAt: Date.now() })

  const failed = await kernel.create({ ownerKey: OWNER, objective: 'Failed owner-a task', steps: [step('fail-step')] })
  store.updateRun(failed.taskId, { status: 'FAILED', updatedAt: Date.now() })
  store.updateTask(failed.taskId, { phase: 'FAILED', updatedAt: Date.now() })

  const other = await kernel.create({ ownerKey: 'owner-b', objective: SECRET, steps: [step('private-step')] })
  const checkpoint = kernel.checkpoint(ready.taskId, { ownerKey: OWNER })

  return {
    directory,
    dbPath,
    store,
    runtime,
    kernel,
    close,
    checkpoint,
    ids: {
      ready: ready.taskId,
      completed: completed.taskId,
      paused: paused.taskId,
      waiting: waiting.taskId,
      unknown: unknown.taskId,
      failed: failed.taskId,
      blockedAcceptance: blockedAcceptance.taskId,
      other: other.taskId,
    },
    completedNodeId: completedNode.nodeId,
    pausedNodeId: pausedNode.nodeId,
    artifactId,
    unknownIdentity: {
      nodeId: unknownNode.nodeId,
      nodeRunId: unknownNode.nodeRunId,
      attemptId: unknownAttempt.attemptId,
    },
  }
}

test('capabilities lists local entrypoints and optional integrations offline', () => {
  const report = okJson(['capabilities'])
  assert.equal(report.offline, true)
  assert.equal(report.network, 'none')
  const exports = report.localEntrypoints.map(item => item.export).filter(Boolean)
  assert.ok(exports.includes('createGraphStore'))
  assert.ok(exports.includes('createGraphRuntime'))
  assert.ok(exports.includes('createTaskKernel'))
  assert.ok(report.localEntrypoints.every(item => item.implemented === true))
  assert.ok(report.optionalIntegrations.length >= 3)
  assert.ok(report.optionalIntegrations.every(item => item.required === false))
  assert.deepEqual(Object.keys(report.usage).sort(),
    ['artifacts', 'backup', 'capabilities', 'checkpoint', 'health', 'inspect', 'recovery', 'result', 'restore', 'tasks'].sort())
  const cliEntry = report.localEntrypoints.find(item => item.id === 'intelligence-cli')
  assert.deepEqual([...cliEntry.commands].sort(), Object.keys(report.usage).sort())

  const bad = failJson(['capabilities', '--db', '/tmp/not-allowed.db'], 'usage')
  assert.equal(bad.status, 2)
})

test('health, tasks, inspect and checkpoint expose owner-scoped state without writes', async t => {
  const fixture = await createFixture(t)
  await fixture.close()
  const { dbPath, ids } = fixture

  const health = okJson(['health', '--db', dbPath, '--owner', OWNER])
  assert.equal(health.database.open, true)
  assert.equal(health.database.integrityCheck, 'ok')
  assert.equal(health.schema.valid, true)
  assert.equal(health.schema.presentTableCount, 7)
  assert.equal(health.counts.tasks, 7)
  assert.equal(health.counts.runs, 7)
  assert.equal(health.summary.UNKNOWN.tasks, 1)
  assert.equal(health.summary.PAUSED.tasks, 1)
  assert.equal(health.summary.WAITING.tasks, 1)
  assert.equal(health.summary.WAITING.runs, 1)
  assert.ok(health.runs.unresolved >= 2)
  assert.ok(!JSON.stringify(health).includes(ids.other))
  assert.ok(!JSON.stringify(health).includes(SECRET))

  const listed = okJson(['tasks', '--db', dbPath, '--owner', OWNER, '--limit', '3'])
  assert.equal(listed.count, 3)
  assert.equal(listed.tasks.length, 3)
  assert.ok(listed.tasks.every(task => task.ownerKey === OWNER))
  assert.ok(!JSON.stringify(listed).includes(SECRET))

  const limitedOne = okJson(['tasks', '--db', dbPath, '--owner', OWNER, '--limit=1'])
  assert.equal(limitedOne.count, 1)

  const inspected = okJson(['inspect', ids.ready, '--db', dbPath, '--owner', OWNER])
  assert.equal(inspected.taskId, ids.ready)
  assert.equal(inspected.status, 'READY')
  assert.equal(inspected.phase, 'READY')
  assert.equal(inspected.objective.text, 'Ready owner-a task')

  const emptyCheckpoint = okJson(['checkpoint', ids.completed, '--db', dbPath, '--owner', OWNER])
  assert.equal(emptyCheckpoint.count, 0)
  assert.deepEqual(emptyCheckpoint.checkpoints, [])
  assert.equal(emptyCheckpoint.latest, null)

  const withCheckpoint = okJson(['checkpoint', ids.ready, '--db', dbPath, '--owner', OWNER])
  assert.equal(withCheckpoint.count, 1)
  assert.equal(withCheckpoint.latest.checkpointId, fixture.checkpoint.checkpointId)
  assert.equal(withCheckpoint.latest.revision, 2)
  assert.equal(withCheckpoint.revision, 2)

  const afterDb = openReadOnlyForTest(dbPath)
  try {
    assert.equal(afterDb.prepare('SELECT revision FROM task_records WHERE task_id = ?').get(ids.ready).revision, 2)
    assert.equal(Number(afterDb.prepare('SELECT COUNT(*) AS n FROM task_checkpoints WHERE task_id = ?').get(ids.ready).n), 1)
  } finally {
    afterDb.close()
  }
})

test('guest and wrong-owner requests get zero disclosure and identical not-found errors', async t => {
  const fixture = await createFixture(t)
  await fixture.close()
  const { dbPath, ids } = fixture
  const missingId = 'task-does-not-exist-000'

  for (const command of ['inspect', 'checkpoint', 'recovery', 'result', 'artifacts']) {
    const extra = command === 'result' ? ['--node', 'private-step'] : []
    const wrongOwner = failJson([command, ids.other, '--db', dbPath, '--owner', GUEST, ...extra])
    const missing = failJson([command, missingId, '--db', dbPath, '--owner', GUEST, ...extra])
    assert.deepEqual(wrongOwner.body, missing.body)
    assert.equal(wrongOwner.body.error.code, 'task-not-found')
    for (const output of [wrongOwner.stdout + wrongOwner.stderr]) {
      assert.ok(!output.includes(ids.other))
      assert.ok(!output.includes(SECRET))
      assert.ok(!output.includes(missingId))
    }
  }

  const wrongB = failJson(['inspect', ids.ready, '--db', dbPath, '--owner', 'owner-b'])
  const missingB = failJson(['inspect', missingId, '--db', dbPath, '--owner', 'owner-b'])
  assert.deepEqual(wrongB.body, missingB.body)

  const guestList = okJson(['tasks', '--db', dbPath, '--owner', GUEST])
  assert.equal(guestList.count, 0)
  assert.deepEqual(guestList.tasks, [])

  const guestHealth = okJson(['health', '--db', dbPath, '--owner', GUEST])
  assert.equal(guestHealth.counts.tasks, 0)
  assert.equal(guestHealth.counts.runs, 0)
  assert.deepEqual(guestHealth.summary.UNKNOWN, { tasks: 0, runs: 0 })
  assert.ok(!JSON.stringify(guestHealth).includes(ids.other))
})

test('recovery reports actual state, attempt/nodeRun identities and API guidance without replay', async t => {
  const fixture = await createFixture(t)
  await fixture.close()
  const { dbPath, ids, unknownIdentity } = fixture

  const readState = () => {
    const db = openReadOnlyForTest(dbPath)
    try {
      return {
        task: db.prepare('SELECT phase, revision, updated_at FROM task_records WHERE task_id = ?').get(ids.unknown),
        run: db.prepare('SELECT status, updated_at FROM graph_runs WHERE graph_run_id = ?').get(ids.unknown),
        attempts: db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE graph_run_id = ?').get(ids.unknown).n,
      }
    } finally {
      db.close()
    }
  }

  const before = readState()
  const recovery = okJson(['recovery', ids.unknown, '--db', dbPath, '--owner', OWNER])
  assert.equal(recovery.status, 'UNKNOWN')
  assert.equal(recovery.executionStatus, 'UNKNOWN')
  assert.equal(recovery.phase, 'UNKNOWN')
  assert.equal(recovery.replayed, false)
  assert.equal(recovery.nextStep.action, 'reconcile')
  assert.match(recovery.nextStep.api, /reconcile/)
  assert.deepEqual(recovery.nextStep.identities, unknownIdentity)
  const reportedNode = recovery.nodes.find(node => node.nodeId === unknownIdentity.nodeId)
  assert.equal(reportedNode.nodeRunId, unknownIdentity.nodeRunId)
  assert.equal(reportedNode.latestAttemptId, unknownIdentity.attemptId)
  assert.ok(recovery.attempts.some(attempt => attempt.attemptId === unknownIdentity.attemptId &&
    attempt.nodeRunId === unknownIdentity.nodeRunId && attempt.status === 'UNKNOWN'))
  assert.deepEqual(readState(), before, 'recovery must not mutate or replay task state')

  const readyRecovery = okJson(['recovery', ids.ready, '--db', dbPath, '--owner', OWNER])
  assert.equal(readyRecovery.nextStep.action, 'start')
  assert.equal(readyRecovery.nextStep.api, 'createTaskKernel.start')

  const pausedRecovery = okJson(['recovery', ids.paused, '--db', dbPath, '--owner', OWNER])
  assert.equal(pausedRecovery.nextStep.action, 'resume')
  assert.equal(pausedRecovery.nextStep.api, 'createTaskKernel.resume')

  const failedRecovery = okJson(['recovery', ids.failed, '--db', dbPath, '--owner', OWNER])
  assert.equal(failedRecovery.nextStep.action, 'retry')
  assert.equal(failedRecovery.nextStep.api, 'createTaskKernel.retry')
  assert.ok(!failedRecovery.nextStep.api.includes('resume'))
  assert.match(failedRecovery.nextStep.guidance, /taskKernel\.retry/)
  assert.doesNotMatch(failedRecovery.nextStep.guidance, /taskKernel\.resume\(taskId/)

  const acceptanceRecovery = okJson(['recovery', ids.blockedAcceptance, '--db', dbPath, '--owner', OWNER])
  assert.equal(acceptanceRecovery.status, 'BLOCKED')
  assert.equal(acceptanceRecovery.executionStatus, 'SUCCEEDED')
  assert.deepEqual(acceptanceRecovery.nextStep.recommendedActions.map(item => item.action).sort(),
    ['repair', 'restart', 'reverify'])
  for (const api of ['taskKernel.reverify', 'taskKernel.repair', 'taskKernel.restart']) {
    assert.ok(acceptanceRecovery.nextStep.guidance.includes(api), `guidance should mention ${api}`)
  }

  const waitingRecovery = okJson(['recovery', ids.waiting, '--db', dbPath, '--owner', OWNER])
  assert.equal(waitingRecovery.nextStep.action, 'approve')
  assert.equal(typeof waitingRecovery.nextStep.identities.nodeId, 'string')
  assert.ok(waitingRecovery.nodes.some(node => node.nodeId === waitingRecovery.nextStep.identities.nodeId &&
    node.nodeRunId === waitingRecovery.nextStep.identities.nodeRunId))
})

test('backup includes uncheckpointed WAL and refuses existing outputs; restore verifies read-only', async t => {
  const fixture = await createFixture(t)
  const { dbPath, ids } = fixture
  const raw = new DatabaseSync(dbPath)
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;')
  raw.exec('PRAGMA wal_checkpoint(TRUNCATE);')
  const walOnly = await fixture.kernel.create({
    ownerKey: OWNER,
    objective: 'WAL-ONLY-COMMITTED-TASK',
    steps: [step('wal-step')],
  })
  assert.ok(statSync(`${dbPath}-wal`).size > 0, 'expected committed frames in WAL')

  const backupPath = join(fixture.directory, 'backup.sqlite3')
  const backupReport = okJson(['backup', '--db', dbPath, '--output', backupPath])
  assert.equal(backupReport.integrityCheck, 'ok')
  assert.equal(backupReport.taskCount, 9)
  assert.equal(backupReport.runCount, 9)
  assert.equal(backupReport.countsMatchStaged, true)
  assert.equal(existsSync(`${backupPath}-wal`), false)

  const backupDb = openReadOnlyForTest(backupPath)
  try {
    assert.equal(backupDb.prepare('SELECT COUNT(*) AS n FROM task_records WHERE task_id = ?').get(walOnly.taskId).n, 1)
  } finally {
    backupDb.close()
  }

  const beforeHash = sha256(backupPath)
  const existing = failJson(['backup', '--db', dbPath, '--output', backupPath], 'output-exists')
  assert.equal(existing.body.error.code, 'destination-exists')
  assert.equal(sha256(backupPath), beforeHash)

  const sidecarDest = join(fixture.directory, 'sidecar-dest.sqlite3')
  writeFileSync(`${sidecarDest}-shm`, 'existing-sidecar')
  failJson(['backup', '--db', dbPath, '--output', sidecarDest], 'output-exists')
  assert.equal(existsSync(sidecarDest), false)
  assert.equal(readFileSync(`${sidecarDest}-shm`, 'utf8'), 'existing-sidecar')

  const restoredPath = join(fixture.directory, 'restored.sqlite3')
  const restored = okJson(['restore', '--backup', backupPath, '--output', restoredPath])
  assert.equal(restored.readOnlyVerification, true)
  assert.equal(restored.integrityCheck, 'ok')
  assert.equal(restored.countsMatch, true)
  assert.deepEqual(restored.restoredCounts, { tasks: 9, runs: 9 })
  assert.deepEqual(restored.backupCounts, restored.restoredCounts)
  assert.equal(sha256(backupPath), beforeHash)

  const restoredInspect = okJson(['inspect', walOnly.taskId, '--db', restoredPath, '--owner', OWNER])
  assert.equal(restoredInspect.objective.text, 'WAL-ONLY-COMMITTED-TASK')
  assert.equal(restoredInspect.taskId, walOnly.taskId)

  const restoredExisting = failJson(['restore', '--backup', backupPath, '--output', restoredPath], 'output-exists')
  assert.equal(restoredExisting.body.error.code, 'destination-exists')
  failJson(['restore', '--backup', backupPath, '--output', backupPath], 'output-exists')

  const restoreSidecarDest = join(fixture.directory, 'restore-sidecar.sqlite3')
  writeFileSync(`${restoreSidecarDest}-journal`, 'keep-me')
  failJson(['restore', '--backup', backupPath, '--output', restoreSidecarDest], 'output-exists')
  assert.equal(existsSync(restoreSidecarDest), false)
  assert.equal(readFileSync(`${restoreSidecarDest}-journal`, 'utf8'), 'keep-me')

  raw.close()
  await fixture.close()
})

test('invalid, missing and non-graph databases fail with classified JSON errors and no file creation', async t => {
  const directory = temporaryDirectory(t, 'dsh-intelligence-bad-db-')
  const garbage = join(directory, 'garbage.db')
  writeFileSync(garbage, 'this is not a sqlite database')
  const garbageBefore = readFileSync(garbage)
  for (const args of [
    ['health', '--db', garbage, '--owner', OWNER],
    ['tasks', '--db', garbage, '--owner', OWNER],
    ['backup', '--db', garbage, '--output', join(directory, 'should-not-exist.db')],
  ]) {
    failJson(args, 'database')
  }
  assert.ok(readFileSync(garbage).equals(garbageBefore))
  assert.equal(existsSync(`${garbage}-wal`), false)
  assert.equal(existsSync(join(directory, 'should-not-exist.db')), false)

  const emptyFile = join(directory, 'empty.db')
  writeFileSync(emptyFile, '')
  const emptyError = failJson(['health', '--db', emptyFile, '--owner', OWNER], 'database')
  assert.equal(emptyError.body.error.code, 'schema-mismatch')
  assert.equal(statSync(emptyFile).size, 0)

  const unrelated = join(directory, 'unrelated.db')
  const unrelatedDb = new DatabaseSync(unrelated)
  unrelatedDb.exec('CREATE TABLE unrelated_only (id TEXT PRIMARY KEY); PRAGMA journal_mode = DELETE;')
  unrelatedDb.close()
  failJson(['tasks', '--db', unrelated, '--owner', OWNER], 'database')
  const unrelatedCheck = new DatabaseSync(unrelated, { readOnly: true })
  try {
    const names = unrelatedCheck.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name)
    assert.deepEqual(names, ['unrelated_only'])
  } finally {
    unrelatedCheck.close()
  }

  const missing = join(directory, 'missing.db')
  const missingResult = failJson(['health', '--db', missing, '--owner', OWNER], 'database')
  assert.equal(missingResult.body.error.code, 'database-not-found')
  assert.equal(existsSync(missing), false)
  failJson(['restore', '--backup', missing, '--output', join(directory, 'restore-out.db')], 'database')

  const corrupt = join(directory, 'corrupt.db')
  writeFileSync(corrupt, Buffer.alloc(8192, 0x5a))
  failJson(['inspect', 'some-task', '--db', corrupt, '--owner', OWNER], 'database')
})

test('read-only result and artifacts reuse kernel views with strict params and no task execution', async t => {
  const fixture = await createFixture(t)
  await fixture.close()
  const { dbPath, ids, completedNodeId, pausedNodeId, artifactId } = fixture

  const readState = () => {
    const db = openReadOnlyForTest(dbPath)
    try {
      return {
        task: db.prepare('SELECT phase, revision, updated_at, lifecycle_json FROM task_records WHERE task_id = ?').get(ids.completed),
        nodes: db.prepare('SELECT node_id, status, result_json, updated_at FROM node_runs WHERE graph_run_id = ?').all(ids.completed),
        attempts: db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE graph_run_id = ?').get(ids.completed).n,
      }
    } finally {
      db.close()
    }
  }
  const before = readState()

  const structuredResult = okJson(['result', ids.completed, '--node', completedNodeId, '--db', dbPath, '--owner', OWNER])
  assert.equal(structuredResult.taskId, ids.completed)
  assert.equal(structuredResult.nodeId, completedNodeId)
  assert.equal(structuredResult.availability, 'available')
  assert.deepEqual(JSON.parse(structuredResult.serializedPage), { answer: 42 })

  const textPage = okJson(['result', '--task', ids.paused, '--node', pausedNodeId, '--db', dbPath, '--owner', OWNER, '--offset', '6', '--limit', '7'])
  assert.equal(textPage.content, 'result ')
  assert.equal(textPage.offset, 6)
  assert.equal(textPage.nextOffset, 13)
  assert.equal(textPage.totalSize, 25)

  const listed = okJson(['artifacts', ids.completed, '--db', dbPath, '--owner', OWNER])
  assert.equal(listed.taskId, ids.completed)
  assert.ok(listed.artifacts.some(item => item.artifactId === artifactId))
  assert.ok(!JSON.stringify(listed).includes('ARTIFACT-PAYLOAD-OWNER-A'), 'artifact list must use kernel artifact views')

  const single = okJson(['artifacts', ids.completed, '--artifact', artifactId, '--db', dbPath, '--owner', OWNER])
  assert.equal(single.artifact.artifactId, artifactId)
  assert.equal(single.artifact.available, true)
  assert.deepEqual(single.artifact.value, { answer: 42, full: 'ARTIFACT-PAYLOAD-OWNER-A' })

  assert.deepEqual(readState(), before, 'result and artifacts reads must not mutate tasks, nodes or attempts')

  const missingNode = failJson(['result', ids.completed, '--node', 'no-such-node', '--db', dbPath, '--owner', OWNER], 'not-found')
  assert.equal(missingNode.body.error.code, 'node-not-found')
  assert.ok(!missingNode.stderr.includes('no-such-node'))

  const missingArtifact = failJson(['artifacts', ids.completed, '--artifact', 'no-such-artifact', '--db', dbPath, '--owner', OWNER], 'not-found')
  assert.equal(missingArtifact.body.error.code, 'artifact-not-found')
  assert.ok(!missingArtifact.stderr.includes('no-such-artifact'))

  for (const args of [
    ['result', '--db', dbPath, '--owner', OWNER, '--node', completedNodeId],
    ['result', ids.completed, '--db', dbPath, '--owner', OWNER],
    ['result', ids.completed, '--db', dbPath, '--owner', OWNER, '--node', completedNodeId, '--offset', '-1'],
    ['result', ids.completed, '--db', dbPath, '--owner', OWNER, '--node', completedNodeId, '--offset', '1.5'],
    ['result', ids.completed, '--db', dbPath, '--owner', OWNER, '--node', completedNodeId, '--limit', '0'],
    ['result', ids.completed, '--db', dbPath, '--owner', OWNER, '--node', completedNodeId, '--limit', '1000001'],
    ['result', ids.completed, '--task', 'other-task', '--db', dbPath, '--owner', OWNER, '--node', completedNodeId],
    ['artifacts', ids.completed, '--db', dbPath, '--owner', OWNER, '--limit', '101'],
    ['artifacts', ids.completed, '--db', dbPath, '--owner', OWNER, '--artifact', artifactId, '--limit', '5'],
  ]) {
    const failure = failJson(args, 'usage')
    assert.equal(failure.status, 2)
    assert.equal(failure.body.error.code, 'invalid-arguments')
  }
})

test('legacy task schema remains backupable and migrates additively through the runtime reader', async t => {
  const fixture = await createFixture(t)
  await fixture.close()
  const legacyPath = join(fixture.directory, 'legacy-without-lifecycle.db')
  copyFileSync(fixture.dbPath, legacyPath)
  const legacyDb = new DatabaseSync(legacyPath)
  legacyDb.exec('ALTER TABLE task_records DROP COLUMN lifecycle_json')
  legacyDb.close()

  const health = okJson(['health', '--db', legacyPath, '--owner', OWNER])
  assert.equal(health.database.integrityCheck, 'ok')
  const backup = okJson(['backup', '--db', legacyPath, '--output', join(fixture.directory, 'legacy-backup.db')])
  assert.equal(backup.integrityCheck, 'ok')
  const listed = okJson(['tasks', '--db', legacyPath, '--owner', OWNER])
  assert.ok(listed.count > 0)
  const migrated = new DatabaseSync(legacyPath, { readOnly: true })
  try {
    assert.ok(migrated.prepare('PRAGMA table_info(task_records)').all().some(column => column.name === 'lifecycle_json'))
  } finally {
    migrated.close()
  }
})

test('explicit absolute paths and valid limits are enforced with usage classification', async t => {
  const directory = temporaryDirectory(t, 'dsh-intelligence-usage-')
  const dbPath = join(directory, 'graph.db')
  const fixtureStore = createGraphStore({ path: dbPath })
  fixtureStore.close()

  for (const args of [
    ['health', '--db', 'relative.db', '--owner', OWNER],
    ['health', '--db', dbPath],
    ['tasks', '--db', dbPath, '--owner', OWNER, '--limit', '0'],
    ['tasks', '--db', dbPath, '--owner', OWNER, '--limit', '101'],
    ['tasks', '--db', dbPath, '--owner', OWNER, '--limit', 'abc'],
    ['tasks', '--db', dbPath, '--owner', OWNER, '--unknown', 'x'],
    ['inspect', '--db', dbPath, '--owner', OWNER],
    ['backup', '--db', dbPath],
    ['restore', '--backup', dbPath, '--output', 'relative-out.db'],
    [],
  ]) {
    const failure = failJson(args, 'usage')
    assert.equal(failure.body.error.code, 'invalid-arguments')
  }
})

function openReadOnlyForTest(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  db.exec('PRAGMA query_only = ON')
  return db
}
