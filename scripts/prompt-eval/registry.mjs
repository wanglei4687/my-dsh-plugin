// Offline evaluation contract. The caller supplies both authorization snapshots.
import { Buffer } from 'node:buffer'
import { renderTaskTemplate } from './task-templates.mjs'
export { createPromptRegistry } from './task-templates.mjs'

const presentations = Object.freeze({
  en: Object.freeze({
    concise: 'Keep each finding brief and specific.',
    direct: 'State the observed behavior first in each finding.',
  }),
  zh: Object.freeze({
    concise: '每条问题简洁具体。',
    direct: '每条问题先说明观察到的行为。',
  }),
})
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
const keys = (value, ...fields) => value !== null && typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype &&
  Reflect.ownKeys(value).length === fields.length && fields.every(field => {
    const descriptor = Object.getOwnPropertyDescriptor(value, field)
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value')
  })
const boundedText = (value, limit) => typeof value === 'string' &&
  value.length <= limit && value.trim().length > 0
const endpointFields = ['provider', 'model', 'revision', 'effort']
const endpoint = value => keys(value, ...endpointFields) && endpointFields.every(field => id(value[field]))
const endpointKey = value => endpointFields.map(field => value[field]).join('/')
const locale = value => value === 'en' || value === 'zh'
const taskKey = value => [value.task, value.locale, value.baseline, value.contract].join('/')

function index(rows, validate, key) {
  if (!Array.isArray(rows) || rows.length > 32) throw new TypeError('Invalid registry collection')
  const result = new Map()
  for (const row of rows) {
    if (!validate(row)) throw new TypeError('Invalid registry record')
    const name = key(row)
    if (result.has(name)) throw new TypeError('Conflicting registry records')
    result.set(name, structuredClone(row))
  }
  return result
}

const task = row => id(row.task) && locale(row.locale) && id(row.baseline) &&
  row.contract === 'review-v1'
const presentation = value => value === 'direct' || value === 'concise'
const overrideKey = row => [taskKey(row), row.template, endpointKey(row.endpoint), row.profile].join('/')
const bindingFields = ['request', 'scope', 'task', 'locale', 'baseline', 'contract', 'registry']
const binding = value => keys(value, ...bindingFields, 'endpoint') &&
  bindingFields.every(field => id(value[field])) && endpoint(value.endpoint)

export function compileRegistry(input) {
  if (!keys(input, 'revision', 'templates', 'profiles', 'overrides') || !id(input.revision)) {
    throw new TypeError('Invalid registry')
  }
  const { revision, templates, profiles, overrides } = input
  const templateIndex = index(templates, row =>
    keys(row, 'task', 'locale', 'baseline', 'contract', 'version', 'owner', 'guidance') &&
      task(row) && id(row.version) && row.owner === 'review-caller' &&
      boundedText(row.guidance, 512), taskKey)
  const profileIndex = index(profiles, row =>
    keys(row, 'endpoint', 'version', 'presentation') && endpoint(row.endpoint) &&
      id(row.version) && presentation(row.presentation), row => endpointKey(row.endpoint))
  const overrideIndex = index(overrides, row =>
    keys(row, 'task', 'locale', 'baseline', 'contract', 'template', 'endpoint', 'profile', 'version', 'presentation') &&
      task(row) && endpoint(row.endpoint) && id(row.version) && presentation(row.presentation) &&
      templateIndex.get(taskKey(row))?.version === row.template && id(row.template) &&
      profileIndex.get(endpointKey(row.endpoint))?.version === row.profile && id(row.profile), overrideKey)

  return function render(request) {
    const { admitted, current, maxBytes, layer = 'override' } = request ?? {}
    if (admitted?.authorized !== true || current?.authorized !== true) {
      return { decision: 'deny', reason: 'authorization' }
    }
    const a = admitted.binding
    const b = current.binding
    if (id(a?.scope) && id(b?.scope) && a.scope !== b.scope) {
      return { decision: 'deny', reason: 'scope' }
    }
    if (!binding(a) || !binding(b) || a.registry !== revision ||
        bindingFields.some(field => a[field] !== b[field]) ||
        endpointKey(a.endpoint) !== endpointKey(b.endpoint)) {
      return { decision: 'baseline', reason: 'binding' }
    }
    const template = templateIndex.get(taskKey(a))
    const profile = profileIndex.get(endpointKey(a.endpoint))
    if (!template || !profile) return { decision: 'baseline', reason: 'unregistered' }
    if (layer !== 'template' && layer !== 'profile' && layer !== 'override') {
      return { decision: 'baseline', reason: 'layer' }
    }
    const override = layer === 'override' &&
      overrideIndex.get(overrideKey({ ...a, template: template.version, profile: profile.version }))
    const contribution = layer === 'template' ? template.guidance :
      [template.guidance, presentations[a.locale][override?.presentation ?? profile.presentation]].join('\n')
    const bytes = Buffer.byteLength(contribution, 'utf8')
    if (!Number.isSafeInteger(maxBytes) || maxBytes < bytes || maxBytes > 4096) {
      return { decision: 'baseline', reason: 'budget' }
    }
    return {
      decision: 'candidate', reason: override ? 'override' : layer === 'template' ? 'template' : 'profile', contribution, bytes,
      registry: revision, template: template.version, profile: layer === 'template' ? null : profile.version,
      override: override?.version ?? null, contract: template.contract,
    }
  }
}

