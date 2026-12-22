const DIRECTIONS = ['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en']
const STATES = ['answer', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale']
const STRATA = ['denial', 'unsupported-value-emission']
const CHECKPOINT_STATES = ['answer', 'stale']
const MIN_CASES_PER_DIRECTION = 40
const MIN_CLUSTERS_PER_CELL = 10

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isLabel = value => typeof value === 'string' && value.length > 0 && value === value.trim()
const isRoute = value => typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value)
const cellKey = ({ direction, state, route }) => `${direction}/${state}/${route}`
const baseCells = () => DIRECTIONS.flatMap(direction => STATES.map(state => ({ direction, state, route: 'q0' })))

/**
 * Count declared coverage from synthetic case metadata. Each non-checkpoint
 * case has one ID and cluster and lists all eligible routes, including q0.
 * Checkpoint controls are declared separately by ID, direction, and state.
 * Cluster independence and the accuracy of the labels need separate review.
 */
export function validateCoverage(cases, declarations) {
  if (!Array.isArray(cases) || !isObject(declarations)
    || !Array.isArray(declarations.protectedCells)
    || !Array.isArray(declarations.checkpointControls)) {
    throw new TypeError('Cases, protected cells, and checkpoint controls must be declared as arrays')
  }

  const problems = []
  const deficits = []
  const cells = new Map()
  for (const cell of declarations.protectedCells) {
    if (!isObject(cell) || !DIRECTIONS.includes(cell.direction) || !STATES.includes(cell.state) || !isRoute(cell.route)) {
      problems.push('Invalid protected cell declaration')
      continue
    }
    const key = cellKey(cell)
    if (cells.has(key)) {
      problems.push(`Duplicate protected cell: ${key}`)
      continue
    }
    cells.set(key, { direction: cell.direction, state: cell.state, route: cell.route, cases: 0, clusters: new Set() })
  }
  for (const cell of baseCells()) {
    const key = cellKey(cell)
    if (cells.has(key)) continue
    problems.push(`Missing protected cell declaration: ${key}`)
    cells.set(key, { ...cell, cases: 0, clusters: new Set() })
  }

  const checkpoints = new Map()
  for (const control of declarations.checkpointControls) {
    if (!isObject(control) || !isLabel(control.id) || !DIRECTIONS.includes(control.direction)
      || !CHECKPOINT_STATES.includes(control.state) || checkpoints.has(control.id)) {
      problems.push('Invalid or duplicate checkpoint control declaration')
      continue
    }
    checkpoints.set(control.id, { direction: control.direction, state: control.state, seen: false })
  }
  for (const direction of DIRECTIONS) {
    for (const state of CHECKPOINT_STATES) {
      if (![...checkpoints.values()].some(control => control.direction === direction && control.state === state)) {
        problems.push(`Missing checkpoint control declaration: ${direction}/${state}`)
      }
    }
  }

  const idCounts = new Map()
  for (const row of cases) {
    if (isObject(row) && isLabel(row.id)) idCounts.set(row.id, (idCounts.get(row.id) ?? 0) + 1)
  }
  const countsByDirection = Object.fromEntries(DIRECTIONS.map(direction => [direction, 0]))
  const strataByDirection = Object.fromEntries(DIRECTIONS.map(direction => [direction, { denial: 0, 'unsupported-value-emission': 0 }]))
  for (const row of cases) {
    if (!isObject(row) || !isLabel(row.id) || idCounts.get(row.id) !== 1 || !DIRECTIONS.includes(row.direction)) {
      problems.push('Invalid case metadata or duplicate case ID')
      continue
    }
    const { id, kind, direction, state } = row
    if (kind === 'checkpoint-control') {
      const declared = checkpoints.get(id)
      if (!declared || declared.direction !== direction || declared.state !== state) {
        problems.push(`Undeclared or mismatched checkpoint control: ${id}`)
        continue
      }
      declared.seen = true
      continue
    }

    const { cluster, routes, strata = [] } = row
    if (kind !== 'case' || !STATES.includes(state) || !isLabel(cluster)
      || !Array.isArray(routes) || !routes.includes('q0')
      || ![...routes].every(isRoute) || new Set(routes).size !== routes.length
      || !Array.isArray(strata) || ![...strata].every(stratum => STRATA.includes(stratum))
      || new Set(strata).size !== strata.length || checkpoints.has(id)) {
      problems.push(`Invalid case metadata: ${id}`)
      continue
    }

    const keys = routes.map(route => cellKey({ direction, state, route }))
    const undeclared = keys.filter(key => !cells.has(key))
    if (undeclared.length) {
      problems.push(`Undeclared route coverage for ${id}: ${undeclared.join(', ')}`)
      continue
    }
    countsByDirection[direction]++
    for (const key of keys) {
      const cell = cells.get(key)
      cell.cases++
      cell.clusters.add(cluster)
    }
    for (const stratum of strata) strataByDirection[direction][stratum]++
  }

  for (const [direction, count] of Object.entries(countsByDirection)) {
    if (count < MIN_CASES_PER_DIRECTION) deficits.push(`${direction}: ${count}/${MIN_CASES_PER_DIRECTION} non-checkpoint cases`)
  }
  for (const stratum of STRATA) {
    if (DIRECTIONS.every(direction => !strataByDirection[direction][stratum])) deficits.push(`Missing required stratum: ${stratum}`)
  }
  for (const [id, control] of checkpoints) {
    if (!control.seen) deficits.push(`Missing checkpoint control: ${id}`)
  }

  const cellCounts = []
  for (const [key, { clusters, ...cell }] of cells) {
    cellCounts.push({ ...cell, independentClusters: clusters.size })
    if (clusters.size < MIN_CLUSTERS_PER_CELL) {
      deficits.push(`${key}: ${cell.cases} cases, ${clusters.size}/${MIN_CLUSTERS_PER_CELL} independent clusters`)
    }
  }
  return {
    ok: problems.length === 0 && deficits.length === 0,
    problems,
    deficits,
    countsByDirection,
    cellCounts,
    strataByDirection,
    checkpoints: [...checkpoints].map(([id, control]) => ({ id, ...control })),
  }
}
