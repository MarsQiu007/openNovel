# Design

## Context

现有 AI 拆章链路由三块组成：

1. **导入编排与参数**（`packages/server/src/handlers/novel-import/orchestrate.ts`）：`prepareSource` 把输入规整为 `ImportSource`（`splitRange` 缺省取 `DEFAULT_SPLIT_RANGE` 2000–3000，`min < max` 已校验，schema `NovelImportSplitRange` 限定整数 500–20000）；`previewToken` 由 `buildPreviewToken` 编码参数并由 `validateToken` 逐项比对。`analyzeImport` 在 `splitMode="ai"` 时调 `aiEstimate(cleaned.text)` 按 `cleaned.text`（清洗后文本）除以 2500 中值估算章数；`applyImport` 建 AI 书时实际写入存档的是 **`source.text`（解码后未清洗文本）**（`writeFileSync(archivePath, source.text, "utf8")`，`archive_text_hash` 亦按 `source.text` 计算），建书不建卷章。
2. **AI 拆章执行器工具**（`packages/plugin/src/novel-writer/tools/import-split.ts`）：
   - `buildSentenceUnits` 以 `@opennovel-ai/novel-store/heading` 的 `makeHeadingLineMatcher`（序列感知、相邻同文重复标题行合并）构建 `SplitUnit[]`，`unit.heading` 含卷题与章题，`volumeHeading` 区分卷题。
   - `locateWindow(prefix, units, startIdx)` 按固定 `WINDOW_WORD_CAP = 4500` 截窗口；`window_id = sha256(novelId, archiveTextHash, cursor, startOffset, endOffset)`，在 `import_split_window`（650 行附近）与 `import_split_extract`（747 行附近）各算一次并要求相等。
   - `resolveChapterBoundary`（376–467 行）决定 `forced`/`selectable`：仅当章首起点且下一章题在窗口内且距起点 ≤3500（`HARD_MAX_WORDS`）时才 `forced`，否则让位为 `selectable`；`extract`（758–833 行）按 `HARD_MAX_WORDS`/`HARD_MIN_WORDS`（1500/3500）硬校验字数，写入 `NovelSplitDraftTable`（含 `raw_word_count`、`end_offset`、`title_block_json`）。
   - `import_split_commit`（895–1120 行）重算 `titleBlock` 与 `sourceParagraphs`（用 `buildParagraphs` 排除标题块），做字数偏差回退与 `commit_request_hash` 精确重试；合成标题走 `composeFromArchiveHeading`/`composeImportTitle`（格式 `第N章` 不补零、特殊章原样免序号、同名回溯改上一章加 `（1）（2）`）；`volumeId` 在 `governingVolumeTitle === null` 时显式写 `null`（1044–1051 行）。
   - 运行时没有代码调用 `parseCleanerOutput`（`cleaner-contract.ts` 的解析函数只在测试中使用）：线上由 `director`（LLM）读取 `cleaner` 子代理 JSON 文本后把 `fixed_text` 等字段传给各工具。因此「章名必须有效」的硬保证**必须落在执行器工具侧**（`extract`/`commit`），不能只靠解析器或提示词。
3. **共享标题识别**：`packages/novel-store/src/heading.ts` 已导出 `matchHeadingLine`、`makeHeadingLineMatcher`、`parseChapterNumber`、`BARE_NUMBER_HEADING`；`HeadingMatch.special` 取值：`"prologue"`（`序章|序言|楔子|前言|引言|序`）、`"epilogue"`（`尾声|后记|完结篇`）、`"extra"`（`番外...`）、`null`。server `structure.ts` 的 `parseStructure` 与 plugin `import-split.ts` 已共用同一识别器（`parseStructure` 返回的 `chapterHeadingCount` 为非卷章题行数、相邻同文去重后计数，含 `prologue`/`epilogue`/`extra` 块）。`import-split-title.ts` 的 `parseChapterName` 可剥离 `第N章/回/节` 序号前缀与尾部 `（k）` 编号，对裸数字行返回 `""`。

## Goals / Non-Goals

**Goals:**

- 用「建书时持久化到存档行的参数 + 存档文本标题事实」驱动执行器两模式分流，模型只负责选切点（区间组章模式）与拟名（无原名时），不持有路线决定权与任何序号/偏移数值。
- 原书真实章模式对任意长度章节（含 >4500 窗口上限、>3500 硬上限）都确定性切在下一标题行前，不调用 `cutter`，窗口句柄与 `extract` 校验、`commit` 回退基准三者字节级一致。
- 把第 2、3、4 条用户硬规则（无名 AI 拟名、`第NNN章` 补零与 `000` 序章、默认「第一卷」非空）收进 `commit` 执行器代码，即使模型乱传参也被确定性拒绝或纠正。
- 预览 `analyze` 与实际存档拆分的标题检测输入一致（同用 `source.text`），参数进 `previewToken` 防漂移。

**Non-Goals:**

- 不修改快速拆章 `fast` 的解析/建卷章/预览卷 `title: null` 展示语义与「AI 整理」审阅流。
- 不为 AI 拆章新建通用工作流引擎，不把 `cutter`/`cleaner` 改为服务端自动循环。
- 不改写存量已落库章节标题或卷归属，不新增 DB 外键破坏约束（`chapters.volume_id` 列保持可空结构，由 AI 拆章写入路径保证非空）。

## Decisions

### D1：执行器只分两种模式，参数持久化在 `novel_archives` 三列

- 在 `packages/novel-store/src/index.ts` `NovelArchiveTable` 与 `CREATE_TABLES_SQL`（`novel_archives` DDL，1140 行附近）新增三列：
  - `force_split_range`：`integer().notNull().default(0)`（SQLite 0/1 布尔整数）；
  - `split_min_words`：`integer().notNull().default(2000)`；
  - `split_max_words`：`integer().notNull().default(3000)`。
