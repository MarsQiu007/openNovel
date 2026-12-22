/**
 * 状态提交工具 — commitState
 *
 * 将状态变更 delta 写入 append-only novel_state_log 表，
 * 同步更新物化视图表，并追加 Markdown 记录到 .novel/state-log.md。
 *
 * 导出：
 * - commitState(novelId, chapterId, delta) — 状态提交函数
 * - StateDelta / StateDeltaEntry — Zod schema 类型
 * - FACT_TYPES — 10 种事实类型常量
 */

import {
  scanEntityReferences,
  withTransaction,
  buildConflictImpact,
  parseCharacterProfile,
  serializeCharacterProfile,
  mergeCharacterAliases,
  parseCharacterAliases,
  normalizeCharacterName,
  CHARACTER_PROFILE_DIMENSIONS,
} from "@opennovel-ai/novel-store"
import type { Tx } from "@opennovel-ai/novel-store"

export const scanReferences = scanEntityReferences

import { z } from "zod"
import { eq, and, asc, desc, or, sql, inArray, ne, lte } from "drizzle-orm"
import {
  getDb,
  getDbPath,
  NovelTable,
  NovelStateLogTable,
  CharacterTable,
  CharacterStateTable,
  CharacterMapPinTable,
  RelationshipTable,
  StoryArcTable,
  StagedChangeTable,
  ManualEditSyncQueueTable,
  PlotThreadTable,
  ForeshadowingTable,
  WorldEntryTable,
  ChapterSummaryTable,
  StyleGuideTable,
  TensionLogTable,
  EntityRefTable,
  PendingUpdateTable,
  SagaSessionTable,
  VolumeTable,
  ChapterTable,
  DescriptionHistoryTable,
  MemoryFactTable,
  PendingSettingTable,
  SettingImageTable,
  WorldEntryConflictTable,
  requireNormalizedStyleRules,
  retireFactsForEntityTx,
} from "./session-store.js"
import { validateWorldCategory } from "./world-category.js"
import { applyImpact } from "./setting-impact.js"
import { collectIncomingAliases, isGenericAddressTerm } from "./character-resolver.js"
import { findCharacterIdentityCandidates, findCharacterPairCandidates } from "./character-identity.js"
import {
  findRelationshipConflicts,
  isKinshipTerm,
  loadFullCharacterBindingView,
  resolveCharacterReference,
  type CharacterBindingView,
} from "./drift-guards.js"
import { dirname, join } from "path"
import { mkdirSync, appendFileSync, existsSync, readFileSync, writeFileSync } from "fs"

// ─── 10 种事实类型 ───

/** 事实类型枚举 */
export const FACT_TYPES = [
  "character",
  "relationship",
  "plot_thread",
  "foreshadow",
  "world_entry",
  "chapter_summary",
  "style",
  "timeline",
  "location",
  "tension",
] as const

export type FactType = (typeof FACT_TYPES)[number]

// ─── Zod schema 定义 ───

/** 事实类型 */
const FactTypeSchema = z.enum(FACT_TYPES)

/** 操作类型：创建 / 更新 / 删除 */
const ActionSchema = z.enum(["create", "update", "delete"])

/** 单条状态变更条目 */
const StateDeltaEntrySchema = z
  .object({
    fact_type: FactTypeSchema,
    action: ActionSchema,
    entity_id: z.string().refine((value) => value.trim().length > 0, "entity_id 必须是非空字符串").describe("实体 ID"),
    data: z.record(z.string(), z.unknown()).describe("变更数据"),
  })
  .superRefine((entry, ctx) => {
    const data = entry.data
    if (entry.fact_type === "tension" && entry.action !== "delete") {
      const level = data.level
      if (typeof level !== "number" || !Number.isFinite(level) || level < 0 || level > 10) {
        ctx.addIssue({
          code: "custom",
          path: ["data", "level"],
          message: "tension 条目必须提供 0-10 的 level 数字；不要使用 score 字段",
        })
      }
    }
    if (entry.fact_type === "timeline") {
      if (entry.action !== "create") {
        ctx.addIssue({
          code: "custom",
          path: ["action"],
          message: "timeline 条目仅支持 action=create",
        })
      }
      if (typeof data.event !== "string" || data.event.trim().length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["data", "event"],
          message: "timeline 条目必须提供非空 event 字段；不要使用 events、note 或 date 代替",
        })
      }
    }
  })

/**
 * 出处字段（agent-memory-system §0）：observer 对可能触发 WARN/FAIL 的事实
 * 在 data 中携带原文引句（quote，逐字）与定位区间（quote_span），供 commitState
 * 落 memory_fact 时校准锚点。data 是开放 record，旧 delta 无出处字段照常解码。
 */
export interface QuoteProvenance {
  quote?: string
  quoteSpan?: string
}

/** 从 delta data 提取出处字段；无出处或类型不符时返回空对象 */
export function extractQuoteProvenance(data: Record<string, unknown>): QuoteProvenance {
  return {
    ...(typeof data.quote === "string" && data.quote ? { quote: data.quote } : {}),
    ...(typeof data.quote_span === "string" && data.quote_span ? { quoteSpan: data.quote_span } : {}),
  }
}

/** 状态变更 delta 数组 */
export const StateDeltaSchema = z.array(StateDeltaEntrySchema)

/** 单条状态变更条目类型 */
export type StateDeltaEntry = z.infer<typeof StateDeltaEntrySchema>

/** 状态变更 delta 类型 */
export type StateDelta = z.infer<typeof StateDeltaSchema>

/** 校验 chapter_summary 的 data.chapter_id 与工具参数一致；省略或空串允许由提交端回填。 */
export function chapterSummaryBindingError(delta: StateDelta, chapterId: string): string | undefined {
  const mismatch = delta.find((entry) => {
    if (entry.fact_type !== "chapter_summary" || entry.action === "delete") return false
    const declared = entry.data.chapter_id
    if (declared === undefined || declared === null || declared === "") return false
    return typeof declared !== "string" || declared !== chapterId
  })
  if (!mismatch) return undefined
  const index = delta.indexOf(mismatch)
  const declared = mismatch.data.chapter_id
  if (typeof declared !== "string") {
    return `delta[${index}].data.chapter_id 必须是字符串或省略，收到 ${JSON.stringify(declared)}`
  }
  return `delta[${index}].data.chapter_id 为 "${declared}"，与工具参数 chapter_id "${chapterId}" 不一致；省略该字段时提交端会自动使用工具参数`
}

/** commitState 报告：含落库条目数 + 候选区新增 + 冲突标注 */
export interface CommitReport {
  /** 落库日志条目数 */
  count: number
  /** 本次提交入候选区的设定 */
  pending: Array<{
    id: string
    candidate_type: string
    display_title: string
    importance: number
    type_strength: string
  }>
  /** 本次提交的冲突标注 */
  conflicts: Array<{
    id: string
    world_entry_id: string
    conflict_kind: string
    conflict_note: string
  }>
  /** importance=0/不入库的"临时提及"数量（仅记日志不入任何表） */
  discarded: number
}

// ─── 候选区 + 冲突标注辅助函数 ───

/** 从 data 中提取 importance（默认 2 = 默认"重要"——保守走正式表） */
function getEntryImportance(data: Record<string, unknown>): number {
  const v = data.importance
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 3) return v
  return 2
}

/** 从 data 中提取 type_strength（默认 "weak"——保守走候选区） */
function getEntryTypeStrength(data: Record<string, unknown>): "strong" | "weak" {
  const v = data.type_strength
  if (v === "strong" || v === "weak") return v
  return "weak"
}

/** 从 data 中提取 conflict_note 字符串（不污染 content） */
function extractConflictNote(data: Record<string, unknown>): string {
  const v = data.conflict_note
  return typeof v === "string" ? v : ""
}

/** 把候选实体入候选区（status=pending） */
function enqueueToPending(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  sourceChapterId: string | null,
  candidateType: "character" | "world_entry" | "relationship" | "location",
  entityId: string,
  data: Record<string, unknown>,
  importance: number,
  typeStrength: string,
  displayTitle: string,
): string {
  const id = crypto.randomUUID()
  db
    .insert(PendingSettingTable)
    .values({
      id,
      novel_id: novelId,
      candidate_type: candidateType,
      source_chapter_id: sourceChapterId,
      suggested_entity_id: entityId,
      payload_json: JSON.stringify(data),
      importance,
      type_strength: typeStrength,
      display_title: displayTitle,
      status: "pending",
    } as any)
    .run()
  return id
}

/** 记录一条冲突标注到 WorldEntryConflictTable（不污染 WorldEntryTable.content） */
function recordConflict(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  worldEntryId: string,
  conflictNote: string,
  sourceChapterId: string | null,
  conflictKind: "number_inconsistency" | "synonym_drift" | "semantic_conflict" = "semantic_conflict",
): string {
  const id = crypto.randomUUID()
  // 冲突单随附两方向影响成本对比（agent-memory-system §4）：创建时现算缓存，
  // 裁决时双方卡片与代价直接可读，不必重查
  const impact = buildConflictImpact(db, novelId, worldEntryId)
  db
    .insert(WorldEntryConflictTable)
    .values({
      id,
      novel_id: novelId,
      world_entry_id: worldEntryId,
      conflict_kind: conflictKind,
      source: "observer",
      source_chapter_id: sourceChapterId,
      conflict_note: conflictNote,
      resolved: 0,
      impact_json: JSON.stringify(impact),
    } as any)
    .run()
  return id
}

// ─── Markdown 同步辅助函数 ───

/** 获取 .novel 目录路径：随数据库连接目录推导，缺省回退当前工作目录 */
function getNovelDir(novelDir?: string | null): string {
  return novelDir ?? join(process.cwd(), ".novel")
}

/** 确保 .novel 目录存在 */
function ensureNovelDir(novelDir?: string | null): void {
  mkdirSync(getNovelDir(novelDir), { recursive: true })
}

