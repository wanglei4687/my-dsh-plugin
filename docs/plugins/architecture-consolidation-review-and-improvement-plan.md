# Architecture consolidation review — historical record

**Superseded 15 December 2026**

This temporary proposal is retained only to explain the consolidation. It is not an architecture authority, implementation report, or development queue. Its original D01–D13 findings were explicitly unverified; current source and runtime evidence lives in the [capability ledger](architecture.md#capability-evidence-ledger).

## Adopted decisions

| Original finding | Canonical resolution |
| --- | --- |
| D01–D03 lifecycle, budgets, and compression | DSH owns the session log and execution. Context uses native measurement and stays read-only. CTX-QUERY-01 covers reuse of native query for equivalent reads. Custom writes require the [future host contracts](future-capabilities.md). |
| D04 explicit routing | Strict and preferred selection are delivered. See the [ROUTE-STRICT-01 delivery evidence](implementation.md#strict-auxiliary-call-suppression-and-checkpoint-discovery) for suppression of discarded Jev calls. |
| D05–D09 identity, memory, and concurrency | Keep the existing scoped SQLite Memory implementation and opt-in writes. MEM-DISCOVERY-01 delivered bounded checkpoint discovery. MEM-SCOPE-01 covers scope continuity in the [roadmap](../roadmap.md#next-development-batch). |
| D10–D11 telemetry and storage | Observability consumes native events and preserves unknown coverage. Keep independent SQLite stores; no central migration, outbox, or cross-database transaction is scheduled. |
| D12 overlapping plans | The [roadmap](../roadmap.md) is the sole executable backlog and the [implementation register](implementation.md) owns dated evidence. |
| D13 UI complexity | Reuse existing React Client slots and the shared kit. Live acceptance belongs to `ACC-CORE-01`; new dashboard views are not scheduled. |

## Rejected infrastructure

The proposed shared `OperationContext`, central runtime adapter layer, durable outbox, project registry, task context packs, and cross-database backup framework had no current production consumer. They are withdrawn rather than moved into a later implementation phase.

The current [component architecture](architecture.md) owns plugin boundaries, the [development guide](../development.md) owns verification, and the [future-capability register](future-capabilities.md) owns unavailable host contracts. No D01–D13 row remains an independent work ID.
