# E1 Offline Experimental Evaluation Report

**Scope:** offline evaluation of the four primary memory-retrieval treatments named in
`docs/plugin-improvement-plan.md:132` — **entity lookup, one-hop evidence, local reranker,
background summarization** — each measured **separately** against a single shared lexical
baseline. Two further ablations (**hit-locality prior, evidence-position routing**) are reported
separately and are **not** part of the primary matrix. No treatment is stacked, and none is
shipped: every experiment is opt-in and gated behind explicit flags in code only.

**Date / instant:** 2026-12-12 (fixed `NOW` for reproducibility)
**Data:** deterministic synthetic bilingual (EN/ZH) fixtures — no live provider, no live
database, no private records or secrets.

---

## 1. What is measured

For every experiment the following are computed on the held-out set (primary) and the
development set (secondary sanity check):

| Metric | Meaning |
| --- | --- |
| Recall@1 / Recall@5 | fraction of answerable queries whose gold record id is in the top-1 / top-5 retrieved covers |
| Task success | answered **and** gold id in top-1 cover (retrieval-correct) |
| Evidence correctness | among answerable `why`/`evidence` queries, the cited evidence set equals the gold one-hop support set (only defined when a config emits citations) |
| Hypothesis contamination | among answerable evidence queries, fraction answered where the top-1 item covers an unconfirmed hypothesis |
| Stale rate | among answerable queries, fraction whose top-1 item is stale or covers a stale source |
| Unsupported rate | among genuinely unanswerable queries, fraction that the pipeline wrongly answered instead of abstaining |
| p95 latency / mean latency | synthetic offline cost proxy (see §4) |
| Scoring ops (shortlist + rerank) / invocations / fallbacks / extra ops | cost trace; the reranker's scoring ops = base shortlist pass + second rerank pass |

The fixed **reasoning policy** is identical for every experiment: *abstain iff the top-1 item
asserts only an unconfirmed hypothesis* (`kind === 'hypothesis'`, no observed fact/experience).
Only the retrieval/reranking/representation changes between experiments.

---

## 2. Data, seeds, splits

- **17 authored scenarios**, each with bilingual records (fact / directive / experience /
  hypothesis) and bilingual query templates (search / task / rules / why / evidence).
- **8 synthetic noise records** (corpus distractors, no query, added to every split).
- Totals: **36 records, 42 queries** (28 held-out, 6 dev, 8 train).
- Seed: `e1-authored-deterministic` (fixed; randomness is a seeded PRNG `mulberry32` with FNV-1a
  string seed — used only for fixture prior-hit counts, never for split assignment).
- **Split is a fixed explicit map at scenario level** (never query level), so a scenario's EN and
  ZH paraphrases always land in the same split. Assignments:
  - train: `s5-user-name`, `s6-build-command`, `s8-routing-policy`, `s10-timezone`
  - dev: `s4-eval-endpoint`, `s7-offline-save`, `s11-sibling-plugin`
  - held-out: `s1-docs-language`, `s2-deploy-failure`, `s3-postgres-timeout`, `s9-shop-cluster`,
    `s12-retry-policy`, `s13-cache-ttl`, `s14-embedding-offline`, `s15-abstain-diagnosis`,
    `s16-shop-orders`, `s17-rollout-stall`
- **Train is corpus-only:** its records contribute to label-free lexical statistics (BM25
  df/avgdl) and act as retrieval distractors, but are **never evaluated** and do **not** derive
  the hit-locality prior — `priorHits` is an authored fixture feature assigned in `lib/data.mjs`,
  independent of any split.
- Held-out query composition: **22 answerable + 6 unsupported; 8 answerable evidence (`why`) queries.**
- **Entity annotation is an authored query feature** (not a gold label): each query records which
  structured entity key(s) it references, so the entity-lookup experiment can restrict candidates
  to that entity bucket. A query with an empty list references no structured entity (a plain
  key/value or directive lookup). The annotation never names the answer record and cannot leak
  held-out labels. In the held-out set, **14 answerable queries are entity-annotated and 8 are
  entity-less** (2 × `s1`, plus `s12`, `s13`); the 6 unsupported queries are all entity-annotated.

---

## 3. Baseline

Lexical scorer over raw records: `keyword (0.60) + entity (0.25) + recency (0.15)`, BM25 keyword
weight with a small fixed softening constant, scope filter (global-only for global queries,
project+global otherwise), hard-expiry exclusion, and the fixed abstention policy above.

