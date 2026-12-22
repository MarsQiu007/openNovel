/**
 * 快照组装模块 — 从DB读取小说状态并组装上下文快照
 *
 * 这是层级压缩系统的核心，为 AI 写作提供结构化的上下文数据包。
 * 目标：第100章时快照控制在 8K tokens 以内。
 *
 * 导出：
 * - ContextPacket 类型 — 快照数据结构
 * - assembleSnapshot(novelId, chapterNumber) — 组装快照的主函数
 *
 * 遵循 novel-writer.ts 中的数据库访问模式（drizzle-orm/bun-sqlite + 本地表定义）。
 */

import { eq, and, lte, desc, sql } from "drizzle-orm"
import type { RetrievedTechnique, TechniquePurpose } from "./technique.js"
import type { ProtectedRelationship } from "./relationship-context.js"
import type { CharacterBindingView } from "./drift-guards.js"
import { formatTechniqueGuidanceLines, formatTechniquesForShadow } from "./technique-inject.js"
import { ensureSegmentSummaries, listSegmentSummaries } from "./segment-rollup.js"
import { discoverInstructions, type InstructionLayer } from "./instructions.js"
import {
  getDb,
  NovelTable,
  VolumeTable,
  ChapterTable,
  CharacterTable,
  CharacterStateTable,
  RelationshipTable,
  PlotThreadTable,
  ForeshadowingTable,
  ChapterSummaryTable,
  VolumeSummaryTable,
  StyleGuideTable,
  WorldEntryTable,
  StoryArcTable,
  ArcBeatTable,
  normalizeStyleRules,
  parseCharacterAliases,
  parseCharacterProfile,
  type CharacterProfile,
} from "./session-store.js"
import { CHARACTER_PROFILE_DIMENSION_LABELS } from "./profile-ops.js"

/**
 * 解析 style_guide.rules 为扁平字符串映射（委托 novel-store 共享归一化）。
 *
 * 历史数据存在嵌套对象、数组与双重编码字符串等形态，统一走共享归一化，
 * 保证读取侧与写入侧同构；chapter_length 等特殊键的消费语义不变。
 */
export function parseStyleRules(rules: unknown): Record<string, string> {
  return normalizeStyleRules(rules).rules
}

/** 风格规则被预算截断时的提示（快照工具输出与会话级注入共用）。 */
export const STYLE_GUIDE_TRUNCATED_HINT =
  '（风格指南超出快照预算，已截断；完整规则与文风锚点可通过 check_novel_settings(scope="style_guide") 查询）'

/** 分层写作规范被预算截断时的提示（快照工具输出与会话级注入共用）。 */
export const INSTRUCTIONS_TRUNCATED_HINT =
  "（写作规范超出快照预算，已截断远层、保留近层；完整规范见 .novel/instructions/ 目录下对应文件）"

/**
 * 渲染分层写作规范行（含截断/降级提示）：快照工具输出与会话级注入共用；
 * 规范为空时不产生规范段。远→近逐层注入，近者自然优先。
 */
export function instructionLines(instructions: InstructionLayer[], truncated: boolean): string[] {
  const lines: string[] = []
  for (const layer of instructions) {
    if (layer.degraded) {
      lines.push(`（规范文件读取失败，已跳过：${layer.path}）`)
      continue
    }
    lines.push(`Instructions from: ${layer.path}`)
    lines.push(layer.content)
  }
  if (truncated) lines.push(INSTRUCTIONS_TRUNCATED_HINT)
  return lines
}

/**
 * 渲染风格规则行（含截断提示）：快照工具输出与会话级注入共用；
 * 规则为空时不产生规则段。
 */
export const STYLE_ANCHOR_HEADER = "文风锚点（模仿句式与叙事腔调，禁止照抄原文情节）："

/** 单条文风锚点的快照渲染行（预算估算与两个渲染面共用同一口径）。 */
export function styleAnchorLine(anchor: StyleAnchor): string {
  const orderLabel = anchor.chapter_order > 0 ? `第${anchor.chapter_order}章` : "原文"
  return `- [${orderLabel}] ${anchor.excerpt}`
}

export function styleGuideRuleLines(styleGuide: StyleGuideInfo, truncated: boolean): string[] {
  const lines: string[] = []
  const entries = Object.entries(styleGuide.rules)
  if (entries.length > 0) {
    lines.push("风格规则：")
    for (const [key, value] of entries) lines.push(`- ${key}: ${value}`)
  }
  const anchors = styleGuide.anchors ?? []
  if (anchors.length > 0) {
    lines.push(STYLE_ANCHOR_HEADER)
    for (const anchor of anchors) lines.push(styleAnchorLine(anchor))
  }
  if (truncated) lines.push(STYLE_GUIDE_TRUNCATED_HINT)
  return lines
}

/**
 * 解析 style_guide.anchors JSON 列（容错降级为空数组）。
 * 仅保留 excerpt 非空的合法锚点，chapter_order 非正有限数时归一为 0（渲染为「原文」）。
 */
export function parseStyleAnchors(raw: string | null | undefined): StyleAnchor[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (
        typeof item !== "object" ||
        item === null ||
        !("excerpt" in item) ||
        typeof item.excerpt !== "string" ||
        item.excerpt.trim().length === 0
      ) {
        return []
      }
      const rawOrder = "chapter_order" in item && typeof item.chapter_order === "number" ? item.chapter_order : 0
      const order = Number.isFinite(rawOrder) && rawOrder > 0 ? Math.floor(rawOrder) : 0
      return [
        {
          chapter_id: "chapter_id" in item && typeof item.chapter_id === "string" ? item.chapter_id : "",
          chapter_order: order,
          excerpt: item.excerpt,
        },
      ]
    })
  } catch {
    return []
  }
}

// ─── 类型定义 ───

/** 活跃角色信息 */
export type ActiveCharacter = {
  /** 角色名 */
  name: string
  /** 角色定位（主角/配角/反派等） */
  role: string
  /** 角色描述 */
  description: string
  /** 角色档案（character-profile）：容错解析后的结构，未建档为空对象/缺省 */
  profile?: CharacterProfile
  /** 已登记称谓别名（如「大国母亲」「安老师」），与正式名指向同一人物 */
  aliases?: string[]
  /** 当前所在位置 */
  location: string
  /** 当前情绪 */
  mood: string
  /** 当前状态摘要 */
  summary: string
}

/**
 * 活跃角色档案行（character-profile）：核心四维独立行 + 次要行（习惯动作/扩展项，
 * 有值才渲染）；无档案返回空数组，调用方维持 `- 名字（role）：description` 原形态。
 * 两个渲染面（formatSnapshotToolOutput / renderSnapshotSection）共用，保证一致。
 */
export function activeCharacterProfileLines(character: ActiveCharacter): string[] {
  const profile = character.profile
  if (!profile) return []
  const lines: string[] = []
  for (const dim of ["appearance", "speech", "tone", "personality"] as const) {
    const value = profile[dim]
    if (value) lines.push(`  ${CHARACTER_PROFILE_DIMENSION_LABELS[dim]}：${value}`)
  }
  if (profile.mannerism) lines.push(`  ${CHARACTER_PROFILE_DIMENSION_LABELS.mannerism}：${profile.mannerism}`)
  const extEntries = Object.entries(profile.extensions ?? {})
  if (extEntries.length > 0) {
    lines.push(`  扩展：${extEntries.map(([key, value]) => `${key}=${value}`).join("；")}`)
  }
  return lines
}

