export const taskTiers = new Map([
  ['retrieval', 'cheap'], ['format', 'cheap'], ['summary', 'cheap'],
  ['edit', 'mid'], ['design', 'frontier'], ['plan', 'frontier'], ['review', 'frontier'], ['unknown', 'frontier'],
])

export const tiers = ['cheap', 'mid', 'frontier']
export const defaultAuxiliaryTiers = { 'session-title': 'cheap', compaction: 'cheap', 'timeline-report': 'cheap' }

// Endpoint identifier bounds mirror the trace-contract MODEL regex (provider
// 1–64 chars, model 1–160 chars). Control characters and surrounding whitespace
// are never valid in a concrete endpoint target.
export const MAX_PROVIDER = 64
export const MAX_MODEL = 160
const CONTROL = /[\u0000-\u001f\u007f]/

// Shared normalization for a concrete {provider, model} endpoint. Rejects
// non-strings, empty values, surrounding whitespace, control characters and
// over-length identifiers. Case is preserved; callers match case-insensitively.
function normalizePair(provider, model) {
  if (typeof provider !== 'string' || typeof model !== 'string') return null
  if (!provider || !model) return null
  if (provider.trim() !== provider || model.trim() !== model) return null
  if (CONTROL.test(provider) || CONTROL.test(model)) return null
  if (provider.length > MAX_PROVIDER || model.length > MAX_MODEL) return null
  return { provider, model }
}

// Normalize a task→model pin target. Accepts the 'provider/model' string
// shorthand or a { provider, model } object. Returns { provider, model } or
// null for any invalid shape so callers can treat a bad pin as "no pin".
export function parseTaskTarget(target) {
  const separator = typeof target === 'string' ? target.indexOf('/') : -1
  const pair = typeof target === 'string'
    ? (separator > 0 ? [target.slice(0, separator), target.slice(separator + 1)] : [])
    : (target && typeof target === 'object' ? [target.provider, target.model] : [])
  if (pair.length !== 2) return null
  return normalizePair(pair[0], pair[1])
}

// Normalize a task→model binding. Legacy string or { provider, model } pins become
// { kind:'pin', provider, model }. New multi-model strategy objects become
// { kind:'strategy', candidates:[{provider,model}], strategy, fallback }. Any other
// shape — including mixing pin fields with strategy fields, empty or duplicate
// candidates, or unknown enum values — returns null. String candidates split at the
// first '/' only, so a model id with extra slashes is preserved verbatim.
export function parseTaskBinding(target) {
  if (target === undefined || target === null) return null
  if (typeof target === 'string') {
    const pair = parseTaskTarget(target)
    return pair ? { kind: 'pin', ...pair } : null
  }
  if (typeof target !== 'object' || Array.isArray(target)) return null
  const isPinShape = target.provider !== undefined || target.model !== undefined
  const isStrategyShape = target.candidates !== undefined || target.strategy !== undefined || target.fallback !== undefined
  if (isPinShape && isStrategyShape) return null
  if (isStrategyShape) {
    if (!Array.isArray(target.candidates) || !target.candidates.length) return null
    if (!['priority', 'ranked'].includes(target.strategy)) return null
    if (!['eligible', 'none'].includes(target.fallback)) return null
    const seen = new Set()
    const candidates = []
    for (const candidate of target.candidates) {
      const pair = parseTaskTarget(candidate)
      if (!pair) return null
      const key = pair.provider + '/' + pair.model
      if (seen.has(key)) return null
      seen.add(key)
      candidates.push(pair)
    }
    return { kind: 'strategy', candidates, strategy: target.strategy, fallback: target.fallback }
  }
  const pair = parseTaskTarget(target)
  return pair ? { kind: 'pin', ...pair } : null
}

// Render a task binding for the state endpoint: pins become 'provider/model'
// strings, strategies become { candidates:[...strings], strategy, fallback }.
export function formatTaskBinding(target) {
  if (typeof target === 'string') return target
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    if (Array.isArray(target.candidates)) {
      return {
        candidates: target.candidates.map(c => typeof c === 'string' ? c
          : (c && c.provider && c.model ? c.provider + '/' + c.model : c)),
        strategy: target.strategy, fallback: target.fallback,
      }
    }
    if (target.provider && target.model) return target.provider + '/' + target.model
  }
  return target
}

// Normalize an alias key: trim, collapse inner whitespace, and fold case so alias
// lookup is deterministic and case-insensitive. Returns null for invalid keys.
export const MAX_ALIAS = 128
export function normalizeAliasKey(key) {
  if (typeof key !== 'string') return null
  const collapsed = key.trim().replace(/\s+/g, ' ')
  if (!collapsed || collapsed.length > MAX_ALIAS || CONTROL.test(collapsed)) return null
  return collapsed.toLowerCase()
}

