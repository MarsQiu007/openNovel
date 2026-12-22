# Spec Delta

## REMOVED Requirements

### Requirement: 快照自动预选并交付推荐技法

**Reason**: 自动预选 2–3 条的选择面过窄，被「全库技法池（最多 50 条）+ 规划后精挑 8–20 并整合」的两级选择取代。
**Migration**: 见 technique-pool-selection 与新增 Requirement: 快照输出技法池或已激活指导——draft/revise 无激活状态时快照输出技法池（writer/reviser 调用走全库算法兜底），已激活时输出整合要点与激活 id/名称清单。

### Requirement: 技法激活与跨 agent 激活集合

**Reason**: 激活上限从 3 放宽到 20 并新增整合要点持久化语义，整条重写。
**Migration**: 由新增 Requirement: 技法激活集合与整合要点 承接（0–20 条、guidance 持久化）。

## ADDED Requirements

### Requirement: 快照输出技法池或已激活指导

当注入开启且当前任务阶段为 `draft` 或 `revise` 时，`assemble_context_snapshot` SHALL 按调用方与激活状态分别输出：pipeline 等编排方在尚无激活状态时得到「技法池」摘要（最多 50 条，见 technique-pool-selection；只输出计数与 id 列表，完整池卡由 curator 通过 `read_technique_pool` 读取）且 MUST NOT 被自动激活；writer/reviser 在尚无激活状态时 MUST 触发算法兜底（以统一检索从全库按章纲相关度取 8–20 条写入激活集合并生成机械分组要点），不得把裸技法池当作写作指导；该章节与用途已有激活状态时 SHALL 输出持久化的整合写作要点与已激活技法 id/名称清单，MUST NOT 默认展开 8–20 张完整技法卡（完整 instruction 经 `read_technique` 按需读取）。`outline`/`audit` 阶段以及注入关闭的 shadow 模式 SHALL 保持只读候选（最多 5 条）而不写激活集合。

#### Scenario: 无激活状态返回池

- **WHEN** 注入开启、purpose=draft、由 pipeline 等编排方调用且该章节尚无激活状态
- **THEN** 快照输出技法池摘要（池计数与 id 列表，不展开 50 张池卡），metadata 含池计数与 id 列表，且不产生激活记录

#### Scenario: 已激活返回整合指导

- **WHEN** 该章节与用途已有激活状态与整合要点
- **THEN** 快照输出整合写作要点、激活集合的 id 与名称清单，metadata 含激活数

#### Scenario: 已激活不展开原始技法卡

- **WHEN** 该章节与用途已有 12 条激活技法
- **THEN** writer/reviser 快照只输出整合写作要点与激活 id/名称清单，不输出这 12 条各自的完整 instruction/whenToUse，需要细节时由 writer 调用 `read_technique` 按需读取

#### Scenario: outline 与 shadow 只读

- **WHEN** purpose 为 outline 或 audit，或注入开关关闭
- **THEN** 快照只返回只读候选（最多 5 条），不改变激活集合

#### Scenario: writer 无激活状态时兜底

- **WHEN** 注入开启、purpose=draft，pipeline 未写入激活集合而 writer 自行调用快照
- **THEN** 快照以统一检索从全库按章纲相关度选出 8–20 条（不足 8 如实少给）并写入激活集合与机械分组要点，writer 不会拿到裸池或空指导

### Requirement: 激活后快照刷新与 auditor 原始指令

精挑或兜底激活成功（`activate_techniques` 的 `sections` 或 `fallback: true` 调用）后，pipeline SHALL 重新调用 `assemble_context_snapshot(purpose=...)` 获取「已有激活状态」快照（整合要点 + id/名称清单），或使用工具返回的 guidance，作为 writer/reviser 的技法上下文；步骤 2 得到的池快照 MUST NOT 作为写作指导传给 writer/reviser。已有激活状态且由 pipeline 等编排方调用时，快照 metadata SHALL 提供 `active_technique_briefs`（id、名称、原始 instruction、来源）供 pipeline 组装 auditor 的 `retrieved_techniques`；writer/reviser 调用时 MUST NOT 返回 briefs，其可见快照输出 MUST NOT 展开逐条原始 instruction。

