/**
 * 全书续写基线蒸馏与存量技法性质重判（import-continuation-consistency D2 / D6）。
 *
 * 纯函数 + 注入式 LLM：不依赖宿主 Provider，供 opennovel 同步 worker、CLI 与测试复用。
 * 合并遵循非破坏原则：人工填写或修改过的 style_guide / character.profile 字段永不覆盖。
 */
import { and, asc, eq, isNull, or } from "drizzle-orm"
import {
  ChapterSummaryTable,
  ChapterTable,
  CharacterTable,
  CharacterStateTable,
  normalizeStyleRules,
  NovelTable,
  parseCharacterAliases,
  parseCharacterProfile,
  serializeCharacterProfile,
  StyleGuideTable,
  CHARACTER_PROFILE_DIMENSIONS,
  withTransaction,
  type CharacterProfile,
  type Db,
} from "./session-store.js"
import { updateTechniqueScope } from "./technique-store.js"
import { resolveCharacterByNameOrAlias } from "./character-resolver.js"
import { TechniqueTable } from "./session-store.js"

/** 全书基线蒸馏输入语料总字数硬上限（章节摘要 + 代表章节抽样 + 线索合计）。 */
export const BASELINE_CORPUS_CHAR_CAP = 16000
/** 单条文风锚点字数范围。 */
const ANCHOR_MIN_CHARS = 20
const ANCHOR_MAX_CHARS = 300
/** 代表台词字数范围。 */
const QUOTE_MIN_CHARS = 4
const QUOTE_MAX_CHARS = 120
/** 单批重判技法条数。 */
const RESCOPE_BATCH_SIZE = 10

export interface StyleAnchor {
  chapter_id: string
  chapter_order: number
  excerpt: string
}

interface StyleBaselineMeta {
  generated_at: number
  source_fingerprint: string
  ai_keys: string[]
  ai_values: Record<string, string>
}

interface BaselineDistillation {
  style: {
    tone: string
    pov: string
    tense: string
    rules: Record<string, string>
    anchors: Array<{ chapter_order: number; excerpt: string }>
  }
  characters: Array<{
    name: string
    appearance: string
    speech: string
    tone: string
    personality: string
    mannerism: string
    quote: string
  }>
  final_states: Array<{
    name: string
    location: string
    mood: string
    summary: string
    active: boolean
  }>
}

export interface BaselinePromptContext {
  prompt: string
  lastChapterId: string
  lastChapterOrder: number
  missingSummaryChapters: number[]
  corpusChars: number
  sourceFingerprint: string
}

export interface ContinuationBaselineResult {
  styleRulesWritten: number
  anchorsWritten: number
  anchorsDropped: number
  charactersUpdated: number
  quotesDropped: number
  finalStatesWritten: number
  missingSummaryChapters: number[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const normalizeNewlines = (value: string) => value.replace(/\r\n?/g, "\n")

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

function parseJsonObject(raw: string, label: string): Record<string, unknown> {
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(`${label}输出不是合法 JSON`)
  }
  if (!isRecord(parsed)) throw new Error(`${label}输出必须是 JSON 对象`)
  return parsed
}

function parseStyleMeta(raw: string | null): StyleBaselineMeta | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.ai_keys) || !isRecord(parsed.ai_values)) return null
    return {
      generated_at: typeof parsed.generated_at === "number" ? parsed.generated_at : 0,
      source_fingerprint: typeof parsed.source_fingerprint === "string" ? parsed.source_fingerprint : "",
      ai_keys: parsed.ai_keys.filter((k): k is string => typeof k === "string"),
      ai_values: Object.fromEntries(
        Object.entries(parsed.ai_values).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      ),
    }
  } catch {
    return null
  }
}

function parseAnchors(raw: string | null): StyleAnchor[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (!isRecord(item) || typeof item.chapter_id !== "string" || typeof item.excerpt !== "string") return []
      return [
        {
          chapter_id: item.chapter_id,
          chapter_order: typeof item.chapter_order === "number" ? item.chapter_order : 0,
          excerpt: item.excerpt,
        },
      ]
    })
  } catch {
    return []
  }
}

/**
 * 组装全书续写基线蒸馏 prompt：优先保留末章（判断章末状态）、首章与中部代表章原文抽样，
 * 再以剩余预算填入章节摘要（近章优先）与单章线索，总语料不超过 BASELINE_CORPUS_CHAR_CAP。
 */
