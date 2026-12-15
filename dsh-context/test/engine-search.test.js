import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import {
  sessionScope, sameScope, scopeKey, validateReplacement, classifyReplacement,
  visibleLineage, resolveOriginal, openCatalog, scanCatalog, catalogEntries,
  catalogLineage, eventText, isRedactedEvent,
  normalizeBounds, DEFAULT_BOUNDS, MAX_BOUNDS,
} from '../engine/catalog.js'
import {
  search, resolveReference, parseQuery, scoreText, boundedExcerpt,
  normalizeSearchBounds,
} from '../engine/search.js'

const LONE_SURROGATE = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

function makeSession(options = {}) {
  const events = options.events ?? []
  const surfaceState = options.surfaceState ?? { nodes: [], generation: 0 }
  const inheritedCount = options.inheritedCount ?? 0
  const id = options.id ?? 's1'
  const header = {
    id,
    version: options.version ?? 4,
    cwd: options.cwd ?? '/project',
    isSeeded: options.isSeeded ?? false,
    ...(options.origin ? { origin: options.origin } : {}),
    ...(options.parentSession ? { parentSession: options.parentSession } : {}),
    ...(options.agentPreset ? { agentPreset: options.agentPreset } : {}),
    ...(options.profile ? { profile: options.profile } : {}),
  }
  const session = {
    id,
    header,
    get seq() { return events.length },
    surface: {
      get nodes() { return surfaceState.nodes },
      set nodes(value) { surfaceState.nodes = value },
      get contentGeneration() { return surfaceState.generation },
      set contentGeneration(value) { surfaceState.generation = value },
    },
    inheritedEventCount: inheritedCount,
    isOwnSeq(seq) {
      return Number.isSafeInteger(seq) && seq >= inheritedCount && seq < events.length
    },
    eventAt(seq) { return events[seq] },
    deriveEventMessage(event) {
      if (!event) return undefined
      if (event.type === 'user/message' || event.type === 'developer/message') return event.data
      return event.data?.message
    },
    _events: events,
    _surfaceState: surfaceState,
  }
  return session
}

function reopen(session) {
  return makeSession({
    id: session.header.id,
    version: session.header.version,
    cwd: session.header.cwd,
    isSeeded: session.header.isSeeded,
    origin: session.header.origin,
    parentSession: session.header.parentSession,
    agentPreset: session.header.agentPreset,
    profile: session.header.profile,
    inheritedCount: session.inheritedEventCount,
    events: session._events.slice(),
    surfaceState: {
      nodes: session._surfaceState.nodes.slice(),
      generation: session._surfaceState.generation,
    },
  })
}

function cloneWithScope(session, overrides = {}) {
  return makeSession({
    id: overrides.id ?? session.header.id,
    version: overrides.version ?? session.header.version,
    cwd: overrides.cwd ?? session.header.cwd,
    isSeeded: overrides.isSeeded ?? session.header.isSeeded,
    origin: overrides.origin ?? session.header.origin,
    parentSession: overrides.parentSession ?? session.header.parentSession,
    agentPreset: overrides.agentPreset ?? session.header.agentPreset,
    profile: overrides.profile ?? session.header.profile,
    inheritedCount: overrides.inheritedCount ?? session.inheritedEventCount,
    events: session._events.slice(),
    surfaceState: {
      nodes: session._surfaceState.nodes.slice(),
      generation: session._surfaceState.generation,
    },
  })
}

function appendEvent(session, type, data, extra = {}) {
  const seq = session._events.length
  const event = { type, data, seq, ...extra }
  session._events.push(event)
  return event
}

function appendVisibleOriginal(session, text, callId) {
  const event = appendEvent(session, 'tool/result', {
    message: { toolCallId: callId, isError: false, content: [{ type: 'text', text }] },
  })
  session._surfaceState.nodes.push(event.seq)
  return event
}

function replaceSurface(session, startSeq, endSeq, replacementSeq) {
  const nodes = session._surfaceState.nodes
  const startIndex = nodes.indexOf(startSeq)
  const endIndex = nodes.indexOf(endSeq)
  assert.ok(startIndex >= 0 && endIndex >= startIndex, 'replacement surface range must be visible')
  nodes.splice(startIndex, endIndex - startIndex + 1, replacementSeq)
  session._surfaceState.generation++
}

function addPruneReplacement(session, originalSeq, replacementText = 'pruned') {
  const original = session._events[originalSeq]
  const callId = original.data.message.toolCallId
  const marker = appendEvent(session, 'compaction/prune', {
    shadowedSeqs: [originalSeq],
    shadowedRange: { start: originalSeq, end: originalSeq },
  })
  const replacement = appendEvent(session, 'tool/result', {
    message: { toolCallId: callId, content: [{ type: 'text', text: replacementText }] },
  }, {
    surfaceOp: { op: 'replace', startSeq: originalSeq, endSeq: originalSeq },
    sourceEventSeqs: [originalSeq],
  })
  replaceSurface(session, originalSeq, originalSeq, replacement.seq)
  return { marker, replacement }
}

