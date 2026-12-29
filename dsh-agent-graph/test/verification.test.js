import test from 'node:test'
import assert from 'node:assert/strict'
import {
  VERIFICATION_STATUSES,
  repairScope,
  summarizeVerification,
  verifyAcceptance,
} from '../core/verification.js'

test('verification exports the contracted statuses and handles bounded inputs', async () => {
  assert.deepEqual(VERIFICATION_STATUSES, ['PASS', 'FAIL', 'PARTIAL', 'UNKNOWN', 'SKIPPED', 'NOT_APPLICABLE'])
  assert.deepEqual(await verifyAcceptance([]), [])
  assert.equal(summarizeVerification([]).overall, 'NOT_APPLICABLE')
  await assert.rejects(verifyAcceptance('not-a-list'), /bounded array/)
  await assert.rejects(verifyAcceptance(Array.from({ length: 129 }, (_, i) => ({ id: `c${i}`, type: 'custom' }))), /bounded array/)
  await assert.rejects(verifyAcceptance([{ id: 'a', type: 'custom' }, { id: 'a', type: 'custom' }]), /duplicate/)
})

test('required_output and file_exists verify pass, fail and missing capabilities', async () => {
  const results = await verifyAcceptance([
    { id: 'out-ok', type: 'required_output', output: 'report', required: true },
    { id: 'out-missing', type: 'required_output', nodeId: 'build', required: true },
    { id: 'out-no-source', type: 'required_output', nodeId: 'other' },
    { id: 'file-ok', type: 'file_exists', path: 'dist/app.js', required: false },
    { id: 'file-missing', type: 'file_exists', path: 'dist/missing.js' },
    { id: 'file-unknown', type: 'file_exists', path: 'dist/unknown.js', required: true },
  ], {
    outputs: { report: 'done' },
    fileExists: async path => path === 'dist/app.js',
  })
  assert.equal(results[0].status, 'PASS')
  assert.equal(results[0].nodeId, null)
  assert.equal(results[1].status, 'FAIL')
  assert.equal(results[1].nodeId, 'build')
  assert.equal(results[1].failure.code, 'OUTPUT_MISSING')
  assert.equal(results[2].status, 'FAIL')
  assert.equal(results[3].status, 'PASS')
  assert.equal(results[3].required, false)
  assert.equal(results[4].status, 'FAIL')

  const [noOutputs, noFileCap] = await verifyAcceptance([
    { id: 'no-outputs', type: 'required_output', output: 'x', required: true },
    { id: 'no-file', type: 'file_exists', path: 'a.txt', required: true },
  ], { outputs: undefined, fileExists: undefined })
  assert.equal(noOutputs.status, 'UNKNOWN')
  assert.equal(noOutputs.failure.category, 'missing-capability')
  assert.equal(noFileCap.status, 'UNKNOWN')
  assert.equal(summarizeVerification([noOutputs, noFileCap]).overall, 'UNKNOWN')
})

test('schema, data_consistency and calculation support injected capabilities', async () => {
  const results = await verifyAcceptance([
    { id: 'schema-pass', type: 'schema', nodeId: 'plan', schema: { type: 'object' } },
    { id: 'schema-fail', type: 'schema', output: 'bad', schema: { type: 'object' } },
    { id: 'schema-missing-cap', type: 'schema', value: 1 },
    { id: 'data-pass', type: 'data_consistency', expected: 3, output: 'count' },
    { id: 'data-fail', type: 'data_consistency', expected: 4, output: 'count' },
    { id: 'calc-pass', type: 'calculation', expression: '2+3', expected: 5 },
    { id: 'calc-fail', type: 'calculation', expression: '2+2', expected: 5 },
    { id: 'calc-computed', type: 'calculation', expression: '2+2', expected: 4 },
  ], {
    outputs: { plan: { ok: true }, bad: 42, count: 3 },
    validateSchema: (value, schema) => ({ valid: schema.type === 'object' && typeof value === 'object', evidenceRef: 'ev-schema' }),
    calculate: async expression => expression === '2+3' ? 5 : 4,
  })
  assert.deepEqual(results.map(r => r.status), ['PASS', 'FAIL', 'UNKNOWN', 'PASS', 'FAIL', 'PASS', 'FAIL', 'PASS'])
  assert.equal(results[0].evidenceRef, 'ev-schema')

  const [dataUnknown, calcUnknown] = await verifyAcceptance([
    { id: 'd-unknown', type: 'data_consistency', output: 'count' },
    { id: 'c-unknown', type: 'calculation', expression: '1+1' },
  ], { outputs: { count: 1 } })
  assert.equal(dataUnknown.status, 'UNKNOWN')
  assert.equal(calcUnknown.status, 'UNKNOWN')
})

