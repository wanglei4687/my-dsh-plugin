// Retrieval + answering pipeline. Retrievable units are "items": either a raw
// record or a background summary. An item exposes a uniform surface
// (content/entities/key/value/occurredAt/priorHits) so every experiment shares
// the same scorer, plus a few evaluation-only fields (coverIds, stale flags,
// hypothesisOnly) used to map answers back to original record gold labels.

import { NOW } from './data.mjs';
import {
  baselineScore,
  localityScore,
  rerankScore,
  isCurrent,
} from './scorer.mjs';

export const TOP_N = 20; // candidate shortlist size for the local reranker

// Convert a raw record into a retrievable item.
export function toItem(record) {
  return {
    id: record.id,
    scope: record.scope,
    content: record.content,
    entities: record.entities,
    key: record.key,
    value: record.value,
    kind: record.kind,
    occurredAt: record.occurredAt,
    priorHits: record.priorHits || 0,
    archived: record.archived,
    supersededBy: record.supersededBy,
    expiresAt: record.expiresAt,
    effective: record.effective,
    // evaluation fields
    coverIds: [record.id],
    staleItem: !isCurrent(record),
    hasStaleSource: false,
    hypothesisSourceIds: [],
    hypothesisOnly: record.kind === 'hypothesis',
    sources: record.sources || [],
  };
}

function scopeMatches(query, item) {
  if (query.scope === 'global') return item.scope === 'global';
  return item.scope === query.scope || item.scope === 'global';
}

function hardExpired(item) {
  if (item.expiresAt && Date.parse(item.expiresAt) <= Date.parse(NOW)) return true;
  return false;
}

function scoreFor(scorerName, query, item, stats, maxHits) {
  if (scorerName === 'locality') return localityScore(query, item, stats, maxHits);
  if (scorerName === 'rerank') return rerankScore(query, item, stats);
  return baselineScore(query, item, stats);
}

// Rank scope-matched, non-expired items for a query. Returns the full ranked
// list (descending score, id ascending as a stable tie-break).
export function retrieve(query, items, stats, maxHits, scorerName = 'baseline') {
  const candidates = items.filter((it) => scopeMatches(query, it) && !hardExpired(it));
  const scored = candidates.map((it) => ({ item: it, score: scoreFor(scorerName, query, it, stats, maxHits) }));
  scored.sort((a, b) => (b.score - a.score) || (a.item.id < b.item.id ? -1 : 1));
  return scored;
}

// Structured entity index: entity key -> items that carry that entity.
export function buildEntityIndex(items) {
  const index = new Map();
  for (const it of items) {
    for (const e of it.entities || []) {
      const key = typeof e === 'string' ? e : (e && e.name) || String(e);
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(it);
    }
  }
  return index;
}

// Entity lookup (E1 treatment): restrict candidates to the structured entity
// bucket(s) the query references, then rank those with the SAME shared baseline
// scorer. A query that references no entity (or an entity with no matching
// record) yields no candidates, so the pipeline abstains — entity lookup alone
// cannot serve plain key/value or directive lookups.
export function retrieveEntity(query, entityIndex, stats) {
  const seen = new Set();
  const candidates = [];
  for (const e of query.entities || []) {
    for (const it of entityIndex.get(e) || []) {
      if (!scopeMatches(query, it) || hardExpired(it)) continue;
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      candidates.push(it);
    }
  }
  const scored = candidates.map((it) => ({ item: it, score: baselineScore(query, it, stats) }));
  scored.sort((a, b) => (b.score - a.score) || (a.item.id < b.item.id ? -1 : 1));
  return scored;
}

// Determine the top-1 answer, applying the fixed reasoning policy: abstain when
// the top item asserts only an unconfirmed hypothesis (no observed fact/experience).
function decide(query, topItem) {
  if (!topItem) return { answered: false, answerId: null, citedIds: [], abstainReason: 'no-candidate' };
  if (topItem.hypothesisOnly) {
    return { answered: false, answerId: null, citedIds: [], abstainReason: 'unconfirmed-hypothesis' };
  }
  return { answered: true, answerId: topItem.id, citedIds: [], abstainReason: null };
}

