// MEM-QUERY-01 pure scoring and paired-comparison helpers.
//
// Primary scoring is defined over the ordinary hybrid result only:
//   - Top-1: first returned record is in relevantIds.
//   - Recall@5: any relevant record is in the first five.
//   - MRR@5: reciprocal rank of the first relevant record in the first five.
//   - Answer-bearing recall@5: any answerId is in the first five.
//   - Answer-bearing precision@5: |answerIds in first five| / 5 per positive query.
//   - Irrelevant-query rejection: an absent query returns zero records.
// relatedIds may contain relevant context records that are not answerIds.
// Every ratio carries its numerator and denominator.

export const METRICS_VERSION = 'query-instruction-metrics-v1'

export const DIRECTIONS = Object.freeze(['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en'])
export const MEMORY_TYPES = Object.freeze(['fact', 'preference', 'constraint', 'decision', 'troubleshooting', 'task_context'])
export const ABSENT_KINDS = Object.freeze(['missing-attribute', 'topical-no-answer', 'unrelated'])
export const TOP_K = 5

function ratio(numerator, denominator) {
  return {
    value: denominator > 0 ? numerator / denominator : null,
    numerator,
    denominator,
  }
}

export function instructionOverhead(prefix) {
  const text = typeof prefix === 'string' ? prefix : ''
  const utf16Length = text.length
  const codePointLength = [...text].length
  return {
    utf16Length,
    codePointLength,
    estimatedTokens: Math.ceil(utf16Length / 4),
    estimateMethod: 'ceil(utf16 code units / 4); rough estimate, not a tokenizer',
    codePointMethod: 'Unicode code points via string iteration',
  }
}

export function rankOf(returnedIds, targetIds, limit = TOP_K) {
  if (!Array.isArray(returnedIds) || !Array.isArray(targetIds) || targetIds.length === 0) return null
  const targets = new Set(targetIds)
  const end = Math.min(returnedIds.length, limit)
  for (let i = 0; i < end; i++) {
    if (targets.has(returnedIds[i])) return i + 1
  }
  return null
}

export function countAnswerHits(returnedIds, answerIds, limit = TOP_K) {
  if (!Array.isArray(returnedIds) || !Array.isArray(answerIds) || answerIds.length === 0) return 0
  const answers = new Set(answerIds)
  let count = 0
  const end = Math.min(returnedIds.length, limit)
  for (let i = 0; i < end; i++) if (answers.has(returnedIds[i])) count++
  return count
}

export function scoreReturned(row, returnedIds) {
  const relevantIds = Array.isArray(row?.relevantIds) ? row.relevantIds : []
  const answerIds = Array.isArray(row?.answerIds) ? row.answerIds : []
  const ids = Array.isArray(returnedIds) ? returnedIds : []
  const positive = relevantIds.length > 0
  const absent = !positive
  const rankRelevant = rankOf(ids, relevantIds)
  const rankAnswer = rankOf(ids, answerIds)
  const answerHits = countAnswerHits(ids, answerIds)
  return {
    positive,
    absent,
    rankRelevant,
    rankAnswer,
    answerHits,
    rejected: absent && ids.length === 0,
    top1: positive && rankRelevant === 1,
    recall5: positive && rankRelevant !== null,
    mrr5: positive ? (rankRelevant ? 1 / rankRelevant : 0) : null,
    answerRecall5: positive && rankAnswer !== null,
    answerPrecision5: positive ? answerHits / TOP_K : null,
    returnedCount: ids.length,
  }
}