**Baseline held-out results:** Recall@1 **0.909** (20/22), Recall@5 **1.00**, task success
**0.909**, abstains correctly on all 6 unsupported queries (unsupported rate **0.00**), stale rate
**0.00**, hypothesis contamination **0.00**. p95 latency **3.3 ms** (synthetic proxy), ~23.3
scoring ops.

The two Recall@1 misses are lexical ranking errors, not data corruption: the ZH "write a README"
query ranks a train-split build-command record first, and the EN "Why did the evaluation exit?"
query ranks the global `eval.endpoint` fact above the true exit experience. The gold id is
still in the top-5 for both, so Recall@5 stays 1.00.

---

## 4. Cost model (synthetic, fully offline)

Latency is a **deterministic synthetic proxy**, not a wall-clock measurement. It models the work
the pipeline would do: `0.5 + 0.1 × shortlistOps` ms base (the base lexical pass scores **every**
retrieved candidate), plus `0.3 + 0.15 × rerankOps` ms when the local reranker runs a second pass
over the shortlist, plus `0.2` ms for one-hop evidence expansion. Cost accounting deliberately
**separates the base shortlist pass from the rerank pass** so the reranker can never appear cheaper
than the baseline it is built on: `scoringOps = shortlistOps + rerankOps`. The local reranker's
"invocation" is a **deterministic local scoring function** (`rerankScore`) — no remote provider is
ever called. `extraOps` counts the additional candidate scorings / link traversals beyond the base
pass. These constants are documented in `lib/pipeline.mjs` and exist only to compare *relative*
cost between experiments. Entity lookup uses the **same formula but scores only its entity bucket**
(fewer candidates → lower shortlistOps → lower latency); evidence-position routing adds no extra
work (it only re-uses the already-ranked top-2 positions).

Note (applies to all experiments): BM25 document frequency and average document length, and the
hit-locality `maxHits` normalization constant, are computed over the **full synthetic corpus
(including records whose scenarios are held out)**. These are label-free lexical/corpus statistics,
not query labels, so they cannot leak held-out answers; they are an intentional simplification and
are **not tuned** on any split. The structured entity index is likewise built over the raw corpus
(the same item set the baseline retrieves over); the query entity annotation is the only query-side
signal entity lookup uses.

---

## 5. Experiment results (each vs. baseline, held-out)

Primary held-out set (28 queries: 22 answerable, 6 unsupported, 8 answerable evidence):

| Experiment | R@1 | R@5 | Task | Evid. correct | Hypo. contam. | Stale | Unsupported | p95 ms | Scoring ops | Invoc / fallback |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **baseline** | 0.909 | 1.00 | 0.909 | n/a | 0.00 | 0.00 | 0.00 | 3.3 | 23.3 | — |
| **entity lookup** | 0.636 | 0.636 | 0.636 | n/a | 0.00 | 0.00 | 0.00 | **0.9** | **1.9** | — |
| **one-hop evidence** | 0.909 | 1.00 | 0.909 | **0.875** | 0.00 | 0.00 | 0.00 | 3.5 | 23.3 | — |
| **local reranker** | 0.864 | 1.00 | 0.864 | n/a | 0.00 | 0.00 | 0.00 | 6.6 | 42.0 | 28 / 27 (0.964) |
| **background summary** | 0.909 | 1.00 | 0.909 | n/a | 0.625 | 0.364 | 1.00 | 2.8 | 18.9 | — |
| *hit-locality (ablation)* | 0.818 | 1.00 | 0.818 | n/a | 0.00 | 0.045 | 0.00 | 3.3 | 23.3 | — |
| *evidence-position (ablation)* | 0.909 | 1.00 | 0.909 | 0.00 | 0.00 | 0.00 | 0.00 | 3.3 | 23.3 | — |

"n/a" = the experiment emits no citation set, **or the split has no evidence queries**, so evidence
correctness is not defined for it (and is written as `null` in the machine-readable results and
`NA` in the CSV — never `0`, which would mean "wrong citations"). Ablations are shown in *italics*
and are **not** counted as the four primary treatments.

---

### 5.1 Entity lookup — **high precision, large recall loss (standalone)**

A structured entity index maps each entity key to the records that carry it. Retrieval restricts
candidates to the entity bucket(s) the query references and ranks them with the **same** baseline
scorer; a query that references no entity (or an entity with no matching record) yields no
candidate and the pipeline abstains.

- Recall@1 / Recall@5 / task success all fall **0.909 / 1.00 / 0.909 → 0.636 / 0.636 / 0.636**.
  The 8 entity-less held-out answerable queries are all missed, because entity lookup has no
  lexical/key fallback for them.