/** 追加 Markdown 记录到 .novel/state-log.md */
function appendToMarkdown(novelId: string, chapterId: string, entries: StateDelta, novelDir?: string | null): void {
  ensureNovelDir(novelDir)
  const now = new Date().toISOString()
  const lines: string[] = []

  lines.push("")
  lines.push(`## ${now} — ${novelId}`)
  if (chapterId) {
    lines.push(`> 章节：${chapterId}`)
  }
  lines.push("")

  for (const entry of entries) {
    const actionLabel = entry.action === "create" ? "创建" : entry.action === "update" ? "更新" : "删除"
    lines.push(`- **${entry.fact_type}** \`${actionLabel}\` \`${entry.entity_id}\``)
    const dataStr = JSON.stringify(entry.data, null, 2)
    lines.push(`  \`\`\`json`)
    lines.push(`  ${dataStr}`)
    lines.push(`  \`\`\``)
  }

  lines.push("")

  const content = lines.join("\n")
  const logPath = join(getNovelDir(novelDir), "state-log.md")
  // 同章重跑幂等：剔除本章旧段落（「> 章节：<id>」锚定）后再追加新段落
  if (chapterId && existsSync(logPath)) {
    const existing = readFileSync(logPath, "utf-8")
    if (existing.includes(`> 章节：${chapterId}`)) {
      const kept = existing
        .split(/(?=^## )/m)
        .filter((block) => !block.includes(`> 章节：${chapterId}`))
      writeFileSync(logPath, kept.join("") + content, "utf-8")
      return
    }
  }
  appendFileSync(logPath, content, "utf-8")
}

// ─── 物化视图更新逻辑 ───

/**
 * 解析角色真实 ID。
 *
 * observer 输出的角色 entity_id 可能是本地引用（如 char_linmo），
 * 若该 ID 在角色表中不存在，则按姓名匹配已存在的角色，
 * 避免重复创建角色、以及产生 character_id 对不上的孤儿状态记录。
 */
function resolveCharacterId(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  entityId: string,
  data: Record<string, unknown>,
  bindingView?: CharacterBindingView,
): string {
  if (bindingView) {
    const reference = resolveCharacterReference(bindingView, {
      entityId,
      name: typeof data.name === "string" ? data.name : null,
      kinshipTerm: typeof data.name === "string" ? data.name : null,
    })
    if (reference.status === "resolved") return reference.characterId
  }
  const [byId] = db
    .select({ id: CharacterTable.id })
    .from(CharacterTable)
    .where(eq(CharacterTable.id, entityId))
    .limit(1)
    .all()
  if (byId) return entityId
  const name = typeof data.name === "string" && data.name.length > 0 ? data.name : null
  if (name) {
    const [byName] = db
      .select({ id: CharacterTable.id })
      .from(CharacterTable)
      .where(and(eq(CharacterTable.novel_id, novelId), eq(CharacterTable.name, name)))
      .limit(1)
      .all()
    if (byName) return byName.id
  }
  return entityId
}

/**
 * 通用实体去重：把 observer 生成的本地/随机 entity_id 解析为库中已有实体的真实 ID。
 *
 * 命中已有实体时返回其 ID（create 会退化为 update），未命中返回原 entityId（执行新建）。
 * character 按姓名去重；relationship 按双方角色+关系类型去重；plot_thread 按标题；
 * foreshadow 按内容；world_entry 按分类+标题；style 每本小说单例。
 */
function resolveEntityId(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  factType: string,
  entityId: string,
  data: Record<string, unknown>,
): string {
  if (factType === "character") return resolveCharacterId(db, novelId, entityId, data)

  if (findEntityById(db, factType, entityId)) return entityId

  if (factType === "relationship") {
    const [byKey] = db
      .select({ id: RelationshipTable.id })
      .from(RelationshipTable)
      .where(
        and(
          eq(RelationshipTable.char_a_id, String(data.char_a_id ?? "")),
          eq(RelationshipTable.char_b_id, String(data.char_b_id ?? "")),
          eq(RelationshipTable.type, String(data.type ?? "")),
        ),
      )
      .limit(1)
      .all()
    if (byKey) return byKey.id
  }

  if (factType === "plot_thread" && typeof data.title === "string" && data.title.length > 0) {
    const [byTitle] = db
      .select({ id: PlotThreadTable.id })
      .from(PlotThreadTable)
      .where(and(eq(PlotThreadTable.novel_id, novelId), eq(PlotThreadTable.title, data.title)))
      .limit(1)
      .all()
    if (byTitle) return byTitle.id
  }

  if (factType === "foreshadow" && typeof data.content === "string" && data.content.length > 0) {
    const [byContent] = db
      .select({ id: ForeshadowingTable.id })
      .from(ForeshadowingTable)
      .where(and(eq(ForeshadowingTable.novel_id, novelId), eq(ForeshadowingTable.content, data.content)))
      .limit(1)
      .all()
    if (byContent) return byContent.id
  }

  if (factType === "world_entry" && typeof data.title === "string" && data.title.length > 0) {
    const [byTitle] = db
      .select({ id: WorldEntryTable.id })
      .from(WorldEntryTable)
      .where(
        and(
          eq(WorldEntryTable.novel_id, novelId),
          eq(WorldEntryTable.category, String(data.category ?? "")),
          eq(WorldEntryTable.title, data.title),
        ),
      )
      .limit(1)
      .all()
    if (byTitle) return byTitle.id
  }

  if (factType === "style") {
    const [existing] = db
      .select({ id: StyleGuideTable.id })
      .from(StyleGuideTable)
      .where(eq(StyleGuideTable.novel_id, novelId))
      .limit(1)
      .all()
    if (existing) return existing.id
  }

  return entityId
}

/** 按实体表主键查找，供 resolveEntityId 的"已存在"短路使用。 */
function findEntityById(db: ReturnType<typeof getDb> | Tx, factType: string, entityId: string): boolean {
  const table = {
    relationship: RelationshipTable,
    plot_thread: PlotThreadTable,
    foreshadow: ForeshadowingTable,
    world_entry: WorldEntryTable,
    style: StyleGuideTable,
  }[factType]
  if (!table) return false
  const [row] = db
    .select({ id: (table as any).id })
    .from(table as any)
    .where(eq((table as any).id, entityId))
    .limit(1)
    .all()
  return !!row
}

/** 插入一条角色状态记录；未传的状态字段回退到最近一条（prev） */
function insertCharacterStateRow(
  db: ReturnType<typeof getDb> | Tx,
  characterId: string,
  chapterId: string,
  data: Record<string, unknown>,
  prev?: typeof CharacterStateTable.$inferSelect | null,
): void {
  db.insert(CharacterStateTable).values({
    id: crypto.randomUUID(),
    character_id: characterId,
    chapter_id: (data.chapter_id as string) ?? chapterId ?? prev?.chapter_id ?? null,
    active: data.active !== undefined ? Number(data.active) : (prev?.active ?? 1),
    location: String(data.location ?? prev?.location ?? ""),
    mood: String(data.mood ?? prev?.mood ?? ""),
    summary: String(data.summary ?? prev?.summary ?? ""),
  } as any).run()
}

/** 查询章节序号（order），供 tension 记录按章号写入 */
function getChapterOrder(db: ReturnType<typeof getDb> | Tx, chapterId: string): number | null {
  if (!chapterId) return null
  const [ch] = db
    .select({ order: ChapterTable.order })
    .from(ChapterTable)
    .where(eq(ChapterTable.id, chapterId))
    .limit(1)
    .all()
  return ch ? ch.order : null
}

/**
 * 取某角色在指定章节时点的最新状态。时间顺序只能由 chapters.order 决定；
 * character_states.rowid 只做同章并列时的稳定兜底。重跑旧章会删除并重新插入
 * 本章状态，若按 rowid 取“最新”，旧章状态会反超仍在后续章节之上的状态。
 */
function latestCharacterStateAt(
  db: ReturnType<typeof getDb> | Tx,
  characterId: string,
  chapterOrder: number,
): (typeof CharacterStateTable.$inferSelect) | null {
  const [row] = db
    .select({
      id: CharacterStateTable.id,
      character_id: CharacterStateTable.character_id,
      chapter_id: CharacterStateTable.chapter_id,
      active: CharacterStateTable.active,
      location: CharacterStateTable.location,
      mood: CharacterStateTable.mood,
      summary: CharacterStateTable.summary,
    })
    .from(CharacterStateTable)
    .innerJoin(ChapterTable, eq(CharacterStateTable.chapter_id, ChapterTable.id))
    .where(and(eq(CharacterStateTable.character_id, characterId), lte(ChapterTable.order, chapterOrder)))
    .orderBy(desc(ChapterTable.order), desc(sql`character_states.rowid`))
    .limit(1)
    .all()
  return row ?? null
}

/**
 * 清理某章归属的快照数据与状态日志行，供重跑章节时幂等替换。
 *
 * 删除范围：character_states（本章所有角色状态）、chapter_summaries（本章摘要）、
 * tension_logs（本章张力记录，按 chapter_number 定位）、novel_state_log（本章状态
 * 日志行——必须在本次提交重新 append 之前调用，否则会把新行一并删掉）。
 * entity_refs 在 scanReferences 写入时自行先删后插，不在此处理。
 */
function resetChapterScopedState(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  chapterId: string,
): void {
  if (!chapterId) return
  db.delete(NovelStateLogTable).where(eq(NovelStateLogTable.chapter_id, chapterId)).run()
  db.delete(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, chapterId)).run()
  db.delete(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, chapterId)).run()
  const order = getChapterOrder(db, chapterId)
  if (order != null) {
    db
      .delete(TensionLogTable)
      .where(and(eq(TensionLogTable.novel_id, novelId), eq(TensionLogTable.chapter_number, order)))
      .run()
  }
  // 清理本章 observer 产生的未决候选和未解决冲突，保证重跑幂等
  db
    .delete(PendingSettingTable)
    .where(and(eq(PendingSettingTable.source_chapter_id, chapterId), eq(PendingSettingTable.status, "pending")))
    .run()
  db
    .delete(WorldEntryConflictTable)
    .where(and(eq(WorldEntryConflictTable.source_chapter_id, chapterId), eq(WorldEntryConflictTable.resolved, 0)))
    .run()
  // 清理本章 observer 产生的未决 memory_fact（含 FTS 索引，先删索引再删行）；
  // 已 reviewed/approved 的事实不随重跑回退
  const pendingFacts = db
    .select({ id: MemoryFactTable.id })
    .from(MemoryFactTable)
    .where(
      and(
        eq(MemoryFactTable.chapter_id, chapterId),
        eq(MemoryFactTable.status, "pending"),
        eq(MemoryFactTable.created_by, "observer"),
      ),
    )
    .all()
  for (const fact of pendingFacts) {
    db.run(sql`DELETE FROM memory_fact_fts WHERE fact_id = ${fact.id}`)
  }
  db
    .delete(MemoryFactTable)
    .where(
      and(
        eq(MemoryFactTable.chapter_id, chapterId),
        eq(MemoryFactTable.status, "pending"),
        eq(MemoryFactTable.created_by, "observer"),
      ),
    )
    .run()
  // 清理本章摘要的 FTS 索引（applyToMaterializedView 会重建）
  db.run(sql`DELETE FROM chapter_summary_fts WHERE chapter_id = ${chapterId}`)
}

/**
 * 根据 delta 条目更新物化视图表
 *
 * 将 fact_type 映射到对应的物化视图表，根据 action 执行 INSERT / UPDATE / DELETE。
 * character 类型会同时更新 characters 和 character_states 两张表。
 * tension 类型按章节号覆盖写入 tension_log。
 * timeline 类型落 memory_fact（status=pending），location 按 importance 分流。
 */
