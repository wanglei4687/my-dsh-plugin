# Native Compression Engine for DSH

**Implementation specification · 14 December 2026 · RC2 · Proposed**

Build a first-party engine for long coding sessions. The [capability plan](context-capability-plan.md) describes the outcomes. This document owns the native implementation order and release criteria. No proxy, global request interception, external compression runtime or second transcript store. The reference product is an optional offline comparator. Keep the current bundle in observe mode. Existing prune configurations continue to mean read-only preview.

## Decision and evidence

Use the public [CompactionEngine contract](../../deepseek-harness/packages/compaction/compaction/src/index.ts). Implement policy, planning, validation, recovery and accounting in dsh-context. Keep the DSH session log authoritative. Isolate the host-dependent implementation in a separate, optional package entry. The default plugin must load without these extra SDK dependencies.

**RC2 feasibility probe.** Local source c59befb with working changes, Harness tag dsh-v0.3.0-rc.2, installed Electron Node 24.22.3. A temporary synthetic test loaded the exported BasicCompactionEngine subclass with auto disabled, an empty LLM service, the native meter, projections, session store and zstd JSONL. Three closed turns each contained one 12,000-character assistant message. A fourth turn was open. The probe targeted the first assistant message only. It used no model endpoint or live profile.

| Experiment | Observed result | Consequence |
| --- | --- | --- |
| Reject in the overridden summarize hook, then return 30,000 characters | Both operations failed. Visible order stayed [2, 7, 12]. | A veto can precede replacement. Failure lifecycle events may still exist. |
| Return a short deterministic checkpoint | Visible order became [22, 7, 12]. After flush, close and same-process reopen the original 12,000-character event was still present. | Select an inclusive span by visible order. Never sort by event number. This did not test full restoration or provider delivery. |
| Queue cancellation in a microtask just before the hook returns | At abort the surface was [2, 7, 12]. A replacement still persisted as [22, 7, 12]. | **Release blocker.** An in-turn caller cannot rely on an early signal check or a post-call check. |
| Flush the data handle directly while the store owns the session | The initial harness hit a duplicate append sequence on close. Using the live session store flush succeeded and reopen matched. | Test through the active persistence owner. A true flush response only confirms listeners ran successfully. Verify the reopened log. |

These were exploratory runs. Reproduce them in the repository before claiming regression coverage. Existing 65-result tests exercise tool pruning. They cannot certify summary lineage.

### Host integration choices

1. **Prototype only.** Extend [BasicCompactionEngine](../../deepseek-harness/packages/compaction/compaction-basic/src/index.ts) with `auto:false` and a validating `summarize` hook. Use public `compactRegion` on disposable in-turn fixtures. Never invoke inherited pressure policy for selective work: that policy can call whole-surface pruning before choosing a range, and inherited `compactRegion` exposes no external pre-commit validation hook. Inherited `compactNow` selects its own range and uses a different path.
2. **Production candidate.** Implement all three public methods on a dedicated engine. The minimum host extension is a public, built transaction entry equivalent to `compactSurfaceRegion(..., options, signal)` with `options.preCommitGuard?: () => void`. The transaction must invoke the guard after summary, stability and framed-shrink validation, synchronously before the first `compaction/summary` or surface-replacement append, contain synchronous listener re-entry and provide the same closing and flush semantics to every caller. A source-only wildcard export or a wrapper around the current `compactRegion` does not satisfy this requirement.

   An alternative custom backend requires a host-documented, supported Session event and `surfaceOp` protocol with equivalent E03 cancellation and E10 fault/replay coverage. Do not infer that protocol from private implementation details or replace it with ad hoc `session.append` calls. The RC2 [regional helper](../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts) is reference behavior only. No private imports or monkey patches. Until one of these two supported paths exists, N3 remains blocked even if the demo succeeds.
3. **Preset scope.** The [standard preset](../../deepseek-harness/packages/bundle/sdk-preset/presets/standard.patch.yml) isolates compaction and toolResultPruner. Replace the engine inside one disposable preset. Verify resolution from the actual agent, command and hooks. Check for duplicate module instances and listeners, independent pruners, image offload and summary-error recovery. A top-level service or auto=false alone cannot prove exclusivity. Leave other presets untouched.
4. **Activation failure.** Validate candidate composition before selecting the preset. If admission fails, retain the stock preset. If ownership is lost during execution, stop new actions, preserve readers and expose the reason. Never hot-swap writers or claim the stock overflow handler remains active after replacing it.

## Work packages and interfaces

Proposed files are relative to dsh-context. Keep the existing status and read contracts compatible.

| Order | Deliverable | Interface and responsibility | Exit |
| --- | --- | --- | --- |
| N0 | test/native-engine-sdk.mjs, test/fixtures/, eval/long-session.mjs | Exercise exported classes, effective preset injection, cancellation barriers and persistence. Add a fixed synthetic coding workload, protected-source oracle and versioned machine-readable capability report. | E01–E02 characterized and the stock-reproducible E03 negative control recorded. Candidate-only cancellation boundaries are blocked, not passed. The stock probe exits with a defect report outside the release suite; it never leaves a permanent expected-failure test in `release`. |
| N1 | engine/snapshot.js, engine/plan.js | Capture the ordered surface, derive balanced groups and return one immutable plan or a reason. Reuse the current meter and pressure bands. | E04–E06, no writes. |
| N2 | engine/catalog.js, engine/search.js | Rebuild nested replacement lineage from the full authorized log with resumable cursors. Extend context_read and add scoped context_search with explicit work, memory, index and time bounds. | E07–E08 on seeded fixtures before active writes, including more than 4,096 events, nested summaries, cursor resumption and cancellation. |
| N3 | engine/service.js, engine/transaction.js, engine/template.js | Register the isolated service, enforce exclusive admission, service-level owner authorization, deterministic reduction, safe commit and recovery. | E01–E12, E16 and E18 green on the candidate, including direct-caller denial and the manual Desktop gate below. |
| N4 | engine/summary.js, engine/restore.js | Add validated leaves, parent checkpoints and supported expansion. | E13–E15. Do not advertise restoration until actual next-input verification passes. |
| N5a | index.js, status.js, client.js, sibling contracts | Expose owner-only, bilingual read-only reporting and bounded history. | Read-only E16 plus regression coverage. No action tools or mutation controls. |
| N5b | index.js, engine/service.js, client.js, sibling contracts | Expose guarded actions and opt-in automatic control after all prior gates. | E01–E18, paired benchmarks and the release matrix. |

### Native service entry points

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
| E17 | Repeat a fixed workload across stock, observer, deterministic and semantic configurations | Pass the paired [benchmark gates](context-capability-plan.md#benchmark-and-release-decision) separately per route. |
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

Run the existing [Context checks](../../dsh-context/README.md#verification-from-the-repository-root) and [release matrix](implementation.md#verification-and-rollback) for regressions. Add new engine probes explicitly to the verification guide when implemented. Publish source tests, installed SDK probes, cross-process recovery, actual provider evidence and live Desktop results separately. No current suite grants automatic execution.
