# Tool call reliability and model failure recovery

**Incident baseline · 13 December 2026 · Weekly follow-up through 15 December 2026**

The [weekly follow-up](#weekly-follow-up) records the latest sample and the design constraints for OBS-TOOL-01, OBS-MODEL-01, and OBS-PREVENT-01. Use the [roadmap](../roadmap.md#next-development-batch) for their execution order, file scopes, and acceptance criteria.

Failure classification and the Reliability card are available. The [RC2 smoke check](../../dsh-observability/test/desktop-smoke.mjs) reconciles two synthetic results across Overview, Timeline and plugin Trace. The [implementation baseline](implementation.md#current-baseline) records delivery evidence and pending matched-window acceptance. Verify the active compression tool owner before attributing the observed failures.

## Evidence and counting rules

The local review covered 12 December 08:15 through 13 December 08:15, 2026, Asia/Shanghai, excluding the upper bound. Session spans were selected by first timestamp. The review used local error receipts to explain ambiguous codes. Production monitoring must work without reading session transcripts.

| Unit | Observed | Interpretation |
| --- | ---: | --- |
| Tool calls | 2,829 | 2,791 ended without a tool error, 37 errored and one bash call lacked an end. The error rate among ended calls was 1.31%. A tool return alone cannot prove command success. |
| Model attempts | 2,408 | 2,394 completed, 11 errored, two aborted and one remained unsettled. |
| Model steps affected by errors | 9 | All nine had a later completed model record in the same session, turn and step. This does not prove task acceptance. |
| Request error notifications | 11 | Keep as diagnostic evidence. Adding them to the 11 model errors would double count this sample. |
| Failed trace spans | 37 tool, 3 model, 1 memory | Trace and session capture have different lifecycles. The failed memory operation also appears as a tool call. Keep the projections separate. |
| Delegations | 15 | A descriptor alone cannot prove that a child ran or finished. |

The five Kimi K3.1 Pro failures were 429 engine overloads. The six DeepSeek V4 Pro failures ended before the stream completion event. Three occurred at 12:04:28 on 12 December across different children. A shared interruption is plausible. The records cannot identify the failing network or provider component. One bash start at 12:18:28 and one unsettled model attempt at 12:18:48 lack a confirmed outcome. Keep the two aborted attempts on 13 December separate from provider errors.

| Tool | Errors / calls | Evidence | First corrective action |
| --- | ---: | --- | --- |
| compress | 10 / 113 | Nine parse, repeat or breaker failures and one non-shrinking summary | Validate inputs with the active tool contract and stop unchanged retries |
| read | 8 / 1,175 | Seven missing paths and one invalid offset | Resolve the path and check the current line count |
| cordis_inspect | 7 / 18 | Five unregistered providers and two incomplete queries | Discover capabilities on the correct host or client surface |
| edit | 5 / 512 | Three absent matches and two ambiguous matches | Reread and choose a unique anchor |
| grep and glob | 2 / 118 and 1 / 35 | Missing files or inaccessible archive paths | Check the search root before invoking the tool |
| select_subagent_model | 1 / 18 | Review requested an edit-only argument | Omit editScope for review |
| memory_save | 1 / 1 | Automatic operation disabled | Respect the effective policy |
| create_goal | 1 / 2 | Child lacked a direct top-level human turn | Return the restriction to the lead |
| send_message | 1 / 55 | Target unavailable | Refresh child state before any new send |

The four largest categories account for 30 of 37 errors. The one observed automatic save denial says nothing about manual save availability. Compare absolute counts and denominators before prioritizing small samples.

## Weekly follow-up

**8 December 22:06 to 15 December 22:06, 2026 · Asia/Shanghai.** The read-only Desktop session sample contained 91 errors in 7,251 ended tool calls, with 73 unknown reasons. It contained 66 errors in 5,491 model attempts with completed or error status. Thirty-three of 45 affected model steps later completed. Error notifications, retry events, and Trace projections were counted separately. Keep the same latest-span timestamp and canonical session-version filters when comparing follow-up samples. To compare with the 13 December sample, align its first-span timestamp rule and model attempt statuses first.

- **Tool evidence.** Join `tools/result` and session `tool/result` by profile, session version, turn, step, and call ID. Use verified allowlisted structured codes. A later generic result cannot overwrite a specific code. Conflicting specific codes remain unknown unless the verified result contract establishes precedence. Include duplicate delivery, late updates, call-ID reuse, and unchanged privacy boundaries in replay tests. Keep historical records intact.
- **Model evidence.** Eight Kimi and DeepSeek timeout pairs ended 4–43 ms apart across a lead and its child. The 15 December transport burst affected a lead and four children within 33 ms, and all five steps later completed. Group failures only within a verified parent/child tree and an explicit short time window. A group shows timing and membership, with the cause left open. Where supported, correlate retry scheduling and start by retry ID and attempt number within the same session version and step. Keep a later step completion separate unless explicit linkage establishes a retry outcome. Compare concurrent unrelated runs, duplicate events, missing lifecycle events, and recovery after reload.
- **Follow-up measurement.** On matched windows, report unknown tool failures over all tool failures, same-turn repeated errors over ended calls, and recovered model steps over affected steps. Include absolute counts and capture gaps before comparing rates. Use the [roadmap](../roadmap.md#next-development-batch) for sequencing and the [implementation register](implementation.md) for verified outcomes.

## P0 · Make failures and recovery measurable

This section and the P0–P2 sections below retain the original design and test cases. Use the current roadmap for any implementation or promotion decision, including the scoped Observability changes and the separately gated native compression work.

### Capture and storage

1. In [session capture](../../dsh-observability/capture.js), preserve the original status and existing failure fields. Add an optional bounded reason code to session metadata. Prefer structured plugin codes, then provider types and HTTP status. If permitted by the host, match known error signatures only on explicit failure events in memory. Never scan successful output. Fall back to unknown when evidence is missing or conflicting.
2. In [trace capture](../../dsh-observability/capture-trace.js), use the existing span.ended errorCode, model.completed failureCode and memory reasonCode where supported. Keep the [trace contract](../trace-contract.md) strict. Version any additional wire fields before publishing them. Old records must remain readable with unknown detail.
3. In [database projections](../../dsh-observability/database.js), derive counts from deduplicated rows. Start with bounded queries over existing JSON. Add an index only after measuring the query. Test any migration on a disposable copy, including reopen and rollback.
4. Keep the writer metadata-only. Never persist raw error messages, prompts, arguments, file paths, response bodies, credentials or argument digests. Reject arbitrary provider strings as category names. Use only fixed codes. Do not backfill from private logs.

The [current classifier](../../dsh-observability/reliability.js) groups patch mismatches under `anchor_mismatch` and recognizes `compression_invalid` and `compression_no_gain`. The finer categories below are targets. Unknown codes fall back to `unknown` unless a recognized status supplies a reason. The current card counts open calls immediately without a grace period.

| Proposed reason | Required evidence | Response |
| --- | --- | --- |
| compression_range_invalid, compression_no_gain, compression_blocked | Explicit parser, size or breaker result | Replan or stop |
| path_missing, offset_invalid, anchor_missing, anchor_ambiguous | Matching tool and specific failure | Refresh local evidence |
| provider_unregistered, argument_invalid | Inspect registration failure or validation result | Correct the request before retry |
| policy_denied, target_unavailable | Explicit denial or missing target | Stop, preserve access control |
| engine_overloaded, quota_exceeded, rate_limited | Explicit provider subtype or general rate limit | Separate capacity, billing and throttling |
| stream_interrupted | Explicit premature stream termination | Check for partial output and side effects |
| unknown | Insufficient evidence | Preserve original status and coverage |

A bare 429 cannot identify budget exhaustion. A generic SERVER code cannot establish a stream interruption. Preserve raw error totals while exposing policy denials separately. Count a missing terminal event as incomplete coverage after the configured grace period. A late terminal event must replace that classification exactly once.

### Correlation and display

**Current coverage.** The [Overview counter](observability.md#repeated-tool-errors) groups deduplicated ended errors by session version, turn, tool and known cause within one profile. The [worker tests](../../dsh-observability/test/observability.test.js) cover late and duplicate ends, separate children, versions, distinct causes and the lower bound at capacity. [Live warnings](workflow-governance.md#repeated-failure-warnings) and later matching successes are available in the session projection. The [execution suite](../../dsh-observability/test/execution.test.js) checks cross-step matches, overlap, unrelated successes, changed causes, disabled capture and turn boundaries. RC2 tool results carry a call ID but no explicit retry link. Confirmed retry attribution remains open. Repeated failures alone cannot prove an unchanged request.

- Scope every join by profile, session and version. For tools include turn, step and call ID. For models prefer an invocation or attempt ID. Deduplicate replayed events by source and sequence within their owner. Retain unmatched notifications as diagnostics.
- Group model attempts by turn and step for the **step recovered** metric. A later completion after the last failure qualifies only when the step identity is unambiguous. Show confirmed retry success separately when explicit linkage exists. A later call with the same tool name is insufficient to prove recovery.
- In [execution monitoring](../../dsh-observability/execution.js), group repeated failures by owner, turn, operation and reason. Use in-memory argument comparison only to flag unchanged calls. Never merge distinct children. Observability remains advisory and cannot cancel a call.
- In [Overview and Sessions](observability.md), display failed attempts, affected steps, recovered steps, policy denials and incomplete records. Show the denominator, time window and coverage. Drill down to the ordered attempts and child execution evidence. Keep unknown costs and currencies separate. Preserve owner checks, English and Chinese parity, and narrow layouts.

**Current evidence.** The [synthetic replay](../../dsh-observability/test/observability.test.js) counts 23 attempts after deduplication. It covers both cancellation shapes, an unsettled attempt and out-of-order delivery. A new failure followed by another child’s completion, a cancellation and an unsettled record leaves eight recovered steps. The historical host trace discrepancy remains open.

**Exit test.** Replay 11 failed attempts across nine steps with 11 matching notifications, nine subsequent completions, two cancellations and one unsettled attempt. Expect 11 failures and nine recovered steps. Repeat with shuffled events, duplicate sequences, a missing completion and a different child reusing the same step number. No cross-child recovery is allowed. Investigate the observed 3 versus 11 discrepancy by replaying attempt starts, superseded attempts, step closure and missing trace events. Document unmatched records instead of forcing equal counts.

## P0 · Stop repeated compression failures

Follow the [Context redesign](context-redesign.md) for recovery, retention and host capability gates. This priority applies to diagnostics and offline validation. The [current prototype](../../dsh-context/README.md) estimates pressure and uses read-only native previews. The local Context plugin registers no `compress` tool. The separate billion-context source registers a proxy tool manifest through its DSH adapter and manages its own circuit breaker. That source alone cannot identify the owner of a historical call.

**Native engine test scope.**

Keep the historical `compress` incident separate from the future `context_compress` contract. For native E06, reject malformed plans before commit, suppress an unchanged rejected request on the same surface and test a corrected authorized proposal. For E03 and E10, reconcile cancellation and persistence before retrying. A missing completion is insufficient evidence of an absent write. See the [native acceptance matrix](native-compression-engine.md#acceptance-matrix).

**Native regression.** The [Context tests](../../dsh-context/test/context.test.js) check zero native writes across repeated steps and visible node changes. The [SDK probe](../../dsh-context/test/sdk.mjs) tests partial commits separately by calling the host directly. External tools remain independent.

**External tool procedure.** Verify the loaded manifest in a disposable preset. If billion-context owns `compress`, follow its breaker instructions. Refresh available ranges once with `acp_status` when supported. Stop if there is no valid range. Never invoke native pruning to bypass the breaker. The malformed-proposal exit test below remains open.

1. Identify the active tool owner, accepted input shape, reference format and available preflight hooks in a disposable profile. If the plugin cannot intercept a call, implement guidance and replay tests only. Record the missing host capability.
2. Ask the owner to enumerate valid, visible and balanced ranges. Validate ownership, current surface generation, ordering, overlap and protected work. Reject malformed strings, stale references and incomplete tool pairs. Offer a bounded list of valid references when available.
3. Estimate savings as removed tokens minus replacement tokens and required metadata using the same meter. Reject zero or negative savings. Unknown estimates remain advisory. Recheck the surface before committing. Measure again after any approved replacement.
4. After a deterministic failure, suppress the identical proposal for the same surface in the owning planner. Permit one corrected proposal after validation. On another failure, stop automatic compression for that surface and retain the original evidence. Respect an existing host breaker. Never bypass it through another tool.
5. Reset the guard only for a new validated surface or an explicit operator reset. Do not use a whole-session prune as an automatic fallback. Active replacement requires the recovery and selective execution gates in the redesign.

**Exit test.** Replay five identical malformed proposals. The planner must forward at most one to the host and report the remaining duplicates. Reject a larger summary without mutation. Accept a valid corrected proposal in simulation. Verify that a model switch, missing meter, stale generation, cancellation and unavailable telemetry leave protected evidence accessible. Retain the existing 65-result recovery fixture.

## P1 · Prevent avoidable tool errors

### Routing and provider failures

On 13 December at 08:12:07 the review request included a routine edit scope. Removing it yielded a DeepSeek V4 Pro recommendation, a dispatch and 18 completed child model calls by the cutoff. Final review acceptance was still unknown.

In the [selector](../../dsh-model-routing/index.js), the field description and validation message now agree. Only edit and unknown accept editScope. For review, omit the field entirely. This synthetic request requires a local model. An empty selection is valid when no authorized local route exists.

```json
{
  "task": "review",
  "workId": "example-review",
  "summary": "Review the synthetic recovery fixture",
  "tokens": 16000,
  "tools": true,
  "images": false,
  "localOnly": true
}
```

Test review with and without the field, both allowed edit scopes, invalid values and unknown tasks. Keep strict bindings, disabled endpoints, locality and host authorization unchanged. A null route stops dispatch. Show selection, dispatch, reported model and final task result independently.

Leave retries with the host. Do not add a second retry loop or change model weights based on this sample. Explicit quota errors stop automatic retries. For overload, honor the host retry budget and provider delay. After a partial stream, reconcile completed tool calls before resuming. Never automatically replay a write whose outcome is unknown.

### Project facts, inspection and editing

- Resolve current paths from the working tree and [handbook](../README.md). For example, locate context-redesign.md before guessing a design filename. Search the local reference checkout when available. An Electron archive is not an ordinary search directory. Treat source and installed builds as separate evidence.
- After a missing-path error, verify the working directory and resolve the target before trying again. After two matching search failures, use the existing inspection signal to check the search root and pattern before another call. If the signal cannot be established from available evidence, leave the recovery link unresolved.
- Keep project facts in [Memory](memory.md) only through an authorized save. Scope each fact to the project, record its source and revalidate before use. Ignore moved, deleted or stale entries. Respect autoRecall and autoSave independently. With either integration absent, local discovery must still work.
- Let Context include only relevant, bounded hints under the permitted disclosure policy. Never inject private records into remote requests. Check live inspect capabilities per surface. Require query.provider and query.method. If discovery is unavailable, report that limitation without probing guessed names repeatedly.
- After an edit mismatch, reread the affected region and require a unique anchor. Stop if ambiguity remains. Never switch to replace-all automatically. For an unavailable child, refresh the roster once and return an unresolved handoff to the lead. Keep goal creation restricted to eligible turns.

**Exit test.** Use synthetic moved files, a six-line file with offset 110, duplicate anchors, an unavailable provider, an absent child and a denied goal. Confirm no unintended writes or repeated unchanged requests. With automatic saves off, expect zero automatic writes and a visible policy outcome. Exercise manual saving separately with an authorized fixture.

## P2 · Verification, rollout and rollback

Run the affected suite first from the repository root. See [development and Desktop acceptance](../development.md#desktop-and-ui-acceptance) for prerequisites.

```sh
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs observability
node --test dsh-context/test/context.test.js
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs routing
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs memory
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs ui
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs all
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs sdk
```

| Gate | Evidence required before promotion |
| --- | --- |
| Source | Replay all error families with synthetic data. Verify counts, late updates, privacy canaries, bounded reads and independent operation with missing, slow or throwing siblings. Report skips and run Context separately. |
| Installed SDK | Validate changed schemas, registrations and endpoints against the installed build. Confirm the behavior of invalid and unauthorized requests. |
| Disposable Desktop | Verify the loaded bundle, active compression owner, child execution and recovery after reload. Check 401/403, delayed responses, locale parity and narrow views. Keep the live profile unchanged. |
| Comparison | Run identical synthetic tasks with the same model, budget and permissions. Compare repeated invalid calls, failures per ended call, unresolved steps, token use, latency and task acceptance. Report absolute counts and missing coverage. |

Ship read-only classification first, then caller guidance, then a shadow planner. Promote active changes only after the corresponding Context gates pass. Any unauthorized disclosure, lost protected evidence, duplicate write or weaker route restriction blocks promotion. Disable the affected feature and return planning to observation mode. Disabling a plugin cannot undo durable host pruning. Recover from verified originals in the disposable environment before retrying.