- Precision/safety is clean: hypothesis contamination **0.00**, stale **0.00**, unsupported
  **0.00** (the 6 unsupported queries are entity-annotated but surface only an unconfirmed
  hypothesis, so the fixed abstention policy still fires).
- Cost is much lower: p95 **0.9 ms** (vs 3.3) and scoring ops **1.9** (vs 23.3) — it scores only
  the tiny entity bucket.
- **Split-composition caveat:** the development set happens to contain only entity-annotated
  scenarios (`s4`, `s7`, `s11`), so entity lookup looks perfect there (dev Recall@1 **1.00**).
  Only held-out reveals the recall collapse. This is exactly why the scenario-level held-out split
  matters.

**Conclusion:** entity lookup is a **recall-oriented component, not a standalone retriever**. On
this fixture it is ~12× cheaper and perfectly precise on entity-referencing queries, but it cannot
serve the ~36% of held-out queries that reference no structured entity, so standalone Recall@5
collapses to 0.636. It should only be evaluated as part of a combined lookup (entity + lexical/
key), not as a drop-in replacement for the baseline.

### 5.2 One-hop evidence — **real provenance traversal, retrieval-bounded, below M5 threshold**

For `why`/`evidence` queries, after answering, the pipeline emits a citation set by following the
answer record's **one-hop provenance** (`sources` links with `relation: supports`) and including
the answer's own cover ids. This uses the stable occurrence/provenance already authored in the
fixture — no remote call.

To prove the traversal is real (not self-referential), the fixture includes `s17-rollout-stall`:
the answer record (`s17-experience`) carries a single provenance link to `s17-log`, an independent
fact record that shares no tokens with the query in EN or ZH, has no entity-string overlap with the
query text, and is old enough to rank far below the top-2 — so it can only be cited by actually
following the `sources` link. The gold support set is the answer **plus** the evidence record.

- Recall@1 / Recall@5 / task success **unchanged** (0.909 / 1.00 / 0.909).
- Evidence correctness **0.00 → 0.875** (7/8 cited exactly the gold one-hop support set). For both
  paraphrases of `s17` the pipeline **actually traversed the provenance link** and cited the
  independent `s17-log` record: total `evidenceLinks = 2`, `extraOps = 2`, and the cited set
  contains a record other than the answer id (all asserted by tests). The 8th — the EN `s15` query
  — retrieved an off-target record (`s4-new`) first, so its citation set was correspondingly wrong.
  This is a retrieval miss, not an evidence-traversal error.
- Hypothesis contamination **0.00**, stale **0.00**, unsupported **0.00**.
- Cost +**0.2 ms** p95 (3.3 → 3.5 ms, ~ +6%), within the ≤25% p95 gate; `extraOps = 2`.

**Conclusion:** one-hop evidence routing performs a genuine one-hop provenance traversal and
produces the correct citation set (including the independent evidence record) at negligible cost
and with no retrieval harm. This is the only primary treatment that yields an E1 **measurable
improvement** (evidence correctness 0 → 0.875) while staying within the p95≤25% latency gate
(+6%). However, its correctness is **bounded by retrieval correctness** (the 1/8 case), and its
evidence correctness **0.875** and task success **0.909** both remain **below the M5 95% target**.
It does **not** pass the M5 quality gate and is **not production-ready**.

### 5.3 Local reranker — **no gain, added latency, near-total fallback**

A deterministic two-stage rerank: baseline shortlist (top 20) re-scored by `rerankScore`
(currentness + value/key-match re-weighting). This is a genuine local scorer — no remote call.

- Recall@1 falls **0.909 → 0.864** (−4.5 pp), task success **0.909 → 0.864**.
- The rerank changed the top-1 on only **1 of 28** held-out queries (`s1-docs-language-q0-en`
  promoted the global directive over the project fact), and that single change *lost* the correct
  answer. Fallback rate **0.964**.
- p95 latency rises **3.3 → 6.6 ms** (~ +100%) because every query runs a full second pass over
  its shortlist on top of the base pass: **28 invocations, 524 extra ops**. Mean scoring ops rise
  **23.3 → 42.0** — the reranker costs *more* scoring, not less (23.3 base shortlist pass + 18.7
  rerank pass), so the two passes are always accounted for. **Fails the ≤25% p95 gate.**

**Conclusion:** on this small lexical corpus the local reranker changes almost nothing, and where
it does diverge it degrades Recall@1, while nearly doubling simulated latency. No benefit observed.

