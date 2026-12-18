import { eq, isNull, or, sql } from "drizzle-orm"
import {
  getDb,
  TechniqueTable,
  TechniqueFeedbackTable,
  TechniqueShadowLogTable,
  NovelTable,
  replaceTechniqueFtsRow,
  type Tx,
} from "./session-store.js"
import type { Db } from "@opennovel-ai/novel-store"
import type {
  TechniqueEntry,
  TechniqueEvidence,
  TechniqueQuery,
  RetrievedTechnique,
  TechniqueFeedback,
  ShadowLogEntry,
  TechniqueLevel,
  TechniqueScope,
} from "./technique.js"
import { rankTechniques, type TechniqueRetrievalInput, type TechniqueRetrievalSignals } from "./technique-retrieval.js"

export function upsertTechniqueTx(db: Db | Tx, entry: TechniqueEntry): void {
  db
    .insert(TechniqueTable)
    .values({
      id: entry.id,
      name: entry.name,
      principle: entry.principle,
      instruction: entry.instruction,
      scene_types: JSON.stringify(entry.sceneTypes),
      level: entry.level,
      evidence: JSON.stringify(entry.evidence),
      common_misuse: entry.commonMisuse,
      when_to_use: entry.whenToUse ?? null,
      problem_tags: entry.problemTags ? JSON.stringify(entry.problemTags) : null,
      confidence: entry.confidence,
      status: entry.status,
      scope: entry.scope,
      embedding: entry.embedding ? JSON.stringify(entry.embedding) : null,
      usage_count: entry.usageCount,
      last_used_at: entry.lastUsedAt,
      novel_id: entry.novelId ?? null,
      created_at: entry.createdAt,
      updated_at: entry.updatedAt,
    })
    .onConflictDoUpdate({
      target: TechniqueTable.id,
      set: {
        name: entry.name,
        principle: entry.principle,
        instruction: entry.instruction,
        scene_types: JSON.stringify(entry.sceneTypes),
        level: entry.level,
        evidence: JSON.stringify(entry.evidence),
        common_misuse: entry.commonMisuse,
        when_to_use: entry.whenToUse ?? null,
        problem_tags: entry.problemTags ? JSON.stringify(entry.problemTags) : null,
        confidence: entry.confidence,
        status: entry.status,
        scope: entry.scope,
        embedding: entry.embedding ? JSON.stringify(entry.embedding) : null,
        novel_id: entry.novelId ?? null,
        updated_at: Date.now(),
      },
    })
    .run()
  replaceTechniqueFtsRow(db, {
    id: entry.id,
    novelId: entry.novelId,
    name: entry.name,
    principle: entry.principle,
    instruction: entry.instruction,
    commonMisuse: entry.commonMisuse,
    whenToUse: entry.whenToUse,
    problemTags: entry.problemTags,
    sceneTypes: entry.sceneTypes,
    evidence: entry.evidence,
  })
}

export async function upsertTechnique(entry: TechniqueEntry, directory?: string | null): Promise<void> {
  upsertTechniqueTx(getDb(directory), entry)
}

function loadTechniqueRows(db: Db | Tx, novelId?: string | null) {
  if (!novelId) return db.select().from(TechniqueTable).all()
  const novels = db.select({ id: NovelTable.id }).from(NovelTable).limit(2).all()
  const singleBookFallback = novels.length === 1 && novels[0]?.id === novelId
  const ownership = singleBookFallback
    ? or(eq(TechniqueTable.novel_id, novelId), isNull(TechniqueTable.novel_id))
    : eq(TechniqueTable.novel_id, novelId)
  return db.select().from(TechniqueTable).where(ownership).all()
}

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

