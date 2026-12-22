import { describe, test, expect, afterEach } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import {
  closeDb,
  createCharacter,
  getDb,
  ChapterTable,
  NovelTable,
  TechniqueTable,
  tagNovelSession,
} from "../../src/novel-writer/session-store.js"
import { upsertTechnique } from "../../src/novel-writer/technique-store.js"
import { hasActivationState } from "../../src/novel-writer/technique-activation.js"
import { readMetrics } from "../../src/novel-writer/evaluate/metrics.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"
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

let counter = 0
function makeTechnique(name: string, overrides?: Partial<TechniqueEntry>): TechniqueEntry {
  counter += 1
  const id = `tech_tool_${counter}`
  return {
    id,
    name: `${name}-${counter}`,
    principle: `原则：${name}`,
    instruction: `写紧张对话时用动作与停顿表现${name}，不要直接说明人物情绪。`,
    sceneTypes: ["dialogue"],
    level: "dialogue",
    evidence: [
      {
        sourceTitle: "示例书",
        sourceLocation: "第1章",
        excerpt: "他停下筷子，没有立刻回答。",
        annotation: "停顿暗示拒绝",
      },
    ],
    commonMisuse: "动作过多，打断对话节奏",
    whenToUse: "对话显得直白时",
    problemTags: ["对话平淡", "潜台词不足"],
    confidence: 0.7,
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

async function seedBase(options?: { adult?: boolean; injection?: boolean }): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "technique-tools-"))
  mkdirSync(join(dir, ".novel"), { recursive: true })
  if (options?.injection === false) {
    writeFileSync(join(dir, ".novel", "config.json"), JSON.stringify({ technique_injection: false }))
  }
  const db = getDb(dir)
  db.insert(NovelTable)
    .values({
      id: "n1",
      title: "主书",
      genre: "科幻",
      synopsis: "全书围绕一场激烈冲突展开",
      content_nature: options?.adult ? "adult" : "general",
    })
    .run()
  db.insert(NovelTable).values({ id: "n2", title: "空书", genre: "科幻", synopsis: "" }).run()
  db.insert(ChapterTable)
    .values({
      id: "c1",
      novel_id: "n1",
      title: "暗流",
      outline: "旧友对话交锋，话里埋下悬念",
      content: "",
      word_count: 0,
      status: "outline",
      order: 1,
    })
    .run()
  await tagNovelSession("ses_technique_test", "n1", dir)
}

