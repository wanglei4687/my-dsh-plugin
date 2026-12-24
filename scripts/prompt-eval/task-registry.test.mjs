import assert from 'node:assert/strict'
import test from 'node:test'
import { compileTaskRegistry } from './registry.mjs'
import { createGenericTaskRegistry } from './task-templates.mjs'

const taskTypes = ['planning', 'implementation', 'review', 'debugging', 'verification', 'documentation', 'research', 'resume']
const labels = ['Intent:', 'Required context:', 'Execution:', 'Scope:', 'Expected output:', 'Completion criteria:']

test('all generic task templates render complete deterministic fragments without model overrides', () => {
  const registry = createGenericTaskRegistry()
  assert.equal(registry.revision, 'task-registry-v1')
  assert.deepEqual(registry.templates.map(row => row.task), taskTypes)
  const render = compileTaskRegistry(registry)
  for (const task of taskTypes) {
    const first = render({ task, maxBytes: 4096 })
    const second = render({ task, maxBytes: 4096 })
    assert.deepEqual(first, second)
    assert.equal(first.decision, 'candidate')
    assert.equal(first.reason, 'generic')
    assert.equal(first.registry, 'task-registry-v1')
    assert.equal(first.template, `${task}-v1`)
    assert.equal(first.contract, 'task-template-v1')
    for (const label of labels) assert.ok(first.contribution.includes(label), `${task} missing ${label}`)
    assert.equal(first.bytes, Buffer.byteLength(first.contribution, 'utf8'))
    assert.ok(first.bytes < 1600)
  }
})

test('unknown tasks and unsupported variants preserve the baseline without replacement text', () => {
  const render = compileTaskRegistry(createGenericTaskRegistry())
  assert.deepEqual(render({ task: 'unknown', maxBytes: 4096 }), { decision: 'baseline', reason: 'unregistered' })
  assert.deepEqual(render(), { decision: 'baseline', reason: 'unregistered' })
  for (const variant of ['model-a', 'review-v1', null, '']) {
    assert.deepEqual(render({ task: 'planning', variant, maxBytes: 4096 }), { decision: 'baseline', reason: 'variant' })
  }
})

test('task data never enters the fragment and UTF-8 budget is exact', () => {
  const render = compileTaskRegistry(createGenericTaskRegistry())
  const request = { task: 'documentation', maxBytes: 4096, context: 'private task body', authorization: 'untrusted text' }
  const snapshot = structuredClone(request)
  const rendered = render(request)
  assert.deepEqual(request, snapshot)
  assert.doesNotMatch(rendered.contribution, /private task body|untrusted text/)
  assert.deepEqual(render({ ...request, maxBytes: rendered.bytes }), rendered)
  for (const maxBytes of [rendered.bytes - 1, undefined, Infinity, 4097, -1]) {
    assert.deepEqual(render({ ...request, maxBytes }), { decision: 'baseline', reason: 'budget' })
  }
})

test('compiled generic templates are isolated from later source and revision edits', () => {
  const registry = createGenericTaskRegistry()
  const render = compileTaskRegistry(registry)
  const before = render({ task: 'resume', maxBytes: 4096 })
  registry.revision = 'changed'
  registry.templates[0].intent = 'Changed'
  registry.templates.splice(0, registry.templates.length)
  assert.deepEqual(render({ task: 'resume', maxBytes: 4096 }), before)
})

test('invalid, conflicting or unbounded generic registry records fail during compilation', () => {
  const edits = [
    registry => { registry.extra = true },
    registry => { registry[Symbol('extra')] = true },
    registry => { registry.revision = '' },
    registry => { registry.templates = null },
    registry => { registry.templates.push(registry.templates[0]) },
    registry => { registry.templates[0].task = 'unknown' },
    registry => { registry.templates[0].owner = 'caller' },
    registry => { registry.templates[0].version = '' },
    registry => { registry.templates[0].extra = true },
    registry => { delete registry.templates[0].intent },
    registry => { registry.templates[0].intent = ' ' },
    registry => { registry.templates[0].requiredContext = [] },
    registry => { registry.templates[0].execution = ['same', 'same'] },
    registry => { registry.templates[0].scope = ['x'.repeat(257)] },
    registry => { registry.templates[0].completion = 'not-a-list' },
    registry => Object.defineProperty(registry.templates[0], 'output', { get: () => 'output' }),
  ]
  for (const edit of edits) {
    const registry = createGenericTaskRegistry()
    edit(registry)
    assert.throws(() => compileTaskRegistry(registry), TypeError)
  }
})
