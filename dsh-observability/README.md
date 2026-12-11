# @local/dsh-observability

Local session diagnostics for DeepSeek Harness Desktop.

A Host-side Cordis bundle that observes the durable session event feed and
records a whitelisted, scalar-only subset of turn, step, model, tool, error,
and subagent-delegation telemetry into a local SQLite database (WAL mode,
`node:sqlite`). It serves three owner-only read routes over the Host HTTP
server:

- `GET /observability/overview` — aggregated turn, attempt, token, cost, and
  latency statistics with percentile buckets.
- `GET /observability/timeline` — per-session span timeline with cross-span
  links (recommendation and child-session relationships).
- `GET /observability/status` — writer queue, drop, and retention status.

With Workflow Trace enabled, two more owner-only routes serve the trace views:
`GET /observability/traces` and `GET /observability/trace` (see below).

## Configuration

- `enabled` — `false` disables the plugin entirely.
- `databasePath` — absolute path or `~/`-prefixed path to the SQLite file
  (default `~/.dsh/dsh-observability/observability.sqlite3`).
- `retentionDays` — how long completed turns are retained (default `30`).
- `profile` — the profile label recorded with each row (defaults to the active
  profile, otherwise `desktop`).
- `pricing` — optional `{ provider, model, currency, effectiveFrom, input,
  output, cacheRead?, cacheWrite? }` per-million-token rates used to estimate
  cost for model spans that report no explicit charge.

### Configured pricing

The bundle patch ships the following configured `pricing` entry in USD
per million tokens, effective `2026-12-06`:

| Provider | Model | Input (cache miss) | Cache read (cache hit) | Output |
|---|---|---|---|---|
| `deepseek-official` | `deepseek-v4-pro` | 1.32 | 0.044 | 3.96 |

The unused legacy Kimi pricing entry has been removed. Kimi K3.1 Pro and
Kimi K3.1 Pro HighSpeed remain configured as routing candidates; no replacement
prices are assumed. Calls without a matching price entry or provider-reported
charge retain unknown cost.

`cacheWrite` is omitted, so it falls back to the input rate. Estimates are
labeled with `source: "estimate"` and are kept separate from provider-reported
charges. Existing rows are not retroactively re-estimated: cost is attached only
when a model span is written.

Known approximations:

- **DeepSeek peak/off-peak.** `deepseek-v4-pro` bills peak and off-peak
  separately (off-peak is half of peak; peak is UTC Mon–Fri 01:00–04:00 and
  06:00–10:00 excluding Chinese public holidays). The flat `pricing` schema
  stores only one rate, so the configured numbers are the **peak** rates — a
  conservative upper bound that over-counts off-peak usage by up to 2×.

Source: [DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/).

## Workflow Trace (Traces tab)

Workflow Trace follows a whole workflow across plugins: it records one trace per
root turn and builds a span tree for the turn, its subagents, model calls, tool
calls, routing decisions, and memory recall/save operations. The diagnostics
page adds a **Traces** tab that lists recent traces and renders the task-grouped
run tree.

Trace capture is opt-in. Set `workflowTrace.enabled: true` in the plugin's
`cordis.patch.yml` (the bundled patch already does) and reload the plugin. The
code default is `false`; when the switch is off, capture, the
`workflowTrace` ingest service, and both trace routes are not created.

| Key | Default | Purpose |
|---|---|---|
| `workflowTrace.enabled` | `false` | Master switch; disabling it short-circuits the whole feature. |
| `workflowTrace.queueSize` | `2048` | Bounded trace write queue. |
| `workflowTrace.batchSize` | `64` | Events per writer batch. |
| `workflowTrace.flushIntervalMs` | `250` | Maximum delay before a queued batch is written. |
| `workflowTrace.retentionDays` | `30` | Trace retention period. |
| `workflowTrace.budgetMiB` | `256` | Storage budget; old inactive traces are pruned to stay within it. |
| `workflowTrace.maxEventBytes` | `16384` | Maximum accepted event size after redaction. |
| `workflowTrace.staleSpanGraceMs` | `300000` | Grace before an unclosed span becomes `incomplete` after a restart. |

Workflow Trace stores metadata only. Older configurations may still contain
`workflowTrace.capture` placeholders or `workflowTrace.exportEnabled: false`.
See the [implementation guide](../docs/plugins/observability.md) for capture,
storage and UI details.

The trace views are read over two owner-only `GET` routes:

- `GET /observability/traces?status=&sessionId=&window=&cursor=&limit=` — paged
  trace list (`limit` 1–100; cursor is `(updated_ms, trace_id)`).
- `GET /observability/trace?traceId=&cursor=` — one trace with its spans,
  coverage, and paged events.

Both routes require the owner principal. The routing and memory plugins reach
capture through the `workflowTrace` ingest service when observability is loaded
and the switch is on.

**Privacy.** Only whitelisted metadata is stored: identifiers, span kinds,
statuses, timings, counters, and stable reason codes. A 21-key denylist
(`prompt`, `arguments`, `content`, `preview`, `message`, `messages`, `text`,
`systemPrompt`, `response`, `body`, `headers`, `task`, `summary`, `apiKey`,
`key`, `secret`, `token`, `command`, `commandLine`, `env`, `environment`)
rejects the whole event when any matching field appears. Prompts, tool
arguments, model responses, and memory content are never captured.

**Rollback.** Set `workflowTrace.enabled: false` and reload. The feature
short-circuits as a whole; any existing trace tables and rows stay in the
observability database.

## Privacy

Only whitelisted scalar identifiers, counters, timings, and status codes are
stored. Message bodies, tool arguments, filesystem paths, and raw error text
are never written.

## Development

Run the test suite with:

```sh
node --test test/*.test.js
```
