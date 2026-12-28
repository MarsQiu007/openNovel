# Proposal

## Why

AI 拆章在导入建队时被固定为「总字数 ÷ 2500 预估章数 + 2000–3000 目标区间 + 3500 字硬上限让位 + 每章 `cutter` 组章 + 章题重排」，导致明明有清晰章题的原书也会被超出字数上限劈开、重排章号，无法做到「按原书真实分章、AI 只做清洗与拟名」。用户需要：默认有原书章题时优先按真实章节拆分（字数范围仅作可选强制覆盖），并统一补齐无名字章名、统一数字编号与默认卷归属。

## What Changes

- **AI 拆章两分支系统分流（不让模型选路线）**：①「原书真实章模式」——`forceSplitRange=false` 且存档检测到章题时生效：章节边界严格按下一卷/章题行前一句（末章到全书末尾），不受 1500/3500 字硬门截断，**跳过 `cutter` 组章器调用**（窗口范围自动扩展至完整章末，不喂组章正文给模型），直接抽取无标题正文交给 `cleaner` 清洗。②「区间组章模式」——`forceSplitRange=true` **或** 存档未检测到章题（兜底）时统一生效：由 `cutter` 在句流窗口内选切点，执行器统一施加 `[splitRange.min, splitRange.max]`（默认 2000–3000）硬区间闸门（所有章不得超 `max`，仅切到全书末尾的末章允许低于 `min`），取窗宽度自动扩展到 ≥ `max`（大于默认 4500 窗口上限时也覆盖，避免大区间参数死循环）；强制开启时允许跨/切原书章题，区间内非起点原书标题行从正文中剔除。
- **可选强制字数范围（复选框）**：导入参数新增 `forceSplitRange`（缺省 `false`）。`previewToken` 纳入 `forceSplitRange` 防止预览参数漂移。导入预估 `estimatedChapters` 在原书真实章模式（未强制且有原书章题）时取实际检测到的原书章块数（含序章块、相邻重复标题行去重口径与快速解析一致），区间组章模式按 `[min, max]` 中值折算；`llmCalls` 与 `tokenEstimate` 按模式 1 跳过 `cutter`（每章约 1 次清洗主调用）与模式 2（每章约 2 次调用）分别估算。
- **无名字章 AI 拟名**：原书有章题且带名字部分时原样保留该名字部分（不改写）；纯序号或无名字章（如「第三十二章」「12」）或区间切分无名段必须由 AI 依据本章正文拟出贴内容的 4–12 字名字——两种模式统一由 `cleaner` 清洗产出附带名字建议（提示词要求无名章必给 `chapter_name`，有名章可给原名），执行器从草稿标题块事实判定原书是否已有名字并决定取原名或 AI 名字，为空、纯序号或「未命名」占位时拒绝落章且不推进游标。
- **统一数字章编号（`第NNN章 名字`）**：AI 拆章落章章题统一由系统编排为三位补零阿拉伯数字序号（`第001章`…超过 999 自然 `第1000章`），连续不重号不跳号。全书开头首个序章类标题块（共享标题识别器的 `prologue` 类：序章/序言/楔子/前言/引言/序）固定落为 **`第000章 序`**（占 `000` 号）；正文从 **`第001章`** 起连续递增；原文无序章类标题块时不生成 `第000章`、正文直接从 `第001章` 起；尾声/后记/番外等非序章特殊标题按普通名字并入连续数字章序（不再原样不占序号、不再因同名回溯改写上一章加 `（1）（2）`）。序号与格式由执行器确定性计算，模型只提供名字文本。
- **默认卷硬兜底（不空卷）**：AI 拆章落章时原书有卷题仍按卷题懒建/复用卷归属；无卷题或处于首卷题之前的章统一归属默认卷 **`第一卷`**（不存在则在落章同一事务内创建），保证所有新落库 AI 章节 `volume_id` 非空、卷名非空，废除旧「卷前章 `volume_id` 为 null」规则。
- **导入向导交互**：AI 拆章模式下显示「强制按字数范围拆章」复选框与「每章字数」min/max 输入（未勾选复选框时禁用输入）；勾选状态或范围变化后自动重新分析刷新预览与预估，`canConfirm` 在分析进行中继续禁用。