function stringArray(metadata: Record<string, unknown> | undefined, key: string): string[] {
  const value = metadata?.[key]
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function toolsAndCtx(agent = "pipeline") {
  return {
    tools: createWritingTools(),
    ctx: createToolContext(dir, { agent, sessionID: "ses_technique_test" }),
  }
}

describe("技法工具：快照自动预选与按需激活", () => {
  test("pipeline 无激活状态返回技法池摘要（≤50）、池复用不重复抽样、outline 不激活", async () => {
    await seedBase()
    const { tools, ctx } = toolsAndCtx("pipeline")
    for (let i = 0; i < 10; i++) {
      await upsertTechnique(makeTechnique(`对话技法${i}`, { confidence: 0.9 - i * 0.01 }), dir)
    }

    const outline = await tools.assemble_context_snapshot.execute(
      { novel_id: "n1", chapter_number: 1, purpose: "outline" },
      ctx,
    )
    expect(outline.metadata?.injection_enabled).toBe(true)
    expect(outline.metadata?.active_technique_count).toBe(0)
    expect(await hasActivationState("n1", "c1", "draft", dir)).toBe(false)

    const first = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    expect(first.metadata?.active_technique_count).toBe(0)
    expect(Number(first.metadata?.technique_pool_count)).toBe(10)
    expect(stringArray(first.metadata, "technique_pool_ids").length).toBe(10)
    expect(first.output).toContain("技法池摘要")
    expect(first.output).not.toContain("本章推荐技法")
    expect(first.metadata?.content_nature).toBe("general")
    expect(await hasActivationState("n1", "c1", "draft", dir)).toBe(false)

    const poolSampledSum = () =>
      readMetrics(dir)
        .entries.filter((e) => e.key === "technique.pool_sampled")
        .reduce((sum, e) => sum + e.delta, 0)
    expect(poolSampledSum()).toBe(10)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.auto_selected")).toBe(false)

    // 同章同用途同上下文再次快照：复用池记录，不重复记 pool_sampled、不产生激活
    const second = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    expect(Number(second.metadata?.technique_pool_count)).toBe(10)
    expect(poolSampledSum()).toBe(10)

    // 上下文未变时新入库技法不触发重抽（复用既有池记录）
    await upsertTechnique(makeTechnique("后加高优先技法", { confidence: 0.99, createdAt: Date.now() + 1000 }), dir)
    const third = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    expect(Number(third.metadata?.technique_pool_count)).toBe(10)
  })

  test("大量 unverified 通用技法下仍自动推荐场景相关项，writer 跳过确认后可按问题增补并审计", async () => {
    await seedBase()
    getDb(dir)
      .update(ChapterTable)
      .set({ outline: "旧友在雨夜交谈，话里藏着一个迟迟不揭的谜" })
      .where(eq(ChapterTable.id, "c1"))
      .run()
    const { tools, ctx: writerCtx } = toolsAndCtx("writer")
    for (let i = 0; i < 25; i++) {
      await upsertTechnique(
        makeTechnique(`通用练习${i}`, {
          sceneTypes: ["general"],
          instruction: `第${i}条通用结构练习：调整段落顺序并检查主谓宾关系。`,
          problemTags: [],
          whenToUse: "",
          status: "unverified",
          confidence: 0.5,
          createdAt: 100 + i,
        }),
        dir,
      )
    }
    const dialogueA = makeTechnique("对话停顿甲", {
      sceneTypes: ["dialogue"],
      instruction: "在对话中停顿半拍，让人物用一个具体动作回应压力。",
      problemTags: [],
      whenToUse: "对话变得过于顺畅时",
      status: "unverified",
      confidence: 0.5,
      createdAt: 200,
    })
    const dialogueB = makeTechnique("对话闪避乙", {
      sceneTypes: ["dialogue"],
      instruction: "让人物避开正面回答，借环境细节转移话题。",
      problemTags: [],
      whenToUse: "人物不愿正面回答时",
      status: "unverified",
      confidence: 0.5,
      createdAt: 201,
    })
    const problem = makeTechnique("潜台词追问", {
      sceneTypes: ["general"],
      instruction: "对白留一层未说破的动机，用追问逼出潜台词而不直白解释。",
      problemTags: ["对话平淡", "潜台词不足"],
      whenToUse: "对话显得直白时",
      status: "unverified",
      confidence: 0.5,
      createdAt: 202,
    })
    for (const entry of [dialogueA, dialogueB, problem]) await upsertTechnique(entry, dir)

    const snapshot = await tools.assemble_context_snapshot.execute(
      { novel_id: "n1", chapter_number: 1, purpose: "draft", content_nature: "general" },
      writerCtx,
    )
    expect(snapshot.metadata?.active_count).toBe(2)
    expect(snapshot.output).toContain("写作技法指导（已激活，可交付 writer/reviser）")
    expect(snapshot.output).toContain(dialogueA.name)
    expect(snapshot.output).toContain(dialogueB.name)

    const searched = await tools.search_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", query: "对话平淡缺少潜台词", purpose: "draft" },
      writerCtx,
    )
    expect(searched.output).toContain(problem.name)
    const activated = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "add", ids: [problem.id] },
      writerCtx,
    )
    const activeIds = stringArray(activated.metadata, "active_ids")
    expect(activeIds).toHaveLength(3)
    expect(activeIds).toContain(dialogueA.id)
    expect(activeIds).toContain(dialogueB.id)
    expect(activeIds).toContain(problem.id)

    const { tools: auditorTools, ctx: auditorCtx } = toolsAndCtx("auditor")
    const results = await Promise.all(
      activeIds.map((id) =>
        auditorTools.record_technique_feedback.execute(
          { technique_id: id, chapter_id: "c1", score: 0.8, was_used: true, comment: "已使用" },
          auditorCtx,
        ),
      ),
    )
    expect(results).toHaveLength(3)
  })
  test("pipeline 清空后 writer 再次组装保持为空，不重新建池也不兜底", async () => {
    await seedBase()
    const { tools, ctx } = toolsAndCtx("pipeline")
    for (let i = 0; i < 3; i++) await upsertTechnique(makeTechnique(`待清空${i}`), dir)
    const snapshot = await tools.assemble_context_snapshot.execute({ novel_id: "n1", chapter_number: 1 }, ctx)
    const poolIds = stringArray(snapshot.metadata, "technique_pool_ids")
    expect(poolIds.length).toBe(3)

    const activated = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: poolIds },
      ctx,
    )
    expect(activated.metadata?.active_count).toBe(3)

    const cleared = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: [] },
      ctx,
    )
    expect(cleared.metadata?.active_count).toBe(0)
    expect(await hasActivationState("n1", "c1", "draft", dir)).toBe(true)

    const { ctx: writerCtx } = toolsAndCtx("writer")
    const writerSnapshot = await tools.assemble_context_snapshot.execute(
      { novel_id: "n1", chapter_number: 1, purpose: "draft" },
      writerCtx,
    )
    expect(writerSnapshot.metadata?.active_count).toBe(0)
    expect(writerSnapshot.output).not.toContain("写作技法指导")
    expect(writerSnapshot.output).not.toContain("技法池摘要")
  })

  test("writer 可按问题搜索、读取详情并激活，auditor 反馈同一集合", async () => {
    await seedBase()
    const { tools, ctx: writerCtx } = toolsAndCtx("writer")
    const active = makeTechnique("停顿暗示拒绝", { problemTags: ["对话平淡", "潜台词不足"] })
    const inactive = makeTechnique("无关动作技法", { problemTags: ["战斗节奏"], sceneTypes: ["action"] })
    await upsertTechnique(active, dir)
    await upsertTechnique(inactive, dir)

    const searched = await tools.search_techniques.execute(
      {
        novel_id: "n1",
        chapter_id: "c1",
        query: "对话平淡缺少潜台词",
        purpose: "draft",
        content_nature: "general",
      },
      writerCtx,
    )
    expect(Number(searched.metadata?.count)).toBeGreaterThan(0)
    expect(searched.output).toContain("停顿暗示拒绝")
    expect(searched.output).toContain("问题标签匹配")

    const read = await tools.read_technique.execute(
      { novel_id: "n1", chapter_id: "c1", technique_id: active.id, content_nature: "general" },
      writerCtx,
    )
    expect(read.output).toContain("原则：")
    expect(read.output).toContain("做法：")
    expect(read.output).toContain("避免：")
    expect(read.output).toContain("适用时机：")
    expect(read.output).toContain("问题标签：")
    expect(read.output).toContain("示例书")
    expect(read.output).toContain("反馈：")

    const activated = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: [active.id] },
      writerCtx,
    )
    expect(activated.metadata?.active_ids).toEqual([active.id])
    expect(activated.output).toContain("写作技法指导")
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.activated" && e.delta > 0)).toBe(true)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.activated" && e.delta > 0)).toBe(true)

    const { tools: auditorTools, ctx: auditorCtx } = toolsAndCtx("auditor")
    const noActive = await auditorTools
      .record_technique_feedback.execute(
        { technique_id: inactive.id, chapter_id: "c1", score: 0.5, was_used: false, comment: "未激活" },
        auditorCtx,
      )
      .then(() => null, (error: Error) => error)
    expect(noActive?.name).toBe("state_conflict")
    const feedback = await auditorTools.record_technique_feedback.execute(
      { technique_id: active.id, chapter_id: "c1", score: 0.9, was_used: true, comment: "停顿有效" },
      auditorCtx,
    )
    expect(feedback.output).toContain("was_used=true")
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.feedback.used" && e.delta === 1)).toBe(true)
  })

  test("评价与验证指标：feedback.recorded、verified、promoted 各自累计", async () => {
    await seedBase()
    const entry = makeTechnique("可转正技法", { status: "unverified" })
    await upsertTechnique(entry, dir)
    const { tools, ctx } = toolsAndCtx("director")
    await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: [entry.id] },
      ctx,
    )
    const auditor = toolsAndCtx("auditor")
    await auditor.tools.record_technique_feedback.execute(
      { technique_id: entry.id, chapter_id: "c1", score: 0.8, was_used: false, comment: "未体现" },
      auditor.ctx,
    )
    const recorded = readMetrics(dir).entries
    expect(recorded.some((e) => e.key === "technique.feedback.recorded" && e.delta === 1)).toBe(true)
    expect(recorded.some((e) => e.key === "technique.feedback.used")).toBe(false)

    await tools.verify_technique.execute({ novel_id: "n1", technique_id: entry.id }, ctx)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.verified" && e.delta === 1)).toBe(true)

    await tools.promote_technique.execute({ novel_id: "n1", technique_id: entry.id, layer: "book" }, ctx)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.promoted" && e.delta === 1)).toBe(true)
  })

  test("activate 追加超过 20 条拒绝，replace 空集合清空，confirm 兼容别名复用同一语义", async () => {
    await seedBase()
    const { tools, ctx } = toolsAndCtx("pipeline")
    const entries = Array.from({ length: 21 }, (_, i) => makeTechnique(`激活候选${i}`))
    for (const entry of entries) await upsertTechnique(entry, dir)

    await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: entries.slice(0, 20).map((e) => e.id) },
      ctx,
    )
    const overflow = await tools.activate_techniques
      .execute(
        { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "add", ids: [entries[20].id] },
        ctx,
      )
      .then(() => null, (error: Error) => error)
    expect(overflow?.name).toBe("param_error")
    expect(overflow?.message).toContain("超过 20 条")

    const viaAlias = await tools.confirm_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: [entries[0].id] },
      ctx,
    )
    expect(viaAlias.metadata?.active_ids).toEqual([entries[0].id])
    const formatOnly = await tools.confirm_techniques.execute({ novel_id: "n1", ids: [entries[1].id] }, ctx)
    expect(formatOnly.metadata?.active_count).toBe(0)
    expect(formatOnly.metadata?.injected).toBe(1)
  })
})

