# Development progress reconciliation — historical map

**Consolidated 15 December 2026**

This page maps superseded proposal IDs to their canonical resolution. It is not a second status register or acceptance queue. Use the [roadmap](../roadmap.md) for work and the [implementation register](implementation.md) for dated evidence.

| Superseded IDs | Resolution |
| --- | --- |
| ARCH-00, ARCH-01, D01, D12 | Closed by the [architecture and capability ledger](architecture.md) and this documentation consolidation. No shared runtime adapter is introduced. |
| RT-01, RT-P1-01, D04 | Strict selection, aliases, preferences, and execution evidence were already delivered. [ROUTE-STRICT-01](implementation.md#strict-auxiliary-call-suppression-and-checkpoint-discovery) delivered strict Jev suppression and retained decision-affecting active V2 refinement. |
| CTX-01, CTX-P1-01, D03 | N0 is characterization evidence, not a candidate pass. Custom N3–N5b writes moved to the [future-capability register](future-capabilities.md). |
| CTX-02, CTX-P0-01, BUD-01, D02 | N1/N2/N5a exist in source. `CTX-QUERY-01` adopts native reads and `CTX-PLAN-01` removes duplicate planning policy; neither enables writes. |
| MEM-02, MEM-P0-04 | Basic pins, checkpoints, and the owner read contract were already delivered. [MEM-DISCOVERY-01](implementation.md#strict-auxiliary-call-suppression-and-checkpoint-discovery) delivered bounded agent-side checkpoint discovery. |
| MEM-01, MEM-P0-01, D06 | `MEM-SCOPE-01` addresses cwd-less global pins and explicit scope fallback while retaining existing Git worktree identity. |
| MEM-03, MEM-P1-01, MEM-P1-02, D07, D09 | Existing hybrid retrieval remains. Adaptive consolidation, reranking, task packs, and background inference are not scheduled without measured need. |
| DB-01, MEM-P0-02, MEM-P0-03, D08, D11 | Keep independent SQLite stores and existing migration/reopen coverage. No central registry, outbox, or cross-database transaction is added. |
| SEC-01, D05 | Scope/owner checks remain plugin responsibilities. Native sessionQuery and memory references do not grant access or data-egress permission. |
| OBS-01, OBS-P1-01, D10 | `OBS-COST-01` is the only adopted accounting fix. Broader task economics and a unified capture rewrite are not scheduled. |
| OBS-01.0–OBS-01.11 | Retired as a separate work breakdown. Existing capture, reliability, and trace behavior remains in the operations guides. |
| UI-01, UI-P1-01, UI-01.a–e, D13 | Supported UI fixes are delivered. Existing Desktop acceptance belongs to `ACC-CORE-01`; new dashboard views are not active. |
| INT-01, QA-01, QA-P1-01 | Replaced by bounded `ACC-CORE-01` and `ACC-CONN-01` acceptance evidence; no broad benchmark program is assumed. |
| CTX-H0/H1, CTX-T*, CTX-S*, CTX-Q1, CTX-P1, CTX-E1, CTX-N3B/N4B/N5B | Mock, adapter, simulation, and native-write preparation packages are withdrawn, not blocked active work. Re-entry requires the future public contracts. |
| DOC-01 | Completed by this consolidation. Future documentation edits follow the affected behavior and evidence, not a standing rewrite program. |

Earlier N0 ownership, persistence, and UI findings remain available as dated entries in the [implementation register](implementation.md). Their historical limits are preserved; this map does not upgrade them to live Desktop acceptance.
