// New synthetic topics. Exact lookup receives a curated key, never an inferred one.
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {boot,makeSession} from './eval-bilingual.mjs'

const fixtures = [
  ['harbor.checkin','16:00','Harbor Lodge accepts arrivals from four in the afternoon.',
    '港湾旅馆最早几点能入住？','harbor.checkout','What time must guests leave Harbor Lodge?'],
  ['orchard.checkin','14:00','Orchard Inn accepts arrivals from two in the afternoon.',
    'When can I get my room at Orchard Inn?','orchard.parking','果园旅馆停车收费是多少？'],
  ['aurora.region','Singapore','极光项目的数据只保存在新加坡。',
    'Where does the Aurora project keep its data?','aurora.retention','极光项目保存多少天的数据？'],
  ['atlas.region','Tokyo','地图册项目的数据只保存在东京。',
    '地图册项目数据存储位置？','atlas.owner','Who owns data for the Atlas project?'],
  ['museum.closed','Tuesday','The maritime museum shuts its doors every Tuesday.',
    '海事博物馆周几休馆？','museum.fee','How much is maritime museum admission?'],
  ['gallery.closed','Monday','城市画廊每周一闭馆。',
    'On what day is the city gallery closed?','gallery.address','城市画廊的地址是什么？'],
]

export async function evaluateFacts(local=false) {
  const dir=mkdtempSync(join(tmpdir(),'memory-facts-'))
  let host
  try {
    host=boot(dir,local)
    const write=makeSession(host,'author',dir)
    const read=makeSession(host,'reader',dir)
    const ids=[]
    for (const [key,value,content] of fixtures) {
      const saved=await write.call('memory_save',{scope:'project',trigger:'explicit',content,record:{kind:'fact',key,value}})
      if (!saved.id || ids.includes(saved.id)) throw Error('Fixture save failed')
      ids.push(saved.id)
    }
    const digest=host.digest()
    const rows=[]
    let exactCalls=0
    for (const [i,[key,value,,query,missing,other]] of fixtures.entries()) {
      for (const [field,text,expected] of [[key,query,true],[missing,other,false]]) {
        const before=host.embedCalls()
        const exact=await read.call('memory_search',{intent:'fact',key:field,scope:'project'})
        exactCalls+=host.embedCalls()-before
        if (expected ? exact.status!=='found' || exact.memories[0]?.id!==ids[i] ||
          exact.memories[0]?.recordValue!==value : exact.status!=='missing' || exact.memories.length)
          throw Error('Incorrect fact result for '+field)
        const ranked=await read.call('memory_search',{mode:'hybrid',strictHybrid:true,minScore:0.4,scope:'project',query:text})
        if (ranked.fallback || ranked.truncated || ranked.memories.some(m=>!ids.includes(m.id))) throw Error('Invalid candidate set')
        rows.push({field,expected,exact:exact.status,returned:ranked.returnedCount,
          rank:expected ? ranked.memories.findIndex(m=>m.id===ids[i])+1 : null})
      }
    }
    if (local) {
      const res=await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(10000)})
      if (!res.ok || !digest || digest!==host.digest()) throw Error('Missing or changed model digest')
    }
    if (exactCalls) throw Error('Exact lookup contacted the embedding provider')
    return {model:host.embedding.model,digest,exactCalls,positive:fixtures.length,negative:fixtures.length,
      strictTop1:rows.filter(r=>r.rank===1).length,strictHit5:rows.filter(r=>r.rank>0).length,
      strictEmpty:rows.filter(r=>!r.expected && !r.returned).length,rows}
  } finally {
    try {host?.dispose()} finally {rmSync(dir,{recursive:true,force:true})}
  }
}

if (import.meta.main) {
  const args=process.argv.slice(2)
  if (args.length && (args.length!==1 || args[0]!=='--ollama')) throw Error('Usage: node fact-recall.mjs [--ollama]')
  console.log(JSON.stringify(await evaluateFacts(args.length===1),null,2))
}