async function loadRetrievalSignals(
  db: Db | Tx,
  input: TechniqueRetrievalInput,
  chapterOrder?: number,
): Promise<TechniqueRetrievalSignals> {
  const feedbackRows = db
    .select({
      technique_id: TechniqueFeedbackTable.technique_id,
      score: TechniqueFeedbackTable.score,
      was_used: TechniqueFeedbackTable.was_used,
    })
    .from(TechniqueFeedbackTable)
    .all()
  const feedbackTotals = new Map<string, { sum: number; count: number }>()
  for (const row of feedbackRows) {
    const current = feedbackTotals.get(row.technique_id) ?? { sum: 0, count: 0 }
    current.sum += row.was_used === 1 ? row.score : 0
    current.count += 1
    feedbackTotals.set(row.technique_id, current)
  }
  const feedbackSuccess = new Map(
    [...feedbackTotals.entries()].map(([id, value]) => [id, value.count > 0 ? value.sum / value.count : 0]),
  )

  const usageRows = db
    .select({
      id: TechniqueTable.id,
      usage_count: TechniqueTable.usage_count,
      usage_ledger: TechniqueTable.usage_ledger,
    })
    .from(TechniqueTable)
    .all()
  const saturationCount = new Map<string, number>()
  for (const row of usageRows) {
    const ledger = parseLedger(row.usage_ledger)
    const recent =
      chapterOrder === undefined
        ? ledger.reduce((sum, item) => sum + item.count, 0) || row.usage_count
        : ledger
            .filter((item) => item.chapter >= Math.max(1, chapterOrder - 14) && item.chapter <= chapterOrder)
            .reduce((sum, item) => sum + item.count, 0)
    saturationCount.set(row.id, recent)
  }

  const ftsMatch = new Map<string, number>()
  const text = [input.query ?? "", input.contextText ?? ""].filter((value) => value.trim().length > 0).join(" ")
  const matchQuery = text.replace(/["*():^]/g, " ").trim().slice(0, 200)
  if (matchQuery.length >= 3) {
    try {
      const novelClause = input.novelId ? sql` AND novel_id = ${input.novelId}` : sql``
      const rows = await db.all(
        sql`SELECT technique_id FROM technique_fts WHERE technique_fts MATCH ${matchQuery}${novelClause} LIMIT 200`,
      ) as Array<{ technique_id?: unknown }>
      for (const row of rows) {
        if (typeof row.technique_id === "string") ftsMatch.set(row.technique_id, 0.8)
      }
    } catch {
      // FTS 不可用或查询语法不兼容时使用内存词项相关度回退。
    }
  }
  return { feedbackSuccess, saturationCount, ftsMatch }
}

export async function retrieveTechniques(
  input: TechniqueRetrievalInput,
  directory?: string | null,
  chapterOrder?: number,
): Promise<RetrievedTechnique[]> {
  const db = getDb(directory)
  const entries = loadTechniqueRows(db, input.novelId).map(rowToEntry)
  const signals = await loadRetrievalSignals(db, input, chapterOrder)
  return rankTechniques(entries, input, signals)
}

export async function queryTechniques(
  query: TechniqueQuery,
  directory?: string | null,
): Promise<RetrievedTechnique[]> {
  return retrieveTechniques(
    {
      novelId: query.novelId,
      query: query.query,
      contextText: query.contextText,
      sceneType: query.sceneType,
      sceneTypes: query.sceneTypes,
      level: query.level,
      purpose: query.purpose,
      minConfidence: query.minConfidence,
      allowAdult: query.allowAdult,
      limit: query.limit,
    },
    directory,
    query.chapterOrder,
  )
}

export async function listTechniques(directory?: string | null, novelId?: string | null): Promise<TechniqueEntry[]> {
  return loadTechniqueRows(getDb(directory), novelId).map(rowToEntry)
}

export async function listTechniqueEntriesForNovel(
  novelId: string,
  directory?: string | null,
): Promise<TechniqueEntry[]> {
  return listTechniques(directory, novelId)
}

/** 规范化名称匹配:trim + 空白折叠 + 大小写归一 */
function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase()
}

export function findTechniquesByNameTx(
  db: Db | Tx,
  name: string,
  novelId?: string | null,
): TechniqueEntry[] {
  const target = normalizeName(name)
  const rows = loadTechniqueRows(db, novelId)
  return rows.map(rowToEntry).filter((entry) => normalizeName(entry.name) === target)
}

export function findTechniqueByIdTx(db: Db | Tx, id: string, novelId?: string | null): TechniqueEntry | undefined {
  return loadTechniqueRows(db, novelId)
    .map(rowToEntry)
    .find((entry) => entry.id === id)
}

export async function findTechniquesByName(
  name: string,
  directory?: string | null,
  novelId?: string | null,
): Promise<TechniqueEntry[]> {
  return findTechniquesByNameTx(getDb(directory), name, novelId)
}

/**
 * 按 excerpt 去重追加证据，不改 status/confidence/usage_count（合并不动状态机）；
 * 同时补齐检索元数据：when_to_use 仅在原值为空时补，problem_tags 取并集。
 */
export function mergeTechniqueEvidenceTx(
  db: Db | Tx,
  id: string,
  evidence: TechniqueEvidence[],
  metadata?: { whenToUse?: string; problemTags?: string[] },
): boolean {
  const [row] = db.select().from(TechniqueTable).where(eq(TechniqueTable.id, id)).all()
  if (!row) return false
  const existing = parseEvidence(row.evidence)
  const known = new Set(existing.map((e) => e.excerpt))
  const merged = [...existing, ...evidence.filter((e) => !known.has(e.excerpt))]
  const mergedJson = JSON.stringify(merged)
  const existingWhenToUse = (row.when_to_use ?? "").trim()
  const incomingWhenToUse = metadata?.whenToUse?.trim() ?? ""
  const nextWhenToUse =
    existingWhenToUse.length > 0 ? row.when_to_use : incomingWhenToUse.length > 0 ? incomingWhenToUse : row.when_to_use
  const nextProblemTags = [
    ...new Set([...parseStringArray(row.problem_tags), ...(metadata?.problemTags ?? []).map((tag) => tag.trim())]),
  ].filter((tag) => tag.length > 0)
  db
    .update(TechniqueTable)
    .set({
      evidence: mergedJson,
      when_to_use: nextWhenToUse,
      problem_tags: nextProblemTags.length > 0 ? JSON.stringify(nextProblemTags) : row.problem_tags,
      updated_at: Date.now(),
    })
    .where(eq(TechniqueTable.id, id))
    .run()
  replaceTechniqueFtsRow(db, {
    id: row.id,
    novelId: row.novel_id,
    name: row.name,
    principle: row.principle,
    instruction: row.instruction,
    commonMisuse: row.common_misuse,
    whenToUse: nextWhenToUse,
    problemTags: nextProblemTags,
    sceneTypes: parseStringArray(row.scene_types),
    evidence: merged,
  })
  return true
}

export async function mergeTechniqueEvidence(
  id: string,
  evidence: TechniqueEvidence[],
  directory?: string | null,
): Promise<boolean> {
  return mergeTechniqueEvidenceTx(getDb(directory), id, evidence)
}

/** 重分类用：仅更新 level 并触碰 updated_at，状态/置信度/证据不动 */
export async function updateTechniqueLevel(
  id: string,
  level: TechniqueLevel,
  directory?: string | null,
): Promise<void> {
  const db = getDb(directory)
  await db.update(TechniqueTable).set({ level, updated_at: Date.now() }).where(eq(TechniqueTable.id, id))
}

/** 内容性质重判用：更新 scope 并记录已重判时间，证据/状态/置信度/使用次数不动 */
export async function updateTechniqueScope(
  id: string,
  scope: TechniqueScope,
  directory?: string | null,
): Promise<void> {
  const db = getDb(directory)
  const now = Date.now()
  await db
    .update(TechniqueTable)
    .set({ scope, scope_reviewed_at: now, updated_at: now })
    .where(eq(TechniqueTable.id, id))
}

export async function updateTechniqueStatus(
  id: string,
  status: string,
  directory?: string | null,
): Promise<void> {
  const db = getDb(directory)
  await db.update(TechniqueTable).set({ status, updated_at: Date.now() }).where(eq(TechniqueTable.id, id))
}

/** 注入发生时递增使用次数并记录最近使用时间（异步尽力而为，失败由调用方吞掉） */
export async function incrementTechniqueUsage(
  id: string,
  directory?: string | null,
  chapterOrder?: number,
): Promise<void> {
  const db = getDb(directory)
  const [row] = await db
    .select({ usage_count: TechniqueTable.usage_count, usage_ledger: TechniqueTable.usage_ledger })
    .from(TechniqueTable)
    .where(eq(TechniqueTable.id, id))
    .all()
  if (!row) return
  // 饱和度账本（agent-memory-system §2.2）：usage_count 只有总量，防口口癖需要按章分布。
  // 传入章序时合并同章条目（同章多次注入只累加 count），按章序升序落盘保证确定性。
  const ledger = chapterOrder === undefined ? row.usage_ledger : mergeLedgerEntry(row.usage_ledger, chapterOrder)
  await db
    .update(TechniqueTable)
    .set({ usage_count: row.usage_count + 1, last_used_at: Date.now(), usage_ledger: ledger })
    .where(eq(TechniqueTable.id, id))
}

/** 账本条目合并：同章 count+1，新章追加，按章序升序（与 memory-injection 的 parseUsageLedger 口径互逆） */
function mergeLedgerEntry(raw: string, chapterOrder: number): string {
  let entries: Array<{ chapter: number; count: number }> = []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      entries = parsed.flatMap((entry: unknown) => {
        if (typeof entry !== "object" || entry === null) return []
        if (!("chapter" in entry) || !("count" in entry)) return []
        if (typeof entry.chapter !== "number" || typeof entry.count !== "number") return []
        return [{ chapter: entry.chapter, count: entry.count }]
      })
    }
  } catch {
    entries = []
  }
  const existing = entries.find((entry) => entry.chapter === chapterOrder)
  if (existing) existing.count += 1
  else entries.push({ chapter: chapterOrder, count: 1 })
  entries.sort((a, b) => a.chapter - b.chapter)
  return JSON.stringify(entries)
}

