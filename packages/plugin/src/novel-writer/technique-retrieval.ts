import {
  canonicalSceneIntersection,
  type RetrievedTechnique,
  type TechniqueEntry,
  type TechniqueLevel,
  type TechniquePurpose,
  type TechniqueStatus,
} from "./technique.js"
import { trimTechniquesToBudget } from "./technique-inject.js"

export interface TechniqueRetrievalInput {
  novelId?: string | null
  query?: string
  contextText?: string
  sceneType?: string
  sceneTypes?: string[]
  level?: TechniqueLevel
  purpose?: TechniquePurpose
  status?: TechniqueStatus
  minConfidence?: number
  allowAdult?: boolean
  limit?: number
  /** 按需问题检索只保留达到实质相关信号的候选；快照候选池不走此门槛。 */
  requireRelevance?: boolean
}

export interface TechniqueRetrievalSignals {
  /** 历史反馈正向成功率（0-1），缺省以 confidence 代替。 */
  feedbackSuccess?: ReadonlyMap<string, number>
  /** 当前卷/近 14 章已激活或使用次数，用于饱和度降权。 */
  saturationCount?: ReadonlyMap<string, number>
  /** FTS5 命中度（0-1），用于补强中文长查询的词项相关度。 */
  ftsMatch?: ReadonlyMap<string, number>
}

const DEFAULT_LIMIT = 10
const EXPLORATION_SLOTS = 2

const SCENE_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ["action", /战斗|冲突|对决|打斗|交战|动作|追逐|厮杀/],
  ["dialogue", /对话|谈判|交谈|质问|争论|争吵|洽谈/],
  // 不把「场景」当关键词：章纲的「### 场景 N」结构标题或场景清单会让每章都被误判为 description
  ["description", /描写|环境|风景|氛围|景物/],
  ["suspense", /悬念|谜团|线索|伏笔|悬疑|调查|谜案/],
  ["emotion_shift", /情感|回忆|内心|情绪|悲痛|欢喜|愤怒|告别|转折/],
  ["transition", /过渡|转场|时间流逝|时隔|数日后|多年后/],
]

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}

function bigramSet(value: string): Set<string> {
  const normalized = normalizeText(value)
  if (normalized.length < 2) return new Set(normalized.length === 1 ? [normalized] : [])
  return new Set(Array.from({ length: normalized.length - 1 }, (_, index) => normalized.slice(index, index + 2)))
}

function lexicalMatch(queryText: string, entryText: string): number {
  if (queryText.trim().length === 0) return 0
  const query = bigramSet(queryText.slice(0, 1200))
  if (query.size === 0) return 0
  const entry = bigramSet(entryText)
  let overlap = 0
  for (const term of query) {
    if (entry.has(term)) overlap++
  }
  return Math.min(1, overlap / Math.max(1, Math.min(query.size, 8)))
}

function entrySearchText(entry: TechniqueEntry): string {
  const evidence = entry.evidence.flatMap((item) => [item.annotation, item.excerpt]).filter(Boolean)
  return [
    entry.name,
    entry.principle,
    entry.instruction,
    entry.commonMisuse,
    entry.whenToUse ?? "",
    ...(entry.problemTags ?? []),
    ...entry.sceneTypes,
    ...evidence,
  ].join(" ")
}

function problemMatch(entry: TechniqueEntry, queryText: string): number {
  if (queryText.trim().length === 0) return 0
  const normalizedQuery = normalizeText(queryText)
  const terms = [entry.whenToUse ?? "", ...(entry.problemTags ?? [])].filter((term) => term.trim().length > 0)
  if (terms.length === 0) return 0
  let best = 0
  for (const term of terms) {
    const normalizedTerm = normalizeText(term)
    if (normalizedTerm.length > 0 && normalizedQuery.includes(normalizedTerm)) {
      best = 1
      break
    }
    const termBigrams = bigramSet(term)
    if (termBigrams.size === 0 || normalizedQuery.length === 0) continue
    const queryBigrams = bigramSet(queryText.slice(0, 1200))
    let overlap = 0
    for (const bigram of termBigrams) {
      if (queryBigrams.has(bigram)) overlap++
    }
    best = Math.max(best, Math.min(1, overlap / Math.max(1, Math.min(termBigrams.size, 4))))
  }
  return best
}