/** 剧情线索摘要 */
export type PlotThreadSummary = {
  /** 线索标题 */
  title: string
  /** 线索状态（open/resolved/paused） */
  status: string
  /** 优先级（high/medium/low） */
  priority: string
  /** 线索描述 */
  description: string
}

/** 伏笔摘要 */
export type ForeshadowingSummary = {
  /** 伏笔 ID */
  id: string
  /** 伏笔内容 */
  content: string
  /** 伏笔状态（planted/resolved） */
  state: string
  /** 埋设章节 ID */
  plantedChapterId: string | null
}

/** 章节段摘要条目（每 20 章的确定性压缩，详见 segment-rollup.ts） */
export type SegmentSummaryItem = {
  /** 段起始章节序号 */
  startChapter: number
  /** 段结束章节序号 */
  endChapter: number
  /** 段摘要内容 */
  summary: string
}

/** 章节摘要条目 */
export type ChapterSummaryItem = {
  /** 章节序号 */
  chapterOrder: number
  /** 章节标题 */
  chapterTitle: string
  /** 摘要内容 */
  summary: string
  /** 关键事件列表 */
  keyEvents: string[]
}

/** 世界观条目摘要 */
export type WorldEntrySummary = {
  /** 条目 ID */
  id: string
  /** 分类（受控词汇，见 world-category.ts 的 WORLD_ENTRY_CATEGORIES） */
  category: string
  /** 条目标题 */
  title: string
  /** 条目完整内容（writer 的硬约束来源） */
  content: string
}

/** 召回的历史章节摘要 */
export type RecalledHistoryItem = {
  /** 章节序号 */
  chapterOrder: number
  /** 章节标题 */
  chapterTitle: string
  /** 摘要内容 */
  summary: string
  /** 关键事件 */
  keyEvents: string[]
  /** 召回途径：entity / fts / foreshadow */
  matchedBy: "entity" | "fts" | "foreshadow"
  /** 匹配到的实体名或查询词 */
  matchedEntities: string[]
  /** 召回得分（越高越相关） */
  score: number
}

/** 世界观导览条目（非核心设定，仅标题） */
export type WorldEntryIndexItem = {
  category: string
  title: string
}

/** 卷纲摘要 */
export type VolumeListItem = {
  /** 卷序号 */
  order: number
  /** 卷标题 */
  title: string
  /** 卷摘要 */
  summary: string
}

/** 关系摘要 */
export type RelationshipSummary = {
  /** 关系 ID */
  id: string
  /** 角色 A ID */
  charAId: string
  /** 角色 B ID */
  charBId: string
  /** 关系类型 */
  type: string
  /** 关系描述 */
  description: string
  /** 角色 A 名称 */
  charAName: string
  /** 角色 B 名称 */
  charBName: string
}

/** 弧光节点摘要 */
export type ArcBeatSummary = {
  id: string
  label: string
  kind: string
  status: string
  chapterOrder: number | null
  summary: string
}

/** 结构线/弧光摘要 */
export type StoryArcSummary = {
  id: string
  arcType: string
  title: string
  summary: string
  status: string
  targetCharacterName: string | null
  plannedStartChapter: number | null
  plannedEndChapter: number | null
  beats: ArcBeatSummary[]
  /** 全量结构节点进度（kind=note 备注不计入；不受快照窗口截断影响） */
  beatProgress: {
    /** 结构节点总数 */
    total: number
    /** 已落地（drafted）结构节点数 */
    drafted: number
    /** 下一个未落地结构节点（按锚定章节升序，未锚定排后） */
    nextUndrafted: { id: string; label: string; kind: string } | null
  }
}

/** key_events 中情绪转移结构化条目的前缀（完整格式：`情绪转移:角色名:从X因Y变成Z`） */
export const MOOD_SHIFT_PREFIX = "情绪转移:"

/**
 * 提取 key_events 中的情绪转移条目（去掉前缀后的 `角色名:从X因Y变成Z` 部分）。
 * 供快照渲染与连续性检查的情绪一致性检测共用；非该前缀的条目被忽略。
 */
export function extractMoodShifts(keyEvents: string[]): string[] {
  return keyEvents.filter((e) => e.startsWith(MOOD_SHIFT_PREFIX)).map((e) => e.slice(MOOD_SHIFT_PREFIX.length))
}

/** 原文文风锚点（逐字摘自原作代表段落） */
export type StyleAnchor = {
  /** 来源章节 ID */
  chapter_id: string
  /** 来源章节序号（0 表示未知） */
  chapter_order: number
  /** 原文摘录 */
  excerpt: string
}

/** 风格指南信息 */
export type StyleGuideInfo = {
  /** 写作风格规则（扁平字符串映射） */
  rules: Record<string, string>
  /** 语气基调 */
  tone: string
  /** 叙述视角 */
  pov: string
  /** 时态 */
  tense: string
  /** 原文文风锚点（模仿句式与叙事腔调，禁止照抄原文情节） */
  anchors?: StyleAnchor[]
}

/**
 * 上下文快照数据包
 *
 * 按优先级分层组装，目标在 ch100 时 under 8K tokens：
 * - P0 蓝图（约1K）：小说名、题材、梗概
 * - P1 活跃角色（约1.5K）：当前活跃角色及其状态
 * - P2 卷+3章摘要（约2K）：当前卷摘要 + 段摘要 + 最近3章摘要
 * - P3 线索+伏笔（约2K）：剧情线索和伏笔
 * - P4 风格+规则（约1.5K）：风格指南和题材规则
 * - P5 世界观硬约束（约2K）：worldEntries + volumeList + relationships（writer 必须严格遵守的权威来源）
 */
export type ContextPacket = {
  /** P0: 小说蓝图 */
  novelTitle: string
  genre: string
  storySpine: string | null
  synopsis: string

  /** P1: 活跃角色（已过滤 dormant / departed 角色） */
  activeCharacters: ActiveCharacter[]

  /** P1b: 已退场角色名（director 不再安排出场，但历史章节提及仍然有效） */
  departedCharacters: string[]

  /** P2: 卷摘要 + 最近3章摘要 */
  volumeSummary: string | null
  recentChapterSummaries: ChapterSummaryItem[]

  /** P2b: 章节段摘要（每 20 章确定性压缩的中景记忆，与分卷无关） */
  segmentSummaries: SegmentSummaryItem[]

  /** P3: 剧情线索 + 伏笔 */
  plotThreads: PlotThreadSummary[]
  foreshadowing: ForeshadowingSummary[]

  /** P3b: 当前章节相关的结构线/弧光及其节点 */
  activeArcs: StoryArcSummary[]

  /** P4: 风格指南 + 题材规则 */
  styleGuide: StyleGuideInfo | null
  genreRules: string[]
  /** P4: 风格规则超出预算被截断时置为 true（渲染层附完整规则查询提示） */
  styleGuideTruncated: boolean

  /** P4b: 书稿分层写作规范（远→近序，近者优先；读取失败的层以 degraded 标记） */
  instructions: InstructionLayer[]
  /** P4b: 规范超出预算被截断远层时置为 true（渲染层附提示） */
  instructionsTruncated: boolean

  /** P5: 世界观硬约束（writer 创作的权威来源，仅核心相关条目，已裁剪） */
  worldEntries: WorldEntrySummary[]
  volumeList: VolumeListItem[]
  relationships: RelationshipSummary[]

  /** P5：本章相关关系的专用硬约束层，先于普通关系参与预算保护 */
  protectedRelationships: ProtectedRelationship[]
  /** 受保护关系超出专用预算时置为 true，供流水线观察 */
  relationshipContextTruncated: boolean
  /** 命名角色、相关关系与亲属称谓的统一绑定视图（writer/audit 共用） */
  characterBindingView?: CharacterBindingView

  /** P5 导览：非核心世界观条目（仅分类+标题），需要全文时调用 recall_history */
  worldEntryIndex: WorldEntryIndexItem[]

  /** P6: 按本章大纲相关性召回的历史章节摘要 */
  recalledHistory: RecalledHistoryItem[]

  /** 本章大纲 Markdown 原文（来自 .novel/outlines/chapter-{n}.md），截断 1.5K */
  chapterOutline: string | null

  /** 章纲场景硬约束清单（组装时从完整章纲原文编译，先于预算裁剪，不参与任何裁剪） */
  sceneChecklist?: string | null

  /** 上一章结尾原文（约600字），writer 必须承接其后展开，严禁重复前文已发生的内容 */
  prevChapterTail: string | null

  /** 字数下限（style_guide.rules.chapter_length），writer 不得低于此字数；组装层缺省 2500 与守卫对齐 */
  targetWordCount: number | null

  /** 字数上限（style_guide.rules.chapter_length_max）：存在且 > 下限时启用区间双向拒绝；缺键/空串/非法/≤下限降级为 null */
  targetWordCountMax?: number | null

  /** 上限键存在但 ≤ 下限（非法组合绕过 UI 落库）时为 true：快照「目标字数」行注明「上限非法已忽略」 */
  targetWordCountMaxIgnored?: boolean

  /** P7: 统一技法检索候选（激活集合由上下文工具运行时写入） */
  techniques: RetrievedTechnique[]
}

