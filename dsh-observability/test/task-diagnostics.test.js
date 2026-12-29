import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TASK_DIAGNOSTICS_SCHEMA,
  createTaskDiagnostics,
  exportTaskDiagnostics,
} from '../task-diagnostics.js'

function routingEvent({ eventId, graphRunId, nodeId, nodeRunId, attemptId, occurredMs, provider = 'anthropic', model = 'claude-test', agentId = 'coder', denied = false }) {
  return {
    eventId, graphRunId, nodeRunId, attemptId, sessionId: 'session-1', type: 'node.routing', occurredMs,
    data: {
      nodeId,
      recommendationId: `rec-${eventId}`,
      route: denied ? null : { provider, model },
      agentRoute: denied ? null : { agentId, provider, runtime: 'native', model, modelSource: 'preferred', revision: 3 },
      denied,
    },
  }
}

function richInspection() {
  const definition = {
    schema: 'dsh-agent-graph/v1', id: 'g1', version: 1,
    nodes: [
      { id: 'draft', type: 'agent', objective: 'Draft private answer', dependsOn: [], access: 'read_only', resources: [] },
      { id: 'check', type: 'tool', action: 'verify.answer', dependsOn: ['draft'], access: 'read_only', resources: ['db:read'], output: { reuse: true } },
    ],
  }
  return {
    schemaVersion: 1,
    taskId: 'task-a1',
    rootTaskId: 'task-a1',
    parentTaskId: null,
    ownerKey: 'owner-a',
    projectKey: 'project-a',
    sessionId: 'session-1',
    status: 'COMPLETED',
    executionStatus: 'SUCCEEDED',
    verificationStatus: 'PASS',
    revision: 2,
    repairCount: 1,
    createdAt: 1_000,
    updatedAt: 5_000,
    definition,
    plan: { definition },
    resources: { durationMs: 4_000, costs: { USD: { amount: 0.05, estimatedAmount: 0.01, reportedAmount: 0.04 } } },
    nodes: [
      {
        nodeId: 'draft', nodeRunId: 'nr-draft', status: 'SUCCEEDED', attemptCount: 2,
        result: { model: 'claude-test', runtime: 'native', usage: { input: 120, output: 30, total: 150 }, cost: { amount: 0.03, currency: 'USD' }, traceId: 'trace-1', spanId: 'span-2' },
      },
      {
        nodeId: 'check', nodeRunId: 'nr-check', status: 'SUCCEEDED', attemptCount: 1,
        result: { resultRef: 'artifact-1', usage: null, cost: null },
      },
    ],
    attempts: [
      {
        attemptId: 'att-1', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 1, executionId: 'exec-1',
        status: 'FAILED', startedAt: 1_100, endedAt: 1_500,
        failure: { category: 'timeout', retryable: true, message: 'raw failure message' },
        result: { model: 'claude-test' },
      },
      {
        attemptId: 'att-2', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 2, executionId: 'exec-2',
        status: 'SUCCEEDED', startedAt: 1_600, endedAt: 3_000,
        result: {
          model: 'claude-test', runtime: 'native', traceId: 'trace-1', spanId: 'span-2',
          usage: { input: 120, output: 30, total: 150 },
          cost: { amount: 0.03, currency: 'USD', estimated: false },
        },
      },
    ],
    evidence: {
      verification: {
        overall: 'PASS', total: 1, counts: { PASS: 1, FAIL: 0, PARTIAL: 0, UNKNOWN: 0 },
        results: [{ criterionId: 'crit-1', nodeId: 'check', status: 'PASS', required: true, description: 'private criterion text' }],
      },
      events: [
        { eventId: 'ev-start', graphRunId: 'task-a1', type: 'node.started', occurredMs: 1_100, nodeRunId: 'nr-draft', attemptId: 'att-1', data: { nodeId: 'draft', attempt: 1 } },
        routingEvent({ eventId: 'ev-route', graphRunId: 'task-a1', nodeId: 'draft', nodeRunId: 'nr-draft', attemptId: 'att-2', occurredMs: 1_200 }),
        {
          eventId: 'ev-failed', graphRunId: 'task-a1', type: 'node.failed', occurredMs: 1_500, nodeRunId: 'nr-draft', attemptId: 'att-1',
          data: { nodeId: 'draft', attempt: 1, outcome: 'FAILED', failure: { category: 'timeout', retryable: true, message: 'raw failure message' } },
        },
        { eventId: 'ev-retry', graphRunId: 'task-a1', type: 'node.retry', occurredMs: 1_550, nodeRunId: 'nr-draft', attemptId: 'att-1', data: { nodeId: 'draft', attempt: 2, previousAttemptId: 'att-1' } },
        {
          eventId: 'ev-context', graphRunId: 'task-a1', type: 'context.prepared', occurredMs: 1_580, nodeRunId: 'nr-draft', attemptId: 'att-2',
          data: { nodeId: 'draft', bytes: 2_048, upstreamReferences: 0, memoryReferences: 2, prompt: 'raw private prompt' },
        },
        {
          eventId: 'ev-complete', graphRunId: 'task-a1', type: 'node.completed', occurredMs: 3_000, nodeRunId: 'nr-draft', attemptId: 'att-2',
          data: {
            nodeId: 'draft', outcome: 'SUCCEEDED', reused: false, traceId: 'trace-1', spanId: 'span-2', model: 'claude-test',
            usage: { input: 120, output: 30, total: 150 }, cost: { amount: 0.03, currency: 'USD', estimated: false },
          },
        },
        { eventId: 'ev-replan', graphRunId: 'task-a1', type: 'graph.replanned', occurredMs: 3_200, nodeRunId: null, attemptId: null, data: { revision: 2, replanCount: 1 } },
        { eventId: 'ev-reuse', graphRunId: 'task-a1', type: 'artifact.reused', occurredMs: 3_400, nodeRunId: 'nr-check', attemptId: 'att-tool', data: { nodeId: 'check', artifactId: 'artifact-1' } },
        {
          eventId: 'ev-tool-reused', graphRunId: 'task-a1', type: 'node.completed', occurredMs: 3_410, nodeRunId: 'nr-check', attemptId: 'att-tool',
          data: { nodeId: 'check', outcome: 'SUCCEEDED', reused: true, resultRef: 'artifact-1' },
        },
        { eventId: 'ev-graph-done', graphRunId: 'task-a1', type: 'graph.completed', occurredMs: 5_000, nodeRunId: null, attemptId: null, data: { schedulerDurationMs: 4_000 } },
      ],
    },
    objective: { text: 'PRIVATE OBJECTIVE' },
    inputs: { secretInput: 'PRIVATE INPUT' },
    outputs: { draft: 'PRIVATE OUTPUT' },
  }
}

