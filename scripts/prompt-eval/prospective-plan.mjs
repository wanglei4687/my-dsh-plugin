import { createHash } from 'node:crypto'

const arms = ['baseline', 'template', 'profile', 'override']
const planFields = ['schemaVersion', 'runId', 'evidenceKind', 'revision', 'split', 'corpusRevision', 'rubricRevision',
  'registryRevision', 'contract', 'apiProtocol', 'ordering', 'scheduleSeed', 'retry', 'endpoint', 'maxAttempts',
  'budget', 'analysis', 'cachePolicy', 'authorization', 'jobs', 'scoring', 'priming']
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
const token = value => typeof value === 'string' && /^[\w.:/@-]{1,256}$/.test(value)
const measurement = value => Number.isSafeInteger(value) && value >= 0
const positive = value => Number.isSafeInteger(value) && value > 0
const finite = value => typeof value === 'number' && Number.isFinite(value)
const text = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const exact = (value, fields) => plain(value) && Reflect.ownKeys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field))

function canonical(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) return value.map(canonical)
  if (!plain(value)) throw new TypeError('Plan contains a non-plain value')
  return Object.fromEntries(Object.keys(value).sort().map(key => {
    if (value[key] === undefined) throw new TypeError('Plan contains undefined')
    return [key, canonical(value[key])]
  }))
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

function digest(payload) {
  return createHash('sha256').update(JSON.stringify(canonical(payload))).digest('hex')
}

function endpointKey(endpoint) {
  return JSON.stringify(['provider', 'model', 'revision', 'effort', 'providerRevision'].map(key => endpoint[key]))
}

function validEndpoint(endpoint) {
  return exact(endpoint, ['provider', 'model', 'revision', 'effort', 'providerRevision']) &&
    ['provider', 'model', 'revision', 'effort', 'providerRevision'].every(key => token(endpoint[key]))
}

function validRubric(rubric) {
  return exact(rubric, ['finding', 'criteria']) && text(rubric.criteria, 4096) &&
    (rubric.finding === null || exact(rubric.finding, ['path', 'line']) &&
      text(rubric.finding.path, 256) && positive(rubric.finding.line))
}

