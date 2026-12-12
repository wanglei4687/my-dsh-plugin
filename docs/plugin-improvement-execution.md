# Plugin Improvement Execution Ledger

This ledger records execution evidence for `plugin-improvement-plan.md`; it does not replace that plan.

Last updated: 2026-12-12 (Asia/Shanghai)

## Phase 7 verification · 2026-12-12

The earlier work-item table below records the interrupted run. Its review states are historical. The following checks apply to the current source tree.

| Scope | Result |
| --- | --- |
| G1–G3, G6, G9 | Workflow totals, peak concurrency, advisory budgets, repeated calls, retry starts, owner panel and caller-bound status tool implemented. Synthetic backend and bilingual VM checks passed. |
| G4–G5 | Project checkpoint tool with revision checks, compact handoff, explicit deletion and automatic-operation controls passed project and conflict tests. Resume requires a lead to verify evidence. |
| G7–G8, G10 | Prior-work evidence, optional service timeout, locality guidance and history comparison implemented. No automatic policy changes. |
| Repository regression | 389 passed, zero failed or skipped. Memory 65, Routing 177, Observability 110, shared UI 7 and E1 30. |
| Isolated matrix | Memory 65 passed, Routing 177 passed, Observability 109 passed with the combined lifecycle test skipped. The combined test passed in the repository suite. Package dry runs passed. |
| Regression fixes | The strict endpoint fixture now distinguishes an eligible fallback from a below-tier candidate. The selector retains its hard constraints. Published locale dictionaries match both inline dictionaries. Native SQLite platform files are present in the isolated fixture. |
| Remaining evidence | Installed Desktop layout, host tool registration, live restart, real provider quality, independent Phase 7 review and full migration/rollback rehearsal remain open. |

Read-only aggregate comparison and disposable event replay agreed on 15 sessions, 2,373 attempts, 2,361 responses, 2,755 tools, 210,098,163 tokens and six simultaneous child turns at peak. Raw retry-start events yielded 11 retries. Legacy stored spans do not contain this evidence. A child had an unfinished second turn. The run cannot be treated as fully completed. No live database was changed. See the [operator guide](plugins/workflow-governance.md) for limits and rollback.

## Baseline

| Suite | Result |
| --- | --- |
| Memory | 29 passed, 0 failed |
| Model Routing | 124 passed, 0 failed |
| Observability | 52 passed, 0 failed |
| Shared UI | 4 passed, 0 failed |
| Three clients combined | 37 passed, 0 failed (includes shared UI tests) |

Pre-existing documentation edits in `docs/README.md`, `docs/plugins/model-routing.md`, and the untracked planning/research documents are preserved. No live profile, provider, configuration, or database has been changed.

## Historical work items

