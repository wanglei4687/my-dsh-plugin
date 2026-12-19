import test from 'node:test'
import assert from 'node:assert/strict'
import { chineseRecall } from './chinese-recall.mjs'
import { chineseRecallProjects } from './chinese-recall-corpus.mjs'
import { summarizeScreening } from './quick-profiles.mjs'

const directions = ['zh-to-zh','zh-to-en','en-to-zh']
const allModes = ['keyword','semantic','hybrid','strict-0.3','strict-0.4','strict-0.5','strict-0.6']

test('Chinese corpus has six distinct positive targets and two negative cases per direction',()=>{
  const allQuestions = chineseRecallProjects.flatMap(p=>p.questions)
  assert.equal(allQuestions.length,24)
  for (const direction of directions) {
    const rows = allQuestions.filter(row=>row[0]===direction)
    assert.equal(rows.length,8)
    assert.deepEqual(rows.filter(r=>r[2]!==null).map(r=>r[2]).sort(),[0,1,2,3,4,5])
    assert.deepEqual(rows.filter(r=>r[2]===null).map(r=>r[3]).sort(),['missing-attribute','unrelated'])
  }
  for (const {documents,questions} of chineseRecallProjects) {
    assert.equal(new Set(documents).size,6)
    assert.ok(questions.every(([,q,target])=>target===null||q!==documents[target]))
  }
})

test('Chinese benchmark runs all directions and profiles, keeps target projects isolated, and scores mock vectors correctly',async t=>{
  // An oracle fixture verifies the tool path and metric accounting. It
  // deliberately does not measure language understanding of a real model.
  const indexes = new Map()
  for (const [project,{documents,questions}] of chineseRecallProjects.entries()) {
    for (const [i,document] of documents.entries()) indexes.set(document,project*16+i)
    for (const [,query,target] of questions) indexes.set(query,target===null?200:project*16+target)
  }
  const batches = []
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if (String(url).endsWith('/api/tags'))
      return Response.json({models:[{name:'qwen3-embedding:0.6b',digest:'chinese-fixture'}]})
    assert.equal(url,'http://127.0.0.1:11434/v1/embeddings')
    const {input} = JSON.parse(options.body)
    assert.ok(Array.isArray(input))
    batches.push(...input)
    return Response.json({data:input.map((text,index)=>{
      const query = text.startsWith('Instruct: ')?text.split('\nQuery: ')[1]:text
      const i = indexes.get(query)
      assert.notEqual(i,undefined)
      const embedding = Array(1024).fill(0)
      embedding[i] = 1
      return {index,embedding}
    })})
  })
  const before = globalThis.fetch
  const report = await chineseRecall()
  assert.equal(globalThis.fetch,before)
  assert.equal(report.suite,'chinese-recall-v1')
  assert.equal(batches.length,60) // documents + two query formats; 256d reuses raw vectors
  assert.deepEqual(report.results.map(r=>r.status),['measured','measured','measured'])
  for (const profile of report.results) {
    assert.equal(profile.rows.length,24)
    assert.equal(profile.metrics.semantic.total,18)
    assert.equal(profile.metrics.semantic.absent,6)
    assert.deepEqual(Object.keys(profile.directions).sort(),directions.slice().sort())
    for (const direction of directions) {
      const group = profile.directions[direction]
      for (const mode of ['semantic','strict-0.5']) {
        assert.deepEqual(group[mode],{top1:6,hit5:6,total:6,mrr5:1,emptyOnAbsent:2,absent:2})
      }
    }
  }
})

test('MRR and absent rejection use separate denominators and never count missing answers as hits',()=>{
  const row = (target,rank,returned)=>({target,...Object.fromEntries(allModes.map(mode=>[mode,{rank,returned}]))})
  const stats = summarizeScreening([row(0,1,2),row(1,2,4),row(2,0,1),row(null,null,0),row(null,null,1)])
  assert.deepEqual(stats.hybrid,{top1:1,hit5:2,total:3,mrr5:.5,emptyOnAbsent:1,absent:2})
  assert.equal(summarizeScreening([row(null,null,0)]).hybrid.mrr5,null)
})
