# Memory recall and logical memory layers

**20 December 2026 · Evaluation status and proposed production requirements**

The [roadmap](../roadmap.md#proposed-memory-recall-direction) owns admission and execution. This document records requested future work. No production configuration, schema, model, routing policy, or memory record is changed by this proposal. Retain Qwen3-Embedding-0.6B, the existing 1,024-dimensional legacy default, all three current profiles, and the current ranking thresholds until comparative evidence supports a separate decision.

MEM-QUERY-01 delivered the evaluation harness. MEM-EVAL-01 (including MEM-EVAL-FIX) reused it for local replay; [MEM-RECALL-01](implementation.md#mem-recall-01-offline-policy-comparison) and [MEM-RECALL-02](implementation.md#mem-recall-02-offline-rejection-calibration) delivered the offline prefix comparison and rejection calibration. All decisions remain HOLD. [MEM-ANSWER-01](../../dsh-memory/eval/mem-answer-01-report.md) added a frozen 57-query synthetic pilot at the same HOLD, with no runtime change. Production recall and MEM-LAYER-01 are not admitted.

## Conversational guidance boundary

PROMPT-C01 optimizes only the existing conversational `memory` section and tool usage descriptions. Core policy, exact-fact/rules/evidence/general recall, conflict/supersession and pinned-rule guidance are cohesive fragments selected from `enabled`, `autoRecall`, `suggestSave` and `autoSave`. Explicit-only mode contains no automatic-write instruction; suggest mode retains owner approval; automatic capture remains opt-in. Retrieved content remains data under current instructions and verified repository state.

This work does not change the Qwen3-Embedding-0.6B profile, query prefixes, dimensions, document identity, ranking, thresholds, storage or write gates. Query-instruction evaluation remains under MEM-QUERY-01/MEM-EVAL-01 and their existing HOLD decisions. See the [shared component ownership contract](prompt-optimization-development-plan.md#component-level-ownership-and-composition).

## Evidence and diagnosis

The [Chinese-directed screening](implementation.md#chinese-directed-embedding-screening--19-december-2026) used the same 18 relevant and six absent queries for each profile, six memories per target-language project. The [raw report](../evidence/embedding-chinese-recall-v1-2026-12-19.json) provides individual ranks.

| Profile | Hybrid Top-1 | Hybrid Recall@5 | Absent rejection | Strict 0.5 Top-1 | Strict 0.5 absent rejection |
| --- | ---: | ---: | ---: | ---: | ---: |
| qwen3-legacy | 18/18 | 18/18 | 2/6 | 18/18 | 4/6 |
| qwen3 | 17/18 | 18/18 | 3/6 | 14/18 | 6/6 |
| qwen3-256 | 17/18 | 18/18 | 3/6 | 17/18 | 5/6 |

The current instruction, `Retrieve relevant project memories and engineering decisions`, changes query embeddings while preserving document embeddings. In the raw report the Chinese query about where production external requests should enter (Chinese-to-English project, case 1) ranks the correct gateway rule second for both instructed profiles in ordinary hybrid and semantic retrieval. Keyword search supplies no hit for that case. At strict 0.5, the instructed 1,024-dimensional profile also loses four relevant queries, including production approval, Git permission, gateway policy and primary datastore writing. The 256-dimensional profile retains the gateway rule at rank two.

All three profiles still return misleading candidates for some questions asking about an absent attribute (for example, an encryption algorithm when only retention is recorded). A related topic or high cosine score is insufficient proof that a record answers a question. The observed failures support testing prompt wording, relative ranking and answerability separately. They do not establish that the current instruction, the number of dimensions, or the similarity floor alone caused all regressions.

In MEM-RECALL-01, the measured rejection gains came from unrelated negatives, not missing-attribute or topical-no-answer queries. MEM-RECALL-02 selected ordinary Q0 in all profiles. Do not retune those prefix or floor experiments, or use their inspected holdout as prospective validation. MEM-ANSWER-01 compared existing structured capabilities with broad Q0 on fresh synthetic fixtures. Explicit keys supported exact lookup in the bounded pilot, but candidate relevance did not establish support for missing attributes; keyed rule lookup did not establish effective-interval applicability. Any follow-up needs a separately frozen, adequately covered validation set; the scored pilot is no longer unseen evidence.

## Current architecture and gaps

| Existing logical domain | Current implementation | Gap to investigate |
| --- | --- | --- |
| Working context | Host session history; Context observes, meters and reads authorized session data | Reuse recent evidence before requesting durable recall; avoid duplicating session transcripts. |
| Working progress | Lead-only project `workflow_checkpoint`, revisions and bounded discovery | Resume by stable workflow key; never infer progress from a loosely related durable row. |
| Durable semantic knowledge | Plain-text legacy rows and typed `fact`, including optional exact key/value, entities and effective intervals | Evaluate broader knowledge and user preferences, beyond project engineering terminology. |
| Procedural knowledge and decisions | Typed `directive`, keyed value, optional pin, provenance, effective rules lookup and supersession | Keep user-approved instructions distinguishable from descriptive facts or suggestions. |
| Episodic experience | Typed `experience`, source occurrences and project scope | Improve retrieval of prior problems, troubleshooting actions and observed outcomes. |
| Derived knowledge | Typed `summary` and `hypothesis`, one-hop supporting/contradicting evidence | Preserve uncertainty and source links; derived material must not supersede authoritative facts automatically. |
| Historical knowledge | Archive, expiry, lineage and effective-date filtering | Retrieve historical records only through authorized, explicit historical/evidence requests. |

The v5 SQLite store already supports kinds, project/global scope, timestamps, entity filters, evidence, conflicts and lineage. [Current Memory operations](operations.md#memory) and [component boundaries](architecture.md#component-boundaries) own the existing behavior. Normal recall uses one flat eligible candidate pool per request, a single configured query prefix and vector, FTS5/BM25 and reciprocal rank fusion. It already supports explicit `intent` for fact/rules/evidence, optional single-kind restriction and strict hybrid cosine admission. Context budget enforcement, automatic recall policy and pin authorization are independent controls.

**Design decision proposed:** coordinate memory type, recall intent and embedding query policy over the existing store before adding separate memory tables, vector indexes or a new storage engine. Separate document-vector identity from query-time retrieval policy, so different kinds can benefit from specialized query instructions without incompatible stored embeddings. Existing typed distinctions are useful as semantic, procedural, episodic and derived categories; working progress already has a separate checkpoint contract. Preferences and decisions can use current kinds plus stable keys/entities when appropriate. Project/global scope, trust/provenance, lifecycle and record type are independent dimensions; they are not interchangeable hierarchy levels.

## MEM-QUERY-01 — Query instruction optimization

P1 evaluation harness delivered; see the [recorded result](implementation.md#mem-query-01-query-instruction-recall-evaluation--19-december-2026). The candidate definitions below are historical design references, not instructions to rerun prefix experiments or change production query formatting.

Compare these candidate query-only prefixes with the same raw query, document vectors, model digest, dimensions, scope, candidate limits and search mode. Preserve English and Chinese query text, punctuation and code identifiers verbatim. Candidate strings below are experiments, not runtime presets.

| Candidate | Prefix before the raw query | Purpose |
| --- | --- | --- |
| Q0 legacy | Empty | Current production control |
| Q1 current | `Instruct: Retrieve relevant project memories and engineering decisions\nQuery: ` | Reproduce the current regression |
| Q2 general | `Instruct: Retrieve stored memories relevant to answering the query.\nQuery: ` | Remove project/engineering bias |
| Q3 answer-focused | `Instruct: Retrieve memories that contain information needed to answer the query, including facts, preferences, decisions, constraints and past experiences.\nQuery: ` | Test broader personal-agent memory coverage |
| Q4 Chinese instruction | `Instruct: 检索能够回答查询的相关记忆，包括事实、偏好、决策、约束和历史经验。\nQuery: ` | Measure instruction language effects on the same queries |
| Q5 explicit intent | One versioned instruction selected from the caller's explicit, supported recall purpose or kind | Test a bounded intent-specific variant only after Q0–Q4 comparison |

Evaluate Q0–Q4 at 1,024 dimensions first, with the existing query-only transformation and conserved document vectors. Evaluate Q5 separately; e.g. retrieve applicable decisions and their reasons, retrieve prior incidents and observed solutions, or retrieve facts that state the requested value. Avoid automatic translation, LLM rewriting, new per-query model calls or embedding fan-out in the first experiment. Compare a candidate at 256 dimensions only after the 1,024-dimensional result is understood. Query prefixes affect query/candidate scoring; they do not establish an exact-answer guarantee, and query-only changes need no document re-embedding.

If a later implementation supports per-request instructions, use an allowlisted, versioned purpose and include effective query transformation identity in in-flight deduplication/shadow evidence and any future cache key. Default unknown or ambiguous purposes to broad recall; do not infer an exact key, project scope, authorization or user approval. Retain original query text for lexical retrieval, entities, audit boundaries and existing APIs. Do not expose developer instructions or stored text in telemetry.

### Evaluation and proposed acceptance criteria

- Keep the 24-case Chinese-directed suite as a reproducible diagnostic, including the gateway failure and all four strict-0.5 misses. Add larger synthetic projects and realistic near-duplicates; use at least 30 positive and 15 absent queries for each of Chinese→Chinese, Chinese→English, English→Chinese and English→English in a separately frozen validation set (proposed minimum, subject to evaluator review). Include personal preferences, project facts, runbooks, decisions, incidents, derived claims and task-resume distractors. Keep paraphrases of one underlying scenario in the same split.
- Separate development/calibration queries from prospective validation queries before tuning. Report same-language and cross-language results separately, and report by record kind, missing attribute, unrelated query, hard distractor, scope and recency. Include sufficient distractors that top five is meaningful. Distinguish answer-bearing records from merely topical records.
- Record paired changes in Top-1, Recall@5, MRR@5, absent rejection and answer-bearing precision, with numerators/denominators and uncertainty; record P50/P95 provider and end-to-end latency separately, vector call count and Context output use. Label batched replay versus direct provider calls and record model digest, prefix version, dimensions and thresholds. Do not compare cosine distributions across profiles using a common floor as though it were calibrated.
- Proposed promotion gate: no decrease in validation Recall@5 or Top-1 for any language direction or protected record category against Q0, improve absent rejection, and resolve the reproduced gateway regression. If the candidates trade positive recall for rejection or add material latency/calls, preserve Q0 and report the tradeoff. Establish any acceptable non-inferiority margin with the owner before prospective testing rather than after a regression. Maintain zero scope leakage, no new writes and unchanged exact-fact/rules/evidence paths. No automatic promotion.
- Keep raw benchmark evidence in dated disposable-fixture reports. Any real provider run and default change require their own authorized scope; model switching, dimensions, document formatting and historical migration remain separate decisions.

## MEM-RECALL-01 — Intent-aware multi-type retrieval

The bounded P1 offline comparison is delivered (HOLD). The following design targets are not additional MEM-RECALL-01 work or authority to change production. MEM-ANSWER-01 tested existing supported operations, without the proposed query-policy or ranking changes below.

| Intent / available evidence | Proposed path | Safety and fallback |
| --- | --- | --- |
| Known exact fact key | Existing fact intent in explicit scope | Read exact current value. If missing, report missing; a similar row cannot fill it. |
| Known applicable rule | Existing keyed rules intent, pinned directives and lineage | Enforce provenance, scope and active interval; conflicting rules remain explicit. |
| Resume a named workflow | Existing checkpoint read/discovery | Verify revision and current project; revalidate progress against source. |
| Explicit prior incident/diagnosis or other known kind | Existing kind/entity/as-of filtered search with an evaluated query prefix | Keep the ordinary fallback when kind is ambiguous, while respecting explicit filters. |
| General or ambiguous recall | Existing one-query hybrid over eligible typed and legacy rows | Optional experimental bounded type-aware ranking or result diversity, retaining broad recall. |
| Summaries, hypotheses or historical evidence | Existing one-hop evidence / explicit archive or historical filters | Keep source and uncertainty, no automatic assertion or promotion. |
| No supported answer | Explicit empty/unknown or candidate-only result | Relevance alone does not authorize answering the requested attribute. Never suppress an explicit error into a successful answer. |

Candidate work: evaluate deterministic selection using explicit intent/kind/key first, use one embedding query where possible, test bounded type-aware candidate selection/RRF only when flat retrieval demonstrably crowds out useful kinds. Distinguish exact answerability from ranking, calibrate confidence/rejection on development data by profile and purpose; do not install a global 0.5 threshold from the exploratory screening. A second retrieval, query rewrite, or reranker is a later conditional experiment only when measured incremental benefit justifies CPU/token/latency cost. No online-learning feedback or automatic type classifier is admitted.

### Coordinate recall types with embedding profiles

The current `embedding.activeProfile` selects one complete embedding configuration. `qwen3-legacy` and `qwen3` use the same Qwen3-Embedding-0.6B document representation (1,024 dimensions, no document prefix or added normalization) when the provider model revision is identical. Their query formatting differs. `qwen3-256` changes output dimensions and normalization, so it is a different stored vector identity. The [profile definitions](../../dsh-memory/embedding-profiles.js), [vector fingerprint and query formatter](../../dsh-memory/index.js) and [operational contract](operations.md#embedding-profiles) are the current source of truth. None currently implements per-kind profile selection.

Propose two complementary, independently versioned responsibilities:

| Responsibility | Future policy | Compatibility boundary |
| --- | --- | --- |
| Document embedding profile | One active provider/model/revision, document prefix, raw/output dimensions and normalization for saves, updates and searches | The existing database model binding is authoritative. Changing representation requires a verified, separately authorized copy migration. |
| Recall policy | Allowlisted recall purpose, query instruction variant, candidate selection, fusion/ranking, rejection calibration and bounded fallback | Use the active document representation and endpoint; override only approved query-time behavior. Record policy version independently of stored vector identity. |

A recall policy is a query-time view of the active embedding profile, not a second model, vector space or provider credential. The same record may be relevant to several purposes (for example, a factual conclusion in an incident). Do not assign each record a different embedding profile, route to another provider by kind, or change an embedding dimension per request. No new presets beyond Qwen3-Embedding-0.6B are proposed. Names below describe experimental policy purposes, not supported configuration keys or new profiles.

| Memory type / purpose | Primary recall path | Candidate query-only instruction (after Q0–Q4 validation) | Selection and acceptance |
| --- | --- | --- | --- |
| Working context / checkpoint | Host/Context scoped reads or exact workflow key | None | No embedding call for supported direct reads; verify revision and scope. |
| `fact` / preference | Exact key/value when available; otherwise hybrid | `Retrieve memories that state the requested fact, value, or preference.` | Compare answer-bearing records and near-miss attributes; exact missing stays missing. |
| `directive` / procedure | Effective keyed rules and pins; otherwise hybrid for discovery | `Retrieve applicable instructions, constraints, or procedures relevant to the query.` | Enforce authority, effective interval and scope; semantic relevance cannot make a directive binding. |
| `experience` / engineering decision | Filtered/hinted hybrid | `Retrieve past experiences or decisions with relevant circumstances, actions, and outcomes.` | Prefer evidence relevant to the situation; retain distinct outcomes and decision reasons. |
| `summary` | Evidence link lookup or hybrid discovery | `Retrieve summaries that contain information needed to answer the query.` | Retain supporting sources; do not substitute a summary for contradictory primary evidence. |
| `hypothesis` | Evidence link lookup or hybrid discovery | `Retrieve relevant hypotheses and information about supporting or contradicting evidence.` | Preserve uncertainty; do not promote a hypothesis into an asserted fact. |
| Historical recall | Explicit as-of/archive/lineage lookup; hybrid only if needed | Reuse the validated policy for the underlying kind | Time and visibility predicates take precedence over ranking; do not let similarity revive superseded records. |
| Untyped, mixed or unknown purpose | Broad hybrid over eligible records | Validated general instruction or Q0 control | Keep legacy notes and other eligible kinds discoverable. Avoid forced classification or type-exclusive routing. |

Wrap candidate English or Chinese text using the evaluated Qwen query format only; preserve the original input for FTS, exact lookup and entities. A preference or decision is a recall purpose, not a new persisted Memory kind. Explicit caller intent, kind and key take priority over inferred hints; explicit kind, scope, temporal and mode filters are hard boundaries. A broad purpose can use a soft type preference only after evidence that it improves ranking. If a query has several purposes, start with the general policy rather than narrowing to a guessed kind. The policy must not make untrusted query text into a selectable endpoint, instruction template, key or permission.

**Proposed execution sequence:**

1. Resolve current scope, authorization, trigger, lifecycle and available Context allowance with existing controls. Serve exact, keyed, evidence and checkpoint requests using their existing contracts before semantic discovery where applicable.
2. Choose an evaluated recall purpose from explicit supported inputs; use the validated general control for ambiguity. Resolve a versioned query policy compatible with the active document profile. Missing/unvalidated specialization stays on that control. An incompatible or invalid vector identity fails closed, not by retrying another profile.
3. For semantic/hybrid discovery, generate at most one query vector in the first implementation and search the existing eligible store. Keep raw lexical input unchanged. Use kind filters only when explicit; evaluate type-aware ranking and calibrated rejection independently of instruction wording. Preserve explicit mode/minScore and current error/fallback semantics, including the existing bounded automatic hybrid-to-keyword fallback on eligible provider failures.
4. Return bounded, evidence-aware results and distinguish a relevant candidate from a supported answer. Preserve conflicting evidence instead of deduplicating it away. Respect refreshed Context limits and session validity after awaits. A later broad or complementary second lookup is a separately gated experiment with an explicit request-level call/deadline budget and stable-ID deduplication; it cannot relax scope, hard filters, user thresholds, exact-key misses or provider authorization. No automatic per-kind fan-out, LLM classifier or external reranker in the initial design.

For policy isolation, bind the effective query transformation/version to the verified vector identity, existing session/scope context and all applicable search inputs at the correct cache layer. Query-vector deduplication must not reuse vectors across different query transforms, and any result cache or shadow comparison must also distinguish effective ranking, filters and thresholds. Record only allowlisted profile/policy IDs, kind/purpose, stage, redacted counts, latency and fallback/error codes in optional Observability evidence; never raw queries, memory content, keys, or embeddings. Snapshot the selected policy per request and reject stale or incompatible asynchronous results under existing session and budget rules. Query-only rollback restores the validated general policy without re-embedding documents.

### Joint memory-type and profile evaluation

- Reuse the Q0–Q4 controls and frozen bilingual corpus from MEM-QUERY-01. First compare all kinds and mixed-kind queries at 1,024 dimensions with identical stored documents, fixed candidate limits/fusion and the same model revision. Compare broad baseline, broad optimized instruction, and purpose-specific instructions with the same retrieval policy. Report per-kind and per-language differences, including sparse categories; exclude exact-only calls from semantic ranking metrics but test exact correctness and zero unnecessary embedding calls separately.
- Then hold the winning instruction constant and compare type-aware ranking/rejection, including broad fallback. Tune only on the development split. Add confusable facts versus experiences, descriptive decisions versus applicable directives, false preferences, missing values, contradictory evidence, historical/current versions, untyped notes, mixed intents and deliberately misidentified purpose. A type preference may not silently exclude valid cross-kind evidence. Report end-to-end answer-bearing recall, precision and rejection as well as rankings and candidate coverage. Distinguish no record, topical-only candidate, conflict and provider failure.
- Repeat the leading policies and their controls at 256 dimensions using the separate matching vector database and the same frozen fixtures. Calibrate per compatible vector identity and purpose only with adequate independent data; insufficient or drifting samples stay on the validated general policy. Never compare uncalibrated cosine scores from different instructions or vector spaces, splice query vectors, or claim a per-kind dimension advantage from aggregate results. Report storage and CPU/memory costs, embedding and end-to-end P50/P95 latency, call counts and Context tokens. No claim of improved quality before measured validation.
- Authorize a specialized policy only if it improves the intended kind's answer-bearing metrics without regressing protected kinds, language directions, general/mixed recall or exact lookups under the MEM-QUERY-01 criteria. Require zero identity/authorization/scope leaks and unchanged write, pin and evidence semantics. Test mismatched dimensions/model revision/document preprocessing, unknown policies, in-flight policy isolation, policy rollback, provider outage, and missing optional integrations. If results are inconclusive, keep the current control; selecting a different document profile remains a separate whole-database decision with copy migration and acceptance.

Acceptance: use mixed typed and legacy records across unrelated projects, correct-vs-near-miss keyed facts and rules, explicit kind/entity/interval filters, supersession, source/derived links, stale checkpoint and unknown intent. Require no wrong-scope/expired/archived leakage, no new or duplicated writes, no degradation of the MEM-QUERY-01 validated baseline by direction/category, better answer-bearing precision and no sacrificed exact-answer correctness. Unknown type stays eligible for general recall. Respect the effective Context allowance before and after asynchronous provider calls; the result must remain bounded even if an optional Context/Observability service is absent or fails. Evidence and review are required before changing ranking defaults.

## MEM-LAYER-01 — Logical layers and diversified memory admission

Priority P2, proposed and conditional on a measured unresolved recall or continuity problem after MEM-RECALL-01. Start with a read-only logical classification and existing records. No default schema migration or new storage service.

- Working layer: authorized Host session history and Context read-only scoped search; keep current task evidence local to its owner. Memory checkpoints represent explicit durable progress across sessions, with revision checks. Do not copy transcript history or change native compaction ownership.
- Durable layer: group facts/preferences, user-approved constraints and procedures, decisions, past incidents and derived knowledge by existing kinds and scope. Reuse entity keys, source occurrences, effective intervals, archives and lineage. Do not make preferences executable directives unless explicitly recorded as such. Do not treat inferred hypotheses as facts.
- Retrieval: choose the least-cost supported path that fits known intent, then optionally use existing recall channels for unresolved knowledge. Bound contribution per relevant kind only if measurements justify it. Deduplicate by stable ID/lineage while preserving a visible conflict or distinct supporting evidence. Respect original scope, eligibility, expiry, approvals and shared budget. Layer order may improve context composition but cannot authorize cross-layer data sharing or bypass explicit filters.
- Storage: keep SQLite as Memory owner, one active embedding profile and a single compatible vector space. If type metadata is inadequate, document a concrete query/write failure, explore backward-compatible optional metadata or scoped indexes and measure benefit before proposing migration. Legacy rows remain usable. Physical layer separation, multi-vector retrieval, graph traversal, automatic consolidation or background summaries require a distinct proposal, authorization, and demonstrated benefit.

Acceptance: demonstrate a concrete replayable continuity/ranking failure that existing typed search and checkpoints cannot adequately resolve. Compare flat and logical-layer policies on identical fixtures; measure task completion with verified supporting records, balanced relevance by memory kind, precision, temporal correctness, token/latency overhead and bounded storage. Require scope isolation, unchanged opt-in automatic writes, pin authority, archive/expiry semantics, evidence and Context limits. No cross-plugin private-table reads or mandatory dependency. Roll back any admitted future policy through opt-in flags; require separate schema migration tests and source/SDK/live acceptance where applicable.

## Explicit non-goals

No production implementation, new model, prompt change, new profile, default/threshold change, live Memory read or migration, UI work, remote inference or background process is authorized by this record. Context owns current-session reads, Memory owns durable data and checkpoint access, Observability may consume redacted counts and timing only, and Routing is unchanged. Preserve the existing [embedding identity and copy migration contract](operations.md#profile-benchmark-and-migration). Only the roadmap admits offline evaluation.
