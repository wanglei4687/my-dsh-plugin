import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { graphError } from './core/validation.js'
import { validateExecutionPlan } from './core/planning.js'
import { boundResultContent, classifyResultContent, RESULT_CONTENT_LIMIT } from './core/results.js'

const TASK = {
  exploration: 'research', planning: 'plan', coding: 'edit', implementation: 'edit',
  review: 'review', verification: 'verify', debugging: 'debug', research: 'research',
}
const ROUTING_ROLE = {
  exploration: 'researcher', planning: 'planner', coding: 'executor', implementation: 'executor',
  review: 'reviewer', verification: 'verifier', debugging: 'executor', research: 'researcher',
}

function structuredOutput(block) {
  if (!block || !['json', 'data', 'structured'].includes(block.type)) return null
  const key = ['data', 'json', 'structured', 'value'].find(key => Object.hasOwn(block, key))
  if (!key) return null
  try {
    const serialized = JSON.stringify(block[key])
    if (serialized === undefined) return null
    const value = JSON.parse(serialized)
    return { block: { type: block.type, data: value }, value, size: Buffer.byteLength(serialized, 'utf8') }
  } catch {
    return null
  }
}

function referenceOutput(block) {
  if (!block || !['file', 'artifact'].includes(block.type)) return null
  const value = block.reference ?? block.ref ?? block.uri ?? block.artifactId ?? block.path
  if (typeof value !== 'string' || !value.trim() || value.length > 2048 || !value.isWellFormed()) return null
  return { block: { type: block.type, reference: value }, size: Buffer.byteLength(value, 'utf8') }
}

function resultType(classification) {
  const text = classification.contentKinds.includes('available-text')
  const structured = classification.contentKinds.includes('valid-structured-output')
  const reference = classification.contentKinds.some(kind => ['valid-file-references', 'valid-artifact-references'].includes(kind))
  if (text && structured || reference && (text || structured)) return 'mixed'
  const kind = classification.contentKinds[0]
  if (kind === 'available-text') return 'text'
  if (kind === 'valid-structured-output') return 'structured'
  if (kind === 'valid-file-references' || kind === 'valid-artifact-references') return 'reference'
  return 'none'
}

function boundedOutput(result, limit) {
  const bounded = boundResultContent(result, { limit })
  const classification = classifyResultContent(bounded)
  return {
    ...bounded,
    availability: classification.meaningful ? 'available' : bounded.truncated ? 'unavailable' : classification.availability,
    resultType: resultType(classification),
    partial: result.partial || bounded.truncated && classification.meaningful,
  }
}

function normalizedOutput(output, stopReason, limit = RESULT_CONTENT_LIMIT) {
  const source = typeof output === 'string' ? [{ type: 'text', text: output }] : Array.isArray(output) ? output : []
  const blocks = []
  const structured = []
  let structuredSize = 0
  let referenceSize = 0
  for (const block of source) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text.isWellFormed()) {
      if (block.text.trim()) blocks.push({ type: 'text', text: block.text })
      continue
    }
    const reference = referenceOutput(block)
    if (reference) {
      blocks.push(reference.block)
      referenceSize += reference.size
      continue
    }
    const item = structuredOutput(block)
    if (!item) continue
    blocks.push(item.block)
    structured.push(item.value)
    structuredSize += item.size
  }
  const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n')
  if (structured.length === 0 && text.trim()) {
    try {
      const value = JSON.parse(text)
      if (value !== null && typeof value === 'object') structured.push(value)
    } catch {}
  }
  const semanticNull = structured.length > 0 && structured.every(value => value === null) && !text &&
    blocks.every(block => ['json', 'data', 'structured'].includes(block.type))
  const availability = semanticNull ? 'missing' :
    structured.length || blocks.length ? 'available' : stopReason === 'completed' ? 'empty' : 'unavailable'
  const result = {
    text,
    blocks,
    structured: structured.length === 0 ? null : structured.length === 1 ? structured[0] : structured,
    availability,
    resultType: 'none',
    source: 'host-activation',
    contentSize: Buffer.byteLength(text, 'utf8') + structuredSize + referenceSize,
    truncated: stopReason === 'max-tokens',
    partial: stopReason !== 'completed' && availability === 'available',
  }
  const classification = classifyResultContent(result)
  result.availability = classification.availability
  result.resultType = resultType(classification)
  return boundedOutput(result, limit)
}

