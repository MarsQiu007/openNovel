/**
 * AI 拆章执行器工具测试（narrative-unit-split 任务 2.5 执行器部分）
 *
 * 覆盖：句流窗口与衔接、章题强边界、句末/引号闭合硬校验、游标一致与单调、
 * 分段不改正文、字数偏差拒绝、无存档与游标错位失败、全书耗尽。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { eq } from "drizzle-orm"
import { tmpdir } from "os"
import { countWords } from "@opennovel-ai/schema/schema"
import {
  ChapterTable,
  ChapterVersionTable,
  CharacterTable,
  EntityRefTable,
  getDb,
  getNovelArchive,
  NovelArchiveTable,
  NovelSplitDraftTable,
  NovelTable,
  SessionNovelTable,
  tagNovelSession,
  VolumeTable,
} from "../../src/novel-writer/session-store.js"
import { createHash } from "crypto"
import { createChapterTools } from "../../src/novel-writer/tools/chapter.js"
import { importSplitCommitFault } from "../../src/novel-writer/tools/import-split.js"
import { scanReferences } from "../../src/novel-writer/state-commit.js"
import { parseCleanerOutput } from "../../src/novel-writer/cleaner-contract.js"
import { parseCutterOutput } from "../../src/novel-writer/cutter-contract.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL_ID = "novel-ai-split"
const ARCHIVE_PATH = ".opennovel/sources/" + NOVEL_ID + ".txt"
const chapterTools = createChapterTools({ session: { get: async () => undefined } })

// 无章题书：两段各两句，句流 4 单元
const TEXT_PLAIN = ["他推开门。屋内一片漆黑。", "雨下了一整夜。他始终没有说话。"].join("\n\n")
// 章题书：两个章题行 + 每章两句
const TEXT_HEADED = ["第一章 启程", "清晨出发。山路难行。", "第二章 遇险", "夜宿破庙。忽闻异响。"].join("\n\n")
// 裸数字章题书：相邻同文重复行（采集重复）+ 纯序号章题
const TEXT_BARE = ["１", "    １", "清晨出发。山路难行。", "２", "    ２", "夜宿破庙。忽闻异响。"].join("\n")
// 纯序号章题书：第N章无名字
const TEXT_ORDINAL = ["第三十一章", "清晨出发。山路难行。", "第三十二章", "夜宿破庙。忽闻异响。"].join("\n\n")
// 卷章书：两卷三章，卷题/章题行各独占一行
const TEXT_VOLUMED = [
  "第一卷 风起",
  "第一章 启程",
  "清晨出发。山路难行。",
  "第二章 遇险",
  "夜宿破庙。忽闻异响。",
  "第二卷 远航",
  "第三章 出海",
  "风平浪静。船行千里。",
].join("\n\n")

let projectDir: string

beforeEach(() => {
  projectDir = join(tmpdir(), "import-split-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
})

afterEach(() => {
  importSplitCommitFault.current = null
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // 忽略清理失败
  }
})

function toolCtx() {
  return createToolContext(projectDir)
}

async function setupAiBook(
  text: string,
  splitCursor = 0,
  options?: { forceSplitRange?: boolean; minWords?: number; maxWords?: number },
) {
  const db = getDb(projectDir)
  db
    .insert(NovelTable)
    .values({ id: NOVEL_ID, title: "AI拆章测试", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1, split_mode: "ai" })
    .run()
  mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
  writeFileSync(join(projectDir, ARCHIVE_PATH), text, "utf8")
  db
    .insert(NovelArchiveTable)
    .values({
      id: "archive-1",
      novel_id: NOVEL_ID,
      content_hash: "test-hash",
      encoding: "utf-8",
      word_count: countWords(text),
      file_path: ARCHIVE_PATH,
      split_cursor: splitCursor,
      ...(options?.forceSplitRange !== undefined ? { force_split_range: options.forceSplitRange ? 1 : 0 } : {}),
      ...(options?.minWords !== undefined ? { split_min_words: options.minWords } : {}),
      ...(options?.maxWords !== undefined ? { split_max_words: options.maxWords } : {}),
      created_at: 1,
      updated_at: 1,
    })
    .run()
}

/** 测试辅助：模拟 director 先取当前窗口再调 extract（游标推进场景请显式传保存的 window_id）。 */
async function extractCurrent(
  args: { novel_id?: string; window_id?: string; end_sentence?: number; segments?: number[] },
  ctx = toolCtx(),
) {
  const windowId =
    args.window_id ??
    String((await importSplitTools.import_split_window.execute({ novel_id: args.novel_id }, ctx)).metadata?.window_id)
  return importSplitTools.import_split_extract.execute(
    {
      ...(args.novel_id === undefined ? {} : { novel_id: args.novel_id }),
      window_id: windowId,
      ...(args.end_sentence === undefined ? {} : { end_sentence: args.end_sentence }),
      ...(args.segments === undefined ? {} : { segments: args.segments }),
    },
    ctx,
  )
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

describe("import_split_window", () => {
  test("无章题书：句流编号 + 前文衔接 + 剩余提示", async () => {
    await setupAiBook(TEXT_PLAIN)
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const metadata = result.metadata
    expect(metadata?.window_cursor).toBe(0)
    expect(metadata?.sentence_count).toBe(4)
    expect(result.output).toContain("1. 他推开门。")
    expect(result.output).toContain("4. 他始终没有说话。")
    expect(result.output).toContain("无（全书开头）")
  })

  test("章题书区间组章模式：章题行以【章题】标记", async () => {
    await setupAiBook(TEXT_HEADED, 0, { forceSplitRange: true })
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.metadata?.skip_cutter).toBe(false)
    expect(result.output).toContain("【章题】1. 第一章 启程")
    expect(result.output).toContain("【章题】4. 第二章 遇险")
  })

  test("章题书默认原书真实章模式：skip_cutter=true 精简窗口不展开句流列表", async () => {
    await setupAiBook(TEXT_HEADED)
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.metadata?.skip_cutter).toBe(true)
    expect(result.metadata?.split_mode_kind).toBe("original_chapter")
    expect(result.metadata?.boundary_mode).toBe("forced")
    expect(result.output).toContain("window_id=")
    expect(result.output).not.toContain("【章题】")
  })

  test("无存档书籍不可用", async () => {
    await expectFailure(
      importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx()),
      "not_found",
      "未找到原文存档",
    )
  })

  test("原文引号缺陷：无平衡切点时输出存档警示且游标保留", async () => {
    // 游标后缺失右引号：所有句末 balance 不归零，句流只剩单一巨型单元
    await setupAiBook("“整段没有闭合引号一直说到结尾也没有右引号，句号也全在引号里面。")
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.output).toContain("存档警示")
    expect(result.output).toContain("缺失的右引号")
    expect(result.output).toContain("MUST NOT 修改存档原文")
    expect(result.metadata?.window_cursor).toBe(0)
  })

  test("引号缺陷超过单句长度上限自动闭合，窗口正常组章", async () => {
    // 未闭合左引号开放超过 500 字判定为丢失右引号的错字，引号内句末恢复切点资格
    const text = "他推开门。屋内一片漆黑。\n\n“" + "这一段一直没有闭合引号。".repeat(60) + "雨停了。"
    await setupAiBook(text)
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.output).not.toContain("超大句流单元")
    expect(result.output).toContain("雨停了。")
    expect(result.output).toContain("存档引号不配对")
  })

  test("后文超大句流单元时不得误导为全书末尾", async () => {
    // 前几句很短，后文无句末标点被并成超大单元：窗口受硬上限截断但全书未耗尽
    const text = "他推开门。屋内一片漆黑。雨停了。\n\n" + "完全没有句末标点的残留噪声".repeat(400)
    await setupAiBook(text)
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(Number(result.metadata?.remaining_word_count)).toBeGreaterThan(0)
    expect(result.output).not.toContain("已到全书末尾")
    expect(result.output).toContain("后文仍有约")
    expect(result.output).toContain("超大句流单元")
  })

  test("游标与句流不对齐时拒绝组章", async () => {
    await setupAiBook(TEXT_PLAIN, 3)
    await expectFailure(
      importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx()),
      "gate_blocked",
      "不对齐",
    )
  })

  test("全书组章完成后返回耗尽", async () => {
    await setupAiBook("只有一句。")
    const first = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 1  })
    const extractMeta = first.metadata
    await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "孤章",
        content: "只有一句。",
        draft_id: String(extractMeta?.draft_id),
      },
      toolCtx(),
    )
    const second = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect((second.metadata).exhausted).toBe(true)
  })

  test("窗口输出上一章章题", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const first = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(first.output).toContain("上一章章题：无（全书第一章）")
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "夜访", content: "他推开门。\n\n屋内一片漆黑。" , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const second = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(second.output).toContain("上一章章题：第001章 夜访")
  })
})

