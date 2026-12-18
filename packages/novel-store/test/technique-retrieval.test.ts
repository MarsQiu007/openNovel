import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { eq, sql } from "drizzle-orm"
import {
  ChapterTable,
  closeDb,
  createTechnique,
  getDb,
  TechniqueActivationTable,
  TechniqueTable,
} from "../src/index.js"

const LEGACY_SCHEMA = `
CREATE TABLE novels (id text PRIMARY KEY, title text NOT NULL, genre text NOT NULL, synopsis text DEFAULT '' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, status text DEFAULT 'draft' NOT NULL);
CREATE TABLE chapters (id text PRIMARY KEY, novel_id text NOT NULL, title text NOT NULL, content text DEFAULT '' NOT NULL, word_count integer DEFAULT 0 NOT NULL, status text DEFAULT 'draft' NOT NULL, "order" integer NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL);
CREATE TABLE techniques (id text PRIMARY KEY, name text NOT NULL, principle text NOT NULL, instruction text NOT NULL, scene_types text DEFAULT '[]' NOT NULL, level text NOT NULL, evidence text DEFAULT '[]' NOT NULL, common_misuse text DEFAULT '' NOT NULL, confidence real DEFAULT 0.5 NOT NULL, status text DEFAULT 'unverified' NOT NULL, scope text DEFAULT 'general' NOT NULL, embedding text, usage_count integer DEFAULT 0 NOT NULL, last_used_at integer, created_at integer NOT NULL, updated_at integer NOT NULL);
`

let projectDir = ""

function makeLegacyDb(novelCount: number): void {
  projectDir = join(tmpdir(), `technique-retrieval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  const seed = new Database(join(projectDir, ".novel", "novel.db"))
  seed.exec(LEGACY_SCHEMA)
  for (let index = 1; index <= novelCount; index++) {
    seed
      .query("INSERT INTO novels (id, title, genre, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(`novel-${index}`, `书${index}`, "玄幻", 1, 1)
    seed
      .query(
        "INSERT INTO chapters (id, novel_id, title, content, word_count, status, \"order\", created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(`ch-${index}`, `novel-${index}`, "第一章", "", 0, "draft", 1, 1, 1)
  }
  seed
    .query(
      "INSERT INTO techniques (id, name, principle, instruction, scene_types, level, evidence, confidence, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "tech-legacy",
      "停顿暗示拒绝",
      "停顿承载潜台词",
      "写紧张对话时每3句插入一个微小动作",
      '["dialogue"]',
      "dialogue",
      "[]",
      0.5,
      "unverified",
      1,
      1,
    )
  seed.close()
}

afterEach(() => {
  if (projectDir) {
    closeDb(projectDir)
    try {
      rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      // Windows 下 SQLite 句柄延迟释放，尽力清理即可
    }
    projectDir = ""
  }
})

describe("技法检索数据层迁移", () => {
  test("旧库补齐检索列、单书回填 novel_id 并建立可查询的 FTS", () => {
    makeLegacyDb(1)
    const db = getDb(projectDir)
    const columns = db.all(sql`PRAGMA table_info(techniques)`) as Array<{ name: string }>
    expect(columns.map((column) => column.name)).toContain("when_to_use")
    expect(columns.map((column) => column.name)).toContain("problem_tags")
    expect(columns.map((column) => column.name)).toContain("novel_id")

    const row = db.select({ novel_id: TechniqueTable.novel_id }).from(TechniqueTable).where(eq(TechniqueTable.id, "tech-legacy")).get()
    expect(row?.novel_id).toBe("novel-1")

    const hits = db.all(sql`SELECT technique_id FROM technique_fts WHERE technique_fts MATCH ${"微小动作"}`) as Array<{
      technique_id: string
    }>
    expect(hits.map((hit) => hit.technique_id)).toContain("tech-legacy")

    const activations = db.all(sql`SELECT name FROM sqlite_master WHERE type='table' AND name='technique_activation'`) as Array<{
      name: string
    }>
    expect(activations.length).toBe(1)

    // 重复打开幂等，FTS 不产生重复行
    closeDb(projectDir)
    const reopened = getDb(projectDir)
    const count = reopened.all(sql`SELECT count(*) AS n FROM technique_fts`) as Array<{ n: number }>
    expect(count[0]?.n).toBe(1)
  })

  test("多书项目的空归属旧技法不静默归属且可被显式保存新书技法", async () => {
    makeLegacyDb(2)
    const db = getDb(projectDir)
    const rows = db.select({ id: TechniqueTable.id, novel_id: TechniqueTable.novel_id }).from(TechniqueTable).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.novel_id).toBeNull()

    const created = await createTechnique(
      {
        name: "对话留白",
        instruction: "对话间用微小动作留白，避免直述情绪",
        sceneTypes: ["dialogue"],
        level: "dialogue",
        whenToUse: "对话显得直白时",
        problemTags: ["对话平淡", "潜台词不足"],
        novelId: "novel-2",
      },
      projectDir,
    )
    expect(db.select({ novel_id: TechniqueTable.novel_id }).from(TechniqueTable).where(eq(TechniqueTable.id, created.id)).get()?.novel_id).toBe(
      "novel-2",
    )
    const fts = db.all(sql`SELECT technique_id FROM technique_fts WHERE technique_fts MATCH ${"潜台词不足"}`) as Array<{
      technique_id: string
    }>
    expect(fts.map((hit) => hit.technique_id)).toContain(created.id)
    const stored = db
      .select({ when_to_use: TechniqueTable.when_to_use, problem_tags: TechniqueTable.problem_tags })
      .from(TechniqueTable)
      .where(eq(TechniqueTable.id, created.id))
      .get()
    expect(stored?.when_to_use).toBe("对话显得直白时")
    expect(JSON.parse(stored?.problem_tags ?? "[]")).toEqual(["对话平淡", "潜台词不足"])
  })

  test("激活集合按书/章/技法/用途唯一，章节删除时级联清理", () => {
    makeLegacyDb(1)
    const db = getDb(projectDir)
    db.insert(TechniqueTable)
      .values({
        id: "tech-activation",
        name: "激活测试",
        principle: "p",
        instruction: "写对话时插入一个具体动作",
        level: "dialogue",
        novel_id: "novel-1",
        created_at: 1,
        updated_at: 1,
      })
      .run()
    const first = {
      novel_id: "novel-1",
      chapter_id: "ch-1",
      technique_id: "tech-activation",
      purpose: "draft",
    }
    db.insert(TechniqueActivationTable).values(first).run()
    expect(() => db.insert(TechniqueActivationTable).values(first).run()).toThrow()

    db.delete(ChapterTable).where(eq(ChapterTable.id, "ch-1")).run()
    expect(db.select().from(TechniqueActivationTable).all()).toHaveLength(0)
  })
})
