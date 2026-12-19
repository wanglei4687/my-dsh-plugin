import test from 'node:test'
import assert from 'node:assert/strict'
import { ownsOpenTurn, plan, pressureBand, recoveryIds, replacementUsage } from '../planner.js'

// The preview planner is the single read-only planning policy after CTX-PLAN-01.
// These tests cover E04 pressure/accounting and E05 candidate-safety at the unit
// level. E06 stale-preview rejection is covered by the runtime snapshot checks in
// context.test.js; the preview itself is recomputed per step and never mutates.

// Character-count meter and a head-truncating pruner mirroring the real tool
// result pruner's "shorten visible content" semantics used by the preview.
const meter = { estimateMessage: m => m.content.reduce((n, b) => n + b.text.length, 0) }
const pruner = { pruneContent: c => [{ type: 'text', text: c[0].text.slice(0, 5) }] }

function makeSession() {
  const events = []
  const nodes = []
  const state = {
    id: 's1',
    surface: { nodes, contentGeneration: 1, replaceGeneration: 1 },
    get seq() { return events.length },
    isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length,
    eventAt: n => events[n],
    deriveEventMessage: e => (e && e.type === 'tool/result' ? e.data.message : null),
  }
  const api = {
    state, events, nodes,
    startTurn(turn) { events.push({ type: 'turn/start', data: { turn } }) },
    endTurn(turn) { events.push({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } }) },
    call(turn, step, callId) {
      const seq = events.length
      events.push({ type: 'tool/call', data: { turn, step, callId } })
      return seq
    },
    result(callSeq, { turn, step, callId, text = 'result', isError = false, error = false, replace = false } = {}) {
      const seq = events.length
      events.push({
        type: 'tool/result',
        data: {
          turn, step,
          message: { toolCallId: callId, isError, content: [{ type: 'text', text }] },
          ...(error ? { error: { code: 'E_FAIL' } } : {}),
        },
        sourceEventSeqs: [callSeq],
        ...(replace ? { surfaceOp: { op: 'replace', startSeq: callSeq, endSeq: callSeq } } : {}),
      })
      nodes.push(seq)
      return seq
    },
    toolTurn(turn, { text = 'result', isError = false, error = false } = {}) {
      this.startTurn(turn)
      const callSeq = this.call(turn, 1, 'call-' + turn)
      const resultSeq = this.result(callSeq, { turn, step: 1, callId: 'call-' + turn, text, isError, error })
      this.endTurn(turn)
      return resultSeq
    },
    // Visible nodes appended after the measured turns push the tool results
    // outside the "last four visible nodes" cutoff.
    filler(n = 4) {
      for (let i = 0; i < n; i++) {
        const seq = events.length
        events.push({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] } } })
        nodes.push(seq)
      }
    },
  }
  return api
}

test('pressureBand classifies exact pressure boundaries', () => {
  assert.equal(pressureBand(0, 100), 'healthy')
  assert.equal(pressureBand(49, 100), 'healthy')
  assert.equal(pressureBand(50, 100), 'normal')
  assert.equal(pressureBand(69, 100), 'normal')
  assert.equal(pressureBand(70, 100), 'elevated')
  assert.equal(pressureBand(79, 100), 'elevated')
  assert.equal(pressureBand(80, 100), 'high')
  assert.equal(pressureBand(89, 100), 'high')
  assert.equal(pressureBand(90, 100), 'critical')
  assert.equal(pressureBand(100, 100), 'critical')
  assert.equal(pressureBand(150, 100), 'critical') // overflow past budget stays critical
})

test('E04 an empty session or a missing pruner yields no preview', () => {
  const f = makeSession()
  assert.equal(plan(f.state, pruner, meter, 1), null)
  assert.equal(plan(f.state, null, meter, 1), null)
  assert.equal(plan(f.state, pruner, meter, -1), null)
})

