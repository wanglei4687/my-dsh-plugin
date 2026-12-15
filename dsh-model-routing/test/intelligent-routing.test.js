import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, rank, refine, selectV2, validateV2 } from '../intelligent-routing.js'

const a = { provider: 'p', model: 'one', tier: 'frontier', capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 } }
const b = { ...a, model: 'two' }
const req = { task: 'review', summary: 'Review code', tokens: 10000, outputTokens: 1000 }
const facts = { endpoints: {}, feedback: {}, previous: null }
const evaluate = (pool, request = req, history = facts, opts = {}) => rank(pool, request, classify(request, history.previous), history, opts, 1000000)

test('ranking is deterministic, distinguishes unknown and zero, and enforces quality/tier before sorting', () => {
  const result = evaluate([a,b,{ ...a, model: 'absent', capabilities: {} },{ ...a, model: 'cheap', tier: 'cheap' }])
  assert.equal(result.route.model, 'one')
  assert.equal(result.ranking[0].coverage, 100)
  assert.equal(result.ranking[0].components.quality, 90)
  assert.equal(result.ranking[0].costUsd, null)
  const unknown = result.ranking.find(r => r.model === 'absent')
  assert.equal(unknown.coverage, 0)
  assert.deepEqual(unknown.reasons, ['quality'])
  assert.deepEqual(result.ranking.find(r => r.model === 'cheap').reasons, ['tier'])
  assert.equal(evaluate([{ ...a, capabilities: { review: 0 } }]).ranking[0].components.quality, 30)
  const alias = evaluate([{ ...a, canonicalModel: 'deepseek-official/deepseek-v4-pro', capabilities: { coding: 95 }, runtimeProfile: { capabilities: { review: 88 } } }])
  assert.deepEqual(alias.ranking[0].sources, { review: 'provider', reasoning: 'builtin', coding: 'configured', context: 'builtin' })
})

test('hard budget, strict target and endpoint cooldown apply to pins too', () => {
  const priced = { ...a, pricing: { input: 1, output: 2 }, structuredOutput: true }
  const request = { ...req, structuredOutput: true, taskModel: { review: 'p/one' } }
  assert.equal(evaluate([priced],request).ranking[0].costUsd, .011)
  assert.equal(evaluate([priced],request,facts,{ maxCostUsd: .01 }).route, null)
  assert.equal(evaluate([a],request).route, null)
  assert.equal(evaluate([a],req,facts,{ maxCostUsd: 1 }).route, null)
  assert.equal(evaluate([a],{ ...req, strictModel: b }).route, null)
  const h = { ...facts, endpoints: { 'p/one': { failureAt: 999999 } } }
  assert.equal(evaluate([a,b],req,h).route.model, 'two')
  assert.equal(evaluate([a,b],req,{ ...facts,endpoints: { 'p/one': { failureAt: 10 } } }).route.model, 'one')
})

test('role, project, continuation and rework are soft inputs inside eligibility', () => {
  const pref = { ...b, roles: ['reviewer'], projects: ['demo'] }
  for (const extra of [{ role: 'reviewer' },{ project: 'demo' }]) assert.equal(evaluate([a,pref],{ ...req,...extra }).route.model,'two')
  const previous = { task: 'review', route: b, executed: b, verdict: null }
  assert.equal(classify({ task: 'unknown', summary: '继续', role: null },previous).task,'review')
  assert.equal(evaluate([a,b],req,{ ...facts, previous }).route.model,'two')
  assert.equal(evaluate([a,b],req,{ ...facts, previous: { ...previous, verdict: 'rework' } },{ escalation: true }).route.model,'one')
})

test('adaptive quality requires samples from the same task and revision and decays with age', () => {
  const sample = { task: 'review', revision: 'default', at: 1000000, verdict: 'rework' }
  const evaluateSamples = list => evaluate([a,b],req,{ ...facts, feedback: { 'p/one': list } },{ learning: true, minSamples: 2 })
  assert.equal(evaluateSamples([sample]).route.model,'one')
  assert.equal(evaluateSamples([sample,sample]).route.model,'two')
  assert.equal(evaluateSamples([sample,{ ...sample, revision: 'old' }]).route.model,'one')
  assert.equal(evaluateSamples([sample,{ ...sample, task: 'format' }]).route.model,'one')
  const half = {...sample,at:sample.at - 30 * 86400000}
  assert.equal(evaluateSamples([sample,half]).ranking.find(r=>r.model==='one').effectiveSamples,1.5)
  const old = { ...sample, at: -86400000 * 365 }
  assert.ok(evaluateSamples([old,old]).ranking.find(r => r.model === 'one').components.quality > 89)
})

