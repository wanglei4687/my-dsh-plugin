# Workflow Trace Tree — 实现方案 v1（已实施 P0–P5，P6 待 soak）

> 依据：`~/Downloads/workflow-trace-implementation.html`（设计文档）+ Phase 0 三路只读侦察（SDK 能力 / dsh-observability 现状 / routing·memory 发布点，全部完成）。
> 状态图例：✅=已用代码证据验证　⚠️=有证据但有注意点　❓=假设，构建期验证

## 0. Phase 0 侦察结论（支撑本方案的事实）

**SDK 面（版本 0.2.3-alpha.2）**
- ✅ 宿主事件齐全：`session/created|disposed`、`subagent/start{parent,name}|end{parent}`、`agent/created|disposed|error`、`tools/pre-execute|execute|post-execute|result`（result 已冻结）、`workflow/start|end|agent-start|agent-end`。**注意（P1 spike 修正）**：`turn/start|end`、`assistant/message|attempt`、`token/update` **不是**宿主顶层事件，而是 `session/event` 流内的 SessionEvent.type（capture.js:118-176 实测）。
- ✅ executed model 证据：`assistant/message` 的 `data.message.source={provider,model}`（capture.js:90）；requested 对来自 `request/context`+`request/header`（capture.js:119-121），**A3 已解决，无需 llm/stream**。
- ⚠️ 无单一"root run"事件 → 根边界用 `session/created`+`turn/start` 组合判定。
- ⚠️ `llm/stream` 是 waterfall 参与式拦截，旁观观测应走 `assistant/*`+`token/update`。
- ✅ 跨插件主通道=Service（`ctx.provide`/`ctx.get`/`ctx.inject`，fiber 卸载自动清理）；`ctx.emit` 可广播但无类型保证，仅作补充。
- ✅ HTTP=宿主 `webServer.register` + `auth:'required'` + `peer.principal.kind==='owner'` 校验（三插件现成惯例）。
- ✅ SQLite=`node:sqlite` `DatabaseSync`；迁移惯例=`CREATE TABLE IF NOT EXISTS`+`PRAGMA user_version`。
- ✅ review 结构化通道存在：`forge/review-changed` 事件 + `forge.readReview/writeReview`。
- ⚠️ `sessionTelemetry` 服务 key 只许一份实现 → 自用服务名 `workflowTrace`。

**dsh-observability 现状**（v0.1.0，零依赖，17 测试）
- 现有捕获：`session/event`、`agent/assistant-stream`、`tools/result`、`agent/error`、`agent/request-error` → span kind=turn/step/model/tool/delegation/error。
- 现有存储：sessions/spans/events/links 四表，WAL+busy_timeout，队列 4096/批 128/setImmediate。
- 差距：无 traceId/spanId/parentSpanId 层级、无 agentId、无版本迁移、无 256MiB/16KiB/stale 宽限预算。

**routing / memory 发布点**
- routing：`index.js:399-401`（persist 后 return 前），可带 sessionId/parentSessionId/toolCallId/recommendationId/decisionEventId/reasonCode/recommendedModel/requestedModel/policyId/mode；缺 agentId/turnId。
- memory：`index.js:614/617`（instrumentTool 包裹 6 工具），可带 sessionId/operation/outcome/durationMs/hitCount/reasonCode/memoryId + `exec.callId`；无稳定 opId（需生成）。
- 隐私风险：memory 的 `recordSuccess` 含 `topHits[].preview`（记忆正文片段）——**trace 事件绝不携带**（index.js:576）。
- 现状：三插件间无任何 push 机制；observability 的 routing/memory 数据是浏览器端直连拉取。

## 1. 总体架构

扩展 **dsh-observability**（不新建插件），新增一条 trace 管线，与现有 spans/events 管线并存：

```
host 生命周期/工具/模型事件 ──→ capture-trace.js（派生 trace/span 层级）
                                      │  TraceEnvelope（schemaVersion=1，仅元数据）
routing/memory（可选 enrich）──→ workflowTrace service.ingest ──┤
                                      ▼
                          trace-writer（批量、乱序容忍、幂等 upsert）
                                      ▼
        SQLite：trace_events（原始真值）→ 物化 → traces / trace_spans（读模型）
                                      ▼
        /observability/traces · /observability/trace（owner-only）
                                      ▼
              client.js 新增 Traces 视图（列表 / 树 / 详情抽屉）
```

