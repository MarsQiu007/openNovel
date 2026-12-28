# Design

## Context

现有 AI 拆章链路由三段组成（经穷尽审查逐文件核实）：

1. **导入 schema 与协议**：`packages/schema/src/novel.ts` 定义 `NovelImportAnalyzeInput`（1650 行）/`NovelImportApplyInput`（1690 行），`splitRange` 为 `optional(NovelImportSplitRange)`（整数 500–20000）；导入端点定义在 `packages/protocol/src/groups/novel.ts`（1376 行附近 `novel.import.analyze`/`apply`），payload 直接复用上述 schema；v2 handler 在 `packages/server/src/handlers/novel.ts:3228` 附近调用 `packages/server/src/handlers/novel-import/orchestrate.ts` 的 `analyzeImport`/`applyImport`（**不在 `packages/opennovel`**；`packages/opennovel/src` 无导入 handler）。`packages/client/src/contract.ts:53-54` 将端点映射为 `analyzeImport`/`applyImport`。
2. **导入编排**（`packages/server/src/handlers/novel-import/orchestrate.ts`）：`prepareSource` 生成 `ImportSource`（`splitRange` 缺省 `DEFAULT_SPLIT_RANGE` 2000–3000 并校验 `min < max`）；`PreviewTokenPayload`（`v/hash/clean/enc/fixed/range/mode`）由 `buildPreviewToken`/`parsePreviewToken`/`validateToken` 处理，`PARSER_VERSION = "book-import-v3"`。`analyzeImport` 的 ai 分支目前用 `aiEstimate(cleaned.text)` 按清洗后文本除 2500 估章数；`applyImport` ai 分支建书事务内实际写入存档文件的是 **`source.text`（未清洗解码文本）**（`writeFileSync(archivePath, source.text, "utf8")`，`archive_text_hash` 亦按 `source.text` 算），不建卷章。
3. **执行器工具**（`packages/plugin/src/novel-writer/tools/import-split.ts`）：
   - `buildSentenceUnits`（133–192 行）用 `@opennovel-ai/novel-store/heading` 的 `makeHeadingLineMatcher` 逐行判定标题并预扫描到 `headingByLineStart`，相邻同文标题行（仅空白相隔）并入上一单元；`unit.heading` 含卷章题，`volumeHeading` 区分卷题。`packages/server/.../structure.ts` 的 `parseStructure` **同样使用 `makeHeadingLineMatcher` 与相同相邻同文去重条件**（已核实同源），其 `chapterHeadingCount` 为非卷 `kind === "chapter"` 标题去重后的块数（含 `prologue`/`epilogue`/`extra` 块）。
   - `chapterTitleBlock`（331–350 行）在 `bookStart` 与非 bookStart 分支收集起始连续标题单元 `headingUnits` 与 `chapterHeadingUnit`（非标题起点时为 `undefined`），但**未返回 `scanStart`**，而 `resolveChapterBoundary`（379–381 行）又手写了一遍 `scanStart` 推进逻辑——存在两份扫描漂移隐患。
   - `locateWindow`（198–204 行）按固定 `WINDOW_WORD_CAP = 4500` 截 `endIdx`，被 `import_split_window`（650 行）与 `import_split_extract`（747 行）各调一次，`window_id = sha256(novelId, archiveTextHash, cursor, startOffset, endOffset)`。`buildSentenceUnits` 把纯空白并入前一单元 `end`（180–184 行），因此句流单元首尾字符偏移连续无空洞（`units[i].end === units[i+1].start`）。
   - `resolveChapterBoundary`（376–467 行）在章首起点且下一章题在窗口内且 ≤3500（`HARD_MAX_WORDS`）时 `forced`，否则 `selectable`；`extract`（758–845 行）用 `HARD_MAX_WORDS`/`HARD_MIN_WORDS`（1500/3500）与 `SOFT_MIN_WORDS`/`SOFT_MAX_WORDS`（2000/3000，37–38、697–699、813–818 行提示文案）校验字数，`endUnit.heading` 拒绝（779 行）。
   - `commit`（895–1120 行）在 923 行重算 `titleBlock`、925 行用 `buildParagraphs`（仅排除 `titleBlock.headingUnits`）算 `sourceParagraphs`（与 extract 基准必须一致），1009 行用 `decisionStartsAtHeading(...)`（483–485 行定义，全文件仅此 1 处调用）筛 `chapterHeadingUnit`，1039 行 `nextNumber = max(chapterTitleNumber)+1`，1040–1056 行用旧三函数合成并回溯改上一章，1044–1051 行在 `governingVolumeTitle === null` 时把 `volumeId` 写 `null`。
   - `parseCleanerOutput` 在线上无调用方（仅测试调用），线上由 `director`（LLM）读 `cleaner` JSON 文本后把字段传给工具——所以硬规则必须落在执行器工具代码里。
   - `import_split_finalize`（1260–1321 行）用 `remaining = prefix[text.length] - prefix[cursor]`（字数差）判断游标到末尾（空白不计字数），游标推进至 `units[last].end`（或 `text.length`）后 `remaining` 为 0 可通过。
