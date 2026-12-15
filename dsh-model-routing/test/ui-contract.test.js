import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))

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

test('classifyDecision separates explicit requested, recommended and actual execution evidence', async () => {
  const mod = await loadClientModule()
  const classify = mod.__test.classifyDecision
  assert.equal(typeof classify, 'function')
  const flash = { provider: 'deepseek-official', model: 'deepseek-flash' }
  const pro = { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
  const selection = { candidates: [flash], fallbackUsed: false, candidateRejections: [] }
  const base = { route: flash, requestedModel: flash, requestMode: 'strict', rejected: [], selection }

  const recommended = classify({ ...base, childRequestedModel: null, executed: null })
  assert.equal(recommended.recommended, true)
  assert.equal(recommended.dispatched, false)
  assert.equal(recommended.responded, false)
  assert.equal(recommended.evidence, 'recommended-no-launch')

  const dispatched = classify({ ...base, childRequestedModel: flash, executed: null })
  assert.equal(dispatched.dispatched, true)
  assert.equal(dispatched.responded, false)
  assert.equal(dispatched.evidence, 'dispatched-unknown')

  const mismatched = classify({ ...base, childRequestedModel: flash, executed: pro })
  assert.equal(mismatched.recommended, true)
  assert.equal(mismatched.dispatched, true)
  assert.equal(mismatched.responded, true)
  assert.equal(mismatched.evidence, 'mismatch')
  assert.equal(mismatched.mismatch, true)
  assert.equal(mismatched.matched, false)

  const rejected = classify({
    route: null, requestedModel: flash, requestMode: 'strict', childRequestedModel: null, executed: null,
    rejected: [{ provider: flash.provider, model: flash.model, reason: 'model-disabled' }],
    selection: { candidates: [flash], fallbackUsed: false,
      candidateRejections: [{ provider: flash.provider, model: flash.model, reason: 'model-disabled' }] },
  })
  assert.equal(rejected.recommended, false)
  assert.equal(rejected.dispatched, false)
  assert.equal(rejected.responded, false)
  assert.equal(rejected.evidence, 'not-delegated')
})

test('firstActionableRejection surfaces explicit eligibility and strict rejections without fabrication', async () => {
  const mod = await loadClientModule()
  const first = mod.__test.firstActionableRejection
  assert.equal(typeof first, 'function')
  for (const reason of ['model-disabled', 'unauthorized', 'not-local', 'tools-required',
    'images-required', 'context-too-small', 'budget', 'strict-model', 'structured-output-required',
    'pin-not-configured']) {
    const rejection = { provider: 'deepseek-official', model: 'deepseek-flash', reason }
    const found = first({ selection: { candidateRejections: [rejection], poolRejections: [] } })
    assert.ok(found, reason)
    assert.equal(found.reason, reason)
    assert.equal(found.model.provider, rejection.provider)
    assert.equal(found.model.model, rejection.model)
  }
  const fallback = { provider: 'deepseek-official', model: 'deepseek-v4-pro', reason: 'not-local' }
  const fallbackFound = first({
    selection: {
      candidateRejections: [{ provider: 'deepseek-official', model: 'deepseek-flash', reason: 'new-reason' }],
      poolRejections: [fallback],
    },
  })
  assert.equal(fallbackFound.reason, 'not-local')
  assert.equal(fallbackFound.model.provider, fallback.provider)
  assert.equal(fallbackFound.model.model, fallback.model)
  assert.equal(first({ selection: {
    candidateRejections: [{ provider: 'deepseek-official', model: 'deepseek-flash', reason: 'new-reason' }],
    poolRejections: [],
  } }), null)
})

test('decision detail renders requested, recommended, dispatched, responded and rejection sections separately', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  for (const token of ['item.requestedModel', 'item.route', 'item.executed', 'item.childRequestedModel',
    'candidateRejections', 'poolRejections', 'item.pinStatus', 'fact_requested', 'fact_recommended',
    'fact_dispatched', 'fact_responded', 'excluded_strict', 'reject_model_disabled']) {
    assert.ok(source.includes(token), 'client.js must reference ' + token)
  }
  // Requested and executed identities are never merged into a single fact field.
  assert.match(source, /const requested = item\.requestedModel \? monoPair\(item\.requestedModel\)/)
  assert.match(source, /const responded = item\.executed\s*\?\s*monoPair\(item\.executed\)/)
})


