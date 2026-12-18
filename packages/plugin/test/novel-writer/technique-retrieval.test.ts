import { describe, test, expect, afterEach } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { sql } from "drizzle-orm"
import { closeDb, getDb, ChapterTable, NovelTable } from "../../src/novel-writer/session-store.js"
import { upsertTechnique, retrieveTechniques } from "../../src/novel-writer/technique-store.js"
import {
  inferChapterSceneTypes,
  rankTechniques,
  selectAutoRecommendedWithStats,
} from "../../src/novel-writer/technique-retrieval.js"
import { assembleWriterSnapshot } from "../../src/novel-writer/recall.js"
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

function selectAutoRecommended(ranked: Parameters<typeof rankTechniques>[0], limit = 3) {
  return selectAutoRecommendedWithStats(ranked, limit).items
}

function makeEntry(name: string, overrides?: Partial<TechniqueEntry>): TechniqueEntry {
  const id = `tech_${name.replace(/\s+/g, "_")}`
  return {
    id,
    name,
    principle: `原则-${name}`,
    instruction: `针对${name}的可执行写作指令，包含足够的细节以避免空泛。`,
    sceneTypes: ["dialogue"],
    level: "paragraph",
    evidence: [],
    commonMisuse: "",
    confidence: 0.6,
    status: "verified",
    scope: "general",
    embedding: null,
    usageCount: 0,
    lastUsedAt: null,
    createdAt: 100,
    updatedAt: 100,
    novelId: "n1",
    ...overrides,
  }
}

