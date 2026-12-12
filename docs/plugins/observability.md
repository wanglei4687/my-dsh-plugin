# DSH Observability

Use **Overview** for totals, **Sessions** to investigate a conversation and **Traces** to follow a single root turn across plugins. A long conversation can contain many traces. Session and trace data have independent capture paths and retention limits.

## Investigate a run

1. In Overview, choose a time range and inspect model attempts, latency, retry activity, token coverage and costs. Check writer status for drops before drawing conclusions from missing events.
2. In Sessions, select the lead and clear model and format filters. The first page includes [workflow totals](workflow-governance.md#inspect-a-run) across retained dates for the lead and its direct children. This uses the same timeline request. The date range on the surrounding view does not restrict these totals.
3. Compare selection calls, valid recommendations, dispatch requests, child sessions and reported model executions. Inspect a child row for the actual model and retries. A recommendation alone cannot establish execution. See [Routing evidence](model-routing.md#execution-feedback-and-replay).
4. In Traces, select the root turn and expand its task groups. Inspect routing, model, tool and memory spans in order. A missing optional plugin or dropped event can leave a partial tree. Use the [Trace contract](../trace-contract.md) for correlation, statuses, payload limits and pagination.

The trace list refreshes every 10 seconds while running or every 8 seconds for terminal results. Loading additional pages pauses list refresh. Only running details poll automatically. Distinguish the loaded row count from the full result set. The overview cost for a time window can include other runs and statuses.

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

With `execution.enabled` on, the lead can call `workflow_status` for aggregate advice even with trace capture off. See [workflow settings](workflow-governance.md#configure-observability) for warning thresholds, repeat detection and checkpoint guidance. Turning off Workflow Trace removes its ingest service and read routes. Memory and Routing continue to work independently.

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
