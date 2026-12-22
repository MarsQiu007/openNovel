/**
 * 小说写作 CLI 业务逻辑
 *
 * 提供 initNovelProject 和 createBook 两个核心函数，供 CLI 命令调用。
 * 数据库访问走 @opennovel-ai/novel-store 共享连接（env > cwd 解析、按路径缓存、closeDb 可驱逐）。
 */

import { eq, desc } from "drizzle-orm"
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core"
import { join, resolve } from "path"
import { existsSync, mkdirSync, writeFileSync } from "fs"
import { readFile, writeFile } from "fs/promises"
import { DEFAULT_NOVEL_MODE_CONFIG, getDb } from "@opennovel-ai/novel-store"
import { isTechniqueLevel, LEVEL_CRITERIA } from "./technique.js"
import { extractJsonValue } from "./technique-extract.js"

// ─── 题材枚举 ───

/** 支持的 8 种题材 */
export const GENRES = ["玄幻", "都市", "仙侠", "历史", "科幻", "悬疑", "言情", "游戏"] as const

/** 题材类型 */
export type Genre = (typeof GENRES)[number]

/** 验证题材是否合法 */
export function isValidGenre(value: string): value is Genre {
  return GENRES.includes(value as Genre)
}

// ─── 本地表定义（与 packages/core/src/session/sql.ts 保持一致） ───

/** 小说表 */
const NovelTable = sqliteTable("novels", {
  id: text().primaryKey(),
  title: text().notNull(),
  genre: text().notNull(),
  synopsis: text().notNull().default(""),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
  updated_at: integer()
    .notNull()
    .$default(() => Date.now()),
  status: text().notNull().default("draft"),
})

/** 会话表（用于查找最近会话） */
const SessionTable = sqliteTable("session", {
  id: text().primaryKey(),
  title: text().notNull(),
  time_created: integer(),
  time_updated: integer(),
})

/** 会话标记表（与 packages/core/src/session/sql.ts 中 SessionNovelTable 保持一致） */
const SessionNovelTable = sqliteTable("session_novel", {
  id: text().primaryKey(),
  session_id: text().notNull(),
  novel_id: text().notNull(),
  created_at: integer()
    .notNull()
    .$default(() => Date.now()),
})

// ─── 导出函数 ───

/**
 * 初始化小说项目 — 在当前目录创建 .novel 目录和配置
 * @param dir 项目目录，默认为当前工作目录
 */
export function initNovelProject(dir?: string): string {
  const projectDir = resolve(dir ?? process.cwd())
  const novelDir = join(projectDir, ".novel")

  if (existsSync(novelDir)) {
    return `项目已初始化：${novelDir}`
  }

  mkdirSync(novelDir, { recursive: true })

  // 创建默认配置文件 — writing/setup 模式从 novel-store 的 DEFAULT_NOVEL_MODE_CONFIG 复用
  // 单一来源：未来改默认值只动 DEFAULT_NOVEL_MODE_CONFIG 一处
  const config = {
    name: "未命名小说项目",
    created_at: new Date().toISOString(),
    version: "1.0.0",
    ...DEFAULT_NOVEL_MODE_CONFIG,
  }
  writeFileSync(join(novelDir, "config.json"), JSON.stringify(config, null, 2) + "\n")

  return `小说项目初始化完成：${novelDir}`
}

/**
 * 创建新书 — 写入 novels 表
 * @param title 书名
 * @param genre 题材（必须是 8 种题材之一）
 * @param synopsis 简介
 * @returns 新创建的小说 ID
 */
export async function createBook(title: string, genre: string, synopsis: string): Promise<string> {
  if (!isValidGenre(genre)) {
    throw new Error(`无效的题材：${genre}。支持的题材：${GENRES.join("、")}`)
  }

  const db = getDb()
  const id = crypto.randomUUID()
  const now = Date.now()

  await db
    .insert(NovelTable)
    .values({
      id,
      title,
      genre,
      synopsis,
      created_at: now,
      updated_at: now,
      status: "draft",
    })
    .run()

  return id
}

/**
 * 创建新书并标记当前会话
 * @param title 书名
 * @param genre 题材
 * @param synopsis 简介
 * @returns 创建结果描述
 */
export async function createBookAndTagSession(title: string, genre: string, synopsis: string): Promise<string> {
  const novelId = await createBook(title, genre, synopsis)

  // 尝试获取最近会话 ID 并标记
  const sessionId = await getRecentSessionId()
  if (sessionId) {
    await tagNovelSession(sessionId, novelId)
    return `新书创建成功：${title}（${novelId}）\n已关联当前会话：${sessionId}`
  }

  return `新书创建成功：${title}（${novelId}）\n（未找到活跃会话，跳过了会话关联）`
}

/**
 * 获取最近会话 ID
 */
