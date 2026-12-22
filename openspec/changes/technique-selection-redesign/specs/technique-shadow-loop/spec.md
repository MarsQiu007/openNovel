# Spec Delta

## MODIFIED Requirements

### Requirement: 按场景检索技法候选

注入关闭（shadow 模式）以及 outline/audit 阶段组装上下文时，系统 SHALL 按当前章节标题、章节大纲/场景清单与任务上下文推断一个或多个场景，经统一技法检索生成候选，并 MUST 将每次非空检索写入 shadow log（小说、章节、场景类型或查询摘要、候选 id 与名称）。候选组装 MUST 应用内容性质双闸门。注入开启的 draft/revise 写作阶段由全库技法池（三槽）+ 规划后精挑取代（见 technique-pool-selection），池抽样同样写入 shadow log。候选上限与预算受注入规范约束，MUST NOT 仅按全库置信度取固定 5 条。

#### Scenario: 有匹配技法时检索

- **WHEN** 技法库中存在与当前章节场景类型或任务上下文匹配的技法
- **THEN** 快照携带候选列表，且 shadow log 新增一条记录

#### Scenario: 多场景章节分别召回

- **WHEN** 本章大纲同时包含对话与动作场景
- **THEN** 两类场景的匹配技法与通用技法共同参与排序，且各自在候选中标出匹配场景

#### Scenario: 无匹配技法时静默

- **WHEN** 技法库为空或无场景匹配项
- **THEN** 快照候选为空，不写 shadow log，流水线继续

#### Scenario: 闸门排除的技法不写日志

- **WHEN** 本书库存在 adult 技法，但书级或章节级闸门不满足
- **THEN** 该技法不进入候选，shadow log 也不包含它，其余候选行为不变

### Requirement: 技法候选对流水线 agent 可见

组装上下文快照的工具输出 SHALL 区分“未激活候选（或技法池）”与“本章已激活技法”：候选卡 MUST 携带 id、名称、适用时机、匹配原因和一句可执行指令；注入开启写作阶段的技法池在快照中只输出摘要（计数与 id 列表），完整池卡由 `read_technique_pool` 提供；未激活候选必须标明不得直接作为 writer 正文指令，已激活集合与整合写作要点可进入 writer/reviser 上下文。工具元数据 MUST 包含候选或技法池数量、激活数及注入开关状态或等价的可观察字段。

#### Scenario: pipeline 看到候选

- **WHEN** 快照组装完成且候选或技法池非空
- **THEN** 工具输出中出现带 id、名称、适用时机、指令的候选列表（shadow/outline）或技法池摘要（计数与 id 列表），且未激活条目带有明确状态标注
- **THEN** 工具元数据中包含候选或池数量、激活数量与注入开关状态

#### Scenario: 激活集合与普通候选可区分

- **WHEN** 本轮已有精挑激活或按需激活的技法
- **THEN** 工具输出单独列出已激活技法 id/名称清单与整合要点（不展开完整原始卡），普通候选不会混入 writer 正文指令

### Requirement: auditor 逐条反馈技法运用情况

当本章存在候选或激活技法时，系统 SHALL 将待评估技法（id、名称、原始 instruction 与激活来源；原始 instruction 取自已激活快照 metadata 的 `active_technique_briefs`）传递给 auditor：shadow 模式传递全部候选，注入模式传递本轮激活集合（精挑集合与按需增补）。auditor SHALL 对照技法原始 instruction（而非整合要点的转述）判断是否实际使用：仅对实际使用的条目给出 0–1 评分与评语，未使用条目只提交 `was_used=false`；可通过批量反馈入口一次提交；未被传入的候选不提交反馈。反馈 SHALL 带来源标记（注入模式 `active`、shadow 模式 `shadow_candidate`），并以 `(technique_id, chapter_id)` 幂等（同章同技法再次提交覆盖为最新一条）；shadow 候选反馈保留观察，不计入 utility 高使用排序。

#### Scenario: auditor 提交反馈

- **WHEN** 本章存在激活或候选技法且 auditor 完成章节审计
- **THEN** 每条传入技法在技法反馈表中有一条对应记录，包含是否使用；实际使用的条目带评分与评语，未使用的条目只有 was_used=false

#### Scenario: auditor 对照原始 instruction 而非整合转述

- **WHEN** 整合要点对某技法做了转述而激活集合仍含该技法原始 instruction
- **THEN** auditor 以该技法原始 instruction 为判断与评分依据，不以整合要点转述替代原始指令

#### Scenario: 候选为空时跳过

- **WHEN** 快照既无激活技法也无候选技法
- **THEN** auditor 跳过技法评估，不提交技法反馈

#### Scenario: 注入模式仅反馈确认列表

- **WHEN** 注入开关开启且存在精挑激活或按需激活产生的本轮激活集合
- **THEN** auditor 仅对激活集合提交反馈，未激活候选无使用反馈记录

### Requirement: 注入与使用分离记录

系统 SHALL 将技法统计拆分为激活集合、最终注入与实际使用反馈：精挑结果写入或 `activate_techniques` 按章节、技法与用途幂等维护激活集合；仅在章节正文成功落库或修订落库时，对本章仍处于激活状态的技法按章节与技法去重更新注入计数与饱和度账本；auditor 的 `was_used`、评分与评语单独记录实际使用结果。仅检索、被替换/清空或未成功落库的条目不增加注入计数；shadow 候选反馈保留但不计入注入/激活统计。

#### Scenario: 自动预选计入一次注入

- **WHEN** 系统为某章写入精挑激活集合，writer 使用该激活集合并成功将正文落库
- **THEN** 该章节该技法产生一条激活记录，注入计数与饱和度账本只增加一次

#### Scenario: 重复激活不重复计数

- **WHEN** pipeline 与 writer 在同一章节同一用途下先后激活同一技法，随后章节正文成功落库
- **THEN** 该技法在该章节的激活记录保持一条，注入计数只增加一次

#### Scenario: 仅检索或清空不增加注入

- **WHEN** agent 搜索到一条技法但未激活，或 pipeline 随后清空激活集合且正文未落库
- **THEN** 该技法不增加注入计数，也不产生实际使用统计

#### Scenario: 审计未使用仍记录反馈但不计实际使用

- **WHEN** 已激活技法在正文中未被使用且 auditor 提交 `was_used=false`
- **THEN** 反馈记录保存未使用结果，实际使用统计不增加，饱和度按注入记录保留可核查
