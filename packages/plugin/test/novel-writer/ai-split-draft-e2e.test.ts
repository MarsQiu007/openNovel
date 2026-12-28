/**
 * AI 拆章协议端到端验收（ai-split-draft-protocol 任务 6.1，ai-split-title-first 双模式迁移）。
 *
 * 在同一混合原书（元信息 + 序章短章 + 卷题 + 纯序号/重复章题 + 超长章 +
 * 清洗回退补清洗 + 裸数字/跳号 + 长段无章题正文 + 尾声）上分别验收：
 * ① 原书真实章模式（force_split_range=0）：严格按原书章边界、跳过 cutter、序章 000 正文 001 起；
 * ② 区间组章模式（force_split_range=1）：按 [min,max] 选切点、跨章合并去标题、统一补零连续序号。
 * 两路均覆盖崩溃精确重试、同游标并发防重、清洗回退补清洗、游标单调至耗尽与 finalize 落库。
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

/** 生成约 target 字的自然句流正文（每句约 14-18 字，每 10 句一个段落，段落以空行分隔）。 */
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
  return Array.from({ length: Math.ceil(sentences.length / 10) }, (_, i) =>
    sentences.slice(i * 10, i * 10 + 10).join(""),
  ).join("\n\n")
}

/** 构造覆盖全部边界形态的混合原书。 */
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
    "第七章",
    short("纯序号章"),
    "第八章 夜探",
    "第八章 夜探",
    short("重复章题"),
    "第九章 长征",
    makeBody("长途跋涉", 8000),
    "第十章 归队",
    short("归队"),
    "第十一章 回退",
    short("回退"),
    "１２",
    short("裸数字章"),
    "第十五章 跳号",
    short("跳号章"),
    "第二卷 远航",
  ]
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

/** 模拟区间模式 cutter：非末尾在 [2000, 3000] 内选最晚的非标题句末，窗口覆盖到全书末时直接切至末尾。 */
function simulateRangeCutter(window: { output: string; metadata?: Record<string, unknown> }) {
  const sentenceCount = Number(window.metadata?.sentence_count ?? 0)
  const remaining = Number(window.metadata?.remaining_word_count ?? 0)
  const units = parseWindowUnits(window.output)
  let endSentence: number
  if (remaining === 0) {
    endSentence = sentenceCount
  } else {
    const chosen = units.filter((unit) => !unit.heading && unit.words >= 2000 && unit.words <= 3000).at(-1)
    if (chosen === undefined) throw new Error("selectable 窗口未找到 [2000, 3000] 内合法章末句")
    endSentence = chosen.sentence
  }
  return parseCutterOutput(JSON.stringify({ endSentence, title: "模拟切点", segments: [], reason: "模拟区间 cutter" }), sentenceCount)
}

/** 模拟 cleaner 的 chapter_name：有参考原名沿用原名，纯序号/无名章给内容名。 */
function simulateCleanerChapterName(hint: string | null, titleHint: string | null, step: number): string {
  if (hint !== null && hint.length > 0) return hint
  if (titleHint === "第七章") return "雾中灯塔"
  if (titleHint === "１２") return "雪原孤城"
  return "孤帆远影" + step
}