describe("import_split_extract 字数硬闸门", () => {
  const sentence = "这是一个用来凑字数的测试句子。"
  const makeText = (count: number) => Array.from({ length: count }, () => sentence).join("")

  test("窗口每行标注累计字数", async () => {
    await setupAiBook(makeText(20))
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.output).toContain("累计约")
  })

  test("超出区间上限 3000 拒绝并要求重选更早边界", async () => {
    await setupAiBook(makeText(300), 0, { forceSplitRange: true, minWords: 2000, maxWords: 3000 })
    await expectFailure(
      extractCurrent({ novel_id: NOVEL_ID, end_sentence: 260 }),
      "content_rejected",
      "超出区间上限",
    )
  })

  test("低于区间下限 2000 且后文未耗尽时拒绝并要求重选更晚边界", async () => {
    await setupAiBook(makeText(300), 0, { forceSplitRange: true, minWords: 2000, maxWords: 3000 })
    await expectFailure(
      extractCurrent({ novel_id: NOVEL_ID, end_sentence: 50 }),
      "content_rejected",
      "低于区间下限",
    )
  })

  test("切至全书末尾的末章小尾允许低于下限（非末尾小切点仍拒绝）", async () => {
    await setupAiBook(makeText(100), 0, { forceSplitRange: true, minWords: 2000, maxWords: 3000 })
    await expectFailure(
      extractCurrent({ novel_id: NOVEL_ID, end_sentence: 30 }),
      "content_rejected",
      "低于区间下限",
    )
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 100 })
    expect(Number(result.metadata?.raw_word_count)).toBeGreaterThan(0)
    expect(Number(result.metadata?.raw_word_count)).toBeLessThan(2000)
    expect(result.output).toContain("末章小尾")
  })

  test("引号不配对时窗口输出诊断", async () => {
    await setupAiBook("他说「你好。她答「嗯。」然后他走了。")
    const result = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.output).toContain("引号不配对")
  })
})

describe("import_split_commit 段落归一与单段上限", () => {
  test("单换行归一为空行分段，段间空行保留", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    // cleaner 输出用单换行连写段落：落章必须归一为空行分段
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "推门", content: "他推开门。\n屋内一片漆黑。" , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const [chapter] = getDb(projectDir).select().from(ChapterTable).all()
    expect(chapter?.content).toBe("他推开门。\n\n屋内一片漆黑。")
  })

  test("单段超过 1000 字拒绝并要求细分", async () => {
    const sentence = "这是一个用来凑字数的测试句子。"
    const long = Array.from({ length: 80 }, () => sentence).join("") + "\n\n结尾。"
    await setupAiBook(long)
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 81  })
    const metadata = extract.metadata
    await expectFailure(
      importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, title: "长段", content: Array.from({ length: 80 }, () => sentence).join("") + "结尾。", draft_id: String(metadata?.draft_id) },
        toolCtx(),
      ),
      "content_rejected",
      "最长段",
    )
  })
})

describe("import_split_extract", () => {
  test("切章 + 分段点重排，且分段不改正文", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2, segments: [2] })
    const metadata = result.metadata
    // 新契约：模型只需持有 draft_id，不再抄写游标、偏移或原章字数
    expect(result.output).toContain("draft_id=" + String(metadata?.draft_id))
    expect(result.output).not.toContain("window_cursor=")
    expect(result.output).not.toContain("raw_word_count=")
    expect(metadata?.chapter_text).toBe("他推开门。\n\n屋内一片漆黑。")
    expect(Number(metadata?.raw_word_count)).toBe(countWords("他推开门。屋内一片漆黑。"))
    // 分段不改正文：去空白后与原文切片逐字一致
    const rawSlice = TEXT_PLAIN.slice(0, Number(metadata?.end_offset))
    expect(metadata?.chapter_text.replace(/\s+/g, "")).toBe(rawSlice.replace(/\s+/g, ""))
  })

  test("原书真实章模式（forced）：执行器唯一确定章末，无需 end_sentence，旧习惯误传也不拒绝", async () => {
    await setupAiBook(TEXT_HEADED)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.boundary_mode).toBe("forced")
    expect(win.metadata?.skip_cutter).toBe(true)
    expect(win.output).toContain("章末由系统锁定")
    const ok = await extractCurrent({ novel_id: NOVEL_ID })
    const metadata = ok.metadata
    expect(metadata?.title_hint).toBe("第一章 启程")
    expect(metadata?.end_offset).toBe(TEXT_HEADED.indexOf("第二章 遇险"))
    expect(ok.output).toContain("第一章 启程")
    expect(ok.output).not.toContain("window_cursor=")
    // 即使旧调用方多传了错误的 end_sentence，也以系统强制边界为准，不产生协议性拒绝
    const legacy = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    expect(legacy.metadata?.end_offset).toBe(metadata?.end_offset)
    expect(legacy.metadata?.draft_id).toBe(metadata?.draft_id)
  })

  test("原书超长章在真实章模式不按 3500 让位劈开", async () => {
    // 第一章约 3900 字（>3500 与默认 4500 窗口句数参考）：未勾选强制时仍严格按原书章边界收束
    const oversize = ["第一章 开始", "他说了一句话。".repeat(650), "第二章 继续", "他继续前行。".repeat(100)].join("\n\n")
    await setupAiBook(oversize)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(true)
    const ok = await extractCurrent({ novel_id: NOVEL_ID })
    expect(Number(ok.metadata?.raw_word_count)).toBeGreaterThan(3500)
    expect(Number(ok.metadata?.end_offset)).toBe(oversize.indexOf("第二章 继续"))
    expect(String(ok.metadata?.chapter_text)).not.toContain("第二章")
  })

  test("勾选强制字数范围后原书超长章按区间 [min,max] 切分", async () => {
    const oversize = ["第一章 开始", "他说了一句话。".repeat(650), "第二章 继续", "他继续前行。".repeat(100)].join("\n\n")
    await setupAiBook(oversize, 0, { forceSplitRange: true, minWords: 2000, maxWords: 3000 })
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(false)
    expect(win.metadata?.boundary_mode).toBe("selectable")
    const ok = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 400 })
    expect(Number(ok.metadata?.raw_word_count)).toBeGreaterThanOrEqual(2000)
    expect(Number(ok.metadata?.raw_word_count)).toBeLessThanOrEqual(3000)
    await expectFailure(
      extractCurrent({ novel_id: NOVEL_ID, end_sentence: 550 }),
      "content_rejected",
      "超出区间上限",
    )
  })

  test("原书完整短章收章不受字数下限拒绝", async () => {
    // 第一章仅约 7 字（原书短章），后文充足：原书真实章模式不设字数硬门
    const shortChapter = ["第一章 短章", "只有两句。很短。", "第二章 长章", "他推开门。".repeat(600)].join("\n\n")
    await setupAiBook(shortChapter)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(true)
    const ok = await extractCurrent({ novel_id: NOVEL_ID })
    expect(Number(ok.metadata?.raw_word_count)).toBeLessThan(100)
    expect(ok.metadata?.title_hint).toBe("第一章 短章")
    expect(ok.output).toContain("不设字数硬门")
  })

  test("含 ？ 的连续章题行按章号接续识别为章题强边界", async () => {
    const punctuated = [
      "第七章 U盘",
      "他打开了U盘。里面全是资料。",
      "第八章 学习资料？视频？",
      "她点开视频。画面跳了出来。",
      "第九章 各怀鬼胎",
      "母子对视一眼。各自沉默。",
    ].join("\n\n")
    await setupAiBook(punctuated)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(true)
    // 第八章（带 ？）被识别为标题单元：首章窗口与草稿收在第八章前而非第九章前
    const ok = await extractCurrent({ novel_id: NOVEL_ID })
    expect(ok.metadata?.title_hint).toBe("第七章 U盘")
    expect(Number(ok.metadata?.end_offset)).toBe(punctuated.indexOf("第八章 学习资料？视频？"))
    expect(String(ok.metadata?.chapter_text)).not.toContain("第八章")
    // 原书真实章模式由系统唯一确定章末，误传越界 end_sentence 也被忽略
    const legacy = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 999 })
    expect(legacy.metadata?.end_offset).toBe(ok.metadata?.end_offset)
    // 区间组章模式句流窗口仍以【章题】标注第八章
    getDb(projectDir).update(NovelArchiveTable).set({ force_split_range: 1 }).where(eq(NovelArchiveTable.novel_id, NOVEL_ID)).run()
    const rangeWin = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const headingLine = rangeWin.output.split("\n").find((line) => line.includes("第八章"))
    expect(headingLine).toBeDefined()
    expect(headingLine ?? "").toContain("【章题】")
  })

  test("序号带空白与逗号的章题按章号接续识别并保留原书名字落章", async () => {
    const punctuated = [
      "第 10 章 前一章",
      "前一章正文。",
      "第 11 章 你好，再见",
      "第十一章正文。",
      "第 12 章 下一章",
      "第十二章正文。",
    ].join("\n\n")
    await setupAiBook(punctuated)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.skip_cutter).toBe(true)
    expect(win.metadata?.boundary_mode).toBe("forced")

    const first = await extractCurrent({ novel_id: NOVEL_ID })
    expect(first.metadata?.title_hint).toBe("第 10 章 前一章")
    expect(Number(first.metadata?.end_offset)).toBe(punctuated.indexOf("第 11 章 你好，再见"))
    const firstCommit = await importSplitTools.import_split_commit.execute(
      {
        novel_id: NOVEL_ID,
        draft_id: String(first.metadata?.draft_id),
        title: "模型自报名",
        content: String(first.metadata?.chapter_text),
      },
      toolCtx(),
    )
    expect(firstCommit.output).toContain("第001章 前一章")

    const second = await extractCurrent({ novel_id: NOVEL_ID })
    expect(second.metadata?.title_hint).toBe("第 11 章 你好，再见")
    expect(second.metadata?.chapter_name_hint).toBe("你好，再见")
    expect(String(second.metadata?.chapter_text)).not.toContain("第 11 章")
    const secondCommit = await importSplitTools.import_split_commit.execute(
      {
        novel_id: NOVEL_ID,
        draft_id: String(second.metadata?.draft_id),
        title: "模型自报名",
        content: String(second.metadata?.chapter_text),
      },
      toolCtx(),
    )
    expect(secondCommit.output).toContain("第002章 你好，再见")
  })

  test("书首「第 11 章 你好，再见」直接识别为起始章题并落章保留名字", async () => {
    const text = ["第 11 章 你好，再见", "第十一章正文。", "第 12 章 下一章", "第十二章正文。"].join("\n\n")
    await setupAiBook(text)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.boundary_mode).toBe("forced")
    const ext = await extractCurrent({ novel_id: NOVEL_ID })
    expect(ext.metadata?.title_hint).toBe("第 11 章 你好，再见")
    expect(ext.metadata?.chapter_name_hint).toBe("你好，再见")
    const commit = await importSplitTools.import_split_commit.execute(
      {
        novel_id: NOVEL_ID,
        draft_id: String(ext.metadata?.draft_id),
        title: "模型自报名",
        content: String(ext.metadata?.chapter_text),
      },
      toolCtx(),
    )
    expect(commit.output).toContain("第001章 你好，再见")
  })

  test("引号未闭合处收章容错放行并给出定位警告", async () => {
    const text = "他说：“今天来。明天走。"
    await setupAiBook(text)
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 1  })
    expect(result.output).toContain("引号警示")
    expect(result.output).toContain("MUST NOT 修改存档原文")
    expect(String(result.metadata?.quote_warning)).toContain("“")
  })

  test("游标已推进时拒绝过期窗口", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const oldWindowId = String(win.metadata?.window_id)
    const first = await extractCurrent({ novel_id: NOVEL_ID, window_id: oldWindowId, end_sentence: 2 })
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(first.metadata?.draft_id), title: "夜访", content: "他推开门。\n\n屋内一片漆黑。" },
      toolCtx(),
    )
    await expectFailure(
      extractCurrent({ novel_id: NOVEL_ID, window_id: oldWindowId, end_sentence: 2 }),
      "gate_blocked",
      "窗口已过期",
    )
  })
})