- 在 `packages/novel-store/src/migrate.ts` 仿照 `migrateArchiveTextHash`（898–913 行）新增幂等迁移函数（`PRAGMA table_info(novel_archives)` 检查列是否存在再 `ALTER TABLE ... ADD COLUMN ... DEFAULT ... NOT NULL`），并接入 `migrate.ts` 既有迁移函数的统一调用点（实现时先 grep `migrateArchiveTextHash(` 找到注册位置一并登记，保证既有库升级与新建库都执行）。
- `applyImport` AI 分支在建书事务内 `tx.insert(NovelArchiveTable).values({...})` 写入 `force_split_range: source.forceSplitRange ? 1 : 0`、`split_min_words: source.splitRange.min`、`split_max_words: source.splitRange.max`（无论 `forceSplitRange` 真假都原样存 `splitRange`，未勾选时 UI 输入框禁用且后端执行器在模式 1 不读取区间值）。
- 为什么放存档表而不放工具入参：工具入参由模型填写，模型可抄错或被对话覆盖；放 `novel_archives` 后 `loadSplitContext` 读取存档行时一并读出 `forceSplitRange: archive.force_split_range === 1`、`minWords: archive.split_min_words`、`maxWords: archive.split_max_words` 放进 `SplitContext`，`import_split_window` 与 `import_split_extract` 自动使用同一持久化事实。
- 备选方案（工具加 `force_split_range` 参数由模型传）被否决：违背「数值与模式事实系统持有」原则，也破坏现有精确重试哈希基准的可验证性。

### D2：导入 `source`/`previewToken` 与 `aiEstimate` 口径（`source.text` 与存档同源）

- `packages/schema/src/novel.ts`：`NovelImportAnalyzeInput` 与 `NovelImportApplyInput` 增加 `forceSplitRange: optional(Schema.Boolean)`（紧邻 `splitMode`，复用文件已导入的仓库 `optional`），同步更新 `aiEstimate` 注释说明两模式口径。`NovelImportPreview` 结构不新增字段（复用 `aiEstimate` 三个字段，避免多余 OpenAPI 组件漂移）。
- `orchestrate.ts`：
  - `ImportSource` 增加 `forceSplitRange: boolean`；`prepareSource` 增加可选入参 `forceSplitRange` 并写入 `forceSplitRange: input.forceSplitRange ?? false`（`min < max` 原有校验保留）。
  - `PreviewTokenPayload` 增加 `force: boolean`；`buildPreviewToken` 写 `force: source.forceSplitRange`；`parsePreviewToken` 要求 `typeof candidate.force === "boolean"`（旧 token 缺该字段判失效需重新分析，符合预期且向后安全）；`validateToken` 增加 `token.force !== source.forceSplitRange` 比较。`PARSER_VERSION` 升级为 `"book-import-v4"` 一并隔离旧缓存 token。
  - 重写 `aiEstimate(source: ImportSource)`（参数改为 `source` 或 `source.text` + `source` 参数，保持小范围内聚）：
    - 章题检测统一在 **`source.text`**（与 `apply` 落盘存档字节一致的文本）上执行 `parseStructure(source.text)`（从 `./structure` 已导入 `parseStructure`，直接读 `chapterHeadingCount`）。
    - `useOriginalChapters = !source.forceSplitRange && chapterCount > 0`：
      - 原书真实章模式：`estimatedChapters = Math.max(1, chapterCount)`（`chapterCount === 0` 不可能进入此分支，`Math.max` 仅防御）；每章 1 次清洗主调用、收尾按 2 次量级估：`llmCalls = estimatedChapters + 2`，`tokenEstimate = estimatedChapters * 6000 + 8000`（清洗读改约 5–6k + 收尾量级，注释写明为量级估算）。
      - 区间组章模式（强制或无原书章题）：中值 `mid = (source.splitRange.min + source.splitRange.max) / 2`，`estimatedChapters = Math.max(1, Math.round(countWords(source.text) / mid))`，`llmCalls = estimatedChapters * 2 + 2`，`tokenEstimate = estimatedChapters * 9500 + 8000`（沿用原 9500 每章量级与收尾上调常量，注释说明）。
    - `analyzeImport` 的 `ai` 分支把 `aiEstimate(cleaned.text)` 改为 `aiEstimate(source)`（或 `aiEstimate(source.text, source.forceSplitRange, source.splitRange)` 小参数列表，避免未使用整对象——按仓库风格减少多余包装，直接用 `aiEstimate(source)` 内部读 `source.text` 等字段即可）。

### D3：共享 `locateSplitRange` 与 `resolveBoundary`，窗口句柄两侧完全一致

在 `import-split.ts` 内收敛（只被 `window`、`extract` 两处调用的纯函数保留模块内不导出，测试通过工具行为验证）：

- `detectBookHasChapters(context: SplitContext): boolean`（单次概念，内联或极小函数）：`context.units.some((u) => u.heading && !u.volumeHeading)`——与 `buildSentenceUnits` 的 `makeHeadingLineMatcher` 同一标题判定与相邻同文去重结果。为保证与 `parseStructure(source.text).chapterHeadingCount` 完全一致，`buildSentenceUnits` 用的正是同一个 `makeHeadingLineMatcher`，对同一 `source.text` 结果相同（注意：`makeHeadingLineMatcher` 无参闭包每次新建，状态独立，无交叉污染）。
- `resolveSplitPlan(context: SplitContext): { useOriginalChapters: boolean; minWords: number; maxWords: number }`：
  - `useOriginalChapters = !context.forceSplitRange && context.units.some((u) => u.heading && !u.volumeHeading)`。
  - `minWords = context.minWords`、`maxWords = context.maxWords`（来自存档行 `split_min_words`/`split_max_words`）。
