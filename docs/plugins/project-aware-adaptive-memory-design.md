# Project-aware adaptive Memory — historical design record

**Superseded 15 December 2026**

This proposal is not an implementation plan. Current behavior belongs to the [Memory guide](memory.md), scheduling to the [roadmap](../roadmap.md), and dated results to the [implementation register](implementation.md). Its original schemas, thresholds, benchmarks, and phase gates were design suggestions, not verified capabilities.

## Retained decisions

- Keep local SQLite, FTS5, sqlite-vec, and hybrid retrieval. Do not introduce a graph database, external vector service, full-repository embedding index, or background model pipeline without measured need.
- Resolve project scope before retrieval and preserve cross-project denial. Existing Git worktrees intentionally share checkpoint identity; do not silently replace that rule.
- Keep automatic writes opt-in. Treat recalled text as untrusted data and keep repository instructions in `AGENTS.md` and the project skill rather than duplicating them as memories.
- Use native prompt sections or `agent.inject()` for model-visible memory. Keep the DSH session log authoritative and never copy a second transcript into Memory.
- Use compact, revision-checked workflow checkpoints for progress. Revalidate source and tests before resuming; a checkpoint is not task-completion evidence.
- Measure end-to-end utility before changing retrieval defaults. Retrieved, injected, and verifiably used are different states; token reduction without task correctness is not success.

## Accepted bounded work

[`MEM-DISCOVERY-01`](implementation.md#strict-auxiliary-call-suppression-and-checkpoint-discovery) delivered read-only checkpoint listing for a fresh lead. The [roadmap](../roadmap.md#next-development-batch) tracks `MEM-SCOPE-01` for cwd-less global pins and explicit scope resolution. Both use the existing storage and tools.

## Withdrawn proposals

The project registry, automatic session-start manifest, task context packs, durable outbox, progressive L0–L3 retrieval protocols, version-aware background consolidation, rerankers, vector quantization, 100,000-record/10-agent targets, and 30% token-saving target are not scheduled. They require a demonstrated workflow need and fresh measurements, not preparatory adapters.

Native `sessionQuery` can supply originating session evidence where authorized, but a session reference is not a permission grant. Any future provenance display must retain that boundary and avoid exposing private paths or payloads.
