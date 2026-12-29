# Agent Graph design

Status: **AG-01 through AG-05D and Rounds 2–3 remain dated delivered evidence; Round 4 functional correctness/recovery remediation is delivered at the source/disposable scope recorded in the implementation register**. The [roadmap](../roadmap.md#active-intelligence-platform-round-3-complete-functional-correction) owns execution status and the implementation register owns observed results. Round 2's historical suite passes do not verify Round 3. This document defines the contract; it does not establish live Desktop or real-provider acceptance.

## Objective and non-goals

`dsh-agent-graph` adds an opt-in Graph of Agent Loops. The Graph owns global dependencies, readiness, bounded concurrency, resource coordination, attempts, state, recovery and compact result aggregation. Each existing Agent Loop retains local reasoning, tool use and completion decisions.

The plugin does not implement model inference, a generic Agent Loop, a second model router, a prompt registry, a context compressor, a Memory store, a workflow DSL, a Compute Engine backend, a distributed scheduler, a message broker, a UI, or another Observability/cost database. DIRECT execution remains the default.

## Phase 0 discovery

Baseline: checkout `fa033d9baa778baef37bde07a27c06ac3fb1ce98`, Node `26.5.0`, DSH source and pinned SDK `0.4.0-alpha.1`, Agent Provider `0.1.0`, Codex adapter `0.180.0`, ACP SDK `1.4.0`. The Harness checkout is read-only reference material.

| Capability | Classification | Verified contract and boundary |
| --- | --- | --- |
| Agent invocation | Supported public Host contract | `ctx.subagents.startActivation({provider,label,prompt,parent,signal,delivery:'caller',agentOptions?})` returns an accepted activation. Host authorization and the exact live parent remain authoritative. |
| Execution identity | Supported | Activation `childId`; Host lifecycle also supplies a run identity. Graph run/node/attempt identities are plugin-local correlation IDs. |
| Completion result | Supported | Activation `result` carries final content blocks and `stopReason`; `dispose()` settles exact-activation cleanup. Result and cleanup failures remain distinct. |
| Structured output | Partially supported | Final text is common. A runtime may return structured data through an adapter, but no cross-runtime structured-output guarantee is assumed. |
| Cancellation | Supported with evidence limits | The signal covers startup and active turn work; `dispose()` cancels and cleans the exact activation. A timeout without a definitive terminal result is `UNKNOWN`, never proof of non-execution. |
| Timeout | Supported by Graph policy | Graph deadlines are explicit and bounded. They request cancellation and reconcile the actual result; they do not claim that an uncooperative backend stopped. |
| Capability discovery | Partially supported | `agentProviders.discover()` describes configured external one-shot capabilities. Provider support for `agentOptions`, presets and depth is checked by Host at start. Optional adapter capabilities remain explicit. |
| Status query/reconciliation | Partially supported | Host activation settlement is authoritative while the handle is live. There is no uniform cross-runtime status-query API after process loss; recovery uses persisted attempts and explicit reconciliation. |
| Session continuation | Runtime-specific | Native local children support continuation through Host mechanisms; trusted `agentContinuation` supports Kimi only; Codex continuation is unsupported. AG-01 does not require continuation. |
| Lifecycle events | Supported for Host lifecycle | `subagent/start` and `subagent/end` expose lifecycle metadata. Intermediate reasoning/tool events are not a common Host contract and are not consumed by the Graph core. |
| Registration/disposal | Supported | Cordis `ctx.provide`/effects own registration cleanup. `agentGraphRuntime` is a distinct programmatic service and does not collide with Agent Provider's `agentGraph`. |
| Model binding/routing | Supported through existing Routing | `select_subagent_model` returns a native `route` or external `agentRoute`; null routes stop the node. Host performs final route authorization and binding. |

Existing ownership found: Agent Provider already delivers `agent-graph/v1` bounded Kimi DAG composition and AGENT-07F delivered only a test fixture with runtime NO-GO. The new plugin does not wrap that whole-graph scheduler. It uses the public single-activation Host seam, while Agent Provider retains its existing trusted composition API for compatibility. Agent Graph owns the general stateful scheduler; Agent Provider continues to own runtime discovery, external process adapters and its bounded continuation/graph service.

Context exposes estimates and recall budgets, not a prompt-preparation service. Memory exposes authorized native tools and keeps automatic writes opt-in. Prompt templates and role handoffs remain in `scripts/prompt-eval/`; the Graph calls the existing renderer rather than creating a registry. Observability accepts versioned metadata-only Workflow Trace events. These optional services may be absent without changing execution decisions.

## Architecture and ownership

```text
Owner / trusted Host composition
        | explicit DIRECT, STATIC_GRAPH or DYNAMIC_GRAPH
        v
Host-independent Graph core
  definition -> validation -> deterministic scheduler -> state/SQLite
        | requirements                 | structured events
        v                              v
Existing Model Routing             Existing Observability
        | route or agentRoute
        v
DSH activation adapter -> Native / Codex / Kimi -> existing Agent Loops

Node scope -> existing prompt renderer + authorized upstream results
           -> optional Context allowance + explicit Memory recall
```

| Owner | Responsibility |
| --- | --- |
| Agent Graph | Versioned definitions, validation, readiness, resource locks, state transitions, attempts, retries, conditions, bounded replans, checkpoints, recovery decisions, deterministic reuse and compact reports. |
| Native/external Agent Loop | Local reasoning, tools, observations, iteration and completion. |
| Model Routing | Task/model/Agent/effort eligibility, strict and preferred binding, locality, shadow and owner policy. Graph never overrides a denial. |
| Agent Provider and DSH Host | Runtime discovery, activation binding, lifecycle, cancellation and cleanup. No direct CLI invocation from Graph. |
| Context and Memory | Context estimates/budgets and authorized retrieval. Graph supplies node scope and selected upstream references; it neither compresses history nor automatically saves outputs. |
| Prompt architecture | Existing task/role templates, Skills, Host/project instructions and approved model adaptations. Graph supplies structured task fields only. |
| Observability | Trace ingestion, persistence, usage/cost projections and diagnostics. Graph emits metadata and preserves unknown measurements. |
| Compute Engine | Independent. No adapter or prerequisite is introduced. |

## Host-independent contracts

The core imports no DSH, Cordis, Codex, Kimi, Desktop or provider modules.

```js
const adapter = {
  capabilities: {
    cancellation: 'supported',       // supported | unsupported | unknown
    statusQuery: 'unsupported',
    structuredOutput: 'unknown',
    readOnly: false,                 // true only with actual enforcement
  },
  start(request, { signal, attemptId }) => ({
    executionId,
    result: Promise<{
      status: 'succeeded' | 'failed' | 'cancelled' | 'unknown',
      text?, structured?, blocks?, resultRef?, availability?, resultType?, contentSize?,
      truncated?, partial?, sensitivity?, recovery?, sessionId?, traceId?, spanId?,
      runtime?, model?, usage?, cost?, failure?
    }>,
    dispose(signal) => Promise<void>,
    status?(executionId, signal) => Promise<result>,
  }),
}
```

Other narrow injected boundaries are `route(requirements)`, `prepareContext(node, upstream)`, `emit(event)`, `operations.get(action)`, `artifactResolver`, clock and ID factories. The SQLite store and deterministic test adapter run without loading a Host.

A DSH adapter maps a routed native or external descriptor to `startActivation`, uses `delivery:'caller'`, disposes the exact activation, maps known stop reasons and leaves usage/cost unknown when the Host does not report them. A read-only node is rejected before Routing or context disclosure when no adapter declares actual enforcement; the generic Host adapter always declares `readOnly:false`, regardless of configuration. Resource locks are scheduling coordination, not a sandbox.

Composition retains the actual service-registration disposer until one shared, asynchronous runtime cleanup completes, and joins manual disposal with Cordis effects. Runtime closure is idempotent, stops new DIRECT/planned/Graph work and activation startup, tracks asynchronous planning and bounded cleanup, and does not treat an abort notification or cleanup timeout as confirmed backend termination. The exact run/node/attempt/revision/definition identity and current authorization are rechecked after asynchronous Routing, context and parent preparation, before Agent/tool dispatch and before successful result disclosure. Late outcomes preserve their actual result only while the exact unresolved attempt remains compatible and authorized; stale or disposed state is immutable.

The bundle remains default-disabled. Static `apply` accepts an explicit absolute `databasePath`, registers authenticated owner routes by default and resolves the exact live parent from the task `sessionId` through `ctx.agents`; programmatic composition can inject stricter authorization and tool operations. Optional `modelPlanning:true` uses `createHostModelPlanner` over the same Host activation boundary for complex objectives, validates the JSON plan and falls back to deterministic planning when model planning is unavailable. DIRECT plans perform no extra planning call.

## Definition schema

JSON-compatible `dsh-agent-graph/v1` definitions use:

- `id`, positive integer `version`, optional `revision` and bounded `policy`.
- `policy`: `maxConcurrency`, `maxRetries`, `maxAttempts`, `maxReplans`, `timeoutMs`, `cancellationGraceMs`, `onFailure:'block_dependents'`, `autoCommit:false`.
- Nodes: unique `id`, `type:'agent'|'tool'`, `objective`, optional `role`, `action`, `dependsOn`, `inputs`, `requirements`, `access`, `resources`, `timeoutMs`, `retry`, `condition`, `approval` and `output`. `access:'none'` means the managed task owns no filesystem write scope and claims no read-only isolation; `read_only` requires actual adapter enforcement; `write` declares managed writes subject to Host authorization.
- `requirements` expresses task/role, complexity, risk, capabilities, runtime/model/effort preference, locality and token estimates. Explicit strict model/Agent bindings remain available through Routing.
- Input references select a named upstream compact result or an initial input. Output references identify compact structured data or an artifact reference; raw transcripts are not transferred.
- Conditional nodes use deterministic predicates over structured results. Unsupported operations, invalid references, cycles, invalid limits/resources and unauthorized requirements fail before dispatch.

Tool actions resolve only from the injected authorized operation registry. Planner output and upstream text are data, never authorization or executable instructions. No arbitrary shell action is part of the schema.

## State machine and scheduling

Node states are `PENDING`, `READY`, `RUNNING`, `SUCCEEDED`, `FAILED`, `BLOCKED`, `CANCELLED`, `SKIPPED` and `UNKNOWN`. Graph states are `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED`, `CANCELLED`, `UNKNOWN`, `WAITING_APPROVAL` and `PAUSED`.

Only explicit transitions are accepted: pending to ready/skipped/blocked; ready to running/blocked/cancelled; running to succeeded/failed/cancelled/unknown; retryable failed to ready; and terminal dependency failure to blocked downstream. Every attempt has its own `attemptId`, timestamps, execution identity and outcome.

A ready queue scans definitions in declaration order. No LLM selects ready nodes. Independent nodes run up to `maxConcurrency`; compatible read-only work may overlap. Same-process runtimes sharing a store coordinate overlapping write resources across Graph runs, and repository-wide writes conflict conservatively with repository reads/tests/builds. Unknown resource identity serializes conservatively. A failed, cancelled or unknown dependency blocks descendants. Retries never exceed node, graph and total-attempt ceilings.

Unresolved executions retain their resource lease or persisted conflict protection through cancellation, close and reopen until an authorized compatible terminal reconciliation commits. An independent same-Run node conflicting with an unresolved holder becomes recoverably `BLOCKED` instead of deadlocking active reconciliation. Resource leases remain same-process scheduling state and provide neither authorization nor filesystem isolation; cross-process and distributed coordination are outside the contract.

Timeout requests exact-activation disposal. A confirmed aborted result becomes `CANCELLED`; a deadline or lost connection without a definitive outcome becomes `UNKNOWN`. No dependent runs after an unknown outcome. Cancellation stops new dispatch and reconciles all accepted handles before the final state whenever the runtime cooperates.

## Context, artifacts and prompts

The node context contains its objective, the original user objective, applicable role/task template, project/Skill references supplied by the trusted caller, declared upstream results, authorized artifact references, relevant authorized Memory/ContextBundle results and execution constraints. It excludes full Graph history, upstream conversations, unrelated Memory and tool transcripts.

The existing role-handoff renderer is the only role-prompt composition path. Deterministic fallback text contains the same structured fields when the renderer is unavailable or over budget; it does not create another template registry. Generated DIRECT and all automatic managed workflows reference original Task inputs through `{ from: 'input' }`; explicit field selections and native Graph definitions remain authoritative. Original inputs, resolved selections, compact upstream values and optional evidence stay distinct and labeled untrusted. Canonical upstream handoffs deduplicate equivalent text/text-block/structured representations while retaining genuinely mixed content, node provenance and authorized references. Unrelated dependencies, raw conversations, unselected fields and tool transcripts are excluded.

Prompt budgeting is field-aware and uses UTF-8 byte identity rather than whole-prompt slicing. Allowance is bounded by supported selected-model/Context estimates, output reserve, Host overhead, Task/node declarations and an explicit 64 KiB maximum/safe unknown fallback; the old effective 4 KiB ceiling is removed. Original objective, parent/user constraints, authorized/read-only scope, required inputs/upstream values, resource limits and acceptance are mandatory. Optional references, evidence/history, renderer extras and Memory are reduced first. Mandatory values remain whole when they fit; otherwise preparation fails before dispatch with available/required bytes, oversized sections/sources and a recovery action. CJK, emoji and replacement characters retain their identity. Managed tasks translate Task scope into actual Memory owner/layer/project/session/task contracts, keep per-source status/coverage visible and feed authorized hits through `buildBundle()`; current-task exact recovery is separate from authorized same-owner/project historical discovery, and relevant canonical false/zero outputs remain eligible. Local-only retrieval first requires proven local storage/retrieval; keyword fallback is allowed only for unproven embedding/inference within that eligible local source. Optional Context absence cannot weaken the restriction. No automatic Memory writes occur.

Template operations preserve bounded text-only Host output as well as structured output and artifact references, handle skipped results explicitly, and declare the upstream inputs needed by review/final report nodes. Read-only target paths are task scope data, not editable `allowed_files`.

Only deterministic, non-side-effecting tool nodes may publish reusable artifacts. Logical reuse identity includes Graph ID/version/revision, node/operation, normalized resolved input and every operation-visible upstream value, repository state token, environment/tool version and authorization scope. Immutable `artifactId` identifies one historical generation; only the current generation participates in exact reuse. Replacing a disqualified producer marks the old row `REPLACED` and inserts a new generation without deleting historical consumers' references. Producer verification/publication state remains generation-specific, and historical disclosure rechecks current owner/project authorization without restoring reuse eligibility. Side-effecting nodes, stale repository tokens, missing artifacts, changed authorization and semantic similarity cannot reuse a result. Concurrent publication resolves an authorized winner atomically.

## Persistence and recovery

A small plugin-owned `node:sqlite` store contains graph identity/version/revision, sanitized executable definitions, node state, attempts, bounded final text/structured blocks/references, failure categories, approvals and metadata-only events. It does not contain full prompts, raw conversations, reasoning/tool-call blocks, provider credentials or raw trace payloads. A shared result-content policy classifies missing/unavailable/empty/whitespace/meaningful/structured/reference/mixed/partial/truncated/failed/UNKNOWN output across Host normalization, persistence, projection, verification, reconciliation and paging. One 1,000,000-byte content allowance covers every representation, preserving original/persisted sizes and UTF-8 boundaries without oversized secondary duplicates or fabricated recovery. Owner inspection uses small canonical values or bounded previews plus lazy pages; node/attempt/list projections do not repeat full bodies, and legacy oversized canonical content remains readable without destructive rewriting. Valid falsy structured values remain meaningful; required empty output needs explicit `allowEmpty` acceptance authorization.

Synchronous nested transactions make critical Run creation, Attempt/Node startup and completion, Graph completion, reconciliation and artifact/event publication atomic. A failed commit cannot leave a false success or partially terminal attempt. Each drive claims a persisted local execution owner; a same-store active runtime or live owner process is never normalized underneath its owner. Orphaned RUNNING attempts/nodes become recoverable `UNKNOWN` together, preserving exact identities and resource protection. Exact settlement requires matching `nodeRunId` and `attemptId`; null continuation is separate and never settles unresolved work. External event sinks run only after commit. Legacy Graph tables retain their rollback-compatible shape; managed Task lifecycle metadata uses an additive nullable column that old databases acquire on runtime open and can still back up read-only before migration.

Recovery reloads compatible completed nodes and preserved artifacts. Before every resume/continue/dispatch-capable operation, including exact reconcile and late settlement, the runtime reconstructs managed Task identity/root/parent/owner/project/session, original objective/inputs, user/parent constraints, acceptance, authorization/locality, budgets and execution policy from authoritative `task_records`/`graph_runs`. It never depends on an earlier process-local configuration Map; malformed managed records fail closed while unmanaged Graph runs retain compatibility. Consumed usage/cost is recomputed from attempts and reservations are reapplied before every subsequent node. Exact owner outcomes may be recorded at exhaustion without permitting further dispatch. Current authorization/locality is revalidated before disclosure and dispatch, including reused operations, Artifact reads, owner result inspection/paging, verification and historical Task-to-model retrieval. Denial redacts content without repeating physical work.

Logical operation identity is separate from physical `attemptId`. Tool attempts persist a SHA-256 operation key over Task/root/node/action/version/build/generation, effective inputs/upstream and execution scope; raw inputs are not exposed by the key. Retry/recovery/restart-equivalent repair retains the same key where the logical operation is equivalent. Compatible successful external results are reused during downstream repair instead of repeating writes. Pure/read-only/deterministic/idempotent/reversible/side-effecting/irreversible/UNKNOWN declarations are classified conservatively, conflicting declarations become UNKNOWN, and legacy attempts without keys cannot establish replay eligibility. Replan checks the complete transitive invalidation set, cumulative attempts and resource accounting remain intact, and concise replay evidence contains no private payload.

Unresolved `UNKNOWN` blocks resume, recovery, replanning and ordinary approval before any persistent mutation. Reconciliation requires current authorization and the exact run, node, node-run and latest-attempt identity. Recovery and revisions retain cumulative per-node and graph attempt ceilings and monotonic attempt numbering. Active-run mutation APIs reject before cache or database changes. Replanning invalidates the transitive dependents of changed nodes while preserving unaffected compatible completions. Its optional explicit `invalidate` scope forces only the responsible nodes and their transitive downstream dependents to rerun for bounded acceptance repair. Node identity comparison includes timeout, retry and approval policy as well as the original execution fields. The persisted sanitized definition carries a SHA-256 `_identity` digest in its existing JSON field; objective and Memory query plaintext remain omitted. Digest-less legacy rows retain the previous sanitized comparison and receive a digest after successful authorized materialization, without a schema migration.

A replan creates a validated graph revision with a bounded replan count. The Graph definition and managed Task's accepted full plan update in the same transaction, so successive repair, approval, retry, reconciliation and reopen all use the current revision. Actual per-node and graph attempt eligibility is checked before another repair. Compatible succeeded nodes and evidence are retained; dependencies, authorization and artifact identity are revalidated. Scope expansion, new external writes, budget increases and uncertain non-idempotent recovery require owner approval. `WAITING_APPROVAL` blocks ordinary new dispatch while the scheduler registers all independent required approvals. Task projection exposes every eligible node; approve/reject applies only to the requested identity, leaves peer requests visible and revalidates authorization before continuation. UNKNOWN reconciliation and upstream-result recovery remain distinct from ordinary approval.

## Observability correlation

Core events cover graph/node lifecycle, readiness, routing, attempts, cancellation, failure, blocking, recovery, replanning and artifact reuse. Each carries applicable `graphRunId`, `nodeRunId`, `attemptId`, `sessionId`, `traceId`, `spanId` and `recommendationId`, plus runtime/model, duration, usage, cost and outcome when actually reported. Unknown is `null`, not zero.

The Host bridge reuses Workflow Trace v1 `span.started`/`span.ended`: `taskId` carries `graphRunId`, `spanId` correlates the graph/node attempt, `attempt` carries the attempt number, `spanKind:'subagent.run'`, `rootKind:'workflow'` and `targetPlugin:'dsh-agent-graph'`. Internal readiness/routing/recovery events remain in Graph's metadata store; native Routing and Agent lifecycle records retain their own identities. No schema, second telemetry database or billing system is added.

## Templates and execution modes

`feature-development/v1` implements Explore → Plan → Implement → Verify → Review → Finalize. `code-review/v1` implements Scope Discovery → parallel read-only analyses → Finding Aggregation → Evidence Verification → Final Report. Templates use existing role guidance and deterministic aggregation/tool nodes; model-specific names are not embedded.

Modes are explicit:

- `DIRECT`: the caller uses the existing Agent Loop with no Graph runtime or storage.
- `STATIC_GRAPH`: execute a supplied or reusable validated definition.
- `DYNAMIC_GRAPH`: validate an untrusted planner proposal, execute it and allow only bounded validated revisions.

Automatic mode selection and automatic production policy updates remain deferred until comparable authorized evidence exists.

## Managed Task facade

IP-00 through IP-16 and the Round 2/3 corrective programs use a managed Task facade over this same runtime. `createTaskKernel` owns owner-scoped task metadata, planning and acceptance orchestration; Graph remains the only execution scheduler and attempt state machine. Task identity equals Graph run identity. `task_records` and `task_checkpoints` hold full trusted recovery plans, objective/constraints/criteria, authorization, budgets, verification projections and checkpoints. Round 3 additively stores attempt `operation_key`/`replay_json`; legacy Artifact uniqueness is migrated transactionally into stable historical generations with a current-generation lookup index. Legacy rows remain readable and backup/restore continues through the same store.

Task states map Graph execution state to `CREATED`, `PLANNING`, `READY`, `RUNNING`, `WAITING`, `PAUSED`, `VERIFYING`, `REPAIRING`, `COMPLETED`, `FAILED`, `CANCELLED`, `BLOCKED` and `UNKNOWN`, with separate verification, repair, external-outcome, result-availability and resource projections. Pause stops new node dispatch, lets accepted in-flight work settle and persists pending work for resume. One `actionState`/`requireAction` policy accounts for active controls, attempts/repairs/replans, resources, replay, approvals and repository state; responses reproject after control release. Restart converts normalized persisted budgets to external creation fields, restores plan policy and full original scope under a new identity, and revalidates current authorization before dispatch. Restart provenance and outstanding replay confirmation are persistent Task state; immediate start, deferred start after reopen, and pause/resume cannot bypass or erase it. Confirmation binds to the intended new Task, while original history and historical planning evidence remain separate from new physical consumption. Invalid controls leave durable state unchanged.

All planners receive one managed request with original objective, structured constraints/criteria, inputs, explicit steps, owner/project/session, authorization, policy, budget and cancellation. Explicit plans/steps remain authoritative. DIRECT stays deterministic; eligible complex objectives may use an authorized Host planner through the same parent and `select_subagent_model` authority as execution, with bounded proposal validation, deterministic optional-failure fallback and concise planning evidence. Acceptance verification returns six explicit states and maps failed required criteria to responsible nodes/downstream invalidation. Repair uses bounded Graph replans and compatible successful-operation reuse. Time, concurrency, attempt and repair limits remain Graph/Task-owned; token/currency consumption and reservations are restored from attempts plus known planning telemetry, and unknown usage/cost stays unknown.

## Phases and acceptance

| Phase | Main deliverable | Required evidence |
| --- | --- | --- |
| AG-01 | Static validation, scheduler, Host activation adapter, retries/cancellation/unknown states, SQLite state | Single, sequential, parallel, failure propagation, conflicting writes, retry exhaustion, cancellation, invalid/unauthorized rejection, disabled compatibility and queryable state. Deterministic Host-free tests plus disposable Host checks where available. |
| AG-02 | Routing, Native/Codex/Kimi binding, scoped Context/Memory/Prompt, Observability bridge and two templates | Denial preservation, shared adapter contract, scoped payloads, correlated events, template execution and independent plugin behavior. External real-account execution is separately authorized. |
| AG-03 | Untrusted dynamic proposals, deterministic conditions, bounded revisions, checkpoint recovery and owner approval | Invalid/unauthorized planner rejection, deterministic branches, replan ceilings, compatible completion reuse, no blind unknown replay and static compatibility. |
| AG-04 | Explicit modes, deterministic reuse and compact evidence reports | Direct bypass, exact/stale/mismatched artifact cases, observable reuse and unknown usage/cost. No efficiency claim without comparable evidence. |
| AG-05A | Exact recovery identity, UNKNOWN continuation guards, attempt preservation and transitive invalidation | Replay/replan/resume/recovery/approval denial, active/foreign identity atomic rejection, interrupted writes, cancellation truth, retry ceilings and legacy/current SQLite reopen. |
| AG-05B | Awaited service lifecycle, exact late outcomes and current dispatch/disclosure authority | Close/unload races, idempotent disposal, Routing/tool denial, post-preparation/parent revocation, unsupported read-only and Native/Codex/Kimi disposable bindings. |
| AG-05C | Selected untrusted inputs, field-aware prompt budgets and complete template outputs | Unicode/mandatory-field preservation, explicit budget failure, optional services, scoped Memory/no writes, both templates and unchanged role-handoff rendering. |
| AG-05D | Same-process resource safety, transactional state and complete artifact identity | Cross-Run conflicts, unresolved close/reopen, same-Run deadlock recovery, rollback fault injection, concurrent publication and operation/repository/authorization mismatch. |

Offline mock evidence is labeled separately from source, isolated-package, installed-SDK, disposable-Host and real-account evidence. Lack of real inference authorization does not block deterministic implementation, but it leaves real-runtime acceptance open.

## Deferred and known limits

- Real provider/account execution, production rollout and automatic activation require separate owner approval.
- No uniform post-process-loss status query exists across runtimes; affected runs remain pending reconciliation.
- Generic activation does not enforce target-backend filesystem read-only isolation.
- Final visible Agent answers are durably copied for authorized delivery; raw transcripts and private reasoning remain excluded.
- Automatic production policy promotion, general semantic Artifact reuse, distributed execution and Compute integration remain deferred or technically gated.
- Scheduler/context/token/cost overhead and delegation effectiveness require measurements; no improvement is assumed.
