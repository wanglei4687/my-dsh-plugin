import test from 'node:test'
import assert from 'node:assert/strict'
import { agentEvidenceKey, classify, selectV2 } from '../intelligent-routing.js'
import { validateAgentConfig } from '../agent-policy.js'

const now = 2_000_000_000_000
const profile = classify({ task: 'review', summary: 'Review deployment' })
const native = {
  provider: 'local', model: 'native', tier: 'frontier', revision: 'r1',
  capabilities: { review: 90, reasoning: 90, coding: 90, context: 90 },
  pricing: { input: 1, output: 1 },
}
const codex = {
  agentId: 'codex', runtime: 'codex', providerId: 'codex-provider', provider: 'codex-native',
  model: 'shared', revision: 'a1', scores: { review: 95, reasoning: 90, coding: 90, context: 90 },
  contextReuse: null,
}
const acp = { ...codex, agentId: 'kimi-code', runtime: 'acp', providerId: 'kimi-acp', provider: 'kimi-native' }
const key = agentEvidenceKey
const facts = () => ({ endpoints: {}, feedback: {}, previous: null, agentEndpoints: {}, agentFeedback: {} })
const request = { task: 'review', tokens: 1000, outputTokens: 100 }

test('selectV2 keeps native route identity and returns external agentRoute only as a proposal', () => {
  const out = selectV2([native, codex], request, profile, facts(), {}, now)
  assert.equal(out.agentRoute.agentId, 'codex')
  assert.equal(out.agentRoute.model, 'shared')
  assert.equal(out.agentRoute.revision, 'a1')
  assert.equal(out.route, null)
  assert.equal(out.ranking.find(row => row.agentId === 'codex').costUsd, null)
  assert.equal(out.ranking.find(row => row.agentId === 'codex').coverage > 0, true)
  const legacy = selectV2([native], request, profile, facts(), {}, now)
  assert.deepEqual(legacy.route, { provider: 'local', model: 'native' })
  assert.equal(Object.hasOwn(legacy, 'agentRoute'), false)
  assert.equal(Object.hasOwn(legacy, 'costComparable'), false)
})

test('feedback is isolated by agentId, runtime, model, revision and task', () => {
  const evidence = facts()
  evidence.agentFeedback[key(codex)] = [{ verdict: 'accepted', at: now, revision: 'a1', task: 'review' }]
  const out = selectV2([codex, acp], request, profile, evidence, { learning: true, minSamples: 1 }, now)
  const accepted = out.ranking.find(row => row.agentId === 'codex')
  const isolated = out.ranking.find(row => row.agentId === 'kimi-code')
  assert.equal(accepted.samples, 1)
  assert.equal(accepted.learned, true)
  assert.equal(isolated.samples, 0)
  assert.equal(isolated.learned, false)
  const otherRevision = facts()
  otherRevision.agentFeedback[key(codex)] = [{ verdict: 'accepted', at: now, revision: 'old', task: 'review' }]
  assert.equal(selectV2([codex], request, profile, otherRevision, { learning: true, minSamples: 1 }, now)
    .ranking[0].samples, 0)
  const otherTask = facts()
  otherTask.agentFeedback[key(codex)] = [{ verdict: 'accepted', at: now, revision: 'a1', task: 'edit' }]
  assert.equal(selectV2([codex], request, profile, otherTask, { learning: true, minSamples: 1 }, now)
    .ranking[0].samples, 0)
})

test('Agent evidence keys cannot collide across delimiter-bearing identities', () => {
  const first = { ...codex, agentId: 'a', runtime: 'codex', model: 'b:acp:c' }
  const second = { ...codex, agentId: 'a:codex:b', runtime: 'acp', model: 'c' }
  assert.notEqual(key(first), key(second))
  const evidence = facts()
  evidence.agentEndpoints[key(first)] = { calls: 4, ok: 4, latencyMs: 1000, evidence: 'observed' }
  evidence.agentFeedback[key(first)] = [{ verdict: 'accepted', at: now, revision: 'a1', task: 'review' }]
  const out = selectV2([first, second], request, profile, evidence, { learning: true, minSamples: 1 }, now)
  const matched = out.ranking.find(row => row.agentId === first.agentId)
  const isolated = out.ranking.find(row => row.agentId === second.agentId)
  assert.equal(matched.calls, 4)
  assert.equal(matched.samples, 1)
  assert.equal(matched.learned, true)
  assert.equal(isolated.calls, null)
  assert.equal(isolated.samples, 0)
  assert.equal(isolated.learned, false)
})