**事件溯源 vs 物化**：设计文档已定论——局部 SQLite 范围内"raw event 为真值 + 读模型物化"。`trace_events` 只增不改（`ON CONFLICT(event_id) DO NOTHING`）；`traces`/`trace_spans` 由事件折叠生成（upsert 幂等），支持乱序与重放修复。✅ 与现有 writer 批量模式同构。

## 2. 关键设计决策

| # | 决策 | 依据 |
|---|---|---|
| D1 | **trace 边界 = 一次根 turn**（一次用户提问→完成，含其全部子孙子代理）。traceId 在根 `turn/start` 时生成 128-bit ID；同会话后续 turn 产生同 sessionId 的新 trace | 设计文档 T05/T06 明示；✅ `turn/start` 事件存在 |
| D2 | **根判定**：`session/created`（SessionHeader 无 `parentSession`）标记根会话，其上首个 `turn/start` 开 trace；`origin:'subagent'`/`delegationDepth` 识别子会话 | ✅ recon-sdk 验证；无单一 root 事件的替代方案 |
| D3 | **span 派生规则**（capture-trace.js 内的映射表）：<br>· `agent.run`：根 turn/start，spanId 新生成，parent=null<br>· `subagent.run`：子会话 `turn/start` 开（`session.header.parentSession`→父 run span）；`session/created` 与宿主 `subagent/start{parent,name}` 仅辅助交叉核对（权威规则见契约 §4）<br>· `model.call`：`assistant/attempt` 开、`assistant/message`+`token/update` 闭，挂到该 session 当前 run span<br>· `tool.call`：**session/event `tool/call` 开（d.callId）、`tool/result` 闭（d.message.isError）**，挂到该 session 当前 run span；Cordis `tools/result` hook 仅作 enrichment 不产生 trace span（契约 §4，S3 修正）<br>· `routing.decision`/`memory.recall`/`memory.save`：P1 由 producer 推送，按 sessionId+（callId 或时间窗）挂到最近活跃 span<br>· `review.result`：`forge/review-changed` | 全部事件源 ✅ 已验证存在 |
| D4 | **模型观测走旁观**（`assistant/*`+`token/update`），不插入 `llm/stream` waterfall；requested 侧取 `request/context`+`request/header`，executed 侧取 `assistant/message.data.message.source` | ✅ 已按旁观方案实现（P2 结论）：两路证据齐全，**无需再评估 llm/stream**，waterfall 零插入 |
| D5 | **跨插件通道 = `workflowTrace` Service**：observability `ctx.provide('workflowTrace', {ingest(envelope)})`；routing/memory `ctx.get('workflowTrace')?.ingest(...)`，缺失时静默跳过（不硬依赖、不读对方库） | ✅ 与 routing 现有 `ctx.get('subagentModelSelection')` 同惯例；recon-producers 推荐排序第② |
| D6 | **存储**：observability 现有库追加 `trace_events`/`traces`/`trace_spans` 三表（DDL 按设计文档 §5），并首次引入 `PRAGMA user_version` 迁移（从 1 起）；预算采用文档默认值：queue 2048 / batch 64 / flush 250ms / retention 30d / 256MiB / maxEventBytes 16KiB / staleSpanGraceMs 300000 | ✅ `node:sqlite`+WAL 已在用 |
| D7 | **隐私**：只落元数据；`capture.toolArguments/rawPrompts/rawResponses` 默认 false 且 P0/P1 不实现；memory preview、绝对 home 路径（用 `~` 缩写）明确排除；`workflowTrace.exportEnabled` 默认 false（P2 才做导出） | 设计文档 §4/§7 |
| D8 | **配置**：`cordis.patch.yml` 增 `workflowTrace.*` 块，`enabled` 默认 **false**（opt-in）；index.js 手工校验（与现状一致） | ✅ Q7 已验证惯例 |
| D9 | **UI**：client.js 新增第 4 个视图 `traces`（与 overview/timeline/status 并列），用 shared-ui-kit（内联副本同步更新）；无数据时 `uiEmpty`、插件未启用时显示 opt-in 引导 | ✅ slot/fetch 通路已验证 |

## 3. 分阶段计划与门禁

每阶段固定编排：**edit 子代理（deepseek-flash，只许动指定目录）→ 全新只读 review 子代理（deepseek-v4-pro）→ lead 集成**；review 打回修复 ≤2 轮，超限升级给用户。

