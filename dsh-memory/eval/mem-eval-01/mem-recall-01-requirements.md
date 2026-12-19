# MEM-RECALL-01 bounded requirements and candidate policies

Status: MEM-RECALL-01 is proposed and requires separate admission; **no production change and no default promotion**. MEM-EVAL-01 real replay evidence completed with a **hold** decision (no candidate met the frozen gate), so these remain evaluation candidates, not recommendations.

## Bounded requirements

1. **Single active document-vector identity.** Query-instruction changes apply only to query text. Do not re-embed, migrate or rewrite stored document vectors; keep model, digest, dimensions, normalization and document prefix fixed per profile.
2. **Curated query instructions only.** Keep the frozen variants registry (`Q0`–`Q4`; `Q5-decision-v1` only for explicit `project_decision` fixtures). Do not infer purposes from hidden model signals, translate/rewrite queries, or fan out to multiple embeddings by default.
3. **Purpose allowlist and broad fallback.** Any purpose selection must be explicit and allowlisted; unknown or ambiguous intent stays on broad recall. Preserve the existing FTS/exact fact/rules/evidence paths, writes, pins, scope, authorization, budgets and fallback behavior unchanged.
4. **Cache/deduplication identity.** Include query-instruction identity alongside model, digest, dimensions and transformed input in any cache/deduplication key. Never evaluate or run variants concurrently without that identity.
5. **Separate evidence classes.** Report real-provider replay rankings separately from live inference latency and synthetic fixture mechanics; never label synthetic or replay results as live quality evidence.
6. **No scope or data leakage.** Use disposable databases/fixtures for evaluation; no live profile/database mutation, no project-scope crossover, and no developer instructions or stored text in telemetry.
7. **Frozen, prospective evaluation.** Use the frozen manifest/criteria and the separate development/held-out splits. Do not relax thresholds or gates after seeing results. Preserve per-direction and per-kind numerators/denominators.
8. **Hold on incomplete evidence.** Hold promotion when real-provider held-out evidence is missing, the model identity/digest differs, or any direction/type regression appears.

## Promotion evidence required (unchanged MEM-QUERY-01 gates)

- Real local `ollama-replay` run over the frozen `dsh-memory/eval/mem-eval-01/manifest.json` corpus, with model `qwen3-embedding:0.6b` digest `ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d` verified before and after.
- Held-out minimum 30 positive / 15 absent per direction (fixture minimum currently met) and zero split leakage.
- No Top-1 or Recall@5 decrease for any language direction or protected memory type versus same-profile Q0; absent-query rejection improved or preserved per the frozen gate; all four required gateway queries rank the answer first.
- Query-instruction overhead and replay/live latency reported separately; exact fact/rule paths and production defaults unchanged.
- Independent review and an explicit default-change decision; no automatic promotion.

## Candidate policies (for later evaluation)

- **P0 (control):** keep Q0/empty query prefix and current profile defaults unchanged.
- **P1 (broad recall candidate):** consider Q2/Q3/Q4 per profile only after real held-out paired results show no direction/type regression and no absent-rejection trade; Q1 remains the reproduced regression reference.
- **P2 (bounded intent):** allow Q5-decision-v1 only for explicit project-decision memories, with its smaller 20-query paired denominator reported separately and never treated as broad-recall evidence.
- **P3 (rejection calibration):** calibrate rejection thresholds per profile/purpose on development data only; no global 0.5 threshold.

## Out of scope

New embedding providers, rerankers, ANN indexes, vector migrations, physical memory layers, automatic purpose inference, query rewriting/fan-out, and any production profile/default change without separate review.

## Remaining acceptance

Real local Ollama replay completed with the verified `qwen3-embedding:0.6b` digest (`ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d`), 18/18 valid held-out runs. The decision is **HOLD**: Q1–Q4 on all three profiles each show at least one direction or memory type with a Top-1 regression versus same-profile Q0, and no candidate variant met the frozen promotion gate. Independent review confirmed the hold decision; no model pull, remote fallback, production change or exact-fact/rule lookup change occurred.
