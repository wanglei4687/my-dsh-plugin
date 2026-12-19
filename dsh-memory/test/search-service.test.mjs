// Cordis-free, host-free tests for the Memory search service (PORT-02).
// No Compute Engine, no provider call, no Cordis object and no durable mutation
// on the service path: the retriever is injected, so these tests never touch a
// provider HTTP endpoint. The one storage-backed test below reuses a disposable
// SQLite store to prove the keyword-only/sqlite-vec dependency deterministically.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createSearchService, authorizeScope, SEARCH_OUTCOMES } from '../search-service.mjs'
import { openStore } from '../storage-sqlite.js'

const OPERATION = { name: 'memory.search', sessionRequired: false }

// A valid, trusted, project-scoped snapshot plus a `refresh()` that re-reads
// the object's current fields (so tests can flip authority mid-flight).
function makeScope() {
  const instanceId = 'instance-a'
  const scope = {
    operation: OPERATION,
    binding: {
      bindingId: 'binding-1',
      revision: 1,
      platform: { name: 'dsh', instanceId, generation: 1 },
      principal: { issuer: 'dsh', subjectId: 'owner-1', profileId: 'profile-1' },
      project: { originInstanceId: instanceId, key: 'project-key-1' },
      workspace: { id: 'workspace-1' },
      session: null,
    },
    hostCapability: { platformInstanceId: instanceId, operation: OPERATION, status: 'supported' },
    authorization: { bindingId: 'binding-1', operation: OPERATION, decision: 'allow', revision: 1 },
    lifecycle: { cancelled: false, disposed: false },
  }
  scope.refresh = async () => ({
    binding: scope.binding,
    hostCapability: scope.hostCapability,
    authorization: scope.authorization,
    lifecycle: scope.lifecycle,
  })
  return scope
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), scope: 'project', content: 'hit ' + (i + 1) }))
const service = (retriever) => createSearchService({
  retriever, principal: makeScope().binding.principal, originInstanceId: 'instance-a',
})

test('recall: denied binding never reaches retrieval and yields zero hits', async () => {
  const scope = makeScope()
  scope.authorization.decision = 'deny'
  let called = 0
  const svc = service(() => { called++; return rows(1) })
  const result = await svc.recall(scope, { query: 'x', mode: 'keyword' })
  assert.equal(result.outcome, 'denied')
  assert.equal(result.reason, 'denied')
  assert.deepEqual(result.hits, [])
  assert.equal(called, 0)
})

test('recall: cancelled and disposed lifecycle are terminal before retrieval', async () => {
  for (const [key, expected] of [['cancelled', 'cancelled'], ['disposed', 'cancelled']]) {
    const scope = makeScope()
    scope.lifecycle[key] = true
    let called = 0
    const svc = service(() => { called++; return rows(1) })
    const result = await svc.recall(scope, { query: 'x' })
    assert.equal(result.outcome, 'cancelled')
    assert.equal(result.reason, key)
    assert.deepEqual(result.hits, [])
    assert.equal(called, 0)
    assert.equal(expected, 'cancelled')
  }
})

test('recall: missing binding is unavailable and never reaches retrieval', async () => {
  const scope = makeScope()
  scope.binding = null
  let called = 0
  const svc = service(() => { called++; return rows(1) })
  const result = await svc.recall(scope, { query: 'x' })
  assert.equal(result.outcome, 'unavailable')
  assert.equal(result.reason, 'missing')
  assert.deepEqual(result.hits, [])
  assert.equal(called, 0)
})

test('recall: authorized retrieval returns ranked hits in order (no re-ranking)', async () => {
  const ordered = rows(3)
  const svc = service(async () => ordered)
  const result = await svc.recall(makeScope(), { query: 'x', mode: 'hybrid' })
  assert.equal(result.outcome, 'ok')
  assert.equal(result.scope, 'project')
  assert.equal(result.projectKey, 'project-key-1')
  assert.strictEqual(result.hits, ordered)
  assert.deepEqual(result.hits.map(h => h.id), ['1', '2', '3'])
})

test('recall: empty success is distinguished from unavailable', async () => {
  const svc = service(async () => [])
  const result = await svc.recall(makeScope(), { query: 'none' })
  assert.equal(result.outcome, 'empty')
  assert.deepEqual(result.hits, [])
})

