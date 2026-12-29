import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { graphError } from './core/validation.js'
import { validateExecutionPlan } from './core/planning.js'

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

function normalizedOutput(output, stopReason) {
  const source = typeof output === 'string' ? [{ type: 'text', text: output }] : Array.isArray(output) ? output : []
  const blocks = []
  const structured = []
  let structuredSize = 0
  let referenceSize = 0
  for (const block of source) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      blocks.push({ type: 'text', text: block.text })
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
  if (structured.length === 0 && text.length > 0) {
    try {
      const value = JSON.parse(text)
      if (value !== null && typeof value === 'object') structured.push(value)
    } catch {}
  }
  const hasText = blocks.some(block => block.type === 'text')
  const hasStructured = structured.length > 0
  const hasReferences = blocks.some(block => block.type === 'file' || block.type === 'artifact')
  const available = hasStructured || hasReferences || text.length > 0
  return {
    text,
    blocks,
    structured: structured.length === 0 ? null : structured.length === 1 ? structured[0] : structured,
    availability: available ? 'available' : stopReason === 'completed' ? 'empty' : 'unavailable',
    resultType: hasReferences && !hasText && !hasStructured ? 'reference' : hasReferences || hasText && hasStructured ? 'mixed' : hasText ? 'text' : hasStructured ? 'structured' : 'none',
    source: 'host-activation',
    contentSize: Buffer.byteLength(text, 'utf8') + structuredSize + referenceSize,
    truncated: stopReason === 'max-tokens',
    partial: stopReason !== 'completed' && available,
  }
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

function planningPrompt(options, baseline) {
  const request = {
    objective: options.objective,
    constraints: options.constraints,
    acceptanceCriteria: options.acceptanceCriteria,
    inputs: options.inputs,
    policy: options.policy,
  }
  return `Return exactly one JSON object using schema dsh-execution-plan/v1, with no Markdown or commentary.\n` +
    `Preserve the original objective, requiredInformation, verificationMethods, and definition.policy exactly as in the baseline.\n` +
    `Use at most 8 nodes. Every dependency must reference an earlier or later existing node and the complete graph must be an acyclic DAG.\n` +
    `Keep schema, strategy, deliverables, estimatedComplexity, node inputs, and dependencies internally consistent.\n` +
    `Original request: ${JSON.stringify(request)}\nBaseline plan: ${JSON.stringify(baseline)}`
}

function validPlanningProposal(proposal, baseline) {
  if (!proposal || !Array.isArray(proposal.definition?.nodes) || proposal.definition.nodes.length > 8) return null
  const operations = new Set(proposal.definition.nodes
    .filter(node => node?.type === 'tool' && typeof node.action === 'string')
    .map(node => node.action))
  try {
    const plan = validateExecutionPlan(proposal, { operations })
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

export function createHostModelPlanner({
  ctx, resolveParent, deterministicFallback, authorize, nativeProvider = 'spawn',
} = {}) {
  if (typeof deterministicFallback !== 'function') throw graphError('invalid-host-planner')
  return async options => {
    const baseline = await deterministicFallback(options)
    const signal = options.signal ?? new AbortController().signal
    if (signal.aborted) throw graphError('execution-cancelled')
    if (baseline?.strategy === 'DIRECT' || typeof ctx?.subagents?.startActivation !== 'function' ||
        typeof resolveParent !== 'function') return baseline
    let parent
    try {
      parent = await resolveParent({ request: { sessionId: options.sessionId }, signal })
    } catch (error) {
      if (signal.aborted) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return baseline
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    if (!parent) return baseline
    const request = { sessionId: options.sessionId }
    const authorization = {
      request, parent, objective: options.objective, constraints: options.constraints,
      acceptanceCriteria: options.acceptanceCriteria, inputs: options.inputs, policy: options.policy,
    }
    if (authorize && await authorize({ ...authorization, phase: 'planning-dispatch' }) !== true) {
      throw graphError('unauthorized-planning')
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    let activation
    try {
      activation = await ctx.subagents.startActivation({
        provider: nativeProvider,
        label: 'Task model planning',
        prompt: [{ type: 'text', text: planningPrompt(options, baseline) }],
        parent,
        signal,
        delivery: 'caller',
      })
    } catch (error) {
      if (signal.aborted) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return baseline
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
      if (planningDenied(outcome.error)) throw graphError('unauthorized-planning')
      return baseline
    }
    try {
      await dispose()
    } catch (error) {
      if (signal.aborted) throw graphError('execution-cancelled')
      if (planningDenied(error)) throw graphError('unauthorized-planning')
      return baseline
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    if (outcome.value?.stopReason !== 'completed') return baseline
    let proposal
    try {
      const output = normalizedOutput(outcome.value.output, outcome.value.stopReason)
      if (output.contentSize > HOST_PLAN_OUTPUT_LIMIT) return baseline
      proposal = validPlanningProposal(output.structured, baseline)
    } catch {
      return baseline
    }
    if (!proposal) return baseline
    if (authorize && await authorize({ ...authorization, phase: 'planning-disclosure', proposal }) !== true) {
      throw graphError('unauthorized-planning')
    }
    if (signal.aborted) throw graphError('execution-cancelled')
    return proposal
  }
}

export function createHostRouting({ ctx, resolveExecution, fallback, capabilityRecommendation } = {}) {
  if (typeof resolveExecution !== 'function') throw graphError('routing-context-required')
  return async ({ node, requirements, signal, sessionId, taskLocalOnly = false, ...context }) => {
    const tool = ctx.tools?.get?.('select_subagent_model')
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    if (!tool) return fallback ? fallback({ node, requirements, signal }) : null
    const execution = await resolveExecution({ ...context, node, signal, sessionId })
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    const args = {
      workId: node.id,
      task: requirements.task ?? TASK[node.role] ?? 'unknown',
      summary: node.objective.slice(0, 2000),
      tokens: requirements.tokens ?? 32_768,
      tools: requirements.tools ?? true,
      images: requirements.images ?? false,
      localOnly: requirements.localOnly === true || taskLocalOnly === true,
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
    let capability = null
    if (capabilityRecommendation) {
      try {
        capability = await capabilityRecommendation({ node, requirements, args, signal })
        if (!requirements.model && !requirements.agentId && capability?.modelRoute) args.strictModel = capability.modelRoute
        if (!requirements.model && !requirements.agentId && capability?.agentRoute?.agentId) args.strictAgent = capability.agentRoute.agentId
      } catch {
        capability = null
      }
    }
    const selected = await tool.execute(args, { ...execution, signal })
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    if (!selected?.route && !selected?.agentRoute) return null
    return {
      adapter: 'host',
      ...selected,
      ...(capability ? { capability: { explanation: capability.explanation ?? null, rejected: capability.rejected ?? [], coverage: capability.coverage ?? null } } : {}),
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
