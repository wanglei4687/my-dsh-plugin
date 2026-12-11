import { providerProfile } from './intelligent-routing.js'
import { randomUUID } from 'node:crypto'
import { estimateRequestTokens, shadowRequirements, tiers } from './policy.js'

// Resolve only routes already permitted to receive this request. When a
// `rejected` array is supplied, each skipped candidate records the first
// failure reason so the caller can surface why no route was eligible.
export async function resolvePool(ctx, routes, req, authorized, signal, effort, rejected) {
  const pool = []
  for (const r of routes) {
    signal?.throwIfAborted()
    const skip = reason => rejected?.push({ provider: r.provider, model: r.model, reason })
    if (r.enabled === false) { skip('model-disabled'); continue }
    if (!authorized.some(a => a.provider === r.provider && a.model === r.model)) { skip('unauthorized'); continue }
    if (req.localOnly && r.local !== true) { skip('not-local'); continue }
    let info
    try {
      info = await ctx.llm.resolveModelInfo(r.provider, r.model, signal)
    } catch {
      signal?.throwIfAborted()
      skip('metadata-unavailable')
      continue
    }
    const contextWindow = Math.min(r.contextWindow ?? Infinity, info.context?.contextWindow ?? Infinity)
    if (!Number.isFinite(contextWindow)) { skip('context-unknown'); continue }
    if (effort && !info.reasoning?.efforts?.some(e => e.id === effort)) { skip('effort-unsupported'); continue }
    const images = info.inputModalities?.includes('image') ?? r.images
    const candidate = { ...r, contextWindow, images: r.images !== false && images,
      ...(req.tokens === null ? { contextVerified: false } : {}) }
    if (req.withProfile) {
      candidate.runtimeProfile = providerProfile(info)
    }
    if (req.tools && candidate.tools !== true) { skip('tools-required'); continue }
    if (req.images && candidate.images !== true) { skip('images-required'); continue }
    if (Number.isSafeInteger(req.tokens) && req.tokens > 0 && candidate.contextWindow < req.tokens) { skip('context-too-small'); continue }
    pool.push(candidate)
  }
  return pool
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