// Resolve an explicit model request — a canonical {provider,model} object or an
// alias / canonical 'provider/model' string — to a configured route identity.
// Returns { target, mode: 'strict'|'alias' } on success, or a stable machine-
// readable { error: 'invalid' | 'unknown-model' | 'ambiguous-model-alias' }.
// 'invalid' is a malformed input (caller throws); the others degrade to no route.
export function resolveModelIdentity(input, routes, aliasIndex) {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const pair = parseTaskTarget(input)
    if (!pair) return { error: 'invalid' }
    return matchRoute(pair, routes, 'strict')
  }
  if (typeof input === 'string') {
    // Canonical 'provider/model' identifiers resolve first (case-insensitively),
    // so a full endpoint id is never silently treated as an alias.
    const pair = parseTaskTarget(input)
    if (pair) {
      const resolved = matchRoute(pair, routes, 'strict')
      if (resolved.target || resolved.error === 'ambiguous-model-alias') return resolved
      // No canonical match — fall through to the alias index below.
    }
    const key = normalizeAliasKey(input)
    if (key === null) return { error: 'invalid' }
    const alias = aliasIndex.get(key)
    if (alias) return { target: alias, mode: 'alias' }
    return { error: 'unknown-model' }
  }
  return { error: 'invalid' }
}

function matchRoute(pair, routes, mode) {
  const matches = routes.filter(r => r.provider.toLowerCase() === pair.provider.toLowerCase()
    && r.model.toLowerCase() === pair.model.toLowerCase())
  if (!matches.length) return { error: 'unknown-model' }
  if (matches.length > 1) return { error: 'ambiguous-model-alias' }
  return { target: { provider: matches[0].provider, model: matches[0].model }, mode }
}

// Build the normalized alias lookup map (normalized key -> canonical route casing).
// Assumes modelAliases already passed validateConfig, so each target references a
// single configured route.
export function buildAliasIndex(modelAliases, routes) {
  const index = new Map()
  if (modelAliases === undefined) return index
  for (const [rawKey, target] of Object.entries(modelAliases)) {
    const key = normalizeAliasKey(rawKey)
    const pair = parseTaskTarget(target)
    const route = routes.find(r => r.provider.toLowerCase() === pair.provider.toLowerCase()
      && r.model.toLowerCase() === pair.model.toLowerCase())
    index.set(key, route ? { provider: route.provider, model: route.model } : pair)
  }
  return index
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
  // Validate routes first so strategy candidate references can be resolved against them.
  const routeKeys = new Set()
  if (!Array.isArray(config.routes)) throw Error('routes must be an array')
  for (const r of config.routes) {
    if (!r || ![r.provider, r.model].every(s => typeof s === 'string' && s.trim() === s && s.length)
        || r.provider === 'routing' || !['cheap', 'mid', 'frontier'].includes(r.tier)) throw Error('Invalid router candidate')
    const key = JSON.stringify([r.provider, r.model])
    if (routeKeys.has(key)) throw Error('Duplicate route ' + key)
    routeKeys.add(key)
    if (r.enabled !== undefined && typeof r.enabled !== 'boolean') throw Error('Invalid enabled')
    for (const capability of ['tools', 'local', 'images']) {
      if (r[capability] !== undefined && typeof r[capability] !== 'boolean') throw Error('Invalid ' + capability)
    }
    if (r.description !== undefined && typeof r.description !== 'string') throw Error('Invalid route description')
    if (r.contextWindow !== undefined && !(Number.isSafeInteger(r.contextWindow) && r.contextWindow > 0)) throw Error('Invalid contextWindow')
  }
  const checkStrategyRefs = (binding, what, task) => {
    if (binding.kind !== 'strategy') return
    for (const c of binding.candidates) {
      if (!routeKeys.has(JSON.stringify([c.provider, c.model]))) {
        throw Error('Invalid ' + what + ' candidate' + (task ? ' for ' + task : '') + ': ' + c.provider + '/' + c.model)
      }
    }
  }
  if (config.taskModel !== undefined) {
    const map = config.taskModel
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw Error('Invalid taskModel')
    for (const [task, target] of Object.entries(map)) {
      if (!taskTiers.has(task) && !['debug','verify','write','analyze','research','vision','chat'].includes(task)) throw Error('Invalid taskModel task: ' + task)
      const binding = parseTaskBinding(target)
      if (!binding) throw Error('Invalid taskModel target for ' + task)
      checkStrategyRefs(binding, 'taskModel', task)
    }
  }
  if (config.editModels !== undefined) {
    const models = config.editModels
    if (!models || Object.keys(models).some(k => !['routine', 'complex'].includes(k))) throw Error('Invalid editModels')
    const routine = parseTaskBinding(models.routine)
    const complex = parseTaskBinding(models.complex)
    if (!routine || !complex) throw Error('Invalid editModels')
    checkStrategyRefs(routine, 'editModels', 'routine')
    checkStrategyRefs(complex, 'editModels', 'complex')
  }
  if (config.modelAliases !== undefined) {
    const aliases = config.modelAliases
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) throw Error('Invalid modelAliases')
    const seen = new Set()
    const routeKeysLower = config.routes.map(r => (r.provider + '/' + r.model).replace(/\s+/g, ' ').toLowerCase())
    for (const [rawKey, target] of Object.entries(aliases)) {
      const key = normalizeAliasKey(rawKey)
      if (!key) throw Error('Invalid modelAliases key: ' + rawKey)
      if (seen.has(key)) throw Error('Duplicate modelAliases key: ' + key)
      seen.add(key)
      if (routeKeysLower.includes(key)) throw Error('modelAliases key collides with a route: ' + rawKey)
      const pair = parseTaskTarget(target)
      if (!pair) throw Error('Invalid modelAliases target for ' + rawKey)
      const matches = config.routes.filter(r => r.provider.toLowerCase() === pair.provider.toLowerCase()
        && r.model.toLowerCase() === pair.model.toLowerCase())
      if (!matches.length) throw Error('modelAliases target not configured: ' + rawKey)
      if (matches.length > 1) throw Error('Ambiguous modelAliases target for ' + rawKey)
    }
  }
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