describe("import_split_commit", () => {
  test("落章导入语义：draft、计字数、默认第一卷非空、游标同事务推进", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2, segments: [2] })
    const metadata = extract.metadata
    const content = "他推开门。\n\n屋内一片漆黑。"
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "夜访", content , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const db = getDb(projectDir)
    const row = db.select().from(ChapterTable).all()[0]
    expect(row.title).toBe("第001章 夜访")
    expect(row.volume_id).not.toBeNull()
    expect(db.select().from(VolumeTable).all()[0]?.title).toBe("第一卷")
    expect(row.status).toBe("draft")
    expect(row.order).toBe(1)
    expect(row.word_count).toBe(countWords(content))
    const archive = await getNovelArchive(NOVEL_ID, projectDir)
    expect(archive?.split_cursor).toBe(Number(metadata?.end_offset))
  })

  test("拟题统一编排：剥离模型自带序号，同名连续章靠补零序号区分不改写上一章", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const first = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    const firstMeta = first.metadata
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "第三章 夜访", content: "他推开门。\n\n屋内一片漆黑。" , draft_id: String(firstMeta?.draft_id) },
      toolCtx(),
    )
    const second = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    const secondMeta = second.metadata
    const committed = await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "夜访", content: "雨下了一整夜。\n\n他始终没有说话。" , draft_id: String(secondMeta?.draft_id) },
      toolCtx(),
    )
    const rows = getDb(projectDir).select().from(ChapterTable).orderBy(ChapterTable.order).all()
    expect(rows[0]?.title).toBe("第001章 夜访")
    expect(rows[1]?.title).toBe("第002章 夜访")
    expect(committed.output).toContain("第002章 夜访")
    expect(committed.output).toContain("归属卷「第一卷」")
  })

  test("纯序号章题拒绝：缺名字部分且不落章不动游标", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    const metadata = extract.metadata
    for (const badTitle of ["第一章", "12", "未命名", "无名"]) {
      await expectFailure(
        importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: badTitle, content: "他推开门。\n\n屋内一片漆黑。" , draft_id: String(metadata?.draft_id) },
          toolCtx(),
        ),
        "content_rejected",
        "名字无效",
      )
    }
    expect(getDb(projectDir).select().from(ChapterTable).all().length).toBe(0)
    const archive = await getNovelArchive(NOVEL_ID, projectDir)
    expect(archive?.split_cursor).toBe(0)
  })

  test("存档章题书按原书名字优先与全书连续补零章序落章（原序号不保留）", async () => {
    await setupAiBook(TEXT_HEADED)
    const extract = await extractCurrent({ novel_id: NOVEL_ID })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "模型自拟的名", content: "第一章 启程\n\n清晨出发。\n\n山路难行。" , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.title).toBe("第001章 启程")
    expect(row?.content).toBe("清晨出发。\n\n山路难行。")
  })

  test("修复后字数偏差超 10% 按存档原文保底落章并警告", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    // 模拟模型转写截断：提交内容只剩开头一句，偏差超 10%
    const committed = await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "夜访",
        content: "他推开了门。",
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    expect(committed.output).toContain("按存档原文落章保底")
    expect(committed.metadata?.clean_fallback).toBe(true)
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toContain("屋内一片漆黑")
    expect(row?.content).not.toContain("他推开了门")
  })

  test("升级前的游离游标/偏移/字数参数不再接受", async () => {
    await setupAiBook(TEXT_PLAIN)
    await expectFailure(
      importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, title: "夜访", content: "他推开门。\n\n屋内一片漆黑。", window_cursor: 0, end_offset: 12, raw_word_count: 99 } as never,
        toolCtx(),
      ),
      "param_error",
      "旧版落章参数已废弃",
    )
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(0)
  })

  test("游标单调与精确重试：相同草稿相同内容返回原章节，不同内容报冲突", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    const metadata = extract.metadata
    const commitArgs = {
      novel_id: NOVEL_ID,
      draft_id: String(metadata?.draft_id),
      title: "夜访",
      content: "他推开门。\n\n屋内一片漆黑。",
    }
    const firstCommit = await importSplitTools.import_split_commit.execute(commitArgs, toolCtx())
    const retryCommit = await importSplitTools.import_split_commit.execute(commitArgs, toolCtx())
    expect(retryCommit.metadata?.chapter_id).toBe(firstCommit.metadata?.chapter_id)
    expect(retryCommit.metadata?.retried).toBe(true)
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(1)
    expect(getDb(projectDir).select().from(ChapterVersionTable).all()).toHaveLength(0)
    await expectFailure(
      importSplitTools.import_split_commit.execute({ ...commitArgs, content: "被篡改的正文。" }, toolCtx()),
      "state_conflict",
      "草稿已消费",
    )
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(1)
    // 落章后续窗口从新游标处重启，不重复组章
    const next = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect((next.metadata).window_cursor).toBe(Number(metadata?.end_offset))
    expect(next.output).toContain("1. 雨下了一整夜。")
    expect(next.output).toContain("他推开门。")
  })
})

