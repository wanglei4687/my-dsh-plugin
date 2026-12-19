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

const CLIENT_SOURCE = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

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
    useRef(v) { return state[idx++] ??= { current: v } },
    render(component) { idx=0; return component() },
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
    render:react.render,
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
  for (const fn of ['filterRecords', 'recordArchived', 'isStale', 'fetchJson', 'projectIndex']) {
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

// ---------------------------------------------------------------------------
// U3 — selectedId resolves against the LATEST filtered rows, clears/announces/
// focuses on absence or 401/403, and never claims deletion from a mere sample.

test('selection resolves selectedId against the latest filtered rows, not a stored snapshot (structural)', () => {
  assert.match(CLIENT_SOURCE, /selectedId \? filtered\.find\(r => r\.id === selectedId\) : null/)
})

test('401/403 clears the selected record and the selection announcement (structural)', () => {
  // The owner-denied branch must drop the pending selection alongside data, so
  // a stale record id never re-anchors the detail drawer after re-auth.
  assert.match(CLIENT_SOURCE, /setSelectedId\(null\)/)
})

test('absent selection announces "selection_cleared" and moves focus to the list (structural)', () => {
  assert.match(CLIENT_SOURCE, /setNotice\(t\('selection_cleared'\)\)/)
  assert.match(CLIENT_SOURCE, /role: 'list'.*ref: listRef/)
})

test('selection_cleared label exists in both en and zh', () => {
  const { mod } = loadClient()
  const localeByLang = {}
  mod.apply(makeCtx(localeByLang, []))
  const zh = JSON.parse(readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  assert.equal(typeof localeByLang.en.selection_cleared, 'string')
  assert.equal(typeof zh.ui.selection_cleared, 'string')
  assert.notEqual(zh.ui.selection_cleared, '')
})

// ---------------------------------------------------------------------------
// U5 — project selection: short per-row labels, same-named repos stay distinct,
// global/all/specific-project scopes never cross projects, and search covers the
// short label + path basename (not just the raw projectKey).

test('projectIndex preserves multiple paths per key and disambiguates same-named repos', () => {
  const { mod } = loadClient()
  const pi = mod.__test.projectIndex
  assert.equal(typeof pi, 'function', 'client.js must expose __test.projectIndex')
  const index = pi([
    { projectKey: 'pk/repo-a', path: '/root/team/repo' },
    { projectKey: 'pk/repo-a', path: '/root/backup/repo' },
    { projectKey: 'pk/repo-b', path: '/root/other/repo' },
  ])
  // Multi-path per key is preserved, not last-wins (VM-context arrays: convert
  // to host arrays before deepEqual).
  assert.deepEqual(Array.from(index['pk/repo-a'].paths), ['/root/team/repo', '/root/backup/repo'])
  assert.deepEqual(Array.from(index['pk/repo-b'].paths), ['/root/other/repo'])
  // Both basenames are "repo" → both disambiguated with the full key.
  assert.equal(index['pk/repo-a'].short, 'repo (pk/repo-a)')
  assert.equal(index['pk/repo-b'].short, 'repo (pk/repo-b)')
})

test('filterRecords keeps projects separate and searches short label + path basename', () => {
  const { mod } = loadClient()
  const f = mod.__test.filterRecords
  const byProject = [
    { projectKey: 'pk/repo-a', path: '/root/team/repo' },
    { projectKey: 'pk/repo-b', path: '/root/other/repo' },
  ]
  const projectIndex = mod.__test.projectIndex(byProject)
  const records = [
    { id: 1, projectKey: 'pk/repo-a', content: 'shared-note', tags: [], sessionId: null, sourceMessageId: null, createdAt: SAMPLED_AT, updatedAt: SAMPLED_AT },
    { id: 2, projectKey: 'pk/repo-b', content: 'shared-note', tags: [], sessionId: null, sourceMessageId: null, createdAt: SAMPLED_AT, updatedAt: SAMPLED_AT },
    { id: 3, projectKey: null, content: 'shared-note', tags: [], sessionId: null, sourceMessageId: null, createdAt: SAMPLED_AT, updatedAt: SAMPLED_AT },
  ]
  const ids = (opts = {}) => f(records, { sampledAt: SAMPLED_AT, projectIndex, ...opts }).map(r => r.id)

  // global / all / specific-project scopes.
  assert.deepEqual(ids({ scope: 'global' }), [3])
  assert.deepEqual(ids({ scope: 'project' }), [1, 2])
  assert.deepEqual(ids({ project: 'pk/repo-a' }), [1])
  assert.deepEqual(ids({ project: 'pk/repo-b' }), [2])
  // Search matches the short label / path basename, not only the raw key.
  assert.deepEqual(ids({ query: 'repo' }), [1, 2])
  assert.deepEqual(ids({ query: '/root/other' }), [2])
  // Same text in all three — a project filter must never bleed across repos
  // or into the global record.
  assert.deepEqual(ids({ query: 'shared-note', project: 'pk/repo-a' }), [1])
})

test('partial vs full sample empty labels and search counts are wired (structural)', () => {
  assert.match(CLIENT_SOURCE, /isPartial = /)
  assert.match(CLIENT_SOURCE, /no_matching_loaded/)
  assert.match(CLIENT_SOURCE, /no_matches/)
  assert.match(CLIENT_SOURCE, /search_counts/)
  assert.match(CLIENT_SOURCE, /partial_sample/)
  assert.match(CLIENT_SOURCE, /scope_all_projects/)
  assert.match(CLIENT_SOURCE, /project_filter/)
})

// P2 (§12): memory text, tags, sources and identifiers are user data and must be
// marked translate="no" so browser auto-translate never mutates stored content.
test('user data (content, tags, ids/sources) is marked translate=no', () => {
  // detailField value div carries a noTranslate flag (ids/keys/paths/session/source).
  assert.match(CLIENT_SOURCE, /translate: o\.noTranslate \? 'no' : undefined/)
  // record content and the tag list are wrapped with translate="no".
  assert.match(CLIENT_SOURCE, /overflowWrap: 'anywhere' \}, translate: 'no' \},\s*\n\s*record\.content/)
  assert.match(CLIENT_SOURCE, /flexWrap: 'wrap', gap: '6px' \}, translate: 'no' \}/)
  // every raw-identifier detail field opts into noTranslate.
  assert.match(CLIENT_SOURCE, /String\(record\.id \?\? '—'\), \{ mono: true, noTranslate: true \}/)
  assert.match(CLIENT_SOURCE, /record\.sourceMessageId \?\? '—', \{ mono: true, noTranslate: true \}/)
  // list row preview (title) and the trailing record id are also user data.
  assert.match(CLIENT_SOURCE, /h\('span', \{ translate: 'no' \}, uiPreview\(record\.content, 120\)\)/)
  assert.match(CLIENT_SOURCE, /overflowWrap: 'anywhere' \}, translate: 'no' \}, '#' \+ record\.id\)/)
})

