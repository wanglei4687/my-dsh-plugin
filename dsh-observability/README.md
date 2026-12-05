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

## Privacy

Only whitelisted scalar identifiers, counters, timings, and status codes are
stored. Message bodies, tool arguments, filesystem paths, and raw error text
are never written.

## Development

Run the test suite with:

```sh
node --test test/*.test.js
```