export function buildContinuationBaselinePrompt(db: Db, novelId: string): BaselinePromptContext | null {
  const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).get()
  if (!novel) return null
  const chapters = db
    .select()
    .from(ChapterTable)
    .where(eq(ChapterTable.novel_id, novelId))
    .orderBy(asc(ChapterTable.order))
    .all()
    .filter((c) => c.content.trim().length > 0)
  if (chapters.length === 0) return null

  const summaries = db
    .select({
      chapter_id: ChapterSummaryTable.chapter_id,
      summary: ChapterSummaryTable.summary,
      key_events: ChapterSummaryTable.key_events,
      char_changes: ChapterSummaryTable.char_changes,
      baseline_clues: ChapterSummaryTable.baseline_clues,
    })
    .from(ChapterSummaryTable)
    .innerJoin(ChapterTable, eq(ChapterTable.id, ChapterSummaryTable.chapter_id))
    .where(eq(ChapterTable.novel_id, novelId))
    .all()
  const summaryByChapter = new Map(summaries.map((s) => [s.chapter_id, s]))
  const missingSummaryChapters = chapters
    .filter((c) => !summaryByChapter.get(c.id)?.summary.trim())
    .map((c) => c.order)

  const styleGuide = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelId)).get()
  const characters = db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelId)).all()

  let budget = BASELINE_CORPUS_CHAR_CAP
  const sections: string[] = []

  // 1. 角色与既有风格（固定开销，超限截断）
  const charLines = characters.slice(0, 20).map((c) => {
    const profile = parseCharacterProfile(c.profile)
    const filled = Object.entries(profile)
      .filter(([k, v]) => k !== "extensions" && typeof v === "string" && v.length > 0)
      .map(([k, v]) => `${k}=${v}`)
    const aliases = parseCharacterAliases(profile, c.name)
    return `- ${c.name}（${c.role || "配角"}${c.status === "departed" ? "，已退场" : ""}）：${c.description.slice(0, 120)}${aliases.length > 0 ? "；称谓：" + aliases.join("、") : ""}${filled.length > 0 ? "；已有档案：" + filled.join("；").slice(0, 200) : ""}`
  })
  const fixedHeader = [
    `书名：《${novel.title}》 类型：${novel.genre}`,
    novel.synopsis ? `简介：${novel.synopsis.slice(0, 300)}` : "",
    styleGuide ? `既有风格：基调=${styleGuide.tone || "无"} 视角=${styleGuide.pov || "无"} 时态=${styleGuide.tense || "无"} 规则=${JSON.stringify(normalizeStyleRules(styleGuide.rules).rules).slice(0, 400)}` : "既有风格：未设置",
    "既有角色：",
    ...charLines,
  ].filter(Boolean).join("\n")
  sections.push(fixedHeader)
  budget -= fixedHeader.length

  // 2. 代表章节原文抽样（末章 > 首章 > 中部均布，合计不超过 11000 字）
  const picked = new Map<string, { chapter: (typeof chapters)[number]; excerpt: string }>()
  const last = chapters[chapters.length - 1]
  const first = chapters[0]
  const excerptOf = (content: string, cap: number, tailBias = false) => {
    if (content.length <= cap) return content
    return tailBias ? content.slice(0, Math.floor(cap / 2)) + "\n……（中略）……\n" + content.slice(-Math.ceil(cap / 2)) : content.slice(0, cap)
  }
  picked.set(last.id, { chapter: last, excerpt: excerptOf(last.content, 4000, true) })
  if (first.id !== last.id) picked.set(first.id, { chapter: first, excerpt: excerptOf(first.content, 2500) })
  const middleSlots = [0.3, 0.55, 0.8]
    .map((ratio) => chapters[Math.min(chapters.length - 1, Math.floor(chapters.length * ratio))])
    .filter((c) => !picked.has(c.id))
  for (const c of middleSlots.slice(0, 3)) {
    picked.set(c.id, { chapter: c, excerpt: excerptOf(c.content, 1800) })
  }
  let sampleBudget = Math.min(11000, Math.max(3000, budget - 3000))
  const sampleLines: string[] = []
  for (const { chapter, excerpt } of [...picked.values()].sort((a, b) => a.chapter.order - b.chapter.order)) {
    const slice = excerpt.slice(0, sampleBudget)
    if (slice.length === 0) break
    sampleBudget -= slice.length
    sampleLines.push(`【第${chapter.order}章《${chapter.title}》原文抽样】\n${slice}`)
  }
  sections.push(sampleLines.join("\n\n"))
  budget -= sampleLines.join("\n\n").length

  // 3. 章节摘要（近章优先，倒序收集后恢复正序）
  const summaryLines: string[] = []
  let summaryBudget = Math.max(0, budget - 2000)
  let summaryUsed = 0
  for (let i = chapters.length - 1; i >= 0 && summaryBudget > 0; i--) {
    const c = chapters[i]
    const s = summaryByChapter.get(c.id)
    if (!s || !s.summary.trim()) continue
    const events = Array.isArray(s.key_events) ? (s.key_events as unknown[]).filter((e): e is string => typeof e === "string").slice(0, 4) : []
    const line = `- 第${c.order}章《${c.title}》：${s.summary.slice(0, 220)}${events.length > 0 ? "（关键事件：" + events.join("；").slice(0, 160) + "）" : ""}`
    summaryBudget -= line.length
    summaryUsed += line.length
    summaryLines.unshift(line)
  }
  if (summaryLines.length > 0) {
    sections.push("【全书章节摘要】\n" + summaryLines.join("\n"))
  }

  // 4. 单章角色/文风线索聚合：严格在剩余语料额度内截断，保证总语料不超过 BASELINE_CORPUS_CHAR_CAP
  const clueCharCap = Math.min(
    1800,
    Math.max(0, BASELINE_CORPUS_CHAR_CAP - sections.join("\n\n").length - 16),
  )
  const clueLines: string[] = []
  for (const s of summaries.slice(-30)) {
    if (!s.baseline_clues) continue
    try {
      const clues: unknown = JSON.parse(s.baseline_clues)
      if (!isRecord(clues)) continue
      if (Array.isArray(clues.profile_clues)) {
        for (const p of clues.profile_clues.slice(0, 6)) {
          if (isRecord(p) && typeof p.name === "string") {
            const dims = ["appearance", "speech", "tone", "personality", "mannerism"]
              .flatMap((d) => typeof p[d] === "string" && p[d].trim() ? [`${d}=${p[d].slice(0, 60)}`] : [])
            if (dims.length > 0) clueLines.push(`- ${p.name}：${dims.join("；")}`)
          }
        }
      }
      if (Array.isArray(clues.style_clues)) {
        for (const st of clues.style_clues.slice(0, 4)) {
          if (typeof st === "string" && st.trim()) clueLines.push(`- 文风：${st.slice(0, 80)}`)
        }
      }
    } catch {
      // 忽略损坏线索
    }
  }
  if (clueLines.length > 0 && clueCharCap > 0) {
    sections.push("【逐章观察线索】\n" + clueLines.slice(0, 40).join("\n").slice(0, clueCharCap))
  }

  const corpus = sections.join("\n\n").slice(0, BASELINE_CORPUS_CHAR_CAP)
  const prompt = [
    "你是长篇小说续写基线蒸馏器。请根据以下全书摘要、代表章节原文抽样与既有设定，提炼供后续续写严格遵循的文风基线与人物档案。",
    corpus,
    "",
    "请只输出一个 JSON 对象（不要代码围栏、不要解释）：",
    JSON.stringify(
      {
        style: {
          tone: "整体基调（如冷峻克制/明快诙谐）",
          pov: "叙事人称与视角（如第三人称限知/第一人称）",
          tense: "时态（如过去时/现在时）",
          rules: {
            句式节奏: "长短句比例与节奏特征",
            对话占比: "对话与叙述的大致比例及对话排版习惯",
            描写密度: "环境/动作/心理描写的密度与偏好",
            叙事腔调: "叙述者口吻、修辞习惯与情感表达方式",
            章节收尾: "章节结尾的常见收束方式",
            禁忌表达: "原作中不会出现的表达或套路",
          },
          anchors: [{ chapter_order: last.order, excerpt: "从对应章节原文中逐字摘录的 50-200 字代表段落（禁止改写或编造）" }],
        },
        characters: [
          {
            name: "主要角色名（须与既有角色一致）",
            appearance: "身体特征/外貌标志（无依据留空）",
            speech: "说话习惯、口癖、句式与称呼方式",
            tone: "常用语气",
            personality: "核心性格与处事逻辑",
            mannerism: "习惯性动作",
            quote: "逐字摘自该书任意章节正文的代表台词（4-80 字，禁止编造）",
          },
        ],
        final_states: [
          { name: "主要角色名", location: "全书最后一章结束时的位置", mood: "当前情绪", summary: "末章结束时的处境、目标或悬念（80 字内）", active: true },
        ],
      },
      null,
      2,
    ),
    "约束：anchors 输出 2-3 条且 excerpt 必须逐字存在于对应 chapter_order 正文；characters 只输出主要角色（最多 8 人）；final_states 只输出末章仍在场的活跃角色；无文本依据的字段留空字符串，禁止套用通用网文模板。",
  ].join("\n")

  const fingerprintSource = chapters.map((c) => `${c.id}:${c.content.length}:${c.updated_at}`).join("|")
  return {
    prompt,
    lastChapterId: last.id,
    lastChapterOrder: last.order,
    missingSummaryChapters,
    corpusChars: corpus.length,
    sourceFingerprint: fingerprintSource,
  }
}

