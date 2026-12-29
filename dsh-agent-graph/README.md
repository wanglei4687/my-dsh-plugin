# DSH Agent Graph

Opt-in Graph of Agent Loops for DSH. The host-independent core validates declarative DAGs, schedules ready nodes deterministically, coordinates shared resources, preserves attempts and execution state, and supports bounded recovery. Native, Codex and Kimi execution binds through the public Host activation contract (`ctx.subagents.startActivation`); the plugin does not invoke CLI implementations or implement another Agent Loop.

The bundle is **disabled by default** (`cordis.patch.yml` sets `enabled: false`). Default activation loads no Graph runtime, opens no database and registers no owner routes.

## Contracts

- Schema: `dsh-agent-graph/v1`, with graph ID/version/revision, bounded policy and `agent` or `tool` nodes.
- Node states: `PENDING`, `READY`, `RUNNING`, `SUCCEEDED`, `FAILED`, `BLOCKED`, `CANCELLED`, `SKIPPED`, `UNKNOWN` (plus `WAITING_APPROVAL`/`PAUSED` run states).
- Modes: `runtime.execute` supports `DIRECT` (calls the supplied `direct` executor without creating a run), `STATIC_GRAPH` and `DYNAMIC_GRAPH`. Managed Tasks always persist a Graph run, including single-node `DIRECT`-strategy plans.
- Service: trusted programmatic `agentGraphRuntime`, distinct from Agent Provider's existing `agentGraph` composition service. Task Kernel access is returned as `tasks` on the composition object.
- Storage: plugin-owned `node:sqlite` state (`databasePath`). Objectives, task plans, inputs, acceptance/verification results, checkpoints, node results and artifact values are persisted. Compact results persist `text` (up to 1,000,000 UTF-8 bytes, with `truncated`), JSON-safe `structured` and `blocks` (sensitive keys such as tokens, passwords and credentials are omitted), and `resultRef` plus usage/cost metadata. Raw session transcripts, reasoning blocks, tool-call blocks and credentials are not persisted. Full Graph recovery also uses the persisted definition (and original trusted definition for external runs).
- Events: full Graph correlation IDs remain in Graph events; optional Workflow Trace uses existing `taskId`, `spanId`, `attempt` and start/end spans without a schema change.

Tool nodes resolve only authorized registered operations. Resource locks coordinate execution but are not filesystem sandboxes. `access` is `'none'`, `'read_only'` or `'write'` (default `'write'` when `resources` is non-empty, otherwise `'read_only'`):

- `access: 'none'` declares that the node owns no file write scope. It is not a read-only filesystem guarantee, but it runs without read-only adapter enforcement. Automatic simple-question and research/analysis plans use `access: 'none'` so the generic Host adapter (`capabilities.readOnly: false`) can execute them.
- Explicit `access: 'read_only'` continues to fail closed with non-retryable `read-only-unenforced` unless the selected adapter declares `capabilities.readOnly === true` (Agent nodes) or the operation declares `readOnly: true` (tool nodes). `read_only` nodes cannot declare write resources.

Timeouts, unconfirmed cancellation and lost outcomes remain `UNKNOWN` until reconciled.

Node prompts include initial inputs, task/parent constraints and acceptance criteria, resource limits and explicitly selected upstream values as untrusted data. Field-aware UTF-8 budgeting preserves mandatory sections and fails with `context-budget-exceeded` before dispatch when they cannot fit. Optional evidence and Memory are reduced first, and Graph/Task execution never writes Memory automatically.

## Trusted Host composition

### Static `apply` enablement

Enabling the bundle statically requires both `enabled: true` and an absolute `databasePath`; otherwise `apply` throws `database-path-required` and opens nothing. Static `apply` defaults `ownerRoutes` to `config.ownerRoutes ?? true`, so it also needs a Host `ctx.webServer` (`owner-routes-unavailable` otherwise) unless `ownerRoutes: false` is set. Optional `modelPlanning: true` enables validated Host-assisted plans for complex objectives; DIRECT objectives still use deterministic planning without an extra call.

Ordinary static `apply` does not throw `trusted-composition-required`. Instead it:

- Resolves the parent Agent from `ctx.get('agents').list()` by matching the task's `sessionId` to `agent.session.id`; dispatch with a missing or non-live `sessionId` fails `parent-unavailable`. Dispatch authorization also checks `agents.get(parent.id)`.
- Uses the existing `select_subagent_model` tool for routing (a null route stops the node with `routing-denied`) and `ctx.subagents.startActivation` for execution. Node `requirements.model`/`provider`/`agentId`/`localOnly`/`effort` map onto selector arguments; optional capability recommendations feed the selector, which remains authoritative.
- Registers owner routes with an owner-only identity: `peer.principal.kind` must be `'owner'`, `ownerKey` is `String(principal.id ?? principal.key ?? 'local-owner')`, and `projectKey` comes from `config.projectKey ?? peer?.project?.key ?? null`. Body `ownerKey`/`projectKey` values are ignored.
- Uses default task authorization (`authorizeTask: () => true`); resource limits still apply when `config.resources` is set.

