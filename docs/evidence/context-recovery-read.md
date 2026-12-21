# Context recovery-read cost profile

**Status:** Measurement complete; review-revision runner rerun exited 0. The fixture probe and this evidence file were added at detached historical task root `/private/tmp/my-dsh-plugin-batch1-d114802-context` (HEAD `d114802f592f748929132c20b42837678da77ac0`, clean before edits). No commit was made and no production, authorization, semantics, compaction, cache, live-profile, provider, billing, or real-model-eval change was made. This document and [`dsh-context/test/recovery-read-profile-sdk.mjs`](../../dsh-context/test/recovery-read-profile-sdk.mjs) are the only new files.

## Scope and method

The probe profiles the checkout Context read path against the installed public SDK under the installed Desktop binary:

| Item | Value |
| --- | --- |
| Desktop / runtime | `0.3.0-rc.4` |
| Electron / Node in `ELECTRON_RUN_AS_NODE=1` | `44.11.5` / `v24.22.3` |
| Installed query/Context packages inspected | `dsh-session-query` `0.3.0-rc.4`, `dsh-session-query-sqlite` `0.3.0-rc.4`, `dsh-session-store` `0.3.0-rc.4`, `dsh-session-data-persisted` `0.3.0-rc.4`, `dsh-session-persistence-jsonl` `0.3.0-rc.4`, `dsh-compaction-tool-result-pruner` `0.3.0-rc.4` |
| Composition | Real installed JSONL persistence, SessionStore, Projection, and SQLite `sessionQuery` services; checkout Context plugin mounted with `mode: 'prune'`; synthetic in-process Agent/Session exec shape |
| Isolation | Disposable temporary JSONL/derived SQLite root; all session IDs, events, tool calls and pages are synthetic |
| Provider / live data | 0 provider calls; no live profile, private content, Desktop process or alternate server |
| Write scope | Evidence and fixture probe only; no cache implementation |

The probe follows the existing [native E2E pattern](../../dsh-context/test/session-query-e2e-sdk.mjs). It instruments the installed `SessionQueryEngine` prototype for `readSurface`/`readEvent` call counts and durations, and instruments each fixture Session's `snapshotEvents()` to count the event arrays the native service observes. It also snapshots the actual `readTicket` fields (`scopeKey`, revision/header version, head, `contentGeneration`, `replaceGeneration`, `own`) before and after each measured operation. A separate byte-accounting pass serializes those observed arrays and the native/tool results after timing. The [read-cost section](../plugins/native-compression-engine.md#read-costs-and-freshness) and the current [tool handlers](../../dsh-context/index.js#L328-L407), [read dispatch](../../dsh-context/engine/access.js#L22-L64), and [native exact/surface readers](../../dsh-context/engine/catalog.js#L593-L671) define the path being measured.

Installed source inspection confirms that both `readSurface` and `readEvent` load a live-preferred corpus snapshot and that `snapshotLive` clones every event in the log through `session.snapshotEvents().map(structuredClone)`. `readSurface` then folds/validates the whole log and returns the current surface; `readEvent` returns one target plus the requested window. A per-page read therefore pays enumeration and exact-read full-log work even when one page is returned.

### Fixtures and cohorts

Every fixture starts from the same deterministic long-session shape: filler turns, 40 native-pruned tool results, and a 12,097-UTF-16-unit target original whose emoji surrogate pair sits across the 4,096-unit page boundary. Reference pages are computed from the legacy `session.eventAt` target text (not from plugin helpers).

| Scale | Events | Surface nodes | Initial snapshot JSON bytes | Target seq | Target text units | Page units (offsets 0 / 4095 / 8191) | Pruned / recoverable |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `4k` | 4,460 | 80 | 1,106,243 | 4,100 | 12,097 | 4,095 / 4,096 / 3,906 | 40 |
| `17k` | 16,748 | 80 | 2,170,039 | 16,388 | 12,097 | 4,095 / 4,096 / 3,906 | 40 |

Cohorts:

