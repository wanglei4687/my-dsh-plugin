import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acceptAgentResult,
  acceptAgentRun,
  authorizeResume,
  beginAgentRun,
  createContractFixtures,
  scopeTicketFromTrustedBinding,
  validateAgentCapabilities,
  validateAgentProvider,
  validateAgentResult,
  validateAgentRun,
} from '../contracts/index.js'
import {
  CODEX_ADAPTER_LIMITATIONS,
  createCodexAdapter,
  createCodexCapabilities,
} from '../adapters/codex.js'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function captureError(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  assert.fail('expected rejection')
}

function makeSnapshotsForStandalone(agentId = 'codex-test') {
  const base = createContractFixtures()
  const binding = base.binding
  const authorization = { ...base.authorization }
  return {
    binding,
    authorization,
    agentAuthorization: { strictAgent: agentId, state: 'supported', authorizationRevision: authorization.revision },
    modelAuthorization: { strictModel: null, state: 'supported', authorizationRevision: authorization.revision },
    localityPolicy: {
      execution: { location: 'local', state: 'supported' },
      inference: { location: 'remote', state: 'supported' },
      authorizationRevision: authorization.revision,
    },
  }
}

function makeStandaloneRequest(snap, overrides = {}) {
  return {
    ...structuredClone(createContractFixtures().request),
    agentId: snap.agentAuthorization.strictAgent,
    model: null,
    scopeTicket: scopeTicketFromTrustedBinding({ binding: snap.binding, authorization: snap.authorization }).value,
    workspaceBinding: { bindingId: snap.binding.bindingId, revision: snap.binding.revision, workspaceId: snap.binding.workspace.id },
    parentSessionBinding: { ...snap.binding.parentSession },
    locality: { execution: 'local', inference: 'remote' },
    deadlineMs: Date.now() + 60_000,
    ...overrides,
  }
}

function standaloneParent(snap) {
  const id = snap.binding.parentSession.id
  return { id, session: { id } }
}

function trustedNativeOptions(startActivation, model = null) {
  const nativeProvider = { name: 'codex' }
  return {
    subagents: { startActivation, getProvider: () => nativeProvider },
    nativeAttestation: { provider: nativeProvider, permissionMode: 'never', model },
  }
}

function makeHarness(options = {}) {
  const base = createContractFixtures()
  const rootDir = mkdtempSync(join(tmpdir(), 'codex-02a-unit-'))
  const workspaceA = join(rootDir, 'ws-a')
  const workspaceB = join(rootDir, 'ws-b')
  const agentId = options.id ?? 'codex-test'
  const binding = structuredClone(base.binding)
  binding.bindingId = 'binding-a'
  binding.workspace = { id: 'workspace-a', normalizedPath: '/decoy/binding/normalizedPath' }
  const authorization = {
    bindingId: binding.bindingId,
    operation: 'agent.execute',
    decision: 'allow',
    revision: 'auth-rev-1',
  }
  const ticketResult = scopeTicketFromTrustedBinding({ binding, authorization })
  assert.equal(ticketResult.ok, true)
  const request = {
    ...structuredClone(base.request),
    requestId: 'request-1',
    agentId,
    scopeTicket: ticketResult.value,
    task: [{ type: 'text', text: 'task one' }],
    workspaceBinding: { bindingId: binding.bindingId, revision: binding.revision, workspaceId: binding.workspace.id },
    parentSessionBinding: { ...binding.parentSession },
    model: null,
    deadlineMs: Date.now() + 60_000,
    locality: { execution: 'local', inference: 'remote' },
    ...options.requestOverrides,
  }

  const state = {
    binding,
    authorization,
    agentAuthorization: {
      strictAgent: agentId, state: 'supported', authorizationRevision: authorization.revision,
      ...options.agentAuthorizationOverrides,
    },
    modelAuthorization: {
      strictModel: null, state: 'supported', authorizationRevision: authorization.revision,
      ...options.modelAuthorizationOverrides,
    },
    localityPolicy: {
      execution: { location: 'local', state: 'supported' },
      inference: { location: 'remote', state: 'supported' },
      authorizationRevision: authorization.revision,
      ...options.localityPolicyOverrides,
    },
    workspacePaths: { 'binding-a': workspaceA, ...options.workspacePaths },
    autoSettle: options.autoSettle ?? 'complete',
  }

  const nativeStarts = []
  const fakeActivations = []
  const subprocessCalls = []
  const snapshotPhases = []
  const workspaceCalls = []
  let nativeSeq = 0

  const nativeProvider = { name: options.nativeProviderName ?? 'codex-native' }
  let registeredNativeProvider = nativeProvider
  const fakeSubagents = {
    getProvider(name) { return name === nativeProvider.name ? registeredNativeProvider : undefined },
    startActivation(spec) {
      if (options.startActivation) return options.startActivation(spec)
      const index = ++nativeSeq
      const done = deferred()
      let settled = false
      const settle = value => { settled = true; done.resolve(value) }
      const record = {
        index,
        spec,
        childId: `native-child-${index}`,
        done,
        disposeCalls: 0,
      }
      if (state.autoSettle === 'complete') {
        settle({ output: [{ type: 'text', text: `answer ${index}` }], stopReason: 'completed' })
      } else if (state.autoSettle === 'preset-aborted') {
        settle({ output: [{ type: 'text', text: 'partial secret output' }], stopReason: 'aborted' })
      } else if (typeof state.autoSettle === 'object' && state.autoSettle !== null) {
        settle(state.autoSettle)
      }
      const activation = {
        childId: record.childId,
        result: done.promise,
        dispose: async () => {
          record.disposeCalls += 1
          if (state.autoSettle === 'abort-on-dispose' && !settled) {
            settle({ output: [{ type: 'text', text: 'partial secret output' }], stopReason: 'aborted' })
          }
          if (options.onFakeDispose) await options.onFakeDispose(record)
        },
      }
      record.activation = activation
      nativeStarts.push(record)
      fakeActivations.push(activation)
      return Promise.resolve(activation)
    },
  }

  const controller = createCodexAdapter({
    subagents: fakeSubagents,
    subprocess: { spawn(...args) { subprocessCalls.push(args); throw new Error('direct spawn forbidden') } },
    id: agentId,
    nativeProviderName: options.nativeProviderName ?? 'codex-native',
    staticModel: options.staticModel,
    inferenceLocation: options.inferenceLocation ?? 'remote',
    permissionMode: options.permissionMode,
    allowedPermissionModes: options.allowedPermissionModes,
    capabilitiesOverride: options.capabilitiesOverride,
    nativeAttestation: {
      provider: nativeProvider,
      permissionMode: 'never',
      model: options.staticModel ?? null,
    },
    parent: options.parent ?? {
      id: binding.parentSession.id,
      session: { id: binding.parentSession.id },
    },
    now: options.now ?? (() => Date.now()),
    createRunId: options.createRunId,
    resolveSnapshots: async ({ phase, request, signal }) => {
      snapshotPhases.push(phase)
      if (options.onResolveSnapshots) await options.onResolveSnapshots(phase, state, request, signal)
      return {
        binding: state.binding,
        authorization: state.authorization,
        agentAuthorization: state.agentAuthorization,
        modelAuthorization: state.modelAuthorization,
        localityPolicy: state.localityPolicy,
      }
    },
    resolveWorkspace: ({ workspaceBinding, request, signal }) => {
      workspaceCalls.push(workspaceBinding)
      if (options.resolveWorkspace) return options.resolveWorkspace({ workspaceBinding, state, rootDir, request, signal })
      return state.workspacePaths[workspaceBinding.bindingId]
    },
    resolveParent: options.resolveParent
      ? args => options.resolveParent({ ...args, state })
      : undefined,
  })

  return {
    ...controller,
    request,
    binding,
    authorization,
    state,
    workspaceA,
    workspaceB,
    rootDir,
    nativeStarts,
    fakeActivations,
    subprocessCalls,
    snapshotPhases,
    workspaceCalls,
    setNativeProvider(provider) { registeredNativeProvider = provider },
    cleanup() {
      rmSync(rootDir, { recursive: true, force: true })
    },
  }
}

