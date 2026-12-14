# Desktop UI design for the four DSH plugins

Use this guide to decide what belongs on each screen, what the owner can do there and what to show when evidence is missing. **Current** describes the checkout. **Layout** and **Acceptance** specify the intended experience. **Proposed** requires further work. The examples use fictional data. No live Desktop acceptance is implied.

## Navigation and ownership

| Owner question | Start here | Open next | Scope to keep visible |
| --- | --- | --- | --- |
| Which rule is active? | [Memory](#memory) status page | Record or conflict comparison | Project or global, record state, sample size |
| How much room remains? | Conversation → [Context](#context) | Observability → Sessions → Timeline for event history | Live session, measurement time, mode |
| Why did the run stall? | [Observability](#observability) → Overview | Sessions for workload, Traces for one turn | Time range, filters, data coverage |
| Why was this model selected? | Conversation → [Routing](#model-routing) | Decision detail, then Sessions for execution | Task, effective policy, decision time |

Keep navigation usable with any one plugin installed. These paths describe manual navigation. Do not assume a shared database, automatic deep links or a fourth sidebar page. See [component ownership](architecture.md#ownership-and-storage).

**Example investigation.** An edit has a recommendation but no answer. Open the Routing decision and check whether the host requested a child. In Sessions, inspect that child's reported model and attempts if available. If the lead is under context pressure, inspect its own live estimate separately. Check Memory activity only for evidence of recall. Missing child telemetry leaves execution unconfirmed. A retrieved rule alone cannot explain a model choice.

## Shared layout and interaction

Use the [shared UI kit](../../scripts/ui/shared-ui-kit.js) for all four clients. Context also contributes a summary to Timeline. Measure the available panel inside Desktop, including when the window is wide and the sidebar is open.

| Reading order | Wide panel | Narrow panel |
| --- | --- | --- |
| 1. Location | Title, scope, last successful refresh and actions | Wrap the scope below the title. Keep refresh reachable. |
| 2. Decision | Primary value with unit, coverage and any warning | Put the warning beside its value in reading order. Stack secondary metrics. |
| 3. Evidence | Filters above rows, selected row marked in text | Wrap filters. Keep active choices and reset visible even with zero matches. |
| 4. Detail | Drawer or adjacent inspector with a named close button | Use a single detail view with Back or Close. Restore selection and scroll on return. |

Use theme text and surface colors for content, accent for selection, warning for partial or stale evidence, failure for denied or failed operations and success for confirmed outcomes. Pair every tone with text. Use monospace for IDs, allow long values to wrap and keep user content verbatim. Translate interface labels in English and Chinese together. Keep the unit and denominator visible at 200% zoom.

### State transitions

| Event | Visible result | Interaction |
| --- | --- | --- |
| First load | Show the requested scope and loading state. No zero totals yet. | Keep focus on the initiating control. |
| Empty response | Explain whether nothing was captured, the sample is partial or filters excluded all rows. | Offer the relevant action, such as clearing filters. |
| Refresh in the same scope | Keep authorized rows during refresh. On transient failure show the last successful time and a stale warning. | Retry the same query. Never advance the timestamp on failure. |
| Scope, filter or session changes | Reset incompatible details, totals and cursors. | Ignore late responses from the old request, including after closing a drawer. |
| HTTP 401 or 403 | Remove protected rows, previews, details and accessible announcements. | Require a fresh authorized read before redisplay. |
| Missing optional service or disabled capture | Identify the unavailable evidence. Preserve the rest of the view. | Avoid automatic retries against an unavailable feature. |

For a modal drawer, move focus inside and trap Tab. Escape closes the innermost detail first. Ignore Escape during IME composition. Return focus to the opener, or the list when its row disappeared. Announce the cleared selection once.

## Memory

**Current.** The [Memory client](../../dsh-memory/client.js) separates cross-project inventory from conversation activity. The status page reads `/memory-status/web`. The conversation uses `snapshot` and `session` under the same prefix. **Open dashboard** launches the separate owner-only HTML view. [Record and access rules](memory.md#status-and-user-interfaces)

**Layout.** Lead with the effective save and recall settings, storage health and sample coverage. Make the record list the main workspace. Keep process-local activity separate from persistent inventory.

| Area | Information and interaction |
| --- | --- |
| Find a record | Search text, tag or ID. Narrow by project, scope and status. Disambiguate identical repository names with a path or project key. Label counts relative to the loaded sample. |
| Inspect a record | Show content, kind, scope, pin state and expiry before provenance and IDs. Resolve the selected ID against refreshed visible rows. Close the drawer if it disappears. |
| Compare conflicts | **Show more groups** requests ten more groups. **More members** pages individual groups by ID. **Open record** clears filters and fetches an unsampled active member when necessary. |
| Review activity | Show the session and last search separately from saved counts. Resolve previews from current records. After a restart, empty activity can coexist with saved records. |

**Acceptance.** Given a global `build.tool = npm` and a project override `build.tool = pnpm`, the two scopes do not create a conflict. For two active lineages sharing the key in one project, compare both without writing. Use [authorized tools](memory.md#review-expiry-and-conflicts) for changes and refresh afterward. A reused fact is insufficient evidence that a directive was pinned.

**Current · P2-1 and P2-2.** The owner can compare paged conflict previews, inspect search counts and confirm use of the latest retrieval once. [Review retention](memory.md#review-usage-and-retention) shows advisory expiry and age hints. Keep retrieval and confirmed use distinct.

## Context

**Current.** The [Context conversation tab](context-ui.md) uses the shared kit for a standalone budget, preview and recovery view. Keep the existing Timeline summary available independently.

**Current.** The [Context service](../../dsh-context/index.js) supplies a synchronous snapshot to the [Timeline client](../../dsh-observability/client.js). Display it for one session with the model filter cleared. The surrounding date range applies to history. The estimate describes the live session and needs no extra HTTP request.

**Layout.** Place one compact section above historical events. Keep measurement time, mode and last action together. Lead with estimated input divided by the available input budget. The budget already excludes the output reserve.

| Synthetic display | Interpretation |
| --- | --- |
| Observe · 09:40 · 7,500 / 10,000 tokens | About 2,500 input tokens remain at this measurement. This is an estimate for this session only. |
| Preview · 3 candidates · estimated reduction 900 tokens · partial | The scan covered a subset. Keep the original input figure unchanged. |
| Historical native operation · 5 results changed | A native operation reported five changes. The count gives no measured token reduction. |
| Estimate unavailable | Missing service, inactive session or mismatched version. Keep historical events visible. Omit this section entirely for multiple sessions or a model filter. |

**Acceptance.** A failed native pass may have changed results. Never infer zero changes or present the preview as a safe write set. Keep candidate IDs and original text out of Timeline. For recovery use `context_status` then `context_read` in the [owning session](../../dsh-context/README.md). Keep Timeline read-only. The [future engine views](context-ui.md#future-engine-views) require separate authorization and [release gates](native-compression-engine.md#release-and-evidence).

**Current · P2-3.** The panel displays a validated output reserve and explains the legacy prune fallback. With recovery enabled, show signed replacement estimates, measured pair count, partial coverage, successful read pages and estimated read tokens separately. Growth is a negative reduction. Never subtract session reads from a visible subset. Leave unsupported values unknown. Invalidate obsolete estimates when effective limits change.

## Observability

**Current.** The [Observability server](../../dsh-observability/index.js) exposes owner-only overview, timeline and status reads. Trace list and detail routes depend on trace capture. [Investigation guide](observability.md#investigate-a-run)

| View | Layout and drill-down |
| --- | --- |
| Overview | Start with range, model and capture health. Group attempts, latency, token coverage and cost. In Reliability, separate failed, aborted and unsettled model attempts, recovered steps, tool errors and missing ends. Clear the model filter to inspect tool repeats. |
| Sessions | Select a lead. On the first page with model and version filters cleared, label workflow totals as retained history for the lead and direct children. Place live warnings near the affected work. Keep the live Context time separate. |
| Traces | Show root turns, status and loaded count. Open a run to inspect its task tree, then a span for metadata. Below 672 px of detail width, switch between the tree and inspector with **Back to tree**. At or above 672 px, use a 300 px inspector alongside the tree. |

**Acceptance.** Three ended errors with one known tool and cause in the same session version and turn yield two repeats. A matching later success can retire a live warning while the historical repeats remain. Preserve the ≥ marker on bounded counts. Keep tool arguments and their hashes out of diagnostics. Show unknown cost when coverage is missing and separate currencies, estimated charges and routing decision costs.

For 100 terminal rows, expect zero per-row detail reads. Poll the first trace page every 10 seconds for running results or 8 seconds for terminal results. Pause list polling after loading more pages and while hidden. Poll only running details. Closing a drawer must not reload the list.

**Current · P2-4.** The [expandable trend panel](observability.md#tool-failures-over-time) shows errors over ended calls, categories, unmatched groups and mean time to matching success. Unknown durations display a dash. The model filter hides tool trends.

## Model Routing

**Current.** The [Routing tab](../../dsh-model-routing/client.js) reads `/model-routing/state`. Keep the policy summary visible through incomplete configuration, no decisions and zero filter matches. Only the last case calls for **Clear filters**. Policy settings are read-only.

**Layout.** Put task, decision time and outcome on each row. In detail, show the evidence below before candidate scores. Keep requested, configured and effective locality distinct. Show ordered bindings, actual strategy, fallback and the first actionable rejection. Label shadow choices as hypothetical.

| Evidence in the decision | Display | Inference to avoid |
| --- | --- | --- |
| Request and constraints | Task, requested model if any, locality and applicable binding | A requested model is authorized. |
| `route` | Recommended provider and model, or the rejection reason for an empty result | A recommendation created a child. |
| `childRequestedModel` | Model requested for dispatch | The model responded. |
| `executed` | Reported execution, with discrepancies visible | Execution implies owner acceptance. |

**Acceptance.** For a strict edit with no eligible candidate, explain the failed constraint and stop that dispatch. Do not offer a bypass. An independently observed child can appear without a recommendation. Preserve that distinction even when its model matches a candidate.

For a completed item with a recommendation ID, the owner can choose **Accept** or **Needs rework**. Disable both while posting to `/model-routing/outcome`. On a transient failure show Retry for the same ID and verdict. After access denial, Retry only reloads state. Confirm only after success. A saved verdict and an [attributable learning sample](model-routing.md#execution-feedback-and-replay) have different evidence requirements.

**Current · P2-5.** The V2 ranking shows revision, sample size and age-weighted count. Show verified judgments over recommendations, decayed weight and raw Wilson intervals by task separately from all owner verdicts. Leave promotion decisions to [offline review](model-routing.md#review-readiness-by-task). Keep endpoint cooldown separate from revision-specific feedback.

## Acceptance record

Use the [Desktop checks](../development.md#desktop-and-ui-acceptance) in a disposable profile. Repeat at 360, 768, 900 and 1120 px in English and Chinese. Record build, panel width, locale, fixture, expected and observed result, request counts and redacted evidence. Include a narrow panel inside a wide window.

| Fixture | Pass condition | Source checks |
| --- | --- | --- |
| Memory conflict open during refresh, then owner denial | No stale preview, selection or announcement survives denial. | [Memory client](../../dsh-memory/test/client.test.js) |
| Memory activity or snapshot denied while the other request stalls | Clear both panels immediately. Retry ignores late responses from the denied batch. Switching sessions starts clean. | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |
| Routing feedback denied during refresh or state denied during a write | Close the drawer, clear the previous query and ignore late responses. Retry reads state without replaying a write. | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |
| Shadow preview followed by a session switch | The previous estimate disappears. No original text appears in history. | [Context](../../dsh-context/test/context.test.js) and [Timeline](../../dsh-observability/test/client.test.js) |
| Deny a second event page while a run is polling | Clear the inspector, list and cost. Returning to the tab must not restart requests. Retry fetches fresh data without reopening the old selection. | [Trace access and recovery](observability.md#recover-a-denied-trace-view) |
| Delay the first detail response in a wide window | At 360 px the loaded detail replaces the tree on span selection. At 672 px the tree stays visible. Back restores focus to the remounted button or the panel. | [Observability client](../../dsh-observability/test/client.test.js) |
| Trace span open during Chinese input, then two Escape presses after composition | Span closes first, run second. Focus returns to the triggering row. | [Observability client](../../dsh-observability/test/client.test.js) |
| Routing with zero matches, then a completed recommendation | Reset restores rows. Double activation during a pending verdict sends one write. | [Conversation checks](../../scripts/ui/shared-ui-kit.test.js) |

The linked tests cover parts of these scenarios. Keyboard, real IME, screen reader, zoom and live request behavior need host verification. Track source fixes, remaining host checks and the five follow-ups in the [review plan](review-plan.md).
