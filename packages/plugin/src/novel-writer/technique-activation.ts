import { and, asc, desc, eq } from "drizzle-orm"
import {
  ChapterTable,
  TechniqueActivationStateTable,
  TechniqueActivationTable,
  TechniqueTable,
  getDb,
  withTransaction,
} from "./session-store.js"
import type { TechniqueActivationPurpose, TechniqueEntry } from "./technique.js"
import { incrementTechniqueUsage, listTechniqueEntriesForNovel } from "./technique-store.js"

export const ACTIVATION_LIMIT = 20

export interface ActivateTechniqueSetInput {
  novelId: string
  chapterId: string
  purpose: TechniqueActivationPurpose
  ids: string[]
  mode?: "replace" | "add"
  channel?: "auto" | "on_demand" | "curated" | "auto_fallback"
  allowAdult?: boolean
  /** 整合写作要点：replace 时传入（未传清空旧值）；add 模式不改动。 */
  guidance?: string | null
  /** 可选相关性分数：自动预选使用统一检索分，手动激活缺省以置信度为序。 */
  scoreById?: Readonly<Record<string, number>>
}

export type ActivateTechniqueSetResult =
  | { ok: true; entries: TechniqueEntry[]; activeIds: string[]; trimmedIds: string[] }
  | { ok: false; reason: string }

function parseLedger(raw: string): Array<{ chapter: number; count: number }> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      if (typeof item !== "object" || item === null) return []
      if (!("chapter" in item) || !("count" in item)) return []
      if (typeof item.chapter !== "number" || typeof item.count !== "number") return []
      return [{ chapter: item.chapter, count: item.count }]
    })
  } catch {
    return []
  }
}

async function activeRows(novelId: string, chapterId: string, directory: string | null, purpose?: TechniqueActivationPurpose) {
  const db = getDb(directory)
  const base = and(
    eq(TechniqueActivationTable.novel_id, novelId),
    eq(TechniqueActivationTable.chapter_id, chapterId),
    eq(TechniqueActivationTable.active, 1),
  )
  return db
    .select()
    .from(TechniqueActivationTable)
    .where(purpose ? and(base, eq(TechniqueActivationTable.purpose, purpose)) : base)
    .orderBy(desc(TechniqueActivationTable.updated_at), asc(TechniqueActivationTable.technique_id))
    .all()
}

export interface TechniqueActivationStateView {
  guidance: string | null
}

/** 读取章节-用途激活状态（返回 null 表示尚无状态行；guidance 可空）。 */
export function readTechniqueActivationState(
  novelId: string,
  chapterId: string,
  purpose: TechniqueActivationPurpose,
  directory: string | null,
): TechniqueActivationStateView | null {
  const row = getDb(directory)
    .select({ guidance: TechniqueActivationStateTable.guidance })
    .from(TechniqueActivationStateTable)
    .where(
      and(
        eq(TechniqueActivationStateTable.novel_id, novelId),
        eq(TechniqueActivationStateTable.chapter_id, chapterId),
        eq(TechniqueActivationStateTable.purpose, purpose),
      ),
    )
    .get()
  if (!row) return null
  return { guidance: row.guidance ?? null }
}

export async function hasActivationState(
  novelId: string,
  chapterId: string,
  purpose: TechniqueActivationPurpose,
  directory: string | null,
): Promise<boolean> {
  const row = getDb(directory)
    .select({ novel_id: TechniqueActivationStateTable.novel_id })
    .from(TechniqueActivationStateTable)
    .where(
      and(
        eq(TechniqueActivationStateTable.novel_id, novelId),
        eq(TechniqueActivationStateTable.chapter_id, chapterId),
        eq(TechniqueActivationStateTable.purpose, purpose),
      ),
    )
    .get()
  return row !== undefined
}

export async function listActiveTechniqueEntries(
  novelId: string,
  chapterId: string,
  directory: string | null,
  purpose?: TechniqueActivationPurpose,
  allowAdult = false,
): Promise<TechniqueEntry[]> {
  const rows = await activeRows(novelId, chapterId, directory, purpose)
  if (rows.length === 0) return []
  const entries = await listTechniqueEntriesForNovel(novelId, directory)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  return rows.flatMap((row) => {
    const entry = byId.get(row.technique_id)
    if (!entry || entry.status === "archived" || entry.status === "retired") return []
    if (!allowAdult && entry.scope === "adult") return []
    return [entry]
  })
}

