# MEM-ANSWER-01 · prospective offline answerability pilot (HOLD)

**Status: HOLD.** The frozen 57-query bilingual pilot was scored with synthetic deterministic vectors only. It exercises existing Memory contracts; it does not measure real-model relevance or establish a production answer policy. The freeze passed fresh independent methodology review before scoring. Corpus, protocol and runner were not modified after scoring.

**Baseline:** `f5f8e569927f19ddde6163d3ee6cffc4c75d7102` · worktree `.worktrees/MEM-ANSWER-01`.

## Frozen identity

| Input | SHA-256 |
| --- | --- |
| corpus `mem-answer-01-corpus.json` (57 queries / 64 records / 2 checkpoints) | `b7066f2cc1236423a51e4cb31eabf84c882e9a3aa3eeb7a018bc3b5b2a045d72` |
| protocol `mem-answer-01-protocol.md` | `d2f7b1b1beadb7aedeff5c97e3d49d05a27bfd1b5fd51d6b76f459f770813088` |
| runner/scorer `mem-answer-01.mjs` | `58a962ddb527ff9a5f831560236742f12850bb1edaec92ccc6183676508d7846` |
| dependency `eval-bilingual.mjs` (boot/makeSession + deterministic embed) | `411c1a209eb19fae954855d93c4cf5b1045ead0876ada85ca920934b7ede67bf` |
| seed order | `72fb3efc625282061d703c827d6e7a7f8bf0647b6024017dd99d7fbbb2983bbe` |

Embedding mode: deterministic synthetic backend (`deterministic-v1`, 64 dims); no remote
inference, no downloads, no live profile.

## Corrective fixes (pre-score)

- **Scope surface.** Q0 broad `memory_search` keeps `scope` absent when omitted (ordinary
  combined project+global), not defaulted to `project`. Leakage is checked against a
  per-surface whitelist mirroring storage semantics: broad omitted → project+global; rules
  scope=project → project+global (documented precedence); evidence links → may be global;
  fact exact → requested scope only (never global fallback). The `rules` exact arm now also
  requires `!asOf` (historical queries stay on the broad path). Both arms read `request` only.
- **Negative/exact accounting.** `unrelated.rejected` counts only a clean successful rejection
  (no error, no truncation/fallback, zero returned ids); a non-empty false return is reported
  separately as `returnedHits` (per-query any-hit). Tentative-emission counts require a known
  non-null Q0 projection (no optional-undefined leak). Exact fact/rules denominators include
  attempted arms that errored or abstained; `exactCorrect` is `null` when ineligible
  (`gold.exactValue` absent). Answer-bearing precision (`q0AnswerPrec5Num/Den`) is reported
  alongside recall and route-specific positives.
- **Validity gates.** `PRAGMA data_version` + canonical schema/row digest are read on the
  **same read-only SQLite connection held open** before→after the paired reads; the run fails
  closed on digest change, gateway violation, scope leak, or an unmapped result id (never
  silently dropped as "no hit").
- **Fairness & Context.** Q0/candidate arm order alternates per query (fixed, reproducible).
  Context overhead uses the actual tool `render` payload (chars/4) plus the tool's own
  `estimatedReturnedTokens`; embedding calls are reported per arm and separate from seed calls;
  wall-time p50/p95 per arm; errors and empty results are counted per arm separately.

## Evidence (deterministic mechanics only)

- `node --test dsh-memory/eval/mem-answer-01.test.mjs` → **6/6 pass** (tiny disjoint fixture:
  exact fact/rules correctness incl. a rules scope=project→global fallback, evidence support
  incl. a global source, combined scope-omitted Q0 returning a global row, zero leakage /
  unmapped / gateway violations, clean-empty vs false-return unrelated rejection, digest equal,
  deterministic reproducibility across two fresh fixtures, 57-query structural validation).
- `node dsh-memory/eval/mem-answer-01.mjs selftest` → digest equal, leakage 0, unmapped 0,
  gateway violations 0.
- `node dsh-memory/eval/mem-answer-01.mjs freeze` → manifest re-frozen (runner SHA above).
- `node dsh-memory/eval/mem-answer-01.mjs score` (no `--opt-in`) → `SCORE BLOCKED`, exit 2.

## Prospective pilot results

