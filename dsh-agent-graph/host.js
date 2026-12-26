import { createHash, randomUUID } from 'node:crypto'
import { graphError } from './core/validation.js'

const TASK = {
  exploration: 'research', planning: 'plan', coding: 'edit', implementation: 'edit',
  review: 'review', verification: 'verify', debugging: 'debug', research: 'research',
}
const ROUTING_ROLE = {
  exploration: 'researcher', planning: 'planner', coding: 'executor', implementation: 'executor',
  review: 'reviewer', verification: 'verifier', debugging: 'executor', research: 'researcher',
}

function textOutput(blocks) {
  return (blocks ?? []).filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('\n')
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
        try {
          await dispose()
        } catch (error) {
          return { status: 'UNKNOWN', failure: { category: 'cleanup-failed', retryable: false }, cause: error?.code }
        }
        const common = {
          text: textOutput(value.output),
          resultRef: null,
          sessionId: String(activation.childId),
          traceId: null,
          spanId: null,
          runtime: provider,
          model: null,
          usage: null,
          cost: null,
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

export function createHostRouting({ ctx, resolveExecution, fallback } = {}) {
  if (typeof resolveExecution !== 'function') throw graphError('routing-context-required')
  return async ({ node, requirements, signal }) => {
    const tool = ctx.tools?.get?.('select_subagent_model')
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    if (!tool) return fallback ? fallback({ node, requirements, signal }) : null
    const execution = await resolveExecution({ node, signal })
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    const args = {
      workId: node.id,
      task: requirements.task ?? TASK[node.role] ?? 'unknown',
      summary: node.objective.slice(0, 2000),
      tokens: requirements.tokens ?? 32_768,
      tools: requirements.tools ?? true,
      images: requirements.images ?? false,
      localOnly: requirements.localOnly ?? false,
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
    const selected = await tool.execute(args, { ...execution, signal })
    if (signal?.aborted) throw graphError('execution-cancelled', node.id)
    if (!selected?.route && !selected?.agentRoute) return null
    return { adapter: 'host', ...selected }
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