### 5.4 Background summary — **retrieval neutral, serious safety regressions, no code-unit saving**

Replaces raw records with clustered background summaries. Records are merged only when they share
the **same key in the same scope**, or (for entity-bearing records without a key) the **exact same
set of entities in the same scope** — partial entity overlap does **not** merge. A cluster of ≥2
records becomes one summary item (concatenated text, current AND stale sources); singletons pass
through. Retrieval scoring is unchanged.

- Recall@1 / Recall@5 / task success **unchanged** (0.909 / 1.00 / 0.909) — on this corpus the
  aggregated text still surfaces the gold cover in the top-5.
- **Hypothesis contamination 0.00 → 0.625** (5/8 answerable evidence queries now answered via a
  summary that covers an unconfirmed hypothesis). Merging a hypothesis with observed records
  removes the `hypothesisOnly` signal the abstention policy relies on.
- **Stale rate 0.00 → 0.364** (8/22) — merged summaries inherit stale sources and are reported
  stale.
- **Unsupported rate 0.00 → 1.00** — all 6 genuinely unanswerable queries are now answered,
  because mixed summaries are never `hypothesisOnly`, so the fixed abstention policy never fires.
- **Compression:** record count **36 → 28 (−22.2%)**, but UTF-16 code-unit count
  **2409 → 2425 (+0.7%)** — naive concatenation summaries are slightly *longer* than the raw
  records, so there is **no code-unit-level compression benefit** on this fixture (code units are
  a text-size proxy, not model tokens; no tokenizer is used anywhere in E1). 8 summaries produced,
  4 of them stale.
- p95 latency is lower (2.8 ms) only because fewer items are scanned; mean scoring ops drop to
  ~18.9.

**Conclusion:** background summarization preserves retrieval on this fixture but **degrades
evidence hygiene, staleness, and abstention** because it destroys the per-record
hypothesis/stale metadata the safety policy depends on, while offering **no code-unit reduction**.
This is a net-harm result on the safety axes and a no-gain result on the cost axis.

---

### 5.5 Ablation A — hit-locality bias (not a primary treatment)

Adds a fixed synthetic prior-hit popularity term (`LOCALITY_WEIGHT = 0.20`, renormalized) to the
baseline score. The prior is *not* learned from the eval set — it is an authored fixture feature.

- Recall@1 falls **0.909 → 0.818** (−9 pp), task success **0.909 → 0.818**.
- Two extra Recall@1 misses appear (both languages of `s9-shop-cluster` now rank the hot
  `s9-rate` record above the gold `s9-base`), and the stale `s4-old` record is promoted to top-1
  for one query, raising stale rate **0.00 → 0.045**.
- Development set confirms the direction: Recall@1 **1.00 → 0.67**, stale **0.00 → 0.33**.

**Conclusion:** on this fixture the popularity prior *hurts* precision by boosting hot-but-stale
or hot-but-off-target records. No benefit observed. Kept only as an ablation.

### 5.6 Ablation B — evidence-position routing (not a primary treatment)

For `why`/`evidence` queries, cites the **top-2 ranked items by position only**, with **no**
provenance traversal — a deliberate contrast to one-hop evidence.

- Recall@1 / Recall@5 / task success **unchanged** (0.909 / 1.00 / 0.909).
- Evidence correctness **0.00** (0/8): positional routing emits exactly the top-2 items by rank,
  which never equals the gold one-hop support set. For most evidence queries the gold set is a
  single record (positional routing emits two); for `s17` the gold set is the answer **plus** an
  independent evidence record, but positional top-2 does **not** contain `s17-log` (it is far
  outside the top-2), so positional routing still fails to recover it. For the EN `s15` query it
  also cites the off-target `s4-new`/`s4-old` pair.
- No extra cost (re-uses the already-ranked list).

**Conclusion:** position-based evidence routing without provenance fails evidence correctness
entirely (0/8), while one-hop provenance achieves 7/8. This ablation isolates *why* the one-hop
treatment works — the provenance link, not the mere act of emitting multiple citations. The
`evidenceLinks > 0` / `citedId != answerId` / `extraOps > 0` assertions on `s17` prove the
provenance link is genuinely traversed.

---

## 6. Reproduce

```bash
cd "$(git rev-parse --show-toplevel)/experiments/e1"
node run.mjs          # regenerate fixtures/ + results/, print held-out metrics
npm test              # 30 tests: determinism + split-isolation + clustering/cost/experiment regressions
```

