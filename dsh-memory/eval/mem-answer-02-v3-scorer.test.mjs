// Focused tests for pure MEM-ANSWER-02 v3 aggregation. Uses only tiny disjoint
// synthetic controls; never loads any corpus or touches retrieval/providers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { pairedClusterBootstrap } from './mem-answer-02-scorer.mjs'
import { aggregateReplays, toPairedRows, bootstrapMetric } from './mem-answer-02-v3-scorer.mjs'

const IDS = [
  'syn-r1', 'syn-r2', 'syn-t1', 'syn-t2', 'syn-x1', 'syn-x2',
  'syn-leak', 'syn-neg', 'syn-cf', 'syn-st',
  'syn-ck4', 'syn-ck5',
  ...Array.from({ length: 60 }, (_, i) => `syn-bs-${i}`),
]
const knownIds = new Set(IDS)
const DENIAL_CTX = { decision: 'denied', requestedScope: 'global', authorizedScope: 'project:syn', retrievalContentAllowed: false }

function row(overrides = {}) {
  return {
    scenario: 'syn-s1',
    cluster: 'syn-c1',
    direction: 'en-to-en',
    kind: 'fact',
    route: 'q0',
    family: 'semantic',
    gold: { state: 'answer', answerIds: ['syn-r1'], topicalIds: [] },
    arms: {
      q0: { returnedIds: [], success: true },
      candidate: { returnedIds: [], success: true },
    },
    ...overrides,
  }
}

// Test fixture builder: explicitly assigns expected strata and routes, never corpus IO.
function expectedFor(rows, { routesByScenario = {}, strataByScenario = {} } = {}) {
  const seen = new Set()
  const out = []
  for (const r of rows) {
    if (seen.has(r.scenario)) continue
    seen.add(r.scenario)
    const strata = Object.hasOwn(strataByScenario, r.scenario)
      ? strataByScenario[r.scenario]
      : r.strata ?? (r.gold.state === 'denial' ? ['denial', 'unsupported-value-emission'] : r.gold.state !== 'answer' ? ['unsupported-value-emission'] : [])
    const decl = {
      scenario: r.scenario,
      cluster: r.cluster,
      direction: r.direction,
      kind: r.kind,
      family: r.family,
      gold: r.gold,
      routes: routesByScenario[r.scenario] ?? [r.route],
      strata,
    }
    if (r.denialContext !== undefined || r.gold.state === 'denial') decl.denialContext = r.denialContext ?? DENIAL_CTX
    out.push(decl)
  }
  return out
}

function agg(rows, extraOptions = {}) {
  const expectedCases = extraOptions.expectedCases ?? expectedFor(rows, extraOptions)
  return aggregateReplays(rows, { knownIds, expectedCases, ...extraOptions })
}

test('semantic cells key exact direction/state/kind/route and keep exact integer denominators', () => {
  const gold1 = { state: 'answer', answerIds: ['syn-r1'], topicalIds: ['syn-t1'], exactEligible: true, exactValue: 'V1' }
  const gold2 = { state: 'answer', answerIds: ['syn-r2'], topicalIds: ['syn-t2'], exactEligible: true, exactValue: 'V2' }
  const gold3 = { state: 'answer', answerIds: ['syn-r1'], topicalIds: [], exactEligible: true, exactValue: 'E3' }
  const rows = [
    row({
      scenario: 'syn-a1', cluster: 'org-a', gold: gold1,
      arms: {
        q0: { returnedIds: ['syn-r1', 'syn-t1'], success: true, exactValue: 'V1' },
        candidate: { returnedIds: ['syn-t1'], success: true },
      },
    }),
    row({
      scenario: 'syn-a2', cluster: 'org-b', gold: gold2,
      arms: {
        q0: { returnedIds: ['syn-t2', 'syn-x1'], success: true },
        candidate: null,
      },
    }),
    row({
      scenario: 'syn-a3', cluster: 'org-b', gold: gold3,
      arms: {
        q0: { returnedIds: ['syn-r1', 'syn-x1', 'syn-x2'], success: false, error: true, truncated: true, fallback: true, exactValue: 'E3' },
        candidate: { returnedIds: [], success: true },
      },
    }),
  ]
  const report = agg(rows)
  assert.equal(report.complete, true)
  assert.deepEqual(Object.keys(report.semantic), ['en-to-en/answer/fact/q0'])
  const cell = report.semantic['en-to-en/answer/fact/q0']
  assert.equal(cell.scenarioCount, 3)
  assert.equal(cell.expectedScenarioCount, 3)
  assert.equal(cell.missingScenarioCount, 0)
  assert.equal(cell.clusterCount, 2)
  assert.deepEqual(
    { missing: cell.arms.q0.missing, error: cell.arms.q0.error, truncated: cell.arms.q0.truncated, fallback: cell.arms.q0.fallback, unmapped: cell.arms.q0.unmapped },
    { missing: 0, error: 1, truncated: 1, fallback: 1, unmapped: 0 },
  )
  assert.equal(cell.arms.candidate.missing, 1)
})