function applyToMaterializedView(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  chapterId: string,
  entry: StateDeltaEntry,
  report: CommitReport,
  bindingView?: CharacterBindingView,
): void {
  const { fact_type, action, entity_id, data } = entry

  switch (fact_type) {
    case "character": {
      // observer 可能输出 char_<拼音> 本地引用，先解析到真实角色 ID（按 ID 或姓名匹配），
      // 避免重复创建角色、以及产生 character_id 对不上的孤儿状态记录
      const resolvedId = resolveCharacterId(db, novelId, entity_id, data, bindingView)

      if (action === "create") {
        const displayName = String(data.name ?? entity_id)
        const reference = bindingView
          ? resolveCharacterReference(bindingView, { entityId: resolvedId, name: displayName, kinshipTerm: displayName })
          : null
        const incomingAliases = collectIncomingAliases(data)
        const identityStrong =
          bindingView && reference?.status === "unresolved"
            ? findCharacterIdentityCandidates({
                candidate: {
                  name: displayName,
                  description: typeof data.description === "string" ? data.description : "",
                  aliases: incomingAliases,
                },
                existing: db
                  .select({
                    id: CharacterTable.id,
                    name: CharacterTable.name,
                    description: CharacterTable.description,
                    profile: CharacterTable.profile,
                  })
                  .from(CharacterTable)
                  .where(eq(CharacterTable.novel_id, novelId))
                  .all(),
                existingRelationships: db
                  .select({
                    charAId: RelationshipTable.char_a_id,
                    charBId: RelationshipTable.char_b_id,
                    type: RelationshipTable.type,
                  })
                  .from(RelationshipTable)
                  .where(eq(RelationshipTable.novel_id, novelId))
                  .all(),
              }).filter((candidate) => candidate.strength === "strong")
            : []
        if (
          bindingView &&
          reference?.status === "unresolved" &&
          (isKinshipTerm(displayName) || isGenericAddressTerm(displayName) || identityStrong.length > 0)
        ) {
          const unresolvedReason =
            identityStrong.length > 0
              ? `疑似与既有角色「${identityStrong[0].characterName}」同指：${identityStrong[0].reason}；如为同一人请改用既有正式名并写入 aliases`
              : reference.reason
          const pendingData = { ...data, unresolved_reason: unresolvedReason }
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "character",
            resolvedId,
            pendingData,
            1,
            "",
            displayName,
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "character",
            display_title: displayName,
            importance: 1,
            type_strength: "",
          })
          break
        }
        // 重要度分流：importance=0 仅记日志不入库；=1 入候选区；2-3 入正式表
        const importance = getEntryImportance(data)
        if (importance === 0) {
          report.discarded++
          break
        }
        if (importance === 1) {
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "character",
            resolvedId,
            data,
            importance,
            "",
            String(data.name ?? entity_id),
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "character",
            display_title: String(data.name ?? entity_id),
            importance,
            type_strength: "",
          })
          break
        }
        if (resolvedId === entity_id) {
          // 角色不存在才插入基本信息；同章重跑时角色行已在（reset 只清章级状态，
          // characters 是书级实体），跳过插入保持幂等
          const exists = db.select({ id: CharacterTable.id }).from(CharacterTable).where(eq(CharacterTable.id, entity_id)).get()
          if (!exists) {
            const profileJson = serializeCharacterProfile(
              mergeCharacterAliases({}, typeof data.name === "string" ? data.name : displayName, incomingAliases),
            )
            db.insert(CharacterTable).values({
              id: entity_id,
              novel_id: novelId,
              name: String(data.name ?? ""),
              role: String(data.role ?? ""),
              description: String(data.description ?? ""),
              profile: profileJson,
            }).run()
          }
          // 插入初始角色状态
          insertCharacterStateRow(db, entity_id, chapterId, data, null)
        } else {
          // 同名角色已存在（按姓名解析到真实 ID），仅记录状态，不重复创建
          const currentOrder = getChapterOrder(db, chapterId)
          const prev = currentOrder === null ? null : latestCharacterStateAt(db, resolvedId, currentOrder)
          insertCharacterStateRow(db, resolvedId, chapterId, data, prev)
        }
      } else if (action === "update") {
        // 更新角色基本信息
        const charFields: Record<string, unknown> = {}
        const incomingName = typeof data.name === "string" ? normalizeCharacterName(data.name) : ""
        const existingRow = db.select().from(CharacterTable).where(eq(CharacterTable.id, resolvedId)).get()
        const currentName = existingRow ? normalizeCharacterName(existingRow.name) : ""
        const matchedAliasOrKinship =
          incomingName.length > 0 &&
          incomingName !== currentName &&
          bindingView !== undefined &&
          ((bindingView.aliasBindings ?? []).some((b) => b.alias === incomingName && b.characterId === resolvedId) ||
            (bindingView.ambiguousAliases ?? []).includes(incomingName) ||
            (bindingView.kinshipBindings ?? []).some((b) => b.term === incomingName) ||
            (bindingView.ambiguousKinshipTerms ?? []).includes(incomingName))
        // observer delta 的 data.name 常作为身份引用：别名/称谓命中时不得把正式名覆盖成导出称谓
        if (data.name !== undefined && incomingName && !matchedAliasOrKinship) charFields.name = data.name
        if (data.role !== undefined) charFields.role = data.role
        if (data.description !== undefined) charFields.description = data.description
        if (Object.keys(charFields).length > 0) {
          db
            .update(CharacterTable)
            .set(charFields as any)
            .where(eq(CharacterTable.id, resolvedId)).run()
        }
        // 如果包含状态字段，插入新的角色状态记录
        const hasStateFields =
          data.active !== undefined ||
          data.location !== undefined ||
          data.mood !== undefined ||
          data.summary !== undefined
        if (hasStateFields) {
          // 先读最近一条角色状态，未传字段回退到旧值，避免部分更新丢失数据
          const currentOrder = getChapterOrder(db, chapterId)
          const prev = currentOrder === null ? null : latestCharacterStateAt(db, resolvedId, currentOrder)
          insertCharacterStateRow(db, resolvedId, chapterId, data, prev)
        }
      } else if (action === "delete") {
        const existingRow = db.select().from(CharacterTable).where(eq(CharacterTable.id, resolvedId)).get()
        const aliasHints = existingRow
          ? parseCharacterAliases(parseCharacterProfile(existingRow.profile), existingRow.name)
          : []
        db.delete(CharacterTable).where(eq(CharacterTable.id, resolvedId)).run()
        // 记忆生命周期（agent-memory-system §3）：设定被删 → 关联事实 retired（留痕不删行）；含称谓别名与旧正式名
        retireFactsForEntityTx(db, novelId, resolvedId)
        if (typeof data.name === "string" && data.name.length > 0) retireFactsForEntityTx(db, novelId, data.name)
        if (existingRow && existingRow.name !== data.name) retireFactsForEntityTx(db, novelId, existingRow.name)
        for (const alias of aliasHints) retireFactsForEntityTx(db, novelId, alias)
      }
      break
    }

    case "relationship": {
      // observer 可能输出角色名/称谓/本地引用：统一经 bindingView 解析为真实角色 ID（与 character 分支同口径）
      const resolveEndpoint = (value: unknown): string | undefined => {
        if (typeof value !== "string" || !value.trim() || !bindingView) return undefined
        const raw = value.trim()
        const reference = resolveCharacterReference(bindingView, { entityId: raw, name: raw, kinshipTerm: raw })
        return reference.status === "resolved" ? reference.characterId : undefined
      }
      const resolvedCharA = resolveEndpoint(data.char_a_id)
      const resolvedCharB = resolveEndpoint(data.char_b_id)
      const charAId = resolvedCharA ?? String(data.char_a_id ?? "")
      const charBId = resolvedCharB ?? String(data.char_b_id ?? "")
      const resolvedData = {
        ...data,
        ...(resolvedCharA !== undefined && resolvedCharA !== data.char_a_id ? { char_a_id: resolvedCharA } : {}),
        ...(resolvedCharB !== undefined && resolvedCharB !== data.char_b_id ? { char_b_id: resolvedCharB } : {}),
      }
      if (action === "create") {
        // 关系强度分流：weak 入候选区（避免点头之交污染关系网）
        const typeStrength = getEntryTypeStrength(data)
        if (typeStrength === "weak") {
          const displayTitle = `${charAId || "?"} ↔ ${charBId || "?"} [${data.type ?? "未分类"}]`
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "relationship",
            entity_id,
            resolvedData,
            1,
            typeStrength,
            displayTitle,
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "relationship",
            display_title: displayTitle,
            importance: 1,
            type_strength: typeStrength,
          })
          break
        }
        const candidateRelationship = {
          id: entity_id,
          charAId,
          charBId,
          type: String(data.type ?? ""),
          description: String(data.description ?? ""),
        }
        const relationshipConflicts = bindingView
          ? findRelationshipConflicts(bindingView.relationships, candidateRelationship)
          : []
        if (relationshipConflicts.length > 0) {
          const pendingData = {
            ...resolvedData,
            unresolved_reason: relationshipConflicts.map((conflict) => conflict.reason).join("；"),
          }
          const displayTitle = `${candidateRelationship.charAId} ↔ ${candidateRelationship.charBId} [${candidateRelationship.type}]`
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "relationship",
            entity_id,
            pendingData,
            1,
            "strong",
            displayTitle,
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "relationship",
            display_title: displayTitle,
            importance: 1,
            type_strength: "strong",
          })
          break
        }
        const resolvedId = resolveEntityId(db, novelId, "relationship", entity_id, resolvedData)
        if (resolvedId === entity_id) {
          db.insert(RelationshipTable).values({
            id: entity_id,
            novel_id: novelId,
            char_a_id: charAId,
            char_b_id: charBId,
            type: String(data.type ?? ""),
            description: String(data.description ?? ""),
          } as any).run()
        } else {
          // 同双方+类型的关系已存在，把新描述合并更新，不重复建
          const fields: Record<string, unknown> = {}
          if (data.char_a_id !== undefined) fields.char_a_id = charAId
          if (data.char_b_id !== undefined) fields.char_b_id = charBId
          if (data.type !== undefined) fields.type = data.type
          if (data.description !== undefined) fields.description = data.description
          if (Object.keys(fields).length > 0) {
            db
              .update(RelationshipTable)
              .set(fields as any)
              .where(eq(RelationshipTable.id, resolvedId)).run()
          }
        }
      } else if (action === "update") {
        const fields: Record<string, unknown> = {}
        if (data.char_a_id !== undefined) fields.char_a_id = charAId
        if (data.char_b_id !== undefined) fields.char_b_id = charBId
        if (data.type !== undefined) fields.type = data.type
        if (data.description !== undefined) fields.description = data.description
        if (Object.keys(fields).length > 0) {
          db
            .update(RelationshipTable)
            .set(fields as any)
            .where(eq(RelationshipTable.id, entity_id)).run()
        }
      } else if (action === "delete") {
        db.delete(RelationshipTable).where(eq(RelationshipTable.id, entity_id)).run()
      }
      break
    }

    case "plot_thread": {
      if (action === "create") {
        const resolvedId = resolveEntityId(db, novelId, "plot_thread", entity_id, data)
        if (resolvedId === entity_id) {
          db.insert(PlotThreadTable).values({
            id: entity_id,
            novel_id: novelId,
            title: String(data.title ?? ""),
            status: String(data.status ?? "open"),
            priority: String(data.priority ?? "medium"),
            description: String(data.description ?? ""),
            closed_at: data.closed_at ? Number(data.closed_at) : null,
          } as any).run()
        } else {
          const fields: Record<string, unknown> = {}
          if (data.title !== undefined) fields.title = data.title
          if (data.status !== undefined) fields.status = data.status
          if (data.priority !== undefined) fields.priority = data.priority
          if (data.description !== undefined) fields.description = data.description
          if (data.closed_at !== undefined) fields.closed_at = data.closed_at ? Number(data.closed_at) : null
          if (Object.keys(fields).length > 0) {
            db
              .update(PlotThreadTable)
              .set(fields as any)
              .where(eq(PlotThreadTable.id, resolvedId)).run()
          }
        }
      } else if (action === "update") {
        const fields: Record<string, unknown> = {}
        if (data.title !== undefined) fields.title = data.title
        if (data.status !== undefined) fields.status = data.status
        if (data.priority !== undefined) fields.priority = data.priority
        if (data.description !== undefined) fields.description = data.description
        if (data.closed_at !== undefined) fields.closed_at = data.closed_at ? Number(data.closed_at) : null
        if (Object.keys(fields).length > 0) {
          db
            .update(PlotThreadTable)
            .set(fields as any)
            .where(eq(PlotThreadTable.id, entity_id)).run()
        }
      } else if (action === "delete") {
        db.delete(PlotThreadTable).where(eq(PlotThreadTable.id, entity_id)).run()
      }
      break
    }

    case "foreshadow": {
      if (action === "create") {
        const resolvedId = resolveEntityId(db, novelId, "foreshadow", entity_id, data)
        if (resolvedId === entity_id) {
          db.insert(ForeshadowingTable).values({
            id: entity_id,
            novel_id: novelId,
            planted_chapter_id: (data.planted_chapter_id as string) ?? null,
            resolved_chapter_id: (data.resolved_chapter_id as string) ?? null,
            content: String(data.content ?? ""),
            state: String(data.state ?? "planted"),
          } as any).run()
        } else {
          const fields: Record<string, unknown> = {}
          if (data.planted_chapter_id !== undefined) fields.planted_chapter_id = data.planted_chapter_id
          if (data.resolved_chapter_id !== undefined) fields.resolved_chapter_id = data.resolved_chapter_id
          if (data.content !== undefined) fields.content = data.content
          if (data.state !== undefined) fields.state = data.state
          if (Object.keys(fields).length > 0) {
            db
              .update(ForeshadowingTable)
              .set(fields as any)
              .where(eq(ForeshadowingTable.id, resolvedId)).run()
          }
        }
      } else if (action === "update") {
        const fields: Record<string, unknown> = {}
        if (data.planted_chapter_id !== undefined) fields.planted_chapter_id = data.planted_chapter_id
        if (data.resolved_chapter_id !== undefined) fields.resolved_chapter_id = data.resolved_chapter_id
        if (data.content !== undefined) fields.content = data.content
        if (data.state !== undefined) fields.state = data.state
        if (Object.keys(fields).length > 0) {
          db
            .update(ForeshadowingTable)
            .set(fields as any)
            .where(eq(ForeshadowingTable.id, entity_id)).run()
        }
      } else if (action === "delete") {
        db.delete(ForeshadowingTable).where(eq(ForeshadowingTable.id, entity_id)).run()
      }
      break
    }

    case "world_entry": {
      if (action === "create") {
        // 重要度分流：importance=0 仅记日志不入库；=1 入候选区；2-3 入正式表
        const importance = getEntryImportance(data)
        if (importance === 0) {
          report.discarded++
          break
        }
        if (importance === 1) {
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "world_entry",
            entity_id,
            data,
            importance,
            "",
            String(data.title ?? entity_id),
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "world_entry",
            display_title: String(data.title ?? entity_id),
            importance,
            type_strength: "",
          })
          break
        }
        // importance ≥ 2：走原入正式表逻辑
        // 分类白名单校验：不在标准列表的分类不直达正式表，降级到 pending 候选区由人工归类，
        // 避免 observer 自造分类导致设定导航碎裂
        if (validateWorldCategory(String(data.category ?? "")) !== null) {
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "world_entry",
            entity_id,
            data,
            importance,
            "",
            String(data.title ?? entity_id),
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "world_entry",
            display_title: String(data.title ?? entity_id),
            importance,
            type_strength: "",
          })
          break
        }
        const resolvedId = resolveEntityId(db, novelId, "world_entry", entity_id, data)
        // 冲突标注分离：data.conflict_note 不入 WorldEntryTable.content，独立存 WorldEntryConflictTable
        const conflictNote = extractConflictNote(data)
        const conflictKind =
          data.conflict_kind === "number_inconsistency"
            ? "number_inconsistency"
            : data.conflict_kind === "synonym_drift"
              ? "synonym_drift"
              : "semantic_conflict"
        if (resolvedId === entity_id) {
          db.insert(WorldEntryTable).values({
            id: entity_id,
            novel_id: novelId,
            category: String(data.category ?? ""),
            title: String(data.title ?? ""),
            content: String(data.content ?? ""),
          } as any).run()
        } else {
          const fields: Record<string, unknown> = {}
          // 已有条目的 category 更新同样受白名单约束；非法分类静默丢弃（title/content 仍正常更新）
          if (data.category !== undefined && validateWorldCategory(String(data.category)) === null) fields.category = data.category
          if (data.title !== undefined) fields.title = data.title
          if (data.content !== undefined) fields.content = data.content
          if (Object.keys(fields).length > 0) {
            db
              .update(WorldEntryTable)
              .set(fields as any)
              .where(eq(WorldEntryTable.id, resolvedId)).run()
          }
        }
        if (conflictNote) {
          const conflictId = recordConflict(
            db,
            novelId,
            resolvedId,
            conflictNote,
            chapterId,
            conflictKind,
          )
          report.conflicts.push({
            id: conflictId,
            world_entry_id: resolvedId,
            conflict_kind: conflictKind,
            conflict_note: conflictNote,
          })
        }
      } else if (action === "update") {
        const fields: Record<string, unknown> = {}
        // 与 create 路径一致：非法分类静默丢弃（title/content 仍正常更新），避免绕过白名单
        if (data.category !== undefined && validateWorldCategory(String(data.category)) === null) {
          fields.category = data.category
        }
        if (data.title !== undefined) fields.title = data.title
        if (data.content !== undefined) fields.content = data.content
        if (Object.keys(fields).length > 0) {
          db
            .update(WorldEntryTable)
            .set(fields as any)
            .where(eq(WorldEntryTable.id, entity_id)).run()
        }
      } else if (action === "delete") {
        db.delete(WorldEntryTable).where(eq(WorldEntryTable.id, entity_id)).run()
        // 记忆生命周期（agent-memory-system §3）：设定被删 → 关联事实 retired（留痕不删行）
        retireFactsForEntityTx(db, novelId, entity_id)
        if (typeof data.title === "string" && data.title.length > 0) retireFactsForEntityTx(db, novelId, data.title)
      }
      break
    }

    case "chapter_summary": {
      if (action === "create") {
        db.insert(ChapterSummaryTable).values({
          id: entity_id,
          chapter_id: chapterId,
          summary: String(data.summary ?? ""),
          key_events: data.key_events ?? [],
          char_changes: data.char_changes ?? [],
        } as any).run()
      } else if (action === "update") {
        const fields: Record<string, unknown> = {}
        fields.chapter_id = chapterId
        if (data.summary !== undefined) fields.summary = data.summary
        if (data.key_events !== undefined) fields.key_events = data.key_events
        if (data.char_changes !== undefined) fields.char_changes = data.char_changes
        if (Object.keys(fields).length > 0) {
          db
            .update(ChapterSummaryTable)
            .set(fields as any)
            .where(eq(ChapterSummaryTable.id, entity_id)).run()
        }
      } else if (action === "delete") {
        db.delete(ChapterSummaryTable).where(eq(ChapterSummaryTable.id, entity_id)).run()
      }
      break
    }

    case "style": {
      if (action === "create") {
        const resolvedId = resolveEntityId(db, novelId, "style", entity_id, data)
        if (resolvedId === entity_id) {
          db.insert(StyleGuideTable).values({
            id: entity_id,
            novel_id: novelId,
            rules: data.rules === undefined ? {} : requireNormalizedStyleRules(data.rules),
            tone: String(data.tone ?? ""),
            pov: String(data.pov ?? ""),
            tense: String(data.tense ?? ""),
          } as any).run()
        } else {
          // 每本小说只有一条风格指南，已存在则更新
          const fields: Record<string, unknown> = {}
          if (data.rules !== undefined) fields.rules = requireNormalizedStyleRules(data.rules)
          if (data.tone !== undefined) fields.tone = data.tone
          if (data.pov !== undefined) fields.pov = data.pov
          if (data.tense !== undefined) fields.tense = data.tense
          if (Object.keys(fields).length > 0) {
            db
              .update(StyleGuideTable)
              .set(fields as any)
              .where(eq(StyleGuideTable.id, resolvedId)).run()
          }
        }
      } else if (action === "update") {
        const fields: Record<string, unknown> = {}
        if (data.rules !== undefined) fields.rules = requireNormalizedStyleRules(data.rules)
        if (data.tone !== undefined) fields.tone = data.tone
        if (data.pov !== undefined) fields.pov = data.pov
        if (data.tense !== undefined) fields.tense = data.tense
        if (Object.keys(fields).length > 0) {
          db
            .update(StyleGuideTable)
            .set(fields as any)
            .where(eq(StyleGuideTable.id, entity_id)).run()
        }
      } else if (action === "delete") {
        db.delete(StyleGuideTable).where(eq(StyleGuideTable.id, entity_id)).run()
      }
      break
    }

    case "tension": {
      // 每章一条张力记录，按章节号覆盖写（幂等）
      const chapterNumber = getChapterOrder(db, chapterId)
      if (chapterNumber == null) throw new Error(`无法定位章节 ${chapterId} 的章节序号，不能提交 tension`)
      if (action === "delete") {
        db
          .delete(TensionLogTable)
          .where(and(eq(TensionLogTable.novel_id, novelId), eq(TensionLogTable.chapter_number, chapterNumber)))
          .run()
        break
      }
      const level = Number(data.level)
      if (!Number.isFinite(level)) throw new Error("tension 条目缺少合法的 data.level")
      const clampedLevel = Math.max(0, Math.min(10, level))
      db
        .delete(TensionLogTable)
        .where(and(eq(TensionLogTable.novel_id, novelId), eq(TensionLogTable.chapter_number, chapterNumber)))
        .run()
      db
        .insert(TensionLogTable)
        .values({
          id: crypto.randomUUID(),
          novel_id: novelId,
          chapter_number: chapterNumber,
          level: clampedLevel,
        })
        .run()
      break
    }

    case "timeline": {
      // timeline 升级为 memory_fact 表归宿（agent-memory-system §2.1，替换原"仅记录日志"）：
      // status=pending 等待审计校准，出处引句作校准与 diff 失效锚点
      if (action !== "create") throw new Error(`timeline 条目仅支持 action=create，收到 ${action}`)
      const event = String(data.event ?? "").trim()
      if (!event) throw new Error("timeline 条目缺少非空 data.event")
      const timestamp = String(data.timestamp ?? "").trim()
      const provenance = extractQuoteProvenance(data)
      const text = timestamp ? `[${timestamp}] ${event}` : event
      const factId = crypto.randomUUID()
      db
        .insert(MemoryFactTable)
        .values({
          id: factId,
          novel_id: novelId,
          chapter_id: chapterId,
          fact_type: "timeline",
          quote: provenance.quote ?? null,
          quote_span: provenance.quoteSpan ?? null,
          entity_hint: entity_id,
          text,
          status: "pending",
          created_by: "observer",
        })
        .run()
      // FTS 应用级同步（仓库惯例，见 syncChapterSummaryFts）
      db.run(
        sql`INSERT INTO memory_fact_fts (novel_id, fact_id, text, quote) VALUES (${novelId}, ${factId}, ${text}, ${provenance.quote ?? ""})`,
      )
      break
    }

    case "location":
      // location: 按 importance 分流；importance≥2 入 WorldEntryTable(category=地点)；1 入候选区；0 丢弃
      if (action === "create") {
        const importance = getEntryImportance(data)
        if (importance === 0) {
          report.discarded++
          break
        }
        if (importance === 1) {
          const pendingId = enqueueToPending(
            db,
            novelId,
            chapterId,
            "location",
            entity_id,
            data,
            importance,
            "",
            String(data.name ?? entity_id),
          )
          report.pending.push({
            id: pendingId,
            candidate_type: "location",
            display_title: String(data.name ?? entity_id),
            importance,
            type_strength: "",
          })
          break
        }
        // importance ≥ 2：入 WorldEntryTable，category=地点
        const locResolvedId = resolveEntityId(db, novelId, "world_entry", entity_id, {
          category: "地点",
          title: String(data.name ?? ""),
        })
        if (locResolvedId === entity_id) {
          db.insert(WorldEntryTable).values({
            id: entity_id,
            novel_id: novelId,
            category: "地点",
            title: String(data.name ?? ""),
            content: String(data.description ?? ""),
          } as any).run()
        } else {
          db
            .update(WorldEntryTable)
            .set({
              category: "地点",
              title: String(data.name ?? ""),
              content: String(data.description ?? ""),
            } as any)
            .where(eq(WorldEntryTable.id, locResolvedId)).run()
        }
      }
      break

    default:
      break
  }
}

