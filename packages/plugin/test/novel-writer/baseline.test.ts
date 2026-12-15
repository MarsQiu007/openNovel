import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import {
  ChapterSummaryTable,
  ChapterTable,
  CharacterStateTable,
  CharacterTable,
  closeDb,
  getDb,
  NovelTable,
  parseCharacterProfile,
  serializeCharacterProfile,
  StyleGuideTable,
  TechniqueTable,
} from "../../src/novel-writer/session-store.js"
import {
  applyContinuationBaseline,
  BASELINE_CORPUS_CHAR_CAP,
  buildContinuationBaselinePrompt,
  distillContinuationBaseline,
  rescopeTechniques,
} from "../../src/novel-writer/baseline.js"

const NOVEL = "novel-baseline"
const ANCHOR_TEXT = "夜色沉沉，长街尽头只余一盏孤灯。他没有回头，脚步声却一步比一步清晰。"
const QUOTE_TEXT = "「走吧，天亮之前必须出城。」"

let projectDir: string
let db: ReturnType<typeof getDb>

beforeEach(() => {
  projectDir = join(tmpdir(), "baseline-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  db = getDb(projectDir)
  db.insert(NovelTable).values({ id: NOVEL, title: "长街孤灯", genre: "历史", synopsis: "一个信使的逃亡" }).run()
  for (let i = 1; i <= 5; i++) {
    db.insert(ChapterTable).values({
      id: `ch-${i}`,
      novel_id: NOVEL,
      title: `第${i}章`,
      order: i,
      content: i === 5 ? `${ANCHOR_TEXT}${QUOTE_TEXT}` : `第${i}章正文。`.repeat(50),
      word_count: 500,
    }).run()
  }
  db.insert(CharacterTable).values({
    id: "char-shen",
    novel_id: NOVEL,
    name: "沈默",
    role: "主角",
    description: "沉默的信使",
    profile: serializeCharacterProfile({ speech: "话极少，句短" }),
  }).run()
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件句柄延迟
  }
})

const llmOutput = JSON.stringify({
  style: {
    tone: "冷峻克制",
    pov: "第三人称限知",
    tense: "过去时",
    rules: { 句式节奏: "短句为主，动作干净利落", 对话占比: "低，点到即止", 叙事腔调: "白描，不煽情" },
    anchors: [
      { chapter_order: 5, excerpt: ANCHOR_TEXT },
      { chapter_order: 5, excerpt: "这是模型编造的根本不存在的原文段落，应当被系统丢弃。" },
    ],
  },
  characters: [
    {
      name: "沈默",
      appearance: "左眉有疤",
      speech: "滔滔不绝，长篇大论",
      tone: "平静低沉",
      personality: "隐忍重诺",
      mannerism: "握缰绳时指节发白",
      quote: QUOTE_TEXT,
    },
  ],
  final_states: [{ name: "沈默", location: "长街尽头", mood: "警觉", summary: "决定天亮前出城", active: true }],
})

