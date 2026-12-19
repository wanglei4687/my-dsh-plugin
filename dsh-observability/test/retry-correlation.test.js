import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCapture } from '../capture.js'
import { reliability } from '../reliability.js'
import { openDatabase } from '../database.js'
import { settings } from '../index.js'

const sample = id => ({ id, header: { version: 4, cwd: '/tmp/fixture' }, isOwnSeq: seq => seq >= 0 })

test('llm/retry-started capture splits observed/identified/correlated/outcome; an identifier is never a correlation', () => {
  const rows = []
  const c = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const s = sample('retry-capture'), now = Date.now()
  const ev = (seq, type, data) => c.event(s, { seq, time: now + seq, type, data })
  ev(0, 'turn/start', { turn: 1 })
  ev(1, 'step/start', { turn: 1, step: 1 })
  ev(2, 'llm/retry-started', { turn: 1, step: 1, retry: 1, retryId: 'retry-a' })
  ev(3, 'llm/retry-started', { turn: 1, step: 1, retry: 2 })
  ev(4, 'step/end', { turn: 1, step: 1 })
  ev(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  const retries = rows.filter(r => r.kind === 'retry')
  assert.equal(retries.length, 2)
  const [identified, unidentified] = retries
  assert.deepEqual(identified.patch, { retryObserved: true, retry: 1, retryId: 'retry-a', retryIdentified: true, retryCorrelated: false, retryOutcome: 'unknown' })
  assert.deepEqual(unidentified.patch, { retryObserved: true, retry: 2, retryIdentified: false, retryCorrelated: false, retryOutcome: 'unknown' })
})

test('reliability counters: identifier alone is identified+unlinked, never correlated', () => {
  const counts = reliability()
  counts.retry({}, { retryObserved: true, retryIdentified: true, retryCorrelated: false, retryOutcome: 'unknown' })
  counts.retry({}, { retryObserved: true, retryIdentified: false, retryCorrelated: false, retryOutcome: 'unknown' })
  // A hypothetical Host-supplied originating-failure correlation is the only
  // path to "correlated"; it also leaves the retry out of the unlinked bucket.
  counts.retry({}, { retryObserved: true, retryIdentified: true, retryCorrelated: true, retryOutcome: 'failed' })
  const r = counts.finish()
  assert.equal(r.retriesObserved, 3)
  assert.equal(r.retriesIdentified, 2)
  assert.equal(r.retriesCorrelated, 1)
  assert.equal(r.retriesUnlinked, 2)
  assert.deepEqual(r.retryOutcomes, { succeeded: 0, failed: 1, unknown: 2 })
})

test('overview preserves attempts/tokens/costs while reporting retry distinctions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-observability-retry-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const config = settings({ databasePath: join(dir, 'test.sqlite3'), pricing: [
    { provider: 'mock', model: 'fixture', currency: 'USD', effectiveFrom: '2020-01-01', input: 1, output: 2, cacheRead: .5 }] })
  const rows = []
  const c = createCapture(row => rows.push(row), { invalid: 0, unknown: 0 })
  const s = sample('retry-overview'), now = Date.now()
  const ev = (seq, type, data) => c.event(s, { seq, time: now + seq, type, data })
  ev(0, 'turn/start', { turn: 1 })
  ev(1, 'step/start', { turn: 1, step: 1 })
  ev(2, 'assistant/attempt', { turn: 1, step: 1, stream: [{ type: 'chunk', time: now + 2,
    chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } } }] })
  ev(3, 'assistant/message', { turn: 1, step: 1,
    message: { role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'fixture' }, content: [] },
    stream: [{ type: 'chunk', time: now + 3, chunk: { type: 'text-delta', text: 'ok' } },
      { type: 'chunk', time: now + 3, chunk: { type: 'finish', reason: { kind: 'stop' } } }],
    usage: { inputTokens: 10, outputTokens: 2, cost: { amount: .01, currency: 'USD' } } })
  ev(4, 'llm/retry-started', { turn: 1, step: 1, retry: 1, retryId: 'retry-1' })
  ev(5, 'llm/retry-started', { turn: 1, step: 1, retry: 2 })
  ev(6, 'step/end', { turn: 1, step: 1 })
  ev(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  const db = openDatabase(config, 'retry-overview')
  t.after(() => db.close())
  db.write(rows)
  const q = db.query({ from: 0, to: now + 100000, offset: 0, view: 'overview' })
  assert.equal(q.attempts, 2)
  assert.equal(q.reliability.failedAttempts, 1)
  assert.deepEqual(q.tokens, { input: 10, output: 2, total: 12 })
  assert.equal(q.costKnown, 1)
  assert.equal(q.reliability.retriesObserved, 2)
  assert.equal(q.reliability.retriesIdentified, 1)
  assert.equal(q.reliability.retriesCorrelated, 0, 'no Host correlation metadata means never correlated')
  assert.equal(q.reliability.retriesUnlinked, 2)
  assert.deepEqual(q.reliability.retryOutcomes, { succeeded: 0, failed: 0, unknown: 2 })
})