function validatePayload(plan) {
  if (!exact(plan, planFields) || plan.schemaVersion !== 1 || !id(plan.runId) ||
      !['synthetic', 'real'].includes(plan.evidenceKind) || !id(plan.revision) ||
      !id(plan.split) || !token(plan.corpusRevision) || !token(plan.rubricRevision) ||
      !id(plan.registryRevision) || plan.contract !== 'review-v1' ||
      !['chat-completions', 'messages', 'responses'].includes(plan.apiProtocol) ||
      plan.ordering !== 'seeded-lcg-v1' || !measurement(plan.scheduleSeed) ||
      plan.retry !== 'transport-or-first-schema-invalid' || !validEndpoint(plan.endpoint) ||
      !positive(plan.maxAttempts) || plan.maxAttempts > 3) {
    throw new TypeError('Invalid prospective plan identity')
  }
  if (plan.evidenceKind === 'real' && [plan.runId, plan.corpusRevision, plan.rubricRevision, plan.endpoint.provider]
    .some(value => /synthetic/i.test(value))) {
    throw new TypeError('Real evidence cannot use synthetic identities')
  }
  if (!exact(plan.budget, ['currency', 'costUnit', 'tokenAccounting', 'maxTokens', 'maxCostMicros']) ||
      plan.budget.currency !== 'USD' || plan.budget.costUnit !== 'micro-usd' ||
      plan.budget.tokenAccounting !== 'input-output-cache-retries-priming-verification' ||
      !positive(plan.budget.maxTokens) || !positive(plan.budget.maxCostMicros)) {
    throw new TypeError('Invalid prospective budget')
  }
  const analysisFields = ['controlArm', 'primaryArm', 'riskDifferenceMin', 'costReductionMin',
    'nonInferiorityMargin', 'alpha', 'multiplicity', 'multiplicityFactor', 'subgroupTests', 'interval',
    'percentile', 'primaryTwoSidedConfidence', 'primaryLowerQuantile', 'primaryUpperQuantile',
    'correctedAlpha', 'subgroupLowerQuantile', 'costGateEstimate',
    'controlZeroCost', 'primingAttribution', 'primaryReplicate', 'costReplicate', 'bootstrapIterations',
    'bootstrapSeed', 'coverageRequired', 'powerSignoff', 'powerEvidence']
  const analysis = plan.analysis
  if (!exact(analysis, analysisFields) || analysis.controlArm !== 'baseline' ||
      analysis.primaryArm !== 'override' || !finite(analysis.riskDifferenceMin) ||
      analysis.riskDifferenceMin < 0 || analysis.riskDifferenceMin > 1 ||
      !finite(analysis.costReductionMin) || analysis.costReductionMin < 0 || analysis.costReductionMin >= 1 ||
      !finite(analysis.nonInferiorityMargin) || analysis.nonInferiorityMargin < 0 ||
      analysis.nonInferiorityMargin > 1 || !finite(analysis.alpha) || analysis.alpha <= 0 ||
      analysis.alpha >= 1 || analysis.multiplicity !== 'bonferroni' ||
      !positive(analysis.multiplicityFactor) || analysis.multiplicityFactor > 32 ||
      analysis.subgroupTests !== 8 || analysis.multiplicityFactor !== analysis.subgroupTests ||
      analysis.interval !== 'percentile' || analysis.percentile !== 'nearest-rank' ||
      analysis.primaryTwoSidedConfidence !== 0.95 || analysis.primaryLowerQuantile !== 0.025 ||
      analysis.primaryUpperQuantile !== 0.975 || analysis.correctedAlpha !== analysis.alpha / analysis.multiplicityFactor ||
      analysis.subgroupLowerQuantile !== analysis.correctedAlpha || analysis.costGateEstimate !== 'point' ||
      analysis.controlZeroCost !== 'hold' || analysis.primingAttribution !== 'warm-arm-cohort' ||
      analysis.primaryReplicate !== 1 || analysis.costReplicate !== 1 ||
      !positive(analysis.bootstrapIterations) || analysis.bootstrapIterations > 100000 ||
      !measurement(analysis.bootstrapSeed) || analysis.coverageRequired !== 1 ||
      typeof analysis.powerSignoff !== 'boolean' || !token(analysis.powerEvidence) ||
      analysis.powerSignoff && !/^[a-f0-9]{64}$/.test(analysis.powerEvidence)) {
    throw new TypeError('Invalid prospective analysis')
  }
  if (!exact(plan.cachePolicy, ['isolation', 'namespace', 'coldNamespace', 'warmNamespace', 'priming']) ||
      !['provider-namespace', 'fresh-prefix'].includes(plan.cachePolicy.isolation) ||
      !token(plan.cachePolicy.namespace) || plan.cachePolicy.coldNamespace !== 'unique-per-attempt' ||
      plan.cachePolicy.warmNamespace !== 'per-arm-prefix' || plan.cachePolicy.priming !== 'uniform-per-arm') {
    throw new TypeError('Invalid prospective cache policy')
  }
  if (!exact(plan.authorization, ['protocolApproved', 'corpusSealed', 'gradersIndependent']) ||
      Object.values(plan.authorization).some(value => typeof value !== 'boolean')) {
    throw new TypeError('Invalid prospective authorization')
  }
  if (!Array.isArray(plan.jobs) || !plan.jobs.length || plan.jobs.length > 4096 ||
      !Array.isArray(plan.scoring) || plan.scoring.length !== plan.jobs.length ||
      !Array.isArray(plan.priming) || plan.priming.length > 1024) {
    throw new TypeError('Invalid prospective collections')
  }

  const jobs = new Map()
  for (const job of plan.jobs) {
    if (!exact(job, ['id', 'prompt', 'endpoint', 'cache', 'tools', 'tokenBudget', 'reserve']) || !id(job.id) ||
        jobs.has(job.id) || !text(job.prompt, 200000) || !validEndpoint(job.endpoint) ||
        endpointKey(job.endpoint) !== endpointKey(plan.endpoint) || !['cold', 'warm'].includes(job.cache) ||
        !Array.isArray(job.tools) || job.tools.length || !exact(job.reserve, ['tokens', 'costMicros']) ||
        !exact(job.tokenBudget, ['inputTokens', 'cacheTokens', 'outputTokens']) ||
        !positive(job.tokenBudget.inputTokens) || !measurement(job.tokenBudget.cacheTokens) ||
        !positive(job.tokenBudget.outputTokens) ||
        job.tokenBudget.inputTokens + job.tokenBudget.cacheTokens + job.tokenBudget.outputTokens !== job.reserve.tokens ||
        !positive(job.reserve.tokens) || !positive(job.reserve.costMicros)) {
      throw new TypeError('Invalid prospective job')
    }
    jobs.set(job.id, job)
  }

  const scoring = new Map()
  const groups = new Map()
  const cases = new Map()
  for (const row of plan.scoring) {
    const fields = ['id', 'scenarioId', 'caseId', 'locale', 'difficulty', 'cache', 'repetition', 'arm', 'rubric', 'seed']
    if (!exact(row, fields) || !id(row.id) || scoring.has(row.id) || !jobs.has(row.id) ||
        !id(row.scenarioId) || !id(row.caseId) || !['en', 'zh'].includes(row.locale) ||
        !['defect', 'clean'].includes(row.difficulty) || row.cache !== jobs.get(row.id).cache ||
        ![1, 2].includes(row.repetition) || !arms.includes(row.arm) || !measurement(row.seed) ||
        !validRubric(row.rubric) || (row.difficulty === 'defect') !== (row.rubric.finding !== null)) {
      throw new TypeError('Invalid prospective scoring row')
    }
    const caseKey = [row.scenarioId, row.caseId, row.locale, row.difficulty].join('/')
    if (cases.has(row.caseId) && cases.get(row.caseId) !== caseKey) throw new TypeError('Conflicting case binding')
    cases.set(row.caseId, caseKey)
    const groupKey = [row.scenarioId, row.caseId, row.locale, row.difficulty, row.cache, row.repetition].join('/')
    const rubricKey = JSON.stringify(canonical(row.rubric))
    const outputTokens = jobs.get(row.id).tokenBudget.outputTokens
    const group = groups.get(groupKey) ?? { arms: new Set(), seed: row.seed, rubricKey, outputTokens }
    if (group.seed !== row.seed || group.rubricKey !== rubricKey || group.outputTokens !== outputTokens ||
        group.arms.has(row.arm)) {
      throw new TypeError('Duplicate or unpaired prospective arm')
    }
    group.arms.add(row.arm)
    groups.set(groupKey, group)
    scoring.set(row.id, row)
  }
  for (const group of groups.values()) {
    if (group.arms.size !== arms.length || arms.some(arm => !group.arms.has(arm))) {
      throw new TypeError('Incomplete prospective arm group')
    }
  }

  const extraIds = new Set()
  const warmCoverage = new Map()
  const costCoverage = new Map()
  const primePrefixes = new Set()
  for (const row of plan.priming) {
    const fields = ['id', 'kind', 'prompt', 'endpoint', 'cache', 'arm', 'tokenBudget', 'reserve', 'comparisonJobIds', 'costJobIds']
    if (!exact(row, fields) || !Array.isArray(row.comparisonJobIds) || !Array.isArray(row.costJobIds) ||
        !id(row.id) || extraIds.has(row.id) || jobs.has(row.id) ||
        !['priming', 'verification'].includes(row.kind) || !text(row.prompt, 200000) ||
        !validEndpoint(row.endpoint) || endpointKey(row.endpoint) !== endpointKey(plan.endpoint) ||
        !['cold', 'warm'].includes(row.cache) || !arms.includes(row.arm) ||
        row.kind === 'priming' && (row.cache !== 'warm' || row.comparisonJobIds.length === 0 || row.costJobIds.length !== 1) ||
        !exact(row.reserve, ['tokens', 'costMicros']) || !positive(row.reserve.tokens) ||
        !exact(row.tokenBudget, ['inputTokens', 'cacheTokens', 'outputTokens']) ||
        !positive(row.tokenBudget.inputTokens) || !measurement(row.tokenBudget.cacheTokens) ||
        !positive(row.tokenBudget.outputTokens) ||
        row.tokenBudget.inputTokens + row.tokenBudget.cacheTokens + row.tokenBudget.outputTokens !== row.reserve.tokens ||
        !positive(row.reserve.costMicros) || row.comparisonJobIds.length > plan.jobs.length ||
        new Set(row.comparisonJobIds).size !== row.comparisonJobIds.length ||
        new Set(row.costJobIds).size !== row.costJobIds.length) {
      throw new TypeError('Invalid prospective priming row')
    }
    const comparisonIds = new Set(row.comparisonJobIds)
    if (row.kind === 'priming') {
      const prefixKey = JSON.stringify([row.arm, createHash('sha256').update(row.prompt).digest('hex')])
      if (primePrefixes.has(prefixKey)) throw new TypeError('Duplicate arm/prefix priming')
      primePrefixes.add(prefixKey)
    }
    for (const jobId of comparisonIds) {
      const target = scoring.get(jobId)
      if (!target || target.arm !== row.arm || target.cache !== row.cache ||
          row.kind === 'priming' && (target.cache !== 'warm' || jobs.get(jobId).prompt !== row.prompt) ||
          row.kind === 'priming' && warmCoverage.has(jobId)) {
        throw new TypeError('Invalid priming attribution')
      }
      if (row.kind === 'priming') warmCoverage.set(jobId, row.id)
    }
    for (const jobId of row.costJobIds) {
      if (!comparisonIds.has(jobId) || scoring.get(jobId)?.repetition !== 1 || costCoverage.has(jobId)) {
        throw new TypeError('Invalid priming cost attribution')
      }
      costCoverage.set(jobId, row.id)
    }
    extraIds.add(row.id)
  }
  for (const row of plan.scoring) {
    if (row.cache === 'warm' && !warmCoverage.has(row.id)) throw new TypeError('Missing warm-prefix priming')
    if (row.cache === 'warm' && row.repetition === 1 && !costCoverage.has(row.id)) {
      throw new TypeError('Missing warm-prime cost attribution')
    }
  }
  return plan
}

