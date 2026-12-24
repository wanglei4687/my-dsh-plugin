import { isTraceIdentifier } from './agent-trace.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// Host lifecycle evidence attaches a pending adapter trace (keyed by the
// adapter-minted nativeRunId) to the Host runId and parent session. Only
// external runs are correlated; local child ids never own an external trace.
export function parseAgentTraceRunInfo(info) {
  if (!isObject(info) || info.local !== false) return null
  const nativeRunId = isTraceIdentifier(info.id) ? info.id : null
  const runId = isTraceIdentifier(info.runId) ? info.runId : null
  const sessionId = isTraceIdentifier(info.parentSessionId) ? info.parentSessionId : null
  const provider = isTraceIdentifier(info.provider) ? info.provider : null
  if (nativeRunId === null || runId === null || sessionId === null || provider === null) return null
  return { nativeRunId, runId, sessionId, provider }
}

export function attachNativeAgentTrace(ctx, trace) {
  if (typeof ctx?.on !== 'function' || !trace ||
      typeof trace.attach !== 'function' || typeof trace.end !== 'function') {
    throw Error('Invalid native agent trace attachment')
  }
  let closed = false
  const listener = fn => (...args) => {
    if (closed) return
    try {
      const parsed = parseAgentTraceRunInfo(args[0])
      if (parsed) fn(parsed)
    } catch {
      // Observation must never change Host lifecycle handling.
    }
  }
  const onStart = listener(info => trace.attach(info))
  const onEnd = listener(info => trace.end(info))
  const offs = []
  for (const [event, fn] of [['subagent/start', onStart], ['subagent/end', onEnd]]) {
    const off = ctx.on(event, fn, { global: true })
    if (typeof off === 'function') offs.push(off)
  }
  return () => {
    if (closed) return
    closed = true
    for (const off of offs.splice(0).reverse()) {
      try { off() } catch {}
    }
  }
}
