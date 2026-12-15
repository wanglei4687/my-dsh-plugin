// Disposable stock negative control for active-store persistence replay.
// Run only through the installed Electron runtime with a disposable temp root.
// No live profile, no provider call, no candidate writer, no private patching.
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeSync } from 'node:fs'

/** Classify a reopened authoritative log against expected replacement evidence. */
export function classifyReplay({ beforeSurface, afterSurface, observedSurface,
  expectedReplacementDigests, observedReplacementDigests }) {
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
  const expectedSeqs = Object.keys(expectedReplacementDigests)
  const allReplacementDigestsMatch = expectedSeqs.length > 0 &&
    expectedSeqs.every(seq => observedReplacementDigests[seq] === expectedReplacementDigests[seq])
  const noReplacementPresent = expectedSeqs.every(seq =>
    observedReplacementDigests[seq] === undefined)
  if (same(observedSurface, afterSurface) && allReplacementDigestsMatch) return 'Durable'
  if (same(observedSurface, beforeSurface) && noReplacementPresent) return 'Absent'
  return 'Uncertain'
}

const sdkRoot = join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai')
const sdk = name => import(pathToFileURL(join(sdkRoot, name, 'lib/index.js')))
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function loadWorkload() {
  const fixture = JSON.parse(await readFile(
    new URL('./fixtures/native-workload.json', import.meta.url)))
  assert.equal(fixture.turns, 3)
  assert.equal(fixture.charactersPerTurn, 12000)
  assert.equal(fixture.selectedIndex, 0)
  assert.deepEqual(fixture.protectedIndices, [1, 2])
  return fixture
}

let syntheticAdapterCalls = 0

