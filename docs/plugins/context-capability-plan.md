# Long-session Context design

**Current design reference · 15 December 2026 · DSH 0.3.0-rc.2**

A developer should be able to continue a long coding conversation, locate earlier evidence, read an authorized original, and reopen the session without maintaining a second transcript. Native DSH compaction remains the only active compression engine. Context supplies measurement, read-only planning, and scoped recovery; it does not schedule a replacement writer.

The [roadmap](../roadmap.md) owns implementation work and the [future-capability register](future-capabilities.md) owns unavailable custom-write contracts. This document is not a milestone plan.

## Architecture decision

| Capability | Owner and current decision |
| --- | --- |
| Durable transcript and visible history | DSH session log and surface replay. Context derives bounded state and never copies a permanent raw transcript. |
| Token measurement | Native `ctx.tokenMeter`. Treat the result as an estimate and preserve provider usage separately. |
| Stock compaction | Native `ctx.compaction`, including `/compact` and automatic pressure handling. Context does not wrap it as a custom safe writer. |
| Exact reads and search | Native `ctx.sessionQuery` where equivalent, with Context's owner/scope checks. CTX-QUERY-01 proves equivalence before removing custom paths. |
| Read-only planning | One custom planner only, because no public native read-only planner supplies Context's protection and preview result. CTX-PLAN-01 resolves the current legacy/N1 duplication. |
| Long-term knowledge and task progress | Memory, not Context. Native prompt sections and `agent.inject()` carry authorized bounded content. |
| Telemetry | Observability consumes metadata only. Missing telemetry never blocks measurement or recovery. |

The legacy `prune` setting remains a read-only compatibility preview with recovery enabled. It does not invoke the native whole-surface pruner. Observe and shadow modes never append events or call a model.

## Agent contract

The current model-facing tools are `context_status`, `context_read` when recovery is enabled, and `context_search` under the same recovery gate. N1 `engine/plan.js` and `engine/snapshot.js` are library modules, not a registered `context_plan` tool.

- `context_status` reports the latest valid estimate, mode, preview, safety, and recovery accounting without exposing candidate source text.
- `context_read` returns bounded original pages after scope, lineage, ownership, and current-version checks. Recovered text is untrusted tool data.
- `context_search` performs bounded local search over authorized visible messages, summaries, and eligible originals. It never calls a provider or widens to another session/project.
- A future `context_plan` tool is not required for CTX-PLAN-01. Mutating `context_compress` and `context_restore` tools are future-only and must not be registered under current Host contracts.

No tool argument grants access to another session, project, child, fork, or arbitrary event range. Search and reads can enter a later model request, so the recipient's data policy still applies.

## Read-only delivery boundary

N0 stock probes are characterization evidence. N1 is a library-only planner; N2 supplies scoped search/recovery; N5a supplies bounded sanitized measurement history. Their source tests do not establish live Desktop acceptance or actual next-provider token savings.

ACC-CORE-01 verifies the existing read-only behavior in a disposable Desktop profile. CTX-QUERY-01 removes duplicated native-read infrastructure, and CTX-PLAN-01 selects one preview planner. Neither task depends on FC-N3.

## Benchmark and release decision

Use the existing fixed synthetic workload only as a characterization baseline. Compare identical events, route, output reserve, tools, and concurrency. Record actual provider input/output/cache usage when available, plus summary/recovery calls and unknown coverage. A character or token heuristic is not a provider receipt.

Do not adopt a rollout target from the old proposal. Any future custom writer must first satisfy the [E01–E18 acceptance matrix](native-compression-engine.md#acceptance-matrix) and the public contracts in the [future-capability register](future-capabilities.md). Estimated reductions, recovered originals, a closed append sequence, and a working preview are each insufficient for activation.

## Historical safety result

The disposable RC2 probes reproduced a return-microtask cancellation race in regional compaction and showed that whole-surface pruning can shorten protected results. Manual compaction has an awaited store flush; regional/automatic compaction does not supply the same barrier. Original events remain in the log, but recovery does not keep protected evidence visible to the next request.

These findings justify the read-only default and native-query reuse. They do not justify a mock writer, global interception, private session append, or a new transaction framework.