function findKeys(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) findKeys(item, found)
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      found.add(key)
      findKeys(item, found)
    }
  }
  return found
}

test('exports schema and projections without requiring telemetry', () => {
  assert.equal(TASK_DIAGNOSTICS_SCHEMA, 'dsh-task-diagnostics/v1')
  assert.throws(() => createTaskDiagnostics([]), error => error.code === 'owner-key-required')
  assert.throws(() => createTaskDiagnostics([], { ownerKey: '' }), error => error.code === 'owner-key-required')

  const result = createTaskDiagnostics(richInspection(), { ownerKey: 'owner-a', now: 9_000 })
  assert.equal(result.schema, TASK_DIAGNOSTICS_SCHEMA)
  assert.equal(result.generatedAt, 9_000)
  assert.equal(result.dataCoverage.telemetry, 'absent')
  assert.equal(result.tasks.length, 1)

  const fallback = createTaskDiagnostics([], { ownerKey: 'owner-a', now: () => 9_500, telemetry: { bad: true } })
  assert.equal(fallback.generatedAt, 9_500)
  assert.equal(fallback.dataCoverage.telemetry, 'unavailable')
  assert.deepEqual(fallback.tasks, [])
  assert.deepEqual(fallback.recentFailures, [])
  assert.equal(fallback.costSummary.amount, null)
  assert.equal(fallback.costSummary.coverage, 'unknown')
  assert.equal(fallback.performanceSummary.durationMs.average, null)
})

test('filters owner before aggregation, deduplication, limits and telemetry joins', () => {
  const mine = richInspection()
  const other = richInspection()
  other.taskId = 'task-b1'
  other.ownerKey = 'owner-b'
  other.sessionId = 'session-b-private'
  other.projectKey = 'project-b-private'
  other.objective = { text: 'CROSS_OWNER_CANARY' }
  other.attempts[1].result.usage = { input: 999_999, output: 999_999, total: 1_999_998 }
  other.attempts[1].result.cost = { amount: 999, currency: 'USD' }
  other.evidence.events = [
    ...other.evidence.events.map(event => ({ ...event, eventId: `b-${event.eventId}` })),
    {
      eventId: 'ev-shared-id', graphRunId: 'task-b1', type: 'node.failed', occurredMs: 50_000,
      data: { nodeId: 'b-node', outcome: 'FAILED', failure: { category: 'CROSS_OWNER_FAILURE' } },
    },
  ]
  // Same taskId under another owner must neither displace nor merge into the owned task.
  const colliding = {
    ...structuredClone(other), taskId: mine.taskId, updatedAt: mine.updatedAt + 100_000,
    evidence: { events: [{ eventId: 'ev-shared-id', type: 'node.failed', occurredMs: 60_000, data: { failure: { category: 'CROSS_OWNER_COLLISION' } } }] },
  }

  const telemetry = [{
    eventId: 'telemetry-cross', graphRunId: colliding.taskId, taskId: colliding.taskId, ownerKey: 'owner-b',
    type: 'node.failed', occurredMs: 70_000, data: { failure: { category: 'TELEMETRY_CROSS_OWNER' } },
  }]
  const diag = createTaskDiagnostics([other, colliding, mine], { ownerKey: 'owner-a', now: 10_000, telemetry })
  const serialized = JSON.stringify(diag)
  assert.equal(diag.query.matched, 1)
  assert.equal(diag.tasks.length, 1)
  assert.equal(diag.tasks[0].taskId, mine.taskId)
  assert.ok(!serialized.includes('CROSS_OWNER'))
  assert.ok(!serialized.includes('TELEMETRY_CROSS_OWNER'))
  assert.ok(!serialized.includes('session-b-private'))
  assert.ok(!serialized.includes('project-b-private'))
  assert.equal(diag.sessionSummaries.length, 1)
  assert.equal(diag.sessionSummaries[0].sessionId, 'session-1')
  assert.equal(diag.projectSummaries[0].projectKey, 'project-a')
  assert.equal(diag.tasks[0].cost.amount, 0.03)
  assert.equal(diag.costSummary.amount, 0.03)
  assert.ok(!diag.recentFailures.some(item => item.category === 'CROSS_OWNER_FAILURE'))

  const projectFiltered = createTaskDiagnostics([mine, { ...mine, taskId: 'task-a2', projectKey: 'project-other' }], {
    ownerKey: 'owner-a', projectKey: 'project-other', now: 10_000,
  })
  assert.deepEqual(projectFiltered.tasks.map(task => task.taskId), ['task-a2'])
  assert.equal(projectFiltered.query.matched, 1)
})

