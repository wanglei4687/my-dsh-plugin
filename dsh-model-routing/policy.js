export const taskTiers = new Map([
  ['retrieval', 'cheap'], ['format', 'cheap'], ['summary', 'cheap'],
  ['edit', 'mid'], ['plan', 'frontier'], ['review', 'frontier'], ['unknown', 'frontier'],
])

export const tiers = ['cheap', 'mid', 'frontier']
export const defaultAuxiliaryTiers = { 'session-title': 'cheap', compaction: 'cheap', 'timeline-report': 'cheap' }

// Normalize a task→model pin target. Accepts the 'provider/model' string
// shorthand or a { provider, model } object. Returns { provider, model } or
// null for any invalid shape so callers can treat a bad pin as "no pin".
export function parseTaskTarget(target) {
  const pair = typeof target === 'string' ? target.split('/')
    : (target && typeof target === 'object' ? [target.provider, target.model] : [])
  if (pair.length !== 2 || !pair[0] || !pair[1]) return null
  return { provider: pair[0], model: pair[1] }
}

export function validateConfig(config) {
  for (const key of ['enabled', 'shadow', 'localOnly', 'jev', 'routeAuxiliary', 'respectHostAuthorization']) {
    if (config[key] !== undefined && typeof config[key] !== 'boolean') throw Error('Invalid ' + key)
  }
  if (config.auxiliaryTiers !== undefined) {
    const rules = config.auxiliaryTiers
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw Error('Invalid auxiliaryTiers')
    for (const [purpose, tier] of Object.entries(rules)) {
      if (!Object.hasOwn(defaultAuxiliaryTiers, purpose) || !tiers.includes(tier)) throw Error('Invalid auxiliary purpose or tier: ' + purpose)
    }
  }
  if (config.taskModel !== undefined) {
    const map = config.taskModel
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw Error('Invalid taskModel')
    for (const [task, target] of Object.entries(map)) {
      if (!taskTiers.has(task)) throw Error('Invalid taskModel task: ' + task)
      if (!parseTaskTarget(target)) throw Error('Invalid taskModel target for ' + task)
    }
  }
  const keys = new Set()
  if (!Array.isArray(config.routes)) throw Error('routes must be an array')
  for (const r of config.routes) {
    if (!r || ![r.provider, r.model].every(s => typeof s === 'string' && s.trim() === s && s.length)
        || r.provider === 'routing' || !['cheap', 'mid', 'frontier'].includes(r.tier)) throw Error('Invalid router candidate')
    const key = JSON.stringify([r.provider, r.model])
    if (keys.has(key)) throw Error('Duplicate route ' + key)
    keys.add(key)
    for (const capability of ['tools', 'local', 'images']) {
      if (r[capability] !== undefined && typeof r[capability] !== 'boolean') throw Error('Invalid ' + capability)
    }
    if (r.description !== undefined && typeof r.description !== 'string') throw Error('Invalid route description')
    if (r.contextWindow !== undefined && !(Number.isSafeInteger(r.contextWindow) && r.contextWindow > 0)) throw Error('Invalid contextWindow')
  }
}

export function eligible(routes, req, authorized) {
  return routes.filter(r =>
    authorized.some(a => a.provider === r.provider && a.model === r.model)
    && (!req.localOnly || r.local === true)
    && (!req.tools || r.tools === true)
    && (!req.images || r.images === true)
    && Number.isSafeInteger(req.tokens) && req.tokens > 0 && r.contextWindow >= req.tokens)
}

export function choose(pool, task) {
  const floor = tiers.indexOf(taskTiers.get(task) ?? 'frontier')
  for (const tier of tiers.slice(floor)) {
    const match = pool.find(r => r.tier === tier)
    if (match) return match
  }
}

// A task→model pin routes one task to one concrete model regardless of tier.
// Accepts 'provider/model' strings or { provider, model } objects. The pinned
// model must still satisfy the request (it must be in the already-eligible
// pool); otherwise the caller falls back to the tier rule.
export function taskPin(pool, task, taskModel) {
  const target = taskModel?.[task]
  if (!target) return undefined
  const pair = parseTaskTarget(target)
  if (!pair) return undefined
  return pool.find(r => r.provider === pair.provider && r.model === pair.model)
}

// Fixed text density shared with @deepseek-ai/dsh-token-meter/estimate (CHARS_PER_TOKEN).
const CHARS_PER_TOKEN = 4
// Role/block framing overhead shared with dsh-token-meter (ROLE_OVERHEAD / BLOCK_OVERHEAD).
const FRAMING_OVERHEAD = 4

// Fallback input-token proxy: character density over the request's model-visible
// text, matching the service heuristic (chars, not UTF-8 bytes). Callers with a
// tokenMeter pass a more accurate per-message estimate instead (estimateRequestTokens).
function fallbackInputTokens(options) {
  const input = JSON.stringify([options.system, options.messages ?? [], options.tools, options.toolHistory])
  return Math.ceil(input.length / CHARS_PER_TOKEN)
}

// Input-token estimate using the running tokenMeter's fixed heuristic for each
// message (role framing + per-block overhead), plus chars/4 for the plain-string
// system prompt and the tool schemas, which estimateMessage does not cover.
export function estimateRequestTokens(options, meter) {
  let tokens = 0
  if (options.system) tokens += Math.ceil(options.system.length / CHARS_PER_TOKEN) + FRAMING_OVERHEAD
  for (const message of options.messages ?? []) tokens += meter.estimateMessage(message)
  if (options.tools?.length) tokens += Math.ceil(JSON.stringify(options.tools).length / CHARS_PER_TOKEN) + FRAMING_OVERHEAD
  if (options.toolHistory) tokens += Math.ceil(JSON.stringify(options.toolHistory).length / CHARS_PER_TOKEN)
  return tokens
}

// Whether any message carries image content. Image encoding and provider overhead
// are unknown, so such requests get no token budget (fail-closed on capacity).
export function hasImageContent(options) {
  return (options.messages ?? []).some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'image'))
}

export function shadowRequirements(options, localOnly, estimateInput) {
  const images = hasImageContent(options)
  const input = (estimateInput ?? fallbackInputTokens)(options)
  // Image encoding and provider overhead are unknown: treat as budget-unknown (fail-closed).
  return { tokens: images ? null : Math.ceil(input * 1.25) + (options.maxTokens ?? 4096),
    images, localOnly, tools: Boolean(options.tools?.length) }
}

export async function pickRoute(pool, args, useJev, getKey, signal, send = fetch, record) {
  signal?.throwIfAborted()
  const pinned = taskPin(pool, args.task, args.taskModel)
  if (pinned) return { reason: 'task-rule', route: pinned }
  const rule = choose(pool, args.task)
  if (!rule) return { reason: 'no-eligible-route', route: null }
  const candidates = pool.filter(r => r.tier === rule.tier)
  if (!useJev || args.localOnly || candidates.length < 2) return { reason: 'tier-rule', route: rule }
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