describe("统一技法检索：场景与排序", () => {
  test("章节场景推断取标题、大纲与场景清单的多场景并集", () => {
    const scenes = inferChapterSceneTypes(
      "暗流",
      "旧友对话交锋，冲突升级并埋下悬念",
      "场景一：对话\n场景二：急促转场",
    )
    expect(scenes).toEqual(expect.arrayContaining(["action", "dialogue", "suspense", "transition"]))
    expect(inferChapterSceneTypes("空白章节", "", null)).toEqual(["general"])
    // 「### 场景」是场景清单的结构标题，不应单独把章节推断为 description
    expect(
      inferChapterSceneTypes("茶馆夜谈", "## 关键场景\n### 场景 1\n- 地点：茶馆", "### 场景 1\n- 地点：茶馆"),
    ).toEqual(["general"])
  })

  test("general 与历史空交集标签作为跨场景通配，具体不匹配仍排除", () => {
    const general = makeEntry("通用留白", { sceneTypes: ["general"] })
    const legacy = makeEntry("历史自由标签", { sceneTypes: ["约会场景"] })
    const exact = makeEntry("对话停顿", { sceneTypes: ["dialogue"] })
    const wrong = makeEntry("纯动作招式", { sceneTypes: ["action"] })
    const hits = rankTechniques([general, legacy, exact, wrong], { sceneType: "dialogue", limit: 10 })
    expect(hits.map((item) => item.entry.name)).toEqual(
      expect.arrayContaining(["通用留白", "历史自由标签", "对话停顿"]),
    )
    expect(hits.map((item) => item.entry.name)).not.toContain("纯动作招式")

    const broad = rankTechniques([general, legacy, exact, wrong], { sceneType: "general", limit: 10 })
    expect(broad).toHaveLength(4)
  })

  test("显式 status 过滤可检索归档条目；默认检索仍硬排除归档与退役", () => {
    const archived = makeEntry("归档技法", { status: "archived" })
    const retired = makeEntry("退役技法", { status: "retired" })
    const active = makeEntry("在用技法", { status: "verified" })
    const byDefault = rankTechniques([archived, retired, active], { sceneType: "dialogue", limit: 10 })
    expect(byDefault.map((item) => item.entry.id)).toEqual([active.id])

    const archivedOnly = rankTechniques([archived, retired, active], {
      sceneType: "dialogue",
      status: "archived",
      limit: 10,
    })
    expect(archivedOnly.map((item) => item.entry.id)).toEqual([archived.id])
  })

  test("具体场景命中、问题标签或文本相关是自动预选实质信号；通用通配与高置信度不足", () => {
    const generalHigh = makeEntry("高置信通用", { sceneTypes: ["general"], confidence: 0.99 })
    const generalRanked = rankTechniques([generalHigh], { sceneType: "dialogue", limit: 10 })
    expect(selectAutoRecommended(generalRanked)).toEqual([])

    const exact = makeEntry("对话潜台词", { sceneTypes: ["dialogue"], confidence: 0.5, status: "unverified" })
    expect(selectAutoRecommended(rankTechniques([exact], { sceneType: "dialogue", limit: 10 }))).toHaveLength(1)

    const problem = makeEntry("问题标签命中", {
      sceneTypes: ["general"],
      problemTags: ["对话平淡", "潜台词不足"],
      confidence: 0.5,
      status: "unverified",
    })
    const problemHits = rankTechniques([problem], {
      sceneTypes: ["dialogue"],
      query: "对话平淡缺少潜台词",
      limit: 10,
    })
    expect(selectAutoRecommended(problemHits)).toHaveLength(1)

    const generalQuery = rankTechniques([generalHigh], { sceneType: "general", limit: 10 })
    expect(selectAutoRecommended(generalQuery)).toEqual([])
  })

  test("自动预选遇超长首条会跳过并继续选择后续较短条目", () => {
    const huge = makeEntry("超长技法", { instruction: "超长描述".repeat(800) })
    const short = makeEntry("短技法", { instruction: "写对话时插入一个具体动作暗示态度", sceneTypes: ["dialogue"] })
    const ranked = rankTechniques([huge, short], { sceneType: "dialogue", limit: 10 })
    const result = selectAutoRecommendedWithStats(ranked, 3)
    expect(result.items.map((item) => item.entry.name)).toContain("短技法")
    expect(result.items.map((item) => item.entry.name)).not.toContain("超长技法")
    expect(result.trimmedByBudget).toBe(1)
  })

  test("按需问题检索的 requireRelevance 排除只有场景匹配的无关条目", () => {
    const unrelated = makeEntry("无关对话", { sceneTypes: ["dialogue"], instruction: "写日常问候的流程" })
    const related = makeEntry("悬念留白", {
      sceneTypes: ["dialogue"],
      problemTags: ["悬念不足"],
      instruction: "在对话结尾留下未答的疑问，形成悬念",
    })
    const hits = rankTechniques([unrelated, related], {
      sceneTypes: ["dialogue"],
      query: "悬念不足",
      requireRelevance: true,
      limit: 10,
    })
    expect(hits.map((item) => item.entry.name)).toEqual(["悬念留白"])
  })

  test("规范化名称相同或指令高度近似时只保留相关性最高的一条", () => {
    const first = makeEntry("Pause Beat", { instruction: "在紧张对话中插入停顿，暗示潜台词" })
    const sameName = makeEntry(" pause   beat ", { instruction: "完全无关的另一种写法" })
    const duplicateInstruction = makeEntry("另一个名称", { instruction: first.instruction })
    const hits = rankTechniques([sameName, first, duplicateInstruction], {
      sceneType: "dialogue",
      query: "潜台词停顿",
      limit: 10,
    })
    expect(hits).toHaveLength(1)
    expect(hits[0].entry.instruction).toBe(first.instruction)
  })

  test("近期饱和度降权、正向反馈加权，且排序确定性决胜", () => {
    const saturated = makeEntry("高饱和技法", { confidence: 0.8, createdAt: 10 })
    const fresh = makeEntry("低饱和技法", { confidence: 0.8, createdAt: 20 })
    const hits = rankTechniques(
      [saturated, fresh],
      { sceneType: "dialogue", limit: 10 },
      {
        saturationCount: new Map([[saturated.id, 6]]),
        feedbackSuccess: new Map([[fresh.id, 0.9]]),
      },
    )
    expect(hits[0].entry.id).toBe(fresh.id)
    const repeated = rankTechniques([saturated, fresh], { sceneType: "dialogue", limit: 10 })
    expect(repeated.map((item) => item.entry.id)).toEqual(
      rankTechniques([fresh, saturated], { sceneType: "dialogue", limit: 10 }).map((item) => item.entry.id),
    )
  })
})