test('source_coverage, test and custom support evidence, named and functional checks', async () => {
  const results = await verifyAcceptance([
    { id: 'src-pass', type: 'source_coverage', sources: ['doc-a', 'doc-b'] },
    { id: 'src-fail', type: 'source_coverage', sources: ['doc-a', 'doc-c'] },
    { id: 'test-pass', type: 'test', test: 'unit', required: false },
    { id: 'test-fail', type: 'test', test: 'integration' },
    { id: 'custom-named', type: 'custom', check: 'ok' },
    { id: 'custom-missing', type: 'custom', check: 'absent' },
  ], {
    evidence: [{ sourceId: 'doc-a' }, { sourceId: 'doc-b' }],
    runTest: async name => name === 'unit' ? { passed: true } : { exitCode: 1 },
    customChecks: {
      ok: () => 'PASS',
    },
  })
  assert.deepEqual(results.map(r => r.status), ['PASS', 'FAIL', 'PASS', 'FAIL', 'PASS', 'UNKNOWN'])

  const [viaFunction, viaMissingEvidence, viaMissingRunner] = await verifyAcceptance([
    { id: 'custom-map-fn', type: 'custom', check: 'lint' },
    { id: 'src-unknown', type: 'source_coverage', minSources: 1 },
    { id: 'test-unknown', type: 'test', test: 'smoke' },
  ], {
    customChecks: async criterion => ({ status: criterion.check === 'lint' ? 'SKIPPED' : 'FAIL' }),
  })
  assert.equal(viaFunction.status, 'SKIPPED')
  assert.equal(viaMissingEvidence.status, 'UNKNOWN')
  assert.equal(viaMissingRunner.status, 'UNKNOWN')
})

test('all six verification statuses are produced and aggregated deterministically', async () => {
  const results = await verifyAcceptance([
    { id: 'p', type: 'custom', check: 'p' },
    { id: 'f', type: 'custom', check: 'f', required: false },
    { id: 'part', type: 'custom', check: 'part' },
    { id: 'u', type: 'custom', check: 'u', required: false },
    { id: 's', type: 'custom', skip: true },
    { id: 'na', type: 'custom', applicable: false },
  ], {
    customChecks: async criterion => ({ p: 'PASS', f: 'FAIL', part: 'PARTIAL', u: 'UNKNOWN' })[criterion.check],
  })
  assert.deepEqual(new Set(results.map(r => r.status)), new Set(VERIFICATION_STATUSES))
  const summary = summarizeVerification(results)
  assert.equal(summary.overall, 'PARTIAL')
  assert.equal(summary.total, 6)
  for (const status of VERIFICATION_STATUSES) assert.equal(summary.counts[status], 1)

  assert.equal(summarizeVerification([{ status: 'PASS' }, { status: 'SKIPPED' }]).overall, 'PASS')
  assert.equal(summarizeVerification([{ status: 'PASS', required: true }, { status: 'FAIL', required: false }]).overall, 'PARTIAL')
  assert.equal(summarizeVerification([{ status: 'UNKNOWN', required: true }, { status: 'FAIL', required: false }]).overall, 'UNKNOWN')
  assert.equal(summarizeVerification([{ status: 'UNKNOWN', required: true }, { status: 'FAIL', required: true }]).overall, 'FAIL')
})

