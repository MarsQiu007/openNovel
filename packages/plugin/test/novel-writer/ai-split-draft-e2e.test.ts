/**
 * AI 拆章协议端到端验收（ai-split-draft-protocol 任务 6.1）。
 *
 * 在隔离书籍中构造混合原书（元信息 + 序章短章 + 卷题 + 纯序号/重复章题 +
 * 超长章跨窗口同名续章 + 清洗回退补清洗 + 裸数字/跳号 + 无章题长段 + 尾声），
 * 模拟 director 循环驱动真实 window → cutter 契约解析 → extract → commit 工具链，
 * 并注入中途崩溃精确重试与同游标并发提交，验证 ≥20 连续章零协议性拒绝、
 * 无重复落章且游标严格单调直至 exhausted。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { asc, eq } from "drizzle-orm"
import { countWords } from "@opennovel-ai/schema/schema"
import {
  ChapterTable,
  ChapterVersionTable,
  getDb,
  getNovelArchive,
  NovelArchiveTable,
  NovelSplitDraftTable,
  NovelTable,
  VolumeTable,
} from "../../src/novel-writer/session-store.js"
import { parseCutterOutput } from "../../src/novel-writer/cutter-contract.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { createChapterTools } from "../../src/novel-writer/tools/chapter.js"
import { createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL_ID = "novel-ai-split-e2e"
const ARCHIVE_PATH = ".opennovel/sources/" + NOVEL_ID + ".txt"
const chapterTools = createChapterTools({ session: { get: async () => undefined } })

let projectDir: string

beforeEach(() => {
  projectDir = join(tmpdir(), "ai-split-e2e-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
})

afterEach(() => {
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // 忽略 Windows 临时目录清理失败
  }
})

/** 生成约 target 字的自然句流正文（每句 18-24 字，句末带句号）。 */
function makeBody(seed: string, target: number): string {
  const sentences: string[] = []
  let total = 0
  let index = 0
  while (total < target) {
    const sentence = seed + "，第" + (index + 1) + "阵脚步声穿过长廊。"
    sentences.push(sentence)
    total += countWords(sentence)
    index++
  }
  return sentences.join("")
}

/** 构造覆盖全部边界形态的混合原书（原书 23 个章题 + 无章题长段）。 */
function buildMixedBook(): string {
  const short = (name: string) => makeBody(name + "的夜色里", 680)
  const parts: string[] = [
    "《长夜将明》",
    "作者：验收作者",
    "简介：一部用于端到端验收的长篇小说。",
    "序章",
    makeBody("雨夜初起", 320),
    "第一卷 风起",
    "第一章 启程",
    short("启程"),
    "第二章 雨夜",
    short("雨夜"),
    "第三章 旧城",
    short("旧城"),
    "第四章 灯火",
    short("灯火"),
    "第五章 暗流",
    short("暗流"),
    "第六章 渡口",
    short("渡口"),
    // 纯序号章题：由 cutter 拟名，执行器按连续章序合成
    "第七章",
    short("纯序号章"),
    // 相邻重复章题：采集重复行整体去重
    "第八章 夜探",
    "第八章 夜探",
    short("重复章题"),
    // 超长章（约 8000 字，跨 3 个窗口）：首段 selectable，末段在下一章题前 forced 收束
    "第九章 长征",
    makeBody("长途跋涉", 8000),
    "第十章 归队",
    short("归队"),
    // 本章在循环中模拟 cleaner 截断触发回退，随后走 update_chapter 补清洗
    "第十一章 回退",
    short("回退"),
    // 全角裸数字章题 + 原书跳号（第十二、十三、十四章缺失）
    "１２",
    short("裸数字章"),
    "第十五章 跳号",
    short("跳号章"),
    "第二卷 远航",
  ]
  // 第二卷下约 18000 字无章题正文：连续 selectable 模式组章
  const unheadedSeeds = ["海风初起", "孤岛来信", "暗礁潜行", "星河万里", "归帆晚照", "潮声入梦"]
  for (const seed of unheadedSeeds) parts.push(makeBody(seed, 3000))
  parts.push("尾声", makeBody("尘埃落定", 420))
  return parts.join("\n\n")
}

