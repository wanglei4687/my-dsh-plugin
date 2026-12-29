export const KNOWLEDGE_LAYERS = Object.freeze(['working', 'task', 'project', 'personal', 'experience'])

const ZERO_VECTOR = Buffer.from(Float32Array.from([0, 0]).buffer)

function knowledgeError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function copy(value) {
  return value == null ? value : structuredClone(value)
}

function pinned(value) {
  return value === true || value === 1
}

function throwIfCancelled(request) {
  if (!request.signal?.aborted) return
  const error = new Error('Memory knowledge operation cancelled')
  error.name = 'AbortError'
  error.code = 'ABORT_ERR'
  throw error
}

function text(value, name, max = 512) {
  if (typeof value !== 'string' || !value.trim()) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `${name} must be a non-empty string`)
  const normalized = value.normalize('NFC').trim()
  if ([...normalized].length > max) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `${name} must be at most ${max} characters`)
  return normalized
}

function optionalNumber(value, name) {
  if (value == null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `${name} must be null or a finite number from 0 to 1`)
  }
  return value
}

function optionalSensitivity(value) {
  if (value == null) return null
  return text(String(value), 'sensitivity', 64)
}

function normalizeTags(value, taskId = null) {
  if (value == null) value = []
  if (!Array.isArray(value)) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'tags must be an array')
  const tags = [...new Set(value.map(tag => text(tag, 'tag', 64)))]
  if (taskId != null && !tags.includes(`task:${taskId}`)) tags.push(`task:${taskId}`)
  return tags
}

function normalizeLayer(value) {
  if (!KNOWLEDGE_LAYERS.includes(value)) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `layer must be one of ${KNOWLEDGE_LAYERS.join(', ')}`)
  return value
}

function normalizeScope(request, layer) {
  const nested = request.scope && typeof request.scope === 'object' && !Array.isArray(request.scope) ? request.scope : {}
  const project = request.project ?? nested.project ?? {}
  const ownerValues = [request.owner, request.ownerId, request.ownerKey, nested.owner, nested.ownerId, nested.ownerKey]
    .filter(value => value != null)
  if (!ownerValues.length) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'scope.owner is required')
  const owners = ownerValues.map(value => text(value, 'owner', 256))
  if (owners.some(value => value !== owners[0])) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'owner, ownerId and ownerKey must identify the same owner')
  }
  const owner = owners[0]
  const projectKey = request.projectKey ?? nested.projectKey ?? project?.key ?? null
  const projectPath = request.projectPath ?? nested.projectPath ?? project?.path ?? null
  const sessionId = request.sessionId ?? nested.sessionId ?? null
  const taskId = request.taskId ?? nested.taskId ?? null
  if (layer === 'working' && (typeof sessionId !== 'string' || !sessionId.trim())) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'working scope requires sessionId')
  }
  if (layer === 'project' && (typeof projectKey !== 'string' || !projectKey.trim())) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'project scope requires projectKey')
  }
  if (layer === 'task' && (typeof taskId !== 'string' || !taskId.trim())) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'task scope requires taskId')
  }
  if ((layer === 'personal' || layer === 'experience') && projectKey != null) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `${layer} scope is owner-global`)
  }
  return {
    layer,
    owner,
    ownerId: owner,
    ownerKey: owner,
    projectKey: projectKey == null ? null : text(String(projectKey), 'projectKey', 256),
    projectPath: projectPath == null ? null : String(projectPath),
    sessionId: sessionId == null ? null : text(String(sessionId), 'sessionId', 256),
    taskId: taskId == null ? null : text(String(taskId), 'taskId', 256),
    localOnly: localOnlyRequest(request),
  }
}

function requestOf(value, patch, contentName = false) {
  if (typeof value === 'string') return { ...patch, ...(contentName ? { content: value } : { query: value }) }
  if ((typeof value === 'string' || typeof value === 'number') && !contentName) return { ...patch, id: String(value) }
  return value ?? {}
}

