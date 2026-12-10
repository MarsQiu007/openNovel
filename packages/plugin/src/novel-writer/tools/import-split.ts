/**
 * AI 拆章执行器工具（narrative-unit-split 任务 2.4，design D3/D4）。
 *
 * 三个确定性工具组成组章流水线：import_split_window 从存档拆章游标组句流窗口
 * （前文衔接 + 编号句流 + 后文缓冲）；cutter（LLM）只输出组章结论；
 * import_split_extract 对结论做硬校验（章题强边界、句末、引号闭合、单调）并按
 * 原段落 + cutter 分段点重排章文本；cleaner 修复后由 import_split_commit 以修复后
 * 文本落章并推进游标。落章走导入语义：createChapterTx（volume_id null、status
 * draft、初始正文直接计字数），不经 write_chapter 的裸写门禁与审批闸门；游标推进
 * 与建章同一事务，重试不重复组章、失败暂停保留游标。
 */
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { Schema } from "effect"
import { and, desc, eq } from "drizzle-orm"
import { countWords } from "@opennovel-ai/schema/schema"
import { buildWordPrefix, findOpenQuotes, QUOTE_MAX_OPEN_CHARS, QUOTE_PAIRS, SENTENCE_CUT_CHARS, splitSentenceSpans, STRAIGHT_QUOTES } from "@opennovel-ai/novel-store/text-split"
import { BARE_NUMBER_HEADING, type HeadingMatch, makeHeadingLineMatcher, matchHeadingLine } from "@opennovel-ai/novel-store/heading"
import { CLEAN_WORD_DEVIATION } from "../cleaner-contract.js"
import { scanReferences } from "../state-commit.js"
import { defineTool } from "../../v2/effect/tool.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { ChapterTable, ChapterVersionTable, createChapterTx, createVolumeTx, getDb, getNovelArchive, getNovelForSession, NovelArchiveTable, NovelTable, type Tx, VolumeTable, withTransaction } from "../session-store.js"
import { chapterTitleNumber, parseChapterName, planChapterTitleRepairs, stripCleanerTitleArtifacts, TITLE_SELF_NUMBER } from "./import-split-title.js"
import { isNovelGenre, NOVEL_GENRES } from "./novel.js"
import { projectDirFromCtx, resolveNovelId } from "./shared.js"

/** 句流窗口字数硬上限：目标章上限 3000 字 + 50% 缓冲（design D3）。 */
const WINDOW_WORD_CAP = 4500
/** 后文缓冲字数上限：供 cutter 判断边界后情节走向，不属于本章（design D3）。 */
const BUFFER_WORD_CAP = 500
/** 章字数软约束区间（design D1/D3）：提示口径，硬闸门为 HARD 区间。 */
const SOFT_MIN_WORDS = 2000
const SOFT_MAX_WORDS = 3000
/** 章字数硬闸门：软区间 ±500 容差；低于下限仅在后文充足时拒绝（临近结尾允许小章）。 */
const HARD_MIN_WORDS = 1500
const HARD_MAX_WORDS = 3500
/** 落章单段字数上限：超过则要求 cleaner 细分（分段不改正文）。 */
const MAX_PARAGRAPH_WORDS = 1000

/** 句流单元：[start, end) 字符偏移；heading 单元为章题行（强边界信号）。 */
interface SplitUnit {
  readonly start: number
  readonly end: number
  readonly heading: boolean
  readonly headingTitle: string
  /** 卷题行（第N卷/部、卷N、Volume N）：分卷强边界，落章时据此建卷归属。 */
  readonly volumeHeading: boolean
}

interface SplitContext {
  readonly novelId: string
  readonly archive: { readonly word_count: number }
  readonly cursor: number
  readonly text: string
  readonly prefix: number[]
  readonly units: SplitUnit[]
}

interface WindowRange {
  readonly startIdx: number
  readonly endIdx: number
  /** 后文缓冲区间的末单元下标（闭区间）；无缓冲时等于 endIdx。 */
  readonly bufferEndIdx: number
}

function nextLineEnd(text: string, from: number): number {
  const index = text.indexOf("\n", from)
  return index === -1 ? text.length : index + 1
}

/**
 * 句流单元构建：章题行独占单元（强边界），行间区域按句末 + 引号闭合切分。
 * 存档文本经导入清洗归一，行结构与段落边界可信（cleanText 段落重组约定）。
 */
function buildSentenceUnits(text: string): SplitUnit[] {
  const units: SplitUnit[] = []
  // 标题预扫描：按行序一次性判定（序列感知，含 ？！ 的真章题按章号接续放行），
  // 主循环与区域后扫共用同一份结论——交错调用会让序列状态被后扫超前消耗
  const matchNextLine = makeHeadingLineMatcher()
  const headingByLineStart = new Map<number, HeadingMatch>()
  let prescan = 0
  while (prescan < text.length) {
    const lineEnd = nextLineEnd(text, prescan)
    const match = matchNextLine(text.slice(prescan, lineEnd))
    if (match !== null) headingByLineStart.set(prescan, match)
    prescan = lineEnd
  }
  let cursor = 0
  // 纯空白跨度的归宿：并入前单元尾部；若尚无前单元则顺延为下一单元起点。
  // 句流必须平铺无空洞，否则游标对齐与句号语义都会被空单元污染。
  let pendingStart: number | null = null
  while (cursor < text.length) {
    const lineEnd = nextLineEnd(text, cursor)
    const trimmed = text.slice(cursor, lineEnd).trim()
    const heading = trimmed.length > 0 ? (headingByLineStart.get(cursor) ?? null) : null
    if (heading !== null) {
      const last = units.at(-1)
      // 相邻同文标题行（采集重复，如顶格「１」+ 缩进「１」）：仅空白相隔时并入上一单元，避免产生空章
      if (last !== undefined && last.heading && last.headingTitle === trimmed && text.slice(last.end, cursor).trim().length === 0) {
        units[units.length - 1] = { ...last, end: lineEnd }
        cursor = lineEnd
        continue
      }
      units.push({ start: pendingStart ?? cursor, end: lineEnd, heading: true, headingTitle: trimmed, volumeHeading: heading.kind === "volume" })
      pendingStart = null
      cursor = lineEnd
      continue
    }
    let regionEnd = text.length
    let scan = lineEnd
    while (scan < text.length) {
      const stop = nextLineEnd(text, scan)
      if (headingByLineStart.has(scan)) {
        regionEnd = scan
        break
      }
      scan = stop
    }
    for (const span of splitSentenceSpans(text.slice(cursor, regionEnd))) {
      const start = cursor + span.start
      const end = cursor + span.end
      if (text.slice(start, end).trim().length === 0) {
        const last = units.at(-1)
        if (last !== undefined) units[units.length - 1] = { ...last, end }
        else pendingStart = pendingStart ?? start
        continue
      }
      units.push({ start: pendingStart ?? start, end, heading: false, headingTitle: "", volumeHeading: false })
      pendingStart = null
    }
    cursor = regionEnd
  }
  return units
}

