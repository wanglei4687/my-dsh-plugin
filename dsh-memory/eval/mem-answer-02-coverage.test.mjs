import test from 'node:test'
import assert from 'node:assert/strict'
import { validateCoverage } from './mem-answer-02-coverage.mjs'

const directions = ['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en']
const states = ['answer', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale']
const protectedCells = directions.flatMap(direction => states.map(state => ({ direction, state, route: 'q0' })))
const checkpointControls = directions.flatMap(direction => ['answer', 'stale'].map(state => ({
  id: `checkpoint-${direction}-${state}`, direction, state,
})))
const declarations = { protectedCells, checkpointControls }
const checkpointRows = checkpointControls.map(control => ({ ...control, kind: 'checkpoint-control' }))

// Numbered controls exercise metadata counts without authored claims or labels
// from either prospective corpus.
function fixture() {
  return protectedCells.flatMap(({ direction, state }) => Array.from({ length: 10 }, (_, index) => ({
    id: `case-${direction}-${state}-${index}`,
    kind: 'case',
    direction,
    state,
    cluster: `site-${direction}-${index}`,
    routes: ['q0'],
    strata: state === 'unrelated' && index === 0 ? ['denial', 'unsupported-value-emission'] : [],
  })))
}

test('covered routes share cases without inflating direction counts and checkpoints stay separate', () => {
  const rows = fixture()
  for (const row of rows.filter(row => row.direction === 'zh-to-zh' && row.state === 'answer')) row.routes.push('exact-fact')
  const candidate = { direction: 'zh-to-zh', state: 'answer', route: 'exact-fact' }
  const result = validateCoverage([...rows, ...checkpointRows], {
    ...declarations, protectedCells: [...protectedCells, candidate],
  })
  assert.equal(result.ok, true)
  assert.equal(result.countsByDirection['zh-to-zh'], 60)
  assert.equal(result.checkpoints.length, 8)
  assert.ok(result.checkpoints.every(control => control.seen))
  assert.deepEqual(result.cellCounts.find(cell => cell.route === 'exact-fact'), {
    ...candidate, cases: 10, independentClusters: 10,
  })
})

test('repeated organization labels do not substitute for ten clusters', () => {
  const rows = fixture()
  rows.filter(row => row.direction === 'zh-to-zh' && row.state === 'answer')
    .forEach((row, index) => { row.cluster = `repeat-site-${index % 4}` })
  const result = validateCoverage([...rows, ...checkpointRows], declarations)
  assert.equal(result.ok, false)
  assert.ok(result.deficits.includes('zh-to-zh/answer/q0: 10 cases, 4/10 independent clusters'))
})

test('reports zero declared cells, a short direction, and missing controls and strata', () => {
  const rows = fixture().filter(row => row.direction !== 'zh-to-en')
  const shortDirection = fixture().filter(row => row.direction === 'zh-to-en' && row.state !== 'stale').slice(0, 39)
  for (const row of [...rows, ...shortDirection]) row.strata = []
  const result = validateCoverage([...rows, ...shortDirection, ...checkpointRows.slice(1)], declarations)
  assert.equal(result.ok, false)
  assert.ok(result.deficits.includes('zh-to-en: 39/40 non-checkpoint cases'))
  assert.ok(result.deficits.includes('zh-to-en/stale/q0: 0 cases, 0/10 independent clusters'))
  assert.ok(result.deficits.includes('Missing required stratum: denial'))
  assert.ok(result.deficits.includes('Missing required stratum: unsupported-value-emission'))
  assert.ok(result.deficits.includes(`Missing checkpoint control: ${checkpointRows[0].id}`))
})

test('malformed and duplicate rows cannot satisfy coverage or checkpoint gates', () => {
  const rows = fixture()
  rows[0].routes.push('undeclared')
  rows[1].strata = 'denial'
  rows.push({ ...rows[2] })
  const result = validateCoverage([...rows, ...checkpointRows, { ...checkpointRows[0] }], declarations)
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(problem => problem.includes('Undeclared route coverage')))
  assert.equal(result.countsByDirection['zh-to-zh'], 57)
  assert.equal(result.checkpoints[0].seen, false)
})

test('omitted and malformed declarations fail closed', () => {
  assert.throws(() => validateCoverage(fixture()), /must be declared/)
  const result = validateCoverage([...fixture(), ...checkpointRows], {
    protectedCells: [null, ...protectedCells.slice(1), protectedCells[1]],
    checkpointControls: [null, ...checkpointControls.slice(1), checkpointControls[1]],
  })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(problem => problem.includes('Duplicate protected cell')))
  assert.ok(result.problems.some(problem => problem.includes('Missing protected cell declaration')))
  assert.ok(result.problems.some(problem => problem.includes('Missing checkpoint control declaration')))
})

test('sparse metadata arrays are rejected without counting rows or creating stray strata', () => {
  const rows = fixture()
  rows[0].routes.length++
  rows[1].strata.length++
  const result = validateCoverage([...rows, ...checkpointRows], declarations)
  assert.equal(result.ok, false)
  assert.equal(result.problems.filter(problem => problem.includes('Invalid case metadata')).length, 2)
  assert.equal(result.countsByDirection['zh-to-zh'], 58)
  assert.equal(Object.hasOwn(result.strataByDirection['zh-to-zh'], 'undefined'), false)
})
