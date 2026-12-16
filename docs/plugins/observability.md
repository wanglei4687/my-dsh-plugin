# DSH Observability

Related architecture guide · [Component boundaries](architecture.md#component-boundaries) · [Desktop UI design](ui-design.md#observability)

Use **Overview** for totals, **Sessions** to investigate a conversation and **Traces** to follow a single root turn across plugins. A long conversation can contain many traces. Session and trace data have independent capture paths and retention limits.

## Investigate a run

1. In Overview, choose a time range and inspect model attempts, latency, retry activity, token coverage and costs. Check writer status for drops before drawing conclusions from missing events.
2. In Sessions, select the lead and clear model and format filters. The first page includes [workflow totals](workflow-governance.md#inspect-a-run) across retained dates for the lead and its direct children. This uses the same timeline request. The date range on the surrounding view does not restrict these totals.
3. Compare selection calls, valid recommendations, dispatch requests, child sessions and reported model executions. Inspect a child row for the actual model and retries. A recommendation alone cannot establish execution. See [Routing evidence](model-routing.md#execution-feedback-and-replay).
4. In Traces, select the root turn and expand its task groups. Inspect routing, model, tool and memory spans in order. A missing optional plugin or dropped event can leave a partial tree. Use the [Trace contract](../trace-contract.md) for correlation, statuses, payload limits and pagination.

The trace list refreshes every 10 seconds while running or every 8 seconds for terminal results. Loading additional pages pauses list refresh. Only running details poll automatically. Distinguish the loaded row count from the full result set. The overview cost for a time window can include other runs and statuses.

## Read the Reliability card

In **Overview**, compare failed model attempts with recovered and affected steps. **Aborted attempts** counts interruptions and aborted finishes. **Unsettled attempts** counts attempt records with no confirmed outcome. Both contribute to the attempt total under the selected range and model. Neither contributes to failed attempts or establishes recovery. A missing counter displays as a dash. A stream start alone does not create an attempt record.

A step recovers when a later assistant sequence completes after its last failure in the same session version, turn and step. A repeated notification adds no attempt. Recovery alone says nothing about final task acceptance.

Clear the model filter to see tool errors divided by ended calls. Missing ends are separate and may arrive later. The card uses the last span timestamp for the window, as did the [8–15 December follow-up](tool-call-reliability.md#weekly-follow-up). The [13 December incident sample](tool-call-reliability.md#evidence-and-counting-rules) used the first timestamp. Align the timestamp rule, session versions, and attempt population before comparing rates. See the [classifier](../../dsh-observability/reliability.js) for the current reason labels.

### Repeated tool errors

Clear the model filter. **Repeated tool errors** counts additional ended errors with the same tool and known reason in one session version and turn within the selected window. Three matching errors contribute two repeats, even across steps. Different children, tools, turns and causes stay separate. Unknown reasons and missing tool names contribute only to overall error totals. A late end can change the count.

The query tracks at most 4,096 distinct groups. A leading ≥ marks a lower bound when additional groups were skipped. The counter cannot establish identical arguments, consecutive retries or eventual recovery. It does not store arguments or trigger retries.

For an active warning, open **Sessions**, select the lead and clear the model and version filters. The [workflow panel](workflow-governance.md#repeated-failure-warnings) compares arguments in memory. Two matching failures can raise one warning. A later matching success retires it. A change of cause supersedes the earlier warning. Only a matching success for the current group counts as recovery. The Overview count retains the historical errors.

## Tool failures over time

Open **Overview → Reliability → Tool failures over time** with the model filter cleared. The existing overview scan divides the selected range into up to six chronological buckets by the last span timestamp. Each bar shows errors divided by ended tool calls and lists the observed error categories. A bucket with no ended calls has no rate. Pending calls stay separate. The panel sends no additional requests.

Recovery statistics use [repeated failure warnings](workflow-governance.md#repeated-failure-warnings). A warning starts at the second matching failure. The elapsed time ends at the explicit matching success in the same session version, turn and failure group. Further errors in the group do not reset the clock. Only matched groups contribute to the mean. Each cause shows matched successes over warnings and its own mean. An unmatched group may have been superseded, expired or closed. This count is historical and differs from live warnings.

For example, warnings at 100 ms and 300 ms for different causes followed by a success matching the second at 500 ms give one match out of two warnings and a 200 ms mean. A window starting at 400 ms has no measurable duration. Successes missing a start are counted separately. Older data without the onset marker cannot establish duration. Capture disabled, missing events or truncation can reduce coverage. At most 4,096 groups are tracked per query. Partial results carry a warning. A matched success does not prove retry intent or task acceptance.

## Recover a denied trace view

A 401 or 403 from the run list, run detail, either pagination request or the cost overview clears the Traces view, including cached facts, selection and cost. Polling stops. After owner access returns, choose **Retry** to fetch the list and overview again. Reopen the run explicitly. A transient cost error such as 503 leaves run navigation available and marks a previous same-window sample stale.

The detail panel measures its own width after the first response. Below 672 px, selecting a span replaces the tree. Use **Back to tree** or Escape to return to the span button. If that row disappeared, focus moves to the detail panel. The expand button in the runtime tree operates independently of the span inspector.

## Read the live context estimate

Open **Timeline** for one session and clear the model filter. The owner sees the last measured time, mode, action and estimated input versus input budget. This snapshot follows the live session independently of the historical date range. A version mismatch, inactive session or unavailable Context service yields an unknown estimate. A model filter or an all-session view omits the panel.

| Mode | How to interpret the row |
| --- | --- |
| Observe | The input estimate includes pending messages. The budget already excludes output reserve. |
| Shadow | Candidate count and projected token reduction apply to the inspected subset. A partial flag indicates a bounded scan. No tokens have been removed by this preview. |
| Legacy prune setting | Current Context reports Preview with a read-only explanation. Older plugins may still report actual native changes. |

The panel shows output reserve only when the window minus that reserve matches the input budget. The owner-only timeline request reads a synchronous snapshot. It neither polls an extra endpoint nor stores candidate IDs, prompts or evidence. A rejected or delayed service leaves history available. The V2 trace envelope stays unchanged. Use provider usage for billing and [Context operations](../../dsh-context/README.md) for recovery.

When Context recovery is enabled, Timeline can also show [replacement and read accounting](../../dsh-context/README.md#replacement-and-read-accounting). A partial estimate covers only the measured pairs. Recovery pages accumulate across reads for the live session instance. These local token estimates cannot establish net savings or provider charges.

## Configure capture

The [bundle](../../dsh-observability/cordis.patch.yml) enables session capture, advisory execution monitoring and Workflow Trace. The following settings illustrate the **code defaults** when the plugin is loaded without overrides.

```yaml
enabled: true
databasePath: "~/.dsh/dsh-observability/observability.sqlite3"
retentionDays: 30
execution:
  enabled: true
workflowTrace:
  enabled: false
  queueSize: 2048
  batchSize: 64
  flushIntervalMs: 250
  retentionDays: 30
  budgetMiB: 256
  maxEventBytes: 16384
  staleSpanGraceMs: 300000
  exportEnabled: false
```

Use an absolute database path or a path starting with `~/`. Session retention accepts 1–3650 days. The profile comes from the host base URL with a Desktop fallback. Keep `__legacy__` and `~legacy` reserved. Trace export must remain disabled. Reload the plugin after changing the effective configuration.

With `execution.enabled` on, the lead can call `workflow_status` for aggregate advice even with trace capture off. See [workflow settings](workflow-governance.md#configure-observability) for warning thresholds, repeat detection and checkpoint guidance. Turning off Workflow Trace removes its ingest service and read routes; it does not delete previously persisted events or restore dropped ones. Re-enabling can expose retained rows subject to retention and storage cleanup. Memory and Routing continue to work independently.

## Proposed compression evidence

The current [Context tab](context-ui.md) and Timeline expose estimates. For the [native engine](architecture.md#native-compression-architecture), separate four observations.

| Claim | Required evidence |
| --- | --- |
| Planned reduction | Same-meter estimate for the selected span and framed checkpoint |
| Committed replacement | Host replacement covers the approved sources and preserves protected nodes |
| Durable replacement | Authoritative persistence evidence and replay verification in acceptance tests |
| Delivered checkpoint | The next matching model request contains the expected projection |

A cancelled or timed-out operation can have an uncertain outcome. Preserve that state until reconciliation. Measure compression latency separately from ordinary steps. Include summary calls, retries, recovery pages and cache charges in matched cost comparisons. Never infer zero from missing usage. The [trace constraints](../trace-contract.md#native-compression-boundary) apply before adding any fields.

## Interpret costs

A provider-reported charge takes precedence. Otherwise the writer looks up the applicable dated `pricing` entry by provider and model. Prices are per million tokens. The estimate uses input, output, cache read and cache write rates. An omitted cache write rate falls back to the input rate. Editing a rate does not reprice previously written spans.

Keep currencies and provider charges separate from estimates. The bundle supplies one flat rate for `deepseek-official/deepseek-v4-pro`. A flat rate cannot reflect time-of-day discounts. Missing prices or usage can leave unknown cost. Check coverage before comparing sessions. Auxiliary routing `decisionCost` is separate from model charges.

## Capture and storage

[Session capture](../../dsh-observability/capture.js) projects host events into sessions, spans, events and links. It tracks retry starts separately from model attempts and completed responses. Tool calls are correlated within their session context. Child links depend on parent evidence and routing markers. Memory counts do not expose recalled content.

The writer uses `node:sqlite` in WAL mode. The session queue holds up to 4,096 entries. The trace queue has a separate bound. A crash can lose unflushed events. Database schema version 3 is independent of the trace event version. Back up a consistent SQLite snapshot before migration. Treat identifiers, timing and usage as private metadata even when prompts and tool arguments are absent.

## Owner diagnostics

| GET route | Use |
| --- | --- |
| `/observability/overview` | Inspect time-window metrics, percentiles and coverage |
| `/observability/timeline` | Inspect a session, links and optional workflow report |
| `/observability/status` | Check writer health, drops and retention |
| `/observability/traces` | List root runs when trace capture is enabled |
| `/observability/trace` | Read one trace and page through events |

Use millisecond bounds for `from` and `to`. For the timeline, check `sessionId`, `model`, `version` and `offset` when a row is missing. Pages contain up to 100 entries. Trace detail has a separate event cursor and a 500-span cap. Additional event pages cannot recover spans beyond that cap.

If a tab returns HTTP 404, verify the active bundle, owner access, route registration and optional switches using the [Desktop checks](../development.md#desktop-and-ui-acceptance). For an empty successful response, check profile, filters, retention and queue health. Reproduce with a fresh synthetic turn before changing storage.
