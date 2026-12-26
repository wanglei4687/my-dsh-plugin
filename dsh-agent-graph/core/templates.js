import { GRAPH_SCHEMA } from './validation.js'

function compactResults(upstream) {
  return Object.fromEntries(Object.entries(upstream).map(([id, result]) => [id, {
    outcome: result.status ?? 'SUCCEEDED',
    structured: result.structured ?? null,
    resultRef: result.resultRef ?? null,
  }]))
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
      allowedFiles: write ? scope.allowedFiles : [],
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
      agent('plan', 'planning', 'Produce the smallest executable implementation and verification plan.', scope, { dependsOn: ['explore'] }),
      agent('implement', 'coding', 'Implement the authorized primary flow within the declared file scope.', scope, { dependsOn: ['plan'] }),
      {
        id: 'verify', type: 'tool', action: 'project.test', dependsOn: ['implement'],
        access: 'write', resources: ['repository:test'], timeoutMs: scope.testTimeoutMs ?? 120_000,
      },
      agent('review', 'review', 'Review the actual change and verification evidence; report findings without edits.', scope, { dependsOn: ['verify'] }),
      {
        id: 'finalize', type: 'tool', action: 'graph.finalize', dependsOn: ['review'], access: 'read_only',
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
      agent('correctness-analysis', 'review', 'Analyze correctness and regression risk using scoped evidence.', effective, { dependsOn: ['scope-discovery'] }),
      agent('authorization-analysis', 'review', 'Analyze authorization, lifecycle and data-integrity boundaries.', effective, { dependsOn: ['scope-discovery'] }),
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
        dependsOn: ['evidence-verification'], access: 'read_only',
      },
    ],
  }
}
