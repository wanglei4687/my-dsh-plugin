// Paired synthetic tool-output comparison, not a provider cost benchmark.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { plan } from '../planner.js'
const fixture = JSON.parse(await readFile(new URL('../test/fixtures/native-workload.json', import.meta.url)))
const { ToolResultPruner } = await import(pathToFileURL(join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-compaction-tool-result-pruner/lib/index.js')))
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function seed() {
  const events = [], nodes = [], results = []
  const append = (type, data, options = {}) => {
    const e = { type, data, seq: events.length, ...options }; events.push(e)
    if (options.surfaceOp === 'append') nodes.push(e.seq)
    else if (options.surfaceOp?.op === 'replace') nodes.splice(nodes.indexOf(options.surfaceOp.startSeq), 1, e.seq)
    return e
  }
  for (let turn = 1; turn <= 65; turn++) {
    const callId = 'fixture-' + turn, meta = { turn, step: 1 }
    append('turn/start', { turn }); append('step/start', meta)
    const call = append('tool/call', { ...meta, callId, name: 'read', arguments: '{}' })
    results.push(append('tool/result', { ...meta, message: { role: 'tool', toolCallId: callId,
      source: { kind: 'tool', callId }, isError: turn === 1,
      content: [{ type: 'text', text: ('x'.repeat(6000) + fixture.anchor + '-' + turn + 'z'.repeat(6000)) }] } },
      { surfaceOp: 'append', sourceEventSeqs: [call.seq] }).seq)
    append('step/end', meta); append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  append('turn/start', { turn: 66 })
  return { results, events, session: { id: 'synthetic', surface: { nodes }, get seq() { return events.length },
    append, isOwnSeq: () => true, eventAt: n => events[n], deriveEventMessage: e => e.data.message } }
}
const meter = { estimateMessage: m => m.content.reduce((n, b) => n + b.text.length, 0) }
const pruner = Object.create(ToolResultPruner.prototype, { ctx: { value: { tokenMeter: meter } },
  config: { value: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 } } })
const stock = seed(), observe = seed()
assert.equal(digest(stock.events), digest(observe.events))
const before = digest(observe.events)
const preview = plan(observe.session, pruner, meter, 66)
assert.equal(digest(observe.events), before)
assert.equal(preview.candidates.length, 32)
const protectedSeqs = [observe.results[0], ...observe.results.slice(-2)]
assert.ok(protectedSeqs.every(seq => !preview.candidates.includes(seq)))
pruner.pruneSession(stock.session)
const protectedChanged = protectedSeqs.filter(seq => !stock.session.surface.nodes.includes(seq))
assert.equal(protectedChanged.length, 3)
console.log(JSON.stringify({ schemaVersion: 1, fixtureVersion: fixture.version, seed: fixture.seed,
  transcriptDigest: before, turns: 65, measurement: 'UTF-16 character proxy, not provider tokens',
  stock: { protectedChanged: protectedChanged.length },
  observe: { appendedEvents: 0, protectedChanged: 0, preview },
  providerCost: null, delivery: 'unverified', expansion: 'unverified',
  decision: 'Keep observe; stock whole-surface pruning does not enforce protection oracle' }, null, 2))
