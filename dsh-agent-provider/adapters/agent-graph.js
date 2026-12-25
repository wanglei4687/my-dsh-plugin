import { posix } from 'node:path'

import { validateAgentRequest } from '../contracts/index.js'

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

function ownedPath(value) {
  if (!text(value) || value.length === 0 || value.length > 1024 || value.includes('\\') ||
    posix.isAbsolute(value) || /^[a-zA-Z]:/.test(value)) return null
  const normalized = posix.normalize(value)
  return normalized === '.' || normalized === '..' || normalized.startsWith('../') ? null : normalized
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
  const workspaces = new Set()
  const files = new Set()
  const nodes = Array.from(spec.nodes, node => {
    if (!plain(node, ['id', 'request', 'ownedFiles', 'resume', 'optional'], ['id', 'request', 'ownedFiles']) ||
      typeof node.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(node.id) ||
      prerequisites.has(node.id) || !validateAgentRequest(node.request).ok ||
      !denseList(node.ownedFiles, 0, 32) || (node.optional !== undefined && typeof node.optional !== 'boolean')) {
      throw failure('invalid-graph')
    }
    if (workspaces.has(node.request.workspaceBinding.workspaceId)) throw failure('shared-workspace')
    workspaces.add(node.request.workspaceBinding.workspaceId)
    const ownedFiles = node.ownedFiles.map(value => {
      const path = ownedPath(value)
      if (path === null || files.has(path)) throw failure('shared-files')
      files.add(path)
      return path
    })
    let resume = null
    if (node.resume !== undefined) {
      if (!plain(node.resume, ['run', 'externalSession', 'method'], ['run', 'externalSession']) ||
        (node.resume.run === null || !['object', 'function'].includes(typeof node.resume.run)) ||
        (node.resume.method !== undefined && !['resume', 'load'].includes(node.resume.method))) {
        throw failure('invalid-graph')
      }
      resume = Object.freeze({
        run: node.resume.run,
        externalSession: node.resume.externalSession,
        method: node.resume.method ?? 'resume',
      })
    }
    if (node.optional === true && resume === null) throw failure('invalid-optional')
    let inputBytes
    try {
      inputBytes = bytes(JSON.stringify(node.request))
    } catch {
      throw failure('invalid-graph')
    }
    if (inputBytes > limits.inputBytes) throw failure('input-limit')
    prerequisites.set(node.id, new Set())
    return Object.freeze({
      id: node.id,
      request: node.request,
      ownedFiles: Object.freeze(ownedFiles),
      resume,
      optional: node.optional === true,
      inputBytes,
    })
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
  const inputBytes = nodes.reduce((total, node) => total + node.inputBytes, 0)
  if (inputBytes > limits.totalBytes) throw failure('total-limit')
  return Object.freeze({ limits, inputBytes, nodes: Object.freeze(nodes.map(node => Object.freeze({
    ...node,
    parents: Object.freeze(nodes.filter(candidate => prerequisites.get(node.id).has(candidate.id)).map(candidate => candidate.id)),
    copies: 1 + nodes.filter(candidate => prerequisites.get(candidate.id).has(node.id)).length,
  }))) })
}

function unsupported(error) {
  return error?.agentError?.category === 'unsupported' || error?.code === 'UNSUPPORTED_CAPABILITY'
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
    const { node } = records.find(record => record.node.id === nodeId)
    try {
      const decision = authorize({
        phase,
        nodeId,
        ...(sourceId === undefined ? {} : { sourceId }),
        request: node.request,
        ownedFiles: node.ownedFiles,
        signal: controller.signal,
      })
      if (decision === true) return !error
    } catch {
      // Authorization is deny-closed and never exposes decision internals.
    }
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
        dependencies.push(Object.freeze({
          nodeId,
          text: results.get(nodeId),
          status: records.find(record => record.node.id === nodeId).skipped ? 'skipped' : 'completed',
        }))
      }
      if (!permit('start', node.id)) return
      const request = {
        ...node.request,
        task: [
          ...node.request.task,
          ...dependencies.map(dependency => ({
            type: 'text',
            text: `\n\n[upstream ${dependency.nodeId}: ${dependency.status}]\n${dependency.text}`,
          })),
        ],
      }
      if (!validateAgentRequest(request).ok) return stop('input-limit')
      let handle
      try {
        handle = await start({
          nodeId: node.id,
          input: request,
          resume: node.resume,
          dependencies: Object.freeze(dependencies),
          signal: controller.signal,
        })
      } catch (error) {
        if (node.optional && unsupported(error)) {
          record.skipped = true
          results.set(node.id, '')
          return
        }
        return stop('start')
      }
      if (handles.has(handle)) return stop('duplicate-child')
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
    } catch {
      stop('invalid-activation')
    } finally {
      clearTimeout(timer)
    }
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
    return records.map(record => Object.freeze({
      nodeId: record.node.id,
      status: record.skipped ? 'skipped' : 'completed',
      text: results.get(record.node.id),
    }))
  } finally {
    clearTimeout(deadline)
    signal?.removeEventListener('abort', abort)
  }
}

export function createAgentGraphRunner({ continuation, authorize } = {}) {
  if (!continuation || typeof continuation.start !== 'function' || typeof continuation.resume !== 'function' ||
    typeof authorize !== 'function') throw failure('invalid-options')
  return Object.freeze({
    run(spec, signal) {
      return runAgentGraph(spec, {
        signal,
        authorize,
        async start({ input, resume, signal }) {
          const run = resume === null
            ? await continuation.start(input.agentId, input, signal)
            : await continuation.resume(input.agentId, {
              run: resume.run,
              request: input,
              externalSession: resume.externalSession,
              method: resume.method,
            }, signal)
          return {
            childId: run.nativeRunId,
            result: Promise.resolve(run.result).then(result => ({
              stopReason: result.status === 'completed' && result.stopReason === 'completed' &&
                result.cleanup === 'quiescent' ? 'completed' : 'error',
              output: result.output,
            })),
            dispose: () => run.dispose(),
          }
        },
      })
    },
  })
}
