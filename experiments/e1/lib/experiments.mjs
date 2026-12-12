// E1 orchestrator: build the synthetic dataset, split it, and evaluate each of
// the four PRIMARY treatments separately against the same baseline, plus two
// EXTRA ablations. Primary (docs/plugin-improvement-plan.md:132): entity lookup,
// one-hop evidence, local reranker, background summary. Extra ablations:
// hit-locality prior, evidence-position routing.

import { buildDataset, NOW, SCENARIO_IDS } from './data.mjs';
import { splitScenarioIds, scenarioOfQuery } from './split.mjs';
import { buildCorpusStats } from './scorer.mjs';
import { toItem, runQueries, buildEntityIndex } from './pipeline.mjs';
import { buildSummaries } from './summary.mjs';
import { aggregate } from './metrics.mjs';

export function runExperiments() {
  const dataset = buildDataset();
  const { heldout: heldoutSids, dev: devSids } = splitScenarioIds();

  const heldoutQueries = dataset.queries.filter((q) => heldoutSids.includes(scenarioOfQuery(q.id)));
  const devQueries = dataset.queries.filter((q) => devSids.includes(scenarioOfQuery(q.id)));

  // Corpus statistics are UNSUPERVISED and label-free: BM25 df/avgdl and the
  // locality maxHits normalization are computed over the FULL synthetic corpus
  // (all records, including those whose scenarios are held-out). This is an
  // intentional simplification — lexical df/avgdl and a global max-prior-hits
  // constant are corpus properties, not query labels, so they cannot leak the
  // held-out answers. They are NOT tuned on any split.
  const stats = buildCorpusStats(dataset.records);
  const maxHits = dataset.records.reduce((m, r) => Math.max(m, r.priorHits || 0), 0);

  // Raw items (baseline / entity-lookup / onehop-evidence / reranker / ablations).
  const rawItems = dataset.records.map(toItem);

  // Structured entity index (entity lookup treatment). Built over the raw corpus.
  const entityIndex = buildEntityIndex(rawItems);

  // Summary corpus (background summary).
  const summary = buildSummaries(dataset.records);
  const summaryStats = buildCorpusStats(summary.items);
  const summaryMaxHits = summary.items.reduce((m, r) => Math.max(m, r.priorHits || 0), 0);

  const configs = {
    baseline: { scorer: 'baseline', flags: {}, items: rawItems, stats, maxHits },
    'entity-lookup': { scorer: 'entity', flags: { entity: true }, items: rawItems, stats, maxHits, entityIndex },
    'onehop-evidence': { scorer: 'baseline', flags: { onehopEvidence: true }, items: rawItems, stats, maxHits },
    reranker: { scorer: 'rerank', flags: { reranker: true }, items: rawItems, stats, maxHits },
    summary: { scorer: 'baseline', flags: {}, items: summary.items, stats: summaryStats, maxHits: summaryMaxHits },
    // Extra ablations (NOT part of the plan's four primary treatments).
    'hit-locality': { scorer: 'locality', flags: { locality: true }, items: rawItems, stats, maxHits },
    'evidence-position': { scorer: 'baseline', flags: { evidencePosition: true }, items: rawItems, stats, maxHits },
  };

  const runHeldout = {};
  const runDev = {};
  for (const [name, cfg] of Object.entries(configs)) {
    runHeldout[name] = runQueries(heldoutQueries, cfg.items, cfg.stats, cfg.maxHits, { scorer: cfg.scorer, flags: cfg.flags, entityIndex: cfg.entityIndex });
    runDev[name] = runQueries(devQueries, cfg.items, cfg.stats, cfg.maxHits, { scorer: cfg.scorer, flags: cfg.flags, entityIndex: cfg.entityIndex });
  }

  // Reranker fallbacks = queries where the reranked top-1 equals the baseline top-1.
  const rerankerFallbacks = runHeldout.reranker.outcomes.filter((o, i) => {
    const base = runHeldout.baseline.outcomes[i];
    return o.answerId === base.answerId && o.rankedIds[0] === base.rankedIds[0];
  }).length;

  const experimentNames = [
    'baseline', 'entity-lookup', 'onehop-evidence', 'reranker', 'summary',
    'hit-locality', 'evidence-position',
  ];
  const experiments = {};
  for (const name of experimentNames) {
    experiments[name] = {
      heldout: aggregate(runHeldout[name].outcomes, heldoutQueries),
      dev: aggregate(runDev[name].outcomes, devQueries),
    };
  }
  experiments.reranker.heldout.cost.fallbacks = rerankerFallbacks;
  experiments.reranker.heldout.cost.fallbackRate =
    runHeldout.reranker.outcomes.length ? rerankerFallbacks / runHeldout.reranker.outcomes.length : 0;

  return {
    dataset: {
      nRecords: dataset.records.length,
      nScenarios: SCENARIO_IDS.length,
      nQueries: dataset.queries.length,
      seed: 'e1-authored-deterministic',
      now: NOW,
    },
    split: {
      train: splitScenarioIds().train.length,
      dev: splitScenarioIds().dev.length,
      heldout: splitScenarioIds().heldout.length,
      heldoutQueries: heldoutQueries.length,
      devQueries: devQueries.length,
    },
    summaryCompression: summary.compression,
    experiments,
    // raw per-query outcomes for reproducibility/debugging
    outcomes: {
      heldout: { queries: heldoutQueries, ...Object.fromEntries(experimentNames.map((n) => [n, runHeldout[n].outcomes])) },
      dev: { queries: devQueries, ...Object.fromEntries(experimentNames.map((n) => [n, runDev[n].outcomes])) },
    },
  };
}
