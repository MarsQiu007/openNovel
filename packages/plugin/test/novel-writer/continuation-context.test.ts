/**
 * 导入续写一致性（import-continuation-consistency 第 5 组）：
 * 1. 快照活跃角色空状态回退（无 active=1 状态时纳入未退场主角与主要配角及五维档案，省略空状态标签）
 * 2. 文风锚点解析、快照渲染与 P4 预算（规则优先 → 锚点独立 400 token 上限 → 整条截断）
 * 3. check_novel_settings(scope="style_guide") 输出完整文风锚点
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import {
  closeDb,
  CharacterStateTable,
  CharacterTable,
  ChapterTable,
  getDb,
  NovelTable,
  StyleGuideTable,
} from "../../src/novel-writer/session-store.js"
import {
  assembleSnapshot,
  FALLBACK_ACTIVE_CHARACTER_LIMIT,
  formatSnapshotToolOutput,
  parseStyleAnchors,
  STYLE_ANCHOR_HEADER,
  STYLE_GUIDE_TRUNCATED_HINT,
} from "../../src/novel-writer/context.js"
import { renderSnapshotSection } from "../../src/novel-writer/tools/context-render.js"
import { assembleWriterSnapshot } from "../../src/novel-writer/recall.js"
import { applyBudget } from "../../src/novel-writer/budget.js"
import type { ContextPacket, StyleGuideInfo } from "../../src/novel-writer/context.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"

let dir: string

beforeEach(() => {
  dir = join(tmpdir(), `continuation-ctx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(join(dir, ".novel"), { recursive: true })
})

afterEach(() => {
  closeDb(dir)
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 下 DB 文件句柄释放有延迟，尽力清理即可
  }
})

const PROTAGONIST_PROFILE = JSON.stringify({
  appearance: "眉目清冷，常年着一袭洗得发白的青衫",
  speech: "话极少，开口必直击要害，句尾不带语气词",
  tone: "平静克制，怒极时反而更轻",
  personality: "外冷内热，重诺，护短",
  mannerism: "思索时用指腹摩挲剑柄缠绳",
  extensions: { 代表台词: "“路是我选的，不回头。”" },
})

async function seedNovel(novelId = "novel-import") {
  const db = getDb(dir)
  await db.insert(NovelTable).values({ id: novelId, title: "导入书", genre: "武侠", synopsis: "剑客归隐再出山" }).run()
  await db.insert(ChapterTable).values({ id: "ch-1", novel_id: novelId, title: "第一章", order: 1, content: "正文" }).run()
  return db
}

describe("快照活跃角色空状态回退", () => {
  test("无 character_states 时回退纳入主角与主要配角五维档案，排除退场角色且省略空状态标签", async () => {
    const db = await seedNovel()
    // 主角创建时间最晚、档案完整度低于配角，仍应排第一
    await db.insert(CharacterTable).values([
      {
        id: "char-support",
        novel_id: "novel-import",
        name: "阿禾",
        role: "配角",
        description: "药铺学徒",
        profile: JSON.stringify({ speech: "语速快", tone: "活泼", personality: "机灵", mannerism: "挠头", appearance: "圆脸" }),
        created_at: 100,
      },
      {
        id: "char-gone",
        novel_id: "novel-import",
        name: "旧掌门",
        role: "配角",
        description: "已坐化",
        status: "departed",
        created_at: 50,
      },
      {
        id: "char-lead",
        novel_id: "novel-import",
        name: "沈孤鸿",
        role: "protagonist",
        description: "退隐剑客",
        profile: PROTAGONIST_PROFILE,
        created_at: 300,
      },
    ]).run()

    const snapshot = await assembleSnapshot("novel-import", 1, dir)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.activeCharacters.map((c) => c.name)).toEqual(["沈孤鸿", "阿禾"])
    expect(snapshot!.departedCharacters).toEqual(["旧掌门"])
    expect(snapshot!.activeCharacters[0].location).toBe("")
    expect(snapshot!.activeCharacters[0].mood).toBe("")
    expect(snapshot!.activeCharacters[0].summary).toBe("")

    const toolOutput = formatSnapshotToolOutput(snapshot!, { hooks: [] }).output
    expect(toolOutput).toContain("- 沈孤鸿（protagonist）：退隐剑客")
    expect(toolOutput).toContain("  身体特征：眉目清冷，常年着一袭洗得发白的青衫")
    expect(toolOutput).toContain("  说话习惯：话极少，开口必直击要害，句尾不带语气词")
    expect(toolOutput).toContain("  语气：平静克制，怒极时反而更轻")
    expect(toolOutput).toContain("  个性：外冷内热，重诺，护短")
    expect(toolOutput).toContain("  习惯动作：思索时用指腹摩挲剑柄缠绳")
    expect(toolOutput).toContain("代表台词=“路是我选的，不回头。”")
    expect(toolOutput).not.toContain("旧掌门（")
    expect(toolOutput).not.toContain("位置：")
    expect(toolOutput).not.toContain("情绪：")

    const section = renderSnapshotSection(snapshot! as never)
    expect(section).toContain("说话习惯：话极少，开口必直击要害，句尾不带语气词")
    expect(section).not.toContain("旧掌门（")
    expect(section).not.toContain("位置：")
    expect(section).not.toContain("情绪：")
    expect(section).not.toContain("状态：")
  })

  test("有 active=1 状态时恢复状态驱动；仅 active=0 状态时回退未退场角色", async () => {
    const db = await seedNovel()
    await db.insert(CharacterTable).values([
      { id: "c1", novel_id: "novel-import", name: "主角", role: "主角", description: "剑客" },
      { id: "c2", novel_id: "novel-import", name: "同伴", role: "配角", description: "医师" },
    ]).run()
    await db.insert(CharacterStateTable).values({
      id: "st-inactive",
      character_id: "c2",
      chapter_id: "ch-1",
      active: 0,
      location: "客栈",
      mood: "疲惫",
      summary: "已歇下",
    }).run()

    const fallbackSnap = await assembleSnapshot("novel-import", 1, dir)
    expect(fallbackSnap!.activeCharacters.map((c) => c.name).sort()).toEqual(["主角", "同伴"])

    await db.insert(CharacterStateTable).values({
      id: "st-active",
      character_id: "c2",
      chapter_id: "ch-1",
      active: 1,
      location: "渡口",
      mood: "警觉",
      summary: "眺望江面",
    }).run()

    // 并集模型：有 active=1 状态时，从未有过状态记录的未退场角色（主角）仍并入活跃角色段（排在后）
    await db.insert(CharacterTable).values({
      id: "c3",
      novel_id: "novel-import",
      name: "歇业掌柜",
      role: "配角",
      description: "上一章已明确退场休息",
    }).run()
    await db.insert(CharacterStateTable).values({
      id: "st-explicit-inactive",
      character_id: "c3",
      chapter_id: "ch-1",
      active: 0,
      location: "客栈",
    }).run()
    const activeSnap = await assembleSnapshot("novel-import", 1, dir)
    expect(activeSnap!.activeCharacters.map((c) => c.name)).toEqual(["同伴", "主角"])
    expect(activeSnap!.activeCharacters[0]).toMatchObject({
      name: "同伴",
      location: "渡口",
      mood: "警觉",
      summary: "眺望江面",
    })
    expect(activeSnap!.activeCharacters[1]).toMatchObject({ name: "主角", location: "", mood: "", summary: "" })
    const out = formatSnapshotToolOutput(activeSnap!, { hooks: [] }).output
    expect(out).toContain("位置：渡口 | 情绪：警觉")
    expect(out).toContain("- 主角（主角）：剑客")
    // 最新状态明确为 active=0 的角色不因并集补充进入活跃角色段
    expect(out).not.toContain("- 歇业掌柜（")
  })

  test("最新角色状态按章节序号取，重跑旧章重新插入的 rowid 不会反超后续章", async () => {
    const db = await seedNovel()
    await db.insert(CharacterTable).values({
      id: "char-order",
      novel_id: "novel-import",
      name: "按序角色",
      role: "主角",
      description: "测试角色",
    }).run()
    await db.insert(ChapterTable).values({ id: "ch-3", novel_id: "novel-import", title: "第三章", order: 3 }).run()
    // 先插入较新章节的状态，再模拟重跑第一章时重新插入（rowid 更大）。
    await db.insert(CharacterStateTable).values({
      id: "st-new",
      character_id: "char-order",
      chapter_id: "ch-3",
      active: 1,
      location: "第三章地点",
      mood: "第三章情绪",
      summary: "第三章状态",
    }).run()
    await db.insert(CharacterStateTable).values({
      id: "st-old-reinserted",
      character_id: "char-order",
      chapter_id: "ch-1",
      active: 1,
      location: "第一章旧地点",
      mood: "第一章旧情绪",
      summary: "第一章旧状态",
    }).run()

    const snapshot = await assembleSnapshot("novel-import", 3, dir)
    expect(snapshot!.activeCharacters[0]).toMatchObject({
      name: "按序角色",
      location: "第三章地点",
      mood: "第三章情绪",
      summary: "第三章状态",
    })
  })


  test("已有活跃状态时，无状态新角色仍进入活跃角色段（并集模型）", async () => {
    const db = await seedNovel("novel-union")
    await db.insert(CharacterTable).values([
      {
        id: "lead",
        novel_id: "novel-union",
        name: "主角",
        role: "主角",
        description: "剑客",
        profile: JSON.stringify({ speech: "话少" }),
      },
      {
        id: "newcomer",
        novel_id: "novel-union",
        name: "新角色",
        role: "配角",
        description: "刚建档、尚未出场",
        profile: JSON.stringify({ personality: "谨慎" }),
      },
      { id: "gone", novel_id: "novel-union", name: "旧掌门", role: "配角", status: "departed" },
    ]).run()
    await db.insert(CharacterStateTable).values({
      id: "st-lead",
      character_id: "lead",
      chapter_id: "ch-1",
      active: 1,
      location: "山门",
      mood: "平静",
      summary: "准备下山",
    }).run()

    const snapshot = await assembleSnapshot("novel-union", 1, dir)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.activeCharacters.map((c) => c.name)).toEqual(["主角", "新角色"])
    expect(snapshot!.activeCharacters[1]).toMatchObject({ name: "新角色", location: "", mood: "", summary: "" })
    expect(snapshot!.departedCharacters).toEqual(["旧掌门"])
    const out = formatSnapshotToolOutput(snapshot!, { hooks: [] }).output
    expect(out).toContain("- 主角（主角）：剑客")
    expect(out).toContain("- 新角色（配角）：刚建档、尚未出场")
    expect(out).toContain("个性：谨慎")
  })

  test("系统注入段包含窄体角色名单：列出未进活跃段的角色与称谓，排除已退场角色", async () => {
    const db = await seedNovel("novel-roster")
    const aliasProfile = JSON.stringify({ extensions: { aliases: "大国母亲；安老师" } })
    await db.insert(CharacterTable).values([
      { id: "an", novel_id: "novel-roster", name: "安香茹", role: "主角", description: "中学语文老师", profile: aliasProfile },
      {
        id: "zhou",
        novel_id: "novel-roster",
        name: "周建国",
        role: "配角",
        description: "已明确歇业",
      },
      { id: "old", novel_id: "novel-roster", name: "旧掌门", role: "配角", description: "已坐化", status: "departed" },
    ]).run()
    await db.insert(CharacterStateTable).values({
      id: "st-an",
      character_id: "an",
      chapter_id: "ch-1",
      active: 1,
      location: "学校",
      mood: "平静",
      summary: "上课中",
    }).run()
    await db.insert(CharacterStateTable).values({
      id: "st-zhou",
      character_id: "zhou",
      chapter_id: "ch-1",
      active: 0,
    }).run()

    const snapshot = await assembleWriterSnapshot("novel-roster", 1, dir)
    expect(snapshot!.activeCharacters.map((c) => c.name)).toEqual(["安香茹"])
    const section = renderSnapshotSection(snapshot!)
    expect(section).toContain("【角色名单】")
    expect(section).toContain("- 安香茹（称谓：大国母亲、安老师）")
    expect(section).toContain("- 周建国")
    expect(section).not.toContain("- 旧掌门（")
    expect(section).toContain("assemble_context_snapshot")
  })

  test("回退受最大人数与 P1 1.5K token 双重预算约束，首位主角超预算仍保底保留", async () => {
    const db = await seedNovel()
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `c-${String(i).padStart(2, "0")}`,
      novel_id: "novel-import",
      name: `角色${i}`,
      role: i === 5 ? "主角" : "配角",
      description: "普通描述",
      created_at: i,
    }))
    await db.insert(CharacterTable).values(rows).run()

    const snap = await assembleSnapshot("novel-import", 1, dir)
    expect(snap!.activeCharacters).toHaveLength(FALLBACK_ACTIVE_CHARACTER_LIMIT)
    expect(snap!.activeCharacters[0].name).toBe("角色5")

    // 首位主角自身超 1.5K token 时仍保留，其余角色不再挤入
    await db.insert(CharacterTable).values({
      id: "c-huge",
      novel_id: "novel-import",
      name: "厚重主角",
      role: "主角",
      description: "长".repeat(3000),
      created_at: 0,
    }).run()
    const hugeSnap = await assembleSnapshot("novel-import", 1, dir)
    expect(hugeSnap!.activeCharacters[0].name).toBe("厚重主角")
    const totalChars = hugeSnap!.activeCharacters.reduce(
      (sum, c) => sum + c.name.length + c.role.length + c.description.length,
      0,
    )
    expect(Math.ceil(totalChars / 1.5)).toBeLessThanOrEqual(3000)
  })
})

describe("文风锚点解析、渲染与 P4 预算", () => {
  test("parseStyleAnchors 容错非法 JSON、非数组与缺失字段", () => {
    expect(parseStyleAnchors(null)).toEqual([])
    expect(parseStyleAnchors("not-json")).toEqual([])
    expect(parseStyleAnchors("{}")).toEqual([])
    expect(
      parseStyleAnchors(
        JSON.stringify([
          { chapter_id: "c1", chapter_order: 2.7, excerpt: "  原文段落  " },
          { chapter_id: "c2", chapter_order: -3, excerpt: "另一段" },
          { chapter_id: "c3", chapter_order: "x", excerpt: "" },
          { chapter_id: "c4" },
          null,
        ]),
      ),
    ).toEqual([
      { chapter_id: "c1", chapter_order: 2, excerpt: "  原文段落  " },
      { chapter_id: "c2", chapter_order: 0, excerpt: "另一段" },
    ])
  })

  test("assembleSnapshot 读取 anchors 并在工具输出与系统注入段渲染模仿提示", async () => {
    const db = await seedNovel()
    await db.insert(StyleGuideTable).values({
      id: "sg-1",
      novel_id: "novel-import",
      tone: "冷峻克制",
      pov: "第三人称限知",
      tense: "过去时",
      rules: { 对话密度: "少对话，重留白" },
      anchors: JSON.stringify([{ chapter_id: "ch-1", chapter_order: 1, excerpt: "雪落在剑鞘上，没有声音。" }]),
    }).run()

    const snapshot = await assembleSnapshot("novel-import", 1, dir)
    expect(snapshot!.styleGuide?.anchors).toHaveLength(1)

    const toolOutput = formatSnapshotToolOutput(snapshot!, { hooks: [] }).output
    expect(toolOutput).toContain(STYLE_ANCHOR_HEADER)
    expect(toolOutput).toContain("- [第1章] 雪落在剑鞘上，没有声音。")
    expect(toolOutput.indexOf("- 对话密度: 少对话，重留白")).toBeLessThan(toolOutput.indexOf(STYLE_ANCHOR_HEADER))

    const section = renderSnapshotSection(snapshot! as never)
    expect(section).toContain(STYLE_ANCHOR_HEADER)
    expect(section).toContain("- [第1章] 雪落在剑鞘上，没有声音。")
  })

  function makePacket(styleGuide: StyleGuideInfo, genreRules: string[] = []): ContextPacket {
    return {
      novelTitle: "测试",
      genre: "武侠",
      synopsis: "梗概",
      storySpine: null,
      chapterOutline: null,
      activeCharacters: [],
      departedCharacters: [],
      volumeSummary: null,
      recentChapterSummaries: [],
      segmentSummaries: [],
      plotThreads: [],
      foreshadowing: [],
      activeArcs: [],
      styleGuide,
      styleGuideTruncated: false,
      genreRules,
      instructions: [],
      instructionsTruncated: false,
      worldEntries: [],
      worldEntryIndex: [],
      volumeList: [],
      relationships: [],
      protectedRelationships: [],
      relationshipContextTruncated: false,
      recalledHistory: [],
      prevChapterTail: null,
      targetWordCount: 2500,
      targetWordCountMax: null,
      targetWordCountMaxIgnored: false,
      techniques: [],
    } as ContextPacket
  }

  const estimate = (text: string) => Math.ceil(text.length / 1.5)

  test("P4 超预算时显式规则优先保留，文风锚点整条截断并置 styleGuideTruncated", () => {
    const rules: Record<string, string> = {}
    for (let i = 0; i < 20; i++) rules[`规则${i}`] = "长规则".repeat(30)
    const styleGuide: StyleGuideInfo = {
      tone: "冷峻",
      pov: "第三人称",
      tense: "过去时",
      rules,
      anchors: [
        { chapter_id: "c1", chapter_order: 1, excerpt: "第一段锚点".repeat(10) },
        { chapter_id: "c2", chapter_order: 2, excerpt: "第二段锚点".repeat(10) },
      ],
    }
    const input = makePacket(styleGuide, ["题材规则A"])
    const result = applyBudget(input)

    expect(result.styleGuideTruncated).toBe(true)
    expect(Object.keys(result.styleGuide!.rules).length).toBeGreaterThan(0)
    expect(Object.keys(result.styleGuide!.rules).length).toBeLessThan(20)
    expect(result.styleGuide!.anchors).toEqual([])
    expect(result.genreRules).toEqual([])
    // 不修改原对象
    expect(input.styleGuide!.anchors).toHaveLength(2)

    const output = formatSnapshotToolOutput(result as never, { hooks: [] }).output
    expect(output).not.toContain(STYLE_ANCHOR_HEADER)
    expect(output).toContain(STYLE_GUIDE_TRUNCATED_HINT)
  })

  test("文风锚点受 400 token 独立上限约束，且计入 P4 总占用", () => {
    // 每条锚点约 220 字 ≈ 147 token，3 条 ≈ 441+表头 > 400 独立上限
    const anchors = Array.from({ length: 3 }, (_, i) => ({
      chapter_id: `c${i}`,
      chapter_order: i + 1,
      excerpt: `锚点${i}` + "文".repeat(217),
    }))
    const styleGuide: StyleGuideInfo = {
      tone: "冷峻",
      pov: "第三人称",
      tense: "过去时",
      rules: { 节奏: "张弛有度" },
      anchors,
    }
    const result = applyBudget(makePacket(styleGuide))
    expect(result.styleGuideTruncated).toBe(true)
    expect(result.styleGuide!.rules).toEqual({ 节奏: "张弛有度" })
    expect(result.styleGuide!.anchors).toHaveLength(2)

    const fixed = estimate("风格：基调=冷峻 视角=第三人称 时态=过去时")
    const ruleTokens = estimate("风格规则：") + estimate("- 节奏: 张弛有度")
    const anchorTokens = estimate(STYLE_ANCHOR_HEADER) +
      result.styleGuide!.anchors!.reduce((sum, a) => sum + estimate(`- [第${a.chapter_order}章] ${a.excerpt}`), 0)
    expect(anchorTokens).toBeLessThanOrEqual(400)
    expect(fixed + ruleTokens + anchorTokens).toBeLessThanOrEqual(1000)

    const output = formatSnapshotToolOutput(result as never, { hooks: [] }).output
    expect(output).toContain(STYLE_ANCHOR_HEADER)
    expect(output).toContain("- [第1章]")
    expect(output).not.toContain("- [第3章]")
    expect(output).toContain(STYLE_GUIDE_TRUNCATED_HINT)
  })

  test("预算充足时规则与锚点完整保留且不置截断标记", () => {
    const styleGuide: StyleGuideInfo = {
      tone: "冷峻",
      pov: "第三人称",
      tense: "过去时",
      rules: { 节奏: "张弛有度" },
      anchors: [{ chapter_id: "c1", chapter_order: 1, excerpt: "雪落在剑鞘上，没有声音。" }],
    }
    const result = applyBudget(makePacket(styleGuide, ["题材A"]))
    expect(result.styleGuideTruncated).toBe(false)
    expect(result.styleGuide!.anchors).toHaveLength(1)
    expect(result.genreRules).toEqual(["题材A"])
  })

  test("check_novel_settings(scope=style_guide) 输出完整文风锚点", async () => {
    const db = await seedNovel()
    await db.insert(StyleGuideTable).values({
      id: "sg-1",
      novel_id: "novel-import",
      rules: { 节奏: "张弛有度" },
      anchors: JSON.stringify([
        { chapter_id: "ch-1", chapter_order: 1, excerpt: "雪落在剑鞘上，没有声音。" },
        { chapter_id: "ch-1", chapter_order: 1, excerpt: "他收剑入鞘，像收起一段旧年月。" },
      ]),
    }).run()

    const result = await createWritingTools().check_novel_settings.execute(
      { novel_id: "novel-import", scope: "style_guide" },
      createToolContext(dir, { sessionID: "ses-anchor", messageID: "msg_anchor" }),
    )
    expect(result.output).toContain(STYLE_ANCHOR_HEADER)
    expect(result.output).toContain("- [第1章] 雪落在剑鞘上，没有声音。")
    expect(result.output).toContain("- [第1章] 他收剑入鞘，像收起一段旧年月。")
  })
})
