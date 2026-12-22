// V2 scores are policy priors. They can be calibrated against owner feedback.
import { editScope, parseTaskBinding, parseTaskTarget, taskTiers, tiers } from './policy.js'

export const revision = '2.3.0'
const weights = {
  edit: { coding: 40, tools: 20, debugging: 15, reasoning: 10, planning: 5, context: 5, instructions: 5 },
  design: { design: 40, instructions: 20, reasoning: 20, coding: 10, context: 10 },
  debug: { debugging: 40, reasoning: 35, coding: 15, tools: 10 },
  plan: { planning: 45, reasoning: 30, context: 15, instructions: 10 },
  review: { review: 40, reasoning: 30, coding: 20, context: 10 },
  research: { research: 40, context: 25, tools: 20, reasoning: 15 },
  verify: { tools: 30, coding: 30, reasoning: 20, instructions: 20 },
  analyze: { reasoning: 60, context: 25, instructions: 15 },
  retrieval: { tools: 40, context: 40, instructions: 20 },
  summary: { context: 40, writing: 40, instructions: 20 },
  format: { instructions: 80, writing: 20 },
  write: { writing: 65, context: 20, instructions: 15 },
  vision: { reasoning: 50, instructions: 50 },
  chat: { writing: 50, instructions: 50 },
  unknown: { reasoning: 50, instructions: 50 },
}
export const tasks = Object.keys(weights)
export const roles = ['orchestrator', 'planner', 'designer', 'executor', 'reviewer', 'verifier', 'researcher', 'summarizer']
const extraFloors = { debug: 'mid', verify: 'mid', write: 'mid', analyze: 'frontier', research: 'frontier', vision: 'mid', chat: 'cheap' }
const dimensions = ['quality', 'cost', 'latency', 'reliability', 'preference']
const levels = {
  trivial: [50, 25, 35, 25, 10, 5], low: [60, 35, 30, 20, 10, 5],
  medium: [70, 50, 20, 10, 15, 5], high: [80, 70, 7, 5, 13, 5], expert: [85, 80, 3, 2, 10, 5],
}
const signals = [
  ['debug', /排查|调试|定位故障|\bdebug|root cause/i], ['verify', /验收|运行测试|验证|\bverify|run tests/i],
  ['review', /审查|审核|\breview/i],
  ['design', /界面设计|交互设计|视觉设计|设计界面|设计页面|\b(?:ui|ux|visual|interface) design\b|\bdesign\b/i], ['plan', /设计方案|规划|\bplan\b/i],
  ['edit', /修改|实现|重构|\bimplement|\brefactor/i], ['research', /调研|研究|\bresearch/i],
  ['summary', /总结|摘要|summari[sz]e/i], ['format', /格式转换|\breformat/i], ['write', /撰写|\bdraft/i],
]
const roleTask = { planner: 'plan', designer: 'design', executor: 'edit', reviewer: 'review', verifier: 'verify', researcher: 'research', summarizer: 'summary' }
const builtin = {
  'deepseek-official/deepseek-flash': { reasoning: 73, coding: 80, instructions: 84, tools: 80, debugging: 68, planning: 65, review: 65, context: 75, writing: 76 },
  'deepseek-official/deepseek-v4-pro': { reasoning: 93, coding: 92, instructions: 88, tools: 84, debugging: 91, planning: 83, review: 93, context: 87, writing: 82 },
}
const valid = (n, max = Infinity) => Number.isFinite(n) && n >= 0 && n <= max
const object = x => x && typeof x === 'object' && !Array.isArray(x)
const key = r => r.provider + '/' + r.model
export const agentEvidenceKey = candidate => JSON.stringify([candidate.agentId, candidate.runtime, candidate.model ?? null])
const pair = r => ({ provider: r.provider, model: r.model })
const same = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model
const capabilities = new Set(Object.values(weights).flatMap(Object.keys))

export function providerProfile(info) {
  const profile = {}
  if (object(info.capabilities)) profile.capabilities = Object.fromEntries(
    Object.entries(info.capabilities).filter(([name, value]) => capabilities.has(name) && valid(value, 100)))
  if (valid(info.pricing?.input) && valid(info.pricing?.output)) {
    profile.pricing = { input: info.pricing.input, output: info.pricing.output }
    for (const item of ['cacheRead','cacheWrite']) if (valid(info.pricing[item])) profile.pricing[item] = info.pricing[item]
  }
  if (typeof info.structuredOutput === 'boolean') profile.structuredOutput = info.structuredOutput
  return profile
}

