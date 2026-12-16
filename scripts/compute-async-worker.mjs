// Dev-only worker for compute-async-eval. It opens its OWN read-only
// connection to the disposable fixture database; it never touches the main
// store connection, live profiles, credentials or routing.
//
// Snapshot semantics: the worker uses read-only autocommit. Each statement
// starts a fresh read transaction and therefore observes the latest committed
// WAL snapshot, including rows committed by the main store after this worker
// started. There is no long-lived read transaction.
//
// Cancellation semantics: terminating this worker abandons a read-only SQLite
// connection (and any in-progress read transaction). SQLite's rollback journal
// / WAL format makes an abandoned reader safe: readers never write the database
// or WAL, the writer remains intact, and the next reader simply sees the last
// committed snapshot. No WAL write is issued by this worker.
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { load } from '../dsh-memory/node_modules/sqlite-vec/index.mjs'

if (!parentPort) throw new Error('compute-async-worker must run inside a worker_threads Worker')
const { dbPath, sql, args } = workerData ?? {}
if (typeof dbPath !== 'string' || typeof sql !== 'string' || !Array.isArray(args)) {
  throw new Error('compute-async-worker requires workerData { dbPath, sql, args }')
}

// Structured clone delivers Buffer arguments as Uint8Array. node:sqlite binds
// Uint8Array too, but naming it clearly keeps argument parity with the main
// connection. Non-binary arguments (strings, numbers, null) pass through.
const boundArgs = args.map(arg => arg instanceof Uint8Array && !Buffer.isBuffer(arg)
  ? Buffer.from(arg.buffer, arg.byteOffset, arg.byteLength)
  : arg)

let db
try {
  db = new DatabaseSync(dbPath, { readOnly: true, allowExtension: true })
  load(db)
  db.enableLoadExtension(false)
  const statement = db.prepare(sql)
  parentPort.postMessage({ kind: 'ready' })
  parentPort.on('message', message => {
    if (message?.kind !== 'run') return
    const runId = message.runId ?? null
    try {
      // Let the main thread know execution is about to begin so cancellation
      // can target an in-flight query. SQLite's synchronous call then runs on
      // this worker thread only; the main event loop stays free.
      parentPort.postMessage({ kind: 'started', runId })
      const rows = statement.all(...boundArgs)
      parentPort.postMessage({
        kind: 'result',
        runId,
        rows: rows.map(row => ({ id: String(row.id), score: Number(row.score) })),
      })
    } catch (error) {
      parentPort.postMessage({ kind: 'error', runId, name: error?.name ?? 'Error', message: error?.message ?? String(error) })
    }
  })
} catch (error) {
  // Surface open/load failures as a structured fatal message; workerData itself
  // is validated above so this is predominantly sqlite-vec loading or a
  // read-only/WAL access problem.
  parentPort.postMessage({ kind: 'fatal', name: error?.name ?? 'Error', message: error?.message ?? String(error) })
  try { db?.close() } catch { /* best effort */ }
  process.exitCode = 1
}
