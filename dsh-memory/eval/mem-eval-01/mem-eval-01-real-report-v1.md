# MEM-QUERY-01 query-instruction recall evaluation

- Generated: 2026-12-19T08:41:28.230Z
- Backend: `ollama-replay`
- Evidence class: real-model-batched-vector-replay (rankings real; replay latency is not inference latency)
- Decision: **hold** (candidate-for-separate-review is not a production promotion)
- Git revision: 450be7f1581a8980e495dd0ba8df2f7afe64967f (working tree dirty)
- Report schema: `mem-query-01-report-v1`; suite: `MEM-QUERY-01`; report version: `mem-query-01-report-v1`

> This is an evaluation artifact. Deterministic vectors exercise only the synthetic regression path and do not measure semantic quality. A decision of `hold` preserves Q0 and all current production defaults.

## Validity

- Overall validity: **true**
- manifestHashes: ok
- corpusValidation: ok
- splitDisjointness: ok
- runs: ok
- reproducibility: ok
- providerDigest: ok

## Decision

**hold**

- Q1 on qwen3 does not meet the frozen gate: zh-to-en: top1 -3.3 pp; type fact: top1 -5.0 pp; type troubleshooting: top1 -5.0 pp
- Q2 on qwen3 does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; type troubleshooting: top1 -5.0 pp
- Q3 on qwen3 does not meet the frozen gate: type troubleshooting: top1 -5.0 pp
- Q4 on qwen3 does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; type troubleshooting: top1 -10.0 pp
- Q1 on qwen3-256 does not meet the frozen gate: zh-to-en: top1 -3.3 pp; type fact: top1 -5.0 pp; type constraint: top1 -4.2 pp; type task_context: top1 -6.3 pp
- Q2 on qwen3-256 does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; en-to-en: top1 -3.3 pp; type constraint: top1 -4.2 pp; type task_context: top1 -6.3 pp
- Q3 on qwen3-256 does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; zh-to-en: top1 -3.3 pp; en-to-en: top1 -3.3 pp; type constraint: top1 -4.2 pp; type task_context: top1 -6.3 pp
- Q4 on qwen3-256 does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; en-to-en: top1 -3.3 pp
- Q1 on qwen3-legacy does not meet the frozen gate: zh-to-en: top1 -3.3 pp; type fact: top1 -5.0 pp; type troubleshooting: top1 -5.0 pp
- Q2 on qwen3-legacy does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; type troubleshooting: top1 -5.0 pp
- Q3 on qwen3-legacy does not meet the frozen gate: type troubleshooting: top1 -5.0 pp
- Q4 on qwen3-legacy does not meet the frozen gate: zh-to-zh: top1 -3.3 pp; type troubleshooting: top1 -10.0 pp
- No candidate variant met the frozen promotion gate.

## Frozen corpus counts

| Split | Direction | Positive | Absent | Absent kinds (missing / topical / unrelated) | Positive types |
| --- | --- | --- | --- | --- | --- |
| development | zh-to-zh | 8 | 4 | 2 / 1 / 1 | fact:2 preference:1 constraint:2 decision:1 troubleshooting:1 task_context:1 |
| development | zh-to-en | 8 | 4 | 2 / 1 / 1 | fact:2 preference:1 constraint:2 decision:1 troubleshooting:1 task_context:1 |
| development | en-to-zh | 8 | 4 | 2 / 1 / 1 | fact:2 preference:1 constraint:2 decision:1 troubleshooting:1 task_context:1 |
| development | en-to-en | 8 | 4 | 2 / 1 / 1 | fact:2 preference:1 constraint:2 decision:1 troubleshooting:1 task_context:1 |
| heldout | zh-to-zh | 30 | 15 | 5 / 5 / 5 | fact:5 preference:5 constraint:6 decision:5 troubleshooting:5 task_context:4 |
| heldout | zh-to-en | 30 | 15 | 5 / 5 / 5 | fact:5 preference:5 constraint:6 decision:5 troubleshooting:5 task_context:4 |
| heldout | en-to-zh | 30 | 15 | 5 / 5 / 5 | fact:5 preference:5 constraint:6 decision:5 troubleshooting:5 task_context:4 |
| heldout | en-to-en | 30 | 15 | 5 / 5 / 5 | fact:5 preference:5 constraint:6 decision:5 troubleshooting:5 task_context:4 |

