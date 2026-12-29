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
const OPTION_KEYS = [
  'objective', 'acceptanceCriteria', 'constraints', 'steps', 'id', 'version', 'policy',
  'inputs', 'ownerKey', 'projectKey', 'sessionId', 'authorization', 'budget', 'signal',
]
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

function defaultNode(objectiveText, includeInputs) {
  return {
    id: 'execute',
    type: 'agent',
    objective: objectiveText,
    access: 'none',
    requirements: { tools: false, capabilities: ['answer'] },
    ...(includeInputs ? { inputs: { initial: { from: 'input' } } } : {}),
  }
}

const SIMPLE_QUESTION = /^(?:what|who|where|when|why|how|explain|define|tell me)\b|^(?:什么|什么是|为何|为什么|如何|解释|定义)/
const RESEARCH_TASK = /\b(?:research|investigate|survey|compare|contrast|literature review|market analysis|competitive analysis)\b|研究|调研|调查|比较|对比|综述|文献/
const DATA_TASK = /\b(?:data analysis|dataset|spreadsheet|csv|statistical analysis|data visuali[sz]ation|analy[sz]e (?:the )?(?:data|metrics|logs)|analy(?:sis|ze).{0,32}\bdata\b)\b|数据分析|数据集|数据清洗|统计分析|数据可视化|指标分析|日志分析|表格数据|数据(?:进行|的)分析|分析.{0,16}数据/i
const DEBUG_TASK = /\b(?:debug|diagnose|troubleshoot|root cause|repair|fix (?:a |the )?(?:bug|defect|failure|error|issue|crash|regression))\b|调试|排错|排查|诊断|定位|根因|修复|崩溃|报错/
const REVIEW_TASK = /\b(?:review|audit|code inspection)\b|审查|评审|审核|代码检查/
const CORRECTION_TASK = /\b(?:fix|correct|address|resolve|remediate|repair|revise)\b|修正|修复|整改|解决问题|处理问题/
const DEVELOPMENT_TASK = /\b(?:implement|implementation|build|develop|refactor|software development|add (?:a |an )?(?:feature|endpoint|module|component|test)|create (?:a |an )?(?:feature|application|app|module|component|api|service|function|script)|write (?:a |an )?(?:function|script|module|component|program)|(?:update|modify|change) (?:the )?(?:code|implementation|module|component|files?)|(?:multiple|several) files?)\b|开发|实现|编程|编码|重构|新功能|功能开发|编写(?:代码|程序|脚本|函数|模块|组件|接口)|修改(?:代码|功能|模块)|多文件|多个文件/
const DOCUMENT_SUBJECT = /\b(?:documentation|readme|user guide|api docs?|tutorial|changelog)\b|文档|使用手册|注释|教程|更新日志/i
const WRITE_ACTION = /\b(?:write|create|update|draft|revise|maintain|author|produce)\b|编写|撰写|更新|完善|生成|维护|修改|整理|文档化/