| Item | Owner | Dependencies | Status | Tests and evidence | Review and blockers |
| --- | --- | --- | --- | --- | --- |
| R1 | `routing-r1-r2`; integration: lead | V2 selector | Implemented; independent review running | Full Routing suite reported 160/160, including inferred routine/complex edit, override, fallback, role, shadow and replay fixtures | Fresh reviewer checking classifier and binding semantics |
| R2 | `routing-r1-r2`; integration: lead | V2 persistence | Implemented; independent review running | Locality provenance, null decisions, legacy Unknown and dispatch distinctions included in 160/160 report | Fresh reviewer checking exact `diagnostics` contract and same-snapshot projections |
| M1 | `memory-m1-m5` | Activity store and status routes | Implemented; independent review running | Owner reports cross-session/owner/web invalidation, archive/edit/expiry and bounded-cache regressions in the combined Memory suite | Fresh reviewer must independently verify deletion, failure and restart cases |
| M2 | `memory-m1-m5` | Memory Store | Implemented; independent review running | Owner reports synchronous exact-text preflight, transactional recheck, zero-provider replay and predecessor rollback fixtures | Fresh reviewer checking call ordering, races and model binding |
| M3 | `memory-m1-m5` | M2 store boundary | Implemented; independent review running | Owner reports v4 keyed directives, project/global precedence, explicit pin provenance and migration fixtures | Fresh reviewer checking ambiguity, rollback and concurrent replacement |
| M4 | `memory-m1-m5` | M3 directives | Implemented at pre-step model-input projection; review running | Synthetic capture reproduces host assemble/render/project contract, concurrent repositories, last-pin removal and disabled recall | Real installed Desktop application of generated content remains unverified |
| M5 | `memory-m1-m5` | M2/M3; M4 integration | Implemented; independent review running | Owner reports v5 evidence/entities/intervals and a deterministic 100-case bilingual evaluation with all synthetic thresholds passing | Fresh reviewer checking ACL/migrations and evaluation validity; live semantic/provider quality remains unverified |
| O1 | `observability-o1-o3` | Trace projector | Corrected; independent P1 re-review running | Owner reports 55 backend tests after correlation, normalization, ownership and bounded-cleanup fixes | Re-review must confirm prior P1 findings closed; UI integration remains separate |
| O2 | `observability-o1-o3` | Producer/ingest boundary | Corrected; independent P1 re-review running | Real producer/ingest schema, pre-admission validation, diagnostics and fault-isolation fixtures included in backend suite | Re-review checking session/trace binding and metadata-only deny behavior |
| O3 | `observability-o1-o3` | O2, M4 and R3 feedback contracts | Corrected; independent P1 re-review running | Metadata v1 retained; reader-first additive v2 context/delivery events, bounded mixed-version fixtures, freshness and default-v1 writer reported | Re-review checking coverage bounds, cost groups/currencies and verified-use semantics; no payload endpoint is required |
| U1 | `ui-u1-u7` | Trace client | Implemented; independent review running | Deferred 401/403 responses, rerenders, cache/pending invalidation and fresh-retry behavior tests included in 66 client tests | Reviewer checking that no run metadata/copy/span survives; real host remains unverified |
| U2 | `ui-u1-u7` | Observability client state | Implemented; independent review running | Filter identity and refresh generation separate rows/cursors/metrics; delayed prior response fixtures included | Reviewer checking visible state transitions |
| U3 | `ui-u1-u7` | M1 activity responses | Implemented; independent review running | Selected-id/latest-row/edit/delete/archive/filter/denial/focus regressions included in 18 Memory client tests | Real-host focus and deleted-row integration remain unverified |
| U4 | `ui-u1-u7` | Routing client state | Implemented; independent review running | Separate decision/event empty states preserve active filters and Clear filters | Reviewer checking zero routes/activity/matches/denial |
| U5 | `ui-u1-u7` | M1/M3 and R2 fields | Implemented; independent review running | Specific-project selection, disambiguated labels, matched/loaded/total, partial misses and first actionable rejection implemented | Backend contract integration and object-safe/legacy Unknown rendering under review |
| U6 | `ui-u1-u7` | Enriched trace list | Implemented; independent review running | 100-run fixture reports two initial requests and zero per-row details; terminal list 8s, running 10s, hidden gate, manual list+cost Refresh and stale cost state included | Reviewer checking fake-clock/request counts; real browser network trace remains unverified |
| U7 | `ui-u1-u7` | Shared UI kit | Implemented; independent review running | Canonical and three inline copies synchronized; measured container widths, 672 px drawer breakpoint, nested Escape, IME guard, focus and 36 px targets have synthetic coverage | 360/768/900/1120 real Desktop layout, focus and physical IME remain unverified |
| R3 | `routing-r3`; integration: lead | R1/R2 | Implemented; independent review running | 14 focused tests plus reproducible synthetic benchmark; 5 candidates, 3,000 selection rounds and recorded/static/learn replay | No live quality evidence; reviewer checking health taxonomy, retry/probe and independent-verdict gates |
| E1 | `experiments-e1`; integration: lead | M5/R3/O3 contracts for final comparison | Synthetic evaluation complete; independent P1 re-review passed | 30/30 tests; deterministic 36-record/17-scenario/42-query matrix. Heldout one-hop evidence=0.875, task=0.909, p95 +6%; entity lookup and reranker regress; summary contamination/stale/unsupported remain unsafe | All prior P1 findings closed; zero-evidence splits now null/NA. Synthetic proxies only: M5 quality gates and production readiness are not met; no experiment was enabled |

## Historical review and release gates

- Fresh read-only reviews have run for Observability and E1; their confirmed findings are being corrected. Fresh Routing and interaction-design reviews are running. Memory review and post-fix P0/P1 re-reviews remain pending.
- Final regression, migration/backup/rollback, independent-mount, `git diff --check`, and documentation acceptance remain pending.
- Real Desktop screenshots, screen reader, 200% zoom, physical IME, and live-provider performance/quality claims remain unverified unless explicit host evidence is later added.
