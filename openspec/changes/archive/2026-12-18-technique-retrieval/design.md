# Design

## Context

见 `proposal.md - Why`。当前实现的关键事实：

- 技法存储与三张既有表在 `packages/novel-store/src/index.ts`：`techniques`（已有 `novel_id`、`usage_ledger`、`status`、`scope` 等列）、`technique_feedback`、`technique_shadow_log`。技法检索目前主要落在 `packages/plugin/src/novel-writer/technique-store.ts` 与 `technique-learn.ts`。
- `packages/plugin/src/novel-writer/context.ts` 的 P7 只调用 `queryTechniques({ sceneType, contextText, limit: 5 })`；`inferSceneType` 用章节标题加整本 `synopsis` 的单一关键词判断。`formatSnapshotToolOutput` 一律输出 shadow 候选段，pipeline 依赖提示词步骤 2.5 调 `confirm_techniques` 后再手工写入 writer prompt。
- `save_technique`/`save_chapter_techniques` 经 `normalizeTechnique()` 将空、非法或 `general` 场景标签收敛到 `["general"]`，但 `queryTechniques` 的具体场景匹配只接受 `canonical.includes(query.sceneType)` 或空交集，显式 `["general"]` 不会命中 `dialogue` 等具体场景。
- `search_techniques` 目前仅支持名称/原则/指令子串、场景、层级、状态过滤，默认返回 10 条、无分页，且未接入 writer/reviser 的权限；`confirm_techniques` 只在 pipeline 等少数 agent 中可用。
- `packages/novel-store/src/memory-injection.ts` 的 `memory_injection_snapshot.techniques` 只收 `verified` 技法，且 `readMemoryInjectionSnapshot` 没有 plugin 运行时代码消费；`writer` 提示词却声称基线快照包含“技巧卡”。
- 项目级 `technique_injection` 只由服务端读取和展示，plugin 的上下文组装/pipeline 没有在运行时读取它；`technique-shadow-loop` 主规格仍残留旧的“双源/自动转正”表述。
- 当前活动变更 `import-continuation-consistency` 已修改 `scope` 判定并加入 `rescopeTechniques`；本设计复用该结果，不重写内容性质判定规则。同项目的 `author-style-ledger` 保持独立。`technique-ui` 主规格仍残留已退役全局库的来源徽标/归属选择要求，与当前单书库面板代码冲突；本变更只在 delta 中清理该旧 requirement，不新增或改动 UI 功能。

本地优先约束：数据仍落在 SQLite/`novel.db`，不引入网络数据库与向量服务；FTS5 复用仓库现有 `chapter_summary_fts`/`memory_fact_fts` 的建立与降级模式。

## Goals / Non-Goals

**Goals:**

- 建立一个统一的技法检索与激活出口，覆盖自动预选（push）和 AI 按需检索/读取/激活（pull）。
- 让拆章/学习得到的 `unverified` 技法在没有 `verified` 前置条件、没有 `adult` 误标、没有整书 synopsis 污染的情况下进入相关章节候选。
- 让 writer 与 reviser 在 pipeline 忘记调用确认工具、直接写作或写作中遇到具体问题时都能获得可用技法；让 auditor 看到同一激活集合并提交真实使用反馈。
- 统一处理书级归属、内容性质双闸门、预算、饱和度、去重和可观测性，去掉两套并存的半成品路径。

**Non-Goals:**

- 不做跨书共享技法库、作者风格偏好卡、向量数据库或语义重排服务。
- 不为技法管理 UI 新增字段、按钮或公开 HttpApi；本变更不触碰 i18n locale 文件。
- 不自动把 `unverified` 转正、不自动删除/降级技法、不改变现有导入拆章/设定审阅/清理修订流程。
- 不重写 `memory_injection_snapshot` 的其他四类记忆卡（角色、伏笔、事实、planned 设定）；只处理其技巧段与统一技法检索的重复/死路径。

## Decisions