#### Scenario: 激活后重取快照

- **WHEN** pipeline 在步骤 2.5 通过工具成功写入精挑或兜底激活集合
- **THEN** pipeline 重新调用 `assemble_context_snapshot(purpose=...)`，将返回的整合要点与 id/名称清单（或工具返回的 guidance）作为 writer/reviser 的写作技法指导，不传入步骤 2 的池快照

#### Scenario: auditor 取到原始 instruction

- **WHEN** 派发 auditor 评估本轮激活集合
- **THEN** pipeline 使用快照 metadata 的 `active_technique_briefs` 组装每条的 id、名称与原始 instruction（而非 guidance 转述）并标注 source="active"

#### Scenario: 系统上下文注入不建池不激活

- **WHEN** 系统上下文注入路径（`loadNovelSnapshot`）组装写作快照而非调用 `assemble_context_snapshot` 工具
- **THEN** 不建技法池、不写激活状态、不记技法指标，技法相关段落不进入该注入

### Requirement: 无激活状态与清空语义

本规范的「尚无激活状态」SHALL 指该章该用途尚不存在激活状态行。pipeline 以 `replace` 空列表清空激活集合后，状态行仍存在，视为本轮显式不用技法：快照 MUST NOT 再建池或触发兜底，writer 可按需调用 `search_techniques` 与 `activate_techniques(add)`；需要重新获得整合指导时由 pipeline 再次提交精挑或 fallback。

#### Scenario: 清空后不自动建池或兜底

- **WHEN** pipeline 以 `replace` 传入空 ids 清空某章 draft 激活集合，随后 writer 调用 `assemble_context_snapshot`
- **THEN** 快照不输出技法池、不触发算法兜底、不写激活集合，writer 不收到旧的整合要点

### Requirement: 技法激活集合与整合要点

`activate_techniques`（兼容保留 `confirm_techniques`）SHALL 校验技法属于当前书且通过内容性质与停用过滤，将选中的 0–20 条技法按章节与用途绑定为本轮激活集合，并可携带整合写作要点（≤3000 字符）一并持久化；仅接受 `draft`/`revise` 用途；默认 `replace` SHALL 以给定 ids 替换该章节与用途的激活集合（空列表清空并清空整合要点），显式 `add` 模式 MUST 仅在合并后总数为 1–20 条时生效，超过上限 MUST 拒绝。激活 SHALL 按章节、技法与用途幂等；注入计数 SHALL 按章节与技法去重并在成功落库时更新；同一激活集合与整合要点 SHALL 对 pipeline、writer、reviser、auditor 共享。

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

## MODIFIED Requirements

### Requirement: 单一技法上下文来源

同一轮写作的技法池、精挑激活集合、按需检索与 auditor 评估 SHALL 引用同一书级统一检索结果与同一激活集合；上下文快照 MUST NOT 同时输出两套不一致的技法列表，MUST NOT 让未被消费的独立已验证技巧卡覆盖或重复技法指导；未激活池条目与已激活指导（整合要点 + id/名称清单） MUST 明确区分。

#### Scenario: 快照只出现一套技法视图

- **WHEN** 注入开启并组装某章上下文快照
- **THEN** 快照的技法区只包含统一检索产生的技法池/整合要点与激活 id/名称清单，不并排出现独立的 `verified`-only 技巧列表，且元数据中的激活 id 与 writer 可见集合一致

#### Scenario: 按需激活后审计看到同一集合

- **WHEN** writer 在写作中按需激活一条检索到的技法
- **THEN** 该技法进入本章激活集合，auditor 评估的集合包含精挑激活与此按需激活的同一组 id