test('recent failure, latency and reliability reuse existing V2 component semantics', () => {
  const evidence = facts()
  evidence.agentEndpoints[key(codex)] = {
    calls: 4, ok: 2, latencyMs: 6000, failureAt: now - 1000, evidence: 'observed',
  }
  const out = selectV2([codex, acp], request, profile, evidence, { cooldownMs: 60000 }, now)
  const failed = out.ranking.find(row => row.agentId === 'codex')
  assert.deepEqual(failed.reasons, ['cooldown'])
  assert.equal(failed.components.latency, 100 / 3)
  assert.equal(failed.components.reliability, 50)
  assert.equal(failed.calls, 4)
  assert.equal(failed.latencyMs, 6000)
  assert.equal(failed.historyEvidence, 'observed')
  const recovered = selectV2([codex], request, profile, evidence, { cooldownMs: 500 }, now)
  assert.equal(recovered.ranking[0].reasons.includes('cooldown'), false)
  const unknown = out.ranking.find(row => row.agentId === 'kimi-code')
  assert.equal(unknown.calls, null)
  assert.equal(unknown.components.reliability, 50)
  assert.equal(unknown.latencyMs, null)
  assert.notEqual(unknown.calls, 0)
})

test('mixed token-priced and non-token candidates exclude and renormalize cost', () => {
  const out = selectV2([native, codex], request, profile, facts(), {}, now)
  assert.equal(out.costComparable, false)
  assert.equal(out.costEvidence, 'excluded-non-comparable')
  assert.equal(out.weights.cost, 0)
  assert.equal(Object.values(out.weights).reduce((sum, value) => sum + value, 0), 100)
  assert.equal(out.ranking.find(row => row.agentId === 'codex').costUsd, null)
  assert.equal(out.ranking.find(row => row.agentId === 'codex').costEvidence, 'unavailable')
  assert.equal(out.ranking.find(row => row.agentId === 'codex').costCoverage, 'unknown')
  const legacy = selectV2([native], request, profile, facts(), {}, now)
  assert.equal(legacy.ranking[0].costUsd > 0, true)
  assert.equal(legacy.weights.cost > 0, true)
})

test('context reuse preference requires explicit support and matching prior identity', () => {
  const previousAgent = { agentId: 'codex', runtime: 'codex', model: 'shared', revision: 'a1', task: 'review', verdict: 'accepted' }
  const run = contextReuse => {
    const evidence = { ...facts(), previousAgent }
    return selectV2([{ ...codex, contextReuse }], request, profile, evidence, {}, now).ranking[0]
  }
  assert.equal(run(true).components.preference, 75)
  assert.equal(run(false).components.preference, 50)
  assert.equal(run(null).components.preference, 50)
  assert.equal(run(true).contextReuse, true)
  assert.equal(run(null).contextReuse, null)
  const oldRevision = selectV2([{ ...codex, contextReuse: true }], request, profile,
    { ...facts(), previousAgent: { ...previousAgent, revision: 'old' } }, {}, now).ranking[0]
  assert.equal(oldRevision.components.preference, 50)
})


test('Agent scoring declarations are strict priors and stay separate from execution capabilities', () => {
  const agent = { id: 'codex', runtime: 'codex', enabled: true, providerId: 'codex', provider: 'codex-native',
    toolName: 'subagent_codex', revision: 'agent-a1', scores: { review: 90 }, capabilities: { tools: true } }
  validateAgentConfig({ routes: [], agents: [agent] })
  assert.throws(() => validateAgentConfig({ routes: [], agents: [{ ...agent, scores: { review: 101 } }] }), /scores/)
  assert.throws(() => validateAgentConfig({ routes: [], agents: [{ ...agent, scores: { unknown: 50 } }] }), /scores/)
  assert.throws(() => validateAgentConfig({ routes: [], agents: [{ ...agent, revision: 'bad\nrevision' }] }), /revision/)
  assert.throws(() => validateAgentConfig({ routes: [], agents: [{ id: 'dsh', runtime: 'native', scores: { review: 90 } }] }),
    /model routes/)
})
