import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

import { settleRunResult, subprocessRunHandle } from '@deepseek-ai/dsh-subagent'

import { CodexLatestWire } from './wire.js'

export const DEFAULT_DISPOSE_GRACE_MS = 3_000

const codexPackageJsonPath = createRequire(import.meta.url).resolve('@openai/codex/package.json')
const codexPackageManifest = JSON.parse(readFileSync(codexPackageJsonPath, 'utf8'))
const CODEX_PACKAGE_BIN = resolve(dirname(codexPackageJsonPath), codexPackageManifest.bin.codex)

function failureDiagnostic(facts) {
  const fields = ['product: Codex', `stage: ${facts.stage}`, `category: ${facts.category}`]
  if (facts.httpStatus !== undefined) fields.push(`HTTP status: ${facts.httpStatus}`)
  for (const [label, value] of [['exit code', facts.outcome?.exitCode], ['signal', facts.outcome?.signal]]) {
    if (value !== null && value !== undefined) fields.push(`${label}: ${value}`)
  }
  return `Product subagent failure (${fields.join('; ')})`
}

class CodexLatestRunFailure extends Error {
  constructor(facts, cause) {
    super(`codex-latest: ${failureDiagnostic(facts)}`, cause === undefined ? undefined : { cause })
    this.name = 'CodexLatestRunFailure'
    this.facts = facts
  }
}

export function codexLatestStartupFailure(cause) {
  return new CodexLatestRunFailure({ stage: 'initialize', category: 'unknown' }, cause)
}

export function codexLatestAppServerArgv() {
  return [process.execPath, CODEX_PACKAGE_BIN, 'app-server', '--stdio']
}

export function textTask(prompt) {
  if (prompt.length === 0) {
    throw new Error('codex-latest: the one-shot task must contain only text blocks')
  }
  const texts = []
  for (const block of prompt) {
    if (block.type !== 'text') {
      throw new Error('codex-latest: the one-shot task must contain only text blocks')
    }
    texts.push(block.text)
  }
  if (texts.every(text => text.trim().length === 0)) {
    throw new Error('codex-latest: the one-shot task must not be empty')
  }
  return texts
}

function thrown(value) {
  return value instanceof Error ? value : new Error(String(value))
}

export async function disposeCodexLatestChild(wire, child) {
  wire.close()

  let outcome
  void child.done.then(value => { outcome = value }, () => {})
  try {
    child.stdin?.end()
  } catch {
    // A concurrently closed stdin does not change range ownership below.
  }
  child.terminate()
  try {
    await child.waitForExit()
  } catch (error) {
    throw new CodexLatestRunFailure({ stage: 'teardown', category: 'unknown', outcome }, thrown(error))
  }
  await child.done.catch(() => {})
}

