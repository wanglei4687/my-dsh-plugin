// MEM-QUERY-01 report schema validation, run compaction, decision gates and
// Markdown rendering. The JSON report is the canonical versioned artifact.
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  ABSENT_KINDS,
  DIRECTIONS,
  MEMORY_TYPES,
  aggregateRun,
  aggregateTimings,
  instructionOverhead,
  scoreReturned,
  sumEmbeddingCalls,
  summarizeRows,
} from './query-instruction-metrics.mjs'
import { getEmbeddingProfile } from '../embedding-profiles.js'
import {
  queryInstructionVariants,
  queryInstructionVariantIds,
  variantAppliesToQuery,
} from './query-instruction-variants.mjs'

export const REPORT_SCHEMA_VERSION = 'mem-query-01-report-v1'
export const REPORT_VERSION = 'mem-query-01-report-v1'
export const REPORT_DECISIONS = Object.freeze(['hold', 'candidate-for-separate-review'])

export const MEM_RECALL_01_REQUIREMENTS = Object.freeze([
  'Keep one active document-vector identity; query-time instruction changes must not re-embed or migrate stored documents.',
  'Include query-policy/instruction identity in in-flight deduplication, shadow evidence and any future cache key; never evaluate variants concurrently in one session without that identity.',
  'Allowlist recall purposes, map unknown or ambiguous purposes to broad recall, and expose no developer instructions or stored text in telemetry.',
  'Preserve the original query text for FTS, entities, audit boundaries and existing APIs; avoid automatic translation, LLM rewriting and embedding fan-out.',
  'Calibrate rejection thresholds separately by profile and purpose on development data; do not install a global 0.5 threshold from exploratory screening.',
  'Require a larger prospective held-out corpus (proposed minimum 30 positive and 15 absent queries per direction) and real-provider evidence before promotion or any default change.',
  'Keep exact fact/rules/evidence paths, writes, pins, scope, authorization, budgets and fallback behavior unchanged.',
  'Report paired per-direction and per-kind gains and losses; preserve Q0 when positive recall is traded for rejection or added calls or latency.',
])

function typeMatches(value, type) {
  if (type === 'null') return value === null
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'string') return typeof value === 'string'
  if (type === 'boolean') return typeof value === 'boolean'
  return true
}

