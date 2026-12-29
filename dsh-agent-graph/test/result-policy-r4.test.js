import test from 'node:test'
import assert from 'node:assert/strict'
import * as results from '../core/results.js'

const { boundResultContent, canonicalResultValue, classifyResultContent } = results

test('R4-03/R4-10 canonical results preserve valid falsy values and reject semantic null', () => {
  for (const value of [false, 0, [], {}]) {
    const result = { structured: value }
    assert.equal(classifyResultContent(result).available, true)
    assert.deepEqual(canonicalResultValue(result), value)
  }
  for (const value of [null, undefined]) {
    const result = { structured: value }
    assert.equal(classifyResultContent(result).classification, 'missing-output')
    assert.equal(classifyResultContent(result).availability, 'missing')
    assert.equal(canonicalResultValue(result), null)
  }
  for (const value of ['', ' \n\t']) {
    const result = { structured: value }
    assert.equal(classifyResultContent(result).available, false)
    assert.equal(canonicalResultValue(result), null)
    assert.equal(classifyResultContent(result, { allowEmpty: true }).available, true)
    assert.equal(canonicalResultValue(result, { allowEmpty: true }), value)
  }
})

test('R4-03 missing, omitted and unavailable output cannot expose stale inline content', () => {
  for (const [result, classification, availability] of [
    [{ availability: 'missing', text: 'stale' }, 'missing-output', 'missing'],
    [{ resultOmitted: true, text: 'stale' }, 'omitted-output', 'omitted'],
    [{ availability: 'unavailable', text: 'stale' }, 'unavailable-output', 'unavailable'],
  ]) {
    const policy = classifyResultContent(result)
    assert.equal(policy.classification, classification)
    assert.equal(policy.availability, availability)
    assert.equal(policy.available, false)
    assert.equal(canonicalResultValue(result), null)
  }

  const recoverable = { resultOmitted: true, text: 'stale', resultRef: 'artifact-1' }
  const policy = classifyResultContent(recoverable)
  assert.equal(policy.available, true)
  assert.equal(policy.availability, 'available')
  assert.equal(policy.omitted, true)
  assert.deepEqual(canonicalResultValue(recoverable), { artifactId: 'artifact-1' })
})

test('R4-10 valid file and artifact references are selected when text is empty', () => {
  const blocks = [
    { type: 'text', text: '' },
    { type: 'file', reference: 'artifact://output/report.md' },
    { type: 'artifact', artifactId: 'artifact-1' },
    { type: 'file', reference: '   ' },
  ]
  const result = { text: '', blocks }
  assert.deepEqual(canonicalResultValue(result), blocks.slice(1, 3))
  assert.deepEqual(classifyResultContent(result).contentKinds, [
    'valid-file-references', 'valid-artifact-references',
  ])
})

test('R4-10/R4-16 mixed output is preserved once through canonical blocks', () => {
  const blocks = [
    { type: 'text', text: 'summary' },
    { type: 'data', data: { count: 0 } },
    { type: 'artifact', reference: 'artifact-1' },
  ]
  const result = { text: 'summary', structured: { count: 0 }, blocks }
  const policy = classifyResultContent(result)
  assert.equal(policy.classification, 'mixed-output')
  assert.deepEqual(canonicalResultValue(result), blocks)
  assert.deepEqual(canonicalResultValue({ structured: { answer: 42 }, resultRef: 'artifact-1' }), { answer: 42 })
  assert.equal(canonicalResultValue({ text: 'answer', resultRef: 'artifact-1' }), 'answer')
})

test('R4-16 bounding removes duplicate payload copies before truncating unique content', () => {
  const text = '🙂'.repeat(4)
  const bounded = boundResultContent({ text, blocks: [{ type: 'text', text }] }, { limit: 16 })
  assert.equal(bounded.text, text)
  assert.deepEqual(bounded.blocks, [])
  assert.equal(bounded.contentSize, 16)
  assert.equal(bounded.persistedContentSize, 16)
  assert.equal(bounded.truncated, false)
  assert.equal(bounded.omittedContent, undefined)
})

test('R4-16 bounded text is UTF-8 safe with truthful size and recovery metadata', () => {
  const bounded = boundResultContent({ text: 'A🙂中B', resultRef: 'artifact-1' }, { limit: 6 })
  assert.equal(bounded.text, 'A🙂')
  assert.equal(bounded.text.isWellFormed(), true)
  assert.equal(bounded.contentSize, 9)
  assert.equal(bounded.persistedContentSize, 5)
  assert.equal(bounded.truncated, true)
  assert.deepEqual(bounded.omittedContent, [{
    representation: 'text', originalSize: 9, retainedSize: 5, recoveryAvailable: true,
  }])
})

test('R4-16 pages and previews retain legacy canonical content without mutation', () => {
  assert.equal(typeof results.pageResultContent, 'function')
  const legacy = { text: 'A🙂B中文C' }
  const snapshot = structuredClone(legacy)
  const preview = results.pageResultContent(legacy, { offset: 0, limit: 2 })
  assert.equal(preview.content, 'A')
  assert.equal(preview.nextOffset, 1)
  assert.equal(preview.totalSize, 13)
  assert.equal(preview.serializedPage, undefined)
  const emoji = results.pageResultContent(legacy, { offset: preview.nextOffset, limit: 2 })
  assert.equal(emoji.content, '🙂')
  assert.equal(emoji.nextOffset, 5)
  const rest = results.pageResultContent(legacy, { offset: emoji.nextOffset, limit: 100 })
  assert.equal(rest.content, 'B中文C')
  assert.equal(rest.nextOffset, null)
  assert.deepEqual(legacy, snapshot)
})

test('R4-16 paging distinguishes false from semantic null and emits one representation', () => {
  assert.equal(typeof results.pageResultContent, 'function')
  const falsy = results.pageResultContent({ structured: false }, { limit: 2 })
  assert.equal(falsy.content, undefined)
  assert.equal(falsy.serializedPage, 'fa')
  assert.equal(falsy.totalSize, 5)
  assert.equal(falsy.nextOffset, 2)
  const missing = results.pageResultContent({ structured: null }, { limit: 2 })
  assert.equal(missing.content, undefined)
  assert.equal(missing.serializedPage, undefined)
  assert.equal(missing.totalSize, 0)
  assert.equal(missing.nextOffset, null)
  assert.equal(missing.availability, 'missing')
})