test('recall: a retrieval failure yields unavailable without leaking the error', async () => {
  const boom = new Error('storage exploded')
  const svc = service(async () => { throw boom })
  const result = await svc.recall(makeScope(), { query: 'x' })
  assert.equal(result.outcome, 'unavailable')
  assert.equal(result.reason, 'retrieval')
  assert.deepEqual(result.hits, [])
  assert.equal(result.error, undefined)
  assert.doesNotMatch(JSON.stringify(result), /storage exploded/)
})

test('recall: a late revocation after retrieval discloses zero hits', async () => {
  let revoked = false
  const scope = makeScope()
  scope.refresh = async () => ({
    binding: scope.binding,
    hostCapability: scope.hostCapability,
    authorization: revoked ? { ...scope.authorization, decision: 'deny' } : scope.authorization,
    lifecycle: scope.lifecycle,
  })
  let called = 0
  const svc = service(async () => { called++; revoked = true; return rows(2) })
  const result = await svc.recall(scope, { query: 'x' })
  assert.equal(called, 1, 'retrieval must have run before the revocation was observed')
  assert.equal(result.outcome, 'denied')
  assert.deepEqual(result.hits, [])
})

test('recall: a stale project binding after retrieval discloses zero hits', async () => {
  const scope = makeScope()
  scope.refresh = async () => ({
    binding: { ...scope.binding, project: { originInstanceId: 'instance-a', key: 'project-key-CHANGED' } },
    hostCapability: scope.hostCapability,
    authorization: scope.authorization,
    lifecycle: scope.lifecycle,
  })
  let called = 0
  const svc = service(async () => { called++; return rows(2) })
  const result = await svc.recall(scope, { query: 'x' })
  assert.equal(called, 1)
  assert.equal(result.outcome, 'stale')
  assert.deepEqual(result.hits, [])
})

test('recall: a cancellation landing during retrieval discloses zero hits', async () => {
  let cancelled = false
  const scope = makeScope()
  scope.refresh = async () => {
    const lifecycle = cancelled ? { cancelled: true, disposed: false } : scope.lifecycle
    return { binding: scope.binding, hostCapability: scope.hostCapability, authorization: scope.authorization, lifecycle }
  }
  let called = 0
  const svc = service(async () => { called++; cancelled = true; return rows(1) })
  const result = await svc.recall(scope, { query: 'x' })
  assert.equal(called, 1)
  assert.equal(result.outcome, 'cancelled')
  assert.deepEqual(result.hits, [])
})

test('authorizeScope: a matching deny wins over capability support and cancellation', () => {
  const scope = makeScope()
  scope.authorization.decision = 'deny'
  scope.lifecycle.cancelled = true
  scope.hostCapability.status = 'supported'
  const r = authorizeScope({
    phase: 'begin', operation: scope.operation, binding: scope.binding,
    hostCapability: scope.hostCapability, authorization: scope.authorization, lifecycle: scope.lifecycle,
  })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'denied')
  assert.equal(r.detail, 'authorization')
})

test('authorizeScope: cross-owner project isolation (different key) is stale on disclose', () => {
  const scope = makeScope()
  const begin = authorizeScope({
    phase: 'begin', operation: scope.operation, binding: scope.binding,
    hostCapability: scope.hostCapability, authorization: scope.authorization, lifecycle: scope.lifecycle,
  })
  assert.equal(begin.ok, true)
  const other = {
    ...scope.binding,
    project: { originInstanceId: 'instance-a', key: 'project-key-2' },
  }
  const r = authorizeScope({
    phase: 'disclose', operation: scope.operation, binding: other,
    hostCapability: scope.hostCapability, authorization: scope.authorization,
    lifecycle: scope.lifecycle, ticket: begin.ticket,
  })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'stale')
})

test('recall: the service path never calls a provider (fetch) or mutates storage', async () => {
  const scope = makeScope()
  let fetchCalls = 0
  const original = globalThis.fetch
  globalThis.fetch = () => {
    fetchCalls++
    throw new Error('Unexpected network request')
  }
  try {
    const svc = service(async () => rows(1))
    const result = await svc.recall(scope, { query: 'x' })
    assert.equal(result.outcome, 'ok')
    assert.equal(result.hits.length, 1)
  } finally {
    globalThis.fetch = original
  }
  assert.equal(fetchCalls, 0)
})

