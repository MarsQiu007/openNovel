/**
 * 导入书籍续写一致性端到端夹具（import-continuation-consistency task 8.1）：
 *
 * 快速拆章（save_chapter_memory）与 AI 拆章（cleaner → import_split_commit）完成导入后，
 * 经 Phase 3 全书基线蒸馏补齐风格指南、原文文风锚点、角色五维档案/代表台词与末章状态；
 * 随后组装续写快照（assembleWriterSnapshot），验证 P1/P2/P4/P7 完整进入写作上下文，
 * 且 writer / auditor 系统指引包含原作风格优先与基线快检硬约束。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import { countWords } from "@opennovel-ai/schema/schema"
import {
  ChapterSummaryTable,
  ChapterTable,
  CharacterStateTable,
  CharacterTable,
  closeDb,
  getDb,
  NovelArchiveTable,
  NovelTable,
  parseCharacterProfile,
  StorySpineEntryTable,
  StyleGuideTable,
} from "../../src/novel-writer/session-store.js"
import { importSplitTools } from "../../src/novel-writer/tools/import-split.js"
import { parseCleanerOutput } from "../../src/novel-writer/cleaner-contract.js"
import { distillContinuationBaseline } from "../../src/novel-writer/baseline.js"
import { upsertTechnique } from "../../src/novel-writer/technique-store.js"
import { assembleWriterSnapshot } from "../../src/novel-writer/recall.js"
import { formatSnapshotToolOutput, STYLE_ANCHOR_HEADER } from "../../src/novel-writer/context.js"
import { writerAgent } from "../../src/novel-writer/agents/writer.js"
import { auditorAgent } from "../../src/novel-writer/agents/auditor.js"
import { createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL_ID = "novel-continuation-e2e"
const ARCHIVE_PATH = `.opennovel/sources/${NOVEL_ID}.txt`

const CH1_TEXT = [
  "雨下了一整夜。沈青梧收剑站在廊下，没有点灯。",
  "「人已经走了。」老掌柜在身后说。",
  "「我知道。」她答。只有三个字，不多一字。",
].join("\n\n")

const CH2_TEXT = [
  "天快亮时，雨停了。青石板上的水映着灰白的天光。",
  "沈青梧把信笺折成四方，压在砚台底下。",
  "「若有人问起，就说没见过我。」",
  "她没有回头，推门走进清晨的薄雾里。",
].join("\n\n")

const ANCHOR_EXCERPT = "天快亮时，雨停了。青石板上的水映着灰白的天光。"
const QUOTE_EXCERPT = "「若有人问起，就说没见过我。」"

let dir: string

beforeEach(() => {
  dir = join(tmpdir(), `continuation-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(dir, ".novel"), { recursive: true })
  mkdirSync(join(dir, ".opennovel", "sources"), { recursive: true })
  const sourceText = ["第一章 雨夜", CH1_TEXT, "第二章 清晨", CH2_TEXT].join("\n\n")
  writeFileSync(join(dir, ARCHIVE_PATH), sourceText, "utf8")

  const db = getDb(dir)
  db.insert(NovelTable).values({
    id: NOVEL_ID,
    title: "青梧录",
    genre: "武侠",
    synopsis: "冷峻克制的武侠故事，以简短对话与留白推进复仇主线",
    split_mode: "ai",
  }).run()
  db.insert(NovelArchiveTable).values({
    id: "archive-e2e",
    novel_id: NOVEL_ID,
    content_hash: "hash-e2e",
    encoding: "utf-8",
    word_count: countWords(sourceText),
    file_path: ARCHIVE_PATH,
    split_cursor: 0,
    force_split_range: 0,
  }).run()
  db.insert(CharacterTable).values([
    { id: "char-shen", novel_id: NOVEL_ID, name: "沈青梧", role: "主角", description: "佩剑的独行剑客" },
    // 无任何 character_states 的配角：验证快照 P1 空状态回退仍纳入
    { id: "char-inn", novel_id: NOVEL_ID, name: "老掌柜", role: "配角", description: "客栈老掌柜，熟知旧事" },
  ]).run()
})

afterEach(() => {
  closeDb(dir)
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件句柄延迟释放
  }
})

describe("导入续写一致性端到端闭环", () => {
  test("AI 拆章 + 快速拆章落库 → Phase 3 基线蒸馏 → 续写快照 P1/P2/P4/P7 与 writer/auditor 指引生效", async () => {
    const ctx = createToolContext(dir, { sessionID: "ses-e2e", messageID: "msg-e2e" })
    const db = getDb(dir)

    // ── 路径 A：AI 拆章（cleaner 产出 chapter_memory → import_split_commit 同事务落库） ──
    const cleaned = parseCleanerOutput(
      JSON.stringify({
        fixed_text: CH1_TEXT,
        fixes: [],
        settings: [],
        techniques: [],
        chapter_memory: {
          summary: "雨夜沈青梧收剑立于廊下，得知目标已离开。",
          key_events: ["沈青梧雨夜收剑", "得知人已离开"],
          spine: [{ content: "沈青梧追查的目标提前离开客栈", kind: "main" }],
          character_states: [{ name: "沈青梧", location: "客栈廊下", mood: "冷静", summary: "收剑避雨", active: true }],
          profile_clues: [{ name: "沈青梧", speech: "话极少，惜字如金", quote: "「我知道。」她答。" }],
          style_clues: ["短句白描，环境烘托冷峻氛围"],
        },
      }),
      { rawWordCount: countWords(CH1_TEXT), chapterText: CH1_TEXT, mode: "full" },
    )
    expect(cleaned.chapterMemory).not.toBeNull()

    const win = await importSplitTools.import_split_window.execute({ novel_id: NOVEL_ID }, ctx)
    const extracted = await importSplitTools.import_split_extract.execute(
      { novel_id: NOVEL_ID, window_id: String((win.metadata as Record<string, unknown>).window_id), end_sentence: 3, segments: [3] },
      ctx,
    )
    const committed = await importSplitTools.import_split_commit.execute(
      {
        novel_id: NOVEL_ID,
        draft_id: String((extracted.metadata as Record<string, unknown>).draft_id),
        title: "雨夜",
        content: CH1_TEXT,
        chapter_memory: cleaned.chapterMemory,
      },
      ctx,
    )
    expect((committed.metadata as Record<string, unknown>).memory_saved).toBe(true)

    // ── 路径 B：快速拆章（直接落章正文 + save_chapter_memory 整理落库） ──
    db.insert(ChapterTable).values({
      id: "ch-fast-2",
      novel_id: NOVEL_ID,
      title: "清晨",
      order: 2,
      content: CH2_TEXT,
      word_count: countWords(CH2_TEXT),
    }).run()
    const fastSaved = await importSplitTools.save_chapter_memory.execute(
      {
        novel_id: NOVEL_ID,
        chapter_id: "ch-fast-2",
        memory: {
          summary: "清晨雨停，沈青梧留下信笺，叮嘱老掌柜隐瞒自己的去向。",
          key_events: ["雨停天明", "留下信笺并叮嘱老掌柜"],
          spine: [{ content: "沈青梧独自启程追查", kind: "main" }],
          character_states: [{ name: "沈青梧", location: "客栈门外", mood: "决绝", summary: "推门走入薄雾", active: true }],
          profile_clues: [{ name: "沈青梧", tone: "平静克制", quote: QUOTE_EXCERPT }],
          style_clues: ["借景物留白收束章节"],
        },
      },
      ctx,
    )
    expect((fastSaved.metadata as Record<string, unknown>).state_count).toBe(1)
    expect((fastSaved.metadata as Record<string, unknown>).spine_count).toBeGreaterThanOrEqual(1)

    // 导入完成即具备摘要、主轴、角色状态与单章线索
    const ch1Id = db.select().from(ChapterTable).where(eq(ChapterTable.novel_id, NOVEL_ID)).all().find((c) => c.order === 1)!.id
    expect(db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, ch1Id)).all()).toHaveLength(1)
    expect(db.select().from(ChapterSummaryTable).where(eq(ChapterSummaryTable.chapter_id, "ch-fast-2")).all()).toHaveLength(1)
    expect(db.select().from(StorySpineEntryTable).where(eq(StorySpineEntryTable.novel_id, NOVEL_ID)).all().length).toBeGreaterThanOrEqual(2)
    expect(db.select().from(CharacterStateTable).where(eq(CharacterStateTable.character_id, "char-shen")).all()).toHaveLength(2)

    // ── Phase 3：全书续写基线蒸馏（锚点与台词逐字校验原文，编造锚点被拒绝） ──
    const distillResult = await distillContinuationBaseline(db, NOVEL_ID, async () =>
      JSON.stringify({
        style: {
          tone: "冷峻克制",
          pov: "第三人称限知",
          tense: "过去时",
          rules: { 对话密度: "低对话密度，单句简短", 章节收尾: "以动作与环境留白收束" },
          anchors: [
            { chapter_order: 2, excerpt: ANCHOR_EXCERPT },
            { chapter_order: 1, excerpt: "这句原文里根本不存在的长段落，是模型编造出来的内容，应当被丢弃。" },
          ],
        },
        characters: [
          {
            name: "沈青梧",
            appearance: "青衣佩剑，眉目清瘦",
            speech: "话极少，单句不超过五字",
            tone: "平静克制，不带多余情绪",
            personality: "冷静决绝，恩怨分明",
            mannerism: "思索时以拇指抵住剑镡",
            quote: QUOTE_EXCERPT,
          },
        ],
        final_states: [{ name: "沈青梧", location: "客栈门外", mood: "决绝", summary: "独自启程", active: true }],
      }),
    )
    expect(distillResult?.anchorsWritten).toBe(1)
    expect(distillResult?.anchorsDropped).toBe(1)
    expect(distillResult?.quotesDropped).toBe(0)

    const sg = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, NOVEL_ID)).get()
    expect(sg?.tone).toBe("冷峻克制")
    const shen = db.select().from(CharacterTable).where(eq(CharacterTable.id, "char-shen")).get()
    const shenProfile = parseCharacterProfile(shen?.profile)
    expect(shenProfile.speech).toContain("话极少")
    expect(shenProfile.extensions?.["代表台词"]).toBe(QUOTE_EXCERPT)

    // 预置 P7 场景技法（对话场景，验证 shadow 候选段进入续写快照）
    await upsertTechnique(
      {
        id: "tech-e2e-1",
        name: "短句留白对话",
        principle: "以极简对话承载潜台词",
        instruction: "对话单句不超过五字，句间以细微动作留白",
        sceneTypes: ["dialogue"],
        level: "dialogue",
        evidence: [],
        commonMisuse: "",
        confidence: 0.85,
        status: "verified",
        embedding: null,
        usageCount: 0,
        lastUsedAt: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      dir,
    )

    // ── 续写快照：组装第 3 章写作上下文 ──
    const snapshot = await assembleWriterSnapshot(NOVEL_ID, 3, dir)
    expect(snapshot).not.toBeNull()

    // P1：存在 active=1 末章状态后恢复状态驱动，沈青梧携带五维档案、代表台词与末章位置进入快照
    const shenActive = snapshot!.activeCharacters.find((c) => c.name === "沈青梧")
    expect(shenActive).toBeDefined()
    expect(shenActive?.location).toBe("客栈门外")
    expect(shenActive?.profile?.speech).toContain("话极少")
    expect(shenActive?.profile?.extensions?.["代表台词"]).toBe(QUOTE_EXCERPT)

    // P2 + 故事主轴：最近章节摘要与主轴条目就位
    expect(snapshot!.recentChapterSummaries.length).toBeGreaterThanOrEqual(2)
    expect(snapshot!.storySpine).toBeTruthy()

    // P4：风格指南规则与原文锚点进入快照
    expect(snapshot!.styleGuide?.tone).toBe("冷峻克制")
    expect(snapshot!.styleGuide?.rules["对话密度"]).toContain("低对话密度")
    expect(snapshot!.styleGuide?.anchors).toHaveLength(1)
    expect(snapshot!.styleGuide?.anchors?.[0].excerpt).toBe(ANCHOR_EXCERPT)

    const rendered = formatSnapshotToolOutput(snapshot!, { hooks: [] }).output
    expect(rendered).toContain("═══ 故事主轴 ═══")
    expect(rendered).toContain("说话习惯：话极少，单句不超过五字")
    expect(rendered).toContain(STYLE_ANCHOR_HEADER)
    expect(rendered).toContain(`- [第2章] ${ANCHOR_EXCERPT}`)

    // P7：shadow 技法候选段进入快照工具输出
    expect(rendered).toContain("技法候选")
    expect(rendered).toContain("短句留白对话")

    // writer / auditor 系统指引契约生效
    expect(writerAgent.prompt).toContain("原作风格与人物档案最高优先级总则")
    expect(writerAgent.prompt).toContain("默认网文量化指标自动让位")
    expect(auditorAgent.prompt).toContain("基线快检（16 维）")
    expect(auditorAgent.prompt).toContain("档案与文风不得因快检跳过")
  })
})
