// Exercise the registered tool and its SQLite writes without contacting providers.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openRoutingStore } from './routing-store.js'
import { apply } from './index.js'
import { DatabaseSync } from 'node:sqlite'

const directory = await mkdtemp(join(tmpdir(),'routing-bench-'))
const databasePath = join(directory,'routing.sqlite3')
const timings = []
const effects = []
let tool
const session = { id: 'bench', header: {} }
const ctx = {
  effect(cb) { const off = cb(); if (typeof off === 'function') effects.push(off) },
  tools: { register(def) { tool = def } }, systemPrompt: { section() {} }, on() {}, inject() {},
  llm: { async resolveModelInfo() { return {} } },
}
const routes = Array.from({ length: 20 },(_,i) => ({
  provider: 'fixture', model: 'm' + i, tier: 'frontier', contextWindow: 64000, tools: true,
  capabilities: { coding: 80 + i, reasoning: 85, debugging: 80, planning: 82, instructions: 80, tools: 80, context: 80 },
}))
const stats = values => {
  const sorted = [...values].sort((a,b) => a-b)
  return Object.fromEntries([50,95].map(p => ['p' + p, +sorted[Math.ceil(p * sorted.length / 100) - 1].toFixed(3)]))
}
try {
  apply(ctx,{ databasePath, routes, respectHostAuthorization: false, engineVersion: 'v2-shadow' })
  const request = { task: 'edit', summary: 'Update the parser', tools: true, images: false, localOnly: false, tokens: 8000 }
  for (let i=0; i<1050; i++) {
    const t = performance.now()
    await tool.execute(request,{ agent: { session } })
    if (i>=50) timings.push(performance.now()-t)
  }
  const reader = new DatabaseSync(databasePath,{ readOnly: true })
  try {
    const ranks = reader.prepare("SELECT json_extract(payload,'$.v2.elapsedMs') AS ms FROM routing_events ORDER BY seq DESC LIMIT 1000").all()
    if (ranks.some(r => !Number.isFinite(r.ms))) throw Error('Missing ranking')
    const payload = JSON.parse(reader.prepare("SELECT payload FROM routing_events ORDER BY seq DESC LIMIT 1").get().payload)
    const writes = []
    const writer = await openRoutingStore(join(directory,'writes.sqlite3'), join(directory,'legacy.jsonl'))
    try {
      for (let i = 0; i < 1050; i++) {
        const event = { ...payload, id: 'bench-' + i, recommendationId: 'rec-' + i }
        const start = performance.now()
        writer.insert(event)
        if (i >= 50) writes.push(performance.now() - start)
      }
    } finally { writer.close() }
    console.log(JSON.stringify({ node: process.version, candidates: 20, runs: timings.length,
      rankingMs: stats(ranks.map(r => r.ms)), sqliteInsertMs: stats(writes), selectorWithSqliteMs: stats(timings) },null,2))
  } finally { reader.close() }
} finally {
  for (const off of effects.reverse()) await off()
  await rm(directory,{ recursive: true,force: true })
}
