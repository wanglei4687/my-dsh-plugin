import assert from 'node:assert/strict'
import test from 'node:test'
import { compilePromptRegistry, compileTaskRegistry, createPromptRegistry } from './registry.mjs'
import { createGenericTaskRegistry } from './task-templates.mjs'

const taskTypes = ['planning', 'implementation', 'review', 'debugging', 'verification', 'documentation', 'research', 'resume']
const categories = ['component-policy', 'task-template', 'role-template', 'output-contract', 'model-delta']
const canonicalEndpoint = { provider: 'synthetic', model: 'review-a', revision: 'r1', effort: 'low' }
const request = overrides => ({
  task: 'review', role: 'review', capabilities: [], endpoint: null,
  baseline: 'prompt-baseline-v1', evaluation: false, maxBytes: 4096, ...overrides,
})

test('source registry reuses all eight generic task templates and exposes exactly five categories', () => {
  const prompt = createPromptRegistry()
  const generic = createGenericTaskRegistry()
  assert.equal(prompt.revision, 'prompt-registry-v1')
  assert.deepEqual(new Set(prompt.artifacts.map(row => row.category)), new Set(categories))
  const artifacts = new Map(prompt.artifacts.map(row => [row.id, row]))
  const render = compileTaskRegistry(generic)
  for (const task of taskTypes) {
    const artifact = artifacts.get(`task-${task}`)
    assert.equal(artifact.applicability.task, task)
    assert.equal(artifact.version, `${task}-v1`)
    assert.equal(artifact.text, render({ task, maxBytes: 4096 }).contribution)
    assert.equal(artifact.fallback, 'baseline')
  }
  assert.deepEqual(prompt.artifacts.filter(row => row.category === 'role-template').map(row => row.applicability.role).sort(),
    ['debugging', 'implementation', 'lead', 'research', 'review', 'verification'])
})

test('composition is deterministic, deeply immutable and isolated from later source edits', () => {
  const registry = createPromptRegistry()
  const snapshot = structuredClone(registry)
  const render = compilePromptRegistry(registry)
  const input = request()
  const inputSnapshot = structuredClone(input)
  const first = render(input)
  assert.equal(first.decision, 'candidate')
  assert.deepEqual(registry, snapshot)
  assert.deepEqual(input, inputSnapshot)
  assert.deepEqual(render(request()), first)
  assert.equal(first.bytes, Buffer.byteLength(first.contribution, 'utf8'))
  assert.ok(first.bytes <= 4096)
  assert.ok(Object.isFrozen(first))
  assert.ok(Object.isFrozen(first.artifacts))
  assert.ok(Object.isFrozen(first.artifacts[0]))
  registry.artifacts.find(row => row.id === 'task-review').text = 'Changed'
  registry.artifacts.splice(0, registry.artifacts.length)
  assert.deepEqual(render(request()), first)
})

test('render order is fixed by category and then artifact id', () => {
  const registry = createPromptRegistry()
  const component = registry.artifacts.find(row => row.category === 'component-policy')
  registry.artifacts.push({
    ...structuredClone(component), id: 'a-component', version: 'a-component-v1', text: 'A component policy.',
  })
  const render = compilePromptRegistry(registry)
  const result = render(request())
  assert.deepEqual(result.artifacts.map(row => row.id), [
    'a-component', 'offline-composition', 'task-review', 'role-review', 'task-output',
  ])
  const positions = [
    'A component policy.',
    component.text,
    registry.artifacts.find(row => row.id === 'task-review').text,
    registry.artifacts.find(row => row.id === 'role-review').text,
    registry.artifacts.find(row => row.id === 'task-output').text,
  ].map(text => result.contribution.indexOf(text))
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b))
})

test('evaluation-only model deltas require evaluation mode and an exact canonical endpoint', () => {
  const render = compilePromptRegistry(createPromptRegistry())
  const ordinary = render(request({ endpoint: canonicalEndpoint }))
  assert.equal(ordinary.artifacts.some(row => row.category === 'model-delta'), false)
  const evaluated = render(request({ endpoint: canonicalEndpoint, evaluation: true }))
  assert.equal(evaluated.decision, 'candidate')
  assert.equal(evaluated.outputContract, ordinary.outputContract)
  assert.equal(evaluated.artifacts.at(-1).id, 'evaluation-delta')
  assert.ok(evaluated.contribution.endsWith(
    'Evaluation-only presentation delta: state each finding directly and concisely.'))
  for (const field of ['provider', 'model', 'revision', 'effort']) {
    const endpoint = { ...canonicalEndpoint, [field]: 'unknown' }
    assert.deepEqual(render(request({ endpoint, evaluation: true })), { decision: 'baseline', reason: 'binding' })
  }
  assert.deepEqual(render(request({ endpoint: null, evaluation: true })), { decision: 'baseline', reason: 'binding' })
  const registry = createPromptRegistry()
  const delta = registry.artifacts.find(row => row.category === 'model-delta')
  delta.outputContract = 'other-contract-v1'
  assert.throws(() => compilePromptRegistry(registry), /Incompatible/)
})

