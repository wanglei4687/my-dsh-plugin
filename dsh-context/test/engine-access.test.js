import test from 'node:test'
import assert from 'node:assert/strict'
import { createHostAccess } from '../engine/host.js'
import { ownedRecoverableIds, readExactEvent } from '../engine/access.js'
import { search } from '../engine/search.js'

// PORT-05 interface-independence regressions. The plugin-local access facade
// (engine/host.js) separates Host session access and token measurement from the
// read-only domain operations. These tests prove a host-free fixture and a DSH
// access (native session-query + token meter) agree on authorized outputs, and
// that race, owner, fork and Unicode edges fail closed identically.

const LONE_SURROGATE = /(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])/

function makeSession(options = {}) {
  const events = options.events ?? []
  const id = options.id ?? 's1'
  const header = {
    id,
    version: options.version ?? 4,
    cwd: options.cwd ?? '/project',
    isSeeded: options.isSeeded ?? false,
  }
  const inheritedCount = options.inheritedCount ?? 0
  const session = {
    id,
    header,
    get seq() { return events.length },
    surface: { nodes: options.nodes ?? [], contentGeneration: options.generation ?? 0 },
    inheritedEventCount: inheritedCount,
    isOwnSeq(seq) {
      return Number.isSafeInteger(seq) && seq >= inheritedCount && seq < events.length
    },
    eventAt(seq) { return events[seq] },
    deriveEventMessage(event) { return event?.data?.message },
    _events: events,
  }
  return session
}

// A direct-prune replacement: original -> prune marker -> replacement. The
// surface keeps only the replacement.
function pruneFixture({ text = 'ORIGINAL-🙂-中文', id = 's1' } = {}) {
  const session = makeSession({ id })
  const original = { seq: 0, type: 'tool/result', data: { message: { toolCallId: 'call', isError: false, content: [{ type: 'text', text }] } } }
  const marker = { seq: 1, type: 'compaction/prune', data: { shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }
  const replacement = {
    seq: 2, type: 'tool/result',
    data: { message: { toolCallId: 'call', isError: false, content: [{ type: 'text', text: 'pruned' }] } },
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 }, sourceEventSeqs: [0],
  }
  session._events.push(original, marker, replacement)
  session.surface.nodes = [2]
  return { session, originalSeq: 0, original, replacementSeq: 2 }
}

// A minimal native session-query stand-in. searchEvents/traceEvent/traceSession
// throw so any accidental native search path fails loudly.
function nativeService(session, overrides = {}) {
  const base = {
    async readEvent({ sessionId, seq, before = 0, after = 0 }, signal) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      if (sessionId !== session.id) throw new Error('no such session')
      const target = session.eventAt(seq)
      return {
        startSeq: seq - before, endSeq: seq + after,
        events: target ? [target] : [], target,
        session: session.header, inheritedEventCount: session.inheritedEventCount,
      }
    },
    async readSurface(sessionId) {
      if (sessionId !== session.id) throw new Error('no such session')
      return {
        events: session.surface.nodes.map(seq => session.eventAt(seq)).filter(Boolean),
        capturedThroughSeq: session.seq - 1, session: session.header,
      }
    },
    async searchEvents() { throw new Error('search must not call searchEvents') },
    async traceEvent() { throw new Error('search must not call traceEvent') },
    async traceSession() { throw new Error('search must not call traceSession') },
  }
  return { ...base, ...overrides }
}

test('host-free and DSH accesses agree on recoverable ids and exact payloads', async () => {
  const { session, originalSeq, original } = pruneFixture()
  const dsh = createHostAccess(session, { sessionQuery: nativeService(session) })
  const free = createHostAccess(session, {})
  assert.deepEqual([...await ownedRecoverableIds(dsh)], [originalSeq])
  assert.deepEqual([...await ownedRecoverableIds(free)], [originalSeq])
  const nativeRead = await readExactEvent(dsh, originalSeq)
  const freeRead = await readExactEvent(free, originalSeq)
  assert.equal(nativeRead.ok, true)
  assert.equal(freeRead.ok, true)
  assert.deepEqual(nativeRead.event, freeRead.event)
  assert.equal(nativeRead.event, original)
  assert.equal(nativeRead.event.data.message.content[0].text, 'ORIGINAL-🙂-中文')
})