- `locateWindowForPlan(context: SplitContext, startIdx: number): WindowRange`（替代两处 `locateWindow` 调用）：
  - 计算 `plan = resolveSplitPlan(context)`。
  - **原书真实章模式**：
    - `scanStart` 计算与现有 `chapterTitleBlock`/`bookStartTitleBlock` 对齐（跳过 `startIdx` 起连续标题单元；若 `bookStartTitleBlock` 非空用其 `scanStart`）。
    - `nextHeadingIdx = context.units.findIndex((u, i) => i >= scanStart && u.heading)`（搜索**全书单元数组**，不限于窗口 `endIdx`，`u.heading` 包含卷题与章题——卷题行本身也是下一章起点，不能切在卷题之后）。
    - `endIdx = nextHeadingIdx !== -1 ? nextHeadingIdx - 1 : context.units.length - 1`；确保 `endIdx >= startIdx`（若极端情况下 `nextHeadingIdx === startIdx` 因重复标题块被跳过逻辑已合并不会相邻即切，防御 `Math.max(startIdx, ...)`）。
    - `bufferEndIdx` 沿用原后文缓冲算法但下限不低于 `endIdx`（从 `Math.max(endIdx, ...)` 或先算 `bufferEndIdx` 再 `Math.max(endIdx, bufferEndIdx)`——直接用原 `locateWindow` 缓冲循环逻辑从 `endIdx` 起累加 `BUFFER_WORD_CAP`，天然 `>= endIdx`）。
  - **区间组章模式**：
    - `cap = Math.max(WINDOW_WORD_CAP, plan.maxWords)`；沿用 `locateWindow` 累计循环（`while (endIdx + 1 < units.length && prefix[units[endIdx + 1].end] - prefix[units[startIdx].start] <= cap) endIdx++`），`bufferEndIdx` 照旧。
- `resolveChapterBoundary(context: SplitContext, range: WindowRange)` 返回扩展 `BoundaryDecision`：在原字段基础上增加 `skipCutter: boolean`、`minWords: number`、`maxWords: number`、`chapterNameHint: string | null`、`requireAiTitle: boolean`（保留 `mode: "forced" | "selectable"` 字符串字段以兼容既有工具 `boundary_mode` 读取）：
  - **原书真实章模式**（`plan.useOriginalChapters`）：
    - `mode: "forced"`、`skipCutter: true`、`forcedEndIdx: range.endIdx`（即下一标题前一句单元或全书末单元）、`forcedEndSentence: range.endIdx - range.startIdx + 1`。
    - `chapterNameHint`：本章标题块 `titleBlock.chapterHeadingUnit` 存在且非序章类时取 `parseChapterName(headingTitle)`（若非空则返回，否则 `null`）；序章类返回 `"序"`（或 `null` 由 `requireAiTitle` 判断——序章固定标题不需要拟名，`requireAiTitle = false`）。
    - `requireAiTitle = false` 的条件：序章类首章块（不需要名字），或 `chapterNameHint !== null`；其余（纯序号章题、无起始章题的区间段）为 `true`。
    - `hints` 文本明确写「原书真实章模式：章末已由系统锁定为下一标题行前一句/全书末尾，跳过 cutter 组章器」。
  - **区间组章模式**（`!plan.useOriginalChapters`）：
    - 所有模式统一为 `selectable`（由 `cutter` 在 `[minWords, maxWords]` 内选切点——不再用 `forced` 把切点锁在章题前，因为强制开启时允许跨/切原书章，未强制但无原书章时也没有原书章可锁；保留原「区间模式长章分段不抢后续章题」：当起点非标题块时 `chapterHeadingUnit` 已由 `titleBlock` 判定为 undefined/`titleHint` 为 null）。**注意**：为了既不破坏 spec「区间组章模式仍走组章器选切点」又减少分支，`skipCutter: false`、`mode: "selectable"` 恒定。
    - `minWords = plan.minWords`、`maxWords = plan.maxWords`；`chapterNameHint` 取起点 `titleBlock.chapterHeadingUnit` 的名字部分（非空且非特殊无名字时）或 `null`（对 `prologue` 若本章从序章块起始，命名由 `commit` 序章规则统一决定）；`requireAiTitle`：当起点无可用原名且非序章首章块时为 `true`（区间段拟名由 `cutter` 与 `cleaner` 双通道给 `title`，执行器在 `commit` 最终校验）。
    - `hints` 文本明确写「区间组章模式：硬字数区间 [minWords, maxWords]，仅切至全书末尾的末章允许低于 minWords，所有章不得超 maxWords；切点不得为标题行」。

### D4：窗口输出按模式分流，`extract` 与 `commit` 共用正文剔除范围

- `import_split_window`：
  - 用 `locateWindowForPlan` + `resolveChapterBoundary`（替换原 `locateWindow`/`resolveChapterBoundary` 调用），`windowId` 用 `range.startIdx`/`range.endIdx` 偏移计算（与原公式相同，`extract` 重算同一 `range` 即相等）。
  - `metadata` 增加 `split_mode_kind: decision.skipCutter ? "original_chapter" : "range"`、`skip_cutter: decision.skipCutter`、`require_ai_title: decision.requireAiTitle`、`chapter_name_hint: decision.chapterNameHint`（`null` 或字符串）；保留既有 `boundary_mode`（模式 1 为 `"forced"`、模式 2 为 `"selectable"`）、`window_id` 等字段兼容。
  - `output` 文本：`skipCutter === true` 时输出**精简块**（`boundary_mode: forced (original_chapter)`、`window_id`、本章标题提示或 `chapter_name_hint`、本章字数 `windowWordCount`、`archive_word_count`、`remaining_word_count`、`exhausted: false`、存档引号警示（保留 `diagnoseQuotes` 与超长警示中适用的行），**不展开打印整章编号句流列表**——因为不调 `cutter`，避免把 5000+ 字原文无谓塞进 `director` 上下文；`【前文衔接】`也省略或保留 1–2 行，无 `cutter` 无需衔接上下文）；`skipCutter === false` 时沿用现有完整窗口输出格式（只把 `decision.hints` 与文案中的 2000–3000/1500–3500 提示改为读取 `decision.minWords`/`maxWords` 动态拼接）。
