import { randomUUID } from 'node:crypto'
import { createGraphRuntime } from '../core/runtime.js'
import { createGraphStore } from '../core/store.js'

export const graph = (nodes, policy = {}) => ({
  schema: 'dsh-agent-graph/v1',
  id: 'test-graph',
  version: 1,
  policy,
  nodes,
})

export const agent = (id, extra = {}) => ({
  id,
  type: 'agent',
  objective: `objective-${id}`,
  access: 'read_only',
  ...extra,
})

export const tool = (id, action = 'project.test', extra = {}) => ({
  id,
  type: 'tool',
  action,
  access: 'read_only',
  ...extra,
})

export function adapter(handler = async request => ({ status: 'SUCCEEDED', text: request.node.objective }), options = {}) {
  let sequence = 0
  return {
    capabilities: { cancellation: 'supported', statusQuery: 'unsupported', structuredOutput: 'unknown', readOnly: options.readOnly ?? true },
    start(request, { signal }) {
      const executionId = `execution-${++sequence}`
      const result = Promise.resolve().then(() => handler(request, signal, executionId))
      return {
        executionId,
        result,
        async dispose() { options.disposed?.(executionId) },
      }
    },
  }
}

export function fixture(options = {}) {
  const store = options.store ?? createGraphStore()
  const events = []
  const runtime = createGraphRuntime({
    store,
    adapters: { default: options.adapter ?? adapter() },
    operations: options.operations ?? new Map(),
    router: options.router,
    prepareContext: options.prepareContext,
    authorize: options.authorize ?? (() => true),
    emit: event => { events.push(event); options.emit?.(event) },
    artifactContext: options.artifactContext,
    createId: options.createId ?? (() => randomUUID()),
    clock: options.clock,
  })
  return { runtime, store, events }
}
