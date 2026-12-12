# Memory, Model Routing and Observability implementation plan

**Review date:** 2026-12-12 · **Code baseline:** `71d5a2f` · **Status:** in progress. See the [execution ledger](plugin-improvement-execution.md) for implementation and verification evidence.

Start with **R1**. It prevents inferred edit tasks from selecting an endpoint outside a restricted candidate list. Ship the other correctness fixes independently. Then deliver pinned project rules, evidence-backed answers and measured routing improvements. Each plugin owns its SQLite database and must work when its siblings are absent.

Use the [DSH execution prompt](plugin-improvement-prompt.md) from an identified lead session. Check locality before the first dispatch. Run R1 then R2 as the first routing changes. U1 can proceed independently. Changes in the checkout do not update a running Desktop plugin.

## Execution order

| Phase | Work | Depends on | Release evidence |
| --- | --- | --- | --- |
| 0 · Correctness | R1 route binding, M1 deletion, O1 trace attribution | Existing test harnesses | Each failing regression passes against its fix |
| 0–1 · UI | U1–U4 state correctness, U5–U7 usability | Start alongside R1. Coordinate with M1 and R2 | State regressions and Desktop checks below |
| 1 · Reliability | M2 offline reuse, O2 event validation, R2 decision explanations | M1, O1 and R1 respectively | Provider counters, cross-plugin fixtures and explicit rejection reasons |
| 2 · Project rules | M3 typed directives, M4 Desktop delivery | M2, then M3 | Two repositories, fresh sessions and captured model input |
| 3 · Evidence | M5 history and reflection | M3 and the M4 delivery harness | Dated evidence, corrections, deletion and bilingual evaluation |
| 4 · Routing quality | R3 endpoint health, cost and replay | R1 and R2 | Paired replay and independent task verdicts |
| 5 · Cross-plugin feedback | O3 versioned telemetry and quality metrics | O2, M4 and R3 | Mixed-version compatibility, bounded state and privacy checks |
| 6 · Experiments | E1 optional inference and ranking | M5, R3 and O3 | Measured gain on held-out tasks |
| 7 · Workflow governance | G1–G10 | Session events, project identity and routing evidence | Offline replay, isolation, permissions and advisory behavior |

Phases 0 and 1 can ship with the current database schemas. Routing quality work can proceed alongside the memory migrations. For each checkbox, reproduce with synthetic data, add a regression through the normal entry point, implement the smallest change, run the relevant suite and update its linked guide. Record the commit, commands, observations, failed cases and rollback method with the change.

## Baseline and verification commands

Run from the repository root with dependencies installed. The review used Node v26.15.0. The four automated suites passed 29, 124, 52 and 4 tests respectively (209 total). New regressions should increase these counts. A historical count is a baseline, not a release criterion.

```sh
node --version
git status --short
node --test dsh-memory/test-memory-policy.mjs dsh-memory/test/*.test.js
npm --prefix dsh-model-routing test
npm --prefix dsh-observability test
node --test scripts/ui/shared-ui-kit.test.js
git diff --check
```

Run real-provider checks separately. The review environment could not reach the default Ollama endpoint. Record the provider revision, dimensions, host version and actual results. The evaluation runner currently reports scores without enforcing thresholds.

```sh
node dsh-memory/test-e2e.mjs
node dsh-memory/test/eval-zh.mjs
```

## Phase 0 · Correctness fixes

- [ ] **R1 — Apply edit bindings after V2 classification.** [Selector](../dsh-model-routing/index.js) · [V2 scoring](../dsh-model-routing/intelligent-routing.js) · [Multi-model tests](../dsh-model-routing/test/multi-model.test.js)

  1. Reproduce with `engineVersion: v2-active`, a disabled `p/restricted`, an eligible `p/other` and both edit scopes bound to `{candidates:["p/restricted"], strategy:"priority", fallback:"none"}`. Omit `taskModel.edit`. Send “修改 README 拼写” twice, once as `edit` and once as `unknown`. The review observed null for the first and `p/other` for the second, although both profiles resolved to edit.
  2. Keep endpoint authorization, locality and disabled-route filtering ahead of provider lookups. Resolve the V2 binding from the final task after classification/refinement. Prefer a configured `taskModel.edit`, otherwise use declared edit scope or infer scope from the summary. Preserve legacy edit preferences and the caller-task activation policy. Record both input and effective task, scope source and resolved binding.
  3. Require both fixtures to return no route. Also test an enabled candidate, `fallback: eligible`, a strict endpoint, role-derived edit and a fixed edit override. Shadow must continue returning the V1 winner. Compare the V2 shadow decision with replay using the saved binding. Preserve existing replay records.

