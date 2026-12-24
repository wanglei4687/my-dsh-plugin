---
name: dsh-subagent-logs
description: Inspect codex and kimi-code subagent logs and records. Read the in-memory agent trace, the Workflow Trace subagent.run spans, and the native Codex (~/.codex) and Kimi Code isolated-home transcripts. Use when asked what a codex/kimi subagent ran, its reasoning or tool calls, or to replay a past session.
---

# Subagent logs and records

Read-only inspection of the external one-shot subagents (`codex`, `kimi-code`)
registered by `dsh-agent-provider`. Nothing here authorizes edits, profile
changes or delegation. Raw logs are owner-private and can contain prompts,
commands, paths, credentials and file content: keep them out of model context
and summaries unless the owner explicitly asks to surface specific text.

## Choose the source

| Question | Source | Where |
| --- | --- | --- |
| What did a run do, fast (metadata-only) | In-memory agent trace | `GET /observability/agent-trace` |
| Turn/span lifecycle, model/tool calls | Workflow Trace `subagent.run` spans | `GET /observability/trace` |
| Codex full turn and stream events | Codex `logs_2.sqlite` | `~/.codex/logs_2.sqlite` |
| Kimi full ACP transcript | Kimi isolated-home session `wire.jsonl` | `~/.dsh/kimi-isolated/kimi-code/sessions/...` |

## 1. In-memory agent trace (metadata only)

Provided when `agentTrace.enabled` is true (the bundle enables it). Keyed by the
adapter-minted `nativeRunId`; events are metadata only — no reasoning text,
commands, paths, arguments or file content. Contract: `docs/trace-contract.md` §9.

- Route: `GET /observability/agent-trace?nativeRunId=<id>` (optional `runId`,
  `limit` 1–200, default 200). Owner-only: 403 non-owner, 405 method, 400 query,
  404 missing.
- In-process: `ctx.get('agentTrace')?.inspect({ nativeRunId })` or `{ runId }`.
- Result: `available`, `nativeRunId`, `runId`, `sessionId`, `provider`, `status`
  (`pending|running|ended`), ordered `events`, `eventCount`, `more`, `dropped`,
  `truncated`.

## 2. Workflow Trace subagent.run spans

Observability's Workflow Trace folds `subagent/start` and `subagent/end` into a
`subagent.run` span for each run, including external codex/kimi runs. Owner
routes (contract `docs/trace-contract.md` §8):

- List: `GET /observability/traces?status=...&sessionId=...&window=24h`
- Detail: `GET /observability/trace?traceId=<id>` (events page by cursor)

This gives lifecycle-level coverage (start/end, stop reason, parent session), not
the intermediate reasoning/tool-call events.

## 3. Codex native logs (`~/.codex`)

The codex adapter spawns `codex app-server --stdio` with no env override, so it
uses the real `~/.codex`.

- `~/.codex/logs_2.sqlite` — table `logs` with columns `id`, `ts` (Unix seconds),
  `ts_nanos`, `level`, `target`, `feedback_log_body`, `module_path`, `file`,
  `line`, `thread_id`, `process_uuid`, `estimated_bytes`. `thread_id` is the
  codex thread UUID that correlates one turn; `target` scopes the message —
  `codex_app_server::message_processor` logs each JSON-RPC request by method name
  (`thread/start`, `turn/start`, `configRequirements/read`, …), and
  `codex_core::session::turn` / `::handlers` / `::stream_events_utils` log the
  turn and stream events.

```sql
-- recent app-server JSON-RPC requests
SELECT datetime(ts,'unixepoch','localtime'), level, feedback_log_body
FROM logs WHERE target = 'codex_app_server::message_processor'
ORDER BY id DESC LIMIT 50;

-- one thread's turn, once you have its uuid
SELECT datetime(ts,'unixepoch','localtime'), level, target, feedback_log_body
FROM logs WHERE thread_id = '<thread-uuid>' ORDER BY id;
```

- `~/.codex/history.jsonl` — CLI REPL prompt history (`session_id`, `ts`, `text`);
  app-server runs are not necessarily appended here.
- `~/.codex/config.toml` — model, effort and approval settings.
- `~/.codex/log/tui/*.log` — TUI logs, not the app-server.

## 4. Kimi Code native records (isolated home)

The kimi-code adapter runs `kimi acp` with `HOME=~/.dsh/kimi-isolated/home` and
`KIMI_CODE_HOME=~/.dsh/kimi-isolated/kimi-code`. Session data lives under
`KIMI_CODE_HOME`.

- `~/.dsh/kimi-isolated/kimi-code/session_index.jsonl` — one line per session:
  `{sessionId, sessionDir, workDir, clientKind, visibility}`. Subagent runs are
  `clientKind: "acp"`.
- Per session `~/.dsh/kimi-isolated/kimi-code/sessions/wd_<hash>/session_<id>/`:
  - `state.json` — id, cwd, title, `lastPrompt`, `lastTurnReason`, timestamps.
  - `agents/main/wire.jsonl` — the full ACP JSON-RPC transcript (metadata,
    environment bindings, snapshots, tool calls, reasoning and agent messages).
  - `logs/kimi-code.log` — per-session log.
- `~/.dsh/kimi-isolated/kimi-code/logs/kimi-code.log` — global log.
- `~/.dsh/kimi-isolated/kimi-code/database/session-index-v5.sqlite` — session index.

The real `~/.kimi-code/` is the owner's own CLI usage, not the subagent's
isolated runs; use the isolated home above for agent runs.

## Privacy and safety

Prefer the metadata-only agent trace and Workflow Trace spans for "what
happened". Open the native transcripts only when the owner asks for specific
reasoning, commands or file content, and never echo secrets or credentials back
into the conversation.