### D1：单一知识源与检索元数据

- `techniques` 仍是唯一技法知识源，不新建平行技法卡表。沿用既有 `technique_feedback`、`technique_shadow_log`、`usage_ledger`。
- 在 `techniques` 新增可空列：
  - `when_to_use`（text）：什么情况下使用；
  - `problem_tags`（JSON 字符串数组）：对话平淡、潜台词不足、转场生硬、节奏拖沓、情绪直述、悬念不足、人物模板化等可检索问题标签。
  两列均为可选，旧数据为空不阻塞检索；现有 `name/principle/instruction/common_misuse/scene_types/evidence` 继续作为核心内容。
- 新增 `technique_fts` FTS5 trigram 索引，覆盖 `name`、`principle`、`instruction`、`common_misuse`、`when_to_use`、`problem_tags`（标签值以分隔文本投影，不直接把 JSON 标点作为文本）和证据标注。写入/合并/重分类后同步索引；历史数据通过幂等迁移回填。索引不可用或查询失败时回退到 `techniques` 表的结构化+词项匹配；不足 trigram 长度的中文短查询同样走结构化标签/子串匹配，主流程静默降级。
- 明确书级归属：章节/学习/提取/种子等 agent 入库路径写入由当前书上下文解析的 `techniques.novel_id`，解析不唯一时拒绝写入；所有 agent 检索/读取/激活/反馈查询强制带 `novel_id`。管理面板手工条目可继续不传 `novel_id`（不新增公开协议字段）：单书项目自动归属唯一书；多书项目不猜测归属且不向 agent 返回，保留数据供人工/后续显式归属。
- `memory_injection.ts` 的 `or(isNull(novel_id), eq(novel_id, novelId))` 通用过滤不再用于 agent 技法召回，避免多书串用。

**替代方案**：新建 `technique_retrieval_metadata` 表或独立索引库。放弃原因是需要双写、容易漂移，且现有 `techniques` 已具备大部分元数据；FTS 索引由存储层从同一行投影即可。

### D2：统一检索与可解释排序

在 plugin 内建立统一检索语义层（不新增网络接口），所有消费者——快照、`search_techniques`、`read_technique`、`activate_techniques`——共用同一套过滤、排序和输出格式。

**输入上下文**：

- 当前书 ID、章节 ID/序号、任务阶段 `outline | draft | revise | audit`；
- 章节标题；
- 章节大纲与快照中的场景硬约束清单（解析为多个场景标签）；
- 修订/审计时的用户反馈原文与当前正文片段；
- 可选的自然语言 `query` 与结构化过滤（`scene_type`、`level`、`purpose`、`limit`、`cursor`）。

**场景判定**：从本章大纲/场景清单提取多场景并集，章题作为弱补充；每章场景类型只由当前章节信息决定，整书 `synopsis` 仅可作为弱背景文本，不得把其关键词升级为全书章节的场景类型。无场景线索时按 `general` 跨场景检索。多场景章节按场景并集候选、按覆盖场景数和语义相关度排序。

**硬过滤（先于排序）**：

1. 只保留当前 `novel_id`；
2. 排除 `archived`/`retired`/显式停用条目；
3. 对 `scope=adult` 应用书级 `content_nature` + 章节 `content_nature` 双闸门；
4. 不按 `unverified`、低置信度或 `status` 硬过滤；这些只作为软权重和探索名额。

**排序信号**（确定性、可解释；具体权重放在单一常量表并用场景测试固定行为）：