function addSummaryReplacement(session, originals, replacementText = 'summary text') {
  const list = Array.isArray(originals) ? originals : [originals]
  const start = list[0]
  const end = list[list.length - 1]
  const summary = appendEvent(session, 'compaction/summary', {
    shadowedRange: { start, end },
    shadowedSeqs: [...list],
    summary: [{ type: 'text', text: replacementText }],
  })
  const replacement = appendEvent(session, 'user/message', {
    role: 'user',
    content: [{ type: 'text', text: replacementText }],
    source: { kind: 'compact-checkpoint' },
  }, {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: [summary.seq, ...list],
  })
  replaceSurface(session, start, end, replacement.seq)
  return { summary, replacement }
}

function originalText(index) {
  const anchor = `OLD-ANCHOR-${String(index).padStart(2, '0')}-终🙂`
  if (index === 0) {
    return 'x'.repeat(4095) + '🙂' + anchor + '汉'.repeat(300) + 'z'.repeat(100)
  }
  return `head-${index}-汉🙂-` + 'y'.repeat(4200) + anchor + `-tail-${index}-😀` + 'z'.repeat(100)
}

function buildLargeFixture({ fillerBefore = 4500, fillerAfter = 4500 } = {}) {
  const session = makeSession()
  for (let index = 0; index < fillerBefore; index++) {
    appendEvent(session, 'turn/start', { turn: index + 1 })
  }
  const originals = []
  for (let index = 0; index < 65; index++) {
    originals.push(appendVisibleOriginal(session, originalText(index), `call-${index}`))
  }
  const chains = []
  for (const original of originals) {
    const prune = addPruneReplacement(session, original.seq, `pruned-${original.seq}`)
    const summary1 = addSummaryReplacement(session, prune.replacement.seq, `summary-1-${original.seq}`)
    const summary2 = addSummaryReplacement(session, summary1.replacement.seq, `summary-2-${original.seq}`)
    chains.push({
      original: original.seq,
      prune: prune.replacement.seq,
      summary1: summary1.replacement.seq,
      summary2: summary2.replacement.seq,
    })
  }
  for (let index = 0; index < fillerAfter; index++) {
    appendEvent(session, 'turn/start', { turn: 100000 + index })
  }
  return {
    session, originals, chains,
    texts: originals.map(event => event.data.message.content[0].text),
  }
}

function buildSmallFixture(count = 3) {
  const session = makeSession()
  const originals = []
  for (let index = 0; index < count; index++) {
    originals.push(appendVisibleOriginal(
      session,
      `small-${index}-NEEDLE-${index}-🙂-` + 'x'.repeat(120),
      `small-call-${index}`,
    ))
  }
  const replacements = []
  for (const original of originals) {
    replacements.push(addSummaryReplacement(session, original.seq, `visible-summary-${original.seq}`).replacement)
  }
  return { session, originals, replacements }
}

function mountContext(session, options = { mode: 'observe', allowRecovery: true }) {
  const tools = {}
  const services = {}
  const ctx = {
    get: key => services[key],
    provide: (key, value) => { services[key] = value },
    effect: fn => fn(),
    tools: { register(tool) { tools[tool.name] = tool; return () => { delete tools[tool.name] } } },
    on: () => {},
    tokenMeter: { measure: () => ({ totalTokens: 1000 }), estimateMessage: () => 100 },
    llm: { resolveModelInfo: () => ({}) },
  }
  ctx.inject = (deps, fn) => fn({
    effect: ctx.effect,
    sessions: { get: id => id === session.id ? session : null },
    webServer: { register: () => {} },
  })
  apply(ctx, options)
  return { ctx, tools, services }
}

function instrumentReads(session) {
  const original = session.eventAt.bind(session)
  const reads = []
  session.eventAt = seq => {
    reads.push(seq)
    return original(seq)
  }
  return {
    reads,
    restore() { session.eventAt = original },
  }
}

