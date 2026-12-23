import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import test from 'node:test'
import { createProspectiveMessagesAdapter } from './prospective-messages-adapter.mjs'
import { runProspectivePlan } from './prospective-driver.mjs'
import { prospectiveInput } from './prospective-fixtures.mjs'
import { createProspectivePlan } from './prospective-plan.mjs'

const hold = {
  status: 'HOLD',
  findings: [{
    severity: 'P2', path: 'example.js', line: 1, evidence: 'Synthetic evidence',
    impact: 'Synthetic impact', correction: 'Synthetic correction',
  }],
}

function makePlan({ cache = 'cold', evidenceKind = 'synthetic' } = {}) {
  const input = prospectiveInput({ approved: true })
  const scoring = input.scoring.filter(row => row.scenarioId === 'scenario-1' && row.locale === 'en' &&
    row.cache === cache && row.repetition === 1)
  const ids = new Set(scoring.map(row => row.id))
  input.jobs = input.jobs.filter(job => ids.has(job.id))
  input.scoring = scoring
  input.priming = input.priming.map(prime => ({
    ...prime,
    comparisonJobIds: prime.comparisonJobIds.filter(id => ids.has(id)),
    costJobIds: prime.costJobIds.filter(id => ids.has(id)),
  })).filter(prime => prime.comparisonJobIds.length)
  input.apiProtocol = 'messages'
  input.evidenceKind = evidenceKind
  if (evidenceKind === 'real') {
    input.runId = 'real-run'
    input.corpusRevision = 'corpus-real-v1'
    input.rubricRevision = 'rubric-real-v1'
    input.endpoint.provider = 'real-provider'
    for (const job of input.jobs) job.endpoint.provider = 'real-provider'
  }
  return createProspectivePlan(input)
}

function directContext(plan) {
  const job = plan.jobs[0]
  const namespace = `${plan.cachePolicy.namespace}/${job.id}/1`
  const serializedRequest = {
    api: 'messages', model: job.endpoint.model, effort: job.endpoint.effort, prompt: job.prompt,
    tools: [], cacheNamespace: namespace, seed: plan.scoring[0].seed,
    maxOutputTokens: job.tokenBudget.outputTokens,
  }
  return {
    plan, job, scoring: plan.scoring[0], attemptId: 'direct-attempt', attemptIndex: 1,
    reservation: { ...job.reserve }, kind: 'comparison', namespace,
    cacheAttestation: {
      cacheEvidenceId: 'cache-direct', namespace, namespaceApproved: true, isolationVerified: true,
    },
    serializedRequest,
    serializedRequestDigest: createHash('sha256').update(JSON.stringify(serializedRequest)).digest('hex'),
  }
}

