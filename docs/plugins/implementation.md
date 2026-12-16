# DeepSeek Harness 0.3.0-rc.2 implementation and acceptance

Related architecture guide · [Component architecture and collaboration](architecture.md#component-boundaries)

**Current baseline: 16 December 2026 · DSH 0.3.0-rc.2.** Runtime Inspect and the installed CLI manifest report RC2; the local `deepseek-harness/` reference also identifies RC2. The original RC1 review used `bb6cdc3826`. Historical results below retain their original versions and are not a current work queue.

The six manifests keep `^0.2.3-alpha.2 || ^0.3.0-rc.1` for backward compatibility. The [compatibility test](../../scripts/desktop-compatibility.test.mjs) evaluates each manifest against the two older versions, RC2 and the installed runtime. Only the installed runtime composes profiles. Set `DSH_EXPECTED_VERSION` to require an exact runtime for acceptance.

The RC2 agent loop ignores the deprecated startup setting `agent-loop.agents`. The six local bundles do not depend on it. Context still lacks a verified selective writer. Keep active pruning disabled.

## Current baseline

The [roadmap](../roadmap.md) is the only work queue. This register records evidence, not new tasks. The [architecture ledger](architecture.md#capability-evidence-ledger) records the 15 December native/source review and the [future-capability register](future-capabilities.md) holds custom N3–N5b writes outside the active backlog.

| Area | Latest recorded delivery evidence | Remaining supported acceptance or implementation |
| --- | --- | --- |
| Context | N0 stock characterization; N1/N2 source tests; N5a read-only reporting. The latest N5a entry reports Context 64 and UI 119 passing. N1 is library-only, not a registered tool. | ACC-CORE-01 Desktop acceptance, CTX-QUERY-01 native read migration, and CTX-PLAN-01 planner consolidation. No custom writer is active. |
| Memory | Pins, hybrid retrieval, approvals, checkpoints, and the owner checkpoint read contract. [Checkpoint discovery](#strict-auxiliary-call-suppression-and-checkpoint-discovery) records 83 source tests and installed SDK success. | ACC-CORE-01 and MEM-SCOPE-01. Automatic writes remain opt-in. |
| Model Routing | Strict/alias/preferred selection and execution evidence. [Strict Jev suppression](#strict-auxiliary-call-suppression-and-checkpoint-discovery) records 234 source tests and installed SDK success, with Pro implementation and review executions. | ACC-CORE-01 for actual Desktop child execution. Representative live policy quality remains unmeasured; keep current weights. |
| Observability | Native-event capture, reliability, traces, workflow advice, and the read-only [usage summary tool](#usage-summary-tool-obs-usage-01) have source and installed SDK evidence. The [weekly sample](operations.md#weekly-follow-up) records observed failures and recovery counts. | ACC-CORE-01 matched-window/Desktop acceptance, OBS-TOOL-01, OBS-MODEL-01, OBS-PREVENT-01, and OBS-COST-01. The historical difference of three Trace failures and eleven session attempts remains unresolved. |
| Airtable | Fresh 15 December synthetic suite: 35/35 passing during the architecture review. | ACC-CONN-01 configured namespace/removal and live compatibility acceptance. No feature work. |
| Model Provider | Fresh 15 December synthetic suite: 19/19 passing during the architecture review. | ACC-CONN-01 credential, anonymous-catalog, redaction, and synthetic authenticated acceptance. No feature work. |
| Shared UI | Supported metric, drawer, Routing filter, and mismatch behavior has source evidence; the dated UI entry reports integrated 560 passing. | Real Desktop keyboard, IME, zoom, locale, width, denial, and request-volume acceptance remains separate. |
| Compute profiling | CMP-00 delivered a deterministic development-only profiler and moderate warm baseline over the four current computation paths. Independent Pro review accepted with no P0/P1 findings. | [CMP-00A](#cmp-00a-memory-search-attribution) found a large SQL improvement but a save regression. The [write follow-up](#memory-write-lookup-follow-up) optimized duplicate lookup. The [search fix](#memory-search-with-existing-indexes) uses existing indexes. The [100K probe](#memory-scale-at-100k-vectors) missed the vector target. Isolate SQL costs before native work. |

## Usage summary tool (OBS-USAGE-01)

**16 December 2026 · base `a367671` with existing local changes · Node v26.5.0 · Desktop 0.3.0-rc.2.** The read-only, profile-scoped `usage_summary` tool aggregates retained workflow-trace events into sanitized counts: Memory recall/save by operation, outcome, mode, scope and fallback; Routing decisions by signal, mode and reason code; Context selection totals and integer-token mean; model outcomes and failure codes; and trace coverage states. It also reads the session-capture `spans` table (`kind='model'`, canonical session version, half-open `[from,to)`) into a `usage` object of scalar token sums (`input`, `output`, `total`, `cacheRead`, `cacheWrite`), per-field coverage counts, `costKnown`, and `costs` separated by `"<CURRENCY> <source>"` (provider vs estimate and distinct currencies). It is registered in-process through the same `ctx.inject(['tools'])` pattern as `workflow_status`, is independent of `execution.enabled` and trace capture, and never returns session/trace/event IDs, model names, prompts, memory text, paths or raw spans. A focused privacy canary seeds distinctive fixture session IDs, model names and content strings and asserts none appear in the serialized result and no `profile` key is present; the `usage` object carries no model list or `reported.model`/`requested.model`.

| Command | Observed result |
| --- | --- |
| `node --test dsh-observability/test/usage-summary.test.js` | 4 passed, 0 failed, 0 skipped |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs observability` | 130 passed, 0 failed, 0 skipped |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs sdk` | Passed; Desktop SDK session/projection/writer/owner-routes/tool-counts/trace-redaction probes |

No HTTP authentication was changed and no writes were added. Live Desktop acceptance of the tool call remains under ACC-CORE-01.

## Historical integration-phase mapping

The following 14 December tables preserve the earlier integration view. They are historical mappings, not the current backlog. The design documents combine and split deliverables differently, so their rows are not additional completion counts. Evidence in one row does not establish that the row's entire target is implemented.

| Design | Evidence in this checkout | Remaining work |
| --- | --- | --- |
| [Reliability](operations.md#tool-and-model-reliability) P0 measurement | [Replay](../../dsh-observability/test/observability.test.js) reproduces 23 attempts including nine completions, 11 failures, two cancellations and one unsettled record. Nine steps recover despite duplicate delivery. A later failure reduces recovery to eight despite a completion in another session. | Reconcile historical trace and attempt counts on matched windows. Explain the historical three versus eleven discrepancy with matched host evidence. |
| Reliability P0 compression | [Native guard](../../dsh-context/test/context.test.js) blocks whole-surface writes. Five attempts produce zero native invocations. | Identify the active compress owner. Replay five malformed proposals and a corrected one at that boundary. Native pruning cannot establish suppression for a different tool. |
| Reliability P1 prevention | [Selector](../../dsh-model-routing/index.js) rejects editScope on review. Memory checks explicit and inherited pins against current user provenance. | Exercise moved paths, ambiguous edits, missing inspection capabilities and unavailable children together. Keep retries host-owned. |
| Reliability P2 rollout | Source and installed SDK checks passed. | Run matched trials and compare accepted tasks, failure rates and cost. |
| [Context](native-compression-engine.md#context-redesign) P0–P1 baseline and recovery | The [disk probe](../../dsh-context/test/persistence.mjs) recovered 65/65 originals across processes in observe mode with explicit recovery and zero appended events. | Verify the active preset, protected failures and full Desktop reopen in isolation. |
| Context P2 shadow | [Planner](../../dsh-context/planner.js) now checks closed turns and tool pairs before preview. Pressure-aware search, caller budgets, Timeline and the [conversation tab](#context-conversation-tab) are available. | Measure actual child prompts per provider and verify snapshot freshness across steps. |
| Context P3–P4 execution and summaries | An [exploratory RC2 probe](#native-engine-progress) demonstrated one scoped replacement and reproduced a cancellation race. No production writer is present. | Require an exclusive preset owner and a safe commit boundary before enabling writes. |
| Context P5 rollout | Partial coverage through registration, trace and UI tests. | Complete Desktop and route-level comparisons before promotion. |

## Historical phase register

| Phase | Delivered in the checkout | Remaining gate |
| --- | --- | --- |
| 0. RC2 admission | The 14 December rerun used installed Desktop 0.3.0-rc.2. Its compatibility check accepts the bundle configuration for each of the six local packages and all six together in a temporary profile without version exemptions. | Confirm service injection, enablement and tracing in a running disposable Desktop instance. Profile composition alone cannot establish live activation. |
| 1. Reliability | [Observability](operations.md#observability) groups bounded failure reasons, counts [repeated tool errors](operations.md#repeated-tool-errors), displays step recovery and tool coverage in English and Chinese, and publishes historical endpoint health. | Synthetic plugin trace counts agree. Compare with the built-in Desktop trace. Validate display on a narrow screen and under delayed responses. |
| 2. Context | [Context](../../dsh-context/README.md) offers pressure bands, a read-only shadow plan, a read-only fallback and recovery from owned native replacements. | Native zstd JSONL reopen passed across Electron processes. Verify a full Desktop restart separately. Active selective pruning remains unavailable until a host adapter can enforce exclusions. |
| 3. Routing | [Routing](operations.md#model-routing) consults recent endpoint health in V2 shadow comparisons and stores local counts for paired offline replay. Optional [child budgets](operations.md#child-context-budget) set a minimum required window in all three engines. | Evaluate the counterfactual rankings against owner feedback before changing live weights. |
| 4. Memory | [Memory](operations.md#memory) supports optional owner approval, first-step project pins and [metered automatic searches](operations.md#automatic-search-budget). | Check human approval separately from the [local recall baseline](operations.md#local-recall-baseline). Check [expiry and conflict handling](operations.md#review-expiry-and-conflicts) in the live owner panel. |
| 5. Presentation and connectors | Overview shows reliability. Timeline shows the [live Context estimate](operations.md#read-the-live-context-estimate). Airtable recognizes its configured MCP namespace. Model Provider (`model-provider`) registers native read-only OpenRouter, DeepSeek and Kimi tools only; it owns no `mcp__openrouter__*` MCP namespace and no OAuth account. | Test native credential selection, anonymous public catalog behavior, response redaction and synthetic authenticated reads. Test any separately configured OpenRouter MCP server's namespace and OAuth independently. Keep existing trace pages until equivalent host navigation is verified. Remote catalog polling is not enabled. |

## Historical verification register

All sections below are dated historical evidence. Preserve their original counts and limitations; do not add overlapping totals or treat them as the current baseline.

## Six-plugin verification baseline

**14 December 2026 · c59befb with local changes · Node 26.15.0 · Desktop 0.3.0-rc.2.** The [expanded release command](#verification-and-rollback) passed 518 source tests with no skips. Six isolated packages passed 468 tests. The Context V2 envelope case was excluded and the Observability lifecycle case skipped in isolation. Both passed in the repository. The separate profile check accepted all six bundles. Installed validators covered ten output schemas, thirteen routes and five owner/guest probes. Context SDK and reopen, Memory approval and Observability smoke passed with synthetic data. The native pruner negative control still shows protected changes. This run supplies no N0 transaction results or live Desktop acceptance. It is the later aggregate baseline; the Context-tab run below remains earlier milestone evidence rather than a competing current total.

## Explicit Model Routing delivery

**14 December 2026 · later than the six-plugin baseline above · base `1f753ed` with uncommitted Model Routing changes · Node v26.5.0 · Desktop 0.3.0-rc.2.** This entry records Phase 6 of the independent Explicit Model Routing workstream. It preserves the historical counts above and keeps source, isolated-package, installed SDK and live Desktop evidence separate.

Source delivered in `dsh-model-routing/index.js`, `policy.js`, `intelligent-routing.js`, `routing-store.js`, `auxiliary.js`, `replay.js`, `feedback.js` and `client.js`; the behavior guide is [Model routing](operations.md#request-a-specific-child-model) and the new regression file is [explicit-model-routing.test.js](../../dsh-model-routing/test/explicit-model-routing.test.js). `strictModel` now works in V1, `v2-shadow` and `v2-active` for every task supported by each engine, accepting a canonical `{ provider, model }` object or a `provider/model` or alias string. Canonical string resolution precedes `modelAliases`; alias keys match case-insensitively with collapsed whitespace, and validation rejects duplicate normalized keys, route-ID collisions, malformed keys or targets and unknown or ambiguous (case-variant route) targets. The shared eligibility path keeps the strict target exact-or-null with `unknown-model`, `ambiguous-model-alias` and `no-eligible-route` refusals, respects `fallback: none` closure and never silently widens it. V1 now records `delegation-executed` from a linked child's `assistant/message` source and `delegations[].executed` covers all recommendations. `requestMode` persists `strict`, `alias` or `preferred`, distinguishes present `null` from legacy `Unknown`, and `routing.decided` still omits `appliedModel`. Independent review fixes added canonical-string `strict` persistence and the strict-target outside a `fallback: none` candidate-set regression.

| Command | Observed result |
| --- | --- |
| `node --test dsh-model-routing/test/*.test.js` | 216 passed, 0 failed, 0 skipped. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs sdk` | Passed; 1/1 profile compatibility test and installed owner/guest, schema, Context, Memory and Observability probes. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs all` | 548 passed, 0 failed, 0 skipped. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs docs` | Failed with 8 trailing-whitespace problems in `docs/plugins/architecture-consolidation-review-and-improvement-plan.md` lines 3–6 and `docs/plugins/project-aware-adaptive-memory-design.md` lines 3–6. Both files are untracked and outside this workstream. The Model Routing documents produced no reported problem. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs release` | Failed only at the Documentation check above. Repository tests passed 548; plan checks passed; the six isolated packages reported 498 passed and 1 intentional Observability lifecycle skip; desktop profile compatibility and the installed SDK checks passed. |

The selector remains advisory: the lead maps explicit owner wording to a `strictModel` or alias request, the host performs the actual child dispatch, and recommendation evidence is not execution evidence. Live Desktop confirmation of actual child dispatch, P2 optional objectives and cleanup of the two unrelated untracked documents remain open.

## Routing preferredModel soft preference

**15 December 2026 · after N5a · base `1f753ed` with existing local changes plus `preferredModel` · shell Node v26.5.0.** `select_subagent_model` now accepts an optional `preferredModel` soft preference using the same shapes as `strictModel` (canonical object, `provider/model` string or configured alias). Supplying both `strictModel` and `preferredModel` is a tool error. Malformed input throws `Invalid preferredModel`; an unknown or ambiguous target is an unresolved preference and ordinary selection proceeds rather than failing.

- V1 selects the resolved preference only when its endpoint is already eligible and otherwise runs the normal tier/Jev decision; the reason is `preferred-model`.
- V2 applies the resolved preference as a soft score input (preference 100) and never as a hard pin or a strict-model exclusion; configured task/edit pins keep precedence.
- Persistence records `requestMode: "preferred"`, `requestedModel` (resolved pair or `null`), plus `preferredModelStatus` (`applied`/`fallback`/`unresolved`) and `preferredModelError` when unresolved. Replay inputs carry the preference so a decision reproduces offline; older records stay readable.
- The client shows a resolved preferred target and a `preferred-not-selected` status without treating a legitimate fallback as a model mismatch.

Model execution evidence: work ID `routing-preferred-model` (recommendation `b9869a3a-dae3-4adb-858f-59a659d0f4d7`) was requested with `strictModel` `{provider: deepseek-official, model: deepseek-flash}`; a read-only Routing-store query confirmed the selector returned the same pair, `delegation-executed` source was `deepseek-official/deepseek-flash` and the final `delegation-turn` was `completed`.

Lead independent review reran the checks: `node --test dsh-model-routing/test/*.test.js` passed 228/228; `verify routing` passed 228/228; `verify ui` passed 120/120. No full release, isolated package matrix, installed SDK scope, live Desktop acceptance or live provider call was run for this iteration.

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

**Earlier 14 December 2026 milestone · c59befb with an earlier dirty-tree state · Node 26.15.0 · Desktop 0.3.0-rc.2.** The [Context tab](ui-design.md#context-conversation-tab) uses a dedicated read-only owner route. The existing Timeline summary remains independent. The counts below are preserved historical evidence for this milestone; use the [six-plugin verification baseline](#six-plugin-verification-baseline) for the later aggregate run.

- Source tests using `node --test dsh-context/test/context.test.js` passed 29 cases. The release helper passed 438 repository tests with no skips, including five Context client checks in the shared UI suite and the combined lifecycle case.
- Isolated Memory, Routing and Observability passed 389 cases with one combined lifecycle skip. A separate Context npm pack check loaded the exported server and registered its browser module in a synthetic loader.
- Installed SDK checks passed nine schema checks and twelve registrations in the standard helper. The separate RC2 profile test accepted all six bundles. Context SDK and persistence probes passed. The latter exercised the new route with synthetic web and session services and actual persisted sessions. Owner reads returned 200 and guest reads returned 403 before and after reopen. Recovery preserved 65/65 originals. Electron logged a macOS task_name_for_pid diagnostic but exited successfully.
- Live Desktop tab visibility, comparison with Timeline, 360 px width, 200% zoom, themes and keyboard focus remain unverified. The shared kit reserves Escape for the host on wide panels.

## Four follow-up changes

| Area | Checkout evidence | Remaining decision |
| --- | --- | --- |
| P0 tool failures | [Workflow warnings](operations.md#repeated-failure-warnings) link matching tool successes to repeated failures and distinguish open warnings from closed turns. | Verify delivery in Desktop. Explicit retry identity remains unavailable. |
| P1 Memory | [Conflict comparison](operations.md#review-expiry-and-conflicts) separates version conflicts from independent key owners and fetches unsampled records on demand. | Check owner denial, keyboard focus and narrow layouts in both languages. |
| P1 Routing | [Quality reports](operations.md#evaluate-feedback-quality) split attribution by task, reject revision changes and distinguish one-sided feedback. | Collect matched owner evidence. Leave live weights unchanged. |
| P1 Context | [Negative safety probe](native-compression-engine.md#active-safety-result) reproduced protected-result loss from active context and partial commits. | Remain in observation mode. Scoped writes and exclusive ownership are release gates. |

## Remediation after review

The [attribute checks](operations.md#independent-attribute-checks) cover stored and missing keys separately from semantic retrieval.

The [strict hybrid comparison](operations.md#strict-threshold-comparison) measures opt-in ranking and rejection of unsupported queries. Validate on new examples before changing defaults.

The retrieval and replay evaluation adds a fixed bilingual corpus and reproducible feedback weighting.

The Memory and Routing access review covers concurrent denial, delayed responses, repeat submissions and retry behavior in the conversation tabs.

The Traces interaction follow-up covers denial during pagination, delayed detail layout and keyboard focus. Synthetic client checks passed. Live Desktop acceptance remains open.

The P2 follow-up added owner-only conflict paging, runtime adoption counts, retention hints and warning recovery trends. P2-3 now reports [local replacement and read estimates](../../dsh-context/README.md#replacement-and-read-accounting). P2-5 adds [task-level review criteria](operations.md#review-readiness-by-task). Both need representative Desktop evidence.

The four-plugin review reproduced **2 P0 and 5 P1 findings** after the changes above. All seven have source changes and automated checks as of 14 December. Desktop acceptance remains open. The five implemented P2 items are tracked separately. Keep automatic writes disabled and Context in observation mode for routine use.

| Area | Addressed findings | Next verification |
| --- | --- | --- |
| Memory | M1 inherited pin authorization, M2 cross-kind reuse, M3 reversed intervals | Check the committed rows, effective pins and historical reads. |
| Context | C1 protected evidence, C2 stale recall allowance | Verify read-only fallback and same-model budget changes. |
| Observability | O1 obsolete warnings after a cause change | Replay two failure groups followed by one matching success. |
| Routing | R1 rework exclusion across revisions | Compare same and changed revisions with escalation enabled. |

## Next acceptance runs

These procedures belong to the earlier integration record. Use the [current roadmap](../roadmap.md#next-development-batch) for the scope, order, and exit criteria of ACC-CORE-01 and ACC-CONN-01.

| Order | Procedure | Pass condition |
| --- | --- | --- |
| 1 | Open a disposable Desktop profile with one Context owner. Exercise a read and a missing file. Compare built-in trace IDs, Timeline and Overview in the same window. | Two ended calls and one error. Verify missing ends separately. No raw result appears in plugin responses. |
| 2 | Switch models during a pending estimate, refresh Timeline, then reopen Desktop. Repeat with Context removed and with a guest account. | No previous-model snapshot, no blocked history for the owner, guest denied. Validate narrow English and Chinese layouts. Check 65 references after restart in an isolated prune fixture. |
| 3 | Use the 17,000-token handoff example against a local 16,000-token route, then an authorized 32,000-token route with equal capabilities. | Small route excluded. The larger route reports 15,000 tokens remaining if selected. Confirm actual child identity separately. |
| 4 | Collect new paired health decisions with owner verdicts. Run the [offline comparison](operations.md#compare-endpoint-health-offline). Test Memory approval in Desktop. Check [exact fact lookup](operations.md#look-up-a-known-fact) in larger projects with unknown and ambiguous keys. Verify that the agent checks recorded attributes before answering. | Report pair count, changed winners, confirmed outcomes and unjudged reasons. Keep defaults unchanged until enough matched evidence exists. |
| 5 | In isolated accounts, test Airtable's configured host namespace and its removed entry. Test Model Provider's native credential selection, anonymous public catalog behavior, response redaction and synthetic authenticated reads. Test any separately configured OpenRouter MCP server separately for its own namespace and OAuth ownership. | One active owner per configured namespace. Native tools register without an `mcp__openrouter__*` namespace or OAuth account; only a separately configured OpenRouter MCP server can own that namespace and OAuth. Public catalog requests send no credential and response redaction holds. |

## Reproduce and interpret the baseline

The [incident sample](operations.md#tool-and-model-reliability) had 37 tool failures among 2,828 ended calls, one missing end and 11 failed model attempts across nine steps. These are historical observations. No post-upgrade production reduction has been measured.

1. Use a fixed synthetic workload with one successful read, one missing file, a repeated call, two children sharing step numbers, a retried model request and an interrupted stream. Run with the same model, permissions, input and concurrency in each comparison.
2. Compare the same profile, session versions and time interval. Overview filters by the last span timestamp. The historical report used first timestamp. Include boundary-crossing spans separately when reconciling results.
3. Count one model attempt per durable assistant event. Count a recovered step only when a greater assistant sequence completed after its final failure in the selected window and filter. Group by session, version, turn and step. Notifications do not increase attempts. Missing links are reported separately. Recovery does not prove final task acceptance.
4. Count tool errors among results with an end. Surface missing ends separately. A model filter hides tool counts because model ownership can be ambiguous. Denials and cancellations retain their original failure status with separate reason labels when the host provides a code.
5. Compare task acceptance, total input tokens, tool failures, wall time and recovery coverage. Use the historical 1.31% tool error rate only as context. The proposed targets of under 0.8% tool errors and 15–30% fewer input tokens require matched evidence and no task-quality regression.

## Follow-up evidence

- The installed RC1 Session Store and projection services processed a synthetic successful read and a failed read. The plugin Overview showed two ended calls and one error. Timeline had two tool rows. Plugin Trace had one completed and one failed tool span. The result canary was absent from all three responses. This does not exercise the built-in Desktop trace UI.
- Regression tests cover a 16,000-token local candidate with and without a 17,000-token child budget, a larger authorized route, delayed estimates, disposal, missing Context, guest denial and partial previews.
- A read-only review of 56 existing shadow decisions found zero eligible pairs. None had the saved inputs needed for both rankings. Synthetic tests demonstrate a changed winner, rejection of another child’s completion and correct attribution after a revised verdict. The [health replay report](operations.md#compare-endpoint-health-offline) breaks down unjudged pairs by reason. Production benefit is unmeasured.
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

The [shadow preflight](native-compression-engine.md#implemented-shadow-preflight) checks up to 4,096 events and protects the open turn and two recent completed turns. Shadow evaluates at most the latest 256 visible nodes, protects the latest four, ignores foreign, failed, mixed-media and already replaced results, and limits inspected text to 500,000 UTF-16 units and output to 32 candidates. It compares the same native meter before and after a proposed text replacement. Estimated savings exclude subsequent model serialization. The planner never submits a compression call.

The legacy prune option now gives a shadow preview and retains authorized recovery. The host can independently change visible history. Recovery requires an owned original, adjacent prune record, matching call ID and visible replacement. Reads expose original text to the agent. Keep private content out of remote runs.

Memory defaults to autoSave false, autoRecall true and adaptiveRecall false. Opt in to adaptiveRecall only for a controlled test. A high pressure hint reduces automatic search output from 4,096 to 2,400 JSON code points. At critical pressure, automatic search returns an omitted result before embedding. Explicit searches and pinned rules retain their own budgets. The optional signal never grants write permission. A second limit caps rendered results at 2,048 tokens, 5% of the input budget or remaining room below 90% utilization, whichever is smallest. Metered automatic searches share this limit within each admitted step. The first result to claim capacity reduces what remains. This limits returned memory text and does not prevent simultaneous embedding requests.

The owner inventory separates archived and expired rows. Restore rejects an independent same-scope key owner even during rollback. The [storage tests](../../dsh-memory/test-memory-policy.mjs) exercise expiry, reopen, cross-project denial and explicit resolution without changing the live database.

### Connectors

The MCP manager can retain removed instances. Only a matching name with configured true counts as occupied. A host-owned Airtable namespace keeps its own credentials and projection. The Model Provider bundle (`model-provider`) registers native read-only OpenRouter, DeepSeek and Kimi tools only and owns no `mcp__openrouter__*` namespace or OAuth account. Native REST tools remain controlled by the existing `tools` option, resolve credentials on invocation, send no credential for public OpenRouter catalog reads, redact secret fields from projections and are exercised with synthetic authenticated reads. A separately configured OpenRouter MCP server may independently own that namespace and OAuth account and must be tested separately. Avoid configuring a second owner for the same namespace.

## Verification and rollback

Run from the repository root with Node 26 and the macOS Desktop application installed.

```sh
DSH_EXPECTED_VERSION=0.3.0-rc.2 node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs release
node dsh-memory/eval/eval-bilingual.mjs
```

The [current helper](../development.md#choose-the-checks) includes all six source suites and the additional Electron probes. Earlier runs used narrower scopes.

The historical 13 December rerun used Node 26.15.0 and Desktop SDK 0.3.0-rc.1. The two source commands passed 482 tests with zero failures or skips. Isolated tests repeat source cases and are counted separately; do not add them to the repository total. Later dated entries in the review run log cover different checkout states and overlapping scopes. Electron logged a macOS task_name_for_pid diagnostic during the probes. The processes exited successfully.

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

Omit the optional handoff breakdown to resume total-only budgeting. Follow [read-only rollback](native-compression-engine.md#rollback-and-verification) with allowRecovery enabled if original reads are still needed. Roll back a trial by setting Context to observe, suggestSave and adaptiveRecall to false and Routing to v1 if shadow comparisons are unwanted. Disable optional bundles in the disposable profile. Removing a plugin cannot reverse durable native pruning. Use a disposable session for every destructive comparison. No database migration is required.

## Progress alignment and N0 repository probes

**15 December 2026 · base 1f753ed with existing local changes and this iteration · Desktop 0.3.0-rc.2 · Electron Node v24.22.3.** See the work-ID mapping. Existing strict selection, failure recovery, basic checkpoints and read-only UI are reused; proposed expansions remain separately open.

The explicit [SDK negative control](../../dsh-context/test/native-engine-sdk.mjs) ran seven cases on temporary zstd JSONL sessions using exported BasicCompactionEngine with auto disabled and deterministic summaries. Veto, oversize, pre-start and cooperative during-summary cancellation left zero replacements. Control and post-write cancellation produced one scoped replacement. The return microtask aborted at `[2,7,12]`, but replacement still persisted as `[18,7,12]`: the stock defect is reproduced. Every case preserved original events and the protected tail across same-process close/reopen and a fresh Electron subprocess for each case. The standalone data handle was the sole persistence owner. No model endpoint was called. See the [machine-readable SDK report](../evidence/native-n0-2026-12-15.json).

The [paired workload](../../dsh-context/eval/long-session.mjs) seeded identical 65-turn tool transcripts. Observe preview appended zero events, selected 32 candidates and excluded protected results. Stock whole-surface pruning changed all three protected results (one failure and two recent results). The meter is an explicit UTF-16 character proxy. Provider cost, next-input delivery and expansion remain unknown. See the [workload report](../evidence/native-workload-2026-12-15.json).

N0 is **partial**, not complete: actual preset/agent/command resolution, duplicate/missing owner admission, actual store-owned persistence and interrupted replay remain pending. Candidate-only commit boundaries remain blocked. N3 is not activated. Electron printed a macOS task_name_for_pid diagnostic; both commands exited successfully.


Verification for this iteration (15 December, Node v26.15.0): `verify all` passed 548 source cases with zero failures/skips; helper self-tests passed 16/16. `verify plan` passed after reconciliation. The two explicit N0 commands passed their stock-characterization assertions, including seven independent-process summary reopens. Isolated packages and the full installed SDK scope were not rerun; existing historical evidence is retained. Live Desktop acceptance, actual adapter delivery and E01 preset ownership remain unverified. Existing unrelated working changes were preserved; no production bundle, profile or write default was changed.

## Reduced-preset ownership probe

**15 December 2026 · later than the progress-alignment run above · base `1f753ed` with existing local changes plus `native-ownership-sdk.mjs` · shell Node v26.15.0 · installed Desktop 0.3.0-rc.2 / Electron Node v24.22.3.** The [new probe](../../dsh-context/test/native-ownership-sdk.mjs), [fixture](../../dsh-context/test/fixtures/native-ownership.json) and [JSON report](../evidence/native-ownership-2026-12-15.json) characterize an explicitly reduced disposable preset using installed public SDK classes. The report includes fixture and installed engine digests. No running Desktop profile was loaded or changed.

| Case | Observed result | Boundary |
| --- | --- | --- |
| Single engine | Real Agent, `/compact` and one automatic pressure hook resolved the same fixture-marked owner. One synthetic adapter call completed one turn. Compaction and pruner stayed isolated; zero summary writes. | The probe subclasses the stock engine for instrumentation and refuses summarization; it does not establish full-standard-preset equivalence. |
| Missing engine | Command waited for compaction; registry marked the preset broken and Agent setup rejected. No engine dispatch. | Not a production candidate admission implementation. |
| Duplicate declaration | Second same-group engine failed service registration; registry marked the preset broken and Agent setup rejected. No engine dispatch. | Separate isolated groups and duplicate SDK module instances remain unverified. |

Verification: `verify context` passed 29/29 source cases with zero skips. The ownership command passed three composition cases and its completed-turn/dispatch assertions. The previous transaction and long-session probes are retained separately and were not rerun in this ownership-only iteration. `verify plan` checks the updated document links, structured plan and whitespace. No isolated package run, full SDK matrix, real provider or live Desktop acceptance is claimed. Electron emitted the known task_name_for_pid diagnostic and exited successfully. Independent model review was not executed.

Current N0 baseline: scoped replacement, cancellation negative control, independent-process summary reopen, paired tool-output workload and reduced-preset ownership have repository probes. Remaining E01 scope is full-standard-preset and duplicate-realm/module ownership plus optional image-offload/recovery hooks. Store-owned compaction flush, interrupted replay, next-adapter delivery and candidate-only commit boundaries remain open. N3 stays blocked; observer defaults and all production bundles are unchanged.

## Cross-realm ownership follow-up

**15 December 2026 · later than the reduced-preset run above · base `1f753ed` with existing changes plus fixture v2 and probe-only admission tests · shell Node v26.15.0 · Desktop 0.3.0-rc.2 / Electron Node v24.22.3.** The updated [ownership probe](../../dsh-context/test/native-ownership-sdk.mjs) adds two separately isolated engine groups. Both engines activate, the registry reports no broken preset and the real Agent factory successfully composes the Agent. Public composition inspection returns two active engine rows, while `serviceFor` returns only one instance. This demonstrates an ownership ambiguity; a successful resolver lookup is not an exclusivity guarantee.

The [fixture-only preflight](../../dsh-context/test/fixtures/native-admission.mjs) rejects this case with `multiple-owners` using both active module rows and constructed instance counts. The Agent is inspected without starting a turn or invoking a command; zero compression method calls and zero compaction events are asserted. Missing, malformed and broken ownership evidence also refuses admission in portable tests. No production guard, candidate writer or generic module-identity scanner is introduced. See the [new report](../evidence/native-ownership-realms-2026-12-15.json); the earlier three-case report is preserved as historical evidence.

| Verification layer | Result |
| --- | --- |
| Context source | `verify context`: 32 passed, zero failures/skips, including three new admission tests |
| Explicit installed ownership probe | Four composition cases characterized; one synthetic adapter turn only in the single-owner control; cross-realm case composed for inspection but never dispatched |
| Isolated Context package | `node scripts/release-matrix.mjs context`: 31 passed, zero failures/skips; the V2 sibling envelope case is excluded in isolation and passed in source; package has seven runtime files and no test helpers |
| Documentation | `verify plan` checks links, work-package artifacts and whitespace |
| Not rerun / unverified | Other five source suites, full SDK matrix, transaction negative control, independent model review and live Desktop acceptance |

Current N0 baseline now includes cross-realm ambiguity characterization and a probe-only refusal regression. Remaining: full-standard-preset composition, independent SDK module copies, optional image-offload and summary-error recovery ownership, store-owned flush, interrupted replay and next-adapter delivery. N3 remains blocked on the supported in-transaction guard, authorization and live gates. No production configuration or runtime module was changed. The explicit probe emitted the known task_name_for_pid diagnostic and exited successfully.

## Independent engine-module copy follow-up

**15 December 2026 · later than the cross-realm run above · base `1f753ed` with existing changes plus ownership fixture v3 · shell Node v26.15.0 · installed Desktop 0.3.0-rc.2 / Electron Node v24.22.3.** The [ownership probe](../../dsh-context/test/native-ownership-sdk.mjs) now copies the installed public bundled engine entry and package metadata into a temporary package. SHA-256 bytes match and the imported engine constructor differs from the installed constructor. Host peers remain shared. An entry-scoped Node resolve hook supplies those public dependencies only during the copy's import, and deregisters before preset mounting. No SDK source or production files are modified; the temporary package is removed on exit.

| New case | Observed result |
| --- | --- |
| Copied-only control | One copied owner, one `/compact` invocation, one automatic pressure hook, one completed synthetic adapter turn and zero compaction events |
| Installed plus copied module in one realm | Second service registration fails; preset is broken and Agent setup rejects before dispatch |
| Installed plus copied module across realms | Both constructors activate and a real Agent composes; inspection reports both distinct module names while the resolver returns one. Probe preflight rejects with `multiple-owners`; no compression method or turn is dispatched |

The [seven-case JSON report](../evidence/native-ownership-modules-2026-12-15.json) records fixture and engine digests, distinct-constructor and shared-peer evidence. Existing installed-only, missing, same-group and cross-realm cases remain covered. Two synthetic turns are completed in total, one per single-owner control; zero remote provider calls and zero compaction events are asserted. This is engine-entry duplication coverage, not a fully duplicated SDK dependency graph or a production ownership implementation.

Verification: `verify context` passed 33/33 source cases with zero failures/skips, including four probe-admission tests. `node scripts/release-matrix.mjs context` passed 32 isolated cases with zero failures/skips; the sibling V2 envelope case is excluded there and passes in source, and the package still contains seven runtime files with no test helpers. `verify plan` checks the synchronized documentation. Other plugin suites, full SDK/release checks, transaction probes, independent model review and live Desktop were not rerun. The explicit probe emitted the known task_name_for_pid diagnostic and exited successfully.

Current N0 baseline adds byte-identical independent engine-module copies with shared host peers and a copied-only dispatch control. Next scope is full-standard-preset composition and optional image-offload/recovery ownership, followed by store-owned compaction flush and interrupted reopen. Fully copied peer graphs and actual next-provider delivery remain unverified. N3 stays blocked; no production writer or activation was added.

## Full-standard-preset ownership

**15 December 2026 · later than the engine-module copy run above · base `1f753ed` with existing changes plus full-standard ownership probe · shell Node v26.5.0 · installed Desktop 0.3.0-rc.2 / Electron Node v24.22.3.** The [ownership probe](../../dsh-context/test/native-ownership-sdk.mjs) now loads the installed `@deepseek-ai/dsh-sdk-preset/presets/standard.patch.yml`, hashes its raw bytes, resolves its `!!js` nodes deterministically and mounts the full standard preset with real compaction, command and pruner rows plus benign no-op descriptors for the remaining rows. See the [report](../evidence/native-ownership-standard-2026-12-15.json).

| Case | Observed result |
| --- | --- |
| `full-standard` | One admitted owner resolves for Agent, `/compact` and one automatic pressure hook; 27 enabled standard rows compose with zero leaks; zero `compaction/*` writes; one completed synthetic turn; one real `ToolResultPruner` with 8192/4096/1024 config. |
| `full-standard-missing` | Removing the compaction engine reports the preset broken (`waiting for compaction`) and Agent setup rejects before dispatch. |
| `full-standard-duplicate` | A second same-group engine reports the preset broken (`service "compaction" has been registered`) and Agent setup rejects before dispatch. |

Optional image-offload and summary-error recovery ownership are recorded `not-exercised`: RC2 exposes no public image-offload service (the package is listener-only) and no public summary-error recovery service, and the standard preset declares no such rows. These findings are limits, not fabricated coverage. Production admission remains not implemented and live Desktop remains unverified.

Verification: `verify context` passed 38/38 source cases; `node --test dsh-context/test/native-admission.test.js` passed 4/4; the explicit ownership command passed its ten cases and exited 0. No provider call, isolated-package, SDK/Desktop acceptance or live Desktop run was performed. Independent model review was not executed.

## Active-store persistence and replay

**15 December 2026 · later than the full-standard ownership run above · base `1f753ed` with existing changes plus `native-persistence-sdk.mjs` · shell Node v26.5.0 · installed Desktop 0.3.0-rc.2 / Electron Node v24.22.3.** The new [probe](../../dsh-context/test/native-persistence-sdk.mjs) mounts jsonl persistence, `ctx.sessionData`, `ctx.sessions` SessionStore, Projections and Meter, creates a real Agent and asserts `ctx.sessions.get(id) === agent.session`. Durability uses `ctx.sessions.flush`, never a direct data handle. See the [report](../evidence/native-persistence-2026-12-15.json).

| Case | Classification |
| --- | --- |
| Manual store flush | `Durable`; same-process and fresh-process reopen both show `[18,7,12]` with the matching replacement digest and unchanged originals/tail. |
| Automatic no explicit flush | `Durable` only from reopened evidence after orderly context disposal; recorded `explicitStoreFlush: false`. |
| Interrupted before flush | `Absent`; both reopen paths show `[2,7,12]` and no compaction or replacement events. |
| Interrupted after store flush | `Durable`; both reopen paths show `[18,7,12]`. |
| Flush-fault | `not-exercised`: RC2 exposes no public fault seam and reproducing it would require monkey-patching private internals. Post-commit cancellation is not treated as clean rollback. |

The [portable classifier test](../../dsh-context/test/native-persistence-classify.test.js) covers Durable, Absent and Uncertain. `node --test` passed 3/3 and the explicit probe exited 0. This does not verify a supported public pre-commit guard, so N3 stays blocked; no candidate writer is authorized.

## Supported UI review and delivery

**15 December 2026 · later than the engine-module copy run above · base `1f753ed` with the existing dirty tree plus four client files, canonical kit and UI regression changes · Node v26.15.0.** The UI-specific request superseded the immediate N0 probe queue for this bounded iteration. Reviewed the canonical UI and Context guides, unified UI proposal, Observability view mapping and current clients. No tool schemas, routes, production profiles, write controls or provider calls changed.

Delivered: Routing highlights actual endpoint mismatch against recommendation/dispatch and exact strict/alias requests, displays selection intent, keeps known execution failures red, and does not treat response-only evidence as verified model agreement. Local loaded-decision AND-word search and five evidence filters preserve scope, show matching/loaded counts, retain Clear filters at zero results and close incompatible details without new HTTP calls. English and Chinese labels are synchronized. Model matching is separate from task acceptance.

Memory, Routing and Observability Traces now supply the real host panel reference to the existing responsive drawer; Context already did. The canonical kit and all four embedded copies retain every metric (including Memory's fourth expiry card), wrap section headings and evidence rows, and preserve existing IME, focus, denial and stale-response controls. Shared-copy parity now covers all four clients. Backend-dependent proposal views remain gated rather than represented by invented data.

| Verification layer | Actual result |
| --- | --- |
| UI scope | `verify ui`: 117 passed, zero failures/skips |
| Integrated source | `verify all`: 560 passed, zero failures/skips; includes cross-plugin lifecycle and Context sibling-envelope case |
| Isolated packages | Memory 78; Routing 219; Context 32; Observability 125 passed plus one intentional combined-lifecycle skip. Context sibling-envelope case excluded in isolation. Package checks passed and contain no development fixtures. Counts overlap source and are not additive. |
| Docs | `verify plan` plus working-tree whitespace check |
| Not claimed | Installed SDK rerun, release scope, live Desktop loading, actual browser rendering at 360 px/200% zoom, physical IME, screen reader and independent model review |

New regressions cover mismatch versus preference fallback, unverified/orphan responses, separate failure outcomes, bilingual controls, filter reset/no-extra-read behavior (including a refresh to zero loaded records), denial clearing, all-four kit parity and retention of the fourth metric. Initial local checks exposed two obsolete assertions (old mismatch status and exact drawer-prop pattern); these were updated to require the new behavior. The final runs above have no failures. Remaining host acceptance follows the existing Desktop procedure in a disposable profile. This source delivery does not certify that a running Desktop process loaded the checkout.

## Memory continuity read contract

**15 December 2026 · after the supported UI delivery · base `1f753ed` with existing changes plus the Memory checkpoint HTTP projection, route regression and SDK smoke coverage · Node v26.15.0.** The owner frontend can read up to 20 recent active checkpoints and fetch one workflow's detail for the current lead session's project. The route rechecks host session identity, version and working directory after asynchronous project resolution. List responses expose bounded counts. Detail responses expose validated checkpoint labels and the next action hint. Both use the existing checkpoint table through a read-only SQLite connection without loading the vector extension. See the [contract](operations.md#read-project-continuity-in-desktop).

The existing checkpoint identity groups Git worktrees by common Git directory. The frontend should present the records as project history requiring revalidation. Worktree and source provenance, resume actions and the Continuity view remain open.

| Verification layer | Actual result |
| --- | --- |
| Memory source | 79 passed, zero failures or skips. The new route regression covers owner denial, project isolation, a changed session version, bounded lists, deleted records, distinct list and detail data, and the absence of implicit table creation. |
| Integrated source | 561 passed, zero failures or skips. |
| Isolated Memory package | 79 passed, zero failures or skips. Pack metadata validated. |
| Installed Desktop SDK | RC2 compatibility and smoke passed. Ten output schemas and 14 routes registered. The checkpoint route returned owner 200 and guest 403. |
| Documentation | `verify plan` and working-tree whitespace check. |
| Live Desktop | Continuity frontend integration and live profile acceptance pending. |

## Context input composition

**15 December 2026 · after the Memory Continuity backend delivery · base `1f753ed` plus current local changes · Node v26.15.0.** The Context owner status route optionally returns reconciled whole-message categories from the host measurement already used for pressure. Pending messages and unattributed pressure are separate. The projection classifies up to 256 ordered surface nodes and reports earlier prices as unscanned. Incompatible measurements retain the headline estimate. The Budget drawer renders the aggregates and their coverage in English and Chinese with no extra request. See the [response contract](ui-design.md#input-composition) and [current roadmap](../roadmap.md#next-development-batch).

| Verification layer | Observed result |
| --- | --- |
| Source | Context 35, UI 118 and integrated 564 passed. These are overlapping scopes. No failures or skips. |
| Isolated Context | 34 passed and package manifest checked. The repository-only sibling case was excluded in isolation. |
| Installed RC2 SDK | Compatibility and smoke passed, including the Context owner/guest and persisted-session probes. |
| Docs | Structural plan and whitespace passed. The final documentation sweep found two existing README references to the OpenRouter README, which was removed by separate working-tree changes during this iteration. |
| Remaining | Live Desktop verification, Memory Continuity frontend wiring, and Context estimate history. |

The browser receives aggregate counts and the baseline kind. Existing authorization, provider behavior and compression safety gates are unchanged.

## Model Provider API support

**15 December 2026 · after Context input composition · base `1f753ed` with local source changes.** The [Model Provider bundle](../../dsh-model-provider/README.md) provides read-only DeepSeek model catalog and balance tools plus Kimi Admin organization, balance, daily charges and usage reads. The package keeps the existing OpenRouter ID and MCP namespace. OpenRouter REST now uses the documented model and endpoint paths, provider query, management key for credits, and USD per million token output. Provider keys are isolated, no redirects are followed, and upstream error text is excluded from tool errors.

The RC2 release command passed 569 source checks, the plan checks, all six isolated packages and installed SDK checks. The Model Provider package passed all 21 tests, and the SDK registered 21 output schemas across checked bundles. The existing isolated Context exclusion and Observability lifecycle skip remain as documented. Native financial and account requests were covered by synthetic fixtures. The public OpenRouter catalog responded through external retrieval. Direct workstation requests returned DNS errors, leaving authenticated provider access and Desktop OAuth unverified.

## Model Provider legacy metadata path

**15 December 2026 · after Model Provider API support.** The workspace previously kept a legacy relative link from the former OpenRouter package path to `dsh-model-provider`. That link was removed, and the package now uses `@local/dsh-model-provider` as its only identity. The compatibility test checks only the current source link from a disposable resolution base, including the Chinese locale file. The SDK compatibility test and 21 Model Provider source tests passed.

## OpenRouter native credential queries

**15 December 2026 · after the Model Provider legacy metadata fix.** The bundle now registers native tools only. OpenRouter account credits and workspace key inventory use `OPENROUTER_MANAGEMENT_KEY`. The current-key check defaults to that credential and accepts an explicit inference option. Public catalog, detail and endpoint reads send no credential. The key-list response projects usage, limits and status, excluding upstream hashes and secret fields. See the [tool and credential matrix](../../dsh-model-provider/README.md).

The RC2 release scope passed 566 integrated source tests, all isolated package checks and the installed SDK checks with 22 registered output schemas. Eighteen Model Provider tests cover native registration, credential selection, anonymous catalog requests and key-list redaction. Public catalog, detail and endpoint data were retrieved without authentication. Authenticated checks used synthetic keys. The running Desktop profile and stored third-party grants were not modified.

## Model Provider identifier convergence

**15 December 2026 · after OpenRouter native credential queries · base `1f753ed` with local source changes.** The Model Provider Cordis plugin `name` export and bundle patch entry `id` now use `model-provider`, and the package ID is `@local/dsh-model-provider`; the legacy OpenRouter package path and symlink are removed. The README and DETAIL now state explicitly that the bundle does not provide the `mcp__openrouter__*` MCP tool namespace; those tools come only from a separately configured OpenRouter MCP server. The Model Provider source suite and the `model-provider` verification scope passed.

## Documentation consistency remediation

**15 December 2026 · after Model Provider identifier convergence · base `1f753ed` with existing local changes plus documentation-only edits · Node v26.5.0.** Seven documentation findings were remediated across the architecture and adaptive-Memory proposals, current Model Provider guidance, Observability telemetry rules, the N0 roadmap, shared UI status and the two synthetic HTML prototypes. The proposals now retain the DSH session event log as the authoritative transcript, keep Committed, Durable and Delivered distinct, and preserve N0 as partial with no writer authorized. Dated historical entries above were preserved.

Model execution evidence is separate from the routing recommendation. The owner requested `strictModel` `{provider: deepseek-official, model: deepseek-flash}` for work ID `docs-review-remediation-20261215`. Selector recommendation `cd967e66-994c-4687-8150-d680d46c887d` returned the same pair and `requestMode: strict`. A read-only query of the Routing store found the linked delegation start, repeated `delegation-executed` records whose assistant-message source was `deepseek-official/deepseek-flash`, and a final `delegation-turn` with `outcome: completed`. The exact returned description prefix was used for the child. No alternate model was substituted.

Lead integration review was independent of the Flash implementation. It corrected per-view denial recovery so a task, trace or episode selection cannot unlock details in another view, and aligned the remaining lifecycle and historical-verification wording. Final lead-run checks passed: `verify docs`, `verify plan`, all 16 helper self-tests, `git diff --check -- docs`, syntax compilation of both HTML inline scripts, and VM state assertions for denial clearing, independent explicit selection and initial ready behavior. The first evidence query and two VM harness attempts were corrected for SQL JSON-path quoting, a constant reassignment and cross-realm object comparison respectively; the final checks above all passed.

This was a documentation-only change. No full source suite, isolated package matrix, installed SDK scope, native compression probe, live browser or Desktop acceptance was run for this iteration. The edited prototypes have no current browser acceptance evidence; their earlier ad hoc Chrome observations remain historical and non-reproducible. No production profile, credential, routing assignment, plugin source outside `docs/` or write default was changed.

## N1/N2 read-only planning, search and recovery

**15 December 2026 · after the documentation consistency remediation · base `1f753ed` with existing local changes plus N1/N2 source · shell Node v26.5.0.** Two read-only Context work packages landed with disjoint file ownership.

- **N1 scoped planning** adds [engine/snapshot.js](../../dsh-context/engine/snapshot.js) (ordered-surface snapshot, balanced group boundaries, protection reasons, digests) and [engine/plan.js](../../dsh-context/engine/plan.js) (pressure/reserve evaluation, one immutable single-use plan bound to lineage/route/turn/step/policy/authority/surface, and pure `validatePlan`/`claimPlan`). No writes or model calls. [engine-plan.test.js](../../dsh-context/test/engine-plan.test.js) covers E04–E06 (12 cases).
- **N2 search and recovery** adds [engine/catalog.js](../../dsh-context/engine/catalog.js) (resumable full-log lineage catalog with bounds/cancellation/scope) and [engine/search.js](../../dsh-context/engine/search.js) (bounded local keyword search, opaque scoped cursors/bookmarks). `index.js` now registers `context_search` and extends `context_read` when `allowRecovery` is enabled; existing `context_status`/`context_read` contracts are preserved. [engine-search.test.js](../../dsh-context/test/engine-search.test.js) covers E07–E08 (11 cases), including >4,096 events, nested prune/summary lineage, 65 byte-for-byte originals across a simulated restart, CJK/emoji pages, cancellation/resume, scope/fork/child denial, redaction, deletion and stale/tampered cursor rejection. Search never calls `fetch` or a provider.

`dsh-context/package.json` now ships `engine/` in the packed plugin so the new modules resolve after install.

Model execution evidence: both work packages were requested with `strictModel` `{provider: deepseek-official, model: deepseek-flash}` under work IDs `n1-scoped-planning` (recommendation `8f480306-8999-4be3-8c14-02000d050906`) and `n2-search-recovery` (recommendation `6552bb29-4a8c-4510-aa6a-cb2e26475ff2`). Read-only Routing-store queries confirmed the selector returned the same pair, `delegation-executed` assistant-message source was `deepseek-official/deepseek-flash`, and the final `delegation-turn` was `completed` for both.

Lead independent review reran the affected tests and structural checks. `node --test dsh-context/test/*.test.js` passed 61/61 (including N1/N2 and the fixture admission/persistence classifier cases); `verify context` passed 61/61; `verify docs` and `verify plan` passed. No full release, isolated package matrix, installed SDK scope, live Desktop acceptance or provider call was run for this iteration. N3 remains blocked and no candidate writer is authorized.

## N5a read-only reporting

**15 December 2026 · after N1/N2 · base `1f753ed` with existing local changes plus N5a source · shell Node v26.5.0.** Context now records a bounded, sanitized measurement history per session and renders it read-only without an extra request.

- [engine/history.js](../../dsh-context/engine/history.js) keeps at most 16 metadata-only records (`measuredAt`, `mode`, `action`, `band`, `pressure`, `tokens`, `budget`, `reserve`, `window`, `remaining`) and validates every projected entry. No candidates, sequences, composition, memory content, IDs or text are retained.
- `index.js` records one record per admitted step, resets history on scope/identity change and clears it on `agent/disposed`. The `context_status` tool output is unchanged and never exposes history.
- `status.js` projects `history` only when the current measurement validates to `available:true`, so invalidation, unavailable or scope-change responses do not leak earlier entries.
- `client.js` renders a bounded History card from the already-fetched response with no additional request; refresh reuses the single `/context-status/session` call. Transient failure keeps history under the stale banner; 401/403 clears it and requires a manual retry. English and Chinese labels are synchronized.

Model execution evidence: work ID `n5a-readonly-reporting` (recommendation `cd267469-470c-4e2a-99e3-192ee9df6df4`) was requested with `strictModel` `{provider: deepseek-official, model: deepseek-flash}`; a read-only Routing-store query confirmed the selector returned the same pair, `delegation-executed` source was `deepseek-official/deepseek-flash` and the final `delegation-turn` was `completed`.

Lead independent review reran the checks: `node --test dsh-context/test/context.test.js` passed 34/34; `scripts/ui/shared-ui-kit.test.js` passed 25/25; `verify context` passed 64/64; `verify ui` passed 119/119. No full release, isolated package matrix, installed SDK scope, live Desktop acceptance or provider call was run. N3 remains blocked and no candidate writer or action tool is authorized.

## Architecture and development-plan consolidation

**15 December 2026 · base `267fbe8` with documentation-only consolidation and unrelated concurrent Routing changes · shell Node v26.5.0 · installed DSH 0.3.0-rc.2.** The architecture, executable roadmap, development procedure, documentation index, historical proposals, and future-capability register were consolidated from targeted native and plugin evidence. The two previously untracked native-compression planning documents were preserved as short historical records.

### Decisions and evidence scope

- The six plugins remain independent. Native Host services own sessions, compaction, token measurement, tools, subagents, prompt injection, model adapters, and Client composition. No central runtime, second transcript, shared database, or forced Memory storage migration is proposed.
- The active roadmap contains eight supported work items with unique IDs, dependencies, exclusive file ownership, canonical model assignments, and measurable exits. N3–N5b custom writes moved to the non-executable future register because no public pre-commit guard or exact-plan authorization exists. Native query does not satisfy N4 inverse expansion.
- Mock transaction cores, adapter-only backends, simulated automatic policies, hierarchical restore prototypes, broad adaptive Memory, unified capture rewrites, online learning, and additional HTML/dashboard proposals were withdrawn rather than scheduled.
- The review used installed Runtime Inspect plus targeted RC2 source ranges. Host services were not inferred to be out-of-process SDK methods. No live profile, Desktop process, provider credential, plugin source, or production model configuration was changed by this consolidation.

### Source and documentation verification

| Check | Actual result |
| --- | --- |
| `node --test dsh-airtable/index.test.js` | 35 passed, 0 failed. Synthetic credentials and mocked hosts/fetch; no live Airtable call. |
| `node --test dsh-model-provider/index.test.js` | 19 passed, 0 failed. Synthetic credentials and mocked hosts/fetch; no live provider call. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs plan` | Passed: 31 documents, 482 links, 178 anchors, 16 JSON examples, 20 command references, four native work packages, and 18 acceptance IDs. No unverified references. |
| `node --test .dsh/skills/dsh-plugin-dev/scripts/*.test.mjs` | 16 passed, 0 failed, 0 skipped. |
| `git diff --check -- docs` | Passed with no whitespace errors. |
| Independent Pro acceptance review | ACCEPT with no P0/P1 findings. Two P2 findings corrected: native source prefixes in the capability ledger and dated provenance for the connector counts in this entry. |

No full source suite, release scope, isolated-package matrix, installed SDK scope, live Desktop acceptance, actual provider benchmark, or native candidate E01–E18 run was performed for this documentation-only iteration. Those layers are not claimed. CTX-QUERY-01 must still prove SQLite-backed sessionQuery equivalence per operation, and ACC-CORE-01/ACC-CONN-01 remain the live acceptance items.

### Delegation and budget evidence

Requested, selected, and actual endpoints matched for every row. Actual identity comes from `delegation-executed` assistant-message sources and terminal state from `delegation-turn`, read through a read-only Routing-store query.

| Work ID | Endpoint | Recommendation | Terminal outcome |
| --- | --- | --- | --- |
| `consolidation-host-session` | `deepseek-official/deepseek-v4-pro` | `60600edb-0b39-48d4-b9a6-0549038b99c4` | Completed |
| `consolidation-host-extensions` | `deepseek-official/deepseek-v4-pro` | `77a6b1e4-1594-4842-ad00-220f861e4ce3` | Completed |
| `consolidation-plugin-context` | `deepseek-official/deepseek-flash` | `c8835b5e-566d-4281-8e69-a787b31085bb` | Completed |
| `consolidation-plugin-memory` | `deepseek-official/deepseek-flash` | `993d0149-c8e3-4c45-8500-66ce77760909` | Completed |
| `consolidation-routing-observability` | `deepseek-official/deepseek-flash` | `c4191017-c72a-4cc1-8e2c-cb1c639e59c5` | Completed |
| `consolidation-connectors` | `deepseek-official/deepseek-flash` | `f59a8789-4d7c-4a11-a56c-c88c004a827f` | Completed |
| `consolidation-independent-review` | `deepseek-official/deepseek-v4-pro` | `46d43b5c-efbe-4918-891e-b14e028dba0f` | Completed |

The six Phase A delegations had a combined **58,000-token estimate** and the independent review had a **12,000-token estimate**. Phase B used no child delegation. Routing `total_tokens` had zero covered assistant messages for all seven work items, so provider-reported token usage is unknown; these budgets are not actual-usage claims. Discovery stopped when the architectural decisions had sufficient evidence, and no lower-priority review tasks were added.

Unrelated concurrent changes in `dsh-model-routing/cordis.patch.yml`, `dsh-model-routing/test/shipped-config.test.js`, and the Routing default-table section of `docs/plugins/operations.md` were preserved. They were not produced or verified by this consolidation.

## Strict auxiliary-call suppression and checkpoint discovery

**15 December 2026 · base `dd3ec44` with the existing instruction changes, concurrent roadmap/reliability-documentation updates, and this delivery · shell Node v26.5.0 · installed DSH 0.3.0-rc.2.** Two independent work packages landed with disjoint file ownership.

- **ROUTE-STRICT-01** removes the discarded Jev call for a resolved strict target: `pickRoute` derives `jev = useJev && !args.strictModel` so V1 and `v2-shadow` never dispatch a Jev decision that `enforceStrict` would discard. Active V2 already never issues Jev. The first implementation also skipped active semantic refinement, but independent review found that unsafe: an accepted refinement changes `profile.task`/`complexity`, which gates the strict target's tier and quality. The correction restores active refinement, so the decision-affecting call is retained while V1 and shadow still issue no remote semantic refinement. Local classification, eligibility, V2 comparison, and replay evidence are preserved.
- **MEM-DISCOVERY-01** adds a bounded `action: "list"` to `workflow_checkpoint`: lead-only and current-project, at most 20 deterministic rows (update time descending, then workflow name), each exposing only `workflow`, `revision`, `counts`, `next`, `updatedAt`, and `revalidate: true`. The input schema is object-rooted with `workflow` optional in the schema (enforced at runtime for read/save/delete), because a root `oneOf` without `type: "object"` is rejected by the provider's tool-call contract. The first delivery used that root `oneOf` and Kimi returned `tools.function.parameters.type is required and must be "object"`; restoring the object root with an optional `workflow` resolved the rejection without weakening the runtime checks. List requires no slug, respects `autoRecall` for automatic calls, returns before creating the checkpoint table, and never enables writes or embeddings. Deleted and foreign rows are omitted and child sessions are denied.

| Verification layer | Actual result |
| --- | --- |
| Routing source | `verify routing`: 234 passed, zero failures/skips. The focused pre-fix reproductions failed for the discarded Jev call and for the unsafe active semantic skip; the mid-tier reclassification regression fails against the old guard and passes the correction. |
| Memory source | `verify memory`: 83 passed, zero failures/skips. New list regressions cover bound/ordering, sanitized rows, no-table empty list, child denial, automatic recall, deleted/foreign omission, and the object-rooted schema with optional workflow. |
| Installed RC2 SDK | `verify sdk` passed profile compatibility, 22 output schemas, 14 routes, owner/guest probes, and synthetic save/search/update. A separate RC2 probe registered the checkpoint tool through `NativeToolRegistry` and confirmed the parameters root is `type: "object"` so the provider tool-call contract accepts it. |
| Documentation | `verify plan` passed (31 documents; links/anchors/examples/commands/acceptance IDs resolved). |
| Independent review | Initial combined Pro review returned CHANGES REQUIRED with one P1 (active semantic skip changed strict eligibility) and two P2 (test gap hiding it; unresolved strict still discards Jev). MEM-DISCOVERY-01 was accepted on the first pass. After the correction and a reclassification regression, the focused re-review returned ACCEPT with no P0/P1. |

Delegation evidence: requested, selected, and executed endpoints matched for every row; actual identity comes from `delegation-executed` assistant-message sources read through a read-only Routing-store query.

| Work ID | Endpoint | Recommendation | Terminal outcome |
| --- | --- | --- | --- |
| `route-strict-01` (implementation) | `deepseek-official/deepseek-v4-pro` | `e2fd2485-4206-467b-b7f8-c564e0732ee9` | Completed |
| `route-strict-01` (P1 correction) | `deepseek-official/deepseek-v4-pro` | `b4c0e60b-87a4-496a-92e6-044226854e66` | Completed |
| `mem-discovery-01` | `deepseek-official/deepseek-flash` | `9cf2814a-1fe3-440c-906b-2122f58eada7` | Completed |
| `route-mem-review-01` (initial) | `deepseek-official/deepseek-v4-pro` | `df4fd4bb-396c-4e2a-a0b7-95b9da79a085` | Completed |
| `route-mem-review-01` (re-review, reused child) | `deepseek-official/deepseek-v4-pro` | `b86f1aa8-dad3-4d76-85ff-42f9280dc07a` | Completed via `df4fd4bb…` child |

Combined selection estimate was 88,000 tokens (24,000 + 16,000 + 20,000 + 16,000 + 12,000). Provider-reported per-child `shadow` sums distinguish input, output, and cache-read tokens; reasoning is not reported separately. The re-review reused the existing review child, so its calls are recorded under the original `df4fd4bb…` recommendation and `b86f1aa8…` has no own call rows. No live Desktop acceptance, isolated-package matrix, or release scope was run. ACC-CORE-01 and ACC-CONN-01 remain the live acceptance items; the unresolved-strict Jev call remains an out-of-scope P2.

## CMP-00 current JavaScript and SQLite profiling

**16 December 2026 · base `baaab90531a2edb8235b9ef56d31873bb8ae693f` with the recorded dirty tree and this delivery · shell Node v26.5.0 · installed DSH 0.3.0-rc.2.** The [profiler](../../scripts/compute-profile.mjs), [focused tests](../../scripts/compute-profile.test.mjs) and [baseline report](../evidence/compute-cmp-00-2026-12-16.json) are development-only. They call the real Context `plan`, Memory `openStore().search`, Observability `openDatabase().query({view:"overview"})` and Routing `selectV2` implementations with synthetic temporary fixtures. No production plugin, registration, Host contract, live profile, provider configuration or default changed. No Rust, native addon, adapter, network call, embedding generation, context write or pruning was introduced.

### Baseline and measured results

The recorded run was `node scripts/compute-profile.mjs --scale baseline --output docs/evidence/compute-cmp-00-2026-12-16.json`, run ID `fe368922-d1ac-4b69-912a-8fe7341bc12f`, seed 1, five warmups and 150 measured iterations per group. Environment: Apple M4, 10 CPU cores, 24 GiB RAM, macOS arm64, Node v26.5.0. The report records `sourceDirty: true`; no clean-tree or committed-revision claim is made. Setup and correctness checks precede the measured loops.

| Workload and fixture | Wall P50 ms | Wall P95 ms | Wall P99 ms | Event-loop delay P99 ms | Operations/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Context candidate bound: 32 completed turns × 64 results, 4,161 events, 2,048 nodes; 32-candidate exit | 0.218 | 0.341 | 0.483 | 1.715 | 4,316.0 |
| Context character bound: six inspected candidates exceed 500,000 chars; five returned | 0.010 | 0.044 | 0.107 | 3.258 | 37,023.4 |
| Memory keyword: 2,000 records | 34.474 | 36.916 | 40.880 | 42.107 | 28.7 |
| Memory semantic: 2,000 records × 64 dimensions, fixed vector | 102.142 | 108.702 | 125.449 | 126.681 | 9.7 |
| Memory hybrid: both channels | 138.411 | 159.874 | 181.272 | 182.583 | 7.1 |
| Observability overview: 2,000 turns, 4,000 model calls and 2,000 tool calls | 13.821 | 15.248 | 20.127 | 20.316 | 71.0 |
| Routing `selectV2`: 128 candidates | 0.113 | 0.146 | 0.158 | 1.418 | 8,792.3 |

Values above are rounded from the JSON report. The report also contains per-group process user/system CPU, sampled and maximum RSS, filesystem counters, SQLite DB/WAL/SHM bytes, exact dataset shapes and correctness digests. Peak sampled RSS was 165,330,944 bytes; the corresponding final raw maximum RSS was 161,456 KiB. All measured `fsRead`/`fsWrite` deltas were zero in these warm runs, so no cold-cache or disk-throughput conclusion is available. Filesystem counters are operations, not bytes. CPU/process counters include timer yields and other process work; operation wall time and throughput exclude yields.

The Memory semantic/hybrid paths are the largest observed synchronous hotspots in this fixture. The measurements do not isolate sqlite-vec distance computation, SQLite scope/conflict filtering, FTS or JavaScript ranking, and do not prove quadratic complexity or a Rust benefit. Investigate query plans and optimized TypeScript/SQLite before computation migration. Synchronous event-loop delay tracks blocking operation time and is not the proposal's background-work P99 SLO. The Routing pool deliberately replicates one capability profile, so it measures scoring throughput rather than diverse capability-resolution branches. None of the proposed capacity targets is validated.

Correctness anchors include Context `{candidates:32, estimatedSavings:384000, partial:true}` and `{candidates:5, estimatedSavings:485000, partial:true}`, deterministic Memory channel winners, exact Observability turn/attempt/token totals, and a 128-row Routing ranking with the existing strict/eligibility behavior unchanged. A separate one-iteration, zero-warmup rerun reproduced every workload digest and correctness object and removed its temporary directory. Fixture databases and output reports contain no temporary absolute path or private payload.

### Verification and review

| Check | Actual result |
| --- | --- |
| `node --test scripts/compute-profile.test.mjs` | Lead: 12 passed, zero failed/skipped. Independent reviewer also ran 12/12 successfully. Covers argument/API bounds, statistics, digest determinism, all smoke workloads, scaled baseline shapes/caps and cleanup. |
| Default baseline | Exited 0 and wrote the linked report; 150 iterations per group. |
| Digest reproduction | All four workload digests and correctness objects matched; temporary directory removed. |
| `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs plan` | Passed: 32 documents, 550 links, 220 anchors, 16 JSON examples, 22 command references, zero unverified references; plan and whitespace checks passed. |
| Independent technical review | Fresh read-only DeepSeek V4 Pro returned **ACCEPT**, no P0/P1. Five P2 clarifications were resolved: this evidence entry, Node 26 RSS KiB units, a Context comment, replicated Routing-profile limits, and synchronous event-loop interpretation. |
| Not run / not established | Full six-plugin suite, release/package matrix, installed SDK and live Desktop were not rerun because no production plugin changed. No cold cache, proposal-scale workload, native loading, Rust contract, adapter, provider embedding or migration benchmark was run. |

The initial implementation incorrectly changed only iteration counts at baseline scale. Lead review rejected it; a correction materially scaled every dataset and split the incompatible Context cap cases before the recorded run. The final baseline remains dirty-tree evidence because automatic commits, snapshots, branches and stash-like cleanup were not authorized or performed.

### Delegation and actual usage

Requested, selected and assistant-message execution endpoints matched for every child. Terminal outcomes and actual identity were read through read-only Routing records. The reviewer was a fresh child isolated from both implementation children.

| Work ID | Recommendation | Requested = selected = executed | Terminal |
| --- | --- | --- | --- |
| `cmp-00-profile` | `07a0f3af-d6e7-43d3-8944-18a7d8c9bfeb` | `deepseek-official/deepseek-v4-pro` | Completed |
| `cmp-00-doc-reconcile` | `ba615f8d-5d6f-42b8-9f36-d97ae38607f4` | `deepseek-official/deepseek-flash` | Completed |
| `cmp-00-profile-correction` | `7cead88e-7919-4bb4-b6d2-d23b11dea666` | `deepseek-official/deepseek-v4-pro` | Completed |
| `cmp-00-independent-review` | `fe1161c2-9c62-40c6-be0f-9b653bab2b5a` | `deepseek-official/deepseek-v4-pro` | Completed |

Combined selection estimates were **70,000 tokens**, not actual usage. Provider-reported child `shadow` rows total **5,881,842 tokens**: 240,811 input, 169,159 output, 5,471,872 cache-read and zero cache-write tokens. These totals include cached tokens and every child assistant message; reasoning is not separately reported. Lead token usage is unavailable and is not included. Actual fresh-input usage alone exceeded the 120,000-token reassessment point, so this batch stopped after mandatory CMP-00 verification rather than starting CMP-01. CMP-01 is the next eligible package; its signed-Desktop native loading and lifecycle gates remain open.

## Memory query plan probe

**16 December 2026 · Node v26.15.0 · exploratory source check.** This follow-up supersedes the next-step recommendation in the CMP-00 entry. The [roadmap](../roadmap.md#compute-engine-delivery-order) now calls for CMP-00A before native compatibility work.

An in-memory [Memory store](../../dsh-memory/storage-sqlite.js) held 2,000 global records with 64 identical FP32 components of 0.5 per vector, no tags, and `alpha` on every third row starting at zero. The other rows used `bravo`. A global hybrid search used `alpha`, the same vector, limit 10 and minimum score zero. An inline Node probe captured the SQL prepared by the real search, inspected plans with NULL placeholders and timed the real bound searches. It added the [candidate partial expression index](compute-engine-proposal.md#controlled-comparison) only to that in-memory database.

| Variant | Correlated conflict lookup in both branches | Sixth fastest of ten timed calls after one warmup |
| --- | --- | ---: |
| Existing schema | `memories_lineage (project_key=?)` | 143.16 ms |
| Candidate index | `experiment (project_key=? AND <expr>=?)` | 1.64 ms |

Both returned IDs 1, 4, 7, 10, 13, 16, 19, 22, 25 and 28. The fixed order, single process, tied vectors and in-memory database limit interpretation. This observation supports testing the conflict lookup. It leaves full ranking and scope parity, disk and write costs, representative P95 and Rust benefit unverified. CMP-00A remains open.

## CMP-00A Memory search attribution

**16 December 2026 · source fixtures only · [measurement report](../evidence/compute-cmp-00a-2026-12-16.json).** The partial expression index removed most of the measured search cost. Save latency failed the proposed 10% regression limit. Keep the index experimental. Investigate save cost and WAL checkpoint variability before proposing a separately scoped migration. No residual CPU operation currently warrants CMP-01.

Reproduce with `node scripts/compute-profile.mjs --compare-memory --scale baseline` (stdout, or supply an unused `--output` path). Use `--scale smoke` for a fast contract check. This run collected the paired timings, extended parity and write recheck in stages during development. The final CLI combines the stages and was checked at smoke scale. The full CLI was not rerun end to end.

Apple M4, Node 26.15.0, SQLite 3.55.0, sqlite-vec v0.1.9, WAL, no sqlite_stat1. The seed-1 CMP-00 Memory digest matched before comparison. Three fresh file pairs in one process alternated original/candidate order. Each group used five warmups and 150 measured calls. Only the original 2,000-row, 64-dimensional global fixture was timed for the primary comparison. Precomputed vectors exclude embedding time. The table shows each warm P95 in milliseconds and the median of paired percentage reductions.

| Search | Original | Candidate | Reduction |
| --- | --- | --- | ---: |
| Keyword | 38.38 / 37.13 / 38.86 | 1.13 / 0.79 / 1.60 | 97.06% |
| Semantic | 128.67 / 108.53 / 113.62 | 1.97 / 3.30 / 1.79 | 98.42% |
| Hybrid | 166.63 / 151.67 / 150.22 | 1.97 / 1.93 / 2.34 | 98.73% |
| Strict hybrid | 153.30 / 150.18 / 151.16 | 2.09 / 1.95 / 2.24 | 98.64% |

Both bound hybrid plans changed the correlated lookup from project-only to project plus expression. Diagnostic vector and FTS calls fell from 111–114 and 37–39 ms to 1.13–1.38 and 0.51–0.59 ms. JS replay P95 stayed below 0.1 ms including query construction and stub dispatch. Synchronous hybrid event-loop P99 fell from 155–188 to 3.28–3.71 ms. Reopen timings are separate first searches, without OS cache eviction. These observations do not establish background or Desktop SLOs.

The candidate added 28,672 logical database bytes and a 37,112-byte build WAL. Build time in the primary pairs ranged from 0.76 to 1.24 ms. WAL sizes after saves and updates include warmups and reflect file lengths after checkpoint reuse, not cumulative bytes written. Initial save and update P95 changes varied in direction (median increases 60.58% and 22.76%). Three fresh write-only pairs showed save P95 rising from 0.489 / 1.395 / 1.140 to 1.606 / 2.070 / 1.298 ms, a median paired increase of 0.675 ms or 48.39%. Update direction remained unstable. Other development checks overlapped part of the primary run. The recheck was separate. These observations do not isolate the cause of the write regression.

All primary ordered result comparisons and integrity checks passed. Another 44 comparisons per shape (2K × 64, 2K × 1,024 and 10K × 64) checked parity only. They cover scope, active conflicts, expiry, archives, historical intervals, tags, pins, kind/entity filters, ties, missing and selective terms, strict threshold and tier reversal. Full-row hashes include generated timestamps and are comparable within a pair only. The historical CMP-00 digest is the cross-run anchor.

Verification passed for both smoke commands, 16 profiler tests and 83 Memory tests. The experiment did not change the store, production schema, host, or provider settings.

The plan verifier and diff checks passed. Independent read-only Codex review (`cmp_review`, initial and focused follow-up) found no P0/P1 issues. The stronger strict-ranking fixture and reporting clarifications are included. The reviewer inspected source and evidence using lead-reported test results. Estimated review budgets were 10K input / 1K output and 5K input / 500 output. Actual provider usage and endpoint telemetry were unavailable.

## Memory write lookup follow-up

**16 December 2026 · [write measurements](../evidence/compute-write-2026-12-16.json).** The [store](../../dsh-memory/storage-sqlite.js) now uses the existing global and project content indexes for exact matches during preflight and transactional save. The old nullable predicate used only the project prefix of the lineage index. The [regression test](../../dsh-memory/test-memory-policy.mjs) reproduced that plan before the fix and checks both paths for plain and typed records with identical content in three scopes. No schema, WAL policy, embedding, approval, conflict or transaction changes.

The controlled run compared the store at `e951bf2` and the working tree, each with and without the proposed index. Each variant had a separate clone of the CMP-00 seed-1 fixture (2,000 global rows, 64 dimensions). Six rounds per checkpoint policy used five warmups and 150 timed calls per operation. Rotate the four variants between calls and reverse direction on alternate rounds, yielding once per set. Save unique untyped rows with the first precomputed vector, then update ID 1 with distinct text. Truncate the WAL before each group and measure passive checkpoint results afterwards. All 48 databases passed integrity checks and matched the recorded state fields within each round. No live provider, Desktop or profile was involved.

| Existing schema | Old median P95 | New median P95 | Median paired change |
| --- | ---: | ---: | ---: |
| Save, default WAL | 0.5031 ms | 0.2861 ms | −40.49% |
| Update, default WAL | 0.4435 ms | 0.4394 ms | +0.27% |
| Save, deferred checkpoint | 0.4359 ms | 0.2801 ms | −37.00% |
| Update, deferred checkpoint | 0.2876 ms | 0.2901 ms | −2.85% |

Save improved in all twelve pairs. Update direction varied. Changes are medians of within-round ratios. Timing covers local store operations only. The two checkpoint policies ran in separate blocks. The improvement persisted with automatic checkpoints disabled, but this cannot isolate the cause of the earlier 48.39% regression.

**Index decision.** With automatic checkpoints deferred on disposable connections, the expression index added 155 WAL frames across 155 inserts (2,241 to 2,396). The optimized path's incremental save P95 cost under default WAL was +2.42% interleaved but +19.46% in the separate three-pair sequential `repeatWrites('baseline')` recheck. The latter exceeds 10%. Do not deploy this index. Evaluate a search predicate that reuses the existing lineage index while preserving NULL lineage, visibility and conflict semantics before reconsidering migration. CMP-01 remains gated.

Verification passed for 84 Memory tests, 16 profiler tests, plan and whitespace checks. Independent read-only Codex review (`write_review`) inspected the diff and measurements and found no P0/P1 issues. The test now requires an actual content search in both plans. Estimated review input/output was 8K/700 tokens. Provider usage and endpoint telemetry were unavailable.

## Memory search with existing indexes

**16 December 2026 · [search and write evidence](../evidence/compute-search-2026-12-16.json).** The [store](../../dsh-memory/storage-sqlite.js) now uses two branches of the current-search conflict check. Explicit sibling lineages match both columns of `memories_lineage`. A legacy sibling with NULL lineage can match only when its primary key equals the outer row's explicit lineage and differs from the outer ID. Both branches require the same project and an active sibling. Archived and as-of paths, thresholds, ranking, writes and schema are unchanged. No migration or expression index is needed.

The old plan failed the [focused regression](../../dsh-memory/test-memory-policy.mjs). Both vector and FTS plans now show the composite probe and primary-key lookup. The [profiler checks](../../scripts/compute-profile.test.mjs) require these probes on both schemas, including the experimental index fixture. The optional index is no longer required by either conflict probe.

Three alternating pairs used cloned WAL fixtures on Apple M4, Node 26.15.0, 2,000 global rows, 64 dimensions, seed 1, limit 10, precomputed vectors, five warmups and 150 timed searches per mode. Both sources included the prior write fix. The temporary harness loaded the proposed SQL before editing the store. The baseline hash matched the prior write evidence and the candidate hash matched the delivered source. The extended parity run completed before the edit. Other checks overlapped part of the timing run. These are local warm measurements excluding embedding and Desktop latency.

| Mode | Median original P95 (ms) | Median revised P95 (ms) | Median paired reduction |
| --- | ---: | ---: | ---: |
| Keyword | 37.30 | 1.03 | 97.21% |
| Semantic | 112.84 | 1.92 | 98.29% |
| Hybrid | 151.72 | 2.51 | 98.35% |
| Strict hybrid | 150.15 | 2.28 | 98.48% |

Hybrid event-loop P99 went from 162.79–165.28 ms to 3.26–6.00 ms. Ordered full results matched across all primary pairs and 132 parity-only cases at 2K × 64, 2K × 1,024 and 10K × 64. The post-edit command `node scripts/compute-profile.mjs --workloads memory --scale baseline` reproduced the CMP-00 digest and measured hybrid P95 of 2.55 ms.

Two separate six-round interleaved write checks used the same source hashes with default WAL. Median paired P95 changes were −0.53% and −1.00% for save, −3.91% and −2.12% for update. One first-run update pair rose 14.61%. No repeatable write regression was observed. All state comparisons and integrity checks passed. Stop at SQL remediation. There is no evidence here for native admission or larger-scale latency claims.

Memory 85/85, profiler 16/16, default and comparison smoke checks passed. Independent read-only Codex review (`search_review`) reported no P0/P1 findings. The lead verified distinct source hashes after measurements completed. Review estimates were 7K input and 650 output tokens. Provider usage and endpoint telemetry were unavailable.

## Memory scale at 100K vectors

**16 December 2026 · [two source runs](../evidence/compute-memory-100k-2026-12-16.json) · [scale probe](../../scripts/compute-memory-scale.mjs).** Warm semantic retrieval missed the provisional 200 ms P95 target on both runs. Keep native integration gated. The residual cost is concentrated in vector SQL, but its CPU and data-access components have not been isolated.

Reproduce with `node scripts/compute-memory-scale.mjs --100k` under the [profiling budgets](../development.md#compute-profiling). Each process created a fresh WAL store of 100,000 global records using real saves, seed 1 and 1,024-dimensional FP32 vectors. Query the first vector and a common term with limit ten and minimum score zero. Five warmups preceded 100 measurements per mode in fixed order. No embedding provider, live data or host was used. Apple M4, 24 GiB, Node 26.15.0, SQLite 3.55.0 and sqlite-vec v0.1.9. Both reports match the delivered store hash. Run two added startup hash verification, static opcode diagnostics and guaranteed delay monitor cleanup.

| Search | P50 ms, runs 1 / 2 | P95 ms, runs 1 / 2 | P99 ms, runs 1 / 2 | Event-loop P99 ms, runs 1 / 2 |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 57.31 / 60.46 | 59.05 / 62.19 | 59.55 / 62.77 | 60.78 / 64.03 |
| Semantic | 268.94 / 269.40 | 294.52 / 279.69 | 327.81 / 298.15 | 329.25 / 299.63 |
| Hybrid | 329.03 / 327.58 | 338.23 / 332.55 | 355.09 / 347.89 | 356.52 / 349.18 |

Both runs returned identical ordered top-ten IDs per mode and passed integrity checks. Peak sampled fixture size was 478,438,472 bytes. Maximum sampled RSS during timed groups was 57,447,032 bytes. Total elapsed time through integrity verification was 85.95 and 87.35 seconds. These synchronous fixed-query tests do not establish concurrent capacity, cold-cache behavior, recall quality or Desktop responsiveness.

Separate hybrid diagnostic calls spent about 271 ms in the vector branch and 57 ms in FTS. Both branches still used the composite conflict lookup. In run two the vector statement contained cosine function instructions at addresses 19 and 71. Static addresses do not establish calls per row. Next measure scoring, row access and sorting independently, then compare an exact single-score alternative with current SQL. Preserve all visibility checks and test threshold and tie boundaries before considering production changes.

Verification passed for 18 profiler tests and 85 Memory tests. Independent read-only Codex review (`scale_review`, initial and follow-up) found no P0/P1 issues. Both lower-severity findings were addressed. Estimated input/output was 6K/500 and 2K/300 tokens. Provider usage and endpoint telemetry were unavailable.

## Memory single-evaluation vector retrieval

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** The [store](../../dsh-memory/storage-sqlite.js) `search` vector branch now materializes a narrow `WITH scored AS MATERIALIZED (SELECT m.id AS memory_id, 1-vec_distance_cosine(embedding,?) AS score ... WHERE ${where})` and joins the winners back for their fields, then applies `score>=?` and the original `ORDER BY score DESC, scope DESC, numeric m.id LIMIT`. SQLite previously re-evaluated the alias-referenced expression on every surviving row (N + survivors cosine calls), now N. No schema, index, DDL, WAL, write, embedding, approval or transaction change. Scope, visibility, conflict exclusion with NULL-lineage roots, kind/entity, thresholds, ties, limit, and the hybrid JS merge are unchanged. The [write lookup fix](#memory-write-lookup-follow-up) remains separate and intact.

The [scale probe](../../scripts/compute-memory-scale.mjs) gained an opt-in `--diag` mode with a counting UDF and component isolation. On a 500×64 disposable fixture the pre-change SQL issued 675 `vec_distance_cosine` calls versus 500 for the single-evaluation CTE; raw SQL and full-search parity were true.

| 100K retrieval | Semantic P50 / P95 / P99 ms | Hybrid P50 / P95 / P99 ms | Event-loop P99 semantic / hybrid ms |
| --- | ---: | ---: | ---: |
| Recorded optimized run ([evidence](../evidence/compute-memory-100k-single-eval-2026-12-16.json)) | 195.2 / 203.0 / 216.3 | 250.1 / 256.6 / 263.5 | 217.7 / 264.8 |

The implementation child's same-version paired run (not a persisted evidence file) measured semantic P95 271.4 → 196.06 ms (−27.7%) and hybrid 326.7 → 253.56 ms (−22.4%) against a pre-change copy on Node v26.5.0/SQLite 3.53.3. Returned IDs matched the earlier [100K evidence](implementation.md#memory-scale-at-100k-vectors) exactly. The earlier recorded baseline used Node v26.15.0/SQLite 3.55.0, so cross-file deltas are version-confounded; cite only the same-version paired delta. The 200 ms P95 target is **borderline, not cleanly met**: the recorded run's semantic P95 is 202.95 ms while the paired run is 196.06 ms.

**Decision.** The residual cost is the brute-force cosine scan over 100,000 × 1,024 FP32 vectors (~400 MB read and 102.4 M MACs per query), already executed by sqlite-vec in C with SIMD. JavaScript merge residual is ~0.13–0.23 ms. A Rust engine over the same full scan would add extraction/copy/serialization and cannot meet the proposed 20%-and-10 ms paired gain, so **no native admission for exact brute-force retrieval**. Remaining levers are pre-normalized dot-product storage (a write-path migration), ANN/quantization (requires recall-quality gates), or bounded asynchronous offload, because synchronous event-loop P99 remains ~218–265 ms against the 20 ms background target. Async worker evaluation is the next eligible work; CMP-01/CMP-02/CMP-03 stay gated.

Verification passed: Memory 85/85, profiler plus scale 21/21, `plan` and whitespace checks. Independent read-only DeepSeek V4 Pro review (`cmp-00b-independent-review`) returned ACCEPT with no P0/P1; three P2 notes were resolved by renaming the diagnostic `orderLimit` key to `twoReference`, documenting the software-version confound, and stating the target as borderline.

## Memory bounded async worker evaluation

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** A [dev-only async probe](../../scripts/compute-async-eval.mjs) and [worker](../../scripts/compute-async-worker.mjs) evaluate whether one reused `worker_thread` with its own read-only SQLite connection keeps the main loop responsive while the single-evaluation vector SQL runs. No production store, default, schema, write path or profile changed. The probe captures the exact vector SQL and frozen `now`/vector arguments from the real store so both paths read the same snapshot, and enforces 2 GiB disk / 480 s budgets.

| 100K semantic (30 iterations) | Sync | Async (worker) |
| --- | ---: | ---: |
| Wall P50 / P95 / P99 ms | 195.4 / 213.1 / 214.4 | 195.9 / 197.6 / 197.9 |
| Main-loop event-loop P99 ms | 215.9 | **1.17** (5,309 samples, max 1.91) |

Async overhead over sync was mean −0.63 ms (worker returns id+score rows while sync also hydrates full rows on the main thread). Top-K ids, scores and row digests were identical. Cancellation via `worker.terminate()` left `integrity_check` ok and the main loop recovered; the abandoned connection is read-only and wrote no WAL. Snapshot freshness holds: a main-thread `save` (id 100001) was visible to a fresh read-only worker, and read-only autocommit sees the latest committed WAL. No-write is size-level (db and -wal unchanged, `data_version` unchanged); `-shm` is excluded and a read-only reader was separately confirmed not to mutate it. See the [recorded report](../evidence/compute-async-100k-2026-12-16.json).

**Decision.** A bounded worker offloads the ~200 ms synchronous block, meeting the 20 ms background event-loop target (P99 1.17 ms) at ~198 ms end-to-end with exact parity and no writes. This is the correct mechanism for interactive Desktop responsiveness; the exact brute-force scan remains sqlite-vec C/SIMD and still does not justify Rust. Production wiring of an async search path is a separate, authorized scope (plugin single-connection ownership, cancellation, snapshot freshness and queue bounds), not part of this evaluation. CMP-01/CMP-02/CMP-03 stay gated.

## Memory pre-normalized dot-product evaluation

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** A [dev-only probe](../../scripts/compute-normalized-eval.mjs) compares the delivered cosine path against a candidate that stores unit-normalized vectors and scores `1 - vec_distance_l2(embedding,?)^2 / 2`, which equals cosine on unit vectors. No production store, schema, write path or default changed. See the [recorded report](../evidence/compute-normalized-100k-2026-12-16.json).

| 100K semantic (100 iterations) | Cosine | Normalized L2 |
| --- | ---: | ---: |
| Wall P50 / P95 / P99 ms | 200.8 / 228.7 / 263.0 | 139.3 / 150.5 / 156.7 |
| Event-loop P99 ms | 264.2 | 158.1 |

The candidate was ~34% faster (P95 −78.2 ms); every L2 sample (max 156.9 ms) was faster than every cosine sample (min 194.0 ms), so the direction is robust despite sequential (non-interleaved) timing. Returned top-10 ids were identical and the maximum score difference was 6.97e-7.

**Decision — migration not admitted.** Independent read-only DeepSeek V4 Pro review (`cmp-normalized-review`) returned ACCEPT on the benchmark with one **P1** and one P2 that gate a normalize-on-save migration. The ~7e-7 offset is not a uniform shift: it can report a tie in one path and a strict order in the other, and can change membership at any nonzero `minScore`, so it violates the proposal's zero ordering/threshold change gate. The current `idsIdentical` result holds only because the seed's top-10 scores are widely separated. Therefore exact retrieval stays on `vec_distance_cosine` single-evaluation (~196–203 ms P95, borderline), with bounded async offload for event-loop responsiveness. A safe wall-time reduction below 200 ms with headroom would require ANN or quantization, which are approximate and remain gated on an authorized recall-quality protocol. CMP-01/CMP-02/CMP-03 stay gated.

Verification passed: async probe 10/10; Memory 85/85; profiler plus scale 21/21; `plan` and whitespace checks. Independent read-only DeepSeek V4 Pro review (`cmp-00c-async-review`) returned ACCEPT with no P0/P1. Four P2 notes are recorded, not blocking: n=30 makes wall P95/P99 near single-sample extremes (the headline event-loop P99 has 5,309 samples); no-write is size-level not byte-level; reused-worker cross-iteration freshness and a `wal_checkpoint` after an abandoned reader remain unprobed.

## Memory production async search (shadow-first)

**16 December 2026 · Node v26.5.0.** The [store](../../dsh-memory/storage-sqlite.js) now exports `createSearch(db)` and `openStore().search` delegates to it, so the exact search closure runs over any database handle. The new [async-search.js](../../dsh-memory/async-search.js) keeps one reused worker with its own read-only SQLite connection (`readOnly: true, allowExtension: true`, sqlite-vec loaded, `enableLoadExtension(false)`) and concurrency 1 with a bounded queue; cancellation via `worker.terminate()` with a bounded wait and lazy respawn, `dispose()` drains to a deadline. The [plugin](../../dsh-memory/index.js) wires an opt-in `searchAsync: { enabled: false }` (default off): the synchronous result is always computed and returned first, and at most one in-flight shadow comparison (`isDeepStrictEqual`) runs fire-and-forget, never substituted. Counters are additive on `/memory-status/snapshot`; a failed worker marks shadow unavailable and keeps synchronous search usable. No schema, index, WAL, write, embedding, approval, transaction, tool-schema, authorization or default change.

Verification passed: `verify memory` (full suite), `dsh-memory/test/async-search.test.mjs` 7/7, `dsh-memory/test-memory-policy.mjs` 49/49, `dsh-memory/test/*.test.js` 43/43, `plan` and whitespace. A child-reported 100K smoke showed exact row parity with main-loop event-loop P99 falling from 216.7 ms (sync) to 1.18 ms (async), one worker reused (startup ~212 ms). Independent read-only DeepSeek V4 Pro review (`cmp-00d-async-review`) returned ACCEPT with no P0/P1; four P2 notes are recorded, not blocking: sync and shadow capture `now` at slightly different instants (a ms-window expiry can produce a spurious mismatch metric, never a returned-result change); `searchAsync: { enable:true }` silently resolves to disabled; the `.test.js` wrapper re-imports the `.mjs` suite; the no-write check covers db/-wal but not the reader `-shm` index.

**Decision.** Shadow-first keeps the synchronous default and exact results while quantifying a future active path. Promoting to active async (or enabling shadow by default) remains a separate, authorized decision pending a live Desktop/provider soak; CMP-01/CMP-02/CMP-03 stay gated.

## Memory int8 quantization recall evaluation

**16 December 2026 · Node v26.5.0 · SQLite 3.53.3 · sqlite-vec v0.1.9 · Apple M4.** A [quantization probe](../../scripts/compute-quantize-eval.mjs) and [recall protocol runner](../../scripts/compute-recall-eval.mjs) compare `vec_quantize_int8` retrieval against full-precision cosine on deterministic disposable corpora; ground truth is exact `vec_distance_cosine` top-k. The [recall-quality protocol](compute-engine-proposal.md#recall-quality-protocol-for-int8-quantization) draft separates measured metrics from proposed thresholds. See the [moderate](../evidence/compute-recall-moderate-2026-12-16.json) and [large](../evidence/compute-recall-large-2026-12-16.json) reports.

| seed 42 | Moderate 2,000×256 / 40q | Large 10,000×1,024 / 50q |
| --- | ---: | ---: |
| recall@10 / @20 | 0.9775 / 0.97625 | 0.962 / 0.971 |
| hit@1 | 0.95 | 0.96 |
| mean / max rank drift | 0.420 / 5 | 0.589 / 6 |
| false inclusion@10 / @20 | 0.0225 / 0.02375 | 0.038 / 0.029 |
| ordering-flip rate@10 | 0.0272 | 0.0418 |
| int8 P50 latency ratio / storage ratio | 0.755 / 0.25 | 0.65 / 0.25 |
| admission | admitted | **not admitted** (maxRankDrift 6 > 5) |

int8 reduced P50 latency to ~0.65–0.75× and vector payload to 0.25× at recall ~0.96 and hit@1 0.95–0.96, but tail rank drift exceeded the draft `maxRankDrift <= 5` bound at large scale. Two same-seed runs were deterministic. Independent read-only DeepSeek V4 Pro review (`cmp-recall-review`) returned ACCEPT with no P0/P1; three P2 notes are recorded, not blocking: the latency ratio is load-dependent (reproduced 0.899 at moderate vs the snapshot 0.755); the digest does not hash the always-0.25 storage ratio; the subtype-loss mechanism is SQLite, not node:sqlite.

**Decision.** int8 quantization is a measured ~25–35% latency and 4× storage win at high recall, but under the draft protocol it is not admitted at large scale solely on tail rank drift. Relaxing that bound, or adopting a recall-only protocol, is an owner threshold decision, not an implementation change. Binary quantization stays out of scope. No production store, schema, write path or default changed.
