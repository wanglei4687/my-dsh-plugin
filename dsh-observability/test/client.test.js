import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8')

// Same VM harness as ui-contract.test.js: load the browser IIFE so the pure
// U1/U2 state reducers can be exercised against synthetic fixtures.
function loadClient(documentValue = undefined) {
  let spec = null
  const sandbox = {
    window: { __ModuleLoader__: { load(s) { spec = s } } },
    require(name) {
      if (name === 'react') {
        return {
          createElement: (type, props, ...children) => ({ type, props, children }),
          useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
          useEffect: () => {},
          useRef: (init) => ({ current: init }),
          useCallback: (fn) => fn,
        }
      }
      throw new Error('unexpected require: ' + name)
    },
    console,
    URLSearchParams,
    URL,
    setTimeout,
    clearTimeout,
    document: documentValue,
  }
  vm.createContext(sandbox)
  vm.runInContext(clientSource, sandbox, { filename: 'client.js' })
  assert.ok(spec, 'window.__ModuleLoader__.load captured the module spec')
  return spec.factory(sandbox.require)
}

const cx = loadClient()
const plain = (x) => JSON.parse(JSON.stringify(x))

// ---------------------------------------------------------------------------
// U2 — run-list error reducer: a failed NEW filter clears old rows/cursor/pages
// and metrics, and never claims "same data"; an explicit/equivalent refresh of
// the SAME filter may retain stale rows (clearly labeled via error).

test('obsTraceListError: failed new filter clears old rows, cursor, more and error', () => {
  const prev = {
    key: '["","24h","all",0,0]', filter: '["","24h","all"]',
    traces: [{ traceId: 'a' }, { traceId: 'b' }], more: true, cursor: 'c1', disabled: false, error: null,
  }
  const out = cx.obsTraceListError(prev, { key: '["completed","24h","all",0,0]', filter: '["completed","24h","all"]', error: new Error('HTTP 500') })
  assert.deepEqual(plain(out.traces), [])
  assert.equal(out.cursor, null)
  assert.equal(out.more, false)
  assert.equal(out.disabled, false)
  assert.equal(out.filter, '["completed","24h","all"]')
  assert.equal(out.error.status ?? 500, 500)
})

test('obsTraceListError: same-filter refresh failure retains stale traces, flagged by error', () => {
  const prev = {
    key: '["completed","24h","all",0,0]', filter: '["completed","24h","all"]',
    traces: [{ traceId: 'a' }], more: false, cursor: null, disabled: false, error: null,
  }
  const out = cx.obsTraceListError(prev, { key: '["completed","24h","all",0,1]', filter: '["completed","24h","all"]', error: new Error('HTTP 503') })
  // Stale rows are retained so the user can still read the previous results,
  // but the error flag makes the staleness visible.
  assert.deepEqual(plain(out.traces).map(r => r.traceId), ['a'])
  assert.equal(out.key, '["completed","24h","all",0,1]')
  assert.ok(out.error)
})

test('obsTraceListError: owner 401/403 clears even when the filter is unchanged', () => {
  const prev = {
    key: 'k', filter: 'f', traces: [{ traceId: 'a' }], more: false, cursor: null, disabled: false, error: null,
  }
  const out = cx.obsTraceListError(prev, { key: 'k', filter: 'f', error: new Error('HTTP 401'), owner: true })
  assert.deepEqual(plain(out.traces), [])
  assert.equal(out.cursor, null)
  assert.ok(out.error)
})

test('obsTraceListError: disabled clears old rows and marks the list disabled', () => {
  const prev = { key: 'k', filter: 'f', traces: [{ traceId: 'a' }], more: false, cursor: null, disabled: false, error: null }
  const out = cx.obsTraceListError(prev, { key: 'k', filter: 'f', disabled: true })
  assert.deepEqual(plain(out.traces), [])
  assert.equal(out.disabled, true)
  assert.equal(out.error, null)
})

// ---------------------------------------------------------------------------
// U1 — TraceDetail denial: 401/403 must clear cached run/span/event state and
// pending selection, cancel/invalidate late responses, and render the full
// denial before any header/copy/tree.

test('trace detail denial clears cached run, span, event and pending state (structural)', () => {
  // On owner-required the detail must reset every cached tree/selection before
  // returning, so no span/event/tree fragment survives into the next attempt.
  for (const token of [
    'setData(null)', 'setDrawerId(null)', 'setGroupOpen(new Set())',
    'setLowOpen(new Set())', 'setTreeOpen({})', 'setGlow(false)',
  ]) {
    assert.match(clientSource, new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'client.js must call ' + token)
  }
  // The full denial renders before the header/copy/tree: owner returns the
  // denial element as the whole render, never a header above a retained tree.
  assert.match(clientSource, /if \(owner\) return/)
  assert.match(clientSource, /obs_retry/)
})

