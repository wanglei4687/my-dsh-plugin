import { createHash } from 'node:crypto'

export const CONTEXT_BUNDLE_SCHEMA = 'dsh-context-bundle/v1'

const SOURCE_TYPES = new Set(['memory', 'file', 'artifact', 'recent-result', 'session', 'task'])
const PRESSURE_BANDS = {
  healthy: 0.2,
  normal: 0.5,
  elevated: 0.7,
  high: 0.85,
  critical: 0.95,
}
const TIER_NAMES = [
  'mandatory-host-user',
  'objective-constraints',
  'acceptance',
  'execution',
  'original-evidence',
  'project-knowledge',
  'history',
  'optional',
]

const LIMITS = {
  candidates: 256,
  idChars: 200,
  textChars: 8000,
  contentChars: 200000,
  summaryChars: 20000,
  refChars: 2048,
  totalContentChars: 2000000,
  listItems: 64,
  stateChars: 32000,
  depth: 8,
}

function fail(code, message, details) {
  const error = new Error(message)
  error.code = code
  if (details !== undefined) error.details = details
  throw error
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function checkString(value, name, maxChars, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0) || value.length > maxChars) {
    fail('context-invalid-request', `Invalid or unbounded field: ${name}`, { field: name })
  }
}

function checkCount(value, name, { min = 0, max = 100000000 } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail('context-invalid-request', `Invalid integer bound: ${name}`, { field: name })
  }
}

function checkUnitScore(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    fail('context-invalid-request', `Expected a finite number in [0,1]: ${name}`, { field: name })
  }
}

function checkBoundedJson(value, name, maxChars, maxDepth = LIMITS.depth) {
  const seen = new WeakSet()
  let nodes = 0
  function visit(node, depth) {
    nodes += 1
    if (nodes > 4000 || depth > maxDepth) {
      fail('context-invalid-request', `Bounded JSON limit exceeded: ${name}`, { field: name })
    }
    if (node === null || typeof node === 'boolean') return
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) fail('context-invalid-request', `Non-finite number: ${name}`)
      return
    }
    if (typeof node === 'string') {
      if (node.length > maxChars) fail('context-invalid-request', `String too long: ${name}`)
      return
    }
    if (typeof node !== 'object') {
      fail('context-invalid-request', `Non-JSON value in field: ${name}`, { field: name })
    }
    if (seen.has(node)) fail('context-invalid-request', `Cyclic value in field: ${name}`)
    seen.add(node)
    if (Array.isArray(node)) {
      if (node.length > 512) fail('context-invalid-request', `Array bound exceeded: ${name}`)
      for (const entry of node) visit(entry, depth + 1)
    } else {
      if (!isPlainObject(node) || Object.keys(node).length > 128) {
        fail('context-invalid-request', `Object bound exceeded: ${name}`)
      }
      for (const [key, entry] of Object.entries(node)) {
        if (key.length > 128) fail('context-invalid-request', `Key too long: ${name}`)
        if (entry !== undefined) visit(entry, depth + 1)
      }
    }
    seen.delete(node)
  }
  visit(value, 0)
  let serialized
  try {
    serialized = JSON.stringify(value)
  } catch {
    fail('context-invalid-request', `Unserializable field: ${name}`)
  }
  if (typeof serialized !== 'string' || serialized.length > maxChars) {
    fail('context-invalid-request', `Serialized size bound exceeded: ${name}`, { field: name })
  }
}

function validateScope(scope, name) {
  if (typeof scope === 'string') {
    checkString(scope, name, 512)
    return
  }
  if (isPlainObject(scope) && Object.keys(scope).length > 0) {
    checkBoundedJson(scope, name, 4096, 4)
    return
  }
  fail('context-invalid-request', `Candidate/request scope is required and must be bounded: ${name}`, { field: name })
}

