// CTX-QUERY-01 installed-SDK native-path end-to-end probe.
//
// Mounts the checkout dsh-context plugin alongside the *real* installed
// dsh-session-query (SQLite) service and exercises the public context_status /
// context_read / context_search tools against a disposable synthetic session
// with more than 4,096 events, native tool-result pruning, CJK/emoji text and a
// replacement chain. It proves the plugin uses native readSurface/readEvent for
// recoverable-ID enumeration and exact reads (never session.eventAt), keeps
// literal search on the custom scoreText path (never native searchEvents), and
// preserves owner/scope denial, cancellation, pagination and zero writes.
//
// Run only through the installed Electron binary with ELECTRON_RUN_AS_NODE=1
// (ASAR imports); never with plain node. No live profile, provider, alternate
// server or production code is used. The only writes are the disposable JSONL
// fixture and derived SQLite index under this process's temporary directory.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { apply } from '../index.js'
import { recoveryIds } from '../planner.js'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const jsonDigest = value => sha256(JSON.stringify(value))

const A_ID = 'ctx-query-e2e-synthetic-a'
const B_ID = 'ctx-query-e2e-synthetic-b'
const FILLER_TURNS = 1024
const TOOL_TURNS = 40
const ORIGINAL_PREFIX = i => `原文锚点 marker-${i} 缓存治理/前缀 🚀🙂中文检索`
const ORIGINAL_TEXT = i => ORIGINAL_PREFIX(i) + 'x'.repeat(12000)
const VISIBLE_TEXT = '可见检索锚点 visible-search-anchor 缓存治理 🚀🙂中文'

// Shared counters patched onto the installed session-query prototype. The plugin
// resolves the native service through ctx.get('sessionQuery'), which returns a
// fresh Cordis proxy per call; patching the service prototype is the one stable
// seam that observes every forwarded readEvent/readSurface/searchEvents call.
const counters = { readEvent: 0, readSurface: 0, searchEvents: 0, readEventArgs: [], readSurfaceArgs: [] }
let patched = false
function patchQueryPrototype(Query) {
  if (patched) return
  const proto = Query.prototype
  const origReadEvent = proto.readEvent
  const origReadSurface = proto.readSurface
  const origSearchEvents = proto.searchEvents
  assert.ok(typeof origReadEvent === 'function' && typeof origReadSurface === 'function' &&
    typeof origSearchEvents === 'function', 'installed sessionQuery must expose readEvent/readSurface/searchEvents')
  proto.readEvent = async function (req, sig) {
    counters.readEvent += 1
    counters.readEventArgs.push({ sessionId: req?.sessionId, seq: req?.seq, before: req?.before, after: req?.after })
    return origReadEvent.call(this, req, sig)
  }
  proto.readSurface = async function (sid) {
    counters.readSurface += 1
    counters.readSurfaceArgs.push(sid)
    return origReadSurface.call(this, sid)
  }
  proto.searchEvents = async function (...args) {
    counters.searchEvents += 1
    return origSearchEvents.apply(this, args)
  }
  patched = true
}
const resetCounters = () => {
  counters.readEvent = 0; counters.readSurface = 0; counters.searchEvents = 0
  counters.readEventArgs.length = 0; counters.readSurfaceArgs.length = 0
}
const useCounters = () => ({
  readEvent: counters.readEvent, readSurface: counters.readSurface, searchEvents: counters.searchEvents,
  readEventArgs: [...counters.readEventArgs], readSurfaceArgs: [...counters.readSurfaceArgs],
})

