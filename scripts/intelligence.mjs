import { DatabaseSync, backup } from 'node:sqlite'
import { chmodSync, linkSync, lstatSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createGraphStore } from '../dsh-agent-graph/core/store.js'
import { createGraphRuntime } from '../dsh-agent-graph/core/runtime.js'
import { createTaskKernel } from '../dsh-agent-graph/core/task-kernel.js'
import { createCapabilityCatalog } from '../dsh-agent-graph/core/capabilities.js'

const REQUIRED_COLUMNS = {
  graph_runs: ['graph_run_id', 'graph_id', 'graph_version', 'revision', 'mode', 'status', 'session_id', 'definition_json', 'replan_count', 'created_at', 'updated_at'],
  node_runs: ['graph_run_id', 'node_id', 'node_run_id', 'status', 'attempt_count', 'result_json', 'failure_json', 'approval_json', 'updated_at'],
  attempts: ['attempt_id', 'graph_run_id', 'node_id', 'node_run_id', 'attempt_number', 'execution_id', 'status', 'result_json', 'failure_json', 'started_at', 'ended_at'],
  graph_events: ['event_id', 'graph_run_id', 'node_run_id', 'attempt_id', 'type', 'occurred_ms', 'data_json'],
  artifacts: ['artifact_id', 'identity_key', 'graph_run_id', 'node_id', 'value_json', 'created_at'],
  task_records: ['task_id', 'parent_task_id', 'root_task_id', 'owner_key', 'project_key', 'objective_json', 'constraints_json', 'acceptance_json', 'inputs_json', 'plan_json', 'budget_json', 'authorization_json', 'phase', 'repair_count', 'revision', 'verification_json', 'created_at', 'updated_at'],
  task_checkpoints: ['checkpoint_id', 'task_id', 'revision', 'state_json', 'created_at'],
}
const REQUIRED_TABLES = Object.freeze(Object.keys(REQUIRED_COLUMNS))
const SIDECAR_SUFFIXES = Object.freeze(['', '-wal', '-shm', '-journal'])

const COMMAND_SPECS = Object.freeze({
  capabilities: { flags: [], required: [] },
  health: { flags: ['db', 'owner'], required: ['db', 'owner'] },
  tasks: { flags: ['db', 'owner', 'limit'], required: ['db', 'owner'], defaultLimit: 50 },
  inspect: { flags: ['db', 'owner'], required: ['db', 'owner'], task: true },
  checkpoint: { flags: ['db', 'owner', 'limit'], required: ['db', 'owner'], task: true, defaultLimit: 20 },
  recovery: { flags: ['db', 'owner'], required: ['db', 'owner'], task: true },
  result: { flags: ['db', 'owner', 'task', 'node', 'offset', 'limit'], required: ['db', 'owner', 'node'], taskOptional: true },
  artifacts: { flags: ['db', 'owner', 'task', 'artifact', 'offset', 'limit'], required: ['db', 'owner'], taskOptional: true },
  backup: { flags: ['db', 'output'], required: ['db', 'output'] },
  restore: { flags: ['backup', 'output'], required: ['backup', 'output'] },
})

const COMMAND_USAGE = Object.freeze({
  capabilities: 'node scripts/intelligence.mjs capabilities',
  health: 'node scripts/intelligence.mjs health --db /abs/graph.db --owner OWNER_KEY',
  tasks: 'node scripts/intelligence.mjs tasks --db /abs/graph.db --owner OWNER_KEY [--limit N]',
  inspect: 'node scripts/intelligence.mjs inspect TASK_ID --db /abs/graph.db --owner OWNER_KEY',
  checkpoint: 'node scripts/intelligence.mjs checkpoint TASK_ID --db /abs/graph.db --owner OWNER_KEY',
  recovery: 'node scripts/intelligence.mjs recovery TASK_ID --db /abs/graph.db --owner OWNER_KEY',
  result: 'node scripts/intelligence.mjs result TASK_ID --node NODE_ID --db /abs/graph.db --owner OWNER_KEY [--offset N] [--limit N] (or --task TASK_ID)',
  artifacts: 'node scripts/intelligence.mjs artifacts TASK_ID --db /abs/graph.db --owner OWNER_KEY [--artifact ARTIFACT_ID] [--offset N] [--limit N] (or --task TASK_ID)',
  backup: 'node scripts/intelligence.mjs backup --db /abs/graph.db --output /abs/new-backup.db',
  restore: 'node scripts/intelligence.mjs restore --backup /abs/backup.db --output /abs/new-restored.db',
})