| 阶段 | 内容 | 改动范围 | 退出门禁 | 测试 | 状态 |
|---|---|---|---|---|---|
| **P1 契约冻结** | 写 `docs/trace-contract.md`：TraceEnvelope v1、SpanKind/EventKind 枚举、状态机、ID 生成规则、DDL 定稿、fixture 形状 | docs/  only | 契约文档+fixture 示例评审通过 | — | ✅ 已交付（契约冻结，后续只读） |
| **P2 host 管线** | capture-trace.js（新）+ database.js（三表+迁移+树查询）+ writer（trace 批量写）+ index.js（事件订阅、ingest service、/observability/traces·trace API、config） | dsh-observability only | 真实会话产生嵌套 span；重启后持久；孤儿/乱序/重启恢复符合契约 | T01/T02/T03/T04/T07/T08/T11/T12/T13 | ✅ 已交付 |
| **P3 最小 UI** | client.js Traces 视图：trace 列表（根代理/时间/状态/verdict/时长/span数/错误数）→ 树视图（缩进+kind 着色+关键事实+健康徽章）→ 详情抽屉；过滤器（状态/kind/会话/时间）；内部 plumbing span 默认折叠 | dsh-observability/client.js | T05/T06 场景肉眼验收；p95 交互预算实测 | T05/T06/T16 | ✅ 已交付（p95 交互预算留待 P6 实测） |
| **P4 producer 接入** | routing：index.js:399 发布 routing.decided；memory：index.js:595-622 生成 opId+发布 memory.completed（剔除 preview） | dsh-model-routing、dsh-memory 各自独立 edit | routing/memory 卡片出现在 span 上；两插件卸载/关闭时 observability 无错误 | T09/T10/T14（契约 fixture） | ✅ 已交付（routing 86/86、memory 20/20） |
| **P5 review 链接+集成摘要** | 订阅 `forge/review-changed`→review.result span；trace 详情页集成摘要（复用现有 browser 端拉取做对照） | dsh-observability | verdict 正确映射 pass/changes_requested/not_reviewed | T15 | ✅ 已交付 |
| **P6 soak** | 长会话浸泡、容量/保留策略实测、性能预算校准、（可选）默认开启评估 | 配置/文档 | 性能预算达标；文档更新 | 性能三项 | ⏳ 待做（等 `enabled=true` 后真机 soak） |

时间盒（编辑+复核一轮计）：P1 ½ 轮、P2 2 轮、P3 1 轮、P4 1 轮（两插件并行）、P5 1 轮、P6 持续。

## 4. 文件级改动清单

**dsh-observability**（P2/P3/P5）
- `capture-trace.js`（新，~300 行）：D3 派生规则、TraceContext 构造、实例作用域的活跃 span 映射（非模块全局态）、乱序缓冲、stale 扫描
- `database.js`：+三表 DDL、user_version 迁移、树查询（`listTraces`/`getTraceTree`）、保留事务级联删
- `writer.js`/`writer-worker.js`：trace 事件批量写（预算见 D6）
- `index.js`：订阅新事件、`ctx.provide('workflowTrace',…)`、两条新路由、`workflowTrace.*` 配置校验
- `client.js`：+Traces 视图（第 4 个 tab）、locale 新增 key（en/zh 同步）
- `cordis.patch.yml`：+workflowTrace 配置块
- `test/trace.test.js`（新）

**dsh-model-routing**（P4，独立 edit）：`index.js` 发布点 +~40 行 ingest 客户端封装（tryPublish，异常静默）。

**dsh-memory**（P4，独立 edit）：`index.js` instrumentTool 内生成 opId（首尾一致）+ 发布 memory.completed（**不含 topHits preview**）+~50 行。

