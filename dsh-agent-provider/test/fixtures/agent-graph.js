// Test-only characterization of a fresh, bounded graph. Hooks simulate trusted
// decisions; they do not give this fixture authority to dispatch any real provider.
const ceilings = Object.freeze({
  maxNodes: 8, maxEdges: 16, parallel: 4,
  inputBytes: 16 * 1024, outputBytes: 16 * 1024, totalBytes: 64 * 1024,
  nodeTimeoutMs: 30_000, graphTimeoutMs: 120_000,
})

const bytes = text => Buffer.byteLength(text, 'utf8')
const text = value => typeof value === 'string' && value.isWellFormed()
const failure = code => Object.assign(new Error(`agent-graph: ${code}`), { code })

function plain(value, allowed, required = allowed) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const descriptors = Object.getOwnPropertyDescriptors(value)
  return Reflect.ownKeys(descriptors).every(key => allowed.includes(key) && 'value' in descriptors[key])
    && required.every(key => Object.hasOwn(descriptors, key))
}

function denseList(value, min, max) {
  return Array.isArray(value) && value.length >= min && value.length <= max
    && Object.getPrototypeOf(value) === Array.prototype
    && Reflect.ownKeys(value).length === value.length + 1
    && Array.from({ length: value.length }, (_, index) => index).every(index => {
      const descriptor = Object.getOwnPropertyDescriptor(value, index)
      return descriptor && 'value' in descriptor
    })
}

function normalize(spec) {
  if (!plain(spec, ['version', 'nodes', 'edges', 'limits'], ['version', 'nodes', 'edges'])
    || spec.version !== 'agent-graph/v1') throw failure('invalid-graph')
  const overrides = Object.hasOwn(spec, 'limits') ? spec.limits : {}
  if (!plain(overrides, Object.keys(ceilings), [])) throw failure('invalid-limits')
  const limits = Object.freeze(Object.fromEntries(Object.entries(ceilings).map(([name, ceiling]) => {
    const value = Object.hasOwn(overrides, name) ? overrides[name] : ceiling
    if (!Number.isSafeInteger(value) || value < 1 || value > ceiling) throw failure('invalid-limits')
    return [name, value]
  })))
  if (!denseList(spec.nodes, 1, limits.maxNodes) || !denseList(spec.edges, 0, limits.maxEdges)) {
    throw failure('invalid-graph')
  }
  const prerequisites = new Map()
  const nodes = Array.from(spec.nodes, node => {
    if (!plain(node, ['id', 'input']) || typeof node.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(node.id)
      || prerequisites.has(node.id) || !text(node.input) || bytes(node.input) > limits.inputBytes) {
      throw failure('invalid-graph')
    }
    prerequisites.set(node.id, new Set())
    return { id: node.id, input: node.input }
  })
  for (const edge of spec.edges) {
    if (!plain(edge, ['from', 'to']) || !prerequisites.has(edge.from) || !prerequisites.has(edge.to)
      || edge.from === edge.to || prerequisites.get(edge.to).has(edge.from)) throw failure('invalid-graph')
    prerequisites.get(edge.to).add(edge.from)
  }
  const done = new Set()
  for (let size = 0; size < nodes.length; size = done.size) {
    for (const { id } of nodes) if ([...prerequisites.get(id)].every(parent => done.has(parent))) done.add(id)
    if (done.size === size) throw failure('invalid-graph')
  }
  const inputBytes = nodes.reduce((total, node) => total + bytes(node.input), 0)
  if (inputBytes > limits.totalBytes) throw failure('total-limit')
  return Object.freeze({ limits, inputBytes, nodes: Object.freeze(nodes.map(node => Object.freeze({
    ...node,
    parents: Object.freeze(nodes.filter(candidate => prerequisites.get(node.id).has(candidate.id)).map(candidate => candidate.id)),
    copies: 1 + nodes.filter(candidate => prerequisites.get(candidate.id).has(node.id)).length,
  }))) })
}

