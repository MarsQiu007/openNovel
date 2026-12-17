import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, rmSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import {
  CharacterTable,
  closeDb,
  EntityRefTable,
  getDb,
  NovelTable,
} from "../../src/novel-writer/session-store.js"
import { createToolContext, createWritingTools } from "./runtime-assembly-helpers.js"

const NOVEL = "novel-delete-guidance"
const tools = createWritingTools()
let rootDir: string
let caseIndex = 0

beforeAll(() => {
  rootDir = join(tmpdir(), `delete-setting-guidance-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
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
    .values({ id: NOVEL, title: "删除指引测试", genre: "都市", synopsis: "", status: "draft" })
    .run()
  return { directory, db }
}

const expectFailure = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: Error) => error,
  )

describe("delete_setting 角色保护恢复指引", () => {
  test("工具描述指向 manage_characters 而非 update_setting", () => {
    expect(tools.delete_setting.description).toContain("manage_characters")
    expect(tools.delete_setting.description).not.toContain("update_setting")
  })

  test("已出场角色拒绝硬删除并指引 manage_characters 退场", async () => {
    const { directory, db } = seed()
    db.insert(CharacterTable)
      .values({
        id: "char-appeared",
        novel_id: NOVEL,
        name: "安香茹",
        role: "配角",
        description: "已出场角色",
        status: "active",
      })
      .run()
    db.insert(EntityRefTable)
      .values({
        id: "ref-appeared",
        novel_id: NOVEL,
        source_type: "chapter",
        source_id: "chapter-1",
        target_type: "character",
        target_id: "char-appeared",
        ref_field: "content",
        ref_text: "安香茹",
      })
      .run()

    const err = await expectFailure(
      tools.delete_setting.execute(
        { novel_id: NOVEL, entity_type: "character", entity_id: "char-appeared" },
        createToolContext(directory, { sessionID: "ses-delete-guidance", messageID: "msg-delete-guidance", agent: "director" }),
      ),
    )
    expect(err?.name).toBe("gate_blocked")
    expect(err?.message).toContain("manage_characters")
    expect(err?.message).toContain("departed")
    expect(err?.message).not.toContain("update_setting")
  })

  test("主角保护同样指引 manage_characters 调整 role 与 status", async () => {
    const { directory, db } = seed()
    db.insert(CharacterTable)
      .values({
        id: "char-protagonist",
        novel_id: NOVEL,
        name: "主角甲",
        role: "protagonist",
        description: "主角",
        status: "active",
      })
      .run()

    const err = await expectFailure(
      tools.delete_setting.execute(
        { novel_id: NOVEL, entity_type: "character", entity_id: "char-protagonist" },
        createToolContext(directory, { sessionID: "ses-delete-guidance", messageID: "msg-delete-guidance", agent: "director" }),
      ),
    )
    expect(err?.name).toBe("gate_blocked")
    expect(err?.message).toContain("manage_characters")
    expect(err?.message).toContain("role")
    expect(err?.message).toContain("departed")
    expect(err?.message).toContain("历史章节")
    expect(err?.message).toContain("后续章节")
    expect(err?.message).not.toContain("update_setting")
  })
})