function editRequest(h, changes) {
  const next = { ...structuredClone(h.request), ...changes }
  if (changes.scopeTicket) next.scopeTicket = structuredClone(changes.scopeTicket)
  return next
}

test('provider and capabilities pass frozen validation and advertise honest unsupported surface', t => {
  const h = makeHarness({ staticModel: 'fixture-static-model' })
  t.after(() => h.cleanup())
  assert.equal(validateAgentProvider(h.provider).ok, true)
  const caps = h.provider.discover()
  assert.equal(validateAgentCapabilities(caps).ok, true)
  assert.deepEqual(caps.content, { text: true, image: false, resource: false })
  assert.equal(caps.operations.submit, 'supported')
  assert.equal(caps.operations.finalResult, 'supported')
  assert.equal(caps.operations.cancel, 'supported')
  assert.equal(caps.operations.dispose, 'supported')
  for (const op of ['explicitModel', 'resume', 'structuredEvents', 'usage', 'cost']) {
    assert.equal(caps.operations[op], 'unsupported', op)
  }
  assert.deepEqual(caps.eventKinds, [])
  assert.deepEqual(caps.limitations, [...CODEX_ADAPTER_LIMITATIONS])
  assert.equal(caps.executionLocation, 'local')
  assert.equal(caps.inferenceLocation, 'remote')
  caps.operations.submit = 'denied'
  assert.equal(h.provider.discover().operations.submit, 'supported')
  const resumeDenied = authorizeResume({
    request: h.request, runId: 'resume-run-1', accepted: {},
    binding: h.binding, authorization: h.authorization,
    agentAuthorization: h.state.agentAuthorization, modelAuthorization: h.state.modelAuthorization,
    localityPolicy: h.state.localityPolicy, capabilities: h.provider.discover(), nowMs: Date.now(),
  })
  assert.equal(resumeDenied.ok, false)
  assert.equal(resumeDenied.error.category, 'unsupported')
  assert.equal(resumeDenied.error.details[0].field, 'operations.resume')
})

test('static model run completes full trusted chain with accepted result and authorized disclosure', async t => {
  const h = makeHarness({ staticModel: 'fixture-static-model' })
  t.after(() => { void h.dispose(); h.cleanup() })
  const run = await h.provider.start(h.request)
  assert.equal(validateAgentRun(run).ok, true)
  assert.equal(run.events.status, 'unsupported')
  assert.equal(run.nativeRunId, 'native-child-1')
  assert.equal(run.acceptedScope.bindingId, 'binding-a')
  const result = await run.result
  assert.equal(validateAgentResult(result).ok, true)
  assert.equal(result.status, 'completed')
  assert.equal(result.stopReason, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'answer 1' }])
  assert.equal(result.requestedModel, null)
  assert.equal(result.selectedModel, 'fixture-static-model')
  assert.equal(result.reportedModel, null)
  assert.equal(result.nativeRunId, 'native-child-1')
  assert.equal(result.externalSession, null)
  assert.equal(result.cleanup, 'quiescent')
  assert.deepEqual(result.usage, { coverage: 'unknown', sources: [] })
  assert.deepEqual(result.cost, { coverage: 'unknown', sources: [] })

  assert.equal(h.nativeStarts.length, 1)
  const spec = h.nativeStarts[0].spec
  assert.equal(spec.cwd, h.workspaceA)
  assert.equal(spec.provider, 'codex-native')
  assert.equal(spec.delivery, 'caller')
  assert.deepEqual(spec.prompt, [{ type: 'text', text: 'task one' }])
  for (const forbidden of ['agentOptions', 'outputSchema', 'maxDepth', 'childId', 'name', 'env']) {
    assert.equal(forbidden in spec, false, forbidden)
  }
  assert.ok(h.snapshotPhases.includes('begin') && h.snapshotPhases.includes('disclose'))
  assert.equal(h.subprocessCalls.length, 0)

  const other = await h.provider.start(editRequest(h, { requestId: 'request-2', task: [{ type: 'text', text: 'task two' }] }))
  const otherResult = await other.result
  assert.notEqual(other.runId, run.runId)
  assert.notEqual(other.nativeRunId, run.nativeRunId)
  assert.equal(h.nativeStarts[1].spec.prompt[0].text, 'task two')
  assert.ok(!JSON.stringify(h.nativeStarts[1].spec.prompt).includes('answer 1'))
  assert.notDeepEqual(result.output, otherResult.output)
})

