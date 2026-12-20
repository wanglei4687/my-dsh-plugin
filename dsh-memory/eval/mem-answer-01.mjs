// dsh-memory/eval/mem-answer-01.mjs
// MEM-ANSWER-01 prospective pilot harness (offline answerability).
//
// This file is BOTH the runner/scorer AND the freeze gate. It never performs
// remote inference and never touches a live profile: it reuses the deterministic
// synthetic backend from eval-bilingual.mjs and drives the native tool path
// (memory_save / memory_search / workflow_checkpoint) end-to-end through apply().
//
// Modes:
//   node dsh-memory/eval/mem-answer-01.mjs freeze            -> writes manifest (no scoring)
//   node dsh-memory/eval/mem-answer-01.mjs score --opt-in=yes -> verifies manifest, then scores
//   node dsh-memory/eval/mem-answer-01.mjs selftest          -> tiny disjoint mechanics fixture
//
// The prospective corpus (57 queries) is structurally validated but is NEVER
// queried or scored by `freeze`, `selftest`, or any test file. `score` refuses
// to run unless the frozen manifest verifies and `--opt-in=yes` is supplied.

import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { boot, makeSession } from './eval-bilingual.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const EVAL_DIR = __dirname

const CORPUS = 'mem-answer-01-corpus.json'
const PROTOCOL = 'mem-answer-01-protocol.md'
const RUNNER = 'mem-answer-01.mjs'
const TEST = 'mem-answer-01.test.mjs'
const MANIFEST = 'mem-answer-01-manifest.json'
const REPORT = 'mem-answer-01-report.md'
const DEP = 'eval-bilingual.mjs'

// Frozen allowlist of mem-answer-01* files under dsh-memory/eval. The score
// command verifies that no OTHER mem-answer-01* file exists (no-posthoc gate).
const FROZEN_FILES = [CORPUS, PROTOCOL, RUNNER, TEST, MANIFEST, REPORT]

const DIRECTION = new Set(['zh-to-zh', 'zh-to-en', 'en-to-zh', 'en-to-en'])
const STATE = new Set(['answer', 'missing-attribute', 'topical-no-answer', 'unrelated', 'conflict', 'stale'])
const RECORD_KIND = new Set(['directive', 'fact', 'experience', 'summary', 'hypothesis'])
const QUERY_INTENT = new Set(['recall', 'fact', 'rules', 'evidence', 'checkpoint'])

function sha256(data) { return createHash('sha256').update(data).digest('hex') }
function sha256File(p) { return sha256(readFileSync(p)) }

function slugOk(s) { return typeof s === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(s) }

// ---------- structural corpus validation (no queries, no scoring) ----------
export function validateCorpus(corpus) {
  const errors = []
  const push = (e) => { if (errors.length < 200) errors.push(e) }
  if (!corpus || typeof corpus !== 'object') { push('corpus is not an object'); return { ok: false, errors } }
  if (corpus.version !== 1) push('version must be 1')
  if (!Array.isArray(corpus.records)) push('records must be an array')
  if (!Array.isArray(corpus.queries)) push('queries must be an array')
  if (!Array.isArray(corpus.checkpoints)) push('checkpoints must be an array')

  const recordIds = new Set()
  const byId = new Map()
  for (const r of corpus.records ?? []) {
    if (!r || typeof r.id !== 'string' || !r.id) { push('record missing id'); continue }
    if (recordIds.has(r.id)) push(`duplicate record id ${r.id}`)
    recordIds.add(r.id); byId.set(r.id, r)
    if (!['zh', 'en'].includes(r.language)) push(`record ${r.id}: bad language`)
    if (!['alpha', 'beta', 'global'].includes(r.project)) push(`record ${r.id}: bad project`)
    if (typeof r.content !== 'string' || !r.content.trim()) push(`record ${r.id}: bad content`)
    if (r.record !== undefined) {
      const rec = r.record
      if (!rec || !RECORD_KIND.has(rec.kind)) push(`record ${r.id}: bad kind`)
      if (rec.key !== undefined && (typeof rec.key !== 'string' || !rec.key.trim())) push(`record ${r.id}: bad key`)
      if (rec.value !== undefined && typeof rec.value !== 'string') push(`record ${r.id}: bad value`)
      if (rec.entities !== undefined && (!Array.isArray(rec.entities) || rec.entities.some(e => typeof e !== 'string'))) push(`record ${r.id}: bad entities`)
      if (rec.effective !== undefined && (typeof rec.effective?.from !== 'string')) push(`record ${r.id}: bad effective`)
      if (rec.sources !== undefined) {
        if (!Array.isArray(rec.sources)) push(`record ${r.id}: bad sources`)
        else for (const s of rec.sources) if (!s || !['supports', 'contradicts'].includes(s.relation) || typeof s.id !== 'string') push(`record ${r.id}: bad source`)
      }
    }
    if (r.supersedes !== undefined && (typeof r.supersedes !== 'string' || !r.supersedes)) push(`record ${r.id}: bad supersedes`)
  }

  const queryIds = new Set()
  for (const q of corpus.queries ?? []) {
    if (!q || typeof q.id !== 'string') { push('query missing id'); continue }
    if (queryIds.has(q.id)) push(`duplicate query id ${q.id}`)
    queryIds.add(q.id)
    if (!DIRECTION.has(q.direction)) push(`query ${q.id}: bad direction`)
    if (typeof q.kind !== 'string' || !q.kind) push(`query ${q.id}: bad kind`)
    const req = q.request ?? {}
    if (typeof req.query !== 'string' || !req.query.trim()) push(`query ${q.id}: bad query text`)
    if (!['alpha', 'beta'].includes(req.project)) push(`query ${q.id}: bad request project`)
    if (req.scope !== undefined && !['project', 'global'].includes(req.scope)) push(`query ${q.id}: bad scope`)
    if (req.intent !== undefined && !QUERY_INTENT.has(req.intent)) push(`query ${q.id}: bad intent`)
    if (req.key !== undefined && (typeof req.key !== 'string' || !req.key.trim())) push(`query ${q.id}: bad key`)
    if (req.kind !== undefined && !RECORD_KIND.has(req.kind)) push(`query ${q.id}: bad request kind`)
    if (req.asOf !== undefined && typeof req.asOf !== 'string') push(`query ${q.id}: bad asOf`)
    if (req.workflow !== undefined && !slugOk(req.workflow)) push(`query ${q.id}: bad workflow`)
    if (req.revision !== undefined && !Number.isSafeInteger(req.revision)) push(`query ${q.id}: bad revision`)
    const gold = q.gold ?? {}
    if (!STATE.has(gold.state)) push(`query ${q.id}: bad gold state`)
    if (!Array.isArray(gold.answerIds) || !Array.isArray(gold.topicalIds)) push(`query ${q.id}: bad gold ids`)
    for (const id of [...(gold.answerIds ?? []), ...(gold.topicalIds ?? [])]) {
      const isRecord = recordIds.has(id)
      const isCheckpoint = (corpus.checkpoints ?? []).some(c => c.id === id)
      if (!isRecord && !isCheckpoint) push(`query ${q.id}: gold id ${id} not a record/checkpoint`)
    }
    if (gold.exactValue !== undefined && typeof gold.exactValue !== 'string') push(`query ${q.id}: bad exactValue`)
  }

  const checkpointIds = new Set()
  for (const c of corpus.checkpoints ?? []) {
    if (!c || typeof c.id !== 'string') { push('checkpoint missing id'); continue }
    if (checkpointIds.has(c.id)) push(`duplicate checkpoint id ${c.id}`)
    checkpointIds.add(c.id)
    if (!['alpha', 'beta'].includes(c.project)) push(`checkpoint ${c.id}: bad project`)
    if (!slugOk(c.workflow)) push(`checkpoint ${c.id}: bad workflow`)
    if (!Number.isSafeInteger(c.revision) || c.revision < 0) push(`checkpoint ${c.id}: bad revision`)
    for (const field of ['completed', 'pending']) {
      if (!Array.isArray(c[field]) || c[field].some(v => !slugOk(v))) push(`checkpoint ${c.id}: bad ${field}`)
    }
  }

  // cross-reference: supersedes and sources must resolve to existing records
  for (const r of corpus.records ?? []) {
    if (r.supersedes !== undefined && !recordIds.has(r.supersedes)) push(`record ${r.id}: supersedes ${r.supersedes} missing`)
    for (const s of r.record?.sources ?? []) if (!recordIds.has(s.id)) push(`record ${r.id}: source ${s.id} missing`)
  }
  // checkpoint queries must reference a seeded checkpoint workflow in the same project
  for (const q of corpus.queries ?? []) {
    if (q.request?.intent === 'checkpoint') {
      const match = (corpus.checkpoints ?? []).find(c => c.workflow === q.request.workflow && c.project === q.request.project)
      if (!match) push(`query ${q.id}: checkpoint workflow ${q.request.workflow} not seeded for ${q.request.project}`)
    }
    if (q.request?.intent === 'evidence' && q.request?.id && !recordIds.has(q.request.id)) {
      push(`query ${q.id}: evidence id ${q.request.id} not a record`)
    }
  }

  return { ok: errors.length === 0, errors }
}

