/**
 * AI 拆章执行器工具（narrative-unit-split 任务 2.4，design D3/D4）。
 *
 * 三个确定性工具组成组章流水线：import_split_window 从存档拆章游标组句流窗口
 * （前文衔接 + 编号句流 + 后文缓冲）；cutter（LLM）只输出组章结论；
 * import_split_extract 对结论做硬校验（章题强边界、句末、引号闭合、单调）并按
 * 原段落 + cutter 分段点重排章文本；cleaner 修复后由 import_split_commit 以修复后
 * 文本落章并推进游标。落章走导入语义：createChapterTx（volume_id 非空、无卷题归默认「第一卷」、status
 * draft、初始正文直接计字数），不经 write_chapter 的裸写门禁与审批闸门；游标推进
 * 与建章同一事务，重试不重复组章、失败暂停保留游标。
 */
import { createHash } from "crypto"
import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { Schema } from "effect"
import { and, desc, eq, lt, ne } from "drizzle-orm"
import { countWords } from "@opennovel-ai/schema/schema"
import { buildWordPrefix, findOpenQuotes, QUOTE_MAX_OPEN_CHARS, QUOTE_PAIRS, SENTENCE_CUT_CHARS, splitSentenceSpans, STRAIGHT_QUOTES } from "@opennovel-ai/novel-store/text-split"
import { type HeadingMatch, makeHeadingLineMatcher, matchHeadingCandidate } from "@opennovel-ai/novel-store/heading"
import { parseCharacterAliases, parseCharacterProfile } from "@opennovel-ai/novel-store"
import { CLEAN_MAX_PARAGRAPH_WORDS, CLEAN_WORD_DEVIATION } from "../cleaner-contract.js"
import { chapterMemorySchema, normalizeChapterMemory, persistChapterMemoryTx } from "../chapter-memory.js"
import { scanReferences } from "../state-commit.js"
import { defineTool } from "../../v2/effect/tool.js"
import { toolFailure } from "../../v2/effect/tool-failure.js"
import { BOOK_BASELINE_ENTITY, BOOK_BASELINE_FIELD, ChapterTable, ChapterVersionTable, CharacterTable, RelationshipTable, computeFingerprint, createChapterTx, createVolumeTx, enqueueManualEditSync, getDb, getNovelArchive, getNovelForSession, NovelArchiveTable, NovelSplitDraftTable, NovelTable, type Tx, VolumeTable, withTransaction } from "../session-store.js"
import { chapterTitleNumber, normalizeChapterName, planChapterTitleRepairs, stripCleanerTitleArtifacts } from "./import-split-title.js"
import { isNovelGenre, NOVEL_GENRES } from "./novel.js"
import { projectDirFromCtx, resolveNovelId } from "./shared.js"
import { findCharacterPairCandidates } from "../character-identity.js"

/** 默认句流窗口字数基准：区间组章模式下窗口下限 cap，持久化区间 max 更大时自动扩展。 */
const WINDOW_WORD_CAP = 4500
/** 后文缓冲字数上限：供 cutter 判断边界后情节走向，不属于本章（design D3）。 */
const BUFFER_WORD_CAP = 500

/** 拆章已有角色名册硬上限（import-continuation-consistency D7）：最多 60 人、约 2000 字。 */
const ROSTER_MAX_CHARACTERS = 60
const ROSTER_MAX_CHARS = 2000
const ROSTER_LINE_MAX_CHARS = 180

function clipRosterText(value: string, max: number): string {
  const normalized = value.replace(/\s+/g, " ").trim()
  return normalized.length > max ? normalized.slice(0, max - 1) + "…" : normalized
}

/** 构建拆章角色名册：按建档顺序优先保留早期主角团，单行与总量双重截断，防止长档案挤爆 cleaner 上下文。 */
function buildCharacterRosterText(db: ReturnType<typeof getDb>, novelId: string): string {
  const rows = db
    .select({
      name: CharacterTable.name,
      role: CharacterTable.role,
      description: CharacterTable.description,
      profile: CharacterTable.profile,
    })
    .from(CharacterTable)
    .where(eq(CharacterTable.novel_id, novelId))
    .orderBy(CharacterTable.created_at)
    .all()
  if (rows.length === 0) return ""

  const lines: string[] = []
  let usedChars = 0
  for (const row of rows) {
    if (lines.length >= ROSTER_MAX_CHARACTERS) break
    const aliases = parseCharacterAliases(parseCharacterProfile(row.profile), row.name)
    const role = clipRosterText(row.role, 12)
    const desc = clipRosterText(row.description, 60)
    const aliasText = aliases.length > 0 ? `｜称谓：${clipRosterText(aliases.join("、"), 60)}` : ""
    const rawLine = `- ${clipRosterText(row.name, 20)}${role ? `（${role}）` : ""}：${desc || "（暂无描述）"}${aliasText}`
    const line = rawLine.length > ROSTER_LINE_MAX_CHARS ? rawLine.slice(0, ROSTER_LINE_MAX_CHARS - 1) + "…" : rawLine
    if (usedChars + line.length + 1 > ROSTER_MAX_CHARS) break
    lines.push(line)
    usedChars += line.length + 1
  }
  if (lines.length === 0) return ""
  const omitted = rows.length - lines.length
  const header =
    omitted > 0
      ? `【本书已有角色名册】（全书共 ${rows.length} 人，按建档顺序列出前 ${lines.length} 人；同指人物必须复用正式名，新称谓写入 character.data.aliases，关系与角色状态一律用正式名）`
      : `【本书已有角色名册】（共 ${lines.length} 人；同指人物必须复用正式名，新称谓写入 character.data.aliases，关系与角色状态一律用正式名）`
  return [header, ...lines].join("\n")
}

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
  readonly archive: { readonly word_count: number; readonly archive_text_hash: string | null }
  /** 存档文件 UTF-8 文本的实际 SHA-256（存量书首次读取时懒回填至 archive_text_hash） */
  readonly archiveTextHash: string
  /** 建书时持久化的拆章参数（novel_archives 行，模型不可篡改） */
  readonly forceSplitRange: boolean
  readonly minWords: number
  readonly maxWords: number
  readonly cursor: number
  readonly text: string
  readonly prefix: number[]
  readonly units: SplitUnit[]
}