/**
 * 窗口构建（window 与 extract 共用，保证句号语义完全一致）：
 * 从 startIdx 起累计到字数硬上限，至少 1 句；后文缓冲独立计上限。
 */
function locateWindow(prefix: number[], units: SplitUnit[], startIdx: number): WindowRange {
  let endIdx = startIdx
  while (endIdx + 1 < units.length && prefix[units[endIdx + 1].end] - prefix[units[startIdx].start] <= WINDOW_WORD_CAP) endIdx++
  let bufferEndIdx = endIdx
  while (bufferEndIdx + 1 < units.length && prefix[units[bufferEndIdx + 1].end] - prefix[units[endIdx].end] <= BUFFER_WORD_CAP) bufferEndIdx++
  return { startIdx, endIdx, bufferEndIdx }
}

/** 存档加载：novel 解析 → 存档行 → 文本 → 句流单元与字数前缀表。 */
async function loadSplitContext(novelIdArg: string, directory: string | null | undefined, sessionID?: string): Promise<SplitContext> {
  // 目标书解析顺序：显式 novel_id → 会话绑定书籍 → 单书项目兜底。多书项目未传 id 时
  // resolveNovelId 会原样返回空串，旧实现直接拿空串查存档，误报"未找到原文存档"
  // （真实原因是无法确定目标书），必须把不可解析与存档缺失分开报错。
  const trimmed = novelIdArg.trim()
  const bound = trimmed.length === 0 && sessionID !== undefined ? await getNovelForSession(sessionID, directory) : undefined
  const novelId = await resolveNovelId(getDb(directory), trimmed.length > 0 ? trimmed : (bound ?? ""))
  if (novelId.trim().length === 0)
    throw toolFailure("param_error", "未指定 novel_id 且无法自动解析（项目含多本书或会话未绑定书籍）：请显式传入 novel_id（见 import_split_window 输出文本与元数据）。", { code: "novel_unresolved" })
  const archive = await getNovelArchive(novelId, directory)
  if (!archive)
    throw toolFailure("not_found", "未找到原文存档（novel_id=" + novelId + "）：AI 拆章仅支持以「AI 拆章」方式导入的书（建书时落档原文）。", { code: "archive_not_found" })
  const absolute = join(projectDirFromCtx(directory), archive.file_path)
  if (!existsSync(absolute))
    throw toolFailure("not_found", "原文存档文件缺失（" + archive.file_path + "）：存档被移动或删除时无法续拆，请重新以 AI 拆章方式导入。", { code: "archive_file_missing" })
  const text = readFileSync(absolute, "utf8")
  if (archive.split_cursor > text.length)
    throw toolFailure("gate_blocked", "拆章游标超出存档文本长度，存档文件与元数据不一致，无法继续组章。", { code: "archive_cursor_corrupt" })
  return { novelId, archive, cursor: archive.split_cursor, text, prefix: buildWordPrefix(text), units: buildSentenceUnits(text) }
}

/** 游标对齐校验：返回窗口起始单元下标；游标必须精确落在句流单元边界。 */
function alignedStartIdx(context: SplitContext, cursor: number): number {
  const startIdx = context.units.findIndex((unit) => unit.start >= cursor)
  if (startIdx === -1)
    throw toolFailure("gate_blocked", "拆章游标已到全书末尾，窗口已耗尽。", { code: "window_exhausted" })
  if (context.units[startIdx].start !== cursor)
    throw toolFailure("gate_blocked", "拆章游标与句流单元不对齐（存档文本可能被外部修改），无法继续组章；请重新以 AI 拆章方式导入。", { code: "cursor_misaligned" })
  return startIdx
}

/** 整数参数校验：LLM 输出与转抄值一律过界检查。 */
function requireInt(value: number, label: string, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw toolFailure("param_error", label + " 非法：" + value + "（须为 " + min + "-" + max + " 的整数）")
  return value
}

/** 单元文本展示：换行折叠为单空格，仅用于窗口列表展示；切分始终基于字符偏移。 */
function displayUnit(text: string, unit: SplitUnit): string {
  return text.slice(unit.start, unit.end).trim().replace(/\s+/g, " ")
}

/** 存档引号诊断：统计各引号字符配平，不配对时返回缺陷描述（组章卡点时供定位）。 */
function diagnoseQuotes(text: string): string | null {
  const counts = new Map<string, number>()
  for (const char of text) {
    if (STRAIGHT_QUOTES.has(char) || QUOTE_PAIRS.some(([open, close]) => char === open || char === close))
      counts.set(char, (counts.get(char) ?? 0) + 1)
  }
  const problems: string[] = []
  for (const [open, close] of QUOTE_PAIRS) {
    const left = counts.get(open) ?? 0
    const right = counts.get(close) ?? 0
    if (left !== right) problems.push(open + close + " 左" + left + "/右" + right)
  }
  for (const char of STRAIGHT_QUOTES) {
    const count = counts.get(char) ?? 0
    if (count % 2 !== 0) problems.push(char + " 奇数个（" + count + "）")
  }
  if (problems.length === 0) return null
  return "存档引号不配对：" + problems.join("；") + "。缺右引号由 extract 容错放行并给出定位警告、cleaner 清洗时在章文本补配修复；多余右引号已被配平容错忽略。MUST NOT 修改存档原文（只读真源，改动会使句流单元与游标错位）。"
}

/**
 * 引号开放警示：收章处未闭合引号的定位与上下文（供 cleaner 在章文本补配修复）。
 * 原文错字（缺右引号、异形/直引号错配）不应卡死组章——句末标点校验已保证收章是完整句子，
 * 对话中途收章由 cutter 语义边界约束，引号配对问题降级为警告。
 */
function quoteOpenWarning(text: string, start: number, end: number): string | null {
  const opens = findOpenQuotes(text, start, end)
  if (opens.length === 0) return null
  const details = opens
    .map((open) => "「" + open.char + "」于偏移 " + open.at + "（…" + text.slice(Math.max(start, open.at - 20), open.at + 20).replace(/\s+/g, " ") + "…）")
    .join("；")
  return "⚠ 引号警示：收章处引号未闭合（已容错放行）：" + details + "。多为原文缺右引号或异形/直引号错配——cleaner 清洗时在章文本中补配修复，MUST NOT 修改存档原文。"
}

/**
 * 全书开头元信息块识别：游标 0 且首个标题行前存在非标题单元（书名/作者/简介等元信息）
 * 时，元信息并入第一章（与快速拆章 preamble 并入第一章一致）——标题块（卷题/章题）
 * 作为本章章题来源，不构成强边界；强边界扫描从标题块之后开始。
 */