- 大纲/`query` 与技法文本的 FTS/词项相关性（高权重）；
- 场景匹配：具体场景精确命中最强，`general` 通配命中为次强；
- `problem_tags`/`when_to_use` 与任务问题短语的匹配；
- `level`/任务阶段适配；
- 置信度、历史正向 `was_used` 的反馈成功率（软权重；`verified` 略有加成但不是门槛）；
- 近期饱和度：`usage_ledger`/相对当前卷或近 14 章的激活/使用密度，重复过多则扣分；
- 探索名额：通过全部硬过滤的 `unverified` 保留最多 2 个候选曝光位，防止被高置信条目永久挤出；
- 去重：规范化名称相同或指令高度近似只保留相关性最高的一条；
- 预算：先做小范围候选裁剪，再以 1000 token 为单章最终激活预算做贪心选择；遇超长条目跳过继续尝试后续较短条目（修正当前 `break` 造成的饥饿）。

**相关性门槛与自动预选**：自动推荐只在候选至少命中一个实质信号（大纲/`query` 相关度达到阈值、具体场景精确命中（仅 `general` 通配不算实质命中）、或 `problem_tags`/`when_to_use` 命中）时生效；仅有高置信度、新入库时间或 `general` 通配不足以触发自动推荐。未验证曝光位只保证进入候选池，自动预选的 2–3 张仍须满足该门槛。阈值和权重集中在一处常量配置并由场景测试固定，避免散落在各 prompt。

**输出分层**：

- `TechniqueCandidateCard`：`id/name/scene_types/when_to_use/instruction`（截断）、`match_reason`、置信度、状态、来源章节；用于快速浏览与选择；
- `TechniquePlaybookCard`：`id/name/when_to_use/instruction/common_misuse`，只占便携预算，供 writer/reviser 直接执行；
- 完整 `principle/evidence/feedback` 仅在 `read_technique` 显式请求时返回，避免把长证据反复塞进每个 prompt。

**替代方案**：继续按置信度+入库时间 top 5。放弃原因是长书拆章产物全部是 `unverified/0.5`，按该排序无法定位当前章节真正相关的技法；首版也不引入 embedding，保持本地、确定、无额外模型调用，后续可在同一检索层加语义重排。

### D3：自动预选（push）与运行时注入

- `technique_injection` 在 plugin 运行时通过既有 `readTechniqueInjection` 语义解析：缺省开启，只有显式 boolean `false` 关闭；解析结果写入快照/工具元数据与输出提示，agent 不再凭提示词猜测。
- `assemble_context_snapshot` 在注入开启时返回：
  - `本章推荐技法`：运行时自动选择 2–3 张 playbook cards（受 1000 token 预算约束）；
  - `相关候选`：最多 5 张候选卡，供 pipeline/agent 调整；
  - `injection_enabled / active_ids / technique_count` 等元数据。
- `assemble_context_snapshot` 接受可选 `purpose`（`outline | draft | revise | audit`，默认 `draft`）并传给统一检索；只有 `draft`/`revise` 的注入开启路径写入自动激活集合，`outline`/`audit` 默认只取参考候选。
- 自动预选在本轮视为一次 `channel=auto` 的激活，按章节/技法/用途幂等写入 `technique_activation`，使 writer、reviser 与 auditor 看到同一集合；自动预选本身不增加 `usage_count`，只有最终激活集合在正文成功落库/修订落库时才计入注入；pipeline 随后的显式激活可替换（含空列表清空）或追加，但最终上限仍为 3 条。
- writer 可以直接读取该快照中的推荐技法，不要求 pipeline 记得调用确认工具；reviser 通过 pipeline 派发时携带的同一激活集合使用，并可在修订中按需检索。pipeline 仍可在步骤 2.5 用 `activate_techniques` 保留、删除或替换默认集合；最终激活集合最多 3 条。默认集合是确定性基线，不是强制配额。
- 当 `technique_injection=false` 时，快照不生成推荐卡或激活集合；shadow 候选只作为检索/审计反馈元数据，不得成为 writer/reviser 的写作指导，writer/reviser 的按需检索/读取/激活入口也不得返回可用于写作的技法内容（工具返回 shadow 提示或空结果），不能因 prompt 猜测而“偷偷注入”。director 的技法管理/学习问答不受 shadow 开关影响。
- **统一重复通道**：
  - P7 的 `queryTechniques` 独立查询改为统一检索的输出（或直接删除重复调用）；
  - 从 `memory_injection_snapshot` 移除独立的 `techniques` payload/生成路径，不再按 `verified` 生成第二套技巧卡；该表保留给其他四类记忆卡（如未来消费），统一检索直接输出到快照。删除 `buildTechniqueCards` 的独立过滤及对应旧测试，避免死路径与 `verified`-only 旁路。
  - `writer.ts` 中以“记忆注入包包含技巧卡”为依据的旧提示词同步改为真实消费路径。