Records/scenarios/queries — development: 38 records, 12 scenarios, 48 queries; held-out: 122 records, 45 scenarios, 180 queries.

## Query-instruction variants

| ID | Role | Status | Requires purpose | UTF-16 / code points / rough tokens | Prefix SHA-256 | Prefix |
| --- | --- | --- | --- | --- | --- | --- |
| Q0 | control | control | — | 0 / 0 / 0 | e3b0c44298fc1c14… | "" |
| Q1 | current | candidate | — | 78 / 78 / 20 | 2fc1bbd55a6435e1… | "Instruct: Retrieve relevant project memories and engineering decisions\nQuery: " |
| Q2 | general | candidate | — | 75 / 75 / 19 | 78edb1ce6e929b8a… | "Instruct: Retrieve stored memories relevant to answering the query.\nQuery: " |
| Q3 | answer-focused | candidate | — | 163 / 163 / 41 | 41475513bce08b88… | "Instruct: Retrieve memories that contain information needed to answer the query, including facts, preferences, decisions, constraints and past experiences.\nQuery: " |
| Q4 | chinese-instruction | candidate | — | 51 / 51 / 13 | b9bcaf09523e8822… | "Instruct: 检索能够回答查询的相关记忆，包括事实、偏好、决策、约束和历史经验。\nQuery: " |
| Q5-decision-v1 | bounded-intent | bounded | project_decision | 106 / 106 / 27 | 6a4dc85a5034c2d3… | "Instruct: Retrieve applicable project decisions and their reasons relevant to answering the query.\nQuery: " |

Rough token overhead is `ceil(UTF-16 code units / 4)` and is not a tokenizer measurement. Code-point length is exact.

## Profiles

| Profile | Nominal model | Backend model | Digest | Digest kind | Raw / output dims | Normalize | Document prefix | Document vector revision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| qwen3-legacy | qwen3-embedding:0.6b | qwen3-embedding:0.6b | ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d | provider | 1024 / 1024 | false | "" | ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d |
| qwen3 | qwen3-embedding:0.6b | qwen3-embedding:0.6b | ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d | provider | 1024 / 1024 | false | "" | ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d |
| qwen3-256 | qwen3-embedding:0.6b | qwen3-embedding:0.6b | ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d | provider | 1024 / 256 | true | "" | profile-v1:5af605c4c4dffcde9d8d8defe63f7285aee3bb78b83c64c67341b7cb7724467a |

Variant prefixes replace the catalog query prefix; document prefixes, normalization, truncation and stored document identity are unchanged from each catalog profile (the deterministic backend substitutes synthetic vectors at the same raw dimension).

## Overall results

### heldout

