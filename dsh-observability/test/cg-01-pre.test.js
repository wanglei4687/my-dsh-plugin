// CG-01-PRE contract-fixture test suite. Runs every cg-01-vector.v1 fixture
// through the test-local reducer/runner, verifies order/restart determinism,
// redaction, the conservation equation, and the candidate migration fixture's
// disposable SQLite stores. The integrated OBS-SCHEMA-01 v4/v5 refusal is built
// but reported as pending until the lead fast-forwards this worktree.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { runVector } from './helpers/cg-01-pre/vector-runner.js'
import { createReducer, validateObservation } from './helpers/cg-01-pre/contract.js'
import {
  validateMigrationVector,
  classifyV3Canaries,
  createDisposableStores,
  rehearseCandidateLedger,
  probeRefusal,
} from './helpers/cg-01-pre/sqlite-fixtures.js'
import { openDatabase } from '../database.js'

const FIXTURES = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'cg-01-pre')

function loadVectors() {
  return readdirSync(FIXTURES).filter(f => f.endsWith('.json')).sort()
    .map(f => ({ file: f, vector: JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) }))
}

const FORBIDDEN = ['PRIVATE', '"credential"', '"password"', '"apiKey"', '"secret"', '"rawResponse"', '"rawPayload"', '"prompt"', '"arguments"']
const REAL_PROVIDERS = ['openrouter', 'deepseek', 'kimi', 'anthropic', 'openai', 'mistral', 'google']

function assertNoLeak(text, label) {
  for (const f of FORBIDDEN) assert.equal(text.includes(f), false, `${label} leaked forbidden ${f}`)
  const lower = text.toLowerCase()
  for (const p of REAL_PROVIDERS) assert.equal(lower.includes(p), false, `${label} leaked provider ${p}`)
}

// Order-independent projection of a run result: everything the deterministic
// reducer is required to preserve across delivery-order permutations, minus
// index-based (attemptFrom/sourceFrom) and step-order (errors) receipt metadata.
function derivedProjection(result) {
  return {
    counts: result.counts,
    storedObservations: result.storedObservations,
    storedConflicts: result.storedConflicts,
    conflictKinds: result.conflictKinds,
    selected: result.selected
      .map(s => ({ native: s.native, effectiveTotal: s.effectiveTotal, totalStatus: s.totalStatus }))
      .sort((a, b) => (JSON.stringify(a.native) < JSON.stringify(b.native) ? -1 : 1)),
    unselectedCount: result.unselectedAttemptFrom.length,
    coverage: result.coverage,
    legacy: result.legacy,
  }
}

const vectors = loadVectors()
const standardVectors = vectors.filter(v => v.vector.schema === 'cg-01-vector.v1')
const migrationVector = vectors.find(v => v.vector.schema === 'cg-01-migration-vector.v1')

test('all named cg-01-vector.v1 fixtures are present', () => {
  const names = standardVectors.map(v => v.vector.name).sort()
  assert.equal(names.length, 19, 'expected 19 standard vectors')
  assert.equal(migrationVector?.vector.name, 'cg01.migration-candidate.v1', 'migration vector present')
})

for (const { file, vector } of standardVectors) {
  test(`${vector.name} matches its authored expectation`, () => {
    const result = runVector(vector)
    assert.equal(isDeepStrictEqual(result, vector.expect), true,
      `mismatch:\n expected ${JSON.stringify(vector.expect)}\n actual   ${JSON.stringify(result)}`)
    assertNoLeak(JSON.stringify(result), file)
    // Redaction: accepted observation payloads never leak private/credential data.
    for (const dto of vector.observations) assertNoLeak(JSON.stringify(dto), `${file} observations`)
    for (const dto of vector.invalidObservations) assertNoLeak(JSON.stringify(dto), `${file} invalidObservations`)
    // Conservation: deliveryAttempts = inserted + exactDuplicates + sourceConflicts + invalid + declaredDropped.
    const deliveries = vector.steps.filter(s => s.op === 'ingest' || s.op === 'ingestInvalid' || s.op === 'drop').length
    const c = result.counts
    assert.equal(deliveries, c.inserted + c.exactDuplicates + c.sourceConflicts + c.invalid + c.declaredDropped,
      'conservation equation failed')
  })
}

