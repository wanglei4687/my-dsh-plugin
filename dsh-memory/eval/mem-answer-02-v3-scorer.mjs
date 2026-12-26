// Pure deterministic aggregation for MEM-ANSWER-02 v3 replay outputs.
// Replays and frozen expected declarations are injected; this module performs no
// I/O, corpus loading, retrieval, or provider calls.

import { scoreObservation, pairedClusterBootstrap } from './mem-answer-02-scorer.mjs'

const FAMILIES = new Set(['semantic', 'checkpoint'])
const PAIR_MEASUREMENTS = ['queryWallMs', 'renderedPayloadChars']
const ARM_MEASUREMENTS = ['embeddingCalls', 'nativeReturnedTokens']
const MEASUREMENT_KEYS = new Set([...PAIR_MEASUREMENTS, ...ARM_MEASUREMENTS])
const PRECISION_METRICS = new Set(['precision', 'answerPrecision5'])
const BOOTSTRAP_REPS = 10000
const BOOTSTRAP_SEED = 20261222
const BOOTSTRAP_CELL_RE = /^(zh-to-zh|zh-to-en|en-to-zh|en-to-en)\/(answer|missing-attribute|topical-no-answer|unrelated|conflict|stale|denial)\/[a-z0-9-]+$/
const SUPPORTED_METRICS = new Set([
  'precision', 'answerPrecision5', 'macroPrecision',
  'answerRecall5', 'recall5', 'recall',
  'answerTop1', 'top1',
  'topicalRecall5', 'topicalRecall',
  'anyHit', 'topicalHit', 'answerSlots', 'returnedSlots',
  'exactEligible', 'exactCorrect', 'exactCoverage', 'exactCovered',
  'negativeValueEmission', 'conflictEmission', 'staleEmission',
  'unrelatedRejected', 'unrelatedRejection', 'denialNonDisclosure',
  'supportingSetAccuracy', 'contradictingSetAccuracy',
  'checkpointEligible', 'checkpointAvailable', 'checkpointMatch',
  'staleDetection', 'staleDetected',
  ...MEASUREMENT_KEYS,
])

const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function label(value, name, { cellPart = false } = {}) {
  if (typeof value !== 'string' || value.length === 0 || (cellPart && value.includes('/'))) {
    throw new TypeError(`${name} must be a nonempty string${cellPart ? ' without /' : ''}`)
  }
  return value
}

