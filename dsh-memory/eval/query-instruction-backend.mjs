// MEM-QUERY-01 isolated evaluation backends.
//
// Every run gets a fresh host and a temporary SQLite database. Only the real
// provider endpoints on loopback are contacted by the real modes; redirects
// are rejected and models are never pulled. The deterministic mode intercepts
// only http://deterministic.local/v1/embeddings and performs no network I/O.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { apply, normalizeRecord, vectorRevision } from '../index.js'
import { embeddingProfiles, getEmbeddingProfile } from '../embedding-profiles.js'
import {
  ABSENT_KINDS,
  DIRECTIONS,
  MEMORY_TYPES,
  summarizeCorpus,
} from './query-instruction-metrics.mjs'
import {
  queryInstructionVariantIds,
  queryInstructionVariants,
  variantAppliesToQuery,
} from './query-instruction-variants.mjs'

export const BACKEND_EVIDENCE_CLASS = Object.freeze({
  deterministic: 'synthetic-regression-only (semantic quality unmeasured)',
  'ollama-replay': 'real-model-batched-vector-replay (rankings real; replay latency is not inference latency)',
  'ollama-live': 'real-model-direct-sequential-provider-calls',
})

export const DETERMINISTIC_MODEL = 'deterministic-v1'
export const DETERMINISTIC_BASE_URL = 'http://deterministic.local/v1'
export const DETERMINISTIC_REVISION = 'query-instruction-deterministic-v1'
export const DETERMINISTIC_DIMENSIONS = 64
export const OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1'
export const OLLAMA_TAGS_URL = 'http://127.0.0.1:11434/api/tags'
export const STRICT_FLOORS = Object.freeze([0.3, 0.4, 0.5, 0.6])

const REAL_EMBEDDING_URL = OLLAMA_BASE_URL + '/embeddings'
const ALLOWED_REAL_URLS = new Set([OLLAMA_TAGS_URL, REAL_EMBEDDING_URL])

export class QueryInstructionEvaluationError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'QueryInstructionEvaluationError'
    this.code = code
  }
}

function fail(code, message) {
  throw new QueryInstructionEvaluationError(code, message)
}

// Mirrors the existing deterministic evaluation embedder exactly for its
// default 64 dimensions. Larger raw dimensions repeat the normalized 64-dim
// base vector so profile truncation/normalization always sees a nonzero
// prefix; the synthetic backend still uses no provider semantics.
export function deterministicEmbed(text, dimensions = DETERMINISTIC_DIMENSIONS) {
  if (!Number.isInteger(dimensions) || dimensions < 1) throw new Error('deterministic dimensions must be a positive integer')
  const baseDimensions = Math.min(dimensions, DETERMINISTIC_DIMENSIONS)
  const base = new Float32Array(baseDimensions)
  const s = String(text).normalize('NFKC').toLowerCase()
  const bump = (str) => {
    let h = 2166136261
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619)
    base[(h >>> 0) % baseDimensions] += 1
  }
  for (let i = 0; i + 2 < s.length; i++) bump(s.slice(i, i + 3))
  for (const w of s.split(/[^\p{L}\p{N}]+/u)) if (w) bump(w)
  bump(s)
  let n = 0
  for (let i = 0; i < baseDimensions; i++) n += base[i] * base[i]
  n = Math.sqrt(n) || 1
  for (let i = 0; i < baseDimensions; i++) base[i] /= n
  if (baseDimensions === dimensions) return Array.from(base)
  const v = new Float32Array(dimensions)
  for (let i = 0; i < dimensions; i++) v[i] = base[i % baseDimensions]
  n = 0
  for (let i = 0; i < dimensions; i++) n += v[i] * v[i]
  n = Math.sqrt(n) || 1
  for (let i = 0; i < dimensions; i++) v[i] /= n
  return Array.from(v)
}

export function effectiveEmbeddingConfig(backend, profileId, variant) {
  if (!variant || typeof variant.prefix !== 'string') throw new Error('effectiveEmbeddingConfig requires a variant')
  const catalog = getEmbeddingProfile(profileId)
  const dimensions = catalog.dimensions
  const outputDimensions = catalog.outputDimensions ?? dimensions
  const normalize = catalog.normalize ?? false
  const documentPrefix = catalog.documentPrefix ?? ''
  if (backend === 'deterministic') {
    return {
      provider: 'openai-compatible',
      baseUrl: DETERMINISTIC_BASE_URL,
      model: DETERMINISTIC_MODEL,
      revision: DETERMINISTIC_REVISION,
      dimensions,
      outputDimensions,
      normalize,
      documentPrefix,
      queryPrefix: variant.prefix,
    }
  }
  if (backend === 'ollama-replay' || backend === 'ollama-live') {
    if (catalog.provider !== 'ollama') throw new Error('MEM-QUERY-01 real backends support only the Ollama profiles')
    return {
      provider: catalog.provider,
      baseUrl: catalog.baseUrl,
      model: catalog.model,
      dimensions,
      outputDimensions,
      normalize,
      documentPrefix,
      queryPrefix: variant.prefix,
    }
  }
  throw new Error('Unknown MEM-QUERY-01 backend: ' + String(backend))
}

