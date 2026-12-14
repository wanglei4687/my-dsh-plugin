# Development roadmap

**14 December 2026 · DSH 0.3.0-rc.2**

The next deliverable is a reproducible native engine feasibility report. Start with N0. The first user-facing milestone is safe planning, search and authorized recovery. Keep the current profile in observe mode. No production compression writer is enabled.

Use this page to choose work. The [implementation register](plugins/implementation.md#native-engine-progress) records evidence and maps older phase numbers. The [engine specification](plugins/native-compression-engine.md#acceptance-matrix) owns E01–E18. The [architecture](plugins/architecture.md#native-compression-architecture) defines component boundaries. N0–N4 form the main sequence. N5a is the read-only reporting slice and can ship before N3; N5b is the terminal automatic-execution slice. The N5 slices and the M and P tables describe overlapping capabilities and should never be counted as additional work.

## Next development batch

| Order | Work | Deliverable | Exit decision |
| --- | --- | --- | --- |
| 1 | N0 · Reproduce the host behavior | Add `dsh-context/test/native-engine-sdk.mjs` and disposable fixtures. Capture the host build, effective preset, active service, hook ownership and ordered surface before and after reopen. | E01–E02 identify the owner and distinguish an accepted scoped replacement from veto and no gain. Duplicate or missing owners cannot admit a candidate writer. |
| 2 | N0 · Isolate the cancellation race | Run the stock-reproducible E03 subset: the return-microtask race, a control without cancellation and a post-write cancellation. Capture the abort point and persisted result. Mark boundaries that require a candidate commit guard as blocked rather than passed. | A reproduced stock defect completes the negative control only. Record whether a supported commit guard exists. If no safe primitive exists, require the minimum host extension defined in the engine specification and leave N3 activation blocked. The stock probe reports the known defect without adding a permanently failing release test; the later candidate suite must assert zero replacements for every pre-commit cancellation. |
| 3 | N0 · Establish the comparison workload | Add `dsh-context/eval/long-session.mjs`, a fixed synthetic coding transcript, expected protected sources and a machine-readable capability report. Compare stock and observe with identical inputs. | Another run can reconstruct the decision from the fixture revision, seed, host version and expected outcomes. Mark untested delivery, expansion and provider costs unknown. |
| 4 | Handoff | Record results and remaining failures in the [register](plugins/implementation.md#native-engine-progress). | Select the next items below. No changes to live presets, routing weights or write defaults. |

The earlier [temporary SDK experiment](plugins/native-compression-engine.md#decision-and-evidence) demonstrated scoped replacement and a cancellation race. Its code is not part of the repository test suite. The [existing persistence probe](../dsh-context/test/persistence.mjs) covers pruned tool results. It does not exercise summary restoration.

## Native engine delivery order

| Priority | Work package and status | Dependency | Definition of done |
| --- | --- | --- | --- |
| First | N0 · Exploratory evidence only | Installed RC2 and disposable sessions | Complete the batch above. Record the candidate decision even if writing remains blocked. |
| Next | N1 · Scoped planning | N0 fixture and protection rules | E04–E06. Bind a single-use plan to the ordered surface, protect whole tool groups and reject stale or repeated proposals. Preview performs no writes or model calls. |
| Next | N2 · Search and recovery | N0 fixture and verified session identity | E07–E08. Find evidence older than 4,096 events through resumable full-log cursors, recover all authorized seeded originals across restart and deny foreign or revoked references. Test nested summary lineage, bounded work and cancellation separately from tool-result recovery. |
| Next | N5a · Read-only reporting | Stable N1 snapshot fields and N2 coverage where used | Read-only E16. Add input composition first, then bounded history and visible-only refresh. Label partial and unknown measurements. Keep the current tab usable without siblings. |
| Blocked | N3 · Manual deterministic replacement | N1, N2, exclusive ownership, the specified public in-transaction guard and service-level owner authorization | E01–E12, E16 and E18 pass on the candidate. Confirm protected content, durable replay and the next adapter input independently. Direct tool and service callers pass the same authorization checks. Before user-facing manual activation, run E01, E03, E11, E16 and E18 in a disposable Desktop profile. |
| Later | N4 · Local summaries and expansion | Passing N3 manual gate | E13 and E15 for authorized semantic summaries. Require E14 independently before exposing full expansion. Keep paging available when expansion cannot fit. |
| Last | N5b · Automatic execution per route | All preceding gates and live Desktop evidence | E01–E18 and [paired benchmarks](plugins/context-capability-plan.md#benchmark-and-release-decision). Exercise rollback and preserve readers before promotion. |

N1 and N2 can proceed independently after the baseline. Their read-only release, including N5a reporting, requires E04–E08 and the read-only portion of E16. A blocked writer does not block that release. A coded prototype alone cannot enable a manual or automatic write.

## Parallel verification backlog

The [previous review](plugins/review-plan.md) has source fixes and automated checks for seven findings and five follow-ups. Reopen implementation only for a reproduced gap. The historical estimate in that review does not cover the native engine.

| Order | Area | Remaining evidence |
| --- | --- | --- |
| A | Desktop and Context | In an isolated running profile confirm the effective owner and tab, compare the same measurement in Context and Timeline, then test model switches, restart, missing siblings, guest denial, both locales, 360 px layout and 200% zoom. |
| B | Observability | Reconcile the historical three versus eleven error counts on matching windows. Separate model attempts, notifications, cancellations and unsettled records. Record unmatched evidence. |
| C | Memory | Check approval, pin protection, expiry and conflict handling on disposable upgraded data. Test exact facts with ambiguous and missing keys. Preserve opt-in writes. |
| D | Model Routing | Verify child window limits and actual selected child identity. Compare shadow decisions with matched owner verdicts before changing any live weight. |
| E | Airtable and OpenRouter | Verify namespace ownership, removal, account display and OAuth only with isolated accounts. |

Use the [Desktop procedures](plugins/implementation.md#next-acceptance-runs) and [verification guide](development.md#native-compression-verification). A and B can share one synthetic session. C–E do not depend on the compression writer. Keep historical observations in the register and update this queue when the next decision changes.