test('expired filter excludes manually archived records even after their expiry',()=>{
  const {mod}=loadClient()
  const records=RECORDS.map(r=>r.archivedAt?{...r,expiresAt:SAMPLED_AT}:r)
  const ids=status=>mod.__test.filterRecords(records,{status,sampledAt:SAMPLED_AT}).map(r=>r.id)
  assert.deepEqual(ids('expired'),[300])
  assert.deepEqual(ids('manual'),[400])
  assert.deepEqual(ids('archived'),[300,400])
})

test('conflict comparison opens only loaded members, limits groups and clears on denial',()=>{
  const review=loadClient().mod.__test.conflictReview
  const group=[{id:'1',reason:'key',recordKey:'build.tool',projectKey:null,content:'one'},{id:'2',content:'two'}]
  const data={conflictGroups:[group,[{id:'3',reason:'lineage',content:'hidden'}]],memories:[{id:'1'}]}
  const opened=[]
  const tree=review(data,k=>k,id=>opened.push(id),1,()=>opened.push('more'))
  const text=JSON.stringify(tree)
  assert.match(text,/conflict_key/)
  assert.match(text,/conflict_missing/)
  assert.match(text,/build.tool/)
  assert.doesNotMatch(text,/hidden/)
  function walk(n){
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n!=='object') return
    if(n.type==='button') n.props.onClick()
    walk(n.children)
  }
  walk(tree)
  assert.deepEqual(opened,['1','more'])
  assert.equal(review(null,k=>k),null)
  assert.match(JSON.stringify(review(data,k=>k,()=>{},2)),/conflict_lineage/)
})

