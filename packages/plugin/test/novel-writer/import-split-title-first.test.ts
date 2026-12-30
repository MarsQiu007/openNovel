/**
 * ai-split-title-first 执行器两模式、确定性命名/序号、默认卷与拟名契约测试。
 *
 * 覆盖：模式 1 >4500 超长章不劈与 window_id 一致、末章 EOF、两模式尾部纯标题吸收与 finalize、
 * 原名优先/AI 拟名/非法名拒绝不动游标、序章类第000章 序、默认第一卷复用与卷前章归属、
 * 强制跨章合并去标题与回退正文一致、自定义区间硬门、6000–8000 大区间窗口扩展、
 * 无章题/仅卷题兜底区间模式，以及 parseCleanerOutput chapter_name/requireTitle 契约。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { asc, eq } from "drizzle-orm"
import { countWords } from "@opennovel-ai/schema/schema"
import {
  ChapterTable,
  getDb,
  getNovelArchive,
  NovelArchiveTable,
  NovelSplitDraftTable,
  NovelTable,
  VolumeTable,
} from "../../src/novel-writer/session-store.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { createChapterTools } from "../../src/novel-writer/tools/chapter.js"
import {
  chapterTitleNumber,
  normalizeChapterName,
  stripCleanerTitleArtifacts,
} from "../../src/novel-writer/tools/import-split-title.js"
import { parseCleanerOutput } from "../../src/novel-writer/cleaner-contract.js"
import { createToolContext } from "./runtime-assembly-helpers.js"

const chapterTools = createChapterTools({ session: { get: async () => undefined } })

const NOVEL_ID = "novel-title-first"

let projectDir: string

beforeEach(() => {
  projectDir = join(tmpdir(), "split-title-first-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
})

afterEach(() => {
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // 忽略临时目录清理失败
  }
})

function toolCtx() {
  return createToolContext(projectDir)
}

function setupBook(text: string, options: { forceSplitRange: boolean; minWords?: number; maxWords?: number }) {
  const archivePath = ".opennovel/sources/" + NOVEL_ID + ".txt"
  const db = getDb(projectDir)
  db.insert(NovelTable)
    .values({ id: NOVEL_ID, title: "章题优先测试", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1, split_mode: "ai" })
    .run()
  mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
  writeFileSync(join(projectDir, archivePath), text, "utf8")
  db.insert(NovelArchiveTable)
    .values({
      id: "archive-title-first",
      novel_id: NOVEL_ID,
      content_hash: "hash-title-first",
      encoding: "utf-8",
      word_count: countWords(text),
      file_path: archivePath,
      split_cursor: 0,
      force_split_range: options.forceSplitRange ? 1 : 0,
      ...(options.minWords !== undefined ? { split_min_words: options.minWords } : {}),
      ...(options.maxWords !== undefined ? { split_max_words: options.maxWords } : {}),
      created_at: 1,
      updated_at: 1,
    })
    .run()
}

async function expectFailure(promise: Promise<unknown>, category: string, messagePart: string) {
  try {
    await promise
    throw new Error("期望工具失败未发生：" + category)
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    expect(failure.name).toBe(category)
    expect(failure.message).toContain(messagePart)
  }
}

/** 从区间组章窗口文本解析非标题句流句点（句号、累计字数）。 */
function windowSentences(output: string): { sentence: number; words: number }[] {
  return output.split("\n").flatMap((line) => {
    const match = /^(\d+)\. .*（累计约 (\d+) 字）$/.exec(line)
    return match === null ? [] : [{ sentence: Number(match[1]), words: Number(match[2]) }]
  })
}

function pickCutInRange(output: string, min: number, max: number, afterSentence = 0): number {
  const candidates = windowSentences(output).filter((u) => u.sentence > afterSentence && u.words >= min && u.words <= max)
  const chosen = candidates[Math.floor(candidates.length / 2)] ?? candidates.at(-1)
  if (chosen === undefined) throw new Error("窗口内未找到 [" + min + ", " + max + "] 区间切点")
  return chosen.sentence
}