- **cold** — 15 status samples and 15 page samples per scale, each on its own fresh fixture (30 cold fixtures per scale, 15 per tool; the JSON reports `coldFixturesPerTool: 15` and `coldFixturesPerScale: 30`), with no prior tool read on that fixture. A four-iteration warm-up on an unrelated fixture precedes the measurements at each scale; "cold" means no prior read on the fixture, not a cold process.
- **repeat-stable-head (forced)** — one fixture per scale; 15 rounds of `context_status` plus reads of all three pages (45 page samples), with no log write between any calls. This is a forced same-revision/same-head cohort.
- **post-append** — one fixture per scale; one modeled logged tool-call turn of 7 events is appended before every status/read pair (15 pairs).
- **logged-tool-call (modeled)** — one fixture per scale; each page read is followed by the 7-event logged tool-call turn carrying that page (turn/start, step/start, assistant tool-call, tool/call, tool/result, step/end, turn/end); 5 three-page cycles (15 page samples). This models Host log writes through the public `Session.append` path; it is not a real Agent/model/tool loop.

The two executed log-writing cohorts wrote 15 × 7 = 105 events per fixture. Final sizes were 4,565 events / 1,186,628 bytes (post-append `4k`), 4,565 / 1,185,678 (logged `4k`), 16,853 / 2,250,574 (post-append `17k`), and 16,853 / 2,249,624 (logged `17k`).

## Latency results (original 2026-12-21 run; measurement path unchanged; retained)

All times are milliseconds from `performance.now()` around each direct in-process tool `execute` call and around each native call. Quantiles are nearest-rank: for the n=15 groups the reported p95 is the maximum sample, while the n=45 repeat-page group's p95 is the 43rd of 45 sorted samples, not the maximum. These are not full Agent/model-turn latencies. The review revision changed only the analysis/reporting (reuse-ticket snapshots outside the timed region, same-instance adjacency, within-pagination detection and cold-fixture accounting), not the measured fixtures, call sequence, sample sizes or timing points, so this original table is retained; the revised-run outputs are recorded under [Review revision verification](#review-revision-verification-2026-12-21).

| Scale | Cohort | Tool | n | Native calls/sample (readSurface/readEvent) | Tool p50 / p95 | readSurface p50 / p95 | readEvent p50 / p95 | Returned amount |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: | --- |
| 4k | cold | `context_status` | 15 | 1 / 0 | 4.898 / 5.720 | 4.794 / 5.598 | — | 40 IDs |
| 4k | cold | `context_read` | 15 | 1 / 1 | 8.548 / 9.773 | 4.682 / 5.533 | 3.726 / 4.015 | 4,095 units |
| 4k | repeat-stable-head | `context_status` | 15 | 1 / 0 | 4.940 / 5.420 | 4.852 / 5.359 | — | 40 IDs |
| 4k | repeat-stable-head | `context_read` | 45 | 1 / 1 | 8.209 / 8.606 | 4.486 / 4.898 | 3.636 / 3.817 | 4,095 units (p50 of 4,095 / 4,096 / 3,906) |
| 4k | post-append | `context_status` | 15 | 1 / 0 | 4.760 / 5.051 | 4.713 / 5.007 | — | 40 IDs |
| 4k | post-append | `context_read` | 15 | 1 / 1 | 8.464 / 8.953 | 4.687 / 5.220 | 3.695 / 4.046 | 4,095 units |
| 4k | logged-tool-call | `context_read` | 15 | 1 / 1 | 8.400 / 8.947 | 4.552 / 4.981 | 3.770 / 4.265 | 4,095 units (p50) |
| 17k | cold | `context_status` | 15 | 1 / 0 | 15.924 / 17.377 | 15.824 / 17.241 | — | 40 IDs |
| 17k | cold | `context_read` | 15 | 1 / 1 | 29.681 / 32.893 | 16.030 / 16.720 | 13.425 / 16.354 | 4,095 units |
| 17k | repeat-stable-head | `context_status` | 15 | 1 / 0 | 15.738 / 17.799 | 15.671 / 17.724 | — | 40 IDs |
| 17k | repeat-stable-head | `context_read` | 45 | 1 / 1 | 28.962 / 30.298 | 15.762 / 16.732 | 13.093 / 13.758 | 4,095 units (p50) |
| 17k | post-append | `context_status` | 15 | 1 / 0 | 16.473 / 17.632 | 16.399 / 17.567 | — | 40 IDs |
| 17k | post-append | `context_read` | 15 | 1 / 1 | 29.810 / 31.906 | 16.461 / 17.588 | 13.539 / 14.624 | 4,095 units |
| 17k | logged-tool-call | `context_read` | 15 | 1 / 1 | 29.779 / 33.146 | 16.392 / 17.869 | 13.139 / 15.138 | 4,095 units (p50) |

