# DSH Core Plugins — Unified UI Design Proposal

Current repository mapping: [Progress reconciliation](progress-alignment.md). This proposal remains subordinate to the canonical roadmap and dated implementation evidence.

**Date:** 2026-12-14 · reviewed against the checkout 2026-12-15
**Status:** Proposal and design reference. **Not authoritative.** Use [ui-design.md](ui-design.md) and [context-ui.md](context-ui.md) for what the checkout shows today and for acceptance. Where this proposal differs from them, they win. Nothing here is verified in a running Desktop host.
**Scope:** `dsh-memory`, `dsh-context`, `dsh-model-routing`; visual alignment with `dsh-observability`
**Roadmap:** The IDs `UI-01` and `DOC-01` come from the [architecture consolidation proposal](architecture-consolidation-review-and-improvement-plan.md). The canonical [roadmap](../roadmap.md) does not list them yet. Adopt them there through roadmap review rather than keeping a second backlog in this file.
**Merge obligation:** This file must be merged into the canonical UI documents and then removed or archived (see [section 11](#11-documentation-merge-and-deliverables)). Until then it is a temporary design aid.

## 1. Purpose and evidence

Make the personal-agent Desktop experience predictable across four independently installed plugins. The UI should answer what the system knows, what context it is using, which model it selected and actually executed, and whether the work was effective. Prioritize useful decisions over dashboard density.

Inputs: `architecture-consolidation-review-and-improvement-plan.md` (D02–D09, D13), [project-aware-adaptive-memory-design.md](project-aware-adaptive-memory-design.md) (section 9) and the [Observability improvement plan](dsh-observability-improvement-plan.md). All are proposals, not inventories of the checkout.

Companion: [interactive prototype](dsh-core-plugins-ui-prototype.html). It is a **synthetic, non-authoritative design reference**: one standalone HTML file with invented records, no network access and no connection to a runtime. It shows 15 views (five per plugin), English and Chinese chrome, light and dark themes and simulated loading, empty, error, denied and stale states. Its plugin switcher is a prototype convenience; production plugins stay independent and use host navigation. Record titles, summaries and model IDs are fixtures (`fixture/...`) and must not be read as live values.

### 1.1 Reconciliation with the current checkout

This proposal describes a target. The checkout is smaller. Treat each row below as a gap to close deliberately, not as a description of existing screens.

| Plugin | Current surface (canonical) | Proposed here | Gap to resolve before building |
| --- | --- | --- | --- |
| Memory | [Status page and conversation tab](ui-design.md#memory): record list and filters, conflict comparison, activity, owner-only dashboard. | Overview, Memories, Retrieval, Continuity, Settings | Memories ≈ the record list. Retrieval ≈ the last-search and activity view. No separate Continuity or Settings view is verified in the client. |
| Context | One [conversation tab](context-ui.md) (Observe or Preview, read-only) plus a Timeline summary in Observability. | Overview, Budget, Compression, Recovery, Settings | The tab shows the input meter, recovery counters and optional whole-message input composition in Budget details. Memory-specific attribution, cumulative task budgets, operation history/settings and active compression gates are not implemented. Active compression waits for the [native engine gates](native-compression-engine.md#acceptance-matrix). |
| Model Routing | One [tab](ui-design.md#model-routing) reading `/model-routing/state`; read-only policy summary; owner verdict on completed items. | Overview, Decisions, Models, Evaluation, Settings | Decisions ≈ the decision list and detail. Ranking and learning panels cover part of Models and Evaluation. No separate registry view exists. |
| Observability | [Overview, Sessions, Traces, Capture status](ui-design.md#observability). | See the [Observability plan](dsh-observability-improvement-plan.md#10-ui-design-and-examples) | Mapping is listed there. |

Evidence vocabulary: the routing client classifies a decision as `responded`, `dispatched-unknown`, `recommended-no-launch` or `not-delegated` from recorded events. The prototype's labels map as follows: Verified ≈ `responded` with matching evidence, Unknown ≈ `dispatched-unknown`, Observed-only ≈ `recommended-no-launch`, Rejected ≈ `not-delegated` with a rejection reason. The 15 December supported UI delivery adds explicit Mismatch detection from actual endpoint evidence, local loaded-decision search and evidence filtering. See the canonical [delivery record](ui-design.md#model-routing); other proposed views remain feature-gated.

## 2. Design principles and non-goals

- Local-first, independent plugins; no new dashboard service or shared database.
- One clear overview and a small number of focused views per plugin. Reuse existing host routes if equivalent.
- Summary first, detail on demand. Never fetch complete memory bodies, archived conversations or raw prompts to render an overview.
- Distinguish configured intent, effective policy, runtime capability and observed outcome.
- Prefer actionable notices with links to relevant scoped records over generic warnings.
- Distinguish empty, loading, stale, unauthorized, unavailable, partial and unknown data. Missing evidence is not success or zero.
- Do not duplicate Observability's task timeline, cost accounting or system-wide trace explorer. Link to those views only if available and authorized.
- Never expose a UI control that bypasses authorization, model eligibility, compression safety or deletion policy.
- Use English labels and documentation; keep long source text multilingual and searchable. Keep English and Chinese interface text synchronized.

## 3. Shared navigation and visual language

| Plugin | Overview | Primary views | Settings |
|---|---|---|---|
| Memory | Project knowledge health | Memories, Retrieval, Continuity | Effective configuration |
| Context | Context pressure and safety | Budget, Compression, Recovery | Effective configuration |
| Model Routing | Routing mode and binding evidence | Decisions, Models, Evaluation | Effective configuration |
| Observability | Execution health | See the [Observability plan](dsh-observability-improvement-plan.md#10-ui-design-and-examples) | Effective configuration |

**Layout, tokens and states are owned by [ui-design.md](ui-design.md#shared-layout-and-interaction), [its state table](ui-design.md#state-transitions) and the [shared kit](../../scripts/ui/shared-ui-kit.js).** Do not restate them here. Production clients use the host variables (`--dsw-alias-*`) through the kit. The prototype's hex palette, 210 px sidebar and viewport media queries only imitate that look in a standalone file. The prototype follows the browser viewport. Production follows the host panel width, including a narrow panel in a wide window.

The rules below add to the canonical guidance and are not in it yet. Review each for adoption.

| Component | Proposed addition |
|---|---|
| Metric | State the unit, scope or time range and evidence quality. Show unknown instead of an invented zero. |
| Attention row | Name the issue, its consequence and the next safe step. The action's accessible name includes the issue. |
| Record list | Search, status filter, stable row key, bounded page size, visible Reset even with zero matches, and an explicit empty state that never widens scope. |
| Effective setting | Configured versus effective value, origin, capability and last verification. |
| Action dialog | Effect preview, scope, confirmation for destructive writes, expected version and result evidence. |
| Deep link | Stable typed ID and scope; reauthorize in the target; disabled with a reason if the target is unavailable. |

Use semantic status text in addition to color: Active/Archived, Candidate/Conflict/Stale, compression Planned/Prepared/Rejected/Committed/Uncertain/Durable/Delivered/Absent, and routing Rejected/Observed-only/Verified/Mismatch. These represent different domains and must not be collapsed into one `healthy` flag. Success marks verified outcomes or valid active state, neutral marks archived or idle, warning marks pending, partial, stale or blocked, and error marks actual failure or mismatch. An intentional rejection is not necessarily a service failure.

Accessibility targets beyond the canonical rules: search fields are labelled; selected rows and the active navigation item are exposed programmatically and in text; focus is restored after a detail view closes; a search field commits only after IME composition ends. Earlier prototype versions exercised these in the historical one-off scripted checks described in section 10, which do not cover the current edits. They do not establish WCAG conformance, and real keyboard, IME and screen-reader testing remains a host check.

## 4. dsh-memory UI

### 4.1 Overview — project health

Primary metrics: active knowledge, pending review, stale sources and recall budget. Distinguish actual measurements from estimated tokens. Show current project/workspace, effective autoRecall and autoSave, embedding/index readiness and most recent validated checkpoint. Attention list should prioritize unresolved conflicts, stale high-value sources, migration/index issues and checkpoint blockers. A successful database connection alone does not imply retrieval quality.

### 4.2 Memories — knowledge browser and lifecycle

List columns/row metadata: title, type (decision, constraint, experience, architecture, task state), scope, lifecycle status, verification, version and freshness. Filters: scope (authorized only), lifecycle, type, verification, source freshness, text/identifier search. Archived and superseded items are excluded from default recall, but accessible via explicit history filters if permitted.

Detail prioritization:

1. Summary, status and scope.
2. Source file or message reference, revision/content hash, verification date and evidence quality.
3. Current version, supersession links, relevant conflicts, expiry, size and recall policy.
4. On-demand body or source navigation, only after reauthorization.
5. Edit, archive, resolve candidate/conflict and delete controls if corresponding existing runtime capabilities support them.

Production editing uses expected-version compare-and-swap. On conflict reload current version and present a comparison; never overwrite silently. A candidate is not accepted memory merely because the extraction model is confident. Show conflicting claims, their sources, and proposed outcome (keep existing, accept revised, merge, reject). Important security policy remains owned by runtime/config, not memory text.

Deletion must separate forgetting derived memory, deleting owned recovery data, and deleting original sources. Preview affected versions/indexes/cache/pending candidates, identify retained sources and backup limitations, and require explicit confirmation. A pending operation must not show success until authoritative completion; a stale asynchronous job must not resurrect deleted data. Do not expose raw content for unauthorized records. The prototype deliberately disables mutation controls.

### 4.3 Retrieval — explainable recall

Display recent scoped retrieval runs: query or redacted identifier, retrieval method, candidate count, selected count, token budget, actual/estimated returned tokens, and status. Detail shows accepted and excluded summaries/reasons (relevance, duplicate, stale source, budget, policy), index/version evidence and a link to the associated task trace where permitted. Do not display unauthorized candidates or their metadata; aggregate filtered counts only when policy permits. A search preview must not imply context injection. Separate retrieved, injected, and evidence-of-use. Do not compute utilization from injection alone.

Allow bounded, authorized search with query, type and scope filters and optional detail expansion. Debounce and cancel obsolete queries; never widen scope on an empty result. Surface degraded lexical-only retrieval if embeddings are unavailable and that fallback is authorized, not a false hybrid success. No automatic LLM inference to populate the page.

### 4.4 Continuity — project bootstrap and checkpoints

The [checkpoint read contract](workflow-governance.md#read-project-continuity-in-desktop) now supplies summaries and on-demand detail for existing lead-project checkpoints. Worktree provenance, project bootstrap, source references and resume behavior below remain target capabilities.

Display current task objective, completed work, unresolved tasks, source references, checkpoint version and worktree/revision/dirty-state evidence. Project knowledge may be shared across mapped worktrees, but pending implementation and test results remain worktree-specific. Mark stale or incompatible checkpoints; require current-source verification before resume. A production resume action creates an authorized task context pack via the runtime, not an unconditional restoration of an old conversation. Show pack token estimate, reference count, unresolved evidence and target role; never automatically copy full parent history.

### 4.5 Settings

Expose effective autoRecall/autoSave, scope mapping, local embedding model and space/version, FTS/vector index health, persistence path (redacted when appropriate), default retrieval budget, retention and deletion status. Show requested versus effective values if they differ. Reuse existing DSH settings rather than inventing a second configuration store. No silent enabling of automatic save or remote embedding. Storage failures must link to safe diagnostic guidance rather than destructive reset.

## 5. dsh-context UI

### 5.1 Overview — context pressure, safety and recoverability

Show actual selected model/context limit if verified, current input measurement, output reservation and remaining capacity. Display effective mode (observe or active), SDK capability, compression blockers and recovery health. Keep the headline metric set small. An observed compression plan is not a committed compression or a realized saving.

### 5.2 Budget — per-request versus cumulative task

**Design target:** the [current Context tab](context-ui.md#details-and-arithmetic) reports window, reserve, budget, measured input and remaining space, with one meter against the input budget. The snapshot now carries an optional [whole-message breakdown](context-ui.md#input-composition) in Budget details. Memory-specific attribution, cumulative task budgets, operation history/settings and active compression gates still require richer data sources or separate contracts. A stacked allocation bar therefore needs a new data source and an explicit change to that guide. If adopted, use a stacked allocation bar with textual breakdown. Mutually exclusive segments: system/skills, conversation, memory injection, tools/source/results, other input and output reservation; remaining headroom is separate. For the fixture: 51,000 estimated input + 16,000 reserved output + 61,000 headroom = 128,000 context capacity. Do not count output reservation as actual output or duplicate tool/source tokens. If model limit is unknown, use an indeterminate display instead of a percentage.

A separate task budget panel displays cumulative model usage, pending reservations across subagents, task caps, estimated/reported cost and evidence quality. Do not add context-window occupancy to billable tokens. Provider usage, cache accounting and historical task cost are owned by Observability; this panel may link to those records. Display `Measured`, `Estimated`, `Unknown` and timestamp. On model switch invalidate stale capacity estimates and recompute from effective model/tokenizer. Over-budget or blocked states require clear next steps without changing model policy.

### 5.3 Compression — plan, execution and safety

List operation ID, mode, session, candidate size, state, planned/actual reduction and blocker. Detail shows protected ranges/count, source snapshot version, host-log recovery reference integrity, plan strategy, runtime commit evidence, durable evidence, delivery evidence, cancel capability and reconciliation status. Never display protected text in overview. Expose operation states only when supported and map them to the canonical compression contract: Planned → Prepared → Rejected/Committed/Uncertain; Committed → Durable; Uncertain → Durable or Absent (only after replay proves no replacement); Durable → Delivered. Keep Committed, Durable and Delivered distinct. Never let an archived or finalized label imply durability or delivery, and never imply a second raw transcript store.

Terminal or exceptional paths are Rejected before commit, Absent only after replay proves no replacement, and an Uncertain result that requires reconciliation against the authoritative host log. Cancel button is enabled only while cancellation is actually supported; after commit do not imply undo or rollback exists, and a post-commit cancellation must not cause a second replacement. For Uncertain outcomes, disable automatic retry and provide a safe reconcile action if supported. An active compression control remains disabled until `CTX-01/CTX-02` release gates pass. Keep observe-only as the safe default where capability evidence is incomplete. If user requests a blocked action, explain the exact capability/policy failure without offering a bypass.

A production plan preview may show affected ranges, protected counts, estimated gain, scoped host-log recovery reference target, recovery cost and a confirmation where required. Recheck scope, snapshot and budget immediately before execution. Report planned savings separately from realized token reduction and actual cumulative savings.

### 5.4 Recovery — scoped original information

List recovery reference, session/workspace, content class, size estimate, retention/availability, integrity and last recovery outcome. Recovery references resolve authorized originals in the DSH session event log; Context does not hold a second raw transcript store. Provide bounded search and authorized detail expansion. Initially show redacted snippet or metadata only; full original content requires explicit read through the recovery service. A reference is not authorization. Expired/deleted/denied references do not expose content or allow expansion. Show source hash mismatch and missing data explicitly. Distinguish preview, restore-to-context and actual successful recovery. Production injection requires current context budget and scope validation; the prototype performs no injection.

### 5.5 Settings

Show effective mode, SDK support, compression trigger policy, protected-content policy, reserve and budget source, host-log recovery reference retention, and recovery authorization. Display SDK capability probe timestamp and safety gate results. Use host-supported settings; do not expose an active-mode switch if not supported. Show current storage readiness and diagnostics without direct cross-plugin database writes.

## 6. dsh-model-routing UI

### 6.1 Overview — decisions and evidence

Show routing mode (V1, V2 Shadow or V2 Active), selection intent (auto/prefer/strict as supported), verified binding coverage, and policy rejects. Distinguish model request failures from intentional hard-policy rejections. Include warnings for unverified binding, model mismatch, missing provider capability, stale configuration and ambiguous aliases. Link to specific decisions. Display coverage numerator/denominator and time range; do not confuse matched-model accuracy with coverage. `prefer` is optional and must not be introduced solely for UI consistency.

### 6.2 Decisions — actual model binding

List decision ID, task/role, routing mode, selection intent, requested model/alias, outcome and timestamp. Support search by provider/model, decision/task ID and status. The detail panel must expose the complete evidence chain:

| Field | Meaning |
|---|---|
| Requested | User's original model reference or Auto |
| Resolved | Unique canonical provider/model ID, or typed alias failure |
| Recommended | Policy recommendation; not proof of execution |
| Selected | Model chosen for delegation, if known |
| Actual | Runtime execution evidence, or Unknown |
| Shadow recommendation | Non-authoritative evaluation, never applied merely because of its score |
| Policy | Effective constraints and rejection reason |
| Evidence | Source, quality, timestamp, decision/execution correlation |

For strict requests, show rejection or blocked status if exact execution cannot be authorized. No silent fallback. Distinguish observed-only (recommendation, no binding evidence), unknown (missing lifecycle evidence), verified (actual runtime evidence agrees), rejected (policy), mismatch (actual differs), and failed (execution error). A model's self-report is not authoritative proof. If the actual model is unavailable, do not infer it from selected or shadow recommendation. Provider model names in this prototype are intentionally `fixture/...` identifiers. The Observability prototype uses short display names (V4 Pro, V4 Flash) inside a labelled synthetic dataset.

A policy details section should explain hard filters, task-specific `localOnly`, allow/disable lists, capabilities, budget and data-egress authorization separately. Never provide a shortcut to weaken a hard restriction. Show decision and policy revisions so users can distinguish historical decisions from current eligibility.

### 6.3 Models — registry and aliases

List canonical ID, display name, provider, enabled state, input/output capability, locality and known health. Eligibility is task-specific; registry membership is not authorization. Detail includes aliases, ambiguity diagnostics, effective policy origin, context window/output limit, health timestamp and price provenance where available. An alias preview is a local resolution check, not a delegation; duplicate alias mappings must report ambiguity rather than choose a provider. No fuzzy substitutions for strict mode. Use actual configured IDs discovered from runtime. Strict aliases follow [`strictModel` resolution](model-routing.md). Reuse existing model-management settings; do not create another registry that diverges from `llm-pi-ai`.

### 6.4 Evaluation — offline policy quality

Present sample counts, coverage, task mix, independent quality evidence and cost/rework metrics when available. Separate V1 actual, V2 Shadow recommendation and V2 Active actual. Compare comparable tasks and model versions; missing ground truth means not evaluated. Do not rank models by success count alone. No online learning, automatic weight adjustment or mode promotion from this screen. Detailed traces, costs and failure episodes remain in Observability.

### 6.5 Settings

Show configured/effective routing mode, explicit selection support, alias source, model/task restrictions, locality, fallback behavior, learning state, actual binding support and latest verification. Read-only until existing authorized settings API supports writes. Any future policy editing requires validate/preview, explicit commit, revision check and reload of effective values. Do not alter global configuration merely to make a particular task eligible.

## 7. Cross-plugin UX and trust boundaries

| Origin | Destination | Safe navigation |
|---|---|---|
| Memory retrieval | Context budget | Request ID and injected token count, no raw body |
| Memory checkpoint | Observability Tasks | Task/execution ID, scope checked |
| Context compression | Recovery | Operation and authorized recovery reference |
| Context budget | Routing decision | Selected model evidence and effective context limit |
| Routing decision | Observability Traces | Decision/execution correlation and coverage |
| Observability error | Owning plugin detail | Scoped record reference, redacted reason |

Production links depend on actual host navigation support. If target is missing, display unavailable, optionally provide a non-sensitive reference for local troubleshooting. Do not install dependencies automatically. Observability is optional; its unavailability must not prevent core plugin operation. Do not load another plugin's SQLite database directly to render linked details.

### 7.1 View data contract (illustrative, not an SDK API)

```ts
type Evidence = 'measured' | 'estimated' | 'unknown';
type Availability = 'ready' | 'partial' | 'unavailable' | 'denied' | 'stale';
interface ScopedView<T> {
  schemaVersion: number;
  scope: { projectId: string; workspaceId?: string; sessionId?: string };
  availability: Availability;
  observedAt?: number;
  evidence: Evidence;
  data?: T;
  warnings: Array<{ code: string; message: string }>;
  nextCursor?: string;
}
```

Use existing service contracts, typed error codes and scope resolution. Separate summary and detail queries; cap result sizes; paginate by stable cursor; cancel requests when scope/view changes; ignore stale asynchronous results. Do not log raw inputs, prompts, memory or source bodies by default. Redact on the backend before serialization, not only in CSS or frontend rendering. Render user-controlled content as text or sanitized markup; prohibit arbitrary HTML injection. Confirm writes using runtime outcome and refresh authoritative data; never use optimistic success for safety-sensitive actions.

## 8. Implementation strategy and dependency gates

Map these UI slices to the proposed work packages (the IDs below come from the architecture consolidation proposal, not the canonical roadmap). They are subdivisions of `UI-01`, not a second backlog. Start with the inventory in [section 1.1](#11-reconciliation-with-the-current-checkout), because part of this scope already exists. Reuse host components and existing pages; avoid a cross-plugin build dependency unless independently justified by repository review. A shared token/spec file is sufficient if the host already supplies UI primitives.

| Slice | Owner | Dependencies / exit evidence |
|---|---|---|
| UI-01.a | All plugins | ARCH-00 inventory, existing host UI and routes, shared tokens, state conventions; snapshot comparison with Observability |
| UI-01.b | Memory | MEM-01/SEC-01 for scoped reads; MEM-02 for continuity; MEM-03 for conflicts/retrieval; unsupported actions hidden/disabled |
| UI-01.c | Context | BUD-01 budget evidence; CTX-01/02 for active execution and recovery; observe-only UI independent of active gate |
| UI-01.d | Routing | RT-01 actual binding and alias evidence; policy-rejection states verified across all three routing modes |
| UI-01.e | All plugins | OBS-01 correlation and optional links; INT-01 cross-plugin validation; QA-01 release evidence |
| DOC-01 | All plugins | Merge relevant sections into existing canonical UI/plugin docs, remove duplicated progress, maintain relative links |

Implementation sequence: inventory current source/SDK/component library; agree shared visual/state contracts; adapt read-only views; wire bounded scoped queries; add supported mutation flows behind feature gates; run per-plugin and integration tests; independent review; actual Desktop validation; update docs and evidence ledger. Memory, Context and Routing read-only work may run in parallel with separate file ownership. Do not activate unsafe features merely because the UI is ready. Delegate development work under the repository rules in [AGENTS.md](../../AGENTS.md): resolve the effective routing configuration, call `select_subagent_model` with `strictModel` when a model is assigned, and record requested, selected and actual evidence. Do not change production routing or create Git commits or snapshots automatically.

## 9. Acceptance matrix

| Area | Acceptance condition |
|---|---|
| Shared layout | Consistent host theme, spacing, status semantics and navigation; readable at supported Desktop sizes |
| Loading/error/empty | Explicit state, safe retry, no fabricated values or misleading success |
| Accessibility | Keyboard-only navigation, visible focus, accessible labels, focus restoration and contrast checks |
| Scope | No cross-project/worktree access through list, detail, link, stale response or crafted reference |
| Memory | Version conflict surfaced; stale/archived/candidate data not silently promoted; deletion scope and result explicit |
| Context | Allocation arithmetic reconciles; unknown limit not fabricated; active commit blocked before safety gate; Committed, Durable and Delivered distinct; Uncertain not retried; Absent only after replay proves no replacement |
| Routing | Requested/resolved/selected/actual/shadow distinct; strict rejection and mismatch visible; no fallback shortcut |
| Optional integrations | Missing plugin or unsupported SDK capability gives typed degraded/unavailable UI, no core execution failure |
| Privacy | No raw sensitive data in summary/telemetry, unauthorized previews or copied diagnostic exports |
| Performance | Bounded list results and cancellation; no full DB scan/payload load on overview; benchmark on target Desktop |
| Regression | Existing plugin behavior unchanged; independent review; actual Desktop smoke test and restart validation |

Suggested initial performance targets (not measurements): local overview query P95 ≤100 ms where data/indexes permit; first visible list within 500 ms on representative local fixtures excluding slow external calls; 50–100 records per page; no unbounded query/result payload. Reconcile with existing storage and performance criteria rather than adopting duplicate release gates.

Required negative tests: project change while a detail request is in flight; absent/disabled plugin; stale source; failed deletion; permission revocation before expansion; stale checkpoint from another worktree; missing model limit; compression cancel/commit ambiguity; shadow recommendation differing from actual model; alias ambiguity; strict local-only rejection; missing actual binding; restart and partial database availability. Verify both configured and effective settings when they diverge.

## 10. Prototype and verification record

Both companion files ([core](dsh-core-plugins-ui-prototype.html), [Observability](dsh-observability-ui-prototype.html)) are **non-authoritative synthetic references**. Each is one standalone HTML file with embedded CSS and JavaScript. It sets a Content-Security-Policy meta tag (`default-src 'none'`) that blocks any request, uses no storage, and labels every page as a synthetic design reference. Production clients, tests and the shared kit never read these files.

What the prototype demonstrates: plugin and view navigation, search with AND-matching tokens, status filters with a visible Reset and a Clear action on empty results, record selection with focus kept on the activated row, expandable evidence that is disabled with a visible reason, overview-to-detail deep links, a Back action for narrow layouts, English and Chinese interface labels with fixture text kept verbatim, light and dark themes, and a **Simulated data state** switch (ready, loading, empty, error, denied, stale). Denied removes protected rows, selections, filters and announcements; a manual retry requires an explicit selection before detail. In the core prototype, stale keeps rows but disables evidence expansion. Settings and mutation controls are read-only or absent. The prototype does not implement live project switching, deletion or conflict resolution, recovery injection, compression, routing or real cross-plugin navigation. It makes no runtime connection and no provider request.

**Historical one-off observation, 2026-12-15, before the current edits.** An ad hoc headless Chrome session was driven through the DevTools protocol against earlier versions of the two files. The harness was not committed, is not reproducible from the repository, is not part of `verify.mjs` and is not a regression suite. The observations below describe those earlier versions only, not the current HTML:

- Every view of both earlier files rendered in English and Chinese, in dark and light themes and in all six data states without script errors, and the browser issued no request other than loading the local file.
- Zero interface labels fell back to English in the Chinese run. All Chinese dictionary values are non-empty.
- No horizontal page overflow at 1440, 1050, 768, 390, 360 and 320 px in either language.
- Scripted interactions passed on the earlier files: search, filters, reset and clear, composition-safe search, selection and focus retention, expand and disabled reasons, denied and stale handling, narrow Back, and the Observability trace-to-episode and overview-to-trace links.

The core prototype was subsequently edited to align compression storage and lifecycle with the host session event log, update the Context capability mapping and keep English and Chinese labels synchronized. The Observability prototype was subsequently edited to clear protected selections, filters and announcements on denial and to require an explicit selection after retry. **The current versions have not had a live browser or Desktop acceptance run after those changes**, and no new browser run is claimed. The historical run is **not** Desktop acceptance and is not evidence for the edited HTML. Keyboard-only walkthrough, real IME, screen-reader, zoom, host theme and live request-volume checks remain pending and belong in the [acceptance record](ui-design.md#acceptance-record). Earlier versions of this document cited a 40-check Chromium run and six screenshots. Both were removed because the prototypes were revised and the screenshots were never committed.

## 11. Documentation merge and deliverables

Current locations: `docs/plugins/dsh-core-plugins-ui-design.md` (this file) and the two prototypes beside it. No separate asset folder exists or is needed.

When the proposal is reviewed, merge stable parts and do not keep competing authoritative UI plans:

| Content | Merge target |
|---|---|
| Shared components, state vocabulary and accessibility additions in [section 3](#3-shared-navigation-and-visual-language) | [ui-design.md](ui-design.md#shared-layout-and-interaction) |
| Context views, budget arithmetic and compression states (section 5) | [context-ui.md](context-ui.md) and [native-compression-engine.md](native-compression-engine.md) |
| Memory views (section 4) | [memory.md](memory.md) and [ui-design.md](ui-design.md#memory) |
| Routing evidence chain and policy display (section 6) | [model-routing.md](model-routing.md) and [ui-design.md](ui-design.md#model-routing) |
| Acceptance rows and negative tests (section 9) | [ui-design.md](ui-design.md#acceptance-record) and the [implementation register](implementation.md) |
| Roadmap IDs (`UI-01`, `DOC-01`) | [roadmap](../roadmap.md), once adopted |

After the merge, delete or archive this file, keep the prototypes only as labelled non-authoritative references, and update the README navigation. This package changes no source code, settings, storage or tests.

Related references: [Architecture Consolidation](architecture-consolidation-review-and-improvement-plan.md) (D13, UI-01), [Project-aware Adaptive Memory](project-aware-adaptive-memory-design.md) (section 9) and the [Observability Improvement Plan](dsh-observability-improvement-plan.md) with its [prototype](dsh-observability-ui-prototype.html).


## Adopted supported slice · 15 December 2026

Canonical [UI guidance](ui-design.md) now owns the delivered metrics, wrapping, actual-panel drawer wiring, loaded-decision filters and model mismatch semantics. These changes do not implement every target view in this proposal. Continuity, task economics, active compression and editable settings retain their existing backend and authorization gates. Current source and verification are recorded in [implementation.md](implementation.md#supported-ui-review-and-delivery).
