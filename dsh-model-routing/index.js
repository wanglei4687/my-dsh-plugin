import { randomUUID, createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { defaultAuxiliaryTiers, hasImageContent, parseTaskTarget, pickRoute, taskTiers, tiers, validateConfig } from './policy.js'
import { auxiliary, resolvePool, streamPool } from './auxiliary.js'
import { openRoutingStore, routingStoragePaths } from './routing-store.js'

export const name = 'model-routing'
export const inject = ['tools', 'systemPrompt', 'llm', 'tokenMeter', 'sessions', 'sessionProjections']

// DSH persists the delegation description in the child's own descriptor before its first request.
const tagPattern = /^\[route-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\](?:\s|$)/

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
  if (!session) return { localOnly: true }
  if (session.header.origin !== 'subagent' && !session.header.delegationDepth) return { localOnly: false }
  // Unknown child policy restricts new routing decisions even on resume.
  const identity = ctx.sessionProjections.snapshot(session, ['subagent']).values.subagent
  const tag = identity && session.isOwnSeq(identity.seq) && tagPattern.exec(identity.label ?? '')
  if (!tag) return { localOnly: true }
  const issued = await lookup(tag[1])
  if (!issued || issued.parent !== session.header.parentSession) return { localOnly: true, pinned: true }
  return { localOnly: issued.localOnly, pinned: issued.localOnly, recommendationId: tag[1] }
}

