# DSH Observability improvement plan — historical record

**Superseded 15 December 2026**

This proposal and its synthetic HTML companion are not authoritative. Current behavior belongs to [Observability](observability.md), interaction guidance to [Desktop UI design](ui-design.md), wire rules to the [trace contract](../trace-contract.md), and scheduling to the [roadmap](../roadmap.md).

## Retained decisions

- Consume native session, assistant-stream, tool, model, and subagent events. The custom SQLite store is a bounded metadata consumer, not a replacement runtime or event source.
- Keep session and Workflow Trace coverage explicit. Duplicate, late, missing, and interrupted evidence must remain distinguishable; a tool success does not prove task acceptance.
- Redact before persistence, bound queues and queries, and keep telemetry optional. Missing telemetry cannot block core plugin operations.
- Preserve unknown usage, prices, currencies, retry linkage, and task-quality evidence. Do not train routing policy from sparse or biased observations.
- Workflow reporting currently covers the lead and direct children. Do not describe it as a complete recursive descendant budget.

## Accepted bounded work

From this proposal, `OBS-COST-01` covers routing `decisionCost` and model-span overlap in workflow totals, and `ACC-CORE-01` covers matched-window and live Desktop acceptance. For the work added after the weekly reliability review, see the [current roadmap](../roadmap.md#next-development-batch) and [weekly sample](tool-call-reliability.md#weekly-follow-up).

## Withdrawn proposals

The unified capture state machine, logical task/episode/analytics stores, cross-plugin quality engine, retention redesign, task-economics dashboard, and optional diagnostic model are not scheduled. No matched evidence justifies their complexity. The proposed one-million-event and sub-100 ms targets are also withdrawn rather than treated as service objectives.

The historical three-versus-eleven failure-count discrepancy remains an investigation requirement, not proof of dropped events. Align session versions, populations, time windows, and terminal semantics before changing capture code.
