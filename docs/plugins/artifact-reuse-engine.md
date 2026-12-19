# Deterministic artifact reuse engine

**Status:** Proposed design — no Artifact implementation, storage, tool, schema, or service exists under this document.

**Date:** 17 December 2026

**Related:** [AI cost governance development plan](ai-cost-governance-development-plan.md), [development roadmap](../roadmap.md), [component architecture](architecture.md), [Compute Engine proposal](compute-engine-proposal.md), [operations guide](operations.md), and [development and verification guide](../development.md).

This plan reconciles the cross-conversation artifact proposal into a **default-off, explicit-tool, deterministic-first MVP**. It retains the useful typed-contract, provenance, source-validation, storage-safety, and verification ideas, but does not assume a shared service, automatic Context hook, cross-process computation lease, native engine, or new database. The Artifact host/module/storage owner remains unresolved until the shared CG-00/ART-00 reconciliation.

Use the [shared roadmap direction](../roadmap.md#proposed-cost-governance-and-artifact-reuse-direction): Artifact R1 maps to Cost R3, after one [Cost R2 go/no-go decision](ai-cost-governance-development-plan.md#the-artifact-gono-go-decision) limited to the named deterministic scope. This design authorizes no implementation and claims no live Desktop/provider acceptance.

## Reading Guide

| Question | Read |
| --- | --- |
| Can ART-01 be admitted? | [Scope and decisions](#scope-and-design-decisions), [owner/status](#ownership-and-status), [R0 reconciliation](#shared-r0-reconciliation-checklist), [release and package rows](#work-packages-and-status), [unresolved decisions](#unresolved-host-and-storage-decisions) |
| Specify an ART-01 producer | [Identity](#identities), [producer/provenance/coverage contract](#typed-provenance-and-coverage) and [dependency validation](#dependencies-and-source-validation) |
| Review storage or lifecycle | [Registry and publication](#registry-cas-and-publication), [GC pins and crash recovery](#gc-pins-and-crash-recovery), [rollout and rollback](#rollout-and-rollback) |
| Review authorization, isolation or fallback | [Scope rules](#scope-and-design-decisions), [validation](#dependencies-and-source-validation) and [hydration](#hydration-and-fallback) |
| Assess a release | [Artifact releases](#artifact-releases), [security and verification matrix](#security-and-verification-matrix) (matching cases and cross-cutting gates), [net benefit](#net-reuse-benefit) |

## Scope and design decisions

The goal is reuse of **computation**, not indiscriminate reuse of conversation history. A verified deterministic result can replace repeated extraction, parsing, or enumeration. It does not replace task-specific reasoning, fresh authorization, required tests, or independent review. Provider prompt caching is an orthogonal optimization, not an Artifact hit.

| Layer | Example | Status and reuse rule |
| --- | --- | --- |
| Deterministic metadata | Source fingerprint, range index, directory membership | R1 candidate; exact scope, policy, and content validation. |
| Deterministic transformation | Document outline, symbols, import edges with a verified resolver | R1 candidate; exact inputs, producer version, parameters, schema, and output contract. |
| Evidence-backed semantic fact | Module fact or API contract with citations and coverage | Conditional R2; explicit opt-in, evidence validation, existing routing authorization, and quality/net-benefit gates. |
| Semantic analysis | Summary, review finding, prior verdict, final answer | Not automatic; no review verdict or hidden reasoning is reused as authority. R2 is limited to the conditional evidence-backed types above. |
| Provider prompt cache | Provider-owned prefix reuse | Orthogonal and provider-specific; never reported as local Artifact savings. |

The R1 invariants are:

- **Explicit tool only.** The feature is off by default. A caller must explicitly request lookup, production, hydration, or evidence expansion through an admitted tool/action. The exact names and registration surface wait for R0 and ART-04. There is no mandatory interception of `read`, `grep`, search, grep/glob, compaction, or every file read. Automatic Context lookup is conditional ART-10, not R1.
- **Deterministic-first.** R1 producers must be deterministic under their declared contract. A semantic producer, model call, background crawl, automatic precomputation, or paid generation is not part of R1. No final answer or previous review reasoning is cached.
- **Default-off and opt-in.** R1 starts with synthetic fixtures and an explicitly approved workspace/producer. No production default changes. A user's explicit verbatim read, fresh request, refresh, or independent review remains authoritative.
- **Run-time authority.** The Host/runtime, not model-authored tool arguments, supplies the principal, profile, workspace, session, conversation scope, tool permission, policy epoch, and review mode. Missing or ambiguous authority fails closed. The Host owns dispatch and authorization; a copied handle is not a bearer capability.
- **One owner per store.** The future Artifact owner owns the registry and payloads; Observability owns persistent usage/cost facts; Model Provider owns provider integration; Routing owns selection policy; the Host owns session and execution truth. Plugins keep private database boundaries and use public contracts rather than reading or writing another plugin's tables.
- **No new mandatory service.** No daemon, deployed service, database server, event bus, second transcript, or native runtime is introduced. R1 uses existing local runtime/storage capabilities through supported Host contracts; the actual storage engine, filesystem, and provider remain R0 decisions. JavaScript, SQLite, and a local CAS are baseline candidates, not choices made by this document.
- **Safe fallback.** Disabled, missing, stale, denied, incompatible, corrupt, over-quota, or unavailable Artifact support leaves the authorized ordinary workflow usable. Authorization denial is not converted into a fallback that bypasses policy.
- **Preserve existing defaults.** Context remains read-only by default (`observe`), Memory automatic writes remain off, Routing remains `v2-shadow`, and no production compression writer is introduced. No policy, settings, or production default changes are authorized by this design.
- **Telemetry is optional.** Observability, Compute, Memory, and other optional siblings are not functional dependencies. Payloads, raw source, prompts, evidence text, paths, credentials, and secrets do not enter default telemetry. Missing telemetry is never silently treated as zero.

### Non-goals for R1

- Replacing Memory, Context search/compression, host session history, Git, provider caching, or existing retrieval.
- Storing another full copy of the source tree by default, a global cross-user cache, remote/shared storage, or a vector/FTS service.
- Caching write operations, external side effects, authorization grants, volatile API responses, or credentials.
- Automatically committing, branching, creating worktrees/snapshots, pushing, or changing the live profile.
- Guaranteeing that a semantic claim is true because its source hashes match.

## Ownership and status

| Component | Owns | Must not own |
| --- | --- | --- |
| **DSH Host** | Session log, filesystem/tool permissions, model execution, child admission, workspace/runtime identity, and tool dispatch. | Artifact cache semantics or cross-conversation policy decided by this design. |
| **Artifact owner — unresolved** | Its registry and payloads, exact action/request/payload identity, producer registry, typed coverage, source validation, publication, GC, hydration bounds, and provenance. | Usage/cost ledger, provider credentials/integration, routing selection, task acceptance, or another plugin's private database. |
| **Observability** | Persistent usage/cost facts and revisions, duplicate-work analysis, owner-scoped views, and the existing Overview/Sessions/Traces UI and `usage_summary`. | Artifact payload storage, artifact registry, raw tool arguments, or automatic reuse decisions. |
| **Model Provider** | Provider integration, credentials, supported read-only provider calls, and native billing units. | Artifact lookup, storage, reuse policy, or routing. R1 Artifact makes no provider call. |
| **Model Routing** | Eligibility, explicit/disabled/locality constraints, selection policy, shadow comparisons, and recommendation evidence. | Artifact payloads, provider billing truth, automatic downgrade, or forced model selection for cache misses. |
| **Context** | Session estimates, read-only preview, scoped search/read/recovery, and explicit tool-result presentation when authorized. | A second Artifact registry, a second raw transcript, automatic writes, or automatic Artifact lookup in R1. |
| **Memory** | Durable knowledge, checkpoints, pins, and scoped recall. | Exact cache validity, a copy of every Artifact, or automatic promotion of private conversation data. |
| **Compute Engine** | Only an admitted, bounded deterministic computation adapter after its CMP gate. | Authorization, pricing, semantic validity, provider calls, or database mutation. |
| **Existing UI and `dsh-usage-advisor`** | Owner-visible read-only evidence and advice. | A duplicate dashboard/skill, automatic configuration change, or background paid work. |

The **Artifact host/module/storage owner is unresolved**; the table describes boundaries, not an approved deployment. The shared R0 gate must decide whether Artifact is an existing plugin's module, a standalone plugin, or a host-provided storage/service contract, and which owner has the files, migrations, lifecycle, config, and UI. No storage path (including any illustrative path in earlier proposals), database, CAS directory, configuration key, or package exists by this document's authority.

### Status vocabulary

Use the [roadmap vocabulary and status](../roadmap.md#proposed-cost-governance-and-artifact-reuse-direction). No ART package is active or delivered; existing plugin delivery is not Artifact evidence. ART-00 needs lead scheduling and authorization to inspect evidence. For each later package use its scope and gates below, not an inferred status from a release label.

## Artifact releases

These are Artifact feature-release labels and are distinct from the unified execution stages: Cost R1–R3 and the roadmap's conditional R4 tail. **Artifact R1 is the deterministic MVP mapped by Cost R3 and CG-05. Artifact R2–R4 all sit in the conditional tail.**

| Release | Packages | Scope and gate |
| --- | --- | --- |
| **R0 — Feasibility** | **ART-00**, merged with CG-00 | One evidence-based reconciliation. Resolve actual host/module/storage ownership, storage boundaries, capability matrix, measured baseline, and a written go/no-go. No implementation code, schema, config, or default change. |
| **R1 — Deterministic MVP** | **ART-01 through ART-06** | Default-off, explicit-tool, deterministic-only, opt-in reuse after R0 and a Cost R2 go decision. Must include publication concurrency safety, one active mapping per action, crash recovery, and GC/pin safety before persistence is exposed. No semantic producer or automatic Context lookup. |
| **R2 — Semantic reuse** | **ART-08 and ART-09**, conditionally | Evidence-backed semantic producers and granular fact/evidence hydration only after R1 is accepted, a measured semantic need exists, the generation contract and existing routing authorization are verified, and quality/net-benefit gates pass. Opt-in per workspace/producer. Does not depend on ART-07. |
| **R3 — Automatic Context reuse** | **ART-10**, conditionally | Only if a supported public Host hook is separately verified. Shadow then explicitly approved activation for proven intents; no global file-read interception, no paid shadow generation, and no weakening of independent review. Not authorized by this plan. |
| **R4 — Management and advanced** | **ART-07, ART-11 through ART-13**, conditionally | Advanced cross-process singleflight/leases/fencing (ART-07), management UI (ART-11), optional FTS/vector/cache/native acceleration (ART-12), and cost-aware precompute/eviction/advanced graph (ART-13) only when a later measured requirement and separate authorization exist. |

**ART-07 is conditional on R4 requirements.** The earlier proposal placed cross-process singleflight, leases, and fencing near the semantic stage. This reconciliation keeps them out of R1 and R2: deterministic R1 concurrency safety comes from transactions, content addressing, a unique active mapping, pins, grace, and crash recovery, not from leader election. If R2 cannot operate without coalescing an in-flight semantic generation, it stays disabled until that later need is admitted.

**Compute and compression gates remain intact.** No Artifact package bypasses the [native Compute admission gates](compute-engine-proposal.md#gated-work-packages), and none supplies the missing public transaction guard for custom compression writers. Context stays read-only by default; stock Host compaction remains Host-owned; no N3–N5b writer, automatic pruning, or second transcript is authorized by reuse evidence.

## Shared R0 reconciliation checklist

ART-00 is **one package shared with CG-00**, not two inventories. It uses targeted evidence and reusable file/symbol/line references, not broad source ingestion. Its output is a decision package; it does not itself authorize implementation.

1. **Map current evidence and overlap.** Inspect current manifests, registrations, public Host services, tool/endpoint contracts, plugin schemas, configuration precedence, UI surfaces, and development checks. Reuse existing Context search/compression, Memory FTS/vector, Routing evidence, Observability spans/traces, provider tools, and CMP-00 profiling evidence where valid. Mark source tests, isolated packages, installed SDK, and live Desktop separately. Confirm whether any artifact primitive already exists; do not duplicate it.
2. **Verify actual host capabilities.** Establish supported public in-process Host versus out-of-process SDK contracts for explicit tool registration and result limits; caller/profile/workspace/session identity; policy epoch and permission-revocation checks; filesystem/path APIs; cancellation; lifecycle/unload/disposal; and workspace registration. Record supported, unsupported, and unverified items with evidence. Runtime Inspect and source inspection are not interchangeable.
3. **Resolve module and service ownership.** Decide which existing module/plugin, a standalone plugin, or a verified host contract owns Artifact. Assign schema, migration, config, lifecycle, tool registration, tests, release artifacts, and UI ownership. A standalone plugin or shared service is optional and requires evidence. No mandatory new plugin, service, daemon, event bus, or central runtime is assumed.
4. **Resolve storage ownership and boundaries.** Choose one owner for the registry database and one for immutable payload storage (the same owner may own both). Decide actual path/provider, filesystem/same-volume guarantees, owner-only permissions, backup/restore, retention, quota, deletion, GC, and crash semantics. Confirm that Artifact does not create tables or write into Observability, Context, Memory, Routing, or another plugin's private database. Observability keeps the cost ledger; payloads are not stored in it.
5. **Verify source identity and safety.** Determine supported workspace/principal partitioning, authorized roots, conversation-private scope, symlink resolution and escape checks, directory-entry/ignore/membership enumeration, path case/Unicode behavior, dirty worktrees and separate worktrees, and live revocation/policy epochs. Do not infer these from a path string or Git revision alone.
6. **Verify storage primitives and failure behavior.** Confirm atomic temp-file placement and same-filesystem rename/no-clobber, hashing, flush/durability options, transaction/unique-index behavior, bounded reads/writes, quota errors, locks/busy handling, and corruption detection on the actual supported storage. If safe publication or validation cannot be established, stop rather than weakening the invariant.
7. **Measure the baseline.** Use disposable fixtures and, if separately authorized, sanitized workloads. Measure repeated deterministic work from CG-04, current ordinary-path tokens/cost/time, scanning/hash/validation cost, candidate lookup, publication, hydration, evidence expansion, invalidation, failure/fallback overhead, and storage/WAL growth. Record hardware/runtime/source and coverage. No live profile, provider call, or proposal-scale claim is implied.
8. **Decide and hand off.** Produce a capability matrix, owner/storage decision, gap and dependency list, source-referenced baseline, proposed artifact types and contract, acceptable test corpus, measured net-benefit thresholds, file ownership, and explicit go/no-go. Stop on missing owner, unsupported safe source validation, inadequate isolation, or unknown/negative measured benefit. A go permits only the named next R1 scope, not automatic systems or all future packages.

ART-00 must answer at least these **unresolved decisions** before code: Artifact owner; registry and CAS owner/storage; actual tool surface and authority fields; worker/module packaging; supported revocation and policy epoch; exact source snapshot/validation semantics; retention/GC and quota owner; telemetry contract; and the R1 producer set. These remain unresolved in this design.

## Identities

An action request, the fully resolved action, the exact payload, and the published record are different objects. A path, Git commit, filename, model name, or session ID alone is never enough to prove a hit.

```text
request_key = digest(domain, canonical({
  key_version, workspace_id, policy_partition,
  artifact_type, schema_version,
  producer_id, producer_version,
  scope_selector, normalized_parameters,
  resolution_environment, requested_coverage,
  output_contract, generation_contract_if_semantic
}))

action_key = digest(domain, canonical({
  request_key,
  ordered_source_inputs,
  directory_membership_digests,
  external_input_fingerprints,
  dependency_output_digests,
  source_discovery_version
}))

payload_digest = SHA-256(exact_published_bytes)
```

| Identity | Meaning |
| --- | --- |
| **Workspace and policy partition** | An opaque owner/security-domain ID for a registered authorized root, sharing class, and conversation-private boundary when applicable. Do not identify it by repository name, remote URL, or path alone. Separate worktrees by default until R0 proves an equivalent identity contract. |
| **Request key** | Locates candidates for a requested type, producer contract, scope, parameters, environment, requested coverage, and policy partition before all dependencies are known. It is not permission to serve a result. |
| **Action key** | Identifies the fully resolved computation: the request plus exact source inputs, membership snapshots, external inputs, dependency outputs, and discovery version. The final action key is computed only after dependency resolution. |
| **Payload digest** | SHA-256 (or the verified equivalent) of the exact immutable published bytes. It is not the action identity and does not include provenance, authorization, or policy. |
| **Artifact ID** | A local opaque ID for an immutable published record with provenance and dependencies. It is not derived from a user path or a secret and is not a bearer authorization token. |
| **Active mapping** | The single current record selected for a scope/policy partition and action key. History may retain other records, but only one active mapping is servable. |

Canonical encoding is versioned, rejects ambiguous types and non-finite values, sorts a collection only when its contract makes order irrelevant, and preserves order where it matters. Hash source bytes, not a mutable path string; preserve encoding/newline metadata needed to expand evidence. Include the producer implementation/code revision, contract, grammar/resolver, configuration, and output schema as appropriate. A native and JavaScript producer are distinct producer versions unless parity is formally tested. Git revision is diagnostic metadata, not the content identity. Policy version and sharing scope are part of the request partition; permission changes are also checked live, so caching an authorization result is never valid.

A semantic generation contract is conditional R2 only: include the prompt/template digest, output schema, resolved model/provider/revision, effort, tools, policy, and other generation inputs. Exact matching is the default; unavailable provider revisions remain an explicit uncertainty. A bitwise deterministic regeneration of an LLM result is not claimed. Similarity may suggest a candidate but never establishes a hit. A changed model, prompt, effort, producer, schema, or policy is incompatible unless a separately tested compatibility rule applies.

## Typed provenance and coverage

Every producer declares an allowlisted schema and version, deterministic or semantic class, required completeness, discovery scope, external inputs, freshness policy, permitted reuse intents, sensitivity/sharing class, and size limits. Unregistered types, producers, or versions are ineligible. Unsupported languages/parsers or inputs produce an explicit partial result, not a complete-looking index. Unknown types are not auto-reused.

An immutable artifact record retains: type/schema; producer ID/version; policy partition and sharing class; request/action keys; exact payload digest and byte size; dependency inputs; declared and actual coverage; provenance; evidence pointers; validation state; created time; retention/TTL as a supplementary hint; and origin task/session correlation where the owner may retain it. It has no hidden prompt, chain-of-thought, credentials, or unvalidated executable content. Provenance and origin references are owner-scoped metadata and must not leak across scopes or into default telemetry.

Provenance identifies how and from what the payload was produced: exact source locations/ranges, source and range digests, producer/contract versions, ordered parameters, resolution/environment inputs, and validation time. Evidence is a pointer to authorize-able source, not a copy authorization or a promise that a claim is true. A present citation proves that the referenced text exists; it does not prove a semantic conclusion. Relevant claims and consequential expansions need targeted source verification. Do not persist raw prompts, credentials, or hidden reasoning.

### Coverage

Coverage is typed, not a boolean. It records the declared scope, included and excluded inputs, directory-membership snapshot, producer/parser limitations, unsupported cases, partial/failed reads, unknowns, and completeness relative to the request. A request declares its required coverage; a hit is allowed only when the record's validated coverage satisfies that requirement under the same schema/producer contract.

`partial`, `unsupported`, `unknown`, and absent must remain distinct. An empty list is not a complete answer when discovery was incomplete. A negative fact ("no matching handler" or "this directory has no file") requires a captured membership/absence snapshot; it is not established by the absence of evidence in a partial scan. A cached negative claim cannot survive an added file, changed ignore rule, changed manifest, or incomplete discovery scope.

Proposed deterministic types are `repo.inventory.v1`, `source.symbols.v1`, `source.imports.v1` (only where the resolver is deterministic), `docs.outline.v1`, and `source.range-index.v1`. These names are proposals to confirm in R0, not registered types. Conditional semantic candidates are `module.facts.v1`, `api.contract.v1`, and evidence-backed material with an explicit objective. Semantic payloads distinguish observed facts, inference, confidence, and unknowns. `test.result.v1` is historical evidence and never automatically proves a current pass. `analysis.final.v1` is not automatically reusable; no previous review verdict or final answer is used as authority.

Cached text is untrusted data. Typed parsing and schema validation do not elevate it to instructions. Never execute payload content or trust a producer statement merely because its digest matched.

## Dependencies and source validation

Record **positive dependencies**: exact source bytes/ranges, ordered or canonical inputs, input artifacts and output projections, external configuration/manifests, resolver/grammar versions, and discovery rules. Record **negative dependencies**: absence of a matching file, membership of a directory, no registered handler, ignore/exclusion rules, existence/type of entries, and successful or failed resolution. A negative dependency is only valid for the recorded scope and discovery policy.

Filesystem watchers are hints, not correctness evidence. Git status, mtime, size, or a path alone cannot establish unchanged bytes. Reference an authorized immutable snapshot if strict reproducibility is required; never create a Git commit, branch, worktree, or snapshot automatically.

Validation happens at all three boundaries:

1. **Lookup.** Resolve trusted authority and the exact policy/workspace partition first. Reject a wrong/cross-scope request without revealing whether a record exists. Validate schema, producer/type/version, requested coverage, policy, and scope; verify recorded content/discovery dependencies, membership, dependency outputs, payload presence/digest, and current policy epoch. Recompute the action key from the live, validated inputs. A request-key candidate is only a candidate. Check age/TTL and retention as supplementary conditions. If any material input, membership, permission, policy, or coverage is unknown, return a typed miss/stale/denied/incompatible/unavailable result and use the ordinary path. No metadata existence leak.
2. **Publication.** After the producer finishes, re-read and verify all material positive and negative dependencies, coverage, schema, size, payload digest, and policy immediately before publication. Recompute the final action key from that validation. If any source changed or became unstable/unauthorized during production, do not publish it as a valid exact result: retry within a bound or fall back. There is no "best effort" complete hit. The publication transaction cannot repair stale evidence.
3. **Hydration and evidence expansion.** Recheck authority, scope, policy epoch, requested selection, coverage, payload integrity, and dependencies before returning content. A handle copied from an earlier turn or another conversation is not authority. Recheck source authorization and digests before expanding an evidence range. If the source changed, revoke/hide or return miss/stale and ordinary workflow; never serve stale evidence as current. A payload already delivered to a model cannot be recalled, so revocation stops further reads/hydration and triggers eligible invalidation/purge.

The strict cases explicitly include:

- **Dirty worktrees, branches, and worktrees.** Actual file bytes, untracked/uncommitted changes, ignore rules, and directory membership define the source, not a clean Git revision. Separate worktrees are separate workspace scopes by default.
- **Symlinks and path identity.** Normalize according to the platform and authorized root, resolve symlinks, and reject any escape or unapproved target. Track symlink target/entry identity so retargeting invalidates. Check case normalization, Unicode, path traversal, hard-link/alias assumptions, and file-versus-directory replacement. Use handle-based primitives only where supported and verified; if safe resolution cannot be demonstrated, deny/fall back. Never trust a path string supplied by a model as authority.
- **Directory membership and absence.** Re-evaluate directory enumeration, ignore rules, added/deleted/renamed entries, empty-directory transitions, manifests, and resolver failures. An absent file's previous negative fact is invalidated by a new matching entry.
- **Concurrent source changes.** Capture and compare a source manifest before and after production and around hydration; bound retries. There is no claim of a filesystem-wide atomic snapshot. An unstable/racing source returns miss/stale/unavailable or uses an explicitly authorized immutable snapshot. An Artifact is a validated computational result, not an indefinite guarantee about later source state.
- **Permission revocation and cross-workspace isolation.** Recheck live authorization and policy epoch at lookup, publication, hydration, and expansion. Revocation invalidates eligible records and blocks new access even when the payload digest matches. Use partitioned lookup with no global fallback; no cross-scope deduplication in R1 and no existence oracle in an error. Do not let a Memory reference, old handle, or GC pin bypass scope.
- **Incomplete dependency tracing.** If an input, dynamic discovery, external/volatile input, or resolver dependency was not captured, mark the result partial/non-reusable. It must not become an exact hit. R1 uses local deterministic inputs; an external service or volatile API is not an R1 producer.
- **Independent review.** No previous semantic finding, review verdict, or private conversation artifact is reused for review. Later semantic reuse must preserve the review policy; deterministic navigation artifacts may be explicitly used only if the reviewer still independently verifies current material evidence. Existing review requirements and tool isolation override this design.

TTL is supplementary, never a substitute for validation. A fresh timestamp does not make stale bytes safe. Cache invalidation propagates through dependents; a changed dependency invalidates affected downstream records even if a direct source file is unchanged. Avoid cycles in the dependency DAG in the transactional service, not only through a self-edge constraint.

## Registry, CAS, and publication

The future Artifact owner keeps a small registry of immutable records, producer/type contracts, active mappings, dependencies, evidence, pins, and GC state, plus immutable payload bytes in a content-addressed store (CAS). R1 has no full-text, vector, graph-index, or remote-cache requirement. It does not store a second copy of raw source files by default; small inline payloads, compression, or richer indexes are optional only after measurement. Payloads are scope-partitioned and owner-only where supported; content identity does not confer access.

The Artifact owner is the single writer for its registry. No other plugin shares a write transaction or reads its private tables. Any future service API must validate the caller, return bounded values, and keep Database/CAS ownership explicit. The actual storage path, engine/provider, schema, and lifecycle are unresolved R0 decisions. Prior proposal paths, SQL examples, lease tables, and config keys are illustrative only and are not adopted here.

### Atomic deterministic publication

1. Resolve live authority, check the feature/mode and exact scope, and validate the produced type, schema, coverage, provenance, payload size, and every final source dependency. Compute the **final** action key after this validation. Never publish while a source read is unverified, a partial dependency is missing, or the producer is nondeterministic.
2. If an active valid record already exists for the scope/action key, return it only after revalidation. Do not replace it with a second result. If no record exists, reserve a GC pin for the in-flight payload digest so cleanup cannot remove it before the registry commit. The pin carries no authority and no publication ownership.
3. Write a unique temporary file in the owner's CAS filesystem, stream/hash within the size limit, and apply the selected durability policy (for example flush/fsync where supported). Atomically move it to the CAS name for the digest without clobbering. If the digest already exists, verify its bytes; quarantine a mismatch rather than trusting its name. Do not perform a cross-filesystem atomic rename.
4. In a short transaction, recheck the active mapping/current validity and insert the immutable record, dependencies, coverage, provenance, and **one** active mapping. The registry enforces uniqueness for one active mapping per scope/policy partition and action key. A concurrent publisher with the same action key and identical deterministic payload may reuse the winner after its own validation; it must not create a second active record. A second payload digest for the same action key is a deterministic-integrity conflict: reject/quarantine the loser and surface the conflict, never last-writer-wins replace the accepted result. Commit only after the payload is durably present. Release the publication pin only when the active mapping/record holds the reference.
5. Never hold a write transaction while computing, waiting for a model, parsing a large source, or streaming a payload. Keep transactions short and bounded. A crash before the commit leaves no visible active record; a crash after commit leaves a recoverable active record. Ordinary producers may compute duplicate work under concurrency, but accepted publication is unique per action; do not claim exactly-once computation.

A registry commit and filesystem publication are not one cross-filesystem transaction. Safety comes from visibility only after commit, content-addressed integrity, active-mapping uniqueness, pins, and recovery. History may retain superseded/invalid records for audit, but an invalid record is never served as active.

## GC pins and crash recovery

GC may delete only bytes not referenced by an active record/dependency needed for it, a live reader/hydration, or an in-flight publication. Keep durable reference/pin state and an explicit grace window. A reader pin is acquired transactionally before returning a payload; a crash leaves at most an expired pin, not a permanent authorization. Pin expiry only allows safe cleanup; it never grants publication ownership, leader status, or a fence.

The GC protocol:

1. Find unreferenced/unpinned candidates and candidates whose removal is past the grace period. Do not treat a watcher, an opened handle, or an uncommitted assumption as a durable reference.
2. In a short transaction, recheck active mappings, dependency closure, in-flight publication pins, reader pins, and pin expiry; mark a candidate as collecting so new readers/publications cannot acquire it. Active valid mappings are never candidates. A concurrent publication uses a pin and retries/rechecks rather than racing the deletion.
3. Delete bytes after the safety transaction/phase and only when no accepted live reference remains; then remove/expire metadata and temporary files. A crash during deletion is recovered by reconciling presence, digest, and references, not by trusting a flag. If deletion cannot be proven safe, skip it and report the condition. Never manually delete active SQLite WAL/SHM files.
4. Keep grace long enough to cover a crashed publication or reader that already wrote bytes but has not committed its durable reference. Grace is not a replacement for a pin; it is a final safety margin. A quota pressure path must stop new publication safely, not delete referenced or pinned payloads.

At startup/open and before serving, reconcile records against CAS presence and exact digest. A crash after CAS write but before registry commit leaves an orphan eligible for grace-based GC. A missing or corrupted blob quarantines the record and active mapping, and lookup/hydration returns a miss/unavailable and falls back safely. A registry row without a verified blob is never servable. Evict or invalidate dependents before deleting a required dependency record, or keep its metadata; never leave an active record whose dependency closure is dangling. GC never overrides an authorization revocation or retention deletion: revocation first blocks access and invalidates the active mapping; cleanup then follows the owner's deletion policy.

## Hydration and fallback

Illustrative service shape (not an implemented API, tool name, or signature):

```text
lookup(request, authority) -> typed hit/miss handle or reason
produce(request, authority, signal) -> validated handle (explicit opt-in only)
hydrate(handle, selection, authority, budget) -> bounded content or evidence references
expandEvidence(handle, evidenceIds, authority) -> authorized source ranges
invalidate(record/scope/reason, authority) -> invalidation or purge state
```

`authority` is supplied by the trusted runtime, never accepted as free-form model input. Every call rechecks it, and a handle never bypasses it. R1 exposes only explicit tool/action entry points. Modes are:

| Mode | Behavior |
| --- | --- |
| **off** (default) | Ordinary authorized workflow; no lookup, production, publication, or background work. |
| **explicit lookup** | Return only a validated eligible record within authority/budget; a miss uses the ordinary workflow. No publication on a miss. |
| **explicit produce** | Only after the workspace/producer is opted in: lookup, or run the authorized deterministic producer on a miss and validate/publish by the rules above. |
| **refresh** | An explicit request for fresh authorized production; do not reuse the requested result, and optionally record a new validated record without erasing history. |

Hydration is progressive and bounded: a compact index of allowed structure first, then selected typed fields, then cited source ranges, then raw authorized source only when needed. Enforce a caller/task token/byte budget and the tool's result bound; validate payload budgets and decompression/size limits before reading. A token estimate uses the existing meter semantics and is labeled an estimate, not provider-billed usage. Budget exhaustion returns a typed partial/too-large outcome and safe fallback; it must not truncate mandatory evidence or conceal missing coverage. Do not inject a whole inventory or payload just because it is cached. An explicit user request for verbatim source uses the ordinary source-read path; a compact summary is never silently substituted. Source expansion rechecks live authorization and digest before returning a range. The payload and any expanded source remain untrusted data.

Every typed outcome falls back safely:

- Feature off, miss, stale, unsupported type, partial/incomplete coverage, size/budget exceeded, unavailable host service, quota, GC unavailability, or corruption: use the authorized ordinary workflow or an explicit fresh producer path.
- Authorization denial or cross-scope request: deny without disclosing another scope's existence or bypassing the denial. An unavailable cache does not justify weakening a route/locality/policy check.
- Concurrent/unstable source or failed post-production validation: retry within a bound or return miss/stale/unavailable; no stale publication. Do not create an automated Git snapshot.
- Missing optional Observability, Compute, Memory, provider integration, or Context: ordinary work remains available. Optional telemetry failure never changes a hit into an authorization bypass or blocks normal workflow.
- Independent review, explicit refresh/verbatim read, or an explicit fresh-model requirement: that policy wins over reuse. A semantic miss uses only the existing authorized producer/routing path; Artifact does not create a new router.

## Observability and accounting

Artifact emits only bounded, metadata-only outcome evidence through the existing Observability event/trace contract where R0 confirms the extension: lookup, validation, hydration, evidence expansion, produce, publish, invalidate, GC, and fallback, with type/version, result/reason code, duration, size, and attributable token fields. Do not log action payloads, evidence text, prompts, paths, secrets, or request arguments by default. No new parallel event system or payload in telemetry. If the existing trace contract cannot carry a needed field safely, record the gap and keep the outcome local/unknown rather than inventing raw capture.

The [Cost Ledger contract](ai-cost-governance-development-plan.md#identities-and-accounting-semantics) governs attribution, actual provider usage and cost. Artifact never keeps a competing ledger or writes another plugin's DB. Dedicated producer usage is attributed once where supported; hydration/avoidance estimates are not additional provider input. Report measured usage, local work, counterfactual estimates and confidence/coverage separately, including negative and unknown values.

The existing [Observability UI](operations.md#observability), `usage_summary`, and [dsh-usage-advisor](../../.agents/skills/dsh-usage-advisor/SKILL.md) are the reporting surfaces to extend. R1 needs no dedicated Artifact dashboard. Later ART-11 extends the existing owner surface and confirmation/access rules; it must not create duplicate analytics. Owner diagnostics may expose schema version, coverage, validation/invalidation reasons, health/lag/drops, quota/WAL/GC state, and safe record inspection without private snippets.

## Net reuse benefit

Reuse is admitted on a matched measured result, not on the presence of a hit. For a defined cohort and resource `q` (actual tokens, exact/estimated money, or a separately instrumented local resource), compare the ordinary authorized path with the reuse path:

```text
baseline_q = all ordinary-path q, including ordinary validation, retries,
             and all task-specific and downstream calls

reuse_q    = production_q
           + validation_q
           + hydration_q
           + expansion_q
           + invalidation_q
           + fallback_q
           + remaining task-specific_q
           + downstream_q

net_q = baseline_q - reuse_q
```

The reuse term includes first-use production, every validation/hash/membership check, hydration/assembly, source expansion, invalidation and rework, fallback/retry overhead, the remaining task-specific work, and any downstream calls. Include failures and cold/warm conditions in the cohort. For provider tokens, use the provider-specific semantics from the [cost plan](ai-cost-governance-development-plan.md#identities-and-accounting-semantics), excluding overlap and double counting. Do not add a hydration estimate to the actual provider input a second time. For money, use exact provider facts where confirmed, otherwise a versioned dated price estimate; unknown is not zero. Local hashing/parsing time and storage are measured in their own units rather than fabricated into a token number.

For `H` hits, the fixed first-use overhead is amortized over the cohort. Where per-reuse saving is positive, `break_even_hits = fixed_first_use_overhead / net_saving_per_reuse`; if per-reuse saving is zero or negative, there is no finite break-even and the producer should not be admitted. This is an arithmetic aid, not a guarantee of future hits. A source change, invalidation, low hit rate, or required expansion can make the realized result negative.

**Admission and release require a measured positive net benefit in the dimension claimed for release.** Use a matched paired evaluation (same authorized source snapshot, comparable tasks/model policy, counterbalanced runs) for the gate, not a projection from record counts or an uncontrolled monthly total. If the money path is unknown, do not claim a confirmed monetary saving; if a material term is unknown or the net is negative, do not release the producer/scope. Continue to display negative results, unknown coverage, and confidence. Re-evaluate after source churn, invalidation, evidence expansion, fallback, or workload change; disable a consistently low-value producer. No automatic configuration or paid generation follows from a recommendation.

## Work packages and status

All packages below are **proposed or conditional**, not active. ART-00 is the shared CG-00 gate. No ART package is delivered. Dependencies are gates; file ownership must still be assigned by the lead before work begins.

| ID | Proposed scope | Release | Status and dependency |
| --- | --- | --- | --- |
| **ART-00** | Shared evidence-based reconciliation: actual host/module/storage ownership and boundaries, capability matrix, baseline, and go/no-go. | R0 | **Proposed**, merged with CG-00; blocked on lead scheduling. No code. |
| **ART-01** | Typed producer registry, schema/type validation, canonical request/action identity, scope/policy partition, and versioned migration. | R1 | **Proposed**, blocked on R0 and explicit R1 authorization. |
| **ART-02** | CAS ownership, integrity, atomic content publication, active-mapping uniqueness, publication concurrency, crash recovery, GC pins/grace. | R1 | **Proposed**, depends ART-01. Must pass before persistent reuse is exposed. No singleflight/lease/fence requirement. |
| **ART-03** | Explicit deterministic producers for the confirmed inventory/outline/symbol/range/import subset. | R1 | **Proposed**, depends ART-01 and ART-02; only an R0-confirmed subset. Unsupported types fall back. |
| **ART-04** | Explicit-tool adapter, bounded hydration, evidence expansion, refresh/off and review controls. | R1 | **Proposed**, depends ART-03. No automatic Context lookup or global interception. |
| **ART-05** | Dependency DAG and reverse lookup, positive and negative dependencies, strict lookup/publication/hydration validation, membership and revocation invalidation. | R1 | **Proposed**, depends ART-02 and ART-03. |
| **ART-06** | Existing-Observability correlation, measured actual vs estimated accounting, net-benefit evaluation, privacy/reason-code evidence. | R1 | **Proposed**, depends ART-03 through ART-05. Release requires measured positive net benefit. |
| **ART-07** | Cross-process singleflight, distribution leases, heartbeats, fencing, takeover and cancellation for shared production. | R4 | **Conditional**; not required for R1 or R2. Only after a named measured concurrency need and separate authorization. Its expiry/fencing semantics are not part of R1 GC pins or active-mapping uniqueness. |
| **ART-08** | Conditional evidence-backed semantic producers such as module facts/API contracts, with a generation contract, existing routing authority, and evidence validation. | R2 | **Conditional**, depends accepted R1, ART-01 through ART-05, explicit opt-in, and quality/net-benefit gates. Does not depend on ART-07 and must not assume shared in-flight semantic production. |
| **ART-09** | Granular fact/evidence hydration and validated projections for conditional semantic evidence. | R2 | **Conditional**, depends ART-05 and ART-08. A projection must have its own correctness policy; a prior citation proves presence, not truth. |
| **ART-10** | Feature-gated automatic Context lookup for proven intents, only with a supported verified hook, shadow evidence, and explicit activation. | R3 | **Conditional**, depends ART-06, ART-08, and ART-09 plus the verified host contract. Not R1; no global read interception. |
| **ART-11** | Management/Observability UI extension for owner inspection, refresh/invalidate/disable, quota, retention, health, purge. | R4 | **Conditional**, depends ART-06 and an accepted owner surface. Extends existing UI; no separate dashboard. |
| **ART-12** | Optional FTS/vector candidate search, provider prompt-cache accounting/optimization, and native acceleration where justified. | R4 | **Conditional**, depends ART-06 and measured need. Native acceleration goes through existing CG-09/CMP admission; no default native package or provider calls. |
| **ART-13** | Optional cost-aware precomputation, eviction, and advanced compute-graph features. | R4 | **Conditional**, depends ART-06 and the relevant ART-10–ART-12 evidence; explicit opt-in/budget and no background paid generation. |

**CG-05** is only the cost-plan release mapping for ART-01 through ART-06; this table owns their real scope. **CG-09** maps any acceleration to existing CMP admission; **CG-10** is cross-stage verification. None creates a duplicate Artifact package.

## Security and verification matrix

The following scenarios must run at unit, integration, fault-injection, and end-to-end levels as applicable. Deterministic fake providers are used for correctness; actual provider/Desktop runs require separate explicit authorization and are not claimed here.

| ID | Scenario | Required result |
| --- | --- | --- |
| **D01** | Second authorized conversation, unchanged source, same explicit deterministic contract. | Second explicitly requests and receives a validated hit; no redundant producer call. |
| **D02** | Restart or reopen the owner store. | Durable record and payload still validate; torn/uncommitted work is not visible. |
| **D03** | Bytes change while size and mtime remain equal. | Strict validation rejects the old hit. |
| **D04** | Dirty worktree, branch switch, separate worktree, untracked source. | Correct source identity; no unauthorized or cross-worktree reuse. |
| **D05** | Add/delete/rename a file, change ignore rules, or change directory membership. | Scope-sensitive records and negative claims invalidate; unrelated records remain reusable. |
| **D06** | Dynamic input not captured, unsupported parser, partial scan, unknown type/version. | No complete exact hit; coverage/reason is disclosed and ordinary work continues. |
| **D07** | Producer, schema, transform, policy, or model/prompt/effort changes. | Incompatible result is rebuilt/rejected; semantic change never silently hits. |
| **D08** | Unrelated source changes. | Unaffected records remain valid only after their own dependency closure validates. |
| **D09** | Same final action key yields different payloads or malformed schema. | Conflict is detected; loser is rejected/quarantined, active mapping is not last-writer-wins; no invalid content is served. |
| **D10** | A previously empty match scope gains a matching file. | Prior negative claim/membership result is no longer a valid hit. |
| **S01** | Another workspace, profile, or private conversation, including an old handle. | No payload or metadata disclosure; no existence oracle; no global fallback. |
| **S02** | Symlink escape/retarget, path traversal, case/Unicode ambiguity, file-directory swap. | Denied or invalidated without reading outside the authorized root; fallback is safe. |
| **S03** | Permission revoked before lookup, publication, or hydration/expansion. | Access denied immediately; affected records invalidated; GC/pin/Memory reference cannot grant access. |
| **S04** | Secret/excluded input, credential-like content, unsafe hash/path metadata. | Not stored or shared on uncertainty; no secrets in SQLite/CAS diagnostics or telemetry; owner-only access where applicable. |
| **S05** | Cached prompt injection, untrusted instruction text, oversized/malformed payload. | Treated as untrusted data; no instruction elevation or execution; invalid payload rejected. |
| **S06** | Independent review request with prior semantic artifacts available. | No inherited findings, verdicts, or private conversation material; reviewer still verifies current source. |
| **S07** | Explicit verbatim read, fresh/refresh request, feature off, or route/locality denial. | Original semantics preserved; no summary substitution or policy bypass. |
| **S08** | Retention/owner purge or expired Memory reference. | Active access fails safely; dangling references resolve as unavailable; unrelated stores are untouched. |
| **C01** | Eight compatible explicit producers race for one action key. | One active mapping is accepted; other publishers reuse/validate or report deterministic conflict; no duplicate active mapping. Compute duplication is allowed. |
| **C02** | Source changes during production, publication validation, or hydration. | Bounded retry, miss/stale, or safe fallback; no stale publication or hydration. |
| **C03** | Crash after temp write, after CAS placement before registry commit, after commit, or during reopen. | No partially visible active record; recoverable record validates; orphan remains eligible for grace-based GC; missing/corrupt blob is quarantined. |
| **C04** | Missing, truncated, or corrupted payload/evidence reference. | Integrity check fails; record/mapping quarantined; no partial/corrupt injection; ordinary fallback. |
| **C05** | Concurrent GC, active read/hydration, publication, and quota pressure. | No referenced or pinned bytes are deleted; unreferenced bytes are removed only after grace and safety checks; no unsafe quota behavior. |
| **C06** | Crashed reader/publication leaves a pin; old pin expires; no leases are used. | Expired pin allows safe cleanup without conferring publication leadership; active mapping/read remains protected while valid. |
| **C07** | Observability/Compute/host service absent; interrupted migration; unsupported storage primitive. | Ordinary authorized workflow remains available; unverified capability fails closed/safely, not with a false success. |
| **B01** | Hydration exceeds token/byte budget or payload limit. | Typed partial/too-large outcome and fallback; no silent truncation of mandatory evidence; no memory blowup. |
| **B02** | Actual generation usage, hydration estimate, fallback, and invalidation are measured. | Actual provider usage and estimated avoided work stay separate; no double count; net benefit may be negative/unknown and blocks release. |
| **B03** | Native backend absent or diverges from JS; TS-only fallback. | No claim of parity without tests; missing engine uses tested fallback or ordinary work. No native requirement in R1. |
| **B04** | Provider usage has inclusive cached/reasoning fields or unresolved overlaps. | Correct per-provider totals/relationships; no double addition; missing values remain unknown. |
| **B05** | Matched architecture/performance/progress/UI task cohort. | Quality, independent conclusions, and all added overhead are measured; no task/test/review weakening; positive measured net benefit required. |
| **B06** | Feature disabled or optional siblings off; telemetry loss; path safety failure. | Default behavior unchanged; no paid background calls or automatic policy; safe fallback and no raw payload telemetry. |

Additional verification requirements:

- Test crash points individually, reopen/migration interruption, concurrent readers/publications/GC, quota exhaustion, symlink races, policy revocation, and source changes before and after publication. Tests must inspect the active mapping and CAS, not only a happy-path API result.
- Test unit canonicalization against ambiguous types, ordered arrays, numeric encodings, Unicode/path normalization, and version changes; test the full lookup/publication/hydration path with current authority.
- Keep source tests, isolated package tests, installed SDK checks, synthetic Desktop fixtures, real provider runs, and live Desktop acceptance distinct. The [development checks](../development.md#choose-the-checks) apply to each implementation package; complex storage/security/concurrency work needs a fresh independent review.
- A high hit rate, positive estimated avoided tokens, or an unchanged test count is not sufficient. Acceptance requires output equivalence to fresh production, zero unauthorized/stale hits in adversarial fixtures, the positive measured net-benefit gate, and the other release criteria.

## Rollout and rollback

1. **R0 first.** Produce the evidence/ownership/storage decision and stop if it cannot name a safe owner or capability. R0 changes no schema, config, service, or default.
2. **R1 off by default.** Use deterministic fixtures and an explicit workspace-only opt-in. Start with explicit lookup on previously built synthetic records; then enable an explicit deterministic producer for one approved scope. No automatic Context lookup, automatic producer, crawler, or background generation.
3. **Measure before expansion.** Require the paired net-benefit and quality gates, current authorization/isolation tests, and owner approval before enabling a producer/scope. Re-measure after real source churn and invalidation. Recommendations never auto-enable anything.
4. **Disable safely.** On security, integrity, stale-hit, quality, quota, or cost regression, disable the feature or affected producer and return to the ordinary path. Invalidate/quarantine affected active mappings and preserve minimal authorized diagnostics. Do not delete unrelated plugin stores or the Observability ledger, and do not create automated Git operations. A revocation or required purge must still block access immediately.
5. **Schema rollback.** Back up through the established safe SQLite procedure, version migrations, and never let an older binary write an incompatible schema. A cache is reconstructible; an authorized purge may be safer than complicated rollback, but never remove another owner's data. Restore/disable without changing production routing, Memory, Context, or compression defaults.

No Artifact mode changes Context `observe`, Memory automatic writes off, Routing `v2-shadow`, or Host-owned compression. R1 rollback must leave ordinary work independent of Artifact and telemetry.

## Unresolved host and storage decisions

| Decision | Current position | Evidence required before implementation |
| --- | --- | --- |
| Actual Artifact host, module, plugin, and lifecycle owner | **Unresolved.** | R0 contract/ownership map and lead decision; no standalone service is assumed. |
| Registry/CAS ownership, path, filesystem, and storage service | **Unresolved.** | Named owner and single-writer boundary; permissions, backup/restore, retention, quota, GC, and safe atomic-publication primitives. No path or schema is chosen here. |
| Host authority/workspace/revocation contracts | **Unverified.** | Actual supported principal/profile/workspace/policy-epoch/permission checks and cross-worktree isolation evidence. |
| Explicit tool registration, result budgets, and optional future hook | **Unverified.** | Supported public host contract for tool actions and bounded results; no unsupported Context interception. |
| Source validation and source snapshot semantics | **Unverified.** | Supported filesystem/path APIs, symlink handling, membership enumeration, digesting, and concurrent-change detection. No atomic-wide-snapshot promise without evidence. |
| R1 producer set and baseline | **Unknown.** | R0 and CG-04 evidence for deterministic work, measured cost/time, and a named positive net-benefit candidate. |
| Storage publication/transaction primitives | **Unverified.** | Actual same-filesystem rename/no-clobber, flush/durability, locking/unique constraints, and crash behavior. |
| Telemetry/query fields without raw payloads | **Unverified.** | R0 compatibility check with the current trace/usage contract and access controls; Observability remains the accounting owner. |
| Conditional semantic producers, routing, automatic lookup, FTS/vector, native acceleration | **Not authorized or validated.** | Separate evidence, existing routing/Compute gates, explicit opt-in, quality/net-benefit review, and separate authorization. |
| Management UI, retention/purge, and Memory references | **Conditional/not designed as an R1 dependency.** | Named owner, existing UI extension, authorization/confirmation, and safe reference resolution. |
| Live Desktop or provider acceptance | **Not claimed for this plan.** | A separately authorized disposable-profile protocol. No live profile or provider call is part of this design. |

The design principle remains: reuse verified, authorized computation across conversations while preserving the independence, freshness, and purpose of each new analysis. A design document, a successful fixture, or an admitted work package does not supply evidence for a different one.
