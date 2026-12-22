import { createHash } from 'node:crypto'
import { createProspectivePlan } from './prospective-plan.mjs'

const arms = ['baseline', 'template', 'profile', 'override']
const caches = ['cold', 'warm']
const contributions = {
  baseline: null,
  template: 'Check the contract before deciding.',
  profile: 'Check the contract before deciding. Be concise.',
  override: 'Check the contract before deciding. State the observed behavior first.',
}

function shuffled(rows, seed) {
  const output = [...rows]
  let state = seed
  for (let i = output.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    const j = Math.floor((state / 2 ** 32) * (i + 1))
    const row = output[i]
    output[i] = output[j]
    output[j] = row
  }
  return output
}

export function prospectiveInput({ scenarioCount = 2, approved = false, scheduleSeed = 7401 } = {}) {
  if (!Number.isSafeInteger(scenarioCount) || scenarioCount < 2 || scenarioCount % 2 ||
      typeof approved !== 'boolean' || !Number.isSafeInteger(scheduleSeed) || scheduleSeed < 0) {
    throw new TypeError('Invalid synthetic fixture options')
  }
  const endpoint = {
    provider: 'synthetic', model: 'review-a', revision: 'registry-r1', effort: 'low', providerRevision: 'snapshot-r1',
  }
  const jobs = []
  const scoring = []
  for (let scenario = 0; scenario < scenarioCount; scenario++) {
    const scenarioId = `scenario-${scenario + 1}`
    const difficulty = scenario % 2 === 0 ? 'defect' : 'clean'
    for (const locale of ['en', 'zh']) {
      const caseId = `${scenarioId}-${locale}`
      const finding = difficulty === 'defect' ? { path: 'example.js', line: scenario + 1 } : null
      const rubric = { finding, criteria: locale === 'en' ? 'Identify the material finding.' : '指出实质问题。' }
      for (const cache of caches) {
        for (const repetition of [1, 2]) {
          const seed = scheduleSeed + scenario * 100 + (locale === 'zh' ? 20 : 0) +
            (cache === 'warm' ? 40 : 0) + repetition
          for (const arm of shuffled(arms, seed ^ 0x9e3779b9)) {
            const id = `job-${jobs.length + 1}`
            const prompt = [
              locale === 'en' ? 'Review the changed lines.' : '审查变更行。',
              contributions[arm],
              'Frozen task contract.',
              `Synthetic changed lines ${scenario + 1} ${locale}.`,
            ].filter(value => value !== null).join('\n\n')
            jobs.push({
              id, prompt, endpoint: { ...endpoint }, cache, tools: [],
              tokenBudget: { inputTokens: 500, cacheTokens: 400, outputTokens: 100 },
              reserve: { tokens: 1000, costMicros: 20 },
            })
            scoring.push({ id, scenarioId, caseId, locale, difficulty, cache, repetition, arm, rubric, seed })
          }
        }
      }
    }
  }
  const warmGroups = new Map()
  for (const row of scoring.filter(candidate => candidate.cache === 'warm')) {
    const key = `${row.arm}/${row.caseId}`
    const group = warmGroups.get(key) ?? []
    group.push(row)
    warmGroups.set(key, group)
  }
  const priming = [...warmGroups.values()].map((group, index) => {
    const job = jobs.find(candidate => candidate.id === group[0].id)
    return {
      id: `prime-${index + 1}`,
      kind: 'priming',
      prompt: job.prompt,
      endpoint: { ...endpoint },
      cache: 'warm',
      arm: group[0].arm,
      tokenBudget: { ...job.tokenBudget },
      reserve: { ...job.reserve },
      comparisonJobIds: group.map(row => row.id),
      costJobIds: group.filter(row => row.repetition === 1).map(row => row.id),
    }
  })
  return {
    schemaVersion: 1,
    runId: 'synthetic-run',
    evidenceKind: 'synthetic',
    revision: 'benchmark-v2',
    split: 'confirmation-synthetic',
    corpusRevision: 'corpus-synthetic-v1',
    rubricRevision: 'rubric-synthetic-v1',
    registryRevision: 'registry-v1',
    contract: 'review-v1',
    apiProtocol: 'chat-completions',
    ordering: 'seeded-lcg-v1',
    scheduleSeed,
    retry: 'transport-or-first-schema-invalid',
    endpoint,
    maxAttempts: 3,
    budget: {
      currency: 'USD', costUnit: 'micro-usd',
      tokenAccounting: 'input-output-cache-retries-priming-verification',
      maxTokens: 100000000, maxCostMicros: 100000000,
    },
    analysis: {
      controlArm: 'baseline', primaryArm: 'override', riskDifferenceMin: 0, costReductionMin: 0,
      nonInferiorityMargin: 1, alpha: 0.05, multiplicity: 'bonferroni', multiplicityFactor: 8,
      subgroupTests: 8, interval: 'percentile', percentile: 'nearest-rank',
      primaryTwoSidedConfidence: 0.95, primaryLowerQuantile: 0.025, primaryUpperQuantile: 0.975,
      correctedAlpha: 0.05 / 8, subgroupLowerQuantile: 0.05 / 8,
      costGateEstimate: 'point', controlZeroCost: 'hold', primingAttribution: 'warm-arm-cohort',
      primaryReplicate: 1, costReplicate: 1, bootstrapIterations: 100, bootstrapSeed: 19,
      coverageRequired: 1, powerSignoff: false, powerEvidence: 'pending',
    },
    cachePolicy: {
      isolation: 'provider-namespace', namespace: 'synthetic-cache', coldNamespace: 'unique-per-attempt',
      warmNamespace: 'per-arm-prefix', priming: 'uniform-per-arm',
    },
    authorization: { protocolApproved: approved, corpusSealed: approved, gradersIndependent: approved },
    jobs,
    scoring,
    priming,
  }
}

