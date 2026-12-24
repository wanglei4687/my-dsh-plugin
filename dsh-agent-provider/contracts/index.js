export const CONTRACT_VERSION = 'agent-provider/v1'
export const OPERATION_STATES = Object.freeze(['supported', 'unsupported', 'unknown', 'denied'])
export const EVENT_KINDS = Object.freeze(['started', 'progress', 'completed', 'failed', 'cancelled'])
export const OPERATION_NAMES = Object.freeze([
  'submit', 'finalResult', 'structuredEvents', 'cancel', 'dispose',
  'explicitModel', 'resume', 'usage', 'cost',
])

const EXECUTION_LOCATIONS = ['local', 'remote', 'unknown']
const INFERENCE_LOCATIONS = ['local', 'remote', 'mixed', 'unknown']
const MAX_STRING_BYTES = 256

export function utf8ByteLength(value) {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff &&
      index + 1 < value.length && value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasKeys(value, keys) {
  if (!isObject(value)) return false
  const actual = Object.keys(value)
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function isString(value) {
  return typeof value === 'string' && value.length > 0 && utf8ByteLength(value) <= MAX_STRING_BYTES
}

function fail(field, reason = 'invalid') {
  return {
    ok: false,
    error: {
      category: 'invalid-result', operation: null, retryable: false,
      details: [{ field, reason }],
    },
  }
}

export function validateAgentCapabilities(capabilities) {
  const keys = [
    'contractVersion', 'providerId', 'runtime', 'protocol', 'protocolVersion',
    'operations', 'content', 'executionLocation', 'inferenceLocation', 'eventKinds', 'limitations',
  ]
  if (!hasKeys(capabilities, keys)) return fail('capabilities')
  if (capabilities.contractVersion !== CONTRACT_VERSION) return fail('contractVersion', 'unsupported-version')
  for (const field of ['providerId', 'runtime', 'protocol', 'protocolVersion']) {
    if (!isString(capabilities[field])) return fail(field)
  }
  if (!hasKeys(capabilities.operations, OPERATION_NAMES)) return fail('operations')
  for (const name of OPERATION_NAMES) {
    if (!OPERATION_STATES.includes(capabilities.operations[name])) return fail(`operations.${name}`)
  }
  if (!hasKeys(capabilities.content, ['text', 'image', 'resource'])) return fail('content')
  for (const type of ['text', 'image', 'resource']) {
    if (typeof capabilities.content[type] !== 'boolean') return fail(`content.${type}`)
  }
  if (!EXECUTION_LOCATIONS.includes(capabilities.executionLocation)) return fail('executionLocation')
  if (!INFERENCE_LOCATIONS.includes(capabilities.inferenceLocation)) return fail('inferenceLocation')
  if (!Array.isArray(capabilities.eventKinds) || capabilities.eventKinds.length > 16 ||
    new Set(capabilities.eventKinds).size !== capabilities.eventKinds.length ||
    capabilities.eventKinds.some(kind => !EVENT_KINDS.includes(kind))) return fail('eventKinds')
  if (!Array.isArray(capabilities.limitations) || capabilities.limitations.length > 16 ||
    capabilities.limitations.some(item => !isString(item))) return fail('limitations')
  return { ok: true, value: capabilities }
}
