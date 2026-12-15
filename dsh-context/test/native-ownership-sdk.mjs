// Disposable installed-SDK preset ownership probe; no live profile or provider.
import assert from 'node:assert/strict'
import { assessFixtureOwners } from './fixtures/native-admission.mjs'
import { mkdtemp, rm, readFile, mkdir, writeFile, realpath } from 'node:fs/promises'
import { createRequire, registerHooks } from 'node:module'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const sdkRoot = join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai')
const fixture = JSON.parse(await readFile(new URL('./fixtures/native-ownership.json', import.meta.url)))
const hash = value => createHash('sha256').update(value).digest('hex')
const sdk = name => import(pathToFileURL(join(sdkRoot, name, 'lib/index.js')))
const { Context } = await sdk('cordis')
const { getDshRuntimeVersion, loadOverlayPatches } = await sdk('dsh-app-boot')
const { default: Loader, evaluate } = await sdk('cordis-plugin-loader')
const { default: Group } = await sdk('cordis-plugin-group')
const { default: Llm, LlmAdapter, createUserMessage } = await sdk('dsh-llm')
const { default: Sessions } = await sdk('dsh-session-store')
const { default: Persistence } = await sdk('dsh-session-data-persisted')
const jsonl = await sdk('dsh-session-persistence-jsonl')
const { default: Projections } = await sdk('dsh-session-projection')
const { default: SystemPrompt } = await sdk('dsh-system-prompt')
const { default: Tools } = await sdk('dsh-tools')
const nativeTools = await sdk('dsh-tool-registry-native')
const { default: Agents } = await sdk('dsh-agent')
const { default: AgentLoop } = await sdk('dsh-agent-loop')
const { default: Presets } = await sdk('dsh-agent-preset-registry')
const { default: Meter } = await sdk('dsh-token-meter')
const { default: Commands } = await sdk('dsh-commands')
const commandCompact = await sdk('dsh-command-compact')
const { BasicCompactionEngine } = await sdk('dsh-compaction-basic')
const { ToolResultPruner } = await sdk('dsh-compaction-tool-result-pruner')
const standardPatchPath = join(sdkRoot, fixture.standard.source)
const standardPatchBytes = await readFile(standardPatchPath)
const standardPresetDigest = hash(standardPatchBytes)
const standardDeclarations = loadOverlayPatches('n0-ownership-probe', standardPatchPath)
  .flatMap(patch => Array.isArray(patch.insert) ? patch.insert : [])
  .filter(row => row?.config?.id === fixture.standard.presetId)
assert.equal(standardDeclarations.length, 1, 'standard preset declaration must be unique')
const standardDeclaration = standardDeclarations[0]
assert.equal(standardDeclaration.id, fixture.standard.presetRowId)
assert.equal(standardDeclaration.name, '@deepseek-ai/dsh-agent-preset')
const standardSourceRows = standardDeclaration.config.plugins
assert.ok(Array.isArray(standardSourceRows))
// Resolve the source's `!!js` nodes with the probe's context instead of a live
// profile: no profileContext exists, and the skill directory resolves from the
// installed preset package so transcription stays deterministic and portable.
const expressionContext = { get: () => undefined,
  baseUrl: pathToFileURL(join(sdkRoot, 'dsh-agent-preset/lib/index.js')).href }
const resolveExpressions = value => {
  if (value && typeof value === 'object' && typeof value.__jsExpr === 'string')
    return evaluate(expressionContext, value.__jsExpr)
  if (Array.isArray(value)) return value.map(resolveExpressions)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]) =>
      [key, resolveExpressions(item)]))
  return value
}
const transcribeRow = row => {
  const next = { ...row }
  if (next.group === true && Array.isArray(next.config)) next.config = next.config.map(transcribeRow)
  return resolveExpressions(next)
}
const standardTranscription = standardSourceRows.map(transcribeRow)
const standardTranscriptionDigest = hash(JSON.stringify(standardTranscription))
const flattenPluginRows = rows => rows.flatMap(row =>
  row.group === true ? flattenPluginRows(row.config) : [row])