4. **数据层与迁移顺序**：`packages/novel-store/package.json` `exports` 直接指向 `./src/*.ts`（无 `dist` 构建前置需求）。`driver.bun.ts`/`driver.node.ts` 的 `createDb` 先 `sqlite.exec(CREATE_TABLES_SQL)` 后 `runMigrations`；`runMigrations` 在 `migrate.ts:100` 调 `migrateArchiveTextHash`；`CREATE_TABLES_SQL` 中 `novel_archives` DDL 在 `src/index.ts:1140` 附近。
5. **前端参数透传现状**：`packages/app/src/context/novel-queries.ts:882-920` 的 `useAnalyzeImport`/`useApplyImport` 手写 `mutationFn` 内联 `input` 类型，**漏列已有的 `splitMode`/`splitRange`**（仅靠变量展开绕过了 TS 多余属性检查），需本次一并改为共享类型；调用方只有 `book-import.tsx`（75–76 行，两处 `startAiSplit` 调用点在 183–189 与 606–611 行）。

## Goals / Non-Goals

**Goals:**

- 两模式分流路线、区间上下限由 `novel_archives` 持久化列与存档标题事实驱动；模型只在区间组章模式选切点、在无名时供名字文本。
- 模式 1（原书真实章）切点与游标推进具有可证明的确定性不变量：`end_offset` 恒落在句流单元边界（含下一标题单元 `.start`），`endUnit` 恒为非标题正文单元，长章不受 4500/3500 截断。
- `window` 与 `extract` 共用同一范围与决策函数保证 `window_id` 相等；`extract` 的 `rawWordCount`/`chapterText` 与 `commit` 的回退 `sourceParagraphs` 共用同一排除范围函数严格相等。
- 消除本次触及区域的重复扫描、单点包装与手写窄类型等同类/冗余代码。

**Non-Goals:**

- 不修改快速拆章 `fast` 的解析/建卷章/预览 `volumes`/`title: null` 展示与「AI 整理」审阅流。
- 不把 `cutter`/`cleaner` 改成服务端自动循环，不改写存量已落库章标题或卷归属，不收紧 `chapters.volume_id` 的 DB 列可空定义（由写入路径保证非空）。

## Decisions

### D1：`novel_archives` 三个非空默认列与幂等迁移（系统持有模式参数）

- `packages/novel-store/src/index.ts` `NovelArchiveTable`（67 行起）增加：
  `force_split_range: integer().notNull().default(0)`、`split_min_words: integer().notNull().default(2000)`、`split_max_words: integer().notNull().default(3000)`；同步更新 1140 行附近 `novel_archives` 的 `CREATE TABLE IF NOT EXISTS` DDL 字符串（加 `force_split_range integer DEFAULT 0 NOT NULL, split_min_words integer DEFAULT 2000 NOT NULL, split_max_words integer DEFAULT 3000 NOT NULL`）。
- `packages/novel-store/src/migrate.ts` 仿照 `migrateArchiveTextHash` 写 `migrateArchiveSplitParams(exec, query)`（或模块内按三列数组循环的单一迁移函数——三列循环避免三段重复代码）：`PRAGMA table_info(novel_archives)` 过滤缺失列逐列 `ALTER TABLE novel_archives ADD COLUMN <col> ... NOT NULL DEFAULT <val>`，表不存在时 `try/catch` 跳过（与现有迁移函数容错风格一致——这是本文件既有迁移函数的统一模式）；在 `runMigrations` 的 `migrateArchiveTextHash(exec, query)`（第 100 行）后注册调用 `migrateArchiveSplitParams(exec, query)`。
- `applyImport` AI 分支在建书事务内 `tx.insert(NovelArchiveTable).values({...})` 写入 `force_split_range: source.forceSplitRange ? 1 : 0`、`split_min_words: source.splitRange.min`、`split_max_words: source.splitRange.max`。
- 不跑多余的 `novel-store`/`plugin` `bun run build`：包入口直指 `src`，`tsc` 构建只会在工作区制造无关 `dist` 变更或耗时；验证用包目录 `bun test` 与 `bun typecheck`。

### D2：schema、token、`prepareSource` 与 `aiEstimate`（`source` 包修正与 `fast` 隔离）

- `packages/schema/src/novel.ts`：`NovelImportAnalyzeInput`/`NovelImportApplyInput` 各加 `forceSplitRange: optional(Schema.Boolean)`（用文件已导入的仓库 `optional`），更新 `aiEstimate` 注释为「AI 拆章预估：有原书章题且未强制字数时取检测章块数，否则按目标字数中值折算」。`NovelImportPreview` 不加新字段。
- `packages/server/src/handlers/novel-import/orchestrate.ts`：
  - `ImportSource` 增加 `forceSplitRange: boolean`；`prepareSource` 入参类型加 `forceSplitRange?: boolean` 并在构造 `source` 时写 `forceSplitRange: splitMode === "ai" ? (input.forceSplitRange ?? false) : false`（`fast` 模式强制 `false`，彻底隔离）。
  - `PreviewTokenPayload` 增加 `force: boolean`；`PARSER_VERSION` 改为 `"book-import-v4"`；`buildPreviewToken` 加 `force: source.forceSplitRange`；`parsePreviewToken` 校验 `typeof candidate.force !== "boolean"` 则返回 `null` 并回传 `force: candidate.force`；`validateToken` 加 `token.force !== source.forceSplitRange`。
  - `aiEstimate` 改为接收 `source: ImportSource`（内部取 `source.text`、`source.forceSplitRange`、`source.splitRange`），统一在 **`source.text`**（与落盘存档字节一致）调用 `parseStructure(source.text)`（`parseStructure` 与 `buildSentenceUnits` 同源 `makeHeadingLineMatcher` 与去重规则，且 `chapterHeadingCount` 只数非卷章题块）：
    - `chapterCount = parsed.chapterHeadingCount`；`useOriginalChapters = !source.forceSplitRange && chapterCount > 0`。
    - 模式 1（`useOriginalChapters`）：`estimatedChapters = chapterCount`，`llmCalls = estimatedChapters + 2`，`tokenEstimate = estimatedChapters * 6000 + 8000`。
    - 模式 2（区间组章）：`mid = (source.splitRange.min + source.splitRange.max) / 2`，`estimatedChapters = Math.max(1, Math.round(countWords(source.text) / mid))`，`llmCalls = estimatedChapters * 2 + 2`，`tokenEstimate = estimatedChapters * 9500 + 8000`。
    - `analyzeImport` ai 分支改为 `aiEstimate: aiEstimate(source)`（注释同步改为两模式口径）。