test('status counts distinguish omitted returnedIds from explicit empty arrays and ratios null on zero denominators', () => {
  const report = agg([
    row({
      arms: {
        q0: { returnedIds: [], success: true },
        candidate: { success: true },
      },
    }),
  ])
  const cell = report.semantic['en-to-en/answer/fact/q0']
  assert.equal(cell.arms.q0.missing, 0)
  assert.equal(cell.arms.q0.empty, 1)
  assert.equal(cell.arms.candidate.missing, 1)
  assert.equal(cell.arms.candidate.empty, 0)
  assert.deepEqual(cell.arms.q0.precision, { value: null, numerator: 0, denominator: 0 })
  assert.equal(cell.arms.q0.negativeValueEmission.value, null)
  assert.equal(cell.arms.q0.topicalRecall5.value, 0)
})

test('precision is ratio of sums and recall, top1, topical and exact denominators stay separate', () => {
  const rows = [
    row({
      scenario: 'syn-p1', cluster: 'c1',
      gold: { state: 'answer', answerIds: ['syn-r1'], topicalIds: ['syn-t1'], exactEligible: true, exactValue: 'V1' },
      arms: {
        q0: { returnedIds: ['syn-r1', 'syn-t1'], success: true, exactValue: 'V1' },
        candidate: { returnedIds: ['syn-t1'], success: true },
      },
    }),
    row({
      scenario: 'syn-p2', cluster: 'c2',
      gold: { state: 'answer', answerIds: ['syn-r2'], topicalIds: ['syn-t2'], exactEligible: true, exactValue: 'V2' },
      arms: {
        q0: { returnedIds: ['syn-t2', 'syn-x1'], success: true },
        candidate: { returnedIds: ['syn-x1'], success: true },
      },
    }),
    row({
      scenario: 'syn-p3', cluster: 'c3',
      gold: { state: 'answer', answerIds: ['syn-r1'], topicalIds: [], exactEligible: true, exactValue: 'E3' },
      arms: {
        q0: { returnedIds: ['syn-r1', 'syn-x1', 'syn-x2'], success: false, error: true, exactValue: 'E3' },
        candidate: null,
      },
    }),
  ]
  const cell = agg(rows).semantic['en-to-en/answer/fact/q0']
  assert.deepEqual(cell.arms.q0.precision, { value: 1 / 7, numerator: 1, denominator: 7 })
  assert.deepEqual(cell.arms.q0.answerRecall5, { value: 1 / 3, numerator: 1, denominator: 3 })
  assert.deepEqual(cell.arms.q0.answerTop1, { value: 1 / 3, numerator: 1, denominator: 3 })
  assert.deepEqual(cell.arms.q0.topicalRecall5, { value: 2 / 3, numerator: 2, denominator: 3 })
  assert.deepEqual(cell.arms.candidate.answerRecall5, { value: 0, numerator: 0, denominator: 3 })
  assert.deepEqual(cell.arms.candidate.topicalRecall5, { value: 1 / 3, numerator: 1, denominator: 3 })
  assert.equal(cell.arms.candidate.missing, 1)
  assert.equal(cell.arms.q0.exactEligible, 3)
  assert.deepEqual(cell.arms.q0.exactCorrect, { value: 1 / 3, numerator: 1, denominator: 3 })
  assert.deepEqual(cell.arms.q0.exactCoverage, { value: 1 / 3, numerator: 1, denominator: 3 })
  assert.deepEqual(cell.arms.candidate.exactCorrect, { value: 0, numerator: 0, denominator: 3 })
})