/**
 * 作者确认转正（agent-memory-system §2.2）：unverified → verified 必须经作者显式确认，
 * 反馈积累只推 confidence，不再自动流转状态（对齐横切状态机 approved 的人工闸门语义）。
 */
export async function verifyTechnique(
  id: string,
  directory?: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb(directory)
  const [row] = await db
    .select({ status: TechniqueTable.status, confidence: TechniqueTable.confidence })
    .from(TechniqueTable)
    .where(eq(TechniqueTable.id, id))
    .all()
  if (!row) return { ok: false, error: `技法不存在：${id.slice(0, 8)}` }
  if (row.status === "verified") return { ok: false, error: "技法已是 verified，无需重复确认" }
  if (row.status !== "unverified") return { ok: false, error: `技法当前状态为 ${row.status}，只有 unverified 可转正` }
  await db.update(TechniqueTable).set({ status: "verified", updated_at: Date.now() }).where(eq(TechniqueTable.id, id))
  return { ok: true }
}

/**
 * 晋升固化留痕（agent-memory-system §6 通道 3）：技巧经验固化进分层规范文件后，
 * 技法行 status → retired（不删行），promoted_from 记录固化落点（规范文件路径）。
 * 仅 verified 技法可固化（先过 8.2 的作者确认门槛）。
 */
