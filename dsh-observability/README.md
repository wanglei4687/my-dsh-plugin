# @local/dsh-observability

Local session diagnostics for DeepSeek Harness Desktop.

A Host-side Cordis bundle that observes the durable session event feed and
records a whitelisted, scalar-only subset of turn, step, model, tool, error,
and subagent-delegation telemetry into a local SQLite database (WAL mode,
`node:sqlite`). Current DSH model-request failures come from
`agent/request-finish`; the legacy `agent/request-error` listener remains for
older supported runtimes. It serves three owner-only read routes over the Host HTTP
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

See the [Observability guide](../docs/plugins/operations.md#observability) for pricing coverage, estimates, workflow diagnostics and owner routes. The configured values are local estimates and can differ from billed charges.

## Workflow Trace

Workflow Trace follows a whole workflow across plugins: it records one trace per
root turn and builds a span tree for the turn, its subagents, model calls, tool
calls, routing decisions, and memory recall/save operations.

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
See the [implementation guide](../docs/plugins/operations.md#observability) for capture,
storage and owner routes.

The trace data is read over two owner-only `GET` routes:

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

## External Agent Execution (optional, default off)

External Agent execution evidence is an optional projection for authorized
external-agent producers (such as Agent Provider adapters). It is **disabled by
default** and is independent of `workflowTrace.enabled`:

```yaml
agentExecution:
  enabled: true
```

| Key | Default | Purpose |
|---|---|---|
| `agentExecution.enabled` | `false` | Enables the `agentExecutionEvidence` service. Only `enabled` is accepted; unknown keys or non-boolean values fail configuration validation before the database is opened. |

When disabled (or omitted from legacy configs), the `agentExecutionEvidence`
service is never provided and nothing is subscribed or written. When enabled,
the plugin provides `ctx.provide('agentExecutionEvidence', service)` for its
lifetime; consumers should obtain it optionally (`ctx.get('agentExecutionEvidence')`
or an optional `ctx.inject` consumer) so execution still works when Observability
is absent or unloaded.

The service name is deliberately separate from Agent Provider's `agentExecution`
service (`start`/`control`): the two services coexist in one Host context, and
Observability never registers, overwrites or removes `agentExecution`. The
configuration key remains `agentExecution.enabled`.

It adds **no tables, columns, schema migrations, databases or cost ledger**. It
reuses the existing history `sessions`, `spans` and `events` tables through the
existing writer queue, span upsert and event deduplication:

- One span per `runId` with `kind = 'agent-execution'`, keyed under a stable
  synthetic session id derived from `runId`. Its `sessions` row is a standalone
  root (`parent = null`, `child = 0`), never a child of the parent DSH session.
- Parent DSH correlation is stored as whitelisted metadata fields (`sessionId`,
  `recommendationId`), never by merging external spans into the parent session's
  `turn`/`model`/`tool` spans or child-session tree.
- `events` deduplicates repeated deliveries by event identity (`eventId` when
  supplied, otherwise a deterministic hash of the normalized event) inside
  SQLite. Because the check runs inside the database write transaction, a
  variant payload reusing an already-stored `eventId` is dropped by the database
  and never overwrites the span.

### `agentExecutionEvidence.record(input)`

`record` is asynchronous, never rejects or throws into an execution path, and
resolves once accepted into the writer queue (`{ accepted: true }`) or with
`{ accepted: false, reason: 'invalid' | 'busy' | 'dropped' | 'unavailable' }`.
Because `writer.query` flushes the writer queue before reading SQLite, merging
always operates on persisted state; use `await inspect(...)` (which also flushes
the writer queue) when an external reader must observe prior writes.

Scheduling and state rules:

- **Per-run serial, bounded cross-run concurrency:** records for the same
  `runId` run sequentially in arrival order. Distinct runs execute concurrently
  up to a fixed bound of 8 active runs. Pending `record` calls (queued plus
  executing) are capped at 128; calls above that cap immediately resolve
  `{ accepted: false, reason: 'busy' }` without calling the writer. Completed
  chain/map entries and counters are cleaned up on every outcome.
- **No merged-state cache:** every `record` (hot path and reload path alike)
  first queries SQLite (`writer.query`, which flushes queued rows) and merges
  only against persisted state. It never caches merged results, so a duplicate
  `eventId` variant rejected later by the SQLite `events` primary key cannot
  pollute the next event's merge.
- **Fail-closed persisted reads:** an empty result (`rows: []`) is the only
  confirmed-missing state. A query error, timeout, non-array `rows`, more than
  one row, or an existing row that fails validation resolves
  `{ accepted: false, reason: 'unavailable' }` without calling `push`. A stored
  row must have `agentExecution: 1`, an exact matching `runId`, a valid stored
  status (`unknown` or a lifecycle status) and boolean `executionObserved`, and
  all present times, identifiers, `stopReason`/`errorCategory` enums,
  `cleanup`, `reviewOutcome`, `reworkCount` and `usage`/`cost` structures must be
  valid. Keys omitted by `json_patch` when previously `null` are legal and
  treated as unknown (`null`). A `false` or throwing `writer.push` simply
  returns `dropped`/`unavailable` without altering persisted state.

Accepted fields (strict whitelist; any unknown field rejects the whole record):

| Field | Type / values | Notes |
|---|---|---|
| `runId` | Required identifier string | Stable external run identity (UUID, run token; max 180 chars, no `/` or `..`). |
| `eventId` | Identifier string | Stable delivery/event identity for idempotent replay. |
| `nativeRunId` | Identifier string or `null` | Native runtime run id (Codex thread/turn run id, etc.). |
| `requestedAgent`, `requestedModel` | String or `null` | What the caller asked for. Models may use `provider/model`. |
| `recommendedAgent`, `recommendedModel`, `recommendationId` | String or `null` | Routing recommendation evidence only; never implies execution. |
| `actualAgent`, `runtime`, `actualModel` | String or `null` | Actually executing agent, runtime label (e.g. `codex`, `kimi-acp`), model. Native producer always passes `actualModel: null`. |
| `selectedModel` | Model identifier (`provider/model` allowed) or `null` | Selected/configured static model from descriptor (`staticModel`), never treated as `actualModel`. |
| `sessionId` | Identifier string or `null` | Parent DSH session id (correlation only). |
| `externalSessionId` | Identifier string or `null` | Verified external resumable session/thread id only; the native producer always passes `null`. |
| `producer` | Identifier string or `null` | Reporting source/producer label (e.g. adapter id). |
| `startedMs`, `endedMs` | Non-negative safe epoch ms or `null` | Explicit event timestamps; never backfilled from receipt wall clock. |
| `status` | `running`, `completed`, `failed`, `cancelled`, `timeout`, `aborted` | `aborted` is stored as reported and treated as terminal. |
| `stopReason` | `completed`, `denied`, `cancelled`, `deadline`, `error`, `cleanup`, `refusal`, `remote-limit` or `null` | Aligned with Agent Provider contract; other values reject the whole record. |
| `errorCategory` | `denied`, `agent-unauthorized`, `model-unauthorized`, `unsupported`, `invalid-request`, `unavailable`, `timeout`, `cancelled`, `protocol`, `transport`, `process`, `remote-limit`, `refusal`, `invalid-result`, `cleanup`, `unknown` or `null` | Aligned with Agent Provider contract; raw error text and unrecognized words reject the whole record. |
| `cleanup` | `quiescent`, `incomplete`, `unknown` or `null` | Cleanup outcome. |
| `reviewOutcome` | `accepted`, `rework`, `pass`, `changes_requested`, `not_reviewed`, `unknown` or `null` | Review verdict. |
| `reworkCount` | Non-negative safe integer or `null` | Absolute reported rework total (never summed as a delta; unknown stays `null`). |
| `usage` | `{ coverage, sources }` or `null` | Token measurement evidence (shape below). |
| `cost` | `{ coverage, sources }` or `null` | Monetary cost evidence (shape below). |

Identifiers never accept whitespace, control characters, leading/trailing
slashes, `..` or path text. Model identifiers may contain `/` between safe
segments (`provider/model`); all other identifiers exclude `/` entirely.

**`usage` shape** (aligned with Agent Provider measurements):

- `coverage`: `full`, `partial` or `unknown` (default `unknown` if omitted).
- `sources`: up to 32 entries of
  `{ source: { kind, providerId, attemptId }, inputTokens, outputTokens, cachedTokens }`.
  - `source.kind` is `parent-model-attempt`, `child-model-attempt` or
    `provider-billing`; `providerId` and `attemptId` are safe identifiers.
  - Each metric is a non-negative safe integer or `null` (unknown). Omitted
    metrics normalize to `null`, never `0`.

**`cost` shape**:

- `coverage`: `full`, `partial` or `unknown`.
- `sources`: up to 32 entries of
  `{ source: { kind, providerId, attemptId }, currency, amount }` where `currency`
  is an uppercase ISO 4217 code or `null` and `amount` is a non-negative decimal
  string/number or `null` (normalized to string). A non-null `amount` requires a
  non-null `currency`; `currency: null` with `amount: null` represents unknown
  currency/cost.

### Merge, deduplication and terminal rules

- **Recommendation is not execution:** a record with recommendation/identity
  metadata and no start/end/run status produces `status: 'unknown'` and
  `executionObserved: false`. `completed` is never inferred from `endedMs`,
  review fields or recommendation fields alone.
- **First terminal wins and restricts backfill:** once status is `completed`,
  `failed`, `cancelled`, `timeout` or `aborted`, the status never changes and
  `end` is never overwritten once set. If the first terminal event had no `end`
  (`end` omitted by `json_patch`), **only a later event of the same terminal
  status** may fill the missing `end`, `stopReason` or `errorCategory`; a
  conflicting terminal event (e.g. `failed` after `completed`) or a late
  `running`/non-terminal event cannot fill `end`, `stopReason` or
  `errorCategory`. Non-null identity fields still keep their first value.
  Duplicate `eventId` deliveries are dropped by SQLite `events` primary-key
  dedup before touching the span and never enter merge state.
- **Late start:** missing `startedMs` is filled by a later start; when starts
  differ the earliest start is kept, and `latencyMs` recomputes as
  `endedMs - startedMs` once both are known and ordered (otherwise `null`).
- **Identity fields** keep their first non-null value and only fill `null` gaps.
- **Usage/cost source dedup:** usage sources merge by
  `(source.kind, providerId, attemptId)`; cost sources merge by that triple plus
  `currency`. Repeated reports of one source fill missing/`null` metrics only
  (including keys omitted by `json_patch` across reloads) and never add twice;
  conflicting non-null values keep the first value and downgrade `coverage` to
  `partial`. Different currencies and different source kinds are never merged
  or summed into one cross-currency/cross-kind total.

### `agentExecutionEvidence.review(input)`

Minimal review-verdict update for Routing's outcome handler, called as
`review({ recommendationId, outcome })` with `outcome` in `'accepted'` or
`'rework'` (and no other keys):

- Resolves `{ accepted: true, updated, truncated }` (never throws/rejects), or
  `{ accepted: false, reason: 'invalid' | 'unavailable' | 'busy' | 'dropped' }`.
- Looks up persisted spans for `recommendationId` via the bounded
  `view: 'agent-execution'` query (up to 100 runs per call; `truncated` signals
  overflow). **Only rows with `executionObserved === true`** are considered.
  Recommendation-only rows (`status: 'unknown'`, `executionObserved: false`) and
  unknown `recommendationId`s are never modified and never gain execution facts.
- Same verdict is an idempotent no-op (`updated: 0`, zero new events). A changed
  verdict change (including repeated cycles such as
  `accepted` → `rework` → `accepted` → `rework`) generates a fresh unique
  `eventId` (`review:<uuid>`) for each observed run on that run's serial chain
  (re-reading persisted state per run), updating `reviewOutcome` while
  preserving status, timestamps, identity, usage/cost and `reworkCount`
  (`reworkCount` stays `null` when unknown — never fabricated to `0`). Each
  unique `eventId` is never collapsed by `events` dedup on a later cycle.
  A failed `writer.push` (`false` or throw) never counts toward `updated` and is
  never treated as committed success; retrying after failure issues fresh
  `eventId`s and can commit. For concurrent duplicate same-verdict calls,
  per-run serialization plus re-read ensures at most one write per run and
  `updated` equals the actual number of runs changed.

### `agentExecutionEvidence.inspect(query)`

Read-only, owner-local inspection (async; resolves to an array of normalized
records). `query` must include at least one of `runId`, `recommendationId` or
`sessionId` (parent DSH session id), accepts optional `limit` (1–100, default 50),
and rejects unknown keys or malformed filters by throwing `Error`. It is backed
by the profile-scoped, bounded `view: 'agent-execution'` query over the existing
`spans` table, which self-validates on direct `openDatabase.query` calls too:
only `view`, `runId`, `recommendationId`, `sessionId` and `limit` keys are
allowed, at least one filter must be non-null, every filter must be a safe
identifier, and `limit` must be an integer in 1–100.

Each result row contains all whitelisted fields above with missing values set to
explicit `null`, plus:

- `startedMs`, `endedMs`, `latencyMs` (`null` unless both timestamps are known and
  `endedMs >= startedMs`), `status`, `executionObserved`.
- `usage`, `cost`: deduplicated `{ coverage, sources }` (or `null` if never
  reported) with sorted unique source arrays.
- `usageTotals`: per-`sourceKind` `{ sourceKind, sources, inputTokens,
  outputTokens, cachedTokens }`; a metric is `null` if any source in that group
  is `null`, and `[]` when no usage was reported (never fabricated zeros).
- `costTotals`: per-`(currency, sourceKind)` `{ currency, sourceKind, sources,
  amount }`; `amount` is `null` if currency or any grouped amount is unknown.

Legacy `timeline` queries (`view: 'timeline'`, both global and per-session, at
every pagination offset) explicitly exclude `kind = 'agent-execution'`, so
external rows neither appear in native timelines nor consume native page
slots. External records are read only through `agentExecutionEvidence.inspect`
(or its backing bounded `view: 'agent-execution'` worker query). Likewise, model
health (`kind='model'`), `overview`, `usage` cost and token summaries, and
`workflowReport` (`kind IN ('turn','model','tool','retry')` plus parent/child
session membership) never read `agent-execution` spans, so external usage/cost
never double counts into native model health or workflow cost.

### Native Host subagent producer

When `agentExecution.enabled: true`, Observability also attaches a native Host
producer (`native-agent-execution.js`) to three public events, all with
`{ global: true }` and `ctx.effect` lifecycle cleanup:

- `session/event`: only events with `event.type === 'subagent/catalog'`,
  `event.data.mode === 'external'`, and `session.isOwnSeq(event.seq) === true` are
  considered. `childId` and parent `session.id` must be valid identifiers.
- `subagent/start` and `subagent/end`: only `info` with `info.local === false` and
  valid `runId`, `id`, `parentSessionId` and `provider` identifiers are
  considered. Local subagent runs are ignored.

**Catalog correlation and bounded state.** The producer parses a leading
`[route-<uuid>]` tag from `label` using the Routing tag grammar and then
discards `label` immediately. It stores **only**
`childId -> { recommendationId, parentSessionId }` in an in-memory map bounded
to **512 entries** (FIFO eviction). `name`, prompt/task text and all other catalog
fields are ignored. A catalog without a route tag, or a missing catalog marker
still produces normal execution evidence with `recommendationId: null`. When a
catalog arrives between start and end, the end record's null-gap merge fills
`recommendationId` without changing execution facts.

`info.id` belongs to the Host parent namespace (an external child/run handle),
not a proven external resumable session; native producer records never fill
`externalSessionId` from it. Only a future frozen-contract verified
`ExternalSession` may populate `externalSessionId`.

**Field sources.**

| Evidence field | Native source |
|---|---|
| `runId` | `info.runId` |
| `nativeRunId` | `info.id` (external child id) |
| `externalSessionId` | `null` (always; `info.id` is a Host parent-namespace child/run identity, not a verified external session) |
| `sessionId` | `info.parentSessionId` (parent DSH session) |
| `recommendationId` | Parsed `[route-<uuid>]` tag from own external catalog, or `null` |
| `actualAgent` | Matching `agentProviders.list()` descriptor (`d.provider === info.provider`) `id` (fallback `providerId`); when service/descriptor is absent, the validated native `info.provider` name |
| `runtime` | Descriptor `runtime` (or `null` without descriptor) |
| `selectedModel` | Descriptor `staticModel` (or `null`) — configured static model only |
| `actualModel` | Always `null` — native `start`/`end` do not report the executed model, and `staticModel` is never copied into `actualModel` |

**Optional lookups (no sibling imports).** When Model Routing is loaded,
it provides `routingRecommendations` from its own store (without reading this
database). `ctx.get('agentProviders')` is called
via `.list()` (at most the first 256 descriptors inspected, matched by
`descriptor.provider`) and `ctx.get('routingRecommendations')` via
`.inspect(recommendationId)` (called only when `recommendationId` is non-null).
From routing's result **only** `requestedAgent`, `requestedModel`,
`recommendedAgent` and `recommendedModel` are read after identifier validation;
all other fields are ignored. If either service is absent, throws, rejects,
returns malformed data or times out (routing lookup 1s cap), the corresponding
fields become `null` (or the native provider fallback above) and recording still
proceeds.

**Terminal mapping and unknown meters.** `endedMs` is recorded on native end
receipt (native end is published after resource settlement), and `startedMs` on
start receipt (`info` carries no event timestamps). Negative/inverted intervals
never produce negative `latencyMs` (it stays `null`). Mapping to the strict
`status`/`stopReason`/`errorCategory`/`cleanup` enums:

| Native `stopReason` | `status` | `stopReason` | `errorCategory` | `cleanup` |
|---|---|---|---|---|
| `completed` | `completed` | `completed` | `null` | `quiescent` |
| `aborted`, `cancelled` | `cancelled` | `cancelled` | `cancelled` | `unknown` |
| `refusal` | `failed` | `refusal` | `refusal` | `unknown` |
| Any other, unknown or missing value | `failed` | `error` | `unknown` | `unknown` |

Unrecognized raw stop reasons, `lastAssistantMessage`, `output` and `diagnostic`
text are never stored. Native start/end omit `usage` and `cost`, leaving them
`null` so parent model usage/cost is never double-counted.

**Idempotency, containment and rollback.** Each native run produces stable
`eventId`s `<runId>:start` and `<runId>:end` (hashed suffix if over 180 chars),
so duplicate deliveries collapse on `events` primary-key dedup and late
start/end follow the first-terminal merge rules. Every listener returns
`undefined` synchronously, contains sync throws and async rejections internally,
and checks a `closed` flag after async lookups. Unloading runs effect disposers
that remove all three listeners, mark the producer closed (ignoring late Host
callbacks that captured old listener references) and clear the catalog map.
Rollback (`agentExecution.enabled: false` and reload) removes the producer and
service entirely and subscribes no native lifecycle listeners, while prior
spans remain excluded from native timeline/health/workflow views.

### Privacy, isolation and rollback

Only the whitelisted fields above can enter storage. Raw task/prompt text, raw
output/content, error messages or stacks, credentials/keys, filesystem paths,
arbitrary `metadata` and any unrecognized key are rejected at entry and never
written.

Rollback: set `agentExecution.enabled: false` (or remove it) and reload. The
service disappears on unload, and stored rows remain inert `kind =
'agent-execution'` history rows excluded from native timeline, health and
workflow cost views even after reloading with the feature disabled. Existing
schemas, migrations and legacy databases are unchanged.

## Privacy

Only whitelisted scalar identifiers, counters, timings, and status codes are
stored. Message bodies, tool arguments, filesystem paths, and raw error text
are never written.

## Development

Run the test suite with:

```sh
node --test test/*.test.js
```