| Profile | Variant | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 | Absent rejection | Primary query embeddings | Document embeddings | Search P50 ms | Search P95 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| qwen3-256 | Q0 | 120/60 | 91/120 (75.8%) | 119/120 (99.2%) | 0.8729 | 119/120 (99.2%) | 119/600 (19.8%) | 3/60 (5.0%) | 180 | 122 | 3.80 | 4.82 |
| qwen3-256 | Q1 | 120/60 | 91/120 (75.8%) | 120/120 (100.0%) | 0.8778 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 4.13 | 6.40 |
| qwen3-256 | Q2 | 120/60 | 90/120 (75.0%) | 120/120 (100.0%) | 0.8750 | 120/120 (100.0%) | 120/600 (20.0%) | 11/60 (18.3%) | 180 | 122 | 4.00 | 4.74 |
| qwen3-256 | Q3 | 120/60 | 89/120 (74.2%) | 120/120 (100.0%) | 0.8694 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 4.07 | 5.13 |
| qwen3-256 | Q4 | 120/60 | 92/120 (76.7%) | 120/120 (100.0%) | 0.8833 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 4.20 | 5.55 |
| qwen3-256 | Q5-decision-v1 | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) | — | 20 | 122 | 3.90 | 4.48 |
| qwen3-legacy | Q0 | 120/60 | 88/120 (73.3%) | 120/120 (100.0%) | 0.8632 | 120/120 (100.0%) | 120/600 (20.0%) | 8/60 (13.3%) | 180 | 122 | 4.08 | 5.79 |
| qwen3-legacy | Q1 | 120/60 | 89/120 (74.2%) | 120/120 (100.0%) | 0.8674 | 120/120 (100.0%) | 120/600 (20.0%) | 11/60 (18.3%) | 180 | 122 | 4.01 | 5.00 |
| qwen3-legacy | Q2 | 120/60 | 90/120 (75.0%) | 120/120 (100.0%) | 0.8729 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 8.91 | 22.18 |
| qwen3-legacy | Q3 | 120/60 | 90/120 (75.0%) | 120/120 (100.0%) | 0.8715 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 4.36 | 6.47 |
| qwen3-legacy | Q4 | 120/60 | 89/120 (74.2%) | 120/120 (100.0%) | 0.8688 | 120/120 (100.0%) | 120/600 (20.0%) | 11/60 (18.3%) | 180 | 122 | 4.82 | 9.85 |
| qwen3-legacy | Q5-decision-v1 | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) | — | 20 | 122 | 3.94 | 4.96 |
| qwen3 | Q0 | 120/60 | 88/120 (73.3%) | 120/120 (100.0%) | 0.8632 | 120/120 (100.0%) | 120/600 (20.0%) | 8/60 (13.3%) | 180 | 122 | 4.39 | 5.87 |
| qwen3 | Q1 | 120/60 | 89/120 (74.2%) | 120/120 (100.0%) | 0.8674 | 120/120 (100.0%) | 120/600 (20.0%) | 11/60 (18.3%) | 180 | 122 | 3.81 | 5.18 |
| qwen3 | Q2 | 120/60 | 90/120 (75.0%) | 120/120 (100.0%) | 0.8729 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 3.90 | 5.27 |
| qwen3 | Q3 | 120/60 | 90/120 (75.0%) | 120/120 (100.0%) | 0.8715 | 120/120 (100.0%) | 120/600 (20.0%) | 12/60 (20.0%) | 180 | 122 | 4.06 | 6.27 |
| qwen3 | Q4 | 120/60 | 89/120 (74.2%) | 120/120 (100.0%) | 0.8688 | 120/120 (100.0%) | 120/600 (20.0%) | 11/60 (18.3%) | 180 | 122 | 3.88 | 4.83 |
| qwen3 | Q5-decision-v1 | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) | — | 20 | 122 | 3.68 | 4.83 |

Ratios show numerator/denominator. MRR@5 is the mean reciprocal rank of the first relevant record in the first five. Answer precision@5 uses five slots per positive query. Search percentiles are nearest-rank end-to-end `memory_search` durations; the replay backend measures vector replay, not provider inference.

## Paired changes vs Q0

### heldout

| Profile | Variant | Common queries | Top-1 Δ | Top-1 gained/lost | Recall@5 Δ | Recall@5 gained/lost | Answer recall@5 Δ | Answer recall gained/lost | Absent rejection Δ | Absent rejection gained/lost | MRR@5 Δ | Answer precision@5 Δ | Query embedding calls Δ |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| qwen3-256 | Q1 | 180 | 0.0 pp | +6 / -6 | +0.8 pp | +1 / -0 | +0.8 pp | +1 / -0 | +15.0 pp | +9 / -0 | +0.0049 | +0.0017 | +0 |
| qwen3-256 | Q2 | 180 | -0.8 pp | +4 / -5 | +0.8 pp | +1 / -0 | +0.8 pp | +1 / -0 | +13.3 pp | +8 / -0 | +0.0021 | +0.0017 | +0 |
| qwen3-256 | Q3 | 180 | -1.7 pp | +3 / -5 | +0.8 pp | +1 / -0 | +0.8 pp | +1 / -0 | +15.0 pp | +9 / -0 | -0.0035 | +0.0017 | +0 |
| qwen3-256 | Q4 | 180 | +0.8 pp | +4 / -3 | +0.8 pp | +1 / -0 | +0.8 pp | +1 / -0 | +15.0 pp | +9 / -0 | +0.0104 | +0.0017 | +0 |
| qwen3-256 | Q5-decision-v1 | 20 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | — | +0 / -0 | 0.0000 | 0.0000 | +0 |
| qwen3-legacy | Q1 | 180 | +0.8 pp | +3 / -2 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +5.0 pp | +3 / -0 | +0.0042 | 0.0000 | +0 |
| qwen3-legacy | Q2 | 180 | +1.7 pp | +3 / -1 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +6.7 pp | +4 / -0 | +0.0097 | 0.0000 | +0 |
| qwen3-legacy | Q3 | 180 | +1.7 pp | +3 / -1 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +6.7 pp | +4 / -0 | +0.0083 | 0.0000 | +0 |
| qwen3-legacy | Q4 | 180 | +0.8 pp | +3 / -2 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +5.0 pp | +3 / -0 | +0.0056 | 0.0000 | +0 |
| qwen3-legacy | Q5-decision-v1 | 20 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | — | +0 / -0 | 0.0000 | 0.0000 | +0 |
| qwen3 | Q1 | 180 | +0.8 pp | +3 / -2 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +5.0 pp | +3 / -0 | +0.0042 | 0.0000 | +0 |
| qwen3 | Q2 | 180 | +1.7 pp | +3 / -1 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +6.7 pp | +4 / -0 | +0.0097 | 0.0000 | +0 |
| qwen3 | Q3 | 180 | +1.7 pp | +3 / -1 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +6.7 pp | +4 / -0 | +0.0083 | 0.0000 | +0 |
| qwen3 | Q4 | 180 | +0.8 pp | +3 / -2 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | +5.0 pp | +3 / -0 | +0.0056 | 0.0000 | +0 |
| qwen3 | Q5-decision-v1 | 20 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | 0.0 pp | +0 / -0 | — | +0 / -0 | 0.0000 | 0.0000 | +0 |

