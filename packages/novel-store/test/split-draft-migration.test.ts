/**
 * AI 拆章草稿表、存档文本哈希与章节待补清洗列迁移测试（ai-split-draft-protocol 任务 3.1）。
 *
 * 验证：旧库升级保留全部章节、原始字节 content_hash 与 split_cursor；
 * 新增列缺省为空；草稿随书籍删除级联清理；重复迁移幂等。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { Database } from "bun:sqlite"
import {
  ChapterTable,
  closeDb,
  deleteNovel,
  getDb,
  NovelArchiveTable,
  NovelSplitDraftTable,
  NovelTable,
} from "../src/index.js"
import { migrateArchiveSplitParams, migrateArchiveTextHash, migrateChapterSplitCleaningPending } from "../src/migrate.js"

let projectDir: string
let dbPath: string

beforeEach(() => {
  projectDir = join(tmpdir(), `split-draft-migration-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  dbPath = join(projectDir, ".novel", "novel.db")
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 下 DB 文件可能短暂占用，进程退出后系统回收
  }
})

const LEGACY_SCHEMA = `
CREATE TABLE novels (id text PRIMARY KEY, title text NOT NULL, genre text NOT NULL, synopsis text DEFAULT '' NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, status text DEFAULT 'draft' NOT NULL, split_mode text DEFAULT 'fast' NOT NULL);
CREATE TABLE chapters (id text PRIMARY KEY, novel_id text NOT NULL, volume_id text, title text NOT NULL, content text DEFAULT '' NOT NULL, word_count integer DEFAULT 0 NOT NULL, status text DEFAULT 'draft' NOT NULL, outline text DEFAULT '' NOT NULL, content_fingerprint text, "order" integer NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
CREATE TABLE novel_archives (id text PRIMARY KEY, novel_id text NOT NULL UNIQUE, content_hash text NOT NULL, encoding text NOT NULL, word_count integer NOT NULL, file_path text NOT NULL, split_cursor integer DEFAULT 0 NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL, FOREIGN KEY (novel_id) REFERENCES novels(id) ON DELETE CASCADE);
`

function seedLegacyDb() {
  const seed = new Database(dbPath)
  seed.exec("PRAGMA foreign_keys = ON")
  seed.exec(LEGACY_SCHEMA)
  seed.query("INSERT INTO novels (id, title, genre, synopsis, created_at, updated_at, status, split_mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run("nv-1", "旧书", "玄幻", "", 1, 1, "draft", "ai")
  seed.query("INSERT INTO chapters (id, novel_id, title, content, word_count, status, \"order\", created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("ch-1", "nv-1", "第1章 旧章", "已有正文。", 4, "draft", 1, 1, 1)
  seed.query("INSERT INTO novel_archives (id, novel_id, content_hash, encoding, word_count, file_path, split_cursor, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("arc-1", "nv-1", "raw-bytes-hash", "gb18030", 100, ".opennovel/sources/nv-1.txt", 42, 1, 1)
  seed.close()
}

describe("ai-split-draft-protocol 迁移", () => {
  test("旧库升级保留章节、原始字节哈希与游标，新列可空且迁移幂等", () => {
    seedLegacyDb()
    const db = getDb(projectDir)

    const archive = db.select().from(NovelArchiveTable).all()[0]
    expect(archive).toMatchObject({ novel_id: "nv-1", content_hash: "raw-bytes-hash", encoding: "gb18030", split_cursor: 42 })
    expect(archive?.archive_text_hash).toBeNull()

    const chapter = db.select().from(ChapterTable).all()[0]
    expect(chapter).toMatchObject({ id: "ch-1", title: "第1章 旧章", content: "已有正文。" })
    expect(chapter?.split_cleaning_pending).toBeNull()

    const sqlite = new Database(dbPath)
    const exec = (sql: string) => sqlite.exec(sql)
    const query = (sql: string) => sqlite.query(sql).all()
    migrateArchiveTextHash(exec, query)
    migrateArchiveTextHash(exec, query)
    migrateChapterSplitCleaningPending(exec, query)
    migrateChapterSplitCleaningPending(exec, query)
    sqlite.close()

    expect(db.select().from(NovelArchiveTable).all()[0]?.split_cursor).toBe(42)
  })

  test("novel_archives 补强制拆章参数三列带非空默认值且迁移幂等、不改动原行", () => {
    seedLegacyDb()
    const sqlite = new Database(dbPath)
    const exec = (sql: string) => sqlite.exec(sql)
    const query = (sql: string) => sqlite.query(sql).all()
    migrateArchiveSplitParams(exec, query)
    migrateArchiveSplitParams(exec, query)
    const rawCols: unknown = sqlite.query("PRAGMA table_info(novel_archives)").all()
    const names = Array.isArray(rawCols)
      ? rawCols.flatMap((row: unknown) =>
          typeof row === "object" && row !== null && "name" in row && typeof row.name === "string" ? [row.name] : [],
        )
      : []
    for (const name of ["force_split_range", "split_min_words", "split_max_words"]) {
      expect(names.filter((n) => n === name)).toHaveLength(1)
    }
    const row: unknown = sqlite.query("SELECT * FROM novel_archives WHERE id = ?").get("arc-1")
    expect(row).toMatchObject({
      content_hash: "raw-bytes-hash",
      split_cursor: 42,
      force_split_range: 0,
      split_min_words: 2000,
      split_max_words: 3000,
    })
    sqlite.close()

    const db = getDb(projectDir)
    expect(db.select().from(NovelArchiveTable).all()[0]).toMatchObject({
      force_split_range: 0,
      split_min_words: 2000,
      split_max_words: 3000,
    })
  })

  test("草稿随书籍删除级联清理", async () => {
    const db = getDb(projectDir)
    db.insert(NovelTable).values({ id: "nv-2", title: "新书", genre: "都市", created_at: 1, updated_at: 1, split_mode: "ai" }).run()
    db.insert(NovelSplitDraftTable)
      .values({
        id: "draft-1",
        novel_id: "nv-2",
        archive_text_hash: "hash",
        window_id: "win-1",
        window_cursor: 0,
        end_offset: 100,
        raw_word_count: 80,
        source_hash: "src-hash",
        segments_json: "[2]",
        title_block_json: "[]",
        status: "active",
        created_at: 1,
      })
      .run()
    expect(db.select().from(NovelSplitDraftTable).all()).toHaveLength(1)

    await deleteNovel("nv-2", projectDir)
    expect(db.select().from(NovelSplitDraftTable).all()).toHaveLength(0)
  })
})
