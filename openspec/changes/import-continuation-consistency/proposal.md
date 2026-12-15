# Proposal

## Why

导入书籍（快速拆章与 AI 拆章）目前只落库「卷章正文 + 一句话角色简介 + 部分设定/技法」，没有建立续写所依赖的文风基线（`style_guide`）、角色五维档案（`character.profile`）、逐章摘要（`chapter_summaries`）、故事主轴（`story_spine_entries`）与末章角色状态（`character_states`）。即便拆章时抽到了技法，也会因清洗器「拿不准一律标 adult」与导入书 `content_nature='general'` 的双闸门冲突而被静默过滤；写作端默认套用商业网文模板，审计端在确定性检查 PASS 时又跳过角色与文风维度，导致续写在文风、写作技巧、故事连续性和人物言行上全面漂移。

## What Changes

- **导入即建续写基线**：AI 拆章清洗器与快速拆章「AI 整理」在单章一次阅读内，除既有修复/设定/技法外，同步产出章节摘要（summary/key_events/char_changes）、结构化主轴条目与章末主要角色状态，直接写入可再生派生记忆（不走设定审阅收件箱）；AI 拆章收尾与快速拆章整理收尾新增「全书续写基线蒸馏」，从全书摘要与代表性原文抽样中生成 `style_guide`（基调/视角/时态 + 句式节奏、对话密度、描写比例、叙事腔调规则 + 原文文风锚点）和主要角色五维档案（含代表台词锚点），并落库末章活跃角色状态。
- **存量书升级闭环修复与扩展**：修复 `derived-data-upgrade` 注册表对「一行摘要都没有」章节的漏检（缺行即检出）；新增「续写基线蒸馏」升级项与成本预估（缺摘要章节重建 + 1 次全书基线蒸馏 + 可选技法性质重判），复用既有升级横幅的显式确认、两阶段执行、暂停/恢复与失败重试；人工已填写/修改的文风与角色档案字段默认不被静默覆盖。
- **快照装配兜底**：书籍存在角色但没有任何 `character_states` 记录（或无 `active=1` 状态）时，活跃角色段回退纳入主角与主要配角（排除已退场角色），确保五维档案与描述实际进入快照；导入补齐的章节摘要按原生书同构格式重建 `story_spine_entries` 并参与段摘要汇总。
- **技法性质判定纠偏与重判**：将技法 `scope` 判定从「含成人内容或判断存疑标 adult」修正为「仅当技法本身专门描述成人/情色写法时标 adult，通用叙事/文笔/对话/节奏技法一律标 general」，消除普通导入书的技法误杀；提供存量技法 `scope` 批量 AI 重判（保留证据、状态与置信度），并修正 `pipeline` 提示词中把 shadow 模式误写为「默认」的表述，确保续写路径按缺省开启完成技法确认注入。
- **原作风格与人物言行硬约束**：writer 在快照存在风格指南或文风锚点时，以原作的视角、时态、节奏、对话/描写密度与叙事腔调为最高优先级，覆盖默认商业网文规则（300 字钩子、30% 对话占比、千字爽点等）；将角色五维档案与代表台词锚点提升为与 P5 世界观同级的硬约束；修复流水线步骤 4 在确定性检查 PASS 时跳过角色（1-9）与文风（28-31）维度的问题，快检与全量审计均须核查人物言行偏离与文风漂移。

**非目标（Non-Goals）**：

- 不重写或篡改已导入的原文正文；纠错修订仍走既有审阅闭环。
- 不改变原生新书从 architect → outliner → pipeline 的既有创作流程，无风格指南的新书行为保持现状。
- 不在本变更实现跨书共享技法库或跨书作者偏好归纳。
- 不强制开启成人内容双闸门；书级/章节级 `content_nature` 闸门本身保持从紧安全语义。
- 作者风格偏好卡（`author-style-ledger`）作为独立后续变更实施，本变更仅在 `style_guide` 与快照风格段预留兼容边界，不与其共用未落地的表结构。

## Capabilities

### New Capabilities

- `import-continuation-baseline`: 面向导入书籍的续写基线蒸馏与建档能力，覆盖单章派生记忆产出、全书文风与角色五维基线汇总、末章角色状态落库、人工修改保护，以及存量书的检测、成本预估、两阶段升级与幂等重跑。

### Modified Capabilities

- `book-import-pipeline`: 扩展章节整理单元的单读产出（含派生记忆）与 AI 拆章收尾产出（含续写基线汇总）。
- `narrative-split`: 扩展清洗器单章产出契约（章节摘要、角色状态、档案/文风线索），并修正技法 `scope` 抽取规则。
- `derived-data-upgrade`: 修复零摘要章节漏检，成本预估纳入续写基线蒸馏与技法重判。
- `writer-context-recall`: 新增活跃角色在无状态行时的回退纳入契约。
- `story-spine`: 支持由导入章节摘要确定性重建同构的结构化主轴条目。
- `style-rules-pipeline`: 快照风格段支持渲染原文文风锚点；writer 在原作风格存在时以原作风格覆盖默认网文模板规则。
- `character-profile`: 初始化产出档案的主体扩展至导入基线蒸馏，要求输出五维档案与代表台词锚点。
- `character-profile-audit`: 轻量/快检审计不得跳过角色档案对照；确定性 PASS 快检必须覆盖角色、关系与文风维度，并核查文风漂移与人物言行偏离。
- `technique-library`: 修正技法内容性质判断规则，新增存量技法 `scope` 批量重判且保留证据与置信度。
- `technique-injection`: 修正流水线提示词对 shadow 默认值的误导表述，明确续写路径必须执行技法确认注入。

## Dependencies

- 无前置未归档变更依赖；复用已归档的 `derived-data-upgrade`、`manual-edit-sync`、`character-profile`、`story-spine`、`technique-content-nature` 与 `style-rules-pipeline` 能力。
- 后续 `author-style-ledger`（作者风格偏好卡）在本变更归档后实施，届时与本变更的 `style_guide` 风格段并列注入。

## Impact

- `packages/novel-store`：`UPGRADE_TASKS` 零摘要章节检出修复、续写基线升级任务注册、成本预估扩展、存量技法 `scope` 批量更新；新增列/表仅限幂等迁移（如基线状态标记），兼容既有书籍库。
- `packages/plugin`：`cleaner` / 整理单元产出契约与解析、收尾基线蒸馏、`chapter-rebuild` 复用与扩展、快照活跃角色回退与文风锚点渲染、`budget` 预算、writer/auditor/pipeline 提示词与快检分支、技法 `scope` 重判工具。
- `packages/server` / `packages/opennovel`：升级任务执行编排（Phase 1 确定性回填 + Phase 2 章节重建 + 全书基线蒸馏与技法重判）、同步 worker 组合层接入、技法重判接口；若变更公开 HttpApi/Protocol，须在 `packages/client` 运行 `bun run generate` 并注册 httpapi-exercise 场景。
- `packages/app`：升级横幅与成本预估文案展示续写基线项，技法库面板支持触发/查看性质重判；用户可见文案进入既有 locale 体系（新增键或按既有页面约束处理），不硬编码英文。
- `packages/desktop`：无直接改动（随后端与 app 发版）。
- 数据兼容性：既有导入书正文、卷章结构、游标、设定与技法证据全部保留；升级前旧书可继续阅读/写作，仅在用户显式确认后回填派生数据；已有人工编辑的 `style_guide` 与 `character.profile` 非空字段不被覆盖。
