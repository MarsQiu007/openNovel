/**
 * 层级预算模块 — P0-P6 分层 token 预算裁剪
 *
 * 确保分层上下文不超过 12K tokens，章纲额外保留 1.5K。
 * 预算分配：P0 1K + P1 1.5K + P2 2K + P3 2K + P4 1K + P5 2K + P6 2.5K = 12K
 *
 * 导出：
 * - applyBudget(packet) — 对快照应用预算裁剪，返回裁剪后的 ContextPacket
 */

import { STYLE_ANCHOR_HEADER, styleAnchorLine } from "./context.js"
import type {
  ContextPacket,
  ActiveCharacter,
  ChapterSummaryItem,
  SegmentSummaryItem,
  PlotThreadSummary,
  ForeshadowingSummary,
  StyleGuideInfo,
  WorldEntrySummary,
  WorldEntryIndexItem,
  RelationshipSummary,
  VolumeListItem,
  RecalledHistoryItem,
} from "./context.js"
import type { ProtectedRelationship } from "./relationship-context.js"
import { recordMetricsBatch } from "./evaluate/metrics.js"

// ─── Token 估算工具 ───

/** 估算字符串的 token 数量（1 token ≈ 1.5 中文字符） */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 1.5)
}

/** 估算活跃角色对象的 token 数量（含档案字段，character-profile） */
function charTokens(char: ActiveCharacter): number {
  const profile = char.profile
  const profileText = profile
    ? [
        profile.appearance,
        profile.speech,
        profile.tone,
        profile.personality,
        profile.mannerism,
        ...Object.values(profile.extensions ?? {}),
      ]
        .filter((v): v is string => typeof v === "string")
        .join("")
    : ""
  const aliasesText = (char.aliases ?? []).join("")
  return estimateTokens(
    char.name + char.role + char.description + char.location + char.mood + char.summary + profileText + aliasesText,
  )
}

/** 估算章节摘要的 token 数量 */
function chapterTokens(ch: ChapterSummaryItem): number {
  return estimateTokens(ch.chapterTitle + ch.summary + ch.keyEvents.join(""))
}

/** 估算段摘要的 token 数量 */
function segmentTokens(s: SegmentSummaryItem): number {
  return estimateTokens(s.summary)
}

/** 估算剧情线索的 token 数量 */
function threadTokens(t: PlotThreadSummary): number {
  return estimateTokens(t.title + t.status + t.priority + t.description)
}

/** 估算伏笔的 token 数量 */
function foreshadowTokens(f: ForeshadowingSummary): number {
  return estimateTokens(f.content + f.state + (f.plantedChapterId ?? ""))
}

/** 估算风格指南固定行（基调/视角/时态）的 token 数量（与快照渲染口径一致） */
function styleGuideFixedTokens(sg: StyleGuideInfo): number {
  return estimateTokens(`风格：基调=${sg.tone ?? "无"} 视角=${sg.pov ?? "无"} 时态=${sg.tense ?? "无"}`)
}

/** 估算单条风格规则行的 token 数量 */
function styleRuleTokens(key: string, value: string): number {
  return estimateTokens(`- ${key}: ${value}`)
}

/** 估算文风锚点段（表头 + 逐条渲染行）的 token 数量 */
function styleAnchorTokens(anchors: NonNullable<StyleGuideInfo["anchors"]>): number {
  if (anchors.length === 0) return 0
  return estimateTokens(STYLE_ANCHOR_HEADER) + anchors.reduce((sum, anchor) => sum + estimateTokens(styleAnchorLine(anchor)), 0)
}

/** 估算世界观条目的 token 数量 */
function worldEntryTokens(w: WorldEntrySummary): number {
  return estimateTokens(w.category + w.title + w.content)
}

/** 估算召回历史条目的 token 数量 */
function recalledTokens(r: RecalledHistoryItem): number {
  return estimateTokens(r.chapterTitle + r.summary + r.keyEvents.join(""))
}

/** 估算世界观导览条目的 token 数量 */
function worldEntryIndexTokens(item: WorldEntryIndexItem): number {
  return estimateTokens(item.category + item.title)
}

