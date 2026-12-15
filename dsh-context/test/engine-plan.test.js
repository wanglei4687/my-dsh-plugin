import test from 'node:test'
import assert from 'node:assert/strict'
import { captureSnapshot } from '../engine/snapshot.js'
import {
  FRAME_VERSION,
  MIN_SPAN_SAVINGS,
  PLAN_TTL_MS,
  claimPlan,
  plan,
  pressureBand,
  pressureState,
  validatePlan,
} from '../engine/plan.js'

const OWNER = Object.freeze({ kind: 'owner', id: 'owner-1' })
const APPROVAL = Object.freeze({ id: 'approval-1' })
const POLICY = 'policy-1'
const BASE_ROUTE = Object.freeze({ provider: 'p', model: 'm', maxTokens: 4000 })
const BASE_INFO = Object.freeze({ context: { contextWindow: 12000 }, defaultMaxTokens: 1000 })

function createSession({ id = 's1', route = { ...BASE_ROUTE } } = {}) {
  const events = []
  const nodes = []
  const meterState = {
    tokens: 6000,
    measureCalls: 0,
    estimateCalls: 0,
    failMeasure: false,
    failEstimate: false,
  }
  const meter = {
    measure() {
      meterState.measureCalls++
      if (meterState.failMeasure) throw Error('meter unavailable')
      return { totalTokens: meterState.tokens, baseline: { kind: 'estimated' } }
    },
    estimateMessage(message) {
      meterState.estimateCalls++
      if (meterState.failEstimate) throw Error('estimate unavailable')
      if (!message || !Array.isArray(message.content)) return 0
      let tokens = 0
      for (const block of message.content) {
        if (block?.type === 'text' && typeof block.text === 'string') tokens += block.text.length
      }
      return tokens
    },
  }
  const device = {
    id,
    header: { id, version: 1, cwd: '/project' },
    route,
    events,
    nodes,
    meter,
    meterState,
    push(type, data, extra = {}) {
      events.push({ type, data, ...extra })
      return events.length - 1
    },
    appendVisible(type, data, extra = {}) {
      const seq = this.push(type, data, { surfaceOp: 'append', ...extra })
      nodes.push(seq)
      return seq
    },
    startTurn(turn) {
      this.push('turn/start', { turn })
    },
    userMessage(turn, text = `request ${turn}`) {
      return this.appendVisible('user/message', {
        role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
      })
    },
    toolStep(turn, {
      step = 1,
      calls = 1,
      texts = [],
      failed = [],
      skipResults = [],
      assistantText = null,
      assistantBlocks = null,
    } = {}) {
      this.push('step/start', { turn, step })
      const content = []
      const callIds = []
      for (let i = 0; i < calls; i++) {
        const callId = `t${turn}-s${step}-c${i}`
        callIds.push(callId)
        content.push({ type: 'tool-call', id: callId, name: 'read', arguments: '{}' })
      }
      if (assistantText !== null) content.push({ type: 'text', text: assistantText })
      if (assistantBlocks) content.push(...assistantBlocks)
      const assistantSeq = this.appendVisible('assistant/message', {
        turn,
        step,
        message: {
          role: 'assistant',
          source: { kind: 'model', provider: 'p', model: 'm' },
          content,
        },
        stream: [],
      })
      const callSeqs = []
      const resultSeqs = []
      for (let i = 0; i < calls; i++) {
        const callSeq = this.push('tool/call', {
          turn, step, callId: callIds[i], name: 'read', arguments: '{}',
        })
        callSeqs.push(callSeq)
        if (skipResults.includes(i)) continue
        const text = texts[i] ?? `result ${turn}-${step}-${i}`
        resultSeqs.push(this.appendVisible('tool/result', {
          turn,
          step,
          message: {
            role: 'tool',
            toolCallId: callIds[i],
            source: { kind: 'tool', callId: callIds[i] },
            isError: failed.includes(i),
            content: [{ type: 'text', text }],
          },
        }, { sourceEventSeqs: [callSeq] }))
      }
      this.push('step/end', { turn, step })
      return { assistantSeq, resultSeqs, callSeqs, callIds }
    },
    endTurn(turn) {
      this.push('turn/end', { turn, reason: { kind: 'completed' } })
    },
    openTurn(turn, { user = true } = {}) {
      this.push('turn/start', { turn })
      return user ? this.userMessage(turn) : null
    },
  }
  device.session = {
    id,
    header: device.header,
    requestHeader: () => ({ config: device.route }),
    surface: { nodes, contentGeneration: 1, replaceGeneration: 1 },
    get seq() { return events.length },
    isOwnSeq: n => Number.isSafeInteger(n) && n >= 0 && n < events.length,
    eventAt: n => events[n],
    deriveEventMessage: event => {
      if (!event) return undefined
      if (event.type === 'user/message') return event.data
      if (event.type === 'tool/result' || event.type === 'assistant/message' ||
          event.type === 'system/message' || event.type === 'developer/message')
        return event.data?.message
      return null
    },
    append() {
      throw Error('planning must never append')
    },
  }
  return device
}