test('E07 pure replacement validation and surrogate-safe excerpts', () => {
  const { session, originals, replacements } = buildSmallFixture(1)
  const original = originals[0]
  const replacement = replacements[0]
  const summary = session._events[session._events.indexOf(replacement) - 1]
  const eventAt = seq => session._events[seq]
  const isOwnSeq = seq => session.isOwnSeq(seq)
  const valid = validateReplacement({ replacement, seq: replacement.seq, eventAt, isOwnSeq })
  assert.equal(valid.ok, true)
  assert.equal(valid.kind, 'summary')
  assert.deepEqual(valid.originals, [original.seq])
  assert.equal(valid.markerSeq, summary.seq)
  assert.equal(classifyReplacement({ replacement, seq: replacement.seq, eventAt, isOwnSeq }).kind, 'summary')

  const missingSource = { ...replacement, sourceEventSeqs: [summary.seq] }
  assert.equal(validateReplacement({ replacement: missingSource, seq: replacement.seq, eventAt, isOwnSeq }).ok, false)
  const foreignMarker = { ...replacement, sourceEventSeqs: [original.seq, 9999] }
  assert.equal(validateReplacement({ replacement: foreignMarker, seq: replacement.seq, eventAt, isOwnSeq }).ok, false)
  assert.equal(validateReplacement({
    replacement, seq: replacement.seq, eventAt, isOwnSeq: seq => seq !== original.seq,
  }).ok, false)

  const text = 'a'.repeat(10) + '🙂' + 'b'.repeat(10)
  const excerpt = boundedExcerpt(text, 10, 7)
  assert.ok(excerpt.length <= 7)
  assert.ok(excerpt.includes('🙂'))
  assert.equal(LONE_SURROGATE.test(excerpt), false)
  for (const size of [1, 2, 3, 4, 5, 6, 7, 12]) {
    const value = boundedExcerpt(text, 10, size)
    assert.ok(value.length <= size, `excerpt ${size}`)
    assert.equal(LONE_SURROGATE.test(value), false, `surrogate ${size}`)
  }
  assert.deepEqual(scoreText('Alpha beta alpha', ['alpha']).score, 2)
  assert.equal(parseQuery('   '), null)
  assert.equal(normalizeSearchBounds({ excerpt: 999999 }).excerpt, MAX_BOUNDS.excerpt)
  assert.equal(normalizeSearchBounds({ results: 1 }).results, 1)
  assert.equal(normalizeBounds({ events: 1 }).events, 1)
})

test('E07 full-log catalog rebuilds nested lineage past 4096 events with resumable bounds', () => {
  const fixture = buildLargeFixture()
  const { session, originals, chains } = fixture
  assert.ok(session.seq > 4096)
  assert.ok(session.seq - originals[originals.length - 1].seq > 4096)

  const state = openCatalog(session)
  assert.ok(state)
  let cursor
  let calls = 0
  let last
  while (!state.complete) {
    last = scanCatalog(state, session, { bounds: { events: 700, results: 64 }, cursor })
    calls++
    assert.ok(calls < 100, 'bounded scan should make progress')
    assert.ok(last.entries.length <= 64)
    if (!last.complete) {
      assert.equal(typeof last.cursor, 'string')
    }
    cursor = last.cursor
  }
  assert.ok(calls > 10)
  assert.equal(last.status, 'complete')
  assert.equal(last.cursor, null)
  assert.equal(state.links.size, 195)
  assert.equal(state.summaries.size, 130)
  assert.equal(state.conflicts.size, 0)
  assert.equal(catalogEntries(state).length, 195)

  for (const chain of chains) {
    const lineage = catalogLineage(state, chain.original)
    assert.equal(lineage.ok, true)
    assert.deepEqual(lineage.chain, [chain.prune, chain.summary1, chain.summary2])
    assert.equal(session._surfaceState.nodes.includes(lineage.root), true)
  }
  const resolved = resolveOriginal(session, originals[40].seq)
  assert.equal(resolved.available, true)
  assert.equal(resolved.record.chain.length, 3)
  assert.equal(eventText(session, resolved.event).text, fixture.texts[40])
  assert.equal(resolveOriginal(session, chains[40].prune).available, false)
})