test('E04 invalid or unavailable estimates are skipped, never fabricated', () => {
  const f = makeSession()
  f.toolTurn(1, { text: 'x'.repeat(20) })
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  // Non-numeric estimates are never fabricated into a savings number.
  assert.deepEqual(plan(f.state, pruner, { estimateMessage: () => undefined }, 4),
    { candidates: [], estimatedSavings: 0, partial: false })
  // A throwing meter propagates; the runtime boundary (`optional`) catches it.
  assert.throws(() => plan(f.state, pruner, { estimateMessage: () => { throw Error('offline') } }, 4))
})

test('E04/E05 preview selects only older, owned, successful text results', () => {
  const f = makeSession()
  const r1 = f.toolTurn(1, { text: 'a'.repeat(20) })
  f.toolTurn(2, { text: 'b'.repeat(20) })
  f.toolTurn(3, { text: 'c'.repeat(20) })
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  // Turns 2 and 3 are the two most recent completed turns; only turn 1 remains.
  assert.deepEqual(p.candidates, [r1])
  assert.equal(p.estimatedSavings, 15)
  assert.equal(p.partial, false)
})

test('E05 the four newest visible nodes are excluded mechanically', () => {
  const f = makeSession()
  f.startTurn(1)
  const results = []
  for (let i = 0; i < 6; i++) {
    const callSeq = f.call(1, i + 1, 'c1-' + i)
    results.push(f.result(callSeq, { turn: 1, step: i + 1, callId: 'c1-' + i, text: 'x'.repeat(20) }))
  }
  f.endTurn(1)
  f.startTurn(2); f.endTurn(2)
  f.startTurn(3); f.endTurn(3)
  f.startTurn(4)
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [results[0], results[1]])
})

test('E05 non-monotonic visible sequence IDs keep visible order', () => {
  const f = makeSession()
  const r1 = f.toolTurn(1, { text: 'a'.repeat(20) })
  const r2 = f.toolTurn(2, { text: 'b'.repeat(20) })
  const r3 = f.toolTurn(3, { text: 'c'.repeat(20) })
  const r4 = f.toolTurn(4, { text: 'd'.repeat(20) })
  const r5 = f.toolTurn(5, { text: 'e'.repeat(20) })
  f.startTurn(6)
  f.filler()
  // A later sequence precedes an earlier one; candidates must follow visible order.
  f.nodes.splice(0, 5, r3, r1, r2, r4, r5)
  const p = plan(f.state, pruner, meter, 6)
  assert.deepEqual(p.candidates, [r3, r1, r2])
})

test('E05 foreign or inherited events mark the preview partial and exclude the turn', () => {
  const f = makeSession()
  const r1 = f.toolTurn(1, { text: 'a'.repeat(20) })
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const own = f.state.isOwnSeq
  f.state.isOwnSeq = n => n !== r1 && own(n)
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [])
  assert.equal(p.partial, true)
})

test('E05 a failed command protects its result and turn', () => {
  const f = makeSession()
  f.toolTurn(1, { text: 'a'.repeat(20), isError: true })
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [])
  assert.equal(p.estimatedSavings, 0)
})

test('E05 redacted content never enters the preview', () => {
  const f = makeSession()
  f.startTurn(1)
  const callSeq = f.call(1, 1, 'c1')
  const r = f.result(callSeq, { turn: 1, step: 1, callId: 'c1', text: 'a'.repeat(20) })
  f.events[r].data.message.content = [{ type: 'redacted' }]
  f.endTurn(1)
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [])
  assert.equal(p.estimatedSavings, 0)
})

test('E05 a replaced result is excluded from preview candidates', () => {
  const f = makeSession()
  f.startTurn(1)
  const callSeq = f.call(1, 1, 'c1')
  f.result(callSeq, { turn: 1, step: 1, callId: 'c1', text: 'a'.repeat(20), replace: true })
  f.endTurn(1)
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [])
})

