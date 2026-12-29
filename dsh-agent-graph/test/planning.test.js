import test from 'node:test'
import assert from 'node:assert/strict'
import {
  EXECUTION_PLAN_SCHEMA,
  createExecutionPlan,
  validateExecutionPlan,
} from '../core/planning.js'
import { validateGraph } from '../core/validation.js'

const operations = new Map([
  ['project.test', { execute: () => true, readOnly: true, sideEffect: false }],
  ['project.lint', { execute: () => true, readOnly: true, sideEffect: false }],
])

const clone = value => structuredClone(value)

function assertDeepFrozen(value) {
  if (value === null || typeof value !== 'object') return
  assert.equal(Object.isFrozen(value), true)
  for (const child of Object.values(value)) assertDeepFrozen(child)
}

test('direct plans without steps create one executable agent node and freeze JSON-safe output', () => {
  const plan = createExecutionPlan({ objective: 'Summarize the repository architecture' })
  assert.deepEqual(Object.keys(plan), [
    'schema', 'objective', 'strategy', 'requiredInformation', 'deliverables',
    'estimatedComplexity', 'verificationMethods', 'definition',
  ])
  assert.equal(plan.schema, 'dsh-execution-plan/v1')
  assert.equal(EXECUTION_PLAN_SCHEMA, 'dsh-execution-plan/v1')
  assert.deepEqual(plan.objective, { text: 'Summarize the repository architecture' })
  assert.equal(plan.strategy, 'DIRECT')
  assert.deepEqual(plan.requiredInformation, [])
  assert.deepEqual(plan.deliverables, ['Summarize the repository architecture'])
  assert.equal(plan.estimatedComplexity, 'low')
  assert.deepEqual(plan.verificationMethods, [])
  assert.equal(plan.definition.schema, 'dsh-agent-graph/v1')
  assert.equal(plan.definition.nodes.length, 1)
  assert.equal(plan.definition.nodes[0].id, 'execute')
  assert.equal(plan.definition.nodes[0].type, 'agent')
  assert.equal(plan.definition.nodes[0].objective, 'Summarize the repository architecture')

  assertDeepFrozen(plan)
  assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan)
  assert.doesNotThrow(() => validateGraph(plan.definition))
  assert.deepEqual(validateExecutionPlan(plan), plan)
})

test('direct plans accept id, version and policy overrides and reject non-plain options', () => {
  const plan = createExecutionPlan({
    objective: 'Inspect a bounded module',
    id: 'module-inspection',
    version: 7,
    policy: { maxConcurrency: 3, maxRetries: 1 },
  })
  assert.equal(plan.definition.id, 'module-inspection')
  assert.equal(plan.definition.version, 7)
  assert.equal(plan.definition.policy.maxConcurrency, 3)
  assert.equal(plan.definition.policy.maxRetries, 1)
  assert.doesNotThrow(() => validateExecutionPlan(plan))

  class Options {
    constructor() { this.objective = 'Class instance' }
  }
  assert.throws(() => createExecutionPlan(new Options()))
  assert.throws(() => createExecutionPlan({ objective: 'x', unknown: true }))
})

test('steps without explicit dependencies run sequentially in declaration order', () => {
  const plan = createExecutionPlan({
    objective: 'Deliver a reviewed change',
    steps: [
      { id: 'inspect', objective: 'Inspect the target files' },
      { objective: 'Implement the change' },
      { id: 'review', objective: 'Review the change' },
    ],
  })
  assert.equal(plan.strategy, 'SEQUENTIAL')
  assert.deepEqual(plan.definition.nodes.map(node => node.id), ['inspect', 'step-2', 'review'])
  assert.deepEqual(plan.definition.nodes.map(node => node.dependsOn), [[], ['inspect'], ['step-2']])
  assert.equal(plan.definition.nodes[1].objective, 'Implement the change')
  assert.doesNotThrow(() => validateGraph(plan.definition))
  assert.doesNotThrow(() => validateExecutionPlan(plan))
})