test('semantic classifier is optional, validates both choices and honors cancellation and locality', async () => {
  const request = { task: 'unknown', summary: '看一下这个', localOnly: false }
  const profile = classify(request)
  let calls = 0
  const response = confidence => async (_, init) => {
    calls++
    assert.equal(JSON.parse(init.body).state,request.summary)
    return { ok: true, json: async () => ({ answers: { task: { type: 'choice', choice: 'debug', confidence },
      complexity: { type: 'choice', choice: 'high', confidence } } }) }
  }
  const classifyRemote = (request,send,signal) => refine(profile,request,{ semantic: true, semanticTimeoutMs: 5 },async () => 'test',signal,send)
  assert.equal((await classifyRemote({ ...request,localOnly: true },response(1))).source,'fallback')
  assert.equal(calls,0)
  assert.equal((await classifyRemote(request,response(1))).task,'debug')
  assert.equal((await classifyRemote(request,response(.5))).semanticStatus,'uncertain')
  assert.equal((await classifyRemote(request,async () => { throw Error() })).semanticStatus,'unavailable')
  await assert.rejects(classifyRemote(request,async () => { throw Error() },AbortSignal.abort()),/abort/i)
})

test('reject invalid profiles and settings at startup', () => {
  for (const config of [{ engineVersion: 'adaptive' },{ v2: { minSamples: 0 } },{ v2: { thresholds: { high: 110 } } },
    { routes: [{ ...a, pricing: { input: -1, output: 2 } }] },{ routes: [{ ...a, capabilities: { coding: Infinity } }] }]) {
    assert.throws(() => validateV2({ routes: [], ...config }))
  }
})

test('cached tokens are exclusive portions of the total budget and missing cache pricing stays unknown', () => {
  const request = { ...req, cacheReadTokens: 1000, cacheWriteTokens: 1000 }
  const priced = { ...a, pricing: { input: 1, output: 2, cacheRead: .1, cacheWrite: 2 } }
  assert.equal(evaluate([priced],request).ranking[0].costUsd, .0111)
  assert.equal(evaluate([{ ...a,pricing: { input: 1,output: 2 } }],request).ranking[0].costUsd,null)
  assert.equal(evaluate([priced],{ ...request,maxCostUsd: .001 }).route,null)
})

test('same-model endpoints share operator capabilities but keep their own revisions, overrides and prices', () => {
  const opts = { profiles: { shared: a.capabilities } }
  const route = { ...a,canonicalModel:'shared',capabilities:{ coding:100 } }
  const candidate = evaluate([route],req,facts,opts).ranking[0]
  assert.equal(candidate.sources.coding,'configured')
  assert.equal(candidate.sources.review,'shared')
})

// Cross representative bilingual requests with ten eligibility/cold-start
// environments. These fixtures assert routing invariants, not output quality.
test('100 bilingual task and candidate scenarios preserve constraints and replay order', () => {
  const cases = [
    ['edit','Fix a typo in the README','trivial'], ['edit','跨两个模块修改并验证数据库迁移','high'],
    ['plan','Plan the rollout','medium'], ['review','审查存储设计','medium'],
    ['format','Reformat the changelog','low'], ['summary','总结部署记录','low'],
    ['edit','Implement a schema migration with rollback','expert'], ['retrieval','查找配置项','low'],
    ['verify','Run tests for the parser','medium'], ['debug','排查路由失败原因','medium'],
  ]
  const cap = Object.fromEntries(['planning','reasoning','review','coding','tools','context','instructions','writing','debugging'].map(k=>[k,96]))
  const strong = { ...a,capabilities:cap,structuredOutput:true,pricing:{ input:1,output:2 } }
  const alt = { ...strong,model:'two' }
  const scenarios = [
    [[strong,alt],{}, {},'one'], [[alt,strong],{}, {},'two'],
    [[strong,alt],{ strictModel:alt },{},'two'], [[strong,alt],{ strictModel:{ provider:'other',model:'one' } },{},null],
    [[strong,alt],{ maxCostUsd:0 },{},null], [[strong,alt],{ outputTokens:undefined },{ maxCostUsd:1 },null],
    [[{ ...strong,structuredOutput:false },alt],{ structuredOutput:true },{},'two'],
    [[],{}, {},null], [[{ ...strong,capabilities:{},tier:'cheap' }],{}, { thresholds:{ low:70,trivial:70 } },null],
    [[strong,alt],{}, { thresholds:{ low:99,medium:99,high:99,trivial:99,expert:99 } },null],
  ]
  for (const [task,summary,complexity] of cases) {
    for (const [pool,extra,settings,expected] of scenarios) {
      const request = { ...req,task,summary,...extra }
      const res = evaluate(pool,request,facts,settings)
      assert.equal(res.profile.complexity,complexity,summary)
      assert.equal(res.route?.model ?? null,expected,summary)
      assert.deepEqual(evaluate(pool,request,facts,settings).ranking,res.ranking)
    }
  }
})


