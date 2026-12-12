// Regression tests for cost accounting (E4 local reranker).
// The reranker's scoringOps must include BOTH the base lexical shortlist pass
// (shortlistOps) and the second rerank pass (rerankOps), so it can never appear
// cheaper than the baseline it is built on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runExperiments } from '../lib/experiments.mjs';

test('reranker scoringOps equals shortlistOps + rerankOps for every query', () => {
  const r = runExperiments();
  for (const o of r.outcomes.heldout.reranker) {
    assert.equal(o.cost.scoringOps, o.cost.shortlistOps + o.cost.rerankOps,
      `${o.queryId}: scoringOps must sum both passes`);
    assert.ok(o.cost.rerankOps > 0, `${o.queryId}: rerank pass must score candidates`);
  }
});

test('baseline has no rerank pass (meanRerankOps = 0, scoringOps = shortlistOps)', () => {
  const r = runExperiments();
  for (const o of r.outcomes.heldout.baseline) {
    assert.equal(o.cost.rerankOps, 0);
    assert.equal(o.cost.scoringOps, o.cost.shortlistOps);
  }
});

test('reranker meanScoringOps is not below baseline (no shortlist omission)', () => {
  const r = runExperiments();
  const bl = r.experiments.baseline.heldout.cost;
  const rk = r.experiments.reranker.heldout.cost;
  assert.ok(rk.meanScoringOps >= bl.meanScoringOps,
    `reranker ${rk.meanScoringOps} should be >= baseline ${bl.meanScoringOps}`);
  assert.ok(rk.meanShortlistOps > 0);
  assert.ok(rk.meanRerankOps > 0);
});

test('reranker invokes the local scorer once per held-out query', () => {
  const r = runExperiments();
  assert.equal(r.experiments.reranker.heldout.cost.invocations, 28);
});