async function getRecentSessionId(): Promise<string | undefined> {
  try {
    const db = getDb()
    const rows = await db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .orderBy(desc(SessionTable.time_updated))
      .limit(1)
      .all()
    return rows[0]?.id
  } catch {
    return undefined
  }
}

/**
 * 将会话标记为小说会话
 * @param sessionId 会话 ID
 * @param novelId 小说 ID
 */
async function tagNovelSession(sessionId: string, novelId: string): Promise<void> {
  const db = getDb()
  const id = crypto.randomUUID()
  await db.insert(SessionNovelTable).values({ id, session_id: sessionId, novel_id: novelId }).run()
}

// ─── 技法层级重分类 ───

// 判据输入只带 name/principle/instruction，不带原文证据摘录：成人技法证据是逐字露骨引文，
// 批次拼贴会触发模型服务商的内容安全过滤导致整批失败；层级判定看指令操作对象已足够。
const RELEVEL_PROMPT = `你是技法层级重分类员。请按以下判据为每条技法判定 level（作用层级）：
${LEVEL_CRITERIA}

待判技法（JSON 数组，含 id/name/principle/instruction）：
{{TECHNIQUES}}

请以 JSON 返回：{"judgments": [{"id": "技法id", "level": "sentence"}]}——只对给出的 id 返回判定，level 取 paragraph/sentence/dialogue/description/transition 之一。`

export interface RelevelOptions {
  batchSize?: number
}

export interface RelevelResult {
  total: number
  changed: number
  kept: number
  failed: number
  before: Record<string, number>
  after: Record<string, number>
}

function levelDistribution(levels: string[]): Record<string, number> {
  const dist: Record<string, number> = {}
  for (const level of levels) dist[level] = (dist[level] ?? 0) + 1
  return dist
}

/**
 * 存量技法层级重分类：只扫描当前书籍库，按统一判据分批重判 level 并原地更新。
 * 幂等可重跑：LLM 判据缺失/非法/整批解析失败时保留原值并计数。
 */