test('native default model without static override keeps selectedModel null and usage/cost unknown', async t => {
  const h = makeHarness()
  t.after(() => { void h.dispose(); h.cleanup() })
  const run = await h.provider.start(h.request)
  const result = await run.result
  assert.equal(result.status, 'completed')
  assert.equal(result.selectedModel, null)
  assert.equal(result.reportedModel, null)
  assert.equal(result.usage.coverage, 'unknown')
  assert.equal(result.cost.coverage, 'unknown')
})

test('non-strict preferred model combination runs static model while strict or per-call model stops pre-side-effect', async t => {
  const preferred = makeHarness({ staticModel: 'fixture-static-model' })
  t.after(() => { void preferred.dispose(); preferred.cleanup() })
  const run = await preferred.provider.start(preferred.request)
  const result = await run.result
  assert.equal(result.status, 'completed')
  assert.equal(result.selectedModel, 'fixture-static-model')

  const strictMismatch = makeHarness({
    staticModel: 'fixture-static-model',
    modelAuthorizationOverrides: { strictModel: 'fixture-static-model' },
  })
  t.after(() => strictMismatch.cleanup())
  const strictErr = await captureError(strictMismatch.provider.start(strictMismatch.request))
  assert.equal(strictErr.agentError.category, 'model-unauthorized')
  assert.equal(strictMismatch.nativeStarts.length, 0)
  assert.equal(strictMismatch.subprocessCalls.length, 0)

  for (const strictModel of [null, 'fixture-static-model']) {
    const explicit = makeHarness({
      staticModel: 'fixture-static-model',
      modelAuthorizationOverrides: { strictModel },
      requestOverrides: { model: 'fixture-static-model' },
    })
    t.after(() => explicit.cleanup())
    const error = await captureError(explicit.provider.start(explicit.request))
    assert.ok(['unsupported', 'model-unauthorized'].includes(error.agentError.category), error.agentError.category)
    assert.equal(explicit.nativeStarts.length, 0)
  }

  const deniedModel = makeHarness({ modelAuthorizationOverrides: { state: 'denied' } })
  t.after(() => deniedModel.cleanup())
  const deniedErr = await captureError(deniedModel.provider.start(deniedModel.request))
  assert.equal(deniedErr.agentError.category, 'model-unauthorized')
  assert.equal(deniedModel.nativeStarts.length, 0)
})

test('agent and model denials are independent and start zero runs', async t => {
  const agentDenied = makeHarness({ agentAuthorizationOverrides: { state: 'denied' } })
  t.after(() => agentDenied.cleanup())
  assert.equal((await captureError(agentDenied.provider.start(agentDenied.request))).agentError.category, 'agent-unauthorized')
  assert.equal(agentDenied.nativeStarts.length, 0)

  const strictAgentMismatch = makeHarness({ agentAuthorizationOverrides: { strictAgent: 'other-agent' } })
  t.after(() => strictAgentMismatch.cleanup())
  assert.equal((await captureError(strictAgentMismatch.provider.start(strictAgentMismatch.request))).agentError.category, 'agent-unauthorized')
  assert.equal(strictAgentMismatch.nativeStarts.length, 0)

  const providerMismatch = makeHarness({ requestOverrides: { agentId: 'different-agent' } })
  t.after(() => providerMismatch.cleanup())
  assert.equal((await captureError(providerMismatch.provider.start(providerMismatch.request))).agentError.category, 'agent-unauthorized')
  assert.equal(providerMismatch.nativeStarts.length, 0)
})

test('scope, binding and revision mismatches or caller raw paths start nothing', async t => {
  const crossOwner = makeHarness()
  crossOwner.state.binding.principal.subjectId = 'owner-2'
  const crossProject = makeHarness()
  crossProject.state.binding.project.key = 'project-2'
  const crossWorkspace = makeHarness()
  crossWorkspace.state.binding.workspace.id = 'workspace-2'
  const staleAuth = makeHarness()
  staleAuth.state.authorization.revision = 'auth-rev-2'
  const denyAuth = makeHarness()
  denyAuth.state.authorization.decision = 'deny'
  const cases = [crossOwner, crossProject, crossWorkspace, staleAuth, denyAuth]

  for (const h of cases) {
    t.after(() => h.cleanup())
    const error = await captureError(h.provider.start(h.request))
    assert.equal(error.agentError.category, 'denied', JSON.stringify(error.agentError))
    assert.equal(h.nativeStarts.length, 0)
  }

  const wrongWorkspaceBinding = makeHarness()
  t.after(() => wrongWorkspaceBinding.cleanup())
  const wbReq = editRequest(wrongWorkspaceBinding, {
    workspaceBinding: { bindingId: 'binding-other', revision: wrongWorkspaceBinding.binding.revision, workspaceId: 'workspace-other' },
  })
  assert.equal((await captureError(wrongWorkspaceBinding.provider.start(wbReq))).agentError.category, 'denied')
  assert.equal(wrongWorkspaceBinding.nativeStarts.length, 0)

  const rawPath = makeHarness()
  t.after(() => rawPath.cleanup())
  const rawError = await captureError(rawPath.provider.start({ ...rawPath.request, cwd: rawPath.workspaceB, path: rawPath.workspaceB }))
  assert.equal(rawError.agentError.category, 'invalid-request')
  assert.equal(rawPath.nativeStarts.length, 0)
  assert.equal(rawPath.workspaceCalls.length, 0)
})

test('trusted resolver is the sole workspace path source and invalid resolver outputs fail closed', async t => {
  let h
  h = makeHarness({ resolveWorkspace: () => h.workspaceB })
  t.after(() => h.cleanup())
  const run = await h.provider.start(h.request)
  await run.result
  assert.equal(h.nativeStarts[0].spec.cwd, h.workspaceB)
  assert.notEqual(h.nativeStarts[0].spec.cwd, h.binding.workspace.normalizedPath)

  const relative = makeHarness({ resolveWorkspace: () => 'relative/path' })
  t.after(() => relative.cleanup())
  assert.equal((await captureError(relative.provider.start(relative.request))).agentError.category, 'invalid-request')
  assert.equal(relative.nativeStarts.length, 0)

  const throwing = makeHarness({ resolveWorkspace: () => { throw new Error('resolver secret /private/agent00') } })
  t.after(() => throwing.cleanup())
  const throwErr = await captureError(throwing.provider.start(throwing.request))
  assert.equal(throwErr.agentError.category, 'denied')
  assert.ok(!JSON.stringify(throwErr.agentError).includes('secret'))
  assert.equal(throwing.nativeStarts.length, 0)
})