// ─── 核心函数 ───

/**
 * 提交状态变更
 *
 * 将 delta 中的每条变更写入 novel_state_log（append-only），
 * 同步更新对应的物化视图表，并追加 Markdown 记录到 .novel/state-log.md。
 *
 * @param novelId - 小说 ID
 * @param chapterId - 章节 ID（可为 null）
 * @param delta - 状态变更数组
 * @returns 提交的日志条目数量
 */
/**
 * 归一化 style_guide 数据，兼容中英文键名。
 *
 * agent 可能从 check_novel_settings 的中文展示输出反推格式，
 * 传入 { 基调, 视角, 时态, 规则 } 而非规范的 { tone, pov, tense, rules }，
 * 这里统一归一化到英文字段，避免保存后数据全空但不报错的问题。
 */
export function normalizeStyleGuideData(data: Record<string, unknown>): {
  rules: unknown
  tone: string
  pov: string
  tense: string
} | null {
  const rules = data.rules ?? data["规则"]
  const tone = String(data.tone ?? data["基调"] ?? "")
  const pov = String(data.pov ?? data["视角"] ?? "")
  const tense = String(data.tense ?? data["时态"] ?? "")
  const hasAny = rules !== undefined || tone.length > 0 || pov.length > 0 || tense.length > 0
  if (!hasAny) return null
  return { rules, tone, pov, tense }
}

export async function commitState(
  novelId: string,
  chapterId: string,
  delta: StateDelta,
  directory?: string | null,
  bindingView?: CharacterBindingView,
): Promise<number> {
  // 验证 delta 格式
  const validated = StateDeltaSchema.parse(delta)
  const result = await commitStateWithReport(novelId, chapterId, validated, directory, bindingView)
  return result.count
}

/**
 * 状态提交 + 报告版本。返回：
 * - count: 落库的 novel_state_log 条目数
 * - pending: 本次入候选区的设定列表（director 报告给用户）
 * - conflicts: 本次冲突标注列表（WorldEntryConflictTable）
 * - discarded: 重要性=0/不入库的临时提及数量
 */
