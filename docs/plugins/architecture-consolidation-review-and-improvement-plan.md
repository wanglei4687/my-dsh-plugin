# Architecture Consolidation — Design Review and Improvement Plan

Current repository mapping: [Progress reconciliation](progress-alignment.md). This proposal remains subordinate to the canonical roadmap and dated implementation evidence.

**Project:** my-dsh-plugin
**Components:** dsh-memory, dsh-context, dsh-model-routing, dsh-observability
**Date:** 2026-12-14
**Status:** Proposed — repository reconciliation required
**Suggested location:** `docs/architecture-consolidation-review-and-improvement-plan.md`

## 1. Executive summary

The existing direction is sound: retain independent plugins, SQLite-based local persistence, scoped hybrid memory retrieval, native context compression and explicit model routing. The next priority is to consolidate runtime contracts, safety invariants and the global development roadmap rather than introduce additional engines or infrastructure.

The review identifies thirteen design risks or specification gaps (D01–D13). These are not thirteen confirmed implementation bugs. The previously generated `project-aware-adaptive-memory-design.md` already addresses several of them at the design level; this document refines the unresolved semantics, integration contracts and evidence required for release. It is intended as a temporary review and remediation plan whose accepted decisions should be merged into canonical repository documents.

### Review scope and evidence

- Reviewed the available `project-aware-adaptive-memory-design.md` (sections 3–13) and the preceding design discussions covering Explicit Model Routing, Native Compression Engine, observability and unified UI.
- The current local repository, complete `docs/` directory, effective runtime configuration, source code and SDK probes are not accessible in this environment. The current implementation status of every finding is therefore **unverified**.
- No code, configuration, repository document or database was changed, and no runtime tests or benchmarks were executed.
- At implementation start, reconcile every finding against the actual code and canonical docs; close already-satisfied findings with evidence rather than implementing duplicate mechanisms.

## 2. Design principles and non-goals

- Personal, single-host agent infrastructure; local-first, controllable, inspectable and inexpensive to maintain.
- Keep SQLite, sqlite-vec, FTS5, local embeddings and hybrid retrieval unless measured bottlenecks justify a change.
- Reuse DSH runtime lifecycle, authorization and execution interfaces; add only the thin contracts and adapters needed for plugin interoperability.
- Each plugin remains independently usable. Optional integration failures degrade explicitly and must never weaken authorization or other hard constraints.
- Keep the DSH session event log authoritative; Context owns only rebuildable scoped references and catalog metadata, never a second raw transcript store.
- Treat recalled memories, summaries, tool output and external documents as data, not privileged instructions.
- Preserve current defaults and user settings. Do not automatically enable active compression, remote memory processing, learning, or a different routing mode.
- Avoid a central daemon, fifth mandatory plugin, distributed event bus, graph database, full repository embedding index, online router training and enterprise multi-tenant infrastructure in this release.
- Keep English documentation, use the repository's existing development skill and AGENTS.md, and do not automatically commit or create Git snapshots.

## 3. Findings register

Priorities: P0 = safety, correctness or foundational contract; P1 = effectiveness, resilience or integration; P2 = optional UX/optimization. A P0 blocks the affected feature's activation, not unrelated development. Status must be established by repository inspection.

| ID | Priority | Finding | Accountable owner | Evidence / acceptance summary |
|---|---|---|---|---|
| D01 | P0 | Lifecycle ordering and decision authority require an explicit shared contract | Runtime integration (designated maintainer) | Hook/order inventory; bounded execution; optional-plugin matrix |
| D02 | P0 | Memory budget must be reconciled with the whole request and cumulative task budget | Context | Exact/estimated accounting; protected overflow; concurrent reservation |
| D03 | P0 | Compression commit, durability, delivery and host-log recovery require explicit semantics | Context | Cancellation, Uncertain reconciliation, Absent proof, crash/restart, duplicate operation tests |
| D04 | P0 | Explicit selection needs verified execution binding and reauthorization | Routing | V1/Shadow/Active matrix; actual model evidence; no silent fallback |
| D05 | P0 | Authorization, remote data transfer, deletion and re-ingestion prevention require a common policy | Memory + Context; runtime policy owner | Denied data paths, deletion races, restore and cache tests |
| D06 | P0 | Project/worktree identity and source freshness need a concrete trusted resolution contract | Memory | Same-name repos, worktrees, branch changes, dirty state, unknown scope |
| D07 | P1 | Context summarization and memory consolidation can duplicate processing | Context + Memory | One owner per artifact; deduplicated candidate extraction |
| D08 | P1 | Concurrent task and memory updates need conflict-resolution rules beyond WAL | Memory | CAS, idempotency, concurrent agents, stale job rejection |
| D09 | P1 | Retrieval needs bounded proactive triggers and stopping criteria | Memory | Labeled tasks; no loops; scoped expansion; measured utility |
| D10 | P1 | Observability must distinguish execution metrics from verified task quality | Observability | Correlated, redacted events; quality evidence and controlled evaluation |
| D11 | P1* | Storage readiness, benchmark and cross-database restore criteria need operational detail | Each storage owner | Runtime check, migration/restore, fault tests and scoped benchmarks |
| D12 | P1 | Overlapping design plans need one authoritative backlog and evidence ledger | Maintainer | Unique work IDs, dependencies, no contradictory status claims |
| D13 | P2 | UI/configuration complexity may exceed personal-agent needs | Each UI owner | Minimal controls; clear state; verified Desktop behavior |

