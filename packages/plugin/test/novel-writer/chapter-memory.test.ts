import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import { countWords } from "@opennovel-ai/schema/schema"
import {
  ChapterSummaryTable,
  ChapterTable,
  CharacterStateTable,
  CharacterTable,
  closeDb,
  getDb,
  NovelArchiveTable,
  NovelTable,
  StorySpineEntryTable,
} from "../../src/novel-writer/session-store.js"
import { normalizeChapterMemory } from "../../src/novel-writer/chapter-memory.js"
import { parseCleanerOutput } from "../../src/novel-writer/cleaner-contract.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { rebuildChapterDerivedData } from "../../src/novel-writer/chapter-rebuild.js"
import { createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL_ID = "novel-memory"
const ARCHIVE_PATH = ".opennovel/sources/" + NOVEL_ID + ".txt"
const TEXT = ["第一章 夜访", "陆沉推开门。屋内一片漆黑。", "「谁？」他低声问。没有人回答。"].join("\n\n")

let projectDir: string

beforeEach(() => {
  projectDir = join(tmpdir(), "chapter-memory-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  const db = getDb(projectDir)
  db.insert(NovelTable)
    .values({ id: NOVEL_ID, title: "派生记忆测试", genre: "悬疑", split_mode: "ai", created_at: 1, updated_at: 1 })
    .run()
  mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
  writeFileSync(join(projectDir, ARCHIVE_PATH), TEXT, "utf8")
  db.insert(NovelArchiveTable)
    .values({
      id: "archive-memory",
      novel_id: NOVEL_ID,
      content_hash: "hash",
      encoding: "utf-8",
      word_count: countWords(TEXT),
      file_path: ARCHIVE_PATH,
      split_cursor: 0,
      force_split_range: 0,
      created_at: 1,
      updated_at: 1,
    })
    .run()
  db.insert(CharacterTable)
    .values({ id: "char-lu", novel_id: NOVEL_ID, name: "陆沉", role: "主角", description: "冷静的调查者" })
    .run()
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件句柄延迟释放
  }
})

const memoryPayload = {
  summary: "陆沉深夜进入黑屋，发现屋内空无一人。",
  key_events: ["陆沉推门进入黑屋", "低声喝问无人应答"],
  char_changes: ["陆沉：从平静转为警惕"],
  spine: [{ content: "陆沉夜探黑屋", kind: "main" }],
  character_states: [{ name: "陆沉", location: "黑屋门口", mood: "警惕", summary: "喝问无人应答", active: true }],
  profile_clues: [
    { name: "陆沉", speech: "短句，低声", quote: "「谁？」他低声问。" },
    { name: "陆沉", quote: "这句台词不在原文里" },
  ],
  style_clues: ["短句推进，环境留白"],
}

describe("normalizeChapterMemory", () => {
  test("摘要为空返回 null；不可追溯台词置空；超长列表裁剪", () => {
    expect(normalizeChapterMemory({ summary: "  " }, TEXT)).toBeNull()
    expect(normalizeChapterMemory("bad", TEXT)).toBeNull()
    const normalized = normalizeChapterMemory(
      { ...memoryPayload, key_events: Array.from({ length: 10 }, (_, i) => `事件${i}`) },
      TEXT,
    )
    expect(normalized?.key_events).toHaveLength(6)
    expect(normalized?.profile_clues[0]?.quote).toBe("「谁？」他低声问。")
    expect(normalized?.profile_clues[1]?.quote).toBe("")
  })

  test("缺省主轴时由摘要兜底生成一条 chapter 条目", () => {
    const normalized = normalizeChapterMemory({ summary: "只有摘要" }, TEXT)
    expect(normalized?.spine).toEqual([{ content: "只有摘要", kind: "chapter" }])
  })

  test("parseCleanerOutput 对非法 chapter_memory 降级为 null 而不抛错", () => {
    const output = parseCleanerOutput(
      JSON.stringify({
        fixed_text: "陆沉推开门。屋内一片漆黑。",
        fixes: [],
        settings: [],
        techniques: [],
        chapter_memory: { summary: "" },
      }),
      { rawWordCount: countWords("陆沉推开门。屋内一片漆黑。"), chapterText: "陆沉推开门。屋内一片漆黑。", mode: "full" },
    )
    expect(output.chapterMemory).toBeNull()
  })
})

describe("导入落章与整理落库派生记忆", () => {
  test("import_split_commit 同事务写入摘要、主轴、角色状态与线索，精确重试不重复", async () => {
    const ctx = createToolContext(projectDir)
    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
    const winMeta = win.metadata as Record<string, unknown>
    expect(win.metadata?.skip_cutter).toBe(true)
    const extracted = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String(winMeta.window_id), end_sentence: 2, segments: [2] },
      ctx,
    )
    const draftId = String((extracted.metadata as Record<string, unknown>).draft_id)
    const content = "陆沉推开门。屋内一片漆黑。\n\n「谁？」他低声问。没有人回答。"
    const args = { novel_id: NOVEL_ID, draft_id: draftId, title: "夜访", content, chapter_memory: memoryPayload }

    const committed = await importSplitTools.import_split_commit.execute(args, ctx)
    expect((committed.metadata as Record<string, unknown>).memory_saved).toBe(true)
    await importSplitTools.import_split_commit.execute(args, ctx)

    const db = getDb(projectDir)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).get()
    expect(chapter).toBeDefined()
    const summaries = db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, chapter!.id)).all()
    expect(summaries).toHaveLength(1)
    expect(summaries[0].source_fingerprint).not.toBeNull()
    expect(JSON.parse(summaries[0].baseline_clues ?? "{}").style_clues).toEqual(["短句推进，环境留白"])

    const spine = db.select().from(StorySpineEntryTable).where(eq(StorySpineEntryTable.chapter_id, chapter!.id)).all()
    expect(spine).toHaveLength(1)
    expect(spine[0].kind).toBe("main")

    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, chapter!.id)).all()
    expect(states).toHaveLength(1)
    expect(states[0].character_id).toBe("char-lu")
    expect(states[0].location).toBe("黑屋门口")
  })

  test("save_chapter_memory 为既有章节幂等写入派生记忆", async () => {
    const db = getDb(projectDir)
    db.insert(ChapterTable)
      .values({ id: "ch-fast", novel_id: NOVEL_ID, title: "第1章 夜访", order: 1, content: TEXT, word_count: countWords(TEXT) })
      .run()
    const ctx = createToolContext(projectDir)
    await importSplitTools.save_chapter_memory.execute({ novel_id: NOVEL_ID, chapter_id: "ch-fast", memory: memoryPayload }, ctx)
    await importSplitTools.save_chapter_memory.execute({ novel_id: NOVEL_ID, chapter_id: "ch-fast", memory: memoryPayload }, ctx)

    expect(db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, "ch-fast")).all()).toHaveLength(1)
    expect(db.select().from(StorySpineEntryTable).where(eq(StorySpineEntryTable.chapter_id, "ch-fast")).all()).toHaveLength(1)
    expect(db.select().from(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, "ch-fast")).all()).toHaveLength(1)
    const spineCache = db.select({ story_spine: NovelTable.story_spine }).from(NovelTable).where(eq(NovelTable.id, NOVEL_ID)).get()
    expect(spineCache?.story_spine).toBe("第1章：陆沉深夜进入黑屋，发现屋内空无一人。\n")
  })

  test("story_spine 渲染缓存：保留手写前缀、同章幂等替换、乱序补写按章号归位", async () => {
    const db = getDb(projectDir)
    db.update(NovelTable).set({ story_spine: "整体主线：寻找失踪的师父\n第3章：旧第三版\n" }).where(eq(NovelTable.id, NOVEL_ID)).run()
    db.insert(ChapterTable).values([
      { id: "ch-o1", novel_id: NOVEL_ID, title: "第1章", order: 1, content: TEXT, word_count: 20 },
      { id: "ch-o3", novel_id: NOVEL_ID, title: "第3章", order: 3, content: TEXT, word_count: 20 },
    ]).run()
    const ctx = createToolContext(projectDir)
    const memory = { summary: "陆沉夜探黑屋", spine: [{ content: "夜探黑屋", kind: "main" }] }

    await importSplitTools.save_chapter_memory.execute({ novel_id: NOVEL_ID, chapter_id: "ch-o3", memory }, ctx)
    await importSplitTools.save_chapter_memory.execute({ novel_id: NOVEL_ID, chapter_id: "ch-o1", memory }, ctx)
    await importSplitTools.save_chapter_memory.execute({ novel_id: NOVEL_ID, chapter_id: "ch-o3", memory: { ...memory, summary: "陆沉重回黑屋" } }, ctx)

    const cached = db.select({ story_spine: NovelTable.story_spine }).from(NovelTable).where(eq(NovelTable.id, NOVEL_ID)).get()?.story_spine
    expect(cached).toBe("整体主线：寻找失踪的师父\n第1章：陆沉夜探黑屋\n第3章：陆沉重回黑屋\n")
  })

  test("rebuildChapterDerivedData 同步补齐角色状态与档案线索", async () => {
    const db = getDb(projectDir)
    db.insert(ChapterTable)
      .values({ id: "ch-rebuild", novel_id: NOVEL_ID, title: "第1章 夜访", order: 1, content: TEXT, word_count: countWords(TEXT) })
      .run()
    await rebuildChapterDerivedData(db, NOVEL_ID, "ch-rebuild", "fp-1", async () =>
      JSON.stringify({ ...memoryPayload, spine: [{ content: "夜探黑屋", kind: "plot" }] }),
    )
    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, "ch-rebuild")).all()
    expect(states).toHaveLength(1)
    const summary = db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, "ch-rebuild")).get()
    expect(summary?.source_fingerprint).toBe("fp-1")
    const clues = JSON.parse(summary?.baseline_clues ?? "{}")
    expect(clues.profile_clues[0].speech).toBe("短句，低声")
    const spine = db.select().from(StorySpineEntryTable).where(eq(StorySpineEntryTable.chapter_id, "ch-rebuild")).all()
    expect(spine[0].kind).toBe("subplot")
  })
})
