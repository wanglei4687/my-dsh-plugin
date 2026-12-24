// Development-only single-worker async search for Memory evaluation.
//
// The worker owns its own READ-ONLY SQLite connection and runs the exact
// storage-sqlite search factory with a fresh `now` per query. The main thread
// owns writes; shadow callers may compare worker results but never substitute
// them for the synchronous result.
//
// Concurrency is 1 (one reused worker), the waiting queue is bounded, and a
// saturated caller receives a coded rejection so it can fall back to the
// synchronous path. Cancellation and timeouts terminate the worker with a
// bounded wait; the next query lazily starts a fresh worker. dispose() stops
// admission, drains accepted work until its deadline, then terminates.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { EventEmitter } from 'node:events'

export const ASYNC_SEARCH_CODES = Object.freeze({
  SATURATED: 'MEMORY_ASYNC_SATURATED',
  DISPOSED: 'MEMORY_ASYNC_DISPOSED',
  CANCELLED: 'MEMORY_ASYNC_CANCELLED',
  TIMEOUT: 'MEMORY_ASYNC_TIMEOUT',
  WORKER_FATAL: 'MEMORY_ASYNC_WORKER_FATAL',
  QUERY_ERROR: 'MEMORY_ASYNC_QUERY_ERROR',
})

export class AsyncSearchError extends Error {
  constructor(code, message, options = {}) {
    super(message)
    this.name = 'AsyncSearchError'
    this.code = code
    if (options?.cause !== undefined) this.cause = options.cause
  }
}

function boundedWait(promise, timeoutMs) {
  return new Promise(resolve => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ timedOut: true })
    }, Math.max(0, timeoutMs))
    timer.unref?.()
    Promise.resolve(promise).then(
      value => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ timedOut: false, error })
      },
    )
  })
}

// Structured clone turns a Buffer vector into a Uint8Array. Bind it back as a
// Buffer so the worker passes the exact same SQLite blob type as the main
// connection.
function normalizeWorkerOptions(options) {
  if (!options || typeof options !== 'object') return options
  const copy = { ...options }
  if (copy.vector instanceof Uint8Array && !Buffer.isBuffer(copy.vector))
    copy.vector = Buffer.from(copy.vector.buffer, copy.vector.byteOffset, copy.vector.byteLength)
  return copy
}

export class AsyncSearch extends EventEmitter {
  constructor({
    dbPath,
    maxQueue = 4,
    queryTimeoutMs = 30_000,
    terminateTimeoutMs = 2_000,
    disposeDeadlineMs = 5_000,
    workerUrl = new URL(import.meta.url),
    workerName = 'memory-async-search',
  } = {}) {
    super()
    if (typeof dbPath !== 'string' || dbPath.trim() === '')
      throw new TypeError('AsyncSearch requires a database path')
    if (!Number.isInteger(maxQueue) || maxQueue < 0)
      throw new TypeError('AsyncSearch maxQueue must be a non-negative integer')
    if (!Number.isFinite(queryTimeoutMs) || queryTimeoutMs < 0)
      throw new TypeError('AsyncSearch queryTimeoutMs must be a non-negative number')
    if (!Number.isFinite(terminateTimeoutMs) || terminateTimeoutMs < 0)
      throw new TypeError('AsyncSearch terminateTimeoutMs must be a non-negative number')
    if (!Number.isFinite(disposeDeadlineMs) || disposeDeadlineMs < 0)
      throw new TypeError('AsyncSearch disposeDeadlineMs must be a non-negative number')

    this.dbPath = dbPath
    this.maxQueue = maxQueue
    this.queryTimeoutMs = queryTimeoutMs
    this.terminateTimeoutMs = terminateTimeoutMs
    this.disposeDeadlineMs = disposeDeadlineMs
    this.workerUrl = workerUrl
    this.workerName = workerName

    this.worker = null
    this.workerReady = null
    this.workerState = 'none'
    this.generation = 0
    this.active = null
    this.queue = []
    this.nextJobId = 1
    this.recovering = null
    this.idleWaiters = new Set()
    this.disposing = false
    this.disposed = false
    this.disposePromise = null

    this.counters = {
      searches: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      timeouts: 0,
      saturated: 0,
      workerStarts: 0,
      terminateTimeouts: 0,
      maxQueued: 0,
    }
  }

  // Snapshot of counters plus current occupancy for diagnostics/tests.
  get stats() {
    return {
      ...this.counters,
      active: this.active !== null,
      queued: this.queue.length,
      worker: this.workerState,
      disposing: this.disposing,
      disposed: this.disposed,
    }
  }

