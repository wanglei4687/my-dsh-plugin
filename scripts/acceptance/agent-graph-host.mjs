import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPublicSafe, checkedVersion, cleanupTemporaryRoot, cli, resources, scrubbedEnv } from './agent-00-sdk.mjs'
import { runComposeSdk } from './agent-compose-sdk.mjs'

const directory = await mkdtemp(join(tmpdir(), 'dsh-agent-graph-'))
let cleanup = { outcome: { code: 0, signal: null }, groupEmpty: true } // No SDK process started yet.
let evidence
try {
  const home = join(directory, 'home')
  const workspace = join(await realpath(directory), 'workspace')
  await Promise.all([mkdir(home), mkdir(workspace)])
  const env = scrubbedEnv(home)
  const dshVersion = checkedVersion(cli, ['--version'], { cwd: directory, env, timeout: 10_000 }).trim()
  assert.equal(dshVersion, process.env.DSH_EXPECTED_VERSION ?? '0.4.0-alpha.1')
  const packageDir = join(resources, 'app.asar/dsh/node_modules/@deepseek-ai')
  const patch = join(directory, 'agent-graph-patch.json')
  await writeFile(patch, JSON.stringify([{ insert: [
    {
      id: 'agent-graph-parent', name: fileURLToPath(new URL('./agent-compose-parent.mjs', import.meta.url)),
      config: { llmModule: join(packageDir, 'dsh-llm/lib/index.js') },
    },
    {
      id: 'agent-graph-host-fixture', name: fileURLToPath(new URL('./agent-graph-host-fixture.mjs', import.meta.url)),
      config: { toolsModule: join(packageDir, 'dsh-tools/lib/index.js'), workspace },
    },
  ] }]))

  cleanup = undefined
  const sdk = await runComposeSdk({ directory, patch, env, timeoutMs: 30_000 }, async (rpc, messages) => {
    const sessionId = 'agent-graph-fixture-parent'
    const callId = 'agent-graph-fixture-call'
    await rpc('session/prompt', {
      sessionId, contentBlocks: [{ type: 'text', text: `AGENTCOMPOSE ${JSON.stringify({
        tool: 'agentgraph_probe', caseId: 'graph-host', callId, args: {},
      })}` }],
    })
    await rpc('session/wait', { sessionId })
    const events = messages.filter(message => message.method === 'session.event'
      && message.params?.sessionId === sessionId).map(message => message.params.event)
    const result = events.find(event => event.type === 'tool/result' && event.data.message?.toolCallId === callId)
    if (process.env.AGENT00_PROGRESS === '1' && (result?.data.isError || result?.data.message?.isError)) {
      const details = JSON.stringify(result.data.message?.content ?? []).slice(0, 600)
      assertPublicSafe(details)
      console.error(`AGENT-07F synthetic result: ${details}`)
    }
    if (!result || result.data.isError || result.data.message.isError) return null
    assert.ok(events.every(event => event.type !== 'subagent/catalog' &&
      !(event.type === 'user/message' && event.data.message?.source?.kind === 'subagent-settled')))
    return JSON.parse(result.data.message.content[0].text)
  }).catch(error => { cleanup = error.cleanup; throw error })
  cleanup = sdk.cleanup
  if (sdk.value === null && process.env.AGENT00_PROGRESS === '1') {
    assertPublicSafe(sdk.stderr)
    console.error(sdk.stderr.slice(-2400))
  }
  assert.ok(sdk.value, 'synthetic Host tool failed')
  assert.equal(await readFile(join(workspace, 'agent-graph-write-sentinel'), 'utf8'), 'synthetic only')
  assert.equal(sdk.value.enforcedReadOnly, false)
  evidence = { dshVersion, ...sdk.value, parentCatalogOrNotice: false, runtimeAdmission: 'NO-GO' }
} finally {
  await cleanupTemporaryRoot(directory, {
    supervisor: cleanup, nativeRanges: 'not-applicable', fixturesClosed: true, directClientsClosed: 'not-applicable',
  })
}
console.log(JSON.stringify({ ...evidence, disposableSdkQuiescent: true, temporaryRootRemoved: true }))