test('execution and inference locality policy and caller constraints fail before side effects', async t => {
  const mk = (overrides, requestLocality) => makeHarness({
    localityPolicyOverrides: overrides,
    requestOverrides: requestLocality ? { locality: requestLocality } : {},
  })
  const cases = [
    mk({ execution: { location: 'remote', state: 'supported' } }),
    mk({ execution: { location: null, state: 'unknown' } }),
    mk({ execution: { location: 'local', state: 'unsupported' } }),
    mk({ execution: { location: 'local', state: 'denied' } }),
    mk({ inference: { location: 'local', state: 'supported' } }),
    mk({ inference: { location: null, state: 'unknown' } }),
    mk({ authorizationRevision: 'stale-locality-rev' }),
    mk({}, { execution: 'remote', inference: 'remote' }),
    mk({}, { execution: 'local', inference: 'local' }),
  ]
  for (const h of cases) {
    t.after(() => h.cleanup())
    const error = await captureError(h.provider.start(h.request))
    assert.ok(['denied', 'unsupported', 'unknown'].includes(error.agentError.category), JSON.stringify(error.agentError))
    assert.equal(h.nativeStarts.length, 0)
    assert.equal(h.subprocessCalls.length, 0)
  }
})

test('unsupported, unknown and denied operation states reject before startup without fallback', async () => {
  for (const op of ['submit', 'finalResult']) {
    for (const state of ['unsupported', 'unknown', 'denied']) {
      const h = makeHarness({ capabilitiesOverride: { operations: { [op]: state } } })
      const error = await captureError(h.provider.start(h.request))
      assert.equal(error.agentError.category, state, `${op}=${state}`)
      assert.equal(h.nativeStarts.length, 0)
      assert.equal(h.subprocessCalls.length, 0)
      assert.equal(h.provider.discover().operations.resume, 'unsupported')
      h.cleanup()
    }
  }
})

test('image and resource blocks in task, snapshot or grant are rejected before startup', async t => {
  const image = { type: 'image', mediaType: 'image/png', data: 'AA==' }
  const resource = { type: 'resource', uri: 'file:///secret', mimeType: 'text/plain' }
  const variants = [
    { task: [image] },
    { task: [{ type: 'text', text: 'ok' }], contextSnapshot: { snapshotId: 's1', revision: 1, content: [image] } },
    { memoryGrant: { grantId: 'g1', revision: 1, content: [image] } },
    { task: [resource] },
  ]
  for (const changes of variants) {
    const h = makeHarness({ requestOverrides: changes })
    const error = await captureError(h.provider.start(h.request))
    assert.equal(error.agentError.category, 'unsupported')
    assert.equal(h.nativeStarts.length, 0)
    h.cleanup()
  }
  const textContext = makeHarness({
    requestOverrides: { contextSnapshot: { snapshotId: 's1', revision: 1, content: [{ type: 'text', text: 'ctx' }] } },
  })
  t.after(() => { void textContext.dispose(); textContext.cleanup() })
  const okRun = await textContext.provider.start(textContext.request)
  assert.equal((await okRun.result).status, 'completed')
  assert.deepEqual(textContext.nativeStarts[0].spec.prompt.map(b => b.text), ['task one', 'ctx'])
})

test('caller cancellation disposes exact activation and classifies cancelled without partial output', async t => {
  const h = makeHarness({ autoSettle: 'abort-on-dispose' })
  t.after(() => { void h.dispose(); h.cleanup() })
  const runA = await h.provider.start(h.request)
  const runB = await h.provider.start(editRequest(h, { requestId: 'request-b', task: [{ type: 'text', text: 'task b' }] }))
  await runA.cancel()
  await runA.cancel()
  const resultA = await runA.result
  await runB.cancel()
  const resultB = await runB.result
  assert.equal(resultA.status, 'cancelled')
  assert.equal(resultA.stopReason, 'cancelled')
  assert.equal(resultA.error.category, 'cancelled')
  assert.equal(resultA.cleanup, 'quiescent')
  assert.deepEqual(resultA.output, [])
  assert.equal(validateAgentResult(resultA).ok, true)
  assert.equal(h.nativeStarts[0].disposeCalls, 1)
  assert.equal(h.nativeStarts[1].disposeCalls, 1)
  assert.equal(resultB.status, 'cancelled')
  assert.equal(resultB.nativeRunId, 'native-child-2')
  assert.notEqual(resultA.nativeRunId, resultB.nativeRunId)
})

test('trusted wall-clock deadline disposes exact activation and reports timeout over native aborted', async t => {
  const h = makeHarness({ autoSettle: 'abort-on-dispose' })
  t.after(() => { void h.dispose(); h.cleanup() })
  const req = editRequest(h, { deadlineMs: Date.now() + 80 })
  const run = await h.provider.start(req)
  const result = await run.result
  assert.equal(result.status, 'timeout')
  assert.equal(result.stopReason, 'deadline')
  assert.equal(result.error.category, 'timeout')
  assert.equal(result.cleanup, 'quiescent')
  assert.deepEqual(result.output, [])
  assert.equal(validateAgentResult(result).ok, true)
  assert.equal(h.nativeStarts[0].disposeCalls, 1)

  const longDeadline = makeHarness({ autoSettle: 'complete' })
  t.after(() => { void longDeadline.dispose(); longDeadline.cleanup() })
  const longRun = await longDeadline.provider.start(editRequest(longDeadline, { deadlineMs: Date.now() + 1e12 }))
  assert.equal((await longRun.result).status, 'completed')
})

