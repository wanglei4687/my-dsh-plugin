import { isDeepStrictEqual } from 'node:util'

export const VERIFICATION_STATUSES = Object.freeze([
  'PASS', 'FAIL', 'PARTIAL', 'UNKNOWN', 'SKIPPED', 'NOT_APPLICABLE',
])

const STATUS_SET = new Set(VERIFICATION_STATUSES)
const SUPPORTED_TYPES = new Set([
  'required_output',
  'file_exists',
  'schema',
  'data_consistency',
  'calculation',
  'source_coverage',
  'test',
  'custom',
])
const MAX_CRITERIA = 128

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(value, key) {
  return value !== null && value !== undefined && Object.hasOwn(value, key)
}

function getPath(value, path) {
  let current = value
  for (const part of path.split('.')) {
    if (!part || current === null || current === undefined || typeof current !== 'object' ||
        !Object.hasOwn(current, part)) return undefined
    current = current[part]
  }
  return current
}

function lookup(container, key) {
  if (typeof key !== 'string' || !key) return { found: false, value: undefined }
  if (container instanceof Map) return { found: container.has(key), value: container.get(key) }
  if (container !== null && container !== undefined && typeof container === 'object' && Object.hasOwn(container, key)) {
    return { found: true, value: container[key] }
  }
  return { found: false, value: undefined }
}

function safeRef(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    !/[\u0000-\u001f\u007f]/.test(value) ? value : undefined
}

function failure(category, code) {
  return { category, ...(code ? { code } : {}), retryable: false }
}

function classifyException(error) {
  if (error?.name === 'AssertionError') {
    return { status: 'FAIL', failure: failure('check-failed', 'ASSERTION_FAILED') }
  }
  if (error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT' || error?.code === 'TIMEOUT') {
    return { status: 'UNKNOWN', failure: failure('timeout', 'CHECK_TIMEOUT') }
  }
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') {
    return { status: 'UNKNOWN', failure: failure('cancelled', 'CHECK_ABORTED') }
  }
  if (error?.code === 'ENOENT') {
    return { status: 'UNKNOWN', failure: failure('io-error', 'FILE_ACCESS_ERROR') }
  }
  if (typeof error?.status === 'string' && STATUS_SET.has(error.status)) {
    return { status: error.status, failure: error.status === 'FAIL' ? failure('check-failed') : undefined }
  }
  return { status: 'UNKNOWN', failure: failure('execution-error', 'CHECK_EXECUTION_FAILED') }
}

function normalizeOutcome(outcome, criterion, fallbackCode) {
  const evidenceRef = safeRef(isObject(outcome) ? outcome.evidenceRef : undefined) ??
    safeRef(criterion.evidenceRef)
  if (typeof outcome === 'boolean') {
    return {
      status: outcome ? 'PASS' : 'FAIL',
      ...(evidenceRef ? { evidenceRef } : {}),
      ...(outcome ? {} : { failure: failure('check-failed', fallbackCode) }),
    }
  }
  if (typeof outcome === 'string' && STATUS_SET.has(outcome)) {
    return {
      status: outcome,
      ...(evidenceRef ? { evidenceRef } : {}),
      ...(outcome === 'FAIL' ? { failure: failure('check-failed', fallbackCode) } : {}),
    }
  }
  if (isObject(outcome)) {
    if (typeof outcome.status === 'string' && STATUS_SET.has(outcome.status.toUpperCase())) {
      const status = outcome.status.toUpperCase()
      return {
        status,
        ...(evidenceRef ? { evidenceRef } : {}),
        ...(status === 'FAIL' ? { failure: failure('check-failed', fallbackCode) } : {}),
      }
    }
    for (const key of ['passed', 'ok', 'valid', 'exists', 'consistent', 'matched', 'complete']) {
      if (typeof outcome[key] === 'boolean') {
        return normalizeOutcome(outcome[key], { ...criterion, evidenceRef }, fallbackCode)
      }
    }
    if (typeof outcome.exitCode === 'number' && Number.isFinite(outcome.exitCode)) {
      return normalizeOutcome(outcome.exitCode === 0, { ...criterion, evidenceRef }, fallbackCode)
    }
  }
  return { status: 'UNKNOWN', failure: failure('invalid-result', 'UNVERIFIED_RESULT') }
}

