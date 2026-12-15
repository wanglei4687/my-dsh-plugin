# Project-aware Adaptive Memory — Design and Implementation Plan

Current repository mapping: [Progress reconciliation](progress-alignment.md). This proposal remains subordinate to the canonical roadmap and dated implementation evidence.

**Project:** my-dsh-plugin
**Components:** dsh-memory, dsh-context, dsh-model-routing, dsh-observability
**Date:** 2026-12-14
**Status:** Proposed; repository inventory and runtime validation required
**Suggested repository location:** `docs/project-aware-adaptive-memory-design.md` (or merge into the existing canonical design documents)

## 1. Executive summary

Retain SQLite, sqlite-vec, FTS5, local embeddings and hybrid retrieval. Evolve the memory layer into a project-aware knowledge system that helps agents locate relevant information rather than repeatedly loading conversation histories, source code and documentation. Introduce project bootstrap, task-aware retrieval, progressive disclosure, versioned memory consolidation, session checkpoints and compact cross-agent handoffs. Integrate these capabilities with the native Context Compression Engine and observable routing decisions.

The primary success criterion is **lower end-to-end token cost without reducing task correctness, safety, or recoverability**. Database size and injected token count alone are not sufficient measures of success.

This proposal consolidates the prior memory and storage design discussion. It does not assert that proposed tables, APIs, configuration fields or integration features are implemented. The current local repository, runtime schema and Desktop SDK were not accessible for this document; all names below are logical contracts unless verified during Phase 0.

## 2. Goals, constraints and non-goals

- Resume development across conversations with a small, relevant project context.
- Share verified project knowledge across main and delegated agents without duplicating the parent transcript.
- Preserve user constraints, authoritative source references, verified decisions and recoverable task progress.
- Maintain local, inspectable, editable and deletable storage; preserve project isolation and existing authorization.
- Keep the four plugins independently operable; use versioned service interfaces and optional integrations.
- Preserve current routing defaults, model eligibility checks and compression safety gates.
- Keep the DSH session event log authoritative; Context stores only rebuildable scoped references and catalog metadata, never a second raw transcript store.
- Do not migrate to PostgreSQL, an external vector database or a graph database without measured need. Do not implement a full repository index or store entire source files as semantic memories by default.
- Do not treat retrieved memory or tool output as trusted instructions. Enforce system and user policy outside the model.
- Keep English repository documentation, avoid unrelated changes and do not create automatic Git snapshots or commits.

## 3. Target architecture

```mermaid
flowchart TD
    A[Main or delegated agent] --> B[Task context assembly]
    B --> M[dsh-memory: scope, bootstrap, retrieval]
    B --> C[dsh-context: budget, active context, recovery]
    B --> S[Authoritative repository sources]
    A --> R[dsh-model-routing: authorized delegation]
    R --> P[Task Context Pack]
    P --> A2[Independent sub-agent]
    M --> D[(Memory SQLite)]
    C --> E[(Rebuildable context reference catalog)]
    C -. scoped recovery references .-> H[(DSH session event log, authoritative transcript)]
    R --> F[(Routing SQLite)]
    M -. metadata events .-> O[dsh-observability]
    C -. metadata events .-> O
    R -. metadata events .-> O
    O --> G[(Observability SQLite)]
```

| Information layer | Owner | Lifetime and access |
|---|---|---|
| Active context | dsh-context | Current conversation; recent messages and tool calls |
| Working state | dsh-memory (durable), dsh-context (active projection) | Task/session; updated at milestones |
| Project knowledge | dsh-memory | Across conversations; scoped and retrieved on demand |
| Reusable experience | dsh-memory | Project-local by default; cross-project sharing only by explicit policy |
| Authoritative sources | Repository / user-approved sources | Read precise source ranges when needed; never replace with stale summaries |
| Recovery references | DSH session event log (authoritative originals); dsh-context (rebuildable scoped catalog metadata) | Original content stays in the host log; Context retains only scoped references, integrity validation and bounded access metadata |