test('deadline or cancellation during startup leaves no unpublished or late activation', async () => {
  const snap = makeSnapshotsForStandalone()
  const abortAware = createCodexAdapter({
    ...trustedNativeOptions(spec => new Promise((resolve, reject) => {
      spec.signal.addEventListener('abort', () => reject(new Error('startup aborted')), { once: true })
    })),
    id: 'codex-test',
    resolveSnapshots: () => snap,
    resolveWorkspace: () => '/tmp',
    parent: standaloneParent(snap),
  })
  await assert.rejects(
    abortAware.provider.start(makeStandaloneRequest(snap, { deadlineMs: Date.now() + 60 })),
    error => error.agentError?.category === 'timeout',
  )
  await abortAware.dispose()

  let lateDisposed = 0
  const lateAdapter = createCodexAdapter({
    ...trustedNativeOptions(async () => {
      await new Promise(resolve => setTimeout(resolve, 90))
      return {
        childId: 'late-child-1',
        result: new Promise(() => {}),
        async dispose() { lateDisposed += 1 },
      }
    }),
    id: 'codex-test',
    resolveSnapshots: () => snap,
    resolveWorkspace: () => '/tmp',
    parent: standaloneParent(snap),
  })
  await assert.rejects(
    lateAdapter.provider.start(makeStandaloneRequest(snap, { deadlineMs: Date.now() + 60 })),
    error => error.agentError?.category === 'timeout',
  )
  await lateAdapter.dispose()
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(lateDisposed, 1)
})

test('external signal abort pre-start and post-start both stop cleanly', async t => {
  const pre = makeHarness()
  t.after(() => { void pre.dispose(); pre.cleanup() })
  const controller = new AbortController()
  controller.abort()
  const err = await captureError(pre.provider.start(pre.request, controller.signal))
  assert.equal(err.agentError.category, 'cancelled')
  assert.equal(pre.nativeStarts.length, 0)
  assert.equal(pre.snapshotPhases.length, 0)

  const post = makeHarness({ autoSettle: 'abort-on-dispose' })
  t.after(() => { void post.dispose(); post.cleanup() })
  const signalController = new AbortController()
  const run = await post.provider.start(post.request, signalController.signal)
  signalController.abort()
  const result = await run.result
  assert.equal(result.status, 'cancelled')
  assert.equal(result.cleanup, 'quiescent')
  assert.equal(post.nativeStarts[0].disposeCalls, 1)
})

test('native failures map to neutral sanitized categories without raw provider text or canaries', async () => {
  const cases = [
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: transport; HTTP status: 502) AGENT00_PRIVATE_CANARY /private/agent00' }, 'transport', 'error'],
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: process; category: process; exit code: 17) SECRET_TOKEN' }, 'process', 'error'],
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: limit)' }, 'remote-limit', 'remote-limit'],
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: service)' }, 'unavailable', 'error'],
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: access-policy)' }, 'denied', 'denied'],
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: invalid-result)' }, 'invalid-result', 'error'],
    [{ stopReason: 'error', output: [], diagnostic: 'Product subagent failure (product: Codex; stage: turn; category: product-error; HTTP status: 503) AGENT00_PRIVATE_CANARY' }, 'unavailable', 'error'],
    [{ stopReason: 'refusal', output: [] }, 'refusal', 'refusal'],
    [{ stopReason: 'max-tokens', output: [] }, 'remote-limit', 'remote-limit'],
  ]
  for (const [nativeResult, expectedCategory, expectedStop] of cases) {
    const h = makeHarness({ autoSettle: nativeResult })
    const run = await h.provider.start(h.request)
    const result = await run.result
    assert.equal(result.status, 'failed')
    assert.equal(result.stopReason, expectedStop)
    assert.equal(result.error.category, expectedCategory)
    assert.equal(validateAgentResult(result).ok, true)
    assert.deepEqual(result.output, [])
    assert.ok(!JSON.stringify(result).includes('AGENT00_PRIVATE_CANARY'))
    assert.ok(!JSON.stringify(result).includes('SECRET_TOKEN'))
    assert.ok(!JSON.stringify(result).includes('/private/agent00'))
    h.cleanup()
  }

  const snap = makeSnapshotsForStandalone()
  const failing = createCodexAdapter({
    ...trustedNativeOptions(() => Promise.reject(Object.assign(new Error('spawn failed SECRET_TOKEN /private/agent00'), { code: 'NO_PROVIDER' }))),
    id: 'codex-test',
    resolveSnapshots: () => snap,
    resolveWorkspace: () => '/tmp',
    parent: standaloneParent(snap),
  })
  const err = await captureError(failing.provider.start(makeStandaloneRequest(snap)))
  assert.equal(err.agentError.category, 'unavailable')
  assert.ok(!JSON.stringify(err.agentError).includes('SECRET_TOKEN'))
  assert.ok(!err.message.includes('SECRET_TOKEN'))
  await failing.dispose()
})

test('cleanup failure and rejected native teardown never report completed success', async t => {
  const h = makeHarness({
    autoSettle: 'complete',
    onFakeDispose: () => Promise.reject(new Error('teardown failed SECRET_TOKEN')),
  })
  t.after(() => h.cleanup())
  const run = await h.provider.start(h.request)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.stopReason, 'cleanup')
  assert.equal(result.error.category, 'cleanup')
  assert.equal(result.cleanup, 'incomplete')
  assert.deepEqual(result.output, [])
  assert.equal(validateAgentResult(result).ok, true)
  assert.ok(!JSON.stringify(result).includes('SECRET_TOKEN'))
})

test('disclosure policy denial, revocation and limits release zero unauthorized content', async t => {
  const policyDenied = makeHarness()
  t.after(() => { void policyDenied.dispose(); policyDenied.cleanup() })
  const reqDenied = editRequest(policyDenied, {
    disclosurePolicy: { content: { text: false, image: false, resource: false }, includeUsage: false, includeCost: false },
  })
  const deniedRun = await policyDenied.provider.start(reqDenied)
  const deniedResult = await deniedRun.result
  assert.equal(deniedResult.status, 'failed')
  assert.equal(deniedResult.stopReason, 'denied')
  assert.equal(deniedResult.error.category, 'denied')
  assert.deepEqual(deniedResult.output, [])
  assert.equal(validateAgentResult(deniedResult).ok, true)

  const revoked = makeHarness({
    autoSettle: 'manual',
    onResolveSnapshots: (phase, state) => {
      if (phase === 'disclose') state.authorization = { ...state.authorization, decision: 'deny', revision: 'auth-rev-2' }
    },
  })
  t.after(() => { void revoked.dispose(); revoked.cleanup() })
  const revRun = await revoked.provider.start(editRequest(revoked, {}))
  revoked.state.binding.principal.subjectId = 'different-owner'
  revoked.nativeStarts[0].done.resolve({ output: [{ type: 'text', text: 'MUST_NOT_DISCLOSE_CANARY' }], stopReason: 'completed' })
  const revResult = await revRun.result
  assert.equal(revResult.status, 'failed')
  assert.deepEqual(revResult.output, [])
  assert.equal(validateAgentResult(revResult).ok, true)
  assert.ok(!JSON.stringify(revResult).includes('MUST_NOT_DISCLOSE_CANARY'))

  const limited = makeHarness({
    autoSettle: { stopReason: 'completed', output: [{ type: 'text', text: 'x'.repeat(200) }] },
  })
  t.after(() => { void limited.dispose(); limited.cleanup() })
  const limitedReq = editRequest(limited, {
    limits: { ...limited.request.limits, maxDisclosureBytes: 50 },
  })
  const limitedRun = await limited.provider.start(limitedReq)
  const limitedResult = await limitedRun.result
  assert.deepEqual(limitedResult.output, [])
  assert.equal(validateAgentResult(limitedResult).ok, true)
})

