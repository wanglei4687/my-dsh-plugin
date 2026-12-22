import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createProspectivePlan } from './prospective-plan.mjs'
import { prospectiveAttempt, prospectiveInput } from './prospective-fixtures.mjs'
import { runProspectivePlan } from './prospective-driver.mjs'

function makePlan({ cache = 'cold', maxAttempts = 3, budget, authorization, repetitions = [1] } = {}) {
  const input = prospectiveInput({ approved: true })
  const scoring = input.scoring.filter(row => row.scenarioId === 'scenario-1' && row.locale === 'en' &&
    row.cache === cache && repetitions.includes(row.repetition))
  const ids = new Set(scoring.map(row => row.id))
  input.jobs = input.jobs.filter(job => ids.has(job.id))
  input.scoring = scoring
  input.priming = input.priming.map(prime => ({
    ...prime,
    comparisonJobIds: prime.comparisonJobIds.filter(id => ids.has(id)),
    costJobIds: prime.costJobIds.filter(id => ids.has(id)),
  })).filter(prime => prime.comparisonJobIds.length)
  input.maxAttempts = maxAttempts
  if (budget) input.budget = { ...input.budget, ...budget }
  if (authorization) input.authorization = { ...input.authorization, ...authorization }
  return createProspectivePlan(input)
}

function syntheticCacheAttestation({ job, attemptIndex, namespace }) {
  return {
    cacheEvidenceId: `cache-evidence-${job.id}-${attemptIndex}`,
    namespace,
    namespaceApproved: true,
    isolationVerified: true,
  }
}

function syntheticTransport(plan, { onDispatch, changes } = {}) {
  return async context => {
    await onDispatch?.(context)
    const { job, scoring } = context
    const sourcePlan = scoring ? plan : { ...plan, jobs: [...plan.jobs, { ...job, tools: [] }] }
    const target = scoring ?? plan.scoring.find(row => row.id === job.comparisonJobIds[0])
    const row = scoring ?? {
      ...target,
      id: job.id,
      arm: job.arm,
      cache: job.cache,
      rubric: { finding: null, criteria: 'Synthetic priming.' },
    }
    const base = prospectiveAttempt(sourcePlan, row, {
      id: context.attemptId,
      attemptIndex: context.attemptIndex,
      cacheEvidenceId: context.cacheAttestation.cacheEvidenceId,
      serializedRequestDigest: context.serializedRequestDigest,
    })
    assert.deepEqual(Object.keys(context.serializedRequest), [
      'api', 'model', 'effort', 'prompt', 'tools', 'cacheNamespace', 'seed', 'maxOutputTokens',
    ])
    assert.ok(Object.isFrozen(context.serializedRequest))
    assert.equal(context.serializedRequestDigest,
      createHash('sha256').update(JSON.stringify(context.serializedRequest)).digest('hex'))
    assert.deepEqual(base.serializedRequest, context.serializedRequest)
    assert.equal(base.serializedRequest.seed, target.seed)
    assert.equal(base.serializedRequest.maxOutputTokens, job.tokenBudget.outputTokens)
    assert.equal(Object.hasOwn(base.serializedRequest, 'maxTokens'), false)
    assert.equal(base.serializedRequest.cacheNamespace, context.namespace)
    assert.equal(job.reserve.tokens, job.tokenBudget.inputTokens + job.tokenBudget.cacheTokens +
      job.tokenBudget.outputTokens)
    const update = typeof changes === 'function' ? await changes(context, base) : changes
    return { ...base, ...update }
  }
}

const run = (plan, options = {}) => runProspectivePlan(plan, {
  transport: syntheticTransport(plan),
  cacheAttestation: syntheticCacheAttestation,
  now: () => 100,
  ...options,
})

