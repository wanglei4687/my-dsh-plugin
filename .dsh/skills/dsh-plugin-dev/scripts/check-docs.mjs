// Check the repository's inline Markdown links and examples without network access.
// The checker accepts an injected root so tests can use synthetic fixtures.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export function headingSlug(title) {
  return title.trim().toLowerCase()
    .replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-')
}

function headingAnchors(markdown) {
  const used = new Set()
  const counts = new Map()
  let fence = null
  for (const line of markdown.split('\n')) {
    if (line.startsWith('```')) {
      fence = fence === null ? line.slice(3).trim() : null
      continue
    }
    if (fence !== null) continue
    const match = line.match(/^#+ (.+)$/)
    if (!match) continue
    const base = headingSlug(match[1])
    let anchor = base
    if (used.has(anchor)) {
      let suffix = (counts.get(base) ?? 0) + 1
      while (used.has(base + '-' + suffix)) suffix++
      anchor = base + '-' + suffix
      counts.set(base, suffix)
    } else {
      counts.set(base, 0)
    }
    used.add(anchor)
  }
  return used
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function collectDocuments(root, failures) {
  const documents = []
  const docsDir = join(root, 'docs')
  if (!existsSync(docsDir)) {
    failures.push('Cannot read docs directory: docs')
  } else {
    const entries = readdirSync(docsDir, { recursive: true })
      .map(entry => join('docs', entry))
      .filter(file => file.endsWith('.md') && isFile(join(root, file)))
      .sort()
    documents.push(...entries)
  }
  documents.push(
    'README.md',
    'AGENTS.md',
    'dsh-context/README.md',
    'dsh-model-routing/README.md',
    'dsh-observability/README.md',
    '.dsh/skills/dsh-plugin-dev/SKILL.md',
    '.dsh/skills/dsh-usage-advisor/SKILL.md',
  )
  return documents
}

export function checkDocs({ root } = {}) {
  if (!root) throw Error('checkDocs requires a root directory')
  const absRoot = resolve(root)
  const failures = []
  const unverifiedReferences = []
  const headings = new Map()
  let links = 0
  let anchors = 0
  let examples = 0

  const read = file => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
  const documents = collectDocuments(absRoot, failures)

  function checkLink(file, line, url) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return
    const hashIndex = url.indexOf('#')
    const pathPart = hashIndex === -1 ? url : url.slice(0, hashIndex)
    const rawAnchor = hashIndex === -1 ? '' : url.slice(hashIndex + 1)
    const decodedPath = pathPart ? decodeURIComponent(pathPart) : ''
    const targetAbs = decodedPath ? resolve(dirname(file), decodedPath) : file
    const targetRel = relative(absRoot, targetAbs).split(sep).join('/')
    if (!existsSync(targetAbs)) {
      if ((targetRel === 'deepseek-harness' || targetRel.startsWith('deepseek-harness/')) &&
          !existsSync(join(absRoot, 'deepseek-harness'))) {
        unverifiedReferences.push({ file: relative(absRoot, file), line, url })
        return
      }
      throw Error('missing target ' + url)
    }
    links++
    if (!rawAnchor || !targetAbs.endsWith('.md')) return
    if (!headings.has(targetAbs)) headings.set(targetAbs, headingAnchors(read(targetAbs)))
    const anchor = decodeURIComponent(rawAnchor)
    if (!headings.get(targetAbs).has(anchor)) throw Error('missing heading ' + url)
    anchors++
  }

  for (const fileRel of documents) {
    const file = resolve(absRoot, fileRel)
    let text
    try {
      text = read(file)
    } catch (error) {
      failures.push(fileRel + ': ' + error.message)
      continue
    }
    const lines = text.split('\n')
    let fence = null
    for (const [index, line] of lines.entries()) {
      const fail = message => failures.push(fileRel + ':' + (index + 1) + ' ' + message)
      if (/[ \t]+$/.test(line)) fail('trailing whitespace')
      if (line.startsWith('```')) {
        if (!fence) fence = { lang: line.slice(3).trim().toLowerCase(), start: index + 1 }
        else {
          if (fence.lang === 'json') {
            try {
              JSON.parse(lines.slice(fence.start, index).join('\n'))
              examples++
            } catch {
              fail('invalid JSON example starting at ' + fence.start)
            }
          }
          fence = null
        }
        continue
      }
      if (fence) continue
      for (const [, url] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
        try {
          checkLink(file, index + 1, url)
        } catch (error) {
          fail(error.message)
        }
      }
    }
    if (fence) failures.push(fileRel + ': unclosed code fence')
  }

  const counts = {
    documents: documents.length,
    links,
    anchors,
    jsonExamples: examples,
    unverifiedReferences: unverifiedReferences.length,
  }
  return {
    ok: failures.length === 0,
    status: failures.length ? 'failed' : unverifiedReferences.length ? 'passed-with-unverified' : 'passed',
    failures,
    unverifiedReferences,
    counts,
  }
}

export function describeDocsReport(report) {
  if (!report.ok) return 'Failed: ' + report.failures.length + ' documentation problem(s)'
  if (report.counts.unverifiedReferences > 0) {
    return 'Passed with unverified references: ' + report.counts.unverifiedReferences +
      ' optional deepseek-harness checkout reference(s) not checked (checkout absent)'
  }
  return 'Passed: documentation checks'
}

function isMain() {
  const entry = process.argv[1]
  return Boolean(entry) && resolve(entry) === fileURLToPath(import.meta.url)
}

if (isMain()) {
  const root = resolve(import.meta.dirname, '../../../..')
  const report = checkDocs({ root })
  console.log(report.counts)
  console.log(describeDocsReport(report))
  if (report.unverifiedReferences.length) {
    console.warn('SKIP optional Harness checkout links:', report.unverifiedReferences.length)
  }
  if (!report.ok) {
    console.error(report.failures.join('\n'))
    process.exitCode = 1
  }
}