test('E07 catalog cursors resume after cancellation and enforce work, result, memory, index and time bounds', () => {
  const { session } = buildSmallFixture(3)
  const state = openCatalog(session)
  const first = scanCatalog(state, session, { bounds: { events: 1000, work: 1 } })
  assert.equal(first.status, 'partial')
  assert.equal(first.reason, 'work')
  assert.equal(typeof first.cursor, 'string')
  assert.equal(first.entries.length, 0)
  assert.ok(state.nextSeq < session.seq)
  let cursor = first.cursor
  while (!state.complete) {
    const step = scanCatalog(state, session, { bounds: { events: 1000, work: 1000 }, cursor })
    cursor = step.cursor
  }
  assert.equal(state.links.size, 3)

  const limited = openCatalog(session)
  const oneEntry = []
  cursor = undefined
  while (!limited.complete) {
    const step = scanCatalog(limited, session, {
      bounds: { events: 1000, results: 1 }, cursor,
    })
    assert.ok(step.entries.length <= 1)
    oneEntry.push(...step.entries)
    cursor = step.cursor
  }
  assert.equal(oneEntry.length, 3)
  assert.equal(limited.links.size, 3)

  const memoryState = openCatalog(session)
  const memoryBound = scanCatalog(memoryState, session, { bounds: { events: 1000, memory: 1 } })
  assert.equal(memoryBound.status, 'partial')
  assert.equal(memoryBound.reason, 'memory')
  assert.equal(memoryBound.entries.length, 0)
  assert.equal(typeof memoryBound.cursor, 'string')
  assert.equal(memoryState.links.size, 0)
  const resumed = scanCatalog(memoryState, session, { bounds: { events: 1000 }, cursor: memoryBound.cursor })
  assert.equal(resumed.status, 'complete')

  const indexed = makeSession()
  const a = appendVisibleOriginal(indexed, 'index-a', 'ia')
  const b = appendVisibleOriginal(indexed, 'index-b', 'ib')
  addSummaryReplacement(indexed, [a.seq, b.seq], 'combined')
  const indexState = openCatalog(indexed)
  const indexBound = scanCatalog(indexState, indexed, { bounds: { events: 1000, index: 1 } })
  assert.equal(indexBound.status, 'partial')
  assert.equal(indexBound.reason, 'index')
  assert.equal(indexBound.entries.length, 0)
  assert.equal(typeof indexBound.cursor, 'string')
  const afterIndex = scanCatalog(indexState, indexed, { bounds: { events: 1000, index: 2 }, cursor: indexBound.cursor })
  assert.equal(afterIndex.status, 'complete')
  assert.equal(indexState.links.size, 2)

  let clock = 0
  const timed = openCatalog(session)
  const timeBound = scanCatalog(timed, session, {
    bounds: { events: 1000, timeMs: 10 }, now: () => { clock += 5; return clock },
  })
  assert.equal(timeBound.status, 'partial')
  assert.equal(timeBound.reason, 'time')
  assert.equal(typeof timeBound.cursor, 'string')
  assert.ok(timeBound.scanned.events < session.seq)
  let timeCursor = timeBound.cursor
  while (!timed.complete) {
    const step = scanCatalog(timed, session, { bounds: { events: 1000 }, cursor: timeCursor })
    timeCursor = step.cursor
  }
  assert.equal(timed.links.size, 3)

  const cancelledState = openCatalog(session)
  const controller = new AbortController()
  const originalAt = session.eventAt.bind(session)
  let reads = 0
  session.eventAt = seq => {
    const event = originalAt(seq)
    reads++
    if (reads === 3) controller.abort()
    return event
  }
  const cancelled = scanCatalog(cancelledState, session, {
    bounds: { events: 1000 }, signal: controller.signal,
  })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.reason, 'cancelled')
  assert.equal(typeof cancelled.cursor, 'string')
  assert.equal(reads, 3)
  session.eventAt = originalAt
  let resumeCursor = cancelled.cursor
  while (!cancelledState.complete) {
    const step = scanCatalog(cancelledState, session, {
      bounds: { events: 1000 }, cursor: resumeCursor, signal: new AbortController().signal,
    })
    resumeCursor = step.cursor
  }
  assert.equal(cancelledState.links.size, 3)
})

test('E07 restart recovers 65 nested originals byte-for-byte and finds old anchors', async () => {
  const fixture = buildLargeFixture()
  const reopened = reopen(fixture.session)
  const { tools } = mountContext(reopened)
  assert.equal(tools.context_read !== undefined, true)
  assert.equal(tools.context_search !== undefined, true)
  const beforeSeq = reopened.seq

  for (let index = 0; index < fixture.originals.length; index++) {
    const seq = fixture.originals[index].seq
    let offset = 0
    let text = ''
    let pages = 0
    while (offset !== null) {
      const page = await tools.context_read.execute({ seq, offset }, { agent: { session: reopened } })
      assert.equal(page.available, true, `original ${index} offset ${offset}`)
      assert.ok(page.text.length <= 4096)
      assert.equal(LONE_SURROGATE.test(page.text), false)
      if (index === 0 && pages === 0) assert.equal(page.text.length, 4095)
      text += page.text
      offset = page.next
      pages++
      assert.ok(pages < 10)
    }
    assert.equal(text, fixture.texts[index])
  }
  assert.equal(reopened.seq, beforeSeq)

  const reads = instrumentReads(reopened)
  const searchResult = await tools.context_search.execute({
    query: 'OLD-ANCHOR-57-终🙂',
    bounds: { events: 2048, excerpt: 120 },
  }, { agent: { session: reopened } })
  reads.restore()
  assert.equal(searchResult.available, true)
  assert.ok(searchResult.results.length >= 1)
  const found = searchResult.results.find(result => result.seq === fixture.originals[57].seq)
  assert.ok(found)
  assert.equal(found.kind, 'original')
  assert.match(found.excerpt, /OLD-ANCHOR-57-终🙂/)
  assert.ok(found.excerpt.length <= 120)
  assert.ok(reads.reads.length < 4096, 'search must not replay the whole log')

  const bookmark = found.bookmark
  assert.equal(typeof bookmark, 'string')
  const firstPage = await tools.context_read.execute({
    seq: fixture.originals[57].seq, offset: 0, bookmark,
  }, { agent: { session: reopened } })
  assert.equal(firstPage.available, true)
  assert.equal(firstPage.text, fixture.texts[57].slice(0, firstPage.text.length))

  const all = []
  let cursor
  let pages = 0
  do {
    const page = await tools.context_search.execute({
      query: 'OLD-ANCHOR-',
      cursor,
      bounds: { results: 3, events: 2048 },
    }, { agent: { session: reopened } })
    assert.equal(page.available, true)
    assert.ok(page.results.length <= 3)
    all.push(...page.results)
    cursor = page.next
    pages++
    assert.ok(pages < 100)
  } while (cursor)
  const originalSeqs = new Set(all.filter(result => result.kind === 'original').map(result => result.seq))
  assert.equal(originalSeqs.size, 65)
  for (const original of fixture.originals) assert.ok(originalSeqs.has(original.seq))
})