function bookStartTitleBlock(units: SplitUnit[], cursor: number): { readonly titleIdx: number; readonly chapterIdx: number | null; readonly scanStart: number } | null {
  if (cursor !== 0 || units.length === 0 || units[0].heading) return null
  const titleIdx = units.findIndex((unit) => unit.heading)
  if (titleIdx <= 0) return null
  const following = units[titleIdx + 1]
  if (units[titleIdx].volumeHeading && following !== undefined && following.heading && !following.volumeHeading)
    return { titleIdx, chapterIdx: titleIdx + 1, scanStart: titleIdx + 2 }
  return { titleIdx, chapterIdx: units[titleIdx].volumeHeading ? null : titleIdx, scanStart: titleIdx + 1 }
}

/** 本章标题块：正文排除与章题/卷归属共用同一份单元范围，避免 extract 与 commit 各自判断漂移。 */
function chapterTitleBlock(context: SplitContext, cursor: number, startIdx: number) {
  const bookStart = bookStartTitleBlock(context.units, cursor)
  const headingUnits: SplitUnit[] = []
  let chapterHeadingUnit: SplitUnit | undefined
  if (bookStart !== null) {
    let endIdx = bookStart.titleIdx
    while (endIdx + 1 < context.units.length && context.units[endIdx + 1].heading) endIdx++
    for (let index = bookStart.titleIdx; index <= endIdx; index++) headingUnits.push(context.units[index])
    chapterHeadingUnit = bookStart.chapterIdx !== null ? context.units[bookStart.chapterIdx] : undefined
  } else if (context.units[startIdx]?.heading) {
    let scanIdx = startIdx
    while (scanIdx < context.units.length && context.units[scanIdx].heading) {
      const unit = context.units[scanIdx]
      headingUnits.push(unit)
      if (!unit.volumeHeading) chapterHeadingUnit = unit
      scanIdx++
    }
  }
  return { bookStart, headingUnits, chapterHeadingUnit }
}

/** 校验名字部分并统一合成「第N章 名字」：N 为全书连续数字章序；与上一章同名（同一叙事单元连续章）时统一编号（1）（2）…，上一章未编号时回溯归一其章题。 */
function composeNumberedTitle(
  name: string,
  nextNumber: number,
  previous: { readonly order: number; readonly title: string } | null,
): { readonly title: string; readonly previousTitle: string | null } {
  if (previous === null || parseChapterName(previous.title) !== name)
    return { title: "第" + nextNumber + "章 " + name, previousTitle: null }
  const suffix = TITLE_SELF_NUMBER.exec(previous.title)
  if (suffix !== null)
    return { title: "第" + nextNumber + "章 " + name + "（" + (Number(suffix[1]) + 1) + "）", previousTitle: null }
  const previousNumber = chapterTitleNumber(previous.title) ?? previous.order
  return { title: "第" + nextNumber + "章 " + name + "（2）", previousTitle: "第" + previousNumber + "章 " + name + "（1）" }
}

/** 名字部分硬校验：非空（纯序号拒绝）且不超过 30 字。 */
function requireChapterName(rawTitle: string): string {
  const name = parseChapterName(rawTitle)
  if (name.length === 0)
    throw toolFailure("content_rejected", "章题只有序号没有名字：请为本章拟 4-12 字的名字部分（「第N章」序号与同名编号由执行器统一编排），如「雨夜初醒」。")
  if (name.length > 30)
    throw toolFailure("content_rejected", "章题名字部分约 " + name.length + " 字超过 30 字上限：请压缩为 4-12 字的简洁名字。")
  return name
}

/**
 * 拟题书章题统一编排（design D3）：cutter 只给名字，序号与同名编号由执行器统一编排。
 */
function composeImportTitle(
  rawTitle: string,
  nextNumber: number,
  previous: { readonly order: number; readonly title: string } | null,
): { readonly title: string; readonly previousTitle: string | null } {
  return composeNumberedTitle(requireChapterName(rawTitle), nextNumber, previous)
}

/** 存档章题行是否纯序号（裸数字行或「第N章」无名字）：需要 cutter 拟名后合成。 */
function isPureOrdinalHeading(line: string): boolean {
  return BARE_NUMBER_HEADING.test(line) || parseChapterName(line).length === 0
}

/**
 * 存档章题落章标题（design D3）：序号一律按全书连续章序以阿拉伯数字重排（原文序号不保留，
 * 章序必须连贯）；名字取存档章题的名字部分，纯序号章题（裸数字/第N章）取 cutter 拟名，
 * cutter 未拟名（仍只给序号）时拒绝；序章/楔子/番外/尾声等特殊章题原样保留，不占数字章序。
 */
function composeFromArchiveHeading(
  headingLine: string,
  cutterTitle: string,
  nextNumber: number,
  previous: { readonly order: number; readonly title: string } | null,
): { readonly title: string; readonly previousTitle: string | null } {
  const match = matchHeadingLine(headingLine)
  if (match !== null && match.kind === "chapter" && match.special !== null)
    return { title: headingLine, previousTitle: null }
  const archived = parseChapterName(headingLine)
  if (archived.length > 0) return composeNumberedTitle(archived, nextNumber, previous)
  const name = parseChapterName(cutterTitle)
  if (name.length === 0)
    throw toolFailure("content_rejected", "存档章题为纯序号（" + headingLine + "）：title 请拟 4-12 字名字部分，执行器将按全书连续章序合成「第N章 名字」。")
  if (name.length > 30)
    throw toolFailure("content_rejected", "章题名字部分约 " + name.length + " 字超过 30 字上限：请压缩为 4-12 字的简洁名字。")
  return composeNumberedTitle(name, nextNumber, previous)
}

/** 前文衔接：游标前最多 2 个句流单元的原文（design D3）。 */
function recentText(text: string, units: SplitUnit[], startIdx: number): string {
  const parts: string[] = []
  for (let index = Math.max(0, startIdx - 2); index < startIdx; index++) parts.push(displayUnit(text, units[index]))
  return parts.length > 0 ? parts.join(" ") : "无（全书开头）"
}

/**
 * 章文本段落重排：存档清洗后每个换行都是段落边界（cleanText 段落重组约定），
 * cutter 分段点仅在落入行内时把该行再切开；空白折叠为统一段落分隔。
 * 只调整空白与段落边界，不改动正文字符（分段不改正文）。
 */
