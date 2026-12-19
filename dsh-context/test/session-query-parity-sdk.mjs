// CTX-QUERY-01 RC3 characterization of the installed session-query service.
// Disposable synthetic sessions only. Run through the installed Electron binary
// with ELECTRON_RUN_AS_NODE=1; never run with plain node (ASAR imports).
// No live profile, provider, alternate server, candidate writer, or production
// code is used. The only writes are the disposable JSONL fixture and derived
// SQLite index under this process's temporary directory.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { parseQuery, scoreText } from '../engine/search.js'
import { sessionScope, scopeKey } from '../engine/catalog.js'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const jsonDigest = value => sha256(JSON.stringify(value))
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8')

const ORIGINAL_TEXT =
  'parityanchor01 abcount/accountingcd 前缀缓存/缓存治理后缀 emoji🚀marker'
const POSITIVE_QUERY = 'parityanchor01'
const DIVERGENT_QUERIES = ['count/accounting', '缓存/缓存治理', '🚀']
const CURRENT_QUERY = 'currentanchor06'

const A_ID = 'ctx-query-parity-synthetic-a'
const B_ID = 'ctx-query-parity-synthetic-b'
const FILLER_TURNS = 1024
const SPECIAL_TURN = FILLER_TURNS + 1
const FILLER_TURNS_AFTER = 10
const TOTAL_EVENTS = FILLER_TURNS * 4 + 10 + FILLER_TURNS_AFTER * 4

function resetLiveCounter(state) {
  state.snapshotEventsCalls = 0
  state.snapshotArrayLengths.length = 0
  state.snapshotJsonBytes.length = 0
  state.onSnapshot = null
}

function liveCounterUse(state) {
  return {
    snapshotEventsCalls: state.snapshotEventsCalls,
    snapshotArrayLengths: [...state.snapshotArrayLengths],
    snapshotJsonBytes: [...state.snapshotJsonBytes],
  }
}

function installLiveCounter(session) {
  const state = {
    snapshotEventsCalls: 0,
    snapshotArrayLengths: [],
    snapshotJsonBytes: [],
    onSnapshot: null,
  }
  const original = session.snapshotEvents.bind(session)
  Object.defineProperty(session, 'snapshotEvents', {
    configurable: true,
    writable: true,
    value: function snapshotEvents(...args) {
      state.snapshotEventsCalls += 1
      state.onSnapshot?.()
      const events = original(...args)
      state.snapshotArrayLengths.push(events.length)
      state.snapshotJsonBytes.push(jsonBytes(events))
      return events
    },
  })
  return state
}

function instrumentPersistence(persistence) {
  const state = {
    listCalls: 0,
    listSnapshotCounts: [],
    openCalls: 0,
    openAccesses: [],
    readCalls: 0,
    readEventLengths: [],
    readJsonBytes: [],
    closeCalls: 0,
  }
  const hooks = {
    beforeList: null,
    afterList: null,
    beforeOpen: null,
    afterOpen: null,
    beforeRead: null,
    afterRead: null,
    afterClose: null,
  }
  const reset = () => {
    state.listCalls = 0
    state.listSnapshotCounts.length = 0
    state.openCalls = 0
    state.openAccesses.length = 0
    state.readCalls = 0
    state.readEventLengths.length = 0
    state.readJsonBytes.length = 0
    state.closeCalls = 0
  }
  const use = () => ({
    listCalls: state.listCalls,
    listSnapshotCounts: [...state.listSnapshotCounts],
    openCalls: state.openCalls,
    openAccesses: [...state.openAccesses],
    readCalls: state.readCalls,
    readEventLengths: [...state.readEventLengths],
    readJsonBytes: [...state.readJsonBytes],
    closeCalls: state.closeCalls,
  })
  const originalList = persistence.list.bind(persistence)
  const originalOpen = persistence.open.bind(persistence)
  persistence.list = async (...args) => {
    state.listCalls += 1
    hooks.beforeList?.()
    const result = await originalList(...args)
    state.listSnapshotCounts.push(result.length)
    hooks.afterList?.()
    return result
  }
  persistence.open = async (...args) => {
    state.openCalls += 1
    state.openAccesses.push(String(args[1]))
    hooks.beforeOpen?.()
    const handle = await originalOpen(...args)
    hooks.afterOpen?.()
    const originalRead = handle.read.bind(handle)
    const originalClose = handle.close.bind(handle)
    handle.read = async (...readArgs) => {
      state.readCalls += 1
      hooks.beforeRead?.()
      const result = await originalRead(...readArgs)
      state.readEventLengths.push(result.events.length)
      state.readJsonBytes.push(jsonBytes(result.events))
      hooks.afterRead?.()
      return result
    }
    handle.close = async (...closeArgs) => {
      const result = await originalClose(...closeArgs)
      state.closeCalls += 1
      hooks.afterClose?.()
      return result
    }
    return handle
  }
  return { state, hooks, reset, use }
}