- `import_split_extract`：
  - 重算同一 `range`/`decision`，校验 `window_id`（与 `window` 一致）。当 `decision.skipCutter` 时：**忽略 `args.end_sentence`**（即使模型误传也忽略，不报错）且不要求 `end_sentence`；`endSentence = decision.forcedEndSentence`；`segments` 用 `args.segments ?? []`（不强制要求 `cutter` 分段点）。
  - 当 `!decision.skipCutter`（区间组章模式）：`end_sentence` 必填且范围 `1..windowLen`；`segments` 校验升序非 1 照旧。
  - **统一正文标题排除范围 helper `bodyExcludedRanges(context, rangeStartIdx, endUnitIdx, decision)`**（被 `extract` 与 `commit` 各调用一次，纯计算）：
    - 先取本章起始 `titleBlock = chapterTitleBlock(context, context.units[rangeStartIdx].start, rangeStartIdx)`（`commit` 用 `draft.window_cursor` 算 `startIdx` 后同样调用）。
    - 模式 1（`decision.skipCutter`）：排除范围 = `titleBlock.headingUnits`。
    - 模式 2（区间组章模式）：排除范围 = 区间内**所有** `context.units[index]`（`index` 从 `rangeStartIdx` 到 `endUnitIdx`）中 `unit.heading === true` 的单元（去重合并与起始 `titleBlock.headingUnits`——起始 `titleBlock.headingUnits` 本来也是区间内 `unit.heading`，所以直接取区间全部 `unit.heading` 即为超集，一行 `.slice(rangeStartIdx, endUnitIdx + 1).filter(u => u.heading)` 即可！）。
    - `extract` 与 `commit` 均把返回单元的 `{start: unit.start - chapterStart, end: unit.end - chapterStart}` 传给 `buildParagraphs` 作为 `excludedRanges`：`rawSlice`（`commit` 里 `slice = text.slice(draft.window_cursor, draft.end_offset)`）与 `endUnit`/`draft.end_offset` 完全对齐（`endUnit.end === draft.end_offset`，因为模式 1 `forcedEndSentence` 对应 `range.endIdx` 单元末尾，模式 2 `chapterEnd = context.units[range.startIdx + endSentence - 1].end` 写进 `draft.end_offset`——两侧切片起止字节相同，排除偏移一致，`rawWordCount` 与 `sourceParagraphs` 严格相等！）。
  - 字数硬门在 `extract`：
    - `rawWordCount === 0` 照旧拒绝。
    - 模式 1（`decision.skipCutter`）：**跳过 `rawWordCount > 3500` 与 `< 1500` 检查**（无任何字数硬门）。
    - 模式 2（区间组章模式）：用 `decision.maxWords` 替代 `HARD_MAX_WORDS`（`rawWordCount > decision.maxWords` 拒绝），下限条件改为 `rawWordCount < decision.minWords && afterChapter > 0`（`afterChapter = context.prefix[context.text.length] - context.prefix[chapterEnd]`，`afterChapter === 0` 即切至全书末尾允许小尾；去掉旧 `decision.mode !== "forced"` 条件——模式 2 恒为区间模式）。错误消息动态带 `[minWords, maxWords]` 区间与实际字数。
  - `draft.title_block_json` 继续写 `{ heading_ranges, chapter_heading: titleHint, volume_title: governingVolumeTitle }`（`commit` 已重算 `titleBlock`，不依赖 JSON 解析额外字段，保持 schema 不变）。
  - `extract` 返回 `metadata` 同步增加 `skip_cutter`、`require_ai_title`、`chapter_name_hint`（给 `director` 在清洗步骤直接判断是否提示 `cleaner` 产名，不用重解析 draft）。

### D5：`commit` 确定性命名（`第NNN章` + `第000章 序`）与默认「第一卷」非空兜底

- 清理 `import-split.ts` 标题合成死代码（同文件内部函数，直接重构干净不留双轨）：
  - 删除 `composeNumberedTitle` 的同名 `（1）（2）` 拼接与 `previousTitle` 回溯分支，删除 `composeImportTitle`/`composeFromArchiveHeading` 旧双函数，收敛为一个模块内纯函数：
    `composeChapterTitle(archivedHeadingLine: string | undefined, aiTitle: string, nextNumber: number, isFirstChapter: boolean): string`
    规则顺序：
    1. **序章固定标题**：`isFirstChapter && archivedHeadingLine !== undefined` 且 `matchHeadingLine(archivedHeadingLine)` 命中 `kind === "chapter" && special === "prologue"` → 直接返回 **`"第000章 序"`**（不调用 `requireChapterName`）。
    2. 名字选取：`archivedName = archivedHeadingLine !== undefined ? parseChapterName(archivedHeadingLine) : ""`：
       - `archivedName.length > 0` 且 `archivedName` 不属于纯序号残留 → 取 `archivedName`（如「雨夜来客」「番外 南方来信」「尾声」）——注意 `parseChapterName` 对 `TITLE_SELF_NUMBER` 的剥离对原名本身带括号数字的书名可能误剥尾部 `（1）`？`TITLE_SELF_NUMBER` 匹配尾部 `（数字）` 是既有 `parseChapterName` 行为（同名编号剥离），原书章名带括号副标题如「破庙（上）」中文非数字不剥，保持既有函数不改以免扩散影响面。
       - `archivedName.length === 0`（纯序号「第三十二章」、裸数字「12」、章中无标题段）→ 调 `requireChapterName(aiTitle)` 取 AI 名字，并在 `requireChapterName` 里增加占位词拒绝：`name === "未命名"` 或 `name === "无名"`（`trim` 后精确匹配，避免误伤「未命名的信」这类正常书名——只对整词占位拒绝）且长度 ≤30 校验保留（提示文案更新为「本章无原书名字，请由清洗/组章方给出 4–12 字贴内容名字」）。
    3. 序号：`const padded = String(nextNumber).padStart(3, "0")`，返回 `` `第${padded}章 ${name}` ``。
  - `nextNumber` 计算保持从 `existing` 推导（`commit` line 1039 `Math.max(..., chapterTitleNumber(row.title) ?? 0) + 1`）：`chapterTitleNumber("第001章 ...")` 正则匹配 `"001"` → `parseChapterNumber("001") = 1`，`chapterTitleNumber("第000章 序")` = `0`，`max + 1` 对首章序章后的下一章正好得 `1`，对无序章首章（`existing` 空 → `0 + 1 = 1`）正好得 `1`，对存量旧格式书续拆取已有最大数字值 +1 也安全；补零只影响显示字符串。`isFirstChapter = existing.length === 0`（全书没有任何已落库章时才可能落 `第000章 序`，杜绝中途冒出第二个 `000`）。
  - 删除 `commit` 中 `composed.previousTitle` 回写 `ChapterTable` 的代码块（1052–1056 行）与不再被引用的 `TITLE_SELF_NUMBER` import（`import-split-title.ts` 里的 `TITLE_SELF_NUMBER` 仍被该文件内 `parseChapterName` 使用，保留导出；只清理 `import-split.ts` 未使用的 import 或函数）。`composed` 返回值改为纯字符串 `title`（少一层包装对象）。文件顶部注释第 8 行 `createChapterTx（volume_id null...` 更新为「`volume_id` 非空默认第一卷兜底」。
