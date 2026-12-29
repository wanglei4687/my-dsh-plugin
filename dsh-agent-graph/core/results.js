export const RESULT_CONTENT_LIMIT = 1_000_000

function serializedSize(value) {
  try {
    const serialized = JSON.stringify(value)
    return serialized === undefined ? null : Buffer.byteLength(serialized, 'utf8')
  } catch {
    return null
  }
}

export function utf8Prefix(value, limit) {
  let bytes = 0
  let end = 0
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8')
    if (bytes + size > limit) break
    bytes += size
    end += character.length
  }
  return { text: value.slice(0, end), bytes, truncated: end < value.length }
}

function validReference(block) {
  if (!block || !['file', 'artifact'].includes(block.type)) return false
  const reference = block.reference ?? block.ref ?? block.uri ?? block.artifactId ?? block.path
  return typeof reference === 'string' && reference.trim().length > 0 && reference.isWellFormed()
}

function structuredBlock(block) {
  if (!block || !['json', 'data', 'structured'].includes(block.type)) return { present: false, valid: false }
  const key = ['data', 'json', 'structured', 'value'].find(key => Object.hasOwn(block, key))
  return { present: true, valid: key !== undefined && serializedSize(block[key]) !== null }
}

export function classifyResultContent(result, { allowEmpty = false } = {}) {
  if (!result || typeof result !== 'object') {
    return { classification: 'missing-output', available: false, meaningful: false, contentKinds: [] }
  }
  if (result.status === 'UNKNOWN' || result.outcome === 'UNKNOWN') {
    return { classification: 'unknown-outcome', available: false, meaningful: false, contentKinds: [] }
  }
  if (result.status === 'FAILED' || result.outcome === 'FAILED') {
    return { classification: 'failed-output', available: false, meaningful: false, contentKinds: [] }
  }
  const blocks = Array.isArray(result.blocks) ? result.blocks : []
  const textBlocks = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
  const availableText = typeof result.text === 'string' && result.text.trim().length > 0 ||
    textBlocks.some(block => block.text.trim().length > 0)
  const whitespaceOnly = !availableText && (typeof result.text === 'string' && result.text.length > 0 ||
    textBlocks.some(block => block.text.length > 0))
  const validStructured = result.structured !== null && result.structured !== undefined && serializedSize(result.structured) !== null ||
    blocks.some(block => structuredBlock(block).valid)
  const validFiles = blocks.some(block => block?.type === 'file' && validReference(block))
  const validArtifacts = typeof result.resultRef === 'string' && result.resultRef.trim().length > 0 || blocks.some(block => block?.type === 'artifact' && validReference(block))
  const contentKinds = [
    ...(availableText ? ['available-text'] : []),
    ...(validStructured ? ['valid-structured-output'] : []),
    ...(validFiles ? ['valid-file-references'] : []),
    ...(validArtifacts ? ['valid-artifact-references'] : []),
  ]
  const meaningful = contentKinds.length > 0
  let classification
  if (result.truncated === true) classification = 'truncated-output'
  else if (result.partial === true) classification = 'partial-output'
  else if (contentKinds.length > 1) classification = 'mixed-output'
  else if (meaningful) classification = contentKinds[0]
  else if (whitespaceOnly) classification = 'whitespace-only-text'
  else if (result.availability === 'unavailable') classification = 'unavailable-output'
  else if (result.availability === 'empty' || typeof result.text === 'string' || textBlocks.length > 0) classification = 'explicitly-empty-output'
  else classification = 'missing-output'
  const emptyAccepted = allowEmpty === true && ['explicitly-empty-output', 'whitespace-only-text'].includes(classification)
  return {
    classification,
    available: meaningful || emptyAccepted,
    meaningful: meaningful || emptyAccepted,
    contentKinds,
    originalContentSize: Number.isSafeInteger(result.contentSize) ? result.contentSize : null,
    truncated: result.truncated === true,
    partial: result.partial === true,
  }
}

