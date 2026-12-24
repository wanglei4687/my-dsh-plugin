// Offline evaluation contract. The caller supplies both authorization snapshots.
import { Buffer } from 'node:buffer'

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
    const list = rows => rows.map(row => `- ${row}`).join('\n')
    const contribution = [
      `Intent: ${template.intent}`,
      `Required context:\n${list(template.requiredContext)}`,
      `Execution:\n${list(template.execution)}`,
      `Scope:\n${list(template.scope)}`,
      `Expected output: ${template.output}`,
      `Completion criteria:\n${list(template.completion)}`,
    ].join('\n\n')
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