/** 约每句 12 字的自然段文本（每 12 句一行，单段远低于 1000 字上限）。 */
function makeBody(seed: string, targetWords: number): string {
  const sentences: string[] = []
  let words = 0
  let i = 0
  while (words < targetWords) {
    const s = seed + "，这是第" + (i + 1) + "句沿着长街前行的话。"
    sentences.push(s)
    words += countWords(s)
    i++
  }
  return Array.from({ length: Math.ceil(sentences.length / 12) }, (_, idx) =>
    sentences.slice(idx * 12, idx * 12 + 12).join(""),
  ).join("\n\n")
}

function jsonField(value: unknown, key: string): unknown {
  if (typeof value !== "string") throw new Error("期望 JSON 字符串字段")
  const parsed: unknown = JSON.parse(value)
  if (typeof parsed !== "object" || parsed === null) throw new Error("期望 JSON 对象")
  return Reflect.get(parsed, key)
}

describe("ai-split-title-first 原书真实章模式", () => {
  test(">4500 超长章不劈、window_id 两侧一致、忽略错误 end_sentence、原名优先且序号从 001 起", async () => {
    const body1 = makeBody("长街风雨", 5200)
    const body2 = makeBody("归处灯明", 320)
    const text = ["第十二章 长街", body1, "第十三章 归处", body2].join("\n\n")
    setupBook(text, { forceSplitRange: false })

    const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win1.metadata?.skip_cutter).toBe(true)
    expect(win1.metadata?.boundary_mode).toBe("forced")
    expect(win1.metadata?.split_mode_kind).toBe("original_chapter")
    expect(Number(win1.metadata?.window_word_count)).toBeGreaterThan(4500)
    expect(win1.metadata?.require_ai_title).toBe(false)
    expect(win1.metadata?.chapter_name_hint).toBe("长街")

    const ext1 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win1.metadata?.window_id), end_sentence: 3, segments: [2] },
      toolCtx(),
    )
    expect(ext1.metadata?.window_id).toBe(win1.metadata?.window_id)
    expect(ext1.metadata?.skip_cutter).toBe(true)
    expect(Number(ext1.metadata?.raw_word_count)).toBeGreaterThan(4500)
    expect(Number(ext1.metadata?.end_offset)).toBe(text.indexOf("第十三章 归处"))
    expect(String(ext1.metadata?.chapter_text)).not.toContain("第十二章")

    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "第99章 模型乱起名", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )

    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const ext2 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win2.metadata?.window_id) },
      toolCtx(),
    )
    expect(Number(ext2.metadata?.end_offset)).toBe(text.length)
    const commit2 = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext2.metadata?.draft_id), title: "归处", content: String(ext2.metadata?.chapter_text) },
      toolCtx(),
    )
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(text.length)
    expect(commit2.metadata?.remaining_word_count).toBe(0)

    const titles = getDb(projectDir).select().from(ChapterTable).orderBy(asc(ChapterTable.order)).all().map((r) => r.title)
    expect(titles).toEqual(["第001章 长街", "第002章 归处"])
    const fin = await importSplitTools.import_split_finalize.execute(
      { novel_id: NOVEL_ID, synopsis: "两章完整收束。", genre: "都市" },
      toolCtx(),
    )
    expect(fin.metadata?.chapter_count).toBe(2)
  })

  for (const prologue of ["序章", "楔子", "前言"]) {
    test("序章类标题「" + prologue + "」首章固定第000章 序，正文首章第001章", async () => {
      const text = [prologue, "引子正文第一句。开场第二句。", "第一章 正文起", "正文第一章内容。继续前行。"].join("\n\n")
      setupBook(text, { forceSplitRange: false })
      for (const aiName of ["模型起的序章名", "模型起的正文名"]) {
        const ext = await importSplitTools.import_split_extract.execute(
          { novel_id: NOVEL_ID, window_id: String((await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())).metadata?.window_id) },
          toolCtx(),
        )
        await importSplitTools.import_split_commit.execute(
          { novel_id: NOVEL_ID, draft_id: String(ext.metadata?.draft_id), title: aiName, content: String(ext.metadata?.chapter_text) },
          toolCtx(),
        )
      }
      const rows = getDb(projectDir).select().from(ChapterTable).orderBy(asc(ChapterTable.order)).all()
      expect(rows.map((r) => r.title)).toEqual(["第000章 序", "第001章 正文起"])
      expect(rows.every((r) => r.volume_id !== null)).toBe(true)
    })
  }

  test("无名字章拒绝空/纯序号/占位词/超长名且不消费草稿不动游标，随后 AI 名与剥序号名成功落章", async () => {
    const text = ["第三十二章", "夜雨敲窗。灯火摇曳。", "３３", "破庙相逢。共煮一壶。"].join("\n\n")
    setupBook(text, { forceSplitRange: false })

    const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win1.metadata?.require_ai_title).toBe(true)
    expect(win1.metadata?.chapter_name_hint).toBeNull()
    const ext1 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win1.metadata?.window_id) },
      toolCtx(),
    )
    expect(ext1.metadata?.require_ai_title).toBe(true)
    const draftId = String(ext1.metadata?.draft_id)

    for (const bad of ["", "   ", "12", "第5章", "第三十三章", "未命名", "无名", "超".repeat(35)]) {
      await expectFailure(
        importSplitTools.import_split_commit.execute(
          { novel_id: NOVEL_ID, draft_id: draftId, title: bad, content: String(ext1.metadata?.chapter_text) },
          toolCtx(),
        ),
        bad.trim().length === 0 ? "param_error" : "content_rejected",
        bad.trim().length === 0 ? "不能为空" : "名字",
      )
    }
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(0)
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(0)
    expect(getDb(projectDir).select().from(NovelSplitDraftTable).all()[0]?.status).toBe("active")

    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: draftId, title: "雨夜来客", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )
    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const ext2 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win2.metadata?.window_id) },
      toolCtx(),
    )
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext2.metadata?.draft_id), title: "第5章 破庙夜雨", content: String(ext2.metadata?.chapter_text) },
      toolCtx(),
    )
    const titles = getDb(projectDir).select().from(ChapterTable).orderBy(asc(ChapterTable.order)).all().map((r) => r.title)
    expect(titles).toEqual(["第001章 雨夜来客", "第002章 破庙夜雨"])
  })

  test("卷前章入默认「第一卷」不被改写，卷题归入下一章起始标题块并懒建复用卷", async () => {
    const text = [
      "第一章 卷前序事", "卷前正文第一句。卷前正文第二句。",
      "第一卷 风起", "第二章 乘风", "乘风正文第一句。乘风正文第二句。",
      "第三章 破浪", "破浪正文第一句。破浪正文第二句。",
    ].join("\n\n")
    setupBook(text, { forceSplitRange: false })

    const ext1 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String((await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())).metadata?.window_id) },
      toolCtx(),
    )
    expect(Number(ext1.metadata?.end_offset)).toBe(text.indexOf("第一卷 风起"))
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "卷前序事", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )

    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(Number(win2.metadata?.window_cursor)).toBe(text.indexOf("第一卷 风起"))
    expect(win2.output).toContain("【卷题】第一卷 风起")
    const ext2 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win2.metadata?.window_id) },
      toolCtx(),
    )
    expect(ext2.metadata?.title_hint).toBe("第二章 乘风")
    expect(String(ext2.metadata?.chapter_text)).not.toContain("第一卷")
    const draftRow = getDb(projectDir).select().from(NovelSplitDraftTable).where(eq(NovelSplitDraftTable.id, String(ext2.metadata?.draft_id))).get()
    const ranges: unknown = jsonField(draftRow?.title_block_json, "heading_ranges")
    expect(Array.isArray(ranges) && ranges.length === 2).toBe(true)
    expect(jsonField(draftRow?.title_block_json, "volume_title")).toBe("第一卷 风起")
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext2.metadata?.draft_id), title: "乘风", content: String(ext2.metadata?.chapter_text) },
      toolCtx(),
    )

    const ext3 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String((await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())).metadata?.window_id) },
      toolCtx(),
    )
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext3.metadata?.draft_id), title: "破浪", content: String(ext3.metadata?.chapter_text) },
      toolCtx(),
    )

    const db = getDb(projectDir)
    const volumes = db.select().from(VolumeTable).orderBy(asc(VolumeTable.order)).all()
    expect(volumes.map((v) => v.title)).toEqual(["第一卷", "第一卷 风起"])
    const chapters = db.select().from(ChapterTable).orderBy(asc(ChapterTable.order)).all()
    expect(chapters.map((c) => c.title)).toEqual(["第001章 卷前序事", "第002章 乘风", "第003章 破浪"])
    expect(chapters[0]?.volume_id).toBe(volumes[0]?.id)
    expect(chapters[0]?.volume_id).not.toBeNull()
    expect(chapters[1]?.volume_id).toBe(volumes[1]?.id)
    expect(chapters[2]?.volume_id).toBe(volumes[1]?.id)
  })
})