### D3：单一标题块/扫描起点源与共享 `locateWindowForPlan` / `resolveChapterBoundary`

在 `import-split.ts` 内收敛（模块内纯函数，不外导）：

- **`chapterTitleBlock` 单源返回 `scanStart`**（消除双扫描）：返回 `{ bookStart, headingUnits, chapterHeadingUnit, scanStart }`。`bookStart` 分支在 `bookStart.scanStart` 基础上继续 `while (scanIdx < context.units.length && context.units[scanIdx].heading) scanIdx++` 推进 `scanStart`；非 bookStart 的标题起点分支（及非标题起点 `scanStart = startIdx`）同样推进过连续标题行——保证 `scanStart` 若小于 `units.length` 则 `units[scanStart]` 必为非标题单元，且 `headingUnits` 恰为起始标题块覆盖的所有标题行（比原 `bookStart` 少跳连续标题更稳，同时 `extract` 与 `commit` 都调同一函数，正文排除与标题提取同步受益）。`resolveChapterBoundary` 删掉自己手写的 `scanStart` 循环，直接用 `titleBlock.scanStart`。
- `resolveSplitPlan(context: SplitContext): { useOriginalChapters: boolean; minWords: number; maxWords: number }`：
  - `loadSplitContext` 从 `archive` 行读出 `forceSplitRange: archive.force_split_range === 1`、`minWords: archive.split_min_words`、`maxWords: archive.split_max_words` 挂到 `SplitContext` 顶层（同步扩展 `SplitContext` interface 与 `archive` 查询返回列——drizzle `select()` 整行查询若已有则无需改查询）。
  - `useOriginalChapters = !context.forceSplitRange && context.units.some((u) => u.heading && !u.volumeHeading)`（与原书非卷章题块存在性同源，与 `parseStructure(...).chapterHeadingCount > 0` 等价）。`minWords = context.minWords`、`maxWords = context.maxWords`。
- `locateWindowForPlan(context: SplitContext, startIdx: number): WindowRange`（`window` 与 `extract` 唯一窗口范围来源）：
  - `plan = resolveSplitPlan(context)`。
  - 模式 1（`plan.useOriginalChapters`）：取 `scanStart = chapterTitleBlock(context, context.cursor, startIdx).scanStart`；`nextHeadingIdx = context.units.findIndex((u, i) => i >= scanStart && u.heading)`（搜全书单元；`u.heading` 含卷题，保证卷题归入下一章标题块）；`endIdx = nextHeadingIdx !== -1 ? nextHeadingIdx - 1 : context.units.length - 1`（在已通过尾部纯标题吸收的前提下 `endIdx >= scanStart >= startIdx` 且 `units[endIdx]` 非标题，正确性见 D4 不变量证明）；`bufferEndIdx` 从 `endIdx` 起按 `BUFFER_WORD_CAP` 累加（保证 `bufferEndIdx >= endIdx`）。
  - 模式 2（区间组章）：`cap = Math.max(WINDOW_WORD_CAP, plan.maxWords)`，`endIdx` 用原 `locateWindow` 的累计循环（上限 `cap`），`bufferEndIdx` 照旧。若原 `locateWindow` 函数不再被其他处调用则删除或改为接收 `cap` 参数的单一实现被 `locateWindowForPlan` 内部调用（只保留一份循环实现，不留两份拷贝）。
- `resolveChapterBoundary(context: SplitContext, range: WindowRange)` 返回扩展 `BoundaryDecision`（保留 `mode: "forced" | "selectable"` 字段，加 `skipCutter: boolean`、`minWords: number`、`maxWords: number`、`chapterNameHint: string | null`、`requireAiTitle: boolean`）：
  - **模式 1（`plan.useOriginalChapters`）**：`mode: "forced"`、`skipCutter: true`、`forcedEndIdx: range.endIdx`、`forcedEndSentence: range.endIdx - range.startIdx + 1`、`minWords: 0`、`maxWords: Number.MAX_SAFE_INTEGER`（调用方不再使用上下限，或干脆类型设为 `minWords: number | null`——用 `null` 更清晰，避免伪造超大数 `MAX_SAFE_INTEGER`！决定用 `minWords: number | null`、`maxWords: number | null`，模式 1 为 `null`、模式 2 为区间数值，TS 收窄自然）。
    - 起点章名提示 `chapterHeadingUnit = titleBlock.chapterHeadingUnit`（非标题起点自动 undefined）：`match = chapterHeadingUnit ? matchHeadingLine(chapterHeadingUnit.headingTitle) : null`，`isPrologueFirst = context.cursor === 0 ? ...`——更简单与 `commit` 一致用 DB 是否已有章判断太重；窗口 `requireAiTitle` 只作 cleaner 提示参考（最终命名由 `commit` 强制），故 `chapterNameHint = chapterHeadingUnit ? parseChapterName(chapterHeadingUnit.headingTitle) || null : null`（序章类 `prologue` 的 `chapterNameHint` 设为 `null` 且 `requireAiTitle = false`——序章无需拟名；其余 `chapterNameHint === null` 时 `requireAiTitle = true`）。
    - `hints` 写「原书真实章模式：章末系统锁定为下一标题前一句/全书末尾，跳过 cutter」。
  - **模式 2（区间组章）**：`mode: "selectable"`、`skipCutter: false`、`minWords: plan.minWords`、`maxWords: plan.maxWords`；`chapterNameHint = chapterHeadingUnit ? (parseChapterName(chapterHeadingUnit.headingTitle) || null) : null`（序章块在非首章时也不特殊——最终由 `commit` 判定，这里 `chapterNameHint` 原样给 `parseChapterName` 非空结果即可）；`requireAiTitle = chapterNameHint === null`；`forcedEndIdx: null`、`forcedEndSentence: null`；`hints` 写「区间组章模式：硬字数区间 `[minWords, maxWords]`，除切到全书末尾的末章外不得低于 minWords、不得超 maxWords，切点不得为标题行」。

