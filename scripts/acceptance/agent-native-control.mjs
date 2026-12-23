import { pathToFileURL } from 'node:url'

export const name = 'agent-native-control'
export const inject = ['subagents', 'subprocess', 'tools']

const TOOL_NAMES = ['subagent_codex', 'subagent_kimi']
const PROVIDER_NAMES = ['codex-native', 'kimi-acp-native']

function errorFacts(error) {
  return {
    name: error instanceof Error ? error.name : 'Unknown',
    code: typeof error?.code === 'string' ? error.code : null,
    category: error?.agentError?.category ?? null,
    operation: error?.agentError?.operation ?? null,
  }
}

function publicRun(run) {
  if (!run || typeof run !== 'object') return run ?? null
  if (run.ok === false || run.error || run.category) {
    return { accepted: false, category: run.error?.category ?? run.category ?? null }
  }
  return {
    accepted: true,
    runId: typeof run.runId === 'string' ? run.runId : null,
    nativeRunId: typeof run.nativeRunId === 'string' ? run.nativeRunId : null,
  }
}

function publicControl(value) {
  if (!value || typeof value !== 'object') return value ?? null
  return {
    ok: value.ok === true,
    action: typeof value.action === 'string' ? value.action : null,
    category: value.error?.category ?? null,
    fallback: value.fallback ?? null,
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

  async function mountRoot(rootConfig) {
    rootFiber = await ctx.plugin({
      name: 'agent-native-root-fixture',
      inject: ['subagents'],
      async apply(childCtx) {
        return rootPlugin.apply(childCtx, structuredClone(rootConfig))
      },
    }, {})
  }

  async function unmountRoot() {
    const fiber = rootFiber
    rootFiber = undefined
    await fiber?.dispose()
  }

  function publicDescriptor(entry) {
    return {
      id: entry.id,
      adapter: entry.adapter,
      enabled: entry.enabled,
      provider: entry.provider,
      runtime: entry.runtime,
      staticModel: entry.staticModel ?? null,
      execution: entry.execution,
      executionMode: entry.executionMode ?? null,
      fallback: entry.fallback,
    }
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
    const service = ctx.get('agentProviders')
    return {
      providers: Object.fromEntries(PROVIDER_NAMES.map(name =>
        [name, ctx.subagents.getProvider(name) !== undefined])),
      tools,
      services: {
        agentProviders: service !== undefined,
        agentExecution: ctx.get('agentExecution') !== undefined,
      },
      descriptors: service?.list().map(publicDescriptor) ?? [],
      processCount: processes.length,
      activeProcessCount: processes.filter(record => record.outcome === null).length,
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
        ...publicDescriptor(value),
        capabilities: {
          providerId: value.capabilities?.providerId ?? null,
          runtime: value.capabilities?.runtime ?? null,
          protocol: value.capabilities?.protocol ?? null,
          operations: { ...value.capabilities?.operations },
          content: { ...value.capabilities?.content },
          executionLocation: value.capabilities?.executionLocation ?? null,
          inferenceLocation: value.capabilities?.inferenceLocation ?? null,
          eventKinds: [...value.capabilities?.eventKinds ?? []],
          limitations: [...value.capabilities?.limitations ?? []],
        },
      })
    }
    return result
  }

  async function captureNeutral(callback, project = value => value) {
    try {
      const value = await callback()
      return { thrown: false, value: project(value) }
    } catch (error) {
      return { thrown: true, error: errorFacts(error) }
    }
  }

  async function neutralUnsupported(id) {
    const service = ctx.get('agentExecution')
    if (!service) return { service: false }
    const processBefore = processes.length
    const lifecycleBefore = lifecycle.length
    const start = await captureNeutral(() => service.start(id, {
      agentId: id,
      task: [{ type: 'text', text: 'AGENT_NATIVE_NEUTRAL_MUST_NOT_START' }],
    }), publicRun)
    if (start.value?.accepted === true) {
      throw new Error('agent-native Host-mode neutral start unexpectedly accepted a run')
    }
    const control = await captureNeutral(() => service.control(id, {
      action: 'cancel', run: null, runId: 'agent-native-neutral-unsupported',
    }), publicControl)
    return {
      service: true,
      start,
      control,
      processDelta: processes.length - processBefore,
      lifecycleDelta: lifecycle.length - lifecycleBefore,
    }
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

  await mountRoot(config.disabledConfig)
  ctx.effect(() => unmountRoot)

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'agentnative_control',
    host: 'independent',
    description: 'Run one synthetic ordinary-static Agent Provider Host-path acceptance operation.',
    parameters: {
      operation: { type: 'string', required: true },
      caseId: { type: 'string', required: true },
      agentId: { type: 'string' },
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
      if (!exec.agent) throw new Error('agent-native control requires a live SDK parent')
      try {
        let value
        switch (args.operation) {
          case 'snapshot':
            value = snapshot()
            break
          case 'enable':
            await unmountRoot()
            await mountRoot(config.enabledConfig)
            value = { snapshot: snapshot(), discovery: await discover() }
            break
          case 'neutral':
            value = await neutralUnsupported(args.agentId)
            break
          case 'unload':
            await unmountRoot()
            value = snapshot()
            break
          case 'processes':
            value = await processReport()
            break
          default:
            throw new Error('agent-native unsupported control operation')
        }
        return { json: JSON.stringify(value) }
      } catch (error) {
        return { json: JSON.stringify({ hostFailure: true, error: errorFacts(error), snapshot: snapshot() }) }
      }
    },
  })))
}
