import { createHash } from 'node:crypto'

const attemptIdPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/
const digestPattern = /^[a-f0-9]{64}$/
const tokenPattern = /^[\w.:/@-]{1,256}$/
const requestFields = ['api', 'model', 'effort', 'prompt', 'tools', 'cacheNamespace', 'seed', 'maxOutputTokens']
const measurement = value => Number.isSafeInteger(value) && value >= 0
const positive = value => Number.isSafeInteger(value) && value > 0
const plain = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const exact = (value, fields) => plain(value) && Reflect.ownKeys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field))

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function parseJson(value, label) {
  if (typeof value !== 'string') throw new TypeError(`Missing ${label}`)
  try {
    return JSON.parse(value)
  } catch {
    throw new TypeError(`Invalid ${label}`)
  }
}

function parseSse(payload) {
  const events = []
  let name = null
  let data = []
  const flush = () => {
    const eventName = name
    const lines = data
    name = null
    data = []
    if (!lines.length) return
    const parsed = parseJson(lines.join('\n'), 'SSE event')
    if (!plain(parsed) || typeof parsed.type !== 'string') throw new TypeError('Invalid SSE event')
    events.push({ name: eventName, data: parsed })
  }
  for (const line of payload.split(/\r?\n/)) {
    if (!line) {
      flush()
      continue
    }
    if (line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    let value = colon === -1 ? '' : line.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') name = value || null
    if (field === 'data') data.push(value)
  }
  flush()
  return events
}

function onlyEvent(events, type) {
  const matches = events.filter(event => event.data.type === type)
  if (matches.length !== 1) throw new TypeError(`Invalid SSE ${type} count`)
  return matches[0].data
}

function validateSse(events) {
  const allowed = new Set(['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop',
    'message_delta', 'message_stop', 'ping'])
  for (const { name, data: event } of events) {
    if (name === 'error' || event.type === 'error') throw new Error('Messages SSE error')
    if (name !== null && !allowed.has(name)) throw new TypeError(`Unsupported Messages SSE event: ${name}`)
    if (!allowed.has(event.type)) throw new TypeError(`Unsupported Messages SSE data type: ${event.type}`)
    if (name !== null && name !== event.type) throw new TypeError('Messages SSE event name and data type mismatch')
    if (event.type === 'content_block_start' && event.content_block?.type !== 'text' ||
        event.type === 'content_block_delta' && event.delta?.type !== 'text_delta') {
      throw new Error('Messages tool or non-text content is forbidden')
    }
    if (event.type === 'message_delta' && event.delta?.stop_reason !== 'end_turn') {
      throw new Error('Messages response did not terminate safely')
    }
  }
  if (events[0]?.data.type !== 'message_start' || events.at(-1)?.data.type !== 'message_stop') {
    throw new TypeError('Invalid Messages SSE boundaries')
  }
}

async function cancelBody(response) {
  try {
    await response.body?.cancel()
  } catch {}
}

function validIdentity(context) {
  const { plan, job, kind, namespace, attemptIndex } = context
  if (!plain(plan) || !digestPattern.test(plan.planId) || plan.evidenceKind !== 'synthetic' ||
      plan.apiProtocol !== 'messages' || !plain(job) || !attemptIdPattern.test(job.id) ||
      !plain(job.endpoint) || !tokenPattern.test(job.endpoint.provider) || !tokenPattern.test(job.endpoint.model) ||
      !tokenPattern.test(job.endpoint.providerRevision) || !tokenPattern.test(job.endpoint.effort) ||
      !['cold', 'warm'].includes(job.cache) || !['comparison', 'priming'].includes(kind) ||
      !tokenPattern.test(namespace) || !positive(attemptIndex)) {
    throw new TypeError('Invalid Messages transport identity')
  }
}

function wireRequest(context) {
  validIdentity(context)
  const { plan, job, namespace, cacheAttestation, serializedRequest: request, serializedRequestDigest,
    reservation } = context
  if (!exact(request, requestFields) || request.api !== 'messages' || request.model !== job.endpoint.model ||
      request.effort !== job.endpoint.effort || request.prompt !== job.prompt ||
      !Array.isArray(request.tools) || JSON.stringify(request.tools) !== JSON.stringify(job.tools ?? []) ||
      request.cacheNamespace !== namespace || !measurement(request.seed) ||
      !positive(request.maxOutputTokens) || request.maxOutputTokens !== job.tokenBudget.outputTokens ||
      !digestPattern.test(serializedRequestDigest) ||
      serializedRequestDigest !== sha256(JSON.stringify(request))) {
    throw new TypeError('Invalid or tampered Messages request')
  }
  if (!plain(cacheAttestation) || !tokenPattern.test(cacheAttestation.cacheEvidenceId) ||
      cacheAttestation.namespace !== namespace || cacheAttestation.namespaceApproved !== true ||
      typeof cacheAttestation.isolationVerified !== 'boolean' ||
      job.cache === 'cold' && cacheAttestation.isolationVerified !== true ||
      !exact(reservation, ['tokens', 'costMicros']) || !measurement(reservation.tokens) ||
      !measurement(reservation.costMicros) || !exact(job.reserve, ['tokens', 'costMicros']) ||
      reservation.tokens !== job.reserve.tokens || reservation.costMicros !== job.reserve.costMicros ||
      !attemptIdPattern.test(context.attemptId)) {
    throw new TypeError('Invalid Messages attempt evidence')
  }
  return JSON.stringify({
    model: request.model,
    messages: [{ role: 'user', content: request.prompt }],
    tools: request.tools,
    thinking: { type: 'enabled' },
    output_config: { effort: request.effort },
    max_tokens: request.maxOutputTokens,
    seed: request.seed,
    user_id: namespace,
  })
}

function responseUsage(start, delta) {
  const supplied = start.message.usage
  if (!plain(supplied) || !measurement(supplied.input_tokens) ||
      !measurement(supplied.cache_read_input_tokens) || !measurement(supplied.cache_creation_input_tokens) ||
      !plain(delta.usage) || !measurement(delta.usage.output_tokens)) {
    throw new TypeError('Missing or invalid Messages usage')
  }
  const cacheMiss = supplied.input_tokens
  const cacheRead = supplied.cache_read_input_tokens
  const input = cacheRead + cacheMiss
  if (!positive(input)) throw new TypeError('Messages input usage must be positive')
  return {
    input,
    output: delta.usage.output_tokens,
    cacheRead,
    cacheMiss,
    cacheWrite: supplied.cache_creation_input_tokens,
  }
}

function responseReceipt(response, responseId, requestDigest) {
  const receipt = parseJson(response.headers.get('x-prospective-cost-receipt'), 'provider cost receipt')
  if (!exact(receipt, ['currency', 'micros', 'responseId', 'requestDigest']) || receipt.currency !== 'USD' ||
      !measurement(receipt.micros) || receipt.responseId !== responseId || receipt.requestDigest !== requestDigest) {
    throw new TypeError('Invalid provider cost receipt')
  }
  return receipt
}

function responseCacheEvidence(response, context, responseId, requestDigest, usage, primes) {
  const { plan, job, kind, namespace, cacheAttestation: proof } = context
  const warm = job.cache === 'warm'
  const fields = ['cacheEvidenceId', 'namespace', 'responseId', 'requestDigest']
  if (warm) fields.push('prefixDigest')
  if (warm && kind === 'priming') fields.push('prefixPersisted')
  if (warm && kind === 'comparison') fields.push('prefixAttributed', 'primeResponseId')
  const evidence = parseJson(response.headers.get('x-prospective-cache-evidence'), 'provider cache evidence')
  if (!exact(evidence, fields) || !tokenPattern.test(evidence.cacheEvidenceId) ||
      evidence.cacheEvidenceId !== proof.cacheEvidenceId || evidence.namespace !== proof.namespace ||
      evidence.responseId !== responseId || evidence.requestDigest !== requestDigest) {
    throw new TypeError('Invalid provider cache evidence')
  }
  let prefixDigest = null
  let prefixPersisted = false
  let prefixAttributed = false
  if (warm) {
    prefixDigest = sha256(job.prompt)
    if (evidence.prefixDigest !== prefixDigest) throw new TypeError('Invalid Messages prefix digest')
  }
  if (kind === 'priming') {
    if (warm && typeof evidence.prefixPersisted !== 'boolean') {
      throw new TypeError('Invalid Messages persistence attestation')
    }
    prefixPersisted = usage.cacheWrite > 0 || evidence.prefixPersisted === true
  }
  if (warm && kind === 'comparison') {
    const key = JSON.stringify([plan.planId, namespace, prefixDigest])
    const prime = primes.get(key)
    if (evidence.prefixAttributed !== true || usage.cacheRead === 0 || !tokenPattern.test(evidence.primeResponseId) ||
        !prime || prime.responseId !== evidence.primeResponseId) {
      throw new TypeError('Invalid Messages prime attribution')
    }
    prefixAttributed = true
  }
  return { evidence, prefixDigest, prefixPersisted, prefixAttributed }
}

export function createProspectiveMessagesAdapter(options = {}) {
  const url = new URL(options.url)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password ||
      url.search || url.hash) {
    throw new TypeError('Messages adapter requires a disposable 127.0.0.1 HTTP URL')
  }
  const fetchImpl = globalThis.fetch
  const now = options.now ?? Date.now
  if (typeof fetchImpl !== 'function' || typeof now !== 'function') throw new TypeError('Invalid Messages adapter runtime')
  const providerIds = new Set()
  const primes = new Map()

  async function cacheAttestation(context) {
    validIdentity(context)
    const { plan, job, kind, namespace, attemptIndex } = context
    const identity = JSON.stringify([plan.planId, kind, job.id, attemptIndex, namespace])
    return {
      cacheEvidenceId: `cache-${sha256(identity).slice(0, 48)}`,
      namespace,
      namespaceApproved: true,
      isolationVerified: job.cache === 'cold',
    }
  }

  async function transport(context) {
    const body = wireRequest(context)
    const requestDigest = sha256(body)
    const startedAt = now()
    if (!measurement(startedAt)) throw new TypeError('Invalid Messages adapter clock reading')
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        accept: 'text/event-stream',
        'content-type': 'application/json',
        'x-prospective-request-digest': requestDigest,
        'x-prospective-cache-evidence-id': context.cacheAttestation.cacheEvidenceId,
        'x-prospective-cache-namespace': context.namespace,
        'x-prospective-kind': context.kind,
        'x-prospective-cache': context.job.cache,
      },
      body,
      signal: context.signal,
      redirect: 'error',
    })
    if (!response.ok) {
      await cancelBody(response)
      throw new Error(`Messages loopback returned HTTP ${response.status}`)
    }
    const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
    if (mime !== 'text/event-stream') {
      await cancelBody(response)
      throw new TypeError('Messages loopback must return SSE')
    }
    const events = parseSse(await response.text())
    validateSse(events)
    const start = onlyEvent(events, 'message_start')
    const delta = onlyEvent(events, 'message_delta')
    onlyEvent(events, 'message_stop')
    if (!plain(start.message) || !tokenPattern.test(start.message.id) || !tokenPattern.test(start.message.model)) {
      throw new TypeError('Missing Messages response ID or provider snapshot')
    }
    if (providerIds.has(start.message.id)) throw new Error('Duplicate Messages provider response ID')
    if (start.message.model !== context.job.endpoint.providerRevision) {
      throw new TypeError('Messages provider snapshot mismatch')
    }
    if (!tokenPattern.test(start.message.effective_effort) ||
        start.message.effective_effort !== context.serializedRequest.effort) {
      throw new TypeError('Missing or conflicting Messages effective effort')
    }
    if (start.message.content !== undefined && (!Array.isArray(start.message.content) ||
        start.message.content.some(block => block?.type !== 'text'))) {
      throw new Error('Messages tool or non-text initial content is forbidden')
    }
    const usage = responseUsage(start, delta)
    const receipt = responseReceipt(response, start.message.id, requestDigest)
    const cache = responseCacheEvidence(response, context, start.message.id, requestDigest, usage, primes)
    const text = events.filter(event => event.data.type === 'content_block_delta')
      .map(event => event.data.delta.text)
    if (text.some(value => typeof value !== 'string')) throw new TypeError('Invalid Messages text delta')
    const rawReview = text.join('')
    let review = rawReview
    try {
      review = JSON.parse(rawReview)
    } catch {}
    const finishedAt = now()
    const latencyMs = finishedAt - startedAt
    if (!measurement(finishedAt) || !measurement(latencyMs)) throw new TypeError('Invalid Messages adapter latency')
    if (context.kind === 'priming' && context.job.cache === 'warm' && cache.prefixPersisted) {
      const key = JSON.stringify([context.plan.planId, context.namespace, cache.prefixDigest])
      if (!primes.has(key) && primes.size >= 1024) throw new Error('Messages prime evidence limit exceeded')
      primes.set(key, { responseId: start.message.id })
    }
    providerIds.add(start.message.id)
    return {
      id: context.attemptId,
      planId: context.plan.planId,
      jobId: context.job.id,
      attemptIndex: context.attemptIndex,
      providerAttemptId: start.message.id,
      attestationSource: 'synthetic-transport',
      serializedRequestDigest: context.serializedRequestDigest,
      api: context.plan.apiProtocol,
      provider: context.job.endpoint.provider,
      model: context.serializedRequest.model,
      providerRevision: start.message.model,
      effort: start.message.effective_effort,
      outcome: 'completed',
      response: review,
      usage,
      cacheNamespace: cache.evidence.namespace,
      cacheEvidenceId: cache.evidence.cacheEvidenceId,
      prefixAttributed: cache.prefixAttributed,
      prefixPersisted: cache.prefixPersisted,
      isolationVerified: context.cacheAttestation.isolationVerified,
      allInputMissesVerified: usage.cacheRead === 0 && usage.cacheMiss === usage.input,
      latencyMs,
      cost: {
        currency: receipt.currency,
        micros: receipt.micros,
        source: 'synthetic',
      },
      reservation: { ...context.reservation },
    }
  }

  return { cacheAttestation, transport }
}
