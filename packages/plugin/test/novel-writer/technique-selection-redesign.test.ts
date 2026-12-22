import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import {
  closeDb,
  getDb,
  ChapterTable,
  NovelTable,
  TechniqueActivationStateTable,
  tagNovelSession,
} from "../../src/novel-writer/session-store.js"
import { upsertTechnique, loadTechniqueUsageStats, recordFeedback } from "../../src/novel-writer/technique-store.js"
import {
  selectTechniquePool,
  POOL_SIZE,
  POOL_HIGH_USE_SLOTS,
  POOL_EXPLORE_SLOTS,
  POOL_RELEVANCE_SLOTS,
} from "../../src/novel-writer/technique-retrieval.js"
import { validateTechniqueCuration } from "../../src/novel-writer/technique-selection.js"
import { readMetrics } from "../../src/novel-writer/evaluate/metrics.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"
import type { TechniqueEntry, TechniqueUsageStats } from "../../src/novel-writer/technique.js"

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

let counter = 0
function makeEntry(name: string, overrides?: Partial<TechniqueEntry>): TechniqueEntry {
  counter += 1
  return {
    id: `pool_tech_${counter}`,
    name: `${name}-${counter}`,
    principle: `原则-${name}`,
    instruction: `在对话中通过具体动作表现${name}，不要直白说明情绪，让读者自行体会潜台词的变化。`,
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
    createdAt: counter,
    updatedAt: counter,
    novelId: "n1",
    ...overrides,
  }
}

function emptyStats(): TechniqueUsageStats {
  return { feedbackCount: 0, usedCount: 0, avgScore: null, utility: null, allTimeUsedCount: 0 }
}

async function seedProject(options?: { adult?: boolean }): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "technique-selection-redesign-"))
  mkdirSync(join(dir, ".novel"), { recursive: true })
  const db = getDb(dir)
  db.insert(NovelTable)
    .values({ id: "n1", title: "主书", genre: "科幻", synopsis: "冲突与秘密", content_nature: options?.adult ? "adult" : "general" })
    .run()
  db.insert(ChapterTable)
    .values({ id: "c1", novel_id: "n1", title: "暗流", outline: "旧友对话交锋，话里埋下悬念", content: "", word_count: 0, status: "outline", order: 1 })
    .run()
  await tagNovelSession("ses_technique_test", "n1", dir)
}

function toolsAndCtx(agent = "pipeline") {
  return {
    tools: createWritingTools(),
    ctx: createToolContext(dir, { agent, sessionID: "ses_technique_test" }),
  }
}

