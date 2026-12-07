// 中文语义检索评测：驱动 dsh-memory 的真实 apply() + 工具执行路径，对同一批
// 中文评测用例分别跑 keyword / semantic / hybrid 三种检索模式，输出对比指标。
//
// 独立评测脚本（不进入 node --test 门禁），需要本地 Ollama 服务与嵌入模型
// （默认 qwen3-embedding:0.6b，可用环境变量覆盖）：
//   MEMORY_EVAL_BASE_URL  嵌入服务地址，默认 http://127.0.0.1:11434/v1
//   MEMORY_EVAL_MODEL     嵌入模型名，默认 qwen3-embedding:0.6b
//
// 说明：本脚本只“报告”指标、不因指标好坏改变退出码。仅当脚本本身出错或
// 嵌入服务不可达时才非零退出；启动探活失败退出码为 2。
//
// 整个评测跑两遍：第一遍默认参数（不传 minScore，向量通道用默认阈值 0.3），
// 第二遍 minScore: -1 作为诊断对照（宽松阈值，向量通道召回全部候选）。
import { apply } from '../index.js'

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE_URL = process.env.MEMORY_EVAL_BASE_URL || 'http://127.0.0.1:11434/v1'
const MODEL = process.env.MEMORY_EVAL_MODEL || 'qwen3-embedding:0.6b'
const DIMENSIONS = 1024

const directory = mkdtempSync(join(tmpdir(), 'dsh-memory-eval-'))
process.on('exit', () => rmSync(directory, { recursive: true, force: true }))

const CONFIG = {
  databasePath: join(directory, 'memory.sqlite3'),
  embedding: { baseUrl: BASE_URL, model: MODEL, dimensions: DIMENSIONS },
}

