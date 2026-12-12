# DSH Observability implementation and operations

`@local/dsh-observability` captures DSH session diagnostics and Workflow Trace
metadata in a local SQLite database. The owner views cover model and tool
latency, token usage, cost, subagent execution and memory recall. See the
[setup and configuration](../../dsh-observability/README.md) and
[Workflow Trace contract](../trace-contract.md).

## Local plugin architecture

The plugin loads as a Cordis bundle in the DSH host process. Its manifest declares the DSH engine range, bundle patch and web client entry. The client registers a conversation tab and a settings section. Plugin diagnostics and cross-session queries use owner-checked read routes. [Manifest](../../dsh-observability/package.json) · [Client](../../dsh-observability/client.js)

| Data purpose | Host entry point and responsibility |
|---|---|
| Current session | The host reads the live `sessionStats` projection when available. For persisted sessions it can read cached `sessionStats`. The timeline reports history-only mode when neither projection is available. |
| Searchable observation history | Host session events, model stream events and tool results contribute whitelisted metadata. A bounded queue sends it to the SQLite writer. History metrics count only stored observations. |
| Privacy and retention | Routing, memory, error, and similar diagnostic detail is read only through owner routes. The host cache has its own lifecycle; the 30-day cleanup applies only to the plugin SQLite. These details and per-event records are not written into host checkpoints. A profile lacking projections or cache can still open the diagnostics page from SQLite and shows the current mode. |
| Official and community export | This plugin only observes events and does not register a `SessionTelemetryBackend`, preserving the single-backend slot of `ctx.sessionTelemetry`. The optional `dsh-observe` likewise independently listens to session events; both can each consume the same broadcast. |

The host cache provides a session snapshot at a given sequence. SQLite handles cross-session ordering, per-request detail, and expiry, and the UI reads the committed history watermark only after the write completes. Projection replay triggered by cache restore or opening an old session does not backfill SQL history. [Official projection mechanism](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session-projection.md)

```mermaid
flowchart TD
    S["session/event"] --> P["Whitelisted history records"]
    S --> H["Host projections and cache"]
    H --> UI["Desktop diagnostics page"]
    R["Routing and memory diagnostic summaries (optional)"] --> P
    P --> Q["Bounded write queue"]
    Q --> DB["SQLite"]
    DB --> UI
    S --> EX["Optional dsh-observe"]
    EX --> B["OTLP backend or Langfuse"]
```

### Workflow trace pipeline

Workflow Trace is a second, opt-in projection that coexists with the history
`spans`/`events` pipeline above. It shares the SQLite file and the writer worker
but keeps its own bounded queue (`workflowTrace.queueSize`), so enabling it
never shrinks the history queue. Capture is separate: `index.js` wires
`capture-trace.js` to the same `session/event`, `agent/assistant-stream`, and
`subagent/start|end` broadcasts, resolves the turn and subagent span tree, and
provides `ctx.provide('workflowTrace', { ingest })` for the routing and memory
producers. Those producers send metadata-only envelopes with empty
`traceId`/`spanId`; ingest resolves the identifiers from `sessionId` and, for
memory, prefers the host `callId`.

The write path is single-writer: accepted events enter the trace queue and
`writer.js` projects them in batches into three tables — `trace_events` (the
raw event log), `traces` (one row per root turn), and `trace_spans` (the
resolved span tree). The owner-only `GET /observability/traces` and
`GET /observability/trace` routes read those tables, and the `client.js`
**Traces** tab renders the list and the task-grouped run tree.

```mermaid
flowchart LR
    S["session/event, assistant-stream, subagent/*"] --> CT["capture-trace.js"]
    R["routing producer: routing.decided"] --> SVC["workflowTrace ingest service"]
    M["memory producer: memory.completed"] --> SVC
    CT --> SVC
    SVC --> W["writer.js single writer: bounded queue, batch projection"]
    W --> E[("trace_events")]
    W --> T[("traces")]
    W --> SP[("trace_spans")]
    E --> API["owner-only trace read API"]
    T --> API
    SP --> API
    API --> UI["client.js Traces tab"]
```

