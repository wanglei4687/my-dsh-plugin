# Development roadmap

**15 December 2026 · DSH 0.3.0-rc.2**

N5a read-only reporting is delivered in source: bounded sanitized measurement history and visible-only refresh. The next implementation step N3 manual deterministic replacement remains blocked on the specified public in-transaction guard and owner authorization. N0 repository probes characterize full-standard-preset ownership and active-store persistence/reopen; N1 scoped planning and N2 search/recovery are delivered as read-only source with E04–E08 regression coverage. Optional image-offload and summary-error recovery ownership, plus a public flush-fault seam, remain not-exercised until RC2 exposes them; candidate-only commit boundaries stay blocked and E01–E03 are not passed. The first user-facing milestone is safe planning, search and authorized recovery. Keep the current profile in observe mode. No production compression writer is enabled.

Use this page to choose work. The [implementation register](plugins/implementation.md#native-engine-progress) records evidence and maps older phase numbers. The [engine specification](plugins/native-compression-engine.md#acceptance-matrix) owns E01–E18. The [architecture](plugins/architecture.md#native-compression-architecture) defines component boundaries. N0–N4 form the main sequence. N5a is the read-only reporting slice and can ship before N3; N5b is the terminal automatic-execution slice. The N5 slices and the M and P tables describe overlapping capabilities and should never be counted as additional work.

## Completed milestones · 15 December 2026

These are completed historical milestones, not next work. N0 remains **partial**; E01–E03 and candidate gates have not passed, and no production compression writer is enabled.

| Completed milestone | Observed outcome | Evidence |
| --- | --- | --- |
| N0 · Cancellation negative control | `dsh-context/test/native-engine-sdk.mjs` characterized scoped replacement and cross-process summary reopen. Veto, oversize, pre-start and during-summary cancellation left zero replacements; the return-microtask race reproduced the stock defect and post-write cancellation persisted. Candidate-only boundaries remain blocked. | [probe record](plugins/implementation.md#progress-alignment-and-n0-repository-probes), [SDK report](evidence/native-n0-2026-12-15.json) |
| N0 · Long-session workload | `dsh-context/eval/long-session.mjs` compared stock and observe on a fixed synthetic 65-turn tool transcript with identical inputs. Observe appended zero events and left protected results unchanged; stock changed three protected results. Provider cost, next-input delivery and expansion remain unknown. | [probe record](plugins/implementation.md#progress-alignment-and-n0-repository-probes), [workload report](evidence/native-workload-2026-12-15.json) |
| N0 · Preset and module ownership characterization | Reduced-preset Agent, command and pressure-hook ownership, cross-realm ambiguity and byte-identical independent engine-module copies were characterized. Probe-only preflight rejects duplicate owners. Full-standard-preset ownership remains open. | [reduced-preset record](plugins/implementation.md#reduced-preset-ownership-probe), [ownership follow-up](plugins/implementation.md#independent-engine-module-copy-follow-up) |
| Handoff | Results and remaining failures were recorded in the register; the next slice was selected without changing live presets, routing weights or write defaults. | [register](plugins/implementation.md#native-engine-progress) |
| N0 · Full-standard-preset ownership | The full `dsh-sdk-preset` standard preset was transcribed from its installed patch, mounted with real compaction/command/pruner rows, and admitted with exactly one owner across Agent, `/compact` and the automatic pressure hook. Missing and same-group duplicate compaction are reported broken and refuse Agent setup. Optional image-offload and summary-error recovery ownership are not-exercised because RC2 exposes no public service. | [record](plugins/implementation.md#full-standard-preset-ownership), [report](evidence/native-ownership-standard-2026-12-15.json) |
| N0 · Active-store persistence and reopen | The active SessionStore owns the session; manual store flush classifies Durable, an orderly-close automatic path is Durable from reopened evidence, interrupted-before-flush is Absent and interrupted-after-flush is Durable. Flush-fault is not-exercised because RC2 exposes no public fault seam. Originals and protected tail stay unchanged. | [record](plugins/implementation.md#active-store-persistence-and-replay), [report](evidence/native-persistence-2026-12-15.json) |
| N1 · Scoped planning | `engine/snapshot.js` captures an immutable ordered-surface snapshot with balanced group boundaries and protection reasons; `engine/plan.js` returns one single-use plan bound to lineage, route, turn/step, policy, authority and the exact surface. E04–E06 tests cover pressure/reserve/trigger, atomic parallel groups, protected gaps, non-monotonic visible order and stale/revoked/replayed handle rejection. No writes or model calls. | [record](plugins/implementation.md#n1n2-read-only-planning-search-and-recovery), [tests](../dsh-context/test/engine-plan.test.js) |
| N2 · Search and recovery | `engine/catalog.js` rebuilds nested prune/summary lineage with resumable full-log cursors; `engine/search.js` provides bounded local keyword search; `context_search` is registered when recovery is enabled and `context_read` resolves catalog-validated originals. E07–E08 tests cover >4,096 events, nested lineage, cancellation/resume, CJK/emoji pages, scope/fork/child denial, redaction, deletion and stale cursors/bookmarks. No remote search or writes. | [record](plugins/implementation.md#n1n2-read-only-planning-search-and-recovery), [tests](../dsh-context/test/engine-search.test.js) |
| N5a · Read-only reporting | `engine/history.js` keeps at most 16 sanitized measurement records per session; the owner status route projects them only for a valid available measurement, and the client renders a bounded History section from the same response with no extra request. `context_status` output is unchanged and no action tool or mutation control is added. | [record](plugins/implementation.md#n5a-read-only-reporting), [tests](../dsh-context/test/context.test.js) |

## Next development batch

| Order | Work | Deliverable | Exit decision |
| --- | --- | --- | --- |
| 1 | N3 · Manual deterministic replacement (blocked) | No candidate writer until the specified public in-transaction guard, exclusive ownership and service-level owner authorization exist. | Record the blocker. Do not weaken eligibility, authorization or the E01–E12/E16/E18 gates to unblock it. |

The earlier [temporary SDK experiment](plugins/native-compression-engine.md#decision-and-evidence) demonstrated scoped replacement and a cancellation race. Its code is not part of the repository test suite. The [existing persistence probe](../dsh-context/test/persistence.mjs) covers pruned tool results. It does not exercise summary restoration.

## Native engine delivery order

| Priority | Work package and status | Dependency | Definition of done |
| --- | --- | --- | --- |
| Delivered | N0 · Repository probes; characterization complete with documented seams | Installed RC2 and disposable sessions | Full-standard ownership and active-store persistence/reopen are characterized. Optional image-offload/summary-error ownership and a public flush-fault seam remain not-exercised until RC2 exposes them; candidate-only commit boundaries stay blocked and E01–E03 are not passed. |
| Delivered | N1 · Scoped planning | N0 fixture and protection rules | E04–E06 source tests pass; no writes or model calls. Bind a single-use plan to the ordered surface, protect whole tool groups and reject stale or repeated proposals. Desktop acceptance pending. |
| Delivered | N2 · Search and recovery | N0 fixture and verified session identity | E07–E08 source tests pass; recover authorized originals across restart and deny foreign or revoked references. Test nested summary lineage, bounded work and cancellation separately from tool-result recovery. Desktop acceptance pending. |
| Delivered | N5a · Read-only reporting | Stable N1 snapshot fields and N2 coverage where used | Read-only E16 source slice: bounded sanitized history and visible-only refresh with no action tools or mutation controls. Desktop acceptance pending. |
| Blocked | N3 · Manual deterministic replacement | N1, N2, exclusive ownership, the specified public in-transaction guard and service-level owner authorization | E01–E12, E16 and E18 pass on the candidate. Confirm protected content, durable replay and the next adapter input independently. Direct tool and service callers pass the same authorization checks. Before user-facing manual activation, run E01, E03, E11, E16 and E18 in a disposable Desktop profile. |
| Later | N4 · Local summaries and expansion | Passing N3 manual gate | E13 and E15 for authorized semantic summaries. Require E14 independently before exposing full expansion. Keep paging available when expansion cannot fit. |
| Last | N5b · Automatic execution per route | All preceding gates and live Desktop evidence | E01–E18 and [paired benchmarks](plugins/context-capability-plan.md#benchmark-and-release-decision). Exercise rollback and preserve readers before promotion. |

N1, N2 and the N5a reporting slice are delivered as read-only source with E04–E08 and read-only E16 regression coverage. Their read-only release still requires live Desktop acceptance. N3 remains blocked on the supported in-transaction guard and authorization. A blocked writer does not block the read-only release. A coded prototype alone cannot enable a manual or automatic write.

## Explicit model selection

**Independent Routing workstream · source implemented; remaining acceptance below.** Keep N0 as the next native engine deliverable. These changes can proceed independently of compression. See [current prompts and proposed policy](plugins/model-routing.md#request-a-specific-child-model). Keep `v2-shadow` and all configured model assignments unchanged during development.

| Priority | Deliverable | Acceptance criteria |
| --- | --- | --- |
| P0 · Exact selection | Extend `strictModel` in the selector schema, V1 policy and shadow decision path. Keep existing active V2 semantics. | Test V1 routine edits, shadow writing, active writing and excluded active tasks. Each returns exactly the requested endpoint or no route. Cover closed bindings, candidate exhaustion, Jev, disabled and unauthorized models, inherited locality, image support and insufficient context. Preserve unqualified routing results. |
| P1 · Aliases and preferences | Add explicit alias resolution, lead instructions and `preferredModel`. Distinguish exact requests from preferences. | `@deepseek-flash` and the canonical pair agree. Unknown and ambiguous aliases fail clearly. Only valid preferences permit ordinary fallback. Ignore quoted mentions and tool output. Test English and Chinese requests. `preferredModel` is now delivered: soft preference with ordinary eligible fallback, persisted as `requestMode: "preferred"`. |
| P1 · Evidence and dispatch | Extend decision details, stored replay inputs and bilingual UI. Verify dispatch passes the exact prefix and pair. | Replaying the same inputs reproduces the decision. A rejected or missing dispatch never appears as confirmed execution. Older records remain readable. Verify owner denial, late responses and separate writer/reviewer selections. |
| P2 · Optional objectives | Evaluate lowest cost and independent review after the evidence work lands. | Compare only eligible routes with comparable prices and identical token estimates. Exclude the actual executing endpoint across every fallback. Missing price or execution evidence stays explicit. |

The exact-selection, alias and preference rows above are delivered source milestones, not a new implementation queue. Remaining scope is end-to-end dispatch and optional objectives. Retain selector regressions for a Flash documentation request under the shipped shadow policy. Cover [policy fixtures](../dsh-model-routing/test/multi-model.test.js) and the [public tool](../dsh-model-routing/test/routing.test.js). Run the [routing and SDK checks](development.md#choose-the-checks), add UI and replay tests for evidence changes and verify an actual child in a disposable Desktop profile before claiming end-to-end support.

**14 December 2026 · Explicit Model Routing delivery.** Phase 6 delivered P0 exact selection and configured alias resolution across V1, `v2-shadow` and `v2-active` for each engine's task vocabulary. `strictModel` accepts a canonical `{ provider, model }` object or string and resolves a canonical `provider/model` string before the case- and whitespace-normalized `modelAliases` map. Validation rejects duplicate normalized aliases, route-ID collisions and unknown or ambiguous targets. The shared eligibility path keeps the strict target exact-or-null with `unknown-model`, `ambiguous-model-alias` and `no-eligible-route` refusals, respects `fallback: none` closure, records V1 `delegation-executed` evidence and exposes `delegations[].executed` from every engine. `requestMode` persists `strict`, `alias` or `preferred` with legacy `Unknown` distinguished from present `null`; `routing.decided` intentionally omits `appliedModel`. Independent review fixes added the canonical-string `strict` assertion and the closed-binding regression. Source and tests are in `dsh-model-routing/` and `dsh-model-routing/test/explicit-model-routing.test.js`. Verification on 14 December 2026 (Node v26.5.0): routing suite 216 passed; `verify sdk` passed; `verify all` 548 passed; `verify docs` and `verify release` failed only on eight trailing-whitespace lines in two unrelated untracked design documents, recorded in the [register](plugins/implementation.md#explicit-model-routing-delivery). Remaining: live Desktop dispatch evidence, P2 optional objectives and the unrelated document cleanup.

## Parallel verification backlog

The [previous review](plugins/review-plan.md) has source fixes and automated checks for seven findings and five follow-ups. Reopen implementation only for a reproduced gap. The historical estimate in that review does not cover the native engine.

| Order | Area | Remaining evidence |
| --- | --- | --- |
| A | Desktop and Context | In an isolated running profile confirm the effective owner and tab, compare the same measurement in Context and Timeline, then test model switches, restart, missing siblings, guest denial, both locales, 360 px layout and 200% zoom. |
| B | Observability | Reconcile the historical three versus eleven error counts on matching windows. Separate model attempts, notifications, cancellations and unsettled records. Record unmatched evidence. |
| C | Memory | Check approval, pin protection, expiry and conflict handling on disposable upgraded data. Test exact facts with ambiguous and missing keys. Preserve opt-in writes. |
| D | Model Routing | Verify child window limits and actual selected child identity. Compare shadow decisions with matched owner verdicts before changing any live weight. |
| E | Airtable and Model Provider | Test Airtable's configured namespace and removal in isolated accounts. For Model Provider, verify native credential selection, anonymous public catalog behavior, response redaction and synthetic authenticated reads; it owns no `mcp__openrouter__*` namespace or OAuth account. Test any separately configured OpenRouter MCP server's namespace and OAuth independently. |

Use the [Desktop procedures](plugins/implementation.md#next-acceptance-runs) and [verification guide](development.md#native-compression-verification). A and B can share one synthetic session. C–E do not depend on the compression writer. Keep historical observations in the register and update this queue when the next decision changes.

## Reconciled work register · 15 December 2026

The [reconciliation register](plugins/progress-alignment.md) maps proposed architecture, Memory, Observability and UI IDs to existing deliverables. It owns the mapping; this roadmap owns scheduling and the implementation register owns dated evidence. Do not count mapped rows twice.

N0 now has repository SDK, paired synthetic workload, full-standard-preset ownership and active-store persistence/reopen probes. Reduced-preset, cross-realm and byte-identical module-copy ownership cases are characterized, and the full standard preset admits exactly one owner while missing and duplicate compaction are rejected. Remaining N0 work is limited to optional image-offload/summary-error recovery ownership and a public flush-fault seam, which RC2 does not expose; they stay not-exercised rather than fabricated. A separately copied peer-dependency graph is unverified. No candidate writer is admitted. Continue with read-only N1/N2 fixture work, which remains independent of N3 activation.


## Supported UI slice · 15 December 2026

The user-directed UI iteration delivered shared metric/wrapping fixes, actual-panel drawer wiring and Routing loaded-decision search, evidence filters and mismatch semantics. See [UI guidance](plugins/ui-design.md) and the [dated register](plugins/implementation.md#supported-ui-review-and-delivery). This closes supported presentation gaps under the proposed UI-01 mapping; it does not close runtime Desktop acceptance or backend-dependent target views. Native N0 and its remaining gates are unchanged.

The Memory Continuity checkpoint read contract is implemented. The frontend can now render a project-scoped recent list and expand a saved workflow on demand. Worktree provenance and resume remain separate capabilities. See the [contract](plugins/workflow-governance.md#read-project-continuity-in-desktop) and [verification](plugins/implementation.md#memory-continuity-read-contract).

## UI and backend delivery order

| Work | Checkout status | Remaining dependency |
| --- | --- | --- |
| Context Budget input composition | Read-only owner response and Budget details delivered | Disposable Desktop acceptance, then bounded estimate history and visible-only refresh under N5a |
| Memory Continuity | Checkpoint summary/detail API ready | Wire the read-only list and detail into the Memory tab. Worktree provenance and resume require separate backend work. |
| Routing Models and Aliases | Read-only route and alias fields available from routing state | Render the basic inventory. Health, price provenance and edits require separate contracts. |
| Context Recovery and Compression | Existing estimates and recovery accounting available | Scoped search and nested recovery under N2. Writes and expansion depend on the native engine gates. |
| Observability Tasks, Errors and Analytics | Existing sessions, traces and reliability panels available | Cross-session task identities, failure-to-recovery episode projection, and task-level token, cache and cost attribution |
| Memory Retrieval and Settings | Recent search, activity and status available | Retrieval/injection/use evidence, source freshness, and owner settings write/readback flow |

The Context input composition slice uses the existing host meter snapshot. It is independent of compression writes and does not advance the N0–N4 gates. See the [Context budget contract](plugins/context-ui.md#input-composition).
