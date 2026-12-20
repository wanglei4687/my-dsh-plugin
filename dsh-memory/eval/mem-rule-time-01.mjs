// dsh-memory/eval/mem-rule-time-01.mjs
// MEM-RULE-TIME-01 reproduction runner. Seeds the four expired-interval keyed
// directives frozen by the MEM-ANSWER-01 pilot into a disposable SQLite store and
// reports whether rules() returns them. Pure SQLite reads: no embedding/provider
// call, no write path change. Runs identically before (buggy: 4 returned) and
// after (corrected: 0 returned) the storage fix.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { openStore } from '../storage-sqlite.js'
import { normalizeRecord } from '../index.js'

// The four expired-interval directive cases frozen by MEM-ANSWER-01 (effective
// [2023-01-01T00:00:00.000Z, 2024-01-01T00:00:00.000Z), closed long before any
// current instant).
export const fourExpiredCases = [
  { id: 'az-firing-stale', project: 'alpha', key: 'pottery.firing_day', value: '每周五晚烧窑' },
  { id: 'gc-kite-paint-stale', project: null, key: 'kite.paint_day', value: '每周六下午补漆' },
  { id: 'ge-seed-sort-stale', project: null, key: 'seedlib.sorting_day', value: 'every Tuesday morning' },
  { id: 'be-bike-stale', project: 'beta', key: 'bikebrake.parts_order', value: 'every first Monday' },
]
export const expiredEffective = { from: '2023-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' }

// Stable fixture identity for the versioned evidence (no write of the fixture to
// disk; the definition itself is the fixture).
export function fixtureIdentity() {
  return createHash('sha256').update(JSON.stringify({ fourExpiredCases, expiredEffective })).digest('hex')
}

export function seedFourExpiredCases(store, emb) {
  for (const c of fourExpiredCases) {
    const project = c.project === null ? null : { key: c.project, path: '/' + c.project }
    store.save('content ' + c.key, [], emb, project, null, null, {
      record: normalizeRecord({ kind: 'directive', key: c.key, value: c.value, effective: expiredEffective }) })
  }
}

export function captureRules(store) {
  const byKey = {}
  for (const c of fourExpiredCases) {
    const scope = c.project === null ? 'global' : 'project'
    const rows = store.rules({ key: c.key, scope, projectKey: c.project })
    byKey[c.key] = { id: c.id, scope, project: c.project, returned: rows.length > 0, value: rows[0]?.recordValue ?? null }
  }
  return byKey
}

export function runReproduction() {
  const dir = mkdtempSync(join(tmpdir(), 'mem-rule-time-01-'))
  const store = openStore(join(dir, 'repro.sqlite3'))
  try {
    const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
    seedFourExpiredCases(store, emb)
    const byKey = captureRules(store)
    const returned = Object.values(byKey).filter(v => v.returned).length
    return {
      fixtureSha256: fixtureIdentity(),
      expiredCaseCount: fourExpiredCases.length,
      returnedCount: returned,
      suppressedCount: fourExpiredCases.length - returned,
      byKey,
    }
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  console.log(JSON.stringify(runReproduction(), null, 2))
}
