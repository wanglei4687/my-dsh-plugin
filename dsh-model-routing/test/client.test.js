import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))

// Lightweight source-level check that the Routing tab renderer is wired to the new
// audit fields. The repository has no DOM test facility, so visual rendering is NOT
// verified here: this only proves the renderer references actualStrategy, the
// candidate order, and real rejection reasons rather than silently dropping them.
test('client renderer references actualStrategy, candidate order and real rejection reasons', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  for (const token of ['actual_strategy', 'actualStrategy', 'candidateRejections', 'candidates_label',
    'strategyLabel', 'pin-not-configured']) {
    assert.ok(source.includes(token), 'client.js must reference ' + token)
  }
})

// Integration review (design lines 78/83/85): decision list rows carry a timestamp,
// policy bindings are rendered as an ordered candidate list with strategy/fallback
// (policyBinding), and V2 weights are exposed read-only. Source-level only.
test('client renders decision time, ordered bindings and read-only V2 weights', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  for (const token of ['v2_weights', 'v2.weights', 'policyBinding', 'String(i + 1)', 'formatDate(item.time)']) {
    assert.ok(source.includes(token), 'client.js must reference ' + token)
  }
})

// Load client.js in a sandbox and return the object its factory produces. The
// factory is side-effect free: only `window.__ModuleLoader__.load(...)` runs at
// the top level, so an inert React mock is enough to read the pure `__test`
// helper without any DOM. This does NOT render React output.
async function loadClientModule() {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  let spec
  const mockReact = {
    createElement: () => null,
    useState: () => [null, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: loaded => { spec = loaded } } },
    console,
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  assert.ok(spec, 'client.js must register via window.__ModuleLoader__.load')
  return spec.factory(name => {
    if (name === 'react') return mockReact
    throw new Error('unexpected require: ' + name)
  })
}

// Synthetic contract coverage for the four decision/evidence cases the routing
// detail must render distinctly. This exercises the pure classification the
// renderer is built on (classifyDecision) with synthetic delegation objects;
// it does not verify the visual DOM output.
test('pure classifier distinguishes the four selection/evidence cases', async () => {
  const mod = await loadClientModule()
  const classify = mod.__test.classifyDecision
  assert.equal(typeof classify, 'function', 'client.js must expose __test.classifyDecision')

  // (1) earlier candidates skipped, a later listed candidate selected, without fallback.
  const laterSelected = classify({
    route: { provider: 'cloud', model: 'c' },
    selection: {
      candidates: [
        { provider: 'cloud', model: 'a' },
        { provider: 'cloud', model: 'b' },
        { provider: 'cloud', model: 'c' },
      ],
      fallbackUsed: false,
      candidateRejections: [
        { provider: 'cloud', model: 'a', reason: 'quality' },
        { provider: 'cloud', model: 'b', reason: 'quality' },
      ],
    },
    childRequestedModel: null,
    executed: null,
  })
  assert.equal(laterSelected.candidateCount, 3)
  assert.equal(laterSelected.selectedIndex, 2, 'the later listed candidate is the selection')
  assert.equal(laterSelected.fallbackUsed, false, 'a later candidate is not fallback')
  assert.equal(laterSelected.evidence, 'recommended-no-launch')

  // (2) candidates exhausted then actual fallback, with fallbackUsed true; the
  //     selected model sits outside the ordered candidate list.
  const exhaustedFallback = classify({
    route: { provider: 'cloud', model: 'pool-model' },
    selection: {
      candidates: [
        { provider: 'cloud', model: 'a' },
        { provider: 'cloud', model: 'b' },
      ],
      fallbackUsed: true,
      candidateRejections: [
        { provider: 'cloud', model: 'a', reason: 'quality' },
        { provider: 'cloud', model: 'b', reason: 'quality' },
      ],
    },
    childRequestedModel: { provider: 'cloud', model: 'pool-model' },
    executed: null,
  })
  assert.equal(exhaustedFallback.candidateCount, 2)
  assert.equal(exhaustedFallback.selectedIndex, -1, 'fallback model is outside the candidate list')
  assert.equal(exhaustedFallback.fallbackUsed, true)
  assert.equal(exhaustedFallback.evidence, 'dispatched-unknown')

  // (3) recommended but no launch/dispatch evidence.
  const noLaunch = classify({
    route: { provider: 'cloud', model: 'a' },
    selection: { candidates: [{ provider: 'cloud', model: 'a' }], fallbackUsed: false, candidateRejections: [] },
    childRequestedModel: null,
    executed: null,
  })
  assert.equal(noLaunch.recommended, true)
  assert.equal(noLaunch.dispatched, false)
  assert.equal(noLaunch.responded, false)
  assert.equal(noLaunch.evidence, 'recommended-no-launch', 'a recommendation is never a dispatch')

  // (4) dispatched but response model unknown.
  const noResponse = classify({
    route: { provider: 'cloud', model: 'a' },
    childRequestedModel: { provider: 'cloud', model: 'a' },
    executed: null,
  })
  assert.equal(noResponse.dispatched, true)
  assert.equal(noResponse.responded, false)
  assert.equal(noResponse.evidence, 'dispatched-unknown', 'dispatch without an executed model is an unknown response')

  // Fully resolved: dispatched and executed.
  const responded = classify({
    route: { provider: 'cloud', model: 'a' },
    childRequestedModel: { provider: 'cloud', model: 'a' },
    executed: { provider: 'cloud', model: 'a' },
  })
  assert.equal(responded.dispatched, true)
  assert.equal(responded.responded, true)
  assert.equal(responded.evidence, 'responded')
})

