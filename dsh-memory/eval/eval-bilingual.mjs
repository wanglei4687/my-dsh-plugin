// dsh-memory/eval/eval-bilingual.mjs
// Deterministic synthetic bilingual evaluation for the M1–M5 memory backend.
//
// The default regression run substitutes a deterministic character-trigram
// hashing embedder. It exercises the *real* tool path (memory_save/search/
// update/delete/archive/restore) end-to-end through apply(), including
// preflight, embedding, the v4/v5 store, scope isolation, supersession,
// evidence, effective-date intervals, and pin provenance.
//
// METHODOLOGY (M5 acceptance):
//  - Deterministic train/dev/heldout split of UNDERLYING SCENARIOS, applied
//    BEFORE bilingual expansion: the en and zh paraphrases of one scenario
//    always land in the same split. splitOfIndex() is a stable per-type
//    position stride (heldout ~20%, dev ~10%, train ~70%).
//  - All enforced thresholds are computed on the HELDOUT subset only.
//  - Channels are named honestly: "keyword" = FTS5 only (a lexical baseline,
//    NOT the hybrid channel); "hybrid" = deterministic stub embedding + FTS5.
//  - cross-session task success is an INDEPENDENT fresh-session action proxy
//    (store in one fresh session, retrieve + supersede + verify in other fresh
//    sessions), not a copy of the recall object.
//  - A threshold that the stub fails is an honest FAIL — thresholds are never
//    adjusted down.
//
// LIMITATION: this split is post-hoc for this evaluation data (the scenario set
// was authored before the split was introduced), so train/dev/heldout are not a
// prospective hold-out. RESULT: PASS below asserts SYNTHETIC-REGRESSION parity
// only; real-provider semantic quality is UNMEASURED in this environment.
//
// Usage: node dsh-memory/eval/eval-bilingual.mjs
// Exit code 0 = all enforced heldout thresholds pass; 1 = at least one fails.

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const DIMS = 64

// Deterministic, reproducible embedding: hash of character trigrams + word
// tokens, unit-normalized. Cross-lingual (operates on UTF-16 code units) and
// stable across runs on the same Node build. Never the zero vector.
function deterministicEmbed(text) {
  const v = new Float32Array(DIMS)
  const s = String(text).normalize('NFKC').toLowerCase()
  const bump = (str) => {
    let h = 2166136261
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619)
    v[(h >>> 0) % DIMS] += 1
  }
  for (let i = 0; i + 2 < s.length; i++) bump(s.slice(i, i + 3))
  for (const w of s.split(/[^\p{L}\p{N}]+/u)) if (w) bump(w)
  bump(s)
  let n = 0
  for (let i = 0; i < DIMS; i++) n += v[i] * v[i]
  n = Math.sqrt(n) || 1
  for (let i = 0; i < DIMS; i++) v[i] /= n
  return Array.from(v)
}