- [ ] **M1 — Remove stale content from activity.** [Memory handlers](../dsh-memory/index.js) · [Store](../dsh-memory/storage-sqlite.js) · [Policy tests](../dsh-memory/test-memory-policy.mjs)

  1. Save a unique marker, search it in two sessions, delete it, then query the owner session and web routes. The review reproduced `savedCount=0` alongside the deleted text in `lastSearch.topHits` and session events.
  2. Store hit IDs and ranking metadata in activity caches. Resolve previews in a bounded batch from visible rows when reading activity. Replace missing or ineligible content with a status. Cover `sessionLog`, `sessionLastSearch`, `recentEvents` and client refresh. Preserve historical counts. Make the per-session cache bounded across sessions as well as within one session.
  3. Assert no deleted marker in fresh activity, web or dashboard responses from either session. Test edits, archive, expiry, more than 50 intervening events, a failed deletion and restart. Previously admitted host messages have a separate lifecycle.

- [ ] **O1 — Correlate events with their originating turn.** [Trace capture](../dsh-observability/capture-trace.js) · [History capture](../dsh-observability/capture.js) · [Trace tests](../dsh-observability/test/trace.test.js)

  1. Replay turn 1 start at 100, tool call at 105, end at 110 and turn 2 start at 120. Deliver turn 1's memory event with `occurredMs=109` after turn 2 starts. The current capture assigns it to turn 2. Repeat the same start event and send an inherited child event with `isOwnSeq=false`. Both produced extra run spans in review.
  2. Check ownership and deduplicate host events by session, format version and sequence before allocating random IDs. Keep a bounded index of active and recently finished calls with their original trace, parent span and time window. Prefer a unique call match. Use an unambiguous turn window when identifiers are missing. Mark unresolved events unlinked after the bounded wait.
  3. Assert two roots, one memory span under the original tool and zero inherited spans. Test reused call IDs, late results, child-before-parent, idle timeout, shutdown and session disposal. Expire pending items even without further traffic. Release completed runtime and routine references after the correlation window. Load-test repeated session creation and report retained entries.

## Phase 1 · Reliable, explainable operations