\* D11's correctness prerequisites (safe SQLite runtime, scope isolation, index consistency, migration recovery) are P0 activation gates even though performance optimization is P1.

## 4. Shared runtime architecture (D01)

```mermaid
flowchart TD
    R[DSH Runtime] --> A[Thin runtime adapters and shared contracts]
    A --> M[dsh-memory: knowledge and task state]
    A --> C[dsh-context: context budget and recovery]
    A --> Q[dsh-model-routing: policy and binding]
    M -. metadata .-> O[dsh-observability]
    C -. metadata .-> O
    Q -. metadata .-> O
    A -. lifecycle evidence .-> O
    M --> M1[(Memory SQLite)]
    C --> C1[(Rebuildable context reference catalog)]
    C -. scoped recovery references .-> SL[(DSH session event log, authoritative transcript)]
    Q --> Q1[(Routing SQLite)]
    O --> O1[(Observability SQLite)]
```

This is a logical target, not a mandatory new package or process. Verify available hooks, their ordering and SDK authority before choosing an implementation.

| Concern | Authority / ownership |
|---|---|
| Runtime identity, actual model execution, lifecycle and cancellation | DSH Runtime / verified SDK boundary |
| Model eligibility, routing decision and binding request | Routing; actual application must be verified through Runtime |
| Per-request context assembly and compression decision | Context, within Runtime capabilities and enforced policy |
| Durable project knowledge and task state | Memory; context stores references or explicitly labeled projections |
| Authoritative transcript, compressed spans and recovery originals | DSH session event log; never a second transcript store |
| Rebuildable scoped recovery references and catalog metadata | Context, validated against host-log references; never a second raw transcript or long-term semantic memory store |
| Trace, metrics and quality evidence | Observability; not an authorization or execution dependency |
| Implementation facts | Current repository and actual test/runtime evidence |
| Intended behavior | Canonical design and accepted decisions; not proof of implementation |

### 4.1 Request lifecycle

1. Resolve trusted identity, scope, permissions, deadline and request ID; discover available plugin capabilities.
2. Load a small authorized project bootstrap if enabled and needed. Do not send it remotely yet.
3. Determine task intent and resolve the model under current policy. Prefer deterministic classification; bound optional auxiliary model use.
4. Obtain the selected model's real context limits and output reserve. Allocate the context and task budgets.
5. Retrieve scoped memory and source references within the budget; reauthorize data for the target model and recipient. Assemble/deduplicate the request.
6. Recheck applicable model/data policy and bind actual execution. Reject strict-mode mismatch or report evidence unavailable if the SDK cannot confirm execution.
7. Record actual execution evidence; checkpoint verified progress at milestones. Produce memory candidates only when allowed.
8. Finalize metrics and release reservations. Cancellation or failure prevents additional side effects except necessary reconciliation.

This ordering may need adaptation to DSH's real lifecycle. A model change after assembly invalidates the affected budget and data authorization; allow at most a bounded replan under the same request ID. Never recursively invoke the full lifecycle for a summarizer or classifier. Use purpose tags, parent execution IDs, maximum auxiliary depth and deadlines.

### 4.2 Minimal shared contract

The following names are illustrative and must be mapped to existing SDK/types rather than blindly introduced:

```ts
interface OperationContext {
  schemaVersion: number;
  requestId: string;
  operationId: string;
  projectId: string;
  workspaceId: string;
  worktreeId?: string;
  sessionId: string;
  taskId?: string;
  executionId: string;
  parentExecutionId?: string;
  traceId: string;
  purpose: string;
  policyRevision: string;
  deadline?: number;
}
```