Positive deltas are percentage points unless labeled otherwise. Q5-decision-v1 comparisons use only its explicit-purpose common query subset; baseline-only queries are retained in the JSON paired object.

## Diagnostic channels

| Split | Profile | Variant | Keyword Top-1 | Keyword Recall@5 | Keyword answer recall@5 | Keyword absent rejection | Semantic Top-1 | Semantic Recall@5 | Semantic answer recall@5 | Semantic absent rejection |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| heldout | qwen3-256 | Q0 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 75/120 (62.5%) | 119/120 (99.2%) | 119/120 (99.2%) | 5/60 (8.3%) |
| heldout | qwen3-256 | Q1 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 19/60 (31.7%) |
| heldout | qwen3-256 | Q2 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 72/120 (60.0%) | 120/120 (100.0%) | 120/120 (100.0%) | 19/60 (31.7%) |
| heldout | qwen3-256 | Q3 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 70/120 (58.3%) | 120/120 (100.0%) | 120/120 (100.0%) | 20/60 (33.3%) |
| heldout | qwen3-256 | Q4 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 75/120 (62.5%) | 120/120 (100.0%) | 120/120 (100.0%) | 20/60 (33.3%) |
| heldout | qwen3-256 | Q5-decision-v1 | 18/20 (90.0%) | 20/20 (100.0%) | 20/20 (100.0%) | — | 17/20 (85.0%) | 20/20 (100.0%) | 20/20 (100.0%) | — |
| heldout | qwen3-legacy | Q0 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 70/120 (58.3%) | 120/120 (100.0%) | 120/120 (100.0%) | 13/60 (21.7%) |
| heldout | qwen3-legacy | Q1 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 18/60 (30.0%) |
| heldout | qwen3-legacy | Q2 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 74/120 (61.7%) | 120/120 (100.0%) | 120/120 (100.0%) | 19/60 (31.7%) |
| heldout | qwen3-legacy | Q3 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 20/60 (33.3%) |
| heldout | qwen3-legacy | Q4 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 19/60 (31.7%) |
| heldout | qwen3-legacy | Q5-decision-v1 | 18/20 (90.0%) | 20/20 (100.0%) | 20/20 (100.0%) | — | 18/20 (90.0%) | 20/20 (100.0%) | 20/20 (100.0%) | — |
| heldout | qwen3 | Q0 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 70/120 (58.3%) | 120/120 (100.0%) | 120/120 (100.0%) | 13/60 (21.7%) |
| heldout | qwen3 | Q1 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 18/60 (30.0%) |
| heldout | qwen3 | Q2 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 74/120 (61.7%) | 120/120 (100.0%) | 120/120 (100.0%) | 19/60 (31.7%) |
| heldout | qwen3 | Q3 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 20/60 (33.3%) |
| heldout | qwen3 | Q4 | 61/120 (50.8%) | 88/120 (73.3%) | 88/120 (73.3%) | 31/60 (51.7%) | 71/120 (59.2%) | 120/120 (100.0%) | 120/120 (100.0%) | 19/60 (31.7%) |
| heldout | qwen3 | Q5-decision-v1 | 18/20 (90.0%) | 20/20 (100.0%) | 20/20 (100.0%) | — | 18/20 (90.0%) | 20/20 (100.0%) | 20/20 (100.0%) | — |

