# Workflow Trace contract

Related architecture guide · [Intercomponent contracts](plugins/architecture.md#intercomponent-contracts)

This contract describes the objects admitted by [capture-trace.js](../dsh-observability/capture-trace.js), projected by [database.js](../dsh-observability/database.js) and served by [index.js](../dsh-observability/index.js). The session timeline is a separate projection with different identifiers and counters.

## Native compression boundary

**No wire change.** V2 `context.selected` is an estimate. Do not reuse it or `delivery.verified` to encode an engine plan, transaction, flush or expansion. The [proposed evidence model](plugins/operations.md#proposed-compression-evidence) requires a separately versioned extension before publication.

Require a producer and reader compatibility test, strict field allowlists, duplicate and late event handling, owner checks, retention and privacy canaries. Keep session references, source digests, plan handles, text and excerpts out of new attributes. Use the existing envelope for session identity. Reconstruct transaction state from the host log even if tracing is disabled.

## 1. Versions and identifiers

The built-in runtime, Routing and Memory producers emit schema version 1. The optional [Context producer](../dsh-context/index.js) emits V2 `context.selected` under source `runtime` with `verified: false`. It reports an estimate and cannot confirm delivery or billed usage. The reader accepts versions 1 and 2. V2 adds context selection, delivery verification and a verification flag for reported model usage. Reader support alone provides no evidence that a producer emitted those events. The SQLite user version is independent of the wire format.

| Field | Constraint |
| --- | --- |
| `eventId`, `traceId` | 32 lowercase hexadecimal characters each |
| `spanId`, optional `parentSpanId` | `sp_` followed by 24 lowercase hexadecimal characters |
| `sessionId`, optional `agentId`, `taskId` | 1–128 characters, initial alphanumeric, then alphanumerics or `._:-` |
| `attempt` | Optional integer from 1 to 1,000,000 |
| `sequence` | Optional nonnegative safe integer |
| `occurredMs`, optional `receivedAtMs` | Nonnegative timestamp rounded to a safe integer in milliseconds |

## 2. Resolved envelope

The following metadata-only event is valid after correlation. Producers may leave the trace and span IDs empty for the ingest service to resolve.

```json
{
  "schemaVersion": 1,
  "eventId": "11111111111111111111111111111111",
  "traceId": "22222222222222222222222222222222",
  "spanId": "sp_333333333333333333333333",
  "sessionId": "example-session",
  "source": "memory",
  "spanKind": "memory.recall",
  "kind": "memory.completed",
  "occurredMs": 1797042600000,
  "attributes": {
    "operation": "recall",
    "opId": "example-operation",
    "resultCount": 0,
    "outcome": "zero",
    "mode": "keyword"
  }
}
```

Only the keys above and optional fields in section 1 are accepted on the resolved envelope. The default serialized limit is 16,384 UTF-8 bytes.

## 3. States

Sources are `runtime`, `routing`, `memory` and `observability`. V1 spans are `agent.run`, `subagent.run`, `model.call`, `routing.decision`, `memory.recall`, `memory.save`, `tool.call`, `review.result` and `integration.check`. V2 adds `context.selection` and `delivery.verified`.

A running span may end as `completed`, `failed`, `cancelled` or `incomplete`. The runtime maps aborted, interrupted and forked turns to cancelled. Error, max-tokens and blocked turns map to failed. An absent review is never a pass. Review verdicts are `pass`, `changes_requested`, `not_reviewed` and `unknown`.

## 4. Correlation

Use the session's own event sequence. The runtime establishes a turn root and associates child activity using host lifecycle evidence. Keep the original trace owner when child sessions contribute spans. A producer claiming a trace ID must match the session's active or recent trace. An unrelated claim fails with `trace-session-mismatch`.

For an empty trace ID, ingest looks for an active tool call, a recently ended call for that session, or a recent turn containing the event timestamp. It can then use the current runtime. Recent correlation uses a 30-second window. An unresolved producer event is validated before admission to the bounded pending buffer of 64 events. Late and unmatched operations can produce incomplete coverage. A recommendation, an actual model response and a review verdict are distinct observations.

## 5. Attributes and privacy

The event kind selects the allowed fields. A dash means no required attribute.

| Kind | Required | Optional |
| --- | --- | --- |
| `span.started` | — | routine, targetPlugin, rootKind |
| `span.ended` | status | durationMs, errorCode |
| `routing.decided` | decisionId | recommendationId, requestedModel, recommendedModel, appliedModel, mode, reasonCode |
| `model.requested` | invocationId, requestedModel | providerId |
| `model.completed` | invocationId, executedModel (nullable), outcome | usage, failureCode, httpStatus, verified (v2 only) |
| `memory.completed` | operation, opId, outcome | callId, scope, resultCount, durationMs, reasonCode, mode, fallback |
| `review.recorded` | reviewOfSpanId, targetRevision, verdict | blockingCount, advisoryCount, evidenceRef |
| `trace.coverage` | source, state, reasonCode | droppedCount |
| `context.selected` (v2) | selectionId | providerId, model, tokenCount, verified |
| `delivery.verified` (v2) | deliveryId, selectionId | verifiedBy, verifiedAtMs |

Memory operations are `recall` and `save`. Their outcomes are `ok`, `zero`, `error` or `not-captured`. Model outcomes are `completed`, `error` and `aborted`. Coverage states are `degraded`, `unlinked`, `dropped` and `recovered`. Usage accepts input, output, total, cache-read, cache-write and reasoning token counts and the `totalEstimated` flag. The v2 span projection discards unverified model usage unless `verified === true`.

Attribute keys are allowlisted per event. Recursive checks also reject home paths and these case-insensitive field names.

```text
prompt arguments content preview message messages text systemprompt
response body headers task summary apikey key secret token command
commandline env environment
```

Use opaque identifiers and stable reason codes. Never put text, credentials or commands into allowed identifier fields. Routing's local summary and Memory's owner previews do not belong in trace events.

## 6. Storage and recovery

The current Observability schema uses SQLite user version 3. The profile scopes event IDs, trace IDs and spans. Migration separates legacy rows whose original profile is unknown. The writer keeps validated events in `trace_events` and updates `traces` and `trace_spans` transactionally. Duplicate event IDs in a profile are idempotent. An end arriving before a start can create a placeholder. A late terminal event may correct an incomplete span.

Unknown wire versions are rejected. Where trace identity permits, the system records bounded metadata-only coverage and discards the event body. The writer checks versions independently. Retention and the trace storage budget can remove old traces. The byte budget is a cleanup trigger, not a guaranteed maximum SQLite file size.

## 7. Ingest service

When enabled, Observability provides `ctx.get('workflowTrace')?.ingest(event)`. Ingest can supply an event ID and default schema version, normalize call identifiers and resolve the span relationship. It returns `{accepted:true}` for accepted or buffered events, or `{accepted:false,reason}` on rejection. Acceptance does not confirm durable storage. Missing service, rejection, queue saturation and exceptions must leave producer results unchanged.

See the [Routing producer](../dsh-model-routing/index.js), [Memory producer](../dsh-memory/index.js) and [capture tests](../dsh-observability/test/trace.test.js).

## 8. Read API

Both routes require authenticated owner access and GET. Results use no-store caching. The code default for trace capture is off. The [bundle](../dsh-observability/cordis.patch.yml) enables capture. With it disabled these routes are absent.

| Route | Query and response |
| --- | --- |
| `/observability/traces` | Filter by status, sessionId and window (default `24h`, also minutes, hours, days or `all`). Returns traces, more, nextCursor and window, newest update first |
| `/observability/trace` | Requires traceId. Returns trace, spans, coverage, events, more, moreSpans and nextCursor. Events are ordered by occurrence then event ID |

Both support `limit` from 1 to 100, default 50. Treat cursors as opaque. List cursors track update time and trace ID. Detail cursors page **events only**. The detail result includes at most 500 spans. `moreSpans` signals truncation without a span cursor. Reset pagination on filter changes.

A non-owner receives 403, an unsupported method 405, invalid query fields 400 and a missing trace 404. Writer unavailability can return 503. See [Observability](plugins/operations.md#observability) for diagnostics and [development checks](development.md) for integration testing.

## 9. External agent metadata trace

The Codex and Kimi Code adapters can emit a metadata-only execution trace for
their external runs. It is a separate, bounded in-memory path; it is not a
Workflow Trace event kind and does not change the Workflow Trace schema. The
Observability plugin provides it only when `agentTrace.enabled` is true (code
default off; the bundle enables it). Missing, unloaded or throwing Observability
must leave the adapter result, stop reason and cancellation unchanged.

The normalized event is exactly this shape:

```json
{
  "nativeRunId": "6f1c2b4a-7d5e-4f3a-9b8c-1d2e3f4a5b6c",
  "seq": 1,
  "kind": "command",
  "itemId": "item-1",
  "phase": "completed",
  "status": "completed",
  "ts": 1797042600000
}
```

| Field | Constraint |
| --- | --- |
| `nativeRunId` | Adapter-minted run UUID; correlation key, not the Host `runId` |
| `seq` | Monotonic nonnegative safe integer per `nativeRunId`, starting at 1 on the producer path |
| `kind` | `reasoning`, `toolCall`, `command` or `fileChange` |
| `itemId` | Opaque provider item or tool-call identifier, at most 128 UTF-8 bytes (truncated) |
| `phase` | `started` or `completed` |
| `status` | Optional on `completed`: `completed`, `failed` or `declined` |
| `ts` | Nonnegative epoch milliseconds |

No text, reasoning content, command, path, arguments, result or preview field is
part of the event. Observability normalization rejects any content-bearing or
unknown key before touching run state. Producers may emit at most 200 events per
run; overflow increments a bounded drop counter, and an oversized `itemId` is
truncated and counted. The `inspect` result reports `dropped` and `truncated`.

Codex maps `reasoning` items to `reasoning`, `commandExecution` to `command`,
`fileChange` to `fileChange`, and tool-call item types such as `toolCall`,
`mcpToolCall`, `dynamicToolCall`, `collabAgentToolCall`, `webSearch` and
`imageView` to `toolCall`. Both `item/started` and `item/completed` are
captured, reusing the wire's thread/turn validation and early-notification
replay; declined items keep `status: "declined"`. Kimi Code emits `reasoning`
for contiguous `agent_thought_chunk` blocks and folds `tool_call` /
`tool_call_update` by `toolCallId`; ACP `execute` maps to `command`,
`edit`/`delete`/`move` to `fileChange`, `think` to `reasoning` and other kinds
to `toolCall`.

The Host exposes only two lifecycle hooks for an external run: the Cordis
events `subagent/start` and `subagent/end` (plus `subagent/provider-added` and
`subagent/provider-removed`). `subagent/start` carries `SubagentRunInfo`
(`runId`, `provider`, `parentSessionId`, `id`, `local`), and `subagent/end`
adds `stopReason` and `lastAssistantMessage`. Neither the returned `SubagentRun`
(`id`, `result`, `dispose`) nor `SubagentResult` (`output`, `diagnostic`,
`stopReason`) exposes a progress or event callback, so there is no Host-level
hook for intermediate reasoning or tool calls. Each adapter therefore captures
its own execution events (Codex `item/started`/`item/completed`, Kimi Code ACP
`session/update`) and uses `subagent/start`/`subagent/end` only to attach the
Host `runId` and terminal state to the metadata trace.

Observability ingests events by `nativeRunId`. Events that arrive before Host
`subagent/start` are held in a bounded pending buffer; external
`subagent/start` attaches the Host `runId`, parent `sessionId` and provider to
that trace, and `subagent/end` closes it. Pending entries that never attach,
ended entries past retention, and excess runs are swept or evicted under fixed
bounds. Duplicate events (same sequence, kind, item, phase and status) are
idempotent; events are returned ordered by `seq` even when they arrive out of
order.

The owner reads the trace in-process through `ctx.get('agentTrace')?.inspect({ nativeRunId })`
(or `{ runId }`) and through the authenticated owner route
`GET /observability/agent-trace?nativeRunId=<id>` (optional `runId`, `limit`
1–200, default 200). The result contains `available`, `nativeRunId`, `runId`,
`sessionId`, `provider`, `status` (`pending`, `running` or `ended`), timestamps,
ordered `events`, `eventCount`, `more`, `dropped` and `truncated`. A non-owner
receives 403, an unsupported method 405, invalid query fields 400 and a missing
trace 404. The trace never enters parent-model context, tools or Workflow Trace
storage.