test('projects timeline, attempts, retries, repairs, routing, usage, cost, tools, dependencies and evidence', () => {
  const diag = createTaskDiagnostics(richInspection(), { ownerKey: 'owner-a', now: 10_000 })
  const task = diag.tasks[0]

  assert.deepEqual(task.timeline.map(item => item.eventId), [
    'ev-start', 'ev-route', 'ev-failed', 'ev-retry', 'ev-context', 'ev-complete', 'ev-replan', 'ev-reuse', 'ev-tool-reused', 'ev-graph-done',
  ])
  assert.equal(task.durationMs, 4_000)
  assert.equal(task.durations.executionDurationMs, 1_800)
  assert.equal(task.durations.criticalPathDurationMs, null)
  assert.deepEqual(task.correlation.traceIds, ['trace-1'])
  assert.ok(task.correlation.spanIds.includes('span-2'))

  assert.equal(task.attempts.length, 2)
  assert.equal(task.attempts[0].durationMs, 400)
  assert.equal(task.attempts[0].failureCategory, 'timeout')
  assert.equal(task.failures.length, 1)
  assert.equal(task.failures[0].category, 'timeout')
  assert.equal(task.failures[0].retryable, true)

  assert.equal(task.retries.length, 1)
  assert.equal(task.retries[0].previousAttemptId, 'att-1')
  assert.equal(task.retryCount, 1)
  assert.equal(task.repairCount, 1)
  assert.equal(task.repairs.length, 1)
  assert.equal(task.replanCount, 1)

  assert.equal(task.routingDecisions.length, 1)
  assert.deepEqual(task.routingDecisions[0].route, { provider: 'anthropic', model: 'claude-test' })
  assert.equal(task.routingDecisions[0].agentRoute.agentId, 'coder')
  assert.equal(task.agentAssignments.length, 1)
  assert.equal(task.agentAssignments[0].agentId, 'coder')
  assert.equal(task.agentAssignments[0].model, 'claude-test')

  // node.completed and attempt report the same usage/cost; they must count once.
  assert.equal(task.modelUsage.totals.input, 120)
  assert.equal(task.modelUsage.totals.output, 30)
  assert.equal(task.modelUsage.totals.total, 150)
  assert.equal(task.modelUsage.totals.inputTokens, 120)
  assert.equal(task.modelUsage.totals.cacheRead, null)
  assert.equal(task.cost.amount, 0.03)
  assert.equal(task.cost.knownAmount, 0.03)
  assert.equal(task.cost.estimatedAmount, null)
  assert.equal(task.cost.byCurrency.USD.reportedAmount, 0.03)

  assert.equal(task.toolMetadata.length, 1)
  assert.equal(task.toolMetadata[0].toolName, 'verify.answer')
  assert.deepEqual(task.toolMetadata[0].resources, ['db:read'])
  assert.equal(task.toolMetadata[0].reuseEnabled, true)

  assert.equal(task.dependencies.length, 2)
  assert.deepEqual(task.dependencies.find(dep => dep.nodeId === 'check').dependsOn, ['draft'])
  assert.ok(task.dependencies.find(dep => dep.nodeId === 'draft').dependents.includes('check'))
  assert.deepEqual(task.dependencyEdges, [{ from: 'draft', to: 'check' }])

  assert.equal(task.contextPressure.bytes, 2_048)
  assert.equal(task.contextPressure.totalBytes, 2_048)
  assert.equal(task.contextPressure.score, null)
  assert.equal(task.contextPressure.coverage, 'unknown')
  assert.equal(task.contextPressure.memoryReferences, 2)
  assert.equal(task.retrieval.memoryReferences, 2)

  // artifact.reused and node.completed(reused=true) describe one reuse.
  assert.equal(task.artifactReuse.reusedCount, 1)
  assert.deepEqual(task.artifactReuse.reusedArtifactIds, ['artifact-1'])

  assert.equal(task.completionEvidence.overall, 'PASS')
  assert.equal(task.completionEvidence.total, 1)
  assert.equal(task.completionEvidence.graphCompleted, true)
  assert.equal(task.completionEvidence.results[0].criterionId, 'crit-1')
  assert.equal(task.recovery.status, 'recorded')
  assert.equal(task.recovery.required, false)
  assert.equal(task.recovery.unknownAttempts, 0)

  assert.equal(diag.recentFailures.length, 1)
  assert.equal(diag.recentFailures[0].taskId, 'task-a1')
  assert.equal(diag.performanceSummary.completed, 1)
  assert.equal(diag.performanceSummary.durationMs.average, 4_000)
  assert.equal(diag.costSummary.amount, 0.03)
  assert.equal(diag.dataCoverage.domains.modelUsage, 'partial')
})

