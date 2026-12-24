import assert from 'node:assert/strict'
import test from 'node:test'
import { createProcessPlan } from './process-eval.mjs'
import { renderRoleHandoff } from './role-handoffs.mjs'

const roles = { lead: 'planning', implementation: 'implementation', review: 'review', verification: 'verification', research: 'research' }
const fixture = role => ({
  role, work: 'work-1', objective: 'Complete the bounded authorized task',
  allowedFiles: role === 'implementation' ? ['src/example.js'] : [],
  references: ['docs/roadmap.md#active-context-and-prompt-program'],
  evidence: ['Existing focused result remains valid'], acceptance: ['Required checks pass'],
  nextAction: 'Execute the next authorized step', maxBytes: 4096,
})

test('lead, implementation, review, verification and research handoffs are compact, deterministic and host independent', () => {
  for (const [role, task] of Object.entries(roles)) {
    const input = fixture(role)
    const snapshot = structuredClone(input)
    const first = renderRoleHandoff(input)
    assert.deepEqual(input, snapshot)
    assert.deepEqual(first, renderRoleHandoff(input))
    assert.equal(first.decision, 'candidate')
    assert.equal(first.task, task)
    assert.equal(first.bytes, Buffer.byteLength(first.handoff, 'utf8'))
    assert.ok(first.bytes < 2200)
    assert.ok(first.handoff.includes(`Role: ${role}`))
    assert.ok(first.handoff.includes('Completion criteria:'))
    assert.equal(first.handoff.includes('parent conversation'), false)
    if (['review', 'verification', 'research'].includes(role)) assert.ok(first.handoff.includes('Allowed files: none (read-only)'))
  }
})

test('handoffs reject model/host assignments, parent conversations, invalid scopes and accessors', () => {
  const edits = [
    input => { input.model = 'provider/model' },
    input => { input.host = 'codex' },
    input => { input.parentConversation = 'full history' },
    input => { input.allowedFiles = ['../outside'] },
    input => { input.allowedFiles = ['/absolute'] },
    input => { input.references = [] },
    input => { input.acceptance = ['same', 'same'] },
    input => { input.objective = ' ' },
    input => { input.work = '' },
    input => Object.defineProperty(input, 'nextAction', { get: () => 'act' }),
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

test('handoff byte budget preserves baseline without replacement text', () => {
  const input = fixture('review')
  const rendered = renderRoleHandoff(input)
  assert.deepEqual(renderRoleHandoff({ ...input, maxBytes: rendered.bytes }), rendered)
  for (const maxBytes of [rendered.bytes - 1, undefined, Infinity, 4097]) {
    assert.deepEqual(renderRoleHandoff({ ...input, maxBytes }), { decision: 'baseline', reason: 'budget' })
  }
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