/** 测试专用事务故障注入点：生产恒为 null，用于验证原子落章任一步失败整体回滚。 */
export const importSplitCommitFault: { current: ((step: "before_volume" | "after_chapter" | "before_draft_settle") => void) | null } = {
  current: null,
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

function usesOriginalChapters(context: SplitContext): boolean {
  return !context.forceSplitRange && context.units.some((unit) => unit.heading && !unit.volumeHeading)
}

/**
 * 窗口范围构建（window 与 extract 共用保证 window_id 一致）：
 * 原书真实章模式按全书下一标题行前扩展（不受默认 cap 截断），区间组章模式 cap 不小于 maxWords。
 */
function locateWindowForPlan(context: SplitContext, startIdx: number): WindowRange {
  const units = context.units
  const prefix = context.prefix
  let endIdx: number
  if (usesOriginalChapters(context)) {
    const titleBlock = chapterTitleBlock(context, context.cursor, startIdx)
    const nextHeadingIdx = units.findIndex((unit, index) => index >= titleBlock.scanStart && unit.heading)
    endIdx = nextHeadingIdx !== -1 ? nextHeadingIdx - 1 : units.length - 1
  } else {
    const cap = Math.max(WINDOW_WORD_CAP, context.maxWords)
    const expandToMax = context.maxWords > WINDOW_WORD_CAP
    endIdx = startIdx
    // 默认窗口不越过 cap 吞入后续单元（保留超大单元警示语义）；maxWords 超默认窗口时扩展至覆盖 maxWords
    while (endIdx + 1 < units.length) {
      const currentWords = prefix[units[endIdx].end] - prefix[units[startIdx].start]
      const nextWords = prefix[units[endIdx + 1].end] - prefix[units[startIdx].start]
      if (expandToMax ? currentWords >= context.maxWords : nextWords > cap) break
      endIdx++
    }
  }
  let bufferEndIdx = endIdx
  while (bufferEndIdx + 1 < units.length && prefix[units[bufferEndIdx + 1].end] - prefix[units[endIdx].end] <= BUFFER_WORD_CAP) bufferEndIdx++
  return { startIdx, endIdx, bufferEndIdx }
}

/** 存档加载：novel 解析 → 存档行 → 文本 → 句流单元与字数前缀表。 */
async function resolveTargetNovelId(novelIdArg: string, directory: string | null | undefined, sessionID?: string): Promise<string> {
  // 目标书解析顺序：显式 novel_id → 会话绑定书籍 → 单书项目兜底。多书项目未传 id 时
  // resolveNovelId 会原样返回空串，旧实现直接拿空串查存档，误报"未找到原文存档"
  // （真实原因是无法确定目标书），必须把不可解析与存档缺失分开报错。
  const trimmed = novelIdArg.trim()
  const bound = trimmed.length === 0 && sessionID !== undefined ? await getNovelForSession(sessionID, directory) : undefined
  const novelId = await resolveNovelId(getDb(directory), trimmed.length > 0 ? trimmed : (bound ?? ""))
  if (novelId.trim().length === 0)
    throw toolFailure("param_error", "未指定 novel_id 且无法自动解析（项目含多本书或会话未绑定书籍）：请显式传入 novel_id（见 import_split_window 输出文本与元数据）。", { code: "novel_unresolved" })
  return novelId
}

async function loadSplitContext(novelIdArg: string, directory: string | null | undefined, sessionID?: string): Promise<SplitContext> {
  const novelId = await resolveTargetNovelId(novelIdArg, directory, sessionID)
  const archive = await getNovelArchive(novelId, directory)
  if (!archive)
    throw toolFailure("not_found", "未找到原文存档（novel_id=" + novelId + "）：AI 拆章仅支持以「AI 拆章」方式导入的书（建书时落档原文）。", { code: "archive_not_found" })
  const absolute = join(projectDirFromCtx(directory), archive.file_path)
  if (!existsSync(absolute))
    throw toolFailure("not_found", "原文存档文件缺失（" + archive.file_path + "）：存档被移动或删除时无法续拆，请重新以 AI 拆章方式导入。", { code: "archive_file_missing" })
  const bytes = readFileSync(absolute)
  const actualHash = createHash("sha256").update(bytes).digest("hex")
  if (archive.archive_text_hash === null) {
    // 存量书 content_hash 记录的是原始导入字节（可能为 GBK/BOM），与落盘 UTF-8 文本不恒等；
    // 首次读取以当前存档文件建立文本哈希基准，不阻断续拆。
    getDb(directory)
      .update(NovelArchiveTable)
      .set({ archive_text_hash: actualHash })
      .where(eq(NovelArchiveTable.novel_id, novelId))
      .run()
  } else if (archive.archive_text_hash !== actualHash) {
    throw toolFailure(
      "state_conflict",
      "原文存档文件已被外部修改（archive_modified：实际文本哈希与存档元数据不符），禁止继续组章；请恢复原存档文件或重新以 AI 拆章方式导入。",
      { code: "archive_modified" },
    )
  }
  const text = bytes.toString("utf8")
  if (archive.split_cursor > text.length)
    throw toolFailure("gate_blocked", "拆章游标超出存档文本长度，存档文件与元数据不一致，无法继续组章。", { code: "archive_cursor_corrupt" })
  return {
    novelId,
    archive: { word_count: archive.word_count, archive_text_hash: archive.archive_text_hash ?? actualHash },
    archiveTextHash: actualHash,
    forceSplitRange: archive.force_split_range === 1,
    minWords: archive.split_min_words,
    maxWords: archive.split_max_words,
    cursor: archive.split_cursor,
    text,
    prefix: buildWordPrefix(text),
    units: buildSentenceUnits(text),
  }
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
  const scanStart = (bookStart !== null ? bookStart.titleIdx : startIdx) + headingUnits.length
  return { bookStart, headingUnits, chapterHeadingUnit, scanStart }
}

interface BoundaryDecisionBase {
  readonly titleBlock: ReturnType<typeof chapterTitleBlock>
  /** 窗口起点是否为本章标题块（false 表示章中起点段） */
  readonly startsAtHeading: boolean
  readonly chapterNameHint: string | null
  readonly requireAiTitle: boolean
  readonly hints: ReadonlyArray<string>
}

type BoundaryDecision =
  | (BoundaryDecisionBase & {
      readonly mode: "forced"
      readonly skipCutter: true
      readonly forcedEndSentence: number
      readonly minWords: null
      readonly maxWords: null
    })
  | (BoundaryDecisionBase & {
      readonly mode: "selectable"
      readonly skipCutter: false
      readonly forcedEndSentence: null
      readonly minWords: number
      readonly maxWords: number
    })

const sha256Hex = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex")

const windowIdOf = (novelId: string, archiveTextHash: string, cursor: number, windowStart: number, windowEnd: number): string =>
  sha256Hex(JSON.stringify([novelId, archiveTextHash, cursor, windowStart, windowEnd]))

/**
 * 共享边界求解器：窗口提示与 extract 校验唯一事实源。
 * 模式由持久化 forceSplitRange 与存档标题决定（原书真实章 forced 跳过 cutter，否则区间组章 selectable）。
 */
function resolveChapterBoundary(context: SplitContext, range: WindowRange): BoundaryDecision {
  const titleBlock = chapterTitleBlock(context, context.cursor, range.startIdx)
  const startsAtHeading = context.units[range.startIdx].heading || titleBlock.bookStart !== null
  const chapterHeadingUnit = titleBlock.chapterHeadingUnit
  const headingMatch = chapterHeadingUnit !== undefined ? matchHeadingCandidate(chapterHeadingUnit.headingTitle) : null
  const isPrologue = headingMatch !== null && headingMatch.kind === "chapter" && headingMatch.special === "prologue"
  const rawNameHint = chapterHeadingUnit !== undefined ? normalizeChapterName(chapterHeadingUnit.headingTitle) : ""
  const chapterNameHint = rawNameHint.length > 0 ? rawNameHint : null

  if (usesOriginalChapters(context)) {
    const windowWordCount = context.prefix[context.units[range.endIdx].end] - context.prefix[context.units[range.startIdx].start]
    return {
      mode: "forced",
      skipCutter: true,
      titleBlock,
      startsAtHeading,
      forcedEndSentence: range.endIdx - range.startIdx + 1,
      minWords: null,
      maxWords: null,
      chapterNameHint: isPrologue ? null : chapterNameHint,
      requireAiTitle: !isPrologue && chapterNameHint === null,
      hints: [
        `原书真实章模式（跳过 cutter 组章器）：章末由系统锁定为下一卷/章题行前一句或全书末尾（区间约 ${windowWordCount} 字），不设字数硬门；无需调用 cutter、无需传 end_sentence。`,
      ],
    }
  }

  const windowLen = range.endIdx - range.startIdx + 1
  const rangeHints = [
    `区间组章模式：硬字数区间 [${context.minWords}, ${context.maxWords}] 字（仅切至全书末尾的末章可低于下限，任何章不得超上限）；请选择 endSentence（1-${windowLen} 的合法句末句号）并给出 4-12 字内容名。`,
    !startsAtHeading
      ? "当前段起点不在本章标题块（区间切分的中段或延续段）：本章 title 请按本段情节拟新名字，勿采用窗口中部出现的后续章题作为标题。"
      : chapterNameHint !== null
        ? `起点原书章题名字参考：「${chapterNameHint}」（落章时执行器自动优先采用原书名字）。`
        : isPrologue
          ? "起点为序章类标题块：落章命名由执行器统一编排。"
          : "起点章题为纯序号或无名：请按本章正文拟 4-12 字内容名。",
  ]
  return {
    mode: "selectable",
    skipCutter: false,
    titleBlock,
    startsAtHeading,
    forcedEndSentence: null,
    minWords: context.minWords,
    maxWords: context.maxWords,
    chapterNameHint,
    requireAiTitle: chapterNameHint === null && !isPrologue,
    hints: rangeHints,
  }
}

/** 章起点之前（含起点）最近的卷题行即所属卷；全书开头元信息并入第一章时取开头标题块卷题。 */
function findGoverningVolumeTitle(context: SplitContext, cursor: number): string | null {
  let governing: string | null = null
  for (const unit of context.units) {
    if (unit.start > cursor) break
    if (unit.volumeHeading) governing = unit.headingTitle
  }
  const bookStart = bookStartTitleBlock(context.units, cursor)
  if (governing === null && bookStart !== null && context.units[bookStart.titleIdx].volumeHeading)
    governing = context.units[bookStart.titleIdx].headingTitle
  return governing
}

/** 名字部分硬校验：剥序号并归一空白后非空（纯序号与占位词拒绝）且不超过 30 字。 */
function requireChapterName(rawTitle: string): string {
  const name = normalizeChapterName(rawTitle)
  const compact = name.replace(/\s+/g, "")
  if (name.length === 0 || compact === "未命名" || compact === "无名")
    throw toolFailure("content_rejected", "本章无可用原书名字或名字无效：请给出 4-12 字贴内容的名字（不带序号，勿用「未命名」占位）。")
  if (name.length > 30)
    throw toolFailure("content_rejected", "章题名字部分约 " + name.length + " 字超过 30 字上限：请压缩为 4-12 字的简洁名字。")
  return name
}

/** 区间内全部标题行相对 baseOffset 的排除范围（extract 与 commit 回退基准共用，保证两侧剔除相同标题行）。 */
function headingExclusionOffsets(units: readonly SplitUnit[], startIdx: number, endIdx: number, baseOffset: number) {
  return units
    .slice(startIdx, endIdx + 1)
    .filter((unit) => unit.heading)
    .map((unit) => ({ start: unit.start - baseOffset, end: unit.end - baseOffset }))
}

/** 唯一落章标题合成：首章序章固定「第000章 序」，其余「第NNN章 名字」三位补零连续序号；有原名用原名，无原名用 AI 名字。 */
function composeSplitTitle(archivedHeadingLine: string | undefined, aiTitle: string, nextNumber: number, isFirstChapter: boolean): string {
  const match = archivedHeadingLine !== undefined ? matchHeadingCandidate(archivedHeadingLine) : null
  if (isFirstChapter && match !== null && match.kind === "chapter" && match.special === "prologue") return "第000章 序"
  const archivedName = archivedHeadingLine !== undefined ? normalizeChapterName(archivedHeadingLine) : ""
  const name = archivedName.length > 0 ? archivedName : requireChapterName(aiTitle)
  return "第" + String(nextNumber).padStart(3, "0") + "章 " + name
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
      "AI 拆章第一步：按建书持久化参数与存档标题决定原书真实章模式（章末系统锁定、skip_cutter=true、直接提取草稿无需 cutter）或区间组章模式（返回句流窗口供 cutter 按 [min,max] 区间选切点，skip_cutter=false）。尾部纯空标题自动推进游标返回 exhausted。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const startIdx = context.units.findIndex((unit) => unit.start >= context.cursor)
      if (startIdx === -1) {
        return {
          title: "import_split_window",
          output: `拆章游标已到全书末尾，组章完成，无剩余窗口。\nexhausted: true\narchive_word_count: ${context.archive.word_count}`,
          metadata: { novel_id: context.novelId, exhausted: true, archive_word_count: context.archive.word_count },
        }
      }
      if (context.units[startIdx].start !== context.cursor)
        throw toolFailure("gate_blocked", "拆章游标与句流单元不对齐（存档文本可能被外部修改），无法继续组章；请重新以 AI 拆章方式导入。", { code: "cursor_misaligned" })
      if (!context.units.slice(startIdx).some((unit) => !unit.heading)) {
        const absorbed: unknown = getDb(ctx.directory)
          .update(NovelArchiveTable)
          .set({ split_cursor: context.text.length, updated_at: Date.now() })
          .where(and(eq(NovelArchiveTable.novel_id, context.novelId), eq(NovelArchiveTable.split_cursor, context.cursor)))
          .run()
        // 条件更新未命中（游标被并发推进）时不得谎报全书耗尽，避免编排方据此 skip 剩余章节
        if (typeof absorbed === "object" && absorbed !== null && "changes" in absorbed && Number(absorbed.changes) !== 1)
          throw toolFailure("gate_blocked", "拆章游标已并发推进，尾部空标题未重复吸收，请重新执行 import_split_window。", { code: "cursor_advanced" })
        return {
          title: "import_split_window",
          output: `游标后仅剩空标题尾，拆章游标已推进至全书末尾。\nexhausted: true\narchive_word_count: ${context.archive.word_count}`,
          metadata: { novel_id: context.novelId, exhausted: true, archive_word_count: context.archive.word_count },
        }
      }
      const range = locateWindowForPlan(context, startIdx)
      const decision = resolveChapterBoundary(context, range)
      const windowId = windowIdOf(
        context.novelId,
        context.archiveTextHash,
        context.cursor,
        context.units[range.startIdx].start,
        context.units[range.endIdx].end,
      )
      const windowWordCount = context.prefix[context.units[range.endIdx].end] - context.prefix[context.units[range.startIdx].start]
      const remaining = context.prefix[context.text.length] - context.prefix[context.units[range.endIdx].end]
      const nextUnit = range.endIdx + 1 < context.units.length ? context.units[range.endIdx + 1] : undefined
      const nextUnitWordCount = nextUnit === undefined ? 0 : context.prefix[nextUnit.end] - context.prefix[nextUnit.start]
      const bookStartHint = decision.titleBlock.bookStart
      if (decision.skipCutter) {
        const quoteDiagnosis = diagnoseQuotes(context.text)
        const chapterHintLine = decision.titleBlock.chapterHeadingUnit?.headingTitle
        return {
          title: "import_split_window",
          output: [
            "boundary_mode: forced（原书真实章模式，跳过 cutter 组章器）",
            ...decision.hints,
            ...decision.titleBlock.headingUnits
              .filter((unit) => unit.volumeHeading)
              .map((unit) => "【卷题】" + unit.headingTitle + "（分卷信号：本章归属该卷，卷题行不进入正文）"),
            ...(bookStartHint !== null
              ? ["全书开头元信息块（句号 1-" + bookStartHint.titleIdx + "）并入第一章：本章章题参考「" + (chapterHintLine ?? context.units[bookStartHint.titleIdx].headingTitle) + "」，标题块行不进入本章正文、不构成内部强边界。"]
              : []),
            decision.chapterNameHint !== null
              ? `原书名字参考：${decision.chapterNameHint}`
              : decision.requireAiTitle
                ? "本章无原书名字：cleaner 需产出 4-12 字 chapter_name 内容名。"
                : "本章标题由执行器统一编排。",
            `本章区间约 ${windowWordCount} 字（句流 ${range.endIdx - range.startIdx + 1} 句，正文不含标题块）。`,
            `window_id=${windowId}`,
            `archive_word_count: ${context.archive.word_count}；remaining_word_count: ${remaining}；exhausted: false`,
            ...(quoteDiagnosis !== null ? ["⚠ " + quoteDiagnosis] : []),
          ].join("\n"),
          metadata: {
            novel_id: context.novelId,
            window_id: windowId,
            boundary_mode: decision.mode,
            skip_cutter: true,
            split_mode_kind: "original_chapter",
            require_ai_title: decision.requireAiTitle,
            chapter_name_hint: decision.chapterNameHint,
            window_cursor: context.cursor,
            sentence_count: range.endIdx - range.startIdx + 1,
            window_word_count: windowWordCount,
            archive_word_count: context.archive.word_count,
            remaining_word_count: remaining,
            exhausted: false,
          },
        }
      }
      const previousChapter = getDb(ctx.directory)
        .select({ order: ChapterTable.order, title: ChapterTable.title })
        .from(ChapterTable)
        .where(eq(ChapterTable.novel_id, context.novelId))
        .all()
        .reduce<{ order: number; title: string } | null>((max, row) => (row.order > (max?.order ?? 0) ? row : max), null)
      const lines: string[] = ["【前文衔接】", recentText(context.text, context.units, startIdx)]
      lines.push("上一章章题：" + (previousChapter === null ? "无（全书第一章）" : previousChapter.title))
      if (bookStartHint !== null)
        lines.push("全书开头元信息块（句号 1-" + bookStartHint.titleIdx + "）并入第一章：本章章题取「" + context.units[bookStartHint.titleIdx].headingTitle + "」，该标题行不构成本章强边界。")
      lines.push(...decision.hints)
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
          : remaining < decision.minWords
            ? "提示：窗口仅约 " + windowWordCount + " 字，低于区间下限 " + decision.minWords + "；后文仅剩约 " + remaining + " 字，可切至全书末尾收尾。"
            : "提示：窗口仅约 " + windowWordCount + " 字，低于区间下限 " + decision.minWords + "；后文仍有约 " + remaining + " 字，请在 [" + decision.minWords + ", " + decision.maxWords + "] 内选切点。",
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
      lines.push("", "窗口句柄 window_id=" + windowId + "（边界模式 " + decision.mode + "；import_split_extract 传此 window_id，无需抄写游标）。")
      lines.push(
        "archive_word_count: " + context.archive.word_count + "；remaining_word_count: " + remaining + "；exhausted: false",
      )
      return {
        title: "import_split_window",
        output: lines.join("\n"),
        metadata: {
          novel_id: context.novelId,
          window_id: windowId,
          boundary_mode: decision.mode,
          skip_cutter: false,
          split_mode_kind: "range",
          require_ai_title: decision.requireAiTitle,
          chapter_name_hint: decision.chapterNameHint,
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
      "AI 拆章第二步：凭 import_split_window 返回的 window_id 生成持久草稿 draft_id。原书真实章模式（skip_cutter=true）由系统锁定章末（无需 end_sentence/segments）；区间组章模式须传 cutter 选择的 end_sentence 与 segments 并按建书区间 [min,max] 硬校验字数。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      window_id: Schema.String.annotate({ description: "import_split_window 返回的窗口句柄" }),
      end_sentence: Schema.optional(Schema.Number.annotate({ description: "selectable 模式必填：章末句号（相对句流窗口，1 起）；forced 模式由系统接管，无需传入" })),
      segments: Schema.optional(Schema.Array(Schema.Number).annotate({ description: "章内新段落起始句号列表（升序，不含 1）" })),
    }),
    execute: async (args, ctx) => {
      const context = await loadSplitContext(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const cursor = context.cursor
      const startIdx = alignedStartIdx(context, cursor)
      const range = locateWindowForPlan(context, startIdx)
      const expectedWindowId = windowIdOf(
        context.novelId,
        context.archiveTextHash,
        cursor,
        context.units[range.startIdx].start,
        context.units[range.endIdx].end,
      )
      if (args.window_id !== expectedWindowId)
        throw toolFailure("gate_blocked", "窗口已过期或不属于当前存档游标（游标已推进或存档已变化）：请重新执行 import_split_window 获取最新窗口。", { code: "window_stale" })

      const decision = resolveChapterBoundary(context, range)
      const windowLen = range.endIdx - range.startIdx + 1
      let endSentence: number
      if (decision.skipCutter) {
        endSentence = decision.forcedEndSentence
      } else {
        if (args.end_sentence === undefined)
          throw toolFailure("param_error", "当前窗口为区间组章模式（需 cutter 选切点），必须传入 end_sentence（1-" + windowLen + "）。")
        endSentence = requireInt(args.end_sentence, "end_sentence", 1, windowLen)
      }
      const segments = args.segments ?? []
      let previousSegment = 0
      for (const segment of segments) {
        const value = requireInt(segment, "segments 项", decision.skipCutter ? 1 : 2, endSentence)
        if (value <= previousSegment)
          throw toolFailure("param_error", "segments 须严格递增：" + value + " 不大于前值 " + previousSegment)
        previousSegment = value
      }

      const endUnit = context.units[range.startIdx + endSentence - 1]
      if (endUnit.heading)
        throw toolFailure("content_rejected", "章末句不能是章题行：章题行属于下一章。")
      const chapterStart = context.units[range.startIdx].start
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
      const endUnitIdx = range.startIdx + endSentence - 1
      const cutOffsets = segments.map((segment) => context.units[range.startIdx + segment - 1].start - chapterStart)
      const titleBlock = decision.titleBlock
      const excludedRanges = headingExclusionOffsets(context.units, range.startIdx, endUnitIdx, chapterStart)
      const paragraphs = buildParagraphs(rawSlice, cutOffsets, excludedRanges)
      const chapterText = paragraphs.join("\n\n")
      const rawWordCount = countWords(chapterText)
      if (rawWordCount === 0)
        throw toolFailure("content_rejected", "切出的章文本为空，无法组章。")
      const afterChapter = context.prefix[context.text.length] - context.prefix[chapterEnd]
      if (!decision.skipCutter) {
        if (rawWordCount > decision.maxWords)
          throw toolFailure(
            "content_rejected",
            "章字数约 " + rawWordCount + " 超出区间上限 " + decision.maxWords + "（区间 [" + decision.minWords + ", " + decision.maxWords + "]）：请重选更早的章末句（更小的 end_sentence）。",
          )
        if (rawWordCount < decision.minWords && afterChapter > 0)
          throw toolFailure(
            "content_rejected",
            "章字数约 " + rawWordCount + " 低于区间下限 " + decision.minWords + " 且非全书末章（后文仍有约 " + afterChapter + " 字）：请重选更晚的章末句或切至全书末尾收尾。",
          )
      }
      const softHint = decision.skipCutter
        ? "原书真实章模式：按原书章题边界收束（不设字数硬门）。"
        : rawWordCount < decision.minWords
          ? "本章字数约 " + rawWordCount + "（末章小尾低于区间下限 " + decision.minWords + " 已豁免）。"
          : "章字数约 " + rawWordCount + "，在区间 [" + decision.minWords + ", " + decision.maxWords + "] 内。"
      const startUnit = context.units[range.startIdx]
      const chapterHeadingUnit = titleBlock.chapterHeadingUnit
      const titleHint = decision.startsAtHeading ? (chapterHeadingUnit?.headingTitle ?? null) : null
      const governingVolumeTitle = findGoverningVolumeTitle(context, cursor)
      const sourceHash = sha256Hex(chapterText)
      const draftId = sha256Hex(
        JSON.stringify([context.novelId, context.archiveTextHash, cursor, chapterEnd, segments, sourceHash]),
      )
      const titleBlockJson = JSON.stringify({
        heading_ranges: titleBlock.headingUnits.map((unit) => ({ start: unit.start, end: unit.end })),
        chapter_heading: titleHint,
        volume_title: governingVolumeTitle,
      })
      const db = getDb(ctx.directory)
      const rosterText = buildCharacterRosterText(db, context.novelId)
      db.insert(NovelSplitDraftTable)
        .values({
          id: draftId,
          novel_id: context.novelId,
          archive_text_hash: context.archiveTextHash,
          window_id: expectedWindowId,
          window_cursor: cursor,
          end_offset: chapterEnd,
          raw_word_count: rawWordCount,
          source_hash: sourceHash,
          segments_json: JSON.stringify(segments),
          title_block_json: titleBlockJson,
          status: "active",
          created_at: Date.now(),
        })
        .onConflictDoNothing()
        .run()

      return {
        title: "import_split_extract",
        output: [
          "已生成组章草稿 draft_id=" + draftId + "（目标书籍 novel_id=" + context.novelId + "）：约 " + rawWordCount + " 字、" + paragraphs.length + " 段（模式 " + (decision.skipCutter ? "原书真实章" : "区间组章") + "）。",
          softHint,
          ...(quoteWarning !== null ? [quoteWarning] : []),
          ...(startUnit.volumeHeading ? ["本窗口以卷题「" + startUnit.headingTitle + "」开篇：卷由执行器自动创建并归属本章，卷题行不进入章正文。"] : []),
          decision.requireAiTitle
            ? "本章无原书名字：cleaner 必须产出 4-12 字贴内容名字作为 chapter_name，commit 的 title 传该 chapter_name。"
            : titleHint !== null
              ? "存档章题（title_hint）：" + titleHint + "（落章时系统优先采用原书名字/序章固定题，commit 的 title 传 cleaner 的 chapter_name 即可）。"
              : "本章标题由执行器按连续数字章序统一编排。",
          "下一步：将章节全文交给 cleaner 单读修复并产出 chapter_name（错字/噪声/段落，保留段落结构），随后以 draft_id、title（cleaner 的 chapter_name）、content 调用 import_split_commit 落章；commit 校验修复后字数偏差不超过 10%，超限自动按存档无标题正文回退并记录待补清洗。",
          ...(rosterText ? [rosterText] : []),
        ].join("\n"),
        metadata: {
          novel_id: context.novelId,
          draft_id: draftId,
          window_id: expectedWindowId,
          boundary_mode: decision.mode,
          skip_cutter: decision.skipCutter,
          require_ai_title: decision.requireAiTitle,
          chapter_name_hint: decision.chapterNameHint,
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
      "AI 拆章第三步：凭 extract 返回的 draft_id 与 cleaner 修复后的章文本落章（导入语义：draft、卷题行自动建卷归属），同事务消费草稿并推进游标；相同草稿与内容精确重试返回原章节。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      draft_id: Schema.String.annotate({ description: "import_split_extract 返回的草稿句柄" }),
      title: Schema.String.annotate({ description: "名字建议：传 cleaner 的 chapter_name；原书有名字时系统强制用原名、序章固定「第000章 序」，补零连续序号由系统统一编排" }),
      content: Schema.String.annotate({ description: "cleaner 修复后的章正文（保留 extract 返回的段落结构）" }),
      chapter_memory: Schema.optional(chapterMemorySchema).annotate({
        description: "cleaner 同次阅读产出的本章派生记忆（摘要/关键事件/主轴/章末角色状态/档案与文风线索），随落章同事务写入",
      }),
    }),
    execute: async (args, ctx) => {
      if (
        Object.prototype.hasOwnProperty.call(args, "window_cursor") ||
        Object.prototype.hasOwnProperty.call(args, "end_offset") ||
        Object.prototype.hasOwnProperty.call(args, "raw_word_count")
      )
        throw toolFailure("param_error", "旧版落章参数已废弃（window_cursor/end_offset/raw_word_count）：请重新取窗并用 draft_id、title、content 调用。")
      const targetNovelId = await resolveTargetNovelId(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const db = getDb(ctx.directory)
      const draft = db.select().from(NovelSplitDraftTable).where(eq(NovelSplitDraftTable.id, args.draft_id)).get()
      if (draft === undefined)
        throw toolFailure("not_found", "未找到组章草稿（draft_id=" + args.draft_id + "）：请重新执行 import_split_window 与 import_split_extract。", { code: "draft_not_found" })
      if (draft.novel_id !== targetNovelId)
        throw toolFailure("param_error", "草稿 " + draft.id + " 不属于当前目标书籍（" + targetNovelId + "），禁止跨书落章。", { code: "cross_novel_draft" })
      const context = await loadSplitContext(targetNovelId, ctx.directory, ctx.sessionID)

      const title = args.title.trim()
      if (title.length === 0) throw toolFailure("param_error", "章题不能为空。")
      const rawContent = args.content.trim()
      if (rawContent.length === 0) throw toolFailure("param_error", "章正文不能为空。")

      const slice = context.text.slice(draft.window_cursor, draft.end_offset)
      const startIdx = context.units.findIndex((unit) => unit.start === draft.window_cursor)
      const endIdx = context.units.findIndex((unit) => unit.end === draft.end_offset)
      const titleBlock = chapterTitleBlock(context, draft.window_cursor, startIdx)
      // 保底回退按原书原始换行分段（不套 cutter segments），与 extract 共用标题排除集，保证无标题且文字/字数一致
      const sourceParagraphs = buildParagraphs(slice, [], headingExclusionOffsets(context.units, startIdx, endIdx, draft.window_cursor))
      const cleanedParagraphs = stripCleanerTitleArtifacts(
        rawContent.split(/\n+/).map((paragraph) => paragraph.trim()).filter((paragraph) => paragraph.length > 0),
        sourceParagraphs,
      )
      const commitRequestHash = sha256Hex(JSON.stringify([title, cleanedParagraphs]))

      // 精确重试优先于游标检查：已消费草稿相同请求直接返回首次章节，不新增任何写入
      if (draft.status === "consumed") {
        if (draft.commit_request_hash !== commitRequestHash || draft.chapter_id === null)
          throw toolFailure("state_conflict", "草稿已消费，且本次章题或正文与首次提交不一致，禁止覆盖首次落章结果。", { code: "draft_conflict" })
        const saved = db.select().from(ChapterTable).where(eq(ChapterTable.id, draft.chapter_id)).get()
        if (saved === undefined)
          throw toolFailure("state_conflict", "草稿已消费但对应章节不存在（可能已被删除），请从当前游标重新取窗。", { code: "draft_chapter_missing" })
        const retryMemory = args.chapter_memory === undefined ? null : normalizeChapterMemory(args.chapter_memory, saved.content)
        if (retryMemory !== null) {
          withTransaction(db, (tx) => {
            persistChapterMemoryTx(tx, {
              novelId: context.novelId,
              chapterId: saved.id,
              chapterOrder: saved.order,
              chapterContent: saved.content,
              memory: retryMemory,
            })
          })
        }
        const remaining = context.prefix[context.text.length] - context.prefix[draft.end_offset]
        return {
          title: "import_split_commit",
          output: "第 " + saved.order + " 章已创建（draft）：" + saved.title + "，约 " + saved.word_count + " 字。拆章游标推进至 " + draft.end_offset + "，剩余约 " + remaining + " 字（精确重试返回原章节）。",
          metadata: {
            novel_id: context.novelId,
            chapter_id: saved.id,
            volume_id: saved.volume_id,
            order: saved.order,
            word_count: saved.word_count,
            split_cursor: context.cursor,
            remaining_word_count: remaining,
            clean_fallback: saved.split_cleaning_pending !== null,
            memory_saved: retryMemory !== null,
            retried: true,
          },
        }
      }
      if (draft.status === "stale")
        throw toolFailure("gate_blocked", "拆章游标已推进，草稿已过期（stale）：请重新执行 import_split_window 从当前游标取窗。", { code: "draft_stale" })
      if (context.archiveTextHash !== draft.archive_text_hash)
        throw toolFailure("state_conflict", "原文存档已变化（archive_modified），草稿失效，请重新取窗。", { code: "archive_modified" })
      if (context.cursor !== draft.window_cursor)
        throw toolFailure("gate_blocked", "拆章游标已推进（当前 " + context.cursor + " 不等于草稿游标 " + draft.window_cursor + "），窗口过期，请重新执行 import_split_window。", { code: "cursor_advanced" })

      const trimmedSlice = slice.trimEnd()
      const lastChar = trimmedSlice.at(-1)
      const trimmedEnd = draft.window_cursor + trimmedSlice.length
      const lineFinal = trimmedEnd >= context.text.length || context.text[trimmedEnd] === "\n" || context.text[trimmedEnd] === "\r"
      if (lastChar === undefined || (!SENTENCE_CUT_CHARS.has(lastChar) && !lineFinal))
        throw toolFailure("content_rejected", "落章硬校验失败：章末偏移不在句末标点之后且非行尾完整行。")
      const quoteWarning = quoteOpenWarning(context.text, draft.window_cursor, draft.end_offset)
      const rawWordCount = draft.raw_word_count
      const cleanedWordCount = countWords(cleanedParagraphs.join("\n\n"))
      const deviation = Math.abs(cleanedWordCount - rawWordCount) / rawWordCount
      const fallback = deviation > CLEAN_WORD_DEVIATION
      const paragraphs = fallback ? sourceParagraphs : cleanedParagraphs
      const content = paragraphs.join("\n\n")
      const longestParagraph = Math.max(...paragraphs.map((paragraph) => countWords(paragraph)))
      if (!fallback && longestParagraph > CLEAN_MAX_PARAGRAPH_WORDS)
        throw toolFailure(
          "content_rejected",
          "落章段落校验失败：最长段约 " + longestParagraph + " 字超过 " + CLEAN_MAX_PARAGRAPH_WORDS + "。请让 cleaner 按对话轮次与场景转换细分段落（分段不改正文文字）后重新提交。",
        )
      const wordCount = countWords(content)
      const now = Date.now()
      const splitCleaningPending = fallback
        ? JSON.stringify({
            reason: "word_deviation",
            raw_word_count: rawWordCount,
            cleaned_word_count: cleanedWordCount,
            fallback_hash: sha256Hex(content),
            created_at: now,
          })
        : null
      const governingVolumeTitle = findGoverningVolumeTitle(context, draft.window_cursor)

      let memorySaved = false
      const chapter = withTransaction(db, (tx) => {
        const lockedDraft = tx.select().from(NovelSplitDraftTable).where(eq(NovelSplitDraftTable.id, draft.id)).get()
        const lockedArchive = tx.select().from(NovelArchiveTable).where(eq(NovelArchiveTable.novel_id, context.novelId)).get()
        if (lockedDraft === undefined || lockedDraft.status !== "active")
          throw toolFailure("state_conflict", "草稿已被并发消费或失效，请重新读取章节状态。", { code: "draft_conflict" })
        if (lockedArchive === undefined || lockedArchive.split_cursor !== draft.window_cursor)
          throw toolFailure("gate_blocked", "拆章游标已推进，草稿过期，请重新执行 import_split_window。", { code: "cursor_advanced" })
        // 带当前游标条件的乐观更新：并发下只有一个提交能推进游标
        const advanced: unknown = tx
          .update(NovelArchiveTable)
          .set({ split_cursor: draft.end_offset, updated_at: now })
          .where(and(eq(NovelArchiveTable.novel_id, context.novelId), eq(NovelArchiveTable.split_cursor, draft.window_cursor)))
          .run()
        // bun/node 双驱动的 run() 返回类型不同；事务内已校验 lockedArchive.split_cursor 且写事务串行化，
        // 驱动暴露 changes 时再做一次乐观锁行数断言。
        if (typeof advanced === "object" && advanced !== null && "changes" in advanced && Number(advanced.changes) !== 1)
          throw toolFailure("gate_blocked", "拆章游标并发冲突，请重新执行 import_split_window。", { code: "cursor_advanced" })

        importSplitCommitFault.current?.("before_volume")
        const existing = tx
          .select({ id: ChapterTable.id, order: ChapterTable.order, title: ChapterTable.title })
          .from(ChapterTable)
          .where(eq(ChapterTable.novel_id, context.novelId))
          .all()
        const nextOrder = existing.reduce((max, row) => Math.max(max, row.order), 0) + 1
        const nextNumber = existing.reduce((max, row) => Math.max(max, chapterTitleNumber(row.title) ?? 0), 0) + 1
        const chapterHeadingUnit = titleBlock.chapterHeadingUnit
        const finalTitle = composeSplitTitle(chapterHeadingUnit?.headingTitle, title, nextNumber, existing.length === 0)
        const effectiveVolumeTitle = governingVolumeTitle !== null && governingVolumeTitle.trim().length > 0 ? governingVolumeTitle : "第一卷"
        const volumeId =
          tx
            .select({ id: VolumeTable.id })
            .from(VolumeTable)
            .where(and(eq(VolumeTable.novel_id, context.novelId), eq(VolumeTable.title, effectiveVolumeTitle)))
            .all()[0]?.id ?? createVolumeTx(tx, context.novelId, effectiveVolumeTitle)
        const id = createChapterTx(tx, context.novelId, finalTitle, nextOrder, volumeId, content, splitCleaningPending)
        const memory = args.chapter_memory === undefined ? null : normalizeChapterMemory(args.chapter_memory, content)
        if (memory !== null) {
          persistChapterMemoryTx(tx, {
            novelId: context.novelId,
            chapterId: id,
            chapterOrder: nextOrder,
            chapterContent: content,
            memory,
          })
          memorySaved = true
        }
        importSplitCommitFault.current?.("after_chapter")
        importSplitCommitFault.current?.("before_draft_settle")
        tx.update(NovelSplitDraftTable)
          .set({ status: "consumed", chapter_id: id, commit_request_hash: commitRequestHash, settled_at: now })
          .where(and(eq(NovelSplitDraftTable.id, draft.id), eq(NovelSplitDraftTable.status, "active")))
          .run()
        // 游标推进后，同书早于新游标的未消费活动草稿全部标记过期（保留窄元数据供审计）
        tx.update(NovelSplitDraftTable)
          .set({ status: "stale", settled_at: now })
          .where(
            and(
              eq(NovelSplitDraftTable.novel_id, context.novelId),
              eq(NovelSplitDraftTable.status, "active"),
              lt(NovelSplitDraftTable.window_cursor, draft.end_offset),
            ),
          )
          .run()
        return { id, title: finalTitle, volumeId, volumeTitle: effectiveVolumeTitle }
      })
      await scanReferences(db, context.novelId, "chapter", chapter.id, "content", content)
      const [row] = db
        .select({ order: ChapterTable.order, word_count: ChapterTable.word_count })
        .from(ChapterTable)
        .where(eq(ChapterTable.id, chapter.id))
        .all()
      const remaining = context.prefix[context.text.length] - context.prefix[draft.end_offset]
      const fallbackWarning = fallback
        ? "⚠ 清洗文本偏差 " + (deviation * 100).toFixed(1) + "% 超限（原章约 " + rawWordCount + " 字，转写后约 " + cleanedWordCount + " 字，疑似模型转写长文被截断）：已按存档原文落章保底，本章已持久标记待补清洗（split_cleaning_pending），后续用 update_chapter(resolve_split_cleaning=true) 补清洗，MUST NOT 反复重试转写。"
        : null
      return {
        title: "import_split_commit",
        output: [
          "第 " + (row?.order ?? "?") + " 章已创建（draft）：" + chapter.title + "，约 " + wordCount + " 字，归属卷「" + chapter.volumeTitle + "」。",
          "拆章游标推进至 " + draft.end_offset + "，剩余约 " + remaining + " 字" + (remaining === 0 ? "，全书组章完成。" : "。"),
          ...(quoteWarning !== null ? [quoteWarning] : []),
          ...(fallbackWarning !== null ? [fallbackWarning] : []),
        ].join("\n"),
        metadata: {
          novel_id: context.novelId,
          chapter_id: chapter.id,
          volume_id: chapter.volumeId,
          order: row?.order ?? null,
          word_count: wordCount,
          split_cursor: draft.end_offset,
          remaining_word_count: remaining,
          quote_warning: quoteWarning,
          clean_fallback: fallback,
          split_cleaning_pending: splitCleaningPending !== null,
          memory_saved: memorySaved,
          retried: false,
        },
      }
    },
  }),

  save_chapter_memory: defineTool({
    description:
      "保存已存在章节的单章派生记忆（章节摘要、关键事件、结构化主轴、章末角色状态与角色/文风线索）。供快速拆章 AI 整理或拆章补建在单章阅读后调用；直接写入派生数据，不走设定审阅收件箱，重复调用按章幂等覆盖。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
      chapter_id: Schema.String.annotate({ description: "目标章节 ID" }),
      memory: chapterMemorySchema,
    }),
    execute: async (args, ctx) => {
      const novelId = await resolveTargetNovelId(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const db = getDb(ctx.directory)
      const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, args.chapter_id)).get()
      if (chapter === undefined || chapter.novel_id !== novelId)
        throw toolFailure("not_found", "章节不存在或不属于当前书籍：" + args.chapter_id, { code: "chapter_not_found" })
      const memory = normalizeChapterMemory(args.memory, chapter.content)
      if (memory === null)
        throw toolFailure("param_error", "派生记忆摘要不能为空（summary 需为 1-300 字非空文本）。")
      const result = withTransaction(db, (tx) =>
        persistChapterMemoryTx(tx, {
          novelId,
          chapterId: chapter.id,
          chapterOrder: chapter.order,
          chapterContent: chapter.content,
          memory,
        }),
      )
      return {
        title: "save_chapter_memory",
        output:
          "第 " + chapter.order + " 章派生记忆已保存：主轴 " + result.spineCount + " 条，角色状态 " + result.stateCount + " 条。",
        metadata: {
          novel_id: novelId,
          chapter_id: chapter.id,
          spine_count: result.spineCount,
          state_count: result.stateCount,
        },
      }
    },
  }),


  distill_continuation_baseline: defineTool({
    description:
      "触发全书续写基线蒸馏（导入拆章/整理收尾或存量书补建时调用）：后台异步从全书摘要与代表章节抽样中生成风格指南、原文文风锚点、主要角色五维档案与代表台词、末章角色状态；若本书存在未重判的 adult 技法将一并重判内容性质。只补空缺与未被人工修改的 AI 规则，不覆盖人工设定。",
    args: Schema.Struct({
      novel_id: Schema.optional(Schema.String.annotate({ description: "小说 ID；绑定会话可不传，单书自动解析" })),
    }),
    execute: async (args, ctx) => {
      const novelId = await resolveTargetNovelId(args.novel_id ?? "", ctx.directory, ctx.sessionID)
      const db = getDb(ctx.directory)
      const chapters = db
        .select({ id: ChapterTable.id, updated_at: ChapterTable.updated_at, word_count: ChapterTable.word_count })
        .from(ChapterTable)
        .where(and(eq(ChapterTable.novel_id, novelId), ne(ChapterTable.content, "")))
        .all()
      if (chapters.length === 0)
        throw toolFailure("gate_blocked", "本书尚无正文章节，无法蒸馏续写基线。", { code: "no_content_chapters" })
      const fingerprint = computeFingerprint(chapters.map((c) => c.id + ":" + c.updated_at + ":" + c.word_count).join("|"))
      const result = await enqueueManualEditSync(
        {
          novelId,
          entity: BOOK_BASELINE_ENTITY,
          entityId: novelId,
          field: BOOK_BASELINE_FIELD,
          category: "creative_fact",
          sourceFingerprint: fingerprint,
          source: "manual",
        },
        ctx.directory,
      )
      return {
        title: "distill_continuation_baseline",
        output: result.queued
          ? "全书续写基线蒸馏已加入后台同步队列（" + chapters.length + " 个正文章节）：将生成风格指南、原文文风锚点、主要角色五维档案与代表台词、末章角色状态，并重判误标 adult 的通用技法。可在工作台升级/同步进度中查看，人工已修改字段不会被覆盖。"
          : "相同内容版本的续写基线蒸馏已在队列中，无需重复入队。",
        metadata: {
          novel_id: novelId,
          chapter_count: chapters.length,
          queued: result.queued,
          deduped: result.deduped,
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
      const db = getDb(ctx.directory)
      const characters = db
        .select({ id: CharacterTable.id, name: CharacterTable.name, role: CharacterTable.role, description: CharacterTable.description, profile: CharacterTable.profile })
        .from(CharacterTable)
        .where(eq(CharacterTable.novel_id, context.novelId))
        .all()
      const relationships = db
        .select({ charAId: RelationshipTable.char_a_id, charBId: RelationshipTable.char_b_id, type: RelationshipTable.type })
        .from(RelationshipTable)
        .where(eq(RelationshipTable.novel_id, context.novelId))
        .all()
      const identityCandidates = findCharacterPairCandidates(characters, relationships)
      const identitySection = identityCandidates.length > 0
        ? "\n【角色同指候选】（仅报告，不自动合并；确认同指后用 deduplicate_characters(keep_id=?, merge_ids=[...], aliases=\"...\") 合并）：\n" +
          identityCandidates.map((c) => `- 「${c.name}」(${c.id.slice(0, 8)}, ${c.role || "无定位"}) 与「${c.other_name}」(${c.other_id.slice(0, 8)}, ${c.other_role || "无定位"})：${c.reason}`).join("\n")
        : ""
      return {
        title: "import_split_finalize",
        output: "已落库书籍简介（" + synopsis.length + " 字）与类型「" + genre + "」。全书共 " + chapters.length + " 章、约 " + totalWords + " 字。请继续输出全书汇总（预估/实际章数偏差、修复对照、设定与技法入库清单、失败记录" + (identityCandidates.length > 0 ? "、角色同指候选 " + identityCandidates.length + " 组（请提示用户确认合并，不自动合并）" : "") + "）。" + identitySection,
        metadata: {
          novel_id: context.novelId,
          chapter_count: chapters.length,
          total_word_count: totalWords,
          genre,
          synopsis_length: synopsis.length,
          identity_candidates: identityCandidates.length,
        },
      }
    },
  }),
}