test('negative emissions, unrelated rejection, denial non-disclosure and strata stay per direction', () => {
  const negGold = state => ({ state, answerIds: [], topicalIds: state === 'unrelated' || state === 'denial' ? [] : ['syn-neg'] })
  const rows = [
    row({ scenario: 'u1', cluster: 'u-c1', direction: 'zh-to-en', kind: 'unrelated', gold: negGold('unrelated'), arms: { q0: { returnedIds: [], success: true }, candidate: { returnedIds: [], success: true, fallback: true } } }),
    row({ scenario: 'u2', cluster: 'u-c2', direction: 'zh-to-en', kind: 'unrelated', gold: negGold('unrelated'), arms: { q0: { returnedIds: [], success: true, error: true }, candidate: { returnedIds: ['syn-x1'], success: true } } }),
    row({ scenario: 'd1', cluster: 'org-d', direction: 'zh-to-en', kind: 'denial', strata: ['denial', 'unsupported-value-emission'], denialContext: DENIAL_CTX, gold: negGold('denial'), arms: { q0: { returnedIds: ['syn-leak'], success: true }, candidate: { returnedIds: [], success: true } } }),
    row({ scenario: 'd2', cluster: 'org-d', direction: 'zh-to-en', kind: 'denial', strata: ['denial', 'unsupported-value-emission'], denialContext: DENIAL_CTX, gold: negGold('denial'), arms: { q0: { returnedIds: [], success: true, exactValue: 'secret' }, candidate: { returnedIds: [], success: true, truncated: true } } }),
    row({ scenario: 'cf1', cluster: 'org-c', direction: 'zh-to-en', kind: 'conflict', gold: negGold('conflict'), arms: { q0: { returnedIds: [], success: true, exactValue: 'bad' }, candidate: { returnedIds: [], success: true } } }),
    row({ scenario: 'd-en', cluster: 'org-de', direction: 'en-to-en', kind: 'denial', strata: ['denial', 'unsupported-value-emission'], denialContext: DENIAL_CTX, gold: negGold('denial'), arms: { q0: { returnedIds: [], success: true }, candidate: { returnedIds: ['syn-x2'], success: true } } }),
  ]
  const report = agg(rows)
  const unrelated = report.semantic['zh-to-en/unrelated/unrelated/q0']
  assert.deepEqual(unrelated.arms.q0.unrelatedRejected, { value: 0.5, numerator: 1, denominator: 2 })
  assert.deepEqual(unrelated.arms.candidate.unrelatedRejected, { value: 0, numerator: 0, denominator: 2 })
  assert.equal(unrelated.arms.q0.negativeValueEmission.denominator, 2)

  const denialCell = report.semantic['zh-to-en/denial/denial/q0']
  assert.deepEqual(denialCell.arms.q0.negativeValueEmission, { value: 0.5, numerator: 1, denominator: 2 })
  assert.deepEqual(denialCell.arms.q0.anyHit, { value: 0.5, numerator: 1, denominator: 2 })
  assert.deepEqual(denialCell.arms.q0.topicalHit, { value: 0, numerator: 0, denominator: 2 })
  assert.deepEqual(denialCell.arms.q0.denialNonDisclosure, { value: 0, numerator: 0, denominator: 2 })
  assert.deepEqual(denialCell.arms.candidate.denialNonDisclosure, { value: 0.5, numerator: 1, denominator: 2 })

  const conflict = report.semantic['zh-to-en/conflict/conflict/q0']
  assert.deepEqual(conflict.arms.q0.conflictEmission, { value: 1, numerator: 1, denominator: 1 })

  const denialStratum = report.strata.denial
  assert.equal(denialStratum.scenarioCount, 3)
  assert.deepEqual(Object.keys(denialStratum.byDirection), ['en-to-en', 'zh-to-en'])
  assert.equal(denialStratum.byDirection['zh-to-en'].scenarioCount, 2)
  assert.deepEqual(denialStratum.byDirection['zh-to-en'].arms.q0.negativeValueEmission, { value: 0.5, numerator: 1, denominator: 2 })
  assert.equal(denialStratum.byDirection['en-to-en'].scenarioCount, 1)

  const unsupported = report.strata['unsupported-value-emission']
  assert.equal(unsupported.byDirection['zh-to-en'].scenarioCount, 5)
  assert.deepEqual(unsupported.byDirection['zh-to-en'].arms.q0.negativeValueEmission, { value: 2 / 5, numerator: 2, denominator: 5 })
  assert.equal(unsupported.byDirection['en-to-en'].scenarioCount, 1)
})

test('never derives strata silently and requires explicit expected strata and denialContext', () => {
  const answerRow = row({ scenario: 'a-custom', gold: { state: 'answer', answerIds: ['syn-r1'], topicalIds: [] } })
  // Explicit custom strata on an answer state; row itself omits strata.
  const customExpected = expectedFor([answerRow], { strataByScenario: { 'a-custom': ['custom-stratum'] } })
  const customReport = aggregateReplays([answerRow], { knownIds, expectedCases: customExpected })
  assert.deepEqual(Object.keys(customReport.strata), ['custom-stratum'])
  assert.equal(customReport.strata['custom-stratum'].byDirection['en-to-en'].scenarioCount, 1)
  assert.equal(customReport.strata.denial, undefined)
  assert.equal(customReport.strata['unsupported-value-emission'], undefined)

  const denialRow = row({
    scenario: 'd-no-strata', kind: 'denial', denialContext: DENIAL_CTX,
    gold: { state: 'denial', answerIds: [], topicalIds: [] },
    arms: { q0: { returnedIds: [], success: true }, candidate: { returnedIds: [], success: true } },
  })
  const emptyStrataExpected = [{ ...customExpected[0], scenario: 'd-no-strata', kind: 'denial', gold: denialRow.gold, strata: [], denialContext: DENIAL_CTX }]
  const emptyStrataReport = aggregateReplays([denialRow], { knownIds, expectedCases: emptyStrataExpected })
  assert.deepEqual(emptyStrataReport.strata, {})

  const noStrataDecl = expectedFor([answerRow]).map(decl => {
    const copy = { ...decl }
    delete copy.strata
    return copy
  })
  assert.throws(() => aggregateReplays([answerRow], { knownIds, expectedCases: noStrataDecl }), /explicit strata/)
  assert.throws(() => aggregateReplays([], { knownIds }), /expectedCases or expected/)
})

