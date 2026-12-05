import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveSessionTitles } from '../index.js'

test('empty ids return an empty object without ever calling ctx.get', async () => {
  const ctx = { get() { throw new Error('ctx.get must not be called for empty ids') } }
  const titles = await resolveSessionTitles(ctx, [])
  assert.deepEqual({ ...titles }, {})
})

test('a throwing ctx.get for sessionQuery yields an empty object without rethrowing', async () => {
  const ctx = { get() { throw new Error('sessionQuery unavailable') } }
  const titles = await resolveSessionTitles(ctx, ['s1'])
  assert.deepEqual({ ...titles }, {})
})

test('a sessionQuery without readTitleSnapshots yields an empty object', async () => {
  const ctx = { get() { return { somethingElse: true } } }
  const titles = await resolveSessionTitles(ctx, ['s1'])
  assert.deepEqual({ ...titles }, {})
})

test('fulfilled snapshots resolve to session titles keyed by sessionId', async () => {
  const ctx = { get() { return { readTitleSnapshots: async () => [
    { status: 'fulfilled', sessionId: 's1', value: { title: { title: '标题 A' } } },
  ] } } }
  const titles = await resolveSessionTitles(ctx, ['s1'])
  assert.deepEqual({ ...titles }, { s1: '标题 A' })
})

test('rejected, empty, whitespace-only and title-less snapshots are skipped', async () => {
  const ctx = { get() { return { readTitleSnapshots: async () => [
    { status: 'fulfilled', sessionId: 'good', value: { title: { title: '保留' } } },
    { status: 'rejected', sessionId: 'rejected', value: { title: { title: '不该保留' } } },
    { status: 'fulfilled', sessionId: 'blank', value: { title: { title: '' } } },
    { status: 'fulfilled', sessionId: 'space', value: { title: { title: '   ' } } },
    { status: 'fulfilled', sessionId: 'noTitle', value: {} },
  ] } } }
  const titles = await resolveSessionTitles(ctx, ['good', 'rejected', 'blank', 'space', 'noTitle'])
  assert.deepEqual({ ...titles }, { good: '保留' })
})

test('150 ids page through readTitleSnapshots in batches of 100 then 50', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => 'id' + i)
  const batches = []
  const ctx = { get() { return { readTitleSnapshots: async slice => {
    batches.push(slice)
    return slice.map(id => ({ status: 'fulfilled', sessionId: id, value: { title: { title: 'T:' + id } } }))
  } } } }
  const titles = await resolveSessionTitles(ctx, ids)
  assert.equal(batches.length, 2)
  assert.equal(batches[0].length, 100)
  assert.equal(batches[1].length, 50)
  assert.deepEqual(batches[0], ids.slice(0, 100))
  assert.deepEqual(batches[1], ids.slice(100))
  assert.equal(Object.keys(titles).length, 150)
  assert.deepEqual({ ...titles }, Object.fromEntries(ids.map(id => [id, 'T:' + id])))
})

test('a throwing readTitleSnapshots is swallowed, keeping already-collected titles', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => 'id' + i)
  let calls = 0
  const ctx = { get() { return { readTitleSnapshots: async slice => {
    calls++
    if (calls === 2) throw new Error('snapshot read failed')
    return slice.map(id => ({ status: 'fulfilled', sessionId: id, value: { title: { title: 'T:' + id } } }))
  } } } }
  const titles = await resolveSessionTitles(ctx, ids)
  assert.deepEqual({ ...titles }, Object.fromEntries(ids.slice(0, 100).map(id => [id, 'T:' + id])))
})
