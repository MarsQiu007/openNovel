/**
 * 章节派生数据重建 — 手动编辑同步 worker 的 observer 消费实现。
 *
 * 一次调用完成章节摘要、结构化主轴、角色状态、档案/文风线索、实体引用、段摘要与 FTS 的整体刷新；
 * LLM 输出先解析校验，数据库写入使用统一事务入口 withTransaction，失败不留下半更新状态。
 */
import { eq } from "drizzle-orm"
import {
  ChapterTable,
  NovelTable,
  StyleGuideTable,
  withTransaction,
  type Db,
} from "@opennovel-ai/novel-store"
import { normalizeChapterMemory, persistChapterMemoryTx } from "./chapter-memory.js"

export type ChapterRebuildLlm = (prompt: string) => Promise<string>

export interface RebuiltChapterDerivedData {
  summary: string
  key_events: string[]
  char_changes: string[]
  spine: Array<{ content: string; kind: string }>
  character_states?: unknown
  profile_clues?: unknown
  style_clues?: unknown
}

export function parseRebuiltChapterDerivedData(output: string): RebuiltChapterDerivedData {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    throw new Error("章节重建输出不是合法 JSON")
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("章节重建输出必须是 JSON 对象")
  }

  const record = toRecord(parsed)
  return {
    summary: requireString(record.summary, "summary"),
    key_events: requireStringArray(record.key_events, "key_events"),
    char_changes: requireStringArray(record.char_changes, "char_changes"),
    spine: requireSpine(record.spine),
    ...(record.character_states !== undefined ? { character_states: record.character_states } : {}),
    ...(record.profile_clues !== undefined ? { profile_clues: record.profile_clues } : {}),
    ...(record.style_clues !== undefined ? { style_clues: record.style_clues } : {}),
  }
}

export async function rebuildChapterDerivedData(
  db: Db,
  novelId: string,
  chapterId: string,
  fingerprint: string,
  llm: ChapterRebuildLlm,
): Promise<void> {
  const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
  if (!chapter || chapter.novel_id !== novelId) throw new Error(`Chapter not found: ${chapterId}`)
  const novel = db.select().from(NovelTable).where(eq(NovelTable.id, novelId)).get()
  if (!novel) throw new Error(`Novel not found: ${novelId}`)
  const styleGuide = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelId)).get() ?? null

  const rebuilt = parseRebuiltChapterDerivedData(await llm(buildObserverPrompt(novel.genre, styleGuide, chapter)))
  const memory = normalizeChapterMemory(rebuilt, chapter.content)
  if (memory === null) throw new Error("章节重建输出缺少或形状不符：summary")

  withTransaction(db, (tx) => {
    persistChapterMemoryTx(tx, {
      novelId,
      chapterId,
      chapterOrder: chapter.order,
      chapterContent: chapter.content,
      memory,
      fingerprint,
    })
  })
}

function buildObserverPrompt(
  genre: string,
  styleGuide: typeof StyleGuideTable.$inferSelect | null,
  chapter: typeof ChapterTable.$inferSelect,
): string {
  const styleLines = [
    styleGuide?.tone ? `基调：${styleGuide.tone}` : "",
    styleGuide?.pov ? `视角：${styleGuide.pov}` : "",
    styleGuide?.tense ? `时态：${styleGuide.tense}` : "",
    styleGuide && typeof styleGuide.rules === "object" && styleGuide.rules !== null && Object.keys(styleGuide.rules).length > 0
      ? `规则：${JSON.stringify(styleGuide.rules)}`
      : "",
  ].filter(Boolean)
  return [
    "你是小说 observer，负责把单章正文压缩为后续创作可复用的结构化记忆。",
    `书籍类型：${genre}`,
    styleLines.length > 0 ? `风格指南：${styleLines.join("；")}` : "风格指南：未设置",
    `章节：第${chapter.order}章《${chapter.title}》`,
    "正文：",
    chapter.content,
    "",
    "请只输出一个 JSON 对象，不要 Markdown 代码块，不要解释文字。",
    "要求：summary 不超过 300 字；key_events 最多 6 条；char_changes 最多 8 条；spine 最多 4 条（kind 取 chapter/main/subplot/character/foreshadow，不含「第N章」控制层坐标）；character_states 记录本章末主要角色位置、情绪与状态（最多 8 人）；profile_clues 记录本章有文本依据的角色五维线索，quote 必须逐字摘自本章正文（最多 8 人）；style_clues 记录本章句式、节奏、视角、对话密度与收尾习惯（最多 6 条）。",
    "JSON 形状：",
    JSON.stringify(
      {
        summary: "200 字以内的本章摘要",
        key_events: ["关键事件 1", "关键事件 2"],
        char_changes: ["角色变化 1"],
        spine: [{ content: "本章主轴条目", kind: "chapter" }],
        character_states: [{ name: "角色名", location: "当前位置", mood: "当前情绪", summary: "章末处境与目标", active: true }],
        profile_clues: [{ name: "角色名", speech: "说话习惯", tone: "语气", personality: "个性", mannerism: "习惯动作", quote: "本章原文台词" }],
        style_clues: ["第三人称限知，短句为主"],
      },
      null,
      2,
    ),
  ].join("\n")
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`章节重建输出缺少或形状不符：${field}`)
  return value
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`章节重建输出缺少或形状不符：${field}`)
  return value.map((item, index) => {
    if (typeof item !== "string") throw new Error(`章节重建输出形状不符：${field}[${index}] 必须是字符串`)
    return item
  })
}

function requireSpine(value: unknown): Array<{ content: string; kind: string }> {
  if (!Array.isArray(value)) throw new Error("章节重建输出缺少或形状不符：spine")
  return value.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`章节重建输出形状不符：spine[${index}] 必须是对象`)
    }
    const record = toRecord(item)
    return {
      content: requireString(record.content, `spine[${index}].content`),
      kind: requireString(record.kind, `spine[${index}].kind`),
    }
  })
}

function toRecord(value: object): Record<string, unknown> {
  const record: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry
  }
  return record
}