export function validateAgainstSchema(schema, value, path = '$', errors = []) {
  if (schema === true || schema === undefined || schema === null) return errors
  if (schema === false) {
    errors.push(`${path}: no value is allowed`)
    return errors
  }
  if (typeof schema !== 'object' || Array.isArray(schema)) return errors

  if (Object.hasOwn(schema, 'const') && !isDeepStrictEqual(value, schema.const)) {
    errors.push(`${path}: must equal ${JSON.stringify(schema.const)}`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(candidate => isDeepStrictEqual(candidate, value))) {
    errors.push(`${path}: must be one of ${JSON.stringify(schema.enum)}`)
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    if (!types.some(type => typeMatches(value, type))) {
      errors.push(`${path}: expected type ${types.join('|')}`)
      return errors
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below minimum ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: above maximum ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`)
    if (schema.items !== undefined) {
      for (const [index, item] of value.entries()) validateAgainstSchema(schema.items, item, `${path}[${index}]`, errors)
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: required`)
      }
    }
    const properties = schema.properties ?? {}
    for (const [key, child] of Object.entries(value)) {
      if (Object.hasOwn(properties, key)) {
        validateAgainstSchema(properties[key], child, `${path}.${key}`, errors)
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: additional property is not allowed`)
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validateAgainstSchema(schema.additionalProperties, child, `${path}.${key}`, errors)
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) validateAgainstSchema(sub, value, path, errors)
  }
  if (Array.isArray(schema.anyOf)) {
    let valid = false
    for (const sub of schema.anyOf) {
      const local = []
      validateAgainstSchema(sub, value, path, local)
      if (local.length === 0) {
        valid = true
        break
      }
    }
    if (!valid) errors.push(`${path}: does not match any allowed schema`)
  }
  if (Array.isArray(schema.oneOf)) {
    let matches = 0
    for (const sub of schema.oneOf) {
      const local = []
      validateAgainstSchema(sub, value, path, local)
      if (local.length === 0) matches++
    }
    if (matches !== 1) errors.push(`${path}: must match exactly one allowed schema`)
  }
  return errors
}

export function reportSchema() {
  return JSON.parse(readFileSync(new URL('./query-instruction-report.schema.json', import.meta.url), 'utf8'))
}

export function validateReport(report, schema = reportSchema()) {
  const errors = validateAgainstSchema(schema, report, '$', [])
  return { valid: errors.length === 0, errors }
}

function compactScore(row, result) {
  if (!result) return null
  const score = scoreReturned(row, result.returnedIds)
  return {
    returnedIds: result.returnedIds,
    returnedCount: result.returnedCount ?? result.returnedIds.length,
    rankRelevant: score.rankRelevant,
    rankAnswer: score.rankAnswer,
    answerHits: score.answerHits,
    top1: score.top1,
    recall5: score.recall5,
    mrr5: score.mrr5,
    answerRecall5: score.answerRecall5,
    answerPrecision5: score.answerPrecision5,
    rejected: score.rejected,
    queryEmbeddings: result.queryEmbeddings,
  }
}

function compactPrimary(row, result) {
  return {
    ...compactScore(row, result),
    estimatedReturnedTokens: result.estimatedReturnedTokens,
    endToEndMs: result.timings?.endToEndMs ?? null,
    embeddingMs: result.timings?.embeddingMs ?? null,
    outsideEmbeddingMs: result.timings?.outsideEmbeddingMs ?? null,
  }
}

export function compactQueryRow(row) {
  return {
    queryId: row.queryId,
    scenarioId: row.scenarioId,
    direction: row.direction,
    queryLanguage: row.queryLanguage,
    documentLanguage: row.documentLanguage,
    memoryType: row.memoryType,
    queryStyle: row.queryStyle,
    explicitPurpose: row.explicitPurpose,
    absentKind: row.absentKind,
    relevantIds: row.relevantIds,
    answerIds: row.answerIds,
    ...compactPrimary(row, row.primary),
  }
}

export function buildRunReport({ result, variant, split, pairedVsQ0 = null }) {
  const valid = result?.valid === true
  const rows = valid ? result.rows : []
  const strictFloors = [...new Set(rows.flatMap(row => Object.keys(row.strict ?? {})))]
    .sort((left, right) => Number(left) - Number(right))
  const diagnostics = valid ? {
    keyword: summarizeRows(rows, row => row.keyword?.returnedIds ?? []),
    semantic: summarizeRows(rows, row => row.semantic?.returnedIds ?? []),
    strict: Object.fromEntries(strictFloors.map(floor => [
      floor,
      summarizeRows(rows, row => row.strict?.[floor]?.returnedIds ?? []),
    ])),
  } : null
  const calls = valid ? {
    documentEmbeddingCalls: result.documentEmbeddingCalls,
    ...sumEmbeddingCalls(rows),
  } : null
  if (calls) {
    calls.totalEmbeddingCalls = (calls.documentEmbeddingCalls ?? 0) +
      (calls.primaryQueryEmbeddings ?? 0) +
      (calls.keywordQueryEmbeddings ?? 0) +
      (calls.semanticQueryEmbeddings ?? 0) +
      (calls.strictQueryEmbeddings ?? 0)
  }
  return {
    runId: `${result?.backend ?? 'unknown'}:${result?.profileId ?? 'unknown'}:${variant.id}:${split}`,
    backend: result?.backend ?? null,
    evidenceClass: result?.evidenceClass ?? null,
    split,
    profileId: result?.profileId ?? null,
    variantId: variant.id,
    valid,
    invalidations: result?.invalidations ?? [],
    profile: {
      profileId: result?.profileId ?? null,
      nominalModel: queryProfileCatalogModel(result?.profileId),
      backendModel: result?.model ?? null,
      modelDigest: result?.modelDigest ?? null,
      digestKind: result?.digestKind ?? null,
      rawDimensions: result?.rawDimensions ?? null,
      outputDimensions: result?.outputDimensions ?? null,
      normalize: result?.normalize ?? null,
      documentPrefix: result?.documentPrefix ?? null,
      queryPrefix: result?.queryPrefix ?? null,
      catalogQueryPrefix: queryProfileCatalogQueryPrefix(result?.profileId),
      queryPrefixSource: 'variant-override',
      documentVectorRevision: result?.documentVectorRevision ?? null,
    },
    instructionOverhead: instructionOverhead(variant.prefix),
    metrics: valid ? aggregateRun(rows) : null,
    diagnostics,
    pairedVsQ0,
    calls,
    timings: valid ? aggregateTimings(rows) : null,
    queries: valid ? rows.map(compactQueryRow) : [],
    evaluatedQueryIds: result?.evaluatedQueryIds ?? [],
  }
}

function queryProfileCatalogModel(profileId) {
  try {
    return getEmbeddingProfile(profileId).model
  } catch {
    return null
  }
}

function queryProfileCatalogQueryPrefix(profileId) {
  try {
    return getEmbeddingProfile(profileId).queryPrefix ?? ''
  } catch {
    return null
  }
}

function ratioText(metric) {
  if (!metric || metric.value === null || metric.value === undefined) return '—'
  return `${metric.numerator}/${metric.denominator} (${(metric.value * 100).toFixed(1)}%)`
}

function decimalText(metric) {
  if (!metric || metric.value === null || metric.value === undefined) return '—'
  return metric.value.toFixed(4)
}

function deltaPoints(metric) {
  if (!metric || metric.delta === null || metric.delta === undefined) return '—'
  const points = metric.delta * 100
  const sign = points > 0 ? '+' : ''
  return `${sign}${points.toFixed(1)} pp`
}

function deltaDecimal(metric) {
  if (!metric || metric.delta === null || metric.delta === undefined) return '—'
  const sign = metric.delta > 0 ? '+' : ''
  return `${sign}${metric.delta.toFixed(4)}`
}

function gainedLost(metric) {
  if (!metric || metric.gained === undefined || metric.lost === undefined) return '—'
  return `+${metric.gained} / -${metric.lost}`
}

function escapeCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')
}

function table(headers, rows) {
  const lines = [
    '| ' + headers.join(' | ') + ' |',
    '| ' + headers.map(() => '---').join(' | ') + ' |',
  ]
  for (const row of rows) lines.push('| ' + row.map(escapeCell).join(' | ') + ' |')
  return lines.join('\n')
}

function formatOverhead(overhead) {
  return overhead ? `${overhead.utf16Length} / ${overhead.codePointLength} / ${overhead.estimatedTokens}` : '—'
}

function runSortKey(run) {
  return [
    run.split === 'development' ? '0' : '1',
    run.profileId ?? '',
    String(queryInstructionVariantIds.indexOf(run.variantId)).padStart(2, '0'),
  ].join('|')
}

function metricRow(run) {
  const m = run.metrics
  return [
    run.profileId,
    run.variantId,
    m ? `${m.overall.counts.positives}/${m.overall.counts.absent}` : 'invalid',
    ratioText(m?.overall.top1),
    ratioText(m?.overall.recall5),
    decimalText(m?.overall.mrr5),
    ratioText(m?.overall.answerRecall5),
    ratioText(m?.overall.answerPrecision5),
    ratioText(m?.overall.absentRejection),
    run.calls ? String(run.calls.primaryQueryEmbeddings) : '—',
    run.calls ? String(run.calls.documentEmbeddingCalls) : '—',
    run.timings?.primary?.endToEndMs?.p50 != null ? run.timings.primary.endToEndMs.p50.toFixed(2) : '—',
    run.timings?.primary?.endToEndMs?.p95 != null ? run.timings.primary.endToEndMs.p95.toFixed(2) : '—',
  ]
}

function pairedRow(run) {
  const paired = run.pairedVsQ0
  if (!paired) return null
  const m = paired.metrics
  return [
    run.profileId,
    run.variantId,
    String(paired.commonQueryCount),
    deltaPoints(m.top1),
    gainedLost(m.top1),
    deltaPoints(m.recall5),
    gainedLost(m.recall5),
    deltaPoints(m.answerRecall5),
    gainedLost(m.answerRecall5),
    deltaPoints(m.absentRejection),
    gainedLost(m.absentRejection),
    deltaDecimal(m.mrr5),
    deltaDecimal(m.answerPrecision5),
    paired.queryEmbeddingCalls.delta >= 0 ? `+${paired.queryEmbeddingCalls.delta}` : String(paired.queryEmbeddingCalls.delta),
  ]
}

export function renderMarkdown(report) {
  const lines = []
  lines.push('# MEM-QUERY-01 query-instruction recall evaluation')
  lines.push('')
  lines.push(`- Generated: ${report.generatedAt}`)
  lines.push(`- Backend: \`${report.backend}\``)
  lines.push(`- Evidence class: ${report.evidenceClass}`)
  lines.push(`- Decision: **${report.decision}** (candidate-for-separate-review is not a production promotion)`)
  lines.push(`- Git revision: ${report.gitRevision.commit ?? 'unavailable'}${report.gitRevision.workingTreeDirty ? ' (working tree dirty)' : ''}`)
  lines.push(`- Report schema: \`${report.schemaVersion}\`; suite: \`${report.suite}\`; report version: \`${report.reportVersion}\``)
  lines.push('')
  lines.push('> This is an evaluation artifact. Deterministic vectors exercise only the synthetic regression path and do not measure semantic quality. A decision of `hold` preserves Q0 and all current production defaults.')
  lines.push('')

  lines.push('## Validity')
  lines.push('')
  lines.push(`- Overall validity: **${report.validity.overall}**`)
  for (const [name, check] of Object.entries(report.validity)) {
    if (name === 'overall') continue
    if (!check || typeof check !== 'object') continue
    const status = check.ok === true ? 'ok' : check.ok === false ? 'FAILED' : String(check.status ?? 'not-applicable')
    lines.push(`- ${name}: ${status}`)
  }
  lines.push('')

  lines.push('## Decision')
  lines.push('')
  lines.push(`**${report.decision}**`)
  lines.push('')
  for (const reason of report.reasons) lines.push(`- ${reason}`)
  lines.push('')

  lines.push('## Frozen corpus counts')
  lines.push('')
  const corpusRows = []
  for (const split of ['development', 'heldout']) {
    const counts = report.corpus[split]
    if (!counts) continue
    for (const direction of DIRECTIONS) {
      const entry = counts.directions[direction]
      corpusRows.push([
        split,
        direction,
        entry.positives,
        entry.absent,
        ABSENT_KINDS.map(kind => entry.absentByKind[kind]).join(' / '),
        MEMORY_TYPES.map(type => `${type}:${entry.memoryTypes[type]}`).join(' '),
      ])
    }
  }
  lines.push(table(['Split', 'Direction', 'Positive', 'Absent', 'Absent kinds (missing / topical / unrelated)', 'Positive types'], corpusRows))
  lines.push('')
  lines.push(`Records/scenarios/queries — development: ${report.corpus.development.records} records, ${report.corpus.development.scenarios} scenarios, ${report.corpus.development.queries} queries; held-out: ${report.corpus.heldout.records} records, ${report.corpus.heldout.scenarios} scenarios, ${report.corpus.heldout.queries} queries.`)
  lines.push('')

  lines.push('## Query-instruction variants')
  lines.push('')
  lines.push(table(
    ['ID', 'Role', 'Status', 'Requires purpose', 'UTF-16 / code points / rough tokens', 'Prefix SHA-256', 'Prefix'],
    report.variants.map(variant => [
      variant.id,
      variant.role,
      variant.status,
      variant.requiresPurpose ?? '—',
      formatOverhead(variant.instructionOverhead),
      variant.prefixSha256.slice(0, 16) + '…',
      JSON.stringify(variant.prefix),
    ]),
  ))
  lines.push('')
  lines.push('Rough token overhead is `ceil(UTF-16 code units / 4)` and is not a tokenizer measurement. Code-point length is exact.')
  lines.push('')

  lines.push('## Profiles')
  lines.push('')
  lines.push(table(
    ['Profile', 'Nominal model', 'Backend model', 'Digest', 'Digest kind', 'Raw / output dims', 'Normalize', 'Document prefix', 'Document vector revision'],
    report.profiles.map(profile => [
      profile.profileId,
      profile.nominalModel,
      profile.backendModel,
      profile.modelDigest ?? '—',
      profile.digestKind,
      `${profile.rawDimensions} / ${profile.outputDimensions}`,
      String(profile.normalize),
      JSON.stringify(profile.documentPrefix),
      profile.documentVectorRevision ?? '—',
    ]),
  ))
  lines.push('')
  lines.push('Variant prefixes replace the catalog query prefix; document prefixes, normalization, truncation and stored document identity are unchanged from each catalog profile (the deterministic backend substitutes synthetic vectors at the same raw dimension).')
  lines.push('')

  lines.push('## Overall results')
  lines.push('')
  const orderedRuns = [...report.runs].sort((a, b) => runSortKey(a).localeCompare(runSortKey(b)))
  for (const split of ['development', 'heldout']) {
    const runs = orderedRuns.filter(run => run.split === split)
    if (!runs.length) continue
    lines.push(`### ${split}`)
    lines.push('')
    lines.push(table(
      ['Profile', 'Variant', 'Pos/abs', 'Top-1', 'Recall@5', 'MRR@5', 'Answer recall@5', 'Answer precision@5', 'Absent rejection', 'Primary query embeddings', 'Document embeddings', 'Search P50 ms', 'Search P95 ms'],
      runs.map(metricRow),
    ))
    lines.push('')
  }
  lines.push('Ratios show numerator/denominator. MRR@5 is the mean reciprocal rank of the first relevant record in the first five. Answer precision@5 uses five slots per positive query. Search percentiles are nearest-rank end-to-end `memory_search` durations; the replay backend measures vector replay, not provider inference.')
  lines.push('')

  lines.push('## Paired changes vs Q0')
  lines.push('')
  for (const split of ['development', 'heldout']) {
    const runs = orderedRuns.filter(run => run.split === split && run.pairedVsQ0)
    if (!runs.length) continue
    lines.push(`### ${split}`)
    lines.push('')
    lines.push(table(
      ['Profile', 'Variant', 'Common queries', 'Top-1 Δ', 'Top-1 gained/lost', 'Recall@5 Δ', 'Recall@5 gained/lost', 'Answer recall@5 Δ', 'Answer recall gained/lost', 'Absent rejection Δ', 'Absent rejection gained/lost', 'MRR@5 Δ', 'Answer precision@5 Δ', 'Query embedding calls Δ'],
      runs.map(pairedRow).filter(Boolean),
    ))
    lines.push('')
  }
  lines.push('Positive deltas are percentage points unless labeled otherwise. Q5-decision-v1 comparisons use only its explicit-purpose common query subset; baseline-only queries are retained in the JSON paired object.')
  lines.push('')

  lines.push('## Diagnostic channels')
  lines.push('')
  lines.push(table(
    ['Split', 'Profile', 'Variant', 'Keyword Top-1', 'Keyword Recall@5', 'Keyword answer recall@5', 'Keyword absent rejection', 'Semantic Top-1', 'Semantic Recall@5', 'Semantic answer recall@5', 'Semantic absent rejection'],
    orderedRuns.filter(run => run.diagnostics).map(run => {
      const keyword = run.diagnostics.keyword
      const semantic = run.diagnostics.semantic
      return [
        run.split,
        run.profileId,
        run.variantId,
        ratioText(keyword.top1),
        ratioText(keyword.recall5),
        ratioText(keyword.answerRecall5),
        ratioText(keyword.absentRejection),
        ratioText(semantic.top1),
        ratioText(semantic.recall5),
        ratioText(semantic.answerRecall5),
        ratioText(semantic.absentRejection),
      ]
    }),
  ))
  lines.push('')
  lines.push('Keyword and semantic searches are attribution diagnostics, not the primary acceptance metric; per-query primary ranks and paired results are shown above, and per-query diagnostic ranks are preserved in the evaluation backend output rather than duplicated in this report.')
  lines.push('')
  const strictRows = orderedRuns
    .filter(run => run.split === 'development' && run.diagnostics)
    .map(run => [
      run.profileId,
      run.variantId,
      ...['0.3', '0.4', '0.5', '0.6'].map(floor => ratioText(run.diagnostics.strict?.[floor]?.top1)),
    ])
  if (strictRows.length) {
    lines.push('### Strict-hybrid development calibration (Top-1; full summaries in JSON)')
    lines.push('')
    lines.push(table(['Profile', 'Variant', 'Strict 0.3 Top-1', 'Strict 0.4 Top-1', 'Strict 0.5 Top-1', 'Strict 0.6 Top-1'], strictRows))
    lines.push('')
    lines.push('Strict-hybrid floors are development-only calibration diagnostics; they are not acceptance thresholds.')
    lines.push('')
  }

  lines.push('## Held-out direction and type subgroups')
  lines.push('')
  const heldoutRuns = orderedRuns.filter(run => run.split === 'heldout' && run.metrics)
  for (const profileId of [...new Set(heldoutRuns.map(run => run.profileId))]) {
    const runs = heldoutRuns.filter(run => run.profileId === profileId)
    lines.push(`### ${profileId} — directions`)
    lines.push('')
    const directionRows = []
    for (const run of runs) {
      for (const direction of DIRECTIONS) {
        const group = run.metrics.byDirection[direction]
        directionRows.push([
          run.variantId,
          direction,
          `${group.counts.positives}/${group.counts.absent}`,
          ratioText(group.top1),
          ratioText(group.recall5),
          decimalText(group.mrr5),
          ratioText(group.answerRecall5),
          ratioText(group.answerPrecision5),
          ratioText(group.absentRejection),
        ])
      }
    }
    lines.push(table(['Variant', 'Direction', 'Pos/abs', 'Top-1', 'Recall@5', 'MRR@5', 'Answer recall@5', 'Answer precision@5', 'Absent rejection'], directionRows))
    lines.push('')
    lines.push(`### ${profileId} — memory types`)
    lines.push('')
    const typeRows = []
    for (const run of runs) {
      for (const memoryType of MEMORY_TYPES) {
        const group = run.metrics.byType[memoryType]
        typeRows.push([
          run.variantId,
          memoryType,
          `${group.counts.positives}/${group.counts.absent}`,
          ratioText(group.top1),
          ratioText(group.recall5),
          decimalText(group.mrr5),
          ratioText(group.answerRecall5),
          ratioText(group.answerPrecision5),
        ])
      }
    }
    lines.push(table(['Variant', 'Type', 'Pos/abs', 'Top-1', 'Recall@5', 'MRR@5', 'Answer recall@5', 'Answer precision@5'], typeRows))
    lines.push('')
    lines.push(`### ${profileId} — absent rejection by kind`)
    lines.push('')
    const absentRows = []
    for (const run of runs) {
      for (const kind of ABSENT_KINDS) {
        const group = run.metrics.byAbsentKind[kind]
        absentRows.push([run.variantId, kind, ratioText(group)])
      }
    }
    lines.push(table(['Variant', 'Absent kind', 'Empty-result rejection'], absentRows))
    lines.push('')
  }

  lines.push('## Provider preparation and calls')
  lines.push('')
  const prep = report.providerPreparation
  if (prep?.backend === 'ollama-replay') {
    lines.push(`- Replay vector cache: ${prep.cachedVectors} cached vectors from ${prep.uniqueInputs} unique inputs (${prep.inputsRequested} requested across profiles); ${prep.batches?.length ?? 0} batches.`)
    lines.push('- Batch timings are recorded separately from replay latency and are not provider inference measurements.')
    if (prep.batches?.length) {
      const totalMs = prep.batches.reduce((sum, batch) => sum + batch.ms, 0)
      lines.push(`- Batch wall time total: ${totalMs.toFixed(1)} ms across ${prep.batches.reduce((sum, batch) => sum + batch.inputs, 0)} provider inputs.`)
    }
  } else if (prep?.backend === 'ollama-live') {
    lines.push(`- Direct sequential provider calls after warm-up: ${(prep.warmUp ?? []).map(item => `${item.profileId} ${item.ms.toFixed(1)} ms`).join(', ') || 'none'}.`)
    lines.push('- Live latencies are separate from replay results and from batch preparation timings.')
  } else {
    lines.push('- Deterministic backend: no network I/O, only `http://deterministic.local/v1/embeddings` was intercepted.')
  }
  lines.push(`- Legacy Chinese-directed 24-case diagnostic: ${report.legacyDiagnostic.status}; merged into denominators: ${report.legacyDiagnostic.mergedIntoScores}.`)
  lines.push('')

  lines.push('## Unresolved trade-offs')
  lines.push('')
  for (const tradeoff of report.unresolvedTradeoffs) lines.push(`- ${tradeoff}`)
  lines.push('')

  lines.push('## MEM-RECALL-01 requirements')
  lines.push('')
  for (const requirement of report.memRecall01Requirements) lines.push(`- ${requirement}`)
  lines.push('')

  lines.push('## Method notes')
  lines.push('')
  lines.push('- Primary retrieval: ordinary `hybrid`, `scope: "project"`, default `minScore: 0.3`, `limit: 5`.')
  lines.push('- Keyword and semantic searches are attribution diagnostics; strict-hybrid floors (0.3, 0.4, 0.5, 0.6) run only on the development split as calibration diagnostics.')
  lines.push('- A fallback, truncated result, unexpected scope, missing fixture, provider error or digest change invalidates that run instead of counting as a miss.')
  lines.push('- Answer-bearing records (`answerIds`) are distinguished from other relevant records (`relevantIds`); irrelevant-query rejection is an empty result for an absent query.')
  lines.push('- Every run used a fresh host and temporary SQLite database. Variants were evaluated sequentially in separate hosts/sessions.')
  lines.push('')
  return lines.join('\n') + '\n'
}

function maxRegression(paired, metricNames, margin = 0) {
  const failures = []
  for (const metricName of metricNames) {
    const metric = paired?.[metricName]
    if (!metric || metric.delta === null || metric.delta === undefined) continue
    if (metric.delta < -margin - 1e-12) {
      failures.push(`${metricName} ${deltaPoints(metric)}`)
    }
  }
  return failures
}

// Promotion is deliberately conservative: the deterministic backend can never
// promote, held-out sample minimums are frozen in the manifest, and Q5 is a
// bounded intent variant rather than a broad-recall candidate.
export function decidePromotion({ backend, runs, heldoutCounts, gates, variants = queryInstructionVariants }) {
  const reasons = []
  const decisionHold = () => ({ decision: 'hold', reasons })
  const synthetic = backend === 'deterministic' || /synthetic/i.test(backend ?? '')
  if (synthetic) {
    reasons.push('Deterministic backend is synthetic-regression-only: semantic quality is unmeasured and no recall-improvement claim is supported.')
  }
  const minimum = gates?.proposedMinimumHeldout ?? { positivesPerDirection: 30, absentPerDirection: 15 }
  let belowMinimum = false
  for (const direction of DIRECTIONS) {
    const counts = heldoutCounts?.directions?.[direction]
    const positives = counts?.positives ?? 0
    const absent = counts?.absent ?? 0
    if (positives < minimum.positivesPerDirection || absent < minimum.absentPerDirection) {
      belowMinimum = true
      reasons.push(`Held-out ${direction} has ${positives} positive and ${absent} absent queries; the proposed minimum is ${minimum.positivesPerDirection}/${minimum.absentPerDirection}, so prospective validation is incomplete.`)
    }
  }
  if (synthetic) return decisionHold()
  if (belowMinimum && gates?.holdWhenHeldoutBelowProposedMinimum !== false) {
    reasons.push('Decision held because the held-out sample is below the frozen proposed minimum; do not treat small or reused samples as evidence of improvement.')
    return decisionHold()
  }
  if (!Array.isArray(runs) || runs.length === 0) {
    reasons.push('No valid runs were available for promotion review.')
    return decisionHold()
  }
  const candidateIds = Array.isArray(gates?.candidateVariantIds)
    ? gates.candidateVariantIds
    : ['Q1', 'Q2', 'Q3', 'Q4']
  const margin = Number.isFinite(gates?.nonInferiorityMargin) ? gates.nonInferiorityMargin : 0
  const heldoutValid = runs.filter(run => run.split === 'heldout' && run.valid)
  const profiles = [...new Set(heldoutValid.map(run => run.profileId))].sort()
  let passed = 0
  for (const profileId of profiles) {
    const baseline = heldoutValid.find(run => run.profileId === profileId && run.variantId === 'Q0')
    if (!baseline) {
      reasons.push(`Profile ${profileId} has no valid held-out Q0 baseline.`)
      continue
    }
    for (const candidateId of candidateIds) {
      if (!Object.hasOwn(variants, candidateId)) {
        reasons.push(`Frozen candidate ${candidateId} is not in the variant registry.`)
        continue
      }
      const candidateRun = heldoutValid.find(run => run.profileId === profileId && run.variantId === candidateId)
      if (!candidateRun) continue
      const paired = candidateRun.pairedVsQ0
      if (!paired) {
        reasons.push(`${candidateId} on ${profileId} has no paired comparison against Q0.`)
        continue
      }
      const failures = []
      if (gates?.requireNoDirectionRegression !== false) {
        for (const direction of DIRECTIONS) {
          const group = paired.byDirection?.[direction]
          const local = maxRegression(group, ['top1', 'recall5'], margin)
          if (local.length) failures.push(`${direction}: ${local.join(', ')}`)
        }
      }
      if (gates?.requireNoProtectedTypeRegression !== false) {
        for (const memoryType of MEMORY_TYPES) {
          const group = paired.byType?.[memoryType]
          if (!group || group.positiveQueryCount === 0) continue
          const local = maxRegression(group, ['top1', 'recall5'], margin)
          if (local.length) failures.push(`type ${memoryType}: ${local.join(', ')}`)
        }
      }
      const rejection = paired.metrics?.absentRejection
      if (gates?.requireAbsentRejectionImprovement !== false) {
        if (!rejection || rejection.baseline.value === null) {
          failures.push('absent rejection has no paired absent denominator')
        } else if (rejection.candidate.value < rejection.baseline.value - 1e-12) {
          failures.push(`absent rejection decreased from ${rejection.baseline.numerator}/${rejection.baseline.denominator} to ${rejection.candidate.numerator}/${rejection.candidate.denominator}`)
        } else if (rejection.candidate.value === rejection.baseline.value && rejection.baseline.value < 1) {
          failures.push('absent rejection did not improve')
        }
      }
      for (const queryId of gates?.requireGatewayTop1QueryIds ?? []) {
        const row = candidateRun.queries.find(query => query.queryId === queryId)
        if (!row) failures.push(`required gateway query not evaluated: ${queryId}`)
        else if (row.rankRelevant !== 1) failures.push(`required gateway query not Top-1: ${queryId} (rank ${row.rankRelevant ?? 'miss'})`)
      }
      if (failures.length) {
        reasons.push(`${candidateId} on ${profileId} does not meet the frozen gate: ${failures.slice(0, 6).join('; ')}${failures.length > 6 ? ` (+${failures.length - 6} more)` : ''}`)
      } else {
        passed++
        reasons.push(`${candidateId} on ${profileId} met the frozen per-direction/type/absent-rejection/gateway checks; this is a candidate for separate review, not a promotion or default change.`)
      }
    }
  }
  if (passed > 0) {
    return {
      decision: 'candidate-for-separate-review',
      reasons: [
        ...reasons,
        'Candidate status still requires independent review, a larger prospective held-out set and an explicit default-change decision; Q0 remains production.',
      ],
    }
  }
  if (!reasons.some(reason => reason.startsWith('Candidate') || reason.startsWith('Profile'))) {
    reasons.push('No candidate variant met the frozen promotion gate.')
  }
  return decisionHold()
}

export function variantReports() {
  return queryInstructionVariantIds.map(id => {
    const variant = queryInstructionVariants[id]
    return {
      ...variant,
      instructionOverhead: instructionOverhead(variant.prefix),
    }
  })
}

export function applicableQueryIds(variant, queries) {
  return queries.filter(query => variantAppliesToQuery(variant, query)).map(query => query.queryId)
}
