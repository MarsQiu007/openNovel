# Design

## Context

当前导入链路（`orchestrate.ts` → 快速拆章 / AI 拆章队列）只写卷章正文；AI 拆章 `cleaner` 只产出修复文本、5 类设定与技法，快速拆章「AI 整理」的设定还需人工审阅才生效。快照装配（`context.ts` / `recall.ts` / `budget.ts`）已支持角色五维档案、`style_guide.rules`、`story_spine_entries` 与段摘要，但导入书这些数据为空；且 `character_states` 无行时活跃角色为空，`cleaner` 把存疑技法标为 `adult` 后被书级 `content_nature='general'` 闸门过滤。仓库已有 `derived-data-upgrade` 两阶段升级、`ManualEditSyncQueueTable`（`source="upgrade"`）与 `rebuildChapterDerivedData` 单章重建管线，但升级注册表用 `innerJoin` 查缺指纹摘要，导致零摘要导入书完全不被检出。

## Goals / Non-Goals

**Goals:**

- 导入新书在拆章/整理结束时即具备可续写的文风基线、角色五维档案、逐章摘要、结构化主轴与末章角色状态。
- 存量导入书通过既有升级横幅显式确认后补齐基线，成本可预估、过程可暂停恢复、人工已改字段不被覆盖。
- 续写快照不再因缺状态行丢失活跃角色；原作风格与人物言行成为 writer 与 auditor 的硬约束。

**Non-Goals:**

- 不引入新的独立后台队列系统或向量数据库；不改动已导入正文与人工审阅门禁。
- 不在本变更实现 `author-style-ledger` 偏好卡表与面板。

## Decisions

### D1：单章派生记忆随既有阅读同次产出，不增加逐章 LLM 调用

- AI 拆章 `cleaner` 的 JSON 契约新增可选字段 `chapter_memory`：
  - `summary`（150–250 字）、`key_events`（字符串数组）、`char_changes`（`角色名：变化`）
  - `spine`：`[{ content, kind }]`，kind 沿用 `main / subplot / character / foreshadow`
  - `character_states`：`[{ name, location, mood, summary, active }]`（本章末主要角色落点）
  - `profile_clues`：`[{ name, appearance?, speech?, tone?, personality?, mannerism?, quote? }]`（本章观察到的言行线索，quote 须为本章原文台词）
  - `style_clues`：字符串数组（本章观察到的句式、节奏、视角、描写习惯）
- 落章 commit 的同步事务内：写入 `chapter_summaries`（带 `source_fingerprint`）、`story_spine_entries`（`status="synced"`，按 `novel_id + chapter_id` 幂等替换）、实体引用与摘要 FTS。`profile_clues` 与 `style_clues` 追加到该章派生记录（或随章笔记持久化），供收尾蒸馏汇总，**不在单章直接覆盖正式 `character.profile` / `style_guide`**，避免单章以偏概全。
- 快速拆章「AI 整理」章节单元同样产出 `chapter_memory` 并直接落库（属可再生派生记忆，与 `manual-edit-sync` 同口径）；纠错建议与设定候选仍分别走清理修订审阅与设定审阅收件箱。
- **降级**：模型未输出或输出非法 `chapter_memory` 时不阻塞落章，该章保持无摘要行，由收尾或存量升级补建。

### D2：全书续写基线蒸馏采用「只补空缺 + AI 键追踪」的非破坏合并

- 新增共享服务 `distillContinuationBaseline(db, novelId, llm)`（AI 拆章收尾、快速拆章整理收尾、存量书升级收尾三处复用）：
  - **输入**：卷章清单、全部章节摘要与关键事件、主要角色既有 description 与单章 `profile_clues`、代表性原文抽样（首章、中间章、末章及高台词密度章，总字数硬上限约 16000 字，逐章截断保留首尾）。
  - **输出**：`style_guide`（`tone / pov / tense` + 扁平规则 `句式节奏 / 对话占比 / 描写密度 / 叙事腔调 / 章节收尾 / 禁忌表达`）、`style_anchors`（2–3 段原文代表段落，每段 ≤300 字）、主要角色五维 `profile` 与代表台词 `quote`、末章 `character_states`。
  - **原文可追溯校验**：锚点 `excerpt` 与角色 `quote` 必须能在对应章节正文中逐字匹配（换行归一化后 `includes`），不匹配则丢弃该锚点并记录，禁止编造原文。
