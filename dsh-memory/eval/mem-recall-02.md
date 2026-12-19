# MEM-RECALL-02 offline rejection calibration

**Decision: HOLD.** No tested floor qualified on development data. The locked policy for every profile was ordinary Q0.

Reproduce the full paired counts with `node dsh-memory/eval/mem-recall-02.mjs ollama-replay`. The run used the local Qwen3 embedding model pinned by the MEM-EVAL-01 manifest and disposable fixture databases. The default deterministic mode exercises the same protocol with synthetic vectors.

The development rule requires positive net rejection gains and no Top-1, Recall@5 or answer recall@5 decline overall, by language direction or by memory type. Rejection also cannot decline within a direction or absence kind. The lowest floor wins a tie for the largest eligible rejection gain. The evaluator then reads the held-out results for the locked policy.

## Development results

Cells show additional correct rejections before applying the eligibility checks. None of the four floors qualified.

| Profile | 0.3 | 0.4 | 0.5 | 0.6 | Locked policy |
| --- | ---: | ---: | ---: | ---: | --- |
| qwen3-legacy | 1 | 1 | 2 | 6 | Ordinary Q0 |
| qwen3 | 1 | 1 | 2 | 6 | Ordinary Q0 |
| qwen3-256 | 0 | 4 | 4 | 8 | Ordinary Q0 |

## Held-out results

The locked policy matched the control in every reported group. A false return is any hit on an absent query.

| Profile | Top-1 | Recall@5 | Answer recall@5 | Correct rejections | False returns |
| --- | ---: | ---: | ---: | ---: | ---: |
| qwen3-legacy | 88/120 | 120/120 | 120/120 | 8/60 | 52/60 |
| qwen3 | 88/120 | 120/120 | 120/120 | 8/60 | 52/60 |
| qwen3-256 | 91/120 | 119/120 | 119/120 | 3/60 | 57/60 |

### qwen3-legacy

| Direction | Top-1 | Recall@5 | Answer recall@5 | False returns |
| --- | ---: | ---: | ---: | ---: |
| zh-to-zh | 26/30 | 30/30 | 30/30 | 15/15 |
| zh-to-en | 20/30 | 30/30 | 30/30 | 10/15 |
| en-to-zh | 21/30 | 30/30 | 30/30 | 12/15 |
| en-to-en | 21/30 | 30/30 | 30/30 | 15/15 |

| Memory type | Top-1 | Recall@5 | Answer recall@5 |
| --- | ---: | ---: | ---: |
| fact | 14/20 | 20/20 | 20/20 |
| preference | 13/20 | 20/20 | 20/20 |
| constraint | 18/24 | 24/24 | 24/24 |
| decision | 19/20 | 20/20 | 20/20 |
| troubleshooting | 10/20 | 20/20 | 20/20 |
| task_context | 14/16 | 16/16 | 16/16 |

| Absence kind | False returns |
| --- | ---: |
| missing-attribute | 20/20 |
| topical-no-answer | 20/20 |
| unrelated | 12/20 |

### qwen3

| Direction | Top-1 | Recall@5 | Answer recall@5 | False returns |
| --- | ---: | ---: | ---: | ---: |
| zh-to-zh | 26/30 | 30/30 | 30/30 | 15/15 |
| zh-to-en | 20/30 | 30/30 | 30/30 | 10/15 |
| en-to-zh | 21/30 | 30/30 | 30/30 | 12/15 |
| en-to-en | 21/30 | 30/30 | 30/30 | 15/15 |

| Memory type | Top-1 | Recall@5 | Answer recall@5 |
| --- | ---: | ---: | ---: |
| fact | 14/20 | 20/20 | 20/20 |
| preference | 13/20 | 20/20 | 20/20 |
| constraint | 18/24 | 24/24 | 24/24 |
| decision | 19/20 | 20/20 | 20/20 |
| troubleshooting | 10/20 | 20/20 | 20/20 |
| task_context | 14/16 | 16/16 | 16/16 |

| Absence kind | False returns |
| --- | ---: |
| missing-attribute | 20/20 |
| topical-no-answer | 20/20 |
| unrelated | 12/20 |

### qwen3-256

| Direction | Top-1 | Recall@5 | Answer recall@5 | False returns |
| --- | ---: | ---: | ---: | ---: |
| zh-to-zh | 26/30 | 30/30 | 30/30 | 15/15 |
| zh-to-en | 20/30 | 30/30 | 30/30 | 13/15 |
| en-to-zh | 22/30 | 29/30 | 29/30 | 14/15 |
| en-to-en | 23/30 | 30/30 | 30/30 | 15/15 |

| Memory type | Top-1 | Recall@5 | Answer recall@5 |
| --- | ---: | ---: | ---: |
| fact | 14/20 | 20/20 | 20/20 |
| preference | 15/20 | 20/20 | 20/20 |
| constraint | 19/24 | 23/24 | 23/24 |
| decision | 19/20 | 20/20 | 20/20 |
| troubleshooting | 9/20 | 20/20 | 20/20 |
| task_context | 15/16 | 16/16 | 16/16 |

| Absence kind | False returns |
| --- | ---: |
| missing-attribute | 20/20 |
| topical-no-answer | 20/20 |
| unrelated | 17/20 |
