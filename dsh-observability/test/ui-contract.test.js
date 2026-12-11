import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientSource = readFileSync(join(here, '..', 'client.js'), 'utf8')

// client.js is a browser IIFE (`window.__ModuleLoader__.load({ id, factory })`).
// Load it in a sandbox so the factory's pure Phase-1 helpers can be exercised
// with synthetic fixtures — source-token greps alone do not prove behavior.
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

// Helpers run inside the vm realm, so arrays/objects they return carry that
// realm's Array/Object prototypes. Normalize to this file's realm before deep
// comparison so `deepStrictEqual` compares values, not realm identity.
const plain = (x) => JSON.parse(JSON.stringify(x))

function trace(over) {
  return { traceId: 't1', sessionId: 's1', rootSpanId: 'r1', rootKind: 'root',
    status: 'completed', startedMs: 1000, endedMs: 2000, durationMs: 1000,
    updatedMs: 2000, spanCount: 3, coverage: 1, ...over }
}

test('loaded-run median/sample scope: median uses finite durations only, never zero-fills missing', () => {
  const list = [
    trace({ status: 'completed', durationMs: 400 }),
    trace({ status: 'completed', durationMs: 200 }),
    trace({ status: 'completed', durationMs: 600 }),
    trace({ status: 'running', durationMs: null, endedMs: null, startedMs: Date.now() - 50 }),
    trace({ status: 'failed', durationMs: null, endedMs: null, startedMs: null }),
  ]
  const stats = cx.obsLoadedRunStats(list)
  assert.equal(stats.total, 5)
  assert.equal(stats.completed, 3)
  // Median of [200, 400, 600] only; the running span's live duration and the
  // failed span (no elapsed) are excluded — a missing duration is NOT zero.
  assert.equal(stats.finiteCount, 3)
  assert.equal(stats.medianMs, 400)
})

test('loaded-run median/sample scope: even sample averages the two middle finite durations', () => {
  const list = [
    trace({ status: 'completed', durationMs: 100 }),
    trace({ status: 'completed', durationMs: 300 }),
    trace({ status: 'completed', durationMs: 500 }),
    trace({ status: 'completed', durationMs: 700 }),
    trace({ status: 'incomplete', durationMs: null, endedMs: null, startedMs: null }),
  ]
  const stats = cx.obsLoadedRunStats(list)
  assert.equal(stats.completed, 4)
  assert.equal(stats.finiteCount, 4)
  assert.equal(stats.medianMs, 400) // (300 + 500) / 2
})

test('loaded-run median/sample scope: empty and all-unknown lists yield null median, zero samples', () => {
  assert.equal(cx.obsLoadedRunStats([]).medianMs, null)
  assert.equal(cx.obsLoadedRunStats([]).finiteCount, 0)
  assert.equal(cx.obsLoadedRunStats([trace({ status: 'failed', durationMs: null, endedMs: null, startedMs: null })]).medianMs, null)
  assert.equal(cx.obsLoadedRunStats(null).total, 0)
})

test('cost query is window-only: no status, cursor, sessionId, scope or limit', () => {
  const now = 1700000000000
  const q = cx.obsCostQuery('24h', now)
  const params = new URLSearchParams(q)
  assert.equal(params.get('from'), String(now - 86400000))
  assert.equal(params.get('to'), String(now))
  // The only keys are the window bounds — nothing about run status, cursor or scope.
  assert.deepEqual([...params.keys()].sort(), ['from', 'to'])
})

test('cost query: all/unknown window maps to from=0 (full retention)', () => {
  const now = 1700000000000
  assert.equal(new URLSearchParams(cx.obsCostQuery('all', now)).get('from'), '0')
  assert.equal(new URLSearchParams(cx.obsCostQuery('bogus', now)).get('from'), '0')
  assert.equal(new URLSearchParams(cx.obsCostQuery('7d', now)).get('from'), String(now - 604800000))
  assert.equal(new URLSearchParams(cx.obsCostQuery('30d', now)).get('from'), String(now - 2592000000))
})

