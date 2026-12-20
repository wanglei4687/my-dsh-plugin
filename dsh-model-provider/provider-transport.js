export const REQUEST_TIMEOUT_MS = 30_000

const SAFE_ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/

function httpError(message, { status = undefined, code = null } = {}) {
  const error = new Error(message)
  if (status !== undefined) error.status = status
  error.code = code
  return error
}

// Injected, minimal HTTP transport. `fetchImpl` is the only network dependency,
// so tests and non-DSH hosts substitute it and observe every request. It
// carries the already-authorized headers, enforces a fixed HTTPS GET with
// redirect rejection (`redirect:'error'`, so a bound credential can never be
// forwarded elsewhere) and a timeout, and returns only the parsed body on
// success. Errors name only the provider, the credential reference and the
// scope — never the credential VALUE, a response body, or a private billing
// payload. Provider-specific error mapping is NOT done here: a whitelisted
// machine `code` is attached to non-ok errors so the domain seam can interpret
// provider outcomes (e.g. Kimi `data_not_ready`) without re-reading the body.
export function createTransport({ fetchImpl = globalThis.fetch, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  return async function transport(request) {
    const { url, headers, signal, provider, scope, credential } = request
    signal?.throwIfAborted()
    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
    combined.throwIfAborted()
    let response
    try {
      response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: combined, headers })
    } catch {
      signal?.throwIfAborted()
      throw Error(`${provider} API request ${deadline.aborted ? 'timed out' : 'failed'}.`)
    }
    // Guard the async gap between fetch resolving and status handling: a
    // cancellation or timeout that lands here must not be read as a response.
    combined.throwIfAborted()
    if (!credential && (response.status === 401 || response.status === 403))
      throw httpError(`${provider} public request rejected (HTTP ${response.status}).`, { status: response.status })
    if (response.status === 401) throw httpError(`${provider} API key was rejected (401). Check ${credential}.`, { status: 401 })
    if (response.status === 403) throw httpError(`${provider} access denied (403). Check ${credential}${scope ? ' for ' + scope : ''}.`, { status: 403 })
    if (response.status === 429) throw httpError(`${provider} rate limit reached (429). Retry later.`, { status: 429 })
    if (!response.ok) {
      const code = await readErrorCode(response)
      combined.throwIfAborted()
      throw httpError(`${provider} API error: HTTP ${response.status}.`, { status: response.status, code })
    }
    let body
    try {
      body = await response.json()
    } catch {
      signal?.throwIfAborted()
      if (deadline.aborted) throw Error(`${provider} API request timed out.`)
      throw Error(`${provider} returned invalid JSON.`)
    }
    signal?.throwIfAborted()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw Error(`${provider} returned an invalid response.`)
    }
    return body
  }
}

// Extract only a whitelisted, non-secret machine code from a client-error body
// so the domain layer can map a provider outcome. The body itself is never
// returned or embedded in a message.
async function readErrorCode(response) {
  if (response.status < 400 || response.status >= 500) return null
  const parsed = await response.json().catch(() => null)
  const code = parsed?.error?.code
  return (typeof code === 'string' && SAFE_ERROR_CODE.test(code)) ? code : null
}