test('E07 search enforces work, result, excerpt, memory, index, event and time bounds', () => {
  const { session, originals } = buildSmallFixture(4)
  const all = []
  let cursor
  let pages = 0
  do {
    const page = search(session, {
      query: 'NEEDLE-',
      cursor,
      bounds: { results: 1, excerpt: 16 },
    })
    assert.equal(page.available, true)
    assert.ok(page.results.length <= 1)
    for (const result of page.results) {
      assert.ok(result.excerpt.length <= 16)
      assert.equal(LONE_SURROGATE.test(result.excerpt), false)
    }
    all.push(...page.results)
    cursor = page.next
    pages++
    assert.ok(pages < 100)
  } while (cursor)
  assert.equal(new Set(all.map(result => result.seq)).size, originals.length)

  const excerpted = search(session, { query: 'NEEDLE-1', bounds: { excerpt: 12 } })
  assert.ok(excerpted.results.length >= 1)
  assert.ok(excerpted.results[0].excerpt.length <= 12)
  assert.equal(LONE_SURROGATE.test(excerpted.results[0].excerpt), false)

  const workPage = search(session, { query: 'NEEDLE-', bounds: { work: 1 } })
  assert.equal(workPage.status, 'partial')
  assert.equal(workPage.reason, 'work')
  assert.equal(typeof workPage.next, 'string')
  assert.ok(workPage.scanned.items <= 1)

  const indexPage = search(session, { query: 'NEEDLE-', bounds: { index: 1 } })
  assert.equal(indexPage.status, 'partial')
  assert.equal(indexPage.reason, 'index')
  assert.equal(typeof indexPage.next, 'string')
  let indexCursor = indexPage.next
  const indexed = [...indexPage.results]
  let indexPages = 0
  while (indexCursor) {
    const page = search(session, { query: 'NEEDLE-', cursor: indexCursor, bounds: { index: 1 } })
    indexed.push(...page.results)
    indexCursor = page.next
    indexPages++
    assert.ok(indexPages < 100)
  }
  assert.equal(new Set(indexed.map(result => result.seq)).size, originals.length)

  const memoryPage = search(session, { query: 'NEEDLE-', bounds: { memory: 1 } })
  assert.equal(memoryPage.status, 'partial')
  assert.equal(memoryPage.reason, 'memory')
  assert.equal(memoryPage.results.length, 0)
  assert.equal(typeof memoryPage.next, 'string')

  const eventsPage = search(session, { query: 'NEEDLE-', bounds: { events: 1 } })
  assert.equal(eventsPage.status, 'partial')
  assert.equal(eventsPage.reason, 'events')
  assert.equal(typeof eventsPage.next, 'string')

  const clock = { value: 0 }
  const timePage = search(session, {
    query: 'NEEDLE-',
    bounds: { timeMs: 5 },
    now: () => { clock.value += 10; return clock.value },
  })
  assert.equal(timePage.status, 'partial')
  assert.equal(timePage.reason, 'time')
  assert.equal(timePage.results.length, 0)
  assert.equal(typeof timePage.next, 'string')

  const cancelled = search(session, {
    query: 'NEEDLE-', signal: AbortSignal.abort(),
  })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.results.length, 0)
  assert.equal(typeof cancelled.next, 'string')
})

test('E07 search cancellation stops work and resumes from the cursor', () => {
  const { session, originals } = buildSmallFixture(4)
  const controller = new AbortController()
  const originalAt = session.eventAt.bind(session)
  let reads = 0
  session.eventAt = seq => {
    const event = originalAt(seq)
    reads++
    if (reads === 4) controller.abort()
    return event
  }
  const cancelled = search(session, {
    query: 'NEEDLE-', signal: controller.signal,
  })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(reads, 4)
  assert.equal(typeof cancelled.next, 'string')
  session.eventAt = originalAt
  const found = new Set(cancelled.results.map(result => result.seq))
  let cursor = cancelled.next
  let pages = 0
  while (cursor) {
    const page = search(session, { query: 'NEEDLE-', cursor })
    for (const result of page.results) found.add(result.seq)
    cursor = page.next
    pages++
    assert.ok(pages < 50)
  }
  for (const original of originals) assert.ok(found.has(original.seq))
})

