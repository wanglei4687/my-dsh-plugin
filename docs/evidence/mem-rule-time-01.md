# MEM-RULE-TIME-01 · effective rule correctness

**Status:** Corrected and independently accepted at source scope, regressions passing. The corrected source identity below pins the exact reviewed `storage-sqlite.js` content plus the task base; the implementation register records the task commit after integration.

**Task base (old behavior):** detached worktree `.worktrees/MEM-RULE-TIME-01`, HEAD `86e8a123900064b6912313f85926f31ba2db1d95`.
**Original finding baseline:** `a7dd537beb4fe6b78de3d2e3d65b62201572f10c` — the merge that froze the MEM-ANSWER-01 pilot, whose [report](../../dsh-memory/eval/mem-answer-01-report.md) recorded "4/4 expired-interval directives also returned a value".
**Node:** v26.5.0.

## Admitted semantics

For both `rules()` and `pinnedRules()`, resolve the existing archive/TTL-visible full-directive precedence first (project over global; within one scope pinned over unpinned; ties to the newest ID), then test only the selected winner's current effective applicability:

- Undated rows (no `dsh_memory_intervals` rows) remain applicable.
- Dated rows need some half-open interval with `from <= now` and (`to IS NULL` or `now < to`).
- Archive/TTL expiry remains a distinct visibility condition (unchanged `active` predicate).
- An inapplicable winner suppresses the key fail-closed: no global, older or lower-precedence fallback.
- Historical `asOf` behavior is unchanged.

This reuses the exact-fact current-applicability predicate verbatim; no write path, schema, migration, ranking, query instruction, embedding profile, threshold or configuration change.

## Old-versus-corrected reproduction (four frozen expired-interval cases)

Fixture (the four expired-interval keyed directives frozen by MEM-ANSWER-01, effective `[2023-01-01T00:00:00.000Z, 2024-01-01T00:00:00.000Z)`):

| Id | Scope | Key | Value |
| --- | --- | --- | --- |
| `az-firing-stale` | project `alpha` | `pottery.firing_day` | `每周五晚烧窑` |
| `gc-kite-paint-stale` | global | `kite.paint_day` | `每周六下午补漆` |
| `ge-seed-sort-stale` | global | `seedlib.sorting_day` | `every Tuesday morning` |
| `be-bike-stale` | project `beta` | `bikebrake.parts_order` | `every first Monday` |

**Old behavior (base `86e8a123`).** Reproduced by materializing the base storage (`git show 86e8a123:dsh-memory/storage-sqlite.js`) into a disposable directory and seeding the same four records; a keyed `rules()` returned all four:

```json
{ "pottery.firing_day": ["project:每周五晚烧窑"],
  "kite.paint_day":     ["global:每周六下午补漆"],
  "seedlib.sorting_day": ["global:every Tuesday morning"],
  "bikebrake.parts_order": ["project:every first Monday"] }
```

**Corrected behavior.** `node dsh-memory/eval/mem-rule-time-01.mjs`:

```json
{ "fixtureSha256": "bd993846cd21545adda584b4c5da83f22c758321a74f67e66e588556b2ac78b9",
  "expiredCaseCount": 4, "returnedCount": 0, "suppressedCount": 4,
  "byKey": { "pottery.firing_day": {"returned": false, "value": null},
             "kite.paint_day":     {"returned": false, "value": null},
             "seedlib.sorting_day": {"returned": false, "value": null},
             "bikebrake.parts_order": {"returned": false, "value": null} } }
```

## Identity