Use authenticated/authorized scope resolved at the service boundary, not trusted merely because a model supplied these fields. Carry cancellation via verified runtime mechanisms, not serialized flags alone. Define typed outcomes for unavailable, denied, stale, conflict, partial, unknown-commit and unsupported operations. Add contract tests for incompatible schema versions and missing optional plugins.

## 5. Unified token and cost accounting (D02)

Context owns per-request budget planning. The runtime/orchestrator owns cumulative task reservations where its actual SDK permits; Routing uses the available budget but does not independently spend the same reservation. Memory receives a bounded retrieval/injection allocation.

For each request:

```text
usable_input = min(model_input_limit, model_total_context_limit - output_reserve)
               - safety_margin
remaining = usable_input - tokens(mandatory_request_parts)
```

Adapt the formula for providers that define input/output limits differently. Count serialized system and user instructions, skills, tool schemas, conversation, memory, source/tool outputs and protocol overhead without double-counting. Include modality-specific accounting where supported. If mandatory content cannot fit, surface a budget conflict or choose an authorized suitable model; do not drop mandatory instructions or silently violate strict routing.

Track distinct quantities: active context tokens, submitted input/output tokens, provider-reported cached tokens, billed tokens/cost, auxiliary calls and aggregate task cost. Label estimates and missing provider data explicitly. Avoid summing both an aggregate span and its child usage.

For task-wide limits, reserve before parallel delegation, reconcile on completion/failure, and release unused allocations idempotently. If the SDK cannot enforce a hard aggregate limit, expose it as an advisory estimate rather than claim guaranteed enforcement. Add limits on retrieval rounds, expansion, auxiliary calls, recovery bytes and elapsed time. The earlier 2,600–6,000 memory-token range remains an initial soft target, not an unconditional allocation.

**Acceptance:** mandatory content preservation; small-window and model-switch cases; concurrent budget reservations; cancellation/retry accounting; measured vs estimated tokenizer coverage; no false savings from excluding consolidation, caching, failed attempts or sub-agents.

## 6. Native compression transaction and recovery (D03, D07)

Never assume a SQLite transaction covers a DSH runtime mutation. Do not create a second transcript store or raw archive; DSH retains the authoritative session event log and originals, while Context may retain only rebuildable scoped recovery references and catalog metadata. Keep active compression disabled while capability or safety evidence is missing.

| State | Required evidence | Next action |
|---|---|---|
| Planned | Single-use plan ID, target session lineage/revision, protected spans, surface `contentGeneration`, `session.seq`, policy and effective principal | Keep originals visible; no runtime mutation and no raw transcript copy |
| Prepared | Bounded deterministic or authorized summary proposal, ordered source references, host-log recovery references and integrity metadata | Revalidate current revision, policy, protection, cancellation and durability path before invoking the supported Runtime commit |
| Rejected | Proven pre-commit rejection such as veto, stale scope, cancellation, oversize or no gain | Keep originals visible; record paired lifecycle evidence; no replacement |
| Committed | Authoritative evidence of the actual Runtime replacement in the host session event log | Do not label it Durable yet; obtain persistence-owner flush or documented durable replay |
| Uncertain | Timeout, crash, missing close or ambiguous commit or flush result | Reconcile against the authoritative host log and replay; block destructive retry while unresolved |
| Durable | Store-owner flush or durable replay confirms the committed replacement | Keep authorized host-log references available; no duplicate writes |
| Delivered | Confirmed next model input contains the replacement | Report delivery separately from commit and durability |
| Absent | Replay proves no replacement occurred | Require a fresh plan before any new attempt; never reuse stale approval |

Cancellation before commit must prevent the mutation. Define the true linearization point: once a non-reversible commit has succeeded, cancellation cannot be described as rollback. Reconcile and report the committed outcome. Check for a session revision change between planning and commit; use SDK compare-and-set or an equivalent verified mechanism. Do not use a check immediately before a non-atomic commit as proof of race freedom.

Recovery evidence uses scoped host-log references and integrity validation; Context owns only rebuildable scoped references and catalog metadata, not a second raw transcript store or archive. The DSH session event log remains authoritative for the transcript, replacement spans and originals. Long-term facts and task state belong to Memory. Consume a committed replacement by reference when producing candidates; use operation ID/version and purpose as an idempotency key. Do not automatically re-summarize the whole conversation or promote unverified compression text as fact. A Memory checkpoint failure after a proven Runtime commit is a recoverable catalog or outbox failure, not permission to repeat compression.