describe("ai-split-title-first 尾部纯标题吸收", () => {
  for (const forceSplitRange of [false, true]) {
    test("模式 " + (forceSplitRange ? "区间组章" : "原书真实章") + "：游标后仅剩空标题时推进游标至 EOF 且不建空章、finalize 可过", async () => {
      const body = makeBody("正文收束", 2150)
      const text = ["第一章 有正文", body, "第二章 空标题", "第三章 孤儿题"].join("\n\n")
      setupBook(text, { forceSplitRange, minWords: 2000, maxWords: 3000 })

      const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
      const extArgs = forceSplitRange
        ? { novel_id: NOVEL_ID, window_id: String(win1.metadata?.window_id), end_sentence: pickCutBeforeHeading(win1.output, "第二章 空标题") }
        : { novel_id: NOVEL_ID, window_id: String(win1.metadata?.window_id) }
      const ext1 = await importSplitTools.import_split_extract.execute(extArgs, toolCtx())
      await importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "有正文", content: String(ext1.metadata?.chapter_text) },
        toolCtx(),
      )
      expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBeLessThan(text.length)

      const tail = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
      expect(tail.metadata?.exhausted).toBe(true)
      expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(text.length)
      expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(1)

      const after = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
      expect(after.metadata?.exhausted).toBe(true)
      const fin = await importSplitTools.import_split_finalize.execute(
        { novel_id: NOVEL_ID, synopsis: "正文一章加尾部空标题。", genre: "都市" },
        toolCtx(),
      )
      expect(fin.metadata?.chapter_count).toBe(1)
    })
  }
})

