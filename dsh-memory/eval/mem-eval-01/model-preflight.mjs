// MEM-EVAL-01 read-only local model identity/digest preflight.
//
// This helper never requests a pull, never contacts a remote provider and only
// reads the loopback Ollama /api/tags inventory through the existing backend
// helper. It does not run inference or modify a profile or database.
import { pathToFileURL } from 'node:url'
import { fetchOllamaDigest, OLLAMA_TAGS_URL } from '../query-instruction-backend.mjs'

export const MEM_EVAL_01_MODEL = 'qwen3-embedding:0.6b'
export const MEM_EVAL_01_MODEL_DIGEST = 'ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d'
export const MEM_EVAL_01_MODEL_ENDPOINT = 'http://127.0.0.1:11434'

export async function checkInstalledEmbeddingModel({
  fetchImpl = globalThis.fetch,
  model = MEM_EVAL_01_MODEL,
  expectedDigest = MEM_EVAL_01_MODEL_DIGEST,
} = {}) {
  const base = {
    provider: 'ollama',
    endpoint: MEM_EVAL_01_MODEL_ENDPOINT,
    inventoryUrl: OLLAMA_TAGS_URL,
    model,
    expectedDigest,
    pulled: false,
    remoteFallback: false,
  }
  try {
    const digest = await fetchOllamaDigest(fetchImpl, model)
    if (digest !== expectedDigest) {
      return { ...base, status: 'digest-mismatch', digest, reason: `installed digest ${digest} differs from the expected digest` }
    }
    return { ...base, status: 'verified', digest }
  } catch (error) {
    return { ...base, status: 'unavailable', reason: error?.message ?? String(error) }
  }
}

export async function main() {
  const result = await checkInstalledEmbeddingModel()
  console.log(JSON.stringify(result, null, 2))
  // PENDING is a non-error outcome for this evaluation harness: the real
  // quality acceptance remains pending rather than being replaced by fixtures.
  return result
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