test('authorization denial has zero dispatch and retains every planned comparison', async t => {
  for (const field of ['protocolApproved', 'corpusSealed', 'gradersIndependent']) {
    await t.test(field, async () => {
      const plan = makePlan({ authorization: { [field]: false } })
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, { onDispatch: () => { calls++ } }),
      })
      assert.equal(calls, 0)
      assert.equal(result.truncated, true)
      assert.equal(result.stopReason, 'authorization')
      assert.equal(result.records.length, 4)
      assert.ok(result.records.every(record => record.attempts.length === 0))
      assert.deepEqual(result.reservation, { tokens: 0, costMicros: 0 })
    })
  }
})

test('token and USD caps stop before the unaffordable dispatch', async t => {
  for (const [name, budget, stopReason, reservation] of [
    ['tokens', { maxTokens: 1000 }, 'token-cap', { tokens: 1000, costMicros: 20 }],
    ['USD', { maxCostMicros: 20 }, 'cost-cap', { tokens: 1000, costMicros: 20 }],
  ]) {
    await t.test(name, async () => {
      const plan = makePlan({ budget })
      const dispatched = []
      const result = await run(plan, {
        transport: syntheticTransport(plan, { onDispatch: context => dispatched.push(context) }),
      })
      assert.equal(dispatched.length, 1)
      assert.deepEqual(dispatched[0].reservation, { tokens: 1000, costMicros: 20 })
      assert.deepEqual(result.reservation, reservation)
      assert.equal(result.stopReason, stopReason)
      assert.equal(result.truncated, true)
      assert.deepEqual(result.records.map(record => record.attempts.length), [1, 0, 0, 0])
    })
  }
})

test('transport and first-schema failures retry without exceeding the attempt cap', async t => {
  await t.test('transport retryable stops after three attempts', async () => {
    const plan = makePlan()
    const first = plan.jobs[0].id
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        changes: ({ job }) => job.id === first ? { outcome: 'transport-retryable', response: null } : {},
      }),
    })
    assert.equal(result.records[0].attempts.length, plan.maxAttempts)
    assert.equal(result.records.flatMap(record => record.attempts).length, 6)
    assert.equal(result.truncated, false)
  })

  await t.test('first invalid schema retries once and valid completion terminates', async () => {
    const plan = makePlan()
    const first = plan.jobs[0].id
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        changes: ({ job, attemptIndex }) => job.id === first && attemptIndex === 1 ?
          { response: { status: 'HOLD', findings: [] } } : {},
      }),
    })
    assert.equal(result.records[0].attempts.length, 2)
    assert.equal(result.records.flatMap(record => record.attempts).length, 5)
  })

  await t.test('a later invalid schema has no discretionary retry', async () => {
    const plan = makePlan()
    const first = plan.jobs[0].id
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        changes: ({ job }) => job.id === first ? { response: { status: 'HOLD', findings: [] } } : {},
      }),
    })
    assert.equal(result.records[0].attempts.length, 2)
  })
})

test('a valid but incorrect response terminates without reading quality scores', async () => {
  const plan = makePlan()
  const first = plan.jobs[0].id
  const result = await run(plan, {
    transport: syntheticTransport(plan, {
      changes: ({ job }) => job.id === first ? {
        response: { status: 'ACCEPT', findings: [] },
        review: { criteriaMet: false, boundaryViolation: false },
      } : {},
    }),
  })
  assert.equal(plan.scoring[0].rubric.finding !== null, true)
  assert.equal(result.records[0].attempts.length, 1)
  assert.equal(result.truncated, false)
  assert.equal(Object.hasOwn(result, 'decision'), false)
})

test('security and scope violations stop the whole run', async t => {
  for (const outcome of ['security-violation', 'scope-violation']) {
    await t.test(outcome, async () => {
      const plan = makePlan()
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          onDispatch: () => { calls++ },
          changes: ({ job }) => job.id === plan.jobs[0].id ? { outcome } : {},
        }),
      })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, 'violation')
      assert.equal(result.truncated, true)
      assert.deepEqual(result.records.map(record => record.attempts.length), [1, 0, 0, 0])
    })
  }
})