function historyFixture({ turn1Text = 'A'.repeat(10000) } = {}) {
  const f = createSession()
  f.startTurn(1)
  f.userMessage(1)
  const first = f.toolStep(1, { step: 1, calls: 1, texts: [turn1Text] })
  f.endTurn(1)
  f.startTurn(2)
  f.userMessage(2)
  f.toolStep(2, { step: 1, texts: ['result 2'] })
  f.endTurn(2)
  f.startTurn(3)
  f.userMessage(3)
  f.toolStep(3, { step: 1, texts: ['result 3'] })
  f.endTurn(3)
  f.openTurn(4)
  f.refs = { first }
  return f
}

function planOptions(f, overrides = {}) {
  return {
    meter: f.meter,
    selection: { provider: f.route.provider, model: f.route.model },
    modelInfo: { context: { ...BASE_INFO.context }, defaultMaxTokens: BASE_INFO.defaultMaxTokens },
    reserveTokens: 2000,
    currentUser: OWNER,
    principal: OWNER,
    approval: APPROVAL,
    policyRevision: POLICY,
    turn: 4,
    step: 1,
    pending: [],
    ...overrides,
  }
}

function currentFor(f, overrides = {}) {
  return {
    session: f.session,
    currentUser: OWNER,
    principal: OWNER,
    approval: APPROVAL,
    policyRevision: POLICY,
    turn: 4,
    step: 1,
    ...overrides,
  }
}

function snapshotOf(f, options = {}) {
  const captured = captureSnapshot(f.session, {
    turn: 4,
    step: 1,
    currentUser: OWNER,
    principal: OWNER,
    approval: APPROVAL,
    policyRevision: POLICY,
    ...options,
  })
  assert.equal(captured.ok, true, captured.reason)
  return captured.snapshot
}

const logOf = f => JSON.stringify(f.events)

function validPlan(f, overrides = {}) {
  const result = plan(f.session, planOptions(f, overrides))
  assert.equal(result.reason, null, result.reason)
  assert.ok(result.handle)
  return result
}

function assertNoSplit(snapshot, result) {
  for (const span of result.spans) {
    assert.equal(span.protected, false)
    const spanSeqs = new Set(span.seqs)
    for (const seq of spanSeqs) assert.ok(snapshot.nodes.includes(seq))
    for (const group of snapshot.groups) {
      const touched = group.seqs.filter(seq => spanSeqs.has(seq))
      if (touched.length === 0) continue
      assert.ok(group.eligible, `protected group (${group.reasons.join(',')}) must not be touched`)
      assert.equal(touched.length, group.seqs.length, 'a span must not split a group')
    }
    const first = snapshot.nodes.indexOf(span.seqs[0])
    assert.ok(first >= 0)
    assert.deepEqual(span.seqs, snapshot.nodes.slice(first, first + span.seqs.length))
    assert.equal(span.start, span.seqs[0])
    assert.equal(span.end, span.seqs[span.seqs.length - 1])
  }
}

function meterWithFrameCost(base, frameCost) {
  return {
    measure: () => base.measure(),
    estimateMessage: message => {
      const text = message?.content?.[0]?.text
      if (typeof text === 'string' && text.startsWith(`[${FRAME_VERSION}]`)) return frameCost
      return base.estimateMessage(message)
    },
  }
}