test('token measurement is delegated and fails safe without inventing numbers', () => {
  const { session } = pruneFixture()
  const access = createHostAccess(session, {
    tokenMeter: {
      measure: s => ({ totalTokens: s.seq * 10 }),
      estimateMessage: m => m.content?.[0]?.text?.length ?? 0,
    },
  })
  assert.equal(access.measure().totalTokens, 30)
  assert.equal(access.estimateMessage({ content: [{ text: 'abc' }] }), 3)
  const failing = createHostAccess(session, {
    tokenMeter: {
      measure: () => { throw new Error('meter down') },
      estimateMessage: () => { throw new Error('meter down') },
    },
  })
  assert.equal(failing.measure(), undefined)
  assert.equal(failing.estimateMessage({}), undefined)
})

test('cancellation: pre-aborted and mid-read abort deny without falling back', async () => {
  const { session, originalSeq } = pruneFixture()
  let readCalls = 0
  const service = nativeService(session, {
    readEvent: async (req, signal) => {
      readCalls += 1
      return nativeService(session).readEvent(req, signal)
    },
  })
  const access = createHostAccess(session, { sessionQuery: service })

  const controller = new AbortController()
  controller.abort()
  const pre = await readExactEvent(access, originalSeq, { signal: controller.signal })
  assert.equal(pre.ok, false)
  assert.equal(pre.reason, 'cancelled')
  assert.equal(readCalls, 0, 'pre-aborted read must make zero native readEvent calls')

  const mid = new AbortController()
  const midService = nativeService(session, {
    readEvent: async () => {
      mid.abort()
      throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    },
  })
  const midRead = await readExactEvent(createHostAccess(session, { sessionQuery: midService }), originalSeq, { signal: mid.signal })
  assert.equal(midRead.ok, false)
  assert.equal(midRead.reason, 'cancelled')
})

test('owner denial: an unowned sequence fails closed before any native read', async () => {
  const { session } = pruneFixture()
  let readCalls = 0
  const service = nativeService(session, {
    readEvent: async (req, signal) => {
      readCalls += 1
      return nativeService(session).readEvent(req, signal)
    },
  })
  const access = createHostAccess(session, { sessionQuery: service })
  const denied = await readExactEvent(access, 99)
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'denied')
  assert.equal(readCalls, 0, 'unowned seq must be denied without a native read')
})

test('fork: an inherited parent prefix is never read as own', async () => {
  const parent = makeSession({ id: 'parent' })
  const original = { seq: 0, type: 'tool/result', data: { message: { toolCallId: 'pc', isError: false, content: [{ type: 'text', text: 'PARENT-SECRET-🙂' }] } } }
  const marker = { seq: 1, type: 'compaction/prune', data: { shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } }
  const replacement = {
    seq: 2, type: 'tool/result',
    data: { message: { toolCallId: 'pc', isError: false, content: [{ type: 'text', text: 'p' }] } },
    surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 }, sourceEventSeqs: [0],
  }
  parent._events.push(original, marker, replacement)
  parent.surface.nodes = [2]

  const fork = makeSession({ id: 'fork', isSeeded: true, inheritedCount: parent._events.length, events: parent._events.slice(), nodes: [2] })
  const access = createHostAccess(fork, { sessionQuery: nativeService(fork) })
  assert.deepEqual([...await ownedRecoverableIds(access)], [], 'fork must not recover inherited originals')
  const denied = await readExactEvent(access, 0)
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'denied')
  assert.doesNotMatch(JSON.stringify(denied), /PARENT-SECRET/)
})

test('Unicode: native exact read preserves emoji and CJK byte-for-byte', async () => {
  const text = '中文缓存治理🚀🙂-tail-终'
  const { session, originalSeq } = pruneFixture({ text })
  const read = await readExactEvent(createHostAccess(session, { sessionQuery: nativeService(session) }), originalSeq)
  assert.equal(read.ok, true)
  assert.equal(read.event.data.message.content[0].text, text)
  assert.equal(LONE_SURROGATE.test(read.event.data.message.content[0].text), false)
})

test('freshness: returned session and surface head mismatches fail closed', async () => {
  const { session, originalSeq } = pruneFixture()
  const badSession = nativeService(session, {
    readEvent: async req => ({
      startSeq: req.seq, endSeq: req.seq, events: [session.eventAt(req.seq)],
      target: session.eventAt(req.seq),
      session: { ...session.header, id: 'other' }, inheritedEventCount: session.inheritedEventCount,
    }),
  })
  const read = await readExactEvent(createHostAccess(session, { sessionQuery: badSession }), originalSeq)
  assert.equal(read.ok, false)
  assert.equal(read.reason, 'invalid')

  const badHead = nativeService(session, {
    readSurface: async () => ({
      events: session.surface.nodes.map(seq => session.eventAt(seq)),
      capturedThroughSeq: session.seq, session: session.header,
    }),
  })
  assert.deepEqual([...await ownedRecoverableIds(createHostAccess(session, { sessionQuery: badHead }))], [])
})