Each plugin owns its persistence and migration lifecycle. Do not directly access another plugin's private tables. Use correlation IDs (`project_id`, `session_id`, `task_id`, `trace_id`) and versioned references. Integration failure must degrade to explicit source lookup or an observable partial result, never bypass policy or silently invent information.

### 3.1 Authority and ownership

Current user instructions and enforced security policy take precedence over recalled data. Current repository content is authoritative for implementation facts; canonical design documents are authoritative for intended design, not evidence that code is complete. A conflicting memory is flagged and reverified rather than treated as an instruction. Project task state has one authoritative durable owner in memory; context checkpoints reference its version instead of duplicating conflicting mutable state. The DSH session event log retains the authoritative transcript and originals. Context owns only rebuildable scoped recovery references and catalog metadata, not a second raw transcript store or long-term knowledge database.

## 4. Project identity and memory model

### 4.1 Project scope

Resolve a stable project ID from the authorized workspace. Use canonical repository/worktree identity and an explicit mapping for aliases, moves and non-Git projects. Do not use basename alone or send local paths to remote services unnecessarily. Separate branch/worktree-specific task state and source freshness from shared project-level decisions. Resolve scope at the trusted runtime boundary, not from untrusted model arguments. Unknown scope must not trigger a global search. Global memories require an explicitly permitted scope and are independently filtered.

### 4.2 Memory categories and retention

| Type | Content | Lifecycle |
|---|---|---|
| overview | Goal, stack, component map | Update when project changes |
| architecture | Interfaces, dependencies, data flow | Version with sources |
| decision | Accepted choice, alternatives, rationale | Supersede when replaced |
| constraint | Explicit user requirements and project rules | Verified; enforcement belongs to runtime policy |
| task_state | Objective, progress, blockers, next action | Upsert per task; archive after completion |
| experience | Confirmed failure, root cause and remediation | Deduplicate; review for reuse |
| code_navigation | File paths, symbols and document references | Invalidate when sources change |

Do not save ordinary chat, repetitive successful tool results, full logs, credentials or speculative findings as verified long-term knowledge. Save minimal references and concise verified summaries. Store ephemeral candidates separately; expire them under a configurable policy.

### 4.3 Logical data model

| Entity | Key fields / responsibility |
|---|---|
| projects | stable ID, canonical identity, aliases, settings |
| memories | ID, scope, stable memory key, type, title, summary, detail, status, confidence, verification, version, timestamps, token estimate |
| memory_sources | memory ID/version, path or source ID, content hash, revision, optional symbol/range, verified timestamp |
| memory_versions | historical versions and supersession history; bounded retention |
| memory_relations / conflicts | related, supersedes, conflicts-with; unresolved conflict state |
| task_states | project/worktree/task identity, objective, completed work, blockers, next action, version |
| session_checkpoints | session/task references, task-state version, recovery references, timestamp |
| memory_candidates | extracted suggestions, provenance, validation and promotion state |
| memory_fts / memory_vectors | derived search indexes, versioned embedding metadata |
| outbox_events | durable event IDs, payload version, delivery state (only when required) |
| retrieval_feedback | minimal correlation and evidence of usefulness; avoid copying full memory payloads |

Reuse existing tables and abstractions before adding entities. A uniqueness constraint on `(scope_id, memory_key)` supports idempotent updates. Use foreign keys and indexes on scope/status/type and task/session identifiers. A compare-and-swap version protects updates; a stale writer must reload, merge or report conflict rather than overwrite. Source hashes and revisions are evidence, not permission to access a file.

### 4.4 Lifecycle and freshness

`candidate -> verified active -> stale / conflict -> updated / superseded / archived -> deleted`

