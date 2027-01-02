# Spec Delta

## ADDED Requirements

### Requirement: 活跃角色并集模型与章纲提及软优先

写作上下文快照组装活跃角色时，若本书存在有活跃状态（最新 `character_states.active=1`）的未退场角色，系统 SHALL 同时补充「从未有过任何 `character_states` 记录的未退场角色」进入活跃角色段（主角优先、档案完整度、创建时间排序，受剩余人数与 P1 1500 token 预算约束），并正常渲染其描述与五维档案；已退场角色或最新状态明确为非活跃（存在状态行且 `active != 1`）的角色 MUST NOT 因回退进入活跃角色。全书无任何有效活跃状态时 SHALL 沿用未退场角色回退。`assembleWriterSnapshot` 在章纲或查询焦点提及部分角色时 SHALL 将被提及角色排前、保留未提及的活跃角色在后，MUST NOT 将未提及的活跃角色从活跃角色段硬删除。

#### Scenario: 已有活跃状态时无状态新角色仍进入快照

- **WHEN** 书中角色 A 有最新 `active=1` 状态，新角色 B 已落库但没有任何 `character_states` 记录
- **THEN** 快照活跃角色段同时包含 A 与 B 的描述/档案，B 的状态字段留空且不报错

#### Scenario: 章纲只提及部分角色时其余活跃角色保留

- **WHEN** 章纲只提到角色 A，但角色 B 也是活跃角色
- **THEN** 快照活跃角色段 A 在前、B 仍在后，B 的描述与档案不被删除

#### Scenario: 显式非活跃与退场角色不回退

- **WHEN** 角色 C 最新状态为 `active=0`，角色 D 标记为 `departed`
- **THEN** 两者均不进入活跃角色段

### Requirement: 会话级快照注入角色名单并按角色变化重渲

会话级系统注入段（`renderSnapshotSection`）SHALL 在活跃角色与已退场角色之外渲染窄体「角色名单」段：列出全部未退场角色的正式名与已登记称谓别名（可标注章纲相关），并提示完整描述/档案需调用 `assemble_context_snapshot`。`context-source` 的增量更新分支 SHALL 在角色信息（活跃角色、角色名单与称谓、退场角色）发生变化时全量重渲快照，而非仅输出「快照已更新」通知；仅非角色快照内容变化时 SHALL 维持既有增量通知。

#### Scenario: 未进入活跃角色的角色仍在系统注入名单可见

- **WHEN** 角色 B 已落库但未进入活跃角色段，writer 会话启动
- **THEN** 系统注入段角色名单包含 B 的名称与称谓

#### Scenario: 角色变化触发全量重渲

- **WHEN** 同一会话中新增了角色或角色称谓发生变化，上下文源再次 load
- **THEN** update 分支输出新的完整快照文本而非仅「快照已更新」一行通知