export async function startCodexLatestRun(request, spec) {
  const texts = textTask(request.prompt)
  if (request.signal.aborted) {
    throw new Error('codex-latest: request was aborted before app-server startup')
  }

  let child
  try {
    child = spec.spawn({
      argv: codexLatestAppServerArgv(),
      cwd: spec.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: spec.disposeGraceMs,
      env: spec.env,
    })
  } catch (error) {
    throw new CodexLatestRunFailure({ stage: 'initialize', category: 'unknown' }, thrown(error))
  }

  const wire = new CodexLatestWire(child.stdout, child.stdin, spec.model)
  const onStderr = chunk => {
    const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    try {
      writeFileSync(process.stderr.fd, bytes)
    } catch {
      // Host stderr is an observation sink, not a child-run failure authority.
    }
  }
  const onStderrError = () => {}
  child.stderr?.on('data', onStderr)
  child.stderr?.on('error', onStderrError)
  const disposeProcess = async () => {
    try {
      await disposeCodexLatestChild(wire, child)
      await new Promise(resolve => { setImmediate(resolve) })
    } finally {
      child.stderr?.off('data', onStderr)
      child.stderr?.off('error', onStderrError)
    }
  }

  let processFailureFacts
  const processFailure = child.done.then(
    outcome => {
      processFailureFacts = { stage: 'process', category: 'process', outcome }
      throw new CodexLatestRunFailure(processFailureFacts)
    },
    error => {
      processFailureFacts = { stage: 'process', category: 'unknown' }
      throw new CodexLatestRunFailure(processFailureFacts, thrown(error))
    },
  )
  processFailure.catch(() => {})

  const runAbort = new AbortController()
  const requestCancel = () => {
    if (runAbort.signal.aborted) return
    runAbort.abort(new Error('codex-latest: run cancelled locally'))
    wire.interrupt()
  }
  const onAbort = () => { requestCancel() }
  request.signal.addEventListener('abort', onAbort, { once: true })

  let startupStage = 'initialize'
  try {
    wire.start()
    await Promise.race([wire.initialize(request.signal), processFailure])
    startupStage = 'thread-start'
    await Promise.race([wire.startThread(spec.cwd, request.signal), processFailure])
  } catch (error) {
    request.signal.removeEventListener('abort', onAbort)
    const cancelledBeforeCleanup = runAbort.signal.aborted
    if (!(error instanceof CodexLatestRunFailure) && !cancelledBeforeCleanup) {
      await new Promise(resolve => { setImmediate(resolve) })
    }
    const failure = new CodexLatestRunFailure({
      stage: startupStage,
      category: 'unknown',
      outcome: error instanceof CodexLatestRunFailure ? error.facts.outcome : processFailureFacts?.outcome,
    }, thrown(error))
    try {
      await disposeProcess()
    } catch (disposeError) {
      const cleanupFailure = thrown(disposeError)
      throw new AggregateError([failure, cleanupFailure], `${failure.message}; ${cleanupFailure.message}`)
    }
    if (cancelledBeforeCleanup) {
      throw new Error('codex-latest: request was aborted before run publication')
    }
    try {
      request.signal.throwIfAborted()
    } catch {
      throw new Error('codex-latest: request was aborted before run publication')
    }
    throw failure
  }

  const collectOutput = () => wire.collectOutput()
  let diagnostic
  const recordFailureDiagnostic = facts => {
    const failure = failureDiagnostic(facts)
    const permission = wire.collectDiagnostic()
    diagnostic = permission === undefined ? failure : `${failure}\n${permission}`
    return diagnostic
  }
  const withProcessOutcome = facts => {
    const outcome = processFailureFacts?.outcome
    return outcome === undefined ? facts : { ...facts, outcome }
  }
  const publishedProcessFailure = processFailure.catch(async error => {
    await new Promise(resolve => { setImmediate(resolve) })
    throw error
  })
  const result = settleRunResult({
    attempt: async () => {
      try {
        const terminal = await Promise.race([
          wire.runTurn(texts, runAbort.signal),
          publishedProcessFailure,
        ])
        if (terminal.stopReason === 'completed') return terminal
        await new Promise(resolve => { setImmediate(resolve) })
        return { ...terminal, diagnostic: recordFailureDiagnostic(withProcessOutcome(wire.collectFailure())) }
      } catch (error) {
        await new Promise(resolve => { setImmediate(resolve) })
        const endedBeforeTerminal = wire.endedBeforeTerminal()
        if (endedBeforeTerminal && processFailureFacts === undefined && !runAbort.signal.aborted) {
          try {
            if (await child.waitForExit(AbortSignal.timeout(Math.ceil(spec.disposeGraceMs)))) await child.done
          } catch {
            // The wire failure remains authoritative when exit observation fails.
          }
        }
        const facts = error instanceof CodexLatestRunFailure
          ? error.facts
          : endedBeforeTerminal && processFailureFacts !== undefined
            ? processFailureFacts
            : withProcessOutcome(wire.collectFailure())
        recordFailureDiagnostic(facts)
        throw error instanceof CodexLatestRunFailure ? error : new CodexLatestRunFailure(facts, thrown(error))
      }
    },
    collectOutput,
    collectDiagnostic: () => diagnostic,
    cancelled: () => runAbort.signal.aborted,
    onError: spec.onError,
    signal: request.signal,
    onAbort,
  })

  return subprocessRunHandle({
    id: randomUUID(),
    result,
    signal: request.signal,
    onAbort,
    requestCancel,
    teardown: disposeProcess,
  })
}
