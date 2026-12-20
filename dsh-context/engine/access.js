// Plugin-local read-only session access for Context.
//
// These bounded, on-demand operations consume the host access interface built by
// engine/host.js. They are the only path that resolves the native session-query
// service or the owned legacy reader. A present native service never falls back
// to the legacy reader on error, abort or identity mismatch.
//
// Scope authorization stays with the caller: `owned()` already enforces the
// session scope plus a visible surface before this module runs, and the
// reference path enforces the full trusted scope through `recoveryScope`. The
// legacy fallback here authorizes ownership (isOwnSeq) before any event read,
// so an unowned or cancelled sequence is denied without touching the log.
import { readEventExact, readSurfaceRecoverableIds, readTicket, sameTicket } from './catalog.js'
import { recoveryIds } from '../planner.js'

const isCount = value => Number.isSafeInteger(value) && value >= 0

// Recoverable direct-prune IDs: native readSurface when present, the owned
// legacy recoveryIds reader otherwise. The caller has already enforced the
// scope and a visible surface; ownership is re-derived per read inside
// recoveryIds, and cancellation yields an empty set without an event read.
export async function ownedRecoverableIds(access, { signal } = {}) {
  const service = access?.queryService
  if (service && typeof service.readSurface === 'function') {
    const result = await readSurfaceRecoverableIds(access, service, { signal })
    return result.ok ? result.ids : new Set()
  }
  if (signal?.aborted) return new Set()
  try {
    return recoveryIds(access) ?? new Set()
  } catch {
    return new Set()
  }
}

// Authoritative exact event read for authorized references. Native
// session-query readEvent is used when present; otherwise the owned legacy
// eventAt reader is retained as absence-only compatibility. A present native
// reader never falls back on error, abort or identity mismatch.
//
// The legacy reader authorizes scope and ownership before any event read,
// re-checks cancellation and the live session ticket around the read, and
// requires the returned event to carry the requested sequence. `access.eventAt`
// and `access.isOwnSeq` are already bound to the host receiver by
// engine/host.js.
export async function readExactEvent(access, seq, { signal } = {}) {
  if (!isCount(seq)) return { ok: false, reason: 'invalid' }
  const service = access?.queryService
  if (service && typeof service.readEvent === 'function') {
    return readEventExact(access, service, seq, { signal })
  }
  const ticket = readTicket(access, seq, { strict: false })
  if (!ticket || !ticket.own) return { ok: false, reason: 'denied' }
  if (signal?.aborted) return { ok: false, reason: 'cancelled' }
  let event
  try { event = access.eventAt(seq) } catch { event = undefined }
  if (signal?.aborted) return { ok: false, reason: 'cancelled' }
  const after = readTicket(access, seq, { strict: false })
  if (!after || !after.own) return { ok: false, reason: 'denied' }
  if (!sameTicket(ticket, after)) return { ok: false, reason: 'stale' }
  if (!event || typeof event !== 'object') return { ok: false, reason: 'deleted' }
  if (event.seq !== undefined && event.seq !== seq) return { ok: false, reason: 'invalid' }
  return { ok: true, event }
}
