/**
 * node-runtime migration regression：旧库的重复 technique_feedback 必须先经迁移去重，
 * 再创建唯一索引。Bun 1.3.14 的 sqlite.exec 会吞掉非末尾语句错误，单靠 Bun 单测
 * 覆盖不到 Node/Electron 侧的真实打开顺序。
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { mkdtempSync, mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { closeDb, getDb } from "../src/index.js"
import { sql } from "drizzle-orm"

const LEGACY_SCHEMA = `
CREATE TABLE novels (id text PRIMARY KEY, title text NOT NULL, genre text NOT NULL, synopsis text DEFAULT '' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, status text DEFAULT 'draft' NOT NULL);
CREATE TABLE chapters (id text PRIMARY KEY, novel_id text NOT NULL, title text NOT NULL, content text DEFAULT '' NOT NULL, word_count integer DEFAULT 0 NOT NULL, status text DEFAULT 'draft' NOT NULL, "order" integer NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL);
CREATE TABLE techniques (id text PRIMARY KEY, name text NOT NULL, principle text NOT NULL, instruction text NOT NULL, scene_types text DEFAULT '[]' NOT NULL, level text NOT NULL, evidence text DEFAULT '[]' NOT NULL, common_misuse text DEFAULT '' NOT NULL, confidence real DEFAULT 0.5 NOT NULL, status text DEFAULT 'unverified' NOT NULL, scope text DEFAULT 'general' NOT NULL, embedding text, usage_count integer DEFAULT 0 NOT NULL, last_used_at integer, created_at integer NOT NULL, updated_at integer NOT NULL);
CREATE TABLE technique_activation_state (novel_id text NOT NULL, chapter_id text NOT NULL, purpose text NOT NULL, updated_at integer NOT NULL, PRIMARY KEY (novel_id, chapter_id, purpose));
CREATE TABLE technique_feedback (id text PRIMARY KEY, technique_id text NOT NULL, chapter_id text NOT NULL, score real NOT NULL, was_used integer DEFAULT 0 NOT NULL, comment text DEFAULT '' NOT NULL, created_at integer NOT NULL);
`

test("旧库重复技法反馈在 Node 驱动下先去重再建唯一索引", () => {
  const dir = mkdtempSync(join(tmpdir(), "ns-technique-feedback-node-"))
  mkdirSync(join(dir, ".novel"), { recursive: true })
  const seed = new DatabaseSync(join(dir, ".novel", "novel.db"))
  try {
    seed.exec(LEGACY_SCHEMA)
    seed.exec(`
      INSERT INTO novels (id, title, genre, created_at, updated_at) VALUES ('n1', '旧书', '玄幻', 1, 1);
      INSERT INTO chapters (id, novel_id, title, content, word_count, status, "order", created_at, updated_at) VALUES ('c1', 'n1', '第一章', '', 0, 'draft', 1, 1, 1);
      INSERT INTO techniques (id, name, principle, instruction, scene_types, level, evidence, confidence, status, created_at, updated_at) VALUES ('t1', '旧技法', '原则', '写对话时插入动作停顿来暗示态度。', '["dialogue"]', 'dialogue', '[]', 0.5, 'unverified', 1, 1);
      INSERT INTO technique_feedback (id, technique_id, chapter_id, score, was_used, comment, created_at) VALUES ('fb-old', 't1', 'c1', 0.2, 0, '旧', 10);
      INSERT INTO technique_feedback (id, technique_id, chapter_id, score, was_used, comment, created_at) VALUES ('fb-new', 't1', 'c1', 0.9, 1, '新', 20);
    `)
  } finally {
    seed.close()
  }

  try {
    const db = getDb(dir)
    const rows = db.all(sql`SELECT id FROM technique_feedback WHERE technique_id = 't1' AND chapter_id = 'c1'`) as Array<{
      id: string
    }>
    assert.deepEqual(
      rows.map((row) => row.id),
      ["fb-new"],
    )
    const indexes = db.all(sql`PRAGMA index_list(technique_feedback)`) as Array<{ name: string; unique: number }>
    assert.equal(
      indexes.some(
        (index) => index.name === "technique_feedback_technique_chapter_unique" && index.unique === 1,
      ),
      true,
    )
  } finally {
    closeDb(dir)
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})
