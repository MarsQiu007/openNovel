/**
 * 角色别名加固测试（character-alias-hardening）：
 * P0：commitState 关系端点/update 防覆盖/泛称守卫、候选接受合并别名查重、create_relationship、manage_characters 改名留别名；
 * P1：弧光别名、search/list/check 展示别名、守卫/体检别名感知、休眠角色/基线提示词/删除回收。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { eq } from "drizzle-orm"
import {
  ChapterTable,
  CharacterStateTable,
  CharacterTable,
  closeDb,
  getDb,
  MemoryFactTable,
  mergeCharacterAliases,
  NovelTable,
  parseCharacterAliases,
  parseCharacterProfile,
  PendingSettingTable,
  RelationshipTable,
  serializeCharacterProfile,
  StoryArcTable,
} from "../../src/novel-writer/session-store.js"
import { commitStateWithReport } from "../../src/novel-writer/state-commit.js"
import { acceptPendingSetting, mergePendingSettings } from "../../src/novel-writer/setting-review-candidates.js"
import { buildCharacterBindingView, detectKinshipEntityDrift } from "../../src/novel-writer/drift-guards.js"
import { selectProtectedRelationships } from "../../src/novel-writer/relationship-context.js"
import { lookupDormantCharacters } from "../../src/novel-writer/archive.js"
import { buildContinuationBaselinePrompt } from "../../src/novel-writer/baseline.js"
import { backfillStoryArcs } from "../../src/novel-writer/arc-backfill.js"
import { isGenericAddressTerm } from "../../src/novel-writer/character-resolver.js"
import { createWritingTools, createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL = "novel-hardening"
const AN = "char-an"
const DAGUO = "char-daguo"

let projectDir: string
let db: ReturnType<typeof getDb>

beforeEach(() => {
  projectDir = join(tmpdir(), "alias-hardening-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  db = getDb(projectDir)
  db.insert(NovelTable).values({ id: NOVEL, title: "别名加固测试", genre: "现实", synopsis: "" }).run()
  db.insert(ChapterTable).values({ id: "ch-1", novel_id: NOVEL, title: "第一章", order: 1, content: "安老师走进教室，大国在门口等她。" }).run()
  db.insert(CharacterTable).values({
    id: AN,
    novel_id: NOVEL,
    name: "安香茹",
    role: "主角",
    description: "中学语文老师。",
    profile: serializeCharacterProfile(mergeCharacterAliases({ speech: "语速平缓" }, "安香茹", ["大国母亲", "安老师"])),
    created_at: 1,
  }).run()
  db.insert(CharacterTable).values({ id: DAGUO, novel_id: NOVEL, name: "大国", role: "配角", description: "安香茹的儿子。", created_at: 2 }).run()
})

afterEach(() => {
  closeDb(projectDir)
  try {
    rmSync(projectDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  } catch {
    // Windows 文件句柄延迟释放
  }
})

function toolCtx() {
  return createToolContext(projectDir, { sessionID: "ses-hardening", agent: "director" })
}

function allCharacters() {
  return db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL)).all()
}

function insertPending(fields: {
  candidate_type: string
  display_title: string
  payload_json: string
  suggested_entity_id?: string
}) {
  const id = crypto.randomUUID()
  db.insert(PendingSettingTable).values({
    id,
    novel_id: NOVEL,
    candidate_type: fields.candidate_type,
    suggested_entity_id: fields.suggested_entity_id ?? "",
    payload_json: fields.payload_json,
    display_title: fields.display_title,
    status: "pending",
  }).run()
  return id
}

describe("泛称判定 isGenericAddressTerm", () => {
  test("裸泛称命中、特定化称谓与正常姓名不命中", () => {
    expect(isGenericAddressTerm("母亲")).toBe(true)
    expect(isGenericAddressTerm(" 老师 ")).toBe(true)
    expect(isGenericAddressTerm("「掌柜」")).toBe(true)
    expect(isGenericAddressTerm("那人")).toBe(true)
    expect(isGenericAddressTerm("大国母亲")).toBe(false)
    expect(isGenericAddressTerm("安老师")).toBe(false)
    expect(isGenericAddressTerm("安香茹")).toBe(false)
    expect(isGenericAddressTerm("独眼龙")).toBe(false)
  })
})

describe("commitState：observer delta 别名解析与防覆盖", () => {
  test("relationship 端点用别名解析为真实角色 ID", async () => {
    const report = await commitStateWithReport(
      NOVEL,
      "ch-1",
      [
        {
          fact_type: "relationship",
          action: "create",
          entity_id: "rel-an-daguo",
          data: {
            char_a_id: "安老师",
            char_b_id: "大国",
            type: "母子",
            description: "安香茹是大国的母亲。",
            type_strength: "strong",
          },
        },
      ],
      projectDir,
    )
    expect(report.pending).toHaveLength(0)
    const rows = db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL)).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ char_a_id: AN, char_b_id: DAGUO, type: "母子" })
  })

  test("character update 用别名命中时保留正式名，仍记录状态", async () => {
    await commitStateWithReport(
      NOVEL,
      "ch-1",
      [
        {
          fact_type: "character",
          action: "update",
          entity_id: AN,
          data: { name: "安老师", location: "教室", mood: "平静" },
        },
      ],
      projectDir,
    )
    const an = db.select().from(CharacterTable).where(eq(CharacterTable.id, AN)).get()!
    expect(an.name).toBe("安香茹")
    const states = db.select().from(CharacterStateTable).where(eq(CharacterStateTable.character_id, AN)).all()
    expect(states.some((s) => s.location === "教室" && s.mood === "平静")).toBe(true)
  })

  test("character create 用裸泛称且无法解析时进入候选，不建正式角色", async () => {
    const before = allCharacters().length
    const report = await commitStateWithReport(
      NOVEL,
      "ch-1",
      [
        {
          fact_type: "character",
          action: "create",
          entity_id: "char-mother",
          data: { name: "母亲", role: "配角", description: "身份未明。", importance: 3 },
        },
      ],
      projectDir,
    )
    expect(report.pending.some((p) => p.display_title === "母亲")).toBe(true)
    expect(allCharacters().length).toBe(before)
    expect(allCharacters().some((c) => c.name === "母亲")).toBe(false)
  })
})

describe("候选收件箱：别名查重与泛称守卫", () => {
  test("接受角色候选：名称命中既有别名时拒绝并提示同指角色", async () => {
    const id = insertPending({ candidate_type: "character", display_title: "大国母亲", payload_json: JSON.stringify({ name: "大国母亲", description: "大国的母亲。" }) })
    const result = await acceptPendingSetting(getDb(projectDir), id)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("已存在同指角色「安香茹」")
    expect(allCharacters()).toHaveLength(2)
  })

  test("接受角色候选：泛称且无既有角色时拒绝建档", async () => {
    const id = insertPending({ candidate_type: "character", display_title: "老师", payload_json: JSON.stringify({ name: "老师", description: "身份未明。" }) })
    const result = await acceptPendingSetting(getDb(projectDir), id)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain("泛称")
    expect(allCharacters().some((c) => c.name === "老师")).toBe(false)
  })

  test("接受角色候选：保留 payload aliases 写入 profile", async () => {
    const id = insertPending({ candidate_type: "character", display_title: "周建国", payload_json: JSON.stringify({ name: "周建国", description: "教师。", aliases: ["周老师"] }) })
    const result = await acceptPendingSetting(getDb(projectDir), id)
    expect(result.ok).toBe(true)
    const row = allCharacters().find((c) => c.name === "周建国")!
    expect(parseCharacterAliases(parseCharacterProfile(row.profile), "周建国")).toEqual(["周老师"])
  })

  test("接受关系候选：端点用别名解析", async () => {
    const id = insertPending({
      candidate_type: "relationship",
      display_title: "安老师 ↔ 大国",
      payload_json: JSON.stringify({ char_a_id: "安老师", char_b_id: "大国", type: "母子", description: "安香茹是大国的母亲。" }),
    })
    const result = await acceptPendingSetting(getDb(projectDir), id)
    expect(result.ok).toBe(true)
    const rel = db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL)).all()
    expect(rel).toHaveLength(1)
    expect(rel[0]).toMatchObject({ char_a_id: AN, char_b_id: DAGUO })
  })

  test("mergePendingSettings：角色候选命中既有别名时拒绝，新角色保留 aliases", async () => {
    const dupId = insertPending({ candidate_type: "character", display_title: "大国母亲", payload_json: JSON.stringify({ name: "大国母亲", description: "大国的母亲。" }) })
    const dupResult = await mergePendingSettings(getDb(projectDir), [dupId])
    expect(dupResult.ok).toBe(false)
    if (!dupResult.ok) expect(dupResult.error).toContain("已存在同指角色")

    const a = insertPending({ candidate_type: "character", display_title: "李老师", payload_json: JSON.stringify({ name: "李老师", aliases: ["李姐"] }) })
    const b = insertPending({ candidate_type: "character", display_title: "李老师", payload_json: JSON.stringify({ name: "李老师", description: "音乐老师。", aliases: ["李姐"] }) })
    const merged = await mergePendingSettings(getDb(projectDir), [a, b])
    expect(merged.ok).toBe(true)
    const row = allCharacters().find((c) => c.name === "李老师")!
    expect(parseCharacterAliases(parseCharacterProfile(row.profile), "李老师")).toEqual(["李姐"])
  })
})

describe("工具与弧光入口的别名解析", () => {
  test("create_relationship 支持唯一别名；共享别名报歧义", async () => {
    const tools = createWritingTools()
    const okResult = await tools.create_relationship.execute(
      { novel_id: NOVEL, char_a: "安老师", char_b: "大国", type: "母子", description: "安香茹是大国的母亲。" },
      toolCtx(),
    )
    expect(okResult.output).toContain("已建立关系")
    const rel = db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL)).all()
    expect(rel[0]).toMatchObject({ char_a_id: AN, char_b_id: DAGUO })

    db.insert(CharacterTable).values({
      id: "char-zhou",
      novel_id: NOVEL,
      name: "周建国",
      role: "配角",
      profile: serializeCharacterProfile(mergeCharacterAliases({}, "周建国", ["老师"])),
    }).run()
    db.update(CharacterTable).set({
      profile: serializeCharacterProfile(mergeCharacterAliases(parseCharacterProfile(allCharacters().find((c) => c.id === AN)!.profile), "安香茹", ["老师"])),
    }).where(eq(CharacterTable.id, AN)).run()
    const err = await tools.create_relationship
      .execute({ novel_id: NOVEL, char_a: "老师", char_b: "大国", type: "母子", description: "歧义" }, toolCtx())
      .then(() => null, (e: Error) => e)
    expect(err?.message).toContain("歧义")
  })

  test("plan_story_arc 与 backfill 按别名解析目标角色", async () => {
    const tools = createWritingTools()
    const arcRes = await tools.plan_story_arc.execute(
      { action: "create", arc_type: "character", title: "安老师职业线", target_character_id: "安老师" },
      toolCtx(),
    )
    expect(arcRes.output).toContain("已创建")
    const arcs = db.select().from(StoryArcTable).where(eq(StoryArcTable.novel_id, NOVEL)).all()
    expect(arcs[0].target_character_id).toBe(AN)

    const backfilled = await backfillStoryArcs(
      projectDir,
      NOVEL,
      [
        {
          arc_type: "character",
          title: "安老师职业线（重建）",
          target_character_name: "安老师",
          beats: [{ label: "事件开启", kind: "setup", summary: "起点" }],
        },
      ],
      "replace_matching",
      { target_character_name: "安老师" },
    )
    expect(backfilled.skipped).toBe(false)
    const after = db.select().from(StoryArcTable).where(eq(StoryArcTable.novel_id, NOVEL)).all()
    expect(after).toHaveLength(1)
    expect(after[0].title).toBe("安老师职业线（重建）")
    expect(after[0].target_character_id).toBe(AN)
  })

  test("manage_characters 真正改名保留旧名为别名；禁止以泛称新建/改名", async () => {
    const tools = createWritingTools()
    await tools.manage_characters.execute(
      { character_id: AN, update: JSON.stringify({ name: "安如" }) },
      toolCtx(),
    )
    const renamed = allCharacters().find((c) => c.id === AN)!
    expect(renamed.name).toBe("安如")
    const aliases = parseCharacterAliases(parseCharacterProfile(renamed.profile), "安如")
    expect(aliases).toContain("安香茹")
    expect(aliases).toContain("安老师")

    const createErr = await tools.manage_characters
      .execute({ character_id: "", update: JSON.stringify({ novel_id: NOVEL, name: "母亲", description: "无名氏。" }) }, toolCtx())
      .then(() => null, (e: Error) => e)
    expect(createErr?.message).toContain("泛称")
    expect(allCharacters().some((c) => c.name === "母亲")).toBe(false)
  })

  test("save_novel_settings 拒绝裸泛称建档，但泛称唯一命中既有别名时复用", async () => {
    const tools = createWritingTools()
    const res = await tools.save_novel_settings.execute(
      { novel_id: NOVEL, settings: [{ type: "character", data: { name: "母亲", description: "身份未明。" } }] },
      toolCtx(),
    )
    expect(res.output).toContain("泛称不能作为角色正式名")
    expect(allCharacters().some((c) => c.name === "母亲")).toBe(false)

    // 先登记唯一泛称别名「老师」到安香茹，再以「老师」入库应复用而非新建
    db.update(CharacterTable).set({
      profile: serializeCharacterProfile(mergeCharacterAliases(parseCharacterProfile(allCharacters().find((c) => c.id === AN)!.profile), "安香茹", ["老师"])),
    }).where(eq(CharacterTable.id, AN)).run()
    const before = allCharacters().length
    const res2 = await tools.save_novel_settings.execute(
      { novel_id: NOVEL, settings: [{ type: "character", data: { name: "老师", description: "在课堂上。" } }] },
      toolCtx(),
    )
    expect(res2.output).not.toContain("泛称不能作为角色正式名")
    expect(allCharacters().length).toBe(before)
  })

  test("search_settings / list_settings / check_novel_settings 展示并命中别名", async () => {
    const tools = createWritingTools()
    const searchRes = await tools.search_settings.execute({ novel_id: NOVEL, query: "安老师" }, toolCtx())
    expect(searchRes.output).toContain("安香茹")
    const listRes = await tools.list_settings.execute({ novel_id: NOVEL, entity_type: "character" }, toolCtx())
    expect(listRes.output).toContain("称谓：大国母亲、安老师")
    const checkRes = await tools.check_novel_settings.execute({ novel_id: NOVEL, scope: "characters" }, toolCtx())
    expect(checkRes.output).toContain("称谓：大国母亲、安老师")
    expect(checkRes.output).not.toContain("档案扩展：aliases=")
  })
})

describe("守卫、体检与低危补齐的别名感知", () => {
  test("detectKinshipEntityDrift 使用别名时不误报", () => {
    const relationships = [
      { id: "rel-1", charAId: AN, charBId: DAGUO, type: "母子", description: "安香茹是大国的母亲。", charAName: "安香茹", charBName: "大国" },
    ]
    const protectedRelationships = selectProtectedRelationships({ relationships, activeCharacterIds: [AN, DAGUO], relatedText: "" })
    const view = buildCharacterBindingView({
      characters: allCharacters(),
      activeCharacterIds: [AN, DAGUO],
      relatedText: "安香茹",
      relationships,
      protectedRelationships,
    })
    expect(detectKinshipEntityDrift("安老师是大国的母亲。", view)).toHaveLength(0)
    expect(detectKinshipEntityDrift("王阿姨是大国的母亲。", view).length).toBeGreaterThan(0)
  })

  test("selectProtectedRelationships 在 relatedText 仅出现别名时仍能命中", () => {
    const relationships = [
      { id: "rel-1", charAId: AN, charBId: DAGUO, type: "母子", description: "安香茹是大国的母亲。", charAName: "安香茹", charBName: "大国" },
    ]
    const aliases = new Map([[AN, ["安老师"]]])
    const hit = selectProtectedRelationships({ relationships, activeCharacterIds: [], relatedText: "安老师来了。", characterAliases: aliases })
    expect(hit).toHaveLength(1)
    const miss = selectProtectedRelationships({ relationships, activeCharacterIds: [], relatedText: "安老师来了。" })
    expect(miss).toHaveLength(0)
  })

  test("体检报告泛称角色名、共享别名与别名撞正式名", async () => {
    db.insert(CharacterTable).values([
      { id: "char-mother", novel_id: NOVEL, name: "母亲", role: "配角", description: "泛称角色。" },
      { id: "char-zhou", novel_id: NOVEL, name: "周建国", role: "配角", description: "老师。", profile: serializeCharacterProfile(mergeCharacterAliases({}, "周建国", ["老师"])) },
    ]).run()
    db.update(CharacterTable).set({
      profile: serializeCharacterProfile(mergeCharacterAliases(parseCharacterProfile(allCharacters().find((c) => c.id === AN)!.profile), "安香茹", ["老师", "周建国"])),
    }).where(eq(CharacterTable.id, AN)).run()
    const tools = createWritingTools()
    const consistency = await tools.check_settings_consistency.execute({ novel_id: NOVEL }, toolCtx())
    expect(consistency.output).toContain("泛称作正式名")
    expect(consistency.output).toContain("同时被")
    expect(consistency.output).toContain("正式名冲突")
    const lint = await tools.lint_settings.execute({ novel_id: NOVEL }, toolCtx())
    expect(lint.output).toContain("泛称角色名")
    expect(lint.output).toContain("母亲")
  })

  test("lookupDormantCharacters 按别名命中休眠角色；baseline 提示词含称谓", async () => {
    db.insert(CharacterStateTable).values({ id: "st-an-dormant", character_id: AN, chapter_id: "ch-1", active: 0, summary: "休整中" }).run()
    const dormant = await lookupDormantCharacters(NOVEL, "安老师", projectDir)
    expect(dormant).toHaveLength(1)
    expect(dormant[0].id).toBe(AN)

    const ctx = buildContinuationBaselinePrompt(db, NOVEL)
    expect(ctx).not.toBeNull()
    expect(ctx!.prompt).toContain("称谓：大国母亲、安老师")
  })

  test("删除角色时 entity_hint 为别名的记忆事实一并 retired", async () => {
    db.insert(MemoryFactTable).values({ id: "mf-alias", novel_id: NOVEL, fact_type: "timeline", entity_hint: "安老师", text: "安老师到校。" }).run()
    const tools = createWritingTools()
    await tools.delete_setting.execute({ novel_id: NOVEL, entity_type: "character", entity_id: AN }, toolCtx())
    const fact = db.select().from(MemoryFactTable).where(eq(MemoryFactTable.id, "mf-alias")).get()!
    expect(fact.status).toBe("retired")
  })
})