- **人工修改保护**：
  - `style_guide` 新增可空列 `anchors`（JSON）与 `baseline_meta`（JSON：`{ generated_at, source_fingerprint, ai_keys, ai_values }`）。
  - 首次蒸馏：填充空的 `tone/pov/tense`，写入基线规则并记录 `ai_keys / ai_values`。
  - 重复蒸馏/升级重跑：仅更新「属于 `ai_keys` 且当前值仍等于 `ai_values[key]`」的键；用户改过的键、手动新增的键一律保留；`tone/pov/tense` 非空不覆盖。
  - 角色 `profile`：逐维度只填当前为空（或空白字符串）的维度，非空维度不覆盖；代表台词写入 `extensions["代表台词"]`（仅在该键为空时写入）。
  - 末章 `character_states`：按 `(novel_id, character_id, chapter_id)` 幂等写入；已有该章状态行时不重复插入。
- `novels` 新增可空列 `continuation_baseline_at`（整数时间戳）标记基线已完成，供升级任务 `appliesTo` 幂等判定。

### D3：存量书复用 `derived-data-upgrade` 两阶段管线，收尾串联基线蒸馏与技法重判

- **修复零摘要漏检**：`chapter-summaries` 任务与 `estimateUpgradeCost` 改为以 `ChapterTable` 为主表 `LEFT JOIN ChapterSummaryTable`，命中条件为「章节有非空正文，且（无摘要行或 `source_fingerprint IS NULL`）」。
- **新增升级任务**：
  - `continuation-baseline`（`kind="ai"`, `target="continuation_baseline"`）：有正文章节且 `continuation_baseline_at IS NULL` 时待执行；成本预估新增 `aiBaselineCalls: 1`。
  - `technique-scope-rescue`（`kind="ai"`, `target="technique_scope"`）：书级 `content_nature='general'` 且存在 `scope='adult'` 技法时待执行；按每批 10 条估算 `aiTechniqueBatches`。
- **执行编排**：
  - Phase 1（确定性，单事务）：正文指纹 → 已有摘要的段摘要与缺失 `story_spine_entries` 重建 → 实体引用扫描 → legacy 主轴转换。
  - Phase 2（逐章 AI）：复用 `ManualEditSyncQueueTable(source="upgrade")` 与 `rebuildChapterDerivedData` 补齐缺摘要章节；同时扩展 `rebuildChapterDerivedData` 的 prompt，使其在重建摘要时一并产出本章 `character_states` 与 `profile_clues/style_clues`（落库到章级派生记录，末章状态在 Phase 3 统一校准）。
  - Phase 3（收尾 AI）：当 run 内全部章节到达 `synced` 后，由升级进度推进逻辑在同一 run 上执行一次 `distillContinuationBaseline` 与批量 `rescopeTechniques`（逐批调用，单批失败可重试，不重复已重判条目）；全部完成后 run 才进入终态。暂停/恢复沿用既有 run 状态机。

### D4：快照活跃角色空状态回退与文风锚点预算

- `assembleSnapshot` 活跃角色选取：先按既有逻辑取 `active=1` 最新状态角色；若结果为空且 `CharacterTable` 有未退场角色，则回退按「主角优先 → 档案完整度 → 更新时间」取前 N 名（沿用 P1 条数与 token 预算），`location/mood/summary` 为空时不渲染对应空标签，仅渲染角色名、定位、描述与五维档案。续写产生真实状态后自动恢复状态驱动。
- `StyleGuideInfo` 增加 `anchors`；`context.ts` 在 `styleGuideRuleLines` 后渲染「文风锚点（模仿句式与叙事腔调，禁止照抄原文情节）」；`budget.ts` 在 P4 内按「基调/视角/时态 → 显式规则 → 文风锚点」顺序裁剪，锚点独立上限约 400 token，超出时整条丢弃并置 `styleGuideTruncated`。

