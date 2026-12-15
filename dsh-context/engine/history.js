// Read-only bounded measurement history metadata for N5a reporting.
// Nothing in this module appends events, calls a model, invokes a writer or
// retains source text, candidates, sequences, composition buckets or IDs.
export const HISTORY_LIMIT = 16
export const HISTORY_FIELDS = Object.freeze([
  'measuredAt', 'mode', 'action', 'band', 'pressure', 'tokens', 'budget', 'reserve', 'window', 'remaining',
])
const BANDS = new Set(['healthy', 'normal', 'elevated', 'high', 'critical'])
const PRESSURES = new Set(['normal', 'high'])
const MODES = new Set(['observe', 'shadow'])
const ACTIONS = new Set(['none', 'unavailable', 'turn-unverified', 'proposed', 'no-gain'])
const count = n => Number.isSafeInteger(n) && n >= 0

// Return a fresh metadata-only record or null. Only allowlisted fields survive.
export function sanitizeHistoryRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { measuredAt, mode, action, band, pressure, tokens, budget, reserve, window, remaining } = value
  if (![measuredAt, tokens, budget, reserve, window, remaining].every(count) || !measuredAt || !budget ||
      !MODES.has(mode) || !ACTIONS.has(action) || !BANDS.has(band) || !PRESSURES.has(pressure) ||
      window - reserve !== budget || remaining !== Math.max(0, budget - tokens)) return null
  return { measuredAt, mode, action, band, pressure, tokens, budget, reserve, window, remaining }
}

export function recordMeasurement(status) {
  return sanitizeHistoryRecord(status)
}

// Append one validated record, keeping at most `limit` entries in order.
export function appendHistory(records, record, limit = HISTORY_LIMIT) {
  if (!count(limit) || !limit) return []
  const prior = Array.isArray(records) ? records.slice(-limit) : []
  const entry = sanitizeHistoryRecord(record)
  if (!entry) return prior
  return prior.length >= limit ? [...prior.slice(prior.length - limit + 1), entry] : [...prior, entry]
}

// Project every record strictly. Reject oversized arrays; drop invalid records.
export function projectHistory(records, limit = HISTORY_LIMIT) {
  if (!Array.isArray(records) || !count(limit) || !limit || records.length > limit) return undefined
  const result = []
  for (const record of records) {
    const entry = sanitizeHistoryRecord(record)
    if (entry) result.push(entry)
  }
  return result.length ? result : undefined
}
