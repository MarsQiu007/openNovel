# Spec Delta

## REMOVED Requirements

### Requirement: 快照自动预选并交付推荐技法

**Reason**: 自动预选 2–3 条的选择面过窄，被「全库技法池（40–50）+ 规划后精挑 8–20 并整合」的两级选择取代。
**Migration**: 见 technique-pool-selection 与新增 Requirement: 快照输出技法池或已激活指导——draft/revise 无激活状态时快照输出技法池，已激活时输出整合要点与激活卡。

### Requirement: 技法激活与跨 agent 激活集合

**Reason**: 激活上限从 3 放宽到 20 并新增整合要点持久化语义，整条重写。
**Migration**: 由新增 Requirement: 技法激活集合与整合要点 承接（0–20 条、guidance 持久化）。

## ADDED Requirements

### Requirement: 快照输出技法池或已激活指导

当注入开启且当前任务阶段为 `draft` 或 `revise` 时，`assemble_context_snapshot` SHALL 在尚无激活状态时输出「技法池」（40–50 条，见 technique-pool-selection）并 MUST NOT 自动激活任何技法；当该章节与用途已有激活状态时 SHALL 输出持久化的整合写作要点与已激活技法集合（含 id）。`outline`/`audit` 阶段以及注入关闭的 shadow 模式 SHALL 保持只读候选（最多 5 条）而不写激活集合。

#### Scenario: 无激活状态返回池

- **WHEN** 注入开启、purpose=draft 且该章节尚无激活状态
- **THEN** 快照输出技法池段与池数量，metadata 含池计数与 id 列表，且不产生激活记录

#### Scenario: 已激活返回整合指导

- **WHEN** 该章节与用途已有激活状态与整合要点
- **THEN** 快照输出整合写作要点与激活集合的 id/卡，metadata 含激活数

#### Scenario: outline 与 shadow 只读

- **WHEN** purpose 为 outline 或 audit，或注入开关关闭
- **THEN** 快照只返回只读候选（最多 5 条），不改变激活集合

### Requirement: 技法激活集合与整合要点

`activate_techniques`（兼容保留 `confirm_techniques`）SHALL 校验技法属于当前书且通过内容性质与停用过滤，将选中的 0–20 条技法按章节与用途绑定为本轮激活集合，并可携带整合写作要点一并持久化；仅接受 `draft`/`revise` 用途；默认 `replace` SHALL 以给定 ids 替换该章节与用途的激活集合（空列表清空并清空整合要点），显式 `add` 模式 MUST 仅在合并后总数为 1–20 条时生效，超过上限 MUST 拒绝。激活 SHALL 按章节、技法与用途幂等；注入计数 SHALL 按章节与技法去重并在成功落库时更新；同一激活集合与整合要点 SHALL 对 pipeline、writer、reviser、auditor 共享。

#### Scenario: pipeline 写入精挑集合

- **WHEN** pipeline 以 replace 传入 12 个选中 id 与整合要点
- **THEN** 该章节该用途的激活集合为这 12 条，整合要点被持久化并可在快照中读取

#### Scenario: 追加超过上限被拒绝

- **WHEN** 当前章节某用途已有 20 条激活技法，agent 以 add 模式再激活一条
- **THEN** 调用被拒绝且原有 20 条激活集合保持不变

#### Scenario: 重复激活幂等

- **WHEN** pipeline 与 writer 在同一章节、同一用途下先后激活同一条技法
- **THEN** 该轮只保留一条激活记录，使用次数只增加一次

#### Scenario: 拒绝停用或越权技法

- **WHEN** agent 请求激活一条属于其他书、已停用/归档或未通过内容性质闸门的技法
- **THEN** 激活被拒绝且不写入激活记录，也不改变该技法使用次数

#### Scenario: 清空激活集合

- **WHEN** pipeline 以 replace 传入空 ids
- **THEN** 当前章节该用途的激活集合与整合要点被清空，writer 不再收到该批指导，auditor 不对已移除条目提交反馈