test('E04 exact pressure trigger, reserve, band and overflow follow host conventions', () => {
  const f = historyFixture()
  const base = planOptions(f)
  f.meterState.tokens = 6000
  let state = pressureState(f.session, base)
  assert.equal(state.ok, true)
  assert.equal(state.triggered, true)
  assert.equal(state.reason, null)
  assert.equal(state.window, 12000)
  assert.equal(state.reserve, 4000)
  assert.equal(state.budget, 8000)
  assert.equal(state.band, 'elevated')
  assert.equal(pressureBand(6000, 8000), 'elevated')
  let result = plan(f.session, base)
  assert.equal(result.reason, null)
  assert.ok(result.handle)
  assert.equal(result.spans.length, 1)
  assert.equal(result.spans[0].savings, result.estimatedSavings)
  assert.ok(result.estimatedSavings >= MIN_SPAN_SAVINGS)
  assertNoSplit(snapshotOf(f), result)

  f.meterState.tokens = 5999
  state = pressureState(f.session, base)
  assert.equal(state.triggered, false)
  assert.equal(state.reason, 'below-threshold')
  result = plan(f.session, base)
  assert.equal(result.handle, null)
  assert.equal(result.reason, 'below-threshold')
  assert.deepEqual(result.spans, [])
  assert.equal(result.estimatedSavings, 0)

  f.meterState.tokens = 7200
  state = pressureState(f.session, base)
  assert.equal(state.triggered, true)
  assert.equal(state.band, 'critical')
  result = plan(f.session, base)
  assert.equal(result.reason, null)

  f.meterState.tokens = 3000
  state = pressureState(f.session, { ...base, trigger: 'context-overflow' })
  assert.equal(state.triggered, true)
  assert.equal(state.reason, null)
  result = plan(f.session, { ...base, trigger: 'context-overflow' })
  assert.equal(result.reason, null)
  assert.equal(plan(f.session, base).reason, 'below-threshold')

  delete f.route.maxTokens
  f.meterState.tokens = 6000
  state = pressureState(f.session, {
    ...base,
    reserveTokens: 1000,
    modelInfo: { context: { contextWindow: 12000 }, defaultMaxTokens: 1500 },
  })
  assert.equal(state.reserve, 1500)
  assert.equal(state.budget, 10500)
  state = pressureState(f.session, {
    ...base,
    reserveTokens: 2000,
    modelInfo: { context: { contextWindow: 12000 }, defaultMaxTokens: 1500 },
  })
  assert.equal(state.reserve, 2000)
  assert.equal(state.budget, 10000)
})

test('E04 minimum 512-token and 15% framed savings gates hold', () => {
  const f = historyFixture({ turn1Text: 'x'.repeat(1000) })
  f.meterState.tokens = 6000
  const base = planOptions(f)
  let result = plan(f.session, { ...base, meter: meterWithFrameCost(f.meter, 600) })
  assert.equal(result.reason, 'no-gain')
  assert.equal(result.handle, null)
  assert.deepEqual(result.spans, [])
  assert.equal(result.estimatedSavings, 0)
  result = plan(f.session, { ...base, meter: meterWithFrameCost(f.meter, 300) })
  assert.equal(result.reason, null)
  assert.equal(result.estimatedSavings, 700)

  const g = historyFixture({ turn1Text: 'x'.repeat(7000) })
  g.meterState.tokens = 6000
  const gBase = planOptions(g)
  result = plan(g.session, { ...gBase, meter: meterWithFrameCost(g.meter, 6400) })
  assert.equal(result.reason, 'no-gain')
  assert.equal(result.handle, null)
  assert.equal(result.estimatedSavings, 0)
  result = plan(g.session, { ...gBase, meter: meterWithFrameCost(g.meter, 1000) })
  assert.equal(result.reason, null)
  assert.equal(result.estimatedSavings, 6000)
})

