// Memory search service — plugin-local, Cordis-free, host-free.
//
// This is the PORT-02 boundary between the Host Adapter (dsh-memory/index.js)
// and storage/retrieval/ranking (storage-sqlite.js):
//
//   Host Adapter → trusted project scope → Memory Search Service → retrieval and ranking
//
// The service has ZERO imports. Storage, indexing, retrieval, embedding
// identity, ranking (RRF 1/(61+i), strict best-vector 0.03) and thresholds stay
// in storage-sqlite.js; the service only authorizes the trusted scope, invokes
// an injected `retriever`, and re-validates authorization after retrieval and
// BEFORE disclosure. It is independent of any Compute Engine, Cordis object,
// host SDK, network, filesystem or provider call.

// ---- pure value predicates -------------------------------------------------
//
// Conform to the platform-contracts/src/scope.mjs data model and decision
// precedence WITHOUT importing it at runtime: a plugin-local pure predicate.
// Every input and output is JSON-like plain data; security failures return a
// decision object and never throw on contract-shaped inputs.

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

function isRevision(value) {
  return isNonEmptyString(value) || (typeof value === 'number' && Number.isFinite(value))
}

function isOperation(value) {
  return value != null && typeof value === 'object' &&
    isNonEmptyString(value.name) &&
    typeof value.sessionRequired === 'boolean'
}

function isPlatform(value) {
  return value != null && typeof value === 'object' &&
    isNonEmptyString(value.name) &&
    isNonEmptyString(value.instanceId) &&
    isRevision(value.generation)
}

function isPrincipal(value) {
  return value != null && typeof value === 'object' &&
    isNonEmptyString(value.issuer) &&
    isNonEmptyString(value.subjectId) &&
    isNonEmptyString(value.profileId)
}

function isProject(value) {
  return value != null && typeof value === 'object' &&
    isNonEmptyString(value.originInstanceId) &&
    isNonEmptyString(value.key)
}

function isWorkspace(value) {
  return value != null && typeof value === 'object' && isNonEmptyString(value.id)
}

function isSession(value) {
  return value != null && typeof value === 'object' &&
    isNonEmptyString(value.id) && isRevision(value.revision)
}

function isAuthorization(value) {
  return value != null && typeof value === 'object' && isNonEmptyString(value.bindingId)
}

// ---- identity comparison ---------------------------------------------------

function sameOperationName(left, right) {
  return left != null && right != null && left.name === right.name
}

function sameOperation(left, right) {
  return left != null && right != null &&
    left.name === right.name && left.sessionRequired === right.sessionRequired
}

function samePlatform(left, right) {
  return left != null && right != null &&
    left.name === right.name && left.instanceId === right.instanceId &&
    left.generation === right.generation
}

function samePrincipal(left, right) {
  return left != null && right != null &&
    left.issuer === right.issuer && left.subjectId === right.subjectId &&
    left.profileId === right.profileId
}

function sameProject(left, right) {
  return left != null && right != null &&
    left.originInstanceId === right.originInstanceId && left.key === right.key
}

function sameSession(left, right) {
  if (left == null || right == null) return left === right
  return left.id === right.id && left.revision === right.revision
}

// ---- ticket ----------------------------------------------------------------

// A scope ticket carries only trusted identity and revision fields. It never
// contains a normalized path, credential, hit, cursor or caller input.
function buildTicket(operation, binding, authorization) {
  const sessionRequired = operation.sessionRequired === true
  return {
    operation: { name: operation.name, sessionRequired },
    platform: {
      name: binding.platform.name,
      instanceId: binding.platform.instanceId,
      generation: binding.platform.generation,
    },
    principal: {
      issuer: binding.principal.issuer,
      subjectId: binding.principal.subjectId,
      profileId: binding.principal.profileId,
    },
    project: {
      originInstanceId: binding.project.originInstanceId,
      key: binding.project.key,
    },
    workspaceId: binding.workspace.id,
    session: sessionRequired
      ? { id: binding.session.id, revision: binding.session.revision }
      : null,
    bindingId: binding.bindingId,
    bindingRevision: binding.revision,
    authorizationRevision: authorization.revision,
  }
}

function reject(reason, detail) {
  return { ok: false, reason, detail }
}