function resolveFromReference(outputs, reference, fallbackPath) {
  if (isObject(reference) && typeof reference.from === 'string') {
    const container = lookup(outputs, reference.from)
    if (!container.found) return { found: false, value: undefined }
    const path = typeof reference.path === 'string' ? reference.path : fallbackPath
    return { found: true, value: path ? getPath(container.value, path) : container.value }
  }
  return null
}

function resolveOutput(criterion, context, keys = ['output', 'outputKey', 'key']) {
  const outputs = context.outputs
  if (outputs === undefined || outputs === null) return { available: false, found: false, value: undefined }
  const source = typeof criterion.from === 'string' ? criterion.from :
    typeof criterion.sourceNodeId === 'string' ? criterion.sourceNodeId : criterion.nodeId
  for (const key of keys) {
    if (hasOwn(criterion, key) && typeof criterion[key] === 'string') {
      const direct = lookup(outputs, criterion[key])
      if (direct.found) return { available: true, found: true, value: direct.value }
      if (source !== undefined) {
        const container = lookup(outputs, source)
        if (container.found) {
          const nested = getPath(container.value, criterion[key])
          if (nested !== undefined) return { available: true, found: true, value: nested }
        }
      }
    }
  }
  if (isObject(criterion.reference)) {
    const ref = resolveFromReference(outputs, criterion.reference)
    if (ref?.found && ref.value !== undefined) return { available: true, ...ref }
  }
  if (typeof criterion.path === 'string' && criterion.path) {
    if (source !== undefined) {
      const container = lookup(outputs, source)
      if (container.found) {
        const value = getPath(container.value, criterion.path)
        if (value !== undefined) return { available: true, found: true, value }
      }
    }
    const value = getPath(outputs, criterion.path)
    if (value !== undefined) return { available: true, found: true, value }
  }
  if (typeof source === 'string') {
    const container = lookup(outputs, source)
    if (container.found) return { available: true, found: true, value: container.value }
  }
  return { available: true, found: false, value: undefined }
}

function missingOutcome(criterion, code, messageCategory = 'missing-output') {
  return { status: 'FAIL', failure: failure(messageCategory, code), ...(safeRef(criterion.evidenceRef) ? { evidenceRef: criterion.evidenceRef } : {}) }
}

function unavailableOutcome(criterion, code) {
  return { status: 'UNKNOWN', failure: failure('missing-capability', code) }
}

function checkRequiredOutput(criterion, context) {
  const resolved = resolveOutput(criterion, context, ['output', 'outputKey', 'key', 'name'])
  if (!resolved.available) return unavailableOutcome(criterion, 'OUTPUTS_UNAVAILABLE')
  const value = resolved.value
  const allowEmpty = criterion.allowEmpty === true
  const emptyString = typeof value === 'string' && !allowEmpty && value.trim().length === 0
  if (!resolved.found || value === undefined || value === null || emptyString) {
    return missingOutcome(criterion, 'OUTPUT_MISSING')
  }
  if (Number.isSafeInteger(criterion.minLength) && typeof value?.length === 'number' &&
      value.length < criterion.minLength) {
    return missingOutcome(criterion, 'OUTPUT_TOO_SHORT', 'check-failed')
  }
  if (hasOwn(criterion, 'expected') && !isDeepStrictEqual(value, criterion.expected)) {
    return missingOutcome(criterion, 'OUTPUT_MISMATCH', 'check-failed')
  }
  return normalizeOutcome(true, criterion, 'OUTPUT_MISSING')
}

