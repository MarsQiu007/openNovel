import { eq, ne, gte, desc, and } from "drizzle-orm"
import { getDb, TechniqueTable, TechniqueFeedbackTable, TechniqueShadowLogTable, type Tx } from "./session-store.js"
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
import { canonicalSceneIntersection } from "./technique.js"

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
      confidence: entry.confidence,
      status: entry.status,
      scope: entry.scope,
      embedding: entry.embedding ? JSON.stringify(entry.embedding) : null,
      usage_count: entry.usageCount,
      last_used_at: entry.lastUsedAt,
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
        confidence: entry.confidence,
        status: entry.status,
        scope: entry.scope,
        embedding: entry.embedding ? JSON.stringify(entry.embedding) : null,
        updated_at: Date.now(),
      },
    })
    .run()
}

export async function upsertTechnique(entry: TechniqueEntry, directory?: string | null): Promise<void> {
  upsertTechniqueTx(getDb(directory), entry)
}

/** 未验证新品曝光位:置信度前列之外额外纳入的最近入库 unverified 条数 */
const UNVERIFIED_SPOTS = 2

/** 召回全量取数的宽松安全阀:本地单表实际条数十至百级,防未来数据膨胀,超出按排序键截断后再过滤 */
const QUERY_FETCH_CAP = 500

export async function queryTechniques(
  query: TechniqueQuery,
  directory?: string | null,
): Promise<RetrievedTechnique[]> {
  const limit = query.limit ?? 10
  const matchesQuery = (entry: TechniqueEntry) => {
    const canonical = canonicalSceneIntersection(entry.sceneTypes)
    // 空交集（历史自由文本标签）视为跨场景通用：按"通用身份"参与任意场景候选，不因标签词表问题被静默过滤
    // general 查询（场景推断不出/跨场景）不做场景标签过滤：库内技法普遍只带具体场景标签，严格命中会导致候选恒空
    const sceneMatch =
      query.sceneType === "general" || canonical.length === 0 || canonical.includes(query.sceneType)
    return sceneMatch && (query.level === undefined || entry.level === query.level)
  }

  const db = getDb(directory)
  const conditions = []
  if (query.minConfidence !== undefined) {
    conditions.push(gte(TechniqueTable.confidence, query.minConfidence))
  }
  // 内容性质双闸门：未显式放行时排除 adult 条目
  if (query.allowAdult !== true) {
    conditions.push(ne(TechniqueTable.scope, "adult"))
  }
  // 先取数后过滤：SQL 层不截断到 limit（仅宽松上限防膨胀），场景过滤与排序截取统一在内存进行
  const rows = await db
    .select()
    .from(TechniqueTable)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(TechniqueTable.confidence))
    .limit(QUERY_FETCH_CAP)
    .all()
  const confidenceHits = rows.map(rowToEntry).filter(matchesQuery).map((entry) => ({ entry, matchScore: entry.confidence }))

  // 曝光位:按入库时间取最近 unverified 新品,让 shadow 反馈闭环覆盖到它们;先场景过滤再占位,尊重 minConfidence 门槛
  const freshConditions = [eq(TechniqueTable.status, "unverified")]
  if (query.minConfidence !== undefined) {
    freshConditions.push(gte(TechniqueTable.confidence, query.minConfidence))
  }
  if (query.allowAdult !== true) {
    freshConditions.push(ne(TechniqueTable.scope, "adult"))
  }
  const freshRows = await db
    .select()
    .from(TechniqueTable)
    .where(and(...freshConditions))
    .orderBy(desc(TechniqueTable.created_at))
    .limit(QUERY_FETCH_CAP)
    .all()
  const freshHits = freshRows.map(rowToEntry).filter(matchesQuery).map((entry) => ({ entry, matchScore: entry.confidence }))

  // 曝光位先行：按入库时间取最近 unverified 新品，id 兜底保证并列时全序确定
  const fresh = freshHits
    .sort((a, b) => b.entry.createdAt - a.entry.createdAt || a.entry.id.localeCompare(b.entry.id))
    .slice(0, UNVERIFIED_SPOTS)
  const freshKeys = new Set(fresh.map((hit) => hit.entry.id))
  // 置信度排序剔除曝光位命中，避免新品重复占位；置信度并列按入库时间打破平局
  const byConfidence = confidenceHits
    .filter((hit) => !freshKeys.has(hit.entry.id))
    .sort(
      (a, b) =>
        b.entry.confidence - a.entry.confidence ||
        b.entry.createdAt - a.entry.createdAt ||
        a.entry.id.localeCompare(b.entry.id),
    )
  // 新品占尾部固定位：先让出 fresh 槽位，保证曝光位不被置信度前列挤掉
  const head = byConfidence.slice(0, Math.max(0, limit - fresh.length))
  return [...head, ...fresh]
}

export async function listTechniques(directory?: string | null): Promise<TechniqueEntry[]> {
  const db = getDb(directory)
  const rows = await db.select().from(TechniqueTable).all()
  return rows.map(rowToEntry)
}

/** 规范化名称匹配:trim + 空白折叠 + 大小写归一 */
function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase()
}

export function findTechniquesByNameTx(db: Db | Tx, name: string): TechniqueEntry[] {
  const target = normalizeName(name)
  const rows = db.select().from(TechniqueTable).all()
  return rows.map(rowToEntry).filter((entry) => normalizeName(entry.name) === target)
}

export async function findTechniquesByName(
  name: string,
  directory?: string | null,
): Promise<TechniqueEntry[]> {
  return findTechniquesByNameTx(getDb(directory), name)
}

/** 按 excerpt 去重追加证据,不改 status/confidence/usage_count(合并不动状态机) */
export function mergeTechniqueEvidenceTx(db: Db | Tx, id: string, evidence: TechniqueEvidence[]): boolean {
  const [row] = db.select().from(TechniqueTable).where(eq(TechniqueTable.id, id)).all()
  if (!row) return false
  const existing: TechniqueEvidence[] = JSON.parse(row.evidence)
  const known = new Set(existing.map((e) => e.excerpt))
  const merged = [...existing, ...evidence.filter((e) => !known.has(e.excerpt))]
  db
    .update(TechniqueTable)
    .set({ evidence: JSON.stringify(merged), updated_at: Date.now() })
    .where(eq(TechniqueTable.id, id))
    .run()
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

  const avgScore = feedbacks.reduce((sum, f) => sum + f.score, 0) / feedbacks.length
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
    sceneTypes: JSON.parse(row.scene_types),
    level: row.level as TechniqueEntry["level"],
    evidence: JSON.parse(row.evidence),
    commonMisuse: row.common_misuse,
    confidence: row.confidence,
    status: row.status as TechniqueEntry["status"],
    scope: (row.scope ?? "general") as TechniqueEntry["scope"],
    embedding: row.embedding ? JSON.parse(row.embedding) : null,
    usageCount: row.usage_count,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}