export function profileEvaluationMetadata(backend, profileId, variant) {
  const catalog = getEmbeddingProfile(profileId)
  const embedding = effectiveEmbeddingConfig(backend, profileId, variant)
  return {
    profileId,
    nominalModel: catalog.model,
    backendModel: embedding.model,
    catalogQueryPrefix: catalog.queryPrefix ?? '',
    queryPrefixSource: 'variant-override',
    rawDimensions: embedding.dimensions,
    outputDimensions: embedding.outputDimensions,
    normalize: embedding.normalize,
    documentPrefix: embedding.documentPrefix,
    documentVectorRevision: backend === 'deterministic'
      ? vectorRevision(embedding, DETERMINISTIC_REVISION)
      : null, // real runs fill this from the verified provider digest
  }
}

export function deterministicSyntheticDigest(embedding) {
  const fingerprint = createHash('sha256').update(JSON.stringify([
    embedding.model,
    embedding.revision,
    embedding.dimensions,
    embedding.outputDimensions,
    embedding.normalize,
    embedding.documentPrefix,
  ])).digest('hex')
  return 'deterministic-synthetic-v1:' + fingerprint
}

export function replayCacheKey(model, digest, rawDimensions, input) {
  return JSON.stringify([model, digest, rawDimensions, input])
}

function normalizeIdValue(value) {
  return value === undefined || value === null ? value : String(value)
}

function countCodePoints(text) {
  return [...text].length
}