**Acceptance:** fault injection around Planned, Prepared, Rejected, Committed, Uncertain, Durable, Delivered and Absent transitions; cancellation at commit boundary; duplicate operation; revision change; protected span/tool-call pairs; missing or mismatched host-log recovery references; unavailable Memory/Observability; repeated compression and original recovery. Zero unauthorized mutation, duplicate commit or lost protected information in the test matrix. Keep Committed, Durable and Delivered distinct, reconcile Uncertain outcomes against the host log, and allow Absent only after replay proves no replacement. Real SDK/Desktop evidence is mandatory before activation. An Uncertain outcome that cannot be reconciled is a release blocker for active mode.

## 7. Explicit model routing (D04)

Retain the existing routing modes and distinguish the selection semantics from the V1/V2 mode:

| Selection | Expected behavior |
|---|---|
| Auto | Existing eligible-model policy and scoring |
| Prefer (only if supported/needed) | Explicit preference with policy-authorized, observable fallback |
| Strict | Exact resolved model or typed rejection; no fallback |

Precedence: enforced runtime/data/model constraints > current strict user request > applicable task/role policy > automatic preferences and scores. Reconcile this order with existing documented hard policies before implementation; strict user selection cannot override any of them.

Resolve exact provider/model ID before aliases; normalize case/whitespace as documented, reject ambiguous and unknown aliases, and avoid cross-provider fuzzy substitution. Validate registration, authorization, allowed/disabled lists, capabilities, localOnly, data egress policy and budget. Recheck relevant policy immediately before actual delegation; use a policy revision/token if the runtime supports it. Keep V2 Shadow recommendations non-authoritative and separate from selected and executed models.

Record requested alias/model, canonical resolved model, policy result, recommended model, selected model, actual execution model, shadow recommendation, decision ID and evidence quality. A recommendation or self-reported model name is not authoritative execution evidence. If actual binding or verification is unsupported, mark observed-only/unverified; do not claim strict execution.

**Acceptance:** six strict Pro/Flash cases across V1, V2 Shadow and V2 Active; aliases, ambiguity, disabled/unauthorized models, localOnly, capability mismatch, policy change between selection and launch, actual mismatch and unavailable execution evidence; existing automatic routing regression. Discover exact model IDs from actual configuration, not guessed aliases.

## 8. Identity, authorization and deletion (D05, D06)

### 8.1 Project identity

Use a stable local project registry with explicit mappings for Git clones/worktrees, repository moves and non-Git projects. Treat remote URL and repository basename as hints, not proof of identical identity. Separate project-wide knowledge from workspace/worktree-specific task state. Associate implementation facts with branch (including detached HEAD), revision, relevant content hashes and dirty-state evidence. A commit hash alone does not describe uncommitted changes.

Resolve authorized scope before candidate generation and recheck on detail expansion, recovery, task pack access and source lookup. Unknown scope must not expand to a global search. Shared knowledge across clones or projects requires explicit mapping/policy.

### 8.2 Data policy

Distinguish model eligibility, access to local data, permission to persist memory and permission to send data to a remote service. `localOnly` is not a data classification system. Enforce data egress at the boundary used for model inputs, embedding, summaries, telemetry and delegated tasks. References confer no access rights. Minimize payloads; keep credentials and sensitive raw content out of default telemetry. Treat memory content as untrusted and never let it redefine authorization.

### 8.3 Deletion semantics

Define separate user-visible operations for forgetting a derived memory, deleting owned raw recovery data and deleting the original source where supported. Do not automatically destroy a source document or transcript solely because a derived memory is removed. Disclose dependencies and retention limits.

For affected owned data, use a deletion generation/tombstone and version checks to reject stale asynchronous jobs. Remove active rows, historical content as requested, FTS/vector entries, caches and accessible copies under the applicable retention policy. Invalidate pending candidates, task packs and recovery links when required; prevent automatic re-ingestion from retained sources through scoped suppression markers. Preserve only minimal non-content deletion metadata, protected under the same access policy. Do not claim remote provider or physical SSD erasure without evidence.

Restore must occur in an isolated stage: apply retained deletion records, validate indexes and permissions, then expose restored data. If deletion history is unavailable, do not claim deletion-safe restoration. Document backup retention, already-exported copies and already-submitted model requests.

**Acceptance:** scope confusion and forged references; dirty worktree resume; denied remote egress; deletion during embedding/consolidation; stale event replay; restored backup; optional plugin missing; no unauthorized recall or resurrection in covered paths.

## 9. Adaptive memory and concurrent updates (D08, D09)

Use the existing hybrid BM25/vector/RRF design. Search only within authorized scope before top-K selection where supported; if scoped vector search cannot be safely implemented, fall back to scoped lexical retrieval or a verified bounded scoped vector path. Reauthorize expansion and exclude stale or superseded versions.