export function validateV2(config) {
  if (!['v1','v2-shadow','v2-active'].includes(config.engineVersion ?? 'v1')) throw Error('Invalid engineVersion')
  const opts = config.v2 ?? {}
  if (!object(opts)) throw Error('Invalid v2 configuration')
  const options = new Set(['learning','escalation','semantic','activeTasks','minSamples','halfLifeDays','cooldownMs','semanticTimeoutMs','maxCostUsd','semanticModel','thresholds','weights','profiles'])
  for (const field of Object.keys(opts)) if (!options.has(field)) throw Error('Unknown v2 option ' + field)
  for (const name of ['learning','escalation','semantic']) {
    if (opts[name] !== undefined && typeof opts[name] !== 'boolean') throw Error('Invalid v2.' + name)
  }
  if (opts.activeTasks !== undefined && (!Array.isArray(opts.activeTasks) || opts.activeTasks.some(t => !tasks.includes(t)))) throw Error('Invalid activeTasks')
  for (const [name, min, max] of [['minSamples',1,256],['halfLifeDays',1,365],['cooldownMs',1,3600000],['semanticTimeoutMs',1,5000]]) {
    if (opts[name] !== undefined && !(Number.isInteger(opts[name]) && opts[name] >= min && opts[name] <= max)) throw Error('Invalid ' + name)
  }
  if (opts.maxCostUsd !== undefined && !valid(opts.maxCostUsd)) throw Error('Invalid maxCostUsd')
  if (opts.semanticModel !== undefined && (typeof opts.semanticModel !== 'string' || !opts.semanticModel.trim())) throw Error('Invalid semanticModel')
  if (opts.thresholds !== undefined && (!object(opts.thresholds) || Object.entries(opts.thresholds).some(([k,v]) => !Object.hasOwn(levels,k) || !valid(v,100)))) throw Error('Invalid thresholds')
  if (opts.weights !== undefined) {
    if (!object(opts.weights)) throw Error('Invalid v2.weights')
    for (const [level, mix] of Object.entries(opts.weights)) {
      if (!Object.hasOwn(levels,level) || !object(mix) || Object.keys(mix).length !== dimensions.length ||
          !dimensions.every(d => valid(mix[d],100)) || Math.abs(dimensions.reduce((sum,d) => sum + mix[d],0) - 100) > 1e-6) throw Error('Invalid component weights for ' + level)
    }
  }
  function validateCapabilities(scores) {
    if (!object(scores) || Object.entries(scores).some(([k,v]) => !capabilities.has(k) || !valid(v,100))) throw Error('Invalid capabilities')
  }
  if (opts.profiles !== undefined) {
    if (!object(opts.profiles)) throw Error('Invalid profiles')
    for (const [id, scores] of Object.entries(opts.profiles)) {
      if (!id.trim()) throw Error('Empty canonical model ID')
      validateCapabilities(scores)
    }
  }
  for (const route of config.routes) {
    if (route.capabilities !== undefined) validateCapabilities(route.capabilities)
    if (route.pricing !== undefined && (!object(route.pricing) || !valid(route.pricing.input) || !valid(route.pricing.output) || ['cacheRead','cacheWrite'].some(k => route.pricing[k] !== undefined && !valid(route.pricing[k])))) throw Error('Invalid pricing')
    for (const field of ['roles','projects']) {
      if (route[field] !== undefined && (!Array.isArray(route[field]) || route[field].some(v => typeof v !== 'string' || !v || field === 'roles' && !roles.includes(v)))) throw Error('Invalid ' + field)
    }
    for (const field of ['revision','canonicalModel']) {
      if (route[field] !== undefined && (typeof route[field] !== 'string' || !route[field].trim())) throw Error('Invalid ' + field)
    }
    if (route.structuredOutput !== undefined && typeof route.structuredOutput !== 'boolean') throw Error('Invalid structuredOutput')
  }
}

function riskLevel(complexity) {
  return ['expert','high'].includes(complexity) ? 'high' : complexity === 'medium' ? 'medium' : 'low'
}