test('unknown money renders —, zero is a known amount, finite rounds to 8 decimals', () => {
  assert.equal(cx.obsFmtMoney(null), '—')
  assert.equal(cx.obsFmtMoney(undefined), '—')
  assert.equal(cx.obsFmtMoney(NaN), '—')
  assert.equal(cx.obsFmtMoney(0), '0')
  assert.equal(cx.obsFmtMoney(0.0000195), '0.0000195')
  assert.equal(cx.obsFmtMoney(1.2345678901234), '1.23456789')
  assert.equal(cx.obsFmtMoney(2), '2')
})

test('cost tiers drop missing/unknown amounts, split currency on first space, preserve source', () => {
  const overview = {
    attempts: 10, costKnown: 3,
    costs: {
      'USD estimate': 0.0000195,
      'USD provider': null,       // missing evidence -> dropped, not zero
      'EUR estimate': 0.5,
      'USD my custom source': 0.25, // source containing a space stays intact
      'JPY estimate': NaN,          // unknown -> dropped
    },
  }
  const { tiers, unpriced, attempts, costKnown } = cx.obsCostTiers(overview)
  assert.equal(attempts, 10)
  assert.equal(costKnown, 3)
  assert.equal(unpriced, 7)
  assert.deepEqual(plain(tiers), [
    { currency: 'USD', source: 'estimate', amount: 0.0000195 },
    { currency: 'EUR', source: 'estimate', amount: 0.5 },
    { currency: 'USD', source: 'my custom source', amount: 0.25 },
  ])
})

test('cost tiers: unknown costs object degrades to empty tiers, unpriced 0', () => {
  const { tiers, unpriced } = cx.obsCostTiers({ attempts: 5, costKnown: 5, costs: undefined })
  assert.deepEqual(plain(tiers), [])
  assert.equal(unpriced, 0)
})

test('moreSpans count = spanCount - returned spans, clamped at zero', () => {
  assert.equal(cx.obsSpansMore(800, 500), 300)
  assert.equal(cx.obsSpansMore(300, 500), 0)
  assert.equal(cx.obsSpansMore(undefined, 500), 0)
  assert.equal(cx.obsSpansMore(501, 500), 1)
})

test('run-list append: late page-2 for an old filter is dropped, never pollutes the new filter', () => {
  // Regression for the load-more race: user changes the filter while a page-2
  // request is in flight. The new filter's list (different key AND cursor) must
  // stay intact when the old filter's page-2 response finally arrives.
  const newFilterList = { key: '["completed","24h","all",0,0]', traces: [{ traceId: 'b' }],
    more: true, cursor: 'd1', disabled: false, error: null }
  const staleReq = { key: '["","24h","all",0,0]', cursor: 'c1' } // old filter + old page start
  const latePage = { traces: [{ traceId: 'a2' }], more: false, nextCursor: null }
  assert.equal(cx.obsAppendRunPage(newFilterList, staleReq, latePage), null)
  assert.deepEqual(newFilterList.traces.map(r => r.traceId), ['b']) // untouched
})

test('run-list append: matching key+cursor appends page-2 and advances the cursor', () => {
  const list = { key: 'k1', traces: [{ traceId: 'a' }], more: true, cursor: 'c1', disabled: false, error: null }
  const out = cx.obsAppendRunPage(list, { key: 'k1', cursor: 'c1' },
    { traces: [{ traceId: 'a2' }, { traceId: 'a3' }], more: true, nextCursor: 'c2' })
  assert.deepEqual(plain(out.traces).map(r => r.traceId), ['a', 'a2', 'a3'])
  assert.equal(out.cursor, 'c2')
  assert.equal(out.more, true)
  assert.equal(out.key, 'k1')
  // The original list is never mutated.
  assert.equal(list.traces.length, 1)
})

test('run-list append: cursor mismatch drops a stale/duplicate page even with the same filter key', () => {
  const list = { key: 'k1', traces: [{ traceId: 'a' }], more: true, cursor: 'c2' }
  assert.equal(cx.obsAppendRunPage(list, { key: 'k1', cursor: 'c1' },
    { traces: [{ traceId: 'x' }], more: false, nextCursor: null }), null)
})

