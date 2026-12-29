import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { authorizeScope } from '../src/scope.mjs'
import { resolveDshProject, resolveDshPinScope } from '../src/dsh-compat.mjs'
import { validateContract } from '../src/execution.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const SRC_FILES = ['scope.mjs', 'dsh-compat.mjs', 'execution.mjs'].map(name => join(here, '..', 'src', name))

// Each forbidden pattern is a dependency or side-effecting surface the contract
// modules must not reference: imports, the host SDK surface, the compute
// engine, storage, network, the process global, timers and Node builtins.
const FORBIDDEN = [
  { label: 'an import statement', pattern: /\bimport\b/ },
  { label: 'a require call', pattern: /\brequire\s*\(/ },
  { label: 'a re-export (export ... from)', pattern: /\bexport\b[^;\n]*\bfrom\b/ },
  { label: 'a Node builtin specifier', pattern: /node:/ },
  { label: 'the process global', pattern: /\bprocess\b/ },
  { label: 'the Buffer global', pattern: /\bBuffer\b/ },
  { label: 'a child-process dependency', pattern: /child_process/ },
  { label: 'a timer', pattern: /\b(setTimeout|setInterval|setImmediate|queueMicrotask)\b/ },
  { label: 'a network primitive', pattern: /\b(fetch|XMLHttpRequest|WebSocket|https?)\b/ },
  { label: 'the host SDK package', pattern: /@deepseek-ai/ },
  { label: 'a host/Cordis reference', pattern: /\b(cordis|dsh)\b/i },
  { label: 'the compute engine', pattern: /\bcompute\b/i },
  { label: 'a storage dependency', pattern: /\b(sqlite|SQLite|DatabaseSync|storage|database|filesystem)\b/ },
  { label: 'CommonJS module.exports', pattern: /module\.exports/ },
  { label: 'CommonJS __dirname or __filename', pattern: /__(dirname|filename)\b/ },
]

test('src modules are zero-import and reference no host, compute, storage, network, process, timer or Node builtin', () => {
  for (const file of SRC_FILES) {
    const text = readFileSync(file, 'utf8')
    for (const { label, pattern } of FORBIDDEN) {
      assert.doesNotMatch(text, pattern, `${file} references ${label}`)
    }
  }
})

test('src modules export the required pure functions', () => {
  assert.equal(typeof authorizeScope, 'function')
  assert.equal(typeof resolveDshProject, 'function')
  assert.equal(typeof resolveDshPinScope, 'function')
  assert.equal(typeof validateContract, 'function')
})

test('src modules run synchronously and deterministically on plain data', () => {
  assert.deepEqual(resolveDshProject({ cwd: null }), { status: 'none' })
  assert.deepEqual(resolveDshProject({ cwd: 42 }), { status: 'unavailable', reason: 'invalid-cwd' })
  assert.deepEqual(
    resolveDshPinScope({ enabled: true, autoRecall: true, cwd: null, resolution: { status: 'none' } }),
    { status: 'global-only', projectKey: null },
  )
  assert.deepEqual(authorizeScope({ phase: 'begin' }), { ok: false, reason: 'missing', detail: 'operation' })
  assert.deepEqual(authorizeScope({ phase: 'not-a-phase', operation: { name: 'x', sessionRequired: false } }),
    { ok: false, reason: 'missing', detail: 'phase' })
})
