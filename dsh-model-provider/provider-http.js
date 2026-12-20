// Backward-compatible entry for the provider tools. The host credential seam,
// the injected HTTP transport and the pure request/response mapping now live in
// provider-host.js, provider-transport.js and provider-service.js. This module
// re-exports the two symbols the tool registries import unchanged.
import { providerGet } from './provider-service.js'
import { REQUEST_TIMEOUT_MS } from './provider-transport.js'

export { providerGet }
export const requestTimeout = REQUEST_TIMEOUT_MS
