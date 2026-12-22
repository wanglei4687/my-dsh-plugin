import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const name = 'agent00-control'
export const inject = ['subagents', 'subprocess', 'tools']

const NO_CAPABILITIES = {
  agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false,
}

function errorFacts(error) {
  return {
    name: error instanceof Error ? error.name : 'Unknown',
    code: error?.code ?? null,
    message: error instanceof Error ? error.message : String(error),
  }
}

async function waitForFile(path, signal = AbortSignal.timeout(15_000)) {
  while (!existsSync(path)) {
    signal.throwIfAborted()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

export async function apply(ctx, config) {
  const { defineTool } = await import(pathToFileURL(config.toolsModule))
  const modules = new Map()
  for (const [type, path] of Object.entries(config.modules)) {
    modules.set(type, await import(pathToFileURL(path)))
  }
  const specs = new Map(config.providers.map(spec => [spec.key, spec]))
  const mounted = new Map()
  const activations = new Map()
  const lateDisposals = []
  const childIds = new Set()
  const processes = []
  const lifecycle = []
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
      spec: {
        argv: spec.argv,
        cwd: spec.cwd,
        envKeys: Object.keys(spec.env ?? {}).sort(),
      },
      outcome: null,
    }
    processes.push(record)
    void handle.done.then(outcome => { record.outcome = outcome }, error => {
      record.outcome = { error: errorFacts(error) }
    })
    return handle
  }
  ctx.effect(() => () => { ctx.subprocess.spawn = originalSpawn })

  async function mount(key) {
    if (mounted.has(key)) throw new Error(`fixture provider ${key} is already mounted`)
    const spec = specs.get(key)
    if (!spec) throw new Error(`unknown fixture provider ${key}`)
    const fiber = await ctx.plugin(modules.get(spec.type), spec.config)
    mounted.set(key, fiber)
    return discover(spec.config.providerName)
  }

  function discover(providerName) {
    const provider = ctx.subagents.getProvider(providerName)
    if (!provider) return { provider: providerName, registered: false }
    return {
      provider: providerName,
      registered: true,
      capabilities: provider.capabilities,
      inheritsParentContext: provider.inheritsParentContext,
      continuable: provider.continuable === true,
      externalModelCapability: provider.capabilities.agentOptions,
      sourceDerived: {
        sourceRevision: '22a53e17f6b4c38096bfa655da76c46f2f9887b3',
        resume: 'unsupported-by-adapter-source',
        structuredEvents: 'unsupported-by-adapter-source',
      },
    }
  }

  async function quiescence(records) {
    const values = await Promise.all(records.map(async record => ({
      quiescent: await record.handle.waitForExit(AbortSignal.timeout(15_000)),
      outcome: record.outcome,
    })))
    return {
      status: values.every(value => value.quiescent) ? 'quiescent' : 'incomplete',
      processes: values.map(value => ({ quiescent: value.quiescent, outcome: value.outcome })),
    }
  }

  async function start(args, parent) {
    const before = processes.length
    const controller = new AbortController()
    try {
      const activation = await ctx.subagents.startActivation({
        provider: args.provider,
        label: `AGENT-00 ${args.caseId}`,
        prompt: args.promptBlocks ?? [{ type: 'text', text: args.prompt ?? args.caseId }],
        parent,
        signal: controller.signal,
        delivery: args.delivery ?? 'caller',
        ...args.cwd === undefined ? {} : { cwd: args.cwd },
        ...args.agentOptions === undefined ? {} : { agentOptions: args.agentOptions },
        ...args.outputSchema === undefined ? {} : { outputSchema: args.outputSchema },
        ...args.maxDepth === undefined ? {} : { maxDepth: args.maxDepth },
      })
      const owned = processes.slice(before)
      if (activation.messageId !== undefined || childIds.has(activation.childId)) {
        await activation.dispose()
        throw new Error('AGENT-00 external activation identity contract failed')
      }
      childIds.add(activation.childId)
      const state = { activation, controller, processes: owned, deadlineFired: false, deadlineTimer: undefined }
      activations.set(args.caseId, state)
      if (args.deadlineMs !== undefined) {
        state.deadlineTimer = setTimeout(() => {
          state.deadlineFired = true
          void activation.dispose().catch(error => { state.deadlineFailure = error })
        }, args.deadlineMs)
      }
      return {
        accepted: true,
        childId: activation.childId,
        name: activation.name,
        hasMessageId: activation.messageId !== undefined,
        deadlineArmed: state.deadlineTimer !== undefined,
        deadlineMs: args.deadlineMs ?? null,
        spawnDelta: processes.length - before,
        processes: owned.map(record => record.spec),
      }
    } catch (error) {
      const owned = processes.slice(before)
      return {
        accepted: false,
        error: errorFacts(error),
        spawnDelta: processes.length - before,
        cleanup: await quiescence(owned),
      }
    }
  }

  async function settle(caseId, dispose) {
    const owned = activations.get(caseId)
    if (!owned) throw new Error(`unknown activation ${caseId}`)
    if (dispose) await owned.activation.dispose()
    const result = await owned.activation.result
    await owned.activation.dispose()
    if (owned.deadlineFailure) throw new Error('AGENT-00 deadline disposal failed')
    if (owned.deadlineTimer) clearTimeout(owned.deadlineTimer)
    return {
      result,
      cleanup: await quiescence(owned.processes),
      callerDeadlineFired: owned.deadlineFired,
      callerStopClass: owned.deadlineFired ? 'timeout' : 'not-applicable',
      selectedModel: null,
      usage: 'unknown',
      cost: 'unknown',
    }
  }

  async function startCancelled(args, parent) {
    const before = processes.length
    const controller = new AbortController()
    const pending = ctx.subagents.startActivation({
      provider: args.provider,
      label: `AGENT-00 ${args.caseId}`,
      prompt: [{ type: 'text', text: args.prompt ?? args.caseId }],
      parent,
      signal: controller.signal,
      delivery: 'caller',
      cwd: args.cwd,
    })
    const observed = pending.then(
      activation => ({ kind: 'accepted', activation }),
      error => ({ kind: 'rejected', error }),
    )
    let readyObserved = false
    let abortObserved = false
    let failure
    let outcome
    const boundedObservation = async () => {
      let timer
      try {
        return await Promise.race([
          observed,
          new Promise(resolve => {
            timer = setTimeout(() => resolve({ kind: 'timeout' }), 15_000)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    const disposeLate = async accepted => {
      if (accepted.messageId !== undefined || childIds.has(accepted.childId)) {
        throw new Error('AGENT-00 late activation identity contract failed')
      }
      childIds.add(accepted.childId)
      await accepted.dispose()
    }
    try {
      await waitForFile(args.readyFile)
      readyObserved = true
      controller.abort(new Error('AGENT-00 startup cancellation'))
      outcome = await boundedObservation()
      if (outcome.kind === 'accepted') {
        failure = new Error('AGENT-00 startup cancellation unexpectedly accepted')
      } else if (outcome.kind === 'rejected') {
        abortObserved = outcome.error instanceof Error && outcome.error.message.includes('aborted')
        failure = abortObserved ? outcome.error : new Error('AGENT-00 startup rejection was not an abort')
      } else {
        failure = new Error('AGENT-00 startup observation exceeded its bounded wait')
      }
    } catch (error) {
      failure = error
    } finally {
      if (!controller.signal.aborted) controller.abort(new Error('AGENT-00 startup failure cleanup'))
      outcome ??= await boundedObservation()
      if (outcome.kind === 'accepted') await disposeLate(outcome.activation)
      if (outcome.kind === 'timeout') lateDisposals.push(observed.then(late =>
        late.kind === 'accepted' ? disposeLate(late.activation) : undefined))
    }
    return {
      accepted: false,
      readyObserved,
      abortObserved,
      abortClassification: abortObserved ? 'aborted-after-request' : 'unconfirmed',
      reasonPropagation: 'unobservable',
      startTerminal: outcome.kind,
      error: errorFacts(failure),
      cleanup: await quiescence(processes.slice(before)),
    }
  }

  async function descendantState(file) {
    if (!file || !existsSync(file)) return { observed: false }
    const pid = Number(await readFile(file, 'utf8'))
    try {
      process.kill(pid, 0)
      return { observed: true, alive: true, note: 'process.kill(0) succeeded; zombie status not resolved' }
    } catch (error) {
      return { observed: true, alive: error?.code !== 'ESRCH' }
    }
  }

  for (const spec of config.providers) await mount(spec.key)

  ctx.effect(() => async () => {
    for (const owned of activations.values()) {
      if (owned.deadlineTimer) clearTimeout(owned.deadlineTimer)
    }
    await Promise.all([...activations.values()].map(owned => owned.activation.dispose()))
    await Promise.all(lateDisposals)
  })

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'agent00_control',
    host: 'independent',
    description: 'Run one synthetic AGENT-00 native provider acceptance operation.',
    parameters: {
      operation: { type: 'string', required: true },
      caseId: { type: 'string', required: true },
      provider: { type: 'string' },
      prompt: { type: 'string' },
      cwd: { type: 'string' },
      readyFile: { type: 'string' },
      promptBlocks: { type: 'array', items: { type: 'object', additionalProperties: true } },
      agentOptions: { type: 'object', additionalProperties: true },
      outputSchema: { type: 'object', additionalProperties: true },
      maxDepth: { type: 'number' },
      cause: { type: 'string' },
      deadlineMs: { type: 'number' },
      delivery: { type: 'string' },
      descendantFile: { type: 'string' },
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
      if (!exec.agent) throw new Error('AGENT-00 control requires a live SDK parent')
      let value
      switch (args.operation) {
        case 'discover':
          value = discover(args.provider)
          break
        case 'duplicate': {
          const before = processes.length
          try {
            ctx.subagents.registerProvider({
              name: args.provider, capabilities: NO_CAPABILITIES,
              inheritsParentContext: false,
              start: () => { throw new Error('duplicate fixture must not start') },
            })
            value = { duplicateAccepted: true }
          } catch (error) {
            value = { duplicateAccepted: false, error: errorFacts(error), spawnDelta: processes.length - before }
          }
          break
        }
        case 'start':
          value = await start(args, exec.agent)
          break
        case 'result':
          value = await settle(args.caseId, false)
          break
        case 'cancel':
          value = await settle(args.caseId, true)
          value.descendant = await descendantState(args.descendantFile)
          break
        case 'afterComplete':
          value = await settle(args.caseId, false)
          await activations.get(args.caseId).activation.dispose()
          value.afterCompletionDisposeCalls = 2
          break
        case 'startCancelled':
          value = await startCancelled(args, exec.agent)
          break
        case 'unmount': {
          const fiber = mounted.get(args.caseId)
          if (!fiber) throw new Error(`fixture provider ${args.caseId} is not mounted`)
          await fiber.dispose()
          mounted.delete(args.caseId)
          value = discover(args.provider)
          break
        }
        case 'remount':
          value = await mount(args.caseId)
          break
        case 'hang':
          value = await new Promise(() => {})
          break
        case 'processes':
          value = {
            count: processes.length,
            quiescence: await quiescence(processes),
            records: processes.map(record => ({ ...record.spec, outcome: record.outcome })),
            lifecycle,
            acceptedChildIds: [...childIds],
          }
          break
        default:
          value = { unsupported: args.operation, spawnDelta: 0 }
      }
      return { json: JSON.stringify(value) }
    },
  })))
}