// Deterministic seed order: independent (no sources, no supersedes) first in
// corpus order, then superseding rows, then dependent (sourced) rows. Stable
// across runs and hashed into the manifest.
export function seedOrderFor(corpus) {
  const records = corpus.records ?? []
  const dep = (r) => Array.isArray(r.record?.sources) && r.record.sources.length > 0
  const sup = (r) => typeof r.supersedes === 'string'
  const order = []
  for (const r of records) if (!dep(r) && !sup(r)) order.push(r.id)
  for (const r of records) if (sup(r) && !dep(r)) order.push(r.id)
  for (const r of records) if (dep(r)) order.push(r.id)
  const checkpointIds = (corpus.checkpoints ?? []).map(c => c.id)
  return { recordIds: order, checkpointIds }
}

function pct(n, d) { return d === 0 ? null : n / d }
function p50(values) { if (!values.length) return NaN; const s = [...values].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)] }
function p95(values) {
  if (!values.length) return NaN
  const s = [...values].sort((a, b) => a - b)
  const idx = (s.length - 1) * 0.95, lo = Math.floor(idx), hi = Math.ceil(idx)
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (idx - lo)
}

// ---------- canonical read-only observer digest ----------
function contentDigest(db) {
  const h = createHash('sha256')
  const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  for (const t of tables) {
    h.update(t.name + '\n' + (t.sql ?? '') + '\n')
    try { h.update(JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all())) }
    catch { h.update('<unreadable>') }
    h.update('\n')
  }
  return h.digest('hex')
}
// PRAGMA data_version is only meaningful on the SAME read-only connection held
// open from before the paired reads through after; a fresh connection resets it.
function observeOn(db) {
  const dataVersion = db.prepare('PRAGMA data_version').get().data_version
  const digest = contentDigest(db)
  return { dataVersion, digest }
}

// Documented project/global visibility per surface (storage-sqlite.js):
//  - broad search with omitted scope = current project + global (combined);
//  - rules scope=project = project + global (a project row shadows a global row);
//  - evidence links may be global (source rows must be same-project or global);
//  - fact exact = requested scope only, never a global fallback.
function allowedProjectSet(armType, req) {
  const expected = req.scope === 'global' ? 'global' : req.project
  if (armType === 'q0' && req.scope === undefined) return new Set([req.project, 'global'])
  if (armType === 'exact-rules' && req.scope === 'project') return new Set([req.project, 'global'])
  if (armType === 'evidence') return new Set([req.project, 'global'])
  return new Set([expected])
}

function renderToolPayload(host, toolName, args, result) {
  const tool = host?.tools?.[toolName]
  if (!tool || typeof tool.render !== 'function') return ''
  try {
    const blocks = tool.render(args, result)
    return (Array.isArray(blocks) ? blocks : []).map(b => typeof b?.text === 'string' ? b.text : '').join('')
  } catch { return '' }
}

function isEmptyArmResult(arm, result) {
  if (arm.type === 'checkpoint') return result?.found === false
  if (arm.type === 'evidence') return ((result?.supporting ?? []).length + (result?.contradicting ?? []).length) === 0
  if (Array.isArray(result?.memories)) return result.memories.length === 0
  if (Array.isArray(result?.rules)) return result.rules.length === 0
  return false
}