test('E08 foreign workspace, profile, fork, child, copied cursor and bookmark are denied without disclosure', () => {
  const { session, originals } = buildSmallFixture(1)
  const originalSeq = originals[0].seq
  const scope = sessionScope(session)
  assert.ok(scope)
  const baseline = search(session, { query: 'NEEDLE-0', expectedScope: scope })
  assert.equal(baseline.available, true)
  assert.ok(baseline.results.length >= 1)
  const bookmark = baseline.results[0].bookmark
  const partial = search(session, { query: 'NEEDLE-', bounds: { work: 1 } })
  assert.equal(partial.status, 'partial')
  const searchCursor = partial.next
  const secret = 'NEEDLE-0'

  const workspace = cloneWithScope(session, { cwd: '/other' })
  const profile = cloneWithScope(session, { agentPreset: 'profile-b' })
  const child = cloneWithScope(session, {
    id: 'child', origin: 'subagent', parentSession: session.header.id,
  })
  const rewind = cloneWithScope(session, {
    id: 'rewind', origin: 'rewind', parentSession: session.header.id,
  })
  const side = cloneWithScope(session, {
    id: 'side', origin: 'side', parentSession: session.header.id,
  })
  for (const [label, foreign] of [
    ['workspace', workspace], ['profile', profile], ['child', child],
    ['rewind', rewind], ['side', side],
  ]) {
    const reads = instrumentReads(foreign)
    const denied = search(foreign, { query: secret, cursor: searchCursor })
    const deniedBookmark = resolveReference(foreign, { seq: originalSeq, bookmark })
    reads.restore()
    assert.equal(denied.available, false, label)
    assert.equal(denied.reason, 'foreign', label)
    assert.equal(denied.results.length, 0, label)
    assert.equal(deniedBookmark.available, false, label)
    assert.equal(deniedBookmark.reason, 'foreign', label)
    assert.equal(reads.reads.length, 0, `${label} reads`)
    assert.doesNotMatch(JSON.stringify([denied, deniedBookmark]), /NEEDLE-0/)
  }

  // An ordinary fork inherits the parent prefix but cannot read it as its own.
  const parent = makeSession({ id: 'parent' })
  const inheritedOriginal = appendVisibleOriginal(parent, 'PARENT-SECRET-🙂-inherited', 'parent-call')
  addSummaryReplacement(parent, inheritedOriginal.seq, 'parent summary')
  const inheritedEvents = parent._events.slice()
  const fork = makeSession({
    id: 'fork',
    isSeeded: true,
    inheritedCount: inheritedEvents.length,
    events: inheritedEvents,
    surfaceState: {
      nodes: parent._surfaceState.nodes.slice(),
      generation: parent._surfaceState.generation,
    },
  })
  const forkOwn = appendVisibleOriginal(fork, 'FORK-OWN-ANCHOR-🙂', 'fork-call')
  const forkReads = instrumentReads(fork)
  const forkSearch = search(fork, { query: 'PARENT-SECRET-🙂-inherited' })
  const forkOwnSearch = search(fork, { query: 'FORK-OWN-ANCHOR-🙂' })
  const forkDenied = resolveReference(fork, inheritedOriginal.seq)
  const forkBookmark = resolveReference(fork, {
    seq: inheritedOriginal.seq,
    bookmark: search(parent, { query: 'PARENT-SECRET-🙂-inherited' }).results[0].bookmark,
  })
  forkReads.restore()
  assert.equal(forkSearch.results.length, 0)
  assert.equal(forkOwnSearch.available, true)
  assert.ok(forkOwnSearch.results.some(result => result.seq === forkOwn.seq))
  assert.equal(forkDenied.available, false)
  assert.equal(forkBookmark.available, false)
  assert.equal(forkBookmark.reason, 'foreign')
  assert.ok(forkReads.reads.every(seq => seq >= fork.inheritedEventCount))
  assert.doesNotMatch(JSON.stringify([forkSearch, forkDenied, forkBookmark]), /PARENT-SECRET/)

  // A copied catalog cursor binds to its own state, scope and log position.
  const parentState = openCatalog(parent)
  const parentFirst = scanCatalog(parentState, parent, { bounds: { events: 1 } })
  assert.equal(typeof parentFirst.cursor, 'string')
  const foreignState = openCatalog(child)
  const foreignScan = scanCatalog(foreignState, child, { cursor: parentFirst.cursor })
  assert.equal(foreignScan.status, 'denied')
  assert.equal(foreignScan.reason, 'foreign')
  assert.equal(foreignScan.entries.length, 0)
  const freshState = openCatalog(parent)
  const copiedScan = scanCatalog(freshState, parent, { cursor: parentFirst.cursor })
  assert.equal(copiedScan.status, 'denied')
  assert.equal(copiedScan.status === 'denied' && copiedScan.reason, 'stale')
  assert.equal(copiedScan.entries.length, 0)

  const tamperedSearch = searchCursor.slice(0, -1) + (searchCursor.endsWith('A') ? 'B' : 'A')
  assert.equal(search(tamperedSearch ? session : session, { query: secret, cursor: tamperedSearch }).available, false)
  const tamperedBookmark = bookmark.slice(0, -1) + (bookmark.endsWith('A') ? 'B' : 'A')
  assert.equal(resolveReference(session, { seq: originalSeq, bookmark: tamperedBookmark }).available, false)
})