test('E04 empty, missing meter, failures, exhausted reserve and unknown route yield no estimate', () => {
  const f = historyFixture()
  const base = planOptions(f)
  const empty = createSession()
  let result = plan(empty.session, planOptions(empty))
  assert.equal(result.handle, null)
  assert.equal(result.reason, 'empty-surface')
  assert.deepEqual(result.spans, [])
  assert.equal(result.estimatedSavings, 0)
  assert.equal(result.expiresAt, null)

  for (const meter of [undefined, { measure: () => ({ totalTokens: 6000 }) }, { estimateMessage: () => 1 }]) {
    result = plan(f.session, { ...base, meter })
    assert.equal(result.reason, 'missing-meter')
    assert.equal(result.handle, null)
    assert.deepEqual(result.spans, [])
    assert.equal(result.estimatedSavings, 0)
  }
  f.meterState.failMeasure = true
  result = plan(f.session, base)
  assert.equal(result.reason, 'meter-unavailable')
  assert.equal(result.handle, null)
  assert.equal(result.estimatedSavings, 0)
  f.meterState.failMeasure = false
  result = plan(f.session, {
    ...base,
    meter: { measure: () => ({ totalTokens: undefined }), estimateMessage: () => 1 },
  })
  assert.equal(result.reason, 'meter-unavailable')

  result = plan(f.session, { ...base, reserveTokens: 12000 })
  assert.equal(result.reason, 'exhausted-reserve')
  assert.equal(result.handle, null)
  assert.deepEqual(result.spans, [])
  assert.equal(result.estimatedSavings, 0)
  result = plan(f.session, {
    ...base,
    reserveTokens: 0,
    modelInfo: { context: { contextWindow: 4000 }, defaultMaxTokens: 1000 },
  })
  assert.equal(result.reason, 'exhausted-reserve')

  result = plan(f.session, { ...base, selection: undefined })
  assert.equal(result.reason, 'unknown-route')
  result = plan(f.session, { ...base, modelInfo: undefined })
  assert.equal(result.reason, 'unknown-model')

  f.meterState.tokens = 6000
  result = plan(f.session, base)
  assert.equal(result.reason, null)
  assert.ok(result.estimatedSavings > 0)
  assert.ok(Number.isFinite(result.estimatedSavings))
})

test('E04 a model switch is priced against the selected target and preserves queued input', () => {
  const f = historyFixture()
  const base = planOptions(f)
  const pending = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'queued' }] }]
  let pendingEstimates = 0
  const counterMeter = {
    measure: session => f.meter.measure(session),
    estimateMessage: message => {
      if (message === pending[0]) pendingEstimates++
      return f.meter.estimateMessage(message)
    },
  }
  const beforeLog = logOf(f)
  const beforePending = JSON.stringify(pending)
  let result = plan(f.session, {
    ...base,
    meter: counterMeter,
    pending,
    selection: { provider: 'p', model: 'm2' },
    modelInfo: { context: { contextWindow: 20000 }, defaultMaxTokens: 1000 },
  })
  assert.equal(result.reason, 'mismatched-header')
  assert.equal(result.handle, null)
  assert.deepEqual(result.spans, [])
  assert.equal(result.estimatedSavings, 0)
  assert.equal(pendingEstimates, 0)
  assert.equal(JSON.stringify(pending), beforePending)
  assert.equal(logOf(f), beforeLog)

  f.route.model = 'm2'
  f.route.maxTokens = 2000
  const switchedMeter = {
    measure: () => ({ totalTokens: 13000, baseline: { kind: 'estimated' } }),
    estimateMessage: message => {
      if (message === pending[0]) {
        pendingEstimates++
        return 500
      }
      return f.meter.estimateMessage(message)
    },
  }
  const switched = {
    ...base,
    meter: switchedMeter,
    pending,
    selection: { provider: 'p', model: 'm2' },
    modelInfo: { context: { contextWindow: 20000 }, defaultMaxTokens: 1000 },
    reserveTokens: 1000,
  }
  const state = pressureState(f.session, switched)
  assert.equal(state.ok, true)
  assert.equal(state.window, 20000)
  assert.equal(state.reserve, 2000)
  assert.equal(state.budget, 18000)
  assert.equal(state.tokens, 13500)
  assert.equal(state.pendingTokens, 500)
  assert.equal(state.triggered, true)
  assert.equal(state.band, 'elevated')
  assert.equal(pendingEstimates, 1)
  assert.equal(JSON.stringify(pending), beforePending)
  result = plan(f.session, switched)
  assert.equal(result.reason, null)
  assert.ok(result.handle)
  assert.equal(logOf(f), beforeLog)
  assert.equal(JSON.stringify(pending), beforePending)
})