### D4：尾部纯标题吸收、窗口句柄一致性证明与 `extract`/`commit` 统一正文切片

- **尾部纯标题吸收（两种模式共用，放在 `import_split_window` 入口游标对齐校验之后、计算窗口之前）**：
  - 若 `!context.units.slice(startIdx).some((u) => !u.heading)`（游标后到 EOF 全为标题行、无非标题正文单元）→ 在 `getDb(ctx.directory)` 上执行条件更新 `update(NovelArchiveTable).set({ split_cursor: context.text.length, updated_at: Date.now() }).where(and(eq(NovelArchiveTable.novel_id, context.novelId), eq(NovelArchiveTable.split_cursor, context.cursor))).run()`（条件含当前游标，并发幂等；不用开新事务，`split_cursor` 单列条件更新原子），返回与 `startIdx === -1` 相同形状的 `exhausted: true` 响应（`metadata` 带 `exhausted: true`、`archive_word_count` 及 `flushed_trailing_headings: true`）。之后 `finalize` 的 `remaining` 字数差为 0 可通过。
- **模式 1 正确性不变量证明**（吸收后保证 `window_id` 与 `endUnit` 稳定）：
  - 非尾部纯标题时，`scanStart` 之后必存在非标题单元；若存在下一标题 `nextHeadingIdx`（`u.heading` 且 `i >= scanStart`），因 `units[scanStart]` 非标题，`nextHeadingIdx > scanStart`，故 `endIdx = nextHeadingIdx - 1 >= scanStart` 且为非标题单元（相邻单元无空洞，搜索只可能落在 `scanStart` 之后）；若 `nextHeadingIdx === -1`（全书后文再无标题），`endIdx = units.length - 1` 也必非标题。因此 `endUnit = units[range.endIdx]` **恒为非标题**，`draft.end_offset = units[endIdx].end` 精确等于下一标题单元 `.start`（末章为 `text.length`），下一取窗 `alignedStartIdx` 精确落在标题单元起点，无游标错位！
- **`import_split_window` 输出**：
  - 调用尾部吸收分支后用 `locateWindowForPlan` + `resolveChapterBoundary`；`windowId` 公式不变（基于 `range.startIdx`/`range.endIdx`）。
  - `metadata` 增加 `skip_cutter`、`split_mode_kind`（`"original_chapter"`/`"range"`）、`require_ai_title`、`chapter_name_hint`；保留原 `boundary_mode` 等既有字段。
  - `skipCutter === true` 时 `output` 输出精简块（`boundary_mode: forced`、模式标记、`window_id`、`chapter_name_hint` 或标题提示、本章字数、`archive_word_count`/`remaining_word_count`/`exhausted: false`、适用的引号/超长警示），**不展开整章句流列表**；`skipCutter === false` 时沿用完整窗口列表格式，且第 697–699 行的窗口提示改用 `decision.minWords` 动态文案（去掉 `SOFT_MIN_WORDS` 引用）。
- **`import_split_extract`**：
  - 重算同一 `range`/`decision` 并核对 `window_id`。`decision.skipCutter` 时忽略 `args.end_sentence`（不报错）、`endSentence = decision.forcedEndSentence ?? 防御抛错`、`segments = args.segments ?? []`；`!decision.skipCutter` 时 `end_sentence` 必填且 `1..windowLen`、`segments` 升序校验照旧。
  - 新增共享纯函数 `headingExclusionOffsets(units: SplitUnit[], startIdx: number, endIdx: number): { start: number; end: number }[]`（输入相对窗口/切片的基准偏移由调用方给或返回绝对偏移由调用方减 `chapterStart`——返回绝对偏移 `{ start: u.start, end: u.end }`，调用方各自 `map(r => ({ start: r.start - chapterStart, end: r.end - chapterStart }))` 或函数直接收 `baseOffset` 参数一次算好相对偏移 `{ start: u.start - baseOffset, end: u.end - baseOffset }`）：返回 `units.slice(startIdx, endIdx + 1).filter((u) => u.heading).map((u) => ({ start: u.start - baseOffset, end: u.end - baseOffset }))`（区间内全部标题行——模式 1 下恰为起始标题块、模式 2 下含中间跨章标题行）。`extract` 用 `chapterStart = context.units[range.startIdx].start` 为 `baseOffset`；`commit` 用 `draft.window_cursor` 为 `baseOffset`、`endIdx = context.units.findIndex(u => u.end === draft.end_offset)`（或 `startIdx` 起累加至 `draft.end_offset` 的单元区间：`units.slice(startIdx).takeWhile` 不预写花活——直接 `const endIdx = context.units.findLastIndex(u => u.end <= draft.end_offset)`，`endIdx >= startIdx`）为区间末下标调用同一函数。两侧切片都是 `text.slice(window_cursor, draft.end_offset)`，排除集与基准完全相同，`rawWordCount` 与 `sourceParagraphs` 严格一致。
  - 字数闸门：`rawWordCount === 0` 照旧拒绝；模式 1 不做任何上下限字数检查；模式 2 做 `if (rawWordCount > decision.maxWords) 拒绝` 与 `if (rawWordCount < decision.minWords && afterChapter > 0) 拒绝`（`afterChapter` 为字数差，`=== 0` 表示本章切到全书末尾允许小尾）。`softHint`（原 813–818 行）模式 2 改为引用 `decision.minWords`/`decision.maxWords` 文本，模式 1 输出「按原书章题边界收束（不设字数硬门）」。不再使用的 `HARD_MIN_WORDS`/`HARD_MAX_WORDS`/`SOFT_MIN_WORDS`/`SOFT_MAX_WORDS` 常量全部删除（不留死常量）。

