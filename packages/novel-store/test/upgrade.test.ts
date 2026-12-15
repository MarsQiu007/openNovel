import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { eq, isNull } from "drizzle-orm"
import {
  closeDb,
  getDb,
  createChapter,
  NovelTable,
  ChapterTable,
  ChapterSummaryTable,
  CharacterTable,
  EntityRefTable,
  ManualEditSyncQueueTable,
  SegmentSummaryTable,
  StorySpineEntryTable,
  StyleGuideTable,
  TechniqueTable,
  computeFingerprint,
} from "../src/index.js"
import {
  UPGRADE_TASKS,
  listPendingUpgradeTasks,
  estimateUpgradeCost,
  runDeterministicUpgrade,
  getUpgradeGate,
  setUpgradeGate,
} from "../src/upgrade.js"

let projectDir: string

beforeEach(() => {
  projectDir = join(tmpdir(), `derived-upgrade-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 下 DB 文件可能短暂占用
  }
})

async function seedNovel(storySpine?: string) {
  const db = getDb(projectDir)
  const novelId = crypto.randomUUID()
  const now = Date.now()
  db.insert(NovelTable)
    .values({
      id: novelId,
      title: "测试小说",
      genre: "玄幻",
      synopsis: "",
      master_outline: "",
      status: "draft",
      story_spine: storySpine ?? null,
      created_at: now,
      updated_at: now,
    })
    .run()
  return novelId
}

describe("升级任务注册表", () => {
  test("新书无摘要缺指纹任务，仅引用扫描任务（零行且存在章节）", async () => {
    const novelId = await seedNovel()
    await createChapter(novelId, "第一章", 1, null, projectDir)
    const db = getDb(projectDir)
    const pending = await listPendingUpgradeTasks(db, novelId)
    expect(pending.map((t) => t.id)).toEqual(["content-fingerprints", "entity-refs"])
  })

  test("缺指纹章节触发指纹基准与摘要重建任务", async () => {
    const novelId = await seedNovel()
    const ch1 = await createChapter(novelId, "第一章", 1, null, projectDir)
    const db = getDb(projectDir)
    db.insert(ChapterSummaryTable)
      .values({
        id: crypto.randomUUID(),
        chapter_id: ch1.id,
        summary: "旧摘要",
        key_events: "[]",
        char_changes: "[]",
        source_fingerprint: null,
      })
      .run()
    const pending = await listPendingUpgradeTasks(db, novelId)
    const ids = pending.map((t) => t.id)
    expect(ids).toContain("content-fingerprints")
    expect(ids).toContain("chapter-summaries")
  })

  test("章节摘要任务不跨书籍泄漏", async () => {
    const novelWithStaleSummary = await seedNovel()
    const staleChapter = await createChapter(novelWithStaleSummary, "旧书章节", 1, null, projectDir)
    const newNovel = await seedNovel()
    const db = getDb(projectDir)
    db.insert(ChapterSummaryTable)
      .values({
        id: crypto.randomUUID(),
        chapter_id: staleChapter.id,
        summary: "旧摘要",
        key_events: "[]",
        char_changes: "[]",
        source_fingerprint: null,
      })
      .run()

    const pending = await listPendingUpgradeTasks(db, newNovel)
    expect(pending.map((task) => task.id)).not.toContain("chapter-summaries")

    const cost = await estimateUpgradeCost(db, newNovel)
    expect(cost.aiChapters).toBe(0)
  })

  test("legacy 主轴文本激活转换任务，结构化条目已存在则不触发", async () => {
    const novelId = await seedNovel("第一段主轴\n\n第二段主轴")
    const db = getDb(projectDir)
    const pending = await listPendingUpgradeTasks(db, novelId)
    expect(pending.map((t) => t.id)).toContain("legacy-spine-entries")

    // 已有结构化条目时不再触发
    db.insert(StorySpineEntryTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        content: "已有条目",
        status: "synced",
        source_fingerprint: "fp",
        created_at: Date.now(),
        updated_at: Date.now(),
      })
      .run()
    const pending2 = await listPendingUpgradeTasks(db, novelId)
    expect(pending2.map((t) => t.id)).not.toContain("legacy-spine-entries")
  })

  test("注册表任务都有版本标识与合法种类", () => {
    for (const task of UPGRADE_TASKS) {
      expect(task.version.length).toBeGreaterThan(0)
      expect(["deterministic", "ai"]).toContain(task.kind)
    }
  })
})

describe("升级成本预估", () => {
  test("确定性项数与 AI 章数按缺指纹数据计算", async () => {
    const novelId = await seedNovel()
    const ch1 = await createChapter(novelId, "第一章", 1, null, projectDir)
    const ch2 = await createChapter(novelId, "第二章", 2, null, projectDir)
    const db = getDb(projectDir)
    for (const ch of [ch1, ch2]) {
      db.insert(ChapterSummaryTable)
        .values({
          id: crypto.randomUUID(),
          chapter_id: ch.id,
          summary: "旧摘要",
          key_events: "[]",
          char_changes: "[]",
          source_fingerprint: null,
        })
        .run()
    }
    const cost = await estimateUpgradeCost(db, novelId)
    expect(cost.deterministicTasks).toBeGreaterThanOrEqual(2)
    expect(cost.aiChapters).toBe(2)
  })
})

describe("Phase 1 确定性回填", () => {
  test("指纹基准 / 引用扫描 / legacy 主轴转换全部落库且幂等", async () => {
    const novelId = await seedNovel("主角抵达王都\n\n与公爵密谈")
    const db = getDb(projectDir)
    db.insert(CharacterTable)
      .values({ id: crypto.randomUUID(), novel_id: novelId, name: "林玄", role: "主角" })
      .run()
    const ch = await createChapter(novelId, "第一章", 1, null, projectDir)
    db.update(ChapterTable).set({ content: "林玄走出城门，遥望王都。" }).where(eq(ChapterTable.id, ch.id)).run()

    const result = await runDeterministicUpgrade(db, novelId)
    expect(result.fingerprints).toBe(1)
    expect(result.refs).toBe(1)
    expect(result.spineEntries).toBe(2)

    const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, novelId)).all()
    expect(chapters[0].content_fingerprint).toBe(computeFingerprint("林玄走出城门，遥望王都。"))

    const refs = db.select().from(EntityRefTable).where(eq(EntityRefTable.novel_id, novelId)).all()
    expect(refs).toHaveLength(1)
    expect(refs[0].source_fingerprint).not.toBeNull()

    const spine = db.select().from(StorySpineEntryTable).where(eq(StorySpineEntryTable.novel_id, novelId)).all()
    expect(spine).toHaveLength(2)
    expect(spine.every((e) => e.status === "legacy")).toBe(true)

    // 第二次执行全部幂等跳过
    const again = await runDeterministicUpgrade(db, novelId)
    expect(again.fingerprints).toBe(0)
    expect(again.refs).toBe(1) // 重扫覆盖，行数稳定
    expect(again.spineEntries).toBe(0)
  })

  test("段摘要按 20 章窗口重建并写入指纹", async () => {
    const novelId = await seedNovel()
    for (let i = 1; i <= 21; i++) {
      await createChapter(novelId, `第${i}章`, i, null, projectDir)
    }
    const db = getDb(projectDir)
    const result = await runDeterministicUpgrade(db, novelId)
    expect(result.segments).toBe(1) // 第1-20章段关闭，第21章段进行中
    const segments = db
      .select()
      .from(SegmentSummaryTable)
      .where(eq(SegmentSummaryTable.novel_id, novelId))
      .all()
    expect(segments).toHaveLength(1)
    expect(segments[0].source_fingerprint).not.toBeNull()
    expect(segments[0].summary).toContain("第1-20章")
  })

  test("第 3 步实体引用失败整体回滚：第 1 步指纹与第 2 步段摘要不留存", async () => {
    const novelId = await seedNovel()
    for (let i = 1; i <= 21; i++) {
      await createChapter(novelId, `第${i}章`, i, null, projectDir)
    }
    const db = getDb(projectDir)
    // 注入第 3 步失败：实体引用表缺失，scanEntityReferencesTx 的首条 delete 即抛错
    db.run("DROP TABLE entity_refs")

    await expect(runDeterministicUpgrade(db, novelId)).rejects.toThrow()

    // 第 1 步指纹基准已回滚
    const chapters = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, novelId)).all()
    expect(chapters.every((c) => c.content_fingerprint === null)).toBe(true)
    // 第 2 步段摘要已回滚
    const segments = db.select().from(SegmentSummaryTable).where(eq(SegmentSummaryTable.novel_id, novelId)).all()
    expect(segments).toHaveLength(0)
  })
})

describe("升级消费闸门", () => {
  test("默认 open，切换 paused 后读取 persisted 状态", async () => {
    const novelId = await seedNovel()
    const db = getDb(projectDir)
    expect(await getUpgradeGate(db, novelId)).toBe("open")
    await setUpgradeGate(db, novelId, "paused")
    expect(await getUpgradeGate(db, novelId)).toBe("paused")
    await setUpgradeGate(db, novelId, "open")
    expect(await getUpgradeGate(db, novelId)).toBe("open")
  })
})

describe("队列 source 列迁移", () => {
  test("旧库打开后 source 列存在且默认 manual", () => {
    // 手工模拟旧库：无 source 列的队列表
    const raw = getDb(projectDir)
    raw.run("DROP TABLE IF EXISTS manual_edit_sync_queue")
    raw.run(
      "CREATE TABLE manual_edit_sync_queue (id text PRIMARY KEY, novel_id text NOT NULL, entity text NOT NULL, entity_id text, field text NOT NULL DEFAULT '', category text NOT NULL DEFAULT 'creative_fact', status text NOT NULL DEFAULT 'pending', source_fingerprint text, failure_reason text, created_at integer NOT NULL, updated_at integer NOT NULL)",
    )
    closeDb(projectDir)
    // 重新打开触发迁移
    const db = getDb(projectDir)
    const cols = db.all("PRAGMA table_info(manual_edit_sync_queue)") as Array<{ name: string; dflt_value: unknown }>
    const sourceCol = cols.find((c) => c.name === "source")
    expect(sourceCol).toBeDefined()
    expect(sourceCol!.dflt_value).toBe("'manual'")
  })
})

describe("升级队列作用域清理", () => {
  test("打开数据库时删除跨书错绑的 upgrade 任务", async () => {
    const oldNovelId = await seedNovel()
    const oldChapter = await createChapter(oldNovelId, "旧书章节", 1, null, projectDir)
    const newNovelId = await seedNovel()
    const db = getDb(projectDir)
    const now = Date.now()
    db.insert(ManualEditSyncQueueTable).values([
      {
        id: "invalid-upgrade-entry",
        novel_id: newNovelId,
        entity: "chapter",
        entity_id: oldChapter.id,
        field: "content",
        category: "creative_fact",
        status: "failed",
        source_fingerprint: "old-fingerprint",
        failure_reason: "Chapter not found",
        source: "upgrade",
        created_at: now,
        updated_at: now,
      },
      {
        id: "valid-upgrade-entry",
        novel_id: oldNovelId,
        entity: "chapter",
        entity_id: oldChapter.id,
        field: "content",
        category: "creative_fact",
        status: "pending",
        source_fingerprint: "old-fingerprint",
        failure_reason: null,
        source: "upgrade",
        created_at: now,
        updated_at: now,
      },
    ]).run()

    closeDb(projectDir)
    const reopenedDb = getDb(projectDir)
    expect(
      reopenedDb.select().from(ManualEditSyncQueueTable).where(eq(ManualEditSyncQueueTable.id, "invalid-upgrade-entry")).get(),
    ).toBeUndefined()
    expect(
      reopenedDb.select().from(ManualEditSyncQueueTable).where(eq(ManualEditSyncQueueTable.id, "valid-upgrade-entry")).get(),
    ).toBeDefined()
  })
})

describe("诚实性约束", () => {
  test("确定性回填不伪造章节摘要指纹", async () => {
    const novelId = await seedNovel()
    const ch = await createChapter(novelId, "第一章", 1, null, projectDir)
    const db = getDb(projectDir)
    db.insert(ChapterSummaryTable)
      .values({
        id: crypto.randomUUID(),
        chapter_id: ch.id,
        summary: "旧摘要",
        key_events: "[]",
        char_changes: "[]",
        source_fingerprint: null,
      })
      .run()
    await runDeterministicUpgrade(db, novelId)
    // Phase 1 不得把未重建的摘要标记为已同步
    const stale = db
      .select({ id: ChapterSummaryTable.id })
      .from(ChapterSummaryTable)
      .where(isNull(ChapterSummaryTable.source_fingerprint))
      .all()
    expect(stale).toHaveLength(1)
  })
})

describe("续写基线升级检出与迁移（import-continuation-consistency）", () => {
  test("旧库缺列经迁移自动补齐且保留既有数据", async () => {
    const novelId = await seedNovel()
    const db = getDb(projectDir)
    db.insert(StyleGuideTable).values({ id: crypto.randomUUID(), novel_id: novelId, tone: "冷峻" }).run()
    // 模拟旧库缺列后重开连接执行迁移
    const { closeDb: close, getDb: open } = await import("../src/index.js")
    const sqlite = db.$client
    sqlite.exec("ALTER TABLE style_guide DROP COLUMN anchors")
    sqlite.exec("ALTER TABLE novels DROP COLUMN continuation_baseline_at")
    close(projectDir)
    const reopened = open(projectDir)
    const style = reopened.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, novelId)).get()
    expect(style?.tone).toBe("冷峻")
    expect(style?.anchors).toBeNull()
    const novel = reopened.select().from(NovelTable).where(eq(NovelTable.id, novelId)).get()
    expect(novel?.continuation_baseline_at).toBeNull()
  })

  test("零摘要非空正文章节检出摘要重建与续写基线，空占位章不检出", async () => {
    const novelId = await seedNovel()
    await createChapter(novelId, "空占位章", 1, null, projectDir)
    const ch2 = await createChapter(novelId, "正文第二章", 2, null, projectDir)
    const db = getDb(projectDir)
    db.update(ChapterTable).set({ content: "主角推门而入，屋内灯火已熄。" }).where(eq(ChapterTable.id, ch2.id)).run()

    const pending = await listPendingUpgradeTasks(db, novelId)
    const ids = pending.map((task) => task.id)
    expect(ids).toContain("chapter-summaries")
    expect(ids).toContain("continuation-baseline")
    expect(ids).not.toContain("technique-scope-rescue")

    const cost = await estimateUpgradeCost(db, novelId)
    expect(cost.aiChapters).toBe(1)
    expect(cost.aiBaselineCalls).toBe(1)
    expect(cost.aiTechniqueBatches).toBe(0)

    // 基线完成后不再触发
    db.update(NovelTable).set({ continuation_baseline_at: Date.now() }).where(eq(NovelTable.id, novelId)).run()
    const after = await listPendingUpgradeTasks(db, novelId)
    expect(after.map((task) => task.id)).not.toContain("continuation-baseline")
  })

  test("未重判 adult 技法按批计入成本，重判后不重复触发", async () => {
    const novelId = await seedNovel()
    const db = getDb(projectDir)
    const now = Date.now()
    for (let i = 0; i < 11; i++) {
      db.insert(TechniqueTable)
        .values({
          id: crypto.randomUUID(),
          novel_id: novelId,
          name: `技法${i}`,
          principle: "原理",
          instruction: "指令",
          level: "paragraph",
          scope: i < 10 ? "adult" : "general",
          created_at: now,
          updated_at: now,
        })
        .run()
    }
    const cost = await estimateUpgradeCost(db, novelId)
    expect(cost.aiTechniqueBatches).toBe(1)
    expect((await listPendingUpgradeTasks(db, novelId)).map((task) => task.id)).toContain("technique-scope-rescue")

    db.update(TechniqueTable)
      .set({ scope_reviewed_at: now })
      .where(eq(TechniqueTable.novel_id, novelId))
      .run()
    expect((await listPendingUpgradeTasks(db, novelId)).map((task) => task.id)).not.toContain("technique-scope-rescue")
  })
})
