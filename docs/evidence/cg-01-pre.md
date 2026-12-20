# CG-01-PRE usage-observation contract and admission handoff

**Status:** PRE contract and isolated fixture delivery independently accepted. **CG-01 production remains HOLD / NO-GO now.** This document proposes `cg-01-ledger-contract.v1`; it does not admit a production schema, migration, capture change, route, Provider integration, task aggregate, or default. A future bounded CG-01 is a **conditional GO only after every gate in [Admission decision](#admission-decision) closes**.

**Exact baseline:** detached `.worktrees/CG-01-PRE`, HEAD `86e8a123900064b6912313f85926f31ba2db1d95`, initially clean. This architecture child writes only this new evidence file. DeepSeek V4 Pro owns the later test-local mechanics; DeepSeek Flash may own only the disjoint JSON vectors named below. No commit is authorized by this handoff.

**Evidence boundary:** This builds on [CG-00 + ART-00](cg-art-00.md), the [cost-governance identities and token rules](../plugins/ai-cost-governance-development-plan.md#identities-and-accounting-semantics), and the [Phase 4 contract](../roadmap.md#cg-01-pre--ledger-contract-and-admission-gates), without repeating those audits. Current source confirms mutable span patches, six numeric usage fields, derived totals without versioned provider semantics, numeric costs, source/sequence deduplication, bounded lossy queues, independent retention, and schema v3 ([capture](../../dsh-observability/capture.js), [database](../../dsh-observability/database.js), [writer](../../dsh-observability/writer.js)). Those are current projections, not immutable billing facts.

No live profile/database, private billing/provider data, provider call, Desktop process, or Runtime Inspect was used. The worktree was subsequently fast-forwarded to integrated OBS-SCHEMA-01 commit `e928ec4bfb8884fa602c698e4c0f924b3fa05e18`. Candidate-v4/v5 refusal and preservation rehearsal, focused fixture tests, the Observability suite, isolated packaging and fresh independent review are complete at PRE scope; production gates G4–G8 remain open.

## Decision in one page

The minimal CG-01 subject is a **Host attempt usage observation**, not a charge. A v1 observation must have an explicit stable attempt reference. Provider-request-only subjects are deferred rather than guessed. Every provider-request, retry-predecessor, execution, and task relation is a required tagged union: `linked` with scoped identity and source evidence, or `unknown` with a reason. `null` is not a link state.

The source locator, not time/model/parent proximity, supplies idempotency. Exact replay is a no-op; changed bytes at the same source locator create an immutable source conflict and do not overwrite. A distinct source may correct an earlier observation only through an explicit `supersedes` source pointer. Equivalent distinct observations coalesce for a derived view but remain separate evidence. Different unlinked heads, correction forks/cycles, and unresolved correction targets do not select a value by recency.

Native values and derived values are separate. A versioned synthetic mapping snapshot records native field names and cache/reasoning overlap. Missing is `null`; zero is observed zero. Missing cost is `unknown`, never zero. Existing JavaScript numeric costs remain `legacy_numeric_nonexact`; no string formatting or migration promotes them to exact money.

Coverage uses an independent expected-source and expected-attempt manifest, so dropped, retained-out, invalid, conflicted, and deleted evidence cannot improve coverage by shrinking the denominator. The baseline below is now an **executed synthetic contract measurement**, not live capture completeness, billing coverage or a production threshold.

## Nine-requirement traceability

| Admission requirement | v1 contract resolution | Primary proof vectors |
| --- | --- | --- |
| 1. Usage observation identity | `observationId` from versioned immutable `SourceRef`; attempt identity from its durable event reference | `valid-unknown-links`, `identity-no-proximity` |
| 2. Stable source identity/idempotency | Profile/session/version/source/sequence plus immutable usage part; SHA-256 over canonical structure; receipt time excluded | `duplicate-exact`, `source-conflict`, `profile-isolation` |
| 3. Immutable observations/conflicts | Append-only observations and persisted source-conflict evidence; semantic/correction/total conflicts are rebuildable active signatures over those immutable inputs, not independent first-detection history | `source-conflict`, `late-unlinked-conflict`, `correction-fork-cycle` |
| 4. Explicit unknown request/retry/task links | Required tagged unions, also for execution; no proximity inference | `valid-unknown-links`, `identity-no-proximity`, `provider-request-scope` |
| 5. Versioned provider token semantics | Inline immutable mapping snapshot matched to an admitted registry version; native field names and overlap relations retained | `token-inclusive`, `token-exclusive`, `token-unknown-overlap`, `token-reported-total-conflict` |
| 6. Coverage/loss denominators | Independent expected sources/subjects; exact numerator/denominator pairs and declared loss reconciliation | `coverage-baseline`, `retention-owner-delete` |
| 7. Retention/ownership/deletion | Observability/profile ownership, separate explicit retention, whole-subject history pruning, owner profile purge | `retention-owner-delete`, `profile-isolation` |
| 8. Additive migration/rollback | Candidate empty v4 additions, no v3 backfill, backup/fault/parity requirements, disable-first rollback | `migration-candidate` plus integrated SQLite rehearsal |
| 9. Unsupported newer-schema protection | Reject newer DTOs without writes; integrated current v3 reader must refuse candidate v4/v5 before writes | `invalid-dtos`, `migration-candidate` plus OBS-SCHEMA-01 rehearsal |

## Normative v1 data contract

### Common types and canonicalization

All objects reject unknown properties. All strings are bounded UTF-8 without control characters; fixture identifiers match the existing bounded identifier style and contain no credentials, paths, prompts, arguments, or raw responses. Integers are non-negative safe integers unless stated otherwise. `sequence` is canonical decimal: `"0"` or a non-zero digit followed by digits, at most `9007199254740991`.

```text
EventRef = {
  profile: string, sessionId: string, sessionVersion: integer,
  source: "session", sequence: decimalString
}
SourceRef = EventRef & {
  part: { kind: "top" } | { kind: "stream", index: integer }
}
AttemptRef = EventRef
Evidence = {
  event: EventRef,
  kind: "self" | "explicit_field"
}
Unknown = {
  state: "unknown",
  reason: "not_observed" | "unsupported" | "ambiguous"
}
```

`part` identifies an immutable usage record inside the source event. A stream array index is a locator within that immutable event, never an attempt/retry identity. A later event or different array position is a different source. `Evidence.kind="self"` is valid only for the attempt when `attempt` equals `source` without `part`; all other populated relations require `explicit_field`, meaning the named synthetic adapter attests that the event carried that exact relation. The DTO does not establish that the current Host supplies such a field.

Canonical JSON recursively sorts object keys, preserves array order, and rejects `undefined`, non-finite numbers, unsafe integers, and non-JSON values. SHA-256 is lowercase hex:

```text
sourceKey     = "src_"  + sha256(canonicalJson(["cg-01-source.v1", source]))
attemptId     = "att_"  + sha256(canonicalJson(["cg-01-attempt.v1", attempt]))
observationId = "obs_"  + sha256(canonicalJson(["cg-01-observation.v1", source]))
payloadDigest =          sha256(canonicalJson(observation))
subjectKey    = attemptId
```

The IDs contain profile scope internally; every store key and query still includes profile explicitly. Writer random run IDs, process IDs, timestamps, model/route names, retry ordinals, session ancestry, and descriptor/recommendation IDs never enter these identities. `observedAtMs` and harness-only `receivedAtMs` are not identity. `receivedAtMs` is not in the DTO or payload digest, so a transport replay with a new receipt time remains an exact duplicate.

### `UsageObservation` DTO

```text
UsageObservation = {
  contract: "cg-01-usage-observation.v1",
  source: SourceRef,
  attempt: AttemptRef,
  attemptEvidence: Evidence,
  observedAtMs: integer,
  provider: string,
  model: string | null,
  route: string | null,
  mapping: TokenMapping,
  usage: {
    input: integer | null,
    output: integer | null,
    total: integer | null,
    cacheRead: integer | null,
    cacheWrite: integer | null,
    reasoning: integer | null
  },
  links: {
    providerRequest: Unknown | {
      state: "linked", ref: ProviderRequestRef, evidence: Evidence
    },
    retryPredecessor: Unknown | {
      state: "linked", ref: AttemptRef,
      relation: "host_retry", evidence: Evidence
    },
    execution: Unknown | {
      state: "linked", ref: { profile: string, executionId: string },
      evidence: Evidence
    },
    task: Unknown | {
      state: "linked", ref: { profile: string, taskId: string },
      evidence: Evidence
    }
  },
  supersedes: SourceRef | null
}

ProviderRequestRef = {
  profile: string,
  provider: string,
  accountScope: string,
  endpointScope: string,
  localRequestId: string,
  providerRequestId: string | null
}
```

Every referenced profile must equal `source.profile`. `provider` must equal `mapping.provider`. A linked retry predecessor cannot equal the observation's attempt. A provider request's scoped local identity is `(profile, provider, accountScope, endpointScope, localRequestId)`; `providerRequestId` is optional evidence, not a universal key. The same provider-supplied ID under different account/endpoint scopes therefore remains distinct. Provider-internal retry edges, provider-request-only usage subjects, parent/root task relations, and clearing a formerly linked relation without a correction are outside v1.

An attempt-only observation with all four secondary links `unknown/not_observed` is valid. An observation with no stable attempt is invalid (`missing_attempt`), not an unattributed usage fact. Future provider-request-only support needs a new contract version and alias/deduplication design; it must not silently reuse `attemptId`.

### Token mappings

The test registry admits exactly these **synthetic** mapping snapshots. They make no claim about OpenRouter, DeepSeek, Kimi, or another real provider. `mapping` must deep-equal the registry entry named by `mapping.version`; an unknown version or altered snapshot is rejected before ingestion.

```json
{
  "version": "fixture-inclusive.tokens.v1",
  "provider": "fixture-inclusive",
  "nativeFields": {
    "input": "inputTokens", "output": "outputTokens", "total": "totalTokens",
    "cacheRead": "cacheReadTokens", "cacheWrite": "cacheWriteTokens",
    "reasoning": "reasoningTokens"
  },
  "relations": {
    "cacheRead": "included_in_input",
    "cacheWrite": "disjoint_from_input",
    "reasoning": "included_in_output"
  },
  "total": { "kind": "sum", "dimensions": ["input", "output", "cacheWrite"] }
}
```

`fixture-exclusive.tokens.v1` has provider `fixture-exclusive`, relations `cacheRead=disjoint_from_input`, `cacheWrite=disjoint_from_input`, `reasoning=disjoint_from_output`, and total dimensions `['input','output','cacheRead','cacheWrite','reasoning']`. `fixture-unknown.tokens.v1` has provider `fixture-unknown`, all three relations `unknown`, and `{ "kind":"unsupported" }` total. The same six `nativeFields` above apply to all three.

Allowed relations are `included_in_input`, `disjoint_from_input`, `included_in_output`, `disjoint_from_output`, `unknown`, and `not_reported`, restricted to the dimension illustrated by the fixtures. A `sum` mapping lists unique dimensions and includes `input` and `output`; an included component may not also appear as an independent summand. Real provider mappings require later Model Provider ownership and versioned review. Model/route proximity cannot choose a mapping.

### Identity/nullability matrix

| Field | Required? | Null / unknown rule | Identity or aggregation role |
| --- | --- | --- | --- |
| `contract` | Yes, non-null | Any other value, including newer, rejects before writes | Contract gate, not subject identity |
| `source` | Yes, all members non-null | No omitted sequence/part | Sole observation/source identity |
| `attempt` / `attemptEvidence` | Yes | No inferred or unattributed attempt | Sole v1 usage subject |
| `observedAtMs` | Yes | Unknown time rejects; receipt time is separate harness metadata | Retention/window metadata only |
| `provider` | Yes | Must match mapping | Mapping scope, not join key |
| `model`, `route` | Yes as keys | `null` means not reported | Metadata only; never identity/link selection |
| `mapping` | Yes, complete snapshot | Unknown/altered version rejects; overlap may itself be `unknown` | Native meaning and derived-total provenance |
| Each usage dimension | Yes as key | `null` = absent/not usable; `0` = observed zero; malformed values reject | Per-dimension native coverage |
| Each secondary link | Yes | Use `Unknown`, never `null` or omitted | No inference from another link |
| `providerRequestId` | Yes in a linked request ref | `null` allowed; local scoped request identity still required | Not globally unique |
| `supersedes` | Yes | `null` = initial; non-null exact prior `SourceRef` | Correction graph only |
| Cost | Not in DTO | Derived view reports `unknown/not_observed` | Never zero-filled or summed |

## Deterministic ingestion and selection

The test-local reducer is a pure reference model. Production admission would require equivalent transactional semantics, not this in-memory implementation.

1. **Validate first.** Reject unknown contract versions/properties, invalid references, cross-profile evidence, malformed usage, unknown mappings, and invalid corrections before changing state. Return stable error codes; never coerce malformed input to `null`.
2. **Exact replay.** If `sourceKey` exists and `payloadDigest` matches, return `duplicate`; retain the first receipt and add no observation/conflict. Delivery and duplicate counters increase, subject/token totals do not.
3. **Same source, changed payload.** Return `source_conflict`; retain the original observation unchanged and append a conflict containing both digests and the incoming validated DTO. The incoming copy is not an accepted observation and cannot enter selection or sums. A later byte-identical replay of that conflicting copy deduplicates the conflict evidence rather than growing it.
4. **Distinct source.** Append the immutable DTO, first receipt metadata, and derived IDs. Equivalent observations may share a selected view but never share stored source provenance.
5. **Late correction.** `supersedes` names an exact source, not a time range or attempt broadly. The correction and target must have the same attempt/profile. Out-of-order targets remain `pending_correction_target` and suppress final selection for that attempt until resolved. A target known to belong to another attempt rejects; discovering this after out-of-order acceptance creates a correction conflict and no edge.
6. **Head selection.** Build explicit correction edges, detect cycles and forks, then consider only non-superseded heads. One semantic class selects a view; multiple different classes select `null` and append a semantic conflict. A deterministic smallest `observationId` may represent an equivalent class, but all equivalent source IDs remain attached and usage counts once.
7. **Conflict evidence classes.** Source conflicts are immutable first-detection records. Semantic, correction and total conflicts are active derived signatures recomputed from immutable accepted observations and persisted source-conflict evidence; they are not independent first-detection Ledger rows in this v1 reference model. A later correction can remove an active derived signature from the current view, but never rewrites or deletes an underlying observation or persisted source-conflict record. Conflict identity hashes the contract, kind, sorted involved observation/source IDs, **and their immutable payload digests**; repeated evaluation of the same incompatibility is idempotent, while a different conflicting payload at the same source gets a distinct conflict ID. Whether production audit requires first-detection persistence for derived signatures remains an explicit G5/G6 decision rather than an implemented claim.

The semantic class includes attempt, provider/model/route, mapping, six native values, and all link states/refs. It excludes source, observed/received times, evidence provenance, and `supersedes`. This permits genuinely equivalent evidence to coalesce without treating an unknown link as a linked one. Unknown is not a negative assertion; replacing a known link with unknown requires an explicit correction of the whole observation.

There is no “last event wins.” Out-of-order replay after all inputs produces the same selected view and active conflict signatures as ordered replay; immutable first-detection times/history are receipt metadata and are not part of that comparison. Pending correction targets do not prematurely create semantic conflicts. A late event with no `supersedes` is another observation, not automatically a correction. No conflict is averaged, summed, or repaired from timestamps.

### Observed versus derived usage

A selected view retains `native` exactly as observed and adds a separate total view:

- If native total is present, `reportedTotal` retains it. If the mapping's complete sum is available, `derivedCheck` is computed independently.
- If both exist and differ, append a `total` conflict; `effectiveTotal=null`, `totalStatus="conflict"`. Neither value overwrites the other and the total is excluded from known-total sums.
- If native total is absent and every mapping summand is known, `effectiveTotal` is the integer sum with `totalStatus="derived"`, mapping version, and input dimensions. It is never persisted back into native usage.
- If native total is absent and the mapping is unsupported or any summand is missing, `effectiveTotal=null`, `totalStatus="unknown"`. Unknown overlap never authorizes subtraction or addition.
- Other dimensions are never synthesized. In particular, known input does not imply known output/cache/reasoning/cost.

`selected`, `effectiveTotal`, coverage, and conflicts-as-current-state are derived projections. Native values, explicit links, correction pointers, and source evidence are observed/adapter-attested inputs. A provider mapping is a validated contract snapshot, not an observation that the provider billed a particular amount.

### Missing cost and legacy numeric values

CG-01 v1 has no cost DTO. Every subject view has `cost={status:"unknown",reason:"not_observed",amount:null,currency:null}` even when usage is complete. No price lookup, currency conversion, provider balance, or aggregate allocation is admitted.

The fixture-only `classifyLegacyNumeric` contract is:

| Legacy span value | Classification | Exact output |
| --- | --- | --- |
| No cost object / missing amount | `unknown` | `exact=false`, amount/currency `null` |
| Finite non-negative JS number with valid currency and source `provider` or `estimate`, including `0` | `legacy_numeric_nonexact` | `exact=false`, no promoted exact amount; original stays only in legacy read model |
| Numeric string, exponent string, or other unprovenanced lexeme | `legacy_unvalidated_nonexact` | `exact=false`; no automatic exact-decimal promotion |
| Invalid/negative number or invalid currency/source | `invalid_legacy_cost` | Excluded; never converted to zero |

CG-02 alone may admit a raw exact decimal/scaled-integer boundary. A rounded display value, balance, catalog price, aggregate invoice, or old numeric estimate never becomes confirmed per-attempt money here.

## Synthetic coverage contract and baseline

### Denominators and loss

A coverage input contains an independently authored `expectedSources: SourceRef[]`, `expectedAttempts: AttemptRef[]`, `expectedRetryAttempts: AttemptRef[]`, and `expectedTaskAttempts: AttemptRef[]`, plus keyed loss marks (`capture_dropped`, `queue_dropped`, `invalid`, `retention_deleted`, `owner_deleted`). Expected lists contain unique identities and are not calculated from persisted rows.

Report exact integer pairs, not rounded percentages:

| Metric | Numerator / fixed denominator |
| --- | --- |
| Source observation | Distinct expected sources accepted or source-conflicted / `expectedSources.length` |
| Attempt observation | Expected attempts with at least one accepted observation / `expectedAttempts.length` |
| Canonical selection | Expected attempts with one non-conflicted selected view / `expectedAttempts.length` |
| Native dimension | Selected expected attempts with native dimension known / selected expected attempts; also retain expected-attempt denominator |
| Effective total | Selected expected attempts with reported/derived non-conflict total / selected expected attempts |
| Request/execution/task link | Selected expected attempts with a linked value / corresponding declared expected-attempt denominator |
| Retry link | Selected expected retry attempts with explicit predecessor / `expectedRetryAttempts.length` |
| Cost | Known exact cost is always `0 / expectedAttempts.length` in v1; unknown count remains the full denominator |

A zero denominator yields `{numerator:0,denominator:0,ratio:null,status:"not_applicable"}`, never 100%. Sums include only known values and always accompany their counts. Conflicted/unselected/missing values contribute no zero. Retention and owner deletion do not remove manifest denominators; keyed marks distinguish expected removal from unexplained absence. Different loss reasons are not summed into a fabricated precise total when key reconciliation is unavailable.

For each harness batch also test conservation: `deliveryAttempts = inserted + exactDuplicates + sourceConflicts + invalid + declaredDropped`. This counts deliveries, not unique billing subjects. Crash loss without a keyed event remains an unknown gap, not a measured zero.

### Fixed baseline expectation

`coverage-baseline.json` defines six attempts `A`–`F`, eight expected unique sources, nine delivery attempts, and one queue drop. All use the inclusive mapping, model `fixture-model`, fixed timestamps, and explicit synthetic IDs. Numbers below are normative fixture content.

| Attempt | Source indices and usage `(input,output,total,cacheRead,cacheWrite,reasoning)` | Expected state |
| --- | --- | --- |
| A | 0: `(100,20,null,40,5,7)`, delivered twice; linked request and task | One inserted, one exact duplicate; selected |
| B | 1 initial `(105,21,null,41,5,7)`; 2 correction `(110,22,null,44,6,8)` explicitly supersedes 1; retry predecessor A | Correction selected once |
| C | 3 `(10,1,null,0,0,0)` and 4 `(11,1,null,0,0,0)`, distinct sources, no supersedes | Observed but unselected semantic conflict |
| D | 5 `(50,null,null,0,0,0)` | Selected partial; missing output/total |
| E | 6 expected `(70,7,null,0,0,0)`, delivery explicitly queue-dropped | Missing expected source/attempt |
| F | 7 `(null,null,42,null,null,null)` | Selected reported-total-only |

All unspecified links are `unknown/not_observed`. Expected retry attempts are `[B]`; expected task attempts are `[A,B]`; B's task is unknown. The manifest, not these expectations, is the denominator authority in the runner.

After all steps the exact baseline is:

- `deliveryAttempts=9`, `inserted=7`, `exactDuplicates=1`, `sourceConflicts=0`, `invalid=0`, `declaredDropped=1`; conservation is `9=7+1+0+0+1`.
- Sources `7/8`; observed attempts `5/6` (`A,B,C,D,F`); selected attempts `4/6` (`A,B,D,F`); one semantic-conflict attempt and one reconciled queue-missing attempt.
- Among four selected: native input `3/4`, output `2/4`, total `1/4`, cacheRead `3/4`, cacheWrite `3/4`, reasoning `3/4`; effective total `3/4`. Against all six expected attempts these are respectively `3/6`, `2/6`, `1/6`, `3/6`, `3/6`, `3/6`, and `3/6`. F's three null values remain unknown, not zero.
- Selected native sums: input `260`, output `42`, total `42`, cacheRead `84`, cacheWrite `11`, reasoning `15`. Effective totals are A `125`, B `138`, F `42`; known sum `305`, count `3`. D, C, and E are not zeroes in this sum.
- Provider request `1/6`; execution `0/6`; task `1/2`; retry `1/1`. Exact cost `0/6`, cost unknown `6`, with no monetary amount.

This is a fully reconciled **synthetic contract baseline**, not live capture completeness, billing coverage, a performance benchmark, or a threshold. It excludes crash windows, clock skew, real provider semantics, backup restore, production scale, and unkeyed loss. Later tests must record actual pass/fail counts and the integrated source identity before calling it measured.

## Ownership, retention, and deletion

Observability alone owns future Ledger DTO validation, schema/migration, writer integration, internal profile-scoped reads, retention, and deletion. Model Provider owns real provider mappings/exact source boundaries; Host owns execution/session truth; Routing owns recommendations only. No sibling writes Ledger tables or joins across profiles. There is no second event queue, background provider poll, raw content store, route/tool, UI, or task/root aggregate in CG-01 v1.

Future enablement must be default-off and require an explicit Ledger retention integer `1..3650` days; it must not silently inherit the 30-day Session/Trace setting. Session, Trace, and Ledger retention are independent. Ledger references are values without foreign keys to mutable spans, so pruning one projection cannot cascade into another.

The reference retention unit is an entire attempt history. Compute its anchor as the maximum `observedAtMs` in that attempt's accepted observations; prune only when `anchor < now - retentionDays*86400000`, retaining the equality boundary. Remove the attempt's observations and associated conflicts atomically so correction chains are not fragmented. A late old observation does not rewrite its observed time and may make the whole history immediately eligible. Retention deletion emits keyed loss evidence; it does not reset external coverage denominators.

Owner deletion is explicit, profile-scoped, and disables new Ledger ingestion/reads for that purge before atomically removing all Ledger observations/conflicts for the profile. It returns only counts/receipt metadata, leaves Session/Trace and other plugins unchanged unless separately authorized, and retains no source-ID tombstone. `owner_deleted` is reported separately from unexpected loss. Backup retention and propagation of owner deletion to backup expiry/destruction must be accepted before production enablement; an online purge is not a claim that old backups vanished.

## Candidate v3 → v4 and rollback requirements

This is a **candidate logical schema for fixture rehearsal**, not an approved production migration. Names/columns must be reviewed again after integrated OBS-SCHEMA-01 and before any future CG-01 implementation.

```text
ledger_usage_observations(
  profile, observation_id, source_key, attempt_id,
  payload_json, payload_sha256, observed_ms, first_received_ms,
  mapping_version, supersedes_observation_id,
  PRIMARY KEY(profile, observation_id), UNIQUE(profile, source_key)
)
ledger_conflicts(
  profile, conflict_id, kind, attempt_id,
  involved_json, incoming_payload_json, payload_sha256, detected_ms,
  PRIMARY KEY(profile, conflict_id)
)
indexes: (profile,attempt_id), (profile,observed_ms),
         (profile,supersedes_observation_id)
```

`payload_json` contains only the allowlisted DTO. `involved_json` is a sorted ID/digest list; source-conflict incoming payloads remain isolated from accepted observations. Mapping meaning is immutable inside each payload, so no mutable mapping row can reinterpret history. Selection/coverage are derived; no aggregate table is added. There is no FK to Session/Trace rows and no FK requiring correction targets to arrive first.

A future migration must:

1. Use the integrated schema guard before WAL changes, creation, migration, or writer startup. Require exactly supported v3 for upgrade, reject newer/malformed state, and keep v4 reopen idempotent.
2. Take a consistent SQLite backup, stop/pause the owner writer as required, and run additive table/index creation plus `PRAGMA user_version=4` in one immediate transaction. Never edit existing tables/rows or backfill spans into exact facts.
3. Leave all existing v3 Session/Trace rows and numeric projections unchanged. Verify row counts/canaries, existing query parity, foreign keys, integrity, indexes, and restart. On any failure roll back the transaction and leave the original database/backup recoverable.
4. Rehearse duplicate migration invocation, crash/fault before and after version commit, read-only/disk-full/locked behavior, and rejected startup with no active worker/timer. Test v1/v2 supported upgrades through their integrated path rather than assuming a direct fixture proves them.

**Rollback is disable-first, not down-versioning.** Disable Ledger ingestion/reads with the v4-aware binary; preserve prior evidence and existing projections. An older v3-only binary must refuse v4 before writes. Never set `user_version=3` on a live v4 file or let an older binary ignore additive tables. Disaster restoration is an explicit owner action using a coordinated consistent pre-migration backup on a fresh path, with the post-backup loss window reported; it is not an automatic rollback.

### Candidate migration fixture

`migration-candidate.json` supplies synthetic v3 canaries: one provider numeric cost `0.1`, one estimate numeric cost `0.01`, one missing cost, one zero numeric cost, a mutable model span with legacy six-field usage, source/sequence identity, a Trace event, and two profiles. It also supplies one valid candidate v4 observation, one source conflict, and v4/v5 declared-version cases. All values are `fixture-*`; no real profile/database is opened.

The V4 Pro helper must create disposable SQLite copies, checkpoint/close seed writers deliberately, and record schema version, table lists, existing and candidate row payloads/counts, integrity, and relevant sidecar state. Against **integrated current v3 OBS-SCHEMA-01**, candidate v4 and v5 must be refused before any unintended write; existing and Ledger canaries and declared versions remain intact, and no writer/worker/timer survives. A clean pre-migration v3 copy must still open under its supported reader, while legacy numeric classification remains non-exact. This fixture does not implement or prove a real v3→v4 migration and must be revalidated against the integrated OBS-SCHEMA-01 commit. That revalidation has **not occurred** in this architecture handoff.

## Exact test-local handoff

### Ownership and module contracts

DeepSeek V4 Pro may create only:

- `dsh-observability/test/helpers/cg-01-pre/contract.js`: canonicalization, IDs, DTO/mapping validation, immutable reducer, selection/conflicts, coverage, legacy classifier, retention/purge.
- `dsh-observability/test/helpers/cg-01-pre/vector-runner.js`: strict JSON vector loader and step runner.
- `dsh-observability/test/helpers/cg-01-pre/sqlite-fixtures.js`: disposable candidate v3/v4/v5 stores and integrated reader refusal probes; no production migration.
- `dsh-observability/test/cg-01-pre.test.js`: every named vector, order/restart determinism, integrated schema rehearsal, canary/redaction assertions, and actual count reporting.

Required exports are `CONTRACT`, `TOKEN_MAPPINGS`, `canonicalJson`, `sourceKeyOf`, `attemptIdOf`, `observationIdOf`, `validateObservation`, `createReducer`, `coverageReport`, `classifyLegacyNumeric`, and `runVector`. `createReducer()` exposes `ingest(dto,receivedAtMs)`, `prune(nowMs,retentionDays)`, `purgeProfile(profile)`, and `snapshot(profile)`. Helpers import only Node built-ins and test-local modules except the explicit integrated `openDatabase` refusal probe. They must not import Provider code or write production paths.

DeepSeek Flash may create only the JSON files below under `dsh-observability/test/fixtures/cg-01-pre/`. It must not edit helpers, the test file, this evidence, production files, or another vector. JSON contains no comments, hashes requiring manual maintenance, private data, or live provider names.

### Vector envelope

```text
Vector = {
  schema: "cg-01-vector.v1",
  name: exactNameFromTable,
  observations: UsageObservation[],
  invalidObservations: unknown[],
  steps: Array<
    { op:"ingest", observation:integer, receivedAtMs:integer } |
    { op:"ingestInvalid", invalidObservation:integer, receivedAtMs:integer } |
    { op:"drop", observation:integer, reason:"queue_dropped"|"capture_dropped" } |
    { op:"prune", nowMs:integer, retentionDays:integer } |
    { op:"purgeProfile", profile:string }
  >,
  manifest: null | {
    expectedSources: SourceRef[], expectedAttempts: AttemptRef[],
    expectedRetryAttempts: AttemptRef[], expectedTaskAttempts: AttemptRef[]
  },
  legacyCases: Array<{ id:string, value:unknown }>,
  expect: {
    counts: { inserted, exactDuplicates, sourceConflicts, invalid, declaredDropped },
    storedObservations: integer, storedConflicts: integer,
    selected: Array<{ attemptFrom:integer, sourceFrom:integer|null,
      native:object|null, effectiveTotal:integer|null, totalStatus:string }>,
    unselectedAttemptFrom: integer[],
    conflictKinds: string[], coverage:object|null,
    legacy:object|null, errors:string[]
  }
}
```

`observation` and `attemptFrom/sourceFrom` are zero-based indices into `observations`; `invalidObservation` indexes `invalidObservations`. They are fixture references only, never production identity. Valid vectors use `invalidObservations:[]`; `invalid-dtos` uses an empty valid `observations` array and one `ingestInvalid` step per rejected case. `sourceFrom=null` means no selected source. Fields not applicable to a vector use empty arrays, `null`, or zero as structurally required—this envelope rule does not relax DTO link/null rules. The runner validates the entire envelope, executes each legacy case through `classifyLegacyNumeric`, and rejects extra step types. Expected coverage uses exact numerator/denominator objects and sums, not floating tolerances.

`migration-candidate.json` instead uses this disjoint envelope; it is not a `cg-01-vector.v1` and is not accepted by `runVector`:

```text
MigrationVector = {
  schema: "cg-01-migration-vector.v1",
  name: "cg01.migration-candidate.v1",
  seedVersion: 3,
  declaredVersions: [3,4,5],
  v3Canaries: Array<{
    profile:string, sessionId:string, sessionVersion:integer,
    sequence:decimalString, usage:object|null, cost:object|null
  }>,
  traceCanaries: Array<{ profile:string, eventId:string, payload:object }>,
  candidateObservations: UsageObservation[],
  candidateSourceConflicts: UsageObservation[],
  expect: {
    refusedVersions:[4,5], preservedVersions:[4,5],
    reopenedVersions:[3], legacyClassifications:string[],
    activeWritersAfterDenial:0
  }
}
```

The SQLite helper owns translation of logical canaries into the actual integrated v3 table shapes and candidate v4 tables. It validates every MigrationVector property and must not infer a production migration from this fixture format.

### Named vectors and required assertions

| File / vector `name` | Exact scenario and principal expectation |
| --- | --- |
| `valid-unknown-links.json` / `cg01.valid-unknown-links.v1` | One self-attempt observation, all secondary links unknown; one inserted/selected, all native nullability preserved, cost unknown |
| `duplicate-exact.json` / `cg01.duplicate-exact.v1` | Deliver observation 0 twice with different receipt times; inserted 1, duplicate 1, no conflict or doubled tokens |
| `source-conflict.json` / `cg01.source-conflict.v1` | Same source, changed `usage.input`; original retained, incoming isolated, one source conflict, no selection of incoming |
| `late-equivalent.json` / `cg01.late-equivalent.v1` | Distinct sources/times, same semantic DTO; two stored sources, one selected value and one token contribution |
| `late-unlinked-conflict.json` / `cg01.late-unlinked-conflict.v1` | Same attempt, distinct sources, different output, no supersedes; selected null, semantic conflict, no recency winner |
| `late-correction-out-of-order.json` / `cg01.late-correction-out-of-order.v1` | Correction delivered before target; pending first, then target; corrected head selected, both immutable, permutations converge |
| `correction-fork-cycle.json` / `cg01.correction-fork-cycle.v1` | Separate attempts for two different corrections of one parent and a two-node cycle; both unselected with correction conflicts |
| `identity-no-proximity.json` / `cg01.identity-no-proximity.v1` | Two attempts share timestamp/model/parent session but not sequence; no retry/task/request inference and no merged totals |
| `provider-request-scope.json` / `cg01.provider-request-scope.v1` | Same provider request native ID in two account/endpoint scopes stays distinct; linked evidence required; missing scope is invalid |
| `token-inclusive.json` / `cg01.token-inclusive.v1` | `(100,20,null,40,5,7)` derives total `125`, excluding included cacheRead/reasoning from extra addition |
| `token-exclusive.json` / `cg01.token-exclusive.v1` | Same values under exclusive mapping derive `172`; native values unchanged |
| `token-unknown-overlap.json` / `cg01.token-unknown-overlap.v1` | Same values under unknown mapping produce unknown effective total and no arithmetic |
| `token-reported-total-conflict.json` / `cg01.token-reported-total-conflict.v1` | Reported total `999`, derived check `125`; both retained, effective total null, total conflict |
| `missing-vs-zero.json` / `cg01.missing-vs-zero.v1` | Separate zero and null input/output cases; per-field coverage differs and no zero-filled total |
| `legacy-numeric-nonexact.json` / `cg01.legacy-numeric-nonexact.v1` | Missing, zero, `0.1`, estimate, numeric string, negative, bad currency/source classifications exactly as specified |
| `coverage-baseline.json` / `cg01.coverage-baseline.v1` | A–F table above; assert every count, fraction, sum, link denominator, and conservation equation |
| `retention-owner-delete.json` / `cg01.retention-owner-delete.v1` | Whole-chain cutoff/equality boundary, late-old observation, owner purge of one profile only, deleted denominators retained |
| `invalid-dtos.json` / `cg01.invalid-dtos.v1` | Newer contract, extra property, malformed sequence/token, null link, unknown mapping, self/cross-profile/cross-attempt evidence errors; zero writes per rejection |
| `profile-isolation.json` / `cg01.profile-isolation.v1` | Same session/sequence in two profiles remains distinct; snapshots/purges/coverage never join profiles |
| `migration-candidate.json` / `cg01.migration-candidate.v1` | Synthetic v3/v4/v5 canaries above; integrated reader refusal, no exact legacy backfill, no persistent side effects |

Every vector also asserts that serialized accepted DTOs/conflict output contain no fixture canary marked `PRIVATE`, no credential/raw payload fields, and no real provider account value. `invalid-dtos` uses only the versioned `invalidObservations` / `ingestInvalid` path above; the valid observation schema is never relaxed to carry invalid input.

The focused test must additionally replay each vector with ingestion order permuted where semantics permit and compare selected views, active conflict signatures, and coverage, excluding receipt-order metadata and immutable first-detection history. A simulated restart rebuilds from immutable observations/conflict inputs and reaches the same selected/coverage view. These are test-local determinism checks, not production durability evidence.

## Bounded future implementation ownership

Only after separate CG-01 roadmap admission, the minimal production candidate remains:

| Owner/file | Bounded future responsibility |
| --- | --- |
| Observability `ledger.js` (new) | Pure v1 validation, canonical identity, immutable reducer policy; no Provider/network import |
| Observability `database.js` | Reviewed additive v4 persistence and profile-scoped internal reads on top of integrated OBS-SCHEMA-01 |
| Observability `capture.js` | Only allowlisted source/usage/identity fields with explicit evidence; preserve current Session/Trace accounting |
| Observability `index.js` / writer files if justified | Default-off switch, explicit retention, bounded existing-queue integration, purge/disposal; no new queue |
| Observability focused tests | Contract, migration/fault, restart, retention, authorization, parity, isolated package |

Excluded from that future CG-01: Provider production edits, exact money/provider snapshots/cost revisions, provider-request-only subjects, parent/root/task aggregation, public routes/tools/UI/`usage_summary` expansion, Artifact work, live polling, and automatic CG-02/CG-03 admission. Those require their own owners and gates. In particular, CG-02 owns raw exact-money boundaries and real billing snapshots; CG-03 owns validated execution/task graphs, root aggregation, windows, and late aggregate repair.

## Admission decision

**Now: NO-GO for production; continue only the admitted PRE fixtures/review. Future: CONDITIONAL GO for the narrow usage/identity substrate once all following gates pass. This recommendation does not change CG-01 HOLD.**

| Gate | Required evidence before future admission |
| --- | --- |
| G1 PRE mechanics | All named vectors pass; `verify.mjs observability`, isolated package as required, `plan`, and whitespace pass with actual counts and no live side effects |
| G2 Integrated schema prerequisite | Record integrated OBS-SCHEMA-01 commit; re-run candidate v4/v5 refusal before writes, resource cleanup, v3 preservation, and legacy non-exact checks against that exact tree |
| G3 Independent review | Fresh DeepSeek V4 Pro reviewer accepts contract, fixture fidelity, migration/rollback, privacy, and scope with no unresolved P0/P1 |
| G4 Real capture/mapping boundary | Named Host evidence for every populated relation; otherwise persist unknown. Model Provider approves each real token mapping version or overlap stays unknown. No timing/model/ancestry join |
| G5 Storage and owner policy | Final v4 columns/indexes/transactions, default-off configuration, explicit retention, backup/deletion expiry, owner purge, derived-conflict audit-history decision, and rollback accepted by Observability owner |
| G6 Migration and parity evidence | Disposable backup/fault/restart/reopen/newer-version/older-binary tests plus existing Session/Trace parity pass on integrated source; candidate fixtures alone are insufficient |
| G7 Coverage calibration | Keyed production-shaped synthetic baseline includes capture/queue/crash/retention denominators and accepted thresholds; unknown loss remains visible |
| G8 Explicit roadmap authorization | Lead admits only bounded CG-01 files/owners. CG-02 exact billing and CG-03 aggregation remain separate; any live Desktop/provider claim needs separate authorization/evidence |

A raw exact provider decimal boundary is not required to admit CG-01's usage-only substrate because v1 stores no money; it remains a hard gate for exact-confirmed billing in CG-02. Missing real provider-request/task links may remain unknown in CG-01 but block any claimed request-level billing or task/root attribution. No artifact/reuse conclusion is reopened here.

## Architecture checks and handoff state

| Check | Final PRE delivery result |
| --- | --- |
| Worktree/base/scope | Started at `86e8a123900064b6912313f85926f31ba2db1d95`; revalidated at integrated `e928ec4bfb8884fa602c698e4c0f924b3fa05e18`; only the evidence and named test-local helpers/tests/fixtures changed |
| Source/design review | Read ART-00, cost-governance design, Phase 4 contract, current capture/database/model-attempt/writer/index and focused tests |
| Live/profile/provider access | None |
| Focused fixture tests / Observability suite | 27/27 focused tests and 226/226 `verify.mjs observability` passed with zero skips; isolated package passed 225 tests with the one expected V10 cross-plugin lifecycle skip |
| Integrated OBS-SCHEMA-01 revalidation | v4/v5 refused before read-write initialization, declared versions and main-file bytes preserved, v3 reopened, legacy numeric values stayed non-exact; OBS writer/timer regressions passed. No production migration was implemented |
| `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs plan` | **PASS** after the lead added the incoming register entry: 29 documents, 1,008 links, 613 anchors, 33 scheduled packages and 18 acceptance IDs; 12 optional Harness checkout references unverified in this detached worktree |
| Document whitespace / final diff | `git diff --check` passed; all new untracked files were separately checked for trailing whitespace |
| Independent review | Fresh DeepSeek V4 Pro review **ACCEPT**, no P0/P1. Three P3 notes were resolved: direct v4/v5 version/byte assertions were added; derived non-source conflicts are explicitly active signatures rather than first-detection history; the stale synthetic temp directory was removed |

PRE rollback removes only this evidence and the later named test-local files. No production or persistent runtime state exists to roll back from this architecture work.