Requires only Node.js ≥ 18 (no npm install — zero runtime dependencies). Tested on Node v26.5.0.

Outputs:

- `fixtures/records.json`, `fixtures/queries.json`, `fixtures/split.json` — exact data consumed
- `results/metrics.json` — per-experiment held-out + dev metrics
- `results/outcomes.json` — per-query outcomes (ranked ids, covers, citations, cost trace)
- `results/summary.json` — dataset/split/summary-compression figures
- `results/metrics.csv` — flat table

---

## 7. Tests

- **Determinism** (4 tests): `buildDataset`, `runExperiments`, scorers, and tokenization are
  byte-identical across repeated calls in the same process.
- **Split isolation** (5 tests): every scenario assigned exactly once; paired EN/ZH paraphrases
  land in the same split; held-out and dev query sets are disjoint by scenario; all 8 noise
  records appear in every split; every non-noise record resolves to its scenario.
- **Clustering regression** (5 tests): same-scope different-entity-sets never merge; same-scope
  identical-entity-set merges; partial entity overlap never merges; same entity set in different
  scopes never merges; keyed records merge by `(scope, key)` regardless of entities.
- **Cost regression** (4 tests): reranker `scoringOps == shortlistOps + rerankOps` for every
  query; baseline has `rerankOps == 0`; reranker `meanScoringOps >= baseline meanScoringOps`
  (no shortlist omission); reranker invokes the local scorer once per held-out query (28).
- **Experiment regression** (12 tests): entity index maps `service:ollama`/`service:shop`/
  `service:pipeline` to the exact expected records; `retrieveEntity` stays inside the referenced
  bucket and ranks the gold record first; entity lookup answers entity-annotated answerable
  queries and abstains on entity-less ones; one-hop evidence cites the gold one-hop provenance for
  correctly-answered evidence queries; **one-hop actually traverses a source link for `s17`
  (`evidenceLinks > 0`, `extraOps > 0`, `citedId != answerId`, cites `s17-log`)**; evidence-position
  top-2 does **not** recover `s17-log`; **experiments without a citation mechanism report
  `evidenceCorrectness === null`** (never `0`); **a split with zero evidence queries reports
  `evidenceCorrectness === null` even when citations are emitted** (e.g. the dev split); entity
  lookup is cheaper than baseline.

---

## 8. Limitations

1. **Synthetic ≠ live.** All fixtures are hand-authored and deterministic. Results describe the
   behavior of *this lexical pipeline on this fixture*; they cannot prove live-provider
   retrieval/evidence quality, real latency, or real-user relevance.
2. **Tiny scale.** 28 held-out queries (22 answerable) give coarse estimates; a single
   divergence (e.g., the reranker's 1/28) moves Recall@1 by ~4.5 pp. Treat deltas as directional,
   not precise.
3. **Lexical-only baseline.** The baseline, entity lookup, and reranker are dependency-free
   lexical scorers (BM25 + entity + recency); they are deliberately weak and do not represent the
   production retriever.
4. **Synthetic cost model.** Latency/ops are fixed-formula proxies for relative comparison only,
   not measured wall-clock time.
5. **Authored priors and annotations.** The hit-locality prior, the summary cluster keys, and the
   query entity annotation are all authored fixture features, not learned quantities. The entity
   annotation assumes a (deterministic) cross-language entity resolver already exists; a live
   resolver's extraction errors would further reduce entity-lookup recall.
6. **Evidence correctness is conditional.** It is only defined when a config emits citations **and**
   the split has at least one evidence query to grade; the baseline, entity lookup, reranker, and
   summary emit none, and the dev split contains no evidence queries, so their `n/a` means "no
   citation capability / nothing to grade", not "wrong citations".
7. **Split composition is not balanced for entity coverage.** The dev split contains only
   entity-annotated scenarios, so dev overstates entity-lookup quality (dev 1.00 vs held-out
   0.636). Held-out is the only reliable signal for this treatment.
8. **One-hop evidence is proven only on two paraphrases of a single synthetic scenario.** The
   `evidenceLinks > 0` traversal is demonstrated on `s17` (EN+ZH); the other evidence queries carry
   `sources` only on hypothesis-only records, so their answer records contribute zero link
   traversals. This proves the mechanism, not its breadth on live data.
9. **Optional-model routing is out of scope.** No remote provider is contacted; if a live model
   has no qualified route for an optional experiment, only the optional work is skipped — the
   confirmed retrieval/evidence rules above remain usable. This is stated here rather than tested
   against a live provider.
