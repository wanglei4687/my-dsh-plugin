# Workflow Trace Tree — 总规划（Master Plan）v1

> 上游文档：`docs/archive/workflow-trace-plan.md`（实现方案，技术决策 D1–D9）、`docs/ui/workflow-trace-ui-design.html`（UI/图标设计稿）、`~/Downloads/workflow-trace-implementation.html`（原始设计文档）。
> 本文档是三者的执行总纲：**做什么、谁来做、按什么顺序、怎么验收**。

## 1. 目标与范围

把 dsh-observability 升级为证据驱动的本地 workflow trace：一棵"根运行 → 子代理 → 模型/工具调用"的可持久化证据树；routing/memory 按显式 ID 可选 enrichment；review verdict 进 span；桌面端提供 Trace 列表/树/详情抽屉 UI。

**铁律**（来自设计文档，全程有效）：
- 只落元数据：不记 prompt、工具参数、响应正文、记忆正文（memory preview 明确排除）、home 绝对路径
- `workflowTrace.enabled` 默认 false（opt-in）；routing/memory 不硬依赖 trace 服务，缺失静默跳过
- 不读其他插件的数据库；不改路由策略；合成任务组仅是展示对象，绝不伪造 span
- 契约先冻结（P1），之后 producer 才可动工

## 2. 已完成（P0 + 设计）

| 项 | 产出 | 状态 |
|---|---|---|
| Phase 0 侦察 ×3 | SDK 能力矩阵、observability 现状、routing/memory 发布点（file:line 级证据） | ✅ |
| 实现方案 | `docs/archive/workflow-trace-plan.md`（D1–D9、六阶段、测试映射、风险登记） | ✅ |
| UI/图标设计 | `docs/ui/workflow-trace-ui-design.html`（9 图标、状态/verdict 映射、列表/树/抽屉/空态、规范速查） | ✅ 待用户确认 |

## 3. 工作流全景（阶段 → 轮次）

```
已完成:  P0 侦察 ──→ 实现方案 ──→ UI 设计
待执行:
轮次 1   P1 契约冻结          lead 主笔 + contract-review 复核
轮次 2   P2 host 管线  ∥  P4a routing 发布  ∥  P4b memory 发布   (三个独立目录)
轮次 3   三个 review 并行 → 修复（≤2 轮）
轮次 4   P3+P5 UI 与 review 链接（dsh-observability/client.js + index.js forge 订阅）
轮次 5   trace-ui-review → 修复
轮次 6   lead 集成验收：全测试套件 + 端到端冒烟 + P6 soak 脚本
```

并行规则（设计文档 §11，严格执行）：
- 契约冻结（轮次 1 结束）是 P4 的前置；UI 开工（轮次 4）以 P2 API 落地为前置
- 同一轮次内，edit 子代理只许动**各自独立的插件目录**，文件级归属在派发时写死
- review 一律用**全新只读子代理实例**，不得复用 edit 会话；reviewer 只审不改
- review 打回 → 由原 edit 子代理修复，**最多 2 轮**，超限升级给用户裁决

## 4. 子代理花名册