function asVector(value) {
  if (Buffer.isBuffer(value)) return value
  if (Array.isArray(value)) return Buffer.from(Float32Array.from(value).buffer)
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  throw knowledgeError('ERR_MEMORY_KNOWLEDGE_EMBEDDING', 'embedding must be a number array, Buffer, ArrayBuffer or typed array')
}

function normalizeEffective(request) {
  const validity = request.validity ?? {}
  const effective = request.effective ?? validity.effective ??
    (validity.from != null ? { from: validity.from, to: validity.to ?? null } : null)
  if (effective == null) return null
  const from = new Date(effective.from)
  const to = effective.to == null ? null : new Date(effective.to)
  if (!Number.isFinite(from.getTime()) || (to && !Number.isFinite(to.getTime())) || (to && !(from < to))) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'validity effective interval must contain valid from < to dates')
  }
  return { from: from.toISOString(), to: to?.toISOString() ?? null }
}

function normalizeOccurrence(request) {
  const occurrence = request.provenance?.occurrence ?? request.occurrence ?? null
  if (occurrence == null) return null
  if (typeof occurrence !== 'object' || Array.isArray(occurrence)) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'provenance.occurrence must be an object')
  }
  const sourceId = occurrence.sourceId ?? occurrence.messageId ?? occurrence.toolResultId ?? null
  const sourceKind = occurrence.sourceKind ?? (occurrence.messageId != null ? 'message' : occurrence.toolResultId != null ? 'tool_result' : null)
  const occurredAt = occurrence.occurredAt == null ? null : new Date(occurrence.occurredAt)
  if (occurredAt && !Number.isFinite(occurredAt.getTime())) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'occurrence.occurredAt must be a valid date')
  }
  if (sourceId != null && sourceKind == null) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'occurrence.sourceKind is required with sourceId')
  if ((occurrence.messageId != null || occurrence.toolResultId != null) && !occurrence.sessionId) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'host occurrence provenance requires sessionId')
  }
  if (sourceId == null && occurredAt == null) return null
  return {
    sourceKind,
    sourceId: sourceId == null ? null : String(sourceId),
    sessionId: occurrence.sessionId == null ? null : String(occurrence.sessionId),
    occurredAt: occurredAt?.toISOString() ?? null,
  }
}

function normalizeSources(request, existing = null) {
  const relationships = request.relationships ?? existing?.relationships
  const sources = Array.isArray(relationships) ? relationships : relationships?.sources
  if (sources == null) return null
  if (!Array.isArray(sources)) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'relationships.sources must be an array')
  return sources.map(source => {
    if (!source || source.id == null || !['supports', 'contradicts'].includes(source.relation)) {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'each relationship source requires id and supports/contradicts relation')
    }
    return { id: String(source.id), relation: source.relation }
  })
}

function typedRecord(request, layer, scope, tags, existing = null) {
  const kind = layer === 'task' ? 'task' : layer === 'experience' ? 'experience' :
    request.kind ?? existing?.kind ?? (request.key != null || existing?.recordKey != null ? 'directive' : 'fact')
  const key = request.key !== undefined ? request.key : existing?.recordKey ?? null
  const value = request.value !== undefined ? request.value : existing?.recordValue ?? (key != null ? request.content : null)
  if (!['task', 'experience', 'fact', 'directive'].includes(kind)) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'knowledge records support task, experience, fact and directive kinds')
  }
  if ((layer === 'project' || layer === 'personal') && !['fact', 'directive'].includes(kind)) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `${layer} records must be fact or directive kinds`)
  }
  if (kind === 'directive' && (key == null || value == null)) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'a directive requires key and value')
  }
  if ((kind === 'task' || kind === 'experience') && (key != null || value != null)) {
    throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', `${kind} records do not support key/value`)
  }
  const occurrence = normalizeOccurrence(request)
  return {
    kind,
    key: key == null ? null : text(String(key), 'key', 128),
    value: value == null ? null : text(String(value), 'value', 512),
    pinned: request.pinned !== undefined ? request.pinned === true : pinned(existing?.pinned),
    pinnedSpecified: request.pinned !== undefined,
    effective: normalizeEffective(request),
    sources: normalizeSources(request, existing),
    entities: request.entities ?? request.provenance?.entities ?? null,
    occurrence,
  }
}

