import test from 'node:test'
import assert from 'node:assert/strict'
import { createCapture } from '../capture.js'
import { createTraceCapture } from '../capture-trace.js'

function captureStreamUsage(type) {
  const sessionRows = []
  const traceRows = []
  const capture = createCapture(row => sessionRows.push(row), { invalid: 0 })
  const trace = createTraceCapture(row => traceRows.push(row), {})
  const sessionKey = type.replace('/', '-')
  const session = { id: 'sess-' + sessionKey, header: { id: 'sess-' + sessionKey, version: 4 }, isOwnSeq: () => true }
  const finish = type === 'assistant/message'
    ? { kind: 'stop' }
    : { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'rate limited' } }
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: { turn: 1, step: 1 } },
    { type: 'request/context', data: { turn: 1, step: 1, provider: 'p', model: 'm' } },
    { type, data: {
      turn: 1, step: 1,
      ...type === 'assistant/message' ? { message: { source: { provider: 'p', model: 'm' }, content: [] } } : {},
      stream: [
        { time: 40, chunk: { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } } },
        { time: 50, chunk: { type: 'finish', reason: finish } },
      ],
    } },
  ]
  events.forEach((event, index) => {
    const value = { ...event, seq: index + 1, time: 100 + index }
    capture.event(session, value)
    trace.sessionEvent(session, value)
  })
  return {
    sessionUsage: sessionRows.find(row => row.kind === 'model')?.patch.usage,
    traceUsage: traceRows.find(row => row.kind === 'model.completed')?.attributes.usage,
  }
}

test('Session and Trace retain identical stream-only usage for model settlements', () => {
  for (const type of ['assistant/message', 'assistant/attempt']) {
    const { sessionUsage, traceUsage } = captureStreamUsage(type)
    assert.deepEqual(sessionUsage, {
      inputTokens: 3, outputTokens: 2, totalTokens: 5, totalEstimated: true,
    }, type)
    assert.deepEqual(traceUsage, sessionUsage, type)
  }
})