// ---------------------------------------------------------------------------
// U4 — routing first-use and filters distinguish incomplete policy, no stored
// decisions, no matching decisions, and empty events; the policy block stays
// visible in both the empty and populated branches.

test('empty state distinguishes incomplete policy / no decisions / no matches / empty events', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  // Four distinct reasons, selected by routesConfigured / filter / decision+event counts.
  for (const token of ['no_routes_hint', 'no_decisions', 'no_matches', 'no_records']) {
    assert.ok(source.includes(token), 'client.js must reference ' + token)
  }
  // U4: decisions and observed events keep SEPARATE empty states so a filtered-to-zero
  // view never hides the active filters or the "Clear filters" action.
  assert.match(source, /decisionsEmpty = noDecisions \? \(routesMissing \? 'no_routes_hint' : 'no_decisions'\) : null/)
  assert.match(source, /eventsEmpty = noEvents \? \(hasFilter \? 'no_matches' : 'no_records'\) : null/)
})

test('policy status stays visible in every branch (unified body), never hidden by empty lists', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  // body always renders policyStatus(data) unconditionally (only data-gated), so a
  // zero-decision / zero-event view still shows the policy block.
  assert.match(source, /data && policyStatus\(data\)/)
})

// U5 (m00807): executionState is an object in R2 — never `[object Object]`, and
// null/false/unknown must be distinguished. Behavioral coverage of the pure
// formatter the renderer uses.
test('executionStateSummary structures objects and distinguishes null/false/unknown', async () => {
  const mod = await loadClientModule()
  const fmt = mod.__test.executionStateSummary
  assert.equal(typeof fmt, 'function', 'client.js must expose __test.executionStateSummary')
  const t = k => k // key passthrough; labels are locale-agnostic for this assertion

  assert.equal(fmt(null, t), 'exec_none')
  assert.equal(fmt(false, t), 'exec_off')
  assert.equal(fmt(true, t), 'exec_on')
  assert.equal(fmt('UNKNOWN', t), 'unknown')
  assert.equal(fmt(' unknown ', t), 'unknown')
  assert.equal(fmt({ strategy: 'local', fallback: false, exclusions: ['a', 'b'], locality: 'required' }, t),
    'exec_strategy: local · exec_fallback: exec_off · exec_exclusions: a, b · exec_locality: required')
  assert.equal(fmt({}, t), 'exec_none', 'an empty object is a structured summary with no parts')
  assert.doesNotMatch(fmt({ strategy: 'local' }, t), /\[object Object\]/)
})

// ---------------------------------------------------------------------------
// U5 — routing detail renders Requested/Recommended/Executed facts and the
// actionable R2 fields defensively; Unknown is never conflated with "empty".

test('decision detail renders requested/recommended/dispatched/responded facts and R2 locality fields', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  for (const token of ['fact_requested', 'fact_recommended', 'fact_dispatched', 'fact_responded',
    'item.requestLocalityRequirement', 'item.inheritanceReason', 'item.inheritanceSource',
    'item.inheritedLocalityRequirement', 'item.executionState']) {
    assert.ok(source.includes(token), 'client.js must reference ' + token)
  }
})

test('failure outcomes are surfaced with an error tone, never read as success', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  assert.match(source, /failureOutcomes\.has\(item\.lastOutcome\)/)
})

// ---------------------------------------------------------------------------
// P2 — inline i18n coverage + user-data translate="no" (§12). en/zh are inline.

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

test('inline en/zh locale dicts expose identical keys', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  const en = extractInlineDict(source, 'en')
  const zh = extractInlineDict(source, 'zh')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
})

test('every static t() key resolves in both inline en and zh dicts', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  const en = extractInlineDict(source, 'en')
  const zh = extractInlineDict(source, 'zh')
  const keys = [...staticTKeys(source)]
  assert.ok(keys.length > 80, 'expected a large static key surface, got ' + keys.length)
  for (const key of keys) {
    assert.ok(key in en, 'missing en key: ' + key)
    assert.ok(key in zh, 'missing zh key: ' + key)
  }
})

test('user data (task titles, model names, reasons) is marked translate=no', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  // monoPair renders provider/model identifiers for requested/recommended/dispatched/responded.
  assert.match(source, /fontFamily: UI_MONO, overflowWrap: 'anywhere' \}, translate: 'no' \}, fmtPair\(pair\)/)
  // decision-list task title (item.summary ?? item.task) and policy-binding task.
  assert.match(source, /h\('span', \{ translate: 'no' \}, item\.summary \?\? item\.task \?\? '—'\)/)
  assert.match(source, /h\('span', \{ style: \{ fontWeight: 600 \}, translate: 'no' \}, task\)/)
  // reason string and the model column in the event table.
  assert.match(source, /h\('div', \{ style: \{ fontSize: '12px' \}, translate: 'no' \}, h\('span', \{ style: \{ opacity: \.7 \} \}, t\('reason'\)/)
  assert.match(source, /fontFamily: UI_MONO, fontSize: '12px' \}, translate: 'no' \}, model\)/)
})
