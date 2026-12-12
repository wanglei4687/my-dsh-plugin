// Deterministic retrieval scorers.
//
// The baseline models "today's hybrid retrieval" with an offline, dependency-free
// proxy: BM25 keyword overlap + exact entity mention + recency decay. Every
// component is deterministic and computed only from the synthetic corpus; no
// provider, model, or live data is involved.
//
// Experiments add well-scoped terms on top of this baseline, never replacing it
// wholesale, so each treatment is a clean ablation measured against the same
// baseline.

import { tokenize, normalizeEntity } from './tokenize.mjs';
import { NOW } from './data.mjs';

export const DAY = 24 * 60 * 60 * 1000;
export const HALFLIFE_DAYS = 30;
export const BM25_SOFTEN = 2.0; // soft-normalization constant for keyword term

// Fixed weights (sum to 1). These are NOT tuned on any evaluation split.
export const WEIGHTS = {
  keyword: 0.60,
  entity: 0.25,
  recency: 0.15,
};

// Extra weight given to the hit-locality prior in the locality experiment,
// renormalized with the baseline weights.
export const LOCALITY_WEIGHT = 0.20;

// Fixed local-reranker weights (sum to 1).
export const RERANK_WEIGHTS = {
  keyword: 0.40,
  entity: 0.15,
  recency: 0.10,
  currentness: 0.20,
  valueMatch: 0.10,
  keyMatch: 0.05,
};

// Build per-language corpus statistics (document frequency, doc lengths).
export function buildCorpusStats(records) {
  const stats = { en: { df: new Map(), N: 0, avgdl: 0 }, zh: { df: new Map(), N: 0, avgdl: 0 } };
  for (const lang of ['en', 'zh']) {
    const df = new Map();
    let totalLen = 0;
    let N = 0;
    for (const r of records) {
      const toks = tokenize(r.content[lang], lang);
      for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
      totalLen += toks.length;
      N++;
    }
    stats[lang].df = df;
    stats[lang].N = N;
    stats[lang].avgdl = N ? totalLen / N : 1;
  }
  return stats;
}

export function bm25(queryTokens, docTokens, langStats) {
  const k1 = 1.2;
  const b = 0.75;
  const dl = docTokens.length;
  const avgdl = langStats.avgdl || 1;
  const tf = new Map();
  for (const t of docTokens) tf.set(t, (tf.get(t) || 0) + 1);
  let score = 0;
  for (const t of new Set(queryTokens)) {
    const df = langStats.df.get(t);
    if (!df) continue;
    const f = tf.get(t) || 0;
    if (f === 0) continue;
    const idf = Math.log(1 + (langStats.N - df + 0.5) / (df + 0.5));
    score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / avgdl)));
  }
  return score / (score + BM25_SOFTEN); // soft-normalize to (0,1)
}

function entityName(entityKey) {
  const i = entityKey.indexOf(':');
  return i === -1 ? entityKey : entityKey.slice(i + 1);
}

// Fraction of a record's entity keys whose name appears verbatim in the query.
export function entityScore(queryText, record) {
  if (!record.entities || record.entities.length === 0) return 0;
  const q = queryText.toLowerCase();
  let matched = 0;
  for (const e of record.entities) {
    if (q.includes(entityName(e).toLowerCase())) matched++;
  }
  return matched / record.entities.length;
}

export function recencyScore(record) {
  const ageDays = Math.max(0, (Date.parse(NOW) - Date.parse(record.occurredAt)) / DAY);
  return Math.exp(-ageDays / HALFLIFE_DAYS);
}

export function isCurrent(record) {
  if (record.archived) return false;
  if (record.supersededBy) return false;
  if (record.expiresAt && Date.parse(record.expiresAt) <= Date.parse(NOW)) return false;
  if (record.effective && record.effective.to && Date.parse(record.effective.to) < Date.parse(NOW)) return false;
  return true;
}

export function isStale(record) {
  return !isCurrent(record);
}

// Canonical-value exact match: does the query text contain the record's
// canonical value (for keyed facts/directives)?
export function valueMatchScore(queryText, record) {
  if (!record.value) return 0;
  return queryText.toLowerCase().includes(String(record.value).toLowerCase()) ? 1 : 0;
}

// Canonical-key match: does the query text mention tokens derived from the
// record's canonical key (e.g. "docs.language" -> "language", "docs")?
export function keyMatchScore(queryText, record) {
  if (!record.key) return 0;
  const q = queryText.toLowerCase();
  const parts = record.key.toLowerCase().split('.').filter(Boolean);
  let matched = 0;
  for (const p of parts) if (q.includes(p)) matched++;
  return parts.length ? matched / parts.length : 0;
}

// --- Baseline scoring -------------------------------------------------------

export function baselineComponents(query, record, stats) {
  const langStats = stats[query.lang];
  const qt = tokenize(query.text, query.lang);
  const dt = tokenize(record.content[query.lang], query.lang);
  return {
    keyword: bm25(qt, dt, langStats),
    entity: entityScore(query.text, record),
    recency: recencyScore(record),
  };
}

export function baselineScore(query, record, stats) {
  const c = baselineComponents(query, record, stats);
  return WEIGHTS.keyword * c.keyword + WEIGHTS.entity * c.entity + WEIGHTS.recency * c.recency;
}

// Locality prior normalized over the whole corpus.
export function localityPrior(record, maxHits) {
  return maxHits > 0 ? (record.priorHits || 0) / maxHits : 0;
}

// Hit-locality treatment score: baseline + locality prior, renormalized.
export function localityScore(query, record, stats, maxHits) {
  const c = baselineComponents(query, record, stats);
  const loc = localityPrior(record, maxHits);
  const w = WEIGHTS;
  const total = 1 + LOCALITY_WEIGHT;
  return (
    (w.keyword * c.keyword + w.entity * c.entity + w.recency * c.recency + LOCALITY_WEIGHT * loc) /
    total
  );
}

// --- Local reranker ---------------------------------------------------------

export function rerankComponents(query, record, stats) {
  const c = baselineComponents(query, record, stats);
  return {
    keyword: c.keyword,
    entity: c.entity,
    recency: c.recency,
    currentness: isCurrent(record) ? 1 : 0,
    valueMatch: valueMatchScore(query.text, record),
    keyMatch: keyMatchScore(query.text, record),
  };
}

export function rerankScore(query, record, stats) {
  const c = rerankComponents(query, record, stats);
  const w = RERANK_WEIGHTS;
  return (
    w.keyword * c.keyword +
    w.entity * c.entity +
    w.recency * c.recency +
    w.currentness * c.currentness +
    w.valueMatch * c.valueMatch +
    w.keyMatch * c.keyMatch
  );
}

// Normalize an entity key (re-exported for use by the evidence router).
export { normalizeEntity };