| 轮次 | 子代理 | 角色 | 模型 | 文件归属（写死） | 产出 |
|---|---|---|---|---|---|
| 1 | —（lead 主笔） | 契约作者 | kimi-k3 | `docs/trace-contract.md`（新）、fixture 示例 | TraceEnvelope v1、SpanKind/EventKind、状态机、ID 规则、DDL 定稿、UI 规格并入（图标映射表、locale key 族） |
| 1 | `contract-review` | review | deepseek-v4-pro | 只读 | 对照设计文档+侦察证据逐条验证契约 |
| 2 | `trace-host-edit` | edit | deepseek-flash | `dsh-observability/{capture-trace.js(新),database.js,writer.js,writer-worker.js,index.js,cordis.patch.yml,test/trace.test.js(新)}` | host 捕获管线+存储+API+ingest service |
| 2 | `routing-producer-edit` | edit | deepseek-flash | `dsh-model-routing/index.js`（发布点 :399-401）+ 其 test | routing.decided 推送（含 decisionEventId/recommendationId/requested/recommended/reasonCode/mode） |
| 2 | `memory-producer-edit` | edit | deepseek-flash | `dsh-memory/index.js`（:595-622）+ 其 test | opId 生成 + memory.completed 推送（剔除 topHits preview） |
| 3 | `trace-host-review` | review | deepseek-v4-pro | 只读 dsh-observability | 按 P2 门禁验收（含乱序/重启/孤儿用例） |
| 3 | `routing-producer-review` | review | deepseek-v4-pro | 只读 dsh-model-routing | 契约符合性+静默降级 |
| 3 | `memory-producer-review` | review | deepseek-v4-pro | 只读 dsh-memory | 契约符合性+隐私（preview 不得出现） |
| 4 | `trace-ui-edit` | edit | deepseek-flash | `dsh-observability/client.js`（+locale key）+ `index.js`（forge/review-changed 订阅，P5） | Traces 视图（列表/树双模式/抽屉/空态）+ review.result span |
| 5 | `trace-ui-review` | review | deepseek-v4-pro | 只读 dsh-observability | 对照 UI 设计稿逐项验收 + en/zh parity |
| 6 | —（lead） | 集成 | kimi-k3 | 全部 | 最终 diff 复核、全测试、端到端冒烟、soak 脚本 |

模型路由沿用本会话已验证惯例：edit 用 `deepseek-flash`、review 用 `deepseek-v4-pro`（均经 `select_subagent_model`，`localOnly:false`）。每个 edit 子代理的 prompt 自带：契约文件路径、UI 设计稿路径、验收命令（`node --check` / `npm test` / locale parity 脚本）、禁止事项（不动其他目录、不跑 git 变更命令）。

## 5. 阶段门禁与测试映射

| 阶段 | 门禁（全部满足才放行下一阶段集成） | 测试 |
|---|---|---|
| P1 | 契约评审通过；fixture 覆盖 9 种 SpanKind + 5 种 span 状态 + 4 种 verdict | — |
| P2 | 真实会话产生嵌套 span 落库；重启后 trace 完整；乱序/重复事件幂等；stale→incomplete 扫描工作；API owner-only | T01/T02/T03/T04/T07/T08/T11/T12/T13 |
| P4 | routing/memory 卡片出现在 span 上；插件未启用时 observability 零报错；隐私字段零落库 | T09/T10/T14 |
| P3+P5 | 列表/树/抽屉符合设计稿；任务分组↔运行时视图切换正确；低级调用默认折叠；verdict 映射正确（unknown≠pass）；en/zh parity | T05/T06/T15/T16 |
| P6 | 性能预算实测：enqueue p95<2ms、trace 查询 p95<150ms@10 万事件、树交互 p95<100ms@1000 span；不达标先记录再优化 | 性能三项 |

## 6. 文件改动总账（全项目）

| 目录 | 文件 | 阶段 | 改动类型 |
|---|---|---|---|
| docs/ | trace-contract.md | P1 | 新增 |
| dsh-observability/ | capture-trace.js | P2 | 新增（~300 行：D3 派生规则、活跃 span 映射、乱序缓冲、stale 扫描） |
| dsh-observability/ | database.js | P2 | 加三表 DDL + user_version 迁移 + 树查询 + 保留级联 |
| dsh-observability/ | writer.js / writer-worker.js | P2 | trace 批量写（2048/64/250ms 预算） |
| dsh-observability/ | index.js | P2+P5 | 事件订阅、`ctx.provide('workflowTrace')`、两条路由、配置校验、forge 订阅 |
| dsh-observability/ | cordis.patch.yml | P2 | workflowTrace.* 配置块（默认全关） |
| dsh-observability/ | client.js | P3 | +Traces 视图（第 4 tab）、9 图标内联、locale 新 key（en/zh 同步） |
| dsh-observability/ | test/trace.test.js | P2 | 新增（契约 fixture + 树形状断言） |
| dsh-model-routing/ | index.js (+test) | P4 | +~40 行 tryPublish 封装，发布点 :399-401 |
| dsh-memory/ | index.js (+test) | P4 | +~50 行：opId 生成 + instrumentTool 发布，剔除 preview |
| docs/ | shared-ui-kit.js | P3 按需 | 仅当树视图需要新原语时增补，并同步 4 份内联副本 |