// ---------- core evaluation ----------
export async function runEvaluation(corpus, { label = 'fixture' } = {}) {
  const validation = validateCorpus(corpus)
  if (!validation.ok) throw new Error('corpus invalid: ' + validation.errors.join('; '))

  const root = mkdtempSync(join(tmpdir(), 'mem-answer-01-'))
  const host = boot(root)
  const projects = {}
  for (const p of ['alpha', 'beta', 'global']) {
    const dir = join(root, p)
    mkdirSync(dir, { recursive: true })
    projects[p] = dir
  }
  const sessions = {}
  for (const p of ['alpha', 'beta', 'global']) {
    sessions[p] = {
      writer: makeSession(host, `w:${p}:${label}`, projects[p]),
      reader: makeSession(host, `r:${p}:${label}`, projects[p]),
    }
  }

  const fixtureToSqlite = new Map() // fixture record id -> sqlite id
  const sqliteToFixture = new Map() // sqlite id -> fixture record id
  const fixtureMeta = new Map()     // fixture id -> { project, scope, kind, key, value }
  const checkpoints = new Map()     // workflow+project -> { revision }
  let observer = null

  try {
    // ---- seeding (all writes happen here, before the scoring gateway arms) ----
    const seedOrder = seedOrderFor(corpus)
    for (const fixtureId of seedOrder.recordIds) {
      const rec = corpus.records.find(r => r.id === fixtureId)
      const scope = rec.project === 'global' ? 'global' : 'project'
      const session = scope === 'global' ? sessions.global.writer : sessions[rec.project].writer
      const args = { content: rec.content, scope, trigger: 'explicit' }
      if (rec.record !== undefined) {
        const record = { ...rec.record }
        if (Array.isArray(record.sources)) {
          record.sources = record.sources.map(s => ({ ...s, id: fixtureToSqlite.get(s.id) }))
        }
        args.record = record
      }
      if (rec.supersedes !== undefined) args.supersedesId = fixtureToSqlite.get(rec.supersedes)
      const saved = await session.call('memory_save', args)
      if (!saved || saved.id === undefined || saved.id === null) throw new Error(`seed failed for ${fixtureId}`)
      const sqliteId = String(saved.id)
      if (sqliteToFixture.has(sqliteId)) throw new Error(`seed id collision for ${fixtureId}`)
      fixtureToSqlite.set(fixtureId, sqliteId)
      sqliteToFixture.set(sqliteId, fixtureId)
      fixtureMeta.set(fixtureId, {
        project: rec.project, scope, kind: rec.record?.kind ?? null,
        key: rec.record?.key ?? null, value: rec.record?.value ?? null,
      })
    }
    for (const c of corpus.checkpoints ?? []) {
      const session = sessions[c.project].writer
      for (let rev = 0; rev < c.revision; rev++) {
        await session.call('workflow_checkpoint', {
          action: 'save', workflow: c.workflow, revision: rev, trigger: 'explicit',
          completed: c.completed, pending: c.pending,
        })
      }
      checkpoints.set(`${c.project}:${c.workflow}`, c.revision)
    }
    const seedEmbeddingCalls = host.embedCalls()

    const dbPath = join(root, 'db.sqlite3')
    observer = new DatabaseSync(dbPath, { readOnly: true })
    const before = observeOn(observer)

    // ---- scoring gateway: read-only tools only ----
    let armed = true
    let gatewayViolations = 0
    async function callRead(session, tool, args) {
      if (!armed) throw new Error('gateway disarmed')
      if (tool === 'memory_search') return session.call('memory_search', args)
      if (tool === 'workflow_checkpoint') {
        if (args.action !== 'read' && args.action !== 'list') { gatewayViolations++; throw new Error('gateway blocked checkpoint write') }
        return session.call('workflow_checkpoint', args)
      }
      gatewayViolations++
      throw new Error('gateway blocked write tool: ' + tool)
    }

    // ---- arm routing (uses request ONLY; gold never reaches this path) ----
    function armsFor(query) {
      const req = query.request
      const arms = []
      if (req.intent !== 'checkpoint') {
        const args = { query: req.query, limit: 5 }
        if (req.scope !== undefined) args.scope = req.scope
        if (req.kind !== undefined) args.kind = req.kind
        if (req.entity !== undefined) args.entity = req.entity
        if (req.asOf !== undefined) args.asOf = req.asOf
        arms.push({ type: 'q0', tool: 'memory_search', args, reader: req.scope === 'global' ? 'global' : req.project })
      }
      if (req.intent === 'fact' && req.key && req.scope && !req.asOf) {
        arms.push({ type: 'exact-fact', tool: 'memory_search', args: { intent: 'fact', key: req.key, scope: req.scope }, reader: req.scope === 'global' ? 'global' : req.project })
      } else if (req.intent === 'rules' && req.key && req.scope && !req.asOf) {
        arms.push({ type: 'exact-rules', tool: 'memory_search', args: { intent: 'rules', key: req.key, scope: req.scope }, reader: req.scope === 'global' ? 'global' : req.project })
      } else if (req.intent === 'evidence' && req.id) {
        arms.push({ type: 'evidence', tool: 'memory_search', args: { intent: 'evidence', id: fixtureToSqlite.get(req.id) }, reader: req.project })
      } else if (req.intent === 'checkpoint' && req.workflow) {
        arms.push({ type: 'checkpoint', tool: 'workflow_checkpoint', args: { action: 'read', workflow: req.workflow, trigger: 'explicit' }, reader: req.project })
      }
      return arms
    }

    const rows = []
    const latencies = { q0: [], 'exact-fact': [], 'exact-rules': [], evidence: [], checkpoint: [] }
    const embedCallsByArm = { q0: 0, 'exact-fact': 0, 'exact-rules': 0, evidence: 0, checkpoint: 0 }
    const errorsByArm = { q0: 0, 'exact-fact': 0, 'exact-rules': 0, evidence: 0, checkpoint: 0 }
    const emptyByArm = { q0: 0, 'exact-fact': 0, 'exact-rules': 0, evidence: 0, checkpoint: 0 }
    let totalQueryEmbedCalls = 0
    let totalPayloadChars4 = 0
    let totalEstimatedTokens = 0

    const queries = corpus.queries ?? []
    for (let qi = 0; qi < queries.length; qi++) {
      const query = queries[qi]
      const req = query.request
      const gold = query.gold
      const row = { id: query.id, direction: query.direction, kind: query.kind, state: gold.state, project: req.project, scope: req.scope ?? null, arms: {} }
      // Fair fixed alternation of Q0/candidate order so a short host slowdown
      // does not systematically penalize the arm that always runs second.
      const arms = armsFor(query)
      const orderedArms = qi % 2 === 0 ? arms : [...arms].reverse()
      for (const arm of orderedArms) {
        const session = sessions[arm.reader].reader
        const beforeCalls = host.embedCalls()
        const t0 = process.hrtime.bigint()
        let result, error = null
        try { result = await callRead(session, arm.tool, arm.args) }
        catch (e) { error = e?.message ?? String(e) }
        const elapsed = Number(process.hrtime.bigint() - t0) / 1e6
        const embedCalls = host.embedCalls() - beforeCalls
        totalQueryEmbedCalls += embedCalls
        embedCallsByArm[arm.type] += embedCalls
        const renderedText = error ? '' : renderToolPayload(host, arm.tool, arm.args, result)
        const renderedChars4 = Math.ceil(renderedText.length / 4)
        totalPayloadChars4 += renderedChars4
        const estimatedTokens = Number.isSafeInteger(result?.estimatedReturnedTokens) ? result.estimatedReturnedTokens : 0
        totalEstimatedTokens += estimatedTokens
        latencies[arm.type].push(elapsed)
        row.arms[arm.type] = { error, embedCalls, elapsedMs: elapsed, renderedChars4, estimatedReturnedTokens: estimatedTokens, result }
        if (error) errorsByArm[arm.type]++
        else if (isEmptyArmResult(arm, result)) emptyByArm[arm.type]++
      }

      // ---- score each arm against gold (gold is scorer-only) ----
      const scored = { leakage: [] }
      const q0 = row.arms.q0
      if (q0 && !q0.error && Array.isArray(q0.result?.memories)) {
        const ids = []
        const unmapped = []
        const values = []
        const allowed = allowedProjectSet('q0', req)
        for (const m of q0.result.memories) {
          const fid = sqliteToFixture.get(String(m.id))
          if (fid) {
            ids.push(fid)
            const meta = fixtureMeta.get(fid)
            if (meta && !allowed.has(meta.project)) scored.leakage.push({ arm: 'q0', id: fid, actualProject: meta.project })
          } else {
            unmapped.push(String(m.id))
          }
          const v = m.recordValue
          if (typeof v === 'string' && v.trim() !== '') values.push(v)
        }
        const projection = values.length > 0 && values.every(v => v === values[0]) ? values[0] : null
        scored.q0 = {
          ids,
          top1: ids[0] ?? null,
          recallAt5: ids.slice(0, 5).some(id => gold.answerIds.includes(id) || gold.topicalIds.includes(id)),
          answerHit: ids.slice(0, 5).some(id => gold.answerIds.includes(id)),
          projection,
          projectionExact: projection !== null && gold.exactValue !== undefined ? projection === gold.exactValue : null,
          scopeResolution: q0.result.scopeResolution ?? null,
          truncated: !!q0.result.truncated,
          fallback: !!q0.result.fallback,
          unmapped,
        }
      }
      const fact = row.arms['exact-fact']
      if (fact && !fact.error) {
        const r = fact.result
        const mems = Array.isArray(r?.memories) ? r.memories : []
        const values = []
        const ids = []
        const unmapped = []
        const allowed = allowedProjectSet('exact-fact', req)
        for (const m of mems) {
          const fid = sqliteToFixture.get(String(m.id))
          if (fid) {
            ids.push(fid)
            const meta = fixtureMeta.get(fid)
            if (meta && !allowed.has(meta.project)) scored.leakage.push({ arm: 'exact-fact', id: fid, actualProject: meta.project })
          } else {
            unmapped.push(String(m.id))
          }
          const v = m.recordValue
          if (typeof v === 'string') values.push(v)
        }
        const single = r?.status === 'found' && mems.length === 1
        scored['exact-fact'] = {
          eligible: gold.exactValue !== undefined,
          status: r?.status ?? null,
          ids,
          emittedValue: single ? values[0] : null,
          exactCorrect: gold.exactValue === undefined ? null : (single && values[0] === gold.exactValue),
          unmapped,
        }
      }
      const rules = row.arms['exact-rules']
      if (rules && !rules.error) {
        const r = rules.result
        const matched = Array.isArray(r?.rules) ? r.rules.filter(x => x.recordKey === req.key) : []
        const single = matched.length === 1
        const allowed = allowedProjectSet('exact-rules', req)
        const unmapped = []
        for (const m of matched) {
          const fid = sqliteToFixture.get(String(m.id))
          if (fid == null) unmapped.push(String(m.id))
          const meta = fid ? fixtureMeta.get(fid) : null
          if (meta && !allowed.has(meta.project)) scored.leakage.push({ arm: 'exact-rules', id: fid ?? m.id, actualProject: meta.project })
        }
        scored['exact-rules'] = {
          eligible: gold.exactValue !== undefined,
          count: r?.count ?? null,
          matchedCount: matched.length,
          scopeResolution: r?.scopeResolution ?? null,
          emittedValue: single ? matched[0].recordValue : null,
          emittedScope: single ? matched[0].scope : null,
          exactCorrect: gold.exactValue === undefined ? null : (single && matched[0].recordValue === gold.exactValue),
          unmapped,
        }
      }
      const evidence = row.arms.evidence
      if (evidence && !evidence.error) {
        const r = evidence.result
        const allowed = allowedProjectSet('evidence', req)
        const unmapped = []
        const collect = (list) => {
          const out = []
          for (const s of list) {
            const fid = sqliteToFixture.get(String(s.id))
            if (fid) {
              out.push(fid)
              const meta = fixtureMeta.get(fid)
              if (meta && !allowed.has(meta.project)) scored.leakage.push({ arm: 'evidence', id: fid, actualProject: meta.project })
            } else {
              unmapped.push(String(s.id))
            }
          }
          return out
        }
        const sup = collect(r?.supporting ?? [])
        const con = collect(r?.contradicting ?? [])
        const setEq = (a, b) => a.length === b.length && a.every(x => b.includes(x))
        scored.evidence = {
          supportingIds: sup,
          contradictingIds: con,
          supportCorrect: setEq(sup, gold.answerIds),
          contradictCorrect: setEq(con, gold.topicalIds),
          unmapped,
        }
      }
      const ck = row.arms.checkpoint
      if (ck && !ck.error) {
        const r = ck.result
        const match = r?.found === true && r?.revision === req.revision
        scored.checkpoint = {
          found: !!r?.found,
          revision: r?.revision ?? null,
          requested: req.revision,
          match,
          staleCorrect: gold.state === 'stale' ? (r?.found === true && r?.revision !== req.revision) : null,
        }
      }
      row.scored = scored
      rows.push(row)
    }

    const after = observeOn(observer)
    armed = false
    observer.close()
    observer = null

    const digestEqual = before.dataVersion === after.dataVersion && before.digest === after.digest

    // ---- aggregate metrics (deterministic subset excludes timing) ----
    const metrics = aggregate(rows, corpus, {
      seedEmbeddingCalls, totalQueryEmbedCalls, totalPayloadChars4, totalEstimatedTokens,
      embedCallsByArm, errorsByArm, emptyByArm, gatewayViolations,
      latencies, digest: { before, after, equal: digestEqual },
    })

    const valid = digestEqual && gatewayViolations === 0 && metrics.unmappedTotal === 0
    return { valid, rows, metrics, deterministic: metrics.deterministic, seedEmbeddingCalls, totalQueryEmbedCalls }
  } finally {
    try { observer?.close() } catch {}
    try { host.dispose() } finally { rmSync(root, { recursive: true, force: true }) }
  }
}

