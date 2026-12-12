// Split-isolation tests: paired paraphrases stay together, splits are disjoint,
// and every scenario is assigned exactly once.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDataset } from '../lib/data.mjs';
import { splitByScenario, splitScenarioIds, scenarioOfQuery, scenarioOfRecord } from '../lib/split.mjs';

const dataset = buildDataset();
const split = splitByScenario(dataset);

test('every scenario is assigned to exactly one split', () => {
  const { train, dev, heldout } = splitScenarioIds();
  const all = [...train, ...dev, ...heldout];
  assert.equal(new Set(all).size, all.length, 'duplicate scenario assignment');
});

test('paired EN/ZH paraphrases land in the same split', () => {
  const part = {};
  for (const q of dataset.queries) {
    const sid = scenarioOfQuery(q.id);
    for (const key of ['train', 'dev', 'heldout']) {
      if (split[key].queries.some((x) => x.id === q.id)) {
        if (part[sid] && part[sid] !== key) assert.fail(`scenario ${sid} split across splits`);
        part[sid] = key;
      }
    }
  }
});

test('held-out and development query sets are disjoint by scenario', () => {
  const heldSids = new Set(split.heldout.queries.map((q) => scenarioOfQuery(q.id)));
  const devSids = new Set(split.dev.queries.map((q) => scenarioOfQuery(q.id)));
  for (const sid of heldSids) assert.ok(!devSids.has(sid), `${sid} appears in both heldout and dev`);
});

test('noise distractor records appear in every split (corpus-level)', () => {
  for (const key of ['train', 'dev', 'heldout']) {
    const noise = split[key].records.filter((r) => r.id.startsWith('noise-'));
    assert.equal(noise.length, 8, `${key} should carry all 8 noise records`);
  }
});

test('scenarioOfRecord resolves every non-noise record', () => {
  for (const r of dataset.records) {
    if (!r.id.startsWith('noise-')) {
      const sid = scenarioOfRecord(r.id);
      assert.ok(sid, `unresolved record ${r.id}`);
    }
  }
});