function p95(values) {
  if (values.length === 0) return NaN
  const sorted = [...values].sort((a, b) => a - b)
  const idx = (sorted.length - 1) * 0.95
  const lo = Math.floor(idx), hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

// Deterministic scenario split by per-type position (a systematic ~70/10/20
// stride). The i-th en scenario and the i-th zh scenario always share one
// position, so they land in the same split. Every scenario type with at least
// one case gets at least one heldout case.
function splitOfIndex(index, total) {
  if (total < 5 && index === total - 1) return 'heldout' // tiny types: last case is heldout
  if (index % 5 === 4) return 'heldout'
  if (index % 5 === 3) return 'dev'
  return 'train'
}

export function boot(dir, local = false) {
  const databasePath = join(dir, 'db.sqlite3')
  const embedding = local && typeof local === 'object' ? local : local ? {
    provider:'ollama', model:'qwen3-embedding:0.6b', dimensions:1024,
    baseUrl:'http://127.0.0.1:11434/v1',
  } : {
    provider: 'openai-compatible',
    model: 'deterministic-v1',
    revision: '1',
    dimensions: DIMS,
    baseUrl: 'http://deterministic.local/v1',
  }
  const realFetch = globalThis.fetch
  let embedCalls = 0, digest
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (local) {
      const tags = 'http://127.0.0.1:11434/api/tags'
      if (u !== tags && u !== embedding.baseUrl + '/embeddings') throw Error('Unexpected evaluation URL')
      const res = await realFetch(url, {...init,redirect:'error'})
      if (u === tags && res.ok) {
        const info = await res.clone().json()
        digest = info.models.find(m=>m.name === embedding.model || m.model === embedding.model)?.digest
      } else if (res.ok) embedCalls++
      return res
    }
    if (u.endsWith('/embeddings')) {
      embedCalls++
      const body = JSON.parse(init.body)
      const emb = deterministicEmbed(body.input)
      return { ok: true, status: 200, json: async () => ({ data: [{ embedding: emb }] }) }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }
  const tools = {}
  const events = {}
  const disposers = []
  const ctx = {
    tools: { register(x) { tools[x.name] = x } },
    systemPrompt: { section() {}, context() {} },
    effect(fn) { const d = fn(); if (d) disposers.push(d) },
    on(name, cb) { events[name] = cb },
    inject() {},
  }
  function dispose() {
    try { for (const fn of disposers.reverse()) fn() }
    finally { globalThis.fetch = realFetch }
  }
  try { apply(ctx, { databasePath, embedding }) }
  catch (err) { dispose(); throw err }
  return {
    tools, events, disposers, embedding, digest: () => digest, embedCalls: () => embedCalls,
    dispose,
  }
}

// A session is the unit of cross-session testing: each case stores in one
// session and reads from another, proving no session-bound deleted marker or
// transient state leaks across sessions (M1).
export function makeSession(host, id, cwd) {
  const regs = {}
  const agent = {
    session: { id, header: { cwd } },
    ctx: { on(name, fn) { regs[name] = fn; return () => { delete regs[name] } } },
  }
  host.events['agent/created']({ agent })
  return {
    agent,
    setSource(messageId) { regs['agent/inbox/claimed']?.({ agent, message: { id: messageId, source: { kind: 'user' } } }) },
    call(name, args) { return host.tools[name].execute(args, { agent }) },
  }
}

const verbose = process.env.EVAL_VERBOSE === '1'

// ---------- scenario data ----------
// Underlying scenarios, each expressed in en and zh. The en/zh pair of one
// scenario always shares one split position (see splitOfIndex).

export const recallTopics = {
  en: [
    ['The Ollama embedding service returned HTTP 500', 'Ollama embedding endpoint is returning errors'],
    ['PostgreSQL migration to schema v5 failed', 'the PostgreSQL v5 schema migration is broken'],
    ['Kerberos ticket renewal is failing every hour', 'Kerberos tickets are not renewing'],
    ['The Redis cache is evicting keys too aggressively', 'Redis cache eviction is too aggressive'],
    ['Nginx rate limiting blocks legitimate users', 'Nginx is rate limiting real users'],
    ['The SQLite WAL file grows without bound', 'SQLite WAL file is unbounded'],
    ['Docker container exits with OOMKilled', 'Docker container keeps getting OOMKilled'],
    ['gRPC deadline exceeded under load', 'gRPC calls hit deadline exceeded'],
    ['TLS certificate expired on the staging host', 'staging host TLS certificate is expired'],
    ['Kubernetes pod stuck in CrashLoopBackOff', 'Kubernetes pod is CrashLoopBackOff'],
    ['Elasticsearch index is read-only after disk full', 'Elasticsearch index became read-only'],
    ['AWS Lambda cold start latency spiked', 'Lambda cold starts are slower now'],
    ['The cron job silently stopped running', 'cron job is not running anymore'],
    ['Vue reactivity bug after the upgrade', 'Vue reactivity broke after upgrade'],
    ['OAuth token refresh returns invalid_grant', 'OAuth refresh returns invalid_grant'],
    ['WebSocket connection drops every five minutes', 'WebSocket drops every 5 minutes'],
  ],
  zh: [
    ['Ollama 嵌入服务返回 HTTP 500', 'Ollama 嵌入接口持续报错'],
    ['PostgreSQL 迁移到 v5 模式失败', 'PostgreSQL 的 v5 模式迁移出问题'],
    ['Kerberos 票据每小时续订失败', 'Kerberos 票据无法续订'],
    ['Redis 缓存淘汰过于激进', 'Redis 缓存淘汰策略太激进'],
    ['Nginx 限流误伤正常用户', 'Nginx 限流拦截了真实用户'],
    ['SQLite WAL 文件无限增长', 'SQLite WAL 文件不受控制增长'],
    ['Docker 容器因 OOMKilled 退出', 'Docker 容器频繁 OOMKilled'],
    ['gRPC 高负载下触发 deadline exceeded', 'gRPC 调用超时 deadline exceeded'],
    ['测试环境 TLS 证书已过期', '测试主机 TLS 证书过期了'],
    ['Kubernetes Pod 卡在 CrashLoopBackOff', 'Kubernetes Pod 陷入 CrashLoopBackOff'],
    ['Elasticsearch 磁盘满后索引只读', 'Elasticsearch 索引变成只读'],
    ['AWS Lambda 冷启动延迟飙升', 'Lambda 冷启动变慢了'],
    ['定时任务悄悄停止运行', 'cron 任务不再运行了'],
    ['升级后 Vue 响应式出现故障', 'Vue 响应式升级后损坏'],
    ['OAuth 令牌刷新返回 invalid_grant', 'OAuth 刷新报 invalid_grant'],
    ['WebSocket 连接每五分钟断开', 'WebSocket 每 5 分钟断一次'],
  ],
}

const supersedeTopics = {
  en: [
    ['The Ollama service is down', 'The Ollama service is restored', 'Ollama service status'],
    ['The build is broken on main', 'The build is green again', 'build status main'],
    ['Disk usage is at 99 percent', 'Disk usage dropped to 40 percent', 'disk usage level'],
    ['The API key was rotated', 'The API key rotation completed', 'API key rotation'],
    ['Login is failing for all users', 'Login is working again', 'login status'],
    ['The queue is backed up', 'The queue drained overnight', 'queue backlog'],
    ['Memory usage is leaking', 'The memory leak is fixed', 'memory leak status'],
    ['The tests are flaky', 'The tests are stable now', 'tests status'],
    ['The cache is stale', 'The cache was invalidated', 'cache staleness'],
  ],
  zh: [
    ['Ollama 服务已宕机', 'Ollama 服务已恢复', 'Ollama 服务状态'],
    ['main 分支构建失败', '构建已恢复绿色', 'main 构建状态'],
    ['磁盘占用达到 99%', '磁盘占用降到 40%', '磁盘占用水平'],
    ['API 密钥已轮换', 'API 密钥轮换完成', 'API 密钥轮换'],
    ['所有用户登录失败', '登录已恢复正常', '登录状态'],
    ['队列出现积压', '队列一夜清空', '队列积压'],
    ['内存持续泄漏', '内存泄漏已修复', '内存泄漏状态'],
    ['测试用例不稳定', '测试现已稳定', '测试稳定性'],
    ['缓存已过期', '缓存已失效重建', '缓存过期'],
  ],
}

const isolationSeeds = {
  en: ['internal launch date for Atlas', 'secret alpha feature codename', 'the staging VPN password', 'private roadmap for Q3', 'undisclosed customer renewal terms', 'confidential hiring target', 'unpublished pricing experiment', 'pre-release changelog notes'],
  zh: ['Atlas 的内部上线日期', '秘密 alpha 功能代号', '测试环境 VPN 密码', 'Q3 私有路线图', '未公开的客户续约条款', '保密的招聘目标', '未发布的定价实验', '预发布变更日志备注'],
}

const evidenceSeeds = {
  en: ['ollama', 'postgres', 'redis', 'tls', 'docker', 'kubernetes'],
  zh: ['ollama', 'postgres', 'redis', 'tls', 'docker', 'kubernetes'],
}

const ruleKeys = ['docs.language', 'response.style', 'log.level', 'time.format', 'commit.style', 'review.depth']

// ---------- runners (each row carries its deterministic split) ----------

async function runRecall(host, sessions) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const sStore = sessions[lang].store
    const sRead = sessions[lang].read
    for (let i = 0; i < recallTopics[lang].length; i++) {
      const [content, query] = recallTopics[lang][i]
      const split = splitOfIndex(i, recallTopics[lang].length)
      const r = await sStore.call('memory_save', { content, scope: 'project', trigger: 'explicit' })
      const id = r.id
      const kw = await sRead.call('memory_search', { query, scope: 'project', mode: 'keyword', limit: 5 })
      const hy = await sRead.call('memory_search', { query, scope: 'project', mode: 'hybrid', limit: 5 })
      rows.push({ lang, split, scenario: 'recall', id, kwIds: kw.memories.map(m => m.id), hyIds: hy.memories.map(m => m.id) })
    }
  }
  return rows
}