- `volumeId` 兜底（`commit` 事务内 1044–1051 行）：
  - 计算有效卷名 `const effectiveVolumeTitle = governingVolumeTitle ?? "第一卷"`（`governingVolumeTitle` 为字符串时沿用原值——若出现空白字符串防御 `governingVolumeTitle?.trim() ? governingVolumeTitle : "第一卷"`）。
  - 查询 `(novel_id, title = effectiveVolumeTitle)` 已有卷 id 或 `createVolumeTx(tx, context.novelId, effectiveVolumeTitle)` 创建，返回的 `volumeId` 恒为字符串非空；传给 `createChapterTx`。`title_block_json` 里 `volume_title` 字段或窗口输出提示同步可写 `effectiveVolumeTitle`（保持窗口/落章口径一致）。
  - `VolumeTable` 的卷序 `order` 字段由既有 `createVolumeTx` 处理（沿用现状不重复实现）。核查 `createVolumeTx` 是否给新卷分配递增 `order`——实现前读一眼 `novel-store` `createVolumeTx` 签名确认参数顺序（现有调用 `createVolumeTx(tx, context.novelId, governingVolumeTitle)` 已按签名传参，照旧复用即可）。

### D6：`cleaner` 提示词/契约与 `director` 编排提示词同步（LLM 路线指令由工具元数据驱动）

- `packages/plugin/src/novel-writer/agents/cleaner.ts`：
  - 输入契约段增加可选段落说明：编排方可能在 prompt 中给出「本章需拟名：请阅读正文给出 4–12 字贴内容名字填入 `chapter_name`，不带序号」或「本章沿用原书名字」（未给时默认也输出一个名字建议 `chapter_name`，使 `chapter_name` 成为所有章输出的**必产字段**最简契约——统一必产比条件产更不容易让模型漏字段）。
  - 输出 JSON 契约增加必填 `"chapter_name"`（4–12 字贴内容名字，不带「第N章」或数字序号；原书 prompt 给出参考原名时可沿用原名）：修改输出 JSON 示例加 `"chapter_name": "雨夜初醒"`，并在硬性约束加「`chapter_name` 必填且不含序号前缀」。
- `packages/plugin/src/novel-writer/cleaner-contract.ts`：
  - `CleanerOutput` 增加 `readonly chapterName: string | null`；`CleanerParseInput` 增加可选 `readonly requireTitle?: boolean`。
  - `parseCleanerOutput`：解析 `parsed.chapter_name`——缺省/非字符串时 `chapterName = null`（除非 `input.requireTitle === true` 则抛错「chapter_name 缺失或为空」）；是字符串时 `trim()`，若 `requireTitle` 则校验非空、不含纯序号（复用简单正则或长度 >0 非纯数字检查）且 ≤30 字。默认 `requireTitle` 未传时不抛错（保证现有 7 处测试文件里旧 `parseCleanerOutput(raw, input)` 调用不回归失败）。补 `chapter-name` 解析与 `requireTitle` 单测。
- `packages/plugin/src/novel-writer/agents/director.ts`「AI 拆章（工作队列）」段重写第 1、2、3、4 条中受影响的指令（保持其他章节/整理段不动）：
  - **第 1 条 建队列**：改为「以用户建队指令中给出的预估章数 N 为准（或调用一次 `import_split_window` 返回的预估参考；优先采用指令给定的 `estimatedChapters`），声明 N 个「AI 拆章」单元 + 1 个「收尾」单元。同会话已有 active 队列不重复 create」。`workrun` 队列原有的游标耗尽 skip 与预估不足收尾续拆机制（第 4 条）继续兜底任何预估与实际偏差，绝不错误提前 finish（`import_split_finalize` 仍校验游标到末尾）。删除原提示词里「预估章数 N = 存档总字数除以 2500 向上取整」硬编码句（改用指令给定预估数）。
  - **第 2 条 逐章推进**改为按 `import_split_window` 返回 `metadata` 驱动的两条明确路径（用 `skip_cutter` / `boundary_mode` 与 `require_ai_title` 字段名在提示词里点名，方便 LLM 准确读取）：
    - `skip_cutter=true`（原书真实章模式）：**MUST NOT dispatch `@cutter`** → 直接 `import_split_extract`（传 `window_id`；`segments` 可省略或传 `[]`，`end_sentence` 不传）→ dispatch `@cleaner`（附 `chapter_text`、`raw_word_count`、清洗模式 `full`、【本书已有角色名册】；若 `require_ai_title=true` 附「本章需拟名：请给出 4–12 字贴内容名字作为 `chapter_name`」提示）→ 设定入库/落章/技法步骤照旧，其中 `import_split_commit` 的 `title` 参数在无名章传 `cleaner` 的 `chapter_name`、有名章可传 `chapter_name_hint`（或直接传 `chapter_name`——执行器会自动优先采用原书名字，所以提示「`title` 传 cleaner 的 `chapter_name`（执行器对原书有名字章会自动采用原名）」，极大降低模型决策分支与出错面！）。
    - `skip_cutter=false`（区间组章模式）：照旧 `import_split_window` → dispatch `@cutter`（窗口文本，区间上下限以窗口提示 `[minWords, maxWords]` 为准）→ `import_split_extract`（传 `window_id` 与 `cutter` 的 `end_sentence`、`segments`）→ `cleaner`（同样要求输出 `chapter_name`）→ commit `title` 传 `chapter_name`（或 `cutter` title，执行器优先原书起点原名）。
    - 重试与错误语义（第 3 条）保留：单章失败最多重试 2 次带错误反馈重试；连续 5 章失败系统熔断 paused；**删除或保留**「MUST NOT 静默改用脚本拆分」？保留该约束——它禁止的是「静默退回脚本快速拆章」（破坏自动清洗管线），与本提案「用户显式勾选 `forceSplitRange` 由系统分流」不冲突（路线切换是用户在导入界面显式选择的，不是模型中途降级）。
  - **第 4 条 提前完成与吸收**保持以 `exhausted=true` 为唯一跳过依据（与主 spec `队列完成与游标一致` 一致）。
