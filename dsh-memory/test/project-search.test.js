import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'
import { createSearchService } from '../search-service.mjs'
import { openStore } from '../storage-sqlite.js'

function fixture(t, context) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'memory-project-search-')))
  const databasePath = join(cwd, 'memory.sqlite3')
  const tools = {}
  const disposers = []
  t.after(() => {
    for (const dispose of disposers.reverse()) dispose()
    rmSync(cwd, { recursive: true, force: true })
  })
  apply({
    tools: { register(tool) { tools[tool.name] = tool } },
    systemPrompt: { section() {} },
    effect(setup) {
      const dispose = setup()
      if (dispose) disposers.push(dispose)
    },
    on() {},
    inject() {},
    get(name) { return name === 'context' ? context : undefined },
  }, {
    databasePath, adaptiveRecall: !!context,
    embedding: { provider: 'openai-compatible', baseUrl: 'http://embedding.invalid/v1',
      model: 'fixture', revision: '1', dimensions: 2 },
  })
  const exec = { agent: { session: { id: 'original', header: { cwd, version: 1 } } } }
  const search = args => tools.memory_search.execute({ scope: 'project', ...args }, exec)
  return { cwd, databasePath, exec, search }
}

test('DSH and host-free keyword, semantic and hybrid search agree on scoped hits, order, limits and empty results', async t => {
  const { cwd, databasePath, search } = fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected embedding request'))
  const store = openStore(databasePath)
  const key = createHash('sha256').update('dir:' + cwd).digest('hex')
  try {
    const vector = values => Buffer.from(Float32Array.from(values).buffer)
    for (const [content, values] of [['needle one', [1, 1]], ['needle two', [1, 0]], ['needle three', [0, 1]]]) {
      store.save(content, [], vector(values), { key, path: cwd }, null, null)
    }
    store.save('needle foreign', [], vector([1, 0]), { key: 'other', path: 'other' }, null, null)
    store.save('needle global', [], vector([1, 0]), null, null, null)
    const principal = { issuer: 'fixture', subjectId: 'owner', profileId: 'profile' }
    const operation = { name: 'memory.search', sessionRequired: false }
    const scope = {
      operation,
      binding: {
        principal, bindingId: 'local', revision: 1, workspace: { id: 'workspace' },
        platform: { name: 'fixture', instanceId: 'test', generation: 1 },
        project: { originInstanceId: 'test', key },
      },
      hostCapability: { operation, platformInstanceId: 'test', status: 'supported' },
      authorization: { operation, bindingId: 'local', revision: 1, decision: 'allow' },
      refresh: () => scope,
    }
    const standalone = createSearchService({ principal, originInstanceId: 'test', retriever: store.search })
    const snapshot = () => store.db.prepare('SELECT * FROM dsh_memories ORDER BY id').all()
    const before = snapshot()
    for (const [query, limit, expected] of [['needle', 1, 1], ['needle', 20, 3], ['absent', 5, 0]]) {
      const options = { query, mode: 'keyword', limit }
      const result = await search(options)
      const direct = await standalone.recall(scope, options)
      assert.equal(result.memories.length, expected)
      assert.deepEqual(result.memories, direct.hits)
      assert.ok(result.memories.every(row => row.scope === 'project' && !row.content.includes('foreign')))
    }
    assert.equal(fetch.mock.callCount(), 0)
    fetch.mock.mockImplementation(async () => Response.json({ data: [{ embedding: [1, 0] }] }))
    for (const mode of ['semantic', 'hybrid']) {
      const options = { query: 'needle', mode, limit: 2, minScore: 0.3 }
      const result = await search(options)
      const direct = await standalone.recall(scope, { ...options, vector: vector([1, 0]) })
      assert.equal(result.memories.length, 2)
      assert.deepEqual(result.memories, direct.hits)
    }
    assert.equal(fetch.mock.callCount(), 2)
    assert.deepEqual(snapshot(), before)
  } finally {
    store.db.close()
  }
})

