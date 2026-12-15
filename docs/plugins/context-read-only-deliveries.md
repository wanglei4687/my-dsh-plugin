# Context read-only deliveries

This page summarizes the read-only Context work delivered in the checkout. Read-only means nothing here appends events, calls a model, invokes the whole-surface writer or widens scope. It is source evidence, not live Desktop acceptance.

Related guides: [Context redesign](context-redesign.md) · [Native Compression Engine](native-compression-engine.md) · [Long-session plan](context-capability-plan.md) · [development roadmap](../roadmap.md) · [implementation register](implementation.md).

## N0 — host admission and persistence characterization

Disposable installed-SDK probes characterize the stock engine without enabling a candidate writer.

- [native-engine-sdk.mjs](../../dsh-context/test/native-engine-sdk.mjs) reproduces the scoped replacement and the return-microtask cancellation defect; veto, oversize, pre-start and during-summary cancellation leave zero replacements, and originals/protected tail survive cross-process reopen. Report: [native-n0](../evidence/native-n0-2026-12-15.json).
- [native-ownership-sdk.mjs](../../dsh-context/test/native-ownership-sdk.mjs) characterizes reduced-preset and full-standard-preset ownership, cross-realm ambiguity, duplicate/missing admission and byte-identical independent engine-module copies. Missing and same-group duplicate compaction reject before dispatch. Report: [native-ownership-standard](../evidence/native-ownership-standard-2026-12-15.json).
- [native-persistence-sdk.mjs](../../dsh-context/test/native-persistence-sdk.mjs) exercises the active SessionStore owner: manual store flush and interrupted-after-flush are `Durable`, interrupted-before-flush is `Absent`, and an orderly-close automatic path is `Durable` only from reopened evidence. Flush-fault stays `not-exercised` (no public RC2 fault seam). Report: [native-persistence](../evidence/native-persistence-2026-12-15.json).

Findings and boundaries:

- The stock return-microtask cancellation race is reproduced; candidate-only commit boundaries stay blocked and E01–E03 are not passed.
- Optional image-offload and summary-error recovery ownership are `not-exercised` because RC2 exposes no public service; they are limits, not fabricated coverage.
- A public flush-fault seam is absent; interrupted replay is classified from the authoritative reopened log instead.
- No production writer, preset, profile or write default is changed.

## N1 — scoped planning

Read-only modules produce one immutable, single-use plan or a reason. No tool is wired yet.

- [snapshot.js](../../dsh-context/engine/snapshot.js) captures the ordered visible surface, balanced group boundaries, protection reasons and event digests.
- [plan.js](../../dsh-context/engine/plan.js) evaluates pressure/reserve/trigger, prices candidate spans through the host meter, applies the 512-token and 15%-of-span framing gates, and binds the plan to lineage, route, turn/step, policy, authority and the exact surface. `validatePlan` and `claimPlan` are pure.
- [engine-plan.test.js](../../dsh-context/test/engine-plan.test.js) covers E04–E06.

Findings and boundaries:

- Plans carry no source text; authorization binding is a non-enumerable symbol, so serialization loses it.
- A rejected model switch is priced only against the selected target and never prices queued input under the old route.
- Recent turns, the last four visible nodes, protected gaps and incomplete groups stay untouched; non-monotonic visible order is preserved.
- The single-use ledger is caller-persisted; this package does not commit or append anything.

## N2 — search and recovery

Read-only, local-only, scoped search and catalog-backed recovery.

- [catalog.js](../../dsh-context/engine/catalog.js) rebuilds nested prune/summary lineage with resumable full-log cursors, bounds and cancellation, and rejects ambiguous duplicate links.
- [search.js](../../dsh-context/engine/search.js) performs bounded keyword search over visible messages, validated summaries and retained originals; cursors and bookmarks are checksummed and scope-bound.
- [index.js](../../dsh-context/index.js) registers `context_search` and extends `context_read` when `allowRecovery` is enabled. [engine-search.test.js](../../dsh-context/test/engine-search.test.js) covers E07–E08.

Findings and boundaries:

- Scope binds id, version, cwd, origin, parent, seeded state, preset/profile, delegation depth and inherited count; fork/child/profile/workspace mismatches are denied without disclosure.
- >4,096-event logs, nested lineage, 65 originals, CJK/emoji page boundaries, cancellation/resume and stale/tampered cursor rejection are covered.
- Search never calls `fetch` or a provider and does not replay the whole log.
- Catalog-backed reads require an observable project scope; a session without it denies rather than widening to a global scan.

## What is not delivered

- `context_plan` remains an engine module, not a registered tool; no planner commit path exists.
- Compression, expansion and automatic execution remain blocked behind the native transaction guard (N3/N4/N5b).
- Live Desktop acceptance, installed SDK scope, isolated package matrix and provider delivery are not yet verified for these read-only deliveries.

## Next

N5a read-only reporting is delivered in source. CTX-QUERY-01 and CTX-PLAN-01 in the [roadmap](../roadmap.md) simplify the existing read-only implementation, and ACC-CORE-01 owns disposable Desktop acceptance. N3–N5b custom writes are non-executable under the [future-capability register](future-capabilities.md); they are not the next implementation step.
