// Deterministic split of scenarios into training / development / held-out sets.
//
// Splitting is performed at the SCENARIO level, never at the query level, so
// that the English and Chinese paraphrases of the same underlying scenario
// always land in the same split. This guarantees a paired question can never
// leak between the training signal and the evaluation set.
//
// Assignment is a fixed, explicit map (not runtime randomness) so the split is
// byte-for-byte reproducible. Held-out deliberately contains at least one
// scenario for each failure class the experiments measure (stale supersession,
// unsupported abstention, one-hop evidence, plain retrieval).

import { SCENARIO_IDS } from './data.mjs';

const ASSIGNMENT = {
  // training: corpus-only. These scenarios contribute records to the label-free
  // lexical statistics (BM25 df/avgdl) and act as retrieval distractors, but are
  // NEVER evaluated. They do NOT derive the hit-locality prior — priorHits is an
  // authored fixture feature assigned in data.mjs, not learned from any split.
  's5-user-name': 'train',
  's6-build-command': 'train',
  's8-routing-policy': 'train',
  's10-timezone': 'train',

  // development: secondary sanity check; thresholds are NOT tuned on it.
  's4-eval-endpoint': 'dev',
  's7-offline-save': 'dev',
  's11-sibling-plugin': 'dev',

  // held-out: primary evaluation set.
  's1-docs-language': 'heldout',
  's2-deploy-failure': 'heldout',
  's3-postgres-timeout': 'heldout',
  's9-shop-cluster': 'heldout',
  's12-retry-policy': 'heldout',
  's13-cache-ttl': 'heldout',
  's14-embedding-offline': 'heldout',
  's15-abstain-diagnosis': 'heldout',
  's16-shop-orders': 'heldout',
  's17-rollout-stall': 'heldout',
};

// Map a numeric scenario prefix ("s1") to its full scenario id ("s1-docs-language").
const PREFIX_TO_ID = new Map(SCENARIO_IDS.map((id) => [id.match(/^(s\d+)/)[1], id]));

export function splitScenarioIds() {
  const train = [];
  const dev = [];
  const heldout = [];
  for (const id of SCENARIO_IDS) {
    const part = ASSIGNMENT[id];
    if (!part) throw new Error(`Scenario ${id} is missing from the split assignment`);
    if (part === 'train') train.push(id);
    else if (part === 'dev') dev.push(id);
    else heldout.push(id);
  }
  return { train, dev, heldout };
}

export function scenarioOfQuery(queryId) {
  const m = queryId.match(/^(s\d+-[a-z-]+?)-q\d+-(?:en|zh)$/);
  if (!m) throw new Error(`Cannot derive scenario from query id ${queryId}`);
  return m[1];
}

export function scenarioOfRecord(recordId) {
  if (recordId.startsWith('noise-')) return 'noise';
  const m = recordId.match(/^(s\d+)-/);
  if (!m) throw new Error(`Cannot derive scenario from record id ${recordId}`);
  const full = PREFIX_TO_ID.get(m[1]);
  if (!full) throw new Error(`Unknown scenario prefix in record id ${recordId}`);
  return full;
}

export function splitByScenario(dataset) {
  const { train, dev, heldout } = splitScenarioIds();
  const partOf = (sid) => {
    if (train.includes(sid)) return 'train';
    if (dev.includes(sid)) return 'dev';
    if (heldout.includes(sid)) return 'heldout';
    return null;
  };

  const splits = { train: { records: [], queries: [] }, dev: { records: [], queries: [] }, heldout: { records: [], queries: [] } };

  // Records: scenario-tied records go to their scenario's split; noise records
  // are corpus distractors and are added to every split (they are not gold
  // targets and carry no query).
  for (const r of dataset.records) {
    const sid = scenarioOfRecord(r.id);
    if (sid === 'noise') {
      for (const key of ['train', 'dev', 'heldout']) splits[key].records.push(r);
      continue;
    }
    const part = partOf(sid);
    if (!part) throw new Error(`Record ${r.id} scenario ${sid} has no split`);
    splits[part].records.push(r);
  }

  for (const q of dataset.queries) {
    const sid = scenarioOfQuery(q.id);
    const part = partOf(sid);
    if (!part) throw new Error(`Query ${q.id} scenario ${sid} has no split`);
    splits[part].queries.push(q);
  }

  return splits;
}
