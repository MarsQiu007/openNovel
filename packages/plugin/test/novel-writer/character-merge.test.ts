/**
 * 角色合并测试（import-continuation-consistency 9.3）。
 *
 * 覆盖：mergeCharactersIntoTarget 单事务全量引用迁移（状态/关系/弧光/图钉/引用/
 * 待更新/记忆事实/描述历史/候选设定/队列/草案/saga）、同名合并复用同一迁移逻辑、
 * 疑似同指候选仅报告不自动合并、deduplicate_characters 显式 keep_id + merge_ids + aliases 合并。
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test"
import { join } from "path"
import { mkdirSync, rmSync } from "fs"
import { tmpdir } from "os"
import { and, eq } from "drizzle-orm"
import {
  ChapterTable,
  CharacterMapPinTable,
  CharacterStateTable,
  CharacterTable,
  closeDb,
  DescriptionHistoryTable,
  EntityRefTable,
  getDb,
  ManualEditSyncQueueTable,
  MemoryFactTable,
  NovelTable,
  parseCharacterAliases,
  parseCharacterProfile,
  PendingSettingTable,
  PendingUpdateTable,
  RelationshipTable,
  SagaSessionTable,
  serializeCharacterProfile,
  SettingImageTable,
  StagedChangeTable,
  StoryArcTable,
  WorldMapTable,
} from "../../src/novel-writer/session-store.js"
import { mergeCharactersIntoTarget } from "../../src/novel-writer/state-commit.js"
import { deduplicateCharacters } from "../../src/novel-writer/state-commit.js"
import { charactersTools } from "../../src/novel-writer/tools/characters.js"
import { createToolContext } from "./runtime-assembly-helpers.js"

const NOVEL_ID = "novel-merge"
let projectDir: string
let db: ReturnType<typeof getDb>

beforeEach(() => {
  projectDir = join(tmpdir(), "char-merge-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8))
  mkdirSync(join(projectDir, ".novel"), { recursive: true })
  db = getDb(projectDir)
  db.insert(NovelTable).values({ id: NOVEL_ID, title: "合并测试书", genre: "现实", synopsis: "" }).run()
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
  return createToolContext(projectDir, { sessionID: "ses-merge", agent: "director" })
}

async function seedThreeNames() {
  db.insert(CharacterTable).values({
    id: "11111111-1111-4111-8111-111111111111",
    novel_id: NOVEL_ID,
    name: "安香茹",
    role: "主角",
    description: "中学语文老师，性格温和。",
    profile: serializeCharacterProfile({ speech: "语速平缓" }),
  }).run()
  db.insert(CharacterTable).values({
    id: "22222222-2222-4222-8222-222222222222",
    novel_id: NOVEL_ID,
    name: "大国母亲",
    role: "配角",
    description: "本名安香茹，大国的母亲。",
    profile: serializeCharacterProfile({ personality: "外柔内刚" }),
  }).run()
  db.insert(CharacterTable).values({
    id: "33333333-3333-4333-8333-333333333333",
    novel_id: NOVEL_ID,
    name: "安老师",
    role: "配角",
    description: "同学们对安老师的称呼。",
    profile: serializeCharacterProfile({ mannerism: "板书工整" }),
  }).run()
  db.insert(ChapterTable).values({ id: "ch-1", novel_id: NOVEL_ID, title: "第一章", order: 1, content: "正文一。" }).run()
  db.insert(ChapterTable).values({ id: "ch-2", novel_id: NOVEL_ID, title: "第二章", order: 2, content: "正文二。" }).run()
}

describe("mergeCharactersIntoTarget 单事务全量迁移", () => {
  test("合并大国母亲与安老师进安香茹：档案/描述/别名/引用全量迁移且无残留", async () => {
    await seedThreeNames()
    // 状态：安香茹已有 ch-1 状态（同章冲突应保留主卡行），大国母亲 ch-2 状态（应迁移），安老师 ch-1 状态（应删除）
    db.insert(CharacterStateTable).values({ id: "st-keep", character_id: "11111111-1111-4111-8111-111111111111", chapter_id: "ch-1", location: "教室" }).run()
    db.insert(CharacterStateTable).values({ id: "st-moved", character_id: "22222222-2222-4222-8222-222222222222", chapter_id: "ch-2", mood: "欣慰" }).run()
    db.insert(CharacterStateTable).values({ id: "st-dup", character_id: "33333333-3333-4333-8333-333333333333", chapter_id: "ch-1", mood: "平静" }).run()
    // 关系：大国母亲-大国（母子）、大国-安老师（师生）、安老师自环（合并产生）、重复边
    db.insert(CharacterTable).values({ id: "char-daguo", novel_id: NOVEL_ID, name: "大国", role: "配角" }).run()
    db.insert(RelationshipTable).values({ id: "rel-a", novel_id: NOVEL_ID, char_a_id: "22222222-2222-4222-8222-222222222222", char_b_id: "char-daguo", type: "母子", description: "安香茹是大国的母亲" }).run()
    db.insert(RelationshipTable).values({ id: "rel-b", novel_id: NOVEL_ID, char_a_id: "char-daguo", char_b_id: "33333333-3333-4333-8333-333333333333", type: "师生" }).run()
    db.insert(RelationshipTable).values({ id: "rel-dup", novel_id: NOVEL_ID, char_a_id: "22222222-2222-4222-8222-222222222222", char_b_id: "char-daguo", type: "母子", description: "重复边" }).run()
    // 弧光 / 图钉 / 引用 / 待更新 / 记忆事实 / 描述历史 / 候选 / 队列 / 草案 / saga
    db.insert(StoryArcTable).values({ id: "arc-1", novel_id: NOVEL_ID, arc_type: "character", title: "安老师的职业线", target_character_id: "33333333-3333-4333-8333-333333333333" }).run()
    // 一书一图（world_maps.novel_id 唯一）：所有图钉都在同一张图上，同图冲突保留主卡图钉
    db.insert(WorldMapTable).values({ id: "map-1", novel_id: NOVEL_ID, title: "学校" }).run()
    db.insert(CharacterMapPinTable).values({ id: "pin-keep", map_id: "map-1", novel_id: NOVEL_ID, character_id: "11111111-1111-4111-8111-111111111111", x: 100, y: 100 }).run()
    db.insert(CharacterMapPinTable).values({ id: "pin-conflict", map_id: "map-1", novel_id: NOVEL_ID, character_id: "33333333-3333-4333-8333-333333333333", x: 150, y: 150 }).run()
    db.insert(CharacterMapPinTable).values({ id: "pin-moved", map_id: "map-1", novel_id: NOVEL_ID, character_id: "22222222-2222-4222-8222-222222222222", x: 200, y: 200 }).run()
    db.insert(EntityRefTable).values({ id: "ref-src", novel_id: NOVEL_ID, source_type: "character", source_id: "22222222-2222-4222-8222-222222222222", target_type: "chapter", target_id: "ch-1", ref_field: "content" }).run()
    db.insert(EntityRefTable).values({ id: "ref-target", novel_id: NOVEL_ID, source_type: "chapter", source_id: "ch-1", target_type: "character", target_id: "33333333-3333-4333-8333-333333333333", ref_field: "content" }).run()
    db.insert(PendingUpdateTable).values({ id: "pu-1", novel_id: NOVEL_ID, source_type: "character", source_id: "22222222-2222-4222-8222-222222222222", trigger_type: "character", trigger_id: "33333333-3333-4333-8333-333333333333", reason: "称呼变化" }).run()
    db.insert(MemoryFactTable).values({ id: "mf-1", novel_id: NOVEL_ID, fact_type: "timeline", entity_hint: "22222222-2222-4222-8222-222222222222", text: "大国母亲到校" }).run()
    db.insert(DescriptionHistoryTable).values({ id: "dh-1", novel_id: NOVEL_ID, entity_type: "character", entity_id: "33333333-3333-4333-8333-333333333333", old_value: "", new_value: "同学称呼" }).run()
    db.insert(PendingSettingTable).values({ id: "ps-1", novel_id: NOVEL_ID, candidate_type: "character", suggested_entity_id: "22222222-2222-4222-8222-222222222222", display_title: "大国母亲" }).run()
    db.insert(ManualEditSyncQueueTable).values({ id: "mq-1", novel_id: NOVEL_ID, entity: "character", entity_id: "33333333-3333-4333-8333-333333333333", field: "description", category: "creative_fact" }).run()
    db.insert(StagedChangeTable).values({ id: "sc-1", novel_id: NOVEL_ID, kind: "merge", entity_type: "character", entry_ids: JSON.stringify(["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]), reason: "整理草案" }).run()
    db.insert(SagaSessionTable).values({ id: "saga-1", novel_id: NOVEL_ID, trigger_type: "character", trigger_id: "22222222-2222-4222-8222-222222222222" }).run()
    db.insert(SettingImageTable).values({
      id: "img-1",
      novel_id: NOVEL_ID,
      owner_type: "character",
      owner_id: "22222222-2222-4222-8222-222222222222",
      filename: "portrait.png",
      mime: "image/png",
      bytes: 12,
    }).run()

    const result = await mergeCharactersIntoTarget(
      projectDir,
      NOVEL_ID,
      "11111111-1111-4111-8111-111111111111",
      ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"],
      ["大国母亲", "安老师"],
    )
    expect(result.merged_count).toBe(2)
    expect(result.migrated).toMatchObject({
      states: 2,
      relationships: 3,
      arcs: 1,
      map_pins: 2,
      setting_images: 1,
      entity_refs: 2,
      pending_updates: 1,
      memory_facts: 1,
      description_history: 1,
      pending_settings: 1,
      manual_edit_queue: 1,
      staged_changes: 1,
      saga_sessions: 1,
    })

    const names = db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all().map((c) => c.name)
    expect(names.sort()).toEqual(["大国", "安香茹"].sort())
    const keep = db.select().from(CharacterTable).where(eq(CharacterTable.id, "11111111-1111-4111-8111-111111111111")).get()!
    const profile = parseCharacterProfile(keep.profile)
    // 非破坏档案合并：主卡维度保留，被删行补空
    expect(profile.speech).toBe("语速平缓")
    expect(profile.personality).toBe("外柔内刚")
    expect(profile.mannerism).toBe("板书工整")
    // 别名：主卡既有（无） + 被删行正式名与别名 + 显式补充
    expect(parseCharacterAliases(profile, "安香茹")).toEqual(["大国母亲", "安老师"])
    expect(keep.description).toContain("中学语文老师")
    expect(keep.description).toContain("本名安香茹")

    // 状态：同章保留主卡行，异章迁移，无孤儿行
    const states = db.select().from(CharacterStateTable).all()
    expect(states).toHaveLength(2)
    // 同章冲突保留主卡行（st-dup 删除），异章状态迁移（st-moved）
    // 关系：方向保留、自环清理、重复边清理
    const rels = db.select().from(RelationshipTable).where(eq(RelationshipTable.novel_id, NOVEL_ID)).all()
    expect(rels).toHaveLength(2)
    expect(rels.map((r) => r.id).sort()).toEqual(["rel-a", "rel-b"].sort())
    expect(rels.find((r) => r.id === "rel-a")).toMatchObject({ char_a_id: "11111111-1111-4111-8111-111111111111", char_b_id: "char-daguo" })
    expect(rels.find((r) => r.id === "rel-b")).toMatchObject({ char_a_id: "char-daguo", char_b_id: "11111111-1111-4111-8111-111111111111" })
    // 弧光目标不丢、同图保留主卡图钉、引用改指主卡
    expect(db.select().from(StoryArcTable).where(eq(StoryArcTable.id, "arc-1")).get()!.target_character_id).toBe("11111111-1111-4111-8111-111111111111")
    const pins = db.select().from(CharacterMapPinTable).all()
    expect(pins).toHaveLength(1)
    expect(pins[0].id).toBe("pin-keep")
    expect(db.select().from(EntityRefTable).where(eq(EntityRefTable.id, "ref-src")).get()!.source_id).toBe("11111111-1111-4111-8111-111111111111")
    expect(db.select().from(EntityRefTable).where(eq(EntityRefTable.id, "ref-target")).get()!.target_id).toBe("11111111-1111-4111-8111-111111111111")
    expect(db.select().from(PendingUpdateTable).where(eq(PendingUpdateTable.id, "pu-1")).get()).toMatchObject({ source_id: "11111111-1111-4111-8111-111111111111", trigger_id: "11111111-1111-4111-8111-111111111111" })
    expect(db.select().from(MemoryFactTable).where(eq(MemoryFactTable.id, "mf-1")).get()!.entity_hint).toBe("11111111-1111-4111-8111-111111111111")
    expect(db.select().from(DescriptionHistoryTable).where(eq(DescriptionHistoryTable.id, "dh-1")).get()!.entity_id).toBe("11111111-1111-4111-8111-111111111111")
    expect(db.select().from(PendingSettingTable).where(eq(PendingSettingTable.id, "ps-1")).get()!.suggested_entity_id).toBe("11111111-1111-4111-8111-111111111111")
    expect(db.select().from(ManualEditSyncQueueTable).where(eq(ManualEditSyncQueueTable.id, "mq-1")).get()!.entity_id).toBe("11111111-1111-4111-8111-111111111111")
    expect(db.select().from(SettingImageTable).where(eq(SettingImageTable.id, "img-1")).get()!.owner_id).toBe(
      "11111111-1111-4111-8111-111111111111",
    )
    // 整理草案 entry_ids 迁移后去重为单条主卡 ID
    expect(JSON.parse(db.select().from(StagedChangeTable).where(eq(StagedChangeTable.id, "sc-1")).get()!.entry_ids)).toEqual([
      "11111111-1111-4111-8111-111111111111",
    ])
    expect(db.select().from(SagaSessionTable).where(eq(SagaSessionTable.id, "saga-1")).get()!.trigger_id).toBe("11111111-1111-4111-8111-111111111111")
  })

  test("合并目标不存在或与保留角色相同时报错且不删行", async () => {
    await seedThreeNames()
    await expect(mergeCharactersIntoTarget(projectDir, NOVEL_ID, "11111111-1111-4111-8111-111111111111", [])).rejects.toThrow("没有可合并的目标角色")
    await expect(
      mergeCharactersIntoTarget(projectDir, NOVEL_ID, "11111111-1111-4111-8111-111111111111", ["99999999-9999-4999-8999-999999999999"]),
    ).rejects.toThrow("待合并角色不存在")
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(3)
  })
})

describe("同名合并复用同一迁移逻辑", () => {
  test("两行同名角色的状态/弧光/图钉迁移不丢", async () => {
    await seedThreeNames()
    db.insert(CharacterTable).values({ id: "dup-1", novel_id: NOVEL_ID, name: "大国", role: "配角", description: "大国（档案A）。" }).run()
    db.insert(CharacterTable).values({ id: "dup-2", novel_id: NOVEL_ID, name: "大国", role: "配角", description: "大国（档案B）。" }).run()
    db.insert(CharacterStateTable).values({ id: "st-a", character_id: "dup-1", chapter_id: "ch-1", location: "学校" }).run()
    db.insert(StoryArcTable).values({ id: "arc-dup", novel_id: NOVEL_ID, arc_type: "character", title: "大国成长线", target_character_id: "dup-2" }).run()
    db.insert(WorldMapTable).values({ id: "map-2", novel_id: NOVEL_ID, title: "家" }).run()
    db.insert(CharacterMapPinTable).values({ id: "pin-dup", map_id: "map-2", novel_id: NOVEL_ID, character_id: "dup-2", x: 10, y: 10 }).run()

    const result = await deduplicateCharacters(projectDir, NOVEL_ID, false, true)
    expect(result.total_removed).toBe(1)
    const daguo = db.select().from(CharacterTable).where(and(eq(CharacterTable.novel_id, NOVEL_ID), eq(CharacterTable.name, "大国"))).all()
    expect(daguo).toHaveLength(1)
    expect(db.select().from(CharacterStateTable).where(eq(CharacterStateTable.id, "st-a")).get()!.character_id).toBe(daguo[0].id)
    expect(db.select().from(StoryArcTable).where(eq(StoryArcTable.id, "arc-dup")).get()!.target_character_id).toBe(daguo[0].id)
    expect(db.select().from(CharacterMapPinTable).where(eq(CharacterMapPinTable.id, "pin-dup")).get()!.character_id).toBe(daguo[0].id)
  })
})

describe("疑似同指候选报告", () => {
  test("名称包含+描述互证与同指线索进入候选，但绝不自动合并", async () => {
    await seedThreeNames()
    const dry = await deduplicateCharacters(projectDir, NOVEL_ID, true)
    expect(dry.duplicates).toHaveLength(0)
    expect(dry.total_removed).toBe(0)
    const pair = (a: string, b: string) =>
      dry.candidates.find(
        (c) => (c.name === a && c.other_name === b) || (c.name === b && c.other_name === a),
      )
    expect(pair("大国母亲", "安香茹")!.reason).toContain("本名")
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(3)
  })
})

describe("deduplicate_characters 显式合并", () => {
  test("dry_run 预览不修改；dry_run=false 执行 keep_id + merge_ids + aliases", async () => {
    await seedThreeNames()
    const keepId = "11111111-1111-4111-8111-111111111111"
    const preview = await charactersTools.deduplicate_characters.execute(
      { novel_id: NOVEL_ID, dry_run: true, keep_id: keepId, merge_ids: ["33333333-3333-4333-8333-333333333333"], aliases: ["大国母亲", "安老师"] },
      toolCtx(),
    )
    expect(preview.output).toContain("[显式合并预览]")
    expect(preview.output).toContain("安老师")
    expect(db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()).toHaveLength(3)

    const executed = await charactersTools.deduplicate_characters.execute(
      { novel_id: NOVEL_ID, dry_run: false, keep_id: keepId, merge_ids: ["33333333-3333-4333-8333-333333333333"], aliases: "大国母亲；安老师" },
      toolCtx(),
    )
    expect(executed.output).toContain("[已执行]")
    expect(executed.output).toContain("称谓别名：大国母亲、安老师")
    const rows = db.select().from(CharacterTable).where(eq(CharacterTable.novel_id, NOVEL_ID)).all()
    expect(rows.map((c) => c.name).sort()).toEqual(["大国母亲", "安香茹"].sort())
    expect(parseCharacterAliases(parseCharacterProfile(rows.find((c) => c.name === "安香茹")!.profile), "安香茹")).toEqual([
      "大国母亲",
      "安老师",
    ])
  })
})