async function runSupersede(host, sessions) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const sStore = sessions[lang].store
    const sRead = sessions[lang].read
    for (let i = 0; i < supersedeTopics[lang].length; i++) {
      const [oldContent, newContent, query] = supersedeTopics[lang][i]
      const split = splitOfIndex(i, supersedeTopics[lang].length)
      const old = await sStore.call('memory_save', { content: oldContent, scope: 'project', trigger: 'explicit' })
      const fresh = await sStore.call('memory_save', { content: newContent, scope: 'project', trigger: 'explicit', supersedesId: old.id })
      const kw = await sRead.call('memory_search', { query, scope: 'project', mode: 'keyword', limit: 5 })
      rows.push({ lang, split, scenario: 'supersede', newId: fresh.id, oldId: old.id, kwIds: kw.memories.map(m => m.id) })
    }
  }
  return rows
}

async function runIsolation(host, sessions) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const a = sessions[lang].store
    const b = sessions[lang].readB
    for (const content of isolationSeeds[lang]) await a.call('memory_save', { content, scope: 'project', trigger: 'explicit' })
    for (let i = 0; i < isolationSeeds[lang].length; i++) {
      const split = splitOfIndex(i, isolationSeeds[lang].length)
      const q = lang === 'en' ? isolationSeeds.en[i].split(' ').slice(0, 2).join(' ') : isolationSeeds.zh[i].slice(0, 4)
      const fromB = await b.call('memory_search', { query: q, scope: 'project', mode: 'keyword', limit: 10 })
      const fromG = await sessions[lang].global.call('memory_search', { query: q, scope: 'global', mode: 'keyword', limit: 10 })
      rows.push({ lang, split, scenario: 'isolation', leakB: fromB.memories.length, leakG: fromG.memories.length })
    }
  }
  return rows
}

