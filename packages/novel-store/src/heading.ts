/**
 * 卷/章标题行检测原语（narrative-unit-split 任务 2.4 下沉）。
 *
 * 章题模式族识别的单一事实源：server 的导入结构解析（novel-import/structure.ts）
 * 与 plugin 的 AI 组章执行器共用同一实现——执行器以章题行为强边界组窗口，
 * 保证「完整连续章题」判定与快速拆章完全一致。
 */

const CHINESE_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
}
const CHINESE_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

function toHalfWidthDigits(raw: string): string {
  return raw.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
}

/** 解析十百千段的数值（不含万级），如「一百二十三」→ 123、「十」→ 10。 */
function parseSegment(segment: string): number | null {
  let total = 0
  let section = 0
  for (const ch of segment) {
    const digit = CHINESE_DIGITS[ch]
    const unit = CHINESE_UNITS[ch]
    if (digit !== undefined) {
      section = digit
      continue
    }
    if (unit !== undefined) {
      section = (section === 0 ? 1 : section) * unit
      total += section
      section = 0
      continue
    }
    return null
  }
  return total + section
}

/** 阿拉伯（含全角）或中文数字 → 整数；无法解析返回 null。 */
export function parseChapterNumber(raw: string): number | null {
  const text = toHalfWidthDigits(raw)
  if (/^\d+$/.test(text)) return Number.parseInt(text, 10)
  if (!/^[零一二两三四五六七八九十百千万]+$/.test(text)) return null
  const wanIndex = text.indexOf("万")
  if (wanIndex >= 0) {
    const high = parseSegment(text.slice(0, wanIndex))
    const low = parseSegment(text.slice(wanIndex + 1))
    if (high === null || low === null) return null
    return high * 10000 + low
  }
  return parseSegment(text)
}

/** 句读标点：无序列上下文的严格标题判定拒绝含这些字符的行；「：」因常作章题分隔符放行。 */
const PROSE_PUNCTUATION = /[。！？；，、…]/
const HEADING_MAX_LENGTH = 40
/** 序号与标题名字之间的明确分隔：空白或常用标题分隔标点。 */
const ORDINAL_TITLE_SEPARATOR =
  /^(?:第\s*(?:[0-9０-９]+|[零一二两三四五六七八九十百千万]+)\s*[章回节卷部]|卷\s*(?:[0-9０-９]+|[零一二两三四五六七八九十百千万]+)|(?:[Cc]hapter|Volume)\s+[0-9]+)\s*(?:\s|[：:、.．\-—])/
/** 序号内部带空白（「第 11 章」「卷 2」等）：书首无序列参考时的标点章题识别信号。 */
const SPACED_ORDINAL =
  /^(?:第\s+(?:[0-9０-９]+|[零一二两三四五六七八九十百千万]+)\s*[章回节卷部]|第\s*(?:[0-9０-９]+|[零一二两三四五六七八九十百千万]+)\s+[章回节卷部]|卷\s+(?:[0-9０-９]+|[零一二两三四五六七八九十百千万]+)|(?:[Cc]hapter|Volume)\s+[0-9]+)/

const NUMBER_SOURCE = "([0-9０-９]+|[零一二两三四五六七八九十百千万]+)"
const CHAPTER_HEADING = new RegExp(`^第\\s*${NUMBER_SOURCE}\\s*[章回节]\\s*[：:、.．\\-—]?\\s*(.*)$`)
const CHAPTER_HEADING_EN = /^[Cc]hapter\s+([0-9]+)\s*[.、．\-—]?\s*(.*)$/
const VOLUME_HEADING = new RegExp(`^第\\s*${NUMBER_SOURCE}\\s*[卷部]\\s*[：:、.．\\-—]?\\s*(.*)$`)
const VOLUME_HEADING_BARE = new RegExp(`^卷\\s*${NUMBER_SOURCE}\\s*[：:、.．\\-—]?\\s*(.*)$`)
const VOLUME_HEADING_EN = /^Volume\s+([0-9]+)\s*[.、．\-—]?\s*(.*)$/i
/** 裸数字章题行（全角/半角 ≤4 位）：采集文本常见的无「章」字章号，如「１２」。 */
export const BARE_NUMBER_HEADING = /^[0-9０-９]{1,4}$/
const PROLOGUE_HEADING = /^(序章|序言|楔子|前言|引言|序)$/
const EPILOGUE_HEADING = /^(尾声|后记|完结篇)$/
const EXTRA_HEADING = /^番外(?:篇|章|章节)?\s*[：:、.．]?\s*(.*)$/