test('model evidence compares strict requests, dispatch and responses without inventing verification', async () => {
  const { classifyDecision: classify } = (await loadClientModule()).__test
  const a = { provider:'fixture',model:'a' }, b = { provider:'fixture',model:'b' }
  assert.equal(classify({executed:a}).matched, false)
  assert.equal(classify({executed:{}}).responded, false)
  assert.equal(classify({route:a}).matched, false)
  assert.equal(classify({route:a,executed:a}).matched, true)
  assert.equal(classify({route:a,childRequestedModel:b,executed:a}).mismatch, true)
  assert.equal(classify({requestMode:'strict',requestedModel:b,route:a,executed:a}).mismatch, true)
  assert.equal(classify({requestMode:'alias',requestedModel:b,executed:a}).mismatch, true)
  assert.equal(classify({requestMode:'preferred',requestedModel:b,route:a,executed:a}).matched, true)
})

test('decision filters search all words within loaded evidence and preserve missing evidence', async () => {
  const { filterDecisions: filter } = (await loadClientModule()).__test
  const a = {provider:'fixture',model:'flash'}, b = {provider:'fixture',model:'pro'}
  const items = [
    {recommendationId:'exact',task:'write',route:a,executed:a},
    {recommendationId:'changed',task:'review',route:a,executed:b},
    {recommendationId:'pending',summary:'更新文档',route:a},
    {recommendationId:'orphan',executed:b},
  ]
  assert.deepEqual(Array.from(filter(items,'WRITE fixture/FLASH'),x=>x.recommendationId),['exact'])
  assert.deepEqual(Array.from(filter(items,'','mismatch'),x=>x.recommendationId),['changed'])
  assert.deepEqual(Array.from(filter(items,'','match'),x=>x.recommendationId),['exact'])
  assert.deepEqual(Array.from(filter(items,'','unknown'),x=>x.recommendationId),['pending','orphan'])
  assert.equal(filter(items,'更新文档').length,1)
  assert.equal(filter(items,'unmatched').length,0)
  assert.equal(items.length,4)
})


test('known execution failure remains separate from matching model identity', async () => {
  const {classifyDecision:classify,filterDecisions:filter}=(await loadClientModule()).__test
  const pair={provider:'fixture',model:'same'}
  const item={route:pair,executed:pair,lastOutcome:'failed'}
  assert.equal(classify(item).matched,true)
  assert.equal(classify(item).failed,true)
  assert.equal(filter([item],'','failed').length,1)
  assert.equal(filter([item],'','unknown').length,0)
})

test('client shows resolved preferred targets and keeps preferred fallbacks out of mismatches', async () => {
  const source = await readFile(join(here, '..', 'client.js'), 'utf8')
  for (const token of ["preferred_target", "item.requestMode === 'preferred' && item.requestedModel",
    "preferred-not-selected", "item.requestedModel", "mode_preferred"]) {
    assert.ok(source.includes(token), 'client.js must reference ' + token)
  }
  const { classifyDecision: classify, filterDecisions: filter } = (await loadClientModule()).__test
  const flash = { provider: 'deepseek-official', model: 'deepseek-flash' }
  const pro = { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
  const fallback = {
    route: pro, requestedModel: flash, requestMode: 'preferred',
    childRequestedModel: pro, executed: pro, selection: { candidates: [pro, flash], fallbackUsed: true },
  }
  const fallbackState = classify(fallback)
  assert.equal(fallbackState.mismatch, false)
  assert.equal(fallbackState.matched, true)
  assert.equal(filter([fallback], '', 'mismatch').length, 0)
  assert.equal(filter([fallback], '', 'match').length, 1)

  const applied = classify({ route: flash, requestedModel: flash, requestMode: 'preferred',
    childRequestedModel: flash, executed: flash })
  assert.equal(applied.mismatch, false)
  assert.equal(applied.matched, true)

  const unresolved = classify({ route: pro, requestedModel: null, requestMode: 'preferred',
    childRequestedModel: pro, executed: pro })
  assert.equal(unresolved.mismatch, false)
  assert.equal(unresolved.matched, true)

  assert.equal(classify({ requestMode: 'strict', requestedModel: flash, route: pro, executed: pro }).mismatch, true)
})