Across the 270 latency samples there were 450 native calls in total: 270 `readSurface` and 180 `readEvent`. Every `context_status` sample made exactly one `readSurface` and no `readEvent`; every `context_read` sample made exactly one of each. Enumeration (`readSurface`) is the larger component of both tools and grows with the log (about 4.5–4.9 ms at 4,460 events and 15.7–16.5 ms at 16,748 events at p50). `context_status` returned `available: false` in this harness because no step estimate was committed; it still performed the recoverable-ID enumeration path under test.

## Reuse-ticket stability and log advances

The Session header format version (`session.header.version`) is `4` in all 270 latency samples and stayed constant within all measured operations. It is reported separately from the reuse ticket and is not the sole stability test. Each measured operation records the checkout `readTicket` fields: `scopeKey` (derived by checkout code from the installed Session), revision/header version, head, `contentGeneration`, `replaceGeneration`, and `own`. The scope key includes session identity, format version, workspace/lineage and profile fields. A pair is counted as reuse-ticket-stable only when it has the **same Session instance and same scope key**, and the same head (`seq`), `contentGeneration`, and `replaceGeneration`. Adjacent comparisons are restricted to reads in the same Session instance; cold reads come from separate fixture instances and are never treated as adjacent. The aggregate table also restricts adjacent same-session transitions (cold status and read groups both have 0 pairs; repeated status 14/14 stable; post-append status/read 14/14 with head advance).

Actual ticket observations across the 270 latency samples: header format version values `[4]`; `contentGeneration` values `[40]`; `replaceGeneration` values `[40]`; 66 distinct reuse scope keys (60 cold fixture instances plus 6 cohort instances). The modeled appends did not change either generation counter; only the head advanced in the log-writing cohorts. Stability failures below are therefore head changes, not header-format or generation changes.

| Scale | Cohort | Read samples | Sessions | Same-instance consecutive pairs | Consecutive stable | Within-pagination pairs | Within-pagination stable | Consecutive head advances | Within-pagination head advances | Head delta |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 4k | cold | 15 | 15 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| 4k | repeat-stable-head | 45 | 1 | 44 | 44 | 30 | 30 | 0 | 0 | 0 |
| 4k | post-append | 15 | 1 | 14 | 0 | 0 | 0 | 14 | 0 | +7 |
| 4k | logged-tool-call | 15 | 1 | 14 | 0 | 10 | 0 | 14 | 10 | +7 |
| 17k | cold | 15 | 15 | 0 | 0 | 0 | 0 | 0 | 0 | — |
| 17k | repeat-stable-head | 45 | 1 | 44 | 44 | 30 | 30 | 0 | 0 | 0 |
| 17k | post-append | 15 | 1 | 14 | 0 | 0 | 0 | 14 | 0 | +7 |
| 17k | logged-tool-call | 15 | 1 | 14 | 0 | 10 | 0 | 14 | 10 | +7 |

A true within-pagination pair requires the previous read's `next` to equal the current read's offset for the same requested sequence and Session instance. Thus the **forced** stable-head cohort observed 30/30 stable within-pagination pairs (and 44/44 stable same-instance consecutive pairs), while the **modeled logged** cohort observed 0/10 stable within-pagination pairs (and 0/14 stable consecutive pairs): all 10 within-pagination pairs advanced the head by 7 events. The post-append repeated page-0 cohort had no within-pagination pair (the previous `next` was 4095 but the next offset was 0) and 0/14 stable consecutive pairs. The cold cohort had no same-session adjacent read pairs. The logged cohort has 15 modeled append writes (the last follows the final read); the post-append cohort has 15 writes before its 15 reads. Because the proposed reuse condition is discarded on head advance, these modeled transitions provide no same-head reuse opportunity. These are synthetic transitions, not a production Agent-loop reuse rate.

## Returned amount versus Host work

Snapshot JSON bytes are the serialized UTF-8 size of the event array returned by the fixture Session's `snapshotEvents()` to the native reader. The native service then clones every event again, so serialized bytes are a work-payload proxy, not an allocation or retained-memory measurement. "Native result bytes" are serialized sizes of what the installed `readSurface`/`readEvent` returned; "tool result bytes" are the plugin's returned JSON object that the tool renderer exposes.

