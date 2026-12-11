// Contract + source-level tests for the Phase 1 Memory client UI.
//
// These are NOT rendering tests: they load client.js in a VM with a minimal
// React mock and verify the module contract (inject/apply/slot registrations),
// i18n label parity (en ↔ zh), and the pure record-filtering / staleness /
// fetchJson helpers exposed via the factory's `__test` hook. Rendering must be
// validated manually in the host UI.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

// ---------------------------------------------------------------------------
// VM harness: load client.js the way the browser host does, with mock React.

function makeReact() {
  const state = []
  let idx = 0
  return {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.length ? children : undefined }
    },
    useState(init) {
      const i = idx++
      if (state[i] === undefined) state[i] = typeof init === 'function' ? init() : init
      const set = v => { state[i] = typeof v === 'function' ? v(state[i]) : v }
      return [state[i], set]
    },
    useEffect() {},
    useRef(v) { return { current: v } },
    useCallback(fn) { return fn },
    Fragment: Symbol.for('react.fragment'),
  }
}

function loadClient(fetchImpl) {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const react = makeReact()
  let entry
  const state = {
    fetchImpl: fetchImpl ?? (async () => ({ ok: true, json: async () => ({}) })),
  }
  const sandbox = {
    window: {
      __ModuleLoader__: { load(e) { entry = e } },
      open() {},
    },
    fetch: (...args) => state.fetchImpl(...args),
    AbortController: globalThis.AbortController,
    console: { error() {}, warn() {} },
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(entry, 'client.js must register through window.__ModuleLoader__.load')
  const requireMock = id => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  }
  const mod = entry.factory(requireMock)
  return {
    id: entry.id,
    mod,
    setFetch: fn => { state.fetchImpl = fn },
  }
}

function makeCtx(localeByLang, registered) {
  return {
    effect(fn) { fn() },
    on() { return () => {} },
    locale: {
      register(_ns, lang, labels) { localeByLang[lang] = labels; return () => {} },
      bind() { return key => (localeByLang.en && key in localeByLang.en ? localeByLang.en[key] : key) },
    },
    slots: {
      inject(name, fn) { registered.push({ name, entry: fn() }) },
      register(opts, component) { return { ...opts, component } },
    },
  }
}

// ---------------------------------------------------------------------------
// Synthetic records (source-only; never fabricated by the UI).

