import { GRAPH_SCHEMA, graphError, validateGraph } from './validation.js'

export const EXECUTION_PLAN_SCHEMA = 'dsh-execution-plan/v1'
export const EXECUTION_STRATEGIES = Object.freeze(['DIRECT', 'SEQUENTIAL', 'PARALLEL', 'DAG'])
export const PLAN_LIMITS = Object.freeze({
  maxSteps: 32,
  maxObjectiveLength: 4096,
  maxStepObjectiveLength: 2048,
  maxListItems: 32,
  maxListItemLength: 1024,
  maxConstraintLength: 512,
})

const COMPLEXITIES = ['low', 'medium', 'high']
const STEP_KEYS = [
  'id', 'objective', 'action', 'type', 'dependsOn', 'inputs', 'role', 'requirements', 'access', 'resources',
]
const OPTION_KEYS = ['objective', 'acceptanceCriteria', 'constraints', 'steps', 'id', 'version', 'policy']
const ENVELOPE_KEYS = [
  'schema', 'objective', 'strategy', 'requiredInformation', 'deliverables',
  'estimatedComplexity', 'verificationMethods', 'definition',
]
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const DEFAULT_ID = 'execution-plan'

function plain(value, keys, required = []) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const descriptors = Object.getOwnPropertyDescriptors(value)
  return Reflect.ownKeys(descriptors).every(key => keys.includes(key) && 'value' in descriptors[key]) &&
    required.every(key => Object.hasOwn(descriptors, key))
}

function list(value, max) {
  return Array.isArray(value) && value.length <= max && Object.getPrototypeOf(value) === Array.prototype &&
    Reflect.ownKeys(value).length === value.length + 1 && value.every((item, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      return descriptor && 'value' in descriptor
    })
}

function text(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && value.isWellFormed()
}