- [ ] **M2 — Preflight saves before network calls.** Extract one synchronous decision function in the store. After policy, input and scope validation, inspect exact text before predecessor eligibility. Recheck under `BEGIN IMMEDIATE` after any embedding work. Keep model binding on vector writes. Use a cold plugin restart with a counted stub. Active duplicate, successful replacement replay, archived match and known-invalid predecessor must make zero digest and embedding calls. Parallel first writes may each embed but must converge on one ID and one FTS entry. Inject an insert failure after retirement and verify the predecessor remains searchable. [Save design](plugins/memory-improvement-research.md#save-order-and-races)

- [ ] **O2 — Align trace producers and ingestion.** Exercise real producer envelopes through `createTraceCapture().ingest` with and without an active turn. Memory currently permits 180-character call IDs while trace validates 128. For v1, omit unsupported optional IDs at the producer and use safe fallback correlation. Test lengths 128, 129 and 180, missing IDs and concurrent calls. Reject malformed or oversized attributes before pending-queue admission. The current unresolved path accepts an invalid envelope into the buffer before validation. Record a bounded diagnostic without payload text. Test absent, throwing and full trace services. Persistence and routing must still succeed. [Memory trace tests](../dsh-memory/test/trace-publish.test.js) · [Trace contract](trace-contract.md)

- [ ] **R2 — Explain a null route to the lead agent.** Return a compact diagnostic on failure with the effective task, scope, locality sources (bundle, caller, parent), strategy, fallback and counts by exclusion reason. Derive these from the persisted decision. Include V2 ranking exclusions as well as base-pool rejections. Keep summaries, credentials and paths out of trace events. Test an empty host allowlist, all routes disabled, inherited locality, missing pricing under a hard budget and exhausted candidates. Confirm the tool, owner detail and replay agree. [Routing guide](plugins/model-routing.md)

### R2 locality diagnostics

**Proposed additive contract.** Preserve the selector's current top-level fields and enforcement. For this implementation run only the lead delegates. Pass `localOnly: false` for ordinary work permitted on remote models and `true` for mandatory local inference. The effective value is `configured || requested || inherited`. A false request cannot clear a restriction. See the [operator checks](plugins/model-routing.md#troubleshooting-a-blocked-edit).

- [ ] **R2a · Capture the cause.** Extend `delegationContext` in [index.js](../dsh-model-routing/index.js) to record a bounded inheritance reason. Preserve existing pinning and parent validation. Capture all three inputs before evaluating the OR. Store the snapshot with the decision, including null routes. Use `decisionEventId` for failed selections because `recommendationId` can be null. Derive the response and owner view from the same decision snapshot. Historical rows without provenance show Unknown. Keep the trace event allowlist unchanged.
- [ ] **R2b · Explain the decision.** Add `diagnostics` to null results. Include effective task, edit scope, binding, strategy, fallback and aggregate counts for the engine that returned the decision. Count each configured endpoint once by its first terminal exclusion. Keep shadow comparisons separate. Report host rejection after selection as a separate dispatch outcome. U5 shows requested and effective locality, contributing causes, counts and a localized next action. Keep detailed candidate identities in owner-only views.

Example fragment for a synthetic unmarked child with six otherwise eligible remote endpoints:

```json
{
  "route": null,
  "reason": "no-eligible-route",
  "diagnostics": {
    "task": "edit",
    "editScope": "complex",
    "locality": {
      "configured": false, "requested": false, "inherited": true,
      "effective": true, "inheritanceReason": "missing-marker"
    },
    "candidates": { "total": 6, "eligible": 0, "excluded": { "not-local": 6 } }
  }
}
```

- [ ] **R2c · Regression matrix.** Use synthetic sessions, a temporary audit database and a dispatch spy. Check V1, V2 shadow and V2 active. Compare the original snapshot with the tool and owner view. A replay must distinguish historical inputs from recomputed results.

| Fixture | Expected evidence |
| --- | --- |
| Identified root or valid unrestricted child after restart, both flags false | Remote endpoint eligible when other requirements pass |
| Configured, requested and linked-parent restrictions separately and together | All inputs preserved. Only explicitly local eligible routes may win |
| Missing session, missing or invalid marker, missing record, parent mismatch | Distinct reason per case where observable. Remote-only pool returns null, zero dispatches |
| Remote permitted but all candidates disabled, unauthorized, over budget or outside binding | Correct exclusion reasons. No invented locality failure |
| Host rejects a selected pair, or legacy audit row lacks provenance | Preserve recommendation vs execution distinction. Missing fields display Unknown |

## Phases 2–3 · Agent memory

- [ ] **M3 — Introduce v4 keyed directives.** Follow the [typed save and update contract](plugins/memory-improvement-research.md#proposed-tool-contract). Preserve untyped records, old response shapes, IDs, lineage and model binding. Start with `docs.language`. Resolve scope before pin filtering. An active project override shadows the same global key even when unpinned. Explicit pin changes require user provenance. Test equivalent bilingual wording, ambiguity, rollback, concurrent replacement and a one-task exception. Keep automatic writes off by default.
- [ ] **M4 — Deliver pinned rules to Desktop.** Prepare project identity per session before the model step and use the synchronous dynamic context provider for local reads. Follow the [Desktop integration design](plugins/memory-improvement-research.md#desktop-delivery-and-controls). Distinguish stored, selected, delivered and applied. Verify delivery with synthetic input captured at the model boundary, then inspect the generated file. Test concurrent repositories, last-pin removal, disabled recall, resume and compaction. A direct rule lookup uses zero inference calls.
- [ ] **M5 — Introduce v5 evidence and historical queries.** Implement the [typed evidence contract](plugins/memory-improvement-research.md#typed-evidence-entity-and-time-writes-v5). Preserve the original message or tool-result ID separately from the save call ID. Validate both endpoints on one-hop lookup. Deduplicate by stable occurrence. Test A → B → A at interval boundaries, unknown dates, expired records, source deletion and conflicting evidence. The main agent performs read-only synthesis. A failed connection alone cannot establish a stopped service.

Use 80–120 bilingual cases split by underlying scenario. Apply the [existing evaluation gates](plugins/memory-improvement-research.md#delivery-and-acceptance) to held-out cases. Require zero cross-project disclosure, silent incorrect replacement and unsupported confirmed diagnosis. Measure Recall@5 ≥90%, evidence correctness and cross-session task success ≥95% each, stale and unsupported answers ≤2% each, and same-path p95 regression ≤25%. Record numerator, denominator and failures for each metric.

## Phases 4–6 · Quality and feedback

- [ ] **R3 — Calibrate selection before enabling active learning.** [Routing store](../dsh-model-routing/routing-store.js) · [Replay](../dsh-model-routing/replay.js) · [Bundled settings](../dsh-model-routing/cordis.patch.yml)

  1. Keep the shipped `v2-shadow` baseline during measurement. Separate rate limits, exhausted quota, transient 5xx, authorization errors and context overflow. Respect a known retry time, bound recovery probes and preserve pre-first-chunk retry rules. Test failure → cooldown → recovery with a controlled clock.
  2. Report known cost coverage by provider/model and currency. The shipped price table covers only DeepSeek V4 Pro. Keep missing prices unknown and preserve provider-reported charges. Monthly caps require reservations and reconciliation before enforcement.
  3. Compare recorded, static and learned decisions on the same disposable routing database copy. Stratify by task, complexity and revision. Count only completed, unambiguous executions with independent owner verdicts. Report first-pass acceptance, rework, no-route rate, fallback, cost per accepted task and p95. Replay measures decision changes. Use paired task runs to establish actual quality. Enable one task at a time only after it preserves hard constraints and meets the chosen quality/cost target.

```sh
# Set ROUTING_REVIEW_DB to an absolute path to a disposable SQLite backup.
npm --prefix dsh-model-routing run replay -- "${ROUTING_REVIEW_DB:?Set ROUTING_REVIEW_DB}" recorded
npm --prefix dsh-model-routing run replay -- "${ROUTING_REVIEW_DB:?Set ROUTING_REVIEW_DB}" static
npm --prefix dsh-model-routing run replay -- "${ROUTING_REVIEW_DB:?Set ROUTING_REVIEW_DB}" learn
```

- [ ] **O3 — Version cross-plugin feedback.** Maintain metadata-only v1 events. Introduce v2 only for new fields or event kinds such as context selection and verified delivery. Define schemas, limits, migration, unknown-version handling and mixed-version fixtures first. Upgrade readers before writers. Track usage only when the action has separate verification. Keep optional health/cost reads bounded and expose freshness. With stale or missing data, fall back to local policy and flag incomplete coverage. [Observability guide](plugins/observability.md) · [UI specification](ui/plugin-information-design.md)
- [ ] **E1 — Evaluate optional inference separately.** Compare entity lookup, one-hop evidence, a local reranker and background summarization one at a time. Hold data, output budgets and model revisions constant. Require measured benefit within the latency gate. If optional delegation has no eligible model, skip it and keep confirmed rules usable. Keep background capture and persisted beliefs opt-in.

## UI and interaction review

Keep the existing entry points. A user should be able to identify which project a memory belongs to, why a model was skipped and what actually ran without opening three detail panels. Keep full identifiers, diagnostics and raw event history in expandable details. Use the [interaction specification](ui/plugin-information-design.md) for shared behavior.

### Phase 0 · Reproduce before changing the clients

The four cases below were reproduced with synthetic responses in a temporary Node VM using the client factories, mock React hooks and element inspection. The checks exercised state transitions without a browser. Add permanent tests in the respective client suites using deferred fetch responses and rerenders. Assert visible output and enabled actions after each transition. Keep the original tests for helper functions.

| Priority and source | Reproduction and observed result | Change and acceptance test |
| --- | --- | --- |
| P0 · U1 · [TraceDetail](../dsh-observability/client.js) | Open a run containing span S. Return 403 on the next detail request. The owner warning and the cached tree containing S coexist. This exposes previously loaded content in the UI. No fresh unauthorized read was demonstrated. | Render denial before the header or tree. Clear cached detail, selected span and event pages, cancel pending work and invalidate late responses. Test 401 and 403, including pagination. No run metadata, copy action or previous span remains in the affected view. Retry requires a successful fresh response. |
| P1 · U2 · [TracesView and TraceList](../dsh-observability/client.js) | Load All with a completed run and a next cursor. Switch to Failed and return 500. The error path assigns the new key to the old rows and cursor. Loaded-run metrics still count the completed run. | Separate filter identity (session, scope, status, window) from refresh generation. Derive rows, metrics, cursor and Load more from the matching snapshot only. A failed filter change shows Retry with no old results. A failed refresh of identical filters retains labeled stale data. Test a delayed success from the previous request too. |
| P1 · U3 · [StatusPage](../dsh-memory/client.js) | Open a memory, remove it from the next successful response and refresh. The list is empty but the drawer retains the content. The selected object survives replacement of the dataset. | Store the ID and resolve against the latest visible records. Update edited content in place. Clear selection on denial or disappearance, announce that the record left the view and restore focus. Verify delete, archive, filter, retry and an empty response. Absence from the loaded sample alone cannot prove deletion. Pair with M1. |
| P1 · U4 · [EventView and policyStatus](../dsh-model-routing/client.js) | Return one configured route with no decisions or events. The policy contains the endpoint before the shared empty-state wrapper replaces its children. Filtering the last event out can also hide the reset controls when decisions are empty. | Keep policy summary and active filters visible on successful empty responses. Give decisions and observed events separate empty states. Show setup guidance for zero configured routes, waiting guidance for zero activity and Clear filters for zero matches. Test all three plus denied access. |

### Phase 1 · Simplify daily use

- [ ] **U5 · Memory and Routing.** In Memory, distinguish global, all projects and a specific project. Show a short project label on each row, disambiguate duplicate names and keep the full key in detail. Show matched / loaded / total counts beside search. The client requests up to 2,000 items. A miss in a partial sample should say “No matches in loaded records”. Test two repositories with identical text and a global record. In Routing, lead with task, decision and confirmed execution. For a blocked edit show the first actionable rejection from R2 and expand per-candidate reasons on demand. Keep requested, recommended and executed models distinct. Label event filters as applying to observed events only. Test an unavailable pin, observation without dispatch and a recommendation with no execution evidence.
- [ ] **U6 · Observability freshness and request volume.** The list and detail schedule terminal refreshes at 8 seconds and running refreshes at 10 seconds. The cost effect depends on the window and translator, so a manual refresh can leave cost unchanged while the view timestamp advances. Label cost with its all-session time window and own timestamp. Refresh it explicitly on manual Refresh. Pause pending timers when hidden, resume once on visibility and stop automatic terminal detail polling. Move per-row model and verdict enrichment into the list response or a batch lookup. The current four-worker effect depends on the facts it writes, which can restart pending work. Verify with 100 runs, one manual refresh and a hidden tab. Count requests, confirm no per-row detail calls on initial load and check that a failed cost request leaves run navigation usable.
- [ ] **U7 · Shared keyboard and narrow-panel behavior.** Change the [shared kit](../scripts/ui/shared-ui-kit.js) and synchronize all three client copies. Measure available panel width. A wide window can contain a narrow panel. The trace span inspector reserves 300 px inside the run drawer. Stack it or replace the tree with a Back action when both cannot fit. Route Escape to the innermost active layer first. The outer drawer currently captures it on the document before the span listener on the window can handle it. Ignore IME composition. Return focus to the last opener or a stable filter if that row disappeared. Check 36 px minimum targets on trace chips and close buttons.

### Verification and rollout

Run from the repository root. The existing 37 tests passed during review. The prototype locale check could not connect to the local browser debugging port. Desktop layout and keyboard behavior remain unverified.

```sh
node --test dsh-memory/test/client.test.js dsh-model-routing/test/client.test.js dsh-observability/test/ui-contract.test.js scripts/ui/shared-ui-kit.test.js
git diff --check
```

1. Ship U1 first. For each U1–U4 case, capture the failing assertion on the baseline and the passing result after the fix. Repeat in the installed Desktop client using disposable data.
2. Check English and Chinese at panel widths 360, 768, 900 and 1120 px, including a narrow panel in a wide window. Use a long model ID, keyboard-only navigation and Chinese composition. Verify no page overflow, visible focus, modal Tab containment, first Escape closing the span and second Escape closing the run.
3. Record build, locale, width, expected and observed results, request counts and redacted evidence in the [validation log](ui/plugin-information-validation-log.md). Track prototype and installed-client results separately. Release each plugin independently. Revert a failing presentation change while retaining denial and snapshot guards. If the denial guard fails, disable the affected detail view until fixed.

## Phase 7 · Workflow governance

The [operator guide](plugins/workflow-governance.md) describes defaults, evidence and recovery. These checks refer to source and synthetic validation. Installed Desktop acceptance remains open.

| Item | Implementation | Verification |
| --- | --- | --- |
| G1 | Aggregate retained parent and direct child usage and costs | Match replay counts, separate currencies, report missing usage |
| G2 | Evaluate workflow and agent limits | Advisory signals leave route authorization intact |
| G3 | Measure latest and peak input including cache | Warning and handoff thresholds |
| G4 | Build structured handoffs from task and test labels | Reject arbitrary fields and conflicting states |
| G5 | Save and resume versioned project checkpoints | Reject stale writes, child access and cross-project reads |
| G6 | Detect consecutive identical calls | Keep argument digests in session memory only |
| G7 | Suggest checking prior work and pausing new dispatch | Require execution evidence and match parent, endpoint, task and locality |
| G8 | Distinguish caller locality from mandatory policy | Keep restrictions on no-route outcomes |
| G9 | Display English and Chinese workflow totals and agent rows | Synthetic rendering, coverage and truncation notices |
| G10 | Compare eligible learned rankings with existing policy | Minimum sample and revision tests, no automatic dispatch |

## Documentation and release checklist

- [ ] **Align implementation and guides in each change.** In the [root README](../README.md), distinguish stream shadow from V2 delegation shadow. In the [routing guide](plugins/model-routing.md), document inferred edit binding. In the [Memory guide](plugins/memory.md), describe preview retention and deletion. Keep the research proposal labeled until implementation passes.
- [ ] **Resolve trace contract differences.** The frozen contract describes raw storage of unknown versions and span pagination. Current validation rejects unknown versions on the resolved path, and detail pages events while returning at most 500 spans. Document current behavior and choose an explicit compatibility policy before a version change. Prefer rejection with metadata-only coverage for unrecognized payloads. Distinguish the code default of off from the [bundle setting of on](../dsh-observability/cordis.patch.yml).
- [ ] **Run the compatibility matrix below** with disposable databases. Check owner-only status routes and inspect generated metadata for synthetic content markers. Update English and Chinese UI labels together. Record Desktop evidence in the [validation log](ui/plugin-information-validation-log.md).

| Installed or simulated environment | Required result |
| --- | --- |
| Memory alone, embedding service offline after initial write | Duplicate reuse and direct rule reads work. New vector writes fail cleanly. |
| Routing alone or Observability unavailable | Selection obeys the same authorization and candidate policy. |
| Both producers with trace enabled, disabled, throwing or saturated | Same tool outcomes. One linked event per observed operation when healthy. No trace payload contains memory previews or task text. |
| Two repositories with conflicting language defaults | Fresh README follows the correct project. A one-turn exception leaves the durable rule intact. |
| Trace history removed, memory retained | Memory remains usable and can report evidence with its own provenance. |
| No eligible model for optional work | No unauthorized dispatch. Core memory operations remain available. |

**Rollback.** Restore the previous plugin version for code-only changes. Switch routing back to shadow and stop optional producers first for scoring or telemetry regressions. Before each SQLite migration, take a consistent backup, rehearse upgrade and reopen on a copy, and compare IDs, counts, FTS results and provenance. If a downgrade requires restoring a snapshot, reconcile later writes before replacement. Never overwrite the user's live database during review or testing.

## Design references

| Reference | Decision informed |
| --- | --- |
| [Hindsight](https://aclanthology.org/2026.acl-demo.27/) and [Mastra working memory](https://mastra.ai/docs/memory/working-memory) | Separate evidence from hypotheses and keep a compact set of working rules. |
| [RouteLLM](https://github.com/lm-sys/RouteLLM) and [LiteLLM Router](https://docs.litellm.ai/docs/routing) | Calibrate on representative tasks and separate model quality from endpoint health. |
| [OpenTelemetry tracing API](https://opentelemetry.io/docs/specs/otel/trace/api/) and [Langfuse masking](https://langfuse.com/docs/observability/features/masking) | Use explicit trace correlation and minimize payloads before telemetry leaves the producer. |