const genericTasks = Object.freeze(['planning', 'implementation', 'review', 'debugging', 'verification', 'documentation', 'research', 'resume'])
const taskList = value => Array.isArray(value) && value.length > 0 && value.length <= 8 &&
  value.every(item => boundedText(item, 256)) && new Set(value).size === value.length

export function compileTaskRegistry(input) {
  if (!keys(input, 'revision', 'templates') || !id(input.revision)) {
    throw new TypeError('Invalid task registry')
  }
  const { revision } = input
  const templates = index(input.templates, row =>
    keys(row, 'task', 'version', 'owner', 'intent', 'requiredContext', 'execution', 'scope', 'output', 'completion') &&
      genericTasks.includes(row.task) && id(row.version) && row.owner === 'prompt-policy' &&
      boundedText(row.intent, 256) && boundedText(row.output, 256) &&
      [row.requiredContext, row.execution, row.scope, row.completion].every(taskList), row => row.task)

  return function render(request) {
    const { task, variant = 'generic', maxBytes } = request ?? {}
    const template = templates.get(task)
    if (!template) return { decision: 'baseline', reason: 'unregistered' }
    if (variant !== 'generic') return { decision: 'baseline', reason: 'variant' }
    const contribution = renderTaskTemplate(template)
    const bytes = Buffer.byteLength(contribution, 'utf8')
    if (!Number.isSafeInteger(maxBytes) || maxBytes < bytes || maxBytes > 4096) {
      return { decision: 'baseline', reason: 'budget' }
    }
    return {
      decision: 'candidate', reason: 'generic', contribution, bytes,
      registry: revision, task, template: template.version, contract: 'task-template-v1',
    }
  }
}

