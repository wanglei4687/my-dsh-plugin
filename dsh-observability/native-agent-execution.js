import { createHash } from 'node:crypto'

export const NATIVE_CATALOG_LIMIT = 512
const ROUTING_TIMEOUT_MS = 1000
const ROUTE_TAG_RE = /^\[route-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\](?:\s|$)/i
const ID_RE = /^[\w.@:+-]{1,180}$/
const MODEL_RE = /^[\w.@:+-]+(?:\/[\w.@:+-]+)*$/

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function identifier(value, model = false) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 180 || value.includes('..')) return null
  return (model ? MODEL_RE : ID_RE).test(value) ? value : null
}

function optionalService(ctx, name) {
  try { return typeof ctx.get === 'function' ? ctx.get(name) : undefined } catch { return undefined }
}

function mapStopReason(reason) {
  if (reason === 'completed') return { status: 'completed', stopReason: 'completed', errorCategory: null, cleanup: 'quiescent' }
  if (reason === 'aborted' || reason === 'cancelled') {
    return { status: 'cancelled', stopReason: 'cancelled', errorCategory: 'cancelled', cleanup: 'unknown' }
  }
  if (reason === 'refusal') return { status: 'failed', stopReason: 'refusal', errorCategory: 'refusal', cleanup: 'unknown' }
  return { status: 'failed', stopReason: 'error', errorCategory: 'unknown', cleanup: 'unknown' }
}

function eventIdFor(runId, phase) {
  const direct = `${runId}:${phase}`
  if (direct.length <= 180) return direct
  return `${phase}:${createHash('sha256').update(runId).digest('hex').slice(0, 32)}`
}

export function attachNativeAgentExecution(ctx, evidence) {
  if (typeof ctx?.on !== 'function' || !evidence || typeof evidence.record !== 'function')
    throw Error('Invalid native agent execution attachment')
  const catalog = new Map()
  let closed = false

  function onCatalog(session, event) {
    if (!isObject(event) || event.type !== 'subagent/catalog' || !isObject(session)) return
    if (typeof session.isOwnSeq !== 'function') return
    let own = false
    try { own = session.isOwnSeq(event.seq) === true } catch { return }
    if (!own) return
    const data = event.data
    if (!isObject(data) || data.mode !== 'external') return
    const childId = identifier(data.childId)
    const parentSessionId = identifier(session.id)
    if (childId === null || parentSessionId === null) return
    // Only the routing tag and correlation ids survive; label/name are discarded here.
    const match = typeof data.label === 'string' ? ROUTE_TAG_RE.exec(data.label) : null
    const recommendationId = match ? identifier(match[1].toLowerCase()) : null
    catalog.delete(childId)
    catalog.set(childId, { recommendationId, parentSessionId })
    while (catalog.size > NATIVE_CATALOG_LIMIT) catalog.delete(catalog.keys().next().value)
  }

  async function mappingFor(nativeProvider) {
    const fallback = { actualAgent: nativeProvider, runtime: null, actualModel: null, selectedModel: null }
    const registry = optionalService(ctx, 'agentProviders')
    if (typeof registry?.list !== 'function') return fallback
    let list
    try { list = await registry.list() } catch { return fallback }
    if (!Array.isArray(list)) return fallback
    const descriptor = list.slice(0, 256).find(entry => isObject(entry) && entry.provider === nativeProvider) ?? null
    if (!descriptor) return fallback
    const id = identifier(descriptor.id) ?? identifier(descriptor.providerId)
    return {
      actualAgent: id ?? nativeProvider,
      runtime: identifier(descriptor.runtime),
      actualModel: null,
      selectedModel: identifier(descriptor.staticModel, true),
    }
  }

  async function routingFields(recommendationId) {
    const empty = { requestedAgent: null, requestedModel: null, recommendedAgent: null, recommendedModel: null }
    if (recommendationId === null) return empty
    const routing = optionalService(ctx, 'routingRecommendations')
    if (typeof routing?.inspect !== 'function') return empty
    let timer
    const timeoutToken = Symbol('timeout')
    try {
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve(timeoutToken), ROUTING_TIMEOUT_MS)
        timer.unref?.()
      })
      const value = await Promise.race([
        Promise.resolve().then(() => routing.inspect(recommendationId)),
        timeout,
      ])
      if (value === timeoutToken || !isObject(value)) return empty
      return {
        requestedAgent: identifier(value.requestedAgent),
        requestedModel: identifier(value.requestedModel, true),
        recommendedAgent: identifier(value.recommendedAgent),
        recommendedModel: identifier(value.recommendedModel, true),
      }
    } catch {
      return empty
    } finally {
      clearTimeout(timer)
    }
  }

  function parseRunInfo(info) {
    if (!isObject(info) || info.local !== false) return null
    const runId = identifier(info.runId)
    const nativeRunId = identifier(info.id)
    const sessionId = identifier(info.parentSessionId)
    const provider = identifier(info.provider)
    if (runId === null || nativeRunId === null || sessionId === null || provider === null) return null
    return { runId, nativeRunId, sessionId, provider }
  }

  async function onStart(info) {
    if (closed) return
    const parsed = parseRunInfo(info)
    if (!parsed) return
    const recommendationId = catalog.get(parsed.nativeRunId)?.recommendationId ?? null
    const [agentFields, recFields] = await Promise.all([
      mappingFor(parsed.provider), routingFields(recommendationId),
    ])
    if (closed) return
    try {
      await evidence.record({
        runId: parsed.runId,
        nativeRunId: parsed.nativeRunId,
        sessionId: parsed.sessionId,
        externalSessionId: null,
        recommendationId,
        eventId: eventIdFor(parsed.runId, 'start'),
        startedMs: Date.now(),
        status: 'running',
        ...agentFields,
        ...recFields,
      })
    } catch {}
  }

  async function onEnd(info) {
    if (closed) return
    const parsed = parseRunInfo(info)
    if (!parsed) return
    const outcome = mapStopReason(info.stopReason)
    const recommendationId = catalog.get(parsed.nativeRunId)?.recommendationId ?? null
    const [agentFields, recFields] = await Promise.all([
      mappingFor(parsed.provider), routingFields(recommendationId),
    ])
    if (closed) return
    try {
      await evidence.record({
        runId: parsed.runId,
        nativeRunId: parsed.nativeRunId,
        sessionId: parsed.sessionId,
        externalSessionId: null,
        recommendationId,
        eventId: eventIdFor(parsed.runId, 'end'),
        endedMs: Date.now(),
        ...outcome,
        ...agentFields,
        ...recFields,
      })
    } catch {}
  }

  const sessionListener = (session, event) => {
    if (closed) return
    try { onCatalog(session, event) } catch {}
  }
  const asyncListener = fn => (...args) => {
    if (closed) return
    let pending
    try { pending = fn(...args) } catch { return }
    void Promise.resolve(pending).catch(() => {})
  }

  const offs = []
  for (const [event, listener] of [
    ['session/event', sessionListener],
    ['subagent/start', asyncListener(onStart)],
    ['subagent/end', asyncListener(onEnd)],
  ]) {
    const off = ctx.on(event, listener, { global: true })
    if (typeof off === 'function') offs.push(off)
  }

  return () => {
    if (closed) return
    closed = true
    for (const off of offs.splice(0).reverse()) { try { off() } catch {} }
    catalog.clear()
  }
}