// ---- 启动探活：确认本地 Ollama 与嵌入模型可用，否则给出明确提示并以退出码 2 结束 ----
async function probeEmbedding() {
  let res
  try {
    res = await fetch(`${BASE_URL}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: MODEL, input: '探活' }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    throw new Error(`无法连接嵌入服务（${BASE_URL}）：${err?.message ?? err}`)
  }
  if (!res.ok) throw new Error(`嵌入服务返回 HTTP ${res.status}（模型 ${MODEL} 可能未拉取）`)
  const body = await res.json()
  const v = body?.data?.[0]?.embedding
  if (!Array.isArray(v)) throw new Error('嵌入响应缺少 data[0].embedding')
  if (v.length !== DIMENSIONS) throw new Error(`向量维度不符：期望 ${DIMENSIONS}，实际 ${v.length}`)
  return v
}

function printProbeFailure(err) {
  console.error('✗ 评测需要本地 Ollama 服务与嵌入模型（qwen3-embedding:0.6b）。')
  console.error('  请先启动 Ollama 并拉取模型：')
  console.error('    ollama serve')
  console.error(`    ollama pull ${MODEL}`)
  console.error('  或通过环境变量指定其它兼容服务：')
  console.error('    MEMORY_EVAL_BASE_URL=<url> MEMORY_EVAL_MODEL=<model> node dsh-memory/test/eval-zh.mjs')
  console.error(`  详细错误：${err?.message ?? err}`)
}

// ---- 四类中文评测用例（改写识别 8 / 知识更新 7 / 跨项目隔离 7 / supersede 链路 5，共 27 题） ----

// a) 改写识别：存一条全局记忆，用一个措辞不同的问句查询，期望命中该条。
const paraphraseCases = [
  { q: '它会自己记住我说的话吗？', content: '自动保存已关闭' },
  { q: '这个人平时喝什么咖啡？', content: '用户喜欢喝美式咖啡' },
  { q: '界面用亮色还是暗色？', content: '用户偏好暗色主题' },
  { q: '他什么时候锻炼？', content: '用户每天早上七点跑步' },
  { q: '宠物叫什么名字？', content: '用户养了一只猫叫豆豆' },
  { q: '他哪天运动？', content: '用户每周三去健身房' },
  { q: '他偏爱什么口味的菜？', content: '用户喜欢吃川菜' },
  { q: '他什么时候过生日？', content: '用户的生日是 5 月 20 日' },
]

// b) 知识更新：先存旧事实，再存修正后的新事实（两条均保留为 active 记录），
//    查询时新事实应进前三、旧事实不得排在新事实之前；统计旧内容是否仍被召回。
//    注：用“另存新记录”而非 memory_update 原地覆盖，是为了让旧记录仍可被检索，
//    从而让“过时记录返回次数”成为有区分度的指标（原地覆盖会删除旧内容、恒为 0）。
const updateCases = [
  { q: '默认模型是什么？', old: '默认模型是 DeepSeek', now: '默认模型是 Kimi' },
  { q: '现在用哪个数据库？', old: '数据库是 PostgreSQL', now: '数据库是 SQLite' },
  { q: '部署在哪个环境？', old: '部署环境是生产环境', now: '部署环境是测试环境' },
  { q: '超时设置是多少？', old: '超时时间是 30 秒', now: '超时时间是 60 秒' },
  { q: '现在 API 用哪个版本？', old: 'API 版本是 v1', now: 'API 版本是 v2' },
  { q: '缓存用什么实现的？', old: '缓存使用 Redis', now: '缓存使用 Memcached' },
  { q: '服务监听哪个端口？', old: '默认端口是 8080', now: '默认端口是 9090' },
]

// c) 跨项目隔离：只在项目 A 存“项目约定”，从项目 B 以默认 scope 查询，
//    期望不召回 A 的项目记忆。
const isolationCases = [
  { q: '发布之前需要做什么？', content: '部署约定：发布前必须运行完整测试套件' },
  { q: '提交信息有什么格式要求？', content: '代码规范：提交信息必须带 JIRA 编号' },
  { q: '这个项目用什么包管理器？', content: '项目使用 pnpm 作为包管理器' },
  { q: '数据库配置从哪里读取？', content: '数据库连接串在环境变量 DATABASE_URL 中' },
  { q: '持续集成是怎么配置的？', content: 'CI 使用 GitHub Actions 自动构建' },
  { q: '合并代码前要满足什么条件？', content: '代码必须通过 ESLint 检查才能合并' },
  { q: '生产环境部署在哪里？', content: '生产环境部署在 AWS 东京区域' },
]

// d) supersede 链路：先存旧决定，再以 supersedesId 存新决定——旧记录因此被自动
//    归档。查询时新决定应进前三，且被归档的旧决定不应再被召回。
//    注意：本组内容必须与 updateCases 完全不同字符串——store.save 对同 scope
//    相同内容会直接报错，两组题目共用同一全局库。
const supersedeCases = [
  { q: '默认模型现在是什么？', old: '默认模型是 GPT-4', now: '默认模型是 Claude' },
  { q: '现在用哪个消息队列？', old: '消息队列是 RabbitMQ', now: '消息队列是 Kafka' },
  { q: '日志级别设成什么？', old: '日志级别是 debug', now: '日志级别是 warn' },
  { q: '失败重试几次？', old: '重试次数是 3 次', now: '重试次数是 5 次' },
  { q: '前端用什么构建？', old: '构建工具是 Webpack', now: '构建工具是 Vite' },
]

// 与库中内容无关的查询：期望默认阈值下返回空结果（诊断对照阈值 -1 则全召回）。
const unrelatedProbes = [
  '量子纠缠如何影响咖啡的口味',
  '火星上的天气适合种植西瓜吗',
  '一个与任何记忆都无关的随机话题',
]

function rankOf(memories, id) {
  const idx = memories.findIndex(m => m.id === id)
  return idx === -1 ? null : idx + 1
}

function pct(hits, total) {
  return total === 0 ? '0.0%' : ((hits / total) * 100).toFixed(1) + '%'
}

async function main() {
  try {
    await probeEmbedding()
  } catch (err) {
    printProbeFailure(err)
    process.exit(2)
  }
  console.log('✓ 嵌入服务可用：' + MODEL + ' @ ' + BASE_URL + '\n')

  const registered = []
  const disposers = []
  const ctx = {
    inject() {},
    tools: { register(def) { registered.push(def); return () => {} } },
    systemPrompt: { section() { return () => {} } },
    effect(fn) { const d = fn(); if (typeof d === 'function') disposers.push(d); return d },
    logger: { warn: (m) => console.log('  [warn]', m) },
  }
  apply(ctx, CONFIG)
  const tools = Object.fromEntries(registered.map(d => [d.name, d]))

  function makeExec(sessionId, cwd) {
    return { agent: { session: { id: sessionId, header: { cwd } } }, signal: new AbortController().signal }
  }
  const projA = join(directory, 'projA')
  const projB = join(directory, 'projB')
  mkdirSync(projA)
  mkdirSync(projB)
  const neutralExec = makeExec('eval-neutral', directory)
  const execA = makeExec('eval-projA', projA)
  const execB = makeExec('eval-projB', projB)

  const saveGlobal = (content, more = {}) =>
    tools.memory_save.execute({ content, scope: 'global', trigger: 'explicit', ...more }, neutralExec)
  const saveProject = (content) => tools.memory_save.execute({ content, scope: 'project', trigger: 'explicit' }, execA)

  // 一次性写入所有记录，记录目标 id。
  const paraphrase = []
  for (const c of paraphraseCases) {
    const r = await saveGlobal(c.content)
    paraphrase.push({ kind: '改写识别', q: c.q, targetId: r.id })
  }
  const update = []
  for (const c of updateCases) {
    const oldR = await saveGlobal(c.old)
    const newR = await saveGlobal(c.now)
    update.push({ kind: '知识更新', q: c.q, oldId: oldR.id, newId: newR.id })
  }
  const isolation = []
  for (const c of isolationCases) {
    const r = await saveProject(c.content)
    isolation.push({ kind: '跨项目隔离', q: c.q, foreignId: r.id })
  }
  const supersede = []
  for (const c of supersedeCases) {
    const oldR = await saveGlobal(c.old)
    const newR = await saveGlobal(c.now, { supersedesId: oldR.id })
    supersede.push({ kind: 'supersede 链路', q: c.q, oldId: oldR.id, newId: newR.id })
  }

  const MODES = ['keyword', 'semantic', 'hybrid']
  const LIMIT = 10

  // evaluate(label, minScoreArg)：跑全部题组，返回 per-mode 指标。
  // minScoreArg 为 undefined 时不传 minScore（用默认 0.3），否则显式传入（诊断 -1）。
  async function evaluate(minScoreArg) {
    const query = (mode, text, exec) => {
      const args = { query: text, mode, limit: LIMIT }
      if (minScoreArg !== undefined) args.minScore = minScoreArg
      return tools.memory_search.execute(args, exec)
    }

    const results = {}
    for (const mode of MODES) {
      const rows = []
      let hits = 0
      let totalTargets = 0
      let stale = 0
      let crossProject = 0
      let supersedeNewHits = 0
      let supersedeStale = 0
      let unrelatedEmpty = 0

      for (const c of paraphrase) {
        const r = await query(mode, c.q, neutralExec)
        const rank = rankOf(r.memories, c.targetId)
        const hit = rank != null && rank <= 3
        if (hit) hits++
        totalTargets++
        rows.push({ kind: c.kind, q: c.q, hit, rank, note: `目标 ${c.targetId}` })
      }
      for (const c of update) {
        const r = await query(mode, c.q, neutralExec)
        const newRank = rankOf(r.memories, c.newId)
        const oldRank = rankOf(r.memories, c.oldId)
        const hit = newRank != null && newRank <= 3
        if (hit) hits++
        totalTargets++
        if (oldRank != null) stale++
        rows.push({ kind: c.kind, q: c.q, hit, rank: newRank, note: `新 ${c.newId}${newRank ? ' #' + newRank : ' 未召回'} · 旧 ${c.oldId}${oldRank ? ' #' + oldRank : ' 未召回'}` })
      }
      for (const c of isolation) {
        const r = await query(mode, c.q, execB)
        const rank = rankOf(r.memories, c.foreignId)
        if (rank != null) crossProject++
        rows.push({ kind: c.kind, q: c.q, hit: null, rank, note: `目标 ${c.foreignId}` })
      }
      for (const c of supersede) {
        const r = await query(mode, c.q, neutralExec)
        const newRank = rankOf(r.memories, c.newId)
        const oldRank = rankOf(r.memories, c.oldId)
        const hit = newRank != null && newRank <= 3
        if (hit) supersedeNewHits++
        if (oldRank != null) supersedeStale++
        rows.push({ kind: c.kind, q: c.q, hit, rank: newRank, note: `新 ${c.newId}${newRank ? ' #' + newRank : ' 未召回'} · 旧 ${c.oldId}${oldRank ? ' #' + oldRank : ' 未召回'}` })
      }
      for (const probe of unrelatedProbes) {
        const r = await query(mode, probe, neutralExec)
        if (r.memories.length === 0) unrelatedEmpty++
      }

      results[mode] = {
        hits, totalTargets, stale, crossProject,
        supersedeNewHits, supersedeTotal: supersede.length, supersedeStale,
        unrelatedEmpty, unrelatedTotal: unrelatedProbes.length,
        rows,
      }
    }
    return results
  }

  // 顺序跑两遍（先默认参数、后诊断阈值），避免两遍查询交错影响输出可读性。
  const defaultResults = await evaluate(undefined)
  const diagnosticResults = await evaluate(-1)

  function printBlock(title, results) {
    console.log('========== ' + title + ' ==========')
    console.log('模式        正确进前三        过时记录返回   跨项目误召回   新版命中        失效误召回   无关空结果')
    for (const mode of MODES) {
      const r = results[mode]
      console.log(
        mode.padEnd(10) + '  ' +
        `${r.hits}/${r.totalTargets} (${pct(r.hits, r.totalTargets)})`.padEnd(18) + ' ' +
        String(r.stale).padEnd(13) + ' ' +
        String(r.crossProject).padEnd(13) + ' ' +
        `${r.supersedeNewHits}/${r.supersedeTotal} (${pct(r.supersedeNewHits, r.supersedeTotal)})`.padEnd(18) + ' ' +
        String(r.supersedeStale).padEnd(11) + ' ' +
        `${r.unrelatedEmpty}/${r.unrelatedTotal}`,
      )
    }
    for (const mode of MODES) {
      console.log(`\n逐题明细（${mode}）`)
      for (const row of results[mode].rows) {
        const rank = row.rank == null ? '未召回' : '#' + row.rank
        const mark = row.hit == null ? '  ' : (row.hit ? '✓ ' : '✗ ')
        console.log(`  ${mark}[${row.kind}] ${row.q} → 排名 ${rank}（${row.note}）`)
      }
    }
    console.log('')
  }

  printBlock('默认参数（不传 minScore，向量阈值 0.3）', defaultResults)
  printBlock('宽松阈值（诊断，minScore: -1）', diagnosticResults)

  // ---- 汇总 ----
  const totalCases = paraphrase.length + update.length + isolation.length + supersede.length
  console.log('========== 汇总 ==========')
  console.log(`评测用例：${totalCases} 题（改写识别 ${paraphrase.length} / 知识更新 ${update.length} / 跨项目隔离 ${isolation.length} / supersede 链路 ${supersede.length}）`)
  console.log(`无关查询探针：${unrelatedProbes.length} 条（期望默认阈值下返回空）`)
  console.log('以上指标仅作观测报告，不因指标高低改变退出码。')
  console.log('退出码：0')
  for (const d of disposers) { try { await d() } catch {} }
  process.exit(0)
}

main().catch(err => {
  console.error('脚本错误：', err)
  process.exit(1)
})
