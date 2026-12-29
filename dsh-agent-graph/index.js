import { isAbsolute } from 'node:path'
import { createGraphRuntime } from './core/runtime.js'
import { createGraphStore } from './core/store.js'
import { createNodeContextPreparer, createMemorySearch } from './core/context.js'
import { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter } from './host.js'
import { createTaskKernel } from './core/task-kernel.js'
import { registerTaskRoutes } from './task-routes.js'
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
    authorize,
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
  const store = createGraphStore({ path: config.databasePath })
  const runtime = createGraphRuntime({
    store,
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
  const tasks = createTaskKernel({
    runtime,
    store,
    authorize: trusted.authorizeTask ?? (() => false),
  })
  let disposeRoutes
  if (config.ownerRoutes === true) {
    if (typeof trusted.resolveOwnerKey !== 'function' || !ctx.webServer) throw graphError('owner-routes-unavailable')
    try {
      disposeRoutes = registerTaskRoutes(ctx, {
        tasks,
        resolveOwnerKey: trusted.resolveOwnerKey,
        resolveProjectKey: trusted.resolveProjectKey,
        memory: trusted.memoryKnowledge ?? ctx.get?.('memoryKnowledge'),
        diagnostics: ({ task, ownerKey, projectKey }) => {
          const service = ctx.get?.('taskDiagnostics')
          return service ? service.export(task, { ownerKey, projectKey }) : undefined
        },
        settings: trusted.settings,
      })
    } catch (error) {
      runtime.close().catch(() => {})
      throw error
    }
  }
  let registrationDisposer
  if (typeof ctx.provide === 'function') {
    const provided = ctx.provide('agentGraphRuntime', runtime)
    registrationDisposer = typeof provided === 'function' ? provided : undefined
  }
  let removal
  const remove = () => {
    removal ??= Promise.resolve().then(() => registrationDisposer?.())
    return removal
  }
  let disposal
  const dispose = () => {
    disposal ??= (async () => {
      let failure
      let failed = false
      try {
        await disposeRoutes?.()
      } catch (error) {
        failed = true
        failure = error
      }
      try {
        await runtime.close()
      } catch (error) {
        failed = true
        failure = error
      }
      try {
        await remove()
      } catch (error) {
        if (!failed) failure = error
        failed = true
      }
      if (failed) throw failure
    })()
    return disposal
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose, 'agent-graph: join runtime and service disposal')
  return Object.freeze({ runtime, tasks, dispose })
}

export { createGraphRuntime } from './core/runtime.js'
export { createGraphStore } from './core/store.js'
export { createNodeContextPreparer, createMemorySearch } from './core/context.js'
export { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter } from './host.js'
export { featureDevelopmentGraph, codeReviewGraph, createTemplateOperations } from './core/templates.js'
export { createGraphReport } from './core/report.js'
export { createExecutionPlan, validateExecutionPlan } from './core/planning.js'
export { VERIFICATION_STATUSES, verifyAcceptance, summarizeVerification, repairScope } from './core/verification.js'
export { TASK_STATES, createTaskKernel } from './core/task-kernel.js'
export { CAPABILITY_CATALOG_SCHEMA, createCapabilityCatalog } from './core/capabilities.js'
export { registerTaskRoutes } from './task-routes.js'