function simpleCalculation(value) {
  const expression = value
    .replace(/^(?:please\s+)?(?:calculate|compute|what is|what's|solve)\s*[:：]?\s*/, '')
    .replace(/^(?:请|请问)?\s*计算\s*[:：]?\s*/, '')
    .replace(/(?:等于多少|是多少|[?=？])\s*$/, '')
    .trim()
  return /\d/.test(expression) && /^[\d\s+\-*/%^().,]+$/.test(expression)
}

function generatedStep(id, role, objective, capabilities, resource, extra = {}) {
  return {
    id,
    type: 'agent',
    role,
    objective,
    requirements: { capabilities, complexity: 'medium' },
    access: resource.endsWith(':read') ? 'none' : 'write',
    resources: [resource],
    ...extra,
  }
}

function generatedPlan(kind) {
  switch (kind) {
    case 'research': {
      const steps = [
        generatedStep('research-primary', 'research',
          'Investigate the main facts, primary sources, and current evidence for the objective.',
          ['research', 'source_evaluation'], 'research:read', { dependsOn: [] }),
        generatedStep('research-alternative', 'research',
          'Independently investigate alternative perspectives, secondary evidence, and limitations.',
          ['research', 'source_evaluation'], 'research:read', { dependsOn: [] }),
        generatedStep('synthesize', 'planning',
          'Synthesize the independent investigations into a coherent answer with supported conclusions and open questions.',
          ['synthesis', 'critical_reasoning'], 'research:read', {
            dependsOn: ['research-primary', 'research-alternative'],
            inputs: { primary: { from: 'research-primary' }, alternative: { from: 'research-alternative' } },
          }),
      ]
      return { steps, verification: ['Cross-check synthesized conclusions against independent evidence and note unresolved uncertainty.'] }
    }
    case 'development':
      return {
        steps: [
          generatedStep('analyze', 'exploration',
            'Analyze the requested behavior, relevant implementation, and existing verification coverage.',
            ['code_analysis', 'requirement_analysis'], 'repository:read'),
          generatedStep('implement', 'coding',
            'Implement the requested change within the authorized scope and preserve existing contracts.',
            ['code_editing', 'implementation'], 'repository:write', {
              inputs: { analysis: { from: 'analyze' } },
            }),
          generatedStep('verify', 'verification',
            'Run relevant checks, compare behavior with the request, and report any unresolved failures.',
            ['test_execution', 'result_verification'], 'repository:test', {
              inputs: { implementation: { from: 'implement' } },
            }),
        ],
        verification: ['Run relevant tests and compare the resulting behavior with the requested acceptance criteria.'],
      }
    case 'debugging':
      return {
        steps: [
          generatedStep('diagnose', 'debugging',
            'Reproduce the failure, isolate the root cause, and collect concrete diagnostic evidence.',
            ['debugging', 'code_analysis'], 'repository:read'),
          generatedStep('fix', 'coding',
            'Apply the smallest correction supported by the diagnostic evidence and preserve existing behavior.',
            ['code_editing', 'debugging'], 'repository:write', {
              inputs: { diagnosis: { from: 'diagnose' } },
            }),
          generatedStep('verify', 'verification',
            'Verify the original failure is resolved and run relevant regression checks.',
            ['test_execution', 'regression_verification'], 'repository:test', {
              inputs: { correction: { from: 'fix' } },
            }),
        ],
        verification: ['Reproduce the original failure and verify the correction with relevant regression checks.'],
      }
    case 'data-analysis':
      return {
        steps: [
          generatedStep('inspect-data', 'exploration',
            'Inspect the available data, schema, quality, and analysis constraints.',
            ['data_inspection', 'schema_analysis'], 'data:read'),
          generatedStep('analyze-data', 'research',
            'Perform the requested data analysis using reproducible transformations and document assumptions.',
            ['data_analysis', 'statistical_reasoning'], 'data:read', {
              inputs: { inspection: { from: 'inspect-data' } },
            }),
          generatedStep('validate-results', 'verification',
            'Validate calculations and transformations against the source data and record limitations.',
            ['data_validation', 'result_verification'], 'data:read', {
              inputs: { analysis: { from: 'analyze-data' } },
            }),
          generatedStep('report-findings', 'planning',
            'Present the validated findings, supporting evidence, limitations, and requested deliverable.',
            ['synthesis', 'data_reporting'], 'data:read', {
              inputs: { validation: { from: 'validate-results' } },
            }),
        ],
        verification: ['Validate data transformations and cross-check reported findings against the source data.'],
      }
    case 'documentation':
      return {
        steps: [
          generatedStep('inspect-sources', 'exploration',
            'Inspect the current implementation and existing documentation to establish accurate source material.',
            ['code_analysis', 'documentation_analysis'], 'repository:read'),
          generatedStep('draft-documentation', 'implementation',
            'Create or update the requested documentation with accurate, scoped, and usable content.',
            ['technical_writing', 'documentation_editing'], 'repository:write', {
              inputs: { sources: { from: 'inspect-sources' } },
            }),
          generatedStep('review-documentation', 'review',
            'Review the documentation for accuracy, completeness, consistency, and unresolved omissions.',
            ['documentation_review', 'source_verification'], 'repository:read', {
              inputs: { documentation: { from: 'draft-documentation' } },
            }),
        ],
        verification: ['Check documentation accuracy, completeness, and consistency with the current implementation.'],
      }
    case 'review-correction':
      return {
        steps: [
          generatedStep('review', 'review',
            'Review the target for concrete correctness, regression, and maintainability findings.',
            ['code_review', 'risk_analysis'], 'repository:read'),
          generatedStep('correct', 'coding',
            'Correct supported review findings within the authorized scope without unrelated changes.',
            ['code_editing', 'implementation'], 'repository:write', {
              inputs: { findings: { from: 'review' } },
            }),
          generatedStep('verify', 'verification',
            'Verify the corrections and check that supported review findings are resolved without regressions.',
            ['test_execution', 'review_verification'], 'repository:test', {
              inputs: { corrections: { from: 'correct' } },
            }),
        ],
        verification: ['Verify corrections and confirm that no unsupported or unresolved review findings remain.'],
      }
    case 'review':
      return {
        steps: [
          generatedStep('review', 'review',
            'Inspect the target and collect concrete, reproducible findings and supporting evidence.',
            ['code_review', 'risk_analysis'], 'repository:read'),
          generatedStep('report-review', 'review',
            'Prioritize supported findings, identify residual risk, and produce the requested review report.',
            ['code_review', 'synthesis'], 'repository:read', {
              inputs: { findings: { from: 'review' } },
            }),
        ],
        verification: ['Check findings against concrete evidence and remove unsupported conclusions.'],
      }
    default:
      return null
  }
}

function withOriginalInputs(steps) {
  return steps.map(step => {
    const inputs = { ...(step.inputs ?? {}) }
    if (!Object.hasOwn(inputs, 'initial')) inputs.initial = { from: 'input' }
    return { ...step, inputs }
  })
}

function inferGeneratedPlan(objectiveText) {
  const value = objectiveText.trim().toLowerCase()
  if (simpleCalculation(value) || SIMPLE_QUESTION.test(value)) return null
  const research = RESEARCH_TASK.test(value)
  const data = DATA_TASK.test(value)
  const review = REVIEW_TASK.test(value)
  if (review && CORRECTION_TASK.test(value)) return generatedPlan('review-correction')
  if (DEBUG_TASK.test(value)) return generatedPlan('debugging')
  if (DOCUMENT_SUBJECT.test(value) && WRITE_ACTION.test(value)) return generatedPlan('documentation')
  if (DEVELOPMENT_TASK.test(value)) return generatedPlan('development')
  if (data && !research) return generatedPlan('data-analysis')
  if (research) return generatedPlan('research')
  if (data) return generatedPlan('data-analysis')
  if (review) return generatedPlan('review')
  return null
}

function withImplicitOriginalInputs(steps) {
  return steps.map(step => step.inputs === undefined || Object.keys(step.inputs).length === 0
    ? { ...step, inputs: { initial: { from: 'input' } } }
    : step)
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

export function requiredUpstreamInputs(node) {
  return Object.entries(node?.inputs ?? {})
    .filter(([, reference]) => typeof reference?.from === 'string' && reference.from !== 'input')
    .map(([name, reference]) => ({
      name,
      upstreamId: reference.from,
      ...(reference.path === undefined ? {} : { path: reference.path }),
    }))
}

export function createExecutionPlan(options = {}) {
  if (!plain(options, OPTION_KEYS, ['objective'])) throw graphError('invalid-plan-options')
  if (!text(options.objective, PLAN_LIMITS.maxObjectiveLength)) throw graphError('invalid-plan-objective')
  const objectiveText = options.objective
  const id = options.id ?? DEFAULT_ID
  const version = options.version ?? 1
  if (typeof id !== 'string' || !ID.test(id)) throw graphError('invalid-plan-id')
  if (!integer(version, 1, 1_000_000)) throw graphError('invalid-plan-version')
  const constraintInput = options.constraints?.map(constraint => typeof constraint === 'string' ? constraint : constraint?.description ?? JSON.stringify(constraint))
  const acceptanceInput = options.acceptanceCriteria?.map(criterion => typeof criterion === 'string' ? criterion : criterion?.description ?? JSON.stringify(criterion))
  const constraints = options.constraints === undefined
    ? []
    : boundedList(constraintInput, PLAN_LIMITS.maxListItems, PLAN_LIMITS.maxConstraintLength, 'constraints')
  const acceptanceMethods = options.acceptanceCriteria === undefined
    ? []
    : boundedList(
      acceptanceInput,
      PLAN_LIMITS.maxListItems,
      PLAN_LIMITS.maxListItemLength,
      'acceptanceCriteria',
    )
  if (options.steps !== undefined && !list(options.steps, PLAN_LIMITS.maxSteps)) {
    throw graphError('invalid-plan-steps')
  }
  if (options.inputs !== undefined && (options.inputs === null || typeof options.inputs !== 'object' ||
      !plain(options.inputs, Object.keys(options.inputs)))) {
    throw graphError('invalid-plan-inputs')
  }

  const includeInputs = Object.keys(options.inputs ?? {}).length > 0
  const generated = options.steps === undefined || options.steps.length === 0
    ? inferGeneratedPlan(objectiveText)
    : null
  const generatedSteps = generated && includeInputs ? withOriginalInputs(generated.steps) : generated?.steps
  const steps = generatedSteps ?? (includeInputs && options.steps ? withImplicitOriginalInputs(options.steps) : options.steps)
  const nodes = steps === undefined || steps.length === 0
    ? [defaultNode(objectiveText, includeInputs)]
    : steps.map((step, index) => stepNode(
      step,
      index,
      index === 0 ? null : (steps[index - 1].id ?? `step-${index}`),
    ))
  const verificationMethods = [...acceptanceMethods]
  for (const method of generated?.verification ?? []) {
    if (verificationMethods.length < PLAN_LIMITS.maxListItems && !verificationMethods.includes(method)) {
      verificationMethods.push(method)
    }
  }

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
