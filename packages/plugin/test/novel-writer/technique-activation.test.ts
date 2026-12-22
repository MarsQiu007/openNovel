import { describe, test, expect, afterEach } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { and, eq } from "drizzle-orm"
import {
  closeDb,
  getDb,
  ChapterTable,
  NovelTable,
  TechniqueActivationTable,
  TechniqueTable,
} from "../../src/novel-writer/session-store.js"
import {
  activateTechniqueSet,
  finalizeActivatedTechniqueUsage,
  hasActivationState,
  listActiveTechniqueEntries,
  readTechniqueActivationState,
} from "../../src/novel-writer/technique-activation.js"
import { upsertTechnique } from "../../src/novel-writer/technique-store.js"
import type { TechniqueEntry } from "../../src/novel-writer/technique.js"

let dir = ""

afterEach(() => {
  if (!dir) return
  closeDb(dir)
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件锁延迟释放
  }
  dir = ""
})

function seedProject(): void {
  dir = mkdtempSync(join(tmpdir(), "technique-activation-"))
  mkdirSync(join(dir, ".novel"), { recursive: true })
  const db = getDb(dir)
  db.insert(NovelTable).values({ id: "n1", title: "书一", genre: "科幻", synopsis: "" }).run()
  db.insert(NovelTable).values({ id: "n2", title: "书二", genre: "科幻", synopsis: "" }).run()
  db.insert(ChapterTable)
    .values({ id: "c1", novel_id: "n1", title: "第一章", content: "", word_count: 0, status: "outline", order: 1 })
    .run()
  db.insert(ChapterTable)
    .values({ id: "c2", novel_id: "n2", title: "第一章", content: "", word_count: 0, status: "outline", order: 1 })
    .run()
}

let counter = 0
function makeTechnique(name: string, overrides?: Partial<TechniqueEntry>): TechniqueEntry {
  counter += 1
  const id = `tech_act_${counter}`
  return {
    id,
    name: `${name}-${counter}`,
    principle: `原则-${name}`,
    instruction: `写对话时插入一个具体动作来表现${name}，避免直接说明情绪。`,
    sceneTypes: ["dialogue"],
    level: "paragraph",
    evidence: [],
    commonMisuse: "动作过多",
    confidence: 0.8,
    status: "verified",
    scope: "general",
    embedding: null,
    usageCount: 0,
    lastUsedAt: null,
    createdAt: counter,
    updatedAt: counter,
    novelId: "n1",
    ...overrides,
  }
}

