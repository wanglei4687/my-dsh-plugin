# Compute and Memory performance evidence

Historical observations moved from the [implementation register](../plugins/implementation.md#detailed-evidence). Commands, versions and outcomes describe their recorded runs, not current acceptance or authorization. Use the [roadmap](../roadmap.md) for active work.

## CMP-00 current JavaScript and SQLite profiling

**16 December 2026 · base `baaab90531a2edb8235b9ef56d31873bb8ae693f` with the recorded dirty tree and this delivery · shell Node v26.5.0 · installed DSH 0.3.0-rc.2.** The [profiler](../../scripts/compute-profile.mjs), [focused tests](../../scripts/compute-profile.test.mjs) and [baseline report](compute-cmp-00-2026-12-16.json) are development-only. They call the real Context `plan`, Memory `openStore().search`, Observability `openDatabase().query({view:"overview"})` and Routing `selectV2` implementations with synthetic temporary fixtures. No production plugin, registration, Host contract, live profile, provider configuration or default changed. No Rust, native addon, adapter, network call, embedding generation, context write or pruning was introduced.

### Baseline and measured results

The recorded run was `node scripts/compute-profile.mjs --scale baseline --output docs/evidence/compute-cmp-00-2026-12-16.json`, run ID `fe368922-d1ac-4b69-912a-8fe7341bc12f`, seed 1, five warmups and 150 measured iterations per group. Environment: Apple M4, 10 CPU cores, 24 GiB RAM, macOS arm64, Node v26.5.0. The report records `sourceDirty: true`; no clean-tree or committed-revision claim is made. Setup and correctness checks precede the measured loops.

| Workload and fixture | Wall P50 ms | Wall P95 ms | Wall P99 ms | Event-loop delay P99 ms | Operations/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Context candidate bound: 32 completed turns × 64 results, 4,161 events, 2,048 nodes; 32-candidate exit | 0.218 | 0.341 | 0.483 | 1.715 | 4,316.0 |
| Context character bound: six inspected candidates exceed 500,000 chars; five returned | 0.010 | 0.044 | 0.107 | 3.258 | 37,023.4 |
| Memory keyword: 2,000 records | 34.474 | 36.916 | 40.880 | 42.107 | 28.7 |
| Memory semantic: 2,000 records × 64 dimensions, fixed vector | 102.142 | 108.702 | 125.449 | 126.681 | 9.7 |
| Memory hybrid: both channels | 138.411 | 159.874 | 181.272 | 182.583 | 7.1 |
| Observability overview: 2,000 turns, 4,000 model calls and 2,000 tool calls | 13.821 | 15.248 | 20.127 | 20.316 | 71.0 |
| Routing `selectV2`: 128 candidates | 0.113 | 0.146 | 0.158 | 1.418 | 8,792.3 |

Values above are rounded from the JSON report. The report also contains per-group process user/system CPU, sampled and maximum RSS, filesystem counters, SQLite DB/WAL/SHM bytes, exact dataset shapes and correctness digests. Peak sampled RSS was 165,330,944 bytes; the corresponding final raw maximum RSS was 161,456 KiB. All measured `fsRead`/`fsWrite` deltas were zero in these warm runs, so no cold-cache or disk-throughput conclusion is available. Filesystem counters are operations, not bytes. CPU/process counters include timer yields and other process work; operation wall time and throughput exclude yields.

The Memory semantic/hybrid paths are the largest observed synchronous hotspots in this fixture. The measurements do not isolate sqlite-vec distance computation, SQLite scope/conflict filtering, FTS or JavaScript ranking, and do not prove quadratic complexity or a Rust benefit. Investigate query plans and optimized TypeScript/SQLite before computation migration. Synchronous event-loop delay tracks blocking operation time and is not the proposal's background-work P99 SLO. The Routing pool deliberately replicates one capability profile, so it measures scoring throughput rather than diverse capability-resolution branches. None of the proposed capacity targets is validated.

Correctness anchors include Context `{candidates:32, estimatedSavings:384000, partial:true}` and `{candidates:5, estimatedSavings:485000, partial:true}`, deterministic Memory channel winners, exact Observability turn/attempt/token totals, and a 128-row Routing ranking with the existing strict/eligibility behavior unchanged. A separate one-iteration, zero-warmup rerun reproduced every workload digest and correctness object and removed its temporary directory. Fixture databases and output reports contain no temporary absolute path or private payload.

### Verification and review

| Check | Actual result |
| --- | --- |
| `node --test scripts/compute-profile.test.mjs` | Lead: 12 passed, zero failed/skipped. Independent reviewer also ran 12/12 successfully. Covers argument/API bounds, statistics, digest determinism, all smoke workloads, scaled baseline shapes/caps and cleanup. |
| Default baseline | Exited 0 and wrote the linked report; 150 iterations per group. |
| Digest reproduction | All four workload digests and correctness objects matched; temporary directory removed. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs plan` | Passed: 32 documents, 550 links, 220 anchors, 16 JSON examples, 22 command references, zero unverified references; plan and whitespace checks passed. |
| Independent technical review | Fresh read-only DeepSeek V4 Pro returned **ACCEPT**, no P0/P1. Five P2 clarifications were resolved: this evidence entry, Node 26 RSS KiB units, a Context comment, replicated Routing-profile limits, and synchronous event-loop interpretation. |
| Not run / not established | Full six-plugin suite, release/package matrix, installed SDK and live Desktop were not rerun because no production plugin changed. No cold cache, proposal-scale workload, native loading, Rust contract, adapter, provider embedding or migration benchmark was run. |

The initial implementation incorrectly changed only iteration counts at baseline scale. Lead review rejected it; a correction materially scaled every dataset and split the incompatible Context cap cases before the recorded run. The final baseline remains dirty-tree evidence because automatic commits, snapshots, branches and stash-like cleanup were not authorized or performed.

### Delegation and actual usage

Requested, selected and assistant-message execution endpoints matched for every child. Terminal outcomes and actual identity were read through read-only Routing records. The reviewer was a fresh child isolated from both implementation children.

| Work ID | Recommendation | Requested = selected = executed | Terminal |
| --- | --- | --- | --- |
| `cmp-00-profile` | `07a0f3af-d6e7-43d3-8944-18a7d8c9bfeb` | `deepseek-official/deepseek-v4-pro` | Completed |
| `cmp-00-doc-reconcile` | `ba615f8d-5d6f-42b8-9f36-d97ae38607f4` | `deepseek-official/deepseek-flash` | Completed |
| `cmp-00-profile-correction` | `7cead88e-7919-4bb4-b6d2-d23b11dea666` | `deepseek-official/deepseek-v4-pro` | Completed |
| `cmp-00-independent-review` | `fe1161c2-9c62-40c6-be0f-9b653bab2b5a` | `deepseek-official/deepseek-v4-pro` | Completed |

Combined selection estimates were **70,000 tokens**, not actual usage. Provider-reported child `shadow` rows total **5,881,842 tokens**: 240,811 input, 169,159 output, 5,471,872 cache-read and zero cache-write tokens. These totals include cached tokens and every child assistant message; reasoning is not separately reported. Lead token usage is unavailable and is not included. Actual fresh-input usage alone exceeded the 120,000-token reassessment point, so this batch stopped after mandatory CMP-00 verification rather than starting CMP-01. CMP-01 is the next eligible package; its signed-Desktop native loading and lifecycle gates remain open.

## Memory query plan probe

**16 December 2026 · Node v26.15.0 · exploratory source check.** This follow-up supersedes the next-step recommendation in the CMP-00 entry. The [roadmap](../roadmap.md#compute-engine-delivery-order) now calls for CMP-00A before native compatibility work.

An in-memory [Memory store](../../dsh-memory/storage-sqlite.js) held 2,000 global records with 64 identical FP32 components of 0.5 per vector, no tags, and `alpha` on every third row starting at zero. The other rows used `bravo`. A global hybrid search used `alpha`, the same vector, limit 10 and minimum score zero. An inline Node probe captured the SQL prepared by the real search, inspected plans with NULL placeholders and timed the real bound searches. It added the [candidate partial expression index](../plugins/compute-engine-proposal.md#controlled-comparison) only to that in-memory database.

| Variant | Correlated conflict lookup in both branches | Sixth fastest of ten timed calls after one warmup |
| --- | --- | ---: |
| Existing schema | `memories_lineage (project_key=?)` | 143.16 ms |
| Candidate index | `experiment (project_key=? AND <expr>=?)` | 1.64 ms |

Both returned IDs 1, 4, 7, 10, 13, 16, 19, 22, 25 and 28. The fixed order, single process, tied vectors and in-memory database limit interpretation. This observation supports testing the conflict lookup. It leaves full ranking and scope parity, disk and write costs, representative P95 and Rust benefit unverified. CMP-00A remains open.

## CMP-00A Memory search attribution

**16 December 2026 · source fixtures only · [measurement report](compute-cmp-00a-2026-12-16.json).** The partial expression index removed most of the measured search cost. Save latency failed the proposed 10% regression limit. Keep the index experimental. Investigate save cost and WAL checkpoint variability before proposing a separately scoped migration. No residual CPU operation currently warrants CMP-01.

Reproduce with `node scripts/compute-profile.mjs --compare-memory --scale baseline` (stdout, or supply an unused `--output` path). Use `--scale smoke` for a fast contract check. This run collected the paired timings, extended parity and write recheck in stages during development. The final CLI combines the stages and was checked at smoke scale. The full CLI was not rerun end to end.

Apple M4, Node 26.15.0, SQLite 3.55.0, sqlite-vec v0.1.9, WAL, no sqlite_stat1. The seed-1 CMP-00 Memory digest matched before comparison. Three fresh file pairs in one process alternated original/candidate order. Each group used five warmups and 150 measured calls. Only the original 2,000-row, 64-dimensional global fixture was timed for the primary comparison. Precomputed vectors exclude embedding time. The table shows each warm P95 in milliseconds and the median of paired percentage reductions.

| Search | Original | Candidate | Reduction |
| --- | --- | --- | ---: |
| Keyword | 38.38 / 37.13 / 38.86 | 1.13 / 0.79 / 1.60 | 97.06% |
| Semantic | 128.67 / 108.53 / 113.62 | 1.97 / 3.30 / 1.79 | 98.42% |
| Hybrid | 166.63 / 151.67 / 150.22 | 1.97 / 1.93 / 2.34 | 98.73% |
| Strict hybrid | 153.30 / 150.18 / 151.16 | 2.09 / 1.95 / 2.24 | 98.64% |

Both bound hybrid plans changed the correlated lookup from project-only to project plus expression. Diagnostic vector and FTS calls fell from 111–114 and 37–39 ms to 1.13–1.38 and 0.51–0.59 ms. JS replay P95 stayed below 0.1 ms including query construction and stub dispatch. Synchronous hybrid event-loop P99 fell from 155–188 to 3.28–3.71 ms. Reopen timings are separate first searches, without OS cache eviction. These observations do not establish background or Desktop SLOs.

The candidate added 28,672 logical database bytes and a 37,112-byte build WAL. Build time in the primary pairs ranged from 0.76 to 1.24 ms. WAL sizes after saves and updates include warmups and reflect file lengths after checkpoint reuse, not cumulative bytes written. Initial save and update P95 changes varied in direction (median increases 60.58% and 22.76%). Three fresh write-only pairs showed save P95 rising from 0.489 / 1.395 / 1.140 to 1.606 / 2.070 / 1.298 ms, a median paired increase of 0.675 ms or 48.39%. Update direction remained unstable. Other development checks overlapped part of the primary run. The recheck was separate. These observations do not isolate the cause of the write regression.

All primary ordered result comparisons and integrity checks passed. Another 44 comparisons per shape (2K × 64, 2K × 1,024 and 10K × 64) checked parity only. They cover scope, active conflicts, expiry, archives, historical intervals, tags, pins, kind/entity filters, ties, missing and selective terms, strict threshold and tier reversal. Full-row hashes include generated timestamps and are comparable within a pair only. The historical CMP-00 digest is the cross-run anchor.

Verification passed for both smoke commands, 16 profiler tests and 83 Memory tests. The experiment did not change the store, production schema, host, or provider settings.

The plan verifier and diff checks passed. Independent read-only Codex review (`cmp_review`, initial and focused follow-up) found no P0/P1 issues. The stronger strict-ranking fixture and reporting clarifications are included. The reviewer inspected source and evidence using lead-reported test results. Estimated review budgets were 10K input / 1K output and 5K input / 500 output. Actual provider usage and endpoint telemetry were unavailable.

## Memory write lookup follow-up

**16 December 2026 · [write measurements](compute-write-2026-12-16.json).** The [store](../../dsh-memory/storage-sqlite.js) now uses the existing global and project content indexes for exact matches during preflight and transactional save. The old nullable predicate used only the project prefix of the lineage index. The [regression test](../../dsh-memory/test-memory-policy.mjs) reproduced that plan before the fix and checks both paths for plain and typed records with identical content in three scopes. No schema, WAL policy, embedding, approval, conflict or transaction changes.

The controlled run compared the store at `e951bf2` and the working tree, each with and without the proposed index. Each variant had a separate clone of the CMP-00 seed-1 fixture (2,000 global rows, 64 dimensions). Six rounds per checkpoint policy used five warmups and 150 timed calls per operation. Rotate the four variants between calls and reverse direction on alternate rounds, yielding once per set. Save unique untyped rows with the first precomputed vector, then update ID 1 with distinct text. Truncate the WAL before each group and measure passive checkpoint results afterwards. All 48 databases passed integrity checks and matched the recorded state fields within each round. No live provider, Desktop or profile was involved.

| Existing schema | Old median P95 | New median P95 | Median paired change |
| --- | ---: | ---: | ---: |
| Save, default WAL | 0.5031 ms | 0.2861 ms | −40.49% |
| Update, default WAL | 0.4435 ms | 0.4394 ms | +0.27% |
| Save, deferred checkpoint | 0.4359 ms | 0.2801 ms | −37.00% |
| Update, deferred checkpoint | 0.2876 ms | 0.2901 ms | −2.85% |

Save improved in all twelve pairs. Update direction varied. Changes are medians of within-round ratios. Timing covers local store operations only. The two checkpoint policies ran in separate blocks. The improvement persisted with automatic checkpoints disabled, but this cannot isolate the cause of the earlier 48.39% regression.

**Index decision.** With automatic checkpoints deferred on disposable connections, the expression index added 155 WAL frames across 155 inserts (2,241 to 2,396). The optimized path's incremental save P95 cost under default WAL was +2.42% interleaved but +19.46% in the separate three-pair sequential `repeatWrites('baseline')` recheck. The latter exceeds 10%. Do not deploy this index. Evaluate a search predicate that reuses the existing lineage index while preserving NULL lineage, visibility and conflict semantics before reconsidering migration. CMP-01 remains gated.

Verification passed for 84 Memory tests, 16 profiler tests, plan and whitespace checks. Independent read-only Codex review (`write_review`) inspected the diff and measurements and found no P0/P1 issues. The test now requires an actual content search in both plans. Estimated review input/output was 8K/700 tokens. Provider usage and endpoint telemetry were unavailable.

## Memory search with existing indexes

**16 December 2026 · [search and write evidence](compute-search-2026-12-16.json).** The [store](../../dsh-memory/storage-sqlite.js) now uses two branches of the current-search conflict check. Explicit sibling lineages match both columns of `memories_lineage`. A legacy sibling with NULL lineage can match only when its primary key equals the outer row's explicit lineage and differs from the outer ID. Both branches require the same project and an active sibling. Archived and as-of paths, thresholds, ranking, writes and schema are unchanged. No migration or expression index is needed.

The old plan failed the [focused regression](../../dsh-memory/test-memory-policy.mjs). Both vector and FTS plans now show the composite probe and primary-key lookup. The [profiler checks](../../scripts/compute-profile.test.mjs) require these probes on both schemas, including the experimental index fixture. The optional index is no longer required by either conflict probe.

Three alternating pairs used cloned WAL fixtures on Apple M4, Node 26.15.0, 2,000 global rows, 64 dimensions, seed 1, limit 10, precomputed vectors, five warmups and 150 timed searches per mode. Both sources included the prior write fix. The temporary harness loaded the proposed SQL before editing the store. The baseline hash matched the prior write evidence and the candidate hash matched the delivered source. The extended parity run completed before the edit. Other checks overlapped part of the timing run. These are local warm measurements excluding embedding and Desktop latency.

| Mode | Median original P95 (ms) | Median revised P95 (ms) | Median paired reduction |
| --- | ---: | ---: | ---: |
| Keyword | 37.30 | 1.03 | 97.21% |
| Semantic | 112.84 | 1.92 | 98.29% |
| Hybrid | 151.72 | 2.51 | 98.35% |
| Strict hybrid | 150.15 | 2.28 | 98.48% |

Hybrid event-loop P99 went from 162.79–165.28 ms to 3.26–6.00 ms. Ordered full results matched across all primary pairs and 132 parity-only cases at 2K × 64, 2K × 1,024 and 10K × 64. The post-edit command `node scripts/compute-profile.mjs --workloads memory --scale baseline` reproduced the CMP-00 digest and measured hybrid P95 of 2.55 ms.

Two separate six-round interleaved write checks used the same source hashes with default WAL. Median paired P95 changes were −0.53% and −1.00% for save, −3.91% and −2.12% for update. One first-run update pair rose 14.61%. No repeatable write regression was observed. All state comparisons and integrity checks passed. Stop at SQL remediation. There is no evidence here for native admission or larger-scale latency claims.

Memory 85/85, profiler 16/16, default and comparison smoke checks passed. Independent read-only Codex review (`search_review`) reported no P0/P1 findings. The lead verified distinct source hashes after measurements completed. Review estimates were 7K input and 650 output tokens. Provider usage and endpoint telemetry were unavailable.

## Memory scale at 100K vectors

**16 December 2026 · [two source runs](compute-memory-100k-2026-12-16.json) · [scale probe](../../scripts/compute-memory-scale.mjs).** Warm semantic retrieval missed the provisional 200 ms P95 target on both runs. Keep native integration gated. The residual cost is concentrated in vector SQL, but its CPU and data-access components have not been isolated.

Reproduce with `node scripts/compute-memory-scale.mjs --100k` under the [profiling budgets](../development.md#compute-profiling). Each process created a fresh WAL store of 100,000 global records using real saves, seed 1 and 1,024-dimensional FP32 vectors. Query the first vector and a common term with limit ten and minimum score zero. Five warmups preceded 100 measurements per mode in fixed order. No embedding provider, live data or host was used. Apple M4, 24 GiB, Node 26.15.0, SQLite 3.55.0 and sqlite-vec v0.1.9. Both reports match the delivered store hash. Run two added startup hash verification, static opcode diagnostics and guaranteed delay monitor cleanup.

| Search | P50 ms, runs 1 / 2 | P95 ms, runs 1 / 2 | P99 ms, runs 1 / 2 | Event-loop P99 ms, runs 1 / 2 |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 57.31 / 60.46 | 59.05 / 62.19 | 59.55 / 62.77 | 60.78 / 64.03 |
| Semantic | 268.94 / 269.40 | 294.52 / 279.69 | 327.81 / 298.15 | 329.25 / 299.63 |
| Hybrid | 329.03 / 327.58 | 338.23 / 332.55 | 355.09 / 347.89 | 356.52 / 349.18 |

Both runs returned identical ordered top-ten IDs per mode and passed integrity checks. Peak sampled fixture size was 478,438,472 bytes. Maximum sampled RSS during timed groups was 57,447,032 bytes. Total elapsed time through integrity verification was 85.95 and 87.35 seconds. These synchronous fixed-query tests do not establish concurrent capacity, cold-cache behavior, recall quality or Desktop responsiveness.

Separate hybrid diagnostic calls spent about 271 ms in the vector branch and 57 ms in FTS. Both branches still used the composite conflict lookup. In run two the vector statement contained cosine function instructions at addresses 19 and 71. Static addresses do not establish calls per row. Next measure scoring, row access and sorting independently, then compare an exact single-score alternative with current SQL. Preserve all visibility checks and test threshold and tie boundaries before considering production changes.

Verification passed for 18 profiler tests and 85 Memory tests. Independent read-only Codex review (`scale_review`, initial and follow-up) found no P0/P1 issues. Both lower-severity findings were addressed. Estimated input/output was 6K/500 and 2K/300 tokens. Provider usage and endpoint telemetry were unavailable.

## Memory single-evaluation vector retrieval

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** The [store](../../dsh-memory/storage-sqlite.js) `search` vector branch now materializes a narrow `WITH scored AS MATERIALIZED (SELECT m.id AS memory_id, 1-vec_distance_cosine(embedding,?) AS score ... WHERE ${where})` and joins the winners back for their fields, then applies `score>=?` and the original `ORDER BY score DESC, scope DESC, numeric m.id LIMIT`. SQLite previously re-evaluated the alias-referenced expression on every surviving row (N + survivors cosine calls), now N. No schema, index, DDL, WAL, write, embedding, approval or transaction change. Scope, visibility, conflict exclusion with NULL-lineage roots, kind/entity, thresholds, ties, limit, and the hybrid JS merge are unchanged. The [write lookup fix](#memory-write-lookup-follow-up) remains separate and intact.

The [scale probe](../../scripts/compute-memory-scale.mjs) gained an opt-in `--diag` mode with a counting UDF and component isolation. On a 500×64 disposable fixture the pre-change SQL issued 675 `vec_distance_cosine` calls versus 500 for the single-evaluation CTE; raw SQL and full-search parity were true.

| 100K retrieval | Semantic P50 / P95 / P99 ms | Hybrid P50 / P95 / P99 ms | Event-loop P99 semantic / hybrid ms |
| --- | ---: | ---: | ---: |
| Recorded optimized run ([evidence](compute-memory-100k-single-eval-2026-12-16.json)) | 195.2 / 203.0 / 216.3 | 250.1 / 256.6 / 263.5 | 217.7 / 264.8 |

The implementation child's same-version paired run (not a persisted evidence file) measured semantic P95 271.4 → 196.06 ms (−27.7%) and hybrid 326.7 → 253.56 ms (−22.4%) against a pre-change copy on Node v26.5.0/SQLite 3.53.3. Returned IDs matched the earlier [100K evidence](#memory-scale-at-100k-vectors) exactly. The earlier recorded baseline used Node v26.15.0/SQLite 3.55.0, so cross-file deltas are version-confounded; cite only the same-version paired delta. The 200 ms P95 target is **borderline, not cleanly met**: the recorded run's semantic P95 is 202.95 ms while the paired run is 196.06 ms.

**Decision.** The residual cost is the brute-force cosine scan over 100,000 × 1,024 FP32 vectors (~400 MB read and 102.4 M MACs per query), already executed by sqlite-vec in C with SIMD. JavaScript merge residual is ~0.13–0.23 ms. A Rust engine over the same full scan would add extraction/copy/serialization and cannot meet the proposed 20%-and-10 ms paired gain, so **no native admission for exact brute-force retrieval**. Remaining levers are pre-normalized dot-product storage (a write-path migration), ANN/quantization (requires recall-quality gates), or bounded asynchronous offload, because synchronous event-loop P99 remains ~218–265 ms against the 20 ms background target. Async worker evaluation is the next eligible work; CMP-01/CMP-02/CMP-03 stay gated.

Verification passed: Memory 85/85, profiler plus scale 21/21, `plan` and whitespace checks. Independent read-only DeepSeek V4 Pro review (`cmp-00b-independent-review`) returned ACCEPT with no P0/P1; three P2 notes were resolved by renaming the diagnostic `orderLimit` key to `twoReference`, documenting the software-version confound, and stating the target as borderline.

## Memory bounded async worker evaluation

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** A [dev-only async probe](../../scripts/compute-async-eval.mjs) and [worker](../../scripts/compute-async-worker.mjs) evaluate whether one reused `worker_thread` with its own read-only SQLite connection keeps the main loop responsive while the single-evaluation vector SQL runs. No production store, default, schema, write path or profile changed. The probe captures the exact vector SQL and frozen `now`/vector arguments from the real store so both paths read the same snapshot, and enforces 2 GiB disk / 480 s budgets.

| 100K semantic (30 iterations) | Sync | Async (worker) |
| --- | ---: | ---: |
| Wall P50 / P95 / P99 ms | 195.4 / 213.1 / 214.4 | 195.9 / 197.6 / 197.9 |
| Main-loop event-loop P99 ms | 215.9 | **1.17** (5,309 samples, max 1.91) |

Async overhead over sync was mean −0.63 ms (worker returns id+score rows while sync also hydrates full rows on the main thread). Top-K ids, scores and row digests were identical. Cancellation via `worker.terminate()` left `integrity_check` ok and the main loop recovered; the abandoned connection is read-only and wrote no WAL. Snapshot freshness holds: a main-thread `save` (id 100001) was visible to a fresh read-only worker, and read-only autocommit sees the latest committed WAL. No-write is size-level (db and -wal unchanged, `data_version` unchanged); `-shm` is excluded and a read-only reader was separately confirmed not to mutate it. See the [recorded report](compute-async-100k-2026-12-16.json).

**Decision.** A bounded worker offloads the ~200 ms synchronous block, meeting the 20 ms background event-loop target (P99 1.17 ms) at ~198 ms end-to-end with exact parity and no writes. This is the correct mechanism for interactive Desktop responsiveness; the exact brute-force scan remains sqlite-vec C/SIMD and still does not justify Rust. Production wiring of an async search path is a separate, authorized scope (plugin single-connection ownership, cancellation, snapshot freshness and queue bounds), not part of this evaluation. CMP-01/CMP-02/CMP-03 stay gated.

## Memory pre-normalized dot-product evaluation

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** A [dev-only probe](../../scripts/compute-normalized-eval.mjs) compares the delivered cosine path against a candidate that stores unit-normalized vectors and scores `1 - vec_distance_l2(embedding,?)^2 / 2`, which equals cosine on unit vectors. No production store, schema, write path or default changed. See the [recorded report](compute-normalized-100k-2026-12-16.json).

| 100K semantic (100 iterations) | Cosine | Normalized L2 |
| --- | ---: | ---: |
| Wall P50 / P95 / P99 ms | 200.8 / 228.7 / 263.0 | 139.3 / 150.5 / 156.7 |
| Event-loop P99 ms | 264.2 | 158.1 |

The candidate was ~34% faster (P95 −78.2 ms); every L2 sample (max 156.9 ms) was faster than every cosine sample (min 194.0 ms), so the direction is robust despite sequential (non-interleaved) timing. Returned top-10 ids were identical and the maximum score difference was 6.97e-7.

**Decision — migration not admitted.** Independent read-only DeepSeek V4 Pro review (`cmp-normalized-review`) returned ACCEPT on the benchmark with one **P1** and one P2 that gate a normalize-on-save migration. The ~7e-7 offset is not a uniform shift: it can report a tie in one path and a strict order in the other, and can change membership at any nonzero `minScore`, so it violates the proposal's zero ordering/threshold change gate. The current `idsIdentical` result holds only because the seed's top-10 scores are widely separated. Therefore exact retrieval stays on `vec_distance_cosine` single-evaluation (~196–203 ms P95, borderline), with bounded async offload for event-loop responsiveness. A safe wall-time reduction below 200 ms with headroom would require ANN or quantization, which are approximate and remain gated on an authorized recall-quality protocol. CMP-01/CMP-02/CMP-03 stay gated.

Verification passed: async probe 10/10; Memory 85/85; profiler plus scale 21/21; `plan` and whitespace checks. Independent read-only DeepSeek V4 Pro review (`cmp-00c-async-review`) returned ACCEPT with no P0/P1. Four P2 notes are recorded, not blocking: n=30 makes wall P95/P99 near single-sample extremes (the headline event-loop P99 has 5,309 samples); no-write is size-level not byte-level; reused-worker cross-iteration freshness and a `wal_checkpoint` after an abandoned reader remain unprobed.

## Memory production async search (shadow-first)

**16 December 2026 · Node v26.5.0.** The [store](../../dsh-memory/storage-sqlite.js) now exports `createSearch(db)` and `openStore().search` delegates to it, so the exact search closure runs over any database handle. The historical `async-search.js` implementation (moved to `dsh-memory/eval/` after this dated entry) keeps one reused worker with its own read-only SQLite connection (`readOnly: true, allowExtension: true`, sqlite-vec loaded, `enableLoadExtension(false)`) and concurrency 1 with a bounded queue; cancellation via `worker.terminate()` with a bounded wait and lazy respawn, `dispose()` drains to a deadline. The [plugin](../../dsh-memory/index.js) wires an opt-in `searchAsync: { enabled: false }` (default off): the synchronous result is always computed and returned first, and at most one in-flight shadow comparison (`isDeepStrictEqual`) runs fire-and-forget, never substituted. Counters are additive on `/memory-status/snapshot`; a failed worker marks shadow unavailable and keeps synchronous search usable. No schema, index, WAL, write, embedding, approval, transaction, tool-schema, authorization or default change.

Verification passed: `verify memory` (full suite), `dsh-memory/test/async-search.test.mjs` 7/7, `dsh-memory/test-memory-policy.mjs` 49/49, `dsh-memory/test/*.test.js` 43/43, `plan` and whitespace. A child-reported 100K smoke showed exact row parity with main-loop event-loop P99 falling from 216.7 ms (sync) to 1.18 ms (async), one worker reused (startup ~212 ms). Independent read-only DeepSeek V4 Pro review (`cmp-00d-async-review`) returned ACCEPT with no P0/P1; four P2 notes are recorded, not blocking: sync and shadow capture `now` at slightly different instants (a ms-window expiry can produce a spurious mismatch metric, never a returned-result change); `searchAsync: { enable:true }` silently resolves to disabled; the `.test.js` wrapper re-imports the `.mjs` suite; the no-write check covers db/-wal but not the reader `-shm` index.

**Decision.** Shadow-first keeps the synchronous default and exact results while quantifying a future active path. Promoting to active async (or enabling shadow by default) remains a separate, authorized decision pending a live Desktop/provider soak; CMP-01/CMP-02/CMP-03 stay gated.

## Memory int8 quantization recall evaluation

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** A [quantization probe](../../scripts/compute-quantize-eval.mjs) and [recall protocol runner](../../scripts/compute-recall-eval.mjs) compare `vec_quantize_int8` retrieval against full-precision cosine on deterministic disposable corpora; ground truth is exact `vec_distance_cosine` top-k. The [recall-quality protocol](../plugins/compute-engine-proposal.md#recall-quality-protocol-for-int8-quantization) draft separates measured metrics from proposed thresholds. See the [moderate](compute-recall-moderate-2026-12-16.json) and [large](compute-recall-large-2026-12-16.json) reports.

| seed 42 | Moderate 2,000×256 / 40q | Large 10,000×1,024 / 50q |
| --- | ---: | ---: |
| recall@10 / @20 | 0.9775 / 0.97625 | 0.962 / 0.971 |
| hit@1 | 0.95 | 0.96 |
| mean / max rank drift | 0.420 / 5 | 0.589 / 6 |
| false inclusion@10 / @20 | 0.0225 / 0.02375 | 0.038 / 0.029 |
| ordering-flip rate@10 | 0.0272 | 0.0418 |
| int8 P50 latency ratio / storage ratio | 0.755 / 0.25 | 0.65 / 0.25 |
| admission | admitted | **not admitted** (maxRankDrift 6 > 5) |

int8 reduced P50 latency to ~0.65–0.75× and vector payload to 0.25× at recall ~0.96 and hit@1 0.95–0.96, but tail rank drift exceeded the draft `maxRankDrift <= 5` bound at large scale. Two same-seed runs were deterministic. Independent read-only DeepSeek V4 Pro review (`cmp-recall-review`) returned ACCEPT with no P0/P1; three P2 notes are recorded, not blocking: the latency ratio is load-dependent (reproduced 0.899 at moderate vs the snapshot 0.755); the digest does not hash the always-0.25 storage ratio; the subtype-loss mechanism is SQLite, not node:sqlite.

**Decision.** int8 quantization is a measured ~25–35% latency and 4× storage win at high recall, but under the draft protocol it is not admitted at large scale solely on tail rank drift. Relaxing that bound, or adopting a recall-only protocol, is an owner threshold decision, not an implementation change. Binary quantization stays out of scope. No production store, schema, write path or default changed.

### Measured snapshot (draft evidence, 2026-12-16)

Environment: Node v26.5.0, macOS arm64 (Apple M4), 24 GiB RAM, SQLite 3.53.3,
sqlite-vec v0.1.9, exact scan. Commands used `--seed 42`.

| Metric | Moderate (2,000 × 256, 40 queries) | Large (10,000 × 1024, 50 queries) |
| --- | --- | --- |
| Admission under draft defaults | **admitted** | **not admitted** (`maxRankDrift` 6 > 5) |
| `recallAt10` / `recallAt20` | 0.9775 / 0.97625 | 0.962 / 0.971 |
| `hitAt1` | 0.95 | 0.96 |
| `meanRankDrift` / `maxRankDrift` | 0.420 / 5 | 0.589 / 6 |
| `falseInclusionAt10` / `falseInclusionAt20` | 0.0225 / 0.02375 | 0.038 / 0.029 |
| `orderingFlipRateAt10` (count/pairs) | 0.0272 (49/1800) | 0.0418 (94/2250) |
| Full p50 / int8 p50 (ratio) | 1.359 ms / 1.026 ms (0.755) | 14.270 ms / 9.276 ms (0.650) |
| Full ELD p95 / int8 ELD p95 | 2.959 ms / 2.476 ms | 16.302 ms / 11.263 ms |
| Vector payload bytes full → int8 | 2,048,000 → 512,000 (0.25) | 40,960,000 → 10,240,000 (0.25) |
| Combined SQLite file bytes | 3,301,376 | 59,793,408 |
| Run elapsed (two runs) | 1.136 s / 1.136 s | 10.425 s / 10.395 s |
| Corpus / query quantization wall | 1.60 ms / 0.11 ms | 29.58 ms / 0.17 ms |
| Reproducibility digest equal | yes | yes |

The measured snapshot is a single-seed synthetic result; latency is
machine- and load-dependent. At the proposed defaults the large preset fails
only the tail-drift bound, so int8 retrieval is **not** admitted as a production
substitute by this draft. If the bound is intentionally relaxed, that is a
threshold decision to record here; improvements such as rescaling or multi-seed
evaluation would need new measurements.

### Measured vs proposed

- **Measured:** recall, hit@1, rank drift, ordering flips, false inclusion,
  wall/event-loop latency, quantization time, payload/file bytes, determinism
  digest equality, budget samples, and temp-directory cleanup from the scripts
  above.
- **Proposed:** only the DEFAULT thresholds, scale presets, budgets, and the
  admission rule. None has been validated on production embeddings or multiple
  seeds.