test('leaves missing usage and cost null with unknown coverage and never fabricates zero', () => {
  const task = richInspection()
  task.modelUsage = undefined
  task.resources = null
  task.status = 'RUNNING'
  task.executionStatus = 'RUNNING'
  task.verificationStatus = 'NOT_APPLICABLE'
  task.attempts = [{
    attemptId: 'att-unknown', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 1,
    status: 'RUNNING', startedAt: 1_000, endedAt: null, result: null,
  }]
  task.nodes = [{ nodeId: 'draft', nodeRunId: 'nr-draft', status: 'RUNNING', attemptCount: 1, result: null }]
  task.evidence = {
    events: [
      routingEvent({ eventId: 'r1', graphRunId: task.taskId, nodeId: 'draft', nodeRunId: 'nr-draft', attemptId: 'att-unknown', occurredMs: 1_001 }),
    ],
  }

  const diag = createTaskDiagnostics(task, { ownerKey: 'owner-a', now: 2_000 })
  const projected = diag.tasks[0]
  assert.equal(projected.durationMs, null)
  assert.equal(projected.modelUsage.totals.input, null)
  assert.equal(projected.modelUsage.totals.output, null)
  assert.equal(projected.modelUsage.totals.total, null)
  assert.equal(projected.modelUsage.totals.inputTokens, null)
  assert.equal(projected.modelUsage.coverage, 'unknown')
  assert.equal(projected.cost.amount, null)
  assert.equal(projected.cost.knownAmount, null)
  assert.equal(projected.cost.estimatedAmount, null)
  assert.equal(projected.cost.currency, null)
  assert.deepEqual(projected.cost.byCurrency, {})
  assert.equal(projected.cost.coverage, 'unknown')
  assert.equal(projected.contextPressure.coverage, 'unknown')
  assert.equal(projected.retrieval.coverage, 'unknown')
  assert.equal(projected.artifactReuse.reusedCount, 0) // observed empty event log
  assert.equal(diag.performanceSummary.durationMs.average, null)
  assert.equal(diag.costSummary.amount, null)
  assert.equal(diag.costSummary.knownAmount, null)

  // Mixed estimated and reported costs stay distinguishable; partial usage is flagged partial.
  task.attempts[0].status = 'SUCCEEDED'
  task.attempts[0].endedAt = 1_500
  task.attempts[0].result = { usage: { inputTokens: 10, outputTokens: 4, totalTokens: 14 }, cost: { amount: 0.02, currency: 'USD', estimated: true } }
  task.attempts.push({
    attemptId: 'att-2', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 2,
    status: 'SUCCEEDED', startedAt: 1_600, endedAt: 1_700,
    result: { cost: { amount: 0.01, currency: 'USD', estimated: false } },
  })
  const partial = createTaskDiagnostics(task, { ownerKey: 'owner-a', now: 2_000 }).tasks[0]
  assert.equal(partial.modelUsage.totals.input, 10)
  assert.equal(partial.modelUsage.coverage, 'partial')
  assert.equal(partial.cost.amount, 0.03)
  assert.equal(partial.cost.knownAmount, 0.01)
  assert.equal(partial.cost.estimatedAmount, 0.02)
  assert.equal(partial.cost.coverage, 'full')
})

test('deduplicates replayed events and repeated task snapshots', () => {
  const task = richInspection()
  const baseEvents = task.evidence.events
  task.evidence.events = [
    ...baseEvents,
    ...baseEvents.map(event => ({ ...event, data: { ...event.data } })),
  ]
  const duplicateSnapshot = structuredClone(richInspection())
  duplicateSnapshot.updatedAt = task.updatedAt + 1

  const diag = createTaskDiagnostics([task, duplicateSnapshot], { ownerKey: 'owner-a', now: 10_000 })
  assert.equal(diag.tasks.length, 1)
  const projected = diag.tasks[0]
  assert.equal(projected.eventCount, baseEvents.length)
  assert.equal(projected.timeline.length, baseEvents.length)
  assert.equal(projected.modelUsage.totals.total, 150)
  assert.equal(projected.cost.amount, 0.03)
  assert.equal(projected.artifactReuse.reusedCount, 1)
  assert.ok(diag.dataCoverage.events.duplicatesRemoved >= baseEvents.length * 2)
  assert.equal(diag.dataCoverage.events.uniqueEvents, baseEvents.length)

  // Events without eventId also deduplicate by correlation/timestamp fingerprint.
  const anon = { graphRunId: 'task-a1', type: 'node.retry', occurredMs: 123, data: { nodeId: 'draft', attempt: 2 } }
  const anonTask = { ...richInspection(), attempts: [], evidence: { events: [anon, structuredClone(anon)] } }
  const anonDiag = createTaskDiagnostics(anonTask, { ownerKey: 'owner-a', now: 10_000 })
  assert.equal(anonDiag.tasks[0].eventCount, 1)
  assert.equal(anonDiag.tasks[0].retries.length, 1)
})

