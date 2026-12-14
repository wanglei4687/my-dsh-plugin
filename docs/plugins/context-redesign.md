# Context redesign for long-running DSH coding sessions

Related architecture guide · [Request assembly and recall](architecture.md#request-assembly-and-recall) · [Desktop UI design](ui-design.md#context)

**Design baseline · 2026-12-13.** See the [RC2 implementation record](implementation.md) for delivered changes and remaining gates. Target the native [Context prototype](../../dsh-context/README.md). Keep observation as the shipped default. The first deliverable is reliable evidence recovery, followed by selective removal of low-value tool output. Evaluate semantic summaries as an optional third step. Do not replace an installed compression engine until the release gates below pass.

See the [long-session implementation plan](context-capability-plan.md) for the reference integration, native execution gates and delivery order.

See the [native engine acceptance matrix](native-compression-engine.md#acceptance-matrix) for the RC2 cancellation blocker and production gates.

## Original behavior before the RC1 changes

A developer asks for an English design, forbids live profile changes, then investigates a failed test with a large log. Four steps later the model switches and a reviewer joins. The agent still needs the two instructions, the failing assertion at its original revision, the latest rerun result and a precise handoff. The full successful build log adds little. Re-running the failure may be impossible.

Before the RC1 changes, the [prototype](../../dsh-context/index.js) estimates the durable session plus pending messages after the pre-step decision. It excludes an output reserve and checks 75% of the remaining budget. It skips the first headerless step and route changes. Its optional prune mode calls the whole-session native pruner. The last 64 original sequence numbers live in a WeakMap. Reload, disposal and excess entries can remove recovery access. Status requires a valid estimate even when a reference could still be read. Memory exposes counts from rendered pins. Routing consumes a pressure hint. Trace V2 records an unverified estimate.

### Historical failure before the recovery fix

On 2026-12-13, a synthetic in-memory session used the installed Desktop ToolResultPruner and the checkout plugin. Create 65 owned text-only tool results of 12,000 ASCII characters each. Put a unique marker at offset 6,000 in each. Use a 200,000-token model window, 4,096 output reserve and a synthetic meter of one token per four characters. Run one admitted step in prune mode. The native defaults were 8,192 characters for eligibility, 4,096 at the head and 1,024 at the tail. Read each original at offset 4,096.

| Observation | Result |
| --- | ---: |
| Results shortened | 65/65 |
| Unique middle markers still visible in the active results | 0/65 |
| Original markers recoverable through context_read | 64/65 |
| First marker still in the original session event | Yes |

**Current regression result.** The [persistence probe](../../dsh-context/test/persistence.mjs) recovers 65/65 exact originals in a second Electron process. The 64/65 result above describes the earlier implementation. Selective exclusion of unresolved failures remains open.

This tests the mechanism under forced pressure, with no real model, user session, billing or task-quality measurement. The lost reference and hidden failure are separate problems. A larger in-memory set would postpone only the first. Use this as the first regression fixture. In selective mode, protect active failures and run a second fixture with resolved historical failures to exercise recovery.

## Evidence and decisions

These sources were reviewed on 2026-12-13. Product documentation describes specific implementations. Paper results are workload-specific, including recent preprints. None is a DSH performance forecast.

| Source | Relevant result or mechanism | Design consequence |
| --- | --- | --- |
| [Claude context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing) | Clearing tool results can invalidate cached prefixes. A minimum clearing size amortizes that cost. | Batch changes and measure cache rewrites. |
| [OpenCode compaction](https://opencode.ai/docs/compaction/) | Recent exact messages remain available beside compacted history. | Keep complete recent work units and the active turn. Avoid copying a fixed token count across models. |
| [OpenAI Compaction](https://developers.openai.com/api/docs/guides/compaction) | The returned compacted window is canonical and can contain opaque provider state. | Never edit a native compacted window or assume it transfers across providers. |
| [Factory](https://factory.ai/news/compressing-context) and [Mastra](https://mastra.ai/research/observational-memory) | Anchored increments and background observations separate working history from condensed state. | Maintain explicit source anchors and update only changed work. Defer background model calls. |
| [The Complexity Trap](https://arxiv.org/abs/2508.21433), 2025 | In its SWE-agent comparison, hiding older observations competed with LLM summaries at comparable solve rates. | Test a deterministic baseline first. Preserve actions and tool pairing. |
| [CliffCompaction](https://arxiv.org/abs/2609.26779), Sep 2026 | Each pass derives from originals and avoids rewriting earlier compressions. | Rebuild changed sections from raw evidence. Prevent recursive drift. |
| [Compact-Bench](https://arxiv.org/abs/2610.31710), Oct 2026 | Paired continuations from the same repository state isolate damage caused by compaction. | Compare continuations at the same cut and after successive cuts. |
| [Benchmarks Are Surprisingly Compaction-Friendly](https://arxiv.org/abs/2610.31778), Oct 2026 | Task-level results can hide lost process constraints. Threshold sensitivity differs by model. | Score user restrictions separately. Calibrate per route. |
| [CTXAgent](https://arxiv.org/abs/2610.34425), Oct 2026 | Model-controlled context management varies across models. Frequent compression can add other costs. | Allow bounded agent requests. Keep deterministic enforcement and a cooldown. |
| [Recoverable Context Compression](https://arxiv.org/abs/2612.12493), Dec 2026 | Progressive removal with deterministic bookmarks helps recover transient observations. | Every eligible removal needs a validated original reference before commit. |

## Current implementation and target design

The [operating guide](../../dsh-context/README.md) describes the shipped modes. The sections below specify design targets unless explicitly marked as current. See the [phase register](implementation.md#progress-at-a-glance) for evidence.

| Current mode | Behavior at the configured threshold (75% by default) |
| --- | --- |
| `observe` (default) | Report pressure and budget. No candidate plan or history changes. |
| `shadow` | Preview eligible savings in `context_status` when the planner is available. No writes. |
| `prune` | Fall back to read-only shadow with recovery enabled. Report `no-scoped-adapter`. |

In `observe` and `shadow`, [read-only recovery](../../dsh-context/README.md#read-only-recovery) requires explicit `allowRecovery: true`. Otherwise the reader is absent and the ID list is empty.

The [current implementation](../../dsh-context/index.js) subtracts the output reserve. The additional margin and thresholds below are experimental. Status pages use `offset` and `next` for up to 128 recoverable IDs even without an estimate. Original text pages use `seq` and `offset`. Bookmarks, `context_search` and a standalone `context_plan` remain proposals.

## Ownership and request flow

DSH owns the session event log, visible message ordering, authorization and replacement transactions. Context owns estimates, retention decisions and recovery metadata. Use one history writer per session. No request interception, proxy, direct editing of frozen generation options or independent background writes. Run the existing billion-context bundle only in a separate comparison profile when measuring active behavior.

1. **Observe.** At [agent/pre-step](../../deepseek-harness/packages/core/agent-loop/src/agent.ts), preserve downstream rejection, cancellation, message identity and request-series flags. Read the effective model, [meter](../../deepseek-harness/packages/compaction/compaction-basic/src/index.ts), header identity, visible node list, generation, pending inputs and active tool pairs. A changed route or missing header yields an unknown estimate until a matching header is available. Do not hide the recovery catalog in that state.
2. **Plan.** Produce a pure, versioned plan with stable references, protected ranges, estimated reclaimed tokens, proposed action and reason. In this target design, observe mode computes the same plan and cannot write, call a summarizer or change eligibility. The current observe mode reports pressure without computing a candidate plan.
3. **Validate ownership.** Decide at the effective agent preset, not just the top-level bundle. If another compactor owns the session, ownership is unknown, or provider-native state is opaque, stay read-only. Never turn off host overflow handling automatically.
4. **Execute at most one action.** Recheck route, generation, visible ordered references, authorization, cancellation and fingerprint immediately before mutation. One in-flight plan per session. Drop a stale plan. A partial host commit requires replay and remeasurement before further planning.
5. **Measure.** Compare before and after with the same meter. Record actual usage separately if joined to a confirmed provider attempt. A later retry, model change or session match alone cannot establish delivery.
6. **Recover on demand.** Provide original text pages only after a fresh access check. Treat them as untrusted tool data. A model may request evidence or propose a fold. It cannot widen scope, bypass a restriction or directly select mutation boundaries.

### Host feasibility

The [native pruner](../../deepseek-harness/packages/compaction/compaction-tool-result-pruner/src/index.ts) scans the current surface. Its public pruneSession method cannot guarantee exclusions. Never call it and claim that recent work was protected. Keep the legacy `prune` configuration as a read-only compatibility fallback; invoke native whole-surface pruning only in independent disposable comparison probes. Implement selective changes through an approved host adapter accepting ordered candidate IDs with a stable-surface check. Without this capability, preview savings in read-only `shadow` mode. Do not simulate it by monkey-patching a session or appending private host records.

The [compaction service](../../deepseek-harness/packages/compaction/compaction/src/index.ts) exposes compactRegion for a balanced inclusive surface span. Use visible order, since replacement sequences can be non-monotonic. The [basic implementation](../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts) revalidates the span and prices the replacement. It can commit a model summary before an external caller can evaluate its meaning. Enable semantic mode only with a pre-commit validation hook or a compatible single-owner implementation. Verify the actual summarizer route and exactly what history it receives. The selector for child agents cannot authorize that call.

### Active safety result

The RC2 rerun on 14 December reproduced the RC1 protection and partial commit failures.

**Selective execution remains blocked.** In the [installed pruner comparison](../../dsh-context/test/persistence.mjs), the shadow plan returned 32 of 65 synthetic results and excluded a failed result and the two newest completed turns. Native whole-surface pruning shortened all 65, including those three protected results. An independent process recovered all originals. Recovery alone cannot keep evidence visible to the next request.

The [SDK fault injection](../../dsh-context/test/sdk.mjs) interrupted pricing of the second replacement. The direct host probe partially committed. The original remained readable. The plugin runs a preview only and rechecks cancellation, step ownership, limits, route, sequence, ordered nodes and content generation before publishing. These guards cannot make a host transaction atomic. Keep `observe` as the default.

## Implemented shadow preflight

The [planner](../../dsh-context/planner.js) checks the most recent 4,096 events for owned turn boundaries. Only fully observed completed turns older than the last two completions qualify. An open turn must match the current step. Within a turn, each original result must reference exactly one earlier tool call by sequence and match its turn, step and call ID. A failed result, duplicate call ID or unsettled sibling excludes the turn. Only successful visible text results with a positive metered saving can enter the preview. The four most recent visible nodes remain protected even when they belong to older turns.

The [persistence test](../../dsh-context/test/persistence.mjs) runs the planner before the native comparison. It checks the 32-candidate cap, partial flag and unchanged log length. The [source tests](../../dsh-context/test/context.test.js) cover broken pairs, parallel work and stale previews. A content generation change suppresses the proposal on read. Sequence and visible node comparisons also suppress previews after ordinary appends. It never grants permission to execute.

## Retention policy

| Class | Examples | Treatment |
| --- | --- | --- |
| Protected | System and host policy, active user instructions and corrections, current task, unresolved failures, pending approvals, open calls and their results | Never select for shortening. Protect the whole source when boundaries are ambiguous. Enforce restrictions outside model text. |
| Recent | Current turn plus the previous two completed turns, including parallel call groups | Retain verbatim as the initial experiment. If too large, expose insufficient capacity. |
| Recoverable | Old file reads, successful repetitive test output, duplicate listings, superseded diagnostics | Prefer exact duplicates, then old successful large outputs. Keep call identity, status, revision, informative fragments and a typed reference. |
| Completed work | Accepted changes, closed subtasks and verified decisions | Optional structured incremental record with source references. Preserve failures and uncertainty separately. |
| Unhandled | Images, binary blocks, opaque provider objects, missing originals, unclassified sensitive content | Leave unchanged. Do not assume zero cost. |

Match duplicates by tool, normalized arguments, content digest, scope and revision. A changed branch, exit code or permission context breaks equivalence. Keep the most recent example. Never recreate a past observation by re-running a tool. Preserve an unresolved failure even if a later unrelated command succeeded.

### Initial policy for offline evaluation

The table below is the earlier comparison policy. For implementation use the [native selection algorithm](native-compression-engine.md#plan-and-selection-algorithm). Its initial trial accepts one eligible span only if framed savings reach both 512 tokens and 15% of the selected span. The older 2,048-token and 5%-of-budget rule is a separate benchmark arm. Never combine these thresholds or expose them as current settings.

Let W be the effective window and R the greater of the configured reserve and the resolved completion allowance. Count reasoning only when excluded from that allowance. Let M cover known unmetered overhead and a calibrated positive estimation error margin. Count system instructions, tool schemas, images, history, memory and pending inputs exactly once. Use B = W − R − M and pressure = estimated input / B. Missing pricing for a material component or B ≤ 0 disables mutation. Keep estimated capacity distinct from measured usage and from cached-input billing.

| Condition | Candidate behavior |
| --- | --- |
| Below 60% | Keep the stable prefix. No proactive compression. |
| 60% to below 75% | Build a dry-run plan, cap optional new recall and flag rapidly growing tool results. |
| 75% to below 90% | Consider one batch of eligible tool results. Target 60% with minimum expected reclaim of max(2,048 tokens, 5% of B). |
| 90% or higher, or projected next input exceeds B | Consider a safe batch first. If still high on the next step, consider one validated completed span. Otherwise report insufficient capacity and defer to host recovery. |

These are trial settings, not current configuration keys. Compare against the existing single 75% threshold. Suppress repeated rewrites for three admitted steps unless overflow is imminent. Never retry an unchanged failed plan. Reject a net-growing replacement. When pricing is known, compare expected savings over the next few requests against summary calls, cache-prefix repayment and recovery reads. Label missing costs unknown. Tune using paired runs rather than a global compression target.

For comparison, the current pressure bands are healthy below 50%, normal from 50% to below 70%, elevated from 70% to below 80%, high from 80% to below 90%, and critical at 90% or above. The separate planning threshold defaults to 75%. The 60%/75%/90% experiment above neither renames nor reconfigures the current bands.

## Recovery and summary contracts

[Replacement and read accounting](../../dsh-context/README.md#replacement-and-read-accounting) measures existing recoverable text pairs and successful reads locally. It does not enable active compression.

Use the host log as the primary evidence store. Maintain a rebuildable, local, per-profile index of replacement lineage only. Start with bounded in-memory replay and add SQLite only if measured recovery latency requires it. Store session identity, immutable lineage identifier where supported, project scope, original and replacement references, content digest, block positions and action state. Never copy raw transcripts, credentials or reasoning into telemetry or a second permanent store.

- A bookmark is opaque and bound to a specific session lineage, workspace and original event. IDs grant no authority. Verify current view, ownership, visibility, deletion state, tool-result type and digest on every page. Reject copied child references, unrelated forks and stale cursor versions. If host identity cannot be established after restart, return unavailable.
- Reconstruct only from attributable replacement records with verifiable original links, including nested replacements and summary lineage. If correlation requires a side journal, record intent first, reconcile after commit, and mark ambiguous outcomes unavailable. No lookup by arbitrary original sequence. Resume full-log replay by cursor with explicit per-page event, result, memory/index and time bounds. Cancellation must stop the scan without blocking core agent steps. Never rebuild from another profile.
- A missing or deleted event, redaction, unsupported media, denied access or an expired reference yields a bounded reason without the source value. Treat retention and deletion policies as authoritative. No raw fallback. Read responses can enter the next model request, so enforce locality and data classification before release.
- Preserve block order and paginate in bounded chunks. Bind cursors to the bookmark and content version. Avoid splitting surrogate pairs. Read only requested ranges where the host supports it. Suppress repeated rereads of the same page in one step.
- For completed work, record task ID, user constraint references, decisions and reasons, changed artifacts with revisions, failed and passed checks with evidence, open questions and next step. Resolve supersession from source order. Summaries cannot create approvals or promote a recommendation to an execution. Preserve the original constraint text separately. Rebuild from raw sources if conflicts arise. Reject a summary if a required source, check status, restriction or referenced artifact disappears.

### Proposed tools

| Surface | Contract |
| --- | --- |
| context_status | Keep existing fields. Add estimate availability and reason, policy owner, protected and eligible counts, cursor for references, action outcome and residual pressure. |
| context_read | Add a bookmark and cursor. Resolve legacy seq only through an authorized current-session mapping. Never accept a caller-supplied session ID. |
| context_search | Optional bounded keyword search over authorized recoverable text. Return ranked references and short excerpts under recorded work, result, memory/index and time limits. Support cancellation and resumable cursors. No remote embedding or cross-session fallback. |
| context_plan | Read-only preview for a proposed change. Return a scoped handle, reason codes, cost completeness and protected counts. |
| context_compress | Proposed guarded action. Require current host-verified owner authorization bound to the exact plan and enforce it through direct tool and service calls. Queue the approved handle at a safe boundary. Submission alone cannot establish a commit or durability. |
| context_restore | Proposed expansion with the same execution-layer owner authorization. Require a supported inverse transaction and room for the full group. Paging remains independent. |

## Four-plugin contract

All integrations are optional. Use scoped services and versioned plain data. Capture an immutable step snapshot. Late responses from an earlier generation cannot change the current request.

| Owner | Existing connection | Proposed extension and fallback |
| --- | --- | --- |
| [Memory](memory.md) | memoryPinStats reports included and omitted rules | Context publishes an allowance for optional recall for the next assembly. Memory applies project scope, recall controls and deduplication. Pinned rules retain priority and keep their existing independent bound. No automatic saves. A reviewed stable decision may use Memory's existing save flow. Temporary progress uses workflow_checkpoint under its own write policy. |
| [Model Routing](model-routing.md) | High parent pressure adds a handoff hint | Build a fresh child budget from its own system text, tools, task, evidence, image costs and output reserve. Select using the full candidate-specific requirement. Preserve authorization, disabled endpoints, strict bindings and inherited locality. A null route stops delegation. |
| [Observability](observability.md) | V2 context.selected records one unverified estimate | Keep the current envelope unchanged. Introduce an explicitly versioned opt-in extension only after reader, validator, redaction, storage and UI tests pass. Collect action, reason, estimated before/after, protection counts, recovery success, latency and cost coverage. Never emit log text, filenames, queries, bookmarks, hashes or rule values. |
| Context | Session snapshot and recovery handles | Own only current working context. Missing siblings cannot block an agent step. Unknown policy denies optional sensitive actions. Unavailable telemetry leaves the core planner usable. |

**Implemented automatic search.** [Memory](memory.md#automatic-search-budget) can use the synchronous Context allowance at tool execution time. The current implementation uses a 90% ceiling, validates the request identity and surface generation, and remeasures durable appends. Metered automatic searches share one step allowance. Context accepts a synchronous claim for the final result size and rejects stale or oversized claims. The [SDK integration test](../../dsh-memory/test/approval-sdk.mjs) exercises two searches sharing capacity for one result and a reset on the next step. Budgeting before prompt assembly remains open.

**Assembly timing matters.** The [DSH loop](../../deepseek-harness/packages/core/agent-loop/src/agent.ts) assembles the prompt before pre-step and projects context during the waterfall. A pre-step snapshot cannot retroactively budget earlier retrieval. Use a prior valid snapshot scoped to the same route, generation and project, or a new verified pre-assembly hook. Invalidate on model or workspace change. With no trusted snapshot, keep existing Memory behavior and skip additional proactive retrieval. Start optional recall at min(2,048, 5% of B, remaining safe capacity), clamped to zero. Count already rendered text once.

**Handoff example.** The lead reviews three plugins. A child gets one assigned plugin, relevant constraints, the exact failing assertion if authorized, the revision, allowed files and acceptance checks. Never transfer parent bookmarks or the entire conversation. Gate and materialize evidence in the parent before dispatch. The child reports a verified result with provenance. A new conversation can resume approved project checkpoints and revalidate the current tree. It cannot browse the previous session through Context.

**User experience.** Start with one context row in Observability showing input estimate versus budget, estimate age, owner, last action, number recoverable and remaining pressure. Show “Unknown” when unavailable. The detail view separates estimated reduction, billed usage, cache activity and task outcome. Keep raw recovery inside the authorized session. Ship English and Chinese labels together. No additional polling loop.

## Implementation sequence and exit criteria

Track verified progress in the [RC2 acceptance record](implementation.md). The table below describes the target for each phase. P2 currently accepts caller-estimated [child costs](model-routing.md#child-context-budget) and displays [live pressure and preview counts](observability.md#read-the-live-context-estimate). Per-provider child prompt measurement and durable action telemetry remain open. P3 requires an adapter with scoped replacement. Keep P4 experimental until P3 has a measured baseline.

| Phase | Work and target | Required evidence |
| --- | --- | --- |
| P0 · Establish baseline | Add a synthetic replay suite under dsh-context/test and a capability probe. Capture the two 65-result fixtures, cold start, model switch, late events, nested calls and baseline costs. | Reproduce the current failure. Show live preset owner and service availability in a disposable profile before active tests. |
| P1 · Recovery first | Extract a catalog and a paged reader. Reconcile host replacement records. Decouple listing from model estimates. | All 65 authorized retained originals match exactly before and after a simulated reload. Verify live reopen separately. Deny all cross-project, child, deleted and stale requests. |
| P2 · Shadow planner | Add a pure retention planner, budget calculator, scoped Memory allowance and Routing handoff estimate. Emit existing trace metadata. | No session writes or extra model calls. Preserve every protected fixture. Stale snapshots have no effect. Test missing, delayed and throwing siblings. |
| P3 · Selective execution | Add an explicitly enabled adapter only where the host supports scoped replacement and exclusive ownership. Recheck generations and remeasure. | No unbalanced tool group, double application, newly hidden unresolved failure or untraceable removal. Inject cancellation, partial failure and concurrent replacement. Stay in shadow if any capability is missing. |
| P4 · Optional summaries | Prototype validated incremental summaries for closed work, add an explicit local-only path, then test permitted remote routes only with synthetic inputs. | Demonstrate paired task quality and cost benefit over P3. Reject unsupported routes, unknown permissions, larger summaries and invalid citations. |
| P5 · Rollout | Update the [trace contract](../trace-contract.md), dashboard and package matrix as needed. Test one disposable profile per owner. | Require real Desktop evidence of admission, reload recovery and request accounting. Promote per tested route only. |

### Evaluation protocol

Compare stock DSH, the current Context observer, legacy prune, the proposed selective approach, and selective plus summary. Include billion-context in a separate profile with the same task and model if available. Use full-history continuations only when they actually fit. Record any changed host defaults or unequal effective windows.

1. Use 24 synthetic cases across six categories with four cases each. Cover transient log details, instruction corrections, changed file versions, parallel tools, route switches and parent/child isolation. Include English and Chinese prompts. Run at three pressure levels and at least three consecutive compression boundaries. Never replay private sessions externally.
2. Freeze the starting repository state, source event stream, active model, tool versions and scoring rubric. Branch at identical cut points. Use deterministic fixtures for policy checks. For stochastic trials repeat paired runs at least three times per model and report paired differences and uncertainty by task. Keep tuning tasks separate from held-out tasks.
3. Score task completion with tests, exact evidence retrieval, latest instruction compliance, correct attribution of files and checks, unnecessary rereads and unsupported statements. Count full-history successes that fail after replacement and the reverse separately. Report attempts, retries, input/output, cache reads/writes, p50/p95 latency, and cost per accepted task in each currency including summarization and recovery. Unknown prices remain unknown.
4. **Hard gates:** zero observed unauthorized reads, lost mandatory constraints, invalid tool pairs, deleted-data resurrection or accidental writes in observe mode. Require 100% exact recovery on authorized, retained synthetic text. An unavailable original must be reported explicitly. A single violation blocks promotion.
5. **Proposed performance targets:** fewer billed units or at least 15% lower known cost per accepted task, no more than 10% p95 latency regression and no new deterministic task failures. For stochastic comparisons require the paired 95% lower confidence bound for success-rate change to exceed −2 percentage points. The small pilot screens regressions and may be underpowered. Expand the held-out set or keep observation mode when inconclusive. Never infer cost benefit from estimated token reduction alone.

### Rollback and verification

Switch to `observe` with `allowRecovery: true` to stop new plugin pruning while retaining authorized reads. This setting does not stop an independent host compactor or another plugin; disable the identified writer separately in the disposable profile and verify that no new replacement events appear. Reopen the isolated fixture, verify exact originals, then remove the override when access is no longer needed. Committed host events remain durable, and rollback cannot undo them. The cross-process test covers this configuration. A full Desktop restart and exclusive ownership still require verification.

Run the current checks from the repository root. These cover the prototype. Future phases must add their own tests.

```sh
node --test dsh-context/test/*.test.js
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs all
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" dsh-context/test/sdk.mjs
```