export function canonicalResultValue(result, options = {}) {
  const classification = classifyResultContent(result, options)
  if (!classification.meaningful) return null
  if (result.structured !== null && result.structured !== undefined) return result.structured
  if (typeof result.resultRef === 'string' && result.resultRef.trim() && !result.text && !Array.isArray(result.blocks)) return { artifactId: result.resultRef }
  if (typeof result.text === 'string' && (result.text.trim() || classification.available)) return result.text
  const blocks = (Array.isArray(result.blocks) ? result.blocks : []).filter(block => {
    if (block?.type === 'text') return typeof block.text === 'string' && (block.text.trim().length > 0 || options.allowEmpty === true)
    if (['file', 'artifact'].includes(block?.type)) return validReference(block)
    return structuredBlock(block).valid
  })
  if (blocks.length) return blocks
  if (typeof result.resultRef === 'string' && result.resultRef.trim()) return { artifactId: result.resultRef }
  return null
}

export function boundResultContent(result, { limit = RESULT_CONTENT_LIMIT } = {}) {
  if (!result || typeof result !== 'object') return result
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_CONTENT_LIMIT) throw new TypeError('invalid result content limit')
  const originalContentSize = Number.isSafeInteger(result.contentSize) && result.contentSize >= 0 ? result.contentSize : null
  const omitted = Array.isArray(result.omittedContent) ? [...result.omittedContent] : []
  let truncated = result.truncated === true
  let remaining = limit
  let text = typeof result.text === 'string' ? result.text : null
  if (text !== null) {
    const prefix = utf8Prefix(text, remaining)
    remaining -= prefix.bytes
    if (prefix.truncated) {
      omitted.push({ representation: 'text', originalSize: Buffer.byteLength(text, 'utf8'), retainedSize: prefix.bytes, recoveryAvailable: false })
      truncated = true
    }
    text = prefix.text
  }
  let structured = result.structured
  if (structured !== null && structured !== undefined) {
    const size = serializedSize(structured)
    if (size === null || size > remaining) {
      omitted.push({ representation: 'structured', originalSize: size, retainedSize: 0, recoveryAvailable: false })
      structured = null
      truncated = true
    } else {
      remaining -= size
    }
  }
  let blocks = []
  if (Array.isArray(result.blocks)) {
    for (const block of result.blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const prefix = utf8Prefix(block.text, remaining)
        if (prefix.truncated) {
          omitted.push({ representation: 'blocks.text', originalSize: Buffer.byteLength(block.text, 'utf8'), retainedSize: prefix.bytes, recoveryAvailable: false })
          truncated = true
        }
        if (prefix.text.length > 0 || block.text.length === 0) blocks.push({ ...block, text: prefix.text })
        remaining -= prefix.bytes
        continue
      }
      const size = serializedSize(block)
      if (size !== null && size <= remaining) {
        blocks.push(block)
        remaining -= size
      } else {
        omitted.push({ representation: `blocks.${block?.type ?? 'unknown'}`, originalSize: size, retainedSize: 0, recoveryAvailable: false })
        truncated = true
      }
    }
  }
  const measure = () => (text === null ? 0 : Buffer.byteLength(text, 'utf8')) +
    (structured === null || structured === undefined ? 0 : serializedSize(structured) ?? 0) +
    (Array.isArray(blocks) ? serializedSize(blocks) ?? 0 : 0)
  let persistedContentSize = measure()
  while (persistedContentSize > limit && blocks.length) {
    const removed = blocks.pop()
    omitted.push({ representation: `blocks.${removed?.type ?? 'unknown'}`, originalSize: serializedSize(removed), retainedSize: 0, recoveryAvailable: false })
    truncated = true
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit && structured !== null && structured !== undefined) {
    omitted.push({ representation: 'structured', originalSize: serializedSize(structured), retainedSize: 0, recoveryAvailable: false })
    structured = null
    truncated = true
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit && text !== null) {
    const currentSize = Buffer.byteLength(text, 'utf8')
    const prefix = utf8Prefix(text, Math.max(0, currentSize - (persistedContentSize - limit)))
    omitted.push({ representation: 'text', originalSize: currentSize, retainedSize: prefix.bytes, recoveryAvailable: false })
    text = prefix.text
    truncated = true
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit && Array.isArray(blocks)) {
    blocks = null
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit) {
    text = null
    structured = null
    blocks = null
    persistedContentSize = 0
    truncated = true
  }
  return {
    ...result,
    text,
    structured: structured ?? null,
    blocks: Array.isArray(result.blocks) ? blocks : result.blocks ?? null,
    contentSize: originalContentSize ?? persistedContentSize,
    persistedContentSize,
    truncated,
    ...(omitted.length ? { omittedContent: omitted } : {}),
  }
}