/** 估算关系条目的 token 数量 */
function relationshipTokens(r: RelationshipSummary): number {
  return estimateTokens(r.type + r.description + r.charAName + r.charBName)
}

/** 估算受保护关系条目的 token 数量，包含方向化文本和称谓绑定 */
function protectedRelationshipTokens(r: ProtectedRelationship): number {
  const bindings = r.kinshipBindings.map((b) => b.term + b.characterName).join("")
  const unresolved = r.unresolvedKinshipTerms.join("")
  return estimateTokens(r.type + r.description + r.charAName + r.charBName + (r.directionText ?? "") + bindings + unresolved)
}

/** 估算卷纲条目的 token 数量 */
function volumeTokens(v: VolumeListItem): number {
  return estimateTokens(v.title + v.summary)
}

/**
 * 截断数组，保留前面的条目，确保总 token 数不超过预算
 *
 * @param items 条目数组
 * @param tokenFn 估算单条目 token 数的函数
 * @param budget token 预算上限
 * @returns 截断后的数组（保留前面条目）
 */
function truncateArray<T>(items: T[], tokenFn: (item: T) => number, budget: number): T[] {
  let total = 0
  const result: T[] = []
  for (const item of items) {
    const tokens = tokenFn(item)
    if (total + tokens > budget) break
    total += tokens
    result.push(item)
  }
  return result
}

/** 将任意长文本裁到给定 token 预算内，优先在换行处断开并保留截断标记。 */
function truncateText(text: string, budget: number): string {
  if (estimateTokens(text) <= budget) return text
  const marker = "\n…（内容过长已截断）"
  const maxChars = Math.max(0, Math.floor(budget * 1.5) - marker.length)
  const head = text.slice(0, maxChars)
  const lineBreak = head.lastIndexOf("\n")
  return (lineBreak > maxChars * 0.6 ? head.slice(0, lineBreak) : head) + marker
}

// ─── 各层预算裁剪 ───

/**
 * 故事主轴预算裁剪：不超过 500 token（约 750 字符），超出时从最早条目截断。
 */
function applyStorySpineBudget(packet: ContextPacket): void {
  const SPINE_BUDGET_CHARS = 750 // 500 tokens ≈ 750 字符
  if (!packet.storySpine) return
  if (packet.storySpine.length <= SPINE_BUDGET_CHARS) return
  // 从最早条目开始丢弃：按行分割，保留后面的行
  const lines = packet.storySpine.split("\n")
  let kept: string[] = []
  let total = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (total + lines[i].length > SPINE_BUDGET_CHARS) break
    total += lines[i].length
    kept.unshift(lines[i])
  }
  packet.storySpine = kept.join("\n")
}

/**
 * P0 预算裁剪：裁剪 synopsis 确保不超过 1K tokens
 *
 * P0 字段：novelTitle, genre, synopsis
 * 策略：保留 novelTitle 和 genre（固定且较小），截断 synopsis
 */
function applyP0Budget(packet: ContextPacket): void {
  const P0_BUDGET_CHARS = 1500 // 1K tokens ≈ 1500 字符
  const fixed = packet.novelTitle + packet.genre
  const remaining = P0_BUDGET_CHARS - fixed.length
  if (remaining <= 0) {
    packet.synopsis = ""
    return
  }
  if (packet.synopsis.length > remaining) {
    packet.synopsis = packet.synopsis.slice(0, remaining)
  }
}

/**
 * P1 预算裁剪：截断活跃角色数组，确保不超过 1.5K tokens
 *
 * P1 字段：activeCharacters
 * 策略：保留前面的角色（最重要的），丢弃后面的
 */
function applyP1Budget(packet: ContextPacket): void {
  const P1_BUDGET = 1500 // 1.5K tokens
  packet.activeCharacters = truncateArray(packet.activeCharacters, charTokens, P1_BUDGET)
}

/**
 * P2 预算裁剪：最近章节摘要 > 卷摘要 > 段摘要，确保不超过 2K tokens
 *
 * P2 字段：volumeSummary, recentChapterSummaries, segmentSummaries
 * 策略：最近章节摘要对连续性最关键，先保留最新的一章，再保留更早的；
 * 卷摘要只使用剩余额度并允许截断（此前可无上限吞掉整个 P2 预算）；
 * 段摘要（中景记忆）用剩余预算保留最新的段，丢弃最旧的段。
 */