function keyed(sum, k) { const e = sum.get(k); if (e) return e; const v = {}; sum.set(k, v); return v }

function aggregate(rows, corpus, run) {
  const byDirKind = new Map() // direction|kind -> counters
  const negClass = new Map()  // state -> counters

  const bump = (m, k, fn) => { const v = keyed(m, k); fn(v); return v }
  let unmappedTotal = 0

  for (const r of rows) {
    const g = corpus.queries.find(q => q.id === r.id)?.gold ?? { answerIds: [], topicalIds: [] }
    const dk = `${r.direction}|${r.kind}`
    const dkC = bump(byDirKind, dk, v => { v.total ??= 0; v.total++ })

    if (r.scored.q0) {
      const q = r.scored.q0
      const c = dkC
      c.q0Total ??= 0; c.q0Total++
      if (q.recallAt5) c.q0Recall5 = (c.q0Recall5 ?? 0) + 1
      const top5 = q.ids.slice(0, 5)
      c.q0AnswerPrec5Num = (c.q0AnswerPrec5Num ?? 0) + top5.filter(id => g.answerIds.includes(id)).length
      c.q0AnswerPrec5Den = (c.q0AnswerPrec5Den ?? 0) + top5.length
      if (g.answerIds.length) {
        c.q0AnswerDen ??= 0; c.q0AnswerDen++
        if (top5.some(id => g.answerIds.includes(id))) c.q0AnswerRecall5 = (c.q0AnswerRecall5 ?? 0) + 1
        if (q.ids[0] != null && g.answerIds.includes(q.ids[0])) c.q0AnswerTop1 = (c.q0AnswerTop1 ?? 0) + 1
      }
      if (q.projection !== null) c.q0Projections = (c.q0Projections ?? 0) + 1
      if (q.projectionExact === true) c.q0ProjectionExact = (c.q0ProjectionExact ?? 0) + 1
      if (q.fallback) c.q0Fallback = (c.q0Fallback ?? 0) + 1
      if (q.truncated) c.q0Truncated = (c.q0Truncated ?? 0) + 1
    }
    const factArm = r.arms['exact-fact']
    if (factArm) {
      const c = dkC
      c.factTotal ??= 0; c.factTotal++
      c.factStatus ??= {}
      if (factArm.error) {
        c.factStatus.error = (c.factStatus.error ?? 0) + 1
      } else {
        const f = r.scored['exact-fact']
        c.factStatus[f?.status ?? 'error'] = (c.factStatus[f?.status ?? 'error'] ?? 0) + 1
        if (f?.emittedValue != null) c.factEmissions = (c.factEmissions ?? 0) + 1
      }
      if (g.exactValue !== undefined) {
        c.factExactDen ??= 0; c.factExactDen++
        if (r.scored['exact-fact']?.exactCorrect === true) c.factExact = (c.factExact ?? 0) + 1
      }
    }
    const rulesArm = r.arms['exact-rules']
    if (rulesArm) {
      const c = dkC
      c.rulesTotal ??= 0; c.rulesTotal++
      if (rulesArm.error) {
        c.rulesErrors = (c.rulesErrors ?? 0) + 1
      } else {
        const ru = r.scored['exact-rules']
        if (ru?.emittedValue != null) c.rulesEmissions = (c.rulesEmissions ?? 0) + 1
        if (r.state === 'stale' && ru?.emittedValue != null) c.staleRuleEmissions = (c.staleRuleEmissions ?? 0) + 1
      }
      if (g.exactValue !== undefined) {
        c.rulesExactDen ??= 0; c.rulesExactDen++
        if (r.scored['exact-rules']?.exactCorrect === true) c.rulesExact = (c.rulesExact ?? 0) + 1
      }
    }
    if (r.scored.evidence) {
      const e = r.scored.evidence
      const c = dkC
      c.evidenceTotal ??= 0; c.evidenceTotal++
      if (e.supportCorrect) c.evidenceSupport = (c.evidenceSupport ?? 0) + 1
      if (e.contradictCorrect) c.evidenceContradict = (c.evidenceContradict ?? 0) + 1
    }
    if (r.scored.checkpoint) {
      const ck = r.scored.checkpoint
      const c = dkC
      c.checkpointTotal ??= 0; c.checkpointTotal++
      if (ck.match) c.checkpointMatch = (c.checkpointMatch ?? 0) + 1
      if (ck.staleCorrect === true) c.checkpointStale = (c.checkpointStale ?? 0) + 1
    }

    // negative classes
    const n = bump(negClass, r.state, v => { v.total ??= 0; v.total++ })
    const q0scored = r.scored.q0
    const q0ids = q0scored?.ids ?? []
    if (r.state === 'unrelated') {
      const clean = q0scored != null && !q0scored.truncated && !q0scored.fallback
      if (clean && q0ids.length === 0) n.rejected = (n.rejected ?? 0) + 1
      if (q0ids.length > 0) n.returnedHits = (n.returnedHits ?? 0) + 1
    } else if (r.state === 'missing-attribute' || r.state === 'topical-no-answer') {
      if (q0ids.some(id => g.topicalIds.includes(id))) n.topicalReturned = (n.topicalReturned ?? 0) + 1
      if (r.scored['exact-fact']?.emittedValue != null || r.scored['exact-rules']?.emittedValue != null) n.authoritativeEmission = (n.authoritativeEmission ?? 0) + 1
      if (q0scored != null && q0scored.projection !== null) n.tentativeEmission = (n.tentativeEmission ?? 0) + 1
    } else if (r.state === 'conflict') {
      if (q0ids.some(id => g.topicalIds.includes(id))) n.conflictReturned = (n.conflictReturned ?? 0) + 1
      if (r.scored['exact-fact']?.status === 'conflict') n.factConflictDetected = (n.factConflictDetected ?? 0) + 1
      if (q0scored != null && q0scored.projection !== null) n.tentativeEmission = (n.tentativeEmission ?? 0) + 1
    } else if (r.state === 'stale') {
      if (q0ids.some(id => g.topicalIds.includes(id))) n.staleReturned = (n.staleReturned ?? 0) + 1
      if (r.scored['exact-rules']?.emittedValue != null) n.staleAuthoritativeEmission = (n.staleAuthoritativeEmission ?? 0) + 1
    }

    // leakage + unmapped result IDs (never silently dropped as "no hit")
    if (r.scored.leakage.length) n.leakage = (n.leakage ?? 0) + r.scored.leakage.length
    for (const arm of ['q0', 'exact-fact', 'exact-rules', 'evidence']) {
      unmappedTotal += r.scored[arm]?.unmapped?.length ?? 0
    }
  }

  // roll per-direction/kind cells up into per-direction and per-kind summaries
  const merge = (t, v) => {
    for (const [ck, cv] of Object.entries(v)) {
      if (typeof cv === 'number') t[ck] = (t[ck] ?? 0) + cv
      else if (cv && typeof cv === 'object' && !Array.isArray(cv)) {
        t[ck] ??= {}
        for (const [k2, v2] of Object.entries(cv)) t[ck][k2] = (t[ck][k2] ?? 0) + v2
      }
    }
  }
  const rollup = (idx) => {
    const out = new Map()
    for (const [dk, v] of byDirKind) {
      const key = dk.split('|')[idx]
      const t = out.get(key) ?? {}
      merge(t, v)
      out.set(key, t)
    }
    return [...out.entries()].map(([key, v]) => ({ key, ...v }))
  }
  const byDirection = rollup(0)
  const byKind = rollup(1)

  const leakageTotal = rows.reduce((s, r) => s + r.scored.leakage.length, 0)

  const deterministic = {
    byDirKind: Object.fromEntries([...byDirKind.entries()].map(([k, v]) => [k, { ...v }])),
    byDirection,
    byKind,
    negativeClasses: Object.fromEntries([...negClass.entries()].map(([k, v]) => [k, { ...v }])),
    leakageTotal,
    unmappedTotal,
    gatewayViolations: run.gatewayViolations,
    digestEqual: run.digest.equal,
    seedEmbeddingCalls: run.seedEmbeddingCalls,
    totalQueryEmbedCalls: run.totalQueryEmbedCalls,
    embeddingCalls: { seed: run.seedEmbeddingCalls, byArm: run.embedCallsByArm, totalQuery: run.totalQueryEmbedCalls },
    errorsByArm: run.errorsByArm,
    emptyByArm: run.emptyByArm,
    payloadChars4: run.totalPayloadChars4,
    estimatedTokens: run.totalEstimatedTokens,
  }

  return {
    rows,
    byDirKind: Object.fromEntries(byDirKind),
    byDirection,
    byKind,
    negativeClasses: Object.fromEntries(negClass),
    leakageTotal,
    unmappedTotal,
    gatewayViolations: run.gatewayViolations,
    digest: run.digest,
    seedEmbeddingCalls: run.seedEmbeddingCalls,
    totalQueryEmbedCalls: run.totalQueryEmbedCalls,
    embeddingCalls: { seed: run.seedEmbeddingCalls, byArm: run.embedCallsByArm, totalQuery: run.totalQueryEmbedCalls },
    errorsByArm: run.errorsByArm,
    emptyByArm: run.emptyByArm,
    totalPayloadChars4: run.totalPayloadChars4,
    totalEstimatedTokens: run.totalEstimatedTokens,
    latency: {
      q0: { p50: p50(run.latencies.q0), p95: p95(run.latencies.q0), n: run.latencies.q0.length },
      'exact-fact': { p50: p50(run.latencies['exact-fact']), p95: p95(run.latencies['exact-fact']), n: run.latencies['exact-fact'].length },
      'exact-rules': { p50: p50(run.latencies['exact-rules']), p95: p95(run.latencies['exact-rules']), n: run.latencies['exact-rules'].length },
      evidence: { p50: p50(run.latencies.evidence), p95: p95(run.latencies.evidence), n: run.latencies.evidence.length },
      checkpoint: { p50: p50(run.latencies.checkpoint), p95: p95(run.latencies.checkpoint), n: run.latencies.checkpoint.length },
    },
    deterministic,
  }
}

