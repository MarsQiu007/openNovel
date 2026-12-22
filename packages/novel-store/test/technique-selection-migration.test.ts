import { afterEach, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { sql } from "drizzle-orm"
import { closeDb, getDb } from "../src/index.js"

let projectDir = ""

const LEGACY_SCHEMA = `
CREATE TABLE novels (id text PRIMARY KEY, title text NOT NULL, genre text NOT NULL, synopsis text DEFAULT '' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, status text DEFAULT 'draft' NOT NULL);
CREATE TABLE chapters (id text PRIMARY KEY, novel_id text NOT NULL, title text NOT NULL, content text DEFAULT '' NOT NULL, word_count integer DEFAULT 0 NOT NULL, status text DEFAULT 'draft' NOT NULL, "order" integer NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL);
CREATE TABLE techniques (id text PRIMARY KEY, name text NOT NULL, principle text NOT NULL, instruction text NOT NULL, scene_types text DEFAULT '[]' NOT NULL, level text NOT NULL, evidence text DEFAULT '[]' NOT NULL, common_misuse text DEFAULT '' NOT NULL, confidence real DEFAULT 0.5 NOT NULL, status text DEFAULT 'unverified' NOT NULL, scope text DEFAULT 'general' NOT NULL, embedding text, usage_count integer DEFAULT 0 NOT NULL, last_used_at integer, created_at integer NOT NULL, updated_at integer NOT NULL);
CREATE TABLE technique_activation_state (novel_id text NOT NULL, chapter_id text NOT NULL, purpose text NOT NULL, updated_at integer NOT NULL, PRIMARY KEY (novel_id, chapter_id, purpose));
CREATE TABLE technique_feedback (id text PRIMARY KEY, technique_id text NOT NULL, chapter_id text NOT NULL, score real NOT NULL, was_used integer DEFAULT 0 NOT NULL, comment text DEFAULT '' NOT NULL, created_at integer NOT NULL);
`

function makeLegacyDb(): void {
  projectDir = join(tmpdir(), `technique-selection-migration-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  const seed = new Database(join(projectDir, ".novel", "novel.db"))
  seed.exec(LEGACY_SCHEMA)
  seed.query("INSERT INTO novels (id, title, genre, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run("novel-1", "书1", "玄幻", 1, 1)
  seed.query("INSERT INTO chapters (id, novel_id, title, content, word_count, status, \"order\", created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("ch-1", "novel-1", "第一章", "", 0, "draft", 1, 1, 1)
  seed.query("INSERT INTO techniques (id, name, principle, instruction, scene_types, level, evidence, confidence, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("tech-1", "旧技法", "原则", "写对话时插入动作停顿来暗示态度，避免直白说明情绪。", '["dialogue"]', "dialogue", "[]", 0.5, "unverified", 1, 1)
  seed.query("INSERT INTO technique_activation_state (novel_id, chapter_id, purpose, updated_at) VALUES (?, ?, ?, ?)").run("novel-1", "ch-1", "draft", 1)
  // 同章同技法两条历史反馈（应保留 created_at 最新的一条）
  seed.query("INSERT INTO technique_feedback (id, technique_id, chapter_id, score, was_used, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("fb-old", "tech-1", "ch-1", 0.2, 0, "旧", 10)
  seed.query("INSERT INTO technique_feedback (id, technique_id, chapter_id, score, was_used, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("fb-new", "tech-1", "ch-1", 0.9, 1, "新", 20)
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

describe("technique-selection-redesign 迁移", () => {
  test("旧库补 guidance 列 / technique_pool_state 表 / feedback source 列；反馈去重保留最新并建唯一索引", () => {
    makeLegacyDb()
    const db = getDb(projectDir)

    const stateColumns = db.all(sql`PRAGMA table_info(technique_activation_state)`) as Array<{ name: string }>
    expect(stateColumns.map((column) => column.name)).toContain("guidance")

    const poolTables = db.all(sql`SELECT name FROM sqlite_master WHERE type='table' AND name='technique_pool_state'`) as Array<{ name: string }>
    expect(poolTables.length).toBe(1)

    const feedbackColumns = db.all(sql`PRAGMA table_info(technique_feedback)`) as Array<{ name: string }>
    expect(feedbackColumns.map((column) => column.name)).toContain("source")

    const rows = db.all(sql`SELECT id, source, score, was_used FROM technique_feedback WHERE technique_id = 'tech-1' AND chapter_id = 'ch-1'`) as Array<{
      id: string
      source: string
      score: number
      was_used: number
    }>
    expect(rows.length).toBe(1)
    expect(rows[0]?.id).toBe("fb-new")
    expect(rows[0]?.source).toBe("active")

    const indexes = db.all(sql`PRAGMA index_list(technique_feedback)`) as Array<{ name: string; unique: number }>
    expect(indexes.some((index) => index.name === "technique_feedback_technique_chapter_unique" && index.unique === 1)).toBe(true)

    // 幂等：重复打开不报错
    closeDb(projectDir)
    const reopened = getDb(projectDir)
    const count = reopened.all(sql`SELECT count(*) AS n FROM technique_feedback`) as Array<{ n: number }>
    expect(count[0]?.n).toBe(1)
  })
})
