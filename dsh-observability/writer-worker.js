import { parentPort, workerData } from 'node:worker_threads'
import { openDatabase } from './database.js'

let store, stale, failed = false
function storageError(error) {
  switch (error.errcode & 255) {
    case 5: case 6: return 'busy'
    case 13: return 'disk-full'
    case 8: return 'read-only'
    default: return 'storage-unavailable'
  }
}
// Only an explicit schema rejection is permanent and unrecoverable: the opener
// refused the database before any write, so this worker can never build a store
// and must fail closed. Every other open error (busy, read-only, disk-full,
// not-a-db) is a storage condition that may clear, so it is reported nonfatally
// and the next message retries the open instead of latching permanently.
function isSchemaRejection(error) {
  return typeof error?.message === 'string' && (
    error.message.startsWith('unsupported observability database') ||
    error.message.startsWith('reserved profile name'))
}
function prune() {
  if (!store) return
  try {
    if (store.prune() === 2048) setImmediate(prune)
  } catch (error) { parentPort.postMessage({ maintenance:storageError(error) }) }
}
const timer = setInterval(prune, 60000)
// A rejected open is permanent: the schema guard refuses the database before any
// write, so this store can never be created. Tear down the prune timer and tell
// the parent to terminate this worker, so a denied startup leaves no active
// worker or timer behind.
function failClosed(id, error) {
  if (failed) return
  failed = true
  clearInterval(timer)
  store?.close()
  store = undefined
  parentPort.postMessage({ id, error:storageError(error), fatal:true })
}
parentPort.on('message', ({ id, type, payload }) => {
  if (failed) { parentPort.postMessage({ id, error:'storage-unavailable' }); return }
  try {
    if (!store) {
      store = openDatabase(workerData.config, workerData.run)
      try {
        stale = store.traceStale(Date.now(), workerData.config.trace?.staleSpanGraceMs ?? 300000)
        parentPort.postMessage({ stale })
      } catch (error) { parentPort.postMessage({ traceMaintenance:storageError(error) }) }
      prune()
    }
    let result
    if (type === 'write') result = store.write(payload)
    if (type === 'write-trace') result = store.writeTrace(payload)
    if (type === 'query') result = store.query(payload)
    parentPort.postMessage({ id, result })
  } catch (error) {
    if (!store && isSchemaRejection(error)) { failClosed(id, error); return }
    parentPort.postMessage({ id, error:storageError(error) })
  }
})
parentPort.on('close', () => { clearInterval(timer); store?.close(); store = undefined })
