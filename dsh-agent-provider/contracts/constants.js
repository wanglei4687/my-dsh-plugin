export const CONTRACT_VERSION = 'agent-provider/v1'

export const OPERATION_STATES = Object.freeze([
  'supported', 'unsupported', 'unknown', 'denied',
])

export const ERROR_CATEGORIES = Object.freeze([
  'denied', 'agent-unauthorized', 'model-unauthorized', 'unsupported',
  'invalid-request', 'unavailable', 'timeout', 'cancelled', 'protocol',
  'transport', 'process', 'remote-limit', 'refusal', 'invalid-result',
  'cleanup', 'unknown',
])

export const EVENT_KINDS = Object.freeze([
  'started', 'progress', 'completed', 'failed', 'cancelled',
])

export const CONTRACT_LIMITS = Object.freeze({
  maxContentBlocks: 32,
  maxContentBytes: 65536,
  maxContentBlockBytes: 16384,
  maxResourceUriBytes: 2048,
  maxStringBytes: 256,
  maxEvents: 1024,
  maxEventMetadataBytes: 1024,
  maxDisclosureBytes: 65536,
  maxEventKinds: 16,
  maxLimitations: 16,
  maxMeasurementSources: 128,
  maxErrorDetails: 8,
})

export const OPERATION_NAMES = Object.freeze([
  'submit', 'finalResult', 'structuredEvents', 'cancel', 'dispose',
  'explicitModel', 'resume', 'usage', 'cost',
])
