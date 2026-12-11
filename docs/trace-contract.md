# Workflow Trace — 契约 v1（FROZEN：P1 复核第 2 轮通过，修复确认后冻结）

> schemaVersion = 1。本文件是 trace 管线三方（host 采集 / routing producer / memory producer / UI）之间唯一的契约来源。
> 冻结规则：P1 复核通过后，producer 与 UI 只依赖本文件；任何字段变更需 schemaVersion 升级并迁移。
> 上游：设计文档 §4/§5/§6 + `docs/archive/workflow-trace-plan.md`（决策 D1–D9）+ `docs/ui/workflow-trace-ui-design.html`（UI 规格，§13 并入本契约）。

## 0. P1 spike 结论（事件证据修正，已核实）

| 假设 | 结论 | 证据 |
|---|---|---|
| A1 子代理时序 | **以 `session.header.parentSession` 为准**（durable、总在 session/event 内可得）；宿主 `subagent/start` 仅补充 routine 名。父子两条 session 流可任意交错 → 必须有界乱序缓冲 | dsh-observability/capture.js:110 |
| A3 requested model | **无需 llm/stream**：session/event 的 `request/context` 与 `request/header` 携带 requested `{provider,model}`；executed model 来自 `assistant/message` 的 `message.source` | capture.js:119-121, 90 |
| A4 workflow 根 | 宿主事件目录存在 `workflow/start|end|agent-start|agent-end`（payload WorkflowRunInfo）。P0/P1 根=聊天 turn；workflow 根保留扩展位（rootKind） | cordis_inspect host Event.listEvents |
| ⚠️ 重要修正 | 宿主事件目录**没有**独立 `turn/start|end`、`assistant/message|attempt`、`token/update` 顶层事件——它们是 `session/event` 流内的 SessionEvent.type | Event.listEvents + capture.js:118-176 |

## 1. 标识规则

| 字段 | 规则 |
|---|---|
| `traceId` | 128-bit：`crypto.randomUUID()` 去横线小写 hex（32 字符）。在根 turn 边界生成 |
| `eventId` | 同 traceId 规则，每个事件唯一；重试必须沿用原 eventId |
| `spanId` | `sp_` + 96-bit random hex（24 字符，≥64-bit 要求）。**重试=新 spanId + attempt 递增**，不复用 |
| `sessionId` / `agentId` | 宿主原样值（agentId=运行时实例标识，非 routine 名） |
| `taskId` | 逻辑工作包标识，P0/P1 保留不用（task group 是 UI 合成物） |
| `invocationId` | model 调用标识 = 所属 session 的 event seq 字符串 |

## 2. TraceEnvelope（线上格式）

```ts
interface TraceEvent {
  schemaVersion: 1
  eventId: string            // §1
  traceId: string
  spanId: string
  parentSpanId?: string      // 缺省=根；绝不跨 trace 挂载
  sessionId: string
  agentId?: string
  taskId?: string
  attempt?: number           // ≥1；重试递增
  source: 'runtime' | 'routing' | 'memory' | 'observability'
  spanKind: SpanKind         // §3
  kind: EventKind            // §3
  occurredMs: number         // UTC epoch ms，事件发生时刻
  receivedAtMs?: number      // ingestion 时由 observability 填入
  sequence?: number          // 仅在某 producer 文档化作用域内单调
  attributes: Attributes     // §5 按 kind 判别校验，拒绝未知敏感字段
}
```

## 3. 枚举

```
SpanKind  = agent.run | subagent.run | model.call | routing.decision
          | memory.recall | memory.save | tool.call | review.result | integration.check
EventKind = span.started | span.ended | routing.decided | model.requested
          | model.completed | memory.completed | review.recorded | trace.coverage
SpanStatus = running | completed | failed | cancelled | incomplete
Verdict    = pass | changes_requested | not_reviewed | unknown
```

状态机：`running → completed | failed | cancelled`（终态）；`running → incomplete`（stale 扫描或重启对账）；`incomplete → completed|failed|cancelled`（迟到终态事件可逆转 incomplete，反之不行）。**禁止**由"时长久"单独推断终态。

## 4. Trace 边界与父子规则（证据驱动）

