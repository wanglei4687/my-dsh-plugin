// Pure scoring components for synthetic paired observations. No corpus loading,
// runtime retrieval, filesystem, or provider access is performed here.

const STATES = new Set([
  'answer', 'missing-attribute', 'topical-no-answer',
  'unrelated', 'conflict', 'stale', 'denial',
])
const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key)

function idSet(values, label, knownIds) {
  if (!Array.isArray(values)) throw new TypeError(`${label} must be an array`)
  const seen = new Set()
  for (const id of values) {
    if (typeof id !== 'string' || id.length === 0) throw new TypeError(`${label} contains malformed ID`)
    if (seen.has(id)) throw new TypeError(`${label} contains duplicate ID: ${id}`)
    if (knownIds && !knownIds.has(id)) throw new TypeError(`${label} contains unmapped ID: ${id}`)
    seen.add(id)
  }
  return seen
}

function exactSetEqual(actual, expected) {
  if (actual === null || expected === null) return null
  if (!(actual instanceof Set) || !(expected instanceof Set)) return null
  return actual.size === expected.size && [...actual].every(value => expected.has(value)) ? 1 : 0
}

/**
 * Score one paired arm observation. Gold is scorer-only; the caller must not
 * expose it to routing or retrieval. returnedIds and supplied link arrays are
 * complete arrays; omit returnedIds only to represent missing output. exact
 * eligibility is explicit via gold.exactEligible and independent of arm result.
 */
export function scoreObservation(observation, { knownIds } = {}) {
  if (!observation || typeof observation !== 'object' || !observation.gold) throw new TypeError('observation.gold is required')
  const { gold } = observation
  if (!STATES.has(gold.state)) throw new TypeError('unknown gold state')
  for (const key of ['exactEligible', 'checkpointEligible']) {
    if (owns(gold, key) && typeof gold[key] !== 'boolean') throw new TypeError(`gold.${key} must be boolean`)
  }
  for (const key of ['success', 'error', 'truncated', 'fallback']) {
    if (owns(observation, key) && typeof observation[key] !== 'boolean') throw new TypeError(`${key} must be boolean`)
  }
  if (owns(observation, 'returnedIds') && !Array.isArray(observation.returnedIds)) throw new TypeError('returnedIds must be an array when supplied')
  if (owns(observation, 'exactValue') && typeof observation.exactValue !== 'string') throw new TypeError('exactValue must be a string when supplied')
  if (owns(gold, 'exactValue') && typeof gold.exactValue !== 'string') throw new TypeError('gold.exactValue must be a string')
  if (owns(observation, 'checkpointRevision') && (!Number.isSafeInteger(observation.checkpointRevision) || observation.checkpointRevision < 0)) throw new TypeError('checkpointRevision must be a safe nonnegative integer')
  if (owns(gold, 'checkpointRevision') && (!Number.isSafeInteger(gold.checkpointRevision) || gold.checkpointRevision < 0)) throw new TypeError('gold.checkpointRevision must be a safe nonnegative integer')
  if (gold.checkpointEligible === true && !owns(gold, 'checkpointRevision')) throw new TypeError('eligible checkpoint requires expected revision')
  if (gold.state === 'answer' && (!Array.isArray(gold.answerIds) || gold.answerIds.length === 0)) throw new TypeError('answer state requires answer IDs')
  if (gold.state !== 'answer' && Array.isArray(gold.answerIds) && gold.answerIds.length > 0) throw new TypeError('negative state cannot have answer IDs')
  if (gold.state === 'unrelated' && ((gold.answerIds?.length ?? 0) > 0 || (gold.topicalIds?.length ?? 0) > 0)) throw new TypeError('unrelated state cannot have answer or topical IDs')
  if (['missing-attribute', 'topical-no-answer', 'conflict', 'stale'].includes(gold.state) && (!Array.isArray(gold.topicalIds) || gold.topicalIds.length === 0)) {
    throw new TypeError('topical negative state requires topical IDs')
  }
  const universe = knownIds ? new Set(knownIds) : null
  for (const key of ['answerIds', 'topicalIds']) {
    if (owns(gold, key)) idSet(gold[key], `gold.${key}`, universe)
  }
  const answers = idSet(gold.answerIds ?? [], 'gold.answerIds', universe)
  const topical = idSet([...(gold.answerIds ?? []), ...(gold.topicalIds ?? [])], 'gold topical IDs', universe)
  const outputPresent = Array.isArray(observation.returnedIds)
  const returned = outputPresent ? idSet(observation.returnedIds, 'returnedIds', universe) : new Set()
  const slots = outputPresent ? observation.returnedIds.slice(0, 5) : []
  const hitCount = set => slots.filter(id => set.has(id)).length
  const answerHits = hitCount(answers)
  const topicalHits = hitCount(topical)
  const exactEligible = gold.exactEligible === true
  const completeSuccess = observation.success === true && !observation.error && !observation.truncated && !observation.fallback
  const exactReturned = owns(observation, 'exactValue')
  const checkpointEligible = gold.checkpointEligible === true
  const checkpointReturned = owns(observation, 'checkpointRevision')
  const supporting = owns(observation, 'supportingLinks') ? idSet(observation.supportingLinks, 'supportingLinks', universe) : null
  const expectedSupporting = owns(gold, 'supportingLinks') ? idSet(gold.supportingLinks, 'gold.supportingLinks', universe) : null
  const contradicting = owns(observation, 'contradictingLinks') ? idSet(observation.contradictingLinks, 'contradictingLinks', universe) : null
  const expectedContradicting = owns(gold, 'contradictingLinks') ? idSet(gold.contradictingLinks, 'gold.contradictingLinks', universe) : null
  const negative = gold.state !== 'answer'
  const emptySuccessful = completeSuccess && outputPresent && returned.size === 0 && !exactReturned
  const emittedValue = exactReturned ? 1 : 0

  return {
    state: gold.state,
    answerSlots: completeSuccess ? answerHits : 0,
    returnedSlots: slots.length,
    answerTop1: completeSuccess && slots.length > 0 && answers.has(slots[0]) ? 1 : 0,
    answerRecall5: answers.size ? (completeSuccess && answerHits ? 1 : 0) : null,
    topicalRecall5: topical.size ? (completeSuccess && topicalHits ? 1 : 0) : null,
    anyHit: returned.size ? 1 : 0,
    topicalHit: topicalHits ? 1 : 0,
    exactEligible,
    exactCorrect: exactEligible && completeSuccess && exactReturned && observation.exactValue === gold.exactValue ? 1 : 0,
    exactCovered: exactEligible && completeSuccess && exactReturned ? 1 : 0,
    negativeValueEmission: negative && emittedValue,
    conflictEmission: gold.state === 'conflict' && emittedValue,
    staleEmission: gold.state === 'stale' && emittedValue,
    checkpointEligible,
    checkpointAvailable: checkpointEligible && completeSuccess && checkpointReturned ? 1 : 0,
    checkpointMatch: checkpointEligible ? (completeSuccess && checkpointReturned ? (observation.checkpointRevision === gold.checkpointRevision ? 1 : 0) : 0) : null,
    supportingSetAccuracy: completeSuccess ? exactSetEqual(supporting, expectedSupporting) : null,
    contradictingSetAccuracy: completeSuccess ? exactSetEqual(contradicting, expectedContradicting) : null,
    unrelatedRejected: gold.state === 'unrelated' && emptySuccessful ? 1 : 0,
    outputMissing: !outputPresent,
    error: Boolean(observation.error),
    truncated: Boolean(observation.truncated),
    fallback: Boolean(observation.fallback),
  }
}

