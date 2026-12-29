# DSH Agent Graph

Opt-in Graph of Agent Loops for DSH. The host-independent core validates declarative DAGs, schedules ready nodes deterministically, coordinates shared resources, preserves attempts and execution state, and supports bounded recovery. Native, Codex and Kimi execution binds through the public Host activation contract; the plugin does not invoke CLI implementations or implement another Agent Loop.

The bundle is **disabled by default**. Ordinary direct Agent execution does not load the Graph runtime or create a database.

## Contracts

- Schema: `dsh-agent-graph/v1`, with graph ID/version/revision, bounded policy and `agent` or `tool` nodes.
- Node states: `PENDING`, `READY`, `RUNNING`, `SUCCEEDED`, `FAILED`, `BLOCKED`, `CANCELLED`, `SKIPPED`, `UNKNOWN`.
- Modes: explicit `DIRECT`, `STATIC_GRAPH` and `DYNAMIC_GRAPH`.
- Service: trusted programmatic `agentGraphRuntime`, distinct from Agent Provider's existing `agentGraph` composition service.
- Storage: plugin-owned `node:sqlite` state. Objectives, raw Agent text, transcripts and credentials are not persisted. Recovery requires the original trusted definition.
- Events: full Graph correlation IDs remain in Graph events; optional Workflow Trace uses existing `taskId`, `spanId`, `attempt` and start/end spans without a schema change.

Tool nodes resolve only authorized registered operations. Resource locks coordinate execution but are not filesystem sandboxes. Read-only Agent nodes fail closed unless the selected adapter declares actual enforcement; the generic Host adapter does not claim filesystem enforcement. Timeouts, unconfirmed cancellation and lost outcomes remain `UNKNOWN` until reconciled.

Node prompts include resolved initial inputs and explicitly selected upstream values as untrusted data. Field-aware UTF-8 budgeting preserves objective, scope, inputs, constraints and acceptance; preparation fails with `context-budget-exceeded` before dispatch when mandatory content cannot fit. Optional evidence and Memory are reduced first, and no automatic Memory writes occur.

## Trusted Host composition

Static configuration only disables or enables the bundle. Enabled execution requires a trusted programmatic parent, authorization and operation registry:

```js
import {
  createAgentGraphHostComposition,
  createTemplateOperations,
  featureDevelopmentGraph,
} from '@local/dsh-agent-graph'
import { renderRoleHandoff } from './scripts/prompt-eval/role-handoffs.mjs'

const composition = createAgentGraphHostComposition({
  ctx,
  config: {
    enabled: true,
    databasePath: '/absolute/disposable/path/agent-graph.db',
    resources: ['repository:read', 'repository:write', 'repository:test'],
  },
  trusted: {
    resolveParent: ({ signal }) => currentLiveParentAgent,
    authorize: event => authorizeGraphEvent(event) === true,
    renderRoleHandoff,
    operations: new Map([
      ...createTemplateOperations(),
      ['project.test', authorizedProjectTestOperation],
      ['project.verify_evidence', authorizedEvidenceOperation],
    ]),
    artifactContext: {
      repositoryState: currentRepositoryRevision,
      environment: currentToolVersion,
      authorizationScope: currentOwnerScope,
    },
  },
})

const result = await composition.runtime.run(
  featureDevelopmentGraph({ allowedFiles: ['src'] }),
  { sessionId: currentLiveParentAgent.session.id },
)

await composition.dispose()
```

This example is a composition sketch, not a live-runtime acceptance result. The caller must supply the exact live parent, current authorization and registered operations. Routing uses the existing `select_subagent_model` tool; a null route stops the node. Memory reads occur only when a node declares `requirements.memory` and use the existing authorized `memory_search` tool. No automatic Memory writes occur.

## Host-independent use

`@local/dsh-agent-graph/core` exports the runtime, store, schema validation, scoped context preparation, templates and diagnostics. Inject an execution adapter with `start()` returning `{executionId, result, dispose}`. The core test adapter runs without importing DSH or Cordis.

