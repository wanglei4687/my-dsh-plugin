// Explicit stock negative control. Run with installed Electron; never loads a live profile.
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const base = join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai')
const sdk = name => import(pathToFileURL(join(base, name, 'lib/index.js')))
const fixture = JSON.parse(await readFile(new URL('./fixtures/native-workload.json', import.meta.url)))
const { Context } = await sdk('cordis')
const { getDshRuntimeVersion } = await sdk('dsh-app-boot')
const jsonl = await sdk('dsh-session-persistence-jsonl')
const { PersistedSessionDataService } = await sdk('dsh-session-data-persisted')
const { Session } = await sdk('dsh-session-store')
const { buildSessionHeader } = await sdk('dsh-session')
const { createMessage } = await sdk('dsh-llm')
const { default: Registry } = await sdk('dsh-session-projection')
const { default: Meter } = await sdk('dsh-token-meter')
const { BasicCompactionEngine } = await sdk('dsh-compaction-basic')
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
if (process.argv[2] === '--reopen') {
  const [root, id, expectedJson] = process.argv.slice(3)
  const expected = JSON.parse(expectedJson)
  const ctx = new Context()
  let data
  try {
    await ctx.plugin(jsonl, { root, compression: 'zstd' })
    const persistence = new PersistedSessionDataService(ctx)
    data = await persistence.open(id, { mode: 'write' })
    const session = Session.fromData(data, { mode: 'restore' })
    assert.deepEqual([...session.surface.nodes], expected.after)
    assert.deepEqual(expected.refs.map(seq => digest(session.eventAt(seq))), expected.originals)
  } finally {
    try { await data?.close() } finally { await ctx.fiber.dispose() }
  }
  process.exit(0)
}
const root = await mkdtemp(join(tmpdir(), 'dsh-native-n0-'))
const report = { schemaVersion: 1, fixtureVersion: fixture.version, seed: fixture.seed,
  fixtureDigest: digest(fixture), runtime: getDshRuntimeVersion(), node: process.version,
  preset: 'disposable-direct-sdk (not Desktop preset)', providerCalls: 0,
  ownership: { status: 'unverified', reason: 'No agent/command/preset composition exercised' },
  candidateGuard: 'blocked: no supported public pre-commit guard verified', cases: [] }
try {
  for (const mode of ['veto', 'oversize', 'control', 'before', 'during', 'microtask', 'post-write']) {
    const ctx = new Context()
    let data
    try {
      await ctx.plugin(jsonl, { root, compression: 'zstd' })
      const persistence = new PersistedSessionDataService(ctx)
      ctx.provide('llm', {})
      ctx.provide('sessions', {})
      new Registry(ctx)
      await ctx.plugin(Meter)
      const id = 'n0-' + mode
      data = await persistence.create(buildSessionHeader(id), { seed: [] })
      const session = Session.fromData(data, { mode: 'create' })
      const refs = []
      for (let turn = 1; turn <= fixture.turns; turn++) {
        session.append('turn/start', { turn })
        session.append('step/start', { turn, step: 1 })
        refs.push(session.append('assistant/message', { turn, step: 1, stream: [],
          message: createMessage({ role: 'assistant', content: [{ type: 'text',
            text: (fixture.anchor + '-' + turn + ' ').padEnd(fixture.charactersPerTurn, 'x') }],
            source: { kind: 'model', provider: 'fixture', model: 'deterministic' } }) },
          { surfaceOp: 'append' }).seq)
        session.append('step/end', { turn, step: 1 })
        session.append('turn/end', { turn, reason: { kind: 'completed' } })
      }
      session.append('turn/start', { turn: 4 })
      const before = [...session.surface.nodes]
      const originals = refs.map(seq => digest(session.eventAt(seq)))
      assert.equal(fixture.selectedIndex, 0)
      assert.deepEqual(fixture.protectedIndices, [1, 2])
      const abort = new AbortController()
      let atAbort = null
      const cancel = () => { atAbort = [...session.surface.nodes]; abort.abort(new Error('fixture cancellation')) }
      class Probe extends BasicCompactionEngine {
        async summarize() {
          if (mode === 'veto') throw new Error('fixture veto')
          if (mode === 'during') { cancel(); abort.signal.throwIfAborted() }
          if (mode === 'microtask') queueMicrotask(cancel)
          return { summary: [{ type: 'text', text: mode === 'oversize' ? 'z'.repeat(30000) : 'Synthetic checkpoint.' }],
            provider: 'fixture', model: 'deterministic' }
        }
      }
      const engine = new Probe(ctx, { auto: false })
      const agent = { ctx, session, options: { provider: 'fixture', model: 'deterministic' } }
      if (mode === 'before') cancel()
      let rejected = false, errorMessage = null
      try { await engine.compactRegion(refs[0], refs[0], agent, abort.signal) }
      catch (error) { rejected = true; errorMessage = error.message }
      if (mode === 'veto') assert.match(errorMessage, /fixture veto/)
      if (mode === 'oversize') assert.match(errorMessage, /not smaller/)
      if (['before', 'during'].includes(mode)) assert.match(errorMessage, /fixture cancellation/)
      if (mode === 'post-write') cancel()
      const after = [...session.surface.nodes]
      const replacements = after[0] === before[0] ? 0 : 1
      assert.deepEqual(after.slice(1), before.slice(1))
      if (['veto', 'oversize', 'before', 'during'].includes(mode)) {
        assert.equal(rejected, true); assert.deepEqual(after, before)
      }
      if (['control', 'post-write'].includes(mode)) assert.equal(replacements, 1)
      if (mode === 'microtask') assert.deepEqual(atAbort, before)
      // This handle is the sole persistence owner; no SessionStore owns this session.
      await data.flush()
      await data.close(); data = undefined
      data = await persistence.open(id, { mode: 'write' })
      const reopened = Session.fromData(data, { mode: 'restore' })
      assert.deepEqual([...reopened.surface.nodes], after)
      assert.deepEqual(refs.map(seq => digest(reopened.eventAt(seq))), originals)
      await data.close(); data = undefined
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--reopen', root, id,
        JSON.stringify({ after, refs, originals })],
      { timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
      report.cases.push({ mode, before, atAbort, after, replacements, rejected, errorMessage,
        reopen: 'exact', crossProcessReopen: 'exact', originals: 'unchanged', protected: 'unchanged',
        outcome: mode === 'microtask' && replacements ? 'stock-cancellation-defect-reproduced' : 'observed' })
    } finally {
      try { await data?.close() } finally { await ctx.fiber.dispose() }
    }
  }
  report.decision = 'N3 blocked; proceed with read-only N1/N2 after fixture review'
  console.log(JSON.stringify(report, null, 2))
} finally { await rm(root, { recursive: true, force: true }) }
