import { Worker } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

export function createWriter(config) {
  const run = randomUUID(), queue = [], pending = new Map(), waiters = new Set()
  const stats = { dropped:0, invalid:0, unknown:0, duplicate:0, lastWrite:null, error:null, ready:false, started:Date.now() }
  let worker, serial = 0, accepted = 0, finished = 0, inFlight = 0, scheduled = false, closing = false
  function rpc(type, payload) {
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
        if (msg.maintenance) { stats.error = msg.maintenance; return }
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
  function schedule() {
    if (!scheduled && !inFlight && queue.length) { scheduled = true; setImmediate(drain) }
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
    stats.dropped += queue.length
    queue.length = 0
    await worker?.terminate()
    for (const {resolve} of waiters) resolve()
    waiters.clear()
  }
  rpc('open').catch(error => { stats.error = error.message })
  return { stats, query, close, status:() => ({ ...stats, queued:queue.length+inFlight }),
    push(row) {
      if (closing || queue.length + inFlight >= 4096) { stats.dropped++; return }
      accepted++
      queue.push(row)
      schedule()
    } }
}