class CliError extends Error {
  constructor(category, code, message, exitCode = 1) {
    super(message)
    this.name = 'CliError'
    this.category = category
    this.code = code
    this.exitCode = exitCode
  }
}

const usageError = message => new CliError('usage', 'invalid-arguments', message, 2)

function absolutePath(value, flag) {
  if (typeof value !== 'string' || !value || !isAbsolute(value) || value.includes('\0')) {
    throw usageError(`${flag} must be an explicit absolute path`)
  }
  return resolve(value)
}

function parseLimit(value, fallback) {
  if (value === undefined) return fallback
  if (!/^[1-9]\d*$/.test(value)) throw usageError('--limit must be an integer between 1 and 100')
  const limit = Number(value)
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw usageError('--limit must be an integer between 1 and 100')
  }
  return limit
}

function parseBoundedInteger(value, { min, max, fallback, flag }) {
  if (value === undefined) return fallback
  const pattern = min === 0 ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/
  if (!pattern.test(value)) throw usageError(`--${flag} must be an integer between ${min} and ${max}`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw usageError(`--${flag} must be an integer between ${min} and ${max}`)
  }
  return parsed
}

export function parseCliArgs(argv) {
  const command = argv[0]
  if (!command || !Object.hasOwn(COMMAND_SPECS, command)) {
    throw usageError('Unknown or missing command')
  }
  const spec = COMMAND_SPECS[command]
  let taskId
  let index = 1
  if (spec.task || (spec.taskOptional && argv[index] !== undefined && !argv[index].startsWith('--'))) {
    taskId = argv[index++]
    if (!taskId || taskId.startsWith('--') || taskId.length > 256 || taskId.trim() === '' || !taskId.isWellFormed()) {
      throw usageError(`${command} requires a TASK_ID`)
    }
  }
  const values = {}
  while (index < argv.length) {
    const token = argv[index++]
    if (!token.startsWith('--') || token.length <= 2) throw usageError(`Unexpected argument: ${token}`)
    const equal = token.indexOf('=')
    const name = equal === -1 ? token.slice(2) : token.slice(2, equal)
    const value = equal === -1 ? argv[index++] : token.slice(equal + 1)
    if (!spec.flags.includes(name) || Object.hasOwn(values, name)) {
      throw usageError(`Unsupported or duplicate option for ${command}: --${name}`)
    }
    if (typeof value !== 'string' || !value || value.startsWith('--')) {
      throw usageError(`Missing value for --${name}`)
    }
    values[name] = value
  }
  for (const required of spec.required) {
    if (values[required] === undefined) throw usageError(`${command} requires --${required}`)
  }
  if (values.owner !== undefined && (values.owner.length > 256 || values.owner.trim() === '' || !values.owner.isWellFormed())) {
    throw usageError('--owner must be a non-empty string of at most 256 characters')
  }
  for (const key of ['task', 'node', 'artifact']) {
    if (values[key] !== undefined && (values[key].length > 256 || values[key].trim() === '' || !values[key].isWellFormed())) {
      throw usageError(`--${key} must be a non-empty string of at most 256 characters`)
    }
  }
  if (spec.taskOptional) {
    if (taskId !== undefined && values.task !== undefined && taskId !== values.task) {
      throw usageError(`${command} TASK_ID and --task must match`)
    }
    taskId = taskId ?? values.task
    if (!taskId) throw usageError(`${command} requires a TASK_ID or --task`)
  }
  const options = { ...values }
  delete options.task
  for (const key of ['db', 'backup', 'output']) {
    if (options[key] !== undefined) options[key] = absolutePath(options[key], `--${key}`)
  }
  if (spec.defaultLimit !== undefined) options.limit = parseLimit(values.limit, spec.defaultLimit)
  if (command === 'result') {
    options.offset = parseBoundedInteger(values.offset, { min: 0, max: 1_000_000_000, fallback: 0, flag: 'offset' })
    options.limit = parseBoundedInteger(values.limit, { min: 1, max: 1_000_000, fallback: 65_536, flag: 'limit' })
  } else if (command === 'artifacts') {
    if (values.artifact !== undefined && (values.offset !== undefined || values.limit !== undefined)) {
      throw usageError('artifacts with --artifact does not accept --offset or --limit')
    }
    options.offset = parseBoundedInteger(values.offset, { min: 0, max: 1_000_000, fallback: 0, flag: 'offset' })
    options.limit = parseLimit(values.limit, 50)
  }
  return { command, taskId, options }
}