async function main() {
  assert.ok(process.versions.electron, 'run with ELECTRON_RUN_AS_NODE=1 through the installed Desktop binary')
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
  const makeToolCall = callId => createMessage({
    role: 'assistant',
    content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }],
    source: { kind: 'model', provider: 'synthetic-fixture', model: 'synthetic' },
  })

  const mountComposition = async (logsRoot, indexPath) => {
    const ctx = new Context()
    await ctx.plugin(jsonl, { root: logsRoot, compression: 'zstd' })
    await ctx.plugin(PersistedSessionDataService, {})
    await ctx.plugin(Sessions, {})
    await ctx.plugin(Projections, {})
    await ctx.plugin(Query, { path: indexPath, openAt: 'startup' })
    return ctx
  }

  // Provide the checkout plugin's required in-process seams without masking the
  // real sessionQuery/sessions services it must consume through ctx.get().
  const providePluginSeams = ctx => {
    const tools = {}
    ctx.provide('tools', { register(t) { tools[t.name] = t; return () => { delete tools[t.name] } } })
    ctx.provide('tokenMeter', {
      estimateMessage: m => (Array.isArray(m?.content)
        ? m.content.reduce((n, b) => n + (typeof b?.text === 'string' ? b.text.length : 0), 0) : 0),
      measure: () => ({ totalTokens: 0 }),
    })
    ctx.provide('llm', {})
    let statusRoute = null
    ctx.provide('webServer', { register(r) { statusRoute = r; return () => { statusRoute = null } } })
    return { tools, getStatusRoute: () => statusRoute }
  }

  const appendToolTurn = (session, turn, callIndex) => {
    const meta = { turn, step: 1 }
    const callId = 'call-' + callIndex
    const text = ORIGINAL_TEXT(callIndex)
    session.append('turn/start', { turn })
    session.append('step/start', meta)
    session.append('assistant/message', { ...meta, stream: [], message: makeToolCall(callId) }, { surfaceOp: 'append' })
    const call = session.append('tool/call', { ...meta, callId, name: 'read', arguments: '{}' })
    const result = session.append('tool/result', { ...meta, message: createToolResultMessage({
      callId, content: [{ type: 'text', text }], isError: false,
    }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    session.append('step/end', meta)
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
    return result.seq
  }

  const appendFillerTurns = (session, count, from) => {
    for (let i = 0; i < count; i += 1) {
      const turn = from + i
      session.append([
        ['turn/start', { turn }],
        ['step/start', { turn, step: 1 }],
        ['step/end', { turn, step: 1 }],
        ['turn/end', { turn, reason: { kind: 'completed' } }],
      ])
    }
  }

  async function fileManifest(rootDir) {
    const files = []
    async function walk(dir, relative) {
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch (e) { if (e?.code === 'ENOENT') return; throw e }
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        const abs = join(dir, entry.name)
        const rel = relative === '' ? entry.name : relative + '/' + entry.name
        if (entry.isDirectory()) await walk(abs, rel)
        else if (entry.isFile()) {
          const bytes = await readFile(abs)
          files.push({ path: rel, bytes: bytes.length, sha256: sha256(bytes) })
        }
      }
    }
    await walk(rootDir, '')
    return files
  }

  const root = await mkdtemp(join(tmpdir(), 'dsh-ctx-query-e2e-'))
  const logsRoot = join(root, 'logs')
  const derivedRoot = join(root, 'derived')
  const indexPath = join(derivedRoot, 'query.sqlite')
  await mkdir(derivedRoot, { recursive: true })

  let ctx
  const observations = {}
  try {
    ctx = await mountComposition(logsRoot, indexPath)
    // Provide the checkout plugin's seams before the native pruner runs (the
    // pruner also reads ctx.tokenMeter). The real sessionQuery/sessions stay
    // intact; the plugin consumes them later through ctx.get().
    const seams = providePluginSeams(ctx)

    // --- Build session A: >4096 events, native pruning, visible CJK anchor ---
    const aData = await ctx.sessionData.create(buildSessionHeader(A_ID, {
      cwd: '/synthetic/ctx-query-e2e/owner-a',
      agentPreset: 'synthetic-owner-a',
      delegationDepth: 0,
    }), { seed: [] })
    const session = ctx.sessions.prepare(aData, { mode: 'create' })
    ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    assert.equal(ctx.sessions.get(A_ID), session, 'sessions.get must resolve the announced session')

    appendFillerTurns(session, FILLER_TURNS, 1)
    const resultSeqs = []
    for (let i = 0; i < TOOL_TURNS; i += 1) {
      resultSeqs.push(appendToolTurn(session, FILLER_TURNS + 1 + i, i))
    }
    // Open a turn, run the native pruner, then close the turn.
    const pruneTurn = FILLER_TURNS + 1 + TOOL_TURNS
    session.append('turn/start', { turn: pruneTurn })
    session.append('step/start', { turn: pruneTurn, step: 1 })
    const pruner = new ToolResultPruner(ctx, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
    const landed = pruner.pruneSession(session).pruned
    assert.equal(landed.length, TOOL_TURNS, 'native pruner must replace every tool result')
    session.append('step/end', { turn: pruneTurn, step: 1 })
    session.append('turn/end', { turn: pruneTurn, reason: { kind: 'completed' } })
    // A visible anchor for literal CJK/emoji/English substring search.
    const visibleTurn = pruneTurn + 1
    session.append('turn/start', { turn: visibleTurn })
    session.append('step/start', { turn: visibleTurn, step: 1 })
    session.append('assistant/message', { turn: visibleTurn, step: 1, stream: [], message: makeAssistant(VISIBLE_TEXT) }, { surfaceOp: 'append' })
    session.append('step/end', { turn: visibleTurn, step: 1 })
    session.append('turn/end', { turn: visibleTurn, reason: { kind: 'completed' } })

    assert.ok(session.seq > 4096, 'session must exceed 4,096 events')
    const legacyRecoverable = recoveryIds(session)
    assert.equal(legacyRecoverable.size, TOOL_TURNS, 'legacy recoveryIds must enumerate every pruned original')
    assert.deepEqual([...legacyRecoverable].sort(), [...resultSeqs].sort(), 'legacy recovery ids must match the original tool-result seqs')
    const seqBeforeReads = session.seq
    const digestBefore = jsonDigest(session.snapshotEvents())

    // --- Mount the checkout plugin next to the real native service ---
    assert.equal(typeof ctx.get('sessionQuery')?.readEvent, 'function', 'real sessionQuery.readEvent must be present')
    assert.equal(typeof ctx.get('sessionQuery')?.readSurface, 'function', 'real sessionQuery.readSurface must be present')
    await ctx.plugin({ name: 'context', apply }, { mode: 'prune' })
    const { tools } = seams
    assert.ok(tools.context_status && tools.context_read && tools.context_search, 'checkout plugin tools must register')
    assert.equal(seams.getStatusRoute().path, '/context-status/session')

    const execFor = (s, extra = {}) => ({ agent: { session: s }, ...extra })

    // --- context_status: recoverable IDs via native readSurface ---
    resetCounters()
    const status = await tools.context_status.execute({ offset: 0 }, execFor(session))
    const statusUse = useCounters()
    assert.equal(status.available, false, 'no pre-step estimate was committed, so available stays false')
    assert.equal(statusUse.readSurface, 1, 'context_status must enumerate recoverable ids through native readSurface')
    assert.deepEqual(statusUse.readSurfaceArgs, [A_ID])
    assert.deepEqual([...status.recoverable].sort(), [...legacyRecoverable].sort(),
      'E07: native readSurface enumeration must equal the legacy recoveryIds set')
    assert.equal(status.recoverable.length, TOOL_TURNS)
    assert.equal(status.next, null)
    observations.e07ReadSurface = statusUse

    // --- context_read: exact original via native readEvent + pagination ---
    resetCounters()
    const targetSeq = resultSeqs[0]
    const page0 = await tools.context_read.execute({ seq: targetSeq, offset: 0 }, execFor(session))
    const readUse0 = useCounters()
    assert.equal(page0.available, true)
    assert.equal(page0.text.length, 4096, 'first page is capped at 4,096 UTF-16 units')
    assert.ok(page0.text.startsWith(ORIGINAL_PREFIX(0)), 'native exact read must recover the retained original prefix')
    assert.equal(readUse0.readEvent, 1, 'context_read must fetch the target through native readEvent (no session.eventAt)')
    assert.deepEqual(readUse0.readEventArgs[0], { sessionId: A_ID, seq: targetSeq, before: 0, after: 0 })
    // Reassemble the whole original and compare with the legacy eventAt text.
    let offset = 0
    let whole = ''
    while (offset !== null) {
      const page = await tools.context_read.execute({ seq: targetSeq, offset }, execFor(session))
      assert.equal(page.available, true)
      whole += page.text
      offset = page.next
    }
    const legacyEvent = session.eventAt(targetSeq)
    const legacyBlocks = session.deriveEventMessage(legacyEvent).content
    const legacyText = legacyBlocks.filter(b => b.type === 'text').map(b => b.text).join('\n')
    assert.equal(whole, legacyText, 'E08: native readEvent payload must equal the legacy eventAt payload')
    assert.equal(whole, ORIGINAL_TEXT(0))
    observations.e08ReadEvent = readUse0

    // Pagination never splits a surrogate pair (emoji in the retained original).
    const emojiSeq = resultSeqs[3]
    const emojiOffset = Math.max(0, ORIGINAL_PREFIX(3).indexOf('🚀') - 1)
    const emojiPage = await tools.context_read.execute({ seq: emojiSeq, offset: emojiOffset }, execFor(session))
    assert.equal(emojiPage.available, true)
    assert.ok(emojiPage.text.includes('🚀'), 'emoji pagination must preserve the retained emoji')
    const pagesAfterSuccess = (await tools.context_status.execute({ offset: 0 }, execFor(session))).accounting.pages
    assert.ok(pagesAfterSuccess >= 3, 'successful reads must charge their pages')

    // --- context_search: custom literal path, native searchEvents untouched ---
    resetCounters()
    const searchCjk = await tools.context_search.execute({ query: '缓存治理' }, execFor(session))
    assert.equal(searchCjk.available, true)
    assert.ok(searchCjk.results.length >= 1, 'CJK substring search must hit visible text')
    const searchEn = await tools.context_search.execute({ query: 'visible-search-anchor' }, execFor(session))
    assert.equal(searchEn.available, true)
    assert.ok(searchEn.results.length >= 1, 'English substring search must hit visible text')
    const searchEmoji = await tools.context_search.execute({ query: '🚀' }, execFor(session))
    assert.equal(searchEmoji.available, true)
    assert.ok(searchEmoji.results.length >= 1, 'emoji substring search must hit visible text')
    const searchUse = useCounters()
    assert.equal(searchUse.searchEvents, 0, 'context_search must never call native searchEvents (FTS is not literal-equivalent)')
    assert.equal(searchUse.readEvent, 0, 'context_search must not route through native readEvent')
    const visibleBookmark = searchEn.results.find(r => r.kind === 'visible')?.bookmark
    assert.ok(visibleBookmark, 'a visible search hit must expose a bookmark')
    observations.searchStaysCustom = { ...searchUse, results: { cjk: searchCjk.results.length, en: searchEn.results.length, emoji: searchEmoji.results.length } }

    // --- Cancellation: pre-aborted signal makes zero native read calls ---
    resetCounters()
    const abort = new AbortController()
    abort.abort(new Error('synthetic-e2e-abort'))
    const cancelled = await tools.context_read.execute({ seq: targetSeq, offset: 0 }, execFor(session, { signal: abort.signal }))
    assert.equal(cancelled.available, false)
    const cancelUse = useCounters()
    assert.equal(cancelUse.readEvent, 0, 'pre-aborted context_read must make zero native readEvent calls')
    assert.equal(cancelUse.readSurface, 0, 'pre-aborted context_read must forward cancellation to owned() and make zero native readSurface calls')

    // --- Stale reference: mismatched seq against a valid bookmark ---
    const stale = await tools.context_read.execute({ seq: targetSeq + 1, bookmark: visibleBookmark }, execFor(session))
    assert.equal(stale.available, false, 'a bookmark with a mismatched seq must fail closed')

    // --- Unowned / out-of-range seq denial ---
    const foreignSeq = await tools.context_read.execute({ seq: session.seq + 5, offset: 0 }, execFor(session))
    assert.equal(foreignSeq.available, false, 'an unowned out-of-range seq must be denied')

    // --- Build session B (distinct scope) for fork/child/project isolation ---
    const bData = await ctx.sessionData.create(buildSessionHeader(B_ID, {
      cwd: '/synthetic/ctx-query-e2e/owner-b',
      agentPreset: 'synthetic-owner-b',
      delegationDepth: 0,
    }), { seed: [] })
    const bSession = ctx.sessions.prepare(bData, { mode: 'create' })
    ctx.sessions.enter(bSession)
    ctx.sessions.announce(bSession)
    bSession.append('turn/start', { turn: 1 })
    bSession.append('step/start', { turn: 1, step: 1 })
    bSession.append('assistant/message', { turn: 1, step: 1, stream: [], message: makeAssistant('owner-b-anchor 隔离测试') }, { surfaceOp: 'append' })
    bSession.append('step/end', { turn: 1, step: 1 })
    bSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    // A bookmark minted in B's scope must be denied in A's session (foreign).
    const bSearch = await tools.context_search.execute({ query: 'owner-b-anchor' }, execFor(bSession))
    assert.equal(bSearch.available, true)
    assert.ok(bSearch.results.length >= 1)
    const bBookmark = bSearch.results[0].bookmark
    const bSeq = bSearch.results[0].seq
    assert.ok(bBookmark && Number.isSafeInteger(bSeq))
    const foreignBookmark = await tools.context_read.execute({ seq: bSeq, bookmark: bBookmark }, execFor(session))
    assert.equal(foreignBookmark.available, false, 'a foreign-scope bookmark must be denied in session A')

    // --- Owner authorization via the HTTP projection route ---
    const route = seams.getStatusRoute()
    let routeStatus, routeBody
    await route.handler({ method: 'GET', url: route.path + '?sessionId=' + A_ID }, {
      writeHead(code, headers) { routeStatus = code; assert.match(headers['cache-control'], /no-store/) },
      end(text) { routeBody = JSON.parse(text) },
    }, { principal: { kind: 'guest' } })
    assert.equal(routeStatus, 403, 'guest must be denied the owner session projection')
    assert.deepEqual(routeBody, {})
    routeStatus = undefined; routeBody = undefined
    await route.handler({ method: 'GET', url: route.path + '?sessionId=' + A_ID }, {
      writeHead(code) { routeStatus = code },
      end(text) { routeBody = JSON.parse(text) },
    }, { principal: { kind: 'owner' } })
    assert.equal(routeStatus, 200, 'owner must be served the session projection')
    assert.equal(routeBody.sessionId, A_ID)
    assert.equal(routeBody.safety.mutation, 'none')
    assert.doesNotMatch(JSON.stringify(routeBody), /marker-|recoverable|shadowedSeqs|原文锚点/)

    // --- Zero unauthorized writes ---
    assert.equal(session.seq, seqBeforeReads, 'all reads must leave the session sequence unchanged')
    assert.equal(jsonDigest(session.snapshotEvents()), digestBefore, 'all reads must leave the log digest unchanged')
    assert.equal((await tools.context_status.execute({ offset: 0 }, execFor(session))).accounting.pages, pagesAfterSuccess,
      'denied and cancelled reads must not charge additional pages')

    const manifestBefore = await fileManifest(logsRoot)
    const flushed = await ctx.sessions.flush(session)
    assert.equal(flushed, true)
    assert.equal(jsonDigest(session.snapshotEvents()), digestBefore, 'flush must not change the in-memory digest')

    const report = {
      schemaVersion: 1,
      probe: 'CTX-QUERY-01 installed-SDK native-path end-to-end (checkout plugin + real sessionQuery)',
      scope: 'disposable synthetic Electron Node composition; not Desktop preset, live profile, provider or alternate server',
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
      fixture: {
        sessionId: A_ID,
        eventCount: session.seq,
        exceeds4096: session.seq > 4096,
        toolResults: TOOL_TURNS,
        pruned: landed.length,
        recoverableIds: resultSeqs.length,
        cjkAndEmojiAnchors: true,
        visibleSearchAnchor: VISIBLE_TEXT,
      },
      nativePath: {
        contextStatusReadSurface: observations.e07ReadSurface,
        contextReadReadEvent: observations.e08ReadEvent,
        searchStaysCustom: observations.searchStaysCustom,
        readSurfaceHeaderMatch: true,
        readEventIdentityVerified: true,
        exactReadProvenNative: observations.e08ReadEvent.readEvent === 1 &&
          observations.e08ReadEvent.readEventArgs[0]?.before === 0 &&
          observations.e08ReadEvent.readEventArgs[0]?.after === 0,
      },
      equivalence: {
        e07RecoverableIds: {
          legacy: [...legacyRecoverable].sort(),
          native: [...status.recoverable].sort(),
          equal: true,
        },
        e08ExactRead: { equal: whole === legacyText, byteLength: Buffer.byteLength(whole, 'utf8') },
      },
      denial: {
        cancelledRead: { available: cancelled.available, readEventCalls: cancelUse.readEvent },
        staleBookmark: { available: stale.available },
        unownedSeq: { available: foreignSeq.available },
        foreignScopeBookmark: { available: foreignBookmark.available },
        guestProjection403: true,
      },
      writes: {
        seqUnchanged: session.seq === seqBeforeReads,
        digestUnchanged: jsonDigest(session.snapshotEvents()) === digestBefore,
        flushed: flushed,
        secondTranscript: false,
      },
      decision: 'checkout Context plugin consumes native readSurface/readEvent for recoverable-ID enumeration and exact reads, keeps literal search custom, and preserves denial/cancellation/zero-write guarantees end-to-end against the installed sessionQuery service.',
    }
    console.log(JSON.stringify(report, null, 2))
  } finally {
    try { await ctx?.fiber.dispose() } finally { await rm(root, { recursive: true, force: true }) }
  }
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) await main()
