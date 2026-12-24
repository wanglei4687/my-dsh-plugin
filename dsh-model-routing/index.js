import { agentEvidenceKey, classify, refine, roles, selectV2, tasks, validateV2 } from './intelligent-routing.js'
import { randomUUID, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { buildAliasIndex, defaultAuxiliaryTiers, editScope, formatTaskBinding, hasImageContent, parseTaskBinding, parseTaskTarget, enforceStrict, preflightRoute, sameEndpoint, resolveModelIdentity, taskTiers, tiers, validateConfig } from './policy.js'
import { auxiliary, pickRoute, resolvePool, streamPool } from './auxiliary.js'
import { openRoutingStore, routingStoragePaths } from './routing-store.js'
import { createAgentRegistry, resolveAgentIdentity, selectAgent, validateAgentConfig } from './agent-policy.js'

export const name = 'model-routing'
export const inject = ['tools', 'systemPrompt', 'llm', 'tokenMeter', 'sessions', 'sessionProjections']

// DSH persists the delegation description in the child's own descriptor before its first request.
const tagPattern = /^\[route-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\](?:\s|$)/
const isObject = value => value && typeof value === 'object' && !Array.isArray(value)

// Resolve session titles through the optional host sessionQuery service.
// Sessions without metadata stay identified by ID only.
export async function resolveSessionTitles(ctx, ids) {
  const titles = Object.create(null)
  if (!ids.length) return titles
  let sq
  try { sq = ctx.get('sessionQuery') } catch { /* optional service */ }
  if (typeof sq?.readTitleSnapshots !== 'function') return titles
  for (let i = 0; i < ids.length; i += 100) {
    try {
      const results = await sq.readTitleSnapshots(ids.slice(i, i + 100))
      for (const r of results ?? []) {
        if (r?.status !== 'fulfilled') continue
        const title = r.value?.title?.title
        if (typeof title === 'string' && title.trim()) titles[r.sessionId] = title
      }
    } catch { /* Missing titles leave sessions identified by ID only. */ }
  }
  return titles
}

async function delegationContext(ctx, session, lookup) {
  if (!session) return { localOnly: true, inheritedLocalityRequirement: true,
    inheritanceReason: 'missing-session', inheritanceSource: 'unverified-child' }
  if (session.header.origin !== 'subagent' && !session.header.delegationDepth) {
    return { localOnly: false, inheritedLocalityRequirement: false, inheritanceReason: null, inheritanceSource: null }
  }
  // Unknown child policy restricts new routing decisions even on resume.
  const identity = ctx.sessionProjections.getProjections(session, ['subagent']).values.subagent
  const tag = identity && session.isOwnSeq(identity.seq) && tagPattern.exec(identity.label ?? '')
  if (!tag) return { localOnly: true, inheritedLocalityRequirement: true,
    inheritanceReason: 'missing-marker', inheritanceSource: 'unverified-child' }
  const issued = await lookup(tag[1])
  if (!issued) return { localOnly: true, pinned: true, inheritedLocalityRequirement: true,
    inheritanceReason: 'missing-record', inheritanceSource: 'unverified-child' }
  if (issued.parent !== session.header.parentSession) {
    return { localOnly: true, pinned: true, inheritedLocalityRequirement: true,
      inheritanceReason: 'parent-mismatch', inheritanceSource: 'unverified-child' }
  }
  return { localOnly: issued.localOnly, pinned: issued.localOnly, recommendationId: tag[1],
    inheritedLocalityRequirement: issued.localOnly,
    inheritanceReason: issued.localOnly ? 'issued-local' : null,
    inheritanceSource: issued.localOnly ? 'parent' : null }
}

// Workflow Trace producer (docs/trace-contract.md §5/§7). A routing decision is
// instantaneous, so one routing.decided event carries the whole span. Only the
// whitelisted metadata is mapped explicitly: the persisted record's task and
// summary text must never be copied into an envelope. Unknown trace/span ids are
// legal for producers; ingest resolves them from sessionId. The trace service is
// optional — missing, throwing, or rejecting services must not affect routing.
// appliedModel is intentionally omitted: the decision is published before the child
// configures or executes, so no verified execution source exists here and the field
// must not be fabricated as the recommendation. The runtime's model.call span carries
// executedModel once the child actually runs.
function publishRoutingDecision(ctx, fields) {
  const { decisionEventId, recommendationId, requestedModel, route, reason, mode, sessionId } = fields
  // Without a sessionId ingest cannot attribute the event to an active trace.
  if (typeof sessionId !== 'string' || !sessionId) return
  const key = model => typeof model?.provider === 'string' && model.provider &&
    typeof model.model === 'string' && model.model ? model.provider + '/' + model.model : null
  const attributes = { decisionId: decisionEventId }
  if (recommendationId) attributes.recommendationId = recommendationId
  const requested = key(requestedModel)
  if (requested) attributes.requestedModel = requested
  const recommended = key(route)
  if (recommended) attributes.recommendedModel = recommended
  if (mode) attributes.mode = mode
  if (reason) attributes.reasonCode = reason
  const envelope = {
    schemaVersion: 1,
    eventId: randomUUID().replaceAll('-', ''),
    traceId: '',
    spanId: '',
    sessionId,
    source: 'routing',
    spanKind: 'routing.decision',
    kind: 'routing.decided',
    occurredMs: Date.now(),
    attributes,
  }
  try { ctx.get('workflowTrace')?.ingest(envelope) } catch { /* optional trace service */ }
}

async function executionAdvice(ctx,sid) {
  if (!sid) return null
  let timer
  try {
    const service = ctx.get('workflowExecution')
    if (typeof service?.inspect !== 'function') return null
    return await Promise.race([service.inspect(sid), new Promise(resolve => {
      timer = setTimeout(() => resolve(null),150)
    })])
  } catch { return null } finally { clearTimeout(timer) }
}

const EVIDENCE_ID_RE = /^[\w.@:+-]{1,180}$/
const EVIDENCE_MODEL_RE = /^[\w.@:+-]+(?:\/[\w.@:+-]+)*$/

function evidenceId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 180 &&
    !value.includes('..') && EVIDENCE_ID_RE.test(value) ? value : null
}

function evidenceModel(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 180 &&
    !value.includes('..') && EVIDENCE_MODEL_RE.test(value) ? value : null
}

function agentRouteIdentity(route) {
  return route ? { agentId: route.agentId, runtime: route.runtime,
    model: route.model ?? null, revision: route.revision ?? 'default' } : null
}

async function boundedOptional(work, timeoutMs = 200) {
  let timer
  const timeoutToken = Symbol('timeout')
  try {
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(timeoutToken), timeoutMs)
      timer.unref?.()
    })
    const result = await Promise.race([
      Promise.resolve().then(work).catch(() => null),
      timeout,
    ])
    return result === timeoutToken ? null : result
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function boundedEvidence(work, signal, timeoutMs = 200) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let rejectAbort
  const cancelled = new Promise((_, reject) => { rejectAbort = reject })
  const onAbort = () => rejectAbort(combined.reason)
  combined.addEventListener('abort', onAbort, { once: true })
  try {
    combined.throwIfAborted()
    const result = await Promise.race([Promise.resolve().then(work), cancelled])
    return combined.aborted ? null : result
  } finally {
    combined.removeEventListener('abort', onAbort)
    signal?.throwIfAborted()
  }
}

const terminalAgentStates = new Set(['completed', 'failed', 'cancelled', 'timeout', 'aborted'])

function matchingAgentExecution(candidate, row) {
  if (!isObject(row) || row.executionObserved !== true || !terminalAgentStates.has(row.status)) return false
  if (row.recommendedAgent !== candidate.agentId || row.recommendedModel !== candidate.model) return false
  if (![candidate.agentId, candidate.providerId, candidate.provider].includes(row.actualAgent)) return false
  const runtimeMatches = row.runtime === candidate.runtime || candidate.runtime === 'acp' && typeof row.runtime === 'string' &&
    !['native', 'codex'].includes(row.runtime)
  if (!runtimeMatches) return false
  return row.actualModel == null || row.actualModel === candidate.model
}

function summarizeAgentEvidence(candidates, reviews, rows, sessionId) {
  const facts = { agentEndpoints: {}, agentFeedback: {}, evidence: 'available',
    coverage: { observed: rows.length, matched: 0, malformed: 0 } }
  const reviewById = new Map(reviews.map(review => [review.recommendationId, review]))
  const seen = new Set()
  let previous = null
  for (const row of rows) {
    if (!isObject(row) || typeof row.runId !== 'string' || seen.has(row.runId)) {
      facts.coverage.malformed++
      continue
    }
    seen.add(row.runId)
    const candidate = candidates.find(candidate => matchingAgentExecution(candidate, row))
    if (!candidate) {
      facts.coverage.malformed++
      continue
    }
    facts.coverage.matched++
    const key = agentEvidenceKey(candidate)
    const observed = facts.agentEndpoints[key] ??= { calls: 0, ok: 0, timed: 0, latencyMs: null, failureAt: null, evidence: 'observed' }
    observed.calls++
    if (row.status === 'completed') observed.ok++
    else {
      const failureAt = Number.isSafeInteger(row.endedMs) ? row.endedMs
        : Number.isSafeInteger(row.startedMs) ? row.startedMs : null
      if (failureAt !== null) observed.failureAt = Math.max(observed.failureAt ?? 0, failureAt)
    }
    if (Number.isSafeInteger(row.latencyMs) && row.latencyMs >= 0) {
      observed.timed++
      observed.latencyMs = observed.latencyMs === null ? row.latencyMs
        : (observed.latencyMs * (observed.timed - 1) + row.latencyMs) / observed.timed
    }
    const review = reviewById.get(row.recommendationId)
    if (review && review.revision === candidate.revision && review.agentId === candidate.agentId &&
        review.runtime === candidate.runtime && review.model === candidate.model) {
      if (row.status === 'completed' && row.actualModel !== null && row.actualModel === candidate.model) {
        const at = Date.parse(review.at)
        if (Number.isFinite(at)) (facts.agentFeedback[key] ??= []).push({
          verdict: review.verdict, at, revision: candidate.revision, task: review.task,
        })
      }
      if (row.status === 'completed' && row.sessionId === sessionId && review.sessionId === sessionId &&
          (!previous || row.endedMs >= previous.endedMs)) previous = {
        agentId: candidate.agentId, runtime: candidate.runtime, model: candidate.model,
        revision: candidate.revision, task: review.task, verdict: review.verdict, endedMs: row.endedMs ?? 0,
      }
    }
  }
  if (previous) {
    const { endedMs, ...identity } = previous
    facts.previousAgent = identity
  }
  return facts
}