export async function relevelTechniques(
  directory: string | null,
  llm: (prompt: string) => Promise<string>,
  options?: RelevelOptions,
): Promise<RelevelResult> {
  const { listTechniques, updateTechniqueLevel } = await import("./technique-store.js")
  const all = await listTechniques(directory)
  const batchSize = options?.batchSize ?? 10
  const before = levelDistribution(all.map((entry) => entry.level))

  let changed = 0
  let kept = 0
  let failed = 0

  for (let i = 0; i < all.length; i += batchSize) {
    const batch = all.slice(i, i + batchSize)
    const descriptions = batch.map((entry) => ({
      id: entry.id,
      name: entry.name,
      principle: entry.principle,
      instruction: entry.instruction.slice(0, 600),
    }))
    const prompt = RELEVEL_PROMPT.replace("{{TECHNIQUES}}", JSON.stringify(descriptions, null, 1).slice(0, 8000))
    // 单批失败（含服务商内容过滤）不中断整体：计为失败保留原值，其余批次继续
    let parsed: unknown = null
    try {
      parsed = extractJsonValue(await llm(prompt))
    } catch {
      failed += batch.length
      continue
    }
    const judgments = isRecord(parsed) && Array.isArray(parsed.judgments) ? parsed.judgments : null
    if (judgments === null) {
      failed += batch.length
      continue
    }
    const byId = new Map<string, string>()
    for (const j of judgments) {
      if (isRecord(j) && typeof j.id === "string" && typeof j.level === "string") byId.set(j.id, j.level)
    }
    for (const entry of batch) {
      const judged = byId.get(entry.id)
      if (judged !== undefined && isTechniqueLevel(judged)) {
        if (judged === entry.level) {
          kept++
        } else {
          await updateTechniqueLevel(entry.id, judged, directory)
          changed++
        }
      } else {
        kept++
      }
    }
  }

  const afterAll = await listTechniques(directory)
  return {
    total: all.length,
    changed,
    kept,
    failed,
    before,
    after: levelDistribution(afterAll.map((entry) => entry.level)),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

// ─── 技法提取与种子导入 ───

export interface ExtractOptions {
  chunkSize?: number
  overlap?: number
}

/**
 * 从文本文件中提取写作技法并输出 JSON。
 * LLM 调用由调用方注入（保持 provider 无关，便于测试）。
 */
export async function runTechniqueExtraction(
  inputPath: string,
  outputPath: string,
  llm: (prompt: string) => Promise<string>,
  options?: ExtractOptions,
): Promise<{ segments: number; highlights: number; techniques: number; parseFailures: number }> {
  const { segmentText, highlightTechniques, distillTechniques, filterTechniques } = await import(
    "./technique-extract.js"
  )
  const { normalizeTechnique } = await import("./technique-normalize.js")

  const content = await readFile(inputPath, "utf-8")
  const segments = segmentText(content, {
    chunkSize: options?.chunkSize ?? 3000,
    overlap: options?.overlap ?? 500,
  })

  const highlightResult = await highlightTechniques(segments, llm)
  const distillResult = await distillTechniques(highlightResult.items, llm)
  const filtered = filterTechniques(distillResult.items)
  const normalized = filtered.map((partial) => normalizeTechnique(partial))

  await writeFile(outputPath, JSON.stringify(normalized, null, 2), "utf-8")
  return {
    segments: segments.length,
    highlights: highlightResult.items.length,
    techniques: normalized.length,
    parseFailures: highlightResult.parseFailures + distillResult.parseFailures,
  }
}

/**
 * 导入人工精选的种子技法（JSON 数组），初始状态为 verified。
 * 技法始终写入当前书籍库；全局通用库已退役。
 */
export async function importSeedTechniques(
  inputPath: string,
  directory?: string | null,
  novelId?: string | null,
): Promise<number> {
  return importTechniquesFromJson(inputPath, directory, { seed: true, novelId })
}

/**
 * 导入 LLM 提取的技法（JSON 数组），保持 unverified/0.5 初始状态，
 * 走"反馈闭环 → verified"的正常生命周期，不误标为人工精选。
 */
export async function importExtractedTechniques(
  inputPath: string,
  directory?: string | null,
  novelId?: string | null,
): Promise<number> {
  return importTechniquesFromJson(inputPath, directory, { seed: false, novelId })
}

async function importTechniquesFromJson(
  inputPath: string,
  directory: string | null | undefined,
  opts: { seed: boolean; novelId?: string | null },
): Promise<number> {
  const { normalizeTechnique } = await import("./technique-normalize.js")
  const { saveTechniqueTx } = await import("./technique-learn.js")
  const { withTransaction } = await import("@opennovel-ai/novel-store")

  // 用户提供的文件属于信任边界：语法错误要报出文件路径，而不是抛出无上下文的裸 SyntaxError
  const raw = await readFile(inputPath, "utf-8")
  let content: unknown
  try {
    content = JSON.parse(raw)
  } catch (cause) {
    throw new Error(`导入文件不是合法 JSON：${inputPath}`, { cause })
  }
  const items = Array.isArray(content) ? content : [content]
  const db = getDb(directory)
  const explicitNovelId = opts.novelId?.trim() ?? ""
  let resolvedNovelId: string
  if (explicitNovelId.length > 0) {
    const matched = db
      .select({ id: NovelTable.id })
      .from(NovelTable)
      .where(eq(NovelTable.id, explicitNovelId))
      .limit(1)
      .all()
    if (matched.length === 0) throw new Error(`技法归属书籍不存在：${explicitNovelId}`)
    resolvedNovelId = explicitNovelId
  } else {
    const novels = db.select({ id: NovelTable.id }).from(NovelTable).limit(2).all()
    if (novels.length !== 1) {
      throw new Error(
        novels.length === 0
          ? "无法确定技法归属：当前项目尚无小说，请先初始化小说或指定归属书籍"
          : "当前项目包含多本小说，请显式指定技法归属书籍（--novel）后再导入",
      )
    }
    resolvedNovelId = novels[0].id
  }
  const stringArray = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined
  for (const item of items) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`导入文件条目必须是对象：${inputPath}`)
    }
    const record = item as Record<string, unknown>
    const sceneTypes = stringArray(record.sceneTypes ?? record.scene_types)
    const problemTags = stringArray(record.problemTags ?? record.problem_tags)
    const commonMisuse =
      typeof record.commonMisuse === "string"
        ? record.commonMisuse
        : typeof record.common_misuse === "string"
          ? record.common_misuse
          : undefined
    const whenToUse =
      typeof record.whenToUse === "string"
        ? record.whenToUse
        : typeof record.when_to_use === "string"
          ? record.when_to_use
          : undefined
    const normalized = normalizeTechnique(
      {
        ...record,
        sceneTypes: sceneTypes ?? [],
        commonMisuse,
        whenToUse,
        problemTags,
        novelId: resolvedNovelId,
      },
      { seed: opts.seed },
    )
    const saved = withTransaction(db, (tx) =>
      saveTechniqueTx(
        tx,
        {
          name: normalized.name,
          principle: normalized.principle,
          instruction: normalized.instruction,
          sceneTypes: normalized.sceneTypes,
          level: normalized.level,
          evidence: normalized.evidence,
          commonMisuse: normalized.commonMisuse,
          whenToUse: normalized.whenToUse,
          problemTags: normalized.problemTags,
          scope: normalized.scope,
          novelId: normalized.novelId,
        },
        undefined,
        { seed: opts.seed },
      ),
    )
    if (saved.action === "rejected") {
      throw new Error(`技法导入被拒绝（${normalized.name}）：${saved.reason}`)
    }
  }
  return items.length
}
