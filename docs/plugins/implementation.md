# DeepSeek Harness 0.3.0-rc.2 implementation and acceptance

Related architecture guide · [Component architecture and collaboration](architecture.md#ownership-and-storage)

**14 December 2026 · DSH 0.3.0-rc.2.** The installed Desktop runtime and the local [Harness reference](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.2) match the RC2 tag at `3c8592f541`. The original RC1 review used `bb6cdc3826`. Historical results below retain their original versions.

The six manifests keep `^0.2.3-alpha.2 || ^0.3.0-rc.1` for backward compatibility. The [compatibility test](../../scripts/desktop-compatibility.test.mjs) evaluates each manifest against the two older versions, RC2 and the installed runtime. Only the installed runtime composes profiles. Set `DSH_EXPECTED_VERSION` to require an exact runtime for acceptance.

The RC2 agent loop ignores the deprecated startup setting `agent-loop.agents`. The six local bundles do not depend on it. Context still lacks a verified selective writer. Keep active pruning disabled.

## Progress at a glance

The [development roadmap](../roadmap.md) orders the remaining work. This register records what has been verified.

As of 14 December 2026, **all six integration phases have some working code or automated evidence, but none has cleared every remaining gate below.** Context P3–P4 has exploratory evidence only. Count integration phases in the [phase register](#phase-register). The design documents combine and split deliverables differently, so their rows are not additional completion counts. Evidence in one row does not establish that the row's entire target is implemented.

| Design | Evidence in this checkout | Remaining work |
| --- | --- | --- |
| [Reliability](tool-call-reliability.md) P0 measurement | [Replay](../../dsh-observability/test/observability.test.js) reproduces 23 attempts including nine completions, 11 failures, two cancellations and one unsettled record. Nine steps recover despite duplicate delivery. A later failure reduces recovery to eight despite a completion in another session. | Reconcile historical trace and attempt counts on matched windows. Explain the historical three versus eleven discrepancy with matched host evidence. |
| Reliability P0 compression | [Native guard](../../dsh-context/test/context.test.js) blocks whole-surface writes. Five attempts produce zero native invocations. | Identify the active compress owner. Replay five malformed proposals and a corrected one at that boundary. Native pruning cannot establish suppression for a different tool. |
| Reliability P1 prevention | [Selector](../../dsh-model-routing/index.js) rejects editScope on review. Memory checks explicit and inherited pins against current user provenance. | Exercise moved paths, ambiguous edits, missing inspection capabilities and unavailable children together. Keep retries host-owned. |
| Reliability P2 rollout | Source and installed SDK checks passed. | Run matched trials and compare accepted tasks, failure rates and cost. |
| [Context](context-redesign.md) P0–P1 baseline and recovery | The [disk probe](../../dsh-context/test/persistence.mjs) recovered 65/65 originals across processes in observe mode with explicit recovery and zero appended events. | Verify the active preset, protected failures and full Desktop reopen in isolation. |
| Context P2 shadow | [Planner](../../dsh-context/planner.js) now checks closed turns and tool pairs before preview. Pressure-aware search, caller budgets, Timeline and the [conversation tab](#context-conversation-tab) are available. | Measure actual child prompts per provider and verify snapshot freshness across steps. |
| Context P3–P4 execution and summaries | An [exploratory RC2 probe](#native-engine-progress) demonstrated one scoped replacement and reproduced a cancellation race. No production writer is present. | Require an exclusive preset owner and a safe commit boundary before enabling writes. |
| Context P5 rollout | Partial coverage through registration, trace and UI tests. | Complete Desktop and route-level comparisons before promotion. |

## Phase register

| Phase | Delivered in the checkout | Remaining gate |
| --- | --- | --- |
| 0. RC2 admission | The [14 December rerun](review-plan.md#verification-and-handoff) used installed Desktop 0.3.0-rc.2. Its compatibility check accepts the bundle configuration for each of the six local packages and all six together in a temporary profile without version exemptions. | Confirm service injection, enablement and tracing in a running disposable Desktop instance. Profile composition alone cannot establish live activation. |
| 1. Reliability | [Observability](observability.md) groups bounded failure reasons, counts [repeated tool errors](observability.md#repeated-tool-errors), displays step recovery and tool coverage in English and Chinese, and publishes historical endpoint health. | Synthetic plugin trace counts agree. Compare with the built-in Desktop trace. Validate display on a narrow screen and under delayed responses. |
| 2. Context | [Context](../../dsh-context/README.md) offers pressure bands, a read-only shadow plan, a read-only fallback and recovery from owned native replacements. | Native zstd JSONL reopen passed across Electron processes. Verify a full Desktop restart separately. Active selective pruning remains unavailable until a host adapter can enforce exclusions. |
| 3. Routing | [Routing](model-routing.md) consults recent endpoint health in V2 shadow comparisons and stores local counts for paired offline replay. Optional [child budgets](model-routing.md#child-context-budget) set a minimum required window in all three engines. | Evaluate the counterfactual rankings against owner feedback before changing live weights. |
| 4. Memory | [Memory](memory.md) supports optional owner approval, first-step project pins and [metered automatic searches](memory.md#automatic-search-budget). | Check human approval separately from the [local recall baseline](memory.md#local-recall-baseline). Check [expiry and conflict handling](memory.md#review-expiry-and-conflicts) in the live owner panel. |
| 5. Presentation and connectors | Overview shows reliability. Timeline shows the [live Context estimate](observability.md#read-the-live-context-estimate). Airtable and OpenRouter recognize configured MCP namespaces. OpenRouter retains five read-only native tools. | Test OAuth and account UI in isolated accounts. Keep existing trace pages until equivalent host navigation is verified. Remote catalog polling is not enabled. |

## Six-plugin verification baseline

**14 December 2026 · c59befb with local changes · Node 26.15.0 · Desktop 0.3.0-rc.2.** The [expanded release command](#verification-and-rollback) passed 518 source tests with no skips. Six isolated packages passed 468 tests. The Context V2 envelope case was excluded and the Observability lifecycle case skipped in isolation. Both passed in the repository. The separate profile check accepted all six bundles. Installed validators covered ten output schemas, thirteen routes and five owner/guest probes. Context SDK and reopen, Memory approval and Observability smoke passed with synthetic data. The native pruner negative control still shows protected changes. This run supplies no N0 transaction results or live Desktop acceptance. It is the later aggregate baseline; the Context-tab run below remains earlier milestone evidence rather than a competing current total.

## Native engine progress

**14 December 2026 · RC2 · Writes blocked.** The [temporary SDK experiment](native-compression-engine.md#decision-and-evidence) rejected invalid and oversized summaries. A short checkpoint replaced only the first selected message. Same-process reopen preserved the original event. In a separate run, cancellation occurred before visible replacement but the replacement still persisted. Reproduce E03 as a negative control before testing a candidate fix. Neither SDK availability nor the successful read-only UI tests establish safe execution.

| Native work | Capability plan | Context design | Current evidence and next decision |
| --- | --- | --- | --- |
| N0 · Host admission | M0 | P0 | Exploratory only. Commit E01–E02 fixtures, the stock-reproducible E03 negative control and the long-session comparison workload. Verify the actual preset owner and keep candidate-only commit boundaries blocked. |
| N1 · Scoped plans | M2 preparation | P2 | Existing tool previews cover part of selection. Test balanced groups, staleness and minimum gain with E04–E06. |
| N2 · Search and catalog | M1 | P1 | Existing 65-result probe covers pruned tools. Verify nested summary lineage, full-log cursors, old anchors, resource bounds, cancellation and scope denial separately with E07–E08. |
| N3 · Transactions | M2 | P3 | Blocked by E03, the missing supported public transaction capability, unverified exclusive ownership and missing direct-caller authorization evidence. Require E01–E12, E16 and E18 plus the disposable Desktop manual gate. |
| N4 · Summaries and expansion | M3 | P4 | Proposed. Validate hierarchy and routing separately from next-request expansion. |
| N5a · Read-only reporting | M4 read-only slice | P5 read-only slice | Read-only tab shipped in source. Require read-only E16 and bounded history without exposing action tools. |
| N5b · Automatic rollout | M5 | P5 automation slice | Full automation requires E01–E18, paired benchmarks and live evidence. |

Rows map overlapping plans to one implementation sequence. N5a and N5b are two release slices of the former N5 package, not additional work. Use the [native acceptance matrix](native-compression-engine.md#acceptance-matrix) for exact assertions. The historical 65/65 result comes from a different cross-process test and does not count toward the summary restore gate.

## Context conversation tab

**Earlier 14 December 2026 milestone · c59befb with an earlier dirty-tree state · Node 26.15.0 · Desktop 0.3.0-rc.2.** The [Context tab](context-ui.md) uses a dedicated read-only owner route. The existing Timeline summary remains independent. The counts below are preserved historical evidence for this milestone; use the [six-plugin verification baseline](#six-plugin-verification-baseline) for the later aggregate run.

- Source tests using `node --test dsh-context/test/context.test.js` passed 29 cases. The release helper passed 438 repository tests with no skips, including five Context client checks in the shared UI suite and the combined lifecycle case.
- Isolated Memory, Routing and Observability passed 389 cases with one combined lifecycle skip. A separate Context npm pack check loaded the exported server and registered its browser module in a synthetic loader.
- Installed SDK checks passed nine schema checks and twelve registrations in the standard helper. The separate RC2 profile test accepted all six bundles. Context SDK and persistence probes passed. The latter exercised the new route with synthetic web and session services and actual persisted sessions. Owner reads returned 200 and guest reads returned 403 before and after reopen. Recovery preserved 65/65 originals. Electron logged a macOS task_name_for_pid diagnostic but exited successfully.
- Live Desktop tab visibility, comparison with Timeline, 360 px width, 200% zoom, themes and keyboard focus remain unverified. The shared kit reserves Escape for the host on wide panels.

## Four follow-up changes

| Area | Checkout evidence | Remaining decision |
| --- | --- | --- |
| P0 tool failures | [Workflow warnings](workflow-governance.md#repeated-failure-warnings) link matching tool successes to repeated failures and distinguish open warnings from closed turns. | Verify delivery in Desktop. Explicit retry identity remains unavailable. |
| P1 Memory | [Conflict comparison](memory.md#review-expiry-and-conflicts) separates version conflicts from independent key owners and fetches unsampled records on demand. | Check owner denial, keyboard focus and narrow layouts in both languages. |
| P1 Routing | [Quality reports](model-routing.md#evaluate-feedback-quality) split attribution by task, reject revision changes and distinguish one-sided feedback. | Collect matched owner evidence. Leave live weights unchanged. |
| P1 Context | [Negative safety probe](context-redesign.md#active-safety-result) reproduced protected-result loss from active context and partial commits. | Remain in observation mode. Scoped writes and exclusive ownership are release gates. |

## Remediation after review

The [attribute checks](memory.md#independent-attribute-checks) cover stored and missing keys separately from semantic retrieval.

The [strict hybrid comparison](memory.md#strict-threshold-comparison) measures opt-in ranking and rejection of unsupported queries. Validate on new examples before changing defaults.

The [retrieval and replay evaluation](review-plan.md#retrieval-and-replay-evaluation) adds a fixed bilingual corpus and reproducible feedback weighting.

The [Memory and Routing access review](review-plan.md#memory-and-routing-access-review) covers concurrent denial, delayed responses, repeat submissions and retry behavior in the conversation tabs.

The [Traces interaction follow-up](review-plan.md#trace-interaction-follow-up) covers denial during pagination, delayed detail layout and keyboard focus. Synthetic client checks passed. Live Desktop acceptance remains open.

The [P2 follow-up](review-plan.md#verification-and-handoff) added owner-only conflict paging, runtime adoption counts, retention hints and warning recovery trends. P2-3 now reports [local replacement and read estimates](../../dsh-context/README.md#replacement-and-read-accounting). P2-5 adds [task-level review criteria](model-routing.md#review-readiness-by-task). Both need representative Desktop evidence.

The [four-plugin review](review-plan.md) reproduced **2 P0 and 5 P1 findings** after the changes above. All seven have source changes and automated checks as of 14 December. Desktop acceptance remains open. The five implemented P2 items are tracked separately. Keep automatic writes disabled and Context in observation mode for routine use.

| Area | Addressed findings | Next verification |
| --- | --- | --- |
| [Memory](review-plan.md#memory) | M1 inherited pin authorization, M2 cross-kind reuse, M3 reversed intervals | Check the committed rows, effective pins and historical reads. |
| [Context](review-plan.md#context) | C1 protected evidence, C2 stale recall allowance | Verify read-only fallback and same-model budget changes. |
| [Observability](review-plan.md#observability) | O1 obsolete warnings after a cause change | Replay two failure groups followed by one matching success. |
| [Routing](review-plan.md#model-routing) | R1 rework exclusion across revisions | Compare same and changed revisions with escalation enabled. |

## Next acceptance runs

| Order | Procedure | Pass condition |
| --- | --- | --- |
| 1 | Open a disposable Desktop profile with one Context owner. Exercise a read and a missing file. Compare built-in trace IDs, Timeline and Overview in the same window. | Two ended calls and one error. Verify missing ends separately. No raw result appears in plugin responses. |
| 2 | Switch models during a pending estimate, refresh Timeline, then reopen Desktop. Repeat with Context removed and with a guest account. | No previous-model snapshot, no blocked history for the owner, guest denied. Validate narrow English and Chinese layouts. Check 65 references after restart in an isolated prune fixture. |
| 3 | Use the 17,000-token handoff example against a local 16,000-token route, then an authorized 32,000-token route with equal capabilities. | Small route excluded. The larger route reports 15,000 tokens remaining if selected. Confirm actual child identity separately. |
| 4 | Collect new paired health decisions with owner verdicts. Run the [offline comparison](model-routing.md#compare-endpoint-health-offline). Test Memory approval in Desktop. Check [exact fact lookup](memory.md#look-up-a-known-fact) in larger projects with unknown and ambiguous keys. Verify that the agent checks recorded attributes before answering. | Report pair count, changed winners, confirmed outcomes and unjudged reasons. Keep defaults unchanged until enough matched evidence exists. |
| 5 | In isolated accounts, test each connector with a configured host namespace, then a removed entry. | One active owner per namespace. Verify OAuth, account display and the configured native tools. |

## Reproduce and interpret the baseline

The [incident sample](tool-call-reliability.md) had 37 tool failures among 2,828 ended calls, one missing end and 11 failed model attempts across nine steps. These are historical observations. No post-upgrade production reduction has been measured.

1. Use a fixed synthetic workload with one successful read, one missing file, a repeated call, two children sharing step numbers, a retried model request and an interrupted stream. Run with the same model, permissions, input and concurrency in each comparison.
2. Compare the same profile, session versions and time interval. Overview filters by the last span timestamp. The historical report used first timestamp. Include boundary-crossing spans separately when reconciling results.
3. Count one model attempt per durable assistant event. Count a recovered step only when a greater assistant sequence completed after its final failure in the selected window and filter. Group by session, version, turn and step. Notifications do not increase attempts. Missing links are reported separately. Recovery does not prove final task acceptance.
4. Count tool errors among results with an end. Surface missing ends separately. A model filter hides tool counts because model ownership can be ambiguous. Denials and cancellations retain their original failure status with separate reason labels when the host provides a code.
5. Compare task acceptance, total input tokens, tool failures, wall time and recovery coverage. Use the historical 1.31% tool error rate only as context. The proposed targets of under 0.8% tool errors and 15–30% fewer input tokens require matched evidence and no task-quality regression.

## Follow-up evidence

- The installed RC1 Session Store and projection services processed a synthetic successful read and a failed read. The plugin Overview showed two ended calls and one error. Timeline had two tool rows. Plugin Trace had one completed and one failed tool span. The result canary was absent from all three responses. This does not exercise the built-in Desktop trace UI.
- Regression tests cover a 16,000-token local candidate with and without a 17,000-token child budget, a larger authorized route, delayed estimates, disposal, missing Context, guest denial and partial previews.
- A read-only review of 56 existing shadow decisions found zero eligible pairs. None had the saved inputs needed for both rankings. Synthetic tests demonstrate a changed winner, rejection of another child’s completion and correct attribution after a revised verdict. The [health replay report](model-routing.md#compare-endpoint-health-offline) breaks down unjudged pairs by reason. Production benefit is unmeasured.
- The [Memory approval probe](../../dsh-memory/test/approval-sdk.mjs) uses the installed question service with synthetic answers and a stub embedding response. It checks decline, approval, duplicate reuse and returned schema validity. Both save switches remain off by default.
- The bilingual evaluation passed keyword recall at five (8/8), synthetic hybrid recall at five (6/6), one-hop evidence (4/4) and cross-session actions (6/6). No stale or cross-project hits appeared in two checks each. These small synthetic samples do not estimate live model accuracy.
- A first native disk experiment pruned after a turn ended. RC1 rejected that log on reopen. The plugin no longer invokes native mutation. The [disk probe](../../dsh-context/test/persistence.mjs) repeats the valid in-turn lifecycle on temporary data.

## Execution boundaries

### Reliability and routing

[The classifier](../../dsh-observability/reliability.js) maps allowlisted codes to fixed categories. For legacy error receipts, two bounded local checks recognize a specific 429 overload subtype and a premature stream termination. A generic server error remains generic. No message, model output, error body, argument or path is added to telemetry. Existing records are not reclassified from private transcripts.

The internal observabilityHealth.snapshot service takes provider, model and windowMinutes (1–1440, default 60). It reports completed and failed attempt counts, success rate, latency coverage, p95 and a partial flag. The newest 1,000 matching attempts form the maximum sample. Missing samples produce null rates. No new HTTP endpoint or shared database access is required.

Only v2-shadow reads the service. It uses the already authorized pool, skips pools larger than 12, limits the whole lookup to 40 ms and ignores partial or undersized samples (fewer than ten). Recent counts replace local reliability inputs for that comparison to avoid counting overlapping observations twice. Existing cooldowns, latency, eligibility and V1 output remain intact. Stored replay facts capture the comparison inputs. With a slow or unavailable sibling the selector uses its own data.

### Context and memory

Keep observe as the default. For a disposable trial, change only Context mode to shadow. Call context_status after an admitted step on the same model. The budget excludes output reserve. The band boundaries are 50%, 70%, 80% and 90%. The separate configurable planning threshold defaults to 75%.

The [shadow preflight](context-redesign.md#implemented-shadow-preflight) checks up to 4,096 events and protects the open turn and two recent completed turns. Shadow evaluates at most the latest 256 visible nodes, protects the latest four, ignores foreign, failed, mixed-media and already replaced results, and limits inspected text to 500,000 UTF-16 units and output to 32 candidates. It compares the same native meter before and after a proposed text replacement. Estimated savings exclude subsequent model serialization. The planner never submits a compression call.

The legacy prune option now gives a shadow preview and retains authorized recovery. The host can independently change visible history. Recovery requires an owned original, adjacent prune record, matching call ID and visible replacement. Reads expose original text to the agent. Keep private content out of remote runs.

Memory defaults to autoSave false, autoRecall true and adaptiveRecall false. Opt in to adaptiveRecall only for a controlled test. A high pressure hint reduces automatic search output from 4,096 to 2,400 JSON code points. At critical pressure, automatic search returns an omitted result before embedding. Explicit searches and pinned rules retain their own budgets. The optional signal never grants write permission. A second limit caps rendered results at 2,048 tokens, 5% of the input budget or remaining room below 90% utilization, whichever is smallest. Metered automatic searches share this limit within each admitted step. The first result to claim capacity reduces what remains. This limits returned memory text and does not prevent simultaneous embedding requests.

The owner inventory separates archived and expired rows. Restore rejects an independent same-scope key owner even during rollback. The [storage tests](../../dsh-memory/test-memory-policy.mjs) exercise expiry, reopen, cross-project denial and explicit resolution without changing the live database.

### Connectors

The MCP manager can retain removed instances. Only a matching name with configured true counts as occupied. A host-owned Airtable namespace keeps its own credentials and projection. A host-owned OpenRouter namespace keeps its own account and guidance. Native REST tools remain controlled by the existing tools option. Avoid configuring a second owner for the same namespace.

## Verification and rollback

Run from the repository root with Node 26 and the macOS Desktop application installed.

```sh
DSH_EXPECTED_VERSION=0.3.0-rc.2 node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs release
node dsh-memory/eval/eval-bilingual.mjs
```

The [current helper](../development.md#choose-the-checks) includes all six source suites and the additional Electron probes. Earlier runs used narrower scopes.

The historical 13 December rerun used Node 26.15.0 and Desktop SDK 0.3.0-rc.1. The two source commands passed 482 tests with zero failures or skips. Isolated tests repeat source cases and are counted separately; do not add them to the repository total. Later dated entries in the [review run log](review-plan.md#verification-and-handoff) cover different checkout states and overlapping scopes. Electron logged a macOS task_name_for_pid diagnostic during the probes. The processes exited successfully.

| Check | Observed result |
| --- | --- |
| Connector, Context and profile tests | 74 passed |
| Integrated repository suite | 408 passed including the cross-plugin lifecycle |
| Isolated packages | Memory 70, Routing 183, Observability 117 passed. One combined lifecycle check intentionally skipped in isolation. |
| Installed validators with synthetic services | Nine output schemas, ten routes, owner and guest probes on four paths, synthetic save/search/update |
| Additional Electron checks | Observability projection and redaction, Context schemas and native pruning, Memory decline, approval, duplicate reuse and parallel search accounting, step reset and key conflict validation passed with synthetic inputs. |
| Bilingual regression | 154 synthetic cases across all splits. All seven held-out thresholds passed with deterministic embeddings. The split was retrospective. |
| Installed native pruner with synthetic meter | The preview returned 32 candidates with no new events. The native pass shortened all 65 results, including one failure and two recent results. All 65 originals were recovered exactly after durable zstd JSONL reopen in a separate Electron process. Foreign and stale references denied. This exercise does not restart Desktop. |

For live acceptance follow [Desktop checks](../development.md#desktop-and-ui-acceptance). Use a disposable profile, record the loaded versions, inspect a retry and an unsuccessful search, then disable each optional service in turn. Verify that switching models clears stale estimates, reopening restores permitted evidence, and changing the project does not leak pins. Check that a host-managed MCP entry remains the sole owner.

Omit the optional handoff breakdown to resume total-only budgeting. Follow [read-only rollback](context-redesign.md#rollback-and-verification) with allowRecovery enabled if original reads are still needed. Roll back a trial by setting Context to observe, suggestSave and adaptiveRecall to false and Routing to v1 if shadow comparisons are unwanted. Disable optional bundles in the disposable profile. Removing a plugin cannot reverse durable native pruning. Use a disposable session for every destructive comparison. No database migration is required.