export function validateCorpus(corpus) {
  const errors = []
  const add = message => errors.push(message)
  if (!corpus || typeof corpus !== 'object' || Array.isArray(corpus)) {
    return { ok: false, errors: ['corpus must be an object'], counts: null }
  }
  if (typeof corpus.schemaVersion !== 'string' || !corpus.schemaVersion) add('corpus.schemaVersion must be a non-empty string')
  if (typeof corpus.split !== 'string' || !corpus.split) add('corpus.split must be a non-empty string')
  if (typeof corpus.corpusVersion !== 'string' || !corpus.corpusVersion) add('corpus.corpusVersion must be a non-empty string')
  if (!Array.isArray(corpus.projects)) add('corpus.projects must be an array')
  if (!Array.isArray(corpus.queries)) add('corpus.queries must be an array')
  if (errors.length) return { ok: false, errors, counts: null }

  const allowedMemoryTypes = new Set(MEMORY_TYPES)
  const allowedRecordKinds = new Set(['directive', 'fact', 'experience', 'summary', 'hypothesis'])
  const projectIds = new Set()
  const fixtureIds = new Set()
  const queryIds = new Set()
  const recordsByProject = new Map()

  for (const [projectIndex, project] of corpus.projects.entries()) {
    const tag = `projects[${projectIndex}]`
    if (!project || typeof project !== 'object' || Array.isArray(project)) {
      add(`${tag} must be an object`)
      continue
    }
    if (typeof project.fixtureProjectId !== 'string' || !project.fixtureProjectId) add(`${tag}.fixtureProjectId is required`)
    else if (projectIds.has(project.fixtureProjectId)) add(`${tag}.fixtureProjectId is duplicated`)
    else projectIds.add(project.fixtureProjectId)
    if (project.language !== 'en' && project.language !== 'zh') add(`${tag}.language must be en or zh`)
    if (!Array.isArray(project.records)) {
      add(`${tag}.records must be an array`)
      continue
    }
    const projectRecordIds = new Set()
    const localReferences = []
    for (const [recordIndex, record] of project.records.entries()) {
      const rtag = `${tag}.records[${recordIndex}]`
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        add(`${rtag} must be an object`)
        continue
      }
      if (typeof record.fixtureId !== 'string' || !record.fixtureId) add(`${rtag}.fixtureId is required`)
      else if (fixtureIds.has(record.fixtureId)) add(`${rtag}.fixtureId is duplicated globally`)
      else {
        fixtureIds.add(record.fixtureId)
        projectRecordIds.add(record.fixtureId)
      }
      if (typeof record.scenarioId !== 'string' || !record.scenarioId) add(`${rtag}.scenarioId is required`)
      if (typeof record.text !== 'string' || !record.text.trim()) add(`${rtag}.text is required`)
      else if (countCodePoints(record.text) > 512) add(`${rtag}.text exceeds 512 code points`)
      if (!allowedMemoryTypes.has(record.memoryType)) add(`${rtag}.memoryType is unsupported`)
      if (!allowedRecordKinds.has(record.recordKind)) add(`${rtag}.recordKind is unsupported`)
      if (!record.record || typeof record.record !== 'object' || Array.isArray(record.record)) {
        add(`${rtag}.record must be an object`)
      } else {
        if (record.record.kind !== record.recordKind) add(`${rtag}.record.kind must match recordKind`)
        try {
          normalizeRecord(record.record)
        } catch (error) {
          add(`${rtag}.record is invalid: ${error.message}`)
        }
      }
      if (record.lifecycle !== 'active') add(`${rtag}.lifecycle must be active for this harness`)
      if (record.nearDuplicateOf !== null && record.nearDuplicateOf !== undefined && typeof record.nearDuplicateOf !== 'string') {
        add(`${rtag}.nearDuplicateOf must be null or a fixtureId string`)
      }
      if (record.distractorFor !== null && record.distractorFor !== undefined && typeof record.distractorFor !== 'string') {
        add(`${rtag}.distractorFor must be null or a fixtureId string`)
      }
      localReferences.push({
        tag: rtag,
        nearDuplicateOf: record.nearDuplicateOf,
        distractorFor: record.distractorFor,
        sources: Array.isArray(record.record?.sources) ? record.record.sources : [],
      })
    }
    for (const reference of localReferences) {
      if (reference.nearDuplicateOf && !projectRecordIds.has(reference.nearDuplicateOf)) {
        add(`${reference.tag}.nearDuplicateOf must reference a record in the same project`)
      }
      if (reference.distractorFor && !projectRecordIds.has(reference.distractorFor)) {
        add(`${reference.tag}.distractorFor must reference a record in the same project`)
      }
      for (const source of reference.sources) {
        if (!projectRecordIds.has(source.id)) {
          add(`${reference.tag}.record.sources must reference fixtures in the same project: ${source.id}`)
        }
      }
    }
    recordsByProject.set(project.fixtureProjectId, projectRecordIds)
  }

  for (const [queryIndex, query] of corpus.queries.entries()) {
    const tag = `queries[${queryIndex}]`
    if (!query || typeof query !== 'object' || Array.isArray(query)) {
      add(`${tag} must be an object`)
      continue
    }
    if (typeof query.queryId !== 'string' || !query.queryId) add(`${tag}.queryId is required`)
    else if (queryIds.has(query.queryId)) add(`${tag}.queryId is duplicated`)
    else queryIds.add(query.queryId)
    if (typeof query.scenarioId !== 'string' || !query.scenarioId) add(`${tag}.scenarioId is required`)
    if (typeof query.projectId !== 'string' || !projectIds.has(query.projectId)) add(`${tag}.projectId must name a project`)
    if (typeof query.text !== 'string' || !query.text.trim()) add(`${tag}.text is required`)
    else if (countCodePoints(query.text) > 512) add(`${tag}.text exceeds 512 code points`)
    if (!DIRECTIONS.includes(query.direction)) add(`${tag}.direction is unsupported`)
    if (query.queryLanguage !== 'en' && query.queryLanguage !== 'zh') add(`${tag}.queryLanguage must be en or zh`)
    if (query.documentLanguage !== 'en' && query.documentLanguage !== 'zh') add(`${tag}.documentLanguage must be en or zh`)
    if (query.direction !== `${query.queryLanguage}-to-${query.documentLanguage}`) add(`${tag}.direction must match queryLanguage and documentLanguage`)
    const project = corpus.projects.find(item => item.fixtureProjectId === query.projectId)
    if (project && project.language !== query.documentLanguage) add(`${tag}.documentLanguage must match the target project language`)
    if (!allowedMemoryTypes.has(query.memoryType)) add(`${tag}.memoryType is unsupported`)
    if (!Array.isArray(query.relevantIds)) add(`${tag}.relevantIds must be an array`)
    if (!Array.isArray(query.answerIds)) add(`${tag}.answerIds must be an array`)
    const relevant = Array.isArray(query.relevantIds) ? query.relevantIds : []
    const answer = Array.isArray(query.answerIds) ? query.answerIds : []
    for (const id of answer) if (!relevant.includes(id)) add(`${tag}.answerIds must be a subset of relevantIds`)
    const projectRecordIds = recordsByProject.get(query.projectId)
    if (projectRecordIds) {
      for (const id of [...relevant, ...answer]) {
        if (!projectRecordIds.has(id)) add(`${tag} references a fixture that is not in its project: ${id}`)
      }
    }
    if (relevant.length > 0) {
      if (query.absentKind !== null && query.absentKind !== undefined) add(`${tag}.absentKind must be null for a positive query`)
    } else {
      if (!ABSENT_KINDS.includes(query.absentKind)) add(`${tag}.absentKind must be one of ${ABSENT_KINDS.join(', ')} for an absent query`)
    }
    if (typeof query.queryStyle !== 'string' || !query.queryStyle) add(`${tag}.queryStyle is required`)
    if (query.explicitPurpose !== null && query.explicitPurpose !== undefined && query.explicitPurpose !== 'project_decision') {
      add(`${tag}.explicitPurpose must be null or project_decision`)
    }
    if (!('explicitPurpose' in query)) add(`${tag}.explicitPurpose must be present (null when unspecified)`)
  }

  return { ok: errors.length === 0, errors, counts: errors.length === 0 ? summarizeCorpus(corpus) : null }
}