describe("技法激活集合", () => {
  test("replace 替换、add 追加、空数组清空与幂等重复激活", async () => {
    seedProject()
    const t1 = makeTechnique("停顿")
    const t2 = makeTechnique("留白")
    const t3 = makeTechnique("潜台词")
    const t4 = makeTechnique("动作")
    for (const entry of [t1, t2, t3, t4]) await upsertTechnique(entry, dir)

    const replaced = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t1.id, t2.id], mode: "replace" },
      dir,
    )
    expect(replaced.ok).toBe(true)
    if (!replaced.ok) return
    expect(replaced.activeIds.sort()).toEqual([t1.id, t2.id].sort())

    const added = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t3.id], mode: "add" },
      dir,
    )
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.activeIds).toHaveLength(3)

    const fourth = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t4.id], mode: "add" },
      dir,
    )
    expect(fourth.ok).toBe(true)
    if (fourth.ok) expect(fourth.activeIds).toHaveLength(4)

    const duplicate = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t3.id], mode: "add" },
      dir,
    )
    expect(duplicate.ok).toBe(true)
    if (duplicate.ok) expect(duplicate.activeIds).toHaveLength(4)

    const fillers = Array.from({ length: 16 }, (_, index) => makeTechnique(`补充${index}`))
    for (const entry of fillers) await upsertTechnique(entry, dir)
    const filled = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: fillers.map((entry) => entry.id), mode: "add" },
      dir,
    )
    expect(filled.ok).toBe(true)
    if (filled.ok) expect(filled.activeIds).toHaveLength(20)

    const extra = makeTechnique("超出上限")
    await upsertTechnique(extra, dir)
    const overflow = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [extra.id], mode: "add" },
      dir,
    )
    expect(overflow.ok).toBe(false)
    if (!overflow.ok) expect(overflow.reason).toContain("超过 20 条")

    const cleared = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [], mode: "replace" },
      dir,
    )
    expect(cleared.ok).toBe(true)
    if (cleared.ok) expect(cleared.entries).toEqual([])
    expect(await hasActivationState("n1", "c1", "draft", dir)).toBe(true)
    expect(await listActiveTechniqueEntries("n1", "c1", dir, "draft")).toEqual([])

    const restored = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t4.id], mode: "replace" },
      dir,
    )
    expect(restored.ok).toBe(true)
    const db = getDb(dir)
    const rows = db
      .select()
      .from(TechniqueActivationTable)
      .where(and(eq(TechniqueActivationTable.chapter_id, "c1"), eq(TechniqueActivationTable.purpose, "draft")))
      .all()
    expect(rows.filter((row) => row.active === 1).map((row) => row.technique_id)).toEqual([t4.id])
  })

  test("拒绝跨书、停用/归档与未通过内容性质闸门的技法", async () => {
    seedProject()
    const otherBook = makeTechnique("他书", { novelId: "n2" })
    const archived = makeTechnique("归档", { status: "archived" })
    const retired = makeTechnique("固化", { status: "retired" })
    const adult = makeTechnique("成人", { scope: "adult" })
    for (const entry of [otherBook, archived, retired, adult]) await upsertTechnique(entry, dir)

    const cross = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [otherBook.id], mode: "replace" },
      dir,
    )
    expect(cross.ok).toBe(false)
    if (!cross.ok) expect(cross.reason).toContain("不存在或不属于当前书籍")

    const inactive = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [archived.id], mode: "replace" },
      dir,
    )
    expect(inactive.ok).toBe(false)
    const retiredResult = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [retired.id], mode: "replace" },
      dir,
    )
    expect(retiredResult.ok).toBe(false)

    const gated = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [adult.id], mode: "replace" },
      dir,
    )
    expect(gated.ok).toBe(false)
    if (!gated.ok) expect(gated.reason).toContain("内容性质闸门")

    const allowed = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [adult.id], mode: "replace", allowAdult: true },
      dir,
    )
    expect(allowed.ok).toBe(true)
    expect(await listActiveTechniqueEntries("n1", "c1", dir, "draft", false)).toEqual([])
    expect(await listActiveTechniqueEntries("n1", "c1", dir, "draft", true)).toHaveLength(1)

    const invalidEmptyAdd = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [], mode: "add" },
      dir,
    )
    expect(invalidEmptyAdd.ok).toBe(false)
    const tooMany = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: ["a", "b", "c", "d"], mode: "replace" },
      dir,
    )
    expect(tooMany.ok).toBe(false)
  })

  test("激活集合不再按 1000-token 预算裁剪：超长条目与较短条目一并保留", async () => {
    seedProject()
    const huge = makeTechnique("超长", { instruction: "写".repeat(2200), confidence: 0.99 })
    const shortA = makeTechnique("短一", { confidence: 0.8 })
    const shortB = makeTechnique("短二", { confidence: 0.8 })
    for (const entry of [huge, shortA, shortB]) await upsertTechnique(entry, dir)
    const result = await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [huge.id, shortA.id, shortB.id], mode: "replace" },
      dir,
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.entries.map((entry) => entry.id).sort()).toEqual([huge.id, shortA.id, shortB.id].sort())
    expect(result.trimmedIds).toEqual([])
  })

  test("成功落库结算按章节/技法去重，清空与重复调用不重复累计", async () => {
    seedProject()
    const t1 = makeTechnique("停顿")
    const t2 = makeTechnique("留白")
    const t3 = makeTechnique("潜台词")
    for (const entry of [t1, t2, t3]) await upsertTechnique(entry, dir)

    await activateTechniqueSet({ novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t1.id], mode: "replace" }, dir)
    await activateTechniqueSet({ novelId: "n1", chapterId: "c1", purpose: "revise", ids: [t1.id], mode: "replace" }, dir)
    expect(await finalizeActivatedTechniqueUsage("n1", "c1", dir)).toBe(1)
    expect(await finalizeActivatedTechniqueUsage("n1", "c1", dir)).toBe(0)

    await activateTechniqueSet({ novelId: "n1", chapterId: "c1", purpose: "revise", ids: [t2.id], mode: "replace" }, dir)
    expect(await finalizeActivatedTechniqueUsage("n1", "c1", dir)).toBe(1)

    await activateTechniqueSet({ novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t3.id], mode: "replace" }, dir)
    await activateTechniqueSet({ novelId: "n1", chapterId: "c1", purpose: "draft", ids: [], mode: "replace" }, dir)
    expect(await finalizeActivatedTechniqueUsage("n1", "c1", dir)).toBe(0)

    const db = getDb(dir)
    const rows = db.select().from(TechniqueTable).all()
    expect(rows.find((row) => row.id === t1.id)?.usage_count).toBe(1)
    expect(rows.find((row) => row.id === t2.id)?.usage_count).toBe(1)
    expect(rows.find((row) => row.id === t3.id)?.usage_count).toBe(0)
    expect(JSON.parse(rows.find((row) => row.id === t1.id)!.usage_ledger)).toEqual([{ chapter: 1, count: 1 }])
  })

  test("guidance 持久化：replace 写入并替换，未传清空；add 不改既有 guidance", async () => {
    seedProject()
    const t1 = makeTechnique("要点一")
    const t2 = makeTechnique("要点二")
    for (const entry of [t1, t2]) await upsertTechnique(entry, dir)

    await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t1.id], mode: "replace", guidance: "整合要点一" },
      dir,
    )
    expect(readTechniqueActivationState("n1", "c1", "draft", dir)?.guidance).toBe("整合要点一")

    await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t2.id], mode: "add" },
      dir,
    )
    expect(readTechniqueActivationState("n1", "c1", "draft", dir)?.guidance).toBe("整合要点一")

    await activateTechniqueSet(
      { novelId: "n1", chapterId: "c1", purpose: "draft", ids: [t2.id], mode: "replace" },
      dir,
    )
    expect(readTechniqueActivationState("n1", "c1", "draft", dir)?.guidance).toBeNull()
  })
})