### D5：`commit` 单一命名函数与默认「第一卷」非空事务兜底

- 删除 `composeNumberedTitle`（488–500 行）、`composeImportTitle`（515–521 行）、`composeFromArchiveHeading`（533–550 行）、`decisionStartsAtHeading`（483–485 行，删除后全文件 0 引用）与 `TITLE_SELF_NUMBER` import（27 行——`import-split-title.ts` 内仍自用保留导出）。
- `requireChapterName` 增强：保留 `parseChapterName` 非空、≤30 字校验，追加拒绝整词占位 `name === "未命名" || name === "无名"`，错误文案改为「本章无可用原书名字，请给出 4–12 字贴内容名字（不带序号）」。
- 新增模块内唯一标题合成纯函数 `composeSplitTitle(archivedHeadingLine: string | undefined, aiTitle: string, nextNumber: number, isFirstChapter: boolean): string`：
  1. 若 `isFirstChapter && archivedHeadingLine !== undefined` 且 `matchHeadingLine(archivedHeadingLine)` 为 `kind === "chapter" && special === "prologue"` → 返回字面量 `"第000章 序"`。
  2. `archivedName = archivedHeadingLine !== undefined ? parseChapterName(archivedHeadingLine) : ""`；`name = archivedName.length > 0 ? archivedName : requireChapterName(aiTitle)`（有原名严格用原名；`archivedName` 对「尾声」为「尾声」、对「番外 南方来信」为「番外 南方来信」，均接连续序号）。
  3. 返回 `"第" + String(nextNumber).padStart(3, "0") + "章 " + name`。
- `commit` 事务内（`existing` 查询后）：`previous` 变量若不再被其他行使用一并删除（1037 行 `previous` 只供 `nextOrder` 与旧 `previousTitle`——`nextOrder` 仍用 `previous?.order ?? 0`，保留 `previous` 给 `nextOrder`）；`isFirstChapter = existing.length === 0`；`nextNumber = existing.reduce((max, row) => Math.max(max, chapterTitleNumber(row.title) ?? 0), 0) + 1`（`chapterTitleNumber` 支持补零与非补零、`第000章` 得 0，数学保证 `nextNumber` 严格大于所有已落库章数字序号值，补零永不撞号）；`chapterHeadingUnit = titleBlock.chapterHeadingUnit`（非标题起点 `chapterTitleBlock` 本已返回 undefined）；`const finalTitle = composeSplitTitle(chapterHeadingUnit?.headingTitle, title, nextNumber, isFirstChapter)`；删除旧 `previousTitle` 回写块（1052–1056 行）；把 1037–1057 行局部变量改为内联或少包装（`previous` 仅 `nextOrder` 用一次时可内联 `existing.reduce(...)` 不建多余变量，按仓库减少变量数风格处理）。精确重试的 `commitRequestHash` 维持输入 `[title, cleanedParagraphs]` 哈希不变（同参重试命中精确重试返回首次落库章，天然幂等）。
- `volumeId` 兜底：`const effectiveVolumeTitle = governingVolumeTitle !== null && governingVolumeTitle.trim().length > 0 ? governingVolumeTitle : "第一卷"`；查询/懒创建复用现有 `tx.select` + `createVolumeTx(tx, context.novelId, effectiveVolumeTitle)`（`createVolumeTx` 已自带 `max(order)+1` 卷序与必填 title，见 `novel-store/src/index.ts:1879`）；`createChapterTx(..., volumeId, ...)` 的 `volumeId` 恒为非空字符串。`extract` 存 `title_block_json` 的 `volume_title` 可同步写 `governingVolumeTitle ?? "第一卷"`（保持与落章一致，且该 JSON 的 `volume_title` 字段若只被测试/诊断消费需确认 grep 无其他消费方要求原 null 语义——5.5 自检一并 grep `title_block_json` 消费点，若 `commit` 只重算 `titleBlock` 则保持 `title_block_json` 原字段不变仅测试断言更新，减少无关改动！决定：**`title_block_json` 字段内容保持原结构原语义不动**，窗口/工具 metadata 也不加未消费的冗余字段，只加 `director` 真消费的 4 个窗口/extract metadata 字段）。

### D6：`cleaner`/`cutter`/`director` 提示词与 `cleaner-contract` 拟名通道