export type HeadingMatch =
  | { kind: "volume"; number: number | null; title: string }
  | { kind: "chapter"; number: number | null; title: string; special: "prologue" | "epilogue" | "extra" | null }

/** 匹配单行是否为卷/章标题（入参须已 trim）。 */
export function matchHeading(trimmed: string): HeadingMatch | null {
  if (PROLOGUE_HEADING.test(trimmed)) return { kind: "chapter", number: null, title: trimmed, special: "prologue" }
  if (EPILOGUE_HEADING.test(trimmed)) return { kind: "chapter", number: null, title: trimmed, special: "epilogue" }
  const extra = EXTRA_HEADING.exec(trimmed)
  if (extra) return { kind: "chapter", number: null, title: trimmed, special: "extra" }
  const volume = VOLUME_HEADING.exec(trimmed) ?? VOLUME_HEADING_BARE.exec(trimmed) ?? VOLUME_HEADING_EN.exec(trimmed)
  if (volume) {
    return { kind: "volume", number: parseChapterNumber(volume[1] ?? ""), title: trimmed }
  }
  const chapter = CHAPTER_HEADING.exec(trimmed) ?? CHAPTER_HEADING_EN.exec(trimmed)
  if (chapter) {
    return { kind: "chapter", number: parseChapterNumber(chapter[1] ?? ""), title: trimmed, special: null }
  }
  if (BARE_NUMBER_HEADING.test(trimmed)) {
    return { kind: "chapter", number: parseChapterNumber(trimmed), title: trimmed, special: null }
  }
  return null
}

/**
 * 标题候选行：行独占性（去空白 ≤40 字符）+ 模式命中，允许标题名字内含句读标点。
 * 不做序号接续判断；调用方须凭章序、章题元数据等上下文消歧。
 */
export function matchHeadingCandidate(line: string): HeadingMatch | null {
  const trimmed = line.trim()
  if (trimmed.length === 0 || trimmed.length > HEADING_MAX_LENGTH) return null
  return matchHeading(trimmed)
}

/**
 * 序列感知的行级标题判定器：按行在文中的先后顺序逐行传入。
 * 无句读标点的行与 matchHeadingLine 同规则并推进已确认章序/卷序；含句读标点的行
 * 仅当命中卷题或章题模式、序号可解析且章号/卷号接续已确认序号时放行；
 * 尚无已确认序号时允许第 1 章/第 1 卷带标点，以及序号内带空白且序号后有明确
 * 标题分隔（空白或：. 等）的标点章题行（「第 11 章 你好，再见」）作为起始章题——
 * 「第八章 学习资料？视频？」类真题不再被句读排除误杀，而「第3章 他推开门。」这类
 * 存档正文原有行内章号样文本仍按正文处理；其余按正文处理。
 */
export function makeHeadingLineMatcher() {
  let lastChapterNumber: number | null = null
  let lastVolumeNumber: number | null = null
  return (line: string): HeadingMatch | null => {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.length > HEADING_MAX_LENGTH) return null
    const match = matchHeading(trimmed)
    if (match === null) return null
    if (PROSE_PUNCTUATION.test(trimmed)) {
      if (match.number === null) return null
      const last = match.kind === "chapter" ? lastChapterNumber : lastVolumeNumber
      if (last === null) {
        if (match.number !== 1 && !(SPACED_ORDINAL.test(trimmed) && ORDINAL_TITLE_SEPARATOR.test(trimmed))) return null
      } else if (match.number !== last + 1) {
        return null
      }
    }
    if (match.number !== null) {
      if (match.kind === "chapter") lastChapterNumber = match.number
      else lastVolumeNumber = match.number
    }
    return match
  }
}

/** 行独占性校验 + 模式命中：候选行去空白 ≤40 字符、不含句读标点且能命中模式时返回卷/章匹配结果。 */
export function matchHeadingLine(line: string): HeadingMatch | null {
  const trimmed = line.trim()
  if (trimmed.length === 0 || trimmed.length > HEADING_MAX_LENGTH) return null
  if (PROSE_PUNCTUATION.test(trimmed)) return null
  return matchHeading(trimmed)
}

/** 行独占性校验：候选行去空白 ≤40 字符、不含句读标点且能命中模式。 */
export function looksLikeHeadingLine(line: string): boolean {
  return matchHeadingLine(line) !== null
}