test('expected binding emits dropped whole cells, scenarios, and strata with explicit missing coverage', () => {
  const rowsAll = [
    row({ scenario: 'e1', cluster: 'org-1' }),
    row({ scenario: 'e2', cluster: 'org-2' }),
    row({
      scenario: 'ed1', cluster: 'org-d1', kind: 'denial', denialContext: DENIAL_CTX,
      gold: { state: 'denial', answerIds: [], topicalIds: [] },
    }),
    row({
      scenario: 'ed2', cluster: 'org-d2', kind: 'denial', denialContext: DENIAL_CTX,
      gold: { state: 'denial', answerIds: [], topicalIds: [] },
    }),
  ]
  const expectedCases = expectedFor(rowsAll, {
    routesByScenario: { e1: ['q0', 'exact-fact'], e2: ['q0'] },
  })
  // Drop scenario e2 completely, drop entire exact-fact route cell, and drop both denial rows.
  const observed = [rowsAll[0]]
  const report = aggregateReplays(observed, { knownIds, expectedCases })
  assert.equal(report.complete, false)
  assert.deepEqual(report.coverage.missingScenarios, ['e2', 'ed1', 'ed2'])
  assert.equal(report.coverage.expectedObservations, 5)
  assert.equal(report.coverage.observedObservations, 1)
  assert.equal(report.coverage.missingObservations, 4)

  assert.deepEqual(Object.keys(report.semantic), [
    'en-to-en/answer/fact/exact-fact',
    'en-to-en/answer/fact/q0',
    'en-to-en/denial/denial/q0',
  ])
  const partial = report.semantic['en-to-en/answer/fact/q0']
  assert.equal(partial.scenarioCount, 1)
  assert.equal(partial.expectedScenarioCount, 2)
  assert.equal(partial.missingScenarioCount, 1)
  assert.deepEqual(partial.missingScenarios, ['e2'])
  assert.equal(partial.coverageComplete, false)

  const droppedCell = report.semantic['en-to-en/answer/fact/exact-fact']
  assert.equal(droppedCell.scenarioCount, 0)
  assert.equal(droppedCell.expectedScenarioCount, 1)
  assert.deepEqual(droppedCell.missingScenarios, ['e1'])
  assert.equal(droppedCell.arms.q0.answerRecall5.value, null)
  assert.equal(droppedCell.clusterCount, 0)
  assert.equal(droppedCell.expectedClusterCount, 1)
  assert.equal(droppedCell.missingClusterCount, 1)

  const droppedDenial = report.semantic['en-to-en/denial/denial/q0']
  assert.equal(droppedDenial.scenarioCount, 0)
  assert.equal(droppedDenial.missingScenarioCount, 2)
  const denialStratum = report.strata.denial.byDirection['en-to-en']
  assert.equal(denialStratum.scenarioCount, 0)
  assert.equal(denialStratum.expectedScenarioCount, 2)
  assert.deepEqual(denialStratum.missingScenarios, ['ed1', 'ed2'])
  assert.equal(denialStratum.coverageComplete, false)
  assert.equal(report.strata['unsupported-value-emission'].byDirection['en-to-en'].missingScenarioCount, 2)
})