async function fileManifest(rootDir) {
  const files = []
  async function walk(dir, relative) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const absolute = join(dir, entry.name)
      const childRelative = relative === '' ? entry.name : relative + '/' + entry.name
      if (entry.isDirectory()) await walk(absolute, childRelative)
      else if (entry.isFile()) {
        const bytes = await readFile(absolute)
        files.push({ path: childRelative, bytes: bytes.length, sha256: sha256(bytes) })
      }
    }
  }
  await walk(rootDir, '')
  return files
}

function summarizeManifest(files) {
  return {
    fileCount: files.length,
    totalBytes: files.reduce((total, file) => total + file.bytes, 0),
    digest: jsonDigest(files),
  }
}

async function captureRejection(promise) {
  let error
  try {
    await promise
  } catch (caught) {
    error = caught
  }
  assert.ok(error, 'the operation must reject')
  return error
}

function assertAbortReason(error, reason) {
  assert.ok(error instanceof Error, 'abort rejection must be an Error')
  assert.equal(error.message, reason.message)
}

async function main() {
  assert.ok(process.versions.electron, 'run with ELECTRON_RUN_AS_NODE=1 through the installed Desktop binary')
  const appRoot = process.env.DSH_APP || '/Applications/DeepSeek Harness.app'
  const sdkRoot = join(appRoot, 'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai')
  const sdk = name => import(pathToFileURL(join(sdkRoot, name, 'lib/index.js')))
  const readPackageVersion = async name =>
    JSON.parse(await readFile(join(sdkRoot, name, 'package.json'), 'utf8')).version
  const sourceDigests = {}
  for (const sourceFile of [
    'dsh-session-query/src/index.ts',
    'dsh-session-query/src/corpus.ts',
    'dsh-session-query/src/cold-read.ts',
    'dsh-session-query/src/tracing.ts',
    'dsh-session-query-sqlite/src/index.ts',
    'dsh-session-query-sqlite/src/query.ts',
    'dsh-session-query-sqlite/src/schema.ts',
  ]) {
    sourceDigests[sourceFile] = sha256(await readFile(join(sdkRoot, sourceFile)))
  }
  const querySource = await readFile(join(sdkRoot, 'dsh-session-query/src/index.ts'), 'utf8')
  const sourceSignatureChecks = {
    readEventHasSignal: /async readEvent\(request: SessionEventReadRequest, signal\?: AbortSignal\)/.test(querySource),
    traceEventHasSignal: /async traceEvent\(request: SessionEventTraceRequest, signal\?: AbortSignal\)/.test(querySource),
    readSurfaceHasSignal: /async readSurface\(sessionId: SessionId, signal/.test(querySource),
    readSurfaceNoSignal: /async readSurface\(sessionId: SessionId\): Promise<SessionSurfaceSnapshot>/.test(querySource),
    readSessionHasSignal: /async readSession\(sessionId: SessionId, signal/.test(querySource),
  }
  assert.deepEqual(sourceSignatureChecks, {
    readEventHasSignal: true,
    traceEventHasSignal: true,
    readSurfaceHasSignal: false,
    readSurfaceNoSignal: true,
    readSessionHasSignal: false,
  })

  const { Context } = await sdk('cordis')
  const jsonl = await sdk('dsh-session-persistence-jsonl')
  const { default: PersistedSessionDataService } = await sdk('dsh-session-data-persisted')
  const { default: Sessions } = await sdk('dsh-session-store')
  const { default: Projections } = await sdk('dsh-session-projection')
  const { default: Query } = await sdk('dsh-session-query-sqlite')
  const { buildSessionHeader } = await sdk('dsh-session')
  const { createMessage } = await sdk('dsh-llm')
  const { extractSessionEventText } = await sdk('dsh-session-query')
  const { getDshRuntimeVersion } = await sdk('dsh-app-boot')
  const runtime = getDshRuntimeVersion()

  const makeMessage = (role, text) => createMessage({
    role,
    content: [{ type: 'text', text }],
    source: role === 'assistant'
      ? { kind: 'model', provider: 'synthetic-fixture', model: 'synthetic' }
      : { kind: 'synthetic-fixture' },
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
  const root = await mkdtemp(join(tmpdir(), 'dsh-ctx-query-parity-'))
  const logsRoot = join(root, 'logs')
  const derivedRoot = join(root, 'derived')
  const indexPath = join(derivedRoot, 'query.sqlite')
  let ctx
  try {
    await mkdir(derivedRoot, { recursive: true })
    ctx = await mountComposition(logsRoot, indexPath)
    assert.equal(ctx.sessions.list().length, 0)

    const aData = await ctx.sessionData.create(buildSessionHeader(A_ID, {
      cwd: '/synthetic/ctx-query/owner-a',
      agentPreset: 'synthetic-owner-a',
      delegationDepth: 0,
    }), { seed: [] })
    const session = ctx.sessions.prepare(aData, { mode: 'create' })
    const liveCounter = installLiveCounter(session)
    ctx.sessions.enter(session)
    ctx.sessions.announce(session)

    for (let turn = 1; turn <= FILLER_TURNS; turn += 1) {
      session.append([
        ['turn/start', { turn }],
        ['step/start', { turn, step: 1 }],
        ['step/end', { turn, step: 1 }],
        ['turn/end', { turn, reason: { kind: 'completed' } }],
      ])
    }
    assert.equal(session.seq, FILLER_TURNS * 4)
    session.append('turn/start', { turn: SPECIAL_TURN })
    session.append('step/start', { turn: SPECIAL_TURN, step: 1 })
    const original = session.append('assistant/message', {
      turn: SPECIAL_TURN, step: 1, stream: [], message: makeMessage('assistant', ORIGINAL_TEXT),
    }, { surfaceOp: 'append' })
    const sibling = session.append('assistant/message', {
      turn: SPECIAL_TURN, step: 1, stream: [], message: makeMessage('assistant', 'siblinganchor04'),
    }, { surfaceOp: 'append' })
    const r1 = session.append('user/message', makeMessage('user', 'replacementanchor02'), {
      surfaceOp: { op: 'replace', startSeq: original.seq, endSeq: original.seq },
      sourceEventSeqs: [original.seq],
    })
    const r2 = session.append('user/message', makeMessage('user', 'nestedanchor03'), {
      surfaceOp: { op: 'replace', startSeq: r1.seq, endSeq: r1.seq },
      sourceEventSeqs: [r1.seq, original.seq],
    })
    const r3 = session.append('user/message', makeMessage('user', 'nestedfinalanchor05'), {
      surfaceOp: { op: 'replace', startSeq: r2.seq, endSeq: sibling.seq },
      sourceEventSeqs: [r2.seq, sibling.seq],
    })
    const r4 = session.append('user/message', makeMessage('user', 'currentanchor06 当前🙂'), {
      surfaceOp: { op: 'replace', startSeq: r3.seq, endSeq: r3.seq },
      sourceEventSeqs: [r3.seq],
    })
    session.append('step/end', { turn: SPECIAL_TURN, step: 1 })
    session.append('turn/end', { turn: SPECIAL_TURN, reason: { kind: 'completed' } })
    for (let index = 1; index <= FILLER_TURNS_AFTER; index += 1) {
      const turn = SPECIAL_TURN + index
      session.append([
        ['turn/start', { turn }],
        ['step/start', { turn, step: 1 }],
        ['step/end', { turn, step: 1 }],
        ['turn/end', { turn, reason: { kind: 'completed' } }],
      ])
    }
    assert.equal(session.seq, TOTAL_EVENTS)
    assert.ok(session.seq > 4096)
    assert.deepEqual([...session.surface.nodes], [r4.seq])
    assert.equal(extractSessionEventText(original), ORIGINAL_TEXT)

    const baseline = {
      seq: session.seq,
      digest: jsonDigest(session.snapshotEvents()),
      snapshotBytes: jsonBytes(session.snapshotEvents()),
      surfaceNodes: [...session.surface.nodes],
    }
    resetLiveCounter(liveCounter)

    const fixture = {
      sessionId: A_ID,
      eventCount: session.seq,
      surfaceNodeCount: session.surface.nodes.length,
      originalAnchorSeq: original.seq,
      siblingAnchorSeq: sibling.seq,
      replacementSeqs: [r1.seq, r2.seq, r3.seq, r4.seq],
      replacementChainLength: 4,
      timeline: `original -> r1 -> r2 -> replace [r2,sibling] with r3 -> r4; final surface node ${r4.seq}`,
      cjkAndEmojiAnchors: true,
      snapshotJsonBytes: baseline.snapshotBytes,
    }

    const searchObservations = []
    const positiveControls = []
    const checkPositive = async (query, expectedSeq, expectedSurface, label) => {
      resetLiveCounter(liveCounter)
      const page = await ctx.sessionQuery.searchEvents({ sessionId: A_ID, query })
      const use = liveCounterUse(liveCounter)
      assert.equal(page.items.length, 1, label)
      const hit = page.items[0]
      assert.equal(hit.sessionId, A_ID)
      assert.equal(hit.seq, expectedSeq)
      assert.equal(hit.surface, expectedSurface)
      assert.equal(typeof hit.snippet, 'string')
      assert.ok(hit.snippet.length > 0)
      assert.ok(hit.snippet.includes(query))
      assert.ok([...hit.snippet].length <= 240)
      assert.equal(page.session.id, A_ID)
      positiveControls.push({
        label,
        query,
        items: page.items.length,
        hit: {
          seq: hit.seq, type: hit.type, surface: hit.surface,
          snippetCodepoints: [...hit.snippet].length,
          snippetDigest: sha256(hit.snippet),
          snippetContainsQuery: hit.snippet.includes(query),
        },
        snapshotEventsCallsDuringSearch: use.snapshotEventsCalls,
        snapshotArrayLengthsDuringSearch: use.snapshotArrayLengths,
      })
      resetLiveCounter(liveCounter)
    }

    await checkPositive(POSITIVE_QUERY, original.seq, 'shadowed', 'exact-token-original')
    await checkPositive(CURRENT_QUERY, r4.seq, 'current', 'exact-token-current-surface')

    for (const query of DIVERGENT_QUERIES) {
      resetLiveCounter(liveCounter)
      const page = await ctx.sessionQuery.searchEvents({ sessionId: A_ID, query })
      const use = liveCounterUse(liveCounter)
      const parsed = parseQuery(query)
      assert.ok(parsed)
      assert.equal(parsed.terms.length, 1)
      const scored = scoreText(ORIGINAL_TEXT, parsed.terms)
      assert.equal(page.items.length, 0, `native FTS must miss ${query}`)
      assert.equal(scored.matched, true, `scoreText must match ${query}`)
      assert.ok(scored.score >= 1)
      searchObservations.push({
        query,
        nativeSearchItems: page.items.length,
        scoreText: { matched: scored.matched, score: scored.score, index: scored.index },
        sameDocumentText: extractSessionEventText(original) === ORIGINAL_TEXT,
        snapshotEventsCallsDuringSearch: use.snapshotEventsCalls,
        snapshotArrayLengthsDuringSearch: use.snapshotArrayLengths,
      })
      resetLiveCounter(liveCounter)
    }

    const readEvent = await (async () => {
      resetLiveCounter(liveCounter)
      const result = await ctx.sessionQuery.readEvent({
        sessionId: A_ID, seq: original.seq, before: 2, after: 3,
      })
      const use = liveCounterUse(liveCounter)
      assert.equal(result.startSeq, original.seq - 2)
      assert.equal(result.endSeq, original.seq + 3)
      assert.equal(result.events.length, 6)
      for (let offset = 0; offset < result.events.length; offset += 1) {
        const seq = result.startSeq + offset
        assert.equal(result.events[offset].seq, seq)
        assert.equal(jsonDigest(result.events[offset]), jsonDigest(session.eventAt(seq)))
      }
      assert.equal(result.target.seq, original.seq)
      assert.equal(jsonDigest(result.target), jsonDigest(session.eventAt(original.seq)))
      assert.equal(jsonDigest(result.session), jsonDigest(session.header))
      assert.equal(result.inheritedEventCount, session.inheritedEventCount)
      return { result, use }
    })()

    const surface = await (async () => {
      resetLiveCounter(liveCounter)
      const result = await ctx.sessionQuery.readSurface(A_ID)
      const use = liveCounterUse(liveCounter)
      assert.deepEqual(result.events.map(event => event.seq), [...session.surface.nodes])
      assert.equal(result.capturedThroughSeq, session.seq - 1)
      assert.equal(jsonDigest(result.session), jsonDigest(session.header))
      for (const event of result.events) {
        assert.equal(jsonDigest(event), jsonDigest(session.eventAt(event.seq)))
      }
      return { result, use }
    })()

    const traceOriginal = await (async () => {
      resetLiveCounter(liveCounter)
      const result = await ctx.sessionQuery.traceEvent({ sessionId: A_ID, seq: original.seq })
      const use = liveCounterUse(liveCounter)
      assert.equal(result.target.seq, original.seq)
      assert.equal(result.target.surface, 'shadowed')
      assert.equal(result.replacedBy, r1.seq)
      assert.deepEqual(result.replacementChain, [r1.seq, r2.seq, r3.seq, r4.seq])
      assert.deepEqual(result.replacedEventSeqs, [])
      assert.deepEqual(result.sourceEventSeqs, [])
      assert.deepEqual(result.derivedEventSeqs, [r1.seq, r2.seq])
      assert.equal(jsonDigest(result.session), jsonDigest(session.header))
      return { result, use }
    })()

    const traceRange = await (async () => {
      resetLiveCounter(liveCounter)
      const result = await ctx.sessionQuery.traceEvent({ sessionId: A_ID, seq: r3.seq })
      const use = liveCounterUse(liveCounter)
      assert.equal(result.target.seq, r3.seq)
      assert.equal(result.target.surface, 'shadowed')
      assert.equal(result.replacedBy, r4.seq)
      assert.deepEqual(result.replacementChain, [r4.seq])
      assert.deepEqual(result.replacedEventSeqs, [r2.seq, sibling.seq])
      assert.deepEqual(result.sourceEventSeqs, [r2.seq, sibling.seq])
      assert.deepEqual(result.derivedEventSeqs, [r4.seq])
      return { result, use }
    })()

    const traceCurrent = await (async () => {
      resetLiveCounter(liveCounter)
      const result = await ctx.sessionQuery.traceEvent({ sessionId: A_ID, seq: r4.seq })
      const use = liveCounterUse(liveCounter)
      assert.equal(result.target.surface, 'current')
      assert.equal(result.replacedBy, undefined)
      assert.deepEqual(result.replacementChain, [])
      assert.deepEqual(result.replacedEventSeqs, [r3.seq])
      assert.deepEqual(result.sourceEventSeqs, [r3.seq])
      assert.deepEqual(result.derivedEventSeqs, [])
      return { result, use }
    })()

    resetLiveCounter(liveCounter)
    const lineage = await ctx.sessionQuery.traceSession(A_ID)
    const lineageUse = liveCounterUse(liveCounter)
    assert.equal(lineage.complete, true)
    assert.equal(lineage.ancestors.length, 0)
    assert.equal(lineage.descendants.length, 0)
    assert.equal(lineage.target.header.id, A_ID)
    assert.equal(lineage.root.header.id, A_ID)
    assert.equal(lineageUse.snapshotEventsCalls, 0)

    const liveExpectedUses = [readEvent.use, surface.use, traceOriginal.use, traceRange.use, traceCurrent.use]
    for (const use of liveExpectedUses) {
      assert.equal(use.snapshotEventsCalls, 1)
      assert.deepEqual(use.snapshotArrayLengths, [session.seq])
      assert.deepEqual(use.snapshotJsonBytes, [baseline.snapshotBytes])
    }

    const liveCancellation = []
    {
      resetLiveCounter(liveCounter)
      const reason = new Error('synthetic-live-pre-abort')
      const controller = new AbortController()
      controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      assertAbortReason(error, reason)
      const use = liveCounterUse(liveCounter)
      assert.equal(use.snapshotEventsCalls, 0)
      liveCancellation.push({
        label: 'readEvent-live-pre-aborted', rejected: true,
        errorMessage: error.message, snapshotEventsCalls: use.snapshotEventsCalls,
      })
    }
    {
      resetLiveCounter(liveCounter)
      const reason = new Error('synthetic-live-abort-during-snapshot')
      const controller = new AbortController()
      liveCounter.onSnapshot = () => controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      assertAbortReason(error, reason)
      const use = liveCounterUse(liveCounter)
      assert.equal(use.snapshotEventsCalls, 1)
      assert.deepEqual(use.snapshotArrayLengths, [session.seq])
      liveCancellation.push({
        label: 'readEvent-live-abort-inside-synchronous-snapshot', rejected: true,
        errorMessage: error.message, snapshotEventsCalls: use.snapshotEventsCalls,
        snapshotArrayLengths: use.snapshotArrayLengths,
      })
      resetLiveCounter(liveCounter)
    }
    {
      resetLiveCounter(liveCounter)
      const controller = new AbortController()
      controller.abort(new Error('synthetic-live-search-pre-abort'))
      const error = await captureRejection(
        ctx.sessionQuery.searchEvents({ sessionId: A_ID, query: POSITIVE_QUERY }, { signal: controller.signal }))
      assert.equal(error?.code, 'SESSION_QUERY_ABORTED')
      const use = liveCounterUse(liveCounter)
      assert.equal(use.snapshotEventsCalls, 0)
      liveCancellation.push({
        label: 'searchEvents-pre-aborted', rejected: true,
        errorCode: error.code, errorMessage: error.message,
        snapshotEventsCalls: use.snapshotEventsCalls,
      })
      resetLiveCounter(liveCounter)
    }

    const liveAfter = jsonDigest(session.snapshotEvents())
    assert.equal(session.seq, baseline.seq)
    assert.equal(liveAfter, baseline.digest)

    const bData = await ctx.sessionData.create(buildSessionHeader(B_ID, {
      cwd: '/synthetic/ctx-query/owner-b',
      agentPreset: 'synthetic-owner-b',
      delegationDepth: 0,
    }), { seed: [] })
    const bSession = ctx.sessions.prepare(bData, { mode: 'create' })
    ctx.sessions.enter(bSession)
    ctx.sessions.announce(bSession)
    bSession.append('turn/start', { turn: 1 })
    bSession.append('step/start', { turn: 1, step: 1 })
    const bEvent = bSession.append('assistant/message', {
      turn: 1, step: 1, stream: [],
      message: makeMessage('assistant', 'ownerbauthorityanchor'),
    }, { surfaceOp: 'append' })
    bSession.append('step/end', { turn: 1, step: 1 })
    bSession.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const scopeA = sessionScope(session)
    const scopeB = sessionScope(bSession)
    assert.ok(scopeA && scopeB)
    assert.notEqual(scopeKey(scopeA), scopeKey(scopeB))
    const foreignRead = await ctx.sessionQuery.readEvent({ sessionId: B_ID, seq: bEvent.seq })
    assert.equal(foreignRead.session.id, B_ID)
    assert.equal(foreignRead.target.seq, bEvent.seq)
    assert.equal(jsonDigest(foreignRead.target), jsonDigest(bSession.eventAt(bEvent.seq)))
    const foreignSearch = await ctx.sessionQuery.searchEvents({
      sessionId: B_ID, query: 'ownerbauthorityanchor',
    })
    assert.equal(foreignSearch.items.length, 1)
    const authorization = {
      syntheticDistinctScopes: {
        ownerA: { cwd: '/synthetic/ctx-query/owner-a', agentPreset: 'synthetic-owner-a', scopeKeyDigest: sha256(scopeKey(scopeA)) },
        ownerB: { cwd: '/synthetic/ctx-query/owner-b', agentPreset: 'synthetic-owner-b', scopeKeyDigest: sha256(scopeKey(scopeB)) },
        scopeKeysDiffer: true,
      },
      nativeSessionQuery: {
        requestFieldsPassed: ['sessionId', 'seq'],
        callerOrOwnerFieldExists: false,
        foreignReadSucceeded: true,
        returnedSessionId: foreignRead.session.id,
        targetSeq: foreignRead.target.seq,
        payloadMatchesTarget: true,
        foreignSearchItems: foreignSearch.items.length,
        observedBoundary: 'sessionId is a data selector; the native service does not authorize the caller',
      },
      contextScopeLayer: {
        exercisedHere: false,
        note: 'Existing Context E08 scope/tool denial behavior is untouched and separate; this probe passes no Context scope into the native API.',
      },
    }

    const flushed = await ctx.sessions.flush(session)
    assert.equal(flushed, true)
    assert.equal(jsonDigest(session.snapshotEvents()), baseline.digest)
    const seqAfterLiveReads = session.seq
    await ctx.fiber.dispose()
    ctx = undefined

    const manifestBefore = await fileManifest(logsRoot)
    ctx = await mountComposition(logsRoot, indexPath)
    assert.equal(ctx.sessions.list().length, 0)
    const persistence = instrumentPersistence(ctx.sessionPersistence)

    persistence.reset()
    const completeRead = await ctx.sessionQuery.readSession(A_ID)
    const completeReadUse = persistence.use()
    assert.equal(completeRead.events.length, TOTAL_EVENTS)
    assert.equal(jsonDigest(completeRead.events), baseline.digest)
    assert.equal(completeReadUse.listCalls, 1)
    assert.equal(completeReadUse.openCalls, 1)
    assert.equal(completeReadUse.readCalls, 1)
    assert.equal(completeReadUse.closeCalls, 1)
    assert.deepEqual(completeReadUse.readEventLengths, [TOTAL_EVENTS])
    persistence.reset()

    const persistedReadEvent = await (async () => {
      const result = await ctx.sessionQuery.readEvent({
        sessionId: A_ID, seq: original.seq, before: 2, after: 3,
      })
      return { result, use: persistence.use() }
    })()
    assert.deepEqual(persistedReadEvent.result, readEvent.result)
    assert.equal(persistedReadEvent.use.listCalls, 1)
    assert.equal(persistedReadEvent.use.openCalls, 1)
    assert.equal(persistedReadEvent.use.readCalls, 1)
    assert.equal(persistedReadEvent.use.closeCalls, 1)
    assert.deepEqual(persistedReadEvent.use.readEventLengths, [TOTAL_EVENTS])
    persistence.reset()

    const persistedSurface = await (async () => {
      const result = await ctx.sessionQuery.readSurface(A_ID)
      return { result, use: persistence.use() }
    })()
    assert.deepEqual(persistedSurface.result, surface.result)
    assert.equal(persistedSurface.use.listCalls, 1)
    assert.equal(persistedSurface.use.openCalls, 1)
    assert.equal(persistedSurface.use.readCalls, 1)
    assert.equal(persistedSurface.use.closeCalls, 1)
    assert.deepEqual(persistedSurface.use.readEventLengths, [TOTAL_EVENTS])
    persistence.reset()

    const persistedTraceOriginal = await (async () => {
      const result = await ctx.sessionQuery.traceEvent({ sessionId: A_ID, seq: original.seq })
      return { result, use: persistence.use() }
    })()
    assert.deepEqual(persistedTraceOriginal.result, traceOriginal.result)
    assert.equal(persistedTraceOriginal.use.listCalls, 1)
    assert.equal(persistedTraceOriginal.use.openCalls, 1)
    assert.equal(persistedTraceOriginal.use.readCalls, 1)
    assert.equal(persistedTraceOriginal.use.closeCalls, 1)
    assert.deepEqual(persistedTraceOriginal.use.readEventLengths, [TOTAL_EVENTS])
    persistence.reset()

    const persistedTraceRange = await (async () => {
      const result = await ctx.sessionQuery.traceEvent({ sessionId: A_ID, seq: r3.seq })
      return { result, use: persistence.use() }
    })()
    assert.deepEqual(persistedTraceRange.result, traceRange.result)
    assert.equal(persistedTraceRange.use.listCalls, 1)
    assert.equal(persistedTraceRange.use.openCalls, 1)
    assert.equal(persistedTraceRange.use.readCalls, 1)
    assert.equal(persistedTraceRange.use.closeCalls, 1)
    assert.deepEqual(persistedTraceRange.use.readEventLengths, [TOTAL_EVENTS])
    persistence.reset()

    const persistedTraceCurrent = await (async () => {
      const result = await ctx.sessionQuery.traceEvent({ sessionId: A_ID, seq: r4.seq })
      return { result, use: persistence.use() }
    })()
    assert.deepEqual(persistedTraceCurrent.result, traceCurrent.result)
    assert.equal(persistedTraceCurrent.use.listCalls, 1)
    assert.equal(persistedTraceCurrent.use.openCalls, 1)
    assert.equal(persistedTraceCurrent.use.readCalls, 1)
    assert.equal(persistedTraceCurrent.use.closeCalls, 1)
    assert.deepEqual(persistedTraceCurrent.use.readEventLengths, [TOTAL_EVENTS])
    persistence.reset()

    const persistedCancellation = []
    {
      const reason = new Error('synthetic-persisted-pre-abort')
      const controller = new AbortController()
      controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      assertAbortReason(error, reason)
      const use = persistence.use()
      assert.equal(use.listCalls, 0)
      assert.equal(use.openCalls, 0)
      persistedCancellation.push({
        label: 'readEvent-persisted-pre-aborted', rejected: true, errorMessage: error.message, use,
      })
    }
    persistence.reset()
    {
      const reason = new Error('synthetic-persisted-abort-after-list')
      const controller = new AbortController()
      persistence.hooks.afterList = () => controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      persistence.hooks.afterList = null
      assertAbortReason(error, reason)
      const use = persistence.use()
      assert.equal(use.listCalls, 1)
      assert.equal(use.openCalls, 0)
      assert.equal(use.readCalls, 0)
      persistedCancellation.push({
        label: 'readEvent-persisted-abort-after-list', rejected: true, errorMessage: error.message, use,
      })
    }
    persistence.reset()
    {
      const reason = new Error('synthetic-persisted-abort-at-open')
      const controller = new AbortController()
      persistence.hooks.beforeOpen = () => controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      persistence.hooks.beforeOpen = null
      assertAbortReason(error, reason)
      const use = persistence.use()
      assert.equal(use.listCalls, 1)
      assert.equal(use.openCalls, 1)
      assert.equal(use.readCalls, 0)
      assert.equal(use.closeCalls, 0)
      persistedCancellation.push({
        label: 'readEvent-persisted-abort-at-open', rejected: true, errorMessage: error.message, use,
      })
    }
    persistence.reset()
    {
      const reason = new Error('synthetic-persisted-abort-before-read')
      const controller = new AbortController()
      persistence.hooks.beforeRead = () => controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      persistence.hooks.beforeRead = null
      assertAbortReason(error, reason)
      const use = persistence.use()
      assert.equal(use.listCalls, 1)
      assert.equal(use.openCalls, 1)
      assert.equal(use.readCalls, 1)
      assert.deepEqual(use.readEventLengths, [])
      assert.equal(use.closeCalls, 1)
      persistedCancellation.push({
        label: 'readEvent-persisted-abort-before-read', rejected: true, errorMessage: error.message, use,
      })
    }
    persistence.reset()
    {
      const reason = new Error('synthetic-persisted-abort-after-read')
      const controller = new AbortController()
      persistence.hooks.afterRead = () => controller.abort(reason)
      const error = await captureRejection(
        ctx.sessionQuery.readEvent({ sessionId: A_ID, seq: original.seq }, controller.signal))
      persistence.hooks.afterRead = null
      assertAbortReason(error, reason)
      const use = persistence.use()
      assert.equal(use.listCalls, 1)
      assert.equal(use.openCalls, 1)
      assert.equal(use.readCalls, 1)
      assert.deepEqual(use.readEventLengths, [TOTAL_EVENTS])
      assert.equal(use.closeCalls, 1)
      persistedCancellation.push({
        label: 'readEvent-persisted-abort-after-complete-read', rejected: true,
        errorMessage: error.message, use,
      })
    }
    persistence.reset()

    const persistedSearch = []
    for (const query of [POSITIVE_QUERY, CURRENT_QUERY, ...DIVERGENT_QUERIES]) {
      const page = await ctx.sessionQuery.searchEvents({ sessionId: A_ID, query })
      persistedSearch.push({ query, items: page.items.length })
      if (query === POSITIVE_QUERY) assert.equal(page.items.length, 1)
      else if (query === CURRENT_QUERY) assert.equal(page.items.length, 1)
      else assert.equal(page.items.length, 0)
    }

    const manifestAfter = await fileManifest(logsRoot)
    assert.deepEqual(manifestAfter, manifestBefore)
    const derivedFiles = await fileManifest(derivedRoot)
    assert.ok(derivedFiles.some(file => file.path === 'query.sqlite'),
      'the disposable SQLite index must be created under the temporary derived path')
    assert.ok(!derivedFiles.some(file => file.path.includes('session.v4') || file.path.includes('logs')))

    const measurements = (label, use, returned) => ({
      label,
      returned,
      snapshotOrRead: use,
    })
    const persistedMeasurements = {
      readEvent: measurements('readEvent', persistedReadEvent.use, {
        startSeq: persistedReadEvent.result.startSeq,
        endSeq: persistedReadEvent.result.endSeq,
        eventCount: persistedReadEvent.result.events.length,
        targetSeq: persistedReadEvent.result.target.seq,
        returnedJsonBytes: jsonBytes(persistedReadEvent.result),
      }),
      readSurface: measurements('readSurface', persistedSurface.use, {
        capturedThroughSeq: persistedSurface.result.capturedThroughSeq,
        eventCount: persistedSurface.result.events.length,
        eventSeqs: persistedSurface.result.events.map(event => event.seq),
        returnedJsonBytes: jsonBytes(persistedSurface.result),
      }),
      traceEventOriginal: measurements('traceEvent(original)',
        persistedTraceOriginal.use, {
          targetSeq: persistedTraceOriginal.result.target.seq,
          replacementChainLength: persistedTraceOriginal.result.replacementChain.length,
          returnedJsonBytes: jsonBytes(persistedTraceOriginal.result),
        }),
      traceEventRange: measurements('traceEvent(range replacement)',
        persistedTraceRange.use, {
          targetSeq: persistedTraceRange.result.target.seq,
          replacedEventSeqCount: persistedTraceRange.result.replacedEventSeqs.length,
          returnedJsonBytes: jsonBytes(persistedTraceRange.result),
        }),
      traceEventCurrent: measurements('traceEvent(current)',
        persistedTraceCurrent.use, {
          targetSeq: persistedTraceCurrent.result.target.seq,
          replacementChainLength: persistedTraceCurrent.result.replacementChain.length,
          returnedJsonBytes: jsonBytes(persistedTraceCurrent.result),
        }),
    }
    const liveMeasurements = {
      readEvent: {
        returned: {
          startSeq: readEvent.result.startSeq, endSeq: readEvent.result.endSeq,
          eventCount: readEvent.result.events.length, targetSeq: readEvent.result.target.seq,
          returnedJsonBytes: jsonBytes(readEvent.result),
        },
        snapshot: readEvent.use,
      },
      readSurface: {
        returned: {
          capturedThroughSeq: surface.result.capturedThroughSeq,
          eventCount: surface.result.events.length,
          eventSeqs: surface.result.events.map(event => event.seq),
          returnedJsonBytes: jsonBytes(surface.result),
        },
        snapshot: surface.use,
      },
      traceEventOriginal: {
        returned: {
          targetSeq: traceOriginal.result.target.seq,
          replacementChainLength: traceOriginal.result.replacementChain.length,
          returnedJsonBytes: jsonBytes(traceOriginal.result),
        },
        snapshot: traceOriginal.use,
      },
      traceEventRange: {
        returned: {
          targetSeq: traceRange.result.target.seq,
          replacedEventSeqCount: traceRange.result.replacedEventSeqs.length,
          returnedJsonBytes: jsonBytes(traceRange.result),
        },
        snapshot: traceRange.use,
      },
      traceEventCurrent: {
        returned: {
          targetSeq: traceCurrent.result.target.seq,
          replacementChainLength: traceCurrent.result.replacementChain.length,
          returnedJsonBytes: jsonBytes(traceCurrent.result),
        },
        snapshot: traceCurrent.use,
      },
    }

    const report = {
      schemaVersion: 1,
      probe: 'CTX-QUERY-01 RC3 installed session-query characterization (pending independent review)',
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
      },
      sourceDigests,
      sourceSignatureChecks,
      providerCalls: 0,
      liveProfileAccess: false,
      fixture,
      search: {
        documentTextExtractedByInstalledSdk: true,
        positiveControls,
        divergences: searchObservations,
        persistedDivergences: persistedSearch.filter(entry =>
          DIVERGENT_QUERIES.includes(entry.query)),
        persistedPositiveControls: persistedSearch.filter(entry =>
          entry.query === POSITIVE_QUERY || entry.query === CURRENT_QUERY),
      },
      liveExactReads: liveMeasurements,
      persistedExactReads: persistedMeasurements,
      persistedBaselineReadSession: {
        eventCount: completeRead.events.length,
        use: completeReadUse,
      },
      cancellation: {
        apiSupportFromInstalledSource: {
          signalParameter: [
            'observeSession(options.signal)', 'searchSessions(exec.signal)', 'searchEvents(exec.signal)',
            'listSessions(signal)', 'filterSessions(filters, signal)', 'readTitle(sessionId, signal)',
            'readTitleSnapshot(sessionId, signal)', 'readTitleSnapshots(sessionIds, signal)',
            'traceSession(sessionId, signal)', 'traceEvent(request, signal)', 'readEvent(request, signal)',
          ],
          noSignalParameter: ['readSession(sessionId)', 'listEvents(sessionId)',
            'filterEvents(sessionId, filters)', 'readSurface(sessionId)'],
          searchAbortError: 'SESSION_QUERY_ABORTED',
          exactReadAbort: 'the caller signal reason is thrown; cancellation is checked at source-load boundaries, not by aborting the synchronous clone',
        },
        live: liveCancellation,
        persisted: persistedCancellation,
      },
      authorization,
      sourceIntegrity: {
        live: {
          seqBefore: baseline.seq,
          seqAfter: seqAfterLiveReads,
          digestBefore: baseline.digest,
          digestAfter: liveAfter,
          unchanged: liveAfter === baseline.digest && seqAfterLiveReads === baseline.seq,
        },
        persisted: {
          manifestBefore: summarizeManifest(manifestBefore),
          manifestAfter: summarizeManifest(manifestAfter),
          unchanged: JSON.stringify(manifestBefore) === JSON.stringify(manifestAfter),
          derivedIndexInsideDisposableRoot: true,
          derivedIndexFileCount: derivedFiles.length,
        },
        retainedSecondTranscript: false,
        note: 'Each exact read materializes an ephemeral whole-log snapshot (live snapshot array or persisted handle read) then returns only the modeled window/surface/trace. No returned file or retained second transcript; SQLite state is derived and lives only under the temporary directory.',
      },
      traceSession: {
        complete: lineage.complete,
        ancestorCount: lineage.ancestors.length,
        descendantCount: lineage.descendants.length,
        snapshotEventsCalls: lineageUse.snapshotEventsCalls,
      },
      decision: 'Characterization only, pending independent review: full production migration remains NO-GO. Installed searchEvents is FTS-tokenized and not literal-substring equivalent to Context scoreText for all three tested forms; each exact read materializes a whole-log snapshot sized above 4096 events; the native service has no caller-permission layer.',
    }
    console.log(JSON.stringify(report, null, 2))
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
