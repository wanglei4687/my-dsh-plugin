import { pathToFileURL } from 'node:url'

export const name = 'agent-compose-control'
export const inject = ['agents', 'subagents', 'subprocess', 'tools']

const TOOL_NAMES = ['subagent_codex', 'subagent_kimi']
const PROVIDER_NAMES = ['codex-native', 'kimi-acp-native']

function errorFacts(error) {
  return {
    name: error instanceof Error ? error.name : 'Unknown',
    code: typeof error?.code === 'string' ? error.code : null,
    category: error?.agentError?.category ?? null,
  }
}

export async function apply(ctx, config) {
  const { defineTool } = await import(pathToFileURL(config.toolsModule))
  const rootPlugin = await import(pathToFileURL(config.rootModule))
  const processes = []
  const lifecycle = []
  const acceptedChildIds = []
  let rootFiber

  ctx.on('subagent/start', info => {
    lifecycle.push({
      kind: 'start', runId: info.runId, provider: info.provider,
      childId: info.id, parentSessionId: info.parentSessionId, local: info.local,
    })
    acceptedChildIds.push(info.id)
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
        argv: [...spec.argv], cwd: spec.cwd, explicitEnvKeys: Object.keys(spec.env ?? {}).sort(),
      },
      outcome: null,
    }
    processes.push(record)
    void handle.done.then(outcome => { record.outcome = outcome }, () => {
      record.outcome = { category: 'process-error' }
    })
    return handle
  }
  ctx.effect(() => () => { ctx.subprocess.spawn = originalSpawn })

  function bindingFor(request) {
    const id = request.agentId
    const workspace = id === 'codex' ? config.workspaces.codex : config.workspaces.kimi
    return {
      bindingId: request.workspaceBinding?.bindingId ?? `binding-${id}`,
      revision: request.workspaceBinding?.revision ?? 'binding-1',
      platform: { name: 'agent-compose-host', instanceId: 'agent-compose-instance', generation: '1' },
      principal: { issuer: 'agent-compose-host', subjectId: 'agent-compose-owner', profileId: 'sdk' },
      project: { originInstanceId: 'agent-compose-instance', key: `project-${id}` },
      workspace: { id: request.workspaceBinding?.workspaceId ?? `workspace-${id}`, normalizedPath: workspace },
      parentSession: {
        id: request.parentSessionBinding?.id ?? 'missing-parent',
        revision: request.parentSessionBinding?.revision ?? 'parent-1',
      },
    }
  }

  function snapshotsFor(request) {
    const binding = bindingFor(request)
    const authorization = {
      bindingId: binding.bindingId, operation: 'agent.execute', decision: 'allow', revision: 'authorization-1',
    }
    return {
      binding,
      authorization,
      agentAuthorization: {
        strictAgent: request.agentId, state: 'supported', authorizationRevision: authorization.revision,
      },
      modelAuthorization: {
        strictModel: request.model, state: 'supported', authorizationRevision: authorization.revision,
      },
      localityPolicy: {
        execution: { location: 'local', state: 'supported' },
        inference: { location: 'remote', state: 'supported' },
        authorizationRevision: authorization.revision,
      },
    }
  }

  function trustedFor(id) {
    return {
      ...(id === 'codex' ? { resolveSnapshots: ({ request }) => snapshotsFor(request) } : {
        resolveExecution: ({ request }) => snapshotsFor(request),
      }),
      resolveWorkspace: ({ binding }) => binding.workspace.normalizedPath,
      resolveParent: ({ request }) => ctx.agents.get(request.parentSessionBinding.id),
    }
  }

  async function mountRoot(enabled) {
    const rootConfig = enabled ? config.enabledConfig : {
      agents: {
        codex: { adapter: 'codex', enabled: false },
        'kimi-acp': { adapter: 'kimi-acp', enabled: false },
      },
    }
    const trusted = enabled ? {
      codex: trustedFor('codex'), 'kimi-acp': trustedFor('kimi-acp'),
    } : {}
    rootFiber = await ctx.plugin({
      name: 'agent-compose-root-fixture',
      inject: ['subagents'],
      async apply(childCtx) {
        await rootPlugin.apply(childCtx, rootConfig, { trusted })
      },
    }, {})
  }

  async function unmountRoot() {
    await rootFiber?.dispose()
    rootFiber = undefined
  }

  function snapshot() {
    const tools = Object.fromEntries(TOOL_NAMES.map(name => {
      const tool = ctx.tools.getAll().find(candidate => candidate.name === name)
      return [name, tool ? {
        registered: true,
        parameterNames: Object.keys(tool.parameters.properties ?? {}).sort(),
        required: tool.parameters.required ?? [],
      } : { registered: false }]
    }))
    return {
      providers: Object.fromEntries(PROVIDER_NAMES.map(name =>
        [name, ctx.subagents.getProvider(name) !== undefined])),
      tools,
      services: {
        agentProviders: ctx.get('agentProviders') !== undefined,
        agentExecution: ctx.get('agentExecution') !== undefined,
      },
      descriptors: ctx.get('agentProviders')?.list().map(entry => ({
        id: entry.id, enabled: entry.enabled, provider: entry.provider, runtime: entry.runtime,
      })) ?? [],
      processCount: processes.length,
      lifecycleCount: lifecycle.length,
      processes: processes.map(record => ({ ...record.spec, outcome: record.outcome })),
    }
  }

  async function discover() {
    const service = ctx.get('agentProviders')
    if (!service) return []
    const result = []
    for (const id of ['codex', 'kimi-acp']) {
      const value = await service.discover(id)
      result.push({
        id: value.id, provider: value.provider, runtime: value.runtime,
        execution: value.execution, fallback: value.fallback,
        operations: value.capabilities.operations,
      })
    }
    return result
  }

  async function processReport() {
    const ranges = await Promise.all(processes.map(async record => ({
      quiescent: await record.handle.waitForExit(AbortSignal.timeout(15_000)),
      outcome: record.outcome,
    })))
    return {
      count: processes.length,
      status: ranges.every(range => range.quiescent) ? 'quiescent' : 'incomplete',
      allExitObserved: ranges.every(range => range.outcome !== null),
      records: processes.map(record => ({ ...record.spec, outcome: record.outcome })),
      lifecycle,
      acceptedChildIds,
    }
  }

  await mountRoot(false)
  ctx.effect(() => unmountRoot)

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'agentcompose_control',
    host: 'independent',
    description: 'Run one synthetic shared Agent Provider Loader acceptance operation.',
    parameters: {
      operation: { type: 'string', required: true },
      caseId: { type: 'string', required: true },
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
      if (!exec.agent) throw new Error('agent-compose control requires a live SDK parent')
      try {
        let value
        switch (args.operation) {
          case 'snapshot':
            value = snapshot()
            break
          case 'enable':
            await unmountRoot()
            await mountRoot(true)
            value = { snapshot: snapshot(), discovery: await discover() }
            break
          case 'unload':
            await unmountRoot()
            value = snapshot()
            break
          case 'processes':
            value = await processReport()
            break
          default:
            throw new Error('agent-compose unsupported control operation')
        }
        return { json: JSON.stringify(value) }
      } catch (error) {
        return { json: JSON.stringify({ hostFailure: true, error: errorFacts(error) }) }
      }
    },
  })))
}