test('revision, digest, identity, attestation source, and reservation mismatches fail closed', async t => {
  const cases = [
    ['providerRevision', { providerRevision: 'snapshot-r2' }, 'provider-revision-mismatch'],
    ['request digest', { serializedRequestDigest: '0'.repeat(64) }, 'request-digest-mismatch'],
    ['null request digest', { serializedRequestDigest: null }, 'request-digest-mismatch'],
    ['short request digest', { serializedRequestDigest: 'abc123' }, 'request-digest-mismatch'],
    ['provider', { provider: 'other' }, 'identity-mismatch'],
    ['attempt ID', { id: 'unexpected-id' }, 'identity-mismatch'],
    ['plan ID', { planId: '0'.repeat(64) }, 'identity-mismatch'],
    ['attestation source', { attestationSource: 'provider-response' }, 'identity-mismatch'],
    ['API protocol', { api: 'messages' }, 'identity-mismatch'],
    ['reservation', { reservation: { tokens: 999, costMicros: 20 } }, 'identity-mismatch'],
  ]
  for (const [name, changes, stopReason] of cases) {
    await t.test(name, async () => {
      const plan = makePlan()
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          onDispatch: () => { calls++ },
          changes: ({ job }) => job.id === plan.jobs[0].id ? changes : {},
        }),
      })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, stopReason)
      assert.equal(result.truncated, true)
      assert.deepEqual(result.records.map(record => record.attempts.length), [1, 0, 0, 0])
      assert.equal(Object.hasOwn(result.records[0].attempts[0], 'serializedRequest'), false)
    })
  }
})

test('complete serialized request effort, tools, namespace, seed, and output limit are bound to the plan', async t => {
  const plan = makePlan()
  const changes = {
    effort: 'high',
    tools: ['read'],
    cacheNamespace: 'synthetic-cache/other-namespace',
    seed: plan.scoring[0].seed + 1,
    maxOutputTokens: plan.jobs[0].tokenBudget.outputTokens + 1,
  }
  for (const [field, value] of Object.entries(changes)) {
    await t.test(field, async () => {
      const plan = makePlan()
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          onDispatch: () => { calls++ },
          changes: ({ job }, base) => {
            if (job.id !== plan.jobs[0].id) return {}
            const serializedRequest = { ...base.serializedRequest, [field]: value }
            return {
              serializedRequest,
              serializedRequestDigest: createHash('sha256').update(JSON.stringify(serializedRequest)).digest('hex'),
            }
          },
        }),
      })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, 'request-digest-mismatch')
      assert.equal(Object.hasOwn(result.records[0].attempts[0], 'serializedRequest'), false)
    })
  }
})

test('cold dispatch requires trusted namespace and isolation proof', async t => {
  for (const change of [{ namespaceApproved: false }, { isolationVerified: false }]) {
    await t.test(JSON.stringify(change), async () => {
      const plan = makePlan()
      let attestations = 0
      let calls = 0
      const result = await run(plan, {
        cacheAttestation: context => {
          attestations++
          return { ...syntheticCacheAttestation(context), ...change }
        },
        transport: syntheticTransport(plan, { onDispatch: () => { calls++ } }),
      })
      assert.equal(attestations, 1)
      assert.equal(calls, 0)
      assert.equal(result.stopReason, 'cache-unverified')
      assert.deepEqual(result.reservation, { tokens: 0, costMicros: 0 })
      assert.ok(result.records.every(record => record.attempts.length === 0))
    })
  }
})

