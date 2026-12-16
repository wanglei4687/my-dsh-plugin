# Rust Compute Engine and Scalability Proposal

Status: Proposed design with CMP-00 profiling delivered on 16 December 2026; CMP-01 is the next eligible roadmap package. This document is not executable backlog; `docs/roadmap.md` remains the sole queue. Baseline: 16 December 2026, installed DSH 0.3.0-rc.2, repository HEAD `baaab90` with the recorded dirty-tree state. All capacity and latency targets remain unverified.

## Architecture decision

Retain the six existing JavaScript ESM plugins and DSH native execution ownership. They orchestrate Host/native contracts; a future TypeScript adapter is optional. Introduce a host-independent Rust compute core only where profiling demonstrates benefit. Existing Host and plugin boundaries own authorization, configuration, lifecycle, UI and domain policy. Rust is optional with JavaScript as the default; it consumes bounded, authorized snapshots and returns computation results, without mutating domain databases or native sessions. Go is a deferred service-plane option, not a dependency. Avoid a central event bus or mandatory new plugin. Evaluate an optional Cordis shared service against actual SDK lifecycle contracts; consumers must work without it.

## Current implementation and CMP-00 baseline

Current implementation is JavaScript ESM orchestration around Host/native contracts. There is no root `package.json`, `packages/compute-sdk`, Cargo workspace or pnpm workspace; future paths in this proposal are gated proposals, not existing architecture. CMP-00 delivered the [profiler](../../scripts/compute-profile.mjs), [focused tests](../../scripts/compute-profile.test.mjs) and a [moderate baseline](../evidence/compute-cmp-00-2026-12-16.json) over the real Context planner, Memory search, Observability overview and Routing scorer. Setup is separate from operation measurements; Node `fsRead`/`fsWrite` are operation counters, not byte counts.

