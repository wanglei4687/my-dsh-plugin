# Context conversation tab

**Implemented in the checkout · DSH 0.3.0-rc.2 · 14 December 2026**

The owner should be able to answer three questions at a glance. How much input space was left at the last measured step? Did Context change anything? Can I recover an earlier tool result?

Open **Context** beside Memory and Routing in the conversation. Keep [Observability → Sessions → Timeline](ui-design.md#context) compact for investigations across events. Both views describe the same live session estimate but are separate reads, so each works when the other is unavailable. Context works without Observability, Memory or Routing. The first release has no global dashboard, history chart, settings editor or write controls.

## First screen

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

In Observe mode, at any pressure, replace the Preview row with one line, “Observation only. No preview requested.” When recovery is disabled, show one muted line, “Reader disabled.” Never put the budget, the mode or the Read-only chip behind a disclosure. Omit the Memory row when its optional counts are unavailable.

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

The only new visual is a slim input meter inside the budget card. Use a native meter with a localized accessible name and value text. Use theme surface and accent colors. The fill may take the warning or failure tone, but the adjacent text always states the condition. Fill against the input budget only. The reserve sits outside that denominator. Do not stack predicted savings or recovery reads onto this meter. No animation, gradient, donut or extra palette.

The [client](../../dsh-context/client.js) embeds the kit verbatim, and the [interaction tests](../../scripts/ui/shared-ui-kit.test.js) assert that this copy contains the canonical kit. Keep the meter local to this client unless another client adopts it. A shared change must reach all four embedded copies. The shared-kit parity regression now checks all four clients.

## Details and arithmetic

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

Do not expose candidate IDs, preview text or a simulated “after” balance. Never offer Apply, Prune, Undo or a configuration toggle. The [RC2 safety probe](context-redesign.md#active-safety-result) still found changes to protected results.

**Recovery.** Separate visible replacement pairs from session reads. The row shows **Reader enabled** with successful pages and estimated read tokens. In the drawer, show measured pairs, signed estimated reduction and partial coverage first, then pages and read tokens. A reduction of −120 reads “Estimated growth 120 tokens.” Never subtract these quantities or treat pages as unique results. Missing accounting means unknown. An enabled reader cannot guarantee a specific original exists. Explain how to use `context_status` and then `context_read` in the owning conversation. Opening this drawer must never invoke either tool.

**Memory.** Use only validated included and omitted pin counts. Zero is meaningful. Counts describe available pin evidence and cannot establish that a model received or followed a rule. Do not display rule text, recall queries, routing advice or child token allowances.

## Owner read contract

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

## Input composition

Budget details can display an optional `composition` object from the same owner-only status response. It describes the same measured step and uses no extra browser request. The estimate comes from `source: "host-token-meter"`. Its `basis` is `estimated`, `usage` when calibrated with prior model usage, or `none` for a missing baseline. Prior usage does not measure the current request.

| Field | Meaning |
| --- | --- |
| `system`, `conversation`, `toolResults`, `other` | Route-priced whole surface messages classified by event kind. Conversation includes user and assistant messages. Embedded tool calls and Memory content remain inside their containing messages. |
| `scannedNodes`, `totalNodes`, `unscannedSurface` | Attribution covers at most the last 256 ordered surface nodes. Earlier surface prices stay together in the unscanned bucket. |
| `pending` | Estimated messages waiting to enter the measured step. |
| `unattributed` | Host pressure total minus priced surface. It can include tool definitions, framing and differences from usage calibration. |

The seven token fields sum to `tokens`. Output reserve and remaining headroom stay separate. If the meter lacks compatible node prices, the revision or visible references disagree, or the totals cannot reconcile, the server omits composition and retains the headline estimate. Neither message bodies, event IDs nor the meter's raw usage object are sent. The UI shows a localized unavailable message for absent or invalid composition and hides the detail during stale or denied reads. History, per-task budgets and Memory-specific attribution are separate work.

## Interaction and accessibility

- Fetch once on opening an active conversation and once per explicit refresh. Coalesce repeated clicks. No polling. Time out a read after 15 seconds as a transient failure. Abort on close or scope change and ignore old completions by request identity. A response for a different session counts as a failure and clears the summary. Reset all protected state on session, version or authorization changes.
- With no selection, invite the owner to open a conversation. With `available:false`, clear old metrics, meter and proposal. Show safety if authorized. For `scope-changed` or `model-limits-changed`, explain that a new measured step is needed. Otherwise say “No current estimate.” Avoid guessing a specific cause.
- During a same-scope refresh, keep the last authorized summary and close any open drawer. On transient failure mark the summary stale, retain both original times and hide the preview, recovery and Memory evidence and the **Budget details** button until retry. With no earlier summary, show the failure with **Retry**. HTTP 401/403 clears all data including accessibility text, cancels outstanding work and requires manual retry. Never show raw server messages.
- Use the kit's wrapping grid at 12 px gaps. At 360 px panel width stack metrics, allow the title to wrap and keep Refresh reachable. At 200% zoom avoid horizontal page scrolling. The detail drawer follows the width of the host panel, not the window. Below 900 px it is a full-width modal that traps Tab, and Escape closes it unless IME composition is active. At 900 px or wider it is non-modal and leaves Escape to the host composer. Close restores focus to the opener, or to the Refresh area when the opener disappeared. Announce the refreshed time politely in a live region without reading every number. Failures and denial use an alert.

## English and Chinese labels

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

## Future engine views

The [native rollout](native-compression-engine.md#release-and-evidence) adds history and compression details in stages. Keep the current tab read-only. Future rows should show estimates, confirmed changes, durable recovery and verified delivery with distinct labels. An uncertain outcome disables repeat actions until reconciliation. A successful read increments paging counters only. Expansion requires a separate supported transaction. Future controls appear only after the manual Desktop gate and call the same host-authorized service path as direct tool requests; the UI itself cannot grant approval. No existing status response supplies that proof.

## Acceptance plan

| Check | Expected result |
| --- | --- |
| Open the example with only Context installed | Budget and preview work. Memory row is absent. No Observability request. |
| Compare with Timeline for the same session, model filter cleared | Input, budget, mode, action and measured time agree. A historical date range never changes the estimate. Timeline may also show a mode this tab does not accept. |
| Exercise 0%, 75%, 90%, 100%, 105% and an unknown budget | Exact zero, distinct threshold and band, critical state, full state, overflow and unknown remain distinguishable. |
| Append a visible node, change model limits, then switch sessions during refresh | Stale preview disappears on the next read. Invalid estimates clear. Late responses cannot repopulate the old session. |
| Test denied access, timeout, recovery disabled and missing Memory | Denial clears everything. Only a transient same-scope failure retains a stale summary. No implicit retry. |
| Seed synthetic secrets in candidate IDs, tool text and pin content | Neither response, rendered tree nor accessible labels contain the canaries. No recovery read or write occurs. |
| Test both locales, dark and light themes, keyboard, 360 px, 900 px and 200% zoom | All values, units, warnings and controls remain readable. Below 900 px the drawer traps Tab and Escape closes it. At 900 px or wider Escape stays with the host. Focus returns to the opener. |

See the [implementation register](implementation.md#context-conversation-tab) for automated evidence. Live comparison with Timeline, narrow layout, zoom, focus, theme, IME and screen-reader checks remain open.
