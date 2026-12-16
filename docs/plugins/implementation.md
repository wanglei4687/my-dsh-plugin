# Implementation and acceptance register

Related architecture guide · [Component architecture and collaboration](architecture.md#component-boundaries)

The [roadmap](../roadmap.md) owns work status and exit criteria. For ordinary work, read the runtime baseline and your component row only. Follow evidence links for release acceptance, reproduction or material uncertainty.

## Current baseline

**Current Desktop and release verification target: DSH 0.3.0-rc.3 (17 December 2026).** Runtime Inspect and the [pinned release run](#rc3-release-verification--17-december-2026) confirm RC3. The [compatibility check](../../scripts/desktop-compatibility.test.mjs) retains RC2, RC1, and `0.2.3-alpha.2` as manifest checks; all six bundles keep `^0.2.3-alpha.2 || ^0.3.0-rc.1`. Only the installed runtime composes the disposable profiles. Use the [pinned release command](../development.md#choose-the-checks) for exact-version verification; live Desktop acceptance remains separate.

The local reference checkout and the dated [capability ledger](architecture.md#capability-evidence-ledger) are RC2, not proof that every contract is unchanged in RC3. The original RC1 review used `bb6cdc3826`. The RC2 agent loop ignored deprecated `agent-loop.agents`; no bundle depends on it. Custom Context writes remain outside the active backlog ([re-entry conditions](future-capabilities.md#blocked-custom-write-capabilities)).

| Area | Latest recorded delivery evidence | Remaining supported acceptance or implementation |
| --- | --- | --- |
| Context | [N0 stock probes](../evidence/core-delivery.md#progress-alignment-and-n0-repository-probes), [N1/N2](../evidence/core-delivery.md#n1n2-read-only-planning-search-and-recovery) source and [N5a](../evidence/core-delivery.md#n5a-read-only-reporting) read-only reporting. N1 is library-only; N2 still has custom read paths. | Desktop ACC-CORE-01; CTX-QUERY-01 and CTX-PLAN-01 exit criteria are in the roadmap. No custom writer. |
| Memory | Pins, scoped hybrid retrieval, approvals, [owner checkpoint reads](../evidence/core-delivery.md#memory-continuity-read-contract) and [checkpoint discovery](../evidence/core-delivery.md#strict-auxiliary-call-suppression-and-checkpoint-discovery). [Async search](../evidence/compute-memory.md#memory-production-async-search-shadow-first) is opt-in, shadow-only. | ACC-CORE-01 and MEM-SCOPE-01 (cwd-less global pins and scope reporting). Automatic writes remain opt-in. |
| Model Routing | Strict/alias/preferred selection and execution evidence, including [strict Jev suppression](../evidence/core-delivery.md#strict-auxiliary-call-suppression-and-checkpoint-discovery). | ACC-CORE-01 actual Desktop child execution. Representative live policy quality remains unmeasured; keep current weights. |
| Observability | Native-event capture, reliability, traces, workflow advice and [OBS-USAGE-01](../evidence/core-delivery.md#usage-summary-tool-obs-usage-01). Decision-cost coverage remains open (OBS-COST-01). | ACC-CORE-01 matched-window/Desktop acceptance; three Trace failures versus eleven session attempts in the [weekly sample](operations.md#weekly-follow-up) remain unreconciled. |
| Airtable and Model Provider | [15 December synthetic checks](../evidence/core-delivery.md#source-and-documentation-verification): 35/35 and 19/19 respectively. | ACC-CONN-01 configured namespace/removal and provider credential, catalog and redaction evidence. No feature work. |
| Shared UI | [Supported metrics, drawers, Routing filters and mismatch behavior](../evidence/core-delivery.md#supported-ui-review-and-delivery) have source evidence. | Actual Desktop keyboard, IME, zoom, locale, width, denial and request-volume acceptance remain open. |
| Compute profiling | [CMP-00](../evidence/compute-memory.md#cmp-00-current-javascript-and-sqlite-profiling) and [CMP-00A follow-ups](../evidence/compute-memory.md#cmp-00a-memory-search-attribution) delivered profiling and SQL remedies. | No native candidate is admitted. [Memory attribution](compute-engine-proposal.md#measured-decision-16-december) links the exact parity, worker and rejected approximation evidence. |

## Detailed evidence

| Retrieve when needed | Evidence |
| --- | --- |
| RC1/RC2 release, integration and rollback history | [Six-plugin baseline](../evidence/core-delivery.md#six-plugin-verification-baseline), [verification and rollback](../evidence/core-delivery.md#verification-and-rollback), [historical phase mapping](../evidence/core-delivery.md#historical-integration-phase-mapping) |
| Native ownership, negative controls, replay and read-only delivery | [Core delivery records](../evidence/core-delivery.md#progress-alignment-and-n0-repository-probes); the [native guide](native-compression-engine.md#decision-and-evidence) links individual cases |
| Memory scale, experimental storage, async and recall | [Compute and Memory records](../evidence/compute-memory.md), with linked JSON reports in `docs/evidence/` |
| Scope and procedure for a new acceptance run | [Roadmap exit criteria](../roadmap.md#next-development-batch) and [verification procedures](../development.md#choose-the-checks); dated runs do not supersede either |

### Installed SDK compatibility · 17 December 2026

Base `05c1580a44321098e7f5be8869f1c8bf4262c739`, before docs edits; shell Node `v26.5.0`, installed Desktop and `dsh-tools` `0.3.0-rc.3`. `DSH_EXPECTED_VERSION=0.3.0-rc.3 node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs sdk` passed with no skips: six manifests accepted individually and together without exemptions (1/1 test); 23 output schemas, 14 routes, six owner/guest probes, synthetic save/search/update, Context SDK and exact 65/65 zstd JSONL reopen recovery, Memory approval and Observability smoke passed. The stock whole-surface negative control still shortened one failed and two recent results. No production profile, live Desktop, provider, native E01–E18 or full RC3 release acceptance was exercised.

### RC3 release verification · 17 December 2026

Base `05c1580a44321098e7f5be8869f1c8bf4262c739` with the documentation and checker refactor and the RC3 compatibility-pin change; shell Node `v26.5.0`, installed Desktop and `dsh-tools` `0.3.0-rc.3`. `DSH_EXPECTED_VERSION=0.3.0-rc.3 node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs release` passed. The repository suite passed 629 tests with no skips. The six isolated packages passed 572 tests with one intentional Observability lifecycle skip; the Context sibling-envelope case was excluded from isolation. Both cases passed in the repository suite. Documentation, plan, pack metadata, temporary profile composition for all six bundles, and installed SDK probes (23 schemas, 14 routes, and exact 65/65 Context reopen recovery) passed. No live Desktop, provider, or full native E01–E18 acceptance was exercised.