function buildParagraphs(slice: string, cutOffsets: number[], excludedRanges: readonly { readonly start: number; readonly end: number }[] = []): string[] {
  const boundaries = new Set(cutOffsets)
  const paragraphs: string[] = []
  let cursor = 0
  while (cursor < slice.length) {
    const lineEnd = slice.indexOf("\n", cursor)
    const stop = lineEnd === -1 ? slice.length : lineEnd
    if (excludedRanges.some((range) => cursor >= range.start && cursor < range.end)) {
      if (lineEnd === -1) break
      cursor = lineEnd + 1
      continue
    }
    let segmentStart = cursor
    for (let offset = cursor + 1; offset <= stop; offset++) {
      if (boundaries.has(offset)) {
        paragraphs.push(slice.slice(segmentStart, offset))
        segmentStart = offset
      }
    }
    paragraphs.push(slice.slice(segmentStart, stop))
    if (lineEnd === -1) break
    cursor = lineEnd + 1
  }
  return paragraphs.map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph.length > 0)
}

function readTitleRepairPlan(tx: Tx, novelId: string) {
  const chapters = tx
    .select({ id: ChapterTable.id, order: ChapterTable.order, title: ChapterTable.title, content: ChapterTable.content, volume_id: ChapterTable.volume_id })
    .from(ChapterTable)
    .where(eq(ChapterTable.novel_id, novelId))
    .orderBy(ChapterTable.order)
    .all()
  const volumes = tx.select({ id: VolumeTable.id, title: VolumeTable.title }).from(VolumeTable).where(eq(VolumeTable.novel_id, novelId)).all()
  return planChapterTitleRepairs(chapters, volumes)
}

function titleRepairResult(novelId: string, dryRun: boolean, plan: ReturnType<typeof readTitleRepairPlan>) {
  const previewLines = plan.repairs.slice(0, 20).map((repair) => "- 第 " + repair.order + " 章（" + repair.title + "）：移除 " + repair.removed.join("、") + "；修复后开头：" + repair.content.slice(0, 80))
  return {
    title: "repair_split_title_blocks",
    output: [
      dryRun
        ? "预览发现 " + plan.repairs.length + " 个可修复章节、" + plan.skipped.length + " 个歧义跳过章节；当前未修改任何数据。确认无误后以 confirm=true 执行。"
        : "已修复 " + plan.repairs.length + " 个章节，跳过 " + plan.skipped.length + " 个歧义章节；每个实际修改章节均已归档修改前版本。",
      ...previewLines,
      ...plan.skipped.map((chapter) => "- 跳过第 " + chapter.order + " 章（" + chapter.title + "）：" + chapter.reason),
    ].join("\n"),
    metadata: {
      novel_id: novelId,
      dry_run: dryRun,
      candidate_count: plan.repairs.length,
      repaired_count: dryRun ? 0 : plan.repairs.length,
      skipped_count: plan.skipped.length,
      repairs: plan.repairs.map((repair) => ({
        chapter_id: repair.chapter_id,
        order: repair.order,
        title: repair.title,
        removed: repair.removed,
        content_preview: repair.content.slice(0, 120),
        version: repair.version,
      })),
      skipped: plan.skipped,
    },
  }
}