const promptCategories = Object.freeze([
  'component-policy', 'task-template', 'role-template', 'output-contract', 'model-delta',
])
const promptRoles = Object.freeze({
  lead: 'planning',
  implementation: 'implementation',
  review: 'review',
  verification: 'verification',
  debugging: 'debugging',
  research: 'research',
})
const promptArtifactFields = [
  'id', 'version', 'owner', 'purpose', 'category', 'applicability', 'requiredCapabilities',
  'activation', 'compatibleBaseline', 'outputContract', 'evaluationState', 'maxBytes', 'fallback', 'text',
]
const promptRequestFields = ['task', 'role', 'capabilities', 'endpoint', 'baseline', 'evaluation', 'maxBytes']
const promptVersion = value => id(value) && /-v[1-9][0-9]*$/.test(value)
const nullableId = value => value === null || id(value)
const dataArray = (value, limit, validate, allowEmpty = true) => {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length > limit || !allowEmpty && value.length === 0 ||
      Reflect.ownKeys(value).length !== value.length + 1) return false
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (descriptor?.enumerable !== true || !Object.hasOwn(descriptor, 'value') || !validate(value[index])) return false
  }
  return true
}
const uniqueTextList = (value, limit, allowEmpty = true) =>
  dataArray(value, limit, id, allowEmpty) && new Set(value).size === value.length
const promptApplicability = value => keys(value, 'task', 'role', 'endpoint') &&
  (value.task === null || genericTasks.includes(value.task)) && nullableId(value.role) &&
  (value.role === null || Object.hasOwn(promptRoles, value.role)) &&
  (value.endpoint === null || endpoint(value.endpoint))

function validPromptArtifact(row) {
  if (!keys(row, ...promptArtifactFields) || !id(row.id) || !promptVersion(row.version) ||
      !id(row.owner) || !boundedText(row.purpose, 256) || !promptCategories.includes(row.category) ||
      !promptApplicability(row.applicability) || !uniqueTextList(row.requiredCapabilities, 16) ||
      row.activation !== 'active' && row.activation !== 'inactive' || !id(row.compatibleBaseline) ||
      !id(row.outputContract) || !['approved', 'evaluation-only', 'draft', 'retired'].includes(row.evaluationState) ||
      !Number.isSafeInteger(row.maxBytes) || row.maxBytes < 1 || row.maxBytes > 4096 ||
      row.fallback !== 'baseline' || typeof row.text !== 'string' || row.text.trim().length === 0 ||
      Buffer.byteLength(row.text, 'utf8') > row.maxBytes) return false
  const { task, role, endpoint: binding } = row.applicability
  if (row.category === 'component-policy') {
    return task === null && role === null && binding === null && row.evaluationState === 'approved'
  }
  if (row.category === 'task-template') {
    return task !== null && role === null && binding === null && row.evaluationState === 'approved'
  }
  if (row.category === 'role-template') {
    return role !== null && promptRoles[role] === task && binding === null && row.evaluationState === 'approved'
  }
  if (row.category === 'output-contract') {
    return binding === null && (role === null || promptRoles[role] === task) && row.evaluationState === 'approved'
  }
  return task !== null && role === null && binding !== null && row.evaluationState === 'evaluation-only'
}

function deepFreeze(value) {
  for (const nested of Object.values(value)) {
    if (nested !== null && typeof nested === 'object' && !Object.isFrozen(nested)) deepFreeze(nested)
  }
  return Object.freeze(value)
}

const promptBaseline = reason => Object.freeze({ decision: 'baseline', reason })

