import { parentPort, workerData } from 'node:worker_threads'
import { openDatabase } from './database.js'

let store, stale
function storageError(error) {
  switch (error.errcode & 255) {
    case 5: case 6: return 'busy'
    case 13: return 'disk-full'
    case 8: return 'read-only'
    default: return 'storage-unavailable'
  }
}
function prune() {
  if (!store) return
  try {
    if (store.prune() === 2048) setImmediate(prune)
  } catch (error) { parentPort.postMessage({ maintenance:storageError(error) }) }
}
const timer = setInterval(prune, 60000)
parentPort.on('message', ({ id, type, payload }) => {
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
  } catch (error) { parentPort.postMessage({ id, error:storageError(error) }) }
})
parentPort.on('close', () => { clearInterval(timer); store?.close(); store = undefined })
