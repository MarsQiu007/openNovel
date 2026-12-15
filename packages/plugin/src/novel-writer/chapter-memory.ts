/**
 * 单章派生记忆（import-continuation-consistency D1）：
 * AI 拆章落章、快速拆章整理与章节派生数据重建共用的归一化与事务内幂等落库。
 *
 * 摘要、结构化主轴与角色状态属可再生派生数据，随章直接落库（不走设定审阅收件箱）；
 * 角色言行与文风线索仅写入 chapter_summaries.baseline_clues，供全书续写基线蒸馏汇总。
 */
import { and, eq } from "drizzle-orm"
import { Schema } from "effect"
import {
  CharacterStateTable,
  CharacterTable,
  ChapterSummaryTable,
  computeFingerprint,
  ensureSegmentSummaries,
  NovelTable,
  scanEntityReferencesTx,
  StorySpineEntryTable,
  type Tx,
} from "./session-store.js"
import { syncChapterSummaryFts } from "./state-commit.js"
import { resolveCharacterByNameOrAlias } from "./character-resolver.js"

export const chapterMemorySchema = Schema.Struct({
  summary: Schema.String.annotate({ description: "本章摘要（150-250 字，不超过 300 字）" }),
  key_events: Schema.optional(Schema.Array(Schema.String)).annotate({ description: "关键事件，最多 6 条" }),
  char_changes: Schema.optional(Schema.Array(Schema.String)).annotate({ description: "人物变化（角色名：变化），最多 8 条" }),
  spine: Schema.optional(
    Schema.Array(
      Schema.Struct({
        content: Schema.String,
        kind: Schema.Literals(["chapter", "main", "subplot", "character", "foreshadow"]),
      }),
    ),
  ).annotate({ description: "结构化主轴条目，最多 4 条；缺省时由摘要自动生成 1 条" }),
  character_states: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        location: Schema.optional(Schema.String),
        mood: Schema.optional(Schema.String),
        summary: Schema.optional(Schema.String),
        active: Schema.optional(Schema.Boolean),
      }),
    ),
  ).annotate({ description: "本章末主要角色状态（仅引用已入库角色名），最多 8 人" }),
  profile_clues: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        appearance: Schema.optional(Schema.String),
        speech: Schema.optional(Schema.String),
        tone: Schema.optional(Schema.String),
        personality: Schema.optional(Schema.String),
        mannerism: Schema.optional(Schema.String),
        quote: Schema.optional(Schema.String),
      }),
    ),
  ).annotate({ description: "本章观察到的角色五维档案线索与原文代表台词，最多 8 人" }),
  style_clues: Schema.optional(Schema.Array(Schema.String)).annotate({ description: "本章句式/节奏/视角/描写习惯线索，最多 6 条" }),
})

export type ChapterMemory = {
  summary: string
  key_events: string[]
  char_changes: string[]
  spine: Array<{ content: string; kind: string }>
  character_states: Array<{ name: string; location: string; mood: string; summary: string; active: boolean }>
  profile_clues: Array<{
    name: string
    appearance: string
    speech: string
    tone: string
    personality: string
    mannerism: string
    quote: string
  }>
  style_clues: string[]
}

const SPINE_KINDS = new Set(["chapter", "main", "subplot", "character", "foreshadow"])
const normalizeNewlines = (value: string) => value.replace(/\r\n?/g, "\n")

const clampText = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : ""

const clampList = (value: unknown, maxItems: number, maxChars: number): string[] =>
  Array.isArray(value)
    ? value
        .map((item) => clampText(item, maxChars))
        .filter((item) => item.length > 0)
        .slice(0, maxItems)
    : []

/**
 * 归一化单章派生记忆：缺失或摘要为空时返回 null（不阻塞落章，留待升级补建）；
 * 代表台词必须能在落章正文中逐字追溯（换行归一化后），否则置空。
 */
