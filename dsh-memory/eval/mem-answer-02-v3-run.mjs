// Deterministic MEM-ANSWER-02 v3 retrieval replay construction.
// The bundled store is synthetic and performs no database, network or embedding I/O.

const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const clone = value => structuredClone(value)
const nonblank = value => typeof value === 'string' && value.trim().length > 0

export function q0Arguments(request) {
  if (!nonblank(request?.query)) throw new TypeError('Q0 requires the explicit original question')
  const args = { query: request.query, limit: 5 }
  for (const key of ['scope', 'kind', 'entity', 'asOf']) {
    if (request[key] !== undefined) args[key] = request[key]
  }
  return args
}

export function candidateRouteForRequest(request) {
  if (!request || typeof request !== 'object' || request.asOf !== undefined) return null
  if (request.intent === 'fact' && nonblank(request.key) && nonblank(request.scope)) return 'exact-fact'
  if (request.intent === 'rules' && nonblank(request.key) && nonblank(request.scope)) return 'exact-rules'
  if (request.intent === 'evidence' && nonblank(request.id)) return 'evidence'
  if (request.intent === 'checkpoint' && nonblank(request.workflow) &&
      Number.isSafeInteger(request.revision) && request.revision >= 0) return 'checkpoint-read'
  return null
}

function selectQueries(corpus, queryIds) {
  if (!corpus || !Array.isArray(corpus.queries)) throw new TypeError('corpus.queries must be an array')
  if (queryIds === undefined) return corpus.queries
  if (!Array.isArray(queryIds) || new Set(queryIds).size !== queryIds.length) {
    throw new TypeError('queryIds must be an array of unique IDs')
  }
  const byId = new Map(corpus.queries.map(query => [query.id, query]))
  return queryIds.map(id => {
    const query = byId.get(id)
    if (!query) throw new Error(`Unknown query ID: ${id}`)
    return query
  })
}

function familyFor(query) {
  return query.checkpointControl || query.kind === 'checkpoint-control' ? 'checkpoint' : 'semantic'
}

function routesFor(query) {
  const candidate = candidateRouteForRequest(query.request)
  if (familyFor(query) === 'checkpoint') return candidate ? [candidate] : []
  return candidate ? ['q0', candidate] : ['q0']
}

export function expectedCasesFor(corpus, queryIds) {
  return selectQueries(corpus, queryIds).map(query => {
    const routes = routesFor(query)
    if (routes.length === 0) throw new Error(`No replay route is authorized for ${query.id}`)
    const expected = {
      scenario: query.scenarioId ?? query.id,
      cluster: query.organizationCluster,
      direction: query.direction,
      kind: query.kind,
      family: familyFor(query),
      gold: clone(query.gold),
      routes,
      strata: clone(query.strata),
    }
    if (owns(query, 'denialContext')) expected.denialContext = clone(query.denialContext)
    return expected
  })
}

export function knownFixtureIds(corpus) {
  return [...(corpus.records ?? []), ...(corpus.checkpoints ?? [])].map(item => item.id)
}

function memoryView(record) {
  return {
    id: record.id,
    scope: record.project === 'global' ? 'global' : 'project',
    content: record.content,
    kind: record.record?.kind ?? null,
    recordKey: record.record?.key ?? null,
    recordValue: record.record?.value ?? null,
  }
}

function applicableAt(record, instant) {
  const effective = record.record?.effective
  if (!effective) return true
  if (effective.from !== undefined && !(effective.from <= instant)) return false
  return effective.to === undefined || instant < effective.to
}