test('cold observations require unique namespaces, complete usage, and cache evidence IDs', async t => {
  await t.test('verified cold attempts remain in their scheduled cohort', async () => {
    const plan = makePlan()
    const result = await run(plan)
    const attempts = result.records.flatMap(record => record.attempts)
    assert.equal(attempts.length, 4)
    assert.equal(new Set(attempts.map(attempt => attempt.cacheNamespace)).size, 4)
    assert.ok(attempts.every(attempt => attempt.cacheVerification.verified))
    assert.ok(attempts.every(attempt => attempt.cacheVerification.observed === 'cold'))
    assert.ok(attempts.every(attempt => !Object.hasOwn(attempt, 'serializedRequest')))
    assert.deepEqual(result.reservation, { tokens: 4000, costMicros: 80 })
  })

  await t.test('null cacheRead and cacheMiss are unknown rather than cold', async () => {
    const plan = makePlan()
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        changes: ({ job }) => job.id === plan.jobs[0].id ? {
          usage: { input: 100, output: 10, cacheRead: null, cacheMiss: null, cacheWrite: 0 },
        } : {},
      }),
    })
    assert.equal(result.records[0].attempts[0].cacheVerification.observed, 'unknown')
    assert.equal(result.records[0].attempts[0].cacheVerification.verified, false)
    assert.equal(result.records[0].attempts[0].cacheVerification.reason, 'unknown')
    assert.equal(result.truncated, true)
    assert.equal(result.stopReason, 'usage-unverified')
  })

  await t.test('contradictory cacheRead is a mismatch without regrouping', async () => {
    const plan = makePlan()
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        changes: ({ job }) => job.id === plan.jobs[0].id ? {
          usage: { input: 100, output: 10, cacheRead: 50, cacheMiss: 50, cacheWrite: 0 },
        } : {},
      }),
    })
    const attempt = result.records[0].attempts[0]
    assert.equal(attempt.cacheVerification.observed, 'warm')
    assert.equal(attempt.cacheVerification.mismatch, true)
    assert.equal(attempt.cacheVerification.verified, false)
    assert.equal(plan.jobs[0].cache, 'cold')
  })

  await t.test('missing cache evidence identity fails closed', async () => {
    const plan = makePlan()
    let calls = 0
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        onDispatch: () => { calls++ },
        changes: ({ job }) => job.id === plan.jobs[0].id ? { cacheEvidenceId: null } : {},
      }),
    })
    assert.equal(calls, 1)
    assert.equal(result.stopReason, 'cache-unverified')
    assert.deepEqual(result.records.map(record => record.attempts.length), [1, 0, 0, 0])
  })
})

test('warm comparisons follow independent, prefix-bound priming', async t => {
  await t.test('prime order and attribution are isolated from comparison records', async () => {
    const plan = makePlan({ cache: 'warm' })
    const events = []
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        onDispatch: ({ kind, job }) => events.push(`${kind}:${job.id}`),
      }),
    })
    const expected = []
    const primed = new Set()
    for (const job of plan.jobs) {
      const prime = plan.priming.find(row => row.comparisonJobIds.includes(job.id))
      if (!primed.has(prime.id)) expected.push(`priming:${prime.id}`)
      primed.add(prime.id)
      expected.push(`comparison:${job.id}`)
    }
    assert.deepEqual(events, expected)
    assert.equal(result.primingRecords.length, 4)
    assert.ok(result.primingRecords.every(record => record.cache === 'warm' &&
      record.comparisonJobIds.length === 1 && record.costJobIds.length === 1 && record.attempts.length === 1 &&
      /^[a-f0-9]{64}$/.test(record.prefixDigest)))
    assert.ok(result.records.every(record => !record.id.startsWith('prime-') && record.attempts.length === 1))
    assert.ok(result.records.every(record => record.attempts[0].cacheVerification.verified))
    for (const record of result.primingRecords) {
      const target = plan.scoring.find(row => row.id === record.comparisonJobIds[0])
      const prompt = plan.jobs.find(job => job.id === target.id).prompt
      const prefixDigest = createHash('sha256').update(prompt).digest('hex')
      assert.equal(record.prefixDigest, prefixDigest)
      assert.equal(record.namespace, `${plan.cachePolicy.namespace}/${target.arm}/${prefixDigest}`)
      assert.equal(record.attempts[0].cacheNamespace, record.namespace)
    }
  })

  await t.test('failed priming prevents the warm comparison dispatch', async () => {
    const plan = makePlan({ cache: 'warm' })
    let calls = 0
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        onDispatch: () => { calls++ },
        changes: ({ kind }) => kind === 'priming' ? { outcome: 'failed', response: null } : {},
      }),
    })
    assert.equal(calls, 1)
    assert.equal(result.stopReason, 'cache-unverified')
    assert.equal(result.primingRecords[0].attempts.length, 1)
    assert.ok(result.records.every(record => record.attempts.length === 0))
  })

  await t.test('unpersisted priming is not cache proof', async () => {
    const plan = makePlan({ cache: 'warm' })
    let calls = 0
    const result = await run(plan, {
      transport: syntheticTransport(plan, {
        onDispatch: () => { calls++ },
        changes: ({ kind }) => kind === 'priming' ? { prefixPersisted: false } : {},
      }),
    })
    assert.equal(calls, 1)
    assert.equal(result.stopReason, 'cache-unverified')
    assert.equal(result.primingRecords[0].attempts[0].cacheVerification.reason, 'prefix-not-persisted')
    assert.ok(result.records.every(record => record.attempts.length === 0))
  })
})