function applyP2Budget(packet: ContextPacket): void {
  const P2_BUDGET = 2000 // 2K tokens
  // 调用方按章节升序传入；先保留最新的章，再恢复为渲染需要的升序。
  const newestFirst = [...packet.recentChapterSummaries].sort((a, b) => b.chapterOrder - a.chapterOrder)
  const keptRecent = truncateArray(newestFirst, chapterTokens, P2_BUDGET)
  packet.recentChapterSummaries = keptRecent.sort((a, b) => a.chapterOrder - b.chapterOrder)
  const recentUsed = keptRecent.reduce((sum, ch) => sum + chapterTokens(ch), 0)
  const afterRecent = P2_BUDGET - recentUsed
  const volumeTokens = packet.volumeSummary ? estimateTokens(packet.volumeSummary) : 0
  if (packet.volumeSummary) {
    packet.volumeSummary =
      volumeTokens <= afterRecent ? packet.volumeSummary : afterRecent > 0 ? truncateText(packet.volumeSummary, afterRecent) : null
  }
  const volumeUsed = packet.volumeSummary ? estimateTokens(packet.volumeSummary) : 0
  const remaining = afterRecent - volumeUsed
  if (remaining <= 0) {
    packet.segmentSummaries = []
    return
  }
  // 段摘要按时间升序存储；反转为最新优先裁剪，截断后恢复升序
  packet.segmentSummaries = truncateArray([...packet.segmentSummaries].reverse(), segmentTokens, remaining).reverse()
}

/**
 * P3 预算裁剪：plotThreads 和 foreshadowing 共享 2K 预算
 *
 * 先裁剪 plotThreads（保留前面的条目），再用剩余预算裁剪 foreshadowing。
 * 确保总 P3 token 不超过 2K。
 *
 * P3 字段：plotThreads, foreshadowing
 * 策略：剧情线索优先保留，伏笔后保留
 */
function applyP3Budget(packet: ContextPacket): void {
  const P3_BUDGET = 2000
  packet.plotThreads = truncateArray(packet.plotThreads, threadTokens, P3_BUDGET)
  const used = packet.plotThreads.reduce((sum, t) => sum + threadTokens(t), 0)
  const remaining = P3_BUDGET - used
  if (remaining <= 0) {
    packet.foreshadowing = []
    return
  }
  packet.foreshadowing = truncateArray(packet.foreshadowing, foreshadowTokens, remaining)
}

/**
 * P4 预算裁剪：按「基调/视角/时态固定行 → 显式风格规则 → 原文文风锚点 → 题材规则」
 * 依次分配 1K tokens；锚点独立上限 400 tokens 且在剩余额度内整条保留，放不下即截断。
 *
 * P4 字段：styleGuide, genreRules
 * 策略：固定行永不丢弃；规则或锚点被截断时置 styleGuideTruncated，
 * 渲染层据此提示通过 check_novel_settings(scope="style_guide") 查询完整风格指南。
 */
/**
 * P4b 预算裁剪：分层写作规范共享 1K 预算，近层（章/卷）优先完整保留，
 * 超限时从远层（book.md）开始整层截断；最近一层自身超限时按字符截断。
 *
 * P4b 字段：instructions
 * 策略：截断发生时置 instructionsTruncated，渲染层据此提示查阅完整规范。
 */
function applyInstructionsBudget(packet: ContextPacket): void {
  const INSTRUCTIONS_BUDGET = 1000 // 1K tokens
  packet.instructionsTruncated = false
  if (packet.instructions.length === 0) return
  const layerTokens = (layer: (typeof packet.instructions)[number]) => estimateTokens(layer.path + layer.content)
  const kept: typeof packet.instructions = []
  let used = 0
  let truncated = false
  // 近→远逐层争取预算；放不下的远层整层截断
  for (const layer of [...packet.instructions].reverse()) {
    const tokens = layerTokens(layer)
    if (used + tokens <= INSTRUCTIONS_BUDGET) {
      kept.unshift(layer)
      used += tokens
      continue
    }
    truncated = true
    if (kept.length === 0) {
      // 最近一层自身超预算：按字符截断保留（1 token ≈ 1.5 中文字符）
      const contentBudget = Math.max(0, (INSTRUCTIONS_BUDGET - estimateTokens(layer.path)) * 1.5)
      kept.unshift({ ...layer, content: layer.content.slice(0, Math.floor(contentBudget)) })
    }
    break
  }
  packet.instructions = kept
  packet.instructionsTruncated = truncated
}

