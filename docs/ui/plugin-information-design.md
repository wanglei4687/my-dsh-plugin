# Plugin information pages — design and interaction specification

Date: 2026-12-10 · Status: Phase 1 implemented, host acceptance pending · Scope: personal DSH Desktop / Web

Related documents:

- [`plugin-information-prototype.html`](plugin-information-prototype.html) — self-contained, offline interaction prototype. All activity, memory contents, timings and amounts are fictional fixtures; nothing reads or changes DSH, credentials or databases.
- [`plugin-information-config-audit-2026-12-10.md`](../archive/plugin-information-config-audit-2026-12-10.md) — point-in-time configuration values, task policy mapping and V2 weights. **Concrete values live there, not here.**
- [`plugin-information-validation-log.md`](plugin-information-validation-log.md) — append-only validation and change record, including open verification gates.

This document is the durable specification. It states what to display and what each display may claim. It deliberately avoids concrete configuration values that will change.

## 1. Direction

Make each page answer one question immediately:

| Page | Primary question | Default content | Progressive detail |
| --- | --- | --- | --- |
| Memory | What context is available, and what was recalled? | Last recall, memory list, scope | Record source, retrieval evidence, health checks |
| Routing | Why was this model selected, and did it run? | Decision list, concise outcome, mode | Candidate exclusions, strategy, model evidence, score components |
| Observability | What happened, where did time go, and what is unknown? | Session runs, duration, known cost | Task tree, model/tool spans, capture diagnostics |