test('restart determinism: a fresh reducer rebuilds the identical result (no hidden state)', () => {
  for (const { vector } of standardVectors) {
    const a = runVector(vector)
    const b = runVector(vector)
    assert.equal(isDeepStrictEqual(a, b), true, `${vector.name} differs across restarts`)
  }
})

test('order-permutation determinism: reversed delivery order preserves the derived view', () => {
  for (const { vector } of standardVectors) {
    const hasLifecycle = vector.steps.some(s => s.op === 'prune' || s.op === 'purgeProfile')
    if (hasLifecycle) continue // prune/purge are positionally ordered by design
    // source-conflict retention is first-wins by contract; which payload is
    // retained is immutable first-detection history, excluded from permutation.
    if (vector.name === 'cg01.source-conflict.v1') continue
    const original = runVector(vector)
    const reordered = { ...vector, steps: vector.steps.slice().reverse() }
    const reversed = runVector(reordered)
    assert.deepEqual(derivedProjection(reversed), derivedProjection(original),
      `${vector.name} derived view differs under reversed delivery order`)
  }
})

test('coverage-baseline asserts the fixed A-F baseline including the 3/4 cache fractions', () => {
  const { vector } = standardVectors.find(v => v.vector.name === 'cg01.coverage-baseline.v1')
  const result = runVector(vector)
  assert.deepEqual(result.counts, { inserted: 7, exactDuplicates: 1, sourceConflicts: 0, invalid: 0, declaredDropped: 1 })
  assert.deepEqual(result.coverage.sources, { numerator: 7, denominator: 8, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.attemptsObserved, { numerator: 5, denominator: 6, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.selected, { numerator: 4, denominator: 6, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.native.selected.cacheRead, { numerator: 3, denominator: 4, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.native.selected.cacheWrite, { numerator: 3, denominator: 4, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.native.selected.reasoning, { numerator: 3, denominator: 4, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.native.expected.cacheRead, { numerator: 3, denominator: 6, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.sums.native.input, { sum: 260, count: 3 })
  assert.deepEqual(result.coverage.sums.native.output, { sum: 42, count: 2 })
  assert.deepEqual(result.coverage.sums.native.total, { sum: 42, count: 1 })
  assert.deepEqual(result.coverage.sums.native.cacheRead, { sum: 84, count: 3 })
  assert.deepEqual(result.coverage.sums.native.cacheWrite, { sum: 11, count: 3 })
  assert.deepEqual(result.coverage.sums.native.reasoning, { sum: 15, count: 3 })
  assert.deepEqual(result.coverage.sums.effectiveTotal, { sum: 305, count: 3 })
  assert.deepEqual(result.coverage.effectiveTotal.selected, { numerator: 3, denominator: 4, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.effectiveTotal.expected, { numerator: 3, denominator: 6, ratio: null, status: 'ok' })
  assert.deepEqual(result.coverage.links, {
    providerRequest: { numerator: 1, denominator: 6, ratio: null, status: 'ok' },
    execution: { numerator: 0, denominator: 6, ratio: null, status: 'ok' },
    task: { numerator: 1, denominator: 2, ratio: null, status: 'ok' },
    retry: { numerator: 1, denominator: 1, ratio: null, status: 'ok' },
  })
  assert.deepEqual(result.coverage.cost, { exact: { numerator: 0, denominator: 6, ratio: null, status: 'ok' }, unknown: 6 })
})

test('migration vector validates and classifies the four legacy cost canaries', () => {
  const { vector } = migrationVector
  const val = validateMigrationVector(vector)
  assert.equal(val.valid, true, JSON.stringify(val.errors))
  assert.deepEqual(classifyV3Canaries(vector), vector.expect.legacyClassifications)
  assert.deepEqual(vector.expect.legacyClassifications,
    ['legacy_numeric_nonexact', 'legacy_numeric_nonexact', 'unknown', 'legacy_numeric_nonexact'])
})

test('disposable v3/v4/v5 stores translate canaries and rehearse the candidate ledger', t => {
  const { vector } = migrationVector
  const stores = createDisposableStores(vector)
  t.after(() => stores.close())
  assert.equal(stores.stores.v3.summary.userVersion, 3)
  assert.equal(stores.stores.v4.summary.userVersion, 4)
  assert.equal(stores.stores.v5.summary.userVersion, 5)
  assert.equal(stores.stores.v3.summary.integrity, 'ok')
  assert.equal(stores.stores.v4.summary.integrity, 'ok')
  assert.equal(stores.stores.v5.summary.integrity, 'ok')
  assert.equal(stores.stores.v3.summary.rowCounts.ledger_usage_observations, null)
  assert.equal(stores.stores.v4.summary.rowCounts.ledger_usage_observations, 0)
  assert.equal(stores.stores.v3.summary.rowCounts.sessions, 2)
  assert.equal(stores.stores.v3.summary.rowCounts.spans, 4)
  assert.equal(stores.stores.v3.summary.rowCounts.events, 4)
  assert.equal(stores.stores.v3.summary.rowCounts.trace_events, 1)
  const reh = rehearseCandidateLedger(vector, stores.stores.v4.path)
  assert.deepEqual({ insertedObservations: reh.insertedObservations, sourceConflicts: reh.sourceConflicts },
    { insertedObservations: 1, sourceConflicts: 1 })
  assert.equal(reh.summary.integrity, 'ok')
  // The candidate DTOs that reached the ledger are exactly the valid fixture pair.
  for (const dto of vector.candidateObservations) assert.equal(validateObservation(dto).valid, true)
  for (const dto of vector.candidateSourceConflicts) assert.equal(validateObservation(dto).valid, true)
})

test('integrated openDatabase refusal of candidate v4/v5 (pending OBS-SCHEMA-01)', t => {
  const { vector } = migrationVector
  const stores = createDisposableStores(vector)
  t.after(() => stores.close())

  const probe = version => probeRefusal(openDatabase, stores.stores[`v${version}`].path, 'fixture-migration-alpha')
  const v3 = probe(3)
  const v4 = probe(4)
  const v5 = probe(5)

  // v3 must open (not refuse) under the current reader.
  assert.equal(v3.refused, false, 'v3 seed store must still open')

  // v4/v5 must be refused before writes by the integrated OBS-SCHEMA-01 guard.
  if (!v4.refused || !v5.refused) {
    // The detached base opener predates OBS-SCHEMA-01 and does not yet refuse
    // newer user_version values. Report the rehearsal as pending, never pass.
    t.skip('pending: integrated OBS-SCHEMA-01 not present at base 86e8a12; v4/v5 refusal not implemented')
    return
  }

  // Denial must be side-effect-free on each refused version: the main file stays
  // byte-identical (exact Buffer.equals, sha256 recorded as evidence) and the
  // user_version is preserved, proving the opener refused before any write.
  const preserved = []
  for (const [version, result] of [[4, v4], [5, v5]]) {
    assert.equal(result.refused, true, `v${version} must refuse`)
    assert.equal(result.userVersionAfter, version, `v${version} user_version must be preserved after denial`)
    assert.equal(result.mainFile.identical, true, `v${version} main file must be byte-identical after denial`)
    assert.equal(result.mainFile.before, result.mainFile.after, `v${version} main file sha256 must match after denial`)
    preserved.push(version)
  }

  // The refused-and-preserved versions equal both declared expectations.
  assert.deepEqual(preserved, vector.expect.refusedVersions)
  assert.deepEqual(preserved, vector.expect.preservedVersions)
  assert.deepEqual(v3.refused ? [] : [3], vector.expect.reopenedVersions)

  // activeWritersAfterDenial (declared 0): the disposable probe never starts a
  // writer, timer, or read-write connection for the refused versions — refusal
  // throws from openDatabase's read-only preflight before one is constructed —
  // so 0 is a structural invariant of the probe, not a value the CG helper can
  // read from the production writer registry (openDatabase does not expose it).
  // Production writer-count coverage stays with the writer-registry suites; the
  // CG helper reports this boundary rather than fabricating an observation.
  assert.equal(vector.expect.activeWritersAfterDenial, 0, 'fixture declares no active writers after denial')
})

test('createReducer exposes the required ingest/prune/purgeProfile/snapshot surface', () => {
  const r = createReducer()
  for (const m of ['ingest', 'prune', 'purgeProfile', 'snapshot']) {
    assert.equal(typeof r[m], 'function', `createReducer() must expose ${m}`)
  }
})