async function readAgentEvidence(ctx, db, sessionId, candidates, signal) {
  const reviews = db.agentReviewFacts()
  const empty = { agentEndpoints: {}, agentFeedback: {}, evidence: 'unavailable',
    coverage: { observed: 0, matched: 0, malformed: 0 } }
  if (!candidates.length) return { ...empty, evidence: 'not-required' }
  let service
  try { service = ctx.get('agentExecutionEvidence') } catch { return empty }
  if (typeof service?.inspect !== 'function') return empty
  const rows = await boundedEvidence(async () => {
    const collected = []
    if (sessionId) {
      const current = await service.inspect({ sessionId, limit: 100 })
      if (!Array.isArray(current)) return null
      collected.push(...current)
    }
    for (const review of reviews) {
      if (collected.some(row => row?.runId && row.recommendationId === review.recommendationId)) continue
      const historical = await service.inspect({ recommendationId: review.recommendationId, limit: 100 })
      if (!Array.isArray(historical)) return null
      collected.push(...historical)
    }
    return collected
  }, signal)
  signal?.throwIfAborted()
  return Array.isArray(rows) ? summarizeAgentEvidence(candidates, reviews, rows, sessionId) : empty
}

function agentProviderService(ctx) {
  try {
    const service = ctx.get('agentProviders')
    return typeof service?.list === 'function' && typeof service?.discover === 'function' ? service : null
  } catch { return null }
}

function agentProviderList(service) {
  if (!service) return { status: 'unavailable', rows: [] }
  try {
    const rows = service.list()
    return Array.isArray(rows) ? { status: 'available', rows } : { status: 'unknown', rows: [] }
  } catch { return { status: 'unavailable', rows: [] } }
}

function agentProviderDescriptor(agent, list) {
  return list.rows.find(row => row?.id === agent.providerId) ?? null
}

function agentExecutionState(descriptor) {
  if (!descriptor || descriptor.enabled !== true || descriptor.execution === 'disabled') return 'disabled'
  return descriptor.execution === 'requires-adapter-authorization' ? descriptor.execution : 'unknown'
}

function supportedBoolean(state) {
  if (state === 'supported') return true
  if (state === 'unsupported' || state === 'denied') return false
  return undefined
}

function publicAgentCapabilities(capabilities) {
  if (!capabilities || typeof capabilities !== 'object') return null
  const operations = Object.fromEntries(['submit', 'finalResult', 'structuredEvents', 'cancel', 'dispose',
    'explicitModel', 'resume', 'usage', 'cost'].map(name => [name,
    ['supported', 'unsupported', 'unknown', 'denied'].includes(capabilities.operations?.[name])
      ? capabilities.operations[name] : 'unknown']))
  const content = Object.fromEntries(['text', 'image', 'resource'].map(name => [name,
    typeof capabilities.content?.[name] === 'boolean' ? capabilities.content[name] : null]))
  return {
    providerId: capabilities.providerId,
    runtime: capabilities.runtime,
    protocol: capabilities.protocol,
    protocolVersion: capabilities.protocolVersion,
    operations,
    content,
    executionLocation: capabilities.executionLocation ?? null,
    inferenceLocation: capabilities.inferenceLocation ?? null,
    eventKinds: Array.isArray(capabilities.eventKinds) ? capabilities.eventKinds.filter(kind => typeof kind === 'string') : [],
    limitations: Array.isArray(capabilities.limitations)
      ? capabilities.limitations.filter(limitation => typeof limitation === 'string') : [],
  }
}

function descriptorStaticModel(value) {
  if (value === null) return null
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) {
    return undefined
  }
  return value
}

function matchingAgentCapabilities(agent, descriptor) {
  const capabilities = descriptor?.capabilities
  if (!capabilities || capabilities.providerId !== agent.providerId) return null
  if (agent.runtime === 'codex' && capabilities.runtime !== 'codex') return null
  if (agent.runtime === 'acp' && (typeof capabilities.protocol !== 'string' ||
      capabilities.protocol.toLowerCase() !== 'acp')) return null
  return capabilities
}

async function discoverConfiguredAgent(agent, service, signal) {
  if (!service) return { status: 'unavailable', snapshot: { available: false }, capabilities: null, execution: 'disabled' }
  signal?.throwIfAborted()
  try {
    const descriptor = await service.discover(agent.providerId, signal)
    signal?.throwIfAborted()
    const execution = agentExecutionState(descriptor)
    const capabilities = matchingAgentCapabilities(agent, descriptor)
    const staticModel = descriptorStaticModel(descriptor.staticModel)
    const providerMatches = descriptor.provider === agent.provider
    if (!capabilities || !providerMatches || staticModel === undefined) {
      return { status: 'unavailable', snapshot: { available: false },
        capabilities: publicAgentCapabilities(capabilities), execution, staticModel: staticModel ?? null }
    }
    const operationDenied = ['submit', 'finalResult'].some(name => capabilities.operations?.[name] === 'denied')
    if (operationDenied) {
      return { status: 'denied', snapshot: { available: false, operationDenied: true },
        capabilities: publicAgentCapabilities(capabilities), execution, staticModel: staticModel ?? null }
    }
    const ready = execution === 'requires-adapter-authorization' &&
      capabilities.operations?.submit === 'supported' && capabilities.operations?.finalResult === 'supported' &&
      capabilities.content?.text === true
    if (!ready) {
      return { status: 'unavailable', snapshot: { available: false },
        capabilities: publicAgentCapabilities(capabilities), execution, staticModel: staticModel ?? null }
    }
    return {
      status: 'available',
      snapshot: {
        available: true,
        provider: descriptor.provider,
        staticModel,
        capabilities: {
          images: typeof capabilities.content?.image === 'boolean' ? capabilities.content.image : undefined,
          ...(Object.hasOwn(capabilities, 'executionLocation') ? { executionLocation: capabilities.executionLocation } : {}),
          ...(Object.hasOwn(capabilities, 'inferenceLocation') ? { inferenceLocation: capabilities.inferenceLocation } : {}),
          operations: {
            explicitModel: supportedBoolean(capabilities.operations?.explicitModel),
            resume: supportedBoolean(capabilities.operations?.resume),
          },
        },
      },
      capabilities: publicAgentCapabilities(capabilities),
      execution,
      staticModel,
    }
  } catch (error) {
    signal?.throwIfAborted()
    return { status: 'unavailable', snapshot: { available: false }, capabilities: null, execution: 'unknown' }
  }
}

// A child starts a new context. Its component sum is a floor, never a discount.
const components = ['system', 'tools', 'task', 'evidence', 'images', 'output']
function childBudget(args) {
  const parts = args.handoff
  if (parts === undefined) return null
  if (!parts || typeof parts !== 'object' || Array.isArray(parts) ||
      Object.keys(parts).length !== components.length ||
      !components.every(k => Object.hasOwn(parts,k) && Number.isSafeInteger(parts[k]) && parts[k] >= 0) ||
      !parts.task || !parts.output || (args.images && !parts.images) || (args.tools && !parts.tools) ||
      (args.outputTokens !== undefined && args.outputTokens !== parts.output)) throw Error('Invalid handoff token breakdown')
  const total = components.reduce((sum,k) => sum + parts[k], 0)
  if (!Number.isSafeInteger(total)) throw Error('Invalid handoff total')
  return { requested: args.tokens, componentTotal: total, required: Math.max(args.tokens,total), output: parts.output }
}