interface WindowUnit {
  readonly sentence: number
  readonly words: number
  readonly heading: boolean
}

function parseWindowUnits(output: string): WindowUnit[] {
  return [...output.matchAll(/^(?:【[^】]+】)?(\d+)\. .*（累计约 (\d+) 字）$/gm)].map((match) => ({
    sentence: Number(match[1]),
    words: Number(match[2]),
    heading: match[0].startsWith("【"),
  }))
}

/** 模拟 cutter：forced 不输出 endSentence；selectable 在 2000-2700 字区间选非标题句末。 */
function simulateCutter(window: { output: string; metadata?: Record<string, unknown> }) {
  const mode = window.metadata?.boundary_mode === "forced" ? "forced" : "selectable"
  const sentenceCount = Number(window.metadata?.sentence_count ?? 0)
  const remaining = Number(window.metadata?.remaining_word_count ?? 0)
  const units = parseWindowUnits(window.output)
  let endSentence: number | undefined
  if (mode === "selectable") {
    if (remaining === 0) {
      endSentence = sentenceCount
    } else {
      const candidates = units.filter((unit) => !unit.heading && unit.words <= 2700)
      const chosen = candidates.at(-1) ?? units.filter((unit) => !unit.heading && unit.words <= 3400).at(-1)
      if (chosen === undefined) throw new Error("selectable 窗口未找到合法章末句")
      endSentence = chosen.sentence
    }
  }
  const forcedEnd = /章末由系统强制确定为下一章题行前一句（句号 (\d+)/.exec(window.output)?.[1]
  const limit = endSentence ?? (forcedEnd === undefined ? sentenceCount : Number(forcedEnd))
  const segments = Array.from({ length: Math.floor((limit - 1) / 8) }, (_, i) => (i + 1) * 8 + 1).filter((n) => n >= 2 && n <= limit)
  const raw = JSON.stringify({
    ...(endSentence === undefined ? {} : { endSentence }),
    title: "待提取后确定",
    segments,
    reason: "模拟 cutter 组章",
  })
  return parseCutterOutput(raw, sentenceCount, mode)
}

function pickCommitTitle(windowOutput: string, titleHint: string | null, fallbackIndex: number): string {
  if (titleHint !== null && titleHint.length > 0) {
    if (/^第[0-9０-９一二三四五六七八九十百千万]+章$/.test(titleHint)) return "雾中灯塔"
    if (/^[0-9０-９]+$/.test(titleHint)) return "雪原孤城"
    return titleHint
  }
  if (windowOutput.includes("当前为上一章延续段")) {
    const previous = /上一章章题：(.+?)（同一叙事单元/.exec(windowOutput)?.[1]
    if (previous !== undefined) return previous
  }
  return "新章题名" + fallbackIndex
}