function requestedScenes(input: TechniqueRetrievalInput): string[] {
  if (input.sceneTypes && input.sceneTypes.length > 0) return [...new Set(input.sceneTypes)]
  return [input.sceneType ?? "general"]
}

function sceneMatch(entry: TechniqueEntry, scenes: string[]): { matched: boolean; exactScenes: string[]; general: boolean } {
  const canonical = canonicalSceneIntersection(entry.sceneTypes)
  const general = canonical.length === 0 || canonical.includes("general")
  const exactScenes = scenes.filter((scene) => scene !== "general" && canonical.includes(scene))
  const matched = scenes.includes("general") || general || exactScenes.length > 0
  return { matched, exactScenes, general }
}

function matchReason(
  exactScenes: string[],
  general: boolean,
  lexical: number,
  problem: number,
): string {
  const parts: string[] = []
  if (exactScenes.length > 0) parts.push(`场景：${exactScenes.join("+")}`)
  else if (general) parts.push("通用场景")
  if (problem >= 0.25) parts.push("问题标签匹配")
  if (lexical >= 0.08) parts.push("文本相关")
  return parts.length > 0 ? parts.join("；") : "综合置信度"
}

function setSimilarity(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  let overlap = 0
  for (const item of left) {
    if (right.has(item)) overlap++
  }
  return overlap / (left.size + right.size - overlap)
}

function dedupeRanked(items: RetrievedTechnique[]): RetrievedTechnique[] {
  type Candidate = {
    item: RetrievedTechnique
    name: string
    nameBigrams: Set<string>
    instructionText: string
    instruction: Set<string>
  }
  const describe = (item: RetrievedTechnique): Candidate => {
    const name = normalizeText(item.entry.name)
    const instructionText = normalizeText(item.entry.instruction)
    return {
      item,
      name,
      nameBigrams: bigramSet(name),
      instructionText,
      instruction: instructionText.length >= 10 ? bigramSet(instructionText) : new Set<string>(),
    }
  }
  // 先按规范化名称去重（保留相关性最高项），再按高度近似指令去重，避免同一条目的
  // 两种重复关系交叉时漏掉一种。
  const seenNames = new Set<string>()
  const uniqueNames: Candidate[] = []
  for (const item of items) {
    const candidate = describe(item)
    if (candidate.name.length > 0 && seenNames.has(candidate.name)) continue
    if (candidate.name.length > 0) seenNames.add(candidate.name)
    uniqueNames.push(candidate)
  }
  const kept: Candidate[] = []
  for (const candidate of uniqueNames) {
    const duplicate = kept.some((existing) => {
      if (candidate.instructionText.length >= 10 && existing.instructionText === candidate.instructionText) return true
      return (
        candidate.instruction.size > 0 &&
        existing.instruction.size > 0 &&
        setSimilarity(existing.instruction, candidate.instruction) >= 0.92 &&
        setSimilarity(existing.nameBigrams, candidate.nameBigrams) >= 0.5
      )
    })
    if (!duplicate) kept.push(candidate)
  }
  return kept.map((item) => item.item)
}

/** 自动预选与按需问题检索共用的“实质相关信号”判定。 */
function hasSubstantiveSignal(item: RetrievedTechnique): boolean {
  return item.sceneExact === true || (item.lexicalMatch ?? 0) >= 0.15 || (item.problemMatch ?? 0) >= 0.5
}

/**
 * 统一相关性排序：硬过滤后按文本相关、场景、问题标签、质量与饱和度评分。
 * 未验证新品保留尾部曝光位；全部输入均来自当前书或调用方明确的兼容测试集合。
 */
