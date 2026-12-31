# Design

## Context

`packages/novel-store/src/heading.ts` 是快速拆章结构解析与 AI 拆章句流的章题判定单一事实源。当前 `CHAPTER_HEADING` / `VOLUME_HEADING` 要求「第」后紧跟数字、数字后紧跟量词，`第 11 章` 不命中；`matchHeadingLine` 与 `makeHeadingLineMatcher` 又把 `。！？；，、…` 的行一律拒绝（上一版只对 `？！` 在章号接续时放行）。此外 `cleanText` 仍用无序列的 `looksLikeHeadingLine` 保护标题，带标点的章题行会在清洗阶段被并进正文，结构解析前边界就已丢失。

复现：「第 11 章 你好，再见」经 `parseStructure` 得 `chapterHeadingCount=0`；在无空行的文本里，`cleanText` 会把「第11章 你好，再见」与下一行正文合并。

## Goals / Non-Goals

**Goals:**

- 「第 11 章 你好，再见」「第 2 卷 风起，云涌」这类带空白序号、带标题标点的章题/卷题可稳定识别。
- 快速拆章、清洗标题保护、AI 拆章窗口/落章共用同一判定，避免一处认、一处不认。
- 张冠李戴的正文行不被放大误切：不接续序号的含标点行仍按正文处理。

**Non-Goals:**

- 不改变无标点标题的既有识别与编号断裂报告语义。
- 不扩展到特殊章题的新写法，不处理数字中间断行。
- 不改动已落库数据。

## Decisions

### D1：序号模式允许数字前后空白

`CHAPTER_HEADING`、`VOLUME_HEADING` 在「第」后、数字后各加 `\s*`；`chapterTitleNumber` 同步接受「第 11 章」。`CHAPTER_INLINE_PREFIX`、`SPLIT_ORDINAL_PREFIX`、`TITLE_ORDINAL_PREFIX` 已允许空白，无需改。

### D2：标点放行沿用「序号接续」防线，扩展至所有句读标点并覆盖卷题

`makeHeadingLineMatcher` 对含 `。！？；，、…` 的行不再一律拒绝：若命中卷题或章题模式、序号可解析且等于已确认章序/卷序的下一个数，则放行并推进序号；尚无已确认序号时先允许第 1 章/第 1 卷带标点，序号内带空白（如「第 11 章」）且序号后有明确标题分隔（空白或 `：`、`.` 等）的标点章题行也可作为起始章题。这样「第 11 章 你好，再见」无论是否为文件首行都可识别，而「第3章 他推开门。」「第三章，他开始行动」这类正文样文本仍按正文处理。其余不接续或缺少分隔的标点行仍按正文拒绝。无标点行维持原规则（命中即放行并推进序号）。章序与卷序分别维护，互不干扰。

保留 `matchHeadingLine` 的无序列严格语义（仍拒绝标点），新增 `matchHeadingCandidate` 只做「行独占性 + 模式命中」，供已经由元数据（当前章题、所属卷）或行序确认的标题清理使用：`import-split-title.ts` 的 cleaner 补写标题剥离与存量标题残留修复改用它。`import-split.ts` 对已识别标题单元做序章判断/章名合成时也改用候选判定。

### D3：清洗段落重组改用同一序列感知判定

`cleanText` 在归一化、去重、去广告之后、段落合并之前，用 `makeHeadingLineMatcher` 顺序扫一遍规范化行，把命中的行记入 `WeakSet<CleanLine>`；`shouldMerge` 命中任一标题行（前一行或后一行）就不合并。这样带标点章题不再被清洗粘连；「？！真章题」也不会在无空行文本中被合并。清洗与结构解析的输入同为规范化后文本，判定一致。

### D4：标题名字清理兼容空白序号与带标点名字

`chapterTitleNumber` 接受序号空白；`normalizeChapterName` / `parseChapterName` 既有的序号前缀规则已能剥离「第 11 章 」，无需改动。`planChapterTitleRepairs` 改用 `matchHeadingCandidate` 后，带标点的原书章题残留可按当前章名匹配整行移除（原来只能按行内章号前缀剥掉序号，留下名字）。

### D5：导入预览令牌解析器版本上调

识别结果变化会让旧预览与实际 apply 解析不一致。`PARSER_VERSION` 从 `book-import-v4` 升到 `book-import-v5`，并同步 `packages/opennovel/test/server/httpapi-exercise/index.ts` 的 golden `previewToken`（同一 payload 仅 v 字段更新）。旧令牌按既有 `preview-expired` 路径要求重新分析。

## Risks / Trade-offs

- [正文中恰有接续章号且行首为「第N章…」的带标点句子被误认成标题] → 与既有 `？！` 放行共用同一防线：必须精确接续已确认章号；书首还要求明确标题分隔，不接续或无分隔仍拒绝。长度仍限 ≤40 字符，超长正文行不受影响。
- [书首带标点但序号无空白或标题无分隔的章题（如「第八章 学习资料？视频？」「第3章 他推开门。」）] → 仍按正文处理，与既有防误切一致；有空白序号与明确标题分隔的「第 11 章 你好，再见」不在此限。
- [卷题标点放行误判] → 卷序独立维护，同样要求接续，风险与章题同性质且更少见。
- [旧预览令牌失效] → 必须重新分析，符合既有预览过期语义，不产生脏写入。

## Migration Plan

无数据迁移。升级后旧导入预览令牌按 `preview-expired` 要求重新分析；已落库的章节/卷不受影响。