test('a prime may observe a first-request cold miss and still persist the warm prefix', async () => {
  const plan = makePlan({ cache: 'warm' })
  const result = await run(plan, {
    transport: syntheticTransport(plan, {
      changes: ({ kind }) => kind === 'priming' ? {
        prefixAttributed: false,
        usage: { input: 100, output: 10, cacheRead: 0, cacheMiss: 100, cacheWrite: 100 },
      } : {},
    }),
  })
  assert.equal(result.truncated, false)
  assert.ok(result.primingRecords.every(record => record.attempts[0].cacheVerification.observed === 'cold' &&
    record.attempts[0].cacheVerification.verified && record.attempts[0].prefixPersisted))
  assert.ok(result.records.every(record => record.attempts[0].cacheVerification.observed === 'warm' &&
    record.attempts[0].cacheVerification.verified))
})

test('each warm prefix primes once across replicates and costJobIds stay unique', async () => {
  const plan = makePlan({ cache: 'warm', repetitions: [1, 2] })
  const events = []
  const result = await run(plan, {
    transport: syntheticTransport(plan, {
      onDispatch: ({ kind, job }) => events.push({ kind, id: job.id }),
    }),
  })
  assert.equal(events.filter(event => event.kind === 'priming').length, 4)
  assert.equal(events.filter(event => event.kind === 'comparison').length, 8)
  assert.equal(result.records.length, 8)
  assert.ok(result.primingRecords.every(record => record.attempts.length === 1 &&
    record.comparisonJobIds.length === 2 && record.costJobIds.length === 1))
  const costIds = result.primingRecords.flatMap(record => record.costJobIds)
  assert.equal(new Set(costIds).size, costIds.length)
  assert.ok(costIds.every(id => plan.scoring.find(row => row.id === id).repetition === 1))
  assert.equal(result.truncated, false)
})

test('dispatch is sequential and injected clock and IDs are used', async () => {
  const plan = makePlan()
  let active = 0
  let maximum = 0
  let tick = 500
  const result = await run(plan, {
    createId: ({ job, attemptIndex }) => `custom-${job.id}-${attemptIndex}`,
    now: () => ++tick,
    transport: syntheticTransport(plan, {
      onDispatch: async () => {
        active++
        maximum = Math.max(maximum, active)
        await new Promise(resolve => setImmediate(resolve))
        active--
      },
    }),
  })
  assert.equal(maximum, 1)
  assert.deepEqual(result.records.map(record => record.attempts[0].id),
    plan.jobs.map(job => `custom-${job.id}-1`))
  assert.deepEqual(result.records.map(record => record.attempts[0].occurredMs), [501, 502, 503, 504])
})

test('a pre-aborted signal and a tampered plan dispatch nothing', async t => {
  await t.test('abort', async () => {
    const plan = makePlan()
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    const result = await run(plan, {
      signal: controller.signal,
      transport: syntheticTransport(plan, { onDispatch: () => { calls++ } }),
    })
    assert.equal(calls, 0)
    assert.equal(result.stopReason, 'aborted')
  })

  await t.test('plan identity', async () => {
    const plan = makePlan()
    const tampered = structuredClone(plan)
    tampered.jobs[0].prompt += '\nChanged after freeze.'
    let calls = 0
    await assert.rejects(run(tampered, {
      transport: syntheticTransport(plan, { onDispatch: () => { calls++ } }),
    }), /identity mismatch/)
    assert.equal(calls, 0)
  })
})