- `cleaner.ts`：`chapter_name` 列为**所有章必产**字段（4–12 字贴内容名字、不含「第N章」序号或尾部编号；若输入 prompt 给了参考原名可沿用参考原名，否则按本章情节拟名），更新输入契约、硬性约束与 JSON 示例（`"chapter_name": "雨夜初醒"`）；保留 `fixed_text` 不得含标题与段落/偏差护栏原文。
- `cleaner-contract.ts`：`CleanerOutput` 加 `readonly chapterName: string | null`；`CleanerParseInput` 加可选 `readonly requireTitle?: boolean`；`parseCleanerOutput` 解析 `parsed.chapter_name`：非字符串或 trim 后空时若 `requireTitle === true` 抛错「chapter_name 缺失或为空」，否则 `chapterName = null`；有字符串值时 `trim()`，若 `requireTitle === true` 校验长度 ≤30 且非纯数字/纯「第N章」序号（可用正则判断非数字非纯序号），写入 `chapterName` 返回（在返回对象中加 `chapterName` 字段——确认 `CleanerOutput` 对象字面构造位置一并加上，TS 会强制要求）。
- `cutter.ts`：第 31–34 行 `selectable` 描述与第 32 行字数区间描述改为「按窗口【边界模式提示】给定的 `[min, max]` 区间选切点（目标参考区间中值，硬区间为 [min, max]，仅切至全书末尾的末章可低于 min，超 max 必被拒）」；第 39 行 `selectable` 格式约束保留；`forced` 段落保留不动（类型契约保留双模不影响区间模式恒走 `selectable`）。`description`（53–55 行）可微调为「基于执行器给定窗口与边界模式输出章末（selectable）或章题分段结论」保持准确（可选，不强制）。
- `director.ts`「AI 拆章（工作队列）」第 1、2 条改写（其余 3–7 条保留，第 4 条游标耗尽吸收与 `finalize` 游标校验保留）：
  - 第 1 条：「调用 `import_split_window` 核对存档状态与剩余字数；建队参考章数 N 取用户建队指令中的预估章数（若未提供则取返回的 `archive_word_count` 估算参考），声明 N 个「AI 拆章」单元 + 1 个「收尾」单元；游标耗尽或预估偏差由后续步骤的吸收机制处理，队列只作工作跟踪」。去掉「N = 总字数除以 2500 向上取整」硬编码。
  - 第 2 条按 `skip_cutter` 分支写清楚：
    - **`skip_cutter = true`（原书真实章模式）**：循环 `claim` 后调 `import_split_window`；若返回 `exhausted: true` 直接按第 4 条吸收收尾；否则 **MUST NOT dispatch `@cutter`** → 直接 `import_split_extract`（只传 `window_id` 与 `novel_id`，不传 `end_sentence`）→ 取返回 `draft_id`、`chapter_text`、`raw_word_count`、`require_ai_title` → dispatch `@cleaner`（附章节全文、原章字数、`full` 模式、【本书已有角色名册】；`require_ai_title=true` 时明确附「本章无原书名字，请给 4–12 字内容名写入 `chapter_name`」）→ 设定/落章/技法照旧：`import_split_commit` 传 `draft_id`、`title`（**统一传 cleaner 输出的 `chapter_name`**，执行器会自动优先采用原书原名或序章固定题，模型无需判断）、`content`（`fixed_text`）、`chapter_memory`。
    - **`skip_cutter = false`（区间组章模式）**：`claim` → `import_split_window`（若 `exhausted: true` 按第 4 条收尾）→ dispatch `@cutter`（附窗口全文，区间以窗口提示 `[min, max]` 为准）→ `import_split_extract`（传 `window_id`、`end_sentence`、`segments`）→ `cleaner`（同样要求 `chapter_name`）→ 设定/落章/技法（`commit` 的 `title` 传 `cleaner.chapter_name` 或 `cutter` title，执行器优先起点原名）→ `complete_item` + `progress`。
  - 保留「MUST NOT 静默改用脚本拆分」「禁止把失败章退回规则拆分」——含义限定为模型不得自行退回快速脚本拆章或规则切片，而导入界面用户显式勾选 `forceSplitRange` 属系统持久化参数分流，不冲突。

### D7：前端 `novel-queries` 共享类型、UI 交互与 `buildAiSplitPrompt`

- `packages/app/src/context/novel-queries.ts`：
  - `import type` 块（第 7–15 行）中把 `NovelImportEncoding` 替换为 `NovelImportAnalyzeInput, NovelImportApplyInput`（先 grep 确认 `NovelImportEncoding` 在该文件除 889/909 行外无其他使用，有则保留）。
  - `useAnalyzeImport` `mutationFn` 参数改为 `(input: NovelImportAnalyzeInput)`；`useApplyImport` 参数改为 `(input: NovelImportApplyInput)`。`client()["server.novel"].analyzeImport({ location: { directory: dir }, ...input })` 调用不变，待 client 再生成后跑 `app` `bun typecheck` 确认生成入参类型（`location` 可空可选时也无冲突）兼容。
