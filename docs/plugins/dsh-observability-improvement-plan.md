# DSH Observability — Improvement Design and Implementation Plan

Current repository mapping: [Progress reconciliation](progress-alignment.md). This proposal remains subordinate to the canonical roadmap and dated implementation evidence.

**Date:** 2026-12-14 · reviewed against the checkout's UI documents and clients 2026-12-15
**Status:** Proposal. **Not authoritative.** [ui-design.md](ui-design.md#observability) and [observability.md](observability.md) describe the current Observability behavior and win on any conflict. Work-package IDs below are proposed and are not in the canonical [roadmap](../roadmap.md). Merge accepted parts into the canonical documents and then retire this file ([section 13](#13-rollout-rollback-and-documentation)).
**Scope:** `dsh-observability` with optional integrations for `dsh-memory`, `dsh-context`, and `dsh-model-routing`
**Companion:** [Observability UI prototype](dsh-observability-ui-prototype.html): a standalone, **non-authoritative synthetic reference** (invented records, no network). It is not the current Desktop UI and not acceptance evidence. The cross-plugin companion is [dsh-core-plugins-ui-design.md](dsh-core-plugins-ui-design.md).

## 1. Executive summary

Evolve Observability from a request and tool log into a lightweight **Agent Execution Intelligence** capability. The primary unit of analysis should be a logical development task, not an isolated model call. Prioritize correct lifecycle accounting, task-level traces, actionable failure episodes, inefficient execution signals, and cache-aware token/cost analysis. Use evidence from the other plugins to evaluate quality, but do not turn the observer into a runtime controller.

Retain local SQLite, optional plugin integrations, and the existing Desktop design language. Do not introduce an external collector, distributed database, always-running diagnostic LLM, or automatic policy tuning. Ordinary telemetry failures must not block functional execution; security and routing enforcement must remain in the responsible runtime path.

### Evidence and scope limitations

This plan consolidates the preceding design review and the companion Architecture Consolidation and Project-aware Adaptive Memory documents. The 2026-12-15 review compared only this plan's UI sections with the [Desktop UI design](ui-design.md#observability) and the [Observability client](../../dsh-observability/client.js). The backend schema, SDK hooks, effective configuration, actual database and a running Desktop were not re-inspected for this plan, so treat storage, capture and cost statements as proposals until the inventory step (`OBS-01.0`) maps them to source and tests. The checkout already provides capture, a trace view and a reliability card, so close verified items with evidence instead of rebuilding them. The [evidence register](implementation.md) records that a [replay fixture](../../dsh-observability/test/observability.test.js) reproduces a 23-attempt population (nine completions, 11 failures, two cancellations, one unsettled record) and that the historical three-versus-eleven trace discrepancy still needs matched host evidence. This suggests a reconciliation investigation, not proof that eight errors were dropped: populations and semantics may differ. Do not hard-code these figures in the product or claim current regression status from them.

Before implementing, map every proposal to actual files, symbols, tests and existing roadmap items. Reuse existing mechanisms and close already verified items with evidence rather than reimplementing them.

## 2. Goals and non-goals

| Goal | Outcome |
|---|---|
| Data correctness | Distinguish terminal state, unknown, attempts, duplicate and missing events |
| Task observability | Correlate parent/child work, model and tool calls, verification and rework |
| Diagnostics | Explain recurrent failures and evidence-backed recovery |
| Efficiency | Detect redundant operations and measure total task token/cost overhead |
| Cross-plugin quality | Evaluate routing, memory and context using independent evidence |
| Personal UX | Surface the next useful investigation in a few clicks |
| Local safety | Redact before storage, enforce scoped queries and bounded retention |

Non-goals: replacing DSH runtime; autonomous interruption or model switching; forcing other plugins to depend on Observability; full prompt/source capture; complex enterprise dashboards; automatic learning from sparse or biased results.

## 3. Architecture and ownership

```mermaid
flowchart TD
  R[DSH Runtime hooks] --> C[Capture adapters]
  M[dsh-memory] -. optional events .-> C
  X[dsh-context] -. optional events .-> C
  T[dsh-model-routing] -. optional events .-> C
  C --> N[Identity / redaction / normalization]
  N --> Q[Bounded ingestion queue]
  Q --> S[(Independent SQLite)]
  S --> L[Lifecycle and failure projections]
  L --> A[Local statistics and quality evaluation]
  S --> A
  A --> U[Desktop UI and diagnostic queries]
  A -. advisory feedback .-> T
```

Runtime owns actual execution and authoritative terminal evidence. Routing owns model policy and selection; Context owns compression and recovery; Memory owns recall, retention and deletion. Observability owns telemetry normalization, projections, analysis and their UI. It must not mutate another plugin's database or enforce authorization through an eventually consistent projection. Feedback is advisory and versioned. Shared runtime contracts should follow the canonical architecture design; do not create a second identity namespace or a mandatory fifth service.

### 3.1 Integration ordering

Capture actual events from supported SDK hooks. Perform policy-aware redaction before enqueueing, then deduplicate and persist. Update rebuildable projections from accepted events in a bounded transaction. Publish aggregate feedback only when evidence is sufficient. Suppress recursive instrumentation of observer maintenance, diagnostic queries and telemetry exports. Missing plugins report `not_available`, not zero events or healthy status. Capability detection must distinguish unavailable hooks from an empty dataset.

## 4. Identity, lifecycle and reconciliation

### 4.1 Correlation contract (illustrative)

```ts
type EvidenceKind = 'observed' | 'estimated' | 'verified' | 'unknown';
interface ObservationEvent {
  schemaVersion: number;
  eventId: string;
  producerId: string;
  producerSequence?: number;
  eventType: string;
  occurredAt: number;
  observedAt: number;
  projectId?: string;
  workspaceId?: string;
  sessionId: string;
  taskId?: string;
  executionId?: string;
  agentId?: string;
  traceId?: string;
  spanId?: string;
  parentSpanId?: string;
  requestId?: string;
  attemptId?: string;
  decisionId?: string;
  evidenceKind: EvidenceKind;
  attributes: Record<string, unknown>; // allowlisted per event type
}
```

Reuse runtime IDs when trustworthy; otherwise mark correlation as unresolved and preserve provenance. A task may span sessions and multiple executions; a session can contain several tasks. Do not equate task identity with trace identity. Attempts belong to a logical operation; provider retries, runtime retries and manual reruns must remain distinguishable. A span can be linked across traces where parenting is unavailable. Worktree/revision and policy revision are required when relevant to verification. Never infer actual model identity solely from the requested or recommended model.

### 4.2 Request lifecycle

```mermaid
stateDiagram-v2
  [*] --> Pending
  Pending --> Running
  Pending --> Cancelled
  Running --> Succeeded
  Running --> Failed
  Running --> Cancelled
  Pending --> Unknown
  Running --> Unknown
  Unknown --> Succeeded: authoritative late evidence
  Unknown --> Failed: authoritative late evidence
  Unknown --> Cancelled: authoritative late evidence
```

- A missing terminal event becomes `unknown` after a bounded reconciliation interval, not automatically failed. Timeout is failed only with authoritative evidence of a terminal timeout. Preserve cancellation reason and scope.
- Deduplicate by stable event identity (including producer namespace if necessary). Use sequence/order evidence rather than wall time alone. Retain conflicting terminal evidence for reconciliation; do not silently overwrite with an arbitrary last event.
- Reconcile pending requests on restart against authoritative runtime state if available. If no runtime query exists, keep unknown and surface the coverage limitation. Late events may repair the projection; aggregate revisions must be consistent.
- Distinguish task result, model request result, tool result and attempt result. A failed attempt followed by a successful retry is not necessarily a failed task.

### 4.3 Reconciliation investigation

For the reported 23-request/3-trace-error sample, reproduce using the same time range, project/session filters, event versions and source snapshot. Compare request IDs and attempt IDs, inspect joins and missing terminal hooks, account for retries and cancellation, and classify unmatched records. Produce a reconciliation report with numerator/denominator, unknown count and evidence sources. Do not compare unrelated aggregate counts as if they were a conservation equation.

## 5. Task-level observability

Logical task → executions → agents → spans/events, with links to source sessions and evidence. Display parent/child execution and a waterfall; concurrent spans overlap rather than being concatenated. Sum call costs across unique billable attempts, but use task wall-clock duration instead of summing parallel spans. Store task outcome separately from request outcome:

| Outcome | Meaning |
|---|---|
| Running | Task is active according to runtime evidence |
| Completed | Execution ended; correctness not established |
| Verified | Required task-specific acceptance evidence is present |
| Failed | Authoritative task failure |
| Blocked | Required dependency or gate prevents completion |
| Cancelled | Task cancelled |
| Unknown | Insufficient terminal evidence |

Verification evidence should use stable non-sensitive test IDs or labels, exit status, repository revision, independent-review finding disposition and user acceptance where relevant; it should not embed raw command text. Keep raw commands, paths, prompts, arguments and payloads out of trace and telemetry attributes. A sanitized exact command may remain in dated implementation verification records, not in telemetry. A self-report or successful tool call is not independent evidence. Task summaries should show coverage, tests, unresolved failures, actual model bindings and rework. Allow drill-down from task to request, failure episode or correlated memory/context operation without copying raw source or prompts.

## 6. Usage, cache and cost accounting

Store original provider usage (allowlisted numeric fields), normalized semantics, adapter/version, attempt ID, source, and timestamp. The normalized record distinguishes total input, cached read, uncached input, cache write, output, reasoning (subset vs separate), usage completeness and cost provenance. Unsupported metrics are null/unknown rather than zero. Avoid adding cached reads or reasoning twice when already included in totals. Where provider semantics differ, use a provider-specific adapter and record its normalization rule. A cumulative streaming usage update is not a new billable attempt.

Use reported provider costs when present; otherwise estimate from a versioned price table with model, provider, currency, effective date and cache rates. Preserve reported and estimated costs separately and never sum both for the same attempt. Unknown pricing or incomplete usage must remain visible. Aggregate known costs with coverage; do not label them as full totals when coverage is incomplete.

### 6.1 Context attribution

Separate the single-request context window estimate from cumulative API usage. Attribute system/skills, conversation, memory, source, tool output and other input with mutually exclusive categories. If the actual serialized payload is unavailable, classify using a supported local estimate and mark the result `estimated`. Do not persist payload text merely to count tokens. Track repeated sends, cache hits, retries, classification, summaries and memory consolidation across parent and child agents. Auxiliary tags and retry tags may overlap; use disjoint reporting partitions or clearly labeled subsets.

### 6.2 Net benefits

`net_token_savings = (baseline_total - optimized_total) / baseline_total`, where both totals include all unique main/child/auxiliary model calls in the same task window. Local embedding compute is reported as latency/resource overhead, not fabricated billable tokens. Compare net cost separately because model and cache pricing differ. For example, 180k baseline vs 105k main + 8k auxiliary gives 37.2% token savings; this is a synthetic demonstration, not a measured result.

Use matched A (no memory), B (existing behavior), C (project-aware) tasks on the same revision, model and quality gates with controlled cache conditions. Include failed runs, repeated trials, sample count and variance; show unknown accounting coverage. The parent design's 30% median token reduction is a hypothesis for repeat/resume tasks, not a release claim.

## 7. Failure episodes and inefficient execution

Group errors using stable scope, operation identity, normalized error class and a privacy-safe fingerprint; use bounded temporal windows only as supporting evidence. Explicit retry lineage is stronger than temporal proximity. A success with different parameters is recovery only when the intended operation and outcome match. Do not merge different agents, projects or unrelated attempts solely because error strings match.

Episode states: `open`, `recovered`, `superseded`, `expired`, `cancelled`, `unknown`. Keep original failures, attempts, recovery evidence and time to recovery. Differentiate observed symptoms from suspected root causes; include confidence and evidence references. User-facing diagnostic hints should be actionable (e.g. inspect effective `localOnly`, authorization or allowed models), not automatically modify configuration.

| Signal | Candidate detection | False-positive control |
|---|---|---|
| Repeated failure | Same normalized operation and failure signature | Scoped episode and retry identity |
| Redundant file read | Same file/version/range within task | Exclude verification after edits and independent review |
| Search loop | Repeated normalized intent without new results | Allow pagination, changed scope and distinct purpose |
| Edit/revert loop | Repeated change fingerprints and reversals | Exclude intentional rollback/experiments |
| Retry storm | Attempts exceed configurable short-window threshold | Separate provider backoff from agent retries |
| Recall loop | Same memory IDs/versions repeatedly expanded | Exclude new task, new source version or recovery need |
| Context thrashing | Repeated compression/recovery of same replaced spans | Consider context pressure and necessary recovery |
| Model switching | Multiple bindings per task without role change | Allow deliberate role-specific delegation |
| No progress | Repeated operations without verifiable state change | Never infer task failure solely from lack of edits |
| Duplicate agents | Overlapping task/file intent without coordination | Allow independent review and intentional comparison |

Start with deterministic rules and fixture-based precision checks. Findings are advisory, include confidence, threshold, scope, evidence and suppression reason. No automatic cancellation, model switches or code edits.

## 8. Cross-plugin quality evaluation

| Domain | Capture | Evaluate / caveat |
|---|---|---|
| Routing | requested/resolved/selected/actual, mode, decision and execution IDs, eligibility, usage | strict binding match with known execution evidence; unknown denominator separately; compare matched task types/complexity |
| Memory | candidate/expanded/injected IDs and versions, relevance, tokens, retrieval latency, stale/conflict flags, feedback | labeled Recall@K/Precision@K; utilization requires use evidence, not injection; scoped leak and stale retrieval gates |
| Context | before/after estimated tokens, protected spans, operation state, recovery attempts and cost | compression ratio only if comparable; protected content loss and corrupted recovery are hard gates; net task quality/cost |
| Reliability | lifecycle, episodes, missing hooks, dropped events, queue and SQLite health | known-state consistency, recovery accuracy, coverage and ingestion latency |
| Task | verification outcomes, duration, rework, usage | quality-adjusted cost and success; incomplete evidence stays unknown |

Routing feedback must include sample counts, task complexity, evidence quality and policy revision; selection bias prevents naive Pro/Flash rankings from proving superiority. Keep automated weight adjustment disabled by default. Memory and Context can operate without the observer. The observer may show compression as observe-only or unsupported; telemetry does not authorize active compression.

## 9. Storage, privacy and performance

Keep the independent SQLite store and reconcile names with existing schema. Logical records (not a mandatory list of new tables): immutable redacted `events`, rebuildable `request_attempts`, `task_executions`, `spans`, `failure_episodes`, `usage_records`, `evaluation_evidence`, `rollups`, and capture health metadata. Index by scoped timestamps, task/execution IDs, request/attempt IDs and normalized error signatures. Use unique event/attempt keys, versioned migrations and keyset pagination with stable tie-breaker. Use cursor snapshots or defined consistency semantics for scrolling while new events arrive.

- WAL and short bounded transactions; batch ingestion with limits on queue size, batch size and latency. Never perform model inference while holding a write lock. Verify actual SQLite runtime version and WAL safety before migration.
- Track accepted/persisted/duplicate/dropped/rejected events and pending queue depth; distinguish process-local counters from durable counts. Account for unclean shutdown as potentially incomplete coverage. Reserve capacity for terminal events if practical; still report losses honestly.
- Redact before persistence and before queueing, export and logging. Allowlist per event; exclude secrets, raw commands, paths, prompts, arguments, payloads, source, raw tool output and memory body by default. Use scoped identifiers/fingerprints rather than exposing full paths or arguments. Scope and authorization must be validated by the producer/query layer; telemetry is not a security enforcement authority.
- Rollups should be rebuildable from retained events and use explicit coverage/version metadata. When raw events expire, retain aggregate provenance, do not claim reconstructability. Deletion and restore must comply with the shared data policy and prevent re-ingestion. Backup via consistent SQLite API; test migrations, retention and restore. Telemetry fail-open does not imply authorization fail-open.

| Retention class | Proposed default |
|---|---|
| Raw normalized events / spans | 30 days |
| Failure episodes | 90 days |
| Task summaries | 180 days |
| Hourly / daily rollups | 90 / 365 days |
| Quality feedback | 180 days |
| Raw prompt, source and memory content | Off; not required |

All periods are proposed, configurable within policy, and need validation against existing configuration. Show effective settings and retention impact in the UI. Do not retain sensitive information through derived summaries or backups.

## 10. UI design and examples

Reuse the shared UI kit, host spacing, typography, colors, empty/loading/error states and Desktop bridge described in [ui-design.md](ui-design.md#shared-layout-and-interaction). The companion HTML is a standalone interaction prototype with deterministic synthetic records, client-side filters, English and Chinese labels and a **Simulated data state** switch (ready, loading, empty, error, denied, stale). It performs no network access, telemetry, mutation or model call, and it is neither production code nor a copy of the current Desktop UI. Its palette and viewport breakpoints are illustrative; production follows host variables and panel width. Screenshots are not included, and no figure in the prototype is a measurement.

### 10.1 Information architecture and current mapping

The prototype proposes six views. The checkout has four Observability views, so each proposal must be reconciled with the existing one before work starts.

| Prototype view | User question | Current counterpart (canonical) | Gap |
|---|---|---|---|
| Overview | What needs my attention? | **Overview**: range, model, capture health, Reliability card | Attention rows with direct drill-down are not verified in the client. |
| Tasks | What happened during a development task? | **Sessions**: workflow totals for a lead and direct children | No logical task entity across sessions; `OBS-01.4` would add it. |
| Traces | Which request or span caused this result? | **Traces**: root turns, task tree, span inspector | Prototype search and kind filters are simpler than the production trace tree. |
| Errors | What failed and was it recovered? | Tool failure trend panel and repeated-failure warnings in Overview and Sessions | Grouped episodes with recovery timelines are proposed (`OBS-01.5`). |
| Analytics | Is the system efficient and correct? | None | Token attribution and matched-task economics are proposals (`OBS-01.6`, `.7`). |
| Settings | What is actually enabled and collected? | **Capture status** (read-only) | Retention classes in the prototype are the proposed defaults in section 9, not current values. |

### 10.2 Overview — prioritized diagnostics

Show task count, verified outcomes (with denominator), known usage/cost, unresolved failures, unknown requests and capture health. An attention row links to relevant filtered records and its action carries an accessible name that includes the issue. Avoid a green global status when coverage is unknown. Show last update, data scope and synthetic or real evidence labels.

### 10.3 Tasks — development workflow and acceptance evidence

Task rows display outcome, model/call count, elapsed time and known cost. Detail shows a stage timeline, requested and actual model evidence, verification status and outstanding blockers. Never fill the actual model from the requested one: a running task with a request whose terminal evidence is missing shows the actual model as unknown. Independent review is a separate execution. Unknown evidence must remain visible. Keep source and memory content behind authorized source references rather than duplicating it into telemetry. The waterfall in the prototype shows illustrative positions, not measured span timing.

### 10.4 Errors — grouped failure and recovery

Group failures into episodes with evidence, status and attempts; provide a state filter, a bounded timeline and an actionable diagnostic. Distinguish hypothesis from confirmed cause. Do not show a fake successful recovery when evidence is missing. A trace links to its episode and an episode to its task so that investigation does not depend on matching IDs by eye.

### 10.5 Analytics — task economics and quality

Show provider usage coverage, cache accounting, input attribution, auxiliary overhead and matched-task savings. Separate measured, estimated and unknown values, and label the currency (the prototype's costs are illustrative USD). Report sample sizes and evidence coverage with quality comparisons; no model leaderboard without a meaningful matched cohort.

### 10.6 Traces and settings

Production requirements beyond the prototype: accessible focus and semantic labels, narrow-width layout, virtualized or paginated lists at scale, explicit loading/empty/error states, optional-plugin availability and no raw secret exposure. Actual Desktop bridge validation, light/dark theme matching, restart and disabled-plugin behavior are separate acceptance gates tracked in the [acceptance record](ui-design.md#acceptance-record).

## 11. Implementation roadmap and dependency mapping

The [Architecture Consolidation proposal](architecture-consolidation-review-and-improvement-plan.md) contains `OBS-01` for cross-plugin evidence and `BUD-01`, `ARCH-01`, `SEC-01`, `DB-01`, `QA-01`, `UI-01`. These IDs are not yet in the canonical [roadmap](../roadmap.md). Treat the following as proposed subordinate IDs under the existing observability workstream, not a second global roadmap. Reconcile with current IDs at inventory; retain existing verified work and update the canonical ledger only once.

| ID | Priority | Work package | Dependencies | Exit evidence |
|---|---|---|---|---|
| OBS-01.0 | P0 | Inventory, SDK hook and schema baseline | ARCH-00 | File/symbol/test map and coverage report |
| OBS-01.1 | P0 | Lifecycle and trace reconciliation | .0, ARCH-01 | Dedup/order/restart/missing-terminal tests |
| OBS-01.2 | P0 | Identity and usage normalization | .0, ARCH-01, BUD-01 | Unique-attempt accounting, provider fixtures |
| OBS-01.3 | P0 | Redaction, scope, queue health | .0, SEC-01, DB-01 | Secret fixtures, overload and isolation tests |
| OBS-01.4 | P1 | Task projections and evidence | .1, .2 | Multi-agent/multi-session task trace |
| OBS-01.5 | P1 | Failure episodes and efficiency signals | .1, .3, .4 | Recovery linkage and negative fixtures |
| OBS-01.6 | P1 | Cache-aware accounting and economics | .2, .4 | Complete/partial usage and pricing tests |
| OBS-01.7 | P1 | Routing/Memory/Context quality | .3, .4, .6; feature-specific contracts | Evidence coverage and matched task report |
| OBS-01.8 | P1 | Retention, rollups and query tuning | .3, DB-01 | Migration, retention, restore and load tests |
| OBS-01.9 | P1 | Task-oriented Desktop UI | .4–.8 as relevant, UI-01 | Real Desktop UX and bridge verification |
| OBS-01.10 | P1 | Release evidence and docs | Relevant gates, QA-01 | Independent review, regression, rollback |
| OBS-01.11 | P2 | Optional on-demand diagnostic model | .5, .7, SEC-01, RT-01 | Authorized, bounded, evidence-cited diagnostics |

Execution waves: (0) inventory; (1) data correctness and privacy; (2) task projections and failure/efficiency; (3) economics and cross-plugin evaluation; (4) storage tuning, Desktop UX and release. Independent read-only investigation, schema probes and fixture design may proceed in parallel. Do not require Memory or active Context Compression to be enabled before improving lifecycle diagnostics. Gate each integration independently; no speculative implementation of SDK hooks.

### Model delegation

Resolve actual configured model IDs and supported tasks from `dsh-model-routing`, `llm-pi-ai` and SDK before dispatch. DeepSeek V4 Flash: investigation, fixtures, routine test execution and English docs. DeepSeek V4 Pro: contract design, core lifecycle/usage/security implementation, critical fixes, independent review and final acceptance. Assign nonoverlapping file scopes, sequence dependent writes, preserve localOnly/authorization/data egress rules, and verify actual model binding. Follow the repository delegation rules in [AGENTS.md](../../AGENTS.md): call `select_subagent_model` with `strictModel` when a model is assigned (implemented in the checkout; see [Model Routing](model-routing.md)), use the returned provider and model unchanged, and stop on a null route instead of substituting another model. Stop blocked assignments and continue safe independent work. Do not create automatic Git snapshots or commits.

## 12. Verification and release gates

| Gate | Required tests / acceptance |
|---|---|
| Lifecycle | Duplicate, out-of-order, streaming failure, late terminal, cancel/timeout, restart, conflicting evidence; zero known-event double counts |
| Attribution | Cross-project/agent isolation, task retries, parallel execution, actual model vs requested; zero misattribution in seeded fixtures |
| Usage | Cumulative stream updates, partial usage, retry accounting, cache/read/write semantics, reasoning subsets, unknown pricing; zero double accounting in known fixtures |
| Privacy | Secret fixtures, raw payload exclusion, scoped queries/export, deletion and restore, queue redaction; zero observed leaks |
| Reliability | Queue overflow, disk full, busy database, observer missing/disabled; noncritical telemetry does not block tasks; dropped/unknown data visible |
| Diagnostics | True recovery, unrelated success, changed params, retries, independent review/repeated reads; no false recovery on negative fixtures |
| Quality | Labeled memory retrieval, protected context preservation, strict model binding, independent task verification; no quality claim without evidence |
| UI | Empty, loading, unknown, partial data, error, narrow width, theme, keyboard, restart, actual Desktop bridge; no misleading successful state |
| Release | SDK probes, targeted suites, full regression, independent review, migration/rollback rehearsal, current English docs |

Provisional performance targets, not measured results: 1 million normalized events plus realistic 10k/100k corpora, 10 concurrent agents, common bounded trace and overview query P95 <= 100 ms, ingestion hook overhead P95 <= 5 ms (excluding asynchronous persistence), zero unhandled busy errors in the test suite. Benchmark cold/warm caches, active writes, retention runs, time range, device and SDK/SQLite versions. Record coverage, sample count, latency distribution and dropped events; no claim of success based solely on a small synthetic test.

Use the actual repository's AGENTS.md, development skill and scripts for SDK, targeted, full, docs and release verification. Record sanitized exact commands in dated verification records, exit status, pass/fail/skip counts, changed files, runtime version, non-sensitive evidence and blockers. Keep raw commands, paths, prompts, arguments and payloads out of trace and telemetry attributes. The prototype and any screenshot of it are not Desktop acceptance. Mark missing real-runtime verification as pending.

## 13. Rollout, rollback and documentation

1. Read-only inventory and baseline; reconcile proposed IDs and existing schemas.
2. Add compatible normalized events/projections in shadow or read-only mode; compare old/new counts before changing UI defaults. Preserve original accounting provenance.
3. Enable feature-specific task views and diagnostics only after their correctness and privacy gates pass. Keep unverified integrations visibly unavailable.
4. Use consistent backup before migrations, test restore and forward recovery. Rollback disables new ingestion/projection paths and reverts to compatible readers; never silently discard or recreate user data. If schema downgrade is incompatible, stop and use the documented restore procedure with deletion reconciliation.
5. Merge normative design into existing Observability, runtime contracts, storage/security, UI and verification docs. Keep a single global roadmap/status ledger; map or archive this proposal once adopted.

## 14. Decision summary

Prioritize lifecycle correctness, task trace, efficiency diagnostics, net token/cost analytics and cross-plugin quality. Keep local SQLite and the four-plugin architecture. Use deterministic analysis by default, optional authorized diagnosis later. Do not increase instrumentation breadth until accounting and redaction are credible. This document and its prototype are design artifacts only. They change no source, test, profile or setting, and no production benchmark, model delegation or live Desktop acceptance was performed.