| Scale / head | Tool | Snapshot calls × events (JSON bytes) | Native result bytes (`readSurface` / `readEvent`) | Plugin result bytes | Returned amount |
| --- | --- | --- | --- | ---: | --- |
| 4k / 4,460 | `context_status` | 1 × 4,460 (1,106,243) | 236,384 / — | 430 | 40 IDs |
| 4k / 4,460 | `context_read` page 0 | 2 × 4,460 (2,212,486) | 236,384 / 25,185 | 4,155 | 4,095 units |
| 4k / 4,460 | `context_read` page 0 repeated same head | 2 × 4,460 (2,212,486) | 236,384 / 25,185 | 4,155 | 4,095 units |
| 4k / 4,467 | `context_status` | 1 × 4,467 (1,111,602) | 241,227 / — | 433 | 40 IDs |
| 4k / 4,467 | `context_read` page 0 | 2 × 4,467 (2,223,204) | 241,227 / 25,185 | 4,155 | 4,095 units |
| 17k / 16,748 | `context_status` | 1 × 16,748 (2,170,039) | 236,587 / — | 470 | 40 IDs |
| 17k / 16,748 | `context_read` page 0 | 2 × 16,748 (4,340,078) | 236,587 / 25,193 | 4,155 | 4,095 units |
| 17k / 16,748 | `context_read` page 0 repeated same head | 2 × 16,748 (4,340,078) | 236,587 / 25,193 | 4,155 | 4,095 units |
| 17k / 16,755 | `context_status` | 1 × 16,755 (2,175,408) | 241,434 / — | 473 | 40 IDs |
| 17k / 16,755 | `context_read` page 0 | 2 × 16,755 (4,350,816) | 241,434 / 25,193 | 4,155 | 4,095 units |

For one page at the initial heads, the Host observed two whole-log snapshots (2 × 4,460 or 2 × 16,748 events; about 2.21 MB or 4.34 MB serialized) while the plugin returned 4,155 JSON bytes. At the initial 4k head that is about 532× the page result; at the initial 17k head about 1,045×. `context_status` observed one whole-log snapshot for 430–470 result bytes (about 2,573× at 4k and 4,617× at 17k). The native `readSurface` result itself stays roughly constant (about 236–241 KB, the 80-node surface plus header), while its snapshot input doubles between these scales. Native `readEvent` returns about 25 KB because it carries the full 12,097-unit target event, from which the plugin slices one 4,096-unit page.

## Controls

- Pre-aborted status and read each returned `available: false`, made 0 native calls, observed 0 `snapshotEvents` calls, and disclosed no target marker.
- An unowned sequence (`session.seq + 5`) returned `available: false`, made one `readSurface` enumeration and zero `readEvent` calls (the denied request still paid one whole-log enumeration), and disclosed no marker.
- A head advance injected inside the native `readEvent` await (from 4,460 to 4,467 events) made the in-flight read fail closed with `available: false`; it made one `readSurface` and one `readEvent`, observed snapshots of 4,460 then 4,467 events, and disclosed no marker. The next normal read succeeded with byte-exact parity under the same revision.
- `repeat-stable-head` reads left session sequence and full snapshot digest unchanged at both scales (`seqUnchanged` and `digestUnchanged` true).
- All 180 latency page reads returned `available: true` and matched the reference page text exactly; all 90 status samples enumerated the target. Page 0 was 4,095 units because the emoji boundary required trimming one UTF-16 unit; the concatenated reference pages cover the full 12,097-unit target.
- Scope/lineage/workspace-switch/projection-disposal denial beyond these controls was not re-run here; the existing [native E2E probe](../../dsh-context/test/session-query-e2e-sdk.mjs) covers bookmark, foreign-scope, unowned, cancellation and guest-route denial.

## Recommendation and uncertainties

Enumeration cost is measurable and material in this synthetic harness: `readSurface` is about 55% of a page read's native total and about 98–99% of `context_status` latency, and it scales with event count. Meaningful reuse was **not** demonstrated: reuse-ticket stability was 30/30 within-pagination only in the forced no-write cohort, whereas the modeled logged cohort had 0/10 stable within-pagination pairs and 0/14 stable same-instance consecutive pairs because the head advanced by 7 events; the post-append cohort likewise had 0/14 stable consecutive pairs and no within-pagination pair. Under the proposed invalidation on head advance, those reads would be misses.

**Do not recommend a separate cache experiment from this evidence alone.** Keep the current path for now. Revisit only if an authorized read-only Agent-loop or tool-dispatch trace shows a meaningful rate of same-head repeated reads and a supported retained-byte measurement confirms a bounded memory cost. This probe does not establish production reuse, retained bytes, or end-to-end benefit.

**Peak retained bytes: unknown.** No cache/page store exists. The checkout plugin retains only per-session accounting and scope records; the installed live read path uses ephemeral snapshots. No supported heap/retained-byte profiler was available in this Electron Node composition, so no retained-byte number is claimed.

