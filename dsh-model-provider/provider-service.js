import { createTransport } from './provider-transport.js'

// Provider request/response domain seam — Cordis-free and host-free. It never
// imports or uses the DSH credential Host implementation; credential resolution
// arrives as an injected `deps.resolve`, and the only injected network
// dependency is `deps.transport` (defaulting to the minimal HTTP transport).
// The `ctx` first argument is accepted for call-site compatibility only and is
// never read here.
//
// Every protected operation pins its credential at entry and re-resolves it
// immediately before dispatch and again before disclosing either a success or a
// normalized error, so a mount replacement/removal, credential rotation, or
// revocation mid-operation yields a sanitized refusal instead of a stale
// disclosure. The resolved credential VALUE only ever becomes the
// Authorization header; it never reaches provider mapping, a public return, or
// a diagnostic message.

const storeUnavailable = () => Error('credential store unavailable')
const missing = (provider, refName) =>
  Error(`No ${provider} API key is configured. Set ${refName} in Settings → Credentials or the environment.`)

// Build the request URL for a provider path, folding non-empty query values
// into the search parameters. `url` is always an absolute HTTPS origin plus a
// path fixed by the caller; query values are never a credential.
export function buildTargetUrl(url, query = {}) {
  const target = new URL(url)
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') target.searchParams.set(name, String(value))
  }
  return target
}

function combineSignals(...signals) {
  const present = signals.filter(Boolean)
  if (present.length === 0) return undefined
  if (present.length === 1) return present[0]
  return AbortSignal.any(present)
}

function normalizeResolved(value) {
  if (typeof value === 'string') return { key: value.trim() || undefined, source: undefined }
  if (value !== null && typeof value === 'object') {
    const key = typeof value.key === 'string' ? value.key.trim() : ''
    return { key: key || undefined, source: value.source }
  }
  return { key: undefined, source: undefined }
}

async function callResolver(resolve, refName, expected) {
  try {
    return await resolve(refName, expected)
  } catch (error) {
    // Sanitize every resolver failure: store internals and exception payloads
    // are never disclosed, and a resolver can forge an AbortError name to
    // smuggle a payload. Genuine cancellation is the operation signal, checked
    // by checkLifecycle(), never the resolver's throw.
    throw storeUnavailable()
  }
}

async function resolveEntry(resolve, provider, refName) {
  const entry = normalizeResolved(await callResolver(resolve, refName))
  if (entry.key === undefined) throw missing(provider, refName)
  return entry
}

async function revalidate(resolve, provider, refName, pinned) {
  const entry = normalizeResolved(await callResolver(resolve, refName, pinned.source))
  if (entry.source !== pinned.source) throw Error(`${provider} credential source changed during request.`)
  if (entry.key === undefined) throw Error(`${provider} credential was revoked during request.`)
  if (entry.key !== pinned.key) throw Error(`${provider} credential changed during request.`)
}

// providerGet is the read-only provider operation. It authorizes through the
// injected credential resolver, maps the descriptor into a request, and
// dispatches it through the injected transport. `deps.resolve`, `deps.transport`,
// `deps.signal` and `deps.disposed` let fixtures and non-DSH hosts substitute a
// credential resolver, HTTP transport and lifecycle without a live Host.
export async function providerGet(ctx, exec, descriptor, query = {}, deps = {}) {
  const { provider, credential, url, scope } = descriptor
  const signal = combineSignals(exec?.signal, deps.signal)
  const isDisposed = typeof deps.disposed === 'function' ? deps.disposed : () => deps.disposed === true

  const checkLifecycle = () => {
    if (isDisposed()) throw Error(`${provider} tools are unloaded.`)
    signal?.throwIfAborted()
  }

  checkLifecycle()

  const resolve = deps.resolve
  let pinned = null
  if (credential !== undefined) {
    if (typeof resolve !== 'function') throw Error(`${provider} requires a credential resolver.`)
    pinned = await resolveEntry(resolve, provider, credential)
    // No async policy gap immediately before fetch: re-check lifecycle and
    // re-resolve the pinned credential so a change during the entry lookup is
    // caught before anything is dispatched.
    checkLifecycle()
    await revalidate(resolve, provider, credential, pinned)
    checkLifecycle()
  }

  const headers = { Accept: 'application/json' }
  if (pinned !== null) headers.Authorization = `Bearer ${pinned.key}`

  const target = buildTargetUrl(url, query)
  const transport = deps.transport ?? createTransport()

  let body
  try {
    body = await transport({ url: target, headers, signal, provider, scope, credential })
  } catch (error) {
    // Revalidate before disclosing a normalized error: a late denial or
    // revocation must not leak a request-shaped error.
    checkLifecycle()
    if (pinned !== null) await revalidate(resolve, provider, credential, pinned)
    checkLifecycle()
    if (pinned !== null && provider === 'Kimi Admin' && error?.status === 400 && error?.code === 'data_not_ready') {
      throw Error('Kimi Admin billing data is not ready (400).')
    }
    throw error
  }

  // Revalidate before disclosing a successful result.
  checkLifecycle()
  if (pinned !== null) await revalidate(resolve, provider, credential, pinned)
  checkLifecycle()

  return body
}
