# 多模型候选与模型启停修改方案

日期为 2026-12-09。本文件记录待实施方案，涉及配置格式、选择行为、界面展示和验证要求。

## 目标与现状

当前 `routes` 已支持多个 provider/model 端点，`taskModel` 为任务指定单个模型，`editModels` 为常规和复杂编辑指定首选模型。当前实现缺少逐端点启停，以及任务对应多个候选时的顺序、评分和回退规则。

本方案增加以下能力。

- 使用 `routes[].enabled` 停用一个或多个模型。
- 为任务配置候选列表，选择按顺序优先或按 V2 评分排序。
- 指定候选耗尽时是否允许进入其余候选池。
- 保持现有字符串及 `{ provider, model }` 绑定的兼容性。
- 在路由页面展示启停状态、任务策略和排除原因。

模型以 `provider + model` 唯一标识。同一个模型通过不同 provider 接入时，可分别启停。

## 模型启停

在现有完整路由条目中增加 `enabled`。省略时默认 `true`，仅接受布尔值。下面为字段修改示例，其余能力、评分和上下文配置沿用原条目。

```yaml
routes:
  - provider: openrouter
    model: openai/gpt-6.2-sol
    enabled: true
    # 沿用该条目的其他配置

  - provider: openrouter-anthropic
    model: anthropic/claude-sonnet-5.5
    enabled: false
    # 沿用该条目的其他配置
```

| 情况 | 预期行为 |
| --- | --- |
| `enabled: true` 或省略 | 进入授权、能力、容量及其他约束筛选 |
| `enabled: false` | 从插件的新路由选择中排除，记录 `model-disabled` |
| 固定绑定指向停用端点 | 记录排除原因，执行任务回退规则 |
| 多个端点停用 | 分别排除，其余候选正常参与 |
| 全部候选不可用 | 返回无可用模型及排除原因 |
| 重新启用 | 恢复参与选择，继续使用已有历史数据 |

启停检查放在元数据读取之前。子 Agent 推荐、辅助任务路由、辅助请求重试和 shadow 比较都应使用同一启停规则。

开关作用于当前插件的候选选择。主 Agent 默认模型由宿主配置管理，已经开始的调用继续完成。第一版通过修改 YAML 并重新加载配置生效。

## 任务候选与选择策略

扩展 `taskModel`，在现有单模型写法之外支持策略对象。

```yaml
taskModel:
  plan:
    candidates:
      - moonshotai/kimi-k3.1-pro
      - moonshotai/kimi-k3.1-pro-highspeed
      - openrouter/openai/gpt-6.2-sol
    strategy: priority
    fallback: eligible

  design:
    candidates:
      - openrouter-anthropic/anthropic/claude-sonnet-5.5
      - openrouter/openai/gpt-6.2-sol
      - moonshotai/kimi-k3.1-pro
    strategy: priority
    fallback: none

  debug:
    candidates:
      - openrouter/openai/gpt-6.2-sol
      - deepseek-official/deepseek-v4-pro
      - openrouter-anthropic/anthropic/claude-sonnet-5.5
    strategy: ranked
    fallback: eligible

  review: deepseek-official/deepseek-v4-pro
```

候选元素复用现有模型目标格式，接受字符串或 `{ provider, model }`。字符串在第一个 `/` 处分割，后续内容完整保留为模型 ID。

| 参数 | 语义 |
| --- | --- |
| `strategy: priority` | 按列表顺序选择第一个满足约束的模型 |
| `strategy: ranked` | 在指定列表内部通过 V2 权重评分选择 |
| `fallback: eligible` | 列表中无可选模型时，进入其余已启用候选池，应用当前引擎规则 |
| `fallback: none` | 将列表作为该任务的候选范围，无可用模型时停止推荐 |

新策略对象应显式提供 `candidates`、`strategy` 和 `fallback`。候选列表必须非空，禁止重复端点，引用需存在于 `routes`，允许引用已配置但停用的端点。旧单模型配置继续保留现有的缺失引用诊断行为。

`priority` 沿用固定绑定语义。V2 中优先候选仍受授权、图像、上下文、预算和冷却约束。`ranked` 列表内部的模型还需满足质量门槛及适用的层级规则。不能将整个 `ranked` 列表标为固定绑定，否则会绕过质量门槛。

池外回退仍受启停、宿主授权、能力和容量等约束限制。`strictModel` 与候选范围共同约束结果，禁止通过池外回退绕过显式的严格模型要求。