### D5：Writer 原作风格优先 + 人物言行硬约束 + Auditor 快检补盲

- `writer.ts` 在 33 条规则前新增最高优先级总则：
  1. **原作风格优先**：快照风格段存在基调/视角/时态/规则/文风锚点时，视角、时态、句式、对话与描写密度、节奏、收尾方式以快照为准；规则 1/4/5/6/11/12/17/18/19 中与之冲突的默认商业网文指标（300 字钩子、30% 对话、千字爽点、固定四段配比等）自动让位。
  2. **人物言行硬约束**：活跃角色的五维档案与代表台词为最高优先级约束，对话 MUST 体现 speech/tone，行为 MUST 符合 personality/mannerism 与当前状态，禁止无差别通用腔。
- `pipeline.ts` 步骤 3 明确要求原样传递「风格规则 / 文风锚点 / 活跃角色档案与代表台词」。
- `pipeline.ts` 步骤 4 `PASS` 分支：当快照含非空风格指南或任一角色档案非空时，auditor 快检维度从「仅 23/24/25」扩为「23/24/25 + 1-9（角色/关系）+ 28-31（视角/语言风格/节奏/描写密度）」；第 29 维须对照风格规则与文风锚点检查叙事腔调漂移与模板化 AI 腔，第 3 维须对照 speech/tone/代表台词检查言行偏离。

### D6：技法 `scope` 纠偏与流水线注入对齐

- 统一 `cleaner.ts`、`tools/technique.ts` 与 `technique-library` 契约：仅当技法本身专门描述成人/情色场景写法时标 `adult`；通用叙事/文笔/对话/节奏/人物技法即使出自成人书籍或判断存疑也标 `general`。
- 新增 `rescopeTechniques`（复用 `relevelTechniques` 批量判定模式）与 `updateTechniqueScope` 存储函数：仅更新 `scope` 与 `updated_at`，不动证据、状态、置信度与使用次数；在技法库面板与升级任务中提供入口。
- 修正 `pipeline.ts` 步骤 2.5 文案：shadow 为「显式配置 `technique_injection=false` 时」的行为，缺省为开启；明确对话内直接续写也必须执行步骤 2.5 评估与 `confirm_techniques`。

### D7：同人异称归并（正式名 + `profile.extensions.aliases` + 名册注入 + 引用全量迁移）