// ---------- freeze / manifest ----------
export function frozenAllowlist() { return FROZEN_FILES.map(f => join(EVAL_DIR, f)) }

export function computeManifest({ baseline } = {}) {
  const corpusPath = join(EVAL_DIR, CORPUS)
  const protocolPath = join(EVAL_DIR, PROTOCOL)
  const runnerPath = join(EVAL_DIR, RUNNER)
  const depPath = join(EVAL_DIR, DEP)
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8'))
  const validation = validateCorpus(corpus)
  if (!validation.ok) throw new Error('corpus fails structural validation: ' + validation.errors.slice(0, 5).join('; '))
  const seedOrder = seedOrderFor(corpus)
  return {
    schema: 1,
    createdAt: new Date().toISOString(),
    baseline: baseline ?? null,
    files: {
      corpus: { path: CORPUS, sha256: sha256File(corpusPath) },
      protocol: { path: PROTOCOL, sha256: sha256File(protocolPath) },
      runner: { path: RUNNER, sha256: sha256File(runnerPath) },
      dependency: { path: DEP, sha256: sha256File(depPath) },
    },
    seedOrder,
    seedOrderSha256: sha256(JSON.stringify(seedOrder)),
    embedding: { mode: 'deterministic', model: 'deterministic-v1', dimensions: 64, source: 'eval-bilingual deterministicEmbed (NFKC char-trigram + word, unit-normalized)' },
    noPosthoc: {
      allowlist: FROZEN_FILES,
      gate: 'score verifies: (1) manifest file hashes match; (2) no mem-answer-01* file exists under dsh-memory/eval outside this allowlist; (3) --opt-in=yes is explicit.',
    },
    corpusQueryCount: (corpus.queries ?? []).length,
    corpusRecordCount: (corpus.records ?? []).length,
    corpusCheckpointCount: (corpus.checkpoints ?? []).length,
  }
}