async function checkFileExists(criterion, context) {
  if (typeof context.fileExists !== 'function') return unavailableOutcome(criterion, 'FILE_CHECK_UNAVAILABLE')
  const path = criterion.path ?? criterion.file ?? criterion.filePath
  if (typeof path !== 'string' || !path) return { status: 'UNKNOWN', failure: failure('invalid-criterion', 'FILE_PATH_MISSING') }
  return normalizeOutcome(await context.fileExists(path, criterion), criterion, 'FILE_NOT_FOUND')
}

async function checkSchema(criterion, context) {
  if (typeof context.validateSchema !== 'function') return unavailableOutcome(criterion, 'SCHEMA_VALIDATOR_UNAVAILABLE')
  const schema = criterion.schema ?? criterion.jsonSchema ??
    (typeof criterion.schemaId === 'string' ? context.schemas?.[criterion.schemaId] : undefined)
  if (schema === undefined || schema === null) {
    return { status: 'UNKNOWN', failure: failure('invalid-criterion', 'SCHEMA_MISSING') }
  }
  let value
  if (hasOwn(criterion, 'value')) value = criterion.value
  else if (hasOwn(criterion, 'data')) value = criterion.data
  else {
    const resolved = resolveOutput(criterion, context, ['input', 'output', 'outputKey', 'key', 'source'])
    if (!resolved.available) return unavailableOutcome(criterion, 'OUTPUTS_UNAVAILABLE')
    value = resolved.value
  }
  if (value === undefined) return missingOutcome(criterion, 'SCHEMA_INPUT_MISSING', 'check-failed')
  let first
  try { first = await context.validateSchema(value, schema, criterion) } catch { first = undefined }
  const primary = first === undefined ? null : normalizeOutcome(first, criterion, 'SCHEMA_INVALID')
  if (primary?.status === 'PASS') return primary
  try {
    const alternate = normalizeOutcome(await context.validateSchema(schema, value, criterion), criterion, 'SCHEMA_INVALID')
    if (alternate.status === 'PASS' || !primary) return alternate
  } catch { /* keep primary classified result */ }
  return primary ?? { status: 'UNKNOWN', failure: failure('execution-error', 'CHECK_EXECUTION_FAILED') }
}

function resolveOperand(operand, outputs) {
  if (isObject(operand) && typeof operand.from === 'string') {
    return resolveFromReference(outputs, operand) ?? { found: false, value: undefined }
  }
  if (typeof operand === 'string') {
    const found = lookup(outputs, operand)
    if (found.found) return found
  }
  return { found: true, value: operand }
}

function pickFields(value, fields) {
  if (!Array.isArray(fields) || !isObject(value)) return value
  return Object.fromEntries(fields.filter(field => typeof field === 'string').map(field => [field, value?.[field]]))
}

async function checkDataConsistency(criterion, context) {
  const custom = context.checkDataConsistency ?? context.checkConsistency
  if (typeof custom === 'function') {
    return normalizeOutcome(await custom(criterion, context), criterion, 'DATA_INCONSISTENT')
  }
  if (hasOwn(criterion, 'expected') || (hasOwn(criterion, 'left') && hasOwn(criterion, 'right'))) {
    const outputs = context.outputs ?? {}
    const actual = hasOwn(criterion, 'actual') ? criterion.actual :
      hasOwn(criterion, 'left') ? criterion.left :
        criterion.output ?? criterion.outputKey ?? criterion.nodeId
    const expected = hasOwn(criterion, 'expected') ? criterion.expected : criterion.right
    const left = resolveOperand(actual, outputs)
    const right = isObject(expected) && typeof expected.from === 'string'
      ? resolveOperand(expected, outputs)
      : { found: true, value: expected }
    if (!left.found || !right.found || left.value === undefined || right.value === undefined) {
      return context.outputs === undefined && (typeof actual === 'string' || typeof expected === 'string')
        ? unavailableOutcome(criterion, 'OUTPUTS_UNAVAILABLE')
        : missingOutcome(criterion, 'CONSISTENCY_INPUT_MISSING', 'check-failed')
    }
    const consistent = isDeepStrictEqual(pickFields(left.value, criterion.fields), pickFields(right.value, criterion.fields))
    return normalizeOutcome(consistent, criterion, 'DATA_INCONSISTENT')
  }
  return unavailableOutcome(criterion, 'CONSISTENCY_CHECK_UNAVAILABLE')
}