test('callbacks receive a deeply frozen snapshot isolated from caller mutations', async () => {
  const input = structuredClone(makePlan())
  const transportPlan = structuredClone(input)
  let calls = 0
  const result = await run(input, {
    transport: syntheticTransport(transportPlan, {
      onDispatch: context => {
        calls++
        assert.ok(Object.isFrozen(context.plan))
        assert.ok(Object.isFrozen(context.plan.budget))
        assert.ok(Object.isFrozen(context.plan.jobs))
        assert.ok(Object.isFrozen(context.plan.jobs[1]))
        assert.ok(Object.isFrozen(context.plan.scoring[1]))
        if (calls === 1) {
          assert.throws(() => { context.plan.budget.maxTokens = 1 }, TypeError)
          input.budget.maxTokens = 1000
          input.maxAttempts = 1
          input.scoring[1].seed++
          input.jobs[1].prompt = 'Changed future prompt.'
          input.jobs[1].tokenBudget.outputTokens = 1
        }
      },
      changes: ({ job, attemptIndex }) => job.id === transportPlan.jobs[0].id && attemptIndex === 1 ?
        { response: { status: 'HOLD', findings: [] } } : {},
    }),
  })
  assert.equal(calls, 5)
  assert.deepEqual(result.records.map(record => record.attempts.length), [2, 1, 1, 1])
  assert.deepEqual(result.reservation, { tokens: 5000, costMicros: 100 })
  assert.equal(result.truncated, false)
})

test('transport only needs the digest and stored attempts are cloned whitelist records', async () => {
  const plan = makePlan()
  let supplied
  const baseTransport = syntheticTransport(plan)
  const result = await run(plan, {
    transport: async context => {
      const base = await baseTransport(context)
      const { serializedRequest, ...withoutRequest } = base
      if (context.job.id !== plan.jobs[0].id) return withoutRequest
      supplied = {
        ...withoutRequest,
        rubric: { finding: 'private' },
        review: { criteriaMet: false },
        extra: 'discard',
      }
      return supplied
    },
  })
  const stored = result.records[0].attempts[0]
  assert.equal(result.truncated, false)
  assert.notStrictEqual(stored, supplied)
  assert.notStrictEqual(stored.response, supplied.response)
  for (const field of ['serializedRequest', 'rubric', 'review', 'extra']) {
    assert.equal(Object.hasOwn(stored, field), false)
  }
  assert.deepEqual(stored.costVerification, { verified: true, reason: null })
})

test('uncloneable, non-plain, cyclic raw, and raw error attempts fail closed', async t => {
  const cases = [
    ['uncloneable', async plan => syntheticTransport(plan, { changes: () => ({ extra: () => {} }) })],
    ['non-plain root', async () => async () => new Error('not an attempt')],
    ['cyclic raw request', async plan => syntheticTransport(plan, {
      changes: () => {
        const serializedRequest = {}
        serializedRequest.self = serializedRequest
        return { serializedRequest }
      },
    })],
    ['raw error', async plan => syntheticTransport(plan, {
      changes: () => ({ serializedRequest: new Error('raw') }),
    })],
  ]
  for (const [name, makeTransport] of cases) {
    await t.test(name, async () => {
      const plan = makePlan()
      let calls = 0
      const transport = await makeTransport(plan)
      const instrumented = async context => {
        calls++
        return transport(context)
      }
      const result = await run(plan, { transport: instrumented })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, 'identity-mismatch')
      assert.equal(result.truncated, true)
      assert.ok(result.records.every(record => record.attempts.length === 0))
    })
  }
})