function canonical(value) {
  if (value === undefined || value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort(cmp)
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

function stringList(value, name, { unique = true } = {}) {
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array`)
  const seen = new Set()
  for (const item of value) {
    label(item, `${name} entry`)
    if (unique && seen.has(item)) throw new TypeError(`${name} contains duplicate ${item}`)
    seen.add(item)
  }
  return [...seen].sort(cmp)
}

function ratio(numerator, denominator) {
  return { value: denominator > 0 ? numerator / denominator : null, numerator, denominator }
}

function nearestRank(sorted, q) {
  if (sorted.length === 0) return null
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]
}

function knownIdSet(knownIds) {
  if (knownIds === null || knownIds === undefined || typeof knownIds === 'string' || typeof knownIds[Symbol.iterator] !== 'function') {
    throw new TypeError('knownIds must be a provided iterable of record/checkpoint IDs')
  }
  const set = new Set(knownIds)
  for (const id of set) label(id, 'knownIds entry')
  return set
}

function caseStrata(decl, scenario) {
  if (!owns(decl, 'strata') || decl.strata === undefined) {
    throw new TypeError(`expected case ${scenario} must declare explicit strata (empty array allowed)`)
  }
  return stringList(decl.strata, `expected strata for ${scenario}`)
}

function resolveCaseRoutes(decl, scenario, defaults) {
  let raw = decl.routes
  if (raw !== undefined) {
    if (!Array.isArray(raw)) throw new TypeError(`expected routes for ${scenario} must be an array`)
  } else if (typeof decl.route === 'string') {
    raw = [decl.route]
  } else {
    const defaultsRoutes = defaults.routes ?? defaults.routeMap
    if (Array.isArray(defaultsRoutes)) raw = defaultsRoutes
    else if (isObject(defaultsRoutes)) {
      if (Array.isArray(defaultsRoutes[scenario])) raw = defaultsRoutes[scenario]
      else if (Array.isArray(defaultsRoutes[decl.family])) raw = defaultsRoutes[decl.family]
    }
  }
  const routes = stringList(raw, `expected routes for ${scenario}`)
  if (routes.length === 0) throw new TypeError(`expected case ${scenario} must declare at least one route`)
  return routes
}

function normalizeExpected(source, knownIds, fallbackDefaults = {}) {
  if (source === undefined || source === null) {
    throw new TypeError('expectedCases or expected metadata is required to bind aggregation')
  }
  let cases
  let defaults = fallbackDefaults
  if (Array.isArray(source)) cases = source
  else if (isObject(source) && Array.isArray(source.cases)) {
    cases = source.cases
    defaults = source
  } else throw new TypeError('expected metadata must be a case array or an object with a cases array')

  const byScenario = new Map()
  const expectedPairs = new Map()
  const cellSpecs = new Map()
  const strataNames = new Set(Array.isArray(defaults.strata) ? stringList(defaults.strata, 'expected.strata') : [])

  for (const decl of cases) {
    if (!isObject(decl)) throw new TypeError('each expected case must be an object')
    const scenario = label(decl.scenario ?? decl.scenarioId ?? decl.id, 'expected scenario ID')
    if (byScenario.has(scenario)) throw new TypeError(`duplicate expected scenario: ${scenario}`)
    const direction = label(decl.direction, 'expected direction', { cellPart: true })
    const kind = label(decl.kind, 'expected kind', { cellPart: true })
    const cluster = label(decl.cluster ?? decl.organizationCluster, 'expected cluster')
    const family = decl.family !== undefined
      ? decl.family
      : (decl.checkpointControl || kind === 'checkpoint-control' ? 'checkpoint' : 'semantic')
    if (!FAMILIES.has(family)) throw new TypeError(`expected family must be semantic or checkpoint (${scenario})`)
    if (!isObject(decl.gold) || typeof decl.gold.state !== 'string') throw new TypeError(`expected gold.state is required (${scenario})`)
    try {
      scoreObservation({ gold: decl.gold }, { knownIds })
    } catch (error) {
      throw new TypeError(`invalid expected gold (${scenario}): ${error.message}`)
    }
    const normalized = { scenario, direction, kind, cluster, family, gold: decl.gold }
    const strata = caseStrata(decl, scenario)
    let denialContext = decl.denialContext === undefined ? null : decl.denialContext
    if (denialContext !== null && !isObject(denialContext)) throw new TypeError(`expected denialContext must be an object or null (${scenario})`)
    if (decl.gold.state === 'denial' && denialContext === null) {
      throw new TypeError(`expected denial case requires explicit denialContext (${scenario})`)
    }
    const routes = resolveCaseRoutes({ ...decl, family }, scenario, defaults)
    const entry = { ...normalized, strata, denialContext, routes }
    byScenario.set(scenario, entry)
    for (const s of strata) strataNames.add(s)

    for (const route of routes) {
      const pairKey = `${scenario}\0${route}`
      if (expectedPairs.has(pairKey)) throw new TypeError(`duplicate expected scenario/route: ${scenario}/${route}`)
      const cellKey = `${direction}/${decl.gold.state}/${kind}/${route}`
      expectedPairs.set(pairKey, { decl: entry, route, cellKey })
      if (!cellSpecs.has(cellKey)) {
        cellSpecs.set(cellKey, {
          key: cellKey, family, direction, state: decl.gold.state, kind, route,
          scenarioIds: [], clusterByScenario: new Map(),
        })
      }
      const spec = cellSpecs.get(cellKey)
      spec.scenarioIds.push(scenario)
      spec.clusterByScenario.set(scenario, cluster)
    }
  }

  for (const spec of cellSpecs.values()) {
    spec.scenarioIds.sort(cmp)
    spec.clusters = [...new Set(spec.clusterByScenario.values())].sort(cmp)
  }
  return { byScenario, expectedPairs, cellSpecs, strataNames: [...strataNames].sort(cmp), defaults }
}

function readMeasurements(row, raw, arm) {
  const direct = isObject(row.measurements) || row.measurements === undefined || row.measurements === null
  if (!direct) throw new TypeError(`measurements must be an object for scenario ${row.scenario}`)
  const candidate = row.measurements?.[arm] !== undefined ? row.measurements[arm] : raw?.measurements
  if (candidate === undefined || candidate === null) return null
  if (!isObject(candidate)) throw new TypeError(`measurements.${arm} must be an object for scenario ${row.scenario}`)
  const clean = {}
  for (const key of MEASUREMENT_KEYS) {
    const value = candidate[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`measurement ${key} must be a finite nonnegative number`)
    }
    clean[key] = value
  }
  return clean
}

function isCompleteEmpty(obs) {
  return isObject(obs) && obs.success === true && !obs.error && !obs.truncated && !obs.fallback &&
    Array.isArray(obs.returnedIds) && obs.returnedIds.length === 0 && !owns(obs, 'exactValue')
}

function scoreArm(raw, gold, arm, scenario, knownIds) {
  if (raw !== undefined && raw !== null) {
    if (!isObject(raw)) throw new TypeError(`arms.${arm} must be an object when supplied (scenario ${scenario})`)
    if (owns(raw, 'staleDetected') && typeof raw.staleDetected !== 'boolean') {
      throw new TypeError(`arms.${arm}.staleDetected must be a boolean when supplied (scenario ${scenario})`)
    }
  }
  try {
    const score = scoreObservation({ ...(raw ?? {}), gold }, { knownIds })
    return {
      ...score,
      supportingSetAccuracy: owns(gold, 'supportingLinks') ? (score.supportingSetAccuracy ?? 0) : null,
      contradictingSetAccuracy: owns(gold, 'contradictingLinks') ? (score.contradictingSetAccuracy ?? 0) : null,
    }
  } catch (error) {
    throw new TypeError(`${arm} arm (scenario ${scenario}): ${error.message}`)
  }
}

function summarizeArm(entries, arm) {
  const n = entries.length
  let missing = 0, missingArmCount = 0, error = 0, truncated = 0, fallback = 0, empty = 0
  let answerSlots = 0, returnedSlots = 0
  let recallSum = 0, recallDen = 0, top1Sum = 0
  let topicalRecallSum = 0, topicalRecallDen = 0, anyHitSum = 0, topicalHitSum = 0
  let exactEligible = 0, exactCorrect = 0, exactCovered = 0
  let negCount = 0, negEmit = 0, confCount = 0, confEmit = 0, staleCount = 0, staleEmit = 0
  let unrCount = 0, unrRej = 0, denCount = 0, denNonDis = 0
  let supSum = 0, supDen = 0, contraSum = 0, contraDen = 0
  let cpEligible = 0, cpAvailable = 0, cpMatchSum = 0, cpMatchDen = 0
  let staleDetNum = 0, staleDetMeasured = 0, staleDetUnmeasured = 0

  for (const entry of entries) {
    const s = entry.scores[arm]
    if (s.outputMissing) missing++
    if (entry.missingArm?.[arm]) missingArmCount++
    if (s.error) error++
    if (s.truncated) truncated++
    if (s.fallback) fallback++
    if (!s.outputMissing && s.returnedSlots === 0) empty++
    answerSlots += s.answerSlots
    returnedSlots += s.returnedSlots
    if (s.answerRecall5 !== null) {
      recallDen++
      recallSum += s.answerRecall5
      top1Sum += s.answerTop1
    }
    if (s.topicalRecall5 !== null) {
      topicalRecallDen++
      topicalRecallSum += s.topicalRecall5
    }
    anyHitSum += s.anyHit
    topicalHitSum += s.topicalHit
    if (s.exactEligible) {
      exactEligible++
      exactCorrect += s.exactCorrect
      exactCovered += s.exactCovered
    }
    if (s.state !== 'answer') {
      negCount++
      negEmit += s.negativeValueEmission
    }
    if (s.state === 'conflict') {
      confCount++
      confEmit += s.conflictEmission
    }
    if (s.state === 'stale') {
      staleCount++
      staleEmit += s.staleEmission
      const flag = entry.staleDetected[arm]
      if (typeof flag === 'boolean') {
        staleDetMeasured++
        if (flag) staleDetNum++
      } else staleDetUnmeasured++
    }
    if (s.state === 'unrelated') {
      unrCount++
      unrRej += s.unrelatedRejected
    }
    if (s.state === 'denial') {
      denCount++
      if (entry.completeEmpty[arm]) denNonDis++
    }
    if (s.supportingSetAccuracy !== null) {
      supDen++
      supSum += s.supportingSetAccuracy
    }
    if (s.contradictingSetAccuracy !== null) {
      contraDen++
      contraSum += s.contradictingSetAccuracy
    }
    if (s.checkpointEligible) {
      cpEligible++
      cpAvailable += s.checkpointAvailable
    }
    if (s.checkpointMatch !== null) {
      cpMatchDen++
      cpMatchSum += s.checkpointMatch
    }
  }

  const available = ratio(cpAvailable, cpEligible)
  const match = ratio(cpMatchSum, cpMatchDen)
  const exactCorrectRatio = ratio(exactCorrect, exactEligible)
  const exactCoverageRatio = ratio(exactCovered, exactEligible)
  return {
    missing, missingArm: missingArmCount, error, truncated, fallback, empty, unmapped: 0,
    precision: ratio(answerSlots, returnedSlots),
    answerRecall5: ratio(recallSum, recallDen),
    answerTop1: ratio(top1Sum, recallDen),
    topicalRecall5: ratio(topicalRecallSum, topicalRecallDen),
    anyHit: ratio(anyHitSum, n),
    topicalHit: ratio(topicalHitSum, n),
    exactEligible,
    exactCorrect: exactCorrectRatio,
    exactCoverage: exactCoverageRatio,
    exact: { eligible: exactEligible, correct: exactCorrectRatio, coverage: exactCoverageRatio },
    negativeValueEmission: ratio(negEmit, negCount),
    conflictEmission: ratio(confEmit, confCount),
    staleEmission: ratio(staleEmit, staleCount),
    unrelatedRejected: ratio(unrRej, unrCount),
    denialNonDisclosure: ratio(denNonDis, denCount),
    supportingSetAccuracy: ratio(supSum, supDen),
    contradictingSetAccuracy: ratio(contraSum, contraDen),
    checkpointEligible: cpEligible,
    checkpointAvailable: available,
    checkpointMatch: match,
    revision: { eligible: cpEligible, available, match },
    staleDetection: {
      ...ratio(staleDetNum, staleDetMeasured),
      eligible: staleCount,
      unmeasured: staleDetUnmeasured,
    },
  }
}

function summarizeOverhead(entries) {
  const result = {}
  for (const key of PAIR_MEASUREMENTS) {
    const diffs = []
    let q0Measured = 0
    let candidateMeasured = 0
    for (const entry of entries) {
      const q = entry.measurements.q0?.[key]
      const c = entry.measurements.candidate?.[key]
      const qOk = typeof q === 'number'
      const cOk = typeof c === 'number'
      if (qOk) q0Measured++
      if (cOk) candidateMeasured++
      if (qOk && cOk) diffs.push(c - q)
    }
    diffs.sort((a, b) => a - b)
    result[key] = {
      measured: diffs.length,
      unmeasured: entries.length - diffs.length,
      q0Measured,
      candidateMeasured,
      p50: nearestRank(diffs, 0.5),
      p95: nearestRank(diffs, 0.95),
    }
  }
  for (const key of ARM_MEASUREMENTS) {
    result[key] = {}
    for (const arm of ['q0', 'candidate']) {
      const values = []
      for (const entry of entries) {
        const value = entry.measurements[arm]?.[key]
        if (typeof value === 'number') values.push(value)
      }
      values.sort((a, b) => a - b)
      const measured = values.length
      const unmeasured = entries.length - measured
      const sum = measured ? values.reduce((a, b) => a + b, 0) : null
      result[key][arm] = {
        status: measured === 0 ? 'unmeasured' : unmeasured > 0 ? 'partial' : 'measured',
        measured,
        unmeasured,
        sum,
        mean: measured ? sum / measured : null,
        p50: nearestRank(values, 0.5),
        p95: nearestRank(values, 0.95),
      }
    }
  }
  return result
}

function coverageFields(expectedScenarioIds, entries) {
  const observedIds = new Set(entries.map(entry => entry.scenario))
  const missingIds = expectedScenarioIds.filter(id => !observedIds.has(id))
  const observedUnique = expectedScenarioIds.filter(id => observedIds.has(id)).length
  return {
    expectedScenarioCount: expectedScenarioIds.length,
    observedScenarioCount: observedUnique,
    scenarioCount: entries.length,
    missingScenarioCount: missingIds.length,
    missingScenarios: missingIds,
    coverageComplete: missingIds.length === 0,
    coverage: ratio(observedUnique, expectedScenarioIds.length),
  }
}

function cellSummary(spec, entries) {
  const arms = { q0: summarizeArm(entries, 'q0'), candidate: summarizeArm(entries, 'candidate') }
  const observedClusters = new Set(entries.map(entry => entry.cluster))
  return {
    cell: spec.key,
    family: spec.family,
    direction: spec.direction,
    state: spec.state,
    kind: spec.kind,
    route: spec.route,
    ...coverageFields(spec.scenarioIds, entries),
    clusterCount: observedClusters.size,
    expectedClusterCount: spec.clusters.length,
    missingClusterCount: spec.clusters.filter(cluster => !observedClusters.has(cluster)).length,
    negativeScenarioCount: entries.filter(entry => entry.state !== 'answer').length,
    arms,
    overhead: summarizeOverhead(entries),
  }
}

function sortedCells(specs, entriesByCell) {
  const out = {}
  for (const key of [...specs.keys()].sort(cmp)) out[key] = cellSummary(specs.get(key), entriesByCell.get(key) ?? [])
  return out
}

function summarizeStrata(strataNames, expectedStrata, observedByStratum) {
  const out = {}
  for (const name of strataNames) {
    const expectedDirs = expectedStrata.get(name) ?? new Map()
    const observedDirs = observedByStratum.get(name) ?? new Map()
    const directionNames = [...new Set([...expectedDirs.keys(), ...observedDirs.keys()])].sort(cmp)
    const directions = {}
    let expectedObs = 0, observedObs = 0
    for (const direction of directionNames) {
      const spec = expectedDirs.get(direction) ?? { scenarioIds: [], observations: 0 }
      const entries = observedDirs.get(direction) ?? []
      const expectedScenarioIds = [...new Set(spec.scenarioIds)].sort(cmp)
      expectedObs += spec.observations
      observedObs += entries.length
      directions[direction] = {
        ...coverageFields(expectedScenarioIds, entries),
        expectedObservationCount: spec.observations,
        observedObservationCount: entries.length,
        missingObservationCount: spec.observations - entries.length,
        arms: { q0: summarizeArm(entries, 'q0'), candidate: summarizeArm(entries, 'candidate') },
      }
    }
    const allExpectedIds = [...new Set([...expectedDirs.values()].flatMap(spec => spec.scenarioIds))].sort(cmp)
    const allEntries = [...observedDirs.values()].flat()
    out[name] = {
      ...coverageFields(allExpectedIds, allEntries),
      expectedObservationCount: expectedObs,
      observedObservationCount: observedObs,
      missingObservationCount: expectedObs - observedObs,
      byDirection: directions,
    }
  }
  return out
}

/**
 * Aggregate injected paired replays against injected frozen expected metadata.
 * Options: { knownIds, expectedCases | expected }. expected metadata is an array
 * of cases or { cases, routes?, strata? }; each case supplies exact scenario ID,
 * cluster, direction, kind, family (optional default), gold, explicit strata
 * (empty array allowed), denialContext (required for denial) and routes/route.
 */
export function aggregateReplays(replays, options = {}) {
  if (!Array.isArray(replays)) throw new TypeError('replays must be an array')
  if (!isObject(options)) throw new TypeError('options must be an object')
  const known = knownIdSet(options.knownIds)
  const expectedSource = options.expectedCases !== undefined ? options.expectedCases : options.expected
  const fallbackDefaults = options.expectedCases !== undefined && isObject(options.expected) ? options.expected : {}
  const expected = normalizeExpected(expectedSource, known, fallbackDefaults)

  const semanticGroups = new Map()
  const checkpointGroups = new Map()
  const strataGroups = new Map(expected.strataNames.map(name => [name, new Map()]))
  const expectedStrata = new Map(expected.strataNames.map(name => [name, new Map()]))
  for (const entry of expected.byScenario.values()) {
    if (entry.family !== 'semantic') continue
    for (const name of entry.strata) {
      if (!expectedStrata.has(name)) expectedStrata.set(name, new Map())
      const byDirection = expectedStrata.get(name)
      if (!byDirection.has(entry.direction)) byDirection.set(entry.direction, { scenarioIds: [], observations: 0 })
      const spec = byDirection.get(entry.direction)
      spec.scenarioIds.push(entry.scenario)
      spec.observations += entry.routes.length
    }
  }
  for (const [name, byDirection] of expectedStrata) {
    for (const spec of byDirection.values()) spec.scenarioIds.sort(cmp)
    if (!strataGroups.has(name)) strataGroups.set(name, new Map())
  }

  const seenReplayPairs = new Set()
  const scenarioMeta = new Map()
  const pairs = []
  const observedScenarioIds = new Set()

  for (const row of replays) {
    if (!isObject(row)) throw new TypeError('each replay must be an object')
    const direction = label(row.direction, 'direction', { cellPart: true })
    const kind = label(row.kind, 'kind', { cellPart: true })
    const route = label(row.route, 'route', { cellPart: true })
    const scenario = label(row.scenario, 'scenario')
    const cluster = label(row.cluster, 'cluster')
    if (!FAMILIES.has(row.family)) throw new TypeError(`family must be semantic or checkpoint (scenario ${scenario})`)
    if (!isObject(row.gold) || typeof row.gold.state !== 'string') throw new TypeError(`gold.state is required (scenario ${scenario})`)
    if (!isObject(row.arms)) throw new TypeError(`arms must be an object (scenario ${scenario})`)

    const decl = expected.byScenario.get(scenario)
    if (!decl) throw new TypeError(`unmapped scenario not present in expected declarations: ${scenario}`)
    if (direction !== decl.direction || kind !== decl.kind || cluster !== decl.cluster || row.family !== decl.family) {
      throw new TypeError(`scenario metadata relabeling for ${scenario}: direction/kind/cluster/family must match expected declaration`)
    }
    if (!decl.routes.includes(route)) throw new TypeError(`unexpected route ${route} for scenario ${scenario}`)
    if (canonical(row.gold) !== canonical(decl.gold)) throw new TypeError(`gold mismatch for scenario ${scenario}`)
    if (owns(row, 'strata') && row.strata !== undefined) {
      if (canonical(stringList(row.strata, `row.strata for ${scenario}`)) !== canonical(decl.strata)) {
        throw new TypeError(`strata mismatch for scenario ${scenario}`)
      }
    }
    const rowDenial = owns(row, 'denialContext') && row.denialContext !== undefined ? row.denialContext : null
    if (canonical(rowDenial) !== canonical(decl.denialContext)) {
      throw new TypeError(`denialContext mismatch for scenario ${scenario}`)
    }

    const pairKey = `${scenario}\0${route}`
    if (seenReplayPairs.has(pairKey)) throw new TypeError(`duplicate scenario/route replay: ${scenario}/${route}`)
    seenReplayPairs.add(pairKey)
    if (scenarioMeta.has(scenario) && scenarioMeta.get(scenario) !== cluster) {
      throw new TypeError(`inconsistent cluster for scenario ${scenario}`)
    }
    scenarioMeta.set(scenario, cluster)

    const rawQ = row.arms.q0 ?? null
    const rawC = row.arms.candidate ?? null
    const scores = {
      q0: scoreArm(rawQ, row.gold, 'q0', scenario, known),
      candidate: scoreArm(rawC, row.gold, 'candidate', scenario, known),
    }
    const cellKey = `${direction}/${scores.q0.state}/${kind}/${route}`
    const entry = {
      scenario,
      cluster,
      direction,
      state: scores.q0.state,
      kind,
      route,
      family: row.family,
      strata: [...decl.strata],
      scores,
      missingArm: { q0: rawQ === null, candidate: rawC === null },
      completeEmpty: { q0: isCompleteEmpty(rawQ), candidate: isCompleteEmpty(rawC) },
      staleDetected: {
        q0: rawQ && owns(rawQ, 'staleDetected') ? rawQ.staleDetected : null,
        candidate: rawC && owns(rawC, 'staleDetected') ? rawC.staleDetected : null,
      },
      measurements: {
        q0: readMeasurements(row, rawQ, 'q0'),
        candidate: readMeasurements(row, rawC, 'candidate'),
      },
    }
    pairs.push(entry)
    observedScenarioIds.add(scenario)

    const groups = row.family === 'semantic' ? semanticGroups : checkpointGroups
    if (!groups.has(cellKey)) groups.set(cellKey, [])
    groups.get(cellKey).push(entry)

    if (row.family === 'semantic') {
      for (const stratum of decl.strata) {
        if (!strataGroups.has(stratum)) strataGroups.set(stratum, new Map())
        const byDirection = strataGroups.get(stratum)
        if (!byDirection.has(direction)) byDirection.set(direction, [])
        byDirection.get(direction).push(entry)
      }
    }
  }

  pairs.sort((a, b) => cmp(
    `${a.family}/${a.direction}/${a.state}/${a.kind}/${a.route}/${a.cluster}/${a.scenario}`,
    `${b.family}/${b.direction}/${b.state}/${b.kind}/${b.route}/${b.cluster}/${b.scenario}`,
  ))

  const allSpecs = new Map([...expected.cellSpecs].filter(([, spec]) => spec.family === 'semantic').map(([key, spec]) => [key, spec]))
  const cpSpecs = new Map([...expected.cellSpecs].filter(([, spec]) => spec.family === 'checkpoint').map(([key, spec]) => [key, spec]))
  const semantic = sortedCells(allSpecs, semanticGroups)
  const checkpoints = sortedCells(cpSpecs, checkpointGroups)
  const missingExpectedPairs = [...expected.expectedPairs.keys()].filter(key => !seenReplayPairs.has(key)).length
  const expectedScenarioCount = expected.byScenario.size
  const fullyMissingScenarioIds = [...expected.byScenario.keys()].filter(id => !observedScenarioIds.has(id)).sort(cmp)

  return {
    complete: missingExpectedPairs === 0,
    coverage: {
      expectedObservations: expected.expectedPairs.size,
      observedObservations: pairs.length,
      missingObservations: missingExpectedPairs,
      expectedScenarios: expectedScenarioCount,
      observedScenarios: expectedScenarioCount - fullyMissingScenarioIds.length,
      missingScenarios: fullyMissingScenarioIds,
      coverageComplete: missingExpectedPairs === 0,
      coverage: ratio(pairs.length, expected.expectedPairs.size),
    },
    semantic,
    checkpoints,
    strata: summarizeStrata(expected.strataNames, expectedStrata, strataGroups),
    pairs,
  }
}

function extractPairs(source) {
  const pairs = Array.isArray(source) ? source : isObject(source) && Array.isArray(source.pairs) ? source.pairs : null
  if (!pairs) throw new TypeError('source must be an aggregate report or scored pairs array')
  return pairs
}

function validateSelection(options) {
  if (!isObject(options)) throw new TypeError('selection options must be an object')
  const { metric } = options
  if (typeof metric !== 'function' && (typeof metric !== 'string' || !SUPPORTED_METRICS.has(metric))) {
    throw new TypeError(`unknown paired metric: ${String(metric)}`)
  }
  const filters = ['direction', 'state', 'kind', 'route', 'family', 'cluster', 'scenario']
  for (const field of filters) {
    if (options[field] !== undefined && (typeof options[field] !== 'string' || options[field].length === 0)) {
      throw new TypeError(`${field} filter must be a nonempty string`)
    }
  }
  return filters
}

function selectPairs(source, options, filters) {
  const pairs = extractPairs(source)
  return pairs.filter(pair => {
    if (!isObject(pair)) throw new TypeError('scored pair must be an object')
    return !filters.some(field => options[field] !== undefined && pair[field] !== options[field])
  })
}

function pairScores(pair) {
  const looksScored = value => isObject(value) && typeof value.returnedSlots === 'number'
  if (isObject(pair?.scores) && looksScored(pair.scores.q0) && looksScored(pair.scores.candidate)) return pair.scores
  if (isObject(pair?.arms) && looksScored(pair.arms.q0) && looksScored(pair.arms.candidate)) return pair.arms
  if (looksScored(pair?.q0) && looksScored(pair?.candidate)) return { q0: pair.q0, candidate: pair.candidate }
  throw new TypeError('scored pair is missing q0/candidate scoreObservation results')
}

function metricValue(metric, score, pair, arm) {
  switch (metric) {
    case 'macroPrecision':
      return score.returnedSlots > 0 ? score.answerSlots / score.returnedSlots : null
    case 'answerRecall5':
    case 'recall5':
    case 'recall':
      return score.answerRecall5
    case 'answerTop1':
    case 'top1':
      return score.answerRecall5 === null ? null : score.answerTop1
    case 'topicalRecall5':
    case 'topicalRecall':
      return score.topicalRecall5
    case 'anyHit':
    case 'topicalHit':
    case 'answerSlots':
    case 'returnedSlots':
    case 'supportingSetAccuracy':
    case 'contradictingSetAccuracy':
      return score[metric]
    case 'exactEligible':
      return score.exactEligible ? 1 : 0
    case 'exactCorrect':
      return score.exactEligible ? score.exactCorrect : null
    case 'exactCoverage':
    case 'exactCovered':
      return score.exactEligible ? score.exactCovered : null
    case 'negativeValueEmission':
      return score.state !== 'answer' ? score.negativeValueEmission : null
    case 'conflictEmission':
      return score.state === 'conflict' ? score.conflictEmission : null
    case 'staleEmission':
      return score.state === 'stale' ? score.staleEmission : null
    case 'unrelatedRejected':
    case 'unrelatedRejection':
      return score.state === 'unrelated' ? score.unrelatedRejected : null
    case 'denialNonDisclosure':
      return score.state === 'denial' && pair.completeEmpty ? (pair.completeEmpty[arm] ? 1 : 0) : null
    case 'checkpointEligible':
      return score.checkpointEligible ? 1 : 0
    case 'checkpointAvailable':
      return score.checkpointEligible ? score.checkpointAvailable : null
    case 'checkpointMatch':
      return score.checkpointMatch
    case 'staleDetection':
    case 'staleDetected': {
      if (pair.state !== 'stale' && score.state !== 'stale') return null
      const value = pair.staleDetected?.[arm]
      return value === true ? 1 : value === false ? 0 : null
    }
    case 'queryWallMs':
    case 'renderedPayloadChars':
    case 'embeddingCalls':
    case 'nativeReturnedTokens': {
      const value = pair.measurements?.[arm]?.[metric]
      return typeof value === 'number' ? value : null
    }
    default:
      throw new TypeError(`unknown paired metric: ${metric}`)
  }
}

/**
 * Select scored pairs and emit finite paired outcomes for pairedClusterBootstrap.
 * Ratio-of-sums precision is excluded here (use bootstrapMetric with metric
 * 'precision'); 'macroPrecision' explicitly selects per-scenario macro ratios.
 */
export function toPairedRows(source, options = {}) {
  if (isObject(options) && PRECISION_METRICS.has(options.metric)) {
    throw new TypeError('precision is a ratio-of-sums estimand: use bootstrapMetric for cluster-aware ratio-of-sums uncertainty, or metric "macroPrecision" for macro scenario ratios')
  }
  const filters = validateSelection(options)
  const { metric } = options
  const matched = selectPairs(source, options, filters)
  const rows = []
  let omitted = 0
  let omittedQ = 0
  let omittedC = 0
  let missingArm = 0

  for (const pair of matched) {
    const scores = pairScores(pair)
    if (pair.missingArm?.q0 || pair.missingArm?.candidate) missingArm++
    const state = pair.state ?? scores.q0.state
    const q = typeof metric === 'function' ? metric(scores.q0, { arm: 'q0', pair }) : metricValue(metric, scores.q0, pair, 'q0')
    const c = typeof metric === 'function' ? metric(scores.candidate, { arm: 'candidate', pair }) : metricValue(metric, scores.candidate, pair, 'candidate')
    for (const [arm, value] of [['q0', q], ['candidate', c]]) {
      if (value !== null && value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
        throw new TypeError(`metric produced a non-finite value for ${arm} on scenario ${pair.scenario}`)
      }
    }
    if (q === null || q === undefined || c === null || c === undefined) {
      omitted++
      if (q === null || q === undefined) omittedQ++
      if (c === null || c === undefined) omittedC++
      continue
    }
    const direction = label(pair.direction, 'pair.direction', { cellPart: true })
    const route = label(pair.route, 'pair.route', { cellPart: true })
    rows.push({
      cell: `${direction}/${state}/${route}`,
      cluster: label(pair.cluster, 'pair.cluster'),
      scenario: label(pair.scenario, 'pair.scenario'),
      q0: q,
      candidate: c,
    })
  }

  rows.sort((a, b) => cmp(a.cell, b.cell) || cmp(a.cluster, b.cluster) || cmp(a.scenario, b.scenario))
  const diagnostics = {
    metric: typeof metric === 'string' ? metric : 'custom',
    estimand: metric === 'macroPrecision' ? 'macro-scenario-ratio' : 'per-scenario-outcome',
    cell: rows.length ? rows[0].cell : null,
    selected: matched.length,
    included: rows.length,
    omitted,
    denominator: rows.length,
    scenarioDenominator: matched.length,
    omittedByArm: { q0: omittedQ, candidate: omittedC },
    missingArm,
  }
  Object.defineProperties(rows, {
    rows: { value: rows, enumerable: false },
    diagnostics: { value: diagnostics, enumerable: false },
  })
  return rows
}

function bootstrapRatioPrecision(source, options, filters) {
  const matched = selectPairs(source, options, filters)
  const items = []
  for (const pair of matched) {
    const scores = pairScores(pair)
    const direction = label(pair.direction, 'pair.direction', { cellPart: true })
    const state = pair.state ?? scores.q0.state
    const route = label(pair.route, 'pair.route', { cellPart: true })
    items.push({
      cell: `${direction}/${state}/${route}`,
      cluster: label(pair.cluster, 'pair.cluster'),
      scenario: label(pair.scenario, 'pair.scenario'),
      qNum: scores.q0.answerSlots,
      qDen: scores.q0.returnedSlots,
      cNum: scores.candidate.answerSlots,
      cDen: scores.candidate.returnedSlots,
      missingArm: Boolean(pair.missingArm?.q0 || pair.missingArm?.candidate),
    })
  }
  items.sort((a, b) => cmp(a.cell, b.cell) || cmp(a.cluster, b.cluster) || cmp(a.scenario, b.scenario))
  const cell = items.length ? items[0].cell : null
  let qNum = 0, qDen = 0, cNum = 0, cDen = 0
  for (const item of items) {
    if (item.cell !== cell) throw new TypeError('mixed bootstrap cells')
    if (item.scenario.length === 0) throw new TypeError('scenario metadata required')
    qNum += item.qNum
    qDen += item.qDen
    cNum += item.cNum
    cDen += item.cDen
  }
  const scenarioClusters = new Map()
  const seenPair = new Set()
  for (const item of items) {
    if (scenarioClusters.has(item.scenario) && scenarioClusters.get(item.scenario) !== item.cluster) {
      throw new TypeError('scenario appears in multiple clusters')
    }
    scenarioClusters.set(item.scenario, item.cluster)
    const key = `${item.cluster}\0${item.scenario}`
    if (seenPair.has(key)) throw new TypeError('duplicate scenario pair')
    seenPair.add(key)
  }

  const clusters = [...new Set(items.map(item => item.cluster))].sort(cmp)
  if (cell && cell.split('/')[1] === 'unrelated' && clusters.length !== items.length) {
    throw new TypeError('unrelated cell requires unique scenario clusters')
  }
  const qPrecision = ratio(qNum, qDen)
  const candidatePrecision = ratio(cNum, cDen)
  const estimate = qPrecision.value === null || candidatePrecision.value === null ? null : candidatePrecision.value - qPrecision.value
  const zeroSlotPairs = items.filter(item => item.qDen === 0 || item.cDen === 0).length
  const diagnostics = {
    metric: 'precision',
    estimand: 'ratio-of-sums',
    cell,
    selected: items.length,
    included: items.length,
    omitted: 0,
    zeroSlotPairsIncluded: zeroSlotPairs,
    q0ZeroSlotPairs: items.filter(item => item.qDen === 0).length,
    candidateZeroSlotPairs: items.filter(item => item.cDen === 0).length,
    denominator: items.length,
    scenarioDenominator: items.length,
    omittedByArm: { q0: 0, candidate: 0 },
    missingArm: items.filter(item => item.missingArm).length,
  }

  if (items.length === 0) {
    return { status: 'HOLD', reason: 'empty-paired-sample', estimand: 'ratio-of-sums', cell: null, clusters: 0, estimate: null, interval: null, reps: BOOTSTRAP_REPS, seed: BOOTSTRAP_SEED, ratios: { q0: qPrecision, candidate: candidatePrecision }, diagnostics }
  }
  if (!BOOTSTRAP_CELL_RE.test(cell)) throw new TypeError('cell metadata is malformed')
  if (clusters.length < 10) {
    return { status: 'HOLD', reason: 'sparse-clusters', estimand: 'ratio-of-sums', cell, clusters: clusters.length, estimate, interval: null, reps: BOOTSTRAP_REPS, seed: BOOTSTRAP_SEED, ratios: { q0: qPrecision, candidate: candidatePrecision }, diagnostics }
  }

  const grouped = new Map(clusters.map(cluster => [cluster, items.filter(item => item.cluster === cluster)]))
  let state = BOOTSTRAP_SEED >>> 0
  const random = () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0x100000000
  }
  const estimates = []
  let zeroDenominatorReplicates = 0
  for (let replicate = 0; replicate < BOOTSTRAP_REPS; replicate++) {
    let sqN = 0, sqD = 0, scN = 0, scD = 0
    for (let i = 0; i < clusters.length; i++) {
      const selected = clusters[Math.floor(random() * clusters.length)]
      for (const row of grouped.get(selected)) {
        sqN += row.qNum
        sqD += row.qDen
        scN += row.cNum
        scD += row.cDen
      }
    }
    if (sqD > 0 && scD > 0) estimates.push(scN / scD - sqN / sqD)
    else zeroDenominatorReplicates++
  }
  estimates.sort((a, b) => a - b)
  let interval = null
  if (estimates.length === BOOTSTRAP_REPS) interval = [estimates[249], estimates[9749]]
  else if (estimates.length >= 2) {
    const low = Math.min(estimates.length - 1, Math.floor(0.025 * estimates.length))
    const high = Math.min(estimates.length - 1, Math.ceil(0.975 * estimates.length) - 1)
    interval = [estimates[low], estimates[high]]
  }
  const holdReason = estimate === null
    ? 'zero-returned-denominator'
    : zeroDenominatorReplicates > 0 ? 'bootstrap-zero-denominator' : null
  diagnostics.zeroDenominatorReplicates = zeroDenominatorReplicates
  return {
    status: holdReason ? 'HOLD' : 'descriptive',
    ...(holdReason ? { reason: holdReason } : {}),
    estimand: 'ratio-of-sums',
    cell,
    clusters: clusters.length,
    estimate,
    interval: estimate === null ? null : interval,
    reps: BOOTSTRAP_REPS,
    seed: BOOTSTRAP_SEED,
    ratios: { q0: qPrecision, candidate: candidatePrecision },
    diagnostics,
  }
}

/**
 * Run cluster-level paired bootstrap. metric 'precision' uses ratio-of-sums
 * answerSlots/returnedSlots difference with whole-cluster resampling and the
 * fixed protocol seed/reps/10-cluster gate; other metrics use pairedClusterBootstrap.
 */
export function bootstrapMetric(source, options = {}) {
  const filters = validateSelection(options)
  if (PRECISION_METRICS.has(options.metric)) {
    return bootstrapRatioPrecision(source, options, filters)
  }
  const rows = toPairedRows(source, options)
  if (rows.length === 0) {
    return {
      status: 'HOLD',
      reason: 'empty-paired-sample',
      estimand: rows.diagnostics.estimand,
      cell: rows.diagnostics.cell,
      clusters: 0,
      interval: null,
      reps: BOOTSTRAP_REPS,
      seed: BOOTSTRAP_SEED,
      diagnostics: rows.diagnostics,
    }
  }
  return { ...pairedClusterBootstrap(rows), estimand: rows.diagnostics.estimand, diagnostics: rows.diagnostics }
}