function openReadOnly(path) {
  const db = new DatabaseSync(path, { readOnly: true })
  db.exec('PRAGMA query_only = ON')
  return db
}

function tableNames(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name))
}

function verifyRequiredSchema(db) {
  const names = tableNames(db)
  const missingTables = REQUIRED_TABLES.filter(name => !names.has(name))
  if (missingTables.length) {
    throw new CliError('database', 'schema-mismatch', 'Database does not contain the required agent-graph tables')
  }
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    const present = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name))
    if (columns.some(column => !present.has(column))) {
      throw new CliError('database', 'schema-mismatch', 'Database agent-graph schema is incomplete')
    }
  }
}

function validateSourceDatabase(path) {
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat || !stat.isFile()) {
    throw new CliError('database', 'database-not-found', 'Database file does not exist or is not a regular file')
  }
  let db
  try {
    db = openReadOnly(path)
    const check = db.prepare('PRAGMA quick_check').all()
    if (check.length !== 1 || check[0].quick_check !== 'ok') {
      throw new CliError('database', 'invalid-database', 'Database failed SQLite quick_check')
    }
    verifyRequiredSchema(db)
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('database', 'invalid-database', 'File is not a readable SQLite database')
  } finally {
    db?.close()
  }
}

function rejectExistingDestination(path) {
  for (const suffix of SIDECAR_SUFFIXES) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) {
      throw new CliError('output-exists', 'destination-exists', 'Output path or SQLite sidecar already exists')
    }
  }
  const parent = statSync(dirname(path), { throwIfNoEntry: false })
  if (!parent || !parent.isDirectory()) {
    throw new CliError('output', 'output-directory-not-found', 'Output parent directory does not exist')
  }
}

function integrityAndCounts(db) {
  const rows = db.prepare('PRAGMA integrity_check').all()
  if (!rows.length || rows.some(row => row.integrity_check !== 'ok')) {
    throw new CliError('database', 'integrity-check-failed', 'SQLite integrity_check did not return ok')
  }
  const taskCount = Number(db.prepare('SELECT COUNT(*) AS n FROM task_records').get().n)
  const runCount = Number(db.prepare('SELECT COUNT(*) AS n FROM graph_runs').get().n)
  return { integrityCheck: 'ok', taskCount, runCount }
}

function readIntegrityAndCounts(path, label) {
  let db
  try {
    db = openReadOnly(path)
    verifyRequiredSchema(db)
    return integrityAndCounts(db)
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('database', 'invalid-database', `${label} is not a readable agent-graph database`)
  } finally {
    db?.close()
  }
}

async function snapshotToStaged(sourcePath, stagedPath) {
  const source = openReadOnly(sourcePath)
  try {
    await backup(source, stagedPath)
  } finally {
    source.close()
  }
  const stagedDb = new DatabaseSync(stagedPath)
  try {
    stagedDb.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL;')
    verifyRequiredSchema(stagedDb)
    return integrityAndCounts(stagedDb)
  } finally {
    stagedDb.close()
  }
}