export async function commitStateWithReport(
  novelId: string,
  chapterId: string,
  delta: StateDelta,
  dbOrDirectory: ReturnType<typeof getDb> | string | null | undefined,
  providedBindingView?: CharacterBindingView,
): Promise<CommitReport> {
  const validated = StateDeltaSchema.parse(delta)
  const chapterBindingError = chapterSummaryBindingError(validated, chapterId)
  if (chapterBindingError) throw new Error(chapterBindingError)
  const db = typeof dbOrDirectory === "string" || dbOrDirectory == null ? getDb(dbOrDirectory as any) : dbOrDirectory
  const needsBindingView = validated.some(
    (entry) => entry.fact_type === "character" || entry.fact_type === "relationship",
  )
  const bindingView =
    providedBindingView ?? (needsBindingView ? await loadFullCharacterBindingView(db, novelId) : undefined)
  const report: CommitReport = { count: 0, pending: [], conflicts: [], discarded: 0 }

  // 核心写操作包在统一事务入口内（ORM 同步回调事务）：任一步失败整体回滚，杜绝半更新状态。
  // Markdown 审计日志在事务提交后追加（文件系统无法回滚，且仅为旁路记录）。
  withTransaction(db, (tx) => {
    // 1. 重跑章节时先清理本章归属的快照数据与状态日志行，保证"一章一份"语义幂等
    resetChapterScopedState(tx, novelId, chapterId)

    // 2. 写入状态日志（章级：reset 已删除本章旧行，重跑不重复追加）
    for (const entry of validated) {
      const logId = crypto.randomUUID()
      tx.insert(NovelStateLogTable)
        .values({
          id: logId,
          novel_id: novelId,
          chapter_id: chapterId ?? null,
          fact_type: entry.fact_type,
          fact_data: entry.data,
          created_at: Date.now(),
        } as any)
        .run()
      report.count++
    }

    // 3. 更新物化视图
    for (const entry of validated) {
      applyToMaterializedView(tx, novelId, chapterId, entry, report, bindingView)
    }

    // 4. 同步 FTS 索引（本章摘要）
    syncChapterSummaryFts(tx, novelId, chapterId)

    // 5. 触发级联统改任务（仅 update 操作）
    for (const entry of validated) {
      if (entry.action !== "update") continue
      const changedFields = Object.keys(entry.data).join(", ")
      applyImpact(tx, {
        novelId,
        entityType: entry.fact_type,
        entityId: entry.entity_id,
        field: changedFields,
        oldValue: "",
        newValue: JSON.stringify(entry.data),
        reason: `${entry.fact_type} 更新（${changedFields}）`,
      })
    }
  })

  // 6. 同步 Markdown（事务提交后，旁路审计日志）
  // 日志目录与连接推导同链：getDbPath 优先 OPENNOVEL_DB，其次入参目录，缺省 cwd，
  // 避免 db 句柄入参时丢失目录信息而把日志误写到进程工作目录。
  const markdownDir = dirname(getDbPath(typeof dbOrDirectory === "string" ? dbOrDirectory : null))
  appendToMarkdown(novelId, chapterId, validated, markdownDir)

  
  // 追加故事主轴条目（确定性拼接，不调用 LLM）
  updateStorySpine(db, novelId, chapterId, validated)
  return report
}

/**
 * 将本章的 chapter_summaries 行同步到 chapter_summary_fts。
 * 在事务内调用，先删后插，幂等。必须同步实现：事务回调内调用时 await 会把
 * 写入续体推入微任务、逃逸到事务提交之后。
 */
export function syncChapterSummaryFts(
  db: ReturnType<typeof getDb> | Tx,
  novelId: string,
  chapterId: string,
): void {
  if (!chapterId) return
  db.run(sql`DELETE FROM chapter_summary_fts WHERE chapter_id = ${chapterId}`)
  const summaries = db
    .select({
      chapter_id: ChapterSummaryTable.chapter_id,
      summary: ChapterSummaryTable.summary,
      key_events: ChapterSummaryTable.key_events,
    })
    .from(ChapterSummaryTable)
    .where(eq(ChapterSummaryTable.chapter_id, chapterId))
    .all()
  for (const s of summaries) {
    const keyEvents = Array.isArray(s.key_events) ? s.key_events.map(String).join(" ") : ""
    const [chapter] = db
      .select({ order: ChapterTable.order, title: ChapterTable.title })
      .from(ChapterTable)
      .where(eq(ChapterTable.id, s.chapter_id))
      .limit(1)
      .all()
    db.run(
      sql`INSERT INTO chapter_summary_fts (novel_id, chapter_id, chapter_order, title, body) VALUES (${novelId}, ${s.chapter_id}, ${chapter?.order ?? 0}, ${chapter?.title ?? ""}, ${s.summary + " " + keyEvents})`,
    )
  }
}

/**
 * 重建某本小说的章节摘要 FTS。
 */
async function rebuildChapterSummaryFts(
  db: ReturnType<typeof getDb>,
  novelId: string,
): Promise<void> {
  await db.run(sql`DELETE FROM chapter_summary_fts WHERE novel_id = ${novelId}`)
  const rows = await db
    .select({
      chapter_id: ChapterSummaryTable.chapter_id,
      summary: ChapterSummaryTable.summary,
      key_events: ChapterSummaryTable.key_events,
      order: ChapterTable.order,
      title: ChapterTable.title,
    })
    .from(ChapterSummaryTable)
    .innerJoin(ChapterTable, eq(ChapterTable.id, ChapterSummaryTable.chapter_id))
    .where(eq(ChapterTable.novel_id, novelId))
    .all()
  for (const row of rows) {
    const keyEvents = Array.isArray(row.key_events) ? row.key_events.map(String).join(" ") : ""
    await db.run(
      sql`INSERT INTO chapter_summary_fts (novel_id, chapter_id, chapter_order, title, body) VALUES (${novelId}, ${row.chapter_id}, ${row.order}, ${row.title}, ${row.summary + " " + keyEvents})`,
    )
  }
}



export async function cascadeCheck(
  db: ReturnType<typeof getDb>,
  novelId: string,
  targetType: string,
  targetId: string,
) {
  return db
    .select({
      source_type: EntityRefTable.source_type,
      source_id: EntityRefTable.source_id,
      ref_field: EntityRefTable.ref_field,
      ref_text: EntityRefTable.ref_text,
    })
    .from(EntityRefTable)
    .where(
      and(
        eq(EntityRefTable.novel_id, novelId),
        eq(EntityRefTable.target_type, targetType),
        eq(EntityRefTable.target_id, targetId),
      ),
    )
    .all()
}

export async function cascadeCreateTasks(
  db: ReturnType<typeof getDb>,
  novelId: string,
  triggerType: string,
  triggerId: string,
  triggerField: string,
  oldValue: string,
  newValue: string,
  reason: string,
): Promise<number> {
  // 无正文章节时跳过级联——初始建设定阶段不应产生统改任务
  const writtenChapters = await db
    .select({ id: ChapterTable.id })
    .from(ChapterTable)
    .where(and(eq(ChapterTable.novel_id, novelId), ne(ChapterTable.status, "outline")))
    .limit(1)
    .all()
  if (writtenChapters.length === 0) return 0

  const affected = await cascadeCheck(db, novelId, triggerType, triggerId)
  let count = 0
  for (const ref of affected) {
    const existing = await db
      .select({ id: PendingUpdateTable.id })
      .from(PendingUpdateTable)
      .where(
        and(
          eq(PendingUpdateTable.novel_id, novelId),
          eq(PendingUpdateTable.source_type, ref.source_type),
          eq(PendingUpdateTable.source_id, ref.source_id),
          eq(PendingUpdateTable.trigger_type, triggerType),
          eq(PendingUpdateTable.trigger_id, triggerId),
          eq(PendingUpdateTable.status, "pending"),
        ),
      )
      .limit(1)
      .all()
    if (existing.length > 0) continue

    const priority = computeCascadePriority(triggerType, ref.source_type)
    await db
      .insert(PendingUpdateTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        source_type: ref.source_type,
        source_id: ref.source_id,
        trigger_type: triggerType,
        trigger_id: triggerId,
        trigger_field: triggerField,
        old_value: oldValue,
        new_value: newValue,
        reason,
        status: "pending",
        priority,
      } as any)
      .run()
    count++
  }
  return count
}

function computeCascadePriority(triggerType: string, sourceType: string): string {
  if (triggerType === "character" && sourceType === "relationship") return "high"
  if (triggerType === "world_entry" && sourceType === "chapter") return "high"
  if (triggerType === "style") return "high"
  if (triggerType === "character" && sourceType === "chapter") return "medium"
  if (triggerType === "plot_thread" && sourceType === "chapter") return "medium"
  if (triggerType === "foreshadow" && sourceType === "chapter") return "medium"
  return "low"
}

export async function cascadeListPending(db: ReturnType<typeof getDb>, novelId: string, status = "pending") {
  return db
    .select()
    .from(PendingUpdateTable)
    .where(and(eq(PendingUpdateTable.novel_id, novelId), eq(PendingUpdateTable.status, status)))
    .all()
}

export async function cascadeResolve(
  db: ReturnType<typeof getDb>,
  taskId: string,
  status: "done" | "skipped",
): Promise<boolean> {
  const result = await db
    .update(PendingUpdateTable)
    .set({ status, resolved_at: Date.now() })
    .where(eq(PendingUpdateTable.id, taskId))
    .returning({ id: PendingUpdateTable.id })
    .all()
  return result.length > 0
}

export async function cascadeRebuildRefs(
  db: ReturnType<typeof getDb>,
  novelId: string,
): Promise<{ chapters: number; characters: number; volumes: number }> {
  const chapters = await db
    .select({ id: ChapterTable.id, content: ChapterTable.content })
    .from(ChapterTable)
    .where(eq(ChapterTable.novel_id, novelId))
    .all()
  let chapterCount = 0
  for (const ch of chapters) {
    if (ch.content) {
      await scanReferences(db, novelId, "chapter", ch.id, "content", ch.content)
      chapterCount++
    }
  }

  const characters = await db
    .select({ id: CharacterTable.id, description: CharacterTable.description })
    .from(CharacterTable)
    .where(eq(CharacterTable.novel_id, novelId))
    .all()
  let characterCount = 0
  for (const c of characters) {
    if (c.description) {
      await scanReferences(db, novelId, "character", c.id, "description", c.description)
      characterCount++
    }
  }

  const volumes = await db
    .select({ id: VolumeTable.id, summary: VolumeTable.summary })
    .from(VolumeTable)
    .where(eq(VolumeTable.novel_id, novelId))
    .all()
  let volumeCount = 0
  for (const v of volumes) {
    if (v.summary) {
      await scanReferences(db, novelId, "volume", v.id, "summary", v.summary)
      volumeCount++
    }
  }

  await rebuildChapterSummaryFts(db, novelId)

  return { chapters: chapterCount, characters: characterCount, volumes: volumeCount }
}

// ─── Saga 统改执行器 ───

export interface SagaStepResult {
  task_id: string
  source_type: string
  source_id: string
  action: "updated" | "skipped" | "failed"
  detail: string
}

export interface SagaExecuteResult {
  saga_id: string
  status: "completed" | "partial" | "no_tasks"
  total: number
  completed: number
  failed: number
  skipped: number
  steps: SagaStepResult[]
}

/**
 * Saga 统改执行器 -- 批量处理所有 pending 统改任务。
 *
 * 流程：
 * 1. 创建 saga_session 记录（持久化状态）
 * 2. 查询所有 pending 任务，按优先级排序
 * 3. 逐个处理：chapter -> 标记为待人工处理，character -> 直接更新描述
 * 4. 每步持久化进度
 * 5. 全部完成后验证无残留 pending
 *
 * 注：chapter 类型的任务需要 LLM 辅助改写，此函数只标记为 "needs_revision"，
 * 由 director 后续 dispatch @reviser 处理。character 类型可直接更新描述。
 */
