// CTX-RECOVERY-READ read-cost and reuse profile for Context recovery reads.
//
// Measures the checkout Context plugin's context_status/context_read paths
// against the real installed session-query service on disposable synthetic
// long sessions. It records cold, forced stable-head repeated, post-append and
// modeled logged-tool-call page transitions separately. No cache is
// implemented and no production, authorization, semantics or compaction code
// is changed. Run only through the installed Electron binary with
// ELECTRON_RUN_AS_NODE=1 (ASAR imports); never with plain node and never
// against a live profile, provider, or alternate server.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { apply } from '../index.js'
import { recoveryIds } from '../planner.js'
import { readTicket } from '../engine/catalog.js'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const jsonDigest = value => sha256(JSON.stringify(value))
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8')
const round = (value, digits = 3) => Number(value.toFixed(digits))

function stats(values) {
  const sorted = [...values].filter(Number.isFinite).sort((a, b) => a - b)
  if (sorted.length === 0) return { count: 0, min: null, p50: null, p95: null, max: null }
  const nearestRank = q => sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)]
  return {
    count: sorted.length,
    min: round(sorted[0]),
    p50: round(nearestRank(0.5)),
    p95: round(nearestRank(0.95)),
    max: round(sorted[sorted.length - 1]),
  }
}

const COLD_SAMPLES = 15
const REPEAT_ROUNDS = 15
const POST_APPEND_SAMPLES = 15
const LOGGED_CYCLES = 5
const TOOL_TURNS = 40
const TEXT_SUFFIX = 8000
const EMOJI_BOUNDARY = 4095
const SCALES = [
  { id: '4k', fillerTurns: 1024 },
  { id: '17k', fillerTurns: 4096 },
]
const WARMUP_ITERATIONS = 4

// The target original puts a surrogate pair across the 4,096-unit page
// boundary so page slicing must back off one UTF-16 unit.
const makeOriginal = index => {
  const head = `recovery-read marker-${index} 原文锚点 缓存治理 🚀🙂 `
  const pad = EMOJI_BOUNDARY - head.length
  if (pad < 0) throw new Error('synthetic original prefix exceeds the page boundary')
  return head + 'a'.repeat(pad) + '🚀' + 'x'.repeat(TEXT_SUFFIX)
}

function referencePages(text) {
  const pages = []
  let offset = 0
  while (offset < text.length) {
    let end = Math.min(offset + 4096, text.length)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1
    pages.push({
      offset,
      text: text.slice(offset, end),
      next: end < text.length ? end : null,
    })
    offset = end
  }
  return pages
}

// Shared counters patched onto the installed session-query prototype. The
// plugin resolves the native service through ctx.get('sessionQuery'); the
// prototype is the stable seam for every forwarded readSurface/readEvent call.
const counters = { readSurface: 0, readEvent: 0 }
let currentOp = null
let nextReadEventHook = null
let patched = false

function patchQueryPrototype(Query) {
  if (patched) return
  const proto = Query.prototype
  const originalReadEvent = proto.readEvent
  const originalReadSurface = proto.readSurface
  assert.ok(typeof originalReadEvent === 'function' && typeof originalReadSurface === 'function',
    'installed sessionQuery must expose readEvent/readSurface')
  proto.readSurface = async function (sessionId) {
    counters.readSurface += 1
    const op = currentOp
    const record = { method: 'readSurface', sessionId }
    const started = performance.now()
    let result
    try {
      result = await originalReadSurface.call(this, sessionId)
    } finally {
      record.ms = performance.now() - started
      if (op) op.native.push({ record, result: op.captureBytes ? result : undefined })
    }
    return result
  }
  proto.readEvent = async function (request, signal) {
    counters.readEvent += 1
    const op = currentOp
    const record = {
      method: 'readEvent',
      sessionId: request?.sessionId,
      seq: request?.seq,
      before: request?.before,
      after: request?.after,
    }
    if (nextReadEventHook !== null) {
      const hook = nextReadEventHook
      nextReadEventHook = null
      hook()
    }
    const started = performance.now()
    let result
    try {
      result = await originalReadEvent.call(this, request, signal)
    } finally {
      record.ms = performance.now() - started
      if (op) op.native.push({ record, result: op.captureBytes ? result : undefined })
    }
    return result
  }
  patched = true
}

// Observe each Session.snapshotEvents call made by the native query service.
// Event counts are always recorded; array references (and later JSON bytes)
// are retained only in the separate byte-accounting pass.
function installSessionProbe(session) {
  const state = { calls: 0, lengths: [], arrays: [], capture: false }
  const original = session.snapshotEvents.bind(session)
  Object.defineProperty(session, 'snapshotEvents', {
    configurable: true,
    writable: true,
    value: function snapshotEvents(...args) {
      const events = original(...args)
      state.calls += 1
      state.lengths.push(events.length)
      if (state.capture) state.arrays.push(events)
      return events
    },
  })
  return {
    reset(capture) {
      state.calls = 0
      state.lengths.length = 0
      state.arrays.length = 0
      state.capture = capture
    },
    finish() {
      state.capture = false
      const output = { calls: state.calls, lengths: [...state.lengths], arrays: [...state.arrays] }
      state.arrays.length = 0
      return output
    },
  }
}

function ticketOf(session, seq = 0) {
  let reuseTicket = null
  try {
    reuseTicket = readTicket(session, seq)
  } catch {
    reuseTicket = null
  }
  const normalize = value => value === undefined ? null : value
  return {
    headerFormatVersion: session.header?.version,
    instanceKey: session.id,
    head: session.seq,
    contentGeneration: session.surface?.contentGeneration ?? null,
    replaceGeneration: session.surface?.replaceGeneration ?? null,
    scopeKey: reuseTicket?.scopeKey ?? null,
    reuseRevision: reuseTicket?.revision ?? null,
    reuseTicket: reuseTicket === null ? null : {
      scopeKey: reuseTicket.scopeKey,
      revision: reuseTicket.revision,
      head: reuseTicket.head,
      contentGeneration: normalize(reuseTicket.contentGeneration),
      replaceGeneration: normalize(reuseTicket.replaceGeneration),
      own: reuseTicket.own,
    },
    surfaceNodes: session.surface?.nodes ? Array.from(session.surface.nodes).length : undefined,
  }
}

function sameReuseTicket(left, right) {
  return !!left && !!right &&
    left.instanceKey === right.instanceKey &&
    left.scopeKey === right.scopeKey &&
    left.head === right.head &&
    left.contentGeneration === right.contentGeneration &&
    left.replaceGeneration === right.replaceGeneration
}

