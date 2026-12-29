import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const EXTENSIONS = new Set(['.md', '.txt', '.json', '.js', '.mjs', '.ts', '.tsx', '.jsx', '.yaml', '.yml', '.toml', '.csv', '.py', '.rs', '.go', '.java', '.css', '.html'])
const IGNORED = new Set(['.git', 'node_modules', '.pnpm-store', 'dist', 'build', 'coverage', '.next', '.turbo'])

function extension(path) {
  const match = /\.[^./\\]+$/.exec(path)
  return match?.[0]?.toLowerCase() ?? ''
}

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\') || isAbsolute(value)) return null
  const parts = value.split('/')
  return parts.every(part => part && part !== '.' && part !== '..') ? parts.join('/') : null
}

function excerpt(content, terms) {
  const normalized = content.toLocaleLowerCase()
  let index = -1
  for (const term of terms) {
    index = normalized.indexOf(term)
    if (index >= 0) break
  }
  if (index < 0) return content.slice(0, 500)
  const start = Math.max(0, index - 160)
  return content.slice(start, Math.min(content.length, index + 340))
}

export function createProjectFileSource({ resolveRoot, id = 'project-files', authorize, maxFiles = 500, maxFileBytes = 65_536 } = {}) {
  if (typeof resolveRoot !== 'function' || !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 5000 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > 1_048_576) {
    throw new TypeError('Project file source requires a trusted root resolver and bounded limits')
  }
  return Object.freeze({
    id,
    type: 'file',
    locality: 'local',
    localities: Object.freeze({ storage: 'local', retrieval: 'local', embedding: 'unknown', modelInference: 'unknown' }),
    ...(authorize ? { authorize } : {}),
    async search(request, context) {
      const supplied = await resolveRoot(context.trustedScope)
      if (typeof supplied !== 'string' || !isAbsolute(supplied)) throw Error('project-file-root-unavailable')
      const root = realpathSync(supplied)
      const exact = request.exactId ? safeRelative(request.exactId) : null
      if (request.exactId && !exact) throw Error('project-file-invalid-identity')
      const terms = String(request.query ?? '').toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 16)
      const results = []
      let visited = 0
      const limit = Math.min(request.limit ?? 20, 100)
      const read = path => {
        const stat = lstatSync(path)
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxFileBytes || !EXTENSIONS.has(extension(path))) return null
        return { stat, content: readFileSync(path, 'utf8') }
      }
      const visit = path => {
        if (results.length >= limit || visited >= maxFiles || context.signal?.aborted) return
        const stat = lstatSync(path)
        if (stat.isSymbolicLink()) return
        if (stat.isDirectory()) {
          for (const entry of readdirSync(path).sort()) {
            if (IGNORED.has(entry)) continue
            visit(join(path, entry))
            if (results.length >= limit || visited >= maxFiles) break
          }
          return
        }
        visited++
        const loaded = read(path)
        if (!loaded) return
        const name = relative(root, path).split(sep).join('/')
        if (exact && name !== exact) return
        const haystack = `${name}\n${loaded.content}`.toLocaleLowerCase()
        if (!exact && terms.length && !terms.some(term => haystack.includes(term))) return
        const matched = exact ? 1 : terms.length ? terms.filter(term => haystack.includes(term)).length / terms.length : 0
        results.push({
          id: name,
          excerpt: excerpt(loaded.content, terms),
          relevanceScore: matched,
          provenance: { source: 'project-file', name, bytes: loaded.stat.size },
          freshness: loaded.stat.mtime.toISOString(),
          updatedAt: loaded.stat.mtime.toISOString(),
          accessScope: 'project',
          recoveryReference: { source: 'file', path: name },
          estimatedContextCost: null,
          matchedBy: [exact ? 'exact' : 'keyword'],
          metadata: { name, contentTruncated: loaded.content.length > 500 },
        })
      }
      if (exact) visit(resolve(root, exact))
      else visit(root)
      if (context.signal?.aborted) throw Object.assign(Error('cancelled'), { name: 'AbortError' })
      return results
    },
  })
}
