# Four-plugin review and remediation plan

Related architecture guide · [Duplication and implementation-gap decisions](architecture.md#duplication-and-implementation-gap-decisions)

**14 December 2026 · DSH 0.3.0-rc.2 · 7 source fixes and 5 implemented follow-ups**

Keep `autoSave: false` and Context in `observe` for routine sessions. The two highest risks are an automatic replacement changing a pinned instruction and a native compression pass shortening protected evidence. Reproduce these risks only in disposable sessions with synthetic records.

The [RC2 register](implementation.md) tracks delivered features. This review tracks gaps found after those features landed. All seven findings below were reproduced on the development checkout. The reproductions below describe the original behavior. The checkout now includes source fixes for M1–M3, C1–C2, O1 and R1. Live Desktop acceptance remains open.

| Area | Implemented in the checkout | Remaining verification |
| --- | --- | --- |
| [Memory](memory.md#effective-history-audit) | Pin authorization before embedding and under lock, typed reuse, interval validation and owner detail fields | Check a disposable upgraded profile and inspect any pre-existing interval damage. |
| [Context](../../dsh-context/README.md) | Read-only fallback, step and limit validation, stale preview suppression | Scoped execution remains blocked by host capabilities. |
| [Observability](observability.md#read-the-live-context-estimate) | Retired warning references, preview-only explanation and output reserve | Verify real panel widths, delayed events and locale switching. |
| [Routing](model-routing.md#execution-feedback-and-replay) | Revision-specific exclusions and age-weighted sample counts | Collect representative verdict coverage before changing policy. |

All five P2 items have source implementations and automated checks. Desktop interaction, representative usage measurements and live policy decisions remain open.

## Delivery order

| Step | Scope | Estimated developer days | Exit condition |
| --- | --- | ---: | --- |
| 1 | Memory M1–M3 | 1–2 | Unauthorized changes leave pins intact, reuse preserves type, and writes preserve valid history. |
| 2 | Context C1–C2 | 1–2 | Unsupported selective writes fall back to preview. Stale budgets cannot authorize recall. |
| 3 | Observability O1 | 0.5–1 | Changing failure causes retires obsolete warnings without inventing recoveries. |
| 4 | Routing R1 | 0.5–1 | Rework exclusions respect revisions and all hard eligibility checks still apply. |
| 5 | P2, integration and Desktop acceptance | 2–3 | Verify the selected improvements and cross-plugin behavior in an isolated profile. |

The original estimate was **5–9 developer days** for local work and verification. The estimate excludes host development and waiting for a scoped replacement API. Step 2 can close the local safety gap while active selective compression remains blocked.

This delivery order is the original sequencing and estimate, not a list of remaining work or authorization to execute every phase. Use the [development roadmap](../roadmap.md) to select current work and the [RC2 next acceptance runs](implementation.md#next-acceptance-runs) for procedures.

## Memory

### M1 · P0 · Protect inherited pins

**Original reproduction.** With automatic saves enabled, explicitly pin a global `build.tool = npm` directive in session A. From session B without a current user message, save `build.tool = yarn` with `trigger: automatic`, the predecessor ID and no pin field. The new row had `pinned = 1`, automatic provenance and no source message. Subsequent sessions can receive the changed instruction.

**Original cause.** [Tool validation](../../dsh-memory/index.js) checks the requested pin. [Storage](../../dsh-memory/storage-sqlite.js) resolves inheritance later.

**Acceptance.** Require explicit intent and current user provenance for changes to a pinned directive or its effective pin state. Validate before embedding and recheck the predecessor and resulting pin inside the write transaction. Test omitted, true and false pin values, a concurrent pin change, a stale user turn and an authorized replacement. On denial, preserve the original active row and leave no successor.

### M2 · P1 · Preserve record type on reuse

**Original reproduction.** Save a keyed fact for npm, then explicitly save a pinned directive with the same key and value but different text. The tool returns `reused` for the fact and the pinned rule list stays empty.

**Acceptance.** Compare scope, kind, key and canonical value during preflight and transactional reuse. Return a conflict for incompatible kinds and require explicit conversion. Test both directions, an equivalent same-kind replay without embedding and a pin request against an unpinned record. Check the resulting rules and injected pins alongside the tool response.

### M3 · P1 · Keep effective intervals valid

**Original reproduction.** Superseding an open fact starting on 2025-06-01 with a replacement starting on 2025-01-01 wrote an end date earlier than the predecessor's start. Historical queries can silently omit the predecessor.

**Acceptance.** Enforce `from < to` for closed intervals. Check adjacent intervals on supersession, correction and restore. Reject an invalid handoff atomically and preserve the previous active record. Test equal and reversed boundaries, a valid half-open handoff, stale corrections and `asOf` reads before and after reopen. Report existing invalid or overlapping intervals read-only. Keep repair a separate decision.

## Context

### C1 · P0 · Gate active compression

**Original reproduction.** The [installed SDK probe](../../dsh-context/test/persistence.mjs) returned 32 preview candidates. The native whole-surface pass shortened all 65 results, including one failure and two recent results. Recovery restored 65/65 originals across processes. The protection check still failed. The [fault-injection probe](../../dsh-context/test/sdk.mjs) also demonstrated partial commits.

**Acceptance.** In the [pre-step handler](../../dsh-context/index.js), require exclusive ownership, scoped writes and pre-commit validation before mutation. Until those capabilities exist, fall back to a read-only preview and report the reason. Verify zero appended events on fallback. Before enabling selective execution, compare the actual changed IDs with the approved candidate set, preserve failed and recent results byte for byte, and test interruption, retry suppression and exact recovery after reopen. See the [native safety result](context-redesign.md#active-safety-result).

**RC2 follow-up.** C1 protects the current read-only path. The [engine probe](implementation.md#native-engine-progress) found a separate cancellation race during regional replacement. Keep E03 open until an in-transaction guard passes the [native tests](native-compression-engine.md#acceptance-matrix).

### C2 · P1 · Invalidate stale recall budgets

**Original reproduction.** With a 10,000-token window and roughly 6,000 input tokens, changing the same model's output limit to 9,000 left 400 tokens available to Memory in a simulated session.

**Acceptance.** Bind the snapshot to the effective window, output reserve, request step, session scope and route. Revalidate at inspection and claim time. Reject old claims after a limit change. Invalidate previews when visible evidence changes even if the content generation is unchanged. Preserve independent Memory operation when Context is absent. Test changes during embedding, parallel claims, append-only growth and the next admitted step. Expose a bounded invalidation reason without prompt text.

## Observability

### O1 · P1 · Retire obsolete failure warnings

**Original reproduction.** In one turn, run identical calls with outcomes `ENOENT → ENOENT → TIMEOUT → TIMEOUT → SUCCESS`. The [capture state](../../dsh-observability/capture.js) replaces the tracked cause. The [workflow projection](../../dsh-observability/execution.js) still reports one warning, one matched success and `inspectLoops: true`.

**Acceptance.** Retire the old warning when a known cause changes. Attribute the matching success only to the latest run. For the sequence above expect zero live warnings, one matched success and no loop signal in the absence of other triggers. Retain both historical failure groups. Distinguish supersession, expiry and turn closure from recovery. Test duplicates, reordered events, overlapping calls, unrelated successes and disabled capture. Persist only bounded metadata and sequence references. Keep arguments and their digests out of storage.

## Model Routing

### R1 · P1 · Scope rework exclusions to the executed revision

**Original reproduction.** Mark revision A for rework and offer only revision B of the same provider and model for the next same-task request. With escalation enabled, the [scorer](../../dsh-model-routing/intelligent-routing.js) rejects B with `rework-escalation` and returns no route. The learning filter already checks revision.

**Acceptance.** Match provider, model and revision for quality feedback and rework exclusions. Retain the default revision convention for unversioned candidates. Test same-revision rejection, changed-revision eligibility, missing execution evidence and [offline replay](../../dsh-model-routing/replay.js). Keep endpoint cooldown independent of revision. Preserve host authorization, locality, disabled endpoints, strict bindings, pin exemptions and budget constraints. A recommendation alone cannot establish execution.

## P2 proposals

Evaluate the implemented changes in an isolated Desktop profile. P2 items are separate from the seven original findings.

| ID | Scope and current status | Evidence to collect |
| --- | --- | --- |
| P2-1 | Implemented. [Paged conflict comparison](memory.md#review-expiry-and-conflicts). | Check large groups, concurrent edits and access denial in Desktop. |
| P2-2 | Implemented. [Runtime usage and retention review](memory.md#review-usage-and-retention). | Verify manual adoption, eviction and review hints with a disposable profile. |
| P2-3 | Implemented. [Replacement and recovery estimates](../../dsh-context/README.md#replacement-and-read-accounting). | Separate input, output reserve, preview estimates, measured reductions and recovery cost. |
| P2-4 | Implemented. [Failure trends and recovery timing](observability.md#tool-failures-over-time). | Compare historical and live counts, clipped windows and sparse activity. |
| P2-5 | Implemented. [Verified feedback and offline review criteria](model-routing.md#review-readiness-by-task). | Compare sample size, age weighting, judgment coverage and uncertainty by task before changing live policy. |

## Trace interaction follow-up

The [UI review](ui-design.md#acceptance-record) reproduced a missing resize observer after asynchronous detail loading and incomplete access revocation on pagination. The previous span rows also lacked native keyboard activation. The [client](../../dsh-observability/client.js) now observes the mounted panel, separates expand and inspect buttons, restores focus, suppresses duplicate pagination and [clears the view on denial](observability.md#recover-a-denied-trace-view). These findings are separate from the original seven.

## Memory and Routing access review

The [conversation tests](../../scripts/ui/shared-ui-kit.test.js) reproduced three gaps. Memory waited for both reads after a denial. Routing accepted duplicate clicks before rerendering and allowed pending feedback to refresh a denied view. The [Memory conversation](memory.md#status-and-user-interfaces) now clears both reads on the first denial. [Routing feedback](model-routing.md#execution-feedback-and-replay) now blocks concurrent submissions for the same recommendation and invalidates pending reads and writes on denial. The controls apply to one mounted view. Server-side deduplication across separate clients is outside this change.

## Retrieval and replay evaluation

The [paired recall comparison](memory.md#compare-retrieval-channels) addresses two limitations of the earlier regression. That suite queried a growing corpus and included supersession in the keyword denominator alone. The new diagnostic searches the same 16 records in each target language with all three channels. Keep the original suite for record lifecycle checks. The [local Ollama run](memory.md#local-recall-baseline) recovered one additional cross-language hit at a higher p95 latency. Defaults remain unchanged.

The [Routing health report](model-routing.md#compare-endpoint-health-offline) now identifies missing evidence by task and accepts a fixed decay clock. Repeat a report with the same snapshot and clock before comparing policy changes. The task mix and confirmed execution requirements still apply.

## Concurrent recall and unsupported queries

The [hard-query run](memory.md#hard-queries-and-request-latency) found duplicate embedding requests across simultaneous searches. The [search path](../../dsh-memory/index.js) now shares pending query vectors while retaining independent search results. All twelve local pairs shared one request each. A keyword-first simulation lost two of eight supported answers. Hybrid returned candidates on all four unsupported queries. Next, evaluate evidence sufficiency and ranking on a larger independent corpus before considering a threshold change.

## Strict hybrid follow-up

The original vector floor did not constrain FTS hits. In two cases an incidental lexical match outranked the relevant vector result. The optional [strict search](memory.md#strict-hybrid-search) applies a common floor and ranks a leading cosine group first. The [threshold sweep](memory.md#strict-threshold-comparison) improved both cases. Two topically related questions still lacked direct evidence at 0.4. Keep the feature opt-in and evaluate answer sufficiency on independent examples.

## Exact fact retrieval

The review found that keyed facts had no dedicated read path and an invalid rule key could silently list every effective directive. [Exact lookup](memory.md#look-up-a-known-fact) now distinguishes a stored value, missing key, conflicting records and a context omission. A supplied rule key must be valid. The [separate evaluation](memory.md#independent-attribute-checks) used curated keys. Automatic key selection and free-text answer sufficiency remain open.

## Verification and handoff

The entries below form a reverse-chronological historical run log. Their scopes overlap and their checkout states differ; do not sum the counts or treat one repository total as complete six-package coverage. Preserve each dated observation, including suite counts that later increased, and update the [current RC2 summary](implementation.md#current-baseline) separately. New same-day entries on the same commit must distinguish dirty-tree states by time, diff identifier or an explicit earlier/later relationship.

**Expanded six-plugin baseline · later on 14 December 2026.** Dirty checkout c59befb, Node 26.15.0, Desktop 0.3.0-rc.2. This later run is the [current aggregate baseline](implementation.md#six-plugin-verification-baseline), recorded after the earlier [Context-tab milestone](implementation.md#context-conversation-tab). The expanded release command passed 518 source tests with no skips and 468 isolated tests across six packages. Isolation excluded the Context V2 envelope case and skipped the Observability lifecycle case; both passed in the repository. The profile check accepted all six bundles. Installed validators covered ten output schemas, thirteen routes and five owner/guest probes. Context SDK and reopen, Memory approval and Observability smoke passed with synthetic data. The native pruner negative control still changed protected results. This run supplied no N0 transaction results or live Desktop acceptance.

**RC2 baseline · 14 December 2026.** Dirty checkout c59befb, Node 26.15.0, Desktop 0.3.0-rc.2. The [verification commands](implementation.md#verification-and-rollback) passed 79 additional tests and 433 repository tests with zero skips. Isolated packages passed 389 tests with only the combined lifecycle case skipped. That case passed in the repository. An intentional RC1 expectation failed against RC2 as required. The SDK validated nine schemas, twelve registrations and four owner/guest probes. All four Electron probes passed despite macOS task_name_for_pid diagnostics. Recovery restored 65/65 originals across processes. Native pruning still shortened three protected results. Bilingual evaluation passed with simulated embeddings. Live Desktop activation and UI acceptance remain open.

**Model attempt outcomes · 14 December 2026.** Dirty checkout c59befb, Node 26.15.0. The expanded synthetic replay initially failed on two absent counters. With the fix, `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs observability` passed 126 tests. The same helper with `release` passed 433 repository tests with zero skips and 389 isolated tests. The single isolated lifecycle skip passed in the repository. `node --test dsh-context/test/context.test.js` passed 27 tests. Installed Desktop 0.3.0-rc.2 passed nine SDK schema checks, twelve route registrations and four owner/guest probes. `node --test scripts/desktop-compatibility.test.mjs` passed one check covering all six bundles. Live narrow-screen rendering and historical host trace reconciliation remain open.

**Exact fact lookup · 14 December 2026.** The initial test attempted to save a future effective date. The existing write guard correctly rejected it. After correcting the test to expect rejection, 432 repository tests passed with no skips, alongside 388 isolated package checks with one combined lifecycle skip. Seven evaluation tests, the bilingual regression and 27 Context tests passed separately. The installed SDK validated nine schemas and twelve routes. An additional synthetic SDK probe validated the found and missing outputs. Live Desktop acceptance remains open.

**Strict hybrid · 14 December 2026.** All 431 repository tests passed. The isolated suites passed 387 tests with the combined lifecycle test skipped only in isolation. The installed SDK passed nine output schemas, twelve route registrations and owner checks. Six evaluation tests and 27 Context tests passed separately. The original bilingual latency gate failed once and passed three reruns. The harness now alternates plain and filtered query order with the same 75 samples per arm and 25% p95 overhead limit. Three subsequent runs passed with 0.36%, 0.35% and 0.09% overhead. Live Desktop acceptance remains open.

**Concurrent recall · 14 December 2026.** Release passed 430 repository tests without skips and 386 isolated package tests with the combined lifecycle case skipped only in isolation. Installed SDK checks passed for nine schemas, twelve routes and four owner/guest read probes. All five evaluation tests, the bilingual regression and 27 separate Context tests passed. The local run used Ollama and synthetic records in a disposable database. Live Desktop behavior remains unverified.

**Evaluation tooling · 14 December 2026.** All four [comparison tests](../../dsh-memory/eval/compare-recall.test.mjs) and the original bilingual regression passed. The first release run exposed an existing clock race in the Observability V4 worker fixture. Live frame start times could exceed the synthetic first chunk timestamp. The fixture now uses a controlled clock and asserts an exact one-millisecond delay. The release rerun passed 429 repository checks with zero skips, 385 isolated checks with one combined lifecycle skip, nine installed SDK output schemas and twelve route registrations. Synthetic Routing replay reproduced the report exactly at a fixed time. Advancing that clock by 30 days halved both weights without changing raw acceptance rates.

**Memory and Routing access · 14 December 2026.** Six new interaction checks passed. The 100 UI checks are included in 429 passing repository tests with zero skips. Context passed 27/27 separately. Isolated packages passed 75 Memory, 186 Routing and 124 Observability checks. Only the combined lifecycle case was skipped in isolation and passed in the repository. Installed SDK checks passed for nine output schemas, twelve routes and four owner/guest read probes. Feedback denial was simulated in the client. Live Desktop acceptance remains open.

**Trace interactions · 14 December 2026.** Four new synthetic interaction tests passed, including a 360 px resize callback, IME Escape, delayed responses, 401/403 and 503. Release passed 423 repository tests without skips. Context passed 27/27 separately. Isolated packages passed 75 Memory, 186 Routing and 124 Observability tests. The combined lifecycle case ran only in the repository. Installed RC1 checks passed for nine output schemas, twelve registered routes and owner checks. Real Desktop resizing, keyboard navigation and input methods still need confirmation.

**P2-3 and P2-5 · 14 December 2026.** Release passed 419 repository tests without skips and 27/27 separate Context tests passed. Isolated packages passed 75 Memory, 186 Routing and 120 Observability tests. Only the combined lifecycle case was skipped in isolation and passed in the repository. Installed SDK checks covered nine output schemas, twelve routes, authorization, Context fallback and Observability smoke tests. The persistence probe recovered 65/65 originals across processes in 195 pages without appending events. The character budget allowed 29 measured pairs and the estimate was marked partial. The independent native operation still changed three protected results. Keep active pruning disabled. No live Desktop acceptance or policy promotion took place.

**P2 follow-up · 14 December 2026.** The release run passed 416 repository tests with no skips, including combined lifecycle coverage. The separate Context suite passed 25/25. Isolated packages passed 75 Memory, 184 Routing and 119 Observability tests. Only the combined lifecycle test was skipped in isolation. The installed SDK check validated nine output schemas and registered twelve routes. Synthetic tests covered new owner endpoints, stale responses, duplicate confirmations, clipped windows and changes of cause. The bilingual evaluation used synthetic embeddings. Desktop interaction and real provider quality remain unverified.

**14 December 2026.** The release run passed 411 repository tests with zero skips, including combined lifecycle coverage. Separate Context tests passed 25/25. Isolated packages passed 72 Memory, 184 Routing and 117 Observability checks. The isolated Observability package skipped the combined lifecycle case by design. The synthetic bilingual evaluation passed. Installed RC1 checks passed for nine output schemas, ten route registrations, authorization probes, Memory approval, parallel recall and Context fallback. The independent native comparison still shortened three protected results. All 65 originals were recovered across processes. No live profile was loaded or changed.

The original review reran **408 integrated tests and 22 Context tests**, all passing with zero skips. These 430 checks overlap with the [broader RC1 run](implementation.md). The additional reproductions used temporary SQLite data, simulated sessions and installed Electron SDK probes. Live Desktop behavior remains unverified.

1. Add a failing regression for each finding in the affected suite before changing behavior. Record the observed failure and the passing result against the same fixture.
2. Run the [development checks](../development.md) for each affected plugin, then the integrated release checks and separate Context suite. Repeat the installed probes for host behavior. Verify rollback and reopen on disposable copies.
3. Exercise optional services independently. Check Context budget changes during Memory recall, missing or slow telemetry during selection, and separate recommendation and execution evidence. Keep plugin databases independent and telemetry free of private payloads.
4. Follow [Desktop acceptance](../development.md#desktop-and-ui-acceptance) for owner and guest access, delayed responses, English and Chinese labels, and narrow layouts. Record the loaded build and profile separately from source results.
5. Update this register and the relevant operations guide when each change lands. Record source, SDK and live evidence separately. Keep any host-dependent gate open until its acceptance condition is observed.