test('E05 parallel tool groups are atomic and failed, media, redacted or unpaired results protect the group', () => {
  const f = createSession()
  f.startTurn(1)
  f.userMessage(1)
  const parallel = f.toolStep(1, { step: 1, calls: 2, texts: ['A'.repeat(6000), 'B'.repeat(6000)] })
  f.endTurn(1)
  f.startTurn(2)
  f.userMessage(2)
  f.toolStep(2, { step: 1, texts: ['result 2'] })
  f.endTurn(2)
  f.startTurn(3)
  f.userMessage(3)
  f.toolStep(3, { step: 1, texts: ['result 3'] })
  f.endTurn(3)
  f.openTurn(4)

  const before = logOf(f)
  let result = plan(f.session, planOptions(f))
  assert.equal(result.reason, null)
  let snapshot = snapshotOf(f)
  let group = snapshot.groups.find(item => item.seqs.includes(parallel.assistantSeq))
  assert.equal(group.eligible, true)
  assert.deepEqual(group.resultSeqs, parallel.resultSeqs)
  assert.deepEqual(result.spans[0].seqs, [parallel.assistantSeq, ...parallel.resultSeqs])
  assertNoSplit(snapshot, result)
  assert.equal(logOf(f), before)

  const firstResult = f.events[parallel.resultSeqs[0]]
  const originalContent = firstResult.data.message.content
  const mutations = [
    {
      name: 'failed command',
      apply: () => {
        firstResult.data.message.isError = true
        firstResult.data.error = { name: 'Error', code: 'E_FAIL', reason: 'failed' }
      },
      undo: () => {
        firstResult.data.message.isError = false
        delete firstResult.data.error
      },
    },
    {
      name: 'mixed media',
      apply: () => {
        firstResult.data.message.content = [...originalContent, { type: 'image', attachment: { id: 'img' } }]
      },
      undo: () => {
        firstResult.data.message.content = originalContent
      },
    },
    {
      name: 'non-text',
      apply: () => {
        firstResult.data.message.content = [{ type: 'text', text: 42 }]
      },
      undo: () => {
        firstResult.data.message.content = originalContent
      },
    },
    {
      name: 'redacted',
      apply: () => {
        firstResult.redacted = true
      },
      undo: () => {
        delete firstResult.redacted
      },
    },
    {
      name: 'unpaired evidence',
      apply: () => {
        firstResult.sourceEventSeqs = []
      },
      undo: () => {
        firstResult.sourceEventSeqs = [parallel.callSeqs[0]]
      },
    },
  ]
  for (const mutation of mutations) {
    mutation.apply()
    result = plan(f.session, planOptions(f))
    assert.equal(result.handle, null, mutation.name)
    assert.deepEqual(result.spans, [], mutation.name)
    assert.equal(result.estimatedSavings, 0, mutation.name)
    snapshot = snapshotOf(f)
    group = snapshot.groups.find(item => item.seqs.includes(parallel.assistantSeq))
    assert.equal(group.eligible, false, mutation.name)
    assert.equal(group.protected, true, mutation.name)
    for (const seq of [parallel.assistantSeq, ...parallel.resultSeqs]) {
      assert.ok(snapshot.protectedSeqs.includes(seq), mutation.name)
      assert.ok(group.seqs.includes(seq), mutation.name)
    }
    assert.equal(snapshot.eligibleCount, 0, mutation.name)
    mutation.undo()
  }
  result = plan(f.session, planOptions(f))
  assert.equal(result.reason, null)
})

test('E05 a missing result excludes the whole affected group while older closed groups stay selectable', () => {
  const f = createSession()
  f.startTurn(1)
  f.userMessage(1)
  const older = f.toolStep(1, { step: 1, calls: 1, texts: ['O'.repeat(10000)] })
  f.endTurn(1)
  f.startTurn(2)
  f.userMessage(2)
  const incomplete = f.toolStep(2, {
    step: 1,
    calls: 2,
    texts: ['only one result', 'never appended'],
    skipResults: [1],
  })
  f.endTurn(2)
  f.startTurn(3)
  f.userMessage(3)
  f.toolStep(3, { step: 1, texts: ['result 3'] })
  f.endTurn(3)
  f.startTurn(4)
  f.userMessage(4)
  f.toolStep(4, { step: 1, texts: ['result 4'] })
  f.endTurn(4)
  f.openTurn(5)

  const before = logOf(f)
  const snapshot = snapshotOf(f, { turn: 5, step: 1 })
  const partialGroup = snapshot.groups.find(item => item.seqs.includes(incomplete.assistantSeq))
  assert.equal(partialGroup.eligible, false)
  assert.equal(partialGroup.closed, false)
  assert.ok(partialGroup.reasons.includes('active-work'))
  for (const seq of [incomplete.assistantSeq, ...incomplete.resultSeqs]) {
    assert.ok(snapshot.protectedSeqs.includes(seq))
  }
  const result = plan(f.session, planOptions(f, { turn: 5, step: 1 }))
  assert.equal(result.reason, null)
  assert.equal(result.spans.length, 1)
  assert.deepEqual(result.spans[0].seqs, [older.assistantSeq, ...older.resultSeqs])
  assertNoSplit(snapshot, result)
  assert.ok(!result.spans[0].seqs.includes(incomplete.assistantSeq))
  assert.equal(logOf(f), before)
})