export function summarizeRows(rows, selectReturnedIds = row => row?.primary?.returnedIds ?? []) {
  const list = Array.isArray(rows) ? rows : []
  const positives = []
  const absents = []
  for (const row of list) {
    const score = scoreReturned(row, selectReturnedIds(row))
    const entry = { row, score }
    if (score.positive) positives.push(entry)
    else if (score.absent) absents.push(entry)
  }

  let top1 = 0, recall5 = 0, answerRecall5 = 0, answerHits = 0, mrrSum = 0
  for (const { score } of positives) {
    if (score.top1) top1++
    if (score.recall5) recall5++
    if (score.answerRecall5) answerRecall5++
    answerHits += score.answerHits
    mrrSum += score.mrr5
  }
  let rejected = 0
  const rejectedByKind = Object.fromEntries(ABSENT_KINDS.map(kind => [kind, 0]))
  const absentByKind = Object.fromEntries(ABSENT_KINDS.map(kind => [kind, 0]))
  for (const { row, score } of absents) {
    if (score.rejected) rejected++
    const kind = row.absentKind ?? 'unspecified'
    rejectedByKind[kind] = (rejectedByKind[kind] ?? 0) + (score.rejected ? 1 : 0)
    absentByKind[kind] = (absentByKind[kind] ?? 0) + 1
  }

  const rejectionByKind = {}
  for (const kind of new Set([...ABSENT_KINDS, ...Object.keys(absentByKind)])) {
    rejectionByKind[kind] = ratio(rejectedByKind[kind] ?? 0, absentByKind[kind] ?? 0)
  }

  return {
    queryCount: list.length,
    positiveCount: positives.length,
    absentCount: absents.length,
    counts: {
      queries: list.length,
      positives: positives.length,
      absent: absents.length,
      absentByKind,
    },
    top1: ratio(top1, positives.length),
    recall5: ratio(recall5, positives.length),
    mrr5: { value: positives.length ? mrrSum / positives.length : null, numerator: mrrSum, denominator: positives.length },
    answerRecall5: ratio(answerRecall5, positives.length),
    answerPrecision5: {
      value: positives.length ? answerHits / (TOP_K * positives.length) : null,
      numerator: answerHits,
      denominator: TOP_K * positives.length,
    },
    absentRejection: ratio(rejected, absents.length),
    rejectionByKind,
  }
}

export function aggregateRun(rows) {
  const list = Array.isArray(rows) ? rows : []
  const overall = summarizeRows(list)
  const byDirection = {}
  for (const direction of DIRECTIONS) {
    byDirection[direction] = summarizeRows(list.filter(row => row.direction === direction))
  }
  const byType = {}
  for (const memoryType of MEMORY_TYPES) {
    byType[memoryType] = summarizeRows(list.filter(row => row.memoryType === memoryType))
  }
  const byDirectionType = {}
  for (const direction of DIRECTIONS) {
    for (const memoryType of MEMORY_TYPES) {
      byDirectionType[`${direction}|${memoryType}`] = summarizeRows(
        list.filter(row => row.direction === direction && row.memoryType === memoryType),
      )
    }
  }
  const byAbsentKind = {}
  for (const kind of ABSENT_KINDS) byAbsentKind[kind] = { ...overall.rejectionByKind[kind] }
  return { overall, byDirection, byType, byDirectionType, byAbsentKind }
}

function binaryMetric(baseEntries, candidateEntries, predicate, queryIdAccessor = entry => entry.row.queryId) {
  let baseCount = 0, candidateCount = 0, gained = 0, lost = 0
  const gainedQueryIds = []
  const lostQueryIds = []
  for (let i = 0; i < baseEntries.length; i++) {
    const base = predicate(baseEntries[i].score)
    const candidate = predicate(candidateEntries[i].score)
    if (base) baseCount++
    if (candidate) candidateCount++
    if (!base && candidate) {
      gained++
      gainedQueryIds.push(queryIdAccessor(baseEntries[i]))
    }
    if (base && !candidate) {
      lost++
      lostQueryIds.push(queryIdAccessor(baseEntries[i]))
    }
  }
  const denominator = baseEntries.length
  const base = ratio(baseCount, denominator)
  const candidate = ratio(candidateCount, denominator)
  return {
    baseline: base,
    candidate,
    delta: denominator ? candidate.value - base.value : null,
    gained,
    lost,
    gainedQueryIds,
    lostQueryIds,
  }
}