test('E05 a missing result protects the whole turn', () => {
  const f = makeSession()
  f.startTurn(1)
  const c1 = f.call(1, 1, 'c1')
  f.result(c1, { turn: 1, step: 1, callId: 'c1', text: 'a'.repeat(20) })
  f.call(1, 2, 'c2') // never gets a result
  f.endTurn(1)
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [])
})

test('E05 an incomplete parallel sibling protects the whole turn', () => {
  const f = makeSession()
  f.startTurn(1)
  const c1 = f.call(1, 1, 'p1')
  const c2 = f.call(1, 1, 'p2')
  f.result(c1, { turn: 1, step: 1, callId: 'p1', text: 'a'.repeat(20) })
  f.result(c2, { turn: 1, step: 1, callId: 'p2', text: 'b'.repeat(20) })
  f.call(1, 1, 'p3') // never gets a result
  f.endTurn(1)
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.deepEqual(p.candidates, [])
})

test('E04 the 32-candidate cap sets partial without over-selecting', () => {
  const f = makeSession()
  f.startTurn(1)
  for (let i = 0; i < 40; i++) {
    const callSeq = f.call(1, i + 1, 'c1-' + i)
    f.result(callSeq, { turn: 1, step: i + 1, callId: 'c1-' + i, text: 'x'.repeat(20) })
  }
  f.endTurn(1)
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.equal(p.candidates.length, 32)
  assert.equal(p.partial, true)
  assert.equal(p.estimatedSavings, 32 * 15)
})

test('E04 the 500000-character cap sets partial', () => {
  const f = makeSession()
  f.startTurn(1)
  for (let i = 0; i < 4; i++) {
    const callSeq = f.call(1, i + 1, 'c1-' + i)
    f.result(callSeq, { turn: 1, step: i + 1, callId: 'c1-' + i, text: 'x'.repeat(150000) })
  }
  f.endTurn(1)
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const p = plan(f.state, pruner, meter, 4)
  assert.equal(p.candidates.length, 3)
  assert.equal(p.partial, true)
})

test('recoveryIds and replacementUsage reconstruct replaced pairs and metering', () => {
  const f = makeSession()
  const callId = 'call-1'
  f.events.push({ type: 'tool/result', data: { message: { toolCallId: callId, content: [{ type: 'text', text: 'original' }] } } })
  f.events.push({ type: 'compaction/prune', data: { shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } })
  f.events.push({ type: 'tool/result', data: { message: { toolCallId: callId, content: [{ type: 'text', text: 'short' }] } }, sourceEventSeqs: [0], surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 } })
  f.nodes.push(2)
  assert.deepEqual([...recoveryIds(f.state)], [0])
  const usage = replacementUsage(f.state, meter.estimateMessage)
  assert.equal(usage.pairs, 1)
  assert.equal(usage.partial, false)
  assert.equal(usage.reductionTokens, 3)
})

test('ownsOpenTurn requires the matching open turn', () => {
  const f = makeSession()
  f.startTurn(1)
  f.call(1, 1, 'c1')
  f.endTurn(1)
  f.startTurn(2)
  assert.equal(ownsOpenTurn(f.state, 2), true)
  assert.equal(ownsOpenTurn(f.state, 1), false)
  assert.equal(ownsOpenTurn(f.state, 3), false)
  assert.equal(ownsOpenTurn(f.state, -1), false)
})

test('the read-only planner never mutates the session', () => {
  const f = makeSession()
  f.toolTurn(1, { text: 'a'.repeat(20) })
  f.toolTurn(2)
  f.toolTurn(3)
  f.startTurn(4)
  f.filler()
  const before = JSON.stringify({ events: f.events, nodes: f.nodes })
  const seqBefore = f.state.seq
  plan(f.state, pruner, meter, 4)
  recoveryIds(f.state)
  replacementUsage(f.state, meter.estimateMessage)
  ownsOpenTurn(f.state, 4)
  assert.equal(f.state.seq, seqBefore)
  assert.equal(JSON.stringify({ events: f.events, nodes: f.nodes }), before)
})
