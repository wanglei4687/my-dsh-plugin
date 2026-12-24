import { Buffer } from 'node:buffer'
import { compileTaskRegistry } from './registry.mjs'
import { createGenericTaskRegistry } from './task-templates.mjs'

const roles = Object.freeze({
  lead: 'planning',
  implementation: 'implementation',
  review: 'review',
  verification: 'verification',
  debugging: 'debugging',
  research: 'research',
})
const readOnly = new Set(['review', 'verification', 'research'])
const fields = [
  'role', 'work', 'objective', 'allowedFiles', 'references', 'currentState', 'evidence',
  'constraints', 'acceptance', 'nextAction', 'outputContract', 'maxBytes',
]
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
const text = (value, limit = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit
const list = (value, allowEmpty = false) => Array.isArray(value) &&
  Object.getPrototypeOf(value) === Array.prototype && value.length <= 8 && (allowEmpty || value.length > 0) &&
  Reflect.ownKeys(value).length === value.length + 1 && new Set(value).size === value.length &&
  value.every((item, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value') && text(item, 256)
  })
const scope = value => list(value, true) && value.every(path =>
  !path.startsWith('/') && !/^[a-zA-Z]:\//.test(path) && !path.includes('\\') &&
  path.split('/').every(part => part.length > 0 && part !== '.' && part !== '..'))

export function renderRoleHandoff(input) {
  if (input === null || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== fields.length || !fields.every(field => {
        const descriptor = Object.getOwnPropertyDescriptor(input, field)
        return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value')
      })) {
    throw new TypeError('Invalid role handoff')
  }
  const {
    role, work, objective, allowedFiles, references, currentState, evidence,
    constraints, acceptance, nextAction, outputContract, maxBytes,
  } = input
  if (!Object.hasOwn(roles, role) || !id(work) || !text(objective) || !scope(allowedFiles) ||
      !list(references) || !text(currentState) || !list(evidence, true) || !list(constraints, true) ||
      !list(acceptance) || !text(nextAction) || !text(outputContract) ||
      readOnly.has(role) && allowedFiles.length !== 0 || role === 'implementation' && allowedFiles.length === 0) {
    throw new TypeError('Invalid role handoff scope or content')
  }
  const task = roles[role]
  const template = compileTaskRegistry(createGenericTaskRegistry())({ task, maxBytes: 4096 })
  if (template.decision !== 'candidate') throw Error('Role template unavailable')
  const lines = rows => rows.length ? rows.map(row => `- ${row}`).join('\n') : '- none'
  const handoff = [
    `work_id: ${work}`,
    `role: ${role}`,
    `objective: ${objective}`,
    `allowed_files: ${allowedFiles.length ? allowedFiles.join(', ') : readOnly.has(role) ? 'none (read-only)' : 'none'}`,
    `relevant_references:\n${lines(references)}`,
    `current_state: ${currentState}`,
    `verified_evidence:\n${lines(evidence)}`,
    `constraints:\n${lines(constraints)}`,
    `acceptance:\n${lines(acceptance)}`,
    `next_action: ${nextAction}`,
    `output_contract: ${outputContract}`,
    template.contribution,
  ].join('\n\n')
  const bytes = Buffer.byteLength(handoff, 'utf8')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < bytes || maxBytes > 4096) {
    return { decision: 'baseline', reason: 'budget' }
  }
  return { decision: 'candidate', role, work, task, handoff, bytes }
}
