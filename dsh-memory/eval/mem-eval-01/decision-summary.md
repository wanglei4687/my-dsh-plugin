# MEM-EVAL-01 real embedding evaluation — decision summary

- **Evaluation:** MEM-EVAL-01 (real embedding evaluation), worktree `.worktrees/MEM-EVAL-01`, base `450be7f1581a8980e495dd0ba8df2f7afe64967f`.
- **Frozen manifest:** [archived manifest](manifest-archived.json), SHA-256 `ee267d3836ef5a8a29d2e157638f0a6f2d0018995a02cd43577047dbb439c352`.
- **Held-out corpus:** [corpus.heldout.json](corpus.heldout.json), SHA-256 `e2f889eb92aef94c7f53634c2af49e2977dc25414c43ff6915da861b30cf60ec`.
- **Development corpus:** [corpus.development.json](corpus.development.json), SHA-256 `4f3955b1ebfb7066b3c64bfb3ab262169ddc5ef75caa3e49700443f4b3ed9715`.
- **Real report identity:** [mem-eval-01-real-report-v1.json](mem-eval-01-real-report-v1.json) SHA-256 `b0f49923dcad448d0955c1379541d2e76ce224a172725bb51599e3670bf5b800`; [mem-eval-01-real-report-v1.md](mem-eval-01-real-report-v1.md) SHA-256 `73304aafc6b69d7974e512e23a6ca53fbe8c6e73c039670eececada1370ec790`; generated `2026-12-19T08:41:28.230Z`; schema `mem-query-01-report-v1`.
- **Compact evidence:** [evidence.json](evidence.json) records hashes, real report identity, provider vectors/timings, and the frozen-gate failures.
- **Scope:** no production source, live profile, production database, model pull, remote provider, or exact-fact/rule lookup path changed.

The [current manifest](manifest.json) pins the updated runner and backend for future runs. The archived report used the original harness at commit `d49c27d`.

## Decision: HOLD — real provider evidence completed; frozen gate failed

**Real local Ollama replay completed successfully** (exit 0). The restored model `qwen3-embedding:0.6b` has digest `ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d`, verified before and after the run. Validity: `overall=true` (manifest, corpus, splits, runs, provider digest all ok); **18 runs, 18 valid**; all three profiles `qwen3-legacy`, `qwen3`, `qwen3-256` evaluated across Q0–Q4 plus bounded Q5-decision-v1 on the held-out split. The real report used `582` unique provider vectors (`1746` input requests, `146` batches, batch time sum `16.29 s`). Replay ranking latency (not inference latency): p50 `3.68–8.91 ms`, p95 `4.48–22.18 ms`; live inference latency was not measured.

**No candidate variant met the frozen promotion gate.** Exact Top-1 regressions vs same-profile Q0 (recall@5 is ~100% everywhere; answer precision@5 is ~20%; absent rejection improved to 18.3–20.0% but does not offset positive regressions):

- **qwen3-legacy and qwen3** (identical gate outcomes): Q1 — zh-to-en −3.3 pp, type fact −5.0 pp, type troubleshooting −5.0 pp; Q2 — zh-to-zh −3.3 pp, type troubleshooting −5.0 pp; Q3 — type troubleshooting −5.0 pp; Q4 — zh-to-zh −3.3 pp, type troubleshooting −10.0 pp.
- **qwen3-256**: Q1 — zh-to-en −3.3 pp, type fact −5.0 pp, type constraint −4.2 pp, type task_context −6.3 pp; Q2 — zh-to-zh −3.3 pp, en-to-en −3.3 pp, type constraint −4.2 pp, type task_context −6.3 pp; Q3 — zh-to-zh/zh-to-en/en-to-en −3.3 pp, type constraint −4.2 pp, type task_context −6.3 pp; Q4 — zh-to-zh −3.3 pp, en-to-en −3.3 pp.
- **Conclusion:** "No candidate variant met the frozen promotion gate." Decision remains **HOLD**; criteria were not relaxed and no automatic promotion/default change is allowed.

## Held-out coverage (per direction)

| Direction | Positive | Absent (missing / topical / unrelated) | Positive kinds (fact / pref / constraint / decision / troubleshooting / task_context) |
| --- | --- | --- | --- |
| zh→zh | 30 | 15 (5 / 5 / 5) | 5 / 5 / 6 / 5 / 5 / 4 |
| zh→en | 30 | 15 (5 / 5 / 5) | 5 / 5 / 6 / 5 / 5 / 4 |
| en→zh | 30 | 15 (5 / 5 / 5) | 5 / 5 / 6 / 5 / 5 / 4 |
| en→en | 30 | 15 (5 / 5 / 5) | 5 / 5 / 6 / 5 / 5 / 4 |

