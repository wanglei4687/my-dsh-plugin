import assert from 'node:assert/strict'
import test from 'node:test'
import { createProcessPlan } from './process-eval.mjs'
import { renderRoleHandoff } from './role-handoffs.mjs'

const roles = {
  lead: 'planning', implementation: 'implementation', review: 'review',
  verification: 'verification', debugging: 'debugging', research: 'research',
}
const labels = [
  'work_id:', 'role:', 'objective:', 'allowed_files:', 'relevant_references:',
  'current_state:', 'verified_evidence:', 'constraints:', 'acceptance:',
  'next_action:', 'output_contract:',
]
const fixture = role => ({
  role, work: 'work-1', objective: 'Complete the bounded authorized task',
  allowedFiles: ['implementation', 'debugging'].includes(role) ? ['src/example.js'] : [],
  references: ['docs/roadmap.md#active-component-level-prompt-optimization-program'],
  currentState: 'Current source and focused tests are available',
  evidence: ['Existing focused result remains valid'], constraints: ['Preserve existing authorization'],
  acceptance: ['Required checks pass'], nextAction: 'Execute the next authorized step',
  outputContract: 'Return the bounded role result with actual evidence', maxBytes: 4096,
})

test('all six role handoffs use ordered contracted labels and matching generic task templates', () => {
  for (const [role, task] of Object.entries(roles)) {
    const input = fixture(role)
    const snapshot = structuredClone(input)
    const first = renderRoleHandoff(input)
    assert.deepEqual(input, snapshot)
    assert.deepEqual(first, renderRoleHandoff(input))
    assert.equal(first.decision, 'candidate')
    assert.equal(first.task, task)
    assert.equal(first.bytes, Buffer.byteLength(first.handoff, 'utf8'))
    assert.ok(first.bytes <= 4096)
    assert.ok(first.handoff.includes(`role: ${role}`))
    assert.ok(first.handoff.includes('Completion criteria:'))
    const positions = labels.map(label => first.handoff.indexOf(label))
    assert.ok(positions.every(position => position >= 0), `${role} lacks a contracted label`)
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b))
    assert.equal(first.handoff.includes('parent conversation'), false)
    assert.equal(first.handoff.includes('model:'), false)
    assert.equal(first.handoff.includes('host:'), false)
    assert.equal(first.handoff.includes('routing:'), false)
    if (['review', 'verification', 'research'].includes(role)) {
      assert.ok(first.handoff.includes('allowed_files: none (read-only)'))
    }
  }
})

test('debugging handoffs reuse failure diagnosis guidance with bounded explicit file scope', () => {
  const rendered = renderRoleHandoff(fixture('debugging'))
  assert.equal(rendered.task, 'debugging')
  assert.ok(rendered.handoff.includes('allowed_files: src/example.js'))
  assert.ok(rendered.handoff.includes('Intent: Establish the cause of an observed failure before changing behavior.'))
  assert.ok(rendered.handoff.includes('Reproduce and isolate the failing operation'))
})

test('empty evidence and constraints have explicit bounded none rendering', () => {
  const input = fixture('research')
  input.evidence = []
  input.constraints = []
  const rendered = renderRoleHandoff(input)
  assert.equal(rendered.decision, 'candidate')
  assert.ok(rendered.handoff.includes('verified_evidence:\n- none'))
  assert.ok(rendered.handoff.includes('constraints:\n- none'))
})

test('handoffs reject model/host/routing assignments, parent conversations, invalid scopes and accessors', () => {
  const edits = [
    input => { input.model = 'provider/model' },
    input => { input.host = 'codex' },
    input => { input.routing = 'route' },
    input => { input.parentConversation = 'full history' },
    input => { input.allowedFiles = ['../outside'] },
    input => { input.allowedFiles = ['/absolute'] },
    input => { input.allowedFiles = ['C:/absolute'] },
    input => { input.allowedFiles = ['./src/example.js'] },
    input => { input.allowedFiles = ['src\\example.js'] },
    input => { input.references = [] },
    input => { input.acceptance = ['same', 'same'] },
    input => { input.objective = ' ' },
    input => { input.currentState = '' },
    input => { input.outputContract = ' ' },
    input => { input.work = '' },
    input => { delete input.constraints },
    input => Object.defineProperty(input, 'nextAction', { get: () => 'act' }),
    input => Object.defineProperty(input.evidence, '0', { get: () => 'evidence' }),
  ]
  for (const edit of edits) {
    const input = fixture('implementation')
    edit(input)
    assert.throws(() => renderRoleHandoff(input), TypeError)
  }
  for (const role of ['review', 'verification', 'research']) {
    const input = fixture(role)
    input.allowedFiles = ['src/example.js']
    assert.throws(() => renderRoleHandoff(input), /scope/)
  }
  const implementation = fixture('implementation')
  implementation.allowedFiles = []
  assert.throws(() => renderRoleHandoff(implementation), /scope/)
})

test('handoff byte budget preserves baseline without replacement text, including oversized Unicode fragments', () => {
  const input = fixture('review')
  input.evidence = ['已验证']
  const rendered = renderRoleHandoff(input)
  assert.deepEqual(renderRoleHandoff({ ...input, maxBytes: rendered.bytes }), rendered)
  for (const maxBytes of [rendered.bytes - 1, undefined, Infinity, 4097]) {
    assert.deepEqual(renderRoleHandoff({ ...input, maxBytes }), { decision: 'baseline', reason: 'budget' })
  }
  const oversized = fixture('debugging')
  oversized.evidence = Array.from({ length: 8 }, (_, index) => `${index}-${'界'.repeat(254)}`)
  assert.deepEqual(renderRoleHandoff(oversized), { decision: 'baseline', reason: 'budget' })
})

test('evaluation-only model delta preserves endpoint, tools, rubric and generic output contract', () => {
  const plan = createProcessPlan('development')
  const scoring = new Map(plan.scoring.map(row => [row.id, row]))
  const genericJobs = new Map(plan.jobs.filter(job => job.candidate === 'c-template').map(job => [job.baseJobId, job]))
  for (const job of plan.jobs.filter(job => job.candidate === 'd-delta')) {
    const generic = genericJobs.get(job.baseJobId)
    assert.deepEqual(job.endpoint, generic.endpoint)
    assert.deepEqual(job.tools, generic.tools)
    assert.equal(job.template, generic.template)
    assert.equal(job.override, 'evaluation-delta-v1')
    assert.equal(job.prompt, generic.prompt + '\n\nEvaluation-only presentation delta: state each finding directly and concisely.')
    assert.deepEqual(scoring.get(job.id).rubric, scoring.get(generic.id).rubric)
    assert.equal(Object.hasOwn(job, 'modelAssignment'), false)
    assert.equal(Object.hasOwn(job, 'host'), false)
  }
})