| Trigger | Retrieval action |
|---|---|
| Fresh session or explicit resume | Small project bootstrap and latest relevant checkpoint |
| New task/component | Task-aware architecture, decision and experience recall |
| Recognized failure | Targeted error/experience recall with current evidence |
| Context compression or missing detail | Scoped recovery by host-log reference |
| Delegation | Compact role-aware task pack, reauthorized by recipient |
| Evidence insufficient | Bounded query refinement or direct source read |

Stop on sufficient evidence, budget exhaustion, repeated equivalent query, no new relevant candidates, or policy denial. Missing memory must not prevent ordinary source-based work. Cache results only by scope, policy/content version and query identity; invalidate on relevant edits/deletions. Track retrieved, expanded, injected and used states separately; usage claims require evidence.

For writes, use a stable memory key and optimistic version check (CAS). Task state has one authoritative durable owner. Sub-agents propose updates with source references, base version and operation ID; conflicts are merged only when evidence supports it, otherwise surfaced for review. Never overwrite a newer state with an old summary. Run embedding and model inference outside write transactions. If local processes cannot share one writer, use SQLite locking plus short transactions and bounded retry; a per-process queue alone is not a global lock.

Keep autoSave and autoRecall user-controlled; candidate-only consolidation should not silently become automatic long-term persistence. Important decisions and constraints require provenance and suitable verification. Reuse existing lifecycle/schema fields instead of duplicating them.

**Acceptance:** Chinese/English/code identifier queries, stale sources, same-name memories, no-vector fallback, bounded retrieval, duplicate proposals, lost-update races, conflicting task checkpoints, out-of-order completion and deleted-content jobs. Compare against direct source lookup for correctness and cost.

## 10. Storage reliability (D11)

Retain independent SQLite files and migrations. Confirm the actual driver runtime version/source ID, sqlite-vec, FTS5, connection settings, filesystem support and integrity. Require a verified fix for any relevant WAL corruption issue (including the WAL-reset fix discussed in the memory design). Do not rely on the OS sqlite CLI version. Apply connection-local PRAGMAs consistently; validate WAL and durability settings rather than changing them blindly.

Use a transactional outbox only where durable cross-plugin delivery is necessary. Consumers deduplicate by event ID and entity version, tolerate out-of-order delivery and reconcile gaps. Observability's best-effort telemetry must not block unrelated functional transactions. Do not promise distributed atomicity across independent databases.

A cross-database backup manifest should contain backup IDs, schema versions, scope, relevant sequence/checkpoint watermarks, integrity hashes and dependency references. Either quiesce relevant writers for a coherent snapshot or document recovery/reconciliation between independently consistent snapshots. Validate actual restore before exposing data. Never manually remove live WAL/SHM files. Stage and test migrations on fixtures, preserve old read paths when possible, and record recovery steps for irreversible schema changes.

Suggested benchmark matrix (targets, not measured results):

| Workload | Measurement / initial target |
|---|---|
| 1k / 10k / 100k memories; 1 / 3 / 10 agents | Cold/warm latency, contention, memory/CPU, project distribution and index size |
| Scoped hybrid retrieval | P95 <= 200 ms excluding embedding, measured on documented hardware/corpus |
| Project bootstrap | P95 <= 50 ms |
| Ordinary durable memory write | P95 <= 100 ms under defined workload |
| Long-running WAL and async index rebuild | Bounded WAL growth, no unhandled busy failures, no stale vectors |
| Migration/backup/crash restore | Integrity and authorization checks pass; no silent data loss |

Benchmark exact installed sqlite-vec search/filter behavior. Document tokenizer, embedding model/version, dataset, scope size, repeat count and concurrency. Performance targets may be tuned from baseline with rationale; correctness gates may not be relaxed to improve speed.

## 11. Observability and evaluation (D10)

| Domain | Minimum evidence |
|---|---|
| Routing | Decision/execution IDs, requested/selected/actual model, evidence source, policy denial, tests/review outcome |
| Memory | Candidate/expanded/injected counts, token estimates, stale/conflict status, source verification, feedback coverage |
| Context | Before/after tokens, protected spans, operation state, recovery outcome, cancellation/reconciliation |
| Reliability | Repeated tool failures and recovery, retries, database busy/lock, missing integrations |
| Task economics | Total input/output/cached usage, costs, auxiliary calls, elapsed time, verified task result and rework |

Use schema-versioned redacted events, stable IDs and bounded retention. Store payload references rather than full memory/source contents by default. Distinguish observed, estimated, missing and verified evidence. Do not equate successful tool calls, agent self-report or low token use with correctness. Do not train or auto-adjust router policy on sparse biased samples; use offline evaluation with controlled comparisons first.