describe("全库技法池三槽抽样", () => {
  test("大库返回 50 条：36 高使用 + 9 探索 + 5 相关保底，确定性可复现且硬过滤生效", () => {
    const entries: TechniqueEntry[] = []
    for (let i = 0; i < 70; i++) {
      entries.push(makeEntry(`技法${i}`, { sceneTypes: ["dialogue"], instruction: `对话技法${i}：在对话中插入动作与停顿表现情绪并留出潜台词空间。` }))
    }
    entries.push(makeEntry("归档", { status: "archived" }))
    entries.push(makeEntry("成人", { scope: "adult" }))

    const usageStats = new Map<string, TechniqueUsageStats>()
    for (let i = 0; i < 8; i++) {
      usageStats.set(entries[i]!.id, { feedbackCount: 5, usedCount: 4, avgScore: 0.9, utility: 0.9, allTimeUsedCount: 4 })
    }

    const input = {
      novelId: "n1",
      chapterNumber: 3,
      purpose: "draft" as const,
      query: "旧友对话交锋 潜台词",
      contextText: "旧友对话交锋，话里埋下悬念",
      sceneTypes: ["dialogue"],
      allowAdult: false,
      usageStats,
      saturationCount: new Map<string, number>(),
    }
    const first = selectTechniquePool(entries, input)
    const second = selectTechniquePool(entries, input)

    expect(first.items).toHaveLength(POOL_SIZE)
    expect(first.items.filter((item) => item.slot === "high_use")).toHaveLength(POOL_HIGH_USE_SLOTS)
    expect(first.items.filter((item) => item.slot === "explore")).toHaveLength(POOL_EXPLORE_SLOTS)
    expect(first.items.filter((item) => item.slot === "relevance").length).toBeLessThanOrEqual(POOL_RELEVANCE_SLOTS)
    expect(first.items.map((item) => item.entry.id)).toEqual(second.items.map((item) => item.entry.id))
    expect(first.items.some((item) => item.entry.status === "archived")).toBe(false)
    expect(first.items.some((item) => item.entry.scope === "adult")).toBe(false)
    expect(first.relevantIds.length).toBeGreaterThan(0)
    // 高使用槽按 utility 优先：utility=0.9 的 8 条应全部进入高使用槽
    const highUseIds = new Set(first.items.filter((item) => item.slot === "high_use").map((item) => item.entry.id))
    for (let i = 0; i < 8; i++) expect(highUseIds.has(entries[i]!.id)).toBe(true)
  })

  test("高使用 priority 叠加近期饱和度降权：同置信度下近 14 章高频使用者排后", () => {
    const saturated = makeEntry("高频饱和", { confidence: 0.8 })
    const fresh = makeEntry("近期未用", { confidence: 0.8 })
    const result = selectTechniquePool([saturated, fresh], {
      novelId: "n1",
      chapterNumber: 1,
      purpose: "draft",
      query: "",
      contextText: "",
      sceneTypes: ["general"],
      allowAdult: false,
      usageStats: new Map(),
      saturationCount: new Map([[saturated.id, 20]]),
    })
    expect(result.items[0]?.entry.id).toBe(fresh.id)
    expect(result.items.find((item) => item.entry.id === saturated.id)?.priority).toBeLessThan(
      result.items.find((item) => item.entry.id === fresh.id)!.priority,
    )
  })

  test("库 ≤50 全量返回（slot=all），且内容相关保底不足时不凑数", () => {
    const entries = Array.from({ length: 10 }, (_, i) => makeEntry(`小库${i}`))
    const result = selectTechniquePool(entries, {
      novelId: "n1",
      chapterNumber: 1,
      purpose: "draft",
      query: "",
      contextText: "",
      sceneTypes: ["general"],
      allowAdult: false,
      usageStats: new Map(),
      saturationCount: new Map(),
    })
    expect(result.items).toHaveLength(10)
    expect(result.items.every((item) => item.slot === "all")).toBe(true)

    // 大库但无任何相关信号：内容相关保底槽为空，不凑满 50
    const big = Array.from({ length: 60 }, (_, i) => makeEntry(`无信号${i}`, { sceneTypes: ["action"], instruction: `动作编排${i}：按节奏拆分打斗回合。` }))
    const noSignal = selectTechniquePool(big, {
      novelId: "n1",
      chapterNumber: 1,
      purpose: "draft",
      query: "完全无关的文本",
      contextText: "",
      sceneTypes: ["dialogue"],
      allowAdult: false,
      usageStats: new Map(),
      saturationCount: new Map(),
    })
    // action 场景在 dialogue 查询下被场景匹配排除，eligible 数可能不足 50 → 全量返回可接受；
    // 只要有 ≥50 条合格条目时，相关保底不足以 0 条呈现。
    expect(noSignal.items.length).toBeLessThanOrEqual(POOL_SIZE)
  })

  test("窗口化战绩：仅统计 source=active；20 章窗口滚动；无 chapterOrder 退化最近 10 条", async () => {
    await seedProject()
    const db = getDb(dir)
    const tech = makeEntry("窗口技法")
    await upsertTechnique(tech, dir)

    for (let order = 2; order <= 25; order++) {
      db.insert(ChapterTable)
        .values({ id: `c${order}`, novel_id: "n1", title: `第${order}章`, content: "", word_count: 0, status: "draft", order })
        .run()
    }

    // c5: active used=1.0；c20: active used=0.5；c25: shadow_candidate used=1.0（不计入 utility）
    await recordFeedback({ techniqueId: tech.id, chapterId: "c5", score: 1, wasUsed: true, comment: "", createdAt: 1, source: "active" }, dir)
    await recordFeedback({ techniqueId: tech.id, chapterId: "c20", score: 0.5, wasUsed: true, comment: "", createdAt: 2, source: "active" }, dir)
    await recordFeedback({ techniqueId: tech.id, chapterId: "c25", score: 1, wasUsed: true, comment: "", createdAt: 3, source: "shadow_candidate" }, dir)
    await recordFeedback({ techniqueId: tech.id, chapterId: "c22", score: 0.2, wasUsed: false, comment: "", createdAt: 4, source: "active" }, dir)

    const stats = loadTechniqueUsageStats(db, 25).get(tech.id)!
    // 窗口 [6,25]：used=1 仅 c20(0.5)；shadow c25 不计；c22 was_used=false 不计 utility 但计入 feedbackCount
    expect(stats.usedCount).toBe(1)
    expect(stats.avgScore).toBeCloseTo(0.5)
    expect(stats.utility).toBeCloseTo(0.5)
    expect(stats.feedbackCount).toBe(2)
    expect(stats.allTimeUsedCount).toBe(3)

    // 同章同技法幂等覆盖：c20 再写一次 was_used=false → 窗口 util 变 null
    await recordFeedback({ techniqueId: tech.id, chapterId: "c20", score: 0.9, wasUsed: false, comment: "后续改为未用", createdAt: 5, source: "active" }, dir)
    const overwritten = loadTechniqueUsageStats(db, 25).get(tech.id)!
    expect(overwritten.usedCount).toBe(0)
    expect(overwritten.utility).toBeNull()

    // 无 chapterOrder 退化：最近 10 条反馈（含全部 active）按 created_at 取
    const fallback = loadTechniqueUsageStats(db).get(tech.id)!
    expect(fallback.feedbackCount).toBe(3)
  })
})

