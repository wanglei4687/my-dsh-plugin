# DSH 三插件改动设计与验证

2026-12-07 · 审核基线 `ab97624`（R1 已按当前工作树的随包 YAML 复核） · Desktop SDK `0.2.3-alpha.2` · 状态：设计待实施，现状验证见第 6 节。

## 1. 审核结论

建议先交付四个可以独立验证的修复：收紧 Memory 看板的访问权限、修正记忆版本恢复、将已更名的 edit 固定目标加入候选目录、补全同一次模型调用里的 usage 字段。完成后再关联路由与执行证据。当前项目已具备混合检索、路由资格过滤、委派反馈、SQLite span 和计费来源，重复建设这些模块会掩盖真正影响个人使用的问题。

本次将《DSH Plugins 与 Mastra 实现对比及改进建议》对照三个插件的随包配置、服务入口、持久层、客户端和测试。下表中的“实际”指当前仓库与隔离测试，随包配置与个人 Desktop 已安装配置可能不同。

| 编号及优先级 | 当前行为与证据 | 影响及改动位置 |
| --- | --- | --- |
| M1 · P0 | JSON 看板校验 owner；独立 HTML 路由注册为 anonymous，直接把跨项目数据写入页面。现有测试明确断言匿名页面包含示例记忆正文。 | 能访问该监听端点的一方可读到记忆。实际可达范围取决于部署。同步修改服务、Desktop 打开方式与旧断言。[服务入口](../../dsh-memory/index.js#L1297) · [客户端](../../dsh-memory/client.js#L486) · [旧断言](../../dsh-memory/test-memory-policy.mjs#L122) |
| M2 · P0 | 在内存 SQLite 中创建 A，再用 B 替代 A。显式回滚到 A 后普通恢复 B，返回成功，默认搜索同时命中 A 和 B。恢复逻辑只向后查找目标的后继。 | 两条相互替代的项目决策可以同时进入下一次回答。应在同一事务中校验整组版本。[恢复事务](../../dsh-memory/storage-sqlite.js#L135) · [现有回滚测试](../../dsh-memory/test-memory-policy.mjs#L315) |
| R1 · P0 · 部分完成 | edit 已改指 `deepseek-official/deepseek-flash`。随包 routes 仍只有 Pro 和 Kimi；文本编辑测试中两者均合格，选择器按 tier-rule 推荐 Pro。 | 待补 Flash 候选并验证 task-rule 命中。resolvePool 只遍历已配置项，缺席目标的诊断仍待实现。[随包规则](../../dsh-model-routing/cordis.patch.yml#L17) · [过滤](../../dsh-model-routing/auxiliary.js#L7) · [选模](../../dsh-model-routing/policy.js) |
| O1 · P1 | 合成一次调用，顶层 usage 只有 total=12，最后一个 usage chunk 含 input=10、output=2、total=12。实际持久化前的投影只剩 total=12。 | 来源已有明细，页面仍显示输入输出未知，缺少输入输出的记录也无法用价目表估价。需按字段合并。[结算](../../dsh-observability/capture.js#L40) · [估价与汇总](../../dsh-observability/database.js#L16) |

### Mastra 官方机制与 DSH 的逐项对照

以下按实际运行环节比较。前表 M1、M2、R1、O1 均由本仓库的实现或样例确认。它们的优先级取决于本地影响。表中列出的 Mastra 能力用于选择后续方案，验收编号对应第 5 节。

| 能力 | Mastra 官方机制 | DSH 现状与设计决定 |
| --- | --- | --- |
| 语义召回的检索对象 | 从历史消息中按语义取 topK，可用 messageRange 带回匹配消息前后的上下文，并按 thread/resource 限定范围。[Semantic Recall](https://mastra.ai/docs/memory/semantic-recall) | DSH 搜索用户或 Agent 保存的事实，已有 FTS5、向量、RRF、project/global 和来源消息 ID。保留事实级检索；详情显示匹配通道与来源。原消息不可用时只显示来源 ID。默认返回完整事实，预算按模型实际接收的渲染文本估算。见 V02、V08。[检索](../../dsh-memory/storage-sqlite.js#L176) · [渲染](../../dsh-memory/index.js#L252) |
| 固定偏好与约束 | Working Memory 支持模板或结构化 schema；结构化更新可局部合并。它与近期消息、语义召回有不同的上下文注入位置。[Working Memory](https://mastra.ai/docs/memory/working-memory) · [Memory Overview](https://mastra.ai/docs/memory/overview) | 现有 autoRecall 允许 Agent 按需调用工具。拟增加显式维护的用户偏好和项目约束，按作用域读取。局部更新需保留其他字段，删除要求明确操作。只有请求组装阶段能证明注入，工具返回的命中数只表示已返回。见 V08、V15。[工具门控](../../dsh-memory/index.js#L579) |
| 长会话压缩 | Observer 消化累积消息，Reflector 整理持续增长的观察日志，会产生额外的模型调用。[Observational Memory](https://mastra.ai/docs/memory/observational-memory) | 当前会话继续由 dsh-context 压缩。未来若需要从对话提炼长期事实，只试做可选候选提取，按来源去重，显式采纳后进入 Memory；单列提取费用与采纳率。见第 4 节。[现有压缩职责](../../dsh-context/README.md) |
| 分类器弃权 | ModelSelectionProcessor 可将分类映射到模型或弃权。配置概率阈值后，缺少概率分布也会弃权；分类器报错时沿用 Agent 配置的模型。[ModelSelectionProcessor](https://mastra.ai/reference/processors/model-selection-processor) | DSH 已先查 task pin，再按 tier 选取；可选 Jev 只在同档有多个候选且允许远端调用时参与。现有阈值 0.7 针对 Jev 响应的 confidence，两种概率口径分别记录。建议细分弃权原因与费用，回到已通过资格过滤的规则结果。见 V04、V12。[选择策略](../../dsh-model-routing/policy.js#L113) |
| 子 Agent 角色与请求控制权 | Agent Controller 可按子 Agent 类型保存默认模型，类型级设置优先于会话的子 Agent 默认值。[Agent Controller](https://mastra.ai/docs/harness/agent-controller) | DSH 的 selector 向主 Agent 推荐模型，原生 subagent 决定实际启动。拟增加可选 role，保留已有 plan/edit/review 的固定规则优先级。Desktop 分别展示指定、推荐、子任务请求与响应报告的模型。见 V04、V06。[委派入口](../../dsh-model-routing/index.js#L271) |
| 调用失败后的回退 | Mastra 的模型函数可按请求上下文返回有序候选，各项可设重试次数。[官方发布说明](https://mastra.ai/blog/changelog-2026-03-16) | DSH 的 auxiliary 路径拥有实际请求，可在规定的错误和输出边界内切换候选。普通委派保留推荐和执行证据。拆开展示“固定模型未入选”“分类器弃权”“已执行第二次请求”，只有最后一种计入调用回退率。见 V04、V07、V12。[辅助流](../../dsh-model-routing/auxiliary.js) |
| 调用链与延迟 | Mastra 按 span 层级查询时延。Agent 级 TTFC 从 run 开始计至首块，模型 TTFT 从 provider 请求开始计至该请求首块。多步生成的汇总受首个被采用的模型调用约束。[Trace 查询与指标定义](https://mastra.ai/reference/observability/tracing/advanced-queries) | DSH 已有 turn/step/model/tool/delegation 及 attempt 级 firstChunkMs。先标明起点、终点、归属与样本数，再新增首段可见文本。保留首块可能是 reasoning 或控制事件的事实。见 V06、V09。[采集与结算](../../dsh-observability/capture.js#L40) |
| 内容采集与存储 | Mastra 可按 span 类型或谓词过滤采集范围；其存储接口覆盖观测、记忆和评测等领域。[Span Filtering](https://mastra.ai/reference/observability/tracing/span-filtering) · [Storage](https://mastra.ai/docs/storage) | 三个插件各自维护 SQLite。复用宿主身份和事件 ID 关联数据，保留 worker 入队前的字段白名单。来源插件中的记忆 preview 和任务摘要不随关联写入观测库。见 V01、V10。[观测绑定](../../dsh-observability/index.js) · [结果提取](../../dsh-observability/capture.js) |
| 反馈与可重复评测 | Feedback 可挂在一条 trace 或指定 span；Datasets 支持固定版本，Studio 可用同一批样例比较模型或策略变动。[Feedback](https://mastra.ai/docs/observability/feedback) · [Datasets](https://mastra.ai/docs/evals/datasets) · [Studio](https://mastra.ai/docs/studio/overview) | DSH 已有按 recommendationId 保存的 accepted/rework，另有中文召回评测。委派评价与调用质量分别归属，离线评测固定题集、模型和策略版本，报告同一道题的基线与候选结果。见 V13、V14。[反馈聚合](../../dsh-model-routing/routing-store.js#L116) · [中文评测](../../dsh-memory/test/eval-zh.mjs) |

**对排期的影响**：首批仍修表中的四个本地问题。第二批先让一次真实委派能查到模型、耗时、费用和记忆返回证据。固定偏好、分类器和 Observer 分别用局部更新正确性、同题配对结果和候选采纳率决定是否启用；目前没有支持默认开启它们的本地测量结果。

## 2. 第一批改动的实现设计

### M1 · 从 Desktop 安全打开记忆看板

1. 让 HTML 和 JSON 入口共同使用宿主认证及 owner 检查。先判身份，再调用 collectWebData。所有含记忆的响应使用 no-store，异常返回通用信息。
2. 默认在已有 Desktop owner 上下文内打开看板，由客户端通过相对路径获取数据。当前按钮调用 window.open(webOrigin + path)，系统浏览器可能没有 Desktop cookie。先用真实 Desktop 验证内部页面可用，再替换旧按钮。外部浏览器缺凭据时只显示登录或拒绝页。
3. 沿用已有 owner 接口返回的数据形状。验收同时覆盖 Desktop 的正常入口、匿名访问和已登录的非 owner。测试使用合成标记，不依赖真实记忆。

### M2 · 每组替代关系至多有一条有效记忆

**不变量**：在同一 project_key 下，一组由 supersedes_id 相连的记录，在同一时刻最多有一条未归档且未过期的记录。全组手动归档时允许零条。全局记录使用 NULL 作用域。

| 操作 | 事务内行为 | 调用方看到的结果 |
| --- | --- | --- |
| 普通恢复，没有其他有效版本 | 恢复目标，按现有规则重设 TTL。 | 沿用现有成功返回形状。 |
| 普通恢复，有其他有效版本 | 读取同组有效成员，保持原状态。 | 沿用 restored=false 与 conflict，列出当前版本和请求版本。 |
| 显式回滚或重新启用指定版本 | 在同一写事务中归档其他有效成员，恢复目标。 | 返回实际归档 ID；工具提示说明恢复较新或较旧版本的效果。 |
| 删除中间版本 | 保持删除语义，事务内将同作用域直接后继接回被删记录的前驱。删除存在多个分支的根时需保留组身份。 | 删除后仍能识别同组剩余记录；搜索看不到已删除正文。 |

建议在 schema v3 增加不可变的 lineage_id，为同组建立 (project_key, lineage_id) 索引。v2 迁移在一个写事务内按同作用域连接分量回填；遍历去重以处理环。指向已删除前驱的多个同域记录可按同一缺失前驱 ID 归组；完全丢失的历史联系保留为未知。新建记忆取得新组 ID，替代写入继承组 ID。删除根时剩余记录依靠组 ID 保持关联。TTL 的有效性随时间变化，应在事务中使用同一 now 判定。保留已有内容唯一索引和 FTS 触发器。

历史数据若已有多个有效版本，迁移保留内容和归档状态，并在 owner 页列出冲突。默认检索暂时隐藏冲突组，显式选择版本后恢复可检索。这是针对旧数据的产品取舍，界面须给出受影响组数和解决入口。工具层保持 trigger 和 autoSave 门控，冲突修复沿用显式操作。

### R1 · 让固定模型与候选目录一致

本次改动将 edit 目标从 `deepseek-official/deepseek-v4.1-flash` 更新为 `deepseek-official/deepseek-flash`。逐项解析当前随包 YAML 后，4 个固定规则中有 3 个能在 routes 找到对应的 provider/model。下表为运行 resolvePool 和 pickRoute 得到的推荐结果。输入为 8,192 token、需要工具的文本任务，两条现有 route 的元数据由测试替身提供，按随包配置关闭 Jev。

| 任务 | 当前固定目标 | 目标在 routes 中 | 实际推荐及原因 |
| --- | --- | --- | --- |
| plan | moonshotai/kimi-k3 | 是 | Kimi K3 · task-rule |
| review | deepseek-official/deepseek-v4-pro | 是 | DeepSeek V4 Pro · task-rule |
| edit | deepseek-official/deepseek-flash | 否 | DeepSeek V4 Pro · tier-rule |
| unknown | deepseek-official/deepseek-v4-pro | 是 | DeepSeek V4 Pro · task-rule |

完成 R1 的配置验收需要将 `provider: deepseek-official`、`model: deepseek-flash` 的候选加入 routes，按宿主元数据核实工具能力和上下文窗口，再以同样输入验证实际返回 `reason=task-rule` 和该模型。保留通用发布检查，逐项校验所有固定目标。上述结果验证仓库随包策略；已安装 Desktop 的有效配置、提供方对该 ID 的解析和真实模型调用均未在本次测试中验证。

- 在 policy.js 统一解析 taskModel 的字符串和对象写法，供配置检查、选模及审计使用。含斜杠的模型 ID 用对象形式保存，避免 provider 与模型命名空间混淆。
- 区分静态 `pin-not-configured` 与运行时的 `unauthorized`、`metadata-unavailable`、`tools-required`、`images-required`、`context-too-small`。保留 resolvePool 对候选记录的第一条拒绝原因。
- 保留 reason、route、requestedModel、rejected，新增可选 pinStatus。启动时做静态校验，执行时按当前授权、隐私、能力及预算重新过滤。旧事件缺字段显示“原因未知”。随包 respectHostAuthorization=false 使用插件候选清单；开启该项后额外与宿主允许列表取交集。原生子 Agent 的最终启动结果仍由宿主决定。
- Desktop 默认显示一行“edit 指定 Flash → 推荐 Pro（Flash 未配置）”。仅在辅助流真正开始第二次调用时显示“已回退调用”。普通主会话 shadow 保持“仅观察”，无候选时展示发生在哪个阶段。

### O1 · 每个调用独立结算 usage

按同一次已提交的 assistant/message 或 assistant/attempt 处理。顶层每个有效非负整数字段优先；缺失字段从最近的可比较累计 usage 快照补齐。输入输出或总量有冲突时优先采用顶层，并记录低基数字段冲突标志。仅在确认同一口径的累计快照中补字段；增量和语义未知的计数保留未知。显式零是有效值。区分供应商给出的 total 与按宿主口径推算的 total，推算放在合并之后。多次累计快照禁止相加。

费用保留 provider 金额优先、缺少金额时使用请求时点生效的价目表、币种分别汇总的现有行为。模型仅有 requested 时标明估算依据；输入输出或缓存计价口径不足时标注估算覆盖情况。重复事件经现有 (profile,sid,version,source,seq) 去重。旧记录未保存原始 stream，缺失字段继续显示未知，新增覆盖率按采集时间比较。

## 3. 第二批改动：关联一次委派中的决策、执行和记忆

**示例**：用户要求“规划修改、实现并复核”。主会话当前选择 Kimi；如实际发起 edit 子任务，选择器记录指定模型及最终推荐，子会话 descriptor 记录请求模型，每次已提交模型响应分别记录其来源。一次委派可包含多轮、多次调用，详情按调用展开。当前默认配置下 plan 和 review 的固定规则只约束调用选择器的子任务。

| 信息 | 权威来源及关联键 | 数据缺失时的表现 |
| --- | --- | --- |
| 策略指定、推荐、反馈 | Routing：policyId、selector 的 toolCallId、recommendationId、task、route 和最后一次 verdict | 没有合格候选也保留决策 eventId。没有反馈只计入待评价。 |
| 子任务请求 | 子会话自身 descriptor，校验 recommendationId、parentSession 及子会话来源 | 只有推荐时显示“尚无启动证据”；同一标记多个子会话单列或标为歧义。 |
| 响应报告的模型 | Observability：同一 profile 和子会话、格式版本、turn、step、已提交事件 seq；取 message.source | 显示“请求模型已知 / 响应模型未知”。提供方未披露的内部转发不可推断。 |
| 记忆返回 | tools/result 的 callId 对应工具 span，附 mode、fallback、条数、估算 token 和截断标志 | 显式区分零命中、工具错误、未采集；每次返回单独归属。 |
| 辅助模型调度 | Routing：logicalId、attempt、dispatched、outcome | 第二次尝试有单独记录才计入实际回退；与 shadow 模拟分开。 |

**实现路径**：第一步沿用 Observability 的 capture.tool、capture.event 和 links，先在只读 timeline 的父子详情中展开相关调用。保持 Routing、Memory、Observability 三个 SQLite 文件各自写入。跨插件补充字段优先放进现有工具结果 schema，由 capture.tool 的白名单提取。若运行时有无法经工具结果承载的辅助事件，再增加可选的进程内事件订阅；先在 Desktop SDK smoke 验证注册和卸载。监听器缺席、writer 队列满或事件晚到只影响诊断。

| 增量契约（拟议 v1） | 要求 |
| --- | --- |
| 身份与幂等 | 使用 schemaVersion、source、eventId、eventType、occurredAtMs 和宿主可证明的定位字段。生产者重投同一事实时复用 eventId。宿主事件以原 seq 定位，辅助调用以 logicalId + attempt 定位。 |
| 投影 | 沿用 profile、sid、version；按证据附 turn、step、callId、recommendationId。可派生 turn 级 traceId。跨子会话用已有显式 link；同一会话并发时禁止靠时间相邻猜父节点。缺少必需定位字段只记未关联计数。 |
| 内容与版本 | 按事件类型定义标量、有限枚举和上限。Memory 的 topHits 带 preview，Routing 可保存 120 字符任务摘要，这两项均留在来源插件。观测侧只收白名单字段。未知版本计数并跳过，旧版查询可忽略新增字段。 |
| 汇总 | 一次模型尝试只有一个费用来源。推荐记录、父会话引用和子会话跳转只作关联。selector 调用远端 Jev 时可能产生 decisionCostUsd，按路由决策单列；同一笔费用在跨插件视图中只计一次。模型耗时取本次调用起止，父轮次耗时取墙钟；并发子调用时长分别呈现。 |

**延迟在界面上的含义**：保留现有 firstChunkMs 并标注“模型调用首块”，起点是宿主的 assistant-stream start，终点是已提交 stream 的首块时间。只有验证 start 与 provider 请求起点一致时，才可与 Mastra 的模型 TTFT 对比。拟增加的 firstVisibleTextMs 从同一调用起点计至首个非空、用户可见的文本片段。若展示“整轮首块”，另取本轮 turn/start 和本轮首个模型流块，两端缺一即显示未知。工具专用响应可有首块且无可见文本。分位数按指标分别显示样本数。[Mastra 延迟定义](https://mastra.ai/reference/observability/tracing/advanced-queries)

**记忆返回预算**：新增可选 recallTokenBudget，仅对已通过作用域、归档和 TTL 过滤的候选生效。沿用 RRF 顺序，然后对最终 renderSearch 文本（含 ID、标签、换行和截断提示）估算 token；同时执行现有 4,096 码点保护。预算不足时保留能容纳的完整条目，记录 returnedCount、budgetSkipped、estimatedReturnedTokens 和估算方法。零命中和有候选但预算不足须显示不同文案。缺少宿主 tokenMeter 时使用版本化本地估算并标注。工具结果能证实“已返回”；未来有请求组装证据时才显示“已进入模型请求”。

## 4. 后续增强的启动条件

| 增强 | 最小可交付设计 | 首次启用条件 |
| --- | --- | --- |
| Task + Role | selector 增加可选 role（planner/executor/reviewer）。旧调用沿用 taskModel。明确任务 pin 优先，其次合格的角色偏好，最后现有 tier/Jev 规则。输出记录匹配规则。 | 固定样本包含同一 task 的不同角色、冲突 pin、不可用首选以及缺 role。每条都能解释选择原因。 |
| Provider 健康和评分 | 只对已合格候选排序。可对插件主动发起的辅助调用设置短时冷却，按 provider/model 及失败类别计数，半开仅允许一次探测。用户取消和上下文超限单列。保留当前“首个 chunk 后停止自动重试”。 | 受控时钟覆盖 429、5xx、超时、取消、半开和恢复。只有来源可靠的 attempt 成本/耗时和人工反馈进入离线回放。数据不足时退回固定策略。 |
| 分类缓存和个人评估 | 优先重用规则。缓存分类结果，键包含策略版本、角色、候选能力快照与隐私范围，读取后重新做资格过滤。沿用 accepted/rework，可补 task、role、实际模型、样本数及评价覆盖率。 | 固定一组中英文个人任务，对旧策略与候选策略做配对回放，报告接受率、成本、耗时、样本数和未评价比例。新策略先以 shadow 观察，人工确认后启用。 |
| Working Memory | 首版只允许用户显式维护短小的固定偏好或项目约束，保留 global/project、来源、修改与删除。旧记录继续按原方式检索。 | 打开后验证总预算、项目切换、编辑立即生效、删除后不再返回。 |
| Observer / Reflector | 作为可选候选提取器，按来源会话、消息和提取版本去重。草稿保存于独立候选集合，显式采纳后才进入正式记忆。跨项目访问遵循现有可见性，反思结果也走同一审核步骤。 | 在用户授权的固定本地语料上记录候选数、采纳率、重复率、额外 token 和延迟，再决定是否启用。dsh-context 继续拥有当前会话压缩职责。 |

## 5. 验收矩阵

每例使用临时数据库、合成内容和固定的模型响应。下列为**改动后的验收条件**，实际已执行项见第 6 节。涉及路由规则的用例同时断言工具返回、持久记录和页面显示，避免只修 UI。

| 用例 | 操作或输入 | 通过条件 |
| --- | --- | --- |
| V01 · 看板权限 | 以 owner、非 owner、无身份分别打开 JSON 和 HTML，再从 Desktop 按钮进入。 | owner 正常看到合成记录；匿名被宿主拦截、非 owner 被拒绝。拒绝响应均无正文标记、项目路径或注入数据。Desktop 正常入口可用。 |
| V02 · 双向恢复 | A→B→C，回滚到 A，普通恢复 C，再显式切到 C；在另一项目创建相似记录。 | 普通恢复返回与 A 冲突，显式操作后每个搜索模式只见 C；其他项目记录状态相同。 |
| V03 · 迁移和并发 | v1/v2、空库、分支、缺失前驱、历史双有效、删除根/中间节点、两连接同时恢复，事务中途失败后重开。 | 重开迁移幂等；有效成员至多一条或进入待处理组；正文与 FTS 可核对；失败操作完整回滚，其他组可用。 |
| V04 · 固定路由 | 读取实际随包 YAML；分别构造模型缺席、metadata 不可用、授权拒绝、图片不支持以及完全合格。两种授权模式各跑一次。 | 随包所有 pin 均能匹配候选，合格的文本编辑任务返回 deepseek-official/deepseek-flash 和 task-rule。个人配置有缺项仍可启动；调用返回明确原因；硬性过滤之后才应用 pin。 |
| V05 · 使用量 | 顶层 total=12，流中 10/2/12；再测显式零、部分重叠、冲突、币种不同、无价格、两条重复累计快照及重复投递。 | 标准样例显示 10/2/12，一次尝试；未知与零不同；实际和估算分栏，币种分组；冲突可见，重复事件不增加用量。 |
| V06 · 委派与关联 | 同一父会话并发两子任务，推荐 A、请求 B、响应 C；另一路缺响应来源；重放 descriptor 并重启插件。 | 每个子任务能查看自己的模型尝试，A/B/C 各有来源；缺证据留空；同标记歧义不会错连，汇总无重复费用。 |
| V07 · 回退与取消 | 辅助调用在首块前返回 429 后第二候选成功；另测首块后 5xx、工具片段后失败、用户取消、shadow 假设。 | 第一例有两个同 logicalId 的 attempt。其余均无自动重放；shadow 的候选变化对调用次数和费用贡献为零。 |
| V08 · 召回预算 | 中文、英文、emoji、长标签、预算边界及预算不足首条，重复执行 keyword/semantic/hybrid；停 embedding 后触发允许的降级路径。 | 全部返回满足所声明的估算预算与码点上限；截断和零命中可区分；正常预算及原配置下既有检索结果保持兼容。 |
| V09 · 时间与费用证据 | 设 turn/start=900、模型流 start=1000、首个 reasoning 块=1050、可见文本=1200、finish=1500 毫秒，另测工具专用、缺 start、同轮第二次调用。 | 整轮首块 150 ms、该调用首块 50 ms、该调用首段可见文本 200 ms、调用耗时 500 ms。第二次调用另算；缺证据留空，工具专用样本不进入可见文本分位数。 |
| V10 · 隔离与保留 | 三插件分别单独运行、全部运行、中途卸载其一；投递未知版本、重复事件，制造 writer 丢弃和跨 retentionDays 的数据。工具输入与回复附独特合成标记。 | 主任务结果一致；只读页展示缺失/丢弃；重复数据与已过期关联不进入汇总；观测持久数据及错误日志均无正文标记。 |
| V11 · 性能与质量 | 在同一机器以本地固定模型交替运行开/关两组，覆盖普通请求、记忆工具及委派；预热后每组至少 100 个终态轮次。同时以相同模型版本与语料比较中文检索基线。 | 报告分场景 p95、样本及异常数；沿用原设计端到端 p95 增幅低于 5% 的目标。固定语料跨项目和已被替代记录泄漏均为 0，报告 Top-3 命中数和退化用例。 |
| V12 · 分类器弃权 | 在同档有两个合格候选时用 mock 分别返回缺 confidence、0.69、0.70、未知候选和超时；再使用 localOnly 或无合格候选。 | 前两例沿用合格规则结果，0.70 的有效选择可生效；未知候选和超时有可区分的原因。localOnly 或空池发出零个远端分类请求。单次有金额的决策只计一次费用，弃权不计为模型重试。 |
| V13 · 反馈归属 | 一个委派有两次模型调用；先标记 rework，再改为 accepted。另设一个已完成但未评价的委派。 | 同一委派最新 verdict 计一次。此例委派接受率为 1/1，评价覆盖率为 1/2。委派 verdict 不复制给两次调用，逐调用质量可以是未知。 |
| V14 · 同题策略比较 | 固定题集版本、caseId、输入及能力快照，对基线和候选策略各跑一次；含中文检索、编辑和复核。模拟其中一题缺执行记录。 | 每题保留策略版本、期望行为、实际决策、执行与成本证据。按 caseId 配对，披露缺证据数和分母；仅有 shadow 推荐时只能比较路由差异。 |
| V15 · 固定偏好 | 在 global 保存语言偏好、项目 A 保存格式约束。更新语言偏好，切换到项目 B，再显式删除全局偏好。 | 局部更新保留项目 A 的其他字段；项目 B 只读取其可见范围。删除后新请求不含已删偏好；注入证据须来自请求组装测试。 |

建议分别在现有 test-memory-policy.mjs、routing.test.js、routing-store.test.js、observability.test.js 增补对应回归；跨插件部分使用同一个宿主会话 fixture、三个独立临时库。Desktop 实机验收保留 owner 正常入口、一次真实委派和一个缺失来源的样例即可。记录提交号、宿主版本、策略指纹、数据库 schema、模型版本、命令和实际输出，便于对照。

## 6. 已执行的基线验证

| 项目 | 本次结果 | 能证明的范围 |
| --- | --- | --- |
| 三插件确定性测试 | Node v26.14.0，66 通过、0 失败、0 跳过。 | 现有断言成立。其中一项明确期待匿名 HTML 包含记忆，所以全绿不能作为 M1 的验收结果。 |
| Electron SDK smoke | 已通过。SDK 回报 0.2.3-alpha.2；session、projection、writer 与模拟 owner 请求通过。 | 包内 SDK 可运行该插件；脚本使用替身 webServer，未验证实际 GUI 或浏览器登录态。 |
| 隔离边界检查 | 当前存储实现恢复 B 后检索得到 A、B 两条；部分 usage 样例只得到 total=12。 | 分别确认 M2、O1 的实现行为。未连接第三方模型，也未改动个人数据库。 |
| R1 工作树复核 | 直接解析随包 YAML 并运行配置校验、候选过滤与选模。配置格式校验通过，固定目标匹配 3/4；edit 推荐 Pro，原因为 tier-rule。路由插件现有 54 项测试全部通过。 | V04 的随包静态一致性与 Flash 命中条件仍待满足。通过的路由回归用例未覆盖当前随包 pin 与候选目录的这个组合。 |
| 中文语义评测 | 已尝试，嵌入服务探活失败，脚本退出码 2。 | 本次环境访问本地 Ollama 端点失败，未取得检索质量分数；真实 embedding E2E 也未计入通过项。 |
| 新功能、性能和现场账单 | 待对应阶段实现后执行 V01–V15。 | 本次没有实测新的首个可见文本指标、端到端性能、真实提供方账单或个人反馈改进幅度。 |

从仓库根目录运行基线：

```sh
node --test dsh-memory/test-memory-policy.mjs dsh-model-routing/test/*.test.js dsh-observability/test/*.test.js
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-observability/test/desktop-smoke.mjs
```

本地 Ollama 与 qwen3-embedding:0.6b（1024 维）可用时，补跑以下两项。中文评测脚本报告指标；即使退出码为 0，也需要查看逐模式的过时命中数、跨项目命中数及 Top-3 命中数。

```sh
node dsh-memory/test-e2e.mjs
node dsh-memory/test/eval-zh.mjs
```

## 7. 交付顺序与回退

1. **首批四个独立改动。** M1 同时交付 owner 页面与 Desktop 入口；R1 已完成目标 ID 更新，剩余候选配置以 V04 为验收依据；O1 可单独发布。M2 先用 v2 测试副本演练升级与并发恢复，再开放显式修复入口。合并依据为 V01–V05 对应行及现有 66 项回归。
2. **第二批先丰富只读详情，再开预算。** 先用已有宿主事件完成 V06、V07、V09、V10，再以可选配置发布 token 预算，比较 V08、V11。未配置新预算时沿用原输出行为。小流量验证可只在隔离 Desktop profile 开启。
3. **回退按插件执行。** UI 或新增关联有误可关闭增强展示，保留原有投影；预算和角色规则移除相应可选配置即可恢复旧策略。M1 回退使用已认证 Desktop 查看入口。M2 升级前用 SQLite 在线备份或关闭连接后建立一致快照，并校验可打开；旧版只接受 schema v1/v2，降级前恢复升级前副本。升级后新增的记忆须先另存、核对后再降级。
4. **最后决定是否做分类器和 Observer。** 以实际人工反馈覆盖、召回质量和额外耗时作为依据，分类器启用前通过 V12–V14；固定偏好启用前通过 V15；Observer 按第 4 节统计候选采纳率和额外费用。