test('explicit dependsOn builds parallel roots and a branching DAG with independent branches', () => {
  const parallel = createExecutionPlan({
    objective: 'Collect independent evidence',
    steps: [
      { id: 'docs', objective: 'Read documentation', dependsOn: [] },
      { id: 'tests', objective: 'Inspect tests', dependsOn: [] },
      { id: 'history', objective: 'Inspect recent history', dependsOn: [] },
    ],
  })
  assert.equal(parallel.strategy, 'PARALLEL')
  assert.ok(parallel.definition.nodes.every(node => node.dependsOn.length === 0))
  assert.doesNotThrow(() => validateGraph(parallel.definition))
  assert.doesNotThrow(() => validateExecutionPlan(parallel))

  const dag = createExecutionPlan({
    objective: 'Compare two independent investigations and combine them',
    steps: [
      { id: 'scope', objective: 'Establish scope', dependsOn: [] },
      { id: 'left', objective: 'Investigate code paths', dependsOn: ['scope'], role: 'exploration' },
      { id: 'right', objective: 'Investigate test coverage', dependsOn: ['scope'], role: 'research' },
      {
        id: 'merge',
        objective: 'Synthesize findings',
        dependsOn: ['left', 'right'],
        inputs: { code: { from: 'left' }, coverage: { from: 'right' } },
      },
    ],
  })
  assert.equal(dag.strategy, 'DAG')
  const [, left, right, merge] = dag.definition.nodes
  assert.deepEqual(left.dependsOn, ['scope'])
  assert.deepEqual(right.dependsOn, ['scope'])
  assert.equal(left.dependsOn.includes(right.id), false)
  assert.equal(right.dependsOn.includes(left.id), false)
  assert.deepEqual(merge.dependsOn, ['left', 'right'])
  assert.ok(dag.estimatedComplexity === 'low' || dag.estimatedComplexity === 'medium' || dag.estimatedComplexity === 'high')
  assert.doesNotThrow(() => validateGraph(dag.definition))
  assert.doesNotThrow(() => validateExecutionPlan(dag))
})

test('single explicit step and implicit data dependencies still produce valid plans', () => {
  const single = createExecutionPlan({
    objective: 'Overall goal',
    steps: [{ id: 'only', objective: 'One bounded subtask' }],
  })
  assert.equal(single.strategy, 'DIRECT')
  assert.doesNotThrow(() => validateExecutionPlan(single))

  const linked = createExecutionPlan({
    objective: 'Use upstream output',
    steps: [
      { id: 'producer', objective: 'Produce structured output' },
      { id: 'consumer', objective: 'Consume structured output', inputs: { data: { from: 'producer' } } },
    ],
  })
  assert.deepEqual(linked.definition.nodes[1].dependsOn, ['producer'])
  assert.doesNotThrow(() => validateExecutionPlan(linked))

  const explicitDependencies = []
  const augmented = createExecutionPlan({
    objective: 'Respect and copy caller dependency arrays',
    steps: [
      { id: 'producer', objective: 'Produce output' },
      { id: 'consumer', objective: 'Consume output', dependsOn: explicitDependencies, inputs: { data: { from: 'producer' } } },
    ],
  })
  assert.deepEqual(explicitDependencies, [])
  assert.deepEqual(augmented.definition.nodes[1].dependsOn, ['producer'])

  const spaced = createExecutionPlan({
    objective: '  keep exact goal  ',
    acceptanceCriteria: ['  criterion text  '],
    steps: [{ objective: '  step text  ' }],
  })
  assert.equal(spaced.objective.text, '  keep exact goal  ')
  assert.equal(spaced.definition.nodes[0].objective, '  step text  ')
  assert.deepEqual(spaced.verificationMethods, ['  criterion text  '])
  const checked = validateExecutionPlan(spaced)
  assert.deepEqual(validateExecutionPlan(checked), checked)
})