describe("parseCutterOutput", () => {
  test("forced 模式不要求 endSentence，以传入的强制章末句号校验分段上界", () => {
    const output = parseCutterOutput(JSON.stringify({ title: " 破庙夜雨 ", segments: [12, 37] }), 42, "forced")
    expect(output.endSentence).toBeNull()
    expect(output.title).toBe("破庙夜雨")
    expect(output.segments).toEqual([12, 37])
    // 旧习惯多传合法 endSentence 不报错
    const withLegacy = parseCutterOutput(JSON.stringify({ endSentence: 40, title: "破庙夜雨", segments: [12] }), 42, "forced")
    expect(withLegacy.endSentence).toBe(40)
    // 分段超出强制章末仍拒绝
    expect(() => parseCutterOutput(JSON.stringify({ title: "越界", segments: [43] }), 42, "forced")).toThrow("segments 项非法")
  })

  test("合法结论解析：trim 与缺省 reason", () => {
    const output = parseCutterOutput(JSON.stringify({ endSentence: 42, title: " 破庙夜雨 ", segments: [12, 37] }), 50)
    expect(output.endSentence).toBe(42)
    expect(output.title).toBe("破庙夜雨")
    expect(output.segments).toEqual([12, 37])
    expect(output.reason).toBe("")
  })

  test("非 JSON 与缺字段拒绝", () => {
    expect(() => parseCutterOutput("不是 JSON", 50)).toThrow("合法 JSON")
    expect(() => parseCutterOutput(JSON.stringify({ title: "无句号" }), 50)).toThrow("endSentence 非法")
    expect(() => parseCutterOutput(JSON.stringify({ endSentence: 3 }), 50)).toThrow("title 缺失")
  })

  test("句号越界与分段乱序拒绝", () => {
    expect(() => parseCutterOutput(JSON.stringify({ endSentence: 51, title: "越界" }), 50)).toThrow("endSentence 非法")
    expect(() =>
      parseCutterOutput(JSON.stringify({ endSentence: 10, title: "乱序", segments: [5, 5] }), 50),
    ).toThrow("严格递增")
    expect(() =>
      parseCutterOutput(JSON.stringify({ endSentence: 10, title: "越界段", segments: [11] }), 50),
    ).toThrow("segments 项非法")
  })
})

describe("parseCleanerOutput", () => {
  const chapterText = "他推开门。屋内一片漆黑。\n\n雨下了一整夜。他始终没有说话。"
  const rawWordCount = countWords(chapterText)
  const fullInput = { rawWordCount, chapterText, mode: "full" as const }

  test("合法三产出解析：修复对照、设定、技法", () => {
    const payload = {
      fixed_text: "他推开门。屋内一片漆黑。\n\n雨下了一整夜。他始终没有说话。",
      fixes: [{ original: "漆黑", fixed: "漆黑", reason: "段落" }],
      structure_only: false,
      settings: [{ type: "character", data: { name: "他", role: "主角", description: "深夜访客" }, sufficient: true, source_quote: "他推开门。" }],
      techniques: [
        {
          name: "环境氛围短句收束",
          principle: "以环境短句收束场景",
          instruction: "场景结束时用不超过十字的环境描写短句收尾",
          scene_types: ["description"],
          level: "paragraph",
          evidence: [{ excerpt: "屋内一片漆黑。", annotation: "环境短句收束" }],
          common_misuse: "连续多段使用",
          scope: "general",
        },
      ],
      reason: "无错字，抽取设定 1 条技法 1 条",
    }
    const output = parseCleanerOutput(JSON.stringify(payload), fullInput)
    expect(output.fixedText).toContain("他推开门。")
    expect(output.fixes).toHaveLength(1)
    expect(output.settings).toHaveLength(1)
    expect(output.settings[0].type).toBe("character")
    expect(output.techniques).toHaveLength(1)
    expect(output.techniques[0].evidence[0].excerpt).toBe("屋内一片漆黑。")
  })

  test("修复后字数偏差超 10% 拒绝", () => {
    const payload = {
      fixed_text: "他推开了门。屋内一片漆黑，伸手不见五指，他摸索着找到了墙上的开关，灯亮了起来，照亮了整个房间。",
      fixes: [],
      settings: [],
      techniques: [],
    }
    expect(() => parseCleanerOutput(JSON.stringify(payload), fullInput)).toThrow("超过 10% 上限")
  })

  test("fixes 原文片段逐字校验：不存在的片段拒绝", () => {
    const payload = {
      fixed_text: chapterText,
      fixes: [{ original: "不存在的片段", fixed: "x", reason: "错别字" }],
      settings: [],
      techniques: [],
    }
    expect(() => parseCleanerOutput(JSON.stringify(payload), fullInput)).toThrow("不存在于章全文")
  })

  test("结构清洗模式改正文拒绝，纯结构调整通过", () => {
    const mangled = "他推开了门。屋内一片漆黑。\n\n雨下了一整夜。他始终没有说话。"
    expect(() =>
      parseCleanerOutput(JSON.stringify({ fixed_text: mangled, fixes: [], settings: [], techniques: [] }), {
        rawWordCount,
        chapterText,
        mode: "structure_only",
      }),
    ).toThrow("不得改动正文字符")
    const ok = parseCleanerOutput(
      JSON.stringify({ fixed_text: "他推开门。\n\n屋内一片漆黑。\n\n雨下了一整夜。他始终没有说话。", fixes: [], settings: [], techniques: [] }),
      { rawWordCount, chapterText, mode: "structure_only" },
    )
    expect(ok.structureOnly).toBe(false)
  })

  test("非法设定类型与非法技法字段拒绝", () => {
    const base = { fixed_text: chapterText, fixes: [] }
    expect(() =>
      parseCleanerOutput(JSON.stringify({ ...base, settings: [{ type: "magic", data: {} }] }), fullInput),
    ).toThrow("settings.type 非法")
    expect(() =>
      parseCleanerOutput(
        JSON.stringify({
          ...base,
          techniques: [{ name: "x", principle: "p", instruction: "i", scene_types: ["description"], level: "chapter", evidence: [{ excerpt: "他推开门。", annotation: "a" }], common_misuse: "m", scope: "general" }],
        }),
        fullInput,
      ),
    ).toThrow("techniques.level 非法")
    expect(() =>
      parseCleanerOutput(
        JSON.stringify({
          ...base,
          techniques: [{ name: "x", principle: "p", instruction: "i", scene_types: ["description"], level: "paragraph", evidence: [], common_misuse: "m", scope: "general" }],
        }),
        fullInput,
      ),
    ).toThrow("至少一条")
  })

  test("技法证据逐字校验：excerpt 不在原文拒绝", () => {
    const payload = {
      fixed_text: chapterText,
      fixes: [],
      settings: [],
      techniques: [
        {
          name: "x",
          principle: "p",
          instruction: "i",
          scene_types: ["general"],
          level: "paragraph",
          evidence: [{ excerpt: "虚构的句子", annotation: "a" }],
          common_misuse: "m",
          scope: "general",
        },
      ],
    }
    expect(() => parseCleanerOutput(JSON.stringify(payload), fullInput)).toThrow("不存在于章全文")
  })
})

describe("import_split_commit 分卷归属", () => {
  async function commitChapter(title: string, content: string) {
    const extract = await extractCurrent({ novel_id: NOVEL_ID })
    const metadata = extract.metadata
    const committed = await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title,
        content,
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    return { metadata, committed }
  }

  test("卷题书自动建卷并归属，同名卷复用", async () => {
    await setupAiBook(TEXT_VOLUMED)
    const first = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(first.output).toContain("【卷题】第一卷 风起")

    // 第一章：起点为卷题 + 章题标题块，章题取章题行名字，卷自动创建
    const ch1 = await commitChapter("模型自拟", "清晨出发。\n\n山路难行。")
    expect(ch1.metadata?.title_hint).toBe("第一章 启程")
    expect(ch1.committed.output).toContain("归属卷「第一卷 风起」")

    // 第二章：同一卷复用，不重复建卷
    const ch2 = await commitChapter("模型自拟", "夜宿破庙。\n\n忽闻异响。")
    expect(ch2.committed.output).toContain("归属卷「第一卷 风起」")

    // 第三章：起点为第二卷卷题，建第二卷并归属
    const ch3 = await commitChapter("模型自拟", "风平浪静。\n\n船行千里。")
    expect(ch3.metadata?.title_hint).toBe("第三章 出海")
    expect(ch3.committed.output).toContain("归属卷「第二卷 远航」")

    const db = getDb(projectDir)
    const volumes = db.select().from(VolumeTable).orderBy(VolumeTable.order).all()
    expect(volumes.length).toBe(2)
    expect(volumes[0]?.title).toBe("第一卷 风起")
    expect(volumes[0]?.order).toBe(1)
    expect(volumes[1]?.title).toBe("第二卷 远航")
    expect(volumes[1]?.order).toBe(2)
    const chapters = db.select().from(ChapterTable).orderBy(ChapterTable.order).all()
    expect(chapters.map((row) => row.title)).toEqual(["第001章 启程", "第002章 遇险", "第003章 出海"])
    expect(chapters[0]?.volume_id).toBe(volumes[0]?.id)
    expect(chapters[1]?.volume_id).toBe(volumes[0]?.id)
    expect(chapters[2]?.volume_id).toBe(volumes[1]?.id)
  })

  test("卷题强边界：章不得跨卷题收章", async () => {
    await setupAiBook(TEXT_VOLUMED)
    await commitChapter("模型自拟", "清晨出发。\n\n山路难行。")
    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win2.metadata?.boundary_mode).toBe("forced")
    expect(win2.metadata?.skip_cutter).toBe(true)
    const cross = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 99 })
    expect(Number(cross.metadata?.end_offset)).toBe(TEXT_VOLUMED.indexOf("第二卷 远航"))
    expect(String(cross.metadata?.chapter_text)).not.toContain("第二卷")
  })

  test("首个卷题之前的元信息并入第一章并归属该卷", async () => {
    await setupAiBook(["引子内容。开场白。", "第一卷 风起", "第一章 启程", "清晨出发。"].join("\n\n"))
    // 全书开头元信息块并入第一章正文，卷题与章题行不进入正文，归属标题块卷题对应的卷
    const ch1 = await commitChapter("模型自拟", "引子内容。\n\n开场白。\n\n清晨出发。")
    expect(ch1.metadata?.title_hint).toBe("第一章 启程")
    expect(ch1.committed.output).toContain("归属卷「第一卷 风起」")
    const db = getDb(projectDir)
    const [row] = db.select().from(ChapterTable).all()
    expect(row?.title).toBe("第001章 启程")
    const [volume] = db.select().from(VolumeTable).all()
    expect(volume?.title).toBe("第一卷 风起")
    expect(row?.volume_id).toBe(volume?.id)
    expect(row?.content).toBe("引子内容。\n\n开场白。\n\n清晨出发。")
  })
})