const standardFlatRows = flattenPluginRows(standardTranscription)
const standardCompactionGroup = standardTranscription.find(row =>
  row.id === fixture.standard.compactionGroupId)
assert.ok(standardCompactionGroup && Array.isArray(standardCompactionGroup.config))
assert.equal(standardCompactionGroup.group, true)
assert.equal(standardCompactionGroup.isolate?.compaction, true)
assert.equal(standardCompactionGroup.isolate?.toolResultPruner, true)
assert.ok(standardCompactionGroup.config.some(row => row.id === fixture.standard.engineRowId &&
  row.name === fixture.standard.engineModule))
const standardDisabledRows = standardFlatRows.filter(row => row.disabled === true)
  .map(row => row.id)
const standardModuleNames = [...new Set(standardFlatRows.map(row => row.name))]
const noOpModuleNames = standardModuleNames.filter(name =>
  name !== 'cordis:group' && name !== fixture.standard.engineModule &&
  name !== fixture.standard.commandModule && name !== fixture.standard.prunerModule)
const report = { schemaVersion: 4, runtime: getDshRuntimeVersion(), node: process.version,
  scope: 'disposable reduced and full-standard presets, installed public SDK',
  fixtureDigest: hash(JSON.stringify(fixture)),
  engineDigest: hash(await readFile(join(sdkRoot, 'dsh-compaction-basic/lib/index.js'))),
  standardPresetDigest,
  standardPresetTranscriptionDigest: standardTranscriptionDigest,
  standardPreset: {
    source: '@deepseek-ai/' + fixture.standard.source,
    bytes: standardPatchBytes.length,
    digest: standardPresetDigest,
    transcriptionDigest: standardTranscriptionDigest,
    declaredRows: standardFlatRows.length,
    disabledRows: standardDisabledRows,
    noOpModules: noOpModuleNames,
    compactionIsolate: standardCompactionGroup.isolate,
    compactionGroupRows: standardCompactionGroup.config.map(row =>
      ({ id: row.id, module: row.name, disabled: row.disabled === true })),
  },
  providerCalls: 0, syntheticAdapterCalls: 0, cases: [],
  productionAdmission: 'not implemented', liveDesktop: 'unverified' }
