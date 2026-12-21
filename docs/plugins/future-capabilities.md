# Future-capability register

**Reviewed 21 December 2026 · DSH 0.3.0-rc.4 · non-executable**

This register records capabilities that require host contracts unavailable in the reviewed runtime. It is not a development backlog, authorization to build adapters, or a promise to implement these features. Do not schedule mock transactions, simulated writers, placeholder services, or automatic policies solely to prepare for them.

Revalidate an entry only when the installed DSH version, the relevant public contract, or the effective configuration changes. At that point inspect the exact installed API and invalidate the corresponding finding in the [capability evidence ledger](architecture.md#capability-evidence-ledger) before moving a bounded item into the [roadmap](../roadmap.md).

## Available native alternatives

Use the current host capabilities instead of duplicating them:

- The stock `/compact` command uses `ctx.compaction.compactNow`. The service also handles automatic pressure and overflow and supports balanced regional replacement. All three entry points belong to the Host. See the [RC4 API and ownership review](native-compression-engine.md#rc4-context-api-and-ownership).
- `ctx.sessionQuery` supplies exact log reads, bounded event reads/search, current-surface reads, and replacement traces. It has no caller authorization, so Context must retain its scope and owner checks. Exact reads can replay a whole log.
- `ctx.sessionData` and `ctx.sessions.flush` provide persistence and durability barriers. A successful flush is distinct from the next model receiving a replacement.
- `ctx.tokenMeter` estimates request and surface size and can reuse matching usage as a baseline. Keep estimates and observed provider usage separate.
- Authorized original paging through existing Context tools is available. Paging is not inverse surface restoration.

These APIs are in-process Host contracts. The RC4 out-of-process SDK exposes its own Session commands and notifications. Its `session/query` dispatches prompts and commands. Direct Host compaction, session-history query, measurement, and SessionData calls remain in-process.

## Blocked custom write capabilities

| ID | Capability and current evidence | Required public host capabilities | Re-entry and acceptance |
| --- | --- | --- | --- |
| **FC-N3** | **Manual deterministic replacement.** `compaction/compaction-basic/src/region.ts:222–240` revalidates and then appends summary plus replacement without a public caller guard. The automatic regional path also lacks a final cancellation check. | A supported transaction entry that runs a synchronous caller guard after summary, stability, and shrink validation and immediately before the first irreversible append; host-backed exclusive writer ownership; execution-layer owner authorization for the exact plan on direct tool and service callers; and a documented durability/reconciliation path for both manual and automatic calls. | Move N3 into the roadmap only after inspecting those contracts in the installed runtime. Require E01–E12, E16, and E18 on the candidate, including direct-caller denial, zero replacements for every pre-commit cancellation, protected sources, durable replay, and the disposable Desktop manual gate. |
| **FC-N4** | **Validated hierarchical summaries and expansion.** Native query can read original events, but no supported inverse surface transaction restores a selected balanced group into the next request. | FC-N3 plus a supported inverse surface operation, owner-authorized summarization, lineage validation, capacity checks, and proof of next-request inclusion. Native read/search/query APIs do not satisfy expansion. | Require E13 and E15 before any semantic release and E14 independently before expansion. A page read or pasted summary is not restoration. No cloud fallback or automatic Memory save. |
| **FC-N5b** | **Custom automatic execution per route.** Stock automatic compaction exists, but the custom policy cannot inherit a public pre-commit guard or exact-plan authorization. Native automatic/regional compaction does not inject the manual path's awaited flush. | FC-N3 and FC-N4 where semantic summaries are used, plus an owner-approved per-route automatic policy, guarded trigger/admission, awaited durability evidence on automatic and manual paths, next-input verification, disable/drain behavior, and stock rollback. | Require E01–E18, paired quality/token/cost benchmarks with unknown coverage preserved, a separate sustained-run check, and live Desktop acceptance. Never promote from mocks, estimated savings, or a working preview. |

The detailed [native acceptance matrix](native-compression-engine.md#acceptance-matrix) defines E01–E18. The matrix is a future admission reference, not evidence that those cases passed.

## Unsupported assumptions to avoid

- A resolved `ctx.compaction` service or a successful regional replacement proves safe custom execution.
- `compaction/summary-error` is a pre-commit veto; it is a summarization-failure recovery hook.
- `ctx.sessions.flush` runs automatically after every regional compaction; the reviewed manual path injects it, while the automatic/regional path does not.
- A read-only plan, persisted probe, stock `/compact`, or recovered original supplies owner authorization for a plugin writer.
- An in-memory lock, fixture admission helper, copied engine module, mock receipt, or SQLite transaction establishes host-wide writer exclusivity.
- `sessionQuery` authorizes a caller or provides inverse restoration. It does neither; authorization remains with the calling plugin.
- Out-of-process SDK session methods expose the in-process Host compaction, query, token, or persistence services.

## Removed preparation tasks

The former N3a transaction core, mock adapter, adapter contract, N4a restore prototype, N5b.1 automatic-policy simulation, and benchmark-only preparation for unavailable writes are withdrawn. They would create infrastructure without a production caller or a verifiable native admission path. Independent read-only improvements continue in the active roadmap and do not depend on this register.