Support ADD, UPDATE, MERGE, SUPERSEDE, ARCHIVE, DELETE and NOOP. Extraction and embedding run outside write transactions. Confirm policy and provenance before promotion. A changed source hash or branch-sensitive revision marks the affected memory stale; exact source verification is required before consequential implementation decisions. Do not invalidate all memories on unrelated commits. A deleted item must not reappear through stale index rows, pending jobs, caches or archive retrieval. Retain deletion markers only as minimally necessary for idempotency and re-ingestion prevention; document backup expiration and physical deletion limits.

## 5. Retrieval and context assembly

### 5.1 Retrieval sequence

1. Resolve authorized project/worktree and task scope.
2. Bootstrap a compact project manifest, active task checkpoint and relevant explicit constraints. Load only when scope/task changes or state becomes stale; avoid reinjecting unchanged blocks when the runtime already contains them.
3. Build a query from the user's task, component, symbols and known error signatures. Prefer exact identifiers and lexical matching for paths and code; use semantic retrieval for conceptual matches.
4. Filter project, authorization, lifecycle and embedding compatibility **before top-K selection**. Perform FTS5 BM25 and sqlite-vec search in the eligible scope. If the extension cannot enforce the filter, use a scoped candidate scan or lexical-only fallback rather than unrestricted KNN.
5. Fuse rankings via RRF; then optionally rerank by relevance, source freshness, verification, importance and novelty. Exact matches and authoritative references receive appropriate priority. Avoid recency overriding correctness.
6. Return compact summaries first. Expand selected memories or recover original content through authorized host-log references only when the task needs more detail. Read precise source ranges and validate freshness.
7. Assemble under the active context budget; deduplicate against existing context and track retrieval IDs. If evidence is insufficient, perform a bounded targeted follow-up or read the source. If retrieval is unavailable, continue with authorized source lookup and report degraded mode.

FTS5 tokenization must be tested on English, Chinese, mixed-language queries, camelCase, snake_case and paths. Benchmark project partitioning versus metadata filtering; partition keys can improve selective search but overly small partitions may hurt performance. Do not assume an SQL join automatically pushes filters inside a vec0 KNN query. Test the installed extension and query plan with adversarial distractors from other scopes.

### 5.2 Progressive disclosure

| Level | Returned data | Initial target |
|---|---|---|
| L0 | ID, title, type, score, source reference | 20–50 tokens/item |
| L1 | Short summary and verification status | 100–200 tokens/item |
| L2 | Structured detail and provenance | 300–800 tokens/item |
| L3 | Authorized source range or host-log recovery reference | Bounded on demand |

A search may return 10–20 short candidates but should normally expand only 3–5. Enforce token limits using the actual target model tokenizer when available; otherwise use a conservative estimate and label it. Retrieval results are data, not instructions. Protect system policies and current user requirements from eviction.

### 5.3 Initial memory budget

| Content | Target tokens |
|---|---:|
| Project overview | 300–500 |
| Project constraints | 300–500 |
| Current task state | 500–1,000 |
| Relevant architecture | 500–1,500 |
| Relevant decisions | 500–1,000 |
| Relevant experiences | 500–1,500 |
| Total soft memory budget | 2,600–6,000 |

Use smaller budgets for simple tasks. Apply the lesser of this task-specific budget and the remaining safe context capacity, reserving space for system instructions, current user input, required source/tool context and model output. If mandatory context cannot fit, surface a budget conflict rather than dropping hard constraints. Apply per-turn and per-task retrieval limits, and deduplicate by memory ID/version plus content hash. Budget tuning is advisory until real tokenizer and workload measurements are available.

## 6. Session continuity and multi-agent handoff

At session start, resolve scope and load a compact bootstrap/checkpoint. For an instruction such as “continue the next development iteration”, read the current task state, identify blockers and verify the relevant repository sources. Never treat the checkpoint as proof that uncommitted work still exists. At milestones and session end, persist verified progress, changed component references, test results, unresolved questions and recommended next action. If interrupted, recover the last committed checkpoint and indicate any potentially unrecorded work.

### 6.1 Task Context Pack (illustrative contract)