// ---- authorizeScope --------------------------------------------------------
//
// phase is 'begin' | 'disclose'. 'begin' mints a ticket only from the current
// trusted binding. 'disclose' revalidates the original internal ticket against
// freshly re-read snapshots and never reuses a stale ticket; a retry requires a
// new 'begin'.
//
// Decision precedence (deterministic): matching denial first (denial wins even
// alongside support or cancellation), then cancelled/disposed, missing
// identity, stale identity/session/authorization, unsupported/unknown
// capability, missing authorization, then allow.
export function authorizeScope({
  phase, operation, binding, hostCapability, authorization, lifecycle, ticket = null,
} = {}) {
  if (phase !== 'begin' && phase !== 'disclose') return reject('missing', 'phase')
  if (!isOperation(operation)) return reject('missing', 'operation')

  const lc = lifecycle == null ? {} : lifecycle

  // 1. Matching denial wins.
  if (binding != null && isAuthorization(authorization) &&
      authorization.bindingId === binding.bindingId &&
      sameOperationName(authorization.operation, operation) &&
      authorization.decision === 'deny') {
    return reject('denied', 'authorization')
  }

  // 2. Terminal lifecycle.
  if (lc.cancelled === true) return reject('cancelled', 'lifecycle')
  if (lc.disposed === true) return reject('disposed', 'lifecycle')

  // 3. Missing identity.
  if (binding == null) return reject('missing', 'binding')
  if (!isPlatform(binding.platform)) return reject('missing', 'platform')
  if (!isPrincipal(binding.principal)) return reject('missing', 'principal')
  if (!isProject(binding.project)) return reject('missing', 'project')
  if (!isWorkspace(binding.workspace)) return reject('missing', 'workspace')
  if (!isNonEmptyString(binding.bindingId)) return reject('missing', 'bindingId')
  if (!isRevision(binding.revision)) return reject('missing', 'bindingRevision')
  if (operation.sessionRequired === true && !isSession(binding.session)) {
    return reject('missing', 'session')
  }

  // 4. Stale — disclose revalidation and foreign authorization.
  if (phase === 'disclose') {
    if (ticket == null) return reject('stale', 'ticket')
    if (!sameOperation(ticket.operation, operation)) return reject('stale', 'operation')
    if (!samePlatform(ticket.platform, binding.platform)) return reject('stale', 'platform')
    if (!samePrincipal(ticket.principal, binding.principal)) return reject('stale', 'principal')
    if (!sameProject(ticket.project, binding.project)) return reject('stale', 'project')
    if (ticket.workspaceId !== binding.workspace.id) return reject('stale', 'workspace')
    if (operation.sessionRequired === true && !sameSession(ticket.session, binding.session)) {
      return reject('stale', 'session')
    }
    if (ticket.bindingId !== binding.bindingId) return reject('stale', 'bindingId')
    if (ticket.bindingRevision !== binding.revision) return reject('stale', 'bindingRevision')
    if (authorization == null) return reject('stale', 'authorization')
    if (authorization.bindingId !== binding.bindingId) return reject('stale', 'authorization')
    if (!sameOperationName(authorization.operation, operation)) return reject('stale', 'authorization')
    if (authorization.revision !== ticket.authorizationRevision) {
      return reject('stale', 'authorizationRevision')
    }
  } else if (authorization != null && authorization.bindingId !== binding.bindingId) {
    return reject('stale', 'authorization')
  }

  // 5. Capability — a separate adapter fact; it gates but never authorizes.
  if (hostCapability == null) return reject('unknown', 'hostCapability')
  if (hostCapability.platformInstanceId !== binding.platform.instanceId) {
    return reject('unknown', 'hostCapability')
  }
  if (!sameOperationName(hostCapability.operation, operation)) {
    return reject('unknown', 'hostCapability')
  }
  if (hostCapability.status === 'unsupported') return reject('unsupported', 'hostCapability')
  if (hostCapability.status === 'unknown') return reject('unknown', 'hostCapability')
  if (hostCapability.status !== 'supported') return reject('unknown', 'hostCapability')

  // 6. Authorization decision.
  if (authorization == null) return reject('missing', 'authorization')
  if (authorization.bindingId !== binding.bindingId) return reject('missing', 'authorization')
  if (!sameOperationName(authorization.operation, operation)) return reject('missing', 'authorization')
  if (authorization.decision === 'missing') return reject('missing', 'authorization')
  if (authorization.decision === 'stale') return reject('stale', 'authorization')
  if (authorization.decision === 'deny') return reject('denied', 'authorization')
  if (authorization.decision !== 'allow') return reject('missing', 'authorization')
  if (!isRevision(authorization.revision)) return reject('stale', 'authorizationRevision')

  // 7. Allow.
  return { ok: true, ticket: buildTicket(operation, binding, authorization) }
}