test('keyword-only search still requires the store to open (sqlite-vec loads)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'memory-kwvec-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = openStore(join(dir, 'kw.sqlite3'))
  t.after(() => store.db.close())
  // openStore loads sqlite-vec unconditionally, even for a keyword-only path.
  assert.match(store.db.prepare('SELECT vec_version() AS v').get().v, /^v\d/)
  // Seed a keyword-searchable row with a placeholder vector (no provider call).
  store.save('keyword-only needle', [], Buffer.alloc(8), null, null, null)
  const rowsOut = store.search({
    query: 'needle', scope: 'global', mode: 'keyword', limit: 5, minScore: 0, vector: null, archived: false,
  })
  assert.equal(rowsOut.length, 1)
  assert.equal(rowsOut[0].content, 'keyword-only needle')
  assert.deepEqual(rowsOut[0].matchedBy, ['keyword'])
})

test('SEARCH_OUTCOMES is the fixed outcome vocabulary', () => {
  assert.deepEqual(SEARCH_OUTCOMES, ['ok', 'empty', 'unavailable', 'cancelled', 'stale', 'denied'])
})

test('the store pins owner and origin even when the project key matches', async () => {
  const search = service(() => assert.fail('foreign binding reached storage'))
  for (const change of [
    binding => { binding.principal.subjectId = 'other' },
    binding => { binding.principal.profileId = 'other' },
    binding => { binding.project.originInstanceId = 'other' },
  ]) {
    const scope = makeScope()
    change(scope.binding)
    const result = await search.recall(scope, { query: 'needle' })
    assert.equal(result.outcome, 'denied')
    assert.deepEqual(result.hits, [])
  }
})

test('only the ticket supplies scope and key, and limits bound retrieval and disclosure', async () => {
  let calls = 0
  const search = service(options => {
    calls++
    assert.equal(options.scope, 'project')
    assert.equal(options.key, 'project-key-1')
    assert.equal(options.limit, 1)
    return rows(3)
  })
  const scope = makeScope()
  const request = { query: 'needle', scope: 'global', key: 'foreign', limit: 1 }
  assert.deepEqual((await search.recall(scope, request)).hits, rows(1))
  for (const limit of [0, 1.5, 21]) {
    await assert.rejects(search.recall(scope, { ...request, limit }), /limit/)
  }
  delete scope.refresh
  assert.equal((await search.recall(scope, request)).outcome, 'unavailable')
  assert.equal(calls, 1)
})

test('revocation takes precedence over an error containing partial results', async () => {
  const scope = makeScope()
  const search = service(async () => {
    scope.authorization.decision = 'deny'
    throw Object.assign(new Error('private path'), { partial: rows(1) })
  })
  const result = await search.recall(scope, { query: 'needle' })
  assert.equal(result.outcome, 'denied')
  assert.deepEqual(result.hits, [])
  assert.doesNotMatch(JSON.stringify(result), /private|partial|hit 1/)
})

test('keyword-only storage cannot open when sqlite-vec loading fails', () => {
  const storage = new URL('../storage-sqlite.js', import.meta.url)
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    import { registerHooks } from 'node:module'
    registerHooks({
      resolve(name, context, next) {
        if (name !== 'sqlite-vec') return next(name, context)
        const stub = "export function load() { throw new Error('fixture-vec-unavailable') }"
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(stub) }
      },
    })
    const { openStore } = await import(process.argv[1])
    assert.throws(() => openStore(':memory:'), /fixture-vec-unavailable/)
  `, storage.href])
})

test('a failed authority refresh suppresses both hits and private diagnostics', async () => {
  const scope = makeScope()
  scope.refresh = async () => { throw new Error('private path') }
  const result = await service(() => rows(1)).recall(scope, { query: 'needle' })
  assert.equal(result.outcome, 'unavailable')
  assert.deepEqual(result.hits, [])
  assert.doesNotMatch(JSON.stringify(result), /private|hit 1/)
})