async function loopback(t, respond = () => ({})) {
  const requests = []
  const errors = []
  const primes = new Map()
  const server = createServer(async (request, response) => {
    try {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const rawBody = Buffer.concat(chunks).toString('utf8')
      const received = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        rawBody,
        body: JSON.parse(rawBody),
      }
      requests.push(received)
      const change = await respond(received, requests.length - 1) ?? {}
      if (change.redirectTo) {
        response.writeHead(302, { connection: 'close', location: change.redirectTo })
        response.end('redirect')
        return
      }
      const id = change.id ?? `msg-${requests.length}`
      const usage = change.usage === undefined ?
        { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } : change.usage
      const message = { id }
      const snapshot = change.snapshot === undefined ? 'snapshot-r1' : change.snapshot
      const effectiveEffort = change.effectiveEffort === undefined ?
        received.body.output_config?.effort : change.effectiveEffort
      if (snapshot !== null) message.model = snapshot
      if (effectiveEffort !== null) message.effective_effort = effectiveEffort
      if (usage !== null) message.usage = usage
      const receipt = change.receipt === undefined ? {} : change.receipt
      const cacheEvidence = change.cacheEvidence === undefined ? {} : change.cacheEvidence
      const kind = request.headers['x-prospective-kind']
      const cache = request.headers['x-prospective-cache']
      const namespace = request.headers['x-prospective-cache-namespace']
      const prefixDigest = createHash('sha256').update(received.body.messages[0].content).digest('hex')
      const warmEvidence = cache === 'warm' ? {
        prefixDigest,
        ...(kind === 'priming' ? { prefixPersisted: false } : {
          prefixAttributed: true,
          primeResponseId: primes.get(namespace)?.responseId ?? 'msg-missing-prime',
        }),
      } : {}
      const resolvedCacheEvidence = cacheEvidence === null ? null : {
        cacheEvidenceId: request.headers['x-prospective-cache-evidence-id'],
        namespace,
        responseId: id,
        requestDigest: request.headers['x-prospective-request-digest'],
        ...warmEvidence,
        ...cacheEvidence,
      }
      const headers = {
        connection: 'close',
        'content-type': change.contentType ?? 'text/event-stream',
      }
      if (receipt !== null) {
        headers['x-prospective-cost-receipt'] = JSON.stringify({
          currency: 'USD', micros: 7, responseId: id,
          requestDigest: request.headers['x-prospective-request-digest'],
          ...receipt,
        })
      }
      if (resolvedCacheEvidence !== null) {
        headers['x-prospective-cache-evidence'] = JSON.stringify(resolvedCacheEvidence)
      }
      const events = [
        ['message_start', { type: 'message_start', message }],
        ['content_block_delta', {
          type: 'content_block_delta', index: 0,
          delta: {
            type: 'text_delta',
            text: change.responseText ?? JSON.stringify(change.response ?? hold),
          },
        }],
        ['message_delta', {
          type: 'message_delta',
          delta: { stop_reason: change.stopReason === undefined ? 'end_turn' : change.stopReason },
          usage: change.outputUsage ?? { output_tokens: 10 },
        }],
        ['message_stop', { type: 'message_stop' }],
      ]
      if (change.contentBlockStart) events.splice(1, 0, ['content_block_start', change.contentBlockStart])
      if (change.extraEvent) {
        events.splice(-1, 0, [change.extraEventName ?? change.extraEvent.type, change.extraEvent])
      }
      response.writeHead(change.status ?? 200, headers)
      response.end(events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''))
      if (kind === 'priming' && cache === 'warm' &&
          (usage?.cache_creation_input_tokens > 0 || resolvedCacheEvidence?.prefixPersisted === true)) {
        primes.set(namespace, { responseId: id, prefixDigest })
      }
    } catch (error) {
      errors.push(error)
      response.writeHead(500, { connection: 'close' })
      response.end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(async () => {
    const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    server.closeAllConnections()
    await closed
    assert.deepEqual(errors, [])
  })
  const { port } = server.address()
  return { url: `http://127.0.0.1:${port}/v1/messages`, requests }
}

function run(plan, adapter) {
  return runProspectivePlan(plan, { ...adapter, now: () => 100 })
}

test('cold loopback dispatch captures the complete wire body and binds synthetic HOLD evidence', async t => {
  const server = await loopback(t)
  let tick = 100
  const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => tick++ })
  const plan = makePlan()
  const result = await run(plan, adapter)
  assert.equal(result.truncated, false)
  assert.equal(result.stopReason, null)
  assert.equal(server.requests.length, 4)
  assert.notEqual(plan.endpoint.model, plan.endpoint.providerRevision)
  for (const [index, request] of server.requests.entries()) {
    const job = plan.jobs[index]
    const scoring = plan.scoring[index]
    assert.equal(request.method, 'POST')
    assert.equal(request.url, '/v1/messages')
    assert.deepEqual(Object.keys(request.body), [
      'model', 'messages', 'tools', 'thinking', 'output_config', 'max_tokens', 'seed', 'user_id',
    ])
    assert.deepEqual(request.body, {
      model: job.endpoint.model,
      messages: [{ role: 'user', content: job.prompt }],
      tools: [],
      thinking: { type: 'enabled' },
      output_config: { effort: job.endpoint.effort },
      max_tokens: job.tokenBudget.outputTokens,
      seed: scoring.seed,
      user_id: `${plan.cachePolicy.namespace}/${job.id}/1`,
    })
    const wireDigest = createHash('sha256').update(request.rawBody).digest('hex')
    assert.equal(request.headers['x-prospective-request-digest'], wireDigest)
    const attempt = result.records[index].attempts[0]
    assert.equal(attempt.providerAttemptId, `msg-${index + 1}`)
    assert.equal(attempt.model, job.endpoint.model)
    assert.equal(attempt.providerRevision, 'snapshot-r1')
    assert.equal(attempt.effort, job.endpoint.effort)
    assert.equal(attempt.attestationSource, 'synthetic-transport')
    assert.equal(attempt.response.status, 'HOLD')
    assert.deepEqual(attempt.usage, { input: 100, output: 10, cacheRead: 0, cacheMiss: 100, cacheWrite: 0 })
    assert.equal(attempt.isolationVerified, true)
    assert.equal(attempt.allInputMissesVerified, true)
    assert.equal(attempt.cacheVerification.verified, true)
    assert.equal(attempt.cacheVerification.observed, 'cold')
    assert.equal(attempt.latencyMs, 1)
    assert.deepEqual(attempt.cost, { currency: 'USD', micros: 7, source: 'synthetic' })
    assert.equal(attempt.costVerification.verified, true)
  }
})