Use a quiet neutral canvas, white surfaces, restrained teal accents, clear typography and generous spacing. Do not add decorative charts, multiple competing accent colors, or a large card for every counter. One page title, at most three summary metrics (each answering the page's primary question), one primary work area and contextual detail.

## 2. Configuration-derived display rules

Derived from the configuration audit. The rules are stable; the values they apply to are in the audit snapshot.

| Area | Rule |
| --- | --- |
| Memory controls | Show “Automatic save off / on” and “Automatic recall allowed / not allowed” as tool-policy permissions. They are not evidence that a save or recall ran. |
| Embedding | Model and dimensions belong in health/details. A configured endpoint does not imply connectivity or a verified model revision. |
| Storage | Full database paths belong in configuration/details. The main page shows status and sample time. |
| Routing engine | Show the applied selector and any shadow comparison separately from passive call observation. Never label all routing “inactive” because a comparison is shadow-only. |
| Authorization | Distinguish configured, enabled, host-authorized, provider-available and request-eligible. A count of allowed pairs does not prove that many usable endpoints. |
| Model tier | Tier is not a price label. Show readable names; show full provider/model identity in details. |
| Host default model | Label it “Host default”. Do not imply every session uses it. |
| Workflow traces | Show normal capture status quietly; surface dropped, stale or failed capture when present. |
| Capture controls | When raw prompts, responses or tool arguments are not captured, show “Not captured”. Never render an empty body as successful capture. |
| Export | When export is unsupported, offer no export control and do not suggest enabling it. |
| Price table | Report **table identity coverage** (N of M configured routes have an entry) separately from **measured cost coverage** (calls with cost evidence). Do not reuse a retired model's rates for a successor, and do not present table rates as current vendor prices. Verify rates and effective dates before editing configuration. |
| Task policy | Display `configuredStrategy`, `actualStrategy`, `fallbackUsed`, rejected candidates and `pinStatus` from event evidence. V1 selects the first eligible configured candidate even for a `ranked` binding. V2 ranking appears as a comparison in shadow mode. `taskModel.edit`, when present, takes precedence over `editModels`. |
| V2 weights | Configured weights and capability priors, not benchmark results. When V2 is shadow-only it is a comparison, not the applied selector. Missing latency, price or outcome samples remain visible in score details. |

An audit reads files, not a running process. Configuration values must never be presented as proof of reload, connectivity or provider availability.


## 3. Current UI and proposed hierarchy

The existing clients already share theme tokens, formatting helpers and small components through copies of `scripts/ui/shared-ui-kit.js`. Preserve this integration rather than introducing a new framework. Memory has a global main panel, a conversation tab and a separate dashboard. Routing registers a conversation tab. Observability includes overview/timeline/status and workflow trace views with a task tree and drawer.

Current source-level friction:

1. Routing puts policy status, seven metrics, task outcomes, learning, delegation panels and an event table in one vertical flow. The reason for a specific decision is buried.
2. Memory's global status exposes five inventory counters and several checks; its conversation page mixes current activity with global health. Keep those scopes visibly distinct.
3. Observability has useful trace detail already. Reuse it; separate task outcome, model evidence, cost completeness and capture integrity instead of compressing them into one health badge.
4. Several existing controls/text use 11–12px sizing. Increase primary text to 14px and interactive targets to at least 36px on desktop.

### Shared structure

Page header → scope/filter row → up to three summary metrics → primary list/tree → contextual drawer. Configuration and raw diagnostics sit behind secondary actions. A critical failure appears inline near affected content, with the last successful sample time if one exists.

The prototype's left navigation is a **review shell** to compare the three surfaces. Initial implementation should keep existing DSH slots and use the host navigation. A unified global hub or new global Routing panel is **out of scope for Phases 1–2** and not an assumed host capability.

## 4. Memory interaction

- Global view opens a searchable memory list. Project/global and active/archived filters are independent. Use database `inventory` for totals; use the returned records for list counts.
- Current conversation view prioritizes last recall and recent calls from `/memory-status/session`; global inventory remains explicitly labeled and secondary.
- Last recall shows result count, hybrid/vector/FTS evidence, project/global hit split, fallback or degradation. An unavailable mode is “Unknown”; zero hits is a legitimate result.
- Click a row to view full content, tags, scope, source session/message identifiers, timestamps and expiry/archive state. Expose origin identifiers only when returned; never generate attribution.
- The current `/memory-status/web` result is limited (default 2000, max 10000) and has no server search/cursor contract. Initial filtering is explicitly “Search loaded records”; do not imply an exhaustive database search. Add pagination/search server-side if needed later.
- No edit/delete/archive buttons in the initial redesign: mutation exists through memory tools, not a dedicated owner HTTP UI API. An editor would require a separate mutation design with validation and conflict handling.
- Read-only policy labels come from `/memory-status/web.controls`; `/snapshot` does not provide controls. “Auto recall allowed” must not be translated as “Automatically injected every turn”.
- Global/project counts are scope partitions; active/archived counts are lifecycle partitions. Never add those four counters together.

## 5. Routing interaction

- Default conversation list has task, recommended model, an explicit execution-evidence status column and time. Display observed-call records separately via a filter; they are not failed delegations.
- Headline metrics form an evidence funnel: **Recommended → Launch evidence → Response model known**, each with its own denominator. Configured-model counts belong in policy details, not in the headline.
- Detail presents four independent facts, using these exact labels in UI, prototype and tests: **Requested**, **Recommended**, **Dispatched**, **Responded**. Unknown response model stays unknown even if the request identity is known.
- A recommendation with no child-start evidence reads exactly “Recommended · No launch evidence”; it must not become “Executed”. Completed execution and accepted review are different states.
- “No eligible model” opens a reason list: disabled, host authorization, provider availability, images/tools/context, local-only, policy exhaustion. Show the actual returned reasons; do not infer a specific cause from an empty pool.
- Policy view presents task bindings as an ordered candidate list with strategy and fallback alongside it. Model eligibility is task-dependent, so the configured-model count is not called an eligible count.
- For a V1 binding, skipping an unavailable candidate and choosing a later configured candidate is `actualStrategy: priority` with `fallbackUsed: false`. With `fallback: eligible`, V1 tries the remaining pool by tier after the configured candidate list is exhausted. Show `fallbackUsed: true` for that attempt and show its outcome separately.
- V2 score details show source, sample count and missing inputs. Weights are read-only, placed under policy details. An active policy editor is out of scope until a validated owner configuration API exists.
- Existing outcome feedback may remain as “Accepted / Rework” using `POST /model-routing/outcome`. Render pending/save/failure states; a local click is not proof the outcome persisted. The prototype intentionally does not submit outcomes.

## 6. Observability interaction

- Default conversation view highlights the latest run and its task tree. Global view lists runs with a 24h/7d/30d selector. Preserve the existing overview and timeline for aggregate usage and historical events.
- The run list shows the completed count and median elapsed time for **loaded runs matching the selected window and status**. Compute the median from finite elapsed times and show the sample count. Recalculate after loading another page. A full-window run statistic requires a server aggregate using the same trace filters.
- Show **Model call costs** separately from the run list. Use `/observability/overview` for the active profile and selected time window. Keep the run status filter and trace cursor out of this query. Label the coverage as model attempts and derive the unpriced count from `attempts - costKnown`. Group known costs by currency and source, and display `—` when there is no cost evidence. A reported zero is a known cost. Trace-filtered costs require a separate aggregation contract with explicit model-attempt-to-trace linkage and deduplication.
- Task tree prioritizes main agent, child tasks and review outcome. Routing, memory and low-level tool/model calls are expandable context. Preserve raw parent/child IDs and explicit unlinked records; never link by matching names alone.
- Span detail includes actual timestamps, duration, model evidence, tokens where available, and capture status. Host first-chunk timing must not be renamed provider TTFT.
- Capture health is not task success. A completed task can have incomplete capture. Show dropped, invalid, stale, duplicate and unlinked counts as separate facts.
- Do not manufacture a “capture percentage” by subtracting mixed error counters from spans. Use a percentage only if a backend-defined numerator and denominator exist; otherwise show counts and reasons.
- Keep raw prompts/responses/arguments absent according to the current configuration. No export control while export is unsupported.

## 7. API mapping and implementation gaps

All current data endpoints require authentication and owner access. Retain that boundary, same-origin requests, no-store behavior and existing host module loading.

| View | Existing source | Ready now | Addition required |
| --- | --- | --- | --- |
| Memory health | `GET /memory-status/snapshot` | Summary, inventory, checks, model, conflict groups, sample time | None for read-only health |
| Memory records / controls | `GET /memory-status/web?limit=...` | Records, controls, session titles, project/session groups, recent events | Server search/cursors for complete large-store browsing |
| Memory session | `GET /memory-status/session?sessionId=...` | Saved count, call count, last search and bounded process-local events | Persistent activity history if required; label current history limits |
| Routing list / policy | `GET /model-routing/state?sessionId=...&kind=...&before=...` | Cursor pages, summary, decisions/delegations, routes, task/edit bindings, host selection | Sanitized effective `v2.weights`, feature flags and config provenance for full config drawer |
| Routing feedback | `POST /model-routing/outcome` | Accepted/rework for an existing recommendation | No new endpoint for current feedback |
| Observability aggregate | `GET /observability/overview?from=...&to=...` | Model-attempt costs by currency and source, `attempts`, `costKnown` | Trace-filtered cost requires explicit trace linkage and a matching aggregate |
| Session timeline | `GET /observability/timeline` | Existing events, related sessions, host summary, session titles | Cross-plugin navigation adapter if host has no suitable public API |
| Capture status | `GET /observability/status` | Writer status, database path, profile, retention, host version | Sanitized pricing coverage and capture config projection for config drawer |
| Workflow runs | `GET /observability/traces?window=...&status=...&cursor=...` | Cursor-paged trace list, status, elapsed time and coverage | Full-window counts and median need a trace aggregate. Label client calculations as loaded-page statistics. |
| Run details | `GET /observability/trace?traceId=...&cursor=...` | Trace, coverage, first 500 spans, event pages; `moreSpans` flags span truncation | Loading remaining spans requires a separate span cursor contract |

The prototype includes a file-audit configuration drawer, not a claim that the current APIs expose every displayed setting. Production projections must whitelist non-secret fields. Do not serialize full provider configs or raw credential objects into client state.

Cross-plugin links should carry a concrete session ID and, where supported, a recommendation/trace/span identifier. A global memory inventory must not be filtered by a trace ID. If exact linkage is unavailable, show “Related session” or “Unlinked”; do not imply stronger correlation.

## 8. Visual and accessibility contract

| Element | Specification |
| --- | --- |
| Color | Quiet neutral page; white cards; teal selected state; amber for missing evidence; red for actual errors. Text/background contrast at least 4.5:1 in both themes |
| Production theme | Bind to existing `--dsw-alias-*` tokens with fallbacks; do not hard-code light mode. Follow the host theme; when standalone, follow `prefers-color-scheme` |
| Typography | System sans; page title 28–30px; section 16px; body 14px; metadata 12px; monospace for identifiers only. **No text below 12px**, including pills, table headers and footers |
| Spacing | 4px base; page gutter 24–32px; panel padding 20–24px; row minimum 56px |
| Shape | 12px panels; 8px buttons; subtle one-pixel borders; shadow only for floating detail |
| Width | Comfortable 1120px content; 900px breakpoint for stacked content; small panels avoid forced page overflow |
| Status | Text and icon/dot together; never color alone; unknown is not success |
| Interaction | Visible focus; native buttons/inputs/selects; Escape closes detail; restore trigger focus. Updates re-render only the affected region so focus, caret and IME composition survive typing and filtering. Lists use table/list semantics with an accessible row name (title + status) |
| Detail container | At 900px and wider, detail opens as a right-hand drawer so the list stays visible for comparison; below 900px it becomes a full-width modal |
| Motion | Short optional transitions; honor reduced motion; no animated counters |
| Locale | English prototype matches Desktop preference; production en/zh labels must be complete (see section 12) |

Interactive targets are at least 36px, including segmented controls and text buttons. At narrow widths, a detail drawer becomes a full-width modal; filters wrap; long provider/model identifiers wrap inside detail. Keep table headers and row actions discoverable rather than squeezing text below readable sizes.

## 9. State behavior

| State | Display | Action / preservation |
| --- | --- | --- |
| Initial loading | Skeleton rows; metrics `—` | Keep scope controls available |
| Refreshing | Retain last successful data with timestamp | Disable duplicate refresh; abort superseded requests |
| Empty | “No activity in this scope” | Suggest another scope; no invented zero success rate |
| No search matches | “No matching loaded records” | Clear filters without changing scope |
| Fetch failure | Clear error and Retry | Preserve prior data only with a visible stale label |
| Memory unverified | Neutral “Not verified” | Open checks; no misleading green health |
| Embedding degraded | Explain observed fallback | Show actual retrieval mode, not configured preference |
| Routing unavailable | Actual exclusion reasons | Open decision/policy evidence |
| Trace disabled | “Workflow tracing is disabled” | Explain configured control; do not treat as empty success |
| Unpriced calls | Known subtotal and unknown count | Open price/provenance details |
| Truncated / partial | Show how much was loaded and what was truncated | Use separate controls for run and event pagination. Show a static span-limit notice when `moreSpans` is true. |

Changing session/scope must abort old requests and clear or label stale results. Switching tabs should preserve per-page filters and selection where still valid. Requests and draft UI state must not silently cross session boundaries.

## 10. Data freshness and refresh

| View | Source | Refresh | Stale after |
| --- | --- | --- | --- |
| Memory health / inventory | `/memory-status/snapshot` | On open and manual Refresh | Show “Sampled HH:MM”; mark stale after 5 min |
| Memory records / controls | `/memory-status/web` | On open and manual Refresh | Mark stale after 5 min; label “Loaded N of limit” |
| Memory session | `/memory-status/session` | On open, on conversation switch, manual Refresh | History is bounded and process-local; label that it resets on restart |
| Routing state | `/model-routing/state` | On open, on conversation switch, manual Refresh; cursor pages on demand | Mark stale after 2 min while a conversation is active |
| Observability aggregate / traces | `/observability/*` | On open, on period change, manual Refresh | Mark stale after 5 min; in-progress runs may poll no faster than every 10 s while visible |

Rules: no polling while the page is hidden; at most one in-flight request per view; a new request aborts the superseded one; a failed refresh keeps the last successful data with a visible stale label and Retry. Thresholds are initial proposals to confirm during implementation.

## 11. Privacy, large data and cross-page links

**Privacy.** Memory bodies, session titles and identifiers are user content. Render them as escaped text only. Raw prompts, responses and tool arguments stay absent unless capture is explicitly enabled. Do not copy content into logs or analytics. A 401/403 response shows “Owner access required” with no partial data and no retry loop.

**Large data.** Memory shows the loaded count and search limit. Virtualize or paginate beyond a few hundred records. Routing uses cursor pages with “Load earlier decisions”. The trace list uses its own `nextCursor` for “Load more runs”. In trace detail, `more` and `nextCursor` apply to events only. When `moreSpans` is true, show “First 500 spans returned” and the total from `trace.spanCount` when available. The current endpoint repeats the first span batch for each event page. Provide an independent span cursor before offering “Load more spans”.

**Cross-page links.** A link carries a concrete session ID and, where supported, a recommendation, trace or span ID. Label by actual strength: **Linked span** (explicit ID), **Related session** (session only), **Unlinked** (neither). Never link by matching names. A global memory inventory is never filtered by a trace ID. The Routing “Launch evidence” status links to the child span in Observability only when an explicit ID exists.

## 12. Localization

Production labels need complete English and Chinese. Terms with evidence semantics must be translated consistently and must not be softened:

| English | 中文 | Meaning to preserve |
| --- | --- | --- |
| Unknown | 未知 | Evidence absent; not success, not zero |
| Not captured | 未采集 | Capture disabled; not an empty success |
| Not verified | 未验证 | No check has run |
| Known cost | 已知成本 | Subtotal of priced calls only |
| N calls unpriced | N 次调用无成本数据 | Missing cost evidence |
| Recommended · No launch evidence | 已推荐 · 无启动证据 | Not “executed” |
| Requested / Recommended / Dispatched / Responded | 请求 / 推荐 / 已派发 / 已响应 | Four independent facts |
| Shadow comparison | 影子对比 | Not the applied selector |
| Automatic recall allowed | 允许自动召回 | Permission, not occurrence |
| Related session / Unlinked | 相关会话 / 未关联 | Link strength |
| Stale | 数据已过期 | Last successful sample shown |

The prototype ships a dictionary-based zh switch (中/EN button, `?lang=zh|en`) for UI labels. Mark fixture content that represents user data with `translate="no"` and skip those subtrees during translation, including accessible names. Production should localize message keys and format numbers, dates and durations for the active locale. Preserve task titles, memory text, tags, sources and identifiers verbatim. Layout must tolerate label length changes without truncating evidence labels.

## 13. Prototype walkthrough

1. Open Memory, type a search, switch Project/Global scope and Active/Archived; inspect a record.
2. Open Routing and select a decision. Compare recommendation with response evidence, then inspect the configured policy and complexity weight views.
3. Open Observability, switch the run status and check that model call costs keep their time-window scope. Choose Partial and expand the first run to see the span limit notice.
4. Use the preview-only state selector to view empty, degraded and loading surfaces. These fixtures exercise presentation, not real service calls.
5. Open Configuration audit for the inspected settings (values from the audit snapshot) and the pricing mismatch. Toggle light/dark and resize the window.

Prototype controls only modify in-memory presentation state. Reload resets the demo. The shared shell and configuration drawer are review aids; the initial plugin implementation keeps the existing host slots. The prototype demonstrates selected primary flows, not every backend edge state or production mutation.

## 14. Delivery sequence and acceptance

**Phase 1 — presentation:** update shared primitives, simplify existing page hierarchy, keep current endpoints and host slots. Add detail panels and evidence labels. Maintain current loading/error behavior and owner access.

**Phase 2 — read-only evidence:** add sanitized config projection, price-table identity coverage and explicit pagination/search where needed. Use a separate span cursor if expanded traces need span pagination. Introduce full-window run statistics or trace-filtered cost only when the corresponding aggregates are available.

**Phase 3 — optional management:** independently design route editing or memory mutation only when requested. Configuration writes need validation, conflict handling, clear restart/reload semantics and persisted-state acknowledgement.

Acceptance checks for implementation:

- Each page answers its primary question before opening details, with no more than three headline metrics.
- A shadow comparison is never shown as an applied model; no launch evidence never shows executed.
- A known request with an unknown response preserves both facts.
- A priority binding never claims a weighted winner; a failed fallback reports actual policy and exclusions.
- Memory controls never imply automatic work occurred; record scope and source remain accurate.
- Unknown/missing cost stays unknown; known costs retain currency and provenance.
- Capture failure does not change task outcome; unlinked spans are not silently reparented.
- Current conversation filters cannot leak stale data from a different conversation.
- All main interactions work with keyboard; dialog focus returns; long IDs and narrow panels remain usable.
- Existing configuration, routing behavior and storage are unchanged by the presentation phase.

### Acceptance-to-fixture map

Each acceptance check needs a named fixture (a recorded or hand-built API response) and, where visual, a prototype state. Implementation should add the fixture before the UI.

| Acceptance check | Fixture | Prototype state |
| --- | --- | --- |
| Shadow comparison never shown as applied | Routing event with `engineVersion: v2-shadow`, V1 selection | Routing → decision detail |
| No launch evidence is never “executed” | Recommendation without child-start event | Routing → “Update documentation labels” |
| Known request, unknown response preserved | Delegation with request model, no response model | Routing → “Design the information pages” |
| Priority binding never claims weighted winner | Priority decision with exclusions | Routing → decision “Why this recommendation?” |
| Fallback failure reports actual policy and exclusions | Decision with empty eligible pool | Routing → Degraded → exclusions |
| Memory controls imply no automatic work | `controls` with recall allowed, no recall event | Memory header pills |
| Cost scope is independent of run status; unknown stays unknown | Overview with priced and unpriced attempts, plus a run list filtered by status | Observability → switch run status at a fixed period and open Cost details |
| Capture failure does not change task outcome | Completed run with dropped events | Observability → Degraded |
| Stale data is labelled, never silently shown | Failed refresh after a successful sample | Any page → Fetch failure / Refreshing |
| Disabled tracing is not an empty result | Trace endpoint disabled | Observability → Tracing disabled |
| Run/event pagination and span truncation are distinct | Trace list with `more` and cursor; trace detail with event cursor and `moreSpans: true` | Observability → Partial → expand first run; the list has a run control and the tree has a span limit notice |
| Outcome feedback shows persisted state | Pending, saved and failed responses | Routing → decision detail → Accepted / Rework |
| No stale data across conversations | Two sessions, delayed first response | Routing → Conversation A / B (switch back to A while B is loading) |
| V1 candidate order and fallback are distinct | Ranked binding with one rejected candidate and a later eligible candidate; separate decision with all configured candidates excluded and a tier fallback | Routing → Conversation A → “Debug the capture queue”; Conversation B → “Debug the flush queue” |
| Locale changes preserve user content | User title, tag, source and body that match translation dictionary entries | Memory → first record → Chinese UI retains the English fixture values |
| Keyboard, focus return, narrow layout | n/a (browser check) | Scripted pass done; **human review of screen reader, zoom and IME is still a gate** — see validation log |

Validation results and open verification gates are tracked in [`plugin-information-validation-log.md`](plugin-information-validation-log.md), not here.