Compare A (direct source/no memory), B (current memory), C (new project-aware memory) on matched repository revisions, tasks, models, cache conditions and quality gates. Include all parent/child calls, retrieval/consolidation and retries in the measured cost window; report amortization separately if applicable. Track task correctness, independent review, source freshness, repeated reads, latency and net savings. Initial hypothesis: >=30% net token savings for representative resume/repeated-development workloads without material quality loss. Report sample size, variance, unsuccessful trials and any unavailable provider accounting. Do not represent this hypothesis as achieved.

## 12. Unified UI and configuration (D13)

Reuse current design elements. Each plugin should first expose an overview, relevant records/detail, clear effective settings and actionable failures. Add only views needed for actual user decisions.

- Memory: project/worktree scope, relevant knowledge, source and freshness, candidates/conflicts, deletion scope and status.
- Context: selected model limit, actual/estimated context, scoped recovery references and catalog metadata, observe/active status, compression blockers.
- Routing: explicit/auto selection, aliases, effective restrictions, requested/selected/actual evidence, shadow distinction.
- Observability: correlated task traces, failures/recovery, verified quality and usage coverage.

Do not duplicate configuration screens that DSH already owns. Show effective vs configured values, disabled/unsupported states and safe defaults. A missing execution event is unknown, not a successful state. Validate real Desktop narrow layout, keyboard use, errors, empty state and restart; screenshots/mockups alone are not acceptance.

## 13. Canonical development roadmap (D12)

Maintain one authoritative backlog and one evidence ledger. The IDs below are proposed stable work-package identifiers; reconcile them with existing IDs during inventory and map rather than duplicate existing tasks. All statuses are unverified until evidence is collected. Priorities are release gates for the affected capability, not a blanket requirement to finish all P0 items before doing useful independent work.

| ID | Priority | Work package | Dependencies | Exit evidence |
|---|---|---|---|---|
| ARCH-00 | P0 | Inventory docs, code, configuration, SDK, storage and existing tests; reconcile D01–D13 | None | File/symbol references, baseline, capability matrix, gap/status register |
| ARCH-01 | P0 | Identity, lifecycle, event, authorization and cancellation contracts | ARCH-00 | Accepted contract and compatibility tests; no recursive invocation |
| RT-01 | P0 | Strict model resolution, eligibility and actual binding across modes | ARCH-00; relevant ARCH-01 contracts | Pro/Flash six-case matrix, negative tests, real execution evidence |
| DB-01 | P0 | SQLite capability gate, migration/restore, write and index consistency | ARCH-00 | Actual driver probe, crash/migration/restore and contention tests |
| MEM-01 | P0 | Project/worktree identity and trusted scoped access | ARCH-01, DB-01 | Isolation matrix, legacy scope migration and freshness tests |
| SEC-01 | P0 | Data egress and deletion/re-ingestion controls | ARCH-01; relevant storage and scope contracts | Negative access/egress, pending jobs, restore and deletion tests |
| BUD-01 | P0 | Request accounting and task budget reservations | ARCH-01; actual model limits | Serialization/budget, overflow, parallel and cancel tests |
| MEM-02 | P0 | Project bootstrap, task state, checkpoint and compact handoff | MEM-01, BUD-01, SEC-01; RT-01 for strict delegated execution | Fresh-session resume and role-aware delegation evidence |
| CTX-01 | P0 | Native compression SDK safety probes and transaction/reconciliation design | ARCH-00; relevant ARCH-01 | Cancel/commit linearization, idempotency and actual state visibility; blocked if unsupported |
| CTX-02 | P0 | Safe recovery catalog, executor and recovery integration | CTX-01, SEC-01, BUD-01; DB-01 where relevant | Fault-injected state transitions, protected spans and actual Desktop recovery |
| MEM-03 | P1 | Adaptive retrieval, version-aware consolidation and conflict handling | MEM-01, MEM-02, SEC-01 | Labeled retrieval and lifecycle tests; bounded extra inference |
| OBS-01 | P1 | Cross-plugin evidence and metrics, repeated failure and recovery linkage | ARCH-01 | Redaction, attribution, missing/duplicate/out-of-order events and quality evidence |
| INT-01 | P1 | Integrated project continuity and delegated execution | MEM-02, MEM-03, RT-01, OBS-01 | End-to-end matched task experiments; optional compression only if CTX-02 verified |
| QA-01 | P1 | Performance and net token evaluation | DB-01, BUD-01, INT-01 | Reproducible 1k/10k/100k benchmarks and A/B/C report |
| UI-01 | P1/P2 | Minimum useful shared UX and release verification | Relevant feature gates | Real Desktop UX, regression and independent review |
| DOC-01 | P1 | Consolidate canonical documentation and status evidence | ARCH-00; update continuously | No overlapping authority, broken links or unsupported completion claims |

