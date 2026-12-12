// Round-3 tests for the four PRIMARY treatments: entity lookup (structured
// entity index), one-hop evidence (provenance), plus the two extra ablations
// (hit-locality prior, evidence-position routing).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDataset } from '../lib/data.mjs';
import { buildCorpusStats } from '../lib/scorer.mjs';
import { toItem, buildEntityIndex, retrieveEntity } from '../lib/pipeline.mjs';
import { runExperiments } from '../lib/experiments.mjs';

const dataset = buildDataset();
const stats = buildCorpusStats(dataset.records);
const items = dataset.records.map(toItem);
const index = buildEntityIndex(items);

test('entity index maps service:ollama to exactly the four ollama records', () => {
  const bucket = (index.get('service:ollama') || []).map((it) => it.id).sort();
  assert.deepEqual(bucket, ['s15-exp', 's15-hyp', 's2-experience', 's2-hypothesis']);
});

test('entity index maps service:shop across scenarios (shared entity, distinct scope/keys)', () => {
  const bucket = (index.get('service:shop') || []).map((it) => it.id).sort();
  assert.deepEqual(bucket, ['s16-orders', 's9-base', 's9-rate', 's9-token']);
});

test('retrieveEntity returns only the referenced entity bucket, ranked by baseline score', () => {
  const q = dataset.queries.find((x) => x.id === 's2-deploy-failure-q0-en');
  const ranked = retrieveEntity(q, index, stats);
  const ids = ranked.map((s) => s.item.id);
  assert.ok(ids.length > 0);
  assert.ok(ids.every((id) => id.startsWith('s2-') || id.startsWith('s15-')), 'must stay in ollama bucket');
  assert.equal(ranked[0].item.id, 's2-experience');
});

test('entity lookup answers entity-annotated answerable queries and abstains on entity-less ones', () => {
  const r = runExperiments();
  const { queries, 'entity-lookup': outcomes } = r.outcomes.heldout;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    const o = outcomes[i];
    const expectedAnswered = q.entities.length > 0 && q.answerable;
    assert.equal(o.answered, expectedAnswered,
      `${q.id}: answered=${o.answered} expected=${expectedAnswered}`);
  }
});

test('one-hop evidence: correctly-answered why queries cite the gold one-hop provenance', () => {
  const r = runExperiments();
  const { queries, 'onehop-evidence': outcomes } = r.outcomes.heldout;
  let checked = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    const o = outcomes[i];
    if (q.intent === 'why' && q.answerable && o.answerId === q.answerId) {
      assert.deepEqual([...o.citedIds].sort(), [...q.supports].sort(), `${q.id}`);
      checked++;
    }
  }
  assert.ok(checked >= 2, `expected >=2 correctly-answered evidence queries, got ${checked}`);
});

test('evidence-position (ablation) cites top-2 positions and never matches gold provenance', () => {
  const r = runExperiments();
  const { queries, 'evidence-position': ep, 'onehop-evidence': oh } = r.outcomes.heldout;
  let diverged = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    if (q.intent === 'why' && q.answerable && ep[i].answered) {
      assert.equal(ep[i].citedIds.length, 2, `${q.id}: positional evidence must cite top-2`);
      if (JSON.stringify(ep[i].citedIds) !== JSON.stringify(oh[i].citedIds)) diverged++;
    }
  }
  assert.ok(diverged > 0, 'positional routing must diverge from one-hop provenance');
});

test('entity lookup is cheaper than baseline (scores only the entity bucket)', () => {
  const r = runExperiments();
  const bl = r.experiments.baseline.heldout.cost;
  const el = r.experiments['entity-lookup'].heldout.cost;
  assert.ok(el.meanScoringOps < bl.meanScoringOps,
    `entity lookup ${el.meanScoringOps} should be < baseline ${bl.meanScoringOps}`);
  assert.ok(el.p95LatencyMs < bl.p95LatencyMs,
    `entity lookup p95 ${el.p95LatencyMs} should be < baseline ${bl.p95LatencyMs}`);
});

test('entity index maps service:pipeline to the new one-hop scenario records', () => {
  const bucket = (index.get('service:pipeline') || []).map((it) => it.id).sort();
  assert.deepEqual(bucket, ['s17-experience', 's17-log']);
});

test('one-hop evidence actually traverses a source link for the new scenario', () => {
  const r = runExperiments();
  const { queries, 'onehop-evidence': oh } = r.outcomes.heldout;
  let traversed = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    if (q.id === 's17-rollout-stall-q0-en' || q.id === 's17-rollout-stall-q0-zh') {
      const o = oh[i];
      assert.equal(o.answered, true, `${q.id} must answer`);
      assert.ok(o.evidenceLinks > 0, `${q.id}: evidenceLinks must be > 0 (a source link was followed)`);
      assert.ok(o.cost.extraOps > 0, `${q.id}: extraOps must be > 0 (provenance traversal cost)`);
      assert.ok(o.citedIds.includes('s17-log'), `${q.id}: must cite the real source record`);
      assert.ok(o.citedIds.some((id) => id !== q.answerId), `${q.id}: must cite a record other than the answer`);
      traversed++;
    }
  }
  assert.equal(traversed, 2, 'both EN and ZH paraphrases must traverse provenance');
});

test('evidence-position top-2 does NOT recover the provenance-only evidence for the new scenario', () => {
  const r = runExperiments();
  const { queries, 'evidence-position': ep } = r.outcomes.heldout;
  let checked = 0;
  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    if (q.id.startsWith('s17-rollout-stall-q0-')) {
      assert.ok(!ep[i].citedIds.includes('s17-log'),
        `${q.id}: positional top-2 must not cite the provenance-only evidence record`);
      checked++;
    }
  }
  assert.equal(checked, 2);
});

test('experiments without a citation mechanism report evidenceCorrectness as null', () => {
  const r = runExperiments();
  for (const name of ['baseline', 'entity-lookup', 'reranker', 'summary']) {
    assert.equal(r.experiments[name].heldout.evidenceCorrectness, null,
      `${name}: no citation mechanism => evidenceCorrectness must be null, not 0`);
  }
  assert.equal(typeof r.experiments['onehop-evidence'].heldout.evidenceCorrectness, 'number');
  assert.equal(typeof r.experiments['evidence-position'].heldout.evidenceCorrectness, 'number');
});

test('a split with zero evidence queries reports evidenceCorrectness as null even when citations are emitted', () => {
  const r = runExperiments();
  // dev split has no why/evidence queries (nEvidence = 0)
  for (const name of ['onehop-evidence', 'evidence-position']) {
    assert.equal(r.experiments[name].dev.nEvidence, 0,
      `${name} dev should have 0 evidence queries`);
    assert.equal(r.experiments[name].dev.evidenceCorrectness, null,
      `${name}: dev has no evidence queries => evidenceCorrectness must be null, not 0`);
    assert.equal(r.experiments[name].dev.counts.evidenceCorrectness, null,
      `${name}: dev counts.evidenceCorrectness must be null too`);
  }
  // held-out still has evidence queries, so the citation-capable experiment reports a number
  assert.equal(typeof r.experiments['onehop-evidence'].heldout.evidenceCorrectness, 'number');
});