### 非目标（Non-goals）

- 不改动快速拆章（`splitMode="fast"`）的章题解析、兜底分章、事务化建书卷章写入与「AI 整理」人工审阅流。
- 不改变 AI 拆章「清洗结果直写正文、设定与技法自动入库、不经人工审阅闸门」的既有产品语义，也不新增「仅清洗不入设定」的第三种模式开关。
- 不改写已落库存量章节的标题、章序或卷归属，不做后台自动重拆存量书；不修改原文存档只读真源与游标/草稿幂等事务机制。
- 不让模型临场决定走「按原书章」还是「按字数」路线——分流路线与全部数值事实由系统确定性计算与持久化持有。

## Capabilities

### New Capabilities

（无新增能力路径，复用并修订既有能力。）

### Modified Capabilities

- `narrative-split`: MODIFIED 修订 `组章执行器硬校验`（按两分支模式施加字数硬门）与 `全书开头元信息并入第一章`（序章口径对齐）；将旧 `章题统一编排` 与 `分卷归属` 经 REMOVED（注明 Reason/Migration，存量章节不回写）替换为 ADDED 新 Requirement「AI 拆章章题与序号统一编排」「AI 拆章分卷归属与默认卷兜底」；另 ADDED 系统决定分流路线、原书真实章跳过组章器、区间组章硬范围与正文去标题、无名字 AI 拟名需求。
- `novel-book-import`: 修订导入预览与确认（AI 拆章预览与确认增加 `forceSplitRange` 与范围输入约束、`previewToken` 绑定该参数）、导入拆章方式选择（AI 拆章按原书章题优先与强制字数覆盖的分派说明、预估章数口径更新），同步更新 AI 拆章预估与交互场景。

## Impact

