import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, summarize } from './compare-recall.mjs'

test('same hit counts can conceal both gained and lost queries',()=>{
  const rank = n => ({rank:n,ms:2})
  const results = summarize([
    {keyword:rank(0),semantic:rank(1),hybrid:rank(2)},
    {keyword:rank(1),semantic:rank(5),hybrid:rank(0)},
  ])
  assert.deepEqual(results.hybridVsKeyword,{gained:1,lost:1})
  assert.equal(results.hybrid.mrr5,0.25)
  assert.equal(results.semantic.mrr5,0.6)
  assert.equal(results.hybrid.top1,0)
  assert.equal(results.hybrid.hit5,1)
  assert.throws(()=>summarize([]),/Empty/)
})

test('offline comparison searches complete projects in all four language directions',async()=>{
  const original = globalThis.fetch
  const report = await compare()
  assert.equal(globalThis.fetch,original)
  assert.equal(report.provider,'stub')
  assert.equal(report.embeddingCalls,160)
  assert.deepEqual(Object.keys(report.groups).sort(),['en-to-en','en-to-zh','zh-to-en','zh-to-zh'])
  for (const mode of ['keyword','semantic','hybrid']) {
    assert.equal(report.overall[mode].total,64)
    for (const group of Object.values(report.groups)) {
      assert.equal(group[mode].total,16)
      assert.ok(group[mode].hit5 >= group[mode].top1)
      assert.ok(group[mode].p95ms > 0)
    }
  }
  assert.ok(report.overall.keyword.hit5 >= 60)
  assert.ok(report.overall.hybrid.hit5 >= 60)
})

test('local comparison fails on an unavailable model without reporting stub scores',async()=>{
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url,options) => {
    calls.push([url,options.redirect])
    return Response.json({models:[]})
  }
  try {
    await assert.rejects(compare(true),/not found/)
    assert.deepEqual(calls,[['http://127.0.0.1:11434/api/tags','error']])
  } finally { globalThis.fetch = original }
})

test('local mode rejects a model revision change before returning metrics',async()=>{
  const original = globalThis.fetch
  let tags = 0
  globalThis.fetch = async (url,options) => {
    assert.equal(options.redirect,'error')
    if (url.endsWith('/api/tags')) {
      return Response.json({models:[{name:'qwen3-embedding:0.6b',digest:'revision-'+(++tags)}]})
    }
    assert.equal(url,'http://127.0.0.1:11434/v1/embeddings')
    return Response.json({data:[{embedding:Array(1024).fill(0.01)}]})
  }
  try {
    await assert.rejects(compare(true),/changed Ollama model digest/)
    assert.equal(tags,2)
  } finally { globalThis.fetch = original }
})

test('challenge separates unanswered questions from recall and exposes misleading keyword hits',async()=>{
  const {challenge,scoreChallenge} = await import('./challenge-recall.mjs')
  const before = globalThis.fetch
  const result = await challenge()
  assert.equal(globalThis.fetch,before)
  assert.equal(result.rows.length,12)
  assert.equal(result.ms.parallelPair.n,12)
  assert.ok(result.queryEmbeddingCalls>=12 && result.queryEmbeddingCalls<=24)
  assert.equal(result.metrics.hybrid.total,8)
  assert.equal(result.metrics.hybrid.absent,4)
  assert.equal(result.metrics.keyword.emptyOnAbsent,2)
  const hit = {rank:1,returned:1}, miss = {rank:0,returned:1}, empty = {rank:null,returned:0}
  const scores = scoreChallenge([
    {kind:'nearMatch',keyword:miss,semantic:hit,hybrid:hit},
    {kind:'absent',keyword:empty,semantic:empty,hybrid:empty},
  ])
  assert.equal(scores.keywordFirst.hit5,0)
  assert.equal(scores.keywordFirst.skippedQueries,1)
  assert.equal(scores.keywordFirst.emptyOnAbsent,1)
  assert.equal(scores.hybrid.hit5,1)
})

test('strict hybrid sweep compares identical questions and rejects low scores across both channels',async()=>{
  const {challenge} = await import('./challenge-recall.mjs')
  const result = await challenge(false,true)
  assert.equal(result.ms.parallelSweep.n,12)
  assert.ok(!result.ms.parallelPair)
  let prior = 0
  for (const threshold of [0.3,0.4,0.5,0.6,0.7,0.8]) {
    const name = 'strict-'+threshold
    const metric = result.metrics[name]
    assert.equal(metric.total,8)
    assert.equal(metric.absent,4)
    assert.ok(metric.emptyOnAbsent>=prior)
    prior = metric.emptyOnAbsent
    assert.ok(result.rows.every(row=>row[name].returned<=5))
  }
})

test('fresh bilingual fact cases identify exact answers and missing attributes without query embeddings',async()=>{
  const {evaluateFacts}=await import('./fact-recall.mjs')
  const report=await evaluateFacts()
  assert.equal(report.exactCalls,0)
  assert.equal(report.rows.filter(r=>r.expected && r.exact==='found').length,6)
  assert.equal(report.rows.filter(r=>!r.expected && r.exact==='missing').length,6)
})
