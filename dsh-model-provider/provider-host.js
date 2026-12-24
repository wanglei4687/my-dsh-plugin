import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'

// DSH host credential adapter. This is the ONLY module that imports the DSH
// credential package; the host-free domain seam (provider-service.js and
// provider-transport.js) receives a resolver as an injected dependency and
// never reads a Host context or that package.
//
// The resolver tags every result with an opaque `source` identity:
//
//   - a composite `mountEpoch:nativeSourceLayer` string while a `credentials`
//     service is mounted. The epoch changes on mount/replacement/removal and the
//     native layer distinguishes env/file/project/user sources within one mount;
//   - the string 'env' while no service is mounted, meaning the value came
//     from the launch environment (genuine absence only, via
//     `resolveCredentialRef`);
//   - `undefined` when a re-validation expected a source that is no longer
//     active. That marker is produced without reading either source, so a
//     former mounted operation can never fall back to the launch environment.
//
// Cordis hands every `ctx.get('credentials')` on a tracked Service a fresh
// traceable proxy, so proxy identity can never attest to a stable mount (and
// comparing proxies reports a false "source changed"). We never compare
// proxies or touch Cordis internals: the epoch advances through the public
// `ctx.inject(['credentials'])` lifecycle — re-run on mount/replacement and
// unloaded on removal — plus a scoped `effect` whose disposer also advances
// it, so the epoch changes on every mount, replacement and removal.

const ENV = 'env'

export function createCredentialResolver(ctx) {
  let epoch = 0

  if (typeof ctx?.inject === 'function') {
    ctx.inject(['credentials'], scope => {
      epoch += 1
      if (typeof scope?.effect === 'function') scope.effect(() => () => { epoch += 1 })
    })
  }

  return async function resolveCredential(refName, expected) {
    const ref = credentialRef(refName)
    const credentials = typeof ctx?.get === 'function' ? ctx.get('credentials') : undefined
    const hasService = credentials !== undefined

    if (expected === undefined) {
      // Entry: pin the source we actually read.
      if (!hasService) return { key: await resolveCredentialRef(ctx, ref), source: ENV }
      const entryEpoch = epoch
      const resolved = await credentials.resolve(ref)
      const layer = typeof resolved?.source === 'string' && resolved.source ? resolved.source : 'unknown'
      return { key: typeof resolved?.value === 'string' ? resolved.value : undefined, source: `${entryEpoch}:${layer}` }
    }

    // Re-validation: the operation must still observe the source it pinned.
    // Enforce it BEFORE any lookup, so a former mounted operation never reads
    // the launch environment after an unmount/denial (even when the
    // environment happens to hold the same value), and a late replacement,
    // rotation or disposal is refused before disclosure.
    if (expected === ENV) {
      if (hasService) return { key: undefined, source: undefined }
      return { key: await resolveCredentialRef(ctx, ref), source: ENV }
    }
    const expectedEpoch = typeof expected === 'string' ? expected.split(':', 1)[0] : null
    if (!hasService || expectedEpoch !== String(epoch)) return { key: undefined, source: undefined }
    const resolved = await credentials.resolve(ref)
    const layer = typeof resolved?.source === 'string' && resolved.source ? resolved.source : 'unknown'
    return { key: typeof resolved?.value === 'string' ? resolved.value : undefined, source: `${epoch}:${layer}` }
  }
}
