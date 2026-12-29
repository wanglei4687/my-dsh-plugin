import { isDeepStrictEqual } from 'node:util'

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

function validStructured(value) {
  if (value === null || value === undefined || typeof value === 'number' && !Number.isFinite(value)) return false
  if (typeof value === 'string' && (!value.isWellFormed() || !value.trim())) return false
  return serializedSize(value) !== null
}

function structuredBlock(block) {
  if (!block || !['json', 'data', 'structured'].includes(block.type)) return { present: false, valid: false, empty: false }
  const key = ['data', 'json', 'structured', 'value'].find(key => Object.hasOwn(block, key))
  const value = key === undefined ? undefined : block[key]
  return {
    present: true,
    valid: key !== undefined && validStructured(value),
    empty: typeof value === 'string' && value.isWellFormed() && !value.trim(),
  }
}

function sizeField(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

function resultPolicy(result, classification, contentKinds, {
  allowEmpty = false, empty = false, omitted = false,
} = {}) {
  const emptyAccepted = allowEmpty === true && empty && !omitted
  const meaningful = contentKinds.length > 0 || emptyAccepted
  const availability = meaningful ? 'available' :
    classification === 'missing-output' ? 'missing' :
      classification === 'omitted-output' ? 'omitted' :
        empty ? 'empty' : 'unavailable'
  const resultRef = typeof result?.resultRef === 'string' && result.resultRef.trim() && result.resultRef.isWellFormed()
  return {
    classification,
    available: meaningful,
    meaningful,
    availability,
    contentKinds,
    originalContentSize: sizeField(result?.contentSize),
    persistedContentSize: sizeField(result?.persistedContentSize),
    truncated: result?.truncated === true,
    partial: result?.partial === true,
    omitted,
    recoveryAvailable: Boolean(resultRef || result?.recovery?.available === true),
  }
}

export function classifyResultContent(result, { allowEmpty = false } = {}) {
  if (!result || typeof result !== 'object') return resultPolicy(result, 'missing-output', [])
  if (result.status === 'UNKNOWN' || result.outcome === 'UNKNOWN') {
    return resultPolicy(result, 'unknown-outcome', [])
  }
  if (result.status === 'FAILED' || result.outcome === 'FAILED') {
    return resultPolicy(result, 'failed-output', [])
  }
  if (result.availability === 'unavailable') return resultPolicy(result, 'unavailable-output', [])
  if (result.availability === 'missing') return resultPolicy(result, 'missing-output', [])

  const omitted = result.resultOmitted === true || result.availability === 'omitted'
  const blocks = Array.isArray(result.blocks) ? result.blocks : []
  const textBlocks = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string' && block.text.isWellFormed())
  const nonEmptyText = value => typeof value === 'string' && value.isWellFormed() && value.trim().length > 0
  const availableText = !omitted && (nonEmptyText(result.text) || textBlocks.some(block => nonEmptyText(block.text)))
  const whitespaceOnly = !availableText && (typeof result.text === 'string' && result.text.length > 0 ||
    textBlocks.some(block => block.text.length > 0))
  const topStructured = structuredBlock({ type: 'structured', structured: result.structured })
  const validBlocks = blocks.map(block => structuredBlock(block))
  const validStructuredOutput = !omitted && (topStructured.valid || validBlocks.some(block => block.valid))
  const validFiles = blocks.some(block => block?.type === 'file' && validReference(block))
  const validArtifacts = typeof result.resultRef === 'string' && result.resultRef.trim().length > 0 && result.resultRef.isWellFormed() ||
    blocks.some(block => block?.type === 'artifact' && validReference(block))
  const contentKinds = [
    ...(availableText ? ['available-text'] : []),
    ...(validStructuredOutput ? ['valid-structured-output'] : []),
    ...(validFiles ? ['valid-file-references'] : []),
    ...(validArtifacts ? ['valid-artifact-references'] : []),
  ]
  const empty = !contentKinds.length && !omitted && (
    result.availability === 'empty' || typeof result.text === 'string' || textBlocks.length > 0 ||
    topStructured.empty || validBlocks.some(block => block.empty)
  )
  let classification
  if (contentKinds.length === 0 && omitted) classification = 'omitted-output'
  else if (result.truncated === true) classification = 'truncated-output'
  else if (result.partial === true) classification = 'partial-output'
  else if (contentKinds.length > 1) classification = 'mixed-output'
  else if (contentKinds.length === 1) classification = contentKinds[0]
  else if (whitespaceOnly || !availableText && (typeof result.text === 'string' && result.text.trim().length > 0 ||
    textBlocks.some(block => block.text.trim().length > 0))) classification = 'whitespace-only-text'
  else if (empty) classification = 'explicitly-empty-output'
  else classification = 'missing-output'
  return resultPolicy(result, classification, contentKinds, { allowEmpty, empty, omitted })
}

function containsStructured(structured, value) {
  return isDeepStrictEqual(structured, value) ||
    Array.isArray(structured) && structured.some(item => isDeepStrictEqual(item, value))
}

function canonicalBlocks(result, allowEmpty, omitted) {
  return (Array.isArray(result.blocks) ? result.blocks : []).filter(block => {
    if (block?.type === 'text') {
      return !omitted && typeof block.text === 'string' && block.text.isWellFormed() &&
        (allowEmpty || block.text.trim().length > 0)
    }
    if (['file', 'artifact'].includes(block?.type)) return validReference(block)
    const structured = structuredBlock(block)
    return !omitted && (structured.valid || allowEmpty && structured.empty)
  })
}

export function canonicalResultValue(result, options = {}) {
  const allowEmpty = options.allowEmpty === true
  const classification = classifyResultContent(result, options)
  if (!classification.meaningful) return null
  const omitted = classification.omitted
  const blocks = canonicalBlocks(result, allowEmpty, omitted)
  const text = !omitted && typeof result.text === 'string' && result.text.isWellFormed() &&
    (allowEmpty || result.text.trim()) ? result.text : null
  const structured = !omitted && (validStructured(result.structured) ||
    allowEmpty && typeof result.structured === 'string' && result.structured.isWellFormed() && !result.structured.trim())
    ? result.structured : undefined
  const resultRef = typeof result.resultRef === 'string' && result.resultRef.trim() && result.resultRef.isWellFormed()
    ? result.resultRef : null

  const hasArtifactBlock = blocks.some(block => block?.type === 'artifact')
  const canonicalKinds = classification.contentKinds.filter(kind => kind !== 'valid-artifact-references' || hasArtifactBlock)
  if (canonicalKinds.length > 1) {
    const mixed = []
    const textBlocks = blocks.filter(block => block?.type === 'text')
    if (text !== null && textBlocks.map(block => block.text).join('\n') !== text) {
      mixed.push({ type: 'text', text })
    }
    const structuredBlocks = blocks.filter(block => structuredBlock(block).valid || allowEmpty && structuredBlock(block).empty)
    if (structured !== undefined && !structuredBlocks.some(block => containsStructured(structured,
      block.data ?? block.json ?? block.structured ?? block.value))) {
      mixed.push({ type: 'structured', structured })
    }
    mixed.push(...blocks)
    return mixed
  }
  if (structured !== undefined) return structured
  if (text !== null) return text
  if (blocks.length) return blocks
  if (resultRef) return { artifactId: resultRef }
  if (classification.available && allowEmpty) return ''
  return null
}

function contentSize(text, structured, blocks) {
  return (text === null ? 0 : Buffer.byteLength(text, 'utf8')) +
    (structured === null || structured === undefined ? 0 : serializedSize(structured) ?? 0) +
    (Array.isArray(blocks) && blocks.length ? serializedSize(blocks) ?? 0 : 0)
}

function deduplicateBlocks(text, structured, blocks) {
  if (!Array.isArray(blocks)) return blocks
  const textBlocks = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string')
  const duplicateText = typeof text === 'string' && textBlocks.length > 0 &&
    textBlocks.map(block => block.text).join('\n') === text
  const seen = new Set()
  return blocks.filter(block => {
    if (duplicateText && block?.type === 'text') return false
    const structuredValue = structuredBlock(block)
    if (structuredValue.present && structured !== null && structured !== undefined &&
        containsStructured(structured, block.data ?? block.json ?? block.structured ?? block.value)) return false
    const serialized = serializedSize(block)
    if (serialized === null) return true
    const key = JSON.stringify(block)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function boundResultContent(result, { limit = RESULT_CONTENT_LIMIT } = {}) {
  if (!result || typeof result !== 'object') return result
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_CONTENT_LIMIT) throw new TypeError('invalid result content limit')
  const originalContentSize = sizeField(result.contentSize)
  const omitted = Array.isArray(result.omittedContent) ? [...result.omittedContent] : []
  const recoveryAvailable = typeof result.resultRef === 'string' && result.resultRef.trim().length > 0 ||
    result.recovery?.available === true
  const omission = (representation, originalSize, retainedSize) => {
    omitted.push({ representation, originalSize, retainedSize, recoveryAvailable })
  }
  let truncated = result.truncated === true
  let remaining = limit
  let text = typeof result.text === 'string' ? result.text : null
  let structured = result.structured
  const hasBlocks = Array.isArray(result.blocks)
  const originalSize = contentSize(text, structured, hasBlocks ? result.blocks : null)
  let sourceBlocks = hasBlocks && originalSize > limit ? deduplicateBlocks(text, structured, result.blocks) : result.blocks
  const canonicalContentSize = contentSize(text, structured, hasBlocks ? sourceBlocks : null)
  if (text !== null) {
    const prefix = utf8Prefix(text, remaining)
    remaining -= prefix.bytes
    if (prefix.truncated) {
      omission('text', Buffer.byteLength(text, 'utf8'), prefix.bytes)
      truncated = true
    }
    text = prefix.text
  }
  if (structured !== null && structured !== undefined) {
    const size = serializedSize(structured)
    if (size === null || size > remaining) {
      omission('structured', size, 0)
      structured = null
      truncated = true
    } else {
      remaining -= size
    }
  }
  let blocks = hasBlocks ? [] : null
  if (hasBlocks) {
    for (const block of sourceBlocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const prefix = utf8Prefix(block.text, remaining)
        if (prefix.truncated) {
          omission('blocks.text', Buffer.byteLength(block.text, 'utf8'), prefix.bytes)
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
        omission(`blocks.${block?.type ?? 'unknown'}`, size, 0)
        truncated = true
      }
    }
  }
  const measure = () => contentSize(text, structured, blocks)
  let persistedContentSize = measure()
  while (persistedContentSize > limit && blocks?.length) {
    const removed = blocks.pop()
    omission(`blocks.${removed?.type ?? 'unknown'}`, serializedSize(removed), 0)
    truncated = true
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit && structured !== null && structured !== undefined) {
    omission('structured', serializedSize(structured), 0)
    structured = null
    truncated = true
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit && text !== null) {
    const currentSize = Buffer.byteLength(text, 'utf8')
    const prefix = utf8Prefix(text, Math.max(0, currentSize - (persistedContentSize - limit)))
    omission('text', currentSize, prefix.bytes)
    text = prefix.text
    truncated = true
    persistedContentSize = measure()
  }
  if (persistedContentSize > limit) {
    if (blocks?.length) omission('blocks', serializedSize(blocks), 0)
    if (structured !== null && structured !== undefined) omission('structured', serializedSize(structured), 0)
    if (text !== null) omission('text', Buffer.byteLength(text, 'utf8'), 0)
    text = null
    structured = null
    blocks = hasBlocks ? null : blocks
    persistedContentSize = 0
    truncated = true
  }
  return {
    ...result,
    text,
    structured: structured ?? null,
    blocks: hasBlocks ? blocks : result.blocks ?? null,
    contentSize: originalContentSize ?? canonicalContentSize,
    persistedContentSize,
    truncated,
    ...(omitted.length ? { omittedContent: omitted } : {}),
  }
}

function utf8Page(buffer, requestedOffset, limit) {
  let start = Math.min(requestedOffset, buffer.length)
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++
  let end = Math.min(start + limit, buffer.length)
  if (end < buffer.length) {
    while (end > start && (buffer[end] & 0xc0) === 0x80) end--
    if (end === start) {
      end = Math.min(start + 1, buffer.length)
      while (end < buffer.length && (buffer[end] & 0xc0) === 0x80) end++
    }
  }
  return { start, end, page: buffer.subarray(start, end) }
}

export function pageResultContent(result, { allowEmpty = false, offset = 0, limit = 65_536 } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > RESULT_CONTENT_LIMIT) {
    throw new TypeError('invalid result content page')
  }
  const policy = classifyResultContent(result, { allowEmpty })
  const value = canonicalResultValue(result, { allowEmpty })
  const serialized = value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value)
  const buffer = Buffer.from(serialized ?? '', 'utf8')
  const { start, end, page } = utf8Page(buffer, offset, limit)
  return {
    availability: policy.availability,
    classification: policy.classification,
    content: typeof value === 'string' ? page.toString('utf8') : undefined,
    serializedPage: value !== null && typeof value !== 'string' ? page.toString('utf8') : undefined,
    offset: start,
    nextOffset: end < buffer.length ? end : null,
    totalSize: buffer.length,
    contentSize: policy.originalContentSize ?? buffer.length,
    persistedContentSize: policy.persistedContentSize ?? buffer.length,
    truncated: policy.truncated,
    partial: policy.partial,
    omitted: policy.omitted,
    omittedContent: result?.omittedContent ?? null,
  }
}
