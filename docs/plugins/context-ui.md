# Context conversation tab

**Implemented in the checkout · DSH 0.3.0-rc.2 · 14 December 2026**

The owner should be able to answer three questions at a glance. How much input space was left at the last measured step? Did Context change anything? Can I recover an earlier tool result?

Open **Context** beside Memory and Routing in the conversation. Keep [Observability → Sessions → Timeline](ui-design.md#context) compact for investigations across events. Both views describe the same session estimate. Context works without Observability, Memory or Routing. The first release has no global dashboard, history chart, settings editor or write controls.

## First screen

This example shows a synthetic conversation in preview mode. Each row below represents one visual group, in reading order.

| Region | Visible content | Interaction |
| --- | --- | --- |
| Header | **Context** · Session a51…e92 · v4 · Measured 09:40:12 | Refresh |
| Status | **Preview** · High pressure · Read-only | No mode switch |
| Three metric cards | **1,800** input tokens left · **82%** used · **4,096** reserved for output | Read only |
| Input budget | **8,200 / 10,000 tokens** · 82% filled · Window 14,096 | Budget details |
| Preview | **3 candidates** · Estimated reduction 900 tokens · Partial scan | Preview details |
| Recovery | **Reader enabled** · 2 pages read · Estimated reads 320 tokens | Recovery details |
| Memory | **4 pins included** · 1 omitted | Show scope and interpretation inline |
| Footer | Refreshed 09:41:03 · Estimates reflect the last measured step | No background countdown |

Emphasize **1,800 tokens left**. Keep 8,200 as the measured input even when the preview predicts a reduction. A refresh reads the latest snapshot. It cannot trigger a new step, force a model lookup or improve the measurement time.

At ordinary pressure in Observe mode, collapse Preview to one line, “Observation only. No preview requested.” When recovery is disabled, show one muted line, “Reader disabled.” Keep the budget and safety status visible even in a short panel. Omit the Memory row when its optional counts are unavailable.

## Shared visual language

Use the [canonical kit](../../scripts/ui/shared-ui-kit.js) and the [Memory conversation tab](../../dsh-memory/client.js) as the layout reference. Follow [Routing](../../dsh-model-routing/client.js) for evidence rows and [Observability](../../dsh-observability/client.js) for time, units and partial coverage. Use the Desktop theme in both light and dark modes.

| Component | Context use |
| --- | --- |
| `uiPageHeader`, `uiShortId`, `UI_MONO`, `uiBtn` | Title, shortened session ID, version, measured time and one Refresh button. Avoid project paths. |
| `uiStatusBadge`, `uiChip` | Effective mode, pressure band and read-only state. Pair tone with text. Use neutral for unknown and warning for partial or elevated pressure. Reserve error for denial, failure or overflow. |
| `uiMetrics`, `uiFmtNum` | Three cards in the kit's existing order and grid. Use exact localized token counts. Never abbreviate away a small remainder. |
| `uiCard`, `uiSectionTitle` | Budget summary and a single evidence card. Use the kit's border, radius and typography. |
| `uiListRow`, `uiDetailDrawer` | One selectable row per detail. The drawer reads the displayed snapshot and makes no further requests. |
| `uiAsyncState`, `uiLoading`, `uiEmpty`, `uiErrorBox` | Loading, empty, stale, denied and retry states following the [shared rules](ui-design.md#state-transitions). |

The only new visual is a slim input meter inside the budget card. Use a native meter with a localized accessible name and value text. Use theme surface and accent colors, with warning or failure indicated in the adjacent text. Fill against the input budget only. The reserve sits outside that denominator. Do not stack predicted savings or recovery reads onto this meter. No animation, gradient, donut or extra palette.

The [client](../../dsh-context/client.js) embeds the kit verbatim. The [interaction tests](../../scripts/ui/shared-ui-kit.test.js) verify parity. Keep the meter local unless another client adopts it. A shared change must reach every embedded copy.

## Details and arithmetic

**Budget.** Show model window, output reserve, input budget, measured input and remaining space in that order. Use the validated snapshot. For the example, 14,096 − 4,096 = 10,000 and 10,000 − 8,200 = 1,800. Explain that pending messages count toward input. The model's final serialized request, actual usage and a child's budget may differ.

- Derive percentage from `tokens / budget` only for a positive budget and consistent nonnegative safe integers. Validate `window - reserve === budget` and `remaining === max(0, budget - tokens)`. Hide inconsistent figures together. Keep valid safety information.
- Above capacity, cap the visual fill at 100% and show the actual percentage and excess in text. At 10,500 / 10,000 show **105% used · 500 tokens over · 0 left**. At exactly 100% show **No room left**. Never infer overflow from a rounded percentage.
- Use [pressureBand](../../dsh-context/planner.js) via the returned `band`. Healthy, normal, elevated, high and critical begin at 0%, 50%, 70%, 80% and 90%. The independent `pressure` flag compares input with the configured threshold. At the default 75%, show **Elevated · Preview threshold reached** in shadow mode. Do not hardcode a threshold marker or derive a band from rounded text.

**Preview.** Show the effective mode and latest action. For `fallback: no-scoped-adapter`, explain “Prune requested. Preview only because selective writes are unavailable.” The read-only label describes this plugin. The host may compact independently.

| Snapshot | Copy or behavior |
| --- | --- |
| `observe` | Observation only. No estimate of savings. |
| `shadow` with `none` | Threshold not reached. Show this only when pressure is normal. |
| `proposed` | Aggregate candidate count and estimated savings. Label partial coverage next to the estimate. |
| `no-gain` | No estimated reduction. Show zero only when confirmed by the proposal. |
| `turn-unverified` | Current turn could not be verified. |
| `unavailable` or missing required proposal | Preview unavailable. Remove prior details immediately. Keep any valid step estimate. |

Do not expose candidate IDs, preview text or a simulated “after” balance. Never offer Apply, Prune, Undo or a configuration toggle. The [RC2 safety probe](context-redesign.md#active-safety-result) still found changes to protected results.

**Recovery.** Separate visible replacement pairs from session reads. Show measured pairs, signed estimated reduction and partial coverage on the first line. A reduction of −120 reads “Estimated growth 120 tokens.” Show successful pages and estimated read tokens on the second line. Never subtract these quantities or treat pages as unique results. Missing accounting means unknown. An enabled reader cannot guarantee a specific original exists. Explain how to use `context_status` and then `context_read` in the owning conversation. Opening this drawer must never invoke either tool.

**Memory.** Use only validated included and omitted pin counts. Zero is meaningful. Counts describe available pin evidence and cannot establish that a model received or followed a rule. Do not display rule text, recall queries, routing advice or child token allowances.

## Owner read contract

The [manifest](../../dsh-context/package.json) registers the conversation client. The [owner handler](../../dsh-context/status.js) mounts when both webServer and sessions are available. It shares [status logic](../../dsh-context/index.js) with the tools. Timeline keeps its independent projection.

`GET /context-status/session?sessionId=<encoded-id>`

1. Enforce Desktop owner access before resolving the active profile's live session. Use the host's authoritative identity, version and scope. Never take a directory, profile, model or recovery permission from the browser. Return private, no-store responses. Use the same unavailable result for absent and inaccessible session identities within an authorized request.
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

## Interaction and accessibility

- Fetch once on opening an active conversation and once per explicit refresh. Coalesce repeated clicks. No polling. Abort on close or scope change and ignore old completions by request generation. Reset all protected state on session, version or authorization changes.
- With no selection, invite the owner to open a conversation. With `available:false`, clear old metrics, meter and proposal. Show safety if authorized. For `scope-changed` or `model-limits-changed`, explain that a new measured step is needed. Otherwise say “No current estimate.” Avoid guessing a specific cause.
- During a same-scope refresh, keep the last authorized summary. On transient failure mark it stale, retain both original times, dismiss the drawer and hide preview and optional evidence until retry. HTTP 401/403 clears all data including accessibility text, cancels outstanding work and requires manual retry. Never show raw server messages.
- Use the kit's wrapping grid at 12 px gaps. At 360 px panel width stack metrics, allow the title to wrap and keep Refresh reachable. At 200% zoom avoid horizontal page scrolling. Use a single full-width drawer on narrow panels. Close restores focus to the row or header. Escape closes the narrow modal. Wide drawers leave Escape to the host composer. Preserve scroll. Announce refresh outcomes politely without reading every number.

## English and Chinese labels

| Key | English | 简体中文 |
| --- | --- | --- |
| context_title | Context | 上下文 |
| input_left | Input tokens left | 剩余输入 Token |
| input_used | Input budget used | 输入预算使用率 |
| reserve | Output reserve | 输出预留 |
| measured | Measured {time} | 测量时间 {time} |
| refreshed | Refreshed {time} | 刷新时间 {time} |
| observe | Observe | 观察 |
| shadow | Preview | 预览 |
| readonly | Read-only | 只读 |
| preview_partial | Partial scan | 仅扫描部分内容 |
| savings | Estimated reduction {n} tokens | 预计减少 {n} Token |
| growth | Estimated growth {n} tokens | 预计增加 {n} Token |
| fallback | Selective writes unavailable. Preview only. | 不支持定向写入，仅提供预览。 |
| reader | Recovery reader | 原文读取 |
| unavailable | No current estimate | 暂无有效估算 |
| stale | Last refresh failed. Showing earlier data. | 刷新失败，当前显示上次的数据。 |

These are design labels. The paired English and Chinese dictionary in the client supplies the runtime wording, including refresh, retry, close and denial messages.

## Future engine views

The [native rollout](native-compression-engine.md#release-and-evidence) adds history and compression details in stages. Keep the current tab read-only. Future rows should show estimates, confirmed changes, durable recovery and verified delivery with distinct labels. An uncertain outcome disables repeat actions until reconciliation. A successful read increments paging counters only. Expansion requires a separate supported transaction. Future controls appear only after the manual Desktop gate and call the same host-authorized service path as direct tool requests; the UI itself cannot grant approval. No existing status response supplies that proof.

## Acceptance plan

| Check | Expected result |
| --- | --- |
| Open the example with only Context installed | Budget and preview work. Memory row is absent. No Observability request. |
| Compare against unfiltered Timeline for the same step | Shared values and measured time agree. A historical date range never changes the estimate. |
| Exercise 0%, 75%, 90%, 100%, 105% and an unknown budget | Exact zero, distinct threshold and band, critical state, full state, overflow and unknown remain distinguishable. |
| Append a visible node, change model limits, then switch sessions during refresh | Stale preview disappears on the next read. Invalid estimates clear. Late responses cannot repopulate the old session. |
| Test denied access, timeout, recovery disabled and missing Memory | Denial clears everything. Only a transient same-scope failure retains a stale summary. No implicit retry. |
| Seed synthetic secrets in candidate IDs, tool text and pin content | Neither response, rendered tree nor accessible labels contain the canaries. No recovery read or write occurs. |
| Test both locales, dark and light themes, keyboard, 360 px and 200% zoom | All values, units, warnings and controls remain readable. Drawer focus returns predictably. |

See the [implementation register](implementation.md#context-conversation-tab) for automated evidence. Live comparison with Timeline, narrow layout, zoom, focus and theme checks remain open.