Keyword and semantic searches are attribution diagnostics, not the primary acceptance metric; per-query primary ranks and paired results are shown above, and per-query diagnostic ranks are preserved in the evaluation backend output rather than duplicated in this report.

## Held-out direction and type subgroups

### qwen3-256 — directions

| Variant | Direction | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 | Absent rejection |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q0 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q0 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 2/15 (13.3%) |
| Q0 | en-to-zh | 30/15 | 22/30 (73.3%) | 29/30 (96.7%) | 0.8417 | 29/30 (96.7%) | 29/150 (19.3%) | 1/15 (6.7%) |
| Q0 | en-to-en | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8833 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q1 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q1 | zh-to-en | 30/15 | 19/30 (63.3%) | 30/30 (100.0%) | 0.8111 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q1 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8833 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q1 | en-to-en | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8833 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q2 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q2 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q2 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8833 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q2 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q3 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q3 | zh-to-en | 30/15 | 19/30 (63.3%) | 30/30 (100.0%) | 0.8111 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q3 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8833 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q3 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q4 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q4 | zh-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q4 | en-to-zh | 30/15 | 24/30 (80.0%) | 30/30 (100.0%) | 0.9000 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q4 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q5-decision-v1 | zh-to-zh | 5/0 | 4/5 (80.0%) | 5/5 (100.0%) | 0.9000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | zh-to-en | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | en-to-zh | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | en-to-en | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |

### qwen3-256 — memory types

| Variant | Type | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q0 | fact | 20/40 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | preference | 20/0 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | constraint | 24/8 | 19/24 (79.2%) | 23/24 (95.8%) | 0.8750 | 23/24 (95.8%) | 23/120 (19.2%) |
| Q0 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | task_context | 16/0 | 15/16 (93.8%) | 16/16 (100.0%) | 0.9688 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q1 | fact | 20/40 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | preference | 20/0 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | constraint | 24/8 | 18/24 (75.0%) | 24/24 (100.0%) | 0.8681 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q1 | decision | 20/0 | 20/20 (100.0%) | 20/20 (100.0%) | 1.0000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | troubleshooting | 20/12 | 11/20 (55.0%) | 20/20 (100.0%) | 0.7750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q2 | fact | 20/40 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | preference | 20/0 | 16/20 (80.0%) | 20/20 (100.0%) | 0.9000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | constraint | 24/8 | 18/24 (75.0%) | 24/24 (100.0%) | 0.8750 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q2 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q3 | fact | 20/40 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | preference | 20/0 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | constraint | 24/8 | 18/24 (75.0%) | 24/24 (100.0%) | 0.8681 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q3 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q4 | fact | 20/40 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | preference | 20/0 | 16/20 (80.0%) | 20/20 (100.0%) | 0.9000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8958 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q4 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | task_context | 16/0 | 15/16 (93.8%) | 16/16 (100.0%) | 0.9688 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q5-decision-v1 | fact | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | preference | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | constraint | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q5-decision-v1 | troubleshooting | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | task_context | 0/0 | — | — | — | — | — |

### qwen3-256 — absent rejection by kind

| Variant | Absent kind | Empty-result rejection |
| --- | --- | --- |
| Q0 | missing-attribute | 0/20 (0.0%) |
| Q0 | topical-no-answer | 0/20 (0.0%) |
| Q0 | unrelated | 3/20 (15.0%) |
| Q1 | missing-attribute | 0/20 (0.0%) |
| Q1 | topical-no-answer | 0/20 (0.0%) |
| Q1 | unrelated | 12/20 (60.0%) |
| Q2 | missing-attribute | 0/20 (0.0%) |
| Q2 | topical-no-answer | 0/20 (0.0%) |
| Q2 | unrelated | 11/20 (55.0%) |
| Q3 | missing-attribute | 0/20 (0.0%) |
| Q3 | topical-no-answer | 0/20 (0.0%) |
| Q3 | unrelated | 12/20 (60.0%) |
| Q4 | missing-attribute | 0/20 (0.0%) |
| Q4 | topical-no-answer | 0/20 (0.0%) |
| Q4 | unrelated | 12/20 (60.0%) |
| Q5-decision-v1 | missing-attribute | — |
| Q5-decision-v1 | topical-no-answer | — |
| Q5-decision-v1 | unrelated | — |