- 快照输出明确区分“候选（未激活，不得直接当成 writer 指令）”与“推荐/已激活技法卡（可交付 writer/reviser）”，移除注入开启时仍打印 `shadow mode` 的矛盾表述。
- 兼容冲突处理：`import-continuation-consistency` 中已新增的 `流水线注入指引与缺省配置一致` 要求流水线必须执行确认后再注入，这与本设计的自动预选保底冲突。2026-12-18 核对：其实现代码已合入 main，但 change 尚未归档（8.2 仍等待人工验收），因此本分支不修改其他 change 的提案工件。合并不变量：若它先于本变更归档，归档前必须将该 ADDED requirement 改写为“运行时自动预选 + pipeline 可调整 + 显式关闭才 shadow”；若本变更先归档，后续归档它时必须按本变更主规格重写该 requirement，MUST NOT 并存“必须确认才可注入”与“未确认仍有默认推荐”两种规则。

### D4：按需工具与激活集合

**工具面**：

1. `search_techniques`（升级现有工具）：
   - 新增 `query?: string`（自然语言问题描述）、`purpose?: "outline" | "draft" | "revise" | "audit"`、`cursor?: string`；
   - 保留并兼容 `keyword`、`scene_type`、`level`、`status`、`limit`；
   - 接受/解析当前 `novel_id`、章节号或章节 ID 与可选 `content_nature`；缺失章节时按非成人从紧处理，和快照使用同一双闸门；
   - 返回紧凑候选卡与页码游标；空结果区分“库为空”“过滤无匹配”“问题无相关匹配”，与现有 `technique-library` 空结果规则一致；
   - 支持 `query` 为空时的类别浏览，返回规范场景/问题标签及计数；`status` 过滤继续服务学习/管理场景，不作为默认写作硬门槛。
   - 注入关闭的 shadow 模式下，pipeline/auditor 仍可读取 shadow 候选反馈所需信息，writer/reviser 调用不得获得可用于写作的技法指导。
2. `read_technique`（新增）：
   - 按 id 读取完整 `principle/instruction/common_misuse/evidence/反馈摘要/使用统计`；
   - 同样执行当前书归属与内容性质双闸门；
   - 接受章节与 `content_nature` 上下文；同一章节轮次的调用方应复用快照已确定的章节性质；
   - 找不到/被闸门拦截时返回明确失败文本，不泄露其他书信息。
3. `activate_techniques`（新增，`confirm_techniques` 保留为兼容别名）：
   - 输入 `ids`、`chapter_id` 或 `chapter_number`、`purpose: "draft" | "revise"`、`mode: "replace" | "add"`（默认 `replace`）、可选 `content_nature`；`outline`/`audit` 只能读取候选，不可激活；
   - 校验：同一书、`replace` 0–3 条、`add` 合并后 1–3 条、非停用/非归档、通过内容性质闸门、id 来自当前书；
   - `replace` 以给定 ids 替换该章节/用途激活集合，空 ids 清空；`add` 仅在合并后仍为 1–3 条时追加，否则拒绝；幂等写入本轮激活集合并返回 0–3 张 `TechniquePlaybookCard`；
   - 不把原始候选文本直接写入 writer prompt；只返回格式化的“写作技法指导”卡。
4. `record_technique_feedback`（沿用现有工具）：
   - 注入模式下 auditor 对激活集合记录 `was_used`、0–1 `score`、`comment`，未激活候选不要求反馈；shadow 模式保留全部候选反馈但不计入注入统计。

