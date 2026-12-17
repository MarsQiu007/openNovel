import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import { Schema } from "effect"
import {
  ChapterSummaryTable,
  ChapterTable,
  CharacterTable,
  closeDb,
  getDb,
  MemoryFactTable,
  NovelStateLogTable,
  NovelTable,
  TensionLogTable,
} from "../../src/novel-writer/session-store.js"
import { StateDeltaSchema } from "../../src/novel-writer/state-commit.js"
import { createToolContext, createWritingTools } from "./runtime-assembly-helpers.js"

const NOVEL = "novel-state-delta"
const CHAPTER = "chapter-state-delta"

let rootDir: string
let caseIndex = 0

beforeAll(() => {
  rootDir = join(tmpdir(), `state-delta-commit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(rootDir, { recursive: true })
})

afterAll(() => {
  closeDb()
  try {
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // 忽略 Windows 文件句柄延迟释放导致的清理失败
  }
})

async function seed() {
  const directory = join(rootDir, `case-${++caseIndex}`)
  mkdirSync(directory, { recursive: true })
  const db = getDb(directory)
  db.insert(NovelTable)
    .values({ id: NOVEL, title: "状态提交测试", genre: "玄幻", synopsis: "", status: "draft" })
    .run()
  db.insert(ChapterTable)
    .values({
      id: CHAPTER,
      novel_id: NOVEL,
      title: "第一章",
      content: "正文内容测试。",
      word_count: 6,
      status: "draft",
      order: 1,
      outline: "",
    })
    .run()
  return { directory, db }
}

const tools = createWritingTools()

function runCommit(directory: string, raw: Record<string, unknown>, chapterId = CHAPTER) {
  const decoded = Schema.decodeUnknownSync(tools.commit_observer_delta.args)({
    novel_id: NOVEL,
    chapter_id: chapterId,
    ...raw,
  })
  return tools.commit_observer_delta.execute(
    decoded,
    createToolContext(directory, { sessionID: "ses-state-delta", messageID: "msg-state-delta", agent: "pipeline" }),
  )
}

const expectFailure = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: Error) => error,
  )

describe("commit_observer_delta 结构化输入与落库", () => {
  test("工具 Schema 暴露结构化 delta 与关键字段", () => {
    const json = JSON.stringify(Schema.toJsonSchemaDocument(tools.commit_observer_delta.args))
    expect(json).toContain('"fact_type"')
    expect(json).toContain('"entity_id"')
    expect(json).toContain('"chapter_summary"')
    expect(json).toContain('"level"')
    expect(json).toContain('"event"')

    const decoded = Schema.decodeUnknownSync(tools.commit_observer_delta.args)({
      novel_id: NOVEL,
      chapter_id: CHAPTER,
      delta: [{ fact_type: "chapter_summary", action: "create", entity_id: "summary_1", data: { summary: "摘要" } }],
    })
    expect(decoded.delta).toHaveLength(1)
    expect(() =>
      Schema.decodeUnknownSync(tools.commit_observer_delta.args)({
        novel_id: NOVEL,
        chapter_id: CHAPTER,
        delta: { fact_type: "chapter_summary", action: "create", entity_id: "summary_1", data: {} },
      }),
    ).toThrow()
  })

  test("结构化 delta 提交有效条目，chapter_summary 自动使用工具参数 chapter_id", async () => {
    const { directory, db } = await seed()
    const result = await runCommit(directory, {
      delta: [
        {
          fact_type: "chapter_summary",
          action: "create",
          entity_id: "summary_1",
          data: { summary: "主角离家，踏上旅途。", key_events: ["离家"] },
        },
        {
          fact_type: "tension",
          action: "create",
          entity_id: "tension_1",
          data: { level: 7, reason: "离别前夜" },
        },
        {
          fact_type: "timeline",
          action: "create",
          entity_id: "time_1",
          data: { event: "主角离家", timestamp: "次日清晨" },
        },
      ],
    })

    expect(result.metadata).toMatchObject({ count: 3 })
    const summary = db.select().from(ChapterSummaryTable).all()[0]
    expect(summary?.chapter_id).toBe(CHAPTER)
    expect(db.select().from(TensionLogTable).all()).toMatchObject([{ chapter_number: 1, level: 7 }])
    expect(db.select().from(MemoryFactTable).all()).toMatchObject([{ fact_type: "timeline", text: "[次日清晨] 主角离家" }])
    expect(db.select().from(NovelStateLogTable).all()).toHaveLength(3)
  })

  test("兼容 delta_json 字符串入口并执行同一校验", async () => {
    const { directory, db } = await seed()
    const result = await runCommit(directory, {
      delta_json: JSON.stringify([
        {
          fact_type: "chapter_summary",
          action: "create",
          entity_id: "summary_legacy",
          data: { summary: "旧入口摘要" },
        },
      ]),
    })
    expect(result.metadata).toMatchObject({ count: 1 })
    expect(db.select().from(ChapterSummaryTable).all()[0]?.chapter_id).toBe(CHAPTER)
  })

  test("chapter_summary update 也强制以工具参数 chapter_id 归属", async () => {
    const { directory, db } = await seed()
    db.insert(ChapterTable)
      .values({
        id: "chapter-other-update",
        novel_id: NOVEL,
        title: "第二章",
        content: "另一章",
        word_count: 3,
        status: "draft",
        order: 2,
        outline: "",
      })
      .run()
    db.insert(ChapterSummaryTable)
      .values({
        id: "summary-update-binding",
        chapter_id: "chapter-other-update",
        summary: "旧摘要",
        key_events: [],
        char_changes: [],
      })
      .run()

    await runCommit(directory, {
      delta: [
        {
          fact_type: "chapter_summary",
          action: "update",
          entity_id: "summary-update-binding",
          data: { summary: "新摘要" },
        },
      ],
    })

    const summary = db
      .select()
      .from(ChapterSummaryTable)
      .where(eq(ChapterSummaryTable.id, "summary-update-binding"))
      .get()
    expect(summary?.chapter_id).toBe(CHAPTER)
    expect(summary?.summary).toBe("新摘要")
  })

  test("空 entity_id、缺失 tension.level 与缺失 timeline.event 均在写入前拒绝", async () => {
    const { directory, db } = await seed()

    const badTension = await expectFailure(
      runCommit(directory, {
        delta: [
          { fact_type: "character", action: "create", entity_id: "char_1", data: { name: "角色甲", importance: 3 } },
          { fact_type: "tension", action: "create", entity_id: "tension_bad", data: { score: 7 } },
        ],
      }),
    )
    expect(badTension?.name).toBe("param_error")
    expect(badTension?.message).toContain("tension")
    expect(badTension?.message).toContain("level")
    expect(db.select().from(CharacterTable).all()).toHaveLength(0)
    expect(db.select().from(NovelStateLogTable).all()).toHaveLength(0)

    const badTimeline = await expectFailure(
      runCommit(directory, {
        delta: [
          { fact_type: "timeline", action: "create", entity_id: "time_bad", data: { description: "旧字段" } },
        ],
      }),
    )
    expect(badTimeline?.name).toBe("param_error")
    expect(badTimeline?.message).toContain("timeline")
    expect(badTimeline?.message).toContain("event")
    expect(db.select().from(MemoryFactTable).all()).toHaveLength(0)

    const emptyEntity = await expectFailure(
      runCommit(directory, {
        delta: [{ fact_type: "tension", action: "create", entity_id: "", data: { level: 5 } }],
      }),
    )
    expect(emptyEntity?.name).toBe("param_error")
    expect(emptyEntity?.message).toContain("entity_id")
    expect(db.select().from(TensionLogTable).all()).toHaveLength(0)

    expect(
      StateDeltaSchema.safeParse([
        { fact_type: "timeline", action: "update", entity_id: "time_bad", data: { event: "事件" } },
      ]).success,
    ).toBe(false)
    for (const level of [-1, 11, "7"]) {
      expect(
        StateDeltaSchema.safeParse([
          { fact_type: "tension", action: "create", entity_id: "tension_bad", data: { level } },
        ]).success,
      ).toBe(false)
    }
  })

  test("chapter_summary.data.chapter_id 与工具参数不一致时整批拒绝", async () => {
    const { directory, db } = await seed()
    db.insert(ChapterTable)
      .values({
        id: "chapter-other",
        novel_id: NOVEL,
        title: "第二章",
        content: "另一章",
        word_count: 3,
        status: "draft",
        order: 2,
        outline: "",
      })
      .run()

    const err = await expectFailure(
      runCommit(directory, {
        delta: [
          {
            fact_type: "chapter_summary",
            action: "create",
            entity_id: "summary_mismatch",
            data: { chapter_id: "chapter-other", summary: "错章摘要" },
          },
        ],
      }),
    )
    expect(err?.name).toBe("param_error")
    expect(err?.message).toContain("不一致")
    expect(err?.message).toContain("chapter_id")
    expect(db.select().from(ChapterSummaryTable).all()).toHaveLength(0)
    expect(db.select().from(NovelStateLogTable).all()).toHaveLength(0)
  })

  test("delta 与 delta_json 互斥、至少提供一个且损坏 JSON 明确失败", async () => {
    const { directory, db } = await seed()

    const both = await expectFailure(
      runCommit(directory, {
        delta: [{ fact_type: "tension", action: "delete", entity_id: "tension_1", data: {} }],
        delta_json: "[]",
      }),
    )
    expect(both?.name).toBe("param_error")
    expect(both?.message).toContain("二选一")

    const neither = await expectFailure(runCommit(directory, {}))
    expect(neither?.name).toBe("param_error")
    expect(neither?.message).toContain("至少提供")

    const malformed = await expectFailure(runCommit(directory, { delta_json: "[{" }))
    expect(malformed?.name).toBe("param_error")
    expect(malformed?.message).toContain("不是合法 JSON")
    expect(db.select().from(NovelStateLogTable).all()).toHaveLength(0)
  })

  test("旧 commit_state_delta 路径不传 data.chapter_id 也能落库", async () => {
    const { directory, db } = await seed()
    const result = await tools.commit_state_delta.execute(
      { novel_id: NOVEL, chapter_id: CHAPTER },
      createToolContext(directory, { sessionID: "ses-state-delta", messageID: "msg-state-delta", agent: "pipeline" }),
    )
    expect(result.metadata).toEqual({ status: "ok" })
    expect(db.select().from(ChapterSummaryTable).all()[0]?.chapter_id).toBe(CHAPTER)
  })

  test("tension delete 动作删除本章张力记录而非静默跳过", async () => {
    const { directory, db } = await seed()
    await runCommit(directory, {
      delta: [{ fact_type: "tension", action: "create", entity_id: "tension_1", data: { level: 6 } }],
    })
    expect(db.select().from(TensionLogTable).all()).toHaveLength(1)

    await runCommit(directory, {
      delta: [{ fact_type: "tension", action: "delete", entity_id: "tension_1", data: {} }],
    })
    expect(db.select().from(TensionLogTable).all()).toHaveLength(0)
  })
})
