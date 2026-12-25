# chronological-system-updates Specification

## Purpose

让中段系统消息在声明支持的模型上以 provider 原生的 system 角色交付，避免复写旧 user 消息而破坏前缀缓存；同时为不支持该能力的模型保留安全的包装降级。

## Requirements

### Requirement: 模型声明支持时中段系统更新使用独立 system 消息

当模型能力声明 `systemUpdates` 为 true 且请求使用 OpenAI Chat 协议（含复用该协议的 Azure Chat、GitHub Copilot Chat、OpenRouter 与 OpenAI 兼容 Chat）时，系统 SHALL 按消息原顺序把中段系统消息编码为独立的 `role: "system"` 消息；除工具调用边界延后规则外，顺序不变。系统 MUST NOT 将其拼入或改写既有 user/assistant/tool 消息。未声明或为 false 时，系统 MUST 保持现有 `<system-update>` 包装的 user 内容降级，MUST NOT 发送中段 system 角色。

#### Scenario: 支持模型收到独立 system 消息

- **WHEN** 模型能力声明 systemUpdates 为 true，会话依次包含基线 system、user、assistant 与一条中段 system 消息
- **THEN** 请求按顺序包含一条独立 `role: "system"` 的中段消息
- **AND** 该消息的内容与顺序和会话历史一致

#### Scenario: 加入更新不改写此前消息前缀

- **WHEN** 同一个支持模型的上一轮请求以基线 system 与一条 user 消息结尾，下一轮在该 user 之后新增一条中段系统更新并再次发起请求
- **THEN** 新请求中位于更新位置之前的消息（含先前的 user 消息）与原请求逐字段一致
- **AND** 变化只出现在新增更新及其之后

#### Scenario: 未声明能力的模型沿用包装降级

- **WHEN** 模型的 systemUpdates 未声明或为 false，会话中出现中段系统消息
- **THEN** 请求继续使用现有 `<system-update>` 包装的 user 内容降级
- **AND** 不出现中段 `role: "system"` 消息

#### Scenario: 声明为 false

- **WHEN** 模型元数据显式声明 systemUpdates 为 false
- **THEN** 系统按未声明处理，不启用独立 system 消息

#### Scenario: 中段系统内容不是纯文本

- **WHEN** 支持模型的某条中段 system 消息包含非文本 part
- **THEN** 请求以不支持的内容错误失败
- **AND** 不静默丢弃该 part 或发出被改写的内容

### Requirement: 工具调用与工具结果之间的系统更新延后且不丢失

对声明支持 `systemUpdates` 的模型，当系统更新出现在 assistant 的 tool calls 之后、对应 tool 结果尚未全部发出时，系统 SHALL 暂存更新，并在该组 tool 结果全部发出后、下一个既非 tool 结果也非 system 的消息之前或遍历结束时按顺序发出。仍有待结算调用时，连续的 system 消息 MUST 继续入队，MUST NOT 触发提前刷出。系统 MUST NOT 把更新插入 assistant(tool_calls) 与 tool 结果之间，也 MUST NOT 丢弃它。不支持该能力的模型 MUST 保持既有处理。

#### Scenario: assistant 工具调用后插入系统更新

- **WHEN** 请求消息依次为 assistant(tool_calls)、一条系统更新、对应的 tool 结果与 user 消息
- **THEN** 发出的消息顺序为 assistant(tool_calls)、tool 结果、系统更新、user
- **AND** assistant 的 tool calls 与对应 tool 结果之间没有其他角色

#### Scenario: 工具结果不全或缺失

- **WHEN** 请求在 assistant(tool_calls) 后出现系统更新，但随后没有更多 tool 结果而直接出现 user 消息或遍历结束
- **THEN** 系统更新在下一个非 tool 消息之前或请求末尾发出
- **AND** 不因 tool 结果缺失而丢弃系统更新

#### Scenario: 多个待结算工具调用

- **WHEN** assistant 发出两个并行 tool calls，系统更新位于两条 tool 结果之间或之后
- **THEN** 更新按原顺序在所有已给出的该组 tool 结果之后发出
- **AND** tool calls 与它们的 tool 结果仍按原配对顺序相邻

#### Scenario: 连续系统更新不提前刷出

- **WHEN** 请求消息依次为 assistant(tool_calls A,B)、system S1、system S2、tool A 与 tool B
- **THEN** S1 与 S2 都在 tool B 之后按 S1、S2 的顺序发出
- **AND** S2 的到达不会让 S1 提前出现在 tool 结果之前

#### Scenario: 系统更新夹在两条结果之间

- **WHEN** 请求消息依次为 assistant(tool_calls A,B)、system S1、tool A、system S2 与 tool B
- **THEN** S1 与 S2 都在 tool B 之后按 S1、S2 的顺序发出

#### Scenario: 不支持该能力的模型

- **WHEN** 模型未声明或声明为 false 时出现同样的 tool 边界消息
- **THEN** 系统沿用既有处理，不启用新的延后队列

### Requirement: 中段 system 能力由模型能力声明驱动

系统 SHALL 只从模型的 `systemUpdates` 能力声明决定是否启用中段 system 消息，默认缺省为 false；用户显式模型配置可以声明为 true，且模型配置 `capabilities` 支持只给部分字段，未给出的能力（含 `tools`/`input`/`output`/`systemUpdates`）MUST 保持模型当前值、不得被要求强制填写或清除。系统 MUST NOT 按模型名称或 provider 名称硬编码启用该能力。

#### Scenario: 用户显式声明能力

- **WHEN** 用户通过模型配置为使用 OpenAI Chat 协议的模型声明 `capabilities.systemUpdates` 为 true
- **THEN** 该模型的中段系统更新走独立 system 消息
- **AND** 未声明该能力的其他 OpenAI Chat 模型仍走包装降级

#### Scenario: 仅声明 systemUpdates 不覆盖其他能力

- **WHEN** 模型原能力为 `tools: true`、`input: ["text", "image"]`，用户只在配置 `capabilities` 中声明 `systemUpdates: true`
- **THEN** 配置无需提供 `tools`/`input`/`output` 即可生效
- **AND** 模型的 `tools` 仍为 true、`input` 仍为 `["text", "image"]`，`systemUpdates` 变为 true

#### Scenario: 配置其他能力不清除既有声明

- **WHEN** 模型原先声明 `systemUpdates` 为 true，用户随后通过配置覆盖其 `tools`、`input` 或 `output` 能力而未给出 `systemUpdates`
- **THEN** 该模型仍保留 `systemUpdates` 为 true

#### Scenario: 用户显式关闭

- **WHEN** 用户显式模型配置将 capabilities.systemUpdates 设为 false
- **THEN** 该模型不得启用独立 system 消息
