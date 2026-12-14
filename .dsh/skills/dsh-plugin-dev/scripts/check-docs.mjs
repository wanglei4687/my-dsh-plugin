// Check the repository's inline Markdown links and examples without network access.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname,'../../../..')
process.chdir(root)
const docs = readdirSync('docs',{recursive:true}).filter(f=>f.endsWith('.md')).map(f=>join('docs',f))
docs.push('README.md','AGENTS.md','dsh-context/README.md','.dsh/skills/dsh-plugin-dev/SKILL.md')
const headings = new Map()
const failures = []
let links = 0, anchors = 0, examples = 0, referenceSkipped = 0
function read(file) { return readFileSync(file,'utf8').replaceAll('\r\n','\n') }
function checkLink(file,url) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return
  const [path,anchor] = url.split('#')
  const target = path ? relative(root,resolve(dirname(file),decodeURIComponent(path))) : file
  if (!existsSync(target)) {
    if (target.startsWith('deepseek-harness/') && !existsSync('deepseek-harness')) {
      referenceSkipped++
      return
    }
    throw Error('missing target '+url)
  }
  links++
  if (!anchor || !target.endsWith('.md')) return
  if (!headings.has(target)) {
    const titles = [...read(target).replace(/^```[^\n]*\n[\s\S]*?^``` *$/gm,'').matchAll(/^#+ (.+)$/gm)]
    headings.set(target,new Set(titles.map(([,title])=>title.trim().toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu,'').replaceAll(' ','-'))))
  }
  if (!headings.get(target).has(decodeURIComponent(anchor))) throw Error('missing heading '+url)
  anchors++
}
for (const file of docs) {
  const lines = read(file).split('\n')
  let fence = null
  for (const [index,line] of lines.entries()) {
    const fail = message=>failures.push(file+':'+(index+1)+' '+message)
    if (/[ \t]+$/.test(line)) fail('trailing whitespace')
    if (line.startsWith('```')) {
      if (!fence) fence = {lang:line.slice(3).trim(),start:index+1}
      else {
        if (fence.lang==='json') {
          try { JSON.parse(lines.slice(fence.start,index).join('\n')); examples++ }
          catch { fail('invalid JSON example starting at '+fence.start) }
        }
        fence = null
      }
      continue
    }
    if (fence) continue
    for (const [,url] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      try { checkLink(file,url) } catch (err) { fail(err.message) }
    }
  }
  if (fence) failures.push(file+': unclosed code fence')
}
if (referenceSkipped) console.warn('SKIP optional Harness checkout links:',referenceSkipped)
console.log({documents:docs.length,links,anchors,jsonExamples:examples})
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
}
