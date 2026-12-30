/**
 * AI 拆章标题与正文边界原语。
 *
 * 新管线以无标题存档正文为基准识别 cleaner 补写内容；存量修复只接受与当前
 * 章/卷元数据明确对应的开头残留，无法证明归属时保留并报告。
 */
import {
  BARE_NUMBER_HEADING,
  matchHeadingCandidate,
  matchHeadingLine,
  parseChapterNumber,
} from "@opennovel-ai/novel-store/heading"

const TITLE_ORDINAL_PREFIX = /^\s*第\s*[0-9０-９一二三四五六七八九十百千]+\s*[章回节卷部]\s*[：:、.．\-—·\s]*/
const SPLIT_ORDINAL_PREFIX = /^(?:第\s*[0-9０-９零一二两三四五六七八九十百千万]+\s*[章回节卷部]|[Cc]hapter\s*[0-9０-９]+|[0-9０-９]+|[零一二两三四五六七八九十百千万]+)(?:\s*[：:、.．\-—·]\s*|\s+|$)/
export const TITLE_SELF_NUMBER = /[（(]\s*(\d+)\s*[）)]\s*$/
const CHAPTER_INLINE_PREFIX = /^第\s*([0-9０-９一二两三四五六七八九十百千万]+)\s*章(?:\s+|$)/

/** 剥离章题的序号前缀与同名编号，取名字部分；裸数字行整体视为序号。 */
export function parseChapterName(title: string): string {
  const trimmed = title.trim()
  if (BARE_NUMBER_HEADING.test(trimmed)) return ""
  return trimmed.replace(TITLE_ORDINAL_PREFIX, "").replace(TITLE_SELF_NUMBER, "").trim()
}

/** 拆章名字部分清洗：剥第N章/Chapter N/数字/中文数字序号前缀与尾编号、折叠内嵌空白；纯序号或纯空白得空串。 */
export function normalizeChapterName(value: string): string {
  return value
    .trim()
    .replace(SPLIT_ORDINAL_PREFIX, "")
    .replace(TITLE_SELF_NUMBER, "")
    .replace(/\s+/g, " ")
    .trim()
}

/** 数字章序：特殊章题无编号时返回 null。 */
export function chapterTitleNumber(title: string): number | null {
  const match = /^第\s*([0-9０-９零一二两三四五六七八九十百千万]+)\s*章/.exec(title.trim())
  return match === null ? null : parseChapterNumber(match[1] ?? "")
}

function chapterInlinePrefix(text: string) {
  const match = CHAPTER_INLINE_PREFIX.exec(text)
  if (match === null) return null
  return { text: match[0], number: parseChapterNumber(match[1] ?? "") }
}

/** 移除 cleaner 在开头新增的标题；原存档首段已有的章号样文本不参与剥离。 */
export function stripCleanerTitleArtifacts(
  paragraphs: readonly string[],
  sourceParagraphs: readonly string[],
): string[] {
  const result = [...paragraphs]
  const sourceFirst = sourceParagraphs[0] ?? ""
  const sourcePrefix = chapterInlinePrefix(sourceFirst)
  const sourceBody = sourcePrefix === null ? sourceFirst : sourceFirst.slice(sourcePrefix.text.length).trimStart()
  while (result.length > 0) {
    const first = result[0]
    if (first === sourceFirst) break
    if (matchHeadingCandidate(first) !== null) {
      if (matchHeadingLine(first) !== null) {
        result.shift()
        continue
      }
      // 含标点的候选可能是 cleaner 给原正文补上的行内章号前缀（如「第1章 他推开门。」），
      // 去掉前缀后与原正文一致时不能整段删除。
      const prefix = chapterInlinePrefix(first)
      const inlineBody = prefix === null ? null : first.slice(prefix.text.length).trimStart()
      const sourceText = sourceFirst.trim()
      const sourceTextBody = sourceBody.trim()
      const preservesSource =
        inlineBody !== null &&
        (inlineBody === sourceText ||
          inlineBody === sourceTextBody ||
          (inlineBody.length > 0 && (sourceText.startsWith(inlineBody) || sourceTextBody.startsWith(inlineBody))))
      if (!preservesSource) {
        result.shift()
        continue
      }
    }
    const prefix = chapterInlinePrefix(first)
    if (prefix === null || sourcePrefix?.number === prefix.number) break
    const remaining = first.slice(prefix.text.length).trimStart()
    if (remaining.length === 0) {
      result.shift()
      continue
    }
    result[0] = remaining
    break
  }
  return result
}

