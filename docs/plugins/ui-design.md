# Desktop UI design for the four DSH plugins

Use this guide to decide what belongs on each screen, what the owner can do there and what to show when evidence is missing. **Current** describes the checkout. **Layout** and **Acceptance** specify the intended experience. Anything not marked **Current** is a design target. Verify it against the client before relying on it. The examples use fictional data. No live Desktop acceptance is implied. Unmerged proposals, such as the core plugins UI proposal and the Observability plan with their synthetic HTML prototypes, are non-authoritative. This guide takes precedence over them.

## Reading Guide

| Task | Read |
| --- | --- |
| Change one panel | [Shared layout](#shared-layout-and-interaction), then [Memory](#memory), [Context](#context-conversation-tab), [Observability](#observability) or [Routing](#model-routing). Follow that section's backend contract only. |
| Change Context request or response handling | [Owner read contract](#owner-read-contract), [input composition](#input-composition) and [interaction acceptance](#acceptance-plan) |
| Verify a UI change | Relevant [acceptance rows](#acceptance-record) and the [Desktop procedure](../development.md#desktop-and-ui-acceptance); the [15 December delivery](#supported-ui-delivery--15-december-2026) is historical, not a pass |

## Prototype adoption and capability status

The two local synthetic references in `ui-review/` (core plugins and Observability, 14 December design, 15 December review) inform reading order, needs-attention summaries, accessible list/detail interactions and token allocation. They are not shipped interfaces or data contracts. Keep the native Desktop slots, theme and locale; do not add a second application shell or duplicate dashboards. This register is the canonical adoption map; [the roadmap](../roadmap.md) alone schedules work.

| Status | Meaning |
| --- | --- |
| Implemented | Present in checkout; source verification is distinct from optional Desktop observations. |
| Backend Ready | An existing supported owner-read contract provides sufficient fields; UI work or conformance fixes remain. |
| Backend Pending | Required evidence, projection, identity, or quality evaluation is incomplete; show only supported subsets. |
| Blocked | A missing safety/authorization or host capability gate prevents implementation of the proposed action. |

| Area / capability | Status | Contract, boundary and next step |
| --- | --- | --- |
| Shared · native panel layout, theme, bilingual labels, responsive drawer | Implemented | [Shared layout](#shared-layout-and-interaction); live responsive/IME checks pending. |
| Shared · consistent refresh, stale, denial and scope behavior across all views | Backend Ready | Align legacy Observability Overview, Sessions and Capture Status with Traces behavior; never retain denied data or poll after denial. |
| Memory · inventory, filtering, record and conflict inspection | Implemented | [Memory](#memory); loaded samples are not global counts. |
| Memory · session recall and activity, read-only policy/health | Implemented | Keep recalled, owner-confirmed use and actual model utilization separate. |
| Memory · Needs attention for supported conflict and expiry evidence | Backend Ready | Use loaded conflict and expiry evidence; link to current record, never infer stale source or promote a candidate. |
| Memory · project Continuity list and detail | Backend Ready | [Checkpoint owner read contract](operations.md#read-project-continuity-in-desktop); read-only, on demand, revalidate before resuming. |
| Memory · worktree/source freshness, diversified recall and candidate exclusions | Backend Pending | Project identity may span worktrees; [Memory recall proposal](memory-recall-development-plan.md) is not delivery evidence. |
| Memory · UI edit/delete/promotion/resume writes | Blocked | No authorized UI transaction contract for these prototype actions; existing owner confirmation of reported use remains separate. |
| Context · budget meter, textual composition, current preview/recovery and bounded history | Implemented | [Context conversation tab](#context-conversation-tab); one owner read and no implicit recovery. |
| Context · input composition allocation bar | Implemented | Budget details use seven validated priced buckets and a labeled allocation bar; budget, output reserve and headroom remain separate. No extra read. |
| Context · separate Memory/source attribution and cumulative task budget | Backend Pending | Whole-message estimates are not independent Memory/source estimates or billing. |
| Context · recovery catalog/operation history beyond current aggregates | Backend Pending | Existing search/read tools are not a browser catalog or transaction projection. |
| Context · active compression, expansion, retry of uncertain mutation | Blocked | [Native release and evidence](native-compression-engine.md#release-and-evidence); supported guard/approval and reconciliation must precede any action. |
| Routing · decision evidence, search, outcome and read-only policy | Implemented | [Model Routing](#model-routing); recommendation, dispatch, response and verdict remain distinct. |
| Routing · model registry with aliases and configured capabilities | Implemented | Expand the read-only configured model disclosure within Current policy; exact model IDs, capability flags, context window and declared aliases use the existing owner response. Task eligibility is not inferred. |
| Routing · feedback coverage and ranking evidence | Implemented | Read-only existing feedback coverage; no implicit policy promotion or new benchmark. |
| Routing · prospective quality and task-specific live eligibility preview | Backend Pending | Requires representative matched evaluation or supported read contract; never trigger selection or inference by viewing a registry. |
| Routing · settings mutation or authorization bypass | Blocked | Preserve strict selection and locality; no UI override or silent fallback. |
| Observability · Overview costs, usage coverage, reliability and latency | Implemented | [Observability](#observability); separate currencies, source and coverage. |
| Observability · actionable Needs attention from existing scoped counts | Backend Ready | Use existing captured reasons, unknowns and repeat evidence; links/filter actions must preserve scope. |
| Observability · Sessions and workflow/Trace tree | Implemented | Session/turn/span evidence and loaded task grouping; not a universal logical task ledger. |
| Observability · full logical Tasks, request explorer and cross-plugin deep links | Backend Pending | Need stable task/attempt identities and bounded query contracts beyond existing session/run views. |
| Observability · tool failure/recovery trend | Implemented | Existing matched tool evidence and coverage; do not invent model Episode links. |
| Observability · unified Errors Episode (including model failures) | Backend Pending | Requires [attempt reconciliation and model failure work](../roadmap.md#next-development-batch); do not correlate by mere time proximity. |
| Observability · task economics, exact ledger, reuse savings and efficiency signals | Backend Pending | [Cost governance](ai-cost-governance-development-plan.md) and [Artifact reuse](artifact-reuse-engine.md) conditional gates; no synthetic savings as observations. |
| Observability · Capture Status and read-only runtime health | Implemented | Show only supported, owner-scoped fields; missing capture is not healthy. |
| Observability · settings changes, automatic enforcement, Artifact management/purge | Blocked | Separate owner admission, lifecycle, evidence and confirmation contracts required. |

### Adoption priorities and reading order

Use a compact needs-attention area only when actual actionable evidence exists. Keep primary measurements and known/unknown denominators visible; put secondary provenance and settings in disclosures. Retain manual cross-plugin navigation rather than inventing links. The 19 December bounded UI slice implements the Context allocation bar and Routing model registry using their existing responses; other ready items remain design targets until admitted. See the [delivery record](implementation.md#prototype-adoption-and-read-only-ui-delivery--19-december-2026). Context retains its conversation tab, Routing retains decisions with a compact registry disclosure, and Memory and Observability keep their native navigation.

## Navigation and ownership

| Owner question | Start here | Open next | Scope to keep visible |
| --- | --- | --- | --- |
| Which rule is active? | [Memory](#memory) status page | Record or conflict comparison | Project or global, record state, sample size |
| How much room remains? | Conversation → [Context](#context) | Observability → Sessions → Timeline for event history | Live session, measurement time, mode |
| Why did the run stall? | [Observability](#observability) → Overview | Sessions for workload, Traces for one turn | Time range, filters, data coverage |
| Why was this model selected? | Conversation → [Routing](#model-routing) | Decision detail, then Sessions for execution | Task, effective policy, decision time |

Keep navigation usable with any one plugin installed. These paths describe manual navigation. Do not assume a shared database, automatic deep links or a fourth sidebar page. See [component ownership](architecture.md#component-boundaries).

**Example investigation.** An edit has a recommendation but no answer. Open the Routing decision and check whether the host requested a child. In Sessions, inspect that child's reported model and attempts if available. If the lead is under context pressure, inspect its own live estimate separately. Check Memory activity only for evidence of recall. Missing child telemetry leaves execution unconfirmed. A retrieved rule alone cannot explain a model choice.

## Shared layout and interaction

Use the [shared UI kit](../../scripts/ui/shared-ui-kit.js) for all four clients. Each client embeds its own copy, so a kit change must reach all four. Context also contributes a summary to Timeline. Judge layout by the width of the panel, not the window: a narrow panel can sit in a wide window, for example beside an open sidebar.

| Reading order | Wide panel | Narrow panel |
| --- | --- | --- |
| 1. Location | Title, scope, last successful refresh and actions | Wrap the scope below the title. Keep refresh reachable. |
| 2. Decision | Primary value with unit, coverage and any warning | Put the warning beside its value in reading order. Stack secondary metrics. |
| 3. Evidence | Filters above rows, selected row marked in text | Wrap filters. Keep active choices and reset visible even with zero matches. |
| 4. Detail | Drawer or adjacent inspector with a named close button | Use a single detail view with Back or Close. Restore selection and scroll on return. |

Use theme text and surface colors for content, accent for selection, warning for partial or stale evidence, failure for denied or failed operations and success for confirmed outcomes. Pair every tone with text. State labels use theme foreground text with a colored dot, rather than using the state fill color for small text. Section headings and evidence rows wrap within the host panel. Metrics render every supplied item (including Memory expiry); the shared kit does not silently truncate after three cards. Use monospace for IDs, allow long values to wrap and keep user content verbatim. Translate interface labels in English and Chinese together, with the same keys in both dictionaries. At 200% zoom keep the unit and denominator visible and avoid horizontal page scrolling.

### State transitions

| Event | Visible result | Interaction |
| --- | --- | --- |
| First load | Show the requested scope and loading state. No zero totals yet. | Keep focus on the initiating control. |
| First load fails | Show a localized failure with **Retry**. Never show a raw server message. | Retry repeats the same query. |
| Empty response | Explain whether nothing was captured, the sample is partial or filters excluded all rows. | Offer the relevant action, such as clearing filters. |
| Refresh in the same scope | Keep authorized rows during refresh. On transient failure show the last successful time and a stale warning. | Retry the same query. Never advance the timestamp on failure. |
| Scope, filter or session changes | Reset incompatible details, totals and cursors. | Ignore late responses from the old request, including after closing a drawer. |
| HTTP 401 or 403 | Remove protected rows, previews, details and accessible announcements. Close any open drawer and cancel outstanding requests. | Require a manual retry and a fresh authorized read before redisplay. |
| Missing optional service or disabled capture | Identify the unavailable evidence. Preserve the rest of the view. | Avoid automatic retries against an unavailable feature. |

Memory status, Routing decisions, Context and Observability Traces pass their actual containing panel reference to the shared drawer. The kit drawer is modal and full width when the host panel is narrower than 900 px, and non-modal at 900 px or wider. A modal drawer moves focus inside and traps Tab. Escape closes the innermost detail first. A non-modal drawer leaves Escape to the host composer. Observability's trace inspector uses its own 672 px breakpoint, described under [Observability](#observability). Never treat Escape during IME composition as a close request. Search fields hold their commit until composition ends. Return focus to the opener, or to the list or panel when the opener disappeared. Announce a cleared selection once.

## Memory

**Current.** The [Memory client](../../dsh-memory/client.js) separates cross-project inventory from conversation activity. The status page reads `/memory-status/web`. The conversation uses `snapshot` and `session` under the same prefix. **Open dashboard** launches the separate owner-only HTML view. [Record and access rules](operations.md#status-and-user-interfaces)

**Current · P2-1 and P2-2.** The owner can compare paged conflict previews, inspect search counts and confirm use of the latest retrieval once. [Review retention](operations.md#review-usage-and-retention) shows advisory expiry and age hints. Keep retrieval and confirmed use distinct.

**Layout.** Lead with the effective save and recall settings, storage health and sample coverage. Make the record list the main workspace. Keep process-local activity separate from persistent inventory. In the conversation, show saved count, tool calls and last activity before the separate recall and activity sections. Missing recall counts remain unknown rather than zero. Above the inventory filters, show a compact read-only Memory controls disclosure with the enabled, automatic-write and automatic-recall permissions visible while collapsed. Expand for the remaining policy details and interpretation. Use a dash for unknown permissions, mark stale evidence, and clear the disclosure on owner denial.

| Area | Information and interaction |
| --- | --- |
| Find a record | Search text, tag or ID. Narrow by project, scope and status. Disambiguate identical repository names with a path or project key. Label counts relative to the loaded sample. |
| Inspect a record | Show content, kind, scope, pin state and expiry before provenance and IDs. Resolve the selected ID against refreshed visible rows. Close the drawer if it disappears. |
| Compare conflicts | **Show more groups** requests ten more groups. **More members** pages individual groups by ID. **Open record** clears filters and fetches an unsampled active member when necessary. |
| Review activity | Show the session and last search separately from saved counts. Resolve previews from current records. After a restart, empty activity can coexist with saved records. |

**Acceptance.** Given a global `build.tool = npm` and a project override `build.tool = pnpm`, the two scopes do not create a conflict. For two active lineages sharing the key in one project, compare both without writing. Use [authorized tools](operations.md#review-expiry-and-conflicts) for changes and refresh afterward. A reused fact is insufficient evidence that a directive was pinned.

**Backend Ready · Continuity.** The existing owner endpoint permits a future Memory frontend to list recent project checkpoints from the current lead session and fetch one workflow’s labels when a detail opens. Render counts, revision, update time and a revalidation notice. Keep empty, unavailable and denied states distinct, and clear old details on session or version changes. Project checkpoints can be shared across worktrees. Display them as historical progress until current source evidence is verified. See the [Desktop HTTP contract](operations.md#read-project-continuity-in-desktop) and the delivered [agent-side listing contract](operations.md#resume-a-task).

## Context

**Current.** Two views show one session's estimate. The [Context conversation tab](#context-conversation-tab) is a standalone budget, preview and recovery view. It reads the owner-only `/context-status/session` route with one request per open or refresh. The Timeline summary is separate. The [Observability server](../../dsh-observability/index.js) reads the [Context service](../../dsh-context/index.js) in process and attaches a validated `liveContext` summary to the Timeline response. The [Timeline client](../../dsh-observability/client.js) renders it. The summary needs no extra HTTP request and no Context route. Each view keeps working when the other is unavailable.

**Current · P2-3.** The Timeline summary shows output reserve only when the window minus the reserve equals the input budget. It explains the legacy prune fallback. With recovery enabled, both views show signed replacement estimates, measured pair count, partial coverage, successful read pages and estimated read tokens separately. Timeline shows the signed value. The tab labels a negative value **Estimated growth**. Never subtract session reads from a visible subset. Leave unsupported values unknown. Invalidate obsolete estimates when effective limits change.

**Layout.** In Timeline, display the summary for one session with the model filter cleared. A multi-session view or a model filter omits it. The surrounding date range applies to history only. Place one compact section above historical events. Keep measurement time, mode and last action together. Lead with estimated input divided by the available input budget. The budget already excludes the output reserve.

| Synthetic Timeline display | Interpretation |
| --- | --- |
| Observe · 09:40 · 7,500 / 10,000 tokens | About 2,500 input tokens remain at this measurement. This is an estimate for this session only. |
| Preview · 3 candidates · estimated reduction 900 tokens · partial | The scan covered a subset. Keep the original input figure unchanged. |
| Native pruning · Pruned · 5 results | An older Context version reported a native operation that changed five results. The count gives no measured token reduction. Current Context reports Preview only. |
| Estimate unknown | Missing service, inactive session or mismatched version. Keep historical events visible. |

**Acceptance.** A failed native pass may have changed results. Never infer zero changes or present the preview as a safe write set. Keep candidate IDs and original text out of Timeline. For recovery use `context_status` then `context_read` in the [owning session](../../dsh-context/README.md). Keep Timeline read-only. The [future engine views](#future-engine-views) require separate authorization and [release gates](native-compression-engine.md#release-and-evidence). The tab accepts only Observe and Preview estimates, so it shows no estimate for a mode Timeline can still display from an older Context version. Treat that difference as expected.

## Context conversation tab

**Implemented in the checkout · DSH 0.3.0-rc.2 · 14 December 2026**

The owner should be able to answer three questions at a glance. How much input space was left at the last measured step? Did Context change anything? Can I recover an earlier tool result?

Open **Context** beside Memory and Routing in the conversation. Keep [Observability → Sessions → Timeline](#context) compact for investigations across events. Both views describe the same live session estimate but are separate reads, so each works when the other is unavailable. Context works without Observability, Memory or Routing. The first release has no global dashboard, history chart, settings editor or write controls.

### First screen

This example shows a synthetic conversation in preview mode. Each row below represents one visual group, in reading order.

| Region | Visible content | Interaction |
| --- | --- | --- |
| Header | **Context** · Session a51…e92 · v4 · Measured 09:40:12 | **Refresh**, or **Retry** after a failure. Disabled while loading. |
| Status | **Preview** · High pressure · Read-only · Preview threshold reached | No mode switch |
| Three metric cards | **1,800** input tokens left · **82%** used · **4,096** reserved for output | Read only |
| Input budget | **8,200 / 10,000 tokens** · 82% filled · Window 14,096 | Budget details |
| Preview | **3 candidates** · Estimated reduction 900 tokens · Partial scan | Preview details |
| Recovery | **Reader enabled** · 2 pages read · Estimated reads 320 tokens | Recovery details |
| Memory | **4 pins included** · 1 omitted | Show scope and interpretation inline |
| Footer | Refreshed 09:41:03 | Polite live region. No background countdown. |

Emphasize **1,800 tokens left**. Keep 8,200 as the measured input even when the preview predicts a reduction. A refresh reads the latest snapshot. It cannot trigger a new step, force a model lookup or improve the measurement time. The caveat that estimates reflect the last measured step lives in **Budget details**. The **Budget details** button is hidden while the summary is stale.

Give remaining headroom an explicit token unit. Place the current preview, recovery and Memory evidence before the bounded historical measurements. In Observe mode, at any pressure, replace the Preview row with one line, “Observation only. No preview requested.” When recovery is disabled, show one muted line, “Reader disabled.” Never put the budget, the mode or the Read-only chip behind a disclosure. Omit the Memory row when its optional counts are unavailable.

### Shared visual language

Use the [canonical kit](../../scripts/ui/shared-ui-kit.js) and the [Memory conversation tab](../../dsh-memory/client.js) as the layout reference. Follow [Routing](../../dsh-model-routing/client.js) for evidence rows and [Observability](../../dsh-observability/client.js) for time, units and partial coverage. Use the Desktop theme in both light and dark modes.

| Component | Context use |
| --- | --- |
| `uiPageHeader`, `uiShortId`, `UI_MONO`, `uiBtn` | Title, shortened session ID, version, measured time and one Refresh button. Avoid project paths. |
| `uiStatusBadge`, `uiChip` | Effective mode, pressure band and read-only state. Pair tone with text. Use neutral for unknown and warning for partial or elevated pressure. Reserve error for denial, failure or overflow. |
| `uiMetrics`, `uiFmtNum` | Three cards in the kit's existing order and grid. Use exact localized token counts. Never abbreviate away a small remainder. |
| `uiCard`, `uiSectionTitle` | Budget summary and a single evidence card. Use the kit's border, radius and typography. |
| `uiListRow`, `uiDetailDrawer` | One selectable row per detail. The drawer reads the displayed snapshot and makes no further requests. |
| `uiAsyncState`, `uiLoading`, `uiEmpty`, `uiErrorBox` | Loading, empty, stale, denied and retry states following the [shared rules](#state-transitions). |

The budget card uses a slim input meter; Budget details additionally show a theme-derived allocation bar for valid nonzero measured input. Use a native meter with a localized accessible name and value text. Use theme surface and accent colors. The fill may take the warning or failure tone, but the adjacent text always states the condition. Fill against the input budget only. The reserve sits outside that denominator. Do not stack predicted savings or recovery reads onto this meter. No animation, gradient, donut or extra palette. The allocation bar partitions only the validated measured input (not the window) and its adjacent legend states exact localized token counts, including zero; do not render the bar for zero input or inconsistent composition. Hide stale or denied composition details.

The [client](../../dsh-context/client.js) embeds the kit verbatim, and the [interaction tests](../../scripts/ui/shared-ui-kit.test.js) assert that this copy contains the canonical kit. Keep the meter local to this client unless another client adopts it. A shared change must reach all four embedded copies. The shared-kit parity regression now checks all four clients.

### Details and arithmetic

**Budget.** Show model window, output reserve, input budget, measured input and remaining space in that order. Use the validated snapshot. For the example, 14,096 − 4,096 = 10,000 and 10,000 − 8,200 = 1,800. Explain that pending messages count toward input. The model's final serialized request, actual usage and a child's budget may differ.

- Derive percentage from `tokens / budget` only for a positive budget and consistent nonnegative safe integers. Validate `window - reserve === budget` and `remaining === max(0, budget - tokens)`. Hide inconsistent figures together and show “No current estimate.” Keep valid safety information. The route also rejects a zero measurement time, a zero budget and any mode other than Observe or Preview.
- Above capacity, cap the visual fill at 100% and show the actual percentage and excess in text. At 10,500 / 10,000 show **0** left, **105%** used and **Tokens over budget · 500**. At exactly 100% show **No room left**. Never infer overflow from a rounded percentage.
- Use [pressureBand](../../dsh-context/planner.js) via the returned `band`. Healthy, normal, elevated, high and critical begin at 0%, 50%, 70%, 80% and 90%. The independent `pressure` flag compares input with the configured threshold. At the default 75%, show **Elevated · Preview threshold reached** in shadow mode. The **Preview threshold reached** chip appears only in Preview mode when `pressure` is `high`. Do not hardcode a threshold marker or derive a band from rounded text.

**Preview.** Show the effective mode and latest action. For `fallback: no-scoped-adapter`, explain “Prune requested. Selective writes unavailable. Preview only.” The read-only label describes this plugin. The host may compact independently.

| Snapshot | Copy or behavior |
| --- | --- |
| `observe` | Observation only. No estimate of savings. |
| `shadow` with `none` | Threshold not reached. Show this only when pressure is normal. Otherwise show Preview unavailable. |
| `proposed` | Aggregate candidate count and estimated savings. Label partial coverage next to the estimate. |
| `no-gain` | Candidate count and an estimated reduction taken from the proposal, which may be zero. Never invent a zero when the proposal is missing. |
| `turn-unverified` | Current turn could not be verified. |
| `unavailable` or missing required proposal | Preview unavailable. Remove prior details immediately. Keep any valid step estimate. |

Do not expose candidate IDs, preview text or a simulated “after” balance. Never offer Apply, Prune, Undo or a configuration toggle. The [RC2 safety probe](native-compression-engine.md#active-safety-result) still found changes to protected results.

**Recovery.** Separate visible replacement pairs from session reads. The row shows **Reader enabled** with successful pages and estimated read tokens. In the drawer, show measured pairs, signed estimated reduction and partial coverage first, then pages and read tokens. A reduction of −120 reads “Estimated growth 120 tokens.” Never subtract these quantities or treat pages as unique results. Missing accounting means unknown. An enabled reader cannot guarantee a specific original exists. Explain how to use `context_status` and then `context_read` in the owning conversation. Opening this drawer must never invoke either tool.

**Memory.** Use only validated included and omitted pin counts. Zero is meaningful. Counts describe available pin evidence and cannot establish that a model received or followed a rule. Do not display rule text, recall queries, routing advice or child token allowances.

### Owner read contract

The [manifest](../../dsh-context/package.json) registers the conversation client. The [owner handler](../../dsh-context/status.js) mounts when both webServer and sessions are available. It shares [status logic](../../dsh-context/index.js) with the tools. Timeline keeps its independent projection.

`GET /context-status/session?sessionId=<encoded-id>`

1. Enforce Desktop owner access before resolving the active profile's live session. Use the host's authoritative identity, version and scope. Never take a directory, profile, model or recovery permission from the browser. Return private, no-store responses. Use the same unavailable result (`200` with `available:false`) for absent and inaccessible session identities within an authorized request. Reject a non-owner with `403`, a method other than GET with `405`, a missing, repeated or blank `sessionId` with `400` and an unexpected failure with a bare `500`.
2. Factor a metadata projection from the existing status logic. Use `inspect(session, {accounting:true})` for a valid step. On a missing estimate, obtain safety, invalidation and permitted accounting independently as the status tool does. Never enumerate recoverable IDs or execute tools. Avoid a second replacement scan. Optional service failure must not suppress the budget.
3. Return an explicit allowlist. Do not spread tool output or internal snapshots. Validate counts and enums server-side. Derive candidate count locally and discard the list. Omit absent optional groups. Never transmit original content, sequence IDs, cursors, paths, prompts, model credentials or raw errors.
4. Bind responses to the requested session and its current version. Drop the result if scope changes during projection. No disk history, telemetry subscription, provider request or mutation is required.

Example successful response for the first screen. Times are Unix milliseconds displayed in the owner's local zone. The example uses Asia/Shanghai.

```json
{
  "sessionId": "a51-example-e92",
  "version": 4,
  "available": true,
  "measuredAt": 1797212412000,
  "mode": "shadow",
  "action": "proposed",
  "band": "high",
  "pressure": "high",
  "window": 14096,
  "reserve": 4096,
  "budget": 10000,
  "tokens": 8200,
  "remaining": 1800,
  "proposal": { "count": 3, "estimatedSavings": 900, "partial": true },
  "safety": { "selective": false, "reason": "no-scoped-adapter", "mutation": "none", "recovery": true },
  "accounting": { "pairs": 5, "partial": true, "reductionTokens": 780, "pages": 2, "readTokens": 320 },
  "memory": { "included": 4, "omitted": 1 }
}
```

### Input composition

Budget details can display an optional `composition` object from the same owner-only status response. It describes the same measured step and uses no extra browser request. The estimate comes from `source: "host-token-meter"`. Its `basis` is `estimated`, `usage` when calibrated with prior model usage, or `none` for a missing baseline. Prior usage does not measure the current request.

| Field | Meaning |
| --- | --- |
| `system`, `conversation`, `toolResults`, `other` | Route-priced whole surface messages classified by event kind. Conversation includes user and assistant messages. Embedded tool calls and Memory content remain inside their containing messages. |
| `scannedNodes`, `totalNodes`, `unscannedSurface` | Attribution covers at most the last 256 ordered surface nodes. Earlier surface prices stay together in the unscanned bucket. |
| `pending` | Estimated messages waiting to enter the measured step. |
| `unattributed` | Host pressure total minus priced surface. It can include tool definitions, framing and differences from usage calibration. |

The seven token fields sum to `tokens`. Output reserve and remaining headroom stay separate. If the meter lacks compatible node prices, the revision or visible references disagree, or the totals cannot reconcile, the server omits composition and retains the headline estimate. Neither message bodies, event IDs nor the meter's raw usage object are sent. The UI shows a localized unavailable message for absent or invalid composition and hides the detail during stale or denied reads. Bounded read-only history is already implemented; trend visualization, per-task budgets and Memory-specific attribution are separate work.

### Interaction and accessibility

- Fetch once on opening an active conversation and once per explicit refresh. Coalesce repeated clicks. No polling. Time out a read after 15 seconds as a transient failure. Abort on close or scope change and ignore old completions by request identity. A response for a different session counts as a failure and clears the summary. Reset all protected state on session, version or authorization changes.
- With no selection, invite the owner to open a conversation. With `available:false`, clear old metrics, meter and proposal. Show safety if authorized. For `scope-changed` or `model-limits-changed`, explain that a new measured step is needed. Otherwise say “No current estimate.” Avoid guessing a specific cause.
- During a same-scope refresh, keep the last authorized summary and close any open drawer. On transient failure mark the summary stale, retain both original times and hide the preview, recovery and Memory evidence and the **Budget details** button until retry. With no earlier summary, show the failure with **Retry**. HTTP 401/403 clears all data including accessibility text, cancels outstanding work and requires manual retry. Never show raw server messages.
- Use the kit's wrapping grid at 12 px gaps. At 360 px panel width stack metrics, allow the title to wrap and keep Refresh reachable. At 200% zoom avoid horizontal page scrolling. The detail drawer follows the width of the host panel, not the window. Below 900 px it is a full-width modal that traps Tab, and Escape closes it unless IME composition is active. At 900 px or wider it is non-modal and leaves Escape to the host composer. Close restores focus to the opener, or to the Refresh area when the opener disappeared. Announce the refreshed time politely in a live region without reading every number. Failures and denial use an alert.

### English and Chinese labels

The client's paired English and Chinese dictionary is the runtime source. The shared test asserts that both dictionaries have the same keys and no empty value. Times and counts are concatenated after the label, so the labels carry no placeholders. This table lists the main runtime labels by key.

| Key | English | 简体中文 |
| --- | --- | --- |
| title | Context | 上下文 |
| left | Input tokens left | 剩余输入 Token |
| used | Input budget used | 输入预算使用率 |
| reserve | Output reserve | 输出预留 |
| measured | Measured | 测量时间 |
| refreshed | Refreshed | 刷新时间 |
| observe | Observe | 观察 |
| shadow | Preview | 预览 |
| readonly | Read-only | 只读 |
| threshold | Preview threshold reached | 已达到预览阈值 |
| partial | Partial scan | 仅扫描部分内容 |
| savings | Estimated reduction | 预计减少 |
| growth | Estimated growth | 预计增加 |
| fallback | Prune requested. Selective writes unavailable. Preview only. | 已请求压缩，但不支持定向写入，仅提供预览。 |
| recovery | Recovery | 原文读取 |
| enabled / disabled | Reader enabled / Reader disabled | 已启用读取 / 未启用读取 |
| unavailable | No current estimate. Check again after the next step. | 暂无有效估算，请在下一步执行后刷新。 |
| scope-changed | Session changed. Wait for a new step. | 会话范围已变化，请等待下一步测量。 |
| model-limits-changed | Model or limits changed. Wait for a new step. | 模型或额度已变化，请等待下一步测量。 |
| stale | Refresh failed. Showing the last measurement. | 刷新失败，当前显示上次的测量结果。 |
| denied | Owner access required. | 仅会话所有者可查看。 |
| failed | Could not load context. | 无法加载上下文。 |

Refresh, retry, close and the remaining labels follow the same rule. Change both languages together.

### Future engine views

N5a already supplies bounded read-only measurement history. Keep the tab read-only. Any future compression rows must distinguish estimates, confirmed changes, durable recovery and verified delivery; an uncertain outcome disables repeat actions until reconciliation. Expansion requires a separate supported transaction. Future controls remain conditional on the [future-capability register](future-capabilities.md) and the [native release evidence](native-compression-engine.md#release-and-evidence); the UI itself cannot grant approval. No existing status response supplies that proof.

### Acceptance plan

| Check | Expected result |
| --- | --- |
| Open the example with only Context installed | Budget and preview work. Memory row is absent. No Observability request. |
| Compare with Timeline for the same session, model filter cleared | Input, budget, mode, action and measured time agree. A historical date range never changes the estimate. Timeline may also show a mode this tab does not accept. |
| Exercise 0%, 75%, 90%, 100%, 105% and an unknown budget | Exact zero, distinct threshold and band, critical state, full state, overflow and unknown remain distinguishable. |
| Append a visible node, change model limits, then switch sessions during refresh | Stale preview disappears on the next read. Invalid estimates clear. Late responses cannot repopulate the old session. |
| Test denied access, timeout, recovery disabled and missing Memory | Denial clears everything. Only a transient same-scope failure retains a stale summary. No implicit retry. |
| Seed synthetic secrets in candidate IDs, tool text and pin content | Neither response, rendered tree nor accessible labels contain the canaries. No recovery read or write occurs. |
| Test both locales, dark and light themes, keyboard, 360 px, 900 px and 200% zoom | All values, units, warnings and controls remain readable. Below 900 px the drawer traps Tab and Escape closes it. At 900 px or wider Escape stays with the host. Focus returns to the opener. |

See the [implementation register](../evidence/core-delivery.md#context-conversation-tab) for automated evidence. Live comparison with Timeline, narrow layout, zoom, focus, theme, IME and screen-reader checks remain open.

## Observability

**Current.** The [Observability server](../../dsh-observability/index.js) exposes owner-only overview, timeline and status reads. Trace list and detail routes depend on trace capture. [Investigation guide](operations.md#investigate-a-run)

**Current · P2-4.** The [expandable trend panel](operations.md#tool-failures-over-time) shows errors over ended calls, categories, unmatched groups and mean time to matching success. Unknown durations display a dash. The model filter hides tool trends.

| View | Layout and drill-down |
| --- | --- |
| Overview | Start with range and model. Lead with model-call costs separated by source and currency, then token totals with their independent field coverage denominators. Place turn outcomes and reliability next, followed by latency. Keep all-model routing decision charges in a separate disclosure; a model filter does not scope those charges. Expand failure reason counts on demand, in descending count order. With no report, leave the value unknown instead of deriving a cache ratio from incompatible fields. In Reliability, separate failed, aborted and unsettled model attempts, recovered steps, tool errors and missing ends. Clear the model filter to inspect tool repeats. |
| Sessions | Select a lead. On the first page with model and version filters cleared, label workflow totals as retained history for the lead and direct children. Place live warnings near the affected work. Keep the live Context time separate. |
| Traces | Show root turns, status and loaded count. Keep complete model identifiers readable and wrapping, and use the page Refresh for both traces and costs; label the independent cost action **Refresh costs**. Open a run to inspect its task tree, then a span for metadata. Below 672 px of detail width, switch between the tree and inspector with **Back to tree**. At or above 672 px, use a 300 px inspector alongside the tree. |

**Acceptance.** Three ended errors with one known tool and cause in the same session version and turn yield two repeats. A matching later success can retire a live warning while the historical repeats remain. Preserve the ≥ marker on bounded counts. Keep tool arguments and their hashes out of diagnostics. Show unknown cost when coverage is missing. Keep currencies, estimated charges and routing decision costs separate.

**Request volume.** For 100 terminal rows, expect zero per-row detail reads. Poll the first trace page every 10 seconds for running results or 8 seconds for terminal results. Pause list polling after loading more pages and while hidden. Poll only running details. Closing a drawer must not reload the list.

## Model Routing

**Current.** The [Routing tab](../../dsh-model-routing/client.js) reads `/model-routing/state`. Keep the policy summary visible through incomplete configuration, no decisions and zero filter matches. Only the last case calls for **Clear filters**. Policy settings are read-only. Expand **Configured models** in Current policy to inspect the owner response's route count, enabled count, full provider/model IDs, tier, tool/image/local flags, exact context windows and declared alias bindings. Missing values stay unknown; configured/enabled does not establish task eligibility. This disclosure does not make another request.

**Current · 15 December UI follow-up.** Loaded decisions have a local AND-word search over task, summary, decision IDs, child ID and the four recorded model fields. Evidence filters separate matched model identity, endpoint mismatch, known failed execution and unconfirmed evidence. Clear filters remains visible at zero matches; changing either control closes detail and makes no HTTP request. Counts refer to loaded records only, and policy and event views remain independent.

Rows and details flag actual endpoint differences against recorded recommendation/dispatch and, for strict or alias requests, the exact requested pair. Preferred requests may legitimately fall back. A response without a comparable expected pair stays unconfirmed. A matching model identity does not establish successful task completion: known failure outcomes retain an error tone. Details show exact/alias/preferred/automatic intent, with legacy missing intent shown as Unknown.

**Current · P2-5.** The V2 ranking shows revision, sample size and age-weighted count. Show verified judgments over recommendations, decayed weight and raw Wilson intervals by task separately from all owner verdicts. Leave promotion decisions to [offline review](operations.md#review-readiness-by-task). Keep endpoint cooldown separate from revision-specific feedback.

**Layout.** Put task, decision time and outcome on each row. Show the requested, recommended, dispatched and reported-response identifiers directly in the row, including explicit unknowns and accessible labels. In detail, show the evidence below before candidate scores. Keep requested, configured and effective locality distinct. Show ordered bindings, actual strategy, fallback and the first actionable rejection. Label shadow choices as hypothetical.

| Evidence in the decision | Display | Inference to avoid |
| --- | --- | --- |
| Request and constraints | Task, requested model if any, locality and applicable binding | A requested model is authorized. |
| `route` | Recommended provider and model, or the rejection reason for an empty result | A recommendation created a child. |
| `childRequestedModel` | Model requested for dispatch | The model responded. |
| `executed` | Reported execution, with discrepancies visible | Execution implies owner acceptance. |

**Acceptance.** For a strict edit with no eligible candidate, explain the failed constraint and stop that dispatch. Do not offer a bypass. An independently observed child can appear without a recommendation. Preserve that distinction even when its model matches a candidate.

For a completed item with a recommendation ID, the owner can choose **Accept** or **Needs rework**. Disable both while posting to `/model-routing/outcome`. On a transient failure show Retry for the same ID and verdict. After access denial, Retry only reloads state. Confirm only after success. A saved verdict and an [attributable learning sample](operations.md#execution-feedback-and-replay) have different evidence requirements.

## Acceptance record

For optional [Desktop observations](../development.md#desktop-and-ui-acceptance), use a disposable profile. Repeat at 360, 768, 900 and 1120 px in English and Chinese. The kit drawer changes between modal and non-modal at 900 px. Record build, panel width, locale, fixture, expected and observed result, request counts and redacted evidence. Include a narrow panel inside a wide window.

| Fixture | Pass condition | Source checks |
| --- | --- | --- |
| Memory conflict open during refresh, then owner denial | No stale preview, selection or announcement survives denial. | [Memory client](../../dsh-memory/test/client.test.js) |
| Memory activity or snapshot denied while the other request stalls | Clear both panels immediately. Retry ignores late responses from the denied batch. Switching sessions starts clean. | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |
| Routing feedback denied during refresh or state denied during a write | Close the drawer, clear the previous query and ignore late responses. Retry reads state without replaying a write. | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |
| Shadow preview followed by a session switch | The previous estimate disappears. No original text appears in history. | [Context](../../dsh-context/test/context.test.js) and [Timeline](../../dsh-observability/test/client.test.js) |
| Context tab: refresh fails, then 401 or 403, then a refresh after the session changed | A failure keeps a stale summary. Denial clears everything and needs a manual retry. A late reply cannot repopulate the old session. See the [Context acceptance plan](#acceptance-plan). | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |
| Deny a second event page while a run is polling | Clear the inspector, list and cost. Returning to the tab must not restart requests. Retry fetches fresh data without reopening the old selection. | [Trace access and recovery](operations.md#recover-a-denied-trace-view) |
| Delay the first detail response in a wide window | At 360 px the loaded detail replaces the tree on span selection. At 672 px the tree stays visible. Back restores focus to the remounted button or the panel. | [Observability client](../../dsh-observability/test/client.test.js) |
| Trace span open during Chinese input, then two Escape presses after composition | Span closes first, run second. Focus returns to the triggering row. | [Observability client](../../dsh-observability/test/client.test.js) |
| Routing with zero matches, then a completed recommendation | Reset restores rows. Double activation during a pending verdict sends one write. | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |

The linked tests cover parts of these scenarios. Manual observations can supplement source coverage for keyboard, real IME, screen reader and zoom. Verify API behavior through the supported Host interface. The shared test `all four clients embed exactly the canonical responsive kit` in the [shared UI suite](../../scripts/ui/shared-ui-kit.test.js) asserts byte-level kit parity for Memory, Context, Model Routing and Observability. Optional Desktop keyboard, IME, screen-reader, zoom and request-volume observations remain open. Track source fixes in the [capability status table](#prototype-adoption-and-capability-status), execution in the roadmap and actual acceptance in the implementation register.


## Supported UI delivery · 15 December 2026

| Review finding | Checkout change | Evidence and limit |
| --- | --- | --- |
| Responded endpoints were always green even when different | Explicit mismatch label and detail notice; known execution failure retains error tone; unmatched provenance stays neutral | Pure classification and rendered conversation tests; no new execution evidence inferred |
| Decision lists lacked search and evidence filtering | Loaded-record search, five evidence choices, visible Clear filters and matching/loaded count | Search, reset, zero matches, no-extra-request and denial checks |
| Three clients used viewport fallback instead of supplying host width | Memory, Routing and Traces now supply hostRef; Context already did | Shared narrow-host observer test and Routing host-reference integration; live host layout still pending |
| Fourth Memory metric silently disappeared | Shared metrics preserve all supplied cards | Four-card regression; no fabricated counters |
| Long evidence rows could squeeze labels | Wrapping rows and section headings across all four embedded kits | Canonical-copy parity and wrapping assertions; real zoom/IME/screen-reader checks remain pending |

This delivery adopts supported portions of the proposal. Project Continuity has a delivered read contract but remains a UI task. Active Compression/Recovery actions, task-level Analytics and settings editors remain feature-gated work; the standalone prototypes are still synthetic references. No unsupported screen, configuration write or provider request is introduced. See the [dated evidence](../evidence/core-delivery.md#supported-ui-review-and-delivery).
