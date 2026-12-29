export const GRAPH_SCHEMA = 'dsh-agent-graph/v1'
export const NODE_STATES = Object.freeze(['PENDING', 'READY', 'RUNNING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'CANCELLED', 'SKIPPED', 'UNKNOWN'])
export const GRAPH_STATES = Object.freeze(['PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN', 'WAITING_APPROVAL', 'PAUSED'])

const ROLES = new Set(['exploration', 'planning', 'coding', 'implementation', 'review', 'verification', 'debugging', 'research'])
const REQUIREMENT_KEYS = ['task', 'role', 'complexity', 'risk', 'capabilities', 'runtime', 'provider', 'model', 'modelSource', 'effort', 'localOnly', 'tokens', 'outputTokens', 'tools', 'images', 'workspace', 'agentId', 'allowedFiles', 'memory']
const NODE_KEYS = ['id', 'type', 'objective', 'role', 'action', 'dependsOn', 'inputs', 'requirements', 'access', 'resources', 'timeoutMs', 'retry', 'condition', 'approval', 'output']
const POLICY_KEYS = ['maxConcurrency', 'maxRetries', 'maxAttempts', 'maxReplans', 'timeoutMs', 'cancellationGraceMs', 'onFailure', 'autoCommit']
const RESOURCE = /^[a-z][a-z0-9._-]{0,63}:[a-z][a-z0-9._-]{0,63}$/
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const SAFE_PATH = /^(?:[A-Za-z0-9_.-]+)(?:\.[A-Za-z0-9_.-]+)*$/

export function graphError(code, detail) {
  return Object.assign(new Error(`agent-graph: ${code}${detail ? ` (${detail})` : ''}`), { code })
}

function plain(value, keys, required = []) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const descriptors = Object.getOwnPropertyDescriptors(value)
  return Reflect.ownKeys(descriptors).every(key => keys.includes(key) && 'value' in descriptors[key]) &&
    required.every(key => Object.hasOwn(descriptors, key))
}

function list(value, max = 32) {
  return Array.isArray(value) && value.length <= max && Object.getPrototypeOf(value) === Array.prototype &&
    Reflect.ownKeys(value).length === value.length + 1 && value.every((item, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      return descriptor && 'value' in descriptor
    })
}

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function text(value, max = 4096) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && value.isWellFormed()
}

function cloneJson(value, label = 'value') {
  try {
    if (value === undefined || JSON.stringify(value) === undefined) throw Error()
    return structuredClone(value)
  } catch {
    throw graphError('invalid-json', label)
  }
}

function reference(value) {
  if (!plain(value, ['from', 'path'], ['from'])) throw graphError('invalid-input-reference')
  if (!ID.test(value.from)) throw graphError('invalid-input-reference')
  if (value.path !== undefined && (typeof value.path !== 'string' || !SAFE_PATH.test(value.path))) {
    throw graphError('invalid-input-reference')
  }
  return Object.freeze({ from: value.from, ...(value.path === undefined ? {} : { path: value.path }) })
}

function normalizePolicy(policy = {}) {
  if (!plain(policy, POLICY_KEYS)) throw graphError('invalid-policy')
  const normalized = {
    maxConcurrency: policy.maxConcurrency ?? 2,
    maxRetries: policy.maxRetries ?? 0,
    maxAttempts: policy.maxAttempts ?? 64,
    maxReplans: policy.maxReplans ?? 0,
    timeoutMs: policy.timeoutMs ?? 600_000,
    cancellationGraceMs: policy.cancellationGraceMs ?? 5_000,
    onFailure: policy.onFailure ?? 'block_dependents',
    autoCommit: policy.autoCommit ?? false,
  }
  if (!integer(normalized.maxConcurrency, 1, 16) || !integer(normalized.maxRetries, 0, 8) ||
      !integer(normalized.maxAttempts, 1, 256) || !integer(normalized.maxReplans, 0, 4) ||
      !integer(normalized.timeoutMs, 1, 3_600_000) || !integer(normalized.cancellationGraceMs, 0, 60_000) ||
      normalized.onFailure !== 'block_dependents' || normalized.autoCommit !== false) {
    throw graphError('invalid-policy')
  }
  return Object.freeze(normalized)
}

