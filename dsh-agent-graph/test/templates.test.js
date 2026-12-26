import test from 'node:test'
import assert from 'node:assert/strict'
import { codeReviewGraph, createTemplateOperations, featureDevelopmentGraph } from '../core/templates.js'
import { createNodeContextPreparer } from '../core/context.js'
import { adapter, fixture } from './helpers.js'

function operations() {
  return new Map([
    ...createTemplateOperations(),
    ['project.test', { readOnly: false, sideEffect: true, execute: () => ({ passed: true }) }],
    ['project.verify_evidence', { readOnly: true, sideEffect: false, execute: () => ({ verified: true }) }],
  ])
}

function runtimeAdapter(order) {
  return adapter(async request => {
    order.push(request.node.id)
    return { status: 'SUCCEEDED', structured: { node: request.node.id, evidence: 'compact' } }
  })
}

test('feature development template executes its complete ordered main flow', async t => {
  const order = []
  const { runtime } = fixture({ adapter: runtimeAdapter(order), operations: operations() })
  t.after(() => runtime.close())
  const definition = featureDevelopmentGraph({ allowedFiles: ['dsh-agent-graph'] })
  const result = await runtime.run(definition)
  assert.equal(result.status, 'SUCCEEDED')
  assert.deepEqual(order, ['explore', 'plan', 'implement', 'review'])
  assert.deepEqual(result.nodes.map(node => node.status), Array(6).fill('SUCCEEDED'))
  assert.ok(result.attempts.every(attempt => attempt.status === 'SUCCEEDED'))
})

test('code review template executes parallel read-only analyses and deterministic aggregation', async t => {
  const order = []
  const { runtime } = fixture({ adapter: runtimeAdapter(order), operations: operations() })
  t.after(() => runtime.close())
  const result = await runtime.run(codeReviewGraph())
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(order[0], 'scope-discovery')
  assert.deepEqual(new Set(order.slice(1, 3)), new Set(['correctness-analysis', 'authorization-analysis']))
  assert.deepEqual(result.nodes.map(node => node.status), Array(6).fill('SUCCEEDED'))
  const aggregation = result.nodes.find(node => node.nodeId === 'finding-aggregation')
  assert.deepEqual(Object.keys(aggregation.result.structured.findings).sort(), ['authorization-analysis', 'correctness-analysis'])
})

test('feature review and finalization receive text and structured implementation and verification evidence', async t => {
  for (const kind of ['text', 'structured']) {
    const requests = []
    const runtimeAdapter = adapter(async request => {
      requests.push(request)
      const marker = `${request.node.id}-${kind}-output`
      return kind === 'text'
        ? { status: 'SUCCEEDED', text: marker }
        : { status: 'SUCCEEDED', structured: { marker } }
    })
    const templateOperations = operations()
    templateOperations.set('project.test', {
      readOnly: false,
      sideEffect: true,
      execute: () => kind === 'text'
        ? { status: 'SUCCEEDED', text: `verify-${kind}-output` }
        : { status: 'SUCCEEDED', structured: { marker: `verify-${kind}-output` } },
    })
    const { runtime } = fixture({
      adapter: runtimeAdapter,
      operations: templateOperations,
      prepareContext: createNodeContextPreparer({ maxBytes: 4096 }),
    })
    t.after(() => runtime.close())
    const result = await runtime.run(featureDevelopmentGraph({ allowedFiles: ['dsh-agent-graph'] }))
    assert.equal(result.status, 'SUCCEEDED', kind)
    const review = requests.find(request => request.node.id === 'review')
    assert.match(review.prompt, new RegExp(`implement-${kind}-output`), kind)
    assert.match(review.prompt, new RegExp(`verify-${kind}-output`), kind)
    const finalized = result.nodes.find(node => node.nodeId === 'finalize')
    assert.deepEqual(Object.keys(finalized.result.structured.results).sort(), ['implement', 'review', 'verify'])
    if (kind === 'text') {
      assert.equal(finalized.result.structured.results.implement.text, 'implement-text-output')
      assert.equal(finalized.result.structured.results.verify.text, 'verify-text-output')
    } else {
      assert.equal(finalized.result.structured.results.implement.structured.marker, 'implement-structured-output')
      assert.equal(finalized.result.structured.results.verify.structured.marker, 'verify-structured-output')
    }
  }
})

