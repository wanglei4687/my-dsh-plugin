# Development progress reconciliation

**15 December 2026 · current working tree · source and document inventory**

The roadmap owns scheduling, implementation.md owns dated verification, and this page maps proposed IDs to existing work. Proposed designs do not supersede those authorities. “Implemented” below closes duplicate implementation scope only; it does not close Desktop or feature-specific release gates. No live configuration was inspected or changed in this iteration.

## Proposed work mapped to existing capabilities

| Proposed IDs | Existing evidence / owner | Reconciled status and remaining slice |
| --- | --- | --- |
| ARCH-00, DOC-01 | This inventory, roadmap and implementation register | Document reconciliation delivered; full runtime configuration, schema and storage inventory remains open |
| RT-01, RT-P1-01, D04 | model-routing.md; policy.js; explicit-model-routing.test.js | Strict selection, aliases and `preferredModel` soft preference implemented across three engines. Close duplicate selector work. Actual host dispatch and Task Context Pack binding remain unverified/proposed respectively |
| CTX-01, D03 | Native N0; test/native-engine-sdk.mjs, test/native-ownership-sdk.mjs, test/native-persistence-sdk.mjs | Stock scoped replacement and cancellation reproduced. Cross-process summary replay, reduced- and full-standard ownership, and active-store persistence/interrupted replay are characterized. Optional image-offload/summary-error ownership and a public flush-fault seam stay not-exercised until RC2 exposes them |
| CTX-02, CTX-P1-01 | Native N2/N3/N4 | Existing pruned-tool recovery is implemented; nested summary recovery and safe writer remain open/blocked. Do not equate tool recovery with summary restoration |
| BUD-01, CTX-P0-01, D02 | Context planner/status, Memory automatic search budget | Local estimates, per-step recall limits and bounded Context input composition implemented. Whole-request serialization, cumulative reservations and actual provider delivery remain open |
| MEM-01, MEM-P0-01, D06 | memory.md; project scope and pin tests | Existing scoped retrieval implemented. Trusted repository/worktree identity and move/alias reconciliation require a focused inventory |
| DB-01, MEM-P0-02, MEM-P0-03, D08, D11 | Memory SQLite storage and policy tests | Existing migration, conflict and reopen evidence retained. Full crash/restore/contention and stale indexing-job matrix is not certified |
| SEC-01, D05 | Owner endpoints, scoped reads, deletion and denial tests | Existing authorization delivered. End-to-end egress, deletion/re-ingestion and restore races remain separate proposed work |
| MEM-02, MEM-P0-04 | workflow-governance.md; existing checkpoints and first-step pins | Close duplicate basic checkpoint/pin requirements. Owner UI can read existing checkpoint summaries and details. Project manifest/bootstrap, worktree evidence and compact handoff remain open |
| MEM-03, MEM-P1-01, MEM-P1-02, D07, D09 | memory.md; hybrid retrieval, conflict UI and evaluations | Existing retrieval/conflict handling delivered. Progressive expansion, source freshness and version-aware consolidation remain proposed |
| ARCH-01, D01 | architecture.md; trace-contract.md | Existing optional sibling and metadata contracts retained. Complete lifecycle/order/cancellation contract inventory remains open |
| OBS-01, OBS-P1-01, D10 | observability.md; reliability and execution tests | Failure grouping, recovery and endpoint health delivered. Task-quality attribution and new cross-plugin economics remain open |
| OBS-01.0–.3 | Existing capture, database, execution and redaction tests | Inventory/reconciliation slices, not four confirmed defects. Historical trace count reconciliation and provider usage normalization remain open |
| OBS-01.4–.11 | Observability improvement proposal | Proposed task projections, economics, storage/UI and optional diagnostics; assess overlap before implementation |
| UI-01, UI-P1-01, UI-01.a–.e, D13 | ui-design.md; Context tab; shared UI tests | Existing pages and shared kit delivered. New HTML prototypes are synthetic designs, not runtime pages. Map each new view to a supported backend before implementation |
| INT-01, QA-01, QA-P1-01 | Existing six-plugin source and isolated-package checks | Existing regression retained. New continuity E2E, net-token A/B/C, 100k-row and real Desktop evidence remain open |
| D12 | This mapping and roadmap links | Duplicate work IDs mapped; detailed per-feature inventory remains incremental |

## Proposal authority

The architecture consolidation, adaptive Memory, Observability improvement and core UI designs remain proposals. Their logical tables, APIs and identifiers are not claims of deployed capabilities. Their older statements about inaccessible repository evidence describe the original design session; use this register and fresh source checks for current status.

## Next acceptance queue

1. N0: full-standard-preset composition and active-store persistence/interrupted replay are characterized. Optional image-offload/summary-error recovery ownership and a public flush-fault seam stay not-exercised pending an RC2 public service or seam; fully duplicated peer graphs remain unverified.
2. N1/N2: balanced immutable planning, full-log search and nested summary lineage are now delivered as read-only source (E04–E08). Live Desktop acceptance for search/read and the N5a reporting slice remain.
3. N5a: bounded history and visible-only refresh are delivered as read-only source; live Desktop acceptance remains. N3 remains blocked on the supported in-transaction guard and authorization.
4. Routing: actual requested/selected/executed child identity, then preferences and optional objectives.
5. Memory/Observability/UI: inventory one bounded feature against this mapping before implementation; complete isolated Desktop denial, delayed response, locale and layout checks.