| span | 开启证据 | 关闭证据 | parentSpanId |
|---|---|---|---|
| `agent.run` | 根会话（无 `header.parentSession`）的 session/event `turn/start` → **新 traceId** | 同会话 `turn/end`（reason 映射见下） | 无 |
| `subagent.run` | 子会话（`header.parentSession`=父 sessionId）的 `turn/start`；`subagent/start` 宿主事件仅补 routine 名 | 子会话 `turn/end`；兜底 `subagent/end` | 父会话当前 agent.run span；未知则有界缓冲（≤64 条/30s），逾期记 unlinked + coverage reason |
| `model.call` | `assistant/attempt`（unsettled）+ `agent/assistant-stream` frame.start 校准起始 | `assistant/message`（executedModel=`message.source`，无证据=null） | 该会话当前 run span |
| `tool.call` | **权威源**=session/event `tool/call`（d.callId，post-commit 旁观、非参与式） | 同源 `tool/result`（同 callId；`d.message.isError`→failed） | 该会话当前 run span |
| `routing.decision` | P1 producer 推送（瞬时 span：started+ended 同事件允许） | — | 推送方给 parentSpanId 提示，否则挂 sessionId 当前活跃 span |
| `memory.recall/save` | P4 producer 推送 memory.completed | — | 优先按 `callId` 对齐宿主 tool.call span（A2 待验）；失败降级 sessionId+时间窗 |
| `review.result` | 宿主事件 `forge/review-changed` 触发，再以 Service 读方法 `forge.readReview` 交叉核对（后者不是事件） | — | `reviewOfSpanId` 显式指定 |
| `integration.check` | P5+ 集成适配器 | — | 显式指定 |

宿主 Cordis `tools/result` hook（带 memory/routing 富元数据）仅作 observability 自身运行时日志的 enrichment，**不产生 trace span**；trace 内 routing/memory span 的权威源是各自 producer 推送，与 observability 既有 capture 日志分属不同存储目标，无双计。
`turn/end` reason（源字段：`turn/end.data.reason.kind`）→ span status 映射：`completed→completed`；`aborted|interrupted|forked→cancelled`；`error|max-tokens|blocked→failed`；其余（含 capture 侧未映射时的 `unknown`）→`incomplete` 并记 coverage reason。
同会话后续 `turn/start` = **同 sessionId 的新 trace**（T06）。同 turn 多个子代理 = 同 traceId 的兄弟 subagent.run（T05）。
projector 拒绝**环**（沿 parent 链成环）与 **self-parenting**（parentSpanId===spanId）：隔离为 unlinked（parentSpanId 置空）、记 coverage reason，绝不静默挂载（设计文档 §4 生命周期语义要求）。
workflow 根（扩展位）：`workflow/start` → trace，`rootKind:'workflow'` 记入根 span attributes；P0/P1 不实现。

## 5. 各事件 attributes（白名单，判别校验）

通用：模型标识一律 `"provider/model"` 字符串；requested/recommended/applied/executed 四个字段独立保留；`executedModel` 无证据=null；token 数区分 0 与 unknown（缺字段=unknown）。

| EventKind | attributes（全部可空，存在即合法） |
|---|---|
| span.started | `{ routine?, targetPlugin?, rootKind? }` |
| span.ended | `{ status: SpanStatus(终态), durationMs?, errorCode? }` errorCode 只许稳定码，不许消息正文 |
| routing.decided | `{ decisionId, recommendationId?, requestedModel?, recommendedModel?, appliedModel?, mode?, reasonCode? }` |
| model.requested | `{ invocationId, requestedModel, providerId? }` |
| model.completed | `{ invocationId, executedModel, usage?: { inputTokens?, outputTokens?, totalTokens?, cacheReadTokens?, cacheWriteTokens?, reasoningTokens?, totalEstimated? }, outcome: 'completed'|'error'|'aborted', failureCode?, httpStatus? }` |
| memory.completed | `{ operation: 'recall'|'save', opId, callId?, scope?, resultCount?, durationMs?, outcome: 'ok'|'zero'|'error'|'not-captured', reasonCode?, mode?, fallback? }` —— **禁止 preview/content/正文片段** |
| review.recorded | `{ reviewOfSpanId, targetRevision, verdict: Verdict, blockingCount?, advisoryCount?, evidenceRef? }` |
| trace.coverage | `{ source, state: 'degraded'|'unlinked'|'dropped'|'recovered', reasonCode, droppedCount? }` |

