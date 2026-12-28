/**
 * 结构化写作工具输入测试（structured-writing-tool-inputs）。
 *
 * 经宿主同款 Schema 解码链（Schema.decodeUnknownSync(tool.args)）驱动真实 execute，
 * 覆盖白名单整数归一、结构化设定、结构化整理计划与章节技法批量入库。
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHash } from "crypto"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { Schema } from "effect"
import { eq, sql } from "drizzle-orm"
import {
  ChapterTable,
  ForeshadowingTable,
  getDb,
  NovelArchiveTable,
  NovelSplitDraftTable,
  NovelTable,
  PlotThreadTable,
  tagNovelSession,
  TechniqueTable,
  CharacterTable,
  RelationshipTable,
  StyleGuideTable,
  WorldEntryTable,
} from "../../src/novel-writer/session-store.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"
import { parseCleanerOutput } from "../../src/novel-writer/cleaner-contract.js"
import { cleanerAgent } from "../../src/novel-writer/agents/cleaner.js"

const NOVEL_ID = "novel-structured"

let projectDir: string

beforeEach(() => {
  projectDir = join(tmpdir(), "structured-inputs-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
})

afterEach(() => {
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // 忽略临时目录清理失败
  }
})

function toolCtx(agent = "director") {
  return createToolContext(projectDir, { sessionID: "ses-structured", agent })
}

async function runTool(name: string, raw: Record<string, unknown>, agent = "director") {
  const tool = createWritingTools()[name]
  if (!tool) throw new Error("工具不存在：" + name)
  const decoded = Schema.decodeUnknownSync(tool.args)(raw)
  return tool.execute(decoded, toolCtx(agent))
}

async function seedNovel() {
  const db = getDb(projectDir)
  db.insert(NovelTable)
    .values({ id: NOVEL_ID, title: "结构化验收", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1, split_mode: "ai" })
    .run()
  await tagNovelSession("ses-structured", NOVEL_ID, projectDir)
  return db
}

describe("白名单整数参数无损归一（IntegerInput）", () => {
  test("search_techniques.limit 接受数值与十进制整数字符串且结果一致", async () => {
    await seedNovel()
    const fromNumber = await runTool("search_techniques", { novel_id: NOVEL_ID, limit: 5 })
    const fromString = await runTool("search_techniques", { novel_id: NOVEL_ID, limit: "5" })
    expect(fromString.output).toBe(fromNumber.output)
    expect(fromString.metadata).toEqual(fromNumber.metadata)
  })

  test("record_arc_beat.chapter_order 与 backfill_story_arcs.beats.chapter_order 归一整数字符串", async () => {
    await seedNovel()
    const arc = await runTool("plan_story_arc", { action: "create", novel_id: NOVEL_ID, arc_type: "narrative", title: "主线" })
    const arcId = String(arc.metadata?.arc_id ?? arc.metadata?.id)
    const beat = await runTool("record_arc_beat", {
      action: "create",
      novel_id: NOVEL_ID,
      arc_id: arcId,
      chapter_order: "12",
      label: "转折",
      kind: "turn",
    })
    expect(beat.metadata?.chapter_order).toBe(12)

    const backfilled = await runTool("backfill_story_arcs", {
      novel_id: NOVEL_ID,
      arcs: [{ arc_type: "narrative", title: "副线", beats: [{ label: "开场", kind: "setup", chapter_order: "3" }] }],
    })
    expect(backfilled.output).toBeTruthy()
  })

  test("非法形状、小数、科学计数法、混合文本、非安全整数与越界值在解码期拒绝", async () => {
    await seedNovel()
    for (const bad of ["1.5", "1e3", "12abc", " 5 ", "", "9007199254740993", 1.5, Number.NaN, Number.POSITIVE_INFINITY, [5], { n: 5 }, true]) {
      expect(() => Schema.decodeUnknownSync(createWritingTools().search_techniques.args)({ novel_id: NOVEL_ID, limit: bad })).toThrow()
    }
  })

  test("未登记字段不做宽松转换", async () => {
    await seedNovel()
    expect(() =>
      Schema.decodeUnknownSync(createWritingTools().save_chapter_techniques?.args ?? Schema.Struct({ chapter_id: Schema.String }))({
        chapter_id: 123,
        techniques: [],
      }),
    ).toThrow()
  })
})

describe("技法检索与激活工具输入契约", () => {
  test("search_techniques 解码 query/purpose/chapter_number/content_nature/cursor", () => {
    const tools = createWritingTools()
    const decoded = Schema.decodeUnknownSync(tools.search_techniques.args)({
      novel_id: NOVEL_ID,
      query: "对话平淡缺少潜台词",
      purpose: "draft",
      chapter_number: "2",
      content_nature: "general",
      cursor: "eyJvZmZzZXQiOjJ9",
    })
    expect(decoded.chapter_number).toBe(2)
    expect(decoded.purpose).toBe("draft")
  })

  test("activate_techniques 仅接受 draft/revise 与 replace/add，并接受章节序号字符串", () => {
    const args = createWritingTools().activate_techniques.args
    const decoded = Schema.decodeUnknownSync(args)({
      novel_id: NOVEL_ID,
      ids: ["tech-1"],
      chapter_number: "3",
      purpose: "revise",
      mode: "add",
      content_nature: "general",
    })
    expect(decoded.chapter_number).toBe(3)
    expect(() => Schema.decodeUnknownSync(args)({ ids: [], chapter_id: "c1", purpose: "outline" })).toThrow()
    expect(() => Schema.decodeUnknownSync(args)({ ids: [], chapter_id: "c1", mode: "merge" })).toThrow()
  })

  test("save_technique 接受 when_to_use/problem_tags 并拒绝非法 problem_tags", () => {
    const args = createWritingTools().save_technique.args
    const base = {
      name: "潜台词留白",
      principle: "让未说出口的内容留在动作里",
      instruction: "对话中用一个动作停顿并转移话题，避免直接解释角色动机",
      scene_types: ["dialogue"],
      level: "dialogue",
      evidence: [{ source_title: "书", source_location: "第1章", excerpt: "他停下筷子", annotation: "停顿" }],
      common_misuse: "动作过多",
      scope: "general",
      when_to_use: "对话显得直白时",
      problem_tags: ["对话平淡", "潜台词不足"],
    }
    expect(() => Schema.decodeUnknownSync(args)(base)).not.toThrow()
    expect(() => Schema.decodeUnknownSync(args)({ ...base, problem_tags: "对话平淡" })).toThrow()
  })
})
describe("结构化批量设定写入（save_novel_settings）", () => {
  test("结构化数组直接写入：角色 ref + 关系 + 世界观 + 中文键 style_guide 与嵌套/字符串 rules", async () => {
    const db = await seedNovel()
    const result = await runTool(
      "save_novel_settings",
      {
        novel_id: NOVEL_ID,
        settings: [
          { type: "character", data: { ref: "hero", name: "陆沉", role: "主角", description: "沉默的旅人", profile: { appearance: "黑衣", extensions: { 信物: "铜铃" } } } },
          { type: "character", data: { ref: "rival", name: "顾北", role: "对手" } },
          { type: "relationship", data: { char_a_ref: "hero", char_b_ref: "rival", type: "宿敌", description: "旧怨未了" } },
          { type: "world_entry", data: { category: "力量体系", title: "铜铃九响", content: "第一段。\n\n第二段。" } },
          { type: "style_guide", data: { "基调": "克制", "规则": { "叙事": { "节奏": "紧凑" } } } },
          { type: "volume", data: { title: "第一卷 风起", summary: "启程", order: 1 } },
        ],
      },
      "architect",
    )
    expect(result.metadata?.count).toBe(6)
    expect(result.metadata?.errors).toEqual([])
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(2)
    expect(db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL_ID)).all()).toHaveLength(1)
    const sg = db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, NOVEL_ID)).all()[0]
    expect(sg?.tone).toBe("克制")
    expect(sg?.rules).toMatchObject({ "叙事.节奏": "紧凑" })

    const strRules = await runTool("save_novel_settings", {
      novel_id: NOVEL_ID,
      settings: [{ type: "style_guide", data: { tone: "热血", rules: '{"pacing":"3:1"}' } }],
    }, "architect")
    expect(strRules.metadata?.count).toBe(1)
    expect(db.select().from(StyleGuideTable).where(eq(StyleGuideTable.novel_id, NOVEL_ID)).all()[0]?.rules).toMatchObject({ pacing: "3:1" })
  })

  test("旧 settings_json 参数明确拒绝且不写入", async () => {
    const db = await seedNovel()
    await expect(
      runTool("save_novel_settings", { novel_id: NOVEL_ID, settings_json: "[]" }, "architect"),
    ).rejects.toThrow()
    await expect(
      createWritingTools().save_novel_settings.execute(
        { novel_id: NOVEL_ID, settings_json: "[]" } as never,
        toolCtx("architect"),
      ),
    ).rejects.toThrow(/settings_json/)
    expect(db.select().from(WorldEntryTable).where(eq(WorldEntryTable.novel_id, NOVEL_ID)).all()).toHaveLength(0)
  })

  test("模型可见 Schema 声明各设定类型必填字段与已知字段", () => {
    const json = JSON.stringify(Schema.toJsonSchemaDocument(createWritingTools().save_novel_settings.args))
    expect(json).toContain('"required":["name"]')
    expect(json).toContain('"required":["category","title","content"]')
    expect(json).toContain('"required":["title"]')
    expect(json).toContain('"required":["content"]')
    expect(json).toContain('"required":["type"]')
    expect(json).toContain('"priority"')
    expect(json).toContain('"rules"')
  })

  test("缺失/类型错误字段在解码期定位路径，直接执行仍返回 param_error 且整批零写入", async () => {
    const db = await seedNovel()
    const schemaErr = await runTool(
      "save_novel_settings",
      {
        novel_id: NOVEL_ID,
        settings: [
          { type: "character", data: { name: "合法角色", role: "主角" } },
          { type: "character", data: { name: 123, role: "配角" } },
        ],
      },
      "architect",
    ).then(() => null, (e: Error) => e)
    expect(schemaErr?.name).toBe("SchemaError")
    expect(schemaErr?.message).toContain('["settings"][1]["data"]["name"]')
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(0)

    const missingField = await runTool(
      "save_novel_settings",
      {
        novel_id: NOVEL_ID,
        settings: [{ type: "world_entry", data: { title: "缺分类", content: "正文" } }],
      },
      "architect",
    ).then(() => null, (e: Error) => e)
    expect(missingField).not.toBeNull()
    expect(missingField?.message).toContain('["settings"][0]["data"]["category"]')
    expect(db.select().from(WorldEntryTable).where(eq(WorldEntryTable.novel_id, NOVEL_ID)).all()).toHaveLength(0)

    const invalidFields = [
      {
        settings: [{ type: "plot_thread", data: { title: "类型错误", priority: 1 } }],
        path: '["settings"][0]["data"]["priority"]',
      },
      {
        settings: [{ type: "foreshadowing", content: "放在 data 之外", data: { state: "planted" } }],
        path: '["settings"][0]["data"]["content"]',
      },
      {
        settings: [{ type: "relationship", data: { char_a_ref: "a", char_b_ref: "b" } }],
        path: '["settings"][0]["data"]["type"]',
      },
    ]
    for (const invalid of invalidFields) {
      const err = await runTool(
        "save_novel_settings",
        { novel_id: NOVEL_ID, settings: invalid.settings },
        "architect",
      ).then(() => null, (e: Error) => e)
      expect(err?.name).toBe("SchemaError")
      expect(err?.message).toContain(invalid.path)
    }
    expect(db.select().from(PlotThreadTable).all()).toHaveLength(0)
    expect(db.select().from(ForeshadowingTable).all()).toHaveLength(0)
    expect(db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL_ID)).all()).toHaveLength(0)

    const directErr = await createWritingTools().save_novel_settings.execute(
      {
        novel_id: NOVEL_ID,
        settings: [
          { type: "character", data: { name: "合法角色", role: "主角" } },
          { type: "character", data: { name: 123, role: "配角" } },
        ],
      } as never,
      toolCtx("architect"),
    ).then(() => null, (e: Error) => e)
    expect(directErr?.name).toBe("param_error")
    expect(directErr?.message).toContain("settings[1]")
    expect(directErr?.message).toContain("character")
    expect(directErr?.message).toContain("name")
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(0)
  })

  test("文本格式闸门在写入前整批拒绝；既有业务部分错误语义保留", async () => {
    const db = await seedNovel()
    const textErr = await runTool(
      "save_novel_settings",
      {
        novel_id: NOVEL_ID,
        settings: [
          { type: "character", data: { name: "合法角色", role: "主角" } },
          { type: "world_entry", data: { category: "力量体系", title: "长段", content: "字".repeat(650) } },
        ],
      },
      "architect",
    ).then(() => null, (e: Error) => e)
    expect(textErr?.name).toBe("param_error")
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(0)

    const partial = await runTool(
      "save_novel_settings",
      {
        novel_id: NOVEL_ID,
        settings: [
          { type: "style_guide", data: { foo: "bar" } },
          { type: "world_entry", data: { category: "非法分类xyz", title: "测试", content: "内容。" } },
          { type: "character", data: { name: "幸存角色", role: "配角" } },
        ],
      },
      "architect",
    )
    expect(partial.metadata?.count).toBe(1)
    expect(partial.metadata?.errors).toHaveLength(2)
  })
})

describe("结构化整理计划（organize_settings）", () => {
  test("版本 1 与版本 2 结构化 plan 共用校验，dry_run 零写入", async () => {
    const db = await seedNovel()
    db.insert(WorldEntryTable).values({ id: "w-1", novel_id: NOVEL_ID, category: "力量体系", title: "旧标题", content: "旧内容。", created_at: 1 }).run()
    const v1 = await runTool("organize_settings", {
      action: "dry_run",
      novel_id: NOVEL_ID,
      plan: { version: 1, operations: [{ action: "update", id: "w-1", fields: { title: "新标题" }, reason: "改名" }] },
    })
    expect(v1.output).toContain("校验通过")
    const v2 = await runTool("organize_settings", {
      action: "dry_run",
      novel_id: NOVEL_ID,
      plan: { version: 2, operations: [{ action: "update", entity_type: "world_entry", id: "w-1", fields: { title: "新标题" }, reason: "改名" }] },
    })
    expect(v2.output).toContain("校验通过")
    expect(db.select().from(WorldEntryTable).where(eq(WorldEntryTable.id, "w-1")).get()?.title).toBe("旧标题")
  })

  test("旧 plan_json 参数与非法操作明确失败且零写入", async () => {
    const db = await seedNovel()
    db.insert(WorldEntryTable).values({ id: "w-2", novel_id: NOVEL_ID, category: "力量体系", title: "旧标题", content: "旧内容。", created_at: 1 }).run()
    const legacy = await createWritingTools().organize_settings.execute(
      { action: "dry_run", novel_id: NOVEL_ID, plan_json: '{"version":1,"operations":[]}' } as never,
      toolCtx(),
    ).then(() => null, (e: Error) => e)
    expect(legacy?.name).toBe("param_error")
    expect(legacy?.message).toContain("plan_json")

    const badOp = await runTool("organize_settings", {
      action: "dry_run",
      novel_id: NOVEL_ID,
      plan: { version: 1, operations: [{ action: "drop", id: "w-2", reason: "删除" }] },
    }).then(() => null, (e: Error) => e)
    expect(badOp?.name).toBe("param_error")
    expect(badOp?.message).toContain("operations[0]")
    expect(db.select().from(WorldEntryTable).where(eq(WorldEntryTable.id, "w-2")).get()?.title).toBe("旧标题")
  })
})

function validTechnique(overrides: Record<string, unknown> = {}) {
  return {
    name: "雨夜开篇",
    principle: "以具体动作与环境细节建立场景压迫感",
    instruction: "先写人物推门动作，再用漆黑与雨声叠加环境氛围",
    scene_types: ["description"],
    level: "paragraph",
    evidence: [{ excerpt: "他推开门。屋内一片漆黑。", annotation: "推门动作与漆黑环境并置" }],
    common_misuse: "只堆砌天气形容词而没有人物动作",
    scope: "general",
    ...overrides,
  }
}

async function seedChapter(content = "他推开门。屋内一片漆黑。\n\n雨下了一整夜。", order = 3, title = "雨夜") {
  const db = await seedNovel()
  const chapterId = "ch-" + order + "-" + Math.random().toString(36).slice(2, 6)
  db.insert(ChapterTable)
    .values({ id: chapterId, novel_id: NOVEL_ID, title, order, status: "draft", outline: "", content, word_count: content.length, created_at: 1, updated_at: 1 })
    .run()
  return { db, chapterId }
}

describe("章节技法批量入库（save_chapter_techniques）", () => {
  test("自动补齐书名与章节位置，单项质量/证据拒绝不拖回合法项", async () => {
    const { db, chapterId } = await seedChapter()
    const result = await runTool("save_chapter_techniques", {
      chapter_id: chapterId,
      techniques: [
        validTechnique(),
        validTechnique({ name: "空泛技法", instruction: "写得好" }),
        validTechnique({ name: "幻觉证据", evidence: [{ excerpt: "只存在于被截断清洗文本中的句子", annotation: "不可追溯" }] }),
      ],
    })
    const results = result.metadata?.results as Array<{ index: number; name: string; action: string; reason?: string }>
    expect(results.map((r) => r.action)).toEqual(["created", "rejected", "rejected"])
    expect(results[2]?.reason).toContain("source_mismatch")
    const rows = db.select().from(TechniqueTable).all()
    expect(rows).toHaveLength(1)
    const evidence = JSON.parse(rows[0]?.evidence ?? "[]") as Array<Record<string, string>>
    expect(evidence[0]).toMatchObject({
      sourceTitle: "结构化验收",
      sourceLocation: "第 3 章 雨夜",
      excerpt: "他推开门。屋内一片漆黑。",
    })
    expect(rows[0]?.status).toBe("unverified")
  })

  test("同名合并保留既有 status 与 confidence，跨书章节拒绝", async () => {
    const { db, chapterId } = await seedChapter()
    const first = await runTool("save_chapter_techniques", { chapter_id: chapterId, techniques: [validTechnique()] })
    const firstResults = first.metadata?.results as Array<{ technique_id?: string }>
    const techId = String(firstResults[0]?.technique_id)
    db.update(TechniqueTable).set({ status: "verified", confidence: 0.9 }).where(eq(TechniqueTable.id, techId)).run()

    const second = await runTool("save_chapter_techniques", {
      chapter_id: chapterId,
      techniques: [validTechnique({ evidence: [{ excerpt: "雨下了一整夜。", annotation: "持续雨声维持氛围" }] })],
    })
    const secondResults = second.metadata?.results as Array<{ action: string }>
    expect(secondResults[0]?.action).toBe("merged")
    const row = db.select().from(TechniqueTable).where(eq(TechniqueTable.id, techId)).get()
    expect(row?.status).toBe("verified")
    expect(row?.confidence).toBe(0.9)
    expect(JSON.parse(row?.evidence ?? "[]")).toHaveLength(2)

    db.insert(NovelTable).values({ id: "novel-other", title: "另一本书", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1 }).run()
    db.insert(ChapterTable).values({ id: "ch-other", novel_id: "novel-other", title: "他章", order: 1, status: "draft", outline: "", content: "他推开门。", word_count: 5, created_at: 1, updated_at: 1 }).run()
    const cross = await runTool("save_chapter_techniques", { novel_id: NOVEL_ID, chapter_id: "ch-other", techniques: [validTechnique()] }).then(() => null, (e: Error) => e)
    expect(cross?.name).toBe("param_error")
    expect(db.select().from(TechniqueTable).all()).toHaveLength(1)
  })

  test("AI 拆章回退章允许已消费草稿的无标题存档切片，拒绝标题块与不可追溯摘录", async () => {
    const { db, chapterId } = await seedChapter("他推开房门。屋内一片漆黑。\n\n雨下了一整夜。")
    const archiveText = "第一章 雨夜\n他推开门。屋内一片漆黑。\n\n雨下了一整夜。"
    const archivePath = ".opennovel/sources/" + NOVEL_ID + ".txt"
    mkdirSync(join(projectDir, ".opennovel", "sources"), { recursive: true })
    writeFileSync(join(projectDir, archivePath), archiveText, "utf8")
    const hash = createHash("sha256").update(archiveText, "utf8").digest("hex")
    db.insert(NovelArchiveTable).values({ id: "arc-1", novel_id: NOVEL_ID, content_hash: hash, archive_text_hash: hash, encoding: "utf-8", word_count: 100, file_path: archivePath, split_cursor: archiveText.length, force_split_range: 0, created_at: 1, updated_at: 1 }).run()
    db.insert(NovelSplitDraftTable).values({
      id: "draft-1",
      novel_id: NOVEL_ID,
      archive_text_hash: hash,
      window_id: "win-1",
      window_cursor: 0,
      end_offset: archiveText.length,
      raw_word_count: 100,
      source_hash: hash,
      segments_json: "[]",
      title_block_json: JSON.stringify({ heading_ranges: [{ start: 0, end: 6 }], chapter_heading: "第一章 雨夜", volume_title: null }),
      status: "consumed",
      chapter_id: chapterId,
      commit_request_hash: hash,
      created_at: 1,
      settled_at: 1,
    }).run()

    const ok = await runTool("save_chapter_techniques", {
      chapter_id: chapterId,
      techniques: [validTechnique()],
    })
    const okResults = ok.metadata?.results as Array<{ action: string }>
    expect(okResults[0]?.action).toBe("created")

    const titleOnly = await runTool("save_chapter_techniques", {
      chapter_id: chapterId,
      techniques: [validTechnique({ name: "标题证据", evidence: [{ excerpt: "第一章 雨夜", annotation: "标题不可作为正文证据" }] })],
    })
    const titleOnlyResults = titleOnly.metadata?.results as Array<{ action: string }>
    expect(titleOnlyResults[0]?.action).toBe("rejected")
    expect(db.select().from(TechniqueTable).all()).toHaveLength(1)
  })

  test("chapter_number 可定位章节并采用 IntegerInput，ID 与序号不一致时拒绝", async () => {
    const { db, chapterId } = await seedChapter()
    const byNumber = await runTool("save_chapter_techniques", {
      chapter_number: "3",
      techniques: [validTechnique({ name: "雨夜序号定位" })],
    })
    const byNumberResults = byNumber.metadata?.results as Array<{ action: string }>
    expect(byNumberResults[0]?.action).toBe("created")

    const mismatch = await runTool("save_chapter_techniques", {
      chapter_id: chapterId,
      chapter_number: 4,
      techniques: [
        validTechnique({
          name: "错位定位技法",
          evidence: [{ excerpt: "雨下了一整夜。", annotation: "持续雨声维持氛围" }],
        }),
      ],
    }).then(() => null, (e: Error) => e)
    expect(mismatch?.name).toBe("param_error")
    expect(mismatch?.message).toContain("chapter_number")

    const missingById = await runTool("save_chapter_techniques", {
      chapter_id: "ch-missing",
      techniques: [validTechnique({ name: "不存在章节 ID" })],
    }).then(() => null, (e: Error) => e)
    expect(missingById?.name).toBe("not_found")
    expect(missingById?.message).toContain("章节不存在")

    const missingByNumber = await runTool("save_chapter_techniques", {
      chapter_number: 99,
      techniques: [validTechnique({ name: "不存在章节序号" })],
    }).then(() => null, (e: Error) => e)
    expect(missingByNumber?.name).toBe("not_found")
    expect(missingByNumber?.message).toContain("第99章不存在")
    expect(db.select().from(TechniqueTable).all()).toHaveLength(1)
  })

  test("多书未绑定会话按章节 ID 或序号入库均需显式 novel_id，显式归属后可成功", async () => {
    const { db, chapterId } = await seedChapter()
    db.insert(NovelTable)
      .values({ id: "novel-other-locator", title: "另一本书", genre: "都市", synopsis: "", status: "draft", created_at: 1, updated_at: 1 })
      .run()
    const tools = createWritingTools()
    const ctx = createToolContext(projectDir, {
      sessionID: "ses-technique-unbound",
      messageID: "msg-technique-unbound",
      agent: "director",
    })

    const unresolvedById = await tools.save_chapter_techniques
      .execute(
        {
          chapter_id: chapterId,
          techniques: [
            validTechnique({
              name: "ID 归属未绑定",
              evidence: [{ excerpt: "雨下了一整夜。", annotation: "持续雨声维持氛围" }],
            }),
          ],
        },
        ctx,
      )
      .then(() => null, (e: Error) => e)
    expect(unresolvedById?.name).toBe("param_error")
    expect(unresolvedById?.message).toContain("novel_id")

    const unresolved = await tools.save_chapter_techniques
      .execute(
        {
          chapter_number: 3,
          techniques: [
            validTechnique({
              name: "序号归属未绑定",
              evidence: [{ excerpt: "雨下了一整夜。", annotation: "持续雨声维持氛围" }],
            }),
          ],
        },
        ctx,
      )
      .then(() => null, (e: Error) => e)
    expect(unresolved?.name).toBe("param_error")
    expect(unresolved?.message).toContain("novel_id")

    const resolved = await tools.save_chapter_techniques.execute(
      {
        novel_id: NOVEL_ID,
        chapter_number: 3,
        techniques: [
          validTechnique({
            name: "序号显式归属",
            evidence: [{ excerpt: "雨下了一整夜。", annotation: "持续雨声维持氛围" }],
          }),
        ],
      },
      ctx,
    )
    const results = resolved.metadata?.results as Array<{ action: string }>
    expect(results[0]?.action).toBe("created")
  })

  test("意外存储故障整体回滚本批可写项，不报告部分成功", async () => {
    const { db, chapterId } = await seedChapter()
    db.run(sql`CREATE TRIGGER fail_second_technique BEFORE INSERT ON techniques WHEN NEW.name = '第二条' BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END`)
    const err = await runTool("save_chapter_techniques", {
      chapter_id: chapterId,
      techniques: [validTechnique({ name: "第一条" }), validTechnique({ name: "第二条" })],
    }).then(() => null, (e: Error) => e)
    expect(err).not.toBeNull()
    expect(db.select().from(TechniqueTable).all()).toHaveLength(0)
  })
})

describe("cleaner 技法输出契约", () => {
  test("章节技法证据只含 excerpt 与 annotation，提示词不再要求空来源字段", () => {
    const chapterText = "他推开门。屋内一片漆黑。"
    const parsed = parseCleanerOutput(JSON.stringify({
      fixed_text: chapterText,
      fixes: [],
      techniques: [{
        name: "雨夜开篇",
        principle: "动作与环境并置",
        instruction: "推门后接漆黑环境",
        scene_types: ["description"],
        level: "paragraph",
        evidence: [{ excerpt: "他推开门。", annotation: "动作切入" }],
        common_misuse: "空泛写景",
        scope: "general",
      }],
    }), { chapterText, rawWordCount: 10, mode: "full" })
    expect(parsed.techniques[0]?.evidence[0]).toEqual({ excerpt: "他推开门。", annotation: "动作切入" })
    expect(cleanerAgent.prompt).not.toContain("source_title")
  })
})