- `cutter.ts` 提示词微调：因区间组章模式统一 `selectable`，现有 `forced` 描述可保留兼容（若其他工具或测试引用 `forced` 不报错；本执行器区间模式恒传 `selectable` 窗口提示，`cutter` 原有 `selectable` 契约完全覆盖）——为减少无谓改动，`cutter.ts` 保持原样不动（`selectable` 提示已完整：选 `endSentence`、拟名、分段、硬区间），只把 `cutter` 的提示中固定「2000–3000 目标、1500/3500 硬拒绝」改为「按【边界模式提示】中给定的目标/硬字数区间 `[min, max]` 与末章豁免规则执行」（这一处必要更新：否则用户设 6000–8000 时 `cutter` 提示仍写 3500 硬拒绝，模型会被矛盾指令误导！）。具体改 `cutter.ts` 第 31–34 行 `selectable` 描述与第 39 行引用处（保留 `forced` 段落文案不动）。

### D7：前端导入向导与建队指令传参

- `packages/app/src/pages/novel/book-import-input.ts`：
  - `ImportParseOptions`（读取文件顶部类型定义后扩展）增加 `forceSplitRange: boolean`（或可选 `forceSplitRange?: boolean`——看现有 `ImportParseOptions` 定义保持必填/可选风格一致）。
  - `importSourceInput` 返回对象增加 `forceSplitRange: options.forceSplitRange`（或仅在 AI 模式传——统一传布尔让 `previewToken` 校验规则简单；`fast` 模式后端忽略该字段）。
  - `canConfirmImport` 无需改逻辑（AI 分支 `splitMode === "ai"` 仍允许无卷章树确认，靠 `analyzeImport.isPending` 与 `preview` 非空控制）。
- `packages/app/src/pages/novel/book-import.tsx`：
  - 增加 signal `const [forceSplitRange, setForceSplitRange] = createSignal(false)`。
  - `pickFile` 重置选项时 `setForceSplitRange(false)`（与 `setFallbackFixedLength(false)`、`setSplitRange(DEFAULT_SPLIT_RANGE)` 并列）；`parse()` 与 `confirm()` 的 `importSourceInput(current, {...})` 都传 `forceSplitRange: forceSplitRange()`。
  - Step 0 JSX 中在 `splitMode === "ai"` 的 `<Show>` 区块内（现有 AI 提示 `<p>` 处扩展）渲染：
    - 提示 `<p>` 文本改用新键 `novel.import.chapterFirstHint`（解释默认按原书章题、无名 AI 拟名、可勾选强制字数）。
    - 复选框使用包内现有 `Switch`（`@opennovel-ai/ui/v2/switch-v2`，与 `cleanEnabled` 开关同组件）：`<Switch checked={forceSplitRange()} onChange={(checked) => { setForceSplitRange(checked); if (preview() !== null || step() === 1) void parse() }}>{language.t("novel.import.forceSplitRange")}</Switch>`（复选框标签含精确文案「强制按字数范围拆章」）。注意 `onChange` 在 `setForceSplitRange` 后同步调用 `parse()` 时 Solid signal 已更新，`forceSplitRange()` 读到新值；为稳妥可把逻辑写成 `setForceSplitRange(checked)` 后 `if (preview() !== null) void parse()`（step 1 已有 preview 才需要立即重分析；step 0 只更新 signal，点「开始解析」时用最新值——更简单且避免 step 0 自动发分析请求打乱首次解析流程！**采用：`preview() !== null`（含 step 1）时自动重分析，step 0 只改 state 等用户点解析**，明确简单无竞态）。用户若从 step 1 切回 step 0 改了开关，点解析同样用最新值；若在 step 1 切换复选框立即重分析、分析期间 `canConfirm` 因 `analyzing: analyzeImport.isPending` 禁用（`canConfirmImport` 已检查 `input.analyzing`）。
    - min/max 输入控件：复用现有 `fallbackFixedLength` 区块里的两个 `TextInputV2` 样式（`type="number" numeric`、`class="w-24"`），标签用现有 `language.t("novel.import.splitRangeLabel")`（「每章字数」），`disabled={!forceSplitRange()}`（未勾选时禁用置灰），`onInput` 更新 `splitRange` min/max 本地值，`onBlur` 在 `forceSplitRange() && preview() !== null` 时 `void parse()` 重分析（同时复用 `isValidSplitRange` 校验：范围非法时给提示且不发起解析或解析失败回退——沿用现有 `parse()` 内 `if (fallbackFixedLength() && !isValidSplitRange(splitRange()))` 校验，扩展为 `if ((fallbackFixedLength() || (isAi() && forceSplitRange())) && !isValidSplitRange(splitRange()))` 弹 toast 拦截非法范围）。