**激活集合的载体**：新增轻量 `technique_activation` 关联表（非平行技法卡表，不复制技法正文），字段至少包含 `novel_id`、`chapter_id`、`technique_id`、`purpose`、`channel (auto|on_demand)`、`active`、`created_at`、`updated_at`，对 `(novel_id, chapter_id, technique_id, purpose)` 建唯一约束，并在章节删除/书籍删除或重排导致章节失效时清理对应行。`replace` 通过切换同用途行的 `active` 状态维护当前激活集合，不删除历史行。`usage_count`/`usage_ledger` 不在检索或自动预选时增加，而是在 `write_chapter`/`revise_chapter` 成功落库时对仍处于激活状态的条目按 `(novel_id, chapter_id, technique_id)` 去重增加，避免同一个技法在同一章因不同用途、重复自动快照或替换后重加而重复累计。它解决三个问题：

- pipeline、writer、reviser、auditor 是不同会话/子代理，需要共享同一激活集合；
- 重复自动快照/同一技法被多次激活时不重复累计注入；
- auditor 可按章节获取完整激活集合，不依赖 pipeline 的转述准确性。

注入计数只在最终成功落库时按章节/技法去重更新一次；`was_used`/score 只写 `technique_feedback`（真实使用判断），两者分开统计。`confirm_techniques` 作为兼容名调用同一实现，不再维护两套计数语义。

**权限矩阵**（遵循最小权限）：

| Agent | search/read | activate | save/verify/promote | 备注 |
|---|---|---|---|---|
| `pipeline` | 允许 | 允许 | 禁止 | 负责本章最终激活集合 |
| `writer` | 允许 | 允许 | 禁止 | 读取自动推荐并按问题主动检索 |
| `reviser` | 允许 | 允许 | 禁止 | 按审计问题/用户反馈定向激活 |
| `auditor` | 允许 | 禁止 | 禁止 | 评估同一激活集合并写 feedback |
| `outliner` | 允许 | 禁止 | 禁止 | 规划场景时参考结构/节奏技法 |
| `director` | 允许 | 不用于默认写作 | 技法学习流程允许既有保存/转正/晋升 | 用户问答与学习入口 |

**主动调用纪律（写入各 agent prompt）**：

- pipeline 步骤 2.5 改为：读取运行时自动推荐与候选；可按章节大纲调整并调用 `activate_techniques`；无需从提示词推断开关；不要求每章强制搜索。
- writer 步骤 0 读取快照推荐；写作前/写作中当出现“对话平淡、转场生硬、节奏拖沓、情绪直述、悬念不足、人物模板化”等具体信号，且自动推荐为空或不匹配时，调用 `search_techniques(query=问题描述, purpose="draft")`，选 1–2 条后以 `mode="add"` 调用 `activate_techniques` 增补到默认推荐中；pipeline 调整最终集合可用 `replace`。不需要时禁止为了调用工具而调用；正文不得出现技法名称/标签。
- reviser 以审计问题或用户反馈作为 `purpose="revise"` 的 `query`，优先参考候选的 `common_misuse`；不得把技法说明写进正文。
- auditor 只评估本轮激活集合（shadow 模式为全部候选），不得自行激活；未收到激活集合时跳过并明确说明。
- outliner 以 `purpose="outline"` 调 `assemble_context_snapshot` 或 `search_techniques` 获取结构/节奏类参考，不触发 draft 自动激活；不把技法文本直接写进章纲，章纲只保留可执行场景设计。
- 同步清理权限与提示词不一致：`writer`/`reviser` 增加技法工具权限；`auditor` 不再拥有 `confirm_techniques`；`outliner` 的 `search_techniques` 权限配套写入提示词；`director` 的技法学习 `scope` 提示改成通用存疑标 `general`，与既有 `cleaner`/工具描述一致。
- 同步更新工具描述与提示词中的旧引用：`verify_technique` 等不再声称“confirmed 后进入记忆注入的本书技巧卡候选”，改为说明已验证技法在统一检索中的排序收益；所有 `confirm_techniques` 说明指向 `activate_techniques` 兼容入口与最终激活集合语义。