test('host access binds StatefulSession methods without losing the receiver', async () => {
  class StatefulSession {
    constructor() {
      this.id = 'stateful'
      this.header = { id: 'stateful', version: 1, cwd: '/stateful', isSeeded: false }
      this.surface = { nodes: [2], contentGeneration: 0 }
      this.inheritedEventCount = 0
      this.events = [
        { seq: 0, type: 'tool/result', data: { message: { toolCallId: 'c0', isError: false, content: [{ type: 'text', text: 'ORIGINAL-🙂' }] } } },
        { seq: 1, type: 'compaction/prune', data: { shadowedRange: { start: 0, end: 0 }, shadowedSeqs: [0] } },
        { seq: 2, type: 'tool/result', data: { message: { toolCallId: 'c0', isError: false, content: [{ type: 'text', text: 'pruned' }] } }, surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 }, sourceEventSeqs: [0] },
      ]
    }
    get seq() { return this.events.length }
    isOwnSeq(seq) { return Number.isSafeInteger(seq) && seq >= this.inheritedEventCount && seq < this.events.length }
    eventAt(seq) { return this.events[seq] }
    deriveEventMessage(event) { return event?.data?.message }
  }
  const session = new StatefulSession()
  const access = createHostAccess(session, { sessionQuery: nativeService(session) })
  assert.deepEqual([...await ownedRecoverableIds(access)], [0])
  const read = await readExactEvent(access, 0)
  assert.equal(read.ok, true)
  assert.equal(read.event.data.message.content[0].text, 'ORIGINAL-🙂')
})

test('host-free and DSH domain search agree and never call the native search path', async () => {
  const session = makeSession({ id: 'search' })
  for (let i = 0; i < 3; i += 1) {
    const event = { seq: i, type: 'tool/result', data: { message: { toolCallId: `c${i}`, isError: false, content: [{ type: 'text', text: `NEEDLE-${i}-🙂-中文` }] } } }
    session._events.push(event)
    session.surface.nodes.push(event.seq)
  }
  const free = search(session, { query: 'NEEDLE-' })
  const dsh = search(createHostAccess(session, { sessionQuery: nativeService(session) }), { query: 'NEEDLE-' })
  assert.equal(free.available, true)
  assert.equal(dsh.available, true)
  assert.deepEqual(
    free.results.map(result => ({ seq: result.seq, kind: result.kind })),
    dsh.results.map(result => ({ seq: result.seq, kind: result.kind })),
  )
  assert.equal(free.results.length, 3)
  assert.equal(dsh.results[0].excerpt, free.results[0].excerpt)
})

test('legacy exact read authorizes ownership before any event read', async () => {
  // Lead reproduction: an unowned sequence and a pre-aborted signal must both
  // fail closed without touching eventAt.
  let reads = 0
  const fixtureEvent = { seq: 0, type: 'tool/result' }
  const session = {
    id: 'fixture', header: { id: 'fixture' }, inheritedEventCount: 1,
    isOwnSeq: () => false,
    eventAt: () => { reads += 1; return fixtureEvent },
  }
  const controller = new AbortController()
  controller.abort()
  const denied = await readExactEvent(createHostAccess(session, {}), 0, { signal: controller.signal })
  assert.equal(denied.ok, false)
  assert.equal(reads, 0, 'an unowned sequence must be denied with zero event reads')

  // An otherwise valid session with an unowned sequence still denies before
  // any event read.
  const owned = makeSession({ id: 'owned' })
  const ownedEvent = owned.eventAt(0)
  let ownedReads = 0
  owned.eventAt = seq => { ownedReads += 1; return ownedEvent }
  owned.isOwnSeq = () => false
  const ownedDenied = await readExactEvent(createHostAccess(owned, {}), 0)
  assert.equal(ownedDenied.ok, false)
  assert.equal(ownedDenied.reason, 'denied')
  assert.equal(ownedReads, 0, 'ownership must be checked before the legacy eventAt read')
})