export async function retireTechniqueAsPromoted(
  id: string,
  specPath: string,
  directory?: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = getDb(directory)
  const [row] = await db
    .select({ status: TechniqueTable.status })
    .from(TechniqueTable)
    .where(eq(TechniqueTable.id, id))
    .all()
  if (!row) return { ok: false, error: `技法不存在：${id.slice(0, 8)}` }
  if (row.status !== "verified") return { ok: false, error: `只有 verified 技法可固化（当前 ${row.status}），请先经作者确认转正` }
  await db
    .update(TechniqueTable)
    .set({ status: "retired", promoted_from: specPath, updated_at: Date.now() })
    .where(eq(TechniqueTable.id, id))
  return { ok: true }
}

export async function recordFeedback(feedback: TechniqueFeedback, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.insert(TechniqueFeedbackTable).values({
    id: `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    technique_id: feedback.techniqueId,
    chapter_id: feedback.chapterId,
    score: feedback.score,
    was_used: feedback.wasUsed ? 1 : 0,
    comment: feedback.comment,
    created_at: feedback.createdAt,
  })
}

export async function recordShadowLog(log: ShadowLogEntry, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  await db.insert(TechniqueShadowLogTable).values({
    id: log.id,
    novel_id: log.novelId,
    chapter_number: log.chapterNumber,
    scene_type: log.sceneType,
    query_text: log.queryText,
    retrieved_technique_ids: JSON.stringify(log.retrievedTechniqueIds),
    retrieved_technique_names: JSON.stringify(log.retrievedTechniqueNames),
    created_at: log.createdAt,
  })
}

export async function updateConfidenceFromFeedback(techniqueId: string, directory?: string | null): Promise<void> {
  const db = getDb(directory)
  const [technique] = await db
    .select()
    .from(TechniqueTable)
    .where(eq(TechniqueTable.id, techniqueId))
    .all()
  if (!technique) return

  const feedbacks = await db
    .select()
    .from(TechniqueFeedbackTable)
    .where(eq(TechniqueFeedbackTable.technique_id, techniqueId))
    .all()
  if (feedbacks.length === 0) return

  const avgScore =
    feedbacks.reduce((sum, feedback) => sum + (feedback.was_used === 1 ? feedback.score : 0), 0) / feedbacks.length
  // 贝叶斯加权：先验权重随反馈量递减，反馈越多越主导
  const priorWeight = Math.max(1, 5 - feedbacks.length)
  const newConfidence = Math.min(
    1,
    Math.max(0, (technique.confidence * priorWeight + avgScore * feedbacks.length) / (priorWeight + feedbacks.length)),
  )
  // 反馈只推 confidence：unverified → verified 需作者显式确认（verifyTechnique），不自动流转
  // （agent-memory-system §2.2 作者确认转正门槛）
  await db
    .update(TechniqueTable)
    .set({ confidence: newConfidence, updated_at: Date.now() })
    .where(eq(TechniqueTable.id, techniqueId))
}

function rowToEntry(row: typeof TechniqueTable.$inferSelect): TechniqueEntry {
  return {
    id: row.id,
    name: row.name,
    principle: row.principle,
    instruction: row.instruction,
    sceneTypes: parseStringArray(row.scene_types),
    level: row.level as TechniqueEntry["level"],
    evidence: parseEvidence(row.evidence),
    commonMisuse: row.common_misuse,
    whenToUse: row.when_to_use ?? "",
    problemTags: parseStringArray(row.problem_tags),
    confidence: row.confidence,
    status: row.status as TechniqueEntry["status"],
    scope: (row.scope ?? "general") as TechniqueEntry["scope"],
    embedding: row.embedding ? JSON.parse(row.embedding) : null,
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    novelId: row.novel_id ?? null,
  }
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function parseEvidence(raw: string): TechniqueEvidence[] {
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as TechniqueEvidence[]) : []
  } catch {
    return []
  }
}