| Artifact | Identity |
| --- | --- |
| Corrected `dsh-memory/storage-sqlite.js` | SHA-256 `a3af119de52f2238513018ef40710c8c70b8a0e9c2abe08f2e75eeb37812ce09` |
| Runner `dsh-memory/eval/mem-rule-time-01.mjs` | SHA-256 `6dad8b31a03e2d2030a60f8c46e72b69fc2e18fc002cdcc596d256f0830c7496` |
| Eval tests `dsh-memory/eval/mem-rule-time-01.test.mjs` | SHA-256 `dec6a66b36ae36543afbfe57aa8c8da8e3d854f177ae6b8f14efb3888398cb22` |
| Routine boundary vectors `dsh-memory/eval/mem-rule-time-01-boundaries.json` | SHA-256 `8a07e6ecdcdb363b194361b1ef1666d6ab0cfd8bee9a22097f10ef7f54145046` |
| Storage regressions `dsh-memory/test-memory-policy.mjs` | SHA-256 `af7b6c587aaf69a3068727290d150955fb5a7d68701bafeaa5ad3fa308a625d1` |
| Fixture (four cases + frozen interval) | SHA-256 `bd993846cd21545adda584b4c5da83f22c758321a74f67e66e588556b2ac78b9` |
| Frozen MEM-ANSWER-01 assets | unchanged (report `f5f8e56`/`a7dd537` content; corpus/protocol/runner/manifest SHAs pinned by `mem-answer-01.test.mjs` still pass) |

The single tiny-fixture expectation change is `staleRuleEmissions` 1 → 0 in `dsh-memory/eval/mem-answer-01.test.mjs` (SHA-256 after change `48353e6ab692517a73fe38d69c315c9d1847677b58251785bf0c92128faaf875`); the exact-rule 2/2 control (`rulesExactDen`/`rulesExact` both `2`) is retained. The frozen runner leaves `staleRuleEmissions` absent rather than zero when there is no emission, so the assertion is written `staleRuleEmissions ?? 0 === 0` to preserve the 1→0 expectation without editing the frozen runner.

## Zero-embedding coverage

`mem-rule-time-01.test.mjs` mocks `globalThis.fetch` to throw and asserts `fetch.mock.callCount() === 0` across the reproduction, and the storage regressions assert `fetch.mock.callCount() === 2` for exactly the two seeded saves on the adapter/projection test (no read-path provider call). `rules()`, `pinnedRules()`, the keyed adapter read and the pinned prompt projection perform no embedding.

## Regression coverage

- Four frozen expired-interval cases (project + global) suppressed by `rules()` and keyed reads.
- Future-only, closed, open, multiple-interval (via `updateEffective`) and undated applicability.
- Exact half-open `from == now` (inclusive) and `to == now` (exclusive) boundaries.
- Archived and TTL-expired stay distinct from effective inapplicability.
- Expired-project suppresses current-global (no fallback); global-only scope unaffected.
- Pin and newest-ID precedence with an inapplicable winner suppress the key (no lower-precedence fallback).
- Supersession (expired successor) and restore/rollback (reopens from now) applicability.
- `pinnedRules()` suppresses expired-interval pinned directives; open/undated pins still deliver.
- Explicit keyed adapter read (`intent: "rules"` + key) and automatic pinned prompt projection omit expired rules.
- DeepSeek Flash supplied seven deterministic routine vectors with 31 steps and 38 checks, including half-open boundaries, multiple intervals, archive/TTL visibility and no global/older/lower-pin fallback.

## Commands and results

- `node --test dsh-memory/test-memory-policy.mjs` → 64/64 pass (54 baseline + 10 new MEM-RULE-TIME-01).
- `node --test dsh-memory/eval/mem-rule-time-01.test.mjs` → 12/12 pass (5 top-level tests plus 7 vector subtests).
- `node --test dsh-memory/eval/mem-answer-01.test.mjs` → 6/6 pass (staleRuleEmissions now 0, exact-rule 2/2 retained).
- `node --test dsh-memory/eval/*.test.mjs` → 58/58 pass, zero skipped.
- `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs memory` → 134/134 pass, zero skipped.
- `node scripts/release-matrix.mjs memory` → PASS, 134/134 isolated tests.
- `node dsh-memory/eval/mem-rule-time-01.mjs` → returnedCount 0, suppressedCount 4 (above).
- `git diff --check` → clean.

## Remaining acceptance

Fresh DeepSeek V4 Pro independent review returned ACCEPT with no code defects and no unresolved P0/P1. Its documentation findings requested the corrected 12/12 count and current eval-test hash, plus the boundary-fixture identity; all three are resolved above. Serialized integration into `main` remains for the lead; the MEM-ANSWER-01 decision stays HOLD and its frozen assets are unchanged.