- `packages/app/src/pages/novel/book-import-utils.ts` `buildAiSplitPrompt`：
  - 输入增加 `forceSplitRange?: boolean`、`splitRange?: { min: number; max: number }`（从 `book-import.tsx` `startAiSplit` 调用处把当前 `forceSplitRange()`/`splitRange()` 或建书时使用的值传入——注意报告页「启动 AI 拆章」手动重试 `startAiSplit` 也应传与建书一致的 `forceSplitRange`/`splitRange`：`applyImport.mutateAsync` 的输入变量可从 `preview()`/`sourceInput` 读取当前 signal，与建书时一致；更稳妥是在 `apply` 返回的 `report` 或 signal 里记住本次确认导入所用参数，避免用户在报告页又改了复选框但书已按旧参数建——后端按 `novel_archives` 持久化参数执行本来就不受 prompt 参数影响，prompt 里只写说明性文字与建队预估数参考）。设计采用：`buildAiSplitPrompt` 第 1 条改为明确告知「预估章数参考为 N（后端按书级持久化分流参数与游标实际推进为准，队列仅作工作跟踪）」，不再写死「按预估章数 X 声明并固定」，并说明系统已按建书参数分流（原书章优先或按字数范围），无需模型自行判断路线。`estimatedChapters` 仍用 `preview().aiEstimate?.estimatedChapters` 传入，供 director 建 WorkRun 时参考初始单元数（ director 提示词第 1 条已改为以指令预估数 N 建 N+1 单元并保留游标耗尽 skip / 预估不足续拆机制）。
- i18n 追加键（**仅追加，不改任何既有键值**）：
  - `zh.ts`：`"novel.import.forceSplitRange": "强制按字数范围拆章"`、`"novel.import.chapterFirstHint": "默认优先按原书章题分章（无章节名由 AI 拟定），勾选后可按字数范围强制切分。"`
  - `en.ts`：`"novel.import.forceSplitRange": "Force split by word count range"`、`"novel.import.chapterFirstHint": "By default splits by original chapter titles (AI names untitled chapters). Check above to force splitting by word count range."`
  - `zht.ts`：`"novel.import.forceSplitRange": "強制按字數範圍拆章"`、`"novel.import.chapterFirstHint": "預設優先按原書章題分章（無章節名由 AI 擬定），勾選後可按字數範圍強制切分。"`

### D8：SDK / OpenAPI 再生成与 wire 守卫兼容

- `NovelImportAnalyzeInput`/`ApplyInput` 为请求 payload schema（`protocol` `novel-import` 组 `payload` 引用 `@opennovel-ai/schema/novel`）：新增字段用仓库 `optional(Schema.Boolean)` 与相邻 `fallbackFixedLength`/`splitRange` 完全一致，不改变响应 `success`/`error` 可选字段编码契约，不触发 `httpapi-optional-wire.test.ts` 的非流式响应省略键守卫失败（该守卫只检非流式 `success`/`error`；若 legacy `PublicApi` 将输入复用到 error 不会，输入仅 payload）。
- 重新生成（全部在代码改完并聚焦测试通过后执行，绝不手改生成目录）：
  1. `cd packages/client && bun run generate`（更新 `src/generated/types.ts` 等，跑 `bun typecheck && bun test`；`src/generated` 改动精确 `git add` 后 `bun run check:generated` 验证 exit 0）。
  2. 仓库根 `bun ./script/generate.ts`（更新 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/v2/gen` 等），核对 `git diff` 仅含 `NovelImportAnalyzeInput`/`NovelImportApplyInput` 增加 `forceSplitRange`（非必填、无 `null` 分支）的预期变化，无其它组件漂移。
  3. 重跑 `cd packages/opennovel && bun test --timeout 90000 test/server/httpapi-optional-wire.test.ts` 确认守卫仍 65/65 全绿；`packages/opennovel/package.json` 与 `bun.lock` 保持零改动。

### D9：存量兼容与测试策略（A/B 不需要，直接聚焦 + 全量门禁）

- 旧 `novel_archives` 行通过 `migrate.ts` 补列得到 `force_split_range = 0`：未拆的存量 AI 书若原文有章题将按新模式 1（原书真实章）续拆——这是符合用户意图的默认改进；已在拆的书（`split_cursor > 0`）若游标在标题边界继续按原书章推进，标题序号从已有最大数字章序 +1 续接（如已有「第3章 …」则下一章为「第004章 …」，已落库旧章不回改）。`split_min_words`/`split_max_words` 存量行默认 2000/3000，区间组章行为与旧目标区间一致（仅下限硬门由 1500 变为区间 `min=2000` 与末章豁免——对存量未强制且无原书章题书的区间组章，1500 与 2000 的下限差异属于新统一区间规则的既定口径，在 `tasks.md` 备注说明）。
- 测试分层（全部从包目录运行，遵守 AGENTS 测试节奏：先聚焦后全量）：
  1. `novel-store`：迁移测试（旧表结构无三列 → 迁移后三列存在且存量行值为 0/2000/3000、重复执行幂等）+ `bun run build`（确保 plugin 解析到最新 `dist`）。
  2. `schema`：`novel-import.test.ts` 增加 `forceSplitRange` 解码/编码缺省与显式 true/false 往返测试。
  3. `opennovel`：`novel-import-apply.test.ts`（或聚焦 `novel-import` 测试文件）覆盖：`forceSplitRange` 写入 `previewToken`、参数漂移报 `preview-expired`、AI 有原书章题未强制时 `estimatedChapters` 等于原书章块数且基于 `source.text`、强制区间时预估按中值折算、存档行写入三个新列值正确；`httpapi-optional-wire.test.ts` 守卫复跑。
  4. `plugin`（核心覆盖，在 `import-split-tools.test.ts` 既有真实存档/工具基建上扩展 + 新增专门测试文件如 `import-split-title-first.test.ts` 保持单文件聚焦易读，文件内复用既有 fixture 模式，不新建 DB 基建）：
     - 模式 1：原书 5200 字长章不被 3500 切开（切在下一章题前）、`skip_cutter=true`、`window_id` 在 `window` 与 `extract` 一致、`extract` 无需 `end_sentence`/`segments` 生成草稿、末章到全书末尾；
     - 模式 1 跳过 `cutter` 路径可由 `ai-split-directive.test.ts` 校验 `director` 提示词含 `skip_cutter` 分支与禁止调用 `@cutter` 规则；
     - 无名拟名：纯序号章（「第三十二章」「12」）在 `title` 传 AI `chapter_name` 时落章用该名字；`title` 为空/「未命名」/纯序号时拒绝且游标不动；有原名「第三十二章 雨夜来客」即使 `title` 传别的名也强制用「雨夜来客」；
     - 编号格式：`第000章 序`（有「序章」「楔子」用例各验一次）+ 正文 `第001章` 起、无序章直接从 `第001章`（无 `第000章`）、中文数字跳号重排、超 999 或补零格式（验 `第001章` 正则 `^第\d{3}章 `）、尾声/番外接连续序号、同名不回溯改上一章；
     - 默认卷：无卷题书连续落 2 章 `volume_id` 非空且相同、卷名 `第一卷`；卷前章 `volume_id` 非空归「第一卷」、卷题后章归原卷；卷题在上一章末尾时卷题归入下一章标题块不串入上一章正文；
     - 区间组章模式（`forceSplitRange=1`）：长原书章按 `[min, max]` 切、合并短原书章时中间章题行从正文与 `chapter_text` 及回退 `sourceParagraphs` 中剔除、`raw > max` 与「非末章 `< min`」拒绝、末章 `< min` 允许、自定义大区间 `6000–8000` 取窗宽度 ≥ `max` 可切出区间内章；
     - 既有测试迁移：现有 `import-split-tools.test.ts`、`ai-split-draft-e2e.test.ts`、`ai-split-directive.test.ts` 中依赖旧 3500 让位、旧 `第N章` 不补零标题、特殊章免序号、卷前 `volume_id` 为 null 的断言——逐条核对后按新规格同步更新（本变更正式取代那些旧契约），其余幂等/事务回滚/精确重试/并发冲突断言必须原样保留并通过。
  5. `app`：`book-import-input.test.ts`（`importSourceInput` 带 `forceSplitRange`）、`book-import-utils.test.ts`（`buildAiSplitPrompt` 不含「除以 2500」/硬编码文案且带分流说明）、E2E smoke `book-import-ai-split.spec.ts` 扩展或新增用例（UI 勾选「强制按字数范围拆章」交互与 zh 文案可见性，可用既有临时 Edge 配置跑通后删临时配置）。
  6. 第 6 组全量门禁与远端推送 CI：沿用上一提案全部 CI 等价命令与代理推送通道（`HTTPS_PROXY` + `git -c http.proxy` + 显式 HTTPS URL）。

## Migration Plan

1. 分支 `chapter-title-first` 承载唯一提案 `ai-split-title-first`。先提交提案文档（`docs(openspec): 建立 ai-split-title-first 提案`，trailer `OpenSpec-Change: ai-split-title-first`）。
2. 实现顺序：先 `novel-store` 加列迁移与测试并构建 → `schema` 输入字段与测试 → `opennovel` 导入 `source`/token/`aiEstimate` 与测试 → `plugin` 执行器与提示词、契约测试转绿 → `app` UI 与测试 → 再生成 SDK/OpenAPI 并全量校验。
3. 每个非 merge 提交精确 `git add` 路径，带且只带一个 footer `OpenSpec-Change: ai-split-title-first`；提案建立提交与最后的记录更新/归档提交不写入 `Implementation Commits`。
4. 上线与回滚：迁移仅加非空默认列，应用代码旧版本读取 `novel_archives` 忽略多余列可正常共存（回滚代码不需回滚 DB 列）；已新建按新参数的书若回滚到旧代码，旧 `import-split` 不读三列会按旧 3500 规则组章——回滚风险在 Risks 记录。合并采用 `git merge --ff-only` 回 `main`，经 `http://127.0.0.1:7897` 代理推送 `main:main`，轮询 `generate`/`typecheck`/`test` 全绿后删除本地功能分支并 `fetch --prune`。

