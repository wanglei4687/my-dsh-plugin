// Diagnostic only. No profile data, remote providers or persistent cache.
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {boot,makeSession} from './eval-bilingual.mjs'

const records = [
  'Production releases require two reviewers before rollout.',
  'Staging releases run automatically on each merge.',
  'The nightly backup of the billing database expires after thirty days.',
  'The nightly backup of the analytics database expires after seven days.',
  '订单服务的访问令牌每小时轮换一次。',
  '库存服务的访问令牌每天轮换一次。',
  '测试集群只允许内网访问。',
  '生产集群的外部流量必须经过网关。',
]
// Expected record positions are zero-based. A null target means no relevant record.
const cases = [
  ['paraphrase','上线前需要几个人签字同意？',0],
  ['paraphrase','Which environment deploys without human intervention?',1],
  ['paraphrase','How often do credentials change for the order API?',4],
  ['paraphrase','Which environment cannot be reached from the public internet?',6],
  ['nearMatch','billing database nightly backup retention',2],
  ['nearMatch','analytics database nightly backup retention',3],
  ['nearMatch','库存服务访问令牌多久更换？',5],
  ['nearMatch','生产集群外部访问路径',7],
  ['absent','How do I calibrate a violin tuner?',null],
  ['absent','员工年假有几天？',null],
  ['absent','Where is the billing backup encryption key stored?',null],
  ['absent','库存服务使用哪一种数据库？',null],
]
const modes = ['keyword','semantic','hybrid']
const stats = values => {
  const sorted = [...values].sort((a,b)=>a-b)
  const percentile = p => sorted[Math.ceil(sorted.length*p)-1]
  return {n:values.length,p50:percentile(.5),p95:percentile(.95)}
}

// Simulate stopping on any lexical hit. This does not change the search tool.
export function scoreChallenge(rows, extraModes=[]) {
  const metrics = {}
  const positive = rows.filter(r=>r.kind!=='absent')
  const negative = rows.filter(r=>r.kind==='absent')
  if (!positive.length || !negative.length) throw Error('Missing challenge labels')
  for (const mode of [...modes,...extraModes,'keywordFirst']) {
    const result = r=>mode==='keywordFirst' ? (r.keyword.returned ? r.keyword : r.hybrid) : r[mode]
    metrics[mode] = {
      top1:positive.filter(r=>result(r).rank===1).length,
      hit5:positive.filter(r=>result(r).rank>0).length,total:positive.length,
      emptyOnAbsent:negative.filter(r=>!result(r).returned).length,absent:negative.length,
    }
  }
  metrics.keywordFirst.skippedQueries = rows.filter(r=>r.keyword.returned>0).length
  return metrics
}

export async function challenge(local=false, sweep=false) {
  const thresholds = sweep ? [0.3,0.4,0.5,0.6,0.7,0.8] : []
  const variants = thresholds.map(value=>'strict-'+value)
  const root = mkdtempSync(join(tmpdir(),'memory-challenge-'))
  let host
  try {
    host = boot(root,local)
    const store = makeSession(host,'write',root)
    const reader = makeSession(host,'read',root)
    const ids = []
    for (const content of records) {
      const saved = await store.call('memory_save',{content,scope:'project',trigger:'explicit'})
      if (!saved.id || ids.includes(saved.id)) throw Error('Invalid record fixture')
      ids.push(saved.id)
    }
    const digest = host.digest()
    const request = globalThis.fetch
    const durations = []
    // Include request dispatch, response body transfer and JSON decoding.
    globalThis.fetch = async (url,init) => {
      const start = performance.now()
      const response = await request(url,init)
      if (!String(url).endsWith('/embeddings') || !response.ok) return response
      const body = await response.json()
      durations.push(performance.now()-start)
      return {ok:true,json:async()=>body}
    }
    const rows = [], keywordMs = [], pairMs = [], residualMs = []
    for (const [kind,query,target] of cases) {
      const search = async (mode,minScore) => {
        const options = minScore===undefined ? {} : {strictHybrid:true,minScore}
        const res = await reader.call('memory_search',{query,mode,scope:'project',limit:5,...options})
        if (res.mode!==mode || res.fallback || res.truncated || res.memories.some(m=>!ids.includes(m.id)))
          throw Error('Unexpected search result')
        if (minScore!==undefined && res.memories.some(m=>!Number.isFinite(m.score) || m.score<minScore))
          throw Error('Candidate below strict threshold')
        return res.memories.map(m=>ids.indexOf(m.id))
      }
      const start = performance.now()
      const keyword = await search('keyword')
      const split = performance.now()
      keywordMs.push(split-start)
      const before = durations.length
      const [semantic,hybrid,...strict] = await Promise.all([
        search('semantic'),search('hybrid'),...thresholds.map(value=>search('hybrid',value)),
      ])
      const elapsed = performance.now()-split
      pairMs.push(elapsed)
      if (durations.length === before+1) residualMs.push(elapsed-durations[before])
      const results = {keyword,semantic,hybrid}
      variants.forEach((name,i)=>{results[name]=strict[i]})
      const row = {kind,case:rows.length+1}
      for (const mode of Object.keys(results)) {
        const hits = results[mode]
        row[mode] = {returned:hits.length,rank:target===null ? null : hits.indexOf(target)+1}
      }
      rows.push(row)
    }
    if (local) {
      const res = await request('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(10000)})
      if (!res.ok || !digest || digest!==host.digest()) throw Error('Missing or changed model digest')
    }
    return {model:host.embedding.model,digest,metrics:scoreChallenge(rows,variants),queryEmbeddingCalls:durations.length,
      ms:{keyword:stats(keywordMs),[sweep?'parallelSweep':'parallelPair']:stats(pairMs),embeddingRequest:stats(durations),
        outsideRequest:residualMs.length ? stats(residualMs) : null},rows}
  } finally {
    try { host?.dispose() } finally { rmSync(root,{recursive:true,force:true}) }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.some(arg=>!['--ollama','--sweep'].includes(arg))) throw Error('Usage: node challenge-recall.mjs [--ollama] [--sweep]')
  console.log(JSON.stringify(await challenge(args.includes('--ollama'),args.includes('--sweep')),null,2))
}