- `packages/app/src/pages/novel/book-import-input.ts`：`ImportParseOptions` 加 `forceSplitRange: boolean`（或可选 `forceSplitRange?: boolean`——统一必填 `forceSplitRange: boolean` 或缺省 false 在调用处补齐，看现有接口所有字段均为必填，`ImportParseOptions` 现有字段 `cleanEnabled/encoding/fallbackFixedLength/splitRange/splitMode` 全必填，故加必填 `forceSplitRange: boolean`）；`importSourceInput` 返回 `...(options.splitMode === "ai" ? { splitMode: "ai" as const, forceSplitRange: options.forceSplitRange } : {})`（AI 模式才带 `forceSplitRange` 字段，fast 对象形状完全不变）。
- `packages/app/src/pages/novel/book-import.tsx`：
  - 新 signal `forceSplitRange`（初值 false，`pickFile` 重置 false）；`parse`（140 行）与 `confirm`（167 行）的 `importSourceInput` 传 `forceSplitRange: forceSplitRange()`。
  - `parse()` 的范围前置校验改为：`if ((fallbackFixedLength() || (isAi() && forceSplitRange())) && !isValidSplitRange(splitRange()))` 弹既有 `novel.import.splitRangeInvalid` toast 并 return（未勾选强制时 AI 模式不卡范围输入值——输入框禁用且值保持默认合法值）。
  - Step 0 AI `<Show when={splitMode() === "ai"}>` 块（346 行附近）改为：提示 `<p>` 显示新键 `novel.import.chapterFirstHint`；下方放 `<Switch checked={forceSplitRange()} onChange={(checked: boolean) => { setForceSplitRange(checked); if (preview() !== null) void parse() }}>{language.t("novel.import.forceSplitRange")}</Switch>`；再放 min/max 两个 `TextInputV2`（样式照抄现有 377–400 行输入，标签 `language.t("novel.import.splitRangeLabel")`，中间 `—` 分隔），`disabled={!forceSplitRange()}`，`onInput` 更新 `splitRange` min/max，`onBlur` 在 `forceSplitRange() && preview() !== null` 时 `void parse()`。复选框可见文本（zh）精确为 `强制按字数范围拆章`（`language.t("novel.import.forceSplitRange")`）。
  - `startAiSplit` 调用 `buildAiSplitPrompt`：在 `startAiSplit` 签名中增加或从调用处传 `forceSplitRange`/`splitRange`（两处调用点 184 行自动启动与 607 行手动重试都传当前 `forceSplitRange()`/`splitRange()` 或建书时参数——后端已按 `novel_archives` 持久化参数执行，prompt 仅作编排说明与预估数参考，所以直接传当前 signal 值即可且无行为风险）。
- `book-import-utils.ts` `buildAiSplitPrompt`：
  - 输入类型加 `forceSplitRange?: boolean; splitRange?: { min: number; max: number }`。
  - 文案第 1 条改为：「预估章数参考约 ${estimatedChapters}（系统已按建书时确定的拆章模式与字数参数执行，队列仅作工作跟踪）；用 list_chapters 核对当前已落库章节，调用 workrun(action="create", goal=?, items=[...]) 声明「AI 拆章」单元与收尾「简介与汇总」单元」。第 2 条简述按窗口 `skip_cutter` 分支执行（无需 cutter 时直接 extract → cleaner 清洗（无名章给 `chapter_name`）→ 落章）。保留「MUST NOT 静默改用脚本拆分」含义句（模型不得自行改走脚本拆章）。
- i18n 仅追加两键（`zh.ts`/`en.ts`/`zht.ts`）：
  - `"novel.import.forceSplitRange"`：`"强制按字数范围拆章"` / `"Force split by word count range"` / `"強制按字數範圍拆章"`
  - `"novel.import.chapterFirstHint"`：`"默认优先按原书章题分章（无章节名由 AI 拟定），勾选后可按字数范围强制切分。"` / `"By default splits by original chapter titles (AI names untitled chapters). Check above to force splitting by word count range."` / `"預設優先按原書章題分章（無章節名由 AI 擬定），勾選後可按字數範圍強制切分。"`
  - 不改 `novel.import.splitModeHint` 既有键值（AI 分支 `<p>` 改为渲染新 `chapterFirstHint` 键，旧 `splitModeHint` 键保留在字典不删以免误动其他引用——5.5 grep 若 `splitModeHint` 已无任何引用，按「未使用旧键不动 locale 以免扩大 diff」原则保留原键值并记录说明）。

### D8：SDK / OpenAPI 再生成与 wire 守卫兼容