export function rankTechniques(
  entries: readonly TechniqueEntry[],
  input: TechniqueRetrievalInput,
  signals?: TechniqueRetrievalSignals,
): RetrievedTechnique[] {
  const limit = Math.max(0, input.limit ?? DEFAULT_LIMIT)
  if (limit === 0) return []
  const scenes = requestedScenes(input)
  const queryText = [input.query ?? "", input.contextText ?? ""].filter((text) => text.trim().length > 0).join(" ")

  const filtered = entries.flatMap((entry): RetrievedTechnique[] => {
    // 默认硬排除停用/归档；显式 status 过滤（如浏览归档条目）按精确状态取数。
    if (input.status === undefined) {
      if (entry.status === "archived" || entry.status === "retired") return []
    } else if (entry.status !== input.status) return []
    if (input.novelId && entry.novelId && entry.novelId !== input.novelId) return []
    if (input.minConfidence !== undefined && entry.confidence < input.minConfidence) return []
    if (input.allowAdult !== true && entry.scope === "adult") return []
    if (input.level !== undefined && entry.level !== input.level) return []
    const scene = sceneMatch(entry, scenes)
    if (!scene.matched) return []

    const lexical = Math.max(
      lexicalMatch(queryText, entrySearchText(entry)),
      signals?.ftsMatch?.get(entry.id) ?? 0,
    )
    const problem = problemMatch(entry, input.query ?? input.contextText ?? "")
    const sceneScore = scenes.includes("general") ? 0.55 : scene.exactScenes.length > 0 ? 1 : 0.55
    const feedback =
      signals?.feedbackSuccess?.get(entry.id) ??
      entry.confidence
    const quality = entry.confidence * 0.65 + feedback * 0.35
    const saturation = Math.min(0.25, (signals?.saturationCount?.get(entry.id) ?? 0) * 0.04)
    const matchScore = Math.max(
      0,
      0.45 * lexical + 0.25 * sceneScore + 0.15 * problem + 0.15 * quality - saturation,
    )
    const retrieved: RetrievedTechnique = {
      entry,
      matchScore,
      matchReason: matchReason(scene.exactScenes, scene.general, lexical, problem),
      matchedScenes: scene.exactScenes,
      sceneExact: scenes.includes("general") ? false : scene.exactScenes.length > 0,
      lexicalMatch: lexical,
      problemMatch: problem,
    }
    if (input.requireRelevance && (lexical < 0.15 && problem < 0.5)) return []
    return [retrieved]
  })

  const sorted = dedupeRanked(filtered.sort(
    (left, right) =>
      right.matchScore - left.matchScore ||
      right.entry.confidence - left.entry.confidence ||
      right.entry.createdAt - left.entry.createdAt ||
      left.entry.id.localeCompare(right.entry.id),
  ))
  const fresh = sorted
    .filter((item) => item.entry.status === "unverified")
    .sort((left, right) => right.entry.createdAt - left.entry.createdAt || left.entry.id.localeCompare(right.entry.id))
    .slice(0, Math.min(EXPLORATION_SLOTS, limit))
  const freshIds = new Set(fresh.map((item) => item.entry.id))
  const head = sorted
    .filter((item) => !freshIds.has(item.entry.id))
    .slice(0, Math.max(0, limit - fresh.length))
  return [...head, ...fresh]
}

/** 自动推荐只接受实质信号；general 通配或纯置信度不足以触发。 */
export function selectAutoRecommendedWithStats(
  ranked: readonly RetrievedTechnique[],
  limit = 3,
): { items: RetrievedTechnique[]; trimmedByBudget: number } {
  const substantive = ranked.filter(hasSubstantiveSignal)
  const budgeted = trimTechniquesToBudget(substantive)
  return {
    items: budgeted.kept.slice(0, Math.max(0, limit)),
    trimmedByBudget: budgeted.trimmed.length,
  }
}


/**
 * 从章节标题、大纲与场景清单推断多场景并集；整书 synopsis 不参与每章场景类型判定。
 */
export function inferChapterSceneTypes(
  chapterTitle: string | undefined,
  chapterOutline: string | null | undefined,
  sceneChecklist?: string | null,
): string[] {
  const text = [chapterOutline ?? "", sceneChecklist ?? "", chapterTitle ?? ""].join("\n")
  const scenes = SCENE_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([scene]) => scene)
  return scenes.length > 0 ? scenes : ["general"]
}