export async function runAgentGraph(spec, { authorize, start, signal } = {}) {
  const graph = normalize(spec)
  if (typeof authorize !== 'function' || typeof start !== 'function'
    || (signal !== undefined && !(signal instanceof AbortSignal))) throw failure('invalid-options')
  const controller = new AbortController()
  const records = graph.nodes.map(node => ({ node }))
  const results = new Map()
  const running = new Set()
  const childIds = new Set()
  const handles = new Map()
  let totalBytes = graph.inputBytes
  let error
  let cleanupFailed = false

  const dispose = record => {
    if (record.handle && !record.disposed) {
      record.disposed = Promise.resolve().then(() => record.handle.dispose()).catch(() => {
        cleanupFailed = true
        stop('cleanup')
      })
    }
    return record.disposed
  }

  function stop(code) {
    if (error) return
    error = failure(code)
    controller.abort()
    for (const record of records) void dispose(record)
  }

  function permit(phase, nodeId, sourceId) {
    if (error) return false
    try {
      if (authorize({ phase, nodeId, ...(sourceId === undefined ? {} : { sourceId }) }) === true) return !error
    } catch { /* deny closed with no decision internals */ }
    stop('unauthorized')
    return false
  }

  async function execute(record) {
    const { node } = record
    const timer = setTimeout(() => stop('node-timeout'), graph.limits.nodeTimeoutMs)
    try {
      if (!permit('dispatch', node.id)) return
      const dependencies = []
      for (const nodeId of node.parents) {
        if (!permit('edge', node.id, nodeId)) return
        dependencies.push(Object.freeze({ nodeId, text: results.get(nodeId) }))
      }
      if (!permit('start', node.id)) return
      let handle
      try {
        handle = await start({ nodeId: node.id, input: node.input, dependencies: Object.freeze(dependencies), signal: controller.signal })
      } catch { return stop('start') }
      if (handles.has(handle)) return stop('duplicate-child') // Dispose the exact handle once.
      if (!handle || typeof handle.dispose !== 'function') {
        void Promise.resolve(handle?.result).catch(() => {})
        return stop('invalid-activation')
      }
      handles.set(handle, record)
      record.handle = handle
      const terminal = handle.result
      const result = Promise.resolve(terminal).then(value => ({ value }), () => ({ rejected: true }))
      if (typeof handle.childId !== 'string' || !handle.childId || typeof terminal?.then !== 'function') {
        stop('invalid-activation')
      } else if (childIds.has(handle.childId)) {
        stop('duplicate-child')
      } else {
        childIds.add(handle.childId)
      }
      if (error) void dispose(record)
      const outcome = await result
      await dispose(record)
      if (error) return
      if (outcome.rejected) return stop('result')
      const value = outcome.value
      const output = Array.isArray(value?.output) && value.output.length === 1 ? value.output[0] : null
      if (value?.stopReason !== 'completed' || !plain(output, ['type', 'text']) || output.type !== 'text'
        || !text(output.text)) return stop('invalid-result')
      const outputBytes = bytes(output.text)
      if (outputBytes > graph.limits.outputBytes) return stop('output-limit')
      if (totalBytes + outputBytes * node.copies > graph.limits.totalBytes) return stop('total-limit')
      totalBytes += outputBytes * node.copies
      results.set(node.id, output.text)
    } catch { stop('invalid-activation') }
    finally { clearTimeout(timer) }
  }

  const abort = () => stop('aborted')
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const deadline = setTimeout(() => stop('graph-timeout'), graph.limits.graphTimeoutMs)
  try {
    while (!error && results.size < records.length) {
      for (const record of records) {
        if (error || running.size >= graph.limits.parallel) break
        if (record.started || !record.node.parents.every(id => results.has(id))) continue
        record.started = true
        const job = execute(record).finally(() => running.delete(job))
        running.add(job)
      }
      if (!running.size) { stop('invalid-graph'); break }
      await Promise.race(running)
    }
    await Promise.all(running)
    await Promise.all(records.map(dispose))
    if (cleanupFailed) throw failure('cleanup')
    if (error) throw error
    for (const record of records) if (!permit('output', record.node.id)) throw error
    return records.map(({ node }) => Object.freeze({ nodeId: node.id, text: results.get(node.id) }))
  } finally {
    clearTimeout(deadline)
    signal?.removeEventListener('abort', abort)
  }
}
