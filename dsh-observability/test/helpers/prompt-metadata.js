// Replay contract only. A future adapter must obtain both grants and all
// evidence from trusted owner-scoped services before invoking this projection.
import { identifier } from '../../capture.js'
import { modelAttemptKey } from '../../model-attempt.js'

const id = value => identifier(value) !== undefined
const position = value => Number.isSafeInteger(value) && value >= 0
const scopeFields = ['owner', 'profile', 'sid', 'version']
const sameScope = (a, b) => b != null && scopeFields.every(field => a[field] === b[field])
const validScope = scope => scopeFields.slice(0, 3).every(field => id(scope?.[field])) && position(scope?.version)
const allowed = (grant, scope) => grant?.kind === 'owner' && grant.allowed === true && sameScope(scope, grant.scope)
const status = new Set(['completed', 'error', 'aborted', 'unsettled'])
const reasons = new Set(['template', 'profile', 'override', 'binding', 'unregistered', 'budget'])
const versionFields = ['task', 'registry', 'template', 'profile', 'override', 'contract']
const metadataFields = [...versionFields, 'reason', 'selected']
const maxRows = 256

const tuple = (value, fields) => JSON.stringify(fields.map(field => value[field]))
const strict = (value, fields) => value != null && Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === fields.length && fields.every(field => {
    const d = Object.getOwnPropertyDescriptor(value, field)
    return d?.enumerable === true && Object.hasOwn(d, 'value')
  })
const pair = value => id(value?.provider) && identifier(value?.model, true) !== undefined
  ? { provider: value.provider, model: value.model } : null
const pairKey = value => tuple(value, ['provider', 'model'])
const validVersions = value => id(value.task) && id(value.registry) && id(value.contract) &&
  ['template', 'profile', 'override'].every(field => value[field] === null || id(value[field])) &&
  (value.profile === null || value.template !== null) &&
  (value.override === null || value.profile !== null)

function catalogIndex(catalog) {
  if (!Array.isArray(catalog?.versions) || !Array.isArray(catalog?.endpoints) ||
      catalog.versions.length > maxRows || catalog.endpoints.length > maxRows) return null
  if (Array.from(catalog.versions).some(v => !strict(v, versionFields) || !validVersions(v)) ||
      Array.from(catalog.endpoints).some(v => !strict(v, ['provider', 'model']) || !pair(v))) return null
  return {
    versions: new Set(catalog.versions.map(row => tuple(row, versionFields))),
    endpoints: new Set(catalog.endpoints.map(pairKey)),
  }
}

function endpoint(value, index) {
  const clean = pair(value)
  return clean && index.endpoints.has(pairKey(clean)) ? clean : null
}

function normalizeMetadata(row, index) {
  if (!strict(row, metadataFields) || !validVersions(row) || !reasons.has(row.reason) ||
      !index.versions.has(tuple(row, versionFields))) return null
  const expected = row.override !== null ? 'override' : row.profile !== null ? 'profile' :
    row.template !== null ? 'template' : null
  if (expected ? expected !== row.reason : ['template', 'profile', 'override'].includes(row.reason)) return null
  const selected = row.selected === null ? null :
    strict(row.selected, ['provider', 'model']) ? endpoint(row.selected, index) : null
  if ((row.selected !== null || expected !== null) && !selected) return null
  return { ...Object.fromEntries(versionFields.map(field => [field, row[field]])), reason: row.reason, selected }
}

function normalizeAttempt(row, index) {
  const patch = row.patch
  const cost = patch?.cost
  const charge = cost?.source === 'provider' && typeof cost.currency === 'string' &&
    /^[A-Z]{3}$/.test(cost.currency) && Number.isFinite(cost.amount) && cost.amount >= 0
    ? { currency: cost.currency, amount: cost.amount } : null
  return {
    requested: endpoint(patch?.requested, index), actual: endpoint(patch?.reported, index),
    outcome: status.has(patch?.status) ? patch.status : 'unknown', charge,
  }
}

function add(groups, key, value) {
  const next = JSON.stringify(value)
  const previous = groups.get(key)
  if (!previous) groups.set(key, { value, seen: new Set([next]), duplicate: 0 })
  else if (previous.seen.has(next) && value !== null) previous.duplicate++
  else previous.seen.add(next)
}

export function projectPromptMetadata({ scope, admitted, current, catalog, attempts, metadata } = {}) {
  if (!validScope(scope) || !allowed(admitted, scope) || !allowed(current, scope)) return { decision: 'deny' }
  if (!Array.isArray(attempts) || !Array.isArray(metadata) ||
      attempts.length > maxRows || metadata.length > maxRows) return { decision: 'unavailable' }
  const index = catalogIndex(catalog)
  if (!index) return { decision: 'unavailable' }
  const key = seq => modelAttemptKey('capture', scope.sid, scope.version, seq)
  const owned = row => row?.owned === true && sameScope(scope, row.scope) && position(row.seq)
  const observations = new Map()
  const bindings = new Map()
  for (const row of attempts) {
    if (owned(row) && row.kind === 'model') add(observations, key(row.seq), { seq: row.seq, ...normalizeAttempt(row, index) })
  }
  let unlinked = 0
  let invalidMetadata = 0
  for (const row of metadata) {
    if (!owned(row)) continue
    const identity = key(row.seq)
    if (!observations.has(identity)) { unlinked++; continue }
    const value = normalizeMetadata(row.value, index)
    if (!value) invalidMetadata++
    add(bindings, identity, value)
  }
  const coverage = { eligible: observations.size, captured: 0, missing: 0, conflict: 0,
    attemptDuplicates: 0, metadataDuplicates: 0, unlinked, invalidMetadata, priced: 0, unpriced: 0, costConflict: 0 }
  const rows = []
  for (const [identity, attempt] of observations) {
    const binding = bindings.get(identity)
    coverage.attemptDuplicates += attempt.duplicate
    coverage.metadataDuplicates += binding?.duplicate ?? 0
    const attemptConflict = attempt.seen.size > 1
    const conflict = attemptConflict || (binding?.seen.size ?? 0) > 1
    const version = conflict ? null : binding?.value ?? null
    const state = conflict ? 'conflict' : version ? 'captured' : 'missing'
    coverage[state]++
    const { seq, charge, requested, actual, outcome } = attempt.value
    const cost = attemptConflict ? 'costConflict' : charge ? 'priced' : 'unpriced'
    coverage[cost]++
    rows.push({ seq, state, version, requested: attemptConflict ? null : requested,
      actual: attemptConflict ? null : actual, outcome: attemptConflict ? 'unknown' : outcome, cost })
  }
  return { decision: 'ok', coverage, rows: rows.sort((a, b) => a.seq - b.seq) }
}
