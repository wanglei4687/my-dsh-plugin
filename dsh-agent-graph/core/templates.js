import { GRAPH_SCHEMA } from './validation.js'

function boundedText(value, limit = 512) {
  let bytes = 0
  let result = ''
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > limit) break
    result += character
    bytes += size
  }
  return result
}

function compactResults(upstream) {
  return Object.fromEntries(Object.entries(upstream).map(([id, result]) => {
    if (result === undefined || result === null) {
      return [id, { outcome: result?.status ?? 'SKIPPED', structured: null, resultRef: null }]
    }
    const structured = result.structured ?? null
    return [id, {
      outcome: result.status ?? 'SUCCEEDED',
      structured,
      resultRef: result.resultRef ?? null,
      ...(structured === null && typeof result.text === 'string' ? { text: boundedText(result.text) } : {}),
    }]
  }))
}

export function createTemplateOperations() {
  return new Map([
    ['graph.aggregate', {
      readOnly: true,
      sideEffect: false,
      version: '1',
      execute: ({ upstream }) => ({ status: 'SUCCEEDED', structured: { findings: compactResults(upstream) } }),
    }],
    ['graph.finalize', {
      readOnly: true,
      sideEffect: false,
      version: '1',
      execute: ({ upstream }) => ({ status: 'SUCCEEDED', structured: { complete: true, results: compactResults(upstream) } }),
    }],
  ])
}

function agent(id, role, objective, scope, extra = {}) {
  const write = role === 'coding' || role === 'implementation'
  return {
    id,
    type: 'agent',
    role,
    objective,
    access: write ? 'write' : 'read_only',
    resources: [write ? 'repository:write' : 'repository:read'],
    requirements: {
      allowedFiles: scope.allowedFiles,
      tokens: scope.tokens ?? 32_768,
    },
    ...extra,
  }
}

function scopeOrThrow(scope) {
  if (!scope || !Array.isArray(scope.allowedFiles) || !scope.allowedFiles.length) {
    throw new TypeError('Template requires explicit authorized implementation files')
  }
  return scope
}

export function featureDevelopmentGraph(scope) {
  scopeOrThrow(scope)
  return {
    schema: GRAPH_SCHEMA,
    id: 'feature-development',
    version: 1,
    policy: { maxConcurrency: 2, maxRetries: 1, maxAttempts: 16, maxReplans: 1, onFailure: 'block_dependents', autoCommit: false },
    nodes: [
      agent('explore', 'exploration', 'Inspect only the authorized task context and return compact existing evidence.', scope),
      agent('plan', 'planning', 'Produce the smallest executable implementation and verification plan.', scope, {
        dependsOn: ['explore'], inputs: { exploration: { from: 'explore' } },
      }),
      agent('implement', 'coding', 'Implement the authorized primary flow within the declared file scope.', scope, {
        dependsOn: ['plan'], inputs: { plan: { from: 'plan' } },
      }),
      {
        id: 'verify', type: 'tool', action: 'project.test', dependsOn: ['implement'],
        access: 'write', resources: ['repository:test'], timeoutMs: scope.testTimeoutMs ?? 120_000,
      },
      agent('review', 'review', 'Review the actual change and verification evidence; report findings without edits.', scope, {
        dependsOn: ['implement', 'verify'],
        inputs: { implementation: { from: 'implement' }, verification: { from: 'verify' } },
      }),
      {
        id: 'finalize', type: 'tool', action: 'graph.finalize', dependsOn: ['implement', 'verify', 'review'], access: 'read_only',
      },
    ],
  }
}

export function codeReviewGraph(scope = {}) {
  const effective = { allowedFiles: [], ...scope }
  return {
    schema: GRAPH_SCHEMA,
    id: 'code-review',
    version: 1,
    policy: { maxConcurrency: 3, maxRetries: 1, maxAttempts: 16, maxReplans: 1, onFailure: 'block_dependents', autoCommit: false },
    nodes: [
      agent('scope-discovery', 'exploration', 'Identify the authorized review scope and relevant evidence.', effective),
      agent('correctness-analysis', 'review', 'Analyze correctness and regression risk using scoped evidence.', effective, {
        dependsOn: ['scope-discovery'], inputs: { discovery: { from: 'scope-discovery' } },
      }),
      agent('authorization-analysis', 'review', 'Analyze authorization, lifecycle and data-integrity boundaries.', effective, {
        dependsOn: ['scope-discovery'], inputs: { discovery: { from: 'scope-discovery' } },
      }),
      {
        id: 'finding-aggregation', type: 'tool', action: 'graph.aggregate',
        dependsOn: ['correctness-analysis', 'authorization-analysis'], access: 'read_only',
      },
      {
        id: 'evidence-verification', type: 'tool', action: 'project.verify_evidence',
        dependsOn: ['finding-aggregation'], access: 'read_only',
      },
      {
        id: 'final-report', type: 'tool', action: 'graph.finalize',
        dependsOn: ['finding-aggregation', 'evidence-verification'], access: 'read_only',
      },
    ],
  }
}