test('tool steps validate through validateGraph operations and validateExecutionPlan authorization', () => {
  const plan = createExecutionPlan({
    objective: 'Implement and verify a change',
    steps: [
      { id: 'implement', objective: 'Implement the requested change', access: 'write', resources: ['repository:write'] },
      { id: 'lint', type: 'tool', action: 'project.lint', objective: 'Lint the change' },
      { id: 'test', type: 'tool', action: 'project.test', objective: 'Run tests', dependsOn: ['lint'] },
    ],
  })
  assert.equal(plan.strategy, 'SEQUENTIAL')
  assert.equal(plan.definition.nodes[1].type, 'tool')
  assert.equal(plan.definition.nodes[1].action, 'project.lint')
  assert.doesNotThrow(() => validateGraph(plan.definition, { operations }))
  assert.throws(() => validateExecutionPlan(plan), error => error.code === 'unsupported-operation')

  const seen = []
  const validated = validateExecutionPlan(plan, {
    operations,
    authorize: ({ phase, node }) => {
      seen.push([phase, node.id])
      return true
    },
  })
  assert.deepEqual(seen, [['validate', 'implement'], ['validate', 'lint'], ['validate', 'test']])
  assert.equal(validated.definition.nodes.length, 3)
  assertDeepFrozen(validated)

  assert.throws(() => validateExecutionPlan(plan, { operations, authorize: () => false }),
    error => error.code === 'unauthorized-node')
  assert.throws(() => validateExecutionPlan(plan, { operations, authorize: () => { throw Error('deny') } }),
    error => error.code === 'unauthorized-node')
})

test('acceptanceCriteria and constraints map to bounded verification and information fields', () => {
  const criteria = ['单元测试全部通过', '没有未解决的严重审查问题']
  const plan = createExecutionPlan({
    objective: '交付可验证的功能',
    acceptanceCriteria: criteria,
    constraints: ['仅修改指定文件', '不访问生产数据'],
    steps: [
      { id: 'build', objective: '实现功能' },
      { id: 'check', objective: '运行验证', dependsOn: ['build'] },
    ],
  })
  assert.deepEqual(plan.verificationMethods, criteria)
  assert.deepEqual(plan.requiredInformation, ['仅修改指定文件', '不访问生产数据'])
  assert.deepEqual(plan.deliverables, ['交付可验证的功能', '实现功能', '运行验证'])
  assert.doesNotThrow(() => validateExecutionPlan(plan))
})

test('createExecutionPlan rejects excessive steps, unbounded text and invalid graph input', () => {
  const tooManySteps = Array.from({ length: 33 }, (_, index) => ({ id: `n${index}`, objective: 'step' }))
  const cases = [
    {},
    { objective: '' },
    { objective: '   ' },
    { objective: 'x'.repeat(4097) },
    { objective: 'valid', steps: tooManySteps },
    { objective: 'valid', steps: [{ objective: 'x'.repeat(2049) }] },
    { objective: 'valid', steps: [{ objective: 'ok', extra: true }] },
    { objective: 'valid', steps: [{ objective: 'ok', type: 'workflow' }] },
    { objective: 'valid', steps: [{ id: 'same', objective: 'a' }, { id: 'same', objective: 'b' }] },
    {
      objective: 'valid',
      steps: [
        { id: 'a', objective: 'a', dependsOn: ['b'] },
        { id: 'b', objective: 'b', dependsOn: ['a'] },
      ],
    },
    { objective: 'valid', steps: [{ id: 'bad id', objective: 'a' }] },
    { objective: 'valid', id: '1bad' },
    { objective: 'valid', version: 0 },
    { objective: 'valid', policy: { maxConcurrency: 0 } },
    { objective: 'valid', acceptanceCriteria: Array.from({ length: 33 }, () => 'criterion') },
    { objective: 'valid', acceptanceCriteria: ['x'.repeat(1025)] },
    { objective: 'valid', constraints: ['x'.repeat(513)] },
  ]
  for (const options of cases) {
    assert.throws(() => createExecutionPlan(options), undefined)
  }
})