function normalizeRequirements(requirements = {}) {
  if (!plain(requirements, REQUIREMENT_KEYS)) throw graphError('invalid-requirements')
  const result = cloneJson(requirements, 'requirements')
  for (const key of ['complexity', 'risk']) {
    if (result[key] !== undefined && !['low', 'medium', 'high'].includes(result[key])) throw graphError('invalid-requirements')
  }
  if (result.capabilities !== undefined && (!list(result.capabilities, 16) ||
      result.capabilities.some(value => !text(value, 64)))) throw graphError('invalid-requirements')
  for (const key of ['task', 'role', 'runtime', 'provider', 'model', 'modelSource', 'effort', 'workspace', 'agentId']) {
    if (result[key] !== undefined && !text(result[key], 256)) throw graphError('invalid-requirements')
  }
  for (const key of ['tokens', 'outputTokens']) {
    if (result[key] !== undefined && !integer(result[key], 1, 10_000_000)) throw graphError('invalid-requirements')
  }
  for (const key of ['localOnly', 'tools', 'images']) {
    if (result[key] !== undefined && typeof result[key] !== 'boolean') throw graphError('invalid-requirements')
  }
  if (result.modelSource !== undefined && !['strict', 'preferred'].includes(result.modelSource)) throw graphError('invalid-requirements')
  if (result.allowedFiles !== undefined && (!list(result.allowedFiles, 32) || result.allowedFiles.some(value =>
    !text(value, 256) || value.startsWith('/') || /^[a-zA-Z]:\//.test(value) || value.includes('\\') ||
    value.split('/').some(part => !part || part === '.' || part === '..'))) ) throw graphError('invalid-requirements')
  if (result.memory !== undefined && (!plain(result.memory, ['query', 'scope', 'limit'], ['query']) ||
      !text(result.memory.query, 512) || (result.memory.scope !== undefined && !['global', 'project'].includes(result.memory.scope)) ||
      (result.memory.limit !== undefined && !integer(result.memory.limit, 1, 5)))) throw graphError('invalid-requirements')
  return Object.freeze(result)
}

function normalizeCondition(condition) {
  if (condition === undefined) return null
  if (!plain(condition, ['from', 'path', 'equals', 'exists'], ['from', 'path']) || !ID.test(condition.from) ||
      typeof condition.path !== 'string' || !SAFE_PATH.test(condition.path) ||
      (Object.hasOwn(condition, 'equals') === Object.hasOwn(condition, 'exists'))) {
    throw graphError('invalid-condition')
  }
  return Object.freeze({
    from: condition.from,
    path: condition.path,
    ...(Object.hasOwn(condition, 'equals') ? { equals: cloneJson(condition.equals) } : { exists: condition.exists }),
  })
}

function normalizeNode(node, policy) {
  if (!plain(node, NODE_KEYS, ['id', 'type']) || !ID.test(node.id) || !['agent', 'tool'].includes(node.type)) {
    throw graphError('invalid-node')
  }
  if (node.type === 'agent' && !text(node.objective)) throw graphError('invalid-objective', node.id)
  if (node.type === 'tool' && (node.action !== undefined && !text(node.action, 128))) throw graphError('invalid-action', node.id)
  if (node.type === 'tool' && node.action === undefined) throw graphError('invalid-action', node.id)
  if (node.role !== undefined && !ROLES.has(node.role)) throw graphError('invalid-role', node.id)
  if (node.dependsOn !== undefined && (!list(node.dependsOn) || node.dependsOn.some(id => !ID.test(id)) ||
      new Set(node.dependsOn).size !== node.dependsOn.length)) throw graphError('invalid-dependencies', node.id)
  const inputs = node.inputs ?? {}
  if (!plain(inputs, Object.keys(inputs))) throw graphError('invalid-inputs', node.id)
  const normalizedInputs = Object.freeze(Object.fromEntries(Object.entries(inputs).map(([name, value]) => {
    if (!ID.test(name)) throw graphError('invalid-inputs', node.id)
    return [name, reference(value)]
  })))
  if (node.access !== undefined && !['none', 'read_only', 'write'].includes(node.access)) throw graphError('invalid-access', node.id)
  const resources = node.resources ?? []
  if (!list(resources, 16) || resources.some(value => typeof value !== 'string' || !RESOURCE.test(value)) ||
      new Set(resources).size !== resources.length) throw graphError('invalid-resources', node.id)
  const access = node.access ?? (resources.length ? 'write' : 'read_only')
  if (access === 'read_only' && resources.some(value => !value.endsWith(':read'))) {
    throw graphError('invalid-resources', `${node.id}: read-only node declares write resource`)
  }
  const timeoutMs = node.timeoutMs ?? Math.min(policy.timeoutMs, 120_000)
  if (!integer(timeoutMs, 1, policy.timeoutMs)) throw graphError('invalid-timeout', node.id)
  if (node.retry !== undefined && !plain(node.retry, ['maxRetries', 'backoffMs'])) throw graphError('invalid-retry', node.id)
  const retry = Object.freeze({
    maxRetries: node.retry?.maxRetries ?? policy.maxRetries,
    backoffMs: node.retry?.backoffMs ?? 0,
  })
  if (!integer(retry.maxRetries, 0, policy.maxRetries) || !integer(retry.backoffMs, 0, 60_000)) {
    throw graphError('invalid-retry', node.id)
  }
  if (node.approval !== undefined && (!plain(node.approval, ['required', 'reason'], ['required']) ||
      typeof node.approval.required !== 'boolean' ||
      (node.approval.reason !== undefined && !text(node.approval.reason, 256)))) throw graphError('invalid-approval', node.id)
  if (node.output !== undefined && (!plain(node.output, ['reuse'], []) || typeof node.output.reuse !== 'boolean')) {
    throw graphError('invalid-output', node.id)
  }
  if (node.output?.reuse === true && node.type !== 'tool') throw graphError('invalid-output', 'reuse requires deterministic tool')
  return Object.freeze({
    id: node.id,
    type: node.type,
    ...(node.objective === undefined ? {} : { objective: node.objective }),
    ...(node.role === undefined ? {} : { role: node.role }),
    ...(node.action === undefined ? {} : { action: node.action }),
    dependsOn: Object.freeze([...(node.dependsOn ?? [])]),
    inputs: normalizedInputs,
    requirements: normalizeRequirements(node.requirements),
    access,
    resources: Object.freeze([...resources]),
    timeoutMs,
    retry,
    condition: normalizeCondition(node.condition),
    approval: node.approval ? Object.freeze({ required: node.approval.required, ...(node.approval.reason ? { reason: node.approval.reason } : {}) }) : null,
    output: Object.freeze({ reuse: node.output?.reuse === true }),
  })
}