describe("import_split_commit 裸数字与纯序号章题", () => {
  test("裸数字章题书：重复行去重、纯序号 AI 拟名合成第NNN章 名字", async () => {
    await setupAiBook(TEXT_BARE)
    const window = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(window.metadata?.skip_cutter).toBe(true)
    expect(window.metadata?.require_ai_title).toBe(true)
    expect(window.metadata?.chapter_name_hint).toBeNull()

    const extract = await extractCurrent({ novel_id: NOVEL_ID })
    const metadata = extract.metadata
    expect(metadata?.title_hint).toBe("１")
    expect(metadata?.require_ai_title).toBe(true)
    expect(metadata?.chapter_text).toBe("清晨出发。山路难行。")

    await expectFailure(
      importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "１", content: "清晨出发。\n\n山路难行。" , draft_id: String(metadata?.draft_id) },
        toolCtx(),
      ),
      "content_rejected",
      "不带序号",
    )

    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "觉醒", content: "清晨出发。\n\n山路难行。" , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const second = await extractCurrent({ novel_id: NOVEL_ID })
    const secondMeta = second.metadata
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "遇险", content: "夜宿破庙。\n\n忽闻异响。" , draft_id: String(secondMeta?.draft_id) },
      toolCtx(),
    )
    const rows = getDb(projectDir).select().from(ChapterTable).orderBy(ChapterTable.order).all()
    expect(rows.map((row) => row.title)).toEqual(["第001章 觉醒", "第002章 遇险"])
  })

  test("原文跳号与中文数字序号：落章按全书章序连贯补零重排", async () => {
    await setupAiBook(["第三十一章 旧名", "清晨出发。山路难行。", "第三十五章 新名", "夜宿破庙。忽闻异响。"].join("\n\n"))
    const first = await extractCurrent({ novel_id: NOVEL_ID })
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "夜雨", content: String(first.metadata?.chapter_text) , draft_id: String(first.metadata?.draft_id) },
      toolCtx(),
    )
    const second = await extractCurrent({ novel_id: NOVEL_ID })
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "破庙", content: String(second.metadata?.chapter_text) , draft_id: String(second.metadata?.draft_id) },
      toolCtx(),
    )
    const rows = getDb(projectDir).select().from(ChapterTable).orderBy(ChapterTable.order).all()
    expect(rows.map((row) => row.title)).toEqual(["第001章 旧名", "第002章 新名"])
  })

  test("序章首章固定第000章 序，尾声番外接连续补零数字序号", async () => {
    await setupAiBook([
      "序章", "引子内容。开场白。",
      "第一章 启程", "清晨出发。山路难行。",
      "尾声", "故事落幕。",
      "番外 南方来信", "南方来信正文。",
    ].join("\n\n"))
    const titles: string[] = []
    for (const fallback of ["序", "忽略名", "尾声名", "番外名"]) {
      const ext = await extractCurrent({ novel_id: NOVEL_ID })
      await importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, title: fallback, content: String(ext.metadata?.chapter_text), draft_id: String(ext.metadata?.draft_id) },
        toolCtx(),
      )
    }
    const rows = getDb(projectDir).select().from(ChapterTable).orderBy(ChapterTable.order).all()
    for (const row of rows) titles.push(row.title)
    expect(titles).toEqual(["第000章 序", "第001章 启程", "第002章 尾声", "第003章 番外 南方来信"])
    expect(rows.every((row) => row.volume_id !== null)).toBe(true)
  })

  test("纯序号存档章题拟名合成并按全书章序补零重排", async () => {
    await setupAiBook(TEXT_ORDINAL)
    const extract = await extractCurrent({ novel_id: NOVEL_ID })
    const metadata = extract.metadata
    expect(metadata?.title_hint).toBe("第三十一章")
    expect(metadata?.require_ai_title).toBe(true)
    expect(extract.output).toContain("chapter_name")
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "夜雨", content: String(metadata?.chapter_text) , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.title).toBe("第001章 夜雨")
  })
})

describe("import_split_finalize 收尾落库", () => {
  async function commitAll(text: string) {
    await setupAiBook(text)
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 1  })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "孤章", content: text , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
  }

  test("游标未到全书末尾拒绝收尾", async () => {
    await setupAiBook(TEXT_PLAIN)
    await expectFailure(
      importSplitTools.import_split_finalize.execute({ novel_id: NOVEL_ID, synopsis: "简介", genre: "都市" }, toolCtx()),
      "gate_blocked",
      "未到全书末尾",
    )
  })

  test("耗尽后落库简介与类型并返回统计，覆盖式幂等", async () => {
    await commitAll("只有一句。")
    const first = await importSplitTools.import_split_finalize.execute(
      { novel_id: NOVEL_ID, synopsis: "  一个关于推门的故事。  ", genre: "都市" },
      toolCtx(),
    )
    expect(first.output).toContain("已落库书籍简介")
    expect(first.output).toContain("类型「都市」")
    expect(first.output).toContain("全书共 1 章")
    const db = getDb(projectDir)
    const novel = db.select().from(NovelTable).all()[0]
    expect(novel?.synopsis).toBe("一个关于推门的故事。")
    expect(novel?.genre).toBe("都市")
    // 幂等覆盖
    await importSplitTools.import_split_finalize.execute({ novel_id: NOVEL_ID, synopsis: "新简介", genre: "悬疑" }, toolCtx())
    const updated = db.select().from(NovelTable).all()[0]
    expect(updated?.synopsis).toBe("新简介")
    expect(updated?.genre).toBe("悬疑")
  })

  test("非法类型与空简介拒绝", async () => {
    await commitAll("只有一句。")
    await expectFailure(
      importSplitTools.import_split_finalize.execute({ novel_id: NOVEL_ID, synopsis: "简介", genre: "奇幻" }, toolCtx()),
      "param_error",
      "不合法",
    )
    await expectFailure(
      importSplitTools.import_split_finalize.execute({ novel_id: NOVEL_ID, synopsis: "  ", genre: "都市" }, toolCtx()),
      "param_error",
      "不能为空",
    )
  })
})

describe("import_split 目标书解析（多书项目）", () => {
  const OTHER_ID = "novel-other-book"
  function addOtherBook() {
    getDb(projectDir)
      .insert(NovelTable)
      .values({ id: OTHER_ID, title: "另一本书", genre: "都市", synopsis: "", status: "draft", created_at: 2, updated_at: 2, split_mode: "ai" })
      .run()
  }
  function bindSession(sessionID: string, novelID: string) {
    getDb(projectDir).insert(SessionNovelTable).values({ id: "bind-" + sessionID, session_id: sessionID, novel_id: novelID, created_at: 1 }).run()
  }

  test("多书项目 + 会话绑定：commit 不传 novel_id 按绑定解析落章", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    addOtherBook()
    bindSession("ses_test", NOVEL_ID)
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    // commit 不传 novel_id：按会话绑定解析到 NOVEL_ID（原实现拿空串查存档误报"未找到原文存档"）
    await importSplitTools.import_split_commit.execute({ title: "夜访", content: "他推开门。\n\n屋内一片漆黑。" , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.novel_id).toBe(NOVEL_ID)
  })

  test("多书项目无绑定：不传 novel_id 报明确解析错误而非存档缺失", async () => {
    await setupAiBook(TEXT_PLAIN)
    addOtherBook()
    await expectFailure(
      importSplitTools.import_split_window.execute({}, toolCtx()),
      "param_error",
      "无法自动解析",
    )
  })

  test("extract 落章参数行携带 novel_id", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    expect(extract.output).toContain("novel_id=" + NOVEL_ID)
  })
})

