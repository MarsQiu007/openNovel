import { test, expect, describe, beforeEach, afterEach } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { countWords } from "@opennovel-ai/schema/schema"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import {
  closeDb,
  getDb,
  NovelTable,
  ChapterTable,
  VolumeTable,
  CharacterTable,
  StyleGuideTable,
  tagNovelSession,
  createChapterReview,
} from "@opennovel-ai/novel-store"
import {
  listNovels,
  createNovel,
  novelDetail,
  listChapters,
  getChapter,
  submitApproval,
  novelForSession,
  bindSession,
  listChapterVersions,
  updateChapterContent,
  rollbackChapter,
  listCharacters,
  getOutlineBundle,
  updateOutline,
  listChapterReviews,
  getStyleGuideEndpoint,
  deleteChapterEndpoint,
  moveChapterEndpoint,
} from "../src/handlers/novel"
import { NovelNotFoundError, NovelValidationError, ChapterNotFoundError } from "@opennovel-ai/protocol/groups/novel"

let tempDir: string
let novelId: string
let chapterId1: string
let chapterId2: string
let characterId: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "novel-server-test-"))
  const db = getDb(tempDir)
  novelId = crypto.randomUUID()
  const now = Date.now()
  db.insert(NovelTable)
    .values({
      id: novelId,
      title: "Test Novel",
      genre: "玄幻",
      synopsis: "A test novel",
      created_at: now,
      updated_at: now,
      status: "draft",
    })
    .run()
  chapterId1 = crypto.randomUUID()
  chapterId2 = crypto.randomUUID()
  db.insert(ChapterTable)
    .values([
      {
        id: chapterId1,
        novel_id: novelId,
        title: "Chapter 1",
        content: "Content of chapter 1",
        word_count: 20,
        status: "draft",
        order: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: chapterId2,
        novel_id: novelId,
        title: "Chapter 2",
        content: "Content of chapter 2",
        word_count: 20,
        status: "draft",
        order: 2,
        created_at: now,
        updated_at: now,
      },
    ])
    .run()
  characterId = crypto.randomUUID()
  db.insert(CharacterTable)
    .values({
      id: characterId,
      novel_id: novelId,
      name: "Hero",
      role: "protagonist",
      description: "The main character",
      created_at: now,
    })
    .run()
})

afterEach(() => {
  closeDb(tempDir)
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows ? SQLite ??????????????????????
  }
})

describe("novel handler - happy path", () => {
  test("create -> list -> detail -> chapters -> chapter -> approve -> final", async () => {
    const created = await Effect.runPromise(
      createNovel(tempDir, { title: "New Novel", genre: "都市", synopsis: "Urban story" }),
    )
    expect(created.title).toBe("New Novel")
    expect(created.genre).toBe("都市")
    expect(created.status).toBe("draft")

    const novels = await Effect.runPromise(listNovels(tempDir))
    expect(novels.length).toBe(2)
    expect(novels.some((n) => n.id === created.id)).toBe(true)

    const detail = await Effect.runPromise(novelDetail(novelId, tempDir))
    expect(detail.id).toBe(novelId)
    expect(detail.title).toBe("Test Novel")
    expect(detail.stats.chapterCount).toBe(2)
    expect(detail.stats.characterCount).toBe(1)
    expect(detail.stats.wordCount).toBe(40)
    expect(detail.styleGuide).toBeDefined()

    const chapters = await Effect.runPromise(listChapters(novelId, tempDir))
    expect(chapters.length).toBe(2)
    expect(chapters[0]!.order).toBe(1)
    expect(chapters[1]!.order).toBe(2)
    const chapterDto = chapters[0]!
    expect("content" in chapterDto).toBe(false)

    const chapterDetail = await Effect.runPromise(getChapter(novelId, chapterId1, tempDir))
    expect(chapterDetail.id).toBe(chapterId1)
    expect(chapterDetail.content).toBe("Content of chapter 1")

    const approved = await Effect.runPromise(submitApproval(novelId, chapterId1, { action: "approve" }, tempDir))
    expect(approved.status).toBe("final")
  })

  test("章节待补清洗摘要映射为 camelCase，损坏 JSON 容错为缺省", async () => {
    const pending = { reason: "word_deviation", raw_word_count: 2500, cleaned_word_count: 1800, fallback_hash: "abc123", created_at: 1700000000000 }
    getDb(tempDir).update(ChapterTable).set({ split_cleaning_pending: JSON.stringify(pending) }).where(eq(ChapterTable.id, chapterId1)).run()
    getDb(tempDir).update(ChapterTable).set({ split_cleaning_pending: "{broken" }).where(eq(ChapterTable.id, chapterId2)).run()

    const chapters = await Effect.runPromise(listChapters(novelId, tempDir))
    expect(chapters.find((c) => c.id === chapterId1)?.splitCleaningPending).toEqual({
      reason: "word_deviation",
      rawWordCount: 2500,
      cleanedWordCount: 1800,
      fallbackHash: "abc123",
      createdAt: 1700000000000,
    })
    expect(chapters.find((c) => c.id === chapterId2)?.splitCleaningPending).toBeUndefined()
    const detail = await Effect.runPromise(getChapter(novelId, chapterId1, tempDir))
    expect(detail.splitCleaningPending?.fallbackHash).toBe("abc123")
  })

  test("reject changes status to rejected", async () => {
    const rejected = await Effect.runPromise(submitApproval(novelId, chapterId2, { action: "reject" }, tempDir))
    expect(rejected.status).toBe("rejected")
  })
})