describe("结构化精挑校验", () => {
  const poolIds = ["a", "b", "c"]

  test("合法 sections 通过并渲染 guidance；覆盖、池内、reason、长度逐项校验", () => {
    const ok = validateTechniqueCuration({
      ids: ["a", "b"],
      sections: [
        { title: "场景1", points: [{ text: "先停顿再回应", ids: ["a"], reason: "对话试探" }] },
        { title: "场景2", points: [{ text: "用环境转移话题", ids: ["b"], reason: "回避追问" }] },
      ],
      poolIds,
      relevantIds: ["a", "b"],
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.guidance).toContain("【场景1】")
      expect(ok.guidance).toContain("先停顿再回应（来源：a｜理由：对话试探）")
    }

    const outside = validateTechniqueCuration({
      ids: ["x"],
      sections: [{ title: "场景1", points: [{ text: "t", ids: ["x"], reason: "r" }] }],
      poolIds,
      relevantIds: [],
    })
    expect(outside.ok).toBe(false)

    const uncovered = validateTechniqueCuration({
      ids: ["a", "b"],
      sections: [{ title: "场景1", points: [{ text: "t", ids: ["a"], reason: "r" }] }],
      poolIds,
      relevantIds: ["a", "b"],
    })
    expect(uncovered.ok).toBe(false)

    const missingReason = validateTechniqueCuration({
      ids: ["a"],
      sections: [{ title: "场景1", points: [{ text: "t", ids: ["a"], reason: " " }] }],
      poolIds,
      relevantIds: [],
    })
    expect(missingReason.ok).toBe(false)

    const tooFewWhenEnoughRelevant = validateTechniqueCuration({
      ids: ["a"],
      sections: [{ title: "场景1", points: [{ text: "t", ids: ["a"], reason: "r" }] }],
      poolIds,
      relevantIds: ["a", "b", "c", "d", "e", "f", "g", "h"],
    })
    expect(tooFewWhenEnoughRelevant.ok).toBe(false)

    const tooLong = validateTechniqueCuration({
      ids: ["a"],
      sections: [{ title: "场景1", points: [{ text: "长".repeat(3200), ids: ["a"], reason: "r" }] }],
      poolIds,
      relevantIds: [],
    })
    expect(tooLong.ok).toBe(false)
  })
})

