// Background summary (E4): deterministic offline extractive consolidation.
// Records are clustered into one summary item when they share the SAME key in
// the SAME scope — `(scope, key)` — or, for entity-bearing records without a
// key, when they carry the EXACT SAME SET of entities in the same scope —
// `(scope, sorted entity set)`. Records that differ in scope, or that share an
// entity but not the full entity set, are NOT merged. A cluster of >=2 records
// becomes one summary item whose text is the concatenation of its sources
// (current AND stale, modelling a naive consolidation that does not filter
// superseded/archived content). Singletons stay raw items.

import { isCurrent } from './scorer.mjs';

// Normalize an entity to its string key. The synthetic fixture stores entities
// as plain strings ('service:ollama'); object-shaped entities are tolerated
// defensively but are not produced by this fixture.
function entityName(e) {
  return typeof e === 'string' ? e : (e && e.name) || String(e);
}

function entityKey(record) {
  return [...new Set(record.entities.map(entityName))].sort().join('|');
}

function clusterKey(record) {
  if (record.key) return record.scope + '|key|' + record.key;
  if (record.entities.length > 0) return record.scope + '|ent|' + entityKey(record);
  return record.scope + '|single|' + record.id;
}

// UTF-16 code-unit length of a record's bilingual text. This is a proxy for
// "text size", NOT a model-token count (no tokenizer is used anywhere in E1).
function codeUnits(obj) {
  return (obj.en.length + obj.zh.length);
}

function buildSummaryItem(clusterRecords, n) {
  const sorted = [...clusterRecords].sort((a, b) => (a.id < b.id ? -1 : 1));
  const en = sorted.map((r) => r.content.en).join(' ');
  const zh = sorted.map((r) => r.content.zh).join(' ');
  const entities = [];
  for (const r of sorted) for (const e of r.entities) if (!entities.includes(e)) entities.push(e);
  const occurredAt = sorted.reduce((m, r) => (r.occurredAt > m ? r.occurredAt : m), sorted[0].occurredAt);
  const priorHits = sorted.reduce((m, r) => Math.max(m, r.priorHits || 0), 0);
  const staleSourceIds = sorted.filter((r) => !isCurrent(r)).map((r) => r.id);
  const hypothesisSourceIds = sorted.filter((r) => r.kind === 'hypothesis').map((r) => r.id);
  const hypothesisOnly = sorted.every((r) => r.kind === 'hypothesis');
  return {
    id: 'sum-' + n,
    scope: sorted[0].scope,
    content: { en, zh },
    entities,
    key: sorted[0].key || null,
    value: null,
    kind: 'summary',
    occurredAt,
    priorHits,
    archived: false,
    supersededBy: null,
    expiresAt: null,
    effective: { from: sorted.reduce((m, r) => (r.effective.from < m ? r.effective.from : m), sorted[0].effective.from) },
    sources: [],
    // evaluation fields
    coverIds: sorted.map((r) => r.id),
    staleItem: false,
    hasStaleSource: staleSourceIds.length > 0,
    staleSourceIds,
    hypothesisSourceIds,
    hypothesisOnly,
  };
}

export function buildSummaries(records) {
  const clusters = new Map();
  for (const r of records) {
    const k = clusterKey(r);
    if (!clusters.has(k)) clusters.set(k, []);
    clusters.get(k).push(r);
  }

  const items = [];
  const rawCount = records.length;
  let n = 0;
  for (const [, members] of [...clusters.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (members.length >= 2) {
      n += 1;
      items.push(buildSummaryItem(members, n));
    } else {
      // singleton: pass through as a raw item
      const r = members[0];
      items.push({
        id: r.id,
        scope: r.scope,
        content: r.content,
        entities: r.entities,
        key: r.key,
        value: r.value,
        kind: r.kind,
        occurredAt: r.occurredAt,
        priorHits: r.priorHits || 0,
        archived: r.archived,
        supersededBy: r.supersededBy,
        expiresAt: r.expiresAt,
        effective: r.effective,
        sources: r.sources || [],
        coverIds: [r.id],
        staleItem: !isCurrent(r),
        hasStaleSource: false,
        hypothesisSourceIds: [],
        hypothesisOnly: r.kind === 'hypothesis',
      });
    }
  }

  const rawCodeUnits = records.reduce((s, r) => s + codeUnits(r.content), 0);
  const summaryCodeUnits = items.reduce((s, it) => s + codeUnits(it.content), 0);
  const staleSummaries = items.filter((it) => it.hasStaleSource).length;

  return {
    items,
    compression: {
      rawRecords: rawCount,
      consolidatedRecords: items.length,
      recordReduction: 1 - items.length / rawCount,
      rawCodeUnits,
      summaryCodeUnits,
      codeUnitReduction: 1 - summaryCodeUnits / rawCodeUnits,
      summaries: n,
      staleSummaries,
    },
  };
}