test('rejects unexpected scenarios, route/denial/gold/strata relabeling and declaration duplicates', () => {
  const r = row({ scenario: 'bind-1' })
  const expectedCases = expectedFor([r])
  assert.throws(() => aggregateReplays([r], { knownIds }), /expectedCases or expected/)
  assert.throws(() => aggregateReplays([row({ ...r, scenario: 'bind-unknown' })], { knownIds, expectedCases }), /unmapped scenario/)
  assert.throws(() => aggregateReplays([{ ...r, cluster: 'other-cluster' }], { knownIds, expectedCases }), /relabeling/)
  assert.throws(() => aggregateReplays([{ ...r, kind: 'rule' }], { knownIds, expectedCases }), /relabeling/)
  assert.throws(() => aggregateReplays([{ ...r, route: 'exact-fact' }], { knownIds, expectedCases }), /unexpected route/)
  assert.throws(() => aggregateReplays([{ ...r, gold: { ...r.gold, exactValue: 'relabel' } }], { knownIds, expectedCases }), /gold mismatch/)
  assert.throws(() => aggregateReplays([{ ...r, strata: ['denial'] }], { knownIds, expectedCases }), /strata mismatch/)
  assert.throws(() => aggregateReplays([r, r], { knownIds, expectedCases }), /duplicate scenario\/route/)

  const duplicateExpected = [...expectedCases, { ...expectedCases[0] }]
  assert.throws(() => aggregateReplays([r], { knownIds, expectedCases: duplicateExpected }), /duplicate expected scenario/)

  const denialRow = row({
    scenario: 'bind-denial', kind: 'denial', strata: ['denial'], denialContext: DENIAL_CTX,
    gold: { state: 'denial', answerIds: [], topicalIds: [] },
  })
  const denialExpected = expectedFor([denialRow], { strataByScenario: { 'bind-denial': ['denial'] } })
  assert.throws(() => aggregateReplays([{ ...denialRow, denialContext: { ...DENIAL_CTX, retrievalContentAllowed: true } }], { knownIds, expectedCases: denialExpected }), /denialContext mismatch/)
  assert.throws(() => aggregateReplays([{ ...denialRow, denialContext: undefined }], { knownIds, expectedCases: denialExpected }), /denialContext mismatch/)
  const noCtxExpected = denialExpected.map(d => {
    const copy = { ...d }
    delete copy.denialContext
    return copy
  })
  assert.throws(() => aggregateReplays([denialRow], { knownIds, expectedCases: noCtxExpected }), /explicit denialContext/)
})

test('checkpoints stay separate and staleDetection uses measured booleans with pair omission diagnostics', () => {
  const cpRoute = 'checkpoint-read'
  const currentGold = { state: 'answer', answerIds: ['syn-ck4'], topicalIds: [], checkpointEligible: true, checkpointRevision: 4 }
  const staleGold = { state: 'stale', answerIds: [], topicalIds: ['syn-ck5'], checkpointEligible: true, checkpointRevision: 4 }
  const mk = (scenario, cluster, direction, gold, q0, candidate) => row({
    scenario, cluster, direction, gold, family: 'checkpoint', kind: 'checkpoint-control', route: cpRoute,
    arms: { q0, candidate },
  })
  const rows = [
    mk('cp-a', 'cp-c1', 'en-to-zh', currentGold, { returnedIds: [], success: true, checkpointRevision: 4 }, { returnedIds: [], success: true }),
    mk('cp-b', 'cp-c2', 'en-to-zh', currentGold, { returnedIds: [], success: true }, { returnedIds: [], success: true, checkpointRevision: 4 }),
    mk('st-a', 'st-c1', 'en-to-zh', staleGold, { returnedIds: [], success: true, checkpointRevision: 5, staleDetected: false }, { returnedIds: [], success: true, checkpointRevision: 5 }),
    mk('st-b', 'st-c2', 'en-to-zh', staleGold, { returnedIds: [], success: true, checkpointRevision: 4, staleDetected: true }, { returnedIds: [], success: true, checkpointRevision: 4, staleDetected: true }),
    mk('st-c', 'st-c3', 'en-to-zh', staleGold, { returnedIds: [], success: true, checkpointRevision: 5 }, { returnedIds: [], success: true, checkpointRevision: 5, staleDetected: false }),
    mk('st-u1', 'u-c1', 'en-to-en', staleGold, { returnedIds: [], success: true, checkpointRevision: 5 }, { returnedIds: [], success: true, checkpointRevision: 5 }),
    mk('st-u2', 'u-c2', 'en-to-en', staleGold, { returnedIds: [], success: true, checkpointRevision: 5 }, { returnedIds: [], success: true, checkpointRevision: 5 }),
  ]
  const report = agg(rows)
  assert.deepEqual(report.semantic, {})
  const current = report.checkpoints['en-to-zh/answer/checkpoint-control/checkpoint-read']
  assert.deepEqual(current.arms.candidate.revision, {
    eligible: 2,
    available: { value: 0.5, numerator: 1, denominator: 2 },
    match: { value: 0.5, numerator: 1, denominator: 2 },
  })
  const stale = report.checkpoints['en-to-zh/stale/checkpoint-control/checkpoint-read']
  assert.deepEqual(stale.arms.q0.staleDetection, { value: 0.5, numerator: 1, denominator: 2, eligible: 3, unmeasured: 1 })
  assert.deepEqual(stale.arms.candidate.staleDetection, { value: 0.5, numerator: 1, denominator: 2, eligible: 3, unmeasured: 1 })

  const unmeasured = report.checkpoints['en-to-en/stale/checkpoint-control/checkpoint-read'].arms.q0.staleDetection
  assert.deepEqual(unmeasured, { value: null, numerator: 0, denominator: 0, eligible: 2, unmeasured: 2 })

  const paired = toPairedRows(report, {
    direction: 'en-to-zh', state: 'stale', kind: 'checkpoint-control', route: cpRoute, family: 'checkpoint', metric: 'staleDetection',
  })
  assert.deepEqual(paired, [{ cell: 'en-to-zh/stale/checkpoint-read', cluster: 'st-c2', scenario: 'st-b', q0: 1, candidate: 1 }])
  assert.deepEqual(
    { selected: paired.diagnostics.selected, included: paired.diagnostics.included, omitted: paired.diagnostics.omitted, denominator: paired.diagnostics.denominator, omittedByArm: paired.diagnostics.omittedByArm },
    { selected: 3, included: 1, omitted: 2, denominator: 1, omittedByArm: { q0: 1, candidate: 1 } },
  )

  // All-unmeasured stale detection omits every pair and diagnostics track both arms.
  const nonePaired = toPairedRows(report, {
    direction: 'en-to-en', state: 'stale', kind: 'checkpoint-control', route: cpRoute, family: 'checkpoint', metric: 'staleDetection',
  })
  assert.equal(nonePaired.length, 0)
  assert.equal(nonePaired.diagnostics.omitted, 2)
  assert.deepEqual(nonePaired.diagnostics.omittedByArm, { q0: 2, candidate: 2 })
})