// ---- outcome mapping -------------------------------------------------------

// The service distinguishes an empty success from unavailable/cancelled/stale/
// denied. `reason` is the authorizeScope failure code; `detail` names only the
// failed field, never its content or a path.
export const SEARCH_OUTCOMES = Object.freeze(['ok', 'empty', 'unavailable', 'cancelled', 'stale', 'denied'])

function outcomeFor(reason) {
  switch (reason) {
    case 'denied': return 'denied'
    case 'cancelled':
    case 'disposed': return 'cancelled'
    case 'stale': return 'stale'
    case 'missing':
    case 'unsupported':
    case 'unknown': return 'unavailable'
    default: return 'unavailable'
  }
}

// ---- service factory -------------------------------------------------------

// `retriever` is an injected retrieval function `(query) => rows | Promise<rows>`
// returning the store-ranked rows for a bounded query. The service never ranks,
// filters, embeds, hashes or persists; it authorizes, retrieves, re-authorizes
// and discloses. `trustedScope` must carry the CURRENT trusted binding plus a
// `refresh()` that re-reads fresh snapshots (binding/hostCapability/
// authorization/lifecycle) so a late revocation or identity change yields zero
// hits before any disclosure.
export function createSearchService({ retriever, principal, originInstanceId }) {
  if (!isPrincipal(principal) || !isNonEmptyString(originInstanceId)) throw new Error('Missing Memory store identity')
  const owner = { ...principal }
  if (typeof retriever !== 'function') throw new Error('memory search service requires a retriever function')
  return {
    async recall(trustedScope, query) {
      const operation = trustedScope?.operation
      const begin = authorizeScope({
        phase: 'begin',
        operation,
        binding: trustedScope?.binding,
        hostCapability: trustedScope?.hostCapability,
        authorization: trustedScope?.authorization,
        lifecycle: trustedScope?.lifecycle,
      })
      if (!begin.ok) {
        return { outcome: outcomeFor(begin.reason), hits: [], reason: begin.reason, detail: begin.detail, scope: null, projectKey: null }
      }
      const { ticket } = begin
      if (operation.name !== 'memory.search' || !samePrincipal(ticket.principal, owner) ||
          ticket.project.originInstanceId !== originInstanceId) {
        return { outcome: 'denied', hits: [], reason: 'denied', detail: 'store' }
      }
      if (typeof trustedScope.refresh !== 'function') {
        return { outcome: 'unavailable', hits: [], reason: 'missing', detail: 'refresh' }
      }
      const limit = query?.limit === undefined ? 5 : query.limit
      if (!Number.isInteger(limit) || limit < 1 || limit > 20 ||
          typeof query?.query !== 'string' || !query.query.trim() || [...query.query].length > 512) {
        throw new Error('Invalid Memory search query or limit')
      }
      const { mode, minScore, strictHybrid, vector, archived, asOf, kind, entity } = query
      let hits
      try {
        hits = await retriever({
          query: query.query, scope: 'project', key: ticket.project.key, limit,
          mode, minScore, strictHybrid, vector, archived, asOf, kind, entity,
        })
      } catch {
        // Storage errors can contain private data. Recheck authorization
        // before reporting even a sanitized failure.
        hits = null
      }
      let fresh
      try {
        fresh = await trustedScope.refresh()
      } catch {
        return { outcome: 'unavailable', hits: [], reason: 'refresh', detail: null }
      }
      const disclose = authorizeScope({
        phase: 'disclose',
        operation,
        binding: fresh?.binding,
        hostCapability: fresh?.hostCapability,
        authorization: fresh?.authorization,
        lifecycle: fresh?.lifecycle,
        ticket: begin.ticket,
      })
      if (!disclose.ok) {
        return { outcome: outcomeFor(disclose.reason), hits: [], reason: disclose.reason, detail: disclose.detail, scope: null, projectKey: null }
      }
      if (!Array.isArray(hits)) {
        return { outcome: 'unavailable', hits: [], reason: 'retrieval', detail: null }
      }
      if (hits.some(row => row?.scope !== 'project')) {
        return { outcome: 'denied', hits: [], reason: 'denied', detail: 'scope' }
      }
      return {
        outcome: hits.length ? 'ok' : 'empty',
        hits: hits.length > limit ? hits.slice(0, limit) : hits,
        reason: null,
        detail: null,
        scope: 'project',
        projectKey: ticket.project.key,
      }
    },
  }
}