## 7. 风险与假设登记（继承实现方案 §7）

| # | 假设/风险 | 验证时点 | 预案 |
|---|---|---|---|
| A1 | 子会话 `session/created` 与 `subagent/start` 时序 | P1 spike | 乱序缓冲；以 SessionHeader.parentSession 为准 |
| A2 | memory `exec.callId` ↔ 宿主 tools 事件 callId 对齐 | P4 | 降级 sessionId+operation+时间窗挂载 |
| A3 | 旁观事件能否拿到 requested model | P2 | model.requested 留空；必要时 P2 末插 llm/stream 只读观察 |
| A4 | workflow 根判定事件 | P1 查 cordis_inspect | workflow 根延后，P0/P1 根=聊天 turn |
| A5 | 10 万事件性能 | P6 | 索引/分页/物化缓存 |
| R1 | review 打回循环失控 | 全程 | ≤2 轮硬上限，超限升级用户 |
| R2 | 同目录并发编辑冲突 | 轮次 2/4 | 文件归属写死 + lead 集成前 `git status` 全量核对 |

## 8. 发布与回滚

`baseline（默认全关）→ fixture 回放 → host-only（本机 enabled=true）→ enriched（producer 接入）→ stable`。
任意阶段回滚 = `workflowTrace.enabled=false`；routing/memory 推送端在服务缺失时静默跳过，向后兼容不受影响。

## 9. 验收清单（最终交付时逐项打勾）

- [x] T01–T16 覆盖对账：T01/T02/T05/T06/T08/T09/T10/T13/T14/T15 已由 node --test 覆盖；T03/T04/T07/T11/T12/T16 未单独自动化（T11/T12 的 reason 映射逻辑随 t01/t08 间接覆盖，无专项断言）
- [x] 敏感字段零落库（DB/日志/UI/导出 grep 验证）——review 已验证 + denylist 21 键逐键断言测试
- [x] 旧库迁移幂等 + 降级恢复（T13）——t13-dupe-end 重复结束/幂等 + 迁移测试（user_version 0→1）
- [x] 三插件现有测试套件全绿：dsh-observability node --test 34/34、dsh-model-routing 86/86、dsh-memory 20/20（含 6 个 trace-publish 用例）；desktop-smoke Electron 通过
- [x] en/zh locale parity（真解析对比）——104 个 trace_* key en/zh 对齐
- [x] UI 与设计稿逐节核对（图标、映射、双视图、抽屉、空态）——trace-ui-review 逐节核对通过；已知偏差 2 项（列表首列显示 sessionId 短码而非会话标题、token/时长单位未 i18n），见 `docs/ui/workflow-trace-ui-design.html` 实施状态块

---

## 10. 执行进度（2026-12-08 更新）

- [x] 轮次 1：契约 v1 冻结（两轮 contract-review，S1–S4+NEW-1/2 全修）→ `docs/trace-contract.md`
- [x] 轮次 2：三并行 edit——trace-host（27 测试）、routing-producer（86 总）、memory-producer（20 总）
- [x] 轮次 3：三并行 review 全 APPROVE；host 4 should-fix → trace-host-fix 修复（F1 队列解耦/F2 denylist 21 键/F3 fixtures 对齐 §11/F4 环与自父测试/F5 occurredMs 取整/F6 死代码），34/34 绿 + desktop smoke 过
- [x] 轮次 4：trace-ui-edit（Traces tab：列表+双树+抽屉+空态，104/104 locale parity，11 组 headless 冒烟）
- [x] 轮次 5：trace-ui-review APPROVE，1 should-fix（verdict title 错配）已修并复验
- [x] 轮次 6 集成验证：obs 34/34、routing 86/86、memory 20/20（含 6 个 trace-publish 用例）；改动面审计符合预期
- [ ] P6 真机 soak：需启用 `workflowTrace.enabled=true` 并重载插件后实测（等用户操作）
