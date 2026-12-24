import { providerProfile } from './intelligent-routing.js'
import { randomUUID } from 'node:crypto'
import { checkResolvedRoute, estimateRequestTokens, planRoute, preflightRoute, shadowRequirements, tiers } from './policy.js'

// Resolve only routes already permitted to receive this request. When a
// `rejected` array is supplied, each skipped candidate records the first
// failure reason so the caller can surface why no route was eligible.
const METADATA_CONCURRENCY = 4

export async function resolvePool(ctx, routes, req, authorized, signal, effort, rejected, checkAuthorization) {
  const outcomes = new Array(routes.length)
  let next = 0
  async function worker() {
    while (true) {
      const index = next++
      if (index >= routes.length) return
      signal?.throwIfAborted()
      const route = routes[index]
      const preflight = preflightRoute(route, req, authorized)
      if (preflight) {
        outcomes[index] = { reason: preflight }
        continue
      }
      checkAuthorization?.()
      let info
      try {
        info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
      } catch {
        signal?.throwIfAborted()
        outcomes[index] = { reason: 'metadata-unavailable' }
        continue
      }
      const { candidate, reason } = checkResolvedRoute(route, req, info, effort)
      if (reason) outcomes[index] = { reason }
      else {
        if (req.withProfile) candidate.runtimeProfile = providerProfile(info)
        outcomes[index] = { candidate }
      }
    }
  }
  const workers = Array.from({ length: Math.min(METADATA_CONCURRENCY, routes.length) }, worker)
  const settled = await Promise.allSettled(workers)
  const failure = settled.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
  const pool = []
  for (const [index, outcome] of outcomes.entries()) {
    const route = routes[index]
    if (outcome.candidate) pool.push(outcome.candidate)
    else rejected?.push({ provider: route.provider, model: route.model, reason: outcome.reason })
  }
  return pool
}

// This adapter owns credential lookup, network I/O and auxiliary evidence.
async function refineTier(rule, candidates, args, getKey, signal, send, record) {
  const note = async fields => { try { await record?.(fields) } catch { /* diagnostics never block routing */ } }
  try {
    const key = await getKey()
    if (!key) return { reason: 'jev-key-unavailable', route: rule }
    const criteria = Object.fromEntries(candidates.map((r, i) =>
      ['candidate_' + i, r.description || r.provider + '/' + r.model]))
    const timeout = AbortSignal.timeout(5000)
    const response = await send('https://openrouter.ai/api/alpha/decisions', {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'typesafe/jev-1.14', state: args.summary, questions: {
        route: { type: 'choice', instructions: 'Choose the model best suited to completing this task.', criteria },
      } }),
    })
    if (!response.ok) throw Error('decision unavailable')
    const body = await response.json()
    const answer = body.answers?.route
    const selected = candidates.find((_, i) => answer?.choice === 'candidate_' + i)
    signal?.throwIfAborted()
    const confident = selected && answer.type === 'choice' && Number.isFinite(answer.confidence)
      && answer.confidence >= 0.7 && answer.confidence <= 1
    const result = { reason: confident ? 'jev' : 'jev-uncertain', route: confident ? selected : rule,
      decisionCostUsd: body.usage?.cost ?? null }
    // The remote classifier is one auxiliary dispatch: record it separately from
    // the model attempt it informs, so a shadow proposal never looks like a call.
    await note({ attempt: 1, dispatched: { provider: 'openrouter', model: 'typesafe/jev-1.14' },
      outcome: result.reason })
    return result
  } catch {
    signal?.throwIfAborted()
    await note({ attempt: 1, dispatched: { provider: 'openrouter', model: 'typesafe/jev-1.14' },
      outcome: 'jev-unavailable' })
    return { reason: 'jev-unavailable', route: rule }
  }
}

export async function pickRoute(pool, args, useJev, getKey, signal, send = fetch, record) {
  signal?.throwIfAborted()
  const plan = planRoute(pool, args, useJev)
  const decision = plan.refinement
    ? await refineTier(plan.decision.route, plan.refinement, args, getKey, signal, send, record)
    : plan.decision
  return plan.selection ? { ...decision, selection: plan.selection } : decision
}

function routingFailure() {
  return { type: 'finish', reason: { kind: 'error', failure: {
    code: 'NO_ELIGIBLE_ROUTE', message: 'No configured route satisfies the auxiliary request requirements.',
  } } }
}

export async function streamPool(ctx, options, config, localOnly, floor, rejected) {
  const req = shadowRequirements(options, localOnly, o => estimateRequestTokens(o, ctx.tokenMeter))
  const candidates = config.routes.filter(route => tiers.indexOf(route.tier) >= tiers.indexOf(floor))
  const pool = await resolvePool(ctx, candidates, req, candidates, options.signal, options.reasoningEffort, rejected)
  return pool.sort((a, b) => tiers.indexOf(a.tier) - tiers.indexOf(b.tier))
}

export async function* auxiliary(ctx, options, pool, routed, record, rejected) {
  const logicalId = randomUUID()
  if (!pool.length) {
    await record({ kind: 'auxiliary', logicalId, sessionId: options.sessionId ?? null, purpose: options.purpose,
      outcome: 'no-eligible-route', rejected: rejected ?? [] })
    yield routingFailure()
    return
  }
  for (const [index, route] of pool.entries()) {
    options.signal?.throwIfAborted()
    const request = { ...options, provider: route.provider, model: route.model }
    routed.add(request)
    const start = Date.now()
    let emitted = false, retry = false, usage = null, httpStatus, outcome = 'interrupted'
    try {
      for await (const chunk of ctx.llm.stream(request)) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') {
          outcome = chunk.reason.kind
          const status = chunk.reason.failure?.status
          httpStatus = status
          retry = outcome === 'error' && !emitted && !options.signal?.aborted &&
            (status === 429 || (status >= 500 && status <= 599)) && index + 1 < pool.length
          if (retry) break
        }
        emitted = true
        yield chunk
      }
    } finally {
      routed.delete(request)
      await record({ kind: 'auxiliary', logicalId, attempt: index + 1, sessionId: options.sessionId ?? null,
        purpose: options.purpose, requested: { provider: options.provider, model: options.model },
        dispatched: { provider: route.provider, model: route.model }, outcome, httpStatus, retry, usage,
        rejected: rejected ?? [], elapsedMs: Date.now() - start })
    }
    if (!retry) return
  }
}