function pickCutBeforeHeading(windowOutput: string, headingLine: string): number {
  const match = new RegExp("【章题】(\\d+)\\. " + headingLine.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).exec(windowOutput)
  if (match === null) throw new Error("窗口内未找到章题行：" + headingLine)
  return Number(match[1]) - 1
}

describe("ai-split-title-first 区间组章模式", () => {
  test("强制跨章合并剔除中间标题行，无 segments 时回退正文与 chapter_text 逐字一致", async () => {
    const b1 = makeBody("春潮初起", 220)
    const b2 = makeBody("夏雷滚滚", 220)
    const b3 = makeBody("秋叶飘零", 220)
    const b4 = makeBody("冬雪皑皑", 220)
    const text = ["第一章 春", b1, "第二章 夏", b2, "第三章 秋", b3, "第四章 冬", b4].join("\n\n")
    setupBook(text, { forceSplitRange: true, minWords: 300, maxWords: 900 })

    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(false)
    const endSentence = pickCutBeforeHeading(win.output, "第三章 秋")
    const ext = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win.metadata?.window_id), end_sentence: endSentence },
      toolCtx(),
    )
    const chapterText = String(ext.metadata?.chapter_text)
    expect(Number(ext.metadata?.raw_word_count)).toBe(countWords(chapterText))
    expect(chapterText).toContain("春潮初起")
    expect(chapterText).toContain("夏雷滚滚")
    expect(chapterText).not.toContain("第一章")
    expect(chapterText).not.toContain("第二章")
    expect(chapterText).not.toContain("第三章")
    expect(chapterText).not.toContain("秋叶飘零")

    const committed = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext.metadata?.draft_id), title: "春", content: chapterText.slice(0, 15) },
      toolCtx(),
    )
    expect(committed.metadata?.clean_fallback).toBe(true)
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toBe(chapterText)
    expect(row?.title).toBe("第001章 春")
    expect(row?.volume_id).not.toBeNull()
  })

  test("自定义区间 [800,1200] 硬门：非末章 <800 或 >1200 拒绝，缺 end_sentence 拒绝，区间切点通过", async () => {
    const body = makeBody("区间校验", 4000)
    setupBook(body, { forceSplitRange: true, minWords: 800, maxWords: 1200 })

    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.output).toContain("[800, 1200]")
    const windowId = String(win.metadata?.window_id)
    await expectFailure(
      importSplitTools.import_split_extract.execute({ novel_id: NOVEL_ID, window_id: windowId }, toolCtx()),
      "param_error",
      "必须传入 end_sentence",
    )
    await expectFailure(
      importSplitTools.import_split_extract.execute(
        { novel_id: NOVEL_ID, window_id: windowId, end_sentence: pickCutInRange(win.output, 100, 700) },
        toolCtx(),
      ),
      "content_rejected",
      "低于区间下限 800",
    )
    await expectFailure(
      importSplitTools.import_split_extract.execute(
        { novel_id: NOVEL_ID, window_id: windowId, end_sentence: pickCutInRange(win.output, 1250, 2000) },
        toolCtx(),
      ),
      "content_rejected",
      "超出区间上限 1200",
    )
    const ok = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: windowId, end_sentence: pickCutInRange(win.output, 800, 1200) },
      toolCtx(),
    )
    expect(Number(ok.metadata?.raw_word_count)).toBeGreaterThanOrEqual(800)
    expect(Number(ok.metadata?.raw_word_count)).toBeLessThanOrEqual(1200)
  })

  test("区间组章模式拒绝切在章题行上", async () => {
    const text = ["第一章 起", makeBody("起点正文", 900), "第二章 承", makeBody("承接正文", 900)].join("\n\n")
    setupBook(text, { forceSplitRange: true, minWords: 100, maxWords: 2000 })
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const headingSentence = Number(/【章题】(\d+)\. 第二章 承/.exec(win.output)?.[1])
    expect(headingSentence).toBeGreaterThan(1)
    await expectFailure(
      importSplitTools.import_split_extract.execute(
        { novel_id: NOVEL_ID, window_id: String(win.metadata?.window_id), end_sentence: headingSentence },
        toolCtx(),
      ),
      "content_rejected",
      "章末句不能是章题行",
    )
  })

  test("自定义 6000–8000 大区间：窗口自动扩展覆盖 max，选点与 cleaner chapterName 贯通落章", async () => {
    const body = makeBody("大漠孤烟", 15000)
    setupBook(body, { forceSplitRange: true, minWords: 6000, maxWords: 8000 })

    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(false)
    expect(Number(win.metadata?.window_word_count)).toBeGreaterThanOrEqual(8000)
    expect(Number(win.metadata?.remaining_word_count)).toBeGreaterThan(0)
    expect(win.output).toContain("[6000, 8000]")

    const endSentence = pickCutInRange(win.output, 6000, 8000)
    const ext = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win.metadata?.window_id), end_sentence: endSentence },
      toolCtx(),
    )
    const chapterText = String(ext.metadata?.chapter_text)
    expect(Number(ext.metadata?.raw_word_count)).toBeGreaterThanOrEqual(6000)
    expect(Number(ext.metadata?.raw_word_count)).toBeLessThanOrEqual(8000)

    const cleaned = parseCleanerOutput(
      JSON.stringify({ fixed_text: chapterText, chapter_name: "大漠启程", fixes: [], settings: [], techniques: [] }),
      { rawWordCount: Number(ext.metadata?.raw_word_count), chapterText, mode: "full", requireTitle: true },
    )
    expect(cleaned.chapterName).toBe("大漠启程")
    const committed = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext.metadata?.draft_id), title: String(cleaned.chapterName), content: cleaned.fixedText },
      toolCtx(),
    )
    expect(committed.output).toContain("第001章 大漠启程")
  })

  test("未强制但原书无章题或仅有卷题时进入区间组章模式，重复取窗结果稳定", async () => {
    const plain = makeBody("无题长卷", 600)
    setupBook(plain, { forceSplitRange: false, minWords: 200, maxWords: 500 })
    const w1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const w2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(w1.metadata?.skip_cutter).toBe(false)
    expect(w1.metadata?.split_mode_kind).toBe("range")
    expect(w1.metadata?.boundary_mode).toBe("selectable")
    expect(w1.metadata?.window_id).toBe(w2.metadata?.window_id)

    const db = getDb(projectDir)
    const onlyVolumeText = ["第一卷 孤卷", makeBody("卷下正文", 600)].join("\n\n")
    writeFileSync(join(projectDir, ".opennovel", "sources", NOVEL_ID + ".txt"), onlyVolumeText, "utf8")
    db.update(NovelArchiveTable)
      .set({ word_count: countWords(onlyVolumeText), split_cursor: 0, archive_text_hash: null })
      .where(eq(NovelArchiveTable.novel_id, NOVEL_ID))
      .run()

    const wv = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(wv.metadata?.skip_cutter).toBe(false)
    expect(wv.metadata?.split_mode_kind).toBe("range")
    const ext = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(wv.metadata?.window_id), end_sentence: pickCutInRange(wv.output, 200, 500) },
      toolCtx(),
    )
    const committed = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext.metadata?.draft_id), title: "孤卷初章", content: String(ext.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(committed.output).toContain("归属卷「第一卷 孤卷」")
    expect(committed.metadata?.volume_id).not.toBeNull()
  })
})

