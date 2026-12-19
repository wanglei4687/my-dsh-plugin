// Compare the same queries against a fully populated, disposable project.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot, makeSession, recallTopics } from './eval-bilingual.mjs'

const modes = ['keyword','semantic','hybrid']

export function summarize(rows) {
  if (!rows.length) throw Error('Empty comparison')
  const result = {}
  for (const mode of modes) {
    const ranks = rows.map(row=>row[mode].rank)
    const times = rows.map(row=>row[mode].ms).sort((a,b)=>a-b)
    result[mode] = {
      top1:ranks.filter(r=>r===1).length, hit5:ranks.filter(Boolean).length, total:rows.length,
      mrr5:ranks.reduce((sum,r)=>sum+(r ? 1/r : 0),0)/rows.length,
      p95ms:times[Math.ceil(0.95*times.length)-1],
    }
  }
  result.hybridVsKeyword = {
    gained:rows.filter(r=>r.hybrid.rank && !r.keyword.rank).length,
    lost:rows.filter(r=>!r.hybrid.rank && r.keyword.rank).length,
  }
  return result
}

export async function compare(local = false) {
  const root = mkdtempSync(join(tmpdir(),'memory-recall-'))
  let host
  try {
    host = boot(root,local)
    const groups = {}, all = [], disagreements = []
    for (const [language, topics] of Object.entries(recallTopics)) {
      const dir = join(root,language)
      mkdirSync(dir)
      const store = makeSession(host,language+'-store',dir)
      const reader = makeSession(host,language+'-read',dir)
      const ids = []
      for (const [content] of topics) {
        const saved = await store.call('memory_save',{content,scope:'project',trigger:'explicit'})
        if (!saved.id || ids.includes(saved.id)) throw Error('Fixture was not saved independently')
        ids.push(saved.id)
      }
      for (const [queryLanguage, queries] of Object.entries(recallTopics)) {
        if (queries.length !== ids.length) throw Error('Unpaired bilingual fixtures')
        const direction = queryLanguage+'-to-'+language
        const rows = []
        for (const [i,[,query]] of queries.entries()) {
          const row = {}
          // Rotate the first channel to distribute warm-cache effects.
          for (let j=0; j<modes.length; j++) {
            const mode = modes[(i+j)%modes.length]
            const start = performance.now()
            const res = await reader.call('memory_search',{query,mode,scope:'project',limit:5})
            const ms = performance.now()-start
            if (res.mode !== mode || res.fallback || res.truncated) throw Error('Incomplete '+mode+' search')
            if (res.memories.some(m=>!ids.includes(m.id))) throw Error('Unexpected project hit')
            row[mode] = {rank:res.memories.findIndex(m=>m.id===ids[i])+1,ms}
          }
          if (modes.some(mode=>row[mode].rank !== 1)) {
            const ranks = Object.fromEntries(modes.map(mode=>[mode,row[mode].rank || null]))
            disagreements.push({direction,topic:i+1,ranks})
          }
          rows.push(row)
        }
        groups[direction] = summarize(rows)
        if (local) console.error('Completed '+direction+' ('+rows.length+' queries)')
        all.push(...rows)
      }
    }
    if (local) {
      const initial = host.digest()
      const res = await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(10000)})
      if (!res.ok || !initial || initial !== host.digest()) throw Error('Missing or changed Ollama model digest')
    }
    const {model,dimensions,outputDimensions = dimensions} = host.embedding
    return {provider:local?'ollama':'stub',model,dimensions,outputDimensions,digest:host.digest(),
      embeddingCalls:host.embedCalls(),groups,overall:summarize(all),disagreements}
  } finally {
    try { host?.dispose() } finally { rmSync(root,{recursive:true,force:true}) }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 1 || args[0] !== '--ollama')) throw Error('Usage: node compare-recall.mjs [--ollama]')
  console.log(JSON.stringify(await compare(args.length===1),null,2))
}