async function checkCalculation(criterion, context) {
  if (typeof context.calculate !== 'function') return unavailableOutcome(criterion, 'CALCULATION_UNAVAILABLE')
  const expression = criterion.expression ?? criterion.formula ?? criterion.input ?? criterion
  let outcome
  try { outcome = await context.calculate(expression, criterion, context) } catch { outcome = undefined }
  if (outcome === undefined || outcome === null) {
    outcome = await context.calculate(criterion, context)
  }
  const computed = isObject(outcome) && hasOwn(outcome, 'value') && !hasOwn(outcome, 'status') &&
    !hasOwn(outcome, 'passed') && !hasOwn(outcome, 'ok') ? outcome.value : outcome
  if (typeof computed === 'number' && Number.isFinite(computed)) {
    if (typeof criterion.expected === 'number') {
      const tolerance = typeof criterion.tolerance === 'number' && criterion.tolerance >= 0 ? criterion.tolerance : 0
      return normalizeOutcome(Math.abs(computed - criterion.expected) <= tolerance, criterion, 'CALCULATION_MISMATCH')
    }
    return normalizeOutcome(true, criterion, 'CALCULATION_MISMATCH')
  }
  return normalizeOutcome(outcome, criterion, 'CALCULATION_MISMATCH')
}

function evidenceSourceIds(evidence) {
  const ids = new Set()
  const add = item => {
    if (typeof item === 'string' && item) ids.add(item)
    else if (isObject(item)) {
      for (const key of ['sourceId', 'id', 'source', 'key', 'ref']) {
        if (typeof item[key] === 'string' && item[key]) { ids.add(item[key]); break }
      }
    }
  }
  if (Array.isArray(evidence)) evidence.forEach(add)
  else if (evidence instanceof Set) evidence.forEach(add)
  else if (isObject(evidence)) {
    const list = evidence.coveredSources ?? evidence.sources ?? evidence.items
    if (Array.isArray(list)) list.forEach(add)
    else Object.keys(evidence).forEach(key => {
      if (!['coverage', 'complete', 'totalSources', 'evidenceRef'].includes(key)) ids.add(key)
    })
  }
  return ids
}

async function checkSourceCoverage(criterion, context) {
  if (typeof context.checkSourceCoverage === 'function') {
    return normalizeOutcome(await context.checkSourceCoverage(criterion, context), criterion, 'SOURCE_COVERAGE_INCOMPLETE')
  }
  const evidence = context.evidence
  if (evidence === undefined || evidence === null) return unavailableOutcome(criterion, 'EVIDENCE_UNAVAILABLE')
  const covered = evidenceSourceIds(evidence)
  const requiredSources = criterion.sources ?? criterion.requiredSources ?? criterion.sourceIds
  if (Array.isArray(requiredSources)) {
    const complete = requiredSources.every(id => typeof id === 'string' && covered.has(id))
    return normalizeOutcome(complete, criterion, 'SOURCE_COVERAGE_INCOMPLETE')
  }
  if (Number.isSafeInteger(criterion.minSources) && criterion.minSources >= 0) {
    return normalizeOutcome(covered.size >= criterion.minSources, criterion, 'SOURCE_COVERAGE_INCOMPLETE')
  }
  const threshold = criterion.minCoverage ?? criterion.threshold
  if (typeof threshold === 'number' && Number.isFinite(threshold)) {
    let ratio = null
    if (isObject(evidence) && typeof evidence.coverage === 'number' && Number.isFinite(evidence.coverage)) ratio = evidence.coverage
    else if (Number.isSafeInteger(criterion.totalSources) && criterion.totalSources > 0) ratio = covered.size / criterion.totalSources
    else if (isObject(evidence) && Number.isSafeInteger(evidence.totalSources) && evidence.totalSources > 0) ratio = covered.size / evidence.totalSources
    if (ratio !== null) return normalizeOutcome(ratio >= threshold, criterion, 'SOURCE_COVERAGE_INCOMPLETE')
  }
  if (isObject(evidence) && typeof evidence.complete === 'boolean') {
    return normalizeOutcome(evidence.complete, criterion, 'SOURCE_COVERAGE_INCOMPLETE')
  }
  return { status: 'UNKNOWN', failure: failure('invalid-criterion', 'COVERAGE_RULE_MISSING') }
}