function applyP4Budget(packet: ContextPacket): void {
  const P4_BUDGET = 1000 // 1K tokens
  const ANCHOR_BUDGET = 400 // 文风锚点独立上限 400 tokens
  packet.styleGuideTruncated = false
  let usedByStyleGuide = 0
  if (packet.styleGuide) {
    const sg = packet.styleGuide
    const fixedTokens = styleGuideFixedTokens(sg)
    const ruleEntries = Object.entries(sg.rules)
    const headerTokens = ruleEntries.length > 0 ? estimateTokens("风格规则：") : 0
    const rulesBudget = Math.max(0, P4_BUDGET - fixedTokens - headerTokens)
    const keptRules: Record<string, string> = {}
    let keptTokens = 0
    for (const [key, value] of ruleEntries) {
      const tokens = styleRuleTokens(key, value)
      if (keptTokens + tokens > rulesBudget) break
      keptTokens += tokens
      keptRules[key] = value
    }
    let truncated = Object.keys(keptRules).length < ruleEntries.length

    // 显式规则优先于文风锚点；锚点在独立上限与 P4 剩余额度内整条保留
    const allAnchors = sg.anchors ?? []
    const keptAnchors: NonNullable<StyleGuideInfo["anchors"]> = []
    let keptAnchorTokens = 0
    if (allAnchors.length > 0) {
      const anchorHeaderTokens = estimateTokens(STYLE_ANCHOR_HEADER)
      const remainingAfterRules = Math.max(0, P4_BUDGET - fixedTokens - headerTokens - keptTokens)
      const anchorBodyBudget = Math.min(ANCHOR_BUDGET, Math.max(0, remainingAfterRules - anchorHeaderTokens))
      let anchorBodyUsed = 0
      if (remainingAfterRules >= anchorHeaderTokens) {
        keptAnchorTokens = anchorHeaderTokens
        for (const anchor of allAnchors) {
          const tokens = estimateTokens(styleAnchorLine(anchor))
          if (anchorBodyUsed + tokens > anchorBodyBudget) break
          anchorBodyUsed += tokens
          keptAnchorTokens += tokens
          keptAnchors.push(anchor)
        }
      }
      if (keptAnchors.length < allAnchors.length) truncated = true
    }

    packet.styleGuide = {
      ...sg,
      rules: keptRules,
      anchors: sg.anchors ? keptAnchors : undefined,
    }
    packet.styleGuideTruncated = truncated
    usedByStyleGuide = fixedTokens + headerTokens + keptTokens + keptAnchorTokens
  }
  const remaining = Math.max(0, P4_BUDGET - usedByStyleGuide)
  packet.genreRules = truncateArray(packet.genreRules, (r) => estimateTokens(r), remaining)
}

/**
 * P5 预算裁剪：设定全文、关系、卷纲和标题导览合计不超过 2K。
 */
