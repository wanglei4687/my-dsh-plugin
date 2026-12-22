import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export const name = 'agent02a-control'
export const inject = ['subagents', 'subprocess', 'tools']

const CONTRACTS_URL = new URL('../../dsh-agent-provider/contracts/index.js', import.meta.url).href
const ADAPTER_URL = new URL('../../dsh-agent-provider/adapters/codex.js', import.meta.url).href
const ALLOWED_ERROR_CODES = new Set([
  'NO_PROVIDER', 'DUPLICATE_PROVIDER', 'UNSUPPORTED_CAPABILITY', 'UNAUTHORIZED',
  'PROVIDER_CHANGED', 'INVALID_CWD', 'AGENT02A_RESULT_TIMEOUT', 'ERR_ASSERTION',
])

function errorCode(error) {
  return ALLOWED_ERROR_CODES.has(error?.code) ? error.code : null
}

function safeCategory(error) {
  return error?.agentError?.category ?? null
}

function makeBaseRequest(binding, scopeTicket, overrides = {}) {
  const merged = {
    contractVersion: 'agent-provider/v1',
    requestId: overrides.requestId ?? `req-${binding.bindingId}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    agentId: overrides.agentId ?? 'codex-default-agent',
    scopeTicket,
    task: [{ type: 'text', text: 'CODEX_DEFAULT' }],
    workspaceBinding: {
      bindingId: binding.bindingId,
      revision: binding.revision,
      workspaceId: binding.workspace.id,
    },
    parentSessionBinding: { id: binding.parentSession.id, revision: binding.parentSession.revision },
    model: null,
    deadlineMs: Date.now() + 120_000,
    limits: {
      maxTaskBytes: 16_384,
      maxOutputBytes: 16_384,
      maxEvents: 32,
      maxEventMetadataBytes: 512,
      maxDisclosureBytes: 16_384,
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
  return { ...merged, ...overrides }
}

export async function apply(ctx, config) {
  const { defineTool } = await import(pathToFileURL(config.toolsModule))
  const { createCodexComposition } = await import(ADAPTER_URL)
  const {
    scopeTicketFromTrustedBinding, validateAgentResult, validateAgentCapabilities,
  } = await import(CONTRACTS_URL)
  const nativeCodexModule = await import(pathToFileURL(config.nativeCodexModule))

  const trustedBindings = {
    'binding-codex-a': {
      bindingId: 'binding-codex-a',
      revision: 'binding-rev-1',
      platform: { name: 'fixture-host', instanceId: 'instance-a', generation: 'generation-1' },
      principal: { issuer: 'fixture-host', subjectId: 'owner-a', profileId: 'profile-1' },
      project: { originInstanceId: 'instance-a', key: 'project-codex-a' },
      workspace: { id: 'ws-codex-a', normalizedPath: config.workspaces.a },
      parentSession: { id: 'parent-session-a', revision: 'session-rev-1' },
      cwd: config.workspaces.a,
    },
    'binding-codex-b': {
      bindingId: 'binding-codex-b',
      revision: 'binding-rev-1',
      platform: { name: 'fixture-host', instanceId: 'instance-b', generation: 'generation-1' },
      principal: { issuer: 'fixture-host', subjectId: 'owner-b', profileId: 'profile-2' },
      project: { originInstanceId: 'instance-b', key: 'project-codex-b' },
      workspace: { id: 'ws-codex-b', normalizedPath: config.workspaces.b },
      parentSession: { id: 'parent-session-b', revision: 'session-rev-1' },
      cwd: config.workspaces.b,
    },
  }

  const processes = []
  const lifecycle = []
  const acceptedNativeIds = []
  const acceptedRuns = new Map()
  const runs = new Map()
  const requestPolicies = new Map()
  const mounts = new Map()

  ctx.on('subagent/start', info => {
    lifecycle.push({
      kind: 'start', runId: info.runId, provider: info.provider,
      childId: info.id, parentSessionId: info.parentSessionId, local: info.local,
    })
  })
  ctx.on('subagent/end', info => {
    lifecycle.push({
      kind: 'end', runId: info.runId, provider: info.provider,
      childId: info.id, parentSessionId: info.parentSessionId, local: info.local,
      stopReason: info.stopReason,
    })
  })

  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  ctx.subprocess.spawn = spec => {
    const handle = originalSpawn(spec)
    const record = {
      handle,
      spec: {
        argv: [...spec.argv],
        cwd: spec.cwd,
      },
      outcome: null,
    }
    processes.push(record)
    void handle.done.then(outcome => { record.outcome = outcome }, error => {
      record.outcome = { code: errorCode(error) }
    })
    return handle
  }
  ctx.effect(() => () => { ctx.subprocess.spawn = originalSpawn })

  function snapshotsFor(request, phase) {
    const policy = requestPolicies.get(request.requestId) ?? { mode: 'normal' }
    const binding = trustedBindings[request.scopeTicket?.bindingId] ?? trustedBindings['binding-codex-a']
    const authorization = {
      bindingId: binding.bindingId,
      operation: 'agent.execute',
      decision: 'allow',
      revision: 'auth-rev-1',
    }
    const agentAuthorization = {
      strictAgent: policy.strictAgent !== undefined ? policy.strictAgent : request.agentId,
      state: 'supported',
      authorizationRevision: authorization.revision,
    }
    const modelAuthorization = {
      strictModel: policy.strictModel ?? null,
      state: 'supported',
      authorizationRevision: authorization.revision,
    }
    const localityPolicy = {
      execution: { location: 'local', state: 'supported' },
      inference: { location: 'remote', state: 'supported' },
      authorizationRevision: authorization.revision,
    }
    if (policy.mode === 'deny-authorization') authorization.decision = 'deny'
    if (policy.mode === 'stale-authorization') authorization.revision = 'auth-rev-stale'
    if (policy.mode === 'agent-denied') agentAuthorization.state = 'denied'
    if (policy.mode === 'model-denied') modelAuthorization.state = 'denied'
    if (policy.mode === 'strict-static-model') modelAuthorization.strictModel = 'fixture-static-model'
    if (policy.mode === 'inference-local-policy') localityPolicy.inference.location = 'local'
    if (policy.mode === 'inference-unknown-policy') localityPolicy.inference.state = 'unknown'
    if (policy.mode === 'revoke-before-disclose' && phase === 'disclose') {
      authorization.decision = 'deny'
    }
    return { binding, authorization, agentAuthorization, modelAuthorization, localityPolicy }
  }

  async function mountInstance(key) {
    if (mounts.has(key)) throw new Error(`instance ${key} already mounted`)
    const spec = config.instances[key]
    if (!spec) throw new Error(`unknown instance ${key}`)
    const composition = await createCodexComposition({
      ctx,
      nativeModule: nativeCodexModule,
      nativeConfig: spec.nativeConfig,
      serviceName: spec.serviceName,
      adapterOptions: {
        id: spec.agentId,
        nativeProviderName: spec.nativeConfig.providerName,
        inferenceLocation: 'remote',
        staticModel: spec.staticModel,
        permissionMode: 'never',
        resolveSnapshots: ({ request, phase }) => snapshotsFor(request, phase),
        resolveWorkspace: ({ workspaceBinding }) => {
          const trusted = trustedBindings[workspaceBinding.bindingId]
          return trusted ? trusted.cwd : undefined
        },
        resolveParent: ({ request }) => requestPolicies.get(request.requestId)?.parent,
      },
    })
    await composition.mountCordis()
    const entry = { composition, spec }
    mounts.set(key, entry)
    return entry
  }

  async function unmountInstance(key) {
    const entry = mounts.get(key)
    if (!entry) return { unmounted: false, nativeRegistered: Boolean(ctx.subagents.getProvider(config.instances[key].nativeConfig.providerName)) }
    await entry.composition.dispose()
    mounts.delete(key)
    return {
      unmounted: true,
      nativeRegistered: Boolean(ctx.subagents.getProvider(entry.spec.nativeConfig.providerName)),
      servicePresent: Boolean(ctx.get(entry.spec.serviceName)),
    }
  }

  for (const key of Object.keys(config.instances)) await mountInstance(key)

  ctx.effect(() => async () => {
    for (const key of [...mounts.keys()]) await unmountInstance(key)
  })

  function prepareRequest(args, agent) {
    const bindingKey = args.bindingKey ?? 'binding-codex-a'
    assert.equal(agent.id, agent.session?.id)
    const binding = {
      ...trustedBindings[bindingKey],
      parentSession: { ...trustedBindings[bindingKey].parentSession, id: agent.session.id },
    }
    trustedBindings[bindingKey] = binding
    const authorization = {
      bindingId: binding.bindingId, operation: 'agent.execute', decision: 'allow', revision: 'auth-rev-1',
    }
    const ticket = scopeTicketFromTrustedBinding({ binding, authorization })
    if (!ticket.ok) throw new Error('trusted scope ticket failed validation')
    const instance = mounts.get(args.instanceKey ?? 'default')
    const agentId = args.agentId ?? instance?.spec.agentId ?? 'codex-default-agent'
    const request = makeBaseRequest(binding, ticket.value, {
      agentId,
      ...args.requestOverrides,
    })
    requestPolicies.set(request.requestId, { mode: args.policyMode ?? 'normal', parent: agent })
    return request
  }

  function recordAccepted(caseId, run, entry) {
    assert.equal(acceptedRuns.has(caseId), false, `duplicate accepted case ${caseId}`)
    assert.equal(acceptedNativeIds.includes(run.nativeRunId), false, 'duplicate native run id from adapter')
    const nativeStart = lifecycle.find(event => event.kind === 'start' && event.childId === run.nativeRunId)
    assert.ok(nativeStart, `missing native start for ${caseId}`)
    assert.equal(nativeStart.provider, entry.spec.nativeConfig.providerName)
    assert.equal(nativeStart.parentSessionId, run.acceptedScope.parentSession.id)
    acceptedNativeIds.push(run.nativeRunId)
    acceptedRuns.set(caseId, {
      caseId,
      runId: run.runId,
      requestId: run.requestId,
      agentId: run.agentId,
      nativeRunId: run.nativeRunId,
      nativeLifecycleRunId: nativeStart.runId,
      nativeProviderName: nativeStart.provider,
      parentSessionId: nativeStart.parentSessionId,
      acceptedScope: structuredClone(run.acceptedScope),
    })
  }

  async function startRun(args, agent, parentRequest) {
    const entry = mounts.get(args.instanceKey ?? 'default')
    if (!entry) {
      return { accepted: false, unmounted: true, spawnDelta: 0, category: 'unavailable' }
    }
    const request = parentRequest ?? args.request ?? prepareRequest(args, agent)
    if (args.policyMode) {
      requestPolicies.set(request.requestId, { mode: args.policyMode, parent: agent })
    } else {
      const current = requestPolicies.get(request.requestId)
      if (current) current.parent = agent
      else requestPolicies.set(request.requestId, { mode: 'normal', parent: agent })
    }
    const before = processes.length
    const lifecycleBefore = lifecycle.length
    try {
      const run = await entry.composition.provider.start(request)
      recordAccepted(args.caseId, run, entry)
      const owned = processes.slice(before)
      const record = {
        run, compositionKey: args.instanceKey ?? 'default',
        nativeProviderName: entry.spec.nativeConfig.providerName,
        ownedProcesses: owned, policyKey: request.requestId,
      }
      runs.set(args.caseId, record)
      return {
        accepted: true,
        runId: run.runId,
        requestId: run.requestId,
        agentId: run.agentId,
        nativeRunId: run.nativeRunId,
        scopeWorkspaceId: run.acceptedScope.workspaceId,
        scopePrincipal: run.acceptedScope.principal.subjectId,
        eventsStatus: run.events?.status ?? null,
        spawnDelta: processes.length - before,
        processCwds: owned.map(item => item.spec.cwd),
        lifecycleStartDelta: lifecycle.filter(e => e.kind === 'start').length - lifecycleBefore,
        providerPresent: Boolean(ctx.subagents.getProvider(entry.spec.nativeConfig.providerName)),
      }
    } catch (error) {
      const owned = processes.slice(before)
      return {
        accepted: false,
        category: safeCategory(error),
        code: errorCode(error),
        details: error.agentError?.details ?? null,
        spawnDelta: processes.length - before,
        processCwds: owned.map(item => item.spec.cwd),
        lifecycleDelta: lifecycle.length - lifecycleBefore,
      }
    }
  }

  async function settleRun(caseId, { cancel = false, dispose = false } = {}) {
    const record = runs.get(caseId)
    if (!record) throw new Error(`unknown case ${caseId}`)
    if (cancel) await record.run.cancel()
    if (dispose) await record.run.dispose()
    const result = await withTimeout(record.run.result, 60_000)
    await record.run.dispose()
    await record.run.dispose()
    const quiescentFlags = await Promise.all(record.ownedProcesses.map(item =>
      item.handle.waitForExit(AbortSignal.timeout(15_000))))
    const ends = lifecycle.filter(event => event.kind === 'end' && record.ownedProcesses.length >= 0)
    const nativeEnds = ends.filter(event => event.childId === record.run.nativeRunId)
    requestPolicies.delete(record.policyKey)
    return {
      result,
      resultValid: validateAgentResult(result).ok,
      nativeRunId: record.run.nativeRunId,
      processQuiescent: quiescentFlags.every(Boolean),
      nativeEndStopReasons: nativeEnds.map(event => event.stopReason),
      nativeEndCount: nativeEnds.length,
    }
  }

  async function withTimeout(promise, ms) {
    let timer
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => Object.assign(new Error('bounded wait expired'), { code: 'AGENT02A_RESULT_TIMEOUT' }), ms)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  async function probeFinalEnvironment() {
    const script = `
      const report = {
        ambientCredentialAbsent: process.env.OPENAI_API_KEY !== process.argv[1]
          && !Object.hasOwn(process.env, 'AGENT00_AMBIENT_TOKEN')
          && !Object.hasOwn(process.env, 'AGENT02A_AMBIENT_SECRET'),
        hasExplicitSyntheticKey: process.env.OPENAI_API_KEY === process.argv[2],
        usesTemporaryHome: typeof process.env.CODEX_HOME === 'string'
          && process.env.CODEX_HOME.startsWith(process.argv[3]),
      }
      process.stdout.write(JSON.stringify(report))
    `
    const handle = originalSpawn({
      argv: [config.nodeExecutable, '-e', script, config.ambientKeyMarker, config.explicitKeyMarker, config.temporaryRootPrefix],
      cwd: config.workspaces.a,
      env: config.instances.default.nativeConfig.env,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } },
      graceMs: 500,
    })
    try {
      assert.deepEqual(await handle.done, { exitCode: 0, signal: null })
      assert.equal(await handle.waitForExit(AbortSignal.timeout(15_000)), true)
      const report = JSON.parse(handle.collected.stdout?.readFrom(0).text ?? '')
      assert.deepEqual(Object.keys(report).sort(), [
        'ambientCredentialAbsent', 'hasExplicitSyntheticKey', 'usesTemporaryHome',
      ])
      return report
    } finally {
      handle.terminate()
      await Promise.allSettled([handle.done, handle.waitForExit()])
    }
  }

  async function quiescenceAll() {
    const values = await Promise.all(processes.map(async item => ({
      quiescent: await item.handle.waitForExit(AbortSignal.timeout(15_000)),
      outcome: item.outcome,
    })))
    return {
      status: values.every(value => value.quiescent) ? 'quiescent' : 'incomplete',
      count: processes.length,
      allExitObserved: values.every(value => value.outcome !== null),
    }
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'agent02a_control',
    host: 'independent',
    description: 'Run one synthetic AGENT-02A neutral Codex adapter acceptance operation.',
    parameters: {
      operation: { type: 'string', required: true },
      caseId: { type: 'string', required: true },
      controlCallId: { type: 'string' },
      instanceKey: { type: 'string' },
      otherCaseId: { type: 'string' },
      bindingKey: { type: 'string' },
      policyMode: { type: 'string' },
      request: { type: 'object', additionalProperties: true },
      requestOverrides: { type: 'object', additionalProperties: true },
      requestA: { type: 'object', additionalProperties: true },
      requestB: { type: 'object', additionalProperties: true },
      instanceKeyB: { type: 'string' },
      bindingKeyB: { type: 'string' },
      policyModeB: { type: 'string' },
      abortAfterMs: { type: 'number' },
      cancel: { type: 'boolean' },
      dispose: { type: 'boolean' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: { json: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.json }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      try {
        if (!exec.agent) throw new Error('agent02a control requires a live SDK parent')
        let value
        switch (args.operation) {
          case 'discover': {
            const key = args.instanceKey ?? 'default'
            const entry = mounts.get(key)
            const providerName = config.instances[key].nativeConfig.providerName
            const caps = entry ? entry.composition.provider.discover() : null
            value = {
              mounted: Boolean(entry),
              nativeRegistered: Boolean(ctx.subagents.getProvider(providerName)),
              servicePresent: Boolean(ctx.get(config.instances[key].serviceName)),
              capabilities: caps,
              capabilitiesValid: caps ? validateAgentCapabilities(caps).ok : false,
            }
            break
          }
          case 'prepare': {
            value = { request: prepareRequest(args, exec.agent) }
            break
          }
          case 'start':
            value = await startRun(args, exec.agent)
            break
          case 'result':
            value = await settleRun(args.caseId, { cancel: args.cancel === true, dispose: args.dispose === true })
            break
          case 'runOnce': {
            const started = await startRun(args, exec.agent)
            if (!started.accepted) value = started
            else value = { ...started, settlement: await settleRun(args.caseId, { cancel: args.cancel === true, dispose: args.dispose === true }) }
            break
          }
          case 'concurrentPair': {
            const a = await startRun({ ...args, instanceKey: args.instanceKey, request: args.requestA, policyMode: args.policyMode, caseId: `${args.caseId}-a` }, exec.agent, args.requestA)
            const b = await startRun({ ...args, instanceKey: args.instanceKeyB, request: args.requestB, policyMode: args.policyModeB, caseId: `${args.caseId}-b` }, exec.agent, args.requestB)
            const [sa, sb] = await Promise.all([settleRun(`${args.caseId}-a`), settleRun(`${args.caseId}-b`)])
            value = { a: { ...a, settlement: sa }, b: { ...b, settlement: sb } }
            break
          }
          case 'startupAbort': {
            const entry = mounts.get(args.instanceKey ?? 'default')
            const request = args.request ?? prepareRequest(args, exec.agent)
            requestPolicies.set(request.requestId, { mode: 'normal', parent: exec.agent })
            const before = processes.length
            const lifecycleBefore = lifecycle.length
            const controller = new AbortController()
            const pending = entry.composition.provider.start(request, controller.signal).then(
              run => ({ kind: 'accepted', run }), error => ({ kind: 'rejected', error }),
            )
            setTimeout(() => controller.abort(new Error('agent02a startup abort')), args.abortAfterMs ?? 80)
            const outcome = await withTimeout(pending, 30_000)
            if (outcome.kind === 'accepted') {
              recordAccepted(args.caseId, outcome.run, entry)
              await outcome.run.cancel()
              const result = await outcome.run.result
              value = {
                acceptedLate: true, category: null, spawnDelta: processes.length - before,
                cleanupQuiescent: (await quiescenceAll()).status === 'quiescent', resultStatus: result.status,
              }
            } else {
              const owned = processes.slice(before)
              const flags = await Promise.all(owned.map(item => item.handle.waitForExit(AbortSignal.timeout(15_000))))
              value = {
                accepted: false, category: safeCategory(outcome.error), code: errorCode(outcome.error),
                spawnDelta: owned.length, ownedAllExited: flags.every(Boolean),
                lifecycleDelta: lifecycle.length - lifecycleBefore,
                processRecords: owned.map(item => item.spec),
              }
            }
            break
          }
          case 'unmount':
            value = await unmountInstance(args.instanceKey ?? 'static')
            break
          case 'remount': {
            const entry = await mountInstance(args.instanceKey ?? 'static')
            value = {
              mounted: true,
              nativeRegistered: Boolean(ctx.subagents.getProvider(entry.spec.nativeConfig.providerName)),
            }
            break
          }
          case 'crossRunControl': {
            const a = runs.get(args.caseId)
            const b = runs.get(args.otherCaseId)
            value = await (async () => {
              const res = await mounts.get(a.compositionKey).composition.adapter.control({ action: 'cancel', run: a.run, runId: b.run.runId })
              return { ok: res.ok, category: res.error?.category ?? null }
            })()
            break
          }
          case 'environmentProbe':
            value = await probeFinalEnvironment()
            break
          case 'processes':
            value = {
              count: processes.length,
              quiescence: await quiescenceAll(),
              records: processes.map(item => ({ ...item.spec, outcome: item.outcome })),
              lifecycle,
              acceptedNativeIds: [...acceptedNativeIds],
              acceptedCount: acceptedNativeIds.length,
              acceptedRuns: [...acceptedRuns.values()],
            }
            break
          default:
            value = { unsupportedOperation: true }
        }
        return { json: JSON.stringify(value) }
      } catch (error) {
        return { json: JSON.stringify({
          hostFailure: true,
          code: errorCode(error),
          name: typeof error?.name === 'string' ? error.name.slice(0, 80) : 'Error',
          ...config.debugErrors ? { debug: String(error?.message ?? '').slice(0, 500) } : {},
        }) }
      }
    },
  })))
}