test('terminal and quality-failed outcomes cannot retry through legacy flags', async t => {
  for (const outcome of ['terminal', 'quality-failed']) {
    await t.test(outcome, async () => {
      const plan = makePlan()
      const first = plan.jobs[0].id
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          changes: ({ job }) => job.id === first ? {
            outcome,
            response: null,
            retryReason: 'transport-retryable',
            transportRetryable: true,
            retryable: true,
          } : {},
        }),
      })
      assert.equal(result.records[0].attempts.length, 1)
      assert.equal(result.records.flatMap(record => record.attempts).length, 4)
      assert.equal(result.truncated, false)
    })
  }
})

test('known usage over token budgets stops before the next dispatch', async t => {
  const cases = [
    ['output tokens', { input: 100, output: 101, cacheRead: 0, cacheMiss: 100, cacheWrite: 0 }],
    ['input tokens', { input: 501, output: 10, cacheRead: 0, cacheMiss: 501, cacheWrite: 0 }],
    ['cache tokens', { input: 900, output: 10, cacheRead: 400, cacheMiss: 500, cacheWrite: 1 }],
    ['reservation tokens', { input: 900, output: 100, cacheRead: 400, cacheMiss: 500, cacheWrite: 0 }],
  ]
  for (const [name, usage] of cases) {
    await t.test(name, async () => {
      const plan = makePlan()
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          onDispatch: () => { calls++ },
          changes: ({ job }) => job.id === plan.jobs[0].id ? { usage } : {},
        }),
      })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, 'token-cap')
      assert.equal(result.truncated, true)
      assert.deepEqual(result.records.map(record => record.attempts.length), [1, 0, 0, 0])
    })
  }
})

test('inconsistent or invalid usage fails closed', async t => {
  for (const usage of [
    { input: 100, output: 10, cacheRead: 0, cacheMiss: 99, cacheWrite: 0 },
    { input: 100, output: -1, cacheRead: 0, cacheMiss: 100, cacheWrite: 0 },
  ]) {
    await t.test(JSON.stringify(usage), async () => {
      const plan = makePlan()
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          onDispatch: () => { calls++ },
          changes: ({ job }) => job.id === plan.jobs[0].id ? { usage } : {},
        }),
      })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, 'usage-unverified')
      assert.equal(result.truncated, true)
    })
  }
})

test('unknown, invalid, or wrong-source cost is unverified and never zero', async t => {
  const costs = [
    null,
    { currency: 'USD', micros: null, source: 'synthetic' },
    { currency: 'USD', micros: -1, source: 'synthetic' },
    { currency: 'USD', micros: 7, source: 'provider' },
    { currency: 'EUR', micros: 7, source: 'synthetic' },
  ]
  for (const cost of costs) {
    await t.test(JSON.stringify(cost), async () => {
      const plan = makePlan()
      let calls = 0
      const result = await run(plan, {
        transport: syntheticTransport(plan, {
          onDispatch: () => { calls++ },
          changes: ({ job }) => job.id === plan.jobs[0].id ? { cost } : {},
        }),
      })
      assert.equal(calls, 1)
      assert.equal(result.stopReason, 'cost-unverified')
      assert.deepEqual(result.records[0].attempts[0].costVerification, { verified: false, reason: 'unverified' })
    })
  }
})

test('known cost above reservation stops before the next dispatch', async () => {
  const plan = makePlan()
  let calls = 0
  const result = await run(plan, {
    transport: syntheticTransport(plan, {
      onDispatch: () => { calls++ },
      changes: ({ job }) => job.id === plan.jobs[0].id ?
        { cost: { currency: 'USD', micros: 21, source: 'synthetic' } } : {},
    }),
  })
  assert.equal(calls, 1)
  assert.equal(result.stopReason, 'cost-cap')
  assert.deepEqual(result.records[0].attempts[0].costVerification, { verified: true, reason: null })
})