export async function activateTechniqueSet(
  input: ActivateTechniqueSetInput,
  directory: string | null,
): Promise<ActivateTechniqueSetResult> {
  const db = getDb(directory)
  const chapter = db
    .select({ id: ChapterTable.id })
    .from(ChapterTable)
    .where(and(eq(ChapterTable.id, input.chapterId), eq(ChapterTable.novel_id, input.novelId)))
    .get()
  if (!chapter) return { ok: false, reason: "章节不存在或不属于当前书籍" }

  const ids = [...new Set(input.ids)]
  const mode = input.mode ?? "replace"
  if (ids.length > ACTIVATION_LIMIT) return { ok: false, reason: `激活列表最多 ${ACTIVATION_LIMIT} 条` }
  if (mode === "add" && ids.length === 0) return { ok: false, reason: "追加模式至少需要 1 条技法" }

  const entries = await listTechniqueEntriesForNovel(input.novelId, directory)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  const selected: TechniqueEntry[] = []
  for (const id of ids) {
    const entry = byId.get(id)
    if (!entry) return { ok: false, reason: `技法不存在或不属于当前书籍：${id.slice(0, 8)}` }
    if (entry.status === "archived" || entry.status === "retired")
      return { ok: false, reason: `技法已停用或归档：${entry.name}` }
    if (input.allowAdult !== true && entry.scope === "adult")
      return { ok: false, reason: `技法未通过当前章节内容性质闸门：${entry.name}` }
    selected.push(entry)
  }

  const existing = await activeRows(input.novelId, input.chapterId, directory, input.purpose)

  const now = Date.now()
  const channel = input.channel ?? "on_demand"
  let finalEntries: TechniqueEntry[]
  if (mode === "add") {
    const existingEligible = existing.flatMap((row) => {
      const entry = byId.get(row.technique_id)
      if (!entry || entry.status === "archived" || entry.status === "retired") return []
      if (input.allowAdult !== true && entry.scope === "adult") return []
      return [entry]
    })
    const existingIds = new Set(existingEligible.map((entry) => entry.id))
    const merged = [...existingEligible, ...selected.filter((entry) => !existingIds.has(entry.id))]
    if (merged.length > ACTIVATION_LIMIT) return { ok: false, reason: `追加后激活集合超过 ${ACTIVATION_LIMIT} 条` }
    finalEntries = merged
  } else {
    finalEntries = selected
  }
  const trimmedIds: string[] = []
  const finalIds = new Set(finalEntries.map((entry) => entry.id))
  const existingChannels = new Map(existing.map((row) => [row.technique_id, row.channel]))
  withTransaction(db, (tx) => {
    if (mode === "replace") {
      tx.update(TechniqueActivationTable)
        .set({ active: 0, updated_at: now })
        .where(
          and(
            eq(TechniqueActivationTable.novel_id, input.novelId),
            eq(TechniqueActivationTable.chapter_id, input.chapterId),
            eq(TechniqueActivationTable.purpose, input.purpose),
          ),
        )
        .run()
    } else {
      for (const row of existing) {
        if (finalIds.has(row.technique_id)) continue
        tx.update(TechniqueActivationTable)
          .set({ active: 0, updated_at: now })
          .where(
            and(
              eq(TechniqueActivationTable.novel_id, input.novelId),
              eq(TechniqueActivationTable.chapter_id, input.chapterId),
              eq(TechniqueActivationTable.technique_id, row.technique_id),
              eq(TechniqueActivationTable.purpose, input.purpose),
            ),
          )
          .run()
      }
    }
    for (const entry of finalEntries) {
      const rowChannel = mode === "add" ? (existingChannels.get(entry.id) ?? channel) : channel
      tx.insert(TechniqueActivationTable)
        .values({
          novel_id: input.novelId,
          chapter_id: input.chapterId,
          technique_id: entry.id,
          purpose: input.purpose,
          channel: rowChannel,
          active: 1,
          created_at: now,
          updated_at: now,
        })
        .onConflictDoUpdate({
          target: [
            TechniqueActivationTable.novel_id,
            TechniqueActivationTable.chapter_id,
            TechniqueActivationTable.technique_id,
            TechniqueActivationTable.purpose,
          ],
          set: { channel: rowChannel, active: 1, updated_at: now },
        })
        .run()
    }
    const stateGuidance = mode === "replace" ? (input.guidance ?? null) : (input.guidance ?? null)
    tx.insert(TechniqueActivationStateTable)
      .values({
        novel_id: input.novelId,
        chapter_id: input.chapterId,
        purpose: input.purpose,
        guidance: stateGuidance,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [
          TechniqueActivationStateTable.novel_id,
          TechniqueActivationStateTable.chapter_id,
          TechniqueActivationStateTable.purpose,
        ],
        set: mode === "replace" ? { updated_at: now, guidance: input.guidance ?? null } : { updated_at: now },
      })
      .run()
  })

  const active = await listActiveTechniqueEntries(
    input.novelId,
    input.chapterId,
    directory,
    input.purpose,
    input.allowAdult === true,
  )
  const ordered = [...active].sort((left, right) => {
    const leftScore = input.scoreById?.[left.id] ?? left.confidence
    const rightScore = input.scoreById?.[right.id] ?? right.confidence
    return rightScore - leftScore || left.id.localeCompare(right.id)
  })
  return {
    ok: true,
    entries: ordered,
    activeIds: ordered.map((entry) => entry.id),
    trimmedIds: trimmedIds.filter((id) => !ordered.some((entry) => entry.id === id)),
  }
}

/**
 * 正文或修订成功落库后结算本轮注入：按章节/技法去重，不重复累计同一章的同一技法。
 * 自动预选/检索/清空本身不会调用此函数。
 */
export async function finalizeActivatedTechniqueUsage(
  novelId: string,
  chapterId: string,
  directory: string | null,
): Promise<number> {
  const db = getDb(directory)
  const chapter = db
    .select({ order: ChapterTable.order })
    .from(ChapterTable)
    .where(and(eq(ChapterTable.id, chapterId), eq(ChapterTable.novel_id, novelId)))
    .get()
  if (!chapter) return 0
  const rows = await activeRows(novelId, chapterId, directory)
  const ids = [...new Set(rows.map((row) => row.technique_id))]
  let counted = 0
  for (const id of ids) {
    const technique = db
      .select({ usage_ledger: TechniqueTable.usage_ledger })
      .from(TechniqueTable)
      .where(eq(TechniqueTable.id, id))
      .get()
    if (!technique) continue
    if (parseLedger(technique.usage_ledger).some((entry) => entry.chapter === chapter.order && entry.count > 0)) continue
    await incrementTechniqueUsage(id, directory, chapter.order)
    counted++
  }
  return counted
}