function continuousMetric(baseScores, candidateScores, denominator, numeratorAccessor) {
  let baseSum = 0, candidateSum = 0, improved = 0, worsened = 0, unchanged = 0
  for (let i = 0; i < baseScores.length; i++) {
    const base = baseScores[i]
    const candidate = candidateScores[i]
    if (base === null || candidate === null) continue
    baseSum += base
    candidateSum += candidate
    if (candidate > base) improved++
    else if (candidate < base) worsened++
    else unchanged++
  }
  const base = { value: denominator ? baseSum / denominator : null, numerator: baseSum, denominator: numeratorAccessor?.denominator ?? denominator }
  const candidate = { value: denominator ? candidateSum / denominator : null, numerator: candidateSum, denominator: numeratorAccessor?.denominator ?? denominator }
  return {
    baseline: base,
    candidate,
    delta: denominator ? candidate.value - base.value : null,
    improved,
    worsened,
    unchanged,
  }
}

function pairedMetrics(baseEntries, candidateEntries) {
  const positiveBase = baseEntries.filter(entry => entry.score.positive)
  const positiveCandidate = candidateEntries.filter(entry => entry.score.positive)
  const absentBase = baseEntries.filter(entry => entry.score.absent)
  const absentCandidate = candidateEntries.filter(entry => entry.score.absent)
  return {
    positiveQueryCount: positiveBase.length,
    absentQueryCount: absentBase.length,
    top1: binaryMetric(positiveBase, positiveCandidate, score => score.top1),
    recall5: binaryMetric(positiveBase, positiveCandidate, score => score.recall5),
    mrr5: continuousMetric(
      positiveBase.map(entry => entry.score.mrr5),
      positiveCandidate.map(entry => entry.score.mrr5),
      positiveBase.length,
    ),
    answerRecall5: binaryMetric(positiveBase, positiveCandidate, score => score.answerRecall5),
    answerPrecision5: (() => {
      let baseHits = 0, candidateHits = 0, improved = 0, worsened = 0, unchanged = 0
      for (let i = 0; i < positiveBase.length; i++) {
        const base = positiveBase[i].score.answerPrecision5
        const candidate = positiveCandidate[i].score.answerPrecision5
        baseHits += positiveBase[i].score.answerHits
        candidateHits += positiveCandidate[i].score.answerHits
        if (candidate > base) improved++
        else if (candidate < base) worsened++
        else unchanged++
      }
      const denominator = TOP_K * positiveBase.length
      const baseline = ratio(baseHits, denominator)
      const candidate = ratio(candidateHits, denominator)
      return {
        baseline,
        candidate,
        delta: denominator ? candidate.value - baseline.value : null,
        improved,
        worsened,
        unchanged,
      }
    })(),
    absentRejection: binaryMetric(absentBase, absentCandidate, score => score.rejected),
  }
}