function applyP5Budget(packet: ContextPacket): void {
  const P5_BUDGET = 2000
  const PROTECTED_RELATIONSHIP_BUDGET = 300
  const INDEX_BUDGET = 250

  const allProtectedRelationships = packet.protectedRelationships ?? []
  packet.protectedRelationships = truncateArray(
    allProtectedRelationships,
    protectedRelationshipTokens,
    PROTECTED_RELATIONSHIP_BUDGET,
  )
  packet.relationshipContextTruncated = packet.protectedRelationships.length < allProtectedRelationships.length

  const protectedTokens = packet.protectedRelationships.reduce((sum, r) => sum + protectedRelationshipTokens(r), 0)
  const remainingP5Budget = Math.max(0, P5_BUDGET - protectedTokens)

  packet.volumeList = truncateArray(packet.volumeList, volumeTokens, 100)
  packet.relationships = truncateArray(packet.relationships, relationshipTokens, 200)

  const supportTokens =
    packet.volumeList.reduce((sum, v) => sum + volumeTokens(v), 0) +
    packet.relationships.reduce((sum, r) => sum + relationshipTokens(r), 0)
  const indexBudget = Math.min(INDEX_BUDGET, Math.max(0, remainingP5Budget - supportTokens - 500))
  const coreBudget = Math.max(0, remainingP5Budget - supportTokens - indexBudget)

  let total = 0
  const kept: WorldEntrySummary[] = []
  for (const w of packet.worldEntries) {
    const tokens = worldEntryTokens(w)
    if (total + tokens > coreBudget) break
    total += tokens
    kept.push(w)
  }

  const keptIds = new Set(kept.map((w) => w.id))
  const demoted = packet.worldEntries
    .filter((w) => !keptIds.has(w.id))
    .map((w) => ({ category: w.category, title: w.title }))
  packet.worldEntries = kept
  packet.worldEntryIndex = truncateArray(
    [...packet.worldEntryIndex, ...demoted],
    worldEntryIndexTokens,
    indexBudget,
  )
}

/**
 * P6 预算裁剪：召回历史不超过 2.5K。
 */
function applyP6Budget(packet: ContextPacket): void {
  const P6_BUDGET = 2500
  packet.recalledHistory = truncateArray(packet.recalledHistory, recalledTokens, P6_BUDGET)
}

/**
 * 章纲裁剪：不超过 1.5K。
 */
function applyChapterOutlineBudget(packet: ContextPacket): void {
  if (packet.chapterOutline && estimateTokens(packet.chapterOutline) > 1500) {
    packet.chapterOutline = packet.chapterOutline.slice(0, 2200)
  }
}

// ─── 导出函数 ───

/** 自评价埋点用的预算层序列（C4 占用/裁剪对照的固定键族） */
const BUDGET_LEVELS = ["p0", "spine", "outline", "p1", "p2", "p3", "p4", "p4b", "p5", "p6"] as const

/**
 * 各预算层的 token 估算（与层内裁剪同一口径，供埋点对照裁剪前后占用）。
 * 纯读取，不修改 packet。
 */
function levelTokens(packet: ContextPacket): Record<(typeof BUDGET_LEVELS)[number], number> {
  return {
    p0: estimateTokens(packet.synopsis),
    spine: estimateTokens(packet.storySpine ?? ""),
    outline: estimateTokens(packet.chapterOutline ?? ""),
    p1: packet.activeCharacters.reduce((sum, c) => sum + charTokens(c), 0),
    p2:
      (packet.volumeSummary ? estimateTokens(packet.volumeSummary) : 0) +
      packet.recentChapterSummaries.reduce((sum, c) => sum + chapterTokens(c), 0) +
      packet.segmentSummaries.reduce((sum, s) => sum + segmentTokens(s), 0),
    p3:
      packet.plotThreads.reduce((sum, t) => sum + threadTokens(t), 0) +
      packet.foreshadowing.reduce((sum, f) => sum + foreshadowTokens(f), 0),
    p4:
      (packet.styleGuide
        ? styleGuideFixedTokens(packet.styleGuide) +
          Object.entries(packet.styleGuide.rules).reduce((sum, [key, value]) => sum + styleRuleTokens(key, value), 0) +
          styleAnchorTokens(packet.styleGuide.anchors ?? [])
        : 0) + packet.genreRules.reduce((sum, rule) => sum + estimateTokens(rule), 0),
    p4b: (packet.instructions ?? []).reduce((sum, layer) => sum + estimateTokens(layer.path + layer.content), 0),
    p5:
      (packet.protectedRelationships ?? []).reduce((sum, r) => sum + protectedRelationshipTokens(r), 0) +
      packet.relationships.reduce((sum, r) => sum + relationshipTokens(r), 0) +
      packet.volumeList.reduce((sum, v) => sum + volumeTokens(v), 0) +
      packet.worldEntries.reduce((sum, w) => sum + worldEntryTokens(w), 0) +
      packet.worldEntryIndex.reduce((sum, i) => sum + worldEntryIndexTokens(i), 0),
    p6: packet.recalledHistory.reduce((sum, r) => sum + recalledTokens(r), 0),
  }
}

