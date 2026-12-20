import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export function createWriter(config) {
  const run = randomUUID()
  const queue = [], traceQueue = [], pending = new Map(), waiters = new Set()
  const traceConfig = config.trace ?? {}
  // The observability queue keeps its original hard-coded capacity; the trace
  // queue has its own contract budget so enabling trace never shrinks it.
  const capacity = 4096
  const traceCapacity = traceConfig.queueSize ?? 2048
  const batchSize = traceConfig.batchSize ?? 64
  const flushIntervalMs = traceConfig.flushIntervalMs ?? 250
  const stats = { dropped:0, invalid:0, unknown:0, duplicate:0, lastWrite:null, error:null, ready:false, started:Date.now(),
    trace:{ dropped:0, invalid:0, coverage:0, duplicate:0, stale:0, lastWrite:null, error:null } }
  let worker, serial = 0, accepted = 0, finished = 0, inFlight = 0, traceInFlight = 0, scheduled = false, traceScheduled = false, closing = false, failed = false, traceTimer = null
  function rpc(type, payload) {
    if (failed) return Promise.reject(new Error('storage-unavailable'))
    if (!worker) {
      worker = new Worker(new URL('./writer-worker.js', import.meta.url), { workerData:{ config,run }, execArgv:[] })
      const current = worker
      const lost = () => {
        if (worker !== current) return
        worker = undefined
        stats.ready = false
        for (const p of pending.values()) p.reject(new Error('worker-stopped'))
        pending.clear()
      }
      worker.on('error', lost)
      worker.on('exit', lost)
      worker.on('message', msg => {
        if (msg.fatal) {
          // Rejected startup: the schema guard refused the database before any
          // write, so the store can never be created. Fail closed — mark the
          // writer dead, drop queued rows, settle every waiter, and terminate
          // the worker so no timer, port or worker survives the denied open.
          failed = true
          if (traceTimer) { clearTimeout(traceTimer); traceTimer = null }
          traceScheduled = false
          stats.ready = false
          stats.error = msg.error ?? 'storage-unavailable'
          stats.dropped += queue.length
          stats.trace.dropped += traceQueue.length
          queue.length = 0
          traceQueue.length = 0
          finished = accepted
          for (const p of pending.values()) p.reject(new Error(msg.error ?? 'storage-unavailable'))
          pending.clear()
          for (const {resolve} of waiters) resolve()
          waiters.clear()
          current.terminate().catch(() => {})
          worker = undefined
          return
        }
        if (msg.maintenance) { stats.error = msg.maintenance; return }
        if (msg.traceMaintenance) { stats.trace.error = msg.traceMaintenance; return }
        if (typeof msg.stale === 'number') { stats.trace.stale = msg.stale }
        const p = pending.get(msg.id)
        if (!p) return
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error))
        else { stats.ready = true; p.resolve(msg.result) }
      })
    }
    return new Promise((resolve,reject) => {
      const id = ++serial
      pending.set(id,{ resolve,reject })
      try { worker.postMessage({ id,type,payload }) }
      catch (error) { pending.delete(id); reject(error) }
    })
  }
  function flush() {
    const until = accepted
    if (finished >= until) return Promise.resolve()
    return new Promise(resolve => waiters.add({ until,resolve }))
  }
  async function drain() {
    scheduled = false
    if (!queue.length || inFlight) return
    const rows = queue.splice(0,128)
    inFlight = rows.length
    try {
      try {
        const result = await rpc('write',rows)
        if (result?.unknown) stats.unknown += result.unknown
        if (result?.duplicate) stats.duplicate += result.duplicate
      }
      catch (error) {
        if (error.message !== 'busy') throw error
        await delay(50)
        await rpc('write',rows)
      }
      stats.lastWrite = Date.now()
      stats.error = null
    } catch (error) {
      stats.dropped += rows.length
      stats.error = error.message
    } finally {
      finished += rows.length
      inFlight = 0
      for (const item of waiters) if (finished >= item.until) { waiters.delete(item); item.resolve() }
      schedule()
    }
  }
  async function drainTrace() {
    traceScheduled = false
    traceTimer = null
    if (!traceQueue.length || traceInFlight) return
    const rows = traceQueue.splice(0,batchSize)
    traceInFlight = rows.length
    try {
      const result = await rpc('write-trace',rows)
      if (result?.inserted) stats.trace.lastWrite = Date.now()
      if (result?.invalid) stats.trace.invalid += result.invalid
      if (result?.coverage) stats.trace.coverage += result.coverage
      if (result?.duplicate) stats.trace.duplicate += result.duplicate
      stats.trace.error = null
    } catch (error) {
      stats.trace.dropped += rows.length
      stats.trace.error = error.message
    } finally {
      finished += rows.length
      traceInFlight = 0
      for (const item of waiters) if (finished >= item.until) { waiters.delete(item); item.resolve() }
      schedule()
    }
  }
  function schedule() {
    if (!scheduled && !inFlight && queue.length) { scheduled = true; setImmediate(drain) }
    if (!traceScheduled && !traceInFlight && traceQueue.length) {
      traceScheduled = true
      traceTimer = setTimeout(drainTrace, flushIntervalMs)
    }
  }
  async function query(options) {
    if (closing || waiters.size + pending.size >= 32) throw Error('busy')
    await flush()
    return rpc('query',options)
  }
  async function close() {
    closing = true
    let timer
    await Promise.race([flush(),new Promise(resolve => { timer = setTimeout(resolve,1500) })])
    clearTimeout(timer)
    if (traceTimer) { clearTimeout(traceTimer); traceTimer = null }
    traceScheduled = false
    stats.dropped += queue.length
    stats.trace.dropped += traceQueue.length
    queue.length = 0
    traceQueue.length = 0
    await worker?.terminate()
    for (const {resolve} of waiters) resolve()
    waiters.clear()
  }
  rpc('open').catch(error => { stats.error = error.message })
  return { stats, query, close,
    status:() => {
      const generatedAt = Date.now()
      const lastTraceWrite = stats.trace.lastWrite
      const staleTrace = lastTraceWrite != null &&
        generatedAt - lastTraceWrite > (traceConfig.staleSpanGraceMs ?? 300000)
      return { ...stats, queued:queue.length+inFlight, traceQueued:traceQueue.length+traceInFlight,
        generatedAt, staleTrace,
        freshness: { generatedAt, lastHistoryWrite: stats.lastWrite, lastTraceWrite } }
    },
    push(row) {
      if (closing || failed || queue.length + inFlight >= capacity) { stats.dropped++; return false }
      accepted++
      queue.push(row)
      schedule()
      return true
    },
    pushTrace(row) {
      if (closing || failed || traceQueue.length + traceInFlight >= traceCapacity) { stats.trace.dropped++; return false }
      accepted++
      traceQueue.push(row)
      schedule()
      return true
    } }
}