export function normalizeChapterMemory(raw: unknown, chapterContent: string): ChapterMemory | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const summary = clampText(record.summary, 300)
  if (summary.length === 0) return null
  const normalizedContent = normalizeNewlines(chapterContent)

  const spine = Array.isArray(record.spine)
    ? record.spine
        .flatMap((item) => {
          if (typeof item !== "object" || item === null || Array.isArray(item)) return []
          const entry = item as Record<string, unknown>
          const content = clampText(entry.content, 120)
          if (content.length === 0) return []
          const rawKind = entry.kind === "plot" ? "subplot" : entry.kind
          const kind = typeof rawKind === "string" && SPINE_KINDS.has(rawKind) ? rawKind : "chapter"
          return [{ content, kind }]
        })
        .slice(0, 4)
    : []

  const characterStates = Array.isArray(record.character_states)
    ? record.character_states
        .flatMap((item) => {
          if (typeof item !== "object" || item === null || Array.isArray(item)) return []
          const entry = item as Record<string, unknown>
          const name = clampText(entry.name, 40)
          if (name.length === 0) return []
          return [
            {
              name,
              location: clampText(entry.location, 80),
              mood: clampText(entry.mood, 40),
              summary: clampText(entry.summary, 200),
              active: entry.active !== false,
            },
          ]
        })
        .slice(0, 8)
    : []

  const profileClues = Array.isArray(record.profile_clues)
    ? record.profile_clues
        .flatMap((item) => {
          if (typeof item !== "object" || item === null || Array.isArray(item)) return []
          const entry = item as Record<string, unknown>
          const name = clampText(entry.name, 40)
          if (name.length === 0) return []
          const rawQuote = clampText(entry.quote, 120)
          const quote = rawQuote.length > 0 && normalizedContent.includes(normalizeNewlines(rawQuote)) ? rawQuote : ""
          return [
            {
              name,
              appearance: clampText(entry.appearance, 120),
              speech: clampText(entry.speech, 120),
              tone: clampText(entry.tone, 80),
              personality: clampText(entry.personality, 120),
              mannerism: clampText(entry.mannerism, 120),
              quote,
            },
          ]
        })
        .slice(0, 8)
    : []

  return {
    summary,
    key_events: clampList(record.key_events, 6, 120),
    char_changes: clampList(record.char_changes, 8, 120),
    spine: spine.length > 0 ? spine : [{ content: summary.slice(0, 60), kind: "chapter" }],
    character_states: characterStates,
    profile_clues: profileClues,
    style_clues: clampList(record.style_clues, 6, 120),
  }
}

/**
 * 事务内幂等落库单章派生记忆：按章替换摘要与主轴、按（角色+章）upsert 状态、
 * 刷新实体引用、已关闭段摘要与摘要 FTS。调用方须已处于 withTransaction 内。
 */
/**
 * 同步刷新 novels.story_spine 兼容渲染缓存（与 state-commit 的「第N章：摘要」格式同构）。
 * 同章重跑锚点内替换保证幂等；乱序补写按章号插入到首个更大章号块之前；
 * 用户手写的无「第N章：」锚点主轴文本保留在最前，不被覆盖。
 */
function upsertStorySpineCacheTx(tx: Tx, novelId: string, chapterOrder: number, summary: string): void {
  const trimmed = summary.trim()
  if (chapterOrder <= 0 || !trimmed) return
  const [novel] = tx.select({ story_spine: NovelTable.story_spine }).from(NovelTable).where(eq(NovelTable.id, novelId)).all()
  const current = novel?.story_spine ?? ""
  const entry = `第${chapterOrder}章：${trimmed.slice(0, 120)}\n`
  const blockPattern = new RegExp(`第${chapterOrder}章：[\\s\\S]*?(?=第\\d+章：|$)`)
  let updated: string
  if (blockPattern.test(current)) {
    updated = current.replace(blockPattern, entry)
  } else {
    let insertAt = -1
    for (const match of current.matchAll(/第(\d+)章：/g)) {
      if (Number(match[1]) > chapterOrder && match.index !== undefined) {
        insertAt = match.index
        break
      }
    }
    if (insertAt >= 0) {
      updated = current.slice(0, insertAt) + entry + current.slice(insertAt)
    } else {
      const separator = current.length > 0 && !current.endsWith("\n") ? "\n" : ""
      updated = current + separator + entry
    }
  }
  tx.update(NovelTable).set({ story_spine: updated }).where(eq(NovelTable.id, novelId)).run()
}