function parseBaselineDistillation(raw: string): BaselineDistillation {
  const record = parseJsonObject(raw, "续写基线蒸馏")
  const styleRaw = isRecord(record.style) ? record.style : {}
  const rulesRaw = isRecord(styleRaw.rules) ? styleRaw.rules : {}
  const rules = Object.fromEntries(
    Object.entries(rulesRaw)
      .map(([k, v]) => [k.trim().slice(0, 30), text(v, 300)] as const)
      .filter(([k, v]) => k.length > 0 && v.length > 0),
  )
  const anchors = Array.isArray(styleRaw.anchors)
    ? styleRaw.anchors.flatMap((item) => {
        if (!isRecord(item) || typeof item.chapter_order !== "number") return []
        const excerpt = text(item.excerpt, ANCHOR_MAX_CHARS)
        return excerpt.length >= ANCHOR_MIN_CHARS ? [{ chapter_order: item.chapter_order, excerpt }] : []
      }).slice(0, 3)
    : []
  const characters = Array.isArray(record.characters)
    ? record.characters.flatMap((item) => {
        if (!isRecord(item)) return []
        const name = text(item.name, 40)
        if (!name) return []
        return [{
          name,
          appearance: text(item.appearance, 150),
          speech: text(item.speech, 150),
          tone: text(item.tone, 80),
          personality: text(item.personality, 150),
          mannerism: text(item.mannerism, 120),
          quote: text(item.quote, QUOTE_MAX_CHARS),
        }]
      }).slice(0, 8)
    : []
  const finalStates = Array.isArray(record.final_states)
    ? record.final_states.flatMap((item) => {
        if (!isRecord(item)) return []
        const name = text(item.name, 40)
        if (!name) return []
        return [{
          name,
          location: text(item.location, 80),
          mood: text(item.mood, 40),
          summary: text(item.summary, 160),
          active: item.active !== false,
        }]
      }).slice(0, 8)
    : []
  return {
    style: {
      tone: text(styleRaw.tone, 80),
      pov: text(styleRaw.pov, 80),
      tense: text(styleRaw.tense, 40),
      rules,
      anchors,
    },
    characters,
    final_states: finalStates,
  }
}