describe("ai-split-draft-protocol 端到端验收", () => {
  test("混合原书连续拆章：零协议拒绝、崩溃精确重试、并发防重、回退补清洗、游标单调至耗尽", async () => {
    const text = buildMixedBook()
    const db = getDb(projectDir)
    db.insert(NovelTable)
      .values({ id: NOVEL_ID, title: "长夜将明", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1, split_mode: "ai" })
      .run()
    mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
    writeFileSync(join(projectDir, ARCHIVE_PATH), text, "utf8")
    db.insert(NovelArchiveTable)
      .values({
        id: "archive-e2e",
        novel_id: NOVEL_ID,
        content_hash: "raw-bytes-hash",
        encoding: "utf-8",
        word_count: countWords(text),
        file_path: ARCHIVE_PATH,
        split_cursor: 0,
        created_at: 1,
        updated_at: 1,
      })
      .run()
    const ctx = createToolContext(projectDir)

    const protocolRejections: string[] = []
    const cursors: number[] = []
    const committedIds = new Set<string>()
    let fallbackChapterId: string | null = null
    let fallbackCleaned = ""
    let sawForced = false
    let sawSelectable = false
    let sawContinuation = false
    let injectedCrashRetry = false

    for (let step = 0; step < 60; step++) {
      const window = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
      if (window.metadata?.exhausted === true) break
      if (window.metadata?.boundary_mode === "forced") sawForced = true
      if (window.metadata?.boundary_mode === "selectable") sawSelectable = true
      if (window.output.includes("当前为上一章延续段")) sawContinuation = true

      try {
        const cutter = simulateCutter(window)
        const extract = await importSplitTools.import_split_extract.execute(
          {
            novel_id: NOVEL_ID,
            window_id: String(window.metadata?.window_id),
            ...(cutter.endSentence === null ? {} : { end_sentence: cutter.endSentence }),
            ...(cutter.segments.length === 0 ? {} : { segments: [...cutter.segments] }),
          },
          ctx,
        )
        const draftId = String(extract.metadata?.draft_id)
        const titleHint = typeof extract.metadata?.title_hint === "string" ? extract.metadata.title_hint : null
        const title = pickCommitTitle(window.output, titleHint, step)
        const chapterText = String(extract.metadata?.chapter_text)

        const isFallbackTarget = titleHint === "第十一章 回退"
        const content = isFallbackTarget ? chapterText.split("\n\n")[0] : chapterText
        const commitArgs = { novel_id: NOVEL_ID, draft_id: draftId, title, content }
        const committed = await importSplitTools.import_split_commit.execute(commitArgs, ctx)
        const chapterId = String(committed.metadata?.chapter_id)
        expect(committedIds.has(chapterId)).toBe(false)
        committedIds.add(chapterId)
        cursors.push(Number(committed.metadata?.split_cursor))

        if (isFallbackTarget) {
          expect(committed.metadata?.clean_fallback).toBe(true)
          fallbackChapterId = chapterId
          fallbackCleaned = chapterText.replace("回退的夜色里", "回退后的夜色里")
        }

        // 中途崩溃精确重试（仅注入一次）：同草稿同参数重发返回原章节，不重复落章
        if (!injectedCrashRetry && cursors.length === 4) {
          injectedCrashRetry = true
          const beforeCount = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).all().length
          const retry = await importSplitTools.import_split_commit.execute(commitArgs, ctx)
          expect(retry.metadata?.retried).toBe(true)
          expect(retry.metadata?.chapter_id).toBe(chapterId)
          expect(db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).all()).toHaveLength(beforeCount)
        }

      } catch (error) {
        protocolRejections.push(error instanceof Error ? error.message : String(error))
      }
    }

    expect(protocolRejections).toEqual([])
    expect(injectedCrashRetry).toBe(true)
    expect(sawForced).toBe(true)
    expect(sawSelectable).toBe(true)
    expect(sawContinuation).toBe(true)
    expect(committedIds.size).toBeGreaterThanOrEqual(20)

    // 游标严格单调递增，且最终精确抵达全书末尾
    for (let i = 1; i < cursors.length; i++) expect(cursors[i]).toBeGreaterThan(cursors[i - 1])
    const finalWindow = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
    expect(finalWindow.metadata?.exhausted).toBe(true)
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(text.length)

    // 清洗回退章可通过 update_chapter 显式解决并归档旧版本
    expect(fallbackChapterId).not.toBeNull()
    const pendingRow = db.select().from(ChapterTable).where(eq(ChapterTable.id, String(fallbackChapterId))).get()
    expect(pendingRow?.split_cleaning_pending).toBeTruthy()
    const resolved = await chapterTools.update_chapter.execute(
      { chapter_id: String(fallbackChapterId), resolve_split_cleaning: true, content: fallbackCleaned },
      ctx,
    )
    expect(resolved.metadata?.split_cleaning_resolved).toBe(true)
    expect(db.select().from(ChapterTable).where(eq(ChapterTable.id, String(fallbackChapterId))).get()?.split_cleaning_pending).toBeNull()
    expect(db.select().from(ChapterVersionTable).where(eq(ChapterVersionTable.chapter_id, String(fallbackChapterId))).all()).toHaveLength(1)

    // 章节编排与正文边界核验：无重复落章、特殊章题保留、超长章同名续章编号、正文不含自身章题
    const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).orderBy(asc(ChapterTable.order)).all()
    expect(new Set(chapters.map((row) => row.title)).size).toBe(chapters.length)
    expect(chapters[0]?.title).toBe("序章")
    expect(chapters.at(-1)?.title).toBe("尾声")
    const longChapterTitles = chapters.map((row) => row.title).filter((title) => title.includes("长征"))
    expect(longChapterTitles).toEqual(["第9章 长征（1）", "第10章 长征（2）", "第11章 长征（3）"])
    expect(chapters.some((row) => row.title === "第7章 雾中灯塔")).toBe(true)
    expect(chapters.some((row) => row.title === "第14章 雪原孤城")).toBe(true)
    for (const row of chapters) {
      expect(row.content.startsWith(row.title)).toBe(false)
      expect(row.content).not.toContain("【章题】")
    }
    const volumes = db.select().from(VolumeTable).where(eq(VolumeTable.novel_id, NOVEL_ID)).all()
    expect(volumes.map((row) => row.title)).toEqual(["第一卷 风起", "第二卷 远航"])

    // 所有旧 active 草稿均已结算，无遗留活动草稿
    const activeDrafts = db.select().from(NovelSplitDraftTable).where(eq(NovelSplitDraftTable.novel_id, NOVEL_ID)).all()
      .filter((row) => row.status === "active")
    expect(activeDrafts).toEqual([])

    const finalized = await importSplitTools.import_split_finalize.execute(
      { novel_id: NOVEL_ID, synopsis: "长夜将明端到端验收简介。", genre: "都市" },
      ctx,
    )
    expect(finalized.metadata?.chapter_count).toBe(chapters.length)
  })

  test("同游标并发提交不同草稿：仅一个推进游标，另一个显式拒绝且不产生重复章节", async () => {
    const text = ["第一章 启程", makeBody("并发起点", 6000), "第二章 远航", makeBody("并发终点", 2600)].join("\n\n")
    const db = getDb(projectDir)
    db.insert(NovelTable)
      .values({ id: NOVEL_ID, title: "并发验收", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1, split_mode: "ai" })
      .run()
    mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
    writeFileSync(join(projectDir, ARCHIVE_PATH), text, "utf8")
    db.insert(NovelArchiveTable)
      .values({ id: "archive-race", novel_id: NOVEL_ID, content_hash: "raw", encoding: "utf-8", word_count: countWords(text), file_path: ARCHIVE_PATH, split_cursor: 0, created_at: 1, updated_at: 1 })
      .run()
    const ctx = createToolContext(projectDir)

    const window = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
    const units = parseWindowUnits(window.output)
    const early = units.find((unit) => !unit.heading && unit.words >= 1600)
    const late = units.filter((unit) => !unit.heading && unit.words <= 2700).at(-1)
    expect(early).toBeDefined()
    expect(late).toBeDefined()
    expect(late!.sentence).toBeGreaterThan(early!.sentence)

    const draftA = await importSplitTools.import_split_extract.execute(
      {
        novel_id: NOVEL_ID,
        window_id: String(window.metadata?.window_id),
        end_sentence: early!.sentence,
        segments: Array.from({ length: Math.floor((early!.sentence - 1) / 8) }, (_, i) => (i + 1) * 8 + 1),
      },
      ctx,
    )
    const draftB = await importSplitTools.import_split_extract.execute(
      {
        novel_id: NOVEL_ID,
        window_id: String(window.metadata?.window_id),
        end_sentence: late!.sentence,
        segments: Array.from({ length: Math.floor((late!.sentence - 1) / 8) }, (_, i) => (i + 1) * 8 + 1),
      },
      ctx,
    )
    const idA = String(draftA.metadata?.draft_id)
    const idB = String(draftB.metadata?.draft_id)
    expect(idA).not.toBe(idB)

    const winner = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: idA, title: String(draftA.metadata?.title_hint), content: String(draftA.metadata?.chapter_text) },
      ctx,
    )
    expect(winner.metadata?.order).toBe(1)
    await expect(
      importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, draft_id: idB, title: String(draftB.metadata?.title_hint), content: String(draftB.metadata?.chapter_text) },
        ctx,
      ),
    ).rejects.toThrow(/游标已推进|过期/)

    const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).all()
    expect(chapters).toHaveLength(1)
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(Number(winner.metadata?.split_cursor))
  })
})
