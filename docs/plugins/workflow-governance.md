# Workflow governance

Related architecture guide · [Request and continuity flow](architecture.md#request-and-continuity-flow)

## Inspect a run

Call `workflow_status` with `{}` from the lead session. Check `available`, `truncated` and `limitedHistory` first. Compare workflow `signals` with `lead`, `activeChildren` and `childrenAtRisk`. If `inspectLoops` is true, inspect the repeated calls before retrying. If `pauseDelegation` is true, review the exhausted budget before launching more children. A `checkpoint` suggestion still requires a separate save operation.

Open Observability → Sessions and select the lead session. The first unfiltered page shows a bilingual workflow panel above the timeline. Clear the model and format filters to restore it. The panel covers all retained dates for that session and its direct children. Each child row opens its session. It shares the existing owner-only timeline request. It does not require Workflow Trace.

- Attempts include interrupted model attempts. Completed responses, retry starts, selection calls, valid recommendations, dispatch requests, actual child sessions and messages are separate counts. Messages alone cannot prove agent reuse.
- Total tokens include cached input. The latest and peak input estimates add input, cache reads and cache writes. Unknown usage and unpriced calls remain visible. Costs use the captured model charge or the configured dated price, grouped by currency and source. USD limits compare known USD model charges only. Auxiliary routing charges remain in the existing overview.
- A workflow is bounded to 65 sessions and 20,000 relevant spans. Treat truncated reports as lower bounds. Older captures lack retry and repeat signals. Stale open turns without a recent event for five minutes are marked incomplete. Long silent calls may be undercounted. Peak concurrency uses child turn intervals.
- Three consecutive calls with identical tool names and serialized arguments trigger inspection. The detector excludes waiting and polling tools and arguments over 64 KiB. It resets each turn. The general repeat detector stores a count. Repeats may be legitimate.

### Repeated failure warnings

Two ordered, non-overlapping calls with the same tool, serialized arguments and known failure category in one session version and turn raise a `failureLoop` inspection signal. Calls can span steps. The workflow panel and `workflow_status` expose two counts.

- `failureWarnings` counts unresolved warning groups in currently open turns. A positive count sets `inspectLoops`. Review the failing operation before continuing. No call is cancelled or retried automatically.
- `matchedSuccesses` counts retained groups followed by an explicit non-error tool result with the same arguments. An unrelated success cannot clear a warning. A change of known cause supersedes the old warning. Ambiguous overlaps or evictions expire the affected group. Closing a turn retires its live warnings. None of these events count as a success.

A matching success establishes that the tool returned without an error. It cannot prove host retry intent, command exit status or completion of the overall task. For writes, verify the actual side effect before considering another attempt. The independent three-call signal can also set `inspectLoops`.

The detector retains up to 128 pending operations and 128 failed signatures per live session in memory. It excludes the same polling tools as the general detector. Missing, ambiguous, out-of-order or evicted evidence can reduce coverage. Local span metadata marks the second failure with `warningStart` and links the group and matching success by sequence. [Overview](observability.md#tool-failures-over-time) uses that marker to exclude partial timelines from duration estimates. Neither arguments nor their hashes are written. The trace wire format is unchanged.

## Configure Observability

Set these fields under the Observability plugin configuration. Both USD limits default to null. Change either to a positive number to receive cost warnings.

```yaml
execution:
  enabled: true
  mode: advisory
  workflow:
    maxTokens: 100000000
    maxDurationMinutes: 120
    maxConcurrentAgents: 4
    maxCostUsd: null
  agent:
    maxTokens: 20000000
    maxModelCalls: 200
    maxToolCalls: 300
    maxDurationMinutes: 45
    maxCostUsd: null
  context: { warningTokens: 64000, handoffTokens: 100000 }
  budget: { warningRatio: 0.75, criticalRatio: 0.90 }
```

Warnings start at 75%, critical signals at 90% and limit signals at 100%. Context has its own thresholds. It reads only the calling session and direct children. The agent receives aggregate signals without session IDs, prompts or tool arguments. Check for incomplete coverage before acting. A limit suggests pausing further delegation. The lead remains responsible for decisions. No automatic cancellation, compaction, billing cap or agent replacement is installed.

## Compression and workflow progress

A workflow checkpoint records lead progress across conversations. A [native compression checkpoint](architecture.md#native-compression-architecture) would replace a selected region inside one conversation. Keep their revisions, permissions and recovery paths separate. Neither checkpoint proves task completion.

If a future engine reports an uncertain commit, stop additional compression and reconcile the owning session before retrying. Preserve the work ID and outstanding checks. Never replay an expired plan handle in a resumed conversation. Missing telemetry alone cannot authorize either a retry or a Memory write.

## Resume a task

The Memory tool `workflow_checkpoint` requires a lead session and a resolvable project. Use one stable workflow name per project. Labels must start with an ASCII letter and use at most 48 letters, digits, hyphens or underscores. Use non-sensitive task IDs and test labels. No commands or free-form summaries are needed. The tool creates a compact handoff with the next failed test, pending task or blocker in that order.

Use the following sequence only for a direct user request. Agent-initiated calls must use `trigger=automatic`. Automatic reads respect `autoRecall`, automatic writes respect `autoSave` (off by default) and deletion always needs an explicit request.

Discover available workflows without knowing a slug by calling `{"action":"list","trigger":"explicit"}`. The read-only result contains at most 20 active checkpoints from the current project, ordered by update time and then workflow name, plus a `truncated` marker. Each row contains only `workflow`, `revision`, `updatedAt`, the five label `counts`, `next` and `revalidate: true`. Deleted and foreign-project records are omitted. Automatic listing respects `autoRecall`; it neither creates the checkpoint table nor enables automatic writes.

```json
{"action":"read","workflow":"plugin-improvement","trigger":"explicit"}
```

Use the revision from the read. A missing initial record starts at zero. Save replaces the complete state.

```json
{"action":"save","workflow":"plugin-improvement","revision":0,"completed":["M1","M2"],"pending":["R1"],"blocked":["Desktop"],"passed":["memory"],"failed":["routing"],"trigger":"explicit"}
```

After a restart, read the same name from the same project. Verify files and test evidence, then continue pending work. If a save conflicts, read again and reconcile. Never replay a command solely because it appeared in a previous run. A delete requires the current revision and removes the payload while retaining its revision to reject stale writers. The dedicated SQLite table is independent of vector search. With writes disabled, keep progress in the project ledger.

## Delegate safely

Pass an optional stable `workId` on a selection request. Keep implementation and independent review IDs distinct. Check `advice.priorWork` against current host ownership before reusing a child. Routing examines the most recent 64 recommendations from the parent and requires a matching task, locality, endpoint and unique executed child. Reuse is advisory. Every new dispatch still requires a fresh authorized selection.

Routing waits up to 150 ms for optional Observability advice. Missing telemetry leaves the normal selector available. Caller-only local inference failures suggest checking the task requirement. Configured and inherited restrictions remain mandatory. Never send private records to remote endpoints.

V2 compares historical scores using completed executions with owner verdicts for the same task and revision. The default minimum is five samples. An eligible learned winner can appear under `advice.history`. Use only the actual returned route for dispatch. This feature does not turn on active learning.

## Verification and rollback

Run the repository suites and `node scripts/release-matrix.mjs`. The isolated Observability run skips the combined lifecycle test, which runs in the repository suite. A package dry run does not verify a live Desktop installation.

Set `execution.enabled` to false to remove the panel, service and status tool and stop new repeat and retry capture. Routing and Memory remain independently usable. To roll back all features, restore the prior plugin builds. Preserve a consistent database backup. Previous Memory code ignores the additive checkpoint table.

## Read project continuity in Desktop

The owner UI can use `GET /memory-status/checkpoints?sessionId=<id>` from a live lead conversation. The server resolves the project from that conversation's current host session and uses the same project identity as `workflow_checkpoint`. The response carries `sessionId`, `version`, `available`, `checkpoints` and `truncated` when available. It returns up to 20 active records, ordered by most recent update and then workflow name. Each row contains `workflow`, `revision`, `updatedAt` in Unix milliseconds, `counts` for completed, pending, blocked, passed and failed labels, and `revalidate: true`. A fresh store returns an empty list. Deleted records are omitted.

Add `workflow=<slug>` to fetch one detail on demand. The same session envelope contains `checkpoint` instead of the list. It is null for an absent or deleted workflow in the current project. A present detail contains the five label arrays, revision, timestamp, `revalidate: true` and `next`. The next label is the first failed test, pending task or blocker, in that order. The browser should fetch details only when opened and discard late replies when the conversation, version or selected workflow changes. Project paths, project keys and stored payload JSON stay server-side.

A successful response with `available: false` carries one of `disabled`, `session-unavailable` or `project-unavailable`. Missing, child and changed sessions use the same unavailable response. Invalid or repeated query parameters return 400. Non-owner access returns 403 before scope resolution, other methods return 405, and read failures return a bare 500. All replies are private and non-cacheable. Clear cached summaries and details on denial and retry with a fresh owner read.

This is a read-only display contract over existing project checkpoints. Git worktrees sharing a common Git directory also share existing project checkpoint identity. Labels are historical evidence that requires fresh source verification. They carry no worktree, commit, dirty-state or task-completion proof. Resume, source verification and ownership of new checkpoint writes retain the tool workflow above.