test('run-list append: missing list or empty page never appends', () => {
  assert.equal(cx.obsAppendRunPage(null, { key: 'k1', cursor: 'c1' }, { traces: [{ traceId: 'x' }] }), null)
  // A matching request with an empty page is still a valid commit (cursor clears).
  const out = cx.obsAppendRunPage({ key: 'k1', traces: [{ traceId: 'a' }], more: true, cursor: 'c1' },
    { key: 'k1', cursor: 'c1' }, { traces: [], more: false, nextCursor: null })
  assert.equal(out.more, false)
  assert.equal(out.cursor, null)
  assert.deepEqual(plain(out.traces).map(r => r.traceId), ['a'])
})

test('owner-required status derived from HTTP 401/403, not other codes', () => {
  assert.equal(cx.obsHttpStatus(new Error('HTTP 401')), 401)
  assert.equal(cx.obsHttpStatus(new Error('HTTP 403')), 403)
  assert.equal(cx.obsHttpStatus(new Error('HTTP 404')), 404)
  assert.equal(cx.obsHttpStatus(new Error('network down')), 0)
  assert.equal(cx.obsOwnerRequired(new Error('HTTP 401')), true)
  assert.equal(cx.obsOwnerRequired(new Error('HTTP 403')), true)
  assert.equal(cx.obsOwnerRequired(new Error('HTTP 404')), false)
  assert.equal(cx.obsOwnerRequired(new Error('HTTP 500')), false)
})

test('obsHidden reflects document.hidden, false when no document', () => {
  assert.equal(cx.obsHidden(), false)
  assert.equal(loadClient({ hidden: true }).obsHidden(), true)
  assert.equal(loadClient({ hidden: false }).obsHidden(), false)
})

test('cost source label maps estimate/provider and falls back to raw source', () => {
  const t = (k) => ({ obs_cost_estimated: 'Estimated cost', obs_cost_reported: 'Provider-reported cost', ui_unknown: 'unknown' }[k])
  assert.equal(cx.obsCostSourceLabel('estimate', t), 'Estimated cost')
  assert.equal(cx.obsCostSourceLabel('provider', t), 'Provider-reported cost')
  assert.equal(cx.obsCostSourceLabel('my custom source', t), 'my custom source')
  assert.equal(cx.obsCostSourceLabel('', t), 'unknown')
})

// ---- supplementary structural guards (behavior above is the primary proof) ----
test('run cursor and event cursor are independent variables in the source', () => {
  // Run list pagination captures list.cursor into a local and requests the run
  // cursor; event pagination uses the drawer's eventCursor (from detail.nextCursor).
  // They must be distinct, and neither may appear in the cost/overview request.
  assert.match(clientSource, /const cursor = list\.cursor/)
  assert.match(clientSource, /cursor='\+encodeURIComponent\(cursor\)/)
  assert.match(clientSource, /cursor='\+encodeURIComponent\(eventCursor\)/)
  assert.match(clientSource, /\/observability\/overview\?'\+obsCostQuery\(windowKey\)/)
  assert.doesNotMatch(clientSource, /\/observability\/overview\?'\+obsCostQuery\(windowKey\).*cursor/, )
})

test('loadMore aborts on new query and commits through the key/cursor guard (structural)', () => {
  // The in-flight load-more uses its own AbortController, aborted on filter
  // change/unmount, and only appends via obsAppendRunPage keyed by the captured
  // filter identity and page start — a stale page-2 can never be committed.
  assert.match(clientSource, /loadMoreCtrl\.current = ac/)
  assert.match(clientSource, /if \(ac\.signal\.aborted\) return/)
  assert.match(clientSource, /loadMoreCtrl\.current\?\.abort\(\)/)
  assert.match(clientSource, /obsAppendRunPage\(prev, \{key, cursor\}, page\)/)
})

test('moreSpans is a static truncation notice, not a load-more control', () => {
  // The truncation notice is rendered as text; there is no "Load more spans"
  // button anywhere in the client.
  assert.match(clientSource, /trace_spans_truncated/)
  assert.doesNotMatch(clientSource, /load more spans/i)
})
