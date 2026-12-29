# Conversation: Managed intelligence tasks from simple answers to recovery and reuse

This example shows synthetic flows through real public entry points: `@local/dsh-agent-graph` static `apply` or `createAgentGraphHostComposition`, the authenticated `/intelligence/*` owner routes, the Task Kernel API and `scripts/intelligence.mjs`. Response values are **illustrative and abbreviated** (selected fields only), not a live Desktop or real-provider result. The complete route catalog and field semantics are in [Intelligence Platform](../../docs/plugins/operations.md#intelligence-platform) and the [plugin guide](../../dsh-agent-graph/README.md).

## Prerequisites and defaults

- The checked-in static bundle is disabled (`dsh-agent-graph/cordis.patch.yml` has `enabled: false`) and creates no database. Enable it with `config.enabled: true` plus an absolute `config.databasePath` (for example `/absolute/disposable/agent-graph.db`); a relative path throws `database-path-required`.
- Static `apply` defaults `ownerRoutes` to `config.ownerRoutes ?? true`, so an enabled bundle needs the Host `ctx.webServer` (`owner-routes-unavailable` otherwise) unless `ownerRoutes: false` is set. Programmatic composition defaults `ownerRoutes` to off; enabling it needs `trusted.resolveOwnerKey` and `ctx.webServer`.
- Static `apply` resolves a task's Agent parent from `ctx.get('agents').list()` by matching task `sessionId` to `agent.session.id`, routes through `select_subagent_model` and executes via `ctx.subagents.startActivation`. Programmatic `createAgentGraphHostComposition` instead injects `trusted.authorize`, `trusted.resolveParent`, `trusted.operations` and `trusted.authorizeTask` (which otherwise defaults to deny). Both require `ownerKey` authorization on every task call; HTTP `ownerKey` comes from the authenticated owner peer (`peer.principal.kind === 'owner'`) and body `ownerKey` is ignored.
- Desktop (the Client's **Intelligence** tab) **create + execute** requires a current `sessionId` (`start: true` is disabled in the Client without one). **Create-only** (`start: false` or omitted) can omit `sessionId`, but later static-mode Agent execution still needs a task `sessionId` matching a live Host session.
- `memoryKnowledge` is needed only for Memory routes (and automatic node retrieval). It requires `knowledgeAuthorize` or the Host `memoryKnowledgeAuthorization` boundary. Automatic Memory writes stay opt-in (`autoSave` default `false`) and are never triggered by these examples.
- All workspaces and database files below are disposable. `task.answer` in artifact snippets is a synthetic, deterministic tool operation, not a built-in operation of the package.

## 1. Simple question (`DIRECT` strategy, `access: 'none'`)

Ask a simple question over HTTP with no `steps`. Planning compiles it to one `execute` Agent node with `access: 'none'` and `requirements: { tools: false, capabilities: ['answer'] }`:

```http
POST /intelligence/tasks
Content-Type: application/json

{
  "objective": "Calculate 40 + 2.",
  "sessionId": "session-synthetic-1",
  "constraints": ["Return only the final number."],
  "acceptanceCriteria": [
    { "id": "answer", "description": "The answer is exactly 42", "type": "required_output", "nodeId": "execute", "expected": "42" }
  ],
  "policy": { "maxRetries": 1, "maxReplans": 1 },
  "start": true
}
```

When the Host activation returns visible text `"42"` and acceptance passes, the task projection contains (selected fields):

```json
{
  "task": {
    "taskId": "task-synthetic-1",
    "status": "COMPLETED",
    "executionStatus": "SUCCEEDED",
    "verificationStatus": "PASS",
    "plan": { "strategy": "DIRECT" },
    "outputs": { "execute": "42" },
    "finalOutput": { "nodeId": "execute", "availability": "available", "type": "text", "content": "42" },
    "resultAvailability": "AVAILABLE"
  }
}
```

`access: 'none'` means the node owns no file write scope; it is **not** read-only filesystem isolation, and the generic Host adapter (`capabilities.readOnly: false`) can run it. Two safe-stop behaviors differ:

- Explicit `access: 'read_only'` on a step still fails closed on that adapter with non-retryable `read-only-unenforced` because read-only filesystem enforcement is not proven.
- A null `select_subagent_model` route stops the node with `routing-denied`; a `sessionId` with no live parent in `ctx.agents` fails with `parent-unavailable`. Neither produces a completed task.

To inspect and page the persisted answer rather than fetching the full task projection:

```http
GET /intelligence/tasks/result?taskId=task-synthetic-1&nodeId=execute&offset=0&limit=64
```

```json
{
  "result": {
    "nodeId": "execute",
    "availability": "available",
    "type": "text",
    "content": "42",
    "offset": 0,
    "nextOffset": null,
    "totalSize": 2
  }
}
```

Results persist `text` (up to 1,000,000 UTF-8 bytes), `structured`, `blocks` and `resultRef` across database reopen. Raw session transcripts, reasoning blocks, tool-call blocks and credentials are not persisted.

## 2. Research and multi-Agent DAG

Omitting `steps` on a research objective builds a 3-node `DAG`: `research-primary` and `research-alternative` run in parallel (up to `policy.maxConcurrency`), and `synthesize` depends on both via `inputs`. All three use `access: 'none'` so they can run through ordinary Host Agent activation without claiming filesystem isolation:

```http
POST /intelligence/tasks
Content-Type: application/json

{
  "objective": "Research renewable energy adoption, compare independent evidence, and synthesize conclusions",
  "sessionId": "session-synthetic-1",
  "policy": { "maxConcurrency": 2, "maxReplans": 1 },
  "start": true
}
```

Illustrative projection after all three Host activations succeed (source fixture uses deterministic outputs `'Primary evidence A'`, `'Alternative evidence B'`, `'Coherent synthesis of A and B'`):

```json
{
  "task": {
    "taskId": "task-synthetic-research",
    "status": "COMPLETED",
    "plan": {
      "strategy": "DAG",
      "definition": {
        "nodes": [
          { "id": "research-primary", "type": "agent", "access": "none", "dependsOn": [] },
          { "id": "research-alternative", "type": "agent", "access": "none", "dependsOn": [] },
          { "id": "synthesize", "type": "agent", "access": "none", "dependsOn": ["research-primary", "research-alternative"] }
        ]
      }
    },
    "outputs": {
      "research-primary": "Primary evidence A",
      "research-alternative": "Alternative evidence B",
      "synthesize": "Coherent synthesis of A and B"
    },
    "finalOutput": { "nodeId": "synthesize", "content": "Coherent synthesis of A and B" }
  }
}
```

For a custom multi-Agent DAG, pass `steps` (each with `id`, `objective`, optional `type` defaulting to `agent`, `dependsOn`, `inputs`, `role` and `requirements` such as `agentId` or `model` for strict selector pinning). `steps` do not accept `output`; set `output.reuse` on a full `plan` as shown in section 5. Paging a longer synthesis uses `GET /intelligence/tasks/result?taskId=task-synthetic-research&nodeId=synthesize&offset=0&limit=20`, which returns `"content": "Coherent synthesis o"`, `"nextOffset": 20`, `"totalSize": 29` (illustrative envelope); follow `nextOffset` until it is `null`.

## 3. Strict task controls and recovery

Controls use separate endpoints and reject the wrong state with HTTP 400 (`invalid-task-transition`) **without changing task state**. Use `GET /intelligence/tasks/inspect?taskId=...` first to read current `status`, `executionStatus`, `verificationStatus`, `availableActions`, `nodes` and `attempts`:

| Situation | Real call | Why / effect |
| --- | --- | --- |
| Start an unstarted create-only task | `POST /intelligence/tasks/start` with `{"taskId":"task-synthetic-1"}` | Allowed only when phase is `READY` and run `PENDING`. |
| Pause a running task, then continue it | `POST /intelligence/tasks/pause` then `POST /intelligence/tasks/resume` with `{"taskId":"task-synthetic-1"}` | `resume` is **only** for `PAUSED` (phase and run both `PAUSED`), including after reopen. `resume` on a `FAILED` run returns 400 and changes nothing. |
| Execution failed | `POST /intelligence/tasks/retry` with `{"taskId":"task-failed-1","repositoryState":"commit-synthetic-2"}` | `retry` requires phase and run both `FAILED`. It recovers failed nodes via `runtime.recover` after replay-safety checks; write nodes need `repositoryState`. |
| Execution succeeded but acceptance failed/blocked | `POST /intelligence/tasks/reverify` or `POST /intelligence/tasks/repair` with `{"taskId":"task-verify-1"}` | `reverify` re-checks acceptance without re-running nodes. `repair` invalidates only responsible nodes and downstream dependents within `budget.maxRepairs` and refuses unsafe side-effect replay (`unsafe-repair-replay`). |
| Attempt outcome `UNKNOWN` | `POST /intelligence/tasks/reconcile` (body below) | Requires run `UNKNOWN`/`WAITING_APPROVAL` with a matching UNKNOWN latest attempt. Verify the external outcome first; approval, `resume` or `retry` cannot bypass reconciliation. |
| Start over from a terminal task | `POST /intelligence/tasks/restart` with `{"taskId":"task-cancelled-1","start":true}` | Creates a **new** task (new `taskId`, cloned plan/budget/session) and optionally starts it; the old task is unchanged. With `start` omitted (default `false`), the new task stays `READY`. |

Exact reconciliation body (identities from `inspect`):

```http
POST /intelligence/tasks/reconcile
Content-Type: application/json

{
  "taskId": "task-unknown-1",
  "nodeId": "execute",
  "nodeRunId": "node-run-synthetic-1",
  "attemptId": "attempt-synthetic-1",
  "outcome": { "status": "SUCCEEDED", "text": "42" }
}
```

`outcome.status` must be `SUCCEEDED`, `FAILED`, `CANCELLED` or `UNKNOWN`. A mismatched `nodeRunId` or `attemptId` fails `invalid-reconciliation` (HTTP 400) without settling the task. Supplying `SUCCEEDED` also checks disclosure authorization before persisting the result.

Local recovery guidance (never mutates the run through a control API):

```sh
node scripts/intelligence.mjs recovery task-unknown-1 --db /absolute/disposable/agent-graph.db --owner local-owner
```

`recovery` recommends `reconcile` for UNKNOWN, `resume` for PAUSED, `retry` for FAILED execution, `reverify`/`repair`/`restart` for failed verification on `SUCCEEDED` execution, and `restart` for CANCELLED tasks.

## 4. Cross-session Memory and locality fallback

Explicit Memory operations work across sessions without enabling automatic writes. `memoryKnowledge` must be mounted and authorized; otherwise `GET /intelligence/memory` returns `available: false` and write routes return HTTP 503. For non-personal layers, `projectKey` is bound from trusted peer resolution (`resolveProjectKey` / static config `projectKey`), not from the request body.

In session A, save and pin a project convention explicitly:

```http
POST /intelligence/memory/save
Content-Type: application/json

{
  "layer": "project",
  "content": "Release notes are generated from the changelog script before tagging.",
  "tags": ["release", "convention"]
}
```

In session B, search it, inspect pin state or read supersession history:

```http
GET /intelligence/memory?layer=project&query=release%20notes&limit=5
GET /intelligence/memory/history?layer=project&id=memory-synthetic-1
POST /intelligence/memory/pin
Content-Type: application/json

{
  "id": "memory-synthetic-1",
  "layer": "project",
  "pinned": true
}
```

Explicit updates (`POST /intelligence/memory/update` with `{ "id", "layer", "content" }`) supersede rows and retain history; deletes (`POST /intelligence/memory/delete`) require confirmed deletion.

Managed tasks also retrieve knowledge **automatically** at node context preparation: the composition's `knowledgeSearch` queries authorized Memory/Task/Artifact retrieval sources (falling back to direct `memoryKnowledge.search` and recent verified same-project task outputs) and packs results into a bounded ContextBundle via `contextIntelligence.buildBundle`, injected as untrusted `Relevant Memory` text. Separate `node.requirements.memory` opts into `memory_search` and requires an Agent execution context.

Local-only fallback is safe when locality is unproven. Setting task `authorization: { "localOnly": true }` puts the task retrieval scope into local-only mode (node `requirements.localOnly: true` also marks the retrieval scope local-only). With `memoryKnowledge` locality `unknown` rather than proven `local` (any of `storage`/`retrieval`/`embedding`/`modelInference` not `'local'`), semantic retrieval is not attempted: `memoryKnowledge` search switches to `mode: 'keyword'` with `fallback: true` and `fallbackReason: 'embedding-locality-unproven'`, and `contextIntelligence` retrieval denies sources whose `storage`/`retrieval` locality is not `'local'` (`local-only-retrieval`, zero disclosed hits). Separate `GET /intelligence/memory` responses also surface `mode` and `fallback` (for example `embedding-unavailable` or `embedding-failed` keyword fallbacks), though that route does not itself pass `localOnly`. Nothing falls back to a remote embedding call to answer a local-only task query.

## 5. Artifact publication, rejection, reuse and cross-task references

`output.reuse: true` applies only to `tool` nodes (`validation` rejects Agent `reuse: true`) whose operation declares `sideEffect: false`. It also needs `artifactContext` (`repositoryState`, `environment`, `authorizationScope`) in the runtime composition, plus a `plan` because `steps` omit `output`:

```js
import {
  createExecutionPlan,
  createGraphRuntime,
  createGraphStore,
  createTaskKernel,
} from '@local/dsh-agent-graph/core'

const store = createGraphStore({ path: '/absolute/disposable/reuse.db' })
const runtime = createGraphRuntime({
  store,
  operations: syntheticOperations, // Map with 'task.answer': { readOnly: true, sideEffect: false, version: '1', build: 'b1', execute }
  adapters: {},
  authorize: () => true,
  artifactContext: { repositoryState: 'commit-a', environment: 'tool-v1', authorizationScope: 'synthetic-owner' },
})
const tasks = createTaskKernel({ runtime, store, authorize: () => true })

// createExecutionPlan output is deeply frozen, so clone before adding node output policy.
const plan = structuredClone(createExecutionPlan({
  objective: 'Produce a verified answer',
  steps: [{ id: 'execute', objective: 'Produce the answer', type: 'tool', action: 'task.answer' }],
}))
plan.definition.nodes[0].output = { reuse: true }

const baseRequest = {
  ownerKey: 'synthetic-owner',
  plan,
  sessionId: 'session-synthetic-1',
}
const rejected = await tasks.run({
  ...baseRequest,
  acceptanceCriteria: [
    { id: 'wrong', description: 'Reject producer', type: 'required_output', nodeId: 'execute', path: 'answer', expected: 43 },
  ],
})
// rejected.status === 'FAILED'; tasks.artifacts(rejected.taskId, { ownerKey: 'synthetic-owner' })[0].publicationState === 'REJECTED'

const producer = await tasks.run(baseRequest) // Re-executes task.answer because the rejected artifact is not reused.
const consumer = await tasks.run({ ...baseRequest, sessionId: 'session-synthetic-2' }) // Reuses without re-executing.
// producer.status === 'COMPLETED', consumer.status === 'COMPLETED'
// consumer.artifacts[0].artifactId === producer.artifacts[0].artifactId (stored on node resultRef)
// consumer.artifacts[0].producerTaskId === producer.taskId
await tasks.close()
```

The same artifact reference resolves from the consuming task and a later session through HTTP or CLI, subject to owner/project scope and `artifact-disclose` authorization:

```http
GET /intelligence/tasks/artifacts?taskId=task-consumer-3
GET /intelligence/tasks/artifact?taskId=task-consumer-3&artifactId=artifact-synthetic-1
```

Illustrative `{ "artifact": ... }` response (selected fields):

```json
{
  "artifact": {
    "artifactId": "artifact-synthetic-1",
    "producerTaskId": "task-producer-2",
    "taskId": "task-consumer-3",
    "nodeId": "execute",
    "value": { "answer": 42 },
    "publicationState": "REUSABLE",
    "verificationStatus": "PASS",
    "reusable": true,
    "available": true
  }
}
```

Note `producerTaskId` names the original producer while `taskId` is the consumer task passed to the query. Reuse requires an exact identity match (graph version/revision, node, operation version/build, inputs, upstream values, repository, environment, authorization scope) and a producer task that is `COMPLETED` with `PASS` or `NOT_APPLICABLE` verification — never semantic similarity. Side-effecting operations cannot publish reusable artifacts (`invalid-artifact-operation`). A general cross-session Artifact registry and semantic reuse remain gated. The corresponding offline CLI reads are:

```sh
node scripts/intelligence.mjs artifacts task-consumer-3 --db /absolute/disposable/reuse.db --owner synthetic-owner
node scripts/intelligence.mjs artifacts task-consumer-3 --artifact artifact-synthetic-1 --db /absolute/disposable/reuse.db --owner synthetic-owner
```

## 6. Budget limits, unknown coverage and diagnostics

Token and cost budgets are enforced now. Pass `maxTokens`/`maxCost` in `budget` and attempt/replan/concurrency limits in `policy` (`maxAttempts` in `budget` is rejected with `invalid-budget`):

```http
POST /intelligence/tasks
Content-Type: application/json

{
  "objective": "Produce a bounded verified answer",
  "sessionId": "session-synthetic-1",
  "budget": {
    "maxTokens": 50000,
    "maxCost": { "amount": 0.25, "currency": "USD" },
    "warningThreshold": 0.8,
    "maxRepairs": 1
  },
  "policy": { "maxAttempts": 8, "maxReplans": 1, "maxConcurrency": 1 },
  "start": true
}
```

Enforcement behavior:

- **Pre-dispatch and all attempts:** every attempt reserves `requirements.outputTokens` and operation cost estimates against consumed plus in-flight reservations before dispatch. Accounting sums all persisted attempts, including retries, repairs and recoveries. Reaching or exceeding a hard limit raises non-retryable `token-budget-exceeded` or `cost-budget-exceeded` and prevents `COMPLETED`; exhausted budgets also block `start`/`resume`/`retry`/`repair` and node retries. Nodes without estimates serialize behind running work when token/cost caps are active.
- **Unknown coverage:** when provider/adapter responses omit usage or price, `resources` does not treat missing usage as proven zero. Illustrative `resources` fields on an inspected task:

```json
{
  "resources": {
    "status": "unknown",
    "tokens": 12000,
    "cost": { "amount": null, "currency": "USD" },
    "warnings": [],
    "exceeded": [],
    "exhausted": [],
    "remaining": { "tokens": 38000, "cost": null, "attempts": 5, "repairs": 1, "replans": 1 },
    "coverage": {
      "tokens": { "coveredAttempts": 1, "totalAttempts": 3, "complete": false },
      "cost": { "currency": "USD", "known": false, "unknownAttempts": 3, "totalAttempts": 3, "complete": false }
    },
    "enforcement": {
      "preDispatch": true,
      "allAttempts": true,
      "providerSpendingCapGuaranteed": false,
      "unknownUsagePreserved": true
    }
  }
}
```

`status` is `unknown` when coverage is incomplete without a hard breach, and `warning`/`exhausted`/`exceeded`/`within`/`not_configured` otherwise. `providerSpendingCapGuaranteed: false` states that local budget accounting is not a provider billing cap.

For diagnostics and settings, with `taskId` required on diagnostics:

```http
GET /intelligence/settings
GET /intelligence/diagnostics?taskId=task-synthetic-1
```

`/intelligence/diagnostics` returns `taskDiagnostics` redacted export when the optional service is mounted, or a compact summary of task status, progress, resources, attempt counts and node failures. Neither makes telemetry mandatory.

## 7. Local health, checkpoints, backup and restore

For the disposable database (all paths absolute). `health` is read-only; `inspect`/`tasks`/`checkpoint`/`recovery`/`result`/`artifacts` validate the file read-only first, then open the store and additively ensure schema (`lifecycle_json` column and missing tables), without executing nodes:

```sh
node scripts/intelligence.mjs health --db /absolute/disposable/agent-graph.db --owner local-owner
node scripts/intelligence.mjs inspect task-synthetic-1 --db /absolute/disposable/agent-graph.db --owner local-owner
node scripts/intelligence.mjs result task-synthetic-1 --node execute --db /absolute/disposable/agent-graph.db --owner local-owner --offset 0 --limit 64
node scripts/intelligence.mjs checkpoint task-synthetic-1 --db /absolute/disposable/agent-graph.db --owner local-owner
node scripts/intelligence.mjs backup --db /absolute/disposable/agent-graph.db --output /absolute/disposable/backup-new.db
node scripts/intelligence.mjs restore --backup /absolute/disposable/backup-new.db --output /absolute/disposable/restored-new.db
```

The CLI `checkpoint` command **lists** checkpoints; create them with authenticated `POST /intelligence/tasks/checkpoint` or `tasks.checkpoint`. `health` fails with `schema-mismatch` on a database missing the seven required core tables/columns rather than migrating it. `backup` includes committed WAL data and writes mode `0600` snapshots; `backup` and `restore` refuse existing destinations or SQLite sidecars (`destination-exists`), verify `integrity_check` and task/run counts, and never create missing parent directories. Restore into a new absolute path and point a fresh composition at it for rollback.

## Verified source scope and remaining acceptance

Executable source fixtures covering these flows are `dsh-agent-graph/test/host.test.js` (ordinary static `apply` session-parent execution), `dsh-agent-graph/test/integration.test.js` (simple question and automatic research `DAG`), `dsh-agent-graph/test/task-kernel.test.js` (controls, budgets, artifact rejection/reuse and result paging), `dsh-agent-graph/test/task-routes.test.js` (all 23 owner routes, owner auth and memory operations), `dsh-agent-graph/test/client.test.js` (Intelligence tab with fake runtime, `sessionId` create+execute gating and lazy artifact preview), `platform-contracts/test/intelligence-knowledge.test.mjs`, `dsh-context/test/retrieval.test.js`, `dsh-memory/test/knowledge-service.test.mjs`, `dsh-observability/test/task-diagnostics.test.js` and `scripts/intelligence.test.mjs`.

Those tests use deterministic adapters, synthetic Host activations, fake Client runtimes and temporary SQLite databases. Live Desktop GUI rendering, real Provider accounts/inference spending, real remote embeddings, and production profile rollout have **not** been verified by these examples.
