import z from '@deepseek-ai/schemastery'
import { registerResourceTools } from './tools.js'
import { registerDirectTools } from './direct-tools.js'
import { createCredentialResolver } from './provider-host.js'
import { createCapabilitiesService, normalizeCapabilityConfig } from './capabilities.js'

export const name = 'model-provider'
export const inject = []
export const Config = z.object({
  tools: z.boolean().default(true),
  modelsCap: z.number().step(1).min(1).max(500).default(100),
  deepseek: z.boolean().default(true),
  kimiAdmin: z.boolean().default(true),
})

export function apply(ctx, rawConfig) {
  const input = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
  const capabilities = createCapabilitiesService({
    getConfig: () => normalizeCapabilityConfig(
      rawConfig && typeof rawConfig === 'object' ? rawConfig : {},
    ),
    isCredentialStoreMounted: () => {
      if (typeof ctx.get !== 'function') return false
      try { return ctx.get('credentials') !== undefined } catch { return false }
    },
  })
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('modelProviderCapabilities', capabilities), 'model-provider: capabilities')
  }
  if (input.tools === false) return
  const modelsCap = Number.isInteger(input.modelsCap) && input.modelsCap >= 1 && input.modelsCap <= 500
    ? input.modelsCap : 100
  const config = { modelsCap, deepseek:input.deepseek !== false, kimiAdmin:input.kimiAdmin !== false }
  ctx.inject(['tools'], scope => {
    const controller = new AbortController()
    const state = { disposed: false }
    const deps = {
      resolve: createCredentialResolver(scope),
      signal: controller.signal,
      disposed: () => state.disposed,
    }
    registerResourceTools(scope,config,deps)
    registerDirectTools(scope,config,deps)
    // Reverse-order scope teardown aborts old closures before unregistering tools.
    scope.effect(() => () => {
      state.disposed = true
      controller.abort()
    }, 'model-provider: shared request lifecycle')
  })
}