## Risks / Trade-offs

- **[风险] 原书真实章模式扩展窗口超过 4500 后，`window` 与 `extract` 的 `range.endIdx` 不一致导致 `window_stale`** → 缓解：两处只调同一个纯函数 `locateWindowForPlan(context, startIdx)`（内部只依赖 `SplitContext` 持久化参数与不可变 `units`/`prefix`），`window_id` 公式不动，`extract` 重算值与取窗时逐字节一致；用长章 >4500 字测试断言取窗后 `extract` 一次通过。
- **[风险] 原书含少量孤立裸数字行（页码「12」）被 `makeHeadingLineMatcher` 误判为章题，导致切出碎章** → 缓解：该识别器与快速拆章 `parseStructure` 为同一事实源（序列感知逻辑已内建），不另造一套更松的正则；预览 `estimatedChapters` 与执行器切分使用同一检测源，用户在预览可看到章数预估，未勾选强制时所见章数即所得。
- **[风险] 模式 1 超长原书章（如 2 万字单章）整章交 `cleaner` 清洗导致字数偏差超 10% 回退或超长输出** → 缓解：现有 `cleaner` 护栏已有「超限回退原文 + `structure_only` 降级重跑 + 待补清洗状态追踪」完整机制（主 spec `清洗自动修复直写`/`清洗回退待办可追踪`），模式 1 直接复用不另造回退路径；并在 `director` 提示词保留超限降级与补清洗指引，保证不因长章卡死队列。超长章输出耗时较长是尊重原书真实分章的固有取舍。
- **[风险] 存量 AI 书续拆时新旧标题格式混排（如已有「第3章」，新落「第004章」）** → 缓解：执行器 `nextNumber` 按最大数字值 +1 保证序号不重号不倒退；不擅自改写用户已落库章节标题（避免触发正文/引用/版本变更）；在窗口或汇总无需特殊提示（序号唯一性由数字值保证）。
- **[风险] 无缓存 CI 再次遇到 `pkg.pr.new` 依赖 404 导致 `Setup Bun` 随机失败** → 缓解：与本变更代码无关（本次不改 `package.json`/`bun.lock`），按 CI 纪律先查失败日志确认签名、仅对已知偶发 404 做一次 `gh run rerun --failed`（同提交 ≤3 次）并记录；若连续出现则单独立案，不用反复重跑掩盖。
- **[风险] i18n 新增键与根 `AGENTS.md`「Leave i18n locale files untouched」字面冲突** → 缓解：按 `proposal.md` Impact 已记录的冲突处理依据，只追加 2 个新键、不改任何既有键值，保证界面无硬编码文案且 zh/en/zht 三语 key 集一致（可加单测或 typecheck 验证 key 同步）。