/**
 * 将蒸馏结果非破坏合并入库：
 * - style_guide 空字段补齐；AI 规则键追踪（ai_keys/ai_values），仅更新未被人工改动的 AI 键；
 * - 角色 profile 逐维只补空，代表台词写入 extensions["代表台词"]（已存在不覆盖）；
 * - 末章角色状态按（角色+末章）幂等 upsert；文风锚点与代表台词逐字校验原文。
 */
export function applyContinuationBaseline(
  db: Db,
  novelId: string,
  rawOutput: string,
  context: Pick<BaselinePromptContext, "lastChapterId" | "lastChapterOrder" | "missingSummaryChapters" | "sourceFingerprint">,
): ContinuationBaselineResult {
  const distilled = parseBaselineDistillation(rawOutput)
  const chapters = db
    .select({ id: ChapterTable.id, order: ChapterTable.order, content: ChapterTable.content })
    .from(ChapterTable)
    .where(eq(ChapterTable.novel_id, novelId))
    .all()
  const chapterByOrder = new Map(chapters.map((c) => [c.order, c]))
  const normalizedContents = chapters.map((c) => normalizeNewlines(c.content))

  const validAnchors: StyleAnchor[] = []
  let anchorsDropped = 0
  for (const anchor of distilled.style.anchors) {
    const target = chapterByOrder.get(anchor.chapter_order)
    if (!target || !normalizeNewlines(target.content).includes(normalizeNewlines(anchor.excerpt))) {
      anchorsDropped++
      continue
    }
    validAnchors.push({ chapter_id: target.id, chapter_order: target.order, excerpt: anchor.excerpt })
  }

  const isTraceableQuote = (quote: string) =>
    quote.length >= QUOTE_MIN_CHARS && normalizedContents.some((content) => content.includes(normalizeNewlines(quote)))

  return withTransaction(db, (tx) => {
    const now = Date.now()
    const existing = tx.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelId)).get()
    const existingRules = normalizeStyleRules(existing?.rules ?? {}).rules
    const prevMeta = parseStyleMeta(existing?.baseline_meta ?? null)
    const nextRules = { ...existingRules }
    const nextAiValues: Record<string, string> = { ...prevMeta?.ai_values }
    const nextAiKeys = new Set(prevMeta?.ai_keys ?? [])
    let styleRulesWritten = 0

    for (const [key, value] of Object.entries(distilled.style.rules)) {
      const current = nextRules[key]
      if (current === undefined || current.trim() === "") {
        nextRules[key] = value
        nextAiKeys.add(key)
        nextAiValues[key] = value
        styleRulesWritten++
      } else if (nextAiKeys.has(key) && prevMeta?.ai_values[key] === current) {
        nextRules[key] = value
        nextAiValues[key] = value
        styleRulesWritten++
      } else {
        nextAiKeys.delete(key)
        delete nextAiValues[key]
      }
    }

    const existingAnchors = parseAnchors(existing?.anchors ?? null)
    const anchorsToWrite = existingAnchors.length > 0 ? existingAnchors : validAnchors
    const meta: StyleBaselineMeta = {
      generated_at: now,
      source_fingerprint: context.sourceFingerprint,
      ai_keys: [...nextAiKeys],
      ai_values: nextAiValues,
    }
    const styleValues = {
      tone: existing?.tone.trim() ? existing.tone : distilled.style.tone,
      pov: existing?.pov.trim() ? existing.pov : distilled.style.pov,
      tense: existing?.tense.trim() ? existing.tense : distilled.style.tense,
      rules: nextRules,
      anchors: anchorsToWrite.length > 0 ? JSON.stringify(anchorsToWrite) : null,
      baseline_meta: JSON.stringify(meta),
    }
    if (existing) {
      tx.update(StyleGuideTable).set(styleValues).where(eq(StyleGuideTable.id, existing.id)).run()
    } else {
      tx.insert(StyleGuideTable).values({ id: crypto.randomUUID(), novel_id: novelId, ...styleValues }).run()
    }

    const characters = tx.select().from(CharacterTable).where(eq(CharacterTable.novel_id, novelId)).all()
    let charactersUpdated = 0
    let quotesDropped = 0
    for (const item of distilled.characters) {
      const resolution = resolveCharacterByNameOrAlias(characters, item.name)
      if (resolution.status !== "resolved") continue
      const row = resolution.character
      const profile: CharacterProfile = parseCharacterProfile(row.profile)
      let changed = false
      for (const dim of CHARACTER_PROFILE_DIMENSIONS) {
        const incoming = item[dim]
        if (!profile[dim]?.trim() && incoming) {
          profile[dim] = incoming
          changed = true
        }
      }
      if (item.quote) {
        if (!isTraceableQuote(item.quote)) {
          quotesDropped++
        } else if (!profile.extensions?.["代表台词"]?.trim()) {
          profile.extensions = { ...profile.extensions, 代表台词: item.quote }
          changed = true
        }
      }
      if (changed) {
        tx.update(CharacterTable).set({ profile: serializeCharacterProfile(profile) }).where(eq(CharacterTable.id, row.id)).run()
        charactersUpdated++
      }
    }

    let finalStatesWritten = 0
    for (const state of distilled.final_states) {
      const stateResolution = resolveCharacterByNameOrAlias(characters, state.name)
      if (stateResolution.status !== "resolved") continue
      const row = stateResolution.character
      const existingState = tx
        .select({ id: CharacterStateTable.id })
        .from(CharacterStateTable)
        .where(and(eq(CharacterStateTable.character_id, row.id), eq(CharacterStateTable.chapter_id, context.lastChapterId)))
        .get()
      const values = { active: state.active ? 1 : 0, location: state.location, mood: state.mood, summary: state.summary }
      if (existingState) {
        tx.update(CharacterStateTable).set(values).where(eq(CharacterStateTable.id, existingState.id)).run()
      } else {
        tx.insert(CharacterStateTable)
          .values({ id: crypto.randomUUID(), character_id: row.id, chapter_id: context.lastChapterId, ...values })
          .run()
      }
      finalStatesWritten++
    }

    tx.update(NovelTable)
      .set({ continuation_baseline_at: now, updated_at: now })
      .where(eq(NovelTable.id, novelId))
      .run()

    return {
      styleRulesWritten,
      anchorsWritten: existingAnchors.length > 0 ? 0 : validAnchors.length,
      anchorsDropped,
      charactersUpdated,
      quotesDropped,
      finalStatesWritten,
      missingSummaryChapters: context.missingSummaryChapters,
    }
  })
}