test('trace detail retry requires a fresh authorized load, not a cache replay (structural)', () => {
  // The owner denial offers a retry that flips owner off and forces a refetch
  // (tick bump), so an authorized retry re-issues the detail request.
  assert.match(clientSource, /setOwner\(false\)/)
  assert.match(clientSource, /setTick\(/)
})

// ---------------------------------------------------------------------------
// U6 — polling cadence and the hidden-tab gate.

test('polling: detail polls only while running (10s); list polls running 10s / terminal 8s (structural)', () => {
  // plan:140-153 — the run DETAIL stops auto-polling once terminal; the LIST keeps
  // 8s terminal / 10s running. TraceDetail's loader schedules only on `running`.
  assert.match(clientSource, /if \(running && !obsHidden\(\)\) timer = setTimeout\(load, 10000\)/)
  // TracesView's list loader keeps both cadences and never schedules after a
  // load-more page (loadedMoreRef).
  assert.match(clientSource, /if \(!loadedMoreRef\.current && !obsHidden\(\)\) timer = setTimeout\(load, running \? 10000 : 8000\)/)
  assert.doesNotMatch(clientSource, /if \(running && !loadedMoreRef\.current && !obsHidden\(\)\) timer = setTimeout\(load, 10000\)/)
})

test('hidden gate: load skips the request at start; visible restores (structural)', () => {
  // U6: both list and detail loaders return immediately when the tab is hidden,
  // so a timer firing under a hidden tab never issues a request. The guard must
  // sit at the very top of each loader, before any get().
  const hiddenGuards = clientSource.split('if (obsHidden()) return').length - 1
  assert.equal(hiddenGuards, 2, 'both loaders must skip hidden requests at their start')
  // Re-becoming visible bumps the refresh generation (tick), which re-runs the
  // loaders. Both views register a visibilitychange handler.
  const visHandlers = clientSource.split("document.addEventListener('visibilitychange',onVis)").length - 1
  assert.equal(visHandlers, 2, 'both views restore polling on visibilitychange')
  // TraceDetail restores unconditionally (no pagination to preserve).
  assert.match(clientSource, /if \(!document\.hidden\) setTick\(n => n\+1\)/)
  // TracesView must NOT silently drop already-loaded pages: it skips the refetch
  // tick once the user has loaded more.
  assert.match(clientSource, /if \(!document\.hidden && !loadedMoreRef\.current\) setTick\(n => n\+1\)/)
})

// ---------------------------------------------------------------------------
// U7 — responsive trace detail grid (container queries, not window width).

test('obsTraceGridColumns: narrow single-column, wide 300px inspector at 360/768/900/1120', () => {
  assert.equal(cx.obsTraceGridColumns(360, true), 'minmax(0,1fr)')
  assert.equal(cx.obsTraceGridColumns(768, true), 'minmax(0,1fr) 300px')
  assert.equal(cx.obsTraceGridColumns(900, true), 'minmax(0,1fr) 300px')
  assert.equal(cx.obsTraceGridColumns(1120, true), 'minmax(0,1fr) 300px')
  // No inspector open, or a non-finite width, always collapses to one column.
  assert.equal(cx.obsTraceGridColumns(1120, false), 'minmax(0,1fr)')
  assert.equal(cx.obsTraceGridColumns(Number.NaN, true), 'minmax(0,1fr)')
})

test('trace detail uses container queries and a fluid drawer, not fixed 300px (structural)', () => {
  // Container queries (not window.innerWidth) decide the layout; the drawer is
  // fluid (width:100%; max-width:300px) so a narrow container stacks without
  // horizontal overflow, and the wide layout keeps minmax(0,1fr) so the trace
  // content is never compressed.
  assert.match(clientSource, /container-type:inline-size/)
  assert.match(clientSource, /@container \(min-width:'\+OBS_TRACE_INSPECTOR_BREAKPOINT\+'px\)/)
  assert.match(clientSource, /\.obsTraceDrawer\{width:100%;max-width:300px;box-sizing:border-box\}/)
  assert.match(clientSource, /grid-template-columns:minmax\(0,1fr\) 300px/)
  assert.match(clientSource, /className:'obsTraceDetail'/)
  assert.match(clientSource, /className:'obsTraceDetailGrid'\+\(drawerSpan\?' obsTraceDetailHasInspector':''\)/)
  // No fixed inline 300px width remains on the drawer (now handled by CSS).
  assert.doesNotMatch(clientSource, /width:'300px'/)
})

test('run-detail drawer is explicitly 1120px so the 672px container breakpoint fires (structural)', () => {
  // TracesView renders the run-detail uiDetailDrawer with an explicit width of
  // 1120 (the shared component caps it at 100vw). The drawer body applies 16px
  // padding on each side, so the trace container's inline-size is 1120 - 2*16
  // = 1088px, which clears the 672px breakpoint → two-column inspector on
  // desktop. On a 360px viewport the 100vw cap yields 360px (content 328px <
  // 672) → single column, no horizontal overflow.
  assert.match(clientSource, /trace_drawer_close'\),width:1120,fallbackFocusRef:listRef,hostRef\}/)
  assert.ok(1120 - 32 >= 672) // 1088px actual content width reaches the breakpoint
  assert.ok(360 - 32 < 672) // 328px actual content width stays single-column
  // The shared uiDetailDrawer default width is NOT changed (520px stays intact).
  assert.match(clientSource, /width \?\? 520/)
})

// ---------------------------------------------------------------------------
// U6 — cost refresh: independent generation, only window-scoped.

test('cost request scoped to its own window with an independent refresh generation (structural)', () => {
  // The overview/cost request uses only the window key, independent of the run
  // filter's status/scope/session/cursor/selection.
  assert.match(clientSource, /\/observability\/overview\?'\+obsCostQuery\(windowKey\)/)
  assert.match(clientSource, /const filterKey = JSON\.stringify\(\[status,windowKey,scope,sessionId\]\)/)
  // costRevision is the independent generation a user can bump (the metric
  // refresh button); the cost effect depends on [windowKey, t, costRevision,
  // revision, owner] so denial stops requests and retry refreshes cost.
  assert.match(clientSource, /const \[costRevision,setCostRevision\] = useState\(0\)/)
  assert.match(clientSource, /setCostRevision\(n => n\+1\)/)
  assert.match(clientSource, /},\[windowKey,t,costRevision,revision,owner\]\)/)
  // No run filter/selection token leaks into the cost effect deps.
  assert.doesNotMatch(clientSource, /},\[windowKey,t,costRevision,revision,status/)
  assert.doesNotMatch(clientSource, /},\[windowKey,t,costRevision,revision,scope/)
})

// ---------------------------------------------------------------------------
// U6 — cost failure keeps the same-window old value, flags stale, and never
// uses the failure time as a sample time. The sample time is gated on a key
// match. Outer Dashboard revision also refreshes cost.

test('cost failure keeps same-window value + stale, never failure-time sample (structural)', () => {
  // On error the effect reuses the previous data/at for the SAME window.
  assert.match(clientSource, /data: prev\?\.key === windowKey \? prev\.data : null/)
  assert.match(clientSource, /at: prev\?\.key === windowKey \? prev\.at : null/)
  assert.match(clientSource, /stale: true/)
  // On success the fetch time becomes the sample time and stale clears.
  assert.match(clientSource, /setCost\(\{key:windowKey, data, at: Date\.now\(\), error: null, stale: false\}\)/)
  // The sample time is only shown when the cost object matches the window.
  assert.match(clientSource, /\(cost\?\.key === windowKey && cost\?\.at\) \? uiFmtTime\(cost\.at\) : '—'/)
  // Explicit stale label exists and is wired.
  assert.match(clientSource, /costStale && h\('span',\{style:\{fontSize:'12px',color:UI\.warn\}\},t\('obs_cost_stale'\)\)/)
})

test('list manual refresh keeps old rows + Refreshing; drawer close never refetches (structural)', () => {
  // Same filter identity keeps the loaded list visible; only a generation bump
  // shows a "Refreshing" note instead of unmounting to full loading.
  assert.match(clientSource, /list\.filter === filterKey/)
  assert.match(clientSource, /list\.key !== listKey && uiLoading\(t\('refreshing'\)\)/)
  // Load-more pauses auto-refresh, announced to the user.
  assert.match(clientSource, /loadedMoreRef\.current && uiLoading\(t\('auto_refresh_paused'\)\)/)
  // Closing the run detail must NOT bump the list generation.
  assert.match(clientSource, /const closeDrawer = \(\) => \{ setSelected\(null\) \}/)
  assert.doesNotMatch(clientSource, /const closeDrawer = \(\) => \{ setSelected\(null\); setLocalRevision\(v => v\+1\) \}/)
})

// ---------------------------------------------------------------------------
// U7 — 36px targets, Back-to-tree replacement view, nested-modal Escape IME.

test('trace chip buttons and span close meet 36px minimum targets (structural)', () => {
  // traceChipBtnStyle sets minHeight:36px so the tasks/runtime toggle and
  // load-more controls are 36px-tall targets.
  assert.match(clientSource, /traceChipBtnStyle = \{/)
  assert.match(clientSource, /minHeight:'36px', lineHeight:1\.35/)
  // Span ✕ close has an accessible name and a 36px minimum width.
  assert.match(clientSource, /ariaLabel:t\('trace_drawer_close'\),style:\{minWidth:'36px'\}/)
})

test('trace detail measures its container and swaps to Back-to-tree under 672px (structural)', () => {
  // Breakpoint is 672 (was 640) so the tree keeps >=360px in two-column layout.
  assert.match(clientSource, /OBS_TRACE_INSPECTOR_BREAKPOINT = 672/)
  assert.match(clientSource, /@container \(min-width:'\+OBS_TRACE_INSPECTOR_BREAKPOINT\+'px\)/)
  // The detail container is measured with a ResizeObserver, not window width.
  assert.match(clientSource, /const \[narrow,setNarrow\] = useState\(false\)/)
  assert.match(clientSource, /new ResizeObserver\(/)
  assert.match(clientSource, /setNarrow\(w > 0 && w < OBS_TRACE_INSPECTOR_BREAKPOINT\)/)
  assert.match(clientSource, /ref:containerRef,style:\{minWidth:0\}/)
  // Under the breakpoint the tree is replaced by the inspector + "Back to tree".
  assert.match(clientSource, /narrow && drawerSpan/)
  assert.match(clientSource, /t\('trace_back_to_tree'\)/)
  // The inspector heading is focused on open for keyboard/screen-reader users.
  assert.match(clientSource, /const headingRef = useRef\(null\)/)
  assert.match(clientSource, /ref:headingRef,tabIndex:-1,style:\{display:'flex',alignItems:'center',gap:'7px',marginBottom:'8px',outline:'none'\}/)
})

test('nested-modal Escape ignores IME composition and already-handled events (structural)', () => {
  // The span drawer's Escape (document capture) refuses to fire mid-IME
  // composition (isComposing / keyCode 229) or when an inner handler already
  // handled the event (defaultPrevented), so it can't steal the host composer.
  assert.match(clientSource, /e\.key === 'Escape' && !e\.isComposing && !e\.defaultPrevented && e\.keyCode !== 229/)
})

// ---------------------------------------------------------------------------
// Behavioral tests: a stateful hook harness (setState re-renders, effects run
// with cleanup) + a controllable fetch/clock/document, so U1/U2/U6 assertions
// exercise the actual load/commit flow instead of source tokens. No DOM/layout.
// ---------------------------------------------------------------------------

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function hostNodes(tree, out = []) {
  if (!tree || typeof tree !== 'object') return out
  if (typeof tree.type === 'string') out.push(tree)
  for (const c of tree.props?.children ?? []) hostNodes(c, out)
  return out
}
function findHost(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null
  if (typeof tree.type === 'string' && predicate(tree)) return tree
  for (const c of tree.props?.children ?? []) {
    const found = findHost(c, predicate)
    if (found) return found
  }
  return null
}
function textOf(node, out = []) {
  if (typeof node === 'string') { out.push(node); return out }
  if (!node || typeof node !== 'object') return out
  for (const c of node.props?.children ?? []) textOf(c, out)
  return out
}

// Stateful React + controllable env. fetchImpl receives (url, opts) and must
// return a Promise; we record calls and expose a resolve() to settle each one.
function behavioralRuntime(fetchImpl, { hidden = false } = {}) {
  const listeners = new Map()
  const document = {
    hidden,
    activeElement: null,
    addEventListener(type, fn, capture) { listeners.set(type + (capture ? '|capture' : '|bubble'), fn) },
    removeEventListener(type, fn, capture) { const k = type + (capture ? '|capture' : '|bubble'); if (listeners.get(k) === fn) listeners.delete(k) },
    dispatch(type, event = {}) { const fn = listeners.get(type + '|bubble') ?? listeners.get(type + '|capture'); if (fn) fn(event) },
  }
  const timers = new Map()
  let timerSeq = 0
  const setTimeout = (fn, ms) => { const id = ++timerSeq; timers.set(id, { fn, ms }); return id }
  const clearTimeout = (id) => { timers.delete(id) }
  let current = null
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) { return { type, props: { ...(props ?? {}), children: children.flat(Infinity) } } },
    useState(initial) { return current.useState(initial) },
    useRef(initial) { return current.useRef(initial) },
    useEffect(fn, deps) { return current.useEffect(fn, deps) },
    useCallback(fn) { return fn },
  }
  function render(component, initialProps) {
    const hooks = []
    let props = initialProps
    let tree = null
    let hookIndex = 0
    let pending = []
    const api = {
      useState(initial) {
        const index = hookIndex++
        if (!hooks[index]) hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
        return [hooks[index].value, update => { hooks[index].value = typeof update === 'function' ? update(hooks[index].value) : update }]
      },
      useRef(initial) {
        const index = hookIndex++
        if (!hooks[index]) hooks[index] = { current: initial }
        return hooks[index]
      },
      useEffect(fn, deps) {
        const index = hookIndex++
        const previous = hooks[index]
        const changed = !previous || !deps || deps.length !== previous.deps?.length || deps.some((v, i) => !Object.is(v, previous.deps[i]))
        hooks[index] = { ...previous, deps }
        if (changed) pending.push({ index, fn })
      },
    }
    function commit() {
      for (const node of hostNodes(tree)) {
        if (node.props.ref && typeof node.props.ref === 'object')
          node.props.ref.current ??= { className: node.props.className }
      }
      const effects = pending; pending = []
      for (const e of effects) hooks[e.index].cleanup?.()
      for (const e of effects) hooks[e.index].cleanup = e.fn()
    }
    const result = {
      render(nextProps = props) {
        props = nextProps
        current = api
        hookIndex = 0
        tree = component(props)
        current = null
        commit()
        return tree
      },
      get tree() { return tree },
      unmount() { for (const h of hooks) h?.cleanup?.() },
    }
    // Render once immediately so mount effects run synchronously, matching how
    // the callers expect `render(component, props)` to behave.
    result.render(initialProps)
    return result
  }
  return { React, document, setTimeout, clearTimeout, timers, render, listeners }
}

function loadBehavioralClient(fetchImpl, env = {}) {
  const rt = behavioralRuntime(fetchImpl, env)
  let spec = null
  const sandbox = {
    window: { __ModuleLoader__: { load(s) { spec = s } } },
    require(name) { if (name === 'react') return rt.React; throw new Error('unexpected require: ' + name) },
    console, URLSearchParams, URL, AbortController,
    fetch: fetchImpl,
    document: rt.document,
    ResizeObserver: env.ResizeObserver,
    setTimeout: rt.setTimeout,
    clearTimeout: rt.clearTimeout,
  }
  vm.createContext(sandbox)
  vm.runInContext(clientSource, sandbox, { filename: 'client.js' })
  assert.ok(spec, 'window.__ModuleLoader__.load captured the module spec')
  const mod = spec.factory(sandbox.require)
  return { ...mod, rt }
}

const okJson = (data) => ({ ok: true, status: 200, json: async () => data })
const httpErr = (status) => ({ ok: false, status })
const flush = () => new Promise(r => setImmediate(r))

test('U6 behavioral: 100 terminal runs trigger zero per-row detail requests', async () => {
  const calls = []
  const pending = []
  const fetchImpl = (url, opts) => { calls.push(url); const d = deferred(); pending.push(d); return d.promise }
  const cx2 = loadBehavioralClient(fetchImpl)
  const t = k => k
  const api = cx2.rt.render(cx2.TracesView, { t, sessionId: undefined, revision: 0, setLastLoadedAt: () => {} })
  // Cost + list effects fire synchronously on mount (exactly two requests).
  assert.equal(calls.length, 2)
  const traces = Array.from({ length: 100 }, (_, i) => ({ traceId: 't' + i, status: 'completed', durationMs: 100, startedMs: 0, endedMs: 100 }))
  const listIdx = calls.findIndex(u => u.startsWith('/observability/traces?'))
  const costIdx = calls.findIndex(u => u.startsWith('/observability/overview?'))
  assert.notEqual(listIdx, -1)
  assert.notEqual(costIdx, -1)
  pending[listIdx].resolve(okJson({ traces, more: false }))
  pending[costIdx].resolve(okJson({ tiers: [], unpriced: 0, attempts: 0, costKnown: 0 }))
  await flush()
  api.render()
  // The enrichment effect is gone: with 100 rows there must be NO
  // /observability/trace?traceId=...&limit=1 fan-out, only the two page calls.
  assert.equal(calls.length, 2)
  assert.ok(calls.every(u => !u.includes('/observability/trace?traceId=')), 'no per-row detail enrichment fan-out')
  // The list loaded all 100 runs: the Completed metric's "loaded runs" hint is
  // rendered inline (via the direct uiMetrics([...]) call), so it is a direct
  // child text. TraceList's own labels live inside a function component and are
  // not reachable by the shallow textOf walker, so we assert on the metric hint.
  assert.ok(textOf(api.tree).some(s => s.includes('obs_loaded_runs')), 'loaded-runs metric hint rendered')
})

test('U6 behavioral: running list polls at 10s, terminal list at 8s (fake clock)', async () => {
  async function pollFor(status) {
    const calls = []
    const pending = []
    const fetchImpl = (url) => { calls.push(url); const d = deferred(); pending.push(d); return d.promise }
    const cx2 = loadBehavioralClient(fetchImpl)
    const api = cx2.rt.render(cx2.TracesView, { t: k => k, sessionId: undefined, revision: 0, setLastLoadedAt: () => {} })
    const listIdx = calls.findIndex(u => u.startsWith('/observability/traces?'))
    const costIdx = calls.findIndex(u => u.startsWith('/observability/overview?'))
    pending[listIdx].resolve(okJson({ traces: [{ traceId: 'a', status, durationMs: 100, startedMs: 0, endedMs: 100 }], more: false }))
    pending[costIdx].resolve(okJson({}))
    await flush()
    api.render()
    const scheduled = [...cx2.rt.timers.values()].map(x => x.ms)
    return { scheduled, calls }
  }
  const running = await pollFor('running')
  assert.ok(running.scheduled.includes(10000), 'running list schedules 10s poll')
  const terminal = await pollFor('completed')
  assert.ok(terminal.scheduled.includes(8000), 'terminal list schedules 8s poll')
})

test('U6 behavioral: hidden tab skips the list request; visible restores once', async () => {
  const calls = []
  const pending = []
  const fetchImpl = (url) => { calls.push(url); const d = deferred(); pending.push(d); return d.promise }
  const cx2 = loadBehavioralClient(fetchImpl, { hidden: true })
  const api = cx2.rt.render(cx2.TracesView, { t: k => k, sessionId: undefined, revision: 0, setLastLoadedAt: () => {} })
  // The list load's top-of-load gate skips the request entirely while hidden.
  // (The cost effect is not a poll; it is a one-shot window-scoped request and
  // is not part of the list cadence, so it is deliberately excluded below.)
  assert.equal(calls.filter(u => u.startsWith('/observability/traces?')).length, 0)
  // Become visible → the visibilitychange handler bumps the refresh generation,
  // which re-runs the list effect exactly once.
  cx2.rt.document.hidden = false
  cx2.rt.document.dispatch('visibilitychange')
  api.render()
  await flush()
  assert.equal(calls.filter(u => u.startsWith('/observability/traces?')).length, 1)
  // Resolve it and confirm no further automatic refresh storm.
  pending.forEach(d => d.resolve(okJson({ traces: [], more: false })))
  await flush()
  api.render()
  assert.equal(calls.filter(u => u.startsWith('/observability/traces?')).length, 1, 'no request storm after a single visibility restore')
})

test('U1 behavioral: 403 renders full denial before detail; fresh retry recovers', async () => {
  const calls = []
  const pending = []
  const fetchImpl = (url) => { calls.push(url); const d = deferred(); pending.push(d); return d.promise }
  const cx2 = loadBehavioralClient(fetchImpl)
  const api = cx2.rt.render(cx2.TraceDetail, { traceId: 't1', t: k => k, revision: 0 })
  assert.equal(calls.length, 1)
  // Deny: 403 must clear cached data and render ONLY the denial, no header/tree.
  pending[0].resolve(httpErr(403))
  await flush()
  api.render()
  const deniedText = textOf(api.tree).join(' ')
  assert.ok(deniedText.includes('obs_owner_required'), 'denial message rendered')
  assert.ok(!deniedText.includes('trace_run_title'), 'no run header rendered during denial')
  // Fresh authorized retry (the denial button) refetches and recovers.
  const retry = findHost(api.tree, n => n.type === 'button' && textOf(n).join('').includes('obs_retry'))
  assert.ok(retry, 'retry button present')
  retry.props.onClick()
  api.render()
  await flush()
  assert.equal(calls.length, 2)
  pending[1].resolve(okJson({ trace: { traceId: 't1', status: 'completed' }, spans: [], events: [] }))
  await flush()
  api.render()
  const okText = textOf(api.tree).join(' ')
  assert.ok(okText.includes('trace_run_title'), 'detail recovered after authorized retry')
  assert.ok(!okText.includes('obs_owner_required'), 'denial cleared')
})

// ---------------------------------------------------------------------------
// U7/P2 — inline i18n coverage + user-data translate="no" (§12). Both en and zh
// are registered INLINE by apply, so the source object literals are the source
// of truth. Every STATIC t('key') must resolve in both; the renderers that emit
// user data (span/routine names, model chips, trace ids) must mark translate="no".

function extractInlineDict(source, name) {
  const m = source.match(new RegExp('\\n    const ' + name + ' = (\\{[\\s\\S]*?\\n    \\})'))
  assert.ok(m, 'inline ' + name + ' dict not found in source')
  return new Function('return (' + m[1] + ')')()
}

function staticTKeys(source) {
  const keys = new Set()
  for (const m of source.matchAll(/\bt\(\s*(['"`])([\s\S]*?)\1\s*\)/g)) {
    const key = m[2]
    if (key && !key.includes('${') && !/[\s.]/.test(key)) keys.add(key)
  }
  return keys
}

test('inline en/zh locale dicts expose identical keys', () => {
  const en = extractInlineDict(clientSource, 'en')
  const zh = extractInlineDict(clientSource, 'zh')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

test('published locale JSON cannot drift from the registered inline dictionaries', () => {
  for (const language of ['en', 'zh']) {
    const inline = extractInlineDict(clientSource, language)
    const published = JSON.parse(readFileSync(join(here, '..', 'locale', language + '.json'), 'utf8'))
    assert.deepEqual(published.ui, inline, `locale/${language}.json must match the registered ${language} dictionary`)
  }
})

test('every static t() key resolves in both inline en and zh dicts', () => {
  const en = extractInlineDict(clientSource, 'en')
  const zh = extractInlineDict(clientSource, 'zh')
  const keys = [...staticTKeys(clientSource)]
  assert.ok(keys.length > 100, 'expected a large static key surface, got ' + keys.length)
  for (const key of keys) {
    assert.ok(key in en, 'missing en key: ' + key)
    assert.ok(key in zh, 'missing zh key: ' + key)
  }
})

test('user data (span/routine names, model chips, trace ids) is marked translate=no', () => {
  // Span/routine name in the trace tree.
  assert.match(clientSource, /traceSpanName\(span,t\),translate:'no'/)
  // Model chips pass noTranslate through traceChip.
  assert.match(clientSource, /translate:noTranslate \? 'no' : undefined/)
  assert.match(clientSource, /traceChip\(m\.count > 1 \? m\.model\+' ×'\+m\.count : m\.model,m\.model,m\.model,undefined,true\)/)
  // Trace id short-hand is wrapped so the localized label still translates.
  assert.match(clientSource, /h\('span',\{translate:'no'\},uiShortId\(trace\.traceId,12\)\)/)
})

test('workflow panel renders localized agent usage and historical coverage without fetching details',()=>{
  const total={failureWarnings:1,matchedSuccesses:2,tokens:120,calls:2,completed:1,tools:1,retries:0,legacyCalls:1,unpriced:1,
    durationMs:4000,costs:{'USD provider':0.1},signals:[{key:'maxTokens',level:'limit'}]}
  const agents=['lead','child'].map(sid=>({...total,sid,status:'completed',models:['example/model']}))
  for (const lang of ['en','zh']) {
    const labels=extractInlineDict(clientSource,lang)
    const tree=cx.workflowPanel({agents,total,truncated:true},()=>{},key=>labels[key])
    const text=JSON.stringify(tree)
    for(const key of ['wf_title','wf_legacy','wf_partial','wf_limit','wf_child','wf_failureLoop','wf_matchedSuccess']) assert.ok(text.includes(labels[key]))
    assert.match(text,/example\/model/)
    assert.match(text,/USD provider/)
  }
})

test('live context panel distinguishes a partial preview from native pruning and unknown data', () => {
  const render = value => JSON.stringify(cx.contextPanel(value,k=>k))
  const base = {measuredAt:Date.now(),tokens:900,budget:1000}
  const shadow = render({...base,mode:'shadow',action:'proposed',preview:{savings:123,candidates:2,partial:true}})
  const fallback = render({...base,mode:'shadow',action:'no-gain',reserve:200,previewOnly:true})
  assert.match(fallback,/ctx_reserve/)
  assert.match(fallback,/ctx_fallback/)
  assert.doesNotMatch(shadow,/ctx_fallback/)
  assert.match(shadow,/ctx_savings/)
  assert.match(shadow,/ctx_partial/)
  assert.doesNotMatch(shadow,/ctx_count/)
  const prune = render({...base,mode:'prune',action:'pruned',pruned:1})
  assert.match(prune,/ctx_count/)
  assert.doesNotMatch(prune,/ctx_savings/)
  assert.match(render(null),/unknown/)
})

test('repeat metric labels lower bounds and hides missing or model-filtered counts',()=>{
  const data={toolsIncluded:true,reliability:{repeatedToolErrors:3,repeatsPartial:true}}
  for(const lang of ['en','zh']){
    const labels=extractInlineDict(clientSource,lang)
    const text=JSON.stringify(cx.repeatMetric(data,k=>labels[k]))
    assert.ok(text.includes(labels.repeated_tool_errors))
    assert.match(text,/≥ 3/)
  }
  assert.equal(cx.repeatMetric({...data,toolsIncluded:false}),null)
  assert.equal(cx.repeatMetric({toolsIncluded:true,reliability:{}}),null)
})

test('trend panel hides filtered tools and preserves unknown time and partial coverage',()=>{
  const data={toolsIncluded:true,toolTrend:{warnings:1,matched:0,unmatched:1,meanMs:null,partial:true,
    buckets:[{start:1000,errors:0,ended:0}],causes:{}}}
  const text=JSON.stringify(cx.trendPanel(data,k=>k))
  assert.match(text,/trend_partial/)
  assert.match(text,/trend_unmatched/)
  assert.doesNotMatch(text,/NaN|0ms/)
  assert.equal(cx.trendPanel({...data,toolsIncluded:false},k=>k),null)
})

test('Timeline separates partial measured reductions from preview and unknown recovery cost',()=>{
  const value={mode:'shadow',action:'proposed',tokens:10,budget:11,preview:{savings:5,candidates:1},
    accounting:{pairs:1,reductionTokens:-2,partial:true,pages:1,readTokens:null}}
  const text=JSON.stringify(cx.contextPanel(value,k=>k))
  for(const key of ['ctx_savings','ctx_reduction','ctx_pairs','ctx_incomplete','ctx_read_tokens','ctx_pages']) assert.ok(text.includes(key))
  assert.match(text,/-2/)
  assert.match(text,/—/)
})

function componentIn(tree, name) {
  if (tree?.type?.name === name) return tree
  for (const child of tree?.props?.children ?? []) {
    const found = componentIn(child, name)
    if (found) return found
  }
}

function clickLabel(api, label) {
  const button = findHost(api.tree, n => n.type === 'button' && textOf(n).join('') === label)
  assert.ok(button, label)
  button.props.onClick()
}

test('detail observes the loaded panel, closes on event denial and cancels its pending poll', async () => {
  const requests = []
  let resize, observed, disconnected = false, denied = 0
  const client = loadBehavioralClient((url,{signal}) => {
    const req = {...deferred(),signal}
    requests.push(req)
    return req.promise
  }, {ResizeObserver:class {
    constructor(fn) { resize = fn }
    observe(el) { observed = el.className }
    disconnect() { disconnected = true }
  }})
  const span = {spanId:'s',kind:'agent.run',status:'completed',attributes:{}}
  const detail = client.rt.render(client.TraceDetail, {traceId:'t',t:k=>k,onDenied:()=>denied++})
  requests[0].resolve(okJson({trace:{traceId:'t',status:'running'},spans:[span],events:[],more:true,nextCursor:'c'}))
  await flush()
  detail.render()
  assert.equal(observed,'obsTraceDetail')
  resize([{contentRect:{width:360}}])
  componentIn(detail.tree,'TraceTaskTree').props.onOpenSpan(span)
  detail.render()
  assert.match(textOf(detail.tree).join(' '),/trace_back_to_tree/)
  const drawer = componentIn(detail.tree,'TraceDrawer')
  const panel = client.rt.render(drawer.type,drawer.props)
  clickLabel(panel,'trace_view_events')
  panel.render()
  clickLabel(panel,'trace_events_load_more')
  clickLabel(panel,'trace_events_load_more')
  assert.equal(requests.length,2)
  requests[1].resolve(httpErr(403))
  await flush()
  detail.render()
  assert.equal(denied,1)
  assert.equal(disconnected,true)
  assert.equal(client.rt.timers.size,0)
  assert.match(textOf(detail.tree).join(' '),/obs_owner_required/)
  assert.equal(componentIn(detail.tree,'TraceDrawer'),undefined)
  panel.unmount()
  detail.unmount()
})

test('trace page denial discards selection and late costs until an explicit fresh read', async () => {
  const requests = []
  const client = loadBehavioralClient((url,{signal}) => {
    const req = {...deferred(),url,signal}
    requests.push(req)
    return req.promise
  })
  const api = client.rt.render(client.TracesView,{t:k=>k,revision:0})
  const first = requests.find(r=>r.url.includes('/traces?'))
  const cost = requests.find(r=>r.url.includes('/overview?'))
  first.resolve(okJson({traces:[{traceId:'old'}],more:true,nextCursor:'next'}))
  await flush()
  api.render()
  const list = componentIn(api.tree,'TraceList')
  list.props.onOpen('old')
  list.props.onLoadMore()
  list.props.onLoadMore()
  assert.equal(requests.length,3)
  requests[2].resolve(httpErr(401))
  await flush()
  api.render()
  assert.equal(cost.signal.aborted,true)
  cost.resolve(okJson({}))
  await flush()
  client.rt.document.dispatch('visibilitychange')
  api.render()
  assert.equal(requests.length,3)
  clickLabel(api,'obs_retry')
  api.render()
  assert.equal(requests.length,5)
  assert.equal(componentIn(api.tree,'TraceDetail'),undefined)
  assert.doesNotMatch(JSON.stringify(api.tree),/"old"/)
  requests.findLast(r=>r.url.includes('/traces?')).resolve(okJson({traces:[{traceId:'new'}]}))
  await flush()
  api.render()
  assert.equal(componentIn(api.tree,'TraceList').props.list.traces[0].traceId,'new')
  api.unmount()
})

test('trace list keeps similar model identifiers distinguishable and unreviewed text readable', async () => {
  const models = ['provider/shared-prefix-for-both-models-alpha','provider/shared-prefix-for-both-models-beta']
  const client = loadBehavioralClient(async url => okJson(url.includes('/traces?')
    ? {traces:[{traceId:'t',status:'completed',models}],more:false} : {}))
  const en = JSON.parse(readFileSync(join(here,'..','locale','en.json'),'utf8')).ui
  const api = client.rt.render(client.TracesView,{t:k=>en[k] ?? k,revision:0})
  await flush()
  api.render()
  const metric = findHost(api.tree,n=>typeof n.props.title==='string' && n.props.title.includes('loaded runs match'))
  assert.equal(metric.props.title,'1 loaded runs match the current filters')
  const list = componentIn(api.tree,'TraceList')
  const tree = list.type(list.props)
  const row = componentIn(tree,'uiListRow')
  for (const model of models) {
    const chip = findHost(row.props.meta,n=>n.props.title===model)
    assert.equal(chip.props.style.overflowWrap,'anywhere')
    assert.equal(chip.props.style.whiteSpace,'normal')
    assert.equal(textOf(chip).join(''),model)
  }
  const verdict = findHost(row.props.title,n=>n.props.title===en.trace_verdict_unknown_title)
  assert.match(verdict.props.style.color,/dsw-alias-label-primary/)
  api.unmount()
})

test('workflow traces expose one clearly scoped cost refresh without duplicating the dashboard refresh', async () => {
  const calls = []
  const client = loadBehavioralClient(async url => {
    calls.push(url)
    return okJson(url.includes('/traces?') ? {traces:[],more:false} : {})
  })
  const props = {t:k=>k,revision:0}
  const api = client.rt.render(client.TracesView,props)
  await flush()
  api.render()
  assert.equal(calls.length,2)
  assert.equal(findHost(api.tree,n=>n.type==='button' && textOf(n).join('')==='refresh'),null)
  clickLabel(api,'obs_refresh_cost')
  api.render()
  assert.equal(calls.length,3)
  assert.ok(calls[2].includes('/overview?'))
  await flush()
  api.render({...props,revision:1})
  assert.equal(calls.length,5)
  assert.ok(calls.slice(3).some(url=>url.includes('/traces?')))
  assert.ok(calls.slice(3).some(url=>url.includes('/overview?')))
  api.unmount()
})

test('cost refresh keeps authorized rows on 503 but rejects concurrent list success on 403', async () => {
  const requests = []
  const client = loadBehavioralClient(url => {
    const req = {...deferred(),url}
    requests.push(req)
    return req.promise
  })
  const props = {t:k=>k,revision:0}
  const api = client.rt.render(client.TracesView,props)
  const settle = async (index, cost, id) => {
    const batch = requests.slice(index)
    batch.find(r=>r.url.includes('/overview?')).resolve(cost)
    batch.find(r=>r.url.includes('/traces?')).resolve(okJson({traces:[{traceId:id}]}))
    await flush()
    api.render()
  }
  await settle(0,okJson({}),'first')
  api.render({...props,revision:1})
  await settle(2,httpErr(503),'second')
  assert.equal(componentIn(api.tree,'TraceList').props.list.traces[0].traceId,'second')
  assert.match(textOf(api.tree).join(' '),/obs_cost_stale/)
  api.render({...props,revision:2})
  await settle(4,httpErr(403),'third')
  assert.match(textOf(api.tree).join(' '),/obs_owner_required/)
  assert.equal(componentIn(api.tree,'TraceList'),undefined)
  assert.equal(client.rt.timers.size,0)
  api.unmount()
})

test('span opened by native button ignores IME Escape and focuses the remounted row on close', async () => {
  const span = {spanId:'s1',kind:'agent.run',status:'completed',attributes:{}}
  const client = loadBehavioralClient(async()=>okJson({
    trace:{traceId:'t',status:'completed'},spans:[span],events:[]
  }))
  const detail = client.rt.render(client.TraceDetail,{traceId:'t',t:k=>k})
  await flush()
  detail.render()
  const tree = componentIn(detail.tree,'TraceTaskTree')
  const row = findHost(tree.type(tree.props),n=>n.type==='button' && n.props['data-trace-span']==='s1')
  assert.ok(row)
  row.props.onClick({stopPropagation(){}})
  detail.render()
  const escape = {key:'Escape',preventDefault(){},stopPropagation(){}}
  client.rt.document.dispatch('keydown',{...escape,isComposing:true})
  detail.render()
  assert.ok(componentIn(detail.tree,'TraceDrawer'))
  const panel = findHost(detail.tree,n=>n.props.className==='obsTraceDetail').props.ref.current
  let focused = false
  panel.querySelectorAll = () => [{dataset:{traceSpan:'s1'},focus(){focused=true}}]
  client.rt.document.dispatch('keydown',escape)
  detail.render()
  assert.equal(componentIn(detail.tree,'TraceDrawer'),undefined)
  assert.equal(focused,true)
  detail.unmount()
})

test('overview separates aborted and unsettled attempts and preserves unknown coverage',()=>{
  for(const lang of ['en','zh']){
    const labels=extractInlineDict(clientSource,lang)
    const render=reliability=>cx.overview({toolsIncluded:false,reliability},k=>labels[k])
    function metric(node,label){
      const children=node?.children ?? []
      if(children[0]?.children?.[0]===label) return children[1].children[0]
      for(const child of children){
        const value=metric(child,label)
        if(value!==undefined) return value
      }
    }
    const tree=render({abortedAttempts:17,unsettledAttempts:0})
    for(const [key,value] of [['aborted_attempts','17'],['unsettled_attempts','0']]){
      assert.ok(labels[key])
      assert.equal(metric(tree,labels[key]),value)
      assert.equal(metric(render({}),labels[key]),'—')
    }
  }
})

test('Overview leads with separated costs and field-specific token coverage without inventing values',()=>{
  for(const lang of ['en','zh']){
    const labels=extractInlineDict(clientSource,lang)
    const data={attempts:5,costKnown:3,costs:{'USD provider':0,'EUR estimate':0.125},
      inputKnown:3,outputKnown:2,totalKnown:1,tokens:{input:18,output:5,total:10},
      decisionCost:{'USD estimate':0.3},decisionCostSamples:2,
      reliability:{modelReasons:{timeout:5,other:1}},toolsIncluded:false}
    const tree=cx.overview(data,k=>labels[k])
    const html=JSON.stringify(tree)
    assert.ok(html.indexOf(labels.obs_metric_cost)<html.indexOf(labels.overview_token_usage))
    assert.ok(html.indexOf(labels.overview_token_usage)<html.indexOf(labels.card_turns))
    for(const value of ['0 USD','0.125 EUR','3 / 5','2 / 5','1 / 5',labels.overview_decision_cost,labels.overview_usage_coverage])
      assert.ok(html.includes(value),value)
    assert.ok(html.indexOf('timeout')<html.indexOf('other'))
    const empty=JSON.stringify(cx.overview({},k=>labels[k]))
    assert.match(empty,/— \/ —/)
    assert.doesNotMatch(empty,/undefined \/ undefined/)
  }
})

test('Overview reliability card shows synchronized groups and retry distinctions in both locales', () => {
  for (const lang of ['en', 'zh']) {
    const labels = extractInlineDict(clientSource, lang)
    const render = reliability => cx.overview({ toolsIncluded: false, reliability }, k => labels[k])
    function metric(node, label) {
      const children = node?.children ?? []
      if (children[0]?.children?.[0] === label) return children[1].children[0]
      for (const child of children) {
        const value = metric(child, label)
        if (value !== undefined) return value
      }
    }
    const tree = render({ failureGroups: 3, groupedFailures: 7, retriesObserved: 4, retriesIdentified: 2, retriesCorrelated: 1, retriesUnlinked: 3, retryOutcomes: { unknown: 4 }, failedAttempts: 7 })
    for (const [key, value] of [['failure_groups', '3'], ['grouped_failures', '7'], ['retries_observed', '4'], ['retries_identified', '2'], ['retries_correlated', '1'], ['retries_unlinked', '3'], ['retry_unknown_outcomes', '4']]) {
      assert.ok(labels[key], lang + ' missing ' + key)
      assert.equal(metric(tree, labels[key]), value, lang + ' ' + key)
    }
    assert.ok(!('linked_retries' in labels) && !('unlinked_retries' in labels), lang + ' legacy linked/unlinked labels removed')
    const html = JSON.stringify(tree)
    assert.ok(html.includes(labels.failure_groups_hint), lang + ' grouping hint')
    assert.ok(html.includes(labels.retry_link_hint), lang + ' retry hint')
    const filtered = cx.overview({ retriesIncluded: false, reliability: {} }, k => labels[k])
    assert.equal(metric(filtered, labels.retries_observed), undefined)
  }
})