export async function cascadeExecute(
  db: ReturnType<typeof getDb>,
  novelId: string,
  triggerType?: string,
  triggerId?: string,
): Promise<SagaExecuteResult> {
  const conditions = [eq(PendingUpdateTable.novel_id, novelId), eq(PendingUpdateTable.status, "pending")]
  if (triggerType && triggerId) {
    conditions.push(eq(PendingUpdateTable.trigger_type, triggerType))
    conditions.push(eq(PendingUpdateTable.trigger_id, triggerId))
  }

  const tasks = db
    .select()
    .from(PendingUpdateTable)
    .where(and(...conditions))
    .all()

  if (tasks.length === 0) {
    return {
      saga_id: "",
      status: "no_tasks",
      total: 0,
      completed: 0,
      failed: 0,
      skipped: 0,
      steps: [],
    }
  }

  const priorityOrder = { high: 0, medium: 1, low: 2 }
  tasks.sort(
    (a, b) =>
      (priorityOrder[a.priority as keyof typeof priorityOrder] ?? 3) -
      (priorityOrder[b.priority as keyof typeof priorityOrder] ?? 3),
  )

  const sagaId = crypto.randomUUID()
  const now = Date.now()
  await db
    .insert(SagaSessionTable)
    .values({
      id: sagaId,
      novel_id: novelId,
      trigger_type: triggerType ?? tasks[0].trigger_type,
      trigger_id: triggerId ?? tasks[0].trigger_id,
      trigger_field: tasks[0].trigger_field,
      old_value: tasks[0].old_value,
      new_value: tasks[0].new_value,
      reason: tasks[0].reason,
      status: "in_progress",
      total_tasks: tasks.length,
      completed_tasks: 0,
      failed_tasks: 0,
      current_task_id: tasks[0].id,
      created_at: now,
      updated_at: now,
    } as any)
    .run()

  const steps: SagaStepResult[] = []
  let completed = 0
  let failed = 0
  let skipped = 0

  for (const task of tasks) {
    await db
      .update(SagaSessionTable)
      .set({ current_task_id: task.id, updated_at: Date.now() })
      .where(eq(SagaSessionTable.id, sagaId))
      .run()

    const stepResult = await executeSagaTask(db, novelId, task)

    if (stepResult.action === "updated" || stepResult.action === "skipped") {
      await db
        .update(PendingUpdateTable)
        .set({
          status: stepResult.action === "updated" ? "done" : "skipped",
          resolved_at: Date.now(),
        })
        .where(eq(PendingUpdateTable.id, task.id))
        .run()
      if (stepResult.action === "updated") completed++
      else skipped++
    } else {
      await db.update(PendingUpdateTable).set({ status: "failed" }).where(eq(PendingUpdateTable.id, task.id)).run()
      failed++
    }

    steps.push(stepResult)

    await db
      .update(SagaSessionTable)
      .set({
        completed_tasks: completed + skipped,
        failed_tasks: failed,
        updated_at: Date.now(),
      })
      .where(eq(SagaSessionTable.id, sagaId))
      .run()
  }

  const finalStatus = failed === 0 ? "completed" : "partial"
  await db
    .update(SagaSessionTable)
    .set({
      status: finalStatus,
      completed_at: Date.now(),
      updated_at: Date.now(),
    })
    .where(eq(SagaSessionTable.id, sagaId))
    .run()

  return {
    saga_id: sagaId,
    status: finalStatus,
    total: tasks.length,
    completed,
    failed,
    skipped,
    steps,
  }
}

async function executeSagaTask(
  db: ReturnType<typeof getDb>,
  novelId: string,
  task: typeof PendingUpdateTable.$inferSelect,
): Promise<SagaStepResult> {
  if (task.source_type === "character") {
    return updateCharacterFromTask(db, novelId, task)
  }

  if (task.source_type === "chapter") {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "章节内容需要 LLM 辅助改写，请 director dispatch @reviser 处理",
    }
  }

  if (task.source_type === "volume") {
    return updateVolumeFromTask(db, novelId, task)
  }

  return {
    task_id: task.id,
    source_type: task.source_type,
    source_id: task.source_id,
    action: "skipped",
    detail: `不支持自动处理的 source_type: ${task.source_type}`,
  }
}

async function updateCharacterFromTask(
  db: ReturnType<typeof getDb>,
  novelId: string,
  task: typeof PendingUpdateTable.$inferSelect,
): Promise<SagaStepResult> {
  const [character] = await db.select().from(CharacterTable).where(eq(CharacterTable.id, task.source_id)).all()

  if (!character) {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "角色不存在，可能已删除",
    }
  }

  const oldValue = task.old_value
  const newValue = task.new_value
  if (!oldValue || !newValue) {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "缺少 old_value 或 new_value，无法自动替换",
    }
  }

  const updatedDescription = character.description.split(oldValue).join(newValue)
  if (updatedDescription === character.description) {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "描述中未找到旧值，可能已被更新",
    }
  }

  await db
    .update(CharacterTable)
    .set({ description: updatedDescription })
    .where(eq(CharacterTable.id, task.source_id))
    .run()

  await scanReferences(db, novelId, "character", task.source_id, "description", updatedDescription)

  return {
    task_id: task.id,
    source_type: task.source_type,
    source_id: task.source_id,
    action: "updated",
    detail: `角色描述已更新："${oldValue}" -> "${newValue}"`,
  }
}

async function updateVolumeFromTask(
  db: ReturnType<typeof getDb>,
  novelId: string,
  task: typeof PendingUpdateTable.$inferSelect,
): Promise<SagaStepResult> {
  const [volume] = await db.select().from(VolumeTable).where(eq(VolumeTable.id, task.source_id)).all()

  if (!volume) {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "卷不存在",
    }
  }

  const oldValue = task.old_value
  const newValue = task.new_value
  if (!oldValue || !newValue || !volume.summary) {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "缺少 old_value/new_value 或卷摘要为空",
    }
  }

  const updatedSummary = volume.summary.split(oldValue).join(newValue)
  if (updatedSummary === volume.summary) {
    return {
      task_id: task.id,
      source_type: task.source_type,
      source_id: task.source_id,
      action: "skipped",
      detail: "摘要中未找到旧值",
    }
  }

  await db.update(VolumeTable).set({ summary: updatedSummary }).where(eq(VolumeTable.id, task.source_id)).run()

  await scanReferences(db, novelId, "volume", task.source_id, "summary", updatedSummary)

  return {
    task_id: task.id,
    source_type: task.source_type,
    source_id: task.source_id,
    action: "updated",
    detail: `卷摘要已更新："${oldValue}" -> "${newValue}"`,
  }
}

export async function cascadeGetStatus(db: ReturnType<typeof getDb>, novelId: string) {
  const pending = await db
    .select()
    .from(PendingUpdateTable)
    .where(and(eq(PendingUpdateTable.novel_id, novelId), eq(PendingUpdateTable.status, "pending")))
    .all()

  const activeSaga = await db
    .select()
    .from(SagaSessionTable)
    .where(and(eq(SagaSessionTable.novel_id, novelId), eq(SagaSessionTable.status, "in_progress")))
    .all()

  const recentSagas = await db
    .select()
    .from(SagaSessionTable)
    .where(eq(SagaSessionTable.novel_id, novelId))
    .orderBy(desc(sql`rowid`))
    .limit(5)
    .all()

  return {
    pending_count: pending.length,
    has_active_saga: activeSaga.length > 0,
    active_saga: activeSaga[0] ?? null,
    recent_sagas: recentSagas,
  }
}

// ─── 去重：角色与关系 ───

export interface DuplicateRecord {
  id: string
  role: string
  description: string
  created_at: number
}

export interface DuplicateGroup {
  name: string
  count: number
  kept_id: string
  removed_ids: string[]
  merged_description: boolean
  records: DuplicateRecord[]
}

export interface CharacterMergeCandidate {
  /** 疑似同指的一方 */
  id: string
  name: string
  /** 疑似同指的另一方 */
  other_id: string
  other_name: string
  /** 判定依据（仅提示，不作合并依据） */
  reason: string
  role: string
  description: string
  other_role: string
  other_description: string
}

export interface CharacterMergeResult {
  kept_id: string
  merged_ids: string[]
  merged_count: number
  description_merged: boolean
  aliases: string[]
  migrated: {
    states: number
    relationships: number
    arcs: number
    map_pins: number
    setting_images: number
    entity_refs: number
    pending_updates: number
    memory_facts: number
    description_history: number
    pending_settings: number
    manual_edit_queue: number
    staged_changes: number
    saga_sessions: number
  }
}

/**
 * 单事务把若干角色合并进保留角色（import-continuation-consistency D7）。
 *
 * 非破坏合并描述与五维档案（保留主卡非空维度与代表台词），把被合并角色正式名及其
 * 原别名写入主卡 `profile.extensions.aliases`；随后迁移角色状态（同章保留主卡行）、
 * 人物关系（清理合并自环与重复边）、弧光目标、地图图钉（同图保留主卡钉）、实体引用、
 * 待更新项、记忆事实、描述历史、候选设定、手工编辑队列、整理草案与 saga 会话引用，
 * 最后删除被合并角色行。任一步失败整体回滚，不会出现半迁移状态。
 */