describe("novel handler - for-session", () => {
  test("tagNovelSession then for-session resolves the novel", async () => {
    const sessionID = crypto.randomUUID()
    await tagNovelSession(sessionID, novelId, tempDir)

    const novel = await Effect.runPromise(novelForSession(sessionID, tempDir))
    expect(novel.id).toBe(novelId)
  })

  test("bind endpoint tags session and returns novel", async () => {
    const sessionID = crypto.randomUUID()
    const novel = await Effect.runPromise(bindSession(novelId, { sessionID }, tempDir))
    expect(novel.id).toBe(novelId)

    const resolved = await Effect.runPromise(novelForSession(sessionID, tempDir))
    expect(resolved.id).toBe(novelId)
  })

  test("unbound session fails with NovelNotFoundError", async () => {
    await expect(Effect.runPromise(novelForSession("nonexistent-session", tempDir))).rejects.toBeInstanceOf(
      NovelNotFoundError,
    )
  })
})

describe("novel handler - 404 errors", () => {
  test("detail with unknown novelID throws NovelNotFoundError", async () => {
    await expect(Effect.runPromise(novelDetail("nonexistent-novel", tempDir))).rejects.toBeInstanceOf(
      NovelNotFoundError,
    )
  })

  test("listChapters with unknown novelID throws NovelNotFoundError", async () => {
    await expect(Effect.runPromise(listChapters("nonexistent-novel", tempDir))).rejects.toBeInstanceOf(
      NovelNotFoundError,
    )
  })

  test("getChapter with unknown chapterID throws ChapterNotFoundError", async () => {
    await expect(Effect.runPromise(getChapter(novelId, "nonexistent-chapter", tempDir))).rejects.toBeInstanceOf(
      ChapterNotFoundError,
    )
  })

  test("getChapter with mismatched novelID throws ChapterNotFoundError", async () => {
    await expect(Effect.runPromise(getChapter("wrong-novel", chapterId1, tempDir))).rejects.toBeInstanceOf(
      ChapterNotFoundError,
    )
  })
})

describe("novel handler - 400 validation", () => {
  test("create with invalid genre throws NovelValidationError", async () => {
    const input = { title: "Bad", genre: "武侠" as "玄幻", synopsis: "S" }
    await expect(Effect.runPromise(createNovel(tempDir, input))).rejects.toBeInstanceOf(NovelValidationError)
  })
})

describe("novel handler - chapter versions", () => {
  test("update-content archives and updates", async () => {
    const updated = await Effect.runPromise(
      updateChapterContent(novelId, chapterId1, { content: "New content here" }, tempDir),
    )
    expect(updated.wordCount).toBe(countWords("New content here"))

    // 落库口径与返回口径一致（网文字数，非 content.length）
    const stored = getDb(tempDir).select().from(ChapterTable).where(eq(ChapterTable.id, chapterId1)).get()
    expect(stored?.word_count).toBe(countWords("New content here"))

    const versions = await Effect.runPromise(listChapterVersions(novelId, chapterId1, tempDir))
    expect(versions.length).toBe(1)
    expect(versions[0]!.content).toBe("Content of chapter 1")
    expect(versions[0]!.version).toBe(1)
  })

  test("rollback restores previous content", async () => {
    await Effect.runPromise(updateChapterContent(novelId, chapterId1, { content: "Version 2" }, tempDir))

    const rolled = await Effect.runPromise(rollbackChapter(novelId, chapterId1, tempDir))
    expect(rolled.wordCount).toBe(20)

    const detail = await Effect.runPromise(getChapter(novelId, chapterId1, tempDir))
    expect(detail.content).toBe("Content of chapter 1")
  })

  test("rollback with no version history throws ChapterNotFoundError", async () => {
    await expect(Effect.runPromise(rollbackChapter(novelId, chapterId1, tempDir))).rejects.toBeInstanceOf(
      ChapterNotFoundError,
    )
  })
})