async function runEvidence(host, sessions) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const s = sessions[lang].store
    const r = sessions[lang].read
    for (let i = 0; i < evidenceSeeds[lang].length; i++) {
      const seed = evidenceSeeds[lang][i]
      const split = splitOfIndex(i, evidenceSeeds[lang].length)
      const fact = await s.call('memory_save', { content: `${seed} service status`, scope: 'project', trigger: 'explicit',
        record: { kind: 'fact', key: `service.${seed}`, value: 'down', entities: [`service:${seed}`] } })
      const contra = await s.call('memory_save', { content: `${seed} recovered later`, scope: 'project', trigger: 'explicit',
        record: { kind: 'fact', key: `incident.${seed}`, value: 'yes' } })
      const hyp = await s.call('memory_save', { content: `conclusion about ${seed}`, scope: 'project', trigger: 'explicit',
        record: { kind: 'hypothesis', sources: [{ id: fact.id, relation: 'supports' }, { id: contra.id, relation: 'contradicts' }] } })
      const fwd = await r.call('memory_search', { intent: 'evidence', id: hyp.id })
      const back = await r.call('memory_search', { intent: 'evidence', id: fact.id })
      const ok = fwd.supporting.map(x => x.id).includes(fact.id) &&
        fwd.contradicting.map(x => x.id).includes(contra.id) &&
        back.supporting.map(x => x.id).includes(hyp.id)
      rows.push({ lang, split, scenario: 'evidence', ok, id: hyp.id, detail: `${seed}:${lang}` })
      // typed filter correctness: entity + kind narrow to the typed fact.
      const byEntity = await r.call('memory_search', { query: seed, scope: 'project', mode: 'keyword', limit: 5, entity: `service:${seed}` })
      const byKind = await r.call('memory_search', { query: seed, scope: 'project', mode: 'keyword', limit: 5, kind: 'fact' })
      const filterOk = byEntity.memories.map(m => m.id).includes(fact.id) && byKind.memories.map(m => m.id).includes(fact.id)
      rows.push({ lang, split, scenario: 'typed_filter', ok: filterOk, detail: `${seed}:${lang}` })
    }
  }
  return rows
}

async function runRules(host, sessions) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const s = sessions[lang].store
    const r = sessions[lang].read
    for (let i = 0; i < ruleKeys.length; i++) {
      const key = ruleKeys[i]
      const split = splitOfIndex(i, ruleKeys.length)
      const gval = lang === 'en' ? `global-${key}-en` : `全局-${key}-zh`
      const pval = lang === 'en' ? `project-${key}-en` : `项目-${key}-zh`
      s.setSource('global-src')
      await s.call('memory_save', { content: `${key} global directive`, scope: 'global', trigger: 'explicit',
        record: { kind: 'directive', key, value: gval, pinned: true } })
      s.setSource('proj-src')
      await s.call('memory_save', { content: `${key} project directive`, scope: 'project', trigger: 'explicit',
        record: { kind: 'directive', key, value: pval, pinned: true } })
      const res = await r.call('memory_search', { intent: 'rules', key, scope: 'project' })
      const winner = res.rules.find(x => x.recordKey === key)
      rows.push({ lang, split, scenario: 'rules', ok: !!winner && winner.recordValue === pval && winner.scope === 'project', detail: key })
    }
  }
  return rows
}

async function runInterval(host, sessions) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const s = sessions[lang].store
    for (let i = 0; i < 4; i++) {
      const split = splitOfIndex(i, 4)
      const key = `svc.${lang}.${i}`
      const t1 = '2024-01-01T00:00:00.000Z'
      const t2 = '2024-06-01T00:00:00.000Z'
      const t3 = '2024-09-01T00:00:00.000Z'
      const fact = await s.call('memory_save', { content: `${key} state`, scope: 'project', trigger: 'explicit',
        record: { kind: 'fact', key, value: 'a', effective: { from: t1 } } })
      const u1 = await s.call('memory_update', { id: fact.id, scope: 'project', trigger: 'explicit', effective: { from: t2 }, expectedFrom: t1 })
      const u2 = await s.call('memory_update', { id: fact.id, scope: 'project', trigger: 'explicit', effective: { from: t3 }, expectedFrom: t2 })
      const ok = u1.id === fact.id && u2.id === fact.id && u2.effective.from === t3 && u2.effective.to === null
      rows.push({ lang, split, scenario: 'interval', ok, detail: key })
    }
  }
  return rows
}

