# 技法检索(technique-retrieval)

## Purpose

让技法库从被动存储变为写作流程可检索、可两级选择（全库技法池 → 规划后精挑 8–20 条整合要点）、可按需激活并由审计反馈校准的上下文能力，使拆章和学习得到的写作技法真正进入 AI 的写作决策。

## Requirements

### Requirement: 章节与任务上下文驱动技法检索

写作或修订阶段：系统 SHALL 先以当前书构建全库技法池（高使用与探索名额不按内容过滤，另设内容相关保底槽，见 technique-pool-selection），并以章节标题、章节大纲与场景清单、任务阶段、修订时的用户反馈与当前正文作为「规划后精挑」的上下文；shadow 模式、outline/audit 阶段与按需检索 SHALL 以同一上下文经统一检索生成候选。场景判定 MUST 采用多场景并集并受当前章节内容约束，MUST NOT 让整书简介覆盖章节场景；检索候选 SHALL 为每条候选提供 id、名称、适用时机、相关原因与一句可执行指令。

#### Scenario: 多场景并存章节召回

- **WHEN** 章节大纲同时包含对话与悬念场景，而整书简介含“冲突”字样
- **THEN** 精挑或检索上下文包含对话与悬念两类场景，相关对话、悬念和通用技法均可进入候选，而不被统一判为动作场景

#### Scenario: 修订场景按问题聚焦

- **WHEN** reviser 收到用户反馈“对话太平，缺少潜台词”并修订当前正文
- **THEN** 检索上下文包含该反馈与当前正文片段，返回与对话平淡或潜台词不足相关的技法候选

### Requirement: 技法相关性排序与通用场景匹配

系统 SHALL 在书级隔离、内容性质与停用状态硬过滤后，按问题/大纲相关度、场景匹配、历史反馈与置信度、近期饱和度综合排序技法；显式 `general` 场景标签 MUST 作为跨场景通配命中具体场景查询；`unverified` 与低置信度 MUST NOT 被硬过滤，系统 SHALL 保留探索曝光位；排序结果 SHALL 去重、受数量与 token 预算约束，并在超出预算时跳过超长条目继续尝试其余候选。

#### Scenario: 显式 general 标签命中具体场景

- **WHEN** 一条技法以 `scene_types: ["general"]` 入库，当前章节检索场景为 `dialogue`
- **THEN** 该技法作为跨场景候选参与匹配，不被具体场景过滤排除

#### Scenario: 大库中相关条目优先于无关新条目

- **WHEN** 当前书有 200 条未验证技法，其中一条较早入库但直接匹配本章对话问题，其余多为无关新条目
- **THEN** 该相关技法进入返回候选，而不是仅按入库时间或置信度返回最新条目

#### Scenario: 未验证新品保留曝光位

- **WHEN** 多条高置信度技法占据候选前列，且库中存在通过硬过滤的未验证技法
- **THEN** 至少一条未验证技法进入候选集合，且候选总数不超过预算上限

#### Scenario: 超长条目跳过后继续裁剪

- **WHEN** 排序第一的技法超出剩余 token 预算，但后续存在更短的匹配技法
- **THEN** 系统跳过超长条目并继续纳入预算内的后续匹配技法，而不是直接终止裁剪

### Requirement: 技法自然语言检索与详情读取

`search_techniques` SHALL 接受自然语言 `query` 及可选 `novel_id`、`chapter_number`/`chapter_id`、`content_nature`、`purpose`、`scene_type`、`level`、`limit`、`cursor`，按统一检索返回紧凑候选卡与匹配原因，且 MUST 允许仅凭写作问题描述找到技法；`read_technique` SHALL 按 id 返回完整原理、指令、常见误用、证据与反馈摘要；两个工具 SHALL 应用当前书归属与内容性质闸门，检索 SHALL 支持分页与无结果说明。

#### Scenario: 按问题描述定位技法

- **WHEN** writer 调用 `search_techniques`，传入 `query: "对话太平缺少潜台词"` 且不知道任何技法名称
- **THEN** 返回与对话或潜台词问题相关的技法卡，包含 id、名称、相关原因与一句可执行指令

#### Scenario: 长结果分页不失真

- **WHEN** 匹配技法数量超过单页 `limit`
- **THEN** 返回有效的下一页游标，后续页不重复也不遗漏前页未返回的条目

#### Scenario: 读取完整技法

- **WHEN** agent 使用候选中的 id 调用 `read_technique`
- **THEN** 返回该技法的完整原理、指令、常见误用、原文证据与反馈摘要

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