function sourceOf(request, existing = null) {
  const source = request.source
  const sourceObject = source && typeof source === 'object' ? source : {}
  return {
    sourceType: request.sourceType ?? sourceObject.type ?? (typeof source === 'string' ? source : null) ?? existing?.sourceType ?? existing?.source ?? existing?.provenance?.sourceType ?? 'explicit',
    messageId: request.sourceMessageId ?? sourceObject.messageId ?? request.provenance?.sourceMessageId ?? existing?.sourceMessageId ?? existing?.provenance?.sourceMessageId ?? null,
  }
}

function isCurrent(record, now) {
  const validity = record.validity
  if (validity.archivedAt || (validity.expiresAt && validity.expiresAt <= now)) return false
  return validity.intervals.length === 0 || validity.intervals.some(interval =>
    interval.from <= now && (interval.to == null || interval.to > now))
}

function inLayer(row, layer, scope) {
  if (layer === 'task') return row.kind === 'task' && row.taskId === scope.taskId
  if (row.taskId != null) return false
  if (layer === 'experience') return row.kind === 'experience'
  return row.kind !== 'task' && row.kind !== 'experience'
}

function inSession(row, scope) {
  return scope.sessionId == null || row.sessionId === scope.sessionId
}

function durableRecord(row, layer, scope, retrieval = null, action = null) {
  const pinEligible = row.kind === 'directive'
  const record = {
    id: String(row.id),
    layer,
    scope: row.projectKey == null ? 'global' : 'project',
    kind: row.kind ?? null,
    recordKey: row.recordKey ?? null,
    recordValue: row.recordValue ?? null,
    pinEligible,
    pinIneligibleReason: pinEligible ? null : 'only-directive-records-support-pinning',
    content: row.content,
    source: row.sourceType ?? 'unknown',
    provenance: {
      sourceType: row.sourceType ?? null,
      sourceMessageId: row.sourceMessageId ?? null,
      sessionId: row.sessionId ?? null,
      occurrences: copy(row.occurrences ?? []),
      entities: copy(row.entities ?? []),
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    validity: {
      expiresAt: row.expiresAt ?? null,
      archivedAt: row.archivedAt ?? null,
      intervals: copy(row.intervals ?? []),
    },
    confidence: row.confidence ?? null,
    importance: row.importance ?? null,
    sensitivity: row.sensitivity ?? null,
    relationships: copy(row.relationships ?? { sources: [], derived: [] }),
    tags: copy(row.tags),
    supersedes: row.supersedesId ?? null,
    access: {
      owner: scope.owner,
      ownerId: scope.ownerId,
      projectKey: row.projectKey ?? null,
      sessionId: row.sessionId ?? null,
      taskId: row.taskId ?? null,
      pinned: row.pinned === true,
      pinEligible,
      lineageId: row.lineageId ?? String(row.id),
    },
    retrievalEvidence: retrieval ? {
      score: retrieval.score ?? null,
      matchedBy: copy(retrieval.matchedBy ?? []),
      rrfScore: retrieval.rrfScore ?? null,
      mode: retrieval.mode,
      fallback: retrieval.fallback === true,
      ...(retrieval.fallbackReason ? { fallbackReason: retrieval.fallbackReason } : {}),
    } : null,
    untrusted: true,
  }
  if (action) record.action = action
  return record
}

function searchResults(records, mode, fallback = false, fallbackReason = null) {
  Object.defineProperties(records, {
    records: { value: records },
    mode: { value: mode },
    fallback: { value: fallback },
    fallbackReason: { value: fallbackReason },
  })
  return records
}

const LOCALITY_VALUES = new Set(['local', 'remote', 'unknown'])

function localityValue(value) {
  return LOCALITY_VALUES.has(value) ? value : 'unknown'
}

function normalizeLocality(value) {
  return Object.freeze({
    storage: localityValue(value?.storage),
    retrieval: localityValue(value?.retrieval),
    embedding: localityValue(value?.embedding),
    modelInference: localityValue(value?.modelInference),
  })
}

function localOnlyRequest(request) {
  const scope = request.scope && typeof request.scope === 'object' ? request.scope : {}
  const scopeName = typeof request.scope === 'string' ? request.scope : null
  return request.localOnly === true || request.private === true || request.accessScope === 'private' ||
    request.accessScope === 'local-only' || request.visibility === 'private' || request.sensitivity === 'private' ||
    scopeName === 'private' || scopeName === 'local-only' || scope.localOnly === true ||
    scope.accessScope === 'private' || scope.accessScope === 'local-only' || scope.visibility === 'private' || scope.sensitivity === 'private'
}

export function createKnowledgeService({ store, embedQuery, embedDocument, authorize, clock = () => new Date(), locality: suppliedLocality } = {}) {
  if (!store || typeof store.save !== 'function' || typeof store.search !== 'function' ||
      typeof store.get !== 'function' || typeof store.listHistory !== 'function') {
    throw new Error('createKnowledgeService requires a versioned memory store')
  }
  const working = new Map()
  const locality = normalizeLocality(suppliedLocality)
  const disclosureAuthorization = typeof authorize === 'function' ? 'begin-disclose' : 'unavailable'
  let closed = false
  let nextWorkingId = 1

  function requireLocalRetrieval(scope) {
    if (scope.localOnly && (locality.storage !== 'local' || locality.retrieval !== 'local')) {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_LOCALITY', 'Local-only Memory requires proven local storage and retrieval')
    }
  }

  function localEmbedding(scope) {
    return !scope.localOnly || (locality.embedding === 'local' && locality.modelInference === 'local')
  }

  function now() {
    const value = typeof clock === 'function' ? clock() : new Date(clock)
    const date = value instanceof Date ? value : new Date(value)
    if (!Number.isFinite(date.getTime())) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_CLOCK', 'clock must return a valid date')
    return date.toISOString()
  }

  async function check(phase, operation, scope, record) {
    if (closed) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_DISPOSED', 'Memory knowledge service is disposed')
    if (typeof authorize !== 'function') throw knowledgeError('ERR_MEMORY_KNOWLEDGE_AUTH_UNAVAILABLE', 'Memory knowledge authorization is unavailable')
    let decision
    try {
      decision = await authorize({ phase, operation, scope: copy(scope), ...(record ? { record: copy(record) } : {}) })
    } catch (cause) {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_DENIED', 'Memory knowledge authorization failed')
    }
    if (decision !== true) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_DENIED', `Memory knowledge ${operation} denied`)
  }

  async function revalidateScope(request, layer, scope) {
    throwIfCancelled(request)
    if (typeof request.refreshScope !== 'function') return
    try {
      const refreshed = await request.refreshScope()
      throwIfCancelled(request)
      const freshScope = normalizeScope({ ...refreshed, layer }, layer)
      if (JSON.stringify(freshScope) !== JSON.stringify(scope)) throw new Error('scope changed')
    } catch (error) {
      if (request.signal?.aborted) throwIfCancelled(request)
      if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_STALE', 'Memory knowledge scope changed during retrieval')
    }
  }

  function sessionRecords(scope, create = false) {
    const key = JSON.stringify([scope.owner, scope.projectKey, scope.taskId, scope.sessionId])
    let records = working.get(key)
    if (!records && create) {
      records = new Map()
      working.set(key, records)
    }
    return records ?? new Map()
  }

  function workingRecord(request, scope, existing = null) {
    const at = now()
    const id = `working:${nextWorkingId++}`
    const source = sourceOf(request, existing)
    const validity = request.validity ?? {}
    const intervals = normalizeEffective(request)
    const sources = normalizeSources(request, existing)
    const relationships = sources ? {
      sources: copy(sources),
      derived: copy(request.relationships?.derived ?? existing?.relationships?.derived ?? []),
    } : copy(existing?.relationships ?? { sources: [], derived: [] })
    return {
      id,
      layer: 'working',
      scope: 'session',
      kind: 'working',
      recordKey: null,
      recordValue: null,
      pinEligible: true,
      pinIneligibleReason: null,
      content: request.content !== undefined ? text(request.content, 'content') : existing.content,
      source: source.sourceType,
      provenance: {
        sourceType: source.sourceType,
        sourceMessageId: source.messageId,
        sessionId: scope.sessionId,
        occurrences: copy(request.provenance?.occurrences ?? existing?.provenance.occurrences ?? []),
        entities: copy(request.entities ?? request.provenance?.entities ?? existing?.provenance.entities ?? []),
      },
      createdAt: at,
      updatedAt: at,
      validity: {
        expiresAt: validity.expiresAt ?? existing?.validity.expiresAt ?? null,
        archivedAt: null,
        intervals: intervals ? [intervals] : copy(existing?.validity.intervals ?? []),
      },
      confidence: request.confidence !== undefined ? optionalNumber(request.confidence, 'confidence') : existing?.confidence ?? null,
      importance: request.importance !== undefined ? optionalNumber(request.importance, 'importance') : existing?.importance ?? null,
      sensitivity: request.sensitivity !== undefined ? optionalSensitivity(request.sensitivity) : existing?.sensitivity ?? null,
      relationships: copy(relationships),
      tags: normalizeTags(request.tags ?? existing?.tags),
      supersedes: existing?.id ?? null,
      access: {
        owner: scope.owner,
        ownerId: scope.ownerId,
        projectKey: scope.projectKey,
        sessionId: scope.sessionId,
        taskId: scope.taskId,
        pinned: request.pinned !== undefined ? request.pinned === true : existing?.access.pinned ?? false,
        pinEligible: true,
        lineageId: existing?.access.lineageId ?? id,
      },
      retrievalEvidence: null,
      untrusted: true,
    }
  }

  function findWorking(id, scope) {
    return sessionRecords(scope).get(String(id)) ?? null
  }

  async function writeWorking(request, scope, existing = null) {
    const records = sessionRecords(scope, true)
    if (!existing && request.supersedesId != null) existing = findWorking(request.supersedesId, scope)
    if (!existing && request.supersedesId == null) {
      const duplicate = [...records.values()].find(record => isCurrent(record, now()) && record.content === request.content?.normalize('NFC').trim())
      if (duplicate) return { ...copy(duplicate), action: 'reused' }
    }
    const record = workingRecord(request, scope, existing)
    if (existing) {
      const previous = records.get(existing.id)
      if (!previous) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', `Memory #${existing.id} not found`)
      previous.validity.archivedAt = now()
      previous.updatedAt = now()
    }
    records.set(record.id, record)
    return { ...copy(record), action: existing ? 'superseded' : 'created' }
  }

  async function writeDurable(request, scope, operation, existing = null) {
    const content = request.content !== undefined ? text(request.content, 'content') : existing.content
    const tags = normalizeTags(request.tags ?? existing?.tags, scope.taskId)
    const record = typedRecord({ ...request, content }, scope.layer, scope, tags, existing)
    const needsPin = record.pinned || pinned(existing?.pinned)
    if (needsPin) await check('begin', 'pin', scope, existing ? durableRecord(existing, scope.layer, scope) : null)
    let embedding = ZERO_VECTOR
    if (typeof embedDocument === 'function' && localEmbedding(scope)) embedding = asVector(await embedDocument(content))
    await check('disclose', operation, scope, existing ? durableRecord(existing, scope.layer, scope) : null)
    if (needsPin) await check('disclose', 'pin', scope, existing ? durableRecord(existing, scope.layer, scope) : null)
    let pinPermit = false
    const checkPin = () => {
      if (!pinPermit) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_DENIED', 'Memory knowledge pin authorization required')
    }
    pinPermit = needsPin
    const validity = request.validity ?? {}
    const { sourceType, messageId } = sourceOf(request, existing)
    const project = scope.projectKey == null ? null : { key: scope.projectKey, path: scope.projectPath ?? '' }
    const result = store.save(content, tags, embedding, project, scope.sessionId,
      validity.expiresAt !== undefined ? validity.expiresAt : existing?.expiresAt ?? null, {
        sourceType,
        messageId,
        supersedesId: existing?.id ?? request.supersedesId ?? null,
        record,
        checkPin,
        confidence: request.confidence !== undefined ? optionalNumber(request.confidence, 'confidence') : existing?.confidence ?? null,
        importance: request.importance !== undefined ? optionalNumber(request.importance, 'importance') : existing?.importance ?? null,
        sensitivity: request.sensitivity !== undefined ? optionalSensitivity(request.sensitivity) : existing?.sensitivity ?? null,
        ownerKey: scope.owner,
        taskId: scope.layer === 'task' ? scope.taskId : null,
      })
    if (result.status !== 'stored') return result
    const row = store.get(result.id, scope.projectKey, scope.owner)
    if (!row) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', 'Saved memory could not be reloaded in its exact scope')
    return durableRecord(row, scope.layer, scope, null, result.action)
  }

  async function save(value, patch = {}) {
    const request = requestOf(value, patch, true)
    const layer = normalizeLayer(request.layer)
    const scope = normalizeScope(request, layer)
    await check('begin', 'save', scope)
    if (layer === 'working') return writeWorking(request, scope)
    requireLocalRetrieval(scope)
    return writeDurable(request, scope, 'save')
  }

  async function retrieve(operation, value, patch = {}) {
    const request = requestOf(value, patch)
    throwIfCancelled(request)
    const layer = normalizeLayer(request.layer)
    const scope = normalizeScope(request, layer)
    await check('begin', operation, scope)
    throwIfCancelled(request)
    const at = now()
    if (request.id != null) {
      let record = null
      if (layer === 'working') {
        const row = findWorking(request.id, scope)
        if (row && isCurrent(row, at)) record = copy(row)
      } else {
        requireLocalRetrieval(scope)
        const row = store.get(request.id, scope.projectKey, scope.owner)
        if (row && inLayer(row, layer, scope) && inSession(row, scope)) {
          const candidate = durableRecord(row, layer, scope)
          if (isCurrent(candidate, at)) record = candidate
        }
      }
      await revalidateScope(request, layer, scope)
      await check('disclose', operation, scope, record)
      throwIfCancelled(request)
      return searchResults(record ? [record] : [], 'exact', false)
    }
    const query = text(request.query, 'query')
    const limit = request.limit ?? 5
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'limit must be an integer from 1 to 100')
    }
    if (layer === 'working') {
      const normalized = query.toLocaleLowerCase()
      const terms = normalized.split(/\s+/).filter(Boolean)
      const rows = [...sessionRecords(scope).values()]
        .filter(record => isCurrent(record, at) && terms.some(term => record.content.toLocaleLowerCase().includes(term) || record.tags.some(tag => tag.toLocaleLowerCase().includes(term))))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
        .slice(0, limit)
        .map(record => ({ ...copy(record), retrievalEvidence: { score: null, matchedBy: ['keyword'], rrfScore: null, mode: 'keyword', fallback: false } }))
      await revalidateScope(request, layer, scope)
      await check('disclose', operation, scope)
      throwIfCancelled(request)
      return searchResults(rows, 'keyword')
    }
    requireLocalRetrieval(scope)
    let mode = request.mode ?? (typeof embedQuery === 'function' ? 'hybrid' : 'keyword')
    if (!['keyword', 'hybrid', 'semantic'].includes(mode)) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'invalid search mode')
    let vector = null
    let fallback = false
    let fallbackReason = null
    const localOnly = scope.localOnly
    const localSemantic = localEmbedding(scope)
    if (mode !== 'keyword' && localOnly && !localSemantic) {
      mode = 'keyword'
      fallback = true
      fallbackReason = 'embedding-locality-unproven'
    }
    if (mode !== 'keyword') {
      if (typeof embedQuery !== 'function') {
        mode = 'keyword'
        fallback = true
        fallbackReason = 'embedding-unavailable'
      } else {
        try {
          vector = asVector(await embedQuery(query))
        } catch {
          mode = 'keyword'
          fallback = true
          fallbackReason = 'embedding-failed'
          vector = null
        }
      }
    }
    const kind = layer === 'task' ? 'task' : layer === 'experience' ? 'experience' : null
    const rows = store.search({
      query,
      scope: scope.projectKey == null ? 'global' : 'project',
      key: scope.projectKey,
      mode,
      limit: 100,
      minScore: request.minScore ?? 0.3,
      strictHybrid: mode === 'hybrid' && request.strictHybrid === true,
      vector,
      archived: false,
      kind,
      ownerKey: scope.owner,
      taskId: layer === 'task' ? scope.taskId : null,
      sessionId: scope.sessionId,
    })
    const records = []
    for (const hit of rows) {
      const row = store.get(hit.id, scope.projectKey, scope.owner)
      if (!row || !inLayer(row, layer, scope) || !inSession(row, scope)) continue
      const record = durableRecord(row, layer, scope, { ...hit, mode, fallback, fallbackReason })
      if (!isCurrent(record, at)) continue
      records.push(record)
      if (records.length >= limit) break
    }
    await revalidateScope(request, layer, scope)
    await check('disclose', operation, scope)
    throwIfCancelled(request)
    return searchResults(records, mode, fallback, fallbackReason)
  }

  function mutationId(value) {
    if (value == null) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_ARGUMENT', 'id is required')
    return text(String(value), 'id', 256)
  }

  function durableMutationTarget(request, layer, scope) {
    const id = mutationId(request.id)
    requireLocalRetrieval(scope)
    const row = store.get(id, scope.projectKey, scope.owner)
    if (!row) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', `Memory #${id} not found`)
    if (!inLayer(row, layer, scope)) {
      const code = layer === 'task' && row.kind === 'task' ? 'ERR_MEMORY_KNOWLEDGE_SCOPE_MISMATCH' : 'ERR_MEMORY_KNOWLEDGE_LAYER_MISMATCH'
      throw knowledgeError(code, `Memory #${id} does not belong to the requested ${layer} scope`)
    }
    if (scope.sessionId != null && row.sessionId !== scope.sessionId) {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_SCOPE_MISMATCH', `Memory #${id} does not belong to the requested session`)
    }
    if (request.kind !== undefined && request.kind !== (row.kind ?? null)) {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_KIND_MISMATCH', `Memory #${id} kind cannot be changed`)
    }
    return row
  }

  async function update(value, patch = {}) {
    const request = typeof value === 'object' && value !== null ? value : { ...patch, id: value }
    const layer = normalizeLayer(request.layer)
    const scope = normalizeScope(request, layer)
    const id = mutationId(request.id)
    const existing = layer === 'working' ? findWorking(id, scope) : durableMutationTarget(request, layer, scope)
    if (!existing) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', `Memory #${id} not found`)
    if (layer === 'working' && request.kind !== undefined && request.kind !== 'working') {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_KIND_MISMATCH', `Memory #${id} kind cannot be changed`)
    }
    const authorizedRecord = layer === 'working' ? copy(existing) : durableRecord(existing, layer, scope)
    await check('begin', 'update', scope, authorizedRecord)
    if (layer === 'working') return writeWorking(request, scope, existing)
    return writeDurable(request, scope, 'update', existing)
  }

  async function remove(value, patch = {}) {
    const request = typeof value === 'object' && value !== null ? value : { ...patch, id: value }
    const layer = normalizeLayer(request.layer)
    const scope = normalizeScope(request, layer)
    const id = mutationId(request.id)
    if (layer === 'working') {
      const record = findWorking(id, scope)
      if (!record) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', `Memory #${id} not found`)
      await check('begin', 'remove', scope, record)
      sessionRecords(scope).delete(id)
      return { deleted: true }
    }
    const target = durableMutationTarget(request, layer, scope)
    const authorizedRecord = durableRecord(target, layer, scope)
    await check('begin', 'remove', scope, authorizedRecord)
    const targetPinned = pinned(target.pinned)
    if (targetPinned) await check('begin', 'pin', scope, authorizedRecord)
    let pinPermit = targetPinned
    const checkPin = () => {
      if (!pinPermit) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_DENIED', 'Memory knowledge pin authorization required')
    }
    try {
      return store.remove(id, scope.projectKey, checkPin, scope.owner)
    } finally {
      pinPermit = false
    }
  }

  async function setPinned(pinned, value, patch = {}) {
    const operation = pinned ? 'pin' : 'unpin'
    const request = typeof value === 'object' && value !== null ? value : { ...patch, id: value }
    const layer = normalizeLayer(request.layer)
    const scope = normalizeScope(request, layer)
    const id = mutationId(request.id)
    if (layer === 'working') {
      const record = findWorking(id, scope)
      if (!record) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', `Memory #${id} not found`)
      await check('begin', operation, scope, record)
      record.access.pinned = pinned
      record.updatedAt = now()
      return copy(record)
    }
    const target = durableMutationTarget(request, layer, scope)
    if (target.kind !== 'directive') {
      throw knowledgeError('ERR_MEMORY_KNOWLEDGE_PIN_INELIGIBLE', 'Only directive records support durable pinning')
    }
    const authorizedRecord = durableRecord(target, layer, scope)
    await check('begin', operation, scope, authorizedRecord)
    let pinPermit = true
    const checkPin = () => {
      if (!pinPermit) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_DENIED', 'Memory knowledge pin authorization required')
    }
    try {
      store.updatePin(id, scope.projectKey, pinned, checkPin, scope.owner)
    } finally {
      pinPermit = false
    }
    const row = store.get(id, scope.projectKey, scope.owner)
    if (!row) throw knowledgeError('ERR_MEMORY_KNOWLEDGE_NOT_FOUND', `Memory #${id} not found after pinning`)
    return durableRecord(row, layer, scope)
  }

  async function history(value, patch = {}) {
    const request = typeof value === 'object' && value !== null ? value : { ...patch, id: value }
    const layer = normalizeLayer(request.layer)
    const scope = normalizeScope(request, layer)
    await check('begin', 'history', scope)
    let records
    if (layer === 'working') {
      const target = findWorking(request.id, scope)
      records = target ? [...sessionRecords(scope).values()]
        .filter(record => record.access.lineageId === target.access.lineageId)
        .sort((a, b) => Number(a.id.split(':').at(-1)) - Number(b.id.split(':').at(-1)))
        .map(copy) : []
    } else {
      requireLocalRetrieval(scope)
      records = store.listHistory(request.id, scope.projectKey, scope.owner)
        .filter(row => inLayer(row, layer, scope) && inSession(row, scope))
        .map(row => durableRecord(row, layer, scope))
    }
    await check('disclose', 'history', scope)
    return records
  }

  return {
    locality,
    disclosureAuthorization,
    save,
    search: (value, patch) => retrieve('search', value, patch),
    recall: (value, patch) => retrieve('recall', value, patch),
    update,
    remove,
    pin: (value, patch) => setPinned(true, value, patch),
    unpin: (value, patch) => setPinned(false, value, patch),
    history,
    dispose() {
      closed = true
      working.clear()
    },
  }
}