  search(options, { signal, timeoutMs = this.queryTimeoutMs } = {}) {
    if (this.disposing || this.disposed)
      return Promise.reject(new AsyncSearchError(ASYNC_SEARCH_CODES.DISPOSED, 'memory async search is disposed'))
    if (!options || typeof options !== 'object')
      return Promise.reject(new TypeError('memory async search requires an options object'))
    if (signal?.aborted)
      return Promise.reject(new AsyncSearchError(ASYNC_SEARCH_CODES.CANCELLED, 'memory async search was cancelled'))
    if ((this.active !== null || this.recovering) && this.queue.length >= this.maxQueue) {
      this.counters.saturated++
      return Promise.reject(new AsyncSearchError(ASYNC_SEARCH_CODES.SATURATED, 'memory async search queue is saturated'))
    }
    this.counters.searches++

    return new Promise((resolve, reject) => {
      const job = {
        id: this.nextJobId++,
        options,
        resolve,
        reject,
        signal: signal ?? null,
        timeoutMs,
        timer: null,
        onAbort: null,
        startedAt: null,
        settled: false,
      }
      if (signal) {
        job.onAbort = () => this._cancel(job, 'abort')
        signal.addEventListener('abort', job.onAbort, { once: true })
      }
      if (timeoutMs > 0) {
        job.timer = setTimeout(() => this._cancel(job, 'timeout'), timeoutMs)
        job.timer.unref?.()
      }
      if (this.active !== null || this.recovering) {
        this.queue.push(job)
        if (this.queue.length > this.counters.maxQueued) this.counters.maxQueued = this.queue.length
      } else {
        this.active = job
        this._startJob(job)
      }
    })
  }

  _settle(job, error, rows) {
    if (job.settled) return false
    job.settled = true
    if (job.timer) clearTimeout(job.timer)
    if (job.signal && job.onAbort) {
      try { job.signal.removeEventListener('abort', job.onAbort) } catch { /* best effort */ }
    }
    job.timer = null
    job.onAbort = null
    if (error) job.reject(error)
    else job.resolve(rows)
    return true
  }

