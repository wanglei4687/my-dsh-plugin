import { isAbsolute } from 'node:path'
import { createGraphRuntime } from './core/runtime.js'
import { createGraphStore } from './core/store.js'
import { createNodeContextPreparer, createMemorySearch } from './core/context.js'
import { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter } from './host.js'
import { graphError } from './core/validation.js'

export const name = 'agent-graph'
export const inject = []

export function apply(_ctx, { enabled = false } = {}) {
  if (!enabled) return
  throw graphError('trusted-composition-required')
}

export function createAgentGraphHostComposition({ ctx, config = {}, trusted = {} } = {}) {
  if (config.enabled !== true) return Object.freeze({ runtime: null, async dispose() {} })
  if (typeof trusted.authorize !== 'function' || typeof trusted.resolveParent !== 'function' ||
      typeof config.databasePath !== 'string' || !isAbsolute(config.databasePath)) {
    throw graphError('trusted-composition-required')
  }
  const allowedResources = config.resources === undefined ? null : new Set(config.resources)
  const authorize = event => {
    if (allowedResources && event.node?.resources.some(resource => !allowedResources.has(resource))) return false
    return trusted.authorize(event) === true
  }
  const adapter = createDshExecutionAdapter({
    ctx,
    resolveParent: trusted.resolveParent,
    nativeProvider: config.nativeProvider ?? 'spawn',
    readOnly: config.readOnlyEnforcement === true,
  })
  const trace = createWorkflowTraceEmitter({ ctx })
  const prepareContext = createNodeContextPreparer({
    renderRoleHandoff: trusted.renderRoleHandoff,
    memorySearch: trusted.memorySearch ?? createMemorySearch({ ctx }),
    resolveExecution: trusted.resolveExecution,
    contextAllowance: trusted.contextAllowance,
    references: config.references,
    constraints: config.constraints,
    acceptance: config.acceptance,
  })
  const runtime = createGraphRuntime({
    store: createGraphStore({ path: config.databasePath }),
    adapters: { host: adapter, default: adapter },
    operations: trusted.operations ?? new Map(),
    router: createHostRouting({
      ctx,
      resolveExecution: trusted.resolveExecution ?? trusted.resolveParent,
      fallback: trusted.fallbackRoute,
    }),
    prepareContext,
    authorize,
    artifactContext: trusted.artifactContext,
    emit: event => {
      trace(event)
      trusted.emit?.(event)
    },
  })
  let disposed = false
  let removal
  const remove = () => {
    removal ??= Promise.resolve().then(() => {
      if (typeof ctx.provide === 'function') return ctx.provide('agentGraphRuntime', runtime)()
      return undefined
    })
    return removal
  }
  if (typeof ctx.provide === 'function') {
    const provided = ctx.provide('agentGraphRuntime', runtime)
    removal = Promise.resolve().then(() => provided?.())
  }
  return Object.freeze({
    runtime,
    async dispose() {
      if (disposed) return
      disposed = true
      for (const run of runtime.listRuns(100)) {
        if (['PENDING', 'RUNNING', 'WAITING_APPROVAL'].includes(run.status)) await runtime.cancel(run.graphRunId)
      }
      await remove()
      runtime.close()
    },
  })
}

export { createGraphRuntime } from './core/runtime.js'
export { createGraphStore } from './core/store.js'
export { createNodeContextPreparer, createMemorySearch } from './core/context.js'
export { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter } from './host.js'
export { featureDevelopmentGraph, codeReviewGraph, createTemplateOperations } from './core/templates.js'
export { createGraphReport } from './core/report.js'
