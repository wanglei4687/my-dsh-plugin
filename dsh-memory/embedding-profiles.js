// Built-in local profiles used by maintenance tools for the bundle presets. Keep the explicit YAML presets aligned.
const local = (model, dimensions, options = {}) => Object.freeze({
  provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model, dimensions, inferenceLocality: 'local', ...options,
})
const qwenQuery = 'Instruct: Retrieve relevant project memories and engineering decisions\nQuery: '

export function getEmbeddingLocality(profile = {}) {
  if (profile.provider !== 'ollama') return 'unknown'
  try {
    const url = new URL(profile.baseUrl)
    if (!['http:', 'https:'].includes(url.protocol)) return 'unknown'
    return ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname) ? 'local' : 'remote'
  } catch {
    return 'unknown'
  }
}
export const embeddingProfiles = Object.freeze({
  'qwen3-legacy': local('qwen3-embedding:0.6b', 1024),
  qwen3: local('qwen3-embedding:0.6b', 1024, {queryPrefix:qwenQuery}),
  'qwen3-256': local('qwen3-embedding:0.6b', 1024, {queryPrefix:qwenQuery, outputDimensions:256, normalize:true}),
})
export function getEmbeddingProfile(name) {
  if (!Object.hasOwn(embeddingProfiles, name)) throw Error('Unknown embedding profile: ' + name)
  return embeddingProfiles[name]
}
