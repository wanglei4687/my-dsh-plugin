// End-to-end test: drives dsh-memory's real apply() + tool execute() paths
// against the local Ollama service and an isolated SQLite database.
import { apply } from './index.js'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory = mkdtempSync(join(tmpdir(), 'dsh-memory-e2e-'))
process.on('exit', () => rmSync(directory, { recursive: true, force: true }))
const CONFIG = {
  databasePath: join(directory, 'memory.sqlite3'),
  embedding: { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3-embedding:0.6b', dimensions: 1024 },
}

const registered = []
const disposers = []
const ctx = {
  inject() {},
  tools: { register(def) { registered.push(def); return () => {} } },
  systemPrompt: { section() { return () => {} } },
  effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
  logger: { warn: (m) => console.log('  [warn]', m) },
}
const exec = {
  agent: { session: { id: 'e2e-test-session', header: { cwd: directory } } },
  signal: new AbortController().signal,
}

let pass = 0, fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`) }
}

apply(ctx, CONFIG)
const t = Object.fromEntries(registered.map(d => [d.name, d]))
ok('6 tools registered', ['memory_save','memory_search','memory_update','memory_delete','memory_archive','memory_restore'].every(n => t[n]))

async function main() {
  // --- save (global + project) ---
  let gid, pid
  try {
    const r = await t.memory_save.execute({ content: 'E2E test memory: user likes Americano coffee (global)', scope: 'global', tags: ['e2e', 'preference'], trigger: 'explicit' }, exec)
    gid = r.id; ok('memory_save global', /^[0-9]+$/.test(gid), `id=${gid}`)
  } catch (e) { ok('memory_save global', false, e.message) }

  try {
    const r = await t.memory_save.execute({ content: 'E2E test memory: this project uses pnpm (project)', scope: 'project', tags: ['e2e', 'convention'], trigger: 'explicit' }, exec)
    pid = r.id; ok('memory_save project', /^[0-9]+$/.test(pid), `id=${pid}`)
  } catch (e) { ok('memory_save project', false, e.message) }

  // --- save idempotency (same content, same scope → same id) ---
  try {
    const r = await t.memory_save.execute({ content: 'E2E test memory: user likes Americano coffee (global)', scope: 'global', trigger: 'explicit' }, exec)
    ok('memory_save dedup same id', r.id === gid, `${r.id} vs ${gid}`)
  } catch (e) { ok('memory_save dedup same id', false, e.message) }

  // --- search ---
  try {
    const r = await t.memory_search.execute({ query: 'what coffee does the user drink', limit: 5, minScore: 0.1 }, exec)
    const found = r.memories.some(m => m.id === gid)
    ok('memory_search finds global', found, JSON.stringify(r.memories.map(m => m.id)))
    ok('memory_search shape', r.memories.every(m => m.id && m.scope && m.content && Array.isArray(m.tags) && typeof m.score === 'number' && m.createdAt))
  } catch (e) { ok('memory_search', false, e.message) }

  try {
    const r = await t.memory_search.execute({ query: 'what package manager does the project use', scope: 'project', limit: 5 }, exec)
    ok('memory_search project scope', r.memories.some(m => m.id === pid), JSON.stringify(r.memories.map(m => m.id)))
  } catch (e) { ok('memory_search project scope', false, e.message) }

  // --- update ---
  try {
    const r = await t.memory_update.execute({ id: gid, content: 'E2E test memory (updated): user likes iced Americano', trigger: 'explicit' }, exec)
    ok('memory_update returns same id', r.id === gid, `${r.id} vs ${gid}`)
  } catch (e) { ok('memory_update', false, e.message) }

  // --- update conflict (update a second global memory to collide with gid's updated content) ---
  try {
    const r2 = await t.memory_save.execute({ content: 'E2E temp: global memory for conflict update', scope: 'global', trigger: 'explicit' }, exec)
    await t.memory_update.execute({ id: r2.id, content: 'E2E test memory (updated): user likes iced Americano', trigger: 'explicit' }, exec)
    ok('memory_update conflict', false, 'expected 23505 conflict')
  } catch (e) {
    ok('memory_update conflict → "same content already exists in this scope"', e.message.includes('same content already exists in this scope'), e.message)
  }

  // --- update nonexistent ---
  try {
    await t.memory_update.execute({ id: '999999999', content: 'x'.repeat(10), trigger: 'explicit' }, exec)
    ok('memory_update missing', false, 'expected memory not found')
  } catch (e) { ok('memory_update missing → memory not found', e.message.includes('memory not found'), e.message) }

  // --- delete ---
  try {
    const r = await t.memory_delete.execute({ id: gid, trigger: 'explicit' }, exec)
    ok('memory_delete returns deleted:true', r.deleted === true)
  } catch (e) { ok('memory_delete', false, e.message) }

  try {
    await t.memory_delete.execute({ id: gid, trigger: 'explicit' }, exec)
    ok('memory_delete twice', false, 'expected not found')
  } catch (e) { ok('memory_delete twice → not found', e.message.includes('not found'), e.message) }

  // --- clean up remaining test rows ---
  for (const id of [pid, gid]) {
    try { await t.memory_delete.execute({ id, trigger: 'explicit' }, exec) } catch {}
  }
  // delete any leftover e2e memories
  try {
    const r = await t.memory_search.execute({ query: 'E2E', scope: 'global', limit: 20, minScore: -1 }, exec)
    for (const m of r.memories) { try { await t.memory_delete.execute({ id: m.id, trigger: 'explicit' }, exec) } catch {} }
  } catch {}
  try {
    const r = await t.memory_search.execute({ query: 'E2E', scope: 'project', limit: 20, minScore: -1 }, exec)
    for (const m of r.memories) { try { await t.memory_delete.execute({ id: m.id, trigger: 'explicit' }, exec) } catch {} }
  } catch {}

  console.log(`\n${fail === 0 ? 'ALL PASS' : 'HAS FAILURES'}: ${pass} passed, ${fail} failed`)
  for (const d of disposers) { try { await d() } catch {} }
  process.exit(fail === 0 ? 0 : 1)
}

main().catch(e => { console.error('SCRIPT ERROR:', e); process.exit(2) })