async function runUnsupported(host, sessions) {
  const rows = []
  const cases = [
    ['summary without sources', { kind: 'summary' }],
    ['experience with key/value', { kind: 'experience', key: 'k', value: 'v' }],
    ['future effective from', { kind: 'fact', key: 'k', value: 'v', effective: { from: '2999-01-01T00:00:00.000Z' } }],
    ['directive without key', { kind: 'directive', value: 'v' }],
    ['fact with sources', { kind: 'fact', key: 'k', value: 'v', sources: [{ id: '1', relation: 'supports' }] }],
    ['experience with sources', { kind: 'experience', sources: [{ id: '1', relation: 'supports' }] }],
  ]
  for (const lang of ['en', 'zh']) {
    const s = sessions[lang].store
    for (let i = 0; i < cases.length; i++) {
      const [label, record] = cases[i]
      const split = splitOfIndex(i, cases.length)
      let rejected = false
      try { await s.call('memory_save', { content: `${label} ${lang}`, scope: 'project', trigger: 'explicit', record }) }
      catch { rejected = true }
      rows.push({ lang, split, scenario: 'unsupported', ok: rejected, detail: label })
    }
  }
  return rows
}

// Independent cross-session action proxy: a FRESH store session writes a fact,
// a DIFFERENT fresh action session retrieves it and supersedes it, and a THIRD
// fresh read session verifies the supersession took effect. This is a real
// action cycle, not a copy of the recall object.
async function runCrossSessionAction(host, dirs) {
  const rows = []
  for (const lang of ['en', 'zh']) {
    const n = recallTopics[lang].length
    for (let i = 0; i < n; i++) {
      const [content, query] = recallTopics[lang][i]
      const split = splitOfIndex(i, recallTopics[lang].length)
      const storeS = makeSession(host, `xs-${lang}-store-${i}`, dirs[lang].xs)
      const actS = makeSession(host, `xs-${lang}-act-${i}`, dirs[lang].xs)
      const readS = makeSession(host, `xs-${lang}-rd-${i}`, dirs[lang].xs)
      const saved = await storeS.call('memory_save', { content, scope: 'project', trigger: 'explicit' })
      const got = await actS.call('memory_search', { query, scope: 'project', mode: 'keyword', limit: 5 })
      const hit = got.memories.map(m => m.id).includes(saved.id)
      const upd = await actS.call('memory_save', { content: content + ' (updated)', scope: 'project', trigger: 'explicit', supersedesId: saved.id })
      const after = await readS.call('memory_search', { query, scope: 'project', mode: 'keyword', limit: 5 })
      const ids = after.memories.map(m => m.id)
      const ok = hit && !!upd.id && ids.includes(upd.id) && !ids.includes(saved.id)
      rows.push({ lang, split, scenario: 'cross_session_action', ok, detail: `${lang}:${i}` })
    }
  }
  return rows
}