// ─── 题材 → 文件模块名映射 ───

/** 中文题材名到模块文件名的映射 */
const GENRE_MODULE_MAP: Record<string, string> = {
  玄幻: "xuanhuan",
  都市: "dushi",
  仙侠: "xianxia",
  历史: "lishi",
  科幻: "kehuan",
  悬疑: "xuanyi",
  言情: "yanqing",
  游戏: "youxi",
}

// ─── 导出函数 ───

/**
 * 加载当前章节相关的结构线/弧光及其节点。
 *
 * 选取规则：
 * - completed/abandoned 的弧光不注入；
 * - 有章节区间的弧光，区间覆盖本章附近（前后各 3/5 章）才注入；
 * - 没有章节区间的弧光，仅当 status=active（作者明确标记进行中）才注入，
 *   planned 且无区间的远期规划不占用每章 prompt；
 * - 弧光总数和每弧光节点数均有上限，避免长篇规划数据导致 prompt 无界膨胀。
 */
const MAX_ACTIVE_ARCS = 12
const MAX_BEATS_PER_ARC = 8

export async function loadActiveArcs(
  db: ReturnType<typeof getDb>,
  novelId: string,
  chapterNumber: number,
  charIdToName: Map<string, string>,
): Promise<StoryArcSummary[]> {
  const allArcs = await db
    .select()
    .from(StoryArcTable)
    .where(eq(StoryArcTable.novel_id, novelId))
    .all()
  const allBeats = await db
    .select()
    .from(ArcBeatTable)
    .where(eq(ArcBeatTable.novel_id, novelId))
    .all()
  const beatsByArc = new Map<string, typeof allBeats[number][]>()
  for (const beat of allBeats) {
    const list = beatsByArc.get(beat.arc_id) ?? []
    list.push(beat)
    beatsByArc.set(beat.arc_id, list)
  }

  type ScoredArc = { arc: typeof allArcs[number]; score: number }
  const scored: ScoredArc[] = []
  for (const arc of allArcs) {
    if (arc.status === "completed" || arc.status === "abandoned") continue
    const start = arc.planned_start_chapter ?? arc.actual_start_chapter
    const end = arc.planned_end_chapter ?? arc.actual_end_chapter
    if (start == null && end == null) {
      // 无区间：只注入进行中的；规划中的远期弧不进每章上下文
      if (arc.status !== "active") continue
      scored.push({ arc, score: 1000 })
      continue
    }
    const s = start ?? chapterNumber
    const e = end ?? chapterNumber
    if (chapterNumber < s - 3 || chapterNumber > e + 3) continue
    // 越靠近区间中心/越在区间内，优先级越高
    const center = (s + e) / 2
    const distance = Math.abs(chapterNumber - center)
    scored.push({ arc, score: -distance })
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ACTIVE_ARCS)
    .map(({ arc }) => {
      const beats = (beatsByArc.get(arc.id) ?? [])
        .map((b) => {
          const inWindow =
            b.chapter_order == null
              ? true
              : b.chapter_order >= chapterNumber - 3 && b.chapter_order <= chapterNumber + 5
          // 排序键：窗口内已锚定节点按章节号升序，未锚定节点排在后面
          const sortKey = b.chapter_order == null ? Number.POSITIVE_INFINITY : b.chapter_order
          return { b, inWindow, sortKey }
        })
        .filter((x) => x.inWindow)
        .sort((a, b) => a.sortKey - b.sortKey)
        .slice(0, MAX_BEATS_PER_ARC)
        .map(({ b }) => ({
    id: b.id,
          label: b.label,
          kind: b.kind,
          status: b.status,
          chapterOrder: b.chapter_order,
          summary: b.summary,
        }))
  const allArcBeats = beatsByArc.get(arc.id) ?? []
  const structuralBeats = allArcBeats
    .filter((b) => b.kind !== "note")
    .sort((a, b) => {
      const ka = a.chapter_order == null ? Number.POSITIVE_INFINITY : a.chapter_order
      const kb = b.chapter_order == null ? Number.POSITIVE_INFINITY : b.chapter_order
      return ka - kb
    })
  const nextUndraftedBeat = structuralBeats.find((b) => b.status !== "drafted") ?? null
      return {
        id: arc.id,
        arcType: arc.arc_type,
        title: arc.title,
        summary: arc.summary,
        status: arc.status,
        targetCharacterName: arc.target_character_id ? charIdToName.get(arc.target_character_id) ?? null : null,
        plannedStartChapter: arc.planned_start_chapter,
        plannedEndChapter: arc.planned_end_chapter,
        beats,
    beatProgress: {
      total: structuralBeats.length,
      drafted: structuralBeats.filter((b) => b.status === "drafted").length,
      nextUndrafted: nextUndraftedBeat
        ? { id: nextUndraftedBeat.id, label: nextUndraftedBeat.label, kind: nextUndraftedBeat.kind }
        : null,
    },
      }
    })
}

/**
 * 组装小说上下文快照
 *
 * 从数据库读取小说状态，按层级组装成结构化的上下文数据包，
 * 供 AI 写作时使用，确保上下文在 token 预算内。
 *
 * @param novelId 小说 ID
 * @param chapterNumber 当前章节序号（用于定位和查找最近摘要）
 * @returns 结构化上下文快照，小说不存在时返回 null
 */
/** 空状态回退纳入活跃角色的最大人数（另受 P1 1.5K token 预算约束）。 */
export const FALLBACK_ACTIVE_CHARACTER_LIMIT = 8

/** 主角定位识别：兼容中文「主角」与英文 protagonist（不区分大小写）。 */
function isProtagonistRole(role: string): boolean {
  return /主角|protagonist/i.test(role)
}