### qwen3-legacy — directions

| Variant | Direction | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 | Absent rejection |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q0 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q0 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q0 | en-to-zh | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8361 | 30/30 (100.0%) | 30/150 (20.0%) | 3/15 (20.0%) |
| Q0 | en-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q1 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q1 | zh-to-en | 30/15 | 19/30 (63.3%) | 30/30 (100.0%) | 0.8111 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q1 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8750 | 30/30 (100.0%) | 30/150 (20.0%) | 4/15 (26.7%) |
| Q1 | en-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q2 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q2 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q2 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8750 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q2 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q3 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q3 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8278 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q3 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8750 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q3 | en-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q4 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q4 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q4 | en-to-zh | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8583 | 30/30 (100.0%) | 30/150 (20.0%) | 4/15 (26.7%) |
| Q4 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q5-decision-v1 | zh-to-zh | 5/0 | 4/5 (80.0%) | 5/5 (100.0%) | 0.9000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | zh-to-en | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | en-to-zh | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | en-to-en | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |

### qwen3-legacy — memory types

| Variant | Type | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q0 | fact | 20/40 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | preference | 20/0 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | constraint | 24/8 | 18/24 (75.0%) | 24/24 (100.0%) | 0.8681 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q0 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | troubleshooting | 20/12 | 10/20 (50.0%) | 20/20 (100.0%) | 0.7375 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q1 | fact | 20/40 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | preference | 20/0 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8889 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q1 | decision | 20/0 | 20/20 (100.0%) | 20/20 (100.0%) | 1.0000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q2 | fact | 20/40 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | preference | 20/0 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8958 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q2 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q3 | fact | 20/40 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | preference | 20/0 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8889 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q3 | decision | 20/0 | 20/20 (100.0%) | 20/20 (100.0%) | 1.0000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q4 | fact | 20/40 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | preference | 20/0 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8958 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q4 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | troubleshooting | 20/12 | 8/20 (40.0%) | 20/20 (100.0%) | 0.6875 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q5-decision-v1 | fact | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | preference | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | constraint | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q5-decision-v1 | troubleshooting | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | task_context | 0/0 | — | — | — | — | — |

### qwen3-legacy — absent rejection by kind

| Variant | Absent kind | Empty-result rejection |
| --- | --- | --- |
| Q0 | missing-attribute | 0/20 (0.0%) |
| Q0 | topical-no-answer | 0/20 (0.0%) |
| Q0 | unrelated | 8/20 (40.0%) |
| Q1 | missing-attribute | 0/20 (0.0%) |
| Q1 | topical-no-answer | 0/20 (0.0%) |
| Q1 | unrelated | 11/20 (55.0%) |
| Q2 | missing-attribute | 0/20 (0.0%) |
| Q2 | topical-no-answer | 0/20 (0.0%) |
| Q2 | unrelated | 12/20 (60.0%) |
| Q3 | missing-attribute | 0/20 (0.0%) |
| Q3 | topical-no-answer | 0/20 (0.0%) |
| Q3 | unrelated | 12/20 (60.0%) |
| Q4 | missing-attribute | 0/20 (0.0%) |
| Q4 | topical-no-answer | 0/20 (0.0%) |
| Q4 | unrelated | 11/20 (55.0%) |
| Q5-decision-v1 | missing-attribute | — |
| Q5-decision-v1 | topical-no-answer | — |
| Q5-decision-v1 | unrelated | — |

### qwen3 — directions