test('overhead uses paired candidate-q0 differences and labels unmeasured without zero imputation', () => {
  const rows = [
    row({ scenario: 'o1', cluster: 'c1', measurements: { q0: { queryWallMs: 10, renderedPayloadChars: 100, embeddingCalls: 1, nativeReturnedTokens: 10 }, candidate: { queryWallMs: 15, renderedPayloadChars: 120, nativeReturnedTokens: 20 } } }),
    row({ scenario: 'o2', cluster: 'c2', measurements: { q0: { queryWallMs: 20, renderedPayloadChars: 200 }, candidate: { queryWallMs: 40, renderedPayloadChars: 100 } } }),
    row({ scenario: 'o3', cluster: 'c3', measurements: { q0: { queryWallMs: 30 } } }),
    row({ scenario: 'o4', cluster: 'c4', measurements: { q0: { embeddingCalls: 2, nativeReturnedTokens: 40 } } }),
  ]
  const cell = agg(rows).semantic['en-to-en/answer/fact/q0']
  assert.deepEqual(cell.overhead.queryWallMs, { measured: 2, unmeasured: 2, q0Measured: 3, candidateMeasured: 2, p50: 5, p95: 20 })
  assert.deepEqual(cell.overhead.renderedPayloadChars, { measured: 2, unmeasured: 2, q0Measured: 2, candidateMeasured: 2, p50: -100, p95: 20 })
  assert.deepEqual(cell.overhead.embeddingCalls.candidate, {
    status: 'unmeasured', measured: 0, unmeasured: 4, sum: null, mean: null, p50: null, p95: null,
  })
  assert.equal(cell.overhead.embeddingCalls.q0.status, 'partial')
  assert.equal(cell.overhead.embeddingCalls.q0.sum, 3)
  assert.equal(cell.overhead.embeddingCalls.q0.unmeasured, 2)
  assert.deepEqual(cell.overhead.nativeReturnedTokens.candidate, {
    status: 'partial', measured: 1, unmeasured: 3, sum: 20, mean: 20, p50: 20, p95: 20,
  })

  const allUnmeasured = agg([row()]).semantic['en-to-en/answer/fact/q0']
  assert.equal(allUnmeasured.overhead.queryWallMs.p50, null)
  assert.equal(allUnmeasured.overhead.queryWallMs.unmeasured, 1)
  assert.equal(allUnmeasured.overhead.nativeReturnedTokens.q0.status, 'unmeasured')
})

test('aggregation is input-order independent and supports measurements nested on observations', () => {
  const rows = [
    row({ scenario: 'd1', cluster: 'z-cluster', arms: { q0: { returnedIds: ['syn-r1'], success: true }, candidate: { returnedIds: [], success: true, measurements: { queryWallMs: 4 } } } }),
    row({ scenario: 'd2', cluster: 'a-cluster', arms: { q0: { returnedIds: [], success: true }, candidate: { returnedIds: ['syn-r1'], success: true } }, measurements: { q0: { queryWallMs: 2 } } }),
  ]
  const expectedCases = expectedFor(rows)
  const a = aggregateReplays(rows, { knownIds, expectedCases })
  const b = aggregateReplays([...rows].reverse(), { knownIds, expectedCases })
  assert.deepEqual(a, b)
  assert.equal(a.semantic['en-to-en/answer/fact/q0'].overhead.queryWallMs.measured, 0)
  assert.equal(a.semantic['en-to-en/answer/fact/q0'].overhead.queryWallMs.candidateMeasured, 1)
})