test('applies bounded task, event and recent-failure queries', () => {
  const many = []
  for (let i = 0; i < 300; i++) {
    const task = richInspection()
    task.taskId = `task-${String(i).padStart(4, '0')}`
    task.updatedAt = 10_000 + i
    many.push(task)
  }
  // Interleave other-owner records to prove they never fill or shift owned limits.
  const foreign = many.map(task => ({ ...task, ownerKey: 'owner-b', taskId: `${task.taskId}-b` }))
  const diag = createTaskDiagnostics([...foreign, ...many], { ownerKey: 'owner-a', limit: 3, now: 50_000 })
  assert.equal(diag.tasks.length, 3)
  assert.equal(diag.query.matched, 300)
  assert.equal(diag.query.returned, 3)
  assert.equal(diag.query.truncated, true)
  assert.ok(diag.tasks.every(task => task.ownerKey === undefined || task.taskId.startsWith('task-')))
  assert.ok(!diag.tasks.some(task => task.taskId.endsWith('-b')))

  const capped = createTaskDiagnostics(many, { ownerKey: 'owner-a', limit: 99_999, now: 50_000 })
  assert.equal(capped.tasks.length, 200)
  assert.equal(capped.query.limit, 200)

  const zero = createTaskDiagnostics(many, { ownerKey: 'owner-a', limit: 0, now: 50_000 })
  assert.equal(zero.tasks.length, 0)
  assert.equal(zero.query.returned, 0)

  const noisy = richInspection()
  const extra = Array.from({ length: 900 }, (_, i) => ({
    eventId: `extra-${i}`, graphRunId: noisy.taskId, type: 'node.ready', occurredMs: 20_000 + i, data: { nodeId: 'check' },
  }))
  noisy.evidence.events = [...noisy.evidence.events, ...extra]
  const boundedEvents = createTaskDiagnostics(noisy, { ownerKey: 'owner-a', now: 50_000 })
  assert.equal(boundedEvents.tasks[0].timeline.length, 500)
  assert.ok(boundedEvents.dataCoverage.events.truncatedTasks >= 1)
})

test('export allowlists fields, removes private content and preserves correlation IDs', () => {
  const CANARY = 'IP11_REDACTION_CANARY_9f8e7d6c'
  const task = richInspection()
  task.objective = { text: CANARY }
  task.constraints = [{ description: CANARY }]
  task.inputs = { prompt: CANARY, nested: { content: CANARY } }
  task.acceptanceCriteria = [{ id: 'c1', description: CANARY }]
  task.outputs = { draft: CANARY }
  task.authorization = { token: CANARY, credentials: CANARY }
  task.definition.nodes[0].objective = CANARY
  task.definition.nodes[0].inputs = { prompt: CANARY }
  task.plan = { definition: task.definition, rawPrompt: CANARY }
  task.attempts[0].failure = { category: 'provider-error', retryable: true, message: CANARY, stack: CANARY, code: 'UPSTREAM' }
  task.attempts[1].result.structured = { answer: CANARY, text: CANARY }
  task.attempts[1].result.text = CANARY
  task.nodes[0].result.structured = { secret: CANARY }
  task.evidence.verification.results[0].description = CANARY
  task.evidence.verification.results[0].failure = { message: CANARY }
  task.evidence.events[0].data = { ...task.evidence.events[0].data, prompt: CANARY, rawContent: CANARY, content: CANARY, path: `/Users/lei/${CANARY}/secret.txt` }
  task.evidence.events.push({
    eventId: 'ev-tool-private', graphRunId: task.taskId, type: 'tool.failed', occurredMs: 4_200,
    data: { nodeId: 'check', toolName: 'verify.answer', args: { token: CANARY }, credentials: CANARY, apiKey: `sk-${CANARY}1234567890`, message: CANARY, cwd: `/private/${CANARY}` },
  })

  const created = createTaskDiagnostics(task, { ownerKey: 'owner-a', now: 10_000 })
  const exported = exportTaskDiagnostics(created)
  const exportedFromRaw = exportTaskDiagnostics([task], { ownerKey: 'owner-a', now: 10_000 })
  const exportedObject = exportTaskDiagnostics(task, { ownerKey: 'owner-a', now: 10_000 })

  for (const output of [exported, exportedFromRaw, exportedObject]) {
    const text = JSON.stringify(output)
    assert.ok(!text.includes(CANARY), `canary leaked: ${text.slice(0, 400)}`)
    assert.ok(!text.includes('raw failure message'))
    assert.ok(!text.includes('private criterion text'))
    assert.ok(!text.includes('raw private prompt'))
    assert.ok(!text.includes('/Users/'))
    const keys = findKeys(output)
    for (const forbidden of ['objective', 'inputs', 'prompt', 'rawContent', 'content', 'path', 'credentials', 'apiKey', 'description', 'message', 'stack', 'plan', 'definition', 'structured', 'outputs', 'authorization', 'args']) {
      assert.ok(!keys.has(forbidden), `forbidden export key present: ${forbidden}`)
    }
  }

  const taskOut = exported.tasks[0]
  assert.equal(taskOut.taskId, 'task-a1')
  assert.equal(taskOut.sessionId, 'session-1')
  assert.deepEqual(taskOut.correlation.traceIds, ['trace-1'])
  assert.ok(taskOut.attempts.some(attempt => attempt.attemptId === 'att-2'))
  assert.ok(taskOut.timeline.some(item => item.eventId === 'ev-route' && item.attemptId === 'att-2'))
  assert.equal(taskOut.failures[0].category, 'provider-error')
  assert.equal(exported.schema, TASK_DIAGNOSTICS_SCHEMA)
  assert.equal(exported.ownerKey, 'owner-a')
})