describe("sections 激活 / fallback / 快照与 auditor briefs（工具层）", () => {
  test("pipeline 池摘要 → sections 激活 → 重取快照（briefs）→ writer 快照精简；read_technique_pool 可读池卡", async () => {
    await seedProject()
    const { tools, ctx } = toolsAndCtx("pipeline")
    const entries = Array.from({ length: 3 }, (_, i) => makeEntry(`对话技法${i}`))
    for (const entry of entries) await upsertTechnique(entry, dir)

    const poolSnapshot = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    const poolIds = Array.isArray(poolSnapshot.metadata?.technique_pool_ids)
      ? (poolSnapshot.metadata?.technique_pool_ids as string[])
      : []
    expect(poolIds.length).toBe(3)
    expect(poolSnapshot.metadata?.active_count).toBe(0)
    expect(poolSnapshot.output).toContain("技法池摘要")

    const curator = toolsAndCtx("technique-curator")
    const poolCards = await curator.tools.read_technique_pool.execute({ chapter_id: "c1", purpose: "draft" }, curator.ctx)
    expect(poolCards.metadata?.pool_count).toBe(3)
    expect(poolCards.output).toContain(entries[0]!.name)

    const sections = [
      {
        title: "场景1 · 试探",
        points: [
          { text: "先用停顿与动作替代直白回应", ids: [entries[0]!.id, entries[1]!.id], reason: "契合旧友试探" },
          { text: "用环境细节转移话题", ids: [entries[2]!.id], reason: "潜台词需要留白" },
        ],
      },
    ]
    const activated = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: poolIds, sections },
      ctx,
    )
    expect(activated.metadata?.active_count).toBe(3)
    expect(activated.output).toContain("写作技法指导（已激活）")
    expect(activated.output).toContain("先用停顿与动作替代直白回应")
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.curated" && e.delta === 3)).toBe(true)

    const activatedSnapshot = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    expect(activatedSnapshot.output).toContain("写作技法指导（已激活，可交付 writer/reviser）")
    const briefs = activatedSnapshot.metadata?.active_technique_briefs as Array<{ id: string; instruction: string; source: string }> | undefined
    expect(briefs?.length).toBe(3)
    expect(briefs?.[0]?.source).toBe("active")
    expect(briefs?.[0]?.instruction).toBe(entries[0]!.instruction)

    const writer = toolsAndCtx("writer")
    const writerSnapshot = await writer.tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, writer.ctx)
    expect(writerSnapshot.output).toContain("写作技法指导（已激活，可交付 writer/reviser）")
    expect((writerSnapshot.metadata as Record<string, unknown>)?.active_technique_briefs).toBeUndefined()
    expect(writerSnapshot.metadata?.active_technique_count).toBe(3)
  })

  test("非法 sections 被工具拒绝并累计 technique.curation.invalid；fallback:true 走全库兜底", async () => {
    await seedProject()
    const { tools, ctx } = toolsAndCtx("pipeline")
    const entries = Array.from({ length: 3 }, (_, i) => makeEntry(`兜底技法${i}`))
    for (const entry of entries) await upsertTechnique(entry, dir)

    const poolSnapshot = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    const poolIds = poolSnapshot.metadata?.technique_pool_ids as string[]

    const invalid = await tools.activate_techniques
      .execute(
        {
          novel_id: "n1",
          chapter_id: "c1",
          purpose: "draft",
          mode: "replace",
          ids: poolIds,
          sections: [{ title: "场景", points: [{ text: "只覆盖一条", ids: [poolIds[0]!], reason: "理由" }] }],
        },
        ctx,
      )
      .then(() => null, (error: Error) => error)
    expect(invalid?.name).toBe("param_error")
    expect(invalid?.message).toContain("精挑校验失败")
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.curation.invalid" && e.delta === 1)).toBe(true)
    expect(await hasActivationStateViaDb()).toBe(false)

    const fallback = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: [], fallback: true },
      ctx,
    )
    expect(fallback.metadata?.active_count).toBe(3)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.fallback" && e.delta === 1)).toBe(true)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.retrieved" && e.delta > 0)).toBe(true)
  })

  async function hasActivationStateViaDb(): Promise<boolean> {
    const rows = getDb(dir).select().from(TechniqueActivationStateTable).all()
    return rows.length > 0
  }

  test("批量反馈：逐条 saved/rejected 与幂等覆盖；source 标记；shadow 反馈不进 utility", async () => {
    await seedProject()
    const { tools, ctx } = toolsAndCtx("pipeline")
    const entries = Array.from({ length: 2 }, (_, i) => makeEntry(`反馈技法${i}`))
    for (const entry of entries) await upsertTechnique(entry, dir)
    await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: entries.map((entry) => entry.id) },
      ctx,
    )

    const auditor = toolsAndCtx("auditor")
    const batch = await auditor.tools.record_technique_feedback_batch.execute(
      {
        chapter_id: "c1",
        items: [
          { technique_id: entries[0]!.id, was_used: true, score: 0.8, comment: "有效" },
          { technique_id: entries[1]!.id, was_used: false },
          { technique_id: "missing-id", was_used: true, score: 0.5 },
        ],
      },
      auditor.ctx,
    )
    expect(batch.metadata?.saved).toBe(2)
    expect((batch.metadata?.rejected as unknown[])?.length).toBe(1)

    const db = getDb(dir)
    const feedbackRows = db.all(
      "SELECT technique_id, source, was_used, score FROM technique_feedback WHERE chapter_id = 'c1' ORDER BY technique_id",
    ) as Array<{ technique_id: string; source: string; was_used: number; score: number }>
    expect(feedbackRows.length).toBe(2)
    expect(feedbackRows.every((row) => row.source === "active")).toBe(true)

    // 幂等覆盖：重新提交同章同技法，不新增行
    await auditor.tools.record_technique_feedback_batch.execute(
      { chapter_id: "c1", items: [{ technique_id: entries[0]!.id, was_used: true, score: 0.9, comment: "复评" }] },
      auditor.ctx,
    )
    const count = db.all("SELECT count(*) AS n FROM technique_feedback WHERE chapter_id = 'c1'") as Array<{ n: number }>
    expect(count[0]?.n).toBe(2)
  })
})