export function createDshExecutionAdapter({ ctx, resolveParent, nativeProvider = 'spawn', authorize } = {}) {
  if (!ctx?.subagents || typeof ctx.subagents.startActivation !== 'function' || typeof resolveParent !== 'function') {
    throw graphError('invalid-host-adapter')
  }
  return Object.freeze({
    capabilities: Object.freeze({
      cancellation: 'supported', statusQuery: 'unsupported', structuredOutput: 'unknown', readOnly: false,
    }),
    async start(request, { signal, attemptId, revalidate }) {
      const { node, routing, prompt } = request
      if (routing.agentRoute?.modelSource === 'dynamic') throw graphError('external-model-binding-unavailable', node.id)
      if (signal?.aborted) throw graphError('execution-cancelled', node.id)
      const parent = await resolveParent({ node, request, signal })
      if (!parent) throw graphError('parent-unavailable', node.id)
      if (signal?.aborted) throw graphError('execution-cancelled', node.id)
      if (authorize && authorize({ phase: 'dispatch', graphRunId: request.graphRunId, nodeRunId: request.nodeRunId,
        attemptId, node, routing, parent }) !== true) throw graphError('unauthorized-node', node.id)
      revalidate?.(parent)
      if (signal?.aborted) throw graphError('execution-cancelled', node.id)
      const provider = routing.agentRoute?.provider ?? nativeProvider
      const label = `${routing.descriptionPrefix ? `${routing.descriptionPrefix} ` : ''}${node.id}`
      const agentOptions = routing.route ? {
        provider: routing.route.provider,
        model: routing.route.model,
        ...(request.node.requirements.effort ?? routing.effort
          ? { reasoningEffort: request.node.requirements.effort ?? routing.effort } : {}),
        ...(request.node.requirements.outputTokens ? { maxTokens: request.node.requirements.outputTokens } : {}),
      } : undefined
      const activation = await ctx.subagents.startActivation({
        provider,
        label,
        prompt: [{ type: 'text', text: prompt }],
        parent,
        signal,
        delivery: 'caller',
        ...(agentOptions ? { agentOptions } : {}),
      })
      let disposal
      const dispose = () => {
        disposal ??= Promise.resolve().then(() => activation.dispose())
        return disposal
      }
      const result = (async () => {
        let value
        try {
          value = await activation.result
        } catch (error) {
          await dispose().catch(() => {})
          throw error
        }
        const common = {
          ...normalizedOutput(value.output, value.stopReason),
          resultRef: null,
          sessionId: String(activation.childId),
          traceId: null,
          spanId: null,
          runtime: provider,
          model: null,
          usage: null,
          cost: null,
        }
        try {
          await dispose()
        } catch (error) {
          return { status: 'UNKNOWN', ...common, failure: { category: 'cleanup-failed', retryable: false }, cause: error?.code }
        }
        if (value.stopReason === 'completed') return { status: 'SUCCEEDED', ...common }
        if (value.stopReason === 'aborted') return { status: 'CANCELLED', ...common, failure: { category: 'aborted', retryable: false } }
        return {
          status: 'FAILED',
          ...common,
          failure: { category: value.stopReason ?? 'execution-failed', retryable: value.stopReason === 'error' },
        }
      })()
      return { executionId: String(activation.childId), result, dispose }
    },
  })
}

const HOST_PLAN_OUTPUT_LIMIT = 64 * 1024

function planningDenied(error) {
  const code = String(error?.code ?? error?.name ?? '')
  return ['UNAUTHORIZED', 'FORBIDDEN', 'PERMISSION_DENIED'].includes(code) ||
    /unauthoriz|forbidden|permission[-_ ]?denied|planning[-_ ]?denied/i.test(code)
}

function planningCancelled(error, signal) {
  const code = String(error?.code ?? error?.name ?? '')
  return signal?.aborted || error?.name === 'AbortError' || /cancel(?:led|ed)|abort/i.test(code)
}