test('redacts credential-like and private-path strings even if placed in allowlisted string fields', () => {
  const task = richInspection()
  task.projectKey = '/Users/lei/private/project'
  task.sessionId = 'sk-abcdefghijklmnop123456'
  const exported = exportTaskDiagnostics([task], { ownerKey: 'owner-a', now: 1 })
  const text = JSON.stringify(exported)
  assert.ok(!text.includes('/Users/lei'))
  assert.ok(!text.includes('sk-abcdef'))
  assert.equal(exported.tasks[0].projectKey, null)
})

test('projects recovery, context pressure and retrieval evidence when present', () => {
  const task = richInspection()
  task.status = 'UNKNOWN'
  task.attempts.push({
    attemptId: 'att-unknown', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 3,
    status: 'UNKNOWN', startedAt: 3_500, endedAt: null, failure: { category: 'interrupted', retryable: false },
  })
  task.evidence.events.push(
    { eventId: 'ev-pressure', graphRunId: task.taskId, type: 'context.pressure', occurredMs: 3_600, nodeRunId: 'nr-draft', attemptId: 'att-unknown', data: { pressure: { score: 0.8, band: 'high', high: true }, budget: { tokenBudget: 1_000, usedTokens: 800, remainingTokens: 200, pressureFactor: 0.56 } } },
    { eventId: 'ev-retrieval', graphRunId: task.taskId, type: 'retrieval.completed', occurredMs: 3_650, nodeRunId: 'nr-draft', attemptId: 'att-unknown', data: { hits: 4, estimatedTokens: 320, durationMs: 25, truncated: false, sources: [{ source: 'memory', status: 'ok', count: 4 }] } },
  )

  const projected = createTaskDiagnostics(task, { ownerKey: 'owner-a', now: 10_000 }).tasks[0]
  assert.equal(projected.recovery.required, true)
  assert.equal(projected.recovery.status, 'unknown-attempts')
  assert.equal(projected.recovery.unknownAttempts, 1)
  assert.equal(projected.contextPressure.score, 0.8)
  assert.equal(projected.contextPressure.band, 'high')
  assert.equal(projected.contextPressure.tokenBudget, 1_000)
  assert.equal(projected.contextPressure.coverage, 'partial')
  assert.equal(projected.retrieval.requests, 1)
  assert.equal(projected.retrieval.hits, 4)
  assert.equal(projected.retrieval.estimatedTokens, 320)
  assert.equal(projected.retrieval.sources[0].source, 'memory')
})