| Variant | Direction | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 | Absent rejection |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Q0 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q0 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q0 | en-to-zh | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8361 | 30/30 (100.0%) | 30/150 (20.0%) | 3/15 (20.0%) |
| Q0 | en-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 0/15 (0.0%) |
| Q1 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q1 | zh-to-en | 30/15 | 19/30 (63.3%) | 30/30 (100.0%) | 0.8111 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q1 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8750 | 30/30 (100.0%) | 30/150 (20.0%) | 4/15 (26.7%) |
| Q1 | en-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q2 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q2 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q2 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8750 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q2 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q3 | zh-to-zh | 30/15 | 26/30 (86.7%) | 30/30 (100.0%) | 0.9333 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q3 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8278 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q3 | en-to-zh | 30/15 | 23/30 (76.7%) | 30/30 (100.0%) | 0.8750 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q3 | en-to-en | 30/15 | 21/30 (70.0%) | 30/30 (100.0%) | 0.8500 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q4 | zh-to-zh | 30/15 | 25/30 (83.3%) | 30/30 (100.0%) | 0.9167 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q4 | zh-to-en | 30/15 | 20/30 (66.7%) | 30/30 (100.0%) | 0.8333 | 30/30 (100.0%) | 30/150 (20.0%) | 5/15 (33.3%) |
| Q4 | en-to-zh | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8583 | 30/30 (100.0%) | 30/150 (20.0%) | 4/15 (26.7%) |
| Q4 | en-to-en | 30/15 | 22/30 (73.3%) | 30/30 (100.0%) | 0.8667 | 30/30 (100.0%) | 30/150 (20.0%) | 1/15 (6.7%) |
| Q5-decision-v1 | zh-to-zh | 5/0 | 4/5 (80.0%) | 5/5 (100.0%) | 0.9000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | zh-to-en | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | en-to-zh | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |
| Q5-decision-v1 | en-to-en | 5/0 | 5/5 (100.0%) | 5/5 (100.0%) | 1.0000 | 5/5 (100.0%) | 5/25 (20.0%) | — |

### qwen3 — memory types

| Variant | Type | Pos/abs | Top-1 | Recall@5 | MRR@5 | Answer recall@5 | Answer precision@5 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q0 | fact | 20/40 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | preference | 20/0 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | constraint | 24/8 | 18/24 (75.0%) | 24/24 (100.0%) | 0.8681 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q0 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | troubleshooting | 20/12 | 10/20 (50.0%) | 20/20 (100.0%) | 0.7375 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q0 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q1 | fact | 20/40 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | preference | 20/0 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8889 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q1 | decision | 20/0 | 20/20 (100.0%) | 20/20 (100.0%) | 1.0000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q1 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q2 | fact | 20/40 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | preference | 20/0 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8958 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q2 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q2 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q3 | fact | 20/40 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | preference | 20/0 | 13/20 (65.0%) | 20/20 (100.0%) | 0.8250 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8889 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q3 | decision | 20/0 | 20/20 (100.0%) | 20/20 (100.0%) | 1.0000 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | troubleshooting | 20/12 | 9/20 (45.0%) | 20/20 (100.0%) | 0.7125 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q3 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q4 | fact | 20/40 | 15/20 (75.0%) | 20/20 (100.0%) | 0.8750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | preference | 20/0 | 14/20 (70.0%) | 20/20 (100.0%) | 0.8500 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | constraint | 24/8 | 19/24 (79.2%) | 24/24 (100.0%) | 0.8958 | 24/24 (100.0%) | 24/120 (20.0%) |
| Q4 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | troubleshooting | 20/12 | 8/20 (40.0%) | 20/20 (100.0%) | 0.6875 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q4 | task_context | 16/0 | 14/16 (87.5%) | 16/16 (100.0%) | 0.9375 | 16/16 (100.0%) | 16/80 (20.0%) |
| Q5-decision-v1 | fact | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | preference | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | constraint | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | decision | 20/0 | 19/20 (95.0%) | 20/20 (100.0%) | 0.9750 | 20/20 (100.0%) | 20/100 (20.0%) |
| Q5-decision-v1 | troubleshooting | 0/0 | — | — | — | — | — |
| Q5-decision-v1 | task_context | 0/0 | — | — | — | — | — |

### qwen3 — absent rejection by kind

