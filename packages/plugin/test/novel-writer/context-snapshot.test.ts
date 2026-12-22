

import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import { closeDb, createWorldEntry, getDb, NovelTable, StyleGuideTable } from "@opennovel-ai/novel-store"
import {
  assembleSnapshot,
  formatSnapshotToolOutput,
  STYLE_GUIDE_TRUNCATED_HINT,
  styleGuideRuleLines,
} from "../../src/novel-writer/context.js"

let dir: string

beforeEach(() => {
  dir = join(tmpdir(), `novel-snapshot-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(dir, { recursive: true })
})

afterEach(() => {
  closeDb(dir)
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 下 DB 文件句柄释放有延迟，尽力清理即可
  }
})

async function seedNovel(novelId: string) {
  const db = getDb(dir)
  await db.insert(NovelTable).values({ id: novelId, title: "测试", genre: "科幻", synopsis: "" }).run()
}

describe("assembleSnapshot 世界观导览", () => {
  test("快照包含世界观条目的分类与标题", async () => {
    await seedNovel("novel-1")
    await createWorldEntry("novel-1", "地理", "风息城", "正文", dir)
    await createWorldEntry("novel-1", "势力", "旧议会", "正文", dir)

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.worldEntries).toEqual([
      expect.objectContaining({ category: "地理", title: "风息城", content: "正文" }),
      expect.objectContaining({ category: "势力", title: "旧议会", content: "正文" }),
    ])
  })

  test("无世界观条目时 worldEntries 为空数组", async () => {
    await seedNovel("novel-1")
    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot!.worldEntries).toEqual([])
  })
})

// ── 2.1 回归测试：快照工具输出的技法候选序列化（防序列化断点复发） ──

describe("formatSnapshotToolOutput 技法候选", () => {
  test("候选非空时输出含候选段落（id/名称/指令）与 metadata 计数", async () => {
    await seedNovel("novel-1")
    const { upsertTechnique } = await import("../../src/novel-writer/technique-store.js")
    await upsertTechnique(
      {
        id: "tech_regress_1",
        name: "停顿暗示拒绝",
        principle: "原则",
        instruction: "写紧张对话时插入微小动作",
        sceneTypes: ["dialogue"],
        level: "paragraph",
        evidence: [],
        commonMisuse: "",
        confidence: 0.8,
        status: "verified",
        embedding: null,
        usageCount: 0,
        lastUsedAt: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      dir,
    )

    // synopsis 含"对话" → 场景 dialogue → 命中技法
    const db = getDb(dir)
    await db
      .update(NovelTable)
      .set({ synopsis: "一场关于信任的对话" })
      .where(eq(NovelTable.id, "novel-1"))
      .run()

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.techniques.length).toBe(1)

    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).toContain("技法候选")
    expect(result.output).toContain("tech_regress_1")
    expect(result.output).toContain("停顿暗示拒绝")
    expect(result.output).toContain("写紧张对话时插入微小动作")
    expect(result.metadata.technique_count).toBe(1)
  })

  test("候选为空时不输出候选段落", async () => {
    await seedNovel("novel-1")
    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).not.toContain("技法候选")
    expect(result.metadata.technique_count).toBe(0)
  })
})

// ── formatSnapshotToolOutput：未传 activeTechniques 时只输出未激活候选段 ──

import { upsertTechnique } from "../../src/novel-writer/technique-store.js"
import type { TechniqueEntry } from "../../src/novel-writer/technique.js"

function makeEntry(id: string, name: string, confidence: number, instructionLen = 30, instruction?: string): TechniqueEntry {
  return {
    id,
    name,
    principle: "原则",
    instruction: instruction ?? `${name}：写对话时插入一个具体动作${"A".repeat(instructionLen)}`,
    sceneTypes: ["dialogue"],
    level: "paragraph",
    evidence: [],
    commonMisuse: "",
    confidence,
    status: "verified",
    embedding: null,
    usageCount: 0,
    lastUsedAt: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

describe("formatSnapshotToolOutput 统一 shadow 输出", () => {
  test("候选非空时只输出 shadow 候选段，不再产出写作技法指导段", async () => {
    await seedNovel("novel-1")
    await getDb(dir).update(NovelTable).set({ synopsis: "对话" }).where(eq(NovelTable.id, "novel-1")).run()
    await upsertTechnique(makeEntry("tech_high", "高分技法", 0.8), dir)
    await upsertTechnique(makeEntry("tech_low", "低分技法", 0.5), dir)

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })

    // 未传 activeTechniques 时只见未激活候选段；已激活推荐由注入层单独传入
    expect(result.output).toContain("技法候选")
    expect(result.output).toContain("tech_high")
    expect(result.output).toContain("tech_low")
    expect(result.output).not.toContain("写作技法指导")
    expect(result.output).not.toContain("原样传递给 writer")
  })
})

describe("formatSnapshotToolOutput 注入层输出", () => {
  test("注入开启时分离已激活推荐与最多 5 条未激活候选，metadata 对齐", async () => {
    await seedNovel("novel-1")
    const instructions = [
      "遇到平淡对白时插入一个小动作来暗示人物真实态度",
      "在争执升级前先写一次沉默让潜台词浮出水面",
      "用屋内光线和温度变化折射角色难以启齿的情绪",
      "在两段之间留出时间跳跃并用声音意象承接场景",
      "把关键线索拆成两次对话以延长悬念并回收伏笔",
      "用不同语速和称呼习惯区分同时出场的人物",
      "把结尾停在问题尚未得到回答的一刻形成钩子",
      "在动作高潮前先写一次选择让转折具有因果依据",
    ]
    for (let i = 0; i < 8; i++) {
      await upsertTechnique(makeEntry(`tech_rec_${i}`, `推荐技法${i}`, 0.8, 0, instructions[i]), dir)
    }
    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    const active = snapshot!.techniques.slice(0, 3)
    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] }, {
      injectionEnabled: true,
      activeTechniques: active,
      contentNature: "general",
    })
    expect(result.output).toContain("本章推荐技法（已激活，可交付 writer/reviser）")
    expect(result.output).toContain("技法候选（未激活")
    expect(result.metadata.injection_enabled).toBe(true)
    expect(result.metadata.active_technique_count).toBe(3)
    expect(result.metadata.active_technique_ids).toEqual(active.map((item) => item.entry.id))
    expect(result.metadata.candidate_count).toBe(5)
    expect(result.metadata.content_nature).toBe("general")
    expect(result.output).not.toContain("shadow mode")
  })

  test("hideTechniques 时 writer/reviser 看不到任何技法内容与数量", async () => {
    await seedNovel("novel-1")
    await upsertTechnique(makeEntry("tech_hidden", "隐藏技法", 0.8), dir)
    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] }, {
      injectionEnabled: false,
      activeTechniques: snapshot!.techniques.slice(0, 1),
      hideTechniques: true,
    })
    expect(result.output).not.toContain("技法")
    expect(result.metadata.candidate_count).toBe(0)
    expect(result.metadata.active_technique_count).toBe(0)
    expect(result.metadata.active_technique_ids).toEqual([])
    expect(result.metadata.technique_count).toBe(0)
  })

  test("模型可见文本包含运行时开关与 active_technique_briefs 原文，而不只在 metadata", async () => {
    await seedNovel("novel-1")
    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] }, {
      injectionEnabled: true,
      contentNature: "general",
      activatedTechniques: [{ id: "tech_x", name: "示例技法" }],
      activeTechniqueBriefs: [
        { id: "tech_x", name: "示例技法", instruction: "完整指令：先停顿时再开口。", source: "active" },
      ],
    })

    expect(result.output).toContain("injection_enabled: true")
    expect(result.output).toContain("content_nature: general")
    expect(result.output).toContain("active_technique_briefs")
    expect(result.output).toContain("完整指令：先停顿时再开口。")
    expect(result.metadata.active_technique_briefs?.[0]?.instruction).toBe("完整指令：先停顿时再开口。")
  })
})
describe("formatSnapshotToolOutput 风格规则", () => {
  async function seedStyleGuide(novelId: string, rules: unknown) {
    await getDb(dir)
      .insert(StyleGuideTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        rules,
        tone: "冷峻",
        pov: "第三人称",
        tense: "过去时",
      })
      .run()
  }

  test("历史嵌套 rules 归一化后逐条渲染规则行", async () => {
    await seedNovel("novel-1")
    await seedStyleGuide("novel-1", {
      异能体系: { 等级严格: "三级" },
      禁用手法: ["总结式收尾"],
    })

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot!.styleGuideTruncated).toBe(false)
    expect(snapshot!.styleGuide!.rules).toEqual({
      "异能体系.等级严格": "三级",
      "禁用手法.0": "总结式收尾",
    })

    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).toContain("风格：基调=冷峻 视角=第三人称 时态=过去时")
    expect(result.output).toContain("风格规则：")
    expect(result.output).toContain("- 异能体系.等级严格: 三级")
    expect(result.output).toContain("- 禁用手法.0: 总结式收尾")
    expect(result.output).not.toContain("[object Object]")
  })

  test("规则为空时不渲染规则段", async () => {
    await seedNovel("novel-1")
    await seedStyleGuide("novel-1", {})

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).toContain("风格：基调=冷峻 视角=第三人称 时态=过去时")
    expect(result.output).not.toContain("风格规则：")
  })
})

describe("styleGuideRuleLines", () => {
  test("空规则不产生规则行；截断时为规则行附查询提示", () => {
    expect(styleGuideRuleLines({ rules: {}, tone: "", pov: "", tense: "" }, false)).toEqual([])
    expect(styleGuideRuleLines({ rules: { 节奏: "张弛有度" }, tone: "", pov: "", tense: "" }, true)).toEqual([
      "风格规则：",
      "- 节奏: 张弛有度",
      STYLE_GUIDE_TRUNCATED_HINT,
    ])
  })
})

// ── chapter-length-range：快照「目标字数」行两态渲染（区间双向 / 仅下限） ──

describe("formatSnapshotToolOutput 目标字数行", () => {
  async function seedStyleGuide(novelId: string, rules: Record<string, string>) {
    await getDb(dir)
      .insert(StyleGuideTable)
      .values({
        id: crypto.randomUUID(),
        novel_id: novelId,
        rules,
        tone: "",
        pov: "",
        tense: "",
      })
      .run()
  }

  test("有上限：渲染区间双向拒绝文案与快照字段", async () => {
    await seedNovel("novel-1")
    await seedStyleGuide("novel-1", { chapter_length: "2000", chapter_length_max: "5000" })

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot!.targetWordCount).toBe(2000)
    expect(snapshot!.targetWordCountMax).toBe(5000)
    // 未忽略时恒在场布尔 false（渲染侧 absent/false 同为无注明）
    expect(snapshot!.targetWordCountMaxIgnored).toBe(false)

    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).toContain("目标字数：每章下限 2000 / 上限 5000 字")
    expect(result.output).toContain("正文必须在 2000–5000 字区间内")
    expect(result.output).not.toContain("上限非法已忽略")
  })

  test("无上限：渲染仅下限文案，不出现非法注明", async () => {
    await seedNovel("novel-1")
    await seedStyleGuide("novel-1", { chapter_length: "2000" })

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot!.targetWordCount).toBe(2000)
    expect(snapshot!.targetWordCountMax).toBeNull()

    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).toContain("目标字数：每章至少 2000 字，不设上限")
    expect(result.output).toContain("剧情需要时可以写长，但严禁注水凑数")
    expect(result.output).not.toContain("上限非法已忽略")
  })

  test("上限 ≤ 下限：按不设上限渲染并注明非法已忽略", async () => {
    await seedNovel("novel-1")
    await seedStyleGuide("novel-1", { chapter_length: "2000", chapter_length_max: "1500" })

    const snapshot = await assembleSnapshot("novel-1", 0, dir)
    expect(snapshot!.targetWordCountMax).toBeNull()
    expect(snapshot!.targetWordCountMaxIgnored).toBe(true)

    const result = formatSnapshotToolOutput(snapshot!, { hooks: [] })
    expect(result.output).toContain("目标字数：每章至少 2000 字，不设上限（上限非法已忽略，按不设上限执行）")
    expect(result.output).not.toContain("下限 2000 / 上限")
  })
})
