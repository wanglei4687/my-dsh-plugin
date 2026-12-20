// Structural checks for the development roadmap and native engine specification.
//
// This is deliberately a small Markdown table parser, not a general Markdown framework.
// It checks only stable structured invariants:
// - one primary schedule row per structured project ID across the core and compute queues
// - unique work-package IDs in the roadmap "Native engine delivery order" table; slice
//   suffixes such as N5a and N5b stay distinct IDs and are never folded into N5
// - E01-E18 references in the roadmap resolve to IDs declared in the native acceptance matrix
// - file artifacts declared in the roadmap "Next development batch" deliverable cells agree
//   with the native-spec "Work packages and interfaces" deliverable cells (the spec paths
//   are relative to dsh-context)
// - shell fenced `node` commands in the development and native guides reference existing
//   scripts; prose and design tables may name proposed or future paths without failing
//
// Directory entries (a trailing slash), prose, authorization claims, safety judgments and
// historical counts are intentionally not interpreted.
import { globSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROADMAP = 'docs/roadmap.md'
const NATIVE_SPEC = 'docs/plugins/native-compression-engine.md'
const COMMAND_GUIDES = ['docs/development.md', NATIVE_SPEC]
const SHELL_LANGUAGES = new Set(['sh', 'bash', 'shell', 'zsh'])
const QUEUE_HEADERS = ['Order', 'Work', 'Deliverable', 'Exit decision']

function normalize(text) {
  return text.trim().toLowerCase()
}

function splitTableRow(line) {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return body.split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'))
}

function isTableSeparator(line) {
  if (!line.trimStart().startsWith('|')) return false
  const cells = splitTableRow(line)
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell))
}

// Parse fenced-table blocks and remember the nearest section heading for each table.
function parseTables(markdown) {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const tables = []
  let section = ''
  let inFence = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (/^```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const heading = line.match(/^#{1,6}\s+(.+?)\s*$/)
    if (heading) {
      section = heading[1].trim()
      continue
    }
    if (!line.trimStart().startsWith('|')) continue
    if (!isTableSeparator(lines[index + 1] ?? '')) continue
    const headers = splitTableRow(line).map(normalize)
    const rows = []
    index += 2
    while (index < lines.length && lines[index].trimStart().startsWith('|')) {
      rows.push(splitTableRow(lines[index]))
      index++
    }
    index--
    tables.push({ section, headers, rows })
  }
  return tables
}

function findTable(tables, sectionName, requiredHeaders) {
  return tables.find(table =>
    normalize(table.section) === normalize(sectionName) &&
    requiredHeaders.every(header => table.headers.includes(normalize(header)))) ?? null
}

function cell(table, row, header) {
  const index = table.headers.indexOf(normalize(header))
  return index === -1 ? '' : (row[index] ?? '')
}

function workPackageId(text) {
  const token = text.trim().split(/\s+/)[0].replace(/^[`*_]+|[`*_]+$/g, '')
  return /^N\d+[a-z]?$/i.test(token) ? token : null
}

function checkSchedule(tables, failures) {
  const seen = new Map()
  for (const section of ['Next development batch', 'Compute engine delivery order']) {
    const table = findTable(tables, section, QUEUE_HEADERS)
    if (!table) {
      failures.push('Missing roadmap table: ' + section)
      continue
    }
    for (const row of table.rows) {
      const title = cell(table, row, 'Work')
      // Legacy N rows in the batch may list separate artifact slices; native IDs
      // get their single status in the Native engine delivery order table.
      if (section === 'Next development batch' && workPackageId(title)) continue
      const id = title.trim().split(/\s+/)[0].replace(/^[`*_]+|[`*_]+$/g, '')
      if (!/^[A-Z]+(?:-[A-Z]+)*-\d{2}[A-Z]?(?:-PRE)?$/.test(id)) {
        failures.push('Roadmap ' + section + ' row has no project work-package ID: ' + title)
        continue
      }
      if (seen.has(id)) {
        failures.push('Duplicate scheduled work-package ID: ' + id + ' (' + seen.get(id) + ' and ' + section + ')')
      } else {
        seen.set(id, section)
      }
    }
  }
  return seen.size
}

function looksLikeFileArtifact(token) {
  if (!token || /\s/.test(token)) return false
  if (token.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(token)) return false
  if (token.endsWith('/')) return false
  return token.includes('/') || /\.[A-Za-z0-9]+$/.test(token)
}

function normalizeArtifactPath(token) {
  let path = token.trim().replace(/^`+|`+$/g, '').replaceAll('\\', '/')
  if (path.startsWith('./')) path = path.slice(2)
  if (path.startsWith('dsh-context/')) path = path.slice('dsh-context/'.length)
  return path
}

function acceptanceReferences(markdown) {
  const references = new Set()
  const range = /\bE(\d{2})\s*[–—-]\s*E?(\d{2})\b/g
  let match
  while ((match = range.exec(markdown))) {
    const first = Number(match[1])
    const last = Number(match[2])
    const low = Math.min(first, last)
    const high = Math.max(first, last)
    for (let number = low; number <= high; number++) {
      references.add('E' + String(number).padStart(2, '0'))
    }
  }
  const single = /\bE(\d{2})\b/g
  while ((match = single.exec(markdown))) references.add(match[0])
  return references
}

function tokenizeShellLine(line) {
  const tokens = []
  const pattern = /"([^"]*)"|'([^']*)'|([^\s]+)/g
  let match
  while ((match = pattern.exec(line))) tokens.push(match[1] ?? match[2] ?? match[3])
  return tokens
}

function shellCommands(markdown) {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n')
  const commands = []
  let language = null
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (/^```/.test(line)) {
      if (language === null) {
        language = line.slice(3).trim().toLowerCase().split(/\s+/)[0] ?? ''
      } else {
        language = null
      }
      continue
    }
    if (language !== null && SHELL_LANGUAGES.has(language)) {
      commands.push({ line: index + 1, text: line })
    }
  }
  return commands
}