Other limitations: measurements are direct, in-process tool calls with a synthetic Agent/Session shape, after a warm-up, on one host and run; they exclude model/provider latency, tool-dispatch overhead and the cost of the modeled log writes themselves. Timings have no GC control or confidence intervals. The logged transitions use public `Session.append` writes, not a real model/Agent loop. The cold and post-append/logged page groups and all status groups have n=15 (p95 equals the maximum for those groups); the repeated page group has n=45, whose p95 is not the maximum. Byte accounting is a serialized-payload proxy and does not account for `structuredClone` allocations or garbage-collection behavior.

## Review revision verification (2026-12-21)

The revised runner was independently rerun in the same environment below; it exited 0 in 10.3 s and wrote 192,102 bytes of JSON to stdout. As described above, the review revision changed analysis/reporting only: reuse-ticket snapshots are taken outside the timed region, adjacency is restricted to the same Session instance, within-pagination pairs require the prior `next` to match the next offset, and cold fixture counts/ticket observations are reported explicitly. The measured tools, native calls, fixtures, sample sizes and timing points are unchanged, so the original dated latency table is retained.

Exact revised JSON report excerpts:

```json
{
  "assertionSummary": {
    "latencySamples": 270,
    "readSamples": 180,
    "statusSamples": 90,
    "pageParityPassed": 180,
    "statusTargetEnumerated": 90,
    "nativeCallCountsMatchedExpected": 270,
    "headUnchangedWithinOperations": 270,
    "headerFormatVersionStableWithinOperations": 270,
    "reuseTicketStableWithinOperations": 270,
    "coldFixturesPerTool": 15,
    "coldFixturesPerScale": { "4k": 30, "17k": 30 }
  },
  "ticketObservations": {
    "headerFormatVersionValues": [4],
    "contentGenerationValues": [40],
    "replaceGenerationValues": [40],
    "reuseScopeKeyCount": 66
  },
  "fixtureDesign": {
    "sampleCounts": {
      "coldFixturesPerTool": 15,
      "coldFixturesPerScale": 30,
      "coldStatusSamplesPerScale": 15,
      "coldReadSamplesPerScale": 15,
      "repeatedRoundsPerScale": 15,
      "pagesPerRepeatedRound": 3,
      "postAppendSamplesPerScale": 15,
      "loggedCyclesPerScale": 5,
      "pagesPerLoggedCycle": 3
    }
  }
}
```

Revised read-trajectory denominators were identical at both scales:

| Cohort | Same-instance consecutive pairs (stable/denominator) | Within-pagination pairs (stable/denominator) | Consecutive head advances | Within-pagination head advances |
| --- | ---: | ---: | ---: | ---: |
| cold | 0/0 | 0/0 | 0 | 0 |
| repeat-stable-head | 44/44 | 30/30 | 0 | 0 |
| post-append | 0/14 | 0/0 | 14 | 0 |
| logged-tool-call | 0/14 | 0/10 | 14 | 10 |

## Verification status

- `node --check dsh-context/test/recovery-read-profile-sdk.mjs` passed after the review revision.
- The original Electron Node probe and the revised runner both exited 0 and reported 0 provider calls and no live-profile access.
- `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs plan` exited 1 **only** because the documentation check reported `Evidence is not reachable from the implementation register: docs/evidence/context-recovery-read.md` and skipped 18 optional Harness checkout links. Plan checks passed; no check timed out, was unavailable, or was skipped by the verifier. The shared implementation register was intentionally not edited; the lead links this evidence in the aggregate.
- Working-tree whitespace check was clean. No commit was made.

## Reproduction

Run from a checkout containing `dsh-context/` with the installed Desktop binary in Node mode; plain Node cannot resolve the ASAR SDK imports. The historical detached task root is recorded in Status above and is not part of the durable reproduction path. The probe creates and removes its own disposable temporary data and prints the JSON report to stdout.

```sh
node --check dsh-context/test/recovery-read-profile-sdk.mjs
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  dsh-context/test/recovery-read-profile-sdk.mjs
```

Observed environment: Desktop `0.3.0-rc.4`, Electron `44.11.5`, Node `v24.22.3`, shell Node `v26.5.0` (syntax check only). The revised probe exited 0; the JSON report was 192,102 bytes and reported 0 provider calls and no live-profile access. The fixture runner is [`dsh-context/test/recovery-read-profile-sdk.mjs`](../../dsh-context/test/recovery-read-profile-sdk.mjs). No shared implementation register or other shared file was edited.