export async function distillContinuationBaseline(
  db: Db,
  novelId: string,
  llm: (prompt: string) => Promise<string>,
): Promise<ContinuationBaselineResult | null> {
  const context = buildContinuationBaselinePrompt(db, novelId)
  if (!context) return null
  const raw = await llm(context.prompt)
  return applyContinuationBaseline(db, novelId, raw, context)
}

/**
 * 批量重判本书未审过的 adult 技法：仅保留成人专用技法，其余改回 general 并标记已重判。
 * 单批失败不标记该批，重跑从未审条目继续，幂等可续跑。
 */
export async function rescopeTechniques(
  db: Db,
  novelId: string,
  llm: (prompt: string) => Promise<string>,
  options?: { maxBatches?: number; directory?: string | null },
): Promise<{ reviewed: number; changedToGeneral: number; keptAdult: number; remaining: number }> {
  const maxBatches = options?.maxBatches ?? 5
  let reviewed = 0
  let changedToGeneral = 0
  let keptAdult = 0
  for (let batch = 0; batch < maxBatches; batch++) {
    const rows = db
      .select({
        id: TechniqueTable.id,
        name: TechniqueTable.name,
        principle: TechniqueTable.principle,
        instruction: TechniqueTable.instruction,
        evidence: TechniqueTable.evidence,
      })
      .from(TechniqueTable)
      .where(and(or(isNull(TechniqueTable.novel_id), eq(TechniqueTable.novel_id, novelId)), eq(TechniqueTable.scope, "adult"), isNull(TechniqueTable.scope_reviewed_at)))
      .limit(RESCOPE_BATCH_SIZE)
      .all()
    if (rows.length === 0) break

    const candidates = rows.map((r) => {
      let excerpts: string[] = []
      try {
        const parsed: unknown = JSON.parse(r.evidence)
        if (Array.isArray(parsed)) {
          excerpts = parsed.flatMap((e) => (isRecord(e) && typeof e.excerpt === "string" ? [e.excerpt.slice(0, 80)] : [])).slice(0, 2)
        }
      } catch {
        // 证据解析失败不影响按原理与指令判定
      }
      return { id: r.id, name: r.name, principle: r.principle.slice(0, 150), instruction: r.instruction.slice(0, 200), excerpts }
    })
    const raw = await llm([
      "你是写作技法内容性质审核器。请逐条判断下列技法是否【专门用于成人/情色场景描写】。",
      "判定标准：只有技法本身的操作指令专门指导情色/性场景写法时才判 adult；通用叙事、文笔、对话、节奏、悬念或人物塑造技法，即使证据出自成人情节，也一律判 general。",
      "候选列表：",
      JSON.stringify(candidates, null, 2),
      '只输出 JSON 数组，不要解释：[{"id":"技法id","scope":"general 或 adult"}]',
    ].join("\n"))
    const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
    const parsed: unknown = JSON.parse(trimmed)
    if (!Array.isArray(parsed)) throw new Error("技法性质重判输出必须是 JSON 数组")
    const verdictById = new Map<string, "general" | "adult">()
    for (const item of parsed) {
      if (isRecord(item) && typeof item.id === "string" && (item.scope === "general" || item.scope === "adult")) {
        verdictById.set(item.id, item.scope)
      }
    }
    for (const row of rows) {
      const verdict = verdictById.get(row.id) ?? "general"
      await updateTechniqueScope(row.id, verdict, options?.directory)
      reviewed++
      if (verdict === "general") changedToGeneral++
      else keptAdult++
    }
  }
  const remaining = db
    .select({ id: TechniqueTable.id })
    .from(TechniqueTable)
    .where(and(or(isNull(TechniqueTable.novel_id), eq(TechniqueTable.novel_id, novelId)), eq(TechniqueTable.scope, "adult"), isNull(TechniqueTable.scope_reviewed_at)))
    .all().length
  return { reviewed, changedToGeneral, keptAdult, remaining }
}
