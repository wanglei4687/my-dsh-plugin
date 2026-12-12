# E1 Offline Experimental Evaluation

Deterministic, dependency-free offline evaluation of the four **primary** memory-improvement
treatments from `docs/plugin-improvement-plan.md:132` — **entity lookup, one-hop evidence, local
reranker, background summarization** — each compared **separately** against one shared lexical
baseline. Two extra ablations (hit-locality prior, evidence-position routing) are reported
separately and are **not** primary.

## Run

```bash
cd "$(git rev-parse --show-toplevel)/experiments/e1"
node run.mjs      # single command: rebuilds fixtures + results, prints held-out metrics
npm test          # 30 tests: determinism + split isolation + clustering/cost/experiment regressions
```

- **Requires Node.js ≥ 18** (tested on v26.5.0). No `npm install` — zero runtime dependencies.

## Layout

```
experiments/e1/
├── run.mjs                  # single reproduce entry point
├── package.json             # scripts: reproduce / test
├── REPORT.md                # full English report (findings, metrics, limitations)
├── lib/
│   ├── rng.mjs              # mulberry32 PRNG + FNV-1a string seed
│   ├── tokenize.mjs         # bilingual tokenizer (EN stemmer, ZH bigrams)
│   ├── data.mjs             # 17 authored scenarios + 8 noise records + queries + entity annotation
│   ├── split.mjs            # fixed scenario-level split assignment
│   ├── scorer.mjs           # baseline / locality / rerank scorers
│   ├── pipeline.mjs         # retrieval, entity index, abstention, one-hop evidence, cost model
│   ├── summary.mjs          # background summary clustering + compression figures
│   ├── metrics.mjs          # aggregation: recall/task/evidence/stale/unsupported/cost
│   └── experiments.mjs      # 7 runs (baseline + 4 primary + 2 ablations)
├── fixtures/                # exact synthetic data consumed (records/queries/split)
├── results/                 # machine-readable metrics/outcomes/summary/CSV
└── test/
    ├── split.test.mjs       # split isolation
    ├── determinism.test.mjs # reproducibility
    ├── cluster.test.mjs     # summary clustering regression ((scope, sorted entity set))
    ├── cost.test.mjs        # reranker cost accounting regression (shortlist + rerank)
    └── experiments.test.mjs # entity lookup + one-hop evidence + evidence-position
```

## Seeds & sample sizes

- **Seed:** `e1-authored-deterministic` (the split is a fixed explicit map; a seeded PRNG is used
  only for fixture prior-hit counts, never for split assignment).
- **Eval instant:** `NOW = 2026-12-12T00:00:00.000Z` (fixed).
- **Records:** 36 total (28 authored + 8 noise).
- **Queries:** 42 total (22 held-out answerable + 6 held-out unsupported + 6 dev + 8 train).
- **Splits (scenario level):**
  - train: `s5`, `s6`, `s8`, `s10`
  - dev: `s4`, `s7`, `s11`
  - held-out: `s1`, `s2`, `s3`, `s9`, `s12`, `s13`, `s14`, `s15`, `s16`, `s17`

## The four primary treatments (each vs. baseline, separately)

| Treatment | Mechanism | Held-out verdict |
| --- | --- | --- |
| entity lookup | structured entity index (`entity key → records`); candidates restricted to the query's referenced entity bucket, ranked by the same baseline scorer | Recall@5 1.00→0.636 (entity-less queries missed), but p95 3.3→0.9 ms and clean safety — recall component, not standalone |
| one-hop evidence | for `why`/`evidence`, cite the answer plus its one-hop `sources` provenance (proven on `s17`: `evidenceLinks>0`, cites a non-answer record) | evidence 0→0.875 (7/8), recall unchanged, p95 +6% (≤25%) — measurable E1 improvement, but evidence 0.875 & task 0.909 still below M5 95%, not production-ready |
| local reranker | deterministic two-stage rerank of top-20 shortlist | Recall@1 0.909→0.864, p95 3.3→6.6 ms (+100%, fails gate), scoring ops 23.3→42.0, fallback 0.96 — harm |
| background summary | cluster records (same `(scope, key)` or same sorted entity set) into summaries before retrieval | contamination 0→0.625, stale 0→0.364, unsupported 0→1.00 — safety harm |

## Extra ablations (not primary)

| Ablation | Mechanism | Held-out verdict |
| --- | --- | --- |
| hit-locality bias | prior-hit popularity term added to baseline score | Recall@1 0.909→0.818, stale 0→0.045 — harm |
| evidence-position routing | cite top-2 ranked items by position, no provenance | evidence correctness 0 (vs one-hop 0.875) — shows the provenance link is what matters |

See `REPORT.md` for full tables, mechanisms, and limitations.