- **受影响包与代码**：
  - `packages/schema`：`src/novel.ts` 的 `NovelImportAnalyzeInput`/`NovelImportApplyInput` 增加 `forceSplitRange: optional(Schema.Boolean)` 并更新注释/预估口径说明；`test/novel-import.test.ts` 补契约用例。
  - `packages/novel-store`：`src/index.ts` 的 `NovelArchiveTable` 与 `CREATE_TABLES_SQL` 增加 `force_split_range`（`integer NOT NULL DEFAULT 0`）、`split_min_words`（`integer NOT NULL DEFAULT 2000`）、`split_max_words`（`integer NOT NULL DEFAULT 3000`）；`src/migrate.ts` 增加幂等 `PRAGMA table_info` + `ADD COLUMN` 迁移函数并在 `runMigrations` 第 100 行 `migrateArchiveTextHash(exec, query)` 旁注册（驱动 `createDb` 先执行 `CREATE_TABLES_SQL` 后执行 `runMigrations`，新库 DDL 带列幂等跳过、旧库补列）；补迁移测试与 `bun typecheck`。该包 `package.json` `exports` 直接指向 `./src/*.ts` 源码，消费方测试无需先 `tsc` 构建。
  - `packages/server`：v2 导入编排在 `src/handlers/novel-import/orchestrate.ts`（入口 handler 在 `src/handlers/novel.ts` 的 `novel.import.analyze`/`apply`），在 `ImportSource`/`PreviewTokenPayload`/`prepareSource`/`buildPreviewToken`/`parsePreviewToken`/`validateToken` 绑定 `forceSplitRange`（仅 `splitMode=ai` 生效），在 `source.text`（与存档文本一致）上用共享 `parseStructure` 检测原书章题计算 `aiEstimate`；测试位于 `packages/server/test/novel-import-apply.test.ts` 等（不在 `opennovel` 包内），在 `packages/server` 运行聚焦测试与 `bun typecheck`；并按仓库约定重新生成 `packages/client` 类型、OpenAPI 与 legacy SDK 类型（`packages/sdk/openapi.json`、`packages/sdk/js/src/v2/gen/types.gen.ts`）。`packages/opennovel` 本身无导入 handler，仅负责全量非流式 wire 守卫（`test/server/httpapi-optional-wire.test.ts`）与相关服务端集成回归。
  - `packages/plugin`：`src/novel-writer/tools/import-split.ts`（范围构建支持原书章末扩展、`resolveChapterBoundary` 按存档行持久化的模式参数分流、跳过 `cutter` 的窗口与 extract 分支、强制范围与兜底区间的字数闸门、去掉强制范围合并正文中的标题行、统一 `第NNN章` 合成与 `第000章 序`、默认「第一卷」同事务兜底建卷）；`src/novel-writer/agents/director.ts` 与 `cleaner.ts` 提示词（章题优先模式跳过 `cutter`、无名章由 `cleaner` 产出 `chapter_name` 名字字段并传给 `import_split_commit`、建队单元数取预估章数且保持游标耗尽吸收机制）；更新 `test/novel-writer/import-split-tools.test.ts`、`ai-split-directive.test.ts`、`ai-split-draft-e2e.test.ts` 等。
  - `packages/app`：`src/context/novel-queries.ts`（将 `useAnalyzeImport`/`useApplyImport` 的 `mutationFn` 手写窄内联入参类型——现状漏列已有 `splitMode`/`splitRange`——替换为 `@opennovel-ai/schema/novel` 共享 `NovelImportAnalyzeInput`/`NovelImportApplyInput` 类型，顺带移除不再使用的 `NovelImportEncoding` import）、`src/pages/novel/book-import.tsx`（AI 模式复选框与 min/max 输入、变更重分析）、`src/pages/novel/book-import-input.ts` 与 `book-import-utils.ts`（`importSourceInput` 仅在 AI 分支传 `forceSplitRange`、`buildAiSplitPrompt` 传预估章数与分流说明）及对应单测与 `e2e/smoke/book-import-ai-split.spec.ts`；i18n 文案处理见下。
- **生成物与依赖方向**：不新增第三方依赖；`novel-store` ← `plugin`/`opennovel` 依赖方向不变，`schema` 不依赖业务包。Protocol 请求输入 schema 变更后需运行 `packages/client` 的 `bun run generate` 与根 `bun ./script/generate.ts` 再生成并核对 diff。
- **i18n 约定冲突说明**：根 `AGENTS.md` 写有「Leave `packages/app/src/i18n/*.ts` untouched」，而 `openspec/config.yaml` 产品文案铁律与本仓库近期提交惯例（`zh.ts`/`en.ts`/`zht.ts` 多次追加 `novel.*` 键）要求界面新文案必须进既有 locale 体系、禁止硬编码。本变更采用最小兼容做法：**优先复用现有键**（`novel.import.splitRangeLabel` 等），仅为确无对应语义的复选框与模式提示**在 `zh.ts`/`en.ts`/`zht.ts` 同步追加新 `novel.import.*` 键**（不修改、不删除任何既有键值）。
- **本地数据兼容性**：`novel_archives` 只新增 3 个带非空默认值（`0`/`2000`/`3000`）的整数列，经幂等 `PRAGMA table_info` 检查后 `ADD COLUMN` 落库，无表重建、无删改列、不触碰章节正文/标题/版本或原文存档文件；新导入 AI 书在建书事务内直接写入这 3 个参数。存量 AI 书迁移后 `force_split_range = 0`，已落库章节保持原标题、旧卷归属与旧格式不动；续拆新落库的章节使用新标题格式时，正文序号在已有最大数字章序基础上续接（不因旧格式重号或回退，已含 `第000章` 或非补零旧号的书按最大数字值 +1 续排），未拆的存量书从当前游标按新分流规则继续。