/**
 * 对上下文快照应用预算裁剪
 *
 * 按优先级分层裁剪，确保 P0-P6 分层不超过 12K tokens（章纲另计 1.5K）：
 * - P0 蓝图（1K）：novelTitle, genre, synopsis
 * - P1 活跃角色（1.5K）：activeCharacters
 * - P2 卷+3章摘要（2K）：volumeSummary, recentChapterSummaries
 * - P3 线索+伏笔（2K）：plotThreads, foreshadowing
 * - P4 归档（1K）：styleGuide, genreRules
 * - P4b 分层写作规范（1K，近层优先）：instructions
 * - P5 设定（2K）：worldEntries, worldEntryIndex, volumeList, relationships
 * - P6 召回历史（2.5K）：recalledHistory
 *
 * 每层超出预算时，从最不重要的条目开始截断（保留前面的条目）。
 * 字符数估算：1 token ≈ 1.5 中文字符。
 *
 * @param packet 原始上下文快照（不会被修改）
 * @param metrics 可选自评价埋点目标：传入后经各层裁剪对照出占用/裁剪量入桶（C4 信号）
 * @returns 裁剪后的上下文快照
 */
export function applyBudget(packet: ContextPacket, metrics?: { directory: string }): ContextPacket {
  // 自评价埋点：裁剪前各层占用（levelTokens 纯读取，不影响判定）
  const before = metrics ? levelTokens(packet) : null
  // 浅拷贝，确保不修改原始对象
  const result: ContextPacket = {
    ...packet,
    activeCharacters: [...packet.activeCharacters],
    recentChapterSummaries: [...packet.recentChapterSummaries],
    plotThreads: [...packet.plotThreads],
    foreshadowing: [...packet.foreshadowing],
    genreRules: [...packet.genreRules],
    worldEntries: [...packet.worldEntries],
    worldEntryIndex: [...packet.worldEntryIndex],
    recalledHistory: [...packet.recalledHistory],
    volumeList: [...packet.volumeList],
    relationships: [...packet.relationships],
    protectedRelationships: [...(packet.protectedRelationships ?? [])],
    styleGuide: packet.styleGuide
      ? { ...packet.styleGuide, anchors: packet.styleGuide.anchors ? [...packet.styleGuide.anchors] : undefined }
      : null,
    instructions: [...(packet.instructions ?? [])],
  }

  // P0: 蓝图 - 1K tokens
  applyP0Budget(result)

  // P0.5: 故事主轴 - 500 tokens
  applyStorySpineBudget(result)

  // 章纲 - 1.5K
  applyChapterOutlineBudget(result)

  // P1: 活跃角色 - 1.5K tokens
  applyP1Budget(result)

  // P2: 卷+3章摘要 - 2K tokens
  applyP2Budget(result)

  // P3: 线索+伏笔 - 2K tokens
  applyP3Budget(result)

  // P4: 归档 - 1K tokens
  applyP4Budget(result)

  // P4b: 分层写作规范 - 1K tokens（近层优先）
  applyInstructionsBudget(result)

  // P5: 世界观硬约束 - 2K tokens
  applyP5Budget(result)

  // P6: 召回历史 - 2.5K tokens
  applyP6Budget(result)

  // 自评价埋点：裁剪后各层占用 + 被裁层差量（occupied 恒记，trimmed 只在发生时记）
  if (metrics && before) {
    const after = levelTokens(result)
    const entries = BUDGET_LEVELS.flatMap((level) => {
      const out: Array<{ domain: string; key: string; delta: number }> = []
      if (after[level] > 0) out.push({ domain: "c4-context", key: `budget.${level}.occupied`, delta: after[level] })
      const trimmed = before[level] - after[level]
      if (trimmed > 0) out.push({ domain: "c4-context", key: `budget.${level}.trimmed`, delta: trimmed })
      return out
    })
    recordMetricsBatch(metrics.directory, entries)
  }

  return result
}