export async function mergeCharactersIntoTarget(
  directory: string,
  novelId: string,
  keepId: string,
  mergeIds: string[],
  extraAliases: string[] = [],
): Promise<CharacterMergeResult> {
  const db = getDb(directory)
  const ids = [...new Set(mergeIds.filter((id) => id && id !== keepId))]
  if (ids.length === 0) throw new Error("没有可合并的目标角色（merge_ids 为空或与 keep_id 相同）")

  return withTransaction(db, (tx) => {
    const keep = tx.select().from(CharacterTable).where(eq(CharacterTable.id, keepId)).get()
    if (!keep) throw new Error(`保留角色不存在：${keepId}`)
    if (keep.novel_id !== novelId) throw new Error(`保留角色 ${keepId} 不属于小说 ${novelId}`)
    const removedRows = tx
      .select()
      .from(CharacterTable)
      .where(and(inArray(CharacterTable.id, ids), eq(CharacterTable.novel_id, novelId)))
      .all()
    if (removedRows.length !== ids.length) {
      const missing = ids.filter((id) => !removedRows.some((row) => row.id === id))
      throw new Error(`待合并角色不存在或不属于本书：${missing.join("、")}`)
    }

    // 非破坏档案合并：主卡非空维度/扩展优先，被删行只补空
    const keepProfile = parseCharacterProfile(keep.profile)
    const mergedProfile: typeof keepProfile = { ...keepProfile, extensions: keepProfile.extensions ? { ...keepProfile.extensions } : undefined }
    for (const row of removedRows) {
      const profile = parseCharacterProfile(row.profile)
      for (const dim of CHARACTER_PROFILE_DIMENSIONS) {
        if (!mergedProfile[dim]?.trim() && profile[dim]?.trim()) mergedProfile[dim] = profile[dim]
      }
      for (const [key, value] of Object.entries(profile.extensions ?? {})) {
        if (!mergedProfile.extensions) mergedProfile.extensions = {}
        if (!mergedProfile.extensions[key]?.trim()) mergedProfile.extensions[key] = value
      }
    }
    // 身份别名：主卡既有别名 + 被删行正式名与原别名 + 显式补充别名
    const aliasSources = [
      ...extraAliases,
      ...removedRows.flatMap((row) => [row.name, ...parseCharacterAliases(parseCharacterProfile(row.profile), row.name)]),
      ...parseCharacterAliases(keepProfile, keep.name),
    ]
    const finalProfile = mergeCharacterAliases(mergedProfile, keep.name, aliasSources)
    const aliases = parseCharacterAliases(finalProfile, keep.name)

    // 非破坏描述合并：主卡描述保留，被删行描述仅追加主卡未包含的新信息
    const keepDesc = keep.description.trim()
    const extraDescs = removedRows
      .map((row) => row.description.trim())
      .filter((desc) => desc.length > 0 && !keepDesc.includes(desc))
    const mergedDescription = [...new Set([keepDesc, ...extraDescs].filter(Boolean))].join("\n\n---\n\n")
    tx
      .update(CharacterTable)
      .set({ description: mergedDescription, profile: serializeCharacterProfile(finalProfile) })
      .where(eq(CharacterTable.id, keepId))
      .run()

    const migrated = {
      states: 0,
      relationships: 0,
      arcs: 0,
      map_pins: 0,
      setting_images: 0,
      entity_refs: 0,
      pending_updates: 0,
      memory_facts: 0,
      description_history: 0,
      pending_settings: 0,
      manual_edit_queue: 0,
      staged_changes: 0,
      saga_sessions: 0,
    }

    // 角色状态：同章冲突保留主卡已有行，避免合并后同章双状态
    const keepStateChapterIds = new Set(
      tx
        .select({ chapter_id: CharacterStateTable.chapter_id })
        .from(CharacterStateTable)
        .where(eq(CharacterStateTable.character_id, keepId))
        .all()
        .map((row) => row.chapter_id),
    )
    for (const mergeId of ids) {
      const removedStates = tx
        .select()
        .from(CharacterStateTable)
        .where(eq(CharacterStateTable.character_id, mergeId))
        .all()
      for (const state of removedStates) {
        if (keepStateChapterIds.has(state.chapter_id)) {
          tx.delete(CharacterStateTable).where(eq(CharacterStateTable.id, state.id)).run()
        } else {
          tx.update(CharacterStateTable).set({ character_id: keepId }).where(eq(CharacterStateTable.id, state.id)).run()
          keepStateChapterIds.add(state.chapter_id)
        }
        migrated.states++
      }
    }

    // 人物关系：先记录既有自环，迁移后清理合并产生的自环与完全重复边
    const relationshipRows = tx.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, novelId)).all()
    const preExistingSelfLoopIds = new Set(relationshipRows.filter((row) => row.char_a_id === row.char_b_id).map((row) => row.id))
    migrated.relationships = relationshipRows.filter(
      (row) => ids.includes(row.char_a_id) || ids.includes(row.char_b_id),
    ).length
    for (const mergeId of ids) {
      tx.update(RelationshipTable).set({ char_a_id: keepId }).where(eq(RelationshipTable.char_a_id, mergeId)).run()
      tx.update(RelationshipTable).set({ char_b_id: keepId }).where(eq(RelationshipTable.char_b_id, mergeId)).run()
    }
    const updatedRelationships = tx.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, novelId)).all()
    const newSelfLoopIds = updatedRelationships
      .filter((row) => row.char_a_id === row.char_b_id && !preExistingSelfLoopIds.has(row.id))
      .map((row) => row.id)
    if (newSelfLoopIds.length > 0) tx.delete(RelationshipTable).where(inArray(RelationshipTable.id, newSelfLoopIds)).run()
    const keptRelationships = tx.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, novelId)).all()
    const relationshipGroups = new Map<string, typeof keptRelationships>()
    for (const row of keptRelationships) {
      const key = `${row.char_a_id}\u0000${row.char_b_id}\u0000${row.type}`
      const group = relationshipGroups.get(key) ?? []
      group.push(row)
      relationshipGroups.set(key, group)
    }
    for (const group of relationshipGroups.values()) {
      if (group.length < 2) continue
      const keptRel = group.reduce((best, cur) => (cur.description.length > best.description.length ? cur : best))
      tx.delete(RelationshipTable).where(
        inArray(RelationshipTable.id, group.filter((row) => row.id !== keptRel.id).map((row) => row.id)),
      ).run()
    }

    // 弧光目标：SET NULL 外键不丢弧光，全部改指主卡
    const arcRows = tx
      .select({ id: StoryArcTable.id })
      .from(StoryArcTable)
      .where(inArray(StoryArcTable.target_character_id, ids))
      .all()
    migrated.arcs = arcRows.length
    if (arcRows.length > 0) {
      tx
        .update(StoryArcTable)
        .set({ target_character_id: keepId, updated_at: Date.now() })
        .where(inArray(StoryArcTable.target_character_id, ids))
        .run()
    }

    // 地图图钉：同图唯一约束下保留主卡图钉，其余迁移
    const keepPinMapIds = new Set(
      tx
        .select({ map_id: CharacterMapPinTable.map_id })
        .from(CharacterMapPinTable)
        .where(eq(CharacterMapPinTable.character_id, keepId))
        .all()
        .map((row) => row.map_id),
    )
    for (const mergeId of ids) {
      const removedPins = tx
        .select()
        .from(CharacterMapPinTable)
        .where(eq(CharacterMapPinTable.character_id, mergeId))
        .all()
      for (const pin of removedPins) {
        if (keepPinMapIds.has(pin.map_id)) {
          tx.delete(CharacterMapPinTable).where(eq(CharacterMapPinTable.id, pin.id)).run()
        } else {
          tx
            .update(CharacterMapPinTable)
            .set({ character_id: keepId, updated_at: Date.now() })
            .where(eq(CharacterMapPinTable.id, pin.id))
            .run()
          keepPinMapIds.add(pin.map_id)
        }
        migrated.map_pins++
      }
    }

    // 实体引用：source/target 两侧都可能引用角色，迁移后按引用指纹去重
    const entityRefRows = tx
      .select()
      .from(EntityRefTable)
      .where(or(
        and(eq(EntityRefTable.source_type, "character"), inArray(EntityRefTable.source_id, ids)),
        and(eq(EntityRefTable.target_type, "character"), inArray(EntityRefTable.target_id, ids)),
      ))
      .all()
    migrated.entity_refs = entityRefRows.length
    if (entityRefRows.length > 0) {
      tx
        .update(EntityRefTable)
        .set({ source_id: keepId })
        .where(and(eq(EntityRefTable.source_type, "character"), inArray(EntityRefTable.source_id, ids)))
        .run()
      tx
        .update(EntityRefTable)
        .set({ target_id: keepId })
        .where(and(eq(EntityRefTable.target_type, "character"), inArray(EntityRefTable.target_id, ids)))
        .run()
      const allRefs = tx
        .select()
        .from(EntityRefTable)
        .where(or(eq(EntityRefTable.source_id, keepId), eq(EntityRefTable.target_id, keepId)))
        .all()
      const refKeys = new Set<string>()
      const duplicateRefIds: string[] = []
      for (const ref of allRefs) {
        const key = `${ref.source_type}\u0000${ref.source_id}\u0000${ref.target_type}\u0000${ref.target_id}\u0000${ref.ref_field}`
        if (refKeys.has(key)) duplicateRefIds.push(ref.id)
        else refKeys.add(key)
      }
      if (duplicateRefIds.length > 0) tx.delete(EntityRefTable).where(inArray(EntityRefTable.id, duplicateRefIds)).run()
    }

    // 待更新项：source/trigger 都可能引用角色
    const pendingUpdateRows = tx
      .select({ id: PendingUpdateTable.id })
      .from(PendingUpdateTable)
      .where(or(
        and(eq(PendingUpdateTable.source_type, "character"), inArray(PendingUpdateTable.source_id, ids)),
        and(eq(PendingUpdateTable.trigger_type, "character"), inArray(PendingUpdateTable.trigger_id, ids)),
      ))
      .all()
    migrated.pending_updates = pendingUpdateRows.length
    if (pendingUpdateRows.length > 0) {
      tx
        .update(PendingUpdateTable)
        .set({ source_id: keepId })
        .where(and(eq(PendingUpdateTable.source_type, "character"), inArray(PendingUpdateTable.source_id, ids)))
        .run()
      tx
        .update(PendingUpdateTable)
        .set({ trigger_id: keepId })
        .where(and(eq(PendingUpdateTable.trigger_type, "character"), inArray(PendingUpdateTable.trigger_id, ids)))
        .run()
    }

    // 记忆事实（agent-memory-system §3）：合并语义下事实归属延续——entity_hint 改指主卡
    const memoryFactRows = tx
      .select({ id: MemoryFactTable.id })
      .from(MemoryFactTable)
      .where(or(inArray(MemoryFactTable.entity_hint, ids), inArray(MemoryFactTable.retired_into, ids)))
      .all()
    migrated.memory_facts = memoryFactRows.length
    if (memoryFactRows.length > 0) {
      tx
        .update(MemoryFactTable)
        .set({ entity_hint: keepId, updated_at: Date.now() })
        .where(inArray(MemoryFactTable.entity_hint, ids))
        .run()
      tx
        .update(MemoryFactTable)
        .set({ retired_into: keepId, updated_at: Date.now() })
        .where(inArray(MemoryFactTable.retired_into, ids))
        .run()
    }

    // 描述历史：历史留痕改指主卡，保证影响面审计可追溯
    const historyRows = tx
      .select({ id: DescriptionHistoryTable.id })
      .from(DescriptionHistoryTable)
      .where(and(eq(DescriptionHistoryTable.entity_type, "character"), inArray(DescriptionHistoryTable.entity_id, ids)))
      .all()
    migrated.description_history = historyRows.length
    if (historyRows.length > 0) {
      tx
        .update(DescriptionHistoryTable)
        .set({ entity_id: keepId })
        .where(and(eq(DescriptionHistoryTable.entity_type, "character"), inArray(DescriptionHistoryTable.entity_id, ids)))
        .run()
    }

    // 候选设定 / 手工编辑队列 / 整理草案 / saga 会话：同指引用一并指向主卡
    const pendingSettingRows = tx
      .select({ id: PendingSettingTable.id })
      .from(PendingSettingTable)
      .where(or(inArray(PendingSettingTable.suggested_entity_id, ids), inArray(PendingSettingTable.merged_into, ids)))
      .all()
    migrated.pending_settings = pendingSettingRows.length
    if (pendingSettingRows.length > 0) {
      tx
        .update(PendingSettingTable)
        .set({ suggested_entity_id: keepId })
        .where(inArray(PendingSettingTable.suggested_entity_id, ids))
        .run()
      tx
        .update(PendingSettingTable)
        .set({ merged_into: keepId })
        .where(inArray(PendingSettingTable.merged_into, ids))
        .run()
    }

    const manualQueueRows = tx
      .select({ id: ManualEditSyncQueueTable.id })
      .from(ManualEditSyncQueueTable)
      .where(and(eq(ManualEditSyncQueueTable.entity, "character"), inArray(ManualEditSyncQueueTable.entity_id, ids)))
      .all()
    migrated.manual_edit_queue = manualQueueRows.length
    if (manualQueueRows.length > 0) {
      tx
        .update(ManualEditSyncQueueTable)
        .set({ entity_id: keepId })
        .where(and(eq(ManualEditSyncQueueTable.entity, "character"), inArray(ManualEditSyncQueueTable.entity_id, ids)))
        .run()
    }

    const stagedRows = tx
      .select()
      .from(StagedChangeTable)
      .where(and(eq(StagedChangeTable.entity_type, "character"), eq(StagedChangeTable.novel_id, novelId)))
      .all()
    for (const row of stagedRows) {
      let entryIds: unknown
      try {
        entryIds = JSON.parse(row.entry_ids)
      } catch {
        continue
      }
      if (!Array.isArray(entryIds) || !entryIds.some((id) => typeof id === "string" && ids.includes(id))) continue
      const nextIds = [...new Set(entryIds.map((id) => (typeof id === "string" && ids.includes(id) ? keepId : id)))]
      tx
        .update(StagedChangeTable)
        .set({ entry_ids: JSON.stringify(nextIds) })
        .where(eq(StagedChangeTable.id, row.id))
        .run()
      migrated.staged_changes++
    }

    const sagaRows = tx
      .select({ id: SagaSessionTable.id })
      .from(SagaSessionTable)
      .where(and(eq(SagaSessionTable.trigger_type, "character"), inArray(SagaSessionTable.trigger_id, ids)))
      .all()
    migrated.saga_sessions = sagaRows.length
    if (sagaRows.length > 0) {
      tx
        .update(SagaSessionTable)
        .set({ trigger_id: keepId })
        .where(and(eq(SagaSessionTable.trigger_type, "character"), inArray(SagaSessionTable.trigger_id, ids)))
        .run()
    }

    // setting_images 的 owner 是多态引用，没有外键级联；被合并角色的图片必须
    // 交给保留角色，否则角色行删除后图片永久不可达。
    const removedImages = tx
      .select({ id: SettingImageTable.id })
      .from(SettingImageTable)
      .where(
        and(
          eq(SettingImageTable.novel_id, novelId),
          eq(SettingImageTable.owner_type, "character"),
          inArray(SettingImageTable.owner_id, ids),
        ),
      )
      .orderBy(asc(SettingImageTable.sort_order))
      .all()
    if (removedImages.length > 0) {
      const [maxRow] = tx
        .select({ value: sql<number>`COALESCE(MAX(${SettingImageTable.sort_order}), -1)` })
        .from(SettingImageTable)
        .where(
          and(
            eq(SettingImageTable.novel_id, novelId),
            eq(SettingImageTable.owner_type, "character"),
            eq(SettingImageTable.owner_id, keepId),
          ),
        )
        .all()
      const nextSort = Number(maxRow?.value ?? -1) + 1
      for (const [index, image] of removedImages.entries()) {
        tx.update(SettingImageTable)
          .set({ owner_id: keepId, sort_order: nextSort + index })
          .where(eq(SettingImageTable.id, image.id))
          .run()
        migrated.setting_images++
      }
    }

    tx.delete(CharacterTable).where(inArray(CharacterTable.id, ids)).run()

    return {
      kept_id: keepId,
      merged_ids: ids,
      merged_count: ids.length,
      description_merged: extraDescs.length > 0,
      aliases,
      migrated,
    }
  })
}