## 引擎兼容行为

| 引擎 | 返回推荐 | 对比记录 |
| --- | --- | --- |
| `v1` | 按列表顺序选择，遵守候选范围与回退设置 | 记录选择及排除原因 |
| `v2-shadow` | 按 V1 路径选择 | 记录 V2 按配置策略计算的结果 |
| `v2-active` | 对启用 V2 的任务执行 `priority` 或 `ranked` | 记录实际选择及 V1 基线 |

`v2.activeTasks` 范围外的任务继续按 shadow 路径处理。旧单模型绑定等价于单候选的 `priority + eligible`。

`ranked` 在 V1 中按候选顺序执行，在 shadow 中记录评分对比，在 active 中正式使用评分。页面应展示配置策略及本次实际采用的策略。

## 编辑任务

`editModels.routine` 和 `editModels.complex` 复用相同候选格式。

```yaml
editModels:
  routine:
    candidates:
      - deepseek-official/deepseek-flash
      - moonshotai/kimi-k3.1-pro-highspeed
    strategy: priority
    fallback: eligible

  complex:
    candidates:
      - deepseek-official/deepseek-v4-pro
      - openrouter/openai/gpt-6.2-sol
      - openrouter-anthropic/anthropic/claude-sonnet-5.5
    strategy: ranked
    fallback: eligible
```

旧格式 `editModels` 在 V2 中继续作为软偏好。新对象格式按显式策略执行。存在 `taskModel.edit` 时，继续优先使用该任务绑定。

解析层需要保留旧编辑偏好与新显式策略的区别，避免升级后将原有软偏好变为强制优先级。

## 代码修改范围

| 文件 | 修改内容 |
| --- | --- |
| `policy.js` | 校验 `enabled`，统一解析模型目标与任务策略，校验候选引用、重复项和枚举值，补齐基础候选筛选 |
| `auxiliary.js` | 在 `resolvePool()` 首先排除停用端点，辅助路由和重试复用筛选结果 |
| `intelligent-routing.js` | 支持任务候选范围、优先顺序、评分策略与池外回退，区分强制优先与评分候选 |
| `index.js` | 接入策略选择，传递候选与回退信息，记录排除原因，扩展状态接口 |
| `client.js` | 展示端点启停、任务候选顺序、选择策略和回退原因 |
| 测试与文档 | 更新默认候选分工，覆盖新旧配置及全部选择路径 |

建议按配置解析、共享启停筛选、策略执行、审计与页面、回归验证的顺序实施。

## 状态展示与审计

状态接口保留完整的已配置端点列表，同时增加端点 `enabled` 状态和已启用端点数量。授权状态与插件启停状态分别展示，便于定位候选不可用的原因。

每次决策应记录任务候选列表、配置策略、实际执行策略、排除原因，以及是否进入池外回退。固定绑定或首选候选停用时，展示 `model-disabled`。

历史决策保留当时的策略与候选快照。重新启用端点不删除历史调用和反馈，离线回放使用对应决策的快照。新增字段保持向后兼容，旧记录继续可读。

第一版页面提供状态展示。页面直接操作启停开关需要增加配置持久化写入和同步机制，可作为后续独立实现。

## 回退边界

任务候选回退发生在推荐阶段。子 Agent 启动后的调用失败由宿主执行机制处理。插件现有辅助流重试继续使用已启用且满足约束的候选，并沿用其已有重试条件。

## 验收要求

- 旧配置省略 `enabled` 时保持可用，旧字符串及对象绑定正常解析。
- 首选模型停用后，按优先顺序或评分选择备用模型。
- `fallback: none` 时，列表外模型不会被选中。
- `fallback: eligible` 时，仅在列表耗尽后进入其余候选池。
- 所有模型停用时返回明确原因，停用模型不会触发元数据读取。
- V1、V2 shadow、V2 active、辅助任务及其重试均遵守启停规则。
- `priority` 遵守硬约束，`ranked` 遵守质量门槛，严格模型要求不会被回退绕过。
- 旧编辑软偏好保持原有行为，新编辑策略按配置执行。
- OpenRouter 模型 ID 中的 `/` 得到完整保留。
- 重新启用后恢复参与选择，历史记录和离线回放保持可读。
- 页面能够解释模型停用、授权排除、候选耗尽和池外回退。