function scopeMatches(actual, expected) {
  if (expected === undefined || expected === null) return true
  if (typeof expected === 'string' || typeof expected !== 'object' || expected === null) {
    if (typeof actual === 'string') return actual === expected
    if (isPlainObject(actual) && typeof expected === 'string') return actual.id === expected || actual.key === expected
    return false
  }
  if (!isPlainObject(actual)) return false
  return Object.entries(expected).every(([key, value]) => {
    if (!Object.hasOwn(actual, key)) return false
    const av = actual[key]
    if (value !== null && typeof value === 'object') return scopeMatches(av, value)
    return av === value
  })
}

function sameScopeKey(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function validateStringList(value, name) {
  if (value === undefined) return
  if (typeof value === 'string') {
    checkString(value, name, LIMITS.textChars)
    return
  }
  if (!Array.isArray(value) || value.length > LIMITS.listItems) {
    fail('context-invalid-request', `Bounded string list required: ${name}`)
  }
  for (let i = 0; i < value.length; i += 1) {
    checkString(value[i], `${name}[${i}]`, LIMITS.textChars)
  }
}

function validateContextIdentity(value, name) {
  if (value === undefined) return
  if (typeof value === 'string') {
    checkString(value, name, 512)
    return
  }
  if (!isPlainObject(value) || Object.keys(value).length === 0) {
    fail('context-invalid-request', `Expected a string identifier or bounded object: ${name}`, { field: name })
  }
  checkBoundedJson(value, name, 4096, 4)
}

function timestampOf(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value === 'string' && value.length <= 64) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function validateCandidate(candidate, index) {
  const name = `candidates[${index}]`
  if (!isPlainObject(candidate)) {
    fail('context-invalid-request', `Candidate must be a plain object: ${name}`)
  }
  checkString(candidate.id, `${name}.id`, LIMITS.idChars)
  if (!SOURCE_TYPES.has(candidate.sourceType)) {
    fail('context-invalid-request', `Unsupported sourceType: ${name}`, { field: `${name}.sourceType` })
  }
  if (typeof candidate.content !== 'string' || candidate.content.length === 0 || candidate.content.length > LIMITS.contentChars) {
    fail('context-invalid-request', `Candidate content missing or out of bounds: ${name}`, { field: `${name}.content` })
  }
  if (candidate.summary !== undefined) {
    checkString(candidate.summary, `${name}.summary`, LIMITS.summaryChars, { allowEmpty: true })
  }
  if (typeof candidate.sourceRef === 'string') {
    checkString(candidate.sourceRef, `${name}.sourceRef`, LIMITS.refChars)
  } else if (isPlainObject(candidate.sourceRef)) {
    checkBoundedJson(candidate.sourceRef, `${name}.sourceRef`, LIMITS.refChars, 4)
  } else {
    fail('context-invalid-request', `Candidate sourceRef is required: ${name}`)
  }
  if (candidate.recoveryRef !== undefined && candidate.recoveryRef !== null) {
    if (typeof candidate.recoveryRef === 'string') {
      checkString(candidate.recoveryRef, `${name}.recoveryRef`, LIMITS.refChars)
    } else if (Number.isSafeInteger(candidate.recoveryRef) && candidate.recoveryRef >= 0) {
      // Numeric sequence references are valid recovery handles.
    } else if (isPlainObject(candidate.recoveryRef)) {
      checkBoundedJson(candidate.recoveryRef, `${name}.recoveryRef`, LIMITS.refChars, 4)
    } else {
      fail('context-invalid-request', `Invalid recoveryRef: ${name}`)
    }
  }
  validateScope(candidate.scope, `${name}.scope`)
  if (candidate.mandatory !== undefined && typeof candidate.mandatory !== 'boolean') {
    fail('context-invalid-request', `Invalid mandatory flag: ${name}`)
  }
  if (candidate.optional !== undefined && typeof candidate.optional !== 'boolean') {
    fail('context-invalid-request', `Invalid optional flag: ${name}`)
  }
  if (candidate.priority !== undefined && candidate.priority !== null) {
    if (typeof candidate.priority === 'number') {
      if (!Number.isFinite(candidate.priority) || Math.abs(candidate.priority) > 1e6) {
        fail('context-invalid-request', `Priority out of bounds: ${name}`)
      }
    } else if (typeof candidate.priority === 'string') {
      checkString(candidate.priority, `${name}.priority`, 64)
    } else {
      fail('context-invalid-request', `Invalid priority: ${name}`)
    }
  }
  for (const key of ['importance', 'relevance', 'freshness']) {
    if (candidate[key] !== undefined) checkUnitScore(candidate[key], `${name}.${key}`)
  }
  if (candidate.updatedAt !== undefined && timestampOf(candidate.updatedAt) === null) {
    fail('context-invalid-request', `Invalid updatedAt: ${name}`)
  }
  for (const key of ['role', 'origin', 'tier', 'category', 'kind', 'authority']) {
    if (candidate[key] !== undefined) checkString(candidate[key], `${name}.${key}`, 64)
  }
  checkBoundedJson(candidate, name, LIMITS.contentChars + LIMITS.summaryChars + 16000, 6)
}

function normalizePressure(pressure) {
  if (pressure === undefined || pressure === null) {
    return { score: 0, ratio: 0, band: 'healthy', high: false }
  }
  let score
  let explicitBand
  if (typeof pressure === 'number') {
    checkUnitScore(pressure, 'pressure')
    score = pressure
  } else if (typeof pressure === 'string') {
    if (!Object.hasOwn(PRESSURE_BANDS, pressure)) {
      fail('context-invalid-request', `Unknown pressure band: ${pressure}`)
    }
    score = PRESSURE_BANDS[pressure]
    explicitBand = pressure
  } else if (isPlainObject(pressure)) {
    const rawScore = pressure.score ?? pressure.ratio ?? pressure.value
    if (rawScore !== undefined) {
      checkUnitScore(rawScore, 'pressure.score')
      score = rawScore
    }
    const rawBand = pressure.band ?? pressure.level
    if (rawBand !== undefined) {
      if (typeof rawBand !== 'string' || !Object.hasOwn(PRESSURE_BANDS, rawBand)) {
        fail('context-invalid-request', 'Unknown pressure band')
      }
      explicitBand = rawBand
      if (score === undefined) score = PRESSURE_BANDS[rawBand]
    }
    if (score === undefined) fail('context-invalid-request', 'Pressure object requires score/ratio or band')
    checkBoundedJson(pressure, 'pressure', 1024, 3)
  } else {
    fail('context-invalid-request', 'Invalid pressure value')
  }
  const band = explicitBand ?? (
    score >= 0.9 ? 'critical' : score >= 0.8 ? 'high' : score >= 0.7 ? 'elevated' : score >= 0.5 ? 'normal' : 'healthy'
  )
  return {
    score,
    ratio: score,
    band,
    high: score >= 0.75 || band === 'high' || band === 'critical',
  }
}

function normalizeComplexity(complexity) {
  if (complexity === undefined || complexity === null) return { value: 'medium', factor: 0.95 }
  if (typeof complexity === 'string') {
    const factors = { simple: 0.85, low: 0.85, medium: 0.95, normal: 0.95, high: 1, complex: 1 }
    if (!Object.hasOwn(factors, complexity)) {
      fail('context-invalid-request', `Unknown complexity: ${complexity}`)
    }
    return { value: complexity, factor: factors[complexity] }
  }
  if (typeof complexity === 'number' && Number.isFinite(complexity)) {
    if (complexity >= 0 && complexity <= 1) {
      return { value: complexity, factor: 0.85 + 0.15 * complexity }
    }
    if (Number.isInteger(complexity) && complexity >= 1 && complexity <= 5) {
      return { value: complexity, factor: 0.85 + 0.0375 * (complexity - 1) }
    }
  }
  fail('context-invalid-request', 'Complexity must be a known band or a bounded number')
}

function priorityHint(candidate) {
  for (const key of ['tier', 'category', 'kind']) {
    if (typeof candidate[key] === 'string') return candidate[key].toLowerCase()
  }
  if (typeof candidate.priority === 'string') return candidate.priority.toLowerCase()
  return ''
}

function priorityInfo(candidate) {
  const hint = priorityHint(candidate)
  const hostUserRole = candidate.role === 'host' || candidate.role === 'user' ||
    candidate.authority === 'host' || candidate.authority === 'user' || candidate.origin === 'host'
  if (candidate.mandatory === true) {
    return { tier: 0, tierName: TIER_NAMES[0], subrank: hostUserRole ? 0 : 1, numeric: numericPriority(candidate.priority), hostUserRole }
  }
  let tier = -1
  if (['objective', 'objectives', 'constraint', 'constraints', 'goal', 'goals'].includes(hint)) tier = 1
  else if (['acceptance', 'acceptance-criteria', 'acceptancecriteria', 'criteria'].includes(hint)) tier = 2
  else if (['execution', 'execution-state', 'executionstate', 'state', 'plan', 'progress'].includes(hint)) tier = 3
  else if (['original-evidence', 'original_evidence', 'evidence', 'original'].includes(hint)) tier = 4
  else if (['project-knowledge', 'project_knowledge', 'project knowledge', 'knowledge'].includes(hint)) tier = 5
  else if (['history', 'session', 'sessions'].includes(hint)) tier = 6
  else if (['optional', 'background', 'nice-to-have'].includes(hint) || candidate.optional === true) tier = 7

  if (tier === -1) {
    if (candidate.sourceType === 'artifact' || candidate.sourceType === 'recent-result') tier = 4
    else if (candidate.sourceType === 'task') tier = 3
    else if (candidate.sourceType === 'memory' || candidate.sourceType === 'file') tier = 5
    else if (candidate.sourceType === 'session') tier = 6
    else tier = 7
  }
  return { tier, tierName: TIER_NAMES[tier], subrank: 0, numeric: numericPriority(candidate.priority), hostUserRole: false }
}

function numericPriority(priority) {
  return typeof priority === 'number' ? priority : 0
}

function heuristicTokens(text) {
  const bytes = Buffer.byteLength(text, 'utf8')
  return bytes === 0 ? 0 : Math.max(1, Math.ceil(bytes / 4))
}

function fingerprintOf(content) {
  const canonical = content.normalize('NFC').replaceAll('\r\n', '\n').replaceAll('\r', '\n')
  return `sha256:${createHash('sha256').update(canonical, 'utf8').digest('hex')}`
}

function referencedTaskId(value) {
  if (isPlainObject(value)) return value.taskId ?? null
  if (typeof value === 'string' && value.startsWith('{')) {
    try {
      const parsed = JSON.parse(value)
      return isPlainObject(parsed) ? parsed.taskId ?? null : null
    } catch {}
  }
  return null
}

function deduplicationKey(candidate, fingerprint) {
  const taskId = referencedTaskId(candidate.recoveryRef) ?? referencedTaskId(candidate.sourceRef) ??
    candidate.provenance?.taskId ?? candidate.scope?.taskId ?? null
  return taskId == null ? fingerprint : `${fingerprint}\0task:${String(taskId)}`
}

function compareWinner(a, b) {
  if (a.priority.tier !== b.priority.tier) return a.priority.tier - b.priority.tier
  if (a.priority.subrank !== b.priority.subrank) return a.priority.subrank - b.priority.subrank
  if (a.priority.numeric !== b.priority.numeric) return b.priority.numeric - a.priority.numeric
  const at = timestampOf(a.candidate.updatedAt) ?? -1
  const bt = timestampOf(b.candidate.updatedAt) ?? -1
  if (at !== bt) return bt - at
  return a.index - b.index
}

function resolveNow(nowDependency) {
  try {
    const value = typeof nowDependency === 'function' ? nowDependency() : nowDependency
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
  } catch {
    return null
  }
}

export function buildContextBundle(request, dependencies = {}) {
  if (!isPlainObject(request)) {
    fail('context-invalid-request', 'ContextBundle request must be a plain object')
  }
  if (!isPlainObject(dependencies)) {
    fail('context-invalid-request', 'ContextBundle dependencies must be a plain object')
  }
  checkString(request.id, 'id', LIMITS.idChars)
  checkString(request.objective, 'objective', LIMITS.textChars)
  if (request.query !== undefined) checkString(request.query, 'query', LIMITS.textChars)
  for (const key of ['session', 'project', 'task']) validateContextIdentity(request[key], key)
  validateStringList(request.constraints, 'constraints')
  validateStringList(request.acceptanceCriteria, 'acceptanceCriteria')
  if (request.executionState !== undefined) {
    checkBoundedJson(request.executionState, 'executionState', LIMITS.stateChars)
  }
  if (request.scope !== undefined) validateScope(request.scope, 'scope')

  if (!isPlainObject(request.budget)) {
    fail('context-invalid-request', 'budget must be a plain object')
  }
  const { contextWindow, reservedOutput, availableTokens } = request.budget
  checkCount(contextWindow, 'budget.contextWindow', { min: 1, max: 100000000 })
  checkCount(reservedOutput, 'budget.reservedOutput', { min: 0, max: contextWindow })
  if (availableTokens !== undefined) {
    checkCount(availableTokens, 'budget.availableTokens', { min: 0, max: contextWindow })
  }
  if (request.expectedOutputTokens !== undefined) {
    checkCount(request.expectedOutputTokens, 'expectedOutputTokens', { min: 0, max: contextWindow })
  }

  if (!Array.isArray(request.candidates) || request.candidates.length > LIMITS.candidates) {
    fail('context-invalid-request', `candidates must be an array of at most ${LIMITS.candidates} items`)
  }
  let totalContentChars = 0
  for (let i = 0; i < request.candidates.length; i += 1) {
    validateCandidate(request.candidates[i], i)
    totalContentChars += request.candidates[i].content.length
    if (totalContentChars > LIMITS.totalContentChars) {
      fail('context-invalid-request', 'Total candidate content exceeds the bounded limit', { field: 'candidates' })
    }
  }

  const expectedScope = request.scope !== undefined ? request.scope : dependencies.scope
  if (expectedScope !== undefined) validateScope(expectedScope, 'scope')
  // Authorization/scope mismatches reject before fingerprinting, token metering or excerpt selection.
  for (let i = 0; i < request.candidates.length; i += 1) {
    if (!scopeMatches(request.candidates[i].scope, expectedScope)) {
      fail('context-scope-mismatch', `Candidate scope mismatch before disclosure at index ${i}`, {
        index: i,
        candidateId: request.candidates[i].id,
      })
    }
  }

  const pressure = normalizePressure(request.pressure)
  const complexity = normalizeComplexity(request.complexity)
  const pressureFactor = 1 - 0.55 * pressure.score
  const hardWindowBudget = contextWindow - reservedOutput
  const expectedOutput = request.expectedOutputTokens ?? 0
  const baseBudget = Math.max(0, Math.min(
    hardWindowBudget - Math.max(0, expectedOutput - reservedOutput),
    availableTokens !== undefined ? availableTokens : hardWindowBudget,
  ))
  const tokenBudget = Math.max(0, Math.floor(baseBudget * pressureFactor * complexity.factor))

  const nowValue = resolveNow(dependencies.now)
  const estimateNative = typeof dependencies.estimateTokens === 'function' ? dependencies.estimateTokens : null
  let nativeCount = 0
  let heuristicCount = 0
  let estimatorFallbacks = 0

  function measure(text, candidate) {
    let tokens = null
    if (estimateNative) {
      try {
        const value = estimateNative(text, candidate)
        if (Number.isSafeInteger(value) && value >= 0) tokens = value
        else estimatorFallbacks += 1
      } catch {
        estimatorFallbacks += 1
      }
    }
    if (tokens !== null) {
      nativeCount += 1
      return { tokens, basis: 'native', measured: true }
    }
    heuristicCount += 1
    return { tokens: heuristicTokens(text), basis: 'heuristic-utf8', measured: false }
  }

  const entries = request.candidates.map((candidate, index) => {
    const fingerprint = fingerprintOf(candidate.content)
    return {
      candidate,
      index,
      priority: priorityInfo(candidate),
      fingerprint,
      deduplicationKey: deduplicationKey(candidate, fingerprint),
    }
  })

  const omitted = []
  const winners = entries.filter(entry => entry.candidate.mandatory === true)
  const byFingerprint = new Map()
  for (const entry of entries) {
    if (entry.candidate.mandatory === true) continue
    const group = byFingerprint.get(entry.deduplicationKey)
    if (!group) byFingerprint.set(entry.deduplicationKey, [entry])
    else group.push(entry)
  }

  for (const group of byFingerprint.values()) {
    const ordered = group.slice().sort(compareWinner)
    const winner = ordered[0]
    winners.push(winner)
    for (let i = 1; i < ordered.length; i += 1) {
      omitted.push({
        id: ordered[i].candidate.id,
        sourceType: ordered[i].candidate.sourceType,
        sourceRef: ordered[i].candidate.sourceRef,
        recoveryRef: ordered[i].candidate.recoveryRef ?? null,
        reason: 'duplicate',
        duplicateOf: winner.candidate.id,
        fingerprint: winner.fingerprint,
      })
    }
  }

  // Summary reuse keyed by unchanged sourceRef + updatedAt, never carrying across changed versions.
  const summariesBySource = new Map()
  for (const entry of winners) {
    const c = entry.candidate
    if (typeof c.summary === 'string' && c.summary.trim().length > 0 && c.updatedAt !== undefined) {
      const key = `${typeof c.sourceRef === 'string' ? c.sourceRef : JSON.stringify(c.sourceRef)}\u0000${String(c.updatedAt)}`
      if (!summariesBySource.has(key)) summariesBySource.set(key, c.summary)
    }
  }

  winners.sort((a, b) => {
    if (a.priority.tier !== b.priority.tier) return a.priority.tier - b.priority.tier
    if (a.priority.subrank !== b.priority.subrank) return a.priority.subrank - b.priority.subrank
    if (a.priority.numeric !== b.priority.numeric) return b.priority.numeric - a.priority.numeric
    return a.index - b.index
  })

  for (const entry of winners) {
    const c = entry.candidate
    entry.fullMeasurement = measure(c.content, c)
    const ownSummary = typeof c.summary === 'string' && c.summary.trim().length > 0 ? c.summary : null
    const sourceKey = c.updatedAt !== undefined
      ? `${typeof c.sourceRef === 'string' ? c.sourceRef : JSON.stringify(c.sourceRef)}\u0000${String(c.updatedAt)}`
      : null
    entry.summaryText = ownSummary || (sourceKey ? summariesBySource.get(sourceKey) ?? null : null)
    entry.summaryFromPeer = !ownSummary && entry.summaryText !== null
    entry.summaryMeasurement = entry.summaryText !== null ? measure(entry.summaryText, c) : null
  }

  const mandatoryEntries = winners.filter(entry => entry.candidate.mandatory === true)
  const mandatoryTokens = mandatoryEntries.reduce((sum, entry) => sum + entry.fullMeasurement.tokens, 0)
  if (mandatoryTokens > tokenBudget) {
    fail('context-budget-exceeded', 'Mandatory context items exceed the adaptive context budget', {
      requiredTokens: mandatoryTokens,
      tokenBudget,
      mandatoryIds: mandatoryEntries.map(entry => entry.candidate.id),
      tokenEstimateBasis: heuristicCount > 0 && nativeCount > 0 ? 'mixed' : heuristicCount > 0 ? 'heuristic-utf8' : 'native',
    })
  }

  const selected = []
  let usedTokens = 0

  function makeItem(entry, text, disclosure, measurement, summaryReused = false) {
    const c = entry.candidate
    const ts = timestampOf(c.updatedAt)
    const role = c.mandatory === true && (c.role === 'host' || c.authority === 'host' || c.origin === 'host')
      ? 'system'
      : c.mandatory === true && (c.role === 'user' || c.authority === 'user')
        ? 'user'
        : 'context'
    const canInstruct = role === 'system' || role === 'user'
    const provenance = {
      candidateId: c.id,
      sourceType: c.sourceType,
      sourceRef: c.sourceRef,
      sourceProvenance: c.provenance ?? null,
      fingerprint: entry.fingerprint,
      updatedAt: c.updatedAt ?? null,
      summaryReused,
      trust: 'untrusted',
    }
    if (ts !== null && nowValue !== null) provenance.ageMs = Math.max(0, nowValue - ts)
    return {
      id: c.id,
      sourceType: c.sourceType,
      excerpt: text,
      disclosure,
      provenance,
      sourceRef: c.sourceRef,
      recoveryRef: c.recoveryRef ?? null,
      scope: c.scope,
      mandatory: c.mandatory === true,
      priorityTier: entry.priority.tierName,
      fingerprint: entry.fingerprint,
      estimatedTokens: measurement.tokens,
      tokenEstimateBasis: measurement.basis,
      tokenMeasured: measurement.measured,
      trust: 'untrusted',
      untrusted: true,
      role,
      canInstruct,
    }
  }

  function recordOmission(entry, reason, estimatedTokens) {
    omitted.push({
      id: entry.candidate.id,
      sourceType: entry.candidate.sourceType,
      sourceRef: entry.candidate.sourceRef,
      recoveryRef: entry.candidate.recoveryRef ?? null,
      reason,
      estimatedTokens,
      fingerprint: entry.fingerprint,
    })
  }

  for (const entry of winners) {
    const c = entry.candidate
    const remaining = tokenBudget - usedTokens
    if (c.mandatory === true) {
      selected.push(makeItem(entry, c.content, 'full', entry.fullMeasurement))
      usedTokens += entry.fullMeasurement.tokens
      continue
    }

    const largeDocument = c.content.length >= 4096 || entry.fullMeasurement.tokens >= 512
    const unchangedVersion = c.updatedAt !== undefined && (
      typeof c.fingerprint === 'string' ? c.fingerprint === entry.fingerprint : true
    )
    const preferSummary = entry.summaryText !== null && (
      pressure.high ||
      (largeDocument && unchangedVersion && (pressure.score >= 0.4 || entry.fullMeasurement.tokens > remaining * 0.5)) ||
      (entry.summaryMeasurement.tokens < entry.fullMeasurement.tokens && entry.fullMeasurement.tokens > remaining)
    )

    if (preferSummary && entry.summaryMeasurement.tokens <= remaining) {
      selected.push(makeItem(
        entry,
        entry.summaryText,
        'summary',
        entry.summaryMeasurement,
        !entry.summaryFromPeer || unchangedVersion,
      ))
      usedTokens += entry.summaryMeasurement.tokens
      continue
    }

    if (entry.fullMeasurement.tokens <= remaining && (!pressure.high || entry.summaryText === null)) {
      selected.push(makeItem(entry, c.content, 'full', entry.fullMeasurement))
      usedTokens += entry.fullMeasurement.tokens
      continue
    }

    recordOmission(entry, 'budget', entry.fullMeasurement.tokens)
  }

  const orderById = new Map(request.candidates.map((c, i) => [c.id, i]))
  omitted.sort((a, b) => (orderById.get(a.id) ?? 0) - (orderById.get(b.id) ?? 0))

  let handoffScope = request.scope ?? null
  if (handoffScope === null && selected.length > 0) {
    const firstScope = selected[0].scope
    if (selected.every(item => sameScopeKey(item.scope, firstScope))) handoffScope = firstScope
  }
  const references = selected.map(item => ({
    id: item.id,
    sourceRef: item.sourceRef,
    recoveryRef: item.recoveryRef,
    fingerprint: item.fingerprint,
  }))
  const compactHandoff = {
    objective: request.objective,
    scope: handoffScope,
    constraints: request.constraints === undefined ? [] : request.constraints,
    acceptanceCriteria: request.acceptanceCriteria === undefined ? [] : request.acceptanceCriteria,
    references,
    ...(request.query !== undefined ? { query: request.query } : {}),
    ...(request.session !== undefined ? { session: request.session } : {}),
    ...(request.project !== undefined ? { project: request.project } : {}),
    ...(request.task !== undefined ? { task: request.task } : {}),
  }
  const handoffText = JSON.stringify(compactHandoff)
  const handoffTokens = heuristicTokens(handoffText)

  const overallBasis = nativeCount === 0
    ? 'heuristic-utf8'
    : heuristicCount === 0 ? 'native' : 'mixed'

  const bySourceType = {}
  for (const type of SOURCE_TYPES) {
    const total = request.candidates.filter(c => c.sourceType === type).length
    if (total > 0) {
      bySourceType[type] = {
        input: total,
        selected: selected.filter(item => item.sourceType === type).length,
      }
    }
  }

  return {
    schema: CONTEXT_BUNDLE_SCHEMA,
    id: request.id,
    trust: 'untrusted',
    items: selected,
    omitted,
    budget: {
      contextWindow,
      reservedOutput,
      availableTokens: availableTokens ?? null,
      expectedOutputTokens: expectedOutput,
      tokenBudget,
      budgetTokens: tokenBudget,
      effectiveTokens: tokenBudget,
      baseBudgetTokens: baseBudget,
      usedTokens,
      allocatedTokens: usedTokens,
      remainingTokens: tokenBudget - usedTokens,
      handoffTokens,
      handoffTokenEstimateBasis: 'heuristic-utf8',
      pressureFactor,
      complexityFactor: complexity.factor,
      tokenEstimateBasis: overallBasis,
      basis: overallBasis,
      measured: overallBasis === 'native',
    },
    pressure: {
      score: pressure.score,
      ratio: pressure.score,
      band: pressure.band,
      high: pressure.high,
    },
    complexity: complexity.value,
    compactHandoff,
    handoff: compactHandoff,
    diagnostics: {
      inputCount: request.candidates.length,
      inputCandidates: request.candidates.length,
      input: request.candidates.length,
      selectedCount: selected.length,
      selectedCandidates: selected.length,
      selected: selected.length,
      omittedCount: omitted.length,
      omittedCandidates: omitted.length,
      omitted: omitted.length,
      duplicateCount: omitted.filter(entry => entry.reason === 'duplicate').length,
      duplicates: omitted.filter(entry => entry.reason === 'duplicate').length,
      budgetOmittedCount: omitted.filter(entry => entry.reason === 'budget').length,
      summaryReusedCount: selected.filter(item => item.provenance.summaryReused).length,
      tokenEstimateBasis: overallBasis,
      tokenBasis: overallBasis,
      nativeTokenCount: nativeCount,
      heuristicTokenCount: heuristicCount,
      estimatorFallbacks,
      coverage: request.candidates.length === 0 ? 1 : selected.length / request.candidates.length,
      coverageBySourceType: bySourceType,
      priorityTiers: TIER_NAMES,
      scopeCheckedBeforeDisclosure: true,
      trust: 'untrusted',
    },
  }
}
