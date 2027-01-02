# writer-context-recall Specification

## Purpose
让 writer agent 在生成章节时通过完整的上下文组装工具获取三路召回的历史信息，解决中后期章节因上下文空洞导致的剧情偏移。

## Requirements

### Requirement: writer 必须能获取完整召回上下文

writer agent SHALL 拥有调用 `assemble_context_snapshot` 工具的权限。writer 在生成章节正文前 SHALL 调用该工具获取包含三路召回（实体重叠 + FTS5 + 伏笔强制）的完整上下文快照，而不是仅依赖会话启动时注入的轻量快照。

#### Scenario: 生成第 9 章时获取前文召回

- **WHEN** writer 准备生成第 9 章正文
- **THEN** writer 调用 `assemble_context_snapshot` 获取完整快照
- **AND** 快照的 `recalledHistory` 字段包含从第 1-5 章中按本章大纲相关性召回的摘要
- **AND** writer 上下文中能看到第 1-5 章的关键事件和角色关系

#### Scenario: 快照中召回为空时仍可正常生成

- **WHEN** 本章大纲中没有匹配到任何前文实体
- **THEN** `assemble_context_snapshot` 返回的 `recalledHistory` 为空数组
- **AND** writer 不因召回为空而阻塞，仍基于最近 3 章 + 章纲正常生成

### Requirement: 会话级上下文注入须包含召回结果

`injectSystemContext` SHALL 使用 `assembleWriterSnapshot`（而非轻量 `assembleSnapshot`）组装会话级上下文，确保会话启动时的系统注入已包含三路召回结果和受保护关系选择。

#### Scenario: 会话启动时注入包含召回

- **WHEN** 写作会话启动且存在已提交章节
- **THEN** `injectSystemContext` 调用 `assembleWriterSnapshot` 组装快照
- **AND** 注入的上下文包含 `recalledHistory` 渲染结果（若有召回命中）
- **AND** 注入的上下文包含受保护关系和角色绑定视图

### Requirement: writer 提示词须引导主动召回

writer 的系统提示词 SHALL 包含以下指引：在生成前调用 `assemble_context_snapshot`；当需要前文具体细节（承诺、数字、对话、地点描写）且快照召回不够时，SHALL 主动调用 `recall_history` 深挖。

#### Scenario: 提示词包含召回步骤

- **WHEN** 阅读 writer 系统提示词
- **THEN** 工作流程步骤中包含"调用 assemble_context_snapshot 获取完整上下文"
- **AND** 包含"需要前文细节时调用 recall_history"的指引

#### Scenario: 生成中主动深挖

- **WHEN** writer 在写一段对话，需要引用第 3 章的某个承诺
- **THEN** writer 调用 `recall_history` 查询该承诺
- **AND** 在正文中以故事层时间或因果衔接引用该承诺，不使用控制层坐标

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

### Requirement: 活跃角色空状态回退

写作上下文快照组装活跃角色时，若本书角色表存在未退场角色、但没有任何可用的活跃角色状态记录（含导入后尚未建立角色状态或状态全部非活跃），系统 SHALL 回退纳入主角及主要配角（排除已退场角色，数量与 token 受活跃角色段预算约束），并正常渲染其角色描述与已建档的五维档案；缺失的位置、情绪或状态摘要 SHALL 省略对应空标签而非阻塞或报错。一旦存在有效活跃状态记录，SHALL 恢复按最新角色状态选取。

#### Scenario: 导入书无状态行仍注入主要角色

- **WHEN** 导入书已建立主角与配角角色卡及五维档案，但角色状态表为空，用户请求续写下一章
- **THEN** 快照活跃角色段包含主角与主要配角及其说话习惯、语气、个性等档案，而非返回空列表

#### Scenario: 退场角色不被回退纳入

- **WHEN** 无活跃状态记录的书中某角色已标记退场
- **THEN** 回退列表不包含该退场角色

#### Scenario: 有真实状态后恢复状态驱动

- **WHEN** 续写章节提交后已生成有效的活跃角色状态记录
- **THEN** 快照按最新活跃状态选取角色，并渲染其当前位置、情绪与状态摘要