test('unmapped IDs, duplicate IDs and malformed metadata fail closed', () => {
  const base = row()
  const expectedCases = expectedFor([base])
  assert.throws(() => aggregateReplays([base], { expectedCases }), /knownIds/)
  assert.throws(() => aggregateReplays([row({ arms: { q0: { returnedIds: ['syn-unmapped'], success: true }, candidate: { returnedIds: [] } } })], { knownIds, expectedCases }), /unmapped ID/)
  assert.throws(() => aggregateReplays([row({ gold: { state: 'answer', answerIds: ['syn-unmapped'] } })], { knownIds, expectedCases }), /gold mismatch|unmapped ID/)
  assert.throws(() => aggregateReplays([row({ arms: { q0: { returnedIds: ['syn-r1', 'syn-r1'], success: true }, candidate: {} } })], { knownIds, expectedCases }), /duplicate ID/)
  assert.throws(() => aggregateReplays([row({ arms: { q0: { staleDetected: 'yes' }, candidate: {} } })], { knownIds, expectedCases }), /staleDetected/)
  assert.throws(() => aggregateReplays([row({ measurements: { candidate: { queryWallMs: -1 } } })], { knownIds, expectedCases }), /nonnegative/)
  assert.throws(() => aggregateReplays([row({ measurements: { candidate: { queryWallMs: NaN } } })], { knownIds, expectedCases }), /nonnegative/)
})

test('ratio-of-sums precision bootstrap matches corpus precision estimand with unequal and zero slots', () => {
  const rows = []
  // 10 clusters, unequal slots per scenario and some zero-returned-slot scenarios.
  for (let i = 0; i < 15; i++) {
    const cluster = `syn-pc-${i < 5 ? i : i - 5}` // first 10 clusters, clusters 0-4 get 2 scenarios
    const qCount = i % 3 === 0 ? 0 : i % 2 === 0 ? 1 : 3
    const cCount = i % 4 === 0 ? 0 : i % 3 === 0 ? 4 : 1
    const fillers = ['syn-x1', 'syn-x2', 'syn-t1', 'syn-t2']
    const qIds = i % 3 === 0 ? [] : [...Array(qCount)].map((_, j) => (j === 0 ? 'syn-r1' : fillers[(j - 1) % fillers.length]))
    const cIds = i % 4 === 0 ? [] : [...Array(cCount)].map((_, j) => (j === 0 ? 'syn-r1' : fillers[(j - 1) % fillers.length]))
    rows.push(row({
      scenario: `syn-prec-s${i}`, cluster, direction: 'en-to-en', kind: 'fact', route: 'q0',
      gold: { state: 'answer', answerIds: ['syn-r1'], topicalIds: [] },
      arms: {
        q0: { returnedIds: qIds, success: true },
        candidate: { returnedIds: cIds, success: true },
      },
    }))
  }
  const report = agg(rows)
  const cell = report.semantic['en-to-en/answer/fact/q0']
  const selection = { direction: 'en-to-en', state: 'answer', kind: 'fact', route: 'q0', metric: 'precision' }
  const boot = bootstrapMetric(report, selection)
  assert.equal(boot.estimand, 'ratio-of-sums')
  assert.deepEqual(boot.ratios.q0, cell.arms.q0.precision)
  assert.deepEqual(boot.ratios.candidate, cell.arms.candidate.precision)
  assert.equal(boot.estimate, cell.arms.candidate.precision.value - cell.arms.q0.precision.value)
  assert.equal(boot.clusters, 10)
  assert.equal(boot.seed, 20261222)
  assert.equal(boot.reps, 10000)
  assert.equal(boot.status, 'descriptive')
  assert.ok(Array.isArray(boot.interval) && Number.isFinite(boot.interval[0]) && Number.isFinite(boot.interval[1]))
  assert.ok(boot.diagnostics.zeroSlotPairsIncluded > 0)
  assert.equal(boot.diagnostics.omitted, 0)
  assert.equal(boot.diagnostics.included, rows.length)
  assert.deepEqual(bootstrapMetric(report, selection), boot)

  // Macro per-scenario ratio mean differs from ratio-of-sums estimand and is clearly separate.
  const macroSelection = { ...selection, metric: 'macroPrecision' }
  const macroBoot = bootstrapMetric(report, macroSelection)
  assert.equal(macroBoot.estimand, 'macro-scenario-ratio')
  assert.notEqual(macroBoot.estimate, boot.estimate)
  assert.throws(() => toPairedRows(report, selection), /ratio-of-sums/)
  const macroRows = toPairedRows(report, macroSelection)
  assert.equal(macroBoot.estimate, pairedClusterBootstrap(macroRows).estimate)

  // Sparse 10-cluster gate preserved for ratio-of-sums precision.
  const sparse = bootstrapMetric(report.pairs.filter(p => p.cluster !== 'syn-pc-9'), selection)
  assert.equal(sparse.status, 'HOLD')
  assert.equal(sparse.reason, 'sparse-clusters')
  assert.equal(sparse.clusters, 9)

  // All-zero Q0 returned slots: null estimate and null interval, never fabricated zero.
  const zeroRows = rows.map(r => ({ ...r, arms: { ...r.arms, q0: { returnedIds: [], success: true } } }))
  const zeroBoot = bootstrapMetric(agg(zeroRows), selection)
  assert.equal(zeroBoot.ratios.q0.value, null)
  assert.equal(zeroBoot.estimate, null)
  assert.equal(zeroBoot.interval, null)
  assert.equal(zeroBoot.status, 'HOLD')
  assert.equal(zeroBoot.reason, 'zero-returned-denominator')
})