export function pairedComparison(baselineRows, candidateRows) {
  const baseline = Array.isArray(baselineRows) ? baselineRows : []
  const candidate = Array.isArray(candidateRows) ? candidateRows : []
  const baselineById = new Map(baseline.map(row => [row.queryId, row]))
  const candidateById = new Map(candidate.map(row => [row.queryId, row]))
  const commonIds = [...baselineById.keys()].filter(id => candidateById.has(id)).sort()
  const baselineOnlyQueryIds = [...baselineById.keys()].filter(id => !candidateById.has(id)).sort()
  const candidateOnlyQueryIds = [...candidateById.keys()].filter(id => !baselineById.has(id)).sort()

  const baseEntries = commonIds.map(queryId => {
    const row = baselineById.get(queryId)
    return { row, score: scoreReturned(row, row?.primary?.returnedIds ?? []) }
  })
  const candidateEntries = commonIds.map(queryId => {
    const row = candidateById.get(queryId)
    return { row, score: scoreReturned(row, row?.primary?.returnedIds ?? []) }
  })

  let baselineQueryEmbeddings = 0, candidateQueryEmbeddings = 0
  for (let i = 0; i < commonIds.length; i++) {
    baselineQueryEmbeddings += Number(baselineById.get(commonIds[i])?.primary?.queryEmbeddings ?? 0)
    candidateQueryEmbeddings += Number(candidateById.get(commonIds[i])?.primary?.queryEmbeddings ?? 0)
  }

  const byDirection = {}
  for (const direction of DIRECTIONS) {
    const base = baseEntries.filter(entry => entry.row.direction === direction)
    const cand = candidateEntries.filter(entry => entry.row.direction === direction)
    byDirection[direction] = pairedMetrics(base, cand)
  }
  const byType = {}
  for (const memoryType of MEMORY_TYPES) {
    const base = baseEntries.filter(entry => entry.row.memoryType === memoryType)
    const cand = candidateEntries.filter(entry => entry.row.memoryType === memoryType)
    byType[memoryType] = pairedMetrics(base, cand)
  }
  const byAbsentKind = {}
  for (const kind of ABSENT_KINDS) {
    const base = baseEntries.filter(entry => entry.score.absent && entry.row.absentKind === kind)
    const cand = candidateEntries.filter(entry => entry.score.absent && entry.row.absentKind === kind)
    byAbsentKind[kind] = {
      absentQueryCount: base.length,
      absentRejection: binaryMetric(base, cand, score => score.rejected),
    }
  }

  return {
    commonQueryCount: commonIds.length,
    positiveQueryCount: baseEntries.filter(entry => entry.score.positive).length,
    absentQueryCount: baseEntries.filter(entry => entry.score.absent).length,
    baselineOnlyQueryIds,
    candidateOnlyQueryIds,
    metrics: pairedMetrics(baseEntries, candidateEntries),
    byDirection,
    byType,
    byAbsentKind,
    queryEmbeddingCalls: {
      baseline: baselineQueryEmbeddings,
      candidate: candidateQueryEmbeddings,
      delta: candidateQueryEmbeddings - baselineQueryEmbeddings,
    },
  }
}

export function nearestRankPercentile(values, percentile) {
  if (!Array.isArray(values) || values.length === 0) return null
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const p = Math.min(100, Math.max(0, percentile))
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length))
  return sorted[Math.min(sorted.length, rank) - 1]
}

export function timingStats(values) {
  const finite = Array.isArray(values) ? values.filter(Number.isFinite) : []
  if (finite.length === 0) {
    return { count: 0, p50: null, p95: null, min: null, max: null, nearestRank: true }
  }
  return {
    count: finite.length,
    p50: nearestRankPercentile(finite, 50),
    p95: nearestRankPercentile(finite, 95),
    min: Math.min(...finite),
    max: Math.max(...finite),
    nearestRank: true,
  }
}

export function aggregateTimings(rows) {
  const list = Array.isArray(rows) ? rows : []
  const modes = ['primary', 'keyword', 'semantic']
  const result = {}
  for (const mode of modes) {
    const endToEnd = []
    const outside = []
    for (const row of list) {
      const timing = row?.[mode]?.timings
      if (!timing) continue
      if (Number.isFinite(timing.endToEndMs)) endToEnd.push(timing.endToEndMs)
      if (Number.isFinite(timing.outsideEmbeddingMs)) outside.push(timing.outsideEmbeddingMs)
    }
    result[mode] = {
      endToEndMs: timingStats(endToEnd),
      outsideEmbeddingMs: timingStats(outside),
    }
  }
  const floors = new Set()
  for (const row of list) {
    for (const floor of Object.keys(row?.strict ?? {})) floors.add(floor)
  }
  result.strict = {}
  for (const floor of [...floors].sort((a, b) => Number(a) - Number(b))) {
    const endToEnd = []
    const outside = []
    for (const row of list) {
      const timing = row?.strict?.[floor]?.timings
      if (!timing) continue
      if (Number.isFinite(timing.endToEndMs)) endToEnd.push(timing.endToEndMs)
      if (Number.isFinite(timing.outsideEmbeddingMs)) outside.push(timing.outsideEmbeddingMs)
    }
    result.strict[floor] = {
      endToEndMs: timingStats(endToEnd),
      outsideEmbeddingMs: timingStats(outside),
    }
  }
  const returnedTokens = []
  for (const row of list) {
    if (Number.isFinite(row?.primary?.estimatedReturnedTokens)) returnedTokens.push(row.primary.estimatedReturnedTokens)
  }
  result.estimatedReturnedTokens = {
    ...timingStats(returnedTokens),
    total: returnedTokens.reduce((sum, value) => sum + value, 0),
    source: 'memory_search.estimatedReturnedTokens',
  }
  return result
}