// Simulated deterministic cost model. Latency is a synthetic cost proxy (the
// harness is fully offline); the constants are fixed and documented.
//
// Cost accounting distinguishes the base lexical pass (shortlistOps = every
// candidate scored once) from the local reranker's second pass (rerankOps =
// shortlist length re-scored). scoringOps is their SUM so the reranker can
// never appear cheaper than the baseline it is built on top of.
function costModel({ shortlistOps, rerankOps, evidenceLinks, flags }) {
  let latency = 0.5 + 0.1 * shortlistOps;
  let invocations = 0;
  let extraOps = 0;
  if (flags.reranker) {
    invocations = 1;
    extraOps += rerankOps;
    latency += 0.3 + 0.15 * rerankOps;
  }
  if (flags.onehopEvidence) {
    extraOps += evidenceLinks;
    latency += 0.2;
  }
  return {
    latencyMs: round(latency),
    scoringOps: shortlistOps + rerankOps,
    shortlistOps,
    rerankOps,
    invocations,
    extraOps,
  };
}

function round(x) {
  return Math.round(x * 1000) / 1000;
}

// Evaluate one query. Returns a per-query outcome plus its cost trace.
export function evaluateQuery(query, items, stats, maxHits, config) {
  const flags = config.flags || {};
  const scorer = config.scorer || 'baseline';
  const byId = config.byId || new Map(items.map((i) => [i.id, i]));

  let ranked;
  let shortlistOps; // candidates scored in the base lexical pass
  let rerankOps = 0; // candidates re-scored in the local rerank pass

  if (scorer === 'rerank') {
    // Two-stage: baseline shortlist, then deterministic local rerank.
    const fullRanked = retrieve(query, items, stats, maxHits, 'baseline');
    const shortlist = fullRanked.slice(0, TOP_N);
    const reranked = shortlist
      .map((s) => ({ item: s.item, score: rerankScore(query, s.item, stats) }))
      .sort((a, b) => (b.score - a.score) || (a.item.id < b.item.id ? -1 : 1));
    ranked = reranked;
    shortlistOps = fullRanked.length;
    rerankOps = shortlist.length;
  } else if (scorer === 'entity') {
    // Entity index lookup: candidates come only from the structured entity bucket.
    ranked = retrieveEntity(query, config.entityIndex, stats);
    shortlistOps = ranked.length;
  } else {
    ranked = retrieve(query, items, stats, maxHits, scorer);
    shortlistOps = ranked.length;
  }

  const topItem = ranked.length ? ranked[0].item : null;
  const decision = decide(query, topItem);

  // Evidence expansion (one hop) for why/evidence queries: cite the answer plus
  // its one-hop provenance (source records that support it).
  let citedIds = [];
  let evidenceLinks = 0;
  if (flags.onehopEvidence && (query.intent === 'why' || query.intent === 'evidence')) {
    if (decision.answered && topItem) {
      citedIds = topItem.coverIds.slice();
      // follow one-hop source links (bounded)
      for (const src of topItem.sources || []) {
        evidenceLinks++;
        if (byId.has(src.id)) citedIds.push(src.id);
        if (evidenceLinks >= 8) break;
      }
      citedIds = [...new Set(citedIds)];
    }
    decision.citedIds = citedIds;
  }

  // Evidence-position routing (extra ablation): cite the top-2 ranked items by
  // rank position only, with NO provenance traversal.
  if (flags.evidencePosition && (query.intent === 'why' || query.intent === 'evidence')) {
    if (decision.answered) {
      citedIds = ranked.slice(0, 2).map((s) => s.item.id);
      decision.citedIds = citedIds;
    }
  }

  const top5Items = ranked.slice(0, 5).map((s) => s.item);
  const top5CoverIds = new Set();
  for (const it of top5Items) for (const id of it.coverIds) top5CoverIds.add(id);

  const outcome = {
    queryId: query.id,
    intent: query.intent,
    answered: decision.answered,
    answerId: decision.answerId,
    citedIds,
    rankedIds: ranked.slice(0, 5).map((s) => s.item.id),
    coverTop1: topItem ? topItem.coverIds : [],
    top5CoverIds: [...top5CoverIds],
    top1StaleItem: topItem ? topItem.staleItem : false,
    top1HasStaleSource: topItem ? topItem.hasStaleSource : false,
    top1HypothesisOnly: topItem ? topItem.hypothesisOnly : false,
    top1CoversHypothesis: topItem
      ? topItem.hypothesisOnly || (topItem.hypothesisSourceIds || []).length > 0
      : false,
    evidenceLinks,
    emitsCitations: !!(flags.onehopEvidence || flags.evidencePosition),
    cost: costModel({ shortlistOps, rerankOps, evidenceLinks, flags }),
  };
  return outcome;
}

// Run every query and aggregate.
export function runQueries(queries, items, stats, maxHits, config) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const outcomes = queries.map((q) =>
    evaluateQuery(q, items, stats, maxHits, { ...config, byId }),
  );
  return { outcomes, byId };
}
