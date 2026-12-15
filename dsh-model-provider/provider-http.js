import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'

export const requestTimeout = 30_000

export async function providerGet(ctx, exec, { provider, credential, url, scope }, query = {}) {
  exec?.signal?.throwIfAborted()
  const headers = { Accept:'application/json' }
  if (credential !== undefined) {
    const key = await resolveCredentialRef(ctx, credentialRef(credential))
    if (typeof key !== 'string' || !key.trim())
      throw Error(`No ${provider} API key is configured. Set ${credential} in Settings → Credentials or the environment.`)
    headers.Authorization = `Bearer ${key}`
  }

  const target = new URL(url)
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') target.searchParams.set(name, String(value))
  }
  const timeout = AbortSignal.timeout(requestTimeout)
  const signal = exec?.signal ? AbortSignal.any([exec.signal, timeout]) : timeout
  signal.throwIfAborted()
  let response
  try {
    response = await fetch(target, {
      method: 'GET', redirect: 'error', signal, headers,
    })
  } catch {
    exec?.signal?.throwIfAborted()
    throw Error(`${provider} API request ${timeout.aborted ? 'timed out' : 'failed'}.`)
  }
  if (!credential && [401,403].includes(response.status))
    throw Error(`${provider} public request rejected (HTTP ${response.status}).`)
  if (response.status === 401) throw Error(`${provider} API key was rejected (401). Check ${credential}.`)
  if (response.status === 403) throw Error(`${provider} access denied (403). Check ${credential}${scope ? ' for '+scope : ''}.`)
  if (response.status === 429) throw Error(`${provider} rate limit reached (429). Retry later.`)
  if (!response.ok) {
    if (provider === 'Kimi Admin' && response.status === 400) {
      const error = await response.json().catch(()=>null)
      exec?.signal?.throwIfAborted()
      if (error?.error?.code === 'data_not_ready') throw Error('Kimi Admin billing data is not ready (400).')
    }
    throw Error(`${provider} API error: HTTP ${response.status}.`)
  }
  let body
  try { body = await response.json() } catch {
    exec?.signal?.throwIfAborted()
    if (timeout.aborted) throw Error(`${provider} API request timed out.`)
    throw Error(`${provider} returned invalid JSON.`)
  }
  exec?.signal?.throwIfAborted()
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error(`${provider} returned an invalid response.`)
  return body
}