export function createProspectivePlan(input) {
  const payload = structuredClone(input)
  validatePayload(payload)
  return freeze({ ...payload, planId: digest(payload) })
}

export function validateProspectivePlan(plan) {
  if (!exact(plan, [...planFields, 'planId']) || !/^[a-f0-9]{64}$/.test(plan.planId)) {
    throw new TypeError('Invalid prospective plan envelope')
  }
  const payload = Object.fromEntries(planFields.map(field => [field, plan[field]]))
  validatePayload(payload)
  if (digest(payload) !== plan.planId) throw new Error('Prospective plan identity mismatch')
  return plan
}

export function classifyObservedCache(usage) {
  if (!plain(usage) || !positive(usage.input) || !measurement(usage.cacheRead) ||
      !measurement(usage.cacheMiss) || usage.cacheRead + usage.cacheMiss !== usage.input) return 'unknown'
  return usage.cacheRead === 0 ? 'cold' : 'warm'
}

export function verifyObservedCache({
  scheduled,
  usage,
  prefixAttributed = false,
  isolationVerified = false,
  allInputMissesVerified = false,
}) {
  const observed = classifyObservedCache(usage)
  const evidence = observed === 'cold' ? isolationVerified && allInputMissesVerified :
    observed === 'warm' ? prefixAttributed : false
  const verified = evidence && observed === scheduled
  return {
    observed,
    verified,
    mismatch: observed !== 'unknown' && observed !== scheduled,
    reason: observed === 'unknown' ? 'unknown' : !evidence ? 'unverified' : verified ? null : 'cohort-mismatch',
  }
}