function assertAcyclic(nodes) {
  const byId = new Map(nodes.map(node => [node.id, node]))
  for (const node of nodes) {
    for (const dependency of node.dependsOn) if (!byId.has(dependency)) throw graphError('missing-dependency', `${node.id}:${dependency}`)
    for (const input of Object.values(node.inputs)) {
      if (input.from !== 'input' && !byId.has(input.from)) throw graphError('missing-input', input.from)
      if (input.from !== 'input' && !node.dependsOn.includes(input.from)) throw graphError('invalid-input-reference', `${node.id}:${input.from}`)
    }
    if (node.condition && (!byId.has(node.condition.from) || !node.dependsOn.includes(node.condition.from))) {
      throw graphError('invalid-condition', node.condition.from)
    }
  }
  const complete = new Set()
  while (complete.size < nodes.length) {
    let progressed = false
    for (const node of nodes) {
      if (!complete.has(node.id) && node.dependsOn.every(id => complete.has(id))) {
        complete.add(node.id)
        progressed = true
      }
    }
    if (!progressed) throw graphError('cyclic-dependencies')
  }
}

export function validateGraph(definition, { operations = new Map(), resources, authorize } = {}) {
  if (!plain(definition, ['schema', 'id', 'version', 'revision', 'policy', 'nodes'], ['schema', 'id', 'version', 'nodes']) ||
      definition.schema !== GRAPH_SCHEMA || !ID.test(definition.id) || !integer(definition.version, 1, 1_000_000) ||
      (definition.revision !== undefined && !integer(definition.revision, 1, 1_000_000)) ||
      !list(definition.nodes, 32) || definition.nodes.length === 0) throw graphError('invalid-graph')
  const policy = normalizePolicy(definition.policy)
  const nodes = definition.nodes.map(node => normalizeNode(node, policy))
  const ids = new Set(nodes.map(node => node.id))
  if (ids.size !== nodes.length) throw graphError('duplicate-node')
  assertAcyclic(nodes)
  const operationSet = operations instanceof Map ? new Set(operations.keys()) : operations instanceof Set ? operations : new Set(operations ?? [])
  const resourceSet = resources instanceof Set ? resources : resources === undefined ? null : new Set(resources)
  for (const node of nodes) {
    if (node.type === 'tool' && !operationSet.has(node.action)) throw graphError('unsupported-operation', node.action)
    if (resourceSet && node.resources.some(resource => !resourceSet.has(resource))) throw graphError('unauthorized-resource', node.id)
    if (authorize !== undefined) {
      let decision = false
      try { decision = authorize({ phase: 'validate', node, definition }) === true } catch { /* deny closed */ }
      if (!decision) throw graphError('unauthorized-node', node.id)
    }
  }
  return Object.freeze({
    schema: GRAPH_SCHEMA,
    id: definition.id,
    version: definition.version,
    revision: definition.revision ?? 1,
    policy,
    nodes: Object.freeze(nodes),
  })
}

export function resourcesConflict(left, right) {
  if (['none', 'read_only'].includes(left.access) && ['none', 'read_only'].includes(right.access)) return false
  if (left.access === 'write' && left.resources.length === 0) return true
  if (right.access === 'write' && right.resources.length === 0) return true
  for (const a of left.resources) for (const b of right.resources) {
    const [ans, ar] = a.split(':')
    const [bns, br] = b.split(':')
    if (ans === bns && (left.access === 'write' || right.access === 'write' || ar === 'write' || br === 'write' || a === b)) return true
  }
  return false
}

export function valueAtPath(value, path) {
  let current = value
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined
    current = current[part]
  }
  return current
}