function integer(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

function jsonCopy(value, label) {
  try {
    const encoded = JSON.stringify(value)
    if (encoded === undefined) throw Error()
    return JSON.parse(encoded)
  } catch {
    throw graphError('invalid-json', label)
  }
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function boundedList(value, maxItems, maxLength, label) {
  if (!list(value, maxItems) || value.some(item => !text(item, maxLength))) {
    throw graphError('invalid-plan-list', label)
  }
  return [...value]
}

function inferStrategy(nodes) {
  if (nodes.length === 1) return 'DIRECT'
  const outgoing = new Map(nodes.map(node => [node.id, 0]))
  let edges = 0
  let roots = 0
  for (const node of nodes) {
    edges += node.dependsOn.length
    if (node.dependsOn.length === 0) roots += 1
    if (node.dependsOn.length > 1) return 'DAG'
    for (const dependency of node.dependsOn) outgoing.set(dependency, (outgoing.get(dependency) ?? 0) + 1)
  }
  if (edges === 0) return 'PARALLEL'
  if (roots === 1 && [...outgoing.values()].every(count => count <= 1)) return 'SEQUENTIAL'
  return 'DAG'
}

function inferComplexity(nodes) {
  const declared = nodes.map(node => node.requirements.complexity).filter(Boolean)
  if (declared.includes('high') || nodes.length > 4) return 'high'
  if (nodes.length > 1 || declared.includes('medium')) return 'medium'
  return 'low'
}

function deriveDeliverables(objectiveText, nodes) {
  const deliverables = [objectiveText]
  for (const node of nodes) {
    if (typeof node.objective === 'string' && node.objective.trim().length > 0) deliverables.push(node.objective)
  }
  return [...new Set(deliverables)]
}

function sameList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function defaultNode(objectiveText) {
  return { id: 'execute', type: 'agent', objective: objectiveText }
}

function stepNode(step, index, previousId) {
  if (!plain(step, STEP_KEYS, ['objective'])) throw graphError('invalid-plan-step', String(index))
  if (!text(step.objective, PLAN_LIMITS.maxStepObjectiveLength)) {
    throw graphError('invalid-plan-step', 'objective')
  }
  const id = step.id ?? `step-${index + 1}`
  if (typeof id !== 'string' || !ID.test(id)) throw graphError('invalid-plan-step', 'id')
  const type = step.type ?? 'agent'
  if (!['agent', 'tool'].includes(type)) throw graphError('invalid-node', id)
  const dependsOn = step.dependsOn === undefined
    ? (previousId === null ? [] : [previousId])
    : Array.isArray(step.dependsOn) ? [...step.dependsOn] : step.dependsOn
  const inputs = step.inputs
  if (inputs !== null && typeof inputs === 'object' && !Array.isArray(inputs)) {
    for (const reference of Object.values(inputs)) {
      if (reference && typeof reference.from === 'string' && reference.from !== 'input' &&
          ID.test(reference.from) && Array.isArray(dependsOn) && !dependsOn.includes(reference.from)) {
        dependsOn.push(reference.from)
      }
    }
  }
  return {
    id,
    type,
    objective: step.objective,
    ...(step.action === undefined ? {} : { action: step.action }),
    dependsOn,
    ...(inputs === undefined ? {} : { inputs }),
    ...(step.role === undefined ? {} : { role: step.role }),
    ...(step.requirements === undefined ? {} : { requirements: step.requirements }),
    ...(step.access === undefined ? {} : { access: step.access }),
    ...(step.resources === undefined ? {} : { resources: step.resources }),
  }
}

export function createExecutionPlan(options = {}) {
  if (!plain(options, OPTION_KEYS, ['objective'])) throw graphError('invalid-plan-options')
  if (!text(options.objective, PLAN_LIMITS.maxObjectiveLength)) throw graphError('invalid-plan-objective')
  const objectiveText = options.objective
  const id = options.id ?? DEFAULT_ID
  const version = options.version ?? 1
  if (typeof id !== 'string' || !ID.test(id)) throw graphError('invalid-plan-id')
  if (!integer(version, 1, 1_000_000)) throw graphError('invalid-plan-version')
  const constraints = options.constraints === undefined
    ? []
    : boundedList(options.constraints, PLAN_LIMITS.maxListItems, PLAN_LIMITS.maxConstraintLength, 'constraints')
  const verificationMethods = options.acceptanceCriteria === undefined
    ? []
    : boundedList(
      options.acceptanceCriteria,
      PLAN_LIMITS.maxListItems,
      PLAN_LIMITS.maxListItemLength,
      'acceptanceCriteria',
    )
  if (options.steps !== undefined && !list(options.steps, PLAN_LIMITS.maxSteps)) {
    throw graphError('invalid-plan-steps')
  }

  const nodes = options.steps === undefined || options.steps.length === 0
    ? [defaultNode(objectiveText)]
    : options.steps.map((step, index) => stepNode(
      step,
      index,
      index === 0 ? null : (options.steps[index - 1].id ?? `step-${index}`),
    ))

  const localOperations = new Set(nodes.filter(node => node.type === 'tool' && typeof node.action === 'string')
    .map(node => node.action))
  const graphInput = {
    schema: GRAPH_SCHEMA,
    id,
    version,
    policy: options.policy === undefined ? {} : options.policy,
    nodes,
  }
  const validated = validateGraph(graphInput, { operations: localOperations })
  const rawDefinition = jsonCopy(graphInput, 'definition')

  return deepFreeze({
    schema: EXECUTION_PLAN_SCHEMA,
    objective: { text: objectiveText },
    strategy: inferStrategy(validated.nodes),
    requiredInformation: constraints,
    deliverables: deriveDeliverables(objectiveText, validated.nodes),
    estimatedComplexity: inferComplexity(validated.nodes),
    verificationMethods,
    definition: rawDefinition,
  })
}

export function validateExecutionPlan(proposal, options = {}) {
  if (!plain(options, ['operations', 'authorize'])) throw graphError('invalid-plan-validation-options')
  if (!plain(proposal, ENVELOPE_KEYS, ENVELOPE_KEYS)) throw graphError('invalid-plan-envelope')
  if (proposal.schema !== EXECUTION_PLAN_SCHEMA) throw graphError('invalid-plan-schema')
  if (!plain(proposal.objective, ['text'], ['text']) || !text(proposal.objective.text, PLAN_LIMITS.maxObjectiveLength)) {
    throw graphError('inconsistent-objective')
  }
  const objectiveText = proposal.objective.text
  if (!EXECUTION_STRATEGIES.includes(proposal.strategy)) throw graphError('invalid-plan-strategy')
  if (!COMPLEXITIES.includes(proposal.estimatedComplexity)) throw graphError('invalid-plan-complexity')

  const requiredInformation = boundedList(
    proposal.requiredInformation,
    PLAN_LIMITS.maxListItems,
    PLAN_LIMITS.maxConstraintLength,
    'requiredInformation',
  )
  const deliverables = boundedList(
    proposal.deliverables,
    PLAN_LIMITS.maxSteps + 1,
    PLAN_LIMITS.maxObjectiveLength,
    'deliverables',
  )
  const verificationMethods = boundedList(
    proposal.verificationMethods,
    PLAN_LIMITS.maxListItems,
    PLAN_LIMITS.maxListItemLength,
    'verificationMethods',
  )

  const definition = validateGraph(proposal.definition, {
    ...(options.operations === undefined ? {} : { operations: options.operations }),
    ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
  })
  const rawDefinition = jsonCopy(proposal.definition, 'definition')
  if (inferStrategy(definition.nodes) !== proposal.strategy) {
    throw graphError('inconsistent-plan-strategy', proposal.strategy)
  }
  const expectedDeliverables = deriveDeliverables(objectiveText, definition.nodes)
  if (!sameList(deliverables, expectedDeliverables)) {
    throw graphError('inconsistent-objective', 'deliverables')
  }
  if (inferComplexity(definition.nodes) !== proposal.estimatedComplexity) {
    throw graphError('inconsistent-plan-complexity', proposal.estimatedComplexity)
  }

  return deepFreeze({
    schema: EXECUTION_PLAN_SCHEMA,
    objective: { text: objectiveText },
    strategy: proposal.strategy,
    requiredInformation,
    deliverables,
    estimatedComplexity: proposal.estimatedComplexity,
    verificationMethods,
    definition: rawDefinition,
  })
}