export function apply(ctx, raw = {}) {
  const config = { routes: [], ...raw }
  validateConfig(config)
  validateV2(config)
  validateAgentConfig(config)
  const agentRegistry = createAgentRegistry(config)
  const engine = config.engineVersion ?? 'v1'
  const settings = config.v2 ?? {}
  const aliases = buildAliasIndex(config.modelAliases, config.routes)
  const taskNames = engine === 'v1' ? [...taskTiers.keys()] : tasks
  if (config.enabled === false) return
  const policyId = createHash('sha256').update(JSON.stringify(config)).digest('hex').slice(0, 16)
  const { databasePath, legacyPath, previousPath } = routingStoragePaths(config, homedir())
  let opening
  let disposed = false
  function store() {
    if (disposed) throw Error('Model routing storage is closed')
    opening ??= openRoutingStore(databasePath, legacyPath, previousPath).catch(error => {
      opening = undefined
      throw error
    })
    return opening
  }
  ctx.effect(() => () => {
    disposed = true
    return opening?.then(db => db.close(), () => {})
  })
  async function persist(data, beforeInsert) {
    const db = await store()
    beforeInsert?.()
    const id = data.id ?? randomUUID()
    db.insert({ time: new Date().toISOString(), policyId, ...data, id })
    return id
  }
  async function record(data) {
    try { await persist(data) } catch (error) { console.warn('Model routing audit write failed:', error.message) }
  }
  async function lookup(id) {
    try { return (await store()).lookup(id) } catch (error) {
      console.warn('Routing policy recovery failed:', error.message)
      return null
    }
  }

  async function inspectRecommendation(recommendationId) {
    const id = evidenceId(recommendationId)
    if (id === null || disposed) return null
    const candidates = await boundedOptional(async () => {
      const db = await store()
      if (disposed) return null
      return db.recommendationCandidates(id, 8)
    }, 200)
    if (!Array.isArray(candidates)) return null
    for (const candidate of candidates) {
      let payload
      try { payload = JSON.parse(candidate?.payload) } catch { continue }
      if (!isObject(payload)) continue
      if (payload.recommendationId != null && payload.recommendationId !== id) continue
      const recommendedModel = evidenceModel(payload.agentRoute?.model) ?? evidenceModel(payload.selectedModel)
      return {
        recommendationId: id,
        requestedAgent: evidenceId(payload.requestedAgent),
        requestedModel: typeof payload.requestedModel === 'string' ? evidenceModel(payload.requestedModel) : null,
        recommendedAgent: evidenceId(payload.agentRoute?.agentId) ?? evidenceId(payload.selectedAgent),
        recommendedModel,
      }
    }
    return null
  }

  if (typeof ctx.provide === 'function')
    ctx.effect(() => ctx.provide('routingRecommendations', { inspect: inspectRecommendation }),
      'model-routing: recommendation inspection')
  function pair(r) {
    return r ? { provider: r.provider, model: r.model } : null
  }
  // Shadow proposals pass through the fail-closed capacity marker so the UI can
  // flag image-bearing candidates whose context budget was never verified.
  function proposal(r) {
    return r ? { provider: r.provider, model: r.model,
      ...(r.contextVerified === false ? { contextVerified: false } : {}) } : null
  }
  // Stable audit descriptor for a selection: which binding drove it, which strategy
  // and fallback were configured vs actually used, and why each candidate and
  // pool-out route was rejected. `base` is the partial selection already computed by
  // pickRoute/selectV2; when absent (plain tier/pin decisions) it is synthesized.
  function describeSelection(binding, base, reason, route, rejected, ranking) {
    const candidates = binding?.kind === 'pin' ? [{ provider: binding.provider, model: binding.model }]
      : binding?.kind === 'preferred'
        ? (binding.provider && binding.model ? [{ provider: binding.provider, model: binding.model }] : null)
      : binding?.kind === 'strategy' ? binding.candidates.map(c => ({ ...c })) : null
    const keys = new Set((candidates ?? []).map(c => c.provider + '/' + c.model))
    const full = base ?? {
      source: binding?.kind === 'pin' ? 'pin' : binding?.kind === 'preferred' ? 'preferred'
        : binding?.kind === 'strategy' ? 'strategy' : 'tier',
      candidates,
      configuredStrategy: binding?.kind === 'pin' ? 'priority'
        : binding?.kind === 'preferred' ? null
        : binding?.kind === 'strategy' ? binding.strategy : null,
      configuredFallback: binding?.kind === 'pin' ? 'eligible'
        : binding?.kind === 'preferred' ? 'eligible'
        : binding?.kind === 'strategy' ? binding.fallback : null,
      actualStrategy: binding?.kind === 'preferred'
        ? (reason === 'preferred-model' ? 'priority' : 'tier')
        : binding?.kind === 'pin'
          ? (reason === 'task-rule' ? 'priority' : 'tier')
        : (reason === 'task-rule' || reason === 'v2-ranked' ? (binding?.strategy ?? 'priority') : 'tier'),
      fallbackUsed: binding?.kind === 'preferred'
        ? reason !== 'preferred-model'
        : binding?.kind === 'pin' && reason !== 'task-rule',
    }
    // Only candidates with a real exclusion basis belong in candidateRejections:
    // a hard-constraint rejection from resolvePool, a V2 ranking reason, or (for a
    // legacy pin whose route reference is absent) pin-not-configured. Candidates
    // that were merely eligible but not selected must not be fabricated as rejected.
    const candidateRejections = (candidates ?? []).filter(c => !(route && route.provider === c.provider && route.model === c.model))
      .flatMap(c => {
        const r = rejected?.find(x => x.provider === c.provider && x.model === c.model)
        if (r) return [{ provider: c.provider, model: c.model, reason: r.reason }]
        const v = ranking?.find(x => x.provider === c.provider && x.model === c.model)
        if (v?.reasons?.length) return [{ provider: c.provider, model: c.model, reason: v.reasons[0] }]
        if (binding?.kind === 'pin') return [{ provider: c.provider, model: c.model, reason: 'pin-not-configured' }]
        return []
      })
    const poolRejections = (rejected ?? []).filter(r => !keys.has(r.provider + '/' + r.model))
      .map(r => ({ provider: r.provider, model: r.model, reason: r.reason }))
    return { ...full, candidateRejections, poolRejections }
  }
  const routed = new WeakSet()
  const purposeTiers = config.auxiliaryTiers ?? defaultAuxiliaryTiers
  ctx.on('session/event', async (session, event) => {
    if (!session.isOwnSeq(event.seq)) return
    if (event.type !== 'subagent/descriptor' && event.type !== 'turn/end' && event.type !== 'assistant/message') return
    const policy = await delegationContext(ctx, session, lookup)
    if (!policy.recommendationId) return
    const link = { recommendationId: policy.recommendationId, sessionId: session.id,
      sessionVersion: session.header.version ?? null,
      parentSessionId: session.header.parentSession ?? null }
    if (event.type === 'assistant/message') {
      const source = event.data.message?.source
      if (typeof source?.provider !== 'string' || !source.provider || typeof source.model !== 'string' || !source.model || !Number.isSafeInteger(event.seq)) return
      const route = config.routes.find(r => r.provider === source.provider && r.model === source.model)
      await record({ ...link, kind: 'delegation-executed', turn: event.data.turn ?? null, executed: pair(source), revision: route?.revision ?? 'default',
        id: JSON.stringify([session.id, session.header.version ?? null, event.seq, 'execution']) })
    } else if (event.type === 'turn/end') {
      await record({ ...link, kind: 'delegation-turn', turn: event.data.turn, outcome: event.data.reason.kind })
    } else {
      await record({ ...link, kind: 'delegation-start', requested: {
        provider: event.data.agentProvider ?? null, model: event.data.agentModel ?? null } })
    }
  }, { global: true })

  ctx.on('llm/stream', async function* (options, next) {
    if (routed.has(options)) return yield* next()
    const session = options.sessionId ? ctx.sessions.get(options.sessionId) : undefined
    const policy = await delegationContext(ctx, session, lookup)
    const localOnly = config.localOnly === true || policy.localOnly
    const floor = Object.hasOwn(purposeTiers, options.purpose) ? purposeTiers[options.purpose] : null
    const audit = data => record({ recommendationId: policy.recommendationId ?? null, ...data })
    // Image-bearing requests have an unknown visual budget: pass them through to the
    // original model instead of failing them with NO_ELIGIBLE_ROUTE. Pinned-child
    // locality below still applies to the passthrough.
    if (config.routeAuxiliary && floor && !hasImageContent(options)) {
      const auxiliaryRejected = []
      const pool = await streamPool(ctx, options, config, localOnly, floor, auxiliaryRejected)
      return yield* auxiliary(ctx, options, pool, routed, audit, auxiliaryRejected)
    }
    // A private child's original call (including authorization review) must itself be local.
    if ((policy.pinned || (policy.recommendationId && config.localOnly)) && !config.routes.some(r =>
      r.enabled !== false && r.local === true && r.provider === options.provider && r.model === options.model)) {
      await audit({ kind: 'privacy-block', sessionId: options.sessionId, purpose: options.purpose ?? null })
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'LOCAL_ROUTE_REQUIRED', message: 'The delegated task requires a declared local model.' } } }
      return
    }
    if (config.shadow === false && !policy.recommendationId) return yield* next()
    const start = Date.now()
    let outcome = 'interrupted', usage = null, httpStatus
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') { outcome = chunk.reason.kind; httpStatus = chunk.reason.failure?.status }
        yield chunk
      }
    } catch (error) {
      outcome = options.signal?.aborted ? 'aborted' : 'thrown'
      throw error
    } finally {
      try {
        const elapsedMs = Date.now() - start
        const shadow = config.shadow !== false
        let proposalReason, proposed = null, proposals = null
        if (shadow && options.signal?.aborted) proposalReason = 'aborted'
        else if (shadow && !config.routes.length) proposalReason = 'no-routes'
        else if (shadow && options.purpose && !floor) proposalReason = 'purpose-skipped'
        else if (shadow) {
          // Resolve once at the cheapest floor, then derive the hypothetical choice
          // for every tier floor — offline analysis can ask which tier would have
          // sufficed, not only whether the operative floor's pick fits.
          const pool = await streamPool(ctx, options, config, localOnly, 'cheap')
          proposals = {}
          for (const tier of tiers) proposals[tier] = proposal(pool.find(r => tiers.indexOf(r.tier) >= tiers.indexOf(tier)) ?? null)
          proposed = proposals[floor ?? 'frontier']
          if (!proposed) proposalReason = 'no-eligible-route'
        }
        await audit({ kind: config.shadow === false ? 'delegation-call' : 'shadow', sessionId: options.sessionId ?? null,
          purpose: options.purpose ?? null, requested: pair(options), proposed, proposalReason,
          ...(proposals ? { proposals } : {}), outcome, httpStatus, usage, elapsedMs })
      } catch (error) { console.warn('Model routing observation failed:', error.name) }
    }
  }, { global: true, prepend: true })
  // Read-only state endpoint for the Routing conversation tab. Registered
  // unconditionally so the tab opens (with guidance) before any route is
  // configured. The GUI loads from dsh-app://, which proxies a relative fetch
  // to this server with the owner cookie injected, satisfying auth:'required'.
  ctx.inject(['webServer'], sub => {
    const ws = sub?.webServer
    if (!ws || typeof ws.register !== 'function') return
    const json = (res, status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(payload))
    }
    const readBody = async req => {
      let raw = ''
      for await (const chunk of req) raw += chunk
      return raw
    }
    const stateHandler = async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') return json(res, 403, { error: 'Owner access required' })
      try {
            const url = new URL(req.url, 'http://localhost')
            const sessionId = url.searchParams.get('sessionId')?.trim() || null
            const rawLimit = Number(url.searchParams.get('limit'))
            const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 1000 ? rawLimit : 200
            const kinds = url.searchParams.get('kind')?.split(',').map(k => k.trim()).filter(Boolean) ?? []
            const cursor = url.searchParams.get('before')
            const before = cursor === null ? null : Number(cursor)
            if (cursor !== null && !(Number.isSafeInteger(before) && before > 0)) return json(res, 400, { error: 'Invalid cursor' })
            const state = (await store()).state({ sessionId, kinds, limit, before, halfLifeDays:settings.halfLifeDays })
            const sessionIds = [...new Set([...(state.rows ?? []).map(r => r.sessionId),
              ...(state.delegations ?? []).map(d => d.childSessionId)]
              .filter(id => typeof id === 'string' && id))]
            const sessionTitles = await resolveSessionTitles(ctx, sessionIds)
            let hostSelection = { available: false, enabled: false, allowedRoutes: [], error: null }
            try {
              const service = ctx.get('subagentModelSelection')
              if (!service || typeof service.allowedRoutes !== 'function') {
                hostSelection = { available: false, enabled: false, allowedRoutes: [], error: null }
              } else {
                hostSelection.available = true
                try {
                  const allowed = service.allowedRoutes()
                  hostSelection.enabled = Array.isArray(allowed)
                  hostSelection.allowedRoutes = Array.isArray(allowed)
                    ? allowed.map(r => ({ provider: r.provider, model: r.model })) : []
                } catch (error) {
                  hostSelection = { available: true, enabled: null, allowedRoutes: [], error: String(error?.message ?? error) }
                }
              }
            } catch {
              hostSelection = { available: false, enabled: false, allowedRoutes: [], error: null }
            }
            json(res, 200, {
              ...state, databasePath, logFile: databasePath, truncated: false,
              routesConfigured: config.routes.length, routesEnabled: config.routes.filter(r => r.enabled !== false).length,
              engineVersion: engine,
              policyId,
              respectHostAuthorization: config.respectHostAuthorization !== false,
              routes: config.routes.map(r => ({ provider: r.provider, model: r.model, tier: r.tier,
                tools: r.tools === true, images: r.images === true, local: r.local === true, enabled: r.enabled !== false,
                contextWindow: r.contextWindow ?? null, description: r.description ?? null })),
              taskModel: Object.fromEntries(Object.entries(config.taskModel ?? {}).map(([task, t]) =>
                [task, formatTaskBinding(t)])),
              editModels: config.taskModel?.edit ? null : Object.fromEntries(Object.entries(config.editModels ?? {}).map(([s, t]) =>
                [s, formatTaskBinding(t)])),
              modelAliases: Object.fromEntries(Object.entries(config.modelAliases ?? {}).map(([key, target]) =>
                [key, formatTaskBinding(target)])),
              hostSelection,
              sessionTitles,
            })
          } catch (error) {
            json(res, 500, { error: String(error?.message ?? error) })
          }
    }
    const outcomeHandler = async (req, res, peer) => {
      if (peer?.principal?.kind !== 'owner') return json(res, 403, { error: 'Owner access required' })
      if (req.method !== 'POST') return json(res, 405, { error: 'POST required' })
      let body
      try { body = JSON.parse(await readBody(req)) } catch { return json(res, 400, { error: 'Invalid JSON body' }) }
      const recommendationId = typeof body?.recommendationId === 'string' && body.recommendationId.trim()
        ? body.recommendationId : null
      const verdict = body?.verdict
      if (!recommendationId) return json(res, 400, { error: 'recommendationId is required' })
      if (verdict !== 'accepted' && verdict !== 'rework') return json(res, 400, { error: 'Invalid verdict' })
      try {
        const rec = (await store()).recommendationById(recommendationId)
        if (!rec) return json(res, 404, { error: 'Unknown recommendationId' })
        await persist({ kind: 'delegation-outcome', recommendationId, verdict, at: new Date().toISOString(),
          sessionId: rec.sessionId })
        let evidence
        try { evidence = typeof ctx.get === 'function' ? ctx.get('agentExecutionEvidence') : undefined }
        catch { evidence = undefined }
        if (typeof evidence?.review === 'function')
          await boundedOptional(() => evidence.review({ recommendationId, outcome: verdict }), 200)
        json(res, 200, { ok: true, recommendationId, verdict })
      } catch (error) {
        json(res, 500, { error: String(error?.message ?? error) })
      }
    }
    const registerRoutes = () => {
      const disposers = [
        ws.register({ kind: 'exact', path: '/model-routing/state', auth: 'required', handler: stateHandler }),
        ws.register({ kind: 'exact', path: '/model-routing/outcome', auth: 'required', handler: outcomeHandler }),
      ]
      return () => { for (const off of disposers) if (typeof off === 'function') off() }
    }
    if (typeof sub.effect === 'function') sub.effect(registerRoutes, 'model-routing: routes')
    else registerRoutes()
  })
  ctx.effect(() => ctx.tools.register({
    name: 'list_available_agents',
    description: 'List configured native and external delegation agents, their aliases, discovery, capabilities and dispatch limits. Discovery does not grant authorization.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const service = agentProviderService(ctx)
      const listed = agentProviderList(service)
      const agents = []
      for (const agent of agentRegistry.agents) {
        exec.signal?.throwIfAborted()
        const aliases = [...agentRegistry.aliases].filter(([, target]) => target.key === agent.key).map(([alias]) => alias)
        if (agent.runtime === 'native') {
          agents.push({ id: agent.id, aliases, runtime: agent.runtime, enabled: agent.enabled,
            providerId: null, provider: null, toolName: agent.toolName, advisory: false,
            discovery: agent.enabled ? 'available' : 'disabled', capability: 'route-specific',
            execution: agent.enabled ? 'native' : 'disabled', capabilities: null,
            limitations: agent.enabled ? [] : ['agent-disabled'] })
          continue
        }
        const descriptor = agentProviderDescriptor(agent, listed)
        let discovered = { status: 'unavailable', capabilities: null, execution: 'disabled' }
        if (agent.enabled && service && descriptor && agentExecutionState(descriptor) === 'requires-adapter-authorization') {
          discovered = await discoverConfiguredAgent(agent, service, exec.signal)
        } else if (agent.enabled && service && !descriptor) {
          discovered = { status: 'unknown', capabilities: null, execution: 'unknown' }
        } else if (agent.enabled && descriptor) {
          discovered = { status: 'unavailable', capabilities: null, execution: agentExecutionState(descriptor) }
        }
        const operations = discovered.capabilities?.operations ?? {}
        const limitations = [...new Set([
          ...(discovered.capabilities?.limitations ?? []), 'one-shot',
          ...(!agent.enabled ? ['agent-disabled'] : []),
          ...(operations.explicitModel !== 'supported' && agent.capabilities.operations?.explicitModel !== true
            ? [operations.explicitModel === 'unknown' && discovered.capabilities ? 'explicit-model-unknown'
              : 'explicit-model-unsupported'] : []),
          ...(agent.capabilities.operations?.effort === undefined ? ['effort-unknown']
            : agent.capabilities.operations?.effort === false ? ['effort-unsupported'] : []),
          ...(operations.resume !== 'supported' && agent.capabilities.operations?.resume !== true
            ? ['resume-unsupported'] : []),
        ])]
        agents.push({ id: agent.id, aliases, runtime: agent.runtime, enabled: agent.enabled,
          providerId: agent.providerId, provider: agent.provider, toolName: agent.toolName, advisory: true,
          staticModel: discovered.staticModel ?? null,
          discovery: agent.enabled ? discovered.status : 'disabled',
          capability: agent.enabled && discovered.capabilities ? 'available' : 'unknown',
          execution: agent.enabled ? discovered.execution : 'disabled',
          capabilities: discovered.capabilities,
          configuredCapabilities: {
            tools: agent.capabilities.tools === true,
            contextWindow: agent.capabilities.contextWindow ?? null,
            workspaces: agent.capabilities.workspaces ?? null,
          },
          limitations })
      }
      exec.signal?.throwIfAborted()
      return { agents }
    },
  }))
  if (!config.routes.length && !agentRegistry.configured) return
  ctx.effect(() => ctx.tools.register({
    name: 'select_subagent_model',
    description: 'Select an authorized concrete model for a child task before delegation. Supply its expected total context including output. Local tests alone do not require local inference. Keep mandatory localOnly restrictions. Check advisory signals before dispatch.',
    parameters: { type: 'object', additionalProperties: false, required: ['task', 'summary', 'tokens', 'tools', 'images', 'localOnly'],
      properties: { workId:{type:'string',pattern:'^[A-Za-z][A-Za-z0-9_-]{0,47}$',description:'Stable non-sensitive work item ID for duplicate checks.'}, task: { type: 'string', enum: taskNames }, summary: { type: 'string', description: 'Short task summary (1 to 2000 characters).' },
        ...(engine === 'v1' ? {} : {
          role: { type: 'string', enum: roles }, project: { type: 'string', maxLength: 128 },
          cacheReadTokens: { type: 'integer', minimum: 0 }, cacheWriteTokens: { type: 'integer', minimum: 0 },
          outputTokens: { type: 'integer', minimum: 0, description: 'Expected output portion of the combined token budget.' },
          ...(engine !== 'v2-active' ? {} : { maxCostUsd: { type: 'number', minimum: 0 }, structuredOutput: { type: 'boolean', description: 'Require declared structured output support.' } }),
        }),
        strictModel: { oneOf: [
          { type: 'object', additionalProperties: false, required: ['provider', 'model'],
            properties: { provider: { type: 'string' }, model: { type: 'string' } } },
          { type: 'string' },
        ], description: 'Require this exact endpoint (a canonical {provider,model} or a configured alias) or return no route.' },
        preferredModel: { oneOf: [
          { type: 'object', additionalProperties: false, required: ['provider', 'model'],
            properties: { provider: { type: 'string' }, model: { type: 'string' } } },
          { type: 'string' },
        ], description: 'Prefer this endpoint (a canonical {provider,model} or a configured alias); fall back to ordinary eligible selection when it is unavailable. Mutually exclusive with strictModel.' },
        ...(agentRegistry.configured ? {
          strictAgent: { type: 'string', description: 'Require this canonical agent ID or configured alias, or return no route. Mutually exclusive with preferredAgent.' },
          preferredAgent: { type: 'string', description: 'Prefer this canonical agent ID or configured alias; fall back only to eligible authorized agents.' },
          reasoningEffort: { type: 'string', description: 'Require this explicitly supported reasoning effort.' },
          workspace: { type: 'string', description: 'Further restrict selection to an already authorized configured workspace.' },
        } : {}),
        editScope: { type: 'string', enum: ['routine', 'complex'], description: 'Only for task edit or unknown. Omit for review. Use complex for coupled changes across modules or a data migration. Use routine for focused changes such as a typo or documentation update.' },
        handoff: { type: 'object', additionalProperties: false, required: components,
          description: 'Optional child token estimates per component. Include positive task and output, and positive tool or image costs when required. The sum can raise the combined budget.',
          properties: Object.fromEntries(components.map(k => [k, { type: 'integer', minimum: ['task','output'].includes(k) ? 1 : 0 }])) },
        tokens: { type: 'integer', description: 'Positive combined input and output token budget.' }, tools: { type: 'boolean' }, images: { type: 'boolean' }, localOnly: { type: 'boolean' } } },
    output: { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (args.workId !== undefined && (typeof args.workId !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(args.workId))) throw Error('Invalid workId')
      if (!taskNames.includes(args.task) || !Number.isSafeInteger(args.tokens) || args.tokens < 1 ||
          typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 2000 ||
          !['localOnly', 'tools', 'images'].every(k => typeof args[k] === 'boolean')) throw Error('Invalid delegation requirements')
      const budget = childBudget(args)
      if (budget) args = { ...args, tokens: budget.required, outputTokens: budget.output }
      if (args.editScope !== undefined && (!['edit', 'unknown'].includes(args.task) || !['routine', 'complex'].includes(args.editScope))) {
        throw Error('Invalid editScope: only edit or unknown tasks accept routine or complex. Omit editScope for review and all other tasks.')
      }
      const active = engine === 'v2-active' && (!settings.activeTasks || settings.activeTasks.includes(args.task))
      if (args.maxCostUsd !== undefined && (!active || !Number.isFinite(args.maxCostUsd) || args.maxCostUsd < 0)) throw Error('Invalid maxCostUsd')
      if ([args.cacheReadTokens,args.cacheWriteTokens].some(n => n !== undefined && !(Number.isSafeInteger(n) && n >= 0)) ||
          ((args.cacheReadTokens ?? 0) + (args.cacheWriteTokens ?? 0) > 0 &&
            (args.outputTokens == null || (args.cacheReadTokens ?? 0) + (args.cacheWriteTokens ?? 0) + args.outputTokens > args.tokens))) throw Error('Invalid cache token split')
      if (args.strictModel !== undefined && args.preferredModel !== undefined) {
        throw Error('Invalid strictModel and preferredModel are mutually exclusive')
      }
      if (args.strictAgent !== undefined && args.preferredAgent !== undefined) {
        throw Error('Invalid strictAgent and preferredAgent are mutually exclusive')
      }
      const strictAgentRequest = args.strictAgent === undefined ? null : resolveAgentIdentity(args.strictAgent, agentRegistry)
      const preferredAgentRequest = args.preferredAgent === undefined ? null : resolveAgentIdentity(args.preferredAgent, agentRegistry)
      if (strictAgentRequest?.error === 'invalid') throw Error('Invalid strictAgent')
      if (preferredAgentRequest?.error === 'invalid') throw Error('Invalid preferredAgent')
      // Resolve an explicit model request (canonical object or alias string) once,
      // before selection. A malformed request is a tool error; a well-formed but
      // unresolvable request degrades to no route with a stable machine-readable reason.
      const strictRequest = args.strictModel === undefined ? null : resolveModelIdentity(args.strictModel, config.routes, aliases)
      if (strictRequest?.error === 'invalid') throw Error('Invalid strictModel')
      const preferredRequest = args.preferredModel === undefined ? null : resolveModelIdentity(args.preferredModel, config.routes, aliases)
      if (preferredRequest?.error === 'invalid') throw Error('Invalid preferredModel')
      const strictModel = strictRequest?.target ?? null
      const strictUnresolvedReason = strictRequest?.error ?? null
      const preferredModel = preferredRequest?.target ?? null
      // A well-formed but unresolvable preference (unknown or ambiguous target)
      // never fails selection: it is recorded as unresolved and ordinary selection runs.
      const preferredUnresolvedReason = preferredRequest && !preferredRequest.target ? preferredRequest.error : null
      if (args.role != null && !roles.includes(args.role) ||
          args.project != null && (typeof args.project !== 'string' || args.project.length > 128) ||
          args.outputTokens != null && !(Number.isSafeInteger(args.outputTokens) && args.outputTokens >= 0 && args.outputTokens <= args.tokens) ||
          args.structuredOutput !== undefined && (typeof args.structuredOutput !== 'boolean' || args.structuredOutput && !active)) throw Error('Invalid V2 routing requirements')
      const parentPolicy = await delegationContext(ctx, exec.agent?.session, lookup)
      // Capture the three locality inputs before the OR so the persisted snapshot and
      // the returned diagnostics can report the source of any local-only requirement.
      const locality = {
        configured: config.localOnly === true,
        requested: args.localOnly,
        inherited: parentPolicy.localOnly,
        effective: config.localOnly === true || args.localOnly || parentPolicy.localOnly,
        inheritanceReason: parentPolicy.inheritanceReason ?? null,
      }
      const scope = args.task === 'edit' && config.editModels && !config.taskModel?.edit
        ? args.editScope ?? editScope(args.summary) : null
      const taskModel = scope ? { edit: config.editModels[scope] } : config.taskModel
      const req = { ...args, strictModel: strictModel ?? undefined, preferredModel: preferredModel ?? undefined,
        localOnly: locality.effective, taskModel, withProfile: engine !== 'v1' }
      // respectHostAuthorization:false selects single-point mode: the configured
      // routes are the authorization list and the host subagent-model selection
      // setting is not consulted, so models are maintained in one place (here).
      const readAuthorization = () => {
        if (config.respectHostAuthorization === false) return config.routes.map(pair)
        try {
          const routes = ctx.get('subagentModelSelection')?.allowedRoutes()
          return Array.isArray(routes) ? routes.map(pair) : []
        } catch { return [] }
      }
      const authorized = readAuthorization()
      const initiallyAllowed = config.routes.filter(route => !preflightRoute(route, req, authorized))
      let authorizationChanged = false
      const checkAuthorization = () => {
        exec.signal?.throwIfAborted()
        if (config.respectHostAuthorization === false || !initiallyAllowed.length) return
        const current = readAuthorization()
        authorizationChanged ||= initiallyAllowed.some(route => !current.some(candidate => sameEndpoint(route, candidate)))
        if (authorizationChanged) throw Error('Routing authorization changed during selection')
      }
      const agentService = agentProviderService(ctx)
      const initialAgentList = agentProviderList(agentService)
      const readAgentAuthorization = () => {
        const currentService = agentProviderService(ctx)
        const listed = currentService === agentService ? agentProviderList(currentService) : { rows: [] }
        return agentRegistry.agents.filter(agent => agent.runtime === 'native' ||
          agentExecutionState(agentProviderDescriptor(agent, listed)) === 'requires-adapter-authorization').map(agent => agent.id)
      }
      let possibleAgents = agentRegistry.agents.filter(agent => agent.enabled && agent.authorized)
      const taskAgentBinding = agentRegistry.taskAgent.get(args.task)
      if (strictAgentRequest) {
        possibleAgents = strictAgentRequest.target
          ? possibleAgents.filter(agent => agent.id === strictAgentRequest.target.agentId) : []
      } else if (taskAgentBinding?.fallback === 'none') {
        const possibleKeys = new Set(taskAgentBinding.candidates.map(agent => agent.key))
        if (preferredAgentRequest?.target) {
          const preferredKey = agentRegistry.agents.find(agent => agent.id === preferredAgentRequest.target.agentId)?.key
          if (preferredKey) possibleKeys.add(preferredKey)
        }
        possibleAgents = possibleAgents.filter(agent => possibleKeys.has(agent.key))
      }
      if (args.strictModel && typeof args.strictModel === 'object') {
        possibleAgents = possibleAgents.filter(agent => agent.runtime === 'native')
      }
      const possibleAgentKeys = new Set(possibleAgents.map(agent => agent.key))
      const canonicalAgentKey = id => agentRegistry.agents.find(agent => agent.id === id)?.key ?? id.toLowerCase()
      const initiallyAuthorizedAgents = new Set(readAgentAuthorization()
        .map(canonicalAgentKey).filter(key => possibleAgentKeys.has(key)))
      const checkAgentAuthorization = () => {
        const current = new Set(readAgentAuthorization().map(canonicalAgentKey))
        for (const id of initiallyAuthorizedAgents) {
          if (!current.has(id)) throw Error('Routing authorization changed during selection')
        }
      }
      const checkAllAuthorization = () => {
        exec.signal?.throwIfAborted()
        checkAgentAuthorization()
        checkAuthorization()
      }
      const agentDiscovery = {}
      for (const agent of possibleAgents.filter(agent => agent.runtime !== 'native')) {
        const descriptor = agentProviderDescriptor(agent, initialAgentList)
        if (!agentService) agentDiscovery[agent.id] = { available: false }
        else if (!descriptor) continue
        else if (agentExecutionState(descriptor) !== 'requires-adapter-authorization') agentDiscovery[agent.id] = { available: false }
        else {
          const discovered = await discoverConfiguredAgent(agent, agentService, exec.signal)
          agentDiscovery[agent.id] = discovered.snapshot
          checkAllAuthorization()
        }
      }
      const agentDecision = selectAgent(agentRegistry, { ...args, localOnly: locality.effective }, {
        discovery: agentDiscovery,
        authorizedAgents: readAgentAuthorization(),
        authorizedModels: authorized,
        deferNativeModelChecks: true,
        signal: exec.signal,
      })
      checkAllAuthorization()
      const selectedAgent = agentDecision.selected
      const selectedRuntime = selectedAgent?.runtime ?? strictAgentRequest?.target?.runtime ??
        preferredAgentRequest?.target?.runtime ?? null
      const agentRequestMode = strictAgentRequest ? strictAgentRequest.mode ?? 'alias'
        : preferredAgentRequest ? 'preferred' : taskAgentBinding ? 'task' : 'default'
      const externalScoringOnly = engine === 'v2-active' && selectedAgent?.runtime !== 'native' && selectedAgent &&
        !strictAgentRequest && !preferredAgentRequest && !taskAgentBinding
      const terminalAgentDecision = agentDecision.active && (!selectedAgent || selectedAgent.runtime !== 'native') && !externalScoringOnly
      async function evaluateAgentShadow(nativeCandidates, profile, nativeFacts = {}) {
        if (engine === 'v1' || !agentDecision.active) return { agentShadow: null, agentReplay: null }
        const externalCandidates = agentDecision.eligible.filter(candidate => candidate.runtime !== 'native').map(candidate => {
          const agent = agentRegistry.agents.find(agent => agent.id === candidate.agentId)
          const resume = candidate.capabilities.operations.resume
          return {
            agentId: candidate.agentId, runtime: candidate.runtime, model: candidate.agentRoute.model,
            revision: candidate.agentRoute.revision ?? agent.revision,
            providerId: candidate.agentRoute.providerId, provider: candidate.agentRoute.provider,
            scores: agent.scores, contextReuse: resume,
          }
        })
        if (!externalCandidates.length) return { agentShadow: null, agentReplay: null }
        try {
          const candidates = [...nativeCandidates, ...externalCandidates]
          const agentFacts = await readAgentEvidence(ctx, await store(), exec.agent?.session?.id, externalCandidates, exec.signal)
          checkAllAuthorization()
          const preferredAgentModel = typeof args.preferredModel === 'string'
            ? externalCandidates.find(candidate => candidate.model?.toLowerCase() === args.preferredModel.trim().toLowerCase())?.model
              ?? args.preferredModel.trim() : undefined
          const request = { task: profile.task, tokens: req.tokens, outputTokens: req.outputTokens,
            preferredAgent: preferredAgentRequest?.target?.agentId,
            preferredModel: preferredModel ? pair(preferredModel) : undefined, preferredAgentModel }
          const facts = { ...nativeFacts, ...agentFacts }
          const now = Date.now()
          const agentReplay = { schemaVersion: 3, candidates, request, profile, facts, settings, now }
          const ranked = selectV2(candidates, request, profile, facts, settings, now)
          return {
            agentShadow: { mode: 'shadow', baseline: agentRouteIdentity(agentDecision.agentRoute),
              proposal: ranked.agentRoute, route: ranked.route, ranking: ranked.ranking,
              costComparable: ranked.costComparable, costEvidence: ranked.costEvidence,
              evidence: { status: agentFacts.evidence, coverage: agentFacts.coverage } },
            agentReplay,
          }
        } catch (error) {
          exec.signal?.throwIfAborted()
          checkAllAuthorization()
          return { agentShadow: { mode: 'shadow', error: 'evaluation-unavailable' }, agentReplay: null }
        }
      }
      if (terminalAgentDecision) {
        const agentRoute = agentDecision.agentRoute
        const nativeCandidates = agentDecision.eligible.filter(candidate => candidate.runtime === 'native').map(candidate =>
          config.routes.find(route => sameEndpoint(route, candidate.route))).filter(Boolean)
        const { agentShadow, agentReplay } = await evaluateAgentShadow(nativeCandidates, classify(req, null))
        const recommendationId = selectedAgent ? randomUUID() : null
        const decisionEventId = randomUUID()
        const diagnostics = {
          engine: 'agent', task: args.task, inputTask: args.task,
          requestMode: agentRequestMode,
          requestedAgent: agentDecision.requestedAgent,
          requestedModel: agentDecision.requestedModel,
          selectedAgent: selectedAgent?.agentId ?? null,
          selectedModel: agentRoute?.model ?? null,
          runtime: selectedRuntime,
          recommended: null,
          agentRoute,
          preferredAgentStatus: agentDecision.preferredAgentStatus,
          fallbackUsed: agentDecision.fallbackUsed,
          binding: {
            source: taskAgentBinding ? 'task-agent' : agentRequestMode,
            candidates: taskAgentBinding?.candidates.map(agent => agent.id) ?? [],
            strategy: taskAgentBinding ? 'priority' : null,
            fallback: taskAgentBinding?.fallback ?? null,
          },
          rejected: agentDecision.rejected,
          candidates: { total: agentRegistry.agents.length, eligible: agentDecision.eligible.length },
          locality,
        }
        const output = {
          reason: agentDecision.reason,
          route: null,
          agentRoute,
          requestedAgent: agentDecision.requestedAgent,
          requestedModel: agentDecision.requestedModel,
          selectedAgent: selectedAgent?.agentId ?? null,
          selectedModel: agentRoute?.model ?? null,
          runtime: selectedRuntime,
          capability: agentDecision.capability,
          effort: agentDecision.effort,
          rejected: agentDecision.rejected,
          preferredAgentStatus: agentDecision.preferredAgentStatus,
          fallbackUsed: agentDecision.fallbackUsed,
          agentRequestMode,
          ...(agentShadow ? { agentShadow } : {}),
          policyId, recommendationId, decisionEventId, verdict: 'pending', task: args.task,
          summary: args.summary.slice(0, 120),
          ...(exec.callId ? { toolCallId: exec.callId } : {}),
          requestLocalityRequirement: locality.effective,
          inheritanceReason: parentPolicy.inheritanceReason ?? null,
          inheritanceSource: parentPolicy.inheritanceSource ?? null,
          inheritedLocalityRequirement: parentPolicy.inheritedLocalityRequirement ?? null,
          executionState: diagnostics, diagnostics,
          ...(args.workId ? { workId: args.workId } : {}),
        }
        if (recommendationId) output.descriptionPrefix = '[route-' + recommendationId + ']'
        checkAllAuthorization()
        await persist({ id: decisionEventId, recommendationId, localOnly: req.localOnly,
          kind: 'delegation-recommendation', ...output, requestedModel: agentDecision.requestedModel,
          requestMode: null, agentRequestMode, ...(agentReplay ? { agentReplay } : {}),
          sessionId: exec.agent?.session?.id ?? null }, checkAllAuthorization)
        checkAllAuthorization()
        publishRoutingDecision(ctx, { decisionEventId, recommendationId,
          requestedModel: isObject(agentDecision.requestedModel) ? agentDecision.requestedModel : null,
          route: null, reason: agentDecision.reason, sessionId: exec.agent?.session?.id })
        return output
      }
      let classifierDispatched = false
      const sendAuthorized = (url, options) => {
        checkAllAuthorization()
        classifierDispatched = true
        return fetch(url, options)
      }
      const rejected = []
      const pool = await resolvePool(ctx, config.routes, req, authorized, exec.signal,
        agentDecision.active ? args.reasoningEffort : undefined, rejected, checkAllAuthorization)
      checkAllAuthorization()
      const jevLogicalId = randomUUID()
      const getKey = async () => {
        const credentials = ctx.get('credentials')
        if (credentials) return (await credentials.resolve('OPENROUTER_API_KEY'))?.value
        return process.env.OPENROUTER_API_KEY
      }
      const taskBinding = parseTaskBinding(taskModel?.[args.task])
      let decision = await pickRoute(pool, req, !active && !strictUnresolvedReason && config.jev === true, getKey, exec.signal, sendAuthorized, async dispatch => {
        if (authorizationChanged && !classifierDispatched) return
        await persist({ kind: 'auxiliary', purpose: 'model-decision', logicalId: jevLogicalId,
          sessionId: exec.agent?.session?.id ?? null, ...dispatch })
      })
      // Strict exact-endpoint boundary: V1's pin/tier/Jev strategies must not escape
      // an explicit strict target, and must not silently fall back to another model.
      if (strictModel || strictUnresolvedReason) {
        decision = enforceStrict(strictModel, decision, pool, rejected, strictUnresolvedReason, taskBinding)
      }
      const v1Binding = strictModel ? { kind: 'pin', provider: strictModel.provider, model: strictModel.model }
        : taskBinding
      // A resolved preferredModel is represented as a soft preference descriptor for
      // the V1 decision; it is never turned into a hard binding or enforceStrict input.
      const preferenceBinding = args.preferredModel !== undefined
        ? { kind: 'preferred', ...(preferredModel ? { provider: preferredModel.provider, model: preferredModel.model } : {}) }
        : null
      const preferenceAppliedV1 = decision.selection?.source === 'preferred'
      const selectionBinding = preferenceAppliedV1 ? preferenceBinding
        : (v1Binding ?? preferenceBinding)
      const v1Selection = describeSelection(selectionBinding, decision.selection, decision.reason, decision.route, rejected)
      let comparison, replay, agentShadow, agentReplay, history, v2EditScope = null
      if (engine !== 'v1' && !strictUnresolvedReason) {
        try {
          const facts = (await store()).facts(exec.agent?.session?.id, args.project, pool)
          let profile = classify(req, facts.previous)
          // A resolved strict target is exact-or-null, but V2 still gates the strict
          // target on tier/quality derived from the FINAL task, so an accepted semantic
          // refinement can move a mid-tier strict target from rejected (tier) to eligible.
          // Restore the refinement in active mode: V1 and shadow still skip it because
          // there the V2 comparison can never change the returned decision.
          const canRefine = strictModel ? pool.some(route => sameEndpoint(route, strictModel)) : pool.length > 0
          classifierDispatched = false
          if (active && canRefine) profile = await refine(profile, req, settings, getKey, exec.signal, sendAuthorized)
          if (profile.semanticCall && classifierDispatched) {
            await record({ kind: 'auxiliary', purpose: 'task-classification', logicalId: randomUUID(), attempt: 1,
              sessionId: exec.agent?.session?.id ?? null, dispatched: { provider: 'openrouter', model: profile.semanticCall.model },
              outcome: profile.semanticStatus ?? 'classified', decisionCostUsd: profile.semanticCall.costUsd })
          }
          exec.signal?.throwIfAborted()
          // V2 binding: taskModel.edit (strategy or pin) takes precedence and is never in scope;
          // a new editModels strategy is a hard constraint, but an OLD editModels pin stays a
          // soft preference only (via preferredEdit) and never becomes a V2 pin. The edit scope
          // is resolved from the FINAL task after classification/refinement, so an inferred
          // edit (e.g. task 'unknown' → 'edit', or design/review that intends to produce
          // changes) still applies editModels.
          v2EditScope = profile.task === 'edit' && config.editModels && !config.taskModel?.edit
            ? args.editScope ?? editScope(args.summary) : null
          let v2Binding = null
          if (v2EditScope) {
            const editBinding = parseTaskBinding(config.editModels[v2EditScope])
            if (editBinding?.kind === 'strategy') v2Binding = editBinding
          } else {
            v2Binding = parseTaskBinding(config.taskModel?.[profile.task])
          }
          // Persist just the inputs needed for offline replay, never the summary.
          const scoringRequest = { task: profile.task, tokens: req.tokens, outputTokens: req.outputTokens,
            cacheReadTokens: args.cacheReadTokens, cacheWriteTokens: args.cacheWriteTokens, maxCostUsd: req.maxCostUsd,
            structuredOutput: req.structuredOutput, strictModel: req.strictModel && pair(req.strictModel), taskModel: config.taskModel,
            preferredModel: preferredModel ? pair(preferredModel) : null,
            binding: v2Binding, preferredEdit: v2EditScope ? config.editModels[v2EditScope] : null }
          const candidates = pool.map(({ provider, model, tier, revision, capabilities, pricing, canonicalModel,
            roles, projects, images, structuredOutput, runtimeProfile }) => ({ provider, model, tier, revision,
              capabilities, pricing, canonicalModel, roles, projects, images, structuredOutput, runtimeProfile }))
          const relevant = new Set(candidates.map(r => r.provider + '/' + r.model))
          facts.feedback = Object.fromEntries(Object.entries(facts.feedback).filter(([id]) => relevant.has(id))
            .map(([id, samples]) => [id, samples.filter(s => s.task === profile.task)]))
          if (engine === 'v2-shadow') await addShadowHealth(ctx,candidates,facts)
          exec.signal?.throwIfAborted()
          replay = { schemaVersion: 2, candidates, request: scoringRequest, profile, facts, settings, now: Date.now() }
          const ranked = selectV2(candidates, scoringRequest, profile, facts, settings, replay.now)
          // Compare learned and configured scores without changing the authorized selection.
          if (Object.values(facts.feedback).some(rows => rows.length >= (settings.minSamples ?? 5))) {
            const trial = selectV2(candidates,scoringRequest,profile,facts,{...settings,learning:true},replay.now)
            const winner = trial.ranking.find(r => r.provider === trial.route?.provider && r.model === trial.route?.model)
            if (winner?.learned && !winner.reasons.length) history = { model:pair(winner), samples:winner.samples, task:profile.task, revision:winner.revision, advisory:true }
          }
          const v2Selection = describeSelection(v2Binding, ranked.selection, ranked.route ? 'v2-ranked' : 'v2-no-eligible-route', ranked.route, rejected, ranked.ranking)
          comparison = { ...ranked, mode: active ? 'active' : 'shadow', baseline: pair(decision.route),
            baselineSelection: v1Selection, selection: v2Selection, rejected }
          ;({ agentShadow, agentReplay } = await evaluateAgentShadow(candidates, profile, facts))
          if (active) decision = { route: ranked.route, reason: ranked.route ? 'v2-ranked' : 'v2-no-eligible-route' }
        } catch (error) {
          exec.signal?.throwIfAborted()
          comparison = { mode: active ? 'active' : 'shadow', error: 'evaluation-unavailable', baseline: pair(decision.route),
            baselineSelection: v1Selection, selection: v1Selection }
          if (active) decision = { route: null, reason: 'v2-unavailable' }
        }
      } else if (engine !== 'v1') {
        // An unresolved strict request has no V2 comparison to compute and no replay
        // artifact to persist. Emit only the mode marker so the null decision is never
        // replaced by a ranked fallback and shadow still records its mode.
        comparison = { mode: active ? 'active' : 'shadow', route: null, baseline: pair(decision.route),
          selection: v1Selection }
      }
      checkAllAuthorization()
      // Diagnose the task→model pin relative to the configured routes and the
      // resolved pool so the delegation detail can explain any override.
      const requestedTask = active ? comparison?.profile?.task ?? args.task : args.task
      // Machine-readable distinction for the explicit preference: applied selects
      // the target, unresolved means the input did not resolve, and fallback means
      // a resolved target was not the final selection.
      const preferredModelStatus = args.preferredModel === undefined ? null
        : preferredUnresolvedReason ? 'unresolved'
        : preferredModel && decision.route && sameEndpoint(decision.route, preferredModel) ? 'applied'
        : 'fallback'
      const preferredModelError = preferredUnresolvedReason
      // Persist the resolved requested identity and its request mode. Legacy records
      // simply lack requestMode and are never reinterpreted.
      let requestedModel = null, requestMode = null
      if (args.strictModel !== undefined) {
        if (typeof args.strictModel === 'string') {
          requestMode = strictRequest?.mode ?? 'alias'
          requestedModel = strictModel ?? null
        } else {
          requestMode = strictRequest?.mode ?? 'strict'
          requestedModel = strictModel ?? parseTaskTarget(args.strictModel)
        }
      } else if (args.preferredModel !== undefined) {
        requestMode = 'preferred'
        requestedModel = preferredModel ?? null
      } else {
        const pin = parseTaskTarget((active ? config.taskModel : taskModel)?.[requestedTask])
        if (pin) { requestMode = 'preferred'; requestedModel = pin }
      }
      let pinStatus
      if (requestedModel) {
        const configured = config.routes.some(r => r.provider === requestedModel.provider && r.model === requestedModel.model)
        const applied = decision.route && decision.route.provider === requestedModel.provider
          && decision.route.model === requestedModel.model
        if (!configured) pinStatus = 'pin-not-configured'
        else if (applied) pinStatus = 'applied'
        else pinStatus = rejected.find(r => r.provider === requestedModel.provider && r.model === requestedModel.model)?.reason
          ?? comparison?.ranking?.find(r => r.provider === requestedModel.provider && r.model === requestedModel.model)?.reasons[0]
          ?? (args.preferredModel !== undefined ? 'preferred-not-selected' : 'pin-not-configured')
      }
      const recommendationId = decision.route ? randomUUID() : null
      const decisionEventId = randomUUID()
      const selection = active && comparison && !comparison.error ? comparison.selection : v1Selection
      // The FINAL task: V2 reports the classified/refined task, V1 keeps the caller task.
      const effectiveTask = engine !== 'v1' ? (comparison?.profile?.task ?? args.task) : args.task
      // The edit scope that actually executes: V2 derives it from the final task so an
      // inferred edit still binds editModels; V1 keeps the caller-task scope.
      const effectiveEditScope = engine !== 'v1' ? v2EditScope : scope
      // First terminal exclusion per configured endpoint, counted by reason. `rejected`
      // holds base-pool rejections (auth, locality, disabled, context, capability) and the
      // V2 ranking carries the remaining hard-constraint reasons (cooldown, budget, etc.).
      // Each configured endpoint is counted exactly once by its first terminal exclusion,
      // so total === eligible + sum(excluded) even when a route trips several constraints.
      const exclusionCounts = {}
      for (const r of rejected) exclusionCounts[r.reason] = (exclusionCounts[r.reason] ?? 0) + 1
      for (const row of comparison?.ranking ?? []) {
        if (row.reasons?.length) exclusionCounts[row.reasons[0]] = (exclusionCounts[row.reasons[0]] ?? 0) + 1
      }
      const excludedTotal = Object.values(exclusionCounts).reduce((sum, n) => sum + n, 0)
      // The engine whose decision is actually returned: shadow keeps the V1 winner (the V2
      // comparison is stored separately in `v2`), active returns the V2 pick.
      const returnedEngine = active ? 'v2' : 'v1'
      const diagnostics = {
        engine: returnedEngine,
        task: effectiveTask,
        inputTask: args.task,
        ...(requestMode ? { requestMode } : {}),
        ...(requestedModel ? { requested: pair(requestedModel) } : {}),
        ...(args.preferredModel !== undefined ? {
          preferredModel: preferredModel ? pair(preferredModel) : null,
          preferredModelStatus,
          ...(preferredModelError ? { preferredModelError } : {}),
        } : {}),
        ...(effectiveEditScope ? { editScope: effectiveEditScope, editScopeSource: args.editScope ? 'caller' : 'summary' } : {}),
        binding: {
          source: selection.source ?? null,
          candidates: (selection.candidates ?? []).map(c => ({ provider: c.provider, model: c.model })),
          strategy: selection.actualStrategy ?? null,
          fallback: selection.configuredFallback ?? null,
        },
        strategy: selection.actualStrategy ?? null,
        configuredStrategy: selection.configuredStrategy ?? null,
        fallback: selection.configuredFallback ?? null,
        fallbackUsed: selection.fallbackUsed ?? false,
        ...(pinStatus ? { pinStatus } : {}),
        recommended: pair(decision.route),
        candidates: { total: config.routes.length, eligible: config.routes.length - excludedTotal, excluded: exclusionCounts },
        locality,
      }
      const nativeAgent = selectedAgent?.runtime === 'native' ? selectedAgent
        : agentDecision.active && decision.route ? { agentId: 'dsh', runtime: 'native', capabilities: null } : null
      const finalAgentCandidate = agentDecision.active && decision.route
        ? agentDecision.eligible.find(candidate => candidate.route && sameEndpoint(candidate.route, decision.route)) : null
      const finalPoolRoute = decision.route ? pool.find(route => sameEndpoint(route, decision.route)) : null
      const finalAgentCapability = finalPoolRoute ? {
        tools: finalPoolRoute.tools === true,
        images: finalPoolRoute.images === true,
        contextWindow: finalPoolRoute.contextWindow ?? null,
        inferenceLocation: finalPoolRoute.local === true ? 'local' : 'remote',
        executionLocation: 'local',
        workspace: null,
        operations: { explicitModel: true, effort: null, resume: null },
      } : finalAgentCandidate?.capabilities ?? nativeAgent?.capabilities ?? null
      const externalAgentRejected = agentDecision.active
        ? agentDecision.rejected.filter(candidate => candidate.runtime !== 'native') : []
      const combinedRejected = agentDecision.active ? [...externalAgentRejected, ...rejected] : rejected
      if (agentDecision.active) Object.assign(diagnostics, {
        agentRequestMode,
        requestedAgent: agentDecision.requestedAgent,
        requestedModel,
        selectedAgent: nativeAgent?.agentId ?? null,
        selectedModel: decision.route?.model ?? null,
        runtime: nativeAgent?.runtime ?? strictAgentRequest?.target?.runtime ?? preferredAgentRequest?.target?.runtime ?? null,
        agentRoute: null,
        preferredAgentStatus: agentDecision.preferredAgentStatus,
        agentFallbackUsed: agentDecision.fallbackUsed,
        agentRejected: externalAgentRejected,
      })
      const output = { ...(active ? { engineVersion: engine } : {}), reason: decision.reason, route: pair(decision.route), policyId, recommendationId,
        ...(agentDecision.active ? {
          agentRoute: null,
          requestedAgent: agentDecision.requestedAgent,
          requestedModel,
          selectedAgent: nativeAgent?.agentId ?? null,
          selectedModel: decision.route?.model ?? null,
          runtime: nativeAgent?.runtime ?? strictAgentRequest?.target?.runtime ?? preferredAgentRequest?.target?.runtime ?? null,
          capability: finalAgentCapability,
          effort: decision.route ? args.reasoningEffort ?? null : null,
          rejected: combinedRejected,
          preferredAgentStatus: agentDecision.preferredAgentStatus,
          fallbackUsed: agentDecision.fallbackUsed,
          agentRequestMode,
        } : {}),
        ...(agentShadow ? { agentShadow } : {}),
        decisionEventId, verdict: 'pending', task: effectiveTask,
        ...(args.task !== effectiveTask ? { requestTask: args.task } : {}),
        ...(args.preferredModel !== undefined ? {
          preferredModel: preferredModel ? pair(preferredModel) : null,
          preferredModelStatus,
          ...(preferredModelError ? { preferredModelError } : {}),
        } : {}),
        summary: args.summary.slice(0, 120),
        ...(exec.callId ? { toolCallId: exec.callId } : {}),
        ...(Number.isFinite(decision.decisionCostUsd) ? { decisionCostUsd: decision.decisionCostUsd } : {}),
        ...(effectiveEditScope ? { editScope: effectiveEditScope, editScopeSource: args.editScope ? 'caller' : 'summary' } : {}),
        ...(pinStatus ? { pinStatus } : {}),
        requestLocalityRequirement: locality.effective,
        inheritanceReason: parentPolicy.inheritanceReason ?? null,
        inheritanceSource: parentPolicy.inheritanceSource ?? null,
        inheritedLocalityRequirement: parentPolicy.inheritedLocalityRequirement ?? null,
        executionState: diagnostics, diagnostics }
      const sid = exec.agent?.session?.id
      const usage = await executionAdvice(ctx,sid)
      const guidance = {}
      if (budget) {
        const selected = pool.find(r => r.provider === output.route?.provider && r.model === output.route.model)
        guidance.childBudget = { ...budget, window: selected?.contextWindow ?? null,
          remaining: selected ? selected.contextWindow - budget.required : null }
      }
      if (usage) guidance.usage = usage
      // Parent pressure is only a handoff hint. Never discount a child request.
      try {
        const hint = ctx.get('context')?.inspect?.(exec.agent?.session)
        if (hint?.then) Promise.resolve(hint).catch(() => {})
        else if (hint?.pressure === 'high') guidance.parentContext = 'high-pressure-keep-handoff-concise'
      } catch { /* optional context service */ }
      if (history && output.route) guidance.history = history
      if (locality.configured || locality.inherited) guidance.locality = 'mandatory-local-inference'
      else if (locality.requested && !decision.route) guidance.locality = 'check-caller-requirement-local-tests-alone-do-not-require-local-inference'
      if (args.workId) {
        output.workId = args.workId
        try {
          const prior = (await store()).priorWork(sid,args.workId,effectiveTask,locality.effective,output.route)
          if (prior) guidance.priorWork = prior
        } catch { /* optional hint only */ }
      }
      if (Object.keys(guidance).length) output.advice = guidance
      if (recommendationId) {
        output.descriptionPrefix = '[route-' + recommendationId + ']'
      }
      // The digest is capped at 120 characters here and in the persisted row;
      // the observability projection only keeps identifiers, never this text.
      checkAllAuthorization()
      await persist({ id: decisionEventId, recommendationId, localOnly: req.localOnly, kind: 'delegation-recommendation',
        ...output, selection, ...(comparison ? { v2: comparison, replay } : {}), rejected: combinedRejected,
        requestedModel, requestMode, ...(agentDecision.active ? { agentRequestMode } : {}),
        ...(agentReplay ? { agentReplay } : {}),
        preferredModel: preferredModel ? pair(preferredModel) : null,
        ...(args.preferredModel !== undefined ? {
          preferredModelStatus,
          ...(preferredModelError ? { preferredModelError } : {}),
        } : {}),
        sessionId: exec.agent?.session?.id ?? null }, checkAllAuthorization)
      checkAllAuthorization()
      publishRoutingDecision(ctx, { decisionEventId, recommendationId, requestedModel, route: decision.route,
        reason: decision.reason, mode: comparison?.mode, sessionId: exec.agent?.session?.id ?? null })
      return output
    },
  }))
  ctx.effect(() => ctx.systemPrompt.section({ name: 'model-routing', order: 900, interpolate: false,
    text: 'Before delegating, call select_subagent_model with the task requirements; list_available_agents reports configured Agent capabilities. Set localOnly whenever the task must stay local. For a non-null route, pass its provider and model to the original subagent tool. For a non-null agentRoute, call the Host-native toolName with its returned provider; never use agentRoute as an LLM provider/model endpoint. External Codex and Kimi delegations are one-shot and have no per-call model, effort or resume unless that capability is explicitly supported. Start the description with the exact descriptionPrefix, followed by a space and the task label. If route and agentRoute are null, or the host rejects the dispatch, report the issue and stop delegation.' }))
}

// Bound the entire optional lookup. Late replies must never change replay facts.
// Use one source per endpoint to avoid counting the same attempt twice.
async function addShadowHealth(ctx,candidates,facts) {
  let timer
  try {
    const service = ctx.get('observabilityHealth')
    if (!service?.snapshot || candidates.length > 12) return
    const rows = await Promise.race([
      Promise.all(candidates.map(async ({provider,model}) => {
        const row = await service.snapshot({provider,model,windowMinutes:60})
        return [provider+'/'+model,row]
      })),
      new Promise(resolve => { timer = setTimeout(()=>resolve([]),40) })
    ])
    for (const [id,row] of rows) {
      if (!row || row.partial || !Number.isInteger(row.samples) || row.samples < 10 || row.samples > 1000 ||
          !Number.isInteger(row.failed) || row.failed < 0 || row.failed > row.samples) continue
      const local = facts.endpoints[id]
      facts.endpoints[id] = { ...local, calls:row.samples, ok:row.samples-row.failed,
        localReliability:{calls:local?.calls ?? 0,ok:local?.ok ?? 0},
        healthSource:'observability-60m' }
    }
  } catch { /* retain routing's local observations */ }
  finally { clearTimeout(timer) }
}