export function classify(req, previous) {
  const matches = signals.filter(([, pattern]) => pattern.test(req.summary)).map(([task]) => task)
  // The primary action is the signal keyword that appears EARLIEST in the summary. A bare
  // mention of an edit keyword ("review the implementation", "plan the refactor") must not
  // override the leading verb — the leading verb wins. Only a leading edit verb, or an edit
  // keyword coordinated with another action ("design and implement X", "review and refactor
  // Y"), resolves to 'edit'. The caller's explicit task stays authoritative, then the
  // explicit role, then the primary summary action.
  const positions = signals
    .map(([task, pattern]) => ({ task, at: req.summary.search(pattern) }))
    .filter(h => h.at >= 0).sort((a, b) => a.at - b.at)
  const primary = positions[0]?.task ?? null
  const coordinated = /(?:并|且|以及|同时|然后|加上|\band\b|&|\+)\s*(?:修改|实现|重构|implement|refactor)/i.test(req.summary)
  const continuation = /^(继续|接着|照此|continue\b|go ahead\b)/i.test(req.summary.trim())
  const inherited = continuation && previous?.task
  const task = req.task !== 'unknown' ? req.task
    : roleTask[req.role] ? roleTask[req.role]
    : primary === 'edit' || coordinated ? 'edit'
    : primary || inherited || 'unknown'
  let complexity = 'medium', reason = 'default'
  if (req.editScope) {
    complexity = req.editScope === 'complex' ? 'high' : 'low'
    reason = 'declared-scope'
  } else if (editScope(req.summary) === 'complex') {
    complexity = /回滚|向后兼容|rollback|backward compatib/i.test(req.summary) ? 'expert' : 'high'
    reason = 'coupled-change'
  } else if (/拼写|错别字|\btypo\b/i.test(req.summary)) {
    complexity = 'trivial'; reason = 'typo'
  } else if (['format','retrieval','summary','chat'].includes(task)) {
    complexity = 'low'; reason = 'bounded-task'
  }
  const domain = /数据库|迁移|database|schema|sqlite/i.test(req.summary) ? 'database'
    : ['edit','debug','review','verify'].includes(task) ? 'software' : 'general'
  const risk = riskLevel(complexity)
  return { version: 1, task, complexity, domain, risk, secondary: matches.filter(t => t !== task), role: req.role ?? null,
    project: req.project ?? null, confidence: task === 'unknown' ? .35 : req.task !== 'unknown' ? 1 : .8,
    source: req.task !== 'unknown' ? 'caller' : roleTask[req.role] ? 'role' : primary ? 'rules' : inherited ? 'session' : 'fallback',
    reasons: [reason], requirements: { localOnly: req.localOnly, tools: req.tools, images: req.images, structuredOutput: !!req.structuredOutput, tokens: req.tokens } }
}

// Direct constrained choice request. No DSH selector or user tools are involved.
export async function refine(profile, req, opts, getKey, signal, send = fetch) {
  if (!opts.semantic || profile.confidence >= .8 || req.localOnly) return profile
  let dispatched = false
  try {
    const token = await getKey()
    if (!token) return { ...profile, semanticStatus: 'no-key' }
    const timeout = AbortSignal.timeout(opts.semanticTimeoutMs ?? 3000)
    dispatched = true
    const response = await send('https://openrouter.ai/api/alpha/decisions', {
      method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal,timeout]) : timeout,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: opts.semanticModel ?? 'typesafe/jev-1.14', state: req.summary,
        questions: { task: { type: 'choice', instructions: 'Classify the task described in the input.', criteria: Object.fromEntries(tasks.map(t => [t,t])) },
          complexity: { type: 'choice', instructions: 'Estimate implementation complexity.', criteria: Object.fromEntries(Object.keys(levels).map(t => [t,t])) } } }),
    })
    if (!response.ok) throw Error('unavailable')
    const { answers, usage } = await response.json()
    const semanticCall = { model: opts.semanticModel ?? 'typesafe/jev-1.14', costUsd: valid(usage?.cost) ? usage.cost : null }
    const accepted = (a, choices) => a?.type === 'choice' && choices.includes(a.choice) && valid(a.confidence,1) && a.confidence >= .8
    if (accepted(answers?.task,tasks) && accepted(answers?.complexity,Object.keys(levels))) {
      return { ...profile, semanticCall, task: answers.task.choice, complexity: answers.complexity.choice, confidence: Math.min(answers.task.confidence,answers.complexity.confidence), source: 'semantic', risk: riskLevel(answers.complexity.choice), reasons: [...profile.reasons,'semantic-refinement'] }
    }
    return { ...profile, semanticCall, semanticStatus: 'uncertain' }
  } catch {
    signal?.throwIfAborted()
    return { ...profile, semanticStatus: 'unavailable',
      ...(dispatched ? { semanticCall: { model: opts.semanticModel ?? 'typesafe/jev-1.14', costUsd: null } } : {}) }
  }
}

