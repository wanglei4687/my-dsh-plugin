// Single entry point to reproduce the entire E1 evaluation.
//   node run.mjs
// Writes fixtures/ (records, queries, split) and results/ (metrics + outcomes).

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildDataset } from './lib/data.mjs';
import { splitByScenario, splitScenarioIds } from './lib/split.mjs';
import { runExperiments } from './lib/experiments.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)));
const FIXTURES = join(ROOT, 'fixtures');
const RESULTS = join(ROOT, 'results');
mkdirSync(FIXTURES, { recursive: true });
mkdirSync(RESULTS, { recursive: true });

// --- fixtures (the exact synthetic data the run consumed) ---
const dataset = buildDataset();
const split = splitByScenario(dataset);
writeFileSync(join(FIXTURES, 'records.json'), JSON.stringify(dataset.records, null, 2));
writeFileSync(join(FIXTURES, 'queries.json'), JSON.stringify(dataset.queries, null, 2));
writeFileSync(
  join(FIXTURES, 'split.json'),
  JSON.stringify(
    {
      assignment: Object.fromEntries(
        splitScenarioIds().train.map((s) => [s, 'train'])
          .concat(splitScenarioIds().dev.map((s) => [s, 'dev']))
          .concat(splitScenarioIds().heldout.map((s) => [s, 'heldout'])),
      ),
      counts: {
        train: split.train.records.filter((r) => !r.id.startsWith('noise-')).length,
        dev: split.dev.records.filter((r) => !r.id.startsWith('noise-')).length,
        heldout: split.heldout.records.filter((r) => !r.id.startsWith('noise-')).length,
        trainQueries: split.train.queries.length,
        devQueries: split.dev.queries.length,
        heldoutQueries: split.heldout.queries.length,
      },
    },
    null,
    2,
  ),
);

// --- results ---
const result = runExperiments();
writeFileSync(join(RESULTS, 'metrics.json'), JSON.stringify(result.experiments, null, 2));
writeFileSync(join(RESULTS, 'summary.json'), JSON.stringify({ dataset: result.dataset, split: result.split, summaryCompression: result.summaryCompression }, null, 2));
writeFileSync(join(RESULTS, 'outcomes.json'), JSON.stringify(result.outcomes, null, 2));
writeFileSync(join(RESULTS, 'metrics.csv'), toCSV(result.experiments));

// --- console summary ---
console.log(JSON.stringify(
  {
    dataset: result.dataset,
    split: result.split,
    summaryCompression: result.summaryCompression,
    heldoutMetrics: {
      baseline: result.experiments.baseline.heldout,
      'entity-lookup': result.experiments['entity-lookup'].heldout,
      'onehop-evidence': result.experiments['onehop-evidence'].heldout,
      reranker: result.experiments.reranker.heldout,
      summary: result.experiments.summary.heldout,
      'hit-locality': result.experiments['hit-locality'].heldout,
      'evidence-position': result.experiments['evidence-position'].heldout,
    },
  },
  null,
  2,
));

function toCSV(experiments) {
  const header = [
    'experiment', 'split', 'nQueries', 'nAnswerable', 'nUnsupported', 'nEvidence',
    'recallAt1', 'recallAt5', 'taskSuccess', 'evidenceCorrectness',
    'hypothesisContamination', 'staleRate', 'unsupportedRate',
    'p95LatencyMs', 'meanLatencyMs', 'meanScoringOps', 'meanShortlistOps', 'meanRerankOps',
    'invocations', 'fallbacks',
  ];
  const rows = [header.join(',')];
  for (const [name, ex] of Object.entries(experiments)) {
    for (const splitName of ['heldout', 'dev']) {
      const m = ex[splitName];
      rows.push([
        name, splitName, m.nQueries, m.nAnswerable, m.nUnsupported, m.nEvidence,
        m.recallAt1, m.recallAt5, m.taskSuccess,
        m.evidenceCorrectness == null ? 'NA' : m.evidenceCorrectness,
        m.hypothesisContamination, m.staleRate, m.unsupportedRate,
        m.cost.p95LatencyMs, m.cost.meanLatencyMs, m.cost.meanScoringOps,
        m.cost.meanShortlistOps, m.cost.meanRerankOps,
        m.cost.invocations, m.cost.fallbacks ?? 0,
      ].join(','));
    }
  }
  return rows.join('\n') + '\n';
}