function assertAllowedRealUrl(url) {
  const text = String(url)
  if (!ALLOWED_REAL_URLS.has(text)) {
    throw new Error('MEM-QUERY-01 real backend blocked URL: ' + text)
  }
  return text
}

async function strictFetch(fetchImpl, url, init = {}) {
  const target = assertAllowedRealUrl(url)
  if (typeof fetchImpl !== 'function') throw new Error('MEM-QUERY-01 requires a fetch implementation')
  const res = await fetchImpl(target, { ...init, redirect: 'error' })
  if (res?.redirected === true) throw new Error('MEM-QUERY-01 rejects redirects: ' + target)
  return res
}

export async function fetchOllamaDigest(fetchImpl, model, identity) {
  if (identity && model !== identity.model) throw new Error('Ollama model does not match the evaluation manifest')
  const res = await strictFetch(fetchImpl, OLLAMA_TAGS_URL, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error('Ollama inventory HTTP ' + res.status)
  const body = await res.json()
  const entry = Array.isArray(body?.models)
    ? body.models.find(candidate => candidate?.name === model || candidate?.model === model)
    : null
  if (!entry?.digest) throw new Error('Ollama model unavailable or missing digest: ' + model)
  if (identity && entry.digest !== identity.expectedDigest) fail('digest-change', 'Ollama digest does not match the evaluation manifest')
  return entry.digest
}

export async function warmUpOllamaProfile({ profileId, identity, fetchImpl = globalThis.fetch }) {
  const catalog = getEmbeddingProfile(profileId)
  if (catalog.provider !== 'ollama') throw new Error('Warm-up requires an Ollama embedding profile')
  const digestBefore = await fetchOllamaDigest(fetchImpl, catalog.model, identity)
  const started = performance.now()
  const res = await strictFetch(fetchImpl, catalog.baseUrl + '/embeddings', {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: catalog.model, input: ['mem-query-01 warm-up'] }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error('Ollama warm-up HTTP ' + res.status)
  const body = await res.json()
  validateEmbeddingVector(body?.data?.[0]?.embedding, catalog.dimensions, `Warm-up ${profileId}`)
  const ms = performance.now() - started
  const digestAfter = await fetchOllamaDigest(fetchImpl, catalog.model, identity)
  if (digestAfter !== digestBefore) throw new Error('Ollama model digest changed during warm-up')
  return { profileId, model: catalog.model, digest: digestBefore, ms }
}

function validateEmbeddingVector(vector, rawDimensions, label) {
  if (!Array.isArray(vector)) throw new Error(`${label}: embedding is not an array`)
  if (vector.length !== rawDimensions) {
    throw new Error(`${label}: expected ${rawDimensions} raw dimensions, got ${vector.length}`)
  }
  if (!vector.every(Number.isFinite)) throw new Error(`${label}: embedding contains non-finite components`)
  if (!vector.some(value => value !== 0)) throw new Error(`${label}: embedding is the zero vector`)
}

export async function prepareReplayCache({
  profiles = Object.keys(embeddingProfiles),
  variants = queryInstructionVariantIds.map(id => queryInstructionVariants[id]),
  corpora = [],
  identity,
  fetchImpl = globalThis.fetch,
  batchSize = 4,
} = {}) {
  const catalogs = new Map(profiles.map(profileId => [profileId, getEmbeddingProfile(profileId)]))
  const models = [...new Set([...catalogs.values()].map(catalog => catalog.model))]
  const digests = {}
  for (const model of models) digests[model] = await fetchOllamaDigest(fetchImpl, model, identity)

  const inputsByProfile = new Map()
  for (const profileId of profiles) {
    const catalog = catalogs.get(profileId)
    const inputs = new Set()
    for (const corpus of corpora) {
      for (const project of corpus.projects ?? []) {
        for (const record of project.records ?? []) {
          inputs.add((catalog.documentPrefix ?? '') + record.text)
        }
      }
    }
    for (const variant of variants) {
      for (const corpus of corpora) {
        for (const query of corpus.queries ?? []) {
          if (!variantAppliesToQuery(variant, query)) continue
          inputs.add(variant.prefix + query.text)
        }
      }
    }
    inputsByProfile.set(profileId, [...inputs])
  }

  const vectors = new Map()
  const batches = []
  for (const profileId of profiles) {
    const catalog = catalogs.get(profileId)
    const digest = digests[catalog.model]
    const inputs = inputsByProfile.get(profileId)
    const missing = inputs.filter(input =>
      !vectors.has(replayCacheKey(catalog.model, digest, catalog.dimensions, input)))
    for (let index = 0; index < missing.length; index += batchSize) {
      const batch = missing.slice(index, index + batchSize)
      const started = performance.now()
      const res = await strictFetch(fetchImpl, catalog.baseUrl + '/embeddings', {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: catalog.model, input: batch }),
        signal: AbortSignal.timeout(120_000),
      })
      if (!res.ok) throw new Error('Ollama embedding batch HTTP ' + res.status)
      const body = await res.json()
      if (!Array.isArray(body?.data) || body.data.length !== batch.length) {
        throw new Error('Ollama embedding batch size mismatch')
      }
      const ordered = [...body.data].sort((a, b) => a.index - b.index)
      for (const [position, row] of ordered.entries()) {
        if (row?.index !== position) throw new Error('Ollama embedding batch index mismatch')
        validateEmbeddingVector(row.embedding, catalog.dimensions, `Replay batch ${profileId}`)
        vectors.set(replayCacheKey(catalog.model, digest, catalog.dimensions, batch[position]), row.embedding)
      }
      batches.push({
        profileId,
        model: catalog.model,
        digest,
        rawDimensions: catalog.dimensions,
        inputs: batch.length,
        ms: performance.now() - started,
      })
    }
  }

  const digestsAfter = {}
  for (const model of models) digestsAfter[model] = await fetchOllamaDigest(fetchImpl, model, identity)
  const changed = models.filter(model => digests[model] !== digestsAfter[model])
  if (changed.length) throw new Error('Ollama model digest changed during replay preparation: ' + changed.join(', '))

  return {
    vectors,
    digests,
    digestsAfter,
    batches,
    inputsRequested: [...inputsByProfile.values()].reduce((sum, inputs) => sum + inputs.length, 0),
    uniqueInputs: new Set([...inputsByProfile.values()].flat()).size,
    cachedVectors: vectors.size,
  }
}