**校验与脱敏**：按 kind 判别校验；拒绝错误类型、非有限数、非法 ID、单事件 >16KiB（脱敏后计量）；字段级 denylist（出现即整事件拒绝并记 coverage dropped，与设计文档 §7 逐项对齐）：`prompt, arguments, content, preview, message, messages, text, systemPrompt, response, body, headers, task, summary, apiKey, key, secret, token, command, commandLine, env, environment`；任何字段值含 home 绝对路径须先 `~` 缩写否则拒绝。**producer 必须按上表白名单显式映射字段，禁止整条拷贝内部持久化记录**（routing 的 persist 记录含 task/summary 全文，即为此类）。

## 6. 存储 DDL（定稿，落 dsh-observability 现有库）

```sql
CREATE TABLE IF NOT EXISTS trace_events (
  event_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  span_id TEXT NOT NULL,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  occurred_ms INTEGER NOT NULL,
  received_ms INTEGER NOT NULL,
  payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trace_events_trace
  ON trace_events(trace_id, occurred_ms, event_id);

CREATE TABLE IF NOT EXISTS traces (
  trace_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  root_span_id TEXT,
  root_kind TEXT NOT NULL DEFAULT 'turn',   -- 'turn' | 'workflow'（预留）
  started_ms INTEGER,
  ended_ms INTEGER,
  status TEXT NOT NULL,
  coverage_json TEXT NOT NULL DEFAULT '{}',
  updated_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traces_session
  ON traces(session_id, updated_ms DESC, trace_id);
CREATE INDEX IF NOT EXISTS idx_traces_recent
  ON traces(updated_ms DESC, trace_id);

CREATE TABLE IF NOT EXISTS trace_spans (
  trace_id TEXT NOT NULL REFERENCES traces(trace_id) ON DELETE CASCADE,
  span_id TEXT NOT NULL,
  parent_span_id TEXT,
  task_id TEXT,
  agent_id TEXT,
  kind TEXT NOT NULL,
  routine TEXT,
  attempt INTEGER,
  status TEXT NOT NULL,
  started_ms INTEGER,
  ended_ms INTEGER,
  attributes_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(trace_id, span_id)
);
CREATE INDEX IF NOT EXISTS idx_spans_parent
  ON trace_spans(trace_id, parent_span_id, started_ms);
CREATE INDEX IF NOT EXISTS idx_spans_task
  ON trace_spans(trace_id, task_id, attempt);
```

迁移：现有库无 user_version → 视为 0；迁移到 1 = 建以上三表，成功后 `PRAGMA user_version=1`。事务性、幂等、可复制库上测试（T13）。`traces.root_kind` 系设计文档 §5 之外的有意增补（配套 §4 workflow 根扩展位），默认 'turn'。parent_span_id 不设 FK（乱序到达），归属合法性由 projector 校验；trace 归属 FK 开启。保留策略：单事务删 trace_events+traces，span 级联。
写路径：校验脱敏 → 有界队列 → 批量 `INSERT ... ON CONFLICT(event_id) DO NOTHING`（冲突且 payload 不一致→coverage diagnostic）→ 同事务对**新插入**事件做确定性投影（终态先到→建 placeholder）；WAL 单写者 + busy_timeout 有界重试；永久失败→停止采集并降级 coverage，**绝不让用户任务失败**。

## 7. Ingest service（跨插件通道）

```ts
// dsh-observability 注册：ctx.provide('workflowTrace', svc)
interface WorkflowTraceService {
  ingest(event: TraceEvent): { accepted: boolean; reason?: string }
}
// producer 侧（routing/memory）唯一允许的调用方式：
try { ctx.get('workflowTrace')?.ingest(envelope) } catch { /* 静默 */ }
```
服务缺失/校验失败/队列满：producer 不报错、不重试、不降级自身功能。未知 schemaVersion：存原始事件、跳过投影、记 coverage。
**producer 推送事件的归属解析**（冻结前澄清，不改变线上格式语义）：routing/memory producer 推送时允许 `traceId: ''`、`spanId: ''`（未知）；ingest 侧按 `sessionId` 解析当前活跃 trace 与其当前 run span，生成 spanId、补 parentSpanId（memory 优先 `callId` 对齐，见 §4）；无法解析→按 §4 有界缓冲，逾期 unlinked + coverage reason。**落库事件永远是解析后的完整标识**。