Reproduce with `node dsh-memory/eval/mem-answer-01.mjs score --opt-in=yes` from the checkout containing the freeze. Node v26.5.0, 20 December 2026. Both fresh disposable fixtures produced identical deterministic metrics (SHA-256 `b2d44dee48a2edf1727c3d2bb347c1af22e3c5534d292e9f0e67206cd8b527ba` over the first run's serialized `deterministic` object). Timing and SQLite timestamps are outside that equality check. No cross-project IDs or unmapped IDs, tool errors, scoring-time write attempts or committed changes were observed. Each read-only observer saw unchanged `data_version` and row/schema digest over its scoring interval.

Q0 returns **candidates**. Of its 237 returned slots, 17 were labeled answer-bearing; 17 of 34 answerable non-checkpoint queries had an answer-bearing hit in the first five (14/34 at rank one). A topical candidate does not count as support. Broad candidate requests use the same Q0 arm, so this pilot measures no separate change to broad ranking.

| Query → record language | All queries | Q0 answer-bearing precision@5 (slots) | Q0 answer-bearing recall@5 (queries) | Exact fact | Exact keyed rule |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chinese → Chinese | 16 | 8/67 | 8/10 | 3/3 | 2/2 |
| Chinese → English | 13 | 1/54 | 1/8 | 2/2 | 1/1 |
| English → Chinese | 13 | 0/55 | 0/8 | 2/2 | 1/1 |
| English → English | 15 | 8/61 | 8/8 | 2/2 | 2/2 |

| Query-side kind | Q0 answer-bearing precision@5 (slots) | Q0 answer-bearing recall@5 (queries) | Native structured result |
| --- | ---: | ---: | --- |
| Fact | 6/47 | 6/12 | 9/9 exact value, including explicit global/project keys |
| Directive | 4/50 | 4/6 | 6/6 current exact values; 4/4 expired-interval directives also returned a value |
| Experience | 2/2 | 2/4 | Explicit kind/entity retained Q0 discovery; no verified-answer claim |
| Summary | 1/20 | 1/4 | 4/4 matched supporting and contradicting link sets |
| Hypothesis | 3/20 | 3/4 | 4/4 matched supporting and contradicting link sets, not truth |
| Legacy/untyped and negatives | 1/98 | 1/4 | Broad recall retained |
| Checkpoint | — | — | 2/2 expected revisions matched; 1/1 stale revision identified separately |

On the same 15 eligible current fact/rule questions, structured lookup returned the exact expected value 15/15. The Q0 diagnostic projector emitted a tentative value on 4/15 and 2/15 exactly matched. Structured lookup received an explicit key and scope; this compares existing contracts, not semantic ranking. The current `rules()` path checks archive/expiry but not the separate effective interval, and returned values for all four expired-interval cases. A native keyed-rule response therefore does not establish date applicability. This package changes no rule lookup.

| Negative stratum | Q0 returned at least one hit | Included a labeled topical record | Q0 tentative value |
| --- | ---: | ---: | ---: |
| Missing attribute | 4/4 | 2/4 | 3/4 |
| Topical, no answer | 4/4 | 2/4 | 1/4 |
| Unrelated | 4/4 (0/4 rejected) | 0/4 | 3/4 |
| Conflicting evidence | 4/4 | 2/4 | 1/4 |
| Stale (excludes the separate checkpoint) | 4/4 | 2/4 | 0/4 |

| Route | Queries | p50 / p95 ms, first fixture | Query embeddings | Native estimated returned tokens (coverage) |
| --- | ---: | ---: | ---: | --- |
| Q0 | 54 | 6.18 / 7.49 | 54 | 6,008 (54/54) |
| Exact fact | 9 | 0.06 / 3.26 | 0 | 191 (9/9) |
| Keyed rule | 10 | 0.05 / 3.47 | 0 | Unmeasured |
| Evidence | 8 | 3.06 / 3.57 | 0 | Unmeasured |
| Checkpoint | 3 | 3.25 / 3.29 | 0 | Unmeasured |

Seeding used 64 mock embeddings per fixture, outside query counts. Context numbers are native payload estimates, not exact tokens. The synthetic harness did not expose independent rendered-payload measurements; their absence is not zero overhead. The displayed wall times include local tool/SQLite work and are not provider latency.

The pilot is below the confirmation gate of 40 cases per direction (at least 160 plus checkpoint cases). The failures distinguish unrelated hits, topical results, unsupported tentative values and missing date applicability, but do not establish generalization, non-inferiority, or a safe policy change. No Qwen3 replay, global threshold sweep or new prefix comparison was performed.

## Limitations

- Synthetic deterministic vectors only: **no live `qwen3-embedding:0.6b` replay**.
- Cross-project leakage detection relies on the seeder's id→project mapping; returned rows
  carry `scope` but not a project key.
- The deterministic stub's minScore=0.3 baseline yields spurious non-empty results for some
  off-topic queries, so the clean-empty rejection path is exercised by a forced-empty probe
  query in the tiny fixture (scoring mechanism, not retrieval quality).
- No paraphrase-duplication guarantee: zero normalized exact duplicates vs prior corpora were
  confirmed, but absence of a paraphrase guarantee stays explicit.