const SAMPLED_AT = '2026-02-01T00:00:00.000Z'
const RECORDS = [
  { id: 100, projectKey: 'pk-alpha', content: 'deploy the site', tags: ['ops'], sessionId: 'sessAlpha', sourceMessageId: 'srcAlpha', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', expiresAt: null, archivedAt: null },
  { id: 200, projectKey: null, content: 'global api note', tags: ['api'], sessionId: 'sessBeta', sourceMessageId: 'srcBeta', createdAt: '2026-01-03T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z', expiresAt: null, archivedAt: null },
  { id: 300, projectKey: 'pk-alpha', content: 'expired token', tags: ['auth'], sessionId: 'sessAlpha', sourceMessageId: 'srcGamma', createdAt: '2026-01-05T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z', expiresAt: '2025-12-31T00:00:00.000Z', archivedAt: null },
  { id: 400, projectKey: 'pk-gamma', content: 'archived thing', tags: ['old'], sessionId: null, sourceMessageId: null, createdAt: '2026-01-06T00:00:00.000Z', updatedAt: '2026-01-06T00:00:00.000Z', expiresAt: null, archivedAt: '2026-01-06T00:00:00.000Z' },
]

// ---------------------------------------------------------------------------
// Module contract.

test('factory returns inject/apply and the test hook', () => {
  const { id, mod } = loadClient()
  assert.equal(id, '@local/dsh-plugin-memory')
  // mod.inject is a VM-context Array; compare element-wise to avoid the
  // cross-realm deepStrictEqual prototype mismatch.
  assert.equal(mod.inject.length, 2)
  assert.equal(mod.inject[0], 'slots')
  assert.equal(mod.inject[1], 'locale')
  assert.equal(typeof mod.apply, 'function')
  assert.equal(typeof mod.__test, 'object')
  for (const fn of ['filterRecords', 'recordArchived', 'isStale', 'fetchJson']) {
    assert.equal(typeof mod.__test[fn], 'function', `__test.${fn} must be a function`)
  }
})

test('apply registers the three slots with the memory-status key', () => {
  const { mod } = loadClient()
  const localeByLang = {}
  const registered = []
  mod.apply(makeCtx(localeByLang, registered))

  assert.equal(registered.length, 3)

  assert.equal(registered[0].name, 'sidebar.panellist')
  assert.equal(registered[0].entry.id, 'memory-status')
  assert.equal(typeof registered[0].entry.component, 'function')
  assert.equal(typeof registered[0].entry.label, 'function')
  assert.equal(typeof registered[0].entry.label(), 'string')

  assert.equal(registered[1].name, 'main')
  assert.equal(registered[1].entry.key, 'memory-status')
  assert.equal(typeof registered[1].entry.component, 'function')

  assert.equal(registered[2].name, 'conversation.view')
  assert.equal(registered[2].entry.id, 'memory-status')
  assert.equal(typeof registered[2].entry.component, 'function')
})

// ---------------------------------------------------------------------------
// i18n parity: en (client.js) and zh (locale/zh.json ui) must expose the same keys.

test('en and zh UI label keys are identical', () => {
  const { mod } = loadClient()
  const localeByLang = {}
  mod.apply(makeCtx(localeByLang, []))
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  assert.deepEqual(Object.keys(localeByLang.en).sort(), Object.keys(zh.ui).sort())
})

test('policy/controls and history labels exist in both locales', () => {
  const { mod } = loadClient()
  const localeByLang = {}
  mod.apply(makeCtx(localeByLang, []))
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  for (const key of ['controls', 'controls_hint', 'allowed', 'not_allowed', 'unknown', 'history_note']) {
    assert.equal(typeof localeByLang.en[key], 'string', `en.${key} must be a string`)
    assert.equal(typeof zh.ui[key], 'string', `zh.ui.${key} must be a string`)
    assert.notEqual(zh.ui[key], '', `zh.ui.${key} must be non-empty`)
  }
  // Recall policy is "allowed / not allowed" (design §2), not on/off, so it can
  // never be read as "automatically injected every turn".
  assert.equal(localeByLang.en.allowed, 'allowed')
  assert.equal(localeByLang.en.not_allowed, 'not allowed')
  // The unavailable-mode label for LastSearch is the localized "Unknown".
  assert.equal(localeByLang.en.unknown, 'Unknown')
})

// ---------------------------------------------------------------------------
// recordArchived: archivedAt OR expiry <= sampledAt.

test('recordArchived treats archivedAt and past expiry as archived', () => {
  const { mod } = loadClient()
  const a = mod.__test.recordArchived
  assert.equal(a({ archivedAt: '2026-01-01T00:00:00.000Z', expiresAt: null }, SAMPLED_AT), true)
  assert.equal(a({ archivedAt: null, expiresAt: '2025-12-31T00:00:00.000Z' }, SAMPLED_AT), true)
  assert.equal(a({ archivedAt: null, expiresAt: '2026-03-01T00:00:00.000Z' }, SAMPLED_AT), false)
  assert.equal(a({ archivedAt: null, expiresAt: null }, SAMPLED_AT), false)
  assert.equal(a({ archivedAt: null, expiresAt: '2026-01-01T00:00:00.000Z' }, null), false)
})

// ---------------------------------------------------------------------------
// isStale: 5-minute threshold.

test('isStale flips after 5 minutes', () => {
  const { mod } = loadClient()
  const s = mod.__test.isStale
  const now = Date.now()
  assert.equal(s(null), false)
  assert.equal(s('not-a-date'), false)
  assert.equal(s(new Date(now - 6 * 60 * 1000).toISOString(), now), true)
  assert.equal(s(new Date(now - 60 * 1000).toISOString(), now), false)
  assert.equal(s(new Date(now - 5 * 60 * 1000).toISOString(), now), false)
})

// ---------------------------------------------------------------------------
// filterRecords: search across the six fields, scope + status partitions.

test('filterRecords searches content/tags/id/sessionId/sourceMessageId/projectKey', () => {
  const { mod } = loadClient()
  const f = (opts = {}) => mod.__test.filterRecords(RECORDS, { sampledAt: SAMPLED_AT, ...opts }).map(r => r.id)

  assert.deepEqual(f(), [100, 200, 300, 400])
  assert.deepEqual(f({ query: 'deploy' }), [100]) // content
  assert.deepEqual(f({ query: 'API' }), [200]) // content, case-insensitive
  assert.deepEqual(f({ query: 'ops' }), [100]) // tag
  assert.deepEqual(f({ query: 'sessbeta' }), [200]) // sessionId
  assert.deepEqual(f({ query: 'srcgamma' }), [300]) // sourceMessageId
  assert.deepEqual(f({ query: 'pk-gamma' }), [400]) // projectKey
  assert.deepEqual(f({ query: '100' }), [100]) // id
  assert.deepEqual(f({ query: 'zzz-nothing' }), []) // no match
})

test('filterRecords partitions scope (project vs global)', () => {
  const { mod } = loadClient()
  const f = (opts = {}) => mod.__test.filterRecords(RECORDS, { sampledAt: SAMPLED_AT, ...opts }).map(r => r.id)
  assert.deepEqual(f({ scope: 'project' }), [100, 300, 400])
  assert.deepEqual(f({ scope: 'global' }), [200])
})

test('filterRecords partitions status (active vs archived)', () => {
  const { mod } = loadClient()
  const f = (opts = {}) => mod.__test.filterRecords(RECORDS, { sampledAt: SAMPLED_AT, ...opts }).map(r => r.id)
  assert.deepEqual(f({ status: 'active' }), [100, 200])
  assert.deepEqual(f({ status: 'archived' }), [300, 400])
})

test('filterRecords combines filters and never fabricates missing fields', () => {
  const { mod } = loadClient()
  const f = (opts = {}) => mod.__test.filterRecords(RECORDS, { sampledAt: SAMPLED_AT, ...opts }).map(r => r.id)
  assert.deepEqual(f({ scope: 'project', status: 'active' }), [100])
  assert.deepEqual(f({ scope: 'global', status: 'archived' }), [])
  // Record 400 has null sessionId/sourceMessageId — a 'sess' query matches the
  // three records that DO carry a session id, but never the null one.
  assert.deepEqual(f({ query: 'sess' }), [100, 200, 300])
  // Missing fields are dropped, not stringified: searching for the literal
  // "undefined" (what String(null-ish) would produce) matches nothing.
  assert.deepEqual(f({ query: 'undefined' }), [])
})

// ---------------------------------------------------------------------------
// fetchJson: HTTP error status is surfaced on the thrown error (owner 401/403).

test('fetchJson surfaces res.status on the thrown error', async () => {
  const { mod, setFetch } = loadClient()
  const fetchJson = mod.__test.fetchJson

  setFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: 1 }) }))
  assert.deepEqual(await fetchJson('/memory-status/web'), { ok: 1 })

  setFetch(async () => ({ ok: false, status: 403 }))
  await assert.rejects(
    () => fetchJson('/memory-status/web'),
    err => {
      assert.equal(err.status, 403)
      assert.match(err.message, /HTTP 403/)
      return true
    },
  )
})
