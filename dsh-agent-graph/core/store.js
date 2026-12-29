import { DatabaseSync } from 'node:sqlite'

const parse = value => value === null || value === undefined ? null : JSON.parse(value)
const json = value => value === undefined ? null : JSON.stringify(value)
const clean = patch => Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined))

export function createGraphStore({ path = ':memory:' } = {}) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS graph_runs (
      graph_run_id TEXT PRIMARY KEY,
      graph_id TEXT NOT NULL,
      graph_version INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      session_id TEXT,
      definition_json TEXT NOT NULL,
      replan_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      execution_owner TEXT,
      execution_pid INTEGER
    );
    CREATE TABLE IF NOT EXISTS node_runs (
      graph_run_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      node_run_id TEXT NOT NULL,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      result_json TEXT,
      failure_json TEXT,
      approval_json TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (graph_run_id, node_id),
      UNIQUE (node_run_id),
      FOREIGN KEY (graph_run_id) REFERENCES graph_runs(graph_run_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS attempts (
      attempt_id TEXT PRIMARY KEY,
      graph_run_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      node_run_id TEXT NOT NULL,
      attempt_number INTEGER NOT NULL,
      execution_id TEXT,
      status TEXT NOT NULL,
      result_json TEXT,
      failure_json TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      FOREIGN KEY (graph_run_id) REFERENCES graph_runs(graph_run_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS graph_events (
      event_id TEXT PRIMARY KEY,
      graph_run_id TEXT NOT NULL,
      node_run_id TEXT,
      attempt_id TEXT,
      type TEXT NOT NULL,
      occurred_ms INTEGER NOT NULL,
      data_json TEXT,
      FOREIGN KEY (graph_run_id) REFERENCES graph_runs(graph_run_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS artifacts (
      artifact_id TEXT PRIMARY KEY,
      identity_key TEXT NOT NULL,
      graph_run_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      value_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      publication_state TEXT NOT NULL DEFAULT 'CURRENT',
      replaced_by TEXT,
      FOREIGN KEY (graph_run_id) REFERENCES graph_runs(graph_run_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS task_records (
      task_id TEXT PRIMARY KEY,
      parent_task_id TEXT,
      root_task_id TEXT,
      owner_key TEXT NOT NULL,
      project_key TEXT,
      objective_json TEXT NOT NULL,
      constraints_json TEXT NOT NULL,
      acceptance_json TEXT NOT NULL,
      inputs_json TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      budget_json TEXT NOT NULL,
      authorization_json TEXT NOT NULL,
      phase TEXT NOT NULL,
      lifecycle_json TEXT,
      repair_count INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1,
      verification_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (task_id) REFERENCES graph_runs(graph_run_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS task_checkpoints (
      checkpoint_id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      state_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (task_id, revision),
      FOREIGN KEY (task_id) REFERENCES task_records(task_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS task_owner_idx ON task_records(owner_key, updated_at, task_id);
    CREATE INDEX IF NOT EXISTS task_parent_idx ON task_records(parent_task_id, updated_at, task_id);
    CREATE INDEX IF NOT EXISTS attempts_run_idx ON attempts(graph_run_id, node_id, attempt_number);
    CREATE INDEX IF NOT EXISTS events_run_idx ON graph_events(graph_run_id, occurred_ms, event_id);
  `)
  if (!db.prepare('PRAGMA table_info(task_records)').all().some(column => column.name === 'lifecycle_json')) {
    db.exec('ALTER TABLE task_records ADD COLUMN lifecycle_json TEXT')
  }
  for (const [name, definition] of [['execution_owner', 'TEXT'], ['execution_pid', 'INTEGER']]) {
    if (!db.prepare('PRAGMA table_info(graph_runs)').all().some(column => column.name === name)) {
      db.exec(`ALTER TABLE graph_runs ADD COLUMN ${name} ${definition}`)
    }
  }
  for (const [name, definition] of [['operation_key', 'TEXT'], ['replay_json', 'TEXT']]) {
    if (!db.prepare('PRAGMA table_info(attempts)').all().some(column => column.name === name)) {
      db.exec(`ALTER TABLE attempts ADD COLUMN ${name} ${definition}`)
    }
  }
  const artifactHasUniqueIdentity = db.prepare('PRAGMA index_list(artifacts)').all().filter(index => index.unique).some(index => {
    const columns = db.prepare(`PRAGMA index_info("${index.name.replaceAll('"', '""')}")`).all()
    return columns.length === 1 && columns[0].name === 'identity_key'
  })
  if (artifactHasUniqueIdentity) {
    db.exec(`
      BEGIN IMMEDIATE;
      ALTER TABLE artifacts RENAME TO artifacts_r3_legacy;
      CREATE TABLE artifacts (
        artifact_id TEXT PRIMARY KEY,
        identity_key TEXT NOT NULL,
        graph_run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        value_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        generation INTEGER NOT NULL DEFAULT 1,
        publication_state TEXT NOT NULL DEFAULT 'CURRENT',
        replaced_by TEXT,
        FOREIGN KEY (graph_run_id) REFERENCES graph_runs(graph_run_id) ON DELETE CASCADE
      );
      INSERT INTO artifacts (artifact_id, identity_key, graph_run_id, node_id, value_json, created_at, generation, publication_state, replaced_by)
        SELECT artifact_id, identity_key, graph_run_id, node_id, value_json, created_at, 1, 'CURRENT', NULL FROM artifacts_r3_legacy;
      DROP TABLE artifacts_r3_legacy;
      COMMIT;
    `)
  } else {
    for (const [name, definition] of [
      ['generation', "INTEGER NOT NULL DEFAULT 1"],
      ['publication_state', "TEXT NOT NULL DEFAULT 'CURRENT'"],
      ['replaced_by', 'TEXT'],
    ]) {
      if (!db.prepare('PRAGMA table_info(artifacts)').all().some(column => column.name === name)) {
        db.exec(`ALTER TABLE artifacts ADD COLUMN ${name} ${definition}`)
      }
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS artifacts_identity_idx ON artifacts(identity_key, generation, created_at, artifact_id);')
  const statements = {
    runInsert: db.prepare(`INSERT INTO graph_runs (
      graph_run_id, graph_id, graph_version, revision, mode, status, session_id, definition_json,
      replan_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    runGet: db.prepare('SELECT * FROM graph_runs WHERE graph_run_id = ?'),
    runUpdate: db.prepare('UPDATE graph_runs SET status = ?, definition_json = ?, replan_count = ?, revision = ?, updated_at = ? WHERE graph_run_id = ?'),
    executionClaim: db.prepare('UPDATE graph_runs SET execution_owner = ?, execution_pid = ? WHERE graph_run_id = ?'),
    executionRelease: db.prepare('UPDATE graph_runs SET execution_owner = NULL, execution_pid = NULL WHERE graph_run_id = ? AND execution_owner = ?'),
    nodeInsert: db.prepare('INSERT INTO node_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    nodeGet: db.prepare('SELECT * FROM node_runs WHERE graph_run_id = ? AND node_id = ?'),
    nodeUpdate: db.prepare('UPDATE node_runs SET status = ?, attempt_count = ?, result_json = ?, failure_json = ?, approval_json = ?, updated_at = ? WHERE graph_run_id = ? AND node_id = ?'),
    nodes: db.prepare('SELECT * FROM node_runs WHERE graph_run_id = ?'),
    attemptInsert: db.prepare(`INSERT INTO attempts (
      attempt_id, graph_run_id, node_id, node_run_id, attempt_number, execution_id, status,
      result_json, failure_json, started_at, ended_at, operation_key, replay_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    attemptGet: db.prepare('SELECT * FROM attempts WHERE attempt_id = ?'),
    latestAttempt: db.prepare(`SELECT * FROM attempts
      WHERE graph_run_id = ? AND node_id = ? AND node_run_id = ?
      ORDER BY attempt_number DESC, started_at DESC, attempt_id DESC LIMIT 1`),
    attemptUpdate: db.prepare(`UPDATE attempts SET execution_id = ?, status = ?, result_json = ?, failure_json = ?, ended_at = ?,
      operation_key = ?, replay_json = ? WHERE attempt_id = ?`),
    attempts: db.prepare('SELECT * FROM attempts WHERE graph_run_id = ? ORDER BY started_at, attempt_id'),
    eventInsert: db.prepare('INSERT INTO graph_events VALUES (?, ?, ?, ?, ?, ?, ?)'),
    events: db.prepare('SELECT * FROM graph_events WHERE graph_run_id = ? ORDER BY occurred_ms, event_id'),
    artifactInsert: db.prepare(`INSERT INTO artifacts (
      artifact_id, identity_key, graph_run_id, node_id, value_json, created_at, generation, publication_state, replaced_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'CURRENT', NULL) ON CONFLICT(artifact_id) DO NOTHING`),
    artifactId: db.prepare('SELECT * FROM artifacts WHERE artifact_id = ?'),
    artifactKey: db.prepare(`SELECT * FROM artifacts WHERE identity_key = ? AND publication_state = 'CURRENT'
      ORDER BY generation DESC, created_at DESC, artifact_id DESC LIMIT 1`),
    artifactsForRun: db.prepare('SELECT * FROM artifacts WHERE graph_run_id = ? ORDER BY created_at, generation, artifact_id'),
    artifactReplace: db.prepare(`UPDATE artifacts SET publication_state = 'REPLACED', replaced_by = ? WHERE artifact_id = ?`),
    taskInsert: db.prepare(`INSERT INTO task_records (
      task_id, parent_task_id, root_task_id, owner_key, project_key, objective_json,
      constraints_json, acceptance_json, inputs_json, plan_json, budget_json,
      authorization_json, phase, lifecycle_json, repair_count, revision, verification_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    taskGet: db.prepare('SELECT * FROM task_records WHERE task_id = ?'),
    taskUpdate: db.prepare(`UPDATE task_records SET phase = ?, lifecycle_json = ?, repair_count = ?, revision = ?,
      verification_json = ?, plan_json = ?, updated_at = ? WHERE task_id = ?`),
    checkpointInsert: db.prepare(`INSERT INTO task_checkpoints
      (checkpoint_id, task_id, revision, state_json, created_at) VALUES (?, ?, ?, ?, ?)`),
    checkpointGet: db.prepare('SELECT * FROM task_checkpoints WHERE task_id = ? AND revision = ?'),
    checkpointList: db.prepare('SELECT * FROM task_checkpoints WHERE task_id = ? ORDER BY revision DESC LIMIT ?'),
    unresolvedRuns: db.prepare(`SELECT * FROM graph_runs AS run
      WHERE run.status IN ('UNKNOWN', 'WAITING_APPROVAL')
        OR EXISTS (SELECT 1 FROM node_runs AS node WHERE node.graph_run_id = run.graph_run_id
          AND (node.status = 'UNKNOWN' OR node.approval_json LIKE '%reconcile-unknown-outcome%'))
        OR EXISTS (SELECT 1 FROM attempts AS attempt WHERE attempt.graph_run_id = run.graph_run_id
          AND attempt.status = 'UNKNOWN')`),
  }
  const run = row => row && ({
    graphRunId: row.graph_run_id, graphId: row.graph_id, graphVersion: row.graph_version,
    revision: row.revision, mode: row.mode, status: row.status, sessionId: row.session_id,
    definition: parse(row.definition_json), replanCount: row.replan_count,
    executionOwner: row.execution_owner ?? null, executionPid: row.execution_pid ?? null,
    createdAt: row.created_at, updatedAt: row.updated_at,
  })
  const node = row => row && ({
    graphRunId: row.graph_run_id, nodeId: row.node_id, nodeRunId: row.node_run_id,
    status: row.status, attemptCount: row.attempt_count, result: parse(row.result_json),
    failure: parse(row.failure_json), approval: parse(row.approval_json), updatedAt: row.updated_at,
  })
  const attempt = row => row && ({
    attemptId: row.attempt_id, graphRunId: row.graph_run_id, nodeId: row.node_id,
    nodeRunId: row.node_run_id, attemptNumber: row.attempt_number, executionId: row.execution_id,
    status: row.status, result: parse(row.result_json), failure: parse(row.failure_json),
    startedAt: row.started_at, endedAt: row.ended_at,
    operationKey: row.operation_key ?? null, replay: parse(row.replay_json),
  })
  const artifact = row => row && ({
    artifactId: row.artifact_id, identityKey: row.identity_key, graphRunId: row.graph_run_id,
    nodeId: row.node_id, value: parse(row.value_json), createdAt: row.created_at,
    generation: row.generation ?? 1, publicationState: row.publication_state ?? 'CURRENT', replacedBy: row.replaced_by ?? null,
  })
  const task = row => row && ({
    taskId: row.task_id, parentTaskId: row.parent_task_id, rootTaskId: row.root_task_id,
    ownerKey: row.owner_key, projectKey: row.project_key, objective: parse(row.objective_json),
    constraints: parse(row.constraints_json), acceptanceCriteria: parse(row.acceptance_json),
    inputs: parse(row.inputs_json), plan: parse(row.plan_json), budget: parse(row.budget_json),
    authorization: parse(row.authorization_json), phase: row.phase, lifecycle: parse(row.lifecycle_json) ?? {},
    repairCount: row.repair_count,
    revision: row.revision, verification: parse(row.verification_json),
    createdAt: row.created_at, updatedAt: row.updated_at,
  })
  const checkpoint = row => row && ({
    checkpointId: row.checkpoint_id, taskId: row.task_id, revision: row.revision,
    state: parse(row.state_json), createdAt: row.created_at,
  })
  let closed = false
  let transactionDepth = 0
  const open = () => { if (closed) throw Error('agent-graph: store closed') }
  return Object.freeze({
    transaction(callback) {
      open()
      if (typeof callback !== 'function') throw Error('agent-graph: transaction callback required')
      const outermost = transactionDepth === 0
      if (outermost) db.exec('BEGIN IMMEDIATE')
      transactionDepth++
      try {
        const result = callback()
        if (result && typeof result.then === 'function') throw Error('agent-graph: transaction callback must be synchronous')
        if (outermost) db.exec('COMMIT')
        return result
      } catch (error) {
        if (outermost) {
          try { db.exec('ROLLBACK') } catch { /* preserve the commit or callback failure */ }
        }
        throw error
      } finally {
        transactionDepth--
      }
    },
    createRun(record) {
      open()
      statements.runInsert.run(record.graphRunId, record.graphId, record.graphVersion, record.revision,
        record.mode, record.status, record.sessionId ?? null, JSON.stringify(record.definition),
        record.replanCount ?? 0, record.createdAt, record.updatedAt ?? record.createdAt)
      return this.getRun(record.graphRunId)
    },
    getRun(id) { open(); return run(statements.runGet.get(id)) },
    claimExecution(id, owner) { open(); statements.executionClaim.run(owner, process.pid, id) },
    releaseExecution(id, owner) { open(); statements.executionRelease.run(id, owner) },
    updateRun(id, patch) {
      open()
      const current = this.getRun(id)
      if (!current) throw Error('agent-graph: run not found')
      const next = { ...current, ...clean(patch) }
      statements.runUpdate.run(next.status, JSON.stringify(next.definition), next.replanCount, next.revision, next.updatedAt, id)
      return this.getRun(id)
    },
    listRuns(limit = 50) {
      open()
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('agent-graph: invalid list limit')
      return db.prepare('SELECT * FROM graph_runs ORDER BY updated_at DESC, graph_run_id DESC LIMIT ?').all(limit).map(run)
    },
    listUnresolvedRuns() { open(); return statements.unresolvedRuns.all().map(run) },
    createNode(record) {
      open()
      statements.nodeInsert.run(record.graphRunId, record.nodeId, record.nodeRunId, record.status,
        record.attemptCount ?? 0, json(record.result), json(record.failure), json(record.approval), record.updatedAt)
      return this.getNode(record.graphRunId, record.nodeId)
    },
    getNode(runId, nodeId) { open(); return node(statements.nodeGet.get(runId, nodeId)) },
    getNodes(runId) { open(); return statements.nodes.all(runId).map(node) },
    updateNode(runId, nodeId, patch) {
      open()
      const current = this.getNode(runId, nodeId)
      if (!current) throw Error('agent-graph: node not found')
      const next = { ...current, ...clean(patch) }
      statements.nodeUpdate.run(next.status, next.attemptCount, json(next.result), json(next.failure),
        json(next.approval), next.updatedAt, runId, nodeId)
      return this.getNode(runId, nodeId)
    },
    createAttempt(record) {
      open()
      statements.attemptInsert.run(record.attemptId, record.graphRunId, record.nodeId, record.nodeRunId,
        record.attemptNumber, record.executionId ?? null, record.status, json(record.result), json(record.failure),
        record.startedAt, record.endedAt ?? null, record.operationKey ?? null, json(record.replay))
      return this.getAttempt(record.attemptId)
    },
    getAttempt(id) { open(); return attempt(statements.attemptGet.get(id)) },
    getLatestAttempt(runId, nodeId, nodeRunId) {
      open()
      return attempt(statements.latestAttempt.get(runId, nodeId, nodeRunId))
    },
    getAttempts(runId) { open(); return statements.attempts.all(runId).map(attempt) },
    updateAttempt(id, patch) {
      open()
      const current = this.getAttempt(id)
      if (!current) throw Error('agent-graph: attempt not found')
      const next = { ...current, ...clean(patch) }
      statements.attemptUpdate.run(next.executionId, next.status, json(next.result), json(next.failure), next.endedAt,
        next.operationKey ?? null, json(next.replay), id)
      return this.getAttempt(id)
    },
    appendEvent(record) {
      open()
      statements.eventInsert.run(record.eventId, record.graphRunId, record.nodeRunId ?? null,
        record.attemptId ?? null, record.type, record.occurredMs, json(record.data))
    },
    getEvents(runId) {
      open()
      return statements.events.all(runId).map(row => ({
        eventId: row.event_id, graphRunId: row.graph_run_id, nodeRunId: row.node_run_id,
        attemptId: row.attempt_id, type: row.type, occurredMs: row.occurred_ms, data: parse(row.data_json),
      }))
    },
    putArtifact(record) {
      open()
      const existing = this.findArtifact(record.identityKey)
      const producerTask = existing ? this.getTask(existing.graphRunId) : null
      const replacement = existing && producerTask && (producerTask.phase !== 'COMPLETED' ||
        !['PASS', 'NOT_APPLICABLE'].includes(producerTask.verification?.overall ?? 'NOT_APPLICABLE'))
      if (existing && !replacement) return existing
      const generation = replacement ? existing.generation + 1 : 1
      if (replacement) statements.artifactReplace.run(record.artifactId, existing.artifactId)
      statements.artifactInsert.run(record.artifactId, record.identityKey, record.graphRunId, record.nodeId,
        JSON.stringify(record.value), record.createdAt, generation)
      return this.findArtifact(record.identityKey)
    },
    getArtifact(id) { open(); return artifact(statements.artifactId.get(id)) },
    findArtifact(key) { open(); return artifact(statements.artifactKey.get(key)) ?? null },
    listArtifacts(runId) { open(); return statements.artifactsForRun.all(runId).map(artifact) },
    createTask(record) {
      open()
      statements.taskInsert.run(record.taskId, record.parentTaskId ?? null, record.rootTaskId ?? record.taskId,
        record.ownerKey, record.projectKey ?? null, JSON.stringify(record.objective), JSON.stringify(record.constraints),
        JSON.stringify(record.acceptanceCriteria), JSON.stringify(record.inputs), JSON.stringify(record.plan),
        JSON.stringify(record.budget), JSON.stringify(record.authorization), record.phase, json(record.lifecycle ?? {}), record.repairCount ?? 0,
        record.revision ?? 1, json(record.verification), record.createdAt, record.updatedAt ?? record.createdAt)
      return this.getTask(record.taskId)
    },
    getTask(id) { open(); return task(statements.taskGet.get(id)) },
    updateTask(id, patch) {
      open()
      const current = this.getTask(id)
      if (!current) throw Error('agent-graph: task not found')
      if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.revision) {
        throw Object.assign(new Error('agent-graph: task revision conflict'), { code: 'task-revision-conflict' })
      }
      const { expectedRevision: _expectedRevision, ...values } = patch
      const next = { ...current, ...clean(values) }
      statements.taskUpdate.run(next.phase, json(next.lifecycle), next.repairCount, next.revision, json(next.verification),
        JSON.stringify(next.plan), next.updatedAt, id)
      return this.getTask(id)
    },
    listTasks({ ownerKey, parentTaskId, limit = 50 } = {}) {
      open()
      if (typeof ownerKey !== 'string' || !ownerKey || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw Error('agent-graph: invalid task query')
      }
      if (parentTaskId !== undefined && (typeof parentTaskId !== 'string' || !parentTaskId)) {
        throw Error('agent-graph: invalid task query')
      }
      return db.prepare(`SELECT * FROM task_records WHERE owner_key = ?
        ${parentTaskId === undefined ? '' : 'AND parent_task_id = ?'}
        ORDER BY updated_at DESC, task_id DESC LIMIT ?`).all(...(parentTaskId === undefined ? [ownerKey, limit] : [ownerKey, parentTaskId, limit])).map(task)
    },
    createCheckpoint(record) {
      open()
      statements.checkpointInsert.run(record.checkpointId, record.taskId, record.revision,
        JSON.stringify(record.state), record.createdAt)
      return this.getCheckpoint(record.taskId, record.revision)
    },
    getCheckpoint(taskId, revision) { open(); return checkpoint(statements.checkpointGet.get(taskId, revision)) },
    listCheckpoints(taskId, limit = 20) {
      open()
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw Error('agent-graph: invalid checkpoint limit')
      return statements.checkpointList.all(taskId, limit).map(checkpoint)
    },
    close() { if (!closed) { closed = true; db.close() } },
  })
}