export const importSplitTools = {
  import_split_window: defineTool({
    description:
      "AI 拆章第一步：从原文存档的拆章游标处组一个句流窗口（前文衔接 + 编号句流 + 后文缓冲），供 cutter 选章末句。仅支持以 AI 拆章方式导入的书。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const startIdx = context.units.findIndex((unit) => unit.start >= context.cursor)
      if (startIdx === -1) {
        return {
          title: "import_split_window",
          output: "拆章游标已到全书末尾，组章完成，无剩余窗口。",
          metadata: { novel_id: context.novelId, exhausted: true },
        }
      }
      if (context.units[startIdx].start !== context.cursor)
        throw toolFailure("gate_blocked", "拆章游标与句流单元不对齐（存档文本可能被外部修改），无法继续组章；请重新以 AI 拆章方式导入。", { code: "cursor_misaligned" })
      const range = locateWindow(context.prefix, context.units, startIdx)
      const windowWordCount = context.prefix[context.units[range.endIdx].end] - context.prefix[context.units[range.startIdx].start]
      const remaining = context.prefix[context.text.length] - context.prefix[context.units[range.endIdx].end]
      const nextUnit = range.endIdx + 1 < context.units.length ? context.units[range.endIdx + 1] : undefined
      const nextUnitWordCount = nextUnit === undefined ? 0 : context.prefix[nextUnit.end] - context.prefix[nextUnit.start]
      const previousChapter = getDb(ctx.directory)
        .select({ order: ChapterTable.order, title: ChapterTable.title })
        .from(ChapterTable)
        .where(eq(ChapterTable.novel_id, context.novelId))
        .all()
        .reduce<{ order: number; title: string } | null>((max, row) => (row.order > (max?.order ?? 0) ? row : max), null)
      const lines: string[] = ["【前文衔接】", recentText(context.text, context.units, startIdx)]
      lines.push("上一章章题：" + (previousChapter === null ? "无（全书第一章）" : previousChapter.title + "（同一叙事单元的连续章请沿用此名字）"))
      const bookStartHint = bookStartTitleBlock(context.units, context.cursor)
      if (bookStartHint !== null)
        lines.push("全书开头元信息块（句号 1-" + bookStartHint.titleIdx + "）并入第一章：本章章题取「" + context.units[bookStartHint.titleIdx].headingTitle + "」，该标题行不构成本章强边界，按字数与叙事收束正常选章末句。")
      // 强边界可满足性提示（与 extract 同一判定）：让 cutter 预知边界让位或短章豁免
      let hintScanStart = startIdx + 1
      while (hintScanStart <= range.endIdx && context.units[hintScanStart].heading) hintScanStart++
      if (bookStartHint !== null) hintScanStart = bookStartHint.scanStart
      const firstHeadingIdx = context.units.findIndex((unit, index) => index >= hintScanStart && index <= range.endIdx && unit.heading)
      if (firstHeadingIdx !== -1) {
        const boundarySentence = firstHeadingIdx - startIdx + 1
        const forcedWords = context.prefix[context.units[firstHeadingIdx - 1].end] - context.prefix[context.units[startIdx].start]
        if (forcedWords > HARD_MAX_WORDS)
          lines.push("提示：下一章题行（句号 " + boundarySentence + "）距窗口起点约 " + forcedWords + " 字，超出单章硬上限 " + HARD_MAX_WORDS + "——强边界让位于字数闸门：本区域需分多次收章，章末句按字数区间自选，章题行仍归下一章起点。")
        else if (forcedWords < HARD_MIN_WORDS)
          lines.push("提示：下一章题行（句号 " + boundarySentence + "）距窗口起点仅约 " + forcedWords + " 字，低于硬下限 " + HARD_MIN_WORDS + "——该区域是原书完整短章，章末句取章题行前一句不受下限限制。")
      }
      lines.push("", "【句流窗口】（句号 1-" + (range.endIdx - range.startIdx + 1) + "，约 " + windowWordCount + " 字）")
      for (let index = range.startIdx; index <= range.endIdx; index++) {
        const unit = context.units[index]
        const number = index - range.startIdx + 1
        const cumulative = context.prefix[unit.end] - context.prefix[context.units[range.startIdx].start]
        lines.push(
          (unit.heading ? (unit.volumeHeading ? "【卷题】" : "【章题】") + number + ". " + unit.headingTitle : number + ". " + displayUnit(context.text, unit)) +
            "（累计约 " + cumulative + " 字）",
        )
      }
      lines.push("", "【后文缓冲】（不属于本章）")
      lines.push(
        range.bufferEndIdx > range.endIdx
          ? context.text.slice(context.units[range.endIdx].end, context.units[range.bufferEndIdx].end).trim().replace(/\s+/g, " ")
          : remaining === 0
            ? "无（已到全书末尾）"
            : "无（后文单元超出缓冲上限，剩余约 " + remaining + " 字）",
      )
      lines.push(
        "",
        remaining === 0
          ? "提示：窗口已覆盖到全书末尾。"
          : remaining < SOFT_MIN_WORDS
            ? "提示：窗口仅约 " + windowWordCount + " 字，低于目标下限 " + SOFT_MIN_WORDS + "；后文仅剩约 " + remaining + " 字，可能临近全书结尾。"
            : "提示：窗口仅约 " + windowWordCount + " 字，低于目标下限 " + SOFT_MIN_WORDS + "；后文仍有约 " + remaining + " 字，请继续组章。",
      )
      if (remaining > 0 && nextUnitWordCount > WINDOW_WORD_CAP) {
        lines.push("⚠ 存档警示：窗口后的剩余内容包含超大句流单元（约 " + nextUnitWordCount + " 字），可能是句末标点缺失或残留噪声；这不是全书末尾，需继续组章或先修复原文。")
      }
      if (startIdx === context.units.length - 1 && context.units[startIdx].end === context.text.length && !context.units[startIdx].heading) {
        lines.push("⚠ 存档警示：拆章游标之后没有任何引号闭合的句末切点——原文可能存在缺失的右引号（引号未闭合）。组章对此容错（extract 放行并给出定位警告、cleaner 在章文本补配修复），MUST NOT 修改存档原文——存档是只读真源，改动会使句流单元与游标错位。")
      }
      const oversizeSentence = context.units.slice(range.startIdx, range.endIdx + 1).find((unit) => unit.end - unit.start > QUOTE_MAX_OPEN_CHARS)
      if (oversizeSentence !== undefined)
        lines.push("⚠ 存档警示：窗口内存在超长句流单元（约 " + (oversizeSentence.end - oversizeSentence.start) + " 字，单句正常不超过 " + QUOTE_MAX_OPEN_CHARS + " 字），可能是句末标点缺失；落章后建议人工复核该段。")
      const quoteDiagnosis = diagnoseQuotes(context.text)
      if (quoteDiagnosis !== null) lines.push("", "⚠ " + quoteDiagnosis)
      lines.push("", "拆章游标 window_cursor=" + context.cursor + "（import_split_extract 与 import_split_commit 的 window_cursor 参数都使用此值，不要估算）。")
      return {
        title: "import_split_window",
        output: lines.join("\n"),
        metadata: {
          novel_id: context.novelId,
          window_cursor: context.cursor,
          sentence_count: range.endIdx - range.startIdx + 1,
          window_word_count: windowWordCount,
          archive_word_count: context.archive.word_count,
          remaining_word_count: remaining,
          exhausted: false,
        },
      }
    },
  }),

  import_split_extract: defineTool({
    description:
      "AI 拆章第二步：对 cutter 的组章结论做硬校验（章题强边界、句末、引号闭合、游标一致），切出章文本（原段落 + cutter 分段点重排）并返回落章所需偏移与字数。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      window_cursor: Schema.Number.annotate({ description: "import_split_window 元数据中的拆章游标" }),
      end_sentence: Schema.Number.annotate({ description: "章末句号（相对句流窗口，1 起）" }),
      segments: Schema.optional(Schema.Array(Schema.Number).annotate({ description: "章内新段落起始句号列表（升序，不含 1）" })),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const cursor = requireInt(args.window_cursor, "window_cursor", 0, context.text.length)
      if (context.cursor !== cursor)
        throw toolFailure("gate_blocked", "拆章游标已推进（当前 " + context.cursor + " 不等于窗口 " + cursor + "），窗口过期：请重新执行 import_split_window，不得基于过期窗口切章。", { code: "cursor_advanced" })
      const range = locateWindow(context.prefix, context.units, alignedStartIdx(context, cursor))
      const windowLen = range.endIdx - range.startIdx + 1
      const endSentence = requireInt(args.end_sentence, "end_sentence", 1, windowLen)
      let previousSegment = 0
      for (const segment of args.segments ?? []) {
        const value = requireInt(segment, "segments 项", 2, endSentence)
        if (value <= previousSegment)
          throw toolFailure("param_error", "segments 须严格递增：" + value + " 不大于前值 " + previousSegment)
        previousSegment = value
      }
      // 章题强边界（design D3）：窗口内第一个章题单元（句号至少为 2）处必须收章；
      // 起点卷题行与其后首个章题行同属本章标题块，强边界扫描从其后再开始；
      // 全书开头元信息块并入第一章时，强边界扫描从开头标题块之后再开始
      const bookStart = bookStartTitleBlock(context.units, context.cursor)
      // 窗口起点的连续标题块（卷题行、无正文的空章题行如孤立「前言」）并入本章标题块：
      // 强边界扫描从块后第一个章题行开始，空章题行随本章收纳（清洗时可移除）
      let scanStart = range.startIdx + 1
      while (scanStart <= range.endIdx && context.units[scanStart].heading) scanStart++
      if (bookStart !== null) scanStart = bookStart.scanStart
      let headingSentence: number | null = null
      for (let index = scanStart; index <= range.endIdx; index++) {
        if (context.units[index].heading) {
          headingSentence = index - range.startIdx + 1
          break
        }
      }
      // 强边界可满足性（design D3 补充）：强制收章点（章题行前一句）字数在硬上限内时强边界生效；
      // 区域超硬上限意味着一章物理上收纳不下——强边界让位于字数硬闸门，允许区域内收章，
      // 下一窗口继续该区域（章题行仍归属下一章起点，不会被吞并）
      const chapterStart = context.units[range.startIdx].start
      const forcedEndUnit = headingSentence !== null ? context.units[range.startIdx + headingSentence - 2] : undefined
      const forcedWords = forcedEndUnit !== undefined ? context.prefix[forcedEndUnit.end] - context.prefix[chapterStart] : 0
      const boundaryEnforced = headingSentence !== null && forcedWords <= HARD_MAX_WORDS
      if (headingSentence !== null && boundaryEnforced && endSentence !== headingSentence - 1)
        throw toolFailure(
          "content_rejected",
          "章题强边界：句号 " + headingSentence + " 是章题行，原书自带连续章题时章末句必须为其前一句 " + (headingSentence - 1) + "，收到 " + endSentence + "。",
        )
      const endUnit = context.units[range.startIdx + endSentence - 1]
      if (endUnit.heading)
        throw toolFailure("content_rejected", "章末句不能是章题行：章题行属于下一章。")
      const chapterEnd = endUnit.end
      // 行尾完整行豁免：整行无句末标点的内容（采集广告/联系方式/未完待续等）同样是完整行而非句中，
      // 可作为收章点——行内噪声由 cleaner 清洗移除，不在结构闸门卡死
      const trimmedSlice = context.text.slice(chapterStart, chapterEnd).trimEnd()
      const lastChar = trimmedSlice.at(-1)
      const trimmedEnd = chapterStart + trimmedSlice.length
      const lineFinal = trimmedEnd >= context.text.length || context.text[trimmedEnd] === "\n" || context.text[trimmedEnd] === "\r"
      if (lastChar === undefined || (!SENTENCE_CUT_CHARS.has(lastChar) && !lineFinal))
        throw toolFailure("content_rejected", "章末句硬校验失败：末字符不是句末标点且非行尾完整行，不得在句中收章。")
      const quoteWarning = quoteOpenWarning(context.text, chapterStart, chapterEnd)
      const rawSlice = context.text.slice(chapterStart, chapterEnd)
      const cutOffsets = (args.segments ?? []).map((segment) => context.units[range.startIdx + segment - 1].start - chapterStart)
      const titleBlock = chapterTitleBlock(context, cursor, range.startIdx)
      const excludedRanges = titleBlock.headingUnits.map((unit) => ({ start: unit.start - chapterStart, end: unit.end - chapterStart }))
      const paragraphs = buildParagraphs(rawSlice, cutOffsets, excludedRanges)
      const chapterText = paragraphs.join("\n\n")
      const rawWordCount = countWords(chapterText)
      if (rawWordCount === 0)
        throw toolFailure("content_rejected", "切出的章文本为空，无法组章。")
      // 字数硬闸门（用户要求按单章字数区间限定）：超上限一律重切；低于下限仅在后文充足时拒绝，
      // 临近结尾（后文不足下限）允许小章收尾。拒绝原因反馈给 cutter 重选边界。
      const afterChapter = context.prefix[context.text.length] - context.prefix[chapterEnd]
      if (rawWordCount > HARD_MAX_WORDS)
        throw toolFailure(
          "content_rejected",
          "章字数约 " + rawWordCount + " 超出硬上限 " + HARD_MAX_WORDS + "：请重选更早的章末句（更小的 end_sentence），把超出部分留给下一章。",
        )
      // 原书完整短章豁免：收章点恰为强边界（章题行前一句）时，该区域是原书自带的一章，
      // 短于硬下限也如实收纳（与原书章节完整性一致），不强制并章
      const onForcedBoundary = headingSentence !== null && boundaryEnforced && endSentence === headingSentence - 1
      if (rawWordCount < HARD_MIN_WORDS && afterChapter >= HARD_MIN_WORDS && !onForcedBoundary)
        throw toolFailure(
          "content_rejected",
          "章字数约 " + rawWordCount + " 低于硬下限 " + HARD_MIN_WORDS + " 且后文仍有约 " + afterChapter + " 字：请重选更晚的章末句（更大的 end_sentence）。",
        )
      const softHint =
        rawWordCount < SOFT_MIN_WORDS
          ? "章字数约 " + rawWordCount + "，低于软约束下限 " + SOFT_MIN_WORDS + "：若非临近结尾，请重选边界。"
          : rawWordCount > SOFT_MAX_WORDS
            ? "章字数约 " + rawWordCount + "，超出软约束上限 " + SOFT_MAX_WORDS + "：叙事完整性优先，但优先考虑再拆。"
            : "章字数约 " + rawWordCount + "，在软约束区间内。"
      const startUnit = context.units[range.startIdx]
      const chapterHeadingUnit = titleBlock.chapterHeadingUnit
      const titleHint = chapterHeadingUnit?.headingTitle ?? null
      return {
        title: "import_split_extract",
        output: [
          "已切出章文本：约 " + rawWordCount + " 字、" + paragraphs.length + " 段。",
          softHint,
          ...(quoteWarning !== null ? [quoteWarning] : []),
          ...(startUnit.volumeHeading ? ["本窗口以卷题「" + startUnit.headingTitle + "」开篇：卷由执行器自动创建并归属本章，卷题行不进入章正文。"] : []),
          titleHint !== null
            ? isPureOrdinalHeading(titleHint)
              ? "存档章题（title_hint）：" + titleHint + "（纯序号章题：title 拟 4-12 字名字部分，执行器将按全书连续章序合成「第N章 名字」）。"
              : "存档章题（title_hint）：" + titleHint
            : "本窗口无存档章题，章题由 cutter 拟定（只传 4-12 字名字部分，「第N章」序号与同名编号由执行器统一编排）。",
          "落章参数（import_split_commit 直接使用，逐字照抄不要估算）：novel_id=" + context.novelId + "，window_cursor=" + cursor + "，end_offset=" + chapterEnd + "，raw_word_count=" + rawWordCount + "。",
          "下一步：将章节全文交给 cleaner 单读修复（错字/噪声/段落，保留段落结构），修复后以上述落章参数调用 import_split_commit 落章；commit 校验修复后字数偏差不超过 10%。",
        ].join("\n"),
        metadata: {
          novel_id: context.novelId,
          window_cursor: cursor,
          end_offset: chapterEnd,
          raw_word_count: rawWordCount,
          paragraph_count: paragraphs.length,
          chapter_text: chapterText,
          title_hint: titleHint,
          quote_warning: quoteWarning,
        },
      }
    },
  }),

  import_split_commit: defineTool({
    description:
      "AI 拆章第三步：以 cleaner 修复后的章文本落章（导入语义：draft、初始正文直接计字数，卷题行自动建卷归属），校验字数偏差不超过 10% 与游标一致性，同事务推进拆章游标。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      title: Schema.String.annotate({ description: "章题：存档章题书以存档章题为准；拟题书只传 4-12 字名字部分，「第N章」序号与同名（k）编号由执行器统一编排" }),
      content: Schema.String.annotate({ description: "cleaner 修复后的章正文（保留 extract 返回的段落结构）" }),
      window_cursor: Schema.Number.annotate({ description: "import_split_extract 元数据中的窗口游标" }),
      end_offset: Schema.Number.annotate({ description: "import_split_extract 元数据中的章末偏移" }),
      raw_word_count: Schema.Number.annotate({ description: "import_split_extract 元数据中的原章字数" }),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const cursor = requireInt(args.window_cursor, "window_cursor", 0, context.text.length)
      const endOffset = requireInt(args.end_offset, "end_offset", 1, context.text.length)
      if (endOffset <= cursor)
        throw toolFailure("param_error", "end_offset 必须大于 window_cursor：" + endOffset + " 不大于 " + cursor + "，游标不得倒退。")
      if (context.cursor !== cursor)
        throw toolFailure("gate_blocked", "拆章游标已推进（当前 " + context.cursor + " 不等于窗口 " + cursor + "）：该章可能已落库或窗口过期，请重新执行 import_split_window，不得重复落章。", { code: "cursor_advanced" })
      const slice = context.text.slice(cursor, endOffset)
      const startIdx = context.units.findIndex((unit) => unit.start === cursor)
      const titleBlock = chapterTitleBlock(context, cursor, startIdx)
      const sourceParagraphs = buildParagraphs(
        slice,
        [],
        titleBlock.headingUnits.map((unit) => ({ start: unit.start - cursor, end: unit.end - cursor })),
      )
      const trimmedSlice = slice.trimEnd()
      const lastChar = trimmedSlice.at(-1)
      const trimmedEnd = cursor + trimmedSlice.length
      const lineFinal = trimmedEnd >= context.text.length || context.text[trimmedEnd] === "\n" || context.text[trimmedEnd] === "\r"
      if (lastChar === undefined || (!SENTENCE_CUT_CHARS.has(lastChar) && !lineFinal))
        throw toolFailure("content_rejected", "落章硬校验失败：章末偏移不在句末标点之后且非行尾完整行。")
      const quoteWarning = quoteOpenWarning(context.text, cursor, endOffset)
      const sliceWordCount = countWords(sourceParagraphs.join("\n\n"))
      const rawWordCount = requireInt(args.raw_word_count, "raw_word_count", 1, Number.MAX_SAFE_INTEGER)
      if (rawWordCount !== sliceWordCount)
        throw toolFailure("param_error", "raw_word_count 与存档切片字数不符：应为 " + sliceWordCount + "，收到 " + rawWordCount + "。请使用 import_split_extract 返回的元数据。")
      const title = args.title.trim()
      if (title.length === 0) throw toolFailure("param_error", "章题不能为空。")
      const rawContent = args.content.trim()
      if (rawContent.length === 0) throw toolFailure("param_error", "章正文不能为空。")
      // 段落归一：换行即段落边界（与存档归一约定一致），统一为空行分段，段间空行必须保留
      const cleanedParagraphs = stripCleanerTitleArtifacts(
        rawContent.split(/\n+/).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph.length > 0),
        sourceParagraphs,
      )
      const cleanedWordCount = countWords(cleanedParagraphs.join("\n\n"))
      const deviation = Math.abs(cleanedWordCount - rawWordCount) / rawWordCount
      // 偏差超限保底：多为模型转写长文被提供方截断（隐晦内容过滤），同一转写通道重试必然复现——
      // 按存档原文落章（拆分优先、清洗可后续补做），不再拒绝卡死
      const fallback = deviation > CLEAN_WORD_DEVIATION
      const paragraphs = fallback ? sourceParagraphs : cleanedParagraphs
      const content = paragraphs.join("\n\n")
      const longestParagraph = Math.max(...paragraphs.map((paragraph) => countWords(paragraph)))
      if (!fallback && longestParagraph > MAX_PARAGRAPH_WORDS)
        throw toolFailure(
          "content_rejected",
          "落章段落校验失败：最长段约 " + longestParagraph + " 字超过 " + MAX_PARAGRAPH_WORDS + "。请让 cleaner 按对话轮次与场景转换细分段落（分段不改正文文字）后重新提交。",
        )
      const wordCount = countWords(content)
      const fallbackWarning = fallback
        ? "⚠ 清洗文本偏差 " + (deviation * 100).toFixed(1) + "% 超限（原章约 " + rawWordCount + " 字，转写后约 " + cleanedWordCount + " 字，疑似模型转写长文被截断）：已按存档原文落章保底，本章清洗未完成——请记入进度笔记，后续用整理流程补清洗。"
        : null
      const bookStart = titleBlock.bookStart
      const chapterHeadingUnit = titleBlock.chapterHeadingUnit
      // 治理卷：章起点之前（含起点）最近的卷题行；章不得跨卷题（强边界），故起点前最近卷题即所属卷
      let governingVolumeTitle: string | null = null
      for (const unit of context.units) {
        if (unit.start > cursor) break
        if (unit.volumeHeading) governingVolumeTitle = unit.headingTitle
      }
      // 全书开头元信息并入第一章：标题块含卷题时归属该卷（与快速拆章 preamble 并入首章一致）
      if (governingVolumeTitle === null && bookStart !== null && context.units[bookStart.titleIdx].volumeHeading)
        governingVolumeTitle = context.units[bookStart.titleIdx].headingTitle
      const chapter = withTransaction(getDb(ctx.directory), (tx) => {
        const existing = tx
          .select({ id: ChapterTable.id, order: ChapterTable.order, title: ChapterTable.title })
          .from(ChapterTable)
          .where(eq(ChapterTable.novel_id, context.novelId))
          .all()
        const previous = existing.reduce<{ id: string; order: number; title: string } | null>((max, row) => (row.order > (max?.order ?? 0) ? row : max), null)
        const nextOrder = (previous?.order ?? 0) + 1
        // 数字章序取既有章题最大编号 +1：序章/番外等特殊章题不占号，全书章序连贯
        const nextNumber = existing.reduce((max, row) => Math.max(max, chapterTitleNumber(row.title) ?? 0), 0) + 1
        // 章题统一编排：存档章题取名字按全书章序重排（特殊章题原样）；拟题书由执行器编排序号与同名编号
        const composed =
          chapterHeadingUnit !== undefined
            ? composeFromArchiveHeading(chapterHeadingUnit.headingTitle, title, nextNumber, previous)
            : composeImportTitle(title, nextNumber, previous)
        // 分卷归属：卷题行懒创建（同书同名卷复用），卷前章保持无卷归属
        const volumeId =
          governingVolumeTitle === null
            ? null
            : (tx
                .select({ id: VolumeTable.id })
                .from(VolumeTable)
                .where(and(eq(VolumeTable.novel_id, context.novelId), eq(VolumeTable.title, governingVolumeTitle)))
                .all()[0]?.id ?? createVolumeTx(tx, context.novelId, governingVolumeTitle))
        if (composed.previousTitle !== null && previous !== null)
          tx.update(ChapterTable)
            .set({ title: composed.previousTitle, updated_at: Date.now() })
            .where(eq(ChapterTable.id, previous.id))
            .run()
        const id = createChapterTx(tx, context.novelId, composed.title, nextOrder, volumeId, content)
        tx.update(NovelArchiveTable)
          .set({ split_cursor: endOffset, updated_at: Date.now() })
          .where(eq(NovelArchiveTable.novel_id, context.novelId))
          .run()
        return { id, title: composed.title, renumbered: composed.previousTitle !== null, volumeId, volumeTitle: governingVolumeTitle }
      })
      const [row] = getDb(ctx.directory)
        .select({ order: ChapterTable.order, word_count: ChapterTable.word_count })
        .from(ChapterTable)
        .where(eq(ChapterTable.id, chapter.id))
        .all()
      const remaining = context.prefix[context.text.length] - context.prefix[endOffset]
      return {
        title: "import_split_commit",
        output: [
          "第 " + (row?.order ?? "?") + " 章已创建（draft）：" + chapter.title + "，约 " + wordCount + " 字" +
            (chapter.volumeTitle !== null ? "，归属卷「" + chapter.volumeTitle + "」" : "") + "。" +
            (chapter.renumbered ? "上一章与本章同名，已统一编号为（1）（2）。" : ""),
          "拆章游标推进至 " + endOffset + "，剩余约 " + remaining + " 字" + (remaining === 0 ? "，全书组章完成。" : "。"),
          ...(quoteWarning !== null ? [quoteWarning] : []),
          ...(fallbackWarning !== null ? [fallbackWarning] : []),
        ].join("\n"),
        metadata: {
          novel_id: context.novelId,
          chapter_id: chapter.id,
          volume_id: chapter.volumeId,
          order: row?.order ?? null,
          word_count: wordCount,
          split_cursor: endOffset,
          remaining_word_count: remaining,
          quote_warning: quoteWarning,
          clean_fallback: fallback,
        },
      }
    },
  }),

  repair_split_title_blocks: defineTool({
    description:
      "AI 拆章存量标题清理：默认只预览与当前章题、章序或所属卷明确对应的开头标题残留；confirm=true 才在单事务内归档旧版本并修复正文与字数，歧义内容跳过且原文存档不变。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      confirm: Schema.optional(Schema.Boolean.annotate({ description: "默认 false 只预览；明确确认预览结果后传 true 才修改" })),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const db = getDb(ctx.directory)
      const [novel] = db.select({ split_mode: NovelTable.split_mode }).from(NovelTable).where(eq(NovelTable.id, context.novelId)).all()
      if (novel?.split_mode !== "ai")
        throw toolFailure("param_error", "存量标题清理仅支持 AI 拆章书；快速拆章书不进入该修复流程。")
      if (args.confirm !== true) {
        const plan = withTransaction(db, (tx) => readTitleRepairPlan(tx, context.novelId))
        return titleRepairResult(context.novelId, true, plan)
      }
      const plan = withTransaction(db, (tx) => {
        const current = readTitleRepairPlan(tx, context.novelId)
        const now = Date.now()
        const repairs = current.repairs.map((repair) => {
          const chapter = tx.select({ content: ChapterTable.content, word_count: ChapterTable.word_count }).from(ChapterTable).where(eq(ChapterTable.id, repair.chapter_id)).all()[0]
          if (chapter === undefined) throw new Error("章节 " + repair.chapter_id + " 在清理事务中缺失")
          const version = (tx.select({ version: ChapterVersionTable.version }).from(ChapterVersionTable).where(eq(ChapterVersionTable.chapter_id, repair.chapter_id)).orderBy(desc(ChapterVersionTable.version)).limit(1).all()[0]?.version ?? 0) + 1
          tx.insert(ChapterVersionTable)
            .values({
              id: crypto.randomUUID(),
              chapter_id: repair.chapter_id,
              version,
              content: chapter.content,
              word_count: chapter.word_count,
              created_at: now,
              created_by: "split-title-repair",
            })
            .run()
          tx.update(ChapterTable)
            .set({ content: repair.content, word_count: countWords(repair.content), updated_at: now })
            .where(eq(ChapterTable.id, repair.chapter_id))
            .run()
          return { ...repair, version }
        })
        return { repairs, skipped: current.skipped }
      })
      for (const repair of plan.repairs) await scanReferences(db, context.novelId, "chapter", repair.chapter_id, "content", repair.content)
      return titleRepairResult(context.novelId, false, plan)
    },
  }),

  import_split_finalize: defineTool({
    description:
      "AI 拆章收尾落库：全书组章完成后写入书籍简介与类型分类（覆盖式、幂等），返回全书章数与字数统计供汇总。拆章游标未到全书末尾时拒绝——收尾是落库动作，不能只口头总结。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      synopsis: Schema.String.annotate({ description: "基于成品章内容生成的书籍简介（完整内容，非追加）" }),
      genre: Schema.String.annotate({ description: "书籍类型，必须是：玄幻/都市/仙侠/历史/科幻/悬疑/言情/游戏 之一，依据全书题材判断" }),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const remaining = context.prefix[context.text.length] - context.prefix[context.cursor]
      if (remaining > 0)
        throw toolFailure("gate_blocked", "拆章游标未到全书末尾（剩余约 " + remaining + " 字）：完成全部组章后再调用收尾落库。", { code: "split_not_exhausted" })
      const synopsis = args.synopsis.trim()
      if (synopsis.length === 0) throw toolFailure("param_error", "书籍简介不能为空。请基于成品章内容生成非空简介。")
      const genre = args.genre.trim()
      if (!isNovelGenre(genre))
        throw toolFailure("param_error", "类型「" + genre + "」不合法，必须是：" + NOVEL_GENRES.join("/") + " 之一。请依据全书题材确认类型后重试。")
      const chapters = getDb(ctx.directory)
        .select({ word_count: ChapterTable.word_count })
        .from(ChapterTable)
        .where(eq(ChapterTable.novel_id, context.novelId))
        .all()
      if (chapters.length === 0)
        throw toolFailure("gate_blocked", "尚无已落库章节：完成组章后再收尾。", { code: "no_chapters" })
      getDb(ctx.directory)
        .update(NovelTable)
        .set({ synopsis, genre, updated_at: Date.now() })
        .where(eq(NovelTable.id, context.novelId))
        .run()
      const totalWords = chapters.reduce((total, row) => total + row.word_count, 0)
      return {
        title: "import_split_finalize",
        output: "已落库书籍简介（" + synopsis.length + " 字）与类型「" + genre + "」。全书共 " + chapters.length + " 章、约 " + totalWords + " 字。请继续输出全书汇总（预估/实际章数偏差、修复对照、设定与技法入库清单、失败记录）。",
        metadata: {
          novel_id: context.novelId,
          chapter_count: chapters.length,
          total_word_count: totalWords,
          genre,
          synopsis_length: synopsis.length,
        },
      }
    },
  }),
}
