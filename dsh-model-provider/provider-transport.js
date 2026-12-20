export const REQUEST_TIMEOUT_MS = 30_000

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
// payload. The transport attaches only the one recognized machine code for
// Kimi HTTP 400; the domain still owns the user-facing mapping. Other HTTP
// errors normalize immediately without consuming their bodies.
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
      const code = provider === 'Kimi Admin' && response.status === 400
        ? await readKimiErrorCode(response) : null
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

// A syntactically plausible string is still untrusted response body data.
async function readKimiErrorCode(response) {
  const parsed = await response.json().catch(() => null)
  return parsed?.error?.code === 'data_not_ready' ? 'data_not_ready' : null
}