const root = await mkdtemp(join(tmpdir(), 'dsh-n0-ownership-'))
try {
  // Copy the public compiled entry, not a query-string import or a subclass alias.
  // The bundled engine has no relative runtime imports; peers remain host-owned.
  const copyRoot = join(root, 'engine-copy')
  await mkdir(join(copyRoot, 'lib'), { recursive: true })
  const originalBytes = await readFile(join(sdkRoot, 'dsh-compaction-basic/lib/index.js'))
  await writeFile(join(copyRoot, 'lib/index.js'), originalBytes)
  await writeFile(join(copyRoot, 'package.json'), await readFile(join(sdkRoot, 'dsh-compaction-basic/package.json')))
  const copyUrl = pathToFileURL(await realpath(join(copyRoot, 'lib/index.js'))).href
  const hostRequire = createRequire(pathToFileURL(join(sdkRoot, 'dsh-compaction-basic/lib/index.js')))
  // ASAR virtual directories cannot be traversed through an OS symlink. Resolve
  // only this copied entry's bare peers through the original public package.
  const peerResolver = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL === copyUrl && !specifier.startsWith('node:') &&
        !specifier.startsWith('.') && !specifier.includes('://'))
      return nextResolve(pathToFileURL(hostRequire.resolve(specifier)).href, context)
    return nextResolve(specifier, context)
  } })
  let CopiedEngine
  try { ({ BasicCompactionEngine: CopiedEngine } = await import(copyUrl)) }
  finally { peerResolver.deregister() }
  assert.notEqual(CopiedEngine, BasicCompactionEngine)
  assert.equal(hash(await readFile(join(copyRoot, 'lib/index.js'))), report.engineDigest)
  report.moduleCopy = { sameBytes: true, distinctConstructor: true, sharedHostPeers: true,
    engineDigest: report.engineDigest }
  const fixtureModules = new Set(['fixture/stock-engine', 'fixture/copied-engine'])
  for (const mode of [...fixture.modes, ...fixture.standard.modes]) {
    const isStandard = fixture.standard.modes.includes(mode)
    const ctx = new Context()
    const calls = [], instances = []
    const adapterCallsBefore = report.syntheticAdapterCalls
    const instrument = (Base, moduleIdentity) => class Probe extends Base {
      constructor(child, config) { super(child, config); this.fixtureIdentity = mode + '-' + instances.length; this.fixtureModuleIdentity = moduleIdentity; instances.push(this) }
      async compactIfNeeded(agent, trigger, signal) {
        calls.push({ owner: this.fixtureIdentity, method: 'compactIfNeeded', trigger, sameSession: agent.session.id === mode })
        return super.compactIfNeeded(agent, trigger, signal)
      }
      async compactNow(agent, signal, commandId) {
        calls.push({ owner: this.fixtureIdentity, method: 'compactNow', commandIdPresent: Boolean(commandId) })
        return super.compactNow(agent, signal, commandId)
      }
      async summarize() {
        throw new Error('ownership probe must not summarize')
      }
    }
    const Probe = instrument(BasicCompactionEngine, 'installed')
    const CopiedProbe = instrument(CopiedEngine, 'copied')
    class FixtureAdapter extends LlmAdapter {
      async resolveModel(provider, model) {
        return { provider, id: model, name: model, context: { contextWindow: fixture.contextWindow } }
      }
      async * stream() {
        report.syntheticAdapterCalls++
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'synthetic answer' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    }
    try {
      ctx.baseUrl = pathToFileURL(root).href + '/'
      await ctx.plugin(Loader)
      ctx.loader.builtins.group = Group
      const modules = new Map([
        ['fixture/stock-engine', Probe],
        ['fixture/copied-engine', CopiedProbe],
        ['@deepseek-ai/dsh-command-compact', commandCompact],
        ['@deepseek-ai/dsh-compaction-tool-result-pruner', ToolResultPruner],
      ])
      if (isStandard) for (const name of noOpModuleNames)
        modules.set(name, { name: 'probe-noop:' + name, apply() {} })
      ctx.loader.internal = { version: 'v2', async import(name) {
        assert.ok(modules.has(name), 'Unexpected preset module: ' + name)
        return modules.get(name)
      } }
      await ctx.plugin(jsonl, { root: join(root, mode), compression: 'zstd' })
      for (const plugin of [Llm, Sessions, Persistence, Projections, SystemPrompt, Tools,
        nativeTools, Agents, AgentLoop, Meter, Commands]) await ctx.plugin(plugin, {})
      ctx.llm.registerAdapter([fixture.route.provider], new FixtureAdapter())
      await ctx.plugin(Presets, { default: mode })
      let effectiveStandardRows
      if (isStandard) {
        effectiveStandardRows = structuredClone(standardTranscription)
        const group = effectiveStandardRows.find(row => row.id === fixture.standard.compactionGroupId)
        const engineIndex = group.config.findIndex(row => row.id === fixture.standard.engineRowId)
        assert.ok(engineIndex >= 0, 'standard compaction engine row must exist')
        assert.equal(group.config[engineIndex].name, fixture.standard.engineModule)
        if (mode === 'full-standard-missing') {
          group.config.splice(engineIndex, 1)
        } else {
          group.config[engineIndex] = { ...group.config[engineIndex],
            name: fixture.standard.fixtureEngineModule, config: fixture.engine }
          if (mode === 'full-standard-duplicate') group.config.push({ ...structuredClone(group.config[engineIndex]),
            id: 'duplicate-' + fixture.standard.engineRowId })
        }
        await ctx.agentPresets.register({ id: mode, plugins: effectiveStandardRows })
      } else {
        const engineRow = id => ({ id, name: 'fixture/stock-engine', config: fixture.engine })
        const rows = mode === 'missing' ? [] : [{ ...engineRow('engine'),
          name: mode === 'copied-stock' ? 'fixture/copied-engine' : 'fixture/stock-engine' }]
        if (mode === 'duplicate') rows.push(engineRow('duplicate-engine'))
        if (mode === 'duplicate-modules') rows.push({ ...engineRow('copied-engine'), name: 'fixture/copied-engine' })
        rows.push({ id: 'command', name: '@deepseek-ai/dsh-command-compact' },
          { id: 'pruner', name: '@deepseek-ai/dsh-compaction-tool-result-pruner' })
        const groups = [{ id: 'compaction', name: 'cordis:group', group: true,
          isolate: fixture.isolatedServices, config: rows }]
        if (['duplicate-realms', 'duplicate-modules-realms'].includes(mode)) groups.push({ id: 'second-compaction', name: 'cordis:group',
          group: true, isolate: fixture.isolatedServices, config: [{ ...engineRow('second-engine'), name: mode === 'duplicate-modules-realms' ? 'fixture/copied-engine' : 'fixture/stock-engine' }] })
        await ctx.agentPresets.register({ id: mode, plugins: groups })
      }
      const roster = await ctx.agentPresets.list()
      const broken = roster.find(row => row.id === mode)?.broken ?? null
      const declaredEngines = isStandard
        ? (mode === 'full-standard-missing' ? 0 : mode === 'full-standard-duplicate' ? 2 : 1)
        : (['stock', 'copied-stock'].includes(mode) ? 1 : mode === 'missing' ? 0 : 2)
      const observed = { mode, presetKind: isStandard ? 'standard' : 'reduced', declaredEngines,
        constructedEngines: instances.length, broken, dispatched: false, calls }
      const composition = ctx.agentPresets.inspectCompositions().filter(item => item.id === mode)
      const activeOwners = composition.flatMap(item => item.modules)
        .filter(item => fixtureModules.has(item.moduleName)).map(item => item.moduleName)
      const preflight = assessFixtureOwners({ broken, activeOwners,
        constructedOwners: instances.map(instance => instance.fixtureIdentity) })
      observed.activeOwners = activeOwners.length
      observed.activeOwnerModules = activeOwners
      observed.constructedModuleIdentities = instances.map(instance => instance.fixtureModuleIdentity)
      observed.preflight = preflight
      if (['duplicate-realms', 'duplicate-modules-realms'].includes(mode)) {
        assert.equal(broken, null, 'Cross-realm declarations should characterize host acceptance')
        assert.equal(instances.length, 2)
        assert.equal(activeOwners.length, 2)
        if (mode === 'duplicate-modules-realms') {
          assert.deepEqual(instances.map(instance => instance.fixtureModuleIdentity).sort(), ['copied', 'installed'])
          assert.equal(new Set(activeOwners).size, 2)
        }
        // Inspect a real composed Agent without starting a turn or invoking /compact.
        const handle = await ctx.agents.create({ sessionId: mode, agentOptions: fixture.route,
          setup: async child => { await ctx.agentPresets.mount(child, mode) } })
        const agent = handle.agent
        const resolved = ctx.agentPresets.serviceFor(agent, 'compaction')
        assert.ok(instances.some(instance => instance.fixtureIdentity === resolved.fixtureIdentity))
        const joined = ctx.agentPresets.inspectCompositions(agent.ctx)
        assert.equal(joined.flatMap(item => item.modules)
          .filter(item => fixtureModules.has(item.moduleName)).length, 2)
        assert.equal(agent.session.snapshotEvents().filter(e => e.type.startsWith('compaction/')).length, 0)
        observed.agentComposed = true
        observed.resolverReturnedOwner = resolved.fixtureIdentity
        // Returning one owner does not establish exclusivity; stop before execution.
        assert.equal(preflight.admitted, false)
        assert.equal(preflight.reason, 'multiple-owners')
        assert.equal(calls.length, 0)
        observed.admission = 'blocked by probe preflight; host registry reports healthy'
        observed.compactionWrites = 0
      } else if (isStandard && mode !== 'full-standard') {
        assert.ok(broken, 'Ambiguous/missing full-standard preset must be reported unusable')
        assert.match(broken, mode === 'full-standard-missing' ? /waiting for compaction/ : /service .compaction. has been registered/)
        await assert.rejects(ctx.agents.create({ sessionId: mode, agentOptions: fixture.route,
          setup: async child => { await ctx.agentPresets.mount(child, mode) } }))
        assert.equal(calls.length, 0)
        const group = effectiveStandardRows.find(row => row.id === fixture.standard.compactionGroupId)
        observed.standardCompactionRows = group.config.map(row =>
          ({ id: row.id, module: row.name, disabled: row.disabled === true }))
        observed.admission = 'rejected by installed preset registry'
      } else if (!['stock', 'copied-stock', 'full-standard'].includes(mode)) {
        assert.ok(broken, 'Ambiguous/missing preset must be reported unusable')
        assert.match(broken, mode === 'missing' ? /waiting for compaction/ : /service .compaction. has been registered/)
        await assert.rejects(ctx.agents.create({ sessionId: mode, agentOptions: fixture.route,
          setup: async child => { await ctx.agentPresets.mount(child, mode) } }))
        assert.equal(calls.length, 0)
        observed.admission = 'rejected by installed preset registry'
      } else {
        assert.equal(broken, null)
        assert.equal(preflight.admitted, true)
        assert.equal(instances.length, 1)
        const handle = await ctx.agents.create({ sessionId: mode, agentOptions: fixture.route,
          setup: async child => { await ctx.agentPresets.mount(child, mode) } })
        const agent = handle.agent
        const owner = ctx.agentPresets.serviceFor(agent, 'compaction')
        assert.equal(owner.fixtureIdentity, instances[0].fixtureIdentity)
        assert.equal(ctx.get('compaction'), undefined)
        const inspection = ctx.agentPresets.inspectCompositions(agent.ctx)
        assert.equal(inspection.length, 1)
        assert.deepEqual(inspection[0].leakedServices, [])
        assert.ok(ctx.commands.list(agent).some(row => row.name === 'compact'))
        const command = await ctx.commands.execute(agent, '/compact', [], new AbortController().signal)
        assert.equal(command.result.kind, 'success')
        assert.equal(calls.filter(row => row.method === 'compactNow').length, 1)
        agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Synthetic ownership check.' }], source: { kind: 'user' } }))
        await agent.whenIdle()
        assert.equal(report.syntheticAdapterCalls - adapterCallsBefore, 1)
        assert.equal(calls.filter(row => row.method === 'compactIfNeeded').length, 1)
        assert.equal(calls.find(row => row.method === 'compactIfNeeded').trigger, 'pressure')
        assert.equal(calls.find(row => row.method === 'compactIfNeeded').sameSession, true)
        assert.equal(ctx.agentPresets.composedPreset(agent.ctx), mode)
        assert.equal(ctx.agentPresets.serviceFor(agent, 'compaction').fixtureIdentity, owner.fixtureIdentity)
        assert.ok(calls.every(call => call.owner === owner.fixtureIdentity))
        assert.ok(ctx.agentPresets.serviceFor(agent, 'toolResultPruner') instanceof ToolResultPruner)
        assert.equal(ctx.get('toolResultPruner'), undefined)
        const events = agent.session.snapshotEvents()
        assert.equal(events.filter(e => e.type === 'assistant/message').length, 1)
        assert.equal(events.filter(e => e.type === 'turn/end' && e.data.reason.kind === 'completed').length, 1)
        assert.equal(events.filter(e => e.type.startsWith('compaction/')).length, 0)
        observed.dispatched = true
        observed.admission = 'one isolated owner'
        observed.command = command.result.kind
        observed.compactionWrites = 0
        observed.syntheticCompletedTurns = 1
        assert.equal(owner.fixtureModuleIdentity, mode === 'copied-stock' ? 'copied' : 'installed')
        observed.leakedServices = inspection[0].leakedServices
        if (isStandard) {
          const activeModules = inspection[0].modules.map(item => item.moduleName)
          const expectedModules = flattenPluginRows(effectiveStandardRows)
            .filter(row => row.disabled !== true).map(row => row.name)
          assert.deepEqual([...activeModules].sort(), [...expectedModules].sort(),
            'admitted full-standard preset must activate exactly its declared enabled rows')
          const group = effectiveStandardRows.find(row => row.id === fixture.standard.compactionGroupId)
          assert.equal(group.config.filter(row => row.name === fixture.standard.fixtureEngineModule).length, 1)
          assert.equal(group.config.filter(row => row.name === fixture.standard.prunerModule).length, 1)
          const pruner = ctx.agentPresets.serviceFor(agent, 'toolResultPruner')
          assert.ok(pruner instanceof ToolResultPruner)
          assert.deepEqual(pruner.config, { thresholdChars: 8192, headChars: 4096, tailChars: 1024 })
          const imageOffloadRoot = ctx.get('imageOffload')
          const imageOffloadPreset = ctx.agentPresets.serviceFor(agent, 'imageOffload')
          const summaryErrorRoot = ctx.get('summaryErrorRecovery')
          const summaryErrorPreset = ctx.agentPresets.serviceFor(agent, 'summaryErrorRecovery')
          observed.activeStandardModules = activeModules.length
          observed.standardCompactionRows = group.config.map(row =>
            ({ id: row.id, module: row.name, disabled: row.disabled === true }))
          observed.optionalHooks = {
            imageOffload: {
              status: 'not-exercised',
              serviceObserved: { root: imageOffloadRoot !== undefined,
                preset: imageOffloadPreset !== undefined },
              declaredInStandardPreset: standardFlatRows.some(row =>
                row.name === '@deepseek-ai/dsh-compaction-image-offload'),
              reason: 'RC2 exposes no public image-offload service; @deepseek-ai/dsh-compaction-image-offload is a listener-only plugin (apply/inject, no Cordis service), and the standard preset compaction group declares no image-offload row. No image-offload owner exists in this probe composition to exercise.',
            },
            summaryErrorRecovery: {
              status: 'not-exercised',
              serviceObserved: { root: summaryErrorRoot !== undefined,
                preset: summaryErrorPreset !== undefined },
              declaredInStandardPreset: standardFlatRows.some(row =>
                row.id === 'summary-error-recovery' || row.name.includes('summary-error')),
              reason: 'RC2 exposes no public summary-error recovery service; compaction-basic dispatches the compaction/summary-error Cordis waterfall with a false default and exposes no public ownership API. The standard preset declares no recovery row, so no recovery owner exists to exercise.',
            },
          }
          assert.equal(events.filter(e => e.type.startsWith('image/')).length, 0)
        }
      }
      report.cases.push(observed)
    } finally { await ctx.fiber.dispose() }
  }
  const admittedStandard = report.cases.find(row => row.mode === 'full-standard')
  report.optionalHooks = admittedStandard?.optionalHooks ?? null
  report.decision = 'Reduced and full-standard preset ownership characterized; cross-realm ambiguity blocked by probe preflight; missing and same-group duplicate compaction rejected by the installed preset registry; image-offload and summary-error recovery ownership not exercised because RC2 exposes no public service; no production admission is provided'
  console.log(JSON.stringify(report, null, 2))
} finally { await rm(root, { recursive: true, force: true }) }