/** 角色档案完整度：核心四维 + 习惯动作 + 扩展项的非空字段计数。 */
function characterProfileCompleteness(profile: CharacterProfile): number {
  const core = [profile.appearance, profile.speech, profile.tone, profile.personality, profile.mannerism].filter(
    (value) => typeof value === "string" && value.trim().length > 0,
  ).length
  const ext = Object.values(profile.extensions ?? {}).filter(
    (value) => typeof value === "string" && value.trim().length > 0,
  ).length
  return core + ext
}

/** 回退角色的估算 token（与 budget.ts 的 1 token ≈ 1.5 中文字符口径一致）。 */
function fallbackCharacterTokens(
  char: (typeof CharacterTable.$inferSelect),
  profile: CharacterProfile,
): number {
  const profileText = [
    profile.appearance,
    profile.speech,
    profile.tone,
    profile.personality,
    profile.mannerism,
    ...Object.values(profile.extensions ?? {}),
  ]
    .filter((value): value is string => typeof value === "string")
    .join("")
  const aliasesText = parseCharacterAliases(profile, char.name).join("")
  return Math.ceil((char.name + char.role + char.description + profileText + aliasesText).length / 1.5)
}

/** 活跃角色 token 估算（含状态与别名；与 budget.ts 的 1 token ≈ 1.5 中文字符口径一致）。 */
function activeCharacterTokens(c: ActiveCharacter): number {
  const profile = c.profile
  const profileText = profile
    ? [
        profile.appearance,
        profile.speech,
        profile.tone,
        profile.personality,
        profile.mannerism,
        ...Object.values(profile.extensions ?? {}),
      ]
        .filter((value): value is string => typeof value === "string")
        .join("")
    : ""
  const aliasesText = (c.aliases ?? []).join("")
  return Math.ceil(
    (c.name + c.role + c.description + c.location + c.mood + c.summary + profileText + aliasesText).length / 1.5,
  )
}

/** 回退候选排序：主角优先 → 档案完整度 → 创建时间 → ID（稳定确定性）。 */
function rankFallbackCharacters(
  characters: Array<(typeof CharacterTable.$inferSelect)>,
): Array<{ char: (typeof CharacterTable.$inferSelect); profile: CharacterProfile }> {
  return characters
    .filter((char) => char.status !== "departed")
    .map((char) => ({ char, profile: parseCharacterProfile(char.profile) }))
    .sort((a, b) => {
      const protagonistDiff = Number(isProtagonistRole(b.char.role)) - Number(isProtagonistRole(a.char.role))
      if (protagonistDiff !== 0) return protagonistDiff
      const completenessDiff = characterProfileCompleteness(b.profile) - characterProfileCompleteness(a.profile)
      if (completenessDiff !== 0) return completenessDiff
      if (a.char.created_at !== b.char.created_at) return a.char.created_at - b.char.created_at
      return a.char.id.localeCompare(b.char.id)
    })
}

function toActiveCharacter(
  char: (typeof CharacterTable.$inferSelect),
  profile: CharacterProfile,
  state?: { location: string; mood: string; summary: string },
): ActiveCharacter {
  return {
    name: char.name,
    role: char.role,
    description: char.description,
    profile,
    aliases: parseCharacterAliases(profile, char.name),
    location: state?.location ?? "",
    mood: state?.mood ?? "",
    summary: state?.summary ?? "",
  }
}

/**
 * 无活跃角色状态时的回退选取：排除退场角色，按「主角优先 → 档案完整度 → 创建时间 → ID」
 * 稳定排序，在 8 人与 1.5K token 双重上限内纳入；首位角色自身超预算时仍保底保留。
 */
function selectFallbackActiveCharacters(
  characters: Array<(typeof CharacterTable.$inferSelect)>,
): ActiveCharacter[] {
  const P1_BUDGET = 1500
  const selected: ActiveCharacter[] = []
  let usedTokens = 0
  for (const { char, profile } of rankFallbackCharacters(characters)) {
    if (selected.length >= FALLBACK_ACTIVE_CHARACTER_LIMIT) break
    const tokens = fallbackCharacterTokens(char, profile)
    if (selected.length > 0 && usedTokens + tokens > P1_BUDGET) continue
    usedTokens += tokens
    selected.push(toActiveCharacter(char, profile))
  }
  return selected
}

/**
 * 活跃角色并集补充：已有 active=1 状态角色时，把「从未有过任何 character_states 记录」的未退场角色
 * 按同一排序并入活跃列表，受剩余人数（8 人上限）与剩余 P1 1500 token 预算约束。
 * 最新状态明确为 active != 1 的角色不在补充范围（尊重显式非活跃）。
 */
function selectStatelessActiveCharacters(
  characters: Array<(typeof CharacterTable.$inferSelect)>,
  alreadyActive: readonly ActiveCharacter[],
): ActiveCharacter[] {
  const P1_BUDGET = 1500
  const remainingSlots = Math.max(0, FALLBACK_ACTIVE_CHARACTER_LIMIT - alreadyActive.length)
  if (remainingSlots === 0) return []
  let usedTokens = alreadyActive.reduce((sum, c) => sum + activeCharacterTokens(c), 0)
  const selected: ActiveCharacter[] = []
  for (const { char, profile } of rankFallbackCharacters(characters)) {
    if (selected.length >= remainingSlots) break
    const tokens = fallbackCharacterTokens(char, profile)
    if (usedTokens + tokens > P1_BUDGET) continue
    usedTokens += tokens
    selected.push(toActiveCharacter(char, profile))
  }
  return selected
}

