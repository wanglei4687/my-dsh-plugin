// Offline replay only. Trusted owner-scoped adapters remain a separate runtime gate.
import { identifier } from '../../capture.js'
import { projectPromptMetadata } from './prompt-metadata.js'

const scopeFields = ['owner', 'profile', 'sid', 'version']
const sameScope = (a, b) => b != null && scopeFields.every(field => a[field] === b[field])
const position = value => Number.isSafeInteger(value) && value >= 0
const measurement = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
const id = value => identifier(value) !== undefined
const taskTypes = new Set(['planning', 'implementation', 'review', 'debugging', 'verification', 'documentation', 'research', 'resume'])
const outcomes = new Set(['completed', 'failed', 'aborted', 'unknown'])
const acceptance = new Set(['passed', 'failed', 'unverified'])
const efforts = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const valueFields = ['taskType', 'component', 'contextProfile', 'effort', 'outcome', 'acceptance', 'firstPassSuccess',
  'retries', 'toolCalls', 'toolFailures', 'repeatedReads', 'handoffBytes', 'latencyMs']
const usageFields = ['input', 'output', 'reasoning', 'cacheRead']
const maxTasks = 256
const maxLinks = 1024

const strict = (value, fields) => value != null && Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === fields.length && fields.every(field => {
    const descriptor = Object.getOwnPropertyDescriptor(value, field)
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value')
  })
const owned = (row, scope) => row?.owned === true && sameScope(scope, row.scope)
const unknownUsage = () => Object.fromEntries(usageFields.map(field => [field, null]))

function validTaskValue(value) {
  return strict(value, valueFields) && taskTypes.has(value.taskType) &&
    (value.component === null || id(value.component)) && id(value.contextProfile) &&
    (value.effort === null || efforts.has(value.effort)) && outcomes.has(value.outcome) &&
    acceptance.has(value.acceptance) && (value.firstPassSuccess === null || typeof value.firstPassSuccess === 'boolean') &&
    measurement(value.retries) && measurement(value.toolFailures) &&
    ['toolCalls', 'repeatedReads', 'handoffBytes', 'latencyMs'].every(field => value[field] === null || measurement(value[field]))
}

function normalizeUsage(usage) {
  if (usage == null) return unknownUsage()
  if (!strict(usage, usageFields) || !usageFields.every(field => usage[field] === null || measurement(usage[field]))) return null
  return Object.fromEntries(usageFields.map(field => [field, usage[field]]))
}

function add(group, key, value) {
  const serialized = JSON.stringify(value)
  const current = group.get(key)
  if (!current) group.set(key, { value, seen: new Set([serialized]), duplicate: 0 })
  else if (current.seen.has(serialized)) current.duplicate++
  else current.seen.add(serialized)
}

function emptyCoverage() {
  return {
    tasks: 0, capturedTasks: 0, conflictTasks: 0, missingAttemptTasks: 0,
    invalidTasks: 0, taskDuplicates: 0, linkedAttempts: 0, unlinkedAttempts: 0,
    orphanLinks: 0, conflictLinks: 0, linkDuplicates: 0, usageConflicts: 0, invalidUsage: 0,
  }
}

function aggregateUsage(rows) {
  const result = Object.fromEntries(usageFields.map(field => [field, { knownTokens: 0, knownAttempts: 0, unknownAttempts: 0 }]))
  for (const usage of rows) {
    for (const field of usageFields) {
      const value = usage[field]
      if (value === null) result[field].unknownAttempts++
      else {
        result[field].knownTokens += value
        result[field].knownAttempts++
      }
    }
  }
  return result
}

function taskAttempt(row) {
  const version = row.version
  return {
    seq: row.seq, outcome: row.outcome,
    task: version?.task ?? null, registry: version?.registry ?? null,
    template: version?.template ?? null, profile: version?.profile ?? null,
    override: version?.override ?? null, contract: version?.contract ?? null,
    requested: row.requested, selected: version?.selected ?? null, actual: row.actual, cost: row.cost,
  }
}

export function projectTaskEfficiency({ scope, admitted, current, catalog, attempts, metadata, tasks = [], links = [] } = {}) {
  const base = projectPromptMetadata({ scope, admitted, current, catalog, attempts, metadata })
  if (base.decision !== 'ok') return base
  if (!Array.isArray(tasks) || tasks.length > maxTasks || !Array.isArray(links) || links.length > maxLinks) {
    return { decision: 'unavailable' }
  }
  const coverage = emptyCoverage()
  const taskGroups = new Map()
  for (const row of tasks) {
    if (!owned(row, scope)) continue
    if (!strict(row, ['owned', 'scope', 'workId', 'value']) || !id(row.workId) || !validTaskValue(row.value)) {
      coverage.invalidTasks++
      continue
    }
    add(taskGroups, row.workId, row.value)
  }
  coverage.tasks = taskGroups.size
  coverage.taskDuplicates = [...taskGroups.values()].reduce((sum, group) => sum + group.duplicate, 0)

  const baseRows = new Map(base.rows.map(row => [row.seq, row]))
  const linkGroups = new Map()
  for (const row of links) {
    if (!owned(row, scope)) continue
    if (!strict(row, ['owned', 'scope', 'seq', 'workId']) || !position(row.seq) || !id(row.workId) ||
        !baseRows.has(row.seq) || !taskGroups.has(row.workId)) {
      coverage.orphanLinks++
      continue
    }
    add(linkGroups, row.seq, row.workId)
  }
  const linksByTask = new Map()
  for (const [seq, group] of linkGroups) {
    coverage.linkDuplicates += group.duplicate
    if (group.seen.size !== 1) {
      coverage.conflictLinks++
      continue
    }
    const workId = group.value
    if (!linksByTask.has(workId)) linksByTask.set(workId, [])
    linksByTask.get(workId).push(baseRows.get(seq))
    coverage.linkedAttempts++
  }
  coverage.unlinkedAttempts = base.rows.length - coverage.linkedAttempts

  const usageGroups = new Map()
  for (const row of attempts) {
    if (!owned(row, scope) || row.kind !== 'model' || !position(row.seq) || !baseRows.has(row.seq)) continue
    const usage = normalizeUsage(row.patch?.usage)
    if (usage === null) {
      coverage.invalidUsage++
      continue
    }
    add(usageGroups, row.seq, usage)
  }

  const rows = []
  for (const [workId, group] of taskGroups) {
    if (group.seen.size !== 1) {
      coverage.conflictTasks++
      rows.push({ workId, state: 'conflict' })
      continue
    }
    coverage.capturedTasks++
    const linked = (linksByTask.get(workId) ?? []).sort((a, b) => a.seq - b.seq)
    if (!linked.length) coverage.missingAttemptTasks++
    const usage = []
    const costCoverage = { priced: 0, unpriced: 0, conflict: 0 }
    for (const row of linked) {
      if (row.cost === 'priced') costCoverage.priced++
      else if (row.cost === 'unpriced') costCoverage.unpriced++
      else costCoverage.conflict++
      const group = usageGroups.get(row.seq)
      if (row.state === 'conflict' || group?.seen.size > 1) {
        coverage.usageConflicts++
        usage.push(unknownUsage())
      } else usage.push(group?.value ?? unknownUsage())
    }
    rows.push({
      workId, state: 'captured', ...group.value,
      attempts: linked.map(taskAttempt), usage: aggregateUsage(usage), costCoverage,
    })
  }
  rows.sort((a, b) => a.workId.localeCompare(b.workId))
  return { decision: 'ok', coverage, attemptCoverage: base.coverage, tasks: rows }
}