## Verification scope

The N0 SDK negative control uses exported installed classes, auto disabled and a deterministic summarize override; its standalone persistence handle is the sole owner. The persistence probe now exercises SessionStore-owned flush and interrupted replay on disposable data, and the ownership probe mounts the full standard preset. These stock observations are not candidate gates. The long-session comparison uses identical synthetic tool transcripts and a character proxy, not real provider tokens or task quality. None of these probes is added to the routine release suite.


## Reduced-preset ownership delivery

The [installed SDK probe](../../dsh-context/test/native-ownership-sdk.mjs) uses the real preset registry, Agent factory, command registry and agent loop. It loads only compaction, command and pruner rows inside an isolated group; it is not the shipped standard preset. A deterministic subclass instruments the stock engine's public methods while preserving its automatic hook registration. Cordis contextualizes service objects, so the probe compares a fixture-only instance marker rather than raw proxy identity. One completed synthetic turn calls the same owner through one pressure hook, and `/compact` calls that owner once. The pruner is isolated and neither service leaks to the root.

Missing compaction leaves the command waiting for its dependency. A second same-group engine fails service registration. Both presets are reported broken and Agent setup is rejected before dispatch. These are installed registry behavior observations, not a newly shipped production admission guard. Separate isolated groups and duplicate SDK module copies remain unverified. No summaries, compaction records, remote calls or production config changes occur in the probe.


## Cross-realm ownership follow-up

A later 15 December run extends the reduced-preset fixture with two independent isolated compaction groups. Both engines become active and the real Agent factory accepts the preset. The public composition inspection reports two module rows while `serviceFor(agent, 'compaction')` returns only the first fixture-marked owner. A successful single service lookup therefore cannot establish exclusivity.

The probe-only [admission helper](../../dsh-context/test/fixtures/native-admission.mjs) requires exactly one active fixture module and one constructed fixture instance, and refuses broken, missing, unknown or multiple ownership. It is exercised by portable source regressions. In the cross-realm case an Agent is composed only for read-only inspection: no turn, command or compression method is dispatched, and the session contains no compaction records. See the [later report](../evidence/native-ownership-realms-2026-12-15.json). This is not production admission, a generic module scanner or a replacement for the N3 host transaction guard. Independent SDK copies, full preset ownership and optional handlers remain open.


## Independent engine-module copy follow-up

The later [seven-case report](../evidence/native-ownership-modules-2026-12-15.json) adds a byte-identical copy of the installed public engine entry in a temporary package. Its constructor identity differs from the installed module. The copied-only control completes one synthetic turn and its command and pressure hook resolve the copied owner. Both control presets stay isolated and perform no compression. Two distinct module constructors in one realm fail service registration; two in separate realms compose successfully but probe-only preflight refuses dispatch.

The copy shares host peer dependencies. A temporary Node resolver maps only the copied entry's bare imports to the installed public package dependencies, then deregisters before preset mounting. It does not modify SDK source or intercept agent/provider requests. Copy bytes, fixture digest and installed engine digest are recorded; temporary package files are deleted on exit. This characterizes a duplicated engine entry, not a fully duplicated Cordis, session registry or peer-dependency graph. The helper recognizes only the fixture's known module names and is not a production module scanner.


## Full-standard ownership follow-up

The [full-standard report](../evidence/native-ownership-standard-2026-12-15.json) mounts the installed standard preset by transcribing its patch (raw and transcription digests recorded) with real compaction/command/pruner rows and no-op rows for the rest. `full-standard` admits exactly one owner across Agent, `/compact` and the automatic pressure hook with 27 enabled rows and zero leaks; missing and duplicate compaction reject before dispatch. Image-offload and summary-error recovery ownership are `not-exercised` because RC2 exposes no public service. This is an installed-SDK disposable-preset probe, not production admission or live Desktop acceptance.

## Active-store persistence follow-up

The [persistence report](../evidence/native-persistence-2026-12-15.json) proves the SessionStore owns the session and classifies reopened replay: manual flush and interrupted-after-flush are `Durable`, an orderly-close automatic path is `Durable` from reopened evidence, and interrupted-before-flush is `Absent`. Flush-fault is `not-exercised` (no public seam). These results do not verify a public pre-commit guard, so N3 stays blocked.

## Supported UI delivery follow-up

The [15 December UI iteration](implementation.md#supported-ui-review-and-delivery) closes loaded-decision search/evidence filtering, actual-model mismatch labeling, all-four shared-kit parity, metric truncation and missing host-panel drawer references. Existing read-only pages and APIs are reused. Proposed Continuity, active compression, task economics and new settings flows remain open; synthetic prototypes are not runtime acceptance evidence.