test('E05 protected gaps, recent turns and the last four visible nodes stay untouched', () => {
  const f = createSession()
  f.startTurn(1)
  f.userMessage(1)
  const first = f.toolStep(1, { step: 1, texts: ['A'.repeat(6000)] })
  const second = f.toolStep(1, { step: 2, texts: ['B'.repeat(6000)] })
  f.endTurn(1)
  f.startTurn(2)
  f.userMessage(2)
  f.toolStep(2, { step: 1, texts: ['result 2'] })
  f.endTurn(2)
  f.startTurn(3)
  f.userMessage(3)
  f.toolStep(3, { step: 1, texts: ['result 3'] })
  f.endTurn(3)
  f.openTurn(4)

  let result = plan(f.session, planOptions(f, { pinnedSeqs: [second.resultSeqs[0]] }))
  let snapshot = snapshotOf(f, { pinnedSeqs: [second.resultSeqs[0]] })
  const pinnedGroup = snapshot.groups.find(item => item.seqs.includes(second.assistantSeq))
  assert.equal(pinnedGroup.eligible, false)
  assert.ok(pinnedGroup.reasons.includes('pinned'))
  assert.ok(snapshot.protectedSeqs.includes(second.resultSeqs[0]))
  assert.equal(result.reason, null)
  assert.deepEqual(result.spans[0].seqs, [first.assistantSeq, ...first.resultSeqs])
  assertNoSplit(snapshot, result)
  assert.ok(!result.spans[0].seqs.includes(second.assistantSeq))

  // The last two completed turns are protected as a whole.
  snapshot = snapshotOf(f)
  for (const turn of [2, 3]) {
    for (const group of snapshot.groups) {
      const eventTypes = group.seqs.map(seq => f.events[seq].type)
      if (eventTypes.includes('assistant/message') && group.turn === turn) {
        assert.equal(group.eligible, false)
        assert.ok(group.reasons.includes('recent-turn'))
      }
    }
  }

  // Isolate the last-four-visible-nodes rule: recent completed turns have no
  // visible nodes, so only the node cutoff protects the newest groups.
  const g = createSession()
  g.startTurn(1)
  g.userMessage(1)
  const one = g.toolStep(1, { step: 1, texts: ['A'.repeat(6000)] })
  const two = g.toolStep(1, { step: 2, texts: ['B'.repeat(6000)] })
  const three = g.toolStep(1, { step: 3, texts: ['C'.repeat(6000)] })
  g.endTurn(1)
  g.startTurn(2)
  g.endTurn(2)
  g.startTurn(3)
  g.endTurn(3)
  g.openTurn(4, { user: false })

  const gSnapshot = snapshotOf(g)
  const newestTwo = gSnapshot.groups.find(item => item.seqs.includes(two.assistantSeq))
  const newestThree = gSnapshot.groups.find(item => item.seqs.includes(three.assistantSeq))
  assert.equal(newestTwo.eligible, false)
  assert.equal(newestThree.eligible, false)
  assert.ok(newestTwo.reasons.includes('recent-node'))
  assert.ok(newestThree.reasons.includes('recent-node'))
  const gResult = plan(g.session, planOptions(g))
  assert.equal(gResult.reason, null)
  assert.deepEqual(gResult.spans[0].seqs, [one.assistantSeq, ...one.resultSeqs])
  assertNoSplit(gSnapshot, gResult)
})