test('unsupported types, missing custom capabilities and critical UNKNOWN never fake PASS', async () => {
  const results = await verifyAcceptance([
    { id: 'bad-type', type: 'magic', required: true },
    { id: 'critical-custom', type: 'custom', required: true },
  ])
  assert.deepEqual(results.map(r => r.status), ['UNKNOWN', 'UNKNOWN'])
  assert.equal(results[0].failure.category, 'unsupported-type')
  assert.equal(summarizeVerification(results).overall, 'UNKNOWN')
})

test('exceptions are classified without leaking sensitive messages or values', async () => {
  const secret = 'sk-live-super-secret-token-987654'
  const results = await verifyAcceptance([
    { id: 'boom', type: 'custom', nodeId: 'n1', required: true },
    { id: 'timeout', type: 'file_exists', path: 'secret-path' },
    { id: 'assert', type: 'custom' },
    { id: 'data', type: 'data_consistency', output: 'present', expected: 'needle-value-xyz' },
  ], {
    outputs: { present: 'different-secret-value' },
    customChecks: async criterion => {
      if (criterion.id === 'boom') throw new Error(`provider failed with ${secret}`)
      if (criterion.id === 'assert') assert.equal('a', 'b', `leak ${secret}`)
      return false
    },
    fileExists: async () => { throw Object.assign(new Error(`timeout ${secret}`), { code: 'ETIMEDOUT' }) },
  })
  assert.deepEqual(results.map(r => r.status), ['UNKNOWN', 'UNKNOWN', 'FAIL', 'FAIL'])
  assert.equal(results[0].failure.category, 'execution-error')
  assert.equal(results[1].failure.category, 'timeout')
  assert.equal(results[2].failure.code, 'ASSERTION_FAILED')
  const serialized = JSON.stringify(results)
  assert.equal(serialized.includes(secret), false)
  assert.equal(serialized.includes('secret-path'), false)
  assert.equal(serialized.includes('different-secret-value'), false)
  assert.equal(serialized.includes('needle-value-xyz'), false)
  assert.equal(results[0].nodeId, 'n1')
  assert.equal(results[2].nodeId, null)
  assert.equal(results[0].criterionId, 'boom')
})

test('repairScope invalidates responsible nodes and all transitive downstream only', () => {
  const definition = {
    nodes: [
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['b'] },
      { id: 'd', dependsOn: ['c'] },
      { id: 'independent', dependsOn: [] },
      { id: 'sibling-branch', dependsOn: ['independent'] },
    ],
  }
  const scope = repairScope([
    { criterionId: 'c1', nodeId: 'b', status: 'FAIL', required: true },
    { criterionId: 'c2', nodeId: 'a', status: 'UNKNOWN', required: true },
    { criterionId: 'c3', nodeId: 'independent', status: 'FAIL', required: false },
    { criterionId: 'c4', nodeId: 'independent', status: 'PASS', required: true },
  ], definition)
  assert.deepEqual(scope, ['a', 'b', 'c', 'd'])
  assert.equal(scope.includes('independent'), false)
  assert.equal(scope.includes('sibling-branch'), false)

  assert.deepEqual(repairScope([
    { nodeId: 'independent', status: 'FAIL', required: true },
  ], definition), ['independent', 'sibling-branch'])
})

test('repairScope uses only explicit defaultNodeId fallback and never guesses', () => {
  const definition = {
    defaultNodeId: 'fallback',
    nodes: [
      { id: 'producer', dependsOn: [] },
      { id: 'fallback', dependsOn: [] },
      { id: 'child', dependsOn: ['fallback'] },
      { id: 'unrelated', dependsOn: [] },
    ],
  }
  assert.deepEqual(repairScope([{ nodeId: null, status: 'FAIL', required: true }], definition), ['fallback', 'child'])
  assert.deepEqual(repairScope([{ status: 'UNKNOWN', required: true }], definition, { defaultNodeId: 'producer' }), ['producer'])
  assert.deepEqual(repairScope([{ status: 'FAIL', required: true }], { nodes: definition.nodes }), [])
  assert.deepEqual(repairScope([{ status: 'FAIL', required: true }], definition, { defaultNodeId: 'missing-node' }), [])
  assert.deepEqual(repairScope([], definition), [])
})