// The caller can supply scope explicitly when the summary is ambiguous.
export function editScope(summary) {
  const multiModule = /跨(?:多个|[一二三四五六七八九十两0-9]+个?)?(?:模块|服务)|多模块|\b(?:cross[- ]|multi[- ])(?:module|service)|\bacross (?:multiple|several|two|three|\d+) (?:modules|services)/i
  const migration = /(?:数据(?:库)?|表结构|模式)迁移|\b(?:database|schema|data) migration\b/i
  return multiModule.test(summary) || migration.test(summary) ? 'complex' : 'routine'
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

async function tierRule(pool, args, useJev, getKey, signal, send, record) {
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

// Select the first candidate (in configured order) that survives the pool's hard
// constraints, then compute fallback only once all candidates are exhausted. Both
// priority and ranked behave identically in V1 (list order). Returns a `selection`
// descriptor so the caller can persist a stable audit trail.
async function strategyRoute(pool, args, binding, useJev, getKey, signal, send, record) {
  const { candidates, strategy, fallback } = binding
  const base = { source: 'strategy', candidates: candidates.map(c => ({ ...c })),
    configuredStrategy: strategy, configuredFallback: fallback }
  for (const candidate of candidates) {
    const route = pool.find(r => r.provider === candidate.provider && r.model === candidate.model)
    // V1 always walks the candidate list in configured order regardless of the
    // declared strategy, so the actual selection strategy is `priority` — even
    // when the binding was configured as `ranked`.
    if (route) return { reason: 'task-rule', route,
      selection: { ...base, actualStrategy: 'priority', fallbackUsed: false } }
  }
  // `none` is a fallback enum, not a selection strategy: report the strategy that
  // was actually attempted (list order in V1) rather than the fallback setting.
  if (fallback === 'none') return { reason: 'no-eligible-route', route: null,
    selection: { ...base, actualStrategy: 'priority', fallbackUsed: false } }
  const keys = new Set(candidates.map(c => c.provider + '/' + c.model))
  const rest = pool.filter(r => !keys.has(r.provider + '/' + r.model))
  const decision = await tierRule(rest, args, useJev, getKey, signal, send, record)
  return { ...decision, selection: { ...base, actualStrategy: 'tier', fallbackUsed: true } }
}

export async function pickRoute(pool, args, useJev, getKey, signal, send = fetch, record) {
  signal?.throwIfAborted()
  // A resolved strict target is exact-or-null: the caller's enforceStrict boundary
  // discards any tier/Jev result, so a Jev dispatch here could never affect the final
  // decision. Skip it up front instead of issuing a discarded auxiliary model call.
  const jev = useJev && !args.strictModel
  // A resolved caller preference selects its eligible endpoint before any
  // configured task binding or tier/Jev decision. It is a preference, never a
  // hard binding: when the target is absent from the eligible pool, ordinary
  // selection continues unchanged.
  const preferred = parseTaskTarget(args.preferredModel)
  if (preferred) {
    const route = pool.find(r => r.provider === preferred.provider && r.model === preferred.model)
    if (route) return { reason: 'preferred-model', route,
      selection: { source: 'preferred', candidates: [{ provider: route.provider, model: route.model }],
        configuredStrategy: null, configuredFallback: 'eligible', actualStrategy: 'priority', fallbackUsed: false } }
  }
  const binding = parseTaskBinding(args.taskModel?.[args.task])
  if (binding?.kind === 'strategy') return strategyRoute(pool, args, binding, jev, getKey, signal, send, record)
  const pinned = binding?.kind === 'pin'
    ? pool.find(r => r.provider === binding.provider && r.model === binding.model) : undefined
  if (pinned) return { reason: 'task-rule', route: pinned }
  return tierRule(pool, args, jev, getKey, signal, send, record)
}