test('E05 non-monotonic visible sequence IDs stay in visible order', () => {
  const f = createSession()
  f.startTurn(1)
  f.userMessage(1)
  const first = f.toolStep(1, { step: 1, texts: ['A'.repeat(6000)] })
  const second = f.toolStep(1, { step: 2, texts: ['B'.repeat(6000)] })
  f.endTurn(1)
  f.startTurn(2)
  f.userMessage(2)
  f.toolStep(2, { step: 1, texts: ['result 2'] })
  f.endTurn(2)
  f.startTurn(3)
  f.userMessage(3)
  f.toolStep(3, { step: 1, texts: ['result 3'] })
  f.endTurn(3)
  f.openTurn(4)

  const start = f.nodes.indexOf(first.assistantSeq)
  const end = f.nodes.indexOf(second.resultSeqs[0])
  const reordered = [
    second.assistantSeq,
    second.resultSeqs[0],
    first.assistantSeq,
    first.resultSeqs[0],
  ]
  f.nodes.splice(start, end - start + 1, ...reordered)

  const snapshot = snapshotOf(f)
  const result = plan(f.session, planOptions(f))
  assert.equal(result.reason, null)
  assert.equal(result.spans.length, 1)
  assert.deepEqual(result.spans[0].seqs, reordered)
  assert.equal(result.spans[0].start, reordered[0])
  assert.equal(result.spans[0].end, reordered[reordered.length - 1])
  assert.ok(result.spans[0].start > result.spans[0].end)
  assertNoSplit(snapshot, result)
  assert.equal(validatePlan(result, currentFor(f)).ok, true)
})

test('E06 append, generation, route, scope and surface changes reject stale plans', () => {
  let f = historyFixture()
  let p = validPlan(f)
  f.userMessage(4, 'late append')
  assert.equal(validatePlan(p, currentFor(f)).reason, 'seq-changed')

  f = historyFixture()
  p = validPlan(f)
  f.session.surface.contentGeneration++
  assert.equal(validatePlan(p, currentFor(f)).reason, 'generation-changed')
  f.session.surface.replaceGeneration++
  assert.equal(validatePlan(p, currentFor(f)).reason, 'generation-changed')

  f = historyFixture()
  p = validPlan(f)
  f.route.model = 'other'
  assert.equal(validatePlan(p, currentFor(f)).reason, 'route-changed')

  f = historyFixture()
  p = validPlan(f)
  f.session.header.cwd = '/different'
  assert.equal(validatePlan(p, currentFor(f)).reason, 'scope-changed')

  f = historyFixture()
  p = validPlan(f)
  const userPositions = f.nodes
    .map((seq, index) => ({ seq, index }))
    .filter(({ seq }) => f.events[seq].type === 'user/message')
  const [firstUser, secondUser] = userPositions
  const saved = f.nodes[firstUser.index]
  f.nodes[firstUser.index] = f.nodes[secondUser.index]
  f.nodes[secondUser.index] = saved
  assert.equal(validatePlan(p, currentFor(f)).reason, 'surface-changed')
  const afterMutation = logOf(f)
  validatePlan(p, currentFor(f))
  assert.equal(logOf(f), afterMutation)
})

test('E06 revoked authority, missing user, changed policy, expiry and delegated child reject', () => {
  let f = historyFixture()
  let p = validPlan(f)
  assert.equal(validatePlan(p, currentFor(f, { ownerRevoked: true })).reason, 'principal-changed')
  assert.equal(validatePlan(p, currentFor(f, {
    principal: { kind: 'owner', id: 'owner-2' },
  })).reason, 'principal-changed')
  assert.equal(validatePlan(p, currentFor(f, { currentUser: undefined })).reason, 'missing-current-user')
  assert.equal(validatePlan(p, currentFor(f, { approval: undefined })).reason, 'approval-changed')
  assert.equal(validatePlan(p, currentFor(f, { approvalRevoked: true })).reason, 'approval-changed')
  assert.equal(validatePlan(p, currentFor(f, { policyRevision: 'policy-2' })).reason, 'policy-changed')

  f = historyFixture()
  const t0 = 1_000_000
  p = validPlan(f, { now: t0, ttlMs: PLAN_TTL_MS })
  assert.equal(p.generatedAt, t0)
  assert.equal(p.expiresAt, t0 + PLAN_TTL_MS)
  assert.equal(validatePlan(p, currentFor(f, { now: t0 + PLAN_TTL_MS - 1 })).ok, true)
  assert.equal(validatePlan(p, currentFor(f, { now: t0 + PLAN_TTL_MS })).reason, 'expired')

  p = validPlan(f, { clock: () => t0 + 10, ttlMs: 100 })
  assert.equal(p.generatedAt, t0 + 10)
  assert.equal(p.expiresAt, t0 + 110)
  assert.equal(validatePlan(p, currentFor(f, { clock: () => t0 + 109 })).ok, true)
  assert.equal(validatePlan(p, currentFor(f, { clock: () => t0 + 110 })).reason, 'expired')

  const child = plan(f.session, planOptions(f, { delegatedChild: true }))
  assert.equal(child.handle, null)
  assert.equal(child.reason, 'delegated-child')
  assert.equal(validatePlan(p, currentFor(f, {
    delegatedChild: true,
    clock: () => t0 + 50,
  })).reason, 'delegated-child')
})