- **别名载体（零表结构变更）**：复用 `characters.profile` 的 `extensions.aliases`（`；` 分隔字符串，与 `extensions.代表台词` 同模式），不新增列、不触全局库迁移；`check_novel_settings` 与 P1 `charTokens` 预算天然兼容。`novel-store/src/profile.ts` 导出 `normalizeCharacterName`（trim、去成对首尾引号/书名号、折叠连续空白）、`parseCharacterAliases`（兼容 `aliases` 与历史 `称谓` 键，按分号/逗号/顿号/换行切分去重、剔除正式名）与 `mergeCharacterAliases`。
- **统一解析（唯一命中才复用）**：新增 `resolveCharacterByNameOrAlias`，按「UUID → 归一化正式名 → `aliases` 唯一命中」解析；别名被多个角色共享时返回歧义，MUST NOT 静默新建或覆盖。接入 `save_novel_settings`（含 `resolveCharRef` 预加载全库角色正式名与别名，修复跨批次关系引用查不到既有角色的缺陷）、`manage_characters`、`persistChapterMemoryTx`、`applyContinuationBaseline` 与 `resolveCharacterReference`。
- **拆章名册注入（事前预防）**：`import_split_extract` 输出末尾附「本书已有角色名册」（最多 60 人、约 2000 字硬上限，含正式名/定位/描述摘要/称谓别名）；`director` 拆章步骤要求原样传给 `@cleaner`；`cleaner` 指引明确：本章人物与名册角色同指（含本名、简称、亲属/职业/社交称谓）时 MUST 复用正式名，新称谓写入 `profile.extensions.aliases`，关系一律使用正式名。
- **异名合并与全量引用迁移**：新增 `mergeCharactersIntoTarget`（单事务）：非破坏合并描述与五维档案（只补空、不覆盖代表台词），将被合并角色正式名及其原别名写入主卡 `aliases`；迁移 `character_states`（同章冲突保留主卡已有行）、`relationships`（清理合并产生的自环与完全重复边）、`story_arcs.target_character_id`、`character_map_pins`（同图冲突保留主卡图钉以避开唯一索引）、`entity_refs`、`pending_updates`、`memory_facts.entity_hint`、`description_history` 后再删重复行；同步修复既有 `deduplicateCharacters` 同名合并漏迁移状态/弧光/图钉导致级联删除或置空的问题。`deduplicate_characters` 支持 `keep_id + merge_ids + aliases` 指定合并，扫描时额外输出疑似同指候选（描述含「本名/原名/即/也就是」等同指线索或名归一化包含且描述互证），候选仅报告不自动合并，防止误并母子等不同人物。
- **快照与审计绑定**：快照两个渲染面在角色行展示「称谓：…」；角色绑定视图纳入 `aliases`，唯一别名绑定正式角色，共享别名进入歧义列表，避免 auditor 将「安老师」误判为新人物。

## Risks / Trade-offs

- [单章 cleaner 输出变长导致 JSON 截断或落章变慢] → `chapter_memory` 各字段设条数与字数上限（summary ≤300 字、key_events ≤6 条、states ≤8 人、clues ≤6 条）；解析失败降级为无摘要落章，不阻塞拆章主流程。
- [全书基线蒸馏输入过长超模型窗口] → 输入以「全书章节摘要 + 3~5 个代表章节抽样」为主，硬上限约 16000 字；长书不逐章塞原文。
- [Phase 3 在升级 run 末尾增加状态，可能出现章节全 synced 但基线未完成] → run 完成判定同时检查 `continuation_baseline_at` 与待重判技法数；基线步骤幂等，崩溃后从 Phase 3 续跑。
- [快检维度增加带来少量审计 token 开销] → 仅对「有风格指南或角色档案」的书启用扩展快检；纯空白新书保持原 3 维快检。
- [称谓别名误并不同人物（如母子或同名不同人）] → 仅「归一化正式名相等」或「别名唯一命中」自动复用；子串包含、描述相似或同指线索仅作疑似候选报告，须确认后合并；合并全程单事务且保留主卡非空字段与代表台词。
- [AI 蒸馏的文风规则或档案不准确] → 锚点强制原文逐字校验；档案只补空不覆盖人工设定；风格面板与角色面板可直接查看和修正，修正后重跑不会回滚人工修改。

## Migration Plan

1. `packages/novel-store` 幂等迁移：`style_guide` 加 `anchors`、`baseline_meta` 可空列；`novels` 加 `continuation_baseline_at` 可空列；章级派生线索复用既有 JSON 列或新增可空列 `chapter_summaries.baseline_clues`。旧库打开自动加列，默认 NULL，不改变既有查询结果。
2. 升级注册表新增任务版本 `import-continuation-consistency`，旧书打开时经对账显示升级横幅，用户显式确认后执行。
3. 若新增/调整公开 HttpApi 或 Protocol 字段，在 `packages/client` 执行 `bun run generate`，并在 `packages/opennovel` 注册 httpapi-exercise 场景。
4. 回滚：新列均可空且向后兼容，回滚代码后旧版本忽略新列；已写入的摘要、主轴与技法 scope 修正均为有效业务数据，无需回滚数据。