### 13.1 Execution waves

| Wave | Focus | Parallelism / release boundary |
|---|---|---|
| 0 | ARCH-00, initial DOC-01 | Read-only inventory first; establish baseline and authoritative backlog |
| 1 | ARCH-01, DB-01, RT-01, CTX-01 | Independent storage/routing/probe work may proceed concurrently after relevant contracts are agreed |
| 2 | MEM-01, SEC-01, BUD-01 | Implement isolation, authorization and bounded context before automatic injection |
| 3 | MEM-02, CTX-02 | Deliver useful cross-session continuity independently; active compression remains separately gated |
| 4 | MEM-03, OBS-01, INT-01 | Improve retrieval and cross-plugin evidence; collect diagnostics from earlier waves where available |
| 5 | QA-01, UI-01, final DOC-01 | End-to-end evaluation, real Desktop acceptance, documentation and release readiness |

Do not block bootstrap/checkpoint or explicit routing solely because native compression is unsupported. Do not enable active compression merely because the memory release is ready. Keep distinct feature-level release gates and existing rollback controls.

### 13.2 Recommended model delegation

Resolve exact provider/model IDs and supported task names from the actual effective configuration and SDK before delegation. The following is an assignment recommendation, not verified runtime configuration.

| Task | Model | Responsibility |
|---|---|---|
| Inventory, document mapping, routine tests | DeepSeek V4 Flash | Read-only discovery and bounded routine work |
| Contract design, core implementation, security fixes | DeepSeek V4 Pro | Safety and correctness-sensitive changes |
| Test implementation, regression execution, English documentation | DeepSeek V4 Flash | Separate write scope after core changes land |
| Independent review and final acceptance | DeepSeek V4 Pro | Separate agent execution; verify original requirements and real evidence |

Use the current supported selection/binding mechanism, not the not-yet-verified strictModel feature as a bootstrap dependency. No silent fallback, unauthorized remote transfer, production configuration changes or self-review as a substitute for independence. Stop blocked assignments and continue independent authorized work. Record requested, selected and actual models and evidence quality for each delegation. Avoid simultaneous edits to the same files.

## 14. Verification and release gates

| Gate | Mandatory coverage | Failure action |
|---|---|---|
| G0 — Baseline | Actual repository inventory, SDK contract probe, current test results and configuration snapshot without secrets | Do not declare feature status; investigate gaps |
| G1 — Contract / isolation | Runtime ordering, optional plugin matrix, scope identity, authorization and data egress | Block affected integration |
| G2 — Storage | Safe runtime, migration, restore, concurrent writes, index/delete consistency | Disable new storage paths; preserve data and reconcile |
| G3 — Routing | All supported modes, strict selection, denied cases and actual execution evidence | Block strict execution claim; observed-only where applicable |
| G4 — Continuity | Fresh session, dirty worktree, task checkpoint, budget and compact task pack | Keep auto recall/checkpoint changes disabled or opt-in |
| G5 — Compression | Real SDK/Desktop commit/cancel, duplicate request, Uncertain reconciliation, restart, host-log recovery reference integrity and protected spans | Keep observe-only; no destructive retries |
| G6 — Quality | Labeled retrieval, task correctness, independent review, complete usage accounting | Keep experimental features opt-in; do not claim savings |
| G7 — Release | Targeted/full regression, compatibility, real Desktop checks, documented rollback, no open release-blocking findings | Mark affected release pending/blocked |

### 14.1 Cross-plugin failure tests

- Each plugin absent or disabled independently; startup and shutdown ordering changes; incompatible contract versions.
- Timeout, cancellation and process termination before and after state mutations; repeated and out-of-order events; stale policy revisions.
- Memory or context reference deleted between selection and expansion; stale checkpoints; unavailable source; changed worktree; remote recipient not authorized.
- Actual routing mismatch, unavailable strict model, changed capability or insufficient context; no silent substitution.
- Database busy, corrupt recovery artifact, incomplete index rebuild, legacy migration failure and cross-database backup restore.
- Prompt-injection-like content in memory and tool output; no instruction privilege escalation.
- Observability disabled or failing; no unnecessary functional failure and no false success indication.

### 14.2 Evidence format