test('code review delivers read-only target paths and final aggregation plus verification evidence', async t => {
  for (const kind of ['text', 'structured']) {
    const requests = []
    const runtimeAdapter = adapter(async request => {
      requests.push(request)
      const marker = `${request.node.id}-${kind}-output`
      return kind === 'text'
        ? { status: 'SUCCEEDED', text: marker }
        : { status: 'SUCCEEDED', structured: { marker } }
    })
    const templateOperations = operations()
    templateOperations.set('project.verify_evidence', {
      readOnly: true,
      sideEffect: false,
      execute: () => kind === 'text'
        ? { status: 'SUCCEEDED', text: `verification-${kind}-output` }
        : { status: 'SUCCEEDED', structured: { marker: `verification-${kind}-output` } },
    })
    const { runtime } = fixture({
      adapter: runtimeAdapter,
      operations: templateOperations,
      prepareContext: createNodeContextPreparer({ maxBytes: 4096 }),
    })
    t.after(() => runtime.close())
    const result = await runtime.run(codeReviewGraph({ allowedFiles: ['src/target.js'] }))
    assert.equal(result.status, 'SUCCEEDED', kind)
    const discovery = requests.find(request => request.node.id === 'scope-discovery')
    assert.match(discovery.prompt, /read_only_scope: src\/target\.js/)
    assert.match(discovery.prompt, /allowed_files: none \(read-only\)/)
    assert.doesNotMatch(discovery.prompt, /allowed_files: src\/target\.js/)
    for (const id of ['correctness-analysis', 'authorization-analysis']) {
      assert.match(requests.find(request => request.node.id === id).prompt, new RegExp(`scope-discovery-${kind}-output`))
    }
    const aggregation = result.nodes.find(node => node.nodeId === 'finding-aggregation')
    if (kind === 'text') {
      assert.equal(aggregation.result.structured.findings['correctness-analysis'].text, 'correctness-analysis-text-output')
    } else {
      assert.equal(aggregation.result.structured.findings['correctness-analysis'].structured.marker, 'correctness-analysis-structured-output')
    }
    const report = result.nodes.find(node => node.nodeId === 'final-report')
    assert.deepEqual(Object.keys(report.result.structured.results).sort(), ['evidence-verification', 'finding-aggregation'])
    if (kind === 'text') assert.equal(report.result.structured.results['evidence-verification'].text, 'verification-text-output')
    else assert.equal(report.result.structured.results['evidence-verification'].structured.marker, 'verification-structured-output')
  }
})

test('template aggregation preserves bounded text and handles null or skipped results', async () => {
  const aggregate = createTemplateOperations().get('graph.aggregate')
  const result = await aggregate.execute({ upstream: {
    text: { status: 'SUCCEEDED', text: '🙂'.repeat(600) },
    structured: { status: 'SUCCEEDED', structured: { passed: true }, text: 'raw transcript omitted', resultRef: 'artifact-1' },
    nil: null,
    skipped: undefined,
  } })
  assert.ok(Buffer.byteLength(result.structured.findings.text.text, 'utf8') <= 512)
  assert.ok(result.structured.findings.text.text.isWellFormed())
  assert.equal(result.structured.findings.structured.structured.passed, true)
  assert.equal(result.structured.findings.structured.resultRef, 'artifact-1')
  assert.equal(Object.hasOwn(result.structured.findings.structured, 'text'), false)
  assert.deepEqual(result.structured.findings.nil, { outcome: 'SKIPPED', structured: null, resultRef: null })
  assert.deepEqual(result.structured.findings.skipped, { outcome: 'SKIPPED', structured: null, resultRef: null })
})

test('feature template requires explicit implementation scope', () => {
  assert.throws(() => featureDevelopmentGraph(), /authorized implementation files/)
})