// Score a pool of eligible routes. `pins` is a Set of 'provider/model' keys that are
// exempt from the tier/quality/rework gates (legacy single pin, or priority strategy
// candidates). The winner is the first route with no remaining reasons after the sort.
function scorePool(pool, req, profile, facts, opts, now, pins) {
  const started = performance.now()
  const prior = facts.previous
  const escalate = opts.escalation && prior?.executed?.provider && prior.executed.model && prior.task === profile.task && prior.verdict === 'rework'
  const complexity = escalate && profile.complexity !== 'expert' ? 'high' : profile.complexity
  const [baseFloor, ...defaults] = levels[complexity]
  const agentMode = pool.some(candidate => candidate.agentId !== undefined)
  const rawMix = opts.weights?.[complexity] ? dimensions.map(d => opts.weights[complexity][d]) : defaults
  const nonCostTotal = dimensions.reduce((sum, dimension, index) => sum + (dimension === 'cost' ? 0 : rawMix[index]), 0)
  const mix = agentMode ? dimensions.map((dimension, index) => dimension === 'cost' ? 0
    : nonCostTotal ? rawMix[index] * 100 / nonCostTotal : dimension === 'quality' ? 100 : 0) : rawMix
  const threshold = opts.thresholds?.[complexity] ?? baseFloor
  const limit = Math.min(opts.maxCostUsd ?? Infinity, req.maxCostUsd ?? Infinity)
  const preferredEdit = parseTaskTarget(req.preferredEdit)
  const preferredModel = parseTaskTarget(req.preferredModel)
  const rows = pool.map(route => {
    const external = route.agentId !== undefined
    const id = external ? agentEvidenceKey(route) : key(route)
    const version = route.revision ?? 'default'
    const runtime = route.runtimeProfile ?? {}
    const canonical = route.canonicalModel ?? id
    const priors = Object.hasOwn(builtin,canonical) ? builtin[canonical] : {}
    const shared = Object.hasOwn(opts.profiles ?? {},canonical) ? opts.profiles[canonical] : {}
    let quality = 0, coverage = 0
    const sources = {}
    for (const [cap, weight] of Object.entries(weights[profile.task])) {
      const operator = external ? route.scores?.[cap] : route.capabilities?.[cap]
      const provider = runtime.capabilities?.[cap]
      const source = valid(operator,100) ? 'configured' : valid(shared[cap],100) ? 'shared' : valid(provider,100) ? 'provider' : valid(priors[cap],100) ? 'builtin' : 'unknown'
      const value = { configured: operator, shared: shared[cap], provider, builtin: priors[cap], unknown: 50 }[source]
      sources[cap] = source
      if (source !== 'unknown') coverage += weight
      quality += value * weight / 100
    }
    const observed = (external ? facts.agentEndpoints?.[id] : facts.endpoints?.[id]) ?? {}
    const samples = (external ? facts.agentFeedback?.[id] : facts.feedback?.[id]) ?? []
    const matchingSamples = samples.filter(s => s.revision === version && s.task === profile.task)
    const ageWeight = s => Math.pow(.5, Math.max(0,now - s.at) / ((opts.halfLifeDays ?? 30) * 86400000))
    const effective = matchingSamples.reduce((sum,s) => sum + ageWeight(s),0)
    const learned = opts.learning && matchingSamples.length >= (opts.minSamples ?? 5)
    if (learned) {
      const accepted = matchingSamples.reduce((sum,s) => sum + (s.verdict === 'accepted' ? ageWeight(s) : 0),0)
      quality = (quality * 5 + accepted * 100) / (5 + effective)
    }
    const pricing = { ...runtime.pricing, ...route.pricing }
    const reads = req.cacheReadTokens ?? 0, writes = req.cacheWriteTokens ?? 0
    let costUsd = null
    if (req.outputTokens != null && valid(pricing.input) && valid(pricing.output) &&
        (!reads || valid(pricing.cacheRead)) && (!writes || valid(pricing.cacheWrite))) {
      const uncached = req.tokens - req.outputTokens - reads - writes
      costUsd = (uncached * pricing.input + req.outputTokens * pricing.output +
        reads * (pricing.cacheRead ?? 0) + writes * (pricing.cacheWrite ?? 0)) / 1e6
    }
    // A configured legacy edit preference keeps precedence over the caller's
    // preferredModel. Otherwise the caller preference is a soft score input,
    // analogous to preferredEdit, not a pin or a strict-model exclusion.
    const preferred = external
      ? (typeof req.preferredAgent === 'string' && req.preferredAgent === route.agentId) ||
        (typeof req.preferredAgentModel === 'string' && route.model !== null &&
          req.preferredAgentModel === route.model)
      : same(preferredEdit, route) || (!preferredEdit && same(preferredModel, route))
        || (route.roles ?? []).includes(profile.role) || (route.projects ?? []).includes(profile.project)
    const sticky = external
      ? route.contextReuse === true && facts.previousAgent && facts.previousAgent.task === profile.task &&
        facts.previousAgent.verdict !== 'rework' && facts.previousAgent.agentId === route.agentId &&
        facts.previousAgent.runtime === route.runtime && facts.previousAgent.model === route.model &&
        (facts.previousAgent.revision ?? 'default') === version
      : same(prior?.route, route) && prior.task === profile.task && prior.verdict !== 'rework'
    const components = { quality, cost: costUsd === null ? 50 : 100 / (1 + costUsd / .05),
      latency: observed.latencyMs == null ? 50 : 100 / (1 + observed.latencyMs / 3000),
      reliability: observed.calls ? 100 * (observed.ok + 1) / (observed.calls + 2) : 50,
      preference: preferred ? 100 : sticky ? 75 : 50 }
    const score = dimensions.reduce((sum, d, i) => sum + components[d] * mix[i] / 100, 0)
    const pinned = pins.has(id)
    const reasons = []
    if (!external && profile.task === 'vision' && route.images !== true) reasons.push('images-required')
    if (!external && req.strictModel && !same(req.strictModel, route)) reasons.push('strict-model')
    if (!external && req.structuredOutput && (route.structuredOutput ?? runtime.structuredOutput) !== true) reasons.push('structured-output-required')
    if (!external && Number.isFinite(limit) && (costUsd == null || costUsd > limit)) reasons.push('budget')
    if (observed.failureAt != null && now - observed.failureAt < (opts.cooldownMs ?? 60000)) reasons.push('cooldown')
    if (!external && !pinned && tiers.indexOf(route.tier) < tiers.indexOf(taskTiers.get(profile.task) ?? extraFloors[profile.task] ?? 'frontier')) reasons.push('tier')
    if (!pinned && quality < threshold) reasons.push('quality')
    if (!external && !pinned && escalate && same(route, prior.executed) && version === (prior.executed.revision ?? 'default')) reasons.push('rework-escalation')
    return { ...(external ? { agentId: route.agentId, runtime: route.runtime, model: route.model ?? null } : pair(route)),
      revision: version, score, components, pinned, coverage, sources, reasons, costUsd,
      samples: matchingSamples.length, effectiveSamples: effective, learned: !!learned, latencyMs: observed.latencyMs ?? null,
      calls: external ? observed.calls ?? null : observed.calls ?? 0,
      ...(external ? { costCoverage: 'unknown', costEvidence: 'unavailable', contextReuse: route.contextReuse ?? null,
        historyEvidence: observed.evidence ?? 'unknown' } : {}) }
  })
  rows.sort((a,b) => Number(!!a.reasons.length) - Number(!!b.reasons.length) || Number(b.pinned) - Number(a.pinned) || b.score - a.score)
  const winner = rows.find(r => !r.reasons.length)
  return { revision, profile, threshold, weights: Object.fromEntries(dimensions.map((d,i) => [d,mix[i]])), escalated: !!escalate, ranking: rows,
    route: winner && winner.agentId === undefined ? pair(winner) : null,
    ...(agentMode ? { scoredWinner: winner ?? null, costComparable: false, costEvidence: 'excluded-non-comparable' } : {}),
    elapsedMs: performance.now() - started }
}