test('oversized native output fails closed through acceptAgentResult fallback', async t => {
  const h = makeHarness({
    autoSettle: { stopReason: 'completed', output: [{ type: 'text', text: 'y'.repeat(5000) }] },
  })
  t.after(() => { void h.dispose(); h.cleanup() })
  const req = editRequest(h, { limits: { ...h.request.limits, maxOutputBytes: 100 } })
  const run = await h.provider.start(req)
  const result = await run.result
  assert.equal(result.status, 'failed')
  assert.equal(result.error.category, 'invalid-result')
  assert.deepEqual(result.output, [])
  assert.equal(validateAgentResult(result).ok, true)
})

test('opaque accepted record binding rejects cross-run and forged accepted identities', async t => {
  const h = makeHarness()
  t.after(() => { void h.dispose(); h.cleanup() })
  const runA = await h.provider.start(h.request)
  const resultA = await runA.result
  const runB = await h.provider.start(editRequest(h, { requestId: 'request-2', task: [{ type: 'text', text: 'other' }] }))
  const resultB = await runB.result

  const snap = {
    binding: h.binding,
    authorization: h.authorization,
    agentAuthorization: h.state.agentAuthorization,
    modelAuthorization: h.state.modelAuthorization,
    localityPolicy: h.state.localityPolicy,
  }
  const decision = beginAgentRun({
    request: h.request, runId: runA.runId, ...snap,
    capabilities: h.provider.discover(), nowMs: Date.now(),
  })
  assert.equal(decision.ok, true)
  const acceptedA = acceptAgentRun({ decision, request: h.request, run: runA }).value
  assert.equal(acceptAgentResult({ result: resultB, accepted: acceptedA }).ok, false)
  assert.equal(acceptAgentResult({ result: { ...resultA, nativeRunId: 'other-native' }, accepted: acceptedA }).ok, false)
  assert.equal(acceptAgentResult({ result: resultA, accepted: structuredClone(acceptedA) }).ok, false)
  assert.equal(acceptAgentResult({ result: resultA, accepted: {} }).ok, false)
})

test('post-completion cancel/dispose are idempotent and controller dispose drains active runs', async t => {
  const completed = makeHarness({ autoSettle: 'complete' })
  t.after(() => { void completed.dispose(); completed.cleanup() })
  const doneRun = await completed.provider.start(completed.request)
  const doneResult = await doneRun.result
  assert.equal(doneResult.status, 'completed')
  await doneRun.cancel()
  await doneRun.dispose()
  await doneRun.dispose()
  assert.equal(hDisposals(completed), 1)
  assert.deepEqual(await doneRun.result, doneResult)

  const h = makeHarness({ autoSettle: 'abort-on-dispose' })
  t.after(() => h.cleanup())
  const heldA = await h.provider.start(h.request)
  const heldB = await h.provider.start(editRequest(h, { requestId: 'request-2' }))
  await h.dispose()
  const [resA, resB] = await Promise.all([heldA.result, heldB.result])
  assert.equal(resA.status, 'cancelled')
  assert.equal(resB.status, 'cancelled')
  assert.equal(resA.cleanup, 'quiescent')
  assert.equal(resB.cleanup, 'quiescent')
  const after = await captureError(h.provider.start(h.request))
  assert.equal(after.agentError.category, 'cancelled')
  assert.equal(after.agentError.details[0].reason, 'disposed')
  assert.equal(h.nativeStarts.length, 2)
  await h.dispose()
})

function hDisposals(h) {
  return h.nativeStarts[0].disposeCalls
}

test('run control helper enforces exact runId and provider identity before cancel or dispose', async t => {
  const h = makeHarness({ autoSettle: 'abort-on-dispose' })
  t.after(() => { void h.dispose(); h.cleanup() })
  const runA = await h.provider.start(h.request)
  const runB = await h.provider.start(editRequest(h, { requestId: 'request-2' }))
  const cross = await h.control({ action: 'cancel', run: runA, runId: runB.runId })
  assert.equal(cross.ok, false)
  assert.equal(cross.error.category, 'denied')
  assert.equal(h.nativeStarts[0].disposeCalls, 0)
  const wrongProvider = await h.control({ action: 'cancel', run: { ...runA, agentId: 'other-agent' }, runId: runA.runId })
  assert.equal(wrongProvider.ok, false)
  assert.equal(wrongProvider.error.category, 'agent-unauthorized')
  await h.control({ action: 'cancel', run: runA, runId: runA.runId })
  assert.equal((await runA.result).status, 'cancelled')
  await runB.cancel()
})

