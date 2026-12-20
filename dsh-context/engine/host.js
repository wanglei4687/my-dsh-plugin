// Host-specific session access and token measurement for Context.
//
// This module is the sole consumer of the DSH session object's host shape and
// of the injected token meter and session-query service. It binds a session into
// a plugin-local access interface that the read-only domain operations
// (catalog/search/planner) and engine/access.js consume. Nothing here writes,
// enumerates sessions or profiles, or invokes a model; every unavailable read
// fails closed.
//
// Identity, revision, surface and head are live accessors that re-read the
// bound session on every access, so a trusted identity/revision/scope check
// after a native await sees the current host state instead of a snapshot taken
// before the call. Owned-event and message reads are bound to the host session
// receiver here, never exposed as bare method references.
import { sessionScope } from './catalog.js'

const isCount = value => Number.isSafeInteger(value) && value >= 0

function live(getter) {
  return {
    get() {
      try { return getter() } catch { return undefined }
    },
    enumerable: true,
  }
}

export function createHostAccess(session, { tokenMeter, sessionQuery } = {}) {
  const access = {
    // Trusted identity / revision / scope (recomputed live, consumed by
    // sessionScope and the async-gate revalidation in index.js).
    scope() {
      try { return sessionScope(access) } catch { return null }
    },
    // Owned events and message derivation.
    isOwnSeq(seq) {
      try { return session?.isOwnSeq?.(seq) === true } catch { return false }
    },
    eventAt(seq) {
      try { return session?.eventAt?.(seq) } catch { return undefined }
    },
    deriveEventMessage(event) {
      try { return session?.deriveEventMessage?.(event) } catch { return undefined }
    },
    // Freshness / route identity.
    requestHeader() {
      try { return session?.requestHeader?.() } catch { return undefined }
    },
    // Token measurement. The host meter reads the raw session; a throw resolves
    // to undefined so the caller keeps its existing fail-open/fail-closed path.
    measure() {
      try { return tokenMeter?.measure?.(session) } catch { return undefined }
    },
    estimateMessage(message) {
      try { return tokenMeter?.estimateMessage?.(message) } catch { return undefined }
    },
  }
  Object.defineProperties(access, {
    id: live(() => session?.id),
    header: live(() => session?.header),
    revision: live(() => session?.header?.version),
    inheritedEventCount: live(() => {
      const value = session?.inheritedEventCount
      return isCount(value) ? value : undefined
    }),
    profileId: live(() => session?.profileId),
    profile: live(() => session?.profile),
    surface: live(() => session?.surface),
    seq: live(() => session?.seq),
    queryService: live(() => {
      const service = sessionQuery
      return service && (typeof service.readEvent === 'function' ||
        typeof service.readSurface === 'function') ? service : undefined
    }),
  })
  return access
}