export interface StoredTitleChapter {
  readonly id: string
  readonly order: number
  readonly title: string
  readonly content: string
  readonly volume_id: string | null
}

export interface StoredTitleRepair {
  readonly chapter_id: string
  readonly order: number
  readonly title: string
  readonly content: string
  readonly removed: readonly string[]
  readonly version: number | null
}

interface StoredTitlePlan {
  readonly repairs: readonly StoredTitleRepair[]
  readonly skipped: readonly {
    readonly chapter_id: string
    readonly order: number
    readonly title: string
    readonly reason: string
  }[]
}

/** 为整本书生成保守修复计划；调用方可在预览和确认事务中复用同一纯函数。 */
export function planChapterTitleRepairs(
  chapters: readonly StoredTitleChapter[],
  volumes: readonly { readonly id: string; readonly title: string }[],
): StoredTitlePlan {
  const volumeTitles = new Map(volumes.map((volume) => [volume.id, volume.title]))
  const repairs: StoredTitleRepair[] = []
  const skipped: { chapter_id: string; order: number; title: string; reason: string }[] = []
  for (const chapter of chapters) {
    const paragraphs = chapter.content
      .split(/\n+/)
      .map((paragraph) => paragraph.trim())
      .filter((paragraph) => paragraph.length > 0)
    const result = [...paragraphs]
    const removed: string[] = []
    const currentName = parseChapterName(chapter.title)
    const currentNumber = chapterTitleNumber(chapter.title)
    const volumeTitle = chapter.volume_id === null ? null : (volumeTitles.get(chapter.volume_id) ?? null)
    let skipReason: string | null = null
    while (result.length > 0) {
      const first = result[0]
      const heading = matchHeadingCandidate(first)
      if (heading?.kind === "volume") {
        if (volumeTitle !== null && first === volumeTitle) {
          removed.push(first)
          result.shift()
          continue
        }
        skipReason = "开头卷题与当前分卷元数据不对应"
        break
      }
      if (heading?.kind === "chapter") {
        const name = parseChapterName(first)
        const matchesName = name.length > 0 && name === currentName
        const matchesPureOrdinal = name.length === 0 && heading.number !== null && heading.number === currentNumber
        if (matchesName || matchesPureOrdinal || first === chapter.title) {
          removed.push(first)
          result.shift()
          continue
        }
        // 无标点章题维持原有保守跳过；含标点候选可能只是正文行的行内章号前缀（如「第3章 他翻开书。」），
        // 继续走下方前缀匹配，避免把本可由前缀规则修复的正文误判为不一致标题。
        if (matchHeadingLine(first) !== null) {
          skipReason = "开头章题与当前章题或章序不对应"
          break
        }
      }
      const prefix = chapterInlinePrefix(first)
      if (prefix !== null) {
        if (currentNumber !== null && prefix.number === currentNumber) {
          removed.push(prefix.text.trim())
          const remaining = first.slice(prefix.text.length).trimStart()
          if (remaining.length === 0) {
            result.shift()
            continue
          }
          result[0] = remaining
          continue
        }
        skipReason = "开头行内章号与当前章序不对应"
        break
      }
      if (heading?.kind === "chapter") {
        skipReason = "开头章题与当前章题或章序不对应"
        break
      }
      break
    }
    if (removed.length > 0) {
      repairs.push({
        chapter_id: chapter.id,
        order: chapter.order,
        title: chapter.title,
        content: result.join("\n\n"),
        removed,
        version: null,
      })
      continue
    }
    if (skipReason !== null)
      skipped.push({ chapter_id: chapter.id, order: chapter.order, title: chapter.title, reason: skipReason })
  }
  return { repairs, skipped }
}