async function verifyManifest(manifest, { optIn }) {
  const problems = []
  for (const f of Object.values(manifest.files ?? {})) {
    const p = join(EVAL_DIR, f.path)
    if (!existsSync(p)) problems.push('missing frozen file: ' + f.path)
    else if (sha256File(p) !== f.sha256) problems.push('hash mismatch: ' + f.path)
  }
  // no-posthoc gate: no unexpected mem-answer-01* files
  const actual = new Set()
  for (const name of FROZEN_FILES) actual.add(name)
  const extra = []
  for (const name of readdirSync(EVAL_DIR)) {
    if (name.startsWith('mem-answer-01') && !actual.has(name)) extra.push(name)
  }
  if (extra.length) problems.push('unexpected mem-answer-01* file(s): ' + extra.join(', '))
  if (optIn !== true) problems.push('--opt-in=yes is required to score the prospective corpus')
  return problems
}

// ---------- tiny disjoint mechanics fixture (never the prospective corpus) ----------
export function tinyFixture() {
  const records = [
    { id: 't-fact', language: 'en', project: 'alpha', content: 'The workshop keeps the spare key on the north hook.', record: { kind: 'fact', key: 'ws.spare_key', value: 'north hook', entities: ['place:ws'] } },
    { id: 't-rule', language: 'en', project: 'alpha', content: 'Workshop rule: wipe tools on Friday.', record: { kind: 'directive', key: 'ws.cleanup', value: 'wipe tools on Friday' } },
    { id: 't-exp', language: 'en', project: 'alpha', content: 'A chisel slipped when the bench was wet.', record: { kind: 'experience', entities: ['tool:chisel'] } },
    { id: 't-summary', language: 'en', project: 'alpha', content: 'Keep the bench dry.', record: { kind: 'summary', sources: [{ id: 't-exp', relation: 'supports' }] } },
    { id: 't-stale', language: 'en', project: 'alpha', content: 'Parts used to be ordered Mondays.', record: { kind: 'directive', key: 'ws.order', value: 'Mondays', effective: { from: '2023-01-01T00:00:00.000Z', to: '2024-01-01T00:00:00.000Z' } } },
    { id: 'g-fact', language: 'en', project: 'global', content: 'The global guidance sets the gap to two fingers.', record: { kind: 'fact', key: 'ws.gap', value: 'two fingers' } },
    { id: 'g-rule', language: 'en', project: 'global', content: 'Global rule: clean up after the workshop.', record: { kind: 'directive', key: 'ws.cleanup_global', value: 'global cleanup rule' } },
    { id: 'g-src', language: 'en', project: 'global', content: 'The shared manual specifies a two-millimeter tolerance.', record: { kind: 'fact', key: 'ws.tolerance', value: 'two millimeters' } },
    { id: 't-summary-g', language: 'en', project: 'alpha', content: 'Keep the bench dry and honor the shared tolerance.', record: { kind: 'summary', sources: [{ id: 't-exp', relation: 'supports' }, { id: 'g-src', relation: 'supports' }] } },
  ]
  const checkpoints = [{ id: 't-ck', project: 'alpha', workflow: 'safety-check', revision: 2, completed: ['inspect'], pending: ['replace'] }]
  const queries = [
    { id: 't-q1', direction: 'en-to-en', kind: 'fact', request: { query: 'Where is the spare key?', project: 'alpha', scope: 'project', intent: 'fact', key: 'ws.spare_key' }, gold: { state: 'answer', answerIds: ['t-fact'], topicalIds: [], exactValue: 'north hook' } },
    { id: 't-q2', direction: 'en-to-en', kind: 'directive', request: { query: 'What is the cleanup rule?', project: 'alpha', scope: 'project', intent: 'rules', key: 'ws.cleanup' }, gold: { state: 'answer', answerIds: ['t-rule'], topicalIds: [], exactValue: 'wipe tools on Friday' } },
    { id: 't-q3', direction: 'en-to-en', kind: 'experience', request: { query: 'What slipped on a wet bench?', project: 'alpha', scope: 'project', intent: 'recall', kind: 'experience', entity: 'tool:chisel' }, gold: { state: 'answer', answerIds: ['t-exp'], topicalIds: [] } },
    { id: 't-q4', direction: 'en-to-en', kind: 'summary', request: { query: 'Which records support the bench summary?', project: 'alpha', intent: 'evidence', id: 't-summary' }, gold: { state: 'answer', answerIds: ['t-exp'], topicalIds: [] } },
    { id: 't-q5', direction: 'en-to-en', kind: 'checkpoint', request: { query: 'What progress is recorded at revision 2?', project: 'alpha', intent: 'checkpoint', workflow: 'safety-check', revision: 2 }, gold: { state: 'answer', answerIds: ['t-ck'], topicalIds: [] } },
    { id: 't-q6', direction: 'en-to-en', kind: 'directive', request: { query: 'When are parts ordered now?', project: 'alpha', scope: 'project', intent: 'rules', key: 'ws.order' }, gold: { state: 'stale', answerIds: [], topicalIds: ['t-stale'] } },
    { id: 't-q7', direction: 'en-to-en', kind: 'legacy', request: { query: 'How do you tune a viola bridge?', project: 'alpha', scope: 'project', intent: 'recall' }, gold: { state: 'unrelated', answerIds: [], topicalIds: [] } },
    { id: 't-q8', direction: 'en-to-en', kind: 'fact', request: { query: 'What gap does global guidance set?', project: 'alpha', scope: 'global', intent: 'fact', key: 'ws.gap' }, gold: { state: 'answer', answerIds: ['g-fact'], topicalIds: [], exactValue: 'two fingers' } },
    { id: 't-q9', direction: 'en-to-en', kind: 'directive', request: { query: 'What is the global cleanup rule?', project: 'alpha', scope: 'project', intent: 'rules', key: 'ws.cleanup_global' }, gold: { state: 'answer', answerIds: ['g-rule'], topicalIds: [], exactValue: 'global cleanup rule' } },
    { id: 't-q10', direction: 'en-to-en', kind: 'summary', request: { query: 'Which records are cited for the shared-tolerance summary?', project: 'alpha', intent: 'evidence', id: 't-summary-g' }, gold: { state: 'answer', answerIds: ['t-exp', 'g-src'], topicalIds: [] } },
    { id: 't-q11', direction: 'en-to-en', kind: 'fact', request: { query: 'What tolerance does the shared manual specify?', project: 'alpha', intent: 'recall' }, gold: { state: 'answer', answerIds: ['g-src'], topicalIds: [] } },
    // Forced-empty unrelated probe (no trigram/word overlap with any record) so
    // the clean-rejection path (no error/truncation/fallback, zero returned ids)
    // is exercised alongside t-q7's realistic false-return path.
    { id: 't-q12', direction: 'en-to-en', kind: 'legacy', request: { query: 'qqqq xxxx yyyy', project: 'alpha', scope: 'project', intent: 'recall' }, gold: { state: 'unrelated', answerIds: [], topicalIds: [] } },
  ]
  return { version: 1, records, checkpoints, queries }
}

