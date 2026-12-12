// Regression tests for background-summary clustering (E4).
// The cluster key must be (scope, sorted entity SET): records that merely share
// ONE entity (but differ in the full set) must NOT be merged; records with the
// identical entity set in the same scope MUST be merged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSummaries } from '../lib/summary.mjs';

function rec(id, scope, entities, key = null) {
  return {
    id,
    scope,
    kind: 'fact',
    key,
    value: null,
    content: { en: `${id} en text`, zh: `${id} 中文` },
    entities,
    occurredAt: '2026-12-01T00:00:00.000Z',
    recordedAt: '2026-12-01T00:00:00.000Z',
    effective: { from: '2026-12-01T00:00:00.000Z' },
    archived: false,
    supersededBy: null,
    expiresAt: null,
    sources: [],
    priorHits: 1,
  };
}

test('same scope + different entity sets are never merged', () => {
  const items = buildSummaries([
    rec('a', 'global', ['service:ollama']),
    rec('b', 'global', ['service:shop']),
  ]).items;
  assert.equal(items.length, 2, 'two different services must stay separate');
  for (const it of items) assert.equal(it.coverIds.length, 1, 'no summary should be formed');
});

test('same scope + identical entity set are merged into one summary', () => {
  const { items, compression } = buildSummaries([
    rec('a', 'global', ['service:ollama']),
    rec('b', 'global', ['service:ollama']),
  ]);
  assert.equal(items.length, 1, 'identical entity sets must merge');
  assert.equal(items[0].kind, 'summary');
  assert.deepEqual([...items[0].coverIds].sort(), ['a', 'b']);
  assert.equal(compression.summaries, 1);
});

test('sharing one entity but differing in the full set is NOT merged', () => {
  const items = buildSummaries([
    rec('a', 'global', ['service:ollama', 'service:shop']),
    rec('b', 'global', ['service:ollama']),
  ]).items;
  assert.equal(items.length, 2, 'partial entity overlap must not merge');
  for (const it of items) assert.equal(it.coverIds.length, 1);
});

test('same entity set in DIFFERENT scopes is NOT merged', () => {
  const items = buildSummaries([
    rec('a', 'global', ['service:ollama']),
    rec('b', 'project:a', ['service:ollama']),
  ]).items;
  assert.equal(items.length, 2, 'scope must be part of the cluster key');
  for (const it of items) assert.equal(it.coverIds.length, 1);
});

test('keyed records cluster by (scope, key), independent of entities', () => {
  const { items } = buildSummaries([
    rec('a', 'global', ['service:ollama'], 'docs.language'),
    rec('b', 'global', ['service:shop'], 'docs.language'),
  ]);
  assert.equal(items.length, 1, 'same (scope, key) must merge even with different entities');
  assert.deepEqual([...items[0].coverIds].sort(), ['a', 'b']);
});
