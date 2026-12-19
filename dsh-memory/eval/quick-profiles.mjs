// Small, real-vector screening corpus. Batched provider vectors are replayed
// through the real local plugin so ranking is measured without repeated CPU
// inference. This is not an end-to-end latency or held-out benchmark.
import {mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {boot,makeSession} from './eval-bilingual.mjs'
import {embeddingProfiles,getEmbeddingProfile} from '../embedding-profiles.js'

const documents = [
  'Production releases require two reviewers before rollout.',
  '开发环境的数据库备份只保留七天。',
  'The SQLite write path uses WAL and batches transactions.',
  '模型调用失败后禁止绕过本地性限制。',
]
const questions = [
  ['zh-to-en','上线需要几个人批准？',0],
  ['en-to-zh','How long are dev database backups kept?',1],
  ['en-to-en','How are SQLite writes optimized?',2],
  ['zh-to-zh','路由不成功可以违反本地性约束吗？',3],
  ['absent','How do I tune a piano?',null],
  ['absent','正式环境的邮箱密码是什么？',null],
]
const modes = ['keyword','semantic','hybrid']
const strictModes = [.3,.4,.5,.6].map(n=>'strict-'+n)

const defaultProjects = [{documents,questions}]
const allModes = [...modes,...strictModes]

export function summarizeScreening(rows) {
  const positives = rows.filter(r=>r.target!==null)
  const negatives = rows.filter(r=>r.target===null)
  return Object.fromEntries(allModes.map(mode=>[mode,{
    top1:positives.filter(r=>r[mode].rank===1).length,
    hit5:positives.filter(r=>r[mode].rank>0).length,total:positives.length,
    mrr5:positives.length ? positives.reduce((sum,r)=>sum+(r[mode].rank?1/r[mode].rank:0),0)/positives.length : null,
    emptyOnAbsent:negatives.filter(r=>r[mode].returned===0).length,absent:negatives.length,
  }]))
}

export async function quickBenchmark(names = Object.keys(embeddingProfiles), projects = defaultProjects) {
  const realFetch = globalThis.fetch
  const inventory = async () => {
    const r = await realFetch('http://127.0.0.1:11434/api/tags',{redirect:'error',signal:AbortSignal.timeout(10000)})
    if (!r.ok) throw Error('Ollama inventory HTTP '+r.status)
    return (await r.json()).models
  }
  const find = (all,model)=>all.find(m=>m.name===model||m.model===model)
  const registered = await inventory()
  const cached = new Map(), results = [], batches = []
  for (const name of names) {
    const e = getEmbeddingProfile(name)
    const model = find(registered,e.model)
    if (!model?.digest) { results.push({profile:name,model:e.model,status:'unavailable'}); continue }
    console.error('Screening '+name)
    const key = JSON.stringify([e.model,model.digest,e.dimensions])
    if (!cached.has(key)) cached.set(key,new Map())
    const vectors = cached.get(key)
    const inputs = [...new Set(projects.flatMap(({documents,questions})=>[
      ...documents.map(s=>(e.documentPrefix??'')+s),...questions.map(([,s])=>(e.queryPrefix??'')+s),
    ]))]
      .filter(s=>!vectors.has(s))
    const root = mkdtempSync(join(tmpdir(),'memory-profile-screen-'))
    let host
    try {
      for (let i=0;i<inputs.length;i+=4) {
        const input = inputs.slice(i,i+4)
        const start = performance.now()
        const r = await realFetch(e.baseUrl+'/embeddings',{method:'POST',redirect:'error',headers:{'content-type':'application/json'},
          body:JSON.stringify({model:e.model,input}),signal:AbortSignal.timeout(120000)})
        if (!r.ok) throw Error('Embedding batch HTTP '+r.status)
        const body = await r.json()
        if (!Array.isArray(body.data)||body.data.length!==input.length) throw Error('Invalid embedding batch size')
        const ordered = [...body.data].sort((a,b)=>a.index-b.index)
        for (const [j,row] of ordered.entries()) {
          if (row.index!==j || row.embedding?.length!==e.dimensions ||
              !row.embedding.every(Number.isFinite) || !row.embedding.some(x=>x!==0)) throw Error('Invalid embedding batch vector')
          vectors.set(input[j],row.embedding)
        }
        if (find(await inventory(),e.model)?.digest!==model.digest) throw Error('Model digest changed during batch')
        batches.push({profile:name,inputs:input.length,ms:performance.now()-start})
      }
      globalThis.fetch = async (url,options) => {
        if (String(url)!==e.baseUrl+'/embeddings') return realFetch(url,options)
        const request = JSON.parse(options.body)
        if (request.model!==e.model || !vectors.has(request.input)) throw Error('Unmeasured embedding input')
        return Response.json({data:[{embedding:vectors.get(request.input)}]})
      }
      host = boot(root,e)
      const rows = []
      for (const [projectIndex,{documents,questions}] of projects.entries()) {
        const cwd = join(root,'project-'+projectIndex)
        mkdirSync(cwd)
        const writer = makeSession(host,'store-'+projectIndex,cwd)
        const reader = makeSession(host,'recall-'+projectIndex,cwd)
        const ids = []
        for (const content of documents) {
          const saved = await writer.call('memory_save',{content,scope:'project',trigger:'explicit'})
          if (!saved.id || ids.includes(saved.id)) throw Error('Invalid screening fixture')
          ids.push(saved.id)
        }
        for (const [caseIndex,[direction,query,target,kind]] of questions.entries()) {
          if (target!==null && (!Number.isInteger(target)||target<0||target>=ids.length))
            throw Error('Invalid screening target')
          const row = {direction,target,project:projectIndex,case:caseIndex+1,...(kind?{kind}:{})}
          for (const mode of allModes) {
            const strict = mode.startsWith('strict-')
            const searchMode = strict?'hybrid':mode
            const floor = Number(mode.slice(7))
            const res = await reader.call('memory_search',{query,mode:searchMode,scope:'project',limit:5,
              ...(strict?{strictHybrid:true,minScore:floor}:{})})
            if (res.mode!==searchMode||res.fallback||res.truncated||res.memories.some(m=>!ids.includes(m.id)))
              throw Error('Incomplete screening search')
            if (strict && res.memories.some(m=>!Number.isFinite(m.score)||m.score<floor))
              throw Error('Candidate below strict threshold')
            row[mode] = {rank:target===null?null:res.memories.findIndex(m=>m.id===ids[target])+1,returned:res.memories.length}
          }
          rows.push(row)
        }
      }
      if (host.digest()!==model.digest||find(await inventory(),e.model)?.digest!==model.digest) throw Error('Model digest changed')
      const metrics = summarizeScreening(rows)
      const directions = Object.fromEntries([...new Set(rows.map(r=>r.direction))].map(direction=>
        [direction,summarizeScreening(rows.filter(r=>r.direction===direction))]))
      results.push({profile:name,model:e.model,dimensions:e.outputDimensions??e.dimensions,digest:model.digest,status:'measured',metrics,directions,rows})
    } catch (error) {
      cached.delete(key)
      results.push({profile:name,model:e.model,status:'failed',reason:error.message})
    } finally {
      try {host?.dispose()} finally {globalThis.fetch=realFetch; rmSync(root,{recursive:true,force:true})}
    }
  }
  return {provider:'ollama',method:'real-batched-vector-screening',batches,results,
    recommendation:{decision:'hold',reason:'small non-held-out screening; validate profiles on a larger prospective corpus before changing default'}}
}

if (import.meta.main) {
  const names = process.argv.slice(2)
  const report = await quickBenchmark(names.length?names:undefined)
  console.log(JSON.stringify(report,null,2))
  if (report.results.some(r=>r.status==='failed')||!report.results.some(r=>r.status==='measured')) process.exitCode=1
}