describe("import_split 全书开头元信息块", () => {
  // 元信息（书名/作者/简介）+ 序章 + 正文 + 第一章
  const TEXT_PREAMBLE = [
    "女神系统",
    "作者：佚名",
    "简介：",
    "他买了一个假古董戒指，没想到竟然是外星系统！",
    "【欢迎参加最刺激的游戏】",
    "序章",
    "黑夜，明月高悬。",
    "三天后。",
    "第一章 启程",
    "清晨出发。山路难行。",
  ].join("\n\n")

  test("元信息并入第一章：落为第000章 序，正文首章从第001章起", async () => {
    await setupAiBook(TEXT_PREAMBLE)
    const window = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(window.output).toContain("元信息块")
    expect(window.output).toContain("并入第一章")

    const extract = await extractCurrent({ novel_id: NOVEL_ID })
    const metadata = extract.metadata
    expect(metadata?.title_hint).toBe("序章")
    expect(String(metadata?.chapter_text)).not.toContain("序章\n")
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "序", content: String(metadata?.chapter_text) , draft_id: String(metadata?.draft_id) },
      toolCtx(),
    )
    // 第二章正常按第一章章题落章，数字章序从 1 起（序章占 000 不占正文号）
    const second = await extractCurrent({ novel_id: NOVEL_ID })
    const secondMeta = second.metadata
    await importSplitTools.import_split_commit.execute({ novel_id: NOVEL_ID, title: "模型自拟", content: String(secondMeta?.chapter_text) , draft_id: String(secondMeta?.draft_id) },
      toolCtx(),
    )
    const rows = getDb(projectDir).select().from(ChapterTable).orderBy(ChapterTable.order).all()
    expect(rows.map((row) => row.title)).toEqual(["第000章 序", "第001章 启程"])
    expect(rows[0]?.content).toContain("作者：佚名")
    expect(rows[0]?.content).toContain("黑夜，明月高悬。")
  })

  test("元信息并入第一章为 forced 模式：系统唯一确定章末为下一章题前一句", async () => {
    await setupAiBook(TEXT_PREAMBLE)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win.metadata?.boundary_mode).toBe("forced")
    // 句号 6 是「第一章 启程」章题行：系统强制收在前一句 5，旧习惯传 2 也被忽略
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    expect(result.metadata?.end_offset).toBe(TEXT_PREAMBLE.indexOf("第一章 启程"))
  })
})

describe("AI 拆章标题正文边界", () => {
  test("原章题只进入 title_hint，清洗正文与原章字数不含标题", async () => {
    await setupAiBook(TEXT_HEADED)
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 3  })
    expect(result.metadata?.title_hint).toBe("第一章 启程")
    expect(result.metadata?.chapter_text).toBe("清晨出发。山路难行。")
    expect(result.metadata?.raw_word_count).toBe(countWords("清晨出发。\n\n山路难行。"))
  })

  test("卷题与章题均不进入正文", async () => {
    await setupAiBook(TEXT_VOLUMED)
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 4  })
    expect(result.metadata?.title_hint).toBe("第一章 启程")
    expect(result.metadata?.chapter_text).toBe("清晨出发。山路难行。")
    expect(result.output).not.toContain("卷题行保留在章文本中")
  })

  test("相邻重复章题整体移除", async () => {
    await setupAiBook(TEXT_BARE)
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 3  })
    expect(result.metadata?.title_hint).toBe("１")
    expect(result.metadata?.chapter_text).toBe("清晨出发。山路难行。")
  })

  test("全书开头元信息保留，标题块不进入正文", async () => {
    await setupAiBook(["测试书名", "作者：测试", "第一卷 风起", "第一章 启程", "清晨出发。山路难行。"].join("\n\n"))
    const result = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 5  })
    expect(result.metadata?.title_hint).toBe("第一章 启程")
    expect(result.metadata?.chapter_text).toBe("测试书名\n\n作者：测试\n\n清晨出发。山路难行。")
  })

  test("cleaner 补写独立章题时落章前移除", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "雨夜",
        content: "第1章 雨夜\n\n他推开门。\n\n屋内一片漆黑。",
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toBe("他推开门。\n\n屋内一片漆黑。")
  })

  test("cleaner 补写行内章号时只移除新增前缀", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "雨夜",
        content: "第1章 他推开门。\n\n屋内一片漆黑。",
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toBe("他推开门。\n\n屋内一片漆黑。")
  })

  test("存档正文原有行内章号样文本不误删", async () => {
    await setupAiBook(["第3章 他推开门。", "屋内一片漆黑。"].join("\n\n"))
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2  })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "雨夜",
        content: "第3章 他推开门。\n\n屋内一片漆黑。",
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toBe("第3章 他推开门。\n\n屋内一片漆黑。")
  })

  test("原正文有章号时 cleaner 新增的独立标题仍移除", async () => {
    const body = "他推开门。" + "门后的长廊安静得只能听见自己的脚步声。".repeat(10)
    await setupAiBook(["第3章 " + body, "屋内一片漆黑。"].join("\n\n"))
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 12  })
    const metadata = extract.metadata
    await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "雨夜",
        content: "第1章 雨夜\n\n第3章 " + body + "\n\n屋内一片漆黑。",
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toBe("第3章 " + body + "\n\n屋内一片漆黑。")
  })

  test("清洗超限回退到无标题存档正文", async () => {
    await setupAiBook(TEXT_HEADED)
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 3  })
    const metadata = extract.metadata
    const result = await importSplitTools.import_split_commit.execute({
        novel_id: NOVEL_ID,
        title: "启程",
        content: "短。",
        draft_id: String(metadata?.draft_id),
      },
      toolCtx(),
    )
    expect(result.output).toContain("按存档原文落章保底")
    const [row] = getDb(projectDir).select().from(ChapterTable).all()
    expect(row?.content).toBe("清晨出发。山路难行。")
  })
})