  _ensureWorker() {
    if (this.worker) return this.workerReady
    const generation = ++this.generation
    this.counters.workerStarts++
    this.workerState = 'starting'
    let resolveReady, rejectReady
    const ready = new Promise((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    // An early worker failure must not surface as an unhandled rejection when
    // the awaiting job is cancelled or failed through another handler.
    ready.catch(() => {})
    this.workerReady = ready
    this.readyResolve = resolveReady
    this.readyReject = rejectReady
    const worker = new Worker(this.workerUrl, {
      workerData: { role: 'memory-search', dbPath: this.dbPath },
      execArgv: [],
      name: this.workerName,
    })
    this.worker = worker
    this.emit('worker-start', { generation })
    worker.on('message', message => this._onMessage(generation, message))
    worker.on('error', error => this._onWorkerFailure(generation, error))
    worker.on('exit', code => this._onWorkerExit(generation, code))
    return ready
  }

  _startJob(job) {
    job.startedAt = performance.now()
    let ready
    try {
      ready = this._ensureWorker()
    } catch (error) {
      const wrapped = error instanceof AsyncSearchError
        ? error
        : new AsyncSearchError(ASYNC_SEARCH_CODES.WORKER_FATAL, 'memory async search worker failed to start: ' + (error?.message ?? error), { cause: error })
      this.active = null
      this._settle(job, wrapped)
      this.counters.failed++
      this.emit('failed', { id: job.id, code: wrapped.code })
      this._pump()
      return
    }
    ready.then(() => {
      if (job.settled || this.active !== job || !this.worker) return
      try {
        this.worker.postMessage({ kind: 'search', id: job.id, options: job.options })
        this.emit('dispatched', { id: job.id })
      } catch (error) {
        const wrapped = new AsyncSearchError(ASYNC_SEARCH_CODES.WORKER_FATAL, 'memory async search worker failed to accept the query: ' + (error?.message ?? error), { cause: error })
        this.active = null
        this._settle(job, wrapped)
        this.counters.failed++
        this.emit('failed', { id: job.id, code: wrapped.code })
        this._pump()
      }
    }, error => {
      if (job.settled || this.active !== job) return
      const wrapped = error instanceof AsyncSearchError
        ? error
        : new AsyncSearchError(ASYNC_SEARCH_CODES.WORKER_FATAL, 'memory async search worker failed to start: ' + (error?.message ?? error), { cause: error })
      this.active = null
      this._settle(job, wrapped)
      this.counters.failed++
      this.emit('failed', { id: job.id, code: wrapped.code })
      this._pump()
    })
  }

  _onMessage(generation, message) {
    if (generation !== this.generation) return
    if (message?.kind === 'ready') {
      if (this.workerState === 'starting') this.workerState = 'ready'
      const resolveReady = this.readyResolve
      this.readyResolve = null
      this.readyReject = null
      resolveReady?.()
      this.emit('worker-ready', { generation })
      return
    }
    if (message?.kind === 'fatal') {
      this._failWorker(generation, new AsyncSearchError(
        ASYNC_SEARCH_CODES.WORKER_FATAL,
        'memory async search worker failed to open: ' + (message.name ?? 'Error') + ': ' + (message.message ?? ''),
      ))
      return
    }
    const job = this.active
    if (!job || message?.id !== job.id) return
    if (message?.kind === 'started') {
      this.emit('started', { id: job.id })
      return
    }
    if (message?.kind === 'result') {
      this._finishActive(job, null, message.rows)
      return
    }
    if (message?.kind === 'error') {
      this._finishActive(job, new AsyncSearchError(
        ASYNC_SEARCH_CODES.QUERY_ERROR,
        'memory async search query failed: ' + (message.name ?? 'Error') + ': ' + (message.message ?? ''),
      ))
    }
  }

  _finishActive(job, error, rows) {
    if (this.active !== job) return
    this.active = null
    this._settle(job, error, rows)
    const durationMs = job.startedAt == null ? null : performance.now() - job.startedAt
    if (error) {
      this.counters.failed++
      this.emit('failed', { id: job.id, code: error.code, durationMs })
    } else {
      this.counters.completed++
      this.emit('completed', { id: job.id, durationMs })
    }
    this._pump()
  }

  _cancel(job, reason) {
    if (job.settled) return
    const code = reason === 'timeout' ? ASYNC_SEARCH_CODES.TIMEOUT : ASYNC_SEARCH_CODES.CANCELLED
    const message = reason === 'timeout'
      ? `memory async search timed out after ${job.timeoutMs} ms`
      : 'memory async search was cancelled'
    if (this.active === job) {
      this.active = null
      this._settle(job, new AsyncSearchError(code, message))
      this.counters.cancelled++
      if (reason === 'timeout') this.counters.timeouts++
      this.emit('cancelled', { id: job.id, reason })
      // The worker is synchronous inside query execution, so cancellation is
      // only effective by terminating it. Bound the wait and recover lazily.
      const worker = this._detachWorker()
      const recovery = this._retireWorker(worker).finally(() => {
        if (this.recovering === recovery) this.recovering = null
        this._pump()
      })
      this.recovering = recovery
      this._notifyIdleIfIdle()
      return
    }
    const index = this.queue.indexOf(job)
    if (index !== -1) {
      this.queue.splice(index, 1)
      this._settle(job, new AsyncSearchError(code, message))
      this.counters.cancelled++
      if (reason === 'timeout') this.counters.timeouts++
      this.emit('cancelled', { id: job.id, reason })
      this._notifyIdleIfIdle()
    }
  }

  // Detach the current worker and invalidate all messages from its generation.
  _detachWorker() {
    const worker = this.worker
    this.generation++
    this.worker = null
    this.workerState = 'none'
    this.workerReady = null
    const rejectReady = this.readyReject
    this.readyResolve = null
    this.readyReject = null
    rejectReady?.(new AsyncSearchError(ASYNC_SEARCH_CODES.CANCELLED, 'memory async search worker was detached'))
    return worker
  }

  async _retireWorker(worker) {
    if (!worker) return
    const result = await boundedWait(Promise.resolve().then(() => worker.terminate()), this.terminateTimeoutMs)
    if (result.timedOut) {
      this.counters.terminateTimeouts++
      try { worker.unref() } catch { /* already gone */ }
      this.emit('terminate-timeout')
    }
  }

  _failWorker(generation, error) {
    if (generation !== this.generation) return
    const worker = this.worker
    this.generation++
    this.worker = null
    this.workerState = 'none'
    this.workerReady = null
    const rejectReady = this.readyReject
    this.readyResolve = null
    this.readyReject = null
    rejectReady?.(error)
    const active = this.active
    if (active) {
      this.active = null
      this._settle(active, error)
      this.counters.failed++
      this.emit('failed', { id: active.id, code: error.code })
    }
    const queued = this.queue
    this.queue = []
    for (const job of queued) {
      if (this._settle(job, error)) this.counters.failed++
    }
    this._notifyIdleIfIdle()
    // Retire the dead worker without blocking later searches.
    void this._retireWorker(worker)
  }

  _onWorkerFailure(generation, error) {
    if (generation !== this.generation) return
    const wrapped = error instanceof AsyncSearchError
      ? error
      : new AsyncSearchError(ASYNC_SEARCH_CODES.WORKER_FATAL, 'memory async search worker failed: ' + (error?.message ?? error), { cause: error })
    this._failWorker(generation, wrapped)
  }

  _onWorkerExit(generation, code) {
    if (generation !== this.generation) return
    this._failWorker(generation, new AsyncSearchError(
      ASYNC_SEARCH_CODES.WORKER_FATAL,
      'memory async search worker exited during a query (code ' + code + ')',
    ))
  }

  _pump() {
    if (this.recovering) return
    if (this.active !== null) return
    while (this.queue.length) {
      const job = this.queue.shift()
      if (job.settled) continue
      this.active = job
      this._startJob(job)
      return
    }
    this._notifyIdleIfIdle()
  }

  _notifyIdleIfIdle() {
    if (this.active !== null || this.queue.length !== 0) return
    for (const waiter of [...this.idleWaiters]) waiter.done()
    this.idleWaiters.clear()
  }

  _waitIdle(deadline) {
    if (this.active === null && this.queue.length === 0) return Promise.resolve(true)
    const remaining = deadline - Date.now()
    if (remaining <= 0) return Promise.resolve(false)
    return new Promise(resolve => {
      const waiter = {}
      const timer = setTimeout(() => {
        this.idleWaiters.delete(waiter)
        resolve(false)
      }, remaining)
      timer.unref?.()
      waiter.done = () => {
        clearTimeout(timer)
        resolve(true)
      }
      this.idleWaiters.add(waiter)
    })
  }

  async _dispose(deadlineMs) {
    const deadline = Date.now() + Math.max(0, deadlineMs)
    const drained = await this._waitIdle(deadline)
    if (!drained) {
      const active = this.active
      this.active = null
      if (active) {
        this._settle(active, new AsyncSearchError(ASYNC_SEARCH_CODES.DISPOSED, 'memory async search was disposed before the query completed'))
        this.counters.cancelled++
        this.emit('cancelled', { id: active.id, reason: 'dispose' })
      }
      const queued = this.queue
      this.queue = []
      for (const job of queued) {
        if (this._settle(job, new AsyncSearchError(ASYNC_SEARCH_CODES.DISPOSED, 'memory async search was disposed'))) this.counters.cancelled++
      }
    }
    if (this.recovering) await this.recovering
    const worker = this._detachWorker()
    await this._retireWorker(worker)
    // Any worker spawned by a racing pump after detach is retired too.
    if (this.worker) {
      const extra = this._detachWorker()
      await this._retireWorker(extra)
    }
    this.disposed = true
    this.emit('disposed')
  }

  // Stop admission, let accepted jobs finish until the deadline, then reject
  // what remains and terminate the worker with a bounded wait.
  dispose({ deadlineMs = this.disposeDeadlineMs } = {}) {
    if (this.disposePromise) return this.disposePromise
    this.disposing = true
    this.disposePromise = this._dispose(Number.isFinite(deadlineMs) ? deadlineMs : this.disposeDeadlineMs).catch(error => {
      this.disposed = true
      throw error
    })
    return this.disposePromise
  }
}

export function createAsyncSearch(options) {
  return new AsyncSearch(options)
}

// ---- worker entry -------------------------------------------------------

async function runWorker() {
  let db
  try {
    const { dbPath } = workerData ?? {}
    if (typeof dbPath !== 'string' || dbPath === '') throw new TypeError('memory async search worker requires dbPath')
    const [{ DatabaseSync }, vec, { createSearch }] = await Promise.all([
      import('node:sqlite'),
      import('sqlite-vec'),
      import('../storage-sqlite.js'),
    ])
    db = new DatabaseSync(dbPath, { readOnly: true, allowExtension: true })
    vec.load(db)
    db.enableLoadExtension(false)
    const search = createSearch(db)
    parentPort.on('message', message => {
      if (message?.kind === 'search') {
        const id = message.id
        try {
          // Posted before synchronous SQLite execution starts so a canceller can
          // target this in-flight query deterministically.
          parentPort.postMessage({ kind: 'started', id })
          const rows = search(normalizeWorkerOptions(message.options))
          parentPort.postMessage({ kind: 'result', id, rows })
        } catch (error) {
          parentPort.postMessage({
            kind: 'error',
            id,
            name: error?.name ?? 'Error',
            message: error?.message ?? String(error),
          })
        }
      } else if (message?.kind === 'dispose') {
        try { db.close() } catch { /* best effort */ }
        parentPort.close()
      }
    })
    parentPort.postMessage({ kind: 'ready' })
  } catch (error) {
    parentPort.postMessage({
      kind: 'fatal',
      name: error?.name ?? 'Error',
      message: error?.message ?? String(error),
    })
    try { db?.close() } catch { /* best effort */ }
    try { parentPort.close() } catch { /* best effort */ }
  }
}

if (!isMainThread && workerData?.role === 'memory-search') {
  await runWorker()
}