describe("novel handler - chapter reviews", () => {
  test("lists persisted reviews newest first with parsed dimensions", async () => {
    await createChapterReview(
      chapterId1,
      {
        source: "deterministic",
        overall: "FAIL",
        dimensions: [
          { dimension: "姓名一致性", status: "PASS", detail: "一致" },
          { dimension: "因果链", status: "FAIL", detail: "动机缺失", evidence: "第3段" },
        ],
        summary: "37维确定性检查：FAIL",
        sessionId: "sess-1",
      },
      tempDir,
    )
    await createChapterReview(
      chapterId1,
      {
        source: "auditor",
        overall: "WARN",
        dimensions: [{ dimension: "性格一致", status: "WARN", detail: "轻微波动" }],
        summary: "auditor 深审",
      },
      tempDir,
    )

    const reviews = await Effect.runPromise(listChapterReviews(novelId, chapterId1, tempDir))
    expect(reviews.length).toBe(2)
    expect(reviews[0]!.source).toBe("auditor")
    expect(reviews[0]!.round).toBe(1)
    expect(reviews[1]!.source).toBe("deterministic")
    expect(reviews[1]!.passCount).toBe(1)
    expect(reviews[1]!.failCount).toBe(1)
    expect(reviews[1]!.dimensions).toHaveLength(2)
    expect(reviews[1]!.dimensions[1]!.evidence).toBe("第3段")
    expect(reviews[1]!.sessionId).toBe("sess-1")
  })

  test("content change between reviews opens a new round", async () => {
    await createChapterReview(
      chapterId1,
      {
        source: "deterministic",
        overall: "FAIL",
        dimensions: [],
      },
      tempDir,
    )
    await Effect.runPromise(updateChapterContent(novelId, chapterId1, { content: "Revised content" }, tempDir))
    await createChapterReview(
      chapterId1,
      {
        source: "deterministic",
        overall: "PASS",
        dimensions: [],
      },
      tempDir,
    )

    const reviews = await Effect.runPromise(listChapterReviews(novelId, chapterId1, tempDir))
    expect(reviews.length).toBe(2)
    expect(reviews[0]!.round).toBe(2)
    expect(reviews[1]!.round).toBe(1)
  })

  test("unknown chapter throws ChapterNotFoundError", async () => {
    await expect(Effect.runPromise(listChapterReviews(novelId, "no-such-chapter", tempDir))).rejects.toBeInstanceOf(
      ChapterNotFoundError,
    )
  })

  test("approval with comment persists a human review annotation", async () => {
    await Effect.runPromise(submitApproval(novelId, chapterId1, { action: "reject", comment: "战斗节奏太拖" }, tempDir))
    const reviews = await Effect.runPromise(listChapterReviews(novelId, chapterId1, tempDir))
    expect(reviews.length).toBe(1)
    expect(reviews[0]!.source).toBe("human")
    expect(reviews[0]!.overall).toBe("FAIL")
    expect(reviews[0]!.summary).toBe("战斗节奏太拖")
  })

  test("approval without comment persists an empty-summary human row", async () => {
    await Effect.runPromise(submitApproval(novelId, chapterId1, { action: "approve" }, tempDir))
    const reviews = await Effect.runPromise(listChapterReviews(novelId, chapterId1, tempDir))
    expect(reviews.length).toBe(1)
    expect(reviews[0]!.source).toBe("human")
    expect(reviews[0]!.overall).toBe("PASS")
    expect(reviews[0]!.summary).toBe("")
  })
})

describe("novel handler - characters", () => {
  test("list characters", async () => {
    const chars = await Effect.runPromise(listCharacters(novelId, tempDir))
    expect(chars.length).toBe(1)
    expect(chars[0]!.name).toBe("Hero")
    expect(chars[0]!.role).toBe("protagonist")
  })
})

