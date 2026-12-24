const template = (task, intent, requiredContext, execution, scope, output, completion) => ({
  task,
  version: `${task}-v1`,
  owner: 'prompt-policy',
  intent,
  requiredContext,
  execution,
  scope,
  output,
  completion,
})

const templates = [
  template('planning',
    'Define an executable plan for the authorized outcome.',
    ['Task objective, scope and dependencies', 'Relevant contracts and existing evidence'],
    ['Identify the smallest ordered steps and verification', 'Expose blockers and required owner decisions'],
    ['Do not implement or modify files during planning'],
    'Ordered steps, ownership, verification and unresolved decisions.',
    ['Dependencies and acceptance are explicit', 'The next authorized step is executable']),
  template('implementation',
    'Deliver the authorized primary flow end to end.',
    ['Task context, allowed files and baseline', 'Affected contracts, source, tests and acceptance'],
    ['Reuse existing contracts and implement the smallest sufficient change', 'Run focused checks and the mandatory integration gate'],
    ['Modify only authorized files and preserve mandatory gates'],
    'Changed behavior, changed files and actual verification evidence.',
    ['The primary flow works end to end', 'Required checks pass and remaining acceptance is explicit']),
  template('review',
    'Assess the actual change against its contracts and acceptance.',
    ['Actual diff and relevant contracts', 'Risk-sensitive source and actual verification evidence'],
    ['Inspect changed and affected ranges', 'Report evidence-based findings with impact and correction'],
    ['Remain read-only and do not repair findings'],
    'Findings with severity and references, or an explicit acceptance result.',
    ['All required ranges and evidence were inspected', 'Unresolved mandatory findings remain open']),
  template('debugging',
    'Establish the cause of an observed failure before changing behavior.',
    ['Observed failure and bounded reproduction', 'Affected execution path, source and tests'],
    ['Reproduce and isolate the failing operation', 'Distinguish confirmed causes from hypotheses'],
    ['Repair only when authorized and keep diagnosis bounded'],
    'Reproduction, confirmed cause or hypotheses, and the authorized next step.',
    ['The failure path is explained by evidence', 'Any authorized correction has focused regression coverage']),
  template('verification',
    'Exercise the required behavior and report actual results.',
    ['Deliverable, acceptance criteria and applicable runtime baseline', 'Relevant focused and integration checks'],
    ['Run the applicable checks on the deliverable', 'Record pass, fail, skip, unavailable and unverified results separately'],
    ['Do not weaken checks or claim unexecuted acceptance'],
    'Commands, environments, outcomes, coverage and remaining acceptance.',
    ['Every mandatory check has an actual result', 'Failures and unverified results remain visible']),
  template('documentation',
    'Update the authoritative documentation for the authorized scope.',
    ['Affected documentation and ownership map', 'Authoritative implementation and necessary references'],
    ['Update the normative owner and affected inbound links', 'Check examples, commands and documentation consistency'],
    ['Change no production behavior during a documentation-only task'],
    'Updated documentation and actual documentation or plan check results.',
    ['Documentation matches current behavior', 'Historical evidence and task-specific acceptance are preserved']),
  template('research',
    'Answer a bounded question from authorized evidence.',
    ['Decision to inform and authorized sources', 'Relevant contracts, observations and evidence gaps'],
    ['Gather the smallest sufficient evidence', 'Separate observed facts, inference and unknowns'],
    ['Use only authorized disposable experiments and do not implement the resulting option'],
    'Findings, evidence, limitations and a recommendation for the decision.',
    ['The bounded question is answered or its blocker is explicit', 'No unsupported capability or quality claim remains']),
  template('resume',
    'Reconcile the handoff with current state and continue incomplete work.',
    ['Stable work ID, base revision and prior handoff', 'Current Git state, changed files and verification evidence'],
    ['Invalidate affected evidence and identify the first incomplete step', 'Continue without repeating valid completed work'],
    ['Keep task states isolated and never replay commands solely from a handoff'],
    'Reconciled state, invalidated evidence and the next authorized action.',
    ['Current tree and reachable commits match the handoff or differences are recorded', 'Remaining acceptance and integration checks stay intact']),
]

export function renderTaskTemplate(template) {
  const list = rows => rows.map(row => `- ${row}`).join('\n')
  return [
    `Intent: ${template.intent}`,
    `Required context:\n${list(template.requiredContext)}`,
    `Execution:\n${list(template.execution)}`,
    `Scope:\n${list(template.scope)}`,
    `Expected output: ${template.output}`,
    `Completion criteria:\n${list(template.completion)}`,
  ].join('\n\n')
}

export function createGenericTaskRegistry() {
  return { revision: 'task-registry-v1', templates: structuredClone(templates) }
}

const promptArtifact = (id, version, purpose, category, applicability, outputContract, evaluationState, maxBytes, text) => ({
  id,
  version,
  owner: 'prompt-policy',
  purpose,
  category,
  applicability: { task: null, role: null, endpoint: null, ...applicability },
  requiredCapabilities: [],
  activation: 'active',
  compatibleBaseline: 'prompt-baseline-v1',
  outputContract,
  evaluationState,
  maxBytes,
  fallback: 'baseline',
  text,
})

const roleArtifacts = [
  ['lead', 'planning', 'Coordinate ownership, dependencies, acceptance and the next authorized step.'],
  ['implementation', 'implementation', 'Deliver only the explicitly authorized file scope and report actual checks.'],
  ['review', 'review', 'Remain read-only and report evidence-based findings or an explicit review result.'],
  ['verification', 'verification', 'Remain read-only and report executed checks, coverage and remaining acceptance.'],
  ['debugging', 'debugging', 'Establish the observed failure cause before any authorized correction.'],
  ['research', 'research', 'Remain read-only and distinguish evidence, limitations and the decision recommendation.'],
]

export function createPromptRegistry() {
  const generic = createGenericTaskRegistry()
  const artifacts = generic.templates.map(template => promptArtifact(
    `task-${template.task}`, template.version, template.intent, 'task-template',
    { task: template.task }, 'task-output-v1', 'approved', 2048, renderTaskTemplate(template),
  ))
  for (const [role, task, text] of roleArtifacts) {
    artifacts.push(promptArtifact(
      `role-${role}`, `${role}-v1`, `${role} role handoff guidance`, 'role-template',
      { task, role }, 'task-output-v1', 'approved', 512, text,
    ))
  }
  artifacts.push(
    promptArtifact(
      'offline-composition', 'offline-composition-v1',
      'Preserve offline source-managed composition boundaries', 'component-policy', {},
      'task-output-v1', 'approved', 512,
      'Use only source-managed prompt artifacts; keep authorization and runtime policy with their owners.',
    ),
    promptArtifact(
      'task-output', 'task-output-v1', 'Preserve the common task result contract', 'output-contract', {},
      'task-output-v1', 'approved', 512,
      'Return the declared task result with actual evidence and explicit unresolved acceptance.',
    ),
    promptArtifact(
      'evaluation-delta', 'evaluation-delta-v1', 'Evaluate direct concise review presentation', 'model-delta',
      {
        task: 'review',
        endpoint: { provider: 'synthetic', model: 'review-a', revision: 'r1', effort: 'low' },
      },
      'task-output-v1', 'evaluation-only', 512,
      'Evaluation-only presentation delta: state each finding directly and concisely.',
    ),
  )
  return { revision: 'prompt-registry-v1', artifacts }
}
