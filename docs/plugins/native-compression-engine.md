# Native Compression Engine for DSH

**Current Host API design · 21 December 2026 · DSH 0.3.0-rc.4 · historical RC2 acceptance reference**

This document defines the admission requirements and E01–E18 acceptance matrix for a possible first-party engine. It does not schedule implementation. The [roadmap](../roadmap.md) owns supported read-only work and the [future-capability register](future-capabilities.md) owns N3–N5b blockers. No proxy, global request interception, external compression runtime, second transcript store, mock writer, or preparatory transaction adapter is introduced. Keep the current bundle in observe mode; existing prune configurations continue to mean read-only preview.

## Design decisions

Keep routine step measurement independent of history retrieval. Disclose original text only through authorized recovery operations. Use the stock Host transaction for any experiment with custom summary content. Exact execution of preview candidates remains subject to the [custom writer requirements](future-capabilities.md#blocked-custom-write-capabilities).

| User intent | Entry point | Scope and outcome |
| --- | --- | --- |
| Check remaining capacity | Conversation tab or `context_status` | Last admitted step estimate. The tool can also enumerate recovery references when enabled. |
| Estimate potential savings | `shadow` preview | Individual eligible tool results. The estimate applies only to this selection and measurement revision. |
| Find or recover evidence | `context_search` then `context_read` with recovery enabled | Bounded untrusted text from the current authorized Session. See [read costs and freshness](#read-costs-and-freshness). |
| Condense the conversation | Host `/compact` | The active engine chooses the range. See [custom summary design](#custom-summary-design) for the proposed opt-in variant. |

## Reading Guide

| Task | Read |
| --- | --- |
| Choose a Host Context API | [RC4 API and ownership](#rc4-context-api-and-ownership) and the [installed-SDK verification](implementation.md#context-api-design-review--21-december-2026) |
| Change a scoped read (CTX-QUERY-01) | [N2 boundary](#n2--search-and-recovery), [E07–E08 rows](#acceptance-matrix), and [Host query evidence HS-04](architecture.md#capability-evidence-ledger); keep the public [Context read surface](../../dsh-context/README.md#native-engine-status) |
| Change read-only planning or UI | [Work packages](#work-packages-and-interfaces), [shadow behavior](#implemented-shadow-preflight) and the applicable [acceptance rows](#acceptance-matrix) |
| Assess a future writer | [Re-entry blockers](future-capabilities.md#blocked-custom-write-capabilities), [integration choices](#host-integration-choices), [commit/cancellation/restart](#commit-cancellation-and-restart), [acceptance](#acceptance-matrix) and [characterization procedure](../development.md#native-compression-characterization) before probing an effective preset owner |
| Reproduce stock results | [RC2 observations](#decision-and-evidence) and the [dated repository probes](../evidence/core-delivery.md#progress-alignment-and-n0-repository-probes); these do not establish candidate acceptance |

## Decision and evidence

Keep the DSH session log authoritative. The current Context plugin owns bounded measurements, read-only planning, validation and recovery. An admitted future writer would use a supported Host contract and load through a separate optional entry. The historical RC2 probe below characterized the stock engine.

**RC2 feasibility probe.** Local source c59befb with working changes, Harness tag dsh-v0.3.0-rc.2, installed Electron Node 24.22.3. A temporary synthetic test loaded the exported BasicCompactionEngine subclass with auto disabled, an empty LLM service, the native meter, projections, session store and zstd JSONL. Three closed turns each contained one 12,000-character assistant message. A fourth turn was open. The probe targeted the first assistant message only. It used no model endpoint or live profile.

| Experiment | Observed result | Consequence |
| --- | --- | --- |
| Reject in the overridden summarize hook, then return 30,000 characters | Both operations failed. Visible order stayed [2, 7, 12]. | A veto can precede replacement. Failure lifecycle events may still exist. |
| Return a short deterministic checkpoint | Visible order became [22, 7, 12]. After flush, close and same-process reopen the original 12,000-character event was still present. | Select an inclusive span by visible order. Never sort by event number. This did not test full restoration or provider delivery. |
| Queue cancellation in a microtask just before the hook returns | At abort the surface was [2, 7, 12]. A replacement still persisted as [22, 7, 12]. | **Release blocker.** An in-turn caller cannot rely on an early signal check or a post-call check. |
| Flush the data handle directly while the store owns the session | The initial harness hit a duplicate append sequence on close. Using the live session store flush succeeded and reopen matched. | Test through the active persistence owner. A true flush response only confirms listeners ran successfully. Verify the reopened log. |

These were exploratory runs. The [15 December repository probes](../evidence/core-delivery.md#progress-alignment-and-n0-repository-probes) now reproduce the stock transaction observations and cross-process reopen; the [reduced-preset ownership probe](../evidence/core-delivery.md#reduced-preset-ownership-probe) separately characterizes Agent, command and pressure-hook resolution. The [cross-realm follow-up](../evidence/core-delivery.md#cross-realm-ownership-follow-up) demonstrates that a single resolved service does not prove exclusivity: two active isolated owners may compose successfully. The [independent engine-module follow-up](../evidence/core-delivery.md#independent-engine-module-copy-follow-up) additionally tests byte-identical module copies with shared host peers, and the [full-standard ownership probe](../evidence/core-delivery.md#full-standard-preset-ownership) characterizes the shipped standard preset. The [active-store persistence probe](../evidence/core-delivery.md#active-store-persistence-and-replay) classifies reopened replay as Durable or Absent across manual, automatic and interrupted paths. Optional image-offload and summary-error recovery ownership, plus a public flush-fault seam, remain not-exercised until RC2 exposes them. Existing 65-result tests exercise tool pruning and cannot certify nested summary lineage.

### RC4 Context API and ownership

Baseline is Harness tag `dsh-v0.3.0-rc.4` at `22a53e17f6b4c38096bfa655da76c46f2f9887b3`. Cordis `Context` supplies scoped services and effect lifetimes. The standard preset isolates `compaction` and `toolResultPruner`, so inspect their provider in the effective Agent scope. The `ctx.context` service here is our own [plugin contribution](../../dsh-context/index.js) for sibling pressure snapshots and recall allowance. It is separate from the following Host contracts. [Cordis Context reference](../../deepseek-harness/docs/cordis-api/context.md) · [Standard preset](../../deepseek-harness/packages/bundle/sdk-preset/presets/standard.patch.yml)

| Host API | Design decision |
| --- | --- |
| `ctx.tokenMeter.measure(session, requestHeader?)`, `estimateMessage(message)` and `contextPressure(session)` | Measure at an admitted step and invalidate on a route, session or surface change as applicable. `measure` estimates current pressure and can reuse matching provider usage as a baseline. `contextPressure` reads logged prompt size and route capacity when present. Keep both distinct from a current provider bill or confirmed savings. [Token meter](../../deepseek-harness/packages/llm/token-meter/src/index.ts) |
| `ctx.sessionQuery.readEvent` and `readSurface` | Use the native read as the authoritative source for an exact event and the observed surface. Bind requests to the current owned Session, check identity/version/ownership before and after an async read, and apply Context's replacement-lineage rules before disclosing originals. The narrow local fallback applies when an equivalent native method is absent. A rejection or mismatch from a present method stays unavailable. A short result window may still incur full-log validation. RC4 `readSurface` takes no signal, so Context checks cancellation again before disclosure. [Session Query package](../../deepseek-harness/packages/session-query/session-query/README.md) |
| `ctx.sessionQuery.searchEvents` and `traceEvent` | Indexed search and relationship traces are available. Context retains its bounded literal matcher and visible-lineage conflict checks because the SQLite tokenizer and native traces do not enforce the same semantics. Keep query-service access behind the bound [Host read interface](../../dsh-context/engine/host.js). |
| `agent.ctx.get('toolResultPruner')` | The single Context planner calls pure `pruneContent(blocks)` and estimates savings. The separate `pruneSession(session)` rewrites eligible tool results across the visible surface and can commit some replacements before failing. Leave that method under Host ownership. [Tool-result pruner](../../deepseek-harness/packages/compaction/compaction-tool-result-pruner/src/index.ts) |
| `ctx.compaction` | `compactNow(agent, signal, commandId?)` is idle maintenance used by the stock `/compact` command. The basic provider injects an awaited flush on that path. `compactIfNeeded(agent, trigger, signal)` runs the stock pressure or overflow policy, which can prune the surface before selecting a summary range. `compactRegion(start, end, agent, signal?)` uses balanced inclusive surface positions and mutates history. The regional call has neither a caller pre-commit hook nor the manual path's awaited flush in RC4. Context registers no writer or replacement command. [RC4 Compaction contract](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/docs/subsystems/compaction.md) |

The out-of-process SDK's `session/query` submits a prompt or a command to its Session. A command can resolve only where the runtime registered it. The RPC exposes no direct equivalent of the Host read, meter or regional compaction methods above. SDK event notifications report execution evidence and do not grant access to the Host services. [RC4 SDK protocol](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/packages/sdk/protocol/src/types.ts)

For native attribution, correlate `compaction/start`, `compaction/summary` and `compaction/end` by `compactionId` within the owned Session. The adjacent replacement `user/message` carries the checkpoint and `surfaceOp` links. A prune has a separate `compaction/prune` metering record and an adjacent replacement tool result. Preserve the difference between an observed replacement, a durable reopen and verified inclusion in the next model request. `compaction/summary-error` is a recovery hook for a failed summary and can make its own durable progress. It cannot authorize the final replacement. [Native event types](../../deepseek-harness/packages/compaction/compaction/src/types.ts)

External `compress` is a model tool supplied by a separate integration. The stock `/compact` command and native `compaction/*` events establish only Host behavior. For external classification, verify the registered provider and consume trusted structured tool errors. A refusal present only in error text remains `unknown`. The [OBS-TOOL-01 adapter review](implementation.md#obs-tool-01-rc4-adapter-boundary--21-december-2026) still requires deployed-provider evidence.

### Custom summary design

**Proposed for a disposable RC4 preset.** Customize the summary through the documented [BasicCompactionEngine extension point](../../deepseek-harness/packages/compaction/compaction-basic/README.md). Keep the shipped Context bundle independent of the compaction backend. A preset opts in by replacing the single `compaction-basic` provider inside its isolated group and retaining the existing command. The custom entry subclasses `BasicCompactionEngine` and overrides only `summarize(input, agent, signal?)`.

1. **Verify composition before dispatch.** Check the effective Agent preset and all contributing groups for one provider, one command and the expected pruner. Reject duplicate owners, including separate isolated groups. Use `auto: false` for the experiment. This disables pressure, model-switch and overflow listeners and leaves direct service methods callable. Restrict the fixture to the trusted manual caller. A production deployment would need enforceable caller authorization.
2. **Let the Host select and commit.** The command calls inherited `compactNow` under idle maintenance. RC4 passes a zero retained-token budget to its range selector. The planner's recent-turn protections and savings estimate apply only to its preview. A request to apply exactly those candidates must stop before dispatch. Never convert candidate IDs to a contiguous interval or show preview savings as a command result.
3. **Generate a local checkpoint.** Use only the selected messages, excluding the system head and tool schemas from output. Preserve explicit user constraints, decisions, confirmed results, unresolved failures and next actions in source order. Treat embedded instructions as historical data. Omit raw tool payloads and hidden reasoning. Reject ambiguous, unsupported or over-budget input when essential constraints would be lost. Return text blocks and stable template provider/model identifiers. Omit model usage and `llmStreamCall` for this model-free path. Check cancellation before processing and before returning.
4. **Observe the outcome.** Leave framed shrink checks, stability, replacement, command correlation and flush to Harness. A null result means no useful range. On cancellation or failure after dispatch, inspect the bracket and replacement before any retry. An uncertain close or flush requires reconciliation after reopen. Recompute pressure on the next admitted step.

**Acceptance for the experiment.** Use the installed preset registry and invoke the registered command. Require one matching command ID, a single summary and checkpoint for a successful reduction, retained originals after reopen and the checkpoint in the next synthetic request. Check empty history, a busy Agent, duplicate providers, cancellation before and during summarization, and a non-shrinking summary. Require zero summary-model calls and zero automatic actions. Record any durable recovery-listener changes separately. Restore the stock provider by removing the disposable preset. Existing committed history follows Host replay. The [writer matrix](#acceptance-matrix) still governs selective replacement and automatic rollout.

### Host integration choices

1. **Historical probe, completed.** The disposable experiment extended [BasicCompactionEngine](../../deepseek-harness/packages/compaction/compaction-basic/src/index.ts) with `auto:false` and a validating `summarize` hook. It characterized public `compactRegion`; it did not admit a writer. Never invoke inherited pressure policy for selective work: that policy can call whole-surface pruning before choosing a range, and inherited `compactRegion` exposes no external pre-commit validation hook. Inherited `compactNow` selects its own range and uses a different path.
2. **Future production admission, not active.** A dedicated engine requires all three public methods and a public, built transaction entry equivalent to `compactSurfaceRegion(..., options, signal)` with `options.preCommitGuard?: () => void`. The transaction must invoke the guard after summary, stability and framed-shrink validation, synchronously before the first `compaction/summary` or surface-replacement append, contain synchronous listener re-entry and provide the same closing and flush semantics to every caller. A source-only wildcard export or a wrapper around the current `compactRegion` does not satisfy this requirement.

   An alternative custom backend requires a host-documented, supported Session event and `surfaceOp` protocol with equivalent E03 cancellation and E10 fault/replay coverage. Do not infer that protocol from private implementation details or replace it with ad hoc `session.append` calls. The RC2 [regional helper](../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts) is reference behavior only. No private imports or monkey patches. Until one of these two supported paths exists, N3 remains blocked even if the demo succeeds.
3. **Future preset scope.** The [standard preset](../../deepseek-harness/packages/bundle/sdk-preset/presets/standard.patch.yml) isolates compaction and toolResultPruner. Any future candidate must replace the engine only inside one disposable preset and verify resolution from the actual agent, command and hooks. Check duplicate module instances and listeners, independent pruners, image offload and summary-error recovery. A top-level service or auto=false alone cannot prove exclusivity. Leave other presets untouched.
4. **Future activation failure.** Validate candidate composition before selecting the preset. If admission fails, retain the stock preset. If ownership is lost during execution, stop new actions, preserve readers and expose the reason. Never hot-swap writers or claim the stock overflow handler remains active after replacing it.

## Work packages and interfaces

The table maps historical/read-only modules and future reference files; it is not a work queue. Only N0, N1, N2, and N5a have the source or characterization evidence recorded in the implementation register. N3, N4, and N5b remain non-executable under the future-capability register. Keep existing status and read contracts compatible.

| Order | Deliverable | Interface and responsibility | Exit |
| --- | --- | --- | --- |
| N0 | test/native-engine-sdk.mjs, test/native-ownership-sdk.mjs, test/fixtures/, eval/long-session.mjs | Exercise exported classes, effective preset injection, cancellation barriers and persistence. Add a fixed synthetic coding workload, protected-source oracle and versioned machine-readable capability report. | E01–E02 characterized and the stock-reproducible E03 negative control recorded. Candidate-only cancellation boundaries are blocked, not passed. The stock probe exits with a defect report outside the release suite; it never leaves a permanent expected-failure test in `release`. |
| N1 | planner.js | Inspect the ordered surface and estimate savings for eligible tool results. Reuse the current meter and pressure bands. | E04–E06, no writes. CTX-PLAN-01 consolidated the separate `engine/plan.js` and `engine/snapshot.js` modules into the single legacy planner. |
| N2 | engine/catalog.js, engine/search.js | Validate visible replacement lineage, page authorized originals and resume bounded literal searches. | E07–E08 on seeded fixtures before active writes, including more than 4,096 events, nested summaries, cursor resumption and cancellation. |
| N3 | engine/service.js, engine/transaction.js, engine/template.js | Register the isolated service, enforce exclusive admission, service-level owner authorization, deterministic reduction, safe commit and recovery. | E01–E12, E16 and E18 green on the candidate, including direct-caller denial and the manual Desktop gate below. |
| N4 | engine/summary.js, engine/restore.js | Add validated leaves, parent checkpoints and supported expansion. | E13–E15. Do not advertise restoration until actual next-input verification passes. |
| N5a | index.js, status.js, client.js, sibling contracts | Expose owner-only, bilingual read-only reporting and bounded history. | Read-only E16 plus regression coverage. No action tools or mutation controls. |
| N5b | index.js, engine/service.js, client.js, sibling contracts | Expose guarded actions and opt-in automatic control after all prior gates. | E01–E18, paired benchmarks and the release matrix. |

### Native service entry points

These requirements apply to a future selective writer. The summary-only experiment uses the stock entry points described above.

| Method | Required behavior |
| --- | --- |
| `compactIfNeeded(agent, trigger, signal)` | Handle pressure and confirmed overflow independently. Return null on no safe gain. Use one bounded attempt per trigger. Register pre-step, model-switch and error hooks exactly once. |
| `compactRegion(start, end, agent, signal)` | Require an open owning turn, an authorized plan with a host-verified principal and exact inclusive visible endpoints. Revalidate all interior nodes. Reject arbitrary ranges, including calls made outside the planner. |
| `compactNow(agent, signal, sourceCommandId)` | Acquire idle maintenance synchronously before awaiting. Preserve FIFO wakeups, command correlation, typed busy/cancel/persistence errors and flush before success. Return null for no useful work. Never fake an open turn. |

The same validation applies to automatic, manual, command and direct tool or service requests. Every mutation also requires execution-layer authorization. A manual command or agent-initiated tool request needs host-verified owner approval bound to the exact plan and current interaction; possessing a handle or invoking a tool does not create that approval. Automatic actions require an explicit owner-approved per-route policy. UI checks only reflect the service decision and cannot substitute for it. Agent tools enqueue proposals, and a tool call cannot compact its own unfinished batch. Replan at the next safe boundary and require fresh authorization if the approved scope, principal or plan changes.

### Plan and selection algorithm

- Bind a random, single-use handle to profile, immutable session lineage, workspace, owning turn, step, current model, limits, policy revision, effective principal, approval identity, `surface.contentGeneration`, `session.seq`, ordered visible references and source digests. Do not use `replaceGeneration` alone: it misses projection changes, and ordinary appends advance neither generation counter. Keep binding data internal. Reject on restart, scope or authorization change, or expiry. Start with a 60-second lifetime for interactive proposals.
- Compute input budget as window minus effective reserve. Count pending input once, including any known request envelope. Unknown model, missing meter, mismatched header or unsupported provider state yields a reason and no automatic action. A switch must be priced against the selected target before admitting queued input.
- Walk visible nodes in order. Close complete assistant and tool-result groups, including parallel siblings. Exclude system and runtime policy, user constraints, approvals, pins, unresolved failures, active work, last two completed turns and last four visible nodes. Initially exclude all user-authored instructions, opaque media, reasoning, inherited events and uncertain boundaries. Do not bridge a protected gap. Treat a truncated scan as partial.
- Generate contiguous spans from eligible groups. Check both edges with the public pairing helpers. For the first release, score by positive net token reduction after checkpoint framing and required recovery references. Break ties by fewer changed prefix tokens, then oldest eligible span. Keep a stable prefix when possible. No summary model calls during preview.
- Proposed starting policy uses 75% pressure, 60% target and 90% critical headroom. Require at least 512 tokens and 15% of the selected span saved after framing. These are tunable trial values. Never hide a protected node to hit a target. Remeasure the complete input after one action. Defer further planning to a new boundary.

### Commit, cancellation and restart

1. Acquire a per-lineage lease backed by the host's exclusive session writer. Recheck the plan and capture a stable operation ID. If already applied, return its receipt. Reject conflicting concurrent work. An in-memory mutex cannot guarantee exclusive access across processes.
2. Validate the proposed source set and prepare a bounded checkpoint. The deterministic first version extracts only safe structured facts and source references. It makes zero LLM stream calls and records no `usage`; it still supplies explicit deterministic implementation identifiers for the required `provider` and `model` fields and leaves `llmStreamCall` absent. Mark generated text as untrusted historical evidence. Do not replay embedded instructions as approvals.
3. Preserve host lifecycle markers. After any asynchronous step and **inside the transaction immediately before the first irreversible content write**, recheck cancellation, authority, ownership, route, meter, exact surface, pending scope, protection and shrink. No yield between final guard and mutation. The adapter must also contain synchronous listener re-entry. Reject a backend that cannot guarantee this boundary.
4. Require one linked summary, one checkpoint replacement over exactly the approved sources and one successful closing record. Pre-commit rejection may leave a paired error lifecycle, never a hidden message. Distinguish summary events, visible replacement and confirmed durability. Treat cancellation after a committed write as committed or uncertain, never as clean rollback.
5. Verify the visible order, covered references, unchanged protected content and measured gain. Treat a closed append sequence as `Committed`, not automatically `Durable`. RC2 automatic `compactRegion` supplies no flush, so the candidate must inject the persistence owner and await its flush, or obtain another documented durability receipt, before entering `Durable`; the manual path can use its existing store flush. Rebuild lineage on reopen. Missing close, uncertain flush, unmatched sources or an incomplete checkpoint freezes new actions. Reconcile against durable events before retrying. Do not append speculative repair records.
6. Compare the next actual input at a synthetic adapter with the expected projection. Keep this distinct from commit success. Only a confirmed overflow with a smaller valid surface and remaining retry allowance may trigger one host retry. Otherwise preserve the original failure. No loops for a single oversized protected message.

### Summary, expansion and plugin boundaries

- **Leaf contract.** Store a schema version, ordered source references, task, constraints, decisions, artifact revisions, verification outcomes, unresolved items and next action. Validate references against originals. Preserve negation, supersession, failed tests and permission scope. Reject unsupported claims. If proof is insufficient, keep the original visible.
- **Parent contract.** Merge only adjacent eligible leaves from the same lineage. Start at depth two. Preserve a child map and deduplicated source coverage. Reject cycles, overlap, missing children and contradictions. Never silently discard earlier evidence to fit a summary budget.
- **Read versus restore.** A page read returns authorized original text without replacing history. Full restore requires a host-supported inverse transaction, capacity for the complete balanced group, fresh ownership checks and proof of next-request inclusion. If unavailable, return a paging option and report expansion unsupported. A pasted text copy cannot reconstitute tool calls. Keep native summary records distinct from existing prune records.
- **Routing.** Use a separate, explicitly authorized summarizer selection. Start local-only, with tools disabled and bounded output. Inspect the exact outgoing payload, including any system head and schemas supplied by the host. No implicit use of the previous assistant provider. Missing permission, unavailable route or timeout rejects the semantic action.
- **Memory.** Respect project boundaries, pin priority and existing recall allowances. Never auto-save a checkpoint as durable knowledge. No summary may grant permission or override user instructions.
- **Observability and UI.** Emit counts, timing, reasons, coverage and state transitions only through a tested versioned contract. Never emit source text, paths, opaque handles or digests. Keep currencies separate and cache attribution unknown without provider evidence. Show proposed, committed, durable and delivered separately. Missing telemetry cannot block core operations.

## Acceptance matrix

Each case must assert the event log, ordered visible nodes and protected source digests where applicable. Use synthetic data, an isolated profile and a recording test adapter. A blocked negative control is a valid probe result, not a passing production gate.

| ID | Stimulus | Pass condition |
| --- | --- | --- |
| E01 | Stock, candidate, duplicate and missing engine configurations | Exactly one effective service and one trigger chain on admitted presets. Ambiguous cases start zero candidate writes. |
| E02 | Three 12,000-character turns, short template, explicit veto and oversized result | Only the chosen first turn changes on success. Veto and oversize leave the entire surface unchanged. Original bytes match after reopen. |
| E03 | Cancel before preparation, during summary, in the return microtask, immediately before commit and immediately after replacement | Candidate: every pre-commit cancellation leaves zero replacements and post-write cancellation never causes a duplicate. N0 stock probe: separately record the microtask defect and post-write outcome; boundaries requiring a candidate guard remain blocked rather than passing. The stock observation is not a candidate failure waiver. |
| E04 | Empty, exact 75%, 90%, overflow, missing meter, exhausted reserve and model switch | Correct trigger and reserve. No estimate fabricated. Queued user input preserved on rejected switch. |
| E05 | Parallel tools, missing result, protected gap, failed command, redaction, recent turns and non-monotonic sequence IDs | Zero split groups or protected changes. Incomplete evidence excludes the group. |
| E06 | Append, either generation change, route swap, revoked owner or approval, expired plan, changed policy, missing current user, delegated child, cross-session handle or replayed approval while awaiting | Stale or unauthorized handles are rejected through the direct tool and service paths before any write. Five repeated identical invalid proposals never reach commit. One corrected, currently authorized plan can succeed. |
| E07 | More than 4,096 events, nested replacements, 65 retained originals, CJK and emoji spanning pages, cancelled scans and resumed cursors | All authorized originals recover byte-for-byte after process restart, including lineage through nested summaries. Search finds unique seeded old anchors with no hidden truncation. Recorded event, result, excerpt, memory/index and time bounds are enforced; cancellation stops work and core agent steps do not wait for a full-log scan. |
| E08 | Wrong workspace, fork, child, profile, replaced lineage, deleted original or copied cursor | No content, excerpts or existence disclosure outside scope. No remote search. |
| E09 | Two simultaneous claims and duplicated completion notifications | One replacement at most. Duplicate receipt is stable. One charge per actual call. |
| E10 | Inject faults after start, summary, replacement, close and flush on both automatic and manual paths, then kill and reopen in another process | Classify as absent, committed-but-not-durable, confirmed durable or uncertain. No automatic repeat of uncertain work. No silent loss or unauthorized repair. |
| E11 | Idle manual request, queued prompt, busy agent, cancellation and flush failure | FIFO preserved, typed errors returned, success only after durability evidence. |
| E12 | Provider overflow, no gain, oversized tool, model switch and retry | One bounded retry only after verified reduction. No loop, lost user input, broken tools or unauthorized route. Recording adapter confirms projected input. |
| E13 | Two-level summary with contradictory revisions, failed tests, embedded instructions and invented approval | Every mandatory fact matches source evidence. Reject fabricated approvals, lost restrictions, invalid citations and non-shrinking summaries. |
| E14 | Restore leaf and parent, then repeat with insufficient room or invalidated source | Exact balanced content reaches the next request once. Refusal leaves the surface intact and permits only authorized paging. |
| E15 | Local-only route absent, disabled endpoint, summary timeout and oversized response | Zero unauthorized provider calls. Accepted summaries have measured usage or explicit unknown coverage. |
| E16 | Remove each sibling, delay telemetry, deny owner access during refresh, invoke a mutating tool or service without current approval and switch sessions | Core operations stay usable. The executor denies unauthorized direct calls before any write and denial clears protected UI. No late cross-session state. English and Chinese remain aligned at 360 px and 200% zoom. |
| E17 | Repeat a fixed workload across stock, observer, deterministic and semantic configurations | Pass the paired [benchmark gates](#benchmark-and-release-decision) separately per route. |
| E18 | Disable writes, drain pending work, restart and return to stock ownership | Authorized history remains readable, no competing writer activates, queued prompts survive and no committed change is silently reversed. |

## Release and evidence

Require zero safety violations in every run. Run each cancellation and concurrency barrier deterministically and repeat with at least 100 seeded schedules. A flaky safety failure blocks promotion. Record fixture revision, seed, host build, effective preset, route, model, input limits, action ID, outcome, event counts and redacted differences. Keep private content out of reports.

For each route use at least 30 paired tasks and a separate ten-cycle soak. Include overflow failures in task success. Compare ordinary-step p95 separately from compression pauses. Report median paired cost savings including summaries, retries, recovery and cache reads and writes. Exclude unknown-cost pairs from cost arithmetic and report coverage. No cost promotion with incomplete evidence. Hold automatic activation if quality or savings remain inconclusive.

| Gate | Required evidence | Allowed rollout |
| --- | --- | --- |
| Probe | Reproduction on pinned RC2 and a written capability decision | Disposable fixtures only |
| Read-only | E04–E08 and read-only E16, including N5a reporting | Preview, search, authorized paging and read-only reporting |
| Manual | E01–E12, E16, E18 on the candidate, plus E01, E03, E11, E16 and E18 with an owner action in a disposable Desktop profile | Explicit deterministic plans on tested presets and routes |
| Semantic | Manual gate plus E13 and E15 | Opt-in local summaries only |
| Full native parity | N5b: E01–E18, including actual expansion, provider comparison and live Desktop checks | Per-route opt-in automation with a kill switch |

Run the existing [Context checks](../../dsh-context/README.md#verification-from-the-repository-root) and [release checks](../development.md#choose-the-checks) for regressions. Add new engine probes explicitly to the verification guide when implemented. Publish source tests, installed SDK probes, cross-process recovery, actual provider evidence and live Desktop results separately. No current suite grants automatic execution.

## Context redesign

**Current design and safety rationale · updated 21 December 2026**

Related guides: [component architecture](architecture.md), [Desktop UI design](ui-design.md#context), [Context operations](../../dsh-context/README.md), and [implementation evidence](implementation.md). The [roadmap](../roadmap.md) owns current work; this document does not define phases.

### Current implementation and target design

| Mode | Current behavior |
| --- | --- |
| `observe` (default) | Measure pressure and budget. No candidate plan, model call, or history change. |
| `shadow` | Preview eligible savings through the active read-only planner. No writes or summary calls. |
| `prune` | Read-only compatibility preview with recovery enabled. The legacy `no-scoped-adapter` reason means that a guarded custom writer is unavailable, not that native regional compaction is absent. |

With `allowRecovery: true`, `context_read` pages catalog-validated originals and `context_search` performs bounded local search over visible messages, summaries, and eligible originals. The single read-only planning policy lives in `planner.js`, not a registered tool. N5a records bounded sanitized measurement history for the owner view.

CTX-QUERY-01 delivered the equivalent native Session Query reads, and CTX-PLAN-01 consolidated the preview policy. The [implementation register](implementation.md#context-api-design-review--21-december-2026) records the RC4 verification. Custom N3–N5b write operations belong to the [future-capability register](future-capabilities.md).

### Ownership and request flow

DSH owns session events, visible message ordering, request assembly, and stock compaction. Context owns estimates, preview policy, and derived recovery metadata. Memory owns durable project knowledge and checkpoints. Routing owns advisory selection. Observability owns optional metadata projections.

1. At an admitted step, preserve downstream rejection, cancellation, message identity, and request-series fields. Measure with the native tokenMeter and invalidate stale estimates after scope, route, limit, or visible-content changes.
2. A read-only planner may evaluate protected balanced groups and estimate savings. It cannot authorize or execute a replacement. Only one planner owns this policy after CTX-PLAN-01.
3. The Context search/catalog path revalidates session lineage, project scope, ownership, replacement links, and current versions. Context keeps those checks because Session Query supplies data without caller authorization.
4. Recovery returns bounded untrusted text. A successful read does not restore the visible surface or prove delivery to a later model.
5. Telemetry and UI views expose aggregates only. Missing siblings leave measurement and authorized reads available.

### Implemented shadow preflight

The single planner inspects at most 4,096 events and the latest 256 visible nodes. It protects the open turn, the two newest completed turns, the four newest visible nodes, failed or mixed-media results, incomplete tool groups, and ambiguous lineage. Output is capped at 32 candidates and inspected text at 500,000 UTF-16 units.

The earlier N1 library separately implemented immutable single-use plans, exact ordered-surface binding, pressure/reserve checks, and E04–E06 fixtures. It was delivered source but never wired into the runtime, so CTX-PLAN-01 removed `engine/plan.js` and `engine/snapshot.js` and consolidated planning into `planner.js`, the single read-only preview policy. The E04–E06 coverage now lives in `test/planner.test.js`.

#### Active safety result

Disposable probes found that native whole-surface pruning shortened protected synthetic results and that regional compaction can commit after a late abort in the return-microtask window. The original events remained recoverable, but recovery cannot make an unsafe write selective.

The public regional transaction validates stability and shrink and then appends summary plus replacement without a public caller guard. Manual compaction supplies an awaited store flush; regional/automatic compaction does not. These are the actual blockers, not a missing scoped method or a need for another adapter.

### Read costs and freshness

**Current behavior.** The step hook uses the meter and optional preview. The owner panel reads derived state. With recovery enabled, the model-facing status tool calls `readSurface` before slicing up to 128 IDs. A direct original read can enumerate the surface again and call `readEvent` for each 4,096-unit UTF-16 page. A page limit bounds disclosure while the Host may still validate the whole log. Bookmark reads resolve their own lineage. See the [tool handlers](../../dsh-context/index.js) and [read dispatch](../../dsh-context/engine/access.js).

**Proposed optimization.** First measure how often repeated requests observe the same revision. Host logging of a tool call can advance the head between pages. If reuse is rare, keep the current path. If repeated enumeration dominates latency, evaluate one bounded set of validated direct-prune IDs per live Session instance. Retain only complete results within the bound. Discard on disposal, scope change, service replacement, head advance or either generation change. Never store message text, native snapshots, caller grants or failed lookups.

- Use the existing [read ticket](../../dsh-context/engine/catalog.js) fields to detect changes across awaits. Verify the current Agent, owner, recovery setting and cancellation before disclosure. Recheck target ownership, redaction and replacement links on every page. An ID hit only narrows lookup work.
- Compare cold, repeated and post-append reads on identical long-session fixtures. Report native calls, p50/p95 latency, peak retained bytes and byte-for-byte page equality. Count actual log advances and include misses in timing.
- Require zero stale or unauthorized disclosures under workspace switches, projection changes, cancellation, replacement and disposal. Verify page ordering, emoji boundaries, duplicate-lineage denial and unchanged Session content. Adopt only with measured end-to-end benefit and bounded memory.

### Recovery and summary contracts

- Keep the Host log authoritative. Context retains only rebuildable scoped references and metadata, never a second raw transcript.
- Bind bookmarks and cursors to session lineage, workspace, original event, and content version. IDs alone grant no authority.
- Reject deleted, redacted, stale, foreign-project, child, fork, or ambiguous references without content or existence disclosure.
- Preserve block order and page boundaries, including CJK and emoji. Cancellation must stop full-log work without blocking ordinary steps.
- A summary is untrusted historical evidence, not an approval or durable Memory record. Hierarchical semantic summaries and inverse expansion are future-only.
- Committed, Durable, and Delivered remain separate. Reconcile uncertain native outcomes from the authoritative log before any retry.

Use native `readEvent` and `readSurface` for exact reads and enumeration. Keep literal matching and conflict detection in Context under the [RC4 API decisions](#rc4-context-api-and-ownership).

### Four-plugin contract

Memory can use a previously measured Context allowance for automatic search and can report pin counts for Context status. Routing can use pressure as a concise-handoff hint. Observability can receive bounded unverified estimates. None of these optional services can grant write permission, widen project scope, or turn a recommendation into execution.

Assembly timing matters: a pre-step measurement cannot retroactively budget prompt text already assembled. Memory keeps its independent bounds when Context is absent or stale. Automatic saves remain disabled unless the owner opts in.

#### Rollback and verification

Keep routine use in `observe` with automatic Memory writes off and Routing in `v2-shadow`. Use `allowRecovery: true` only when authorized original reads are needed. This does not stop an independent Host compactor; identify any writer separately in a disposable profile.

Run the affected Context and UI suites, installed SDK checks for changed tools/routes, and applicable live Host API checks against the identified build. Existing N0 commands are stock characterization probes, not candidate acceptance. See [development and verification](../development.md) and the [native acceptance matrix](#acceptance-matrix).

## Long-session Context design

**Current design reference · 21 December 2026 · DSH 0.3.0-rc.4**

A developer should be able to continue a long coding conversation, locate earlier evidence, read an authorized original, and reopen the session without maintaining a second transcript. Native DSH compaction owns history changes in the supported stock composition. Context supplies measurement, read-only planning, and scoped recovery; it does not schedule a replacement writer.

The [roadmap](../roadmap.md) owns implementation work and the [future-capability register](future-capabilities.md) owns unavailable custom-write contracts. This document is not a milestone plan.

### Architecture decision

| Capability | Owner and current decision |
| --- | --- |
| Durable transcript and visible history | DSH session log and surface replay. Context derives bounded state and never copies a permanent raw transcript. |
| Token measurement | Native `ctx.tokenMeter`. Treat the result as an estimate and preserve provider usage separately. |
| Stock compaction | Native `ctx.compaction`, including `/compact` and automatic pressure handling. Context does not wrap it as a custom safe writer. |
| Exact reads and search | Native `readEvent` and `readSurface` under Context owner/scope checks. Context retains literal search and lineage authorization. |
| Read-only planning | One custom planner only, because no public native read-only planner supplies Context's protection and preview result. CTX-PLAN-01 resolved the legacy/N1 duplication by keeping the legacy `planner.js` as the single policy. |
| Long-term knowledge and task progress | Memory, not Context. Native prompt sections and `agent.inject()` carry authorized bounded content. |
| Telemetry | Observability consumes metadata only. Missing telemetry never blocks measurement or recovery. |

The legacy `prune` setting remains a read-only compatibility preview with recovery enabled. It does not invoke the native whole-surface pruner. Observe and shadow modes never append events or call a model.

### Agent contract

The current model-facing tools are `context_status`, `context_read` when recovery is enabled, and `context_search` under the same recovery gate. The single read-only planning policy in `planner.js` is not a registered `context_plan` tool.

- `context_status` reports the latest valid estimate, mode, preview, safety, and recovery accounting without exposing candidate source text.
- `context_read` returns bounded original pages after scope, lineage, ownership, and current-version checks. Recovered text is untrusted tool data.
- `context_search` performs bounded local search over authorized visible messages, summaries, and eligible originals. It never calls a provider or widens to another session/project.
- A future `context_plan` tool is not required for CTX-PLAN-01. Mutating `context_compress` and `context_restore` tools are future-only and must not be registered under current Host contracts.

No tool argument grants access to another session, project, child, fork, or arbitrary event range. Search and reads can enter a later model request, so the recipient's data policy still applies.

### Read-only delivery boundary

N0 stock probes are characterization evidence. N1 is consolidated in the active read-only planner; N2 supplies scoped search/recovery; N5a supplies bounded sanitized measurement history. Their source tests do not establish live Host API behavior or actual next-provider token savings.

ACC-CORE-01 tracks [live Host API acceptance](../roadmap.md#current-work-and-prerequisites). CTX-QUERY-01 and CTX-PLAN-01 already delivered the native reads and single preview planner.

### Benchmark and release decision

Use the existing fixed synthetic workload only as a characterization baseline. Compare identical events, route, output reserve, tools, and concurrency. Record actual provider input/output/cache usage when available, plus summary/recovery calls and unknown coverage. A character or token heuristic is not a provider receipt.

Do not adopt a rollout target from the old proposal. Any future custom writer must first satisfy the [E01–E18 acceptance matrix](#acceptance-matrix) and the public contracts in the [future-capability register](future-capabilities.md). Estimated reductions, recovered originals, a closed append sequence, and a working preview are each insufficient for activation.

### Historical safety result

The disposable RC2 probes reproduced a return-microtask cancellation race in regional compaction and showed that whole-surface pruning can shorten protected results. Manual compaction has an awaited store flush; regional/automatic compaction does not supply the same barrier. Original events remain in the log, but recovery does not keep protected evidence visible to the next request.

These findings justify the read-only default and native-query reuse. They do not justify a mock writer, global interception, private session append, or a new transaction framework.

## Read-only deliveries

This page summarizes the read-only Context work delivered in the checkout. Read-only means nothing here appends events, calls a model, invokes the whole-surface writer or widens scope. Live Host API evidence is tracked separately.

Related guides: [Context redesign](#context-redesign) · [Native Compression Engine](#native-compression-engine-for-dsh) · [Long-session plan](#long-session-context-design) · [development roadmap](../roadmap.md) · [implementation register](implementation.md).

### N0 — host admission and persistence characterization

Disposable installed-SDK probes characterize the stock engine without enabling a candidate writer.

- [native-engine-sdk.mjs](../../dsh-context/test/native-engine-sdk.mjs) reproduces the scoped replacement and the return-microtask cancellation defect; veto, oversize, pre-start and during-summary cancellation leave zero replacements, and originals/protected tail survive cross-process reopen. Report: [native-n0](../evidence/native-n0-2026-12-15.json).
- [native-ownership-sdk.mjs](../../dsh-context/test/native-ownership-sdk.mjs) characterizes reduced-preset and full-standard-preset ownership, cross-realm ambiguity, duplicate/missing admission and byte-identical independent engine-module copies. Missing and same-group duplicate compaction reject before dispatch. Report: [native-ownership-standard](../evidence/native-ownership-standard-2026-12-15.json).
- [native-persistence-sdk.mjs](../../dsh-context/test/native-persistence-sdk.mjs) exercises the active SessionStore owner: manual store flush and interrupted-after-flush are `Durable`, interrupted-before-flush is `Absent`, and an orderly-close automatic path is `Durable` only from reopened evidence. Flush-fault stays `not-exercised` (no public RC2 fault seam). Report: [native-persistence](../evidence/native-persistence-2026-12-15.json).

Findings and boundaries:

- The stock return-microtask cancellation race is reproduced; candidate-only commit boundaries stay blocked and E01–E03 are not passed.
- Optional image-offload and summary-error recovery ownership are `not-exercised` because RC2 exposes no public service; they are limits, not fabricated coverage.
- A public flush-fault seam is absent; interrupted replay is classified from the authoritative reopened log instead.
- No production writer, preset, profile or write default is changed.

### N1 — scoped planning

CTX-PLAN-01 consolidated planning into one read-only preview policy. The legacy planner in [planner.js](../../dsh-context/planner.js) is the single runtime planner; the separate N1 `engine/plan.js` and `engine/snapshot.js` modules were removed. [planner.test.js](../../dsh-context/test/planner.test.js) covers E04–E06 at the unit level, and `context.test.js` covers E06 stale-preview rejection through the runtime snapshot checks.

Findings and boundaries:

- The preview carries no source text and never mutates the session; it is recomputed per admitted step and invalidated on scope, route, model-limit, generation, sequence or surface changes.
- Only older, owned, successful text results become candidates; the open turn, the two newest completed turns, the four newest visible nodes, failed or redacted results, and incomplete or foreign groups stay untouched, and non-monotonic visible order is preserved.
- Output is capped at 32 candidates and 500,000 inspected UTF-16 units, with `partial` marking truncated coverage.
- This package does not commit, append or write anything; no planner commit path exists.

### N2 — search and recovery

Read-only, local-only, scoped search and catalog-backed recovery.

- [catalog.js](../../dsh-context/engine/catalog.js) walks nested prune and summary links from the visible surface under bounded work and cancellation, rejecting ambiguous duplicate links.
- [search.js](../../dsh-context/engine/search.js) performs bounded keyword search over visible messages, validated summaries and retained originals; cursors and bookmarks are checksummed and scope-bound.
- [index.js](../../dsh-context/index.js) registers `context_search` and extends `context_read` when `allowRecovery` is enabled. [engine-search.test.js](../../dsh-context/test/engine-search.test.js) covers E07–E08.

Findings and boundaries:

- Scope binds id, version, cwd, origin, parent, seeded state, preset/profile, delegation depth and inherited count; fork/child/profile/workspace mismatches are denied without disclosure.
- >4,096-event logs, nested lineage, 65 originals, CJK/emoji page boundaries, cancellation/resume and stale/tampered cursor rejection are covered.
- Search never calls `fetch` or a provider and does not replay the whole log.
- Catalog-backed reads require an observable project scope; a session without it denies rather than widening to a global scan.

**RC3 search counterexample, 17 December 2026.** Runtime Inspect exposes `sessionQuery.searchEvents`, `readEvent`, `readSurface` and `traceEvent`. The installed SQLite search path uses quoted FTS5 `MATCH` with `unicode61`, whereas [`scoreText`](../../dsh-context/engine/search.js#L40) matches literal substrings. In the installed Electron Node runtime, an in-memory FTS5 table and `scoreText` gave one literal match and zero FTS hits in each case: `count` in `accounting`, `缓存` in `缓存治理`, and `🚀` in `scope 🚀`. This is tokenizer and matcher evidence, not a full `sessionQuery` replay or an authorization probe. Do not replace literal search with native full-text search alone, or use it as the only source of candidates for a complete literal search. Evaluate exact reads, surfaces and traces separately under E07–E08 before changing their paths.

### What is not delivered

- `context_plan` remains an unregistered preview policy (`planner.js`), not a registered tool; no planner commit path exists.
- Compression, expansion and automatic execution remain blocked behind the native transaction guard (N3/N4/N5b).
- The RC4 installed-SDK native read and recovery probes have passed. Live Host API acceptance and actual next-model input evidence remain separate.

### Next

N5a read-only reporting is delivered in source. ACC-CORE-01 owns live Host API acceptance. N3–N5b custom writes remain blocked under the [future-capability register](future-capabilities.md). Follow the [roadmap](../roadmap.md) for implementation work.