test('design classification respects review and explicit task intent', () => {
  for (const summary of ['交互设计', '设计页面', 'UI design', 'Design a settings screen']) {
    assert.equal(classify({ task: 'unknown', summary }).task, 'design')
  }
  assert.equal(classify({ task: 'unknown', summary: 'Review UI design' }).task, 'review')
  assert.equal(classify({ task: 'edit', summary: 'Implement UI design' }).task, 'edit')
  assert.equal(classify({ task: 'unknown', summary: 'A new screen', role: 'designer' }).task, 'design')
})

test('rework rejects only the executed revision and leaves endpoint cooldown intact', () => {
  const score = (executed,revision,endpoints={}) => evaluate([{...a,revision}],req,
    {...facts,endpoints,previous:{task:'review',route:a,executed,verdict:'rework'}},{escalation:true})
  const old = {...a,revision:'A'}
  assert.ok(score(old,'A').ranking[0].reasons.includes('rework-escalation'))
  assert.equal(score(old,'B').route.model,a.model)
  assert.equal(score(null,'A').escalated,false)
  assert.equal(score(a,undefined).route,null)
  assert.equal(score(old,'B',{'p/one':{failureAt:999999}}).route,null)
})

test('V2 preferredModel is a soft preference, never a pin or strict-model exclusion', () => {
  const low = { ...a, model: 'low', capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 } }
  const slightlyHigher = { ...a, model: 'higher', capabilities: { review: 91, reasoning: 91, coding: 91, context: 91 } }
  const preferredLow = { ...req, preferredModel: low }
  const won = rank([slightlyHigher, low], preferredLow, classify(preferredLow, facts.previous), facts, {}, 1000000)
  assert.equal(won.route.model, 'low')
  assert.equal(won.ranking.find(r => r.model === 'low').components.preference, 100)
  assert.ok(!won.ranking.some(r => r.reasons.includes('strict-model')))

  const muchHigher = { ...slightlyHigher, capabilities: { review: 96, reasoning: 96, coding: 96, context: 96 } }
  const lost = rank([muchHigher, low], preferredLow, classify(preferredLow, facts.previous), facts, {}, 1000000)
  assert.equal(lost.route.model, 'higher')
  assert.equal(lost.ranking.find(r => r.model === 'low').components.preference, 100)
  assert.ok(!lost.ranking.some(r => r.reasons.includes('strict-model')))

  const strict = selectV2([muchHigher, low], { ...req, strictModel: low }, classify(req, facts.previous), facts, {})
  assert.equal(strict.route.model, 'low')
  assert.ok(strict.ranking.find(r => r.model === 'higher').reasons.includes('strict-model'))

  const pinned = selectV2([slightlyHigher, low], { ...req, preferredModel: low,
    binding: { kind: 'pin', provider: slightlyHigher.provider, model: slightlyHigher.model } },
  classify(req, facts.previous), facts, {})
  assert.equal(pinned.route.model, 'higher')
  assert.equal(pinned.selection.actualStrategy, 'priority')
  assert.equal(pinned.selection.fallbackUsed, false)

  const editPinned = rank([slightlyHigher, low], { ...req, preferredEdit: 'p/higher', preferredModel: low },
    classify(req, facts.previous), facts, {}, 1000000)
  assert.equal(editPinned.route.model, 'higher')
  const withoutEditPin = rank([slightlyHigher, low], preferredLow,
    classify(req, facts.previous), facts, {}, 1000000)
  assert.equal(withoutEditPin.route.model, 'low')
})