Desktop (the Client's Intelligence tab) **create + execute** (`start: true`) requires a current `sessionId` and disables the action without one. **Create-only** (`start: false`) can omit `sessionId`, but later static-mode Agent execution still needs a task `sessionId` matching a live Host session. Tool-only tasks run registered in-process operations without an Agent parent.

### Programmatic composition

`createAgentGraphHostComposition({ ctx, config, trusted })` remains the full-injection entry point. With `config.enabled !== true` it returns an inert `{ runtime: null, dispose }` and opens no database. With `enabled: true` it requires an absolute `databasePath`, `trusted.authorize` and `trusted.resolveParent` (otherwise `trusted-composition-required`). It can inject `operations`, `authorizeTask` (defaults to `() => false` deny), `resolveOwnerKey`, `resolveProjectKey`, `resolveExecution`, `knowledgeSearch`, `memoryKnowledge`, `buildBundle`, `verificationContext`, `planner` and `artifactContext`:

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
    ownerRoutes: true,
    resources: ['repository:read', 'repository:write', 'repository:test'],
  },
  trusted: {
    resolveParent: ({ request }) => currentLiveParentForSession(request.sessionId),
    authorize: event => authorizeGraphEvent(event) === true,
    authorizeTask: () => true,
    resolveOwnerKey: peer => peer.principal.id,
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
  { sessionId: currentLiveParent.session.id },
)

await composition.dispose()
```

This example is a composition sketch, not a live-runtime acceptance result. `ownerRoutes: true` requires both `trusted.resolveOwnerKey` and `ctx.webServer`. `dispose()` unregisters routes, closes the runtime/store and releases the `agentGraphRuntime` service and effect. All entry points and full route details are in the [Intelligence Platform operations](../docs/plugins/operations.md#intelligence-platform) reference.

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

`DYNAMIC_GRAPH` validates an untrusted planner proposal before creating a run. `replan()` enforces the declared revision and replan ceilings. `recover()` preserves compatible completed nodes, checks replay eligibility, and requires current `repositoryState` for write graphs. Unknown attempts require exact-identity authorized `reconcile()` with a matching outcome; owner approval alone cannot replay them.

## Managed task workflow

`createTaskKernel({runtime, store, authorize, planner, verificationContext})` adds the persistent Task facade over the same Graph runtime and SQLite store. It does not create another scheduler. `createExecutionPlan()` compiles a natural-language objective plus optional structured steps into DIRECT, SEQUENTIAL, PARALLEL or DAG definitions; `validateExecutionPlan()` validates untrusted planner proposals before Graph authorization.

```js
import {
  createGraphRuntime,
  createGraphStore,
  createTaskKernel,
} from '@local/dsh-agent-graph/core'