test('native start failures map codes to unavailable or unsupported and in-flight signal abort cancels startup', async () => {
  const snap = makeSnapshotsForStandalone()
  for (const [code, category] of [
    ['NO_PROVIDER', 'unavailable'], ['PROVIDER_CHANGED', 'unavailable'], ['UNSUPPORTED_CAPABILITY', 'unsupported'],
  ]) {
    const adapter = createCodexAdapter({
      ...trustedNativeOptions(() => Promise.reject(Object.assign(new Error('raw detail SECRET_TOKEN'), { code }))),
      id: 'codex-test', resolveSnapshots: () => snap, resolveWorkspace: () => '/tmp', parent: standaloneParent(snap),
    })
    const err = await captureError(adapter.provider.start(makeStandaloneRequest(snap)))
    assert.equal(err.agentError.category, category)
    assert.ok(!JSON.stringify(err.agentError).includes('SECRET_TOKEN'))
    await adapter.dispose()
  }

  let startCalls = 0
  const abortAdapter = createCodexAdapter({
    ...trustedNativeOptions(spec => {
      startCalls += 1
      return new Promise((resolve, reject) => {
        spec.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }),
    id: 'codex-test', resolveSnapshots: () => snap, resolveWorkspace: async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      return '/tmp'
    }, parent: standaloneParent(snap),
  })
  const controller = new AbortController()
  const pending = abortAdapter.provider.start(makeStandaloneRequest(snap), controller.signal)
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(pending, error => error.agentError?.category === 'cancelled')
  assert.equal(startCalls, 0)
  await abortAdapter.dispose()
})

test('permission mode outside allowlist is rejected at adapter construction', () => {
  assert.throws(() => makeHarness({ permissionMode: 'dangerously-bypass-approvals-and-sandbox' }), /permission mode is not allowed/)
  assert.throws(() => makeHarness({ permissionMode: 'approve-for-me' }), /permission mode is not allowed/)
})


test('start owns a validated frozen request before resolver and post-publication caller mutation', async t => {
  let h
  h = makeHarness({
    autoSettle: 'manual',
    onResolveSnapshots: (phase, _state, request) => {
      if (phase === 'begin') {
        assert.ok(Object.isFrozen(request))
        assert.ok(Object.isFrozen(request.task))
        h.request.task[0].text = 'MUTATED_BEFORE_DISPATCH'
        h.request.requestId = 'mutated-request-id'
      }
    },
  })
  t.after(() => { void h.dispose(); h.cleanup() })
  const run = await h.provider.start(h.request)
  h.request.task[0].text = 'MUTATED_AFTER_PUBLICATION'
  h.request.disclosurePolicy.content.text = false
  h.request.deadlineMs = 0
  h.nativeStarts[0].done.resolve({ output: [{ type: 'text', text: 'owned-result' }], stopReason: 'completed' })
  const result = await run.result
  assert.equal(run.requestId, 'request-1')
  assert.equal(result.requestId, 'request-1')
  assert.equal(result.status, 'completed')
  assert.deepEqual(result.output, [{ type: 'text', text: 'owned-result' }])
  assert.deepEqual(h.nativeStarts[0].spec.prompt, [{ type: 'text', text: 'task one' }])
})

test('final begin after workspace and parent resolvers rejects revocation and binding changes before dispatch', async t => {
  const revoked = makeHarness({
    resolveParent: async ({ state }) => {
      await Promise.resolve()
      state.authorization = { ...state.authorization, decision: 'deny', revision: 'auth-rev-2' }
      return {
        id: state.binding.parentSession.id,
        session: { id: state.binding.parentSession.id },
      }
    },
  })
  t.after(() => revoked.cleanup())
  const revokedError = await captureError(revoked.provider.start(revoked.request))
  assert.equal(revokedError.agentError.category, 'denied')
  assert.equal(revokedError.agentError.details[0].field, 'authorization')
  assert.equal(revoked.nativeStarts.length, 0)
  assert.deepEqual(revoked.snapshotPhases, ['begin', 'begin'])

  const changed = makeHarness({
    resolveWorkspace: async ({ state, rootDir }) => {
      await Promise.resolve()
      state.binding = { ...state.binding, revision: 'binding-rev-2' }
      return join(rootDir, 'ws-a')
    },
  })
  t.after(() => changed.cleanup())
  const changedError = await captureError(changed.provider.start(changed.request))
  assert.equal(changedError.agentError.category, 'denied')
  assert.equal(changed.nativeStarts.length, 0)
  assert.deepEqual(changed.snapshotPhases, ['begin', 'begin'])
})

test('native parent must match both Agent id and session id in the final accepted scope', async t => {
  const expected = createContractFixtures().binding.parentSession.id
  for (const parent of [
    { id: 'wrong-agent', session: { id: expected } },
    { id: expected, session: { id: 'wrong-session' } },
    { id: expected },
  ]) {
    const h = makeHarness({ parent })
    t.after(() => h.cleanup())
    const error = await captureError(h.provider.start(h.request))
    assert.equal(error.agentError.category, 'denied')
    assert.equal(error.agentError.details[0].field, 'parentSession')
    assert.equal(h.nativeStarts.length, 0)
  }
})

test('abort, deadline and dispose cut off every resolver await and ignore hanging resolver completion', async t => {
  for (const phase of ['initial', 'workspace', 'parent', 'final']) {
    for (const mode of ['abort', 'deadline', 'dispose']) {
      const entered = deferred()
      let resolverSignal
      let h
      const wait = signal => {
        resolverSignal = signal
        entered.resolve()
        return new Promise(() => {})
      }
      h = makeHarness({
        onResolveSnapshots: (snapshotPhase, _state, _request, signal) => {
          const count = h.snapshotPhases.filter(value => value === 'begin').length
          if ((phase === 'initial' && count === 1) || (phase === 'final' && count === 2)) return wait(signal)
          return undefined
        },
        resolveWorkspace: phase === 'workspace' ? ({ signal }) => wait(signal) : undefined,
        resolveParent: phase === 'parent' ? ({ signal }) => wait(signal) : undefined,
      })
      t.after(() => h.cleanup())
      const external = new AbortController()
      const request = editRequest(h, mode === 'deadline' ? { deadlineMs: Date.now() + 20 } : {})
      const pending = h.provider.start(request, external.signal)
      await entered.promise
      if (mode === 'abort') external.abort()
      if (mode === 'dispose') void h.dispose()
      const error = await captureError(pending)
      assert.equal(error.agentError.category, mode === 'deadline' ? 'timeout' : 'cancelled', `${phase}/${mode}`)
      assert.equal(resolverSignal.aborted, true, `${phase}/${mode} signal`)
      assert.equal(h.nativeStarts.length, 0)
      await h.dispose()
    }
  }
})

test('unresponsive native start cannot hang cancellation or dispose and its late activation is disposed exactly once', async () => {
  const snap = makeSnapshotsForStandalone()
  const nativeEntered = deferred()
  const nativeActivation = deferred()
  let nativeSignal
  let disposeCalls = 0
  const adapter = createCodexAdapter({
    ...trustedNativeOptions(spec => {
      nativeSignal = spec.signal
      nativeEntered.resolve()
      return nativeActivation.promise
    }),
    id: 'codex-test',
    resolveSnapshots: () => snap,
    resolveWorkspace: () => '/tmp',
    parent: standaloneParent(snap),
  })
  const external = new AbortController()
  const pending = adapter.provider.start(makeStandaloneRequest(snap), external.signal)
  await nativeEntered.promise
  external.abort()
  const error = await captureError(pending)
  assert.equal(error.agentError.category, 'cancelled')
  assert.equal(nativeSignal.aborted, true)
  await adapter.dispose()
  nativeActivation.resolve({
    childId: 'late-after-dispose',
    result: new Promise(() => {}),
    async dispose() { disposeCalls += 1 },
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(disposeCalls, 1)
  await adapter.dispose()
  assert.equal(disposeCalls, 1)
})

test('native startup cutoff also wins before dispatch when an async resolver completes after abort', async () => {
  const snap = makeSnapshotsForStandalone()
  const workspace = deferred()
  let starts = 0
  const adapter = createCodexAdapter({
    ...trustedNativeOptions(() => { starts += 1 }),
    id: 'codex-test',
    resolveSnapshots: () => snap,
    resolveWorkspace: () => workspace.promise,
    parent: standaloneParent(snap),
  })
  const external = new AbortController()
  const pending = adapter.provider.start(makeStandaloneRequest(snap), external.signal)
  external.abort()
  workspace.resolve('/tmp')
  const error = await captureError(pending)
  assert.equal(error.agentError.category, 'cancelled')
  assert.equal(starts, 0)
  await adapter.dispose()
})

test('capability overrides cannot elevate unsupported operations or content and explicitModel stays unsupported', () => {
  for (const operation of ['structuredEvents', 'explicitModel', 'resume', 'usage', 'cost']) {
    assert.throws(
      () => createCodexCapabilities({ capabilitiesOverride: { operations: { [operation]: 'supported' } } }),
      /cannot override unsupported operation/,
    )
    assert.equal(createCodexCapabilities({
      capabilitiesOverride: { operations: { [operation]: 'unsupported' } },
    }).operations[operation], 'unsupported')
  }
  for (const type of ['image', 'resource']) {
    assert.throws(
      () => createCodexCapabilities({ capabilitiesOverride: { content: { [type]: true } } }),
      /cannot enable unsupported content/,
    )
  }
  const downgraded = createCodexCapabilities({
    capabilitiesOverride: { operations: { submit: 'denied' }, content: { text: false } },
  })
  assert.equal(downgraded.operations.submit, 'denied')
  assert.equal(downgraded.content.text, false)
})

test('direct construction requires a bound actual native provider with never permission attestation', () => {
  const snap = makeSnapshotsForStandalone()
  const common = {
    id: 'codex-test',
    resolveSnapshots: () => snap,
    resolveWorkspace: () => '/tmp',
    parent: standaloneParent(snap),
  }
  assert.throws(() => createCodexAdapter({
    ...common,
    subagents: { startActivation() {} },
  }), /trusted native registration/)
  const nativeProvider = { name: 'codex' }
  const subagents = { startActivation() {}, getProvider: () => nativeProvider }
  assert.throws(() => createCodexAdapter({
    ...common, subagents,
    nativeAttestation: { provider: {}, permissionMode: 'never', model: null },
  }), /trusted native registration/)
  assert.throws(() => createCodexAdapter({
    ...common, subagents,
    nativeAttestation: { provider: nativeProvider, permissionMode: 'approve-for-me', model: null },
  }), /trusted native registration/)
  assert.throws(() => createCodexAdapter({
    ...common, subagents,
    allowExplicitNonNeverPermissionMode: true,
    permissionMode: 'dangerously-bypass-approvals-and-sandbox',
    allowedPermissionModes: ['never', 'dangerously-bypass-approvals-and-sandbox'],
    nativeAttestation: { provider: nativeProvider, permissionMode: 'never', model: null },
  }), /permission mode is not allowed/)
  assert.throws(() => createCodexAdapter({
    ...common, subagents, staticModel: 'conflict',
    nativeAttestation: { provider: nativeProvider, permissionMode: 'never', model: 'actual-model' },
  }), /static model conflicts/)
})

test('dispose during pending disclosure aborts resolver, denies output and joins public result completion', async t => {
  const disclosureEntered = deferred()
  let disclosureSignal
  let h
  h = makeHarness({
    onResolveSnapshots: (phase, _state, _request, signal) => {
      if (phase !== 'disclose') return undefined
      disclosureSignal = signal
      disclosureEntered.resolve()
      return new Promise(() => {})
    },
  })
  t.after(() => h.cleanup())
  const run = await h.provider.start(h.request)
  await disclosureEntered.promise
  const disposing = h.dispose()
  const result = await run.result
  await disposing
  assert.equal(disclosureSignal.aborted, true)
  assert.equal(result.status, 'cancelled')
  assert.equal(result.error.category, 'cancelled')
  assert.deepEqual(result.output, [])
  assert.equal(validateAgentResult(result).ok, true)
  await h.dispose()
})


test('native provider removal or replacement after construction fails synchronously before dispatch', async t => {
  for (const change of ['removed', 'replaced']) {
    let h
    h = makeHarness({
      onResolveSnapshots: phase => {
        if (phase === 'begin' && h.snapshotPhases.filter(value => value === 'begin').length === 2) {
          h.setNativeProvider(change === 'removed' ? undefined : { name: 'replacement-must-not-run' })
        }
      },
    })
    t.after(() => { void h.dispose(); h.cleanup() })
    const error = await captureError(h.provider.start(h.request))
    assert.deepEqual(error.agentError, {
      category: 'unavailable',
      operation: 'start',
      retryable: false,
      details: [{ field: 'provider', reason: 'stale' }],
    })
    assert.ok(!JSON.stringify(error).includes('replacement-must-not-run'))
    assert.equal(h.nativeStarts.length, 0)
    assert.equal(h.subprocessCalls.length, 0)
    await h.dispose()
  }
})