describe("novel handler - outline", () => {
  test("outline returns empty bundle when dir missing", async () => {
    const bundle = await Effect.runPromise(getOutlineBundle(novelId, tempDir))
    expect(bundle.master).toBe("")
    expect(bundle.volumes.length).toBe(0)
    expect(bundle.chapters.length).toBe(0)
  })

  test("outline imports legacy master and volume files into database", async () => {
    const outlinesDir = join(tempDir, ".novel", "outlines")
    mkdirSync(outlinesDir, { recursive: true })
    writeFileSync(join(outlinesDir, "master-outline.md"), "# Master Outline")
    writeFileSync(join(outlinesDir, "volume-1.md"), "# Volume 1")



    const db = getDb(tempDir)
    db.insert(VolumeTable).values({ id: crypto.randomUUID(), novel_id: novelId, title: "第一卷", summary: "", order: 1, created_at: 1 }).run()

    const bundle = await Effect.runPromise(getOutlineBundle(novelId, tempDir))
    expect(bundle.master).toBe("# Master Outline")
    expect(bundle.volumes.length).toBe(1)
    expect(bundle.volumes[0]!.volumeId).toBe("1")
    expect(bundle.volumes[0]!.markdown).toBe("# Volume 1")


  })

  test("outline falls back to plugin-written master-outline.md when master.md missing", async () => {
    const outlinesDir = join(tempDir, ".novel", "outlines")
    mkdirSync(outlinesDir, { recursive: true })
    writeFileSync(join(outlinesDir, "master-outline.md"), "# 总纲（插件生成）")

    const bundle = await Effect.runPromise(getOutlineBundle(novelId, tempDir))
    expect(bundle.master).toBe("# 总纲（插件生成）")
  })

  test("outline prefers database chapters and still returns them without files", async () => {
    const db = getDb(tempDir)
    const outline = "# Database Chapter"
    db.update(ChapterTable).set({ outline }).where(eq(ChapterTable.id, chapterId1)).run()

    const bundle = await Effect.runPromise(getOutlineBundle(novelId, tempDir))
    expect(bundle.chapters).toEqual([{ chapterId: "1", markdown: outline }])
  })

  test("outline imports legacy chapter files when database is empty", async () => {
    const outlinesDir = join(tempDir, ".novel", "outlines")
    mkdirSync(outlinesDir, { recursive: true })
    writeFileSync(join(outlinesDir, "chapter-2.md"), "# Legacy Chapter 2")

    const bundle = await Effect.runPromise(getOutlineBundle(novelId, tempDir))
    expect(bundle.chapters).toEqual([{ chapterId: "2", markdown: "# Legacy Chapter 2" }])

    const db = getDb(tempDir)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId2)).get()
    expect(chapter?.outline).toBe("# Legacy Chapter 2")
  })

  test("updating a chapter outline writes database only", async () => {
    const markdown = "# UI Edited Chapter"
    const bundle = await Effect.runPromise(
      updateOutline(novelId, { section: "chapter", id: "1", markdown }, tempDir),
    )
    expect(bundle.chapters).toEqual([{ chapterId: "1", markdown }])

    const db = getDb(tempDir)
    const chapter = db.select().from(ChapterTable).where(eq(ChapterTable.id, chapterId1)).get()
    expect(chapter?.outline).toBe(markdown)
  })

  test("outline prefers database master_outline over legacy files", async () => {
    const outlinesDir = join(tempDir, ".novel", "outlines")
    mkdirSync(outlinesDir, { recursive: true })
    writeFileSync(join(outlinesDir, "master-outline.md"), "# 插件生成版")

    const db = getDb(tempDir)
    db.update(NovelTable).set({ master_outline: "# 数据库版" }).where(eq(NovelTable.id, novelId)).run()

    const bundle = await Effect.runPromise(getOutlineBundle(novelId, tempDir))
    expect(bundle.master).toBe("# 数据库版")
  })
})