test('accumulates known usage/cost across failed, retried, cancelled attempts with provenance and explanations', () => {
  const task = {
    schemaVersion: 1,
    taskId: 'task-cost',
    graphRunId: 'task-cost',
    ownerKey: 'owner-a',
    projectKey: 'project-a',
    status: 'COMPLETED',
    executionStatus: 'SUCCEEDED',
    verificationStatus: 'PASS',
    createdAt: 1_000,
    updatedAt: 4_000,
    definition: {
      nodes: [
        { id: 'draft', type: 'agent', dependsOn: [], resources: ['gpu'] },
        { id: 'other', type: 'agent', dependsOn: ['draft'], output: { reuse: true } },
      ],
    },
    nodes: [
      { nodeId: 'draft', nodeRunId: 'nr-draft', status: 'SUCCEEDED', attemptCount: 3 },
      { nodeId: 'other', nodeRunId: 'nr-other', status: 'SUCCEEDED', attemptCount: 1 },
    ],
    attempts: [
      {
        attemptId: 'att-1', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 1, status: 'FAILED',
        startedAt: 1_100, endedAt: 1_500, failure: { category: 'timeout', retryable: true },
        result: { model: 'm-one', provider: 'p1', usage: { input: 10, output: 4, total: 14 }, cost: { amount: 0.02, currency: 'USD' } },
      },
      {
        attemptId: 'att-2', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 2, status: 'CANCELLED',
        startedAt: 1_600, endedAt: 1_700,
        result: { model: 'm-one', provider: 'p1', usage: { input: 6 } },
      },
      {
        attemptId: 'att-3', nodeId: 'draft', nodeRunId: 'nr-draft', attemptNumber: 3, status: 'SUCCEEDED',
        startedAt: 1_800, endedAt: 3_000,
        result: { model: 'm-two', provider: 'p1', usage: { input: 20, output: 8, total: 28 }, cost: { amount: 0.03, currency: 'USD', estimated: true } },
      },
    ],
    evidence: {
      events: [
        routingEvent({ eventId: 'r1', graphRunId: 'task-cost', nodeId: 'draft', nodeRunId: 'nr-draft', attemptId: 'att-1', occurredMs: 1_050, provider: 'p1', model: 'm-one' }),
        routingEvent({ eventId: 'r2', graphRunId: 'task-cost', nodeId: 'draft', nodeRunId: 'nr-draft', attemptId: 'att-3', occurredMs: 1_750, provider: 'p1', model: 'm-two' }),
        routingEvent({ eventId: 'r-denied', graphRunId: 'task-cost', nodeId: 'other', nodeRunId: 'nr-other', attemptId: 'att-o', occurredMs: 3_100, denied: true }),
        {
          eventId: 'e-failed-dup', graphRunId: 'task-cost', type: 'node.failed', occurredMs: 1_500, nodeRunId: 'nr-draft', attemptId: 'att-1',
          data: { nodeId: 'draft', outcome: 'FAILED', usage: { input: 10, output: 4, total: 14 }, cost: { amount: 0.02, currency: 'USD' }, failure: { category: 'timeout', retryable: true } },
        },
        {
          eventId: 'e-usage-partial', graphRunId: 'task-cost', type: 'model.usage', occurredMs: 1_690, nodeRunId: 'nr-draft',
          data: { nodeId: 'draft', attempt: 2, usage: { input: 6, output: 2 } },
        },
        {
          eventId: 'e-complete-dup', graphRunId: 'task-cost', type: 'node.completed', occurredMs: 3_000, nodeRunId: 'nr-draft', attemptId: 'att-3',
          data: { nodeId: 'draft', outcome: 'SUCCEEDED', model: 'm-two', usage: { input: 20, output: 8, total: 28 }, cost: { amount: 0.03, currency: 'USD', estimated: true } },
        },
      ],
    },
  }

  const exported = exportTaskDiagnostics(task, { ownerKey: 'owner-a', now: 5_000 })
  const projected = exported.tasks[0]
  assert.equal(projected.modelUsage.totals.input, 36)
  assert.equal(projected.modelUsage.totals.output, 14)
  assert.equal(projected.modelUsage.totals.total, 42)
  assert.equal(projected.modelUsage.coverage, 'full')
  assert.equal(projected.modelUsage.byStatus.FAILED.totals.input, 10)
  assert.equal(projected.modelUsage.byStatus.CANCELLED.totals.input, 6)
  assert.equal(projected.modelUsage.byStatus.CANCELLED.totals.output, 2)
  assert.equal(projected.modelUsage.byStatus.SUCCEEDED.totals.total, 28)

  assert.equal(projected.cost.amount, 0.05)
  assert.equal(projected.cost.currency, 'USD')
  assert.equal(projected.cost.knownAmount, 0.02)
  assert.equal(projected.cost.estimatedAmount, 0.03)
  assert.equal(projected.cost.samples, 2)
  assert.equal(projected.cost.unknownSamples, 1)
  assert.equal(projected.cost.coverage, 'partial')
  assert.equal(projected.cost.byStatus.CANCELLED.costRecords, 0)
  assert.ok(projected.cost.provenance.overlappingEvidenceMerged >= 1)
  assert.ok(projected.modelUsage.provenance.sources.includes('attempt.result'))

  assert.equal(projected.explanations.failures.recoveredNodeIds.includes('draft'), true)
  assert.equal(projected.explanations.failures.retryableCount, 1)
  assert.deepEqual(projected.explanations.modelSelection.changedAcrossAttempts.find(entry => entry.nodeId === 'draft').models, ['m-one', 'm-two'])
  assert.equal(projected.explanations.modelSelection.deniedNodeIds.includes('other'), true)
  assert.equal(projected.explanations.retries.retriedNodes[0].nodeId, 'draft')
  assert.equal(projected.explanations.costUnavailable.reasonCodes.includes('partial-attempt-cost-coverage'), true)
  assert.equal(projected.explanations.costUnavailable.reasonCodes.includes('usage-reported-without-cost'), true)
  assert.equal(projected.explanations.resourceHotspots.slowestNodes[0].nodeId, 'draft')
  assert.ok(projected.resourceBudget.coverage === 'unknown')
  assert.equal(projected.advisoryOnly, true)
  assert.equal(projected.recoveryGuidance.advisoryOnly, true)
  for (const key of ['failures', 'modelSelection', 'retries', 'repairs', 'blocked', 'reuse', 'costUnavailable', 'resourceHotspots']) {
    assert.ok(projected.explanations[key], `missing exported explanation ${key}`)
  }

  // Multi-currency costs are never merged into a single amount/currency.
  const multi = structuredClone(task)
  multi.attempts[2].result.cost = { amount: 0.03, currency: 'EUR' }
  const multiCost = createTaskDiagnostics(multi, { ownerKey: 'owner-a' }).tasks[0]
  assert.equal(multiCost.cost.amount, null)
  assert.equal(multiCost.cost.currency, null)
  assert.equal(multiCost.cost.byCurrency.USD.amount, 0.02)
  assert.equal(multiCost.cost.byCurrency.EUR.amount, 0.03)
  assert.equal(multiCost.explanations.costUnavailable.reasonCodes.includes('multiple-currencies-not-merged'), true)
  assert.equal(multiCost.cost.byCurrency.EUR.reportedAmount, 0.03)
  assert.equal(multiCost.cost.estimatedAmount, null)
})