### D5：反馈与质量闭环

- 反馈流程：pipeline/writer/reviser 产生激活集合 → auditor 评估实际运用 → `record_technique_feedback` → `updateConfidenceFromFeedback` 更新置信度；作者显式 `verify_technique` 才把 `unverified` 转为 `verified`（现有 `technique-chat-learning` 与代码语义），不恢复旧的自动转正规则。
- 排序使用反馈成功率（而非仅 `confidence`）和近期饱和度；同一技法在近 14 章/当前卷被过度激活或使用会降权，避免连续复制形成口癖；`unverified` 通过硬过滤后保留最多 2 个探索曝光位。
- `technique_shadow_log` 记录候选检索上下文；`metrics` 增加至少以下维度（复用现有 `c6-technique` 域）：`technique.retrieved`、`technique.auto_selected`、`technique.pulled`、`technique.activated`、`technique.injected`、`technique.search.empty`、`technique.feedback.used`、`technique.p7.trimmed`；成功/失败均可观测，指标写入失败不得阻断写作。
- `technique_shadow-loop` 既有自动转正/双源全局库 requirement 与当前单书库实现冲突：本变更按 D1/D5 用 delta 修正为“反馈只推置信度、作者确认转正；只从当前书库曝光”，并在实现中移除 dual-source 残留代码或测试假设。

### D6：工具注册、上下文与预算接入

- 所有工具在 `packages/plugin/src/novel-writer/tools/` 注册并纳入 `createNovelWriterTools`；`search_techniques`/`read_technique`/`activate_techniques` 接收 `novel_id` 或从会话绑定/章节归属解析，解析不唯一时拒绝跨书操作。
- `assemble_context_snapshot` 与 `assembleWriterSnapshot`：
  - 在共享快照路径中调用 D2 检索服务并替换 `context.ts` 的 P7 `queryTechniques`；`formatSnapshotToolOutput` 渲染“推荐/候选”区，`renderSnapshotSection` 继续输出轻量会话上下文，不在两个渲染面各查一套；
  - 技法检索必须在章纲解析之后执行，读取已解析的章节大纲/场景清单；不再沿用 `assembleSnapshot` 内基于标题+整书 synopsis 的旧场景推断，必要时把 P7 查询迁移到 `assembleWriterSnapshot` 的章纲解析之后或把解析结果传入检索层；
  - 快照工具增加可选 `purpose`（默认 `draft`）并传播到检索与自动激活；修订场景显式使用 `revise`；
  - 将推荐与候选输出纳入快照预算（P7 预算仍约 1000 token；候选总长度另设独立小预算，不挤占 P0-P6 必需段）；
  - `technique_injection` 运行时读取，不依赖 `check_project_config` 的 LLM 调用；
  - 快照/工具元数据提供 `injection_enabled`、`candidate_count`、`active_count`、`active_ids`，便于 pipeline 与测试核对。
- 章节内容性质参数传播：pipeline 在步骤 2 调 `assemble_context_snapshot` 时得到的章节 `content_nature`（缺省从紧为 `general`）必须随本轮任务传给 writer/reviser 的技法工具上下文；writer/reviser 在 `search_techniques`/`read_technique`/`activate_techniques` 中复用同一值。无法确定时所有入口按非成人处理，不得猜测为 `adult`。
- `tool` 执行边界对检索/JSON 解析/存储故障做降级（返回空候选或明确失败原因），不让技法故障中断正文生成；不使用 `any`，JSON 字段按 Schema/类型守卫解析，保持 Effect 生成器的命名服务绑定风格。
- 不改公开 Protocol/HttpApi，因此本变更默认不需要执行 `packages/client` 的 SDK 再生成；若实施中发现必须扩展公开 `Technique` 契约，先修改 design/proposal 并执行 `cd packages/client && bun run generate`，不得手改 generated 文件。