function publishStaged(stagedPath, outputPath, temporary) {
  try {
    chmodSync(stagedPath, 0o600)
    rejectExistingDestination(outputPath)
    try {
      linkSync(stagedPath, outputPath)
    } catch (error) {
      if (error?.code === 'EEXIST') {
        throw new CliError('output-exists', 'destination-exists', 'Output path already exists')
      }
      throw error
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

async function withTaskRuntime(dbPath, callback) {
  validateSourceDatabase(dbPath)
  let store
  let runtime
  try {
    store = createGraphStore({ path: dbPath })
    runtime = createGraphRuntime({
      store,
      adapters: {},
      operations: new Map(),
      authorize: () => true,
    })
    const kernel = createTaskKernel({ runtime, store, authorize: () => true })
    return await callback({ store, runtime, kernel })
  } catch (error) {
    if (error instanceof CliError || error?.code === 'task-not-found' || error?.code === 'unauthorized-task') throw error
    if (error?.code === 'ERR_SQLITE_ERROR' || Number.isInteger(error?.errcode)) {
      throw new CliError('database', 'database-operation-failed', 'Database operation failed')
    }
    throw error
  } finally {
    if (runtime) await runtime.close()
    else store?.close()
  }
}

function latestAttemptFor(attempts, node) {
  const candidates = attempts.filter(attempt => attempt.nodeId === node.nodeId && attempt.nodeRunId === node.nodeRunId)
  let selected = null
  for (const attempt of candidates) {
    if (!selected || attempt.attemptNumber > selected.attemptNumber ||
        (attempt.attemptNumber === selected.attemptNumber && attempt.startedAt > selected.startedAt)) {
      selected = attempt
    }
  }
  return selected
}

function recoveryGuidance(taskId, inspection, store) {
  const nodes = inspection.nodes
  const attempts = inspection.attempts
  const latestByNode = new Map(nodes.map(node => [node.nodeId, latestAttemptFor(attempts, node)]))
  const unknownNodes = nodes.filter(node => {
    const latest = latestByNode.get(node.nodeId)
    return node.status === 'UNKNOWN' || node.approval?.reason === 'reconcile-unknown-outcome' ||
      (latest?.status === 'UNKNOWN' && node.status !== 'SUCCEEDED')
  })
  const approvalNodes = nodes.filter(node => node.approval?.required && node.approval.approved !== true &&
    node.approval?.reason !== 'reconcile-unknown-outcome')

  const phase = store.getTask(taskId)?.phase ?? null
  let nextStep
  if (unknownNodes.length || inspection.executionStatus === 'UNKNOWN' || inspection.status === 'UNKNOWN') {
    const target = unknownNodes[0] ?? null
    const unknownAttempts = target ? attempts.filter(attempt =>
      attempt.nodeRunId === target.nodeRunId && attempt.status === 'UNKNOWN') : []
    const attempt = target ? (latestAttemptFor(unknownAttempts, target) ?? latestByNode.get(target.nodeId)) : null
    nextStep = {
      action: 'reconcile',
      api: 'createTaskKernel.reconcile',
      identities: target ? {
        nodeId: target.nodeId,
        nodeRunId: target.nodeRunId,
        attemptId: attempt?.attemptId ?? null,
      } : null,
      requiredOptions: ['ownerKey', 'nodeRunId', 'attemptId', 'outcome'],
      guidance: 'Verify the external outcome first, then call taskKernel.reconcile(taskId, nodeId, { ownerKey, nodeRunId, attemptId, outcome }). Do not call resume, retry or approve before reconciliation.',
    }
  } else if (approvalNodes.length || inspection.executionStatus === 'WAITING_APPROVAL') {
    const target = approvalNodes[0] ?? null
    nextStep = {
      action: 'approve',
      api: 'createGraphRuntime.approve',
      identities: target ? { nodeId: target.nodeId, nodeRunId: target.nodeRunId, attemptId: latestByNode.get(target.nodeId)?.attemptId ?? null } : null,
      requiredOptions: ['approved'],
      guidance: 'After host authorization, call runtime.approve(taskId, nodeId, { approved }) with the authorized runtime composition; inspect the task before any further continuation.',
    }
  } else if (inspection.executionStatus === 'PAUSED' || inspection.status === 'PAUSED') {
    nextStep = {
      action: 'resume',
      api: 'createTaskKernel.resume',
      identities: null,
      requiredOptions: ['ownerKey'],
      optionalOptions: ['input', 'verification'],
      guidance: 'Only PAUSED tasks resume: call taskKernel.resume(taskId, { ownerKey, input }) with the owning host runtime and authorization policy. This CLI never resumes tasks.',
    }
  } else if (inspection.executionStatus === 'FAILED') {
    nextStep = {
      action: 'retry',
      api: 'createTaskKernel.retry',
      identities: null,
      requiredOptions: ['ownerKey'],
      optionalOptions: ['input', 'verification', 'repositoryState'],
      guidance: 'FAILED execution retries via taskKernel.retry(taskId, { ownerKey, repositoryState }) after confirming replay safety and host authorization. Do not call resume for FAILED execution; this CLI never retries tasks.',
    }
  } else if (inspection.executionStatus === 'SUCCEEDED' && (['FAILED', 'BLOCKED'].includes(phase) || ['FAILED', 'BLOCKED'].includes(inspection.status))) {
    const recommendedActions = [
      { action: 'reverify', api: 'createTaskKernel.reverify' },
      { action: 'repair', api: 'createTaskKernel.repair' },
      { action: 'restart', api: 'createTaskKernel.restart' },
    ]
    nextStep = {
      action: 'reverify',
      api: 'createTaskKernel.reverify',
      identities: null,
      requiredOptions: ['ownerKey'],
      optionalOptions: ['verification'],
      recommendedActions,
      guidance: 'Execution SUCCEEDED but acceptance/verification is FAILED or BLOCKED: review evidence, then call taskKernel.reverify(taskId, { ownerKey, verification }), taskKernel.repair(taskId, { ownerKey }) when repair is eligible, or taskKernel.restart(taskId, { ownerKey }) for a fresh task. Do not resume completed execution.',
    }
  } else if (inspection.executionStatus === 'CANCELLED' || inspection.status === 'CANCELLED' || phase === 'CANCELLED') {
    nextStep = {
      action: 'restart',
      api: 'createTaskKernel.restart',
      identities: null,
      requiredOptions: ['ownerKey'],
      optionalOptions: ['start', 'input'],
      guidance: 'CANCELLED tasks do not resume in place; call taskKernel.restart(taskId, { ownerKey, start }) from an authorized host to create a fresh task. This CLI never restarts tasks.',
    }
  } else if (['PENDING', 'READY'].includes(inspection.executionStatus) || inspection.status === 'READY' || phase === 'READY') {
    nextStep = {
      action: 'start',
      api: 'createTaskKernel.start',
      identities: null,
      requiredOptions: ['ownerKey'],
      optionalOptions: ['input', 'verification'],
      guidance: 'Unstarted READY/PENDING tasks begin with taskKernel.start(taskId, { ownerKey, input }); resume is only for PAUSED tasks. This CLI never starts tasks.',
    }
  } else if (inspection.executionStatus === 'RUNNING') {
    nextStep = {
      action: 'recover-interrupted',
      api: 'createGraphRuntime.recover',
      identities: null,
      requiredOptions: ['definition', 'repositoryState (required for write nodes)'],
      guidance: 'First confirm no live process is running this graphRunId. Only then call runtime.recover(taskId, { definition, repositoryState }) from an authorized runtime; never replay blindly.',
    }
  } else {
    nextStep = {
      action: 'none',
      api: null,
      identities: null,
      guidance: 'No continuation indicated by the persisted state. Use inspect for full evidence.',
    }
  }

  return {
    taskId,
    status: inspection.status,
    executionStatus: inspection.executionStatus,
    phase,
    revision: inspection.revision,
    repairCount: inspection.repairCount,
    createdAt: inspection.createdAt,
    updatedAt: inspection.updatedAt,
    runUpdatedAt: store.getRun(taskId)?.updatedAt ?? null,
    nodeCount: nodes.length,
    attemptCount: attempts.length,
    nodes: nodes.map(node => {
      const latest = latestByNode.get(node.nodeId)
      return {
        nodeId: node.nodeId,
        nodeRunId: node.nodeRunId,
        status: node.status,
        attemptCount: node.attemptCount,
        approvalRequired: node.approval?.required ?? false,
        approvalReason: node.approval?.reason ?? null,
        latestAttemptId: latest?.attemptId ?? null,
        latestAttemptStatus: latest?.status ?? null,
      }
    }),
    attempts: attempts.map(attempt => ({
      attemptId: attempt.attemptId,
      nodeId: attempt.nodeId,
      nodeRunId: attempt.nodeRunId,
      attemptNumber: attempt.attemptNumber,
      executionId: attempt.executionId,
      status: attempt.status,
      startedAt: attempt.startedAt,
      endedAt: attempt.endedAt,
      failureCategory: attempt.failure?.category ?? null,
    })),
    nextStep,
    replayed: false,
  }
}

async function runCommand({ command, taskId, options }) {
  if (command === 'capabilities') {
    const entry = (id, module, name, implemented) => ({ id, module, export: name, implemented })
    return {
      ok: true,
      command,
      offline: true,
      network: 'none',
      localEntrypoints: [
        entry('graph-store', 'dsh-agent-graph/core/store.js', 'createGraphStore', typeof createGraphStore === 'function'),
        entry('graph-runtime', 'dsh-agent-graph/core/runtime.js', 'createGraphRuntime', typeof createGraphRuntime === 'function'),
        entry('task-kernel', 'dsh-agent-graph/core/task-kernel.js', 'createTaskKernel', typeof createTaskKernel === 'function'),
        entry('capability-catalog', 'dsh-agent-graph/core/capabilities.js', 'createCapabilityCatalog', typeof createCapabilityCatalog === 'function'),
        { id: 'intelligence-cli', module: 'scripts/intelligence.mjs', implemented: true, commands: Object.keys(COMMAND_SPECS) },
      ],
      optionalIntegrations: [
        { id: 'host-execution-adapter', module: 'dsh-agent-graph/host.js', export: 'createDshExecutionAdapter', required: false, status: 'not-probed', requirement: 'Explicit host ctx and parent resolver' },
        { id: 'runtime-adapters', kind: 'runtime-option', required: false, status: 'caller-supplied', requirement: 'Caller-provided adapters map' },
        { id: 'tool-operations', kind: 'runtime-option', required: false, status: 'caller-supplied', requirement: 'Caller-provided operations Map' },
        { id: 'model-router', kind: 'runtime-option', required: false, status: 'caller-supplied', requirement: 'Caller-provided router with authorized routes' },
        { id: 'context-preparer', kind: 'runtime-option', required: false, status: 'caller-supplied', requirement: 'Caller-provided prepareContext hook' },
        { id: 'observability-emitter', kind: 'runtime-option', required: false, status: 'caller-supplied', requirement: 'Optional emit callback' },
      ],
      usage: COMMAND_USAGE,
    }
  }

  if (command === 'backup') {
    validateSourceDatabase(options.db)
    rejectExistingDestination(options.output)
    const temporary = mkdtempSync(join(dirname(options.output), '.intelligence-backup-'))
    const staged = join(temporary, 'snapshot.sqlite3')
    let published = false
    try {
      const stagedCounts = await snapshotToStaged(options.db, staged)
      published = true
      publishStaged(staged, options.output, temporary)
      const verified = readIntegrityAndCounts(options.output, 'Backup output')
      return {
        ok: true,
        command,
        output: options.output,
        integrityCheck: verified.integrityCheck,
        taskCount: verified.taskCount,
        runCount: verified.runCount,
        countsMatchStaged: verified.taskCount === stagedCounts.taskCount && verified.runCount === stagedCounts.runCount,
      }
    } finally {
      if (!published) rmSync(temporary, { recursive: true, force: true })
    }
  }

  if (command === 'restore') {
    const source = readIntegrityAndCounts(options.backup, 'Backup input')
    if (source.integrityCheck !== 'ok') {
      throw new CliError('database', 'integrity-check-failed', 'Backup failed integrity_check')
    }
    rejectExistingDestination(options.output)
    const temporary = mkdtempSync(join(dirname(options.output), '.intelligence-restore-'))
    const staged = join(temporary, 'restored.sqlite3')
    let published = false
    try {
      const stagedCounts = await snapshotToStaged(options.backup, staged)
      if (stagedCounts.taskCount !== source.taskCount || stagedCounts.runCount !== source.runCount) {
        throw new CliError('restore', 'restore-verification-failed', 'Staged task/run counts differ from backup')
      }
      published = true
      publishStaged(staged, options.output, temporary)
      const verified = readIntegrityAndCounts(options.output, 'Restored output')
      const countsMatch = verified.taskCount === source.taskCount && verified.runCount === source.runCount
      if (verified.integrityCheck !== 'ok' || !countsMatch) {
        throw new CliError('restore', 'restore-verification-failed', 'Restored database failed integrity or task/run count verification')
      }
      return {
        ok: true,
        command,
        backup: options.backup,
        output: options.output,
        readOnlyVerification: true,
        integrityCheck: verified.integrityCheck,
        backupCounts: { tasks: source.taskCount, runs: source.runCount },
        restoredCounts: { tasks: verified.taskCount, runs: verified.runCount },
        countsMatch,
      }
    } finally {
      if (!published) rmSync(temporary, { recursive: true, force: true })
    }
  }

  if (command === 'health') {
    validateSourceDatabase(options.db)
    const db = openReadOnly(options.db)
    try {
      const integrity = db.prepare('PRAGMA integrity_check').all()
      if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
        throw new CliError('database', 'integrity-check-failed', 'Database integrity_check failed')
      }
      verifyRequiredSchema(db)
      const owner = options.owner
      const phaseCounts = {}
      for (const row of db.prepare('SELECT phase, COUNT(*) AS n FROM task_records WHERE owner_key = ? GROUP BY phase').all(owner)) {
        phaseCounts[row.phase] = Number(row.n)
      }
      const runStatusCounts = {}
      for (const row of db.prepare(`SELECT r.status, COUNT(*) AS n FROM graph_runs AS r
        JOIN task_records AS t ON t.task_id = r.graph_run_id
        WHERE t.owner_key = ? GROUP BY r.status`).all(owner)) {
        runStatusCounts[row.status] = Number(row.n)
      }
      const taskTotal = Number(db.prepare('SELECT COUNT(*) AS n FROM task_records WHERE owner_key = ?').get(owner).n)
      const runTotal = Number(db.prepare(`SELECT COUNT(*) AS n FROM graph_runs AS r
        JOIN task_records AS t ON t.task_id = r.graph_run_id WHERE t.owner_key = ?`).get(owner).n)
      const unresolvedRuns = Number(db.prepare(`SELECT COUNT(*) AS n FROM graph_runs AS r
        JOIN task_records AS t ON t.task_id = r.graph_run_id
        WHERE t.owner_key = ? AND (
          r.status IN ('UNKNOWN', 'WAITING_APPROVAL')
          OR EXISTS (SELECT 1 FROM node_runs AS node WHERE node.graph_run_id = r.graph_run_id
            AND (node.status = 'UNKNOWN' OR node.approval_json LIKE '%reconcile-unknown-outcome%'))
          OR EXISTS (SELECT 1 FROM attempts AS attempt WHERE attempt.graph_run_id = r.graph_run_id
            AND attempt.status = 'UNKNOWN')
        )`).get(owner).n)
      const presentTables = REQUIRED_TABLES.filter(table => tableNames(db).has(table))
      return {
        ok: true,
        command,
        ownerKey: owner,
        database: { open: true, integrityCheck: 'ok' },
        schema: {
          valid: true,
          expectedTableCount: REQUIRED_TABLES.length,
          presentTableCount: presentTables.length,
          tables: presentTables,
          missingTables: [],
        },
        counts: { tasks: taskTotal, runs: runTotal },
        tasks: { total: taskTotal, byPhase: phaseCounts },
        runs: { total: runTotal, byStatus: runStatusCounts, unresolved: unresolvedRuns },
        summary: {
          UNKNOWN: { tasks: phaseCounts.UNKNOWN ?? 0, runs: runStatusCounts.UNKNOWN ?? 0 },
          PAUSED: { tasks: phaseCounts.PAUSED ?? 0, runs: runStatusCounts.PAUSED ?? 0 },
          WAITING: {
            tasks: phaseCounts.WAITING ?? 0,
            runs: runStatusCounts.WAITING_APPROVAL ?? 0,
            runStatus: 'WAITING_APPROVAL',
          },
        },
      }
    } catch (error) {
      if (error instanceof CliError) throw error
      throw new CliError('database', 'database-operation-failed', 'Health query failed')
    } finally {
      db.close()
    }
  }

  return withTaskRuntime(options.db, ({ store, kernel }) => {
    if (command === 'tasks') {
      const items = kernel.list({ ownerKey: options.owner, limit: options.limit })
      return {
        ok: true,
        command,
        ownerKey: options.owner,
        limit: options.limit,
        count: items.length,
        tasks: items.map(item => ({
          taskId: item.taskId,
          parentTaskId: item.parentTaskId,
          rootTaskId: item.rootTaskId,
          ownerKey: item.ownerKey,
          projectKey: item.projectKey,
          objective: item.objective,
          status: item.status,
          phase: store.getTask(item.taskId)?.phase ?? null,
          executionStatus: item.executionStatus,
          revision: item.revision,
          repairCount: item.repairCount,
          progress: item.progress,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        })),
      }
    }
    if (command === 'inspect') {
      const inspection = kernel.inspect(taskId, { ownerKey: options.owner })
      return {
        ok: true,
        command,
        ...inspection,
        phase: store.getTask(taskId)?.phase ?? null,
      }
    }
    if (command === 'checkpoint') {
      const checkpoints = kernel.checkpoints(taskId, { ownerKey: options.owner, limit: options.limit })
      const record = store.getTask(taskId)
      return {
        ok: true,
        command,
        taskId,
        revision: record.revision,
        limit: options.limit,
        count: checkpoints.length,
        latest: checkpoints[0] ?? null,
        checkpoints,
        nextApi: {
          create: 'taskKernel.checkpoint(taskId, { ownerKey }) (owner-authorized runtime only)',
          list: 'taskKernel.checkpoints(taskId, { ownerKey, limit })',
        },
      }
    }
    if (command === 'recovery') {
      const inspection = kernel.inspect(taskId, { ownerKey: options.owner })
      return { ok: true, command, ...recoveryGuidance(taskId, inspection, store) }
    }
    if (command === 'result') {
      const page = kernel.result(taskId, options.node, {
        ownerKey: options.owner,
        offset: options.offset,
        limit: options.limit,
      })
      return { ok: true, command, ...page }
    }
    if (command === 'artifacts') {
      if (options.artifact !== undefined) {
        return {
          ok: true,
          command,
          taskId,
          artifact: kernel.artifact(taskId, options.artifact, { ownerKey: options.owner }),
        }
      }
      const all = kernel.artifacts(taskId, { ownerKey: options.owner })
      const artifacts = all.slice(options.offset, options.offset + options.limit)
      return {
        ok: true,
        command,
        taskId,
        offset: options.offset,
        limit: options.limit,
        total: all.length,
        count: artifacts.length,
        nextOffset: options.offset + artifacts.length < all.length ? options.offset + artifacts.length : null,
        artifacts,
      }
    }
    throw usageError(`Unsupported command: ${command}`)
  })
}

function classifyError(error) {
  if (error instanceof CliError) return error
  if (error?.code === 'task-not-found') return new CliError('not-found', 'task-not-found', 'Task not found')
  if (error?.code === 'node-not-found') return new CliError('not-found', 'node-not-found', 'Node not found')
  if (error?.code === 'artifact-not-found') return new CliError('not-found', 'artifact-not-found', 'Artifact not found')
  if (['unauthorized-task', 'unauthorized-node', 'unauthorized-recovery', 'unauthorized-disclosure'].includes(error?.code)) {
    return new CliError('authorization', 'unauthorized-task', 'Operation is not authorized')
  }
  if (error?.code === 'EEXIST') return new CliError('output-exists', 'destination-exists', 'Output path already exists')
  if (error?.code === 'ERR_SQLITE_ERROR' || Number.isInteger(error?.errcode)) {
    return new CliError('database', 'database-operation-failed', 'Database operation failed')
  }
  if (error instanceof SyntaxError) return new CliError('database', 'invalid-database', 'Database contains invalid JSON records')
  return new CliError('internal', 'operation-failed', 'Operation failed')
}

export async function main(argv = process.argv.slice(2)) {
  let parsed
  try {
    parsed = parseCliArgs(argv)
    const result = await runCommand(parsed)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (rawError) {
    const error = classifyError(rawError)
    process.stderr.write(`${JSON.stringify({
      ok: false,
      command: parsed?.command ?? (typeof argv[0] === 'string' ? argv[0] : null),
      error: { category: error.category, code: error.code, message: error.message },
    }, null, 2)}\n`)
    return error.exitCode
  }
}

if (import.meta.main) {
  process.exitCode = await main()
}