test('E08 wrong workspace and tool-level search/bookmark denials preserve existing contracts', async () => {
  const { session, originals } = buildSmallFixture(1)
  const { tools } = mountContext(session)
  assert.equal(tools.context_search !== undefined, true)
  assert.equal(tools.context_read !== undefined, true)
  const agent = { session }
  const baseline = await tools.context_search.execute({ query: 'NEEDLE-0' }, { agent })
  assert.equal(baseline.available, true)
  assert.ok(baseline.results.length >= 1)
  const bookmark = baseline.results[0].bookmark
  const partial = await tools.context_search.execute({
    query: 'NEEDLE-', bounds: { work: 1 },
  }, { agent })
  assert.equal(typeof partial.next, 'string')

  session.header.cwd = '/other'
  const wrongWorkspace = await tools.context_search.execute({ query: 'NEEDLE-0' }, { agent })
  assert.equal(wrongWorkspace.available, false)
  assert.equal(wrongWorkspace.results.length, 0)
  const wrongCursor = await tools.context_search.execute({
    query: 'NEEDLE-', cursor: partial.next,
  }, { agent })
  assert.equal(wrongCursor.available, false)
  const wrongBookmark = await tools.context_read.execute({
    seq: originals[0].seq, offset: 0, bookmark,
  }, { agent })
  assert.deepEqual(wrongBookmark, { available: false })
  assert.doesNotMatch(JSON.stringify([wrongWorkspace, wrongCursor, wrongBookmark]), /NEEDLE-0/)

  const noSession = await tools.context_search.execute({ query: 'NEEDLE-0' }, {})
  assert.deepEqual(noSession, { available: false, results: [], next: null })

  const plain = mountContext(cloneWithScope(session, { cwd: '/project' }), { mode: 'observe' })
  assert.equal(plain.tools.context_read, undefined)
  assert.equal(plain.tools.context_search, undefined)
})

test('E08 deleted, redacted and ambiguous originals expose no content or excerpts', async () => {
  const deletedFixture = buildSmallFixture(1)
  const deletedSession = deletedFixture.session
  const deletedOriginal = deletedFixture.originals[0]
  const deletedSeq = deletedOriginal.seq
  const beforeFind = search(deletedSession, { query: 'NEEDLE-0' })
  assert.ok(beforeFind.results.some(result => result.seq === deletedSeq))
  deletedSession._events[deletedSeq] = undefined
  const deniedSearch = search(deletedSession, { query: 'NEEDLE-0', bounds: { work: 1000, events: 1000 } })
  assert.equal(deniedSearch.results.length, 0)
  assert.ok(deniedSearch.reasons.deleted >= 1)
  const deniedSeq = resolveReference(deletedSession, deletedSeq)
  assert.equal(deniedSeq.available, false)
  assert.equal(deniedSeq.reason, 'deleted')
  assert.doesNotMatch(JSON.stringify([deniedSearch, deniedSeq]), /NEEDLE-0/)
  const { tools: deletedTools } = mountContext(deletedSession)
  const readDeleted = await deletedTools.context_read.execute({
    seq: deletedSeq, offset: 0,
  }, { agent: { session: deletedSession } })
  assert.deepEqual(readDeleted, { available: false })

  const redactedFixture = buildSmallFixture(1)
  const redactedSession = redactedFixture.session
  const redactedOriginal = redactedFixture.originals[0]
  redactedOriginal.data.message.redacted = true
  assert.equal(isRedactedEvent(redactedOriginal), true)
  const redactedSearch = search(redactedSession, { query: 'NEEDLE-0' })
  assert.equal(redactedSearch.results.length, 0)
  assert.ok(redactedSearch.reasons.redacted >= 1)
  const redactedRef = resolveReference(redactedSession, redactedOriginal.seq)
  assert.equal(redactedRef.available, false)
  assert.equal(redactedRef.reason, 'redacted')
  const { tools: redactedTools } = mountContext(redactedSession)
  const readRedacted = await redactedTools.context_read.execute({
    seq: redactedOriginal.seq, offset: 0,
  }, { agent: { session: redactedSession } })
  assert.deepEqual(readRedacted, { available: false })
  assert.doesNotMatch(JSON.stringify([redactedSearch, redactedRef, readRedacted]), /NEEDLE-0/)

  // Two visible replacements claiming the same original are ambiguous.
  const ambiguous = makeSession()
  const original = appendVisibleOriginal(ambiguous, 'AMBIGUOUS-SECRET-🙂', 'ambiguous-call')
  const firstSummary = appendEvent(ambiguous, 'compaction/summary', {
    shadowedRange: { start: original.seq, end: original.seq },
    shadowedSeqs: [original.seq],
    summary: [{ type: 'text', text: 'first summary' }],
  })
  const firstReplacement = appendEvent(ambiguous, 'user/message', {
    role: 'user', content: [{ type: 'text', text: 'first summary' }],
  }, {
    surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
    sourceEventSeqs: [firstSummary.seq, original.seq],
  })
  ambiguous._surfaceState.nodes = [firstReplacement.seq]
  ambiguous._surfaceState.generation++
  const secondSummary = appendEvent(ambiguous, 'compaction/summary', {
    shadowedRange: { start: original.seq, end: original.seq },
    shadowedSeqs: [original.seq],
    summary: [{ type: 'text', text: 'second summary' }],
  })
  const secondReplacement = appendEvent(ambiguous, 'user/message', {
    role: 'user', content: [{ type: 'text', text: 'second summary' }],
  }, {
    surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
    sourceEventSeqs: [secondSummary.seq, original.seq],
  })
  ambiguous._surfaceState.nodes.push(secondReplacement.seq)
  ambiguous._surfaceState.generation++
  const ambiguousSearch = search(ambiguous, { query: 'AMBIGUOUS-SECRET-🙂' })
  assert.equal(ambiguousSearch.results.length, 0)
  const ambiguousRef = resolveReference(ambiguous, original.seq)
  assert.equal(ambiguousRef.available, false)
  assert.equal(ambiguousRef.reason, 'denied')
  assert.doesNotMatch(JSON.stringify([ambiguousSearch, ambiguousRef]), /AMBIGUOUS-SECRET/)
  const lineage = visibleLineage(ambiguous)
  assert.equal(lineage.originals.has(original.seq), false)
  assert.equal(lineage.conflicts.has(original.seq), true)
})