```js
import { createGraphRuntime, createGraphStore } from '@local/dsh-agent-graph/core'

const runtime = createGraphRuntime({
  store: createGraphStore(),
  adapters: { default: deterministicAdapter },
  operations: authorizedOperations,
  authorize: event => authorize(event) === true,
})

const inspection = await runtime.run(definition)
```

`DIRECT` calls the supplied direct executor and creates no run. `DYNAMIC_GRAPH` validates an untrusted planner proposal before creating a run. `replan()` enforces the declared revision and replan ceilings. `recover()` preserves compatible completed nodes and requires current repository state for write graphs. Unknown attempts require exact-identity authorized `reconcile()`; owner approval alone cannot replay them.

## Managed task workflow

`createTaskKernel({runtime, store, authorize})` adds the persistent Task facade over the same Graph runtime and SQLite store. It does not create another scheduler. `createExecutionPlan()` compiles a natural-language objective plus optional structured steps into DIRECT, SEQUENTIAL, PARALLEL or DAG definitions; `validateExecutionPlan()` validates untrusted planner proposals before Graph authorization.

```js
import {
  createExecutionPlan,
  createGraphRuntime,
  createGraphStore,
  createTaskKernel,
} from '@local/dsh-agent-graph/core'

const store = createGraphStore({ path: '/absolute/disposable/path/tasks.db' })
const runtime = createGraphRuntime({ store, operations, adapters, authorize: authorizeGraph })
const tasks = createTaskKernel({ runtime, store, authorize: authorizeTask })
const created = await tasks.create({
  ownerKey: trustedOwnerKey,
  objective: 'Produce a verified answer',
  steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
  acceptanceCriteria: [{ id: 'answer', description: 'Answer exists', type: 'required_output', nodeId: 'execute', path: 'answer' }],
  policy: { maxReplans: 1, maxRetries: 1 },
})
const completed = await tasks.start(created.taskId, { ownerKey: trustedOwnerKey })
```

The facade supports owner-scoped `create/start/run/inspect/list`, safe `pause/resume`, `cancel`, exact UNKNOWN `reconcile`, and compact revisioned `checkpoint/checkpoints`. Task metadata, full recovery definitions and verification results use additive `task_records` and `task_checkpoints` tables in the existing Graph database. Execution attempts and events remain in their original tables. Every task control/query requires the matching trusted `ownerKey` and current task authorization.

`verifyAcceptance()` supports required-output, file, schema, consistency, calculation, source-coverage, test and custom checks through injected authorized capabilities. Required failures select the responsible node and transitive downstream scope; bounded `replan(..., {invalidate})` preserves unrelated successful work and rechecks acceptance. Critical UNKNOWN or unverified criteria prevent `COMPLETED`. Token/cost budgets are represented but enforced by the later governance integration; Graph time, concurrency, attempt and repair limits are active now.

Runtimes sharing a store serialize conflicting writes across concurrent Graph runs in the current process. Unresolved attempts retain resource protection through close/reopen until reconciliation. Critical execution state and events commit transactionally. Artifact reuse includes Graph, operation, inputs, upstream values, repository, environment and authorization identity; side-effecting operations never reuse artifacts.

## Reusable templates

- `featureDevelopmentGraph({allowedFiles})`: Explore → Plan → Implement → Verify → Review → Finalize. Explicit implementation file scope is required.
- `codeReviewGraph()`: Scope Discovery → parallel read-only analyses → Finding Aggregation → Evidence Verification → Final Report.

`project.test` and `project.verify_evidence` are registry contracts, not built-in shell commands. `graph.aggregate` and `graph.finalize` are supplied by `createTemplateOperations()` and return compact dependency results.

## Verification

```sh
npm test
node ../.agents/skills/dsh-plugin-dev/scripts/verify.mjs affected --component agent-graph
node ../scripts/release-matrix.mjs agent-graph
```

The source suite uses deterministic adapters, synthetic Host activations and temporary SQLite files. Real accounts, remote inference, production rollout, live profiles and target-backend filesystem isolation are separate acceptance boundaries. See [the design and acceptance contract](../docs/plugins/agent-graph-design.md).
