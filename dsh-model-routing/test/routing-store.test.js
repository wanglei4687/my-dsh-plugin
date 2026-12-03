import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile, appendFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openRoutingStore } from '../routing-store.js'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-routing-store-'))
  const file = join(dir, 'routing.sqlite'), legacy = join(dir, 'decisions.jsonl')
  const connections = []
  t.after(async () => {
    for (const store of connections) store.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { file, legacy, async open() {
    const store = await openRoutingStore(file, legacy)
    connections.push(store)
    return store
  } }
}

test('private empty database supports live writes and full-history keyset pagination', async t => {
  const f = await fixture(t)
  const store = await f.open()
  assert.equal((await stat(f.file)).mode & 0o777, 0o600)
  assert.equal(store.state().summary.total, 0)
  const row = { sessionId: 'a', time: '2026-12-03T12:00:00Z', kind: 'shadow', usage: { totalTokens: 10 },
    proposed: { provider: 'p', model: 'test' } }
  for (let i = 0; i < 1000; i++) store.insert({ ...row, id: String(i), detail: 'x'.repeat(300) })
  store.insert({ ...row, id: 'other', sessionId: 'b' })
  const query = { limit: 200, sessionId: 'a', kinds: ['shadow'] }
  const first = store.state(query)
  assert.equal(first.rows[0].id, '999')
  assert.equal(first.rows.length, 200)
  assert.deepEqual(first.summary, { total: 1000, lastActivityAt: row.time, totalTokens: 10000,
    byKind: { shadow: 1000 }, byRoute: { 'p/test': 1000 } })
  const other = await f.open()
  other.insert({ ...row, id: 'latest' })
  let result = first
  const ids = []
  do {
    ids.push(...result.rows.map(r => r.id))
    if (result.nextCursor == null) break
    result = store.state({ ...query, before: result.nextCursor })
  } while (true)
  assert.deepEqual(ids, Array.from({ length: 1000 }, (_, i) => String(999 - i)))
  assert.equal(store.state().summary.total, 1002)
  await assert.rejects(stat(f.legacy), { code: 'ENOENT' })
})

test('imports valid historical events once across concurrent opens and changed JSONL', async t => {
  const f = await fixture(t)
  const rec = { id: 'a', kind: 'delegation-recommendation', recommendationId: 'r', localOnly: false, sessionId: 'parent' }
  const noId = JSON.stringify({ kind: 'shadow' })
  const lines = [JSON.stringify(rec), '', JSON.stringify(rec), noId, noId, 'null', '{"torn":'].join('\n') + '\n'
  await writeFile(f.legacy, lines)
  const [a, b] = await Promise.all([f.open(), f.open()])
  assert.equal(await readFile(f.legacy, 'utf8'), lines)
  assert.deepEqual(b.lookup('r'), { parent: 'parent', localOnly: false })
  assert.equal(a.state().summary.total, 3)
  const unchanged = await f.open()
  assert.equal(unchanged.state().summary.total, 3)
  await appendFile(f.legacy, JSON.stringify({ kind: 'privacy-block', id: 'new' }) + '\n')
  const changed = await f.open()
  assert.deepEqual(changed.state().summary.byKind, { 'delegation-recommendation': 1, shadow: 2, 'privacy-block': 1 })
})