describe("全书续写基线蒸馏", () => {
  test("语料不超过硬上限且包含首末章抽样", () => {
    for (let i = 1; i <= 5; i++) {
      db.update(ChapterTable).set({ content: `第${i}章。` + "长".repeat(20000) }).where(eq(ChapterTable.id, `ch-${i}`)).run()
    }
    const ctx = buildContinuationBaselinePrompt(db, NOVEL)
    expect(ctx).not.toBeNull()
    expect(ctx!.corpusChars).toBeLessThanOrEqual(BASELINE_CORPUS_CHAR_CAP)
    expect(ctx!.prompt).toContain("第1章")
    expect(ctx!.prompt).toContain("第5章")
    expect(ctx!.missingSummaryChapters).toEqual([1, 2, 3, 4, 5])
  })

  test("多角色长档案 + 长摘要 + 密集逐章线索时总语料仍严格不超过 16000 字", () => {
    const fullProfile = serializeCharacterProfile({
      appearance: "容貌特征".repeat(30),
      speech: "说话习惯".repeat(30),
      tone: "语气特点".repeat(30),
      personality: "个性描述".repeat(30),
      mannerism: "习惯动作".repeat(30),
    })
    for (let i = 0; i < 19; i++) {
      db.insert(CharacterTable).values({
        id: `char-extra-${i}`,
        novel_id: NOVEL,
        name: `配角${i}`,
        role: "配角",
        description: "背景描述".repeat(40),
        profile: fullProfile,
      }).run()
    }
    for (let i = 1; i <= 5; i++) {
      db.insert(ChapterSummaryTable).values({
        id: `sum-${i}`,
        chapter_id: `ch-${i}`,
        summary: "本章详细摘要".repeat(40),
        key_events: JSON.stringify(["事件".repeat(40)]),
        char_changes: "[]",
        baseline_clues: JSON.stringify({
          profile_clues: Array.from({ length: 6 }, (_, j) => ({
            name: `角色${i}-${j}`,
            speech: "语癖线索".repeat(15),
            tone: "语气线索".repeat(15),
            personality: "个性线索".repeat(15),
          })),
          style_clues: Array.from({ length: 4 }, () => "文风线索".repeat(20)),
        }),
      }).run()
    }
    const ctx = buildContinuationBaselinePrompt(db, NOVEL)
    expect(ctx).not.toBeNull()
    expect(ctx!.corpusChars).toBeLessThanOrEqual(BASELINE_CORPUS_CHAR_CAP)
    expect(ctx!.prompt).toContain("第1章")
    expect(ctx!.prompt).toContain("第5章")
  })

  test("可追溯锚点与台词落库，编造内容被丢弃；既有维度不被覆盖", async () => {
    const result = await distillContinuationBaseline(db, NOVEL, async () => llmOutput)
    expect(result?.anchorsWritten).toBe(1)
    expect(result?.anchorsDropped).toBe(1)
    expect(result?.quotesDropped).toBe(0)

    const style = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, NOVEL)).get()
    expect(style?.tone).toBe("冷峻克制")
    expect(JSON.parse(style?.anchors ?? "[]")).toHaveLength(1)

    const char = db.select().from(CharacterTable).where(eq(CharacterTable.id, "char-shen")).get()
    const profile = parseCharacterProfile(char?.profile)
    expect(profile.speech).toBe("话极少，句短")
    expect(profile.personality).toBe("隐忍重诺")
    expect(profile.extensions?.["代表台词"]).toBe(QUOTE_TEXT)

    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, "ch-5")).all()
    expect(states).toHaveLength(1)
    expect(states[0].location).toBe("长街尽头")

    // 人工修改基调与一条 AI 规则后重跑：人工修改保留，未改动的 AI 规则更新，状态不重复
    db.update(StyleGuideTable)
      .set({ tone: "人工改成苍凉", rules: { 句式节奏: "人工改成排比铺陈", 对话占比: "低，点到即止" } })
      .where(eq(StyleGuideTable.novel_id, NOVEL))
      .run()
    const second = JSON.parse(llmOutput)
    second.style.tone = "AI想改成热血"
    second.style.rules.句式节奏 = "AI想改成长句"
    second.style.rules.描写密度 = "新增的环境描写规则"
    applyContinuationBaseline(db, NOVEL, JSON.stringify(second), buildContinuationBaselinePrompt(db, NOVEL)!)

    const after = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, NOVEL)).get()
    expect(after?.tone).toBe("人工改成苍凉")
    const rules = after?.rules as Record<string, string>
    expect(rules.句式节奏).toBe("人工改成排比铺陈")
    expect(rules.对话占比).toBe("低，点到即止")
    expect(rules.描写密度).toBe("新增的环境描写规则")
    expect(db.select().from(CharacterStateTable).where(eq(CharacterStateTable.chapter_id, "ch-5")).all()).toHaveLength(1)
  })
})

describe("存量技法内容性质重判", () => {
  test("分批重判且保留证据/状态/置信度/使用次数，重跑幂等", async () => {
    const now = Date.now()
    for (let i = 0; i < 12; i++) {
      db.insert(TechniqueTable).values({
        id: `tech-${i}`,
        novel_id: null,
        name: i === 11 ? "情色场景节奏" : `通用写法${i}`,
        principle: "原理",
        instruction: i === 11 ? "专门描写床笫之欢的节奏" : "通用叙事节奏控制",
        level: "paragraph",
        scope: "adult",
        status: "verified",
        confidence: 0.8,
        usage_count: 3,
        evidence: JSON.stringify([{ excerpt: "证据", annotation: "注" }]),
        created_at: now,
        updated_at: now,
      }).run()
    }
    const batches: number[] = []
    const result = await rescopeTechniques(db, NOVEL, async (prompt) => {
      const match = /候选列表：\n([\s\S]*?)\n只输出/.exec(prompt)
      if (!match) throw new Error("未找到候选列表")
      const parsed = JSON.parse(match[1]) as Array<{ id: string }>
      batches.push(parsed.length)
      return JSON.stringify(parsed.map((p) => ({ id: p.id, scope: p.id === "tech-11" ? "adult" : "general" })))
    }, { directory: projectDir })

    expect(batches).toEqual([10, 2])
    expect(result).toEqual({ reviewed: 12, changedToGeneral: 11, keptAdult: 1, remaining: 0 })

    const adult = db.select().from(TechniqueTable).where(eq(TechniqueTable.id, "tech-11")).get()
    expect(adult?.scope).toBe("adult")
    expect(adult?.scope_reviewed_at).not.toBeNull()
    const general = db.select().from(TechniqueTable).where(eq(TechniqueTable.id, "tech-0")).get()
    expect(general?.scope).toBe("general")
    expect(general?.status).toBe("verified")
    expect(general?.confidence).toBe(0.8)
    expect(general?.usage_count).toBe(3)
    expect(general?.evidence).toContain("证据")

    const again = await rescopeTechniques(db, NOVEL, async () => {
      throw new Error("不应再次调用 LLM")
    }, { directory: projectDir })
    expect(again.reviewed).toBe(0)
  })
})