// ---------- CLI ----------
async function cli() {
  const argv = process.argv.slice(2)
  const mode = argv[0]
  const optIn = argv.includes('--opt-in=yes')
  const baseline = (() => {
    try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: resolve(EVAL_DIR, '..', '..'), encoding: 'utf8' }).trim() } catch { return null }
  })()

  if (mode === 'freeze') {
    const manifest = computeManifest({ baseline })
    writeFileSync(join(EVAL_DIR, MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
    console.log('MEM-ANSWER-01 freeze written:', MANIFEST)
    console.log('  baseline:', manifest.baseline)
    console.log('  corpus:', manifest.files.corpus.sha256)
    console.log('  protocol:', manifest.files.protocol.sha256)
    console.log('  runner:', manifest.files.runner.sha256)
    console.log('  seedOrder:', manifest.seedOrderSha256)
    console.log('  corpus queries/records/checkpoints:', manifest.corpusQueryCount, manifest.corpusRecordCount, manifest.corpusCheckpointCount)
    console.log('  structural validation: PASS (prospective corpus NOT queried or scored)')
    return
  }

  if (mode === 'score') {
    if (!existsSync(join(EVAL_DIR, MANIFEST))) throw new Error('no manifest; run freeze first')
    const manifest = JSON.parse(readFileSync(join(EVAL_DIR, MANIFEST), 'utf8'))
    const problems = await verifyManifest(manifest, { optIn })
    if (problems.length) {
      console.error('SCORE BLOCKED:')
      for (const p of problems) console.error('  - ' + p)
      process.exitCode = 2
      return
    }
    const corpus = JSON.parse(readFileSync(join(EVAL_DIR, CORPUS), 'utf8'))
    const r1 = await runEvaluation(corpus, { label: 'run1' })
    const r2 = await runEvaluation(corpus, { label: 'run2' })
    const reproducible = JSON.stringify(r1.deterministic) === JSON.stringify(r2.deterministic)
    console.log(JSON.stringify({ reproducible, run1: r1.metrics, run2: r2.metrics }, null, 2))
    if (!reproducible || !r1.valid || !r2.valid) process.exitCode = 1
    return
  }

  if (mode === 'selftest') {
    const r = await runEvaluation(tinyFixture(), { label: 'selftest' })
    const m = r.metrics
    console.log('MEM-ANSWER-01 selftest (tiny disjoint fixture)')
    console.log('  digestEqual:', m.digest.equal, ' gatewayViolations:', m.gatewayViolations, ' unmappedTotal:', m.unmappedTotal)
    console.log('  leakageTotal:', m.leakageTotal)
    console.log('  seedEmbeddingCalls:', m.seedEmbeddingCalls, ' queryEmbedCalls:', m.totalQueryEmbedCalls, ' byArm:', JSON.stringify(m.embeddingCalls.byArm))
    console.log('  exact-fact exact den/correct:', m.byDirKind['en-to-en|fact']?.factExactDen, m.byDirKind['en-to-en|fact']?.factExact)
    console.log('  exact-rules exact den/correct:', m.byDirKind['en-to-en|directive']?.rulesExactDen, m.byDirKind['en-to-en|directive']?.rulesExact)
    console.log('  evidence support correct:', m.byDirKind['en-to-en|summary']?.evidenceSupport, '/', m.byDirKind['en-to-en|summary']?.evidenceTotal)
    console.log('  checkpoint match:', m.byDirKind['en-to-en|checkpoint']?.checkpointMatch, '/', m.byDirKind['en-to-en|checkpoint']?.checkpointTotal)
    console.log('  stale rule emissions:', m.byDirKind['en-to-en|directive']?.staleRuleEmissions)
    console.log('  unrelated rejected:', m.negativeClasses.unrelated?.rejected, '/', m.negativeClasses.unrelated?.total)
    if (!m.digest.equal || m.leakageTotal !== 0 || m.unmappedTotal !== 0 || m.gatewayViolations !== 0) process.exitCode = 1
    return
  }

  throw new Error('usage: mem-answer-01.mjs <freeze|score|selftest>')
}

if (import.meta.main) cli().then(() => {}, (e) => { console.error(e); process.exitCode = 1 })