test('paged comparison exposes remote members and review excludes expired records',()=>{
  const {conflictReview,filterRecords}=loadClient().mod.__test
  const group=[{id:'22',reason:'key',projectKey:null,content:'test',more:true}]
  const tree=conflictReview({conflictGroups:[group],conflictTotal:12,conflictNext:10},k=>k,()=>{},10,()=>{},()=>{})
  for(const key of ['conflict_open','conflict_members','conflict_more']) assert.match(JSON.stringify(tree),new RegExp(key))
  const rows=[{id:'ok',review:true},{review:true,archivedAt:SAMPLED_AT},{review:true,expiresAt:SAMPLED_AT},{}]
  assert.deepEqual(filterRecords(rows,{status:'review',sampledAt:SAMPLED_AT}),[rows[0]])
})

test('owner detail fetched outside sample cannot survive refresh, late response or confirmation denial',async()=>{
  const ok=value=>({ok:true,json:async()=>value})
  const page={sampledAt:SAMPLED_AT,usageSince:SAMPLED_AT,memories:[],conflictTotal:1,
    conflictGroups:[[{id:'42',content:'preview',reason:'lineage',projectKey:null}]]}
  const record={id:'42',content:'protected detail',usage:{retrieved:1,confirmed:0,receipt:'once'}}
  const delayed=Promise.withResolvers()
  const client=loadClient(async url=>ok(url.includes('/web?')?page:{}))
  const slots=[],labels={}
  client.mod.apply(makeCtx(labels,slots))
  const render=()=>client.render(slots.find(s=>s.name==='main').entry.component)
  const refresh=()=>render().children[0].props.actions.children.at(-1).props.onClick()
  const click=(label)=>{
    function find(n){
      if(!n || typeof n!=='object') return
      if(n.type==='button' && n.children?.includes(label)) return n.props.onClick
      for(const child of Object.values(n)){
        const found=find(child)
        if(found) return found
      }
    }
    const action=find(render())
    assert.ok(action,label)
    return action()
  }
  await refresh()
  client.setFetch(async url=>url.includes('/web?')?ok(page):delayed.promise)
  click(labels.en.conflict_open+' #42')
  await refresh()
  delayed.resolve(ok({record}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.doesNotMatch(JSON.stringify(render()),/protected detail/)
  client.setFetch(async url=>url.endsWith('record=42')?ok({record}):{ok:false,status:403})
  click(labels.en.conflict_open+' #42')
  await new Promise(resolve=>setImmediate(resolve))
  assert.match(JSON.stringify(render()),/protected detail/)
  click(labels.en.usage_confirm)
  await new Promise(resolve=>setImmediate(resolve))
  assert.doesNotMatch(JSON.stringify(render()),/protected detail|preview/)
  assert.ok(JSON.stringify(render()).includes(labels.en.owner_required))
})

test('inventory exposes policy permissions before filters and clears them on denial', async () => {
  const ok = value => ({ ok: true, json: async () => value })
  const page = { sampledAt: new Date().toISOString(), memories: [], controls: { enabled: true, autoSave: false, autoRecall: true } }
  const client = loadClient(async () => ok(page))
  const slots = [], labels = {}
  client.mod.apply(makeCtx(labels, slots))
  const render = () => client.render(slots.find(s => s.name === 'main').entry.component)
  const refresh = () => render().children[0].props.actions.children.at(-1).props.onClick()
  const summary = () => render().children[1]?.children?.[0]
  await refresh()
  assert.equal(summary().type, 'summary')
  assert.match(summary().children.at(-1), /Memory on · Automatic writes off · Automatic recall allowed/)
  client.setFetch(async () => ok({ ...page, controls: { enabled: false, autoRecall: false } }))
  await refresh()
  assert.match(summary().children.at(-1), /Memory off · Automatic writes — · Automatic recall not allowed/)
  client.setFetch(async () => ({ ok: false, status: 503 }))
  await refresh()
  assert.ok(summary().children.at(-1).includes(labels.en.stale))
  client.setFetch(async () => ({ ok: false, status: 403 }))
  await refresh()
  assert.equal(render().children[1].props.role, 'alert')
  assert.doesNotMatch(JSON.stringify(render()), /Automatic recall not allowed|Memory controls/)
})