export function createDeterministicFixtureStore(corpus, options = {}) {
  const { search = () => [], now = '2026-12-22' } = options
  if (typeof search !== 'function') throw new TypeError('search must be a function')
  const records = (corpus.records ?? []).map(clone)
  const checkpoints = (corpus.checkpoints ?? []).map(clone)
  const recordById = new Map(records.map(record => [record.id, record]))
  if (recordById.size !== records.length) throw new Error('Duplicate fixture record ID')
  const checkpointById = new Map(checkpoints.map(checkpoint => [checkpoint.id, checkpoint]))
  if (checkpointById.size !== checkpoints.length) throw new Error('Duplicate fixture checkpoint ID')
  const calls = []

  function visibleRecords(args, context) {
    const project = args.scope === 'global' ? 'global' : context.project
    const instant = args.asOf ?? now
    return records.filter(record => {
      if (args.scope === undefined) {
        if (record.project !== project && record.project !== 'global') return false
      } else if (record.project !== project) return false
      if (args.kind !== undefined && record.record?.kind !== args.kind) return false
      if (args.entity !== undefined && !record.record?.entities?.includes(args.entity)) return false
      return applicableAt(record, instant)
    })
  }

  async function broadSearch(args, context) {
    const candidates = visibleRecords(args, context)
    const allowed = new Set(candidates.map(record => record.id))
    const raw = await search({ args: clone(args), project: context.project, records: candidates.map(clone) })
    const outcome = Array.isArray(raw) ? { ids: raw } : raw
    if (!outcome || !Array.isArray(outcome.ids)) throw new TypeError('deterministic search must return IDs or { ids }')
    const ids = outcome.ids.slice(0, args.limit)
    for (const id of ids) if (!allowed.has(id)) throw new Error(`Search returned an unauthorized or unknown fixture ID: ${id}`)
    return {
      memories: ids.map(id => memoryView(recordById.get(id))),
      truncated: outcome.truncated === true,
      fallback: outcome.fallback === true,
    }
  }

  function exactFact(args, context) {
    const project = args.scope === 'global' ? 'global' : context.project
    const matches = records.filter(record => record.project === project &&
      record.record?.kind === 'fact' && record.record.key === args.key && applicableAt(record, now))
    return {
      intent: 'fact',
      status: matches.length === 0 ? 'missing' : matches.length === 1 ? 'found' : 'conflict',
      memories: matches.map(memoryView),
      truncated: false,
      fallback: false,
    }
  }

  function keyedRules(args, context) {
    const project = args.scope === 'global' ? 'global' : context.project
    let matches = records.filter(record => record.project === project &&
      record.record?.kind === 'directive' && record.record.key === args.key && applicableAt(record, now))
    if (args.scope === 'project' && matches.length === 0) {
      matches = records.filter(record => record.project === 'global' &&
        record.record?.kind === 'directive' && record.record.key === args.key && applicableAt(record, now))
    }
    return { intent: 'rules', count: matches.length, rules: matches.map(memoryView) }
  }

  function evidence(args, context) {
    const target = recordById.get(args.id)
    const visible = target && (target.project === context.project || target.project === 'global')
    const sources = visible ? target.record?.sources ?? [] : []
    const linked = sources.map(source => ({ ...memoryView(recordById.get(source.id)), relation: source.relation }))
    return {
      intent: 'evidence',
      id: args.id,
      supporting: linked.filter(source => source.relation === 'supports'),
      contradicting: linked.filter(source => source.relation === 'contradicts'),
    }
  }

  function readCheckpoint(args, context) {
    const checkpoint = checkpoints.find(item => item.project === context.project && item.workflow === args.workflow)
    return checkpoint
      ? { found: true, revision: checkpoint.revision, completed: [...checkpoint.completed], pending: [...checkpoint.pending] }
      : { found: false, revision: 0 }
  }

  return {
    calls,
    toNativeId(id) { return recordById.has(id) ? id : null },
    toFixtureId(id) { return recordById.has(id) ? id : null },
    checkpointId({ project, workflow }) {
      return checkpoints.find(item => item.project === project && item.workflow === workflow)?.id ?? null
    },
    async call(tool, args, context) {
      calls.push({ tool, args: clone(args), context: clone(context) })
      if (tool === 'memory_search') {
        if (args.intent === 'fact') return exactFact(args, context)
        if (args.intent === 'rules') return keyedRules(args, context)
        if (args.intent === 'evidence') return evidence(args, context)
        if (args.intent !== undefined && args.intent !== 'recall' && args.intent !== 'search') {
          throw new Error(`Unsupported synthetic memory_search intent: ${args.intent}`)
        }
        return broadSearch(args, context)
      }
      if (tool === 'workflow_checkpoint' && args.action === 'read') return readCheckpoint(args, context)
      throw new Error(`Fixture store rejects non-read tool call: ${tool}`)
    },
  }
}

function mapIds(items, store) {
  const ids = items.map(item => {
    const nativeId = String(item?.id ?? '')
    const fixtureId = store.toFixtureId(nativeId)
    if (!nonblank(fixtureId)) throw new Error(`Unmapped native fixture ID: ${nativeId}`)
    return fixtureId
  })
  if (new Set(ids).size !== ids.length) throw new Error('Native tool returned duplicate fixture IDs')
  return ids
}

function successful(result, returnedIds) {
  return {
    success: true,
    error: false,
    truncated: result.truncated === true,
    fallback: result.fallback === true,
    returnedIds,
  }
}

function q0Observation(result, store) {
  if (!Array.isArray(result?.memories)) throw new TypeError('memory_search result requires memories')
  return successful(result, mapIds(result.memories, store))
}

