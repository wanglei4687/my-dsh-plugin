import { randomUUID } from 'node:crypto'
import { eligible, estimateRequestTokens, shadowRequirements, tiers } from './policy.js'

// Resolve only routes already permitted to receive this request.
export async function resolvePool(ctx, routes, req, authorized, signal, effort) {
  const pool = []
  for (const r of routes) {
    signal?.throwIfAborted()
    if (!authorized.some(a => a.provider === r.provider && a.model === r.model)) continue
    if (req.localOnly && r.local !== true) continue
    try {
      const info = await ctx.llm.resolveModelInfo(r.provider, r.model, signal)
      const contextWindow = Math.min(r.contextWindow ?? Infinity, info.context?.contextWindow ?? Infinity)
      if (!Number.isFinite(contextWindow)) continue
      if (effort && !info.reasoning?.efforts?.some(e => e.id === effort)) continue
      const images = info.inputModalities?.includes('image') ?? r.images
      const candidate = { ...r, contextWindow, images: r.images !== false && images }
      if (eligible([candidate], req, [candidate]).length) pool.push(candidate)
    } catch {
      signal?.throwIfAborted()
    }
  }
  return pool
}

function routingFailure() {
  return { type: 'finish', reason: { kind: 'error', failure: {
    code: 'NO_ELIGIBLE_ROUTE', message: 'No configured route satisfies the auxiliary request requirements.',
  } } }
}

export async function streamPool(ctx, options, config, localOnly, floor) {
  const req = shadowRequirements(options, localOnly, o => estimateRequestTokens(o, ctx.tokenMeter))
  const candidates = config.routes.filter(route => tiers.indexOf(route.tier) >= tiers.indexOf(floor))
  const pool = await resolvePool(ctx, candidates, req, candidates, options.signal, options.reasoningEffort)
  return pool.sort((a, b) => tiers.indexOf(a.tier) - tiers.indexOf(b.tier))
}

export async function* auxiliary(ctx, options, pool, routed, record) {
  const logicalId = randomUUID()
  if (!pool.length) {
    await record({ kind: 'auxiliary', logicalId, sessionId: options.sessionId ?? null, purpose: options.purpose, outcome: 'no-eligible-route' })
    yield routingFailure()
    return
  }
  for (const [index, route] of pool.entries()) {
    options.signal?.throwIfAborted()
    const request = { ...options, provider: route.provider, model: route.model }
    routed.add(request)
    const start = Date.now()
    let emitted = false, retry = false, usage = null, outcome = 'interrupted'
    try {
      for await (const chunk of ctx.llm.stream(request)) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') {
          outcome = chunk.reason.kind
          const status = chunk.reason.failure?.status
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
        dispatched: { provider: route.provider, model: route.model }, outcome, retry, usage, elapsedMs: Date.now() - start })
    }
    if (!retry) return
  }
}