describe("repair_split_title_blocks", () => {
  function insertRepairChapter(id: string, title: string, content: string, order: number, volumeId?: string) {
    getDb(projectDir)
      .insert(ChapterTable)
      .values({
        id,
        novel_id: NOVEL_ID,
        volume_id: volumeId,
        title,
        content,
        word_count: countWords(content),
        status: "draft",
        order,
        created_at: 1,
        updated_at: 1,
      })
      .run()
  }

  async function seedRepairBook() {
    await setupAiBook(TEXT_PLAIN)
    getDb(projectDir)
      .insert(VolumeTable)
      .values({ id: "volume-1", novel_id: NOVEL_ID, title: "第一卷 风起", order: 1 })
      .run()
    insertRepairChapter(
      "chapter-1",
      "第1章 启程",
      "第一卷 风起\n\n第一章 启程\n\n第一章 启程\n\n清晨出发。",
      1,
      "volume-1",
    )
    insertRepairChapter("chapter-2", "第2章 新名", "第二章\n\n夜宿破庙。", 2)
    insertRepairChapter("chapter-3", "第3章 正文", "第3章 他翻开书。", 3)
    insertRepairChapter("chapter-4", "第99章 其他", "第98章 不应删除。", 4)
  }

  test("默认预览只报告候选与歧义跳过，不写正文或版本", async () => {
    await seedRepairBook()
    const before = getDb(projectDir).select().from(ChapterTable).all()
    const result = await importSplitTools.repair_split_title_blocks.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(result.metadata?.dry_run).toBe(true)
    expect(result.metadata?.candidate_count).toBe(3)
    expect(result.metadata?.skipped_count).toBe(1)
    expect(getDb(projectDir).select().from(ChapterTable).all()).toEqual(before)
    expect(getDb(projectDir).select().from(ChapterVersionTable).all()).toHaveLength(0)
  })

  test("带空白序号与标点的原书章题残留按章名匹配整行移除", async () => {
    await setupAiBook(TEXT_PLAIN)
    insertRepairChapter("chapter-punctuated", "第2章 你好，再见", "第 11 章 你好，再见\n\n正文。", 1)
    const result = await importSplitTools.repair_split_title_blocks.execute(
      { novel_id: NOVEL_ID, confirm: true },
      toolCtx(),
    )
    expect(result.metadata?.candidate_count).toBe(1)
    const row = getDb(projectDir).select().from(ChapterTable).where(eq(ChapterTable.id, "chapter-punctuated")).get()
    expect(row?.content).toBe("正文。")
  })

  test("确认后归档旧正文、更新字数并幂等", async () => {
    await seedRepairBook()
    const result = await importSplitTools.repair_split_title_blocks.execute(
      { novel_id: NOVEL_ID, confirm: true },
      toolCtx(),
    )
    expect(result.metadata?.repaired_count).toBe(3)
    const rows = getDb(projectDir).select().from(ChapterTable).all()
    expect(rows.find((row) => row.id === "chapter-1")?.content).toBe("清晨出发。")
    expect(rows.find((row) => row.id === "chapter-2")?.content).toBe("夜宿破庙。")
    expect(rows.find((row) => row.id === "chapter-3")?.content).toBe("他翻开书。")
    expect(rows.find((row) => row.id === "chapter-4")?.content).toBe("第98章 不应删除。")
    expect(rows.find((row) => row.id === "chapter-1")?.word_count).toBe(countWords("清晨出发。"))
    const versions = getDb(projectDir).select().from(ChapterVersionTable).all()
    expect(versions).toHaveLength(3)
    expect(versions.every((version) => version.created_by === "split-title-repair")).toBe(true)
    expect(versions.find((version) => version.chapter_id === "chapter-1")?.content).toContain("第一章 启程")
    const second = await importSplitTools.repair_split_title_blocks.execute(
      { novel_id: NOVEL_ID, confirm: true },
      toolCtx(),
    )
    expect(second.metadata?.repaired_count).toBe(0)
    expect(getDb(projectDir).select().from(ChapterVersionTable).all()).toHaveLength(3)
    expect(getDb(projectDir).select().from(ChapterTable).all()).toEqual(rows)
  })

  test("修复后重扫标题造成的实体引用", async () => {
    await setupAiBook(TEXT_PLAIN)
    getDb(projectDir)
      .insert(CharacterTable)
      .values({
        id: "character-1",
        novel_id: NOVEL_ID,
        name: "标题角色",
        role: "support",
        description: "",
        status: "active",
      })
      .run()
    insertRepairChapter("chapter-1", "第1章 标题角色", "第一章 标题角色\n\n正文没有角色。", 1)
    const db = getDb(projectDir)
    await scanReferences(db, NOVEL_ID, "chapter", "chapter-1", "content", "第一章 标题角色\n\n正文没有角色。")
    expect(db.select().from(EntityRefTable).all()).toHaveLength(1)
    await importSplitTools.repair_split_title_blocks.execute({ novel_id: NOVEL_ID, confirm: true }, toolCtx())
    expect(db.select().from(EntityRefTable).all()).toHaveLength(0)
  })

  test("事务中版本写入失败时所有章节回滚", async () => {
    await seedRepairBook()
    const before = getDb(projectDir).select().from(ChapterTable).all()
    const db = getDb(projectDir)
    db.$client.exec(
      "CREATE TRIGGER fail_title_repair BEFORE INSERT ON chapter_versions BEGIN SELECT RAISE(ABORT, 'forced title repair failure'); END",
    )
    await expect(
      importSplitTools.repair_split_title_blocks.execute({ novel_id: NOVEL_ID, confirm: true }, toolCtx()),
    ).rejects.toThrow("forced title repair failure")
    expect(getDb(projectDir).select().from(ChapterTable).all()).toEqual(before)
  })

  test("快速拆章书明确拒绝且不修改", async () => {
    await seedRepairBook()
    getDb(projectDir).update(NovelTable).set({ split_mode: "fast" }).run()
    const before = getDb(projectDir).select().from(ChapterTable).all()
    await expectFailure(
      importSplitTools.repair_split_title_blocks.execute({ novel_id: NOVEL_ID, confirm: true }, toolCtx()),
      "param_error",
      "AI 拆章",
    )
    expect(getDb(projectDir).select().from(ChapterTable).all()).toEqual(before)
  })

  test("无原文存档书明确拒绝且不修改", async () => {
    await seedRepairBook()
    getDb(projectDir).delete(NovelArchiveTable).run()
    const before = getDb(projectDir).select().from(ChapterTable).all()
    await expectFailure(
      importSplitTools.repair_split_title_blocks.execute({ novel_id: NOVEL_ID, confirm: true }, toolCtx()),
      "not_found",
      "未找到原文存档",
    )
    expect(getDb(projectDir).select().from(ChapterTable).all()).toEqual(before)
  })
})


function pickCutInRange(windowOutput: string, min: number, max: number, afterNumber = 0): number {
  let best: { n: number; distance: number } | null = null
  for (const line of windowOutput.split("\n")) {
    const match = /^(\d+)\. .*（累计约 (\d+) 字）$/.exec(line)
    if (match === null) continue
    const n = Number(match[1])
    const words = Number(match[3 - 1])
    if (n <= afterNumber || words < min || words > max) continue
    const distance = Math.abs(words - (min + max) / 2)
    if (best === null || distance < best.distance) best = { n, distance }
  }
  if (best === null) throw new Error("窗口内找不到区间切点")
  return best.n
}

