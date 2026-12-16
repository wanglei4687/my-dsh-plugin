# Context redesign for long-running DSH coding sessions

**Current design and safety rationale · consolidated 15 December 2026**

Related guides: [component architecture](architecture.md), [Desktop UI design](ui-design.md#context), [Context operations](../../dsh-context/README.md), and [implementation evidence](implementation.md). The [roadmap](../roadmap.md) owns current work; this document does not define phases.

## Current implementation and target design

| Mode | Current behavior |
| --- | --- |
| `observe` (default) | Measure pressure and budget. No candidate plan, model call, or history change. |
| `shadow` | Preview eligible savings through the active read-only planner. No writes or summary calls. |
| `prune` | Read-only compatibility preview with recovery enabled. The legacy `no-scoped-adapter` reason means that a guarded custom writer is unavailable, not that native regional compaction is absent. |

With `allowRecovery: true`, `context_read` pages catalog-validated originals and `context_search` performs bounded local search over visible messages, summaries, and eligible originals. N1 `engine/plan.js` and `engine/snapshot.js` are read-only library modules, not a registered tool. N5a records bounded sanitized measurement history for the owner view.

The [roadmap](../roadmap.md#next-development-batch) tracks CTX-QUERY-01 for migration to equivalent native sessionQuery reads and CTX-PLAN-01 for consolidation of the preview policy. Custom N3–N5b write operations belong to the [future-capability register](future-capabilities.md).

## Ownership and request flow

DSH owns session events, visible message ordering, request assembly, and stock compaction. Context owns estimates, preview policy, and derived recovery metadata. Memory owns durable project knowledge and checkpoints. Routing owns advisory selection. Observability owns optional metadata projections.

1. At an admitted step, preserve downstream rejection, cancellation, message identity, and request-series fields. Measure with the native tokenMeter and invalidate stale estimates after scope, route, limit, or visible-content changes.
2. A read-only planner may evaluate protected balanced groups and estimate savings. It cannot authorize or execute a replacement. Only one planner owns this policy after CTX-PLAN-01.
3. The Context search/catalog path revalidates session lineage, project scope, ownership, replacement links, and current versions. The planned native migration keeps those checks in Context because sessionQuery supplies data without caller authorization.
4. Recovery returns bounded untrusted text. A successful read does not restore the visible surface or prove delivery to a later model.
5. Telemetry and UI views expose aggregates only. Missing siblings leave measurement and authorized reads available.

## Implemented shadow preflight

The legacy planner inspects at most 4,096 events and the latest 256 visible nodes. It protects the open turn, the two newest completed turns, the four newest visible nodes, failed or mixed-media results, incomplete tool groups, and ambiguous lineage. Output is capped at 32 candidates and inspected text at 500,000 UTF-16 units.

The N1 library separately implements immutable single-use plans, exact ordered-surface binding, pressure/reserve checks, and E04–E06 fixtures. It is delivered source but is not wired into the runtime. This is why planner consolidation is an active simplification rather than a new planning feature.

### Active safety result

Disposable probes found that native whole-surface pruning shortened protected synthetic results and that regional compaction can commit after a late abort in the return-microtask window. The original events remained recoverable, but recovery cannot make an unsafe write selective.

The public regional transaction validates stability and shrink and then appends summary plus replacement without a public caller guard. Manual compaction supplies an awaited store flush; regional/automatic compaction does not. These are the actual blockers, not a missing scoped method or a need for another adapter.

## Recovery and summary contracts

- Keep the Host log authoritative. Context retains only rebuildable scoped references and metadata, never a second raw transcript.
- Bind bookmarks and cursors to session lineage, workspace, original event, and content version. IDs alone grant no authority.
- Reject deleted, redacted, stale, foreign-project, child, fork, or ambiguous references without content or existence disclosure.
- Preserve block order and page boundaries, including CJK and emoji. Cancellation must stop full-log work without blocking ordinary steps.
- A summary is untrusted historical evidence, not an approval or durable Memory record. Hierarchical semantic summaries and inverse expansion are future-only.
- Committed, Durable, and Delivered remain separate. Reconcile uncertain native outcomes from the authoritative log before any retry.

Native `sessionQuery.readEvent`, `traceEvent`, `readSurface`, and `searchEvents` can replace covered custom reads. Their whole-log and authorization limitations remain part of CTX-QUERY-01 acceptance.

## Four-plugin contract

Memory can use a previously measured Context allowance for automatic search and can report pin counts for Context status. Routing can use pressure as a concise-handoff hint. Observability can receive bounded unverified estimates. None of these optional services can grant write permission, widen project scope, or turn a recommendation into execution.

Assembly timing matters: a pre-step measurement cannot retroactively budget prompt text already assembled. Memory keeps its independent bounds when Context is absent or stale. Automatic saves remain disabled unless the owner opts in.

### Rollback and verification

Keep routine use in `observe` with automatic Memory writes off and Routing in `v2-shadow`. Use `allowRecovery: true` only when authorized original reads are needed. This does not stop an independent Host compactor; identify any writer separately in a disposable profile.

Run the affected Context and UI suites, installed SDK checks for changed tools/routes, and disposable Desktop acceptance for the loaded build. Existing N0 commands are stock characterization probes, not candidate acceptance. See [development and verification](../development.md) and the [native acceptance matrix](native-compression-engine.md#acceptance-matrix).