The trace schema is a one-time `PRAGMA user_version` 0→1 transaction that creates
the three tables and their indexes; an existing database is treated as version 0
and the migration is safe to re-run. Event writes are idempotent
(`ON CONFLICT(event_id) DO NOTHING`), and projection is deterministic under
reordering: a terminal event that arrives before its start creates a placeholder
span, while a late terminal event may correct an `incomplete` span (the reverse
is not allowed).

### Reconstructing a turn

| Observed object | Linking | Recording and degradation |
|---|---|---|
| Turn / Step | Locate a turn by `profile + sessionId + format_version + turn`, then a step by the host step identifier. | Record start, end, and reason from event times. A `turn/end` of `aborted` counts as canceled, `interrupted` as interrupted. A missing end event shows "incomplete". A child session processes only its own sequence, avoiding double counting after inheriting parent history. |
| Model request and retry | A step can be associated with several attempts. Prefer the request identifier, then the event sequence of the request start within the session. | Store the requested model, actual response model, provider, usage, and failure category. First-chunk latency is computed only when there is a real request start and a first streamed chunk time. If events only support step granularity, the UI shows that granularity explicitly. |
| Tool call | Pair `tool/call.data.callId` with `tool/result.data.message.toolCallId` within the same session format version, allowing concurrent same-name tools finishing out of order. | Record the tool name, duration, and result. In V4, recognize the top-level `toolCallId` and `isError` of `role: tool` messages. When only one side is seen, show the missing information. |
| Parent/child Agent | Link to the parent session via the child session header's `parentSession`, and use `origin` and `delegationDepth` to distinguish delegation from other derived sessions; connect to the parent tool call only when an explicit initiating call identifier exists. | Child sessions are counted independently. Child turns can expand inside the parent turn waterfall; parent turn wall-clock duration is end minus start, and parallel child spans may overlap. |

**Retry evidence.** Reconstruct failed attempts from the committed `assistant/attempt`, distinguishing attempts by event sequence within the same step. When observing `agent/request-error` live, take only turn, step, provider, and a normalized failure category; `retryPolicy` is the policy at that moment, and only a later attempt proves an actual retry. This event is a waterfall; the observer must call `next()` exactly once, returning its result as-is or propagating its exception. Subscribe to `agent/error` to supplement Agent-level failure categories. Neither in-process signal copies exception text; attach to an existing attempt when there is a clear association, otherwise record it as a diagnostic note for that step. Request count and cost are computed only once from recognizable committed records. See the Desktop-bundled `@deepseek-ai/dsh-agent/src/runtime-types.ts` for the local contract.

