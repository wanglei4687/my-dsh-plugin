import { createHash } from 'node:crypto'

export const RETRIEVAL_SCHEMA = 'dsh-retrieval/v1'

const POLICY_VERSION = 'ip-05/v1'
const MAX_SOURCES = 64
const MAX_CONCURRENCY = 16
const MAX_HITS_PER_SOURCE = 256
const MAX_RELATIONSHIPS = 32
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const RRF_K = 60

function abortError() {
  return Object.assign(new Error('Retrieval cancelled'), { name: 'AbortError' })
}

function isCancellation(error, signal) {
  return signal?.aborted === true || error?.name === 'AbortError' || error?.code === 'ABORT_ERR'
}

async function runWithSignal(task, signal) {
  if (signal?.aborted) throw abortError()
  if (!signal?.addEventListener) return task()

  let onAbort
  const cancellation = new Promise((resolve, reject) => {
    onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  let pending
  try {
    pending = Promise.resolve(task())
  } catch (error) {
    signal.removeEventListener('abort', onAbort)
    throw error
  }
  try {
    return await Promise.race([pending, cancellation])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function decisionReason(decision) {
  if (typeof decision === 'string') return decision
  return decision?.reason ?? decision?.detail ?? decision?.code ?? decision?.decision
}

function allowed(decision) {
  return decision === true || decision === 'allow' || decision?.ok === true ||
    decision?.allowed === true || decision?.authorized === true || decision?.decision === 'allow'
}

function authorizationStatus(decision, phase) {
  const reason = decisionReason(decision)
  if (reason === 'cancelled' || reason === 'canceled' || reason === 'disposed') return 'cancelled'
  if (reason === 'stale' || phase === 'disclose') return 'stale'
  return 'denied'
}

function sourceStatus(source, status, reason, hits = 0, details = {}) {
  const id = typeof source?.id === 'string' ? source.id : 'unknown'
  const type = typeof source?.type === 'string' ? source.type : 'unknown'
  return {
    id,
    sourceId: id,
    type,
    sourceType: type,
    status,
    hits,
    resultCount: hits,
    ...(typeof source?.layer === 'string' ? { layer: source.layer } : {}),
    ...(reason ? { reason } : {}),
    ...details,
  }
}

function boundedInteger(value, fallback, maximum) {
  if (value == null) return fallback
  if (!Number.isFinite(value)) return fallback
  return Math.min(maximum, Math.max(0, Math.floor(value)))
}

function semanticOptions(value) {
  if (value === true) return { enabled: true }
  if (value && typeof value === 'object') return { enabled: value.enabled === true }
  return { enabled: false }
}

function privateScope(scope) {
  if (typeof scope === 'string') return scope.toLowerCase() === 'private'
  return scope?.private === true || scope?.accessScope === 'private' || scope?.scope === 'private' ||
    scope?.visibility === 'private' || scope?.sensitivity === 'private'
}

function localOnlyScope(scope) {
  if (typeof scope === 'string') return privateScope(scope) || scope.toLowerCase() === 'local-only'
  return privateScope(scope) || scope?.localOnly === true || scope?.locality === 'local-only' ||
    scope?.accessScope === 'local-only' || scope?.scope === 'local-only'
}

const LOCALITY_VALUES = new Set(['local', 'remote', 'unknown'])
const localityValue = value => LOCALITY_VALUES.has(value) ? value : 'unknown'

function sourceLocalities(source) {
  return {
    storage: localityValue(source?.localities?.storage ?? source?.locality),
    retrieval: localityValue(source?.localities?.retrieval ?? source?.locality),
    embedding: localityValue(source?.localities?.embedding),
    modelInference: localityValue(source?.localities?.modelInference),
  }
}

function scopeIdentity(scope) {
  return JSON.stringify([
    'ownerKey', 'owner', 'ownerId', 'projectKey', 'sessionId', 'taskId',
    'localOnly', 'private', 'accessScope', 'visibility', 'sensitivity', 'locality',
  ].map(key => scope?.[key] ?? null))
}

function staleScopeError() {
  return Object.assign(new Error('Source scope changed during retrieval'), { code: 'SOURCE_SCOPE_STALE' })
}

async function refreshSourceScope(resolveScope, context, initial) {
  const fresh = await resolveScope(context.trustedScope)
  if (scopeIdentity(fresh) !== scopeIdentity(initial)) throw staleScopeError()
  return fresh
}

function boundedPreview(value, maximum = 8000) {
  let text
  if (typeof value === 'string') text = value
  else {
    try { text = JSON.stringify(value) } catch { text = null }
  }
  if (text == null) return { text: '', truncated: false }
  if (text.length <= maximum) return { text, truncated: false }
  let end = maximum - 1
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
  return { text: text.slice(0, end) + '…', truncated: true }
}

function tokens(value) {
  return String(value ?? '').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
}

function finiteNumber(...values) {
  return values.find(value => typeof value === 'number' && Number.isFinite(value))
}

function unitNumber(...values) {
  const value = finiteNumber(...values)
  return value == null ? 0 : Math.min(1, Math.max(0, value))
}

function timestamp(value) {
  if (value == null) return null
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  if (typeof value === 'object') return timestamp(value.updatedAt ?? value.timestamp ?? value.createdAt)
  return null
}

function recencyScore(hit, currentTime) {
  const explicit = finiteNumber(hit.recency, hit.recencyScore)
  if (explicit != null) return unitNumber(explicit)
  const freshness = hit.freshness
  if (typeof freshness === 'number' && freshness >= 0 && freshness <= 1) return freshness
  const time = timestamp(hit.updatedAt ?? hit.timestamp ?? hit.createdAt ?? freshness)
  if (time == null) return 0
  const age = Math.max(0, currentTime - time)
  return Math.exp(-age / (30 * 24 * 60 * 60 * 1000))
}

function hitText(hit) {
  return typeof hit.excerpt === 'string' ? hit.excerpt :
    typeof hit.content === 'string' ? hit.content :
      typeof hit.text === 'string' ? hit.text : ''
}

function recoveryReference(hit) {
  return hit.recoveryReference ?? hit.recoveryRef ?? hit.id ?? hit.recordId ?? null
}

function exactIdentity(hit) {
  const recovery = recoveryReference(hit)
  return hit.id ?? hit.recordId ?? hit.exactId ??
    (typeof recovery === 'string' ? recovery : recovery?.id ?? recovery?.recordId)
}

function sameValue(actual, expected) {
  if (Array.isArray(expected)) {
    if (Array.isArray(actual)) return expected.some(value => actual.some(item => sameValue(item, value)))
    return expected.some(value => sameValue(actual, value))
  }
  if (Array.isArray(actual)) return actual.some(value => sameValue(value, expected))
  if (expected && typeof expected === 'object') {
    const operators = ['$eq', '$ne', '$in', '$contains', '$gt', '$gte', '$lt', '$lte']
    if (operators.some(operator => Object.hasOwn(expected, operator))) {
      if (Object.hasOwn(expected, '$eq') && !sameValue(actual, expected.$eq)) return false
      if (Object.hasOwn(expected, '$ne') && sameValue(actual, expected.$ne)) return false
      if (Object.hasOwn(expected, '$in') && !sameValue(actual, expected.$in)) return false
      if (Object.hasOwn(expected, '$contains')) {
        const contained = Array.isArray(actual) ? actual.some(value => sameValue(value, expected.$contains)) :
          typeof actual === 'string' ? actual.includes(String(expected.$contains)) : false
        if (!contained) return false
      }
      if (Object.hasOwn(expected, '$gt') && !(actual > expected.$gt)) return false
      if (Object.hasOwn(expected, '$gte') && !(actual >= expected.$gte)) return false
      if (Object.hasOwn(expected, '$lt') && !(actual < expected.$lt)) return false
      if (Object.hasOwn(expected, '$lte') && !(actual <= expected.$lte)) return false
      return true
    }
    return actual && typeof actual === 'object' && JSON.stringify(actual) === JSON.stringify(expected)
  }
  return actual === expected
}

function matchesFilters(hit, filters) {
  if (filters == null) return true
  if (typeof filters !== 'object' || Array.isArray(filters)) return false
  for (const [key, expected] of Object.entries(filters)) {
    let actual
    if (Object.hasOwn(hit, key)) actual = hit[key]
    else if (hit.metadata && Object.hasOwn(hit.metadata, key)) actual = hit.metadata[key]
    else if (hit.structured && Object.hasOwn(hit.structured, key)) actual = hit.structured[key]
    else return false
    if (!sameValue(actual, expected)) return false
  }
  return true
}

function matchedBy(hit, { exact, query, filters, semantic, relationship }) {
  const matches = Array.isArray(hit.matchedBy) ? hit.matchedBy.filter(value => typeof value === 'string') : []
  if (exact) matches.unshift('exact')
  if (relationship) matches.push('relationship')
  if (!matches.length && query) matches.push(semantic ? 'semantic' : 'keyword')
  if (!matches.length && filters) matches.push('structured')
  if (!matches.length) matches.push('structured')
  return [...new Set(matches)]
}

function relationshipReferences(value) {
  if (!Array.isArray(value) || !value.length) return undefined
  return value.slice(0, MAX_RELATIONSHIPS).map(reference => {
    if (reference == null || typeof reference !== 'object') return reference
    if (typeof reference.id === 'string' || typeof reference.id === 'number') return reference.id
    return reference.recoveryReference ?? reference.recoveryRef ?? null
  }).filter(reference => reference != null)
}

function relationshipOptions(value) {
  if (value === true) return { enabled: true, depth: 1, limit: 8 }
  if (typeof value === 'number') return { enabled: value > 0, depth: 1, limit: boundedInteger(value, 8, MAX_RELATIONSHIPS) }
  if (value && typeof value === 'object') {
    return {
      enabled: value.enabled !== false,
      depth: boundedInteger(value.depth, 1, 3),
      limit: boundedInteger(value.limit, 8, MAX_RELATIONSHIPS),
    }
  }
  return { enabled: false, depth: 0, limit: 0 }
}

function fingerprint(hit) {
  if (typeof hit.fingerprint === 'string' && hit.fingerprint) return hit.fingerprint
  return createHash('sha256').update(hitText(hit)).digest('hex')
}

function parseResponse(value) {
  if (Array.isArray(value)) return {
    hits: value, relationships: [], truncated: false,
    mode: value.mode, fallback: value.fallback === true, fallbackReason: value.fallbackReason ?? null,
  }
  if (!value || typeof value !== 'object') throw new TypeError('Source response must be an array or object')
  const hits = value.results ?? value.hits ?? value.items ?? []
  if (!Array.isArray(hits)) throw new TypeError('Source results must be an array')
  if (value.relationships != null && !Array.isArray(value.relationships)) {
    throw new TypeError('Source relationships must be an array')
  }
  return {
    hits, relationships: value.relationships ?? [], truncated: value.truncated === true,
    mode: value.mode ?? hits.mode, fallback: value.fallback === true || hits.fallback === true,
    fallbackReason: value.fallbackReason ?? hits.fallbackReason ?? null,
  }
}

function buildCandidates(source, response, options) {
  const { request, filters, semantic, relationships, currentTime } = options
  const queryTokens = [...new Set(tokens(request.query))]
  const candidates = []
  const queue = response.hits.slice(0, MAX_HITS_PER_SOURCE).map((hit, index) => ({
    hit, rank: index + 1, depth: 0, relationship: false,
  }))
  let truncated = response.truncated || response.hits.length > MAX_HITS_PER_SOURCE

  if (relationships.enabled) {
    for (const [index, hit] of response.relationships.slice(0, relationships.limit).entries()) {
      queue.push({ hit, rank: index + 1, depth: 1, relationship: true })
    }
    if (response.relationships.length > relationships.limit) truncated = true
  }

  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const entry = queue[cursor]
    const hit = entry.hit
    if (!hit || typeof hit !== 'object' || !matchesFilters(hit, filters)) continue
    if (candidates.length >= MAX_HITS_PER_SOURCE + relationships.limit) {
      truncated = true
      break
    }

    const excerpt = hitText(hit)
    const exact = request.exactId != null && String(exactIdentity(hit) ?? '') === String(request.exactId)
    const lexical = queryTokens.length ? queryTokens.filter(token => excerpt.toLowerCase().includes(token)).length / queryTokens.length : 0
    const recency = recencyScore(hit, currentTime)
    const importance = unitNumber(hit.importance, hit.importanceScore, hit.metadata?.importance)
    const project = unitNumber(hit.projectRelevance, hit.projectRelevanceScore, hit.metadata?.projectRelevance)
    const sourceScore = unitNumber(hit.relevanceScore, hit.score, hit.rankScore)
    const rrf = 1 / (RRF_K + entry.rank + entry.depth)
    const exactBoost = exact ? 1000 : 0
    const score = exactBoost + 10 * rrf + 2 * lexical + sourceScore + 0.25 * recency + 0.5 * importance + 0.5 * project
    const references = relationshipReferences(hit.relationships)

    candidates.push({
      source,
      raw: hit,
      fingerprint: fingerprint(hit),
      exact,
      rrf,
      score,
      matchedBy: matchedBy(hit, {
        exact, query: queryTokens.length > 0, filters: filters != null,
        semantic: semantic.enabled, relationship: entry.relationship,
      }),
      excerpt,
      recoveryReference: recoveryReference(hit),
      relationships: references,
    })

    if (relationships.enabled && entry.depth < relationships.depth && Array.isArray(hit.relationships)) {
      const remaining = relationships.limit - (queue.length - response.hits.length)
      const nested = hit.relationships.filter(value => value && typeof value === 'object')
      for (const related of nested.slice(0, Math.max(0, remaining))) {
        queue.push({ hit: related, rank: entry.rank, depth: entry.depth + 1, relationship: true })
      }
      if (nested.length > Math.max(0, remaining)) truncated = true
    }
  }

  const deduplicated = new Map()
  for (const candidate of candidates) {
    const key = `${source.id}:${candidate.fingerprint}`
    const existing = deduplicated.get(key)
    if (!existing) {
      deduplicated.set(key, candidate)
      continue
    }
    existing.rrf += candidate.rrf
    existing.score += 10 * candidate.rrf
    existing.matchedBy = [...new Set([...existing.matchedBy, ...candidate.matchedBy])]
    if (candidate.exact && !existing.exact) {
      existing.exact = true
      existing.score += 1000
    }
  }
  return { candidates: [...deduplicated.values()], truncated }
}

function compareBaseline(left, right) {
  if (left.exact !== right.exact) return left.exact ? -1 : 1
  if (left.score !== right.score) return right.score - left.score
  const source = left.source.id.localeCompare(right.source.id)
  if (source) return source
  const fingerprintOrder = left.fingerprint.localeCompare(right.fingerprint)
  if (fingerprintOrder) return fingerprintOrder
  return String(left.recoveryReference ?? '').localeCompare(String(right.recoveryReference ?? ''))
}

function rerankIdentity(candidate) {
  return JSON.stringify([candidate.source.id, candidate.recoveryReference, candidate.excerpt])
}

function publicCandidate(candidate, cost) {
  const hit = candidate.raw
  return {
    sourceId: candidate.source.id,
    sourceType: candidate.source.type,
    excerpt: candidate.excerpt,
    relevanceScore: candidate.score,
    provenance: hit.provenance ?? null,
    metadata: hit.metadata ?? null,
    freshness: hit.freshness ?? hit.updatedAt ?? hit.timestamp ?? null,
    updatedAt: hit.updatedAt ?? hit.freshness ?? hit.timestamp ?? null,
    accessScope: hit.accessScope ?? (typeof hit.scope === 'string' ? hit.scope : 'unknown'),
    recoveryReference: candidate.recoveryReference,
    estimatedContextCost: cost,
    matchedBy: candidate.matchedBy,
    ...(candidate.relationships?.length ? { relationships: candidate.relationships } : {}),
    untrusted: true,
  }
}

function fallbackCost(excerpt) {
  return Math.max(1, Math.ceil(String(excerpt).length / 4))
}

async function estimatedCost(candidate, estimateTokens, signal) {
  const known = finiteNumber(candidate.raw.estimatedContextCost, candidate.raw.contextCost, candidate.raw.tokenCount)
  if (known != null && known >= 0) return Math.ceil(known)
  const provisional = publicCandidate(candidate, null)
  if (estimateTokens) {
    try {
      const estimate = await runWithSignal(() => estimateTokens(candidate.excerpt, provisional), signal)
      if (typeof estimate === 'number' && Number.isFinite(estimate) && estimate >= 0) return Math.ceil(estimate)
    } catch (error) {
      if (isCancellation(error, signal)) throw error
    }
  }
  return fallbackCost(candidate.excerpt)
}

async function applyReranker(candidates, reranker, context, signal) {
  if (!reranker || candidates.length < 2) return candidates
  const baseline = [...candidates].sort(compareBaseline)
  try {
    const input = baseline.map(candidate => ({ ...candidate.result }))
    const returned = await runWithSignal(() => reranker(input, context), signal)
    const reranked = Array.isArray(returned) ? returned : returned?.results
    if (!Array.isArray(reranked) || reranked.length !== baseline.length) throw new TypeError('Invalid reranker result')
    const identities = new Map(baseline.map(candidate => [rerankIdentity(candidate), candidate]))
    const used = new Set()
    const output = []
    for (const item of reranked) {
      if (!item || typeof item !== 'object') throw new TypeError('Invalid reranked hit')
      const identity = JSON.stringify([item.sourceId, item.recoveryReference, item.excerpt])
      const candidate = identities.get(identity)
      if (!candidate || used.has(candidate)) throw new TypeError('Reranker changed candidate identity')
      used.add(candidate)
      const score = finiteNumber(item.relevanceScore)
      output.push({
        ...candidate,
        result: { ...candidate.result, relevanceScore: score ?? candidate.result.relevanceScore },
        rerankIndex: output.length,
      })
    }
    return output
  } catch (error) {
    if (isCancellation(error, signal)) throw error
    return baseline
  }
}

function compareFinal(left, right) {
  if (left.exact !== right.exact) return left.exact ? -1 : 1
  if (left.rerankIndex != null || right.rerankIndex != null) {
    return (left.rerankIndex ?? Number.MAX_SAFE_INTEGER) - (right.rerankIndex ?? Number.MAX_SAFE_INTEGER)
  }
  return compareBaseline(left, right)
}

export function createRetrieval({
  sources,
  estimateTokens,
  reranker,
  maxConcurrency = 4,
  now = () => Date.now(),
} = {}) {
  if (!Array.isArray(sources) || sources.length > MAX_SOURCES) {
    throw new TypeError(`sources must be an array of at most ${MAX_SOURCES} entries`)
  }
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > MAX_CONCURRENCY) {
    throw new RangeError(`maxConcurrency must be an integer from 1 to ${MAX_CONCURRENCY}`)
  }
  if (estimateTokens != null && typeof estimateTokens !== 'function') throw new TypeError('estimateTokens must be a function')
  const rerank = typeof reranker === 'function' ? reranker : reranker?.rerank?.bind(reranker)
  const rerankerLocality = localityValue(reranker?.inferenceLocality ??
    (typeof reranker?.locality === 'string' ? reranker.locality : reranker?.locality?.modelInference))
  if (reranker != null && !rerank) throw new TypeError('reranker must be a function or expose rerank()')
  const clock = typeof now === 'function' ? now : () => now

  return {
    async retrieve(request = {}, trustedScope = {}) {
      const signal = request.signal
      if (sources.length > MAX_SOURCES) throw new RangeError(`sources exceeds ${MAX_SOURCES} entries`)
      const requestedSources = request.sources == null ? null : [...new Set(request.sources)]
      if (requestedSources && requestedSources.length > MAX_SOURCES) {
        throw new RangeError(`request.sources exceeds ${MAX_SOURCES} entries`)
      }
      const selected = sources.filter(source => !requestedSources || requestedSources.includes(source?.id))
      const missing = requestedSources?.filter(id => !sources.some(source => source?.id === id)) ?? []
      const statuses = new Map()
      for (const id of missing) statuses.set(`missing:${String(id)}`, sourceStatus({ id: String(id) }, 'unavailable', 'source-missing'))

      const semantic = semanticOptions(request.semantic)
      const relationships = relationshipOptions(request.relationships)
      const filters = request.filters ?? null
      const currentTime = Number(clock())
      const searchRequest = { ...request, semantic: semantic.enabled ? request.semantic : false }
      const baseContext = {
        request: searchRequest,
        trustedScope,
        signal,
        retrievalId: request.id ?? null,
      }
      const restricted = localOnlyScope(trustedScope)
      const restrictedSemantic = semantic.enabled && restricted

      async function processSource(source) {
        let id = source?.id
        if (typeof id !== 'string' || !id || typeof source?.search !== 'function') {
          return { status: sourceStatus(source, 'unavailable', 'source-invalid'), candidates: [], truncated: false }
        }
        if (typeof source.resolveIdentity === 'function') {
          try {
            const identity = await runWithSignal(() => source.resolveIdentity(baseContext), signal)
            source = typeof identity === 'string' ? { ...source, id: identity } : { ...source, ...identity }
            id = source.id
            if (typeof id !== 'string' || !id) {
              return { status: sourceStatus(source, 'unavailable', 'source-invalid'), candidates: [], truncated: false }
            }
          } catch (error) {
            if (isCancellation(error, signal)) return { status: sourceStatus(source, 'cancelled', 'cancelled'), candidates: [], truncated: false }
            if (error?.code === 'SOURCE_SCOPE_STALE' || error?.code === 'ERR_MEMORY_KNOWLEDGE_STALE') {
              return { status: sourceStatus(source, 'stale', 'source-scope-stale'), candidates: [], truncated: false }
            }
            return { status: sourceStatus(source, 'unavailable', 'source-error'), candidates: [], truncated: false }
          }
        }
        const localities = sourceLocalities(source)
        let effectiveRequest = searchRequest
        let effectiveSemantic = semantic
        let fallbackReason = null
        if (restrictedSemantic) {
          if (localities.storage !== 'local' || localities.retrieval !== 'local') {
            return { status: sourceStatus(source, 'denied', 'local-only-retrieval'), candidates: [], truncated: false }
          }
          if (localities.embedding !== 'local' || localities.modelInference !== 'local') {
            effectiveRequest = { ...searchRequest, semantic: false }
            effectiveSemantic = { enabled: false }
            fallbackReason = 'embedding-locality-unproven'
          }
        }
        const context = {
          ...baseContext,
          request: effectiveRequest,
          source: {
            id, type: source.type, locality: source.locality ?? localities.retrieval, localities,
            disclosureAuthorization: source.disclosureAuthorization ?? 'unknown',
          },
        }
        let begin
        try {
          begin = await runWithSignal(() => source.authorize ? source.authorize('begin', context) : true, signal)
        } catch (error) {
          if (isCancellation(error, signal)) return { status: sourceStatus(source, 'cancelled', 'cancelled'), candidates: [], truncated: false }
          return { status: sourceStatus(source, 'denied', 'authorization-error'), candidates: [], truncated: false }
        }
        if (!allowed(begin)) {
          const status = authorizationStatus(begin, 'begin')
          return { status: sourceStatus(source, status, decisionReason(begin) ?? status), candidates: [], truncated: false }
        }

        let response
        try {
          const available = typeof source.available === 'function' ?
            await runWithSignal(() => source.available(context), signal) : source.available !== false
          if (!available) return { status: sourceStatus(source, 'unavailable', 'source-unavailable'), candidates: [], truncated: false }
          response = parseResponse(await runWithSignal(() => source.search(effectiveRequest, context), signal))
          if (signal?.aborted) throw abortError()
        } catch (error) {
          if (isCancellation(error, signal)) return { status: sourceStatus(source, 'cancelled', 'cancelled'), candidates: [], truncated: false }
          if (error?.code === 'SOURCE_SCOPE_STALE' || error?.code === 'ERR_MEMORY_KNOWLEDGE_STALE') {
            return { status: sourceStatus(source, 'stale', 'source-scope-stale'), candidates: [], truncated: false }
          }
          return { status: sourceStatus(source, 'unavailable', 'source-error'), candidates: [], truncated: false }
        }

        let built
        try {
          built = buildCandidates(source, response, { request: effectiveRequest, filters, semantic: effectiveSemantic, relationships, currentTime })
          const discloseContext = { ...context, begin, ticket: begin?.ticket }
          const disclose = await runWithSignal(() => source.authorize ? source.authorize('disclose', discloseContext) : true, signal)
          if (signal?.aborted) throw abortError()
          if (!allowed(disclose)) {
            const status = authorizationStatus(disclose, 'disclose')
            return { status: sourceStatus(source, status, decisionReason(disclose) ?? status), candidates: [], truncated: false }
          }
        } catch (error) {
          if (isCancellation(error, signal)) return { status: sourceStatus(source, 'cancelled', 'cancelled'), candidates: [], truncated: false }
          return { status: sourceStatus(source, 'unavailable', 'source-error'), candidates: [], truncated: false }
        }
        const responseFallback = response.fallback || fallbackReason !== null
        return {
          status: sourceStatus(source, 'ok', null, built.candidates.length, {
            localities,
            ...(response.mode || responseFallback ? { retrievalMode: response.mode ?? 'keyword' } : {}),
            ...(responseFallback ? {
              fallback: true,
              fallbackReason: response.fallbackReason ?? fallbackReason ?? 'embedding-failed',
            } : {}),
          }),
          candidates: built.candidates,
          truncated: built.truncated,
        }
      }

      const outcomes = new Array(selected.length)
      let cursor = 0
      async function worker() {
        while (cursor < selected.length) {
          const index = cursor++
          outcomes[index] = await processSource(selected[index])
        }
      }
      await Promise.all(Array.from({ length: Math.min(maxConcurrency, selected.length) }, () => worker()))

      let candidates = []
      let truncated = false
      for (const [index, outcome] of outcomes.entries()) {
        statuses.set(`source:${index}`, outcome.status)
        if (outcome.status.status === 'ok') candidates.push(...outcome.candidates)
        truncated ||= outcome.truncated
      }

      try {
        for (const candidate of candidates) {
          const cost = await estimatedCost(candidate, estimateTokens, signal)
          candidate.result = publicCandidate(candidate, cost)
        }
        candidates.sort(compareBaseline)
        const effectiveReranker = restricted && rerankerLocality !== 'local' ? null : rerank
        candidates = await applyReranker(candidates, effectiveReranker, {
          query: request.query ?? '', request: searchRequest, trustedScope, signal,
        }, signal)
        candidates.sort(compareFinal)
      } catch (error) {
        if (!isCancellation(error, signal)) throw error
        for (const [key, status] of statuses) {
          if (status.status === 'ok') statuses.set(key, sourceStatus(status, 'cancelled', 'cancelled'))
        }
        candidates = []
      }

      if (signal?.aborted) {
        for (const [key, status] of statuses) {
          if (status.status === 'ok') statuses.set(key, sourceStatus(status, 'cancelled', 'cancelled'))
        }
        candidates = []
      }

      const limit = boundedInteger(request.limit, DEFAULT_LIMIT, MAX_LIMIT)
      const budget = typeof request.budgetTokens === 'number' && Number.isFinite(request.budgetTokens) ?
        Math.max(0, Math.floor(request.budgetTokens)) : Number.POSITIVE_INFINITY
      const results = []
      let estimatedTokens = 0
      for (const candidate of candidates) {
        if (results.length >= limit) {
          truncated = true
          break
        }
        const cost = candidate.result.estimatedContextCost
        if (estimatedTokens + cost > budget) {
          truncated = true
          continue
        }
        results.push(candidate.result)
        estimatedTokens += cost
      }

      const sourceStates = [...statuses.values()]
      const countStatus = status => sourceStates.filter(source => source.status === status).length
      const coverage = {
        sources: sourceStates.length,
        ok: countStatus('ok'),
        unavailable: countStatus('unavailable'),
        denied: countStatus('denied'),
        stale: countStatus('stale'),
        cancelled: countStatus('cancelled'),
        hits: sourceStates.reduce((total, source) => total + source.hits, 0),
        selected: results.length,
        complete: sourceStates.every(source => source.status === 'ok'),
        partial: sourceStates.some(source => source.status === 'ok') && sourceStates.some(source => source.status !== 'ok'),
      }

      return {
        schema: RETRIEVAL_SCHEMA,
        results,
        sources: sourceStates,
        coverage,
        truncated,
        estimatedTokens,
        policyVersion: POLICY_VERSION,
        ...(restricted && rerank && rerankerLocality !== 'local' ? {
          reranker: { status: 'skipped', reason: 'local-only-inference-unproven', inferenceLocality: rerankerLocality },
        } : {}),
      }
    },
  }
}

export function createMemoryRetrievalSource({ service, resolveScope, id, locality = 'unknown', authorize } = {}) {
  if (!service || typeof service.search !== 'function' || typeof resolveScope !== 'function') {
    throw new TypeError('Memory retrieval source requires a knowledge service and trusted scope resolver')
  }
  const localities = Object.freeze({
    storage: localityValue(service.locality?.storage ?? locality),
    retrieval: localityValue(service.locality?.retrieval ?? locality),
    embedding: localityValue(service.locality?.embedding),
    modelInference: localityValue(service.locality?.modelInference),
  })
  const layerScope = scope => ({
    ...scope,
    projectKey: scope.layer === 'personal' ? null : scope.projectKey ?? null,
  })
  return Object.freeze({
    id: id ?? 'memory',
    type: 'memory',
    locality: localities.retrieval,
    localities,
    disclosureAuthorization: service.disclosureAuthorization ?? 'unknown',
    ...(authorize ? { authorize } : {}),
    async resolveIdentity(context) {
      const scope = await resolveScope(context.trustedScope)
      return {
        id: id ?? `memory:${scope.layer ?? 'unknown'}`,
        ...(typeof scope.layer === 'string' ? { layer: scope.layer } : {}),
      }
    },
    async search(request, context) {
      const resolved = await resolveScope(context.trustedScope)
      const scope = layerScope(resolved)
      const lookup = {
        ...scope,
        ...(request.exactId ? { id: request.exactId } : { query: request.query }),
        limit: Math.min(request.limit ?? 20, 100),
        ...(request.semantic ? { mode: 'hybrid' } : { mode: 'keyword' }),
        localOnly: localOnlyScope(scope) || localOnlyScope(context.trustedScope),
        signal: context.signal,
        refreshScope: async () => {
          const fresh = layerScope(await refreshSourceScope(resolveScope, context, resolved))
          return { ...fresh, localOnly: localOnlyScope(fresh) || localOnlyScope(context.trustedScope) }
        },
      }
      const records = await service.search(lookup)
      return records.map(record => ({
        id: record.id,
        excerpt: record.content,
        relevanceScore: record.retrievalEvidence?.score ?? null,
        provenance: { ...record.provenance, layer: record.layer, kind: record.kind ?? null },
        freshness: record.updatedAt,
        updatedAt: record.updatedAt,
        accessScope: record.scope,
        recoveryReference: {
          source: 'memory', id: record.id, layer: record.layer,
          projectKey: record.access?.projectKey ?? null,
          sessionId: record.access?.sessionId ?? null,
          taskId: record.access?.taskId ?? null,
        },
        estimatedContextCost: null,
        importance: record.importance,
        matchedBy: record.retrievalEvidence?.matchedBy ?? ['keyword'],
        relationships: record.relationships,
        metadata: {
          layer: record.layer, kind: record.kind ?? null, recordKey: record.recordKey ?? null,
          recordValue: record.recordValue ?? null, pinEligible: record.pinEligible === true,
          tags: record.tags, confidence: record.confidence, sensitivity: record.sensitivity,
          sessionId: record.access?.sessionId ?? null, taskId: record.access?.taskId ?? null,
          projectKey: record.access?.projectKey ?? null, validity: record.validity,
          retrievalMode: record.retrievalEvidence?.mode ?? records.mode ?? 'keyword',
          fallback: record.retrievalEvidence?.fallback ?? records.fallback ?? false,
          fallbackReason: record.retrievalEvidence?.fallbackReason ?? records.fallbackReason ?? null,
        },
      }))
    },
  })
}

const LOCAL_SOURCE_LOCALITIES = Object.freeze({
  storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown',
})

function taskInScope(task, scope) {
  return !!task && (!scope.projectKey || task.projectKey === scope.projectKey) &&
    (!scope.sessionId || task.sessionId === scope.sessionId) &&
    (!scope.taskId || task.taskId === scope.taskId)
}

function canonicalOptionalContent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  if (typeof value.text === 'string' && value.text.trim()) return value.text
  if (value.structured !== null && value.structured !== undefined) return value.structured
  if (Array.isArray(value.blocks) && value.blocks.length) return value.blocks
  return value
}

function hasTaskOutput(task) {
  return Object.values(task.outputs ?? {}).some(value => {
    if (value == null) return false
    if (typeof value === 'string') return value.trim().length > 0
    if (Array.isArray(value)) return value.length > 0
    if (typeof value === 'object') {
      if (Object.hasOwn(value, 'text') || Object.hasOwn(value, 'structured') || Object.hasOwn(value, 'blocks')) {
        return typeof value.text === 'string' && value.text.trim().length > 0 ||
          value.structured !== null && value.structured !== undefined ||
          Array.isArray(value.blocks) && value.blocks.length > 0
      }
      return Object.keys(value).length > 0
    }
    return true
  })
}

function taskEvidence(task, terms, exact) {
  const outputs = Object.entries(task.outputs ?? {})
  if (!exact && terms.length) {
    for (const [nodeId, value] of outputs) {
      const preview = boundedPreview(canonicalOptionalContent(value))
      const haystack = `${nodeId}\n${preview.text}`.toLocaleLowerCase()
      if (terms.some(term => haystack.includes(term))) {
        return { ...preview, evidenceKind: 'task-output', outputNodeId: nodeId }
      }
    }
  }
  const objective = typeof task.objective?.text === 'string' && task.objective.text.trim() ?
    task.objective.text : `Task ${task.taskId}: ${task.status}`
  return { ...boundedPreview(objective), evidenceKind: 'task-summary', outputNodeId: null }
}

export function createTaskRetrievalSource({ service, resolveScope, id = 'tasks', authorize } = {}) {
  if (!service || typeof service.list !== 'function' || typeof service.inspect !== 'function' || typeof resolveScope !== 'function') {
    throw new TypeError('Task retrieval source requires a TaskKernel and trusted scope resolver')
  }
  return Object.freeze({
    id,
    type: 'task',
    locality: 'local',
    localities: LOCAL_SOURCE_LOCALITIES,
    disclosureAuthorization: 'service',
    ...(authorize ? { authorize } : {}),
    async search(request, context) {
      const scope = await resolveScope(context.trustedScope)
      const limit = Math.min(request.limit ?? 20, 100)
      let tasks
      if (request.exactId) {
        tasks = [await service.inspect(request.exactId, { ownerKey: scope.ownerKey })]
      } else {
        tasks = await service.list({ ownerKey: scope.ownerKey, projectKey: scope.projectKey, limit: 100 })
      }
      const terms = String(request.query ?? '').toLocaleLowerCase().split(/\s+/).filter(Boolean)
      const hits = tasks.filter(task => taskInScope(task, scope))
        .filter(task => request.exactId || task.taskId !== scope.taskId || hasTaskOutput(task))
        .filter(task => {
          if (request.exactId || !terms.length) return true
          const outputText = boundedPreview(task.outputs ?? {}, 32000).text
          const executionIds = (task.attempts ?? []).map(attempt => attempt.executionId).filter(Boolean).join(' ')
          const haystack = `${task.objective?.text ?? ''} ${task.status} ${task.executionStatus} ${task.verificationStatus} ${task.sessionId ?? ''} ${executionIds} ${outputText} ${(task.nodes ?? []).map(node => node.nodeId).join(' ')}`.toLocaleLowerCase()
          return terms.some(term => haystack.includes(term))
        })
        .slice(0, limit)
        .map(task => {
          const evidence = taskEvidence(task, terms, !!request.exactId)
          const executionIds = [...new Set((task.attempts ?? []).map(attempt => attempt.executionId).filter(Boolean))].slice(0, 32)
          return {
            id: evidence.outputNodeId ? `${task.taskId}:${evidence.outputNodeId}` : task.taskId,
            excerpt: evidence.text,
            relevanceScore: null,
            provenance: {
              source: 'agent-graph', taskId: task.taskId, status: task.status, executionStatus: task.executionStatus,
              verificationStatus: task.verificationStatus, sessionId: task.sessionId ?? null,
              outputNodeId: evidence.outputNodeId, evidenceKind: evidence.evidenceKind,
            },
            freshness: task.updatedAt,
            updatedAt: task.updatedAt,
            accessScope: task.projectKey ? 'project' : 'owner',
            recoveryReference: { source: 'task', id: task.taskId, ...(evidence.outputNodeId ? { nodeId: evidence.outputNodeId } : {}) },
            estimatedContextCost: null,
            importance: task.status === 'FAILED' || task.status === 'UNKNOWN' ? 1 : null,
            matchedBy: [request.exactId ? 'exact' : 'keyword'],
            metadata: {
              status: task.status, executionStatus: task.executionStatus, projectKey: task.projectKey,
              verificationStatus: task.verificationStatus, sessionId: task.sessionId ?? null,
              executionIds, outputNodeIds: Object.keys(task.outputs ?? {}).slice(0, 64),
              evidenceKind: evidence.evidenceKind, contentTruncated: evidence.truncated,
              fallback: evidence.evidenceKind === 'task-summary',
            },
          }
        })
      await refreshSourceScope(resolveScope, context, scope)
      return hits
    },
  })
}

export function createArtifactRetrievalSource({ service, resolveScope, id = 'artifacts', authorize } = {}) {
  if (!service || typeof service.list !== 'function' || typeof service.inspect !== 'function' ||
      typeof service.artifacts !== 'function' || typeof service.artifact !== 'function' || typeof resolveScope !== 'function') {
    throw new TypeError('Artifact retrieval source requires a TaskKernel and trusted scope resolver')
  }
  return Object.freeze({
    id,
    type: 'artifact',
    locality: 'local',
    localities: LOCAL_SOURCE_LOCALITIES,
    disclosureAuthorization: 'service',
    ...(authorize ? { authorize } : {}),
    async search(request, context) {
      const scope = await resolveScope(context.trustedScope)
      const tasks = (scope.taskId ? [await service.inspect(scope.taskId, { ownerKey: scope.ownerKey })] : await service.list({
        ownerKey: scope.ownerKey, projectKey: scope.projectKey, limit: 100,
      })).filter(task => taskInScope(task, scope))
      const hits = []
      const limit = Math.min(request.limit ?? 20, 100)
      outer: for (const task of tasks) {
        const artifacts = await service.artifacts(task.taskId, { ownerKey: scope.ownerKey })
        for (const artifact of artifacts) {
          const exact = request.exactId && artifact.artifactId === request.exactId
          const terms = String(request.query ?? '').toLocaleLowerCase().split(/\s+/).filter(Boolean)
          const identity = `Artifact ${artifact.artifactId} produced by ${artifact.nodeId} in task ${task.taskId}`
          if (request.exactId && !exact) continue
          const loaded = exact || terms.length ? await service.artifact(task.taskId, artifact.artifactId, { ownerKey: scope.ownerKey }) : null
          const searchableValue = loaded ? boundedPreview(canonicalOptionalContent(loaded.value), 32000) : { text: '', truncated: false }
          const haystack = `${identity}\n${searchableValue.text}`.toLocaleLowerCase()
          if (!request.exactId && terms.length && !terms.some(term => haystack.includes(term))) continue
          const valueMatches = terms.length && terms.some(term => searchableValue.text.toLocaleLowerCase().includes(term))
          const useValue = loaded && (exact || valueMatches)
          const preview = useValue ? boundedPreview(canonicalOptionalContent(loaded.value)) : {
            text: identity || `Artifact ${artifact.artifactId}`, truncated: searchableValue.truncated,
          }
          hits.push({
            id: artifact.artifactId,
            excerpt: preview.text,
            relevanceScore: null,
            provenance: {
              source: 'agent-graph', taskId: task.taskId, nodeId: artifact.nodeId, identityKey: artifact.identityKey,
              sessionId: task.sessionId ?? null, executionStatus: task.executionStatus,
            },
            freshness: artifact.createdAt,
            updatedAt: artifact.createdAt,
            accessScope: task.projectKey ? 'project' : 'owner',
            recoveryReference: { source: 'artifact', id: artifact.artifactId, taskId: task.taskId },
            estimatedContextCost: null,
            matchedBy: [exact ? 'exact' : 'keyword'],
            metadata: {
              taskId: task.taskId, nodeId: artifact.nodeId, sessionId: task.sessionId ?? null,
              executionStatus: task.executionStatus, verificationStatus: task.verificationStatus,
              valueRead: loaded !== null, contentTruncated: preview.truncated,
              fallback: !useValue,
            },
          })
          if (hits.length >= limit) break outer
        }
      }
      await refreshSourceScope(resolveScope, context, scope)
      return hits
    },
  })
}