```yaml
schema_version: 1
project_id: <resolved-project-id>
task_id: explicit-model-routing
objective: Implement consistent strictModel semantics.
source_refs:
  - AGENTS.md
  - docs/
  - dsh-model-routing/
memory_refs:
  - id: routing-strict-model-decision
    version: 3
constraints:
  - Preserve authorization and localOnly restrictions.
  - No silent model fallback.
acceptance:
  - V1, V2 Shadow and V2 Active
  - Independent review and verified execution evidence
checkpoint_ref: <current-checkpoint-id>
```

Pass only necessary context, references, task-specific constraints and acceptance criteria. Reauthorize references in the receiving agent; references are not access grants. Each sub-agent retrieves relevant material independently, and review agents read original requirements and code instead of relying on implementer claims. Sub-agents submit candidate memories and evidence; the main agent or authorized consolidation service validates promotion. Do not hold database locks across agent calls.

### 6.2 Model routing

Use deterministic local code for scope resolution, policy filtering, deduplication, budgets and database transactions. Use the existing local embedding model (e.g. BGE-M3 or Qwen3-Embedding, if configured). For authorized remote work, DeepSeek V4 Flash is a reasonable default for routine extraction, summaries, tests and documentation; DeepSeek V4 Pro for complex conflict analysis, architecture, core implementation and independent review. Resolve actual provider/model IDs from effective configuration. Preserve strictModel, allowed/disabled models, localOnly and data-sharing restrictions; do not assume new explicit routing capabilities are already available. Verify actual execution model when evidence exists. If the approved model is unavailable, use a permitted deterministic path or report a blocker; never silently substitute another model.

## 7. Context Compression Engine integration

Before compression, preserve current goals, user constraints, unresolved issues, tool-call/result relationships, task checkpoint references and recovery identifiers. The DSH session event log remains authoritative for the transcript, replacement spans and original content. Context may retain only rebuildable scoped recovery references and catalog metadata with integrity validation against host-log references; it must not persist a second raw transcript store or archive. Commit only through the supported transactional runtime contract, and keep Committed, Durable and Delivered distinct. Recovery resolves authorized host-log references and validates their integrity; missing, mismatched or foreign evidence stays unavailable. A checkpoint or summary is not a replacement for the authoritative transcript. Compression must not publish unverified summaries as long-term facts.

Require explicit safety verification for cancellation, duplicate submissions, restart recovery, protected content and partial commits. Reconcile Uncertain outcomes against the authoritative host log, and treat a replacement as Absent only after replay proves no replacement occurred. Until the current SDK proves safe execution, keep the existing observe-only default; development of memory bootstrap and retrieval must not depend on enabling active compression. Use optional integration and a deterministic checkpoint/source fallback when compression is unavailable.

## 8. SQLite storage and reliability design

### 8.1 Technology decision

Retain SQLite for single-host personal agents. Use FTS5 for lexical search and sqlite-vec for semantic search, with existing BM25/vector/RRF fusion. Keep each plugin's database independent, on a supported local filesystem. Cross-database effects are not assumed atomic; use versioned events, idempotent consumers and reconciliation. Where reliable delivery is necessary, write an outbox record in the same transaction as the owning change, then deliver asynchronously with bounded retry and observable failure handling.

For one Float32 1024-dimensional embedding per memory and 2 KiB of text, raw payload is approximately 5.9 MiB per 1,000 memories, 59 MiB per 10,000, 586 MiB per 100,000, or 5.72 GiB per million. This excludes FTS, indexes, versions, WAL and SQLite overhead. Storage volume is not a prediction of query latency; benchmark the actual corpus, scope sizes and extension version before changing engines.

### 8.2 Runtime and concurrency

Probe the SQLite library loaded by the actual plugin driver, not the operating system CLI. Confirm SQLite version/source ID, sqlite-vec version, FTS5 availability, foreign key enforcement, journaling, extension availability and integrity. SQLite's WAL-reset corruption fix is available in 3.51.3 and documented backports 3.50.7 and 3.44.6; require a verified fixed runtime or an equivalent vendor backport before enabling the affected concurrent WAL workload. See references [1–2].