function aggregateSamples(samples, keyFn) {
  const groups = new Map()
  for (const sample of samples) {
    const key = keyFn(sample)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(sample)
  }
  return [...groups.entries()].map(([key, group]) => {
    const first = group[0]
    const readSurface = group.flatMap(sample =>
      sample.nativeCalls.filter(call => call.method === 'readSurface').map(call => call.ms))
    const readEvent = group.flatMap(sample =>
      sample.nativeCalls.filter(call => call.method === 'readEvent').map(call => call.ms))
    const adjacentSameSession = group.slice(1)
      .map((sample, index) => ({ previous: group[index], current: sample }))
      .filter(pair => pair.previous.ticket.instanceKey === pair.current.ticket.instanceKey)
    const snapshotEvents = group.map(sample =>
      sample.snapshots.eventCounts.reduce((total, count) => total + count, 0))
    return {
      key,
      scale: first.scale,
      cohort: first.cohort,
      tool: first.tool,
      pageOffsets: [...new Set(group.map(sample => sample.pageOffset).filter(value => value !== null))],
      sampleCount: group.length,
      sessionCount: new Set(group.map(sample => sample.sessionId)).size,
      result: {
        availableTrue: group.filter(sample => sample.result.available === true).length,
        parityTrue: group.filter(sample => sample.result.parity === true).length,
        targetRecoverable: group.filter(sample => sample.result.recoverableHasTarget === true).length,
      },
      nativeCalls: {
        readSurfaceTotal: group.reduce((total, sample) => total + sample.nativeCounts.readSurface, 0),
        readEventTotal: group.reduce((total, sample) => total + sample.nativeCounts.readEvent, 0),
        readSurfacePerSample: stats(group.map(sample => sample.nativeCounts.readSurface)),
        readEventPerSample: stats(group.map(sample => sample.nativeCounts.readEvent)),
      },
      toolMs: stats(group.map(sample => sample.toolMs)),
      enumerationReadSurfaceMs: stats(readSurface),
      exactReadEventMs: stats(readEvent),
      nativeTotalMsPerSample: stats(group.map(sample =>
        sample.nativeCalls.reduce((total, call) => total + call.ms, 0))),
      snapshots: {
        callsTotal: group.reduce((total, sample) => total + sample.snapshots.calls, 0),
        callsPerSample: stats(group.map(sample => sample.snapshots.calls)),
        eventsPerSample: stats(snapshotEvents),
        distinctEventCounts: [...new Set(group.flatMap(sample => sample.snapshots.eventCounts))]
          .sort((a, b) => a - b),
      },
      returnedAmount: stats(group.map(sample => sample.returnedAmount)),
      pluginResultJsonBytes: stats(group.map(sample => sample.result.jsonBytes)),
      head: {
        start: first.ticket.headBefore,
        end: group[group.length - 1].ticket.headAfter,
        min: Math.min(...group.flatMap(sample => [sample.ticket.headBefore, sample.ticket.headAfter])),
        max: Math.max(...group.flatMap(sample => [sample.ticket.headBefore, sample.ticket.headAfter])),
        distinct: [...new Set(group.flatMap(sample => [sample.ticket.headBefore, sample.ticket.headAfter]))]
          .sort((a, b) => a - b),
      },
      headerFormatVersion: {
        values: [...new Set(group.flatMap(sample =>
          [sample.ticket.headerFormatVersionBefore, sample.ticket.headerFormatVersionAfter]))],
        stableWithinOperations: group.filter(sample =>
          sample.ticket.headerFormatVersionBefore === sample.ticket.headerFormatVersionAfter).length,
      },
      reuseTicket: {
        contentGenerationValues: [...new Set(group.flatMap(sample =>
          [sample.ticket.contentGenerationBefore, sample.ticket.contentGenerationAfter]))],
        replaceGenerationValues: [...new Set(group.flatMap(sample =>
          [sample.ticket.replaceGenerationBefore, sample.ticket.replaceGenerationAfter]))],
        scopeKeys: [...new Set(group.flatMap(sample =>
          [sample.ticket.scopeKeyBefore, sample.ticket.scopeKeyAfter]))],
        stableWithinOperations: group.filter(sample =>
          sameReuseTicket(sample.ticket.before, sample.ticket.after)).length,
      },
      headUnchangedWithinOperations: group.filter(sample =>
        sample.ticket.headBefore === sample.ticket.headAfter).length,
      adjacentSameSessionTransitions: {
        pairs: adjacentSameSession.length,
        advances: adjacentSameSession.filter(pair =>
          pair.current.ticket.headBefore > pair.previous.ticket.headAfter).length,
        stable: adjacentSameSession.filter(pair =>
          sameReuseTicket(pair.previous.ticket.after, pair.current.ticket.before)).length,
      },
    }
  })
}

function summarizeReadHeads(samples, scaleId, cohort) {
  const reads = samples.filter(sample =>
    sample.scale === scaleId && sample.cohort === cohort && sample.tool === 'context_read')
  const byInstance = new Map()
  for (const sample of reads) {
    const instanceKey = sample.ticket.instanceKey
    if (!byInstance.has(instanceKey)) byInstance.set(instanceKey, [])
    byInstance.get(instanceKey).push(sample)
  }
  const consecutive = []
  const withinPagination = []
  for (const sessionReads of byInstance.values()) {
    for (let index = 1; index < sessionReads.length; index += 1) {
      const previous = sessionReads[index - 1]
      const current = sessionReads[index]
      const pair = { previous, current }
      consecutive.push(pair)
      if (previous.requestSeq !== null &&
          previous.requestSeq === current.requestSeq &&
          previous.result.next !== null &&
          previous.result.next === current.pageOffset) {
        withinPagination.push(pair)
      }
    }
  }
  const heads = reads.map(sample => sample.ticket.headBefore)
  const consecutiveDeltas = consecutive.map(pair =>
    pair.current.ticket.headBefore - pair.previous.ticket.headAfter)
  return {
    reads: reads.length,
    sessions: byInstance.size,
    distinctHeads: new Set(heads).size,
    headFirst: heads[0] ?? null,
    headLast: heads[heads.length - 1] ?? null,
    headerFormatVersionValues: [...new Set(reads.flatMap(sample =>
      [sample.ticket.headerFormatVersionBefore, sample.ticket.headerFormatVersionAfter]))],
    contentGenerationValues: [...new Set(reads.flatMap(sample =>
      [sample.ticket.contentGenerationBefore, sample.ticket.contentGenerationAfter]))],
    replaceGenerationValues: [...new Set(reads.flatMap(sample =>
      [sample.ticket.replaceGenerationBefore, sample.ticket.replaceGenerationAfter]))],
    reuseScopeKeyValues: [...new Set(reads.map(sample => sample.ticket.scopeKeyBefore))],
    consecutive: {
      pairs: consecutive.length,
      stable: consecutive.filter(pair =>
        sameReuseTicket(pair.previous.ticket.after, pair.current.ticket.before)).length,
      headAdvances: consecutiveDeltas.filter(delta => delta > 0).length,
      deltaValues: [...new Set(consecutiveDeltas)].sort((a, b) => a - b),
    },
    withinPagination: {
      pairs: withinPagination.length,
      stable: withinPagination.filter(pair =>
        sameReuseTicket(pair.previous.ticket.after, pair.current.ticket.before)).length,
      headAdvances: withinPagination.filter(pair =>
        pair.current.ticket.headBefore !== pair.previous.ticket.headAfter).length,
      deltaValues: [...new Set(withinPagination.map(pair =>
        pair.current.ticket.headBefore - pair.previous.ticket.headAfter))].sort((a, b) => a - b),
    },
  }
}