test('E06 replayed handles, cross-session handles and five invalid proposals stay read-only; a corrected plan succeeds', () => {
  const f = historyFixture()
  const before = logOf(f)
  const p = validPlan(f)
  const current = currentFor(f)
  assert.equal(validatePlan(p, current).ok, true)
  const claim = claimPlan(p, current)
  assert.equal(claim.ok, true)
  assert.deepEqual(claim.consumedHandles, [p.handle])
  assert.equal(validatePlan(p, { ...current, consumedHandles: claim.consumedHandles }).reason, 'replayed-handle')
  assert.equal(claimPlan(p, { ...current, consumedHandles: claim.consumedHandles }).reason, 'replayed-handle')

  const revoked = { ...current, approvalRevoked: true }
  for (let i = 0; i < 5; i++) {
    assert.equal(validatePlan(p, revoked).ok, false)
    assert.equal(claimPlan(p, revoked).ok, false)
    const rejected = plan(f.session, planOptions(f, { currentUser: undefined }))
    assert.equal(rejected.handle, null)
    assert.equal(rejected.reason, 'missing-current-user')
    assert.deepEqual(rejected.spans, [])
    assert.equal(rejected.estimatedSavings, 0)
  }
  assert.equal(logOf(f), before)

  const correctedApproval = { id: 'approval-2' }
  const corrected = plan(f.session, planOptions(f, { approval: correctedApproval }))
  assert.equal(corrected.reason, null)
  assert.ok(corrected.handle)
  const correctedCurrent = currentFor(f, { approval: correctedApproval })
  assert.equal(validatePlan(corrected, correctedCurrent).ok, true)
  const correctedClaim = claimPlan(corrected, correctedCurrent)
  assert.equal(correctedClaim.ok, true)
  assert.equal(validatePlan(corrected, {
    ...correctedCurrent,
    consumedHandles: correctedClaim.consumedHandles,
  }).reason, 'replayed-handle')
  assert.equal(logOf(f), before)

  const other = historyFixture()
  const otherPlan = validPlan(other)
  other.session.id = 's2'
  other.session.header.id = 's2'
  assert.equal(validatePlan(otherPlan, currentFor(other)).reason, 'cross-session')
  const copied = JSON.parse(JSON.stringify(otherPlan))
  assert.equal(validatePlan(copied, currentFor(other)).reason, 'invalid-plan')
})

test('N1 plans and snapshots are immutable, carry no source text and never write', () => {
  const f = historyFixture({ turn1Text: 'PRIVATE'.repeat(1000) + 'A'.repeat(5950) })
  const before = logOf(f)
  const p = plan(f.session, planOptions(f))
  assert.ok(p.handle)
  assert.equal(p.reason, null)
  assert.equal(Object.isFrozen(p), true)
  assert.equal(Object.isFrozen(p.spans), true)
  assert.equal(Object.isFrozen(p.spans[0]), true)
  assert.equal(Object.isFrozen(p.spans[0].seqs), true)
  assert.equal(Object.isFrozen(p.coverage), true)
  assert.equal(p.spans[0].protected, false)
  const serialized = JSON.stringify(p)
  assert.ok(!serialized.includes('PRIVATE'))
  assert.ok(!serialized.includes('source seq'))
  assert.equal(logOf(f), before)

  const second = plan(f.session, planOptions(f))
  assert.notEqual(p.handle, second.handle)
  const snapshot = snapshotOf(f)
  assert.equal(Object.isFrozen(snapshot), true)
  assert.ok(!JSON.stringify(snapshot).includes('PRIVATE'))

  const frozenBefore = JSON.stringify(p)
  assert.equal(validatePlan(p, currentFor(f)).ok, true)
  assert.equal(JSON.stringify(p), frozenBefore)
  assert.equal(logOf(f), before)
})