Totals: 45 scenarios, 122 records, 180 queries, 56 distractors, 54 near-duplicates; 20 explicit `project_decision` queries for bounded Q5. Split hygiene: no scenario/fixture/query identifier overlap, no exact query-text overlap, max record 4-gram Jaccard across splits 0.178; paraphrases/translations stay within one split; development fixture data unchanged (version label only).

## Real held-out performance

`qwen3-legacy` and `qwen3` produce identical rows below (same document representation under query-prefix override). Q5 rows use its bounded 20-query explicit-decision subset.

| Profile | Variant | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer prec@5 | Absent rejection |
| --- | --- | --- | --- | --- | --- | --- | --- |
| qwen3-legacy | Q0 | 88/120 | 120/120 | 0.8632 | 120/120 | 120/600 | 8/60 |
| qwen3-legacy | Q1 | 89/120 | 120/120 | 0.8674 | 120/120 | 120/600 | 11/60 |
| qwen3-legacy | Q2 | 90/120 | 120/120 | 0.8729 | 120/120 | 120/600 | 12/60 |
| qwen3-legacy | Q3 | 90/120 | 120/120 | 0.8715 | 120/120 | 120/600 | 12/60 |
| qwen3-legacy | Q4 | 89/120 | 120/120 | 0.8688 | 120/120 | 120/600 | 11/60 |
| qwen3-legacy | Q5 | 19/20 | 20/20 | 0.9750 | 20/20 | 20/100 | 0/0 |
| qwen3 | Q0 | 88/120 | 120/120 | 0.8632 | 120/120 | 120/600 | 8/60 |
| qwen3 | Q1 | 89/120 | 120/120 | 0.8674 | 120/120 | 120/600 | 11/60 |
| qwen3 | Q2 | 90/120 | 120/120 | 0.8729 | 120/120 | 120/600 | 12/60 |
| qwen3 | Q3 | 90/120 | 120/120 | 0.8715 | 120/120 | 120/600 | 12/60 |
| qwen3 | Q4 | 89/120 | 120/120 | 0.8688 | 120/120 | 120/600 | 11/60 |
| qwen3 | Q5 | 19/20 | 20/20 | 0.9750 | 20/20 | 20/100 | 0/0 |
| qwen3-256 | Q0 | 91/120 | 119/120 | 0.8729 | 119/120 | 119/600 | 3/60 |
| qwen3-256 | Q1 | 91/120 | 120/120 | 0.8778 | 120/120 | 120/600 | 12/60 |
| qwen3-256 | Q2 | 90/120 | 120/120 | 0.8750 | 120/120 | 120/600 | 11/60 |
| qwen3-256 | Q3 | 89/120 | 120/120 | 0.8694 | 120/120 | 120/600 | 12/60 |
| qwen3-256 | Q4 | 92/120 | 120/120 | 0.8833 | 120/120 | 120/600 | 12/60 |
| qwen3-256 | Q5 | 19/20 | 20/20 | 0.9750 | 20/20 | 20/100 | 0/0 |

The best overall Top-1 is `qwen3-256` Q4 (`92/120`), but Q4 still fails the frozen no-regression gate on `qwen3-256` (zh-to-zh and en-to-en Top-1 each −3.3 pp) and on the legacy/qwen3 profiles. Query-instruction overhead is unchanged: Q0 0, Q1 20, Q2 19, Q3 41, Q4 13, Q5-decision-v1 27 rough tokens.

The earlier deterministic synthetic fixture run remains in `evidence.json` only as harness-regression history; it is `synthetic-regression-only` and is not real quality evidence. The real report above is the canonical quality artifact.

## Interpretation limits

Top-1 measures relevance. An answer-bearing hit has a separate label. Some near-duplicates differ only in a value such as a backup time or renewal period, with little context for choosing between them. These cases limit conclusions about semantic quality. The frozen corpus and gates remain the basis of the decision.

## MEM-RECALL-01

See [mem-recall-01-requirements.md](mem-recall-01-requirements.md) for bounded requirements and candidate policies (proposal only; no production change). Independent review confirmed HOLD. MEM-RECALL-01 requires separate admission.