export async function deduplicateCharacters(
  directory: string,
  novelId: string,
  dryRun = false,
  force = false,
): Promise<{
  duplicates: DuplicateGroup[]
  candidates: CharacterMergeCandidate[]
  total_removed: number
  dry_run: boolean
  warnings: string[]
}> {
  const db = getDb(directory)
  const chars = await db
    .select()
    .from(CharacterTable)
    .where(eq(CharacterTable.novel_id, novelId))
    .orderBy(CharacterTable.created_at)
    .all()

  const relationships = db
    .select({ charAId: RelationshipTable.char_a_id, charBId: RelationshipTable.char_b_id, type: RelationshipTable.type })
    .from(RelationshipTable)
    .where(eq(RelationshipTable.novel_id, novelId))
    .all()
  const candidates: CharacterMergeCandidate[] = findCharacterPairCandidates(chars, relationships)

  const byName = new Map<string, typeof chars>()
  for (const c of chars) {
    const arr = byName.get(c.name) ?? []
    arr.push(c)
    byName.set(c.name, arr)
  }

  const duplicates: DuplicateGroup[] = []
  const warnings: string[] = []
  let totalRemoved = 0

  for (const [name, group] of byName) {
    if (group.length < 2) continue

    const kept = group.reduce((best, cur) => (cur.description.length > best.description.length ? cur : best))
    const keptId = kept.id
    const removedIds = group.filter((c) => c.id !== keptId).map((c) => c.id)

    const otherDescs = group
      .filter((c) => c.id !== keptId && c.description.trim().length > 0)
      .map((c) => c.description.trim())
    const mergedDescription = otherDescs.length > 0 && otherDescs.some((d) => !kept.description.includes(d))

    if (!dryRun) {
      const maxOriginalLen = Math.max(...group.map((c) => c.description.length))
      if (!force && kept.description.length < maxOriginalLen) {
        warnings.push(
          `「${name}」保留描述 ${kept.description.length} 字 < 最长原始描述 ${maxOriginalLen} 字，疑似信息丢失，已跳过。请检查合并描述是否保留了所有信息，或设 force=true 强制执行。`,
        )
        duplicates.push({
          name,
          count: group.length,
          kept_id: keptId,
          removed_ids: removedIds,
          merged_description: false,
          records: group.map((c) => ({ id: c.id, role: c.role, description: c.description, created_at: c.created_at })),
        })
        continue
      }

      // 同名机械合并复用 mergeCharactersIntoTarget：描述/档案非破坏合并 + 全量引用迁移 + 删行同事务
      await mergeCharactersIntoTarget(directory, novelId, keptId, removedIds)
    }

    duplicates.push({
      name,
      count: group.length,
      kept_id: keptId,
      removed_ids: removedIds,
      merged_description: mergedDescription,
      records: group.map((c) => ({
        id: c.id,
        role: c.role,
        description: c.description,
        created_at: c.created_at,
      })),
    })
    totalRemoved += removedIds.length
  }

  return { duplicates, candidates, total_removed: totalRemoved, dry_run: dryRun, warnings }
}

export interface DuplicateRelGroup {
  char_a_id: string
  char_b_id: string
  type: string
  count: number
  kept_id: string
  removed_ids: string[]
  records: { id: string; description: string }[]
}

export async function deduplicateRelationships(
  directory: string,
  novelId: string,
  dryRun = false,
  force = false,
): Promise<{
  duplicates: DuplicateRelGroup[]
  total_removed: number
  dry_run: boolean
  warnings: string[]
}> {
  const db = getDb(directory)
  const rels = await db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, novelId)).all()

  const keyOf = (r: (typeof rels)[number]) => `${r.char_a_id}|${r.char_b_id}|${r.type}`
  const byKey = new Map<string, typeof rels>()
  for (const r of rels) {
    const arr = byKey.get(keyOf(r)) ?? []
    arr.push(r)
    byKey.set(keyOf(r), arr)
  }

  const duplicates: DuplicateRelGroup[] = []
  const warnings: string[] = []
  let totalRemoved = 0

  for (const [, group] of byKey) {
    if (group.length < 2) continue

    const kept = group.reduce((best, cur) => (cur.description.length > best.description.length ? cur : best))
    const keptId = kept.id
    const removedIds = group.filter((r) => r.id !== keptId).map((r) => r.id)

    if (!dryRun) {
      const maxOriginalLen = Math.max(...group.map((r) => r.description.length))
      if (!force && kept.description.length < maxOriginalLen) {
        warnings.push(
          `关系 ${kept.char_a_id.slice(0, 8)} ↔ ${kept.char_b_id.slice(0, 8)} [${kept.type}] 保留描述 ${kept.description.length} 字 < 最长原始描述 ${maxOriginalLen} 字，疑似信息丢失，已跳过。请检查合并描述或设 force=true 强制执行。`,
        )
        duplicates.push({
          char_a_id: kept.char_a_id,
          char_b_id: kept.char_b_id,
          type: kept.type,
          count: group.length,
          kept_id: keptId,
          removed_ids: removedIds,
          records: group.map((r) => ({ id: r.id, description: r.description })),
        })
        continue
      }

      const otherDescs = group
        .filter((r) => r.id !== keptId && r.description.trim().length > 0)
        .map((r) => r.description.trim())
      if (otherDescs.length > 0 && otherDescs.some((d) => !kept.description.includes(d))) {
        const combined = [kept.description.trim(), ...otherDescs]
          .filter((v, i, arr) => arr.indexOf(v) === i)
          .join("\n\n---\n\n")
        await db.update(RelationshipTable).set({ description: combined }).where(eq(RelationshipTable.id, keptId)).run()
      }

      await db.delete(RelationshipTable).where(inArray(RelationshipTable.id, removedIds)).run()
    }

    duplicates.push({
      char_a_id: kept.char_a_id,
      char_b_id: kept.char_b_id,
      type: kept.type,
      count: group.length,
      kept_id: keptId,
      removed_ids: removedIds,
      records: group.map((r) => ({ id: r.id, description: r.description })),
    })
    totalRemoved += removedIds.length
  }

  return { duplicates, total_removed: totalRemoved, dry_run: dryRun, warnings }
}

export async function archiveDescription(
  directory: string,
  novelId: string,
  entityType: string,
  entityId: string,
  oldValue: string,
  newValue: string,
  field = "description",
): Promise<void> {
  if (oldValue === newValue) return
  const db = getDb(directory)
  await db
    .insert(DescriptionHistoryTable)
    .values({
      id: crypto.randomUUID(),
      novel_id: novelId,
      entity_type: entityType,
      entity_id: entityId,
      field,
      old_value: oldValue,
      new_value: newValue,
    })
    .run()
}

export async function listDescriptionHistory(
  directory: string,
  entityType: string,
  entityId: string,
): Promise<
  Array<{
    id: string
    field: string
    old_value: string
    new_value: string
    old_len: number
    new_len: number
    created_at: number
  }>
> {
  const db = getDb(directory)
  const rows = await db
    .select()
    .from(DescriptionHistoryTable)
    .where(and(eq(DescriptionHistoryTable.entity_type, entityType), eq(DescriptionHistoryTable.entity_id, entityId)))
    .orderBy(desc(sql`rowid`))
    .all()
  return rows.map((r) => ({
    id: r.id,
    field: r.field,
    old_value: r.old_value,
    new_value: r.new_value,
    old_len: r.old_value.length,
    new_len: r.new_value.length,
    created_at: r.created_at,
  }))
}

export async function restoreDescription(
  directory: string,
  historyId: string,
): Promise<{
  entity_type: string
  entity_id: string
  field: string
  restored_value: string
} | null> {
  const db = getDb(directory)
  const [entry] = await db.select().from(DescriptionHistoryTable).where(eq(DescriptionHistoryTable.id, historyId)).all()
  if (!entry) return null

  const oldValue = entry.old_value

  if (entry.entity_type === "character") {
    await db.update(CharacterTable).set({ description: oldValue }).where(eq(CharacterTable.id, entry.entity_id)).run()
  } else if (entry.entity_type === "relationship") {
    if (entry.field === "type") {
      await db.update(RelationshipTable).set({ type: oldValue }).where(eq(RelationshipTable.id, entry.entity_id)).run()
    } else {
      // 默认按 description 恢复（兼容历史 description 字段归档）
      await db
        .update(RelationshipTable)
        .set({ description: oldValue })
        .where(eq(RelationshipTable.id, entry.entity_id))
        .run()
    }
  } else if (entry.entity_type === "world_entry") {
    const field = entry.field as "category" | "title" | "content"
    await db.update(WorldEntryTable).set({ [field]: oldValue }).where(eq(WorldEntryTable.id, entry.entity_id)).run()
  } else if (entry.entity_type === "plot_thread") {
    const field = entry.field as "title" | "status" | "priority" | "description"
    await db.update(PlotThreadTable).set({ [field]: oldValue }).where(eq(PlotThreadTable.id, entry.entity_id)).run()
  } else if (entry.entity_type === "foreshadowing") {
    const field = entry.field as "content" | "state"
    await db.update(ForeshadowingTable).set({ [field]: oldValue }).where(eq(ForeshadowingTable.id, entry.entity_id)).run()
  }

  await archiveDescription(
    directory,
    entry.novel_id,
    entry.entity_type,
    entry.entity_id,
    entry.new_value,
    oldValue,
    entry.field,
  )

  return {
    entity_type: entry.entity_type,
    entity_id: entry.entity_id,
    field: entry.field,
    restored_value: oldValue,
  }
}

/**
 * 从 observer delta 中确定性拼接故事主轴条目并追加到 novels.story_spine。
 * 格式：第N章：{摘要}。伏笔：{内容前30字}...
 * 不调用 LLM；无 chapter_summary 时跳过。
 */
function updateStorySpine(
  db: ReturnType<typeof getDb>,
  novelId: string,
  chapterId: string,
  delta: StateDelta,
): void {
  const summaryEntry = delta.find((e) => e.fact_type === "chapter_summary")
  if (!summaryEntry) return

  const data = summaryEntry.data as Record<string, unknown>
  const summary = typeof data.summary === "string" ? data.summary : ""
  if (!summary) return

  // 确定章节序号
  const [chapter] = db.select({ order: ChapterTable.order }).from(ChapterTable).where(eq(ChapterTable.id, chapterId)).all()
  const chapterOrder = chapter?.order ?? 0
  if (chapterOrder <= 0) return

  // 拼接伏笔悬念部分
  const plantedForeshadows = delta.filter(
    (e) => e.fact_type === "foreshadow" && (e.data as Record<string, unknown>).state === "planted",
  )
  let spineEntry = `第${chapterOrder}章：${summary.slice(0, 120)}`
  if (plantedForeshadows.length > 0) {
    const firstFs = plantedForeshadows[0].data as Record<string, unknown>
    const fsContent = typeof firstFs.content === "string" ? firstFs.content : ""
    if (fsContent) spineEntry += `。伏笔：${fsContent.slice(0, 30)}...`
  }
  spineEntry += "\n"

  // 写入 story_spine：同章条目锚点内替换（重跑幂等），否则追加。
  // 条目以「第N章：」开头、到下一个「第M章：」或文末为一个块。
  const [novel] = db.select({ story_spine: NovelTable.story_spine }).from(NovelTable).where(eq(NovelTable.id, novelId)).all()
  const current = novel?.story_spine ?? ""
  const block = new RegExp(`第${chapterOrder}章：[\\s\\S]*?(?=第\\d+章：|$)`)
  const updated = block.test(current) ? current.replace(block, spineEntry) : current + spineEntry
  db.update(NovelTable).set({ story_spine: updated }).where(eq(NovelTable.id, novelId)).run()
}