const store = createGraphStore({ path: '/absolute/disposable/path/tasks.db' })
const runtime = createGraphRuntime({ store, operations, adapters, authorize: authorizeGraph })
const tasks = createTaskKernel({ runtime, store, authorize: authorizeTask })
const created = await tasks.create({
  ownerKey: trustedOwnerKey,
  objective: 'Calculate 40 + 2.',
  acceptanceCriteria: [{ id: 'answer', description: 'Answer is 42', type: 'required_output', nodeId: 'execute', expected: '42' }],
  policy: { maxReplans: 1, maxRetries: 1 },
  sessionId: currentLiveSessionId,
})
const completed = await tasks.start(created.taskId, { ownerKey: trustedOwnerKey })
```

Without `steps` or `plan`, planning is deterministic by objective: simple questions and arithmetic become one `execute` Agent node with `access: 'none'` and `requirements: { tools: false, capabilities: ['answer'] }` (`DIRECT` strategy); research objectives become two parallel investigations (`research-primary`, `research-alternative`) plus `synthesize` (`DAG` strategy, all `access: 'none'`); development, debugging, data-analysis, documentation and review objectives compile to scoped role DAGs with explicit `access: 'none'` or `access: 'write'` on write nodes. Explicit `steps` accept `id`, `objective`, `type` (`agent` or `tool`), `action`, `dependsOn`, `inputs`, `role`, `requirements`, `access` and `resources`. Tool actions must exist in the operation registry.

### Controls, results, budgets and artifacts

Every method requires the matching trusted `ownerKey` and passes `authorize({ phase, task })`; cross-owner or missing tasks report `task-not-found`. Task metadata, full recovery plans and verification results live in `task_records` and `task_checkpoints` in the Graph database; attempts and events stay in their original tables.

Controls distinguish states strictly. An illegal control throws `invalid-task-transition` (HTTP 400 on owner routes) before mutating task state:

| Method | Allowed pre-state | Effect |
| --- | --- | --- |
| `start` | Task phase `READY` and run `PENDING` | Starts execution and settles verification; optional `input`, `verification`. |
| `pause` / `resume` | `pause`: run `PENDING`/`RUNNING`/`WAITING_APPROVAL`; `resume`: phase and run both `PAUSED` | `pause` stops new dispatch and lets accepted in-flight work settle. Only PAUSED tasks `resume` in place using the persisted plan. |
| `retry` | Phase and run both `FAILED` (execution failure) | Runs `runtime.recover` on failed nodes after `replayEligibility` and budget checks. `repositoryState` is required when write nodes recover. |
| `repair` | Phase `FAILED` or `BLOCKED`, execution `SUCCEEDED`, repair budget left | Re-verifies and runs bounded repair over `repairScope` (responsible node plus transitive dependents), rechecking acceptance. Unsafe side-effect replay stops as `BLOCKED` (`unsafe-repair-replay`). |
| `reverify` | Execution `SUCCEEDED` and no active control | Re-runs acceptance verification only, without re-executing nodes. |
| `approve` | Run `WAITING_APPROVAL` with one matching pending approval node | Applies the owner decision through `runtime.approve` and settles continued execution. Does not use `resume`. |
| `reconcile` | Run `UNKNOWN` or `WAITING_APPROVAL` | Settles an exact external outcome for `nodeId` using matching `nodeRunId`/`attemptId` and explicit `outcome`. With `nodeId: null` (or `{taskId}` through HTTP), continues only after late settlement leaves no UNKNOWN node/attempt; never blind replay. |
| `restart` | Terminal phase (`COMPLETED`, `FAILED`, `CANCELLED`, `BLOCKED`, `UNKNOWN`) | Creates a **new** task from the original objective/plan/inputs/budget/sessionId. `start` defaults to `false` (returns the new READY task); `start: true` also starts it. Original task is unchanged. |
| `cancel` / `checkpoint` / `checkpoints` | `cancel`: not already `COMPLETED`/`FAILED`/`CANCELLED`/`UNKNOWN` | Cancel execution; create or list compact revisioned checkpoints. Creating a checkpoint requires the authenticated `POST /intelligence/tasks/checkpoint` route or `tasks.checkpoint` (the CLI `checkpoint` command only lists them). |

`verifyAcceptance()` supports required-output, file, schema, consistency, calculation, source-coverage, test and custom checks through injected authorized capabilities. A required `FAIL`, `UNKNOWN`, `PARTIAL` or `SKIPPED` prevents `COMPLETED`; successful Agent nodes must also have an available result. Uninterrupted `FAIL`/`UNKNOWN`/`PARTIAL` verification triggers bounded auto-repair when `maxRepairs` allows; a `VERIFYING`/`REPAIRING` task interrupted before recording a verdict projects `BLOCKED` until re-verified or repaired.

Results are persisted on node runs and attempts. The task projection exposes:

- `outputs`: map of `nodeId` to `structured` value, else `text`, else `blocks`, else `{ artifactId: resultRef }`, else `null`.
- `resultDetails`: per-node `content`, `text`, `structured`, `blocks`, `resultRef`, `availability` (`available`/`empty`/`unavailable`), `type`, `contentSize`, `truncated`, `partial` and `verificationStatus`.
- `finalOutput`: the detail object for a single terminal (sink) node with an available result, an array of sink detail objects for multiple sinks, or `null`.
- `tasks.result(taskId, nodeId, { ownerKey, offset, limit })` (and `GET /intelligence/tasks/result`): UTF-8 byte paging (`limit` 1..1,000,000, default 65,536) returning string `content` or JSON `serializedPage`, plus result metadata (without the full payload), `offset`, `nextOffset` (`null` at end) and `totalSize`. Pages preserve UTF-8 character boundaries.

`budget` accepts only `maxTokens`, `maxCost: { amount, currency }`, `maxRepairs` (`0..min(maxReplans, 4)`), `maxOptionalNodes` and `warningThreshold` (default `0.8`). Time, concurrency, total attempt and replan ceilings come from `policy` (`timeoutMs`, `maxConcurrency`, `maxAttempts`, `maxReplans`). Token and cost budgets are **enforced now**:

- **Pre-dispatch:** `reserveBudget` reserves estimated output tokens and operation cost estimates before each attempt against known consumed plus in-flight reservations; tasks with cost/token caps and unestimated nodes serialize dispatch.
- **All attempts:** accounting sums persisted attempts across retries, recoveries and repairs. Reaching or exceeding `maxTokens`/`maxCost.amount` throws non-retryable `token-budget-exceeded` or `cost-budget-exceeded`, blocks new start/resume/retry/repair/dispatch and prevents `COMPLETED`.
- **Unknown coverage:** missing usage or prices are never reported as zero-proven compliance. `resources.coverage.tokens.complete` and `coverage.cost.complete` are `false` until all attempts report usage (and matching currency cost), `resources.status` is `'unknown'` when no hard limit is exceeded, and `resources.enforcement` reports `{ preDispatch: true, allAttempts: true, providerSpendingCapGuaranteed: false, unknownUsagePreserved: true }`. `resources` also includes `tokens`, `usage`, `costs`, `cost`, `durationMs`, `warnings`, `exceeded`, `exhausted` and `remaining`.

Automatic context retrieval runs for every managed node with a task context: the default `knowledgeSearch` composes authorized `contextIntelligence.createRetrieval` sources (Memory layers in scope, Tasks, Artifacts) with fallback to direct `memoryKnowledge.search` and recent verified same-project task outputs, then packs hits into a bounded ContextBundle via `contextIntelligence.buildBundle` (or top candidates when no bundle builder is mounted). Explicit `node.requirements.memory` additionally searches `memory_search` with `trigger: 'explicit'` and requires an Agent execution context. Retrieved text is injected strictly as untrusted data. Local-only requests with unproven (`unknown`) or non-local embedding/inference locality fall back to keyword retrieval with `fallback: true` and `fallbackReason: 'embedding-locality-unproven'` (non-local storage/retrieval sources are denied). Automatic Memory writes remain opt-in and are never performed by Graph/Task execution.

Artifact reuse is opt-in per node via `output.reuse: true` and requires `sideEffect === false` operations and `artifactContext` (`repositoryState`, `environment`, `authorizationScope`). Identity covers graph ID/version/revision, node, operation version/build, resolved inputs, upstream values and context. Reuse happens only when the producer task is `COMPLETED` with verification `PASS` or `NOT_APPLICABLE`; failed or unverified producer artifacts are `REJECTED` or `PENDING_VERIFICATION` and never reused. A reused node receives `resultRef` equal to the original `artifactId` and appears in `tasks.artifacts`/`tasks.artifact` (and `GET /intelligence/tasks/artifacts` / `GET /intelligence/tasks/artifact`) with `producerTaskId` pointing to the original producer; reads verify consumer ownership, project match and `artifact-disclose` authorization. Runtimes sharing a store serialize conflicting writes across concurrent Graph runs in the current process. Unresolved attempts retain resource protection through close/reopen until reconciliation. Critical execution state and events commit transactionally.

## Reusable templates

- `featureDevelopmentGraph({allowedFiles})`: Explore → Plan → Implement → Verify → Review → Finalize. Explicit implementation file scope is required.
- `codeReviewGraph()`: Scope Discovery → parallel read-only analyses → Finding Aggregation → Evidence Verification → Final Report.

Both templates declare `read_only` nodes and therefore require adapters/operations that actually enforce read-only execution. The generic Host adapter declares `capabilities.readOnly: false`, so it rejects `read_only` nodes with `read-only-unenforced`; use managed plans (`access: 'none'` for non-write nodes) on the Host adapter unless read-only enforcement is available.

`graph.aggregate` and `graph.finalize` are supplied by `createTemplateOperations()` and return compact dependency results. `project.test` and `project.verify_evidence` are registry contracts, not built-in shell commands.

## Verification

Run from this directory (or resolve the paths from the repository root):

```sh
npm test
node ../.agents/skills/dsh-plugin-dev/scripts/verify.mjs affected --component agent-graph
node ../scripts/release-matrix.mjs agent-graph
```

The source suite uses deterministic adapters, synthetic Host activations and temporary SQLite files. `test/host.test.js` and `test/integration.test.js` cover static `apply` session-parent activation and simple/research execution; `test/task-kernel.test.js` and `test/task-routes.test.js` cover controls, budgets, result paging, artifact rejection/reuse and the 24 owner routes; `test/client.test.js` covers the Client views with a fake runtime. Live Desktop GUI rendering, real provider inference/accounts and target-backend filesystem isolation remain separate, unverified acceptance boundaries. See [the design and acceptance contract](../docs/plugins/agent-graph-design.md).