function factObservation(result, store) {
  if (!Array.isArray(result?.memories)) throw new TypeError('exact-fact result requires memories')
  const observation = successful(result, mapIds(result.memories, store))
  if (result.status === 'found' && result.memories.length === 1 && typeof result.memories[0].recordValue === 'string') {
    observation.exactValue = result.memories[0].recordValue
  }
  return observation
}

function rulesObservation(result, request, store) {
  if (!Array.isArray(result?.rules)) throw new TypeError('exact-rules result requires rules')
  const matched = result.rules.filter(rule => rule.recordKey === request.key.trim())
  const observation = successful(result, mapIds(matched, store))
  if (matched.length === 1 && typeof matched[0].recordValue === 'string') {
    observation.exactValue = matched[0].recordValue
  }
  return observation
}

function evidenceObservation(result, store) {
  if (!Array.isArray(result?.supporting) || !Array.isArray(result?.contradicting)) {
    throw new TypeError('evidence result requires supporting and contradicting arrays')
  }
  const supportingLinks = mapIds(result.supporting, store)
  const contradictingLinks = mapIds(result.contradicting, store)
  return {
    ...successful(result, mapIds([...result.supporting, ...result.contradicting], store)),
    supportingLinks,
    contradictingLinks,
  }
}

function checkpointObservation(result, request, store, context) {
  if (typeof result?.found !== 'boolean') throw new TypeError('checkpoint result requires found')
  const found = result.found && Number.isSafeInteger(result.revision) && result.revision >= 0
  const checkpointId = found ? store.checkpointId({ project: context.project, workflow: request.workflow }) : null
  if (found && !nonblank(checkpointId)) throw new Error('Returned checkpoint has no seeded fixture ID')
  return {
    ...successful(result, found ? [checkpointId] : []),
    ...(found ? { checkpointRevision: result.revision, staleDetected: result.revision !== request.revision } : {}),
  }
}

async function observe(store, tool, args, context, convert) {
  let result
  try {
    result = await store.call(tool, args, context)
  } catch {
    return { success: false, error: true }
  }
  return convert(result)
}

function replayMetadata(query, route) {
  const row = {
    scenario: query.scenarioId ?? query.id,
    cluster: query.organizationCluster,
    direction: query.direction,
    kind: query.kind,
    route,
    family: familyFor(query),
    gold: clone(query.gold),
    strata: clone(query.strata),
  }
  if (owns(query, 'denialContext')) row.denialContext = clone(query.denialContext)
  return row
}

async function candidateObservation(store, route, request, context) {
  if (route === 'exact-fact') {
    const args = { intent: 'fact', key: request.key.trim(), scope: request.scope }
    return observe(store, 'memory_search', args, context, result => factObservation(result, store))
  }
  if (route === 'exact-rules') {
    const args = { intent: 'rules', key: request.key.trim(), scope: request.scope }
    return observe(store, 'memory_search', args, context, result => rulesObservation(result, request, store))
  }
  if (route === 'evidence') {
    const nativeId = store.toNativeId(request.id)
    if (!nonblank(nativeId)) throw new Error(`Unknown explicit evidence fixture ID: ${request.id}`)
    return observe(store, 'memory_search', { intent: 'evidence', id: nativeId }, context,
      result => evidenceObservation(result, store))
  }
  if (route === 'checkpoint-read') {
    const args = { action: 'read', workflow: request.workflow, trigger: 'explicit' }
    return observe(store, 'workflow_checkpoint', args, context,
      result => checkpointObservation(result, request, store, context))
  }
  throw new Error(`Unsupported candidate route: ${route}`)
}

export async function runRetrievalReplay({ corpus, queryIds, store, search, now } = {}) {
  const fixtureStore = store ?? createDeterministicFixtureStore(corpus, { search, now })
  const queries = selectQueries(corpus, queryIds)
  const rows = []
  for (const query of queries) {
    const request = query.request
    const context = { project: request.scope === 'global' ? 'global' : request.project }
    const family = familyFor(query)
    const route = candidateRouteForRequest(request)
    if (family === 'checkpoint') {
      if (!route) continue
      const candidate = await candidateObservation(fixtureStore, route, request, context)
      rows.push({ ...replayMetadata(query, route), arms: { q0: null, candidate } })
      continue
    }

    const q0 = await observe(fixtureStore, 'memory_search', q0Arguments(request), context,
      result => q0Observation(result, fixtureStore))
    rows.push({ ...replayMetadata(query, 'q0'), arms: { q0, candidate: null } })
    if (route) {
      const candidate = await candidateObservation(fixtureStore, route, request, context)
      rows.push({ ...replayMetadata(query, route), arms: { q0: clone(q0), candidate } })
    }
  }
  return rows
}