/**
 * Paired-cluster bootstrap bound to one validated direction/state/route cell.
 * Rows require matching nonempty metadata and one observation per scenario per
 * arm. Fixed protocol gate, seed, and reps cannot be overridden.
 */
export function pairedClusterBootstrap(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new TypeError('rows must be nonempty')
  const cell = rows[0].cell
  if (typeof cell !== 'string' || !/^(zh-to-zh|zh-to-en|en-to-zh|en-to-en)\/(answer|missing-attribute|topical-no-answer|unrelated|conflict|stale|denial)\/[a-z0-9-]+$/.test(cell)) throw new TypeError('cell metadata is malformed')
  const scenarioClusters = new Map()
  for (const row of rows) {
    if (row.cell !== cell) throw new TypeError('mixed bootstrap cells')
    if (typeof row.cluster !== 'string' || !row.cluster || typeof row.scenario !== 'string' || !row.scenario) throw new TypeError('cluster and scenario metadata are required')
    if (!Number.isFinite(row.q0) || !Number.isFinite(row.candidate)) throw new TypeError('paired outcomes must be finite numbers')
    const existingCluster = scenarioClusters.get(row.scenario)
    if (existingCluster !== undefined && existingCluster !== row.cluster) throw new TypeError('scenario appears in multiple clusters')
    scenarioClusters.set(row.scenario, row.cluster)
  }
  if (cell.split('/')[1] === 'unrelated' && new Set(rows.map(row => row.cluster)).size !== rows.length) throw new TypeError('unrelated cell requires unique scenario clusters')
  const pairs = new Set(rows.map(row => `${row.cluster}\0${row.scenario}`))
  if (pairs.size !== rows.length) throw new TypeError('duplicate scenario pair')
  const clusters = [...new Set(rows.map(row => row.cluster))]
  const differences = rows.map(row => {
    const difference = row.candidate - row.q0
    if (!Number.isFinite(difference)) throw new TypeError('paired differences must be finite')
    return difference
  })
  const total = differences.reduce((sum, value) => {
    const next = sum + value
    if (!Number.isFinite(next)) throw new TypeError('paired difference sum must be finite')
    return next
  }, 0)
  const reps = 10000
  const seed = 20261222
  if (clusters.length < 10) return { status: 'HOLD', reason: 'sparse-clusters', cell, clusters: clusters.length, interval: null, reps, seed }
  let state = seed >>> 0
  const random = () => { state = (1664525 * state + 1013904223) >>> 0; return state / 0x100000000 }
  const grouped = new Map(clusters.map(cluster => [cluster, rows.filter(row => row.cluster === cluster)]))
  const estimates = []
  for (let replicate = 0; replicate < reps; replicate++) {
    const selected = []
    for (let i = 0; i < clusters.length; i++) selected.push(clusters[Math.floor(random() * clusters.length)])
    const sampled = selected.flatMap(cluster => grouped.get(cluster))
    const estimate = sampled.reduce((sum, row) => sum + (row.candidate - row.q0), 0) / sampled.length
    if (!Number.isFinite(estimate)) throw new TypeError('bootstrap estimate must be finite')
    estimates.push(estimate)
  }
  estimates.sort((a, b) => a - b)
  const estimate = total / rows.length
  return { status: 'descriptive', cell, clusters: clusters.length, estimate, interval: [estimates[249], estimates[9749]], reps, seed }
}