describe("novel handler - style guide 归一化", () => {
  test("novelDetail 将历史嵌套与数组 rules 读取为扁平映射", async () => {
    const db = getDb(tempDir)
    db.insert(StyleGuideTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        rules: {
          异能体系: { 等级严格: "三级" },
          禁用手法: ["总结式收尾"],
        },
        tone: "冷峻",
        pov: "第三人称",
        tense: "过去时",
      })
      .run()

    const detail = await Effect.runPromise(novelDetail(novelId, tempDir))
    expect(detail.styleGuide.rules).toEqual({
      "异能体系.等级严格": "三级",
      "禁用手法.0": "总结式收尾",
    })
    expect(detail.styleGuide.tone).toBe("冷峻")
    expect(detail.styleGuide.pov).toBe("第三人称")
    expect(detail.styleGuide.tense).toBe("过去时")
  })

  test("getStyleGuideEndpoint 容忍双重编码的历史 JSON 字符串 rules", async () => {
    const db = getDb(tempDir)
    db.insert(StyleGuideTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        rules: JSON.stringify({ 异能体系: { 等级严格: "三级" } }),
        tone: "",
        pov: "",
        tense: "",
      })
      .run()

    const styleGuide = await Effect.runPromise(getStyleGuideEndpoint(novelId, tempDir))
    expect(styleGuide.rules).toEqual({ "异能体系.等级严格": "三级" })
  })
})

describe("novel handler - delete chapter sequence（chapter-sequence-guard · tasks 2.2）", () => {
  test("接口删除中间章：序号连续补位，与工具删除路径行为一致", async () => {
    const chapterId3 = crypto.randomUUID()
    const now = Date.now()
    getDb(tempDir)
      .insert(ChapterTable)
      .values({ id: chapterId3, novel_id: novelId, title: "Chapter 3", content: "", word_count: 0, status: "draft", order: 3, created_at: now, updated_at: now })
      .run()

    const result = await Effect.runPromise(deleteChapterEndpoint(novelId, chapterId1, tempDir))
    expect(result).toEqual({ deleted: true })

    const chapters = await Effect.runPromise(listChapters(novelId, tempDir))
    expect(chapters.map((c) => c.order).sort((a, b) => a - b)).toEqual([1, 2])
    expect(chapters.find((c) => c.id === chapterId2)!.order).toBe(1)
    expect(chapters.find((c) => c.id === chapterId3)!.order).toBe(2)
  })

  test("接口删除跨书章节报 ChapterNotFoundError", async () => {
    await expect(
      Effect.runPromise(deleteChapterEndpoint("nonexistent-novel", chapterId1, tempDir)),
    ).rejects.toBeInstanceOf(ChapterNotFoundError)
  })
})

describe("novel handler - move chapter sequence（chapter-sequence-guard · tasks 3.2）", () => {
  test("接口移卷到空卷：落前一卷末位 + 1（摘出后口径），原位置补位全书连续", async () => {
    const db = getDb(tempDir)
    const volumeA = crypto.randomUUID()
    const volumeB = crypto.randomUUID()
    db.insert(VolumeTable)
      .values({ id: volumeA, novel_id: novelId, title: "第一卷", order: 1, created_at: 1 })
      .run()
    db.insert(VolumeTable)
      .values({ id: volumeB, novel_id: novelId, title: "第二卷", order: 2, created_at: 1 })
      .run()
    db.update(ChapterTable).set({ volume_id: volumeA }).where(eq(ChapterTable.novel_id, novelId)).run()

    // 两章书把第 1 章移到空卷二：摘出后卷一末位为 1（第 2 章补位），落点 2
    const moved = await Effect.runPromise(
      moveChapterEndpoint(novelId, chapterId1, { action: "to-volume", volumeId: volumeB }, tempDir),
    )
    expect(moved.order).toBe(2)
    expect(moved.volumeId).toBe(volumeB)

    const chapters = await Effect.runPromise(listChapters(novelId, tempDir))
    expect(chapters.map((c) => c.order).sort((a, b) => a - b)).toEqual([1, 2])
    expect(chapters.find((c) => c.id === chapterId2)!.order).toBe(1)
  })

  test("接口同卷上移到组界为 no-op，序号不变", async () => {
    const moved = await Effect.runPromise(moveChapterEndpoint(novelId, chapterId1, { action: "up" }, tempDir))
    expect(moved.order).toBe(1)
    const chapters = await Effect.runPromise(listChapters(novelId, tempDir))
    expect(chapters.map((c) => c.order).sort((a, b) => a - b)).toEqual([1, 2])
  })

  test("接口移卷跨书章节报 ChapterNotFoundError", async () => {
    await expect(
      Effect.runPromise(moveChapterEndpoint("nonexistent-novel", chapterId1, { action: "up" }, tempDir)),
    ).rejects.toBeInstanceOf(ChapterNotFoundError)
  })
})