describe("parseCleanerOutput chapter_name 与 requireTitle 契约", () => {
  const chapterText = "他推开门。屋内一片漆黑。\n\n雨下了一整夜。他始终没有说话。"
  const base = { fixed_text: chapterText, fixes: [], settings: [], techniques: [] }
  const input = { rawWordCount: countWords(chapterText), chapterText, mode: "full" as const }

  test("缺省 requireTitle 时 chapter_name 缺失返回 null，向后兼容旧输出", () => {
    expect(parseCleanerOutput(JSON.stringify(base), input).chapterName).toBeNull()
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "  " }), input).chapterName).toBeNull()
  })

  test("chapter_name 剥离自带序号并 trim，合法 4-12 字名通过", () => {
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "第5章 破庙夜雨" }), input).chapterName).toBe("破庙夜雨")
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: " 雨夜初醒 " }), { ...input, requireTitle: true }).chapterName).toBe("雨夜初醒")
  })

  test("requireTitle=true 时缺失/空/纯序号/占位词一律抛错", () => {
    for (const payload of [{ ...base }, { ...base, chapter_name: "" }, { ...base, chapter_name: "12" }, { ...base, chapter_name: "第三十二章" }, { ...base, chapter_name: "未命名" }, { ...base, chapter_name: "无名" }]) {
      expect(() => parseCleanerOutput(JSON.stringify(payload), { ...input, requireTitle: true })).toThrow(/chapter_name/)
    }
  })

  test("纯中文数字序号与含空格占位词按 requireTitle 规则处理，前缀序号与内嵌空白被清洗", () => {
    for (const bad of ["一", "十二", "Chapter 1", "未 命名", "无 名"]) {
      expect(() =>
        parseCleanerOutput(JSON.stringify({ ...base, chapter_name: bad }), { ...input, requireTitle: true }),
      ).toThrow(/chapter_name/)
      expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: bad }), input).chapterName).toBeNull()
    }
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "1. 雨夜来客" }), { ...input, requireTitle: true }).chapterName).toBe("雨夜来客")
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "12、雨夜来客" }), { ...input, requireTitle: true }).chapterName).toBe("雨夜来客")
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "雨夜\n来客" }), { ...input, requireTitle: true }).chapterName).toBe("雨夜 来客")
    expect(parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "Chapter 1 风起" }), { ...input, requireTitle: true }).chapterName).toBe("风起")
  })

  test("chapter_name 超 30 字或非字符串时拒绝", () => {
    expect(() => parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "长".repeat(31) }), input)).toThrow("30 字上限")
    expect(() => parseCleanerOutput(JSON.stringify({ ...base, chapter_name: "长".repeat(31) }), { ...input, requireTitle: true })).toThrow("30 字上限")
    expect(() => parseCleanerOutput(JSON.stringify({ ...base, chapter_name: 123 }), input)).toThrow("chapter_name 必须是字符串")
  })
})