describe("统一技法检索：存储、书级隔离与回退", () => {
  function seedProject(): void {
    dir = mkdtempSync(join(tmpdir(), "technique-retrieval-plugin-"))
    mkdirSync(join(dir, ".novel"), { recursive: true })
  }

  test("整书 synopsis 不覆盖章节场景：大纲含对话与悬念时不召回纯动作技法", async () => {
    seedProject()
    const db = getDb(dir)
    db.insert(NovelTable).values({ id: "n1", title: "书", genre: "科幻", synopsis: "激烈冲突与对决" }).run()
    db.insert(ChapterTable)
      .values({
        id: "ch1",
        novel_id: "n1",
        title: "暗流",
        outline: "旧友对话交锋，话里埋下悬念",
        content: "",
        word_count: 0,
        status: "outline",
        order: 1,
      })
      .run()
    await upsertTechnique(makeEntry("对话停顿", { sceneTypes: ["dialogue"] }), dir)
    await upsertTechnique(makeEntry("悬念钩子", { sceneTypes: ["suspense"] }), dir)
    await upsertTechnique(makeEntry("动作打斗", { sceneTypes: ["action"] }), dir)
    const snapshot = await assembleWriterSnapshot("n1", 1, dir)
    const names = snapshot?.techniques.map((item) => item.entry.name) ?? []
    expect(names).toContain("对话停顿")
    expect(names).toContain("悬念钩子")
    expect(names).not.toContain("动作打斗")
  })

  test("修订场景把用户反馈与当前正文送入检索上下文", async () => {
    seedProject()
    const db = getDb(dir)
    db.insert(NovelTable).values({ id: "n1", title: "书", genre: "科幻", synopsis: "无关简介" }).run()
    db.insert(ChapterTable)
      .values({
        id: "ch1",
        novel_id: "n1",
        title: "夜谈",
        outline: "两人在屋里谈话",
        content: "他低声说了一句，又停下来看向窗外。她攥紧杯子，没有立刻接话。",
        word_count: 30,
        status: "draft",
        order: 1,
      })
      .run()
    const relevant = makeEntry("潜台词停顿", {
      sceneTypes: ["general"],
      problemTags: ["对话平淡", "潜台词不足"],
      whenToUse: "对话显得直白时",
      instruction: "在对话停顿时用一个具体动作承载未说出口的情绪",
    })
    await upsertTechnique(relevant, dir)
    await upsertTechnique(makeEntry("战斗节奏", { sceneTypes: ["action"] }), dir)
    const snapshot = await assembleWriterSnapshot(
      "n1",
      1,
      dir,
      "对话平淡，缺少潜台词",
      "general",
      "revise",
    )
    expect(snapshot?.techniques.map((item) => item.entry.id)).toContain(relevant.id)
  })
  test("多书项目严格隔离，空归属旧行不参与任一书籍召回", async () => {
    seedProject()
    const db = getDb(dir)
    db.insert(NovelTable).values({ id: "n1", title: "书一", genre: "玄幻", synopsis: "" }).run()
    db.insert(NovelTable).values({ id: "n2", title: "书二", genre: "玄幻", synopsis: "" }).run()
    await upsertTechnique(makeEntry("书一技法", { novelId: "n1" }), dir)
    await upsertTechnique(makeEntry("书二技法", { novelId: "n2" }), dir)
    await upsertTechnique(makeEntry("无归属旧技法", { novelId: null }), dir)
    const first = await retrieveTechniques({ novelId: "n1", sceneTypes: ["general"], limit: 10 }, dir)
    const second = await retrieveTechniques({ novelId: "n2", sceneTypes: ["general"], limit: 10 }, dir)
    expect(first.map((item) => item.entry.name)).toEqual(["书一技法"])
    expect(second.map((item) => item.entry.name)).toEqual(["书二技法"])
  })

  test("FTS 索引不可用时回退到表内字段匹配，中文短查询仍可命中", async () => {
    seedProject()
    const db = getDb(dir)
    db.insert(NovelTable).values({ id: "n1", title: "书", genre: "玄幻", synopsis: "" }).run()
    const entry = makeEntry("留白技法", {
      sceneTypes: ["general"],
      whenToUse: "对话显得直白时",
      problemTags: ["潜台词不足"],
    })
    await upsertTechnique(entry, dir)
    const ftsHits = await retrieveTechniques(
      { novelId: "n1", query: "潜台词不足", sceneTypes: ["general"], limit: 10 },
      dir,
    )
    expect(ftsHits.map((item) => item.entry.id)).toContain(entry.id)
    db.run(sql`DROP TABLE technique_fts`)
    const fallback = await retrieveTechniques(
      { novelId: "n1", query: "留白", sceneTypes: ["general"], limit: 10 },
      dir,
    )
    expect(fallback.map((item) => item.entry.id)).toContain(entry.id)
  })
})
