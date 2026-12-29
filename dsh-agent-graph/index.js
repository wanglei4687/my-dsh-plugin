import { isAbsolute } from 'node:path'
import { createGraphRuntime } from './core/runtime.js'
import { createGraphStore } from './core/store.js'
import { createNodeContextPreparer, createMemorySearch } from './core/context.js'
import { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter, createHostModelPlanner } from './host.js'
import { createExecutionPlan } from './core/planning.js'
import { createCapabilityCatalog, discoverSdkModelCatalog } from './core/capabilities.js'
import { createTaskKernel } from './core/task-kernel.js'
import { registerTaskRoutes } from './task-routes.js'
import { graphError } from './core/validation.js'

export const name = 'agent-graph'
export const inject = []

export function apply(ctx, config = {}) {
  if (config.enabled !== true) return
  if (typeof config.databasePath !== 'string' || !isAbsolute(config.databasePath)) throw graphError('database-path-required')
  const agents = ctx.get?.('agents')
  const parentFor = async ({ request }) => {
    const sessionId = request?.sessionId
    if (!sessionId || !agents?.list) return null
    return agents.list().find(agent => agent?.session?.id === sessionId) ?? null
  }
  const ownerKey = peer => {
    const principal = peer?.principal
    if (principal?.kind !== 'owner') throw graphError('unauthorized-task')
    return String(principal.id ?? principal.key ?? 'local-owner')
  }
  return createAgentGraphHostComposition({
    ctx,
    config: { ...config, ownerRoutes: config.ownerRoutes ?? true },
    trusted: {
      resolveParent: parentFor,
      resolveExecution: async input => {
        const parent = await parentFor({ request: { sessionId: input.sessionId } })
        return parent ? { agent: parent } : null
      },
      authorize: event => {
        if (event.parent && agents?.get && !agents.get(event.parent.id)) return false
        return true
      },
      authorizeTask: () => true,
      resolveOwnerKey: ownerKey,
      resolveProjectKey: peer => config.projectKey ?? peer?.project?.key ?? null,
      operations: config.operations,
      artifactContext: config.artifactContext,
      renderRoleHandoff: config.renderRoleHandoff,
      planner: config.planner,
      verificationContext: config.verificationContext,
      memoryKnowledge: config.memoryKnowledge,
      knowledgeSearch: config.knowledgeSearch,
      settings: config.settings,
    },
  })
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
  const memoryKnowledge = trusted.memoryKnowledge ?? ctx.get?.('memoryKnowledge')
  const contextIntelligence = ctx.get?.('contextIntelligence')
  let tasks
  const knowledgeSearch = trusted.knowledgeSearch ?? (async ({ query, task, node, signal }) => {
    const candidates = []
    const sourceStatuses = []
    const trustedScope = () => ({
      ownerKey: task.ownerKey,
      projectKey: task.projectKey,
      sessionId: task.sessionId ?? null,
      taskId: task.taskId,
      localOnly: node.requirements?.localOnly === true || task.authorization?.localOnly === true,
    })
    const memoryScope = layer => ({
      ...trustedScope(),
      owner: task.ownerKey,
      ownerId: task.ownerKey,
      layer,
      projectKey: ['personal', 'experience'].includes(layer) ? null : task.projectKey,
      taskId: layer === 'task' ? task.taskId : null,
      sessionId: layer === 'working' ? task.sessionId : null,
    })
    if (contextIntelligence?.createRetrieval && contextIntelligence?.createMemorySource && memoryKnowledge?.search) {
      try {
        const layers = ['personal', 'experience']
        if (task.projectKey) layers.push('project')
        if (task.taskId) layers.push('task')
        if (task.sessionId) layers.push('working')
        const sources = layers.map(layer => contextIntelligence.createMemorySource({
          service: memoryKnowledge,
          resolveScope: () => memoryScope(layer),
        }))
        if (contextIntelligence.createTaskSource) sources.push(contextIntelligence.createTaskSource({ service: tasks, resolveScope: trustedScope }))
        if (contextIntelligence.createArtifactSource) sources.push(contextIntelligence.createArtifactSource({ service: tasks, resolveScope: trustedScope }))
        const retrieval = contextIntelligence.createRetrieval({ sources })
        const found = await retrieval.retrieve({ query, semantic: true, limit: 16, signal }, trustedScope())
        const foundSources = found.sources ?? found.sourceStatuses ?? found.diagnostics?.sources ?? []
        if (Array.isArray(foundSources)) sourceStatuses.push(...foundSources)
        for (const [index, hit] of (found.results ?? []).entries()) {
          const reference = JSON.stringify(hit.recoveryReference ?? { source: hit.sourceId, index }).slice(0, 2048)
          candidates.push({
            id: `${hit.sourceId}:${index}`.slice(0, 200),
            sourceType: hit.sourceType,
            content: hit.excerpt,
            sourceRef: reference,
            recoveryRef: reference,
            scope: { ownerKey: task.ownerKey, projectKey: task.projectKey ?? null },
            updatedAt: hit.updatedAt ?? undefined,
          })
        }
        return { candidates, sources: sourceStatuses, coverage: found.coverage ?? null }
      } catch (error) {
        sourceStatuses.push({ source: 'unified-retrieval', status: 'unavailable', reason: error?.code ?? 'retrieval-failed' })
        if (signal?.aborted) throw error
        if (/denied|unauthoriz/i.test(String(error?.code))) return { candidates: [], sources: sourceStatuses }
      }
    }
    if (memoryKnowledge?.search) {
      const layers = ['personal', 'experience']
      if (task.projectKey) layers.push('project')
      if (task.taskId) layers.push('task')
      if (task.sessionId) layers.push('working')
      const searches = layers.map(async layer => {
        try {
          const result = await memoryKnowledge.search({
            ...memoryScope(layer),
            query,
            limit: 3,
            signal,
          })
          sourceStatuses.push({ source: `memory:${layer}`, status: 'ok', count: (result?.records ?? result?.results ?? result ?? []).length })
          for (const record of result?.records ?? result?.results ?? result ?? []) {
            candidates.push({
              id: `memory:${layer}:${record.id}`,
              sourceType: 'memory',
              content: record.content ?? record.text,
              sourceRef: record.id,
              recoveryRef: record.id,
              updatedAt: record.updatedAt,
              scope: { ownerKey: task.ownerKey, projectKey: task.projectKey ?? null },
            })
          }
        } catch (error) {
          sourceStatuses.push({ source: `memory:${layer}`, status: 'unavailable', reason: error?.code ?? 'memory-search-failed' })
          return []
        }
        return []
      })
      await Promise.all(searches)
    }
    const queryTerms = new Set(query.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(term => term.length >= 3))
    for (const prior of store.listTasks({ ownerKey: task.ownerKey, limit: 20 })) {
      if (prior.taskId === task.taskId || prior.projectKey !== task.projectKey || prior.phase !== 'COMPLETED' ||
          !['PASS', 'NOT_APPLICABLE'].includes(prior.verification?.overall ?? 'NOT_APPLICABLE')) continue
      const inspection = runtime.inspect(prior.taskId)
      const output = inspection.nodes.map(node => node.result).find(result => result?.text || result?.structured !== null && result?.structured !== undefined)
      const content = output?.text ?? (output?.structured ? JSON.stringify(output.structured) : null)
      if (!content || ![...queryTerms].some(term => `${prior.objective?.text ?? ''}\n${content}`.toLowerCase().includes(term))) continue
      candidates.push({
        id: `task-result:${prior.taskId}`,
        sourceType: 'recent-result',
        content: content.slice(0, 4000),
        sourceRef: prior.taskId,
        recoveryRef: prior.taskId,
        updatedAt: prior.updatedAt,
        scope: { ownerKey: task.ownerKey, projectKey: task.projectKey ?? null },
      })
      if (candidates.length >= 16) break
    }
    sourceStatuses.push({ source: 'task-history', status: 'ok', count: candidates.filter(candidate => candidate.sourceType === 'recent-result').length })
    return { candidates, sources: sourceStatuses }
  })
  const prepareContext = createNodeContextPreparer({
    renderRoleHandoff: trusted.renderRoleHandoff,
    memorySearch: trusted.memorySearch ?? createMemorySearch({ ctx }),
    knowledgeSearch,
    buildBundle: trusted.buildBundle ?? contextIntelligence?.buildBundle,
    resolveExecution: trusted.resolveExecution,
    contextAllowance: trusted.contextAllowance,
    references: config.references,
    constraints: config.constraints,
    acceptance: config.acceptance,
  })
  const store = createGraphStore({ path: config.databasePath })
  const capabilityCatalog = trusted.capabilityCatalog ?? createCapabilityCatalog({
    tools: [() => ctx.get?.('modelProviderCapabilities')?.list?.() ?? []],
    agents: [() => ctx.get?.('agentProviders')?.list?.() ?? []],
    authorize: () => true,
  })
  const capabilityRecommendation = trusted.capabilityRecommendation ?? (async ({ requirements, args, signal }) => {
    const service = ctx.get?.('routingRecommendations')
    if (typeof service?.recommend !== 'function' || !ctx.llm?.listProviders) return null
    const sdkCatalog = await discoverSdkModelCatalog({
      llm: ctx.llm,
      signal,
      providerLimit: 32,
      modelLimit: 256,
      limit: 256,
    })
    const modelPool = sdkCatalog.models
    const discovered = await capabilityCatalog.discover({ signal, scope: { operation: 'managed-task-routing' } })
    const descriptors = discovered.entries.filter(entry => entry.kind === 'agent')
    const agentPool = [
      { id: 'dsh', runtime: 'native', enabled: true, authorized: true },
      ...descriptors.filter(agent => agent.availability !== 'disabled').map(agent => ({
        ...agent,
        enabled: agent.authorized === true && trusted.routingPolicy?.authorizedAgents?.includes(agent.id) === true,
        authorized: agent.authorized === true && trusted.routingPolicy?.authorizedAgents?.includes(agent.id) === true,
        capabilities: { answer: true, ...agent.execution, ...agent.capabilities },
      })),
    ]
    const recommendation = service.recommend({
      requirements: {
        ...requirements,
        summary: args.summary,
        tokens: args.tokens,
        tools: args.tools,
        images: args.images,
        localOnly: args.localOnly,
        requiredCapabilities: requirements.capabilities,
        ...(args.strictModel ? { strictModel: args.strictModel } : {}),
        ...(args.preferredModel ? { preferredModel: args.preferredModel } : {}),
        ...(args.strictAgent ? { strictAgent: args.strictAgent } : {}),
      },
      modelPool,
      agentPool,
      facts: {
        discovery: { authorization: 'selector-owned', catalogAuthorization: 'unknown' },
        ...(trusted.routingPolicy?.authorizedModels ? { authorizedModels: trusted.routingPolicy.authorizedModels } : {}),
        ...(trusted.routingPolicy?.authorizedAgents ? { authorizedAgents: trusted.routingPolicy.authorizedAgents } : {}),
      },
      policy: trusted.routingPolicy ?? {},
      signal,
    })
    return {
      ...recommendation,
      catalog: {
        status: discovered.status,
        entries: discovered.entries.length,
        agents: descriptors.length,
        tools: discovered.entries.filter(entry => entry.kind === 'tool').length,
        sources: [...sdkCatalog.sources, ...discovered.sources],
        sdk: { status: sdkCatalog.status, providers: sdkCatalog.providers.length, models: sdkCatalog.models.length, truncated: sdkCatalog.truncated },
      },
    }
  })
  const hostRouting = createHostRouting({
    ctx,
    resolveExecution: trusted.resolveExecution ?? trusted.resolveParent,
    fallback: trusted.fallbackRoute,
    capabilityRecommendation,
  })
  const runtime = createGraphRuntime({
    store,
    adapters: { host: adapter, default: adapter },
    operations: trusted.operations ?? new Map(),
    router: hostRouting,
    prepareContext,
    authorize,
    artifactContext: trusted.artifactContext,
    emit: event => {
      trace(event)
      trusted.emit?.(event)
    },
  })
  const taskPlanner = trusted.planner ?? (config.modelPlanning === true ? createHostModelPlanner({
    ctx,
    resolveParent: trusted.resolveParent,
    authorize,
    nativeProvider: config.nativeProvider ?? 'spawn',
    operations: trusted.operations ?? new Map(),
    resolvePlanningRoute: async options => {
      const localOnly = options.authorization?.localOnly === true
      const selected = await hostRouting({
        node: { id: 'task-planning', objective: options.objective, role: 'planning' },
        requirements: { task: 'plan', role: 'planner', capabilities: ['planning'], tools: false, localOnly },
        sessionId: options.sessionId,
        signal: options.signal,
        task: options,
      })
      if (!selected) return null
      return {
        activationProvider: selected.agentRoute?.provider ?? config.nativeProvider ?? 'spawn',
        route: selected.route ?? null,
        agentOptions: selected.agentOptions ?? {},
        locality: selected.locality ?? (localOnly ? 'local' : 'unknown'),
        spendingAuthorization: options.budget,
      }
    },
    deterministicFallback: options => createExecutionPlan({
      objective: options.objective,
      constraints: options.constraints.map(constraint => typeof constraint === 'string' ? constraint : constraint?.description ?? JSON.stringify(constraint)),
      acceptanceCriteria: options.acceptanceCriteria.map(criterion => typeof criterion === 'string' ? criterion : criterion.description),
      inputs: options.inputs,
      steps: options.steps,
      ownerKey: options.ownerKey,
      projectKey: options.projectKey,
      sessionId: options.sessionId,
      authorization: options.authorization,
      budget: options.budget,
      signal: options.signal,
      id: 'managed-task',
      policy: options.policy,
    }),
  }) : undefined)
  tasks = createTaskKernel({
    runtime,
    store,
    authorize: trusted.authorizeTask ?? (() => false),
    planner: taskPlanner,
    verificationContext: trusted.verificationContext,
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
        settings: trusted.settings ?? (() => ({
          settings: {
            nativeProvider: config.nativeProvider ?? 'spawn',
            modelPlanning: config.modelPlanning === true,
            routing: 'host-selector-with-capability-recommendation',
            managedKnowledgeRetrieval: Boolean(memoryKnowledge?.search),
            automaticMemoryWrites: false,
            contextBundles: typeof contextIntelligence?.buildBundle === 'function',
          },
          capabilities: [
            { id: 'managed-tasks', availability: 'available', locality: 'local' },
            { id: 'host-agent-execution', availability: ctx.subagents?.startActivation ? 'available' : 'unavailable', locality: 'host' },
            { id: 'memory-knowledge', availability: memoryKnowledge?.search ? 'available' : 'unavailable', locality: memoryKnowledge?.locality ?? null },
            { id: 'context-intelligence', availability: contextIntelligence?.buildBundle ? 'available' : 'unavailable', locality: 'local' },
            { id: 'task-diagnostics', availability: ctx.get?.('taskDiagnostics') ? 'available' : 'unavailable', locality: 'owner-local' },
          ],
        })),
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
export { createDshExecutionAdapter, createHostRouting, createWorkflowTraceEmitter, createHostModelPlanner } from './host.js'
export { featureDevelopmentGraph, codeReviewGraph, createTemplateOperations } from './core/templates.js'
export { createGraphReport } from './core/report.js'
export { createExecutionPlan, validateExecutionPlan } from './core/planning.js'
export { VERIFICATION_STATUSES, verifyAcceptance, summarizeVerification, repairScope } from './core/verification.js'
export { TASK_STATES, createTaskKernel } from './core/task-kernel.js'
export { CAPABILITY_CATALOG_SCHEMA, createCapabilityCatalog, discoverSdkModelCatalog } from './core/capabilities.js'
export { RESULT_CONTENT_LIMIT, boundResultContent, canonicalResultValue, classifyResultContent } from './core/results.js'
export { registerTaskRoutes } from './task-routes.js'
