import { pathToFileURL } from 'node:url'

export const name = 'agent02b-control'
export const inject = ['subagents', 'subprocess', 'tools']

function errorFacts(error) {
  return {
    name: error instanceof Error ? error.name : 'Unknown',
    code: error?.code ?? null,
    agentError: error?.agentError ?? null,
  }
}

export async function apply(ctx, config) {
  const { defineTool } = await import(pathToFileURL(config.toolsModule))
  const { loadKimiAcpComposition } = await import(pathToFileURL(config.adapterModule))
  const { createContractFixtures, scopeTicketFromTrustedBinding } = await import(pathToFileURL(config.contractsModule))
  const nativeAcp = await import(pathToFileURL(config.nativeAcpModule))
  const fixtures = new Map(config.providers.map(spec => [spec.name, {
    ...spec,
    authorization: {
      bindingId: `binding-${spec.name}`,
      operation: 'agent.execute',
      decision: 'allow',
      revision: `authorization-${spec.name}-1`,
    },
  }]))
  const mounted = new Map()
  const runs = new Map()
  const parents = new Map()
  const processes = []
  const lifecycle = []
  const acceptedChildIds = new Set()
  let requestSequence = 0

  ctx.on('subagent/start', info => {
    lifecycle.push({ kind: 'start', runId: info.runId, provider: info.provider,
      childId: info.id, parentSessionId: info.parentSessionId, local: info.local })
  })
  ctx.on('subagent/end', info => {
    lifecycle.push({ kind: 'end', runId: info.runId, provider: info.provider,
      childId: info.id, parentSessionId: info.parentSessionId, local: info.local, stopReason: info.stopReason })
  })

  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  ctx.subprocess.spawn = spec => {
    const handle = originalSpawn(spec)
    const record = {
      handle,
      spec: { argv: spec.argv, cwd: spec.cwd, envKeys: Object.keys(spec.env ?? {}).sort() },
      outcome: null,
    }
    processes.push(record)
    void handle.done.then(outcome => { record.outcome = outcome }, () => {
      record.outcome = { category: 'process-error' }
    })
    return handle
  }
  ctx.effect(() => () => { ctx.subprocess.spawn = originalSpawn })

  async function mount(key, overrides = {}) {
    if (mounted.has(key)) throw new Error('AGENT-02B duplicate composition')
    const fixture = fixtures.get(key)
    if (!fixture) throw new Error('AGENT-02B unknown composition')
    const loaded = await loadKimiAcpComposition({
      ctx,
      nativeAcp,
      providerId: key,
      nativeProviderName: `${key}-native`,
      command: fixture.command,
      env: fixture.env,
      homeAuthorization: {
        decision: 'allow',
        owner: 'fixture-owner',
        KIMI_CODE_HOME: fixture.env.KIMI_CODE_HOME,
        HOME: fixture.env.HOME,
      },
      staticModel: overrides.staticModel ?? fixture.staticModel,
      inferenceLocation: 'remote',
      disposeEofGraceMs: 1_000,
      disposeGraceMs: 1_000,
      resolveExecution: ({ request, phase }) => {
        const current = fixtures.get(request.agentId)
        const authorization = phase === 'dispatch' && current.revokeDispatch
          ? { ...current.authorization, decision: 'deny' }
          : current.authorization
        return {
          binding: {
            bindingId: current.authorization.bindingId,
            revision: `binding-${current.name}-1`,
            platform: { name: 'agent02b-host', instanceId: 'agent02b-instance', generation: '1' },
            principal: { issuer: 'agent02b-host', subjectId: 'fixture-owner', profileId: 'sdk' },
            project: { originInstanceId: 'agent02b-instance', key: current.name },
            workspace: { id: current.name, normalizedPath: current.workspace },
            parentSession: { id: request.parentSessionBinding.id, revision: 'parent-1' },
          },
          authorization,
          agentAuthorization: {
            strictAgent: request.agentId,
            state: 'supported',
            authorizationRevision: authorization.revision,
          },
          modelAuthorization: {
            strictModel: request.model,
            state: 'supported',
            authorizationRevision: authorization.revision,
          },
          localityPolicy: {
            execution: { location: 'local', state: 'supported' },
            inference: { location: 'remote', state: 'supported' },
            authorizationRevision: authorization.revision,
          },
        }
      },
      resolveWorkspace: ({ binding }) => fixtures.get(binding.workspace.id).workspace,
      resolveParent: ({ request }) => parents.get(request.parentSessionBinding.id),
    })
    mounted.set(key, loaded)
    return discover(key)
  }

  function discover(key) {
    const composition = mounted.get(key)
    return {
      provider: key,
      mounted: composition !== undefined,
      nativeRegistered: ctx.subagents.getProvider(`${key}-native`) !== undefined,
      capabilities: composition?.provider.discover() ?? null,
    }
  }

  function makeRequest(args) {
    const fixture = fixtures.get(args.provider)
    if (!fixture) throw new Error('AGENT-02B unknown request provider')
    const value = createContractFixtures()
    const parentId = `parent-${args.provider}-${++requestSequence}`
    const binding = {
      bindingId: fixture.authorization.bindingId,
      revision: `binding-${fixture.name}-1`,
      platform: { name: 'agent02b-host', instanceId: 'agent02b-instance', generation: '1' },
      principal: { issuer: 'agent02b-host', subjectId: 'fixture-owner', profileId: 'sdk' },
      project: { originInstanceId: 'agent02b-instance', key: fixture.name },
      workspace: { id: fixture.name, normalizedPath: fixture.workspace },
      parentSession: { id: parentId, revision: 'parent-1' },
    }
    const scope = scopeTicketFromTrustedBinding({ binding, authorization: fixture.authorization })
    if (!scope.ok) throw new Error('AGENT-02B fixture ticket failed')
    const request = value.request
    request.requestId = `request-${args.caseId}-${requestSequence}`
    request.agentId = fixture.name
    request.scopeTicket = scope.value
    request.task = args.taskBlocks ?? [{ type: 'text', text: args.prompt }]
    request.workspaceBinding = {
      bindingId: binding.bindingId,
      revision: binding.revision,
      workspaceId: fixture.name,
    }
    request.parentSessionBinding = { id: parentId, revision: 'parent-1' }
    request.model = args.model ?? null
    request.deadlineMs = args.relativeDeadlineMs === undefined
      ? Date.now() + 30_000
      : Date.now() + args.relativeDeadlineMs
    request.locality = { execution: 'local', inference: 'remote' }
    request.contextSnapshot = null
    request.memoryGrant = null
    if (args.effort !== undefined) request.reasoningEffort = args.effort
    parents.set(parentId, args.parent)
    return request
  }

  async function start(args, parent) {
    const composition = mounted.get(args.provider)
    if (!composition) return { accepted: false, error: { category: 'unavailable' }, spawnDelta: 0 }
    const before = processes.length
    const request = makeRequest({ ...args, parent })
    const controller = new AbortController()
    try {
      const run = await composition.provider.start(request, controller.signal)
      runs.set(args.caseId, { run, controller, provider: args.provider })
      acceptedChildIds.add(run.nativeRunId)
      return {
        accepted: true,
        runId: run.runId,
        requestId: run.requestId,
        nativeRunId: run.nativeRunId,
        events: run.events,
        spawnDelta: processes.length - before,
        process: processes.at(-1)?.spec ?? null,
      }
    } catch (error) {
      return { accepted: false, error: errorFacts(error), spawnDelta: processes.length - before }
    }
  }

  async function quiescence(records) {
    const values = await Promise.all(records.map(async record => ({
      quiescent: await record.handle.waitForExit(AbortSignal.timeout(15_000)),
      outcome: record.outcome,
    })))
    return {
      status: values.every(value => value.quiescent) ? 'quiescent' : 'incomplete',
      processes: values,
    }
  }

  async function result(caseId) {
    const owned = runs.get(caseId)
    if (!owned) throw new Error('AGENT-02B unknown run')
    return { result: await owned.run.result }
  }

  for (const [key, fixture] of fixtures) {
    if (!fixture.deferMount) await mount(key)
  }

  ctx.effect(() => async () => {
    await Promise.all([...mounted.values()].map(loaded => loaded.dispose()))
    mounted.clear()
  })

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'agent00_control',
    host: 'independent',
    description: 'Run one synthetic AGENT-02B Kimi adapter acceptance operation.',
    parameters: {
      operation: { type: 'string', required: true },
      caseId: { type: 'string', required: true },
      provider: { type: 'string' },
      prompt: { type: 'string' },
      taskBlocks: { type: 'array', items: { type: 'object', additionalProperties: true } },
      model: { type: 'string' },
      effort: { type: 'string' },
      relativeDeadlineMs: { type: 'number' },
      revokeDispatch: { type: 'boolean' },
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
      if (!exec.agent) throw new Error('AGENT-02B control requires a live SDK parent')
      let value
      switch (args.operation) {
        case 'discover':
          value = discover(args.provider)
          break
        case 'start': {
          if (args.revokeDispatch) fixtures.get(args.provider).revokeDispatch = true
          value = await start(args, exec.agent)
          break
        }
        case 'result':
          value = await result(args.caseId)
          break
        case 'cancel': {
          const owned = runs.get(args.caseId)
          await owned.run.cancel()
          value = await result(args.caseId)
          break
        }
        case 'revokeResult': {
          fixtures.get(args.provider).authorization.decision = 'deny'
          value = await result(args.caseId)
          break
        }
        case 'drift': {
          const before = processes.length
          try {
            await mount(args.provider, { staticModel: 'fixture/model-b' })
            value = { loaded: true, spawnDelta: processes.length - before }
          } catch (error) {
            value = {
              loaded: false,
              error: errorFacts(error),
              spawnDelta: processes.length - before,
              discovery: discover(args.provider),
            }
          }
          break
        }
        case 'unload': {
          const before = processes.length
          const loaded = mounted.get(args.provider)
          await loaded.dispose()
          mounted.delete(args.provider)
          const denied = await start(args, exec.agent)
          value = { discovery: discover(args.provider), denied, spawnDelta: processes.length - before }
          break
        }
        case 'remount':
          value = await mount(args.provider)
          break
        case 'processes':
          value = {
            count: processes.length,
            quiescence: await quiescence(processes),
            records: processes.map(record => ({ ...record.spec, outcome: record.outcome })),
            lifecycle,
            acceptedChildIds: [...acceptedChildIds],
          }
          break
        default:
          throw new Error('AGENT-02B unsupported control operation')
      }
      return { json: JSON.stringify(value) }
    },
  })))
}