test('E08 stale cursors and bookmarks fail closed and there is no remote search', async () => {
  const { session, replacements } = buildSmallFixture(1)
  const bookmark = search(session, { query: 'NEEDLE-0' }).results[0].bookmark
  const partial = search(session, { query: 'NEEDLE-', bounds: { work: 1 } })
  assert.equal(partial.status, 'partial')
  const staleCursor = partial.next
  addSummaryReplacement(session, replacements[0].seq, 'newest summary')
  const staleSearch = search(session, { query: 'NEEDLE-', cursor: staleCursor })
  assert.equal(staleSearch.available, false)
  assert.equal(staleSearch.reason, 'stale')
  assert.equal(staleSearch.results.length, 0)
  assert.equal(staleSearch.next, null)

  const catalogState = openCatalog(session)
  const catalogPartial = scanCatalog(catalogState, session, { bounds: { events: 1 } })
  assert.equal(typeof catalogPartial.cursor, 'string')
  addSummaryReplacement(session, session._surfaceState.nodes[0], 'newer summary')
  const staleCatalog = scanCatalog(catalogState, session, { cursor: catalogPartial.cursor })
  assert.equal(staleCatalog.status, 'denied')
  assert.equal(staleCatalog.reason, 'stale')
  assert.equal(staleCatalog.entries.length, 0)

  const digestFixture = buildSmallFixture(1)
  const digestSession = digestFixture.session
  const digestOriginal = digestFixture.originals[0]
  const digestBookmark = search(digestSession, { query: 'NEEDLE-0' }).results[0].bookmark
  const originalTextValue = digestOriginal.data.message.content[0].text
  digestOriginal.data.message.content[0].text = originalTextValue + '-changed'
  const staleBookmark = resolveReference(digestSession, {
    seq: digestOriginal.seq, bookmark: digestBookmark,
  })
  assert.equal(staleBookmark.available, false)
  assert.equal(staleBookmark.reason, 'stale')
  assert.doesNotMatch(JSON.stringify(staleBookmark), /NEEDLE-0|changed/)

  const originalFetch = globalThis.fetch
  let fetched = false
  globalThis.fetch = () => { fetched = true; throw Error('remote search is forbidden') }
  try {
    const local = search(digestSession, { query: 'NEEDLE-0' })
    assert.equal(local.available, true)
    const { tools } = mountContext(digestSession)
    const toolSearch = tools.context_search.execute({ query: 'NEEDLE-0' }, {
      agent: { session: digestSession },
    })
    assert.equal((await toolSearch).available, true)
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.equal(fetched, false)
})

test('E08 tool context_read and context_search reject deleted, foreign and unowned references', async () => {
  const fixture = buildSmallFixture(1)
  const { session, originals } = fixture
  const { tools } = mountContext(session)
  const agent = { session }
  const baseline = await tools.context_search.execute({ query: 'NEEDLE-0' }, { agent })
  const bookmark = baseline.results[0].bookmark
  const sessionPartial = search(session, { query: 'NEEDLE-', bounds: { work: 1 } }).next
  const foreign = cloneWithScope(session, { id: 'foreign', cwd: '/other', agentPreset: 'p2' })
  const foreignAgent = { session: foreign }
  const foreignSearch = await tools.context_search.execute({
    query: 'NEEDLE-0', cursor: sessionPartial,
  }, { agent: foreignAgent })
  assert.equal(foreignSearch.available, false)
  assert.equal(foreignSearch.results.length, 0)
  const foreignRead = await tools.context_read.execute({
    seq: originals[0].seq, offset: 0, bookmark,
  }, { agent: foreignAgent })
  assert.deepEqual(foreignRead, { available: false })
  assert.doesNotMatch(JSON.stringify([foreignSearch, foreignRead]), /NEEDLE-0/)

  const nested = await tools.context_read.execute({
    seq: originals[0].seq, offset: 0,
  }, { agent })
  assert.equal(nested.available, true)
  assert.equal(nested.text, originals[0].data.message.content[0].text)
  assert.equal(nested.next, null)
})
