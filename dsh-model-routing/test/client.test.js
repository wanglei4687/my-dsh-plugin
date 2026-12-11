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
