# 技法检索(technique-retrieval)

## Purpose

让技法库从被动存储变为写作流程可检索、可自动预选、可按需激活并由审计反馈校准的上下文能力，使拆章和学习得到的写作技法真正进入 AI 的写作决策。

## Requirements

### Requirement: 章节与任务上下文驱动技法检索

组装写作或修订上下文时，系统 SHALL 以当前书、章节标题、章节大纲与场景清单、任务阶段以及修订时的用户反馈和当前正文构建技法检索上下文。场景判定 MUST 采用多场景并集并受当前章节内容约束，MUST NOT 让整书简介覆盖章节场景；检索结果 SHALL 为每条候选提供 id、名称、适用时机、相关原因与一句可执行指令。

#### Scenario: 多场景并存章节召回

- **WHEN** 章节大纲同时包含对话与悬念场景，而整书简介含“冲突”字样
- **THEN** 检索上下文包含对话与悬念两类场景，相关对话、悬念和通用技法均可进入候选，而不被统一判为动作场景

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

### Requirement: 快照自动预选并交付推荐技法

当技法注入开启且当前任务阶段为 `draft` 或 `revise` 时，`assemble_context_snapshot` SHALL 返回 2–3 张本章推荐技法卡（含适用时机、做法与避免项）以及最多 5 条相关候选；推荐卡 MUST 进入 writer 的可用上下文，pipeline 派发的 reviser MUST 收到同一推荐/激活集合，MUST NOT 依赖流水线另行调用确认工具才可见；流水线仍可选择、替换或移除推荐卡，但最终激活集合不得超过 3 条。`outline`/`audit` 阶段只返回参考候选，不写入自动激活集合；无足够相关技法时 MUST NOT 为凑数注入无关技法。

#### Scenario: 流水线跳过确认仍可见推荐

- **WHEN** 注入开启且检索得到相关技法，pipeline 未调用激活工具便进入写作阶段
- **THEN** writer 的上下文包含运行时自动预选的推荐技法卡，pipeline 派发的 reviser 收到同一激活集合

#### Scenario: 流水线调整推荐集合

- **WHEN** pipeline 根据章节大纲保留部分默认推荐并激活另一条候选
- **THEN** 最终激活集合反映 pipeline 的调整，writer 与 auditor 使用同一集合

#### Scenario: 无相关候选不强行注入

- **WHEN** 当前章节没有任何达到相关性要求的技法候选
- **THEN** 快照不生成推荐技法段，写作流程正常继续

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

### Requirement: 技法激活与跨 agent 激活集合

`activate_techniques`（可兼容保留 `confirm_techniques`）SHALL 校验技法属于当前书且通过内容性质与停用过滤，将选中的 0–3 条技法按章节与用途绑定为本轮激活集合，并返回可直接执行的技法卡；仅接受 `draft`/`revise` 用途，`outline`/`audit` 只能读取候选而不可激活；默认 `replace` 调用 SHALL 以给定 ids 替换该章节与用途的激活集合（空列表清空），显式 `add` 模式 MUST 仅在合并后总数为 1–3 条时生效，超过上限 MUST 拒绝。激活 SHALL 按章节、技法与用途幂等；注入计数 SHALL 按章节与技法去重并在成功落库时更新；同一激活集合 SHALL 对 pipeline、writer、reviser、auditor 共享。

#### Scenario: writer 按需激活并进入审计

- **WHEN** writer 在写作中按需激活 1–2 条检索到的技法
- **THEN** 工具返回可直接使用的技法卡，auditor 收到相同技法 id 进行评估

#### Scenario: 重复激活幂等

- **WHEN** pipeline 与 writer 在同一章节、同一用途下先后激活同一条技法
- **THEN** 该轮只保留一条激活记录，使用次数只增加一次

#### Scenario: 拒绝停用或越权技法

- **WHEN** agent 请求激活一条属于其他书、已停用/归档或未通过内容性质闸门的技法
- **THEN** 激活被拒绝且不写入激活记录，也不改变该技法使用次数