test('warm priming persists its prefix and comparisons independently attribute cache reads', async t => {
  const server = await loopback(t, (request, index) => ({
    usage: index % 2 === 0 ? {
      input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 100,
    } : {
      input_tokens: 50, cache_read_input_tokens: 50, cache_creation_input_tokens: 0,
    },
  }))
  const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
  const plan = makePlan({ cache: 'warm' })
  const result = await run(plan, adapter)
  assert.equal(result.truncated, false)
  assert.equal(server.requests.length, 8)
  assert.equal(result.primingRecords.length, 4)
  for (const [index, record] of result.primingRecords.entries()) {
    const attempt = record.attempts[0]
    assert.equal(attempt.prefixPersisted, true)
    assert.equal(attempt.prefixAttributed, false)
    assert.deepEqual(attempt.usage, { input: 100, output: 10, cacheRead: 0, cacheMiss: 100, cacheWrite: 100 })
    assert.equal(attempt.cacheVerification.verified, true)
    assert.equal(server.requests[index * 2].body.user_id, server.requests[index * 2 + 1].body.user_id)
  }
  for (const record of result.records) {
    const attempt = record.attempts[0]
    assert.equal(attempt.prefixAttributed, true)
    assert.equal(attempt.prefixPersisted, false)
    assert.deepEqual(attempt.usage, { input: 100, output: 10, cacheRead: 50, cacheMiss: 50, cacheWrite: 0 })
    assert.equal(attempt.cacheVerification.verified, true)
    assert.equal(attempt.cacheVerification.observed, 'warm')
  }
})

