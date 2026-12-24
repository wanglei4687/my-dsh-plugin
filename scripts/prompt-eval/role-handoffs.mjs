import { Buffer } from 'node:buffer'
import { compileTaskRegistry } from './registry.mjs'
import { createGenericTaskRegistry } from './task-templates.mjs'

const roles = Object.freeze({
  lead: 'planning',
  implementation: 'implementation',
  review: 'review',
  verification: 'verification',
  research: 'research',
})
const readOnly = new Set(['review', 'verification', 'research'])
const fields = ['role', 'work', 'objective', 'allowedFiles', 'references', 'evidence', 'acceptance', 'nextAction', 'maxBytes']
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(value)
const text = (value, limit = 512) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit
const list = value => Array.isArray(value) && value.length > 0 && value.length <= 8 &&
  value.every(item => text(item, 256)) && new Set(value).size === value.length
const scope = value => Array.isArray(value) && value.length <= 8 && new Set(value).size === value.length &&
  value.every(path => text(path, 256) && !path.startsWith('/') && !path.split('/').includes('..'))

export function renderRoleHandoff(input) {
  if (input === null || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype ||
      Reflect.ownKeys(input).length !== fields.length || !fields.every(field => {
        const descriptor = Object.getOwnPropertyDescriptor(input, field)
        return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value')
      })) {
    throw new TypeError('Invalid role handoff')
  }
  const { role, work, objective, allowedFiles, references, evidence, acceptance, nextAction, maxBytes } = input
  if (!Object.hasOwn(roles, role) || !id(work) || !text(objective) || !scope(allowedFiles) ||
      !list(references) || !list(evidence) || !list(acceptance) || !text(nextAction) ||
      readOnly.has(role) && allowedFiles.length !== 0 || role === 'implementation' && allowedFiles.length === 0) {
    throw new TypeError('Invalid role handoff scope or content')
  }
  const task = roles[role]
  const template = compileTaskRegistry(createGenericTaskRegistry())({ task, maxBytes: 4096 })
  if (template.decision !== 'candidate') throw Error('Role template unavailable')
  const lines = rows => rows.map(row => `- ${row}`).join('\n')
  const handoff = [
    `Work: ${work}`,
    `Role: ${role}`,
    `Objective: ${objective}`,
    `Allowed files: ${allowedFiles.length ? allowedFiles.join(', ') : readOnly.has(role) ? 'none (read-only)' : 'none'}`,
    `References:\n${lines(references)}`,
    `Existing evidence:\n${lines(evidence)}`,
    `Acceptance:\n${lines(acceptance)}`,
    `Next action: ${nextAction}`,
    template.contribution,
  ].join('\n\n')
  const bytes = Buffer.byteLength(handoff, 'utf8')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < bytes || maxBytes > 4096) {
    return { decision: 'baseline', reason: 'budget' }
  }
  return { decision: 'candidate', role, work, task, handoff, bytes }
}