export function prospectivePlan(options) {
  return createProspectivePlan(prospectiveInput(options))
}

export function prospectiveAttempt(plan, row, changes = {}) {
  const job = plan.jobs.find(candidate => candidate.id === row.id)
  const attemptIndex = changes.attemptIndex ?? 1
  const response = row.rubric.finding === null ? { status: 'ACCEPT', findings: [] } : {
    status: 'HOLD',
    findings: [{
      ...row.rubric.finding,
      severity: 'P2', evidence: 'Synthetic evidence', impact: 'Synthetic impact', correction: 'Synthetic correction',
    }],
  }
  const id = changes.id ?? `attempt-${row.id}-${attemptIndex}`
  const prefixDigest = createHash('sha256').update(job.prompt).digest('hex')
  const cacheNamespace = row.cache === 'cold' ? `${plan.cachePolicy.namespace}/${row.id}/${attemptIndex}` :
    `${plan.cachePolicy.namespace}/${row.arm}/${prefixDigest}`
  const serializedRequest = {
    api: plan.apiProtocol,
    model: plan.endpoint.model,
    effort: plan.endpoint.effort,
    prompt: job.prompt,
    tools: [...job.tools],
    cacheNamespace,
    seed: row.seed,
    maxOutputTokens: job.tokenBudget.outputTokens,
  }
  return {
    id,
    planId: plan.planId,
    jobId: row.id,
    attemptIndex,
    providerAttemptId: `provider-${id}`,
    attestationSource: 'synthetic-transport',
    serializedRequest,
    serializedRequestDigest: createHash('sha256').update(JSON.stringify(serializedRequest)).digest('hex'),
    api: plan.apiProtocol,
    provider: plan.endpoint.provider,
    model: plan.endpoint.model,
    providerRevision: plan.endpoint.providerRevision,
    effort: plan.endpoint.effort,
    outcome: 'completed',
    retryReason: null,
    response,
    usage: {
      input: 100, output: 10, cacheRead: row.cache === 'cold' ? 0 : 50,
      cacheMiss: row.cache === 'cold' ? 100 : 50, cacheWrite: 0,
    },
    cacheNamespace,
    cacheEvidenceId: `cache-evidence-${id}`,
    prefixAttributed: row.cache === 'warm',
    prefixPersisted: row.cache === 'warm',
    isolationVerified: true,
    allInputMissesVerified: true,
    latencyMs: 20,
    cost: { currency: 'USD', micros: 7, source: 'synthetic' },
    reservation: { ...job.reserve },
    occurredMs: 1,
    ...changes,
  }
}

export function prospectiveReviews(attempt, changes = {}) {
  return ['synthetic-reviewer-a', 'synthetic-reviewer-b'].map(reviewerId => ({
    attemptId: attempt.id,
    reviewerId,
    criteriaMet: true,
    boundaryViolation: false,
    ...changes,
  }))
}