function makeSession(host, id, cwd) {
  const background = {}
  const agent = {
    session: { id, header: { cwd } },
    ctx: {
      on(name, callback) {
        ;(background[name] ??= []).push(callback)
        return () => {
          const list = background[name] ?? []
          const index = list.indexOf(callback)
          if (index >= 0) list.splice(index, 1)
        }
      },
    },
  }
  host.emit('agent/created', { agent })
  return {
    agent,
    call(name, args) {
      return host.tools[name].execute(args, { agent })
    },
  }
}

function createRuntime({ root, backend, embedding, digest, replay, fetchImpl }) {
  const originalFetch = globalThis.fetch
  const realFetch = fetchImpl ?? originalFetch
  let embeddingCalls = 0
  let activeTiming = null
  let disposed = false
  const embeddingsUrl = embedding.baseUrl + '/embeddings'
  const tagsUrl = embedding.baseUrl.replace(/\/v1$/, '/api/tags')

  globalThis.fetch = async (url, init = {}) => {
    const target = String(url)
    if (backend === 'deterministic') {
      if (target !== embeddingsUrl) throw new Error('MEM-QUERY-01 deterministic backend blocked URL: ' + target)
      const request = JSON.parse(init.body ?? '{}')
      if (request.model !== embedding.model) throw new Error('MEM-QUERY-01 deterministic model mismatch')
      if (typeof request.input !== 'string') throw new Error('MEM-QUERY-01 deterministic input must be a string')
      const started = performance.now()
      const vector = deterministicEmbed(request.input, embedding.dimensions)
      const elapsed = performance.now() - started
      embeddingCalls++
      if (activeTiming) activeTiming.embeddingMs += elapsed
      return { ok: true, status: 200, json: async () => ({ data: [{ embedding: vector }] }) }
    }

    if (target === tagsUrl) {
      if (backend === 'ollama-replay') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ models: [{ name: embedding.model, model: embedding.model, digest }] }),
        }
      }
      const res = await realFetch(target, { ...init, redirect: 'error' })
      if (res?.redirected === true) throw new Error('MEM-QUERY-01 rejects redirects: ' + target)
      if (!res.ok) return { ok: false, status: res.status, json: async () => ({}) }
      const body = await res.json()
      return { ok: true, status: res.status, json: async () => body }
    }

    if (target !== embeddingsUrl) throw new Error('MEM-QUERY-01 real backend blocked URL: ' + target)
    const request = JSON.parse(init.body ?? '{}')
    if (request.model !== embedding.model) throw new Error('MEM-QUERY-01 embedding model mismatch')
    if (typeof request.input !== 'string') throw new Error('MEM-QUERY-01 embedding input must be a string')
    const started = performance.now()
    let vector
    if (backend === 'ollama-replay') {
      const key = replayCacheKey(embedding.model, digest, embedding.dimensions, request.input)
      vector = replay?.vectors?.get(key)
      if (!vector) {
        throw new Error('MEM-QUERY-01 replay cache miss for exact transformed input/model/digest/dimensions')
      }
    } else {
      const res = await realFetch(target, { ...init, redirect: 'error' })
      if (res?.redirected === true) throw new Error('MEM-QUERY-01 rejects redirects: ' + target)
      if (!res.ok) throw new Error('Embedding request failed (HTTP ' + res.status + ')')
      const body = await res.json()
      vector = body?.data?.[0]?.embedding
    }
    const elapsed = performance.now() - started
    embeddingCalls++
    if (activeTiming) activeTiming.embeddingMs += elapsed
    return { ok: true, status: 200, json: async () => ({ data: [{ embedding: vector }] }) }
  }

  const tools = {}
  const listeners = {}
  const disposers = []
  const ctx = {
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {}, context() {} },
    effect(fn) {
      const disposer = fn()
      if (disposer) disposers.push(disposer)
    },
    on(name, callback) {
      ;(listeners[name] ??= []).push(callback)
      return () => {
        const list = listeners[name] ?? []
        const index = list.indexOf(callback)
        if (index >= 0) list.splice(index, 1)
      }
    },
    inject() {},
    logger: { warn() {}, info() {}, debug() {} },
  }
  function dispose() {
    if (disposed) return
    disposed = true
    try {
      for (const disposer of disposers.reverse()) {
        try { disposer() } catch { /* dispose the remaining listeners and restore fetch */ }
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  }
  try {
    apply(ctx, { databasePath: join(root, 'memory.sqlite3'), embedding })
  } catch (error) {
    dispose()
    throw error
  }

  return {
    tools,
    emit(name, payload) {
      for (const listener of listeners[name] ?? []) listener(payload)
    },
    makeSession(id, cwd) {
      return makeSession({ tools, emit: (name, payload) => {
        for (const listener of listeners[name] ?? []) listener(payload)
      } }, id, cwd)
    },
    embeddingCalls() { return embeddingCalls },
    setActiveTiming(timing) { activeTiming = timing },
    dispose,
  }
}

function validateSearchResult(result, { expectedMode, strictFloor, allowedIds }) {
  if (!result || typeof result !== 'object') fail('invalid-result', 'memory_search returned no object')
  if (result.fallback) fail('fallback', 'memory_search reported keyword fallback')
  if (result.truncated) fail('truncated', 'memory_search reported a truncated result')
  if (result.mode !== expectedMode) fail('invalid-result', `expected mode ${expectedMode}, got ${result.mode}`)
  if (result.scopeResolution !== 'project') fail('unexpected-scope', `expected project scope, got ${result.scopeResolution}`)
  if (!Array.isArray(result.memories)) fail('invalid-result', 'memory_search memories must be an array')
  if (result.memories.length > 5) fail('invalid-result', 'memory_search returned more than five memories')
  const ids = []
  for (const memory of result.memories) {
    if (!memory || typeof memory.id !== 'string') fail('invalid-result', 'memory_search returned an invalid id')
    if (!allowedIds.has(memory.id)) fail('unexpected-scope', 'memory_search returned an id outside the fixture project')
    if (ids.includes(memory.id)) fail('invalid-result', 'memory_search returned duplicate ids')
    ids.push(memory.id)
    if (strictFloor !== undefined && (!Number.isFinite(memory.score) || memory.score < strictFloor)) {
      fail('invalid-result', `strict hybrid returned a score below ${strictFloor}`)
    }
  }
  return ids
}

export async function runFixtureEvaluation({
  corpus,
  backend = 'deterministic',
  profileId,
  variant,
  queries = corpus?.queries ?? [],
  fetchImpl = globalThis.fetch,
  replay = null,
  identity,
  includeDiagnostics = true,
  includeStrict = corpus?.split === 'development',
  strictFloors = STRICT_FLOORS,
} = {}) {
  if (!Object.hasOwn(BACKEND_EVIDENCE_CLASS, backend)) {
    throw new Error('Unknown MEM-QUERY-01 backend: ' + String(backend))
  }
  const catalog = getEmbeddingProfile(profileId)
  const embedding = effectiveEmbeddingConfig(backend, profileId, variant)
  const validation = validateCorpus(corpus)
  if (!validation.ok) {
    return {
      valid: false,
      invalidations: [{ code: 'corpus-invalid', message: validation.errors.join('; ') }],
      rows: [],
      documentEmbeddingCalls: null,
      digestBefore: null,
      digestAfter: null,
      evidenceClass: BACKEND_EVIDENCE_CLASS[backend],
      evaluatedQueryIds: [],
      profileId,
      backend,
      model: embedding.model,
      modelDigest: backend === 'deterministic' ? deterministicSyntheticDigest(embedding) : null,
      digestKind: backend === 'deterministic' ? 'synthetic' : 'provider',
      rawDimensions: embedding.dimensions,
      outputDimensions: embedding.outputDimensions,
      normalize: embedding.normalize,
      documentPrefix: embedding.documentPrefix,
      queryPrefix: embedding.queryPrefix,
      documentVectorRevision: backend === 'deterministic'
        ? vectorRevision(embedding, DETERMINISTIC_REVISION)
        : null,
      catalogModel: catalog.model,
    }
  }
  const selectedQueries = (Array.isArray(queries) ? queries : []).filter(query => variantAppliesToQuery(variant, query))
  const evaluatedQueryIds = selectedQueries.map(query => query.queryId)
  const root = mkdtempSync(join(tmpdir(), 'mem-query-01-'))
  let runtime
  let digestBefore = null
  let digestAfter = null
  const rows = []
  let documentEmbeddingCalls = null
  let documentCalls = 0

  try {
    if (backend === 'deterministic') {
      digestBefore = deterministicSyntheticDigest(embedding)
    } else if (backend === 'ollama-replay') {
      const expected = replay?.digests?.[embedding.model]
      if (!expected) fail('missing-fixture', 'replay cache has no digest for the profile model')
      const current = await fetchOllamaDigest(fetchImpl, embedding.model, identity)
      if (current !== expected) fail('digest-change', 'Ollama model digest differs from the prepared replay digest')
      digestBefore = current
    } else {
      digestBefore = await fetchOllamaDigest(fetchImpl, embedding.model, identity)
    }

    runtime = createRuntime({ root, backend, embedding, digest: digestBefore, replay, fetchImpl })
    const projectStates = new Map()

    for (const project of corpus.projects) {
      const cwd = join(root, project.fixtureProjectId)
      mkdirSync(cwd, { recursive: true })
      const writer = makeSession(runtime, `store:${project.fixtureProjectId}`, cwd)
      const reader = makeSession(runtime, `recall:${project.fixtureProjectId}`, cwd)
      const fixtureToSqlite = new Map()
      const sqliteToFixture = new Map()
      async function saveFixtureRecord(record, recordForSave) {
        const saved = await writer.call('memory_save', {
          content: record.text,
          scope: 'project',
          trigger: 'explicit',
          record: recordForSave,
        })
        if (!saved || saved.id === undefined || saved.id === null) {
          fail('missing-fixture', 'memory_save returned no id for ' + record.fixtureId)
        }
        if (saved.action && saved.action !== 'created') {
          fail('missing-fixture', `memory_save did not create fixture ${record.fixtureId}: ${saved.action}`)
        }
        const id = normalizeIdValue(saved.id)
        if (sqliteToFixture.has(id)) fail('missing-fixture', 'memory_save reused an id for ' + record.fixtureId)
        fixtureToSqlite.set(record.fixtureId, id)
        sqliteToFixture.set(id, record.fixtureId)
      }
      const independent = project.records.filter(record =>
        !(Array.isArray(record.record?.sources) && record.record.sources.length > 0))
      const dependent = project.records.filter(record =>
        Array.isArray(record.record?.sources) && record.record.sources.length > 0)
      for (const record of independent) await saveFixtureRecord(record, record.record)
      for (const record of dependent) {
        const sources = record.record.sources.map(source => {
          const id = fixtureToSqlite.get(source.id)
          if (!id) {
            fail('missing-fixture', `summary source ${source.id} was not saved for ${record.fixtureId}`)
          }
          return { ...source, id }
        })
        await saveFixtureRecord(record, { ...record.record, sources })
      }
      projectStates.set(project.fixtureProjectId, { reader, fixtureToSqlite, sqliteToFixture })
    }

    documentCalls = runtime.embeddingCalls()
    documentEmbeddingCalls = documentCalls

    async function search(state, args, expectedMode, strictFloor) {
      const timing = { embeddingMs: 0 }
      const beforeCalls = runtime.embeddingCalls()
      const started = performance.now()
      runtime.setActiveTiming(timing)
      let result
      try {
        result = await state.reader.call('memory_search', args)
      } catch (error) {
        fail('provider-error', error?.message ?? String(error))
      } finally {
        runtime.setActiveTiming(null)
      }
      const ended = performance.now()
      const afterCalls = runtime.embeddingCalls()
      const ids = validateSearchResult(result, {
        expectedMode,
        strictFloor,
        allowedIds: new Set(state.sqliteToFixture.keys()),
      })
      return {
        returnedIds: ids.map(id => state.sqliteToFixture.get(id)),
        returnedCount: result.returnedCount,
        estimatedReturnedTokens: result.estimatedReturnedTokens,
        queryEmbeddings: afterCalls - beforeCalls,
        timings: {
          endToEndMs: ended - started,
          embeddingMs: timing.embeddingMs,
          outsideEmbeddingMs: Math.max(0, ended - started - timing.embeddingMs),
        },
      }
    }

    for (const query of selectedQueries) {
      const state = projectStates.get(query.projectId)
      if (!state) fail('missing-fixture', 'query project missing: ' + query.projectId)
      for (const id of [...query.relevantIds, ...query.answerIds]) {
        if (!state.fixtureToSqlite.has(id)) {
          fail('missing-fixture', `query ${query.queryId} references a missing fixture: ${id}`)
        }
      }
      const primary = await search(state, {
        query: query.text,
        mode: 'hybrid',
        scope: 'project',
        limit: 5,
      }, 'hybrid', undefined)
      const row = {
        queryId: query.queryId,
        scenarioId: query.scenarioId,
        projectId: query.projectId,
        direction: query.direction,
        queryLanguage: query.queryLanguage,
        documentLanguage: query.documentLanguage,
        memoryType: query.memoryType,
        queryStyle: query.queryStyle,
        explicitPurpose: query.explicitPurpose,
        absentKind: query.absentKind,
        relevantIds: [...query.relevantIds],
        answerIds: [...query.answerIds],
        primary,
        keyword: null,
        semantic: null,
        strict: {},
      }
      if (includeDiagnostics) {
        row.keyword = await search(state, {
          query: query.text,
          mode: 'keyword',
          scope: 'project',
          limit: 5,
        }, 'keyword', undefined)
        row.semantic = await search(state, {
          query: query.text,
          mode: 'semantic',
          scope: 'project',
          limit: 5,
        }, 'semantic', undefined)
      }
      if (includeStrict) {
        for (const floor of strictFloors) {
          row.strict[String(floor)] = await search(state, {
            query: query.text,
            mode: 'hybrid',
            scope: 'project',
            limit: 5,
            strictHybrid: true,
            minScore: floor,
          }, 'hybrid', floor)
        }
      }
      rows.push(row)
    }

    if (backend === 'deterministic') {
      digestAfter = digestBefore
    } else {
      digestAfter = await fetchOllamaDigest(fetchImpl, embedding.model, identity)
      if (digestAfter !== digestBefore) {
        fail('digest-change', 'Ollama model digest changed during the run')
      }
    }

    return {
      valid: true,
      invalidations: [],
      rows,
      documentEmbeddingCalls,
      digestBefore,
      digestAfter,
      evidenceClass: BACKEND_EVIDENCE_CLASS[backend],
      evaluatedQueryIds,
      profileId,
      backend,
      model: embedding.model,
      modelDigest: digestBefore,
      digestKind: backend === 'deterministic' ? 'synthetic' : 'provider',
      rawDimensions: embedding.dimensions,
      outputDimensions: embedding.outputDimensions,
      normalize: embedding.normalize,
      documentPrefix: embedding.documentPrefix,
      queryPrefix: embedding.queryPrefix,
      documentVectorRevision: backend === 'deterministic'
        ? vectorRevision(embedding, DETERMINISTIC_REVISION)
        : vectorRevision(embedding, digestBefore),
      catalogModel: catalog.model,
    }
  } catch (error) {
    const code = error instanceof QueryInstructionEvaluationError ? error.code : 'provider-error'
    return {
      valid: false,
      invalidations: [{ code, message: error?.message ?? String(error) }],
      rows: [],
      documentEmbeddingCalls: null,
      digestBefore,
      digestAfter,
      evidenceClass: BACKEND_EVIDENCE_CLASS[backend] ?? 'unknown',
      evaluatedQueryIds,
      profileId,
      backend,
      model: embedding.model,
      modelDigest: digestBefore,
      digestKind: backend === 'deterministic' ? 'synthetic' : 'provider',
      rawDimensions: embedding.dimensions,
      outputDimensions: embedding.outputDimensions,
      normalize: embedding.normalize,
      documentPrefix: embedding.documentPrefix,
      queryPrefix: embedding.queryPrefix,
      documentVectorRevision: backend === 'deterministic'
        ? vectorRevision(embedding, DETERMINISTIC_REVISION)
        : null,
      catalogModel: catalog.model,
    }
  } finally {
    try {
      runtime?.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
}
