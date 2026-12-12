// Determinism tests: the dataset and the full evaluation are byte-for-byte
// reproducible across repeated runs in the same process.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDataset } from '../lib/data.mjs';
import { runExperiments } from '../lib/experiments.mjs';
import { buildCorpusStats, baselineScore, localityScore, rerankScore } from '../lib/scorer.mjs';
import { tokenize } from '../lib/tokenize.mjs';

test('buildDataset is deterministic', () => {
  const a = buildDataset();
  const b = buildDataset();
  assert.deepEqual(a, b, 'dataset differs across builds');
});

test('runExperiments metrics are deterministic', () => {
  const a = runExperiments();
  const b = runExperiments();
  assert.deepEqual(a.experiments, b.experiments, 'metrics differ across runs');
  assert.deepEqual(a.summaryCompression, b.summaryCompression, 'summary compression differs');
});

test('scorers are deterministic', () => {
  const dataset = buildDataset();
  const stats = buildCorpusStats(dataset.records);
  const maxHits = dataset.records.reduce((m, r) => Math.max(m, r.priorHits || 0), 0);
  const q = dataset.queries[0];
  const r = dataset.records[0];
  const run1 = [
    baselineScore(q, r, stats),
    localityScore(q, r, stats, maxHits),
    rerankScore(q, r, stats),
  ];
  const run2 = [
    baselineScore(q, r, stats),
    localityScore(q, r, stats, maxHits),
    rerankScore(q, r, stats),
  ];
  assert.deepEqual(run1, run2, 'scorer output differs across calls');
});

test('tokenization is deterministic', () => {
  assert.deepEqual(tokenize('The failed deploy', 'en'), tokenize('The failed deploy', 'en'));
  assert.deepEqual(tokenize('部署失败', 'zh'), tokenize('部署失败', 'zh'));
});