function parseAssignment(line) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"]*)"|'([^']*)'|(\S+))\s*$/)
  if (!match) return null
  return { name: match[1], value: match[2] ?? match[3] ?? match[4] }
}

function nodeOperands(line, variables) {
  const tokens = tokenizeShellLine(line)
  let index = 0
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) index++
  if (tokens[index] !== 'node') return null
  index++
  const operands = []
  let testMode = false
  for (; index < tokens.length; index++) {
    const raw = tokens[index]
    if (raw.startsWith('#')) break
    const token = raw.replace(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g, (value, braced, plain) => {
      const name = braced ?? plain
      return variables.has(name) ? variables.get(name) : value
    })
    if (token === '--test') {
      testMode = true
      continue
    }
    if (token.startsWith('--test=')) {
      testMode = true
      operands.push(token.slice('--test='.length))
      continue
    }
    if (token.startsWith('-')) continue
    if (token.includes('$')) return null
    if (testMode) {
      operands.push(token)
    } else {
      operands.push(token)
      break
    }
  }
  return operands
}

function existingScript(root, token) {
  if (/[*?\[]/.test(token)) {
    try {
      const matches = globSync(token, { cwd: root })
      return matches.some(match => isFile(resolve(root, match)))
    } catch {
      return false
    }
  }
  const target = token.startsWith('/') ? token : resolve(root, token)
  return isFile(target)
}

function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function checkPlan({ root } = {}) {
  if (!root) throw Error('checkPlan requires a root directory')
  const absRoot = resolve(root)
  const failures = []
  const counts = {
    workPackages: 0,
    scheduledPackages: 0,
    acceptanceIds: 0,
    artifactsCompared: 0,
    commandsChecked: 0,
  }
  const read = relative => {
    try {
      return readFileSync(join(absRoot, relative), 'utf8').replaceAll('\r\n', '\n')
    } catch (error) {
      failures.push('Cannot read ' + relative + ': ' + error.message)
      return null
    }
  }

  const roadmap = read(ROADMAP)
  const spec = read(NATIVE_SPEC)
  const roadmapTables = roadmap === null ? [] : parseTables(roadmap)
  const specTables = spec === null ? [] : parseTables(spec)
  if (roadmap !== null) counts.scheduledPackages = checkSchedule(roadmapTables, failures)

  // Unique work-package IDs in the roadmap delivery order. Slice suffixes are IDs.
  const deliveryTable = findTable(roadmapTables, 'Native engine delivery order',
    ['Priority', 'Work package and status', 'Dependency', 'Definition of done'])
  if (roadmap !== null) {
    if (!deliveryTable) {
      failures.push('Missing roadmap table: Native engine delivery order')
    } else {
      const seen = new Set()
      for (const row of deliveryTable.rows) {
        const id = workPackageId(cell(deliveryTable, row, 'Work package and status'))
        if (!id) {
          failures.push('Roadmap Native engine delivery order row has no work-package ID: ' +
            cell(deliveryTable, row, 'Work package and status'))
          continue
        }
        if (seen.has(id)) {
          failures.push('Duplicate work-package ID in roadmap Native engine delivery order: ' + id)
        }
        seen.add(id)
      }
      counts.workPackages = seen.size
    }
  }

  // Declared acceptance IDs and roadmap references to them.
  const acceptanceTable = findTable(specTables, 'Acceptance matrix', ['ID', 'Stimulus', 'Pass condition'])
  const declaredIds = new Set()
  if (spec !== null) {
    if (!acceptanceTable) {
      failures.push('Missing native specification table: Acceptance matrix')
    } else {
      for (const row of acceptanceTable.rows) {
        const id = cell(acceptanceTable, row, 'ID').trim().replace(/^[`*_]+|[`*_]+$/g, '')
        if (!/^E\d{2}$/.test(id)) continue
        if (declaredIds.has(id)) failures.push('Duplicate native acceptance ID: ' + id)
        declaredIds.add(id)
      }
      if (!declaredIds.size) failures.push('Native acceptance matrix declares no E01-E18 IDs')
      counts.acceptanceIds = declaredIds.size
    }
  }
  if (roadmap !== null) {
    const references = acceptanceReferences(roadmap)
    for (const id of [...references].sort()) {
      if (!declaredIds.has(id)) {
        failures.push('Unknown acceptance ID in roadmap: ' + id + ' (not declared in the native acceptance matrix)')
      }
    }
  }

  // Roadmap deliverable cells with explicit file artifacts must match the spec for that package.
  const roadmapArtifacts = new Map()
  const batchTable = findTable(roadmapTables, 'Next development batch', QUEUE_HEADERS)
  if (batchTable) {
    for (const row of batchTable.rows) {
      const id = workPackageId(cell(batchTable, row, 'Work'))
      if (!id) continue
      const artifacts = roadmapArtifacts.get(id) ?? new Set()
      for (const [, token] of cell(batchTable, row, 'Deliverable').matchAll(/`([^`]+)`/g)) {
        if (looksLikeFileArtifact(token)) artifacts.add(normalizeArtifactPath(token))
      }
      roadmapArtifacts.set(id, artifacts)
    }
  }
  const specArtifacts = new Map()
  const workPackageTable = findTable(specTables, 'Work packages and interfaces',
    ['Order', 'Deliverable', 'Interface and responsibility', 'Exit'])
  if (spec !== null) {
    if (!workPackageTable) {
      failures.push('Missing native specification table: Work packages and interfaces')
    } else {
      for (const row of workPackageTable.rows) {
        const id = workPackageId(cell(workPackageTable, row, 'Order'))
        if (!id) continue
        const artifacts = specArtifacts.get(id) ?? new Set()
        for (const raw of cell(workPackageTable, row, 'Deliverable').split(',')) {
          const token = raw.trim().replace(/^`+|`+$/g, '')
          if (looksLikeFileArtifact(token)) artifacts.add(normalizeArtifactPath(token))
        }
        specArtifacts.set(id, artifacts)
      }
    }
  }
  for (const [id, roadmapSet] of roadmapArtifacts) {
    if (!roadmapSet.size) continue
    const specSet = specArtifacts.get(id)
    if (!specSet) {
      failures.push('Work-package deliverable mismatch for ' + id +
        ': roadmap artifacts have no native-spec work-package row')
      continue
    }
    counts.artifactsCompared++
    for (const artifact of [...roadmapSet].sort()) {
      if (!specSet.has(artifact)) {
        failures.push('Work-package deliverable mismatch for ' + id + ': ' + artifact +
          ' is listed in the roadmap but missing from the native-spec deliverables')
      }
    }
    for (const artifact of [...specSet].sort()) {
      if (!roadmapSet.has(artifact)) {
        failures.push('Work-package deliverable mismatch for ' + id + ': ' + artifact +
          ' is listed in the native-spec deliverables but missing from the roadmap')
      }
    }
  }

  // Only shell fenced node commands are treated as runnable verification commands.
  for (const guide of COMMAND_GUIDES) {
    const markdown = read(guide)
    if (markdown === null) continue
    const variables = new Map()
    for (const command of shellCommands(markdown)) {
      const assignment = parseAssignment(command.text)
      if (assignment) {
        variables.set(assignment.name, assignment.value)
        continue
      }
      const operands = nodeOperands(command.text, variables)
      if (!operands) continue
      for (const operand of operands) {
        counts.commandsChecked++
        if (!existingScript(absRoot, operand)) {
          failures.push(guide + ':' + command.line +
            ' verification command references missing script: ' + operand)
        }
      }
    }
  }

  return { ok: failures.length === 0, failures, counts }
}

function isMain() {
  const entry = process.argv[1]
  return Boolean(entry) && resolve(entry) === fileURLToPath(import.meta.url)
}

if (isMain()) {
  const root = resolve(import.meta.dirname, '../../../..')
  const report = checkPlan({ root })
  console.log(report.counts)
  if (!report.ok) {
    console.error(report.failures.join('\n'))
    process.exitCode = 1
  } else {
    console.log('Passed plan checks')
  }
}