async function createActiveContext(root) {
  const { Context } = await sdk('cordis')
  const { default: Llm, LlmAdapter } = await sdk('dsh-llm')
  const { default: Persistence } = await sdk('dsh-session-data-persisted')
  const { default: Sessions } = await sdk('dsh-session-store')
  const jsonl = await sdk('dsh-session-persistence-jsonl')
  const { default: Projections } = await sdk('dsh-session-projection')
  const { default: SystemPrompt } = await sdk('dsh-system-prompt')
  const { default: Tools } = await sdk('dsh-tools')
  const nativeTools = await sdk('dsh-tool-registry-native')
  const { default: Agents } = await sdk('dsh-agent')
  const { default: AgentLoop } = await sdk('dsh-agent-loop')
  const { default: Meter } = await sdk('dsh-token-meter')
  const { BasicCompactionEngine } = await sdk('dsh-compaction-basic')
  const { createMessage } = await sdk('dsh-llm')
  const ctx = new Context()
  await ctx.plugin(jsonl, { root, compression: 'zstd' })
  for (const [plugin, config] of [
    [Llm, {}], [Persistence, {}], [Sessions, {}], [Projections, {}], [SystemPrompt, {}],
    [Tools, {}], [nativeTools, {}], [Agents, {}], [AgentLoop, {}], [Meter, {}]
  ]) await ctx.plugin(plugin, config)
  class FixtureAdapter extends LlmAdapter {
    async resolveModel(provider, model) {
      return { provider, id: model, name: model, context: { contextWindow: 100000 } }
    }
    async * stream() {
      syntheticAdapterCalls += 1
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'unused fixture answer' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['fixture'], new FixtureAdapter())
  return { ctx, createMessage, BasicCompactionEngine }
}

function appendTranscript(session, createMessage, workload) {
  const refs = []
  for (let turn = 1; turn <= workload.turns; turn++) {
    session.append('turn/start', { turn })
    session.append('step/start', { turn, step: 1 })
    refs.push(session.append('assistant/message', {
      turn, step: 1, stream: [],
      message: createMessage({
        role: 'assistant',
        content: [{ type: 'text',
          text: (workload.anchor + '-' + turn + ' ').padEnd(workload.charactersPerTurn, 'x') }],
        source: { kind: 'model', provider: 'fixture', model: 'deterministic' }
      })
    }, { surfaceOp: 'append' }).seq)
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  session.append('turn/start', { turn: workload.turns + 1 })
  return refs
}

async function createSeededAgent(composition, id, workload) {
  const { ctx, createMessage } = composition
  const handle = await ctx.agents.create({
    sessionId: id,
    agentOptions: { provider: 'fixture', model: 'synthetic' }
  })
  const agent = handle.agent
  const session = agent.session
  assert.equal(ctx.sessions.get(id), session, 'active SessionStore must own the session')
  const refs = appendTranscript(session, createMessage, workload)
  const beforeSurface = [...session.surface.nodes]
  const originals = Object.fromEntries(refs.map(seq => [seq, digest(session.eventAt(seq))]))
  const baselineEventCount = session.seq
  const baselineFlush = await ctx.sessions.flush(session)
  assert.equal(baselineFlush, true, 'active SessionStore flush must reach persistence')
  return { handle, agent, session, refs, beforeSurface, originals, baselineEventCount,
    baselineFlush }
}

async function runCompaction(composition, agent, refs) {
  const { ctx, BasicCompactionEngine } = composition
  class Probe extends BasicCompactionEngine {
    async summarize() {
      return {
        summary: [{ type: 'text', text: 'Synthetic checkpoint.' }],
        provider: 'fixture', model: 'deterministic'
      }
    }
  }
  const engine = new Probe(ctx, { auto: false })
  const beforeEventCount = agent.session.seq
  const beforeSurface = [...agent.session.surface.nodes]
  const result = await engine.compactRegion(refs[0], refs[0], agent,
    new AbortController().signal)
  const afterSurface = [...agent.session.surface.nodes]
  const newEvents = agent.session.snapshotEvents(beforeEventCount)
  const replacement = newEvents.find(event => event.surfaceOp?.op === 'replace')
  assert.ok(replacement, 'scoped replacement surface event must be committed')
  assert.equal(result.shadowedRange.start, refs[0])
  assert.equal(result.shadowedRange.end, refs[0])
  const expectedReplacementDigests = {
    [String(replacement.seq)]: digest(replacement)
  }
  return {
    engine: 'BasicCompactionEngine subclass with deterministic summarize hook',
    beforeEventCount, beforeSurface, afterSurface,
    replacementSeq: replacement.seq,
    expectedReplacementDigests,
    newEvents: newEvents.map(event => ({ seq: event.seq, type: event.type,
      digest: digest(event) })),
    result
  }
}

async function readStoredLog(root, id) {
  const { Context } = await sdk('cordis')
  const jsonl = await sdk('dsh-session-persistence-jsonl')
  const { default: Persistence } = await sdk('dsh-session-data-persisted')
  const { foldSurface } = await sdk('dsh-session-store')
  const ctx = new Context()
  let data
  try {
    await ctx.plugin(jsonl, { root, compression: 'zstd' })
    await ctx.plugin(Persistence, {})
    // Read-only open: never appends interrupted-turn closers or repairs.
    data = await ctx.sessionData.open(id, { mode: 'read' })
    const storedEvents = data.snapshotEvents(0, data.persistedEventCount)
    const surface = foldSurface(storedEvents).nodes
    const eventDigests = {}
    for (const event of storedEvents) eventDigests[String(event.seq)] = digest(event)
    return {
      surface,
      persistedEventCount: data.persistedEventCount,
      inMemoryUnstoredEventCount: data.seq - data.persistedEventCount,
      events: storedEvents.map(event => ({ seq: event.seq, type: event.type })),
      eventDigests
    }
  } finally {
    try { await data?.close() } finally { await ctx.fiber.dispose() }
  }
}

function runChild(args) {
  const output = execFileSync(process.execPath,
    [fileURLToPath(import.meta.url), ...args],
    { timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
  return JSON.parse(output.toString('utf8'))
}

function observeDigests(observed) {
  return observed.eventDigests
}

async function reopenObserved(root, id) {
  const sameProcess = await readStoredLog(root, id)
  const crossProcess = runChild(['--reopen', root, id])
  return { sameProcess, crossProcess }
}

function classifyObserved({ beforeSurface, afterSurface, expectedReplacementDigests,
  observed }) {
  const classification = classifyReplay({
    beforeSurface, afterSurface, observedSurface: observed.surface,
    expectedReplacementDigests,
    observedReplacementDigests: observeDigests(observed)
  })
  return classification
}

function assertOriginalsAndTail({ beforeSurface, afterSurface, originals,
  refs, observed, expectReplacement }) {
  const rewrittenSurface = expectReplacement ? afterSurface : beforeSurface
  assert.deepEqual(observed.surface, rewrittenSurface)
  // Protected tail is positional on the surface: all nodes after the replaced node.
  assert.deepEqual(observed.surface.slice(1), beforeSurface.slice(1))
  for (const seq of refs) {
    assert.equal(observeDigests(observed)[String(seq)], originals[String(seq)],
      `original event at seq ${seq} must be unchanged in the reopened log`)
  }
}

function assertNoCompactionEvents(observed) {
  assert.equal(observed.events.some(event => event.type.startsWith('compaction/')), false)
  assert.equal(observed.events.some(event => event.type === 'user/message'), false)
}

async function runManualCase(root, workload, report) {
  const id = 'n0-manual-flush'
  const caseRoot = join(root, 'manual')
  const composition = await createActiveContext(caseRoot)
  const seeded = await createSeededAgent(composition, id, workload)
  assert.equal(seeded.originals[String(seeded.refs[0])],
    digest(seeded.session.eventAt(seeded.refs[0])))
  const compaction = await runCompaction(composition, seeded.agent, seeded.refs)
  assert.equal(compaction.afterSurface.length, seeded.beforeSurface.length)
  assert.notEqual(compaction.afterSurface[0], seeded.beforeSurface[0])
  assert.deepEqual(compaction.afterSurface.slice(1), seeded.beforeSurface.slice(1))
  const explicitFlush = await composition.ctx.sessions.flush(seeded.agent.session)
  assert.equal(explicitFlush, true)
  const liveOriginals = Object.fromEntries(seeded.refs.map(seq =>
    [String(seq), digest(seeded.session.eventAt(seq))]))
  assert.deepEqual(liveOriginals, seeded.originals)
  await composition.ctx.fiber.dispose()
  const reopened = await reopenObserved(caseRoot, id)
  const sameClassification = classifyObserved({
    beforeSurface: seeded.beforeSurface, afterSurface: compaction.afterSurface,
    expectedReplacementDigests: compaction.expectedReplacementDigests,
    observed: reopened.sameProcess
  })
  const crossClassification = classifyObserved({
    beforeSurface: seeded.beforeSurface, afterSurface: compaction.afterSurface,
    expectedReplacementDigests: compaction.expectedReplacementDigests,
    observed: reopened.crossProcess
  })
  assert.equal(sameClassification, 'Durable')
  assert.equal(crossClassification, 'Durable')
  for (const observed of [reopened.sameProcess, reopened.crossProcess]) {
    assertOriginalsAndTail({ beforeSurface: seeded.beforeSurface,
      afterSurface: compaction.afterSurface, originals: seeded.originals,
      refs: seeded.refs, observed, expectReplacement: true })
  }
  assert.equal(reopened.sameProcess.persistedEventCount,
    reopened.crossProcess.persistedEventCount)
  report.cases.push({
    id: 'manual-store-flush',
    exercised: true,
    classification: 'Durable',
    evidence: {
      storeOwned: true,
      sessionStoreFlushCallbacks: seeded.baselineFlush && explicitFlush,
      explicitStoreFlush: explicitFlush,
      beforeSurface: seeded.beforeSurface,
      afterSurfaceInMemory: compaction.afterSurface,
      replacementSeq: compaction.replacementSeq,
      expectedReplacementDigests: compaction.expectedReplacementDigests,
      originals: seeded.originals,
      newEvents: compaction.newEvents,
      sameProcessReopen: { classification: sameClassification,
        surface: reopened.sameProcess.surface,
        persistedEventCount: reopened.sameProcess.persistedEventCount,
        eventDigests: reopened.sameProcess.eventDigests },
      crossProcessReopen: { classification: crossClassification,
        surface: reopened.crossProcess.surface,
        persistedEventCount: reopened.crossProcess.persistedEventCount,
        eventDigests: reopened.crossProcess.eventDigests },
      originalsUnchanged: true,
      protectedTailUnchanged: true
    }
  })
}

async function runAutomaticCase(root, workload, report) {
  const id = 'n0-automatic-no-explicit-flush'
  const caseRoot = join(root, 'automatic')
  const composition = await createActiveContext(caseRoot)
  const seeded = await createSeededAgent(composition, id, workload)
  const compaction = await runCompaction(composition, seeded.agent, seeded.refs)
  assert.equal(compaction.afterSurface.length, seeded.beforeSurface.length)
  assert.notEqual(compaction.afterSurface[0], seeded.beforeSurface[0])
  assert.deepEqual(compaction.afterSurface.slice(1), seeded.beforeSurface.slice(1))
  // Deliberately no ctx.sessions.flush / sessionData.flush / persistence.flush.
  await composition.ctx.fiber.dispose()
  const reopened = await reopenObserved(caseRoot, id)
  const sameClassification = classifyObserved({
    beforeSurface: seeded.beforeSurface, afterSurface: compaction.afterSurface,
    expectedReplacementDigests: compaction.expectedReplacementDigests,
    observed: reopened.sameProcess
  })
  const crossClassification = classifyObserved({
    beforeSurface: seeded.beforeSurface, afterSurface: compaction.afterSurface,
    expectedReplacementDigests: compaction.expectedReplacementDigests,
    observed: reopened.crossProcess
  })
  assert.equal(sameClassification, crossClassification)
  assert.ok(['Durable', 'Absent'].includes(sameClassification),
    'automatic replay must classify Committed-not-durable or Durable from the reopened log')
  for (const observed of [reopened.sameProcess, reopened.crossProcess]) {
    assertOriginalsAndTail({ beforeSurface: seeded.beforeSurface,
      afterSurface: compaction.afterSurface, originals: seeded.originals,
      refs: seeded.refs, observed, expectReplacement: sameClassification === 'Durable' })
  }
  assert.equal(reopened.sameProcess.persistedEventCount,
    reopened.crossProcess.persistedEventCount)
  report.cases.push({
    id: 'automatic-no-explicit-flush',
    exercised: true,
    classification: sameClassification,
    committedInMemory: true,
    explicitStoreFlush: false,
    evidence: {
      storeOwned: true,
      beforeSurface: seeded.beforeSurface,
      afterSurfaceInMemory: compaction.afterSurface,
      replacementSeq: compaction.replacementSeq,
      expectedReplacementDigests: compaction.expectedReplacementDigests,
      originals: seeded.originals,
      newEvents: compaction.newEvents,
      sameProcessReopen: { classification: sameClassification,
        surface: reopened.sameProcess.surface,
        persistedEventCount: reopened.sameProcess.persistedEventCount,
        eventDigests: reopened.sameProcess.eventDigests },
      crossProcessReopen: { classification: crossClassification,
        surface: reopened.crossProcess.surface,
        persistedEventCount: reopened.crossProcess.persistedEventCount,
        eventDigests: reopened.crossProcess.eventDigests },
      originalsUnchanged: true,
      protectedTailUnchanged: true,
      classificationBasis: 'reopened authoritative log after orderly context disposal; no explicit flush was called'
    }
  })
}

async function runInterruptedCase(root, workload, report, flushAfter) {
  const label = flushAfter ? 'after-store-flush' : 'before-flush'
  const id = 'n0-interrupted-' + label
  const caseRoot = join(root, 'interrupted-' + label)
  const payload = runChild(['--interrupt', caseRoot, id,
    JSON.stringify({ flushAfter, workload })])
  assert.equal(payload.storeOwned, true)
  assert.equal(payload.inMemoryCommitted, true)
  assert.equal(payload.beforeSurface.length, payload.afterSurface.length)
  assert.notEqual(payload.afterSurface[0], payload.beforeSurface[0])
  assert.deepEqual(payload.afterSurface.slice(1), payload.beforeSurface.slice(1))
  assert.deepEqual(payload.liveOriginals, payload.originals)
  const observedSame = await readStoredLog(caseRoot, id)
  const observedCross = runChild(['--reopen', caseRoot, id])
  const sameClassification = classifyObserved({
    beforeSurface: payload.beforeSurface, afterSurface: payload.afterSurface,
    expectedReplacementDigests: payload.expectedReplacementDigests,
    observed: observedSame
  })
  const crossClassification = classifyObserved({
    beforeSurface: payload.beforeSurface, afterSurface: payload.afterSurface,
    expectedReplacementDigests: payload.expectedReplacementDigests,
    observed: observedCross
  })
  const expected = flushAfter ? 'Durable' : 'Absent'
  assert.equal(sameClassification, expected)
  assert.equal(crossClassification, expected)
  for (const observed of [observedSame, observedCross]) {
    assertOriginalsAndTail({ beforeSurface: payload.beforeSurface,
      afterSurface: payload.afterSurface, originals: payload.originals,
      refs: payload.refs, observed, expectReplacement: flushAfter })
    if (!flushAfter) assertNoCompactionEvents(observed)
  }
  assert.equal(observedSame.persistedEventCount, observedCross.persistedEventCount)
  report.cases.push({
    id: 'interrupted-' + label,
    exercised: true,
    classification: expected,
    interruptMechanism: 'child process exits immediately without context disposal; reopened read-only in two other processes',
    explicitStoreFlushBeforeInterrupt: flushAfter,
    evidence: {
      storeOwned: true,
      inMemoryCommitted: payload.inMemoryCommitted,
      beforeSurface: payload.beforeSurface,
      afterSurfaceInMemory: payload.afterSurface,
      replacementSeq: payload.replacementSeq,
      expectedReplacementDigests: payload.expectedReplacementDigests,
      originals: payload.originals,
      newEvents: payload.newEvents,
      storeFlushBeforeExit: payload.storeFlushResult,
      sameProcessReopen: { classification: sameClassification,
        surface: observedSame.surface,
        persistedEventCount: observedSame.persistedEventCount,
        eventDigests: observedSame.eventDigests },
      crossProcessReopen: { classification: crossClassification,
        surface: observedCross.surface,
        persistedEventCount: observedCross.persistedEventCount,
        eventDigests: observedCross.eventDigests },
      originalsUnchanged: true,
      protectedTailUnchanged: true
    }
  })
}

function interruptedPayload({ seeded, compaction, flushAfter, storeFlushResult }) {
  return {
    storeOwned: true,
    inMemoryCommitted: true,
    beforeSurface: seeded.beforeSurface,
    afterSurface: compaction.afterSurface,
    replacementSeq: compaction.replacementSeq,
    expectedReplacementDigests: compaction.expectedReplacementDigests,
    originals: seeded.originals,
    refs: seeded.refs,
    newEvents: compaction.newEvents,
    liveOriginals: Object.fromEntries(seeded.refs.map(seq =>
      [String(seq), digest(seeded.session.eventAt(seq))])),
    flushAfter,
    storeFlushResult
  }
}

async function interruptChild(root, id, options) {
  const workload = options.workload
  const composition = await createActiveContext(root)
  const seeded = await createSeededAgent(composition, id, workload)
  const compaction = await runCompaction(composition, seeded.agent, seeded.refs)
  let storeFlushResult = null
  if (options.flushAfter) {
    storeFlushResult = await composition.ctx.sessions.flush(seeded.agent.session)
  }
  const payload = interruptedPayload({ seeded, compaction, flushAfter: options.flushAfter,
    storeFlushResult })
  // Exit without disposing the context and without waiting for persistence timers.
  writeSync(1, JSON.stringify(payload) + '\n')
  process.exit(0)
}

async function reopenChild(root, id) {
  const observed = await readStoredLog(root, id)
  writeSync(1, JSON.stringify(observed) + '\n')
  process.exit(0)
}

async function main(rootArg, idArg, optionsArg) {
  const mode = process.argv[2]
  if (mode === '--reopen') {
    await reopenChild(rootArg, idArg)
    return
  }
  if (mode === '--interrupt') {
    await interruptChild(rootArg, idArg, JSON.parse(optionsArg))
    return
  }
  const workload = await loadWorkload()
  const { getDshRuntimeVersion } = await sdk('dsh-app-boot')
  const sdkDigests = {}
  for (const name of ['dsh-session-store', 'dsh-session-data-persisted',
    'dsh-session-persistence-jsonl', 'dsh-compaction-basic']) {
    sdkDigests[name] = createHash('sha256')
      .update(await readFile(join(sdkRoot, name, 'lib/index.js'))).digest('hex')
  }
  const report = {
    schemaVersion: 1,
    scope: 'disposable active-store composition (installed RC2 public SDK; not Desktop preset)',
    runtime: getDshRuntimeVersion(),
    node: process.version,
    workloadFixture: 'native-workload.json',
    fixtureVersion: workload.version,
    seed: workload.seed,
    fixtureDigest: digest(workload),
    selectedIndex: workload.selectedIndex,
    protectedIndices: workload.protectedIndices,
    sdkDigests,
    providerCalls: 0,
    syntheticAdapterCalls: 0,
    candidateGuard: 'blocked: no supported public pre-commit guard verified',
    ownership: {
      status: 'active-store',
      detail: 'Session created through ctx.agents.create with jsonl persistence, PersistedSessionDataService (ctx.sessionData), SessionStore (ctx.sessions), Projections, Meter and AgentLoop mounted; ctx.sessions.get(id) equals agent.session; baseline/manual durability uses ctx.sessions.flush.',
      directDataHandleUsages: 0
    },
    cases: []
  }
  const root = await mkdtemp(join(tmpdir(), 'dsh-native-persistence-'))
  try {
    await runManualCase(root, workload, report)
    await runAutomaticCase(root, workload, report)
    await runInterruptedCase(root, workload, report, false)
    await runInterruptedCase(root, workload, report, true)
    report.cases.push({
      id: 'flush-fault',
      exercised: false,
      classification: 'not-exercised',
      reason: 'Installed RC2 public compaction/session/persistence APIs expose no fault-injection seam for forcing a flush failure or interrupting inside flush; reproducing one would require monkey-patching private internals. Post-commit cancellation is not treated as clean rollback.'
    })
    report.syntheticAdapterCalls = syntheticAdapterCalls
    assert.equal(report.syntheticAdapterCalls, 0)
    report.decision = 'N3 remains blocked: no supported public pre-commit guard was verified here.'
    console.log(JSON.stringify(report, null, 2))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const isMain = process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) await main(process.argv[3], process.argv[4], process.argv[5])