async function checkTest(criterion, context) {
  if (typeof context.runTest !== 'function') return unavailableOutcome(criterion, 'TEST_RUNNER_UNAVAILABLE')
  const target = criterion.test ?? criterion.command ?? criterion.target ?? criterion
  let outcome
  try { outcome = await context.runTest(target, criterion, context) } catch { outcome = undefined }
  if (outcome === undefined || outcome === null) {
    outcome = await context.runTest(criterion, context)
  }
  return normalizeOutcome(outcome, criterion, 'TEST_FAILED')
}

async function checkCustom(criterion, context) {
  const checks = context.customChecks
  if (typeof criterion.check === 'function') {
    return normalizeOutcome(await criterion.check(criterion, context), criterion, 'CUSTOM_CHECK_FAILED')
  }
  if (typeof checks === 'function') {
    return normalizeOutcome(await checks(criterion, context), criterion, 'CUSTOM_CHECK_FAILED')
  }
  if (checks instanceof Map || isObject(checks)) {
    const name = criterion.check ?? criterion.checkName ?? criterion.handler ?? criterion.key ?? criterion.id
    const fn = checks instanceof Map ? checks.get(name) : (typeof name === 'string' && hasOwn(checks, name) ? checks[name] : undefined)
    if (typeof fn === 'function') return normalizeOutcome(await fn(criterion, context), criterion, 'CUSTOM_CHECK_FAILED')
  }
  return unavailableOutcome(criterion, 'CUSTOM_CHECK_UNAVAILABLE')
}

const HANDLERS = {
  required_output: checkRequiredOutput,
  file_exists: checkFileExists,
  schema: checkSchema,
  data_consistency: checkDataConsistency,
  calculation: checkCalculation,
  source_coverage: checkSourceCoverage,
  test: checkTest,
  custom: checkCustom,
}

export async function verifyAcceptance(criteria, context = {}) {
  if (!Array.isArray(criteria) || criteria.length > MAX_CRITERIA) {
    throw new RangeError('criteria must be a bounded array')
  }
  const seen = new Set()
  for (const criterion of criteria) {
    if (!isObject(criterion) || typeof criterion.id !== 'string' || !criterion.id || criterion.id.length > 128 ||
        seen.has(criterion.id)) throw new TypeError('invalid or duplicate criterion')
    seen.add(criterion.id)
  }
  const ctx = isObject(context) ? context : {}
  const results = []
  for (const criterion of criteria) {
    const required = Boolean(criterion.required ?? criterion.critical ?? true)
    const nodeId = typeof criterion.nodeId === 'string' && criterion.nodeId ? criterion.nodeId : null
    const evidenceRef = safeRef(criterion.evidenceRef)
    let outcome
    if (criterion.applicable === false || criterion.notApplicable === true) outcome = { status: 'NOT_APPLICABLE' }
    else if (criterion.enabled === false || criterion.skip === true || criterion.skipped === true) outcome = { status: 'SKIPPED' }
    else if (typeof criterion.type !== 'string' || !SUPPORTED_TYPES.has(criterion.type)) {
      outcome = { status: 'UNKNOWN', failure: failure('unsupported-type', 'UNSUPPORTED_TYPE') }
    } else {
      try {
        outcome = await HANDLERS[criterion.type](criterion, ctx)
      } catch (error) {
        outcome = classifyException(error)
      }
    }
    const status = STATUS_SET.has(outcome?.status) ? outcome.status : 'UNKNOWN'
    const resolvedEvidenceRef = safeRef(outcome?.evidenceRef) ?? evidenceRef
    const result = { criterionId: criterion.id, nodeId, status, required }
    if (resolvedEvidenceRef) result.evidenceRef = resolvedEvidenceRef
    if (status === 'FAIL' || status === 'UNKNOWN') {
      result.failure = outcome?.failure ?? failure('check-failed', 'UNSPECIFIED_FAILURE')
    }
    results.push(result)
  }
  return results
}