test('multiple endpoint-specific deltas select only the exact requested endpoint', () => {
  const registry = createPromptRegistry()
  const delta = registry.artifacts.find(row => row.category === 'model-delta')
  registry.artifacts.push({
    ...structuredClone(delta), id: 'evaluation-delta-b', version: 'evaluation-delta-b-v1',
    text: 'Evaluation-only alternate presentation.',
    applicability: { task: 'review', role: null, endpoint: { ...canonicalEndpoint, model: 'review-b' } },
  })
  const render = compilePromptRegistry(registry)
  for (const [model, id] of [['review-a', 'evaluation-delta'], ['review-b', 'evaluation-delta-b']]) {
    const result = render(request({ endpoint: { ...canonicalEndpoint, model }, evaluation: true }))
    assert.equal(result.decision, 'candidate')
    assert.equal(result.artifacts.filter(row => row.category === 'model-delta').length, 1)
    assert.equal(result.artifacts.at(-1).id, id)
  }
  for (const endpoint of [null, { ...canonicalEndpoint, model: 'unknown' }]) {
    assert.deepEqual(render(request({ endpoint, evaluation: true })), { decision: 'baseline', reason: 'binding' })
  }
})

test('unknown, inactive, incompatible and missing-capability selections return baseline only', () => {
  const cases = [
    [request({ task: 'unknown' }), 'unregistered'],
    [request({ role: 'unknown' }), 'unregistered'],
    [request(), 'capabilities'],
    [request({ baseline: 'other-baseline-v1' }), 'compatibility'],
  ]
  const registry = createPromptRegistry()
  registry.artifacts.find(row => row.id === 'task-review').requiredCapabilities = ['read']
  registry.artifacts.find(row => row.id === 'offline-composition').compatibleBaseline = 'other-baseline-v1'
  const render = compilePromptRegistry(registry)
  for (const [input, reason] of cases.slice(2)) {
    assert.deepEqual(render(input), { decision: 'baseline', reason })
  }
  const ordinary = compilePromptRegistry(createPromptRegistry())
  for (const [input, reason] of cases.slice(0, 2)) {
    assert.deepEqual(ordinary(input), { decision: 'baseline', reason })
  }
  const inactive = createPromptRegistry()
  inactive.artifacts.find(row => row.id === 'task-review').activation = 'inactive'
  assert.deepEqual(compilePromptRegistry(inactive)(request()), { decision: 'baseline', reason: 'activation' })
})

test('conflicting output contracts and exact UTF-8 budgets return baseline without partial output', () => {
  const conflict = createPromptRegistry()
  conflict.artifacts.find(row => row.id === 'task-output').outputContract = 'other-output-v1'
  assert.deepEqual(compilePromptRegistry(conflict)(request()), { decision: 'baseline', reason: 'contract' })

  const render = compilePromptRegistry(createPromptRegistry())
  const result = render(request())
  assert.deepEqual(render(request({ maxBytes: result.bytes })), result)
  for (const maxBytes of [result.bytes - 1, undefined, -1, Infinity, 4097]) {
    assert.deepEqual(render(request({ maxBytes })), { decision: 'baseline', reason: 'budget' })
  }
})

test('invalid, accessor-based, duplicate, conflicting and oversized artifacts fail at compilation', () => {
  const edits = [
    registry => { registry.extra = true },
    registry => { registry.artifacts[0].extra = true },
    registry => { delete registry.artifacts[0].purpose },
    registry => { registry.artifacts[0].id = '' },
    registry => { registry.artifacts[0].version = 'latest' },
    registry => { registry.artifacts[0].fallback = 'replace' },
    registry => { registry.artifacts[0].activation = 'automatic' },
    registry => { registry.artifacts[0].requiredCapabilities = ['read', 'read'] },
    registry => {
      const capabilities = Array(1)
      capabilities.extra = 'read'
      registry.artifacts[0].requiredCapabilities = capabilities
    },
    registry => { registry.artifacts[0].applicability.endpoint = { provider: 'synthetic' } },
    registry => { registry.artifacts[0].text = ' ' },
    registry => { registry.artifacts[0].maxBytes = 1 },
    registry => { registry.artifacts[0].text = 'x'.repeat(4097) },
    registry => { registry.artifacts[0].maxBytes = 4097 },
    registry => { registry.artifacts.push(registry.artifacts[0]) },
    registry => {
      const task = registry.artifacts.find(row => row.id === 'task-review')
      registry.artifacts.push({ ...structuredClone(task), id: 'other-review', version: 'other-review-v1' })
    },
    registry => Object.defineProperty(registry.artifacts[0], 'text', { get: () => 'unsafe' }),
    registry => Object.defineProperty(registry.artifacts[0].applicability, 'task', { get: () => null }),
    registry => Object.defineProperty(registry.artifacts[0].requiredCapabilities, '0', { get: () => 'read' }),
  ]
  for (const edit of edits) {
    const registry = createPromptRegistry()
    edit(registry)
    assert.throws(() => compilePromptRegistry(registry), TypeError)
  }
})

test('malformed or accessor-based requests cannot contribute text', () => {
  const render = compilePromptRegistry(createPromptRegistry())
  assert.deepEqual(render(), { decision: 'baseline', reason: 'request' })
  assert.deepEqual(render({ ...request(), host: 'codex' }), { decision: 'baseline', reason: 'request' })
  const input = request()
  Object.defineProperty(input, 'task', { get: () => 'review' })
  assert.deepEqual(render(input), { decision: 'baseline', reason: 'request' })
  const capabilities = Array(1)
  capabilities.extra = 'read'
  assert.deepEqual(render(request({ capabilities })), { decision: 'baseline', reason: 'request' })
})
