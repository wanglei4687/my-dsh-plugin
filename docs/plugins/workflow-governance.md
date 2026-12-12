# Workflow governance

## Inspect a run

Call `workflow_status` with `{}` from the lead session. Check `available`, `truncated` and `limitedHistory` first. Compare workflow `signals` with `lead`, `activeChildren` and `childrenAtRisk`. If `inspectLoops` is true, inspect the repeated calls before retrying. If `pauseDelegation` is true, review the exhausted budget before launching more children. A `checkpoint` suggestion still requires a separate save operation.

Open Observability → Sessions and select the lead session. The first unfiltered page shows a bilingual workflow panel above the timeline. Clear the model and format filters to restore it. The panel covers all retained dates for that session and its direct children. Each child row opens its session. It shares the existing owner-only timeline request. It does not require Workflow Trace.

- Attempts include interrupted model attempts. Completed responses, retry starts, selection calls, valid recommendations, dispatch requests, actual child sessions and messages are separate counts. Messages alone cannot prove agent reuse.
- Total tokens include cached input. The latest and peak input estimates add input, cache reads and cache writes. Unknown usage and unpriced calls remain visible. Costs use the captured model charge or the configured dated price, grouped by currency and source. USD limits compare known USD model charges only. Auxiliary routing charges remain in the existing overview.
- A workflow is bounded to 65 sessions and 20,000 relevant spans. Treat truncated reports as lower bounds. Older captures lack retry and repeat signals. Stale open turns without a recent event for five minutes are marked incomplete. Long silent calls may be undercounted. Peak concurrency uses child turn intervals.
- Three consecutive calls with identical tool names and serialized arguments trigger inspection. The detector excludes waiting and polling tools and arguments over 64 KiB. It resets each turn. Only a count is stored. Repeats may be legitimate.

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

## Resume a task

The Memory tool `workflow_checkpoint` requires a lead session and a resolvable project. Use one stable workflow name per project. Labels must start with an ASCII letter and use at most 48 letters, digits, hyphens or underscores. Use non-sensitive task IDs and test labels. No commands or free-form summaries are needed. The tool creates a compact handoff with the next failed test, pending task or blocker in that order.

Use the following sequence only for a direct user request. Agent-initiated calls must use `trigger=automatic`. Automatic reads respect `autoRecall`, automatic writes respect `autoSave` (off by default) and deletion always needs an explicit request.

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