async function runMixedBook(forceSplitRange: boolean) {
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
      force_split_range: forceSplitRange ? 1 : 0,
      split_min_words: 2000,
      split_max_words: 3000,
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
  let injectedCrashRetry = false

  for (let step = 0; step < 60; step++) {
    const window = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
    if (window.metadata?.exhausted === true) break
    expect(window.metadata?.skip_cutter).toBe(!forceSplitRange)
    expect(window.metadata?.boundary_mode).toBe(forceSplitRange ? "selectable" : "forced")

    try {
      const cutter = forceSplitRange ? simulateRangeCutter(window) : null
      const extract = await importSplitTools.import_split_extract.execute(
        {
          novel_id: NOVEL_ID,
          window_id: String(window.metadata?.window_id),
          ...(cutter === null || cutter.endSentence === null ? {} : { end_sentence: cutter.endSentence }),
        },
        ctx,
      )
      const draftId = String(extract.metadata?.draft_id)
      const titleHint = typeof extract.metadata?.title_hint === "string" ? extract.metadata.title_hint : null
      const nameHint = typeof extract.metadata?.chapter_name_hint === "string" ? extract.metadata.chapter_name_hint : null
      const title = simulateCleanerChapterName(nameHint, titleHint, step)
      const chapterText = String(extract.metadata?.chapter_text)

      const isFallbackTarget = step === 3
      const content = isFallbackTarget ? chapterText.split("\n\n")[0] : chapterText
      const commitArgs = { novel_id: NOVEL_ID, draft_id: draftId, title, content }
      const committed = await importSplitTools.import_split_commit.execute(commitArgs, ctx)
      const chapterId = String(committed.metadata?.chapter_id)
      expect(committedIds.has(chapterId)).toBe(false)
      committedIds.add(chapterId)
      cursors.push(Number(committed.metadata?.split_cursor))
      expect(committed.metadata?.volume_id).not.toBeNull()

      if (isFallbackTarget) {
        expect(committed.metadata?.clean_fallback).toBe(true)
        fallbackChapterId = chapterId
        fallbackCleaned = chapterText.replace(/。/g, "！")
      }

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
  for (let i = 1; i < cursors.length; i++) expect(cursors[i]).toBeGreaterThan(cursors[i - 1])
  const finalWindow = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
  expect(finalWindow.metadata?.exhausted).toBe(true)
  expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(text.length)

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

  const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).orderBy(asc(ChapterTable.order)).all()
  expect(chapters.length).toBe(committedIds.size)
  expect(new Set(chapters.map((row) => row.title)).size).toBe(chapters.length)
  expect(chapters.every((row) => row.volume_id !== null)).toBe(true)
  expect(chapters[0]?.title).toBe("第000章 序")
  for (let i = 0; i < chapters.length; i++) {
    const expectedPrefix = "第" + String(i).padStart(3, "0") + "章 "
    expect(chapters[i]?.title.startsWith(expectedPrefix)).toBe(true)
    expect(chapters[i]?.content.startsWith(chapters[i]?.title ?? "")).toBe(false)
    expect(chapters[i]?.content).not.toContain("【章题】")
  }

  const volumes = db.select().from(VolumeTable).where(eq(VolumeTable.novel_id, NOVEL_ID)).orderBy(asc(VolumeTable.order)).all()
  expect(volumes.map((row) => row.title)).toEqual(["第一卷", "第一卷 风起", "第二卷 远航"])

  const activeDrafts = db.select().from(NovelSplitDraftTable).where(eq(NovelSplitDraftTable.novel_id, NOVEL_ID)).all()
    .filter((row) => row.status === "active")
  expect(activeDrafts).toEqual([])

  const finalized = await importSplitTools.import_split_finalize.execute(
    { novel_id: NOVEL_ID, synopsis: "长夜将明端到端验收简介。", genre: "都市" },
    ctx,
  )
  expect(finalized.metadata?.chapter_count).toBe(chapters.length)
  return chapters
}

describe("ai-split-draft-protocol 端到端验收", () => {
  test("原书真实章模式：严格按原书章切、超长章不劈、纯序号拟名、序章000正文001、游标单调至耗尽", async () => {
    const chapters = await runMixedBook(false)
    expect(chapters).toHaveLength(16)
    expect(chapters.map((row) => row.title)).toEqual([
      "第000章 序",
      "第001章 启程",
      "第002章 雨夜",
      "第003章 旧城",
      "第004章 灯火",
      "第005章 暗流",
      "第006章 渡口",
      "第007章 雾中灯塔",
      "第008章 夜探",
      "第009章 长征",
      "第010章 归队",
      "第011章 回退",
      "第012章 雪原孤城",
      "第013章 跳号",
      expect.stringMatching(/^第014章 .+$/),
      "第015章 尾声",
    ])
    // 序章在首卷题之前，归默认「第一卷」；第一章风起块入「第一卷 风起」
    const db = getDb(projectDir)
    const volumes = db.select().from(VolumeTable).all()
    const defaultVol = volumes.find((v) => v.title === "第一卷")
    const firstNamedVol = volumes.find((v) => v.title === "第一卷 风起")
    expect(chapters[0]?.volume_id).toBe(defaultVol?.id)
    expect(chapters[1]?.volume_id).toBe(firstNamedVol?.id)
    expect(chapters[9]?.word_count).toBeGreaterThan(7000)
  })

  test("区间组章模式：按 [2000,3000] 硬区间切分、跨章合并去标题、连续补零序号与卷归属非空", async () => {
    const chapters = await runMixedBook(true)
    expect(chapters.length).toBeGreaterThanOrEqual(10)
    for (const heading of ["第八章 夜探", "第九章 长征", "第十一章 回退", "第十五章 跳号", "第二卷 远航", "尾声"]) {
      expect(chapters.some((row) => row.content.includes(heading))).toBe(false)
    }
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
      .values({
        id: "archive-race",
        novel_id: NOVEL_ID,
        content_hash: "raw",
        encoding: "utf-8",
        word_count: countWords(text),
        file_path: ARCHIVE_PATH,
        split_cursor: 0,
        force_split_range: 1,
        split_min_words: 1500,
        split_max_words: 3000,
        created_at: 1,
        updated_at: 1,
      })
      .run()
    const ctx = createToolContext(projectDir)

    const window = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
    expect(window.metadata?.skip_cutter).toBe(false)
    const units = parseWindowUnits(window.output)
    const early = units.find((unit) => !unit.heading && unit.words >= 1600)
    const late = units.filter((unit) => !unit.heading && unit.words <= 2700).at(-1)
    expect(early).toBeDefined()
    expect(late).toBeDefined()
    if (early === undefined || late === undefined) throw new Error("窗口切点采样失败")
    expect(late.sentence).toBeGreaterThan(early.sentence)

    const draftA = await importSplitTools.import_split_extract.execute(
      {
        novel_id: NOVEL_ID,
        window_id: String(window.metadata?.window_id),
        end_sentence: early.sentence,
        segments: Array.from({ length: Math.floor((early.sentence - 1) / 8) }, (_, i) => (i + 1) * 8 + 1),
      },
      ctx,
    )
    const draftB = await importSplitTools.import_split_extract.execute(
      {
        novel_id: NOVEL_ID,
        window_id: String(window.metadata?.window_id),
        end_sentence: late.sentence,
        segments: Array.from({ length: Math.floor((late.sentence - 1) / 8) }, (_, i) => (i + 1) * 8 + 1),
      },
      ctx,
    )
    const idA = String(draftA.metadata?.draft_id)
    const idB = String(draftB.metadata?.draft_id)
    expect(idA).not.toBe(idB)

    const winner = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: idA, title: "并发甲", content: String(draftA.metadata?.chapter_text) },
      ctx,
    )
    expect(winner.metadata?.order).toBe(1)
    await expect(
      importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, draft_id: idB, title: "并发乙", content: String(draftB.metadata?.chapter_text) },
        ctx,
      ),
    ).rejects.toThrow(/游标已推进|过期/)

    const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).all()
    expect(chapters).toHaveLength(1)
    expect(chapters[0]?.title).toBe("第001章 启程")
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(Number(winner.metadata?.split_cursor))
  })
})
