# AI cost governance development plan

**Status:** Proposed design and development plan — not an implementation report, delivery evidence, or authorization.

**Date:** 17 December 2026

**Scope:** my-dsh-plugin and the supported DSH Host contracts

This plan reconciles cost governance with the [development roadmap](../roadmap.md), [component architecture](architecture.md), [Compute Engine proposal](compute-engine-proposal.md), [operations guide](operations.md), and [development and verification guide](../development.md). The roadmap owns active work and the [implementation register](implementation.md) owns delivery evidence. Nothing below changes those documents, production defaults, configuration, schemas, or plugin ownership by itself.

The execution direction is:

> existing acceptance and accounting correctness → Cost Ledger → Duplicate Work Diagnosis → Deterministic Artifact Reuse → optional Semantic Reuse and Optimization.

The first three stages improve what is recorded and understood. They do not authorize a new model, a router, a background job, or an automatic intervention. The deterministic reuse stage is a separate decision that depends on a measured duplicate-work finding and the [Artifact Reuse Engine plan](artifact-reuse-engine.md#artifact-releases). Semantic reuse, cost-aware routing, management UI, and acceleration remain conditional.

## Status and authority

The nine items in the current [next development batch](../roadmap.md#next-development-batch) remain the only active development batch. This plan preserves all nine, and the roadmap places **OBS-COST-01 immediately after OBS-MODEL-01** in the execution order described below. That placement is sequencing, not a technical dependency. The new work is proposed only; it becomes executable when the lead reconciles it into the roadmap with named owners, files, dependencies, and evidence gates.

| Label used here | Meaning |
| --- | --- |
| **Active** | In the current roadmap batch. These items are not reclassified by this document. |
| **Proposed** | Designed here and awaiting the shared reconciliation gate, roadmap scheduling, and explicit authorization. |
| **Conditional** | May be considered only after the named evidence, release gate, and separate authorization. It is not scheduled by this design. |
| **Blocked** | Cannot start until a named capability, decision, baseline, owner, or authorization is available. |
| **Delivered** | Recorded as delivered in the roadmap or implementation register. It is evidence to reuse, not a new task. |

**Delivered/current evidence acknowledged:** the existing session and trace projections, the delivered `usage_summary` work (OBS-USAGE-01), the current Routing `v2-shadow` behavior, read-only provider tools, and the CMP-00/CMP-00A profiling and remediation evidence. Live Desktop and provider acceptance remains tracked by the existing ACC items and is not claimed here.

**Active work preserved:** ACC-CORE-01, OBS-TOOL-01, OBS-MODEL-01, OBS-PREVENT-01, ACC-CONN-01, MEM-SCOPE-01, CTX-QUERY-01, CTX-PLAN-01, and OBS-COST-01. This plan does not mark any of them delivered or obsolete.

**Proposed/blocked work:** CG-01, CG-02, CG-03, and CG-04 are proposed but blocked on the shared CG-00/ART-00 reconciliation gate and an accepted accounting baseline. Any Artifact implementation is further blocked on the Cost R2 go/no-go decision and the [Artifact R0 gate](artifact-reuse-engine.md#shared-r0-reconciliation-checklist).

**Conditional work:** CG-06 through CG-10, semantic producers, automatic lookup, and all arithmetic or policy optimization remain conditional on measured benefit and explicit authorization.

## Current coverage and gaps

Coverage is partial in two different senses: native events and projections can be incomplete, and a displayed number can be a useful numeric projection rather than an exact persisted billing fact. Both must remain visible.

| Current surface | What the repository evidence establishes | Useful contribution | Ledger gap |
| --- | --- | --- | --- |
| [Session capture and model spans](../../dsh-observability/capture.js) with the [session database](../../dsh-observability/database.js) | Native events are projected into sessions, spans, events, and links. Model attempts, retry starts, responses, usage fields, and provider/estimated cost groups are recorded. The [capture guide](operations.md#capture-and-storage) documents bounded queues, retention, and possible loss. | Existing, owner-scoped, metadata-only observation of attempts and retries; token coverage and currency/source separation already exist. | A derived span projection is not an immutable accounting ledger. It has bounded delivery and retention, no guaranteed separation of Host attempt and provider request, no task/root attribution contract, no provider snapshot/revision model, and no exact monetary representation. |
| [Workflow Trace](operations.md#investigate-a-run) | Optional trace capture and the [trace contract](../trace-contract.md) correlate routing, model, tool, and memory spans. Session and trace capture have different lifecycles and limits. | Correlation and drill-down evidence for duplicate-work diagnosis. | Trace presence is not complete usage coverage; trace loss, independent retention, and missing links prevent treating it as the sole task-cost source. It must not become a second accounting database. |
| [Provider read-only tools](../../dsh-model-provider/README.md) | Native tools expose selected OpenRouter, DeepSeek, and Kimi account, catalog, pricing, balance, and usage data on explicit invocation. The [provider guide](../../dsh-model-provider/README.md) records provider-specific units such as DeepSeek decimal balance strings and Kimi USD milli-cents. | Useful verified integration boundaries and owner-initiated observations. | Tool output is not automatically a durable snapshot. There is no common scope, pagination, currency, timestamp, revision, and reconciliation contract across providers. Invocation availability does not mean scheduled or complete billing coverage. |
| [Routing cost-aware V2 shadow](operations.md#from-delegation-to-recommendation) | The shipped bundle remains `v2-shadow`. V2 can use operator pricing, token splits, an optional USD ceiling, and cost as a selection weight. Recommendations, dispatch, and linked execution remain distinct. | An existing advisory policy path with explicit eligibility and budget checks. | Its prices and token splits are pre-request estimates, not provider-confirmed billing. Auxiliary `decisionCost` is separate from model cost, and the current roadmap records a workflow-budget omission to close in OBS-COST-01. |
| [`usage_summary`](operations.md#usage-summary-tool) and the [usage aggregate](../../scripts/usage-aggregate.mjs) | The owner/profile-scoped tool returns retained counts and half-open-window aggregates. Token sums have per-field coverage counts. `usage.costs` groups numeric amounts by currency and source; it deliberately omits identifiers, model names, and payloads. | The existing sanitized read surface to extend, not replace. | It is a read-only aggregate over spans and trace events, not an attempt/task/revision ledger. It cannot supply an audit trail, root-task totals, provider snapshots, exact persisted money, or late-correction history. |
| [dsh-usage-advisor](../../.dsh/skills/dsh-usage-advisor/SKILL.md) | An on-demand, read-only skill that checks coverage, asks for owner-visible evidence, separates estimates and unknowns, and recommends next checks without changing policy. | The existing advice surface and report style. | It is not persistent accounting or a duplicate-work classifier. Its inputs and recommendations need the new evidence without turning advice into automatic action or duplicating Observability. |
| Observability overall | [Overview, Sessions, Traces, and owner diagnostics](operations.md#observability) already expose coverage, attempts, retry activity, costs, and trace navigation. | Reuse the existing UI and owner access checks. | No task-economics dashboard, separate artifact dashboard, or duplicate capture system is justified yet. Any later UI is an extension behind the evidence gates in CG-08. |
| Airtable cash records | [Airtable](architecture.md#component-boundaries) remains an optional connector with its current ownership. No cash import exists in this plan. | Possible later context for cash flow. | Provider top-ups, credits, and balance snapshots are not inference cost. Import is optional, later, read-only, and manually configured; it must not be part of R1. |
| [Compute Engine](compute-engine-proposal.md) | CMP-00 delivered a JavaScript/SQLite baseline; later native rows remain gated. The search work found SQLite/SQL and bounded-worker improvements before any native admission. | A baseline and existing admission process. | There is no native acceleration authority here. CG-09 is only the mapping to the existing CMP gates. |

Existing totals in `usage_summary`, the UI, and database projections are numeric read-only projections. They are not evidence that confirmed provider billing is persisted exactly. In particular, the [current capture/database path](../../dsh-observability/capture.js) accepts cost from JavaScript numbers and the aggregate code sums numbers. That is acceptable for an existing display estimate with a visible source, but it cannot back an exact billing ledger. Legacy numeric rows must not be relabelled as exact confirmed facts.

## Ownership and invariants

| Owner | Owns | Must not own |
| --- | --- | --- |
| **Observability** | The persistent usage, cost, snapshot, revision, and aggregation ledger; metadata-only capture; owner-scoped queries; the existing Overview, Sessions, Traces, and `usage_summary` surfaces. | Model selection, provider adapters, task scheduling, raw prompt/argument storage, or automatic control. |
| **Model Provider** | Provider integration: credential selection, supported read-only calls, native units, provider-specific field meaning, pagination, and contract fixtures. | The canonical persistent ledger, a second billing store, model routing, or background paid polling. |
| **Model Routing** | Selection policy, eligibility, capability and locality checks, shadow comparisons, and recommendation evidence. | Provider billing truth, the ledger, actual child execution, or a new router for cost reporting. |
| **Artifact owner (unresolved)** | Its future registry and payload storage, exact artifact identity, validation, and reuse decisions. | Usage/cost facts, provider credentials, routing policy, task acceptance, or another plugin's tables. |
| **Compute Engine** | Bounded deterministic computation only after an existing CMP gate admits it. | Access decisions, pricing, provider calls, or the ledger's authority. |
| **UI and `dsh-usage-advisor`** | Read-only views, evidence-linked advice, and explicit owner checks. | Automatic policy mutation, automatic budget enforcement, or a duplicate dashboard. |

The shared ownership rules remain the [architecture boundaries](architecture.md#component-boundaries): each plugin owns its schema and migration lifecycle, exchanges bounded values through public contracts, and does not share write transactions or read another plugin's private tables. A new service, shared database, event bus, or outbox is not introduced by this plan.

The following invariants are not tradeable against a cost target:

- Preserve Host authorization, `localOnly`, explicit model selection, disabled endpoints, strict/preferred routing, approval requirements, and verified scopes. A recommendation or cached value never supplies authority.
- Keep the Host session log authoritative. The ledger is a derived, metadata-only projection with source references and explicit uncertainty.
- Keep telemetry non-blocking for ordinary model and tool work. A bounded queue must expose drops, lag, or backpressure; it must not delay dispatch indefinitely or trigger a provider retry.
- Preserve missing values as `unknown` or `partial`. Never turn missing usage, a missing price, an unsupported capability, or a missing currency into zero.
- Keep provider-reported cost, local estimate, provider adjustment, balance/credit snapshot, and cash flow as distinct facts. Never add estimates and confirmed charges for the same subject, or sum different currencies.
- Keep Context read-only by default (`observe`), Memory automatic writes off, Routing `v2-shadow`, and independent review isolated. This plan changes none of these defaults.
- No automatic Git operation, background paid generation, provider polling service, policy change, or default change is authorized.

## Identities and accounting semantics

An ID identifies a thing that has its own lifecycle. These identities must not be collapsed into one `requestId`, session ID, timestamp, or model name:

| Identity | Meaning and boundary |
| --- | --- |
| **Source event identity** | The native source record used for idempotent ingestion: profile, origin/session or stream, version, sequence or equivalent immutable envelope fields. Where the source has no stable identifier, derive and version an idempotency key from immutable envelope fields. Time alone is not an identity. Replayed deliveries of the same event must not create a second fact. |
| **Attempt ID** | One model invocation attempt owned or admitted by the Host, from its start observation through a terminal or unsettled status. Streaming updates and the final usage belong to the same attempt. A new retry is a new attempt when the Host explicitly starts one. Generate the local ID before dispatch where the Host supports it; never regenerate it for a late update. |
| **Provider request ID** | One request sent to a provider endpoint under an attempt, with a local request identity and an optional provider-supplied request ID. More than one request can occur under one attempt, and an attempt can have no observable request. Preserve an unavailable provider ID as unknown. Provider IDs are unique only within the provider/account/endpoint scope that guarantees them. |
| **Retry identity** | An edge or link from a later attempt or request to its explicit predecessor, with the retry reason/source when observed. A Host retry, a provider-internal retry, a timeout recovery, and a later step completion are different relations. Time proximity alone never creates a retry link. A retry is not another cost fact for the same subject. |
| **Execution identity** | Verified execution evidence for what actually ran: the linked child or session record, applied endpoint/model/effort where reported, turn/step, and outcome. It is distinct from a Routing recommendation and a dispatch request. Reuse the existing [execution evidence](operations.md#execution-feedback-and-replay) contract; do not invent execution proof from a selection. |
| **Task identity** | A stable Host/runtime work item linked to an execution or attempt, with its parent and root relation when the runtime supplies trustworthy lineage. A conversation or session may contain several tasks, so a session ID is not automatically a task ID. Missing or ambiguous lineage stays unattributed. |
| **Cost identity and cost revision** | A cost identity names one billing obligation or component for a subject (for example one provider charge component for an attempt or provider request). Each accepted observation is a new immutable cost revision with its source, exact amount, currency, effective time, validation state, and supersedes link. A late correction changes the selected revision, not the attempt, request, or original observation. |

Do not merge records because two timestamps or two model names happen to match. If an explicit link is absent, retain the separate records and mark the relation unknown. Cross-profile joins are forbidden.

### Provider-specific token semantics

Usage is a set of observations with meaning, not six universally additive columns. Each normalized observation retains the provider-native field identity, units, allowlisted raw numeric values, **mapping version**, and an explicit relationship for each field. For example, a cached-read value may be included in total input, already separate, or unknown; reasoning may be included in output, separately billed, or not reported. `unknown` means it is not safe to include it in a total, not that it is zero.

- Keep `input`, `output`, `total`, cached read/write, and reasoning where the provider exposes them. Do not rename a provider's uncached input as total input, and do not add cached or reasoning tokens to a total unless the verified mapping says the dimensions are disjoint.
- A provider-reported total may coexist with component fields. If both are present, retain the reported total and do not replace it silently with a local sum. A locally computed total is marked estimated and requires complete, compatible relationships.
- Conflicting streaming and final usage is retained with the conflict and its source evidence, not averaged. Provider correction after a terminal result is a new observation; it must not overwrite the prior value.
- Coverage is counted per dimension and per subject. Known input does not imply known output, cost, or cache split. Cache-read hits are not automatically billable savings. Provider prompt caching is a separate pricing/caching effect and must not be counted as local Artifact savings.
- Provider-specific pricing uses the verified units and overlap semantics. A missing price, unsupported tier, split, or currency leaves cost unknown. The current operations guidance to use an omitted cache-write rate only by its documented fallback remains the pricing adapter's concern; the ledger records the applied price snapshot and estimate kind.

### Task and root aggregation

Aggregation is a query over accepted facts and validated links, not a rewrite of source rows. R1 uses at most one primary task attribution per cost-bearing subject. A root task may have many descendants, but a subject contributes its selected cost revision exactly once to that root. Multi-parent task graphs, cycles, ambiguous primary attribution, and unattributed attempts do not get silently duplicated or guessed; they remain unallocated or unknown until resolved.

Store instants in UTC and make display/report timezone explicit. Day windows are half-open `[start, end)` at the queried boundary. Each aggregate records its rule version, window, currencies/sources, revision watermark, coverage, and stale/incomplete state. A late revision recomputes or invalidates every affected window and root, including previously reported periods. Keep an as-of view possible without pretending the correction was observed earlier.

## Exact money, provider snapshots, and revisions

### Money at the earliest reliable boundary

Any amount that can become confirmed billing money must be captured as an exact decimal or scaled integer with an explicit currency and scale/provider unit. A canonical representation such as a signed decimal string in integer units plus an explicit scale can implement this; a JavaScript `number` or other binary floating-point value cannot. No exact ledger arithmetic or persistence may pass through binary floating point, even briefly, and a rounded display value is never promoted to exact input.

The earliest reliable boundary is the provider adapter or event boundary where the source value is still its original decimal token, integer minor/milli-cent value, or documented currency amount. Conversion to a JavaScript number before capture loses the exactness claim. A JSON transport that yields only an already-coerced number is insufficient for confirmed billing: record it as an estimate/unsupported source and label the precision gap rather than fabricating cents. Preserve an allowlisted raw field lexeme or exact integer where authorized, not a full provider response or credential.

Use provider-specific mappings with a version:

- DeepSeek balance data that is documented as decimal strings is retained as exact decimal per reported currency.
- Kimi billing amounts documented as USD milli-cents can be converted exactly using the recorded unit mapping (100,000 milli-cents = 1 USD), retaining the raw unit and mapping version.
- OpenRouter credit, usage, and pricing fields require a verified exact boundary before they can support confirmed cost. The public catalog price or a display total alone is not that evidence.
- Do not assume every currency has two decimal places. Currency code, provider unit, scale, and rounding rule belong to the observation and price snapshot.

Existing read-only numeric projections remain useful: `usage_summary.costs`, Overview cost groups, route estimator calculations, and the current numeric columns are display/analysis values with their existing source labels. They are not evidence of exact persisted provider billing, and they must not be relabelled as confirmed. Legacy numeric rows remain a labeled legacy/estimated precision class; do not backfill an exact amount from private provider data or invent a conversion.

### Cost kinds, precedence, and revisions

Keep these dimensions separate:

- **Provider-reported charge:** authoritative only for the validated provider/account scope, period/line, granularity, and currency. Prefer it over a local estimate for the same subject and one cost component. It does not authorize allocating a provider aggregate invoice to an individual attempt.
- **Local estimate:** versioned price snapshot × verified usage under a provider-specific rule. It remains an estimate even when exact decimals are used. Missing inputs stay unknown.
- **Provider adjustment:** a refund, credit, correction, fee, or tax line with its own source and subject/line. Signed values are allowed only where the source contract permits them. Do not net an adjustment into a different currency or silently into unrelated attempts.
- **Aggregate provider report:** usage or billing totals at org/account/key/day granularity, kept separate from per-attempt charges unless a provider line explicitly identifies the request. Reconciliation may show a residual; it is not an error or a reason to spread it across attempts.
- **Cash and balance:** top-ups, grants, credits, balances, expirations, and fees are not usage cost. A top-up is not inference expense. A balance snapshot is not a settlement.

A cost identity has immutable observations. A late provider statement, price correction, currency clarification, or adjustment creates another revision with validation and supersedes lineage. A ledger view chooses a validated canonical revision per cost identity/kind; it never adds all revisions together. Keep the old revision visible for audit. Corrections update the selected amount and trigger aggregate repair; they do not change the original attempt, request, or token observation.

For display, group by native currency and source/kind; never add currencies. If an optional consolidated view is later authorized, use a dated exchange-rate snapshot, retain native totals, show the conversion as derived and estimated, and never overwrite provider-native amounts. No exchange-rate service or provider call is part of this plan.

### Snapshots and their scope

An accepted provider snapshot is an immutable observation with, at minimum: snapshot ID; provider and adapter contract version; opaque account/credential-scope alias (never the secret); provider metric and granularity; native currency/unit/scale; exact value(s); reported period start/end (inclusive/exclusive as documented); observed and fetched times; report/line/page identity where supplied; pagination/completeness state; source digest; and supersedes/revision link. Account scope, timezone aligned to the provider contract, and completeness must be preserved: an incomplete page is not a complete month.

Provider balances, credits, usage reports, and prices are different snapshot kinds. Keep credits or grants separate from paid credit where the provider does. A price snapshot records provider/model/route and revision, unit (for example per million tokens), currency, cache/input/output dimensions and tiers, effective interval, source, and validity. A price change does not reprice prior cost entries. A missing or stale price yields unknown, not the nearest model-family price.

The Model Provider owns exact provider reads and mappings; Observability owns the accepted persistent snapshot/cost facts. Provider tool results are not automatically persisted snapshots. Any future persistence must pass through the public boundary and explicit owner policy; no background poller is assumed. Pagination is idempotent, bounded, and does not mutate provider data.

### Optional cash import

The Airtable cash records are optional later context. If ever authorized, import is read-only, manually configured, and idempotent by external record ID, with corrections as revisions and ambiguous matches sent for review rather than fuzzy mutation. It must not block R1, write to Airtable, add a new connector, or convert a top-up into inference cost. A cash-to-credit reconciliation only works for comparable account scope, currency, and timestamps; otherwise report a residual or that reconciliation is unavailable.

## Minimal cost R1 ledger extension

Cost R1 extends the existing Observability-owned projection and writer instead of creating a second event system:

1. **Use the existing source boundary.** Consume the Host events, session spans, workflow trace, and validated provider reads already available; add versioned allowlisted fields/records only where a current gap requires them. Do not re-instrument model execution, copy the Host transcript, or create a second event queue.
2. **Add durable accounting facts owned by Observability.** Store accepted usage observations, exact cost revisions, provider/price snapshots, validated execution/task links, and aggregate state in additive, versioned tables using the existing migration and owner checks. The original span and trace read models remain available; the ledger is their accounting companion, not a replacement for the Host log.
3. **Deduplicate and correct explicitly.** Each fact refers to source evidence and has an idempotency key. Replays, retries, and final stream usage do not duplicate a charge. Later usage/cost observations append revisions or correction facts. A selected-cost view and aggregate rebuilding are explicit; never overwrite history.
4. **Keep the write path bounded and optional.** Use the existing writer/queue discipline or an equivalent bounded implementation within Observability. If the queue drops or lags, record the gap/counter and keep ordinary work available. Do not block model dispatch on accounting. Provider reads remain explicit; no background polling is required for R1.
5. **Expose only public, bounded reads.** Add owner diagnostics and a public aggregate/service contract for other plugins; they must not query Observability's tables directly. Preserve the no-raw-data contract of `usage_summary`. Extend existing UI and advisor inputs only after their identities and coverage are sound.
6. **Separate retention.** Session/trace retention does not automatically define billing-fact retention. Decide and document retention, backups, owner deletion, and reconciliation access before recording durable provider snapshots. Recorded cost facts needed for audit must not disappear because a 30-day trace window expired; a deletion policy still must be honored.

### Minimal logical records

| Record | Required content | Rules |
| --- | --- | --- |
| **Usage observation** | Subject IDs (attempt or provider request), provider/model/route revision where applicable, mapping version, native allowlisted usage values, normalized relationships, coverage, source event ID, observation time, conflict/correction state. | Idempotent; immutable observations. Missing/partial dimensions stay `null`/unknown. Streaming final usage updates one attempt, not multiple charges. |
| **Cost revision** | Cost identity, subject/line, kind (`provider_reported`, `estimate`, adjustment, or other fixed enum), exact money, currency/unit/scale, source snapshot or price snapshot, effective/observed times, validation state, revision and supersedes link. | Exact money only; never summed across kinds or revisions. Provider charge takes precedence for the same subject/component; aggregate charges stay at their granularity. |
| **Provider/price snapshot** | Snapshot ID, provider and adapter contract version, opaque scope, snapshot kind, native units, exact values, period/timezone, fetch time, pagination/completeness, source digest, revision/supersedes. | Immutable; incomplete is not complete; late correction is a new revision; price snapshots are dated. |
| **Execution link** | Recommendation/dispatch evidence reference, verified execution identity, linked attempt/request IDs when observed, source and evidence status. | Never infer execution from a recommendation. Missing links remain unknown and are not counted as proof. |
| **Task link** | Subject/execution, primary task, parent/root relation, authority/source, validity. | One primary attribution per subject in R1. Unknown attribution remains visible. Never double count a root total for fan-out. |
| **Aggregate state** | Window/timezone, rule version, currency/source grouping, revision watermark, coverage, stale/incomplete flags, recompute reason. | Late revisions repair affected aggregates; a closed window is not frozen truth. |

This is a logical contract, not an approved schema. CG-01 through CG-03 must turn only the needed parts into versioned migrations after CG-00/ART-00 inspects the actual writer, indexes, retention, and migration path. Existing session/trace capture stays independent where its contract differs.

## Cost R2 duplicate diagnosis and Artifact decision

CG-04 adds evidence-based diagnosis over the existing usage, attempt, trace, and (when available) bounded source/tool metadata. It does not infer duplicates from raw prompts, private provider logs, or time proximity. If the existing events do not identify a source or operation safely, diagnosis reports unknown rather than adding a new transcript or event system. Any small allowlisted field needed through the existing trace/tool contract must be versioned and reviewed.

| Candidate signal | Evidence required | Not automatically waste |
| --- | --- | --- |
| Repeated unchanged source read | Same authorized scope, source identity/content digest, relevant range, and declared intent; a comparable timestamp window; evidence that the earlier result was valid then. | A fresh verification read after a change, a different requested range, or an explicit verbatim read. |
| Repeated deterministic transform | Same inputs, operation/parameters, producer version, and output contract; the operation is deterministic or its result is independently validated. | Necessary recomputation after a missing/corrupt artifact, an explicit refresh, or an independent check. |
| Repeated model-visible context | Same scoped source/segment fingerprints under a declared comparison; ordinary instruction repetition and provider prefix caching are separated. | Normal multi-turn context, mandatory instructions, provider cache hits, or cached usage that does not establish a billable saving. |
| Retry loop | Explicit retry/error linkage, equivalent normalized operation, and enough identifying context; transient vs permanent causes classified. | Legitimate bounded retry, a changed request, an independent child, or a required review/verification. |
| Agent overlap | Stable work IDs, task/child lineage, source/scope manifests, and assigned responsibilities. | Required independent review, required tests, distinct children with separate evidence, or planned parallel work. |
| Over-capable routing | Matched task requirements, explicit model choices, eligibility/locality constraints, verified quality, and actual execution evidence. | An explicit user choice, a capability/quality need, or an estimate without measured quality. |

Rules and confidence are versioned. Deduplicate overlapping candidate classifications so one repeated token is not counted as waste in several categories. Report gross observed cost/tokens, estimated counterfactual avoidance, added work, and net result separately. A high cache-hit rate, a low model price, or a repeated call is not proof of avoidable work or task-quality preservation.

### The Artifact go/no-go decision

The CG-04 report is an input to one explicit decision by the lead with the future Artifact owner. A **go** to the deterministic MVP requires all of the following:

1. Measured repeated deterministic work exists at a defined scope, with traceable evidence and a labeled baseline. The candidate is not primarily normal context, a required test/review, or an unknown source operation.
2. The shared R0 reconciliation shows the required Host contracts, workspace identity, authorization, safe source validation, storage owner/boundary, and failure fallback are feasible without weakening existing rules.
3. A matched evaluation shows a positive **net** benefit after production, validation, hydration, expansion, invalidation, fallback, and task-specific work. Measured usage and estimated counterfactual savings stay separate; negative or unknown benefit is not a go. The [Artifact net-benefit contract](artifact-reuse-engine.md#net-reuse-benefit) applies.
4. The decision names the approval scope, owner, file set, evidence, and rollback. A go is not authorization for semantic reuse, automatic Context lookup, UI, native code, or all future packages.

Otherwise record **no-go** or **re-scope** and leave the Artifact work blocked. Cost R2 does not require a new Artifact package to evaluate this decision. If no-go, retain the accounting and diagnosis value and do not implement the cache.

## Cost R3 deterministic reuse mapping

CG-05 is only the release mapping for [ART-01 through ART-06](artifact-reuse-engine.md#work-packages-and-status) in the Artifact R1 deterministic MVP. It is not another work package, registry, or implementation of its own. After a go decision, Artifact R1 provides explicit-tool, deterministic, default-off reuse with strict authorization and source validation, publication concurrency and unique active mapping, crash recovery, GC/pin safety, bounded hydration, and safe fallback. Advanced cross-process singleflight, leases, and fencing are not R1 requirements and remain conditional on a later R4 requirement.

Observability remains the accounting owner: Artifact emits bounded, metadata-only outcome facts if authorized and does not write the ledger or sum its own savings. Actual provider usage and estimated hydration/avoidance are different values. No automatic Context lookup, Memory promotion, semantic producer, or provider call is authorized by this stage.

## Conditional optimization

- **Semantic reuse (Artifact R2, ART-08 and ART-09):** conditional on the Artifact gate, explicit opt-in per workspace and producer, evidence-backed typed payloads, a versioned generation contract, existing routing authorization if any generation is authorized, quality and net-benefit evidence, and independent-review isolation. It is not an automatic Context feature. Do not coalesce concurrent semantic generation with advanced leases/fencing unless that later work is separately admitted. No final answer, review verdict, chain-of-thought, or hidden reasoning is reused as authority.
- **Cost-aware routing shadow (CG-07):** extend the existing shadow evaluation and V2 scorer rather than creating a router. Preserve strict/preferred selection, authorization, locality, disabled endpoints, capability requirements, current weights, and the shipped `v2-shadow` default. Use versioned price/usage evidence with uncertainty; an estimate is not a provider charge. Compare paired recommendations, dispatch, verified execution, quality, latency, and cost before any active change. Active routing or weight changes need separate evidence and explicit authorization.
- **UI, advisor, and alerts (CG-08):** extend the existing [Observability UI](operations.md#observability), `usage_summary`, and [dsh-usage-advisor](../../.dsh/skills/dsh-usage-advisor/SKILL.md). Do not create a second dashboard, skill, or trace store. Show time window, scope, coverage, missing/stale data, native currency, confirmed vs estimated vs unknown, and source links without raw payloads. Any alerts are optional, local, disabled by default, deduplicated, and informational; no automatic cancellation, hard cap, or budget enforcement. Cash-flow and inference-cost views remain separate.
- **Compute acceleration (CG-09):** map any aggregation, hashing, or parsing candidate to the existing [CMP admission gates](compute-engine-proposal.md#gated-work-packages). It must start from the JavaScript/SQLite baseline, name a measured residual bottleneck, pass the compatibility/contract/fallback and parity gates, and receive explicit authorization. This plan authorizes no Rust, native package, new deployed service, daemon, Go plane, new database, or performance-default change. Native code receives no authorization or pricing authority.
- **Cross-stage verification (CG-10):** a release/verification gate, not an implementation package. It checks the accounting, privacy, authorization, rollback, documentation, quality, and any enabled optimization evidence across the stages actually authorized. It does not authorize later packages.
- **Airtable cash import:** optional and later, as described above; not a prerequisite for any stage here.

## Work packages

The CG IDs are design labels to reconcile, not already scheduled work. The shared reconciliation is one package with two originating names. CG-05, CG-09, and CG-10 are mappings/gates, not duplicate implementations.

| Package | Single scope | Status | Dependency and non-duplication |
| --- | --- | --- | --- |
| **CG-00 + ART-00** | One evidence-based reconciliation: current contracts, actual Artifact host/module/storage ownership and boundaries, capability matrix, accounting baseline, duplicate-work baseline, and go/no-go inputs. | **Proposed**, blocked until lead schedules it after the current accounting baseline. | No code. Replaces two separate inventories with one. Required before CG-01 or any Artifact implementation. |
| **CG-01** | Minimal R1 usage-fact, attempt/provider-request/retry/execution/task identity and idempotent ledger extension in Observability. | **Proposed**, blocked on CG-00/ART-00. | Hard dependency: CG-00/ART-00. Entry gate: current accounting correctness accepted, including OBS-COST-01. No second event system. |
| **CG-02** | Provider snapshot integration, exact-money boundary, price/cost revisions, provider/account/currency scope, validation, native-currency reporting. | **Proposed**, blocked on CG-00/ART-00 and the CG-01 subject contract. | Hard dependency: CG-01. Model Provider owns provider integration; Observability owns persistent facts. |
| **CG-03** | Validated task/root aggregation, execution/task links, day/window aggregation, watermarking, and late-correction rebuild. | **Proposed**, blocked on CG-00/ART-00 and the CG-01 subject contract. | Hard dependency: CG-01. May run alongside CG-02 only with disjoint file ownership. |
| **CG-04** | Duplicate-work evidence and the CG-04 report that feeds one Artifact go/no-go decision. | **Proposed**, blocked on the ledger and Artifact feasibility evidence. | Hard dependencies: CG-01 and CG-03. CG-02 cost evidence is used where available; unknown cost is not zero. No Artifact implementation. |
| **CG-05** | Release acceptance mapping for Artifact R1 ART-01–ART-06. | **Conditional** release map; no separate implementation package. | Entry: shared gate, CG-04 go decision, and Artifact gates. The implementation work is ART-01–ART-06, not duplicated here. |
| **CG-06** | Conditional evidence/release gate for evidence-backed semantic reuse in Context/cache scenarios. | **Conditional**, not authorized. | Reuses Artifact R2 (ART-08/09) and existing Context rules. No second registry, context store, or model path. |
| **CG-07** | Cost-aware routing shadow evaluation extension. | **Conditional**, not authorized. | Depends on CG-02/CG-03 evidence and existing Routing/Shadow contracts. No new router and no active policy change. |
| **CG-08** | Extension of existing Observability UI, `usage_summary`, `dsh-usage-advisor`, and optional informational alerts. | **Conditional**, not authorized. | Depends on CG-02/CG-03/CG-04 evidence. No duplicate dashboard, skill, event system, or enforcement. |
| **CG-09** | Mapping of any acceleration candidate to existing CMP admission. | **Conditional**, not authorized. | Uses the [Compute proposal](compute-engine-proposal.md#gated-work-packages); no new Rust/service/native row. |
| **CG-10** | Cross-stage release verification. | **Conditional** verification gate. | Checks only stages actually authorized; no new implementation scope. |

## Execution order and hard dependencies

This is the reconciled order for the nine active items and the proposed order for later packages. It does not make a proposed package active.

1. **ACC-CORE-01** — core read-only acceptance.
2. **OBS-TOOL-01** — preserve tool failure reasons.
3. **OBS-MODEL-01** — correlate synchronized model failures.
4. **OBS-COST-01** — close workflow decision-cost coverage, immediately after OBS-MODEL-01 by execution order rather than technical dependency.
5. **OBS-PREVENT-01** — validate caller recovery guidance.
6. **ACC-CONN-01** — connector acceptance.
7. **MEM-SCOPE-01** — preserve pin and scope continuity.
8. **CTX-QUERY-01** — reuse native session query.
9. **CTX-PLAN-01** — keep one read-only planner.
10. **CG-00 + ART-00** — the single shared reconciliation.
11. **CG-01** — minimal R1 ledger extension.
12. **CG-02 and CG-03** — provider/exact-money/cost revisions and task/root aggregation; both follow CG-01 and may run in parallel only with disjoint ownership.
13. **CG-04** — duplicate-work diagnosis and the Artifact go/no-go decision.
14. **CG-05 → ART-01 through ART-06** — only after a go decision; CG-05 is the release mapping, while the Artifact plan owns the work.
15. **Conditional tail** — CG-06 through CG-10, Artifact R2–R4, and Airtable import only when their named gates and authorization are satisfied.

### Hard dependencies are narrower than order

| Work | Hard technical dependencies | Order distinction |
| --- | --- | --- |
| ACC-CORE-01 | none | Order is a selection choice. |
| OBS-TOOL-01 | none | Order is a selection choice. |
| OBS-MODEL-01 | OBS-TOOL-01 because both touch capture and aggregation. | Same as the roadmap. |
| OBS-COST-01 | none | Placed directly after OBS-MODEL-01 by this plan; it is not technically dependent on it. |
| OBS-PREVENT-01 | OBS-TOOL-01. | Placed after OBS-COST-01 only by this sequence. |
| ACC-CONN-01 | none | Independent acceptance work. |
| MEM-SCOPE-01 | MEM-DISCOVERY-01, delivered. | Does not depend on the intervening items. |
| CTX-QUERY-01 | none. | Independent read-path migration. |
| CTX-PLAN-01 | CTX-QUERY-01 because both touch the Context entry point. | Same as the roadmap. |
| CG-00 + ART-00 | none technically. | Entry gate after the current accounting/correctness work; explicit lead scheduling still required. |
| CG-01 | CG-00 + ART-00. | Current accounting batch accepted is an entry gate, not a new technical dependency of the ledger code. |
| CG-02 | CG-01. | Can follow the subject contract while CG-03 runs separately. |
| CG-03 | CG-01. | Can follow the subject contract independently of CG-02. |
| CG-04 | CG-01, CG-03. | CG-02 evidence improves cost coverage but is not a hard prerequisite; unknown stays unknown. |
| CG-05 → ART-01–06 | Shared gate, CG-04 go decision, and Artifact R0/R1 gates. | Release mapping only; no duplicate package. |
| Conditional CG-06–CG-10 | Each item's named evidence and the existing plugin/Compute gates. | No conditional item is activated by this plan. |

## Acceptance and evaluation

All numeric thresholds below are proposed starting points to calibrate during the shared gate. They are not achieved results, a claim about live Desktop/provider acceptance, or a reason to weaken verification. Source tests, installed SDK checks, isolated packages, synthetic providers, Desktop observations, and provider billing checks remain distinct evidence.

| Area | Proposed acceptance evidence |
| --- | --- |
| Existing accounting correctness | OBS-COST-01 fixtures prove routing `decisionCost` is counted exactly once in workflow/agent totals unless already represented by a model span, no double count, known-USD signals correct, excluded duplicates explicit, and unknown/non-USD values remain unknown/unconverted. Existing tests and ACC items remain in force. |
| Ledger ingestion | Deterministic stream, retry, failure, cancellation, duplicate/out-of-order delivery, restart, missing usage, and late update fixtures. Replays and final streaming usage create no duplicate charge. Controlled-attempt coverage is reported against a denominator and the shared-gate baseline; an initial near-complete target is proposed only for discussion. |
| Billing correctness | 100% exact expected values in deterministic decimal fixtures; round-trip decimal strings/scaled integers without binary-float conversion; amount/scale/currency preserved; no confirmed charge plus estimate for the same component; legacy numeric values are not promoted to exact. |
| Token semantics | Provider-specific fixtures cover inclusive/exclusive cached read/write and reasoning, totals, conflicts, partial coverage, and multi-currency pricing. No unsupported subtraction/addition, zero-fill, or currency sum. |
| Task/root and correction | Child/root fan-out counts each subject once, ambiguous attribution stays unknown, timezone boundaries are half-open, and late revisions repair every affected window/root with an as-of record. |
| Provider snapshots | Pagination, scope, period, native units, exact conversion, incomplete pages, repeated fetch, correction revision, and stale/price-change cases. No automatic provider poll or live credential use in the default suite. |
| Duplicate diagnosis | A manually labeled synthetic corpus distinguishes required verification/review and normal context from avoidable repetition; report precision, recall, coverage, confidence, and false positives separately. A proposed initial precision target of at least 90% is calibrated at the gate, not assumed. |
| Artifact decision | A CG-04 report and a matched net-benefit evaluation must support positively measured deterministic reuse before release. Include production, validation, hydration, expansion, invalidation, fallback, and task-specific work; negative/unknown outcomes block the claimed benefit. |
| Privacy and authorization | No secrets, prompts, arguments, tool payloads, paths, or raw provider responses in default telemetry. Owner/profile denial, revoked access, cross-workspace isolation, and independent-review isolation are tested. Optional telemetry failure never blocks ordinary work. |
| Resilience and performance | Bounded queue loss/corruption is visible; restart and migration checks pass. Instrumentation overhead and report latency are benchmarked against the shared baseline on documented hardware; proposed starting limits must be calibrated and are not promises. |
| Quality | No failure of mandatory validation, security, authorization, or independent review; no agreed task-level regression. Cost savings never justify skipped tests, reviews, or evidence. |

### Evaluation protocol

1. Use synthetic fixtures and disposable databases or sessions for correctness and concurrency. Use deterministic fake providers for usage/billing contracts. Do not open live profiles, inspect private provider data, or call a provider as part of this plan.
2. Establish the shared baseline before setting thresholds: existing accounting correctness, capture coverage, provider tool capabilities, task identity availability, report queries, and observed overhead. Record hardware, scope, time window, and coverage.
3. For token/cost evaluations, use paired comparable tasks with the same authorized source snapshot, task contract, model/pricing configuration where possible, and consistent warm/cold state. Counterbalance order, include failed attempts and all added overhead, and report distributions and missing coverage rather than only averages or uncontrolled monthly totals.
4. Separate actual measured provider/local usage from a counterfactual baseline estimate. Do not infer causality from unrelated historical totals, and do not claim a token reduction is a bill reduction. A proposed 20-task paired corpus is a starting suggestion, not a quota; a smaller sample must be labeled preliminary.
5. Recheck any accepted conclusion on authorized production-shaped fixtures; record source, isolated-package, SDK, and Desktop/provider evidence separately. Live provider or Desktop acceptance requires separate explicit authorization and remains pending unless actually performed.

## Rollback

- The ledger extension is additive and versioned. Back up the SQLite database through the established safe mechanism before migration. Keep the previous read models and host log. An older binary must not write a newer schema; use version checks or restore a consistent backup.
- Disable the new ingestion/read feature without deleting the Host log, unrelated Memory/Routing/Context data, or prior billing evidence. Ordinary work must continue when Observability, the ledger, a provider snapshot, or optional Artifact support is absent or failing.
- On a bad cost revision, stop selecting it, quarantine it with its source, and return to an explicit unknown/unverified view or a prior validated revision for the same cost identity. Never publish a summed estimate plus confirmed charge or silently replace history.
- Do not reprice old spans or payloads when prices or policies change. New price/policy mappings apply to new observations; corrections are new revisions.
- For Artifact, disable the feature or affected producer first and fall back to the ordinary authorized workflow. Invalidate active mappings, quarantine corruption, and retain only the minimal authorized diagnostics needed to investigate. Independent review and evidence obligations remain. Do not delete unrelated plugin stores or run automatic Git operations.
- Restore existing defaults in every rollback plan: Context `observe`, Memory automatic writes off, Routing `v2-shadow`. No rollback path enables automatic policy or background provider work.

## Unresolved gates

| Decision or evidence | Current position | Required resolution |
| --- | --- | --- |
| Actual Artifact host/module/storage owner and storage boundary | Unresolved; shared CG-00/ART-00 must decide. | Inspect supported Host contracts and plugin ownership. Do not create Artifact tables, directories, a plugin, or a service before a named owner and boundary are accepted. |
| Whether provider billing fields reach this plugin as exact tokens | Unverified. | Model Provider must prove each provider's raw boundary, units, auth scope, pagination, and currency contract. An already-coerced binary float cannot support exact confirmed billing. |
| Task, execution, provider-request, and retry identity availability | Not established by this plan. | Shared reconciliation with Host/current source evidence; reuse existing IDs where trustworthy and leave unknown otherwise. |
| Minimal Observability schema, migration, retention, and query plan | Not inspected for a new ledger schema here. | CG-00/ART-00 inventory and CG-01 migration/rollback design with existing owner and backup rules. |
| Provider snapshot persistence and refresh policy | Unverified; tool output is currently invocation-based. | Verify supported read-only provider contracts and owner policy. Default must remain no background poll; credentials stay out of logs and UI. |
| Duplicate-work baseline, rules, and false-positive review | No accepted baseline or go decision. | CG-04 labeled evaluation and lead/Artifact owner go/no-go. Unknown or negative benefit means no-go. |
| Artifact R0 feasibility, measured net benefit, and release thresholds | Unresolved. | [Shared reconciliation checklist](artifact-reuse-engine.md#shared-r0-reconciliation-checklist) and matched evaluation before any Artifact package. |
| Cost-aware routing, UI/advisor, alerts, and semantic reuse | Conditional and not authorized. | Separate scope, existing-contract evidence, evaluation, rollback, and explicit authorization. |
| Native acceleration | Conditional; no candidate admitted for this plan. | Existing CMP profiling/admission gates and explicit authorization; no Rust/service added. |
| Airtable cash import | Optional and later. | Explicit owner authorization, read-only idempotent import design, reviewed matching, and separate cash-flow accounting. Not a prerequisite. |
| Provider/Desktop/live acceptance | Not run for this plan and not claimed. | A separately authorized disposable-profile protocol; no live profile or provider call is implied by this document. |

The definition of done for this design is not a dashboard or a claim of savings. It is a reconciled, owned, testable accounting path with exact money where confirmed, unambiguous identity and coverage, evidence-based duplicate diagnosis, and a separately gated Artifact decision that preserves authorization, privacy, quality, ordinary-workflow fallback, and the existing defaults.