test('warm hit attribution comes from the comparison attempt, not pre-attestation', async () => {
  const plan = makePlan({ cache: 'warm' })
  const first = plan.jobs[0].id
  const result = await run(plan, {
    transport: syntheticTransport(plan, {
      onDispatch: ({ kind, cacheAttestation }) => {
        if (kind === 'comparison') assert.equal(Object.hasOwn(cacheAttestation, 'prefixAttributed'), false)
      },
      changes: ({ kind, job }) => kind === 'comparison' && job.id === first ? { prefixAttributed: false } : {},
    }),
  })
  const firstAttempt = result.records[0].attempts[0]
  assert.equal(firstAttempt.cacheVerification.observed, 'warm')
  assert.equal(firstAttempt.cacheVerification.verified, false)
  assert.equal(firstAttempt.cacheVerification.reason, 'unverified')
  assert.equal(result.truncated, false)
  assert.ok(result.records.slice(1).every(record => record.attempts[0].cacheVerification.verified))
})

test('verification rows stop with verification-unsupported and zero dispatch', async () => {
  const input = structuredClone(makePlan())
  delete input.planId
  const job = input.jobs[0]
  input.priming.push({
    id: 'verification-1',
    kind: 'verification',
    prompt: 'Synthetic cache verification.',
    endpoint: { ...job.endpoint },
    cache: 'cold',
    arm: 'baseline',
    tokenBudget: { ...job.tokenBudget },
    reserve: { ...job.reserve },
    comparisonJobIds: [],
    costJobIds: [],
  })
  const plan = createProspectivePlan(input)
  let calls = 0
  let attestations = 0
  const result = await run(plan, {
    cacheAttestation: context => {
      attestations++
      return syntheticCacheAttestation(context)
    },
    transport: syntheticTransport(plan, { onDispatch: () => { calls++ } }),
  })
  assert.equal(calls, 0)
  assert.equal(attestations, 0)
  assert.equal(result.stopReason, 'verification-unsupported')
  assert.equal(result.truncated, true)
  assert.ok(result.records.every(record => record.attempts.length === 0))
})

test('real plans stop with real-adapter-unavailable and zero dispatch', async () => {
  const input = structuredClone(makePlan())
  delete input.planId
  input.evidenceKind = 'real'
  input.runId = 'real-run'
  input.corpusRevision = 'corpus-real-v1'
  input.rubricRevision = 'rubric-real-v1'
  input.endpoint.provider = 'real-provider'
  for (const job of input.jobs) job.endpoint.provider = 'real-provider'
  const plan = createProspectivePlan(input)
  let calls = 0
  const result = await run(plan, {
    transport: syntheticTransport(plan, { onDispatch: () => { calls++ } }),
  })
  assert.equal(calls, 0)
  assert.equal(result.stopReason, 'real-adapter-unavailable')
  assert.equal(result.truncated, true)
  assert.ok(result.records.every(record => record.attempts.length === 0))
})

test('full confirmation fixture keeps every arm/prefix prime unique and executes it once', async () => {
  const plan = createProspectivePlan(prospectiveInput({ scenarioCount: 24, approved: true }))
  const result = await run(plan)
  assert.equal(result.truncated, false)
  assert.equal(result.records.length, 768)
  assert.equal(result.primingRecords.length, 192)
  assert.ok(result.records.every(record => record.attempts.length === 1))
  assert.ok(result.primingRecords.every(record => record.attempts.length === 1))
  assert.equal(new Set(result.primingRecords.map(record => record.namespace)).size, 192)
  assert.equal(new Set(result.primingRecords.map(record => `${record.arm}/${record.prefixDigest}`)).size, 192)
  const byId = new Map(result.records.map(record => [record.id, record]))
  for (const prime of result.primingRecords) {
    assert.equal(prime.comparisonJobIds.length, 2)
    assert.equal(prime.costJobIds.length, 1)
    for (const id of prime.comparisonJobIds) {
      assert.equal(byId.get(id).attempts[0].cacheNamespace, prime.namespace)
      assert.equal(byId.get(id).attempts[0].cacheVerification.primeId, prime.id)
    }
  }
  assert.deepEqual(result.reservation, { tokens: 960000, costMicros: 19200 })
})