describe("章名规范化与提示/落章口径一致（审查收尾修复）", () => {
  test("normalizeChapterName 剥多形态序号、折叠空白且纯中文序号得空串，不误伤正常名字", () => {
    expect(normalizeChapterName("Chapter 1 风起")).toBe("风起")
    expect(normalizeChapterName("chapter 12：雨夜")).toBe("雨夜")
    expect(normalizeChapterName("Chapter 1")).toBe("")
    expect(normalizeChapterName("1. 雨夜来客")).toBe("雨夜来客")
    expect(normalizeChapterName("1.雨夜来客")).toBe("雨夜来客")
    expect(normalizeChapterName("12、雨夜来客")).toBe("雨夜来客")
    expect(normalizeChapterName("十二、雨夜来客")).toBe("雨夜来客")
    expect(normalizeChapterName("12 雨夜来客")).toBe("雨夜来客")
    expect(normalizeChapterName("一")).toBe("")
    expect(normalizeChapterName("十二")).toBe("")
    expect(normalizeChapterName("第12章")).toBe("")
    expect(normalizeChapterName("１２")).toBe("")
    expect(normalizeChapterName("雨夜\n来客")).toBe("雨夜 来客")
    expect(normalizeChapterName("雨夜   来客")).toBe("雨夜 来客")
    expect(normalizeChapterName("三更灯火")).toBe("三更灯火")
    expect(normalizeChapterName("千里")).toBe("千里")
    expect(normalizeChapterName("尾声")).toBe("尾声")
    expect(normalizeChapterName("番外 南方来信")).toBe("番外 南方来信")
  })

  test("带空白序号与标点名字的章题序号/名字解析", () => {
    expect(chapterTitleNumber("第 11 章 你好，再见")).toBe(11)
    expect(chapterTitleNumber("第11章 你好，再见")).toBe(11)
    expect(normalizeChapterName("第 11 章 你好，再见")).toBe("你好，再见")
  })

  test("带标点章题回声整行移除，行内章号前缀仍只剥前缀", () => {
    expect(stripCleanerTitleArtifacts(["第 11 章 你好，再见", "正文。"], ["正文。"])).toEqual(["正文。"])
    expect(stripCleanerTitleArtifacts(["第1章 他推开门。", "屋内一片漆黑。"], ["他推开门。屋内一片漆黑。"])).toEqual([
      "他推开门。",
      "屋内一片漆黑。",
    ])
  })

  test("英文 Chapter N 原名剥序号落章；纯 Chapter N 无名字时提示与落章一致走 AI 名", async () => {
    const text = [
      "Chapter 1 风起", "清晨出发。山路难行。",
      "Chapter 2", "夜雨相逢。灯下长谈。",
    ].join("\n\n")
    setupBook(text, { forceSplitRange: false })

    const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win1.metadata?.chapter_name_hint).toBe("风起")
    expect(win1.metadata?.require_ai_title).toBe(false)
    const ext1 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win1.metadata?.window_id) },
      toolCtx(),
    )
    const com1 = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "模型自报名被忽略", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(com1.output).toContain("第001章 风起")

    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win2.metadata?.chapter_name_hint).toBeNull()
    expect(win2.metadata?.require_ai_title).toBe(true)
    const ext2 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win2.metadata?.window_id) },
      toolCtx(),
    )
    expect(ext2.metadata?.require_ai_title).toBe(true)
    const com2 = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext2.metadata?.draft_id), title: " 1. 雨夜\n来客 ", content: String(ext2.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(com2.output).toContain("第002章 雨夜 来客")
    const titles = getDb(projectDir).select().from(ChapterTable).orderBy(asc(ChapterTable.order)).all().map((r) => r.title)
    expect(titles).toEqual(["第001章 风起", "第002章 雨夜 来客"])
  })

  test("commit 对纯中文序号与含空格占位词拒绝且不动游标草稿", async () => {
    const text = ["第十二章", "夜雨敲窗。灯火摇曳。"].join("\n\n")
    setupBook(text, { forceSplitRange: false })
    const ext = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String((await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())).metadata?.window_id) },
      toolCtx(),
    )
    const draftId = String(ext.metadata?.draft_id)
    for (const bad of ["一", "十二", "Chapter 1", "未 命名", "无 名"]) {
      await expectFailure(
        importSplitTools.import_split_commit.execute(
          { novel_id: NOVEL_ID, draft_id: draftId, title: bad, content: String(ext.metadata?.chapter_text) },
          toolCtx(),
        ),
        "content_rejected",
        "名字无效",
      )
    }
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(0)
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(0)
  })

  test("带非空 segments 的回退按原书换行保底（无标题、文字与字数一致）且可正常补清洗", async () => {
    const b1 = "春潮句子。".repeat(60)
    const b2 = "夏雷句子。".repeat(60)
    const b3 = "秋叶句子。".repeat(60)
    const text = ["第一章 春", b1, "第二章 夏", b2, "第三章 秋", b3].join("\n\n")
    setupBook(text, { forceSplitRange: true, minWords: 200, maxWords: 1500 })

    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const endSentence = pickCutBeforeHeading(win.output, "第三章 秋")
    const ext = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win.metadata?.window_id), end_sentence: endSentence, segments: [20, 40, 60] },
      toolCtx(),
    )
    const chapterText = String(ext.metadata?.chapter_text)
    const committed = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext.metadata?.draft_id), title: "春", content: "太短。" },
      toolCtx(),
    )
    expect(committed.metadata?.clean_fallback).toBe(true)
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    if (row === undefined) throw new Error("落章行不存在")
    expect(row.content).not.toBe(chapterText)
    expect(row.content.replace(/\s+/g, "")).toBe(chapterText.replace(/\s+/g, ""))
    expect(row.word_count).toBe(Number(ext.metadata?.raw_word_count))
    expect(row.content).not.toContain("第一章")
    expect(row.content).not.toContain("第二章")

    const resolved = await chapterTools.update_chapter.execute(
      {
        chapter_id: row.id,
        resolve_split_cleaning: true,
        content: row.content.replace(/。/g, "！"),
      },
      toolCtx(),
    )
    expect(resolved.metadata?.split_cleaning_resolved).toBe(true)
    expect(getDb(projectDir).select().from(ChapterTable).all()[0]?.split_cleaning_pending).toBeNull()
  })

  test("尾部纯标题吸收条件更新未命中（changes=0）时不谎报 exhausted，清障后正常耗尽", async () => {
    const text = ["第一章 有正文", "正文第一句。正文第二句。", "第二章 空标题"].join("\n\n")
    setupBook(text, { forceSplitRange: false })
    const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const ext1 = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(win1.metadata?.window_id) },
      toolCtx(),
    )
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "有正文", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )
    const beforeCursor = (await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor ?? -1
    expect(beforeCursor).toBeLessThan(text.length)

    const db = getDb(projectDir)
    db.$client.exec("CREATE TRIGGER skip_archive_cursor BEFORE UPDATE ON novel_archives BEGIN SELECT RAISE(IGNORE); END")
    await expectFailure(
      importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx()),
      "gate_blocked",
      "并发推进",
    )
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(beforeCursor)
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(1)

    db.$client.exec("DROP TRIGGER skip_archive_cursor")
    const recovered = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(recovered.metadata?.exhausted).toBe(true)
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(text.length)
  })
})