Event names and visible fields follow the target version; the first compatibility sample should cover streamed responses, tool failures, retries, and child sessions. Projection is read-only and does not alter stream order, retries, tool arguments, or execution results. [Official session event model](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session.md) · [Community V4 adaptation](https://github.com/PerryLink/dsh-observe)

### Linking to existing plugins

- **Routing.** The history capture reads the `select_subagent_model` outcome and associates it with a tagged child when the recommendation ID matches. Model dispatch and response evidence stay separate from the recommendation and shadow comparison. [Capture implementation](../../dsh-observability/capture.js)
- **Memory.** History capture reads `memory_search` tool results and keeps whitelisted recall facts such as hit count, retrieval mode and fallback. The Workflow Trace producer sends recall and save metadata separately and uses the host call ID where available. Neither path queries the memory body tables. [Memory producer](../../dsh-memory/index.js) · [Capture implementation](../../dsh-observability/capture.js)

### SQLite, UI, and metrics

| Object | Implementation |
|---|---|
| Configuration and retention | Default `databasePath` of `~/.dsh/dsh-observability/observability.sqlite3`, supporting absolute paths and `~/`; `retentionDays=30`. Store times in UTC; the UI filters and displays in the local time zone. |
| Writes | Reuse the sibling memory plugin's `node:sqlite`, WAL, and bounded `busy_timeout`; synchronous database operations run in a separate worker; the hot path first extracts whitelisted scalars, then enters the bounded queue. A transaction commits dedup keys and projections together. High-frequency streams keep only first-chunk time and final usage. On a full queue, lock-wait timeout, or full disk, keep drop counts and the last success time; exit does only a time-limited flush. |
| Data model | `events` are unique by `(profile, session_id, format_version, seq)`, with the version taken from `session.header.version`. Format migration can renumber. `spans` are unique by `(profile, session_id, format_version, kind, logical_id)`, where `logical_id` includes the owning turn and step. `links` carry the owning session and version on both ends, plus the relation and evidence identifier. Index by session time and failure status. Old-format history keeps the version identifier; for overlapping periods that cannot be matched turn-by-turn, default to the newest observed version with a coverage hint, and keep the older data elsewhere. Old versions can be viewed separately. Extension summaries deduplicate by an independent source namespace and source event ID. |
| Recovery and cleanup | Re-receiving the same event only updates the same projection; a process crash can lose the in-memory queue. On restart, mark leftover unclosed records "interrupted / result unknown"; a later real end event can correct them. Delete expired rows and their associations in batches by turn completion time; orphaned fragments beyond retention are cleaned by last observed time. |
| Content and permissions | Before enqueueing, accept only approved identifiers, enums, and numbers. Body text, reasoning text, tool arguments and return values, absolute project paths, HTTP headers, and raw exceptions never enter the database or diagnostic logs. Read-only routes use host authentication and check owner; subscriptions are unregistered when the plugin is stopped or uninstalled. |
| Desktop page | "Overview" shows completed turns, errors and cancellations, latency p50/p95, known tokens, and coverage by model/time. "Sessions" shows an expandable timeline presenting recommended versus actual model and memory tool results side by side. "Capture status" shows the host version, coverage start, drop count, unknown-event count, and last write. |

**Redaction boundary.** The local whitelist is enforced at the entries for history enqueueing, transient error recording, and sibling summary ingestion; unknown fields or parse failures only increment a diagnostic counter. The official `session-telemetry/record` waterfall only processes the outbound copy the telemetry coordinator hands to the official path; a throwing listener withholds that record. If a deployment also wants to trim that path, the same field rules can be reused in that listener. `dsh-observe` consumes `session/event` directly and redacts on its own, so it must be configured and verified separately; enabling the local plugin does not change official feedback-export content for the user. [Official telemetry contract](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/session-telemetry.md) · [Community exporter data path](https://github.com/PerryLink/dsh-observe)

**Statistical definitions.** Error rate is error-terminal turns divided by normal plus error-terminal turns, with canceled and incomplete turns listed separately; show the sample count next to p95. Model usage counts each attempt with an independent usage, and a repeated cumulative snapshot for the same attempt takes the final value. Parent-turn aggregation references only children; cache and reasoning fields are split per provider's inclusion relationship to avoid adding them to totals. Model cost prefers provider amounts with a source, separately labeling amounts estimated from a versioned price list; when currencies differ or prices are missing, show them separately and list the fraction of requests with known cost coverage. The shipped price list uses a flat per-million-token schema and now contains only the configured `deepseek-v4-pro` entry. Its peak/off-peak approximation is documented in the README. Models without a matching entry or provider-reported charge retain unknown cost; retired-model prices are not reused for current models. First-chunk uses the first client-observable streamed chunk, labels its unit, and is kept separate from the user's first visible text. [OpenTelemetry GenAI client metrics](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md)

## Read API and verification

Owner routes expose overview, timeline and capture status. Workflow Trace adds
`GET /observability/traces` for the run list and `GET /observability/trace` for
one run, its spans and a page of events. The run list has its own cursor. The
detail cursor pages events. If `moreSpans` is true, the UI reports that the
returned span list is truncated.

The UI calculates run counts and median elapsed time from loaded runs. It
reads model cost from the overview for the selected profile and time window
regardless of run status. Amounts retain currency and source.
See the [UI specification](../ui/plugin-information-design.md).

Run `npm --prefix dsh-observability test` from the repository root. The suites
cover owner access, capture, retention, trace linkage, cursor isolation and
the UI data contract. The [validation log](../ui/plugin-information-validation-log.md)
tracks separate host checks.

## Historical rollout and performance acceptance

| Phase | Action | Pass condition |
|---|---|---|
| Selection verification | Pin `dsh-observe@0.2.31` in the same host build and isolated configuration as this machine, sending synthetic conversations only to a local receiver. Desktop uses the app-managed plugin entry point; Web/headless results only prove the corresponding profile. | Complete a turn with a tool failure and recovery, checking the receiver's spans, parent-child relations, usage, and fields. If only a generic trace is needed and it satisfies the requirement, it can end here. |
| Local MVP | Wire up session projections, SQLite, and the owner diagnostics page; start with a single model call, then add retries, parallel tools, cancellation, and child sessions. | Two same-name tools finishing out of order still pair correctly; two attempts that fail then succeed are distinguishable; duplicate delivery of the same version and parent-history inheritance do not double-count; when the same session reuses the same seq across two formats, keep both records, default statistics do not double-count, and links trace back to their respective versions; the basic timeline stays readable when the routing and memory plugins are disabled. |
| Extended diagnostics | Add routing and memory summaries and an optional external-backend comparison. External trace uses a single producer; the default local mode makes no plugin-initiated network requests. | Model selection recommendation, actual response, and missing evidence are distinguishable; zero-hit and unknown are distinguishable. Fill prompt, tool arguments, and results with unique markers, and check whether any persist in the database, logs, and the selected export chain. |
| Reliability | Simulate SQLite locking, process interruption, queue saturation, and receiver disconnection, and compare against a same-machine baseline with the plugin off. | Sessions still finish, and the UI shows delayed writes, drops, or coverage gaps. Disconnect the local receiver until spans enter persistent buffering, restore after restart, and verify replay by identifier. OTLP metrics use cumulative aggregation and do not enter that buffer; separately check successful refresh after recovery within the same run. |

**Performance acceptance.** On the same Desktop build and machine with `dsh-model-routing` and `dsh-memory` enabled, pin the routing policy, model endpoint, memory snapshot, and tool inputs. Drive three workloads through real host sessions: pure model calls, tool calls with memory retrieval, and subagents with routing. Compare A (local diagnostics plugin off) and B (on), both with external export off. Time from the host's `turn/start` to the corresponding `turn/end`, avoiding making A depend on the plugin under test for data. After warm-up, alternate equal A/B batches, each at least 100 terminal turns, with matching workload ratios. Report both groups' sample counts, error and cancellation counts, totals, and per-scenario p95; the latency target is `(p95_B / p95_A - 1) × 100% < 5%` on successful turns. Use a controllable local model endpoint to isolate network jitter; results for remote providers are listed separately. This threshold is still to be measured.

Third-party exporters need separate privacy configuration. Before enabling export in `dsh-observe`, set `llm.prompt=false`, `llm.completion=false`, and `llm.reasoning=false` explicitly. Its `capture.tools` handles redacted tool input/output by default; a strict metadata-only mode should first turn it off, then verify other spans such as turn, cumulative metric labels, and offline buffering with synthetic markers. The need to retain tool duration is met by the local projection. Switch to the target backend only once the actual payload meets the field requirements. [Field defaults and buffering behavior](https://github.com/PerryLink/dsh-observe)

## Historical selection summary (2026-12-05)

**To send per-turn latency, tool failures, and model usage to an existing backend, verify `dsh-observe@0.2.31` first.** It already traces turns, steps, LLM, and tools, with OTLP, Langfuse, and offline buffering. Its source package manifest explicitly includes the `0.2.3` prerelease line, and the author's most recently listed verification environment is `0.2.3-alpha.1`, only one alpha revision away from this machine. First validate event completeness and the actual exported fields with a synthetic session on the local version before deciding whether to enable it. [Project notes](https://github.com/PerryLink/dsh-observe) · [Package manifest](https://github.com/PerryLink/dsh-observe/blob/main/package.json)

**This project proposes a local diagnostics page.** It answers three concrete questions: whether a turn was slow in the model or in a tool, which model a subagent actually used, and whether memory recall hit or degraded. The first version stores metadata in an independent, path-configurable SQLite database, viewed directly in Desktop, without requiring an observability backend to be running. Ordinary OTLP export is left to existing plugins; if the requirement is only a generic waterfall or cost dashboard, an off-the-shelf option can be chosen from the table below. If the plugin is later published independently it should use its own scope, because the bare name `dsh-observability` is already used by a community project. [Community project of the same name](https://github.com/CodePrometheus/dsh-observability)

## Historical comparison (2026-12-05)

The survey prioritizes installable packages, maintainer-maintained code, and an explicit host version. Hub's historical download snapshots are not independently verified and lack same-baseline Desktop active-install counts. This document evaluates the author's manifest version 0.2.31 and selects by compatibility, collected content, and deployment cost. [Hub snapshot](https://dshpluginhub.ai/en/plugins/dsh-observe) · [Author repository](https://github.com/PerryLink/dsh-observe)

| Option | Where it collects, where you view | Fit and trade-offs on this machine |
|---|---|---|
| Official `@deepseek-ai/dsh-session-telemetry-otel` | Exports authorized canonical session events as OTLP Logs. The current official default mode `FEEDBACK_ONLY` releases the session prefix up to each new feedback; `DISABLED` is also available. | Good for investigating on feedback. A per-turn latency dashboard for ordinary conversation needs a continuous local event source. The deployer owns the redaction rules; official export is best-effort with no persistent send queue after process exit. [Official package notes](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/session/session-telemetry-otel/README.md) |
| PerryLink `dsh-observe` | Listens to session events and exports OTLP/HTTP JSON traces, metrics, or Langfuse, with two configurable destinations. Ordinary spans support bounded persistent buffering; cumulative metrics have a separate refresh mechanism. | Top candidate for generic tracing on this host. Off by default; when enabled it can by default collect redacted prompt, completion, reasoning, and tool content. Verify against the actual payload before enabling. [Implementation and configuration](https://github.com/PerryLink/dsh-observe) |
| `@loongsuite/dsh-plugin` | Generates OTLP/HTTP protobuf traces and metrics from the Agent loop, LLM stream, and tool lifecycle. Body content off by default; connects directly to Jaeger and compatible backends. | A useful reference for distinguishing model retries, first chunk, and tool execution. The maintainer's published DSH range is `>=0.1.0-rc.6 <0.2.0`, tested on Web/headless, out of range on this machine. [Compatibility table and trace model](https://github.com/loongsuite/dsh-plugin) |
| CodePrometheus `dsh-observability` | Projects each turn into a trace via the session telemetry interface. Derives stable IDs from session, turn, and call identity, good for comparing replay against live results. | A reference for idempotent projection. The docs pin 0.1.x to DSH SDK `0.1.0-rc.6`; only one backend of this service is supported per context, with no persistent send queue. [Versions and limits](https://github.com/CodePrometheus/dsh-observability) |
| linyp `dsh-plugin-langfuse` | Maps turns, generations, tools, sessions, and user scores to Langfuse. Feedback scoring can be enabled separately. | Good for feedback-focused evaluation and existing Langfuse projects. Its 0.9.0 exactly matches DSH SDK `0.2.1-rc.2`; wait for or verify a build matching this machine. [Compatibility matrix](https://github.com/linyp/dsh-plugin-langfuse) |
| `dsh-analytics` | Produces a local SQLite ledger from session usage, billing by effective time, model, and cache category, with budgets, trends, and session detail. | Evaluate first if the main question is "how much did this month cost". On this machine, verify retry billing, V4 tool results, and price coverage for the actual Kimi, OpenRouter, and similar routes in use. [Project and price model](https://github.com/hccccc01333/dsh-analytics) |
| `dsh-runtime-observability` | Collects CPU, memory, event-loop, and other process metrics, optionally into Pyroscope. | Good for judging Electron stalls or process resource pressure. Causal links between model calls and memory recall still need session-layer data. [Project notes](https://github.com/tianjiqx/dsh-runtime-observability) |
| LoongSuite Pilot | A DSH adapter writes local raw events; a separate daemon normalizes them and provides a cross-Agent dashboard and export. | Better when aggregating multiple Agents such as Codex and DSH on one machine. The extra cost is a daemon and local files containing raw content. [Maintainer's two-deployment comparison](https://www.alibabacloud.com/blog/deepseek-harness-a-practical-guide-to-comprehensive-observability_603771) |
| LiteLLM Proxy | Takes model, tokens, spend, and similar records from model requests passing through the gateway, reconcilable per request. | Traffic already through LiteLLM can be reconciled. Direct provider connections, DSH tool execution, and local SQLite retrieval must be observed elsewhere. [Gateway usage logs](https://docs.litellm.ai/docs/proxy/cost_tracking) |

## Workflow governance

Open a session in Sessions for the retained workflow summary. Use `workflow_status` for aggregate signals during a run. See [Workflow governance](workflow-governance.md) for usage, limits and recovery.
