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

The bundle patch ships `pricing` for the two models actually in use, all in USD
per million tokens, effective `2026-12-06`:

| Provider | Model | Input (cache miss) | Cache read (cache hit) | Output |
|---|---|---|---|---|
| `deepseek-official` | `deepseek-v4-pro` | 1.32 | 0.044 | 3.96 |
| `moonshotai` | `kimi-k3` | 3.00 | 0.30 | 15.00 |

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
- **Kimi cache writes.** `kimi-k3` bills cache writes separately by TTL
  (5 min / 1 h). The flat schema approximates cache writes at the input rate.

Sources: [DeepSeek Models & Pricing](https://api-docs.deepseek.com/quick_start/pricing/) ·
[Kimi Model Inference Pricing](https://platform.kimi.ai/docs/pricing/chat).

## Privacy

Only whitelisted scalar identifiers, counters, timings, and status codes are
stored. Message bodies, tool arguments, filesystem paths, and raw error text
are never written.

## Development

Run the test suite with:

```sh
node --test test/*.test.js
```
