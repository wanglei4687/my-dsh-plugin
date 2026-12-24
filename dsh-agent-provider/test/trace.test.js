import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createMetadataTrace,
  recordAgentTraceEvent,
  resolveAgentTraceService,
  TRACE_MAX_EVENTS,
  TRACE_MAX_ID_BYTES,
  truncateUtf8,
} from '../adapters/trace.js'
import { createKimiTrace } from '../adapters/kimi-code/trace.js'

const RUN_ID = '123e4567-e89b-12d3-a456-426614174000'

test('metadata trace emits only the frozen fields and bounds identifiers and events', () => {
  const events = []
  const trace = createMetadataTrace({
    nativeRunId: RUN_ID,
    observe: event => events.push(event),
    now: () => 1000,
    onOverflow: count => events.push({ overflow: count }),
  })

  const longItemId = 'i'.repeat(TRACE_MAX_ID_BYTES + 20)
  assert.equal(trace.emit({ kind: 'command', itemId: longItemId, phase: 'started' }), true)
  assert.equal(trace.emit({
    kind: 'toolCall', itemId: 'item-2', phase: 'completed', status: 'declined',
    text: 'CANARY_TEXT', content: 'CANARY_CONTENT', command: 'CANARY_COMMAND',
    path: 'CANARY_PATH', args: { secret: true },
  }), true)
  // Invalid phases, kinds, statuses and started statuses never cross the boundary.
  assert.equal(trace.emit({ kind: 'command', itemId: 'x', phase: 'started', status: 'completed' }), false)
  assert.equal(trace.emit({ kind: 'unknown', itemId: 'x', phase: 'started' }), false)
  assert.equal(trace.emit({ kind: 'command', itemId: '', phase: 'started' }), false)

  assert.equal(events.length, 2)
  assert.deepEqual(events[0], {
    nativeRunId: RUN_ID, seq: 1, kind: 'command',
    itemId: 'i'.repeat(TRACE_MAX_ID_BYTES), phase: 'started', ts: 1000,
  })
  assert.deepEqual(events[1], {
    nativeRunId: RUN_ID, seq: 2, kind: 'toolCall', itemId: 'item-2',
    phase: 'completed', status: 'declined', ts: 1000,
  })
  assert.equal(JSON.stringify(events).includes('CANARY'), false)
  assert.equal(truncateUtf8('héllo', 3), 'hé')

  // Events beyond the per-run bound are dropped and counted, never emitted.
  for (let i = 0; i < TRACE_MAX_EVENTS - 2 + 5; i++) {
    trace.emit({ kind: 'reasoning', itemId: 'item-' + i, phase: 'started' })
  }
  assert.equal(trace.count, TRACE_MAX_EVENTS)
  assert.equal(trace.dropped, 5)
  assert.equal(events.filter(event => event.overflow === 1).length, 5)
})

test('metadata trace swallows observation failures and missing callbacks', () => {
  const throwing = createMetadataTrace({
    nativeRunId: RUN_ID,
    observe() { throw new Error('observability down') },
    now: () => 1,
  })
  assert.equal(throwing.emit({ kind: 'command', itemId: 'a', phase: 'started' }), true)
  const rejecting = createMetadataTrace({
    nativeRunId: RUN_ID,
    observe: () => Promise.reject(new Error('async observability down')),
    now: () => 1,
  })
  assert.equal(rejecting.emit({ kind: 'command', itemId: 'b', phase: 'started' }), true)
  const silent = createMetadataTrace({ nativeRunId: RUN_ID })
  assert.equal(silent.emit({ kind: 'command', itemId: 'c', phase: 'started' }), true)
  assert.equal(createMetadataTrace({ nativeRunId: '' }).emit({
    kind: 'command', itemId: 'd', phase: 'started',
  }), false)
})

test('service lookup resolves through guarded ctx.get and tolerates absence, throws and unload', () => {
  const events = []
  const service = { record(event) { events.push(event) } }
  let available = true
  const ctx = {
    get(name) {
      assert.equal(name, 'agentTrace')
      if (!available) throw new Error('service lookup failed')
      return service
    },
  }
  assert.equal(resolveAgentTraceService(ctx), service)
  recordAgentTraceEvent(ctx, { nativeRunId: RUN_ID, seq: 1 })
  assert.equal(events.length, 1)
  available = false
  assert.equal(resolveAgentTraceService(ctx), undefined)
  recordAgentTraceEvent(ctx, { nativeRunId: RUN_ID, seq: 2 })
  assert.equal(events.length, 1)
  assert.equal(resolveAgentTraceService({ get() { return undefined } }), undefined)
  assert.equal(resolveAgentTraceService({}), undefined)

  // A throwing or rejecting record still cannot escape the adapter boundary.
  const throwing = { get: () => ({ record() { throw new Error('down') } }) }
  recordAgentTraceEvent(throwing, { nativeRunId: RUN_ID, seq: 1 })
  const rejecting = { get: () => ({ record: () => Promise.reject(new Error('down')) }) }
  recordAgentTraceEvent(rejecting, { nativeRunId: RUN_ID, seq: 1 })
})

test('Kimi trace fold emits reasoning blocks and folds tool_call updates by toolCallId', () => {
  const events = []
  const trace = createMetadataTrace({
    nativeRunId: RUN_ID,
    observe: event => events.push(event),
    now: () => 42,
  })
  const fold = createKimiTrace(trace)

  fold.reasoningChunk()
  fold.reasoningChunk()
  fold.closeReasoning()
  fold.reasoningChunk()
  fold.toolCall({ toolCallId: 'tool-1', kind: 'execute', status: 'in_progress', title: 'CANARY_TITLE', rawInput: 'CANARY_INPUT' })
  fold.toolCallUpdate({ toolCallId: 'tool-1', status: 'completed', content: 'CANARY_CONTENT' })
  fold.toolCallUpdate({ toolCallId: 'tool-1', status: 'failed' })
  fold.toolCallUpdate({ toolCallId: 'tool-2', kind: 'edit', status: 'failed' })
  fold.toolCall({ toolCallId: 'tool-2', kind: 'edit', status: 'pending' })
  fold.toolCall({ toolCallId: 'tool-3', kind: 'read', status: 'pending' })
  fold.toolCallUpdate({ toolCallId: 'tool-3', status: 'cancelled' })
  fold.closeReasoning()

  assert.deepEqual(events.map(event => [event.kind, event.itemId, event.phase, event.status]), [
    ['reasoning', 'reasoning-1', 'started', undefined],
    ['reasoning', 'reasoning-1', 'completed', 'completed'],
    ['reasoning', 'reasoning-2', 'started', undefined],
    ['command', 'tool-1', 'started', undefined],
    ['command', 'tool-1', 'completed', 'completed'],
    ['fileChange', 'tool-2', 'started', undefined],
    ['fileChange', 'tool-2', 'completed', 'failed'],
    ['toolCall', 'tool-3', 'started', undefined],
    ['toolCall', 'tool-3', 'completed', 'failed'],
    ['reasoning', 'reasoning-2', 'completed', 'completed'],
  ])
  assert.equal(JSON.stringify(events).includes('CANARY'), false)
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
})