## 8. Read API（owner-only，参数化 SQL，标签 sanitize，禁渲染原始 HTML）

```
GET /observability/traces?status=&sessionId=&window=&cursor=&limit=   → TracePage（limit≤100，游标=(updated_ms,trace_id)）
GET /observability/trace?traceId=&cursor=                             → TraceDetail { trace, spans[], coverage, events 分页 }
```
宽树分页（listChildren 语义并入 spans 游标），不全树无界读取；聚合按 invocationId 去重，不递归累加复制的 usage。

## 9. 配置（cordis.patch.yml，index.js 手工校验范围）

配置命名以本契约为准（设计文档 §7 的 `queueCapacity`→`queueSize`、`maxStorageMiB`→`budgetMiB`；`capture.runtime/routing/memory` 与 `storagePath` 省略——开关集中在 `enabled`，路径沿用 obs 库位置）。

| key | 默认 | 说明 |
|---|---|---|
| workflowTrace.enabled | **false** | 总开关（opt-in） |
| workflowTrace.queueSize / batchSize / flushIntervalMs | 2048 / 64 / 250 | 写路径预算 |
| workflowTrace.retentionDays | 30 | 保留期 |
| workflowTrace.budgetMiB | 256 | 存储预算（按计量+保留执行，不删活跃 trace） |
| workflowTrace.maxEventBytes | 16384 | 单事件上限 |
| workflowTrace.staleSpanGraceMs | 300000 | 重启后 stale→incomplete 宽限 |
| workflowTrace.capture.toolArguments / rawPrompts / rawResponses | false/false/false | P0/P1 不实现，仅占位 |
| workflowTrace.exportEnabled | false | P2 不做导出 |

## 10. UI 规格（并入契约，细节见 UI 设计稿）

- SpanKind→图标：`agent.run`人形 / `subagent.run`分叉 / `model.call`芯片 / `tool.call`扳手 / `routing.decision`路标 / `memory.recall`放大镜 / `memory.save`数据库+ / `review.result`夹板 / `integration.check`链环（14px currentColor SVG，设计稿 §1）
- SpanStatus→色调：running=accent(呼吸) completed=ok failed=fail cancelled=idle incomplete=warn
- Verdict→描边徽章：pass=ok ✓ / changes_requested=warn ⚠ / not_reviewed|unknown=idle ？；**unknown 永不显示为通过**
- 视图：Traces 列表 → 详情默认**任务分组树**（合成组=虚线框+斜体+◇ 前缀），可切**运行时父子**；model/tool/memory 低级调用默认折叠为摘要 chip；失败行红色左边条；详情抽屉 300px
- locale key 族：`trace_*`（en/zh 必须同步，parity 脚本验证）

## 11. Fixtures（测试锚点，P2 起用）

最小事件序列存 `dsh-observability/test/fixtures/`：
- `t01-root.json`：单根 turn（turn/start→model.call→tool/call+result→turn/end）→ 1 trace、4 span、全 completed
- `t02-nested.json`：根 turn + 两级子代理（子会话 parentSession 链）→ 树深 3
- `t05-siblings.json`：同 turn 双子代理并行 → 同 traceId、同 parentSpanId
- `t06-followup.json`：同会话第二 turn → 新 traceId、同 sessionId
- `t08-crash.json`：只有 started 无 ended + 进程重启 → stale 宽限后 incomplete；迟到 ended 抵达 → 逆转为 completed
- `t09-routing.json` / `t10-memory.json`：producer 推送挂载（含 callId 对齐与降级路径）
- `t13-dupe-end.json`：重复 span.ended → 幂等
- `t15-review.json`：verdict 四值映射；unknown≠pass

## 12. 隐私最终确认

落库字段全部为元数据；denylist 见 §5。发布前 grep 验证：DB/日志/UI/导出中无 prompt、工具参数、响应正文、记忆正文、home 绝对路径（T13 敏感项）。