## Risks / Trade-offs

- [关键词/FTS 不能完全理解语义，AI 的“按问题找技法”可能漏召回] → 增加 `problem_tags`/`when_to_use` 结构化字段、场景多标签与探索曝光位；把相关性阈值与排序权重集中配置并覆盖大库测试；预留后续 embedding 重排接口，不在首版引入新服务。
- [自动预选占用上下文，可能挤压人物/风格/设定] → 推荐卡限制 2–3 条、1000 token 内，完整证据只在 `read_technique` 返回；P7 之外保留独立小预算并沿用现有 P0-P6 优先级，超预算跳过而非截断主上下文。
- [自动推荐让 AI 过度依赖而不再主动搜索] → 推荐卡是最小默认集合，prompt 给出具体问题触发条件与“自动推荐不足/不匹配”检索规则；保留 `purpose="revise"` 和按用户反馈检索路径；通过 `technique.pulled` / `technique.search.empty` 指标验证主动调用是否发生。
- [AI 在正文里写出技法名称或控制标签] → writer/reviser prompt 明确技法只指导构思，不进入正文；auditor 的反馈检查与现有文风/控制层审计共同兜底；输出格式只提供简短指令不提供内部字段标签。
- [激活集合适配多轮修订时陈旧或重复] → 按 `(novel_id, chapter_id, technique_id, purpose)` 幂等关联，章节重写/修订以同一 chapter_id 重新评估；auditor 以实际章末正文判断 `was_used`；不影响其他章节。
- [多书旧数据无 `novel_id` 可能暂时不可用] → 单书项目自动回填；多书项目不静默归属、不跨书返回，保留数据并提示归属；不让导入/写作主流程因归属歧义失败。
- [`import-continuation-consistency` 同时修改 `technique-injection`/`technique-library` delta] → 实施前先对齐 requirement 合并顺序；本变更以 `scope` 纠偏为前置，不重复定义内容性质规则，避免两个 change 各自覆盖同一个 requirement 的旧版本。
- [删除 `memory_injection_snapshot` 技巧段可能影响未来记忆系统] → 只移除“verified-only 独立技巧通道”与无消费方生成，不删除其他记忆卡的 payload/表；保留统一检索服务输出供未来物化缓存复用。

## Migration Plan

1. `packages/novel-store`：幂等新增 `when_to_use`、`problem_tags` 可空列、`technique_activation` 表与 `technique_fts` FTS5 索引；补同步/回填脚本与旧库打开自动迁移；新字段均可空，旧版本程序仍能读取。
2. 数据回填：重建 `technique_fts`；单书项目回填 `techniques.novel_id`；多书空归属保持原样且不参与新检索；不删除、不改写既有 `evidence/status/confidence/scope`。`director` 的旧 `adult` 文案按 `import-continuation-consistency` 的 `scope` 规则修正；已有条目重判复用既有 `rescopeTechniques`。
3. 插件切换：先上线统一检索与运行时注入开关，再替换 `assembleSnapshot` P7 查询与 `memory_injection_snapshot.techniques` 重复路径，随后开放 `search_techniques` 新参数、`read_technique`、`activate_techniques` 与权限/prompt；同一提交内保持 `confirm_techniques` 兼容别名，避免旧提示词瞬间失效。
4. 观测与验收：上线后检查指标与日志，确认 `technique.auto_selected`/`technique.pulled`/`technique.activated`/`technique.feedback.used`、空结果与降级路径；跑受影响包 typecheck、oxlint、单测与含假 LLM 的端到端夹具。
5. 回滚：旧代码可忽略新增列/FTS/激活表与工具；撤回插件改动后原有 `techniques`/反馈/证据完整保留。不得通过删除旧表或清空技法数据做回滚。