export function summarizeVerification(results = []) {
  const list = Array.isArray(results) ? results : []
  const counts = Object.fromEntries(VERIFICATION_STATUSES.map(status => [status, 0]))
  let requiredFail = false
  let requiredUnknown = false
  let partialOrOptionalIssue = false
  for (const result of list) {
    if (!result || !STATUS_SET.has(result.status)) continue
    counts[result.status]++
    const required = result.required ?? result.critical ?? true
    if (required && result.status === 'FAIL') requiredFail = true
    if (required && result.status === 'UNKNOWN') requiredUnknown = true
    if (result.status === 'PARTIAL' || (!required && (result.status === 'FAIL' || result.status === 'UNKNOWN'))) {
      partialOrOptionalIssue = true
    }
  }
  let overall = 'PASS'
  if (list.length === 0) overall = 'NOT_APPLICABLE'
  else if (requiredFail) overall = 'FAIL'
  else if (requiredUnknown) overall = 'UNKNOWN'
  else if (partialOrOptionalIssue) overall = 'PARTIAL'
  return { overall, total: list.length, counts }
}

export function repairScope(results, definition, options = {}) {
  const nodes = Array.isArray(definition) ? definition : definition?.nodes
  if (!Array.isArray(nodes) || !Array.isArray(results)) return []
  const nodeIds = new Set(nodes.filter(node => isObject(node) && typeof node.id === 'string').map(node => node.id))
  const explicitDefault = options?.defaultNodeId ?? (isObject(definition) ? definition.defaultNodeId : undefined)
  const seeds = new Set()
  for (const result of results) {
    if (!result || result.required === false || (result.status !== 'FAIL' && result.status !== 'UNKNOWN')) continue
    if (typeof result.nodeId === 'string' && nodeIds.has(result.nodeId)) {
      seeds.add(result.nodeId)
      continue
    }
    const fallback = result.nodeId == null ? explicitDefault : undefined
    if (typeof fallback === 'string' && nodeIds.has(fallback)) seeds.add(fallback)
  }
  if (seeds.size === 0) return []
  const downstream = new Map([...nodeIds].map(id => [id, []]))
  const addEdge = (from, to) => {
    if (nodeIds.has(from) && nodeIds.has(to)) downstream.get(from).push(to)
  }
  for (const node of nodes) {
    if (!isObject(node) || typeof node.id !== 'string') continue
    const deps = Array.isArray(node.dependsOn) ? node.dependsOn :
      Array.isArray(node.dependencies) ? node.dependencies : []
    for (const dep of deps) if (typeof dep === 'string') addEdge(dep, node.id)
  }
  if (Array.isArray(definition?.edges)) {
    for (const edge of definition.edges) {
      if (Array.isArray(edge)) addEdge(edge[0], edge[1])
      else if (isObject(edge)) addEdge(edge.from ?? edge.source, edge.to ?? edge.target)
    }
  }
  const affected = new Set(seeds)
  const queue = [...seeds]
  while (queue.length) {
    const current = queue.shift()
    for (const next of downstream.get(current) ?? []) {
      if (!affected.has(next)) { affected.add(next); queue.push(next) }
    }
  }
  return [...nodeIds].filter(id => affected.has(id))
}