test('explains blocked, budget, unknown-outcome and repair states with advisory guidance and action hints', () => {
  const task = {
    schemaVersion: 1,
    taskId: 'task-blocked',
    ownerKey: 'owner-a',
    projectKey: 'project-a',
    status: 'BLOCKED',
    executionStatus: 'UNKNOWN',
    verificationStatus: 'FAIL',
    revision: 3,
    repairCount: 1,
    budget: { maxRepairs: 1, maxTokens: 100, maxCost: { amount: 0.01, currency: 'USD' } },
    resources: {
      status: 'exceeded', warnings: ['token-budget-warning'], exceeded: ['token-budget-exceeded'],
      cost: { amount: null, currency: 'USD' }, coverage: { cost: { complete: false } },
    },
    plan: { definition: { nodes: [
      { id: 'holder', type: 'agent', dependsOn: [] },
      { id: 'blocked-dep', type: 'tool', action: 'run.tool', dependsOn: ['holder'] },
      { id: 'approve-node', type: 'tool', action: 'run.tool', dependsOn: [] },
    ] } },
    nodes: [
      { nodeId: 'holder', nodeRunId: 'nr-h', status: 'UNKNOWN', attemptCount: 1 },
      { nodeId: 'blocked-dep', nodeRunId: 'nr-b', status: 'BLOCKED', failure: { category: 'resource-unresolved', retryable: false, resourceNodeId: 'holder' } },
      { nodeId: 'approve-node', nodeRunId: 'nr-a', status: 'BLOCKED', approval: { required: true, approved: false, reason: 'PRIVATE APPROVAL CANARY' } },
    ],
    attempts: [
      { attemptId: 'att-u', nodeId: 'holder', nodeRunId: 'nr-h', attemptNumber: 1, status: 'UNKNOWN', startedAt: 1_000, endedAt: null, failure: { category: 'interrupted', retryable: false } },
    ],
    evidence: {
      verification: { overall: 'FAIL', total: 1, counts: { PASS: 0, FAIL: 1, PARTIAL: 0, UNKNOWN: 0 }, results: [{ criterionId: 'c1', nodeId: 'blocked-dep', status: 'FAIL', description: 'PRIVATE CRITERION CANARY' }] },
      events: [
        { eventId: 'eb1', type: 'node.blocked', occurredMs: 2_000, nodeRunId: 'nr-b', data: { nodeId: 'blocked-dep', reason: 'resource-unresolved', resourceNodeId: 'holder' } },
        { eventId: 'eb2', type: 'node.approval-required', occurredMs: 2_010, nodeRunId: 'nr-a', data: { nodeId: 'approve-node', reason: 'approval-required' } },
      ],
    },
  }

  const exported = exportTaskDiagnostics(task, { ownerKey: 'owner-a', now: 5_000 })
  const text = JSON.stringify(exported)
  assert.ok(!text.includes('PRIVATE APPROVAL CANARY'))
  assert.ok(!text.includes('PRIVATE CRITERION CANARY'))
  const projected = exported.tasks[0]

  assert.equal(projected.modelUsage.totals.input, null)
  assert.equal(projected.cost.amount, null)
  assert.equal(projected.explanations.costUnavailable.available, false)
  assert.ok(projected.explanations.costUnavailable.reasonCodes.includes('no-cost-reported'))
  assert.equal(projected.explanations.blocked.blocked, true)
  assert.equal(projected.explanations.blocked.blockedNodes.find(node => node.nodeId === 'blocked-dep').reasonCode, 'resource-unresolved')
  assert.equal(projected.explanations.blocked.blockedNodes.find(node => node.nodeId === 'approve-node').reasonCode, 'approval-required')
  assert.deepEqual(projected.explanations.repairs.failedCriterionIds, ['c1'])
  assert.equal(projected.explanations.repairs.budgetExhausted, true)
  assert.equal(projected.explanations.resourceHotspots.resourceConflicts.nodeIds.includes('blocked-dep'), true)
  assert.deepEqual(projected.resourceBudget.exceeded, ['token-budget-exceeded'])

  assert.equal(projected.recoveryGuidance.status, 'required')
  assert.ok(projected.recoveryGuidance.items.some(item => item.action === 'reconcile' && item.nodeIds.includes('holder')))
  assert.ok(projected.actionHints.some(hint => hint.action === 'reconcile' && hint.availability === 'conditional' && hint.nodeIds.includes('holder')))
  assert.ok(!projected.actionHints.some(hint => hint.action === 'resume'))
  assert.ok(projected.actionHints.every(hint => hint.availability === 'available' || hint.availability === 'conditional'))
  assert.equal(task.status, 'BLOCKED')
})