- `NovelImportAnalyzeInput`/`ApplyInput` 仅作为 v2 `novel.import.analyze`/`apply` 的 `payload`（`packages/protocol/src/groups/novel.ts:1376` 一带）被引用；新增 `optional(Schema.Boolean)` 字段不进 `success`/`error`，不触发非流式响应省略键守卫；`forceSplitRange` 在 `toCodecJson` 下 `.Encoded` 类型为 `boolean | undefined`（与 `fallbackFixedLength` 一致），生成客户端入参类型为非必填 `forceSplitRange?: boolean`。
- 再生成顺序（代码与聚焦测试完成后执行）：
  1. `cd packages/client && bun run generate`（再跑一次验证幂等），跑 `bun typecheck && bun test`；`git add packages/client/src/generated/...` 精确路径后 `bun run check:generated` exit 0。
  2. 根目录 `bun ./script/generate.ts` 更新 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/v2/gen`；核对 `git diff` 只在 `NovelImportAnalyzeInput`/`NovelImportApplyInput`（OpenAPI 组件名按 `identifier` 或协议引用命名，以实际生成 diff 为准）多出 `forceSplitRange` 非必填布尔字段，无 `null` 分支与无关漂移。`packages/sdk/js` 跑 `bun typecheck && bun test`。
  3. 复跑 `cd packages/opennovel && bun test --timeout 90000 test/server/httpapi-optional-wire.test.ts`（65/65 全绿）与 `cd packages/server && bun typecheck && bun test test/novel-import-apply.test.ts`。

## Migration Plan

1. 当前已在分支 `chapter-title-first`，提案建立提交 `cc89e9c2b` 已存在；本轮穷尽审查修订提交单独 `docs(openspec): 按穷尽审查修订 ai-split-title-first 方案`（带 `OpenSpec-Change: ai-split-title-first` trailer），不计入 `Implementation Commits`。
2. 实现顺序：① `novel-store` 加列迁移 → ② `schema` 输入字段 → ③ `server` `orchestrate.ts` token/预估/存档列写入（`packages/server` 聚焦测试）→ ④ `plugin` 执行器/契约/提示词与测试 → ⑤ `app` `novel-queries.ts` 类型、向导 UI、E2E smoke → ⑥ `client` 再生成与根 `generate.ts` 再生成（之后复跑 `app` `bun typecheck` 确认 `novel-queries.ts` 新类型与生成客户端完全兼容）→ ⑦ 全量门禁、主 spec 同步、归档、`main` ff 合并、代理推送远端 CI 全绿与分支清理。
3. 旧代码回滚兼容性：新增三列带非空默认值，旧版代码 `SELECT *` 或列查询忽略多余列不报错；若回滚到旧执行器则新书退化为旧 1500/3500 组章逻辑（见 Risks），不回滚 DDL 列。

## Risks / Trade-offs

- **[风险] 模式 1 超长原书章（>1–2 万字）整章交 `cleaner` 导致清洗输出过长或字数偏差超 10% 回退** → 缓解：复用现有 `cleaner` `structure_only` 降级重跑与 `commit` 字数偏差超限回退原文 + `split_cleaning_pending` 待补清洗机制（不新增转写死循环）；在 `director` 提示词保留超限降级与后续 `resolve_split_cleaning` 补清洗指引。超长章保留为「尊重原书真实分章」的明确取舍。
- **[风险] 存量已开始拆的 AI 书游标落在非标题位置，进入模式 1 后 `chapterTitleBlock` 起点非标题无原名** → 缓解：模式 1 边界仍锁下一标题前一句（不吞后续标题），起点 `chapterHeadingUnit` 为 undefined 时走 `requireChapterName(aiTitle)` 用 AI 名字并编连续新序号，绝不卡死；下一切点后游标落到标题单元 `.start` 即回到标准标题块起点。
- **[风险] 旧测试直接插 `NovelArchiveTable` 依赖旧 3500 让位或旧 `第N章` 标题/卷前 `volume_id=null`** → 缓解：给全部 7 个插存档表测试文件的 archive 构造辅助加显式参数并按测试意图分类（见 tasks 3.6），把测 `selectable`/切点拒绝的用例固定为 `force_split_range: 1`，保持覆盖面不缩水；全量跑 `plugin` 测试兜底无遗漏。
- **[风险] `novel-queries.ts` 改共享输入类型后与生成 client 入参类型细微差异（如 `encoding` 或 `location` 可选性）导致 `app` typecheck 红** → 缓解：先改 schema 并立刻重生成 client，再改 `novel-queries.ts`（或按 typecheck 报错对齐 `Omit<...>`）并在 5.4 前复跑 `app` `bun typecheck` 至 exit 0。
- **[风险] `pkg.pr.new` 预览包 `@solidjs/start` 在 CI 无缓存步骤偶发 404** → 缓解：不改 `package.json`/`bun.lock`；远端 `Setup Bun` 出现 `pkg.pr.new` 404 时先核签名再 `gh run rerun --failed`（同提交 ≤3 次）止血并如实记录，若连续出现则单独立案，不盲目重跑。
- **[风险] i18n 新键与根 `AGENTS.md` 字面 `untouched` 冲突** → 缓解：只追加 2 个新键、不改任何既有键值，三语键集一致，满足产品无硬编码文案铁律（冲突依据已写入 `proposal.md`）。

## 审查核验记录（穷尽式审查修正摘要）

本版已修正初审稿经代码逐行核验发现的 12 处问题：① 导入源码/测试包从 `opennovel` 更正为 `server`（`protocol` 定义 payload、`server` handler/orchestrate/test）；② 删除 `novel-store`/`plugin` 多余 `bun run build` 前置（`exports` 直指 `src`）；③ 补上 `novel-queries.ts` 漏列 `splitMode`/`splitRange` 的手写窄类型债并改共享类型；④ `chapterTitleBlock` 单源返回 `scanStart` 消除与 `resolveChapterBoundary` 的双扫描；⑤ 新增两模式共用「尾部纯标题尾推进游标至 EOF」吸收分支并证明模式 1 `endUnit` 恒非标题、游标恒落单元边界；⑥ `bodyExcludedRanges` 统一为区间内全部标题行排除，`extract` 与 `commit` 严格同源；⑦ 模式 1 非标题起点游标续拆兼容；⑧ 补全 7 个直接插 `NovelArchiveTable` 的 plugin 测试文件清单与 `setupAiBook` 可选参数归类策略；⑨ 清理 `SOFT_*`/`HARD_*` 四常量与动态区间提示不一致文案；⑩ `importSourceInput` 与 `prepareSource` 仅在 `ai` 分支启用 `forceSplitRange` 保护 `fast`；⑪ 确认 `end_offset = units[endIdx].end` 连续无空洞、`finalize` 字数差游标判定兼容；⑫ `title_block_json` 保持原字段语义不加冗余未消费字段。