test('validateExecutionPlan rejects forged strategies, inconsistent objectives and unknown envelope fields', () => {
  const sequential = createExecutionPlan({
    objective: 'Sequential goal',
    steps: [{ id: 'a', objective: 'First' }, { id: 'b', objective: 'Second' }],
  })
  const parallel = createExecutionPlan({
    objective: 'Parallel goal',
    steps: [{ id: 'a', objective: 'First', dependsOn: [] }, { id: 'b', objective: 'Second', dependsOn: [] }],
  })
  const dag = createExecutionPlan({
    objective: 'DAG goal',
    steps: [
      { id: 'a', objective: 'Root', dependsOn: [] },
      { id: 'b', objective: 'Branch one', dependsOn: ['a'] },
      { id: 'c', objective: 'Branch two', dependsOn: ['a'] },
    ],
  })

  const mutations = [
    plan => { plan.strategy = 'DIRECT' },
    plan => { plan.strategy = plan.strategy === 'PARALLEL' ? 'DIRECT' : 'PARALLEL' },
    plan => { plan.strategy = plan.strategy === 'DAG' ? 'SEQUENTIAL' : 'DAG' },
    plan => { plan.strategy = 'INVALID' },
    plan => { plan.objective.text = 'Forged objective that does not match the graph' },
    plan => { plan.objective.extra = 'field' },
    plan => { plan.extra = true },
    plan => { delete plan.strategy },
    plan => { delete plan.verificationMethods },
    plan => { plan.schema = 'dsh-agent-graph/v1' },
    plan => { plan.deliverables.push('forged deliverable') },
    plan => { plan.estimatedComplexity = plan.estimatedComplexity === 'low' ? 'high' : 'low' },
    plan => { plan.verificationMethods = Array.from({ length: 33 }, () => 'criterion') },
    plan => { plan.verificationMethods = ['x'.repeat(1025)] },
    plan => { plan.requiredInformation = ['x'.repeat(513)] },
  ]

  for (const [index, base] of [sequential, parallel, dag].entries()) {
    for (const mutate of mutations) {
      const proposal = clone(base)
      mutate(proposal)
      assert.throws(() => validateExecutionPlan(proposal, { operations }), undefined,
        `base ${index} mutation ${mutations.indexOf(mutate)}`)
    }
  }

  const extraNode = clone(sequential)
  extraNode.definition.nodes.push(clone(extraNode.definition.nodes[1]))
  extraNode.definition.nodes[2].id = 'c'
  assert.throws(() => validateExecutionPlan(extraNode), undefined)

  const classInstance = Object.assign(new (class Plan {})(), clone(sequential))
  assert.throws(() => validateExecutionPlan(classInstance))

  const accessor = clone(sequential)
  Object.defineProperty(accessor, 'strategy', { get: () => 'SEQUENTIAL', enumerable: true })
  assert.throws(() => validateExecutionPlan(accessor))

  const forgedObjective = clone(sequential)
  forgedObjective.definition.nodes[0].objective = 'Silently changed node objective'
  assert.throws(() => validateExecutionPlan(forgedObjective), undefined)
})

test('validateExecutionPlan rejects invalid graph definitions even with a plausible envelope', () => {
  const plan = createExecutionPlan({
    objective: 'Valid goal',
    steps: [{ id: 'a', objective: 'First' }, { id: 'b', objective: 'Second' }],
  })
  const cases = []

  const wrongGraphSchema = clone(plan)
  wrongGraphSchema.definition.schema = 'forged-graph/v1'
  cases.push(wrongGraphSchema)

  const unknownDefinitionField = clone(plan)
  unknownDefinitionField.definition.objective = plan.objective.text
  cases.push(unknownDefinitionField)

  const unknownCycle = clone(plan)
  unknownCycle.definition.nodes[0].dependsOn = ['b']
  cases.push(unknownCycle)

  const missingDependency = clone(plan)
  missingDependency.definition.nodes[1].dependsOn = ['missing']
  cases.push(missingDependency)

  const forgedNodeType = clone(plan)
  forgedNodeType.definition.nodes[0].type = 'workflow'
  cases.push(forgedNodeType)

  const forgedPolicy = clone(plan)
  forgedPolicy.definition.policy.maxConcurrency = 99
  cases.push(forgedPolicy)

  const undefinedUnknownField = clone(plan)
  undefinedUnknownField.definition.nodes[0].unexpected = undefined
  cases.push(undefinedUnknownField)

  for (const proposal of cases) assert.throws(() => validateExecutionPlan(proposal, { operations }))
})
