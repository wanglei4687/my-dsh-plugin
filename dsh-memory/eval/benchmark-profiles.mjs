// Real, local-only benchmark. Never downloads models or reads user memories.
import { embeddingProfiles, getEmbeddingProfile } from '../embedding-profiles.js'
import { compare } from './compare-recall.mjs'
import { challenge } from './challenge-recall.mjs'

export function recommend(results) {
  const baseline = results.find(r=>r.profile==='qwen3-legacy' && r.status==='measured')
  if (!baseline) return {decision:'hold',reason:'baseline-unavailable'}
  const candidates = results.filter(r=>r.status==='measured' && r.profile!==baseline.profile)
  const noRegression = r => Object.keys(baseline.bilingual.groups).every(group=>
    r.bilingual.groups[group].hybrid.hit5>=baseline.bilingual.groups[group].hybrid.hit5 &&
    r.bilingual.groups[group].hybrid.top1>=baseline.bilingual.groups[group].hybrid.top1
  ) && ['top1','hit5','emptyOnAbsent'].every(k=>r.difficult.metrics.hybrid[k]>=baseline.difficult.metrics.hybrid[k])
  const eligible = candidates.filter(noRegression).sort((a,b)=>
    b.difficult.metrics.hybrid.emptyOnAbsent-a.difficult.metrics.hybrid.emptyOnAbsent ||
    b.difficult.metrics.hybrid.top1-a.difficult.metrics.hybrid.top1 ||
    b.bilingual.overall.hybrid.top1-a.bilingual.overall.hybrid.top1 ||
    a.dimensions-b.dimensions ||
    a.bilingual.overall.hybrid.p95ms-b.bilingual.overall.hybrid.p95ms)
  const shortlist = eligible.map(r=>({profile:r.profile,dimensions:r.dimensions,
    p95ms:r.bilingual.overall.hybrid.p95ms}))
  // The corpus is already known, so shortlist only. Do not tune thresholds
  // here and claim a prospective/held-out improvement.
  return {decision:'hold',reason:!candidates.some(r=>r.model!==baseline.model)
    ?'no-alternative-model-measured':eligible.length?'prospective-validation-required':'no-nonregressing-candidate',shortlist}
}

export async function benchmark(names = Object.keys(embeddingProfiles)) {
  const tags = async () => {
    const response = await fetch('http://127.0.0.1:11434/api/tags',{signal:AbortSignal.timeout(10000),redirect:'error'})
    if (!response.ok) throw Error('Ollama tags HTTP ' + response.status)
    return (await response.json()).models
  }
  const registered = await tags()
  const results = []
  for (const name of names) {
    const profile = getEmbeddingProfile(name)
    const model = registered.find(m=>m.name===profile.model || m.model===profile.model)
    if (!model?.digest) {
      results.push({profile:name,model:profile.model,status:'unavailable'})
      continue
    }
    console.error('Measuring '+name)
    try {
      const bilingual = await compare(profile)
      const difficult = await challenge(profile,true)
      const final = (await tags()).find(m=>m.name===profile.model || m.model===profile.model)
      if (bilingual.digest!==model.digest || difficult.digest!==model.digest || final?.digest!==model.digest)
        throw Error('Model digest changed during benchmark')
      results.push({profile:name,model:profile.model,dimensions:profile.outputDimensions??profile.dimensions,
        status:'measured',digest:model.digest,bilingual,difficult})
    } catch (error) {
      results.push({profile:name,model:profile.model,status:'failed',reason:error.message})
    }
  }
  return {provider:'ollama',results,recommendation:recommend(results)}
}

if (import.meta.main) {
  const names = process.argv.slice(2)
  const report = await benchmark(names.length ? names : undefined)
  console.log(JSON.stringify(report,null,2))
  if (report.results.some(r=>r.status==='failed') || !report.results.some(r=>r.status==='measured')) process.exitCode=1
}