async function main() {
  assert.ok(process.versions.electron,
    'run with ELECTRON_RUN_AS_NODE=1 through the installed Desktop binary')
  const appRoot = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
  const sdkRoot = join(appRoot, 'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai')
  const sdk = name => import(pathToFileURL(join(sdkRoot, name, 'lib/index.js')))
  const readPackageVersion = async name =>
    JSON.parse(await readFile(join(sdkRoot, name, 'package.json'), 'utf8')).version

  const { Context } = await sdk('cordis')
  const jsonl = await sdk('dsh-session-persistence-jsonl')
  const { default: PersistedSessionDataService } = await sdk('dsh-session-data-persisted')
  const { default: Sessions } = await sdk('dsh-session-store')
  const { default: Projections } = await sdk('dsh-session-projection')
  const { default: Query } = await sdk('dsh-session-query-sqlite')
  const { buildSessionHeader } = await sdk('dsh-session')
  const { createMessage, createToolResultMessage } = await sdk('dsh-llm')
  const { ToolResultPruner } = await sdk('dsh-compaction-tool-result-pruner')
  const { getDshRuntimeVersion } = await sdk('dsh-app-boot')
  const runtime = getDshRuntimeVersion()
  patchQueryPrototype(Query)

  const makeAssistant = text => createMessage({
    role: 'assistant',
    content: [{ type: 'text', text }],
    source: { kind: 'model', provider: 'synthetic-fixture', model: 'synthetic' },
  })
  const makeToolCall = (callId, name = 'read', args = '{}') => createMessage({
    role: 'assistant',
    content: [{ type: 'tool-call', id: callId, name, arguments: args }],
    source: { kind: 'model', provider: 'synthetic-fixture', model: 'synthetic' },
  })

  const root = await mkdtemp(join(tmpdir(), 'dsh-context-recovery-read-'))
  const logsRoot = join(root, 'logs')
  const derivedRoot = join(root, 'derived')
  const indexPath = join(derivedRoot, 'query.sqlite')
  await mkdir(derivedRoot, { recursive: true })

  let ctx
  try {
    ctx = new Context()
    await ctx.plugin(jsonl, { root: logsRoot, compression: 'zstd' })
    await ctx.plugin(PersistedSessionDataService, {})
    await ctx.plugin(Sessions, {})
    await ctx.plugin(Projections, {})
    await ctx.plugin(Query, { path: indexPath, openAt: 'startup' })

    // Provide only the checkout plugin's local seams; the real sessionQuery
    // and sessions services remain the consumers used by the producer.
    const tools = {}
    ctx.provide('tools', {
      register(tool) {
        tools[tool.name] = tool
        return () => { delete tools[tool.name] }
      },
    })
    ctx.provide('tokenMeter', {
      estimateMessage: message => (Array.isArray(message?.content)
        ? message.content.reduce((total, block) =>
          total + (typeof block?.text === 'string' ? block.text.length : 0), 0)
        : 0),
      measure: () => ({ totalTokens: 0 }),
    })
    ctx.provide('llm', {})
    ctx.provide('webServer', { register() { return () => {} } })
    await ctx.plugin({ name: 'context', apply }, { mode: 'prune' })
    assert.ok(tools.context_status && tools.context_read && tools.context_search,
      'checkout plugin tools must register')
    // ToolResultPruner registers itself as a Cordis service; construct one per
    // composition and reuse it for every disposable fixture.
    const pruner = new ToolResultPruner(ctx, {
      thresholdChars: 8192, headChars: 4096, tailChars: 1024,
    })

    const execFor = (session, extra = {}) => ({ agent: { session }, ...extra })

    const appendFillerTurns = (session, count, from) => {
      for (let index = 0; index < count; index += 1) {
        const turn = from + index
        session.append([
          ['turn/start', { turn }],
          ['step/start', { turn, step: 1 }],
          ['step/end', { turn, step: 1 }],
          ['turn/end', { turn, reason: { kind: 'completed' } }],
        ])
      }
    }

    const appendToolTurn = (session, turn, callIndex) => {
      const meta = { turn, step: 1 }
      const callId = 'call-' + callIndex
      session.append('turn/start', { turn })
      session.append('step/start', meta)
      session.append('assistant/message', {
        ...meta, stream: [], message: makeToolCall(callId),
      }, { surfaceOp: 'append' })
      const call = session.append('tool/call', { ...meta, callId, name: 'read', arguments: '{}' })
      const result = session.append('tool/result', {
        ...meta,
        message: createToolResultMessage({
          callId,
          content: [{ type: 'text', text: makeOriginal(callIndex) }],
          isError: false,
        }),
      }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
      session.append('step/end', meta)
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      return result.seq
    }

    // Append the seven events a Host tool-call turn writes for one context_read
    // invocation: turn/start, step/start, assistant tool-call, tool/call,
    // tool/result, step/end, turn/end. This models logged page transitions
    // without a provider or Agent loop.
    const makeLoggedAppender = (session, prefix, startCallIndex, startTurn) => {
      let turn = startTurn
      let callIndex = startCallIndex
      return (args, pageText) => {
        const currentTurn = turn
        turn += 1
        const meta = { turn: currentTurn, step: 1 }
        const callId = `${prefix}-${callIndex}`
        callIndex += 1
        const argsText = JSON.stringify(args)
        session.append('turn/start', { turn: currentTurn })
        session.append('step/start', meta)
        session.append('assistant/message', {
          ...meta, stream: [], message: makeToolCall(callId, 'context_read', argsText),
        }, { surfaceOp: 'append' })
        const call = session.append('tool/call', {
          ...meta, callId, name: 'context_read', arguments: argsText,
        })
        session.append('tool/result', {
          ...meta,
          message: createToolResultMessage({
            callId,
            content: [{ type: 'text', text: pageText }],
            isError: false,
          }),
        }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
        session.append('step/end', meta)
        session.append('turn/end', { turn: currentTurn, reason: { kind: 'completed' } })
        return 7
      }
    }

    let sessionSerial = 0
    const buildFixture = async ({ scale, cohort, fillerTurns }) => {
      const sessionId = `ctx-recovery-read-${scale.id}-${cohort}-${String(sessionSerial).padStart(4, '0')}`
      sessionSerial += 1
      const data = await ctx.sessionData.create(buildSessionHeader(sessionId, {
        cwd: `/synthetic/ctx-recovery-read/${scale.id}/${cohort}`,
        agentPreset: 'synthetic-recovery-read',
        delegationDepth: 0,
      }), { seed: [] })
      const session = ctx.sessions.prepare(data, { mode: 'create' })
      const detach = ctx.sessions.enter(session)
      ctx.sessions.announce(session)
      const probe = installSessionProbe(session)

      appendFillerTurns(session, fillerTurns, 1)
      const resultSeqs = []
      for (let index = 0; index < TOOL_TURNS; index += 1) {
        resultSeqs.push(appendToolTurn(session, fillerTurns + 1 + index, index))
      }
      const pruneTurn = fillerTurns + 1 + TOOL_TURNS
      session.append('turn/start', { turn: pruneTurn })
      session.append('step/start', { turn: pruneTurn, step: 1 })
      const landed = pruner.pruneSession(session).pruned
      assert.equal(landed.length, TOOL_TURNS, 'native pruner must replace every synthetic tool result')
      session.append('step/end', { turn: pruneTurn, step: 1 })
      session.append('turn/end', { turn: pruneTurn, reason: { kind: 'completed' } })
      assert.ok(session.seq > 4096, 'fixture must exceed 4,096 events')

      const recoverable = recoveryIds(session)
      assert.equal(recoverable.size, TOOL_TURNS)
      assert.deepEqual([...recoverable].sort((a, b) => a - b),
        [...resultSeqs].sort((a, b) => a - b))
      const targetSeq = resultSeqs[0]
      const targetEvent = session.eventAt(targetSeq)
      const targetMessage = session.deriveEventMessage(targetEvent) ?? targetEvent.data?.message
      const targetText = targetMessage.content
        .filter(block => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      assert.equal(targetText, makeOriginal(0))
      const pages = referencePages(targetText)
      assert.equal(pages.length, 3)
      assert.equal(pages[0].text.length, 4095, 'emoji boundary must shorten page 0 by one unit')
      const meta = {
        scale: scale.id,
        cohort,
        sessionId,
        fillerTurns,
        toolTurns: TOOL_TURNS,
        events: session.seq,
        surfaceNodes: session.surface?.nodes ? Array.from(session.surface.nodes).length : null,
        contentGeneration: session.surface?.contentGeneration,
        snapshotJsonBytes: jsonBytes(session.snapshotEvents()),
        targetSeq,
        targetTextUnits: targetText.length,
        targetTextSha256: sha256(targetText),
        pageCount: pages.length,
        pageUnits: pages.map(page => page.text.length),
        pageOffsets: pages.map(page => page.offset),
        pageSha256: pages.map(page => sha256(page.text)),
        pruned: landed.length,
        recoverableIds: recoverable.size,
      }
      return {
        session,
        probe,
        data,
        detach,
        targetSeq,
        pages,
        targetText,
        nextTurn: pruneTurn + 1,
        meta,
      }
    }

    const releaseFixture = async fixture => {
      try {
        fixture.detach?.()
      } catch { /* disposable fixture */ }
      try {
        await fixture.data?.close?.()
      } catch { /* disposable fixture */ }
    }

    const fixtureRecords = []
    const latencySamples = []
    const workSamples = []
    const controlSamples = {}
    const repeatReadOnlyChecks = []

    const measureOp = async ({
      scale, cohort, tool, index, order = null, label = null,
      session, probe, execute, input, expectedPage = null, targetSeq = null,
      expectNative = null, expectHeadUnchanged = true, captureBytes = false, extra = {},
    }) => {
      const opContext = { captureBytes, native: [] }
      const counterBefore = { ...counters }
      const ticketSeq = tool === 'context_read' ? input.seq : (targetSeq ?? 0)
      const ticketBefore = ticketOf(session, ticketSeq)
      probe.reset(captureBytes)
      currentOp = opContext
      const started = performance.now()
      const result = await execute(input, execFor(session, extra))
      const toolMs = performance.now() - started
      currentOp = null
      const ticketAfter = ticketOf(session, ticketSeq)
      const snapshotUse = probe.finish()
      const nativeCounts = {
        readSurface: counters.readSurface - counterBefore.readSurface,
        readEvent: counters.readEvent - counterBefore.readEvent,
      }
      assert.equal(opContext.native.length, nativeCounts.readSurface + nativeCounts.readEvent,
        'every native call must be attributed to the measured operation')
      if (expectNative !== null) {
        assert.equal(nativeCounts.readSurface, expectNative.readSurface, `${cohort}/${tool}: readSurface count`)
        assert.equal(nativeCounts.readEvent, expectNative.readEvent, `${cohort}/${tool}: readEvent count`)
        assert.equal(snapshotUse.calls, expectNative.readSurface + expectNative.readEvent,
          `${cohort}/${tool}: snapshotEvents calls`)
      }
      if (expectedPage !== null) {
        assert.equal(result?.available, true, `${cohort}/${tool}: read must be available`)
        assert.equal(result.text, expectedPage.text, `${cohort}/${tool}: page text must be byte-exact`)
        assert.equal(result.next, expectedPage.next, `${cohort}/${tool}: page next must match`)
      }
      if (targetSeq !== null && tool === 'context_status') {
        assert.ok(Array.isArray(result?.recoverable) && result.recoverable.includes(targetSeq),
          `${cohort}/${tool}: target must be enumerated`)
      }
      if (expectHeadUnchanged) {
        assert.equal(ticketAfter.head, ticketBefore.head, `${cohort}/${tool}: read must not advance head`)
        assert.equal(sameReuseTicket(ticketBefore, ticketAfter), true,
          `${cohort}/${tool}: reuse ticket must remain stable within an operation`)
      }
      assert.equal(ticketAfter.headerFormatVersion, ticketBefore.headerFormatVersion,
        `${cohort}/${tool}: header format version must not change during an operation`)

      const nativeCalls = opContext.native.map(entry => ({
        method: entry.record.method,
        ms: round(entry.record.ms),
        ...(entry.record.seq === undefined ? {} : {
          seq: entry.record.seq,
          before: entry.record.before,
          after: entry.record.after,
        }),
        ...(captureBytes ? {
          resultJsonBytes: entry.result === undefined ? null : jsonBytes(entry.result),
        } : {}),
      }))
      const snapshotBytes = captureBytes
        ? snapshotUse.arrays.map(events => jsonBytes(events))
        : null
      const sample = {
        scale,
        cohort,
        tool,
        index,
        order,
        label,
        sessionId: session.id,
        requestSeq: tool === 'context_read' ? input.seq : null,
        pageOffset: tool === 'context_read' ? input.offset : null,
        toolMs: round(toolMs),
        nativeCounts,
        nativeCalls,
        snapshots: {
          calls: snapshotUse.calls,
          eventCounts: snapshotUse.lengths,
          ...(snapshotBytes === null ? {} : { jsonBytes: snapshotBytes }),
        },
        result: {
          available: result?.available ?? null,
          recoverableCount: tool === 'context_status' && Array.isArray(result?.recoverable)
            ? result.recoverable.length : null,
          recoverableHasTarget: tool === 'context_status' && targetSeq !== null
            ? result?.recoverable?.includes(targetSeq) === true : null,
          textUnits: tool === 'context_read' && typeof result?.text === 'string'
            ? result.text.length : null,
          next: result?.next ?? null,
          parity: expectedPage === null ? null : result?.text === expectedPage.text,
          jsonBytes: jsonBytes(result),
        },
        returnedAmount: tool === 'context_status'
          ? (Array.isArray(result?.recoverable) ? result.recoverable.length : null)
          : (typeof result?.text === 'string' ? result.text.length : null),
        ticket: {
          before: ticketBefore,
          after: ticketAfter,
          instanceKey: ticketBefore.instanceKey,
          headBefore: ticketBefore.head,
          headAfter: ticketAfter.head,
          headerFormatVersionBefore: ticketBefore.headerFormatVersion,
          headerFormatVersionAfter: ticketAfter.headerFormatVersion,
          contentGenerationBefore: ticketBefore.contentGeneration,
          contentGenerationAfter: ticketAfter.contentGeneration,
          replaceGenerationBefore: ticketBefore.replaceGeneration,
          replaceGenerationAfter: ticketAfter.replaceGeneration,
          scopeKeyBefore: ticketBefore.scopeKey,
          scopeKeyAfter: ticketAfter.scopeKey,
        },
      }
      return sample
    }

    const scaleOf = scale => SCALES.find(entry => entry.id === scale.id) ?? scale

    for (const scale of SCALES) {
      // Warm the process (module/JIT) on an unrelated disposable fixture. None
      // of these calls enter the reported distributions. Cold below means no
      // prior tool read of that target/fixture, not a cold process.
      {
        const warmup = await buildFixture({
          scale, cohort: 'warmup', fillerTurns: scale.fillerTurns,
        })
        fixtureRecords.push(warmup.meta)
        for (let iteration = 0; iteration < WARMUP_ITERATIONS; iteration += 1) {
          await tools.context_status.execute({ offset: 0 }, execFor(warmup.session))
          await tools.context_read.execute({
            seq: warmup.targetSeq, offset: 0,
          }, execFor(warmup.session))
        }
        await releaseFixture(warmup)
      }

      // Cold: every status sample and every page sample uses its own fresh
      // fixture of the same shape, so each is the first tool read on it.
      const coldSamples = []
      for (let index = 0; index < COLD_SAMPLES; index += 1) {
        const statusFixture = await buildFixture({
          scale, cohort: 'cold', fillerTurns: scale.fillerTurns,
        })
        coldSamples.push(await measureOp({
          scale: scale.id, cohort: 'cold', tool: 'context_status', index,
          session: statusFixture.session, probe: statusFixture.probe,
          execute: tools.context_status.execute, input: { offset: 0 },
          targetSeq: statusFixture.targetSeq,
          expectNative: { readSurface: 1, readEvent: 0 },
        }))
        fixtureRecords.push(statusFixture.meta)
        await releaseFixture(statusFixture)

        const readFixture = await buildFixture({
          scale, cohort: 'cold', fillerTurns: scale.fillerTurns,
        })
        coldSamples.push(await measureOp({
          scale: scale.id, cohort: 'cold', tool: 'context_read', index,
          session: readFixture.session, probe: readFixture.probe,
          execute: tools.context_read.execute,
          input: { seq: readFixture.targetSeq, offset: 0 },
          expectedPage: readFixture.pages[0],
          expectNative: { readSurface: 1, readEvent: 1 },
        }))
        fixtureRecords.push(readFixture.meta)
        await releaseFixture(readFixture)
      }
      latencySamples.push(...coldSamples)

      // Forced stable-head cohort: status once and all three pages read per
      // round, with no log write between any calls.
      const repeatFixture = await buildFixture({
        scale, cohort: 'repeat-stable-head', fillerTurns: scale.fillerTurns,
      })
      const repeatSamples = []
      const repeatSeqBefore = repeatFixture.session.seq
      const repeatDigestBefore = jsonDigest(repeatFixture.session.snapshotEvents())
      for (let roundIndex = 0; roundIndex < REPEAT_ROUNDS; roundIndex += 1) {
        repeatSamples.push(await measureOp({
          scale: scale.id, cohort: 'repeat-stable-head', tool: 'context_status',
          index: roundIndex, session: repeatFixture.session, probe: repeatFixture.probe,
          execute: tools.context_status.execute, input: { offset: 0 },
          targetSeq: repeatFixture.targetSeq,
          expectNative: { readSurface: 1, readEvent: 0 },
        }))
        for (const page of repeatFixture.pages) {
          repeatSamples.push(await measureOp({
            scale: scale.id, cohort: 'repeat-stable-head', tool: 'context_read',
            index: roundIndex, session: repeatFixture.session, probe: repeatFixture.probe,
            execute: tools.context_read.execute,
            input: { seq: repeatFixture.targetSeq, offset: page.offset },
            expectedPage: page,
            expectNative: { readSurface: 1, readEvent: 1 },
          }))
        }
      }
      const repeatReadOnly = {
        seqBefore: repeatSeqBefore,
        seqAfter: repeatFixture.session.seq,
        seqUnchanged: repeatFixture.session.seq === repeatSeqBefore,
        digestUnchanged: jsonDigest(repeatFixture.session.snapshotEvents()) === repeatDigestBefore,
      }
      assert.equal(repeatReadOnly.seqUnchanged, true)
      assert.equal(repeatReadOnly.digestUnchanged, true)
      repeatReadOnlyChecks.push({ scale: scale.id, ...repeatReadOnly })
      latencySamples.push(...repeatSamples)
      fixtureRecords.push({ ...repeatFixture.meta, end: {
        events: repeatFixture.session.seq,
        snapshotJsonBytes: jsonBytes(repeatFixture.session.snapshotEvents()),
        contentGeneration: repeatFixture.session.surface?.contentGeneration,
      } })
      await releaseFixture(repeatFixture)

      // Post-append cohort: one logged tool-call turn (7 events) is appended
      // before each status/read pair, so every read observes a fresh head.
      const postFixture = await buildFixture({
        scale, cohort: 'post-append', fillerTurns: scale.fillerTurns,
      })
      const appendPost = makeLoggedAppender(
        postFixture.session, 'postread', 1000, postFixture.nextTurn)
      const postSamples = []
      for (let index = 0; index < POST_APPEND_SAMPLES; index += 1) {
        const headBeforeAppend = postFixture.session.seq
        const appended = appendPost({
          seq: postFixture.targetSeq, offset: 0,
        }, postFixture.pages[0].text)
        assert.equal(appended, 7)
        assert.equal(postFixture.session.seq, headBeforeAppend + appended)
        postSamples.push(await measureOp({
          scale: scale.id, cohort: 'post-append', tool: 'context_status',
          index, session: postFixture.session, probe: postFixture.probe,
          execute: tools.context_status.execute, input: { offset: 0 },
          targetSeq: postFixture.targetSeq,
          expectNative: { readSurface: 1, readEvent: 0 },
        }))
        postSamples.push(await measureOp({
          scale: scale.id, cohort: 'post-append', tool: 'context_read',
          index, session: postFixture.session, probe: postFixture.probe,
          execute: tools.context_read.execute,
          input: { seq: postFixture.targetSeq, offset: 0 },
          expectedPage: postFixture.pages[0],
          expectNative: { readSurface: 1, readEvent: 1 },
        }))
      }
      latencySamples.push(...postSamples)
      fixtureRecords.push({ ...postFixture.meta, end: {
        events: postFixture.session.seq,
        snapshotJsonBytes: jsonBytes(postFixture.session.snapshotEvents()),
        contentGeneration: postFixture.session.surface?.contentGeneration,
      } })
      await releaseFixture(postFixture)

      // Modeled logged-tool-call page path: read one page, append the seven
      // logged events for that call (tool result carries the returned page),
      // then read the next page. Five cycles of the three-page original.
      const loggedFixture = await buildFixture({
        scale, cohort: 'logged-tool-call', fillerTurns: scale.fillerTurns,
      })
      const appendLogged = makeLoggedAppender(
        loggedFixture.session, 'loggedread', 2000, loggedFixture.nextTurn)
      const loggedSamples = []
      let loggedIndex = 0
      for (let cycle = 0; cycle < LOGGED_CYCLES; cycle += 1) {
        for (const page of loggedFixture.pages) {
          loggedSamples.push(await measureOp({
            scale: scale.id, cohort: 'logged-tool-call', tool: 'context_read',
            index: loggedIndex, session: loggedFixture.session, probe: loggedFixture.probe,
            execute: tools.context_read.execute,
            input: { seq: loggedFixture.targetSeq, offset: page.offset },
            expectedPage: page,
            expectNative: { readSurface: 1, readEvent: 1 },
          }))
          loggedIndex += 1
          const headBeforeAppend = loggedFixture.session.seq
          const appended = appendLogged({
            seq: loggedFixture.targetSeq, offset: page.offset,
          }, page.text)
          assert.equal(appended, 7)
          assert.equal(loggedFixture.session.seq, headBeforeAppend + appended)
        }
      }
      latencySamples.push(...loggedSamples)
      fixtureRecords.push({ ...loggedFixture.meta, end: {
        events: loggedFixture.session.seq,
        snapshotJsonBytes: jsonBytes(loggedFixture.session.snapshotEvents()),
        contentGeneration: loggedFixture.session.surface?.contentGeneration,
      } })
      await releaseFixture(loggedFixture)
    }

    // Separate byte-accounting pass outside the latency distributions. It
    // serializes the actual event arrays observed by session.snapshotEvents,
    // the native read results, and the plugin tool result for comparable heads.
    for (const scale of SCALES) {
      const workFixture = await buildFixture({
        scale, cohort: 'work-accounting', fillerTurns: scale.fillerTurns,
      })
      const work = async (label, tool, index, input, expectedPage, targetSeq, expectNative) => {
        const sample = await measureOp({
          scale: scale.id, cohort: 'work-accounting', tool, index, label,
          session: workFixture.session, probe: workFixture.probe,
          execute: tool === 'context_status'
            ? tools.context_status.execute : tools.context_read.execute,
          input, expectedPage, targetSeq, expectNative, captureBytes: true,
        })
        workSamples.push(sample)
      }
      await work('status-base', 'context_status', 0, { offset: 0 }, null,
        workFixture.targetSeq, { readSurface: 1, readEvent: 0 })
      await work('read-page0-base', 'context_read', 0, {
        seq: workFixture.targetSeq, offset: 0,
      }, workFixture.pages[0], null, { readSurface: 1, readEvent: 1 })
      await work('read-page0-repeat-same-head', 'context_read', 1, {
        seq: workFixture.targetSeq, offset: 0,
      }, workFixture.pages[0], null, { readSurface: 1, readEvent: 1 })
      const appendWork = makeLoggedAppender(
        workFixture.session, 'workread', 3000, workFixture.nextTurn)
      appendWork({ seq: workFixture.targetSeq, offset: 0 }, workFixture.pages[0].text)
      await work('status-post-append', 'context_status', 2, { offset: 0 }, null,
        workFixture.targetSeq, { readSurface: 1, readEvent: 0 })
      await work('read-page0-post-append', 'context_read', 2, {
        seq: workFixture.targetSeq, offset: 0,
      }, workFixture.pages[0], null, { readSurface: 1, readEvent: 1 })
      fixtureRecords.push({ ...workFixture.meta, end: {
        events: workFixture.session.seq,
        snapshotJsonBytes: jsonBytes(workFixture.session.snapshotEvents()),
        contentGeneration: workFixture.session.surface?.contentGeneration,
      } })
      await releaseFixture(workFixture)
    }

    // Controls: cancellation, unowned reference, an in-flight head advance
    // (stale miss), and a normal read after that advance.
    {
      const controlFixture = await buildFixture({
        scale: scaleOf({ id: '4k', fillerTurns: 1024 }),
        cohort: 'control',
        fillerTurns: 1024,
      })
      const abort = new AbortController()
      abort.abort(new Error('synthetic-recovery-read-abort'))
      const cancelledStatus = await measureOp({
        scale: '4k', cohort: 'control-cancel', tool: 'context_status', index: 0,
        session: controlFixture.session, probe: controlFixture.probe,
        execute: tools.context_status.execute, input: { offset: 0 },
        expectNative: { readSurface: 0, readEvent: 0 },
        extra: { signal: abort.signal },
      })
      assert.equal(cancelledStatus.result.available, false)
      assert.equal(JSON.stringify(cancelledStatus).includes('recovery-read marker-'), false)
      const cancelledRead = await measureOp({
        scale: '4k', cohort: 'control-cancel', tool: 'context_read', index: 0,
        session: controlFixture.session, probe: controlFixture.probe,
        execute: tools.context_read.execute,
        input: { seq: controlFixture.targetSeq, offset: 0 },
        expectNative: { readSurface: 0, readEvent: 0 },
        extra: { signal: abort.signal },
      })
      assert.equal(cancelledRead.result.available, false)
      assert.equal(JSON.stringify(cancelledRead).includes('recovery-read marker-'), false)
      controlSamples.cancelledStatus = cancelledStatus
      controlSamples.cancelledRead = cancelledRead

      const unowned = await measureOp({
        scale: '4k', cohort: 'control-unowned', tool: 'context_read', index: 0,
        session: controlFixture.session, probe: controlFixture.probe,
        execute: tools.context_read.execute,
        input: { seq: controlFixture.session.seq + 5, offset: 0 },
      })
      assert.equal(unowned.result.available, false)
      assert.equal(JSON.stringify(unowned).includes('recovery-read marker-'), false)
      controlSamples.unownedSeq = unowned

      const appendRace = makeLoggedAppender(
        controlFixture.session, 'raceread', 4000, controlFixture.nextTurn)
      nextReadEventHook = () => {
        appendRace({ seq: controlFixture.targetSeq, offset: 0 }, controlFixture.pages[0].text)
      }
      const race = await measureOp({
        scale: '4k', cohort: 'control-stale-race', tool: 'context_read', index: 0,
        session: controlFixture.session, probe: controlFixture.probe,
        execute: tools.context_read.execute,
        input: { seq: controlFixture.targetSeq, offset: 0 },
        expectNative: { readSurface: 1, readEvent: 1 },
        expectHeadUnchanged: false,
      })
      assert.equal(nextReadEventHook, null, 'race hook must have fired exactly once')
      assert.equal(race.result.available, false, 'head advance during readEvent must fail closed')
      assert.equal(JSON.stringify(race).includes('recovery-read marker-'), false)
      assert.equal(race.ticket.headAfter, race.ticket.headBefore + 7)
      controlSamples.staleRace = race

      const recovery = await measureOp({
        scale: '4k', cohort: 'control-after-race', tool: 'context_read', index: 0,
        session: controlFixture.session, probe: controlFixture.probe,
        execute: tools.context_read.execute,
        input: { seq: controlFixture.targetSeq, offset: 0 },
        expectedPage: controlFixture.pages[0],
        expectNative: { readSurface: 1, readEvent: 1 },
      })
      controlSamples.afterRaceRead = recovery
      fixtureRecords.push({ ...controlFixture.meta, end: {
        events: controlFixture.session.seq,
        snapshotJsonBytes: jsonBytes(controlFixture.session.snapshotEvents()),
        contentGeneration: controlFixture.session.surface?.contentGeneration,
      } })
      await releaseFixture(controlFixture)
    }

    const latencyAggregates = aggregateSamples(latencySamples,
      sample => `${sample.scale}|${sample.cohort}|${sample.tool}`)
    const repeatedPageBreakdown = aggregateSamples(
      latencySamples.filter(sample =>
        sample.cohort === 'repeat-stable-head' && sample.tool === 'context_read'),
      sample => `${sample.scale}|offset@${sample.pageOffset}`)
    const readHeadTrajectories = []
    for (const scale of SCALES) {
      for (const cohort of ['cold', 'repeat-stable-head', 'post-append', 'logged-tool-call']) {
        readHeadTrajectories.push({
          scale: scale.id, cohort,
          ...summarizeReadHeads(latencySamples, scale.id, cohort),
        })
      }
    }
    const readSamples = latencySamples.filter(sample => sample.tool === 'context_read')
    const statusSamples = latencySamples.filter(sample => sample.tool === 'context_status')
    const assertionSummary = {
      latencySamples: latencySamples.length,
      readSamples: readSamples.length,
      statusSamples: statusSamples.length,
      pageParityPassed: readSamples.filter(sample => sample.result.parity === true).length,
      statusTargetEnumerated: statusSamples.filter(sample =>
        sample.result.recoverableHasTarget === true).length,
      nativeCallCountsMatchedExpected: latencySamples.length,
      headUnchangedWithinOperations: latencySamples.filter(sample =>
        sample.ticket.headBefore === sample.ticket.headAfter).length,
      headerFormatVersionStableWithinOperations: latencySamples.filter(sample =>
        sample.ticket.headerFormatVersionBefore === sample.ticket.headerFormatVersionAfter).length,
      reuseTicketStableWithinOperations: latencySamples.filter(sample =>
        sameReuseTicket(sample.ticket.before, sample.ticket.after)).length,
      coldFixturesPerTool: COLD_SAMPLES,
      coldFixturesPerScale: Object.fromEntries(SCALES.map(scale => [
        scale.id,
        fixtureRecords.filter(fixture =>
          fixture.scale === scale.id && fixture.cohort === 'cold').length,
      ])),
    }
    const ticketObservations = {
      headerFormatVersionValues: [...new Set(latencySamples.flatMap(sample =>
        [sample.ticket.headerFormatVersionBefore, sample.ticket.headerFormatVersionAfter]))],
      contentGenerationValues: [...new Set(latencySamples.flatMap(sample =>
        [sample.ticket.contentGenerationBefore, sample.ticket.contentGenerationAfter]))],
      replaceGenerationValues: [...new Set(latencySamples.flatMap(sample =>
        [sample.ticket.replaceGenerationBefore, sample.ticket.replaceGenerationAfter]))],
      reuseScopeKeyCount: new Set(latencySamples.flatMap(sample =>
        [sample.ticket.scopeKeyBefore, sample.ticket.scopeKeyAfter])).size,
    }

    const manifest = async rootDir => {
      const files = []
      const walk = async (dir, relative) => {
        let entries
        try {
          entries = await readdir(dir, { withFileTypes: true })
        } catch (error) {
          if (error?.code === 'ENOENT') return
          throw error
        }
        entries.sort((a, b) => a.name.localeCompare(b.name))
        for (const entry of entries) {
          const absolute = join(dir, entry.name)
          const path = relative === '' ? entry.name : relative + '/' + entry.name
          if (entry.isDirectory()) await walk(absolute, path)
          else if (entry.isFile()) {
            const bytes = await readFile(absolute)
            files.push({ path, bytes: bytes.length, sha256: sha256(bytes) })
          }
        }
      }
      await walk(rootDir, '')
      return files
    }

    const report = {
      schemaVersion: 1,
      probe: 'CTX-RECOVERY-READ installed-SDK read-cost and reuse profile',
      status: 'measurement complete; no cache implemented',
      scope: 'disposable synthetic Electron Node composition with installed public SDK; not Desktop preset, live profile, provider, or alternate server',
      runtime,
      node: process.version,
      electron: process.versions.electron,
      packageVersions: {
        'dsh-session-query': await readPackageVersion('dsh-session-query'),
        'dsh-session-query-sqlite': await readPackageVersion('dsh-session-query-sqlite'),
        'dsh-session-store': await readPackageVersion('dsh-session-store'),
        'dsh-session-data-persisted': await readPackageVersion('dsh-session-data-persisted'),
        'dsh-session-persistence-jsonl': await readPackageVersion('dsh-session-persistence-jsonl'),
        'dsh-compaction-tool-result-pruner': await readPackageVersion('dsh-compaction-tool-result-pruner'),
      },
      providerCalls: 0,
      liveProfileAccess: false,
      warmup: { iterationsPerScale: WARMUP_ITERATIONS, countedInLatency: false },
      fixtureDesign: {
        scales: SCALES,
        toolTurns: TOOL_TURNS,
        originalTextUnits: makeOriginal(0).length,
        emojiBoundaryOffset: EMOJI_BOUNDARY,
        pageUnitCap: 4096,
        pageSizes: referencePages(makeOriginal(0)).map(page => page.text.length),
        sampleCounts: {
          coldFixturesPerTool: COLD_SAMPLES,
          coldFixturesPerScale: COLD_SAMPLES * 2,
          coldStatusSamplesPerScale: COLD_SAMPLES,
          coldReadSamplesPerScale: COLD_SAMPLES,
          repeatedRoundsPerScale: REPEAT_ROUNDS,
          pagesPerRepeatedRound: referencePages(makeOriginal(0)).length,
          postAppendSamplesPerScale: POST_APPEND_SAMPLES,
          loggedCyclesPerScale: LOGGED_CYCLES,
          pagesPerLoggedCycle: referencePages(makeOriginal(0)).length,
        },
        cohorts: {
          cold: 'fresh fixture per sample; status and read each use their own fresh fixture, so each is the first tool read on it',
          'repeat-stable-head': 'one fixture; 15 rounds of status plus three pages read, no log write between calls (forced)',
          'post-append': 'one fixture; one 7-event logged tool-call turn appended before every status/read pair',
          'logged-tool-call': 'one fixture; each page read followed by the 7-event logged tool-call turn carrying that page; 5 three-page cycles',
        },
      },
      fixtures: fixtureRecords,
      latencyAggregates,
      repeatedPageBreakdown,
      readHeadTrajectories,
      assertionSummary,
      ticketObservations,
      workAccounting: workSamples,
      controls: {
        cancellation: {
          status: {
            available: controlSamples.cancelledStatus.result.available,
            nativeCounts: controlSamples.cancelledStatus.nativeCounts,
            snapshots: controlSamples.cancelledStatus.snapshots,
            noMarkerDisclosed: !JSON.stringify(controlSamples.cancelledStatus).includes('recovery-read marker-'),
          },
          read: {
            available: controlSamples.cancelledRead.result.available,
            nativeCounts: controlSamples.cancelledRead.nativeCounts,
            snapshots: controlSamples.cancelledRead.snapshots,
            noMarkerDisclosed: !JSON.stringify(controlSamples.cancelledRead).includes('recovery-read marker-'),
          },
        },
        unownedSeq: {
          available: controlSamples.unownedSeq.result.available,
          nativeCounts: controlSamples.unownedSeq.nativeCounts,
          snapshots: controlSamples.unownedSeq.snapshots,
          noMarkerDisclosed: !JSON.stringify(controlSamples.unownedSeq).includes('recovery-read marker-'),
        },
        staleRace: {
          available: controlSamples.staleRace.result.available,
          nativeCounts: controlSamples.staleRace.nativeCounts,
          snapshots: controlSamples.staleRace.snapshots,
          headBefore: controlSamples.staleRace.ticket.headBefore,
          headAfter: controlSamples.staleRace.ticket.headAfter,
          noMarkerDisclosed: !JSON.stringify(controlSamples.staleRace).includes('recovery-read marker-'),
        },
        afterRaceRead: {
          available: controlSamples.afterRaceRead.result.available,
          parity: controlSamples.afterRaceRead.result.parity,
          nativeCounts: controlSamples.afterRaceRead.nativeCounts,
        },
        repeatStableHeadReadOnly: repeatReadOnlyChecks,
      },
      instrumentation: {
        nativeSeam: 'installed SessionQueryEngine prototype readSurface/readEvent wrapped for call counts and duration',
        hostWorkSeam: 'per-Session snapshotEvents wrapper records call count and event-array length; byte-accounting pass serializes the observed arrays after timing',
        ticketSeam: 'readTicket from engine/catalog.js records scopeKey, revision (header format version), head, contentGeneration, replaceGeneration and own for each measured operation',
        timing: 'performance.now() around each tool execute call and each native call; these are in-process synthetic calls, not full Agent/model turn latency',
      },
      retained: {
        peakRetainedBytes: 'unknown',
        reason: 'No cache or page store is implemented. The plugin keeps only per-session accounting and scope records; the installed live read path materializes ephemeral snapshots. No supported heap/retained-byte profiler was available in this Electron Node composition.',
      },
      decision: 'Measurement only. Do not adopt a cache from forced stable-head reuse alone: the modeled logged tool-call transitions advance the head between consecutive page reads. The enumeration cost and retained-memory bound determine whether a separate bounded experiment is warranted.',
    }

    assert.equal(report.providerCalls, 0)
    const files = await manifest(root)
    console.log(JSON.stringify({ ...report, disposableFiles: files.length }, null, 2))
  } finally {
    try {
      await ctx?.fiber.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
}

const isMain = process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) await main()