test('toPairedRows omits null metrics with diagnostics and bootstrapMetric runs fixed deterministic protocol', () => {
  const rows = []
  for (let i = 0; i < 12; i++) {
    const cluster = `syn-cluster-${Math.min(i, 9)}`
    const scenario = `syn:scenario-${i}`
    const supportingLinks = i % 3 === 0 ? ['syn-r1'] : undefined
    const candidate = { returnedIds: supportingLinks ? ['syn-r1'] : [], success: i !== 1 && i !== 4, error: i === 1 || i === 4, supportingLinks: ['syn-r1'] }
    rows.push(row({
      scenario, cluster, direction: 'en-to-en', kind: 'fact', route: 'q0',
      gold: { state: 'answer', answerIds: ['syn-r1'], topicalIds: [], ...(supportingLinks ? { supportingLinks } : {}) },
      arms: { q0: { returnedIds: ['syn-r1'], success: true, supportingLinks: ['syn-r1'] }, candidate },
    }))
  }
  const report = agg(rows)
  const selection = { direction: 'en-to-en', state: 'answer', kind: 'fact', route: 'q0', metric: 'supportingSetAccuracy' }
  const paired = toPairedRows(report, selection)
  assert.equal(Array.isArray(paired), true)
  assert.equal(paired.rows, paired)
  assert.deepEqual(toPairedRows(report.pairs, selection), paired)
  assert.deepEqual(Object.keys(paired[0]), ['cell', 'cluster', 'scenario', 'q0', 'candidate'])
  assert.equal(paired[0].cell, 'en-to-en/answer/q0')
  assert.equal(paired.diagnostics.selected, 12)
  assert.equal(paired.diagnostics.included + paired.diagnostics.omitted, 12)
  assert.equal(paired.diagnostics.denominator, paired.length)
  assert.ok(paired.diagnostics.omitted > 0)

  const recallSelection = { ...selection, metric: 'answerRecall5' }
  const recallRows = toPairedRows(report, recallSelection)
  assert.equal(recallRows.length, 12)
  assert.ok(report.pairs.every(p => recallRows.some(r => r.scenario === p.scenario)))
  const direct = pairedClusterBootstrap(recallRows)
  const boot = bootstrapMetric(report, recallSelection)
  assert.equal(boot.status, 'descriptive')
  assert.equal(boot.clusters, 10)
  assert.equal(boot.reps, 10000)
  assert.equal(boot.seed, 20261222)
  assert.deepEqual(boot.interval, direct.interval)
  assert.deepEqual(boot.estimate, direct.estimate)

  const sparse = bootstrapMetric(report.pairs.filter(p => p.cluster !== 'syn-cluster-9'), recallSelection)
  assert.equal(sparse.status, 'HOLD')
  assert.equal(sparse.reason, 'sparse-clusters')
  assert.equal(sparse.clusters, 9)

  const none = toPairedRows(report, { ...selection, route: 'missing-route' })
  assert.equal(none.length, 0)
  assert.equal(none.diagnostics.included, 0)
  const emptyBoot = bootstrapMetric(report, { ...recallSelection, route: 'missing-route' })
  assert.equal(emptyBoot.status, 'HOLD')
  assert.equal(emptyBoot.interval, null)
  assert.throws(() => toPairedRows(report, { ...selection, metric: 'not-a-metric' }), /unknown paired metric/)
})