export async function assembleSnapshot(
  novelId: string,
  chapterNumber: number,
  directory?: string | null,
  contentNatureParam?: string,
  options?: { purpose?: TechniquePurpose; skipTechniques?: boolean },
): Promise<ContextPacket | null> {
  const db = getDb(directory)

  // ── P0: 小说蓝图 ──
  const [novel] = await db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).all()
  if (!novel) return null

  // ── 查找当前章节和所在卷 ──
  const [currentChapter] = await db
    .select()
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, novelId), eq(ChapterTable.order, chapterNumber)))
    .all()

  let volumeSummary: string | null = null
  if (currentChapter?.volume_id) {
    const [vs] = await db
      .select()
      .from(VolumeSummaryTable)
      .where(eq(VolumeSummaryTable.volume_id, currentChapter.volume_id))
      .all()
    volumeSummary = vs?.summary ?? null
  }

  // ── P2b: 章节段摘要（惰性生成已关闭的段，幂等） ──
  await ensureSegmentSummaries(db, novelId, chapterNumber)
  const segmentSummaries = await listSegmentSummaries(db, novelId)

  // ── P1: 活跃角色（过滤 dormant 角色） ──
  const characters = await db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelId)).all()

  const activeCharacters: ActiveCharacter[] = []
  const departedCharacters: string[] = []
  const presentCharacters: typeof characters = []
  const statelessCharacters: typeof characters = []
  if (characters.length > 0) {
    // 逐个查询每个角色的最新状态：active=1 进活跃；无任何状态行的进并集补充候选
    for (const char of characters) {
      // 已退场角色不进活跃列表，但记录名字告知 director 不要再安排出场
      if (char.status === "departed") {
        departedCharacters.push(char.name)
        continue
      }
      presentCharacters.push(char)
      const [latestState] = await db
        .select({
          active: CharacterStateTable.active,
          location: CharacterStateTable.location,
          mood: CharacterStateTable.mood,
          summary: CharacterStateTable.summary,
        })
        .from(CharacterStateTable)
        .innerJoin(ChapterTable, eq(CharacterStateTable.chapter_id, ChapterTable.id))
        .where(and(eq(CharacterStateTable.character_id, char.id), lte(ChapterTable.order, chapterNumber)))
        .orderBy(desc(ChapterTable.order), desc(sql`character_states.rowid`))
        .limit(1)
        .all()
      if (!latestState) {
        // 从未有过任何 character_states 记录（导入/手动新建、尚未出场）：并集补充阶段纳入候选
        statelessCharacters.push(char)
        continue
      }
      if (latestState.active === 1) {
        activeCharacters.push(toActiveCharacter(char, parseCharacterProfile(char.profile), latestState))
      }
    }
    // 导入书尚无状态行、或状态全部非活跃时：回退纳入主角与主要配角（含五维档案），
    // 位置/情绪/状态摘要留空由渲染层省略空标签；一旦有 active=1 状态即恢复状态驱动。
    if (activeCharacters.length === 0 && presentCharacters.length > 0) {
      activeCharacters.push(...selectFallbackActiveCharacters(presentCharacters))
    } else if (statelessCharacters.length > 0) {
      // 并集模型：已有活跃状态角色时，无状态未退场角色仍可进入活跃角色段（受剩余预算/人数约束）
      activeCharacters.push(...selectStatelessActiveCharacters(statelessCharacters, activeCharacters))
    }
  }

  // ── P2: 最近3章摘要 ──
  const recentChapters = await db
    .select()
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, novelId), lte(ChapterTable.order, chapterNumber)))
    .orderBy(desc(ChapterTable.order))
    .limit(3)
    .all()

  const recentChapterSummaries: ChapterSummaryItem[] = []
  for (const ch of recentChapters) {
    const [cs] = await db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, ch.id)).all()
    const keyEvents: string[] = Array.isArray(cs?.key_events) ? cs.key_events.map(String) : []
    recentChapterSummaries.push({
      chapterOrder: ch.order,
      chapterTitle: ch.title,
      summary: cs?.summary ?? "",
      keyEvents,
    })
  }
  // 按 order 升序排列（从旧到新）
  recentChapterSummaries.sort((a, b) => a.chapterOrder - b.chapterOrder)

  // ── P3: 剧情线索 + 伏笔 ──
  const plotThreads = await db.select().from(PlotThreadTable).where(eq(PlotThreadTable.novel_id, novelId)).all()

  const foreshadowingEntries = await db
    .select()
    .from(ForeshadowingTable)
    .where(eq(ForeshadowingTable.novel_id, novelId))
    .all()

  // ── P5: 世界观硬约束（writer 创作的权威来源） ──
  // 等级称谓、力量体系、制度名称、势力名等一切世界观细节
  // 全部以 worldEntries 为唯一来源，禁止 LLM 自创或调用题材模板硬编码。
  const worldEntries = await db
    .select()
    .from(WorldEntryTable)
    .where(eq(WorldEntryTable.novel_id, novelId))
    .all()

  const volumeList = await db
    .select()
    .from(VolumeTable)
    .where(eq(VolumeTable.novel_id, novelId))
    .orderBy(VolumeTable.order)
    .all()

  // 关系：拉关系 + 用 character_id 解析名字
  const relationshipRows = await db
    .select()
    .from(RelationshipTable)
    .where(eq(RelationshipTable.novel_id, novelId))
    .all()
  const charIdToName = new Map(characters.map((c) => [c.id, c.name]))
  const relationships: RelationshipSummary[] = relationshipRows.map((r) => ({
    id: r.id,
    charAId: r.char_a_id,
    charBId: r.char_b_id,
    type: r.type,
    description: r.description,
    charAName: charIdToName.get(r.char_a_id) ?? "(未知角色)",
    charBName: charIdToName.get(r.char_b_id) ?? "(未知角色)",
  }))

  // ── P3b: 当前章节相关的结构线/弧光 ──
  const activeArcs = await loadActiveArcs(db, novelId, chapterNumber, charIdToName)

  // ── P4: 风格指南 + 题材规则 ──
  const [styleGuideRow] = await db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelId)).all()

  const genreRules = await loadGenreRules(novel.genre)

  // ── 上一章结尾原文：writer 必须承接其后，防止重写已演过的场景 ──
  const [prevChapter] = await db
    .select({ content: ChapterTable.content })
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, novelId), eq(ChapterTable.order, chapterNumber - 1)))
    .all()
  // 1500 字约覆盖一章的完整结尾场景；不参与 P2 预算裁剪（见 budget.ts）
  const prevChapterTail = prevChapter && prevChapter.content.length > 0 ? prevChapter.content.slice(-1500) : null

  // ── 章节字数下限与上限：style_guide.rules.chapter_length / chapter_length_max ──
  // 下限缺省 2500 与守卫 getTargetWordCount 单边对齐；上限按 D2 契约解析（先判 trim 空串，
  // 非正数/NaN 为 null；≤ 下限属非法组合降级为不设上限并置 Ignored 供快照注明）
  const styleRules = parseStyleRules(styleGuideRow?.rules)
  const rawTarget = styleRules.chapter_length
  const parsedTarget = Number(rawTarget)
  const targetWordCount = Number.isFinite(parsedTarget) && parsedTarget > 0 ? Math.floor(parsedTarget) : 2500
  const rawMax = styleRules.chapter_length_max
  let targetWordCountMax: number | null = null
  let targetWordCountMaxIgnored = false
  if (typeof rawMax === "string" && rawMax.trim().length > 0) {
    const parsedMax = Number(rawMax)
    const upper = Number.isFinite(parsedMax) && parsedMax > 0 ? Math.floor(parsedMax) : null
    if (upper != null && upper > targetWordCount) targetWordCountMax = upper
    else if (upper != null) targetWordCountMaxIgnored = true
  }

  // ── P7: 统一技法检索（章纲解析后由上层补齐场景清单；这里支持直接调用方） ──
  let techniques: RetrievedTechnique[] = []
  if (!options?.skipTechniques) {
    try {
      const { retrieveTechniques, recordShadowLog } = await import("./technique-store.js")
      const { resolveBookContentNature, resolveChapterContentNature } = await import("./technique-nature.js")
      const { inferChapterSceneTypes } = await import("./technique-retrieval.js")
      const sceneTypes = inferChapterSceneTypes(currentChapter?.title, currentChapter?.outline, undefined)
      const allowAdult =
        (await resolveBookContentNature(directory, novelId)) === "adult" &&
        resolveChapterContentNature(contentNatureParam) === "adult"
      const queryText = currentChapter?.outline?.trim() || currentChapter?.title || ""
      techniques = await retrieveTechniques(
        {
          novelId,
          query: queryText,
          contextText: currentChapter?.outline ?? "",
          sceneTypes,
          purpose: options?.purpose ?? "draft",
          allowAdult,
          limit: 8,
        },
        directory,
        chapterNumber,
      )
      if (techniques.length > 0) {
        await recordShadowLog(
          {
            id: `shadow_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            novelId,
            chapterNumber,
            sceneType: sceneTypes.join(","),
            queryText: queryText.slice(0, 200),
            retrievedTechniqueIds: techniques.map((item) => item.entry.id),
            retrievedTechniqueNames: techniques.map((item) => item.entry.name),
            createdAt: Date.now(),
          },
          directory,
        )
      }
      if (directory) {
        const { recordMetrics } = await import("./evaluate/metrics.js")
        recordMetrics(
          directory,
          techniques.length > 0
            ? { domain: "c6-technique", key: "technique.retrieved", delta: techniques.length, chapter: chapterNumber }
            : { domain: "c6-technique", key: "technique.search.empty", delta: 1, chapter: chapterNumber },
        )
      }
    } catch {
      // 技法库不可用时静默降级，不影响正常写作
      techniques = []
    }
  }

  return {
    storySpine: novel.story_spine ?? null,
    novelTitle: novel.title,
    genre: novel.genre,
    synopsis: novel.synopsis,

    activeCharacters,
    departedCharacters,

    volumeSummary,
    recentChapterSummaries,
    segmentSummaries,

    plotThreads: plotThreads.map((t) => ({
      title: t.title,
      status: t.status,
      priority: t.priority,
      description: t.description,
    })),
    foreshadowing: foreshadowingEntries.map((f) => ({
      id: f.id,
      content: f.content,
      state: f.state,
      plantedChapterId: f.planted_chapter_id,
    })),

    styleGuide: styleGuideRow
      ? {
          rules: parseStyleRules(styleGuideRow.rules),
          tone: styleGuideRow.tone,
          pov: styleGuideRow.pov,
          tense: styleGuideRow.tense,
          anchors: parseStyleAnchors(styleGuideRow.anchors),
        }
      : null,
    genreRules,
    styleGuideTruncated: false,

    // P4b: 书稿分层写作规范（远→近序；卷号取当前章所属卷，无卷书稿只有 book/chapter 两层）
    instructions: discoverInstructions(
      directory,
      currentChapter?.volume_id
        ? (volumeList.find((v) => v.id === currentChapter.volume_id)?.order ?? null)
        : null,
      chapterNumber,
    ),
    instructionsTruncated: false,

    // P5: 世界观硬约束
    worldEntries: worldEntries.map((w) => ({
      id: w.id,
      category: w.category,
      title: w.title,
      content: w.content,
    })),
    volumeList: volumeList.map((v) => ({
      order: v.order,
      title: v.title,
      summary: v.summary,
    })),
    relationships,
    protectedRelationships: [],
    relationshipContextTruncated: false,
    activeArcs,
    worldEntryIndex: [],
    recalledHistory: [],
    chapterOutline: null,

    prevChapterTail,
    targetWordCount,
    targetWordCountMax,
    targetWordCountMaxIgnored,
    techniques,
  }
}

// ── 快照工具输出序列化 ──

export interface SnapshotToolOutput {
  output: string
  metadata: {
    character_count: number
    plot_thread_count: number
    technique_count: number
    candidate_count: number
    injection_enabled?: boolean
    active_technique_count?: number
    active_technique_ids?: string[]
    active_count?: number
    active_ids?: string[]
    content_nature?: "general" | "adult"
    relationship_context_truncated: boolean
    /** 技法池摘要（pipeline 尚无激活状态时） */
    technique_pool_count?: number
    technique_pool_ids?: string[]
    /** 仅编排方调用时返回：激活集合的原始 instruction 摘要（供 auditor 传参） */
    active_technique_briefs?: Array<{ id: string; name: string; instruction: string; source: "active" }>
    /** 已激活的整合写作要点 */
    guidance?: string | null
  }
}

export interface SnapshotTechniqueOptions {
  injectionEnabled?: boolean
  /** 兼容旧路径：已激活推荐卡（完整 RetrievedTechnique）。 */
  activeTechniques?: RetrievedTechnique[]
  /** 已激活的整合写作要点（guidance）。 */
  guidance?: string | null
  /** 已激活技法 id/名称清单（不展开原始 instruction）。 */
  activatedTechniques?: Array<{ id: string; name: string }>
  /** pipeline 尚未激活时的技法池摘要（计数 + id 列表）。 */
  techniquePool?: { count: number; ids: string[] }
  /** 仅编排方调用时返回的 active_technique_briefs（id/name/instruction/source）。 */
  activeTechniqueBriefs?: Array<{ id: string; name: string; instruction: string; source: "active" }>
  /** shadow 模式下 writer/reviser 不接收任何可用于写作的技法内容。 */
  hideTechniques?: boolean
  /** 本次快照采用的章节内容性质（供 pipeline 原样传播给 writer/reviser 技法工具）。 */
  contentNature?: "general" | "adult"
}

/**
 * 将 assembleSnapshot 产出的快照序列化为 assemble_context_snapshot 工具的文本输出。
 * 纯渲染：推荐/激活集合由调用方按运行时配置与当前章节传入，候选段与激活段严格区分。
 */
export function formatSnapshotToolOutput(
  snapshot: NonNullable<Awaited<ReturnType<typeof assembleSnapshot>>>,
  hookStats: { hooks: Array<{ hookType: string }>; warning?: string | null },
  options?: SnapshotTechniqueOptions,
): SnapshotToolOutput {
  const lines: string[] = [`小说：${snapshot.novelTitle}（${snapshot.genre}）`, `梗概：${snapshot.synopsis}`]
  if (snapshot.storySpine) {
    lines.push("")
    lines.push("═══ 故事主轴 ═══")
    lines.push(snapshot.storySpine.trimEnd())
  }
  if (snapshot.chapterOutline) {
    lines.push("")
    lines.push("═══ 本章大纲 ═══")
    lines.push(snapshot.chapterOutline)
  }
  if (snapshot.sceneChecklist) {
    lines.push("")
    lines.push("═══ 章纲场景硬约束清单 ═══")
    lines.push("本章正文必须逐场景落实以下清单。清单与字数、角色白名单同为硬约束。")
    lines.push(snapshot.sceneChecklist)
  }
  if (snapshot.activeCharacters.length > 0) {
    lines.push("活跃角色：")
    for (const c of snapshot.activeCharacters) {
      lines.push(`- ${c.name}（${c.role}）：${c.description}`)
      if (c.aliases && c.aliases.length > 0) {
        lines.push(`  称谓：${c.aliases.join("、")}（与正式名 ${c.name} 指向同一人物）`)
      }
      lines.push(...activeCharacterProfileLines(c))
      const stateParts = [c.location ? `位置：${c.location}` : "", c.mood ? `情绪：${c.mood}` : ""].filter(Boolean)
      if (stateParts.length > 0) lines.push(`  ${stateParts.join(" | ")}`)
    }
  }
  if (snapshot.recentChapterSummaries.length > 0) {
    lines.push("最近章节摘要：")
    lines.push("⚠️ 以下 [内部参照: 章N] 标注仅供编排参照，不得写入正文；正文中禁止使用「第N章」等控制层坐标作为叙事时间。")
    for (const ch of snapshot.recentChapterSummaries) {
      lines.push(`- [内部参照: 章${ch.chapterOrder}] ${ch.chapterTitle}：${ch.summary}`)
      // 结构化情绪转移条目（observer 摘要三要素之一；旧摘要无该条目时降级为纯摘要行）
      const moodShifts = extractMoodShifts(ch.keyEvents)
      if (moodShifts.length > 0) {
        lines.push(`  情绪转移：${moodShifts.join("；")}`)
      }
    }
  }
  if (snapshot.segmentSummaries.length > 0) {
    lines.push("")
    lines.push("═══ 早期章节段摘要（每 20 章的压缩记忆，细节可调用 recall_history 深挖）═══")
    for (const s of snapshot.segmentSummaries) {
      lines.push(`- [内部参照: 章${s.startChapter}-${s.endChapter}]`)
      lines.push(s.summary)
    }
  }
  if (snapshot.recalledHistory.length > 0) {
    lines.push("")
    lines.push("═══ 召回历史（与本章相关的前文摘要）═══")
    for (const r of snapshot.recalledHistory) {
      const tag = r.matchedBy === "foreshadow" ? "伏笔" : r.matchedBy === "fts" ? "检索" : "实体"
      lines.push(`- [内部参照: 章${r.chapterOrder}·${tag}] ${r.chapterTitle}：${r.summary}`)
  if (r.keyEvents.length > 0) { const safeEvents = r.keyEvents.map((e) => e.replace(/第\d+章/g, "").trim()).filter(Boolean); if (safeEvents.length > 0) lines.push(`  事件：${safeEvents.join("、")}`) }
    }
  }
  if (snapshot.plotThreads.length > 0) {
    lines.push("剧情线索：")
    for (const t of snapshot.plotThreads) lines.push(`- ${t.title}（${t.status}）`)
  }
  if (snapshot.foreshadowing.length > 0) {
    lines.push("伏笔：")
    for (const f of snapshot.foreshadowing) lines.push(`- [${f.id}] ${f.content}（${f.state}）`)
  }
  if (snapshot.activeArcs.length > 0) {
    lines.push("")
    lines.push("═══ 结构线/弧光（本章需推进）═══")
    const typeLabel: Record<string, string> = { narrative: "主线", character: "角色弧", subplot: "支线" }
    const beatLabel: Record<string, string> = {
      setup: "开场", rising: "升温", turn: "转折", midpoint: "中点",
      crisis: "危机", climax: "高潮", resolution: "结局", note: "备注",
    }
    for (const arc of snapshot.activeArcs) {
      const target = arc.targetCharacterName ? ` [角色:${arc.targetCharacterName}]` : ""
      lines.push(`- [${typeLabel[arc.arcType] ?? arc.arcType}] ${arc.title}${target}：${arc.summary || "（无摘要）"}`)
      let nextTargetShown = false
      for (const b of arc.beats) {
        const ch = b.chapterOrder != null ? `[内部参照: 章${b.chapterOrder}]` : "未锚定章节"
        const landed = b.status === "drafted"
        const isNextTarget = !landed && arc.beatProgress.nextUndrafted?.id === b.id
        if (isNextTarget) nextTargetShown = true
        const marker = landed ? "✅" : "○"
        const targetTag = isNextTarget ? " 👉本章推进目标" : ""
        lines.push(`    · ${marker}${targetTag} [${beatLabel[b.kind] ?? b.kind}] ${ch} ${b.label}`)
      }
      if (arc.beatProgress.nextUndrafted != null && !nextTargetShown) {
        const nb = arc.beatProgress.nextUndrafted
        lines.push(`    · 👉本章推进目标 [${beatLabel[nb.kind] ?? nb.kind}]（未在展示窗口内） ${nb.label}`)
      }
      if (arc.status === "active" && (arc.arcType === "narrative" || arc.arcType === "subplot")) {
        const remaining = arc.beatProgress.total - arc.beatProgress.drafted
        if (remaining >= 2) lines.push(`    ⚠️ 本章不得完结该事件（尚有 ${remaining} 个未落地节点）`)
        else if (remaining === 1) lines.push("    ⚠️ 该事件仅剩最后一个未落地节点，本章可完结")
      }
    }
  }
  if (snapshot.styleGuide) {
    lines.push(
      `风格：基调=${snapshot.styleGuide.tone ?? "无"} 视角=${snapshot.styleGuide.pov ?? "无"} 时态=${snapshot.styleGuide.tense ?? "无"}`,
    )
    lines.push(...styleGuideRuleLines(snapshot.styleGuide, snapshot.styleGuideTruncated))
  }
  // ── P4b: 书稿分层写作规范（全书 → 卷 → 章，近者优先） ──
  // 与 protectedRelationships 同例：历史测试构造的 packet 可能缺该字段，运行时兜底空数组
  const instructions = snapshot.instructions ?? []
  if (instructions.length > 0 || snapshot.instructionsTruncated) {
    lines.push("")
    lines.push("═══ 写作规范（分层：全书 → 卷 → 章，近者优先）═══")
    lines.push(...instructionLines(instructions, snapshot.instructionsTruncated ?? false))
  }
  // ── P5: 世界观硬约束（writer 必须严格遵守的权威来源） ──
  if (snapshot.worldEntries.length > 0) {
    lines.push("")
    lines.push("═══ 世界观硬约束（P5 权威来源）═══")
    lines.push("⚠️ 以下设定是本章创作的硬约束：等级称谓、力量体系、制度名称、势力名等必须逐字遵循；")
    lines.push("   已列出的概念不得自创变体；未列出的概念如需新增须在 observer 提取时显式 propose 为新 world_entry。")
    for (const w of snapshot.worldEntries) {
      lines.push(`- [${w.category}] ${w.title}`)
      if (w.content) lines.push(`  ${w.content}`)
    }
  }
  if (snapshot.worldEntryIndex.length > 0) {
    const byCategory = new Map<string, string[]>()
    for (const item of snapshot.worldEntryIndex) {
      byCategory.set(item.category, [...(byCategory.get(item.category) ?? []), item.title])
    }
    lines.push("")
    lines.push("═══ 世界观导览（仅标题，需要全文时调用 recall_history 或 check_novel_settings）═══")
    for (const [cat, titles] of byCategory) {
      lines.push(`${cat}：${titles.join("、")}`)
    }
  }
  if (snapshot.volumeList.length > 0) {
    lines.push("")
    lines.push("═══ 卷纲（章节归属参考）═══")
    for (const v of snapshot.volumeList) {
      lines.push(`- [内部参照: 卷${v.order}] ${v.title}：${v.summary}`)
    }
  }
  if (snapshot.characterBindingView?.characters.length) {
    lines.push("")
    lines.push("═══ 命名角色白名单（硬约束）═══")
    lines.push("⚠️ 叙事主体必须使用以下正式角色名或明确绑定其称谓；章纲明确新增角色时除外。")
    for (const character of snapshot.characterBindingView.characters) {
      const tags = [
        character.active ? "活跃" : null,
        character.outlineRelevant ? "章纲相关" : null,
        character.aliases && character.aliases.length > 0 ? `称谓：${character.aliases.join("、")}` : null,
      ].filter(Boolean)
      lines.push(`- ${character.name}${tags.length > 0 ? `（${tags.join("；")}）` : ""}`)
    }
    const aliasBindings = snapshot.characterBindingView.aliasBindings ?? []
    if (aliasBindings.length > 0) {
      const bindings = aliasBindings.map((binding) => `${binding.alias} → ${binding.characterName}`).join("；")
      lines.push(`称谓绑定：${bindings}`)
    }
    if (snapshot.characterBindingView.kinshipBindings.length > 0) {
      const kinshipBindings = snapshot.characterBindingView.kinshipBindings
        .map((binding) => `${binding.term} → ${binding.characterName}`)
        .join("；")
      lines.push(`亲属称谓绑定：${kinshipBindings}`)
    }
    const ambiguousAliases = snapshot.characterBindingView.ambiguousAliases ?? []
    if (ambiguousAliases.length > 0) {
      lines.push(`未解析称谓：${[...ambiguousAliases, ...snapshot.characterBindingView.ambiguousKinshipTerms].join("、")}`)
    } else if (snapshot.characterBindingView.ambiguousKinshipTerms.length > 0) {
      lines.push(`未解析称谓：${snapshot.characterBindingView.ambiguousKinshipTerms.join("、")}`)
    }
  }
  if ((snapshot.protectedRelationships ?? []).length > 0) {
    lines.push("")
    lines.push("═══ 受保护角色关系（硬约束）═══")
    lines.push("⚠️ 以下正式关系是本章创作的硬约束；必须使用既有角色名，不得虚构新人物来承载关系。")
    for (const r of snapshot.protectedRelationships) {
      const direction = r.directionResolved ? r.directionText : `${r.charAName} ↔ ${r.charBName}（${r.type || "未分类"}；方向未解析）`
      lines.push(`- ${direction}`)
      lines.push(`  原始类型：${r.type || "未分类"}${r.description ? `；描述：${r.description}` : ""}`)
      if (r.kinshipBindings.length > 0) {
        lines.push(`  称谓绑定：${r.kinshipBindings.map((b) => `${b.term} → ${b.characterName}`).join("；")}`)
      }
      if (r.unresolvedKinshipTerms.length > 0) {
        lines.push(`  未解析称谓：${r.unresolvedKinshipTerms.join("、")}`)
      }
    }
    if (snapshot.relationshipContextTruncated) {
      lines.push("⚠️ relationship_context_truncated：相关关系超出保护容量，仅保留最高优先级关系。")
    }
  }
  if (snapshot.relationships.length > 0) {
    lines.push("")
    lines.push("═══ 角色关系 ═══")
    for (const r of snapshot.relationships) {
      lines.push(`- ${r.charAName} ↔ ${r.charBName}（${r.type || "未分类"}）：${r.description || "—"}`)
    }
  }
  if (snapshot.targetWordCount != null) {
    const lower = snapshot.targetWordCount
    if (snapshot.targetWordCountMax != null) {
      const upper = snapshot.targetWordCountMax
      lines.push(`目标字数：每章下限 ${lower} / 上限 ${upper} 字——正文必须在 ${lower}–${upper} 字区间内，低于或高于都会被 write_chapter 拒绝`)
    } else {
      const invalidNote = snapshot.targetWordCountMaxIgnored ? "（上限非法已忽略，按不设上限执行）" : ""
      lines.push(`目标字数：每章至少 ${lower} 字，不设上限${invalidNote}——write_chapter 会拒绝低于此字数的章节；剧情需要时可以写长，但严禁注水凑数`)
    }
  }
  if (snapshot.prevChapterTail) {
    lines.push(
      `上一章结尾原文（本章必须从该时间点之后展开，严禁重复或重演前文已发生的内容）：\n${snapshot.prevChapterTail}`,
    )
  }
  if (hookStats.hooks.length > 0) {
    const recent = hookStats.hooks
      .slice(0, 5)
      .map((h) => h.hookType)
      .join(" → ")
    lines.push(`最近钩子使用：${recent}`)
  }
  if (hookStats.warning) lines.push(`⚠️ 钩子轮换警告：${hookStats.warning}`)
  // ── P7: 已激活指导段（guidance + id/名称清单）/ 池摘要段 / 未激活候选段分离 ──
  const hideTechniques = options?.hideTechniques === true
  const legacyActive = hideTechniques ? [] : (options?.activeTechniques ?? [])
  const activated = hideTechniques ? [] : (options?.activatedTechniques ?? [])
  const pool = hideTechniques ? undefined : options?.techniquePool
  const guidance = hideTechniques ? undefined : options?.guidance
  const activeIds = new Set([
    ...legacyActive.map((item) => item.entry.id),
    ...activated.map((item) => item.id),
  ])
  const candidates = hideTechniques
    ? []
    : snapshot.techniques.filter((item) => !activeIds.has(item.entry.id)).slice(0, 5)
  if (!hideTechniques) {
    const hasGuidance = typeof guidance === "string" && guidance.trim().length > 0
    if ((options?.guidance !== undefined || options?.activatedTechniques !== undefined) && (hasGuidance || activated.length > 0)) {
      lines.push("")
      lines.push("═══ 写作技法指导（已激活，可交付 writer/reviser）═══")
      if (hasGuidance) lines.push(guidance.trimEnd())
      if (activated.length > 0) {
        lines.push("")
        lines.push("已激活技法（id / 名称；完整指令按需 read_technique）：")
        lines.push(...activated.map((item) => `- [${item.id}] ${item.name}`))
      }
    } else if (legacyActive.length > 0) {
      lines.push("")
      lines.push("═══ 本章推荐技法（已激活，可交付 writer/reviser）═══")
      lines.push(...formatTechniqueGuidanceLines(legacyActive))
    }
    if (pool) {
      lines.push("")
      lines.push("═══ 技法池摘要（尚未激活；仅供 pipeline 指派 curator 精挑，严禁直接作为 writer 正文指令）═══")
      lines.push(`池计数：${pool.count}`)
      lines.push(`池内 id：${pool.ids.join(", ")}`)
    }
    if (candidates.length > 0) {
      lines.push("")
      lines.push("═══ 技法候选（未激活；仅供 pipeline 评估与 auditor 反馈，严禁直接作为 writer 正文指令）═══")
      lines.push(...formatTechniquesForShadow(candidates))
    }
  }
  const activeIdsOut = hideTechniques
    ? []
    : [...legacyActive.map((item) => item.entry.id), ...activated.map((item) => item.id)]
  const activeCount = activeIdsOut.length
  if (options && (options.injectionEnabled !== undefined || options.contentNature)) {
    lines.push("", "═══ 运行时状态（必须遵守）═══")
    if (options.injectionEnabled !== undefined) lines.push(`injection_enabled: ${options.injectionEnabled}`)
    if (options.contentNature) lines.push(`content_nature: ${options.contentNature}`)
    if (options.activeTechniqueBriefs && options.activeTechniqueBriefs.length > 0) {
      lines.push("active_technique_briefs（原始指令，auditor 对照用）：")
      for (const brief of options.activeTechniqueBriefs) {
        lines.push(`- [${brief.id}] ${brief.name}（${brief.source}）：${brief.instruction}`)
      }
    }
  }
  return {
    output: lines.join("\n"),
    metadata: {
      character_count: snapshot.activeCharacters.length,
      plot_thread_count: snapshot.plotThreads.length,
      technique_count: hideTechniques ? 0 : snapshot.techniques.length,
      candidate_count: candidates.length,
      ...(options?.injectionEnabled !== undefined ? { injection_enabled: options.injectionEnabled } : {}),
      active_technique_count: activeCount,
      active_technique_ids: activeIdsOut,
      active_count: activeCount,
      active_ids: activeIdsOut,
      ...(options?.contentNature ? { content_nature: options.contentNature } : {}),
      ...(pool ? { technique_pool_count: pool.count, technique_pool_ids: pool.ids } : {}),
      ...(!hideTechniques && options?.activeTechniqueBriefs !== undefined
        ? { active_technique_briefs: options.activeTechniqueBriefs }
        : {}),
      ...(options?.guidance !== undefined ? { guidance: options.guidance } : {}),
      relationship_context_truncated: snapshot.relationshipContextTruncated ?? false,
    },
  }
}

/**
 * 加载题材模板的规则
 *
 * 从题材模板文件中动态导入 rules 数组。
 * 如果题材不在映射表中或导入失败，返回空数组。
 *
 * @param genre 中文题材名
 * @returns 规则字符串数组
 */
async function loadGenreRules(genre: string): Promise<string[]> {
  const moduleName = GENRE_MODULE_MAP[genre]
  if (!moduleName) return []

  try {
    const mod = (await import(`./genres/${moduleName}.js`)) as { rules?: readonly string[] }
    if (mod.rules && Array.isArray(mod.rules)) {
      return mod.rules.map(String)
    }
  } catch {
    // 题材模板文件不存在或导入失败，返回空数组
  }

  return []
}
