import { validateCost, validateUsage } from './validation.js'

function sourceKey(source) {
  return JSON.stringify([source.kind, source.providerId, source.attemptId])
}

function conflict() {
  return {
    ok: false,
    error: {
      category: 'invalid-result',
      operation: null,
      retryable: false,
      details: [{ field: 'sources', reason: 'conflict' }],
    },
  }
}

function sameUsage(left, right) {
  return left.inputTokens === right.inputTokens &&
    left.outputTokens === right.outputTokens && left.cachedTokens === right.cachedTokens
}

export function normalizeUsage(usage) {
  const checked = validateUsage(usage)
  if (!checked.ok) return checked
  const sources = []
  const identities = new Map()
  for (const entry of usage.sources) {
    const key = sourceKey(entry.source)
    const previous = identities.get(key)
    if (previous !== undefined) {
      if (!sameUsage(previous, entry)) return conflict()
      continue
    }
    const copy = { source: { ...entry.source } }
    for (const field of ['inputTokens', 'outputTokens', 'cachedTokens']) {
      copy[field] = Object.hasOwn(entry, field) ? entry[field] : null
    }
    identities.set(key, copy)
    sources.push(copy)
  }
  return { ok: true, value: { coverage: usage.coverage, sources } }
}

function sameCost(left, right) {
  return left.currency === right.currency && left.amount === right.amount
}

export function normalizeCost(cost) {
  const checked = validateCost(cost)
  if (!checked.ok) return checked
  const sources = []
  const identities = new Map()
  for (const entry of cost.sources) {
    const key = JSON.stringify([sourceKey(entry.source), entry.currency])
    const previous = identities.get(key)
    if (previous !== undefined) {
      if (!sameCost(previous, entry)) return conflict()
      continue
    }
    const copy = {
      source: { ...entry.source },
      currency: Object.hasOwn(entry, 'currency') ? entry.currency : null,
      amount: Object.hasOwn(entry, 'amount') ? entry.amount : null,
    }
    identities.set(key, copy)
    sources.push(copy)
  }
  return { ok: true, value: { coverage: cost.coverage, sources } }
}