// Legacy rank: a single pin (or no pin) over the whole pool. Signature and semantics
// are preserved for old replay records without schemaVersion.
export function rank(pool, req, profile, facts, opts = {}, now = Date.now()) {
  const pin = parseTaskTarget(req.taskModel?.[req.task])
  const pins = pin ? new Set([pin.provider + '/' + pin.model]) : new Set()
  return scorePool(pool, req, profile, facts, opts, now, pins)
}

// Pure V2 selector used by both the live engine and schemaVersion-2 replay. Handles
// legacy single pins (unchanged rank behavior), new priority/ranked strategy objects,
// and eligible/none fallback over the remaining pool. Returns a `selection` descriptor
// (source/candidates/configuredStrategy/configuredFallback/actualStrategy/fallbackUsed)
// which the caller enriches with candidateRejections/poolRejections.
export function selectV2(pool, req, profile, facts, opts = {}, now = Date.now()) {
  const binding = parseTaskBinding(req.binding ?? req.taskModel?.[req.task])
  const pin = binding?.kind === 'pin' ? binding : null
  const strategy = binding?.kind === 'strategy' ? binding : null
  const pins = pin ? new Set([pin.provider + '/' + pin.model])
    : strategy?.strategy === 'priority' ? new Set(strategy.candidates.map(c => c.provider + '/' + c.model))
    : new Set()
  const result = scorePool(pool, req, profile, facts, opts, now, pins)
  const rowOf = p => result.ranking.find(r => r.provider === p.provider && r.model === p.model)
  const isCandidate = (strategy, p) => strategy.candidates.some(c => c.provider === p.provider && c.model === p.model)
  let winner = null, fallbackUsed = false, actualStrategy = null
  if (pin) {
    // A legacy single pin equals a single-candidate priority + eligible binding:
    // when the pin is in the pool it wins as priority; when it misses, the eligible
    // fallback over the rest of the pool is a tier decision — even if that fallback
    // yields no route.
    winner = result.route
    if (same(pin, result.route)) {
      actualStrategy = 'priority'
    } else {
      fallbackUsed = true
      actualStrategy = 'tier'
    }
  } else if (strategy) {
    actualStrategy = strategy.strategy
    if (strategy.strategy === 'priority') {
      for (const c of strategy.candidates) {
        const row = rowOf(c)
        if (row && row.reasons.length === 0) { winner = { provider: c.provider, model: c.model }; break }
      }
    } else {
      const ordered = result.ranking.filter(r => isCandidate(strategy, r))
      const best = ordered.find(r => !r.reasons.length)
      winner = best ? { provider: best.provider, model: best.model } : null
    }
    if (!winner && strategy.fallback === 'eligible') {
      fallbackUsed = true
      actualStrategy = 'tier'
      const rest = result.ranking.filter(r => !isCandidate(strategy, r))
      const best = rest.find(r => !r.reasons.length)
      winner = best ? { provider: best.provider, model: best.model } : null
    }
  } else {
    winner = result.scoredWinner ?? result.route
    actualStrategy = 'tier'
  }
  const selection = {
    source: pin ? 'pin' : strategy ? 'strategy' : 'tier',
    candidates: pin ? [{ provider: pin.provider, model: pin.model }]
      : strategy ? strategy.candidates.map(c => ({ ...c })) : null,
    configuredStrategy: pin ? 'priority' : strategy ? strategy.strategy : null,
    configuredFallback: pin ? 'eligible' : strategy ? strategy.fallback : null,
    actualStrategy, fallbackUsed,
  }
  const agentMode = pool.some(candidate => candidate.agentId !== undefined)
  return { ...result, route: winner?.agentId !== undefined ? null : winner,
    ...(agentMode ? { agentRoute: winner?.agentId !== undefined ? {
      agentId: winner.agentId, runtime: winner.runtime, model: winner.model, revision: winner.revision,
    } : null } : {}), selection }
}
