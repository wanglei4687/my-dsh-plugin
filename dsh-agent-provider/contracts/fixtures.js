import { CONTRACT_VERSION } from './constants.js'

export function createContractFixtures() {
  const binding = {
    bindingId: 'binding-1',
    revision: 'binding-rev-1',
    platform: { name: 'fixture-host', instanceId: 'instance-1', generation: 'generation-1' },
    principal: { issuer: 'fixture-host', subjectId: 'owner-1', profileId: 'profile-1' },
    project: { originInstanceId: 'instance-1', key: 'project-1' },
    workspace: { id: 'workspace-1', normalizedPath: '/trusted/disposable/workspace-1' },
    parentSession: { id: 'parent-session-1', revision: 'session-rev-1' },
  }
  const authorization = {
    bindingId: 'binding-1',
    operation: 'agent.execute',
    decision: 'allow',
    revision: 'authorization-rev-1',
  }
  const scopeTicket = {
    contractVersion: CONTRACT_VERSION,
    operation: 'agent.execute',
    platform: { ...binding.platform },
    principal: { ...binding.principal },
    project: { ...binding.project },
    workspaceId: binding.workspace.id,
    parentSession: { ...binding.parentSession },
    bindingId: binding.bindingId,
    bindingRevision: binding.revision,
    authorizationRevision: authorization.revision,
  }
  const request = {
    contractVersion: CONTRACT_VERSION,
    requestId: 'request-1',
    agentId: 'agent-1',
    scopeTicket,
    task: [{ type: 'text', text: 'Solve the fixture task.' }],
    workspaceBinding: {
      bindingId: binding.bindingId,
      revision: binding.revision,
      workspaceId: binding.workspace.id,
    },
    parentSessionBinding: { ...binding.parentSession },
    model: 'fixture/model-a',
    deadlineMs: 2000000000000,
    limits: {
      maxTaskBytes: 4096,
      maxOutputBytes: 4096,
      maxEvents: 32,
      maxEventMetadataBytes: 256,
      maxDisclosureBytes: 4096,
    },
    disclosurePolicy: {
      content: { text: true, image: false, resource: false },
      includeUsage: true,
      includeCost: true,
    },
    contextSnapshot: null,
    memoryGrant: null,
    locality: { execution: 'local', inference: 'remote' },
  }
  const capabilities = {
    contractVersion: CONTRACT_VERSION,
    providerId: 'agent-1',
    runtime: 'fixture-runtime',
    protocol: 'fixture-protocol',
    protocolVersion: '1',
    operations: {
      submit: 'supported',
      finalResult: 'supported',
      structuredEvents: 'supported',
      cancel: 'supported',
      dispose: 'supported',
      explicitModel: 'supported',
      resume: 'supported',
      usage: 'supported',
      cost: 'supported',
    },
    content: { text: true, image: true, resource: true },
    executionLocation: 'local',
    inferenceLocation: 'remote',
    eventKinds: ['started', 'progress', 'completed', 'failed', 'cancelled'],
    limitations: [],
  }
  const agentAuthorization = {
    strictAgent: 'agent-1',
    state: 'supported',
    authorizationRevision: authorization.revision,
  }
  const modelAuthorization = {
    strictModel: 'fixture/model-a',
    state: 'supported',
    authorizationRevision: authorization.revision,
  }
  const localityPolicy = {
    execution: { location: 'local', state: 'supported' },
    inference: { location: 'remote', state: 'supported' },
    authorizationRevision: authorization.revision,
  }
  const externalSession = {
    sessionId: 'native-session-1',
    runId: 'run-1',
    requestId: 'request-1',
    agentId: request.agentId,
    nativeRunId: 'native-run-1',
    model: request.model,
    scopeTicket: JSON.parse(JSON.stringify(scopeTicket)),
  }
  const usage = {
    coverage: 'unknown',
    sources: [{
      source: { kind: 'child-model-attempt', providerId: 'agent-1', attemptId: 'attempt-1' },
      inputTokens: null,
      outputTokens: null,
      cachedTokens: null,
    }],
  }
  const cost = {
    coverage: 'unknown',
    sources: [{
      source: { kind: 'provider-billing', providerId: 'agent-1', attemptId: 'billing-1' },
      currency: null,
      amount: null,
    }],
  }
  const result = {
    contractVersion: CONTRACT_VERSION,
    runId: 'run-1',
    requestId: request.requestId,
    agentId: request.agentId,
    nativeRunId: 'native-run-1',
    status: 'completed',
    stopReason: 'completed',
    output: [{ type: 'text', text: 'Fixture result.' }],
    requestedModel: request.model,
    selectedModel: request.model,
    reportedModel: 'wire-model-a',
    usage,
    cost,
    externalSession,
    error: null,
    cleanup: 'quiescent',
  }
  const event = {
    contractVersion: CONTRACT_VERSION,
    runId: 'run-1',
    sequence: 1,
    occurredAtMs: 1000,
    kind: 'started',
    metadata: { phase: 'startup' },
  }
  const run = {
    contractVersion: CONTRACT_VERSION,
    runId: 'run-1',
    requestId: request.requestId,
    agentId: request.agentId,
    nativeRunId: 'native-run-1',
    acceptedScope: JSON.parse(JSON.stringify(scopeTicket)),
    result: Promise.resolve(result),
    events: { status: 'unsupported' },
    cancel() {},
    dispose() {},
  }
  const provider = {
    contractVersion: CONTRACT_VERSION,
    id: 'agent-1',
    runtime: 'fixture-runtime',
    version: '1.0.0',
    discover() { return capabilities },
    start() { return run },
  }
  return {
    binding,
    authorization,
    scopeTicket,
    request,
    capabilities,
    agentAuthorization,
    modelAuthorization,
    localityPolicy,
    externalSession,
    usage,
    cost,
    result,
    event,
    run,
    provider,
    disclosure: [{ type: 'text', text: 'Authorized fixture disclosure.' }],
  }
}
