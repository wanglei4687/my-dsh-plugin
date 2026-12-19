// Chinese-specific real Ollama screening, with project-separated target languages.
import { quickBenchmark } from './quick-profiles.mjs'
import { chineseRecallProjects } from './chinese-recall-corpus.mjs'

export async function chineseRecall(names) {
  return {...await quickBenchmark(names,chineseRecallProjects),suite:'chinese-recall-v1'}
}

if (import.meta.main) {
  const names = process.argv.slice(2)
  const report = await chineseRecall(names.length?names:undefined)
  console.log(JSON.stringify(report,null,2))
  if (report.results.some(r=>r.status==='failed')||!report.results.some(r=>r.status==='measured')) process.exitCode=1
}