export function apply(ctx, raw = {}) {
  const config = { routes: [], ...raw }
  validateConfig(config)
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
  async function persist(data) {
    const db = await store()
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
  function pair(r) {
    return r ? { provider: r.provider, model: r.model } : null
  }
  // Shadow proposals pass through the fail-closed capacity marker so the UI can
  // flag image-bearing candidates whose context budget was never verified.
  function proposal(r) {
    return r ? { provider: r.provider, model: r.model,
      ...(r.contextVerified === false ? { contextVerified: false } : {}) } : null
  }
  // Normalize the task→model pin target (the "specified model") so successful
  // fallbacks still record which model was designated for the task.
  function taskModelTarget(config, task) {
    return parseTaskTarget(config.taskModel?.[task])
  }

  const routed = new WeakSet()
  const purposeTiers = config.auxiliaryTiers ?? defaultAuxiliaryTiers
  ctx.on('session/event', async (session, event) => {
    if (!session.isOwnSeq(event.seq)) return
    if (event.type !== 'subagent/descriptor' && event.type !== 'turn/end') return
    const policy = await delegationContext(ctx, session, lookup)
    if (!policy.recommendationId) return
    const link = { recommendationId: policy.recommendationId, sessionId: session.id,
      parentSessionId: session.header.parentSession ?? null }
    if (event.type === 'turn/end') {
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
      const pool = await streamPool(ctx, options, config, localOnly, floor)
      return yield* auxiliary(ctx, options, pool, routed, audit)
    }
    // A private child's original call (including authorization review) must itself be local.
    if ((policy.pinned || (policy.recommendationId && config.localOnly)) && !config.routes.some(r =>
      r.local === true && r.provider === options.provider && r.model === options.model)) {
      await audit({ kind: 'privacy-block', sessionId: options.sessionId, purpose: options.purpose ?? null })
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'LOCAL_ROUTE_REQUIRED', message: 'The delegated task requires a declared local model.' } } }
      return
    }
    if (config.shadow === false && !policy.recommendationId) return yield* next()
    const start = Date.now()
    let outcome = 'interrupted', usage = null
    try {
      for await (const chunk of next()) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') outcome = chunk.reason.kind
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
          ...(proposals ? { proposals } : {}), outcome, usage, elapsedMs })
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
            const state = (await store()).state({ sessionId, kinds, limit, before })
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
              routesConfigured: config.routes.length,
              policyId,
              respectHostAuthorization: config.respectHostAuthorization !== false,
              routes: config.routes.map(r => ({ provider: r.provider, model: r.model, tier: r.tier,
                tools: r.tools === true, images: r.images === true, local: r.local === true,
                contextWindow: r.contextWindow ?? null, description: r.description ?? null })),
              taskModel: Object.fromEntries(Object.entries(config.taskModel ?? {}).map(([task, t]) =>
                [task, typeof t === 'string' ? t : `${t.provider}/${t.model}`])),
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
  if (!config.routes.length) return
  ctx.effect(() => ctx.tools.register({
    name: 'select_subagent_model',
    description: 'Select an authorized concrete model for a child task before delegation. Supply its expected total context including output.',
    parameters: { type: 'object', additionalProperties: false, required: ['task', 'summary', 'tokens', 'tools', 'images', 'localOnly'],
      properties: { task: { type: 'string', enum: [...taskTiers.keys()] }, summary: { type: 'string', description: 'Short task summary (1 to 2000 characters).' },
        tokens: { type: 'integer', description: 'Positive combined input and output token budget.' }, tools: { type: 'boolean' }, images: { type: 'boolean' }, localOnly: { type: 'boolean' } } },
    output: { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      if (!taskTiers.has(args.task) || !Number.isSafeInteger(args.tokens) || args.tokens < 1 ||
          typeof args.summary !== 'string' || !args.summary.trim() || args.summary.length > 2000 ||
          !['localOnly', 'tools', 'images'].every(k => typeof args[k] === 'boolean')) throw Error('Invalid delegation requirements')
      const parentPolicy = await delegationContext(ctx, exec.agent?.session, lookup)
      const req = { ...args, localOnly: config.localOnly === true || args.localOnly || parentPolicy.localOnly,
        taskModel: config.taskModel }
      // respectHostAuthorization:false selects single-point mode: the configured
      // routes are the authorization list and the host subagent-model selection
      // setting is not consulted, so models are maintained in one place (here).
      let authorized
      if (config.respectHostAuthorization === false) {
        authorized = config.routes.map(r => ({ provider: r.provider, model: r.model }))
      } else {
        authorized = []
        try { authorized = ctx.get('subagentModelSelection')?.allowedRoutes() ?? [] } catch { authorized = [] }
      }
      const rejected = []
      const pool = await resolvePool(ctx, config.routes, req, authorized, exec.signal, undefined, rejected)
      const jevLogicalId = randomUUID()
      const decision = await pickRoute(pool, req, config.jev === true, async () => {
        const credentials = ctx.get('credentials')
        if (credentials) return (await credentials.resolve('OPENROUTER_API_KEY'))?.value
        return process.env.OPENROUTER_API_KEY
      }, exec.signal, fetch, async dispatch => {
        await persist({ kind: 'auxiliary', purpose: 'model-decision', logicalId: jevLogicalId,
          sessionId: exec.agent?.session?.id ?? null, ...dispatch })
      })
      // Diagnose the task→model pin relative to the configured routes and the
      // resolved pool so the delegation detail can explain any override.
      const requestedModel = taskModelTarget(config, args.task)
      let pinStatus
      if (requestedModel) {
        const configured = config.routes.some(r => r.provider === requestedModel.provider && r.model === requestedModel.model)
        const applied = decision.route && decision.route.provider === requestedModel.provider
          && decision.route.model === requestedModel.model
        if (!configured) pinStatus = 'pin-not-configured'
        else if (applied) pinStatus = 'applied'
        else pinStatus = rejected.find(r => r.provider === requestedModel.provider && r.model === requestedModel.model)?.reason
          ?? 'pin-not-configured'
      }
      const recommendationId = decision.route ? randomUUID() : null
      const decisionEventId = randomUUID()
      const output = { reason: decision.reason, route: pair(decision.route), policyId, recommendationId,
        decisionEventId, verdict: 'pending', task: args.summary.slice(0, 120),
        ...(exec.callId ? { toolCallId: exec.callId } : {}),
        ...(Number.isFinite(decision.decisionCostUsd) ? { decisionCostUsd: decision.decisionCostUsd } : {}),
        ...(pinStatus ? { pinStatus } : {}) }
      if (recommendationId) {
        output.descriptionPrefix = '[route-' + recommendationId + ']'
      }
      // The digest is capped at 120 characters here and in the persisted row;
      // the observability projection only keeps identifiers, never this text.
      await persist({ id: decisionEventId, recommendationId, localOnly: req.localOnly, kind: 'delegation-recommendation',
        summary: output.task, ...output, task: args.task, rejected, requestedModel,
        sessionId: exec.agent?.session?.id ?? null })
      return output
    },
  }))
  ctx.effect(() => ctx.systemPrompt.section({ name: 'model-routing', order: 900, interpolate: false,
    text: 'Before delegating with subagent, call select_subagent_model with the task requirements. Set localOnly whenever the task must stay local. Pass the returned provider and model to the native subagent tool. Start its description with the exact descriptionPrefix, followed by a space and the task label. If route is null or the host rejects it, report the issue and stop delegation.' }))
}