test('project search binds to the session repository even with inherited Git overrides', async t => {
  const { cwd, databasePath, exec, search } = fixture(t)
  const foreign = join(cwd, 'foreign')
  const local = join(cwd, 'local')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
  const store = openStore(databasePath)
  try {
    for (const repo of [foreign, local]) {
      execFileSync('git', ['init', '-q', repo], { env })
      const key = createHash('sha256').update('git:' + join(repo, '.git')).digest('hex')
      store.save(repo === local ? 'needle local' : 'needle foreign', [], Buffer.alloc(8), { key, path: repo }, null, null)
    }
  } finally {
    store.db.close()
  }
  const nested = join(local, 'src')
  mkdirSync(nested)
  exec.agent.session.header.cwd = nested
  const overrides = { GIT_DIR: join(foreign, '.git'), GIT_WORK_TREE: foreign, GIT_COMMON_DIR: join(foreign, '.git') }
  for (const [name, value] of Object.entries(overrides)) {
    const previous = process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
    process.env[name] = value
  }
  const result = await search({ query: 'needle', mode: 'keyword' })
  assert.deepEqual(result.memories.map(row => row.content), ['needle local'])

  // Even without environment overrides, local Git config can redirect the root.
  execFileSync('git', ['-C', local, 'config', '--local', 'core.worktree', foreign], { env })
  await assert.rejects(search({ query: 'needle', mode: 'keyword' }), /current project/)
})

test('an invalid Git binding and pre-cancellation stop before embedding', async t => {
  const { cwd, exec, search } = fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected embedding request'))
  writeFileSync(join(cwd, '.git'), 'gitdir: missing-directory\n')
  await assert.rejects(search({ query: 'needle' }), /current project/)
  exec.signal = AbortSignal.abort()
  await assert.rejects(search({ query: 'needle' }), /cancelled/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('session replacement during embedding invalidates the project search', async t => {
  const { exec, search } = fixture(t)
  t.mock.method(globalThis, 'fetch', async () => {
    exec.agent.session = structuredClone(exec.agent.session)
    return Response.json({ data: [{ embedding: [1, 1] }] })
  })
  await assert.rejects(search({ query: 'needle' }), /stale/)
})

test('a Context allowance exhausted during project lookup suppresses automatic hits', async t => {
  let reads = 0
  const { cwd, databasePath, search } = fixture(t, {
    inspect: () => ({ band: 'normal' }),
    recallWindow: () => ({ remaining: ++reads === 1 ? 1000 : 0 }),
  })
  const key = createHash('sha256').update('dir:' + cwd).digest('hex')
  const store = openStore(databasePath)
  try {
    store.save('needle', [], Buffer.alloc(8), { key, path: cwd }, null, null)
  } finally {
    store.db.close()
  }
  const result = await search({ query: 'needle', mode: 'keyword', trigger: 'automatic' })
  assert.deepEqual(result.memories, [])
  assert.equal(result.truncated, true)
  assert.equal(reads, 2)
})


test('local-only tool search uses FTS without calling an unproven embedding endpoint', async t => {
  const { cwd, databasePath, search } = fixture(t)
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected remote embedding request'))
  const store = openStore(databasePath)
  try {
    const key = createHash('sha256').update('dir:' + cwd).digest('hex')
    store.save('local only needle', [], Buffer.from(Float32Array.from([1, 1]).buffer), { key, path: cwd }, null, null)
  } finally {
    store.db.close()
  }
  const result = await search({ query: 'local only needle', mode: 'hybrid', localOnly: true, strictHybrid: true, minScore: 0.3 })
  assert.equal(result.mode, 'keyword')
  assert.equal(result.fallback, true)
  assert.deepEqual(result.memories.map(row => row.content), ['local only needle'])
  assert.equal(fetch.mock.callCount(), 0)
})