test('legacy exact read binds the host receiver and validates the returned seq', async () => {
  class LegacySession {
    constructor() {
      this.id = 'legacy'
      this.header = { id: 'legacy', version: 1, cwd: '/legacy', isSeeded: false }
      this.surface = { nodes: [0], contentGeneration: 0 }
      this.inheritedEventCount = 0
      this.events = [{ seq: 0, type: 'tool/result', data: { message: { toolCallId: 'c0', content: [{ type: 'text', text: 'ORIGINAL-🙂' }] } } }]
    }
    get seq() { return this.events.length }
    isOwnSeq(seq) { return Number.isSafeInteger(seq) && seq >= 0 && seq < this.events.length }
    eventAt(seq) { return this.events[seq] }
  }
  const session = new LegacySession()
  const read = await readExactEvent(createHostAccess(session, {}), 0)
  assert.equal(read.ok, true)
  assert.equal(read.event.data.message.content[0].text, 'ORIGINAL-🙂')

  // A mismatched event.seq is invalid, never returned as the requested payload.
  const mismatched = new LegacySession()
  mismatched.events[0].seq = 5
  const bad = await readExactEvent(createHostAccess(mismatched, {}), 0)
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, 'invalid')
})

test('host access identity, revision, surface and head stay live across awaits', () => {
  const { session } = pruneFixture()
  const access = createHostAccess(session, {})
  assert.equal(access.id, 's1')
  assert.equal(access.header.cwd, '/project')
  assert.equal(access.revision, 4)
  assert.deepEqual(access.surface.nodes, [2])
  assert.equal(access.seq, 3)
  // Mutate the live session after the facade was built: every accessor must
  // re-read the current host state, never a snapshot captured at construction.
  session.header = { ...session.header, cwd: '/moved', version: 5 }
  session.surface = { ...session.surface, nodes: [2, 3] }
  session._events.push({ seq: 3, type: 'turn/end' })
  assert.equal(access.header.cwd, '/moved')
  assert.equal(access.revision, 5)
  assert.deepEqual(access.surface.nodes, [2, 3])
  assert.equal(access.seq, 4)
  assert.equal(access.scope()?.cwd, '/moved')
  assert.equal(access.scope()?.version, 5)
})

test('ownedRecoverableIds legacy reader fails closed on cancellation and unowned surface', async () => {
  const { session, originalSeq } = pruneFixture()
  const controller = new AbortController()
  controller.abort()
  let reads = 0
  session.eventAt = seq => { reads += 1; return session._events[seq] }
  const cancelled = await ownedRecoverableIds(createHostAccess(session, {}), { signal: controller.signal })
  assert.deepEqual([...cancelled], [])
  assert.equal(reads, 0, 'a pre-aborted owned enumeration must not touch events')

  // Ownership is re-derived per read inside recoveryIds: an unowned surface
  // yields an empty set without reading an event.
  const unowned = pruneFixture().session
  let unownedReads = 0
  unowned.eventAt = seq => { unownedReads += 1; return unowned._events[seq] }
  unowned.isOwnSeq = () => false
  assert.deepEqual([...await ownedRecoverableIds(createHostAccess(unowned, {}))], [])
  assert.equal(unownedReads, 0, 'an unowned surface must not touch events')
  assert.deepEqual([...await ownedRecoverableIds(createHostAccess(session, {})),], [originalSeq])
})

test('deferred exact read fails closed when the live surface/head advances', async () => {
  // Lead reproduction: a native reader resolves after the same session object
  // has advanced its head and replaced its surface with a new generation and
  // node set. The returned prior event still matches id/seq, so only the ticket
  // revalidation can reject it.
  const { session, originalSeq } = pruneFixture()
  const release = Promise.withResolvers()
  const service = nativeService(session, {
    readEvent: async (req, signal) => {
      await release.promise
      return nativeService(session).readEvent(req, signal)
    },
  })
  const access = createHostAccess(session, { sessionQuery: service })
  const pending = readExactEvent(access, originalSeq)
  session.surface = { ...session.surface, contentGeneration: 1, replaceGeneration: 1, nodes: [5] }
  session._events.push(
    { seq: 3, type: 'turn/end' },
    { seq: 4, type: 'assistant/message' },
    { seq: 5, type: 'assistant/message' },
  )
  release.resolve()
  const read = await pending
  assert.equal(read.ok, false)
  assert.equal(read.reason, 'stale')
})

test('deferred exact read fails closed when ownership is revoked mid-read', async () => {
  const { session, originalSeq } = pruneFixture()
  const release = Promise.withResolvers()
  const service = nativeService(session, {
    readEvent: async (req, signal) => {
      await release.promise
      return nativeService(session).readEvent(req, signal)
    },
  })
  const access = createHostAccess(session, { sessionQuery: service })
  const own = session.isOwnSeq
  const pending = readExactEvent(access, originalSeq)
  session.isOwnSeq = seq => (seq === originalSeq ? false : own(seq))
  release.resolve()
  const read = await pending
  assert.equal(read.ok, false)
  assert.equal(read.reason, 'denied')
})