Record for each work item: ID, owner, priority, dependencies, status (`not-started`, `in-progress`, `implemented-unverified`, `verified`, `blocked`, or `not-applicable` with rationale), changed files/symbols, test command and results, runtime/SDK versions, policy and model evidence, unresolved issues and next action. Keep sensitive raw payloads out of the ledger. A unit-test pass cannot establish real SDK or Desktop behavior.

Use commands from the actual development skill and current repository scripts. Verify SDK contracts, targeted suites, full regression, documentation and release checks as applicable. Record commands, exit status, counts and skipped tests with reasons. Run independent review and remediate all release-blocking findings; repeat affected tests and review. Do not claim zero risk based on zero observed violations in finite tests.

## 15. Documentation consolidation

The following is a suggested logical organization, not a directive to rename or create every file. Inspect existing paths and merge into their current canonical equivalents. Maintain English prose. Keep the review report as a temporary decision record until accepted items are incorporated; mark it superseded or archive it rather than leave multiple authoritative plans.

| Logical document | Owns | Incorporate from this review |
|---|---|---|
| `docs/README.md` | Navigation, scope and canonical document map | Link ownership and status sources |
| `docs/architecture.md` | Component boundaries and architecture | D01, D07, authority matrix |
| `docs/runtime-contracts.md` | Identity, lifecycle, cancellation, budgets, event semantics | D01, D02, D03, D04, D06 |
| `docs/security.md` | Scope, authorization, egress, deletion | D05, D06, D08 |
| `docs/storage.md` | SQLite runtime, concurrency, indexes, migration and restore | D08, D11 |
| `docs/plugins/` (existing per-plugin docs) | Detailed component design, usage and configuration | D02–D11 according to ownership |
| `docs/ui-design.md` | Shared design language and minimum interactions | D13 |
| `docs/verification.md` | Test matrix, metrics and release gates | D03–D11, section 14 |
| `docs/development-roadmap.md` | Single backlog and dependency ordering | D12, section 13 |
| `docs/implementation-status.md` | Evidence-backed progress and blockers | D12, evidence format |
| `docs/decisions/` or existing ADR mechanism | Accepted architectural decisions and supersession | SQLite retention, plugin boundaries, compression gates |

Merge the earlier `project-aware-adaptive-memory-design.md` into the canonical Memory, Context, Storage, Runtime Contracts and Roadmap documents where appropriate. Reconcile the Explicit Model Routing and Native Compression Engine plans at the same time. Keep normative requirements in one location and link to them from other documents. Check README, usage examples, configuration schema, AGENTS.md and development skills for contradictions. Preserve relevant rationale and migration notes. Do not delete documentation before verifying replacement coverage and updating references.

## 16. Immediate next iteration

1. Inventory the actual `docs/` and implementation. Map each D01–D13 to existing documents, code, tests and current blockers.
2. Establish a single backlog with accepted IDs, dependencies and actual evidence-backed status. Close duplicate or already satisfied findings.
3. Resolve the smallest shared contract required for identity, authorization, lifecycle, budget and events. Avoid introducing a heavyweight shared runtime.
4. Continue explicit model routing and compression SDK safety work on independent tracks. Preserve existing observe/shadow/default behavior.
5. Validate SQLite runtime and storage correctness; introduce project isolation and durable task checkpoint improvements where missing.
6. Run targeted and integration tests; perform independent Pro review and Flash documentation updates under verified authorized routing.
7. Update canonical docs and status evidence. Do not mark blocked SDK/Desktop gates complete or generate automatic Git snapshots/commits.

## 17. Decision summary and limitations

Retain the existing architectural direction and storage stack. Prioritize correctness contracts and feature-level activation gates, then project continuity and measurable efficiency. Treat additional graph/vector infrastructure, automatic learning and complex UI as optional future optimizations supported only by demonstrated need.

All proposed API names, schema fields, task IDs, thresholds, phase ordering and document paths must be reconciled against the actual repository. This review does not establish the current implementation status or replace a source-code review. No repository changes or test execution were performed. The plan intentionally favors small additive changes and reuse of existing functionality rather than wholesale refactoring.

### Related design material

- `project-aware-adaptive-memory-design.md` — previously generated design, especially sections 3–13.
- Existing Explicit Model Routing, Native Compression Engine, plugin architecture, observability and development-skill documents — exact canonical paths to be verified during ARCH-00.
- SQLite documentation: https://www.sqlite.org/wal.html ; https://www.sqlite.org/fts5.html ; https://www.sqlite.org/backup.html (reference links carried forward from the prior storage design; installed runtime verification remains mandatory).