export function persistChapterMemoryTx(
  tx: Tx,
  input: {
    novelId: string
    chapterId: string
    chapterOrder: number
    chapterContent: string
    memory: ChapterMemory
    fingerprint?: string
  },
): { spineCount: number; stateCount: number } {
  const { novelId, chapterId, chapterOrder, chapterContent, memory } = input
  const fingerprint = input.fingerprint ?? computeFingerprint(chapterContent)
  const summaryValues = {
    summary: memory.summary,
    key_events: memory.key_events,
    char_changes: memory.char_changes,
    source_fingerprint: fingerprint,
    baseline_clues: JSON.stringify({ profile_clues: memory.profile_clues, style_clues: memory.style_clues }),
  }
  const existingSummaries = tx
    .select({ id: ChapterSummaryTable.id })
    .from(ChapterSummaryTable)
    .where(eq(ChapterSummaryTable.chapter_id, chapterId))
    .all()
  if (existingSummaries.length === 1) {
    tx.update(ChapterSummaryTable).set(summaryValues).where(eq(ChapterSummaryTable.id, existingSummaries[0].id)).run()
  } else {
    tx.delete(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, chapterId)).run()
    tx.insert(ChapterSummaryTable)
      .values({ id: crypto.randomUUID(), chapter_id: chapterId, ...summaryValues })
      .run()
  }

  tx.delete(StorySpineEntryTable)
    .where(and(eq(StorySpineEntryTable.novel_id, novelId), eq(StorySpineEntryTable.chapter_id, chapterId)))
    .run()
  const now = Date.now()
  for (const entry of memory.spine) {
    tx.insert(StorySpineEntryTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        chapter_id: chapterId,
        chapter_order: chapterOrder,
        content: entry.content,
        kind: entry.kind,
        source_fingerprint: fingerprint,
        status: "synced",
        created_at: now,
        updated_at: now,
      })
      .run()
  }

  const characters = tx
    .select({ id: CharacterTable.id, name: CharacterTable.name, profile: CharacterTable.profile })
    .from(CharacterTable)
    .where(eq(CharacterTable.novel_id, novelId))
    .all()
  let stateCount = 0
  for (const state of memory.character_states) {
    const resolution = resolveCharacterByNameOrAlias(characters, state.name)
    if (resolution.status !== "resolved") continue
    const characterId = resolution.character.id
    const existing = tx
      .select({ id: CharacterStateTable.id })
      .from(CharacterStateTable)
      .where(and(eq(CharacterStateTable.character_id, characterId), eq(CharacterStateTable.chapter_id, chapterId)))
      .all()
    const stateValues = {
      active: state.active ? 1 : 0,
      location: state.location,
      mood: state.mood,
      summary: state.summary,
    }
    if (existing.length > 0) {
      tx.update(CharacterStateTable)
        .set(stateValues)
        .where(eq(CharacterStateTable.id, existing[0].id))
        .run()
    } else {
      tx.insert(CharacterStateTable)
        .values({ id: crypto.randomUUID(), character_id: characterId, chapter_id: chapterId, ...stateValues })
        .run()
    }
    stateCount++
  }

  upsertStorySpineCacheTx(tx, novelId, chapterOrder, memory.summary)
  scanEntityReferencesTx(tx, novelId, "chapter", chapterId, "content", chapterContent)
  ensureSegmentSummaries(tx, novelId, chapterOrder)
  syncChapterSummaryFts(tx, novelId, chapterId)
  return { spineCount: memory.spine.length, stateCount }
}