**docs/**（P1）：`trace-contract.md`（新）；`shared-ui-kit.js` 仅当树视图需要新原语时增补（增补后同步 4 份内联副本）。

## 5. 测试映射（T01-T16）

| 测试 | 方式 | 实际覆盖状态（2026-12-08） |
|---|---|---|
| T01 根运行树 | 脚本化 harness：模拟事件序列→断言库中树形状（node --test，用假 ctx 触发 capture） | ✅ 已覆盖（t01-root fixture） |
| T02 嵌套子代理 | 同上 | ✅ 已覆盖（t02-nested fixture） |
| T05 同 turn 兄弟 | 同上 | ✅ 已覆盖（t05-siblings fixture） |
| T06 同会话新 trace | 同上 | ✅ 已覆盖（t06-followup fixture） |
| T11 失败 | 同上 | ⚠️ 未单独自动化；reason 映射逻辑随 t01/t08 间接覆盖，无专项断言 |
| T12 取消 | 同上 | ⚠️ 未单独自动化；reason 映射逻辑随 t01/t08 间接覆盖，无专项断言 |
| T13 重复结束 | 同上 | ✅ 已覆盖（t13-dupe-end fixture） |
| T03 重启发 completed 恢复 | 集成脚本（真实 host 跑一轮后查库），可半自动 | ⚠️ 未单独自动化 |
| T04 会话关闭无 span | 同上 | ⚠️ 未单独自动化 |
| T07 长会话无重复子树 | 脚本化（多 turn 序列） | ⚠️ 未单独自动化 |
| T08 崩溃→incomplete | 集成脚本（真实 host 跑一轮后查库），可半自动 | ✅ 已覆盖（t08-crash fixture） |
| T09 routing decided+executed | fixture 推送 + API 断言（node --test） | ✅ 已覆盖（t09-routing fixture） |
| T10 memory recall/save | fixture 推送 + API 断言（node --test） | ✅ 已覆盖（t10-memory fixture，exec.callId 与宿主 tool.call 对齐） |
| T14 producer 事件无效字段 | fixture 推送 + API 断言（node --test） | ✅ 已覆盖（node --test） |
| T15 review verdict 映射 | fixture（forge 事件形状） | ✅ 已覆盖（t15-review fixture） |
| T16 token 预算警告可见 | UI 冒烟脚本 | ⚠️ 未单独自动化 |

覆盖对账（2026-12-08）：dsh-observability `node --test` 34/34（含上述 t01/t02/t05/t06/t08/t09/t10/t13/t15 fixtures、denylist 21 键逐键断言、环/self-parent 隔离、16KiB 上限、读 API、occurredMs 取整）；dsh-model-routing 86/86；dsh-memory 20/20（含 6 个 trace-publish 用例）；desktop-smoke Electron 通过。T03/T04/T07/T11/T12/T16 尚无专项自动化，按真实状态记录，未计入"全部通过"。

性能预算（enqueue p95<2ms、查询 p95<150ms@10 万事件、树交互 p95<100ms@1000 span）在 P6 实测校准，不达标再优化（先正确后性能）。

## 6. 发布顺序与回滚

`baseline（全默认 false）→ fixture 回放验证 → host-only（本机 enabled=true）→ enriched（routing/memory 接入）→ stable`。
回滚恒为 `workflowTrace.enabled=false`：trace 管线整体短路，现有 observability 功能不受影响；routing/memory 的 tryPublish 在 service 缺失时静默跳过，向后兼容（设计文档 §14.1）。

## 7. 假设与风险（构建期验证清单）

| # | 假设 | 验证时点 | 失败预案 | 结论/状态 |
|---|---|---|---|---|
| A1 | 子会话 `session/created` 与 `subagent/start` 的到达时序可乱序缓冲解决 | P1 spike（读源码+实测打印） | 以 SessionHeader.parentSession 为准，subagent/start 仅补充 name | ✅ 已关闭：按失败预案落地——以 `session.header.parentSession` 为准，`subagent/start` 仅补 name |
| A2 | memory `exec.callId` 与宿主 `tools/*` 事件的调用 ID 可对齐 | P4 | 降级为 sessionId+operation+时间窗挂载到最近活跃 span | ✅ 已关闭：`exec.callId` 与宿主 `tool.call` 对齐已实现，并有 t10 专项测试 |
| A3 | 旁观事件足以给出 requested model；拿不到则 model.requested 事件留空 | P2 | P2 末评估是否插 `llm/stream` 观察者（waterfall 内仅记录+next()） | ✅ 已关闭：`request/context`+`request/header` 给 requested，`assistant/message.data.message.source` 给 executed，无需 `llm/stream` |
| A4 | workflow 运行的根判定（workflow/start 事件是否存在/需要） | P1 查 `cordis_inspect` | P0/P1 根=聊天 turn；workflow 根延后到 P2+ | ✅ 已关闭：`workflow/*` 宿主事件存在；`rootKind` 扩展位预留在 `traces.root_kind`，工作流根判定本次未实现（根=聊天 turn） |
| A5 | 10 万事件下查询 p95 达标 | P6 | 加索引/分页/物化缓存 | ⏳ 待 P6 soak 实测校准 |

## 8. 明确不做（防范围蔓延）

自动任务拆解、强制 review 门、调度/审批/队列、分布式后端、原始 prompt 捕获、复制记忆正文、在线路由训练、子任务默认展开打扰用户——全部遵循设计文档 §1.1 非目标。