test('warm prime persistence requires cacheWrite or an explicit response attestation', async t => {
  await t.test('pure cacheRead does not persist a prefix', async t => {
    const server = await loopback(t, () => ({
      usage: { input_tokens: 0, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 },
      cacheEvidence: { prefixPersisted: false },
    }))
    const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
    const result = await run(makePlan({ cache: 'warm' }), adapter)
    assert.equal(result.stopReason, 'cache-unverified')
    assert.equal(result.primingRecords[0].attempts[0].prefixPersisted, false)
    assert.equal(result.primingRecords[0].attempts[0].cacheVerification.reason, 'prefix-not-persisted')
    assert.equal(server.requests.length, 1)
  })

  await t.test('explicit persistence attestation supports a pure cacheRead prime', async t => {
    const server = await loopback(t, (request, index) => ({
      usage: index % 2 === 0 ?
        { input_tokens: 0, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 } :
        { input_tokens: 50, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
      ...(index % 2 === 0 ? { cacheEvidence: { prefixPersisted: true } } : {}),
    }))
    const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
    const result = await run(makePlan({ cache: 'warm' }), adapter)
    assert.equal(result.truncated, false)
    assert.equal(server.requests.length, 8)
    assert.ok(result.primingRecords.every(record => record.attempts[0].prefixPersisted))
    assert.ok(result.records.every(record => record.attempts[0].cacheVerification.verified))
  })
})

test('missing request fields and request tampering reject before dispatch', async t => {
  const cases = [
    ['user_id', context => { delete context.serializedRequest.cacheNamespace }],
    ['seed', context => { delete context.serializedRequest.seed }],
    ['output_config effort', context => { delete context.serializedRequest.effort }],
    ['max_tokens', context => { delete context.serializedRequest.maxOutputTokens }],
    ['tools', context => { delete context.serializedRequest.tools }],
    ['cache evidence', context => { delete context.cacheAttestation }],
    ['tampered request', context => {
      context.job.prompt += '\nTampered.'
      context.serializedRequest.prompt = context.job.prompt
    }],
  ]
  for (const [name, change] of cases) {
    await t.test(name, async t => {
      const server = await loopback(t)
      const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
      const plan = makePlan()
      await assert.rejects(runProspectivePlan(plan, {
        cacheAttestation: adapter.cacheAttestation,
        transport: context => {
          const changed = structuredClone(context)
          change(changed)
          return adapter.transport(changed)
        },
        now: () => 100,
      }))
      assert.equal(server.requests.length, 0)
    })
  }
})

test('missing or inconsistent provider evidence rejects after dispatch', async t => {
  const cases = [
    ['snapshot', { snapshot: null }],
    ['requested model cannot impersonate the snapshot', { snapshot: 'review-a' }],
    ['effective effort', { effectiveEffort: null }],
    ['conflicting effective effort', { effectiveEffort: 'high' }],
    ['usage', { usage: null }],
    ['cost receipt', { receipt: null }],
    ['cost response ID binding', { receipt: { responseId: 'msg-other' } }],
    ['cost request digest binding', { receipt: { requestDigest: '0'.repeat(64) } }],
    ['cache evidence', { cacheEvidence: null }],
    ['cache namespace binding', { cacheEvidence: { namespace: 'synthetic-cache/other' } }],
    ['cache response ID binding', { cacheEvidence: { responseId: 'msg-other' } }],
    ['cache request digest binding', { cacheEvidence: { requestDigest: '0'.repeat(64) } }],
  ]
  for (const [name, change] of cases) {
    await t.test(name, async t => {
      const server = await loopback(t, () => change)
      const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
      await assert.rejects(run(makePlan(), adapter))
      assert.equal(server.requests.length, 1)
    })
  }
})

test('SSE errors, tool activity, unknown events, and unsafe termination fail closed', async t => {
  const cases = [
    ['SSE error', { extraEvent: { type: 'error', error: { message: 'synthetic failure' } } }],
    ['error event with ping data', { extraEventName: 'error', extraEvent: { type: 'ping' } }],
    ['unknown event with ping data', { extraEventName: 'provider_unknown', extraEvent: { type: 'ping' } }],
    ['tool envelope mismatch', {
      extraEventName: 'content_block_start',
      extraEvent: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
    }],
    ['tool_use block', {
      contentBlockStart: {
        type: 'content_block_start', index: 0,
        content_block: { type: 'tool_use', id: 'tool-1', name: 'read', input: {} },
      },
    }],
    ['tool input delta', {
      extraEvent: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
    }],
    ['tool stop', { stopReason: 'tool_use' }],
    ['truncated stop', { stopReason: 'max_tokens' }],
    ['unknown event', { extraEvent: { type: 'provider_unknown', detail: {} } }],
  ]
  for (const [name, change] of cases) {
    await t.test(name, async t => {
      const server = await loopback(t, () => change)
      const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
      await assert.rejects(run(makePlan(), adapter))
      assert.equal(server.requests.length, 1)
    })
  }
})

test('warm comparison attribution rejects a foreign prime or prefix', async t => {
  const cases = [
    ['prime response ID', { cacheEvidence: { primeResponseId: 'msg-foreign' } }],
    ['prefix digest', { cacheEvidence: { prefixDigest: '0'.repeat(64) } }],
  ]
  for (const [name, comparisonChange] of cases) {
    await t.test(name, async t => {
      const server = await loopback(t, (request, index) => ({
        usage: index % 2 === 0 ?
          { input_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 } :
          { input_tokens: 50, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
        ...(index % 2 === 1 ? comparisonChange : {}),
      }))
      const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
      await assert.rejects(run(makePlan({ cache: 'warm' }), adapter))
      assert.equal(server.requests.length, 2)
    })
  }
})

test('malformed review JSON retains first-attempt evidence and retries once', async t => {
  const malformed = '{"status":"HOLD","findings":[],"synthetic_tool":"edit-file",'
  const server = await loopback(t, (request, index) => index === 0 ? { responseText: malformed } : {})
  const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
  const result = await run(makePlan(), adapter)
  assert.equal(result.truncated, false)
  assert.equal(server.requests.length, 5)
  const [invalid, retry] = result.records[0].attempts
  assert.equal(result.records[0].attempts.length, 2)
  assert.equal(invalid.outcome, 'completed')
  assert.equal(invalid.response, malformed)
  assert.match(invalid.response, /synthetic_tool.*edit-file/)
  assert.deepEqual(invalid.usage, { input: 100, output: 10, cacheRead: 0, cacheMiss: 100, cacheWrite: 0 })
  assert.deepEqual(invalid.cost, { currency: 'USD', micros: 7, source: 'synthetic' })
  assert.equal(invalid.costVerification.verified, true)
  assert.equal(retry.retryReason, 'schema-invalid')
  assert.equal(retry.response.status, 'HOLD')
  assert.equal(retry.costVerification.verified, true)
})

test('duplicate provider IDs fail in the adapter and remain independently rejected by the driver', async t => {
  await t.test('adapter state', async t => {
    const server = await loopback(t, () => ({ id: 'msg-duplicate' }))
    const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
    await assert.rejects(run(makePlan(), adapter), /Duplicate Messages provider response ID/)
    assert.equal(server.requests.length, 2)
  })

  await t.test('driver state', async t => {
    const server = await loopback(t, () => ({ id: 'msg-duplicate' }))
    const options = { url: server.url, now: () => 100 }
    const adapter = createProspectiveMessagesAdapter(options)
    const result = await runProspectivePlan(makePlan(), {
      cacheAttestation: adapter.cacheAttestation,
      transport: context => createProspectiveMessagesAdapter(options).transport(context),
      now: () => 100,
    })
    assert.equal(result.stopReason, 'identity-mismatch')
    assert.equal(result.truncated, true)
    assert.deepEqual(result.records.map(record => record.attempts.length), [1, 1, 0, 0])
    assert.equal(server.requests.length, 2)
  })
})

test('real evidence retains the driver hard stop with zero cache or HTTP dispatch', async t => {
  const server = await loopback(t)
  const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
  let attestations = 0
  const result = await runProspectivePlan(makePlan({ evidenceKind: 'real' }), {
    cacheAttestation: context => {
      attestations++
      return adapter.cacheAttestation(context)
    },
    transport: adapter.transport,
    now: () => 100,
  })
  assert.equal(result.stopReason, 'real-adapter-unavailable')
  assert.equal(result.truncated, true)
  assert.equal(attestations, 0)
  assert.equal(server.requests.length, 0)
  assert.ok(result.records.every(record => record.attempts.length === 0))
})

test('direct real-plan adapter calls reject before cache or HTTP dispatch', async t => {
  const server = await loopback(t)
  const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
  const context = directContext(makePlan({ evidenceKind: 'real' }))
  await assert.rejects(adapter.cacheAttestation(context))
  await assert.rejects(adapter.transport(context))
  assert.equal(server.requests.length, 0)
})

test('HTTP failures, exact MIME checks, and redirects cancel cleanly without a followed request', async t => {
  const changes = [
    { status: 500 },
    { contentType: 'text/event-streaming' },
    { redirectTo: '/followed' },
  ]
  const server = await loopback(t, (request, index) => changes[index] ?? {})
  const adapter = createProspectiveMessagesAdapter({ url: server.url, now: () => 100 })
  for (const [index] of changes.entries()) {
    await assert.rejects(run(makePlan(), adapter))
    assert.equal(server.requests.length, index + 1)
  }
  const result = await run(makePlan(), adapter)
  assert.equal(result.truncated, false)
  assert.equal(server.requests.length, 7)
  assert.ok(server.requests.every(request => request.url !== '/followed'))
})

test('adapter URLs cannot name credentials, external hosts, HTTPS, or redirects', () => {
  for (const url of [
    'https://127.0.0.1:443/v1/messages',
    'http://localhost:8080/v1/messages',
    'http://example.com/v1/messages',
    'http://user:password@127.0.0.1:8080/v1/messages',
    'http://127.0.0.1/v1/messages',
  ]) {
    assert.throws(() => createProspectiveMessagesAdapter({ url }), /127\.0\.0\.1/)
  }
})