describe("ai-split-draft-protocol 新契约", () => {
  test("区间模式超长章跨窗口：章中延续段不占用下一章章题，跨章合并剔除中间标题行", async () => {
    const s = "他说了一句话。"
    const line40 = s.repeat(40)
    const oversize = ["第一章 开始", Array.from({ length: 20 }, () => line40).join("\n"), "第二章 继续", Array.from({ length: 20 }, () => line40).join("\n")].join("\n\n")
    await setupAiBook(oversize, 0, { forceSplitRange: true, minWords: 2000, maxWords: 3000 })

    const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win1.metadata?.boundary_mode).toBe("selectable")
    expect(win1.metadata?.skip_cutter).toBe(false)
    const cut1 = pickCutInRange(win1.output, 2000, 3000)
    const ext1 = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: cut1, segments: [Math.floor(cut1 / 2)] })
    const commit1 = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "开始", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(commit1.metadata?.order).toBe(1)
    expect(commit1.output).toContain("第001章 开始")

    // 第二窗：起点在第一章中部（非标题块），窗口内出现「第二章 继续」但不得作为本章章题来源
    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win2.metadata?.boundary_mode).toBe("selectable")
    expect(win2.output).toContain("第二章 继续")
    expect(win2.output).toContain("当前段起点不在本章标题块")
    const headingMatch = /【章题】(\d+)\. 第二章 继续/.exec(win2.output)
    expect(headingMatch).not.toBeNull()
    const headingSentence = Number(headingMatch?.[1])
    const cut2 = pickCutInRange(win2.output, 2000, 3000, headingSentence)
    const ext2 = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: cut2 })
    expect(ext2.metadata?.title_hint).toBeNull()
    expect(String(ext2.metadata?.chapter_text)).not.toContain("第二章")
    const commit2 = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext2.metadata?.draft_id), title: "夜路续行", content: String(ext2.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(commit2.metadata?.order).toBe(2)
    expect(commit2.output).toContain("第002章 夜路续行")
    const titles = getDb(projectDir).select().from(ChapterTable).orderBy(ChapterTable.order).all().map((row) => row.title)
    expect(titles).toEqual(["第001章 开始", "第002章 夜路续行"])
  })

  test("区间模式超长章跨多窗口（中间窗口无下一章题）：延续段按 AI 拟名与连续序号落章", async () => {
    const s = "他说了一句话。"
    const line40 = s.repeat(40)
    const oversize = ["第一章 开始", Array.from({ length: 50 }, () => line40).join("\n"), "第二章 继续", Array.from({ length: 3 }, () => line40).join("\n")].join("\n\n")
    await setupAiBook(oversize, 0, { forceSplitRange: true, minWords: 2000, maxWords: 3000 })

    const win1 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win1.metadata?.boundary_mode).toBe("selectable")
    const cut1 = pickCutInRange(win1.output, 2000, 3000)
    const ext1 = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: cut1 })
    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext1.metadata?.draft_id), title: "开始", content: String(ext1.metadata?.chapter_text) },
      toolCtx(),
    )

    const win2 = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    expect(win2.metadata?.boundary_mode).toBe("selectable")
    expect(win2.output).not.toContain("第二章 继续")
    expect(win2.output).toContain("当前段起点不在本章标题块")
    const cut2 = pickCutInRange(win2.output, 2000, 3000)
    const ext2 = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: cut2 })
    expect(ext2.metadata?.title_hint).toBeNull()
    const commit2 = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(ext2.metadata?.draft_id), title: "雨夜前行", content: String(ext2.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(commit2.output).toContain("第002章 雨夜前行")
    const titles = getDb(projectDir).select({ title: ChapterTable.title }).from(ChapterTable).orderBy(ChapterTable.order).all()
    expect(titles.map((row) => row.title)).toEqual(["第001章 开始", "第002章 雨夜前行"])
  })

  test("存档文本哈希：原始字节 content_hash 不同不误判（懒回填），外部改档报 archive_modified", async () => {
    await setupAiBook(TEXT_HEADED)
    // setupAiBook 写入的 content_hash 为 "test-hash"（模拟 GBK 原始字节哈希），首次取窗懒回填 archive_text_hash
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const expected = createHash("sha256").update(Buffer.from(TEXT_HEADED, "utf8")).digest("hex")
    const archive = await getNovelArchive(NOVEL_ID, projectDir)
    expect(archive?.content_hash).toBe("test-hash")
    expect(archive?.archive_text_hash).toBe(expected)
    expect(win.metadata?.window_id).toBeTruthy()

    // 外部修改存档文件（即使长度不变）后拒绝组章与落章
    writeFileSync(join(projectDir, ARCHIVE_PATH), TEXT_HEADED.replace("清晨出发", "黄昏出发"), "utf8")
    await expectFailure(
      importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx()),
      "state_conflict",
      "archive_modified",
    )
    await expectFailure(
      extractCurrent({ novel_id: NOVEL_ID, window_id: String(win.metadata?.window_id) }),
      "state_conflict",
      "archive_modified",
    )
  })

  test("跨书消费草稿被拒绝：会话绑定书籍与草稿所属书籍不一致", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const db = getDb(projectDir)
    db.insert(NovelTable).values({ id: "novel-b", title: "另一本书", genre: "都市", created_at: 1, updated_at: 1, split_mode: "ai" }).run()
    await tagNovelSession("ses_book_b", "novel-b", projectDir)

    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 2 })
    const draftId = String(extract.metadata?.draft_id)
    const ctxB = createToolContext(projectDir, { sessionID: "ses_book_b" })
    await expectFailure(
      importSplitTools.import_split_commit.execute(
        { draft_id: draftId, title: "越权", content: String(extract.metadata?.chapter_text) },
        ctxB,
      ),
      "param_error",
      "不属于当前目标书籍",
    )
    // 显式传 novel-b 同样拒绝
    await expectFailure(
      importSplitTools.import_split_commit.execute(
        { novel_id: "novel-b", draft_id: draftId, title: "越权", content: String(extract.metadata?.chapter_text) },
        toolCtx(),
      ),
      "param_error",
      "不属于当前目标书籍",
    )
    expect(db.select().from(ChapterTable).all()).toHaveLength(0)
    expect(db.select().from(NovelSplitDraftTable).all()[0]?.status).toBe("active")
  })

  test("并发消费同一游标：仅一个草稿可推进游标，其余明确过期", async () => {
    await setupAiBook(TEXT_PLAIN, 0, { forceSplitRange: true, minWords: 5, maxWords: 3000 })
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, toolCtx())
    const windowId = String(win.metadata?.window_id)
    const draftA = await extractCurrent({ novel_id: NOVEL_ID, window_id: windowId, end_sentence: 2, segments: [2] })
    const draftB = await extractCurrent({ novel_id: NOVEL_ID, window_id: windowId, end_sentence: 3 })
    expect(draftA.metadata?.draft_id).not.toBe(draftB.metadata?.draft_id)

    await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: String(draftA.metadata?.draft_id), title: "夜访", content: String(draftA.metadata?.chapter_text) },
      toolCtx(),
    )
    await expectFailure(
      importSplitTools.import_split_commit.execute(
        { novel_id: NOVEL_ID, draft_id: String(draftB.metadata?.draft_id), title: "另一刀", content: String(draftB.metadata?.chapter_text) },
        toolCtx(),
      ),
      "gate_blocked",
      "游标已推进",
    )
    const drafts = getDb(projectDir).select().from(NovelSplitDraftTable).all()
    expect(drafts.find((row) => row.id === draftA.metadata?.draft_id)?.status).toBe("consumed")
    expect(drafts.find((row) => row.id === draftB.metadata?.draft_id)?.status).toBe("stale")
    expect(getDb(projectDir).select().from(ChapterTable).all()).toHaveLength(1)
  })

  test("原子落章故障注入：建章后任一步失败整体回滚，草稿仍可重试", async () => {
    await setupAiBook(TEXT_VOLUMED)
    const extract = await extractCurrent({ novel_id: NOVEL_ID })
    const draftId = String(extract.metadata?.draft_id)
    importSplitCommitFault.current = (step) => {
      if (step === "after_chapter") throw Object.assign(new Error("注入建章后故障"), { name: "internal" })
    }
    try {
      await expectFailure(
        importSplitTools.import_split_commit.execute(
          { novel_id: NOVEL_ID, draft_id: draftId, title: "启程", content: String(extract.metadata?.chapter_text) },
          toolCtx(),
        ),
        "internal",
        "注入建章后故障",
      )
    } finally {
      importSplitCommitFault.current = null
    }
    const db = getDb(projectDir)
    expect(db.select().from(ChapterTable).all()).toHaveLength(0)
    expect(db.select().from(VolumeTable).all()).toHaveLength(0)
    expect((await getNovelArchive(NOVEL_ID, projectDir))?.split_cursor).toBe(0)
    expect(db.select().from(NovelSplitDraftTable).all()[0]?.status).toBe("active")

    // 故障解除后原草稿可直接重试成功
    const retry = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: draftId, title: "启程", content: String(extract.metadata?.chapter_text) },
      toolCtx(),
    )
    expect(retry.metadata?.order).toBe(1)
  })

  test("清洗回退写入待补清洗，update_chapter 显式解决需过全闸门，局部修改不清除", async () => {
    const body = Array.from({ length: 160 }, (_, i) => `第${i + 1}句他推开门。`).join("")
    await setupAiBook(body)
    const extract = await extractCurrent({ novel_id: NOVEL_ID, end_sentence: 160 })
    const draftId = String(extract.metadata?.draft_id)
    // 截断提交触发偏差超限回退
    const committed = await importSplitTools.import_split_commit.execute(
      { novel_id: NOVEL_ID, draft_id: draftId, title: "夜访", content: "第1句他推开门。" },
      toolCtx(),
    )
    const chapterId = String(committed.metadata?.chapter_id)
    const db = getDb(projectDir)
    const fallbackRow = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
    expect(fallbackRow?.split_cleaning_pending).toBeTruthy()
    const pending = JSON.parse(String(fallbackRow?.split_cleaning_pending)) as { reason: string; fallback_hash: string }
    expect(pending.reason).toBe("word_deviation")
    expect(pending.fallback_hash).toBe(createHash("sha256").update(String(fallbackRow?.content), "utf8").digest("hex"))

    // 普通局部修改（改标题）不清除待办
    await chapterTools.update_chapter.execute({ chapter_id: chapterId, title: "夜访改" }, toolCtx())
    expect(db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()?.split_cleaning_pending).toBeTruthy()

    // 正文未变化（与回退正文相同）拒绝清除
    await expectFailure(
      chapterTools.update_chapter.execute(
        { chapter_id: chapterId, resolve_split_cleaning: true, content: String(fallbackRow?.content) },
        toolCtx(),
      ),
      "content_rejected",
      "未变化",
    )

    // 偏差仍超限（只剩一句）拒绝清除
    await expectFailure(
      chapterTools.update_chapter.execute(
        { chapter_id: chapterId, resolve_split_cleaning: true, content: "第1句他推开门。" },
        toolCtx(),
      ),
      "content_rejected",
      "偏差",
    )

    // 单段超过 1000 字拒绝清除，且待办保留
    const oneParagraph = body.replace("第1句他推开门", "第1句他推开房门")
    await expectFailure(
      chapterTools.update_chapter.execute(
        { chapter_id: chapterId, resolve_split_cleaning: true, content: oneParagraph },
        toolCtx(),
      ),
      "content_rejected",
      "最长段",
    )
    expect(db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()?.split_cleaning_pending).toBeTruthy()

    // 合格整章补清洗（修正错别字，字数偏差 <10%，开头补写章题自动剥离，单段 <1000）清除待办并保留版本
    const cleaned = "第一章 夜访\n\n" + oneParagraph.replace(/。/g, "。\n\n")
    const resolved = await chapterTools.update_chapter.execute(
      { chapter_id: chapterId, resolve_split_cleaning: true, content: cleaned },
      toolCtx(),
    )
    expect(resolved.metadata?.split_cleaning_resolved).toBe(true)
    expect(resolved.metadata?.archived_version).toBe(1)
    expect(resolved.output).toContain("v1")
    const after = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId)).get()
    expect(after?.split_cleaning_pending).toBeNull()
    expect(after?.title).toBe("夜访改")
    expect(after?.content.startsWith("第1句他推开房门。")).toBe(true)
    expect(after?.content).not.toContain("第一章 夜访")
    expect(db.select().from(ChapterVersionTable).where(eq(ChapterVersionTable.chapter_id, chapterId)).all()).toHaveLength(1)

    // 待补清洗元数据损坏（非合法 JSON）时显式报状态冲突而非抛出未捕获 SyntaxError
    db.update(ChapterTable).set({ split_cleaning_pending: "{broken" }).where(eq(ChapterTable.id, chapterId)).run()
    await expectFailure(
      chapterTools.update_chapter.execute(
        { chapter_id: chapterId, resolve_split_cleaning: true, content: cleaned },
        toolCtx(),
      ),
      "state_conflict",
      "元数据损坏",
    )
  })
})
