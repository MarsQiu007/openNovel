# Spec Delta

## ADDED Requirements

### Requirement: 压缩检查点记录落定时的活跃工作

压缩进入完成态时，系统 SHALL 以落定当时的状态把本会话直接、未归档的 subagent 会话清单和本会话仍在运行的非 subagent 后台作业清单写入该压缩检查点持久化的 metadata；后台候选被应用时 MUST 使用应用时的状态而非候选生成时的状态。列表 MUST 有界：subagent 最多 20 个（idle 最多 10 个按会话记录更新时间取最近），后台作业最多 20 个，shell 命令最多 200 字符，标题最多 120 字符。

#### Scenario: 压缩列出直接子代理

- **WHEN** 一个会话有多个未归档的直接 subagent 子会话并完成压缩
- **THEN** 检查点 metadata 列出这些子会话的 ID、agent、标题与 running 或 idle 状态
- **AND** running 的子会话排在 idle 之前
- **AND** 已归档子会话与孙级会话不出现在列表中

#### Scenario: 后台候选应用时刷新列表

- **WHEN** 后台摘要候选生成之后、被应用之前新建了一个 subagent
- **THEN** 应用候选产生的完成检查点包含这个新建的 subagent

#### Scenario: 无活跃工作时省略列表

- **WHEN** 会话完成压缩时没有直接 subagent 也没有运行中的后台作业
- **THEN** metadata 不写入空的活跃工作列表
- **AND** 压缩消息与既有输出保持一致

#### Scenario: 只列本会话的后台作业

- **WHEN** 本会话与某个 subagent 各自有运行中的后台作业
- **THEN** 检查点的后台作业列表只包含本会话直接持有的作业
- **AND** subagent 作业只通过 subagent 列表出现
- **AND** 超长 shell 命令被截断到上限

#### Scenario: 列表有界

- **WHEN** 一个会话完成压缩时拥有超过 20 个直接 subagent 或超过 20 个后台作业
- **THEN** 持久化列表分别不超过各自上限

#### Scenario: 回放与会话同步仍恢复列表

- **WHEN** 一条带活跃工作列表的完成压缩事件经 durable event log 的 readAggregate 或 replay 重新投影
- **THEN** 得到的完成态压缩消息 metadata 仍包含相同的 subagent 与后台作业列表
- **AND** 后续 provider 检查点文本仍包含它们

### Requirement: 子代理运行状态依据活跃执行与后台作业

系统 SHALL 在快照把直接子会话标为 running，当且仅当它在本进程有活跃执行、是某个运行中的后台 subagent，或仍持有自身运行中的后台作业（含嵌套 subagent 或 shell）；其余为 idle。系统 MUST NOT 因已结束或仅被归档的作业误标 running。

#### Scenario: 直接执行中的子会话

- **WHEN** 一个直接子会话被直接 prompt 而正在本进程执行，且没有对应的 BackgroundJob recovery
- **THEN** 快照把它标为 running

#### Scenario: 子会话持有嵌套后台作业

- **WHEN** 一个直接子会话自己启动了仍在运行的嵌套后台 subagent 或 shell
- **THEN** 快照把该直接子会话标为 running
- **AND** 该嵌套作业不出现在父会话的后台作业列表中

#### Scenario: 已结束或已归档

- **WHEN** 一个直接子会话没有活跃执行也没有运行中的 recovery，或其会话已归档
- **THEN** 它被标为 idle 或从列表排除，而不是 running

### Requirement: 压缩检查点向模型呈现最新活跃工作

完成态压缩检查点的 provider 文本 SHALL 在摘要之后追加该检查点的活跃工作列表，并说明列表取自压缩落定时、与摘要不一致时以列表为准；列表 MUST NOT 作为指令消息注入，MUST NOT 触发新工具调用或额外模型回合。旧检查点没有列表时 MUST 保持原文本不变。

#### Scenario: 压缩后首个 provider 请求

- **WHEN** 一次完成压缩带有 subagent 或后台作业列表
- **THEN** 后续 provider 请求的检查点文本在摘要之后包含对应列表
- **AND** 列表说明自身比摘要更新

#### Scenario: 旧检查点保持原样

- **WHEN** 完成压缩消息没有活跃工作 metadata
- **THEN** provider 请求中的检查点文本与现有版本逐字相同

#### Scenario: 列表不改变回合数

- **WHEN** 压缩后系统把活跃工作列表加入检查点
- **THEN** 系统不因列表额外发起模型回合或工具调用

### Requirement: 活跃工作列表计入上下文水位

系统 SHALL 把与 provider 实际可见检查点文本相同的活跃工作列表文本计入上下文水位估算；客户端水位与自动压缩阈值的列表估算 MUST 使用同一渲染文本，自动压缩既有的 legacy 上界兜底语义保持不变。列表只在其所属压缩检查点被投影时计一次。

#### Scenario: 压缩后客户端水位包含列表

- **WHEN** 一个带活跃工作列表的完成检查点被写入并计算会话水位
- **THEN** 水位估算包含与 provider 检查点相同的列表文本
- **AND** 客户端水位与自动压缩阈值的列表部分使用同一估算，自动压缩既有的 legacy 上界兜底仍保留

#### Scenario: 没有列表的旧检查点

- **WHEN** 完成检查点没有活跃工作列表
- **THEN** 水位估算与既有行为一致，不增加额外估算