export function sumEmbeddingCalls(rows) {
  const list = Array.isArray(rows) ? rows : []
  const result = {
    primaryQueryEmbeddings: 0,
    keywordQueryEmbeddings: 0,
    semanticQueryEmbeddings: 0,
    strictQueryEmbeddings: 0,
  }
  for (const row of list) {
    result.primaryQueryEmbeddings += Number(row?.primary?.queryEmbeddings ?? 0)
    result.keywordQueryEmbeddings += Number(row?.keyword?.queryEmbeddings ?? 0)
    result.semanticQueryEmbeddings += Number(row?.semantic?.queryEmbeddings ?? 0)
    for (const floor of Object.keys(row?.strict ?? {})) {
      result.strictQueryEmbeddings += Number(row.strict[floor]?.queryEmbeddings ?? 0)
    }
  }
  result.totalQueryEmbeddings = result.primaryQueryEmbeddings + result.keywordQueryEmbeddings +
    result.semanticQueryEmbeddings + result.strictQueryEmbeddings
  return result
}

export function summarizeCorpus(corpus) {
  const projects = Array.isArray(corpus?.projects) ? corpus.projects : []
  const queries = Array.isArray(corpus?.queries) ? corpus.queries : []
  const answerIds = new Set(queries.flatMap(query => Array.isArray(query.answerIds) ? query.answerIds : []))
  const records = projects.flatMap(project => Array.isArray(project.records) ? project.records : [])
  const scenarioIds = new Set([
    ...records.map(record => record.scenarioId),
    ...queries.map(query => query.scenarioId),
  ].filter(Boolean))
  const directions = {}
  for (const direction of DIRECTIONS) {
    directions[direction] = {
      positives: 0,
      absent: 0,
      absentByKind: Object.fromEntries(ABSENT_KINDS.map(kind => [kind, 0])),
      memoryTypes: Object.fromEntries(MEMORY_TYPES.map(type => [type, 0])),
    }
  }
  for (const query of queries) {
    const direction = directions[query.direction]
    if (!direction) continue
    if (Array.isArray(query.relevantIds) && query.relevantIds.length > 0) {
      direction.positives++
      if (Object.hasOwn(direction.memoryTypes, query.memoryType)) direction.memoryTypes[query.memoryType]++
    } else {
      direction.absent++
      if (query.absentKind && Object.hasOwn(direction.absentByKind, query.absentKind)) {
        direction.absentByKind[query.absentKind]++
      }
    }
  }
  const memoryTypes = {}
  for (const record of records) {
    memoryTypes[record.memoryType] = (memoryTypes[record.memoryType] ?? 0) + 1
  }
  return {
    split: corpus?.split ?? null,
    corpusVersion: corpus?.corpusVersion ?? null,
    schemaVersion: corpus?.schemaVersion ?? null,
    projects: projects.length,
    scenarios: scenarioIds.size,
    records: records.length,
    queries: queries.length,
    distractors: records.filter(record => record.distractorFor !== null && record.distractorFor !== undefined).length,
    nearDuplicates: records.filter(record => record.nearDuplicateOf !== null && record.nearDuplicateOf !== undefined).length,
    supportRecords: records.filter(record => !answerIds.has(record.fixtureId) &&
      (record.distractorFor === null || record.distractorFor === undefined) &&
      (record.nearDuplicateOf === null || record.nearDuplicateOf === undefined)).length,
    memoryTypes,
    directions,
  }
}