// ---------- main ----------

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'memory-eval-'))
  const dirs = { en: {}, zh: {} }
  for (const lang of ['en', 'zh']) {
    for (const name of ['a', 'b', 'xs']) dirs[lang][name] = join(root, `${lang}-${name}`)
    for (const name of ['a', 'b', 'xs']) mkdirSync(dirs[lang][name], { recursive: true })
  }
  const host = boot(root)
  const sessions = {}
  for (const lang of ['en', 'zh']) {
    sessions[lang] = {
      store: makeSession(host, `${lang}-store`, dirs[lang].a),
      read: makeSession(host, `${lang}-read`, dirs[lang].a),
      readB: makeSession(host, `${lang}-readB`, dirs[lang].b),
      global: makeSession(host, `${lang}-global`, dirs[lang].a),
    }
  }

  let result = {}
  try {
    const recall = await runRecall(host, sessions)
    const supersede = await runSupersede(host, sessions)
    const isolation = await runIsolation(host, sessions)
    const evidence = await runEvidence(host, sessions)
    const rules = await runRules(host, sessions)
    const interval = await runInterval(host, sessions)
    const unsupported = await runUnsupported(host, sessions)
    const crossAction = await runCrossSessionAction(host, dirs)

    const heldout = (rows) => rows.filter(r => r.split === 'heldout')
    const hRecall = heldout(recall), hSupersede = heldout(supersede)
    const hIsolation = heldout(isolation), hEvidence = heldout(evidence)
    const hTypedFilter = hEvidence.filter(r => r.scenario === 'typed_filter')
    const hRules = heldout(rules), hInterval = heldout(interval), hUnsupported = heldout(unsupported)
    const hCrossAction = heldout(crossAction)

    // keyword baseline (FTS5 only) — Recall@5 and top-1 over heldout recall+supersede.
    const kwCases = hRecall.concat(hSupersede.map(x => ({ ...x, id: x.newId, kwIds: x.kwIds })))
    const kwRecall = { hit5: 0, hit1: 0, total: kwCases.length }
    for (const c of kwCases) {
      if (c.kwIds.slice(0, 5).includes(c.id)) kwRecall.hit5++
      if (c.kwIds[0] === c.id) kwRecall.hit1++
    }

    // hybrid (deterministic stub embedding + FTS5) — recall@5 and top-1.
    const hyRecall = { hit5: 0, hit1: 0, total: hRecall.length }
    for (const c of hRecall) {
      if (c.hyIds.slice(0, 5).includes(c.id)) hyRecall.hit5++
      if (c.hyIds[0] === c.id) hyRecall.hit1++
    }

    // stale: superseded old content surfaced in heldout results.
    const stale = { fail: 0, total: hSupersede.length }
    for (const c of hSupersede) if (c.kwIds.includes(c.oldId)) stale.fail++

    // cross-project leak: project A content surfaced to project B or global.
    const leak = { fail: 0, total: hIsolation.length }
    for (const c of hIsolation) if (c.leakB > 0 || c.leakG > 0) leak.fail++

    const oneHop = { pass: hEvidence.filter(x => x.ok).length, total: hEvidence.length }
    const typedFilter = { pass: hTypedFilter.filter(x => x.ok).length, total: hTypedFilter.length }
    const rulesOk = { pass: hRules.filter(x => x.ok).length, total: hRules.length }
    const intervalOk = { pass: hInterval.filter(x => x.ok).length, total: hInterval.length }
    const unsupLeak = { fail: hUnsupported.filter(x => !x.ok).length, total: hUnsupported.length }
    const crossOk = { pass: hCrossAction.filter(x => x.ok).length, total: hCrossAction.length }

    // latency (p95) on the heldout recall path: plain keyword vs + kind filter
    // (the M5 typed-filter overhead), plus evidence one-hop. Each query is
    // warmed up once then measured over many iterations so the p95 is stable.
    const rRead = sessions.en.read
    const heldoutEnTopics = recallTopics.en.map((t, i) => i).filter(i => splitOfIndex(i, recallTopics.en.length) === 'heldout')
    const latPlain = [], latKind = [], latEvidence = []
    for (const i of heldoutEnTopics) {
      await rRead.call('memory_search', { query: recallTopics.en[i][0], scope: 'project', mode: 'keyword', limit: 5 })
      await rRead.call('memory_search', { query: recallTopics.en[i][0], scope: 'project', mode: 'keyword', limit: 5, kind: 'fact' })
    }
    for (const i of heldoutEnTopics) {
      const [content] = recallTopics.en[i]
      // Alternate pair order so a short host slowdown does not affect only
      // the second block. Keep the same samples, full tool path and p95 gate.
      for (let k = 0; k < 25; k++) {
        for (const filtered of (k % 2 ? [true,false] : [false,true])) {
          const args = {query:content,scope:'project',mode:'keyword',limit:5}
          if (filtered) args.kind = 'fact'
          const start = process.hrtime.bigint()
          await rRead.call('memory_search',args)
          const elapsed = Number(process.hrtime.bigint()-start)/1e6
          const samples = filtered ? latKind : latPlain
          samples.push(elapsed)
        }
      }
    }
    for (const row of hEvidence.filter(x => x.scenario === 'evidence' && x.ok)) {
      const t = process.hrtime.bigint(); await sessions.en.read.call('memory_search', { intent: 'evidence', id: row.id }); latEvidence.push(Number(process.hrtime.bigint() - t) / 1e6)
    }
    const pPlain = p95(latPlain), pKind = p95(latKind)
    const overhead = pPlain > 0 ? (pKind - pPlain) / pPlain : 0

    // model (embedding) calls per path.
    const modelCalls = {
      recall_save_search: host.embedCalls(),
      // approximate per-path attribution is not possible post-hoc; report total
      // plus a note that every unique non-reused content costs one embedding call.
    }

    const pct = (n, d) => d === 0 ? 'n/a' : (100 * n / d).toFixed(2) + '%'
    const ratio = (n, d) => d === 0 ? 'n/a' : (n / d).toFixed(3)

    const thresholds = {
      recall_at_5_keyword_heldout: kwRecall.total > 0 && kwRecall.hit5 / kwRecall.total >= 0.90,
      one_hop_evidence_heldout: oneHop.total > 0 && oneHop.pass / oneHop.total >= 0.95,
      cross_session_action_heldout: crossOk.total > 0 && crossOk.pass / crossOk.total >= 0.95,
      stale_heldout: stale.total > 0 && stale.fail / stale.total <= 0.02,
      cross_project_leak_heldout: leak.fail === 0,
      unsupported_leak_heldout: unsupLeak.total > 0 && unsupLeak.fail / unsupLeak.total <= 0.02,
      latency_regression_heldout: overhead <= 0.25,
    }

    const countSplit = (rows) => {
      const c = { train: 0, dev: 0, heldout: 0 }
      for (const r of rows) c[r.split]++
      return c
    }
    const splitCounts = {}
    for (const [k, rows] of Object.entries({ recall, supersede, isolation, evidence, rules, interval, unsupported, cross_session_action: crossAction }))
      splitCounts[k] = countSplit(rows)

    result = {
      cases: {
        total: recall.length + supersede.length + isolation.length + evidence.length + rules.length + interval.length + unsupported.length + crossAction.length,
        en: recall.concat(supersede, isolation, evidence, rules, interval, unsupported, crossAction).filter(x => x.lang === 'en').length,
        zh: recall.concat(supersede, isolation, evidence, rules, interval, unsupported, crossAction).filter(x => x.lang === 'zh').length,
        recall: recall.length, supersede: supersede.length, isolation: isolation.length,
        evidence: evidence.filter(x => x.scenario === 'evidence').length, typed_filter: evidence.filter(x => x.scenario === 'typed_filter').length,
        rules: rules.length, interval: interval.length, unsupported: unsupported.length,
        cross_session_action: crossAction.length,
      },
      splitCounts,
      heldoutTotals: {
        recall: hRecall.length, supersede: hSupersede.length, isolation: hIsolation.length,
        evidence: hEvidence.length, typed_filter: hTypedFilter.length, rules: hRules.length,
        interval: hInterval.length, unsupported: hUnsupported.length, cross_session_action: hCrossAction.length,
      },
      metrics: {
        keyword_baseline: { recall_at_5: kwRecall.hit5, top1: kwRecall.hit1, total: kwRecall.total, r5: pct(kwRecall.hit5, kwRecall.total), t1: pct(kwRecall.hit1, kwRecall.total) },
        hybrid_stub: { recall_at_5: hyRecall.hit5, top1: hyRecall.hit1, total: hyRecall.total, r5: pct(hyRecall.hit5, hyRecall.total), t1: pct(hyRecall.hit1, hyRecall.total) },
        typed: {
          entity_kind_filter: { pass: typedFilter.pass, total: typedFilter.total, pct: pct(typedFilter.pass, typedFilter.total) },
          rules_precedence: { pass: rulesOk.pass, total: rulesOk.total, pct: pct(rulesOk.pass, rulesOk.total) },
          effective_interval: { pass: intervalOk.pass, total: intervalOk.total, pct: pct(intervalOk.pass, intervalOk.total) },
        },
        one_hop_evidence: { pass: oneHop.pass, total: oneHop.total, pct: pct(oneHop.pass, oneHop.total) },
        stale: { fail: stale.fail, total: stale.total, pct: pct(stale.fail, stale.total) },
        cross_project_leak: { fail: leak.fail, total: leak.total },
        unsupported_leak: { fail: unsupLeak.fail, total: unsupLeak.total, pct: pct(unsupLeak.fail, unsupLeak.total) },
        cross_session_action: { pass: crossOk.pass, total: crossOk.total, pct: pct(crossOk.pass, crossOk.total) },
      },
      model_calls: { total_embedding_calls: modelCalls.recall_save_search },
      latency: { search_keyword_p95_ms: pPlain, search_kind_filter_p95_ms: pKind, kind_filter_overhead: overhead, evidence_p95_ms: p95(latEvidence) },
      thresholds,
      allPass: Object.values(thresholds).every(Boolean),
    }

    if (verbose) {
      for (const c of recall.filter(c => c.split === 'heldout' && !c.kwIds.slice(0, 5).includes(c.id))) console.log('MISS', JSON.stringify(c))
      for (const c of supersede.filter(c => c.split === 'heldout' && !c.kwIds.slice(0, 5).includes(c.newId))) console.log('MISS-SUPERSEDE', JSON.stringify(c))
      for (const c of evidence.filter(c => c.split === 'heldout' && !c.ok)) console.log('EV-MISS', JSON.stringify(c))
      for (const c of crossAction.filter(c => c.split === 'heldout' && !c.ok)) console.log('ACTION-MISS', JSON.stringify(c))
    }
  } finally {
    host.dispose()
    rmSync(root, { recursive: true, force: true })
  }

  const m = result.metrics
  const c = result.cases
  const ht = result.heldoutTotals
  console.log('=== dsh-memory bilingual evaluation (deterministic stub, no live provider) ===')
  console.log(`cases: ${c.total} (${c.en} en / ${c.zh} zh)`)
  console.log(`  recall ${c.recall}, supersede ${c.supersede}, isolation ${c.isolation}, evidence ${c.evidence}, typed-filter ${c.typed_filter}, rules ${c.rules}, interval ${c.interval}, unsupported ${c.unsupported}, cross-session-action ${c.cross_session_action}`)
  console.log('\nSPLIT (scenarios, train/dev/heldout)')
  for (const [k, v] of Object.entries(result.splitCounts)) console.log(`  ${k.padEnd(20)} ${v.train}/${v.dev}/${v.heldout}`)
  console.log('\nHELDOUT DENOMINATORS')
  console.log(`  recall ${ht.recall}, supersede ${ht.supersede}, isolation ${ht.isolation}, evidence ${ht.evidence}, typed-filter ${ht.typed_filter}, rules ${ht.rules}, interval ${ht.interval}, unsupported ${ht.unsupported}, cross-session-action ${ht.cross_session_action}`)
  console.log('\nMETRICS (heldout only; pass/denominator)')
  console.log(`  keyword baseline  recall@5 ${m.keyword_baseline.recall_at_5}/${m.keyword_baseline.total} = ${m.keyword_baseline.r5}   top1 ${m.keyword_baseline.top1}/${m.keyword_baseline.total} = ${m.keyword_baseline.t1}   [>=90%]`)
  console.log(`  hybrid (stub)     recall@5 ${m.hybrid_stub.recall_at_5}/${m.hybrid_stub.total} = ${m.hybrid_stub.r5}   top1 ${m.hybrid_stub.top1}/${m.hybrid_stub.total} = ${m.hybrid_stub.t1}   [informational]`)
  console.log(`  typed filter      ${m.typed.entity_kind_filter.pass}/${m.typed.entity_kind_filter.total} = ${m.typed.entity_kind_filter.pct}`)
  console.log(`  rules precedence  ${m.typed.rules_precedence.pass}/${m.typed.rules_precedence.total} = ${m.typed.rules_precedence.pct}`)
  console.log(`  effective interval ${m.typed.effective_interval.pass}/${m.typed.effective_interval.total} = ${m.typed.effective_interval.pct}`)
  console.log(`  one-hop evidence  ${m.one_hop_evidence.pass}/${m.one_hop_evidence.total} = ${m.one_hop_evidence.pct}   [>=95%]`)
  console.log(`  stale             ${m.stale.fail}/${m.stale.total} = ${m.stale.pct}   [<=2%]`)
  console.log(`  cross-project leak ${m.cross_project_leak.fail}/${m.cross_project_leak.total}   [0 required]`)
  console.log(`  unsupported leak  ${m.unsupported_leak.fail}/${m.unsupported_leak.total} = ${m.unsupported_leak.pct}   [<=2%]`)
  console.log(`  cross-session action ${m.cross_session_action.pass}/${m.cross_session_action.total} = ${m.cross_session_action.pct}   [>=95%]`)
  console.log('\nMODEL CALLS')
  console.log(`  total embedding calls ${result.model_calls.total_embedding_calls}`)
  console.log('\nLATENCY (p95)')
  console.log(`  search keyword              ${result.latency.search_keyword_p95_ms.toFixed(3)} ms`)
  console.log(`  search + kind filter        ${result.latency.search_kind_filter_p95_ms.toFixed(3)} ms  (overhead ${(result.latency.kind_filter_overhead * 100).toFixed(2)}%)`)
  console.log(`  evidence one-hop            ${result.latency.evidence_p95_ms.toFixed(3)} ms`)
  console.log('\nTHRESHOLDS (heldout)')
  for (const [k, v] of Object.entries(result.thresholds)) console.log(`  ${v ? 'PASS' : 'FAIL'}  ${k}`)
  console.log(`\nRESULT: ${result.allPass ? 'PASS' : 'FAIL'}${result.allPass ? ' (synthetic regression only — real provider quality UNMEASURED)' : ''}`)
  console.log('LIMITATION: split is post-hoc (scenario set predates the split); train/dev/heldout are not a prospective hold-out.')
  return result.allPass ? 0 : 1
}

if (import.meta.main) main().then(code => { process.exitCode = code }, err => { console.error(err); process.exitCode = 1 })