### Requirement: 写作 agent 主动按需调用技法

pipeline、writer、reviser、auditor 与 outliner SHALL 按最小权限获得技法检索、读取或激活能力，director SHALL 仅在问答/学习入口检索或读取且不参与默认写作激活；系统提示词 MUST 说明具体触发条件，包括对话平淡、转场生硬、节奏拖沓、情绪直述、悬念不足与人物模板化，允许 agent 在精挑整合要点不足或遇到具体问题时主动检索并激活。写作执行类 agent MUST NOT 在无需要时强制调用，MUST NOT 在正文中写入技法名称或控制层标签，MUST NOT 获得保存、转正或晋升技法权限。已激活快照不展开原始指令时，agent 需要核对细节 SHALL 使用 `read_technique` 查看原始指令。

#### Scenario: writer 主动检索并激活

- **WHEN** 精挑整合要点为空或与当前场景不匹配，且 writer 判断当前对话平淡
- **THEN** writer 调用 `search_techniques` 以问题描述检索，选择相关技法并调用 `activate_techniques` 后再生成正文

#### Scenario: 自动推荐足够时不强制检索

- **WHEN** 精挑整合要点与当前场景匹配且 writer 未识别到新的具体问题
- **THEN** writer 可以直接使用整合要点，无需为了调用工具而额外检索

#### Scenario: 权限最小化

- **WHEN** writer 或 reviser 尝试调用保存、转正或晋升技法工具
- **THEN** 权限拒绝该调用，同时保留其允许的检索、读取与激活能力

### Requirement: 技法检索可观测性

系统 SHALL 记录技法池抽样、精挑激活、按需搜索、空结果、兜底选择与 auditor 实际使用反馈；统计 MUST 区分“检索到”“已激活/注入”“实际使用”，并按章节保留可核对记录；注入模式仅对激活集合记录使用反馈，shadow 模式保留候选反馈但不计入注入统计；技法存储或检索故障 MUST 降级为空技法上下文且不阻断写作主流程。

#### Scenario: 检索与使用分别统计

- **WHEN** 注入模式开启时 writer 搜索到技法但没有激活或应用
- **THEN** 检索统计增加，激活/注入统计不增加，auditor 不对未激活条目提交使用反馈

#### Scenario: 审计确认实际使用

- **WHEN** auditor 将一条已激活技法标记为实际使用并给出评分
- **THEN** 反馈记录关联该技法与章节，使用统计与注入统计保持分开更新

#### Scenario: 存储故障降级

- **WHEN** 技法检索或索引读取失败
- **THEN** 写作流程继续执行并使用空技法上下文，失败被记录而不抛出到正文生成流程

### Requirement: 章节与任务上下文驱动技法检索

写作或修订阶段：系统 SHALL 先以当前书构建全库技法池（高使用与探索名额不按内容过滤，另设内容相关保底槽，见 technique-pool-selection），并以章节标题、章节大纲与场景清单、任务阶段、修订时的用户反馈与当前正文作为「规划后精挑」的上下文；shadow 模式、outline/audit 阶段与按需检索 SHALL 以同一上下文经统一检索生成候选。场景判定 MUST 采用多场景并集并受当前章节内容约束，MUST NOT 让整书简介覆盖章节场景；检索候选 SHALL 为每条候选提供 id、名称、适用时机、相关原因与一句可执行指令。

#### Scenario: 多场景并存章节召回

- **WHEN** 章节大纲同时包含对话与悬念场景，而整书简介含“冲突”字样
- **THEN** 精挑或检索上下文包含对话与悬念两类场景，相关对话、悬念和通用技法均可进入候选，而不被统一判为动作场景

#### Scenario: 修订场景按问题聚焦

- **WHEN** reviser 收到用户反馈“对话太平，缺少潜台词”并修订当前正文
- **THEN** 检索上下文包含该反馈与当前正文片段，返回与对话平淡或潜台词不足相关的技法候选
