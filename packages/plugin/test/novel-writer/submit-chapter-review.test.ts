import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { Schema } from "effect"
import { ChapterReviewTable, ChapterTable, closeDb, getDb, NovelTable } from "../../src/novel-writer/session-store.js"
import { CONTINUITY_DIMENSIONS } from "../../src/novel-writer/continuity-check.js"
import { createToolContext, createWritingTools } from "./runtime-assembly-helpers.js"

const NOVEL = "novel-review-schema"
const CHAPTER = "chapter-review-schema"
const tools = createWritingTools()

let rootDir: string
let caseIndex = 0

beforeAll(() => {
  rootDir = join(tmpdir(), `submit-chapter-review-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(rootDir, { recursive: true })
})

afterAll(() => {
  closeDb()
  try {
    rmSync(rootDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // 忽略 Windows 文件句柄延迟释放
  }
})

function seed() {
  const directory = join(rootDir, `case-${++caseIndex}`)
  mkdirSync(directory, { recursive: true })
  const db = getDb(directory)
  db.insert(NovelTable)
    .values({ id: NOVEL, title: "评审枚举测试", genre: "都市", synopsis: "", status: "draft" })
    .run()
  db.insert(ChapterTable)
    .values({
      id: CHAPTER,
      novel_id: NOVEL,
      title: "第一章",
      content: "正文",
      word_count: 2,
      status: "draft",
      order: 1,
      outline: "",
    })
    .run()
  return { directory, db }
}

describe("submit_chapter_review 维度枚举", () => {
  test("模型可见 Schema 暴露完整共享维度清单", () => {
    const json = JSON.stringify(Schema.toJsonSchemaDocument(tools.submit_chapter_review.args))
    expect(CONTINUITY_DIMENSIONS).toHaveLength(38)
    expect(new Set(CONTINUITY_DIMENSIONS).size).toBe(CONTINUITY_DIMENSIONS.length)
    for (const dimension of CONTINUITY_DIMENSIONS) expect(json).toContain(`"${dimension}"`)
    expect(json).toContain('"enum"')
  })

  test("合法 38 维评审可提交并落库", async () => {
    const { directory, db } = seed()
    const raw = {
      chapter_id: CHAPTER,
      overall: "PASS",
      dimensions: CONTINUITY_DIMENSIONS.map((dimension) => ({
        dimension,
        status: "PASS",
        detail: "本轮通过",
      })),
      summary: "全部通过",
    }
    const decoded = Schema.decodeUnknownSync(tools.submit_chapter_review.args)(raw)
    const result = await tools.submit_chapter_review.execute(
      decoded,
      createToolContext(directory, { sessionID: "ses-review-schema", messageID: "msg-review-schema", agent: "auditor" }),
    )
    expect(result.metadata).toMatchObject({ round: 1 })
    expect(db.select().from(ChapterReviewTable).all()).toHaveLength(1)
  })

  test("自造维度在解码期拒绝，直接 execute 仍以 param_error 拒绝且零写入", async () => {
    const { directory, db } = seed()
    const validDims = CONTINUITY_DIMENSIONS.map((dimension) => ({
      dimension,
      status: "PASS",
      detail: "本轮通过",
    }))
    const invalidRaw = {
      chapter_id: CHAPTER,
      overall: "PASS",
      dimensions: [{ ...validDims[0], dimension: "角色一致性" }, ...validDims.slice(1)],
      summary: "含自造维度",
    }
    const schemaErr = await Promise.resolve()
      .then(() => Schema.decodeUnknownSync(tools.submit_chapter_review.args)(invalidRaw))
      .then(() => null, (error: Error) => error)
    expect(schemaErr).not.toBeNull()
    expect(schemaErr?.message).toContain('["dimensions"][0]["dimension"]')
    expect(schemaErr?.message).toContain("角色一致性")
    expect(db.select().from(ChapterReviewTable).all()).toHaveLength(0)

    // @ts-expect-error -- 绕过 Schema 解码，验证 execute 自身的运行时白名单兜底
    const directErr = await tools.submit_chapter_review
      .execute(
        {
          chapter_id: CHAPTER,
          overall: "PASS",
          dimensions: [
            { dimension: "角色一致性", status: "PASS", detail: "自造维度" },
            { dimension: "关系一致性", status: "PASS", detail: "自造维度" },
          ],
          summary: "直接调用非法维度",
        },
        createToolContext(directory, { sessionID: "ses-review-schema", messageID: "msg-review-schema", agent: "auditor" }),
      )
      .then(() => null, (error: Error) => error)
    expect(directErr?.name).toBe("param_error")
    expect(directErr?.message).toContain("角色一致性")
    expect(directErr?.message).toContain("关系一致性")
    expect(db.select().from(ChapterReviewTable).all()).toHaveLength(0)
  })
})
