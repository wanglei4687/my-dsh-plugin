# Rust Compute Engine and Scalability Proposal

**Design review · 16 December 2026 · DSH 0.3.0-rc.2**

CMP-00 established a moderate warm baseline. The [compute roadmap](../roadmap.md#compute-engine-delivery-order) owns admission and status; capacity targets and native compatibility remain unverified.

## Reading Guide

| Task | Read |
| --- | --- |
| Decide CMP-01 readiness | [Exact roadmap row](../roadmap.md#compute-engine-delivery-order), [decision rule](#decision-rule), [dated admission decision](#measured-decision-16-december), [gated-package row](#gated-work-packages) and [signed Host probe matrix](#build-installation-and-lifecycle) |
| Review domain and adapter boundaries | [Architecture decision](#architecture-decision), [domain boundaries](#domain-boundaries), [contracts and failure policy](#compute-contracts-and-resource-management) |
| Run a performance comparison | [Targets](#capacity-and-performance-targets), [controlled comparison](#controlled-comparison), [benchmark and parity](#benchmark-and-verification) and [latest scoped measurements](../evidence/compute-memory.md) |
| Evaluate approximate retrieval | [Recall protocol](#recall-quality-protocol-for-int8-quantization) and [dated results](../evidence/compute-memory.md#memory-int8-quantization-recall-evaluation); neither changes production defaults |

## Architecture decision

Retain the six existing JavaScript ESM plugins and DSH native execution ownership. They orchestrate Host/native contracts; a future TypeScript adapter is optional. Introduce a host-independent Rust compute core only where profiling demonstrates benefit. Existing Host and plugin boundaries own authorization, configuration, lifecycle, UI and domain policy. Rust is optional with JavaScript as the default; it consumes bounded, authorized snapshots and returns computation results, without mutating domain databases or native sessions. Go is a deferred service-plane option, not a dependency. Avoid a central event bus or mandatory new plugin. Evaluate an optional Cordis shared service against actual SDK lifecycle contracts; consumers must work without it.

## Current implementation and CMP-00 baseline

Current implementation is JavaScript ESM orchestration around Host/native contracts. There is no root `package.json`, `packages/compute-sdk`, Cargo workspace or pnpm workspace; future paths in this proposal are gated proposals, not existing architecture. CMP-00 delivered the [profiler](../../scripts/compute-profile.mjs), [focused tests](../../scripts/compute-profile.test.mjs) and a [moderate baseline](../evidence/compute-cmp-00-2026-12-16.json) over the real Context planner, Memory search, Observability overview and Routing scorer. Setup is separate from operation measurements; Node `fsRead`/`fsWrite` are operation counters, not byte counts.

The 150-iteration warm baseline used 2,000 Memory records with 64 dimensions, 2,000 Observability turns, 128 Routing candidates and bounded Context cases. Memory keyword/semantic/hybrid P95 was 36.9/108.7/159.9 ms, with synchronous event-loop delay P99 of 42.1/126.7/182.6 ms. Observability overview P95 was 15.2 ms; the Context and Routing operation P95 values were below 0.35 ms. These are source measurements on one Apple M4, not cross-workload rankings, cold-cache results, background-work SLO observations or proposal-scale validation. The Memory result identifies a synchronous search-path hotspot to investigate with SQL query plans and optimized JavaScript/SQLite before assigning work to Rust. It does not isolate vector distance, filtering and JavaScript costs or establish a Rust benefit. See the [delivery evidence](../evidence/compute-memory.md#cmp-00-current-javascript-and-sqlite-profiling).

## Memory attribution and decision

The baseline applied `coalesce(lineage_id, id)` to both sides of a correlated conflict check. The [current search](../../dsh-memory/storage-sqlite.js) probes the existing project and lineage index for explicit sibling lineages. A primary-key lookup handles a legacy root with NULL lineage. Both vector and FTS branches use these checks for current rows. Archived and historical reads keep their own visibility rules. Hybrid mode merges at most `max(30, 3 × limit)` rows per branch. At the baseline limit of ten, moving only the merge to Rust would still leave both SQL queries on the synchronous path.

### Controlled comparison

This protocol describes the original index experiment. Its proposed index remains fixture-only. Running the comparison now exercises the current SQL on both schemas.

1. Reproduce the [CMP-00 fixture](../../scripts/compute-profile.mjs) with seed 1, 2,000 global rows, 64 dimensions, query `alpha`, limit 10, precomputed vectors and the same search options. Verify the original result digest before varying the data. Use a disposable file database with WAL and the actual store. Keep fixture creation, index build and timed search separate.
2. Compare the original schema with a clone containing only this candidate index. Capture `EXPLAIN QUERY PLAN` with the actual bound search parameters for both branches. Record SQLite and extension versions, statistics state, index bytes, build time, WAL growth and save/update cost. Keep the original index for other callers. Restrict experimental DDL to fixtures.

   ```sql
   CREATE INDEX cmp_active_lineage
   ON dsh_memories(project_key, coalesce(lineage_id, id))
   WHERE archived_at IS NULL;
   ```

3. Measure full `search()` first. In separate diagnostic runs time vector SQL, FTS SQL with and without vector scoring, and JS merge/materialization. Record candidate counts, returned rows and plan changes. Never bypass conflict or visibility predicates in the benchmark winner. A faster isolated distance function alone cannot justify exporting vectors.
4. Extend to mixed global/project data, skewed lineage sizes, selective and common terms, no hits, tied scores, and 1,024 dimensions. Vary row count and dimension separately. Start at 2K, then 10K if within the run budget. Reserve 100K and above for an approved scale run. Use fixed visibility times or timestamps safely away from expiry boundaries.
5. Compare ordered IDs, scope, tags, pin state, channel membership, scores and RRF values for keyword, semantic, hybrid and strict hybrid. Include the strict threshold, best-score minus 0.03 boundary, duplicate channels, NULL lineage, active conflicts, expired siblings, archived and as-of reads, kind/entity filters and foreign-project denial. Require exact membership and order. Permit absolute score error up to 1e-6 only for a future alternate numeric implementation, with zero threshold or ordering changes.

### Decision rule

Use three independent paired runs per primary case, alternating variant order, each with five warmups and 150 measured searches per mode. Report each run's P50/P95/P99 and the median paired P95 change. Flag unstable direction for rerun. Record cold reopen separately from warm measurements. Reopening a database does not ensure a cold OS cache.

| Observation | Decision |
| --- | --- |
| Any visibility, ranking, cancellation or integrity failure | Reject that variant and preserve the reproducer. |
| SQLite fixes the dominant cost | Prefer a separately scoped Memory migration with upgrade, reopen, rollback, write-cost and disk tests. Rebaseline after delivery. |
| Query time is acceptable but the Host stalls | Compare a bounded asynchronous JS worker with the synchronous path, including connection ownership, lock contention, cancellation and snapshot freshness. |
| A separable CPU operation still dominates | Name the operation and its input bound. Estimate the best possible gain after data transfer. Proceed to native compatibility only if the residual cost can justify it. |
| Evidence is incomplete or costs exceed budget | Keep JS and record the missing measurement. Resume only when the evidence changes. |

For this review, propose a minimum 20% **and** 10 ms median paired P95 reduction on the affected interactive workload, consistent direction across runs, and at most 10% P95 regression in other search modes and writes. Measure the native candidate against the best safe JS/SQLite variant including queueing and copying. Report absolute values alongside percentages. These are proposed experiment thresholds, subject to calibration before the run. A SQL win alone supplies no native admission evidence.

### Measured decision (16 December)

Single-evaluation removed SQLite's duplicate cosine evaluation: the [same-version paired run](../evidence/compute-memory.md#memory-single-evaluation-vector-retrieval) reduced semantic P95 from 271.4 to 196.06 ms (−27.7%) and hybrid from 326.7 to 253.56 ms (−22.4%) with exact parity and no write or index change. The lead's recorded run measured semantic P95 202.95 ms and hybrid 256.6 ms, so the 200 ms target is borderline, not cleanly met. The remaining time is the brute-force 100,000 × 1,024 cosine scan (memory-bandwidth and CPU bound) already computed by sqlite-vec in C with SIMD; JavaScript residual is under 0.25 ms. A Rust reimplementation over the same full scan would add extraction, copy and serialization and cannot satisfy the 20%-and-10 ms paired gate, so exact brute-force retrieval does not justify native admission.

The [bounded async worker evaluation](../evidence/compute-memory.md#memory-bounded-async-worker-evaluation) then offloaded that synchronous block to one reused `worker_thread` with its own read-only connection: main-loop event-loop P99 fell from 215.9 ms to 1.17 ms at ~198 ms end-to-end with exact parity, verified cancellation integrity and no writes. This is the correct mechanism for interactive Desktop responsiveness; the compute path itself stays sqlite-vec. Production async search wiring is a separate authorized scope.

The [pre-normalized dot-product probe](../evidence/compute-memory.md#memory-pre-normalized-dot-product-evaluation) measured a ~34% wall-time reduction (cosine P95 228.7 ms to normalized-L2 150.5 ms) with a maximum score error of 6.97e-7, but that offset is not a uniform shift and can reorder near-ties or change nonzero-threshold membership, violating the zero ordering/threshold change gate. The migration is therefore **not admitted**; exact retrieval stays on cosine single-evaluation with async offload. A safe reduction below 200 ms with headroom now requires ANN or quantization, which are approximate and remain gated on an authorized recall-quality protocol.

Async search is development-only under `dsh-memory/eval/` after OPT-07; the production plugin always returns synchronous results. The [dated shadow-first results](../evidence/compute-memory.md#memory-production-async-search-shadow-first) preserve exact parity, timing and no-write evidence. The [int8 recall evaluation](../evidence/compute-memory.md#memory-int8-quantization-recall-evaluation) delivered a reproducible [protocol](#recall-quality-protocol-for-int8-quantization) measuring ~25–35% latency and 4× storage wins at recall ~0.96, but it is not admitted at large scale under the draft `maxRankDrift <= 5` bound. Relaxing that bound or adopting recall-only thresholds is an owner decision; binary quantization and any ANN index remain gated. CMP-01/CMP-02/CMP-03 stay gated.

## Capacity and performance targets

Reference benchmark environment: 8 CPU cores, 32 GB RAM, NVMe SSD; record actual hardware, runtime and dataset distributions. Targets are not claims of current support.

| Domain | Initial | Long-term |
|---|---:|---:|
| Context tokens per batch | 1M | 10M |
| Memory vectors | 100K | 1M |
| Memory text records | 100K | 10M |
| Historical events | 10M | 100M |
| Offline routing scoring operations | 1M | 100M |
| Local disk capacity | 50 GB | 500 GB |

Provisional SLOs: tokenize 100K tokens in P95 200 ms and 1M in P95 2 s; incremental 10K tokens in P95 100 ms; 100K-vector retrieval in P95 200 ms and 1M in P95 500 ms (excluding embedding); indexed/preaggregated dashboard queries over 10M events in P95 500 ms; 10M-event scan in 60 s; 1M simple scores in 10 s; host event-loop delay P99 <=20 ms during background work. Recalibrate from measured baselines. Default proposed budget: four compute threads, 1 GiB working memory, two concurrent jobs, sixteen queued jobs; operation-specific deadlines. In-process memory limits are cooperative, not hard OS limits. Include input/output buffers and shadow duplication in budgets. Never claim model context capacity from local analysis capacity.

## Domain boundaries

- Context: reuse native sessionQuery for equivalent reads; preserve the equivalent native reads from CTX-QUERY-01 and the single read-only preview policy retained by CTX-PLAN-01. Cache token counts by content hash, tokenizer identity/version and relevant framing; invalidate on changes. Distinguish estimates from exact model counts. Stream snapshots, analyze incrementally, reject stale results. No custom writer, active pruning, second raw transcript or model calls introduced by computation.
- Memory: retain SQLite/FTS5/sqlite-vec, scope filtering and approval rules. Profile existing native search before moving ranking, deduplication or diversity scoring to Rust. Reuse the [local recall baseline](operations.md#local-recall-baseline): local embedding calls dominate its small-search latency (semantic/hybrid p95 2,453/2,540 ms versus 16 ms keyword), and Rust would not address embedding latency. Preserve pins, checkpoint semantics and the scope rules delivered by MEM-SCOPE-01. At 1024 FP32 dimensions, 1M raw vectors require 4.096 GB before metadata/indexes; avoid full scans on interactive paths. ANN and quantization require measured need and recall-quality gates.
- Observability: resolve OBS-TOOL-01, OBS-MODEL-01 and applicable cost correctness before accelerating affected aggregates. Preserve unknown outcomes, attempt counts, retry semantics, redaction and host-owned retries. Incremental aggregation and bounded trace reconstruction first. Optional archive partitions/Parquet only after measured need and authorized retention policy. At 2 KB/event, 100M events require 200 GB before indexes.
- Routing: retain the existing JavaScript online policy, strict/preferred model semantics, eligibility and current weights. Rust may replay immutable policy snapshots offline. Do not infer counterfactual model success from historical decisions. No automatic policy activation.
- Provider/Airtable: retain existing read-only contracts and credential restrictions; no Rust rewrite or background polling. Existing acceptance remains prioritized.

The [cost governance plan](ai-cost-governance-development-plan.md) and [Artifact Reuse Engine design](artifact-reuse-engine.md) reuse this admission path rather than creating another compute program. CG-09 is only a mapping to the CMP gates above. Deterministic Artifact publication, uniqueness, crash recovery, and GC safety are MVP correctness requirements, not native-admission evidence. TypeScript/SQLite is the baseline candidate; CG-00 + ART-00 still owns the actual host/storage decision. Hashing, canonical manifests, aggregation, or indexing become candidates only after a safe JavaScript/SQLite baseline identifies a separable residual bottleneck. Artifact net-benefit measurements must include validation, hydration, expansion, invalidation, and fallback overhead. These references do not open CMP-01–CMP-03 or any later row, introduce Rust or a service, or change a production default.

## Compute contracts and resource management

### Independent compute interface

Keep two choices independent. A host adapter supplies trusted scope and lifecycle. A compute adapter supplies an optional implementation of a bounded operation. A new host can use the default JS path without installing the compute SDK. A replacement backend must preserve the domain call and result semantics without changing host registration, tool schemas or persistence.

```text
Host adapter -> Domain service -> Operation contract
                                     |-- JS reference implementation
                                     +-- Optional compute adapter -> Binding -> Rust core
```

- **Domain service.** Own authorization, eligibility, snapshot construction, result validation and publication. Depend only on an operation-specific function over plain values or typed buffers. Inject the implementation at composition time. Keep platform names, backend choice and transport flags out of public domain requests.
- **Operation contract.** Define the input and output schema, units, ordering, tie rules, numeric tolerance, byte limits and cancellation behavior for each admitted operation. Keep these semantics independent of protocol version and engine build. An incompatible semantic change requires a new algorithm revision. Reject unsupported revisions before sending payloads.
- **Compute adapter.** Translate local cancellation and remaining time into the [request lifecycle](#request-lifecycle). Own backend negotiation, bounded queueing, buffer ownership, dispatch and cleanup. Keep Node-API, worker messages, native loading and transport errors behind this boundary. Map only fixed status codes back to the caller. Backend availability never grants access to an operation.
- **Kernel.** Compute solely from the authorized snapshot. No Host SDK, domain store, filesystem lookup, network, model invocation or callback into a live session. Use opaque snapshot-local references. The domain retains the mapping to live records and rechecks scope before publication.

For example, a future Memory ranking operation could receive bounded numeric scores and snapshot-local ordinals and return ordered ordinals. Memory would check membership, uniqueness, limits and freshness before resolving hits. Neither the host nor the kernel needs to know how the other represents a session. This example does not admit ranking work or move retrieval out of SQLite.

#### Independence checks

| Gate | Required evidence |
| --- | --- |
| PORT-00 | Identify candidate domain call sites, current JS behavior, authority and data that must stay local. Flag dependencies on Host objects or native bindings. No prototype or new dependency. |
| CMP-02 | Run deterministic contract fixtures with no DSH, Cordis, Node runtime or domain database. Verify malformed input, unknown revisions, cancellation and bounded outputs. Keep bindings outside the core crate. |
| CMP-03 | Run the same synthetic contract vectors through the JS reference and adapter with a test backend. Exercise missing and incompatible backends, invalid replies, timeout, unload and stale scope. Load the isolated JS package without native artifacts or sibling plugins. Adapter fixtures alone cannot establish installed native parity. |
| Each admitted domain integration | Hold the host fixed and compare JS against the actual candidate on identical snapshots. Hold JS fixed and compare the DSH adapter with a host-free fixture. Assert unchanged public output, authorization, ordering and side effects. Measure end-to-end overhead including transfer and validation. Roll back by disabling the optional adapter and rerunning the JS control. |

Apply the [failure policy](#execution-and-failure-policy) to the whole invocation. A backend swap cannot reset the deadline or trigger a second attempt after denial, cancellation, timeout or an invalid result. Under shadow execution, discard a failed comparison and preserve the independently authorized JS outcome.

### Request lifecycle

The Host validates caller scope, resolves the operation and reserves capacity before creating a snapshot. The adapter owns the mapping from opaque IDs to the original session, project, policy revision and plugin generation. Pass only authorized fields needed for computation. Exclude database handles, credentials, file paths and raw session history.

| Boundary | Required contract |
| --- | --- |
| Handshake | Negotiate protocol major, supported operations, algorithm revisions and maximum input/output bytes. Disable incompatible operations before dispatch. |
| Request | Bind a unique request ID, protocol, operation, algorithm revision, immutable snapshot revision, remaining time in milliseconds, byte limits and typed input. Check dimensions, lengths, finite numbers and overflow before allocation. |
| Result | Echo all identity and revision fields, engine build, terminal status and bounded metrics. Only completed results carry output. Use fixed error codes and exclude payloads from telemetry. |
| Publication | Recheck owner, project, policy, generation, deadline and snapshot against the Host immediately before returning. Reject mismatched, duplicate and late replies. Release capacity after the underlying work stops. |

Start a monotonic deadline at admission. Queue time, serialization, execution and result validation consume the same allowance. A worker gets the remaining duration. The Host timer remains authoritative. Limit aggregate work to the proposed shared budget above across all instances in one verified lifecycle scope. If coordination is unavailable, allow a single isolated test owner. Reject oversized jobs before copying and drop shadow work first under pressure. A 1M × 1,024 FP32 snapshot exceeds the 1 GiB budget even before duplication. Stream bounded authorized blocks with incremental top-k reduction or decline the job.

### Execution and failure policy

- **JS default.** Avoid native loading and worker creation. Keep the existing plugin path usable in an isolated package.
- **Opt-in shadow.** Run JS once and return its result independently. Compare a bounded sample only when the snapshot is identical. Record mismatch counts, timing and coverage. Drop missing, late or overloaded comparisons. Never substitute shadow output.
- **Future active.** Require explicit approval, measured benefit, parity and a tested rollback. A missing or incompatible engine may use JS once if the operation remains authorized, current, within budget and safe to run synchronously or on an admitted worker. Otherwise return an explicit unavailable result.
- **Terminal conditions.** Denial, expiry, cancellation, stale scope, invalid input and invalid replies stop the request. Timeout cannot trigger a second full search. On disposal stop admission, cancel queued and running jobs, invalidate the generation and drain with a deadline. Treat failed drain as a lifecycle failure. A native process crash bypasses JS fallback.

## Build, installation and lifecycle

Use a minimal deterministic asynchronous fixture for CMP-01. Record each environment independently. Keep the signed application, app.asar, security settings and live profile untouched.

| Probe | Evidence and exit |
| --- | --- |
| Identity and resolution | Record host build and signature status, OS, process architecture, Node/Electron and Node-API versions, plugin version, binary digest and resolved package origin. Verify CLI and signed Desktop separately using a packed plugin in a disposable profile. |
| Load and failure | Exercise valid and absent optional packages, wrong platform, incompatible protocol and a rejected digest before loading. Preserve JS operation and report a bounded reason for each refusal. |
| Lifecycle | Run idle and busy disposal, cancellation, queue saturation, three reload cycles and a cold restart. Record outstanding jobs, handles, duplicate registrations, callback generation and event-loop delay. Require zero late publications and zero retained jobs after drain. Distinguish plugin disposal from physical library unload. |
| Decision | Record pass, failed case or unavailable test surface for each host. CLI-only success leaves Desktop pending. On native rejection keep CMP-02 closed and document whether to stop or separately admit a CMP-13 feasibility study. |

After admission, keep the Rust core independent of Node and DSH. Pin the toolchain and Cargo.lock, isolate binding code and compile the optional TS adapter to ESM for packed JS consumers. Start with the verified macOS architecture. Ship matching platform-specific optional packages with verified provenance, checksums and signatures. Test clean offline install from staged artifacts, missing binaries, upgrade and rollback to the prior compatible pair with a Host restart. Require explicit installation authorization. Keep caches separate from binaries and avoid startup downloads or a user Rust toolchain.

If isolation becomes necessary, evaluate an on-demand executable only after a separate roadmap decision. Require length-prefixed bounded stdio frames, handshake before data, per-request cancellation, bounded stderr, parent-exit cleanup and forced shutdown after a failed drain. A crash invalidates all pending IDs. Recheck permissions and restart under a new generation for subsequent requests. Apply the same signed-Desktop and packed-artifact checks to this transport.

## Gated work packages

| ID | Scope | Admission / exit gate |
|---|---|---|
| CMP-00 | Profile existing JS/SQLite paths | [Moderate warm baseline and independent review](../evidence/compute-memory.md#cmp-00-current-javascript-and-sqlite-profiling); no proposal-scale or Rust-benefit claim |
| CMP-00A | Memory attribution | [Controlled comparison](#controlled-comparison) and [decision rule](#decision-rule) with a named residual hotspot or a stop decision |
| CMP-01 | Desktop compatibility POC | A named, justified native candidate from any admitted domain profiling plus disposable profile; actual installed signed-Desktop native loading and lifecycle evidence, or documented blocker and sidecar decision; required before CMP-02 |
| CMP-02 | Minimal Rust core/contracts | 01 compatibility/lifecycle pass plus the named, justified operation, schema, cancellation, limits and deterministic fixtures |
| CMP-03 | TS adapter and fallback | 02; capability negotiation, denial preservation, stale-result rejection and bounded shadow tests |
| CMP-04 | Tokenizer/cache | 03 and measured benefit; exact/estimated semantics, invalidation, parity and benchmark |
| CMP-05/06 | Context analysis/planner | 04 and CTX-QUERY-01/CTX-PLAN-01; one planner, zero writes, native read parity |
| CMP-07 | Retrieval | 03, MEM-SCOPE-01 and profiling; scope/quality parity and latency benchmark |
| CMP-08 | Analytics | 03 and relevant OBS correctness gates; matched counts, bounded streaming and throughput |
| CMP-09/10 | Replay/evaluation | Reliable historical evidence; deterministic offline evaluation, no policy mutation |
| CMP-11 | Scale validation | Relevant engines complete; staged load, disk and resource budgets verified |
| CMP-12 | Prebuilt distribution | 01/03; clean install, upgrade, rollback and compatibility checks |
| CMP-13 | Sidecar | Conditional: native restriction or demonstrated isolation need |
| CMP-14 | Go service plane | Deferred: demonstrated sustained background orchestration need |

The [roadmap](../roadmap.md#compute-engine-delivery-order) alone schedules work. The [measured decision](#measured-decision-16-december) explains why exact brute-force retrieval supplies no CMP-01 candidate. Downstream gates do not override the existing acceptance/correctness queue or the [native write blockers](future-capabilities.md#blocked-custom-write-capabilities). This proposal authorizes no context writes/pruning, Go service plane, daemon, ANN, Parquet, new database, production default or official-app change.

## Benchmark and verification

Use seeded synthetic fixtures and authorized sanitized workloads. Context 10K/100K/1M/10M tokens; vectors 1K/10K/100K/1M; events 10K/100K/1M/10M/100M; replay 10K/100K/1M/100M scores. Run large cases only with explicit disk/time budgets. Compare optimized JS/SQLite against Rust end-to-end, cold/warm cache and concurrent load. Record P50/P95/P99, throughput, CPU time, peak RSS, event-loop delay, IPC/serialization, cache hit rate, mismatch, cancellation latency and fallback rate. Require deterministic parity or documented numerical tolerance, scope/authorization regressions, no unauthorized writes, malformed input handling and cleanup. Separate source, SDK and installed Desktop evidence. Run focused tests per package, broader integration at release boundaries, and existing plan checks for docs. No fabricated passes.

## Development controls

Use the [development guide](../development.md#progressive-discovery-and-budget) for budgets, [delegation procedure](../development.md#delegate-and-review) for authorized model selection and independent review, and [verification matrix](../development.md#choose-the-checks) for integration boundaries. Preserve the [CMP-00 evidence](../evidence/compute-memory.md#cmp-00-current-javascript-and-sqlite-profiling) and record each later decision with its workload, artifact identity, checks, skips and unresolved gates.

## Recall-quality protocol for int8 quantization

**Status:** draft, evaluation only. This protocol does not change any production
store, schema, write path, or retrieval default. Its only measured candidate is
`sqlite-vec` int8 quantization (`vec_quantize_int8`); binary quantization is out
of scope for this round.

### Decision

Can int8-quantized retrieval be admitted as a safe, measurable substitute for
full-precision cosine search? Admission requires reproducible evidence on a
disposable, seed-fixed corpus that all default gates below pass. A failing gate
means **not admitted**; the measured numbers are still reported.

### Executable check

Run from the repository root:

```sh
# Mechanics only (fast; never eligible for admission)
node scripts/compute-recall-eval.mjs --scale smoke

# Proposed default gate and evidence command (two same-seed runs)
node scripts/compute-recall-eval.mjs --scale large --seed 42 --enforce

# Quick signal at the moderate preset
node scripts/compute-recall-eval.mjs --scale moderate --seed 42

# Raw single-run measurement
node scripts/compute-quantize-eval.mjs --scale moderate

# Tests
node --test scripts/compute-quantize-eval.test.mjs scripts/compute-recall-eval.test.mjs
```

The protocol CLI prints a JSON report. Without `--enforce` it exits 0 when the
evaluation completes (even if `admitted` is false); with `--enforce` it exits 1
when rejected. Invalid arguments print usage and exit 1. `--scale` defaults to
`moderate`, `--seed` to 42. The script always runs twice with the same seed and
requires identical determinism digests.

### Fixture and ground truth

- **Disposable database:** a fresh `mkdtemp` directory with a SQLite database
  opened through `node:sqlite` and the extension loaded from
  `dsh-memory/node_modules/sqlite-vec/index.mjs`. The directory is removed in a
  `finally` block on success, budget failure, or error.
- **Deterministic corpus:** seed-fixed `mulberry32` streams: corpus vectors from
  `mulberry32(seed)`, query vectors from `mulberry32((seed + 0x9e3779b9) >>> 0)`.
  Each vector uses Box–Muller standard-normal samples, is L2-normalized, then
  max-abs scaled into `[-1, 1]`. Max-abs scaling preserves cosine and lets the
  fixed `'unit'` int8 scale use the available range at high dimensions. Queries
  are generated and quantized before any timed search.
- **Presets:**

  | Scale | Vectors × dimensions | Queries | Warmup | Timed iterations | Timed calls per system |
  | --- | --- | --- | --- | --- | --- |
  | `smoke` | 200 × 64 | 8 | 1 | 2 | 16 |
  | `moderate` | 2,000 × 256 | 40 | 2 | 5 | 200 |
  | `large` | 10,000 × 1024 | 50 | 2 | 5 | 250 |

- **Tables:** `full_vectors(id, embedding)` stores the FP32 blob
  (`dimension × 4` bytes); `int8_vectors(id, embedding)` stores
  `vec_quantize_int8(embedding, 'unit')` (`dimension` bytes).
- **Ground truth:** exact full scan, no ANN index:

  ```sql
  SELECT id FROM full_vectors
  ORDER BY vec_distance_cosine(embedding, ?) ASC, id ASC LIMIT 20
  ```

  Ground-truth top-10/top-20 are slices of this full-precision top-20. The
  query, `id` tie-break, and limit are fixed before comparison.
- **Int8 retrieval:** exact scan over the stored int8 blobs. Precomputed int8
  query blobs are bound through `vec_int8(?)`, and stored blobs through
  `vec_int8(embedding)`, because `node:sqlite` loses sqlite-vec's int8 subtype
  for stored/bound blobs:

  ```sql
  SELECT id FROM int8_vectors
  ORDER BY vec_distance_cosine(vec_int8(embedding), vec_int8(?)) ASC, id ASC LIMIT 20
  ```

### Metrics (as computed by the scripts)

- `recallAt10`, `recallAt20`: mean over queries of
  `|int8 top-k ∩ full top-k| / k`.
- `hitAt1`: fraction of queries whose int8 top-1 equals the full-precision
  top-1. `gtTop1RetainedAt10` is also reported but is not a gate.
- `meanRankDrift` / `maxRankDrift`: drift is `|full rank − int8 rank|` (0-based,
  within top-20) for ids present in both top-20 rankings. Mean is pooled over all
  such ids across queries; max is the maximum. No comparable ids yields `null`,
  which fails a numeric gate.
- `orderingFlipCount` / `orderingFlipPairs`: among candidate top-10 ids that
  also occur in the full top-20, count unordered pairs whose relative order in
  int8 differs from full precision, summed over queries and divided by comparable
  pairs for `orderingFlipRateAt10`. `orderingFlipMaxPerQuery` is reported too.
- `falseInclusionAt10` / `falseInclusionAt20`: fraction of returned int8 top-k
  ids that are outside full top-k, i.e. `1 − recallAtk`. Both are explicit gates
  for readability even though they are equivalent to the recall gates.
- **Wall latency:** nanosecond clock around `stmt.all(...)` (statement execution
  plus row materialization) on a prepared statement. Samples cover
  queries × iterations after the result pass and warmup. p50/p95/p99 are over
  those per-call samples. Query generation, quantization, the result pass,
  warmup, and the event-loop yield are excluded from call timing.
- **Event-loop latency:** `monitorEventLoopDelay({resolution: 1})` is enabled
  around each timed phase, with a yield between calls so it can sample; p50,
  p95, p99, and max ms and sample count are reported per system. The two systems
  are timed in separate phases.
- **Quantization cost (separate):** wall time to quantize the stored corpus and
  to quantize all query vectors. It is not included in search latency.
- `int8P50LatencyRatio = int8 p50 / full-precision p50`.
- **Storage:** SQLite blob payload bytes measured with
  `SUM(length(embedding))` in each table. `int8StorageRatio` is int8 payload /
  FP32 payload (theoretical 0.25). Combined SQLite artifact file sizes are
  reported separately and are not the ratio's denominator.
- **Determinism:** SHA-256 over a canonical object containing scale, seed,
  dimensions, quantized storage ratio, metrics, and top-20 rankings; timings and
  environment are excluded. Two same-seed runs must have equal digests.

### Proposed DEFAULT admission thresholds

These are proposed defaults, not established production policy. They are frozen
in `DEFAULT_THRESHOLDS` in `scripts/compute-recall-eval.mjs`; the protocol doc
and tests must change together with the code.

| Check | Rule |
| --- | --- |
| `recallAt10` | `>= 0.95` |
| `recallAt20` | `>= 0.95` |
| `hitAt1` | `>= 0.85` |
| `meanRankDrift` | `<= 1.0` |
| `maxRankDrift` | `<= 5` |
| `falseInclusionAt10` | `<= 0.05` |
| `falseInclusionAt20` | `<= 0.05` |
| `orderingFlipRateAt10` | `<= 0.10` |
| `int8P50LatencyRatio` | `<= 1.0` |
| `int8StorageRatio` | `<= 0.30` |
| `scaleEligible` | scale is `moderate` or `large` |
| `reproducible` | `true`: both same-seed digests are identical |

**Budgets (hard run gates):** `diskBytes = 2 GiB` and `timeMs = 480000` (8 min)
per measurement run. Disk usage is sampled during inserts, quantization, and
search; elapsed time is checked throughout. Exceeding either budget aborts the
run and cleans up; the protocol then fails. `smoke` exists only for mechanics
and cleanup checks and is never admission evidence. Admission requires every
check above to pass at an eligible scale; any failure means not admitted. This
draft gates one seed per run; multi-seed and real-embedding evidence remain to
be added.

### Measured snapshot (draft evidence, 2026-12-16)

The [detailed synthetic measurements and limitations](../evidence/compute-memory.md#measured-snapshot-draft-evidence-2026-12-16) are historical evidence, not the protocol or release admission.

### Out of scope and next steps

- Binary quantization (`vec_quantize_binary`) is deliberately **out of scope**
  this round and is a future evaluation after the int8 protocol is settled.
- No ANN index, production store/schema/write/default, live profile, route, or
  provider change is made.
- Future work: multiple seeds and larger presets, real embedding corpora,
  alternative quantization conventions, and a decision on the tail-drift bound.
