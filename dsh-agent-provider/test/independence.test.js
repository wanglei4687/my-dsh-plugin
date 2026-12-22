import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const contracts = join(dirname(fileURLToPath(import.meta.url)), '..', 'contracts')
const files = readdirSync(contracts).filter(file => file.endsWith('.js'))

test('contract modules contain no host, process, storage, network or sibling-plugin dependency', () => {
  const forbidden = /\b(cordis|subagents|subprocess|child_process|DatabaseSync|sqlite|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|process\.|Buffer\.)\b|node:|dsh-(memory|context|model|routing|observability)/i
  for (const file of files) {
    const source = readFileSync(join(contracts, file), 'utf8')
    assert.doesNotMatch(source, forbidden, file)
  }
})

test('contract modules use only local ESM dependencies', () => {
  for (const file of files) {
    const source = readFileSync(join(contracts, file), 'utf8')
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.match(match[1], /^\.\//, `${file}: ${match[1]}`)
    }
  }
})