describe("技法工具：检索分页、分类与 shadow", () => {
  test("问题检索、分页不重不漏、分类浏览与三类空结果", async () => {
    await seedBase()
    const { tools, ctx } = toolsAndCtx("writer")
    const entries = Array.from({ length: 5 }, (_, i) => makeTechnique(`检索技法${i}`))
    for (const entry of entries) await upsertTechnique(entry, dir)

    const first = await tools.search_techniques.execute({ novel_id: "n1", scene_type: "dialogue", limit: 2 }, ctx)
    expect(first.metadata?.count).toBe(2)
    expect(first.metadata?.matched).toBe(5)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.pulled" && e.delta > 0)).toBe(true)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.pulled" && e.delta > 0)).toBe(true)
    const cursorValue = first.metadata?.next_cursor
    const cursor = typeof cursorValue === "string" ? cursorValue : undefined
    expect(cursor).toBeTruthy()
    const second = await tools.search_techniques.execute(
      { novel_id: "n1", scene_type: "dialogue", limit: 2, cursor },
      ctx,
    )
    expect(second.metadata?.count).toBe(2)
    const idsOf = (output: string) => [...output.matchAll(/\[(tech_tool_\d+)\]/g)].map((match) => match[1])
    const seen = [...idsOf(first.output), ...idsOf(second.output)]
    expect(new Set(seen).size).toBe(seen.length)

    const browse = await tools.search_techniques.execute({ novel_id: "n1" }, ctx)
    expect(browse.output).toContain("场景分类：")
    expect(browse.output).toContain("问题标签：")

    const emptyLibrary = await tools.search_techniques.execute({ novel_id: "n2" }, ctx)
    expect(emptyLibrary.output).toContain("本书技法库为空")
    expect(emptyLibrary.metadata?.empty_reason).toBe("library_empty")

    const filteredOut = await tools.search_techniques.execute({ novel_id: "n1", status: "verified", limit: 10 }, ctx)
    expect(filteredOut.metadata?.count).toBeGreaterThan(0)
    const noMatch = await tools.search_techniques.execute({ novel_id: "n1", scene_type: "action" }, ctx)
    expect(noMatch.metadata?.empty_reason).toBe("filtered_out")
    expect(noMatch.output).toContain("过滤条件命中 0 条")

    const noRelevant = await tools.search_techniques.execute({ novel_id: "n1", query: "太空舰队跃迁失败" }, ctx)
    expect(noRelevant.metadata?.empty_reason).toBe("no_relevant")
    expect(noRelevant.output).toContain("未找到与「太空舰队跃迁失败」相关的技法")
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.search.empty" && e.delta > 0)).toBe(true)
    expect(readMetrics(dir).entries.some((e) => e.key === "technique.search.empty" && e.delta > 0)).toBe(true)
  })

  test("technique_injection=false 时 writer/reviser 无指导，pipeline/auditor 仍可 shadow 反馈", async () => {
    await seedBase({ injection: false })
    const entry = makeTechnique("影子候选")
    await upsertTechnique(entry, dir)

    const { tools, ctx: writerCtx } = toolsAndCtx("writer")
    const snapshot = await tools.assemble_context_snapshot.execute(
      { novel_id: "n1", chapter_number: 1, purpose: "draft" },
      writerCtx,
    )
    expect(snapshot.metadata?.injection_enabled).toBe(false)
    expect(snapshot.metadata?.active_count).toBe(0)
    expect(snapshot.output).not.toContain("技法")

    const search = await tools.search_techniques.execute({ novel_id: "n1" }, writerCtx)
    expect(search.metadata?.shadow_mode).toBe(true)
    expect(search.output).toContain("shadow 模式")
    const read = await tools.read_technique.execute({ novel_id: "n1", technique_id: entry.id }, writerCtx)
    expect(read.output).toContain("shadow 模式")
    const activate = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", ids: [entry.id], mode: "replace" },
      writerCtx,
    )
    expect(activate.metadata?.shadow_mode).toBe(true)
    expect(activate.metadata?.active_count).toBe(0)

    const { ctx: pipelineCtx, tools: pipelineTools } = toolsAndCtx("pipeline")
    const pipelineSnapshot = await pipelineTools.assemble_context_snapshot.execute(
      { novel_id: "n1", chapter_number: 1, purpose: "draft" },
      pipelineCtx,
    )
    expect(pipelineSnapshot.metadata?.injection_enabled).toBe(false)
    expect(pipelineSnapshot.output).toContain("技法候选")
    expect(pipelineSnapshot.metadata?.active_technique_count).toBe(0)

    const { ctx: auditorCtx, tools: auditorTools } = toolsAndCtx("auditor")
    const feedback = await auditorTools.record_technique_feedback.execute(
      { technique_id: entry.id, chapter_id: "c1", score: 0.8, was_used: true, comment: "shadow 反馈" },
      auditorCtx,
    )
    expect(feedback.output).toContain("was_used=true")
    expect(feedback.metadata?.was_used).toBe(true)
  })

  test("指标写盘失败不阻断技法检索与激活主流程", async () => {
    await seedBase()
    const entry = makeTechnique("指标失败技法")
    await upsertTechnique(entry, dir)
    writeFileSync(join(dir, ".novel", "evaluate"), "blocked-by-file")
    const { tools, ctx } = toolsAndCtx("writer")
    const search = await tools.search_techniques.execute({ novel_id: "n1" }, ctx)
    expect(Number(search.metadata?.count)).toBeGreaterThan(0)
    const activated = await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", mode: "replace", ids: [entry.id] },
      ctx,
    )
    expect(activated.metadata?.active_count).toBe(1)
  })
  test("内容性质双闸门覆盖搜索、读取、激活与快照，成人书成人章节可放行", async () => {
    await seedBase({ adult: true })
    const general = makeTechnique("通用对话")
    const adult = makeTechnique("成人专用", { scope: "adult" })
    await upsertTechnique(general, dir)
    await upsertTechnique(adult, dir)
    const { tools, ctx } = toolsAndCtx("writer")

    const generalSearch = await tools.search_techniques.execute({ novel_id: "n1" }, ctx)
    expect(generalSearch.output).not.toContain("成人专用")
    const adultSearch = await tools.search_techniques.execute(
      { novel_id: "n1", content_nature: "adult" },
      ctx,
    )
    expect(adultSearch.output).toContain("成人专用")

    const blockedRead = await tools.read_technique
      .execute({ novel_id: "n1", technique_id: adult.id }, ctx)
      .then(() => null, (error: Error) => error)
    expect(blockedRead?.name).toBe("gate_blocked")
    const allowedRead = await tools.read_technique.execute(
      { novel_id: "n1", technique_id: adult.id, content_nature: "adult" },
      ctx,
    )
    expect(allowedRead.output).toContain("成人专用")

    const blockedActivate = await tools.activate_techniques
      .execute({ novel_id: "n1", chapter_id: "c1", purpose: "draft", ids: [adult.id], mode: "replace" }, ctx)
      .then(() => null, (error: Error) => error)
    expect(blockedActivate?.name).toBe("gate_blocked")
    const allowedActivate = await tools.activate_techniques.execute(
      {
        novel_id: "n1",
        chapter_id: "c1",
        purpose: "draft",
        ids: [adult.id],
        mode: "replace",
        content_nature: "adult",
      },
      ctx,
    )
    expect(allowedActivate.metadata?.active_ids).toEqual([adult.id])

    const snapshotGated = await tools.assemble_context_snapshot.execute(
      { novel_id: "n1", chapter_number: 1, purpose: "draft", content_nature: "general" },
      ctx,
    )
    expect(snapshotGated.output).not.toContain("成人专用")
    expect(snapshotGated.metadata?.content_nature).toBe("general")
  })
})

