# Long-session Context implementation plan

**Proposed · 14 December 2026 · DSH 0.3.0-rc.2 · checkout c59befb with local changes**

## Outcome and scope

A developer should be able to continue one conversation across repeated window limits, locate an earlier decision, restore exact evidence, reopen the session and continue at bounded cost. Demonstrate this first with a fixed coding workload. A larger configured window, estimated savings or a working tab alone cannot establish this outcome.

Target the DSH behavior of [billion-context](https://github.com/ranxianglei/billion-context) (source inspected at package version 0.1.219). Its [native integration](https://github.com/ranxianglei/billion-context/blob/main/src/agent/dsh-native.ts) connects to a proxy and registers the tool manifest. Its [client](https://github.com/ranxianglei/billion-context/blob/main/src/agent/dsh-native-client.ts) maps a conversation to a session page. Its [profile patch](https://github.com/ranxianglei/billion-context/blob/main/dsh.bundle.patch.yml) affects native compaction and retry policy. Pin the actual revision, manifest and effective settings before comparisons. Do not assume identical behavior across profiles. Multi-client launchers, upstream administration and general network interception are outside this DSH scope.

Start from the [existing design](context-redesign.md), [Context tab](context-ui.md) and [verified baseline](implementation.md#context-conversation-tab). The milestones below schedule that work. They do not enable an active mode.

## Architecture decision

The [native engine specification](native-compression-engine.md) defines the implementation path and release gates. Its N0–N4 and split N5a/N5b work packages refine the milestones below.

Use one compression owner per session, including automatic host compaction. Keep recovery independent of current pressure.

| Profile | Compression owner | Role of dsh-context |
| --- | --- | --- |
| Stock reference | DSH defaults | Absent. Measure ordinary host behavior. |
| Current default | DSH defaults | Observe or preview. Preserve the legacy prune fallback. |
| Optional offline comparison | Pinned billion-context in a separate disposable profile | Read-only observer. Use its verified tools directly. Do not register competing compression tools. |
| Native candidate | A verified DSH compaction engine with exclusive ownership | Plan, validate and execute selected changes under explicit opt-in. |

Start with the native feasibility probe. The external reference is optional and excluded from deployment. Isolate processes, credentials, synthetic logs and state directories. Inspect the effective preset, interception coverage, retry changes, actual tool names, session mapping and overflow behavior. If any other writer is active or ownership is unknown, block new plugin writes. Never silently switch engines mid-session.

The RC2 [agent loop](../../deepseek-harness/packages/core/agent-loop/src/agent.ts) derives and freezes model input from session history. The [stream listener](../../deepseek-harness/packages/llm/llm/src/index.ts) is read-only. The [regional implementation](../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts) can commit before a caller validates the summary. The [negative probe](context-redesign.md#active-safety-result) also found protected-result changes and partial commits. Do not patch fetch, mutate frozen inputs or use whole-surface pruning for selective work.

Prototype a separate opt-in implementation of the [compaction service](../../deepseek-harness/packages/compaction/compaction/src/index.ts) in a disposable preset. Require supported prepare, validate, commit, recovery and overflow handling. If public APIs cannot preserve those guarantees, document the missing host extension and keep native execution disabled. Do not change the reference checkout. Continue read-only search and reporting independently.

## Delivery sequence

| Milestone | Implementation and proposed locations | Exit test |
| --- | --- | --- |
| M0 · Establish ownership and baseline | Add `test/native-engine-sdk.mjs` and `eval/long-session.mjs` under dsh-context. Record versions, enabled preset services, owner, actual tools, meter semantics and host limits. Probe the native transaction boundary before active development. | Record fold and reopen evidence on disposable fixtures. Mark unsupported restoration and delivery as unverified. Reproduce the stock cancellation failure in a separate negative-control report, not as a permanent release failure. A blocked candidate must produce zero replacements. |
| M1 · Search and recovery | Add `engine/catalog.js` and `engine/search.js`. Extend [planner](../../dsh-context/planner.js) lineage tracking beyond its bounded scan using resumable full-log cursors and nested replacement links. Search authorized visible messages and summaries locally, then eligible retained originals on explicit request. Start with bounded keyword search. Add a rebuildable index only after profiling. | Recover 65/65 originals exactly across restart, including nested summary lineage. Find anchors older than 4,096 events. Deny deleted, redacted, stale, foreign-project, child and fork references. Enforce recorded work, result, memory/index and time bounds, cursor resumption and cancellation without blocking core steps. Keep unsupported media explicit. |
| M2 · Selective compression and exact reads | Add `engine/snapshot.js`, `engine/plan.js`, `engine/service.js`, `engine/transaction.js` and `engine/template.js`. Promote one closed span at a time. Start with deterministic excerpts and a source bookmark. Retain source lineage for later expansion. Verify exact paged reads here and full expansion in M3. | Verify actual delivered input before and after. Zero protected edits, orphan tool calls, duplicate commits or larger replacements. Exercise competing changes, cancellation and interrupted reopen. |
| M3 · Hierarchical summaries | Add `engine/summary.js` and `engine/restore.js`. Summarize completed work into source-linked leaves. Merge adjacent closed leaves into parent summaries under pressure. Keep reversible lineage, bounded depth and exact source retrieval. | Complete two levels of folding, expand a child and retrieve original proof. Reject invented approvals, dropped constraints, obsolete decisions and missing citations. Compare task quality and total cost with M2. |
| M4 · Long-session controls and reporting | Extend [status](../../dsh-context/status.js), [client](../../dsh-context/client.js) and Observability. Start snapshot instrumentation in M0. Deliver Overview, History and Compression using the shared kit. | Verify owner access, bilingual parity, narrow layouts, late responses, partial coverage and correct time-series joins. No raw evidence in UI or telemetry. |
| M5 · Provider rollout | Run paired evaluations per model, adapter and effective preset. Start with opt-in manual plans. Enable automatic planning only for passing combinations. | Confirm Desktop restart, fallback, rollback and ongoing task quality. Publish measured limits and open gaps per provider. |

M1 and the read-only parts of M4 can proceed after M0 even if the native writer is blocked. M3 depends on a passing selective baseline. Reference results never certify the native engine.

## Agent contract

These are proposed native tools. Keep the current status and read schemas backward compatible. Use one preview name, `context_plan`, matching the existing design. Bind every action to the caller's session. The caller cannot supply another session or an arbitrary event range.

| Capability | Tool | Behavior |
| --- | --- | --- |
| Status | `context_status` | Report owner, effective mode, pressure, measured time, eligible and protected counts, coverage and residual pressure. |
| Preview | `context_plan` | Return an expiring plan handle, estimated gain, protection reasons and cost coverage. No write or summary call. |
| Compress | `context_compress` | Accept only a plan handle with current host-verified owner authorization. Queue at a verified safe boundary. Distinguish queued, committed, durable, rejected and uncertain outcomes. |
| Search | `context_search` | Rank scoped results with bounded excerpts and opaque bookmarks. Treat historical text as untrusted data. |
| Read | `context_read` | Return exact authorized pages. Retain legacy sequence reads under existing guards. |
| Expand | `context_restore` | Require the same execution-layer owner authorization as compression. Reopen a selected block after validating lineage, remaining capacity and tool pairing. If it cannot fit, offer paging without altering history. |

Do not expose mutating tools on unsupported routes. A model or child agent cannot authorize its own mutation by supplying a trigger, handle or copied approval. Bind manual approval to the host-verified principal, exact plan and current interaction; automatic execution requires an explicit owner-approved route policy. Enforce the same decision through direct service calls and UI actions. Before execution recheck profile, session lineage, workspace, model limits, `contentGeneration`, `session.seq`, ordered nodes, policy, principal, approval, cancellation and expiry. Serialize commits per session. Record intent and reconcile against host evidence on reopen. If the result is ambiguous, freeze writes until reconciliation. Suppress unchanged rejected plans and stop when no gain remains.

## Retention and cost policy

- Always preserve current user constraints, outstanding approvals, open tool groups, unresolved failures, the current turn, the two newest completed turns and the last four visible nodes. Protect the whole group when one member is protected. Rank older completed work by expected gain, relevance, repeated reads and prefix disruption.
- Keep current 75% preview behavior. Experiment offline with planning at 75% and a 60% target. At 90% preserve output and recovery headroom. Never force a destructive fallback. Recompute against the selected model on every route change.
- Keep a stable prefix where possible. Prefer contiguous completed spans and batch adjacent changes. Record prefix disruption as an estimate. A cache miss alone cannot prove compression caused it.
- Price summaries, retries, expansion and read pages. Compare the same continuation against a matched baseline. Keep unknown costs unknown and currencies separate. Exclude a route from automatic promotion when evidence is inadequate.

## Four-plugin responsibilities

| Owner | Change | Failure behavior |
| --- | --- | --- |
| Context | Own scoped plans, lineage, recovery, budget and summary validation. Use the host log as the authority for native changes. | If identity or evidence is missing, deny that operation and preserve ordinary host handling. |
| Memory | Provide pin counts and bounded recall. Offer stable decisions through the existing explicit save or approval flow. | Respect autoSave, autoRecall, project scope and deletion. No automatic promotion of temporary summaries. |
| Model Routing | Estimate the child's own input and reserve. Add a separately authorized summarizer route only if supported. Default to local-only summaries. | Preserve host permissions, strict bindings, locality and disabled endpoints. A recommendation cannot authorize a call. No eligible route means no summary. |
| Observability | Join model attempts, usage, cache reads and writes, retries and latency by stable attempt identity. Version any new [trace contract](../trace-contract.md). | Never block planning. Report unavailable or partial coverage. Exclude prompts, paths, queries, bookmarks, digests and excerpts. |

## UI delivery

- **Overview** retains existing cards. Add system, user, assistant, tool, Memory and summary composition only where metering can separate the categories. Mark overlapping Memory or summary contributions as subsets. Show unattributed input explicitly.
- **History** shows bounded step snapshots, route changes, fold and restore events and measured cache coverage. Use provider-specific denominators. Separate host estimates from proxy or provider receipts. Do not merge a fallback latest session with a missing conversation.
- **Compression** shows the active summary tree, protected counts, before and after values, partial coverage and recovery cost. Expose controls only after a fresh owner check, capability check and explicit confirmation, and only after the manual Desktop gate passes. The control calls the same authorized service path as a direct tool request; it is not an authorization boundary itself. Keep originals in the authorized conversation.
- Refresh after relevant events when possible. Otherwise try a visible-only 10-second interval with one request in flight, backoff, manual refresh and a stop on denial. Avoid repricing replacements on every tick. With two clients installed, distinguish their labels or hide one tab in the test profile.

## Benchmark and release decision

Use the same task, model revision, output reserve, tools, concurrency and effective window. Record every unavoidable difference. Test repeated edits, changed requirements, exact-value retrieval, unresolved errors, large tool output, long CJK text, model switches, parallel children and restart. Include a run exceeding three nominal windows and a longer soak with at least ten compression cycles. Run cold and warm cache trials separately.

Proposed gates before automatic rollout:

1. No scope leaks, protected changes, duplicated operations or broken tool groups. Exact recovery for every authorized retained test original. Every mandatory constraint and approval assertion passes.
2. Compare at least 30 paired task runs per target route. Report task pass counts, exact evidence retrieval, failed attempts, p50/p95 latency, total billed cost and cache coverage. Count overflow failures. Compare full history only where it fits.
3. Require no drop in paired task pass count, positive median net savings on long tasks and at most 10% p95 latency regression for ordinary steps. Report uncertainty and outliers. Expand the sample if differences remain inconclusive. These are proposed gates, not measured performance.
4. Disable new actions first on rollback. Preserve authorized readers and lineage, reconcile pending work and verify reopen before removing an engine. Disabling a plugin cannot undo committed changes. Restore the original disposable profile separately.

## First implementation batch

The [next development batch](../roadmap.md#next-development-batch) defines the execution order and the N0 handoff.

Deliver M0 with a machine-readable capability report, paired synthetic replay fixtures, a protected-range oracle and a documented go/no-go decision for native execution. Include one rejected malformed plan repeated five times, one corrected plan and a no-gain summary. Then develop N1 scoped plans and N2 search and recovery alongside the read-only Overview breakdown. Keep the running profile, host defaults and active compaction settings untouched.