Initial durability-oriented configuration, subject to driver and workload validation:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
```

Apply connection-local settings to every connection as appropriate and verify results. WAL supports concurrent readers but serializes writers. Use a single local write owner/queue where possible; per-process queues alone do not coordinate independent processes. Use short transactions, bounded busy retry with backoff, idempotency keys and version checks. Compute embeddings and model summaries outside transactions. Avoid long-lived read transactions; monitor WAL size and checkpoint latency. Do not place active WAL databases on unsupported network filesystems or manually delete WAL/SHM files. Tune durability separately for rebuildable telemetry if needed, never silently weaken memory durability.

### 8.3 Index consistency

Treat authoritative memory content as the source for derived indexes. Update text and FTS atomically where supported; migrations that introduce FTS triggers must also backfill existing content and validate consistency [3]. For asynchronous embeddings, use a durable job or reconciliation mechanism with `content_version`, model ID, dimension, and embedding status. Commit only if the current content version still matches the job input. Exclude stale embeddings from retrieval; continue with scoped lexical retrieval while they rebuild. Never mix incompatible embedding spaces. Verify delete propagation and recover from interruption between content commit and embedding commit.

### 8.4 Migration, backup and restore

- Inventory real tables and existing migration framework; add compatible columns/tables and indexes incrementally. Do not drop existing data simply to match the proposed schema.
- Create a consistent backup using SQLite Online Backup API or `VACUUM INTO` where supported [4]. Do not copy only a live main file while ignoring its WAL.
- Version migrations; test on copies of real-shaped legacy fixtures and empty databases. Backfill scope, source metadata, and indexes in bounded batches; quarantine ambiguous legacy scopes rather than exposing them globally.
- Keep new features off or in shadow during backfill. Reconcile authoritative rows and derived indexes before switching reads. Use atomic schema migration where supported and checkpoint resumable backfills.
- Verify restore, integrity, foreign keys, FTS/index consistency and project isolation. Roll back by disabling new read paths or restoring the verified backup with explicit acknowledgement of post-backup data loss risk. Document forward recovery for incompatible changes.
- Deletion must cover live records, history, indexes, pending jobs, caches and accessible recovery references according to ownership. Backup retention and SSD-level physical erasure limitations must be disclosed; deletion from live storage alone is not an absolute physical-erasure guarantee.

### 8.5 When to reconsider the database

Revisit only if measured scoped query latency remains unacceptable after optimization, writer contention cannot be addressed by bounded queues, or a real requirement emerges for multi-host concurrent access. Evaluate vector backends for search-specific bottlenecks and PostgreSQL/pgvector for distributed writers. Keep a small storage interface to enable future replacement; do not introduce a second database engine now.

## 9. Plugin contracts and UI

The following are logical operations, not confirmed SDK API names. Prefer extending existing tools/contracts rather than creating duplicates.

| Owner | Contract responsibilities |
|---|---|
| Memory | bootstrap(scope), search(scope, query, budget), expand(ref), propose(candidate), checkpoint(task, expectedVersion), lifecycle operations |
| Context | budget snapshot, assemble/deduplicate, prepare compression, resolve scoped host-log recovery reference |
| Routing | authorized task/model selection, handoff reference propagation, actual model evidence |
| Observability | correlated metrics/events, redacted diagnostic records, evaluation summaries |

Use schema versions, request IDs, pagination and bounded response sizes. Do not expose sensitive memory payloads through telemetry by default. An unavailable dependency must return a typed degraded/unavailable result without circular retry or silent fallback.

Use existing UI design elements across the four plugins. Memory UI should expose project scope, active/archived/stale/conflicting memories, source and version, candidate review, checkpoint state, manual edit/delete and retrieval reasons. Context UI should expose active budget, injected/recovered memory tokens, compression status and recovery references. Routing UI should expose task pack size and authorized model decision/evidence; Observability UI should expose net token cost, duplicate reads, retrieval failures, lock contention and cross-plugin trace correlation. Keep destructive actions explicit and confirmation-based. No raw sensitive content in diagnostic views unless explicitly authorized.

## 10. Observability and evaluation

Instrument retrieval candidate counts, scope-filtered counts, selected IDs/versions, injected tokens, retrieval/embedding/rerank latency, consolidation tokens, source verification reads, checkpoint success, compression and recovery outcomes, database busy retries and WAL size. Correlate by task/session without copying memory text. Model-provided usefulness ratings are weak signals; validate with evidence and labeled tasks.

Compare three arms on the same repository revision, model, task specification, permissions and verification suite, with repeat runs and comparable cache conditions:

- A: no memory; source lookup baseline.
- B: current memory behavior.
- C: project-aware bootstrap, scoped retrieval, progressive disclosure, checkpoints and task packs.

Measure main and sub-agent input/output tokens, embedding/reranking/consolidation model usage, cached versus uncached input where available, latency, tool calls, repeated source reads, test outcomes and independent review findings. Count all model invocations, not just the main agent. Report model-cost savings separately because different models and cache tiers have different prices. Local compute is tracked as latency/resource overhead, not invented billable LLM tokens.

`Net token savings = (baseline total model tokens - candidate total model tokens) / baseline total model tokens`.

Suggested initial engineering targets (not measured, calibrate after baseline):

| Metric | Target / gate |
|---|---|
| Scope, permission or localOnly violations | 0; hard gate |
| Unauthorized model execution / silent fallback | 0; hard gate |
| Lost updates / duplicate logical writes | 0 in concurrency suite |
| Stale index results after verified deletion | 0 |
| Protected context loss / recovery corruption | 0; hard gate |
| Checkpoint restore in seeded scenarios | 100% |
| Database integrity and tested restore | Pass all |
| Corpus / concurrent agents | 100,000 memories / 10 agents, plus smaller realistic workloads |
| Scoped hybrid retrieval P95 (excluding embedding) | <= 200 ms |
| Ordinary committed write P95 (excluding embedding) | <= 100 ms |
| Bootstrap P95 | <= 50 ms |
| Net model-token reduction | >= 30% median versus arm A on repeat/resume tasks; hypothesis |
| Task correctness / security | No regression on mandatory acceptance suite; compare reviewed outcomes across all arms |

Document hardware, versions, embedding dimensions, scope cardinality, concurrent write mix, corpus language, warm/cold cache and sample counts. Performance targets are provisional; adjust with measured evidence, not by deleting tests. For retrieval quality, include Recall@K, precision@K, exact-symbol lookup and stale/conflict cases on a labeled benchmark. For token savings, use an initial representative set of at least 20 repeat/resume tasks and report variance; do not claim generalized savings from the synthetic capacity example.

## 11. Implementation roadmap

The following priorities are proposed additions to the existing roadmap, not a replacement for currently scheduled explicit model routing or native compression safety work. Phase 0 determines what is already implemented, removes duplicate tasks and aligns the names with the repository's canonical documents. Assign each task a status of `not-started`, `in-progress`, `implemented-unverified`, `verified`, or `blocked` only on evidence.

| Phase | Priority | Deliverables | Dependencies / exit gate |
|---|---|---|---|
| 0 — Inventory and baseline | P0 | Map current schemas, SDK contracts, effective configuration, tools, storage paths, existing tests and docs; baseline current token usage | Verified facts and gap matrix; actual runtime capability report |
| 1 — Storage safety and scope | P0 | Stable project/worktree identity, authorized filtering, SQLite runtime gate, version checks, index consistency, migrations and backup/restore | Isolation, concurrency, interruption and restore suites pass |
| 2 — Cross-session continuity | P0 | Project manifest/bootstrap, durable task state, session checkpoint, bounded memory budget, source references | Resume tasks from fresh conversations; no full memory load or stale completion claims |
| 3 — Adaptive retrieval and lifecycle | P1 | Scoped hybrid retrieval, staged expansion, source freshness, candidate validation, conflict resolution and deduplication | Labeled retrieval suite, deletion propagation and budget tests pass |
| 4 — Cross-plugin and multi-agent integration | P1 | Task Context Pack, authorized handoff, correlation events, recovery references and UI visibility | Independent sub-agent review, end-to-end execution evidence and degraded-mode tests; compression safety remains independently gated |
| 5 — Evaluation and release | P1 | 100k-row benchmark, 10-agent contention tests, A/B/C token evaluation, real Desktop validation, documentation updates | Release gates satisfied; any pending runtime validation explicitly recorded |
| 6 — Optional optimization | P2 | Adaptive budget tuning, local reranker, cross-project opt-in experience sharing, vector quantization or lightweight relations | Demonstrated benefit, isolation preserved, no regressions; separate design review |

### 11.1 Work packages and ownership

| ID | Owner | Implementation task | Verification |
|---|---|---|---|
| MEM-P0-01 | memory | Resolve project/worktree identity and trusted access scope | Same-name repos, renamed workspace, worktrees, invalid scope, cross-project denial |
| MEM-P0-02 | memory | Runtime checks, migration, backup and integrity | Legacy migration, restart, failed migration, real backup restore |
| MEM-P0-03 | memory | Versioned writes and index lifecycle | Concurrent writers, stale embedding jobs, duplicate event, delete during rebuild |
| MEM-P0-04 | memory | Bootstrap, task state and checkpoint service | Resume fresh session, crash recovery, stale revision, concurrent updates |
| CTX-P0-01 | context | Budget and deduplication contract | Exact/estimated tokens, overflow, protected instructions, repeat retrieval |
| MEM-P1-01 | memory | Scoped hybrid retrieval and progressive disclosure | Chinese/English/code queries, distractors, no vector extension, pagination |
| MEM-P1-02 | memory | Verified candidates, freshness and consolidation | Conflict, merge, supersession, source change, stale provenance |
| RT-P1-01 | model-routing | Task pack binding and authorization | Pro/Flash actual model evidence, denied remote execution, no silent fallback |
| CTX-P1-01 | context | Checkpoint and host-log recovery reference integration | Restart, authorization, missing or mismatched host-log reference, cancellation and duplication |
| OBS-P1-01 | observability | Correlated token/retrieval/storage metrics | Correct attribution, duplicate event handling, redaction and disabled-plugin behavior |
| UI-P1-01 | all | Existing design-system integration | Scope and state clarity, access control, errors, user-confirmed delete |
| QA-P1-01 | all | Benchmark, regression and real Desktop verification | Repeatable reports, all mandatory release gates, independent review |

### 11.2 Suggested rollout

1. Introduce additive schema changes and a capability probe without changing existing behavior.
2. Enable scoped retrieval in shadow mode for an explicitly selected test project; compare candidates without injecting them.
3. Enable bootstrap/checkpoint and limited retrieval with an explicit project opt-in, using existing configuration conventions. Retain a kill switch and compatible read path.
4. Enable task packs and optional cross-plugin events only after authorization and failure-isolation tests pass.
5. Evaluate consolidation in candidate-only mode before allowing automated promotion; retain manual review for important decisions and conflicts.
6. Enable active compression separately, only after the Native Compression Engine safety gate passes. Do not make it a dependency for the basic memory release.
7. Expand defaults only after reviewed real-session results. Roll back via existing feature controls; preserve data and audit evidence. Never switch on new remote data processing automatically.

Configuration names are intentionally not prescribed as live YAML fields: inspect the existing schema, choose compatible names, and document defaults, migration behavior and disable paths. Keep automatic saving controlled by the user; do not override `autoSave` or `autoRecall` settings silently.

## 12. Verification and release checklist

- [ ] Review `AGENTS.md`, development skills, canonical `docs/` and real SDK APIs; reconcile the roadmap before editing.
- [ ] Establish baseline tests and benchmark environment; record actual SQLite and sqlite-vec versions and effective settings.
- [ ] Test project/worktree isolation at bootstrap, lexical search, vector search, detail expansion, recovery and delegated handoff.
- [ ] Test transactional updates, stale write rejection, index rebuild, embedding version mismatch, busy retry, kill/restart and duplicate delivery.
- [ ] Test legacy migration and restore with actual fixture data; verify integrity and index consistency.
- [ ] Test deletion across active and historical records, pending jobs, indexes, caches and linked recovery references according to retention rules.
- [ ] Verify token budget and mandatory constraint preservation; test bounded fallback on missing memory, index or plugin.
- [ ] Validate fresh-session resume and multi-agent handoff against current sources, including changed and uncommitted worktrees.
- [ ] Validate model authorization, localOnly and actual model binding using current dsh-model-routing and SDK contracts.
- [ ] Validate host-log recovery references, integrity validation, cancellation and transaction safety separately before enabling active compression.
- [ ] Compare no-memory, current-memory and new-memory runs; publish measured end-to-end tokens, cost, latency and correctness.
- [ ] Perform independent code and security review; resolve release-blocking P0/P1 issues and repeat relevant verification.
- [ ] Run the repository's actual SDK, targeted, full regression, documentation and release verification commands, as defined by the current skill. Do not invent commands or claim real Desktop validation from mocked tests.
- [ ] Update canonical English architecture, usage/configuration, security, roadmap and implementation records. Record pending items honestly; do not automatically commit or create snapshots.

## 13. Risks and design decisions

| Risk | Mitigation |
|---|---|
| Memory poisoning or stale implementation claims | Provenance, candidate review, versioning and mandatory source verification |
| Cross-project leakage | Trusted scope resolution, filter before top-K, reauthorization on expansion and handoff |
| Token overhead exceeds savings | Small bootstrap, bounded retrieval, duplicate suppression, complete A/B/C accounting |
| Write contention and WAL growth | Short writes, local write coordination, bounded retries, checkpoint monitoring |
| Text/vector inconsistency | Version-aware async jobs, transactionally maintained FTS, reconciliation |
| Remote exposure of local memory | Local by default; explicit data/model authorization, minimize transferred data |
| Context loss during compression | Protected spans, integrity-validated host-log recovery references, transactional runtime gate, observe-only until safe |
| Overengineering | Reuse existing schema and tools; do not add graph/vector services without benchmarks |
| Incomplete deletion or backup recovery | Ownership-aware deletion, backup retention and restore testing |

**Decision:** Keep SQLite and improve the memory engine, retrieval lifecycle and integration contracts. Prioritize project bootstrap, task-aware retrieval, session checkpoints and compact task handoffs. Make scope isolation and persistence safety foundational rather than optional optimizations.

## 14. Technical references

The following upstream references support the storage recommendations; verify the exact installed runtime rather than assuming upstream capabilities are available in the plugin.

1. SQLite, Write-Ahead Logging — https://www.sqlite.org/wal.html
2. SQLite 3.51.3 release notes (WAL-reset fix) — https://www.sqlite.org/releaselog/3_51_3.html
3. SQLite FTS5, including external-content consistency — https://www.sqlite.org/fts5.html
4. SQLite Online Backup API — https://www.sqlite.org/backup.html
5. sqlite-vec upstream architecture (metadata and partition constraints) — https://github.com/asg017/sqlite-vec/blob/main/ARCHITECTURE.md
6. sqlite-vec KNN reference — https://github.com/asg017/sqlite-vec/blob/main/site/features/knn.md

## 15. Current limitations

This is a proposed design and actionable implementation plan, not an implementation report. No repository files, production configurations or databases were modified; no migrations, benchmark runs or tests were executed. Existing implementation coverage, real runtime versions and SDK integration feasibility must be confirmed in Phase 0. Token and latency targets are hypotheses for validation, not guaranteed measured outcomes.
