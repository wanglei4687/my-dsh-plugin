import test from 'node:test'
import assert from 'node:assert/strict'
import { quickBenchmark } from './quick-profiles.mjs'
import { recommend } from './benchmark-profiles.mjs'
import { embeddingProfiles, getEmbeddingProfile } from '../embedding-profiles.js'

test('screening uses only real-mode batch response fixtures, shares raw vectors across dimensions', async t=>{
  const batches = []
  const original = globalThis.fetch
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if (String(url).endsWith('/api/tags')) return Response.json({models:[{name:'qwen3-embedding:0.6b',digest:'fixture'}]})
    assert.equal(url,'http://127.0.0.1:11434/v1/embeddings')
    const {input} = JSON.parse(options.body)
    assert.ok(Array.isArray(input))
    batches.push(...input)
    return Response.json({data:input.map((_,index)=>({index,embedding:Array(1024).fill(0.1)}))})
  })
  const mocked = globalThis.fetch
  const report = await quickBenchmark()
  assert.equal(globalThis.fetch,mocked)
  assert.notEqual(globalThis.fetch,original)
  assert.equal(batches.length,16)
  assert.deepEqual(report.results.map(r=>r.status),['measured','measured','measured'])
  assert.equal(report.results[2].dimensions,256)
  assert.equal(report.results[2].rows.length,6)
  assert.equal(report.results[2].metrics.hybrid.total,4)
  assert.equal(report.results[2].metrics.hybrid.absent,2)
  assert.equal(report.recommendation.decision,'hold')
})

test('full benchmark shortlists only non-regressing candidates and does not claim prospective validation',()=>{
  const measured = (profile,model,dimensions,top1,absent)=>({profile,model,dimensions,status:'measured',
    bilingual:{groups:{en:{hybrid:{hit5:16,top1}}},overall:{hybrid:{top1,p95ms:2}}},
    difficult:{metrics:{hybrid:{top1:8,hit5:8,emptyOnAbsent:absent}}}})
  const baseline = measured('qwen3-legacy','qwen',1024,16,3)
  const smaller = measured('qwen3-256','qwen',256,16,3)
  const poor = measured('other-fixture','other-model',1024,15,4)
  assert.equal(recommend([]).reason,'baseline-unavailable')
  assert.equal(recommend([baseline,smaller]).reason,'no-alternative-model-measured')
  const result = recommend([baseline,smaller,poor])
  assert.equal(result.decision,'hold')
  assert.deepEqual(result.shortlist.map(r=>r.profile),['qwen3-256'])
})

test('built-in catalog contains only Qwen3-Embedding-0.6B profiles',()=>{
  assert.deepEqual(Object.keys(embeddingProfiles),['qwen3-legacy','qwen3','qwen3-256'])
  assert.ok(Object.values(embeddingProfiles).every(p=>p.model==='qwen3-embedding:0.6b'))
  for (const name of ['bge-m3','snowflake','snowflake-256','qwen3-4b','embeddinggemma'])
    assert.throws(()=>getEmbeddingProfile(name),/Unknown embedding profile/)
})

test('screening reports unavailable when the remaining model is not installed',async t=>{
  t.mock.method(globalThis,'fetch',async(url)=>{
    assert.ok(String(url).endsWith('/api/tags'))
    return Response.json({models:[]})
  })
  const report = await quickBenchmark()
  assert.deepEqual(report.results.map(r=>r.status),['unavailable','unavailable','unavailable'])
})