The 150-iteration warm baseline used 2,000 Memory records with 64 dimensions, 2,000 Observability turns, 128 Routing candidates and bounded Context cases. Memory keyword/semantic/hybrid P95 was 36.9/108.7/159.9 ms, with synchronous event-loop delay P99 of 42.1/126.7/182.6 ms. Observability overview P95 was 15.2 ms; the Context and Routing operation P95 values were below 0.35 ms. These are source measurements on one Apple M4, not cross-workload rankings, cold-cache results, background-work SLO observations or proposal-scale validation. The Memory result identifies a synchronous search-path hotspot to investigate with SQL query plans and optimized TypeScript/SQLite before assigning work to Rust. It does not isolate vector distance, filtering and JavaScript costs or establish a Rust benefit. See the [delivery evidence](implementation.md#cmp-00-current-javascript-and-sqlite-profiling).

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

- Context: reuse native sessionQuery for equivalent reads; finish CTX-QUERY-01 and CTX-PLAN-01 before integrating a single read-only planner. Cache token counts by content hash, tokenizer identity/version and relevant framing; invalidate on changes. Distinguish estimates from exact model counts. Stream snapshots, analyze incrementally, reject stale results. No custom writer, active pruning, second raw transcript or model calls introduced by computation.
- Memory: retain SQLite/FTS5/sqlite-vec, scope filtering and approval rules. Profile existing native search before moving ranking, deduplication or diversity scoring to Rust. Reuse the [local recall baseline](memory.md#local-recall-baseline): local embedding calls dominate its small-search latency (semantic/hybrid p95 2,453/2,540 ms versus 16 ms keyword), and Rust would not address embedding latency. Preserve pins and checkpoint semantics; resolve MEM-SCOPE-01. At 1024 FP32 dimensions, 1M raw vectors require 4.096 GB before metadata/indexes; avoid full scans on interactive paths. ANN and quantization require measured need and recall-quality gates.
- Observability: resolve OBS-TOOL-01, OBS-MODEL-01 and applicable cost correctness before accelerating affected aggregates. Preserve unknown outcomes, attempt counts, retry semantics, redaction and host-owned retries. Incremental aggregation and bounded trace reconstruction first. Optional archive partitions/Parquet only after measured need and authorized retention policy. At 2 KB/event, 100M events require 200 GB before indexes.
- Routing: retain the existing JavaScript online policy, strict/preferred model semantics, eligibility and current weights. Rust may replay immutable policy snapshots offline. Do not infer counterfactual model success from historical decisions. No automatic policy activation.
- Provider/Airtable: retain existing read-only contracts and credential restrictions; no Rust rewrite or background polling. Existing acceptance remains prioritized.

## Compute contracts and resource management

Use a versioned request envelope: requestId, protocolVersion, operation, authorized input snapshot, snapshotVersion, deadline and resource budget. Result: requestId, engineVersion, algorithmVersion, snapshotVersion, status, typed output/error and metrics. Status distinguishes completed, cancelled, timeout, resource-exhausted and failed. Validate schemas, sizes, numerical inputs and snapshot freshness. Authorization is enforced by existing trusted TS/Host boundaries, not caller-supplied flags. Use bounded queues, cooperative cancellation, backpressure and asynchronous execution; avoid unbounded copies and worker pools. Share resources only within verified lifecycle scope. Fallback is allowed for safe computation failures, never for authorization denial; do not retry cancelled or stale work automatically. JS-only is default; shadow is opt-in, bounded and non-mutating; active requires explicit approval and parity evidence. Native process crashes cannot be caught by JS fallback.

## Build, installation and lifecycle

Do not begin CMP-02 until CMP-01 supplies installed signed-Desktop compatibility and lifecycle evidence. A future minimal Cargo workspace under `engines/compute` and a TS adapter under `packages/compute-sdk` are gated proposals, not current architecture; no root `package.json`, Cargo or pnpm workspace exists now. Create only needed crates (core/contracts and first measured hotspot). Keep Cargo.lock and reproducible toolchain configuration. First verify actual installed Desktop and CLI architecture, Node-API version, dependency resolution, signed native addon loading, asynchronous execution and reload/unload behavior using disposable profiles. Inspect local Harness checkout read-only; never alter app.asar, signing or security settings. If NAPI-RS is viable, ship platform-specific prebuilt optional npm dependencies with matching versions and platform metadata; no end-user Rust toolchain or startup download. Test packed artifacts rather than only workspace links. Start with actual macOS architecture, then expand matrix based on need. If native loading fails or isolation is required, evaluate an on-demand Rust executable with versioned stdio protocol, bounded frames, handshake, cancellation, crash recovery and graceful shutdown. No daemon by default. Verify checksums, provenance and signatures under a defined trust policy; explicit installation/upgrade authorization. Pin compatible plugin/engine/protocol versions; retain prior artifacts for rollback, restart host for native version changes. Separate cache/data from binaries. No competing domain writers.

## Gated work packages

| ID | Scope | Admission / exit gate |
|---|---|---|
| CMP-00 | Profile existing JS/SQLite paths | **Delivered 16 December 2026.** Moderate warm baseline and independent review recorded in implementation.md; no proposal-scale or Rust-benefit claim |
| CMP-01 | Desktop compatibility POC | Disposable profile; actual installed signed-Desktop native loading and lifecycle evidence, or documented blocker and sidecar decision; required before CMP-02 |
| CMP-02 | Minimal Rust core/contracts | 01 compatibility/lifecycle evidence plus 00; schema, cancellation, limits and deterministic fixtures |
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

The existing docs/roadmap.md remains the sole executable queue. CMP-01 through CMP-03 are active only under that queue; CMP-04 and later rows remain proposals. Do not reschedule delivered N0/N1/N2/N5a or strict/preferred selection. Preserve ACC-CORE-01, ACC-CONN-01, OBS-TOOL-01, OBS-MODEL-01, OBS-COST-01, MEM-SCOPE-01, CTX-QUERY-01, CTX-PLAN-01 and all native write gates. Admit only evidence-backed, explicitly authorized work packages with exclusive file ownership, dependencies and exit decisions. Record dated results in implementation.md; keep unavailable capabilities in future-capabilities.md. This proposal does not change current defaults (Context observe, Memory automatic writes off, Routing v2-shadow) and authorizes no context writes/pruning, Go service plane, daemon, ANN, Parquet, new database, production default or official-app change.

## Benchmark and verification

Use seeded synthetic fixtures and authorized sanitized workloads. Context 10K/100K/1M/10M tokens; vectors 1K/10K/100K/1M; events 10K/100K/1M/10M/100M; replay 10K/100K/1M/100M scores. Run large cases only with explicit disk/time budgets. Compare optimized TS/SQLite against Rust end-to-end, cold/warm cache and concurrent load. Record P50/P95/P99, throughput, CPU time, peak RSS, event-loop delay, IPC/serialization, cache hit rate, mismatch, cancellation latency and fallback rate. Require deterministic parity or documented numerical tolerance, scope/authorization regressions, no unauthorized writes, malformed input handling and cleanup. Separate source, SDK and installed Desktop evidence. Run focused tests per package, broader integration at release boundaries, and existing plan checks for docs. No fabricated passes.

## Development controls

Follow AGENTS.md, development skill and docs/development.md. Ordinary batch 80K cumulative token soft budget, reassess at 120K; large consolidation retains 200K/300K. Separate estimates from provider-reported usage. Reuse valid evidence, compact child reports, independent read-only review and authorized model selection. Never weaken mandatory verification for budget. No automatic commits, branches, snapshots or pushes without explicit authorization. Suggested model roles: DeepSeek V4 Pro for implementation/review, Flash for bounded fixtures/docs, subject to actual eligibility and independent review. No production code or routing configuration changes are implied by this proposal.
