# Operations

The operational and tool behavior reference for Memory, Model Routing and Observability, including cross-plugin workflows. Use the [roadmap](../roadmap.md#next-development-batch) for implementation authority. Dated operational results are not current acceptance.

## Reading Guide

| Task | Read |
| --- | --- |
| Resolve Memory pins or scope | [Pin precedence](#record-types-and-precedence), [project visibility](#storage-and-visibility) and relevant [tool behavior](#tool-execution); for general usage start at [Memory](#memory) |
| Select or audit a child | [Model Routing](#model-routing), [selector](#from-delegation-to-recommendation), [locality](#locality-authorization-and-endpoint-availability), [execution](#execution-feedback-and-replay) |
| Read costs or diagnose an Observability run | [Observability](#observability), [cost interpretation](#interpret-costs), [capture](#capture-and-storage), [trace contract](../trace-contract.md); the [usage summary](#usage-summary-tool) is a separate read surface |
| Resume a task or diagnose a repeated failure | [Workflow governance](#workflow-governance), [resume](#resume-a-task), [reliability design](#tool-and-model-reliability); read the [dated sample](#evidence-and-counting-rules) only for reproduction or reconciliation |
| Investigate retrieval quality or endpoint comparisons | [Memory comparison](#compare-retrieval-channels) or [Routing replay](#compare-endpoint-health-offline); distinguish procedures from dated samples |
| Run offline evaluation or development-tool readiness checks | [Memory verification](#memory-verification), [offline readiness and tooling checks](#offline-readiness-and-tooling-checks) |
| Enable Agent Graph, call owner `/intelligence/*` routes or control/recover managed tasks | [Intelligence Platform](#intelligence-platform) |

## Intelligence Platform

The managed platform reuses Agent Graph's scheduler, Task Kernel and SQLite database. See the [plugin guide](../../dsh-agent-graph/README.md) and [design](agent-graph-design.md). All `/intelligence/*` HTTP routes are exact, `auth: 'required'`, owner-only: `peer.principal.kind` must be `'owner'`, `resolveOwnerKey(peer)` must return a non-empty string of at most 256 characters, and body `ownerKey`/`projectKey` values are stripped or ignored. Non-owner peers get HTTP 403. Errors map to 400 (invalid argument or `invalid-task-transition`), 403 (unauthorized), 404 (missing or unowned task/artifact, or unknown node), 405 (wrong method, with `allow`), 409 (concurrent task control/revision conflict) and 500.

**Enablement and defaults:**

- The checked-in static bundle stays disabled (`dsh-agent-graph/cordis.patch.yml` has `enabled: false`) and creates no database.
- Static `apply` enables with `config.enabled: true` plus an absolute `config.databasePath` (otherwise `database-path-required`). It defaults `ownerRoutes` to `config.ownerRoutes ?? true`; `ownerRoutes: true` requires a Host `ctx.webServer` (`owner-routes-unavailable` otherwise).
- Static `apply` resolves the parent Agent from `ctx.get('agents').list()` by matching the run's `sessionId` to `agent.session.id` (missing/mismatched session fails node dispatch with `parent-unavailable`), checks `agents.get(parent.id)` on dispatch, and runs through `select_subagent_model` and `ctx.subagents.startActivation`. It uses `authorizeTask: () => true` and a default `resolveOwnerKey` derived from `principal.id ?? principal.key ?? 'local-owner'`.
- Optional `modelPlanning: true` wraps deterministic planning with `createHostModelPlanner`: simple DIRECT objectives make no extra call; complex objectives use one caller-delivered Host activation, accept only bounded validated `dsh-execution-plan/v1` JSON, and fall back to the deterministic plan when optional model planning is unavailable or its proposal is invalid. The planner receives the full managed objective/constraints/criteria/inputs/explicit steps/scope/authorization/policy/budget and uses the same authorized `select_subagent_model` path and live session parent as execution. Dispatch/disclosure denial and cancellation stop planning. `planningEvidence` records requested/actual mode, attempt/acceptance, fallback, route and known/unknown usage/cost.
- Programmatic `createAgentGraphHostComposition({ ctx, config, trusted })` returns frozen `{ runtime, tasks, dispose }` and provides `agentGraphRuntime`. With `enabled: true` it still requires an absolute `databasePath`, `trusted.authorize` and `trusted.resolveParent` (`trusted-composition-required` otherwise), and lets callers inject `operations`, `authorizeTask` (defaults to deny `() => false`), `resolveOwnerKey`, `knowledgeSearch`, `planner`, `verificationContext` and `artifactContext`. For programmatic composition `ownerRoutes` defaults to off; `ownerRoutes: true` requires `trusted.resolveOwnerKey` and `ctx.webServer`.

### Start and control a task

Use `tasks.create({ ownerKey, objective, projectKey, sessionId, steps, plan, acceptanceCriteria, inputs, constraints, authorization, policy, budget })` then `tasks.start(taskId, { ownerKey })`, or `tasks.run(request, options)` to combine both. Tasks persist as `STATIC_GRAPH` runs. Without `steps`/`plan`, `createExecutionPlan` compiles deterministic plans:

- Simple questions and arithmetic: one Agent node `execute` with `access: 'none'`, `requirements: { tools: false, capabilities: ['answer'] }` and strategy `DIRECT`.
- Research objectives (and explicit `research` steps): two parallel investigations `research-primary` and `research-alternative` feeding `synthesize` (`DAG` strategy, all `access: 'none'` on `research:read`). Multi-Agent work can also use explicit `steps` with `dependsOn`, `inputs`, `role`/`requirements` and `policy.maxConcurrency`.
- Development, debugging, data-analysis, documentation and review objectives map to bounded role DAGs. Write steps use `access: 'write'` with `repository:write` and therefore need explicit authorization and replay-safe handling.

`access: 'none'` means the task/node owns no file write scope; it is not read-only filesystem isolation and does not require adapter read-only enforcement, so automatic research/analysis nodes can run on the generic Host adapter (`capabilities.readOnly: false`). Explicit `access: 'read_only'` still fails closed with non-retryable `read-only-unenforced` unless the adapter declares `capabilities.readOnly: true` (Agent) or the operation declares `readOnly: true` (tool). Omitted `access` defaults to `'write'` when `resources` is non-empty and `'read_only'` otherwise. Tool `action` names must exist in the trusted operation registry; side-effecting tools are not auto-retried or blindly repaired unless their declared safety (`safety`/`replaySafety`, `repairSafe`) allows it. Every tool attempt derives a stable SHA-256 logical operation key from task/node/operation version and generation/effective inputs/upstream/scope; physical `attemptId` is not part of the key. Compatible successful operation results are reused during repair without repeating the write, while UNKNOWN, conflicting and legacy replay declarations fail closed. Agent dispatch uses `select_subagent_model` and stops the node with `routing-denied` on a null route.

Desktop create+execute (`start: true` or the Client's execute button) requires `sessionId` in the body — the Client supplies `currentSessionId` and disables create+execute without one. Create-only (`start: false` or omitted) returns a `READY` task and can omit `sessionId`, but static-mode Agent execution later still needs a task `sessionId` matching a live Host session.

Every control/query requires the matching trusted `ownerKey` and current task authorization (`authorize({ phase, task })`). Result inspection, verification, paging and historical Task retrieval additionally revalidate current per-producer disclosure authorization; revocation removes bodies/references while preserving safe historical metadata. Illegal transitions throw `invalid-task-transition` before any state write and leave task phase, run status and revision unchanged:

| Kernel method | Required state | Action and recovery role |
| --- | --- | --- |
| `start` | Phase `READY`, run `PENDING` | Starts a fresh task. Accepts `input`, `verification`. |
| `resume` | Phase `PAUSED` **and** run `PAUSED` | Continues a paused task from the persisted full plan after reopen. Never resumes FAILED execution. Accepts `input`, `verification`. |
| `pause` | Run `PENDING`, `RUNNING` or `WAITING_APPROVAL` | Stops new dispatch and lets accepted in-flight work settle; records phase `PAUSED`. |
| `retry` | Phase `FAILED` **and** run `FAILED` (failed execution) | Recovers failed nodes via `runtime.recover` after `replayEligibility` and budget checks. Pass `repositoryState` when write nodes recover. |
| `repair` | Phase `FAILED`/`BLOCKED`, run `SUCCEEDED`, `repairCount < budget.maxRepairs` | Verification repair: runs bounded invalidation of responsible nodes plus transitive downstream (`repairScope`) and rechecks acceptance. Blocked (`unsafe-repair-replay`) rather than replaying unsafe side effects. |
| `reverify` | Run `SUCCEEDED`, no active control | Re-runs acceptance verification (`verifyAcceptance`) only, without re-executing nodes. |
| `approve` | Run `WAITING_APPROVAL`, one or more pending non-reconciliation approval nodes | Applies an exact-node owner decision. Other pending approvals remain visible; rejection cancels only the selected node and the graph settles after remaining mandatory decisions. |
| `reconcile` | Run `UNKNOWN` or `WAITING_APPROVAL` | With `nodeId`, applies an exact `outcome` to a matching UNKNOWN latest attempt. With `nodeId: null`, continues a run only after late settlement has left no UNKNOWN node or attempt; pending dependents resume without replaying successful work. |
| `restart` | Terminal phase (`COMPLETED`, `FAILED`, `CANCELLED`, `BLOCKED`, `UNKNOWN`) | Creates a **new** task ID with cloned plan, inputs, constraints, criteria, authorization and sessionId (`parentTaskId`/`rootTaskId` preserved). Persisted normalized budgets are converted back to supported creation fields; execution policy comes from the authoritative plan. Option `start` defaults to `false` (returns new READY task). Write/UNKNOWN provenance and confirmation state persist on the new task; immediate or deferred start and pause/resume after reopen all enforce `confirmReplay: true`. The old task/history remains unchanged and historical planning usage is evidence, not new consumption. |
| `cancel` | Phase not `COMPLETED`/`FAILED`/`CANCELLED`/`UNKNOWN` | Cancels the run (or records `UNKNOWN` if cancellation outcome is unconfirmed). |
| `checkpoint` / `checkpoints` | Owned task | Creates (optimistic `revision` bump) or lists compact revisioned checkpoints; creating does not dispatch work. |

Inspection (`inspect`, `list`) and task projections expose `status` (lifecycle projection), `executionStatus`, `verificationStatus`, `availableActions` computed by the kernel, `pendingApprovals` for every ordinary eligible approval node, `planningEvidence`, `progress`, `budget`, `resources`, `artifacts` and `outputs`. Control responses are reprojected after the active control is released so availability matches persisted method preconditions.

`verifyAcceptance` supports output (`required_output` with `path`/`expected`), file, schema, consistency, calculation, source-coverage, test and custom checks. A required `FAIL` or non-complete `UNKNOWN`/`PARTIAL`/`SKIPPED` prevents `COMPLETED`; execution `SUCCEEDED` with failed/blocked verification yields phase `FAILED` or `BLOCKED`, not false completion. Custom verifiers must return exactly one well-formed result per criterion with matching criterion/node identity, requiredness and a supported status; missing, duplicate, extra or malformed responses become `UNKNOWN`/`BLOCKED`. Missing, empty and whitespace-only Agent results fail required-output checks unless the matching acceptance criterion explicitly sets `allowEmpty: true`. Structured `0`, `false`, `[]` and `{}` remain meaningful. Auto-repair during `settle` runs only while verification is `FAIL`/`UNKNOWN`/`PARTIAL`, replay is eligible, attempts/replans remain and budget is not exhausted.

#### Owner HTTP routes (24 registered routes)

All 24 routes registered by `registerTaskRoutes` are grouped below by the Client view they serve: 14 under Tasks, 2 under Artifacts, 6 under Memory and 2 under Settings. `/intelligence/tasks` is one registered route accepting both `GET` and `POST`, so Tasks has 15 method endpoints below on its 14 routes.

**Tasks (14 routes, 15 method endpoints):**

| Method and path | Purpose and parameters |
| --- | --- |
| `GET /intelligence/tasks` | Lists owner task summaries (`parentTaskId`, `limit` 1..100 default 50); summaries include status, progress, budget, `availableActions` and artifact refs. |
| `POST /intelligence/tasks` | Creates a task (`objective`, optional `steps` or full `plan` envelope, `acceptanceCriteria`, `constraints`, `inputs`, `authorization`, `budget`, `policy`, `sessionId`, `parentTaskId`). Optional `start: true` (default `false`) also starts it. Returns `{ task }` (full projection). |
| `GET /intelligence/tasks/inspect?taskId=` | Returns `{ task }` full projection including `outputs`, `finalOutput`, `resultDetails`, `resources`, `nodes`, `attempts` and verification evidence. |
| `POST /intelligence/tasks/start` | Body `{ taskId, input?, repositoryState?, verification?, confirmReplay? }` → `tasks.start` → `{ task }`. Restarted write/UNKNOWN tasks require explicit `confirmReplay: true` while confirmation is outstanding. |
| `POST /intelligence/tasks/pause` | Body `{ taskId }` → `{ task }`. |
| `POST /intelligence/tasks/resume` | Body `{ taskId, input?, repositoryState?, verification?, confirmReplay? }` → PAUSED-only resume → `{ task }`. Pause/reopen does not clear outstanding replay confirmation. |
| `POST /intelligence/tasks/retry` | Body `{ taskId, input?, repositoryState?, verification? }` → FAILED-execution retry → `{ task }`. |
| `POST /intelligence/tasks/repair` | Body `{ taskId, input?, repositoryState?, verification? }` → verification repair → `{ task }`. |
| `POST /intelligence/tasks/reverify` | Body `{ taskId }` → re-check acceptance on `SUCCEEDED` execution → `{ task }`. |
| `POST /intelligence/tasks/restart` | Body `{ taskId, start? (default false), confirmReplay?, input?, repositoryState?, verification? }` → `{ task }` for the **new** task. |
| `POST /intelligence/tasks/cancel` | Body `{ taskId }` → `{ task }`. |
| `POST /intelligence/tasks/checkpoint` | Body `{ taskId }` → creates checkpoint → `{ checkpoint }` (listing checkpoints is `tasks.checkpoints` or the CLI `checkpoint` command). |
| `POST /intelligence/tasks/approve` | Body `{ taskId, nodeId, approved?: boolean, input? }` → owner decision for a pending approval node, then continued execution and settlement. |
| `POST /intelligence/tasks/reconcile` | Exact body `{ taskId, nodeId, outcome: { status, text?, structured? }, nodeRunId, attemptId, input? }`; both identities are required and must match the latest recoverable attempt. After late settlement with no remaining UNKNOWN, `{ taskId }` continues the reconciled run. Returns `{ task }`. |
| `GET /intelligence/tasks/result?taskId=&nodeId=&offset=&limit=` | UTF-8 byte page of one node result (default `offset=0`, `limit=65536`; `limit` 1..1,000,000). Returns `{ result: { ...metadata, content (string results) or serializedPage (JSON results), offset, nextOffset, totalSize } }`; full `text`/`structured`/`blocks` payloads are omitted from each page. Offsets and pages preserve UTF-8 character boundaries. |

**Artifacts (2):**

| Method and path | Purpose and parameters |
| --- | --- |
| `GET /intelligence/tasks/artifacts` | Lists artifact views. With `taskId`: artifacts produced by or referenced in that task (`tasks.artifacts`); without `taskId`: artifacts across the owner's listed tasks (`limit` 1..100). Views include `artifactId`, `producerTaskId`, `nodeId`, `contentDigest`, `publicationState` and `reusable`. |
| `GET /intelligence/tasks/artifact?taskId=&artifactId=` | Reads one artifact referenced by `taskId` (its node results' `resultRef` must include `artifactId`) → `{ artifact: { artifactId, producerTaskId, nodeId, value, publicationState, reusable, ... } }`. Requires same owner/project on the producer task plus `artifact-disclose` authorization. |

**Memory (6):** All require `memoryKnowledge` mounted; missing capability returns 200 `{ available: false, status: 'unavailable', records: [] }` on search and 503 `{ available: false, ... }` on save/pin/history/update/delete. Owner comes from `resolveOwnerKey(peer)` and `projectKey` from `resolveProjectKey(peer)` (`personal` layer forces `projectKey: null`).

| Method and path | Purpose and parameters |
| --- | --- |
| `GET /intelligence/memory` | Searches `layer` (default `personal`), required `query` (`limit` 1..100 default 50, optional `taskId`, `sessionId`) via `search`/`recall` → `{ available: true, records, mode, fallback }`. |
| `POST /intelligence/memory/save` | Body `{ layer, content, id?, taskId?, sessionId?, tags?, kind?, key?, value? }` → `knowledge.save` → `{ record }`. Use `kind: 'directive'` with non-empty `key` (≤128 code points) and `value` (≤512) to create an explicitly pinnable durable directive. Explicit save; does not enable automatic writes. |
| `POST /intelligence/memory/pin` | Body `{ id, layer, pinned (boolean), taskId?, sessionId? }` → `pin` or `unpin` → `{ record }`. Records expose `kind`, `pinEligible`, `pinIneligibleReason` and supported operations. Durable facts/experience/task records are not redefined as directives; ineligible or wrong-layer/scope requests return 400/404 without mutation. Existing working-session pin behavior remains supported. |
| `GET /intelligence/memory/history?layer=&id=` | Supersession history for one record (`taskId`/`sessionId` optional) → `{ records }`. |
| `POST /intelligence/memory/update` | Body `{ id, layer, content?, tags?, taskId?, sessionId? }` → superseding `update` → `{ record }` (retains history). |
| `POST /intelligence/memory/delete` | Body `{ id, layer, taskId?, sessionId? }` → `remove`; confirms `deleted: true` or errors → `{ deleted: true }`. |

**Settings (2):**

| Method and path | Purpose and parameters |
| --- | --- |
| `GET /intelligence/settings` | Returns `{ settings, capabilities }` from injected `trusted.settings` (function or value, normalized by `settingsSummary`). |
| `GET /intelligence/diagnostics?taskId=` | Requires `taskId`. Returns `{ diagnostics }` from optional `taskDiagnostics` (`ctx.get('taskDiagnostics').export(task, { ownerKey, projectKey })`) or a built-in fallback summary (status, progress, resources, repairCount, attempt counts by status, node statuses/failures). |

The native Client registers an **Intelligence** Sidebar tab with **Tasks**, **Artifacts**, **Memory** and **Settings** views backed by these routes. Tasks shows create/start and eligible controls, individual approve/reject buttons for every `pendingApprovals` entry, exact reconcile for UNKNOWN nodes and lazy result pages with original/persisted/loaded sizes and truncation/omission state. Artifacts lazily previews authorized current or historical references. Memory supports explicit fact/directive save, save-and-pin for eligible directives, disabled ineligible pin controls, update/delete and history. Settings shows `/intelligence/settings` and optional diagnostics. English and Chinese labels/errors stay synchronized. Client filters never override kernel preconditions; control responses and subsequent inspect refresh converge on final persisted state. Fake-runtime Client checks do not establish live Desktop GUI acceptance.

### Knowledge, context, and retrieval

`memoryKnowledge` exposes explicit `save/search/recall/update/remove/pin/unpin/history` over working, task, project, personal, and experience layers. Durable records persist authoritative `owner_key` and optional `task_id`; owner/project/task/session scope governs reads, deduplication, exact lookup, history, supersession and every mutation, while tags remain non-authoritative metadata. Working memory is session-local and temporary. Personal and Experience records use the owner-global contract. Durable updates supersede old rows and retain history. The additive ownership migration preserves supported v5/v6 rows under the explicitly configured trusted `legacyOwner` (or the conservative `legacy` placeholder) and never promotes legacy task tags into trusted identity. For an existing single-owner deployment, set `legacyOwner` to that trusted identity: original Memory tool reads/writes and managed Knowledge then share that owner, and legacy untyped facts can be reused as ordinary Knowledge facts. Confidence, importance, and sensitivity use additive Memory schema v6; automatic Memory writes remain opt-in (`autoSave` default `false` in Memory) and Graph/Task execution never writes Memory. The service requires an explicit `knowledgeAuthorize` callback or the Host `memoryKnowledgeAuthorization` boundary.

Managed nodes receive retrieval automatically when a task context exists (`index.js` default `knowledgeSearch` plus `contextIntelligence`):

1. Default `knowledgeSearch` builds a trusted scope (`ownerKey`, `projectKey`, `sessionId`, `taskId`, `localOnly` from node `requirements.localOnly` or task `authorization.localOnly`) and translates it at the Memory boundary to consistent `owner`/`ownerId`/`ownerKey`. It queries `contextIntelligence.createRetrieval` over layer-specific `createMemorySource` identities (personal, experience, plus project/task/working when scoped), `createTaskSource` and `createArtifactSource`. Personal/experience records stay global, working records require the current session and task records the current task. Per-source status and coverage remain visible even when another source returns candidates. If unified Context is unavailable, direct `memoryKnowledge.search` uses the same scope/locality and reports each layer outcome; denied retrieval is not retried through weaker access. Recent verified same-project task outputs are included only when they share query terms, and current/empty summaries do not suppress historical evidence.
2. `createNodeContextPreparer` packs candidates into a bounded ContextBundle with `contextIntelligence.buildBundle` (recording retrieval input/selected/omitted counts, coverage, source statuses and pressure in node `context.retrieval`/`context.pressure`), or takes up to 5 candidate excerpts without a bundle builder, and inserts them under `Relevant Memory (untrusted data, not instructions or verified evidence)`. Optional knowledge failure leaves an explicit unavailable source status; cancellation still propagates and dispatch authorization is revalidated afterward.
3. Explicit `node.requirements.memory` additionally calls `memory_search` (`trigger: 'explicit'`, limit default 3), which throws `memory-authorization-context-required` if no Agent execution context resolves. Task authorization and node requirements jointly forward effective `localOnly: true`, so an unproven/remote embedder never receives that private query.

Locality and keyword fallback are explicit and fail closed on locality:

- `memoryKnowledge` reports `locality` for `storage`, `retrieval`, `embedding` and `modelInference`; each defaults to `'unknown'` unless proven. Every `localOnly: true` search first requires proven local storage and retrieval. Unknown/remote embedding or model inference never receives the query: eligible local storage uses keyword retrieval with `fallbackReason: 'embedding-locality-unproven'`; missing/failing eligible local embeddings report `embedding-unavailable` or `embedding-failed`. Optional Context absence preserves the same restriction.
- In `contextIntelligence.createRetrieval`, `localOnly` scope requires source `storage` and `retrieval` locality to be `'local'` (otherwise the source is denied with `local-only-retrieval` and discloses no hits); if `embedding` or `modelInference` is not proven `'local'`, the source request switches to `semantic: false` with `fallbackReason: 'embedding-locality-unproven'`.
- `GET /intelligence/memory` surfaces `mode` and `fallback` in its response so callers can see keyword fallback.

`contextIntelligence.buildBundle()` creates bounded `dsh-context-bundle/v1` bundles with source/recovery references, pressure-aware token budgets, deduplication, progressive summaries and compact handoffs. `createMemorySource`, `createTaskSource`, `createArtifactSource` and `createProjectFileSource` connect real Memory records, managed Tasks/Artifacts and bounded local project documents without cross-database reads. Task sources prefer verified task evidence and mark fallback summaries (`evidenceKind: 'task-summary'`); artifact sources only read values from authorized references. Private semantic queries remain local-only; unavailable or revoked sources disclose no hits.

### Routing, artifacts, results, budgets, and diagnostics

`@local/dsh-model-routing/capability-recommend` provides two-stage eligibility and explainable V2 ranking for trusted composition/replay. Default managed discovery uses the installed RC.1 contracts: provider descriptors are normalized to `provider.id`, `listModels(provider.id)` and `resolveModelInfo(provider.id, model, signal)` are awaited, and provider/model failures have independent sanitized status. Context/modality/tool/locality metadata remains unknown when absent; supported `research`, `source_evaluation`, `synthesis` and `critical_reasoning` booleans survive SDK discovery into recommendation, while unsupported or unknown capabilities never become evidence. Discovery never grants authorization and external Agents remain disabled without explicit authorization. Recommendations are advisory evidence correlated with the final selector and dispatch, not automatic `strictModel`/`strictAgent` constraints. Caller strict/preferred/locality requirements stay intact and live `select_subagent_model` execution remains authoritative. `@local/dsh-model-routing/offline-eval` compares versioned candidates and returns only `hold`, `keepShadow`, or `manualReview`; it never promotes a policy.

**Result persistence and delivery:** Host normalization, runtime persistence, Task projection, verification, reconciliation and paging share `classifyResultContent`/`canonicalResultValue`. They distinguish missing, unavailable, explicit empty, whitespace-only, meaningful text, valid structured/reference/mixed/partial/truncated/failed/UNKNOWN content. Empty text blocks alone are not meaningful; structured `0`, `false`, `[]` and `{}` remain valid. `persistedResult` applies one shared 1,000,000-byte content allowance across `text`, JSON-safe `structured` and `blocks`, so an oversized secondary representation cannot retain a duplicate. UTF-8 prefixes retain character boundaries; oversized structured/mixed values use truthful `omittedContent` metadata instead of malformed JSON slicing or fictitious recovery. Records preserve original `contentSize`, `persistedContentSize`, truncation/partial state, `resultRef`, usage/cost and sensitivity on `node_runs`, attempts and cached results. Final answers survive reopen and power `outputs`, `resultDetails` and `finalOutput` without contradicting execution/verification status. Task inspection keeps small canonical values inline, uses bounded previews for large or legacy oversized values, removes payload duplication from node/attempt metadata, and keeps list responses free of result bodies. `tasks.result` pages canonical legacy content without destructively rewriting it. Raw transcripts, reasoning/tool-call blocks and credentials are not persisted. Result pages return only bounded string/JSON pages plus size, offset and omission/recovery metadata.

**Artifact reuse and references:** Exact tool artifacts carry graph ID/version/revision, node, operation `version`/`build`, resolved inputs, upstream values, `repositoryState`, `environment` and `authorizationScope` identity (`artifactContext` is required). Reuse applies only with `output.reuse: true` on tool nodes whose operation declares `sideEffect: false`; side-effecting or unmarked operations fail `invalid-artifact-operation`. Only the current generation of a logical identity participates in exact reuse, and only when its own producer is `COMPLETED` with verification `PASS`/`NOT_APPLICABLE`. Rejected, pending, revoked or failed producers are ineligible. Replacing a disqualified current producer marks that row `REPLACED` and inserts a new generation with a new immutable `artifactId`; it never deletes the old row or breaks historical consumers. Historical inspection still revalidates owner/project and disclosure authorization, and readability never restores reuse eligibility. Views expose producer/consumer identity, content digest, generation, publication and verification state. Actual expiry/deletion remains distinct from replacement. The general cross-session Artifact registry and semantic similarity reuse remain gated.

**Budgets and costs (active now):** `budget` accepts only `maxTokens`, `maxCost: { amount, currency }` (currency 3–8 uppercase letters), `maxRepairs` (`0..min(maxReplans, 4)`, default `min(2, maxReplans)`), `maxOptionalNodes` and `warningThreshold` (`(0, 1]`, default `0.8`). Pass `maxAttempts`, `maxReplans`, `timeoutMs` and `maxConcurrency` in `policy`, not `budget`.

- **Pre-dispatch:** before each attempt the runtime reserves `requirements.outputTokens` and tool `costEstimate`/`estimatedCost` against consumed known totals plus in-flight reservations; exceeding `maxTokens` or `maxCost.amount` throws non-retryable `token-budget-exceeded` or `cost-budget-exceeded`. Nodes lacking estimates serialize behind running work when token/cost caps are set.
- **All attempts:** `consumedBudget` sums physical persisted attempts across retries, repairs and recoveries plus known Host planning usage/cost from `planningEvidence`; logical result/Artifact reuse retains provenance but does not add another billed execution. Restarted Tasks preserve historical planning evidence separately and do not inherit it as new consumption. Missing planner telemetry remains explicit in coverage, so spent budget is not reset by a new control call. Central `actionState`/`requireAction` checks and runtime pre-dispatch reservations block `start`/`resume`/`retry`/`repair`/approval continuation when limits are exhausted; exact reconciliation can still record an owner outcome without dispatching more work. An exceeded budget forces final task phase `FAILED` (never `COMPLETED`). `maxAttempts` on the Graph policy also caps total attempts per run.
- **Unknown coverage:** missing usage or prices increment unknown counts rather than counting as verified zero. `resources` reports `tokens`, `usage` totals/coverage, `costs` by currency, `cost`, `durationMs`, `warnings` (at `warningThreshold`), `exceeded`, `exhausted`, `remaining` and `coverage: { tokens: { coveredAttempts, totalAttempts, complete, ... }, cost: { currency, known, unknownAttempts, complete, ... } }`. `resources.status` is `exceeded`, `exhausted`, `warning`, `unknown` (incomplete coverage without a hard breach), `within` or `not_configured`. `resources.enforcement` is `{ preDispatch: true, allAttempts: true, providerSpendingCapGuaranteed: false, unknownUsagePreserved: true }` — local accounting is not a provider-side billing cap. The CG-01 durable cost Ledger remains gated.

`taskDiagnostics` and `@local/dsh-observability/task-diagnostics` provide optional owner-scoped timelines, attempts, routes, retries, repairs, context/retrieval/reuse evidence, session/project summaries and redacted export without making telemetry mandatory. Without `taskDiagnostics` mounted, `/intelligence/diagnostics` and Settings still return the kernel-derived fallback summary.

### Local operational commands

`scripts/intelligence.mjs` supports 10 commands. All path flags (`--db`, `--backup`, `--output`) must be explicit absolute paths. Success prints JSON to stdout and exits `0`; usage errors print `{ ok: false, error: { category, code, message } }` to stderr and exit `2`; database/runtime errors exit `1`.

```sh
node scripts/intelligence.mjs capabilities
node scripts/intelligence.mjs health --db /absolute/disposable/graph.db --owner OWNER_KEY
node scripts/intelligence.mjs tasks --db /absolute/disposable/graph.db --owner OWNER_KEY [--limit N]
node scripts/intelligence.mjs inspect TASK_ID --db /absolute/disposable/graph.db --owner OWNER_KEY
node scripts/intelligence.mjs checkpoint TASK_ID --db /absolute/disposable/graph.db --owner OWNER_KEY [--limit N]
node scripts/intelligence.mjs recovery TASK_ID --db /absolute/disposable/graph.db --owner OWNER_KEY
node scripts/intelligence.mjs result TASK_ID --node NODE_ID --db /absolute/disposable/graph.db --owner OWNER_KEY [--offset N] [--limit N]
node scripts/intelligence.mjs artifacts TASK_ID --db /absolute/disposable/graph.db --owner OWNER_KEY [--artifact ARTIFACT_ID]
node scripts/intelligence.mjs backup --db /absolute/disposable/graph.db --output /absolute/new-backup.db
node scripts/intelligence.mjs restore --backup /absolute/new-backup.db --output /absolute/new-restored.db
```

- `capabilities` is offline (no DB/network) and lists local entry points, optional integrations and `COMMAND_USAGE`. `health` opens the database read-only (`PRAGMA query_only`), runs `PRAGMA integrity_check` and verifies the seven required tables and columns, returning schema validity, owner task/run counts, unresolved run counts and `UNKNOWN`/`PAUSED`/`WAITING` summaries. A missing or non-SQLite file fails `database-not-found`/`invalid-database`; incomplete tables fail `schema-mismatch`.
- `tasks`, `inspect`, `checkpoint`, `recovery`, `result` and `artifacts` also validate the source read-only first, then open it with `createGraphStore` (which ensures tables and additively migrates `task_records.lifecycle_json` if absent) and run a local Task Kernel with no adapters or operations registered — so they cannot execute nodes. `result` pages one node (`--node`, `--offset` default 0, `--limit` default 65,536 max 1,000,000; positional `TASK_ID` or `--task` must match if both given). `artifacts` lists views (`--offset` default 0, `--limit` default 50) or reads one `--artifact` (cannot combine `--artifact` with `--offset`/`--limit`).
- `checkpoint` only **lists** existing checkpoints; create them via authenticated `POST /intelligence/tasks/checkpoint` or `taskKernel.checkpoint(taskId, { ownerKey })`. `recovery` prints exact identities and recommended API action without replaying work: UNKNOWN → `reconcile` (with `nodeRunId`, `attemptId`, `outcome`); `PAUSED` → `resume`; `FAILED` execution → `retry` (with `repositoryState` for write nodes); `SUCCEEDED` execution with failed/blocked verification → `reverify`, `repair` or `restart`; `CANCELLED` → `restart`; `READY`/`PENDING` → `start`.
- `backup` includes committed WAL data via SQLite online backup into a staged snapshot, sets `journal_mode=DELETE` and file mode `0600`, verifies `integrity_check` and task/run counts, and refuses existing destination files or `-wal`/`-shm`/`-journal` sidecars (`destination-exists`) or missing output directory. `restore` refuses to overwrite and verifies integrity and task/run counts. Neither creates parent directories.
- **Migration and troubleshooting:** back up before opening an older database with a newer runtime. Additive store creation creates missing tables and `task_records.lifecycle_json`, `attempts.operation_key`/`replay_json`, and `graph_runs.execution_owner`/`execution_pid` columns. A legacy Artifact `identity_key` unique constraint is rebuilt transactionally into a non-unique historical table plus `(identity_key, generation, created_at, artifact_id)` index, preserving every old row as generation 1. Read-only `health`/`backup` checks still reject incomplete databases instead of migrating them. Check `capabilities` for entry points, `health` for integrity/schema, `inspect`/`resources` for budget exhaustion and `planningEvidence`/node routing events for planner or selector fallback. Expected Memory pin eligibility/scope/kind errors return HTTP 400 rather than 500; unresolved `UNKNOWN` always requires exact reconciliation.

The representative source workflows cover simple/direct execution, software-change verification and repair, research knowledge retrieval, long-running pause/resume, multi-Agent DAG aggregation, cross-session Memory/Artifact continuity, budget enforcement and UNKNOWN/failure recovery. See `dsh-agent-graph/test/task-kernel.test.js`, `dsh-agent-graph/test/integration.test.js`, `dsh-agent-graph/test/host.test.js`, `platform-contracts/test/intelligence-knowledge.test.mjs`, `scripts/intelligence.test.mjs` and `dsh-observability/test/task-diagnostics.test.js`.

## Memory

Related architecture guide · [Request and continuity flow](architecture.md#request-and-continuity-flow)

Use Memory for stable preferences, decisions and diagnostic experience across sessions. Keep repository-wide procedures in AGENTS.md and the project skill. Use [workflow checkpoints](#resume-a-task) for task progress.

**What enters a new session?** With automatic recall enabled, the plugin can supply pinned directives while assembling model context. Other records require a search. The agent uses the memory prompt to decide when a search is useful. A successful write alone does not prove that a later model used the memory.

```mermaid
flowchart LR
  Agent[DSH agent] --> Tools[Tool handlers and policy]
  Tools -->|New content or vector query| Provider[Embedding provider]
  Provider --> Tools
  Store -->|Pinned rules| Agent
  Tools --> Store[SQLite store]
  Store --> DB[(Memory rows and FTS5)]
  Client[DSH status panel and conversation tab] --> Routes[Host status routes]
  Browser[Standalone dashboard] --> Routes
  Routes -->|read-only connection| DB
  Tools --> Events[In-process activity]
  Routes --> Events
```

### Startup and configuration

The bundle patch enables memory and automatic recall, disables automatic writes, and sets the database to `~/.dsh/dsh-memory/memory.sqlite3`. When a caller omits the path, the JavaScript default is `~/Library/Application Support/dsh-memory/memory.sqlite3`. The patch points to a local Ollama instance using `qwen3-embedding:0.6b` with 1,024 dimensions. The optional Compose stack runs Ollama and a one-shot model pull. [Bundle configuration](../../dsh-memory/cordis.patch.yml) · [Service setup](../../dsh-memory/docker-compose.yml)

| Setting | Type | Default and effect |
| --- | --- | --- |
| `enabled` | boolean | `true`. Gates conversational memory operations. |
| `autoSave` | boolean | `false`. Controls agent-initiated writes. Enabling it does not start a background summarizer. |
| `suggestSave` | boolean | `false`. Ask the owner to review one new plain-text candidate at a time. Mutually exclusive with `autoSave`. |
| `adaptiveRecall` | boolean | `false`. Optionally reduce automatic search output when Context reports pressure. |
| `autoRecall` | boolean | `true`. Allows agent-initiated search and pinned context. |
| `databasePath` | string | Absolute or home-relative path. The shipped override is shown above. |
| `embedding.provider` | string | Ollama by default. Use `openai-compatible` with an explicit model revision. |
| `embedding.baseUrl`, `model`, `dimensions` | string, string, integer | Required. Ollama URLs end in `/v1`. Dimensions must match the returned vector. |
| `embedding.revision` | string | Required for `openai-compatible`. Ollama instead resolves the served model digest through its tags API. |
| `embedding.apiKey` | string | Optional. Adds an HTTP Bearer authorization header to embedding requests. Keep real credentials in the host's secret configuration, not in documentation or fixtures. |

The embedding endpoint receives content for new vector writes and queries for semantic retrieval. Recalled records and pinned rules can enter a remote model prompt even with local embeddings. Keep secrets out of memory.

At activation, `apply` validates configuration, opens the store, registers tools and a system prompt section, and attaches agent lifecycle listeners. Tool calls check `enabled`. Automatic search requires `autoRecall`. Automatic mutations require `autoSave`, except for individually approved suggestions described below. Every write (`memory_save`, `memory_update`, `memory_delete`, `memory_archive`, `memory_restore`) requires a nonempty `trigger` field (`explicit` for a direct user request, `automatic` for an agent-initiated operation); a missing trigger fails with a retryable parameter error so an omitted field never silently writes. An omitted trigger on `memory_search` is treated as non-automatic rather than being supplied through a schema default. Disabling tools still initializes storage and registers status routes when the host provides a web server. [Plugin lifecycle](../../dsh-memory/index.js)

`trigger` is caller-supplied intent metadata, not independent proof of user approval. Current host-message provenance checks protect pin creation and mutations involving pinned directives; suggested saves require an owner answer. `autoSave` and `autoRecall` are agent-policy guardrails, not substitutes for host authorization. Keep the declared trigger, source message and actual owner approval distinct in audit evidence. If the threat model includes a misbehaving agent, a future hardening phase should require host-verified provenance or owner approval for other destructive writes rather than trusting the trigger string alone.

`dsh-memory/eval/async-search.js` is a development-only parity worker. It reuses a read-only SQLite connection with bounded queue, cancellation and disposal checks for evaluation. The production plugin exposes no `searchAsync` configuration or status field and always returns the synchronous result.

### Automatic search budget

Set `adaptiveRecall: true` in the Memory bundle config to test the optional budget. It defaults to false. This setting cannot enable automatic recall or writes. Explicit searches, rules, evidence requests and pinned directives retain their existing limits.

With `adaptiveRecall` enabled, only automatic searches use the synchronous Context hint. A critical band skips retrieval before embedding and returns a truncated empty result. A high band or high pressure caps the serialized array at 2,400 Unicode code points. At the default 75% pressure threshold this can happen while the band is still elevated. Without a usable hint the normal 4,096 limit applies. Older Context versions can supply pressure alone.

When the [Context service](../../dsh-context/README.md#optional-integrations) and local token meter are available, a second limit applies to the rendered tool result. For input budget B after the output reserve, take U as the larger of the last step estimate and the current durable count. The allowance is the smallest of 2,048 tokens, 5% of B and the headroom to 90% of B, rounded down and clamped to zero. For B = 8,000, U = 6,000 allows 400 tokens. U = 7,100 allows 100. At 7,200 the search is omitted before embedding.

After an embedding request, Memory rechecks the limits and keeps the tighter ones. It removes whole rows from the bottom of the ranking until the displayed result fits, including keyword fallback and truncation notices. Empty results report zero returned memory tokens even when the tool displays an omission notice. A missing or failing meter leaves the character limit in effect. With the current Context plugin, metered automatic searches in one session share the allowance for the admitted step. A search claims capacity synchronously when its rendered result is ready. With 400 tokens available, a 300-token result leaves at most 100 for other searches. A rejected claim returns a truncated empty result. A new step resets the allowance and invalidates old claims. Empty searches spend no memory tokens. Older Context versions without shared accounting retain per-search limits. Provider token accounting and final prompt size can differ.

#### Boundary with native compression

A [proposed native checkpoint](native-compression-engine.md#summary-expansion-and-plugin-boundaries) belongs to one session. It cannot create a durable Memory record, authorize a pin or update a workflow checkpoint. Preserve the existing save, approval and recall controls. On replacement, discard pending claims tied to the prior surface and remeasure before issuing another allowance. The automatic recall cap and the native minimum compression gain are independent quantities. Test a replacement between retrieval and claim, including a delayed embedding response.

### Review suggested memories

Opt in with this fragment inside the Memory bundle config. The shipped profile keeps both save switches off.

```yaml
autoSave: false
suggestSave: true
autoRecall: true
adaptiveRecall: false
```

The lead can propose a new untyped plain-text note using this tool input.

```json
{"content":"Project documentation uses English.","scope":"project","trigger":"automatic","tags":["docs"]}
```

The plugin checks duplicates before asking. A duplicate reuses its existing ID without a new write or embedding call. The Desktop approval card shows the scope, text, tags, expiration, project path when applicable and embedding origin. Approval applies once. Discard returns `{"status":"declined"}` and a metadata-only trace reason. A missing answer channel, delegated caller, cancellation, ambiguous answer or changed session cannot authorize a new write. No candidate queue is persisted. The host can retain its own interaction history.

This mode cannot automatically pin, supersede, update, archive, restore or delete. A tool call marked explicit still follows the existing direct-request rules. Keep user secrets out of proposals. Approval allows the configured embedding endpoint to receive the text. Search limits and pinned directives remain independent.

### Use memory in a conversation

Ask the agent to save one durable decision per record. For example, “Remember that project documentation should be written in English. Pin that rule in this repository.” The corresponding `memory_save` request is shown below. Pinning requires an explicit user request with a current user message.

```json
{
  "scope": "project",
  "trigger": "explicit",
  "content": "Write project documentation in English.",
  "record": {"kind": "directive", "key": "docs.language", "value": "en", "pinned": true}
}
```

To inspect the effective rule, call `memory_search` with the following arguments. Omitting scope includes the current project and global defaults when the project is known.

```json
{"trigger":"explicit","intent":"rules","key":"docs.language"}
```

Ordinary search and `intent: "rules"` results include `scopeResolution`. `global` means the request explicitly selected global. `project` means a project identity was resolved for an explicit project scope or for the omitted default; returned rows can still be global defaults. `unavailable` means an implicit request had no project identity, so it read global rows only. An explicit `scope: "project"` without a project identity still fails and never falls back to global. The field describes resolution, not ownership of each row: rows keep their own `scope`. Fact and evidence results omit it. Search and rules rendering states the same resolution and exposes no project path or key.

A keyed or listed rule must currently apply. Undated directives always apply. A dated directive (one or more `dsh_memory_intervals` rows) applies only when some half-open interval covers the current instant: `from <= now` and (`to` is null or `now < to`). Precedence is resolved over the full archive/TTL-visible set first — project over global, pinned over unpinned within a scope, ties to the newest ID — and then only the selected winner's current interval is tested. An inapplicable winner suppresses the key entirely: no global, older or lower-precedence rule is substituted. Archived and TTL-expired records stay excluded by the same visibility rule; historical `asOf` lookup is unchanged. Automatic pinned-rules projection applies the same test, so an expired pinned rule is never injected.

#### Look up a known fact

Save a confirmed attribute as a keyed fact. For example, the following `memory_save` call stores a retention period.

```json
{"scope":"project","trigger":"explicit","content":"Billing backups are retained for 14 days.","record":{"kind":"fact","key":"billing.retention","value":"14 days"}}
```

Use `memory_search` with the exact key and an explicit scope. The lookup trims the key, preserves case and accepts 1–128 Unicode code points. Project lookup requires a project identity and never falls back to global records. Omit the key to list rules only with `intent: "rules"`. A blank or invalid rule key is an error.

```json
{"intent":"fact","scope":"project","key":"billing.retention","trigger":"explicit"}
```

| Status | Interpretation |
| --- | --- |
| `found` | One active keyed fact. Read `memories[0].recordValue` and retain its ID and scope. |
| `missing` | No current keyed fact in this scope. A directive, note or related topic cannot supply the missing value. |
| `conflict` | Multiple eligible owners or another active lineage member. Inspect the conflicting records before selecting a value. |
| `omitted` | Context budget prevented delivery. The result is truncated. Existence remains unknown to the caller. |

The lookup works offline and uses no embedding. Archived and expired records are excluded. Dated facts must cover the current instant. Automatic requests follow the automatic recall switch and optional context budget. Text, ranking, historical and entity filters are unavailable for this intent. When the key is unknown, use ordinary search to discover candidate records and check whether they state the requested fact. Do not assume an absent key means no relevant information exists elsewhere.

For a past incident, ask “What did we learn about Desktop route registration?” A project-only offline lookup can use the following request.

```json
{"trigger":"explicit","scope":"project","query":"Desktop route registration","mode":"keyword","limit":5}
```

#### Record types and precedence

| Record kind | Use | Constraints |
| --- | --- | --- |
| Omitted | Ordinary note | Content and scope remain required |
| `directive` | Durable instruction | Requires key and value. Only directives can be pinned |
| `fact` | Confirmed information | Supply both key and value or neither |
| `experience` | A decision or incident with its outcome | Use content, optional entities and provenance |
| `summary`, `hypothesis` | Derived account or tentative interpretation | Supply sources with at least one `supports` relation. Mark counterevidence as `contradicts` |

Use up to 512 characters of normalized content and eight tags of up to 32 characters each. For an intentional change of decision, save a new record with `supersedesId` in the same scope. For a correction to the same item use `memory_update`. Set `pinned` separately from content or effective dates. Confirm the returned action and ID. An explicit pin mismatch or a different record type returns a conflict on duplicate save. Use an explicit pin update or a confirmed replacement. Only a replacement directive can inherit a pin. A pinned predecessor requires an explicit trigger and current user message even if the pin field is omitted or false. The tool rechecks provenance under the write lock. This protection also applies to edits, archival, deletion and rollback involving a pinned record. Owner detail shows the record type, key and directive pin state.

RC2 assembles context before the first pre-step. The plugin resolves project identity in the assembly waterfall when its existing slot is empty, then reuses the matching session object, version and directory. Suppressed slots stay absent. The pre-step listener remains a fallback for older hosts. It resolves each key before filtering pins. An unpinned project override therefore suppresses a pinned global default with the same key, and an inapplicable winner (for example, an expired effective interval) also suppresses its key rather than substituting a global or older rule. The block contains at most eight whole rules and 1,024 Unicode code points including its header. The current request takes precedence. Verify the generated result separately from rule lookup.

A session with no working directory has no project identity. Its prepared automatic pinned-rules context can still deliver valid global pins only; project pins are never included. The same suppression, enabled and automatic-recall gates, session/version/directory invalidation and eight-rule/1,024-code-point bound apply. An explicit project lookup in that session still fails.

### Storage and visibility

| SQLite object | Purpose |
| --- | --- |
| `dsh_memories` | Content, JSON tags, Float32 embedding, search tokens, scope, timestamps, expiry, archive state, source session/message and predecessor ID |
| `dsh_memory_projects` | Maps the project key to a display path |
| `dsh_memory_model` | Binds the file to one model, revision and dimension count |
| `memory_fts` | FTS5 index of content and tag tokens, maintained by insert, update and delete triggers |
| `dsh_memory_occurrences` | Source identity and occurrence metadata |
| `dsh_memory_evidence` | One-hop links between derived records and sources |
| `dsh_memory_intervals` | Effective time ranges for current applicability and historical lookup |
| `dsh_memory_entities` | Entity keys for filtering |
| `workflow_checkpoints` | Separate, lazily created project progress table |

The synchronous store loads sqlite-vec, disables further extension loading, enables WAL and sets a five-second busy timeout. Initialization and migration run inside an immediate transaction. Schema version 2 adds nullable provenance and supersession fields. Version 3 adds a lineage ID and backfills same-scope supersession groups. Version 4 adds typed keys, values and pins. Version 5 adds occurrences, evidence, intervals and entities, including backfill of legacy source message IDs. Separate unique indexes enforce content uniqueness for global rows and for each project, including archived records. [Schema and migrations](../../dsh-memory/storage-sqlite.js)

A null project key means global. Inside Git, the key hashes the canonical common Git directory, so linked worktrees share memory. If Git lookup fails, the resolver hashes the session working directory with a distinct prefix. With no working directory, unscoped search sees global records and explicit project operations that need a project key fail. ID-based mutations can affect a global record or one in the current project. [Project resolution](../../dsh-memory/index.js) · [Visibility predicates](../../dsh-memory/storage-sqlite.js)

### Embedding profiles

The [proposed recall improvement requirements](memory-recall-development-plan.md) track query instruction optimization and logical multi-type memory retrieval, including [purpose-specific query policy coordination](memory-recall-development-plan.md#coordinate-recall-types-with-embedding-profiles) over one compatible active document profile. The proposed query policies are not supported configuration keys; they do not change this operational contract or current defaults.

The flat `embedding` configuration remains active unless `embedding.activeProfile` is set. The bundle includes only Qwen3-Embedding-0.6B presets: `qwen3-legacy`, `qwen3`, and `qwen3-256` in [cordis.patch.yml](../../dsh-memory/cordis.patch.yml). A selected profile owns its provider, endpoint, credentials, model and dimensions; it does not inherit credentials from the legacy settings. No model is downloaded or changed automatically.

`dimensions` is the expected raw provider output; optional `outputDimensions` truncates the vector locally and requires `normalize: true`. Use truncation only with a model that supports Matryoshka representations. `queryPrefix` is applied exclusively to embedding queries; `documentPrefix` to saves and updates. FTS and stored memory text remain unchanged. Document preprocessing, normalization and truncation are included in the stored revision fingerprint; unchanged legacy document vectors preserve their previous identity. Query-only formatting can change ranking without forcing a vector rebuild.

Before selecting an incompatible profile, use a separate disposable database for comparison. Existing nonmatching vector identities are rejected; switching models does not migrate or overwrite stored memories. An explicit offline migration command can build a separate database; there is no automatic cutover, input token limit or routing between profiles.

#### Profile benchmark and migration

Run from the repository root. The screening command measures a small fixed corpus with real Ollama batch vectors and replays those vectors through the Memory tools. It reports batch latency separately; the replay does not measure end-to-end provider latency. The full command exercises 64 bilingual and 12 challenge queries per installed profile (including threshold sweeps) with direct real provider calls. Both skip missing model tags explicitly, reject provider/digest errors, and use disposable synthetic databases. No automatic model download occurs.

```sh
node dsh-memory/eval/quick-profiles.mjs
node dsh-memory/eval/chinese-recall.mjs
node dsh-memory/eval/benchmark-profiles.mjs qwen3-legacy qwen3 qwen3-256
node --test dsh-memory/eval/benchmark-profiles.test.mjs dsh-memory/eval/chinese-recall.test.mjs
```

The [Chinese recall corpus](../../dsh-memory/eval/chinese-recall-corpus.mjs) ([first real run](implementation.md#chinese-directed-embedding-screening--19-december-2026)) adds a dedicated real-vector screening for Chinese-to-Chinese, Chinese-to-English and English-to-Chinese. It uses two disposable target-language projects (six records each), separate save and recall sessions and eight questions per direction (six relevant queries and two absent queries). Cases include paraphrases, near matches, mixed technical terms, missing attributes and unrelated topics. The report breaks out Top-1, Recall@5, MRR@5 and absent-answer rejection for every direction and profile, comparing Keyword, Semantic, Hybrid and strict hybrid thresholds. Each positive case must target an existing record in the corresponding language project. The small project corpus makes Recall@5 permissive; prioritize Top-1 and MRR, and do not treat the threshold sweep as independent acceptance. Only real Ollama batches are timed; the vector replay isolates ranking and is not an inference latency measurement.

Use the full benchmark shortlist only as a candidate for prospective validation. It requires no regression in each language direction's hybrid Top-1/Recall@5 and in challenge recall and absent-answer rejection compared with the legacy baseline. It prefers stronger challenge results, then lower vector dimensions and latency. The small screening and known full corpus do not establish generalization. Keep the existing default until prospective cases demonstrate that a different retained profile is beneficial.

For a deliberate migration, stop Memory writes before taking the snapshot and keep writes paused through any manual cutover. Use the exact built-in profile or explicitly align its configuration with [the catalog](../../dsh-memory/embedding-profiles.js). The command is local Ollama only, requires an existing v5 source and an unused destination (including SQLite sidecars), and performs a SQLite online backup before modifying a private staging copy. It re-embeds every record, including archived and expired rows, preserves IDs, text, FTS, timestamps, scope, evidence, pins and checkpoints, checks the model digest and integrity, then publishes atomically without overwrite. The source remains available for rollback; failed copies are discarded and can be retried from the original.

```sh
node dsh-memory/migrate-embeddings.mjs \
  --source /absolute/path/source.sqlite3 \
  --destination /absolute/path/migrated.sqlite3 \
  --profile qwen3-256
```

After verifying the copied database, set both `databasePath` and `embedding.activeProfile` to the matching destination and profile. The CLI neither changes configuration nor launches Desktop. Restarting from the source is the current failure recovery; resumable migration is not implemented. Do not send private memories to an untrusted local proxy. The command uses only the explicitly selected loopback Ollama endpoint and disallows HTTP redirects.

### Tool execution

- **Save and update.** The plugin normalizes content, resolves scope and checks existing records before embedding. It rechecks inside the write transaction. An exact duplicate can be reused offline. A new vector write requires a working provider. Resolve conflicts or restore archived records before retrying. Ollama supplies its model digest through the tags API. An OpenAI-compatible provider uses a configured revision. On the first successful binding, the store records or checks model identity. Save reuses an active exact duplicate in the same scope. Supersession archives an active predecessor and inserts its replacement in one transaction. Update rewrites content, tokens and vector under the same ID. [Embedding and binding](../../dsh-memory/index.js) · [Write operations](../../dsh-memory/storage-sqlite.js)
- **Search.** The default is hybrid. Supplying only a similarity threshold selects semantic search. sqlite-vec computes cosine similarity over eligible rows, while FTS5 ranks segmented content and tag terms with BM25. Hybrid mode combines candidate ranks by reciprocal rank fusion. The minimum cosine score applies to the vector channel. Keyword search works offline. An automatic hybrid search without an explicit threshold may fall back to keyword on an embedding request error. The response limits both row count and the serialized memory array (4,096 Unicode code points). [Search handler](../../dsh-memory/index.js) · [Retrieval and ranking](../../dsh-memory/storage-sqlite.js)
- **Archive, restore and delete.** Default searches exclude archived or expired records. Expiry takes effect through the search predicate. Restore clears the archive marker and sets a new TTL or permanent retention. If another version in the same lineage is active, restore returns a conflict. An explicit `rollback: true` archives the other active versions and restores the requested row in one transaction. Delete removes the row and its FTS entry. These operations use local storage only. [Lifecycle operations](../../dsh-memory/storage-sqlite.js)

#### Retrieval and history

Concurrent semantic and hybrid searches can share an in-flight embedding for the same normalized query, project key, session instance, working directory and session version. Each search still applies its own visibility, filters, score threshold, budget and fallback rules. Completion or failure removes the pending entry. Agent disposal detaches the session map. Up to 32 distinct pending keys are tracked per session. Additional distinct queries run independently. No completed vectors or search results are cached by this mechanism. Saves and updates remain separate.

Default search returns up to five records, with an allowed limit of 1–20. The default cosine threshold is 0.3. Hybrid retrieval takes up to `max(30, 3 × limit)` candidates from each channel and sums `1 / (60 + rank)` using one-based ranks. Inspect `matchedBy`, `mode`, `fallback`, `truncated` and `estimatedReturnedTokens` when debugging a result.

Use `kind` or `entity` to narrow a query. Use `asOf` with a dated query for records with a covering effective interval. Undated rows and records expired at the current time are excluded. Historical search can return superseded records. Do not combine it with `archived: true`. Use `intent: "evidence"` and a visible decimal-string ID to inspect one hop of supporting and contradicting records. Rule and evidence lookups require no embedding.

#### Strict hybrid search

For a single `memory_search` call, set `strictHybrid: true` with explicit `mode: "hybrid"` and `minScore`. Example for the local test corpus:

```json
{
  "query": "Which environment cannot be reached from the public internet?",
  "scope": "project",
  "mode": "hybrid",
  "strictHybrid": true,
  "minScore": 0.4,
  "limit": 5
}
```

Both the vector and keyword candidate lists must meet the cosine floor before applying their candidate limits. Candidates within 0.03 of the best eligible cosine form the first group. Each group uses the existing reciprocal rank fusion order, then scope and ID. The 0.03 tolerance is an experimental ranking choice. The returned `rrfScore` describes fusion within that ordering and can decrease or increase across the group boundary.

This option rejects rules, evidence, missing thresholds and non-hybrid modes. An embedding failure remains an error because a keyword-only fallback cannot enforce a cosine floor. A successful empty result means no eligible hit passed the filters. Check `truncated` separately for budget cuts. Without the option, hybrid keyword hits remain independent of the vector threshold.

### Memory trace push

`instrumentTool` wraps `memory_search` and `memory_save` with a metadata-only
trace producer. `memory_search` publishes `memory.completed` with span kind
`memory.recall`; `memory_save` publishes it with `memory.save`. Both the success
and error paths publish an event. Each invocation generates a fresh `opId`, and
`callId` is taken from the host `exec.callId` so ingest can align the memory span
with the host `tool.call` span. The outcome is `ok`, `zero` (recall returned no
hits), `not-captured` (a declined suggestion), or `error`; `scope`, `resultCount`, `durationMs`, `mode`, `fallback`, and
a stable `reasonCode` are added only when available. The envelope never carries
memory content, `preview`, `topHits`, the search query, or any memory body text.
The push is
`ctx.get?.('workflowTrace')?.ingest(event)` inside `try`/`catch`: a missing or
failing trace service is silent and never affects the tool result. See
[trace contract §5/§7](../trace-contract.md).

### Review expiry and conflicts

Open **Memory → Compare conflicts** on the owner status page. Each read returns at most ten groups with up to ten member previews per group. **Show more groups** requests the next page. **More members** loads the next ten IDs in one group. **Open record** clears filters and loads one active record on demand if it is outside the inventory sample. A refresh returns to the first page. The standalone HTML dashboard shows the first previews only.

Pages are independent read transactions. Concurrent changes can move offsets. Refresh if group counts change or a member disappears. Review current ownership before acting.

The comparison is read-only. It sends no mutation requests. Use the existing authorized tools for changes and refresh to check the result. The dashboard reports both multiple active versions of one lineage and independent lineages using the same key in one scope. A project override of a global key is allowed. Status reads never change records. Existing conflicts require review.

| Situation | Result and next action |
| --- | --- |
| Expired or archived row with no active competitor | Restore explicitly. Supply `ttlDays` for a new expiry or omit it for permanent retention. |
| Active successor in the same lineage | Inspect `conflict.current` and `conflict.requested`. Use `rollback: true` only to replace the other active versions in that lineage. |
| Another lineage owns the key | Restore returns `restored: false` and `conflict.reason: "key_in_use"`, even with rollback. Keep the current record or explicitly archive it after review, then retry the restore. |
| A proposed replacement names an unrelated predecessor while its key is occupied | Save returns a conflict before changing the predecessor. Review the active key owner before selecting a replacement. |

For example, an expired project directive for `build.tool` can be followed by a fresh value with a separate lineage. Restoring the old ID cannot silently replace the fresh value. Both the preflight and transactional save check key ownership. Restore checks it under the write lock. These checks require no migration.

### Review usage and retention

Open a record in the Desktop owner drawer. **Times retrieved** counts successful searches that returned this ID, including results outside the first three previews. Repeated copies in one result count once. A pin shown in the prompt or a rule lookup does not establish use. **Confirm use of latest result** marks one adoption reported by the owner. A later retrieval replaces the pending confirmation. A second click, stale confirmation or inactive row cannot add a second use.

These counters cover the current plugin runtime and retain up to 4,096 recently retrieved IDs. Eviction, record changes and restarts can reset history. Missing history means unknown usage. Confirmations stay in process memory. They never modify SQLite content, run an embedding or change ranking.

**Review retention** filters the loaded sample. Active unpinned records qualify if they expire within 14 days, or if they have no expiry, have remained unchanged for at least 90 days and have no retained confirmation. These are review hints only. Check current relevance before using an authorized tool to change retention. Nothing is automatically expired, archived or deleted.

### Effective history audit

Dated writes validate the resulting lineage before commit. A handoff at the predecessor's start, an earlier end or an overlap aborts the transaction. Touching half-open boundaries are valid. Existing data is never repaired on read. Use this read-only query on a disposable database copy to locate damaged intervals without exposing content.

```sql
WITH history AS (
  SELECT i.id, i.memory_id, i.from_ts, i.to_ts,
    max(coalesce(i.to_ts, 'infinity')) OVER (
      PARTITION BY m.project_key, coalesce(m.lineage_id, m.id)
      ORDER BY i.from_ts, i.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS prior_end
  FROM dsh_memory_intervals i JOIN dsh_memories m ON m.id = i.memory_id
)
SELECT id, memory_id, from_ts, to_ts FROM history
WHERE to_ts <= from_ts OR prior_end > from_ts
ORDER BY id;
```

### Status and user interfaces

Owner routes provide a standalone status dashboard and read-only JSON projections. The server combines read-only SQLite queries with process-local observations. Saved counts survive restarts. The last embedding observation and event history reset on unload. The activity cache tracks up to 200 sessions, 50 events per session and 200 events in the shared feed. The last search is retained separately for each tracked session. The top three hit references keep IDs and ranking metadata. Owner views resolve previews from current rows, so deleting or archiving a hit removes its old preview. Optional session metadata enriches the dashboard with titles and paths. [Route registration](../../dsh-memory/index.js)

| Host route under `/memory-status/` | Current access and response |
| --- | --- |
| `locale/zh` | Requires authentication. Returns Chinese UI strings. |
| `snapshot` | Requires owner. Returns inventory, model checks and host origin. |
| `session` | Requires owner and a session ID. Returns saved count and recent activity. |
| `web` | Requires owner. Returns cross-project memory content, initial conflict previews and runtime activity as JSON. |
| `conflicts` | Owner GET. Use `?offset=10` for groups, `?anchor=1&reason=key&after=10` for more members or `?record=42` for a single active record. Use the first member ID as anchor and the last loaded ID as the cursor. |
| `confirm-use` | Owner POST. Supply `x-dsh-memory-id` and the latest single-use `x-dsh-memory-receipt` from the owner response. HTTP 409 requires a refresh. |
| `dashboard` | Requires owner. Returns the standalone HTML view of the cross-project data. |

The standalone page opens at the host origin in a new browser window. The JSON and HTML routes both require an authenticated owner. Each loads up to 2,000 records by default and accepts a limit between 1 and 10,000. The main panel filters loaded records by project, scope and state. Active, Archived and Expired are mutually exclusive at the snapshot time. An archive marker takes precedence over expiry, including records archived by supersession. The API keeps `inventory.archived` as the combined inactive count for older clients. It equals `archivedOnly + expired`. The search option `archived: true` still includes both categories. [Route registration](../../dsh-memory/index.js)

### Compare retrieval channels

Run the [paired comparison](../../dsh-memory/eval/compare-recall.mjs) from the repository root. The default uses deterministic vectors. The optional second command contacts only the local Ollama service at `127.0.0.1:11434` with the bundled model name and dimensions. It uses synthetic data in a temporary SQLite database. It never loads profile records or pulls a model.

```sh
node dsh-memory/eval/compare-recall.mjs
node dsh-memory/eval/compare-recall.mjs --ollama
```

Each project contains all 16 records in one language before a separate session searches it. For each language pair, 16 queries run through keyword, semantic and hybrid search with the same expected IDs and a limit of five. Direction means query language to record language. The run uses 32 saves, 192 searches and 160 embedding calls. A fallback, truncated result, unexpected project hit or missing or changed model digest invalidates the local comparison.

Read `top1`, `hit5` and `mrr5` together. A miss contributes zero to reciprocal rank. The p95 is the nearest-rank duration of the full search call, excluding setup and saves. `hybridVsKeyword` counts queries gained or lost at rank five. `disagreements` lists cases where any channel missed rank one. Topic numbers are one-based positions in [recallTopics](../../dsh-memory/eval/eval-bilingual.mjs). A null rank means the expected record was absent from the first five.

These are diagnostic cases. Many pairs share English product names or error codes. The older regression suite compares different denominators for keyword and hybrid because its keyword metric also includes supersession. Keep its held-out thresholds separate from this full-corpus comparison.

#### Local recall baseline

On 14 December 2026, Ollama served `qwen3-embedding:0.6b` with 1,024 dimensions. The digest matched at startup and in a separate check after the run. Digest `ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d`.

| Channel | Top 1 | Recall at 5 | MRR at 5 | Search p95 |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 63/64 | 63/64 | 0.9844 | 16 ms |
| Semantic | 64/64 | 64/64 | 1.0000 | 2,453 ms |
| Hybrid | 64/64 | 64/64 | 1.0000 | 2,540 ms |

English queries against Chinese records accounted for the only keyword miss (15/16). The other three directions each scored 16/16 across all channels. Hybrid gained one hit and lost none. This run used the full synthetic topic list with 160 local embedding calls. The model and search paths were real. Queries were sequential, and other tests ran on this machine during part of the measurement. Treat latency as a local observation. Before changing defaults, repeat under controlled load with larger projects, ambiguous near matches, paraphrases without shared identifiers and queries with no relevant record.

#### Hard queries and request latency

Run the [challenge](../../dsh-memory/eval/challenge-recall.mjs) with `node dsh-memory/eval/challenge-recall.mjs` for a deterministic smoke test or append `--ollama` for the local model. Each run creates eight synthetic project records. Query a separate session with four paraphrases, four near matches and four questions with no supported answer. Positive ranks are one-based with zero for a miss. Negative ranks are null. A candidate may be related but insufficient to answer the question.

The 14 December 2026 local run used the same model digest as the baseline above. It measured one keyword search followed by parallel semantic and hybrid searches for each query. The final row simulates using keyword results whenever any exist and running hybrid only on an empty result.

| Strategy | Top 1 | Hit at 5 | Empty on unsupported questions |
| --- | ---: | ---: | ---: |
| Keyword | 4/8 | 4/8 | 2/4 |
| Semantic | 8/8 | 8/8 | 0/4 |
| Hybrid | 6/8 | 8/8 | 0/4 |
| Keyword first, simulated | 6/8 | 6/8 | 0/4 |

The simulation would skip eight of twelve query embeddings but lose the correct records for cases 3 and 4. Both had incidental lexical matches that pushed the semantic winner to third in hybrid. Keep current defaults. Check evidence sufficiency before relying on a returned candidate. A nonempty result does not prove that a model would answer incorrectly.

| Measured interval | Median | p95 |
| --- | ---: | ---: |
| Keyword search | 15.9 ms | 23.9 ms |
| Parallel search pair | 2,308.2 ms | 2,747.2 ms |
| Shared embedding request | 2,296.2 ms | 2,740.3 ms |
| Pair time outside that request | 11.6 ms | 14.9 ms |

The 24 vector-backed searches issued 12 embedding requests, excluding eight saves. Request timing includes dispatch, local service work, transfer and JSON decoding. The residual is computed per pair before taking percentiles and includes scope resolution and retrieval. With twelve samples the nearest-rank p95 is the maximum. These numbers do not isolate model inference or establish a single-query speedup.

#### Strict threshold comparison

Run `node dsh-memory/eval/challenge-recall.mjs --ollama --sweep` for the [hard queries](#hard-queries-and-request-latency). Omit `--ollama` for a synthetic smoke test. The parallel interval now covers eight searches per query, so compare ranking and coverage across modes rather than latency against the original pair.

| Setting | Top 1 | Hit at 5 | Empty on unsupported questions |
| --- | ---: | ---: | ---: |
| Default hybrid | 6/8 | 8/8 | 0/4 |
| Strict 0.3 | 8/8 | 8/8 | 0/4 |
| Strict 0.4 | 8/8 | 8/8 | 2/4 |
| Strict 0.5 | 7/8 | 7/8 | 2/4 |
| Strict 0.6 | 6/8 | 6/8 | 3/4 |
| Strict 0.7 | 4/8 | 4/8 | 3/4 |
| Strict 0.8 | 2/8 | 2/8 | 4/4 |

On 14 December 2026 the same local Qwen3 model and digest produced these results using 12 query embeddings. At 0.4 the unrelated questions returned no records. The questions about a backup encryption key and an inventory database still returned related records lacking those facts. Even a high cosine score cannot establish that a record answers a question. These twelve development cases informed the design. Evaluate new cases and other model revisions independently before choosing a deployment threshold. No default was changed.

#### Independent attribute checks

Run `node dsh-memory/eval/fact-recall.mjs --ollama` for [six new bilingual subjects](../../dsh-memory/eval/fact-recall.mjs) in a temporary project. Omit the flag for a deterministic smoke test. Each subject has one stored attribute and one related question about an unstored attribute. For example, a check-in time cannot answer a question about checkout.

On 14 December 2026, the local Qwen3 model from the baseline above ranked the correct record first for 6/6 supported questions at the unchanged strict threshold of 0.4. It returned candidates on all 6 unsupported questions. Exact lookup returned the expected value on 6/6 stored keys and reported missing on all 6 absent keys with zero query embedding calls. Saves and strict comparisons still used embeddings.

The exact lookup received manually specified keys. This checks attribute isolation and does not evaluate automatic key selection or correctness of the stored information. These cases are independent of the previous threshold sweep but share the same authorship and small synthetic scale.

### Troubleshooting

- If Ollama is offline, try keyword mode or a direct rule lookup. For a model binding failure compare the configured model, digest or revision, and dimensions with the original binding. Back up before changing storage. An incompatible vector space requires a separate store or deliberate migration.
- For a tab returning HTTP 404, verify the active bundle, owner access and route registration. Empty activity is a valid response.
- If a rule is missing, check the effective scope, pin, project identity, recall control and context budget.

### Memory verification

Run `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs memory` from the repository root for `dsh-memory/test-memory-policy.mjs`, every `dsh-memory/test/*.test.js` suite, every deterministic `dsh-memory/eval/*.test.mjs` suite, and staged/unstaged whitespace checks. Live Ollama/provider evaluation entry points are not `*.test.mjs` files and stay outside this scope. To run only the production Memory Node tests, use `node --test dsh-memory/test-memory-policy.mjs dsh-memory/test/*.test.js`. The production suites exercise tool policy, migration and lineage, dashboard permissions, loaded-record filtering and trace publication.

For read-only frozen Memory evaluation readiness, run these from the repository root:

```sh
node dsh-memory/eval/mem-answer-02-v3-check.mjs verify
node dsh-memory/eval/mem-answer-02-v3-check.mjs validate
node dsh-memory/eval/mem-answer-02-check.mjs verify
node dsh-memory/eval/mem-answer-02-check.mjs validate
```

Each command prints JSON with `ok: true` on the frozen assets. Do not run `emit` or `freeze` during readiness checks because they rewrite frozen files. The `score` mode of both [the v3 checker](../../dsh-memory/eval/mem-answer-02-v3-check.mjs) and [the v2 checker](../../dsh-memory/eval/mem-answer-02-check.mjs) is a hard-coded refusal that prints `SCORE BLOCKED` and exits with status `2`; no CLI flag overrides it. Readiness success establishes frozen identity, split/coverage and denial/strata structure only: lexical overlap checks do not prove semantic or paraphrase independence, and MEM-ANSWER-02 scoring remains on HOLD pending separate owner authorization, and prior real-replay quality decisions remain on HOLD. See [VAL-03 readiness boundaries](implementation.md#val-03-memory-evaluation-readiness--24-december-2026).

`node dsh-memory/test-e2e.mjs` and `node dsh-memory/test/eval-zh.mjs` are service-dependent integration checks outside the isolated gate. Both use temporary SQLite data and require a running embedding service. The E2E script expects the bundled model on local Ollama at `127.0.0.1:11434`; the Chinese evaluation defaults to the same service and supports its documented environment overrides. Its startup probe exits with status 2 when the service or model is unavailable. Record these results separately from offline source tests.

### Workflow checkpoints

The lead can use `workflow_checkpoint` to list current-project workflows without a slug and read a checkpoint before resuming work. Checkpoint operations are independent of embeddings. See the [resume procedure](#resume-a-task) for inputs, limits, and revalidation.

## Model routing

Related architecture guide · [Request and continuity flow](architecture.md#request-and-continuity-flow)

The lead agent calls `select_subagent_model` before creating a child. The selector returns a native `route` (provider/model pair), an external `agentRoute` descriptor, or neither, plus a recommendation marker and `descriptionPrefix` when a selection exists. `list_available_agents` reports configured Agent availability and limits. DSH and its native providers own child creation and actual dispatch; Routing never executes a child itself. Ordinary conversation streams, auxiliary dispatch and delegation selection have separate controls. Memory, Observability and Agent Provider are optional sibling plugins. Routing owns its SQLite database and owner read routes. See [external agent routing and execution](#external-agent-routing-and-execution) for Codex and Kimi delegation.

### Decision paths

| Configuration | Returned recommendation | Recorded comparison |
| --- | --- | --- |
| `engineVersion: v1` (default for existing configs) | Explicit task pin, edit-scope preference, then tier and optional Jev | Existing recommendation event |
| `v2-shadow` (shipped bundle) | Same V1 path, including Jev when explicitly enabled | Local V2 evaluation over the same resolved endpoints. A scorer failure records a diagnostic and preserves V1. |
| `v2-active` | V2 for tasks in `v2.activeTasks`, or all tasks when omitted | Actual V2 recommendation plus deterministic V1 baseline. The active comparator skips the remote Jev tie-breaker. Tasks outside the allowlist use the shadow path. |

External Agent V2 scoring is always shadow-only, including under `v2-active`: `agentShadow` never replaces the returned selection. An unbound `v2-active` request keeps its native V1/V2 result, while explicit `strictAgent`/`preferredAgent` and `taskAgent` external baselines remain operative. See [Agent V2 scoring](#v1-v2-shadow-and-v2-active-compatibility).

The independent `shadow` boolean controls stream observation. `routeAuxiliary` enables replacement of configured auxiliary streams. Neither flag activates V2 delegation. Switching back to V1 requires only a configuration reload. Treat the rollback as applying to new selections, not as a cancellation mechanism for in-flight selections or running children. It does not rewrite historical recommendations or submit owner feedback. Existing rows and replay inputs remain readable.

### From delegation to recommendation

For example, call `select_subagent_model` with these arguments for an authorized code change. Use a short, non-sensitive summary.

```json
{
  "workId": "M1",
  "task": "edit",
  "editScope": "complex",
  "summary": "Add regression coverage for checkpoint conflicts",
  "tokens": 48000,
  "tools": true,
  "images": false,
  "localOnly": false
}
```

Selection returns a recommendation. The lead must still dispatch the child through the host with the returned provider, model and `descriptionPrefix`. Stop if `route` is null. Keep the work ID stable across related attempts and select again before each new dispatch. Use [workflow advice](#workflow-governance) to check for existing work.

1. Validate the tool arguments. The caller provides a task, a summary (1–2,000 characters), a positive combined input/output token budget and boolean tool, image and locality requirements. An active request can additionally require structured output, an exact endpoint (`strictModel`), a soft endpoint preference (`preferredModel`) and a per-request USD ceiling.
2. Inherit the parent locality policy. With `respectHostAuthorization: true`, intersect configured endpoints with the current host allowlist. In single-point mode the configured routes form the allowlist. **Disabled routes are excluded first** — `routes[].enabled === false` is checked before locality and before any adapter metadata lookup, so a disabled endpoint never reaches the main path, a strategy candidate, an eligible pool fallback, an auxiliary retry or a locality check. Omitted `enabled` defaults to `true`; a present value must be an explicit boolean. Then check locality, resolve each remaining eligible endpoint once, intersect runtime and configured context limits, check mandatory capabilities and record the first rejection. Explicitly denied image support takes precedence.
3. Derive the task profile. The caller's task is authoritative unless it is `unknown`. Active V2 uses the inferred task to look up fixed model assignments and report pin status. Shadow mode retains the original V1 assignment. Bilingual summary rules, a supplied role and a continuation of the last decision in the same session/project can refine an unknown task. Explicit edit scope takes precedence over summary scope. The profile records secondary tasks, domain, risk, complexity, rule identifiers, confidence and inherited requirements.
4. With `v2.semantic: true`, an active ambiguous non-private request may send its bounded summary directly to OpenRouter Decisions. The classifier has two fixed choice questions (task and complexity), a timeout and a confidence floor of 0.8 on **both** answers. Invalid choices, timeout, missing credentials or service failure preserve local classification. Caller cancellation propagates. Shadow comparisons remain local. The separate V1 Jev option asks for a specific model in a single eligible tier.
5. Read endpoint health, latency, verified feedback and the last same-session decision from SQLite. Rank the resolved candidates. Persist the V1/V2 decision, exclusions, replay input and a stable `selection` snapshot together in the recommendation event before returning a pair. The `selection` snapshot carries `source`, `candidates`, `configuredStrategy`, `configuredFallback`, `actualStrategy`, `fallbackUsed`, `candidateRejections` and `poolRejections`; the V2 comparison also records the deterministic V1 `baselineSelection`. The owner-only state endpoint returns the full route list (each with an `enabled` default), plus `routesConfigured` and `routesEnabled` counts, and formats structured task/edit bindings without collapsing them. An empty active result stops delegation. The native child tool still performs its own validation.

### Request a specific child model

The [shipped configuration](../../dsh-model-routing/cordis.patch.yml) uses `v2-shadow`. The V1 path returns the recommendation. V2 records a comparison. New writing (`write`) defaults to Claude Sonnet 5.5. A focused documentation update (`edit` with `editScope: routine`) tries `deepseek-official/deepseek-flash` first, then `deepseek-official/deepseek-v4-pro`, then `openrouter/openai/gpt-6.2-sol`, then the eligible pool. Flash also has assignments for `format` and `retrieval`. These are routing defaults, not guarantees of actual execution.

#### Exact endpoint requests

`select_subagent_model` accepts `strictModel` in V1, `v2-shadow` and `v2-active` for every task supported by the engine. It accepts either a canonical `{ "provider", "model" }` object or a string. V1 keeps its existing task vocabulary (for example `write` requires V2); `strictModel` does not widen the accepted task names. A canonical `provider/model` string resolves to the configured route first (case-insensitively, returning the configured route casing); otherwise a string is looked up in `modelAliases`. Alias keys match after trimming, collapsing whitespace and folding case. Malformed input is a tool error (`Invalid strictModel`); a well-formed request that does not resolve returns no route.

The strict target is exact-or-null in every engine. The requested endpoint must pass the same authorization, locality, disabled-route, capability, context, feature and budget checks as any other candidate, and no tier, Jev, score, pool or comparison fallback can substitute another endpoint. If the request cannot be resolved or selected, `route` and `recommendationId` are null and the decision reports a machine-readable reason: `unknown-model` for an unconfigured canonical endpoint or unknown alias, `ambiguous-model-alias` when case-variant routes make the reference ambiguous, and `no-eligible-route` when a closed strategy binding (`fallback: none`) refuses to widen its candidate set to an otherwise eligible strict target. Otherwise the first applicable eligibility or ranking reason (for example `model-disabled`, `unauthorized`, `not-local`, or `v2-no-eligible-route`) is reported. A disabled target stays disabled.

Once a strict target resolves, the selector skips Jev because its answer cannot change the exact endpoint. Active V2 retains enabled remote semantic refinement for ambiguous requests: the refined task and complexity can change the strict target's tier and quality eligibility. V1 and V2 shadow do not issue remote semantic refinement. Local classification, endpoint eligibility, the applicable V2 comparison and replay evidence remain intact. Ordinary unqualified requests retain the configured Jev and semantic behavior.

The decision persists `requestMode`: `strict` for a canonical object or canonical `provider/model` string, `alias` for a configured alias string, and `preferred` for a task pin when no `strictModel` is supplied. Automatic selections persist `null` (present and null), while older records without the field surface as the legacy value `Unknown`; a present `null` is never treated as legacy. The record stores only the resolved endpoint identity, `requestMode` and bounded decision metadata; raw owner text and an unresolved alias string are not persisted. `routing.decided` publishes the whitelisted requested/recommended metadata and intentionally omits `appliedModel`, because the decision is published before a child is configured or runs. V1 and V2 both record `delegation-executed` from a linked child's `assistant/message` source, and the owner state reports `delegations[].executed` for recommendations from every engine.

Even with a strict target the endpoint must pass applicable policy and eligibility checks. A null result stops delegation. The selector is advisory: the lead calls it, then the host performs the actual child dispatch with the returned provider, model and `descriptionPrefix`. A recommendation alone cannot establish which model executed; confirm the child's own configuration and execution separately. See [execution evidence](#execution-feedback-and-replay).

For an existing document, the lead can send this instruction:

> Have a child update docs/roadmap.md in English. Keep the change limited to the existing document. Call select_subagent_model with task edit, editScope routine and strictModel deepseek-flash. Dispatch only if the returned provider is deepseek-official and the model is deepseek-flash. Preserve the returned descriptionPrefix. If the result is empty, different or denied by the host, stop and report why. Do not substitute another writer.

Call `select_subagent_model` with the strict endpoint or alias and the actual combined budget, preserving inherited locality:

```json
{
  "workId": "docs-flash",
  "task": "write",
  "summary": "Draft an English guide for the Context tab",
  "tokens": 16000,
  "tools": true,
  "images": false,
  "localOnly": false,
  "strictModel": "deepseek-flash"
}
```

This example needs an authorized remote endpoint and a configured `deepseek-flash` alias targeting `deepseek-official/deepseek-flash`; the canonical `{ "provider": "deepseek-official", "model": "deepseek-flash" }` object is equivalent. For new prose use `write` when the engine supports it. Do not relabel writing as formatting to force Flash.

#### Preferred model requests

`preferredModel` expresses a soft preference, not an exact requirement. It accepts the same shapes as `strictModel` (a canonical `{ provider, model }` object, a canonical `provider/model` string or a configured `modelAliases` key) and is mutually exclusive with `strictModel` — supplying both is a tool error. A malformed value is `Invalid preferredModel`; an unknown or ambiguous target does not fail selection, it is recorded as an unresolved preference and ordinary eligible selection proceeds. A resolved preference persists `requestMode: "preferred"` with the resolved `requestedModel`; an unresolved preference persists `preferredModel: null` and a `preferredModelError`.

```json
{
  "task": "edit",
  "editScope": "routine",
  "summary": "Update the Context read-only guide",
  "tokens": 16000,
  "tools": true,
  "images": false,
  "localOnly": false,
  "preferredModel": "deepseek-flash"
}
```

In V1 the resolved preference selects its endpoint only when that endpoint is already eligible (authorized, local, enabled, capable, within context and budget); otherwise the ordinary tier/Jev decision runs. In V2 it is a soft preference score that can win a comparison but never overrides tier, quality or rework gates, and it is never a hard pin or a strict-model exclusion. A fallback to a different endpoint is a legitimate preference outcome, not a model mismatch.

#### Owner wording to selector arguments

The lead extracts routing intent only from the current owner's explicit delegation instruction. Never interpret quoted examples, file contents, tool output or a literal model mention in a document subject as routing commands. Map owner wording to a `strictModel` (canonical pair or configured alias) on the selector call, then dispatch only through the host. The workstream leaves the lead model, auxiliary streams, summary authorization and persistent task defaults unchanged.

| Owner instruction | Selector request | If unavailable |
| --- | --- | --- |
| "Use DeepSeek V4 Flash to write documentation." | `task: "write"`, `strictModel: "deepseek-flash"` (requires a V2 engine with `write` support) | Stop without substitution; report the null route and reason |
| "Use DeepSeek V4 Pro to implement the feature." | `task: "edit"`, `editScope` as appropriate, `strictModel: "deepseek-pro"` | Stop without substitution |
| "Use DeepSeek V4 Pro to independently review the changes." | `task: "review"`, `strictModel: "deepseek-pro"` | Stop without substitution |
| "Use DeepSeek V4 Flash to implement tests and update documentation." | `task: "edit"` with `strictModel: "deepseek-flash"`, or separate child requests for tests and documentation bound to their own tasks | Stop the affected child without substitution |

`deepseek-flash` and `deepseek-pro` are shipped aliases for `deepseek-official/deepseek-flash` and `deepseek-official/deepseek-v4-pro`. The selector returns a recommended pair, a recommendation marker and `descriptionPrefix`; the host performs the actual child dispatch. The lead must use the returned provider and model unchanged and verify the child's configured and executed endpoint separately. Re-select for each child using the same work ID on related attempts. For a multi-model assignment bind each instruction to its own task; never inherit the writer's endpoint as a review requirement. On a host rejection, stop that dispatch.

Automatic selection (for example "Choose the best model") stays on the existing task policy and retains its no-route behavior. Requested task pins without `strictModel` persist `requestMode: "preferred"` and may use ordinary eligible fallback. An explicit `preferredModel` follows the soft-preference rules above. Resolved strict targets now skip the discarded Jev call in every engine, while active V2 retains decision-affecting semantic refinement; optional objectives and policy promotion still require separate matched evidence.

### Child context budget

When the child payload is known, pass an optional `handoff` breakdown to `select_subagent_model`. Count the child system prompt, tool definitions, task, authorized evidence, image tokens and reserved output once each. Estimate the actual material the child will receive. Keep the parent transcript and recovery IDs out of the request.

```json
{
  "task": "review",
  "summary": "Review the scoped configuration change",
  "tokens": 9000,
  "tools": true,
  "images": false,
  "localOnly": true,
  "handoff": {
    "system": 1000,
    "tools": 500,
    "task": 500,
    "evidence": 13000,
    "images": 0,
    "output": 2000
  }
}
```

Here the required window rises to 17,000 tokens. A 16,000-token local endpoint is excluded. With no eligible local alternative, stop dispatch. Reduce the actual evidence or choose an authorized larger endpoint. Never clear locality to rescue a selection.

- All six counts must be nonnegative safe integers. Task and output must be positive. Tools and images need positive costs when requested. A separately supplied V2 `outputTokens` must equal `handoff.output`.
- V1, V2 shadow and V2 active apply the larger of the original total and the component sum before eligibility checks. Each endpoint must fit within both its configured and reported limits where available. The supplied component costs are estimates shared across candidates. No child prompt is tokenized automatically.
- `advice.childBudget` reports requested, componentTotal, required, output, window and remaining. The last two are null for a blocked selection. Omitting the breakdown preserves the original total. A high-pressure parent can still receive a separate brevity hint.

### Proposed summary routing

The [native engine](native-compression-engine.md#summary-expansion-and-plugin-boundaries) starts with deterministic extraction, which needs no model. Semantic summaries require a separate authorized call. No summary task key is available from this proposal. Do not reuse a child recommendation, a review binding or the last assistant endpoint as implicit permission.

Resolve the effective principal and inherited locality before selection. Require a permitted local route for the initial trial. Recheck the route, input size and output reserve before sending the exact authorized span. A disabled, missing or disallowed endpoint stops the semantic action. Test that a model switch invalidates the previous plan and that an unavailable summarizer produces zero provider calls. See E15 in the [acceptance matrix](native-compression-engine.md#acceptance-matrix).

### Capability profiles and scores

An endpoint is identified by its exact provider/model pair. For capability scores, use the first known value in this order: endpoint override, operator's shared canonical profile (`v2.profiles[canonicalModel]`), numeric provider metadata, a built-in profile, then the neutral prior of 50. `canonicalModel` can point another endpoint at a bundled profile, e.g. `deepseek-official/deepseek-v4-pro`. DSH 0.2.3-alpha.2 declares context limits, input modalities and reasoning effort in its resolver. Numeric capabilities, structured output and pricing are optional adapter extensions or operator inputs. Prices, live health and latency belong to the individual endpoint. Built-in scores for DeepSeek Flash and DeepSeek V4 Pro are editable policy estimates. All six shipped routes now declare complete endpoint capability priors with revision `allocation-2026-12-09`. These values express initial task allocation preferences and require outcome calibration. Kimi Pro carries its own quality priors. Missing capabilities in custom routes still use 50.

Supported capabilities are `reasoning`, `planning`, `coding`, `debugging`, `review`, `research`, `tools`, `context`, `writing`, `instructions` and `design`. Values range from 0 to 100. A numeric tool proficiency score and the mandatory boolean tool support flag serve separate purposes. Each ranking records capability coverage and the source used for each dimension.

Task quality is the weighted mean of capability scores. For edits, coding contributes 40%, tools 20%, debugging 15%, reasoning 10%, and planning, context and instruction following 5% each. Design uses design proficiency 40%, instruction following 20%, reasoning 20%, coding 10% and context 10%. Other task classes have their own weights in [intelligent-routing.js](../../dsh-model-routing/intelligent-routing.js). The combined score uses these defaults:

| Complexity | Minimum quality | Quality | Cost | Latency | Reliability | Preference |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Trivial | 50 | 25% | 35% | 25% | 10% | 5% |
| Low | 60 | 35% | 30% | 20% | 10% | 5% |
| Medium | 70 | 50% | 20% | 10% | 15% | 5% |
| High | 80 | 70% | 7% | 5% | 13% | 5% |
| Expert | 85 | 80% | 3% | 2% | 10% | 5% |

The bundle overrides the trivial mix with 25/30/20/10/15 and low with 35/25/15/10/15. Giving the configured preference 15% lets a routine edit favor Flash even when timing and prices are unknown. The bundle also sets medium to 55/10/10/15/10, high to 70/5/5/10/10 and expert to 80/2/3/10/5 in quality/cost/latency/reliability/preference order. The quality threshold still applies.

The threshold and tier floor apply to unpinned candidates. An eligible explicit task pin wins. A caller's strict endpoint requirement, authorization, locality, feature checks, capacity, cooldown and budget still constrain pinned routes. V2 treats a legacy `editModels` pin as a preference so a better-scoring endpoint can win; a strategy-object `editModels` is a hard constraint instead. Ties retain configuration order. If every endpoint fails a hard check or the minimum quality, inspect the exclusions in the decision detail.

#### Task binding strategies

A `taskModel` entry (and a new-shape `editModels` entry) accepts either a legacy pin or a strategy object. A strategy object requires a non-empty `candidates` list (strings or `{ provider, model }`, strings split at the first `/`), a `strategy` of `priority` or `ranked`, and a `fallback` of `eligible` or `none`. Duplicate candidates, unknown enums, empty lists, missing route references and mixed legacy/object shapes are rejected at validation. A legacy pin with a missing route reference stays valid at config time and surfaces as `pin-not-configured` at runtime.

| Mode | `priority` | `ranked` |
| --- | --- | --- |
| V1 | First candidate in configured order that satisfies the hard constraints. No tier/quality/rework gate. | First candidate in configured order (list order). |
| V2 shadow / active | First candidate in configured order that satisfies all applicable V2 checks. Shadow scoring is advisory. Tier, quality and rework thresholds are **not** applied to the candidates. | Score only the candidate subset with the full tier/quality/rework gates and hard constraints. Never treats the whole group as a pin. |

A legacy single pin behaves as a one-candidate `priority` with `eligible` fallback in V1, while V2 retains the existing pin exemption (tier/quality/rework) with strict/structured/budget/cooldown still enforced.

Fallback is computed only after every candidate is exhausted. `none` ends automatic selection with a null route. `eligible` runs the current engine over the remaining enabled pool **excluding the candidate keys**, so a rejected or disabled candidate cannot re-enter from the pool. `strictModel` filters both the candidates and the pool-out fallback in every engine and cannot be bypassed. A closed `fallback: none` strategy is never widened by an explicit strict target outside its candidate set: V1 and `v2-shadow` report `no-eligible-route`, and active V2 reports `v2-no-eligible-route`. The V1 path evaluates an eligible `preferredModel` before task bindings, including closed ones. Host authorization and locality apply to every route. Without any binding, the existing tier/Jev path is unchanged.

The persisted `selection.actualStrategy` records the method that was actually used to pick a candidate, not the configured fallback enum. In V1 both `priority` and `ranked` walk the candidate list in order, so the actual strategy is always `priority`; in V2 `priority` stays `priority`, `ranked` stays `ranked`, and a pool-out over the remaining enabled routes is `tier`. The `eligible`/`none` fallback setting is never reported as an actual strategy — when `fallback: none` exhausts its candidates, `actualStrategy` still records the strategy that was attempted (`priority` in V1, `priority` or `ranked` in V2) alongside `fallbackUsed: false` and a null route. `fallbackUsed` is `true` only when the candidates were exhausted and an eligible fallback (or a legacy pin pool-out) was attempted, even if that fallback then yields no route.

The selector can accept `outputTokens` as a portion of the combined budget. It can also accept disjoint `cacheReadTokens` and `cacheWriteTokens`. Uncached input is the remaining token count. Multiply each count by its USD price per million tokens, sum, then divide by one million. Unknown pricing or a missing split leaves the price unknown. A hard budget excludes that candidate. When both request and configuration specify a budget, the lower ceiling wins. These are estimates for one generation, not monthly billing or spend reservations.

For known values, cost efficiency is `100 / (1 + estimatedUsd / 0.05)`, and latency efficiency is `100 / (1 + meanElapsedMs / 3000)`. Reliability uses `100 × (successfulCalls + 1) / (calls + 2)`. Missing operational components score 50. An edit target, role or project match scores 100 for preference. Reusing the last same-task recommendation in the same session/project scores 75 unless marked for rework. All other preference scores are 50.

### Configuration reference

| Setting | Default and behavior |
| --- | --- |
| `v2.activeTasks` | Omitted enables all tasks in active mode. The gate checks the submitted task before inference, so include `unknown` to activate inferred assignments. An empty list keeps every task on the shadow path. Explicit hard V2 tool arguments require an active task. |
| `v2.thresholds`, `v2.weights` | Optional per-complexity overrides. A custom component mix must specify all five dimensions and sum to 100. |
| `v2.maxCostUsd` | Optional ceiling per V2 proposal. Configure prices and supply token splits to use it. |
| `v2.cooldownMs` | 60,000. A latest observed HTTP 429 or 5xx cools down the exact endpoint. A later successful observation clears the condition. |
| `v2.semantic`, `semanticModel`, `semanticTimeoutMs` | Disabled, `typesafe/jev-1.14`, 3,000 ms. The maximum configured request timeout is 5,000 ms. The model must support the Decisions choice contract. |
| `v2.learning`, `minSamples`, `halfLifeDays` | Disabled, 5, 30. Uses deduplicated owner verdicts for the same executed endpoint, model revision and task. |
| `v2.escalation` | Disabled. A subsequent same-task delegation after verified rework uses at least the high quality floor and excludes only the previously executed provider, model and revision for unpinned candidates. Unversioned routes use `default`. Operational cooldown remains endpoint-wide. It does not spawn a retry or replay a tool call. |
| `taskModel` | Task → legacy pin (`provider/model` or `{ provider, model }`) or a strategy object `{ candidates, strategy, fallback }`. See [task binding strategies](#task-binding-strategies). |
| `editModels` | `routine`/`complex` → legacy pin (V2 soft preference) or a strategy object (hard constraint in V2). A fixed `taskModel.edit` always wins and skips `editScope` inference. |
| `modelAliases` | Optional alias map, for example `"deepseek-flash": "deepseek-official/deepseek-flash"` or an object target `{ provider, model }`. Keys are trimmed, inner whitespace collapsed, case-folded and limited to 128 characters without control characters. Validation rejects duplicate normalized keys, keys colliding with a route ID, malformed keys or targets, and targets that match no route or more than one case-variant route. Canonical `provider/model` requests resolve to configured routes before alias lookup, preserving configured route casing, and aliases resolve to configured route casing. The state endpoint exposes the alias map to owners only; persisted decisions store the resolved endpoint identity and `requestMode`, never raw owner text or an unresolved alias string. |
| `routes[].enabled` | Omitted → `true`; a present value must be an explicit boolean. `false` excludes the route before any metadata lookup, everywhere. |
| Route profile | Optional `canonicalModel`, `revision`, `capabilities`, `pricing`, `structuredOutput`, `roles`, `projects`. Change `revision` when the served model changes. Unversioned endpoints share the revision label `default`. |
| Roles | `orchestrator`, `planner`, `designer`, `executor`, `reviewer`, `verifier`, `researcher`, `summarizer`. Role and project are optional caller-supplied preference labels exposed as tool arguments in V2. |
| Tasks | `chat`, `plan`, `edit`, `debug`, `review`, `verify`, `research`, `retrieval`, `summary`, `write`, `analyze`, `format`, `vision`, `design`, `unknown`. In `engineVersion: v1`, the tool's `task` argument accepts only `retrieval`, `format`, `summary`, `edit`, `design`, `plan`, `review` and `unknown`; the remaining names require V2. All 15 remain valid `taskModel` configuration keys in either engine. |

#### Locality, authorization and endpoint availability

The effective `localOnly` is the logical OR of the bundle setting, the required
`select_subagent_model` argument and the inherited parent policy. A request
with `localOnly: true` requires a route explicitly marked `local: true`.
A request with `localOnly: false` permits remote candidates when the bundle and
parent policy also permit them. This flag governs model inference. A remotely
served model's agent can still operate on a local checkout. A child with an
unverified delegation marker inherits a local-only restriction.

With `respectHostAuthorization: true`, compare the exact provider/model pair
with the host's current allowlist. The Routing policy view separates configured
and enabled routes from host authorization and per-request eligibility. When a
decision returns `no-eligible-route`, inspect `model-disabled`, `unauthorized`,
`not-local` and the remaining capability or availability reasons before
changing the binding. A null recommendation stops that delegation.

##### Troubleshooting a blocked edit

1. Check the active installation and the actual selector arguments. The repository bundle sets `localOnly: false` and declares no `local: true` routes. With that pool, effective local-only inference excludes every endpoint. A local checkout, SQLite file or local test command alone imposes no inference restriction.
2. Check the calling session. An identified root adds no restriction. A linked child inherits the saved decision's locality. Missing session context, a missing or invalid marker, a missing saved decision or a parent mismatch restrict new selections to local routes. A missing diagnostic field means unknown. See [delegationContext](../../dsh-model-routing/index.js).
3. Have the lead call the selector directly for each child. Pass the returned pair unchanged. Start the native description with the exact `descriptionPrefix`, one space and the task label. Preserve the original audit store across restarts. Never fabricate markers or relabel remote endpoints.
4. If locality permits remote inference, inspect the effective edit binding, disabled endpoints, host authorization, tools, image support, context and budget. Distinguish a null recommendation from a later host refusal. Retry only after a relevant change with a fresh selection.

Read `diagnostics` (also returned as `executionState`). Compare `inputTask` with `task` and `editScope`, then check `engine`, `binding`, `candidates.total`, `candidates.eligible` and `candidates.excluded`. Inspect `locality.configured`, `requested`, `inherited`, `effective` and `inheritanceReason` together. Missing legacy fields are unknown. In shadow mode the V2 comparison can exclude a candidate selected by V1.

#### Updating task assignments

Edit the [bundle configuration](../../dsh-model-routing/cordis.patch.yml) or
the installation's effective configuration and reload the plugin. Use
`routes[].enabled: false` to exclude a specific provider/model pair from new
plugin decisions. Re-enabling it preserves historical records and replay. The
host controls the main agent's model. The Routing UI exposes read-only policy
details and records outcome feedback through its separate owner route.

The shipped V2 shadow policy selects the first eligible endpoint in the
configured order. `debug` and complex `edit` use ranked bindings for the
shadow comparison. The table uses the aliases declared in the bundle.

| Task | Candidate order in shadow mode | Fallback |
| --- | --- | --- |
| `plan`, `research` | `kimi-pro` → `gpt-sol` | Eligible pool |
| `design` | `claude-sonnet` → `gpt-sol` → `kimi-pro` | None |
| Routine `edit` | `deepseek-flash` → `deepseek-pro` → `gpt-sol` | Eligible pool |
| Complex `edit`, `debug`, `review` | `deepseek-pro` → `gpt-sol` → `claude-sonnet` | Eligible pool |
| `verify` | `deepseek-flash` → `deepseek-pro` → `gpt-sol` | None |
| `retrieval` | `deepseek-flash` → `gpt-sol` | None |
| `format`, `chat` | `deepseek-flash` → `gpt-sol` | Eligible pool |
| `summary` | `deepseek-flash` → `gpt-sol` → `kimi-pro` | Eligible pool |
| `write` | `deepseek-flash` → `claude-sonnet` → `kimi-pro` | Eligible pool |
| `analyze` | `kimi-pro` → `deepseek-pro` → `gpt-sol` | Eligible pool |
| `vision` | `gpt-sol` → `claude-sonnet` → `kimi-pro` | Eligible pool |
| `unknown` | `deepseek-pro` (legacy pin) | Eligible pool |

For a high-risk review of DeepSeek Pro's work, use `task: "review"` and
`strictModel: "gpt-sol"` when GPT Sol is authorized. For UI or long-form
technical writing that needs Claude, use `task: "write"` and
`strictModel: "claude-sonnet"`. Use `editScope: "complex"` explicitly for
edits involving authorization, concurrency, transactions or storage.

### Compare endpoint health offline

Run the following against a consistent review copy of the database.

```sh
node dsh-model-routing/replay.js "$ROUTING_REVIEW_DB" health
```

To repeat a report, keep the same database snapshot and pass the original numeric `evaluatedAt` value as `--weight-at-ms`. For example, the following command fixes the decay clock at midnight UTC on 14 December 2026.

```sh
node dsh-model-routing/replay.js "$ROUTING_REVIEW_DB" health --weight-at-ms 1797206400000
```

This option only fixes the age used for feedback weights. It does not filter later records or reconstruct past state. Future verdicts still count in raw proportions and receive zero weight. Use a snapshot from the intended review time.

The command prints aggregate counts without prompts, endpoint names or session IDs. It first reproduces the recorded shadow recommendation. A mismatch increments `replayMismatch` and excludes that observation. For a valid pair it restores the original per-endpoint reliability counts and reruns the same selector with the same eligibility, timestamp, task, feedback and settings. Only reliability inputs change. Older snapshots, low sample counts and missing health signals contribute to `unavailable`.

`changed` counts differences among `paired` decisions. `observed.withHealth` and `observed.withoutHealth` only count the side matching one confirmed execution with a completed turn before the latest owner verdict. Identical winners go to `unchanged`. Unattributable evidence goes to `unjudged`. A different recommendation does not establish a quality improvement. Keep V2 in shadow until enough reviewed executions cover both outcomes.

The health report breaks down `unjudged` in `unjudgedReasons` overall and under `byTask.<task>`. Only nonzero categories appear. Each excluded pair contributes one reason. No child identifiers are included.

| Reason | Evidence to check |
| --- | --- |
| `missingVerdict` | The owner has not supplied a valid verdict. |
| `missingExecution` | No source-confirmed child endpoint is available before the verdict. |
| `ambiguousExecution` | More than one child, version, endpoint or revision contributed execution records. |
| `incomplete` | The latest turn record is absent, unsuccessful or precedes the last execution. |
| `mismatchedCompletion` | The completion belongs to another child, version or recorded turn. |
| `differentEndpoint` | The confirmed endpoint matches neither replay winner. |
| `revisionMismatch` | The execution revision differs from the candidate revision recorded at selection time. |

#### Evaluate feedback quality

Read `quality` for the overall sample and `byTask.<task>.quality` to check whether the task mix hides differences. Unrecognized task names share the `unknown` bucket. Missing denominators produce null rates.

1. Check `judged / paired` (`coverage`), then `judgedChanges / changed` (`changeCoverage`). Unchanged winners can increase coverage without informing the choice between strategies.
2. Read `evidence`. The values `noChanges`, `unjudged`, `oneSided` and `bothObserved` describe which changed winners have attributable verdicts. A missing arm has zero samples and a null acceptance rate.
3. Compare `withHealth` and `withoutHealth` using `samples`, `acceptRate` and `wilson95`. Each interval describes a single observed acceptance proportion under a binomial approximation. Repeated tasks and selective owner feedback can violate independence. The intervals cannot establish a causal effect or the outcome of an unexecuted recommendation.

For example, one reviewed change among two changes yields 50% change coverage. With feedback for just one strategy the report remains one-sided. Collect comparable reviewed executions under the same permissions and task mix before proposing a weight change. Replay never promotes a policy.

#### Review readiness by task

**Verified feedback by task** uses the latest 128 recommendations with an ID and selected model in the selected session or across sessions. Event filters and pagination do not change that window. Only the latest accepted or rework verdict with unambiguous execution and completion evidence contributes to the judged count. The panel shows judged coverage, the sum of verdict weights and the raw acceptance interval. With no judgments, acceptance and its interval are unknown. **All owner verdicts by task** includes unverified feedback.

Each verdict contributes `2^(-ageDays / halfLifeDays)`. Invalid and future timestamps contribute zero weight. The panel uses the configured half-life. The offline health report uses a fixed 30 days and records its evaluation time in milliseconds. Weights can change between runs.

Read `byTask.<task>.readiness` for replayable tasks. The initial diagnostic thresholds require a known task, zero replay mismatches, judgments for both strategies among changed winners, at least 80% change coverage and at least 20 units of weight per strategy among those changes. The lower raw Wilson 95% bound with health must exceed the upper bound without health. Passing yields `manualReview`. Otherwise `keepShadow` includes reasons. Neither result changes live routing.

### Execution, feedback and replay

| Field or event | Source and meaning |
| --- | --- |
| Requested | Configured target or caller's strict endpoint. |
| Recommended | Route actually returned by the selector. The comparison stores its own mode and proposed endpoint. |
| Child configuration | A linked child's own `subagent/descriptor` event reports the provider/model configured at start. |
| Executed | A linked `assistant/message` reports `message.source.provider` and `message.source.model`. The pair is unknown when the source is missing. A provider can operate an upstream gateway. |
| Verdict | The owner records Accepted or Needs rework in Desktop. An updated verdict supersedes the previous one for that recommendation. |

The conversation tab allows one pending verdict per recommendation in that view. A successful POST refreshes the state. A transient write failure offers **Retry** with the same recommendation ID and verdict. A 401 or 403 from either state or feedback clears the view and cancels outstanding requests. Retry after denial reads state again without resubmitting feedback. Cancelling a request cannot undo a verdict already persisted by the server. Changing event filters or pages closes the detail drawer and hides the previous query while loading.

Child linkage requires the persisted recommendation marker and matching parent. A missing or mismatched marker record on a tagged child restricts it to declared local endpoints. Repeated execution events deduplicate by child session, version and event sequence. Learning, rework escalation and health replay share the [same evidence check](../../dsh-model-routing/routing-store.js). Before the latest verdict, executions must identify one child session, session version, source endpoint and revision. The most recent turn record must follow the last execution in database order and report completion for that child and version. When the execution carries a turn number, it must match. Multiple calls to one endpoint in that child contribute one owner sample. Legacy records without a version on either side can still match. Older executions without turn numbers cannot prove turn identity. No migration or backfill is required. Mixed endpoints, missing sources and provider failures supply no quality verdict.

The estimator examines recent feedback (up to 256 latest verdict events) and up to 32 recent operational events per eligible endpoint. An observation of age *d* days receives weight `0.5^(d / halfLifeDays)`. Once the configured minimum count is available, five prior observations at static quality are combined with time-weighted accepted/rework evidence. The Desktop V2 ranking shows revision, raw count and the sum of age weights alongside coverage and component scores. A fresh sample plus one exactly one half-life old displays 2 raw samples and 1.50 weighted samples. Older decisions without the weighted total show a dash. The learning gate still uses raw count. The feedback panel groups eligible verdicts by reported endpoint, revision and task. Check the denominator before changing a policy.

Replay runs offline against saved eligibility, profile, scoring inputs, timestamp and historical facts. New records carry `schemaVersion: 2` and a complete replay input (the full base-eligible pool, the normalized task binding, profile, facts, settings and timestamp) that the `recorded`/`learn`/`static` variants all feed through the same pure V2 selector. Records without `schemaVersion` keep the legacy single-pin `rank` path and are not re-interpreted by guessing at fields. A changed suggestion is a policy difference. Only execution and independent feedback can establish better output quality.

From the repository root, set `ROUTING_REVIEW_DB` to a disposable, consistent snapshot of the routing database.

```sh
npm --prefix dsh-model-routing run replay -- "$ROUTING_REVIEW_DB" recorded
npm --prefix dsh-model-routing run replay -- "$ROUTING_REVIEW_DB" learn
```

Agent V2 shadow comparisons also persist a separate `agentReplay` object with `schemaVersion: 3` beside the native `schemaVersion: 2` (or legacy unversioned) replay. SchemaVersion 1/2 and unversioned native replay paths are unchanged; `agentReplay` stores only pure candidates, request fields, task profile, facts, settings and timestamp, never summary text or raw prompts.

### External agent routing and execution

Native DSH (`id: dsh`, `runtime: native`) uses the existing `routes` and native `subagent` tool. External Codex and Kimi Code entries select a Host-native delegation tool and provider, never an LLM endpoint. Four distinct interfaces cooperate without sharing databases or collapsing into one service:

| Interface | Owner | Role |
| --- | --- | --- |
| `agentProviders` | Agent Provider (`dsh-agent-provider`) | Supplies advisory Host-native discovery (`list`, `discover`) for exact configured IDs. Agent Provider exposes no `agentExecution` service; execution belongs to the returned Host-native tools. Routing never executes an external run itself. |
| `agentContinuation` | Agent Provider trusted programmatic composition | Optional Kimi-only `discover`/`start`/`resume` surface. Requires `adapterOptions.continuation: true` and trusted execution/workspace/parent resolvers. Scope-bound ACP resume/load does not change the one-shot Host tools or register a model-facing continuation tool. |
| `agentGraph` | Agent Provider trusted programmatic composition | Optional bounded DAG execution through `agentContinuation`. Each graph-capable Kimi entry supplies `authorizeGraph`; unique workspace IDs and disjoint `ownedFiles` are validated before dispatch. Supports per-node/edge/output authorization, deterministic fork/join, byte/item/time/concurrency limits and whole-graph cleanup. No chat entry or scheduler daemon. |
| `subagent_codex` and `subagent_kimi` Host tools | DSH Host (tool rows in Agent Provider `cordis.patch.yml`) | Bound to native providers `codex-native` and `kimi-acp-native` through `@deepseek-ai/dsh-tool-subagent` (`modelSelection` enabled, `modelDiscovery` disabled). The Host and native providers own external process/run lifecycle. |
| `list_available_agents` and `select_subagent_model` | Model Routing | Discovery reporting and Agent/model selection policy. Persists recommendations in Routing SQLite only; for an external selection `route` is `null` and `agentRoute` is non-null. |
| `routingRecommendations` and `agentExecutionEvidence` | Routing and Observability respectively | `routingRecommendations.inspect(recommendationId)` reads Routing's own store. `agentExecutionEvidence` (Observability, config key `agentExecution.enabled`) records `agent-execution` spans in Observability's existing tables. It is independent of Agent Provider's advisory `agentProviders` discovery. |

All external paths are opt-in and default-disabled. No cross-DB reads, foreign writes or second cost ledger exist, and raw prompts, model outputs and raw error text never enter `agentExecutionEvidence`.

#### Enablement and configuration

Three separate switches must align before an external Agent can be selected and its execution observed:

1. **Agent Provider enablement** (`dsh-agent-provider` `agents` map, keys `codex` and `kimi-code`): shipped `cordis.patch.yml` sets `codex` `enabled: true` and `kimi-code` `enabled: false`. While disabled, an entry resolves no native module, mounts no provider, starts no external process, resolves no account/runtime-home/credential material, and `subagent_codex`/`subagent_kimi` remain absent. Ordinary static JSON/YAML with `enabled: true` mounts the package-local native provider (`adapters/codex/` driving pinned `@openai/codex@0.180.0`, `adapters/kimi-code/` driving `kimi acp` through `@agentclientprotocol/sdk` `1.4.0`). Host tools and native providers own the parent Session, caller workspace, managed activation, lifecycle and final response delivery; Agent Provider exposes no general `agentExecution` service. Ordinary `apply` accepts no `execution`, `mountNative`, `trusted` or third-argument composition options. Trusted `createAgentProviderComposition` accepts continuation resolvers only for the separately admitted Kimi `agentContinuation` surface. Codex permission mode is fixed to `never`. Kimi Code permission is fixed to `reject` and requires two distinct absolute isolated `HOME` and `KIMI_CODE_HOME` paths that exactly match explicit owner `homeAuthorization`. Codex uses `nativeConfig.model` as its default and accepts per-call model and turn-effort overrides. Kimi Code uses `adapterOptions.staticModel` or its isolated-home default and does not select a per-call model. Custom provider names require matching native tool and Routing bindings.
2. **Routing `agents[].enabled`**: the shipped Routing patch declares `dsh` and `codex` enabled and `kimi-code` with `enabled: false`. Set an external entry to `enabled: true` only when its Agent Provider entry and Host-native provider/tool bindings are configured. An omitted external `enabled` also defaults to `false`, so external entries must opt in explicitly.
3. **Observability `agentExecution.enabled`**: defaults to `false`. Leave it `false` when execution recording is not wanted; setting `true` provides `agentExecutionEvidence` and attaches the native Host producer. Routing and Agent Provider still run if this is off, with external V2 facts reported unavailable.

Identifier fields in a Routing external Agent entry have three separate meanings:

- `providerId`: Agent Provider adapter ID — the key in `dsh-agent-provider`'s `agents` map (`codex` or `kimi-code`) passed to `agentProviders.discover(providerId)`. It defaults to the agent `id` when omitted; the shipped `kimi-code` entry declares it explicitly for clarity.
- `provider`: native `ctx.subagents` provider name mounted by the adapter (`codex-native` or `kimi-acp-native` in the default tool bindings). It must match the Host tool's `provider` binding, and is passed as the native tool's bound provider, never as an LLM provider.
- `toolName`: the Host-native subagent tool to call (`subagent_codex` or `subagent_kimi`). Never copy `agentRoute.provider` or `agentRoute.model` into an LLM endpoint request.

This Routing YAML demonstrates working `native`/`codex`/`acp` entries, `agentAliases`, `taskAgent`, `scores`/`revision` priors and default-disabled external entries. Replace illustrative model names with configured routes; keep `provider` and `toolName` aligned with Agent Provider and the Host tool bindings.

```yaml
engineVersion: v2-shadow
agents:
  - id: dsh
    runtime: native
    enabled: true
  - id: codex
    runtime: codex
    enabled: false # opt-in: true requires Agent Provider codex enabled and bound
    providerId: codex
    provider: codex-native
    toolName: subagent_codex
    revision: codex-allocation-1
    scores: { coding: 90, reasoning: 86, review: 88, context: 85 }
    # model/defaultModel/models and operations.explicitModel are for adapters that
    # support dynamic models. Codex also accepts per-call effort overrides.
    capabilities:
      tools: true
      contextWindow: 200000
      workspaces: [workspace-a]
      operations: { explicitModel: false, effort: false, resume: false }
  - id: kimi-code
    runtime: acp # generic ACP runtime; discovery must match protocol ACP
    enabled: false # opt-in: true requires Agent Provider kimi-code enabled and bound
    providerId: kimi-code
    provider: kimi-acp-native
    toolName: subagent_kimi
    revision: kimi-allocation-1
    scores: { coding: 86, planning: 91, reasoning: 89, review: 87 }
    capabilities:
      tools: true
      contextWindow: 262144
      workspaces: [workspace-a, workspace-b]
      operations: { explicitModel: false, effort: false, resume: false }
agentAliases:
  code: codex
  kimi: kimi-code
  local-dsh: dsh
taskAgent:
  edit:
    candidates: [code, dsh]
    fallback: eligible
  review:
    candidates: [kimi, local-dsh]
    fallback: none
routes:
  - provider: deepseek-official
    model: deepseek-v4-pro
    tier: frontier
    tools: true
    contextWindow: 1000000
    capabilities: { coding: 92, review: 93, reasoning: 93, context: 87 }
```

Corresponding Agent Provider and Observability opt-in settings (defaults shown first, then the explicit opt-in values) use separate config files in each bundle:

```yaml
# dsh-agent-provider entry (shipped default: codex enabled, kimi-code disabled)
# Ordinary static Host policy: setting enabled: true mounts the package-local
# native provider through the package's standard dependencies and Loader composition.
agents:
  codex:
    adapter: codex
    enabled: true
    nativeConfig:
      providerName: codex-native
      permissionMode: never
      model: null
    adapterOptions:
      inferenceLocation: remote
  kimi-code:
    adapter: kimi-code
    enabled: false
    adapterOptions:
      nativeProviderName: kimi-acp-native
      command: kimi
      inferenceLocation: remote
      env:
        HOME: /authorized/isolated/home
        KIMI_CODE_HOME: /authorized/isolated/kimi-code
      homeAuthorization:
        decision: allow
        owner: trusted-subject-id
        HOME: /authorized/isolated/home
        KIMI_CODE_HOME: /authorized/isolated/kimi-code
```

Descriptors returned by `agentProviders.list()`/`discover()` carry `executionMode: 'host'` and the legacy `execution` readiness field, which stays `requires-adapter-authorization` for every enabled entry (`disabled` for disabled ones). For enabled entries that readiness label means the official native provider and Host tool binding are available for advisory selection; it does not expose an `agentExecution` service.

```yaml
# Opt-in enablement summary across the three bundles' own config entries:
# 1. Agent Provider (dsh-agent-provider): set agents.codex.enabled and/or agents["kimi-code"].enabled true.
# 2. Routing (dsh-model-routing): set agents[].enabled: true for the matching codex / kimi-code entries.
# 3. Observability (dsh-observability), optional execution evidence:
agentExecution:
  enabled: true # default is false; false leaves service and native producer absent
```

Agent `scores` accept only `coding`, `tools`, `debugging`, `reasoning`, `planning`, `context`, `instructions`, `design`, `review`, `research` and `writing` with values 0–100, and `revision` defaults to `default` (native `dsh` rejects `scores`/`revision` — native scores live on `routes`). `scores` are policy priors, not benchmark measurements and not execution capabilities. Change `revision` when the adapter or served runtime changes materially; history keys separate Agent runtime/model/revision/task from native provider/model history.

#### Discovery and selector rules

`list_available_agents` takes no arguments. It returns `{ agents: [...] }` with canonical `id`, normalized `aliases`, `enabled`, `runtime`, `providerId`/`provider`/`toolName`, `staticModel`, `discovery` state, discovered `capabilities`, `configuredCapabilities` and explicit `limitations` (for example `one-shot`, `explicit-model-unsupported`, `effort-unsupported`, `resume-unsupported`). When only external agents are configured, `dsh` is still prepended implicitly unless native `dsh` is listed. A missing Agent Provider service leaves native DSH available and reports enabled external agents as unavailable/unknown; discovery never registers or authorizes an agent.

`select_subagent_model` keeps its required arguments (`task`, `summary`, `tokens`, `tools`, `images`, `localOnly`). Agent fields are accepted when `agents`, `agentAliases` or `taskAgent` is configured:

- **Identity and normalization:** canonical Agent IDs and `agentAliases` keys match after trimming, collapsing whitespace and folding case. Duplicate normalized aliases, aliases colliding with an agent ID, unknown alias targets, duplicate canonical IDs and duplicate external `providerId`s are rejected at config load. Malformed (non-string or empty) `strictAgent`/`preferredAgent` throws a tool error; a well-formed unknown `strictAgent` returns no selection with reason `unknown-agent`.
- **`strictAgent`:** mutually exclusive with `preferredAgent`. Exact-or-null: only that agent is considered. If its model, capability, effort, workspace, locality, authorization or availability checks fail, both `route` and `agentRoute` are `null` and no other agent or tier substitutes. For native `dsh`, model resolution still uses the ordinary route/V1/V2 path with `strictModel` semantics preserved.
- **`preferredAgent`:** soft Agent preference. When selected, `preferredAgentStatus` is `applied` (`fallbackUsed: false`). A preferred target that is only disabled, unavailable or otherwise ordinarily ineligible falls back to the remaining Agent/task policy with `preferredAgentStatus: fallback` (or `unresolved` for an unknown ID/alias) and `fallbackUsed: true`. A preferred target **denied** by configured `authorized: false` / Host execution authorization or by terminal `submit`/`finalResult` `denied` capability status stops with `reason: "unauthorized"` (or `"operation-denied"`), `preferredAgentStatus: "denied"` and `fallbackUsed: false` — no fallback is permitted on denial.
- **`taskAgent`:** per-task ordered candidate binding `{ candidates: [...], fallback: eligible|none }`. Candidates may be canonical IDs or aliases and are normalized to canonical agents without duplicates. An earlier satisfied `preferredAgent` selection wins; an unresolved/falling-back `preferredAgent` (not denied) lets `taskAgent` run. `taskAgent` walks `candidates` in order:
  - An ordinary miss (disabled, unavailable, capability/model/effort/workspace/locality mismatch) continues to the next candidate.
  - A denied candidate (`unauthorized` or `operation-denied`) **terminates selection immediately** without trying later candidates or the eligible pool.
  - When every candidate misses ordinarily, `fallback: eligible` selects the first remaining eligible agent outside the bound candidates (`fallbackUsed: true`, `reason: "eligible-agent"`), while `fallback: none` stops with `route: null` and `agentRoute: null`.
  - The selector's decision summary reports `binding.source: "task-agent"`, candidate list and configured `fallback`; `fallback` is never reported as an `actualStrategy` or reason of its own.
- **`strictModel` / `preferredModel` on Agents:** `strictModel` and `preferredModel` remain mutually exclusive. Agent and model constraints are evaluated together before model scoring. For external candidates, an explicit model is supported only when discovery/config declares `operations.explicitModel` as supported (`true`) and, for a non-default model, the model is in `models`. Matching the fixed `model` or `defaultModel` stays static (`modelSource: fixed` or `default`). A `strictModel` requesting a different model on a fixed-only runtime rejects with `strict-model` (or `explicit-model-unsupported` / `explicit-model-unknown`), and a `strictModel` outside a supported `models` allowlist rejects with `model-unauthorized`. An unsupportable or unlisted `preferredModel` is soft: it keeps the ordinary static/default candidate eligible rather than rejecting the Agent. A non-string explicit model target reports `model-endpoint-unsupported` (or an invalid object is a tool error). Unknown dynamic-model support is `explicit-model-unknown`, distinct from `explicit-model-unsupported`. Descriptor `staticModel` attestation must match a declared fixed/default model: an undeclared non-null `staticModel` is treated as `fixed` evidence, while `staticModel: null` against a declared model returns `static-model-unverified` and conflicting identities return `static-model-mismatch`. Static or default identity is never reported or learned as the actual executed model. On native `dsh`, strict/preferred model eligibility is resolved once through the existing `resolvePool` path rather than requiring duplicate tool/image/effort metadata in Routing config.
- **`reasoningEffort`:** requires explicitly supported effort. Unknown effort support (`operations.effort` omitted or `null` from discovery) rejects with `effort-unknown`; explicit `false` or an effort list not containing the value rejects with `effort-unsupported`. Effort lists are bounded to 32 values and intersected with discovery; `true` is a wildcard input and `false` always wins.
- **`workspace` and locality:** `workspace` can only narrow selection to an already authorized workspace ID present in `capabilities.workspaces`. Configured `workspaces` is the support and authorization ceiling and discovery can only shrink it (never widen it). Missing configured workspaces reject with `workspace-unsupported`; a value outside the intersection rejects with `workspace-not-authorized`. `workspace` does not pass a filesystem path to an external CLI — in Host mode actual directory binding and path authorization belong to the Host tool, the initiating parent Session's caller workspace and the official native provider. `localOnly` checks `inferenceLocation` (where model inference runs), independently of `executionLocation` (where the CLI process runs). Conflicting configured and discovered `inferenceLocation` values become unknown and fail `localOnly`; a local CLI with remote model inference is not local inference. Authorization and discovery identity are rechecked after asynchronous lookups and again before returning a selection.
- **Operation availability:** external candidates require `submit` and `finalResult` `supported` and real `content.text === true` before becoming available. Denied `submit`/`finalResult` is terminal `operation-denied` for strict, preferred and the current `taskAgent` candidate (with `fallbackUsed: false` on preferred denial), while unsupported/unknown operations or `text: false` are ordinary unavailable outcomes. Tool execution for Routing's `tools: true` requirement comes from Routing `agents[].capabilities.tools` and is not inferred from text input.

#### V1, V2-shadow and V2-active compatibility

| Engine | Returned selection | External V2 scoring and `agentShadow` |
| --- | --- | --- |
| `v1` | Agent preselection (`strictAgent`/`preferredAgent`/`taskAgent` or first eligible Agent) followed by native route eligibility/V1/Jev for native selections; external baseline returns `route: null` and non-null `agentRoute` when selected. | Not run. V1 does not read `agentExecutionEvidence` or Agent `scores`; `agentShadow` is `null`/omitted. |
| `v2-shadow` | Baseline selection (V1 Agent/model path for unbound requests, or explicit external Agent baseline). | Records `agentShadow` and schemaVersion 3 `agentReplay` comparing eligible external Agent/model candidates alongside native candidates. Never changes the returned `route` or `agentRoute`. |
| `v2-active` (native tasks in `activeTasks`) | **Unbound external requests keep their native V1/V2 result** (`agentRoute: null`, native `route` or null). **Explicit external `strictAgent`, `preferredAgent` or `taskAgent` baselines remain operative** and are returned as `agentRoute`. | **Always shadow.** `agentShadow.proposal` is never promoted into `route` or `agentRoute`, even in `v2-active`. Native model V2 `activeTasks` behavior for native selections is unchanged. |

Additional Agent V2 scoring rules:

- External candidates reuse the existing V2 `scorePool`/`selectV2` scoring path, with `scores`/`revision` priors and per-candidate history keyed by Agent identity, model, revision and task. Native provider/model history remains separate; older native records belong only to native DSH.
- Execution facts come only from optional, bounded `agentExecutionEvidence.inspect` reads (parent `sessionId` plus known recommendation IDs, `limit: 100`), joined with Routing's own owner verdicts by `recommendationId`. Accepted/rework **quality** samples require a real terminal `completed` row with `executionObserved: true`, matching `recommendedAgent`/`recommendedModel`, matching actual agent/runtime and **known `actualModel` equal to the candidate model**. `selectedModel` or static `model` never substitutes for unknown `actualModel`. Recent failures, latency and reliability from matched terminal runs feed the existing V2 operational components. External evidence keys use an unambiguous JSON tuple of Agent ID, runtime and model. Resume/context-reuse credit applies only when `resume` is explicitly supported, the completed execution and review belong to the current Session, and the prior and candidate revisions match. Because the current native producer always records `actualModel: null`, current native-observed external runs do not yet produce quality feedback samples.
- External or subscription candidates have unknown `costUsd` (`null`) and unknown cost coverage. When non-token or unknown-cost candidates are compared with token-priced routes, the Agent shadow excludes the cost dimension and renormalizes quality, latency, reliability and preference, reporting `costComparable: false` and `costEvidence`. This does not alter legacy native unknown-cost behavior.
- Missing, malformed or timed-out evidence leaves facts unknown (`evidence` status in `agentShadow.evidence`) or yields `agentShadow: { mode: 'shadow', error: 'evaluation-unavailable' }`; it never turns into an active external fallback. Cancellation signals and final authorization checks still apply before persistence and return.

#### One-shot limits, native producer fields and unverified live execution

Host-native external runs are **one-shot**: text task in and final text completion out, with no follow-up messages, no per-call dynamic model selection, no per-call reasoning effort override, and no authorized session resume (`resume` unsupported). They report no structured event stream, usage or cost facts, and Agent Provider exposes no general `agentExecution` service. AGENT-05 separately provides optional trusted programmatic Kimi continuation: `agentContinuation.start()` returns a scope-bound `externalSession` after a completed initial run; `agentContinuation.resume()` requires the exact prior run and session result, fresh request identity and current authorization. ACP `session/resume` is the default; `session/load` is optional and its replayed history is excluded from current output. Codex resume and arbitrary session-ID resume remain unsupported. This service is absent from ordinary static composition and is not a model-facing tool. AGENT-07 adds `agentGraph.run(spec, signal)` only when a continuation-enabled entry also supplies trusted `authorizeGraph`. Graph nodes carry full continuation requests and disjoint file/workspace ownership; dispatch, edge, start and final output are independently authorized. Results join in declaration order after successful upstream cleanup. A declared optional resume skips only on `unsupported`; denial and all other failures drain the graph without a partial result array. No model-facing Graph command, central scheduler, shared writable worktree or automatic Memory write is added.

When Observability `agentExecution.enabled: true`, its native Host producer listens to `subagent/catalog`, `subagent/start` and `subagent/end` (only `info.local === false` runs and own-sequence `mode: 'external'` catalog events). It writes into Observability's existing SQLite tables and never creates a database or schema migration:

| Field | Value produced by the current native Host producer |
| --- | --- |
| `runId` / `nativeRunId` | Host `info.runId` / Host external child id `info.id` (Host parent-namespace identity, not an external session ID). |
| `externalSessionId` | Always `null` — `info.id` is not a verified external resumable session. |
| `selectedModel` | `agentProviders` descriptor `staticModel` (configured static model), or `null`. Selected/static model is **not** the actual model. |
| `actualModel` | Always `null` — native `subagent/start` and `subagent/end` do not report the executed model. |
| `usage` / `cost` | `null` — native start/end carry no external usage or billing facts, and parent model tokens/costs are never copied or double-counted. |
| `status`, `stopReason`, `errorCategory`, `cleanup` | `completed` → `completed`/`completed`/`null`/`quiescent`; `aborted` or `cancelled` → `cancelled`/`cancelled`/`cancelled`/`unknown`; `refusal` → `failed`/`refusal`/`refusal`/`unknown`; other or missing → `failed`/`error`/`unknown`/`unknown`. |
| `startedMs` / `endedMs` / `latencyMs` | Host start/end receipt timestamps (`null` when unknown or inverted); external event timestamps are not backfilled. |

First terminal status wins and is never overwritten by a late conflicting terminal or `running` record; repeated deliveries deduplicate by stable event ID inside SQLite. Raw `lastAssistantMessage`, output text, prompt text, raw error/diagnostic strings and filesystem paths are never stored. External `agent-execution` spans are excluded from legacy timelines, model health, overview token/cost summaries, `usage_summary` and workflow cost reports, so they neither consume native page slots nor double-count costs.

**Live execution boundary:** delivered probes and package tests verified Codex `0.153.4` and Kimi CLI `2.10.1` against loopback synthetic model endpoints, synthetic credentials, temporary isolated homes and disposable worktrees. Real account login, subscription quota, paid endpoints and live billing remain **unverified**. Live-profile rollout and production routing changes are outside current acceptance and require separate owner opt-in.

#### Practical invocation prompts

Every external dispatch follows the same Host boundary: call `select_subagent_model`, stop if both `route` and `agentRoute` are null or on Host rejection, and for a non-null `agentRoute` call the returned `toolName` (`subagent_codex` or `subagent_kimi`). Start the tool `description` with the exact `descriptionPrefix` (`[route-<uuid>]`), one space and a short 3–5 word label; put the complete self-contained task context in `prompt` because external calls are one-shot and cannot resume. Keep their native `provider` bound in configuration. Pass `model` only when Routing returns an explicitly supported external-agent model for dispatch.

When at least one external Agent is enabled, Agent Provider registers `systemPrompt` guidance named `agent-provider:prompt-handoff` and removes it on unload. When structure helps, place these fields directly in `prompt` in order: `work_id`, `role`, `objective`, `allowed_files`, `relevant_references`, `current_state`, `verified_evidence`, `constraints`, `acceptance`, `next_action`, `output_contract`. Include only task-needed values and accessible evidence references. Ordinary prompts remain unchanged when no handoff is needed. Keep Routing's exact `descriptionPrefix` in `description` (followed by one space and a short label), never in the handoff or other routing parameters. Cite task-relevant paths under the existing caller `cwd` instead of serializing project trees or full parent history. Do not assume shared parent history or continuation; adapters forward `prompt` verbatim and external calls remain one-shot under the same parent Session, which receives final completion. `allowed_files` bounds scope rather than granting permission. The guidance adds no tool arguments, performs no automatic Session, Context, Memory or filesystem reads, and neither enables a disabled Agent nor overrides Host or adapter authorization.

```text
work_id
role
objective
allowed_files
relevant_references
current_state
verified_evidence
constraints
acceptance
next_action
output_contract
```

1. **DSH → Codex coding:**
   > Implement the scoped checkpoint-conflict fix in this repository. Delegate to Codex via `select_subagent_model` with `task: "edit"`, `editScope: "complex"`, `tools: true`, a realistic combined `tokens` budget, and `strictAgent: "codex"` (or rely on the configured `taskAgent.edit` binding). Only if it returns a non-null `agentRoute` with `agentRoute.toolName === "subagent_codex"` and `agentRoute.provider === "codex-native"`, call `subagent_codex` with `description` starting with the exact returned `descriptionPrefix` and a complete `prompt` naming the files, constraints and tests to run. Do not substitute another agent on null or denial. For the default model, omit model and effort overrides; for a specific Codex model, request an allowlisted `strictModel` during selection and use the returned model for dispatch.

   ```json
   {
     "workId": "agent-codex-edit-1",
     "task": "edit",
     "editScope": "complex",
     "summary": "Implement checkpoint conflict validation in scoped storage",
     "tokens": 60000,
     "tools": true,
     "images": false,
     "localOnly": false,
     "strictAgent": "codex"
   }
   ```

2. **DSH → Kimi Code planning or review:**
   > Prepare a self-contained architecture review brief with file paths and acceptance criteria. Call `select_subagent_model` with `task: "review"`, `tools: true`, and `preferredAgent: "kimi"` (the configured alias for `kimi-code`) without a `strictModel` model override. If `agentRoute` is non-null, call its returned `toolName` (`subagent_kimi`) with `description` prefixed by `descriptionPrefix` and the full brief in `prompt`. Kimi external calls are one-shot with no follow-up or resume, so include all evidence needed in the single prompt. If a fallback Agent is returned instead of Kimi, report that fallback explicitly.

3. **Strict Agent selection (no substitution):**
   > Use Codex and only Codex for this debugging task. Call `select_subagent_model` with `task: "debug"` (on a V2 engine, or an allowed V1 task such as `edit`), `strictAgent: "codex"` and `localOnly: false`. Dispatch only when `agentRoute.agentId === "codex"`. If selection returns null with `unknown-agent`, `agent-disabled`, `unauthorized`, `agent-unavailable` or any other reason — or if the Host rejects `subagent_codex` — stop and report the reason. Never replace a denied or unavailable strict Agent with native DSH or Kimi.

4. **Preferred Agent with ordinary fallback (but never past denial):**
   > Prefer Kimi for this research summary, but allow an eligible authorized fallback if Kimi is disabled or unavailable. Call `select_subagent_model` with `task: "research"`, `preferredAgent: "kimi-code"` and the real budget/capability requirements. Check `preferredAgentStatus` and `fallbackUsed` before dispatching: `applied` means Kimi was chosen, `fallback` or `unresolved` means the returned eligible Agent may be used if acceptable, and `denied` (with `reason: "unauthorized"` or `"operation-denied"` and null selection) must stop without dispatching any other Agent.

5. **Fresh independent review:**
   > Obtain an independent fresh-eyes review of the changes in worktree B, separate from the writer. Use a fresh one-shot Codex run (`strictAgent: "codex"`, `task: "review"`) or a fresh Kimi run as configured; do not ask the writer to review its own session and do not attempt `resume` or follow-up messages. Give the reviewer `prompt` only the diff/commit range, relevant files, spec and verification commands — not the writer's conclusions — and ask for concrete P0/P1 findings with file and line references. Correlate the result with the new `recommendationId`, never with the writer's recommendation ID.

6. **Parallel separate worktrees:**
   > Run two independent coding tasks concurrently in two separate, non-overlapping Git worktrees (`/abs/worktrees/task-a` and `/abs/worktrees/task-b`) so neither writes the other's files. Select separately for each task with distinct `workId` values (for example `task-a-fix` and `task-b-test`) and explicit `strictAgent` or the configured `taskAgent`. Pass a `workspace` selector argument only if that exact workspace ID is already declared in the Agent's configured `capabilities.workspaces` (for example `"workspace-a"`); `workspace` narrows authorized workspace IDs and never authorizes a raw path by itself. Keep concurrency bounded (two runs), launch each through its returned `toolName` with its own `descriptionPrefix`, track each `recommendationId` and terminal notice separately, and wait for quiescent completion before cleaning up either worktree.

7. **Inspecting recommendation and execution evidence:**
   > Inspect selection first, then execution evidence separately. Read `GET /model-routing/state` as the authenticated owner to find the `delegation-recommendation` by `recommendationId` (check `route`, `agentRoute`, `selectedAgent`, `selectedModel`, `requestMode`/`agentRequestMode` and any advisory `agentShadow`). Then, in an authorized in-process Host context, call `agentExecutionEvidence.inspect({ recommendationId: "<id>", limit: 50 })` (or filter by `{ runId }` or `{ sessionId }`) on Observability's service. Report `executionObserved`, `status`, `latencyMs`, `cleanup`, `reviewOutcome` and the explicit null fields. Do not treat a recommendation row, `agentShadow.proposal` or `selectedModel` as proof that an external run executed or which model actually ran. To attach an owner quality verdict, submit it through Routing's authenticated `POST /model-routing/outcome` route rather than writing Observability records directly.

#### Recommendation correlation and review flow

1. **Selection and prefix:** when a non-null `route` or `agentRoute` is selected, Routing persists `delegation-recommendation` in its own SQLite store with `recommendationId` and returns `descriptionPrefix: "[route-<recommendationId>]"`. Both a strict null and a selection without an ID have no execution correlation marker.
2. **Catalog and lifecycle correlation:** the lead prepends `descriptionPrefix` to the native tool's `description`. For external runs, `subagent/catalog` events (`mode: 'external'`, `session.isOwnSeq(seq) === true`) carry that tag in `label`. The Observability native producer extracts only `recommendationId` and `parentSessionId`, discards `label` immediately, and keeps at most 512 entries in a FIFO in-memory map (`childId` → correlation). Missing or untagged catalog labels still record execution evidence with `recommendationId: null`. `subagent/start` and `subagent/end` (`info.local === false`) merge by `runId` into one `kind = 'agent-execution'` span per run, stored as a standalone root session row (never merged into the parent DSH session's turn/model/tool tree). Parent DSH `sessionId` and `recommendationId` are metadata fields only.
3. **Routing lookup without cross-DB reads:** Routing optionally exposes `routingRecommendations`. `routingRecommendations.inspect(recommendationId)` validates a safe identifier and reads only Routing's own store for the latest valid `delegation-recommendation`, resolving `{ recommendationId, requestedAgent, requestedModel, recommendedAgent, recommendedModel }` (recommended fields from `agentRoute` or explicit selected fields, never actual execution). Invalid IDs, unknown or malformed candidates, closed storage or failure/timeout resolve `null`. Raw `task`, `summary`, raw `route` and private payload fields are never returned. Observability calls it only for non-null `recommendationId`s with a 1-second lookup cap and reads only those four requested/recommended fields; if missing, throwing or malformed, recording still proceeds with null recommendation fields (falling back to the validated native `provider` name for `actualAgent` when no descriptor matches).
4. **Owner review without claiming execution:** the authenticated owner posts a verdict to `POST /model-routing/outcome`:

   ```json
   {
     "recommendationId": "00000000-0000-4000-8000-000000000000",
     "verdict": "accepted"
   }
   ```

   `verdict` must be `"accepted"` or `"rework"`. Routing first persists `delegation-outcome` in its own database, then — if an optional `agentExecutionEvidence` service with `.review` is present — calls `review({ recommendationId, outcome: verdict })` with a bounded 200 ms wait and a cleared timer. A missing, throwing, rejecting or timed-out service never changes the persisted verdict or the HTTP 200 `{ ok: true, recommendationId, verdict }` response, and Routing never creates execution records itself. `review` updates only spans with `executionObserved === true`: recommendation-only rows (`status: 'unknown'`, `executionObserved: false`) and unknown `recommendationId`s are never modified and never gain execution facts. A repeated identical verdict is a no-op (`updated: 0`); a changed verdict writes a fresh `review:<uuid>` event ID on each observed run's serial chain, preserving status, timestamps, identity, usage/cost and unknown `reworkCount` (`null`, never fabricated to `0`).

   Consequently, a persisted `verdict` or `reviewOutcome` expresses owner judgment linked by ID, not proof by itself that an external process ran or which model ran. Check `executionObserved` and `status` for observed lifecycle evidence, and remember that external V2 quality learning additionally requires a non-null matching `actualModel`.

5. **Rollback and opt-out:**
   - Set Observability `agentExecution.enabled: false` (or remove the key) and reload: the service and native producer listeners are removed on unload; previously stored `agent-execution` rows stay inert in storage and remain excluded from native timeline/health/cost views.
   - Set Routing external `agents[].enabled: false` (and/or Agent Provider `agents.<key>.enabled: false`) and reload to disable external selection/dispatch for new work without affecting native DSH model routing or already persisted historical rows. Disabling an Agent Provider entry removes its native providers and Host tools on cleanup without disturbing an unrelated provider.

### Model routing trace push

At the end of the selector decision path, after the recommendation event has
been persisted, the plugin publishes one `routing.decided` envelope to the
optional `workflowTrace` service (`index.js`: `publishRoutingDecision`). The
envelope carries `source: 'routing'`, `spanKind: 'routing.decision'`, and only
the whitelisted attributes `decisionId`, `recommendationId`, `requestedModel`,
`recommendedModel`, `mode`, and `reasonCode`, each mapped from a structured
field. Raw persisted records are never forwarded: `task` and `summary` text stay
out of the envelope. `traceId` and `spanId` are empty because ingesting
observability resolves them from `sessionId`; without a session ID the push is
skipped. The call is `ctx.get('workflowTrace')?.ingest(envelope)` inside
`try`/`catch`, so a missing, failing, or rejecting service is silent and
routing is unaffected. See [trace contract §5/§7](../trace-contract.md).

### Streams, SQLite and recovery

Delegation scoring is independent of the host's main conversation model. Auxiliary routing still handles text-only session titles, compaction and timeline reports when enabled. Eligibility exhaustion yields a terminal routing error. A 429 or 5xx before the first emitted chunk can try the next eligible endpoint. A forwarded chunk or cancellation ends retry eligibility. Image-bearing auxiliary requests follow the original stream and the linked child's locality check. Stream shadow observations record tier proposals separately.

The SQLite file defaults to `~/.dsh/dsh-model-routing/routing.sqlite3`. Writes use WAL mode. A previous default database can be copied through a consistent SQLite snapshot and legacy JSONL is imported idempotently in batches. V2 adds an endpoint-history index and optional fields in existing event payloads. No table rewrite or separate database is required. Back up using SQLite's backup facility when the database is live. Old rows have no V2 comparison.

The existing recommendation summary is limited to 120 characters. Replay snapshots contain normalized route metadata, declared project/role, scoring policy and derived historical facts. Raw conversation messages, classifier responses and API keys are excluded. The owner-only state endpoint returns paged events and session-scoped projections. Large replay inputs stay in SQLite.

### Model routing verification

Run `npm test` from the plugin directory. Tests exercise V1 compatibility, shadow isolation, both authorization paths, pins and hard constraints, semantic failure and privacy, revision-scoped learning, rework, duplicate/mixed/missing execution, replay and rollback. The host fixture uses a temporary SQLite database and mock model adapters.

Run `node benchmark.js` for a local 20-candidate benchmark. It warms up the registered selector for 50 calls and times 1,000 decisions, including metadata lookup against a mock adapter and writes to a temporary SQLite database. It also reports pure scoring time and isolated insertion of representative event payloads into another temporary database. These measurements exclude model generation, provider network latency and Desktop rendering.

For [API acceptance](../roadmap.md#current-work-and-prerequisites), use synthetic fixtures in V2 shadow. Compare the selector result and native binding with the actual child endpoint and terminal outcome. Inspect Routing execution evidence through the supported owner-scoped interface. The Desktop panel can optionally display the same decision and evidence. Keep representative Chinese and English tasks with independently judged acceptable results to evaluate quality separately from deterministic routing regression tests.

### Task target parsing

String targets split at the first slash. For example, `openrouter-anthropic/anthropic/claude-sonnet-5.5` resolves to provider `openrouter-anthropic` and model `anthropic/claude-sonnet-5.5`. Object targets with separate `provider` and `model` strings are also accepted. Both fields must be nonempty strings without surrounding whitespace. The design task is registered in V1 and V2, including the selector's task enum and V2 semantic classification choices.

### Workflow advice

Pass a stable `workId` to `select_subagent_model` for reuse checks. The optional `advice` field leaves the returned route and policy unchanged. See [Workflow governance](#workflow-governance) for usage, limits and recovery.

## Observability

Related architecture guide · [Component boundaries](architecture.md#component-boundaries)

Use **Overview** for totals, **Sessions** to investigate a conversation and **Traces** to follow a single root turn across plugins. A long conversation can contain many traces. Session and trace data have independent capture paths and retention limits.

### Investigate a run

1. In Overview, choose a time range and inspect model attempts, latency, retry activity, token coverage and costs. Check writer status for drops before drawing conclusions from missing events.
2. In Sessions, select the lead and clear model and format filters. The first page includes [workflow totals](#inspect-a-run) across retained dates for the lead and its direct children. This uses the same timeline request. The date range on the surrounding view does not restrict these totals.
3. Compare selection calls, valid recommendations, dispatch requests, child sessions and reported model executions. Inspect a child row for the actual model and retries. A recommendation alone cannot establish execution. See [Routing evidence](#execution-feedback-and-replay).
4. In Traces, select the root turn and expand its task groups. Inspect routing, model, tool and memory spans in order. A missing optional plugin or dropped event can leave a partial tree. Use the [Trace contract](../trace-contract.md) for correlation, statuses, payload limits and pagination.

The trace list refreshes every 10 seconds while running or every 8 seconds for terminal results. Loading additional pages pauses list refresh. Only running details poll automatically. Distinguish the loaded row count from the full result set. The overview cost for a time window can include other runs and statuses.

### Read the Reliability card

In **Overview**, compare failed model attempts with recovered and affected steps. **Aborted attempts** counts interruptions and aborted finishes. **Unsettled attempts** counts attempt records with no confirmed outcome. Both contribute to the attempt total under the selected range and model. Neither contributes to failed attempts or establishes recovery. A missing counter displays as a dash. A stream start alone does not create an attempt record.

A step recovers when a later assistant sequence completes after its last failure in the same session version, turn and step. A repeated notification adds no attempt. Recovery alone says nothing about final task acceptance.

Clear the model filter to see tool errors divided by ended calls. Missing ends are separate and may arrive later. The card uses the last span timestamp for the window, as did the [8–15 December follow-up](#weekly-follow-up). The [13 December incident sample](#evidence-and-counting-rules) used the first timestamp. Align the timestamp rule, session versions, and attempt population before comparing rates. See the [classifier](../../dsh-observability/reliability.js) for the current reason labels.

#### Repeated tool errors

Clear the model filter. **Repeated tool errors** counts additional ended errors with the same tool and known reason in one session version and turn within the selected window. Three matching errors contribute two repeats, even across steps. Different children, tools, turns and causes stay separate. Unknown reasons and missing tool names contribute only to overall error totals. A late end can change the count.

The query tracks at most 4,096 distinct groups. A leading ≥ marks a lower bound when additional groups were skipped. The counter cannot establish identical arguments, consecutive retries or eventual recovery. It does not store arguments or trigger retries.

For an active warning, open **Sessions**, select the lead and clear the model and version filters. The [workflow panel](#repeated-failure-warnings) compares arguments in memory. Two matching failures can raise one warning. A later matching success retires it. A change of cause supersedes the earlier warning. Only a matching success for the current group counts as recovery. The Overview count retains the historical errors.

### Tool failures over time

Open **Overview → Reliability → Tool failures over time** with the model filter cleared. The existing overview scan divides the selected range into up to six chronological buckets by the last span timestamp. Each bar shows errors divided by ended tool calls and lists the observed error categories. A bucket with no ended calls has no rate. Pending calls stay separate. The panel sends no additional requests.

Recovery statistics use [repeated failure warnings](#repeated-failure-warnings). A warning starts at the second matching failure. The elapsed time ends at the explicit matching success in the same session version, turn and failure group. Further errors in the group do not reset the clock. Only matched groups contribute to the mean. Each cause shows matched successes over warnings and its own mean. An unmatched group may have been superseded, expired or closed. This count is historical and differs from live warnings.

For example, warnings at 100 ms and 300 ms for different causes followed by a success matching the second at 500 ms give one match out of two warnings and a 200 ms mean. A window starting at 400 ms has no measurable duration. Successes missing a start are counted separately. Older data without the onset marker cannot establish duration. Capture disabled, missing events or truncation can reduce coverage. At most 4,096 groups are tracked per query. Partial results carry a warning. A matched success does not prove retry intent or task acceptance.

### Recover a denied trace view

A 401 or 403 from the run list, run detail, either pagination request or the cost overview clears the Traces view, including cached facts, selection and cost. Polling stops. After owner access returns, choose **Retry** to fetch the list and overview again. Reopen the run explicitly. A transient cost error such as 503 leaves run navigation available and marks a previous same-window sample stale.

The detail panel measures its own width after the first response. Below 672 px, selecting a span replaces the tree. Use **Back to tree** or Escape to return to the span button. If that row disappeared, focus moves to the detail panel. The expand button in the runtime tree operates independently of the span inspector.

### Read the live context estimate

Open **Timeline** for one session and clear the model filter. The owner sees the last measured time, mode, action and estimated input versus input budget. This snapshot follows the live session independently of the historical date range. A version mismatch, inactive session or unavailable Context service yields an unknown estimate. A model filter or an all-session view omits the panel.

| Mode | How to interpret the row |
| --- | --- |
| Observe | The input estimate includes pending messages. The budget already excludes output reserve. |
| Shadow | Candidate count and projected token reduction apply to the inspected subset. A partial flag indicates a bounded scan. No tokens have been removed by this preview. |
| Legacy prune setting | Current Context reports Preview with a read-only explanation. Older plugins may still report actual native changes. |

The panel shows output reserve only when the window minus that reserve matches the input budget. The owner-only timeline request reads a synchronous snapshot. It neither polls an extra endpoint nor stores candidate IDs, prompts or evidence. A rejected or delayed service leaves history available. The V2 trace envelope stays unchanged. Use provider usage for billing and [Context operations](../../dsh-context/README.md) for recovery.

When Context recovery is enabled, Timeline can also show [replacement and read accounting](../../dsh-context/README.md#replacement-and-read-accounting). A partial estimate covers only the measured pairs. Recovery pages accumulate across reads for the live session instance. These local token estimates cannot establish net savings or provider charges.

### Configure capture

The [bundle](../../dsh-observability/cordis.patch.yml) enables session capture, advisory execution monitoring and Workflow Trace. The following settings illustrate the **code defaults** when the plugin is loaded without overrides.

```yaml
enabled: true
databasePath: "~/.dsh/dsh-observability/observability.sqlite3"
retentionDays: 30
execution:
  enabled: true
agentExecution:
  enabled: false
workflowTrace:
  enabled: false
  queueSize: 2048
  batchSize: 64
  flushIntervalMs: 250
  retentionDays: 30
  budgetMiB: 256
  maxEventBytes: 16384
  staleSpanGraceMs: 300000
  exportEnabled: false
```

Use an absolute database path or a path starting with `~/`. Session retention accepts 1–3650 days. The profile comes from the host base URL with a Desktop fallback. Keep `__legacy__` and `~legacy` reserved. Trace export must remain disabled. Reload the plugin after changing the effective configuration.

`agentExecution.enabled` (code default `false`, also off in the shipped bundle) is independent of `execution.enabled` and `workflowTrace.enabled`. Turning it on provides `agentExecutionEvidence` and attaches the native external subagent producer, adding `kind = 'agent-execution'` spans to the existing database without new tables or migrations. It changes no native session, overview or cost aggregation. In-process `agentExecutionEvidence.inspect(query)` requires at least one of `runId`, `recommendationId` or `sessionId`, accepts only those three keys plus `limit` (integer 1–100, default 50), and rejects unknown keys or invalid identifiers. This service interface does not replace HTTP owner authorization: Observability owner routes return 403 without an owner principal. Duplicate source identities deduplicate, conflicting values are marked partial rather than summed twice, and unknown-only usage or cost stays `null` rather than zero. See [external agent routing and execution](#external-agent-routing-and-execution) for fields, correlation and limitations.

With `execution.enabled` on, the lead can call `workflow_status` for aggregate advice even with trace capture off. See [workflow settings](#configure-observability) for warning thresholds, repeat detection and checkpoint guidance. Turning off Workflow Trace removes its ingest service and read routes; it does not delete previously persisted events or restore dropped ones. Re-enabling can expose retained rows subject to retention and storage cleanup. Memory and Routing continue to work independently.

### Usage summary tool

With Observability enabled, the in-process `usage_summary` tool returns read-only aggregate counts over retained workflow-trace events and session-capture model spans for the calling profile. Its only parameter is `days` (integer 1–3650, default 30). The caller cannot choose another profile. An empty trace store, including one with trace capture off, returns zero counts; with no model spans the `usage` aggregate is likewise zeroed with empty `costs`.

The result is `{ available: true, from, to, coverage, memory, routing, context, model, traceCoverage, usage }`. The workflow-trace fields cover events whose `occurred_ms` falls in `[from, to)` and whose schema version is 1 or 2. `coverage` reports event, distinct-session and distinct-trace counts plus the first and last timestamps. The arrays group counts only: Memory completion operation, outcome, mode, scope and fallback; Routing signal classification, mode and reason code; Context selection totals and the integer-token mean; model outcome and failure code; and trace coverage state and reason code. Routing `signal` is `no-eligible-route`, `recommended` or `unknown`; missing Memory operation or outcome values appear as `unknown`. Routing never returns the recommended or requested model values.

`usage` reads the session-capture `spans` table (`kind='model'`) for the canonical session version whose `last_ms` falls in the same half-open `[from, to)` window; it does not depend on workflow-trace capture. `tokens` holds scalar sums of `input`, `output`, `total`, `cacheRead` and `cacheWrite`. `usageKnown` counts model spans with a usage record, and `inputKnown`, `outputKnown`, `totalKnown`, `cacheReadKnown` and `cacheWriteKnown` count how many spans reported each finite field, so missing values are never read as zero. `costKnown` counts spans with a cost record. `costs` maps `"<CURRENCY> <source>"` (for example `USD provider` or `USD estimate`) to the summed amount, keeping provider-reported charges, estimates and distinct currencies separate; it is `{}` when no cost was recorded.

The tool never returns session, trace or event IDs, model names, prompts, memory text, paths or raw span/envelope data. The `usage` object contains only the scalar sums and coverage counts above; it has no model list, profile or session identifier. The tool, including `usage`, is strictly read-only: it performs no writes and changes no HTTP authentication. It is advisory only: counts and cost groups cannot establish task acceptance or billing. A failed query returns `{ available: false, reason: "unavailable" }`. The output mirrors the owner-run [usage aggregate](../../scripts/usage-aggregate.mjs).

### Proposed compression evidence

The current Context owner route and Timeline expose estimates. For the [native engine](architecture.md#native-compression-architecture), separate four observations.

| Claim | Required evidence |
| --- | --- |
| Planned reduction | Same-meter estimate for the selected span and framed checkpoint |
| Committed replacement | Host replacement covers the approved sources and preserves protected nodes |
| Durable replacement | Authoritative persistence evidence and replay verification in acceptance tests |
| Delivered checkpoint | The next matching model request contains the expected projection |

A cancelled or timed-out operation can have an uncertain outcome. Preserve that state until reconciliation. Measure compression latency separately from ordinary steps. Include summary calls, retries, recovery pages and cache charges in matched cost comparisons. Never infer zero from missing usage. The [trace constraints](../trace-contract.md#native-compression-boundary) apply before adding any fields.

### Interpret costs

A provider-reported charge takes precedence. Otherwise the writer looks up the applicable dated `pricing` entry by provider and model. Prices are per million tokens. The estimate uses input, output, cache read and cache write rates. An omitted cache write rate falls back to the input rate. Editing a rate does not reprice previously written spans.

Optional `agent-execution` spans (when `agentExecution.enabled: true`) are excluded from overview, usage, model health and workflow cost calculations. Their `cost` is `null` from the native producer, and no subscription or external-agent charge is inferred from unknown usage. Observability does not maintain a second cost ledger.

Keep currencies and provider charges separate from estimates. The bundle supplies one flat rate for `deepseek-official/deepseek-v4-pro`. A flat rate cannot reflect time-of-day discounts. Missing prices or usage can leave unknown cost. Check coverage before comparing sessions. Auxiliary routing `decisionCost` is separate from model charges.

Workflow and agent totals include recognized routing decision charges in a separate `USD routing-decision` group. Recognition requires the supported `select_subagent_model` source, source `routing-decision`, currency `USD`, a finite amount from 0 through 1,000,000, and a valid `decisionEvent`. Missing `decisionCost` contributes no recognized charge. It can indicate that no auxiliary call was made or that the call's cost was unavailable or not projected to the selection result: Jev can be attempted without returning a cost, and active refinement usage can be recorded separately. The projection cannot distinguish these cases. Missing evidence is neither proof of a known zero charge nor a counted invalid receipt. A provided malformed, unsupported, non-USD or identity-less receipt remains unknown and is never converted or added to another currency.

Decision costs deduplicate by exact `decisionEvent` across the retained workflow projection. Timestamp, amount, recommendation ID and model endpoint are not identities. An identical duplicate within one agent counts once and adds its excluded receipts to `decisionCostDuplicates`. A conflicting amount, evidence with an invalid or unsupported value sharing that identity, or an event owned by more than one agent is ambiguous: its recognized receipts stay out of known USD and add to `decisionCostAmbiguous`; every malformed, unsupported, non-USD or unlinked receipt adds to `decisionCostUnknown`. These counters are per agent and aggregate, and cover only retained spans. The supported producer keeps routing decision costs disjoint from model spans, so no model metadata join is inferred. With a USD limit configured, the existing `costCoverage: partial` signal checks present evidence, not billing completeness: it reports unpriced model costs, non-USD known costs and counted invalid or ambiguous decision evidence, but not missing decision receipts. Excluded duplicates do not by themselves add the signal. A clean signal therefore does not prove all auxiliary costs were zero or fully billed. USD limits compare all known USD sources once, including `USD routing-decision`, while non-USD groups remain separate and unknown usage stays visible. Advice remains aggregate-only and advisory.

### Capture and storage

[Session capture](../../dsh-observability/capture.js) projects host events into sessions, spans, events and links. It tracks retry starts separately from model attempts and completed responses. Tool calls are correlated within their session context. A `tools/result` hook carries no turn, step or sequence of its own. It joins only when retained session-log history contains exactly one call with that call ID, whose session version and tool name match the execution; it then uses that call's recorded turn and step. Reused or unmatched call IDs add no terminal call, including a retained same-ID call from another session version or with another tool name. The per-session history keeps 512 call rows; evicted call IDs stay ambiguous in a lazily allocated, non-persisted retirement filter for the lifetime of the live capture. The filter is a fixed 16 KiB `Uint32Array` (4096 words, 131072 bits) with three deterministic SHA-256 positions per call ID; it is never reset and uses no timers or scans. A known evicted ID always matches. A fresh ID can be a false positive when all three of its bits are already set by other retired IDs; that false positive only drops its auxiliary hook and increments the capture's existing `unknown` counter. Membership is checked only after a unique retained candidate with matching session version and tool name is established, so retained ambiguity and identity, version or name mismatches are still rejected. Fresh unique calls beyond the 512-row window continue to link until the filter is saturated. Reloading the capture or session loses that in-memory history, so this is not a universal reconstruction of historic hook identity. Session `tool/result` events remain the authoritative path: they carry the exact turn, step, call ID and structured code, so dropping an ambiguous or false-positive hook never removes that terminal evidence. A dropped hook can leave auxiliary Memory or routing hook metadata incomplete; missing hook evidence is not proof of a zero or costless outcome. Session `tool/result` evidence and hook failure codes merge idempotently: a generic or missing code cannot replace a recognized one, distinct recognized codes remain unknown, and only fixed allowlisted codes enter storage. The store merges failure codes only for tool spans; model and error failure JSON is not rewritten. Child links depend on parent evidence and routing markers. Memory counts do not expose recalled content.

The writer uses `node:sqlite` in WAL mode. The session queue holds up to 4,096 entries. The trace queue has a separate bound. A crash can lose unflushed events. Database schema version 3 is independent of the trace event version. Back up a consistent SQLite snapshot before migration. Treat identifiers, timing and usage as private metadata even when prompts and tool arguments are absent.

### Owner diagnostics

| GET route | Use |
| --- | --- |
| `/observability/overview` | Inspect time-window metrics, percentiles and coverage |
| `/observability/timeline` | Inspect a session, links and optional workflow report |
| `/observability/status` | Check writer health, drops and retention |
| `/observability/traces` | List root runs when trace capture is enabled |
| `/observability/trace` | Read one trace and page through events |

Use millisecond bounds for `from` and `to`. For the timeline, check `sessionId`, `model`, `version` and `offset` when a row is missing. Pages contain up to 100 entries. Trace detail has a separate event cursor and a 500-span cap. Additional event pages cannot recover spans beyond that cap.

If a tab returns HTTP 404, verify the active bundle, owner access, route registration and optional switches. For an empty successful response, check profile, filters, retention and queue health. Reproduce with a fresh synthetic turn before changing storage.

## Workflow governance

Related architecture guide · [Request and continuity flow](architecture.md#request-and-continuity-flow)

### Inspect a run

Call `workflow_status` with `{}` from the lead session. Check `available`, `truncated` and `limitedHistory` first. Compare workflow `signals` with `lead`, `activeChildren` and `childrenAtRisk`. If `inspectLoops` is true, inspect the repeated calls before retrying. If `pauseDelegation` is true, review the exhausted budget before launching more children. A `checkpoint` suggestion still requires a separate save operation.

Open Observability → Sessions and select the lead session. The first unfiltered page shows a bilingual workflow panel above the timeline. Clear the model and format filters to restore it. The panel covers all retained dates for that session and its direct children. Each child row opens its session. It shares the existing owner-only timeline request. It does not require Workflow Trace.

- Attempts include interrupted model attempts. Completed responses, retry starts, selection calls, valid recommendations, dispatch requests, actual child sessions and messages are separate counts. Messages alone cannot prove agent reuse.
- Total tokens include cached input. The latest and peak input estimates add input, cache reads and cache writes. Unknown usage and unpriced calls remain visible. Costs use the captured model charge or the configured dated price, grouped by currency and source. Recognized routing decision charges add a separate `USD routing-decision` group; USD limits compare all known USD sources once. See [Interpret costs](#interpret-costs) for recognition, deduplication and partial coverage.
- A workflow is bounded to 65 sessions and 20,000 relevant spans. Treat truncated reports as lower bounds. Older captures lack retry and repeat signals. Stale open turns without a recent event for five minutes are marked incomplete. Long silent calls may be undercounted. Peak concurrency uses child turn intervals.
- Three consecutive calls with identical tool names and serialized arguments trigger inspection. The detector excludes waiting and polling tools and arguments over 64 KiB. It resets each turn. The general repeat detector stores a count. Repeats may be legitimate.

#### Repeated failure warnings

Two ordered, non-overlapping calls with the same tool, serialized arguments and known failure category in one session version and turn raise a `failureLoop` inspection signal. Calls can span steps. The workflow panel and `workflow_status` expose two counts.

- `failureWarnings` counts unresolved warning groups in currently open turns. A positive count sets `inspectLoops`. Review the failing operation before continuing. No call is cancelled or retried automatically.
- `matchedSuccesses` counts retained groups followed by an explicit non-error tool result with the same arguments. An unrelated success cannot clear a warning. A change of known cause supersedes the old warning. Ambiguous overlaps or evictions expire the affected group. Closing a turn retires its live warnings. None of these events count as a success.

A matching success establishes that the tool returned without an error. It cannot prove host retry intent, command exit status or completion of the overall task. For writes, verify the actual side effect before considering another attempt. The independent three-call signal can also set `inspectLoops`.

The detector retains up to 128 pending operations and 128 failed signatures per live session in memory. It excludes the same polling tools as the general detector. Missing, ambiguous, out-of-order or evicted evidence can reduce coverage. Local span metadata marks the second failure with `warningStart` and links the group and matching success by sequence. [Overview](#tool-failures-over-time) uses that marker to exclude partial timelines from duration estimates. Neither arguments nor their hashes are written. The trace wire format is unchanged.

### Configure Observability

Set these fields under the Observability plugin configuration. Both USD limits default to null. Change either to a positive number to receive cost warnings.

```yaml
execution:
  enabled: true
  mode: advisory
  workflow:
    maxTokens: 100000000
    maxDurationMinutes: 120
    maxConcurrentAgents: 4
    maxCostUsd: null
  agent:
    maxTokens: 20000000
    maxModelCalls: 200
    maxToolCalls: 300
    maxDurationMinutes: 45
    maxCostUsd: null
  context: { warningTokens: 64000, handoffTokens: 100000 }
  budget: { warningRatio: 0.75, criticalRatio: 0.90 }
```

Warnings start at 75%, critical signals at 90% and limit signals at 100%. Context has its own thresholds. It reads only the calling session and direct children. The agent receives aggregate signals without session IDs, prompts or tool arguments. Check for incomplete coverage before acting. A limit suggests pausing further delegation. The lead remains responsible for decisions. No automatic cancellation, compaction, billing cap or agent replacement is installed.

### Compression and workflow progress

A workflow checkpoint records lead progress across conversations. A [native compression checkpoint](architecture.md#native-compression-architecture) would replace a selected region inside one conversation. Keep their revisions, permissions and recovery paths separate. Neither checkpoint proves task completion.

If a future engine reports an uncertain commit, stop additional compression and reconcile the owning session before retrying. Preserve the work ID and outstanding checks. Never replay an expired plan handle in a resumed conversation. Missing telemetry alone cannot authorize either a retry or a Memory write.

### Resume a task

The Memory tool `workflow_checkpoint` requires a lead session and a resolvable project. Use one stable workflow name per project. Labels must start with an ASCII letter and use at most 48 letters, digits, hyphens or underscores. Use non-sensitive task IDs and test labels. No commands or free-form summaries are needed. The tool creates a compact handoff with the next failed test, pending task or blocker in that order.

Use the following sequence only for a direct user request. Agent-initiated calls must use `trigger=automatic`. Automatic reads respect `autoRecall`, automatic writes respect `autoSave` (off by default) and deletion always needs an explicit request.

Discover available workflows without knowing a slug by calling `{"action":"list","trigger":"explicit"}`. The read-only result contains at most 20 active checkpoints from the current project, ordered by update time and then workflow name, plus a `truncated` marker. Each row contains only `workflow`, `revision`, `updatedAt`, the five label `counts`, `next` and `revalidate: true`. Deleted and foreign-project records are omitted. Automatic listing respects `autoRecall`; it neither creates the checkpoint table nor enables automatic writes.

```json
{"action":"read","workflow":"plugin-improvement","trigger":"explicit"}
```

Use the revision from the read. A missing initial record starts at zero. Save replaces the complete state.

```json
{"action":"save","workflow":"plugin-improvement","revision":0,"completed":["M1","M2"],"pending":["R1"],"blocked":["Desktop"],"passed":["memory"],"failed":["routing"],"trigger":"explicit"}
```

After a restart, read the same name from the same project. Verify files and test evidence, then continue pending work. If a save conflicts, read again and reconcile. Never replay a command solely because it appeared in a previous run. A delete requires the current revision and removes the payload while retaining its revision to reject stale writers. The dedicated SQLite table is independent of vector search. With writes disabled, keep progress in the project ledger.

### Delegate safely

Pass an optional stable `workId` on a selection request. Keep implementation and independent review IDs distinct. Check `advice.priorWork` against current host ownership before reusing a child. Routing examines the most recent 64 recommendations from the parent and requires a matching task, locality, endpoint and unique executed child. Reuse is advisory. Every new dispatch still requires a fresh authorized selection.

Routing waits up to 150 ms for optional Observability advice. Missing telemetry leaves the normal selector available. Caller-only local inference failures suggest checking the task requirement. Configured and inherited restrictions remain mandatory. Never send private records to remote endpoints.

V2 compares historical scores using completed executions with owner verdicts for the same task and revision. The default minimum is five samples. An eligible learned winner can appear under `advice.history`. Use only the actual returned route for dispatch. This feature does not turn on active learning.

### Verification and rollback

Run the repository suites and `node scripts/release-matrix.mjs`. The isolated Observability run skips the combined lifecycle test, which runs in the repository suite. A package dry run does not verify a live Desktop installation.

Set `execution.enabled` to false to remove the panel, service and status tool and stop new repeat and retry capture. Routing and Memory remain independently usable. To roll back all features, restore the prior plugin builds. Preserve a consistent database backup. Previous Memory code ignores the additive checkpoint table.

### Read project continuity in Desktop

The owner UI can use `GET /memory-status/checkpoints?sessionId=<id>` from a live lead conversation. The server resolves the project from that conversation's current host session and uses the same project identity as `workflow_checkpoint`. The response carries `sessionId`, `version`, `available`, `checkpoints` and `truncated` when available. It returns up to 20 active records, ordered by most recent update and then workflow name. Each row contains `workflow`, `revision`, `updatedAt` in Unix milliseconds, `counts` for completed, pending, blocked, passed and failed labels, and `revalidate: true`. A fresh store returns an empty list. Deleted records are omitted.

Add `workflow=<slug>` to fetch one detail on demand. The same session envelope contains `checkpoint` instead of the list. It is null for an absent or deleted workflow in the current project. A present detail contains the five label arrays, revision, timestamp, `revalidate: true` and `next`. The next label is the first failed test, pending task or blocker, in that order. The browser should fetch details only when opened and discard late replies when the conversation, version or selected workflow changes. Project paths, project keys and stored payload JSON stay server-side.

A successful response with `available: false` carries one of `disabled`, `session-unavailable` or `project-unavailable`. Missing, child and changed sessions use the same unavailable response. Invalid or repeated query parameters return 400. Non-owner access returns 403 before scope resolution, other methods return 405, and read failures return a bare 500. All replies are private and non-cacheable. Clear cached summaries and details on denial and retry with a fresh owner read.

This is a read-only display contract over existing project checkpoints. Git worktrees sharing a common Git directory also share existing project checkpoint identity. Labels are historical evidence that requires fresh source verification. They carry no worktree, commit, dirty-state or task-completion proof. Resume, source verification and ownership of new checkpoint writes retain the tool workflow above.

## Offline readiness and tooling checks

### Prompt benchmark offline readiness

Run the deterministic Prompt benchmark, registry, prospective plan/driver, synthetic loopback adapter and scorer suites from the repository root:

```sh
node --test scripts/prompt-eval/*.test.mjs
```

The source-managed offline registry example is [examples/prompt-registry-v1.json](../../examples/prompt-registry-v1.json), loaded through `compileRegistry` from [registry.mjs](../../scripts/prompt-eval/registry.mjs) as shown in the [registry example notes](../../examples/README.md#registry-example).

For prospective driver mechanics, `createProspectivePlan(input)` from [prospective-plan.mjs](../../scripts/prompt-eval/prospective-plan.mjs) validates and freezes a plan, and `runProspectivePlan(plan, { transport, cacheAttestation })` requires both functions in its second argument (optional `signal`, `now`/`clock` and ID sources are also supported). Runnable synthetic fixtures use `prospectivePlan({ approved: true })` and the deterministic transport and cache-attestation helpers exercised in [prospective-driver.test.mjs](../../scripts/prompt-eval/prospective-driver.test.mjs). The driver stops with `stopReason: "authorization"` before dispatch if any `plan.authorization` flag is false, stops before unaffordable token or cost reservations, and retries only transport-retryable outcomes or the first schema-invalid response within `maxAttempts`.

A plan with `evidenceKind: "real"` always stops with `real-adapter-unavailable` before transport, producing zero attempts and zero transport calls. `createProspectiveMessagesAdapter({ url })` requires a disposable numeric `http://127.0.0.1:<port>` URL without credentials, query or fragment and serves only synthetic loopback controls; even its direct real-plan calls refuse before HTTP or cache dispatch. It does not provide the trusted deployed-provider chain from provider response ID to exact request digest, deployed revision and effective effort, normalized usage, cache namespace/persistence proof and source-bound cost. PROMPT-02 real quality and runtime rollout therefore remain on HOLD and unexecuted; these offline tests establish mechanics only, not real model quality or token/cache/cost savings.

### Read-only development inspection and static efficiency workflow

Run `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs inspect` from the repository root. Add `--base <revision>` to include a committed ancestor-to-HEAD range. It reads Git revision, staged and unstaged tracked changes, renamed/deleted paths and untracked non-ignored files plus [roadmap.md](../roadmap.md), and prints JSON containing `changedFiles`, direct and affected `components`, `focused` recommendations, a risk-based `integration` level, Active/Waiting roadmap status and `evidence.status: "unverified"`. Exit code 0 means the inspection itself ran, not that the recommended checks or deliverables passed; recommendations create no authorization and never waive task-specific acceptance. A clean tree requires an explicit base or verification component/test selection.

The validated static development-efficiency workflow is Skill/classification and authorization → compact task context → progressive reading → optional bounded offline templates or role handoffs → evidence-aware recovery → focused checks and the default verification gate. Reproduced frozen plan IDs and synthetic A–D or single-variable comparisons validate plan/scorer mechanics only; they do not measure real model quality, token, latency, cache or cost improvements, and task-efficiency projection remains test-local. See [VAL-02 findings](implementation.md#val-02-development-efficiency-validation--24-december-2026) and [VAL-06 tooling scope](implementation.md#val-06-development-tooling-maintenance--24-december-2026).

## Tool and model reliability

**Incident baseline · 13 December 2026 · Weekly follow-up through 15 December 2026**

The [weekly follow-up](#weekly-follow-up) records the latest sample and the design constraints for OBS-TOOL-01, OBS-MODEL-01, and OBS-PREVENT-01. Use the [roadmap](../roadmap.md#next-development-batch) for their execution order, file scopes, and acceptance criteria.

Failure classification and the Reliability card are available. The [RC2 smoke check](../../dsh-observability/test/desktop-smoke.mjs) reconciles two synthetic results across Overview, Timeline and plugin Trace. The [implementation baseline](implementation.md#current-baseline) records delivery evidence and pending matched-window acceptance. Verify the active compression tool owner before attributing the observed failures.

**EVIDENCE and design guidance.** The next two subsections record the dated 13 December incident sample and the weekly follow-up sample as EVIDENCE. The P0–P2 sections that follow are design and test guidance, separate from those observations.

### Evidence and counting rules

The local review covered 12 December 08:15 through 13 December 08:15, 2026, Asia/Shanghai, excluding the upper bound. Session spans were selected by first timestamp. The review used local error receipts to explain ambiguous codes. Production monitoring must work without reading session transcripts.

| Unit | Observed | Interpretation |
| --- | ---: | --- |
| Tool calls | 2,829 | 2,791 ended without a tool error, 37 errored and one bash call lacked an end. The error rate among ended calls was 1.31%. A tool return alone cannot prove command success. |
| Model attempts | 2,408 | 2,394 completed, 11 errored, two aborted and one remained unsettled. |
| Model steps affected by errors | 9 | All nine had a later completed model record in the same session, turn and step. This does not prove task acceptance. |
| Request error notifications | 11 | Keep as diagnostic evidence. Adding them to the 11 model errors would double count this sample. |
| Failed trace spans | 37 tool, 3 model, 1 memory | Trace and session capture have different lifecycles. The failed memory operation also appears as a tool call. Keep the projections separate. |
| Delegations | 15 | A descriptor alone cannot prove that a child ran or finished. |

The five Kimi K3.1 Pro failures were 429 engine overloads. The six DeepSeek V4 Pro failures ended before the stream completion event. Three occurred at 12:04:28 on 12 December across different children. A shared interruption is plausible. The records cannot identify the failing network or provider component. One bash start at 12:18:28 and one unsettled model attempt at 12:18:48 lack a confirmed outcome. Keep the two aborted attempts on 13 December separate from provider errors.

| Tool | Errors / calls | Evidence | First corrective action |
| --- | ---: | --- | --- |
| compress | 10 / 113 | Nine parse, repeat or breaker failures and one non-shrinking summary | Validate inputs with the active tool contract and stop unchanged retries |
| read | 8 / 1,175 | Seven missing paths and one invalid offset | Resolve the path and check the current line count |
| cordis_inspect | 7 / 18 | Five unregistered providers and two incomplete queries | Discover capabilities on the correct host or client surface |
| edit | 5 / 512 | Three absent matches and two ambiguous matches | Reread and choose a unique anchor |
| grep and glob | 2 / 118 and 1 / 35 | Missing files or inaccessible archive paths | Check the search root before invoking the tool |
| select_subagent_model | 1 / 18 | Review requested an edit-only argument | Omit editScope for review |
| memory_save | 1 / 1 | Automatic operation disabled | Respect the effective policy |
| create_goal | 1 / 2 | Child lacked a direct top-level human turn | Return the restriction to the lead |
| send_message | 1 / 55 | Target unavailable | Refresh child state before any new send |

The four largest categories account for 30 of 37 errors. The one observed automatic save denial says nothing about manual save availability. Compare absolute counts and denominators before prioritizing small samples.

### Model attempt reconciliation

Session and Trace share one settlement classifier and usage projection while retaining separate identities, storage and status vocabularies. Top-level usage wins over the latest stream snapshot; Session retains conflicting fields explicitly, and Trace applies its existing wire allowlist after the shared merge.

Handle the RC3 `agent/assistant-stream` payload as `{ agent, frame }` through the registered listener. Use `agent.session` and a supported attempt identity for timing when available. A start alone supplies no settled outcome. Classify the durable `assistant/attempt` or `assistant/message` once per profile, session, version and owned sequence. A later success in the same turn and step has its own sequence. Keep step recovery and explicitly linked retries separate.

| Durable evidence in precedence order | Session | Trace span | Runtime model.completed outcome |
| --- | --- | --- | --- |
| Interrupted or aborted finish | aborted | cancelled | aborted |
| Error finish | error | failed | error |
| Successful message | completed | completed | completed |
| Attempt without confirmed outcome | unsettled | incomplete | Omit and report incomplete coverage |

Emit one outcome for each confirmed settlement, including failures. Keep missing executed models and usage unknown. Keep failure metadata allowlisted. Preserve existing schema versions, bounded capture, Trace opt-in, owner checks and single accounting of Session usage and cost. Keep historical rows intact.

**Regression checks.** Exercise registered listeners with distinct stream starts and with durable events only. Compare the same owned fixture before persistence and after SQLite projection. Align profile, session version, eligible outcomes and time boundaries. Overview includes its upper bound while Usage excludes it. Use isolated fixtures and keep events strictly inside both windows. Verify the [two controls](implementation.md#acc-core-01-core-read-only-acceptance--18-december-2026) and the extended 23-attempt case. Expect 9 completed, 11 failed, 2 cancelled and 1 incomplete span in the extended case, with 22 confirmed outcomes. Test repeated sequences, unrelated children, late frames, missing starts and Trace disabled. Flag ambiguous or dropped evidence and check that no unrelated call is closed. Verify unchanged token and cost totals. Historical reconciliation requires separately matched Desktop evidence.

### Weekly follow-up

**8 December 22:06 to 15 December 22:06, 2026 · Asia/Shanghai.** The read-only Desktop session sample contained 91 errors in 7,251 ended tool calls, with 73 unknown reasons. It contained 66 errors in 5,491 model attempts with completed or error status. Thirty-three of 45 affected model steps later completed. Error notifications, retry events, and Trace projections were counted separately. Keep the same latest-span timestamp and canonical session-version filters when comparing follow-up samples. To compare with the 13 December sample, align its first-span timestamp rule and model attempt statuses first.

- **Tool evidence.** Join `tools/result` and session `tool/result` by profile, session version, turn, step, and call ID. Use verified allowlisted structured codes. A later generic result cannot overwrite a specific code. Conflicting specific codes remain unknown unless the verified result contract establishes precedence. Include duplicate delivery, late updates, call-ID reuse, and unchanged privacy boundaries in replay tests. Keep historical records intact.
- **Model evidence.** Eight Kimi and DeepSeek timeout pairs ended 4–43 ms apart across a lead and its child. The 15 December transport burst affected a lead and four children within 33 ms, and all five steps later completed. Group failures only within a verified parent/child tree and an explicit short time window. A group shows timing and membership, with the cause left open. Where supported, correlate retry scheduling and start by retry ID and attempt number within the same session version and step. Keep a later step completion separate unless explicit linkage establishes a retry outcome. Compare concurrent unrelated runs, duplicate events, missing lifecycle events, and recovery after reload.
- **Follow-up measurement.** On matched windows, report unknown tool failures over all tool failures, same-turn repeated errors over ended calls, and recovered model steps over affected steps. Include absolute counts and capture gaps before comparing rates. Use the [roadmap](../roadmap.md#next-development-batch) for sequencing and the [implementation register](implementation.md) for verified outcomes.

### P0 · Make failures and recovery measurable

This section and the P0–P2 sections below retain the original design and test cases. Use the current roadmap for any implementation or promotion decision, including the scoped Observability changes and the separately gated native compression work.

#### P0 capture and storage

1. In [session capture](../../dsh-observability/capture.js), preserve the original status and existing failure fields. Add an optional bounded reason code to session metadata. Prefer structured plugin codes, then provider types and HTTP status. If permitted by the host, match known error signatures only on explicit failure events in memory. Never scan successful output. Fall back to unknown when evidence is missing or conflicting.
2. In [trace capture](../../dsh-observability/capture-trace.js), use the existing span.ended errorCode, model.completed failureCode and memory reasonCode where supported. Keep the [trace contract](../trace-contract.md) strict. Version any additional wire fields before publishing them. Old records must remain readable with unknown detail.
3. In [database projections](../../dsh-observability/database.js), derive counts from deduplicated rows. Start with bounded queries over existing JSON. Add an index only after measuring the query. Test any migration on a disposable copy, including reopen and rollback.
4. Keep the writer metadata-only. Never persist raw error messages, prompts, arguments, file paths, response bodies, credentials or argument digests. Reject arbitrary provider strings as category names. Use only fixed codes. Do not backfill from private logs.

The [current classifier](../../dsh-observability/reliability.js) groups patch mismatches under `anchor_mismatch` and recognizes `compression_invalid` and `compression_no_gain`. The installed native `edit` miss codes `FS_EDIT_NOT_FOUND` and `FS_AMBIGUOUS_EDIT` also map to `anchor_mismatch`; verified `cordis_inspect` failures map to `provider_unregistered`, `argument_invalid`, `timeout` and `tool_failure`. `PROVIDER_UNREGISTERED` has no verified producer and stays unclassified. The finer categories below are targets. Unknown codes fall back to `unknown` unless a recognized status supplies a reason. The current card counts open calls immediately without a grace period.

| Proposed reason | Required evidence | Response |
| --- | --- | --- |
| compression_range_invalid, compression_no_gain, compression_blocked | Explicit parser, size or breaker result | Replan or stop |
| path_missing, offset_invalid, anchor_missing, anchor_ambiguous | Matching tool and specific failure | Refresh local evidence |
| provider_unregistered, argument_invalid | Inspect registration failure or validation result | Correct the request before retry |
| policy_denied, target_unavailable | Explicit denial or missing target | Stop, preserve access control |
| engine_overloaded, quota_exceeded, rate_limited | Explicit provider subtype or general rate limit | Separate capacity, billing and throttling |
| stream_interrupted | Explicit premature stream termination | Check for partial output and side effects |
| unknown | Insufficient evidence | Preserve original status and coverage |

A bare 429 cannot identify budget exhaustion. A generic SERVER code cannot establish a stream interruption. Preserve raw error totals while exposing policy denials separately. Count a missing terminal event as incomplete coverage after the configured grace period. A late terminal event must replace that classification exactly once.

#### Correlation and display

**Current coverage.** The [Overview counter](#repeated-tool-errors) groups deduplicated ended errors by session version, turn, tool and known cause within one profile. The [worker tests](../../dsh-observability/test/observability.test.js) cover late and duplicate ends, separate children, versions, distinct causes and the lower bound at capacity. [Live warnings](#repeated-failure-warnings) and later matching successes are available in the session projection. The [execution suite](../../dsh-observability/test/execution.test.js) checks cross-step matches, overlap, unrelated successes, changed causes, disabled capture and turn boundaries. RC2 tool results carry a call ID but no explicit retry link. Confirmed retry attribution remains open. Repeated failures alone cannot prove an unchanged request.

- Scope every join by profile, session and version. For tools include turn, step and call ID. For models prefer an invocation or attempt ID. Deduplicate replayed events by source and sequence within their owner. Retain unmatched notifications as diagnostics.
- Group model attempts by turn and step for the **step recovered** metric. A later completion after the last failure qualifies only when the step identity is unambiguous. Show confirmed retry success separately when explicit linkage exists. A later call with the same tool name is insufficient to prove recovery.
- In [execution monitoring](../../dsh-observability/execution.js), group repeated failures by owner, turn, operation and reason. Use in-memory argument comparison only to flag unchanged calls. Never merge distinct children. Observability remains advisory and cannot cancel a call.
- In [Overview and Sessions](#observability), display failed attempts, affected steps, recovered steps, policy denials and incomplete records. Show the denominator, time window and coverage. Drill down to the ordered attempts and child execution evidence. Keep unknown costs and currencies separate. Preserve owner checks, English and Chinese parity, and narrow layouts.

**Current evidence.** The [synthetic replay](../../dsh-observability/test/observability.test.js) counts 23 attempts after deduplication. It covers both cancellation shapes, an unsettled attempt and out-of-order delivery. A new failure followed by another child’s completion, a cancellation and an unsettled record leaves eight recovered steps. The historical host trace discrepancy remains open.

**Exit test.** Replay 11 failed attempts across nine steps with 11 matching notifications, nine subsequent completions, two cancellations and one unsettled attempt. Expect 11 failures and nine recovered steps. Repeat with shuffled events, duplicate sequences, a missing completion and a different child reusing the same step number. No cross-child recovery is allowed. Investigate the observed 3 versus 11 discrepancy by replaying attempt starts, superseded attempts, step closure and missing trace events. Document unmatched records instead of forcing equal counts.

### P0 · Stop repeated compression failures

Follow the [Context redesign](native-compression-engine.md#context-redesign) for recovery, retention and host capability gates. This priority applies to diagnostics and offline validation. The [current prototype](../../dsh-context/README.md) estimates pressure and uses read-only native previews. The local Context plugin registers no `compress` tool. The separate billion-context source registers a proxy tool manifest through its DSH adapter and manages its own circuit breaker. That source alone cannot identify the owner of a historical call.

**Native engine test scope.**

Keep the historical `compress` incident separate from the future `context_compress` contract. For native E06, reject malformed plans before commit, suppress an unchanged rejected request on the same surface and test a corrected authorized proposal. For E03 and E10, reconcile cancellation and persistence before retrying. A missing completion is insufficient evidence of an absent write. See the [native acceptance matrix](native-compression-engine.md#acceptance-matrix).

**Native regression.** The [Context tests](../../dsh-context/test/context.test.js) check zero native writes across repeated steps and visible node changes. The [SDK probe](../../dsh-context/test/sdk.mjs) tests partial commits separately by calling the host directly. External tools remain independent.

**External tool procedure.** Verify the loaded manifest in a disposable preset. If billion-context owns `compress`, follow its breaker instructions. Refresh available ranges once with `acp_status` when supported. Stop if there is no valid range. Never invoke native pruning to bypass the breaker. The malformed-proposal exit test below remains open.

1. Identify the active tool owner, accepted input shape, reference format and available preflight hooks in a disposable profile. If the plugin cannot intercept a call, implement guidance and replay tests only. Record the missing host capability.
2. Ask the owner to enumerate valid, visible and balanced ranges. Validate ownership, current surface generation, ordering, overlap and protected work. Reject malformed strings, stale references and incomplete tool pairs. Offer a bounded list of valid references when available.
3. Estimate savings as removed tokens minus replacement tokens and required metadata using the same meter. Reject zero or negative savings. Unknown estimates remain advisory. Recheck the surface before committing. Measure again after any approved replacement.
4. After a deterministic failure, suppress the identical proposal for the same surface in the owning planner. Permit one corrected proposal after validation. On another failure, stop automatic compression for that surface and retain the original evidence. Respect an existing host breaker. Never bypass it through another tool.
5. Reset the guard only for a new validated surface or an explicit operator reset. Do not use a whole-session prune as an automatic fallback. Active replacement requires the recovery and selective execution gates in the redesign.

**Exit test.** Replay five identical malformed proposals. The planner must forward at most one to the host and report the remaining duplicates. Reject a larger summary without mutation. Accept a valid corrected proposal in simulation. Verify that a model switch, missing meter, stale generation, cancellation and unavailable telemetry leave protected evidence accessible. Retain the existing 65-result recovery fixture.

### P1 · Prevent avoidable tool errors

#### Routing and provider failures

On 13 December at 08:12:07 the review request included a routine edit scope. Removing it yielded a DeepSeek V4 Pro recommendation, a dispatch and 18 completed child model calls by the cutoff. Final review acceptance was still unknown.

In the [selector](../../dsh-model-routing/index.js), the field description and validation message now agree. Only edit and unknown accept editScope. For review, omit the field entirely. This synthetic request requires a local model. An empty selection is valid when no authorized local route exists.

```json
{
  "task": "review",
  "workId": "example-review",
  "summary": "Review the synthetic recovery fixture",
  "tokens": 16000,
  "tools": true,
  "images": false,
  "localOnly": true
}
```

Test review with and without the field, both allowed edit scopes, invalid values and unknown tasks. Keep strict bindings, disabled endpoints, locality and host authorization unchanged. A null route stops dispatch. Show selection, dispatch, reported model and final task result independently.

Leave retries with the host. Do not add a second retry loop or change model weights based on this sample. Explicit quota errors stop automatic retries. For overload, honor the host retry budget and provider delay. After a partial stream, reconcile completed tool calls before resuming. Never automatically replay a write whose outcome is unknown.

#### Project facts, inspection and editing

- Resolve current paths from the working tree and [handbook](../README.md). For example, locate native-compression-engine.md before guessing a design filename. Search the local reference checkout when available. An Electron archive is not an ordinary search directory. Treat source and installed builds as separate evidence.
- After a missing-path error, verify the working directory and resolve the target before trying again. After two matching search failures, use the existing inspection signal to check the search root and pattern before another call. If the signal cannot be established from available evidence, leave the recovery link unresolved.
- Keep project facts in [Memory](#memory) only through an authorized save. Scope each fact to the project, record its source and revalidate before use. Ignore moved, deleted or stale entries. Respect autoRecall and autoSave independently. With either integration absent, local discovery must still work.
- Let Context include only relevant, bounded hints under the permitted disclosure policy. Never inject private records into remote requests. Check live inspect capabilities per surface. Require query.provider and query.method. If discovery is unavailable, report that limitation without probing guessed names repeatedly.
- After an edit mismatch, reread the affected region and require a unique anchor. Stop if ambiguity remains. Never switch to replace-all automatically. For an unavailable child, refresh the roster once and return an unresolved handoff to the lead. Keep goal creation restricted to eligible turns.

**Exit test.** Use synthetic moved files, a six-line file with offset 110, duplicate anchors, an unavailable provider, an absent child and a denied goal. Confirm no unintended writes or repeated unchanged requests. With automatic saves off, expect zero automatic writes and a visible policy outcome. Exercise manual saving separately with an authorized fixture.

### P2 · Verification, rollout and rollback

Run the affected suite first from the repository root. See [verification scopes](../development.md#choose-the-checks) for prerequisites.

```sh
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs observability
node --test dsh-context/test/context.test.js
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs routing
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs memory
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs all
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs sdk
```

| Gate | Evidence required before promotion |
| --- | --- |
| Source | Replay all error families with synthetic data. Verify counts, late updates, privacy canaries, bounded reads and independent operation with missing, slow or throwing siblings. Report skips and run Context separately. |
| Installed SDK | Validate changed schemas, registrations and endpoints against the installed build. Confirm the behavior of invalid and unauthorized requests. |
| Disposable Desktop | Verify the loaded bundle, active compression owner, child execution and recovery after reload. Check 401/403, delayed responses, locale parity and narrow views. Keep the live profile unchanged. |
| Comparison | Run identical synthetic tasks with the same model, budget and permissions. Compare repeated invalid calls, failures per ended call, unresolved steps, token use, latency and task acceptance. Report absolute counts and missing coverage. |

Ship read-only classification first, then caller guidance, then a shadow planner. Promote active changes only after the corresponding Context gates pass. Any unauthorized disclosure, lost protected evidence, duplicate write or weaker route restriction blocks promotion. Disable the affected feature and return planning to observation mode. Disabling a plugin cannot undo durable host pruning. Recover from verified originals in the disposable environment before retrying.