describe("技法工具：成功落库结算", () => {
  test("write_chapter / revise_chapter 成功才累计注入统计，同章同技法只计一次", async () => {
    await seedBase()
    const { tools, ctx } = toolsAndCtx("writer")
    const first = makeTechnique("写章技法")
    const second = makeTechnique("修订技法")
    await upsertTechnique(first, dir)
    await upsertTechnique(second, dir)
    await createCharacter("n1", "主角", "主角", "用于通过首章初始化门禁", undefined, dir)
    await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "draft", ids: [first.id], mode: "replace" },
      ctx,
    )
    const sentence = "风从长街尽头吹来，灯火在窗纸上轻轻摇晃。他把手按在门环上，没有立刻推开。"
    const content = Array.from({ length: 80 }, (_, index) => `${sentence}${index % 7 === 0 ? "雨声渐密。" : ""}`).join("\n\n")
    const written = await tools.write_chapter.execute({ chapter_id: "c1", content }, ctx)
    expect(written.metadata?.injected_techniques).toBe(1)
    const writtenAgain = await tools.write_chapter.execute({ chapter_id: "c1", content: `${content}\n\n夜色更深了。` }, ctx)
    expect(writtenAgain.metadata?.injected_techniques).toBe(0)

    await tools.activate_techniques.execute(
      { novel_id: "n1", chapter_id: "c1", purpose: "revise", ids: [second.id], mode: "replace" },
      ctx,
    )
    const revised = await tools.revise_chapter.execute(
      { chapter_id: "c1", revision: `${content}\n\n远处传来钟声。` },
      ctx,
    )
    expect(revised.metadata?.injected_techniques).toBe(1)

    const db = getDb(dir)
    const rows = db.select().from(TechniqueTable).all()
    expect(rows.find((row) => row.id === first.id)?.usage_count).toBe(1)
    expect(rows.find((row) => row.id === second.id)?.usage_count).toBe(1)
    const injectedMetrics = readMetrics(dir).entries.filter((entry) => entry.key === "technique.injected")
    expect(injectedMetrics.reduce((sum, entry) => sum + entry.delta, 0)).toBe(2)
  })
})