export function compilePromptRegistry(input) {
  if (!keys(input, 'revision', 'artifacts') || !id(input.revision) ||
      !dataArray(input.artifacts, 64, validPromptArtifact, false)) {
    throw new TypeError('Invalid prompt registry')
  }
  const artifacts = input.artifacts.map(row => deepFreeze(structuredClone(row)))
  const ids = new Set()
  const selectors = new Set()
  const tasks = new Map()
  for (const row of artifacts) {
    if (ids.has(row.id)) throw new TypeError('Conflicting prompt artifact ids')
    ids.add(row.id)
    if (row.category === 'task-template') tasks.set(row.applicability.task, row)
    if (row.category === 'task-template' || row.category === 'role-template' || row.category === 'model-delta') {
      const { task, role, endpoint: binding } = row.applicability
      const selector = JSON.stringify([row.category, task, role, binding && endpointKey(binding)])
      if (selectors.has(selector)) throw new TypeError('Conflicting prompt artifact selectors')
      selectors.add(selector)
    }
  }
  for (const row of artifacts) {
    if (row.category !== 'role-template' && row.category !== 'model-delta') continue
    const template = tasks.get(row.applicability.task)
    if (!template || template.compatibleBaseline !== row.compatibleBaseline ||
        template.outputContract !== row.outputContract) {
      throw new TypeError('Incompatible prompt artifact reference')
    }
  }
  const revision = input.revision

  return function render(request) {
    if (!keys(request, ...promptRequestFields) || !id(request.task) || !nullableId(request.role) ||
        request.role !== null && !id(request.role) || !uniqueTextList(request.capabilities, 32) ||
        request.endpoint !== null && !endpoint(request.endpoint) || !id(request.baseline) ||
        typeof request.evaluation !== 'boolean') return promptBaseline('request')
    if (!Number.isSafeInteger(request.maxBytes) || request.maxBytes < 0 || request.maxBytes > 4096) {
      return promptBaseline('budget')
    }
    if (!tasks.has(request.task)) return promptBaseline('unregistered')
    if (request.role !== null && !artifacts.some(row => row.category === 'role-template' &&
        row.applicability.task === request.task && row.applicability.role === request.role)) {
      return promptBaseline('unregistered')
    }
    const selected = artifacts.filter(row => {
      const { task, role, endpoint: binding } = row.applicability
      return (task === null || task === request.task) && (role === null || role === request.role) &&
        (binding === null || request.endpoint !== null && endpointKey(binding) === endpointKey(request.endpoint)) &&
        (row.evaluationState !== 'evaluation-only' || request.evaluation)
    })
    if (request.evaluation && artifacts.some(row => row.category === 'model-delta' &&
        row.applicability.task === request.task) && !selected.some(row => row.category === 'model-delta')) {
      return promptBaseline('binding')
    }
    for (const row of selected) {
      if (row.activation !== 'active') return promptBaseline('activation')
      if (row.evaluationState === 'draft' || row.evaluationState === 'retired') {
        return promptBaseline('evaluation')
      }
      if (row.compatibleBaseline !== request.baseline) return promptBaseline('compatibility')
      if (!row.requiredCapabilities.every(capability => request.capabilities.includes(capability))) {
        return promptBaseline('capabilities')
      }
    }
    if (new Set(selected.map(row => row.outputContract)).size !== 1) return promptBaseline('contract')
    selected.sort((a, b) => {
      const category = promptCategories.indexOf(a.category) - promptCategories.indexOf(b.category)
      return category || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    })
    const contribution = selected.map(row => row.text).join('\n\n')
    const bytes = Buffer.byteLength(contribution, 'utf8')
    if (bytes > request.maxBytes || bytes > 4096) return promptBaseline('budget')
    return deepFreeze({
      decision: 'candidate',
      reason: 'composed',
      registry: revision,
      artifacts: selected.map(row => ({ id: row.id, version: row.version, category: row.category })),
      outputContract: selected[0].outputContract,
      contribution,
      bytes,
    })
  }
}

// Shape only. Evidence accuracy and locale adherence belong to the frozen rubric.
export function validReviewResponse(response) {
  return keys(response, 'status', 'findings') && Array.isArray(response.findings) &&
    (response.status === 'ACCEPT' && response.findings.length === 0 ||
      response.status === 'HOLD' && response.findings.length > 0 && response.findings.length <= 32 &&
      Array.from(response.findings).every(row =>
        keys(row, 'severity', 'path', 'line', 'evidence', 'impact', 'correction') &&
        row.severity === 'P2' && Number.isSafeInteger(row.line) && row.line > 0 &&
        boundedText(row.path, 256) && /^[\w.-]+(?:\/[\w.-]+)*$/.test(row.path) &&
        row.path.split('/').every(part => part !== '.' && part !== '..') &&
        [row.evidence, row.impact, row.correction].every(value => boundedText(value, 2048))))
}