#### Scenario: 追加模式受三条上限约束

- **WHEN** 当前章节某用途已有 3 条激活技法，agent 以追加模式再激活一条
- **THEN** 调用被拒绝且原有 3 条激活集合保持不变

#### Scenario: 清空默认推荐

- **WHEN** pipeline 判断自动推荐均不相关并以 `replace` 模式传入空 ids
- **THEN** 当前章节该用途的激活集合被清空，writer 不再收到该批推荐，auditor 不对已移除条目提交激活反馈

### Requirement: 单一技法上下文来源

同一轮写作的自动预选、按需检索、激活集合与 auditor 评估 SHALL 引用同一书级统一检索结果与同一激活集合；上下文快照 MUST NOT 同时输出两套不一致的技法列表，MUST NOT 让未被消费的独立已验证技巧卡覆盖或重复自动预选；未激活候选与已激活技法卡 MUST 明确区分。

#### Scenario: 快照只出现一套技法视图

- **WHEN** 注入开启并组装某章上下文快照
- **THEN** 快照中的技法区只包含统一检索产生的候选与激活/推荐卡，不并排出现独立的 `verified`-only 技巧列表，且元数据中的激活 id 与 writer 可见集合一致

#### Scenario: 按需激活后审计看到同一集合

- **WHEN** writer 在写作中按需激活一条检索到的技法
- **THEN** 该技法进入本章激活集合，auditor 评估的集合包含自动推荐与此按需激活的同一组 id

### Requirement: 写作 agent 主动按需调用技法

pipeline、writer、reviser、auditor 与 outliner SHALL 按最小权限获得技法检索、读取或激活能力，director SHALL 仅在问答/学习入口检索或读取且不参与默认写作激活；系统提示词 MUST 说明具体触发条件，包括对话平淡、转场生硬、节奏拖沓、情绪直述、悬念不足与人物模板化，允许 agent 在自动推荐不足或遇到具体问题时主动检索并激活。写作执行类 agent MUST NOT 在无需要时强制调用，MUST NOT 在正文中写入技法名称或控制层标签，MUST NOT 获得保存、转正或晋升技法权限。

#### Scenario: writer 主动检索并激活

- **WHEN** 自动推荐为空或与当前场景不匹配，且 writer 判断当前对话平淡
- **THEN** writer 调用 `search_techniques` 以问题描述检索，选择相关技法并调用 `activate_techniques` 后再生成正文

#### Scenario: 自动推荐足够时不强制检索

- **WHEN** 自动推荐技法与当前场景匹配且 writer 未识别到新的具体问题
- **THEN** writer 可以直接使用推荐技法，无需为了调用工具而额外检索

#### Scenario: 权限最小化

- **WHEN** writer 或 reviser 尝试调用保存、转正或晋升技法工具
- **THEN** 权限拒绝该调用，同时保留其允许的检索、读取与激活能力

### Requirement: 技法检索可观测性

系统 SHALL 记录技法检索、自动预选、按需搜索、激活、空结果与 auditor 实际使用反馈；统计 MUST 区分“检索到”“已激活/注入”“实际使用”，并按章节保留可核对记录；注入模式仅对激活集合记录使用反馈，shadow 模式保留候选反馈但不计入注入统计；技法存储或检索故障 MUST 降级为空技法上下文且不阻断写作主流程。

#### Scenario: 检索与使用分别统计

- **WHEN** 注入模式开启时 writer 搜索到技法但没有激活或应用
- **THEN** 检索统计增加，激活/注入统计不增加，auditor 不对未激活条目提交使用反馈

#### Scenario: 审计确认实际使用

- **WHEN** auditor 将一条已激活技法标记为实际使用并给出评分
- **THEN** 反馈记录关联该技法与章节，使用统计与注入统计保持分开更新

#### Scenario: 存储故障降级

- **WHEN** 技法检索或索引读取失败
- **THEN** 写作流程继续执行并使用空技法上下文，失败被记录而不抛出到正文生成流程