function managedPlanningRequest(options, signal) {
  return {
    objective: options.objective,
    constraints: options.constraints ?? [],
    acceptanceCriteria: options.acceptanceCriteria ?? [],
    inputs: options.inputs ?? {},
    steps: options.steps ?? [],
    ownerKey: options.ownerKey ?? null,
    projectKey: options.projectKey ?? null,
    sessionId: options.sessionId ?? null,
    authorization: options.authorization ?? {},
    policy: options.policy ?? {},
    budget: options.budget ?? {},
    signal,
  }
}

function planningPrompt(request, baseline) {
  const input = { ...request }
  delete input.signal
  input.authorization = { localOnly: request.authorization?.localOnly === true }
  return `Return exactly one JSON object using schema dsh-execution-plan/v1, with no Markdown or commentary.\n` +
    `Preserve the original objective, requiredInformation, verificationMethods, and definition.policy exactly as in the baseline.\n` +
    `Use at most 8 nodes. Every dependency must reference an earlier or later existing node and the complete graph must be an acyclic DAG.\n` +
    `Keep schema, strategy, deliverables, estimatedComplexity, node inputs, and dependencies internally consistent.\n` +
    `Original request: ${JSON.stringify(input)}\nBaseline plan: ${JSON.stringify(baseline)}`
}

function baselineOperations(baseline) {
  return new Set((baseline?.definition?.nodes ?? [])
    .filter(node => node?.type === 'tool' && typeof node.action === 'string')
    .map(node => node.action))
}

function validPlanningProposal(proposal, baseline, operations) {
  if (!proposal || !Array.isArray(proposal.definition?.nodes) || proposal.definition.nodes.length > 8) return null
  try {
    const supported = baselineOperations(baseline)
    const additional = operations instanceof Map ? operations.keys() : operations ?? []
    for (const operation of additional) if (typeof operation === 'string') supported.add(operation)
    const requested = proposal.definition.nodes
      .filter(node => node?.type === 'tool' && typeof node.action === 'string')
      .map(node => node.action)
    if (requested.some(operation => !supported.has(operation))) return null
    for (const baselineNode of baseline?.definition?.nodes ?? []) {
      const requiresOriginalInput = Object.values(baselineNode.inputs ?? {}).some(reference => reference?.from === 'input')
      if (!requiresOriginalInput) continue
      const proposedNode = proposal.definition.nodes.find(node => node?.id === baselineNode.id)
      if (!proposedNode || !Object.values(proposedNode.inputs ?? {}).some(reference => reference?.from === 'input')) return null
    }
    const plan = validateExecutionPlan(proposal, { operations: supported })
    if (plan.objective.text !== baseline.objective?.text ||
        !isDeepStrictEqual(plan.requiredInformation, baseline.requiredInformation) ||
        !isDeepStrictEqual(plan.verificationMethods, baseline.verificationMethods) ||
        !isDeepStrictEqual(plan.definition.policy, baseline.definition.policy)) return null
    return plan
  } catch {
    return null
  }
}