| Variant | Absent kind | Empty-result rejection |
| --- | --- | --- |
| Q0 | missing-attribute | 0/20 (0.0%) |
| Q0 | topical-no-answer | 0/20 (0.0%) |
| Q0 | unrelated | 8/20 (40.0%) |
| Q1 | missing-attribute | 0/20 (0.0%) |
| Q1 | topical-no-answer | 0/20 (0.0%) |
| Q1 | unrelated | 11/20 (55.0%) |
| Q2 | missing-attribute | 0/20 (0.0%) |
| Q2 | topical-no-answer | 0/20 (0.0%) |
| Q2 | unrelated | 12/20 (60.0%) |
| Q3 | missing-attribute | 0/20 (0.0%) |
| Q3 | topical-no-answer | 0/20 (0.0%) |
| Q3 | unrelated | 12/20 (60.0%) |
| Q4 | missing-attribute | 0/20 (0.0%) |
| Q4 | topical-no-answer | 0/20 (0.0%) |
| Q4 | unrelated | 11/20 (55.0%) |
| Q5-decision-v1 | missing-attribute | — |
| Q5-decision-v1 | topical-no-answer | — |
| Q5-decision-v1 | unrelated | — |

## Provider preparation and calls

- Replay vector cache: 582 cached vectors from 582 unique inputs (1746 requested across profiles); 146 batches.
- Batch timings are recorded separately from replay latency and are not provider inference measurements.
- Batch wall time total: 16288.7 ms across 582 provider inputs.
- Legacy Chinese-directed 24-case diagnostic: separate-unchanged-diagnostic; not merged into query-instruction denominators and not re-run by this harness; merged into denominators: false.

## Unresolved trade-offs

- Deterministic evidence uses synthetic mirrored hashing vectors; it measures regression mechanics and does not measure Qwen3-Embedding-0.6B semantic quality.
- Real replay measures ranking with batched provider vectors, not provider inference latency; live and batch timings are kept separate and are never mixed.
- Strict-hybrid floors are development-only calibration diagnostics and are not acceptance thresholds.
- Q5-decision-v1 is restricted to explicit project_decision fixtures; its smaller paired denominators must not be treated as broad-recall evidence.
- The existing 24-case Chinese-directed suite remains a separate unchanged diagnostic and is not merged into these denominators.
- The qwen3-legacy and qwen3 catalog profiles share the same stored document representation; overriding the catalog query prefix with a variant makes those two profiles equivalent under Q×profile runs, so their duplicate rows are not independent evidence.
- Held-out per-direction positives range 30–30 and absent queries range 15–15, meeting the proposed minimum of 30/15; real-provider evidence and independent review are still required before promotion.
- Answer-bearing precision@5 uses five slots per positive query; fewer than five returned results are counted in the five-slot denominator.
- A future policy must calibrate rejection and latency per profile and purpose; the harness does not establish a production threshold.

## MEM-RECALL-01 requirements

- Keep one active document-vector identity; query-time instruction changes must not re-embed or migrate stored documents.
- Include query-policy/instruction identity in in-flight deduplication, shadow evidence and any future cache key; never evaluate variants concurrently in one session without that identity.
- Allowlist recall purposes, map unknown or ambiguous purposes to broad recall, and expose no developer instructions or stored text in telemetry.
- Preserve the original query text for FTS, entities, audit boundaries and existing APIs; avoid automatic translation, LLM rewriting and embedding fan-out.
- Calibrate rejection thresholds separately by profile and purpose on development data; do not install a global 0.5 threshold from exploratory screening.
- Require a larger prospective held-out corpus (proposed minimum 30 positive and 15 absent queries per direction) and real-provider evidence before promotion or any default change.
- Keep exact fact/rules/evidence paths, writes, pins, scope, authorization, budgets and fallback behavior unchanged.
- Report paired per-direction and per-kind gains and losses; preserve Q0 when positive recall is traded for rejection or added calls or latency.

## Method notes

- Primary retrieval: ordinary `hybrid`, `scope: "project"`, default `minScore: 0.3`, `limit: 5`.
- Keyword and semantic searches are attribution diagnostics; strict-hybrid floors (0.3, 0.4, 0.5, 0.6) run only on the development split as calibration diagnostics.
- A fallback, truncated result, unexpected scope, missing fixture, provider error or digest change invalidates that run instead of counting as a miss.
- Answer-bearing records (`answerIds`) are distinguished from other relevant records (`relevantIds`); irrelevant-query rejection is an empty result for an absent query.
- Every run used a fresh host and temporary SQLite database. Variants were evaluated sequentially in separate hosts/sessions.