async function planningActivationResult(activation, signal) {
  const settled = Promise.resolve(activation.result).then(value => ({ value }), error => ({ error }))
  if (!signal) return settled
  let abort
  const cancelled = new Promise(resolve => {
    abort = () => resolve({ cancelled: true })
    signal.addEventListener('abort', abort, { once: true })
  })
  if (signal.aborted) abort()
  try {
    return await Promise.race([settled, cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function inheritedPlanningModel(parent) {
  try {
    const selected = parent?.model?.current?.() ?? parent?.options
    if (typeof selected?.provider === 'string' && selected.provider &&
        typeof selected?.model === 'string' && selected.model) {
      return { provider: selected.provider, model: selected.model }
    }
  } catch {}
  return null
}

function planningEvidence(requestedMode = 'MODEL') {
  return {
    requestedMode,
    actualMode: requestedMode === 'DIRECT' ? 'DIRECT' : 'DETERMINISTIC',
    modelAttempted: false,
    modelAccepted: false,
    fallbackReason: null,
    authorizationOutcome: requestedMode === 'DIRECT' ? 'not-required' : 'not-attempted',
    activationProvider: null,
    provider: null,
    model: null,
    stopReason: null,
    usage: null,
    cost: null,
    usageKnown: false,
    costKnown: false,
  }
}

function planningFallback(plan, evidence, fallbackReason) {
  return { plan, planningEvidence: { ...evidence, actualMode: 'DETERMINISTIC', fallbackReason } }
}

function planningTelemetry(value) {
  const usage = value?.usage ?? null
  const cost = value?.cost ?? null
  return { usage, cost, usageKnown: usage !== null, costKnown: cost !== null }
}

async function authorizePlanning(authorize, event, signal) {
  try {
    if (await authorize(event) !== true) throw graphError('unauthorized-planning')
  } catch (error) {
    if (planningCancelled(error, signal)) throw graphError('execution-cancelled')
    if (error?.code === 'unauthorized-planning') throw error
    throw graphError('unauthorized-planning')
  }
  if (signal?.aborted) throw graphError('execution-cancelled')
}

function planningSelection(selection, configuredAgentOptions, nativeProvider, parent) {
  if (selection !== null && (typeof selection !== 'object' || Array.isArray(selection))) return null
  const value = selection ?? {}
  if (value.agentOptions !== undefined && (!value.agentOptions || typeof value.agentOptions !== 'object' || Array.isArray(value.agentOptions))) return null
  const route = value.route ?? (typeof value.model === 'string' ? value : null)
  if (route !== null && (!route || typeof route !== 'object' || Array.isArray(route))) return null
  if (route && (typeof route.model !== 'string' || !route.model ||
      route.provider !== undefined && (typeof route.provider !== 'string' || !route.provider))) return null
  const agentOptions = {
    ...configuredAgentOptions,
    ...(value.agentOptions ?? {}),
    ...(route ? {
      ...(route.provider !== undefined ? { provider: route.provider } : {}),
      model: route.model,
      ...(route.reasoningEffort !== undefined ? { reasoningEffort: route.reasoningEffort } : {}),
      ...(route.maxTokens !== undefined ? { maxTokens: route.maxTokens } : {}),
    } : {}),
  }
  const activationProvider = value.activationProvider ?? value.nativeProvider ??
    (typeof value.provider === 'string' && typeof value.model !== 'string' ? value.provider : nativeProvider)
  if (typeof activationProvider !== 'string' || !activationProvider) return null
  const inherited = inheritedPlanningModel(parent)
  return {
    activationProvider,
    agentOptions,
    provider: agentOptions.provider ?? inherited?.provider ?? null,
    model: agentOptions.model ?? inherited?.model ?? null,
    inherited: {
      locality: value.locality === undefined,
      provider: agentOptions.provider === undefined,
      model: agentOptions.model === undefined,
      spending: value.spendingAuthorization === undefined,
    },
    locality: value.locality ?? null,
    spendingAuthorization: value.spendingAuthorization,
  }
}

export function createHostModelPlanner({
  ctx, resolveParent, deterministicFallback, authorize, nativeProvider = 'spawn',
  resolvePlanningRoute, selectPlanningRoute, agentOptions = {}, operations,
} = {}) {
  if (typeof deterministicFallback !== 'function' || !agentOptions || typeof agentOptions !== 'object' || Array.isArray(agentOptions)) {
    throw graphError('invalid-host-planner')
  }
  const selectRoute = resolvePlanningRoute ?? selectPlanningRoute
  if (selectRoute !== undefined && typeof selectRoute !== 'function') throw graphError('invalid-host-planner')
  const pending = new Set()
  const controllers = new Set()
  let closed = false
  let disposal
  const close = () => {
    if (disposal) return disposal
    closed = true
    for (const controller of controllers) controller.abort()
    disposal = Promise.allSettled([...pending]).then(() => {})
    return disposal
  }
  const run = async (options, signal) => {
    if (signal.aborted) throw graphError('execution-cancelled')
    const baseline = await deterministicFallback(options)
    if (signal.aborted) throw graphError('execution-cancelled')
    if (baseline?.strategy === 'DIRECT') {
      return { plan: baseline, planningEvidence: planningEvidence('DIRECT') }
    }
    if (Array.isArray(options.steps) && options.steps.length > 0) {
      return { plan: baseline, planningEvidence: { ...planningEvidence('EXPLICIT'), actualMode: 'EXPLICIT', fallbackReason: 'explicit-steps' } }
    }
    const evidence = planningEvidence()
    if (typeof authorize !== 'function') return planningFallback(baseline, evidence, 'authorization-unavailable')
    if (typeof ctx?.subagents?.startActivation !== 'function' || typeof resolveParent !== 'function') {
      return planningFallback(baseline, evidence, 'host-unavailable')
    }
    const request = managedPlanningRequest(options, signal)
    let parent
    try {
      parent = await resolveParent({ request, signal })
    } catch (error) {
      if (planningCancelled(error, signal)) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return planningFallback(baseline, evidence, 'parent-unavailable')
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    if (!parent || typeof options.sessionId !== 'string' || !options.sessionId || parent.session?.id !== options.sessionId) {
      return planningFallback(baseline, evidence, 'parent-unavailable')
    }
    let selected
    try {
      const selection = selectRoute ? await selectRoute({
        ...request, request, parent, baseline, nativeProvider, agentOptions, operations, signal,
      }) : {}
      if (selectRoute && (selection === null || selection === undefined)) {
        return planningFallback(baseline, evidence, 'planning-route-unavailable')
      }
      selected = planningSelection(selection, agentOptions, nativeProvider, parent)
    } catch (error) {
      if (planningCancelled(error, signal)) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return planningFallback(baseline, evidence, 'planning-route-unavailable')
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    if (!selected) return planningFallback(baseline, evidence, 'planning-route-invalid')
    Object.assign(evidence, {
      activationProvider: selected.activationProvider,
      provider: selected.provider,
      model: selected.model,
    })
    const prompt = planningPrompt(request, baseline)
    if (Buffer.byteLength(prompt, 'utf8') > HOST_PLAN_OUTPUT_LIMIT) {
      return planningFallback(baseline, evidence, 'oversized-planning-request')
    }
    const authorization = {
      ...request,
      request,
      parent,
      activationProvider: selected.activationProvider,
      provider: selected.provider,
      model: selected.model,
      agentOptions: selected.agentOptions,
      locality: selected.locality ?? request.authorization?.locality ??
        (request.authorization?.localOnly === true ? 'local' : request.authorization?.localOnly === false ? 'any' : 'unknown'),
      spendingAuthorization: selected.spendingAuthorization ?? request.authorization?.spending ?? request.budget,
      inherited: selected.inherited,
    }
    await authorizePlanning(authorize, { ...authorization, phase: 'planning-dispatch' }, signal)
    evidence.authorizationOutcome = 'authorized'
    let activation
    evidence.modelAttempted = true
    try {
      activation = await ctx.subagents.startActivation({
        provider: selected.activationProvider,
        label: 'Task model planning',
        prompt: [{ type: 'text', text: prompt }],
        parent,
        signal,
        delivery: 'caller',
        ...(Object.keys(selected.agentOptions).length ? { agentOptions: selected.agentOptions } : {}),
      })
    } catch (error) {
      if (planningCancelled(error, signal)) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return planningFallback(baseline, evidence, 'planning-dispatch-failed')
    }
    let disposal
    const dispose = () => {
      disposal ??= Promise.resolve().then(() => activation.dispose())
      return disposal
    }
    const outcome = await planningActivationResult(activation, signal)
    if (outcome.cancelled || signal.aborted) {
      await dispose().catch(() => {})
      throw graphError('execution-cancelled')
    }
    if (outcome.error) {
      await dispose().catch(() => {})
      if (planningCancelled(outcome.error, signal)) throw graphError('execution-cancelled')
      if (planningDenied(outcome.error)) throw graphError('unauthorized-planning')
      return planningFallback(baseline, evidence, 'planning-result-failed')
    }
    Object.assign(evidence, planningTelemetry(outcome.value), { stopReason: outcome.value?.stopReason ?? null })
    try {
      await dispose()
    } catch (error) {
      if (planningCancelled(error, signal)) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return planningFallback(baseline, evidence, 'planning-cleanup-failed')
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    if (outcome.value?.stopReason !== 'completed') return planningFallback(baseline, evidence, 'planning-not-completed')
    let proposal
    try {
      const output = normalizedOutput(outcome.value.output, outcome.value.stopReason)
      if (output.contentSize > HOST_PLAN_OUTPUT_LIMIT) return planningFallback(baseline, evidence, 'oversized-plan')
      proposal = validPlanningProposal(output.structured, baseline, operations)
    } catch {
      return planningFallback(baseline, evidence, 'invalid-plan')
    }
    if (!proposal) return planningFallback(baseline, evidence, 'invalid-or-unsupported-plan')
    await authorizePlanning(authorize, { ...authorization, phase: 'planning-disclosure', proposal }, signal)
    if (signal.aborted) throw graphError('execution-cancelled')
    return {
      plan: proposal,
      planningEvidence: { ...evidence, actualMode: 'MODEL', modelAccepted: true, fallbackReason: null },
    }
  }
  const planner = async (options = {}) => {
    if (closed || options.signal?.aborted) throw graphError('execution-cancelled')
    const controller = new AbortController()
    const forwardAbort = () => controller.abort()
    options.signal?.addEventListener('abort', forwardAbort, { once: true })
    controllers.add(controller)
    const operation = Promise.resolve().then(() => run(options, controller.signal))
    pending.add(operation)
    try {
      return await operation
    } finally {
      pending.delete(operation)
      controllers.delete(controller)
      options.signal?.removeEventListener('abort', forwardAbort)
    }
  }
  Object.defineProperties(planner, { close: { value: close }, dispose: { value: close } })
  return planner
}

function selectedLocality(selected) {
  const observed = []
  for (const value of [selected, selected?.route, selected?.agentRoute]) {
    const locality = value?.locality ?? value?.inferenceLocation ?? value?.capabilities?.inferenceLocation
    if (['local', 'remote', 'unknown'].includes(locality)) observed.push(locality)
    else if (value?.local === true) observed.push('local')
    else if (value?.local === false) observed.push('remote')
  }
  return observed.length && observed.every(value => value === 'local') ? 'local' :
    observed.includes('remote') ? 'remote' : 'unknown'
}

export function createHostRouting({ ctx, resolveExecution, fallback, capabilityRecommendation } = {}) {
  if (typeof resolveExecution !== 'function') throw graphError('routing-context-required')
  return async ({ node, requirements = {}, signal, sessionId, taskLocalOnly = false, ...context }) => {
    const localOnly = requirements.localOnly === true || taskLocalOnly === true ||
      context.task?.authorization?.localOnly === true || context.authorization?.localOnly === true
    const effectiveRequirements = localOnly ? { ...requirements, localOnly: true } : requirements
    const tool = ctx.tools?.get?.('select_subagent_model')
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    if (!tool) {
      if (!fallback) return null
      const selected = await fallback({
        ...context, node, requirements: effectiveRequirements, signal, sessionId,
        taskLocalOnly: localOnly, localOnly, locality: localOnly ? 'local' : 'unknown',
      })
      if (signal?.aborted) throw graphError('execution-cancelled', node.id)
      if (!selected?.route && !selected?.agentRoute) return null
      return !localOnly || selectedLocality(selected) === 'local' ? selected : null
    }
    const execution = await resolveExecution({ ...context, node, signal, sessionId })
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    const args = {
      workId: node.id,
      task: requirements.task ?? TASK[node.role] ?? 'unknown',
      summary: node.objective.slice(0, 2000),
      tokens: requirements.tokens ?? 32_768,
      tools: requirements.tools ?? true,
      images: requirements.images ?? false,
      localOnly,
      ...(requirements.role ?? ROUTING_ROLE[node.role] ? { role: requirements.role ?? ROUTING_ROLE[node.role] } : {}),
      ...(requirements.outputTokens ? { outputTokens: requirements.outputTokens } : {}),
      ...(requirements.effort ? { reasoningEffort: requirements.effort } : {}),
      ...(requirements.workspace ? { workspace: requirements.workspace } : {}),
      ...(requirements.agentId ? { strictAgent: requirements.agentId } : {}),
    }
    if (requirements.model) {
      const target = requirements.provider ? { provider: requirements.provider, model: requirements.model } : requirements.model
      if (requirements.modelSource === 'preferred') args.preferredModel = target
      else args.strictModel = target
    }
    if (node.role === 'coding' || node.role === 'implementation') args.editScope = requirements.risk === 'high' ? 'complex' : 'routine'
    let capability = { status: 'skipped', reason: 'recommendation-not-configured' }
    if (capabilityRecommendation) {
      try {
        const recommendation = await capabilityRecommendation({ node, requirements: effectiveRequirements, args, signal })
        capability = recommendation ? {
          status: 'ok',
          reason: null,
          explanation: recommendation.explanation ?? null,
          rejected: recommendation.rejected ?? [],
          coverage: recommendation.coverage ?? null,
          ...(recommendation.catalog ? { catalog: recommendation.catalog } : {}),
        } : { status: 'skipped', reason: 'recommendation-unavailable' }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw graphError('execution-cancelled', node.id)
        capability = {
          status: 'failed',
          reason: typeof error?.code === 'string' && error.code ? error.code.slice(0, 128) : 'recommendation-failed',
        }
      }
    }
    const selected = await tool.execute(args, { ...execution, signal })
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    if (!selected?.route && !selected?.agentRoute) return null
    return {
      adapter: 'host',
      ...selected,
      capability,
    }
  }
}

function traceSpan(kind, value) {
  return `sp_${createHash('sha256').update(`${kind}:${value}`).digest('hex').slice(0, 24)}`
}

export function createWorkflowTraceEmitter({ ctx } = {}) {
  return event => {
    const sessionId = event.sessionId ?? event.data?.sessionId
    if (!sessionId) return { accepted: false, reason: 'session-required' }
    let kind
    let spanKind = 'subagent.run'
    let spanId
    let parentSpanId
    let attributes
    let attempt
    if (event.type === 'graph.started' || event.type === 'graph.completed') {
      spanId = traceSpan('graph', event.graphRunId)
      kind = event.type === 'graph.started' ? 'span.started' : 'span.ended'
    } else if (['node.started', 'node.completed', 'node.failed', 'node.cancelled', 'node.reconciled'].includes(event.type)) {
      if (!event.attemptId) return { accepted: false, reason: 'attempt-required' }
      spanId = traceSpan('attempt', event.attemptId)
      parentSpanId = traceSpan('graph', event.graphRunId)
      kind = event.type === 'node.started' ? 'span.started' : 'span.ended'
      attempt = event.data?.attempt
    } else {
      return { accepted: false, reason: 'not-a-span' }
    }
    if (kind === 'span.started') {
      attributes = { targetPlugin: 'dsh-agent-graph', rootKind: 'workflow' }
    } else {
      const outcome = event.data?.outcome
      attributes = {
        status: outcome === 'SUCCEEDED' ? 'completed' : outcome === 'CANCELLED' ? 'cancelled' :
          outcome === 'FAILED' ? 'failed' : 'incomplete',
        ...(Number.isSafeInteger(event.data?.schedulerDurationMs) ? { durationMs: event.data.schedulerDurationMs } : {}),
        ...(event.data?.failure?.category ? { errorCode: String(event.data.failure.category).slice(0, 128) } : {}),
      }
    }
    const envelope = {
      schemaVersion: 1,
      eventId: randomUUID().replaceAll('-', ''),
      traceId: '',
      spanId,
      ...(parentSpanId ? { parentSpanId } : {}),
      sessionId: String(sessionId),
      taskId: event.graphRunId,
      ...(Number.isSafeInteger(attempt) ? { attempt } : {}),
      source: 'runtime',
      spanKind,
      kind,
      occurredMs: event.occurredMs,
      attributes,
    }
    try {
      return ctx.get('workflowTrace')?.ingest(envelope) ?? { accepted: false, reason: 'unavailable' }
    } catch {
      return { accepted: false, reason: 'unavailable' }
    }
  }
}
